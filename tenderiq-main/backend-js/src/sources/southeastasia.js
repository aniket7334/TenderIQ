"use strict";
/**
 * Southeast Asia — official tender sources, live (NOT stored), shown in the "Southeast Asia"
 * region of the Tenders page (all countries, or one country).
 *
 *   Singapore    GeBIZ public Business Opportunity listing (newest calls, kept until they close)
 *   Philippines  PhilGEPS public "Open Opportunities" by business category
 *
 * Only tenders that match the company keyword list (Admin → Keywords, "include") are kept
 * (English titles matched directly). Kept in memory, reloaded every hour, with a small disk cache.
 * Contact people are never read — only the buying organisation.
 */
const axios = require('axios');
const cheerio = require('cheerio');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const { AppError } = require('../middleware/errorHandler');
const { detectCategories } = require('../services/category.service');
const { europeKeywords, cpvWords } = require('./europeGlossary');

const ID_PREFIX = 'sea-';
const REGION = 'Southeast Asia';
const COUNTRY_PREFIX = 'Southeast Asia: ';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
let SYNC_MS = 60 * 60 * 1000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (s) => String(s || '').replace(/<[^>]*>/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&nbsp;/g, ' ').replace(/&ndash;/g, '–').replace(/&mdash;/g, '—').replace(/&rsquo;|&lsquo;/g, "'").replace(/&ldquo;|&rdquo;/g, '"').replace(/&sol;/g, '/').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&([a-z]+);/gi, (m, n) => ({ Uacute: 'Ú', uacute: 'ú', oacute: 'ó', aacute: 'á', eacute: 'é', Eacute: 'É', egrave: 'è', Egrave: 'È', agrave: 'à', ccedil: 'ç', ecirc: 'ê', ocirc: 'ô', iacute: 'í', ntilde: 'ñ', Ntilde: 'Ñ' }[n] || m))
    .replace(/\s+/g, ' ').trim();
const iso = (v) => { if (!v) return null; const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };
const PRIORITY_CATS = new Set(['Dredging', 'Port', 'Jetty', 'Wharf', 'Breakwater', 'Harbour', 'Berth', 'Dock', 'Maritime',
    'Coastal', 'Waterway', 'Navigation', 'Lighthouse', 'Pipeline', 'Shipping', 'Cargo', 'Vessel', 'Tugboat', 'Shipbuilding', 'Ship Repair']);

async function http(health, config) {
    for (let attempt = 1; ; attempt++) {
        const started = Date.now();
        health.calls++;
        try {
            const res = await axios({ timeout: 120000, ...config, headers: { 'User-Agent': UA, Accept: 'application/json', ...config.headers } });
            health.ok_calls++;
            health.last_ms = Date.now() - started;
            return res;
        }
        catch (err) {
            const status = err.response?.status;
            if (status === 429 && attempt < 4) { await wait(20000 * attempt); continue; }
            if (attempt < 3 && (!status || status >= 500)) { await wait(4000 * attempt); continue; }
            throw new Error(status ? `HTTP ${status}` : `Unreachable (${err.code || err.message})`);
        }
    }
}

/* ------------------------------------------------------------------ */
/*  Company keywords (Admin → Keywords)                                */
/* ------------------------------------------------------------------ */

let kw = { at: 0, include: [], exclude: [] };
async function keywords() {
    if (Date.now() - kw.at < 10 * 60 * 1000 && kw.include.length) return kw;
    try {
        const { pool } = require('../db');
        const [rows] = await pool.query("SELECT keyword, category, priority FROM keywords WHERE is_active = 1 AND category IN ('include', 'exclude')");
        const { matcher } = require('../services/search.service');
        kw = {
            at: Date.now(),
            include: rows.filter((r) => r.category === 'include').map((r) => ({ word: r.keyword, priority: Number(r.priority) || 3, match: matcher(r.keyword) })),
            exclude: rows.filter((r) => r.category === 'exclude').map((r) => r.keyword.toLowerCase()),
        };
    }
    catch (err) {
        console.warn('[Southeast Asia] keywords unavailable:', err.message);
    }
    return kw;
}

/* ------------------------------------------------------------------ */
/*  The portals                                                        */
/* ------------------------------------------------------------------ */

