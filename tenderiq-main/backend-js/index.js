"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const cors_1 = __importDefault(require("cors"));
const config_1 = require("./src/config");
// Live server (Singapore): Indian tender portals through the India relay in Mumbai — before any reader loads
require("./src/scrapers/indiaRelay").install();
// Missing intermediate certificates for a few Indian portals (New Mangalore) — checks stay on
require("./src/scrapers/extraCa").install();
const routes_1 = __importDefault(require("./src/routes"));
const errorHandler_1 = require("./src/middleware/errorHandler");
const scheduler_1 = require("./src/workers/scheduler");
const { pool } = require('./src/db');
const security = require('./src/middleware/security');

const app = (0, express_1.default)();
// Don't advertise the framework; Render sits in front, so trust its proxy for the real client IP
app.disable('x-powered-by');
// How many proxies sit in front: Render = 1; Vercel forwarding /api/v1 + Render = 2 (TRUST_PROXY_HOPS)
app.set('trust proxy', Math.max(0, Number(process.env.TRUST_PROXY_HOPS ?? 1)));
// Protective headers on every response
app.use(security.securityHeaders);

// ─── CORS ───────────────────────────────────────────────
app.use((0, cors_1.default)({
    origin: config_1.config.app.corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-HTTP-Method-Override'],
}));

// ─── Body Parsers ───────────────────────────────────────
// Request size (security review, 15 Dec 2026): 1 MB for normal requests — the largest real Assessment sheet is about
// 20 KB — so nobody can tie up the small server's memory with huge requests (10 MB before). Only the company
// letterhead image (up to 1.5 MB, about 2 MB as base64) gets 3 MB. Files (Word templates) use their own upload
// route and limits; tender PDFs / ZIPs are downloaded by the server itself and never pass through here.
app.use('/api/v1/letterhead', express_1.default.json({ limit: '3mb' }));
app.use(express_1.default.json({ limit: '1mb' }));
app.use(express_1.default.urlencoded({ extended: true, limit: '1mb' }));
// Malformed JSON → clean 400 (not a 500)
app.use((err, _req, res, next) => {
    if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) return res.status(400).json({ detail: 'The request body is not valid JSON.' });
    if (err && err.type === 'entity.too.large') return res.status(413).json({ detail: 'The request is too large.' });
    next(err);
});

// ─── Rate limits ────────────────────────────────────────
// Sign-in / sign-up: 30 attempts per 15 minutes per IP (plus a lockout per email, see auth routes)
app.use(['/api/v1/auth/login', '/api/v1/auth/register'], security.rateLimit({ windowMs: 15 * 60 * 1000, max: 30, keyPrefix: 'auth', message: 'Too many sign-in attempts from this network. Please wait 15 minutes and try again.' }));
// Forgot password (code emails, code checks): 30 per 15 minutes per IP, on top of the per-account limits
app.use('/api/v1/auth/forgot-password', security.rateLimit({ windowMs: 15 * 60 * 1000, max: 30, keyPrefix: 'reset', message: 'Too many password-reset attempts from this network. Please wait 15 minutes and try again.' }));
// Everything else: 600 requests per minute per IP (normal use stays far below)
app.use('/api/v1', security.rateLimit({ windowMs: 60 * 1000, max: 600, keyPrefix: 'api' }));

// ─── Method Override (for hosts that block DELETE/PATCH) ─
app.use((req, _res, next) => {
    const override = req.headers['x-http-method-override'];
    if (req.method === 'POST' && override) {
        req.method = override.toUpperCase();
    }
    next();
});

// ─── Uploaded files ─────────────────────────────────────
// Uploaded files are NOT served publicly (no /uploads). Template files are downloaded
// through GET /api/v1/templates/:id/file, which needs a signed-in user.

// ─── Health Check ───────────────────────────────────────
// Liveness for Render's health check and the keep-awake ping (17 Dec 2026): answers at once, without the database.
// /health below waited for a database connection; while the GeM sync and the document reader used all 5, Render's
// check timed out after 5 s and Render restarted the server again and again (sign-in failed meanwhile).
app.get('/healthz', (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ status: 'alive', uptime_s: Math.round(process.uptime()) });
});

