"use strict";
/**
 * Andhra Pradesh e-Procurement portal (tender.apeprocurement.gov.in) — chosen departments.
 *
 * The portal's "Current Tenders → More…" page fills its table from a plain GET:
 *   GET /TenderDetailsHomeJson.html?<search form fields>&sEcho&iDisplayStart&iDisplayLength…
 *   → base64 text of JSON { iTotalRecords, iTotalDisplayRecords, aaData: [[
 *        "<Department>-<Office>", "<Tender ID>", "<Tender notice no>", "<WORKS|PRODUCTS|SERVICES>",
 *        "<Name of work>", "₹ 2,95,07,88,956", "18/11/2026 05:00 PM" (start), "03/12/2026 03:00 PM" (closing),
 *        "<action links>" ]] }
 * It needs a portal session first: GET / → POST login.html → POST TenderDetailsHome.html
 * (the same three pages a browser opens; each carries the page's CSRF token). One request
 * gives every current tender (about 1,000), filtered here.
 *
 * config.departments: department names (start of column 1) whose tenders are all kept —
 *   'PORT DEPARTMENT' is the Andhra Pradesh Maritime Board (offices "…, APMB, …").
 * config.buyers: [{ match, name }] the buyer to show for a department (regex on the department).
 * config.marineFromAll: also keep other departments' tenders whose work is clearly marine
 *   (dredging, harbour, jetty, breakwater, sea wall …).
 * Bids: on the portal itself (sign in as a contractor); search the Tender ID there.
 */
const axios = require('axios');
const { BaseAdapter } = require('../base/baseAdapter');

const HOST = 'https://tender.apeprocurement.gov.in';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const clean = (s) => String(s || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/[ \s]+/g, ' ').trim();
const norm = (s) => clean(s).toLowerCase();

// Work that is clearly marine, whatever department tenders it. Not bare "port" (substations,
// "transport", "report"), not "boat" (temple / lake boating), not "desilting" (sewers, drains).
const MARINE = /\b(dredg\w*|harbou?rs?|fishing harbou?r|fish landing|jett(y|ies)|breakwaters?|groynes?|sea ?walls?|wharf|wharves|berths?|quay|coastal protection|shore protection|beach nourishment|marine|maritime|inland waterways?|navigation channel|seaport|sea port)\b/i;

// …and town water / sewer works that only mention a jetty or a vessel in passing
const NOT_MARINE = /\b(ugd|manholes?|sewer\w*|sewage|drinking water|water tankers?|bore ?wells?)\b/i;

/** "03/12/2026 03:00 PM" (India time) → Date */
function ist(text) {
    const m = clean(text).match(/^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})\s*([AP]M)?)?/i);
    if (!m) return undefined;
    let h = Number(m[4] ?? 23);
    const min = m[5] ?? '59';
    if (m[6]) { const pm = m[6].toUpperCase() === 'PM'; if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
    const d = new Date(`${m[3]}-${m[2]}-${m[1]}T${String(h).padStart(2, '0')}:${min}:00+05:30`);
    return Number.isNaN(d.getTime()) ? undefined : d;
}

/** "₹ 2,95,07,88,956" → 2950788956 */
function money(text) {
    const n = Number(clean(text).replace(/[^\d.]/g, ''));
    return n > 0 ? n : null;
}

const token = (html) => (String(html).match(/name="CSRFToken" value="([^"]+)"/) || [])[1] || '';

// The search form the list page sends (in its order), all empty except the tab ("current").
const FORM_FIELDS = [...['nTenderID', 'nDepartmentID', 'subDeptId', 'ddlDistrict', 'ddlMandal', 'biddingType', 'sProcurementType',
    'mECVValue1', 'mECVValue2', 'dtBidClosingselect', 'dtBidClosing1', 'dtBidClosing2', 'dtTenderOpening1', 'dtTenderOpening2',
    'hdnSearch4', 'hdnSearch', 'hdncorrigendumsDetails', 'hdncorrigendumsDetails1', 'hdnnoSearch', 'hdncorrigendumsDetails2',
    'hdnadvsearch', 'hdnPreviousPage', 'hdnIndentID', 'hdnTenderCategory', 'hdnProcurementID'].map((k) => [k, '']),
    ['hdnType', 'current'], ['hdnPreviousPge', 'TenderDetailsHome.html'],
    ...['hdnFromStatus', 'typeOfWorkFromConsolidation', 'popUPRequestParameter', 'selectedCircleDivison', 'selectedDepartmentID',
        'selectedProcurementType', 'selectedTypeofWork', 'aid'].map((k) => [k, '']),
    ['hdnEncryptNames', 'hdnEncryptNames'], ['hdnEncryptValues', 'hdnEncryptValues']];

class ApeprocAdapter extends BaseAdapter {
    skipDetail = true; // the list rows carry everything the portal shows without signing in

    constructor(baseUrl, config) {
        super(baseUrl, config);
        this.cookies = {};
    }

