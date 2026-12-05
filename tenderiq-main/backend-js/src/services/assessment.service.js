"use strict";
/**
 * Tender Assessment Sheet (4 Dec 2026).
 *
 * One sheet per tender: tender details, value and commercial terms, key dates, scope of work,
 * qualification criteria and the bid team's decision. Opening a tender's assessment fills every
 * field it can from the tender (its row, the GeM bid document's doc_details, its documents and
 * source); the rest are left for the bid team. Saved values are kept per field, so an
 * auto-filled value the team corrected stays corrected. Downloads: Word (.docx, built here with
 * the `docx` package) and PDF (the page's print view, saved as PDF by the browser).
 */
const { v4: uuidv4 } = require('uuid');
const { pool } = require('../db');
const { AppError } = require('../middleware/errorHandler');

/* ------------------------------------------------------------------ */
/*  Fields (the sheet's layout; the page and the Word file both use it) */
/* ------------------------------------------------------------------ */

const SECTIONS = [
    { key: 'details', title: 'A. Tender details', fields: [
        ['ref_no', 'Tender reference no.'], ['name_of_work', 'Name of work', 'long'], ['authority', 'Authority', 'long'],
        ['contacts', 'Contacts', 'long'], ['location', 'Location'], ['portal', 'Bidding portal'], ['bid_type', 'Type of bid / tender'],
    ] },
    { key: 'commercial', title: 'B. Value and commercial terms', fields: [
        ['estimated_value', 'Estimated value'], ['contract_period', 'Period of contract'], ['annual_value', 'Annual value'],
        ['volume_norms', 'Volume norms', 'long'], ['emd', 'EMD'], ['tender_fee', 'Tender fee'],
        ['performance_guarantee', 'Performance guarantee'], ['offer_validity', 'Offer validity'], ['relaxations', 'MSE / Startup relaxation'],
    ] },
    { key: 'dates', title: 'C. Key dates', fields: [
        ['published', 'Published'], ['bid_deadline', 'Bid submission deadline'], ['bid_opening', 'Bid opening'], ['prebid', 'Pre-bid meeting'],
    ] },
    { key: 'scope', title: 'D. Scope of work', fields: [['scope', 'Scope of work', 'text']] },
    { key: 'qualification', title: 'E. Qualification criteria', fields: [['qualification', 'Qualification criteria', 'text']] },
    { key: 'decision', title: 'F. Assessment and decision', fields: [
        ['eligible', 'Eligible to bid? (Yes / No)'], ['risks', 'Risks / remarks', 'long'], ['recommendation', 'Recommendation (Bid / No bid)'],
        ['prepared_by', 'Prepared by'], ['reviewed_by', 'Reviewed by'],
    ] },
];
const FIELD_KEYS = new Set([...SECTIONS.flatMap((s) => s.fields.map((f) => f[0])), 'company', 'sheet_no', 'prepared_on']);

/* ------------------------------------------------------------------ */
/*  Auto-fill                                                          */
/* ------------------------------------------------------------------ */

const inr = (n) => (n == null || n === '' || !Number.isFinite(Number(n)) ? null : `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`);
const money = (n, cur) => (n == null || n === '' ? null : (!cur || cur === 'INR' ? inr(n) : `${cur} ${Number(n).toLocaleString('en-US')}`));
const fmtDate = (d, withTime) => {
    if (!d) return null;
    const x = new Date(d);
    if (Number.isNaN(x.getTime())) return null;
    const day = x.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
    const t = x.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true });
    return withTime && t !== '12:00 am' ? `${day}, ${t.toUpperCase()}` : day;
};
/** GeM's own "11-12-2026 18:00:00" (Indian time) → "11 Dec 2026, 6:00 PM" */
function gemDate(text) {
    const m = String(text || '').match(/^(\d{2})-(\d{2})-(\d{4})\s+(\d{1,2}):(\d{2})/);
    if (!m) return null;
    const d = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1], +m[4] - 5, +m[5] - 30));
    return fmtDate(d, true);
}
const titleCase0 = (s) => String(s || '').replace(/\w\S*/g, (w) => (w.length <= 3 && w === w.toUpperCase() ? w : w[0].toUpperCase() + w.slice(1).toLowerCase()));
/** GeM organisation names: "Bharat Sanchar Nigam Limited Portal(bsnl)" → "Bharat Sanchar Nigam Limited (BSNL)" */
const orgCase = (s) => titleCase0(s)
    .replace(/\s*Portal\s*(?=\()/gi, ' ')
    .replace(/\(([^)]+)\)/g, (m, x) => `(${x.toUpperCase()})`)
    .replace(/\b(Of|And)\b/g, (w) => w.toLowerCase())
    .replace(/\bBsnl\b/g, 'BSNL');

