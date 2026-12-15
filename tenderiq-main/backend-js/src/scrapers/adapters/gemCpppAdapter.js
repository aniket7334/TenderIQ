"use strict";
/**
 * CPPP tenders as listed on GeM (gem.gov.in/cppp), 14 Dec 2026.
 *
 * CPPP's own lists (eprocure.gov.in) now sit behind a CAPTCHA, so they cannot be read. GeM publishes
 * a public list of CPPP tenders, with no CAPTCHA, which its robots.txt allows reading:
 *   https://gem.gov.in/cppp/<page>  — 10 rows a page, about 290 central-government tenders in all.
 * Each row: bid submission closing date, tender opening date, e-published date, title (linked to the
 * tender's CPPP page) / reference / CPPP Tender ID (e.g. 2026_MBPT_930076_1), organisation
 * ("Mumbai Port Trust||Civil Engineering - MBPT"), corrigendum link, GeM availability report, download.
 * Railways (IREPS) rows have no CPPP Tender ID, only their own number ("37262802/107221048").
 *
 * The CPPP Tender ID is the reference, the same as the other CPPP sources use, so a tender already
 * stored from another source is merged into one entry (crossSource.findSame) instead of added again.
 * The list is mostly Railways, NTPC and defence: the source keeps only company-keyword matches
 * (config.keywordsOnly). Details are not fetched (the tender's page is on eprocure.gov.in).
 * Pages are read slowly (1.5 s apart), with axios: on the live server (Singapore) it goes through the
 * India relay like the other Indian portals (indiaRelay.js — GeM does not answer servers abroad).
 */
const axiosModule = require('axios');
const { BaseAdapter } = require('../base/baseAdapter');

const axios = axiosModule.default || axiosModule;

const SITE = 'https://gem.gov.in';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const MONTHS = { january: 0, february: 1, march: 2, april: 3, may: 4, june: 5, july: 6, august: 7, september: 8, october: 9, november: 10, december: 11 };
const decode = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&#39;|&#039;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const text = (html) => decode(String(html || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const CPPP_ID = /\b(20\d{2}_[A-Z0-9]+_\d+_\d+)\b/;
const hrefOf = (html) => (String(html || '').match(/href=['"]([^'"]+)['"]/i) || [])[1];

