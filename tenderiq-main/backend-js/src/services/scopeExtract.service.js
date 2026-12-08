"use strict";
/**
 * Scope of work from the tender's own PDFs (5 Dec 2026) — for the Assessment sheet, section D.
 *
 * Word for word, never rewritten: the tender's files are downloaded (GeM: the buyer's "Scope of Work"
 * upload first; ports: NIT / technical bid / tender document), their text is read (pdf-parse) and the
 * real "Scope of Work" section is copied — a heading that STARTS with "Scope of work" and is followed
 * by sentences, not a form label ("Description and Scope of Work: ____"), not a table of contents.
 * It stops at the next heading of the same level, at about 2,000 characters (cut at a sentence end).
 *
 * Result (cached in tenders.scope_extract, JSON):
 *   status  found | scanned | not_found | no_pdf | unreachable
 *   text    the section (found), file_name / file_url / heading, tried [file names], extracted_at
 * Scanned PDFs (pictures of pages) have no text: they are reported, not guessed (OCR would be needed).
 */
const axiosModule = require('axios');
const axios = axiosModule.default || axiosModule;
const pdfParse = require('pdf-parse');
const { pool } = require('../db');

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_FILES = 4;
const MAX_CHARS = 2000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const inFlight = new Map();

let ready = null;
function ensureColumn() {
    if (!ready) {
        ready = (async () => {
            const [cols] = await pool.query(
                "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tenders' AND COLUMN_NAME = 'scope_extract'");
            if (!cols.length) await pool.query('ALTER TABLE tenders ADD COLUMN scope_extract MEDIUMTEXT NULL');
        })().catch((e) => { ready = null; throw e; });
    }
    return ready;
}

/* ------------------------------------------------------------------ */
/*  Finding the section in the text                                    */
/* ------------------------------------------------------------------ */

const HEADING = /^(?:(\d+(?:\.\d+)*)\s*[.)]?\s*)?(?:brief\s+)?scope\s+of\s+(?:the\s+)?(?:work|works|supply|services|contract|assignment)s?\b(.*)$/i;
const LIST_START = /^(?:\(?\d+(?:\.\d+)*[.)]|\d{1,3}(?:\.\d{1,2})+(?=\s+[A-Z])|\(?[ivxlc]+\)|\(?[a-z]\)|[•●▪\-–*])\s+/i;

/** Page numbers, running headers/footers and similar noise lines. */
// A PDF page footer on a line of its own: "27 | P a g e", "Page | 32", "P a g e 32", "Page No. 5", "Page 3 of 90", "- 27 -"
const PAGE_FOOTER = /^\s*(?:\d{1,4}\s*[|\-–:]?\s*)?p\s?a\s?g\s?e(?:\s*no\.?)?\s*[|\-–:]?\s*(?:\d{1,4}(?:\s*(?:of|\/)\s*\d{1,4})?)?\s*$|^\s*[-–]\s*\d{1,4}\s*[-–]\s*$/i;
const isNoise = (s) => /^\d{1,4}$/.test(s) || /\bpage\s+\d+(\s+of\s+\d+)?\b/i.test(s) || PAGE_FOOTER.test(s) || /^-\s*\d+\s*-$/.test(s) || /^[-_=.·•\s]{4,}$/.test(s);

// A table's column headers printed on lines of their own
const TABLE_HEADER = /^(?:s(?:l|r)?\.?\s*no\.?|sl\.?|no\.?|description(?:\s*\(name\s+of\s+(?:the\s+)?(?:services?|works?|items?)\))?|\(name\s+of\s+(?:the\s+)?(?:services?|works?|items?)\)|qty\.?|quantity|unit|uom)$/i;

