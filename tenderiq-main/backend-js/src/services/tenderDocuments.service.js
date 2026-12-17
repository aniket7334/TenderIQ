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
// Bumped when the bid-document reader learns new fields: bids read before are read once more in the background
const GEM_READER_VERSION = 3;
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

/**
 * More of GeM's bid document (15 Dec 2026, user's request — everything the Tender Note needs). Read from the English
 * half of each label (the Hindi half and the PDF's stray control characters are dropped first). Only what the
 * document states; a field it does not state is left out.
 */
function moreGemDetails(rawText, base = {}) {
    const en = String(rawText || '').replace(/[^\x00-\x7F₹\n]+/g, ' ').replace(/[\x00-\x09\x0B-\x1F]/g, ' ');
    const one = (re) => grab(en, re);
    const yesNo = (re) => { const v = one(re); return v ? (/^yes/i.test(v) ? 'Yes' : /^no/i.test(v) ? 'No' : null) : null; };
    const out = {};

    // Estimated value: also the short form "Estimated Bid Value4500607.3" (the long form is read above)
    if (base.estimated_value == null) out.estimated_value = toNumber(one(/Estimated Bid Value(?:\s*in INR\s*\(Inclusive of all\s*taxes\))?[ \t]*\n?[ \t]*([\d,]+(?:\.\d+)?)\s*\n/i));

    // EMD: "Required No"; or one amount per schedule ("Schedule 1 … EMD Amount (In INR)28000")
    if (/\/EMD Detail\s*\n[^\n]*\/Required\s*No/i.test(en)) out.emd_required = 'No';
    const schedules = [...en.matchAll(/Schedule\s*(\d+)[^\n]*?\/EMD Amount\s*\(In INR\)\s*([\d,.]+)/gi)].map((m) => ({ schedule: Number(m[1]), amount: toNumber(m[2]) }));
    if (schedules.length > 1) out.emd_schedules = schedules;
    else if (schedules.length === 1 && base.emd_amount == null) out.emd_amount = schedules[0].amount;
    if (out.emd_amount != null || base.emd_amount != null || schedules.length) out.emd_required = 'Yes';
    if (/\/ePBG Detail\s*\n[^\n]*\/Required\s*No/i.test(en)) out.epbg_required = 'No';

    // Eligibility
    const turn = en.match(/Turnover of the bidder\s*\(For the last\s*(\d+)\s*\n?\s*Financial Years\)\s*\n?\s*([\d.,]+\s*(?:Lakh|Crore)\s*\(s\))/i);
    if (turn) out.min_turnover = `${turn[2].replace(/\s*\(s\)/, '')} (average of the last ${turn[1]} financial years)`;
    const oem = en.match(/OEM Average Turnover\s*\(Last\s*(\d+)\s*Years\)\s*\n?\s*([\d.,]+\s*(?:Lakh|Crore)\s*\(s\))/i);
    if (oem) out.oem_turnover = `${oem[2].replace(/\s*\(s\)/, '')} (average of the last ${oem[1]} years)`;
    out.past_performance = one(/\/Past Performance\s*([\d.]+\s*%)/i);
    // "MSE Relaxation for Years of Experience and Turnover — No", "… — Yes | Complete",
    // "MSE Relaxation for Turnover — Yes | Partial | Turn over value - 1 (in lakhs)" (details may run onto a 2nd line)
    const relax = (who) => {
        const m = en.match(new RegExp(`${who}\\s*Relaxation for\\s*(?:Years\\s*of\\s*Experience\\s*and\\s+Turnover|Turnover|Years\\s*of\\s*Experience)\\s*\\n\\s*((?:Yes|No)\\b[^\\n]*)(\\n[^\\n]*)?`, 'i'));
        if (!m) return null;
        let v = m[1].trim();
        if (/\(in$|\|\s*$|-\s*$/i.test(v) && m[2]) v += ` ${m[2].trim()}`;
        const parts = v.replace(/\s+/g, ' ').split('|').map((x) => x.trim()).filter(Boolean);
        return parts.length > 1 ? `${parts[0]} (${parts.slice(1).join('; ')})` : parts[0];
    };
    out.mse_relaxation = relax('MSE');
    out.startup_relaxation = relax('Startup');
    if (base.experience_years == null) out.experience_years = one(/Years of Past Experience Required for\s*\n?[^\n]*\n\s*(\d+\s*Year\s*\(s\))/i);

    // Bid terms
    out.evaluation_method = one(/\/Evaluation Method\s*([^\n]+)/i);
    out.ra_enabled = yesNo(/Bid to RA enabled\s*(Yes|No)/i);
    if (out.ra_enabled === 'Yes') out.ra_rule = one(/RA Qualification Rule\s*([^\n]+)/i);
    out.primary_category = one(/Primary product category\s*([^\n]+)/i);
    const qty = one(/\/Total Quantity\s*([\d,]+)/i);
    if (qty) out.total_quantity = toNumber(qty);
    const cat = en.match(/\/Item Category\s*([\s\S]{0,600}?)\n\s*GeMARPTS/i);
    if (cat) out.item_category = cat[1].replace(/\s+/g, ' ').replace(/\s+,/g, ',').trim().slice(0, 400);

    // Preferences and payment
    out.mse_preference = yesNo(/MSE Purchase Preference\s*(Yes|No)/i);
    out.mii_preference = yesNo(/MII Purchase Preference\s*(Yes|No)/i);
    const pay = en.match(/Payments shall be made to the Seller within\s*(\d+)\s*days of\s*\n?\s*issue of\s*([^(\n]+(?:\n[^(\n]+)?)\s*\((CRAC|SDAC)\)/i);
    if (pay) out.payment_terms = `Within ${pay[1]} days of issue of the ${pay[2].replace(/\s+/g, ' ').trim()} (${pay[3]}) and online submission of bills`;

    // Contacts the bid document gives for grievances (official e-mail addresses)
    const hod = one(/HOD Email id\s*:\s*([^\s@]+@[^\s]+)/i);
    const buyer = one(/Buyer Email id\s*:\s*([^\s@]+@[^\s]+)/i);
    if (hod || buyer) out.contacts = [buyer ? `Buyer: ${buyer}` : null, hod ? `Head of department (grievances): ${hod}` : null].filter(Boolean).join('\n');

    // Consignees: "<PIN>,<address lines>" then a line of digits (quantity and delivery days run together in the
    // text, e.g. "190" = 1 piece, 90 days — split only when there is one consignee and the quantity is known)
    const { stateFromPin, stateFromAddress } = require('./indiaPin');
    const block = en.split(/\/Address\s+\/Quantity/i).slice(1).join('\n');
    const consignees = [];
    for (const m of block.matchAll(/(?:^|\n)\s*(?:\d+)?[^\n,]{0,60}?\n?([1-9]\d{5}),([^\n]*(?:\n(?!\s*\d+\s*\n)[^\n]*){0,4}?)\n\s*(\d+)\s*\n/g)) {
        const pinTail = new RegExp(`[,\\s-]*${m[1].split('').join('\\s*')}\\s*(?:india)?\\s*$`, 'i');
        let address = `${m[2]}`.replace(/\s+/g, ' ').replace(/\s+,/g, ',').trim().replace(pinTail, '').replace(/[,\s-]+$/, '');
        // the start of the PIN left at the end when the PIN broke over two lines ("KORAPUT,7" + "63008")
        const tail = address.match(/[,\s-]+(\d{1,5})$/);
        if (tail && m[1].startsWith(tail[1])) address = address.slice(0, -tail[0].length);
        if (!address || consignees.some((c) => c.pin === m[1] && c.address === address)) continue;
        consignees.push({ pin: m[1], address: address.slice(0, 200), state: stateFromAddress(address) || stateFromPin(m[1]), digits: m[3] });
        if (consignees.length >= 10) break;
    }
    if (consignees.length) {
        if (consignees.length === 1 && out.total_quantity && consignees[0].digits.startsWith(String(out.total_quantity))) {
            const rest = consignees[0].digits.slice(String(out.total_quantity).length);
            if (/^\d{1,4}$/.test(rest) && Number(rest) > 0) out.delivery_days = Number(rest);
        }
        out.consignees = consignees.map(({ digits, ...c }) => c);
        const states = [...new Set(consignees.map((c) => c.state).filter(Boolean))];
        if (states.length) out.delivery_states = states;
    }
    return out;
}

/** GeM's bid document, parsed in the reader's thread (17 Dec 2026: kept the main thread busy 0.3 s+ per bid) */
async function parseGemBidPdf(buffer) {
    const R = require('./tenderReader.service');
    if (require('worker_threads').isMainThread && R.useReaderThread()) return R.inReaderThread('parseGemBidPdf', buffer);
    return parseGemBidPdfHere(buffer);
}

async function parseGemBidPdfHere(buffer) {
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
    // (only what was found: a field the extra reading did not find keeps the value read above)
    for (const [k, v] of Object.entries(moreGemDetails(text, details))) if (v !== null && v !== undefined) details[k] = v;
    for (const k of Object.keys(details)) {
        const v = details[k];
        if (v === null || v === undefined || v === '' || /^n\/?a$/i.test(String(v)) || (Array.isArray(v) && !v.length)) delete details[k];
    }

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
        // GeM's bot check ("This question is for testing whether you are a human visitor"): never answered —
        // the background reader stops and tries again later (15 Dec 2026)
        if (/human visitor|What code is in the image/i.test(Buffer.from(res.data || '').toString('latin1').slice(0, 20000))) {
            const e = new AppError('GeM is showing its bot check (a CAPTCHA) — TenderIQ does not answer it; try again later', 503);
            e.code = 'GEM_BOT_CHECK';
            throw e;
        }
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
            // (the PDF's full text is not kept: nothing reads it, and with every GeM bid read in the background it
            // would fill the database — 15 Dec 2026)
            [idFor(docUrl), tender.id, bidLabel, docUrl, buffer.length, null]
        );
        for (const a of parsed.attachments) {
            await conn.execute(
                `INSERT INTO tender_documents (id, tender_id, file_name, file_path, file_type, storage_key, is_primary, ocr_status, created_at)
                 VALUES (?, ?, ?, ?, ?, 'source', 0, 'skipped', NOW())`,
                [idFor(a.url), tender.id, a.label.slice(0, 255), a.url, (a.type || 'file').slice(0, 50)]
            );
        }
        const docDetails = { ...parsed.details, reader_version: GEM_READER_VERSION, required_documents: parsed.required_documents, attachment_kinds: Object.fromEntries(parsed.attachments.map((a) => [a.url, a.kind])) };
        // Real values from the bid document replace earlier estimates
        // (and record that they came from GeM's bid document — amounts.service.js)
        const emdDoc = parsed.details.emd_amount ?? null, valueDoc = parsed.details.estimated_value ?? null;
        const ds = parsed.details.delivery_states || [];
        const deliveryState = ds.length === 1 ? ds[0] : null;
        await conn.execute(
            `UPDATE tenders SET doc_details = ?, docs_fetched_at = NOW(),
                    emd_amount = COALESCE(?, emd_amount),
                    emd_source = IF(? IS NULL, emd_source, 'gem_bid_document'),
                    estimated_project_cost = COALESCE(?, estimated_project_cost),
                    estimated_cost_source = IF(? IS NULL, estimated_cost_source, 'gem_bid_document'),
                    state = COALESCE(state, ?),
                    location = IF(location IS NULL OR location = '' OR location = 'India', COALESCE(?, location), location)
              WHERE id = ?`,
            // Delivery state from the consignee address (one state only — several states are listed on the page)
            [JSON.stringify(docDetails), emdDoc, emdDoc, valueDoc, valueDoc, deliveryState, deliveryState, tender.id]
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

/* ------------------------------------------------------------------ */
/*  Reading every open GeM bid's document in the background (15 Dec 2026) */
/* ------------------------------------------------------------------ */
// User's request: the bid document's details (EMD, estimated value, ePBG, turnover, experience, validity, delivery
// place, documents required …) for every GeM bid — not only those whose Documents tab someone opened.
// One bid at a time, GEM_READ_GAP_MS apart (polite: GeM shows a bot check to readers that ask too fast); a bot
// check, a refusal or a relay problem stops the run (the next run tries again); a bid that failed is skipped for a
// day. Bids read before the reader knew the newer fields (no reader_version) are read once more.
// The pause between two bids adapts (16 Dec 2026): longer after GeM showed its bot check, shorter again after a long
// clean stretch — never below GEM_READ_GAP_MS (default 6 s) / 1.5 nor above 15 s
const GEM_READ_GAP_MS = Number(process.env.GEM_READ_GAP_MS) || 6000;
let gapMs = GEM_READ_GAP_MS;
let cleanReads = 0;
// After a bot check / refusal: no GeM document is fetched (background or on opening a tender) until this time.
// The wait grows while GeM keeps refusing — 10, 20, 40, then 60 minutes — and resets after a good read.
let gemPausedUntil = 0;
let pauseMinutes = 0;
function gemBlocked(why) {
    pauseMinutes = Math.min(60, pauseMinutes ? pauseMinutes * 2 : 10);
    gemPausedUntil = Date.now() + pauseMinutes * 60 * 1000;
    gapMs = Math.min(15000, Math.round(gapMs * 1.5));
    cleanReads = 0;
    gemReadStats.paused = { why, until: new Date(gemPausedUntil).toISOString(), minutes: pauseMinutes, next_gap_ms: gapMs };
}
function gemReadOk() {
    pauseMinutes = 0;
    if (++cleanReads >= 200 && gapMs > GEM_READ_GAP_MS / 1.5) { gapMs = Math.max(Math.round(GEM_READ_GAP_MS / 1.5), Math.round(gapMs * 0.9)); cleanReads = 0; }
    delete gemReadStats.paused;
}
const isBlock = (err) => err.code === 'GEM_BOT_CHECK' || /\b(403|429)\b/.test(String(err.response ? err.response.status : err.message)) || /relay/i.test(String(err.message));

/**
 * Someone opened this GeM tender (16 Dec 2026): read its bid document now, ahead of the background queue, so the
 * page and the Tender Note show its details at once. Not while GeM is refusing (the pause above).
 */
async function readGemBidNow(tenderId) {
    if (Date.now() < gemPausedUntil || inFlight.has(tenderId)) return;
    const [[t]] = await pool.query(
        `SELECT t.id, t.reference_no, t.source_url, t.docs_fetched_at, t.doc_details, s.adapter_type
           FROM tenders t LEFT JOIN tender_sources s ON s.id = t.source_id WHERE t.id = ?`, [tenderId]);
    if (!t || t.adapter_type !== 'gem' || !/showbidDocument|showradocumentPdf/i.test(t.source_url || '')) return;
    const d = typeof t.doc_details === 'string' ? JSON.parse(t.doc_details || '{}') : (t.doc_details || {});
    if (t.docs_fetched_at && Number(d.reader_version || 0) >= GEM_READER_VERSION) return;
    const job = fetchGemDocuments(t).finally(() => inFlight.delete(t.id));
    inFlight.set(t.id, job);
    try { await job; gemReadOk(); }
    catch (err) { if (isBlock(err)) gemBlocked(err.code === 'GEM_BOT_CHECK' ? 'GeM bot check shown' : err.message); }
}
const failedBids = new Map(); // tender id → when it failed
let gemReading = false;
const gemReadStats = { last_run_at: null, read: 0, failed: 0, stopped: null };

async function readGemBidsInBackground({ limit = 90 } = {}) {
    if (gemReading) return { skipped: 'already running' };
    if (Date.now() < gemPausedUntil) return { skipped: `GeM refused — waiting until ${new Date(gemPausedUntil).toISOString()}` };
    // the free server's memory (Render, 512 MB): wait when it is already high
    const limitMb = Number(process.env.MEMORY_LIMIT_MB) || (process.env.RENDER ? 512 : 0);
    if (limitMb && process.memoryUsage().rss / 1048576 > limitMb * 0.7) return { skipped: 'memory high' };
    gemReading = true;
    const run = { read: 0, failed: 0, stopped: null };
    try {
        const [rows] = await pool.query(
            `SELECT t.id, t.reference_no, t.source_url
               FROM tenders t JOIN tender_sources s ON s.id = t.source_id
              WHERE s.adapter_type = 'gem' AND t.submission_end_date > NOW()
                AND (t.source_url LIKE '%showbidDocument%' OR t.source_url LIKE '%showradocumentPdf%')
                AND (t.docs_fetched_at IS NULL OR t.doc_details IS NULL
                     OR COALESCE(JSON_EXTRACT(t.doc_details, '$.reader_version'), 0) < ?)
              ORDER BY t.is_shortlisted DESC, t.is_priority DESC,
                       (t.docs_fetched_at IS NULL) DESC, t.submission_end_date ASC
              LIMIT ?`, [GEM_READER_VERSION, limit * 2]);
        for (const t of rows) {
            if (run.read + run.failed >= limit) break;
            if (Date.now() < gemPausedUntil) { run.stopped = run.stopped || 'GeM refused a tender opened by a user — waiting'; break; }
            const failedAt = failedBids.get(t.id);
            if (failedAt && Date.now() - failedAt < 24 * 60 * 60 * 1000) continue;
            if (inFlight.has(t.id)) continue;
            const job = fetchGemDocuments(t).finally(() => inFlight.delete(t.id));
            inFlight.set(t.id, job);
            try {
                await job;
                run.read++;
                gemReadOk();
                failedBids.delete(t.id);
            } catch (err) {
                const why = err.code || (err.response && `HTTP ${err.response.status}`) || err.message;
                if (err.code === 'GEM_BOT_CHECK' || /\b(403|429)\b/.test(String(why)) || /relay/i.test(String(err.message))) {
                    run.stopped = `stopped: ${err.code === 'GEM_BOT_CHECK' ? 'GeM bot check shown' : why}`;
                    gemBlocked(run.stopped);
                    console.log(`[GeM reader] ${run.stopped} — waits ${pauseMinutes} minutes, then tries again`);
                    break;
                }
                run.failed++;
                failedBids.set(t.id, Date.now());
                console.log(`[GeM reader] ${t.reference_no}: ${err.message}`);
            }
            await new Promise((r) => setTimeout(r, gapMs));
        }
        if (failedBids.size > 5000) failedBids.clear();
        if (run.read || run.failed || run.stopped) console.log(`[GeM reader] read ${run.read} bid document(s)${run.failed ? `, ${run.failed} could not be read` : ''}${run.stopped ? ` (${run.stopped})` : ''}`);
        return run;
    } finally {
        gemReading = false;
        Object.assign(gemReadStats, { last_run_at: new Date().toISOString(), ...run });
    }
}

/** How far the background reading has got (open GeM bids read with the current reader / all open GeM bids). */
async function gemReadProgress() {
    const [[r]] = await pool.query(
        `SELECT COUNT(*) AS open_bids,
                SUM(t.docs_fetched_at IS NOT NULL AND COALESCE(JSON_EXTRACT(t.doc_details, '$.reader_version'), 0) >= ?) AS read_bids
           FROM tenders t JOIN tender_sources s ON s.id = t.source_id
          WHERE s.adapter_type = 'gem' AND t.submission_end_date > NOW()`, [GEM_READER_VERSION]);
    return { open_bids: Number(r.open_bids) || 0, read_bids: Number(r.read_bids) || 0, gap_ms: gapMs, paused_until: gemPausedUntil > Date.now() ? new Date(gemPausedUntil).toISOString() : null, last_run: gemReadStats };
}

module.exports = { getDocumentsBundle, parseGemBidPdf, parseGemBidPdfHere, gemDocumentUrl, fixGemRaLinks, documentFile, readGemBidsInBackground, gemReadProgress, readGemBidNow };
