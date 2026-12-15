"use strict";
/**
 * Tender documents for the Documents tab.
 *
 * GeM publishes a bid document (PDF) for every bid at
 * https://bidplus.gem.gov.in/showbidDocument/<bidId>. It lists the documents a
 * seller must upload, key bid terms (EMD, ePBG, estimated value, contract
 * period…) and links to the buyer's attachments (scope of work, ATC, BOQ…).
 * We download it on first view, parse it, and cache the result on the tender.
 *
 * Reverse auctions ("GEM/…/R/…") have their PDF at showradocumentPdf/<id>; showbidDocument/<id>
 * gives an empty PDF for them. gemDocumentUrl() picks the right one, and fixGemRaLinks() repairs
 * links saved before 3 Dec 2026.
 */
const axiosModule = require('axios');
const axios = axiosModule.default || axiosModule;
const { gemHttp } = require('../scrapers/gemHttp');
const pdfParse = require('pdf-parse');
const { v4: uuidv4 } = require('uuid');
const { pool } = require('../db');
const { AppError } = require('../middleware/errorHandler');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const MAX_PDF_BYTES = 15 * 1024 * 1024;
// Re-fetch from the source after this long (corrigenda can add documents)
const REFRESH_AFTER_MS = 24 * 60 * 60 * 1000;
// Answer the Documents request within this time even if GeM is still loading
const RESPOND_WITHIN_MS = 20 * 1000;
// One GeM fetch per tender at a time (repeat clicks share it)
const inFlight = new Map();

