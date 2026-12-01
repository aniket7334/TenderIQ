"use strict";
/**
 * Server memory and restart watch: tells the admins (in-app alert + pop-up) when
 *   - the server's memory gets close to its limit (Render's free plan: 512 MB) — "memory_high",
 *     at most once every 6 hours, and
 *   - the server restarted without a normal shutdown (a crash, most often from running out of
 *     memory — what happened on 1 Dec 2026) — "server_restarted", on the next start.
 *
 * The limit is MEMORY_LIMIT_MB, or 512 on Render (it sets RENDER=true). Locally, with no limit
 * set, nothing is watched. A small `system_heartbeat` row (one per server) keeps the last minute's
 * peak memory and whether the server shut down cleanly; Render's deploys and sleeps send SIGTERM,
 * which counts as clean, so those don't alert.
 */
const { pool } = require('../db');

const LIMIT_MB = Number(process.env.MEMORY_LIMIT_MB) || (process.env.RENDER ? 512 : 0);
const HIGH_SHARE = Number(process.env.MEMORY_ALERT_SHARE) || 0.85; // alert at 85 % of the limit
const SAMPLE_MS = 5000;
const BEAT_MS = 60 * 1000;
const REPEAT_MS = 6 * 60 * 60 * 1000;
const ID = 'api';

const mb = (n) => Math.round(n / 1048576);
let peak = 0;          // highest memory since the last heartbeat (MB)
let lastHighAlert = 0;
let started = false;

async function ensureTable() {
    await pool.query(`CREATE TABLE IF NOT EXISTS system_heartbeat (
        id VARCHAR(20) NOT NULL PRIMARY KEY,
        beat_at DATETIME NOT NULL,
        peak_mb INT NOT NULL DEFAULT 0,
        limit_mb INT NOT NULL DEFAULT 0,
        clean_exit TINYINT NOT NULL DEFAULT 0,
        started_at DATETIME NULL
    )`);
}

function alertAdmins(type, message) {
    return require('./sourceHealth.service').alertAdmins(type, message);
}

/** On start: did the previous server stop without shutting down? Then tell the admins. */
async function checkLastRun() {
    const [[prev]] = await pool.query('SELECT *, TIMESTAMPDIFF(SECOND, beat_at, NOW()) AS ago FROM system_heartbeat WHERE id = ?', [ID]);
    // (only where a limit is set: locally `node --watch` restarts without a clean exit on every save)
    if (LIMIT_MB && prev && !Number(prev.clean_exit) && Number(prev.ago) < 15 * 60) {
        const lim = Number(prev.limit_mb);
        const p = Number(prev.peak_mb);
        const memoryLikely = lim && p >= lim * 0.7;
        const msg = `Server restarted unexpectedly: the TenderIQ server stopped without shutting down `
            + `(last seen ${Math.round(Number(prev.ago) / 60)} min ago, using ${p} MB${lim ? ` of ${lim} MB` : ''}). `
            + (memoryLikely
                ? 'Most likely it ran out of memory. '
                : 'It may have crashed or run out of memory. ')
            + 'It is running again now; live tenders are reloading and the GeM sync catches up by itself. '
            + 'If this happens again, check Render → Logs and Metrics (memory) for the API service.';
        const n = await alertAdmins('server_restarted', msg);
        console.warn(`[Monitor] previous server stopped unexpectedly (peak ${p} MB) — ${n} admin(s) told`);
    }
    await pool.query(
        `INSERT INTO system_heartbeat (id, beat_at, peak_mb, limit_mb, clean_exit, started_at) VALUES (?, NOW(), ?, ?, 0, NOW())
         ON DUPLICATE KEY UPDATE beat_at = NOW(), peak_mb = VALUES(peak_mb), limit_mb = VALUES(limit_mb), clean_exit = 0, started_at = NOW()`,
        [ID, mb(process.memoryUsage().rss), LIMIT_MB]);
}

function sample() {
    const now = mb(process.memoryUsage().rss);
    if (now > peak) peak = now;
    if (LIMIT_MB && now >= LIMIT_MB * HIGH_SHARE && Date.now() - lastHighAlert > REPEAT_MS) {
        lastHighAlert = Date.now();
        const msg = `Server memory high: the TenderIQ server is using ${now} MB of its ${LIMIT_MB} MB limit (${Math.round(now / LIMIT_MB * 100)}%). `
            + 'If it reaches the limit the server crashes and restarts, and the site is down for a few minutes. '
            + 'Usually caused by many live portals loading at once; it settles when they finish. '
            + 'If this repeats, lower LIVE_LOAD_CONCURRENCY or move to a bigger Render plan.';
        alertAdmins('memory_high', msg)
            .then((n) => console.warn(`[Monitor] memory ${now}/${LIMIT_MB} MB — ${n} admin(s) told`))
            .catch((e) => console.error('[Monitor] memory alert failed:', e.message));
    }
}

async function beat() {
    const p = Math.max(peak, mb(process.memoryUsage().rss));
    peak = 0;
    await pool.query('UPDATE system_heartbeat SET beat_at = NOW(), peak_mb = ? WHERE id = ?', [p, ID]);
}

/** Start watching (once, from index.js after the server is listening). */
async function start() {
    if (started) return;
    started = true;
    try {
        await ensureTable();
        await checkLastRun();
    }
    catch (e) {
        console.error('[Monitor] could not start:', e.message);
        return;
    }
    setInterval(sample, SAMPLE_MS).unref();
    setInterval(() => beat().catch(() => {}), BEAT_MS).unref();
    console.log(`[Monitor] watching server memory${LIMIT_MB ? ` (alert at ${Math.round(LIMIT_MB * HIGH_SHARE)} of ${LIMIT_MB} MB)` : ' (no limit set: restarts only)'}`);
}

/** Normal shutdown (SIGTERM / SIGINT): not a crash. */
async function markCleanExit() {
    try { await pool.query('UPDATE system_heartbeat SET clean_exit = 1, beat_at = NOW() WHERE id = ?', [ID]); }
    catch { /* shutting down anyway */ }
}

function status() {
    return { limit_mb: LIMIT_MB || null, rss_mb: mb(process.memoryUsage().rss), alert_at_mb: LIMIT_MB ? Math.round(LIMIT_MB * HIGH_SHARE) : null };
}

module.exports = { start, markCleanExit, status };
