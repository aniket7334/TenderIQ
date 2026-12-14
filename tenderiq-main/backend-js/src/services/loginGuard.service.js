"use strict";
/**
 * Account lock after wrong passwords (security review, 14 Dec 2026).
 *
 * 5 wrong passwords for one email address within 15 minutes → that address cannot sign in for 15 minutes.
 * Kept in the database (table login_failures), so a server restart does not reset it — unlike the per-network
 * limit in middleware/security.js, which stays as a second layer.
 * The same rule applies to addresses with no account, so the lock never tells a guesser which emails exist.
 * A correct sign-in or a password reset clears the address.
 */
const { pool } = require('../db');
const { AppError } = require('../middleware/errorHandler');

const MAX_FAILS = 5;
const WINDOW_MIN = 15;
const LOCK_MIN = 15;

let ready = null;
function ensureTable() {
    if (!ready) {
        ready = pool.query(`CREATE TABLE IF NOT EXISTS login_failures (
            email VARCHAR(255) NOT NULL PRIMARY KEY,
            fails INT NOT NULL DEFAULT 0,
            first_at DATETIME NOT NULL,
            locked_until DATETIME NULL
        )`).catch((e) => { ready = null; throw e; });
    }
    return ready;
}
const key = (email) => String(email || '').trim().toLowerCase().slice(0, 255);

/** Throws 429 while the address is locked. */
async function assertNotLocked(email) {
    await ensureTable();
    const [[r]] = await pool.query('SELECT locked_until FROM login_failures WHERE email = ? AND locked_until > NOW()', [key(email)]);
    if (r) {
        const mins = Math.max(1, Math.ceil((new Date(r.locked_until).getTime() - Date.now()) / 60000));
        throw new AppError(`Too many wrong passwords for this account. Try again in ${mins} minute${mins === 1 ? '' : 's'}, or reset your password.`, 429);
    }
}

/** A wrong password (or an unknown address): count it; the 5th within 15 minutes locks the address. */
async function recordFailure(email) {
    await ensureTable();
    const k = key(email);
    if (!k) return;
    // A count older than the window starts again
    await pool.query(
        `INSERT INTO login_failures (email, fails, first_at) VALUES (?, 1, NOW())
         ON DUPLICATE KEY UPDATE
           fails = IF(first_at < NOW() - INTERVAL ${WINDOW_MIN} MINUTE, 1, fails + 1),
           first_at = IF(first_at < NOW() - INTERVAL ${WINDOW_MIN} MINUTE, NOW(), first_at)`, [k]);
    const [[r]] = await pool.query('SELECT fails FROM login_failures WHERE email = ?', [k]);
    if (r && r.fails >= MAX_FAILS) {
        await pool.query(`UPDATE login_failures SET locked_until = NOW() + INTERVAL ${LOCK_MIN} MINUTE, fails = 0, first_at = NOW() WHERE email = ?`, [k]);
        console.warn(`[Security] sign-in locked for ${LOCK_MIN} min after ${MAX_FAILS} wrong passwords`);
    }
}

/** A correct sign-in or a password reset. */
async function clear(email) {
    await ensureTable();
    await pool.query('DELETE FROM login_failures WHERE email = ?', [key(email)]);
}

module.exports = { assertNotLocked, recordFailure, clear, MAX_FAILS, LOCK_MIN };
