"use strict";
/**
 * The forgot-password emails (14 Dec 2026): the 6-digit code, and "your password was changed".
 *
 * Sent with the SMTP settings in .env / Render (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM).
 * Without SMTP_USER / SMTP_PASSWORD (local development) nothing leaves the computer: the email is saved
 * as an .html file in backend-js/uploads/dev-outbox (git-ignored) and its address is logged, so the flow
 * can still be tried. Email clients get table layout and inline styles only (no external CSS / images).
 */
const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');
const { config } = require('../config');

const NAVY = '#1F3864';
const BLUE = '#0A74C9';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const configured = () => !!(config.smtp.host && config.smtp.user && config.smtp.password);
const appName = () => config.app.name || 'TenderIQ';
// the network shown in the email (not this computer's own address when testing locally)
const shownIp = (ip) => { const v = String(ip || '').replace(/^::ffff:/, ''); return /^(::1|127\.|$)/.test(v) ? '' : v; };

let transporter = null;
function transport() {
    if (!transporter) {
        transporter = nodemailer.createTransport({
            host: config.smtp.host,
            port: config.smtp.port,
            secure: Number(config.smtp.port) === 465,
            // (Google shows an app password as "abcd efgh ijkl mnop": the spaces are not part of it)
            auth: { user: config.smtp.user, pass: String(config.smtp.password).replace(/\s+/g, '') },
        });
    }
    return transporter;
}

/** The shared frame: header bar, white card, footer. */
function frame({ preheader, title, body, footerNote }) {
    const year = new Date().getFullYear();
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title></head>
<body style="margin:0;padding:0;background:#EEF2F7;font-family:'Segoe UI',Calibri,Arial,sans-serif;color:#1F2937;">
<span style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#EEF2F7;padding:32px 12px;">
<tr><td align="center">
  <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#FFFFFF;border-radius:14px;overflow:hidden;box-shadow:0 2px 10px rgba(15,35,70,0.08);">
    <tr><td style="background:${NAVY};background-image:linear-gradient(135deg,${NAVY},${BLUE});padding:22px 32px;">
      <table role="presentation" cellpadding="0" cellspacing="0"><tr>
        <td style="width:38px;height:38px;background:#FFFFFF;border-radius:9px;text-align:center;vertical-align:middle;font-weight:800;font-size:15px;color:${NAVY};">TQ</td>
        <td style="padding-left:12px;color:#FFFFFF;font-size:20px;font-weight:700;letter-spacing:0.2px;">${esc(appName())}
          <div style="font-size:11px;font-weight:600;letter-spacing:1.6px;color:#CFE0F5;text-transform:uppercase;margin-top:2px;">Tender intelligence for bid teams</div></td>
      </tr></table>
    </td></tr>
    <tr><td style="padding:32px 32px 8px 32px;">${body}</td></tr>
    <tr><td style="padding:18px 32px 28px 32px;border-top:1px solid #E5E9F0;font-size:12px;line-height:1.6;color:#6B7686;">
      ${footerNote ? esc(footerNote) : `This is an automatic message from ${esc(appName())}. Please do not reply to it.`}<br>
      &copy; ${year} ${esc(appName())} &middot; Intelligent tender management
    </td></tr>
  </table>
</td></tr></table>
</body></html>`;
}

function codeEmail({ name, code, minutes, ip }) {
    const first = String(name || '').trim().split(/\s+/)[0];
    const digits = String(code).split('').map((d) => `<td style="width:46px;height:56px;background:#F1F6FD;border:1px solid #C9DAF0;border-radius:10px;text-align:center;vertical-align:middle;font-family:Consolas,'Courier New',monospace;font-size:28px;font-weight:700;color:${NAVY};">${d}</td>`).join('<td style="width:8px;"></td>');
    const body = `
      <h1 style="margin:0 0 12px 0;font-size:22px;color:${NAVY};">Reset your password</h1>
      <p style="margin:0 0 16px 0;font-size:15px;line-height:1.6;">${first ? `Hello ${esc(first)},` : 'Hello,'}</p>
      <p style="margin:0 0 22px 0;font-size:15px;line-height:1.6;">We received a request to reset the password of your ${esc(appName())} account. Enter this code on the reset page:</p>
      <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 auto 14px auto;"><tr>${digits}</tr></table>
      <p style="margin:0 0 24px 0;text-align:center;font-size:13px;color:#6B7686;">Valid for <strong style="color:#1F2937;">${minutes} minutes</strong> &middot; can be used once</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 22px 0;"><tr>
        <td style="background:#FFF7E6;border-left:4px solid #D97706;border-radius:6px;padding:12px 14px;font-size:13px;line-height:1.6;color:#7C4A03;">
          <strong>Didn't ask for this?</strong> Ignore this email — your password stays the same. Never share this code with anyone;
          ${esc(appName())} staff will never ask you for it.
        </td></tr></table>
      <p style="margin:0 0 6px 0;font-size:12px;color:#8A94A3;">Requested ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })} IST${shownIp(ip) ? ` from network ${esc(shownIp(ip))}` : ''}.</p>`;
    const text = `${appName()} — reset your password\n\n${first ? `Hello ${first},` : 'Hello,'}\n\nYour password reset code is: ${code}\n\nIt is valid for ${minutes} minutes and can be used once.\nDidn't ask for this? Ignore this email — your password stays the same. Never share this code with anyone.\n`;
    return { subject: `${code} is your ${appName()} password reset code`, html: frame({ preheader: `Your code is ${code} — valid for ${minutes} minutes.`, title: 'Reset your password', body }), text };
}

