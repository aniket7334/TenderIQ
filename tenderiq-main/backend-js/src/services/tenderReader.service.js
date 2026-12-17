"use strict";
/**
 * Tender reader (7 Dec 2026) — fills the Tender Assessment from the tender's own documents, like the
 * company's Tender Note: key facts (label → value) and Parts A / B / C (sections, word for word).
 *
 * Nothing is invented: every value is text found in the tender's PDFs. Facts are read from the
 * schedule / bid-information tables every NIT has ("Time for Completion 6 (Six) months", "Date of
 * pre-bid meeting Nil", "Last date for seeking clarification 11/12/2026 at 15:30 hrs", …) and accepted
 * only when the value looks right (a date, a period, a percentage, an amount). Parts are copied from
 * their headed sections and laid out with the note's marks: the tender's own item numbers become
 * "A1. / B1. / C1." sub-headings, lettered items become bullets.
 *
 * Read once per tender (cached in tenders.tender_reading, JSON) when its Assessment is first opened;
 * "Read again" reads the files again. Also stores the scope result for scopeExtract (notes, scanned).
 */
const { pool } = require('../db');
const S = require('./scopeExtract.service');

const MAX_FILES = 5;
const MAX_PAGES = 300;
const inFlight = new Map();
// What the reader is doing for each tender, for the page ("Downloaded 2 of 5 files"); also the last failure
const progress = new Map();
const { isMainThread, parentPort, Worker } = require('worker_threads');
// (in the reader's own thread, progress goes to the main server, which answers the page's "Downloaded 2 of 5 files")
const setProgress = (id, p) => {
    const v = { ...(progress.get(id) || {}), state: 'reading', ...p, at: Date.now() };
    progress.set(id, v);
    if (!isMainThread && parentPort) parentPort.postMessage({ type: 'progress', id, p: v });
};

/* ZIP files of tender documents (8 Dec 2026) */
const isZip = (d) => /\.zip(?:[?#]|$)/i.test(d.file_path || '') || /\.zip\b/i.test(d.file_name || '') || /zip/i.test(d.file_type || '');
async function downloadZip(url) {
    const res = await require('axios').get(url, {
        responseType: 'arraybuffer', timeout: 240000, maxContentLength: 60 * 1024 * 1024, // (some portals send ZIPs very slowly)
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; TenderIQ document reader)', Accept: 'application/zip,application/octet-stream,*/*' },
    });
    const buf = Buffer.from(res.data);
    if (buf.slice(0, 2).toString() !== 'PK') throw new Error('not a ZIP file');
    return buf;
}
// ZIP bomb guard (security review, 14 Dec 2026): a small ZIP from a portal can unpack into gigabytes and crash the
// live server (≈340 MB of memory). Sizes come from the ZIP's own directory, checked before anything is unpacked.
const ZIP_MAX_ENTRIES = 2000;
const ZIP_MAX_PDF_BYTES = 30 * 1024 * 1024;   // one PDF inside
const ZIP_MAX_TOTAL_BYTES = 60 * 1024 * 1024; // all PDFs taken from one ZIP
const unpackedSize = (f) => Number(f && f._data && f._data.uncompressedSize) || 0;

/** The PDFs inside a ZIP: all their names, and the `max` most useful ones (tender / NIT first, no drawings) with their bytes. */
async function pdfsInZip(buf, max) {
    const zip = await require('jszip').loadAsync(buf);
    const files = Object.values(zip.files);
    if (files.length > ZIP_MAX_ENTRIES) throw new Error(`ZIP has ${files.length} entries — too many to open safely (limit ${ZIP_MAX_ENTRIES})`);
    const entries = files.filter((f) => !f.dir && /\.pdf$/i.test(f.name) && !/__MACOSX/i.test(f.name));
    const base = (f) => f.name.split('/').pop();
    const all = entries.map(base);
    const useful = entries.filter((f) => !S.SKIP.test(base(f)) && !/\bsheet\s*\d|release\b|\bdwg\b|\blayout\b/i.test(base(f)))
        .sort((a, b) => readingRank({ file_name: base(b) }) - readingRank({ file_name: base(a) }) || (/tender|nit|notice|scope|bid/i.test(base(b)) ? 1 : 0) - (/tender|nit|notice|scope|bid/i.test(base(a)) ? 1 : 0))
        .slice(0, max);
    const picked = [];
    let total = 0;
    for (const f of useful) {
        const size = unpackedSize(f);
        if (size > ZIP_MAX_PDF_BYTES) { console.log(`[Reader] skipped "${base(f)}" in a ZIP: ${Math.round(size / 1048576)} MB unpacked (limit ${ZIP_MAX_PDF_BYTES / 1048576} MB)`); continue; }
        if (total + size > ZIP_MAX_TOTAL_BYTES) { console.log(`[Reader] stopped taking PDFs from a ZIP at ${Math.round(total / 1048576)} MB (limit ${ZIP_MAX_TOTAL_BYTES / 1048576} MB)`); break; }
        const data = await f.async('nodebuffer');
        total += data.length;
        picked.push({ name: base(f), buf: data });
    }
    return { all, picked };
}

/** The reader's state for a tender: { state: 'reading' | 'failed' | 'idle', step, done, total, error } */
function readStatus(tenderId) {
    if (inFlight.has(`${tenderId}#quick`)) return { state: 'reading', ...(progress.get(tenderId) || {}) };
    // the full read in the background: the page already has the quick reading — "finishing"
    if (inFlight.has(tenderId)) return { state: 'finishing', ...(progress.get(tenderId) || {}) };
    const p = progress.get(tenderId);
    if (p && p.state === 'failed' && Date.now() - p.at < 10 * 60 * 1000) return p;
    return { state: 'idle' };
}

/*
 * Reading ahead: when someone opens a tender, its documents are read in the background, one tender
 * at a time (the server's memory), so the Assessment page has everything when it is opened.
 */
const queue = [];
let queueBusy = false;
async function readAhead(tenderId, { first = false } = {}) {
    if (!tenderId || inFlight.has(tenderId)) return;
    // a tender someone just opened goes to the front of the queue (16 Dec 2026)
    if (queue.includes(tenderId)) { if (first) { queue.splice(queue.indexOf(tenderId), 1); queue.unshift(tenderId); } return; }
    if (queue.length > 40 && !first) return;
    try {
        await ensureColumn();
        const [[t]] = await pool.query('SELECT tender_reading FROM tenders WHERE id = ?', [tenderId]);
        if (!t || isCurrent(t.tender_reading)) return;
    } catch { return; }
    if (first) queue.unshift(tenderId); else queue.push(tenderId);
    if (queueBusy) return;
    queueBusy = true;
    try {
        while (queue.length) {
            const id = queue.shift();
            await readTender(id).catch((e) => console.log(`[Reader] read ahead ${id}: ${e.message}`));
        }
    } finally { queueBusy = false; }
}

/**
 * Reading before anyone asks (every 10 minutes): open tenders with PDF files that have no full
 * reading yet — starred first, then those with an assessment sheet, priority tenders, and the ones
 * closing soonest. A few per run, one at a time, so the small server is never overloaded.
 */
async function warmUp({ limit = 3 } = {}) {
    if (queueBusy || queue.length) return 0;
    await ensureColumn();
    const ocrOn = await require('./appSettings.service').isOn('ocr_enabled'); // (also fills the switch's cache)
    // Every portal (15 Dec 2026): after starred, assessed and priority tenders, those not from GeM come first — GeM
    // bids already get their key facts from the bid document read in the background (tenderDocuments.service.js);
    // other portals' tenders have only what this reader finds in their files
    const [rows] = await pool.query(
        `SELECT t.id FROM tenders t LEFT JOIN tender_sources s ON s.id = t.source_id
          WHERE t.submission_end_date > NOW()
            AND (t.tender_reading IS NULL OR JSON_EXTRACT(t.tender_reading, '$.partial') IS NOT NULL
                 OR COALESCE(JSON_EXTRACT(t.tender_reading, '$.version'), 1) < ?
                 OR (JSON_EXTRACT(t.tender_reading, '$.incomplete') IS NOT NULL AND COALESCE(JSON_EXTRACT(t.tender_reading, '$.attempts'), 1) < 3)
                 OR (? AND JSON_EXTRACT(t.tender_reading, '$.ocr_off') = true))
            AND EXISTS (SELECT 1 FROM tender_documents d WHERE d.tender_id = t.id AND (d.file_path LIKE '%.pdf%' OR d.file_type LIKE '%pdf%' OR d.file_path LIKE '%upload_nas%' OR d.file_path LIKE '%showbidDocument%'))
          ORDER BY t.is_shortlisted DESC,
                   EXISTS (SELECT 1 FROM tender_assessments a WHERE a.tender_id = t.id) DESC,
                   t.is_priority DESC, (COALESCE(s.adapter_type, '') <> 'gem') DESC, t.submission_end_date ASC
          LIMIT ?`, [READER_VERSION, ocrOn ? 1 : 0, limit]);
    for (const r of rows) readAhead(r.id).catch(() => {});
    return rows.length;
}

let ready = null;
function ensureColumn() {
    if (!ready) {
        ready = (async () => {
            await S.ensureColumn();
            const [cols] = await pool.query(
                "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tenders' AND COLUMN_NAME = 'tender_reading'");
            if (!cols.length) await pool.query('ALTER TABLE tenders ADD COLUMN tender_reading MEDIUMTEXT NULL');
        })().catch((e) => { ready = null; throw e; });
    }
    return ready;
}

/* ------------------------------------------------------------------ */
/*  Key facts: label → value                                           */
/* ------------------------------------------------------------------ */

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const DATE = /\b\d{1,2}\s*[./-]\s*\d{1,2}\s*[./-]\s*\d{2,4}\b|\b\d{1,2}(?:st|nd|rd|th)?[\s-]+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s,.-]+\d{4}\b/i;
const TIME = /\b(?:at|@|upto|up to|after|till|by)?\s*\d{1,2}[:.]\d{2}\s*(?:hrs?\.?|hours|am|pm|a\.m\.|p\.m\.)?/i;
const PERIOD = /\b\d+(?:\.\d+)?\s*(?:\([a-z -]+\)\s*)?(?:calendar\s+|working\s+)?(?:days?|months?|years?|weeks?)\b|\((?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|eighteen|twenty[- ]four|thirty[- ]six)\)\s*(?:months?|years?)|\(\d{1,3}\)\s*(?:calendar\s+)?(?:days?|months?|years?)\b/i;
const NIL = /^(?:nil|na|n\/a|not applicable|no pre-?bid|none)\b/i;
const MONEY = /(?:rs\.?|inr|₹)\s*[\d,]+(?:\.\d+)?(?:\s*(?:lakhs?|lacs?|crores?|cr))?/i;

// Facts and their labels. kind decides what a valid value looks like and how much of it to keep.
const FACTS = {
    contract_period: { kind: 'period', labels: [
        /time\s*(?:allowed\s*)?for\s*completion(?:\s*of\s*(?:the\s*)?work)?/i, /completion\s*period(?:\s*\/\s*duration)?/i,
        /period\s*of\s*(?:completion|contract|work)(?:\s*\(days\))?/i, /contract\s*period/i, /duration\s*of\s*(?:the\s*)?(?:contract|work)/i,
        /delivery\s*period/i, /period\s*of\s*delivery/i] },
    prebid: { kind: 'dateOrNil', long: true, labels: [
        /(?:date\s*(?:&|and)?\s*(?:time\s*)?(?:of|for)\s*)?pre[\s-]*bid\s*(?:meeting|conference)(?:\s*date)?/i] },
    prebid_queries: { kind: 'date', labels: [
        /last\s*date\s*(?:and\s*time\s*)?(?:for|of)\s*(?:seeking\s*|receipt\s*of\s*|submission\s*of\s*|raising\s*)?(?:clarifications?|quer(?:y|ies))/i,
        /(?:clarification|quer(?:y|ies))\s*end\s*date/i] },
    bid_opening: { kind: 'date', labels: [
        /(?:date\s*(?:&|and)?\s*time\s*(?:of|for)\s*)?(?:the\s*)?(?:technical\s*bids?\s*|techno[\s-]*commercial\s*bids?\s*|e-?tender\s*|bids?\s*|tender\s*)opening(?:\s*date)?/i,
        /date\s*(?:&|and)?\s*(?:time\s*)?(?:of|for)\s*opening(?:\s*of\s*(?:the\s*)?(?:single\s*bids?\s*)?(?:e-?tender|bids?|tenders?|technical\s*bids?))?/i] },
    offer_validity: { kind: 'period', labels: [
        /(?:bid|tender|offer)\s*validity(?:\s*\(days\))?/i, /validity\s*(?:period\s*)?of\s*(?:the\s*)?(?:tender|bid|offer)s?/i] },
    performance_guarantee: { kind: 'percent', labels: [
        /performance\s*(?:bank\s*)?(?:guarantee|security)(?:\s*deposit)?(?:\s*\(\s*pbg\s*\))?/i] },
    emd: { kind: 'money', long: true, labels: [/earnest\s*money\s*deposit(?:\s*\(\s*emd\s*\))?/i] },
    tender_fee: { kind: 'money', labels: [/cost\s*of\s*(?:the\s*)?tender\s*(?:documents?|forms?)/i, /tender\s*(?:document\s*)?fee/i, /cost\s*of\s*(?:the\s*)?bid\s*documents?/i] },
    estimated_value: { kind: 'money', labels: [/estimated\s*(?:amount|cost|value)(?:\s*put\s*to\s*tender)?(?:\s*of\s*(?:the\s*)?work)?/i, /tender\s*value/i] },
};

const LABELISH = /^(?:\(?[ivx]{1,4}[.)]|\d{1,2}[.)]?|[a-z][.)])?\s*(?:date|last date|time|period|validity|earnest|emd|cost of|estimated|performance|place|venue|bid|tender|pre[\s-]?bid|completion)\b/i;

function valueOk(kind, v) {
    if (!v || v.length < 2) return false;
    if (kind === 'period') return PERIOD.test(v);
    if (kind === 'date') return DATE.test(v);
    if (kind === 'dateOrNil') return DATE.test(v) || NIL.test(v);
    if (kind === 'percent') return /\d+(?:\.\d+)?\s*%/.test(v);
    if (kind === 'money') return MONEY.test(v);
    return true;
}

/** Keep the useful part of a value: the date + time (and place), the period, the % sentence … */
/** The value up to the end of its sentence (max n characters), at a word boundary. */
const ABBREV = /(?:^|\s|\()(?:rs|no|nos|viz|etc|e\.g|i\.e|sq|mm|hrs?|dt|ltd|pvt|co|st|govt|dept|approx|min|max|a\/c|ref|sl|cl|para|vol|incl|excl|w\.e\.f|m\/s|dy|asst|addl|jt|smt|shri|dr|mr|ms|capt)$/i;
function sentence(v, n) {
    // the first full stop that ends a sentence (not "Rs.", "i.e.", "No." …)
    let end = -1;
    const re = /(?<=[a-z0-9)\]%])\.(?:\s|$)/gi;
    let m;
    while ((m = re.exec(v))) { if (!ABBREV.test(v.slice(Math.max(0, m.index - 6), m.index + 1).replace(/\.$/, ''))) { end = m.index; break; } }
    let out = end > 0 && end < n ? v.slice(0, end + 1) : v.slice(0, n);
    if (out.length === n && v.length > n) out = `${out.replace(/\s+\S*$/, '')} …`;
    return out;
}

