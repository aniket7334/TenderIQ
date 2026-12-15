"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.scrapeSource = scrapeSource;
exports.scrapeAllSources = scrapeAllSources;
exports.cleanupOldRuns = cleanupOldRuns;
exports.closeStaleRuns = closeStaleRuns;
exports.syncGem = syncGem;
exports.getGemSyncStatus = getGemSyncStatus;
const { pool } = require('../db');
const { v4: uuidv4 } = require('uuid');
const { getAdapter } = require("../scrapers/adapters");
const { filterTender } = require("../services/keyword.service");
const { detectCategories } = require("../services/category.service");
const crossSource = require("../services/crossSource.service");

// Estimated cost / EMD: only amounts the tender states (services/amounts.service.js, 5 Dec 2026).
// The old guesses (EMD × 50, tender fee × 500, any "… lakh / crore" in the title) were removed.
const amounts = require('../services/amounts.service');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A run stays "running" forever if its process is restarted or killed
 * mid-scrape. Live runs refresh heartbeat_at on every page, so any run whose
 * heartbeat is older than 10 minutes is closed as interrupted.
 */
async function closeStaleRuns(sourceId) {
    await pool.execute(
        `UPDATE scrape_runs SET status = 'failed', error_log = 'Interrupted (process stopped or restarted)', completed_at = NOW()
          WHERE status = 'running' AND COALESCE(heartbeat_at, started_at) < NOW() - INTERVAL 10 MINUTE
          ${sourceId ? 'AND source_id = ?' : ''}`,
        sourceId ? [sourceId] : []
    );
}

/**
 * Scrape one source.
 * opts.full     — ignore the "stop at bids older than the last run" shortcut
 *                 (used for the first full GeM import).
 * opts.maxPages — override how many listing pages to read.
 * opts.minPages — read at least this many pages (nightly deep read).
 * opts.marginMinutes — how far before the last run to re-check (default 120).
 */
