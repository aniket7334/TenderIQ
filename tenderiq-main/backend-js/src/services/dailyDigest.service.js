"use strict";
/**
 * Daily email summary (14 Dec 2026). Every morning at 8:30 IST each user who switched it on (Settings page →
 * "Daily email summary") gets ONE TenderIQ email with:
 *   1. Corrigenda and date changes — their "corrigendum", "deadline extended / brought forward" alerts
 *   2. New tenders for them        — their "new tender" alerts (keywords / sectors they chose)
 *   3. Closing within 3 days       — tenders they starred, set a reminder for, or that have an assessment sheet
 * from the last 24 hours. Nothing new → no email. Sent with the SMTP settings (passwordResetEmail.deliver);
 * without them the email is saved to backend-js/uploads/dev-outbox. "Send me a test now" sends it at once.
 */
const { v4: uuidv4 } = require('uuid');
const { pool } = require('../db');
const { config } = require('../config');
const mail = require('../notifications/passwordResetEmail');

const { esc, NAVY } = mail;
const MAX_PER_SECTION = 15;

let ready = null;
function ensureColumns() {
    if (!ready) {
        ready = (async () => {
            const [cols] = await pool.query(
                `SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_preferences'
                   AND COLUMN_NAME IN ('daily_digest', 'digest_last_sent_at')`);
            const have = new Set(cols.map((c) => c.COLUMN_NAME));
            if (!have.has('daily_digest')) await pool.query('ALTER TABLE user_preferences ADD COLUMN daily_digest TINYINT(1) NOT NULL DEFAULT 0');
            if (!have.has('digest_last_sent_at')) await pool.query('ALTER TABLE user_preferences ADD COLUMN digest_last_sent_at DATETIME NULL');
        })().catch((e) => { ready = null; throw e; });
    }
    return ready;
}

const appUrl = () => String(config.app.url || '').replace(/\/+$/, '');
const day = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }) : '');

/** What goes into one user's summary (the last 24 hours). */
async function collect(userId) {
    const [alerts] = await pool.query(
        `SELECT a.alert_type, a.message, a.tender_id, a.created_at, t.title, t.reference_no, t.submission_end_date
           FROM alerts a LEFT JOIN tenders t ON t.id = a.tender_id
          WHERE a.user_id = ? AND a.created_at > NOW() - INTERVAL 24 HOUR
            AND a.alert_type IN ('corrigendum', 'deadline_extended', 'deadline_earlier', 'new_tender', 'new_tenders_digest')
          ORDER BY a.created_at DESC`, [userId]);
    const changes = alerts.filter((a) => /corrigendum|deadline_/.test(a.alert_type)).slice(0, MAX_PER_SECTION);
    const fresh = alerts.filter((a) => /new_tender/.test(a.alert_type)).slice(0, MAX_PER_SECTION);
    // tenders this user follows that close within 3 days (starred, a reminder, or an assessment sheet)
    const [closing] = await pool.query(
        `SELECT t.id AS tender_id, t.title, t.reference_no, t.submission_end_date
           FROM tenders t
          WHERE t.submission_end_date > NOW() AND t.submission_end_date <= NOW() + INTERVAL 3 DAY
            AND (t.is_shortlisted = 1
                 OR EXISTS (SELECT 1 FROM tender_reminders r WHERE r.tender_id = t.id AND r.user_id = ?)
                 OR EXISTS (SELECT 1 FROM tender_assessments s WHERE s.tender_id = t.id))
          ORDER BY t.submission_end_date LIMIT ?`, [userId, MAX_PER_SECTION]).catch(() => [[]]);
    return { changes, fresh, closing };
}

