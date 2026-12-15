"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const auth_routes_1 = __importDefault(require("./auth.routes"));
const tender_routes_1 = __importDefault(require("./tender.routes"));
const source_routes_1 = __importDefault(require("./source.routes"));
const keyword_routes_1 = __importDefault(require("./keyword.routes"));
const alert_routes_1 = __importDefault(require("./alert.routes"));
const template_routes_1 = __importDefault(require("./template.routes"));
const tenderNote_routes_1 = __importDefault(require("./tenderNote.routes"));
const admin_routes_1 = __importDefault(require("./admin.routes"));
const router = (0, express_1.Router)();
router.use('/auth', auth_routes_1.default);
router.use('/tenders', tender_routes_1.default);
router.use('/sources', source_routes_1.default);
router.use('/keywords', keyword_routes_1.default);
router.use('/alerts', alert_routes_1.default);
router.use('/templates', template_routes_1.default);
router.use('/tender-notes', tenderNote_routes_1.default);
router.use('/admin', admin_routes_1.default);

// Dashboard endpoint accessible to all authenticated users
const auth_1 = require("../middleware/auth");
const { pool } = require("../db");
// Company letterhead for the Tender Assessment Word / PDF (one for the company): read (everyone),
// change (analysts, managers, admins — the people who prepare assessment sheets)
router.get('/letterhead', auth_1.authenticate, async (_req, res) => {
    try {
        const lh = require('../services/letterhead.service');
        res.json(lh.forClient(await lh.getLetterhead()));
    } catch (err) {
        console.error('Letterhead error:', err.message);
        res.status(500).json({ detail: 'Internal server error' });
    }
});
router.put('/letterhead', auth_1.authenticate, (0, auth_1.requireRole)('analyst', 'manager', 'admin'), async (req, res) => {
    try {
        const lh = require('../services/letterhead.service');
        res.json(lh.forClient(await lh.saveLetterhead(req.body || {}, req.user)));
    } catch (err) {
        if (err.statusCode) return res.status(err.statusCode).json({ detail: err.message });
        console.error('Letterhead save error:', err.message);
        res.status(500).json({ detail: 'Internal server error' });
    }
});

// GET /documents - Word files and PDFs made from assessment sheets (Documents tab), newest first
router.get('/documents', auth_1.authenticate, async (req, res) => {
    try {
        res.json({ items: await require('../services/documents.service').list({ search: req.query.search, format: req.query.format, viewer: req.user }) });
    } catch (err) {
        console.error('Documents error:', err.message);
        res.status(500).json({ detail: 'Internal server error' });
    }
});

// GET /users - Active team members for the tender page's "Assigned Owner" picker: name and role only (no emails)
router.get('/users', auth_1.authenticate, async (_req, res) => {
    try {
        const [rows] = await pool.query(
            `SELECT id, full_name, role FROM users
              WHERE is_active = 1 AND COALESCE(signup_status, 'approved') NOT IN ('pending', 'rejected', 'deleted')
              ORDER BY full_name`);
        res.json({ items: rows });
    } catch (err) {
        console.error('Users list error:', err.message);
        res.status(500).json({ detail: 'Internal server error' });
    }
});

router.get('/dashboard', auth_1.authenticate, async (_req, res) => {
    try {
        const now = new Date();
        const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const sevenDaysFromNow = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

        const [[totalR], [newR], [shortR], [sourceR], [todayR], [closingR]] = await Promise.all([
            pool.execute('SELECT COUNT(*) as c FROM tenders'),
            pool.execute("SELECT COUNT(*) as c FROM tenders WHERE status = 'new'"),
            pool.execute("SELECT COUNT(*) as c FROM tenders WHERE is_shortlisted = 1"),
            pool.execute('SELECT COUNT(*) as c FROM tender_sources WHERE is_active = 1'),
            pool.execute('SELECT COUNT(*) as c FROM tenders WHERE created_at >= ?', [todayStart]),
            pool.execute('SELECT COUNT(*) as c FROM tenders WHERE submission_end_date >= ? AND submission_end_date <= ?', [now, sevenDaysFromNow]),
        ]);

        const [upcomingRows] = await pool.execute(
            `SELECT t.id, t.title, t.reference_no, t.client_name, t.submission_end_date, t.estimated_project_cost, t.status,
                    s.name as source_name
             FROM tenders t LEFT JOIN tender_sources s ON t.source_id = s.id
             WHERE t.submission_end_date >= ?
             ORDER BY t.submission_end_date ASC LIMIT 10`, [now]
        );

        const [recentRuns] = await pool.execute(
            'SELECT * FROM scrape_runs ORDER BY started_at DESC LIMIT 5'
        );

        const [statusGroups] = await pool.execute('SELECT status, COUNT(*) as cnt FROM tenders GROUP BY status');
        const tenders_by_status = {};
        for (const g of statusGroups) tenders_by_status[g.status] = g.cnt;

        const [sourceGroups] = await pool.execute(
            `SELECT s.name, COUNT(t.id) as cnt FROM tenders t
             LEFT JOIN tender_sources s ON t.source_id = s.id
             GROUP BY s.name ORDER BY cnt DESC LIMIT 10`
        );
        const tenders_by_source = {};
        for (const g of sourceGroups) tenders_by_source[g.name || 'Unknown'] = g.cnt;

        res.json({
            total_tenders: totalR[0].c,
            new_tenders: newR[0].c,
            shortlisted_tenders: shortR[0].c,
            active_sources: sourceR[0].c,
            tenders_today: todayR[0].c,
            closing_soon: closingR[0].c,
            upcoming_deadlines: upcomingRows,
            recent_scrape_runs: recentRuns,
            tenders_by_status,
            tenders_by_source,
        });
    } catch (err) {
        console.error('Dashboard error:', err);
        res.status(500).json({ detail: 'Internal server error' });
    }
});

