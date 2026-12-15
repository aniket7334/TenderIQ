"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const zod_1 = require("zod");
const auth_1 = require("../middleware/auth");
const tenderService = __importStar(require("../services/tender.service"));
const auditService = __importStar(require("../services/audit.service"));
const errorHandler_1 = require("../middleware/errorHandler");
const router = (0, express_1.Router)();
// Europe (TED) and UK (Find a Tender) tenders are shown live and never stored — see src/sources/
const live = require('../sources');
const ted = live.ted;
const sendError = (res, err) => (err instanceof errorHandler_1.AppError
    ? res.status(err.statusCode).json({ detail: err.message })
    : res.status(500).json({ detail: 'Internal server error' }));
// Live (TED) tenders can't be shortlisted, tagged, commented or edited — that needs storage
router.use((req, res, next) => {
    if (req.method !== 'GET' && live.sourceForId(req.path.slice(1)))
        return res.status(400).json({ detail: 'This tender is shown live from its official source and is not stored, so it cannot be shortlisted or edited.' });
    next();
});
// GET / - List tenders
// Stored sources (for the smart search: "GeM", "CPPP", "JNPA" …), re-read every 10 minutes
let dbSourcesCache = { at: 0, list: [] };
async function dbSources() {
    if (Date.now() - dbSourcesCache.at < 10 * 60 * 1000) return dbSourcesCache.list;
    try {
        const { pool } = require('../db');
        const [rows] = await pool.query('SELECT id, name, adapter_type FROM tender_sources');
        dbSourcesCache = { at: Date.now(), list: rows };
    }
    catch { /* keep the old list */ }
    return dbSourcesCache.list;
}
// Regions that contain other regions (a search can narrow "Europe" to "Portugal")
const PARENT_REGION = (r) => (live.ted.EUROPE_COUNTRIES[r] ? 'Europe' : String(r || '').startsWith('Middle East: ') ? 'Middle East' : String(r || '').startsWith('South America: ') ? 'South America' : String(r || '').startsWith('North America: ') ? 'North America' : String(r || '').startsWith('Southeast Asia: ') ? 'Southeast Asia'
    : String(r || '').startsWith('World Bank: ') ? 'World Bank' : ['England', 'Scotland', 'Wales', 'Northern Ireland'].includes(r) ? 'United Kingdom' : null);

