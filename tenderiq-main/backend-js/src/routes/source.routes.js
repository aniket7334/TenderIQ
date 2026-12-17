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
const auth_1 = require("../middleware/auth");
const sourceService = __importStar(require("../services/source.service"));
const errorHandler_1 = require("../middleware/errorHandler");
const scrapeTasks_1 = require("../workers/scrapeTasks");
const router = (0, express_1.Router)();
// GET / - List all sources
router.get('/', auth_1.authenticate, async (_req, res) => {
    try {
        const sources = await sourceService.listSources();
        res.json(sources);
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// GET /gem-documents - How far the background reading of GeM bid documents has got (15 Dec 2026)
router.get('/gem-documents', auth_1.authenticate, (0, auth_1.requireRole)('analyst', 'manager', 'admin'), async (_req, res) => {
    try {
        res.json(await require('../services/tenderDocuments.service').gemReadProgress());
    }
    catch (err) {
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// GET /ocr - OCR for scanned PDFs: on or off, and the server's memory now (17 Dec 2026)
const ocrState = async () => {
    const s = await require('../services/appSettings.service').getSwitch('ocr_enabled');
    const limitMb = Number(process.env.MEMORY_LIMIT_MB) || (process.env.RENDER ? 512 : 0);
    return {
        enabled: s.value, is_default: s.is_default, updated_at: s.updated_at, updated_by_name: s.updated_by_name,
        default_on_this_server: require('../services/appSettings.service').DEFAULTS.ocr_enabled,
        memory_mb: Math.round(process.memoryUsage().rss / 1048576), memory_limit_mb: limitMb || null,
        // OCR does not start above this (pdfOcr.service.js)
        ocr_pauses_above_mb: limitMb ? Math.round(limitMb * 0.6) : null,
    };
};
router.get('/ocr', auth_1.authenticate, (0, auth_1.requireRole)('analyst', 'manager', 'admin'), async (_req, res) => {
    try { res.json(await ocrState()); }
    catch { res.status(500).json({ detail: 'Internal server error' }); }
});
// PUT /ocr - switch OCR on or off (admin only): { enabled: true | false }
router.put('/ocr', auth_1.authenticate, (0, auth_1.requireRole)('admin'), async (req, res) => {
    try {
        if (typeof req.body?.enabled !== 'boolean') return res.status(422).json({ detail: 'enabled must be true or false' });
        await require('../services/appSettings.service').setSwitch('ocr_enabled', req.body.enabled, req.user);
        console.log(`[OCR] switched ${req.body.enabled ? 'on' : 'off'} by ${req.user.email}`);
        res.json(await ocrState());
    }
    catch { res.status(500).json({ detail: 'Internal server error' }); }
});
// POST / - Create source (admin only)
router.post('/', auth_1.authenticate, (0, auth_1.requireRole)('admin'), async (req, res) => {
    try {
        const { name, base_url, adapter_type, is_active, scrape_interval_minutes, config, priority } = req.body;
        if (!name || !base_url) {
            throw new errorHandler_1.AppError('name and base_url are required', 422);
        }
        const source = await sourceService.createSource({
            name,
            baseUrl: base_url,
            adapterType: adapter_type,
            isActive: is_active,
            scrapeIntervalMinutes: scrape_interval_minutes,
            config,
            priority,
        });
        res.status(201).json(source);
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// POST /scrape-all - Trigger scrape all (every signed-in role: the "Scrape Now" button on the Dashboard and Tenders page; a run already going is joined, never doubled)
// NOTE: Must be defined before /:source_id routes to avoid "scrape-all" matching as a source_id
// (analysts, managers and admins; not again within 5 minutes of the last run finishing — security review, 14 Dec 2026:
// each run reads every source and loads the small live server)
router.post('/scrape-all', auth_1.authenticate, (0, auth_1.requireRole)('analyst', 'manager', 'admin'), async (req, res) => {
    try {
        const last = await (0, scrapeTasks_1.getScrapeAllStatus)().catch(() => null);
        const gapMs = last && !last.running && last.finishedAt ? Date.now() - new Date(last.finishedAt).getTime() : Infinity;
        if (gapMs < 5 * 60 * 1000) {
            const wait = Math.ceil((5 * 60 * 1000 - gapMs) / 60000);
            return res.status(429).json({ detail: `All sources were just fetched. Try again in ${wait} minute${wait === 1 ? '' : 's'}.` });
        }
        // Fire and forget - start scraping in background. The Refresh button sends { quick: true }:
        // only the newest pages of each source, every website in parallel, live regions too.
        (0, scrapeTasks_1.scrapeAllSources)({ quick: !!(req.body && req.body.quick) })
            .then(() => console.log('[Scrape] All sources scrape completed'))
            .catch((err) => console.error('[Scrape] All sources scrape failed:', err));
        res.json({ message: 'Scrape all task started - fetching tenders from all active sources' });
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// GET /scrape-all/status - Progress of the "all sources" run (Refresh button on the Tenders page)
router.get('/scrape-all/status', auth_1.authenticate, async (_req, res) => {
    try {
        res.json(await (0, scrapeTasks_1.getScrapeAllStatus)());
    }
    catch (err) {
        res.status(500).json({ detail: 'Could not read the scrape status' });
    }
});
// GET /live - Sources read live and never stored (TED for Europe), with a health check.
// ?fresh=1 asks TED again instead of using the 10-minute cache. Defined before /:source_id.
router.get('/live', auth_1.authenticate, async (req, res) => {
    try {
        res.json({ items: await require('../sources').sourceInfos({ fresh: req.query.fresh === '1' }) });
    }
    catch (err) {
        res.status(500).json({ detail: 'Could not check live sources' });
    }
});
// PATCH /live/:id - Edit a live source (admin): { is_active, sync_minutes }
router.patch('/live/:id', auth_1.authenticate, (0, auth_1.requireRole)('admin'), async (req, res) => {
    try {
        const { is_active, sync_minutes } = req.body || {};
        const info = await require('../sources').updateSource(req.params.id, { is_active, sync_minutes });
        if (!info) return res.status(404).json({ detail: 'Unknown live source' });
        res.json(info);
    }
    catch (err) {
        res.status(500).json({ detail: 'Could not save the live source settings' });
    }
});
// POST /live/:id/sync - Refresh a live source now (admin) — the "Sync now" button
router.post('/live/:id/sync', auth_1.authenticate, (0, auth_1.requireRole)('admin'), async (req, res) => {
    try {
        const info = await require('../sources').syncNow(req.params.id);
        if (!info) return res.status(404).json({ detail: 'Unknown live source' });
        res.json(info);
    }
    catch (err) {
        console.error(`[Live sources] sync of ${req.params.id} failed:`, err);
        res.status(502).json({ detail: 'Sync failed — the source did not answer. Please try again shortly.' });
    }
});
// POST /scrape-type/:adapter - Scrape only the source(s) of one portal, e.g. "gem"
// (used by the dashboard's "GeM Now" button). Defined before /:source_id routes.
router.post('/scrape-type/:adapter', auth_1.authenticate, (0, auth_1.requireRole)('admin', 'manager', 'analyst'), async (req, res) => {
    try {
        const { pool } = require('../db');
        const adapter = String(req.params.adapter).toLowerCase();
        const [sources] = await pool.execute(
            'SELECT id, name FROM tender_sources WHERE adapter_type = ? AND is_active = 1',
            [adapter]
        );
        if (!sources.length)
            return res.status(404).json({ detail: `No active ${adapter.toUpperCase()} source configured` });
        for (const s of sources)
            await (0, scrapeTasks_1.closeStaleRuns)(s.id);
        const [running] = await pool.execute(
            `SELECT r.id FROM scrape_runs r WHERE r.status = 'running' AND r.source_id IN (${sources.map(() => '?').join(',')}) LIMIT 1`,
            sources.map((s) => s.id)
        );
        if (running.length)
            return res.status(409).json({ detail: `${sources[0].name} is already being scraped — new tenders will appear shortly` });
        // Fire and forget — the hourly-style incremental run only fetches bids
        // published since the last run, so it usually finishes in under a minute.
        for (const s of sources) {
            (0, scrapeTasks_1.scrapeSource)(s.id)
                .then(() => console.log(`[Scrape] '${s.name}' scrape completed`))
                .catch((err) => console.error(`[Scrape] '${s.name}' scrape failed:`, err));
        }
        res.json({ message: `Fetching the latest ${sources.map((s) => s.name).join(', ')} tenders` });
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// GET /:source_id - Get source detail
router.get('/:source_id', auth_1.authenticate, async (req, res) => {
    try {
        const sourceId = req.params.source_id;
        const source = await sourceService.getSource(sourceId);
        res.json(source);
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// PATCH /:source_id - Update source (admin only)
router.patch('/:source_id', auth_1.authenticate, (0, auth_1.requireRole)('admin'), async (req, res) => {
    try {
        const sourceId = req.params.source_id;
        const { name, base_url, adapter_type, is_active, scrape_interval_minutes, config, priority } = req.body;
        const source = await sourceService.updateSource(sourceId, {
            name,
            baseUrl: base_url,
            adapterType: adapter_type,
            isActive: is_active,
            scrapeIntervalMinutes: scrape_interval_minutes,
            config,
            priority,
        });
        res.json(source);
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// DELETE /:source_id - Delete source (admin only)
router.delete('/:source_id', auth_1.authenticate, (0, auth_1.requireRole)('admin'), async (req, res) => {
    try {
        const sourceId = req.params.source_id;
        await sourceService.deleteSource(sourceId);
        res.status(204).send();
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// POST /:source_id/delete - Delete source via POST (workaround for hosts blocking DELETE)
router.post('/:source_id/delete', auth_1.authenticate, (0, auth_1.requireRole)('admin'), async (req, res) => {
    try {
        const sourceId = req.params.source_id;
        await sourceService.deleteSource(sourceId);
        res.status(204).send();
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// POST /:source_id/scrape - Trigger scrape (admin only)
router.post('/:source_id/scrape', auth_1.authenticate, (0, auth_1.requireRole)('admin'), async (req, res) => {
    try {
        const sourceId = req.params.source_id;
        const source = await sourceService.getSource(sourceId);
        // Fire and forget - start scraping in background
        (0, scrapeTasks_1.scrapeSource)(sourceId)
            .then(() => console.log(`[Scrape] Source '${source.name}' scrape completed`))
            .catch((err) => console.error(`[Scrape] Source '${source.name}' scrape failed:`, err));
        res.json({ message: `Scrape task started for source '${source.name}'` });
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
// GET /:source_id/runs - List scrape runs
router.get('/:source_id/runs', auth_1.authenticate, async (req, res) => {
    try {
        const { page, page_size } = req.query;
        const sourceId = req.params.source_id;
        const runs = await sourceService.getScrapeRuns(sourceId, page ? Number(page) : 1, page_size ? Number(page_size) : 20);
        res.json(runs);
    }
    catch (err) {
        if (err instanceof errorHandler_1.AppError)
            return res.status(err.statusCode).json({ detail: err.message });
        res.status(500).json({ detail: 'Internal server error' });
    }
});
exports.default = router;
//# sourceMappingURL=source.routes.js.map