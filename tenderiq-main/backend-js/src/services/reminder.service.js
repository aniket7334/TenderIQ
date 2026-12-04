"use strict";
/**
 * Personal deadline alerts ("Deadline alert" button on a tender page).
 *
 * A user sets an alert on a tender and picks when it starts: 7 days (default), 3 days or
 * 1 day before the bid deadline. From then until the deadline:
 *  - a pop-up appears on screen every day (dueReminders; "Remind me tomorrow" hides it for the
 *    rest of the day, "Turn off" removes the alert);
 *  - the Alerts page gets an entry when the window starts and again on the last day
 *    (checkReminders, hourly; type 'deadline_reminder', shown under Closing soon).
 * If the deadline is extended, the window simply moves with it (it is always read from the tender).
 */
const { pool } = require('../db');
const { v4: uuidv4 } = require('uuid');

const DAY = 24 * 3600 * 1000;
const CHOICES = [7, 3, 1];

let ready = null;
function ensureTable() {
    if (!ready) {
        ready = pool.query(`CREATE TABLE IF NOT EXISTS tender_reminders (
            id VARCHAR(36) NOT NULL PRIMARY KEY,
            user_id VARCHAR(36) NOT NULL,
            tender_id VARCHAR(36) NOT NULL,
            days_before INT NOT NULL DEFAULT 7,
            popup_hidden_on DATE NULL,
            notified_stage VARCHAR(20) NULL,
            notified_deadline DATETIME NULL,
            created_at DATETIME NOT NULL,
            UNIQUE KEY uq_reminder_user_tender (user_id, tender_id),
            KEY ix_reminder_tender (tender_id)
        )`).catch((e) => { ready = null; throw e; });
    }
    return ready;
}

// Today's date in India, for "hidden until tomorrow"
const todayIST = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

function shape(r) {
    const deadline = r.submission_end_date ? new Date(r.submission_end_date) : null;
    const msLeft = deadline ? deadline.getTime() - Date.now() : null;
    const startsAt = deadline ? new Date(deadline.getTime() - r.days_before * DAY) : null;
    return {
        id: r.id,
        tender_id: r.tender_id,
        days_before: r.days_before,
        created_at: r.created_at,
        title: r.title,
        reference_no: r.reference_no,
        organization: r.client_name,
        source_name: r.source_name || null,
        deadline: r.submission_end_date,
        deadline_extended_from: r.deadline_extended_from || null,
        starts_at: startsAt,
        closed: msLeft !== null && msLeft <= 0,
        active: msLeft !== null && msLeft > 0 && msLeft <= r.days_before * DAY,
        hours_left: msLeft !== null ? Math.max(0, Math.floor(msLeft / 3600000)) : null,
        days_left: msLeft !== null ? Math.max(0, Math.ceil(msLeft / DAY)) : null,
    };
}

const SELECT = `SELECT r.*, t.title, t.reference_no, t.client_name, t.submission_end_date, t.deadline_extended_from, s.name AS source_name
                  FROM tender_reminders r
                  JOIN tenders t ON t.id = r.tender_id
                  LEFT JOIN tender_sources s ON s.id = t.source_id`;

async function getReminder(userId, tenderId) {
    await ensureTable();
    const [rows] = await pool.query(`${SELECT} WHERE r.user_id = ? AND r.tender_id = ?`, [userId, tenderId]);
    return rows[0] ? shape(rows[0]) : null;
}

async function setReminder(userId, tenderId, daysBefore) {
    await ensureTable();
    const days = CHOICES.includes(Number(daysBefore)) ? Number(daysBefore) : 7;
    const [[t]] = await pool.query('SELECT id FROM tenders WHERE id = ?', [tenderId]);
    if (!t) {
        const { AppError } = require('../middleware/errorHandler');
        throw new AppError('Tender not found', 404);
    }
    await pool.query(
        `INSERT INTO tender_reminders (id, user_id, tender_id, days_before, created_at) VALUES (?, ?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE days_before = VALUES(days_before), popup_hidden_on = NULL, notified_stage = NULL`,
        [uuidv4(), userId, tenderId, days]);
    // Already inside the window? Put it on the Alerts page now, not at the next hourly check
    await checkReminders({ userId, tenderId }).catch(() => {});
    return getReminder(userId, tenderId);
}

