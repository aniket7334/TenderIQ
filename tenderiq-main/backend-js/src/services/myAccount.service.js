"use strict";
/**
 * The user's own account (Profile → Security and data), 15 Dec 2026:
 *  - changePassword(): current password + a new one (same rules as sign-up); other sign-ins are ended
 *  - exportMyData():   everything TenderIQ keeps about the user, as one JSON file
 *  - deleteMyAccount(): personal data removed and the account closed for good
 *
 * Demo accounts (the seed's *@tenderiq.com / *@tenderiq.local) cannot change their password or be deleted:
 * the local demo logins stay the same for testing. They are never on the live database.
 *
 * Deleting anonymises the user row instead of removing it: tender work belongs to the company (comments,
 * assessment sheets, keywords, templates stay, shown as "Deleted user"); the person's own data goes —
 * name, email, password, sign-ins, alerts, settings, reminders, reset codes, document records.
 */
const bcrypt = require('bcryptjs');
const { pool } = require('../db');
const { AppError } = require('../middleware/errorHandler');
const { passwordProblem } = require('../middleware/security');

const DEMO = /@tenderiq\.(com|local)$/i;
const isDemo = (email) => DEMO.test(String(email || ''));

async function userRow(userId) {
    const [[u]] = await pool.query('SELECT id, email, full_name, role, password_hash, is_active FROM users WHERE id = ?', [userId]);
    if (!u || !u.is_active) throw new AppError('Account not found', 404);
    return u;
}

/** The current password must be right; a wrong one counts toward the account lock (loginGuard). */
async function checkCurrentPassword(u, password) {
    const guard = require('./loginGuard.service');
    await guard.assertNotLocked(u.email);
    const ok = u.password_hash && password && await bcrypt.compare(String(password), u.password_hash);
    if (!ok) {
        await guard.recordFailure(u.email);
        throw new AppError('Your current password is not right.', 400);
    }
}

async function changePassword(user, { currentPassword, newPassword }, ip) {
    const u = await userRow(user.id);
    if (isDemo(u.email)) throw new AppError('This is a demo account: its password stays the same for testing.', 403);
    await checkCurrentPassword(u, currentPassword);
    const weak = passwordProblem(String(newPassword || ''));
    if (weak) throw new AppError(weak, 422);
    if (await bcrypt.compare(String(newPassword), u.password_hash)) throw new AppError('The new password must be different from the current one.', 422);
    const hash = await bcrypt.hash(String(newPassword), 12);
    await pool.query('UPDATE users SET password_hash = ?, updated_at = NOW() WHERE id = ?', [hash, u.id]);
    // Signed out everywhere else; this browser stays signed in
    await pool.query('UPDATE user_sessions SET revoked_at = NOW() WHERE user_id = ? AND id <> ? AND revoked_at IS NULL', [u.id, user.sessionId || '']).catch(() => {});
    await require('./loginGuard.service').clear(u.email);
    require('./audit.service').logAction(u.id, 'auth', u.id, 'password_changed', { by: 'self' }, ip).catch(() => {});
    // Same "password changed" email as after a reset (only when email is set up)
    try { await require('../notifications/passwordResetEmail').sendPasswordChanged({ to: u.email, ip }); } catch { /* the change itself worked */ }
    return { ok: true };
}

/** Rows of a table for this user; a table that does not exist on this database is skipped. */
async function rows(sql, params) {
    try { const [r] = await pool.query(sql, params); return r; } catch { return []; }
}

