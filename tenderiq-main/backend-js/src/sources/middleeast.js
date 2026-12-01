"use strict";
/**
 * Middle East tenders, live from four official government portals:
 *   Saudi Arabia — Etimad (tenders.etimad.sa): visitor JSON API with a keyword search
 *   Kuwait       — Central Agency for Public Tenders (capt.gov.kw): "Opening tenders" pages
 *   Qatar        — Monaqasat (monaqasat.mof.gov.qa): ministries' available tenders pages
 *   Bahrain      — Tender Board (tenderboard.gov.bh): current public tenders web service
 *
 * NOTHING IS STORED IN THE DATABASE. Each portal's open tenders are kept in server
 * MEMORY and reloaded about once an hour (the portals are slow — Monaqasat takes
 * minutes — and small). A portal that fails keeps its last list and shows its error in
 * Admin → Sources; the others carry on.
 *
 * Titles are mostly Arabic. They are matched to TenderIQ's English categories through the
 * Arabic glossary in translate.js (dredging, port, breakwater, pipeline …) and translated
 * to English with OpenAI when a key with credits is configured.
 *
 * Etimad lets visitors read only 3 pages (72 tenders) of any list, so it is read as one
 * search per keyword (port / marine / dredging … in Arabic) rather than as a whole list.
 */
const https = require('https');
const tls = require('tls');
const axios = require('axios');
const cheerio = require('cheerio');
const { AppError } = require('../middleware/errorHandler');
const { detectCategories } = require('../services/category.service');
const { isPriorityText } = require('../services/priority.service');
const { glossaryKeywords, hasArabic, hasHebrew, translateTitles, translationEnabled } = require('./translate');
// Arabic or Hebrew text (not matched as English; glossary words + translation instead)
const isForeign = (text) => hasArabic(text) || hasHebrew(text);

const ID_PREFIX = 'me-';
const REGION = 'Middle East';
const COUNTRY_PREFIX = 'Middle East: ';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const MIN_MINUTES = 30; // these portals are slow; never more often than every 30 minutes
let SYNC_MS = 60 * 60 * 1000;
const PRIORITY_GROUP_CATS = new Set(['Dredging', 'Port', 'Jetty', 'Wharf', 'Breakwater', 'Harbour', 'Berth', 'Dock', 'Maritime',
    'Coastal', 'Waterway', 'Navigation', 'Lighthouse', 'Pipeline', 'Shipping', 'Cargo', 'Vessel', 'Tugboat', 'Shipbuilding', 'Ship Repair']);

// "Middle East", "Middle East: Qatar", and the plain country names from the full country list
const ME_COUNTRIES = ['Saudi Arabia', 'Kuwait', 'Qatar', 'Bahrain', 'United Arab Emirates', 'UAE', 'Oman', 'Jordan', 'Israel'];
const isMiddleEastRegion = (v) => v === REGION || String(v || '').startsWith(COUNTRY_PREFIX) || ME_COUNTRIES.includes(v);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (s) => String(s || '').replace(/[ \s]+/g, ' ').trim();
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

/** Gulf time (UTC+3) date parts → ISO */
function gulf(y, m, d, hh = 23, mm = 59, tz = '+03:00') {
    const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00${tz}`;
    const t = new Date(iso);
    return Number.isNaN(t.getTime()) ? null : t.toISOString();
}
/** "Jan. 10, 2027" / "14 Dec,2026" / "27, Nov,2026" → ISO (end of that day, Gulf time) */
function monthDate(text) {
    const s = clean(text).replace(/[.,]/g, ' ');
    let m = s.match(/([A-Za-z]{3,5})\s+(\d{1,2})\s+(\d{4})/);
    if (m && MONTHS[m[1].toLowerCase()]) return gulf(m[3], MONTHS[m[1].toLowerCase()], m[2]);
    m = s.match(/(\d{1,2})\s+([A-Za-z]{3,5})\s+(\d{4})/);
    if (m && MONTHS[m[2].toLowerCase()]) return gulf(m[3], MONTHS[m[2].toLowerCase()], m[1]);
    return null;
}
/** "09/12/2026" → ISO */
function dmy(text, hh, mm, tz) {
    const m = clean(text).match(/(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
    return m ? gulf(m[3], m[2], m[1], hh, mm, tz) : null;
}
/** "22/12/2026 10:00:00 AM" → ISO in that time zone */
function dmyTime(text, tz) {
    const m = clean(text).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)?/i);
    if (!m) return dmy(text, 23, 59, tz);
    let h = Number(m[4]);
    if (m[6]) { const pm = m[6].toUpperCase() === 'PM'; if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
    return gulf(m[3], m[2], m[1], h, m[5], tz);
}
// Monaqasat: some of its servers leave the DigiCert intermediate out of the chain → supply it
const QATAR_AGENT = new https.Agent({ ca: [...tls.rootCertificates, require('../scrapers/certs/digicertGlobalG2Intermediate')], keepAlive: true });
const num = (text) => { const n = Number(String(text || '').replace(/[^\d.]/g, '')); return n > 0 ? n : null; };
const shortHash = (s) => { let h = 0; for (const ch of String(s)) h = (h * 31 + ch.codePointAt(0)) >>> 0; return h.toString(36); };

async function http(health, config) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await httpOnce(health, config);
        }
        catch (err) {
            // "too many requests": slow down and try again
            if (/HTTP 429/.test(err.message) && attempt < 4) { await wait(30000 * attempt); continue; }
            // network errors and server errors: try again (the portals are slow and sometimes drop)
            if (attempt >= 3 || /HTTP 4\d\d|Cloudflare/.test(err.message)) throw err;
            await wait(5000 * attempt);
        }
    }
}

async function httpOnce(health, config) {
    const started = Date.now();
    health.calls++;
    try {
        const res = await axios({ timeout: 120000, responseType: 'text', ...config, headers: { 'User-Agent': UA, ...config.headers } });
        health.ok_calls++;
        health.last_ms = Date.now() - started;
        return res;
    }
    catch (err) {
        // Cloudflare's "Just a moment…" page: the portal's bot check refuses automated readers.
        // TenderIQ does not try to get around it — the portal is reported as not working.
        if (err.response && /Just a moment|cf-chl|challenge-platform/i.test(String(err.response.data || '').slice(0, 3000))) {
            throw new Error(`Refused by the site's Cloudflare bot check (HTTP ${err.response.status})`);
        }
        throw new Error(err.response ? `HTTP ${err.response.status}` : `Unreachable (${err.code || err.message})`);
    }
}

/* ------------------------------------------------------------------ */
/*  The four portals                                                   */
/* ------------------------------------------------------------------ */

