"use strict";
/**
 * Deadline extensions (corrigenda that give bidders more time).
 *
 * 1. Detecting: every scrape already passes stored tenders through
 *    crossSource.updateFromSource(), which moves the closing date when a source shows a LATER one.
 *    It calls onClosingDateChange() here, which decides whether the move is a real extension
 *    (isRealExtension) and then marks the tender and alerts the users.
 * 2. Watching GeM: GeM's frequent sync only reads newly published bids, so an extended bid
 *    (same start date, later end date) is never read again. watchGem() re-checks the bids the
 *    team follows (starred, with an assessment sheet, or matching the company keywords) that close
 *    in the next 10 days or closed in the last 3, one GeM search per bid, a few seconds apart.
 * 3. Showing: tenders.deadline_extended_from / deadline_extended_at (badge on the tender page and
 *    cards), audit_logs 'deadline_extended' (History tab), alerts 'deadline_extended' (Alerts page).
 */
const { pool } = require('../db');
const { v4: uuidv4 } = require('uuid');

const HOUR = 3600 * 1000;
const IST = 5.5 * HOUR;
// A date-only closing day is stored as 23:59 IST (18:29 UTC)
const isDayOnly = (d) => d.getUTCHours() === 18 && d.getUTCMinutes() === 29;
const istDay = (d) => Math.floor((d.getTime() + IST) / (24 * HOUR));

/**
 * A real extension, not a difference between how two sources write the same date:
 *  - at least 20 hours later (a few minutes / hours — reverse-auction auto-extension, time
 *    formats — don't count), and
 *  - when the new date has no time (23:59), at least two calendar days later: "1 Dec 17:00" on one
 *    source and "2 Dec" (read as 23:59) on another is usually the same deadline.
 */
function isRealExtension(from, to) {
    if (!from || !to) return false;
    const a = new Date(from), b = new Date(to);
    if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return false;
    if (b.getTime() - a.getTime() < 20 * HOUR) return false;
    if (isDayOnly(b) && !isDayOnly(a) && istDay(b) - istDay(a) < 2) return false;
    return true;
}

let ready = null;
function ensureSchema() {
    if (!ready) {
        ready = (async () => {
            const [cols] = await pool.query(
                `SELECT COLUMN_NAME FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tenders'
                    AND COLUMN_NAME IN ('deadline_extended_from', 'deadline_extended_at', 'source_checked_at')`);
            const have = new Set(cols.map((c) => c.COLUMN_NAME));
            if (!have.has('deadline_extended_from')) await pool.query('ALTER TABLE tenders ADD COLUMN deadline_extended_from DATETIME NULL');
            if (!have.has('deadline_extended_at')) await pool.query('ALTER TABLE tenders ADD COLUMN deadline_extended_at DATETIME NULL');
            // When the tender was last checked on its own portal (Fetch from source / auto-check / watchers)
            if (!have.has('source_checked_at')) await pool.query('ALTER TABLE tenders ADD COLUMN source_checked_at DATETIME NULL');
            await backfill();
        })().catch((e) => { ready = null; throw e; });
    }
    return ready;
}