/** Hard-wrapped PDF lines back into paragraphs; list items and headings keep their own line. */
function reflow(lines) {
    const out = [];
    let cur = '';
    // the last item number of a list written "1 Agency fee …" / "7" (a number with no dot)
    let lastNum = 0;
    const flush = () => { if (cur.trim()) out.push(cur.trim()); cur = ''; };
    // blank lines after an unfinished sentence ("… requirements as" + page break + "desired by …")
    let gap = false;
    for (const raw of lines) {
        const s = raw.replace(/[-_=]{4,}/g, ' ').replace(/\s+/g, ' ').trim();
        if (!s) { if (cur && !/[.:;?!)]$/.test(cur)) { gap = true; continue; } flush(); out.push(''); continue; }
        if (gap && isNoise(s)) continue; // a page number inside the page break
        if (gap) {
            gap = false;
            if (/^[a-z]/.test(s) && !isNoise(s) && !TABLE_HEADER.test(s)) { cur += ` ${s}`; continue; } // the sentence goes on
            flush(); out.push('');
        }
        // a table's column headers on lines of their own ("Sl." "No." "Description (Name of Service)") are not text
        if (TABLE_HEADER.test(s)) continue;
        // "7" on its own line, then the item's text on the next line: the next item of the list (not a page number)
        if (/^\d{1,2}$/.test(s) && Number(s) === lastNum + 1) { flush(); cur = s; lastNum = Number(s); continue; }
        if (isNoise(s)) continue;
        // an item mark alone on its line ("m)" then "In case agency services …"): a new item, its text follows
        if (/^(?:\(?[a-z]\)|\(?[ivx]{1,4}\))$/i.test(s)) { flush(); cur = s; continue; }
        const num = s.match(/^(\d{1,2})\s+(?=[A-Z(])/);
        const numberedItem = num && (Number(num[1]) === lastNum + 1 || Number(num[1]) === 1);
        if (numberedItem) lastNum = Number(num[1]);
        const startsNew = numberedItem || LIST_START.test(s) || /^[A-Z][A-Z0-9 &/(),.-]{3,60}:?$/.test(s);
        // (very short pieces such as table headers "Sl." / "No." join the next line)
        // (a short item title such as "a) Experience" stays on its own line above its text)
        const shortItemTitle = LIST_START.test(cur) && cur.length < 45 && !/[.;,]$/.test(cur) && /^[A-Z]/.test(s);
        if (!cur || ((startsNew || shortItemTitle || /[.:;]$/.test(cur) && /^[A-Z(]/.test(s)) && cur.length > 6)) { flush(); cur = s; }
        else cur += (cur.endsWith('-') ? '' : ' ') + s;
    }
    flush();
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function cut(text, max = MAX_CHARS) {
    if (text.length <= max) return { text, truncated: false };
    let t = text.slice(0, max);
    const end = Math.max(t.lastIndexOf('. '), t.lastIndexOf('.\n'), t.lastIndexOf(';\n'));
    if (end > max * 0.6) t = t.slice(0, end + 1);
    return { text: `${t.trim()} …`, truncated: true };
}

/**
 * The "Scope of Work" section of one document's text, or null.
 * @returns {{ heading: string, text: string, truncated: boolean } | null}
 */
function findScopeSection(fullText) { return findSection(fullText); }

/**
 * Any heading-led section (used for scope, qualification criteria, payment terms … — tenderReader.service.js).
 * heading: regex with (number)(tail) groups; start: what the heading words start with; maxChars: cut length.
 */
function findSection(fullText, { heading = HEADING, start = /^S/, maxChars = MAX_CHARS } = {}) {
    const lines = String(fullText || '').replace(/\r/g, '').split('\n');
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].replace(/\s+/g, ' ').trim();
        const m = line.match(heading);
        if (!m || line.length > 120) continue;
        // the clause number printed on its own line above the heading ("5.12" / "SCOPE OF WORK:")
        let above = '';
        for (let k = i - 1; k >= Math.max(0, i - 3); k--) { const p = lines[k].replace(/\s+/g, ' ').trim(); if (p) { above = p; break; } }
        const num = m[1] || ((above.match(/^(\d{1,2}(?:\.\d{1,2}){1,2})\.?$/) || [])[1]) || null;
        // A heading, not a sentence that wraps onto a new line starting with "scope of work …":
        // it starts with a capital (or a number), and what follows "Scope of work" is nothing, a
        // label mark (":" "-" "(" "/" "&"), or more heading words in capitals / under a number
        const afterNum = num && line.includes(num) ? line.slice(line.indexOf(num) + num.length).replace(/^[\s.)]+/, '') : line;
        if (!start.test(afterNum)) continue;
        const tail = (m[2] || '').trim();
        const headingTail = !tail
            || /^[:\-–(/&]/.test(tail)
            || (tail === tail.toUpperCase() && /[A-Z]/.test(tail))
            || (num && tail.length <= 50 && !/\.\s*$/.test(tail));
        // "Scope of Work / Special Condition of Contract." is an item in a list of documents
        if (!headingTail || (/\.\s*$/.test(tail) && tail !== tail.toUpperCase())) continue;
        // Text on the heading line itself counts only when it is a sentence after a colon
        // ("Scope of work: The contractor shall …"), not more heading words ("& Technical Specification")
        const afterColon = tail.includes(':') ? tail.slice(tail.indexOf(':') + 1).replace(/^[\s-]+/, '').trim() : '';
        const rest = afterColon.length >= 40 && /[a-z]{3,}\s+[a-z]{2,}\s+[a-z]{3,}/i.test(afterColon) ? afterColon : '';
        // Table of contents ("Scope of Work ........ 12") or a form label: skip
        if (/\.{4,}\s*\d+\s*$/.test(line) || /_{3,}/.test(line)) continue;
        const next = lines.slice(i + 1, i + 8).map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => s && !isNoise(s));
        if (next[0] && /^(instructions?|note)\b/i.test(next[0])) continue;
        if (next.slice(0, 3).some((s) => /\.{4,}\s*\d+\s*$/.test(s))) continue;
        // A contents page: the heading has a dash leader, or it is followed by more short numbered
        // headings ("8 General Conditions of Contract", "10.Notices to Local Bodies 13")
        if (/[-_]{4,}/.test(line)) continue;
        const tocLike = (s) => s.length < 80 && /^\d+(?:\.\d+)*\.?\s*[A-Z]/.test(s) && !/[.:]\s*$/.test(s) && !/[a-z]{3,}\s+[a-z]{3,}\s+[a-z]{3,}\s+[a-z]{3,}/.test(s);
        const prev = lines.slice(Math.max(0, i - 3), i).map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => s && !isNoise(s));
        if (next.slice(0, 4).filter(tocLike).length + prev.filter(tocLike).length >= 2) continue;
        const sentence = (s) => s.length >= 60 && /[a-z]{3,}\s+[a-z]{2,}\s+[a-z]{3,}/i.test(s);
        if (!(rest.length >= 40 && sentence(rest)) && !next.some(sentence)) continue;

        // Collect until the next heading of the same level
        const body = rest.length >= 3 ? [rest] : [];
        let chars = rest.length;
        const level = num ? num.split('.').length : 0;
        for (let j = i + 1; j < lines.length && chars < maxChars * 1.6; j++) {
            const s = lines[j].replace(/\s+/g, ' ').trim();
            if (body.join(' ').length > 200) {
                const h = s.match(/^(\d+(?:\.\d+)*)\s*[.)]\s+([A-Z][A-Za-z ,&/()-]{2,60})$/);
                if (num && h && h[1].split('.').length === level && h[1] !== num) break;
                // the next clause of the same level printed as a number alone on its line ("5.13"),
                // or as "5.13 Drawings and Its Approval" without a dot after the number
                // ("3.0 Pre-qualification" is section 3: its 3.1, 3.2 … are inside it; the next one is 4.0 / 4)
                const lone = s.match(/^(\d{1,2}(?:\.\d{1,2}){1,2})\.?$/) || s.match(/^(\d{1,2}(?:\.\d{1,2}){1,2})\s+[A-Z][A-Za-z ,&/()-]{2,60}$/);
                const top = num ? num.replace(/\.0$/, '') : null;
                const lnum = lone ? lone[1].replace(/\.0$/, '') : null;
                if (top && lnum && lnum.split('.').length === top.split('.').length && lnum !== top && !lnum.startsWith(`${top}.`)) break;
                if (!num && /^[A-Z][A-Z0-9 &/(),-]{6,50}$/.test(s) && !/^SCOPE/.test(s)) break;
                if (!num && h && h[1].split('.').length === 1 && body.join(' ').length > 600) break;
            }
            body.push(lines[j]);
            chars += s.length;
        }
        const text = reflow(body);
        if (text.length < 60) continue;
        return { heading: line.slice(0, 80), ...cut(text, maxChars) };
    }
    return null;
}