    async request(method, path, { data, headers } = {}) {
        const res = await axios({
            method, url: HOST + path, data, timeout: 90000, maxRedirects: 0, responseType: 'text',
            validateStatus: (s) => s < 400,
            headers: {
                'User-Agent': UA,
                Cookie: Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; '),
                ...(data ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
                ...headers,
            },
        });
        for (const c of res.headers['set-cookie'] || []) {
            const kv = c.split(';')[0];
            const i = kv.indexOf('=');
            if (i > 0) this.cookies[kv.slice(0, i).trim()] = kv.slice(i + 1).trim();
        }
        if (res.status >= 300) throw new Error(`HTTP ${res.status} on ${path} (session not accepted)`);
        return String(res.data);
    }

    /** Opens the three pages a browser goes through, then asks for rows [start, start+length). */
    async loadRows(start, length) {
        const enc = { hdnEncryptNames: 'hdnEncryptNames', hdnEncryptValues: 'hdnEncryptValues' };
        if (start === 0) {
            this.cookies = {};
            const home = await this.request('get', '/');
            const login = await this.request('post', '/login.html', { data: new URLSearchParams({ CSRFToken: token(home), ...enc }).toString() });
            await this.request('post', '/TenderDetailsHome.html', {
                data: new URLSearchParams({ hdnCurrDate: '', tabs: 'on', hdnType: 'current', ...enc, CSRFToken: token(login) }).toString(),
                headers: { Referer: `${HOST}/login.html` },
            });
        }
        const q = new URLSearchParams();
        FORM_FIELDS.forEach(([k, v]) => q.append(k, v));
        q.append('sEcho', '1');
        q.append('iColumns', '9');
        q.append('sColumns', ',,,,,,,,');
        q.append('iDisplayStart', String(start));
        q.append('iDisplayLength', String(length));
        for (let i = 0; i < 9; i++) { q.append(`mDataProp_${i}`, String(i)); q.append(`bSortable_${i}`, String(i < 8)); }
        q.append('iSortCol_0', '5');
        q.append('sSortDir_0', 'desc');
        q.append('iSortingCols', '1');
        q.append('_', String(Date.now()));
        const body = await this.request('get', `/TenderDetailsHomeJson.html?${q}`, {
            headers: { Referer: `${HOST}/TenderDetailsHome.html`, 'X-Requested-With': 'XMLHttpRequest', Accept: 'text/plain, */*; q=0.01' },
        });
        const text = body.trim().startsWith('{') ? body : Buffer.from(body.trim(), 'base64').toString('utf8');
        const json = JSON.parse(text);
        return { rows: Array.isArray(json.aaData) ? json.aaData : [], total: Number(json.iTotalDisplayRecords || json.iTotalRecords || 0) };
    }

    async fetchListings(page = 1) {
        if (page > 1) return []; // the whole current list is read in one go below
        this.lastError = undefined;
        const departments = (this.config?.departments || []).map(norm).filter(Boolean);
        const marineFromAll = !!this.config?.marineFromAll;
        if (!departments.length && !marineFromAll) { this.lastError = 'config.departments is empty'; return []; }
        const tenders = [];
        try {
            const PAGE = 1500;
            let all = [];
            for (let start = 0; start < 20 * PAGE; start += PAGE) {
                console.log(`[AP eProc] rows ${start + 1}…`);
                const { rows, total } = await this.loadRows(start, PAGE);
                all = all.concat(rows);
                if (!rows.length || all.length >= total) break;
            }
            if (!all.length) { this.lastError = 'the portal returned no current tenders'; return []; }
            for (const r of all) {
                const [deptOffice, tenderId, noticeNo, category, work, ecv, startDate, closing] = r.map((c) => clean(c));
                if (!tenderId || !work) continue;
                const dept = departments.find((d) => norm(deptOffice).startsWith(d));
                if (!dept && !(marineFromAll && MARINE.test(work) && !NOT_MARINE.test(work))) continue;
                // "PORT DEPARTMENT-SUPERINTENDING ENGINEER SOUTH ZONE, APMB, MANGALAGIRI" → department / office
                const cut = dept ? dept.length : deptOffice.indexOf('-');
                const deptName = clean(cut > 0 ? deptOffice.slice(0, cut) : deptOffice);
                const office = clean(cut > 0 ? deptOffice.slice(cut).replace(/^\s*-\s*/, '') : '');
                const buyer = (this.config?.buyers || []).find((b) => new RegExp(b.match, 'i').test(deptOffice));
                const clientName = buyer ? buyer.name : deptName;
                const reference = noticeNo || `AP-${tenderId}`;
                tenders.push({
                    referenceNo: reference,
                    title: work,
                    nameOfWork: work,
                    clientName,
                    issuedBy: [office, clientName].filter(Boolean).join(', '),
                    issueDate: ist(startDate),
                    submissionEndDate: ist(closing),
                    estimatedProjectCost: money(ecv),
                    scopeOfWork: `Category: ${category || '—'} · AP eProcurement Tender ID ${tenderId}`,
                    sourceUrl: `${HOST}/`,
                    location: this.config?.location || undefined,
                    state: 'Andhra Pradesh',
                });
            }
            console.log(`[AP eProc] ${all.length} current tenders on the portal, ${tenders.length} kept`);
            return tenders;
        }
        catch (err) {
            this.lastError = err.response ? `HTTP ${err.response.status}` : (err.code || err.message);
            console.error(`[AP eProc] error: ${this.lastError}`);
            return tenders;
        }
    }

    async fetchDetail() {
        return {};
    }
}

module.exports = { ApeprocAdapter, MARINE, NOT_MARINE };