/** Once: extensions found before this feature (closing-date changes already in audit_logs). No alerts. */
async function backfill() {
    const ID = 'deadline_extensions_backfill_2026_12_04';
    await pool.query(`CREATE TABLE IF NOT EXISTS app_migrations (
        id VARCHAR(64) NOT NULL PRIMARY KEY, applied_at DATETIME NOT NULL, note VARCHAR(255) NULL
    )`);
    const [[done]] = await pool.query('SELECT id FROM app_migrations WHERE id = ?', [ID]);
    if (done) return;
    const [rows] = await pool.query(
        `SELECT entity_id, changes, created_at FROM audit_logs
          WHERE entity_type = 'tender' AND action = 'source_update' AND changes LIKE '%closing_date%'
          ORDER BY created_at`);
    let n = 0;
    for (const r of rows) {
        let c = r.changes;
        try { if (typeof c === 'string') c = JSON.parse(c); } catch { continue; }
        const cd = c && c.closing_date;
        if (!cd || !isRealExtension(cd.from, cd.to)) continue;
        // The first deadline stays the "from" when it was extended more than once
        await pool.query(
            `UPDATE tenders SET deadline_extended_from = COALESCE(deadline_extended_from, ?), deadline_extended_at = ? WHERE id = ?`,
            [new Date(cd.from), r.created_at, r.entity_id]);
        await pool.query(
            `INSERT INTO audit_logs (id, user_id, entity_type, entity_id, action, changes, ip_address, created_at)
             VALUES (?, NULL, 'tender', ?, 'deadline_extended', ?, NULL, ?)`,
            [uuidv4(), r.entity_id, JSON.stringify({ from: cd.from, to: cd.to, source: c.source || null }), r.created_at]);
        n++;
    }
    await pool.query('INSERT INTO app_migrations (id, applied_at, note) VALUES (?, NOW(), ?)', [ID, `${n} earlier extensions marked`]);
    if (n) console.log(`[Deadlines] Marked ${n} deadline extensions found before alerts existed`);
}