/** The GeM bid document address for a tender (reverse auctions use showradocumentPdf). */
function gemDocumentUrl(referenceNo, url) {
    if (!url) return url;
    if (/\/R\//i.test(referenceNo || '') && /showbidDocument\//i.test(url)) return url.replace(/showbidDocument\//i, 'showradocumentPdf/');
    return url;
}

/** One-off repair at startup: reverse-auction links saved with the bid-document address. */
async function fixGemRaLinks() {
    const [r] = await pool.query(
        "UPDATE tenders SET source_url = REPLACE(source_url, '/showbidDocument/', '/showradocumentPdf/'), docs_fetched_at = NULL " +
        "WHERE reference_no LIKE 'GEM/%/R/%' AND source_url LIKE '%/showbidDocument/%'"
    );
    if (r.affectedRows) console.log(`[Documents] Fixed ${r.affectedRows} GeM reverse-auction document links`);
}

/*
 * Where to get the documents when TenderIQ cannot copy them (4 Dec 2026). Every tender's
 * Documents tab gets a "Get the documents on the portal" card: the portal's name, why the files
 * are not copied, a link that keeps working, and the Tender ID to search for.
 *  - NIC portals (CPPP, eTenders, state portals like Kerala, Maharashtra, Tamil Nadu, Odisha, Coal
 *    India, NTPC, IOCL, Defence): files only after a captcha, which TenderIQ never gets around; their
 *    tender links last only for one visit, so the link is the portal's search page.
 *  - KPPP (Karnataka), AP eProcurement, Gujarat Maritime Board: on the portal (often after sign-in).
 *  - Anything else: the tender's own page on its source.
 */
const NIC_ADAPTERS = new Set(['etenders', 'cppp_org', 'nic_state', 'cppp']);

/** "https://etenders.kerala.gov.in/nicgep/app?…" → that portal's search page */
function nicSearchUrl(sourceUrl) {
    const m = String(sourceUrl || '').match(/^(https?:\/\/[^/]+\/[^?]*?\/app)\b/i);
    return m ? `${m[1]}?page=FrontEndAdvancedSearch&service=page` : null;
}

function portalNote(tender) {
    const ref = tender.reference_no || null;
    const portal = tender.source_name ? tender.source_name.replace(/\s*\(.*\)\s*$/, '') : 'the portal';
    const host = (() => { try { return new URL(tender.source_url).hostname.replace(/^www\./, ''); } catch { return null; } })();
    if (NIC_ADAPTERS.has(tender.adapter_type)) {
        const search = nicSearchUrl(tender.source_url) || ETENDERS_SEARCH_URL;
        return {
            text: `${host || portal} publishes this tender's documents (NIT, BOQ, drawings, work-item files) on its own site and asks for a captcha before each download, so TenderIQ can't copy them. Open its search, enter the Tender ID below, and download the documents there.`,
            link: search,
            stable_link: search,
            link_label: `Search on ${host || portal}`,
            tender_id: ref,
            portal: host || portal,
        };
    }
    if (tender.adapter_type === 'kppp') {
        return { text: 'Karnataka\'s KPPP lists this tender on its live tenders page. Its documents are downloaded there (the portal may ask you to register first).', link: tender.source_url, link_label: 'Open on KPPP', tender_id: ref, portal: 'KPPP' };
    }
    if (tender.adapter_type === 'apeproc') {
        return { text: 'AP eProcurement shows tender documents only to registered bidders after they sign in. Search there by the Tender ID below.', link: tender.source_url, link_label: 'Open AP eProcurement', tender_id: ref, portal: 'AP eProcurement' };
    }
    if (tender.adapter_type === 'gmb') {
        return { text: 'Gujarat Maritime Board lists this tender on its website; the documents are downloaded there (some through Gujarat\'s nProcure portal).', link: tender.source_url, link_label: 'Open Gujarat Maritime Board tenders', tender_id: ref, portal: 'Gujarat Maritime Board' };
    }
    if (tender.adapter_type === 'gem') return null; // GeM documents are fetched (Re-fetch / View on portal)
    if (!tender.source_url) return null;
    return {
        text: `This tender's documents are published on ${portal}. If a file is missing here, open the tender there.`,
        link: tender.source_url,
        link_label: `Open on ${host || portal}`,
        tender_id: ref,
        portal: host || portal,
    };
}

const ETENDERS_SEARCH_URL = 'https://etenders.gov.in/eprocure/app?page=FrontEndAdvancedSearch&service=page';

/* ------------------------------------------------------------------ */
/*  GeM bid document parsing                                           */
/* ------------------------------------------------------------------ */

const toNumber = (s) => {
    if (!s) return null;
    const n = parseFloat(String(s).replace(/,/g, ''));
    return Number.isFinite(n) ? n : null;
};

/** First capture group of the first matching regex, single-spaced. */
function grab(text, ...patterns) {
    for (const re of patterns) {
        const m = text.match(re);
        if (m && m[1]) return m[1].replace(/\s+/g, ' ').trim();
    }
    return null;
}

/** "Document required from seller" → ["Experience Criteria", "Certificate (Requested in ATC)", …] */
function parseRequiredDocuments(text) {
    const m = text.match(/Document required\s*from seller\s*\n?([\s\S]*?)(?:\n\s*\*|\n[^\n]*[^\x00-\x7F]|\n\s*Do you want|$)/i);
    if (!m) return [];
    const raw = m[1].replace(/\s*\n\s*/g, ' ').trim();
    // Split on commas that aren't inside parentheses
    const parts = [];
    let depth = 0, cur = '';
    for (const ch of raw) {
        if (ch === '(') depth++;
        if (ch === ')') depth = Math.max(0, depth - 1);
        if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; }
        else cur += ch;
    }
    parts.push(cur);
    return [...new Set(parts.map((p) => p.trim()).filter((p) => p && p.length <= 160))];
}