function trimValue(kind, v, labelText, long) {
    v = clean(v).replace(/^[\s:.\-–=)|/\]]+/, '')
        .replace(/^(?:\/?\s*(?:security\s+deposit|bank\s+guarantee|guarantee|bid\s+security|\(emd\))\s*[:=/]*\s*)+/i, '')
        .replace(/^(?:is|shall\s+be|will\s+be|of)\s+/i, '').replace(/^[\s:=]+/, '')
        .replace(/^\d{1,3}(?:\.\d{1,2})+\s+(?=[A-Z])/, ''); // no "11.1 " clause number in front
    if (/\(days\)/i.test(labelText) && /^\d+/.test(v)) return `${v.match(/^\d+/)[0]} days`;
    if (kind === 'period') return sentence(v, 140);
    if (kind === 'date' || (kind === 'dateOrNil' && DATE.test(v))) {
        const d = v.match(DATE);
        const after = v.slice(v.indexOf(d[0]) + d[0].length);
        const t = after.match(TIME);
        let out = d[0] + (t && after.indexOf(t[0]) < 12 ? ` ${clean(t[0])}` : '');
        if (long) {
            const rest = clean(after.slice(t && after.indexOf(t[0]) < 12 ? after.indexOf(t[0]) + t[0].length : 0)).replace(/^[\s,.;:-]+/, '');
            if (rest) out += ` ${sentence(rest, 120)}`;
        }
        return clean(out).replace(/\s+(\d{1,2}\s*[A-Z][a-z]+\s)$/, '');
    }
    if (kind === 'dateOrNil') return v.match(NIL)[0].replace(/^./, (c) => c.toUpperCase());
    if (kind === 'percent') {
        // the sentence that states the percentage
        const parts = v.split(/(?<=[a-z0-9)%]\.)\s+(?=[A-Z0-9])/);
        const s = (parts.find((x) => /\d+(?:\.\d+)?\s*%/.test(x)) || v).replace(/^\d{1,3}(?:\.\d{1,2})+\s+/, '').replace(/^[a-z][^.:]{0,60}:\s*/, ''); // no "37.1 " clause number, no "and No-Dues Certificate:" heading tail
        const at = s.search(/\d+(?:\.\d+)?\s*%/);
        // a long sentence whose % comes late: the words around the % (… equal to 5% of the contract value …)
        if (at > 140) {
            // from the words just before the % ("amount equivalent to 5% of the Contract price …")
            const head = s.slice(0, at);
            const from = Math.max(head.lastIndexOf(' for '), head.lastIndexOf(', '), head.lastIndexOf(' of '), at - 45);
            const out = sentence(s.slice(s.indexOf(' ', from) + 1).replace(/^(?:for|of)\s+/i, ''), 120);
            return `… ${out}${/[.…]$/.test(out) ? '' : ' …'}`;
        }
        return sentence(s, 170);
    }
    // (the amount in words — "(Rupees Forty five Thousand … only)" — is left out: the figure is there)
    if (kind === 'money') return long ? sentence(v.slice(v.search(MONEY)).replace(/\(\s*rupees[^)]*(?:\)|$)/i, '').replace(/\s{2,}/g, ' ').trim(), 240) : v.match(MONEY)[0];
    return v.slice(0, 160);
}

function readFact(lines, spec) {
    for (let i = 0; i < lines.length; i++) {
        const raw = clean(lines[i]);
        if (!raw || raw.length > 260) continue;
        for (const re of spec.labels) {
            const m = raw.match(re);
            if (!m) continue;
            // the label starts the line (only an item number before it): a table row, not running text
            const pre = raw.slice(0, m.index);
            if (pre.length > 8 || /[a-z]{3,}/i.test(pre.replace(/^\(?[ivx]+[.)]/i, ''))) continue;
            let val = raw.slice(m.index + m[0].length);
            // keep reading the next lines until the value is complete (long values: to the end of the sentence)
            const done = (x) => valueOk(spec.kind, clean(x)) && clean(x).length > 12
                && (!(spec.long || spec.kind === 'period') || /\.\s*$/.test(clean(x)) || clean(x).length > 200);
            for (let j = i + 1; j <= i + 5 && j < lines.length && !done(val); j++) {
                const nx = clean(lines[j]);
                if (!nx || S.isNoise(nx)) continue;
                // the next row of the table ("6 Downloading of …", "v) Time for …", "Q Contract …")
                // (a continuation line starts in lower case: "date of opening of …"; a new row starts with a capital or a number)
                if (valueOk(spec.kind, clean(val)) && /^[A-Z0-9(]/.test(nx) && (LABELISH.test(nx) || /^(?:\d{1,2}|[ivx]{1,4}|[A-Z])[.)]?\s+[A-Z]/.test(nx))) break;
                val += ` ${nx}`;
            }
            // a row number or letter that was printed on the same line as the value, or the next row
            // ("… /- iii) GeM Portal processing fee")
            val = clean(val).replace(/\s+(?:\d{1,2}\s+[A-Z][a-z]+\b.*|\d{1,2}\.?|[A-Z])$/, '')
                .replace(/\s+\(?(?:[ivx]{1,4}|[a-h])\)\s+[A-Z][\s\S]*$/, '');
            if (!valueOk(spec.kind, val)) continue;
            const out = trimValue(spec.kind, val, m[0], spec.long);
            if (out && out.length >= 2) return out;
        }
    }
    return null;
}

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const PHONE = /(?:phone|tel(?:ephone)?|mobile|mob|ph|fax|contact(?:\s*no)?)\.?\s*(?:no\.?)?\s*[:.-]?\s*\+?[\d][\d\s,/-]{7,}/i;
const DESIGNATION = /\b(?:engineer|officer|manager|director|superintendent|secretary|chairman|deputy|dy\.|chief|general|head|in[\s-]?charge|controller|commandant|capt\.|shri|smt\.|mr\.|ms\.)\b/i;