const fmt = (d) => new Date(d).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true,
}).replace(',', '');
const money = (n) => (Number(n) > 0 ? '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 0 }) : String(n ?? ''));
const fmtDay = (d) => new Date(d).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' });

/**
 * Who hears about it: everyone, for tenders the team follows (starred, assessment sheet, company
 * keyword match) and for every non-GeM tender (a few hundred, all port / marine work).
 * Other GeM bids (12,000+ open) get the badge and History entry only, so nobody is flooded.
 */
async function shouldAlert(tenderId) {
    const [[t]] = await pool.query(
        `SELECT t.is_shortlisted, t.is_priority, s.adapter_type,
                EXISTS (SELECT 1 FROM tender_assessments a WHERE a.tender_id = t.id) AS assessed
           FROM tenders t LEFT JOIN tender_sources s ON s.id = t.source_id WHERE t.id = ?`, [tenderId]
    ).catch(async (e) => {
        // tender_assessments not created yet (no sheet saved on this database)
        if (!/tender_assessments/.test(e.message)) throw e;
        return pool.query(
            `SELECT t.is_shortlisted, t.is_priority, s.adapter_type, 0 AS assessed
               FROM tenders t LEFT JOIN tender_sources s ON s.id = t.source_id WHERE t.id = ?`, [tenderId]);
    });
    if (!t) return false;
    return t.adapter_type !== 'gem' || Number(t.is_shortlisted) === 1 || Number(t.is_priority) >= 3 || Number(t.assessed) === 1;
}

/** Called by crossSource.updateFromSource after it moved a tender's closing date later. */
async function onClosingDateChange(tender, from, to, sourceName) {
    if (!isRealExtension(from, to)) return false;
    await ensureSchema();
    await pool.query(
        'UPDATE tenders SET deadline_extended_from = COALESCE(deadline_extended_from, ?), deadline_extended_at = NOW() WHERE id = ?',
        [new Date(from), tender.id]);
    await pool.query(
        `INSERT INTO audit_logs (id, user_id, entity_type, entity_id, action, changes, ip_address, created_at)
         VALUES (?, NULL, 'tender', ?, 'deadline_extended', ?, NULL, NOW())`,
        [uuidv4(), tender.id, JSON.stringify({ from, to, source: sourceName || null })]);
    console.log(`[Deadlines] Extended: ${tender.reference_no || tender.id} ${fmt(from)} → ${fmt(to)} (${sourceName || 'source'})`);
    if (await shouldAlert(tender.id)) {
        const title = String(tender.title || tender.reference_no || 'Tender');
        const short = title.length > 110 ? title.slice(0, 107) + '…' : title;
        const days = Math.round((new Date(to) - new Date(from)) / (24 * HOUR));
        const msg = `Deadline extended${days >= 1 ? ` by ${days} day${days === 1 ? '' : 's'}` : ''}: ${fmtDay(from)} → ${fmtDay(to)} — ${short}${tender.reference_no ? ` (${tender.reference_no})` : ''}`;
        const [users] = await pool.query('SELECT id FROM users WHERE is_active = 1');
        for (const u of users) {
            await pool.query(
                'INSERT INTO alerts (id, user_id, alert_type, message, tender_id, created_at) VALUES (?, ?, ?, ?, ?, NOW())',
                [uuidv4(), u.id, 'deadline_extended', msg.slice(0, 1000), tender.id]);
        }
    }
    return true;
}

/**
 * The tender's own portal moved the deadline EARLIER (corrigendum). Rare but urgent: less time to bid.
 * History entry 'deadline_earlier' and an alert to everyone (same rules as extensions).
 * If it is back at or before the first deadline, the "extended" mark is cleared.
 */
async function onDeadlineEarlier(tender, from, to, sourceName) {
    await ensureSchema();
    await pool.query(
        `UPDATE tenders SET deadline_extended_from = NULL, deadline_extended_at = NULL
          WHERE id = ? AND deadline_extended_from IS NOT NULL AND deadline_extended_from >= ?`, [tender.id, new Date(to)]);
    await pool.query(
        `INSERT INTO audit_logs (id, user_id, entity_type, entity_id, action, changes, ip_address, created_at)
         VALUES (?, NULL, 'tender', ?, 'deadline_earlier', ?, NULL, NOW())`,
        [uuidv4(), tender.id, JSON.stringify({ from, to, source: sourceName || null })]);
    console.log(`[Deadlines] Brought forward: ${tender.reference_no || tender.id} ${fmt(from)} → ${fmt(to)} (${sourceName || 'source'})`);
    if (await shouldAlert(tender.id)) {
        const title = String(tender.title || tender.reference_no || 'Tender');
        const short = title.length > 110 ? title.slice(0, 107) + '…' : title;
        const msg = `Deadline brought forward: ${fmtDay(from)} → ${fmtDay(to)} — ${short}${tender.reference_no ? ` (${tender.reference_no})` : ''}`;
        const [users] = await pool.query('SELECT id FROM users WHERE is_active = 1');
        for (const u of users) {
            await pool.query(
                'INSERT INTO alerts (id, user_id, alert_type, message, tender_id, created_at) VALUES (?, ?, ?, ?, ?, NOW())',
                [uuidv4(), u.id, 'deadline_earlier', msg.slice(0, 1000), tender.id]);
        }
    }
    return true;
}

/* ------------------------------------------------------------------ */
/*  GeM watcher                                                        */
/* ------------------------------------------------------------------ */
let watching = false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The GeM source and an adapter for it (session reused between calls). */
let gemCtx = null;
async function gemContext() {
    if (gemCtx && Date.now() - gemCtx.at < 30 * 60 * 1000) return gemCtx;
    const [[src]] = await pool.query("SELECT id, name, base_url, config FROM tender_sources WHERE adapter_type = 'gem' AND is_active = 1 LIMIT 1");
    if (!src) return null;
    const { getAdapter } = require('../scrapers/adapters');
    const adapter = getAdapter('gem', src.base_url, typeof src.config === 'string' ? JSON.parse(src.config || '{}') : (src.config || {}));
    gemCtx = { src, adapter, at: Date.now() };
    return gemCtx;
}

/**
 * One GeM bid as GeM lists it now (GeM's own search by bid number, ongoing bids).
 * Returns the normalised listing, or null when GeM has no ongoing bid with that number
 * (closed or cancelled — GeM answers 404 or an empty list).
 */
async function gemLookup(adapter, bidNo) {
    const { gemHttp } = require('../scrapers/gemHttp');
    const { cookies, csrfToken } = await adapter.getSession();
    const payload = new URLSearchParams({
        payload: JSON.stringify({
            param: { searchBid: bidNo, searchType: 'fullText' },
            filter: { bidStatusType: 'ongoing_bids', byType: 'all', highBidValue: '', byEndDate: { from: '', to: '' }, sort: 'Bid-Start-Date-Latest' },
            page: 1,
        }),
        ...(csrfToken ? { csrf_bd_gem_nk: csrfToken } : {}),
    });
    let res;
    try {
        res = await gemHttp.post('https://bidplus.gem.gov.in/all-bids-data', payload.toString(), {
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
                'Accept': 'application/json, text/javascript, */*; q=0.01',
                'X-Requested-With': 'XMLHttpRequest',
                'Referer': 'https://bidplus.gem.gov.in/all-bids',
                'Origin': 'https://bidplus.gem.gov.in',
                ...(cookies ? { Cookie: cookies } : {}),
            },
            timeout: 20000,
        });
    } catch (e) {
        if (e.response?.status === 404 || /status code 404|HTTP 404/.test(e.message)) return null;
        if (e.response?.status === 403) adapter.session = null; // new session next time
        throw e;
    }
    const d = res.data;
    const docs = d?.data?.response?.response?.docs || d?.response?.response?.docs || [];
    const one = (v) => (Array.isArray(v) ? v[0] : v);
    const hit = docs.find((x) => String(one(x.b_bid_number) || '') === bidNo);
    return hit ? adapter.normalizeApiItem(hit) : null;
}

