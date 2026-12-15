"use strict";
/**
 * One tender, several sources.
 *
 * The same tender is often published in more than one place (a port's own website,
 * GeM, CPPP …). TenderIQ keeps ONE entry and records where else it is published:
 *
 *  - Same tender when it shares an official ID — a GeM bid number (GEM/2026/B/…) or a
 *    CPPP Tender ID (2026_MBPT_935770_1) — found in its reference, title, work, scope or
 *    details; or, on a different source, exactly the same work title + buyer + closing day.
 *    Local reference numbers ("CE.T.85/2026") are NOT used across sources: two buyers can
 *    use the same numbering. GeM bids with the same generic title but different numbers or
 *    buyers are different tenders and are never merged.
 *  - When a source shows a tender TenderIQ already has, the entry is updated with what is
 *    newer or missing: a later closing date (corrigendum / extension), missing value / EMD /
 *    fee / place, extra documents, the other IDs. A source can also move its OWN tender's
 *    closing date. Every change is written to the Audit Log ("Updated from source").
 *  - tender_aliases: where else each tender is published (source, its number, its link) —
 *    shown on the tender page and in the list ("Also on …").
 *  - tender_identifiers: the official IDs of every tender, for fast matching.
 */
const { v4: uuidv4 } = require('uuid');
const { pool } = require('../db');

/* ------------------------------------------------------------------ */
/*  Official IDs                                                        */
/* ------------------------------------------------------------------ */
const GEM_RE = /GEM\/\d{4}\/[A-Z]\/\d+/gi;
const CPP_RE = /\b\d{4}_[A-Z][A-Z0-9]{1,15}_\d{3,9}_\d{1,3}\b/gi;

/** GeM bid numbers and CPPP tender IDs mentioned anywhere in these texts. */
function officialIds(...texts) {
    const s = texts.filter(Boolean).join(' ');
    const ids = new Set();
    for (const m of s.match(GEM_RE) || []) ids.add(m.toUpperCase());
    for (const m of s.match(CPP_RE) || []) ids.add(m.toUpperCase());
    return [...ids];
}

const normTitle = (s) => String(s || '').toLowerCase()
    .replace(/\(qty:?\s*\d+\)/g, ' ')
    .replace(/^(tender|e-?tender|nit|rfp|eoi)\s*(no\.?|number)?\s*[:.-]?\s*/i, ' ')
    .replace(/[^a-z0-9]+/g, ' ').trim();