/** "4 Month(s)" / "2 Year(s)" / "90 Days" → months */
function contractMonths(text) {
    const m = String(text || '').match(/(\d+(?:\.\d+)?)\s*(year|month|week|day)/i);
    if (!m) return null;
    const n = parseFloat(m[1]);
    const unit = m[2].toLowerCase();
    return unit === 'year' ? n * 12 : unit === 'month' ? n : unit === 'week' ? n / 4.345 : n / 30.44;
}

async function loadTender(tenderId) {
    const [rows] = await pool.execute(
        `SELECT t.*, s.name AS source_name, s.adapter_type
           FROM tenders t LEFT JOIN tender_sources s ON s.id = t.source_id WHERE t.id = ?`,
        [tenderId]
    );
    if (!rows[0]) throw new AppError('Tender not found', 404);
    const t = rows[0];
    const d = typeof t.doc_details === 'string' ? JSON.parse(t.doc_details || '{}') : (t.doc_details || {});
    const [docs] = await pool.execute('SELECT file_name FROM tender_documents WHERE tender_id = ? ORDER BY is_primary DESC, created_at ASC', [tenderId]);
    return { t, d, docs: docs.map((x) => x.file_name).filter(Boolean) };
}

/** Every field the tender can fill; null where it has nothing. */
function autoValues({ t, d, docs }) {
    const isGem = t.adapter_type === 'gem';
    const isRA = /^GEM\/[^/]+\/R\//i.test(t.reference_no || '');
    const host = (() => { try { return new URL(t.source_url).hostname.replace(/^www\./, ''); } catch { return null; } })();
    const authority = isGem && (d.organisation || d.office)
        ? [orgCase([d.organisation, d.office].filter(Boolean).join(' — ')), orgCase([d.department, d.ministry].filter(Boolean).join(', '))].filter(Boolean).join('\n')
        : [t.client_name, t.issued_by && t.issued_by !== t.client_name ? t.issued_by : null].filter(Boolean).join('\n') || null;
    const estimated = d.estimated_value || t.estimated_project_cost;
    const months = contractMonths(d.contract_period);
    const annual = estimated && months ? Math.round(Number(estimated) * 12 / months) : null;
    const emd = d.emd_amount || t.emd_amount;

    const scopeLines = [t.scope_of_work || t.name_of_work || t.title];
    if (d.contract_period) scopeLines.push(`Contract period: ${d.contract_period.replace(/\(s\)/g, 's')}.`);
    const buyerFiles = docs.filter((n) => !/^GeM bid document|General Terms|^Original bid/i.test(n));
    if (buyerFiles.length) scopeLines.push(`Tender files: ${buyerFiles.join(' · ')}.`);
    if (t.deliverables) scopeLines.push(t.deliverables);
    if (t.technical_requirements) scopeLines.push(`Technical requirements: ${t.technical_requirements}`);

    const qual = [];
    if (d.min_turnover) qual.push(`Minimum average annual turnover: ${d.min_turnover}`);
    if (d.experience_years) qual.push(`Experience: ${d.experience_years}`);
    if (t.financial_criteria) qual.push(`Financial: ${t.financial_criteria}`);
    if (t.experience_criteria) qual.push(`Experience: ${t.experience_criteria}`);
    if (Array.isArray(d.required_documents) && d.required_documents.length) {
        qual.push('Documents the bidder must submit:', ...d.required_documents.map((x) => `• ${x}`));
    }

    return {
        ref_no: t.reference_no || null,
        name_of_work: t.name_of_work || t.title || null,
        authority,
        contacts: null,
        location: [t.location, t.state].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(', ') || null,
        portal: [t.source_name, host].filter(Boolean).join(' — ') || null,
        bid_type: isRA ? 'Reverse auction (qualified sellers only)' : (d.bid_type || null),
        estimated_value: money(estimated, t.estimated_cost_currency),
        contract_period: d.contract_period ? d.contract_period.replace(/\(s\)/g, 's') : null,
        annual_value: annual ? `${inr(annual)} per year (worked out from the estimated value and contract period)` : null,
        volume_norms: null,
        emd: emd ? [money(emd, t.emd_currency), d.emd_bank ? titleCase0(d.emd_bank) : null].filter(Boolean).join(' — ') : null,
        tender_fee: t.tender_fee ? money(t.tender_fee, t.tender_fee_currency) : (isGem ? 'Not applicable on GeM' : null),
        performance_guarantee: d.epbg_percent ? `${d.epbg_percent}%${d.epbg_months ? ` for ${d.epbg_months} months` : ''}` : null,
        offer_validity: d.offer_validity ? String(d.offer_validity).replace(/\((Days?)\)/i, 'days').trim() : null,
        relaxations: d.mse_relaxation || d.startup_relaxation ? `MSE: ${d.mse_relaxation || '-'} / Startup: ${d.startup_relaxation || '-'}` : null,
        published: fmtDate(t.issue_date),
        // GeM's bid document states the times itself (Indian time); prefer those
        bid_deadline: gemDate(d.bid_end) || fmtDate(t.submission_end_date, true),
        bid_opening: gemDate(d.bid_opening) || fmtDate(t.opening_date, true),
        prebid: fmtDate(t.clarification_date, true),
        scope: scopeLines.filter(Boolean).join('\n'),
        qualification: qual.length ? qual.join('\n') : null,
        eligible: null, risks: null, recommendation: null, prepared_by: null, reviewed_by: null,
    };
}