// POST /extract-costs — fill in EMD and estimated cost from each tender's OWN information (5 Dec 2026).
// Never a guess: 1. the tender's text, only where it labels the estimated cost; 2. the tender checked on
// its own portal (Fetch from source: GeM bid document / the portal's EMD and value fields) — open
// tenders missing an amount, non-GeM first, then GeM keyword matches, within ~90 seconds per click.
router.post('/extract-costs', auth_1.authenticate, (0, auth_1.requireRole)('manager', 'admin'), async (req, res) => {
    try {
        const amounts = require('../services/amounts.service');
        await amounts.ensureColumns();
        const [missing] = await pool.query(
            `SELECT t.id, t.title, t.name_of_work, t.scope_of_work, s.adapter_type
               FROM tenders t JOIN tender_sources s ON s.id = t.source_id
              WHERE t.submission_end_date > NOW() AND s.is_active = 1
                AND (t.estimated_project_cost IS NULL OR t.estimated_project_cost = 0 OR t.emd_amount IS NULL OR t.emd_amount = 0)
              ORDER BY (s.adapter_type = 'gem'), t.is_priority DESC, t.submission_end_date`);
        // 1. Labelled in the tender's own text
        let fromText = 0;
        for (const t of missing) {
            const cost = amounts.costFromText([t.title, t.name_of_work, t.scope_of_work].filter(Boolean).join(' '));
            if (!cost) continue;
            const [r] = await pool.query(
                "UPDATE tenders SET estimated_project_cost = ?, estimated_cost_source = 'tender_text', updated_at = NOW() WHERE id = ? AND (estimated_project_cost IS NULL OR estimated_project_cost = 0)",
                [cost, t.id]);
            fromText += r.affectedRows;
        }
        // 2. Checked on its own portal, within the time budget (portals are read politely, one at a time)
        const { refreshTender } = require('../services/tenderRefresh.service');
        const until = Date.now() + 90 * 1000;
        const queue = missing.filter((t) => t.adapter_type !== 'gem')
            .concat(missing.filter((t) => t.adapter_type === 'gem').slice(0, 60));
        let checked = 0, updated = 0, failed = 0;
        for (const t of queue) {
            if (Date.now() > until) break;
            try {
                const r = await refreshTender(t.id, { auto: true, user: req.user });
                if (r.skipped) continue;
                checked++;
                if (r.changes && (r.changes.emd_amount || r.changes.estimated_project_cost)) updated++;
            } catch { failed++; }
        }
        const [[left]] = await pool.query(
            `SELECT SUM(t.estimated_project_cost IS NULL OR t.estimated_project_cost = 0) AS no_cost,
                    SUM(t.emd_amount IS NULL OR t.emd_amount = 0) AS no_emd, COUNT(*) AS open_tenders
               FROM tenders t WHERE t.submission_end_date > NOW()`);
        res.json({
            missing_before: missing.length,
            from_tender_text: fromText,
            checked_on_portal: checked,
            updated_from_portal: updated,
            portal_errors: failed,
            open_tenders: Number(left.open_tenders),
            still_without_cost: Number(left.no_cost || 0),
            still_without_emd: Number(left.no_emd || 0),
            note: 'Amounts come only from the tender (its portal fields, GeM bid document or labelled text); none are estimated.',
        });
    } catch (err) {
        console.error('Extract costs error:', err);
        res.status(500).json({ detail: 'Internal server error' });
    }
});

// ─── Deep Scrape API — Live Government Tender Data ──────────
const { deepScrapeAll } = require('../scrapers/deepScraper');

// In-memory cache for deep scrape results (avoid hammering govt servers)
let _deepScrapeCache = null;
let _deepScrapeCacheTime = 0;
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes

/**
 * GET /api/v1/live-tenders
 *
 * Fetches LIVE tender data from Indian government portals with deep scraping
 * for estimated costs. Results are cached for 30 minutes.
 *
 * Query params:
 *   - sources: comma-separated (cppp,ireps,etenders) — default: all
 *   - maxDetail: max detail pages to scrape per source (1-20, default: 10)
 *   - skipDetail: true to skip Step 2 (faster, no costs) — default: false
 *   - fresh: true to bypass cache — default: false
 *
 * Response: { tenders: [...], meta: { ... } }
 */
