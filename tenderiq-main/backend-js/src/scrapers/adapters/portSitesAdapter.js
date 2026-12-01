"use strict";
/**
 * Ports' and agencies' OWN websites — a second route besides CPPP (eprocure.gov.in), so their
 * tenders still come in when CPPP is down (it was "under maintenance" on 1 Dec 2026 and every
 * CPPP-based port source stopped together).
 *
 * One reader, one small parser per site (config.site):
 *   dci       Dredging Corporation of India  dredge-india.com/right-related-links/tenders
 *   paradip   Paradip Port Authority         paradipport.gov.in/tenders/
 *   nmpa      New Mangalore Port Authority   newmangaloreport.gov.in/tenders (paged)
 *   kamarajar Kamarajar Port Limited         kamarajarport.in/tenders
 * Each page is a plain public HTML table (robots.txt allows it). Only open tenders are kept.
 * The same tender on CPPP is merged into one entry by its reference number.
 */
const cheerio = require('cheerio');
const axiosModule = require('axios');
const axios = axiosModule.default || axiosModule;
const { BaseAdapter } = require('../base/baseAdapter');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const clean = (s) => String(s || '').replace(/[ \s]+/g, ' ').trim();
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

/** "24.11.2026", "17/12/2026 - 15:00", "21-08-2026", "26 November, 2026", "December 11, 2026" → Date (IST) */
function parseDate(s, endOfDay = false) {
    const t = clean(s);
    let y, mo, d, hh = endOfDay ? 23 : 0, mi = endOfDay ? 59 : 0;
    let m = t.match(/(\d{1,2})[./-](\d{1,2})[./-](20\d\d)(?:\D+(\d{1,2}):(\d{2}))?/);
    if (m) { d = +m[1]; mo = +m[2] - 1; y = +m[3]; if (m[4]) { hh = +m[4]; mi = +m[5]; } }
    else if ((m = t.match(/(\d{1,2})\s+([A-Za-z]{3})[a-z]*,?\s+(20\d\d)/))) { d = +m[1]; mo = MONTHS[m[2].toLowerCase()]; y = +m[3]; }
    else if ((m = t.match(/([A-Za-z]{3})[a-z]*\s+(\d{1,2}),?\s+(20\d\d)/))) { mo = MONTHS[m[1].toLowerCase()]; d = +m[2]; y = +m[3]; }
    if (y === undefined || mo === undefined || !d) return undefined;
    // the sites give Indian time
    const date = new Date(Date.UTC(y, mo, d, hh, mi) - 330 * 60000);
    return Number.isNaN(date.getTime()) ? undefined : date;
}

