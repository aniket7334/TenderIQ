"use strict";
/**
 * Fetch from source — check ONE stored tender on its own portal now (5 Dec 2026).
 *
 * Used by the "Fetch from source" button on the tender page and automatically when someone opens a
 * tender that hasn't been checked for AUTO_AFTER_HOURS. The tender's own portal is the authority,
 * so crossSource.updateFromSource(…, { ownSource: true }) may extend OR bring forward the deadline,
 * correct a changed EMD / fee / value and add new files; every change goes to History, and
 * deadline changes alert the team (deadlineWatch.service).
 *
 *  GeM:    GeM's search by bid number (end date, value) + the bid document PDF again
 *          (documents, required documents, EMD, value) — tenderDocuments.service.
 *  Others: the tender is looked up in its portal's current list (the list rows carry the closing
 *          date; tender links on CPPP / NIC portals expire after one visit, so the list is the
 *          reliable way back), up to SCAN_PAGES pages / SCAN_SECONDS, then its detail page is read
 *          when the adapter has one (EMD, fee, documents).
 */
const { pool } = require('../db');
const { v4: uuidv4 } = require('uuid');
const { AppError } = require('../middleware/errorHandler');

const AUTO_AFTER_HOURS = 6;      // auto-check when opened and not checked for this long
const MANUAL_MIN_SECONDS = 60;   // the button: at most once a minute per tender
const SCAN_PAGES = 25;
const SCAN_SECONDS = 60;
const inFlight = new Map();

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function loadTender(tenderId) {
    const [[t]] = await pool.query(
        `SELECT t.*, s.name AS source_name, s.adapter_type, s.base_url, s.config AS source_config, s.is_active AS source_active
           FROM tenders t LEFT JOIN tender_sources s ON s.id = t.source_id WHERE t.id = ?`, [tenderId]);
    if (!t) throw new AppError('Tender not found', 404);
    return t;
}

/** Plain-language summary of the changes, for the toast and History. */
function describe(changes) {
    const out = [];
    const day = (d) => new Date(d).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' });
    const money = (n) => '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 0 });
    if (changes.closing_date) {
        const c = changes.closing_date;
        out.push(c.earlier ? `deadline brought forward ${day(c.from)} → ${day(c.to)}` : `deadline ${c.from ? `${day(c.from)} → ` : ''}${day(c.to)}`);
    }
    for (const [k, label] of [['emd_amount', 'EMD'], ['estimated_project_cost', 'value'], ['tender_fee', 'fee']]) {
        const v = changes[k];
        if (v && typeof v === 'object') out.push(`${label} ${money(v.from)} → ${money(v.to)}`);
        else if (v) out.push(`${label} ${money(v)}`);
    }
    if (changes.documents_added) out.push(`${changes.documents_added} new file${changes.documents_added === 1 ? '' : 's'}`);
    if (changes.documents_refreshed) out.push('bid document re-read');
    if (changes.location) out.push(`location ${changes.location}`);
    return out;
}

/* ------------------------------------------------------------------ */
/*  GeM                                                                */
/* ------------------------------------------------------------------ */
async function checkGem(t) {
    const dw = require('./deadlineWatch.service');
    const ctx = await dw.gemContext();
    if (!ctx) throw new AppError('The GeM source is switched off (Admin → Sources)', 409);
    const listing = await dw.gemLookup(ctx.adapter, t.reference_no);
    let changes = {};
    if (listing) {
        changes = await require('./crossSource.service').updateFromSource(t, listing, {}, { ownSource: true, sourceName: 'GeM' });
    }
    // The bid document again: documents, required documents, EMD and value
    const before = { emd: Number(t.emd_amount || 0), value: Number(t.estimated_project_cost || 0) };
    try {
        const bundle = await require('./tenderDocuments.service').getDocumentsBundle(t.id, { refresh: true });
        const [[after]] = await pool.query('SELECT emd_amount, estimated_project_cost FROM tenders WHERE id = ?', [t.id]);
        const emd = Number(after.emd_amount || 0), value = Number(after.estimated_project_cost || 0);
        if (emd && emd !== before.emd && !changes.emd_amount) changes.emd_amount = before.emd ? { from: before.emd, to: emd } : emd;
        if (value && value !== before.value && !changes.estimated_project_cost) changes.estimated_project_cost = before.value ? { from: before.value, to: value } : value;
        if (!bundle.fetch_error) changes.documents_refreshed = true;
    } catch (e) {
        console.log(`[Refresh] GeM bid document for ${t.reference_no}: ${e.message}`);
    }
    return { found: !!listing, changes, source: 'GeM' };
}