async function exportMyData(user, ip) {
    const [[u]] = await pool.query(
        'SELECT user_code, email, full_name, role, signup_status, is_email_verified, created_at, last_login_at FROM users WHERE id = ?', [user.id]);
    if (!u) throw new AppError('Account not found', 404);
    const id = user.id;
    const data = {
        about: 'Everything TenderIQ keeps about you, made on request (Profile → Download my data). Tender records themselves are public procurement information and are not included.',
        made_at: new Date().toISOString(),
        account: u,
        settings: (await rows('SELECT * FROM user_preferences WHERE user_id = ?', [id])).map(({ id: _i, user_id: _u, ...r }) => r),
        sign_ins: await rows('SELECT created_at, last_used_at, expires_at, revoked_at, ip, user_agent FROM user_sessions WHERE user_id = ? ORDER BY created_at DESC', [id]),
        alerts: await rows('SELECT alert_type, message, tender_id, is_read, created_at FROM alerts WHERE user_id = ? ORDER BY created_at DESC', [id]),
        deadline_reminders: await rows(
            `SELECT r.*, t.title AS tender_title, t.reference_no FROM tender_reminders r LEFT JOIN tenders t ON t.id = r.tender_id WHERE r.user_id = ?`, [id]),
        comments: await rows(
            `SELECT c.*, t.title AS tender_title, t.reference_no FROM tender_comments c LEFT JOIN tenders t ON t.id = c.tender_id WHERE c.user_id = ? ORDER BY c.created_at DESC`, [id]),
        documents_made_or_shared: await rows(
            'SELECT tender_id, sheet_no, format, action, file_name, shared_with, created_at FROM generated_documents WHERE user_id = ? ORDER BY created_at DESC', [id]),
        assessment_sheets_prepared: await rows(
            'SELECT tender_id, sheet_no, status, created_at, updated_at FROM tender_assessments WHERE created_by = ? OR updated_by = ?', [id, id]),
        keywords_added: await rows('SELECT keyword, created_at FROM keywords WHERE created_by = ?', [id]),
        activity_log: await rows('SELECT action, entity_type, entity_id, changes, ip_address, created_at FROM audit_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT 5000', [id]),
    };
    // user_preferences may hold internal ids only; nothing secret (no password hash, no tokens) is ever included
    require('./audit.service').logAction(id, 'auth', id, 'data_downloaded', null, ip).catch(() => {});
    return data;
}

async function deleteMyAccount(user, { password, confirm }, ip) {
    const u = await userRow(user.id);
    if (isDemo(u.email)) throw new AppError('This is a demo account: it stays for testing and cannot be deleted.', 403);
    if (String(confirm || '').trim().toUpperCase() !== 'DELETE') throw new AppError('Type DELETE to confirm.', 422);
    await checkCurrentPassword(u, password);
    if (u.role === 'admin') {
        const [[{ n }]] = await pool.query("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND is_active = 1 AND id <> ?", [u.id]);
        if (!Number(n)) throw new AppError('You are the only admin. Make someone else an admin first, so TenderIQ is not left without one.', 409);
    }
    const id = u.id;
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        for (const sql of [
            'DELETE FROM user_sessions WHERE user_id = ?',
            'DELETE FROM alerts WHERE user_id = ?',
            'DELETE FROM user_preferences WHERE user_id = ?',
            'DELETE FROM tender_reminders WHERE user_id = ?',
            'DELETE FROM password_resets WHERE user_id = ?',
            'DELETE FROM generated_documents WHERE user_id = ?',
        ]) { try { await conn.query(sql, [id]); } catch (e) { if (!/doesn't exist|ER_NO_SUCH_TABLE/i.test(e.message)) throw e; } }
        // The activity log keeps what happened, without the person's network address
        await conn.query('UPDATE audit_logs SET ip_address = NULL WHERE user_id = ?', [id]);
        await conn.query(
            `UPDATE users SET email = ?, full_name = 'Deleted user', password_hash = NULL, avatar_url = NULL, is_active = 0,
                    is_email_verified = 0, oauth_provider = NULL, oauth_provider_id = NULL, signup_status = 'deleted', updated_at = NOW()
              WHERE id = ?`, [`deleted-${id}@deleted.invalid`, id]);
        await conn.commit();
    } catch (e) {
        await conn.rollback().catch(() => {});
        throw e;
    } finally { conn.release(); }
    await require('./loginGuard.service').clear(u.email).catch(() => {});
    require('./audit.service').logAction(id, 'auth', id, 'account_deleted', { by: 'self' }, null).catch(() => {});
    return { ok: true };
}

module.exports = { changePassword, exportMyData, deleteMyAccount, isDemo };