/**
 * Re-check GeM bids on GeM, one search each, a few seconds apart.
 *  mode 'followed' (every 2 h): bids the team follows — starred, assessment sheet, company keywords —
 *     closing in the next 10 days or closed in the last 3.
 *  mode 'closed' (every 3 h): EVERY GeM bid whose saved deadline passed in the last `hours` hours.
 *     An extended bid would otherwise stay hidden as "closed" (lists show open tenders only);
 *     most extensions are published around the original deadline.
 */
async function watchGem({ mode = 'followed', hours = 3.5, limit = 250, delayMs = 2500 } = {}) {
    if (watching) return { skipped: 'already running' };
    watching = true;
    const started = Date.now();
    let checked = 0, extended = 0, notFound = 0, failed = 0;
    try {
        await ensureSchema();
        const ctx = await gemContext();
        if (!ctx) return { skipped: 'GeM source off' };
        let tenders;
        if (mode === 'closed') {
            [tenders] = await pool.query(
                `SELECT t.* FROM tenders t
                  WHERE t.source_id = ? AND t.reference_no LIKE 'GEM/%'
                    AND t.submission_end_date BETWEEN NOW() - INTERVAL ? MINUTE AND NOW()
                  ORDER BY t.is_priority DESC, t.submission_end_date DESC
                  LIMIT ?`, [ctx.src.id, Math.round(hours * 60), limit]);
        } else {
            const [assessTable] = await pool.query("SHOW TABLES LIKE 'tender_assessments'");
            const assessed = assessTable.length ? 'OR EXISTS (SELECT 1 FROM tender_assessments a WHERE a.tender_id = t.id)' : '';
            [tenders] = await pool.query(
                `SELECT t.* FROM tenders t
                  WHERE t.source_id = ? AND t.reference_no LIKE 'GEM/%'
                    AND t.submission_end_date BETWEEN NOW() - INTERVAL 3 DAY AND NOW() + INTERVAL 10 DAY
                    AND (t.is_shortlisted = 1 OR t.is_priority >= 3 ${assessed})
                  ORDER BY t.is_shortlisted DESC, t.submission_end_date ASC
                  LIMIT ?`, [ctx.src.id, limit]);
        }
        if (!tenders.length) return { checked: 0 };
        const crossSource = require('./crossSource.service');
        for (const t of tenders) {
            if (checked) await sleep(delayMs);
            checked++;
            try {
                const listing = await gemLookup(ctx.adapter, t.reference_no);
                if (!listing) { notFound++; continue; } // closed / cancelled: nothing to do
                const changes = await crossSource.updateFromSource(t, listing, {}, { ownSource: true, sourceName: 'GeM' });
                await pool.query('UPDATE tenders SET source_checked_at = NOW() WHERE id = ?', [t.id]);
                if (changes.closing_date && isRealExtension(changes.closing_date.from, changes.closing_date.to)) extended++;
            } catch (e) {
                failed++;
                if (failed >= 5 && failed > checked / 2) { console.warn(`[Deadlines] GeM watch stopped: ${e.message}`); break; }
            }
        }
        return { checked, extended, notFound, failed };
    } finally {
        watching = false;
        if (checked) console.log(`[Deadlines] GeM watch (${mode}): ${checked} bids checked, ${extended} extended, ${notFound} closed/not listed, ${failed} failed (${Math.round((Date.now() - started) / 1000)}s)`);
    }
}