const PORTALS = {
    singapore: {
        country: 'Singapore',
        name: 'GeBIZ (Singapore)',
        website: 'https://www.gebiz.gov.sg/ptn/opportunity/BOListing.xhtml?origin=menu',
        currency: 'SGD',
        // GeBIZ's public Business Opportunity listing (robots.txt allows it), newest first, 10 a
        // page. Its paging only works inside the page's own script session, so the first page
        // (the 10 newest calls) is read on every sync and each call is kept until it closes —
        // GeBIZ publishes ~50 calls a day, the hourly reads see ~240. After a restart the disk
        // cache brings back the calls already seen.
        seen: new Map(),
        async load(health) {
            const res = await http(health, { url: 'https://www.gebiz.gov.sg/ptn/opportunity/BOListing.xhtml?origin=menu', responseType: 'text', headers: { Accept: 'text/html,application/xhtml+xml' } });
            const $ = cheerio.load(String(res.data));
            const MON = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };
            const when = (d, t) => {
                const m = String(d || '').match(/(\d{2}) (\w{3}) (\d{4})/);
                if (!m || !MON[m[2]]) return null;
                const tm = String(t || '').match(/(\d{1,2}):(\d{2})\s*([AP]M)/i);
                let hh = tm ? Number(tm[1]) % 12 + (/p/i.test(tm[3]) ? 12 : 0) : 23;
                return iso(`${m[3]}-${MON[m[2]]}-${m[1]}T${String(hh).padStart(2, '0')}:${tm ? tm[2] : '59'}:00+08:00`);
            };
            $('.formSectionHeader6_MAIN').each((_, el) => {
                const head = clean($(el).find('.formSectionHeader6_TEXT').first().text()); // "Tender - URA000ETT26000043 / URA/T/26/044"
                const status = clean($(el).find('.label_MAIN').first().text());
                const body = $(el).nextAll('.formColumns_MAIN').first();
                const a = body.find('a[href*="directlink.xhtml?docCode="]').first();
                const code = ((a.attr('href') || '').match(/docCode=([^&]+)/) || [])[1];
                if (!code) return;
                const t = clean(body.text());
                const closing = t.match(/Closing on\s*(\d{2} \w{3} \d{4})\s*(\d{1,2}:\d{2}\s*[AP]M)?/i);
                const published = t.match(/Published\s*(\d{2} \w{3} \d{4})\s*(\d{1,2}:\d{2}\s*[AP]M)?/i);
                this.seen.set(code, {
                    id: `sg-${code}`,
                    portal: 'singapore',
                    title: clean(a.text()),
                    text: clean((t.match(/Procurement Category\s*(.*?)\s*Closing on/i) || [])[1]),
                    reference: head.replace(/^(\w+)\s*-\s*/, '') || code,
                    buyer: clean((t.match(/Agency\s*(.*?)\s*Published/i) || [])[1]) || null,
                    city: 'Singapore',
                    deadline: closing ? when(closing[1], closing[2]) : null,
                    date: published ? when(published[1], published[2]) : null,
                    type: [clean((head.match(/^(\w+)\s*-/) || [])[1]), status].filter(Boolean).join(' · ') || null,
                    value: null,
                    cpv: [],
                    link: `https://www.gebiz.gov.sg/ptn/opportunity/directlink.xhtml?docCode=${code}`,
                });
            });
            const now = Date.now();
            for (const [k, c] of this.seen) if (!c.deadline || new Date(c.deadline).getTime() < now) this.seen.delete(k);
            return [...this.seen.values()];
        },
        seed(items) { for (const c of items) this.seen.set(c.id.replace(/^sg-/, ''), c); },
    },

    philippines: {
        country: 'Philippines',
        name: 'PhilGEPS (Philippines)',
        website: 'https://notices.philgeps.gov.ph/GEPSNONPILOT/Tender/SplashOpenOpportunitiesUI.aspx?ClickFrom=OpenOpp&menuIndex=3',
        currency: 'PHP',
        // PhilGEPS public "Open Opportunities" by business category (~50 categories, the page's own
        // ASP.NET form posts with its view state, like any visitor clicking a category). Each row:
        // published, closing, title, category, agency, link to the bid-notice abstract.
        async load(health) {
            const URL = 'https://notices.philgeps.gov.ph/GEPSNONPILOT/Tender/SplashOpenOpportunitiesUI.aspx?ClickFrom=OpenOpp&menuIndex=3';
            const jar = {};
            const take = (r) => (r.headers['set-cookie'] || []).forEach((c) => { const kv = c.split(';')[0]; const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); });
            const headers = () => ({ Accept: 'text/html,application/xhtml+xml', Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), Referer: URL });
            const formOf = ($) => { const f = {}; $('form input').each((_, el) => { const n = $(el).attr('name'); const ty = $(el).attr('type'); if (n && ty !== 'submit' && ty !== 'image') f[n] = $(el).attr('value') || ''; }); return f; };
            const post = async ($, target) => {
                const r = await http(health, { method: 'post', url: URL, responseType: 'text', headers: { ...headers(), 'Content-Type': 'application/x-www-form-urlencoded' }, data: new URLSearchParams({ ...formOf($), __EVENTTARGET: target, __EVENTARGUMENT: '' }).toString() });
                take(r);
                return cheerio.load(String(r.data));
            };
            const first = await http(health, { url: URL, responseType: 'text', headers: headers() });
            take(first);
            const PB = /__doPostBack\('([^']+)'/;
            const nextOf = ($) => (($('a[id$="_nextLB"]').attr('href') || '').match(PB) || [])[1] || null;
            // the category list has its own pages (20 categories a page): collect [page state, category]
            let home = cheerio.load(String(first.data));
            const cats = [];
            for (let cp = 1; cp <= 6; cp++) {
                const $h = home;
                $h('#dgSearchCatResult tr').each((_, tr) => {
                    const td = $h(tr).find('td');
                    const a = td.eq(2).find('a');
                    const target = ((a.attr('href') || '').match(PB) || [])[1];
                    if (target) cats.push({ name: clean(td.eq(1).text()), target, from: $h });
                });
                const nt = nextOf($h);
                if (!nt) break;
                try { home = await post($h, nt); }
                catch { break; }
                await wait(800);
            }
            const now = Date.now();
            const items = new Map();
            const dmy = (s, t) => { const m = String(s || '').match(/(\d{2})\/(\d{2})\/(\d{4})/); if (!m) return null; const tm = String(t || '').match(/(\d{1,2}):(\d{2})\s*([AP]M)/i); const hh = tm ? Number(tm[1]) % 12 + (/p/i.test(tm[3]) ? 12 : 0) : 23; return iso(`${m[3]}-${m[2]}-${m[1]}T${String(hh).padStart(2, '0')}:${tm ? tm[2] : '59'}:00+08:00`); };
            for (const cat of cats) {
                let $;
                try { $ = await post(cat.from, cat.target); }
                catch { continue; }
                for (let page = 1; page <= 20; page++) {
                    $('a[href*="SplashBidNoticeAbstractUI.aspx"]').each((_, a) => {
                        const href = $(a).attr('href') || '';
                        const ref = (href.match(/refID=(\d+)/) || [])[1];
                        if (!ref) return;
                        const row = $(a).closest('tr');
                        const cells = row.find('td').toArray().map((td) => clean($(td).text()));
                        const dates = cells.join(' ').match(/(\d{2}\/\d{2}\/\d{4})\D+(\d{2}\/\d{2}\/\d{4})\s*(\d{1,2}:\d{2}\s*[AP]M)?/i);
                        const deadline = dates ? dmy(dates[2], dates[3]) : null;
                        if (!deadline || new Date(deadline).getTime() < now) return;
                        // the title cell: "<title>, <category>, <agency>"
                        const cell = clean($(a).closest('td').text());
                        const cut = cell.indexOf(`, ${cat.name}`);
                        const title = cut > 0 ? cell.slice(0, cut) : clean($(a).text());
                        const agency = cut > 0 ? cell.slice(cut + cat.name.length + 2).replace(/^,\s*/, '') : '';
                        items.set(ref, {
                            id: `ph-${ref}`,
                            portal: 'philippines',
                            title,
                            text: cat.name,
                            reference: `PhilGEPS ${ref}`,
                            buyer: agency || null,
                            city: null,
                            deadline,
                            date: dates ? dmy(dates[1]) : null,
                            type: cat.name,
                            value: null,
                            cpv: [],
                            link: `https://notices.philgeps.gov.ph/GEPSNONPILOT/Tender/SplashBidNoticeAbstractUI.aspx?menuIndex=3&refID=${ref}&DirectFrom=OpenOpp`,
                        });
                    });
                    // the result grid's own "next page" link, when there is one
                    const target = nextOf($);
                    if (!target) break;
                    try { $ = await post($, target); }
                    catch { break; }
                    await wait(800);
                }
                await wait(800);
            }
            return [...items.values()];
        },
    },
};