// Any check that takes longer than this counts as "unknown" — the page always answers within about 2 s
const within = (p, ms = 2000) => Promise.race([Promise.resolve(p).catch(() => null), new Promise((r) => setTimeout(() => r(null), ms))]);

app.get('/health', async (_req, res) => {
    // Public: only whether things work. Details (counts, timings, error texts) are
    // admin-only at /api/v1/admin/system-health.
    try {
        const db = await within(pool.execute('SELECT 1').then(() => true));
        if (!db) return res.status(503).json({ status: 'unhealthy', database: 'not answering within 2 s' });
        const state = (x, okWord) => (x == null ? 'unknown' : x);
        const [gem, uk, ted, wb] = await Promise.all([
            within(require('./src/workers/scrapeTasks').getGemSyncStatus()),
            within(require('./src/sources/fts').health()),
            within(require('./src/sources/ted').tedHealth()),
            within(require('./src/sources/worldbank').status()),
        ]);
        res.json({
            status: 'healthy',
            database: 'connected',
            sources: {
                gem: gem ? (gem.last_error ? 'error' : gem.running ? 'syncing' : 'ok') : 'unknown',
                ted: state(ted && (ted.status === 'ok' ? 'ok' : 'error')),
                uk: state(uk && (uk.status === 'ready' ? 'ok' : uk.status === 'loading' ? 'loading' : 'error')),
                worldbank: state(wb && (wb.status === 'ready' ? 'ok' : wb.status === 'loading' ? 'loading' : 'error')),
            },
        });
    }
    catch {
        res.status(503).json({ status: 'unhealthy', database: 'disconnected' });
    }
});

// ─── API Routes ─────────────────────────────────────────
// Audit trail: records every successful change (who, what, from where) — see src/middleware/auditTrail.js
app.use('/api/v1', require('./src/middleware/auditTrail').auditTrail);
app.use('/api/v1', routes_1.default);

// ─── Not found (JSON, not the framework's HTML page) ────
app.use((_req, res) => res.status(404).json({ detail: 'Not found' }));

// ─── Error Handler ──────────────────────────────────────
app.use(errorHandler_1.errorHandler);

// ─── Start Server ───────────────────────────────────────
const port = config_1.config.app.port;
const server = app.listen(port, () => {
    console.log(`TenderIQ API server running on http://localhost:${port}`);
    console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
    // Sign-up approval column + login sessions table (Render doesn't run migrate.js)
    require('./src/services/account.service').ensureSchema().catch((e) => console.error('[Accounts] setup failed:', e.message));
    // GeM reverse auctions saved with the bid-document address (gave a blank PDF) → their own address
    require('./src/services/tenderDocuments.service').fixGemRaLinks().catch((e) => console.error('[Documents] GeM link repair failed:', e.message));
    // Shortlisted = starred by a person: clear the old automatic keyword marks once
    require('./src/services/tender.service').clearAutoShortlists().catch((e) => console.error('[Shortlist] clean-up failed:', e.message));
    (0, scheduler_1.startScheduler)();
    // Memory near its limit / restart after a crash → admin alert + pop-up
    require('./src/services/systemMonitor.service').start();
    // Render's free plan sleeps after 15 minutes without requests, which would
    // also stop the GeM sync. Ping our own public URL so the server stays awake.
    // (RENDER_EXTERNAL_URL is set by Render automatically; not set locally.)
    const selfUrl = process.env.RENDER_EXTERNAL_URL;
    if (selfUrl && process.env.KEEP_AWAKE !== 'false') {
        setInterval(() => {
            fetch(`${selfUrl}/healthz`).catch((err) => console.warn('[Keep-awake] ping failed:', err.message));
        }, 10 * 60 * 1000).unref();
        console.log(`[Keep-awake] pinging ${selfUrl}/healthz every 10 minutes`);
    }
});

// ─── Graceful Shutdown ──────────────────────────────────
const shutdown = async (signal) => {
    console.log(`\n${signal} received. Shutting down gracefully...`);
    await require('./src/services/systemMonitor.service').markCleanExit(); // a normal stop, not a crash
    server.close(async () => {
        console.log('HTTP server closed');
        await pool.end();
        console.log('Database connection pool closed');
        process.exit(0);
    });
    setTimeout(() => {
        console.error('Forced shutdown after timeout');
        process.exit(1);
    }, 10000);
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

exports.default = app;