/** "05-January-2027 05:00:00 PM" (India time) → Date */
function istDate(s) {
    const m = String(s || '').match(/(\d{1,2})-([A-Za-z]+)-(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?)?/i);
    if (!m) return undefined;
    const mon = MONTHS[m[2].toLowerCase()];
    if (mon === undefined) return undefined;
    let h = Number(m[4] || 0);
    if (m[7]) { const pm = /pm/i.test(m[7]); if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
    const d = new Date(Date.UTC(Number(m[3]), mon, Number(m[1]), h, Number(m[5] || 0), Number(m[6] || 0)) - 330 * 60 * 1000);
    return Number.isNaN(d.getTime()) ? undefined : d;
}

// A few rows carry typing errors in the year ("31-May-2202"): a date more than 5 years away is left empty, not stored
const plausible = (d) => (d && d.getUTCFullYear() <= new Date().getUTCFullYear() + 5 && d.getUTCFullYear() >= 2000 ? d : undefined);

/** One table row → a listing (or null for header / empty rows). */
function parseRow(tr, pageUrl) {
    const td = tr.match(/<td[^>]*>[\s\S]*?<\/td>/gi) || [];
    if (td.length < 5) return null;
    const closing = istDate(text(td[0]));
    if (!closing) return null;
    const cell = td[3];
    const link = hrefOf(cell);
    const title = text((cell.match(/<a[^>]*>([\s\S]*?)<\/a>/i) || [])[1] || '');
    const after = text(cell.replace(/<a[\s\S]*?<\/a>/i, ''));
    const tenderId = (text(cell).match(CPPP_ID) || [])[1];
    // "/<ref>/<tender id>": the tender's own reference number sits between the title and the ID
    let ref = after;
    if (tenderId && ref.endsWith(tenderId)) ref = ref.slice(0, -tenderId.length);
    ref = ref.replace(/^[\s/]+|[\s/]+$/g, '');
    const tnid = link && (decode(link).match(/[?&]tnid=(\d+)/) || [])[1];
    const referenceNo = tenderId || ref || (tnid ? `CPPP-${tnid}` : null);
    if (!title || !referenceNo) return null;
    const orgParts = text(td[4]).split('||').map((x) => x.trim()).filter(Boolean);
    const documents = [];
    const corr = hrefOf(td[5]);
    if (corr) documents.push({ name: 'Corrigendum', url: new URL(decode(corr), SITE).href, fileType: 'html' });
    const dl = hrefOf(td[7]);
    if (dl) documents.push({ name: 'Tender documents', url: new URL(decode(dl), SITE).href, fileType: 'zip' });
    const otherRef = tenderId && ref && ref !== title ? ref : null;
    return {
        referenceNo,
        alsoKnownAs: otherRef ? [otherRef] : [],
        title,
        nameOfWork: otherRef && !title.includes(otherRef) ? `${title} (${otherRef})` : title,
        clientName: orgParts[0] || null,
        issuedBy: orgParts.length > 1 ? orgParts.slice(1).join(', ') : orgParts[0] || null,
        issueDate: plausible(istDate(text(td[2]))),
        submissionEndDate: plausible(closing),
        openingDate: plausible(istDate(text(td[1]))),
        sourceUrl: link ? decode(link) : pageUrl,
        documents,
    };
}

// GeM's copy of the CPPP list is not always kept up to date (15 Dec 2026: 171 of its 261 tenders were
// published in October, the newest on 1 Dec). When nothing on it is newer than this, the run says so.
const STALE_AFTER_DAYS = 7;

class GemCpppAdapter extends BaseAdapter {
    maxPages = 35;          // about 29 pages today; stops at the first empty page
    pageDelayMs = 1500;     // polite: one page every 1.5 s
    skipDetail = true;      // everything is on the list; the tender's page is on eprocure.gov.in (CAPTCHA)
    newestPublished = null; // the newest "e-published" date seen in this run

    /**
     * Read by the scrape task after the run: a note when GeM has stopped adding tenders to its CPPP list,
     * so the run does not look like a healthy "completed, 0 new". Null when the list is current.
     */
    runNotice() {
        if (!this.newestPublished) return null;
        const days = Math.floor((Date.now() - this.newestPublished.getTime()) / 86400000);
        if (days < STALE_AFTER_DAYS) return null;
        const day = this.newestPublished.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });
        return `STALE: GeM has not added a tender to its CPPP list since ${day} (${days} days) — the list is read correctly, but GeM is not updating it`;
    }

    async fetchListings(page = 1) {
        if (page === 1) this.newestPublished = null;
        const url = `${SITE}/cppp/${page}`;
        try {
            if (page === 1) console.log('[GeM CPPP] Reading gem.gov.in/cppp ...');
            const res = await axios.get(url, { headers: { 'User-Agent': UA, Accept: 'text/html' }, timeout: 45000, responseType: 'text', validateStatus: () => true });
            if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
            const html = String(res.data || '');
            if (page === 1 && !/Bid Submission Closing Date/i.test(html)) {
                // The page changed (or a block page came back) — say so instead of finishing with 0
                throw new Error('PORTAL_CHANGED: gem.gov.in/cppp no longer shows the CPPP tender list');
            }
            const tenders = (html.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || []).map((tr) => parseRow(tr, url)).filter(Boolean);
            for (const t of tenders) {
                if (t.issueDate && t.issueDate <= new Date() && (!this.newestPublished || t.issueDate > this.newestPublished)) this.newestPublished = t.issueDate;
            }
            if (tenders.length) console.log(`[GeM CPPP] page ${page}: ${tenders.length} tenders`);
            return tenders;
        }
        catch (err) {
            this.lastError = err.message;
            console.error(`[GeM CPPP] page ${page}: ${err.message}`);
            return []; // nothing read: the run is marked failed with this reason (lastError), not "0 tenders"
        }
    }

    async fetchDetail() {
        return {};
    }
}

module.exports = { GemCpppAdapter, istDate, parseRow };