/* ------------------------------------------------------------------ */
/*  Memory snapshot + disk cache                                       */
/* ------------------------------------------------------------------ */

const state = Object.fromEntries(Object.keys(PORTALS).map((k) => [k, {
    items: new Map(), loading: null, last_sync_at: null, from_cache: false, read: 0,
    health: { last_ok_at: null, last_ms: null, last_error: null, last_error_at: null, calls: 0, ok_calls: 0 },
}]));
let timer = null;

// Removed before matching: town / base names with "Port" (Port Hope, Port Hueneme, Portsmouth …
// say where, not what), airports ("airport" is not a port), and IT words that look like the
// company's ("port" of a switch, "data pipeline", "bridge" software, "dock" station)
const IGNORE = new RegExp([
    'port\\s+(?:hope|moody|arthur|angeles|hueneme|townsend|orchard|huron|elgin|colborne|alberni|hawkesbury|coquitlam|st\\.?\\s*lucie|saint\\s+lucie|jefferson|washington|allen|lavaca|royal|richey|charlotte|isabel|clinton|mansfield|neches|aransas|everglades|wentworth|dover|stanley|mcneil|hardy|perry|weller|edward|cartier|saunders|loring|graham|blair|clyde|chester|jervis|ewen|henry|byron|gibson|o\\s*connor|orange|hadlock|gamble|ludlow|heiden|jeff|reading|norris|monmouth|carbon|matilda|union)',
    'portsmouth|portland|newport|bridgeport|davenport|westport|southport|freeport|gulfport|shreveport|stockport|lockport|rockport|eastport|bridgewater|bridgeton|fort\\s+bridger',
    'air\\s*ports?|airfields?|heliports?|spaceports?|transport\\p{L}*|passports?|support\\p{L}*|reports?|reporting|ports?\\s+(?:and|&)\\s+protocols|network\\s+ports?|usb\\s+ports?|switch\\s+ports?|data\\s+pipelines?|ci/?cd\\s+pipelines?|docking\\s+stations?|sales\\s+pipeline',
].join('|'), 'giu');