async function removeReminder(userId, tenderId) {
    await ensureTable();
    await pool.query('DELETE FROM tender_reminders WHERE user_id = ? AND tender_id = ?', [userId, tenderId]);
    return { removed: true };
}

/** All of a user's deadline alerts (Alerts page list): open ones first, soonest first. */
async function listReminders(userId) {
    await ensureTable();
    const [rows] = await pool.query(`${SELECT} WHERE r.user_id = ? ORDER BY (t.submission_end_date < NOW()), t.submission_end_date`, [userId]);
    return rows.map(shape);
}

/** Pop-up: alerts inside their window, deadline not passed, not hidden today. */
async function dueReminders(userId) {
    await ensureTable();
    const [rows] = await pool.query(
        `${SELECT}
          WHERE r.user_id = ? AND t.submission_end_date > NOW()
            AND t.submission_end_date <= NOW() + INTERVAL r.days_before DAY
            AND (r.popup_hidden_on IS NULL OR r.popup_hidden_on < ?)
          ORDER BY t.submission_end_date`, [userId, todayIST()]);
    return rows.map(shape);
}

/** "Remind me tomorrow": hide the pop-up for the rest of today (all, or one tender). */
async function hideForToday(userId, tenderId) {
    await ensureTable();
    await pool.query(
        `UPDATE tender_reminders SET popup_hidden_on = ? WHERE user_id = ? ${tenderId ? 'AND tender_id = ?' : ''}`,
        tenderId ? [todayIST(), userId, tenderId] : [todayIST(), userId]);
    return { hidden: true };
}

const fmt = (d) => new Date(d).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });

/**
 * Alerts page entries: one when the window starts ("closes in 7 days"), one on the last day.
 * A new deadline (extension) starts again. Runs hourly and right after an alert is set.
 */
async function checkReminders({ userId = null, tenderId = null } = {}) {
    await ensureTable();
    const where = ['t.submission_end_date > NOW()', 't.submission_end_date <= NOW() + INTERVAL r.days_before DAY'];
    const params = [];
    if (userId) { where.push('r.user_id = ?'); params.push(userId); }
    if (tenderId) { where.push('r.tender_id = ?'); params.push(tenderId); }
    const [rows] = await pool.query(`${SELECT} WHERE ${where.join(' AND ')}`, params);
    let made = 0;
    for (const r of rows) {
        const s = shape(r);
        const deadlineChanged = !r.notified_deadline || new Date(r.notified_deadline).getTime() !== new Date(r.submission_end_date).getTime();
        const stage = s.hours_left <= 24 ? 'last_day' : 'window';
        if (!deadlineChanged && (r.notified_stage === stage || r.notified_stage === 'last_day')) continue;
        const title = String(r.title || r.reference_no || 'Tender');
        const short = title.length > 110 ? title.slice(0, 107) + '…' : title;
        const when = stage === 'last_day'
            ? (s.hours_left <= 1 ? 'closes within the hour' : `closes in ${s.hours_left} hours`)
            : (() => {
                const d = Math.floor(s.hours_left / 24), h = s.hours_left % 24;
                return `closes in ${d} day${d === 1 ? '' : 's'}${h ? ` ${h} h` : ''}`;
            })();
        const msg = `Your deadline alert: ${short}${r.reference_no ? ` (${r.reference_no})` : ''} ${when} — bid deadline ${fmt(r.submission_end_date)}`;
        await pool.query(
            'INSERT INTO alerts (id, user_id, alert_type, message, tender_id, created_at) VALUES (?, ?, ?, ?, ?, NOW())',
            [uuidv4(), r.user_id, 'deadline_reminder', msg.slice(0, 1000), r.tender_id]);
        await pool.query('UPDATE tender_reminders SET notified_stage = ?, notified_deadline = ? WHERE id = ?',
            [stage, r.submission_end_date, r.id]);
        made++;
    }
    return { checked: rows.length, alerts: made };
}

module.exports = { ensureTable, getReminder, setReminder, removeReminder, listReminders, dueReminders, hideForToday, checkReminders, CHOICES };