/* ------------------------------------------------------------------ */
/*  Choosing and reading the tender's files                            */
/* ------------------------------------------------------------------ */

const SKIP = /GeM bid document|General Terms|\bGTC\b|Original bid|price bid|financial bid|\bBOQ\b|bill of quantit|drawing|check ?list|undertaking|affidavit|declaration|format|integrity pact|GAR\b|availability report/i;

function rank(doc) {
    const n = `${doc.file_name || ''}`;
    if (/scope|\bSOW\b|statement of work/i.test(n)) return 100;
    if (/technical (bid|specification)|specification|terms of reference|\bTOR\b|schedule of work/i.test(n)) return 70;
    if (/\bNIT\b|notice inviting|tender document|tender notice|bid document|e-?tender/i.test(n)) return 60;
    if (/\bATC\b|additional terms/i.test(n)) return 40;
    return 20;
}

const isPdf = (d) => /pdf/i.test(d.file_type || '') || /\.pdf(\?|#|$)/i.test(d.file_path || '') || /upload_nas|slafds/i.test(d.file_path || '');

async function download(url) {
    const gem = /gem\.gov\.in/i.test(url);
    const http = gem ? require('../scrapers/gemHttp').gemHttp : axios;
    const res = await http.get(url, {
        responseType: 'arraybuffer', timeout: 45000, maxContentLength: MAX_BYTES,
        headers: { 'User-Agent': UA, Accept: 'application/pdf,*/*' },
    });
    const buf = Buffer.from(res.data);
    if (buf.slice(0, 5).toString() !== '%PDF-') throw new Error('not a PDF');
    return buf;
}

async function readPdf(buf) {
    const p = await pdfParse(buf);
    return { text: p.text || '', pages: p.numpages || 0 };
}

/**
 * Find the scope of work for a tender (cached). force=true reads the files again.
 */
async function extractScope(tenderId, { force = false } = {}) {
    await ensureColumn();
    const [[t]] = await pool.query(
        `SELECT t.id, t.reference_no, t.scope_extract, t.docs_fetched_at, t.source_url, s.adapter_type
           FROM tenders t LEFT JOIN tender_sources s ON s.id = t.source_id WHERE t.id = ?`, [tenderId]);
    if (!t) return null;
    if (!force && t.scope_extract) { try { return JSON.parse(t.scope_extract); } catch { /* read again */ } }
    if (inFlight.has(tenderId)) return inFlight.get(tenderId);

    const job = (async () => {
        // GeM: the buyer's files are listed once the bid document has been read
        if (t.adapter_type === 'gem' && !t.docs_fetched_at) {
            await require('./tenderDocuments.service').getDocumentsBundle(tenderId).catch(() => {});
        }
        const [docs] = await pool.query('SELECT file_name, file_path, file_type FROM tender_documents WHERE tender_id = ?', [tenderId]);
        const candidates = docs.filter((d) => d.file_path && isPdf(d) && !SKIP.test(d.file_name || ''))
            .sort((a, b) => rank(b) - rank(a)).slice(0, MAX_FILES);
        const result = { status: 'no_pdf', tried: [], extracted_at: new Date().toISOString() };
        if (!candidates.length) {
            // Files exist but none can hold the scope (price bid, BOQ, drawings, forms): say which
            if (docs.length) Object.assign(result, { status: 'not_found', skipped: docs.map((d) => String(d.file_name || '').trim()).filter(Boolean).slice(0, 6) });
            return save(tenderId, result);
        }

        let scanned = null, unreachable = 0;
        for (const d of candidates) {
            const name = String(d.file_name || 'Tender document').replace(/\s+/g, ' ').trim();
            result.tried.push(name);
            let pdf;
            try { pdf = await readPdf(await download(d.file_path)); }
            catch (e) { unreachable++; console.log(`[Scope] ${t.reference_no}: ${name}: ${e.message}`); continue; }
            if (pdf.text.replace(/\s/g, '').length < 100 * Math.max(1, Math.min(pdf.pages, 3))) {
                if (!scanned && rank(d) >= 70) scanned = { file_name: name, file_url: d.file_path, pages: pdf.pages };
                continue;
            }
            const sec = findScopeSection(pdf.text);
            if (sec) {
                Object.assign(result, { status: 'found', file_name: name, file_url: d.file_path, heading: sec.heading, text: sec.text, truncated: sec.truncated });
                return save(tenderId, result);
            }
        }
        if (scanned) Object.assign(result, { status: 'scanned', ...scanned });
        else if (unreachable === candidates.length) result.status = 'unreachable';
        else result.status = 'not_found';
        return save(tenderId, result);
    })().finally(() => inFlight.delete(tenderId));
    inFlight.set(tenderId, job);
    return job;
}

async function save(tenderId, result) {
    // A portal that couldn't be reached is not cached (try again next time)
    if (result.status !== 'unreachable') {
        await pool.query('UPDATE tenders SET scope_extract = ? WHERE id = ?', [JSON.stringify(result), tenderId]);
    }
    console.log(`[Scope] ${tenderId}: ${result.status}${result.file_name ? ` — ${result.file_name}` : ''}`);
    return result;
}

/** The cached result without running anything (for the Assessment sheet). */
async function cachedScope(tenderId) {
    await ensureColumn();
    const [[t]] = await pool.query('SELECT scope_extract FROM tenders WHERE id = ?', [tenderId]);
    try { return t && t.scope_extract ? JSON.parse(t.scope_extract) : null; } catch { return null; }
}

module.exports = { PAGE_FOOTER, extractScope, cachedScope, findScopeSection, findSection, reflow, isNoise, download, readPdf, rank, isPdf, SKIP, ensureColumn, save };