/* ------------------------------------------------------------------ */
/*  Storage                                                            */
/* ------------------------------------------------------------------ */

let ready = null;
function ensureTable() {
    if (!ready) {
        ready = pool.query(`CREATE TABLE IF NOT EXISTS tender_assessments (
            id VARCHAR(36) NOT NULL PRIMARY KEY,
            tender_id VARCHAR(36) NOT NULL,
            sheet_no VARCHAR(40) NOT NULL,
            data_json LONGTEXT NULL,
            status VARCHAR(20) NOT NULL DEFAULT 'draft',
            version INT NOT NULL DEFAULT 1,
            created_by VARCHAR(36) NULL,
            updated_by VARCHAR(36) NULL,
            created_at DATETIME NOT NULL,
            updated_at DATETIME NOT NULL,
            UNIQUE KEY uq_assessment_tender (tender_id)
        )`).catch((e) => { ready = null; throw e; });
    }
    return ready;
}

async function savedRow(tenderId) {
    await ensureTable();
    const [rows] = await pool.execute(
        `SELECT a.*, cu.full_name AS created_by_name, uu.full_name AS updated_by_name
           FROM tender_assessments a
           LEFT JOIN users cu ON cu.id = a.created_by LEFT JOIN users uu ON uu.id = a.updated_by
          WHERE a.tender_id = ?`,
        [tenderId]
    );
    return rows[0] || null;
}

/** The sheet for a tender: auto values, saved values, and the merged values to show. */
async function getAssessment(tenderId) {
    const src = await loadTender(tenderId);
    const auto = autoValues(src);
    // Scope of work word for word from the tender's own PDF, when it has been read (scopeExtract.service.js)
    const scopeSource = await require('./scopeExtract.service').cachedScope(tenderId).catch(() => null);
    if (scopeSource && scopeSource.status === 'found' && scopeSource.text) auto.scope = scopeText(scopeSource);
    const row = await savedRow(tenderId);
    const saved = row && row.data_json ? JSON.parse(row.data_json) : {};
    const year = new Date().getFullYear();
    const values = {
        company: saved.company ?? '',
        sheet_no: row ? row.sheet_no : null,
        prepared_on: saved.prepared_on ?? fmtDate(new Date()),
    };
    for (const s of SECTIONS) for (const [k] of s.fields) values[k] = k in saved ? saved[k] : (auto[k] ?? '');
    return {
        tender_id: tenderId,
        exists: !!row,
        sheet_no: row ? row.sheet_no : `TA-${year}-new`,
        status: row ? row.status : 'draft',
        version: row ? row.version : 0,
        updated_at: row ? row.updated_at : null,
        updated_by: row ? row.updated_by_name : null,
        created_by: row ? row.created_by_name : null,
        sections: SECTIONS.map((s) => ({ key: s.key, title: s.title, fields: s.fields.map(([key, label, kind]) => ({ key, label, kind: kind || 'short', auto: auto[key] ?? null })) })),
        values,
        source: { name: src.t.source_name, reference_no: src.t.reference_no, title: src.t.title },
        // Where section D came from: status found | scanned | not_found | no_pdf | unreachable (null = not read yet)
        scope_source: scopeSource ? { ...scopeSource, text: undefined } : null,
    };
}