/** English keywords, matched company keywords, categories, priority. false when no keyword matches. */
function classify(c, k) {
    const words = (c.match || `${c.title} ${c.text || ''}`).replace(IGNORE, ' ');
    const english = [words, europeKeywords(words), cpvWords(c.cpv)].filter(Boolean).join(' ');
    const all = `${c.title} ${c.text || ''} ${english}`.toLowerCase();
    if (k.exclude.some((w) => all.includes(w))) return false;
    const matched = k.include.filter((x) => x.match(english.toLowerCase()));
    if (!matched.length) return false;
    c.english = english;
    matched.sort((a, b) => a.priority - b.priority);
    const lower = english.toLowerCase();
    const literal = matched.filter((x) => lower.includes(x.word.toLowerCase()));
    c.keywords = (literal.length ? literal : matched.slice(0, 1)).map((x) => x.word);
    c.categories = detectCategories(english).map((x) => x.category).slice(0, 4);
    // 2 = dredging / dredging-related (first of all), 1 = a priority-1 keyword or a marine sector, 0 = rest
    const top = matched.some((x) => x.priority === 1) || c.categories.some((x) => PRIORITY_CATS.has(x));
    c.is_priority = require('../services/priority.service').isDredgingText(english) || c.categories.includes('Dredging') ? 2 : top ? 1 : 0;
    const plain = `${c.buyer || ''} ${c.city || ''}`.normalize('NFD').replace(/[̀-ͯ]/g, '');
    c.search_text = `${all} ${c.keywords.join(' ')} ${c.buyer || ''} ${c.city || ''} ${plain} ${PORTALS[c.portal].country} ${c.reference || ''} ${PORTALS[c.portal].name}`.toLowerCase();
    return true;
}