router.get('/', auth_1.authenticate, async (req, res) => {
    // Smart search: the search text can name a region / country / city ("portugal", "hamburg port",
    // "jorden"), a source ("GeM", "CPPP", "TED", "BOAMP") or a status ("open", "closed",
    // "shortlisted"); those become filters and the other words stay the search.
    const intent = require('../services/searchIntent.service').parse(req.query.search, {
        dbSources: await dbSources(),
        wbCountries: live.isActive('worldbank') ? live.worldbank.countries().map((c) => c.label) : [],
    });
    // A TED notice number ("757708-2026", "TED 757708-2026") → Europe
    const tedNumber = (String(req.query.search || '').trim().match(/^(?:ted\s+)?(\d{5,8}-\d{4})$/i) || [])[1];
    if (tedNumber && !req.query.country) { intent.region = 'Europe'; intent.rest = tedNumber; intent.understood.push('TED notice number'); }
    const chosen = req.query.country || '';
    // the search's region is used when no Region is chosen, or when it narrows the chosen one
    const searchRegion = intent.region && (!chosen || PARENT_REGION(intent.region) === chosen) ? intent.region : null;
    const region = searchRegion || chosen || undefined;
    const search = intent.understood.length ? intent.rest : req.query.search;
    const city = req.query.city || intent.city || undefined;
    const understood = intent.understood.length ? { search_intent: intent.understood, search_region: searchRegion } : {};
    const entry = live.entryForRegion(region);
    if (entry && !entry.active) {
        // Source switched off in Admin → Sources
        return res.json({ items: [], total: 0, page: 1, page_size: 20, total_pages: 1, live_source: entry.id, inactive: true,
            detail: 'This live source is deactivated. An admin can switch it on again in Admin → Sources.' });
    }
    const liveSource = entry?.module;
    if (liveSource) {
        // live lists hold open tenders only (never shortlisted: they are not stored)
        if (intent.status === 'closed' || intent.shortlisted) {
            return res.json({ items: [], total: 0, page: 1, page_size: 20, total_pages: 1, live_source: entry.id, ...understood,
                detail: intent.shortlisted ? 'Live tenders are not stored, so they cannot be shortlisted.' : 'Live sources list open tenders only.' });
        }
        try {
            const out = await liveSource.searchTenders({
                region,
                city,
                category: req.query.category,
                search,
                page: req.query.page,
                pageSize: req.query.page_size,
                sortBy: req.query.sort_by,
            });
            return res.json({ ...out, ...understood });
        }
        catch (err) {
            return sendError(res, err);
        }
    }
    try {
        const { status, internal_status, location, category, min_value, max_value, date_from, date_to, page, page_size, sort_by, sort_order, priority_first, } = req.query;
        const country = region;
        const source_id = req.query.source_id || intent.sourceId || undefined;
        const source_ids = !req.query.source_id && !intent.sourceId && intent.sourceIds?.length ? intent.sourceIds : undefined;
        const is_shortlisted = req.query.is_shortlisted || (intent.shortlisted ? 'true' : undefined);
        const dbList = (pageNo, size) => tenderService.listTenders({
            search: search,
            status: status,
            internal_status: internal_status,
            sourceId: source_id,
            sourceIds: source_ids,
            location: location,
            state: req.query.state || undefined,
            emd: ['required', 'not_required'].includes(req.query.emd) ? req.query.emd : undefined,
            country: country,
            category: category,
            minValue: min_value ? Number(min_value) : undefined,
            maxValue: max_value ? Number(max_value) : undefined,
            dateFrom: date_from,
            dateTo: date_to,
            isShortlisted: is_shortlisted === 'true'
                ? true
                : is_shortlisted === 'false'
                    ? false
                    : undefined,
            page: pageNo,
            page_size: size,
            sortBy: sort_by,
            sortOrder: sort_order,
            priorityFirst: priority_first === '1' || priority_first === 'true',
            // only open tenders are listed (see listTenders); "closed" in the search box no longer lists any
            reverseAuction: !!intent.reverseAuction,
        });
        const pageNo = page ? Number(page) : 1;
        const size = page_size ? Number(page_size) : 20;
        let result;
        // India: + the World Bank's open notices for India (listed first), so India is one entry in
        // the Region dropdown with all its tenders. Not with filters only stored tenders have.
        const wb = country === 'India' && !status && !internal_status && !source_id && !source_ids && !intent.status && !min_value && !max_value && !date_from && !date_to && !is_shortlisted && !req.query.state && !req.query.emd
            ? live.worldbank.tendersFor(['India'], { category, search }) : [];
        if (!wb.length) result = await dbList(pageNo, size);
        else {
            const N = wb.length;
            const start = (pageNo - 1) * size;
            const items = wb.slice(start, start + size);
            const dbOffset = Math.max(0, start - N);
            const dbPage = Math.floor(dbOffset / size) + 1;
            const within = dbOffset % size;
            const first = await dbList(dbPage, size);
            let more = first.items.slice(within);
            if (items.length + more.length < size && within > 0 && dbPage * size < first.total) more = more.concat((await dbList(dbPage + 1, size)).items);
            items.push(...more.slice(0, size - items.length));
            const total = N + Number(first.total || 0);
            result = { ...first, items, total, page: pageNo, page_size: size, total_pages: Math.max(1, Math.ceil(total / size)), world_bank_total: N };
        }
        // What the search was understood as (shown on the Tenders page)
        if (search) result.search_understood = require('../services/search.service').explain(search);
        res.json({ ...result, ...understood });
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// GET /updates?since=ISO - How many tenders arrived since the given time, plus
// the live GeM sync status. Polled by the dashboard and Tenders page (cheap).
router.get('/updates', auth_1.authenticate, async (req, res) => {
    try {
        const { pool } = require('../db');
        const { getGemSyncStatus } = require('../workers/scrapeTasks');
        const since = new Date(String(req.query.since || ''));
        const [[latest]] = await pool.execute('SELECT MAX(created_at) AS latest FROM tenders');
        let newCount = 0;
        if (!Number.isNaN(since.getTime())) {
            const [[row]] = await pool.execute('SELECT COUNT(*) AS c FROM tenders WHERE created_at > ?', [since]);
            newCount = Number(row.c);
        }
        res.json({
            new_count: newCount,
            latest_created_at: latest.latest,
            server_time: new Date().toISOString(),
            sync: await getGemSyncStatus(),
        });
    }
    catch (err) {
        res.status(500).json({ detail: 'Failed to check for updates' });
    }
});
// GET /:tender_id - Get tender detail
// GET /facets - Category (sector) and region counts for the Tenders page filters.
// Must be registered before '/:tender_id' so "facets" isn't taken as an id.
router.get('/facets', auth_1.authenticate, async (_req, res) => {
    try {
        const { pool } = require('../db');
        const [sectors] = await pool.execute(
            // open tenders only (closed ones are not listed anywhere)
            `SELECT tt.tag_name AS sector, COUNT(DISTINCT tt.tender_id) AS count
               FROM tender_tags tt JOIN tenders t ON t.id = tt.tender_id
              WHERE (t.submission_end_date IS NULL OR t.submission_end_date >= NOW())
              GROUP BY tt.tag_name
              ORDER BY count DESC, tag_name ASC`
        );
        const [[india]] = await pool.execute('SELECT COUNT(*) AS count FROM tenders WHERE (submission_end_date IS NULL OR submission_end_date >= NOW())');
        // Every sector is listed (0 when no tender has it yet), plus any hand-made tags
        const counts = new Map(sectors.map((r) => [r.sector, Number(r.count)]));
        const { CATEGORY_NAMES, FOCUS_SECTORS, MIDDLE_SECTORS } = require('../services/category.service');
        for (const name of CATEGORY_NAMES) if (!counts.has(name)) counts.set(name, 0);
        // The company's focus sectors first (in the order of its keyword list), then the
        // middle group (Procurement), then the rest by count — same order as tender priority
        const focusOrder = new Map(FOCUS_SECTORS.map((s, i) => [s, i]));
        const middle = new Set(MIDDLE_SECTORS);
        const rank = (s) => (focusOrder.has(s) ? 0 : middle.has(s) ? 1 : 2);
        const sectorList = [...counts.entries()]
            .map(([sector, count]) => ({
                sector, count,
                focus: focusOrder.has(sector),
                group: focusOrder.has(sector) ? 'focus' : middle.has(sector) ? 'middle' : 'other',
            }))
            .sort((a, b) => rank(a.sector) - rank(b.sector)
                || (a.focus ? focusOrder.get(a.sector) - focusOrder.get(b.sector) : b.count - a.count || a.sector.localeCompare(b.sector)));
        res.json({
            sectors: sectorList,
            // India's count includes its World Bank notices (shown in the India view too)
            regions: india.count ? [{ country: 'India', count: Number(india.count) + live.worldbank.tendersFor(['India']).length }] : [],
            // Tender counts per country / nation of the live regions ({ complete, counts: { Germany: 2726, … } })
            region_counts: live.regionCounts(),
            // Live count for "All Europe" (TED, not stored); null if TED didn't answer in time
            europe_total: await live.count('ted'),
            // Live count for "All UK" (Find a Tender, kept in memory, not stored)
            uk_total: await live.count('fts'),
            // World Bank (worldwide, kept in memory, not stored): total + countries with open notices
            worldbank_total: await live.count('worldbank'),
            worldbank_countries: live.isActive('worldbank') ? live.worldbank.countries() : [],
            // Middle East portals (kept in memory, not stored): total + one entry per country
            mideast_total: await live.count('mideast'),
            mideast_countries: live.isActive('mideast') ? live.middleeast.countries() : [],
            // South America portals (kept in memory, not stored): total + one entry per country
            southamerica_total: await live.count('southamerica'),
            southamerica_countries: live.isActive('southamerica') ? live.southamerica.countries() : [],
            // North America (SAM.gov, CanadaBuys; kept in memory, not stored)
            northamerica_total: await live.count('northamerica'),
            northamerica_countries: live.isActive('northamerica') ? live.northamerica.countries() : [],
            // Southeast Asia (GeBIZ, PhilGEPS; kept in memory, not stored)
            southeastasia_total: await live.count('southeastasia'),
            southeastasia_countries: live.isActive('southeastasia') ? live.southeastasia.countries() : [],
            // which live regions are switched on (Admin → Sources)
            live_active: live.activeMap(),
        });
    }
    catch (err) {
        res.status(500).json({ detail: 'Failed to load facets' });
    }
});
// GET /sector-counts?country=<live region> — how many open tenders each sector has in a live
// region (Europe, a TED country, UK, World Bank, Middle East), for the Sector dropdown.
// { complete, total, default_label, counts: { Dredging: 12, … } }; complete=false → ask again soon.
// A database region (India, All Regions) → { database: true } (the /facets counts apply).
router.get('/sector-counts', auth_1.authenticate, async (req, res) => {
    try {
        const waitMs = Math.min(8000, Math.max(0, Number(req.query.wait) || 8000));
        const out = await live.sectorCounts(req.query.country, { waitMs });
        res.json(out || { database: true });
    }
    catch (err) {
        res.status(500).json({ detail: 'Failed to count sectors' });
    }
});
router.get('/:tender_id', auth_1.authenticate, async (req, res) => {
    if (live.sourceForId(req.params.tender_id)) {
        try {
            return res.json(await live.sourceForId(req.params.tender_id).getTender(req.params.tender_id));
        }
        catch (err) {
            return sendError(res, err);
        }
    }
    try {
        const tenderId = req.params.tender_id;
        const tender = await tenderService.getTender(tenderId);
        res.json(tender);
        // Read its documents in the background now, so the Assessment page opens ready (8 Dec 2026). 16 Dec: a GeM
        // bid's own document at once (ahead of the background queue), and the full reading first in its queue.
        setImmediate(() => {
            require('../services/tenderDocuments.service').readGemBidNow(tenderId).catch(() => {});
            require('../services/tenderReader.service').readAhead(tenderId, { first: true }).catch(() => {});
        });
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// PATCH /:tender_id - Update tender (analyst or admin)
// Fetch from source: check this tender on its own portal now (button), or when opened (auto: only if
// not checked for 6 hours). Every signed-in user; it only reads the portal.
router.post('/:tender_id/refresh', auth_1.authenticate, async (req, res) => {
    // The automatic check (auto: true, at most every few hours) is for everyone; the button — a portal request
    // at most once a minute a tender — is for analysts, managers and admins (security review, 14 Dec 2026)
    if (!req.body?.auto && !['analyst', 'manager', 'admin'].includes(req.user?.role)) return res.status(403).json({ detail: 'Only analysts, managers and admins can check a tender on its portal. It is checked automatically every few hours.' });
    if (live.sourceForId(req.params.tender_id)) return res.json({ skipped: 'live', changes: {}, summary: [] });
    try {
        const { refreshTender } = require('../services/tenderRefresh.service');
        const result = await refreshTender(req.params.tender_id, { auto: !!req.body?.auto, user: req.user });
        const tender = result.updates ? await tenderService.getTender(req.params.tender_id) : undefined;
        res.json({ ...result, tender });
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        console.error('[Refresh] failed:', err.message);
        res.status(502).json({ detail: `Couldn't reach the portal right now (${err.code || err.message}). Try again shortly.` });
    }
});
// Personal deadline alert on this tender (every signed-in user, their own): read, set (7 / 3 / 1 days before), remove
const reminderService = require('../services/reminder.service');
const sendErr = (res, err) => (err instanceof errorHandler_1.AppError
    ? res.status(err.statusCode).json({ detail: err.message })
    : res.status(500).json({ detail: 'Internal server error' }));
router.get('/:tender_id/reminder', auth_1.authenticate, async (req, res) => {
    try { res.json({ reminder: await reminderService.getReminder(req.user.id, req.params.tender_id) }); }
    catch (err) { sendErr(res, err); }
});
router.put('/:tender_id/reminder', auth_1.authenticate, async (req, res) => {
    try { res.json({ reminder: await reminderService.setReminder(req.user.id, req.params.tender_id, req.body?.days_before) }); }
    catch (err) { sendErr(res, err); }
});
router.delete('/:tender_id/reminder', auth_1.authenticate, async (req, res) => {
    try { res.json(await reminderService.removeReminder(req.user.id, req.params.tender_id)); }
    catch (err) { sendErr(res, err); }
});
// Tender Assessment Sheet (4 Dec 2026): read (everyone signed in), save (analyst, manager, admin), Word download
const assessmentService = require('../services/assessment.service');
// Read the tender's PDFs for the scope of work (section D), word for word; force=true reads them again
// Read the tender's documents: the sheet at once when the read is quick, otherwise 202 with the
// reader's progress — the page then asks GET …/assessment/scope every few seconds (8 Dec 2026)
const sendReading = (res, r) => {
    if (r.done) return res.json(r.sheet);
    if (r.status.state === 'failed') return res.status(502).json({ detail: `Couldn't read the tender's documents right now (${r.status.error || 'error'}).` });
    return res.status(202).json({ reading: true, progress: r.status });
};
router.post('/:tender_id/assessment/scope', auth_1.authenticate, async (req, res) => {
    // "Read again" (force: download and read every file again) is for analysts, managers and admins (14 Dec 2026)
    if (req.body?.force && !['analyst', 'manager', 'admin'].includes(req.user?.role)) return res.status(403).json({ detail: 'Only analysts, managers and admins can read the tender files again.' });
    try {
        sendReading(res, await assessmentService.startReading(req.params.tender_id, { force: !!req.body?.force }));
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        console.error('[Scope] failed:', err.message);
        res.status(502).json({ detail: `Couldn't read the tender's documents right now (${err.code || err.message}).` });
    }
});
router.get('/:tender_id/assessment/scope', auth_1.authenticate, async (req, res) => {
    try {
        sendReading(res, await assessmentService.readingStatus(req.params.tender_id));
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Could not check the reading' });
    }
});
router.get('/:tender_id/assessment', auth_1.authenticate, async (req, res) => {
    try {
        res.json(await assessmentService.getAssessment(req.params.tender_id));
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError) return res.status(err.statusCode).json({ detail: err.message });
        console.error('[Assessment] read failed:', err.message);
        res.status(500).json({ detail: 'Could not load the assessment' });
    }
});
router.put('/:tender_id/assessment', auth_1.authenticate, (0, auth_1.requireRole)('analyst', 'manager', 'admin'), async (req, res) => {
    try {
        const tenderId = req.params.tender_id;
        const saved = await assessmentService.saveAssessment(tenderId, req.body, req.user);
        await auditService.logAction(req.user.id, 'tender', tenderId, 'save_assessment', { sheet_no: saved.sheet_no, status: saved.status, version: saved.version }, req.ip);
        res.json(saved);
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError) return res.status(err.statusCode).json({ detail: err.message });
        console.error('[Assessment] save failed:', err.message);
        res.status(500).json({ detail: 'Could not save the assessment' });
    }
});
router.get('/:tender_id/assessment/docx', auth_1.authenticate, async (req, res) => {
    try {
        const { buffer, fileName } = await assessmentService.assessmentDocx(req.params.tender_id);
        // the Documents tab lists every Word file made (not the copy fetched to share it from this device)
        if (req.query.purpose !== 'share') require('../services/documents.service').record(req.params.tender_id, req.user, { format: 'word', fileName });
        else require('../services/documents.service').record(req.params.tender_id, req.user, { format: 'word', fileName, action: 'share', sharedWith: 'this device\'s share menu' });
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        res.send(buffer);
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError) return res.status(err.statusCode).json({ detail: err.message });
        console.error('[Assessment] Word file failed:', err.message);
        res.status(500).json({ detail: 'Could not make the Word file' });
    }
});
// POST /:tender_id/assessment/pdf-made - the print view was opened to save a PDF (Documents tab)
// (only for a tender that exists; at most one record per person per sheet per minute — documents.recordPdf, 15 Dec 2026)
router.post('/:tender_id/assessment/pdf-made', auth_1.authenticate, async (req, res) => {
    try {
        res.json({ ok: true, ...(await require('../services/documents.service').recordPdf(req.params.tender_id, req.user, req.body?.file_name)) });
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError) return res.status(err.statusCode).json({ detail: err.message });
        console.error('[Documents] PDF record failed:', err.message);
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// POST /:tender_id/assessment/share-email - email the sheet's Word file to 1–5 people { to, message }
// (analysts, managers and admins only; at most 20 recipients a person a day — documents.service.js. Security review, 14 Dec 2026)
router.post('/:tender_id/assessment/share-email', auth_1.authenticate, (0, auth_1.requireRole)('analyst', 'manager', 'admin'), async (req, res) => {
    try {
        res.json(await require('../services/documents.service').shareByEmail(req.params.tender_id, req.user, req.body || {}));
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError) return res.status(err.statusCode).json({ detail: err.message });
        console.error('[Documents] share failed:', err.message);
        res.status(500).json({ detail: 'Could not share the sheet' });
    }
});
router.patch('/:tender_id', auth_1.authenticate, (0, auth_1.requireRole)('analyst', 'manager', 'admin'), async (req, res) => {
    try {
        const tenderId = req.params.tender_id;
        // The owner must be an active TenderIQ user (or none) — 15 Dec 2026
        if (req.body && Object.prototype.hasOwnProperty.call(req.body, 'assigned_to') && req.body.assigned_to) {
            const { pool } = require('../db');
            const [[owner]] = await pool.query("SELECT id FROM users WHERE id = ? AND is_active = 1 AND COALESCE(signup_status, 'approved') NOT IN ('pending', 'rejected', 'deleted')", [String(req.body.assigned_to)]);
            if (!owner) throw new errorHandler_1.AppError('That person is not an active TenderIQ user.', 422);
        }
        const updated = await tenderService.updateTender(tenderId, req.body);
        await auditService.logAction(req.user.id, 'tender', tenderId, 'update', req.body, req.ip);
        res.json(updated);
    }
    catch (err) {
        if (err instanceof zod_1.z.ZodError)
            return res.status(422).json({ detail: err.issues });
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// POST /:tender_id/shortlist - Shortlist tender
router.post('/:tender_id/shortlist', auth_1.authenticate, (0, auth_1.requireRole)('analyst', 'manager', 'admin'), async (req, res) => {
    try {
        const tenderId = req.params.tender_id;
        const updated = await tenderService.shortlistTender(tenderId);
        await auditService.logAction(req.user.id, 'tender', tenderId, 'shortlist', undefined, req.ip);
        res.json(updated);
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// POST /:tender_id/tags - Add tag
router.post('/:tender_id/tags', auth_1.authenticate, (0, auth_1.requireRole)('analyst', 'manager', 'admin'), async (req, res) => {
    try {
        const { tag_name } = req.body;
        if (!tag_name) {
            throw new errorHandler_1.AppError('tag_name is required', 422);
        }
        const tenderId = req.params.tender_id;
        const tag = await tenderService.addTag(tenderId, tag_name);
        res.status(201).json(tag);
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// DELETE /:tender_id/tags/:tag_name - Remove tag
router.delete('/:tender_id/tags/:tag_name', auth_1.authenticate, (0, auth_1.requireRole)('analyst', 'manager', 'admin'), async (req, res) => {
    try {
        const tenderId = req.params.tender_id;
        const tagName = req.params.tag_name;
        await tenderService.removeTag(tenderId, tagName);
        res.status(204).send();
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// POST /:tender_id/tags/:tag_name/delete - Remove tag via POST (workaround for hosts blocking DELETE)
router.post('/:tender_id/tags/:tag_name/delete', auth_1.authenticate, (0, auth_1.requireRole)('analyst', 'manager', 'admin'), async (req, res) => {
    try {
        const tenderId = req.params.tender_id;
        const tagName = req.params.tag_name;
        await tenderService.removeTag(tenderId, tagName);
        res.status(204).send();
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// GET /:tender_id/comments - The tender's comments, oldest first, with who wrote them (15 Dec 2026: this route was
// missing, so the tender page never showed comments)
router.get('/:tender_id/comments', auth_1.authenticate, async (req, res) => {
    try {
        const { pool } = require('../db');
        const [rows] = await pool.query(
            `SELECT c.id, c.comment AS content, c.created_at, c.user_id, u.full_name AS created_by_name
               FROM tender_comments c LEFT JOIN users u ON u.id = c.user_id
              WHERE c.tender_id = ? ORDER BY c.created_at ASC LIMIT 500`, [req.params.tender_id]);
        res.json({ items: rows });
    }
    catch (err) {
        console.error('[Comments] list failed:', err.message);
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// POST /:tender_id/comments - Add comment ({ comment } or { content } — the page sends content)
router.post('/:tender_id/comments', auth_1.authenticate, (0, auth_1.requireRole)('analyst', 'manager', 'admin'), async (req, res) => {
    try {
        const comment = String(req.body?.comment ?? req.body?.content ?? '').trim().slice(0, 4000);
        if (!comment) {
            throw new errorHandler_1.AppError('comment is required', 422);
        }
        const tenderId = req.params.tender_id;
        const created = await tenderService.addComment(tenderId, req.user.id, comment);
        res.status(201).json(created);
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// GET /:tender_id/documents/:doc_id/file - One of the tender's stored documents, to view inside TenderIQ (15 Dec 2026).
// PDFs are sent to show in the page (inline); other files (ZIP, Word) as a download. tenderDocuments.documentFile
router.get('/:tender_id/documents/:doc_id/file', auth_1.authenticate, async (req, res) => {
    try {
        const f = await require('../services/tenderDocuments.service').documentFile(req.params.tender_id, req.params.doc_id);
        res.setHeader('Content-Type', f.contentType);
        res.setHeader('Content-Disposition', `${f.inline ? 'inline' : 'attachment'}; filename="${f.fileName}"`);
        res.setHeader('Cache-Control', 'private, max-age=600');
        res.send(f.buffer);
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError) return res.status(err.statusCode).json({ detail: err.message });
        console.error('[Documents] view failed:', err.message);
        res.status(500).json({ detail: 'Could not get the document' });
    }
});
// GET /:tender_id/documents - List documents
router.get('/:tender_id/documents', auth_1.authenticate, async (req, res) => {
    if (live.sourceForId(req.params.tender_id)) {
        try {
            return res.json(await live.sourceForId(req.params.tender_id).getDocuments(req.params.tender_id));
        }
        catch (err) {
            return sendError(res, err);
        }
    }
    try {
        const tenderId = req.params.tender_id;
        // Fetches GeM's bid document on first view (cached; ?refresh=1 re-fetches)
        const { getDocumentsBundle } = require('../services/tenderDocuments.service');
        const bundle = await getDocumentsBundle(tenderId, { refresh: req.query.refresh === '1' });
        res.json(bundle);
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// GET /:tender_id/history - Get audit trail
router.get('/:tender_id/history', auth_1.authenticate, async (req, res) => {
    if (live.sourceForId(req.params.tender_id)) return res.json([]);
    try {
        const tenderId = req.params.tender_id;
        const history = await tenderService.getTenderHistory(tenderId);
        res.json(history);
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});

exports.default = router;