/* ------------------------------------------------------------------ */
/*  History (tender page)                                              */
/* ------------------------------------------------------------------ */
const ACTION_TEXT = {
    save_assessment: 'Assessment sheet saved',
    shortlist: 'Shortlist changed',
    update: 'Tender details edited',
    fetch_details: 'Details fetched again from the source',
};

/** One tender's life, newest first: portal events (found, extended, changed) and team actions. */
async function tenderHistory(tenderId) {
    await ensureSchema().catch(() => {});
    const [[t]] = await pool.query(
        `SELECT t.id, t.created_at, t.issue_date, t.submission_end_date, t.deadline_extended_from, s.name AS source_name
           FROM tenders t LEFT JOIN tender_sources s ON s.id = t.source_id WHERE t.id = ?`, [tenderId]);
    if (!t) return [];
    const [logs] = await pool.query(
        `SELECT a.id, a.action, a.changes, a.created_at, u.full_name
           FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
          WHERE a.entity_type = 'tender' AND a.entity_id = ? ORDER BY a.created_at DESC LIMIT 200`, [tenderId]);
    const parse = (c) => { try { return typeof c === 'string' ? JSON.parse(c) : (c || {}); } catch { return {}; } };
    const items = [];
    for (const l of logs) {
        const c = parse(l.changes);
        if (l.action === 'deadline_extended') {
            items.push({ id: l.id, at: l.created_at, kind: 'extended', by: 'portal', actor: c.source || t.source_name || 'Portal',
                title: 'Deadline extended', from: c.from, to: c.to });
        } else if (l.action === 'source_update') {
            const parts = [];
            // (extensions and earlier deadlines have their own entries)
            if (c.closing_date && !c.closing_date.earlier && !isRealExtension(c.closing_date.from, c.closing_date.to))
                parts.push({ label: 'Closing date', from: c.closing_date.from, to: c.closing_date.to });
            if (c.documents_added) parts.push({ label: 'Documents', text: `${c.documents_added} new file${c.documents_added === 1 ? '' : 's'} (corrigendum or added document)` });
            for (const [k, label] of [['estimated_project_cost', 'Estimated value'], ['emd_amount', 'EMD'], ['tender_fee', 'Tender fee'], ['location', 'Location'], ['issued_by', 'Department']])
                if (c[k] && typeof c[k] === 'object' && 'to' in c[k]) parts.push({ label, text: `${money(c[k].from)} → ${money(c[k].to)} (changed on the portal)` });
                else if (c[k]) parts.push({ label, text: typeof c[k] === 'number' ? money(c[k]) : String(c[k]) });
            if (!parts.length) continue; // only the deadline (shown as "Deadline extended") or scope notes
            items.push({ id: l.id, at: l.created_at, kind: c.documents_added ? 'documents' : 'updated', by: 'portal', actor: c.source || t.source_name || 'Portal',
                title: c.documents_added ? 'New documents on the portal' : 'Updated from the portal', parts });
        } else if (l.action === 'corrigendum') {
            items.push({ id: l.id, at: l.created_at, kind: 'corrigendum', by: 'portal', actor: c.source || t.source_name || 'Portal',
                title: 'Corrigendum', parts: (c.changes || []).map((x) => ({ label: 'Change', text: x })) });
        } else if (l.action === 'deadline_earlier') {
            items.push({ id: l.id, at: l.created_at, kind: 'earlier', by: 'portal', actor: c.source || t.source_name || 'Portal',
                title: 'Deadline brought forward', from: c.from, to: c.to });
        } else if (l.action === 'source_check') {
            const n = Number(c.updates || 0);
            items.push({ id: l.id, at: l.created_at, kind: 'check', by: 'team', actor: l.full_name || 'Someone',
                title: c.found === false
                    ? `Checked on ${c.source || 'the portal'} — not in its current list (closed or withdrawn)`
                    : `Checked on ${c.source || 'the portal'} — ${n ? `${n} update${n === 1 ? '' : 's'}` : 'no changes'}` });
        } else if (l.action === 'save_assessment') {
            items.push({ id: l.id, at: l.created_at, kind: 'assessment', by: 'team', actor: l.full_name || 'Someone',
                title: `Assessment sheet ${c.sheet_no || ''} saved${c.status === 'final' ? ' as final' : ''}${c.version ? ` (v${c.version})` : ''}`.replace('  ', ' ') });
        } else {
            items.push({ id: l.id, at: l.created_at, kind: l.action, by: 'team', actor: l.full_name || 'Someone', title: ACTION_TEXT[l.action] || l.action.replace(/_/g, ' ') });
        }
    }
    items.push({ id: `found-${t.id}`, at: t.created_at, kind: 'found', by: 'portal', actor: t.source_name || 'Portal',
        title: `Found on ${t.source_name || 'the portal'}`, to: t.deadline_extended_from || null });
    return items;
}