// Etimad keyword searches (Arabic, plus a few English titles). Etimad matches anywhere in the
// title, so "بحري" also finds "بحرية" and "موانئ" finds "الموانئ".
const ETIMAD_TERMS = ['تجريف', 'تعميق', 'ميناء', 'موانئ', 'مرفأ', 'بحري', 'سفن', 'سفينة', 'قوارب', 'زوارق', 'الأمواج',
    'شاطئ', 'شواطئ', 'ساحل', 'سواحل', 'خط أنابيب', 'خطوط الأنابيب', 'مأخذ', 'مآخذ', 'مصب', 'تحلية', 'غوص',
    'هيدروغراف', 'منارة', 'ملاحة', 'خوازيق', 'نفق', 'أنفاق', 'حوض جاف', 'مرسى', 'رصيف بحري', 'marine', 'dredging', 'offshore'];

const PORTALS = {
    etimad: {
        country: 'Saudi Arabia',
        name: 'Etimad (Saudi Arabia)',
        website: 'https://tenders.etimad.sa/Tender/AllTendersForVisitor',
        lang: 'Arabic',
        currency: 'SAR',
        coverage: 'searched by port / marine / dredging keywords',
        // onPartial(list): called after each keyword, so the first load shows tenders as they come
        async load(health, onPartial) {
            const API = 'https://tenders.etimad.sa/Tender/AllSupplierTendersForVisitorAsync';
            const items = new Map();
            const now = Date.now();
            // One search at a time: Etimad answers HTTP 429 (too many requests) to parallel searches.
            // A whole load takes several minutes; onPartial shows the tenders found so far.
            let failed = 0;
            let lastError = null;
            const worker = async () => {
                for (const term of ETIMAD_TERMS) {
                    try { await searchTerm(term); }
                    catch (err) { failed++; lastError = err; console.warn(`[Middle East] Etimad "${term}": ${err.message}`); }
                    onPartial?.([...items.values()]);
                }
            };
            const searchTerm = async (term) => {
                for (let page = 1; page <= 3; page++) { // visitors get "unexpected error" from page 4
                    let res;
                    try {
                        res = await http(health, {
                            url: API, params: { PageSize: 24, PublishDateId: 5, PageNumber: page, MultipleSearch: term },
                            headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json' },
                        });
                    }
                    catch (err) {
                        // page 2 / 3 of a search sometimes answers HTTP 400 ("unexpected error"): no more pages
                        if (page > 1 && /HTTP 400/.test(err.message)) break;
                        throw err;
                    }
                    const data = JSON.parse(res.data);
                    const rows = Array.isArray(data.data) ? data.data : [];
                    const englishTerm = /^[a-z]+$/i.test(term) ? new RegExp(`\\b${term}`, 'i') : null;
                    let openHere = 0;
                    for (const t of rows) {
                        const title = clean(t.tenderName);
                        // isUGRP rows come from another platform and don't match the search
                        if (t.isUGRP || !title || !(englishTerm ? englishTerm.test(title) : title.includes(term))) continue;
                        const deadline = t.lastOfferPresentationDate ? new Date(`${t.lastOfferPresentationDate.slice(0, 19)}+03:00`).toISOString() : null;
                        if (!deadline || new Date(deadline).getTime() < now) continue;
                        openHere++;
                        items.set(String(t.tenderId), {
                            id: `etimad-${t.tenderId}`,
                            portal: 'etimad',
                            title,
                            reference: clean(t.referenceNumber) || null,
                            buyer: clean(t.agencyName) || null,
                            office: clean(t.branchName) || null,
                            type: [clean(t.tenderTypeName), clean(t.tenderActivityName)].filter(Boolean).join(' · ') || null,
                            date: t.submitionDate ? new Date(`${t.submitionDate.slice(0, 19)}+03:00`).toISOString() : null,
                            deadline,
                            opening: t.offersOpeningDate ? new Date(`${t.offersOpeningDate.slice(0, 19)}+03:00`).toISOString() : null,
                            fee: Number(t.condetionalBookletPrice) > 0 ? Number(t.condetionalBookletPrice) : null,
                            guarantee: null,
                            link: t.tenderIdString ? `https://tenders.etimad.sa/Tender/DetailsForVisitor?STenderId=${encodeURIComponent(t.tenderIdString)}` : this.website,
                        });
                    }
                    // Every page is filled with old, closed matches. A word with nothing open on page 1
                    // has nothing open on pages 2–3 either, so those are skipped (most words find
                    // nothing on a given day: ~60 requests a load instead of ~100). Words that do find
                    // open tenders are read in full (stopping at the first empty page lost ~10%).
                    if (rows.length < 24 || (page === 1 && !openHere)) break;
                    await wait(500);
                }
                await wait(500);
            };
            await worker();
            // a few keywords failing still gives a useful list; most failing means the portal isn't working
            if (failed > ETIMAD_TERMS.length / 2) throw lastError;
            return [...items.values()];
        },
    },

    capt: {
        country: 'Kuwait',
        name: 'Central Agency for Public Tenders (Kuwait)',
        website: 'https://capt.gov.kw/en/tenders/opening-tenders/',
        lang: 'Arabic',
        currency: 'KWD',
        coverage: 'all opening tenders',
        async load(health) {
            const items = [];
            const now = Date.now();
            for (let page = 1; page <= 30; page++) {
                const res = await http(health, { url: this.website, params: { page } });
                const $ = cheerio.load(res.data);
                const boxes = $('.content-box.tender-info');
                boxes.each((_, box) => {
                    const f = {};
                    $(box).find('.detail-list ul').each((__, ul) => {
                        const li = $(ul).find('li');
                        if (li.length >= 2) f[clean($(li[0]).text()).toLowerCase()] = clean($(li[1]).text());
                    });
                    const ref = f['tender no.'];
                    const title = f['tender subject'];
                    if (!ref || !title) return;
                    const deadline = monthDate(f['last date']);
                    if (deadline && new Date(deadline).getTime() < now) return;
                    items.push({
                        id: `capt-${shortHash(`${ref}|${f.organisation}`)}`,
                        portal: 'capt',
                        title,
                        reference: ref,
                        buyer: f.organisation || null,
                        office: null,
                        type: f['bidding type'] ? `${f['bidding type']} tender` : null,
                        date: monthDate(f['request date']),
                        deadline,
                        opening: null,
                        fee: num(f.price),
                        guarantee: num(f.insurance),
                        link: `${this.website}?page=${page}`,
                    });
                });
                const more = $(`a[href*="page=${page + 1}"]`).length > 0;
                if (!boxes.length || !more) break;
                await wait(1500);
            }
            return items;
        },
    },

    monaqasat: {
        country: 'Qatar',
        name: 'Monaqasat (Qatar)',
        website: 'https://monaqasat.mof.gov.qa/TendersOnlineServices/AvailableMinistriesTenders/1',
        lang: 'Arabic',
        currency: 'QAR',
        coverage: "all ministries' available tenders",
        async load(health) {
            const HOST = 'https://monaqasat.mof.gov.qa';
            const items = [];
            const now = Date.now();
            for (let page = 1; page <= 40; page++) {
                const res = await http(health, { url: `${HOST}/TendersOnlineServices/AvailableMinistriesTenders/${page}`, httpsAgent: QATAR_AGENT });
                const $ = cheerio.load(res.data);
                const cards = $('.row.custom-cards');
                cards.each((_, card) => {
                    const a = $(card).find('.card-title a[href*="TenderDetails/"]').first();
                    const title = clean(a.text());
                    const ref = clean($(card).find('.col-header .card-label').first().text());
                    if (!title || !ref) return;
                    const f = {};
                    $(card).find('.cards-row, .col-header').each((__, row) => {
                        const label = clean($(row).find('.card-label').first().text());
                        const value = clean($(row).find('.card-title').first().text());
                        if (label && value && !f[label]) f[label] = value;
                    });
                    const closeText = clean($(card).find('.circle-container .card-label').text());
                    const deadline = dmy(closeText.replace(/^.*?(\d{1,2}\/\d{1,2}\/\d{4}).*$/, '$1'));
                    if (deadline && new Date(deadline).getTime() < now) return;
                    const id = (a.attr('href').match(/TenderDetails\/(\d+)/) || [])[1];
                    items.push({
                        id: `monaqasat-${id || shortHash(ref)}`,
                        portal: 'monaqasat',
                        title,
                        reference: ref,
                        buyer: f['الجهة'] || null,
                        office: null,
                        type: [f['النوع'], f['نوع القطاع المطلوب']].filter(Boolean).join(' · ') || null,
                        date: dmy(f['تاريخ الطرح']),
                        deadline,
                        opening: null,
                        fee: num(f['قيمة الوثائق (رق)']),
                        guarantee: num(f['التأمين المؤقت (رق)']),
                        link: id ? `${HOST}/TendersOnlineServices/TenderDetails/${id}` : this.website,
                    });
                });
                // the pager links to the next page while there is one
                if (!cards.length || !$(`a[href$="/AvailableMinistriesTenders/${page + 1}"]`).length) break;
                await wait(1500);
            }
            return items;
        },
    },

    bahrain: {
        country: 'Bahrain',
        name: 'Tender Board (Bahrain)',
        website: 'https://www.tenderboard.gov.bh/Tenders/PublicTenders/',
        lang: 'English',
        currency: 'BHD',
        coverage: 'all current public tenders',
        async load(health) {
            const HOST = 'https://www.tenderboard.gov.bh';
            const home = await http(health, { url: this.website });
            const cookie = (home.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
            // the page's own request (single-quoted JSON, exactly as its script sends it)
            const body = (page) => `{'tenderNumber':'','ministry':'0','category':'0', 'tendertype':'0','closingDate_filter':'','publicTenderOnly':'true','prequalificationOnly':'false','auctionOnly':'true','sortingType':'0','listPage':'mainList', 'Page': '${page}','smeTendersOnly':'false','sectionName':''}`;
            const post = async (fn, page) => {
                const res = await http(health, {
                    method: 'post', url: `${HOST}/Templates/TenderBoardWebService.aspx/${fn}`, data: body(page),
                    transformRequest: [(d) => d],
                    headers: { Cookie: cookie, 'Content-Type': 'application/json; charset=UTF-8', Accept: 'application/json, text/javascript, */*; q=0.01', 'X-Requested-With': 'XMLHttpRequest', Referer: this.website, Origin: HOST },
                });
                const text = String(res.data);
                if (!text.trim().startsWith('{')) throw new Error('the tender service answered with a web page instead of data');
                return JSON.parse(text).d;
            };
            const pages = Math.min(Number(await post('GetCurrentPublicTenderPageCount', -1)) || 0, 80);
            const items = new Map();
            const now = Date.now();
            for (let page = 1; page <= pages; page++) {
                await wait(1200);
                const $ = cheerio.load(String(await post('GetCurrentPublicTenderByPage', page) || ''));
                $('.rows').each((_, row) => {
                    const col = (label) => clean($(row).find(`[data-label="${label}"]`).text());
                    const a = $(row).find('[data-label="No./Tender Subject"] a').first();
                    const ref = clean(a.find('span').first().text());
                    const title = clean(a.text().replace(a.find('span').first().text(), ''));
                    if (!ref || !title) return;
                    const deadline = monthDate(col('Closing Date'));
                    if (deadline && new Date(deadline).getTime() < now) return;
                    items.set(ref, {
                        id: `bahrain-${shortHash(ref)}`,
                        portal: 'bahrain',
                        title,
                        reference: ref,
                        buyer: col('Purchasing Authority') || null,
                        office: null,
                        type: col('Tender Type') ? `${col('Tender Type')} tender` : null,
                        date: monthDate(col('Publish Date')),
                        deadline,
                        opening: null,
                        fee: null,
                        guarantee: null,
                        link: a.attr('href') ? `${HOST}${a.attr('href')}` : this.website,
                    });
                });
            }
            return [...items.values()];
        },
    },

    uae: {
        country: 'United Arab Emirates',
        name: 'UAE Ministry of Finance',
        website: 'https://mof.gov.ae/en/public-finance/government-procurement/current-business-opportunities/',
        lang: 'English',
        currency: 'AED',
        coverage: 'federal tenders (current business opportunities)',
        async load(health) {
            // One plain table of the federal government's current tenders (titles English or Arabic);
            // each links to the Digital Procurement Platform (procurement.gov.ae), where bids are made
            const res = await http(health, { url: this.website });
            const $ = cheerio.load(res.data);
            const items = [];
            const now = Date.now();
            $('table tr').each((_, tr) => {
                const td = $(tr).find('td');
                if (td.length < 5) return;
                const ref = clean($(td[0]).text());
                const title = clean($(td[2]).text());
                if (!ref || !title) return;
                const deadline = dmyTime($(td[4]).text(), '+04:00');
                if (deadline && new Date(deadline).getTime() < now) return;
                items.push({
                    id: `uae-${ref.replace(/[^\w-]/g, '')}`,
                    portal: 'uae',
                    title,
                    reference: `RFQ ${ref}`,
                    buyer: clean($(td[1]).text()).replace(/\s*-\s*\([\d/]+\)\s*$/, '') || null,
                    office: null,
                    type: null,
                    date: dmyTime($(td[3]).text(), '+04:00'),
                    deadline,
                    opening: null,
                    fee: null,
                    guarantee: null,
                    link: $(td[5]).find('a').attr('href') || this.website,
                });
            });
            return items;
        },
    },

    oman: {
        country: 'Oman',
        name: 'Oman Tender Board',
        website: 'https://etendering.tenderboard.gov.om/product/publicDash?viewFlag=NewTenders&CTRL_STRDIRECTION=LTR',
        lang: 'English',
        currency: 'OMR',
        coverage: 'new tenders list',
        async load(health, onPartial) {
            // "New Tenders" list in English, ~52 rows a page (~41 pages; it also carries old, closed
            // tenders — dropped). The cut-off title in the table is complete in each row's hidden
            // "tendDesc" field. Search, filters and tender details need a hash the page script makes,
            // so they are not used: links go to the list.
            const items = new Map();
            const now = Date.now();
            let cookie = '';
            const seenRows = new Set();
            // Open tenders sit in the first ~18 pages; after that only closed ones (back to 2018).
            // Reading stops after 3 pages in a row with nothing open (~21 pages instead of ~43).
            let closedRun = 0;
            for (let page = 1; page <= 80; page++) {
                const before = items.size;
                const res = await http(health, { url: `${this.website}&pageNo=${page}`, headers: cookie ? { Cookie: cookie } : {} });
                if (res.headers['set-cookie']) cookie = res.headers['set-cookie'].map((x) => x.split(';')[0]).join('; ');
                const $ = cheerio.load(res.data);
                let rows = 0;
                $('table.display tbody tr').each((_, tr) => {
                    const cells = $(tr).find('td').map((__, x) => clean($(x).text())).get();
                    if (cells.length < 7 || !/^\d+\.$/.test(cells[0])) return;
                    // past the last page the portal repeats it: only rows not seen before count
                    if (seenRows.has(`${cells[0]}|${cells[1]}`)) return;
                    seenRows.add(`${cells[0]}|${cells[1]}`);
                    rows++;
                    const ref = cells[1];
                    const full = clean($(tr).find('input[id^="tendDesc"]').attr('value'));
                    const title = full || cells[2].replace(/\.{3,}$/, '');
                    const closing = (cells[6].match(/Bid Closing Date:\s*(\d{2}-\d{2}-\d{4})/) || [])[1];
                    const deadline = closing ? dmy(closing, 23, 59, '+04:00') : null;
                    if (!ref || !title || (deadline && new Date(deadline).getTime() < now)) return;
                    items.set(ref, {
                        id: `oman-${shortHash(ref)}`,
                        portal: 'oman',
                        title,
                        reference: ref,
                        buyer: cells[3] || null,
                        office: null,
                        type: [cells[5], cells[4].replace(/\s*\[.*\]\s*$/, '')].filter(Boolean).join(' · ') || null,
                        date: null,
                        deadline,
                        opening: null,
                        fee: num(cells[7]),
                        guarantee: num(cells[8]),
                        link: this.website,
                    });
                });
                onPartial?.([...items.values()]); // first load: show each page as it comes
                closedRun = items.size > before ? 0 : closedRun + 1;
                if (!rows || closedRun >= 3) break;
                await wait(800);
            }
            return [...items.values()];
        },
    },

    joneps: {
        country: 'Jordan',
        name: 'JONEPS (Jordan)',
        website: 'https://www.joneps.gov.jo/ep/invt/selectListTendInvitAL.do?menuId=EP03000000&upperMenuId=EP03020000&subMenuId=EP03020100',
        lang: 'Arabic',
        currency: 'JOD',
        coverage: 'all tender invitations with a future deadline',
        async load(health, onPartial) {
            // The public "Tender invitations" list: a session page (cookie + _csrf), then a form POST
            // with a deadline window (today … +1 year) and 100 rows a page (~4 pages). Use www. —
            // the bare host is very slow. Tender details open through the page's own form, so links
            // go to the list. Mostly Arabic titles.
            const H = 'https://www.joneps.gov.jo';
            let cookie = '';
            const get = async (url, data) => {
                const res = await http(health, {
                    method: data ? 'post' : 'get', url: H + url, data, timeout: 180000,
                    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
                });
                if (res.headers['set-cookie']) cookie = res.headers['set-cookie'].map((c) => c.split(';')[0]).join('; ');
                return String(res.data);
            };
            const first = await get(this.website.slice(H.length));
            const csrf = (first.match(/name="_csrf" value="([^"]+)"/) || [])[1];
            if (!csrf) throw new Error('the tender list page had no form token');
            const pad = (n) => String(n).padStart(2, '0');
            const d = new Date();
            const from = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
            const to = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear() + 1}`;
            const items = new Map();
            const now = Date.now();
            for (let page = 1; page <= 20; page++) {
                await wait(1500);
                const html = await get('/ep/invt/selectListTendInvitAL.do', new URLSearchParams({
                    _csrf: csrf, searchTendNm: '', recordCountPerPage: '100', currentPageNo: String(page),
                    searchStartSubmDlineDt: from, searchEndSubmDlineDt: to,
                }).toString());
                const $ = cheerio.load(html);
                let rows = 0;
                $('tr').each((_, tr) => {
                    const td = $(tr).find('td');
                    if (td.length !== 6 || !/fn_goDetail/.test($(td[0]).html() || '')) return;
                    rows++;
                    // tender no. | title | buyer | type | published | submission deadline
                    const [ref, title, buyer, type, published, closing] = td.toArray().map((x) => clean($(x).text()));
                    const deadline = dmy(closing, 23, 59, '+03:00');
                    if (!ref || !title || (deadline && new Date(deadline).getTime() < now)) return;
                    items.set(ref, {
                        id: `joneps-${ref.replace(/[^\w-]/g, '')}`,
                        portal: 'joneps',
                        title,
                        reference: ref,
                        buyer: buyer || null,
                        office: null,
                        type: type || null,
                        date: dmy(published, 12, 0, '+03:00'),
                        deadline,
                        opening: null,
                        fee: null,
                        guarantee: null,
                        link: this.website,
                    });
                });
                onPartial?.([...items.values()]);
                const lastPage = Math.max(1, ...[...html.matchAll(/fn_pageview\((\d+)\)/g)].map((m) => Number(m[1])));
                if (!rows || page >= lastPage) break;
            }
            return [...items.values()];
        },
    },

    israel: {
        country: 'Israel',
        name: 'Government Procurement Administration (Israel)',
        website: 'https://mr.gov.il/ilgstorefront/he/search/?q=%3AupdateDate%3Aarchive%3Afalse&s=TENDER',
        lang: 'Hebrew',
        currency: 'ILS',
        coverage: 'newest public tenders (open ones)',
        async load(health, onPartial) {
            // Server pages of 20 tender notices, newest update first (`&page=N`, from 0). The list
            // holds ~9,000 notices including closed ones, so it is read until 4 pages in a row have
            // nothing still open (max 40 pages). Hebrew; each notice has its own page.
            const HOST = 'https://mr.gov.il';
            const items = new Map();
            const now = Date.now();
            let emptyRun = 0;
            for (let page = 0; page < 40; page++) {
                const res = await http(health, { url: `${this.website}&page=${page}` });
                const $ = cheerio.load(res.data);
                const cards = $('.result-container');
                let open = 0;
                cards.each((_, el) => {
                    const e = $(el);
                    const a = e.find('a[href*="/p/"]').first();
                    const title = clean(a.text());
                    const field = (label) => { let v = ''; e.find('span').each((__, sp) => { if (!v && $(sp).text().includes(label)) v = clean($(sp).next().text()); }); return v; };
                    const m = clean(e.find('span.number.last-date').text()).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/);
                    const deadline = m ? gulf(m[3], m[2], m[1], m[4] ?? 23, m[5] ?? 59, '+02:00') : null;
                    if (!title || !a.attr('href') || (deadline && new Date(deadline).getTime() < now)) return;
                    open++;
                    const no = (a.attr('href').match(/\/p\/(\w+)/) || [])[1];
                    const procedure = field('הליך');
                    items.set(no, {
                        id: `israel-${no}`,
                        portal: 'israel',
                        title,
                        reference: procedure ? `${no} (procedure ${procedure})` : no,
                        buyer: field('שם המפרסם') || null,
                        office: null,
                        type: clean(e.find('h3').first().text()) || null,
                        date: dmy(field('תאריך פרסום'), 12, 0, '+02:00'),
                        deadline,
                        opening: null,
                        fee: null,
                        guarantee: null,
                        link: `${HOST}${a.attr('href')}`,
                    });
                });
                onPartial?.([...items.values()]);
                emptyRun = open ? 0 : emptyRun + 1;
                if (!cards.length || emptyRun >= 4) break;
                await wait(1500);
            }
            return [...items.values()];
        },
    },
};

/* ------------------------------------------------------------------ */
/*  Memory snapshot                                                    */
/* ------------------------------------------------------------------ */

const state = Object.fromEntries(Object.keys(PORTALS).map((k) => [k, {
    items: new Map(), loading: null, last_sync_at: null,
    health: { last_ok_at: null, last_ms: null, last_error: null, last_error_at: null, calls: 0, ok_calls: 0 },
}]));
let timer = null;

/** Categories + priority from English text (the glossary words of the Arabic title, or the English title). */
function classify(c) {
    const english = [c.title_en, isForeign(c.title) ? '' : c.title, glossaryKeywords(c.title)].filter(Boolean).join(' ');
    c.keywords_en = glossaryKeywords(c.title);
    c.categories = detectCategories(english).map((x) => x.category).slice(0, 4);
    // 2 = dredging / dredging-related (first of all), 1 = marine sectors, 0 = rest
    const top = isPriorityText(english) || c.categories.some((x) => PRIORITY_GROUP_CATS.has(x));
    c.is_priority = require('../services/priority.service').isDredgingText(english) || c.categories.includes('Dredging') ? 2 : top ? 1 : 0;
    c.search_text = `${c.title} ${c.title_en || ''} ${c.keywords_en} ${c.reference || ''} ${c.buyer || ''} ${PORTALS[c.portal].country}`.toLowerCase();
}

/* ------------------------------------------------------------------ */
/*  Disk cache: the last good lists, so a restart shows tenders at once */
/* ------------------------------------------------------------------ */
// Not the database: a small gzip file on the server's own disk (LIVE_CACHE_DIR, default the
// system temp folder). After a restart the lists are shown from it immediately and replaced
// by fresh ones as each portal finishes. Lists older than 24 hours are not used. Hosts with a
// disk that is wiped on every start (Render's free plan after sleeping) start empty as before.
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const CACHE_FILE = path.join(process.env.LIVE_CACHE_DIR || path.join(require('os').tmpdir(), 'tenderiq-live-cache'), 'middleeast.json.gz');
const CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SAVED_FIELDS = ['id', 'portal', 'title', 'title_en', 'reference', 'buyer', 'office', 'type', 'date', 'deadline', 'opening', 'fee', 'guarantee', 'link'];
let saveTimer = null;

function saveCacheSoon() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        try {
            const portals = {};
            for (const [k, st] of Object.entries(state)) {
                if (!st.last_sync_at || st.from_cache) continue; // only lists read fresh from the portal
                portals[k] = { at: st.last_sync_at, items: [...st.items.values()].map((c) => Object.fromEntries(SAVED_FIELDS.map((f) => [f, c[f] ?? null]))) };
            }
            // keep portals that weren't refreshed yet from the previous file
            const old = readCacheFile();
            for (const [k, v] of Object.entries(old?.portals || {})) if (!portals[k] && PORTALS[k]) portals[k] = v;
            fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
            fs.writeFileSync(CACHE_FILE, zlib.gzipSync(JSON.stringify({ v: 1, portals })));
        }
        catch (err) {
            console.warn('[Middle East] could not save the cache:', err.message);
        }
    }, 5000);
    saveTimer.unref?.();
}

function readCacheFile() {
    try { return JSON.parse(zlib.gunzipSync(fs.readFileSync(CACHE_FILE)).toString('utf8')); }
    catch { return null; }
}

/** Fill memory from the cache file (portals still empty only). */
function loadCache() {
    const data = readCacheFile();
    if (!data?.portals) return;
    const now = Date.now();
    let n = 0;
    for (const [k, v] of Object.entries(data.portals)) {
        const st = state[k];
        if (!st || st.items.size || st.last_sync_at || now - new Date(v.at).getTime() > CACHE_MAX_AGE_MS) continue;
        for (const c of v.items || []) {
            if (c.deadline && new Date(c.deadline).getTime() < now) continue; // closed since
            classify(c);
            st.items.set(c.id, c);
        }
        st.last_sync_at = v.at;
        st.from_cache = true;
        n += st.items.size;
    }
    if (n) console.log(`[Middle East] ${n} tenders shown from the cache while the portals are read again`);
}

async function syncPortal(key) {
    const st = state[key];
    if (st.loading) return st.loading;
    st.loading = (async () => {
        const p = PORTALS[key];
        try {
            // First load after a start: show tenders while the rest are still being read
            const onPartial = (partial) => {
                if (st.last_sync_at) return; // a reload keeps showing the previous full list instead
                for (const c of partial) if (!st.items.has(c.id)) { c.title_en = null; classify(c); st.items.set(c.id, c); }
            };
            // (on Render a few portal lists at a time, slow-but-small ones at once — see loadLimit.js)
            const list = await require('./loadLimit').limited(!p.light, () => p.load(st.health, onPartial));
            const translated = await translateTitles(list.filter((c) => isForeign(c.title)).map((c) => ({ key: `me-title-${c.id}`, text: c.title })));
            st.items.clear();
            for (const c of list) {
                c.title_en = translated.get(`me-title-${c.id}`) || null;
                classify(c);
                st.items.set(c.id, c);
            }
            st.last_sync_at = new Date().toISOString();
            st.from_cache = false;
            st.health.last_ok_at = st.last_sync_at;
            st.health.last_error = null;
            require('../services/sourceHealth.service').recordLive('middleeast', key, p.name, { found: list.length });
            console.log(`[Middle East] ${p.name}: ${st.items.size} open tenders (${[...st.items.values()].filter((c) => c.is_priority).length} in the marine sectors)`);
            saveCacheSoon();
        }
        catch (err) {
            // keep the last good list
            st.health.last_error = err.message;
            require('../services/sourceHealth.service').recordLive('middleeast', key, PORTALS[key].name, { error: err.message });
            st.health.last_error_at = new Date().toISOString();
            console.error(`[Middle East] ${p.name} failed: ${err.message}`);
            // nothing loaded yet: try again in 10 minutes instead of waiting for the hourly reload
            // (not for a bot-check refusal — that won't change in 10 minutes)
            if (!st.last_sync_at && timer && !/Cloudflare/.test(err.message)) setTimeout(() => syncPortal(key).catch(() => {}), 10 * 60 * 1000).unref?.();
        }
    })().finally(() => { st.loading = null; });
    return st.loading;
}

/** Read every portal again. */
let syncing = null;
function sync() {
    if (!syncing) {
        // Every portal in parallel: each is a different site, so this doesn't load any one of them
        // more, and a quick portal (UAE, Kuwait's refusal) never waits behind a slow one (Etimad, Oman)
        syncing = Promise.all(Object.keys(PORTALS).map((k) => syncPortal(k))).finally(() => { syncing = null; });
    }
    return syncing;
}

function warmUp() {
    loadCache(); // last good lists at once, replaced as each portal is read again
    sync().catch(() => {});
    if (!timer) {
        timer = setInterval(() => sync().catch(() => {}), SYNC_MS);
        timer.unref?.();
    }
}
function stopSync() {
    if (timer) clearInterval(timer);
    timer = null;
}
function setSyncMinutes(minutes) {
    const m = Number(minutes) || 60;
    SYNC_MS = Math.min(180, Math.max(MIN_MINUTES, m < MIN_MINUTES ? 60 : m)) * 60 * 1000;
    if (timer) { stopSync(); warmUp(); }
}

const anyLoaded = () => Object.values(state).some((s) => s.last_sync_at || s.items.size);
/** Countries whose first load is still running (shown on the Tenders page). */
const stillLoading = () => Object.entries(state).filter(([, s]) => !s.last_sync_at && s.loading).map(([k]) => PORTALS[k].country);
async function ready(waitMs = 25000) {
    if (anyLoaded()) return;
    await Promise.race([sync(), wait(waitMs)]);
    if (!anyLoaded()) throw new AppError('Middle East tenders are loading (first load after the server starts takes a few minutes). Please try again shortly.', 503);
}

const allItems = () => Object.values(state).flatMap((s) => [...s.items.values()]);

/* ------------------------------------------------------------------ */
/*  Filtering + mapping                                                */
/* ------------------------------------------------------------------ */

// Country words people type in the search or City box ("saudi", "qatar", "ksa", "قطر" …)
const COUNTRY_WORDS = {
    'Saudi Arabia': ['saudi arabia', 'saudi', 'saudia', 'ksa', 'السعودية'],
    Kuwait: ['kuwait', 'kuwet', 'kuwayt', 'الكويت'],
    Qatar: ['qatar', 'katar', 'qater', 'قطر'],
    Bahrain: ['bahrain', 'baharain', 'bahrein', 'behrain', 'البحرين'],
    'United Arab Emirates': ['united arab emirates', 'uae', 'u.a.e', 'emirates', 'الإمارات'],
    Jordan: ['jordan', 'jorden', 'jordon', 'الأردن', 'الاردن'],
    Israel: ['israel', 'isreal', 'israil', 'ישראל'],
    Oman: ['oman', 'sultanate of oman'], // (not Arabic عمان: also Amman and "workers")
};
// Main cities and ports → their country; the other spellings are looked for in the tender text
// (a city typed in the search or City box shows that country's tenders, the ones naming the
// city first — titles are mostly Arabic / Hebrew, so the city's own spellings are included).
const CITY_WORDS = {
    'Saudi Arabia': [['riyadh', 'riyad', 'الرياض'], ['jeddah', 'jedda', 'jiddah', 'جدة', 'جده'], ['dammam', 'الدمام'], ['mecca', 'makkah', 'مكة'],
        ['medina', 'madinah', 'المدينة'], ['jubail', 'الجبيل'], ['yanbu', 'ينبع'], ['jazan', 'jizan', 'جازان'], ['khobar', 'الخبر'], ['neom', 'نيوم'], ['tabuk', 'تبوك'], ['ras al-khair', 'ras al khair', 'رأس الخير']],
    Kuwait: [['kuwait city', 'مدينة الكويت'], ['shuwaikh', 'الشويخ'], ['shuaiba', 'الشعيبة'], ['subiya', 'الصبية'], ['doha port']],
    Qatar: [['doha', 'الدوحة'], ['hamad port', 'ميناء حمد'], ['ras laffan', 'راس لفان', 'رأس لفان'], ['mesaieed', 'مسيعيد'], ['lusail', 'لوسيل'], ['al khor', 'الخور']],
    Bahrain: [['manama', 'المنامة'], ['muharraq', 'المحرق'], ['sitra', 'سترة'], ['khalifa bin salman port', 'ميناء خليفة'], ['mina salman', 'ميناء سلمان']],
    'United Arab Emirates': [['abu dhabi', 'أبوظبي', 'أبو ظبي'], ['dubai', 'دبي'], ['sharjah', 'الشارقة'], ['ajman', 'عجمان'], ['fujairah', 'الفجيرة'], ['ras al khaimah', 'رأس الخيمة'], ['umm al quwain', 'أم القيوين']],
    Oman: [['muscat', 'مسقط'], ['sohar', 'صحار'], ['duqm', 'الدقم'], ['salalah', 'صلالة'], ['suwaiq', 'السويق'], ['nizwa', 'نزوى']],
    Jordan: [['amman', 'عمان', 'عمّان'], ['aqaba', 'العقبة'], ['irbid', 'اربد', 'إربد'], ['zarqa', 'الزرقاء'], ['madaba', 'مادبا'], ['mafraq', 'المفرق']],
    Israel: [['tel aviv', 'תל אביב'], ['jerusalem', 'ירושלים'], ['haifa', 'חיפה'], ['ashdod', 'אשדוד'], ['eilat', 'אילת'], ['beersheba', 'beer sheva', 'באר שבע'], ['hadera', 'חדרה']],
};
const wordRx = (words) => new RegExp(`(^|[^\\p{L}])(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?=[^\\p{L}]|$)`, 'iu');
const COUNTRY_RX = Object.entries(COUNTRY_WORDS).map(([country, words]) => [country, wordRx(words)]);
const CITY_RX = Object.entries(CITY_WORDS).flatMap(([country, cities]) => cities.map((names) => ({ country, rx: wordRx([names[0]]), names })));

/** Edit distance (small words only) — "jorden" / "qattar" still find the country. */
function editDistance(a, b) {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        // two letters swapped ("bahrian", "kuwiat") count as one mistake
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
    return d[a.length][b.length];
}
const COUNTRY_NAMES = Object.keys(COUNTRY_WORDS).map((c) => [c, c.toLowerCase()]).concat([['Saudi Arabia', 'saudi'], ['Bahrain', 'bahrain']]);

/**
 * { country, rest, city } when the text names one of the Middle East countries or cities, else null.
 * city: the spellings to look for in the tender text (when a city was named).
 */
function countryInText(text) {
    const s = String(text || '');
    for (const [country, rx] of COUNTRY_RX) {
        if (rx.test(s)) return { country, rest: s.replace(rx, ' ').replace(/\s+/g, ' ').trim(), city: null };
    }
    for (const c of CITY_RX) {
        if (c.rx.test(s)) return { country: c.country, rest: s.replace(c.rx, ' ').replace(/\s+/g, ' ').trim(), city: c.names };
    }
    // one wrong / missing / extra letter in a country name of 5+ letters ("jorden", "baharain",
    // "qattar"). Not "oman": "woman" / "roman" are one letter away.
    const words = s.split(/\s+/).filter(Boolean);
    for (const w of words) {
        const lw = w.toLowerCase();
        if (lw.length < 4 || !/^[a-z]+$/.test(lw)) continue;
        if (/^(woman|women|roman|brain|drain|train)$/.test(lw)) continue;
        for (const [country, name] of COUNTRY_NAMES) {
            if (name.includes(' ') || name.length < 5) continue;
            if (editDistance(lw, name) <= 1) {
                return { country, rest: words.filter((x) => x !== w).join(' '), city: null };
            }
        }
    }
    return null;
}

/** Country of a Region value: "Middle East: Qatar" or plain "Qatar" (the country list). */
function regionCountry(region) {
    const r = String(region || '');
    if (r.startsWith(COUNTRY_PREFIX)) return r.slice(COUNTRY_PREFIX.length);
    if (Object.keys(COUNTRY_WORDS).includes(r)) return r;
    return r === 'UAE' ? 'United Arab Emirates' : null;
}

function openNotices({ region, city, category, search } = {}) {
    const now = new Date().toISOString();
    let country = regionCountry(region);
    let q = (search || '').trim();
    // "qatar", "saudi port", "dredging bahrain" → that country (+ the other words as the search)
    // A named city ("amman", "jeddah") picks its country; tenders mentioning the city come first
    let cityNames = null;
    const inSearch = countryInText(q);
    if (inSearch && (!country || country === inSearch.country)) { country = inSearch.country; q = inSearch.rest; cityNames = inSearch.city; }
    // The City box: a country or city name picks the country; anything else is looked for in the text
    let cityQ = (city || '').trim().toLowerCase();
    const inCity = countryInText(cityQ);
    if (inCity && (!country || country === inCity.country)) { country = inCity.country; cityQ = inCity.rest; cityNames = inCity.city || cityNames; }
    // Arabic searches match as typed; English ones through the smart search (synonyms) on the
    // English glossary words of each title
    const matches = isForeign(q) ? (s) => s.includes(q.toLowerCase()) : require('../services/search.service').matcher(q);
    // Every open tender is listed (marine-sector ones first, see searchTenders), so the
    // "All Middle East" total is the sum of the countries
    const list = allItems().filter((c) => (!c.deadline || c.deadline >= now)
        && (!country || PORTALS[c.portal].country === country)
        && (!cityQ || c.search_text.includes(cityQ))
        && (!category || (category === 'Procurement' && /توريد|supply/i.test(c.title)) || c.categories.includes(category))
        && (!q || matches(c.search_text)));
    // tenders that name the city (in any of its spellings) are sorted first in searchTenders
    const cityHit = cityNames ? new Set(list.filter((c) => cityNames.some((n) => c.search_text.includes(n.toLowerCase()))).map((c) => c.id)) : null;
    return Object.assign(list, { cityHit });
}

function toTender(c) {
    const p = PORTALS[c.portal];
    return {
        id: `${ID_PREFIX}${c.id}`,
        is_live: true,
        live_source: p.name,
        title: c.title_en || c.title,
        original_title: c.title_en ? c.title : null,
        original_language: p.lang === 'English' ? null : p.lang,
        title_keywords: c.title_en || !isForeign(c.title) ? null : c.keywords_en || null,
        reference_number: c.reference || c.id,
        reference_no: c.reference || c.id,
        organization: c.buyer || '',
        client_name: c.buyer || '',
        issued_by: c.office || null,
        category: c.categories[0] || 'General',
        categories: c.categories,
        tags: c.categories,
        tender_type: c.type || 'open',
        procedure: c.type || null,
        status: 'new',
        internal_status: 'new',
        estimated_value: null,
        currency: p.currency,
        tender_fee: c.fee,
        emd_amount: c.guarantee,
        published_date: c.date,
        submission_deadline: c.deadline || '',
        submission_end_date: c.deadline,
        closing_date: c.deadline,
        city: null,
        location: p.country,
        country: p.country,
        source_name: p.name,
        source_label: `${p.name} — shown live`,
        source_url: c.link,
        is_priority: c.is_priority,
        priority_level: c.is_priority === 2 ? 5 : c.is_priority ? 4 : 0,
        is_shortlisted: false,
        created_at: c.date,
    };
}

async function searchTenders({ region, city, category, search, page = 1, pageSize = 20, sortBy } = {}) {
    await ready();
    const list = openNotices({ region, city, category, search });
    // Tenders naming the searched city first, then marine-sector (priority) ones, then the rest
    const cityFirst = (a, b) => (list.cityHit ? Number(list.cityHit.has(b.id)) - Number(list.cityHit.has(a.id)) : 0);
    // then the closest matches to the search (the words typed in the English title)
    const rel = require('../services/search.service').relevance(search);
    const score = new Map(String(search || '').trim() ? list.map((c) => [c.id, rel(c.title_en || c.title)]) : []);
    const pri = (a, b) => cityFirst(a, b) || ((score.get(b.id) || 0) - (score.get(a.id) || 0)) || Number(b.is_priority) - Number(a.is_priority);
    if (sortBy === 'submission_deadline' || sortBy === 'submission_end_date') list.sort((a, b) => pri(a, b) || String(a.deadline).localeCompare(String(b.deadline)));
    else list.sort((a, b) => pri(a, b) || String(b.date).localeCompare(String(a.date)));
    const size = Math.min(Math.max(Number(pageSize) || 20, 1), 100);
    const pageNo = Math.max(Number(page) || 1, 1);
    const synced = Object.values(state).map((s) => s.last_sync_at).filter(Boolean).sort();
    // + World Bank notices of these countries (e.g. Jordan), so a country is one entry in the
    // Region dropdown with all its tenders; listed after the portals' own tenders
    const named = countryInText(search);
    const wbCountry = regionCountry(region) || named?.country;
    // one entry per tender: a World Bank notice that is also on the country's portal is listed once
    const all = require('./dedupe').dedupe(list.map(toTender).concat(require('./worldbank').tendersFor(wbCountry ? [wbCountry] : Object.keys(COUNTRY_WORDS),
        { city, category, search: named ? named.rest : search })));
    return {
        items: all.slice((pageNo - 1) * size, pageNo * size),
        total: all.length,
        page: pageNo,
        page_size: size,
        total_pages: Math.max(1, Math.ceil(all.length / size)),
        live_source: 'Middle East',
        synced_at: synced[0] || null,
        // e.g. ['Saudi Arabia']: first load after a server start still running — the list grows
        loading_countries: stillLoading(),
        default_sectors: false, // every open tender is listed, marine-sector ones first
        priority_total: list.filter((c) => c.is_priority).length,
    };
}

/** Countries with open tenders (for the Region dropdown). */
function countries() {
    return Object.entries(PORTALS).map(([k, p]) => {
        const items = [...state[k].items.values()];
        const st = state[k];
        return {
            value: `${COUNTRY_PREFIX}${p.country}`,
            label: `${p.country} (${p.name.replace(/ \(.*\)$/, '')})`,
            open: items.length,
            priority: items.filter((c) => c.is_priority).length,
            status: st.last_sync_at ? 'ok' : st.loading ? 'loading' : st.health.last_error ? 'not working' : 'loading',
        };
    });
}

function find(id) {
    const key = String(id || '').slice(ID_PREFIX.length);
    for (const s of Object.values(state)) if (s.items.has(key)) return s.items.get(key);
    return null;
}

async function getTender(id) {
    await ready();
    const c = find(id);
    if (!c) throw new AppError('This tender is no longer listed as open on its portal (or the list is reloading).', 404);
    const p = PORTALS[c.portal];
    const t = toTender(c);
    const lines = [
        c.title,
        c.title_en ? `English: ${c.title_en}` : (t.title_keywords ? `Keywords (English): ${t.title_keywords}` : null),
        c.buyer ? `Buyer: ${c.buyer}` : null,
        c.type ? `Type: ${c.type}` : null,
        c.fee ? `Tender documents fee: ${c.fee.toLocaleString()} ${p.currency}` : null,
        c.guarantee ? `Bid bond / guarantee: ${c.guarantee.toLocaleString()} ${p.currency}` : null,
        c.opening ? `Offers opening: ${c.opening.slice(0, 10)}` : null,
    ].filter(Boolean).join('\n');
    return {
        ...t,
        description: lines,
        original_description: null,
        translated: !!c.title_en,
        translation_available: translationEnabled(),
        scope_of_work: lines,
        name_of_work: t.title,
        how_to_apply: {
            deadline: c.deadline,
            procedure: c.type,
            submission_url: p.website,
            documents_url: c.link,
            notice_url: c.link,
            notice_pdf_url: null,
            notice_label: `Tender on ${p.name}`,
            submission_note: `Bids are submitted on ${p.name}. Register there as a supplier (foreign companies often need a local agent or registration), buy the tender documents, then submit before the deadline.`,
            buyer: { name: c.buyer, contact_name: null, email: null, phone: null, website: p.website, address: p.country },
            language_note: p.lang === 'English' ? `From ${p.name}.`
                : c.title_en ? `Title translated from ${p.lang} automatically — check the original before bidding.`
                    : `Listed in ${p.lang} (automatic translation not available — the English keywords come from TenderIQ's glossary).`,
        },
    };
}

async function getDocuments(id) {
    const t = await getTender(id);
    const items = [{ id: 'notice', file_name: `Tender on ${t.source_name}`, file_type: 'web', file_url: t.source_url, kind: 'bid' }];
    if (t.how_to_apply.submission_url && t.how_to_apply.submission_url !== t.source_url) {
        items.push({ id: 'portal', file_name: `${t.source_name} — tender list`, file_type: 'web', file_url: t.how_to_apply.submission_url, kind: 'buyer' });
    }
    return {
        items,
        required_documents: [],
        details: {},
        source: { name: t.source_name, type: 'middleeast', url: t.source_url, can_fetch: false, live: true },
        fetched_at: null,
        fetch_error: null,
        notice_text: t.description,
        notice_text_original: null,
        note: {
            text: `Shown live from ${t.source_name}, nothing is stored. Tender documents are sold / downloaded on the portal after registering as a supplier.`,
            link: t.source_url,
            link_label: `Open on ${t.source_name}`,
        },
    };
}

async function countMiddleEast() {
    if (!anyLoaded()) return null;
    return openNotices({ region: REGION }).length;
}

async function sourceInfo({ fresh = false, offline = false } = {}) {
    if (fresh && !offline) await sync().catch(() => {});
    const ok = anyLoaded();
    const failing = Object.entries(state).filter(([, s]) => s.health.last_error).map(([k, s]) => `${PORTALS[k].name}: ${s.health.last_error}`);
    const calls = Object.values(state).reduce((a, s) => a + s.health.calls, 0);
    const okCalls = Object.values(state).reduce((a, s) => a + s.health.ok_calls, 0);
    const lastOk = Object.values(state).map((s) => s.health.last_ok_at).filter(Boolean).sort().pop() || null;
    return {
        id: 'mideast',
        short_name: 'Middle East',
        adapter: 'middleeast',
        name: 'Middle East portals (Etimad, Monaqasat, Bahrain, UAE, Oman, Jordan, Israel, CAPT Kuwait)',
        type: 'live',
        base_url: 'tenders.etimad.sa · monaqasat.mof.gov.qa · tenderboard.gov.bh · mof.gov.ae · etendering.tenderboard.gov.om · joneps.gov.jo · mr.gov.il · capt.gov.kw',
        website: PORTALS.etimad.website,
        open_path: `/tenders?country=${encodeURIComponent(REGION)}`,
        region_label: 'Middle East',
        coverage: Object.entries(PORTALS).map(([k, p]) => `${p.country}: ${state[k].last_sync_at ? `${state[k].items.size} open` : state[k].loading ? `loading (${state[k].items.size} so far)` : state[k].health.last_error ? 'not working' : 'loading'}`).join(' · '),
        storage: `Not stored — kept in server memory, reloaded every ${SYNC_MS / 60000} minutes`,
        api_key: 'Not needed',
        status: ok ? (failing.length ? 'degraded' : 'online') : Object.values(state).some((s) => s.loading) ? 'loading' : 'unreachable',
        open_tenders: await countMiddleEast(),
        open_all: ok ? allItems().length : null,
        response_ms: Object.values(state).map((s) => s.health.last_ms).filter(Boolean).pop() || null,
        last_ok_at: lastOk,
        last_sync_at: lastOk,
        last_error: failing.join(' · ') || null,
        calls_since_start: calls,
        success_rate: calls ? Math.round((okCalls / calls) * 100) : null,
        checked_at: new Date().toISOString(),
    };
}

const status = async () => Object.fromEntries(Object.entries(state).map(([k, s]) => [k, {
    open: s.items.size, priority: [...s.items.values()].filter((c) => c.is_priority).length,
    last_sync_at: s.last_sync_at, last_error: s.health.last_error,
}]));

module.exports = {
    REGION, COUNTRY_PREFIX, isMiddleEastRegion, countryInText, ME_COUNTRIES, isLiveId: (id) => String(id || '').startsWith(ID_PREFIX),
    warmUp, stopSync, setSyncMinutes, sync, syncPortal, searchTenders, getTender, getDocuments, countMiddleEast, countries, sourceInfo, status,
    PORTALS, state,
    // the Refresh button: which tenders are listed now (to count new ones after a sync)
    liveIds: () => Object.values(state).flatMap((st) => [...st.items.keys()]),
};