async function saveAssessment(tenderId, body, user) {
    await loadTender(tenderId); // 404 if missing
    const clean = {};
    for (const [k, v] of Object.entries(body?.values || {})) {
        if (FIELD_KEYS.has(k) && k !== 'sheet_no') clean[k] = String(v ?? '').slice(0, 20000);
    }
    const status = ['draft', 'final'].includes(body?.status) ? body.status : undefined;
    const row = await savedRow(tenderId);
    const now = new Date();
    if (!row) {
        const [[c]] = await pool.query('SELECT COUNT(*) AS n FROM tender_assessments WHERE YEAR(created_at) = ?', [now.getFullYear()]);
        const sheetNo = `TA-${now.getFullYear()}-${String(Number(c.n) + 1).padStart(3, '0')}`;
        await pool.execute(
            `INSERT INTO tender_assessments (id, tender_id, sheet_no, data_json, status, version, created_by, updated_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
            [uuidv4(), tenderId, sheetNo, JSON.stringify(clean), status || 'draft', user?.id || null, user?.id || null, now, now]
        );
    } else {
        await pool.execute(
            'UPDATE tender_assessments SET data_json = ?, status = COALESCE(?, status), version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?',
            [JSON.stringify(clean), status || null, user?.id || null, now, row.id]
        );
    }
    return getAssessment(tenderId);
}

/** Every saved sheet, newest first — shown on the Tender Notes page. */
async function listAssessments({ search = '', status = '' } = {}) {
    await ensureTable();
    const where = [];
    const params = [];
    if (status === 'draft' || status === 'final') { where.push('a.status = ?'); params.push(status); }
    if (search) {
        where.push('(t.title LIKE ? OR t.reference_no LIKE ? OR a.sheet_no LIKE ? OR t.client_name LIKE ?)');
        const like = `%${String(search).slice(0, 100)}%`;
        params.push(like, like, like, like);
    }
    const [rows] = await pool.query(
        `SELECT a.id, a.tender_id, a.sheet_no, a.status, a.version, a.created_at, a.updated_at,
                t.title AS tender_title, t.reference_no, t.client_name, t.submission_end_date,
                cu.full_name AS created_by_name, uu.full_name AS updated_by_name
           FROM tender_assessments a
           JOIN tenders t ON t.id = a.tender_id
           LEFT JOIN users cu ON cu.id = a.created_by
           LEFT JOIN users uu ON uu.id = a.updated_by
          ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
          ORDER BY a.updated_at DESC
          LIMIT 200`,
        params
    );
    return rows;
}

/* ------------------------------------------------------------------ */
/*  Word (.docx) in the sample layout                                  */
/* ------------------------------------------------------------------ */

async function assessmentDocx(tenderId) {
    const {
        Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, AlignmentType,
        ShadingType, BorderStyle, Header, Footer, PageNumber,
    } = require('docx');
    const a = await getAssessment(tenderId);
    const v = a.values;
    const BLUE = '0A74C9', LIGHT = 'EEF7FE', FILLBG = 'FFF7E6', FILLTX = 'B45309', BORDER = 'CDD5DF';
    const side = { style: BorderStyle.SINGLE, size: 4, color: BORDER };
    const borders = { top: side, bottom: side, left: side, right: side };
    const runs = (text, o = {}) => String(text).split('\n').map((line, i) => new TextRun({ text: line, break: i ? 1 : 0, font: 'Calibri', size: 20, ...o }));
    const empty = (x) => x == null || String(x).trim() === '';
    const kvRow = (label, value) => new TableRow({ children: [
        new TableCell({ width: { size: 34, type: WidthType.PERCENTAGE }, borders, shading: { type: ShadingType.CLEAR, color: 'auto', fill: LIGHT },
            children: [new Paragraph({ children: runs(label, { bold: true, color: '0B5EA3' }) })] }),
        new TableCell({ width: { size: 66, type: WidthType.PERCENTAGE }, borders,
            shading: empty(value) ? { type: ShadingType.CLEAR, color: 'auto', fill: FILLBG } : undefined,
            children: [new Paragraph({ children: empty(value) ? runs('To be filled', { italics: true, color: FILLTX }) : runs(value) })] }),
    ] });
    const band = (t) => new Paragraph({ spacing: { before: 240, after: 0 }, shading: { type: ShadingType.CLEAR, color: 'auto', fill: BLUE },
        children: [new TextRun({ text: ` ${t}`, bold: true, color: 'FFFFFF', font: 'Calibri', size: 22 })] });
    const textBlock = (value) => (empty(value)
        ? [new Paragraph({ spacing: { before: 80, after: 80 }, shading: { type: ShadingType.CLEAR, color: 'auto', fill: FILLBG }, children: runs('To be filled', { italics: true, color: FILLTX }) })]
        : String(value).split('\n').map((line) => (/^\s*[•\-*]\s+/.test(line)
            ? new Paragraph({ bullet: { level: 0 }, children: runs(line.replace(/^\s*[•\-*]\s+/, '')) })
            : new Paragraph({ spacing: { before: 60 }, children: runs(line) }))));
    const company = v.company || 'Your Company Name';
    const children = [
        new Paragraph({ children: [new TextRun({ text: company.toUpperCase(), bold: true, color: '6B7686', size: 18, font: 'Calibri' })] }),
        new Paragraph({ spacing: { after: 60 }, children: [new TextRun({ text: 'Tender Assessment Sheet', bold: true, color: BLUE, size: 40, font: 'Calibri' })] }),
        new Paragraph({ children: runs(`Sheet no. ${a.sheet_no}  ·  Prepared on ${v.prepared_on || ''}${a.status === 'final' ? '  ·  FINAL' : ''}`, { color: '515B69', size: 18 }) }),
        new Paragraph({ spacing: { before: 160 }, children: runs(v.name_of_work || a.source.title || '', { bold: true, size: 22 }) }),
    ];
    for (const s of a.sections) {
        children.push(band(s.title));
        if (s.fields.length === 1 && s.fields[0].kind === 'text') children.push(...textBlock(v[s.fields[0].key]));
        else children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: s.fields.map((f) => kvRow(f.label, v[f.key])) }));
    }
    children.push(new Paragraph({ spacing: { before: 200 }, children: runs(`Source: ${a.source.name || ''} · ${a.source.reference_no || ''}. Check every value against the official tender documents before bidding.`, { color: '98A3B3', size: 16 }) }));
    const doc = new Document({
        creator: 'TenderIQ', title: `Tender Assessment ${a.sheet_no}`,
        sections: [{
            properties: { page: { margin: { top: 900, bottom: 900, left: 850, right: 850 } } },
            headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: `${company} · Tender Assessment · ${a.sheet_no}`, color: '98A3B3', size: 16, font: 'Calibri' })] })] }) },
            footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: 'Made with TenderIQ · Page ', color: '98A3B3', size: 16 }), new TextRun({ children: [PageNumber.CURRENT], color: '98A3B3', size: 16 })] })] }) },
            children,
        }],
    });
    const buffer = await Packer.toBuffer(doc);
    const fileName = `Tender_Assessment_${String(a.source.reference_no || a.sheet_no).replace(/[^\w.-]+/g, '-').slice(0, 80)}.docx`;
    return { buffer, fileName };
}

/** The scope field: the PDF's section, then where it came from (also printed in the Word / PDF). */
function scopeText(x) {
    return `${x.text}

(Word for word from the tender's “${x.file_name}” PDF${x.truncated ? ' — the full scope continues in that file' : ''}.)`;
}

/** Read the tender's PDFs for the scope of work (force: read again), then return the sheet. */
async function refreshScope(tenderId, { force = false } = {}) {
    await loadTender(tenderId); // 404 if missing
    await require('./scopeExtract.service').extractScope(tenderId, { force });
    return getAssessment(tenderId);
}

module.exports = { refreshScope, getAssessment, saveAssessment, listAssessments, assessmentDocx, ensureTable, SECTIONS };