const normBuyer = (s) => String(s || '').toLowerCase()
    .replace(/\b(the|of|and|ltd|limited|authority|trust|board|port)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ').trim();

/* ------------------------------------------------------------------ */
/*  Schema + one-time clean-ups                                         */
/* ------------------------------------------------------------------ */
let ready = false;
let schemaPromise = null;
/** ensureSchema, run once even when several scrapes ask at the same time. */
function ensureSchemaOnce() {
    if (!schemaPromise) schemaPromise = ensureSchema().catch((e) => { schemaPromise = null; throw e; });
    return schemaPromise;
}

async function ensureSchema() {
    await pool.query(`CREATE TABLE IF NOT EXISTS tender_identifiers (
        ident VARCHAR(120) NOT NULL,
        tender_id VARCHAR(36) NOT NULL,
        PRIMARY KEY (ident, tender_id),
        KEY idx_tender_identifiers_tender (tender_id)
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS tender_aliases (
        id VARCHAR(36) NOT NULL PRIMARY KEY,
        tender_id VARCHAR(36) NOT NULL,
        source_id VARCHAR(36) NOT NULL,
        reference_no VARCHAR(255) NULL,
        source_url TEXT NULL,
        closing_date DATETIME NULL,
        first_seen_at DATETIME NOT NULL,
        last_seen_at DATETIME NOT NULL,
        UNIQUE KEY uq_tender_aliases (tender_id, source_id),
        KEY idx_tender_aliases_tender (tender_id)
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS app_migrations (
        id VARCHAR(64) NOT NULL PRIMARY KEY, applied_at DATETIME NOT NULL, note VARCHAR(255) NULL
    )`);
    await runOnce('identifiers_backfill_2026_11', backfillIdentifiers);
    await runOnce('cleanup_header_rows_2026_11', removeHeaderRows);
    ready = true;
    // One time (15 Dec 2026): merge tenders already stored twice by two sources (needs `ready`)
    setTimeout(() => runOnce('merge_duplicates_2026_12', async () => {
        const r = await mergeDuplicates();
        return `${r.merged.length} merged, ${r.skipped.length} left (both have an assessment sheet)`;
    }).catch((e) => console.error('[Sources] duplicate merge failed:', e.message)), 30 * 1000).unref?.();
}

async function runOnce(id, fn) {
    const [[done]] = await pool.query('SELECT id FROM app_migrations WHERE id = ?', [id]);
    if (done) return;
    const note = await fn();
    await pool.query('INSERT INTO app_migrations (id, applied_at, note) VALUES (?, NOW(), ?)', [id, String(note || '').slice(0, 255)]);
    console.log(`[Sources] ${id}: ${note}`);
}

/** Official IDs of every stored tender (one pass, batched inserts). */
async function backfillIdentifiers() {
    const [rows] = await pool.query('SELECT id, reference_no, title, name_of_work, scope_of_work FROM tenders');
    const pairs = [];
    for (const r of rows) for (const id of officialIds(r.reference_no, r.title, r.name_of_work, r.scope_of_work)) pairs.push([id, r.id]);
    for (let i = 0; i < pairs.length; i += 1000) {
        const chunk = pairs.slice(i, i + 1000);
        await pool.query(`INSERT IGNORE INTO tender_identifiers (ident, tender_id) VALUES ${chunk.map(() => '(?, ?)').join(', ')}`, chunk.flat());
    }
    return `${pairs.length} IDs for ${rows.length} tenders`;
}

/** The eTenders listing's own header row was once saved as a "tender" — remove those. */
async function removeHeaderRows() {
    const [rows] = await pool.query(
        `SELECT t.id FROM tenders t
          WHERE (t.title LIKE 'Title and Ref%' OR t.reference_no LIKE 'Title and Ref%')
            AND t.is_shortlisted = 0
            AND NOT EXISTS (SELECT 1 FROM tender_notes n WHERE n.tender_id = t.id)
            AND NOT EXISTS (SELECT 1 FROM tender_comments c WHERE c.tender_id = t.id)`);
    const ids = rows.map((r) => r.id);
    if (ids.length) {
        for (const table of ['tender_tags', 'tender_documents', 'tender_identifiers', 'tender_aliases']) {
            await pool.query(`DELETE FROM ${table} WHERE tender_id IN (?)`, [ids]);
        }
        await pool.query('DELETE FROM tenders WHERE id IN (?)', [ids]);
    }
    return `removed ${ids.length} header row(s)`;
}

/* ------------------------------------------------------------------ */
/*  Matching                                                            */
/* ------------------------------------------------------------------ */
/** Official IDs of a scraped listing (+ its details, when fetched). */
function listingIds(listing, detail = {}) {
    return officialIds(
        listing.referenceNo, listing.title, listing.nameOfWork, listing.scopeOfWork,
        (listing.alsoKnownAs || []).join(' '), detail.nameOfWork, detail.scopeOfWork);
}

const SELECT_TENDER = `SELECT t.id, t.source_id, t.reference_no, t.title, t.client_name, t.submission_end_date,
        t.estimated_project_cost, t.emd_amount, t.tender_fee, t.location, t.state, t.issued_by, t.scope_of_work
   FROM tenders t`;

/**
 * The stored tender this listing is, if any.
 * @returns {Promise<{ tender: object, how: 'reference'|'official id'|'title, buyer and closing day' } | null>}
 */
async function findSame(listing, sourceId) {
    // The matching tables must be ready: a scrape right after the server starts (or from a script) used to skip
    // rules 2 and 3 here and store a second copy of a tender another source already had (15 Dec 2026)
    if (!ready) await ensureSchemaOnce().catch((e) => console.error('[Sources] cross-source set-up failed:', e.message));
    // 1. The same source's own reference (how every source deduplicated before)
    if (listing.referenceNo) {
        const [[t]] = await pool.query(`${SELECT_TENDER} WHERE t.reference_no = ? AND t.source_id = ? LIMIT 1`, [listing.referenceNo, sourceId]);
        if (t) return { tender: t, how: 'reference' };
        // … or a copy of this source's that was merged into another entry (mergeDuplicates): it stays merged
        if (ready) {
            const [[m]] = await pool.query(
                `${SELECT_TENDER} JOIN tender_aliases al ON al.tender_id = t.id WHERE al.source_id = ? AND al.reference_no = ? LIMIT 1`,
                [sourceId, listing.referenceNo]);
            if (m) return { tender: m, how: 'reference' };
        }
    }
    // 2. An official ID shared with a stored tender (any source)
    const ids = ready ? listingIds(listing) : [];
    if (ids.length) {
        const [[t]] = await pool.query(
            `${SELECT_TENDER} JOIN tender_identifiers i ON i.tender_id = t.id WHERE i.ident IN (?) ORDER BY t.created_at LIMIT 1`, [ids]);
        if (t) return { tender: t, how: 'official id' };
    }
    // 3. Another source: same work title + buyer + closing day
    const title = normTitle(listing.title);
    const closing = listing.submissionEndDate ? new Date(listing.submissionEndDate) : null;
    if (title.length >= 25 && closing && !Number.isNaN(closing.getTime())) {
        const dayStart = new Date(closing); dayStart.setUTCHours(0, 0, 0, 0);
        // A listing that only knows the bid OPENING date (closingApprox: Paradip's own site) may close a few days
        // earlier elsewhere: look 3 days back and allow 3 days apart (same title and buyer still needed)
        const back = listing.closingApprox ? 78 : 6;
        const from = new Date(dayStart.getTime() - back * 3600e3); // a day in India, give or take time zones
        const to = new Date(dayStart.getTime() + 30 * 3600e3);
        const [cands] = await pool.query(
            `${SELECT_TENDER} WHERE t.submission_end_date >= ? AND t.submission_end_date < ? AND t.source_id <> ?`, [from, to, sourceId]);
        const buyer = normBuyer(listing.clientName);
        const sameDay = (d) => d && Math.abs(new Date(d).getTime() - closing.getTime()) < (listing.closingApprox ? 72 : 24) * 3600e3;
        const hit = cands.find((c) => normTitle(c.title).slice(0, 90) === title.slice(0, 90)
            && sameDay(c.submission_end_date)
            && buyer && normBuyer(c.client_name) && (normBuyer(c.client_name).includes(buyer) || buyer.includes(normBuyer(c.client_name))));
        if (hit) return { tender: hit, how: 'title, buyer and closing day' };
    }
    return null;
}

/* ------------------------------------------------------------------ */
/*  Recording + updating                                                */
/* ------------------------------------------------------------------ */
async function rememberIds(tenderId, ids) {
    if (!ready || !ids.length) return;
    await pool.query(`INSERT IGNORE INTO tender_identifiers (ident, tender_id) VALUES ${ids.map(() => '(?, ?)').join(', ')}`,
        ids.flatMap((id) => [id, tenderId]));
}

/** Note that this tender is also published on another source. Returns true the first time. */
async function recordAlias(tenderId, sourceId, listing) {
    const [[have]] = await pool.query('SELECT id FROM tender_aliases WHERE tender_id = ? AND source_id = ?', [tenderId, sourceId]);
    const closing = listing.submissionEndDate || null;
    if (have) {
        await pool.query('UPDATE tender_aliases SET reference_no = ?, source_url = ?, closing_date = ?, last_seen_at = NOW() WHERE id = ?',
            [listing.referenceNo || null, listing.sourceUrl || null, closing, have.id]);
        return false;
    }
    await pool.query(
        `INSERT INTO tender_aliases (id, tender_id, source_id, reference_no, source_url, closing_date, first_seen_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, NOW(), NOW())`,
        [uuidv4(), tenderId, sourceId, listing.referenceNo || null, listing.sourceUrl || null, closing]);
    return true;
}

/**
 * Bring a stored tender up to date from a source that lists it (its own source or another).
 * Another source: the closing date only moves LATER (extension) and empty facts are filled in.
 * Its OWN source is the authority (5 Dec 2026): it may also move the deadline EARLIER and correct
 * an EMD / fee / estimated value that changed (a corrigendum) — each change kept as { from, to }.
 * Returns the list of changes (also written to the Audit Log).
 */
async function updateFromSource(tender, listing, detail = {}, { ownSource = false, sourceName = '' } = {}) {
    const sets = [];
    const params = [];
    const changes = {};
    // Closing date
    const newClose = listing.submissionEndDate ? new Date(listing.submissionEndDate) : null;
    const oldClose = tender.submission_end_date ? new Date(tender.submission_end_date) : null;
    // (not from a listing that only knows the bid opening date — closingApprox: Paradip's own site)
    if (newClose && !Number.isNaN(newClose.getTime()) && !listing.closingApprox) {
        // Only by more than an hour (small differences between time formats must not keep
        // rewriting it). A date without a time (closingDayOnly: DCI / Kamarajar sites, read as 23:59)
        // counts only when it is a different DAY — not 15:00 → 23:59 on the same day
        const gap = (listing.closingDayOnly ? 24 : 1) * 3600 * 1000;
        const later = !oldClose || newClose.getTime() > oldClose.getTime() + gap;
        // Earlier: only the tender's own portal can bring the deadline forward
        const earlier = ownSource && oldClose && newClose.getTime() < oldClose.getTime() - gap;
        if (later || earlier) {
            sets.push('submission_end_date = ?'); params.push(newClose);
            changes.closing_date = { from: oldClose ? oldClose.toISOString() : null, to: newClose.toISOString(), ...(earlier ? { earlier: true } : {}) };
        }
    }
    // Missing facts (any source); changed amounts (own source only). Amounts are the portal's own
    // labelled fields, and record where they came from (amounts.service.js).
    const amountSource = { estimated_project_cost: 'estimated_cost_source', emd_amount: 'emd_source' };
    const tag = (col) => {
        if (amountSource[col]) { sets.push(`${amountSource[col]} = ?`); params.push(require('./amounts.service').sourceFor(sourceName)); }
    };
    const fill = (col, value) => {
        if ((tender[col] === null || tender[col] === undefined || tender[col] === '' || Number(tender[col]) === 0 && typeof value === 'number') && value) {
            sets.push(`${col} = ?`); params.push(value); changes[col] = value; tag(col);
            return;
        }
        const now = Number(tender[col]), next = Number(value);
        if (ownSource && now > 0 && next > 0 && Math.abs(next - now) / now > 0.005) {
            sets.push(`${col} = ?`); params.push(next); changes[col] = { from: now, to: next }; tag(col);
        }
    };
    fill('estimated_project_cost', listing.estimatedProjectCost || detail.estimatedProjectCost);
    fill('emd_amount', detail.emdAmount || listing.emdAmount);
    fill('tender_fee', detail.tenderFee || listing.tenderFee);
    fill('location', detail.location || listing.location);
    fill('state', detail.state || listing.state);
    fill('issued_by', detail.issuedBy || listing.issuedBy);
    // Extra facts in the scope text (e.g. the CPPP Tender ID), without repeating
    const extra = detail.scopeOfWork || listing.scopeOfWork;
    if (extra && !String(tender.scope_of_work || '').includes(extra.slice(0, 60))) {
        const merged = tender.scope_of_work ? `${tender.scope_of_work}\n${extra}` : extra;
        sets.push('scope_of_work = ?'); params.push(merged.slice(0, 60000));
        changes.scope_of_work = 'added: ' + extra.slice(0, 120);
    }
    if (sets.length) {
        await pool.query(`UPDATE tenders SET ${sets.join(', ')}, updated_at = NOW() WHERE id = ?`, [...params, tender.id]);
    }
    // Documents this tender doesn't have yet
    const docs = detail.documents || listing.documents || [];
    if (docs.length) {
        const [have] = await pool.query('SELECT file_path FROM tender_documents WHERE tender_id = ?', [tender.id]);
        const known = new Set(have.map((d) => d.file_path));
        let added = 0;
        const addedNames = [];
        for (const doc of docs) {
            if (!doc.url || known.has(doc.url)) continue;
            await pool.query(
                "INSERT INTO tender_documents (id, tender_id, file_name, file_path, file_type, storage_key, ocr_status, created_at) VALUES (?, ?, ?, ?, ?, 'source', 'skipped', NOW())",
                [uuidv4(), tender.id, `${String(doc.name || 'Document').slice(0, 200)}${sourceName && !ownSource ? ` (${sourceName})` : ''}`.slice(0, 255), doc.url, doc.fileType || null]);
            known.add(doc.url);
            added++;
            addedNames.push(String(doc.name || 'Document').slice(0, 160));
        }
        if (added) { changes.documents_added = added; changes.documents_added_names = addedNames; }
    }
    await rememberIds(tender.id, listingIds(listing, detail));
    if (Object.keys(changes).length) {
        require('./audit.service').logAction(null, 'tender', tender.id, 'source_update', { source: sourceName, ...changes }, null)
            .catch(() => {});
    }
    // A later closing date: if it is a real extension, mark the tender and alert the team.
    // An earlier one (own portal only): "deadline brought forward" alert.
    if (changes.closing_date && changes.closing_date.from) {
        const dw = require('./deadlineWatch.service');
        await (changes.closing_date.earlier
            ? dw.onDeadlineEarlier(tender, changes.closing_date.from, changes.closing_date.to, sourceName)
            : dw.onClosingDateChange(tender, changes.closing_date.from, changes.closing_date.to, sourceName))
            .catch((e) => console.error('[Deadlines] deadline alert failed:', e.message));
    }
    // Corrigendum: a changed value / EMD / fee, or a corrigendum / addendum document added → alert (deadlineWatch)
    if (Object.keys(changes).length) {
        await require('./deadlineWatch.service').onCorrigendum(tender, changes, sourceName)
            .catch((e) => console.error('[Corrigendum] alert failed:', e.message));
    }
    return changes;
}

/* ------------------------------------------------------------------ */
/*  Reading                                                             */
/* ------------------------------------------------------------------ */
/** tenderId → [{ source_name, reference_no, source_url, closing_date }] */
async function aliasesFor(tenderIds) {
    const map = {};
    if (!ready || !tenderIds.length) return map;
    const [rows] = await pool.query(
        `SELECT a.tender_id, s.name AS source_name, s.adapter_type, a.reference_no, a.source_url, a.closing_date, a.last_seen_at
           FROM tender_aliases a JOIN tender_sources s ON s.id = a.source_id
          WHERE a.tender_id IN (?) ORDER BY a.first_seen_at`, [tenderIds]);
    for (const r of rows) (map[r.tender_id] = map[r.tender_id] || []).push({
        source_name: r.source_name, adapter_type: r.adapter_type, reference_no: r.reference_no, source_url: r.source_url,
        closing_date: r.closing_date, last_seen_at: r.last_seen_at,
    });
    return map;
}

/* ------------------------------------------------------------------ */
/*  Where to view and apply                                             */
/* ------------------------------------------------------------------ */
const GEM_SEARCH = 'https://bidplus.gem.gov.in/all-bids';
const ETENDERS_SEARCH = 'https://etenders.gov.in/eprocure/app?page=FrontEndAdvancedSearch&service=page';
const CPPP_SEARCH = 'https://eprocure.gov.in/eprocure/app?page=FrontEndAdvancedSearch&service=page';
// eTenders / CPPP tender pages are tied to an expiring session: link to their search page
// and give the Tender ID to search instead.

/**
 * Every place to view or bid on a tender — its own source, the other sources it is also
 * published on, and the bidding portal its official IDs point to (GeM, CPPP / eTenders).
 * @param {{ id, reference_no, source_url, source_name, adapter_type }} tender
 * @returns {Promise<Array<{ source, role: 'apply'|'view', label, url, id, how }>>}
 */
async function whereToApply(tender) {
    const links = [];
    const add = (l) => { if (l.url && !links.some((x) => x.url === l.url && x.id === l.id)) links.push(l); };
    const [idRows] = ready ? await pool.query('SELECT ident FROM tender_identifiers WHERE tender_id = ?', [tender.id]) : [[]];
    const ids = idRows.map((r) => r.ident);
    const gemIds = ids.filter((i) => i.startsWith('GEM/'));
    const cppIds = ids.filter((i) => !i.startsWith('GEM/'));
    const portalFor = (adapter, url) => {
        if (adapter === 'etenders') return { name: 'eTenders (etenders.gov.in)', url: ETENDERS_SEARCH };
        if (adapter === 'nic_state') {
            // the state portal the tender came from: its own search page
            let host = null;
            try { host = new URL(url).host; } catch { /* no address */ }
            return host ? { name: host, url: `https://${host}/nicgep/app?page=FrontEndAdvancedSearch&service=page` } : { name: 'CPPP (eprocure.gov.in)', url: CPPP_SEARCH };
        }
        return { name: 'CPPP (eprocure.gov.in)', url: CPPP_SEARCH };
    };

    const sourceLink = (adapter, name, url, ref) => {
        if (adapter === 'gem') {
            add({ source: 'GeM', role: 'apply', label: 'Bid on GeM', url: url || GEM_SEARCH, id: ref || gemIds[0] || null,
                how: url ? 'The bid on GeM. Sign in to GeM as a seller to submit your bid.' : 'Search this bid number on GeM, then sign in as a seller to bid.' });
        }
        else if (adapter === 'etenders' || adapter === 'cppp' || adapter === 'cppp_org' || adapter === 'nic_state') {
            const p = portalFor(adapter, url);
            add({ source: `${name} — ${p.name}`, role: 'apply', label: 'Bid on the e-procurement portal', url: p.url, id: cppIds[0] || ref || null,
                how: 'Search this Tender ID on the portal (it asks for a captcha), then sign in to bid. Direct links there expire.' });
        }
        else if (adapter === 'kppp') {
            add({ source: `${name} — kppp.karnataka.gov.in`, role: 'apply', label: 'Bid on KPPP', url: 'https://kppp.karnataka.gov.in/portal/searchTender/live', id: ref || null,
                how: 'Search this tender number in "Live Tenders" on the Karnataka Public Procurement Portal, then sign in as a bidder.' });
        }
        else if (adapter === 'apeproc') {
            add({ source: `${name} — tender.apeprocurement.gov.in`, role: 'apply', label: 'Bid on AP eProcurement', url: 'https://tender.apeprocurement.gov.in/', id: ref || null,
                how: 'Open "Current Tenders → More…" on the AP eProcurement portal and search this tender (its Tender ID is in the details), then sign in as a contractor to bid.' });
        }
        else if (adapter === 'gmb') {
            add({ source: 'Gujarat Maritime Board — nProcure', role: 'apply', label: 'Bid on nProcure', url: 'https://gmbtender.nprocure.com/', id: null,
                how: "The board takes bids on its nProcure portal: find this tender in the board's list there, then sign in to bid." });
            if (url) add({ source: name, role: 'view', label: `${name} — tenders page`, url, id: null, how: "The notice on the board's own website." });
        }
        else if (url) {
            add({ source: name, role: 'view', label: `${name} — tender page`, url, id: ref || null, how: "Notice and documents on the buyer's own website." });
        }
    };

    // 1. Its own source
    sourceLink(tender.adapter_type, tender.source_name, tender.source_url, tender.reference_no);
    // 2. The other sources it is also published on
    const aliases = (await aliasesFor([tender.id]))[tender.id] || [];
    for (const a of aliases) sourceLink(a.adapter_type, a.source_name, a.source_url, a.reference_no);
    // 3. Bidding portals its official IDs point to, if not linked yet
    if (gemIds.length && !links.some((l) => l.source === 'GeM')) sourceLink('gem', 'GeM', null, gemIds[0]);
    // (an NIC portal link — CPPP, eTenders or a state portal — already covers its Tender ID)
    if (cppIds.length && !links.some((l) => l.role === 'apply' && l.source !== 'GeM')) {
        add({ source: 'CPPP (eprocure.gov.in)', role: 'apply', label: 'Bid on CPPP', url: CPPP_SEARCH, id: cppIds[0],
            how: 'This buyer takes bids on the Central Public Procurement Portal: search this Tender ID there (captcha), then sign in to bid.' });
    }
    // Bidding links first
    return links.sort((a, b) => (a.role === b.role ? 0 : a.role === 'apply' ? -1 : 1));
}

/* ------------------------------------------------------------------ */
/*  One entry per tender: merge copies stored by two sources (15 Dec 2026) */
/* ------------------------------------------------------------------ */
/**
 * Open tenders stored twice by different sources — the same work title, the same buyer and closing within a day
 * (the rule findSame uses) — are merged into the OLDEST entry: the newer copy's documents, links, comments, notes,
 * tags, reminders, alerts and document records move over, its source is remembered as "also published on"
 * (tender_aliases, with its reference, so it is never stored again), empty facts are filled in, then the copy is
 * removed. Two copies that BOTH have an assessment sheet are not merged (team work on both) — reported instead.
 * Runs once at start-up (migration merge_duplicates_2026_12) and every night (scheduler). dryRun: list only.
 */
async function mergeDuplicates({ dryRun = false } = {}) {
    await ensureSchemaOnce();
    const [rows] = await pool.query(
        `SELECT t.id, t.source_id, t.reference_no, t.title, t.client_name, t.submission_end_date, t.created_at, t.source_url,
                (SELECT COUNT(*) FROM tender_assessments a WHERE a.tender_id = t.id) AS has_sheet
           FROM tenders t WHERE t.submission_end_date > NOW() - INTERVAL 1 DAY`);
    const groups = new Map();
    for (const r of rows) {
        const k = normTitle(r.title).slice(0, 90);
        if (k.length < 25 || !normBuyer(r.client_name)) continue;
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(r);
    }
    const merged = [];
    const skipped = [];
    for (const list of groups.values()) {
        if (list.length < 2) continue;
        list.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
        const gone = new Set();
        for (let i = 0; i < list.length; i++) {
            const keep = list[i];
            if (gone.has(keep.id)) continue;
            for (let j = i + 1; j < list.length; j++) {
                const dup = list[j];
                if (gone.has(dup.id) || dup.source_id === keep.source_id) continue;
                const a = normBuyer(keep.client_name);
                const b = normBuyer(dup.client_name);
                if (!(a.includes(b) || b.includes(a))) continue;
                if (Math.abs(new Date(keep.submission_end_date) - new Date(dup.submission_end_date)) > 24 * 3600e3) continue;
                if (Number(keep.has_sheet) && Number(dup.has_sheet)) {
                    skipped.push({ keep: keep.id, dup: dup.id, title: keep.title, why: 'both have an assessment sheet' });
                    continue;
                }
                if (!dryRun) await mergeInto(keep, dup);
                gone.add(dup.id);
                merged.push({ keep: keep.id, keep_ref: keep.reference_no, dup: dup.id, dup_ref: dup.reference_no, title: keep.title });
            }
        }
    }
    if (merged.length && !dryRun) console.log(`[Sources] merged ${merged.length} tender(s) stored twice by two sources`);
    return { merged, skipped };
}

async function mergeInto(keep, dup) {
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const move = async (sql, params) => {
            try { await conn.query(sql, params); }
            catch (e) { if (!/doesn't exist|ER_NO_SUCH_TABLE|Unknown column/i.test(e.message)) throw e; }
        };
        // One-per-tender rows (only one copy can have a sheet — see mergeDuplicates), then the rest
        await move('UPDATE IGNORE tender_assessments SET tender_id = ? WHERE tender_id = ?', [keep.id, dup.id]);
        await move('UPDATE IGNORE tender_reminders SET tender_id = ? WHERE tender_id = ?', [keep.id, dup.id]);
        // Tags the kept entry does not have yet (the same tag on both would show twice)
        await move(
            `DELETE d FROM tender_tags d JOIN tender_tags k ON k.tender_id = ? AND LOWER(k.tag_name) = LOWER(d.tag_name) WHERE d.tender_id = ?`,
            [keep.id, dup.id]);
        for (const t of ['tender_comments', 'tender_notes', 'tender_tags', 'alerts', 'generated_documents', 'corrigenda']) {
            await move(`UPDATE ${t} SET tender_id = ? WHERE tender_id = ?`, [keep.id, dup.id]);
        }
        // Documents the kept entry does not have yet (by address)
        const [have] = await conn.query('SELECT file_path FROM tender_documents WHERE tender_id = ?', [keep.id]);
        const paths = new Set(have.map((d) => d.file_path));
        const [docs] = await conn.query('SELECT id, file_path FROM tender_documents WHERE tender_id = ?', [dup.id]);
        for (const d of docs) if (!paths.has(d.file_path)) await conn.query('UPDATE tender_documents SET tender_id = ? WHERE id = ?', [keep.id, d.id]);
        await move('INSERT IGNORE INTO tender_identifiers (ident, tender_id) SELECT ident, ? FROM tender_identifiers WHERE tender_id = ?', [keep.id, dup.id]);
        // The copy's own "also published on" links, then the copy's source itself (with its reference)
        await move('UPDATE IGNORE tender_aliases SET tender_id = ? WHERE tender_id = ? AND source_id <> ?', [keep.id, dup.id, keep.source_id]);
        await conn.query(
            `INSERT INTO tender_aliases (id, tender_id, source_id, reference_no, source_url, closing_date, first_seen_at, last_seen_at)
             VALUES (?, ?, ?, ?, ?, ?, NOW(), NOW())
             ON DUPLICATE KEY UPDATE reference_no = VALUES(reference_no), source_url = VALUES(source_url), last_seen_at = NOW()`,
            [uuidv4(), keep.id, dup.source_id, dup.reference_no, dup.source_url, dup.submission_end_date]);
        // Empty facts on the kept entry filled in from the copy; a star on either stays
        await conn.query(
            `UPDATE tenders k JOIN tenders d ON d.id = ?
                SET k.estimated_project_cost = COALESCE(k.estimated_project_cost, d.estimated_project_cost),
                    k.emd_amount = COALESCE(k.emd_amount, d.emd_amount),
                    k.tender_fee = COALESCE(k.tender_fee, d.tender_fee),
                    k.scope_of_work = COALESCE(NULLIF(k.scope_of_work, ''), d.scope_of_work),
                    k.is_shortlisted = GREATEST(COALESCE(k.is_shortlisted, 0), COALESCE(d.is_shortlisted, 0)),
                    k.updated_at = NOW()
              WHERE k.id = ?`, [dup.id, keep.id]);
        for (const t of ['tender_documents', 'tender_identifiers', 'tender_aliases', 'tender_assessments', 'tender_reminders']) {
            await move(`DELETE FROM ${t} WHERE tender_id = ?`, [dup.id]);
        }
        await conn.query('DELETE FROM tenders WHERE id = ?', [dup.id]);
        await conn.commit();
    } catch (e) {
        await conn.rollback().catch(() => {});
        throw e;
    } finally { conn.release(); }
    require('./audit.service').logAction(null, 'tender', keep.id, 'merged_duplicate',
        { removed_copy: dup.id, copy_reference: dup.reference_no, copy_source: dup.source_id }, null).catch(() => {});
}

module.exports = {
    whereToApply, mergeDuplicates,
    // ensureSchema is shared by the scheduler and findSame: run once (ensureSchemaOnce)
    ensureSchema: ensureSchemaOnce, isReady: () => ready, officialIds, listingIds, findSame, recordAlias, rememberIds,
    updateFromSource, aliasesFor, normTitle,
};
