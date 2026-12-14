"use strict";
/**
 * Forgot password with a 6-digit code by email (14 Dec 2026).
 *
 *  1. POST /auth/forgot-password            { email }                 → a code is emailed (if the account exists)
 *  2. POST /auth/forgot-password/verify     { email, code }           → a one-time reset token (10 minutes)
 *  3. POST /auth/forgot-password/reset      { reset_token, password } → new password, every session ended
 *
 * Safety:
 *  - the answer to step 1 is always the same, so nobody can find out which emails have an account;
 *  - codes are random (crypto), kept only as a keyed hash, valid 10 minutes, one use, 5 tries;
 *    asking again replaces the old code; at most 1 code a minute and 5 an hour per account;
 *  - only active, approved accounts get a code (pending / rejected / deactivated sign-ups do not);
 *  - the new password follows the sign-up rule; all sessions are ended; everything is audited.
 */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const { pool } = require('../db');
const { config } = require('../config');
const { AppError } = require('../middleware/errorHandler');
const { passwordProblem } = require('../middleware/security');
const account = require('./account.service');
const audit = require('./audit.service');
const mail = require('../notifications/passwordResetEmail');

const CODE_MINUTES = 10;
const TOKEN_MINUTES = 10;
const MAX_TRIES = 5;
const MIN_GAP_SECONDS = 60;
const MAX_PER_HOUR = 5;
const GENERIC = 'If an account exists for this email, a 6-digit code has been sent to it. It is valid for 10 minutes.';

// keyed hash: a leaked table cannot be turned back into codes without the server's secret
const hash = (s) => crypto.createHmac('sha256', String(config.jwt.secret)).update(String(s)).digest('hex');
const sameHash = (a, b) => a && b && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const normEmail = (e) => String(e || '').trim().toLowerCase();

let ready = null;
function ensureTable() {
    if (!ready) {
        ready = pool.query(`CREATE TABLE IF NOT EXISTS password_resets (
            id VARCHAR(36) NOT NULL PRIMARY KEY,
            user_id VARCHAR(36) NOT NULL,
            code_hash CHAR(64) NOT NULL,
            expires_at DATETIME NOT NULL,
            attempts INT NOT NULL DEFAULT 0,
            verified_at DATETIME NULL,
            token_hash CHAR(64) NULL,
            token_expires_at DATETIME NULL,
            used_at DATETIME NULL,
            request_ip VARCHAR(64) NULL,
            created_at DATETIME NOT NULL,
            INDEX idx_pr_user (user_id, created_at),
            INDEX idx_pr_token (token_hash)
        )`).catch((e) => { ready = null; throw e; });
    }
    return ready;
}

/** Step 1 — email a code. Always answers the same message (never says whether the email exists). */
async function requestCode(email, ip) {
    await ensureTable();
    const addr = normEmail(email);
    const [[user]] = await pool.query(
        'SELECT id, email, full_name, is_active, signup_status FROM users WHERE LOWER(email) = ? LIMIT 1', [addr]);
    const eligible = user && user.is_active && !['pending', 'rejected'].includes(user.signup_status);
    if (!eligible) {
        audit.logAction(null, 'auth', user?.id || null, 'password_reset_requested_no_account',
            { email: addr.slice(0, 120), reason: user ? 'not active / not approved' : 'no account' }, ip).catch(() => {});
        return { message: GENERIC };
    }
    // at most one code a minute and five an hour for this account
    const [[recent]] = await pool.query(
        `SELECT SUM(created_at > NOW() - INTERVAL ? SECOND) AS last_min, SUM(created_at > NOW() - INTERVAL 1 HOUR) AS last_hour
           FROM password_resets WHERE user_id = ?`, [MIN_GAP_SECONDS, user.id]);
    if (Number(recent.last_min) > 0) throw new AppError('A code was just sent. Please wait a minute before asking for a new one.', 429);
    if (Number(recent.last_hour) >= MAX_PER_HOUR) throw new AppError('Too many codes asked for this account. Please try again in an hour.', 429);

    // a new code replaces any earlier one that was not used
    await pool.query('UPDATE password_resets SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL', [user.id]);
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    await pool.query(
        `INSERT INTO password_resets (id, user_id, code_hash, expires_at, request_ip, created_at)
         VALUES (?, ?, ?, NOW() + INTERVAL ? MINUTE, ?, NOW())`,
        [uuidv4(), user.id, hash(`${user.id}:${code}`), CODE_MINUTES, String(ip || '').slice(0, 64)]);
    const sent = await mail.sendResetCode({ to: user.email, name: user.full_name, code, minutes: CODE_MINUTES, ip });
    audit.logAction(user.id, 'auth', user.id, 'password_reset_code_sent', { via: sent.via }, ip).catch(() => {});
    return { message: GENERIC };
}