async function scrapeSource(sourceId, opts = {}) {
    const [sourceRows] = await pool.execute(
        'SELECT * FROM tender_sources WHERE id = ?',
        [sourceId]
    );
    const source = sourceRows[0];
    if (!source || !source.is_active) return;

    // Runs left "running" by a crashed/restarted process never finish — close them out.
    await closeStaleRuns(sourceId);
    // Don't start a second scrape of the same source while one is still running
    // (e.g. the long first GeM import and the hourly scheduler).
    const [active] = await pool.execute(
        "SELECT id FROM scrape_runs WHERE source_id = ? AND status = 'running' LIMIT 1",
        [sourceId]
    );
    if (active.length) {
        console.log(`[Scrape] ${source.name}: a scrape is already running, skipping`);
        return;
    }

    const runId = uuidv4();
    const runStartedAt = new Date(Date.now() - 60 * 1000);
    await pool.execute(
        'INSERT INTO scrape_runs (id, source_id, status, started_at, heartbeat_at) VALUES (?, ?, ?, NOW(), NOW())',
        [runId, sourceId, 'running']
    );

    let tendersFound = 0;
    let tendersNew = 0;
    let tendersSkipped = 0;
    // Same tender seen on this source and already stored from another; stored tenders updated
    let tendersMerged = 0;
    let tendersUpdated = 0;
    let timedOut = false;
    try {
        const adapterConfig = typeof source.config === 'string' ? JSON.parse(source.config) : source.config;
        const adapter = getAdapter(source.adapter_type || 'generic', source.base_url, adapterConfig);

        // Adapters can opt in to larger crawls (GeM: thousands of pages)
        // opts.minPages: the nightly deep read goes further down long lists than the hourly run (5 pages)
        const maxPages = Math.max(opts.minPages || 0, opts.maxPages || adapterConfig?.maxPages || adapter.maxPages || 5);
        // Incremental runs: listings come newest-first, so stop once a whole page
        // is older than the previous run (minus a safety margin, 2h by default).
        const marginMs = (opts.marginMinutes ?? 120) * 60 * 1000;
        const cutoff = adapter.incrementalByDate && !opts.full && source.last_scraped_at
            ? new Date(new Date(source.last_scraped_at).getTime() - marginMs)
            : null;

        const deadline = opts.maxMinutes ? Date.now() + opts.maxMinutes * 60 * 1000 : Infinity;
        for (let page = 1; page <= maxPages; page++) {
            if (Date.now() > deadline) {
                console.log(`[Scrape] ${source.name}: time limit (${opts.maxMinutes} min) reached at page ${page}; the next run continues`);
                timedOut = true;
                break;
            }
            if (page > 1 && adapter.pageDelayMs)
                await sleep(adapter.pageDelayMs);
            let listings = await adapter.fetchListings(page);
            // Long crawls: one hiccup shouldn't end the whole run
            if (!listings.length && adapter.retryOnEmpty) {
                await sleep(5000);
                listings = await adapter.fetchListings(page);
            }
            if (!listings.length) break;
            tendersFound += listings.length;
            const skew = adapter.listingDateSkewMs || 0;
            // Undated listings can't tell us anything, so judge the page by the dated ones
            const dated = listings.filter((l) => l.issueDate && !Number.isNaN(new Date(l.issueDate).getTime()));
            const pageIsOld = !!cutoff && dated.length > 0 && dated.every((l) => new Date(l.issueDate).getTime() - skew < cutoff.getTime());

            for (const listing of listings) {
                // Already stored? Same source's own number, an official ID shared with a stored
                // tender (GeM bid number, CPPP Tender ID), or — on another source — the same work,
                // buyer and closing day. Then: ONE entry, note where else it is published, and
                // bring it up to date (later closing date, missing facts, extra documents).
                const same = await crossSource.findSame(listing, source.id);
                if (same) {
                    const own = same.tender.source_id === source.id;
                    let sameDetail = {};
                    if (!own) {
                        const firstTime = await crossSource.recordAlias(same.tender.id, source.id, listing);
                        // This source's details once: its documents and IDs
                        if (firstTime && (listing.detailUrl || listing.sourceUrl) && !adapter.skipDetail) {
                            try { sameDetail = await adapter.fetchDetail(listing.detailUrl || listing.sourceUrl); }
                            catch (e) { console.log(`  [Detail] Failed for "${listing.title?.substring(0, 50)}": ${e.message}`); }
                        }
                        tendersMerged++;
                    }
                    const changes = await crossSource.updateFromSource(same.tender, listing, sameDetail, { ownSource: own, sourceName: source.name });
                    if (Object.keys(changes).length) tendersUpdated++;
                    continue;
                }

                // Categorise up front: some sources (GeM) only keep tenders that
                // fall into one of our categories.
                const categories = detectCategories([
                    listing.title,
                    listing.nameOfWork,
                    listing.scopeOfWork,
                    listing.clientName,
                ].filter(Boolean).join(' '));
                if (adapter.requireCategory && categories.length === 0) {
                    tendersSkipped++;
                    continue;
                }

                // Check keyword filter
                const shouldShortlist = await filterTender({
                    title: listing.title,
                    nameOfWork: listing.nameOfWork || '',
                    scopeOfWork: listing.scopeOfWork || '',
                });
                // Whole-portal sources (config.keywordsOnly: Coal India, NTPC, IOCL, Defence, the
                // full CPPP / eTenders / Mahatenders lists) keep only company-keyword matches
                if (adapterConfig?.keywordsOnly && !shouldShortlist) {
                    tendersSkipped++;
                    continue;
                }

                // Fetch detail if URL available
                let detail = {};
                // detailUrl: a separate details address when sourceUrl is the human-facing page
                if ((listing.detailUrl || listing.sourceUrl) && !adapter.skipDetail) {
                    try {
                        detail = await adapter.fetchDetail(listing.detailUrl || listing.sourceUrl);
                        if (detail.estimatedProjectCost) {
                            console.log(`  [Detail] Got estimated cost: ${detail.estimatedProjectCost} for "${listing.title?.substring(0, 50)}"`);
                        }
                    } catch (detailErr) {
                        console.log(`  [Detail] Failed for "${listing.title?.substring(0, 50)}": ${detailErr.message}`);
                    }
                }

                // Estimated cost: only what the tender states — its portal's field, or its own text when that
                // text labels the amount as the estimated cost. Never a guess (no EMD × 50 / fee × 500).
                const officialCost = listing.estimatedProjectCost || detail.estimatedProjectCost || null;
                const textCost = officialCost ? null : amounts.costFromText([listing.title, listing.nameOfWork, detail.nameOfWork, detail.scopeOfWork].filter(Boolean).join(' '));
                const cost = officialCost
                    ? { amount: officialCost, source: amounts.sourceFor(source.adapter_type === 'gem' ? 'GeM' : source.name) }
                    : textCost ? { amount: textCost, source: 'tender_text' } : { amount: null, source: null };
                const tenderId = uuidv4();
                await pool.execute(
                    `INSERT INTO tenders (
                        id, reference_no, title, name_of_work, client_name, issued_by,
                        location, state, estimated_project_cost, estimated_cost_currency,
                        emd_amount, tender_fee, issue_date, submission_end_date,
                        scope_of_work, source_id, source_url, status, is_shortlisted,
                        estimated_cost_source, emd_source, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
                    [
                        tenderId,
                        listing.referenceNo || null,
                        listing.title,
                        detail.nameOfWork || listing.nameOfWork || null,
                        detail.clientName || listing.clientName || null,
                        detail.issuedBy || listing.issuedBy || null,
                        detail.location || listing.location || null,
                        detail.state || listing.state || null,
                        cost.amount,
                        listing.estimatedCostCurrency || 'INR',
                        detail.emdAmount || listing.emdAmount || null,
                        detail.tenderFee || listing.tenderFee || null,
                        listing.issueDate || null,
                        listing.submissionEndDate || null,
                        detail.scopeOfWork || listing.scopeOfWork || null,
                        source.id,
                        listing.sourceUrl || null,
                        // never shortlisted automatically (4 Dec 2026): Shortlisted = starred by a person;
                        // keyword matches are shown by their priority badge (is_priority)
                        'new',
                        0,
                        cost.source,
                        (detail.emdAmount || listing.emdAmount) ? amounts.sourceFor(source.adapter_type === 'gem' ? 'GeM' : source.name) : null,
                    ]
                );

                // Its official IDs (GeM / CPPP numbers) — so other sources find it later
                await crossSource.rememberIds(tenderId, crossSource.listingIds(listing, detail));

                // Auto-tag with detected categories (listing + detail text)
                const detailCategories = detectCategories([detail.nameOfWork, detail.scopeOfWork].filter(Boolean).join(' '));
                const allCategories = [...categories, ...detailCategories.filter((d) => !categories.some((c) => c.category === d.category))];
                for (const cat of allCategories) {
                    try {
                        await pool.execute(
                            'INSERT IGNORE INTO tender_tags (id, tender_id, tag_name, created_at) VALUES (?, ?, ?, NOW())',
                            [uuidv4(), tenderId, cat.category]
                        );
                    } catch { } // ignore duplicates
                }

                // Create document refs
                const docs = detail.documents || listing.documents || [];
                for (const doc of docs) {
                    // storage_key 'source': listed under the source's files (not "uploaded by your team");
                    // ocr_status 'skipped': the AI extraction job (paid API calls) leaves them alone
                    await pool.execute(
                        "INSERT INTO tender_documents (id, tender_id, file_name, file_path, file_type, storage_key, ocr_status, created_at) VALUES (?, ?, ?, ?, ?, 'source', 'skipped', NOW())",
                        [uuidv4(), tenderId, String(doc.name || 'Document').slice(0, 255), doc.url, doc.fileType || null]
                    );
                }
                tendersNew++;
            }

            // Heartbeat every page so a stalled run can be detected
            await pool.execute('UPDATE scrape_runs SET heartbeat_at = NOW() WHERE id = ?', [runId]);
            // Long crawls: keep the run's counters current so progress is visible
            if (page % 20 === 0) {
                await pool.execute('UPDATE scrape_runs SET tenders_found = ?, tenders_new = ? WHERE id = ?', [tendersFound, tendersNew, runId]);
                console.log(`[Scrape] ${source.name}: page ${page}, ${tendersFound} read, ${tendersNew} saved, ${tendersSkipped} outside our categories`);
            }
            if (pageIsOld) {
                console.log(`[Scrape] ${source.name}: reached listings older than the last run, stopping at page ${page}`);
                break;
            }
        }
        if (tendersSkipped)
            console.log(`[Scrape] ${source.name}: skipped ${tendersSkipped} listings that match none of our categories`);
        if (tendersMerged || tendersUpdated)
            console.log(`[Scrape] ${source.name}: ${tendersMerged} already stored from another source (linked), ${tendersUpdated} stored tender(s) updated`);

        // A run that read nothing at all didn't really work — record why
        const emptyRun = tendersFound === 0 && adapter.lastError;
        // A run that read its list but the portal has stopped updating that list (gem_cppp): "completed",
        // with the reason noted, and counted as a source problem so the Sources page and alerts show it
        const notice = !emptyRun && tendersFound > 0 && typeof adapter.runNotice === 'function' ? adapter.runNotice() : null;
        if (notice) console.warn(`[Scrape] ${source.name}: ${notice}`);
        await pool.execute(
            'UPDATE scrape_runs SET status = ?, tenders_found = ?, tenders_new = ?, error_log = ?, completed_at = NOW() WHERE id = ?',
            [emptyRun ? 'failed' : 'completed', tendersFound, tendersNew, emptyRun ? adapter.lastError : notice, runId]
        );
        // Flag new tenders in priority categories so they're listed first
        await require('../services/priority.service').refreshPriority({ since: runStartedAt })
            .catch((e) => console.error('[Priority] refresh failed:', e.message));
        if (emptyRun)
            console.warn(`[Scrape] ${source.name}: read nothing — ${adapter.lastError}`);
        // Tell the admins if the source stops working (and when it works again). GeM's frequent
        // sync often has nothing new, so "read nothing" alone only counts for the other sources.
        await require('../services/sourceHealth.service').recordRun(source, {
            found: source.adapter_type === 'gem' && !emptyRun ? Math.max(tendersFound, 1) : tendersFound,
            error: emptyRun ? adapter.lastError : notice,
        });
        // A run cut short didn't reach the previous run's bids, so don't move
        // the "caught up to" mark (the next run re-reads from the same point)
        if (!timedOut && !emptyRun)
            await pool.execute(
                'UPDATE tender_sources SET last_scraped_at = NOW() WHERE id = ?',
                [sourceId]
            );
        return { found: tendersFound, new: tendersNew, error: emptyRun ? adapter.lastError : null };
    }
    catch (err) {
        await pool.execute(
            'UPDATE scrape_runs SET status = ?, error_log = ?, completed_at = NOW(), tenders_found = ?, tenders_new = ? WHERE id = ?',
            ['failed', err.message, tendersFound, tendersNew, runId]
        );
        console.error(`Scrape failed for source ${source.name}:`, err);
        await require('../services/sourceHealth.service').recordRun(source, { found: 0, error: err.code || err.message });
        return { found: 0, new: 0, error: err.code || err.message };
    }
}

// Progress of the "all sources" run (hourly job or the Refresh button), for GET /sources/scrape-all/status
let allRun = { running: false, startedAt: null, finishedAt: null, total: 0, done: 0, current: null, failed: [] };
let allRunPromise = null;

// The live (not stored) regions the Refresh button also reads again: id in sources/index.js → module
const LIVE_REFRESH = ['eunational', 'fts', 'worldbank', 'mideast', 'southamerica', 'northamerica', 'southeastasia'];
const LIVE_LABEL = { eunational: 'Europe national portals', fts: 'UK (Find a Tender)', worldbank: 'World Bank', mideast: 'Middle East', southamerica: 'South America', northamerica: 'North America', southeastasia: 'Southeast Asia' };
const LIVE_WAIT_MS = 90 * 1000; // the run is "done" after this; slower live portals finish in the background

/**
 * Every active source at once — the hourly job and the Refresh button.
 * Stored sources (GeM, CPPP, eTenders, ports, state portals …): one queue per website (sources on
 * the same portal one after another, so no site gets parallel requests), up to 8 websites at a
 * time. opts.quick (the Refresh button): only the newest pages of each source (3 pages, at most 2
 * minutes a source) — new tenders are on the first pages.
 * Live regions (Europe national portals, UK, World Bank, Middle East, South / North America,
 * Southeast Asia): each is read again in parallel; their new tenders are counted from the ids
 * listed before and after. The run counts as done when the stored sources are and the live ones
 * have finished or 90 s have passed (big live lists — Brazil's PNCP, SAM.gov — keep loading in the
 * background and appear in the list when ready).
 * A second call while one runs joins it.
 */
function scrapeAllSources(opts = {}) {
    if (allRunPromise) return allRunPromise;
    allRunPromise = (async () => {
        const [sources] = await pool.execute(
            'SELECT * FROM tender_sources WHERE is_active = 1 ORDER BY priority DESC'
        );
        const live = require('../sources');
        // Live regions only when a person presses Refresh (quick / withLive). The hourly scheduled run
        // leaves them to their own timers: reloading all of them at :00 on top of their timers and the
        // stored sources pushed the live server past its 512 MB (2 Dec 2026: restarts every ~20 min).
        const liveIds = opts.quick || opts.withLive ? LIVE_REFRESH.filter((id) => live.isActive(id)) : [];
        allRun = {
            running: true, startedAt: new Date(), finishedAt: null, quick: !!opts.quick,
            total: sources.length + liveIds.length, done: 0, current: null, failed: [],
            live: Object.fromEntries(liveIds.map((id) => [id, { label: LIVE_LABEL[id], status: 'running', new: 0 }])),
            liveNew: 0,
        };
        const run = allRun; // a later run replaces allRun; this one keeps writing to its own object
        // --- live regions, in parallel ---
        const modules = { eunational: live.europe, fts: live.fts, worldbank: live.worldbank, mideast: live.middleeast, southamerica: live.southamerica, northamerica: live.northamerica, southeastasia: live.southeastasia };
        const liveJobs = liveIds.map(async (id) => {
            const m = modules[id];
            const before = new Set(m.liveIds ? m.liveIds() : []);
            try {
                await m.sync();
                // (a list still empty before — first load after a server start — has no "new" tenders)
                const added = before.size ? (m.liveIds ? m.liveIds() : []).filter((x) => !before.has(x)).length : 0;
                run.live[id] = { ...run.live[id], status: 'done', new: added };
                run.liveNew += added;
            }
            catch (err) {
                run.live[id] = { ...run.live[id], status: 'failed', error: err.message };
                run.failed.push(LIVE_LABEL[id]);
            }
            run.done++;
        });
        // --- stored sources: one queue per website, 8 websites at a time ---
        const hostOf = (s) => { try { const cfg = typeof s.config === 'string' ? JSON.parse(s.config) : s.config; return new URL((cfg && cfg.host) || s.base_url).host; } catch { return s.base_url; } };
        const queues = new Map();
        for (const s of sources) { const h = hostOf(s); if (!queues.has(h)) queues.set(h, []); queues.get(h).push(s); }
        const hosts = [...queues.values()];
        const running = new Set();
        const scrapeOpts = opts.quick ? { maxPages: 3, maxMinutes: 2 } : {};
        // A website that is down (timed out, unreachable, under maintenance) for one source is down
        // for the others on it too: the rest of its queue is skipped in a quick run instead of
        // each waiting out its own time-outs (etenders.gov.in holds 8 sources)
        const DOWN = /time ?out|ETIMEDOUT|ECONNABORTED|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|Unreachable|MAINTENANCE|PORTAL DOWN|HTTP 50[234]/i;
        const worker = async () => {
            for (let q = hosts.shift(); q; q = hosts.shift()) {
                let down = null;
                for (const source of q) {
                    if (down) {
                        run.failed.push(`${source.name} (site down: ${down})`);
                        run.done++;
                        continue;
                    }
                    running.add(source.name);
                    run.current = [...running].slice(0, 3).join(', ');
                    try {
                        const r = await scrapeSource(source.id, scrapeOpts);
                        if (r?.error) {
                            run.failed.push(source.name);
                            if (opts.quick && DOWN.test(r.error)) down = String(r.error).slice(0, 60);
                        }
                    }
                    catch (err) {
                        run.failed.push(source.name);
                        console.error(`Failed to scrape source ${source.name}:`, err.message);
                    }
                    running.delete(source.name);
                    run.done++;
                }
            }
        };
        // 8 portals at a time locally; 4 on the live server (Render, 512 MB) so a run stays small
        await Promise.all(Array.from({ length: Math.min(process.env.RENDER ? 4 : 8, hosts.length || 1) }, worker));
        // live regions: wait for them, up to 90 s after the run started
        const left = LIVE_WAIT_MS - (Date.now() - run.startedAt.getTime());
        if (left > 0) await Promise.race([Promise.all(liveJobs), new Promise((r) => setTimeout(r, left))]);
        for (const [id, st] of Object.entries(run.live)) if (st.status === 'running') run.live[id] = { ...st, status: 'background' };
    })().finally(() => {
        allRun = { ...allRun, running: false, current: null, finishedAt: new Date() };
        allRunPromise = null;
    });
    return allRunPromise;
}

/** Where the "all sources" run is, and how many tenders it has added so far (stored + live). */
async function getScrapeAllStatus() {
    let stored = 0;
    if (allRun.startedAt) {
        const [[r]] = await pool.query('SELECT COUNT(*) AS n FROM tenders WHERE created_at >= ?', [allRun.startedAt]);
        stored = Number(r.n);
    }
    return { ...allRun, storedNew: stored, newTenders: stored + (allRun.liveNew || 0) };
}
exports.getScrapeAllStatus = getScrapeAllStatus;

/**
 * Live GeM sync: fetch only bids published since the last run (newest-first,
 * stops at older pages). Runs every few minutes; skips if one is still going.
 */
/**
 * Nightly deep read: every active non-GeM source, one after another, at least 20 listing pages
 * (the hourly run reads 5), up to 8 minutes each. Stored tenders it meets are brought up to date by
 * crossSource.updateFromSource (extensions, earlier deadlines, changed amounts, new files).
 */
async function deepReadAllSources() {
    const [sources] = await pool.execute(
        "SELECT id, name FROM tender_sources WHERE is_active = 1 AND adapter_type <> 'gem' ORDER BY name");
    const started = Date.now();
    for (const s of sources) {
        try { await scrapeSource(s.id, { minPages: 20, maxMinutes: 8 }); }
        catch (err) { console.error(`[Deep read] ${s.name} failed:`, err.message); }
    }
    console.log(`[Deep read] ${sources.length} sources read to 20 pages in ${Math.round((Date.now() - started) / 60000)} min`);
}
exports.deepReadAllSources = deepReadAllSources;

async function syncGem(opts = {}) {
    const [sources] = await pool.execute(
        "SELECT id, name FROM tender_sources WHERE adapter_type = 'gem' AND is_active = 1"
    );
    for (const s of sources) {
        try {
            // Frequent runs only need a short overlap; the hourly scrape re-checks 2h
            await scrapeSource(s.id, { marginMinutes: 10, maxMinutes: 4, ...opts });
        }
        catch (err) {
            console.error(`[GeM sync] ${s.name} failed:`, err.message);
        }
    }
}

/** Latest GeM sync result, for the "Live" indicator and /health. */
async function getGemSyncStatus() {
    const [rows] = await pool.execute(
        `SELECT r.status, r.started_at, r.completed_at, r.tenders_found, r.tenders_new, r.error_log
           FROM scrape_runs r JOIN tender_sources s ON s.id = r.source_id
          WHERE s.adapter_type = 'gem'
          ORDER BY r.started_at DESC LIMIT 5`
    );
    const last = rows[0];
    const lastOk = rows.find((r) => r.status === 'completed');
    return {
        running: last?.status === 'running',
        last_status: last?.status || null,
        last_run_at: last?.started_at || null,
        last_success_at: lastOk?.completed_at || null,
        last_new: lastOk ? Number(lastOk.tenders_new || 0) : null,
        last_read: lastOk ? Number(lastOk.tenders_found || 0) : null,
        last_error: last?.status === 'failed' ? String(last.error_log || '').slice(0, 200) : null,
    };
}

async function cleanupOldRuns() {
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    await pool.execute(
        'DELETE FROM scrape_runs WHERE started_at < ?',
        [thirtyDaysAgo]
    );
}

/*
 * Sources TenderIQ adds by itself (once per database — local and live — at server
 * start, recorded in app_migrations so a source an admin deletes doesn't come back).
 */
const BUILT_IN_SOURCES = [
    // Whole NIC (GePNIC) portals, every organisation's "Latest Active Tenders", keeping only the
    // tenders that match the company keywords (config.keywordsOnly). Newest 25 pages (500
    // tenders) a run; the buyer is each row's organisation. (30 Nov 2026: NIC showed "Portal
    // Under Maintenance" on these — the reader reports that and works again when they are back.)
    ...[
        ['source_coalindia_2026_11', 'Coal India eProcurement', 'https://coalindiatenders.nic.in', 'nic_state', 'Coal India'],
        ['source_ntpc_2026_11', 'NTPC eProcurement', 'https://eprocurentpc.nic.in', 'nic_state', 'NTPC'],
        ['source_iocl_2026_11', 'Indian Oil (IOCL) eProcurement', 'https://iocletenders.nic.in', 'nic_state', 'Indian Oil'],
        ['source_defproc_2026_11', 'Defence eProcurement', 'https://defproc.gov.in', 'nic_state', 'Defence'],
        ['source_cppp_all_2026_11', 'CPPP eProcure (all organisations)', 'https://eprocure.gov.in', 'etenders', 'CPPP'],
        ['source_etenders_all_2026_11', 'eTenders CPSEs (all organisations)', 'https://etenders.gov.in', 'etenders', 'eTenders'],
    ].map(([migration, name, host, adapter, label]) => ({
        migration, name, base_url: host, adapter_type: adapter, scrape_interval_minutes: 120, priority: 5,
        config: { host, allOrgs: true, keywordsOnly: true, maxPages: 25, label, state: label === 'Maharashtra' ? 'Maharashtra' : '' },
    })),
    {
        // CPPP's own lists (eprocure.gov.in) need a CAPTCHA since Dec 2026; GeM publishes CPPP tenders
        // on a public page (gem.gov.in/cppp, allowed by its robots.txt). Mostly Railways / NTPC /
        // defence, so only company-keyword matches are kept. 14 Dec 2026.
        migration: 'source_gem_cppp_2026_12',
        name: 'CPPP via GeM (gem.gov.in/cppp)',
        base_url: 'https://gem.gov.in',
        adapter_type: 'gem_cppp',
        scrape_interval_minutes: 360,
        priority: 6,
        // keyword matches only (user's request, 15 Dec 2026 — after briefly keeping every tender)
        config: { keywordsOnly: true, website: 'https://gem.gov.in/cppp', tenders_page: 'https://gem.gov.in/cppp' },
    },
    {
        migration: 'source_mumbai_port_2026_11',
        name: 'Mumbai Port Authority',
        base_url: 'https://mumbaiport.gov.in',
        adapter_type: 'mbpt',
        scrape_interval_minutes: 60,
        priority: 8,
        config: { org: 'Mumbai Port Authority', location: 'Mumbai', state: 'Maharashtra' },
    },
    {
        migration: 'source_jnpa_cppp_2026_11',
        name: 'JNPA (Jawaharlal Nehru Port)',
        base_url: 'https://eprocure.gov.in',
        adapter_type: 'cppp_org',
        scrape_interval_minutes: 60,
        priority: 8,
        config: { org: 'Jawaharlal Nehru Port Trust', location: 'Navi Mumbai', state: 'Maharashtra' },
    },
    // Ports and maritime bodies that publish organisation-wise on CPPP (eprocure.gov.in) / eTenders.
    // `org` is the name exactly as the portal's "Tenders by Organisation" page lists it.
    // No location → the city comes from the tender's own words (national bodies work everywhere).
    ...[
        ['kolkata', 'Syama Prasad Mookerjee Port (Kolkata / Haldia)', 'cppp_org', 'Kolkata Port Trust', 'Kolkata', 'West Bengal'],
        ['new_mangalore', 'New Mangalore Port', 'cppp_org', 'New Mangalore Port Trust', 'Mangaluru', 'Karnataka'],
        ['chennai', 'Chennai Port', 'cppp_org', 'Chennai Port Trust', 'Chennai', 'Tamil Nadu'],
        ['mormugao', 'Mormugao Port', 'cppp_org', 'Mormugao Port Authority', 'Mormugao', 'Goa'],
        ['mumbai_cppp', 'Mumbai Port (CPPP)', 'cppp_org', 'Mumbai Port Trust', 'Mumbai', 'Maharashtra'],
        ['iwai', 'IWAI (Inland Waterways Authority)', 'cppp_org', 'Inland Waterways Authority of India,MoS', null, null],
        ['ipa', 'Indian Ports Association', 'cppp_org', 'Indian Ports Association', null, null],
        ['alhw', 'Andaman Lakshadweep Harbour Works', 'cppp_org', 'Andaman Lakshadweep Harbour Works', 'Port Blair', 'Andaman and Nicobar Islands'],
        ['dgll', 'DG Lighthouses and Lightships', 'cppp_org', 'Directorate General of Lighthouses and Lightships', null, null],
        ['dgs', 'DG Shipping', 'cppp_org', 'Directorate General of Shipping', null, null],
        ['cochin_shipyard', 'Cochin Shipyard', 'etenders', 'Cochin Shipyard Limited', 'Kochi', 'Kerala'],
    ].map(([key, name, adapter, org, location, state]) => ({
        migration: `source_${key}_2026_11`,
        name,
        base_url: adapter === 'etenders' ? 'https://etenders.gov.in' : 'https://eprocure.gov.in',
        adapter_type: adapter,
        scrape_interval_minutes: 60,
        priority: 7,
        config: { org, ...(location ? { location } : {}), ...(state ? { state } : {}) },
    })),
    // Maritime boards, harbour engineering and coastal bodies on the
    // state e-procurement portals. No city: these bodies work along the whole coast, so the
    // city comes from each tender's own words; the state is known.
    ...[
        ['mmb', 'Maharashtra Maritime Board', 'https://mahatenders.gov.in', 'Maharashtra Maritime Board Mumbai', 'Maharashtra'],
        ['tn_minor_ports', 'Tamil Nadu Minor Ports (TN Maritime Board)', 'https://tntenders.gov.in', 'Minor Ports', 'Tamil Nadu'],
        ['kl_hed', 'Kerala Harbour Engineering Department', 'https://etenders.kerala.gov.in', 'Harbour Engineering Department', 'Kerala'],
        ['kmb', 'Kerala Maritime Board', 'https://etenders.kerala.gov.in', 'Kerala Maritime Board', 'Kerala'],
        ['vizhinjam', 'Vizhinjam International Seaport', 'https://etenders.kerala.gov.in', 'Vizhinjam International Seaport Ltd', 'Kerala'],
        ['kl_coastal', 'Kerala Coastal Area Development Corp.', 'https://etenders.kerala.gov.in', 'Kerala State Coastal Area Development Corporation', 'Kerala'],
        ['kl_water_transport', 'Kerala State Water Transport', 'https://etenders.kerala.gov.in', 'State Water Transport Department', 'Kerala'],
        ['od_ports', 'Odisha Ports and Inland Water Transport', 'https://tendersodisha.gov.in', 'Directorate of Ports and IWT', 'Odisha'],
    ].map(([key, name, host, org, state]) => ({
        migration: `source_${key}_2026_11`,
        name,
        base_url: host,
        adapter_type: 'nic_state',
        scrape_interval_minutes: 60,
        priority: 7,
        config: { host, org, state, ...(key === 'vizhinjam' ? { location: 'Vizhinjam' } : {}) },
    })),
    {
        // Karnataka's ports and inland waterways (the Karnataka Maritime Board's works) on KPPP
        migration: 'source_karnataka_ports_2026_11',
        name: 'Karnataka Ports and Inland Water Transport (KPPP)',
        base_url: 'https://kppp.karnataka.gov.in',
        adapter_type: 'kppp',
        scrape_interval_minutes: 60,
        priority: 7,
        config: { org: 'Infrastructure Development Ports And Inland Water Transport Department', deptIds: [43] },
    },
    {
        // Andhra Pradesh Maritime Board ("PORT DEPARTMENT" on the portal) and the AP Inland
        // Waterways Authority, plus clearly marine works of any AP department
        migration: 'source_ap_eproc_2026_11',
        name: 'Andhra Pradesh Maritime Board (AP eProcurement)',
        base_url: 'https://tender.apeprocurement.gov.in',
        adapter_type: 'apeproc',
        scrape_interval_minutes: 60,
        priority: 7,
        config: {
            org: 'Andhra Pradesh Maritime Board',
            departments: ['PORT DEPARTMENT', 'Andhra Pradesh Inland Waterways Authority'],
            buyers: [{ match: '^PORT DEPARTMENT', name: 'Andhra Pradesh Maritime Board' }],
            marineFromAll: true,
        },
    },
    {
        migration: 'source_gmb_2026_11',
        name: 'Gujarat Maritime Board',
        base_url: 'https://gmbports.org',
        adapter_type: 'gmb',
        scrape_interval_minutes: 60,
        priority: 7,
        config: { org: 'Gujarat Maritime Board', state: 'Gujarat' },
    },
    {
        migration: 'source_cochin_port_2026_11',
        name: 'Cochin Port Authority',
        base_url: 'https://cochinport.gov.in',
        adapter_type: 'copa',
        scrape_interval_minutes: 60,
        priority: 8,
        config: { org: 'Cochin Port Authority', location: 'Kochi', state: 'Kerala' },
    },
    // The ports' / agencies' own websites: a second route besides CPPP, which carries the same
    // tenders (merged into one entry by tender number) — when CPPP is down these still come in
    ...[
        ['source_site_dci_2026_12', 'Dredging Corporation of India (own website)', 'https://dredge-india.com', 'dci', 'Dredging Corporation of India', 'Visakhapatnam', 'Andhra Pradesh'],
        ['source_site_paradip_2026_12', 'Paradip Port Authority (own website)', 'https://paradipport.gov.in', 'paradip', 'Paradip Port Authority', 'Paradip', 'Odisha'],
        ['source_site_nmpa_2026_12', 'New Mangalore Port Authority (own website)', 'https://newmangaloreport.gov.in', 'nmpa', 'New Mangalore Port Authority', 'Mangaluru', 'Karnataka'],
        ['source_site_kamarajar_2026_12', 'Kamarajar Port Limited (own website)', 'https://www.kamarajarport.in', 'kamarajar', 'Kamarajar Port Limited', 'Chennai (Ennore)', 'Tamil Nadu'],
    ].map(([migration, name, base_url, site, org, location, state]) => ({
        migration, name, base_url, adapter_type: 'port_site', scrape_interval_minutes: 60, priority: 8,
        config: { site, org, location, state },
    })),
    {
        migration: 'source_deendayal_port_2026_11',
        name: 'Deendayal Port Authority (Kandla)',
        base_url: 'https://www.deendayalport.gov.in',
        adapter_type: 'dpa',
        scrape_interval_minutes: 60,
        priority: 8,
        config: { org: 'Deendayal Port Authority', location: 'Kandla', state: 'Gujarat' },
    },
    {
        // CPPP lists Paradip Port, Dredging Corporation of India and Kamarajar (Ennore) Port under
        // "Ministry of Shipping"; each tender is stored with its own buyer and place
        migration: 'source_mos_2026_11',
        name: 'Paradip Port, DCI and Kamarajar Port (CPPP)',
        base_url: 'https://eprocure.gov.in',
        adapter_type: 'cppp_org',
        scrape_interval_minutes: 60,
        priority: 7,
        config: {
            org: 'Ministry of Shipping',
            buyers: [
                { match: '\\bPPT\\b|Paradip', buyer: 'Paradip Port Authority', location: 'Paradip', state: 'Odisha' },
                { match: 'Dredging Corporation', buyer: 'Dredging Corporation of India', location: 'Visakhapatnam', state: 'Andhra Pradesh' },
                { match: 'Ennore|Kamarajar', buyer: 'Kamarajar Port Limited', location: 'Chennai', state: 'Tamil Nadu' },
            ],
        },
    },
];
async function ensureBuiltInSources() {
    await pool.query(`CREATE TABLE IF NOT EXISTS app_migrations (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        applied_at DATETIME NOT NULL,
        note VARCHAR(255) NULL
    )`);
    const added = [];
    for (const s of BUILT_IN_SOURCES) {
        const [[done]] = await pool.query('SELECT id FROM app_migrations WHERE id = ?', [s.migration]);
        if (done) continue;
        // Same name, or the same reader already set up for the same organisation
        // (whole-portal sources have no org: matched by name only)
        const [[exists]] = s.config.org
            ? await pool.query('SELECT id FROM tender_sources WHERE name = ? OR (adapter_type = ? AND config LIKE ?) LIMIT 1',
                [s.name, s.adapter_type, `%${JSON.stringify(s.config.org).slice(1, -1)}%`])
            : await pool.query('SELECT id FROM tender_sources WHERE name = ? LIMIT 1', [s.name]);
        if (!exists) {
            await pool.query(
                `INSERT INTO tender_sources (id, name, base_url, adapter_type, is_active, scrape_interval_minutes, config, priority, created_at, updated_at)
                 VALUES (?, ?, ?, ?, 1, ?, ?, ?, NOW(), NOW())`,
                [uuidv4(), s.name, s.base_url, s.adapter_type, s.scrape_interval_minutes, JSON.stringify(s.config), s.priority]);
            added.push(s.name);
        }
        await pool.query('INSERT INTO app_migrations (id, applied_at, note) VALUES (?, NOW(), ?)', [s.migration, exists ? 'already there' : 'source added']);
    }
    if (added.length) console.log(`[Sources] added: ${added.join(', ')}`);
    // Each source's official website and tender page (shown on Admin → Sources; only where missing)
    await require('../services/sourceWebsites').ensureSourceWebsites().catch((e) => console.error('[Sources] official websites not added:', e.message));
    // One time: IREPS (ireps.gov.in) forbids all robots in its robots.txt — TenderIQ respects
    // robots.txt, so its source is switched off (it read nothing anyway). An admin can see why in
    // the docs' "Not accessible" list.
    const [[irepsOff]] = await pool.query('SELECT id FROM app_migrations WHERE id = ?', ['ireps_off_robots_2026_11']);
    if (!irepsOff) {
        const [r] = await pool.query("UPDATE tender_sources SET is_active = 0, updated_at = NOW() WHERE adapter_type = 'ireps'");
        await pool.query('INSERT INTO app_migrations (id, applied_at, note) VALUES (?, NOW(), ?)', ['ireps_off_robots_2026_11', `IREPS switched off (robots.txt): ${r.affectedRows} source(s)`]);
    }
    // One time: mahatenders.gov.in's robots.txt forbids all robots since 1 Dec 2026 — its sources
    // (Maharashtra Maritime Board, all departments) are switched off.
    const [[mahaOff]] = await pool.query('SELECT id FROM app_migrations WHERE id = ?', ['mahatenders_off_robots_2026_12']);
    if (!mahaOff) {
        const [r] = await pool.query("UPDATE tender_sources SET is_active = 0, updated_at = NOW() WHERE base_url LIKE '%mahatenders.gov.in%' OR config LIKE '%mahatenders.gov.in%'");
        await pool.query('INSERT INTO app_migrations (id, applied_at, note) VALUES (?, NOW(), ?)', ['mahatenders_off_robots_2026_12', `Mahatenders switched off (robots.txt): ${r.affectedRows} source(s)`]);
    }
    // One time (user's request, 15 Dec 2026): CPPP via GeM keeps only tenders matching the company keywords again.
    // For a short while it kept every tender on GeM's CPPP list; those that match no keyword are removed — unless
    // someone has worked on them (star, note, comment, assessment, reminder, generated file) or another source also
    // lists them (an alias), which are kept.
    const [[cpppKw]] = await pool.query('SELECT id FROM app_migrations WHERE id = ?', ['gem_cppp_keywords_only_2026_12']);
    if (!cpppKw) {
        const note = await gemCpppKeywordsOnly().catch((e) => `failed: ${e.message}`);
        if (!/^failed/.test(note)) await pool.query('INSERT INTO app_migrations (id, applied_at, note) VALUES (?, NOW(), ?)', ['gem_cppp_keywords_only_2026_12', note.slice(0, 255)]);
        console.log(`[Sources] CPPP via GeM, keyword matches only: ${note}`);
    }
    await tidyPortalTenders();
    return added;
}
exports.ensureBuiltInSources = ensureBuiltInSources;
async function gemCpppKeywordsOnly() {
    const [srcs] = await pool.query("SELECT id, config FROM tender_sources WHERE adapter_type = 'gem_cppp'");
    for (const r of srcs) {
        const cfg = typeof r.config === 'string' ? JSON.parse(r.config || '{}') : (r.config || {});
        cfg.keywordsOnly = true;
        await pool.query('UPDATE tender_sources SET config = ?, updated_at = NOW() WHERE id = ?', [JSON.stringify(cfg), r.id]);
    }
    if (!srcs.length) return 'no CPPP via GeM source';
    const exists = async (table) => {
        const [[t]] = await pool.query("SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'tender_id'", [table]);
        return Number(t.n) > 0;
    };
    // work people did on a tender: never thrown away
    const worked = [];
    for (const t of ['tender_notes', 'tender_comments', 'tender_assessments', 'tender_reminders', 'generated_documents', 'tender_aliases']) {
        if (await exists(t)) worked.push(`NOT EXISTS (SELECT 1 FROM ${t} w WHERE w.tender_id = t.id)`);
    }
    const [rows] = await pool.query(
        `SELECT t.id, t.title, t.name_of_work, t.scope_of_work FROM tenders t
          WHERE t.source_id IN (?) AND COALESCE(t.is_shortlisted, 0) = 0 AND t.assigned_to IS NULL
            ${worked.map((w) => `AND ${w}`).join(' ')}`, [srcs.map((r) => r.id)]);
    const drop = [];
    for (const r of rows) {
        if (!(await filterTender({ title: r.title, nameOfWork: r.name_of_work || '', scopeOfWork: r.scope_of_work || '' }))) drop.push(r.id);
    }
    if (drop.length) {
        // every table that points at a tender (tags, documents, identifiers, alerts …), then the tenders
        const [tables] = await pool.query(
            "SELECT DISTINCT TABLE_NAME AS t FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND COLUMN_NAME = 'tender_id' AND TABLE_NAME <> 'tenders'");
        for (let i = 0; i < drop.length; i += 200) {
            const ids = drop.slice(i, i + 200);
            for (const { t } of tables) await pool.query(`DELETE FROM \`${t}\` WHERE tender_id IN (?)`, [ids]).catch(() => {});
            await pool.query('DELETE FROM tenders WHERE id IN (?)', [ids]);
        }
    }
    return `${drop.length} tender(s) matching no keyword removed, ${rows.length - drop.length} kept`;
}
/**
 * One time: eTenders / CPPP organisation tenders read before the reader was fixed had
 * "[work] [office ref][2026_VPT_297883_1]" as their title and the office (not the port) as buyer.
 * Give them a clean title and the port as buyer, keeping the office in "issued by".
 */
async function tidyPortalTenders() {
    const id = 'tidy_portal_tenders_2026_11';
    const [[done]] = await pool.query('SELECT id FROM app_migrations WHERE id = ?', [id]);
    if (done) return;
    const [rows] = await pool.query(
        `SELECT t.id, t.title, t.client_name, s.config FROM tenders t JOIN tender_sources s ON s.id = t.source_id
         WHERE s.adapter_type IN ('etenders', 'cppp_org')`);
    let fixed = 0;
    for (const r of rows) {
        let cfg = r.config;
        if (typeof cfg === 'string') { try { cfg = JSON.parse(cfg); } catch { cfg = {}; } }
        const org = (cfg && cfg.org) || null;
        const parts = [...String(r.title || '').matchAll(/\[([^\]]*)\]/g)].map((m) => m[1].replace(/\s+/g, ' ').trim()).filter(Boolean);
        const hasId = parts.length >= 2 && /^\d{4}_[A-Z0-9]+_\d+_\d+$/i.test(parts[parts.length - 1]);
        const title = hasId ? parts[0] : null;
        const ref = hasId ? parts[parts.length - 1] : null;
        const moveBuyer = org && r.client_name && r.client_name !== org;
        if (!title && !moveBuyer) continue;
        await pool.query(
            `UPDATE tenders SET title = COALESCE(?, title), reference_no = COALESCE(?, reference_no),
                client_name = COALESCE(?, client_name), issued_by = COALESCE(?, issued_by) WHERE id = ?`,
            [title, ref, moveBuyer ? org : null, moveBuyer ? `${r.client_name}, ${org}` : null, r.id]);
        fixed++;
    }
    await pool.query('INSERT INTO app_migrations (id, applied_at, note) VALUES (?, NOW(), ?)', [id, `${fixed} tenders tidied`]);
    if (fixed) console.log(`[Sources] tidied ${fixed} eTenders/CPPP tenders (clean titles, port as buyer)`);
}