function digestEmail({ name, changes, fresh, closing }) {
    const first = String(name || '').trim().split(/\s+/)[0];
    const link = (id) => (appUrl() && id ? `${appUrl()}/tenders/${id}` : null);
    const item = (title, line, id) => {
        const href = link(id);
        return `<tr><td style="padding:10px 0;border-bottom:1px solid #EEF1F5;">
          <div style="font-size:14px;font-weight:600;color:${NAVY};line-height:1.4;">${href ? `<a href="${esc(href)}" style="color:${NAVY};text-decoration:none;">${esc(title)}</a>` : esc(title)}</div>
          ${line ? `<div style="font-size:12.5px;color:#4B5563;line-height:1.5;margin-top:3px;">${esc(line)}</div>` : ''}</td></tr>`;
    };
    const section = (heading, colour, rows) => (rows.length ? `
      <h2 style="margin:22px 0 4px 0;font-size:15px;color:${colour};">${esc(heading)} <span style="color:#8A94A3;font-weight:400;">(${rows.length})</span></h2>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows.join('')}</table>` : '');
    const ref = (a) => (a.reference_no ? ` · ${a.reference_no}` : '');
    const changeRows = changes.map((a) => item(a.title || 'Tender', `${a.message}`.replace(/\s+—\s+.*$/, '') + ref(a), a.tender_id));
    const freshRows = fresh.map((a) => item(a.title || a.message, a.title ? `${a.submission_end_date ? `Closes ${day(a.submission_end_date)}` : ''}${ref(a)}` : '', a.tender_id));
    const closingRows = closing.map((t) => item(t.title || 'Tender', `Closes ${day(t.submission_end_date)}${ref(t)}`, t.tender_id));
    const total = changeRows.length + freshRows.length + closingRows.length;
    const body = `
      <h1 style="margin:0 0 10px 0;font-size:22px;color:${NAVY};">Your daily tender summary</h1>
      <p style="margin:0 0 6px 0;font-size:15px;line-height:1.6;">${first ? `Good morning ${esc(first)},` : 'Good morning,'}</p>
      <p style="margin:0 0 6px 0;font-size:14px;line-height:1.6;color:#374151;">${total ? 'Here is what changed for you in the last 24 hours.' : 'Nothing new for you in the last 24 hours.'}</p>
      ${section('Corrigenda and date changes', '#B45309', changeRows)}
      ${section('New tenders for you', NAVY, freshRows)}
      ${section('Closing within 3 days', '#B42318', closingRows)}
      ${appUrl() ? `<p style="margin:24px 0 8px 0;"><a href="${esc(appUrl())}/alerts" style="display:inline-block;background:#0A74C9;color:#FFFFFF;text-decoration:none;font-weight:600;font-size:14px;padding:11px 22px;border-radius:8px;">Open TenderIQ</a></p>` : ''}
      <p style="margin:14px 0 6px 0;font-size:12px;color:#8A94A3;">You get this because "Daily email summary" is on in TenderIQ → Settings. Turn it off there at any time.</p>`;
    const text = [`TenderIQ — your daily tender summary`, '',
        ...[['Corrigenda and date changes', changes.map((a) => `${a.title || 'Tender'} — ${a.message}`)],
            ['New tenders for you', fresh.map((a) => a.title || a.message)],
            ['Closing within 3 days', closing.map((t) => `${t.title} — closes ${day(t.submission_end_date)}`)]]
            .filter(([, l]) => l.length).map(([h, l]) => `${h}:\n${l.map((x) => `- ${x}`).join('\n')}\n`)].join('\n');
    const subject = total ? `TenderIQ daily summary — ${[changes.length && `${changes.length} change${changes.length === 1 ? '' : 's'}`, fresh.length && `${fresh.length} new`, closing.length && `${closing.length} closing soon`].filter(Boolean).join(', ')}`
        : 'TenderIQ daily summary — nothing new today';
    return { subject, html: mail.frame({ preheader: subject, title: 'Your daily tender summary', body }), text, total };
}

/** One user's summary. force: also when there is nothing new (the "Send me a test now" button). */
async function sendTo(userId, { force = false } = {}) {
    await ensureColumns();
    const [[u]] = await pool.query('SELECT id, email, full_name, is_active FROM users WHERE id = ?', [userId]);
    if (!u || !u.is_active || !u.email) return { sent: false, reason: 'no active user with an email' };
    const data = await collect(userId);
    const email = digestEmail({ name: u.full_name, ...data });
    if (!email.total && !force) return { sent: false, reason: 'nothing new' };
    const r = await mail.deliver(u.email, email);
    if (r.via !== 'failed') {
        await pool.query('UPDATE user_preferences SET digest_last_sent_at = NOW() WHERE user_id = ?', [userId]);
    }
    return { sent: r.via !== 'failed', via: r.via, items: email.total, to: u.email, error: r.error };
}

/** The 8:30 IST run: every user who switched it on, once a day. */
async function sendAll() {
    await ensureColumns();
    const [users] = await pool.query(
        `SELECT p.user_id FROM user_preferences p JOIN users u ON u.id = p.user_id
          WHERE p.daily_digest = 1 AND u.is_active = 1
            AND (p.digest_last_sent_at IS NULL OR p.digest_last_sent_at < NOW() - INTERVAL 20 HOUR)`);
    let sent = 0;
    for (const { user_id } of users) {
        const r = await sendTo(user_id).catch((e) => ({ sent: false, reason: e.message }));
        if (r.sent) sent++;
    }
    return { users: users.length, sent };
}

module.exports = { ensureColumns, collect, digestEmail, sendTo, sendAll };