const docsOf = ($, cell, base, label) => $(cell).find('a[href]').map((_, a) => {
    const href = $(a).attr('href');
    if (!href || /^(#|javascript|mailto)/i.test(href)) return null;
    const url = new URL(href, base).href;
    return {
        name: clean(`${label}${clean($(a).text()) ? ` — ${clean($(a).text())}` : ''}`).slice(0, 200),
        url,
        fileType: (url.match(/\.([a-z0-9]{2,5})(?:\?|$)/i) || [])[1]?.toLowerCase() || 'pdf',
    };
}).get().filter(Boolean);

const SITES = {
    dci: {
        label: 'Dredging Corporation of India',
        pages: ['https://dredge-india.com/right-related-links/tenders'],
        location: 'Visakhapatnam', state: 'Andhra Pradesh',
        // S.NO | Date Of Upload | Purpose Of Tender | Tender Number | Office Inviting | Last Date Of Sale | Opening Date
        rows($, page) {
            return $('table.trenders-tables tr, table tr').slice(1).map((_, tr) => {
                const c = $(tr).children('td');
                if (c.length < 7) return null;
                const office = clean(c.eq(4).text());
                return {
                    title: clean(c.eq(2).text()),
                    referenceNo: clean(c.eq(3).text()),
                    issueDate: parseDate(c.eq(1).text()),
                    submissionEndDate: parseDate(c.eq(5).text(), true),
                    openingDate: parseDate(c.eq(6).text()),
                    issuedBy: office ? `${office}, Dredging Corporation of India` : undefined,
                    documents: docsOf($, c.eq(2), page, 'Tender document'),
                };
            }).get().filter(Boolean);
        },
    },
    paradip: {
        label: 'Paradip Port Authority',
        pages: ['https://paradipport.gov.in/tenders/'],
        location: 'Paradip', state: 'Odisha',
        // SL. NO. | DESCRIPTION | START DATE | OPENING DATE | VIEW | CORRIGENDUM — no tender number on the
        // list: the notice's file name is the stable key
        rows($, page) {
            return $('table tr').slice(1).map((_, tr) => {
                const c = $(tr).children('td');
                if (c.length < 5) return null;
                const docs = [...docsOf($, c.eq(4), page, 'Tender notice'), ...docsOf($, c.eq(5), page, 'Corrigendum')];
                const file = docs[0] && decodeURIComponent(docs[0].url.split('/').pop()).replace(/\.[a-z0-9]+$/i, '');
                const title = clean(c.eq(1).text()).replace(/\s*\d{1,2}\s+[A-Za-z]+,\s+20\d\d.*$/, '');
                return {
                    title,
                    referenceNo: file ? `PPA-${file}`.slice(0, 120) : undefined,
                    issueDate: parseDate(c.eq(2).text()),
                    // the list gives the bid opening date; bids close on or before it
                    submissionEndDate: parseDate(c.eq(3).text(), true),
                    openingDate: parseDate(c.eq(3).text()),
                    closingApprox: true,
                    documents: docs,
                };
            }).get().filter(Boolean);
        },
    },
    nmpa: {
        label: 'New Mangalore Port Authority',
        pages: [0, 1, 2].map((p) => `https://newmangaloreport.gov.in/tenders?combine=&tid=All&page=${p}`),
        location: 'Mangaluru', state: 'Karnataka',
        closingHasTime: true, // "17/12/2026 - 15:00"
        // SL | Title | Tender Number (+ "Date: …") | Department | Last Date of Submission | Open Date | EMD | Corrigendum | Tender Notice
        rows($, page) {
            return $('table.cols-9 > tbody > tr, table.cols-9 > tr').map((_, tr) => {
                const c = $(tr).children('td');
                if (c.length < 9) return null;
                const refCell = clean(c.eq(2).text());
                const link = c.eq(1).find('a[href]').attr('href');
                const emd = parseFloat(clean(c.eq(6).text()).replace(/[^0-9.]/g, ''));
                const dept = clean(c.eq(3).text());
                return {
                    title: clean(c.eq(1).text()),
                    referenceNo: clean(refCell.replace(/\s*Date\s*:.*$/i, '')),
                    issueDate: parseDate((refCell.match(/Date\s*:\s*(.*)$/i) || [])[1] || ''),
                    submissionEndDate: parseDate(c.eq(4).text(), true),
                    openingDate: parseDate(c.eq(5).text()),
                    emdAmount: Number.isFinite(emd) && emd > 0 ? emd : null,
                    issuedBy: dept ? `${dept}, New Mangalore Port Authority` : undefined,
                    detailUrl: link ? new URL(link, page).href : undefined,
                    documents: [...docsOf($, c.eq(8), page, 'Tender notice'), ...docsOf($, c.eq(7), page, 'Corrigendum')],
                };
            }).get().filter(Boolean);
        },
    },
    kamarajar: {
        label: 'Kamarajar Port Limited',
        pages: ['https://www.kamarajarport.in/tenders'],
        location: 'Chennai (Ennore)', state: 'Tamil Nadu',
        // S.No | Title | Reference No | From Date | To Date | Document | NIT | Corrigendum
        rows($, page) {
            return $('table.tender-table tr').slice(1).map((_, tr) => {
                const c = $(tr).children('td');
                if (c.length < 7) return null;
                return {
                    title: clean(c.eq(1).text()),
                    referenceNo: clean(c.eq(2).text()),
                    issueDate: parseDate(c.eq(3).text()),
                    submissionEndDate: parseDate(c.eq(4).text(), true),
                    documents: [...docsOf($, c.eq(5), page, 'Tender document'), ...docsOf($, c.eq(6), page, 'NIT'), ...docsOf($, c.eq(7), page, 'Corrigendum')],
                };
            }).get().filter(Boolean);
        },
    },
};

class PortSitesAdapter extends BaseAdapter {
    async fetchListings(page = 1) {
        if (page > 1) return []; // every page of the site is read in one go
        const site = SITES[this.config.site];
        if (!site) throw new Error(`Unknown port site "${this.config.site}"`);
        const now = Date.now();
        const out = new Map();
        this.details = new Map();
        let lastErr = null;
        for (const url of site.pages) {
            let html;
            try {
                // axios, not fetch: on the live server it goes through the India relay (indiaRelay.js)
                const res = await axios.get(url, { headers: { 'User-Agent': UA, Accept: 'text/html' }, timeout: 45000, responseType: 'text' });
                html = String(res.data);
            }
            catch (err) {
                lastErr = `${site.label}: ${err.response ? `HTTP ${err.response.status}` : (err.code || err.cause?.code || err.message)}`;
                if (url === site.pages[0]) break; // first page failed: the site is down
                continue;
            }
            const rows = site.rows(cheerio.load(html), url);
            for (const r of rows) {
                // ": DCI/TECH/…", "NMPA/Mech/… Dated: 26/11/2026" → the number alone
                r.referenceNo = clean(String(r.referenceNo || '').replace(/s*Dated?s*:.*$/i, '').replace(/^[s:;,.-]+/, ''));
                if (!r.title || !r.referenceNo) continue;
                if (r.submissionEndDate && r.submissionEndDate.getTime() < now) continue; // closed
                const key = r.referenceNo.toLowerCase();
                if (out.has(key)) continue;
                const detailUrl = r.detailUrl || `${url}#${encodeURIComponent(r.referenceNo)}`;
                this.details.set(detailUrl, {});
                out.set(key, {
                    referenceNo: r.referenceNo,
                    title: r.title,
                    nameOfWork: r.title,
                    clientName: this.config.org || site.label,
                    issuedBy: r.issuedBy || site.label,
                    issueDate: r.issueDate,
                    submissionEndDate: r.submissionEndDate,
                    openingDate: r.openingDate,
                    emdAmount: r.emdAmount ?? null,
                    closingApprox: !!r.closingApprox,
                    // DCI, Paradip and Kamarajar give a date with no time (read as 23:59 IST)
                    closingDayOnly: !site.closingHasTime,
                    sourceUrl: site.pages[0].replace(/\?.*$/, ''),
                    detailUrl,
                    location: this.config.location || site.location,
                    state: this.config.state || site.state,
                    documents: r.documents || [],
                });
            }
            if (!rows.length) break; // past the last page
        }
        if (!out.size && lastErr) {
            this.lastError = lastErr;
            throw new Error(lastErr);
        }
        this.lastError = null;
        console.log(`[${site.label}] ${out.size} open tenders on its own website`);
        return [...out.values()];
    }

    async fetchDetail(url) {
        return (this.details && this.details.get(url)) || {};
    }
}

module.exports = { PortSitesAdapter, parseDate, SITES };