/* ------------------------------------------------------------------ */
/*  Every other portal                                                 */
/* ------------------------------------------------------------------ */
async function checkOther(t) {
    const { getAdapter } = require('../scrapers/adapters');
    const cfg = typeof t.source_config === 'string' ? JSON.parse(t.source_config || '{}') : (t.source_config || {});
    const adapter = getAdapter(t.adapter_type || 'generic', t.base_url || '', cfg);
    const ref = norm(t.reference_no);
    const url = t.source_url || '';
    const title = norm(t.title);
    // Which row of a list page is this tender? Its own reference number. Only when the tender has none:
    // a web address or title that exactly ONE row has. (Many portals give every row the list page's
    // own address — matching on that took the first tender in the list: found and fixed 5 Dec 2026.)
    const findIn = (rows) => {
        if (ref) return rows.find((l) => norm(l.referenceNo) === ref) || null;
        const byUrl = url && !/session=|sp=/.test(url) ? rows.filter((l) => l.detailUrl === url || l.sourceUrl === url) : [];
        if (byUrl.length === 1) return byUrl[0];
        const byTitle = title ? rows.filter((l) => norm(l.title) === title) : [];
        return byTitle.length === 1 ? byTitle[0] : null;
    };

    // 1. Find it in the portal's current list
    let listing = null;
    const until = Date.now() + SCAN_SECONDS * 1000;
    const pages = Math.max(5, Math.min(SCAN_PAGES, cfg.maxPages || adapter.maxPages || 5));
    for (let page = 1; page <= pages && Date.now() < until; page++) {
        if (page > 1 && adapter.pageDelayMs) await sleep(adapter.pageDelayMs);
        let rows = [];
        try { rows = await adapter.fetchListings(page); } catch (e) { if (page === 1) throw e; break; }
        if (!rows || !rows.length) break;
        listing = findIn(rows);
        if (listing) break;
    }

    // 2. Its detail page (EMD, fee, documents) when the portal has one — only for the row found in the
    // list (a saved address can be the shared list page, which would give another tender's details)
    let detail = {};
    const detailUrl = listing ? (listing.detailUrl || listing.sourceUrl) : null;
    if (detailUrl && !adapter.skipDetail) {
        try { detail = (await adapter.fetchDetail(detailUrl)) || {}; }
        catch (e) { console.log(`[Refresh] ${t.source_name} detail for ${t.reference_no || t.id}: ${e.message}`); }
    }
    let changes = {};
    if (listing || Object.keys(detail).length) {
        changes = await require('./crossSource.service').updateFromSource(t, listing || {}, detail, { ownSource: true, sourceName: t.source_name });
    }
    if (adapter.lastError && !listing && !Object.keys(detail).length) {
        throw new AppError(`${t.source_name} could not be read right now (${adapter.lastError})`, 502);
    }
    return { found: !!listing, changes, source: t.source_name };
}

/* ------------------------------------------------------------------ */
/*  Entry point                                                        */
/* ------------------------------------------------------------------ */

/**
 * Check one tender on its portal.
 *  auto=true  (tender opened): only when not checked for AUTO_AFTER_HOURS; quietly skipped otherwise.
 *  auto=false (the button):    at most once a minute per tender.
 * Returns { checked_at, found, source, changes, summary[], skipped? }.
 */
async function refreshTender(tenderId, { auto = false, user = null } = {}) {
    await require('./deadlineWatch.service').ensureSchema();
    const t = await loadTender(tenderId);
    if (!t.adapter_type) throw new AppError('This tender has no source to check', 400);
    if (!t.source_active) throw new AppError(`${t.source_name} is switched off (Admin → Sources)`, 409);
    const lastMs = t.source_checked_at ? Date.now() - new Date(t.source_checked_at).getTime() : Infinity;
    if (auto && lastMs < AUTO_AFTER_HOURS * 3600 * 1000) {
        return { skipped: 'recent', checked_at: t.source_checked_at, source: t.source_name, changes: {}, summary: [] };
    }
    if (!auto && lastMs < MANUAL_MIN_SECONDS * 1000) {
        return { skipped: 'just_checked', checked_at: t.source_checked_at, source: t.source_name, changes: {}, summary: [] };
    }
    if (inFlight.has(tenderId)) return inFlight.get(tenderId);

    const job = (async () => {
        const started = Date.now();
        const isGem = t.adapter_type === 'gem' && /^GEM\//i.test(t.reference_no || '');
        const result = isGem ? await checkGem(t) : await checkOther(t);
        await pool.query('UPDATE tenders SET source_checked_at = NOW() WHERE id = ?', [t.id]);
        const summary = describe(result.changes);
        const updates = Object.keys(result.changes).filter((k) => k !== 'documents_refreshed' && k !== 'scope_of_work').length;
        // History: the button (a person) always; the automatic check only when something changed
        // (the changes themselves are recorded by updateFromSource)
        if (!auto || updates) {
            await pool.query(
                `INSERT INTO audit_logs (id, user_id, entity_type, entity_id, action, changes, ip_address, created_at)
                 VALUES (?, ?, 'tender', ?, 'source_check', ?, NULL, NOW())`,
                [uuidv4(), auto ? null : (user?.id || null), t.id, JSON.stringify({ source: result.source, found: result.found, updates, summary, auto })]);
        }
        console.log(`[Refresh] ${result.source} ${t.reference_no || t.id}: ${result.found ? 'found' : 'not in current list'}, ${summary.join('; ') || 'no changes'} (${Math.round((Date.now() - started) / 1000)}s${auto ? ', auto' : ''})`);
        const [[c]] = await pool.query('SELECT source_checked_at FROM tenders WHERE id = ?', [t.id]);
        return { checked_at: c.source_checked_at, found: result.found, source: result.source, changes: result.changes, summary, updates };
    })().finally(() => inFlight.delete(tenderId));
    inFlight.set(tenderId, job);
    return job;
}

module.exports = { refreshTender, AUTO_AFTER_HOURS };
