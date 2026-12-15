"use strict";
/**
 * Documents tab (14 Dec 2026): every Word file and PDF made from a Tender Assessment Sheet, and sharing them.
 *
 *  - record(): a Word download (GET …/assessment/docx) or a PDF (the print view, POST …/assessment/pdf-made)
 *  - list():   the Documents page — newest first, with the tender, sheet, format, who and when
 *  - shareByEmail(): the sheet's Word file, made fresh, sent as an attachment in a TenderIQ email
 *    (SMTP settings; without them it is saved to backend-js/uploads/dev-outbox). Also recorded ("shared").
 * WhatsApp / copy link / the device's share menu are on the page itself (no server needed).
 */
const { v4: uuidv4 } = require('uuid');
const { pool } = require('../db');
const { config } = require('../config');
const { AppError } = require('../middleware/errorHandler');

let ready = null;
function ensureTable() {
    if (!ready) {
        ready = pool.query(`CREATE TABLE IF NOT EXISTS generated_documents (
            id VARCHAR(36) NOT NULL PRIMARY KEY,
            tender_id VARCHAR(36) NOT NULL,
            sheet_no VARCHAR(40) NULL,
            format VARCHAR(10) NOT NULL,
            action VARCHAR(12) NOT NULL DEFAULT 'download',
            file_name VARCHAR(255) NULL,
            shared_with VARCHAR(500) NULL,
            user_id VARCHAR(36) NULL,
            created_at DATETIME NOT NULL,
            INDEX idx_gd_created (created_at),
            INDEX idx_gd_tender (tender_id)
        )`).catch((e) => { ready = null; throw e; });
    }
    return ready;
}

async function sheetNo(tenderId) {
    const [[a]] = await pool.query('SELECT sheet_no FROM tender_assessments WHERE tender_id = ?', [tenderId]).catch(() => [[null]]);
    return a ? a.sheet_no : null;
}