/** File extension found anywhere in the URL (query strings included), or null. */
function extOf(url) {
    const m = decodeURIComponent(url).match(/\.(pdf|docx?|xlsx?|csv|zip|rar|jpe?g|png)(?=$|[?&#/])/i);
    return m ? m[1].toLowerCase() : null;
}

/** "Fraud_Prevention_Policy.pdf" → "Fraud Prevention Policy"; drops hashes/timestamps. */
function prettyFileName(file) {
    const base = file.replace(/\.[a-z0-9]{2,5}$/i, '');
    if (!/[a-z]{3,}/i.test(base) || /^[A-Za-z0-9_-]{30,}$/.test(base)) return null; // random token
    const cleaned = base
        .replace(/_?[0-9a-f]{16,}/gi, '')                 // hashes
        .replace(/_?\d{4}-\d{2}-\d{2}(-\d{2}){0,3}/g, '') // timestamps
        .replace(/[_-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : null;
}

function labelForLink(url, namedFiles) {
    const file = decodeURIComponent(url.split('?')[0].split('/').pop() || '');
    const ext = extOf(url);
    // A reverse auction links back to the bid it came from (that bid's full document)
    if (/showbidDocument\/\d+/i.test(url)) return { label: 'Original bid document (before the reverse auction)', kind: 'buyer', type: 'pdf' };
    if (/gtc\/pdfByDate/i.test(url)) return { label: 'GeM General Terms & Conditions (GTC)', kind: 'terms', type: 'pdf' };
    if (/bidsla/i.test(url)) return { label: 'Service Level Agreement (SLA)', kind: 'terms', type: 'web' };
    if (/ATC_/i.test(url) || /slafds/i.test(url)) return { label: 'Additional Terms & Conditions (ATC) by buyer', kind: 'terms', type: ext || 'doc' };
    const named = namedFiles[file] || prettyFileName(file);
    if (/\/excel\//i.test(url)) return { label: named || 'BOQ / price schedule', kind: 'buyer', type: ext || 'xlsx' };
    if (/\/biddoc\//i.test(url)) return { label: named || 'Buyer document', kind: 'buyer', type: ext || 'pdf' };
    return { label: named || 'Buyer attachment', kind: 'buyer', type: ext || 'file' };
}

/** Number repeated labels: "ATC by buyer (1)", "ATC by buyer (2)". */
function numberDuplicates(list) {
    const counts = {};
    for (const a of list) counts[a.label] = (counts[a.label] || 0) + 1;
    const seen = {};
    return list.map((a) => (counts[a.label] > 1 ? { ...a, label: `${a.label} (${(seen[a.label] = (seen[a.label] || 0) + 1)})` } : a));
}

async function parseGemBidPdf(buffer) {
    const { text, numpages } = await pdfParse(buffer);

    // Buyer attachments are named in the text as "Label:1795507937.pdf"
    const namedFiles = {};
    for (const m of text.matchAll(/([A-Za-z][A-Za-z0-9 &()/.,'-]{2,70}?)\s*:\s*(\d{6,}\.(?:pdf|xlsx?|docx?|zip|rar))/gi)) {
        namedFiles[m[2]] = m[1].trim();
    }

    // Clickable links inside the PDF (URI annotations)
    const raw = buffer.toString('latin1');
    const urls = [...new Set([...raw.matchAll(/\/URI\s*\((https?:[^)]+)\)/g)].map((m) => m[1].replace(/\\([()\\])/g, '$1')))]
        // skip empty links and the PDF generator's own footer link (tcpdf.org)
        .filter((u) => !/downloadOmppdfile\/?$/i.test(u) && !/tcpdf\.org/i.test(u));
    const attachments = numberDuplicates(urls.map((url) => ({ url, ...labelForLink(url, namedFiles) })));

    const details = {
        bid_number: grab(text, /Bid Number\s*:?\s*\n?\s*(GEM\/\d{4}\/[A-Z]\/\d+)/i),
        bid_end: grab(text, /Bid End Date\/Time\s*([\d-]+\s+[\d:]+)/i),
        bid_opening: grab(text, /Bid Opening\s*Date\/Time\s*([\d-]+\s+[\d:]+)/i),
        offer_validity: grab(text, /Bid Offer\s*Validity \(From End Date\)\s*([^\n]+)/i),
        ministry: grab(text, /Ministry\/State Name\s*([^\n]+)/i),
        department: grab(text, /Department Name\s*([^\n]+)/i),
        organisation: grab(text, /Organisation Name\s*([^\n]+)/i),
        office: grab(text, /Office Name\s*([^\n]+)/i),
        contract_period: grab(text, /Contract Period\s*([^\n]+)/i),
        bid_type: grab(text, /Type of Bid\s*([^\n]+)/i),
        estimated_value: toNumber(grab(text, /Estimated Bid Value in INR\s*\(Inclusive of all\s*taxes\)\s*([\d,.]+)/i)),
        emd_amount: toNumber(grab(text, /EMD Amount\s*([\d,.]+)/i)),
        emd_bank: grab(text, /EMD Detail[\s\S]{0,80}?Advisory Bank\s*([^\n]+)/i),
        epbg_percent: toNumber(grab(text, /ePBG Percentage\(%\)\s*([\d.]+)/i)),
        epbg_months: toNumber(grab(text, /Duration of ePBG\s*required \(Months\)\.?\s*(\d+)/i)),
        min_turnover: grab(text, /Minimum Average Annual Turnover[^\n]*\n?(?:[^\n]*[^\x00-\x7F][^\n]*\n)?\s*([^\n]*Lakh[^\n]*|[\d,.]+\s*\(?[^\n]*)/i),
        // ("3 Year(s)", also printed "5 Year (s)", after a label that may run over two lines)
        experience_years: grab(text, /Years of Past Experience Required[\s\S]{0,160}?(\d+\s*Year\s*\(s\)|\d+\s*Years?\b)/i),
        mse_relaxation: grab(text, /MSE Relaxation for Years of\s*Experience and Turnover\s*(Yes|No)/i),
        startup_relaxation: grab(text, /Startup Relaxation for Years of\s*Experience and Turnover\s*(Yes|No)/i),
        pages: numpages,
    };
    for (const k of Object.keys(details)) if (details[k] === null || details[k] === '' || /^na$/i.test(String(details[k]))) delete details[k];

    return {
        required_documents: parseRequiredDocuments(text),
        attachments,
        details,
        text,
    };
}

/* ------------------------------------------------------------------ */
/*  Fetch + store                                                      */
/* ------------------------------------------------------------------ */

async function fetchGemDocuments(tender) {
    const docUrl = gemDocumentUrl(tender.reference_no, tender.source_url);
    const res = await gemHttp.get(docUrl, {
        responseType: 'arraybuffer',
        headers: { 'User-Agent': UA, Accept: 'application/pdf,*/*' },
        timeout: 30000,
        maxContentLength: MAX_PDF_BYTES,
        maxRedirects: 5,
    });
    if (!/pdf/i.test(res.headers['content-type'] || '')) {
        throw new AppError('GeM did not return the bid document (it may have been withdrawn)', 502);
    }
    const buffer = Buffer.from(res.data);
    if (!buffer.length) {
        throw new AppError('GeM sent an empty bid document. Open it on GeM with the Source link, or try again later.', 502);
    }
    const parsed = await parseGemBidPdf(buffer);

    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        // Replace previously fetched source documents; keep anything users uploaded. A file at the same address keeps
        // its ID (15 Dec 2026): a Documents tab already open during the daily re-fetch would otherwise point at IDs
        // that no longer exist ("Document not found" in the viewer).
        const [oldDocs] = await conn.execute("SELECT id, file_path FROM tender_documents WHERE tender_id = ? AND storage_key = 'source'", [tender.id]);
        const keepId = new Map(oldDocs.map((d) => [d.file_path, d.id]));
        const idFor = (path) => { const id = keepId.get(path); keepId.delete(path); return id || uuidv4(); };
        await conn.execute("DELETE FROM tender_documents WHERE tender_id = ? AND storage_key = 'source'", [tender.id]);
        const bidLabel = `GeM bid document${parsed.details.bid_number ? ` — ${parsed.details.bid_number}` : ''}`;
        // ocr_status 'done'/'skipped' so the LLM extraction worker doesn't
        // pick these up (it processes 'pending' documents and costs API calls).
        await conn.execute(
            `INSERT INTO tender_documents (id, tender_id, file_name, file_path, file_type, file_size, storage_key, is_primary, ocr_status, extracted_text, created_at)
             VALUES (?, ?, ?, ?, 'pdf', ?, 'source', 1, 'done', ?, NOW())`,
            [idFor(docUrl), tender.id, bidLabel, docUrl, buffer.length, parsed.text]
        );
        for (const a of parsed.attachments) {
            await conn.execute(
                `INSERT INTO tender_documents (id, tender_id, file_name, file_path, file_type, storage_key, is_primary, ocr_status, created_at)
                 VALUES (?, ?, ?, ?, ?, 'source', 0, 'skipped', NOW())`,
                [idFor(a.url), tender.id, a.label.slice(0, 255), a.url, (a.type || 'file').slice(0, 50)]
            );
        }
        const docDetails = { ...parsed.details, required_documents: parsed.required_documents, attachment_kinds: Object.fromEntries(parsed.attachments.map((a) => [a.url, a.kind])) };
        // Real values from the bid document replace earlier estimates
        // (and record that they came from GeM's bid document — amounts.service.js)
        const emdDoc = parsed.details.emd_amount ?? null, valueDoc = parsed.details.estimated_value ?? null;
        await conn.execute(
            `UPDATE tenders SET doc_details = ?, docs_fetched_at = NOW(),
                    emd_amount = COALESCE(?, emd_amount),
                    emd_source = IF(? IS NULL, emd_source, 'gem_bid_document'),
                    estimated_project_cost = COALESCE(?, estimated_project_cost),
                    estimated_cost_source = IF(? IS NULL, estimated_cost_source, 'gem_bid_document')
              WHERE id = ?`,
            [JSON.stringify(docDetails), emdDoc, emdDoc, valueDoc, valueDoc, tender.id]
        );
        await conn.commit();
    }
    catch (err) {
        await conn.rollback();
        throw err;
    }
    finally {
        conn.release();
    }
}

function serializeDocument(doc, kinds) {
    const kind = doc.is_primary ? 'bid' : (kinds?.[doc.file_path] || (doc.storage_key === 'source' ? 'buyer' : 'upload'));
    return {
        id: doc.id,
        file_name: doc.file_name,
        file_url: doc.file_path,
        file_type: doc.file_type,
        file_size: doc.file_size,
        is_primary: !!doc.is_primary,
        kind, // 'bid' | 'buyer' | 'terms' | 'upload'
        origin: doc.storage_key === 'source' ? 'source' : 'upload',
        created_at: doc.created_at,
    };
}

/**
 * Documents bundle for a tender: files, required documents and key terms.
 * GeM tenders are fetched from GeM on first view (and refreshed daily or on request).
 */
async function getDocumentsBundle(tenderId, { refresh = false } = {}) {
    const [rows] = await pool.execute(
        `SELECT t.id, t.reference_no, t.source_url, t.doc_details, t.docs_fetched_at,
                s.name AS source_name, s.adapter_type
           FROM tenders t LEFT JOIN tender_sources s ON s.id = t.source_id
          WHERE t.id = ?`,
        [tenderId]
    );
    const tender = rows[0];
    if (!tender) throw new AppError('Tender not found', 404);

    const isGem = tender.adapter_type === 'gem' && /showbidDocument|showradocumentPdf/i.test(tender.source_url || '');
    let fetchError = null;
    const stale = !tender.docs_fetched_at || Date.now() - new Date(tender.docs_fetched_at).getTime() > REFRESH_AFTER_MS;
    if (isGem && (refresh || stale)) {
        // Never hold the request hostage to GeM: if it's slow, answer with what
        // we already have and let the fetch finish in the background.
        let job = inFlight.get(tender.id);
        if (!job) {
            job = fetchGemDocuments(tender).finally(() => inFlight.delete(tender.id));
            inFlight.set(tender.id, job);
        }
        let timer;
        try {
            const finished = await Promise.race([
                job.then(() => true),
                new Promise((resolve) => { timer = setTimeout(() => resolve(false), RESPOND_WITHIN_MS); }),
            ]);
            if (!finished) {
                job.catch((err) => console.error(`[Documents] GeM fetch failed for ${tender.reference_no}:`, err.message));
                fetchError = 'GeM is responding slowly. The bid document is still loading — click Refresh in a minute.';
            }
        }
        catch (err) {
            fetchError = err instanceof AppError ? err.message : `Couldn't reach GeM right now (${err.code || err.message}). Try again shortly.`;
            console.error(`[Documents] GeM fetch failed for ${tender.reference_no}:`, err.message);
        }
        finally {
            clearTimeout(timer);
        }
    }

    const [[fresh]] = await pool.execute('SELECT doc_details, docs_fetched_at FROM tenders WHERE id = ?', [tenderId]);
    const details = typeof fresh.doc_details === 'string' ? JSON.parse(fresh.doc_details) : (fresh.doc_details || {});
    const [docs] = await pool.execute(
        'SELECT * FROM tender_documents WHERE tender_id = ? ORDER BY is_primary DESC, created_at ASC',
        [tenderId]
    );
    const { required_documents = [], attachment_kinds = {}, ...terms } = details;

    const note = portalNote(tender);

    return {
        items: docs.map((d) => serializeDocument(d, attachment_kinds)),
        required_documents,
        details: terms,
        source: {
            name: tender.source_name,
            type: tender.adapter_type,
            // eTenders links are tied to an expiring session, so link to their search page instead
            // NIC portal links expire with the visit, so those open the portal's search page instead
            url: (note && note.stable_link) || tender.source_url,
            can_fetch: isGem,
        },
        fetched_at: fresh.docs_fetched_at,
        fetch_error: fetchError,
        note,
    };
}

/* ------------------------------------------------------------------ */
/*  View a tender's document inside TenderIQ (15 Dec 2026)               */
/* ------------------------------------------------------------------ */
// Only a document already stored for the tender is fetched — its saved address, never one a user sends — so this
// cannot be used to make the server fetch other sites. GeM files go through gemHttp (the GeM relay on the live
// server), other Indian portals through axios (the India relay, indiaRelay.js). At most 2 at a time and 20 MB each:
// the live server has little memory.
const VIEW_MAX_BYTES = 20 * 1024 * 1024;
let viewing = 0;
const fileNameOf = (doc, ext) => {
    const base = String(doc.file_name || 'document').replace(/[^A-Za-z0-9 ._()&-]+/g, '_').replace(/_+/g, '_').trim().slice(0, 120) || 'document';
    return ext && !base.toLowerCase().endsWith(`.${ext}`) ? `${base}.${ext}` : base;
};

/** → { buffer, contentType, fileName, inline } or an AppError with a reason the page can show. */
async function documentFile(tenderId, docId) {
    const [[doc]] = await pool.query('SELECT id, tender_id, file_name, file_path, file_type FROM tender_documents WHERE id = ? AND tender_id = ?', [docId, tenderId]);
    if (!doc) throw new AppError('Document not found', 404);
    let url;
    try { url = new URL(String(doc.file_path || '')); } catch { url = null; }
    if (!url || !/^https?:$/.test(url.protocol)) throw new AppError('This document has no web address to open.', 404);
    if (viewing >= 2) throw new AppError('Two documents are already loading — try again in a moment.', 429);
    viewing++;
    try {
        const isGem = /(^|\.)gem\.gov\.in$/i.test(url.hostname);
        const opts = {
            responseType: 'arraybuffer', timeout: 90000, maxContentLength: VIEW_MAX_BYTES, maxRedirects: 5, validateStatus: () => true,
            headers: { 'User-Agent': UA, Accept: 'application/pdf,application/octet-stream,*/*' },
        };
        let res;
        try { res = isGem ? await gemHttp.get(url.href, opts) : await axios.get(url.href, opts); }
        catch (err) {
            if (/maxContentLength/i.test(err.message)) throw new AppError(`The file is larger than ${VIEW_MAX_BYTES / 1048576} MB — open it on the portal.`, 413);
            throw new AppError(`The portal did not answer (${err.code || err.message}). Open it on the portal instead.`, 502);
        }
        if (res.status >= 400) throw new AppError(`The portal answered HTTP ${res.status} for this file. Open it on the portal instead.`, 502);
        const buffer = Buffer.from(res.data || []);
        if (!buffer.length) throw new AppError('The portal sent an empty file. Open it on the portal instead.', 502);
        const head = buffer.slice(0, 5).toString('latin1');
        if (head === '%PDF-') return { buffer, contentType: 'application/pdf', fileName: fileNameOf(doc, 'pdf'), inline: true };
        const type = String(res.headers?.['content-type'] || '').split(';')[0].trim().toLowerCase();
        // A web page instead of the file: usually an expired portal session or a login / CAPTCHA page
        if (/text\/html/.test(type) || /^\s*<(!doctype|html)/i.test(buffer.slice(0, 200).toString('utf8'))) {
            throw new AppError('The portal sent a web page instead of the file (its link needs a visit or sign-in on the portal). Open it on the portal instead.', 502);
        }
        const ext = (doc.file_type || (url.pathname.match(/\.([a-z0-9]{2,5})$/i) || [])[1] || '').toLowerCase();
        return { buffer, contentType: type || 'application/octet-stream', fileName: fileNameOf(doc, ext), inline: false };
    } finally { viewing--; }
}

module.exports = { getDocumentsBundle, parseGemBidPdf, gemDocumentUrl, fixGemRaLinks, documentFile };