async function syncPortal(key) {
    const st = state[key];
    if (st.loading) return st.loading;
    st.loading = (async () => {
        const p = PORTALS[key];
        try {
            const k = await keywords();
            // first load after a start: show matching tenders while the rest are still being read
            const onPartial = (partial) => {
                if (st.last_sync_at) return; // a reload keeps showing the previous full list instead
                for (const c of partial) if (classify(c, k)) st.items.set(c.id, c);
            };
            // (on Render a few portal lists at a time, slow-but-small ones at once — see loadLimit.js)
            const list = await require('./loadLimit').limited(!p.light, () => p.load(st.health, onPartial));
            const now = Date.now();
            const kept = new Map();
            for (const c of list) {
                if (!c.title || (c.deadline && new Date(c.deadline).getTime() < now)) continue;
                if (classify(c, k)) kept.set(c.id, c);
            }
            st.items = kept;
            st.read = list.length;
            st.last_sync_at = new Date().toISOString();
            st.from_cache = false;
            st.health.last_ok_at = st.last_sync_at;
            st.health.last_error = null;
            require('../services/sourceHealth.service').recordLive('southeastasia', key, p.name, { found: list.length });
            console.log(`[Southeast Asia] ${p.name}: ${list.length} open tenders read, ${kept.size} match the company keywords`);
            saveCacheSoon();
        }
        catch (err) {
            st.health.last_error = err.message;
            require('../services/sourceHealth.service').recordLive('southeastasia', key, PORTALS[key].name, { error: err.message });
            st.health.last_error_at = new Date().toISOString();
            console.error(`[Southeast Asia] ${p.name} failed: ${err.message}`);
        }
    })().finally(() => { st.loading = null; });
    return st.loading;
}

let syncing = null;
function sync() {
    if (!syncing) syncing = Promise.all(Object.keys(PORTALS).map((k) => syncPortal(k))).finally(() => { syncing = null; });
    return syncing;
}

const CACHE_FILE = path.join(process.env.LIVE_CACHE_DIR || path.join(require('os').tmpdir(), 'tenderiq-live-cache'), 'southeastasia.json.gz');
const SAVED = ['id', 'portal', 'title', 'text', 'match', 'reference', 'buyer', 'city', 'deadline', 'date', 'type', 'value', 'cpv', 'link'];
let saveTimer = null;
function readCache() {
    try { return JSON.parse(zlib.gunzipSync(fs.readFileSync(CACHE_FILE)).toString('utf8')); }
    catch { return null; }
}
function saveCacheSoon() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        try {
            const portals = {};
            for (const [k, st] of Object.entries(state)) {
                if (!st.last_sync_at || st.from_cache) continue;
                portals[k] = { at: st.last_sync_at, read: st.read, items: [...st.items.values()].map((c) => Object.fromEntries(SAVED.map((f) => [f, c[f] ?? null]))) };
            }
            const old = readCache();
            for (const [k, v] of Object.entries(old?.portals || {})) if (!portals[k] && PORTALS[k]) portals[k] = v;
            fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
            fs.writeFileSync(CACHE_FILE, zlib.gzipSync(JSON.stringify({ v: 1, portals })));
        }
        catch (err) { console.warn('[Southeast Asia] cache not saved:', err.message); }
    }, 5000);
    saveTimer.unref?.();
}
async function loadCache() {
    const data = readCache();
    if (!data?.portals) return;
    const k = await keywords();
    const now = Date.now();
    for (const [key, v] of Object.entries(data.portals)) {
        const st = state[key];
        if (!st || st.items.size || st.last_sync_at || now - new Date(v.at).getTime() > 24 * 3600 * 1000) continue;
        for (const c of v.items || []) {
            if (c.deadline && new Date(c.deadline).getTime() < now) continue;
            if (classify(c, k)) st.items.set(c.id, c);
        }
        st.last_sync_at = v.at;
        st.read = v.read || 0;
        st.from_cache = true;
        PORTALS[key].seed?.(v.items || []);
    }
}

