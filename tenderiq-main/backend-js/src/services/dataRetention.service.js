"use strict";
/**
 * Nightly data clean-up (security review, 15 Dec 2026) — personal data is kept only as long as it is needed.
 * The same limits are stated in the Privacy Policy (frontend-react/src/pages/legal.jsx, section 6).
 *
 *   ended / expired sign-ins (user_sessions)           removed 30 days after they end
 *   password-reset codes (password_resets)             removed after 1 day (they stop working after 10 minutes)
 *   wrong-password records (login_failures)            removed after 1 day, unless the address is still locked
 *   activity log (audit_logs)                          network (IP) addresses cleared after 90 days;
 *                                                      sign-in failure entries (they can hold emails people typed) removed after 90 days
 *   read alerts (alerts)                               removed after 180 days (unread ones are kept)
 *   local outbox emails (uploads/dev-outbox)           removed after 7 days (local development only)
 *   scrape runs                                        30 days (scrapeTasks.cleanupOldRuns, unchanged)
 *
 * Deletes run in batches of 5,000 so the cloud database is never asked for one huge delete.
 */
const fs = require('fs');
const path = require('path');
const { pool } = require('../db');

const DAYS = { sessions: 30, resetCodes: 1, loginFailures: 1, auditIp: 90, signInEvents: 90, readAlerts: 180, outbox: 7 };
const BATCH = 5000;
const SIGN_IN_EVENTS = ['login_failed', 'login_locked_out', 'login_blocked'];

/** Repeats a "... LIMIT n" statement until it changes nothing; a table missing on this database counts 0. */
async function inBatches(sql, params) {
    let total = 0;
    for (let i = 0; i < 200; i++) {
        let r;
        try { [r] = await pool.query(`${sql} LIMIT ${BATCH}`, params); }
        catch (e) { if (/doesn't exist|ER_NO_SUCH_TABLE/i.test(e.message)) return total; throw e; }
        total += r.affectedRows || 0;
        if ((r.affectedRows || 0) < BATCH) break;
    }
    return total;
}

function cleanOutbox() {
    const dir = path.join(__dirname, '..', '..', 'uploads', 'dev-outbox');
    let n = 0;
    try {
        const limit = Date.now() - DAYS.outbox * 86400000;
        for (const f of fs.readdirSync(dir)) {
            const p = path.join(dir, f);
            const st = fs.statSync(p);
            if (st.isFile() && st.mtimeMs < limit) { fs.unlinkSync(p); n++; }
        }
    } catch { /* no outbox (live server) */ }
    return n;
}

let running = null;
async function run() {
    if (running) return running;
    running = (async () => {
        const done = {
            sign_ins: await inBatches(
                `DELETE FROM user_sessions WHERE (revoked_at IS NOT NULL AND revoked_at < NOW() - INTERVAL ${DAYS.sessions} DAY)
                    OR expires_at < NOW() - INTERVAL ${DAYS.sessions} DAY`),
            reset_codes: await inBatches(`DELETE FROM password_resets WHERE created_at < NOW() - INTERVAL ${DAYS.resetCodes} DAY`),
            wrong_password_records: await inBatches(
                `DELETE FROM login_failures WHERE first_at < NOW() - INTERVAL ${DAYS.loginFailures} DAY
                    AND (locked_until IS NULL OR locked_until < NOW())`),
            sign_in_failure_entries: await inBatches(
                `DELETE FROM audit_logs WHERE action IN (?) AND created_at < NOW() - INTERVAL ${DAYS.signInEvents} DAY`, [SIGN_IN_EVENTS]),
            activity_ip_addresses_cleared: await inBatches(
                `UPDATE audit_logs SET ip_address = NULL WHERE ip_address IS NOT NULL AND created_at < NOW() - INTERVAL ${DAYS.auditIp} DAY`),
            read_alerts: await inBatches(`DELETE FROM alerts WHERE is_read = 1 AND created_at < NOW() - INTERVAL ${DAYS.readAlerts} DAY`),
            outbox_files: cleanOutbox(),
        };
        const total = Object.values(done).reduce((a, b) => a + b, 0);
        console.log(`[Retention] nightly clean-up: ${total ? Object.entries(done).filter(([, v]) => v).map(([k, v]) => `${k.replace(/_/g, ' ')} ${v}`).join(', ') : 'nothing old enough'}`);
        if (total) require('./audit.service').logAction(null, 'system', null, 'data_cleanup', done, null).catch(() => {});
        return done;
    })().finally(() => { running = null; });
    return running;
}

module.exports = { run, DAYS };