/** Step 2 — check the code; gives a one-time token for step 3. */
async function verifyCode(email, code, ip) {
    await ensureTable();
    const addr = normEmail(email);
    const clean = String(code || '').replace(/\D/g, '');
    const wrong = new AppError('The code is not correct or has expired. Please check it or ask for a new code.', 400);
    if (clean.length !== 6) throw wrong;
    const [[user]] = await pool.query('SELECT id FROM users WHERE LOWER(email) = ? LIMIT 1', [addr]);
    if (!user) throw wrong;
    const [[row]] = await pool.query(
        `SELECT id, code_hash, attempts, expires_at > NOW() AS fresh FROM password_resets
          WHERE user_id = ? AND used_at IS NULL AND verified_at IS NULL ORDER BY created_at DESC LIMIT 1`, [user.id]);
    if (!row || !row.fresh) throw wrong;
    if (row.attempts >= MAX_TRIES) {
        throw new AppError('Too many wrong codes. Please ask for a new code.', 429);
    }
    if (!sameHash(row.code_hash, hash(`${user.id}:${clean}`))) {
        await pool.query('UPDATE password_resets SET attempts = attempts + 1 WHERE id = ?', [row.id]);
        audit.logAction(user.id, 'auth', user.id, 'password_reset_wrong_code', { attempt: row.attempts + 1 }, ip).catch(() => {});
        if (row.attempts + 1 >= MAX_TRIES) throw new AppError('Too many wrong codes. Please ask for a new code.', 429);
        throw wrong;
    }
    const token = crypto.randomBytes(32).toString('hex');
    await pool.query(
        'UPDATE password_resets SET verified_at = NOW(), token_hash = ?, token_expires_at = NOW() + INTERVAL ? MINUTE WHERE id = ?',
        [hash(token), TOKEN_MINUTES, row.id]);
    return { reset_token: token, minutes: TOKEN_MINUTES };
}

/** Step 3 — set the new password with the token from step 2. */
async function resetPassword(resetToken, password, ip) {
    await ensureTable();
    const weak = passwordProblem(password);
    if (weak) throw new AppError(weak, 422);
    const [[row]] = await pool.query(
        `SELECT pr.id, pr.user_id, u.email FROM password_resets pr JOIN users u ON u.id = pr.user_id
          WHERE pr.token_hash = ? AND pr.used_at IS NULL AND pr.token_expires_at > NOW() LIMIT 1`, [hash(resetToken)]);
    if (!row) throw new AppError('This reset has expired. Please start again and ask for a new code.', 400);
    const passwordHash = await bcrypt.hash(String(password), 12);
    await pool.query('UPDATE users SET password_hash = ?, updated_at = NOW() WHERE id = ?', [passwordHash, row.user_id]);
    // a new password unlocks the account (loginGuard.service.js)
    {
        const [[u]] = await pool.query('SELECT email FROM users WHERE id = ?', [row.user_id]);
        if (u) await require('./loginGuard.service').clear(u.email).catch(() => {});
    }
    await pool.query('UPDATE password_resets SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL', [row.user_id]);
    await account.revokeAllSessions(row.user_id); // signed out everywhere
    audit.logAction(row.user_id, 'auth', row.user_id, 'password_reset_done', null, ip).catch(() => {});
    mail.sendPasswordChanged({ to: row.email, ip }).catch(() => {});
    return { message: 'Your password has been changed. Please sign in with your new password.' };
}

module.exports = { requestCode, verifyCode, resetPassword, ensureTable, CODE_MINUTES, GENERIC };