function warmUp() {
    loadCache().catch(() => {}).finally(() => sync().catch(() => {}));
    if (!timer) {
        timer = setInterval(() => sync().catch(() => {}), SYNC_MS);
        timer.unref?.();
    }
}
function stopSync() { if (timer) clearInterval(timer); timer = null; }
function setSyncMinutes(minutes) {
    // GeBIZ only shows its newest calls: read every hour (never more often than every 30 minutes)
    SYNC_MS = Math.min(6 * 60, Math.max(30, Number(minutes) || 60)) * 60 * 1000;
    if (timer) { stopSync(); warmUp(); }
}

const anyLoaded = () => Object.values(state).some((s) => s.last_sync_at || s.items.size);
const stillLoading = () => Object.entries(state).filter(([, s]) => !s.last_sync_at && s.loading).map(([k]) => PORTALS[k].country);
async function ready(waitMs = 20000) {
    if (anyLoaded()) return;
    await Promise.race([sync(), wait(waitMs)]);
    if (!anyLoaded()) throw new AppError('Southeast Asia tenders are loading (the first load after the server starts takes a few minutes). Please try again shortly.', 503);
}
const allItems = () => Object.values(state).flatMap((s) => [...s.items.values()]);

/* ------------------------------------------------------------------ */
/*  Region, country and city words                                    */
/* ------------------------------------------------------------------ */

// the countries of the region (the others: see the not-accessible list)
const SEA_COUNTRIES = ['Singapore', 'Philippines', 'Malaysia', 'Indonesia', 'Vietnam', 'Thailand', 'Cambodia', 'Laos', 'Myanmar', 'Brunei'];
const COUNTRY_WORDS = { Singapore: ['singapore'], Philippines: ['philippines', 'philippine', 'phillipines', 'filipinas'] };
const CITY_WORDS = {
    Singapore: ['jurong', 'tuas', 'changi', 'pasir panjang', 'keppel', 'sembawang'],
    Philippines: ['manila', 'cebu', 'davao', 'iloilo', 'subic', 'batangas', 'cagayan de oro', 'zamboanga', 'bohol', 'palawan', 'quezon city', 'taguig', 'pasig', 'bacolod', 'leyte', 'samar', 'mindanao', 'luzon', 'visayas'],
};
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const wordRx = (words) => new RegExp(`(^|[^a-z])(${[...new Set(words.map(norm))].map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?=[^a-z]|$)`);
const COUNTRY_RX = Object.entries(COUNTRY_WORDS).map(([country, words]) => [country, wordRx(words)]);
const CITY_RX = Object.entries(CITY_WORDS).flatMap(([country, cities]) => [...new Set(cities.map(norm))].map((name) => ({ country, name, rx: wordRx([name]) })));

/** { country, rest, city } when the text names a Southeast Asian country or city, else null. */
function countryInText(text) {
    const s = norm(text);
    for (const [country, rx] of COUNTRY_RX) if (rx.test(s)) return { country, rest: s.replace(rx, ' ').replace(/\s+/g, ' ').trim(), city: null };
    for (const c of CITY_RX) if (c.rx.test(s)) return { country: c.country, rest: s.replace(c.rx, ' ').replace(/\s+/g, ' ').trim(), city: c.name };
    return null;
}

function regionCountry(region) {
    const r = String(region || '');
    if (r.startsWith(COUNTRY_PREFIX)) return r.slice(COUNTRY_PREFIX.length);
    return Object.values(PORTALS).some((p) => p.country === r) ? r : null;
}
const isSoutheastAsiaRegion = (region) => region === REGION || String(region || '').startsWith(COUNTRY_PREFIX)
    || Object.values(PORTALS).some((p) => p.country === region);

function openNotices({ region, city, category, search } = {}) {
    const now = new Date().toISOString();
    let country = regionCountry(region);
    let q = String(search || '').trim();
    let cityName = null;
    const inSearch = countryInText(q);
    if (inSearch && (!country || country === inSearch.country)) { country = inSearch.country; q = inSearch.rest; cityName = inSearch.city; }
    let cityQ = norm(city).trim();
    const inCity = countryInText(cityQ);
    if (inCity && (!country || country === inCity.country)) { country = inCity.country; cityQ = inCity.city || inCity.rest; }
    const matches = require('../services/search.service').matcher(q);
    const list = allItems().filter((c) => (!c.deadline || c.deadline >= now)
        && (!country || PORTALS[c.portal].country === country)
        && (!cityQ || c.search_text.includes(cityQ))
        && (!category || c.categories.includes(category))
        && (!q || matches(c.search_text)));
    const cityHit = cityName ? new Set(list.filter((c) => c.search_text.includes(cityName)).map((c) => c.id)) : null;
    return Object.assign(list, { cityHit, rest: q, country });
}