router.get('/live-tenders', auth_1.authenticate, async (req, res) => {
    try {
        const fresh = req.query.fresh === 'true';
        const skipDetail = req.query.skipDetail === 'true';
        const maxDetail = Math.min(20, Math.max(1, parseInt(req.query.maxDetail) || 10));
        const sources = req.query.sources
            ? req.query.sources.split(',').map(s => s.trim().toLowerCase())
            : ['cppp', 'ireps', 'etenders'];

        // Return cached result if available and not stale
        if (!fresh && _deepScrapeCache && (Date.now() - _deepScrapeCacheTime) < CACHE_TTL_MS) {
            console.log('[Live-Tenders] Returning cached result');
            return res.json({
                ..._deepScrapeCache,
                meta: { ..._deepScrapeCache.meta, cached: true, cache_age_seconds: Math.round((Date.now() - _deepScrapeCacheTime) / 1000) },
            });
        }

        console.log(`[Live-Tenders] Starting deep scrape — sources: ${sources.join(',')} | maxDetail: ${maxDetail} | skipDetail: ${skipDetail}`);

        const result = await deepScrapeAll({
            sources,
            maxDetailPages: maxDetail,
            skipDetail,
        });

        // Cache the result
        _deepScrapeCache = result;
        _deepScrapeCacheTime = Date.now();

        res.json(result);
    } catch (err) {
        console.error('Live tenders error:', err);
        console.error('[Live tenders] failed:', err);
        res.status(500).json({ detail: 'Failed to fetch live tenders. Please try again.' });
    }
});

/**
 * POST /api/v1/live-tenders/import
 *
 * Import live-scraped tenders into the database.
 * Deep-scrapes all sources, then upserts new tenders into the tenders table.
 */
router.post('/live-tenders/import', auth_1.authenticate, (0, auth_1.requireRole)('admin', 'analyst'), async (req, res) => {
    try {
        const { v4: uuidv4 } = require('uuid');
        const { detectCategories } = require('../services/category.service');

        const result = await deepScrapeAll({
            maxDetailPages: 10,
            skipDetail: false,
        });

        let imported = 0;
        let skipped = 0;

        for (const tender of result.tenders) {
            // Skip if already exists by reference number
            if (tender.referenceNo) {
                const [existing] = await pool.execute(
                    'SELECT id FROM tenders WHERE reference_no = ? LIMIT 1',
                    [tender.referenceNo]
                );
                if (existing.length > 0) {
                    // Update estimated cost if we now have it
                    if (tender.estimatedCost && existing.length) {
                        await pool.execute(
                            'UPDATE tenders SET estimated_project_cost = ?, updated_at = NOW() WHERE id = ? AND estimated_project_cost IS NULL',
                            [tender.estimatedCost, existing[0].id]
                        );
                    }
                    skipped++;
                    continue;
                }
            }

            const tenderId = uuidv4();
            await pool.execute(
                `INSERT INTO tenders (
                    id, reference_no, title, name_of_work, client_name, issued_by,
                    location, estimated_project_cost, estimated_cost_currency,
                    emd_amount, tender_fee, issue_date, submission_end_date,
                    scope_of_work, source_url, status, is_shortlisted, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?, 'new', 0, NOW(), NOW())`,
                [
                    tenderId,
                    tender.referenceNo || null,
                    tender.title,
                    tender.scopeOfWork || null,
                    tender.organization || null,
                    tender.organization || null,
                    tender.location || null,
                    tender.estimatedCost || null,
                    tender.emdAmount || null,
                    tender.tenderFee || null,
                    tender.publishDate || null,
                    tender.submissionEndDate || null,
                    tender.scopeOfWork || null,
                    tender.url || null,
                ]
            );

            // Auto-tag with categories
            const searchText = [tender.title, tender.organization, tender.scopeOfWork].filter(Boolean).join(' ');
            const categories = detectCategories(searchText);
            for (const cat of categories) {
                try {
                    await pool.execute(
                        'INSERT IGNORE INTO tender_tags (id, tender_id, tag_name, created_at) VALUES (?, ?, ?, NOW())',
                        [uuidv4(), tenderId, cat.category]
                    );
                } catch { }
            }

            imported++;
        }

        res.json({
            message: `Import complete: ${imported} new, ${skipped} existing`,
            imported,
            skipped,
            total_scraped: result.tenders.length,
            with_cost: result.meta.total_with_cost,
            meta: result.meta,
        });
    } catch (err) {
        console.error('Live tenders import error:', err);
        console.error('[Live tenders import] failed:', err);
        res.status(500).json({ detail: 'Failed to import live tenders. Please try again.' });
    }
});

exports.default = router;