/** Contact lines (name / designation · phone · e-mail), not the Integrity Pact monitors. */
function readContacts(lines) {
    // Lines with a phone number or e-mail, grouped when they are within 3 lines of each other
    // (an office's Phone / Fax / Email block), with the name / designation line above the block
    const hits = [];
    let skipUntil = -1;
    for (let i = 0; i < Math.min(lines.length, 2500); i++) {
        const raw = clean(lines[i]);
        if (/independent\s+external\s+monitor|\bIEMs?\b|integrity\s+pact|central\s+vigilance/i.test(raw)) skipUntil = i + 14;
        if (i <= skipUntil || !raw) continue;
        if (!(EMAIL.test(raw) || PHONE.test(raw))) continue;
        // a sentence that only mentions an address ("Any queries to be forwarded to x@y in writing on or before …"),
        // not a contact line
        const words = raw.replace(new RegExp(EMAIL.source, 'g'), ' ').split(/\s+/).filter((w) => /[a-z]{2,}/i.test(w));
        if (!PHONE.test(raw) && words.length >= 5 && /\b(?:shall|should|will|may|forwarded|submitted|send|sent|writing|before|clarifications?|quer(?:y|ies)|any|the)\b/i.test(raw)
            && !/^\s*(?:e-?mail|email\s*id|contact|name|officer)\b/i.test(raw)) continue;
        // not the e-procurement website's helpdesk / service providers
        if (/cvc\.gov|vigilance|help\s*desk|support|cppp|nic\.in|gem\.gov|@gem|@nic|nprocure|gnvfc|airtel|reliance|toll[\s-]*free|customer\s*care|e-?procurement\s+(?:cell|system)/i.test(raw)) continue;
        hits.push(i);
    }
    const blocks = [];
    for (const i of hits) {
        const last = blocks[blocks.length - 1];
        if (last && i - last[last.length - 1] <= 3) last.push(i); else blocks.push([i]);
    }
    const out = [];
    for (const b of blocks) {
        // the name / office line just above the block (up to 4 lines up, past an address:
        // "Shri. P. Srihari, Manger (IT)," / "Project Office Haldia")
        let head = [];
        for (let k = b[0] - 1; k >= Math.max(0, b[0] - 4); k--) {
            const prev = clean(lines[k] || '');
            if (!prev || EMAIL.test(prev) || PHONE.test(prev) || prev.length >= 90) break;
            if (DESIGNATION.test(prev) || /\bmanger\b|\bproject\s+office\b|^(?:shri|smt|mr|ms|dr)\.?\s/i.test(prev)) { head = [prev.replace(/,\s*$/, '')]; break; }
            if (/[.:]$/.test(prev) && prev.split(/\s+/).length > 6) break; // a sentence: no name above
        }
        // A letterhead printed in two columns ("Phone : 0484-…      Chief Engineer's Office,"): the right
        // column is the office / address — it goes first, the phone / fax / e-mail after it
        const office = [];
        const left = [];
        for (let k = b[0]; k <= b[b.length - 1]; k++) {
            const raw = String(lines[k] || '').replace(/\r/g, '');
            if (!raw.trim()) continue;
            // the wide gap between the two columns (not the "Fax   :" spacing inside the left one)
            const cols = raw.trim().match(/^(.*\S)\s{6,}(\S.*)$/);
            let [l, r] = cols ? [cols[1], cols[2]] : [raw, ''];
            if (!r && PHONE.test(l)) { const m = clean(l).match(/^(.*?\d)\s+((?:[A-Z][\w’'.()-]*,?\s*){1,6})$/); if (m) [l, r] = [m[1], m[2]]; }
            if (r && !EMAIL.test(r) && !PHONE.test(r) && /[A-Za-z]{3,}/.test(r)) office.push(clean(r).replace(/[,.]\s*$/, ''));
            else if (r) l = `${l} ${r}`;
            if (clean(l)) left.push(clean(l));
        }
        const officeLine = office.length ? [office.join(', ')] : [];
        // (a line whose e-mails are all already in the block adds nothing)
        const seenMail = new Set();
        const parts = [...head, ...officeLine, ...(office.length ? left : b.map((i) => clean(lines[i]))).map((x) => x.slice(0, 150))].filter((x, k, a) => a.indexOf(x) === k).filter((x) => {
            const mails = (x.match(new RegExp(EMAIL.source, 'g')) || []).map((m) => m.toLowerCase());
            const isNew = !mails.length || mails.some((m) => !seenMail.has(m)) || PHONE.test(x);
            mails.forEach((m) => seenMail.add(m));
            return isNew;
        });
        // an "Email: …" piece repeated on a later line goes
        const firstMail = new Map();
        parts.forEach((x, k) => (x.match(new RegExp(EMAIL.source, 'g')) || []).forEach((m) => { if (!firstMail.has(m.toLowerCase())) firstMail.set(m.toLowerCase(), k); }));
        for (let k = 0; k < parts.length; k++) {
            parts[k] = parts[k].replace(/\s*(?:·\s*)?e-?mail\s*(?:id)?\s*:?\s*([\w.+-]+@[\w.-]+(?:\s*[;,]\s*[\w.+-]+@[\w.-]+)*)/gi, (seg, list) => {
                const ms = list.split(/\s*[;,]\s*/).map((m) => m.toLowerCase());
                return ms.every((m) => firstMail.get(m) < k) ? '' : seg;
            }).trim();
        }
        // e-mails already given in an earlier block are not repeated
        const before = new Set(out.join(' ').toLowerCase().match(new RegExp(EMAIL.source, 'g')) || []);
        const text = parts.join(' · ')
            .replace(/\s*(?:·\s*)?e-?mail\s*(?:id)?\s*:?\s*([\w.+-]+@[\w.-]+(?:\s*[;,]\s*[\w.+-]+@[\w.-]+)*)/gi,
                (seg, list) => (list.split(/\s*[;,]\s*/).every((m) => before.has(m.toLowerCase())) ? '' : seg))
            .replace(/^\s*·\s*|\s*·\s*$/g, '').trim();
        if (text && !out.includes(text)) out.push(text.slice(0, 260));
        if (out.length >= 3) break;
    }
    return out.length ? out.join('\n') : null;
}

function readBidding(text) {
    const t = text.slice(0, 400000);
    const parts = [];
    if (/\bglobal\s+tender|\binternational\s+competitive\s+bid/i.test(t)) parts.push('Global tender');
    if (/\be-?tender|\be-?procurement|online\s+bid/i.test(t)) parts.push('E-tender');
    const stage = t.match(/single\s+stage\s*(?:-|–)?\s*(?:two|2)\s*(?:part|cover|packet|envelope|bid)s?|two\s*(?:part|cover|packet|envelope|bid)\s+(?:system|bidding|procedure)|single\s*(?:cover|bid|packet)\s+(?:system|bidding|tender)|two\s+packet\s+bid/i);
    if (stage) parts.push(clean(stage[0]).replace(/^./, (c) => c.toUpperCase()));
    const cons = t.match(/[^.]{0,80}\b(?:consortium|joint\s+venture|\bJV\b)[^.]{0,80}\b(?:not\s+(?:be\s+)?(?:permitted|allowed|eligible|accepted|considered)|permitted|allowed|eligible|accepted)\b/i);
    // "no Joint Venture / Consortium will be permitted", "single entity only" → not permitted
    if (cons) parts.push(/\b(?:not|no|nor)\b|single\s+entity\s+only/i.test(cons[0]) ? 'Consortium / JV not permitted' : 'Consortium / JV permitted');
    return parts.length ? [...new Set(parts)].join(' · ') : null;
}

function readPortals(text) {
    const urls = (text.slice(0, 400000).match(/https?:\/\/[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\s)>"',;]*)?/gi) || [])
        .map((u) => u.replace(/[.]+$/, ''))
        .filter((u) => !/cvc\.gov|mail\.|google|facebook|youtube|twitter|w3\.org|adobe|microsoft/i.test(u));
    const hosts = new Map();
    for (const u of urls) { const h = u.replace(/^https?:\/\//i, '').split('/')[0].toLowerCase(); if (!hosts.has(h)) hosts.set(h, u); }
    // only tender portals and government / port websites — not standards or product links in the specification
    const portal = (u) => /eprocure|etender|tender|gem\.gov|mstcecommerce|ireps|\.gov\.in|\.nic\.in|port|shipping/i.test(u.replace(/^https?:\/\//i, '').split('/')[0]);
    return [...hosts.values()].filter(portal).slice(0, 3);
}

/* ------------------------------------------------------------------ */
/*  Parts A / B / C: sections, laid out like the note                  */
/* ------------------------------------------------------------------ */

// (16 Dec 2026: also a lettered item mark in front — "(a) Scope of Work :")
const H = (words) => new RegExp(`^(?:(\\d+(?:\\.\\d+)*)\\s*[.)]?\\s*|\\(?[ivx]{1,4}\\)\\s*|\\(?[a-h]\\)\\s*|[A-Z][.)]\\s+)?(?:${words})\\b(.*)$`, 'i');
const SCOPE_STRICT_H = H('(?:the\\s+)?(?:(?:brief|detailed|detail|general|overall|broad|technical|proposed)\\s*)?scope\\s*of\\s*(?:the\\s*)?(?:work|works|supply|services|contract|assignment|job|consultancy)s?');
const SCOPE_H = H('(?:the\\s+)?(?:(?:brief|detailed|detail|general|overall|broad|technical|proposed)\\s*)?scope\\s*of\\s*(?:the\\s*)?(?:work|works|supply|services|contract|assignment|job|consultancy)s?|this\\s+work\\s+(?:essentially\\s+)?comprises(?:\\s+of)?(?:\\s+the\\s+following)?|(?:brief\\s*)?description\\s*of\\s*(?:the\\s*)?(?:works?|services?|assignment|job)|nature\\s*of\\s*(?:the\\s*)?work|(?:brief\\s*)?work\\s*description|schedule\\s*of\\s*requirements?|terms\\s*of\\s*reference|details\\s*of\\s*(?:the\\s*)?work');
// (16 Dec 2026: + "Brief Work Description", "Schedule of Requirements", "Terms of Reference", "Details of work" — used only when
// the tender has no real "Scope of Work" heading)
const SITE_H = H('site\\s+conditions?|site\\s+information|(?:location|details)\\s+of\\s+(?:the\\s+)?site');
const QUAL_H = H('(?:minimum\\s+)?(?:pre[\\s-]*)?(?:qualification|qualifying|eligibility)\\s+(?:criteria|requirements?|conditions)(?:\\s+(?:of|for)\\s+(?:the\\s+)?(?:bidders?|tenderers?))?(?:\\s*\\((?:mqc|pqc|mec|pqr|qr)\\))?|minimum\\s+eligibility\\s+criteria|eligibility\\s+criteria');
const COMMERCIAL = [
    // (only headings about the terms of payment — not "Payment for variations", "Payment of insurance premia")
    ['Payment terms', H('(?:terms\\s+(?:and\\s+conditions\\s+)?of\\s+payments?|payment\\s+terms|mode\\s+of\\s+payments?|payment\\s+(?:schedule|conditions|procedure)|schedule\\s+of\\s+payments?|billing\\s+and\\s+payments?|payments?\\s*(?:,|&|and)\\s*(?:deductions?|price\\s+variation))'), 'payment'],
    ['Liquidated damages / penalty', H('(?:liquidated\\s+damages?|penalty(?:\\s+clause)?|penalties)'), 'penalty'],
    ['Incentive / disincentive', H('(?:incentives?|disincentives?|bonus)'), 'penalty'],
    // (a heading only — not "1.3 Compensation Events are those defined in Clause 44" in a definitions list)
    ['Compensation', H('(?:compensation(?:\\s+events?)?(?:\\s+for\\s+[a-z ]{3,40})?(?=\\s*[:.\\-–]?\\s*$))'), 'compensation'],
    ['Price variation', H('(?:price\\s+(?:variation|adjustment|escalation)|escalation)'), 'price'],
    ['Performance security', H('(?:performance\\s+(?:bank\\s+)?(?:guarantee|security)(?:\\s+deposit)?|security\\s+deposit)'), 'security'],
    ['Defect liability', H('(?:defects?\\s+liability(?:\\s+period)?|warranty(?:\\s+period)?|guarantee\\s+period)'), 'security'],
];

/**
 * The tender's own numbering → the note's marks: short top-level items become "A1. …" sub-headings,
 * lettered / roman sub-items become bullets; a numbered clause "24.2 Text…" becomes "A2. Clause 24.2"
 * over its text. Everything else is kept as written.
 */
function shape(text, letter, startAt = 1) {
    let n = startAt - 1;
    const out = [];
    // Which items are the top level? Whatever comes first: numbered ((i), (1), 1.) or lettered (a), b)).
    // The other kind are sub-points → bullets.
    const firstNum = String(text).search(/^\s*\(?(?:[ivx]{1,4}|\d{1,2})[.)]\s+\S/im);
    const firstLet = String(text).search(/^\s*\(?[a-h][.)]\s+\S/im);
    const hasNumbered = firstNum >= 0 && (firstLet < 0 || firstNum < firstLet);
    const lettersTop = firstLet >= 0 && !hasNumbered;
    // A list printed in one paragraph ("… as below: i. Electrical wiring … ii. SITC of …") → one item per line
    const lines = [];
    // Symbol-font bullets ( etc., private-use characters in the PDF's text) → "• " on a new line
    text = String(text).replace(/\s*[-]\s*/g, '\n• ');
    for (const raw of String(text).split('\n')) {
        // an item table's rows ("1 | SOAP LUX … | 12140", scopeExtract.service.js) stay as they are
        if (raw.includes(' | ')) { lines.push(raw); continue; }
        const marks =raw.match(/(?:^|\s)\(?(?:[ivx]{1,4}|[a-h]|\d{1,2})[.)]\s+(?=[A-Z])/g) || [];
        // clauses printed in one paragraph ("… 1.2 Ambulances should … 1.3 Ambulances …")
        const clauses = raw.match(/(?:^|[.;:]\s+)\d{1,2}\.\d{1,2}\s+(?=[A-Z])/g) || [];
        if (clauses.length >= 2) lines.push(...raw.split(/(?<=[.;:])\s+(?=\d{1,2}\.\d{1,2}\s+[A-Z])/));
        else if (marks.length >= 2) lines.push(...raw.split(/\s(?=\(?(?:[ivx]{1,4}|[a-h]|\d{1,2})[.)]\s+[A-Z])/));
        else lines.push(raw);
    }
    for (const raw of lines) {
        // the issuing officer's signature ("Sd/- CHIEF MECHANICAL ENGINEER") ends the notice
        if (/^\s*sd\s*\/?\s*-?\s*[A-Z(]/i.test(raw) && /^\s*sd\b/i.test(raw)) break;
        // page footers / signature lines inside the section
        if (/^\s*(?:signature\s+of\s+(?:the\s+)?(?:tenderer|bidder|contractor)|seal\s+(?:and|&)\s+signature|page\s+\d+)/i.test(raw)) continue;
        const l = raw.trim();
        if (!l) { out.push(''); continue; }
        if (l.includes(' | ')) { out.push(l); continue; }
        let m;
        // a short title (no sentence end, no amounts) is a sub-heading; a requirement line is a bullet
        const titleLike = (s, words) => !/[.;,]$/.test(s) && s.split(' ').length <= words && !/\d{3,}|rs\.?\s*\d|₹|\(or\)/i.test(s);
        if (lettersTop && (m = l.match(/^\(?([a-h])[.)]\s+(.{3,70})$/i)) && titleLike(m[2], 8)) { n++; out.push(`${letter}${n}. ${m[2]}`); continue; }
        if (!lettersTop && (m = l.match(/^\(?(\d{1,2})[.)]\s+(.{3,100})$/)) && titleLike(m[2], 12)) { n++; out.push(`${letter}${n}. ${m[2]}`); continue; }
        if ((m = l.match(/^(\d{1,3}\.\d{1,2}(?:\.\d{1,2})?)\s+(.+)$/)) && m[2].length > 40) { n++; out.push(`${letter}${n}. Clause ${m[1]}`, m[2]); continue; }
        if ((m = l.match(/^(\d{1,3}\.\d{1,2})\s+(.{3,90})$/))) { n++; out.push(`${letter}${n}. ${m[2].replace(/[:\s]+$/, '')} — Clause ${m[1]}`); continue; }
        // "i) From Coastal to Foreign trade" right under a numbered list item ("7 Conversion of vessel.") is part of that item
        const prevOut = out.length ? out[out.length - 1] : '';
        if ((m = l.match(/^\(?([ivx]{1,4})\)\s+(.+)$/i)) && /^\d{1,2}\s+\S/.test(prevOut)) {
            const base = /\s[ivx]{1,4}\)\s/i.test(prevOut) ? `${prevOut};` : `${prevOut.replace(/[.:;]\s*$/, '')}:`;
            out[out.length - 1] = `${base} ${m[1]}) ${m[2].replace(/[.;]\s*$/, '')}`;
            continue;
        }
        if (!lettersTop && (m = l.match(/^\(?([ivx]{1,4})\)\s+(.{3,100})$/i)) && titleLike(m[2], 10) && m[1].length <= 3) { n++; out.push(`${letter}${n}. ${m[2]}`); continue; }
        // "a) Experience" (a short title) → sub-heading, like "B1. Similar work experience" in the note
        if (!hasNumbered && (m = l.match(/^\(?([a-h])[.)]\s+(.{3,60})$/i)) && !/[.;,]$/.test(m[2]) && m[2].split(' ').length <= 6) { n++; out.push(`${letter}${n}. ${m[2]}`); continue; }
        if ((m = l.match(/^\(?([a-z]|[ivx]{1,4})[.)]\s+(.+)$/i))) { out.push(`• ${m[2]}`); continue; }
        // running page headers ("Section-I 8", "Annexure-II 4")
        if (/^(?:section|annexure|appendix)[\s-]*[ivx\d]+\s*\d*$/i.test(l)) continue;
        out.push(l);
    }
    return { text: out.filter((l) => !/^•\s*$/.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim(), count: n };
}

// qualExtra: text read for the qualification criteria only (GeM's bid document), never for the scope or terms
function sectionsFrom(files, { qualExtra = '' } = {}) {
    const find = (heading, start, maxChars, prefer) => {
        const order = prefer ? [...files].sort((a, b) => prefer(b) - prefer(a)) : files;
        for (const f of order) {
            const sec = S.findSection(f.text, { heading, start, maxChars });
            if (sec) return { ...sec, file: f };
        }
        return null;
    };
    const parts = {};
    // A — scope (+ site conditions)
    // A real "Scope of work" heading first; "Description of the works" / "Nature of work" only when there is
    // none (Deendayal's bid form starts "Description of the works: …" long before clause 5.12 "SCOPE OF WORK")
    const preferScope = (f) => (/scope|sow/i.test(f.name) ? 3 : /technical/i.test(f.name) ? 2 : 1);
    // (16 Dec 2026: up to 40,000 characters, was 5,000 — a scope file's job list runs over many pages)
    const scope = find(SCOPE_STRICT_H, /^[A-Z]/, 40000, preferScope) || find(SCOPE_H, /^[A-Z]/, 40000, preferScope);
    if (scope) {
        const a = shape(scope.text, 'A');
        parts.scope = { text: a.text, file_name: scope.file.name, file_url: scope.file.url, heading: scope.heading, truncated: scope.truncated, ...(scope.file.ocr ? { ocr: true } : {}) };
    }
    // A — site conditions: a field of its own (like A7 in the note)
    const site = find(SITE_H, /^[A-Z]/, 1500);
    // (kept as "S1. Clause 3.1" + text: the Word / PDF prints it as a Clause | Details table, like A7 in the note)
    if (site) parts.site = { text: `Source: ${site.file.name}, “${site.heading.replace(/[:\s]+$/, '').slice(0, 70)}”.\n${shape(site.text, 'S', 1).text}` };
    // B — qualification criteria: the full section, and sorted like the note (B1 consortium, B2 similar work …)
    const qual = find(QUAL_H, /^[A-Z]/, 6000, (f) => (/nit|notice|tender document/i.test(f.name) ? 2 : 1));
    const allText = [...files.map((f) => f.text), qualExtra].filter(Boolean).join('\n').slice(0, 600000);
    if (qual) {
        parts.qualification = { text: `Source: the tender's “${qual.file.name}”, section “${qual.heading.replace(/[:\s]+$/, '')}”.\n${shape(qual.text, 'B').text}`, file_name: qual.file.name };
    }
    // (the section's own number — "11. PRE-QUALIFICATION CRITERIA" → 11 — for criteria printed without one)
    const qualNum = qual ? ((qual.heading.match(/^\s*(\d{1,2}(?:\.\d{1,2}){0,2})[.)]?\s/) || [])[1] || null) : null;
    parts.qual = sortQualification(qual ? qual.text : '', allText, qual ? `${qual.file.name}, “${qual.heading.replace(/[:\s]+$/, '').slice(0, 70)}”` : null, qualNum);
    if (!qual && parts.qual.experience && !parts.qual.source) {
        // (no qualification section: say where the experience clause was found)
        const probe = /(?:three|two|one)\s+similar\s+completed/i;
        const f = files.find((x) => probe.test(clean(x.text)));
        parts.qual.source = f ? f.name : qualExtra && probe.test(clean(qualExtra)) ? 'GeM bid document, “Past Experience of Similar Services”' : null;
    }
    // C — commercial mechanism, each kind on its own (payment, penalty / incentive, price variation, security)
    const blocks = [];
    const byKind = {};
    let c = 0;
    for (const [title, heading, kind] of COMMERCIAL) {
        const sec = find(heading, /^[A-Z]/, 1100);
        if (!sec || blocks.some((b) => b.includes(sec.text.slice(0, 60)))) continue;
        c++;
        // (inside a C-block the tender's own sub-clause numbers are dropped — the clause is in the heading)
        const body = shape(sec.text, 'C', 100).text.replace(/^C\d+\. Clause [\d.]+\s*$/gm, '').replace(/^C\d+\. /gm, '• ').replace(/\n{3,}/g, '\n\n').trim();
        const src = `Source: ${sec.file.name}, “${sec.heading.replace(/[:\s]+$/, '').slice(0, 60)}”.`;
        blocks.push(`C${c}. ${title} — ${sec.file.name}, “${sec.heading.replace(/[:\s]+$/, '').slice(0, 60)}”\n${body}`);
        byKind[kind] = byKind[kind] ? `${byKind[kind]}\n\n${src}\n${body}` : `${src}\n${body}`;
        if (blocks.join('\n').length > 6000) break;
    }
    if (blocks.length) parts.commercial = { text: blocks.join('\n\n') };
    parts.commercial_by_kind = byKind;
    return parts;
}

/* ------------------------------------------------------------------ */
/*  Part B sorted like the note                                        */
/* ------------------------------------------------------------------ */

/** Sentences of a text (not split at "Rs.", "i.e.", "No." …). */
function sentencesOf(text) {
    // A new clause or list item at the start of a line starts a new sentence too ("… 8,084 Lakh." / "2.1 In case
    // of …", "… Cubic Metre" / "b) Two similar …"), so clauses are not glued together
    const chunks = String(text || '').replace(/\r/g, '')
        .split(/\n(?=[ \t]*(?:\d{1,2}(?:\.\d{1,2}){0,3}[.)]?[ \t]+[A-Z(“"]|\(?[a-z]\)[ \t]|\(?[ivx]{1,4}\)[ \t]|[•●▪][ \t]|Explanation\b|Note\b|NOTE\b))/);
    const out = [];
    for (const chunk of chunks) {
        const t = clean(chunk);
        let start = 0;
        const re = /(?<=[a-z0-9)\]%"”'/-])[.;](?=\s+[A-Z(“"]|\s*$)/gi;
        let m;
        while ((m = re.exec(t))) {
            if (ABBREV.test(t.slice(Math.max(0, m.index - 6), m.index))) continue;
            out.push(t.slice(start, m.index + 1).trim());
            start = m.index + 1;
        }
        if (start < t.length) out.push(t.slice(start).trim());
    }
    return out.filter((s) => s.length > 3);
}

const WORDNUM = { one: 'One', two: 'Two', three: 'Three', '1': 'One', '2': 'Two', '3': 'Three' };

/**
 * The qualification section sorted like the note:
 *  consortium  — what it says about consortium / joint venture bidders
 *  experience  — the "similar works" options as a table (Option | Requirement | Value), the period,
 *                and what "similar work" means
 *  turnover    — the average annual turnover sentence(s)
 *  other       — net worth, solvency, blacklisting / debarment, registrations, licences …
 *  equipment   — equipment / plant / vessel / capacity requirements stated in the criteria
 * Every line is the tender's own sentence (or its figures, in the table).
 */
/**
 * The clause number a sentence sits under, as the tender prints it ("2.2", "5.1", "31.1"): the last
 * number at the start of a line before the sentence. headNum: the section's own number, if none.
 */
function clauseFinder(text, headNum) {
    const t = String(text || '').replace(/\r/g, '').replace(/[ \t]+/g, ' ');
    const flat = t.replace(/\s+/g, ' ');
    const marks = [];
    for (const m of t.matchAll(/(?:^|\n)\s*(\d{1,2}(?:\.\d{1,2}){0,3})\.?\s*(?=[A-Z(“"]|\n)/g)) {
        if (/^0/.test(m[1])) continue;
        marks.push({ at: t.slice(0, m.index).replace(/\s+/g, ' ').length, num: m[1] });
    }
    // a dotted clause number printed in the middle of a line, after a sentence or a label
    // ("… evidence. 8.1 Financial Criteria: The bidder …", "The Bidder: 5.1 The Bidder shall …")
    for (const m of t.matchAll(/(?<=[.;:]\s{1,3})(\d{1,2}\.\d{1,2}(?:\.\d{1,2})?)\s+(?=[A-Z][a-z]+\s)(?!(?:Crores?|Lakhs?|Lacs?|Million)\b)/g)) {
        marks.push({ at: t.slice(0, m.index).replace(/\s+/g, ' ').length, num: m[1] });
    }
    marks.sort((a, b) => a.at - b.at);
    return (s) => {
        const key = clean(s).slice(0, 40);
        const at = key ? flat.indexOf(key) : -1;
        if (at < 0) return headNum || null;
        let num = null;
        for (const mk of marks) { if (mk.at <= at) num = mk.num; else break; }
        // "1." inside section 11 is a list item, not clause 1: the section's own number then; with no
        // section number (the whole tender), only a dotted clause number ("31.1") is trusted
        if (num && !num.includes('.')) return headNum || null;
        return num || headNum || null;
    };
}

function sortQualification(qualText, allText, source, headNum) {
    const q = String(qualText || '');
    const out = {};
    const sents = sentencesOf(q);
    const clauseInQual = clauseFinder(q, headNum);
    const all = String(allText || '').slice(0, 400000);
    let clauseInAll = null; // made only when needed (B4 – B6 look through the whole tender)
    const clauseAll = (s) => { if (!clauseInAll) clauseInAll = clauseFinder(all); return clauseInAll(s); };
    const allSents = (() => { let c = null; return () => (c || (c = sentencesOf(all))); })();
    const pick = (re, max, n = 2, pool = sents) => pool.filter((s) => re.test(s)).slice(0, n).map((s) => (s.length > max ? `${s.slice(0, max).replace(/\s+\S*$/, '')} …` : s));

    const tidy = (s) => clean(s)
        // the next clause printed in the same run of text ("… another Bid. 2.1.2 Unless the context …") is cut off
        // (not an amount: "Rs.10.8 Crore")
        .replace(/(?<=[.;:])\s+\d{1,2}\.\d{1,2}(?:\.\d{1,2})?\s+(?=[A-Z][a-z]+\s)(?!(?:Crores?|Lakhs?|Lacs?|Million|Thousand)\b)[\s\S]*$/, '')
        .replace(/^(?:note\s*\d*\s*[:\-–]+\s*)/i, '')
        .replace(/\s+(?:\d{1,2}|[ivx]{1,4})\.\s*$/i, '')
        .replace(/^[A-Z][A-Za-z ]{2,30}:\s*(?=\d+(?:\.\d+)+\s)/, '') // "The Bidder: 5.1 The Bidder shall…" → "5.1 The Bidder shall…"
        .replace(/^(?:\(?[a-z]\)|\(?[ivx]{1,4}\)|\d+(?:\.\d+)*\.?)\s+/i, '');
    // consortium / joint venture — only a sentence that says whether it is allowed
    const RULE = /(?:not\s+)?(?:be\s+)?(?:permitted|allowed|eligible|accepted|applicable|considered)|shall\s+not|may\s+(?:also\s+)?(?:bid|participate|apply)/i;
    // (not a form's heading — "ANNEX-III … on the letterhead of the lead member of Consortium" — or a definition)
    // (also the rules for a consortium's members: "the Lead Member's credentials should contribute towards more
    // than 50% …")
    const consPool = (pool) => pool.filter((s) => /consortium|joint\s+venture|\bJV\b/i.test(s)
        && (RULE.test(s) || /lead\s+member|each\s+(?:of\s+the\s+)?(?:remaining\s+)?members?|credentials|contribut\w+\s+towards|share\s+of/i.test(s))
        && !/licen[cs]e|certificate|annex|appendix|power\s+of\s+attorney|letter\s*head|shall\s+mean|\bmeans\b|definition|format|sub-?\s*contractor/i.test(s));
    let cons = consPool(sents);
    if (!cons.length) cons = consPool(sentencesOf(String(allText).slice(0, 300000)));
    if (cons.length) {
        const cl = consPool(sents).length ? clauseInQual(tidy(cons[0])) : clauseAll(tidy(cons[0])); // (looked up with the tidied sentence, which starts after its clause number)
        out.consortium = (cl ? `Clause ${cl}\n` : '') + cons.slice(0, 2).map((s) => { const t = tidy(s); return t.length > 420 ? `${t.slice(0, 420).replace(/\s+\S*$/, '')} …` : t; }).join('\n');
    }

    // similar work experience
    // (works, services or supplies; the value in rupees, or — GeM's standard clause — a share of the estimated
    // cost: "Three similar completed services costing not less than the amount equal to 40% (forty percent) of
    // the estimated cost", kept as the tender states it, never turned into a guessed amount)
    const OPT = /\b(?:at\s+least\s+)?(three|two|one|3|2|1)\s+(?:nos?\.?\s+)?similar\s+(?:completed\s+)?(works?|services?|supplies|supply\s+orders?|orders?)\s*(?:\(s\))?\s*,?\s*(?:each\s+)?(?:of\s+)?(?:costing|value|having\s+(?:a\s+)?(?:value|cost)|of\s+(?:value|cost))\s+(?:of\s+)?not\s+less\s+than\s+(?:the\s+amount\s+equal\s+(?:(?:to|of)\s+)?|an?\s+amount\s+of\s+)?((?:rs\.?|inr|₹)\s*[\d,]+(?:\.\d+)?\s*(?:\/-)?\s*(?:lakhs?|lacs?|crores?|cr\.?)?|\d{1,3}\s*%\s*(?:\([a-z\s-]*\))?\s*of\s+the\s+(?:\d+\s*\/\s*\d+\s+)?estimated\s+(?:bid\s+)?(?:cost|value))(?:\s*\(?(?:excluding|exclusive\s+of|including|inclusive\s+of)\s+gst\)?)?/gi;
    const rows = [];
    let m;
    // Where to look: the qualification section; when it has no options (or there is none — GeM), the whole tender
    // around its experience clause ("Past Experience of Similar Services: …", GeM's bid document included)
    let flat = clean(q);
    let expSents = sents;
    OPT.lastIndex = 0;
    if (!OPT.test(flat)) {
        const fa = clean(all);
        // (the first place that is followed by the options — not GeM's summary row "Past Experience of Similar
        // Services required: Yes" near the top of its bid document)
        for (const hit of fa.matchAll(/past\s+experience\s+of\s+similar|executed\s*\/\s*completed\s+similar|(?:three|two|one)\s+similar\s+completed\s+(?:works?|services?|supplies)/gi)) {
            // (from the start of the sentence that leads to the options, not from the middle of a word)
            const from = Math.max(0, hit.index - 600, fa.lastIndexOf('. ', Math.max(0, hit.index - 250)) + 2);
            const piece = fa.slice(from, hit.index + 2000);
            OPT.lastIndex = 0;
            if (OPT.test(piece)) { flat = piece; expSents = sentencesOf(piece); break; }
        }
    }
    OPT.lastIndex = 0;
    // (and the quantity the tender accepts instead of the value, when it gives one: "… or 0.752 Million Cubic Metre")
    // (… "(or) an area of 5,600 sft" — a quantity, an area or a length)
    const QTY = /^[\s,;]*(?:\/-)?[\s,;]*(?:\(\s*or\s*\)|\bor\b|\/)\s*(?:an?\s+(?:area|quantity|length)\s+of\s+|executed\s+(?:a\s+)?quantity\s+of\s+)?([\d.,]+\s*(?:lakh\s+|million\s+|thousand\s+)?(?:cubic\s+met(?:re|er)s?|cum\b|cu\.?\s*m\b|m3\b|m³|mt\b|metric\s+tonnes?|tonnes?|km\b|kms\b|s(?:q\.?\s*)?ft\b|sq\.?\s*f(?:ee)?t\b|square\s+(?:feet|met(?:re|er)s?)|sq\.?\s*m(?:etres?|eters?)?\b|sqm\b|m²|rmt\b|running\s+met(?:re|er)s?))/i;
    while ((m = OPT.exec(flat)) && rows.length < 3) {
        const n = WORDNUM[m[1].toLowerCase()];
        const each = /each/i.test(m[0]) || n !== 'One';
        const qty = (flat.slice(m.index + m[0].length, m.index + m[0].length + 120).match(QTY) || [])[1];
        // the tender's own label for the option ("i) Three similar …", "(b) Two …"), when it prints one
        const label = (flat.slice(Math.max(0, m.index - 8), m.index).match(/\(?\b([ivx]{1,4}|[a-h])[.)]\s*$/i) || [])[1];
        // work / service / supply order, as the tender says it
        const noun = /servic/i.test(m[2]) ? 'service' : /suppl/i.test(m[2]) ? 'supply order' : /order/i.test(m[2]) ? 'order' : 'work';
        const pct = m[3].match(/^(\d{1,3})\s*%[\s\S]*?estimated\s+((?:bid\s+)?(?:cost|value))/i);
        const value = pct ? `${pct[1]}% of the estimated ${pct[2].toLowerCase()}`
            : clean(m[3]).replace(/\s*\/-$/, '/-') + (/gst/i.test(m[0]) ? ` (${/exclud|exclusive/i.test(m[0]) ? 'excl.' : 'incl.'} GST)` : '');
        if (!rows.some((r) => r.n === n)) rows.push({ n, at: m.index, noun, ...(label ? { label: label.toLowerCase() } : {}), text: `${n} similar completed ${noun}${n === 'One' ? '' : 's'}${each && n !== 'One' ? ', each' : ''} costing not less than`, value, ...(qty ? { qty: clean(qty) } : {}) });
    }
    // The same criteria printed as a table: column headers "(i) Average annual financial turnover … as
    // mentioned below | a) Three similar completed works … b) Two … c) One … (in Rs. Lakhs)", then a row
    // of figures ("1 Kolkata & Haldia 9.86 13.15 16.44 26.30"). The figures are taken in column order.
    let tableTurnover = null;
    if (!rows.length && /three\s+similar/i.test(flat) && /two\s+similar/i.test(flat) && /one\s+similar/i.test(flat) && /as\s+mentioned\s+below/i.test(flat)) {
        const hasTurnCol = /average\s+annual\s+(?:financial\s+)?turn\s*-?\s*over[^.]{0,120}?as\s+mentioned\s+below/i.test(flat);
        const unit = /\(\s*in\s+rs\.?\s*lakhs?\s*\)/i.test(flat) ? 'Lakh' : /\(\s*in\s+rs\.?\s*crores?\s*\)/i.test(flat) ? 'Crore' : null;
        const headEnd = flat.search(/one\s+similar[^.]{0,160}?as\s+mentioned\s+below/i);
        const after = headEnd >= 0 ? flat.slice(headEnd) : '';
        const num = '(\\d{1,6}(?:\\.\\d{1,2})?)';
        const rowRe = new RegExp(`(?:^|\\s)(?:\\d{1,2}\\s+)?([A-Z][A-Za-z&.,/() -]{2,60}?)\\s+${num}\\s+${num}\\s+${num}${hasTurnCol ? `\\s+${num}` : ''}(?=\\s|$)`);
        const r = unit && after.match(rowRe);
        if (r) {
            const vals = r.slice(2, hasTurnCol ? 6 : 5);
            const money = (x) => `Rs. ${x} ${unit}`;
            const place = clean(r[1]).replace(/^\(in\s+rs\.?\s*\w+\)\s*/i, '');
            const [t3, t2, t1] = hasTurnCol ? vals.slice(1) : vals;
            rows.push({ n: 'Three', text: 'Three similar completed works, each costing not less than', value: money(t3) },
                { n: 'Two', text: 'Two similar completed works, each costing not less than', value: money(t2) },
                { n: 'One', text: 'One similar completed work costing not less than', value: money(t1) });
            if (place && !/^\d/.test(place)) rows.forEach((x) => { x.value += ` (${place})`; });
            if (hasTurnCol) {
                const head = (flat.match(/average\s+annual\s+(?:financial\s+)?turn\s*-?\s*over[^.]{0,120}?should\s+be\s+at\s+least/i) || [])[0];
                tableTurnover = `${head ? clean(head).replace(/^./, (c) => c.toUpperCase()) : 'Average annual financial turnover should be at least'} ${money(vals[0])}${place && !/^\d/.test(place) ? ` (${place})` : ''}.`;
            }
        }
    }
    const order = { Three: 0, Two: 1, One: 2 };
    rows.sort((a, b) => order[a.n] - order[b.n]);
    // the period, from the experience sentence itself (not the turnover's "during the last three years …")
    const PERIOD_RE = /(?:during|in|within|over)\s+(?:the\s+)?last\s+(?:\d+|seven|five|three|ten)\s*(?:\(\s*\w+\s*\))?\s*years?(?:i\.e\.|[^.;:]){0,160}/i;
    const expSentence = expSents.find((s) => /similar\s+(?:completed\s+)?(?:works?|contracts?|services?|supplies)|experience/i.test(s) && PERIOD_RE.test(s) && !/turn\s*-?\s*over/i.test(s));
    const period = ((expSentence || '').match(PERIOD_RE) || flat.slice(Math.max(0, flat.search(/similar\s+(?:works?|contracts?)/i) - 300)).match(PERIOD_RE) || [])[0];
    // ("“Similar Work” Means tenderer should have supplied …" — the words may be in quotes)
    const means = (flat.match(/similar\s+works?\s*[”"']?\s*(?:\(s\))?\s*(?:shall\s+)?means?\s*[:\-–]?\s*[“"']?([^”"]{10,260}?)[”"']?(?=\.\s|\s*$|”)/i) || [])[1];
    // explanations the tender gives with the criteria ("Explanation I: …", sub-contractor / JV experience),
    // printed in a side-bar box under the table, like the note ("> " lines)
    const explain = expSents.filter((s) => /^\s*explanation\b|sub-?\s*contractor|experience\s+(?:as|of)\s+(?:a\s+)?(?:sub-?\s*contractor|joint\s+venture|jv)|similar\s+works?\s*[”"']?\s+(?:shall\s+)?means?/i.test(s) && s.length > 30)
        .map((s) => tidy(s)).filter((s) => !(means && clean(s).toLowerCase().includes(clean(means).toLowerCase().slice(0, 40))))
        .filter((s) => { OPT.lastIndex = 0; return !OPT.test(s); }).slice(0, 2);
    const expClause = (rows.length || means) && expSents === sents ? clauseInQual(sents.find((s) => /similar\s+(?:works?|services?|supplies)/i.test(s)) || '') : null;
    if (rows.length) {
        const lines = [];
        if (expClause) lines.push(`Clause ${expClause}`);
        // the tender's own sentence before the options ("Experience and past performance on similar contracts during
        // last 7 years … should be either of the following:"), when it stands alone; else the standard wording
        OPT.lastIndex = 0;
        const introPart = (() => {
            if (!expSentence) return null;
            OPT.lastIndex = 0;
            // ("… either of the following: i." — the first option's number belongs to the option)
            if (!OPT.test(expSentence)) return clean(expSentence).replace(/\s+\(?(?:[ivx]{1,4}|[a-h]|\d{1,2})[.)]\s*$/i, '');
            const cut = clean(expSentence).match(/^[\s\S]{20,320}?(?:following|one\s+of|either\s+of)\s*:/i);
            return cut ? cut[0] : null;
        })();
        OPT.lastIndex = 0;
        const ownIntro = introPart && !(OPT.lastIndex = 0, OPT.test(introPart)) && /(?:following|one\s+of|either\s+of)\s*:?-?\s*$/i.test(clean(introPart))
            && clean(introPart).length <= 320
            // (without a heading in capitals glued in front: "(B) EXPERIENCE Experience and past …")
            ? tidy(introPart).replace(/^(?:\(?[A-H]\)\s*)?[A-Z][A-Z &/-]{3,40}\s+(?=[A-Z][a-z])/, '').replace(/^(?:[A-Z][A-Za-z]+\s){0,2}(?:Criteria|Eligibility|Requirements?)\s*:\s*/i, '').replace(/\*\*/g, ' ').replace(/\s*:?-?\s*$/, ':') : null;
        OPT.lastIndex = 0;
        if (ownIntro) lines.push(ownIntro);
        else if (period) {
            const p = clean(period).replace(/[,;:\s]+$/, '').replace(/,?\s*(?:at\s+least\s+)?(?:either|any|should\s+be\s+(?:either|any)|which\s+should\s+be\s+(?:either|any)|must\s+be\s+(?:either|any))(?:\s+of\s+the\s+following)?\s*:?-?\s*$/i, '');
            lines.push(`Successfully completed similar ${(rows[0].noun || 'work')}s ${p}, at least one of:`);
        }
        const withQty = rows.some((r) => r.qty);
        // the tender's own labels (i, ii, iii) when every option has one, else (a), (b), (c)
        const SEQ = ['i', 'ii', 'iii', 'iv', 'v'];
        const inOrder = [...rows].sort((a, b) => (a.at ?? 0) - (b.at ?? 0)).map((r) => r.label);
        const ownLabels = rows.every((r) => r.label) && (inOrder.every((l, k) => l === SEQ[k]) || inOrder.every((l, k) => l === 'abcde'[k]));
        lines.push(`Option | Requirement | Value${withQty ? ' | OR executed quantity' : ''}`);
        (ownLabels ? [...rows].sort((a, b) => (a.at ?? 0) - (b.at ?? 0)) : rows).forEach((r, i) => lines.push(`(${ownLabels ? r.label : 'abc'[i]}) | ${r.text} | ${r.value}${withQty ? ` | ${r.qty || '—'}` : ''}`));
        if (means) lines.push(`> Similar work means: ${clean(means).replace(/\*\*/g, ' ').replace(/[“”"]/g, '').replace(/^[\s,;:.\-–]+/, '').replace(/\s{2,}/g, ' ')}`);
        explain.forEach((s) => lines.push(`> ${s.length > 360 ? `${s.slice(0, 360).replace(/\s+\S*$/, '')} …` : s}`));
        // GeM's own field in its bid document ("Years of Past Experience Required for same/similar service 5 Year (s)")
        const years = clean(all).match(/Years of Past Experience Required[\s\S]{0,120}?(\d+)\s*Year\s*\(s\)/i);
        if (years) lines.push(`Years of past experience required: ${years[1]} Year(s)`);
        out.experience = lines.join('\n');
    } else {
        const exp = pick(/similar\s+works?|work\s+experience|experience\s+of/i, 360, 3);
        if (exp.length) out.experience = (expClause || clauseInQual(exp[0]) ? `Clause ${expClause || clauseInQual(exp[0])}\n` : '') + exp.join('\n');
    }

    // what the criteria are worked out on ("Pre-Qualification Criteria has been fixed on the ANNUAL ESTIMATED
    // TENDER VALUE (1/7th of total estimated value) being INR 8,084 LAKH") — printed above B1, like the note
    const basis = sents.find((s) => /(?:criteria|requirements?)[^.]{0,80}\b(?:fixed|based|worked\s+out|arrived|calculated|determined)\b[^.]{0,40}\b(?:on|at|with\s+reference\s+to)\b[^.]{0,200}(?:estimated|annual|tender\s+value|contract\s+value)/i.test(s) && s.length < 400);
    if (basis) out.basis = tidy(basis);

    // turnover — the sentence with the figure, without its heading ("b) Financial Turnover") or notes
    const turn = sents.filter((s) => /turn\s*-?\s*over/i.test(s) && /(?:rs\.?|inr|₹)\s*[\d,]/i.test(s)).slice(0, 2).map((s) => {
        // a heading before the sentence ("b) Financial Turnover: …", "Annual Turnover The applicant …") goes —
        // not the words inside a sentence ("They should have annual turnover of at least …")
        // (the heading is taken off first, then the sentence tidied — "… 8.1 Financial Criteria: The bidder …")
        const t = tidy(clean(s).replace(/^.*?\b(?:[Ff]inancial\s+[Cc]riteria|[Ff]inancial\s+[Tt]urnover|[Aa]nnual\s+[Tt]urnover|FINANCIAL\s+(?:CRITERIA|TURNOVER)|ANNUAL\s+TURNOVER)(?:\s*[:\-–]+\s*|\s+(?=[A-Z]))/, ''))
            .split(/\s+(?:note\s*\d*\s*[:\-–]|explanatory\s+notes?)/i)[0].trim();
        return t.length > 380 ? `${t.slice(0, 380).replace(/\s+\S*$/, '')} …` : t;
    });
    // B3 like the note: one point per clause, "• Clause 2.3 — …" (the clause number where the tender prints one)
    const point = (s, cl) => `• ${cl ? `Clause ${cl} — ` : ''}${s}`;
    const turnClause = tableTurnover ? clauseInQual(sents.find((s) => /turn\s*-?\s*over/i.test(s)) || '') : null;
    if (tableTurnover) out.turnover = point(tableTurnover, turnClause);
    else if (turn.length) {
        const srcTurn = sents.filter((s) => /turn\s*-?\s*over/i.test(s) && /(?:rs\.?|inr|₹)\s*[\d,]/i.test(s)).slice(0, 2);
        out.turnover = turn.map((s, i) => point(s, clauseInQual(s))).join('\n');
    }

    // other conditions — requirement sentences only ("shall / must / should / not less than …")
    const REQ = /\b(?:shall|must|should|required|not\s+less\s+than|minimum|valid)\b/i;
    const otherSrc = sents.filter((s) => /net\s*worth|solvency|black\s*-?\s*list|debar|banned|suspended|\bepf\b|\besi\b|gst\s+registration|\bpan\b|iso\s*\d|licen[cs]e(?!d\s+(?:property|premises|area|land|plot|space))|class\s+(?:electrical\s+)?contractor|registration|land\s+border|\bmse\b|start-?up|failed\s+to\s+perform|terminated|work\s+orders?\s*\(?s?\)?|performance\s+certificate|audited/i.test(s)
        // ("… to be submitted with technical bid" is a requirement too)
        && (REQ.test(s) || /\bto\s+be\s+(?:submitted|uploaded|enclosed|furnished|produced)\b/i.test(s))
        && s.length > 30 && !/turn\s*-?\s*over|similar\s+works?|chartered\s+accountant|udin/i.test(s)
        // (money to pay — EMD, fees — and what happens after the award are not eligibility conditions)
        && !/\bemd\b|earnest\s+money|licen[cs]e\s+fee|tender\s+fee|reinstate|successful\s+bidder/i.test(s)).slice(0, 6);
    const other = otherSrc.map((s) => { const t = tidy(s); return t.length > 260 ? `${t.slice(0, 260).replace(/\s+\S*$/, '')} …` : t; });
    if (other.length) out.other = other.map((s, i) => point(s, clauseInQual(s))).join('\n');

    // B4 — equipment / specification the bidder must deploy: a Ref. | Requirement table (the tender's own
    // item letters when it prints them), and its "… will be technically rejected" sentence as a red NOTE
    // (only what the contractor must deploy / offer — not a shipyard's capability to build a vessel)
    const equipSrc = sents.filter((s) => /dredger|hopper|vessel|equipment|machinery|capacity\s+(?:of\s+)?not\s+less|age\s+of\s+the|classification\s+society/i.test(s)
        && /deploy\w*|to\s+be\s+(?:used|provided|mobili[sz]ed)\s+(?:for|on|at)|offered\s+(?:dredger|vessel|equipment)|specification\s+of\s+(?:the\s+)?(?:dredger|vessel|equipment)|(?:dredger|vessel)\s+shall\s+(?:have|be)/i.test(s)
        && REQ.test(s) && s.length > 40 && !/turn\s*-?\s*over|similar\s+works?|tender\s+no|shipyard|construct(?:ed|ion)\s+(?:of\s+)?(?:the\s+)?(?:proposed|tendered)/i.test(s)
        // (the rejection sentence goes in the red note; availability / substitution is B6)
        && !/rejected|substitut\w+|unavailable|availab\w+[^.]{0,60}days/i.test(s)).slice(0, 8);
    const reject = (equipSrc.length ? sents : allSents()).find((s) => /(?:technically\s+rejected|(?:bid|offer|tender)s?\s+(?:shall|will)\s+be\s+(?:summarily\s+)?rejected)/i.test(s)
        && /specification|dredger|vessel|equipment|machinery|deploy/i.test(s) && s.length < 400);
    if (equipSrc.length) {
        const lines = [];
        const cl = clauseInQual(equipSrc[0]);
        if (cl) lines.push(`Clause ${cl}`);
        if (reject) lines.push(`NOTE ${tidy(reject)}`);
        if (equipSrc.length >= 3) {
            lines.push('Ref. | Requirement');
            // the reference: the tender's own item letter, or its clause number (30.1), else (a), (b) …
            const cls = equipSrc.map((s) => clauseInQual(tidy(s)));
            const byClause = cls.every((c, i) => c && c.includes('.') && cls.indexOf(c) === i);
            equipSrc.forEach((s, i) => {
                const own = (clean(s).match(/^\(?([a-z]|[ivx]{1,4})\)\s/i) || [])[1];
                const t = tidy(s);
                const ref = own ? `(${own})` : byClause ? cls[i] : `(${'abcdefgh'[i]})`;
                lines.push(`${ref} | ${(t.length > 300 ? `${t.slice(0, 300).replace(/\s+\S*$/, '')} …` : t).replace(/\|/g, '/')}`);
            });
        } else equipSrc.forEach((s) => { const t = tidy(s); lines.push(`• ${t.length > 300 ? `${t.slice(0, 300).replace(/\s+\S*$/, '')} …` : t}`); });
        out.equipment = lines.join('\n');
    }

    // B5 — technical evaluation (how bids are judged technically), wherever the tender states it
    const evalSrc = allSents().filter((s) => /technical(?:ly)?\s+evaluat\w+|evaluation\s+of\s+(?:the\s+)?technical|technical\s+(?:bid|proposal)s?\s+(?:shall|will)\s+be\s+(?:evaluated|assessed|examined)/i.test(s)
        && REQ.test(s) && s.length > 50 && s.length < 500 && !/\bpage\s+\d|contents|^\s*\d+\s*$/i.test(s))
        .filter((s, i, a) => a.findIndex((x) => clean(x) === clean(s)) === i).slice(0, 3); // (no repeats)
    if (evalSrc.length) {
        const cl = clauseAll(evalSrc[0]);
        out.evaluation = (cl ? `Clause ${cl}\n` : '') + evalSrc.map((s) => tidy(s)).join('\n');
    }

    // B6 — availability and substitution of the equipment / team the contract depends on
    const availSrc = allSents().filter((s) => (/availab\w*[^.]{0,100}\b(?:\d+\s*days?\s+in\s+a\s+year|days\s+in\s+a\s+year|fully\s+operational|operational\s+condition|working\s+condition)/i.test(s)
        || /substitut\w+\s+(?:dredger|vessel|equipment|crew|personnel|staff)|(?:dredger|vessel|equipment)[^.]{0,60}\b(?:substitut\w+|replaced?)\b/i.test(s))
        && REQ.test(s) && s.length > 40 && s.length < 450).filter((s, i, a) => a.findIndex((x) => clean(x) === clean(s)) === i).slice(0, 5);
    if (availSrc.length) out.availability = availSrc.map((s) => point(tidy(s), clauseAll(s))).join('\n');

    if (Object.keys(out).length && source) out.source = source;
    return out;
}

/* ------------------------------------------------------------------ */
/*  Reading the files                                                  */
/* ------------------------------------------------------------------ */

// Bumped when the reader learns more (16 Dec 2026: scope headings like "(a) Scope of Work :", "2. DETAILED SCOPE OF WORK",
// "ScopeofWork", a list under the heading, whole scope files, GeM item lists): earlier readings are read again
const READER_VERSION = 4; // 3: scanned PDFs read by OCR; 4: OCR keeps table layout, no stand-in text when the scope file is unread (17 Dec 2026)
// Files the buyer named as the scope itself
const SCOPE_FILE = /scope|\bsow\b|specification|\bspecs?\b|requirement|details?\s+of\s+(?:the\s+)?work|terms\s+of\s+reference|\btor\b|work\s+description/i;
/** A whole scope file as text: page numbers and blank runs out */
function cleanWholeFile(text) {
    return String(text || '').replace(/\r/g, '').split('\n').filter((l) => !S.PAGE_FOOTER.test(l) && !/^\s*\d{1,3}\s*\/\s*\d{1,3}\s*$/.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
/** How much real text a file has: not page marks, web / file addresses or image names */
function realText(text) {
    return String(text || '').split('\n').filter((l) => !/file:\/\/|https?:\/\/|\.(?:jpe?g|png|gif|bmp|tiff?)\b|^\s*\d+\s*(?:of|\/)\s*\d+/i.test(l)).join('').replace(/\s/g, '').length;
}

/**
 * GeM bid document → its items as the scope: "Item ( N pieces )", then the item's technical specifications
 * ("As per GeM Category Specification" and the specification rows), up to the consignee table. Only what the bid
 * document prints; nothing added.
 */
function gemItemsScope(bidText) {
    const en = String(bidText || '').replace(/[^\x00-\x7F₹\n]+/g, ' ').replace(/[\x00-\x09\x0B-\x1F]/g, ' ');
    const lines = en.split('\n').map((l) => l.replace(/\s+/g, ' ').trim());
    const out = [];
    const groups = [];
    for (let i = 0; i < lines.length; i++) {
        if (!/\/Technical Specifications$/i.test(lines[i])) continue;
        // the item line just above ("Entry And Mid Level Desktop Computer ( 20 pieces )"), skipping "Bis Required…"
        let item = '';
        for (let k = i - 1; k >= Math.max(0, i - 4); k--) { if (/\(\s*[\d,.]+\s*[A-Za-z ]*\)\s*$/.test(lines[k])) { item = lines[k]; break; } }
        const spec = [];
        let perGem = false;
        if (groups.reduce((n, g) => n + g.body.length, 0) > 12000) break;
        for (let j = i + 1; j < lines.length && spec.length < 120; j++) {
            // the PDF's stray marks in front of a label ("= V ' /Buyer", "Z Z /Specification", "U g U g /Additional Details")
            let s = lines[j].replace(/^(?:\S{1,2}\s+){1,8}\/\s*/, '').replace(/^[*\s]*\/\s*/, '').trim();
            if (/Consignees\/Reporting Officer|Technical Specifications$|Buyer Added Bid Specific|^Disclaimer/i.test(lines[j])) break;
            if (/As per GeM Category Specification/i.test(s)) { perGem = true; continue; }
            if (!s || /^(?:Specification|Name|Bid Requirement|\(Allowed Values\)|Values|Specification W W|Download|Buyer|Core|Addon\(s\)|Additional Details)$/i.test(s) || /^\d{1,3} \/ \d{1,3}$/.test(s)) continue;
            if (/^(?:\S{1,2}\s+){2,}\S{0,2}$/.test(s)) continue; // only stray marks
            spec.push(s);
        }
        // a label or value that runs over several lines is one row: a line that starts in lower case, with "(" or
        // a digit continues the line above
        const rows = [];
        for (const s of spec) {
            if (rows.length && (/^[a-z(]/.test(s) || /^[\d.,]+\s*(?:mm|cm|kg|gb|tb|%|\)|$)/i.test(s) || /[,&/-]$/.test(rows[rows.length - 1]))) rows[rows.length - 1] += ` ${s}`;
            else rows.push(s);
        }
        const buyerSpec = rows.some((r) => /Specification Document/i.test(r));
        const realRows = rows.filter((r) => !/Specification Document/i.test(r));
        if (buyerSpec) out.buyerSpec = true;
        const body = [...(perGem ? ['• As per GeM Category Specification'] : []), ...(buyerSpec ? ["• As per the buyer's specification document"] : []), ...realRows.map((x) => `• ${x}`)].join('\n');
        // many items with no name of their own and the same text (a bid of 511 wells, each "as per the buyer's
        // document"): one entry with the count, not 511 copies
        const last = groups[groups.length - 1];
        if (!item && last && !last.item && last.body === body) { last.count++; continue; }
        if (item || realRows.length) groups.push({ item, body, count: 1 });
    }
    groups.forEach((g, k) => out.push(`A${k + 1}. ${g.item || (g.count > 1 ? `Items ${k + 1}… (${g.count} items with the same description)` : `Item ${k + 1}`)}\n${g.body}`));
    return out.length ? { text: `Items and technical specifications as stated in GeM's bid document:\n${out.join('\n')}`, buyerSpec: !!out.buyerSpec } : null;
}

/** A full reading by the current reader, with every file downloaded (or tried 3 times) */
function isCurrent(reading) {
    let r = reading;
    if (typeof r === 'string') { try { r = JSON.parse(r); } catch { return false; } }
    if (!r || r.partial) return false;
    if ((r.version || 1) < READER_VERSION) return false;
    if (r.incomplete && (r.attempts || 1) < 3) return false;
    // scanned files left unread while OCR was switched off: read again once it is on (17 Dec 2026)
    if (r.ocr_off && require('./appSettings.service').isOnCached('ocr_enabled')) return false;
    return true;
}

// A sentence that says what is tendered: "invites (online) bids / tenders / quotations / EOI … for …", "proposes to lease …"
const INVITES = /\b(?:hereby\s+)?(?:invites?|inviting|(?:are|is|being)\s+(?:hereby\s+)?invited|proposes?\s+to\s+(?:lease|allot|license|invite|let\s+out|engage|appoint|procure|award)|intends\s+to\s+(?:lease|allot|engage|appoint|procure)|requested\s+to\s+(?:quote|submit|send|furnish)|(?:please\s+)?quote\s+(?:your|the)\s+(?:lowest|best|competitive|rates?|prices?))\b/i;
// (17 Dec 2026: + "quotations are invited for", "you are requested to quote …", "quote your lowest rates for")
const TENDERED = /\b(?:bids?|e-?tenders?|tenders?|offers?|proposals?|quotations?|quotes?|rates?|prices?|expressions?\s+of\s+interest|eoi|applications?|lease|allot|license|rfp|rfq)\b/i;
// where the notice stops describing the work and turns to dates, fees, eligibility, instructions
const NOTICE_END = /^(?:\(?\d+[.)]?\s*|[a-z][.)]\s*)?(?:time\s*schedule|important\s+(?:dates|instructions)|key\s+dates|schedule\s+of\s+(?:tender|bid)|tender\s+schedule|critical\s+dates|eligibility|instructions|general\s+(?:terms|conditions|instructions)|terms\s+(?:and|&)\s+conditions|earnest\s+money|emd\b|tender\s+fee|cost\s+of\s+(?:tender|bid)|bid\s+security|submission\s+of|last\s+date|date\s+(?:and|&)\s+time|pre[\s-]?bid|contents?\b|table\s+of\s+contents|index\b)/i;
/** The notice's paragraph on what is tendered, and what follows it until the dates / fees / eligibility begin */
function noticeScope(orderedFiles) {
    for (const f of orderedFiles) {
        const lines = f.text.replace(/\r/g, '').split('\n');
        for (let i = 0; i < Math.min(lines.length, 1500); i++) {
            const here = clean(lines.slice(i, i + 3).join(' '));
            const line = clean(lines[i]);
            if (!INVITES.test(line) || !TENDERED.test(here.slice(0, 260)) || !/\bfor\b|lease|allot|licen[cs]e/i.test(here.slice(0, 300))) continue;
            // "Notice Inviting Tender" as a title, "Officer inviting bids: …", "Inviting Authority": not the sentence
            if (/^notice\s+inviting|inviting\s+authority|officer[\s-]+inviting/i.test(line) || line.length < 25) continue;
            const body = [];
            let chars = 0;
            for (let j = i; j < lines.length && chars < 4000; j++) {
                const s = clean(lines[j]);
                if (j > i && body.join(' ').length > 150 && NOTICE_END.test(s)) break;
                body.push(lines[j]);
                chars += s.length;
            }
            const text = S.reflow(body).trim();
            if (text.replace(/\s/g, '').length >= 80) return { file: f, text: `${text.slice(0, 4000)}${text.length > 4000 ? ' …' : ''}`, truncated: text.length > 4000 };
        }
    }
    return null;
}

/** The notice's "Name of work" / "Description of work" box: the words after the label, up to the next label */
const NAME_OF_WORK = /^\s*(?:\(?\d+[.)]?\s*|[a-z][.)]\s*)?((?:name|description|nature|details)\s+of\s+(?:the\s+)?(?:works?|assignment|services?|tender|job|project))\b\s*[:\-–]?\s*(.*)$/i;
function nameOfWorkScope(orderedFiles) {
    for (const f of orderedFiles) {
        const lines = f.text.replace(/\r/g, '').split('\n');
        for (let i = 0; i < Math.min(lines.length, 600); i++) {
            // (17 Dec 2026: also an enquiry letter's subject line — "Sub: Construction of toilet blocks at New Port Colony")
            // (also CPPP's printed "Tender Details": "Work DescriptionUndertaking Dredging at Haldia …", label and value run together)
            const m = clean(lines[i]).match(NAME_OF_WORK) || (() => { const x = clean(lines[i]).match(/^\s*(work\s*description)\s*[:\-–]?\s*(\S.+)$/i); return x ? [x[0], 'Work Description', x[2]] : null; })() || (() => { const x = clean(lines[i]).match(/^\s*(sub(?:ject)?)\s*[:.\-–]\s*(.+)$/i); return x ? [x[0], 'Subject', x[2]] : null; })();
            if (!m) continue;
            const parts = [m[2]];
            for (let j = i + 1; j < Math.min(lines.length, i + 15); j++) {
                const s = clean(lines[j]);
                if (!s) { if (parts.join(' ').length > 40) break; continue; }
                if (/^(?:sir|madam|dear|ref\b|refi?\.|reference|to\b)/i.test(s)) break; // a letter's greeting / reference line
                // the next field of CPPP's printed "Tender Details" ("Pre Qualification Details", "Independent External Monitor")
                if (/^(?:pre\s*qualification|independent\s+external|show\s+tender|tender\s+value|product\s+category|sub\s*category|contract\s+type|bid\s+validity|period\s+of\s+work|location|pincode|pre\s*bid)\b/i.test(s)) break;
                // the next label of the notice's table ("COST OF TENDER", "E.M.D. (Rs.)", "Estimated cost :")
                if ((s === s.toUpperCase() && /[A-Z]{3}/.test(s) && s.split(' ').length <= 5 && !/[“"”]/.test(s) && parts.join(' ').length > 40) || /^(?:cost|estimated|e\.?m\.?d|earnest|tender\s+fee|period|time|date|last\s+date|completion)\b.{0,40}[:\-–]/i.test(s)) break;
                parts.push(s);
            }
            const text = clean(parts.join(' ')).replace(/^TENDER\s+NO\.?\s*[^“"]{0,40}[–-]\s*/i, '')
                // a letter's subject: up to " - Reg." ("… at NMP” — Extension of due dates - Reg. Ref …" → "… at NMP”")
                .replace(/\s*[-–—]\s*reg(?:arding)?\.?(?:\s.*)?$/i, '')
                .replace(/\s*[-–—]\s*(?:extension|corrigendum|addendum|amendment)\b.*$/i, '')
                // a letter's subject ends "- Budgetary offer requested - Reg." / "– reg."
                .replace(/\s*[-–]\s*(?:budgetary\s+(?:offer|quotation)s?\s+(?:requested|invited)\s*)?[-–]?\s*reg(?:arding)?\.?\s*$/i, '')
                .replace(/\s*[-–]\s*(?:budgetary\s+(?:offer|quotation)s?\s+(?:requested|invited))\.?\s*$/i, '');
            if (text.length >= 25 && /[a-z]{3,}\s+[a-z]{2,}\s+[a-z]{3,}/i.test(text)) return { file: f, text: text.slice(0, 1500), label: m[1] };
        }
    }
    return null;
}

const BOQ_H = H('bill\\s*of\\s*quantit(?:y|ies)|schedule\\s*of\\s*quantit(?:y|ies)|description\\s*of\\s*items?');

function readingRank(d) {
    // the file's own name: some portals' files are all stored as "Tender notice — <file>" (16 Dec 2026)
    const n = String(d.file_name || '').replace(/^\s*(?:tender\s*(?:notice|document)|nit|corrigendum)\s*[—–-]\s*/i, '');
    if (/corrigend|addend|amendment|cppp\s*details|clarification/i.test(n)) return 10;
    if (/scope|\bSOW\b/i.test(n)) return 97;
    if (/tender\s*details|\bNIT\b|notice\s*inviting|tender\s*notice/i.test(n)) return 95;
    if (/tender\s*document|tender\s*paper|bid\s*document|e-?tender/i.test(n)) return 85;
    if (/technical\s*(bid|specification)|specification|terms\s*of\s*reference|\bTOR\b/i.test(n)) return 75;
    if (/scope|\bSOW\b/i.test(n)) return 70;
    if (/\bATC\b|additional\s*terms/i.test(n)) return 65;
    return 20;
}

/**
 * Read a tender's documents. quick: only the first 40 pages of the 3 most useful files — seconds even on
 * the small server; saved with partial: true and followed by the full read in the background
 * (readAhead). The full read: up to 5 files, 300 pages each.
 */
async function readTenderHere(tenderId, { force = false, quick = false } = {}) {
    await ensureColumn();
    const [[t]] = await pool.query(
        `SELECT t.id, t.reference_no, t.tender_reading, t.docs_fetched_at, s.adapter_type
           FROM tenders t LEFT JOIN tender_sources s ON s.id = t.source_id WHERE t.id = ?`, [tenderId]);
    if (!t) return null;
    if (!force && t.tender_reading) {
        // (a quick read may use any earlier reading; the full read redoes one made by an older reader or with files
        // that could not be downloaded — 16 Dec 2026)
        try { const r = JSON.parse(t.tender_reading); if (quick || isCurrent(r)) return r; } catch { /* read again */ }
    }
    const key = quick ? `${tenderId}#quick` : tenderId;
    if (inFlight.has(key)) return inFlight.get(key);
    if (quick && inFlight.has(tenderId)) return inFlight.get(tenderId); // the full read is already on
    const job = (async () => {
        if (t.adapter_type === 'gem' && !t.docs_fetched_at) {
            await require('./tenderDocuments.service').getDocumentsBundle(tenderId).catch(() => {});
        }
        const [docs] = await pool.query('SELECT file_name, file_path, file_type FROM tender_documents WHERE tender_id = ?', [tenderId]);
        // PDFs, and ZIP files (Deendayal and others put the tender's PDFs in a ZIP: they are unpacked and read)
        // (ZIPs are big and some portals are slow: they are opened only in the full read, in the background)
        // (each address once: some portals list the same file twice — 16 Dec 2026, the 5 places went to repeats)
        const seenPath = new Set();
        const candidates = docs.filter((d) => d.file_path && (S.isPdf(d) || (!quick && isZip(d))) && !S.SKIP.test(d.file_name || ''))
            .filter((d) => {
                // the same address, or the same file name (one port links each file from two addresses)
                const k = d.file_path.replace(/[?#].*$/, '').toLowerCase();
                const n = `name:${String(d.file_name || '').replace(/^\s*(?:tender\s*(?:notice|document)|nit|corrigendum)\s*[—–-]\s*/i, '').replace(/\s*\([^)]*own\s+website[^)]*\)\s*$/i, '').trim().toLowerCase()}`;
                if (seenPath.has(k) || (n.length > 9 && seenPath.has(n))) return false;
                seenPath.add(k); seenPath.add(n); return true;
            })
            .sort((a, b) => readingRank(b) - readingRank(a)).slice(0, quick ? 3 : MAX_FILES);
        const files = [];
        const scanned = [];
        const failedNames = []; // files that could not be downloaded
        let ocrOff = false, ocrWasOff = false; // OCR switched off by the admin: scanned files read later
        const zips = []; // ZIP files and what was in them (for the page's note)
        const damaged = []; // PDFs that were downloaded but would not open
        let unreachable = 0;
        // All files are downloaded at the same time (the slow part on the server is the network,
        // especially GeM through the relay); each is then read one after the other (memory)
        const nameOf = (d) => clean(d.file_name || 'Tender document').replace(/^Tender (?:document|notice) — /i, '').slice(0, 90) || 'Tender document';
        setProgress(tenderId, { step: `Downloading ${candidates.length} file${candidates.length === 1 ? '' : 's'}`, done: 0, total: candidates.length });
        let downloaded = 0;
        const bufs = await Promise.allSettled(candidates.map((d) => (isZip(d) ? downloadZip(d.file_path) : S.download(d.file_path)).then((b) => {
            downloaded++;
            setProgress(tenderId, { step: `Downloaded ${downloaded} of ${candidates.length} file${candidates.length === 1 ? '' : 's'}`, done: downloaded, total: candidates.length });
            return b;
        })));
        // One list of PDFs to read: a ZIP gives its own PDFs (the most useful first, not drawings)
        const items = [];
        for (let k = 0; k < candidates.length; k++) {
            const d = candidates[k];
            const name = nameOf(d);
            if (bufs[k].status === 'rejected') { unreachable++; failedNames.push(name); console.log(`[Reader] ${t.reference_no}: ${name}: ${bufs[k].reason && bufs[k].reason.message}`); continue; }
            if (!isZip(d)) { items.push({ name, url: d.file_path, buf: bufs[k].value }); continue; }
            try {
                const inside = await pdfsInZip(bufs[k].value, quick ? 2 : 4);
                zips.push({ name, url: d.file_path, pdfs: inside.all, read: inside.picked.map((x) => x.name) });
                for (const x of inside.picked) items.push({ name: `${name.replace(/\.zip$/i, '')} › ${x.name}`, url: d.file_path, buf: x.buf, inZip: true });
            } catch (e) { unreachable++; console.log(`[Reader] ${t.reference_no}: ${name}: ${e.message}`); }
            bufs[k] = null;
        }
        const limit = quick ? 3 : MAX_FILES + 2;
        for (let k = 0; k < Math.min(items.length, limit); k++) {
            const it = items[k];
            setProgress(tenderId, { step: `Reading “${it.name.slice(0, 50)}” (${k + 1} of ${Math.min(items.length, limit)})`, done: k, total: Math.min(items.length, limit) });
            try {
                const fileBuf = it.buf;
                const pdf = await require('pdf-parse')(fileBuf, { max: quick ? 40 : MAX_PAGES });
                it.buf = null; // free the file as soon as it is read
                const text = pdf.text || '';
                // scanned (an image, no text) — but a short typed note of a few lines is text (16 Dec 2026: a 2-page
                // "Buyer to mention scope of work" with 30 words was taken for a scan)
                const solid = text.replace(/\s/g, '').length;
                const words = (text.match(/[A-Za-z]{3,}/g) || []).length;
                if (solid < 40 || (solid < 100 * Math.max(1, Math.min(pdf.numpages || 1, 3)) && words < 20)) {
                    // OCR (17 Dec 2026, user's request): the page pictures are read as text — in the full read only (it takes
                    // a few seconds a page); the quick read leaves it to the full read in the background
                    if (!quick) {
                        setProgress(tenderId, { step: `Reading the scanned “${it.name.slice(0, 50)}” (OCR)`, done: k, total: Math.min(items.length, limit) });
                        const ocr = await require('./pdfOcr.service').ocrPdf(fileBuf, { label: `${t.reference_no}: ${it.name}` }).catch((e) => { console.log(`[OCR] ${t.reference_no}: ${it.name}: ${e.message}`); return null; });
                        if (ocr && ocr.off) ocrOff = true;
                        if (ocr && ocr.text && ocr.text.replace(/\s/g, '').length >= 100) {
                            files.push({ name: it.name, url: it.url, pages: pdf.numpages, text: ocr.text, ocr: true, ...(ocr.truncated ? { ocr_pages: ocr.read } : {}), ...(it.inZip ? { in_zip: true } : {}) });
                            continue;
                        }
                    }
                    scanned.push({ name: it.name, url: it.url, pages: pdf.numpages });
                    if (ocrOff) ocrWasOff = true;
                    continue;
                }
                files.push({ name: it.name, url: it.url, pages: pdf.numpages, text, ...(it.inZip ? { in_zip: true } : {}) });
            } catch (e) { damaged.push(it.name); console.log(`[Reader] ${t.reference_no}: ${it.name}: ${e.message}`); }
        }
        // GeM: the bid document itself holds GeM's experience clause ("Past Experience of Similar Services: …
        // Three similar completed services costing not less than 40% of the estimated cost …"). It is left out of
        // the scope search (S.SKIP) but read here for the qualification criteria only (14 Dec 2026)
        let gemBidText = '';
        const bidDoc = t.adapter_type === 'gem' && docs.find((d) => d.file_path && /GeM bid document/i.test(d.file_name || ''));
        if (bidDoc) {
            try {
                const p = await require('pdf-parse')(await S.download(bidDoc.file_path), { max: 30 });
                gemBidText = String(p.text || '').replace(/[^\x00-\x7F₹\n]+/g, ' '); // (the Hindi half of each GeM label)
            } catch (e) { unreachable++; console.log(`[Reader] ${t.reference_no}: GeM bid document: ${e.message}`); } // (counted: read again later — 17 Dec 2026)
        }
        setProgress(tenderId, { step: 'Sorting the scope, key facts and criteria', done: candidates.length, total: candidates.length });

        // Running page headers / footers ("DREDGING CORPORATION OF INDIA LIMITED", "E-TENDER" on every page):
        // a short line, not a sentence, printed on 3 or more pages of the same file, is left out
        const runningLines = new Set();
        for (const f of files) {
            const ls = f.text.replace(/\r/g, '').split('\n');
            const count = new Map();
            for (const l of ls) { const k = clean(l); if (k) count.set(k, (count.get(k) || 0) + 1); }
            const pages = Math.max(3, Math.min(f.pages || 3, 6));
            const running = new Set([...count].filter(([k, n]) => n >= pages && k.length <= 80 && /[A-Za-z]{3,}/.test(k) && (!/[.;:,]$/.test(k) || k === k.toUpperCase()) // (an ALL-CAPS header line may end with "NOS.")
                && !/^(?:\(?[a-z0-9]{1,3}[.)]|[•●▪\-*–])\s/i.test(k)).map(([k]) => k));
            running.forEach((k) => runningLines.add(k));
            // A section heading printed on every page ("(a) Scope of Work :" on each page of a GeM scope file) is a page
            // header from its second page on, but its first appearance is where the section starts: that one is kept
            // (16 Dec 2026 — the scope of such files was lost with the header)
            const keepFirst = new Set([...running].filter((k) => S.HEADING.test(k) || /\b(?:eligibility|qualification|payment\s+terms?)\b/i.test(k)));
            if (running.size) f.text = ls.filter((l) => { const k = clean(l); if (!running.has(k)) return true; if (keepFirst.has(k)) { keepFirst.delete(k); return true; } return false; }).join('\n');
        }

        // Facts: the first file (by rank) that states each one
        const facts = {};
        const factSource = {};
        for (const f of files) {
            const lines = f.text.replace(/\r/g, '').split('\n');
            for (const [key, spec] of Object.entries(FACTS)) {
                if (facts[key]) continue;
                // GeM: the period and validity come from GeM's own bid document (an ATC's first "period" can be anything)
                // (16 Dec 2026: the contract period from the files too — used only when the bid document states none,
                // e.g. "3. DURATION OF CONTRACT - 12 Months" in a scope file; the bid document's own value comes first)
                if (t.adapter_type === 'gem' && key === 'offer_validity') continue;
                const v = readFact(lines, spec);
                if (v) { facts[key] = v; factSource[key] = f.name; }
            }
            if (!facts.contacts) { const c = readContacts(lines); if (c) { facts.contacts = c; factSource.contacts = f.name; } }
        }
        const all = files.map((f) => f.text).join('\n');
        const bidding = all ? readBidding(all) : null;
        if (bidding) facts.bid_type = bidding;
        const portals = all ? readPortals(all) : [];
        if (portals.length) facts.portal_urls = portals;
        if (files.length || scanned.length) facts.document = [...files, ...scanned].map((f) => `${f.name}${f.pages ? ` — ${f.pages} page${f.pages === 1 ? '' : 's'}` : ''}`).join(' · ');

        const parts = files.length || gemBidText ? sectionsFrom(files, { qualExtra: gemBidText }) : {};
        // No scope heading anywhere (16 Dec 2026, user's request — every tender's scope in the Assessment):
        // 1. a file the buyer named as the scope ("Scope of Work", "SOW", "Specification", "Requirement" …): all of it
        if (!parts.scope) {
            // (the one with the most real text: a photo saved as PDF gives only its file name and a web address)
            const named = files.filter((f) => SCOPE_FILE.test(f.name) && realText(f.text) >= 150).sort((a, b) => realText(b.text) - realText(a.text))[0];
            if (named) {
                const body = cleanWholeFile(named.text);
                const cutAt = body.length > 40000 ? body.lastIndexOf('\n', 40000) : -1;
                const a = shape(cutAt > 0 ? body.slice(0, cutAt) : body, 'A');
                if (a.text.length >= 60) parts.scope = { text: a.text, file_name: named.name, file_url: named.url, heading: 'the whole file', truncated: cutAt > 0, whole_file: true, ...(named.ocr ? { ocr: true } : {}) };
            }
        }
        // The officer's signature at the end of a scope ("(Abhishek Kumar) Maj DGM (ERG) For Comdt & MD") is not the scope
        if (parts.scope && parts.scope.text) {
            parts.scope.text = parts.scope.text.replace(/\n+\s*\(\s*[A-Z][A-Za-z.]+(?:\s+[A-Z][A-Za-z.]+){1,3}\s*\)[^\n]{0,40}(?:\n[^\n]{0,40}){0,4}\s*$/, '').trim();
        }
        // The buyer gave a scope file but it could not be read (a scan with OCR off or unreadable, or a failed download):
        // nothing else is put in its place — no item list, notice paragraph or other text that only looks like a scope.
        // The Assessment says the scope is in that file and links to it (user's request, 17 Dec 2026: GEM/2026/B/8391996
        // showed GeM's item list while its real scope was a scanned "Scope of Work" PDF)
        const scopeFileUnread = parts.scope ? null
            : (scanned.find((f) => SCOPE_FILE.test(f.name)) || (failedNames.find((n) => SCOPE_FILE.test(n)) ? { name: failedNames.find((n) => SCOPE_FILE.test(n)) } : null));
        // 2. GeM: the items, quantities and technical specifications in GeM's own bid document — also when another
        // portal's tender carries GeM's bid document as one of its files (Deendayal: "GeM-Bidding-10239456 …pdf")
        if (!parts.scope && !scopeFileUnread && !gemBidText) {
            const g = files.find((f) => /Bid Details/i.test(f.text) && /Technical Specifications/i.test(f.text) && /GEM\/\d{4}\/[BR]\//.test(f.text));
            if (g) gemBidText = g.text;
        }
        if (!parts.scope && !scopeFileUnread && gemBidText) {
            const g = gemItemsScope(gemBidText);
            // the bid document says the specification is in the buyer's own document ("Buyer Specification Document"):
            // that file, whole (stored as "Buyer attachment" / "Specification …")
            const buyerSpec = g && g.buyerSpec ? files.filter((f) => /buyer attachment|specification|spec\b|technical/i.test(f.name) && realText(f.text) >= 150).sort((a, b) => realText(b.text) - realText(a.text))[0] : null;
            if (buyerSpec) {
                const body = cleanWholeFile(buyerSpec.text);
                const cutAt = body.length > 40000 ? body.lastIndexOf('\n', 40000) : -1;
                const a = shape(cutAt > 0 ? body.slice(0, cutAt) : body, 'A');
                parts.scope = { text: `${g.text}\n\nThe buyer's specification document (“${buyerSpec.name}”):\n${a.text}`, file_name: buyerSpec.name, file_url: buyerSpec.url, heading: 'the buyer\'s specification document', truncated: cutAt > 0, whole_file: true };
            } else if (g && g.text) parts.scope = { text: g.text, file_name: 'GeM bid document', file_url: bidDoc && bidDoc.file_path, heading: 'items and technical specifications', truncated: false, from_bid_document: true };
        }
        // GeM reverse auction: the RA document has no EMD / value / opening date — they are in the
        // original bid document (the same tender, before the auction), read with GeM's own layout
        let gemOriginal = null;
        if (t.adapter_type === 'gem') {
            const orig = docs.find((d) => /original bid document/i.test(d.file_name || '') && d.file_path);
            if (orig) {
                try {
                    const { details, text: origText } = await require('./tenderDocuments.service').parseGemBidPdf(await S.download(orig.file_path));
                    delete details.pages;
                    if (Object.keys(details).length) gemOriginal = details;
                    // reverse auction: its items and specifications are in the original bid document (16 Dec 2026)
                    if (!parts.scope && !scopeFileUnread) {
                        const g = gemItemsScope(origText);
                        if (g && g.text) parts.scope = { text: g.text.replace("GeM's bid document", "GeM's original bid document (before the reverse auction)"), file_name: 'Original bid document', file_url: orig.file_path, heading: 'items and technical specifications', truncated: false, from_bid_document: true };
                    }
                } catch (e) { unreachable++; console.log(`[Reader] ${t.reference_no}: original bid document: ${e.message}`); }
            }
        }
        // 3. Last: the notice's own words on what is tendered — "DPA invites Expression of Interest for Restoration …",
        // "The Authority proposes to lease 6640 sq m …", "DCI invite bids online for chartering of DCI Dredge BH1 …" — for
        // leases, charters, EOIs and quotations that have no scope-of-work section (17 Dec 2026)
        if (!parts.scope && !scopeFileUnread && files.length) {
            const n = noticeScope([...files].sort((a, b) => readingRank(b) - readingRank(a)));
            if (n) parts.scope = { text: n.text, file_name: n.file.name, file_url: n.file.url, heading: 'what the notice invites bids for', truncated: n.truncated, from_notice: true, ...(n.file.ocr ? { ocr: true } : {}) };
        }
        // 4. The notice's "Name of work / Description of work" box ("NAME OF WORK — E-tender cum e-auction for allotment of
        // plot for the purpose of production of salt on 15 years lease")
        if (!parts.scope && !scopeFileUnread && files.length) {
            const w = nameOfWorkScope([...files].sort((a, b) => readingRank(b) - readingRank(a)));
            if (w) parts.scope = { text: w.text, file_name: w.file.name, file_url: w.file.url, heading: w.label, truncated: false, from_notice: true, name_of_work: true, ...(w.file.ocr ? { ocr: true } : {}) };
        }
        // 5. The bill of quantities' items of work, when that is all the tender gives ("BILL OF QUANTITIES — Description of
        // Items: Mobilization of all equipment … dredgers …") — 17 Dec 2026
        if (!parts.scope && !scopeFileUnread && files.length) {
            for (const f of [...files].sort((a, b) => readingRank(b) - readingRank(a))) {
                const sec = S.findSection(f.text, { heading: BOQ_H, start: /^[A-Z]/, maxChars: 6000 });
                if (sec) { const a = shape(sec.text, 'A'); parts.scope = { text: a.text, file_name: f.name, file_url: f.url, heading: sec.heading, truncated: sec.truncated, from_boq: true, ...(f.ocr ? { ocr: true } : {}) }; break; }
            }
        }
        const reading = {
            read_at: new Date().toISOString(),
            version: READER_VERSION,
            ...(ocrWasOff ? { ocr_off: true } : {}),
            // files that could not be downloaded (GeM's bot check, a slow portal): read again later, up to 3 times
            ...(unreachable ? { incomplete: unreachable, attempts: ((() => { try { return JSON.parse(t.tender_reading || '{}').attempts || 0; } catch { return 0; } })()) + 1 } : {}),
            ...(quick ? { partial: true } : {}),
            files: files.map((f) => ({ name: f.name, url: f.url, pages: f.pages, ...(f.in_zip ? { in_zip: true } : {}), ...(f.ocr ? { ocr: true } : {}), ...(f.ocr_pages ? { ocr_pages: f.ocr_pages } : {}) })),
            scanned, unreachable, facts, fact_source: factSource, parts,
            ...(zips.length ? { zips } : {}),
            ...(damaged.length ? { damaged } : {}),
            ...(gemOriginal ? { gem_original: gemOriginal } : {}),
            // the page headers left out — also taken out of text saved in a sheet before (assessment.service.js)
            ...(runningLines.size ? { running_lines: [...runningLines].slice(0, 30) } : {}),
        };
        // The scope note (status found / scanned / not_found / no_pdf) keeps working as before
        const scopeResult = { tried: candidates.map((d) => clean(d.file_name)), extracted_at: reading.read_at };
        if (parts.scope) Object.assign(scopeResult, { status: 'found', ...parts.scope });
        else if (scanned.length) { const sc = scanned.find((f) => SCOPE_FILE.test(f.name)) || scanned[0]; Object.assign(scopeResult, { status: 'scanned', file_name: sc.name, file_url: sc.url, pages: sc.pages, ...(ocrWasOff ? { ocr_off: true } : {}) }); }
        else if (!candidates.length) Object.assign(scopeResult, docs.length ? { status: 'not_found', tried: [], skipped: docs.map((d) => clean(d.file_name)).slice(0, 6) } : { status: 'no_pdf' });
        // "unreachable" only when nothing at all could be read (a damaged PDF inside a ZIP of
        // several does not make the whole tender unreachable)
        else if (!files.length && !scanned.length && unreachable) scopeResult.status = 'unreachable';
        else scopeResult.status = 'not_found';
        // A file could not be downloaded this time and no scope came out, but an earlier reading had one: that
        // scope stays (17 Dec 2026 — GeM's bot check made two bids lose a scope found before)
        let prevReading = null;
        try { prevReading = t.tender_reading ? JSON.parse(t.tender_reading) : null; } catch { prevReading = null; }
        if (unreachable && !parts.scope && prevReading && prevReading.parts && prevReading.parts.scope) {
            parts.scope = prevReading.parts.scope;
            Object.assign(scopeResult, { status: 'found', ...parts.scope });
        }
        if (scopeResult.status !== 'unreachable') {
            await S.save(tenderId, scopeResult);
            await pool.query('UPDATE tenders SET tender_reading = ? WHERE id = ?', [JSON.stringify(reading), tenderId]);
        } else {
            // No file could be downloaded this time (a portal's link expired, GeM's bot check …) — 16 Dec 2026: what was
            // read before stays (it used to be replaced by "unreachable", losing a scope already found). The earlier
            // reading is marked as tried, so it is tried again later — at most 3 times — not every few minutes.
            let prev = null;
            try { prev = t.tender_reading ? JSON.parse(t.tender_reading) : null; } catch { prev = null; }
            const attempts = ((prev && prev.attempts) || 0) + 1;
            const kept = prev
                ? { ...prev, incomplete: unreachable, attempts, ...(attempts >= 3 ? { version: READER_VERSION } : {}) }
                : { ...reading, incomplete: unreachable, attempts };
            await pool.query('UPDATE tenders SET tender_reading = ? WHERE id = ?', [JSON.stringify(kept), tenderId]);
            const [[had]] = await pool.query("SELECT JSON_UNQUOTE(JSON_EXTRACT(scope_extract, '$.status')) AS st FROM tenders WHERE id = ?", [tenderId]);
            if (!had || !had.st || had.st === 'unreachable') await S.save(tenderId, scopeResult);
        }
        console.log(`[Reader] ${t.reference_no}: ${files.length} file(s) read — facts: ${Object.keys(facts).join(', ') || 'none'}; parts: ${Object.keys(parts).join(', ') || 'none'}`);
        return reading;
    })().then((r) => { progress.delete(tenderId); return r; }, (e) => {
        progress.set(tenderId, { state: 'failed', error: e.message, at: Date.now() });
        throw e;
    }).finally(() => inFlight.delete(key));
    inFlight.set(key, job);
    return job;
}

async function cachedReading(tenderId) {
    await ensureColumn();
    const [[t]] = await pool.query('SELECT tender_reading FROM tenders WHERE id = ?', [tenderId]);
    try { return t && t.tender_reading ? JSON.parse(t.tender_reading) : null; } catch { return null; }
}

/*
 * The reader runs in a thread of its own (17 Dec 2026). Reading a large tender PDF and searching its text kept the
 * server's only thread busy for up to 6 s at a time on a fast computer — many times longer on Render's small free
 * server — so nothing else was answered meanwhile: pages timed out after 30 s, Render's 5-second health check failed
 * and Render restarted the server again and again (429 / 503 while it restarted). In its own thread the reader can be
 * slow without holding up sign-ins and pages. READER_THREAD=0 reads in the main thread (as before).
 */
let thread = null;
let jobSeq = 0;
const jobs = new Map();
const useThread = isMainThread && process.env.READER_THREAD !== '0';
function startThread() {
    thread = new Worker(require('path').join(__dirname, '../workers/readerThread.js'), {
        // its own small database pool, and a memory limit of its own (the free server has 512 MB in all)
        env: { ...process.env, DB_CONNECTION_LIMIT: '3' },
        // (no start options: a worker thread refuses memory options such as Render's --max-old-space-size=340)
        execArgv: [],
        resourceLimits: { maxOldGenerationSizeMb: 192 },
    });
    thread.on('message', (m) => {
        if (m.type === 'progress') { progress.set(m.id, m.p); return; }
        const j = jobs.get(m.job);
        if (!j) return;
        jobs.delete(m.job);
        if (m.ok) j.resolve(m.result); else j.reject(new Error(m.error));
    });
    thread.on('error', (e) => console.error('[Reader] reader thread failed:', e.message));
    thread.on('exit', (code) => {
        if (code) console.warn(`[Reader] reader thread stopped (code ${code}) — started again with the next reading`);
        thread = null;
        for (const [, j] of jobs) j.reject(new Error('the reader stopped (it is started again for the next reading)'));
        jobs.clear();
    });
}
/** Other heavy work done in the reader's thread: { task: 'parseGemBidPdf', payload: Buffer } → its result */
function inReaderThread(task, payload) {
    if (!thread) startThread();
    const job = ++jobSeq;
    return new Promise((resolve, reject) => {
        jobs.set(job, { resolve, reject });
        thread.postMessage({ job, task, payload });
    });
}
/** Read a tender's documents (see readTenderHere) — in the reader's thread */
async function readTender(tenderId, opts = {}) {
    if (!useThread) return readTenderHere(tenderId, opts);
    const key = opts.quick ? `${tenderId}#quick` : tenderId;
    if (inFlight.has(key)) return inFlight.get(key);
    if (opts.quick && inFlight.has(tenderId)) return inFlight.get(tenderId); // the full read is already on
    if (!thread) startThread();
    const job = ++jobSeq;
    const run = new Promise((resolve, reject) => {
        jobs.set(job, { resolve, reject });
        thread.postMessage({ job, tenderId, opts });
    }).then((r) => { progress.delete(tenderId); return r; }, (e) => {
        progress.set(tenderId, { state: 'failed', error: e.message, at: Date.now() });
        throw e;
    }).finally(() => inFlight.delete(key));
    inFlight.set(key, run);
    return run;
}

module.exports = { readTender, readTenderHere, inReaderThread, useReaderThread: () => useThread, readStatus, readAhead, warmUp, cachedReading, readFact, FACTS, shape, sectionsFrom, sortQualification, sentencesOf, ensureColumn, pdfsInZip };