function toTender(c) {
    const p = PORTALS[c.portal];
    return {
        id: `${ID_PREFIX}${c.id}`,
        is_live: true,
        live_source: p.name,
        title: c.title,
        title_keywords: c.keywords.join(', '),
        reference_number: c.reference,
        reference_no: c.reference,
        organization: c.buyer || '',
        client_name: c.buyer || '',
        category: c.categories[0] || 'General',
        categories: c.categories,
        tags: c.categories,
        tender_type: c.type || 'open',
        procedure: c.type || null,
        status: 'new',
        internal_status: 'new',
        estimated_value: c.value,
        currency: p.currency,
        published_date: c.date,
        submission_deadline: c.deadline || '',
        submission_end_date: c.deadline,
        closing_date: c.deadline,
        city: c.city,
        location: [c.city, p.country].filter(Boolean).join(', '),
        country: p.country,
        source_name: p.name,
        source_label: `${p.name} — shown live`,
        source_url: c.link,
        is_priority: c.is_priority,
        priority_level: c.is_priority === 2 ? 5 : c.is_priority ? 4 : 0,
        is_shortlisted: false,
        created_at: c.date,
        national_match: c.keywords,
    };
}

async function searchTenders({ region, city, category, search, page = 1, pageSize = 20, sortBy } = {}) {
    await ready();
    const list = openNotices({ region, city, category, search });
    const cityFirst = (a, b) => (list.cityHit ? Number(list.cityHit.has(b.id)) - Number(list.cityHit.has(a.id)) : 0);
    const rel = require('../services/search.service').relevance(list.rest);
    const score = new Map(list.rest ? list.map((c) => [c.id, rel(`${c.title} ${c.keywords.join(' ')}`)]) : []);
    const pri = (a, b) => cityFirst(a, b) || ((score.get(b.id) || 0) - (score.get(a.id) || 0)) || Number(b.is_priority) - Number(a.is_priority);
    if (sortBy === 'submission_deadline' || sortBy === 'submission_end_date') list.sort((a, b) => pri(a, b) || String(a.deadline).localeCompare(String(b.deadline)));
    else list.sort((a, b) => pri(a, b) || String(b.date).localeCompare(String(a.date)));
    const size = Math.min(Math.max(Number(pageSize) || 20, 1), 100);
    const pageNo = Math.max(Number(page) || 1, 1);
    // + World Bank notices of these countries (the Philippines …), so a country is one entry with all its tenders
    const wbNames = list.country ? [list.country] : SEA_COUNTRIES;
    const all = require('./dedupe').dedupe(list.map(toTender).concat(require('./worldbank').tendersFor(wbNames, { city, category, search: list.rest })));
    const synced = Object.values(state).map((s) => s.last_sync_at).filter(Boolean).sort();
    return {
        items: all.slice((pageNo - 1) * size, pageNo * size),
        total: all.length,
        page: pageNo,
        page_size: size,
        total_pages: Math.max(1, Math.ceil(all.length / size)),
        live_source: 'Southeast Asia',
        synced_at: synced[0] || null,
        loading_countries: stillLoading(),
        default_sectors: false,
        national_total: list.length,
        priority_total: list.filter((c) => c.is_priority).length,
    };
}