/**
 * Corrigendum (14 Dec 2026): the tender's own portal changed its estimated value, EMD or tender fee, or a
 * corrigendum / addendum / amendment / revised / clarification document was added. History entry 'corrigendum'
 * and a "Corrigendum" alert (same people as deadline changes: shouldAlert), also in the daily email summary.
 * Closing-date changes keep their own alerts (above).
 */
const CORRIGENDUM_DOC = /corrigend|addend|amendment|amended|revised|revision|clarification|pre-?bid\s+(?:reply|replies|minutes)/i;
async function onCorrigendum(tender, changes, sourceName) {
    const money = (v) => `Rs. ${Number(v).toLocaleString('en-IN')}`;
    const LABEL = { estimated_project_cost: 'Estimated value', emd_amount: 'EMD', tender_fee: 'Tender fee' };
    const parts = [];
    for (const [col, label] of Object.entries(LABEL)) {
        const c = changes[col];
        if (c && typeof c === 'object' && c.from && c.to) parts.push(`${label} ${money(c.from)} → ${money(c.to)}`);
    }
    const docs = (changes.documents_added_names || []).filter((n) => CORRIGENDUM_DOC.test(n));
    if (docs.length) parts.push(`new document${docs.length === 1 ? '' : 's'}: ${docs.slice(0, 2).map((n) => `“${n.replace(/\s*\([^)]*\)\s*$/, '')}”`).join(', ')}${docs.length > 2 ? ` +${docs.length - 2} more` : ''}`);
    if (!parts.length) return false;
    await pool.query(
        `INSERT INTO audit_logs (id, user_id, entity_type, entity_id, action, changes, ip_address, created_at)
         VALUES (?, NULL, 'tender', ?, 'corrigendum', ?, NULL, NOW())`,
        [uuidv4(), tender.id, JSON.stringify({ changes: parts, source: sourceName || null })]);
    console.log(`[Corrigendum] ${tender.reference_no || tender.id}: ${parts.join('; ')} (${sourceName || 'source'})`);
    if (!(await shouldAlert(tender.id))) return true;
    const title = String(tender.title || tender.reference_no || 'Tender');
    const short = title.length > 110 ? `${title.slice(0, 107)}…` : title;
    const msg = `Corrigendum: ${parts.join('; ')} — ${short}${tender.reference_no ? ` (${tender.reference_no})` : ''}`;
    const [users] = await pool.query('SELECT id FROM users WHERE is_active = 1');
    for (const u of users) {
        await pool.query(
            'INSERT INTO alerts (id, user_id, alert_type, message, tender_id, created_at) VALUES (?, ?, ?, ?, ?, NOW())',
            [uuidv4(), u.id, 'corrigendum', msg.slice(0, 1000), tender.id]);
    }
    return true;
}

module.exports = { isRealExtension, ensureSchema, onClosingDateChange, onDeadlineEarlier, onCorrigendum, CORRIGENDUM_DOC, watchGem, gemContext, gemLookup, tenderHistory };