function changedEmail({ ip }) {
    const appUrl = String(config.app.url || '').replace(/\/+$/, '');
    const body = `
      <h1 style="margin:0 0 12px 0;font-size:22px;color:${NAVY};">Your password was changed</h1>
      <p style="margin:0 0 16px 0;font-size:15px;line-height:1.6;">The password of your ${esc(appName())} account was just changed with a reset code${shownIp(ip) ? ` (network ${esc(shownIp(ip))})` : ''}. For your safety you were signed out on every device.</p>
      ${appUrl ? `<p style="margin:0 0 22px 0;"><a href="${esc(appUrl)}/login" style="display:inline-block;background:${BLUE};color:#FFFFFF;text-decoration:none;font-weight:600;font-size:14px;padding:11px 22px;border-radius:8px;">Sign in to ${esc(appName())}</a></p>` : ''}
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 22px 0;"><tr>
        <td style="background:#FDECEA;border-left:4px solid #B42318;border-radius:6px;padding:12px 14px;font-size:13px;line-height:1.6;color:#7A1A12;">
          <strong>Wasn't you?</strong> Reset your password again at once and tell your ${esc(appName())} admin.
        </td></tr></table>`;
    const text = `${appName()} — your password was changed\n\nThe password of your account was just changed with a reset code. You were signed out on every device.\nWasn't you? Reset your password again at once and tell your admin.\n`;
    return { subject: `Your ${appName()} password was changed`, html: frame({ preheader: 'Your password was just changed.', title: 'Password changed', body }), text };
}

/** Send, or (no SMTP settings) save to the local outbox. Never throws; says how it went. */
// (also used by the daily digest and shared sheets: dailyDigest.js, shareEmail.js — with attachments, a reply-to)
async function deliver(to, { subject, html, text, attachments, replyTo }) {
    // reserved test domains (.test / .local / .invalid / .example) can never receive mail: always the outbox
    const testAddress = /\.(test|local|invalid|example)$/i.test(String(to).trim());
    if (!configured() || testAddress) {
        const dir = path.join(__dirname, '..', '..', 'uploads', 'dev-outbox');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}_${String(to).replace(/[^\w.@-]/g, '_')}.html`);
        fs.writeFileSync(file, html);
        // (attachments next to it, so a shared Word file can be checked too)
        for (const a of attachments || []) if (a && a.filename && a.content) fs.writeFileSync(file.replace(/\.html$/, `__${String(a.filename).replace(/[^\w.-]+/g, '_')}`), a.content);
        console.log(`[Email] ${testAddress ? 'test address (never sent)' : 'SMTP is not set up (SMTP_USER / SMTP_PASSWORD)'} — "${subject}" for ${to} saved to ${file}`);
        return { via: 'dev-outbox', file };
    }
    try {
        const info = await transport().sendMail({ from: config.smtp.from || config.smtp.user, to, subject, html, text, ...(attachments && attachments.length ? { attachments } : {}), ...(replyTo ? { replyTo } : {}) });
        console.log(`[Email] "${subject.replace(/^\d{6}/, '******')}" sent to ${to} (${info.messageId})`);
        return { via: 'smtp', messageId: info.messageId };
    }
    catch (err) {
        console.error(`[Email] could not send to ${to}: ${err.message}`);
        return { via: 'failed', error: err.message };
    }
}

const sendResetCode = ({ to, name, code, minutes, ip }) => deliver(to, codeEmail({ name, code, minutes, ip }));
const sendPasswordChanged = ({ to, ip }) => deliver(to, changedEmail({ ip }));

module.exports = { sendResetCode, sendPasswordChanged, codeEmail, changedEmail, configured, deliver, frame, esc, NAVY, BLUE };