/** Countries with a portal (for the Region dropdown). */
function countries() {
    return Object.entries(PORTALS).map(([k, p]) => {
        const st = state[k];
        return {
            value: `${COUNTRY_PREFIX}${p.country}`,
            label: `${p.country} (${p.name.replace(/ \(.*\)$/, '')})`,
            open: st.items.size + require('./worldbank').tendersFor([p.country]).length,
            priority: [...st.items.values()].filter((c) => c.is_priority).length,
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
        c.text && c.text !== c.title ? c.text : null,
        `Matches your keywords: ${c.keywords.join(', ')}`,
        c.buyer ? `Buyer: ${c.buyer}` : null,
        c.city ? `Place: ${c.city}` : null,
        c.type ? `Procedure: ${c.type}` : null,
        c.value ? `Estimated value: ${c.value.toLocaleString()} ${p.currency}` : null,
    ].filter(Boolean).join('\n');
    return {
        ...t,
        description: lines,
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
            submission_note: `Bids are submitted on ${p.name}. Register there as a supplier (foreign companies usually need a local representative or registration), download the tender documents, then submit before the deadline.`,
            buyer: { name: c.buyer, contact_name: null, email: null, phone: null, website: p.website, address: [c.city, p.country].filter(Boolean).join(', ') },
            language_note: `From ${p.name} (English).`,
        },
    };
}

async function getDocuments(id) {
    const t = await getTender(id);
    return {
        items: [{ id: 'notice', file_name: `Tender on ${t.source_name}`, file_type: 'web', file_url: t.source_url, kind: 'bid' }],
        required_documents: [],
        details: {},
        source: { name: t.source_name, type: 'southeastasia', url: t.source_url, can_fetch: false, live: true },
        fetched_at: null,
        fetch_error: null,
        notice_text: t.description,
        notice_text_original: null,
        note: { text: `Shown live from ${t.source_name}, nothing is stored. Tender documents are on the portal.`, link: t.source_url, link_label: `Open on ${t.source_name}` },
    };
}

async function countSoutheastAsia() {
    if (!anyLoaded()) return null;
    return allItems().length + require('./worldbank').tendersFor(SEA_COUNTRIES).length;
}

async function sourceInfo({ fresh = false, offline = false } = {}) {
    if (fresh && !offline) await sync().catch(() => {});
    const ok = anyLoaded();
    const failing = Object.entries(state).filter(([, s]) => s.health.last_error).map(([k, s]) => `${PORTALS[k].name}: ${s.health.last_error}`);
    const calls = Object.values(state).reduce((a, s) => a + s.health.calls, 0);
    const okCalls = Object.values(state).reduce((a, s) => a + s.health.ok_calls, 0);
    const lastOk = Object.values(state).map((s) => s.health.last_ok_at).filter(Boolean).sort().pop() || null;
    return {
        id: 'southeastasia',
        short_name: 'Southeast Asia',
        adapter: 'southeastasia',
        name: 'Southeast Asia (GeBIZ Singapore, PhilGEPS Philippines)',
        type: 'live',
        base_url: 'gebiz.gov.sg · notices.philgeps.gov.ph',
        website: PORTALS.singapore.website,
        open_path: `/tenders?country=${encodeURIComponent(REGION)}`,
        region_label: REGION,
        coverage: Object.entries(PORTALS).map(([k, p]) => `${p.country}: ${state[k].last_sync_at ? `${state[k].items.size} of ${state[k].read} open match the keywords` : state[k].loading ? 'loading' : state[k].health.last_error ? 'not working' : 'loading'}`).join(' · '),
        storage: `Not stored — kept in server memory, reloaded every ${SYNC_MS / 60000} minutes`,
        api_key: 'Not needed',
        status: ok ? (failing.length ? 'degraded' : 'online') : Object.values(state).some((s) => s.loading) ? 'loading' : 'unreachable',
        open_tenders: await countSoutheastAsia(),
        open_all: ok ? Object.values(state).reduce((a, s) => a + s.read, 0) : null,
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
    read: s.read, open: s.items.size, priority: [...s.items.values()].filter((c) => c.is_priority).length,
    last_sync_at: s.last_sync_at, last_error: s.health.last_error,
}]));

module.exports = {
    REGION, COUNTRY_PREFIX, SEA_COUNTRIES, isSoutheastAsiaRegion, countryInText, isLiveId: (id) => String(id || '').startsWith(ID_PREFIX),
    warmUp, stopSync, setSyncMinutes, sync, syncPortal, searchTenders, getTender, getDocuments, countSoutheastAsia, countries, sourceInfo, status,
    PORTALS, state,
    // the Refresh button: which tenders are listed now (to count new ones after a sync)
    liveIds: () => Object.values(state).flatMap((st) => [...st.items.keys()]),
};