/** A Word file or PDF was made (never fails the download itself). */
async function record(tenderId, user, { format, fileName, action = 'download', sharedWith = null }) {
    try {
        await ensureTable();
        await pool.query(
            `INSERT INTO generated_documents (id, tender_id, sheet_no, format, action, file_name, shared_with, user_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
            [uuidv4(), tenderId, await sheetNo(tenderId), format === 'pdf' ? 'pdf' : 'word', action,
                fileName ? String(fileName).slice(0, 255) : null, sharedWith ? String(sharedWith).slice(0, 500) : null, user ? user.id : null]);
    } catch (e) { console.error('[Documents] could not record:', e.message); }
}

/**
 * The Documents page: newest first; search in the tender title, reference, sheet or file name.
 * Who a sheet was emailed to is personal data: the email addresses are shown only to the person who shared it and to
 * managers and admins; everyone else sees how many people it went to (security review, 15 Dec 2026).
 */
async function list({ search = '', format = '', limit = 200, viewer = null } = {}) {
    await ensureTable();
    const where = [];
    const params = [];
    if (search) {
        where.push('(t.title LIKE ? OR t.reference_no LIKE ? OR g.sheet_no LIKE ? OR g.file_name LIKE ?)');
        const like = `%${String(search).slice(0, 100)}%`;
        params.push(like, like, like, like);
    }
    if (format === 'word' || format === 'pdf') { where.push('g.format = ?'); params.push(format); }
    const [rows] = await pool.query(
        `SELECT g.id, g.tender_id, g.sheet_no, g.format, g.action, g.file_name, g.shared_with, g.created_at, g.user_id,
                u.full_name AS user_name, t.title AS tender_title, t.reference_no, t.client_name,
                a.status AS sheet_status
           FROM generated_documents g
           LEFT JOIN users u ON u.id = g.user_id
           LEFT JOIN tenders t ON t.id = g.tender_id
           LEFT JOIN tender_assessments a ON a.tender_id = g.tender_id
          ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
          ORDER BY g.created_at DESC LIMIT ?`, [...params, Math.min(Number(limit) || 200, 500)]);
    const seesAll = viewer && ['manager', 'admin'].includes(viewer.role);
    return rows.map(({ user_id: by, ...r }) => {
        const emails = String(r.shared_with || '').split(',').map((x) => x.trim()).filter((x) => x.includes('@'));
        const mine = viewer && by === viewer.id;
        // "this device's share menu" and similar notes are not addresses: shown to everyone
        if (!emails.length || seesAll || mine) return { ...r, shared_count: emails.length, recipients_hidden: false };
        return { ...r, shared_with: null, shared_count: emails.length, recipients_hidden: true };
    });
}

const DAILY_RECIPIENTS = 20; // per person, last 24 hours (security review, 14 Dec 2026: stops spam through the company mailbox)
const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[a-z]{2,}$/i;

/** Email the sheet's Word file to 1–5 people. */
async function shareByEmail(tenderId, user, { to, message }) {
    const list = [...new Set(String(Array.isArray(to) ? to.join(',') : to || '').split(/[,;\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean))];
    if (!list.length) throw new AppError('Enter at least one email address.', 422);
    if (list.length > 5) throw new AppError('Share with at most 5 people at a time.', 422);
    const bad = list.filter((x) => !EMAIL.test(x));
    if (bad.length) throw new AppError(`Not a valid email address: ${bad.join(', ')}`, 422);
    const note = String(message || '').trim().slice(0, 1000);
    await ensureTable();
    const [sent] = await pool.query(
        "SELECT shared_with FROM generated_documents WHERE user_id = ? AND action = 'share' AND shared_with LIKE '%@%' AND created_at > NOW() - INTERVAL 1 DAY",
        [user.id]);
    const used = sent.reduce((n, r) => n + String(r.shared_with).split(',').filter((x) => x.includes('@')).length, 0);
    if (used + list.length > DAILY_RECIPIENTS) {
        const left = Math.max(0, DAILY_RECIPIENTS - used);
        throw new AppError(left ? `You can email ${left} more ${left === 1 ? 'person' : 'people'} today (at most ${DAILY_RECIPIENTS} a day).` : `You have shared with ${DAILY_RECIPIENTS} people today — the daily limit. Try again tomorrow, or use WhatsApp / Copy link.`, 429);
    }

    const A = require('./assessment.service');
    const { buffer, fileName } = await A.assessmentDocx(tenderId);
    const sheet = await A.getAssessment(tenderId);
    const mail = require('../notifications/passwordResetEmail');
    const { esc, NAVY } = mail;
    const title = String(sheet.values.name_of_work || sheet.source.title || 'Tender').replace(/\s+/g, ' ').trim();
    const appUrl = String(config.app.url || '').replace(/\/+$/, '');
    const link = appUrl ? `${appUrl}/tenders/${tenderId}/assessment` : null;
    const from = user.fullName || user.email;
    const body = `
      <h1 style="margin:0 0 12px 0;font-size:21px;color:${NAVY};">Tender Assessment Sheet</h1>
      <p style="margin:0 0 14px 0;font-size:15px;line-height:1.6;"><strong>${esc(from)}</strong> shared a Tender Assessment Sheet with you. The Word file is attached.</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px 0;border:1px solid #DCE4EF;border-radius:10px;">
        <tr><td style="padding:14px 16px;">
          <div style="font-size:15px;font-weight:700;color:${NAVY};line-height:1.4;">${esc(title)}</div>
          <div style="font-size:13px;color:#4B5563;margin-top:4px;">${esc([sheet.sheet_no, sheet.source.reference_no, sheet.status === 'final' ? 'Final' : 'Draft'].filter(Boolean).join(' · '))}</div>
        </td></tr></table>
      ${note ? `<p style="margin:0 0 16px 0;padding:12px 14px;background:#F5F8FC;border-left:4px solid #0A74C9;border-radius:6px;font-size:14px;line-height:1.6;white-space:pre-line;">${esc(note)}</p>` : ''}
      ${link ? `<p style="margin:0 0 8px 0;"><a href="${esc(link)}" style="display:inline-block;background:#0A74C9;color:#FFFFFF;text-decoration:none;font-weight:600;font-size:14px;padding:11px 22px;border-radius:8px;">Open in TenderIQ</a></p>
      <p style="margin:0 0 6px 0;font-size:12px;color:#8A94A3;">Opening it in TenderIQ needs a TenderIQ account.</p>` : ''}`;
    const subject = `${from} shared: ${title.length > 80 ? `${title.slice(0, 80).replace(/\s+\S*$/, '')} …` : title}`;
    const text = `${from} shared a Tender Assessment Sheet with you (Word file attached).\n\n${title}\n${[sheet.sheet_no, sheet.source.reference_no].filter(Boolean).join(' · ')}\n${note ? `\n${note}\n` : ''}${link ? `\nOpen in TenderIQ: ${link}\n` : ''}`;
    const results = [];
    for (const addr of list) {
        results.push(await mail.deliver(addr, {
            subject, text, html: mail.frame({ preheader: `${from} shared a Tender Assessment Sheet`, title: 'Tender Assessment Sheet', body, footerNote: `Sent from TenderIQ by ${from}. Replies go to ${user.email}.` }),
            attachments: [{ filename: fileName, content: buffer, contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }],
            replyTo: user.email,
        }));
    }
    const failed = results.filter((r) => r.via === 'failed');
    if (failed.length === results.length) throw new AppError(`The email could not be sent: ${failed[0].error}`, 502);
    await record(tenderId, user, { format: 'word', fileName, action: 'share', sharedWith: list.join(', ') });
    require('./audit.service').logAction(user.id, 'tender', tenderId, 'assessment_shared', { to: list, sheet_no: sheet.sheet_no }, null).catch(() => {});
    return { sent: results.length - failed.length, failed: failed.length, to: list, via: results[0].via };
}

/**
 * The print view was opened to save a PDF (security review, 15 Dec 2026): only for a tender that exists, at most one
 * record per person per sheet per minute (reloading the print view, or a script, adds no more rows), and the file name
 * is cleaned to plain characters. Returns { recorded: true | false, reason }.
 */
// Requests arriving at the same moment for the same person and sheet: only the first is handled (the check and the
// save are two steps, so without this several could pass the check together). One server process — enough here.
const pdfInFlight = new Set();
async function recordPdf(tenderId, user, fileName) {
    await ensureTable();
    const [[t]] = await pool.query('SELECT id FROM tenders WHERE id = ?', [String(tenderId || '').slice(0, 36)]);
    if (!t) throw new AppError('Tender not found', 404);
    const key = `${user.id}|${t.id}`;
    if (pdfInFlight.has(key)) return { recorded: false, reason: 'already being recorded' };
    pdfInFlight.add(key);
    try { return await recordPdfOnce(t, user, fileName); } finally { pdfInFlight.delete(key); }
}
async function recordPdfOnce(t, user, fileName) {
    const [[recent]] = await pool.query(
        "SELECT id FROM generated_documents WHERE tender_id = ? AND user_id = ? AND format = 'pdf' AND created_at > NOW() - INTERVAL 1 MINUTE LIMIT 1",
        [t.id, user.id]);
    if (recent) return { recorded: false, reason: 'already recorded in the last minute' };
    const clean = String(fileName || '').replace(/[^A-Za-z0-9 ._()&-]+/g, '_').replace(/_+/g, '_').trim().slice(0, 150);
    await record(t.id, user, { format: 'pdf', fileName: clean ? `${clean.replace(/\.pdf$/i, '')}.pdf` : null });
    return { recorded: true };
}

module.exports = { ensureTable, record, recordPdf, list, shareByEmail };
