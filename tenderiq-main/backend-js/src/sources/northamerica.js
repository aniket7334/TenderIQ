"use strict";
/**
 * North America — official tender sources, live (NOT stored), shown in the "North America" region
 * of the Tenders page (all countries, or one country).
 *
 *   United States  SAM.gov Contract Opportunities public data extract (data.gov) — federal
 *   Canada         CanadaBuys open data: open tender notices CSV — federal + many other buyers
 *
 * Only tenders that match the company keyword list (Admin → Keywords, "include") are kept
 * (English titles matched directly). Kept in memory, reloaded every few hours, with a small disk
 * cache so a restart shows tenders at once. Contact people (names, e-mails, phones) in the files
 * are never read — only the buying organisation.
 */
const axios = require('axios');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const { AppError } = require('../middleware/errorHandler');
const { detectCategories } = require('../services/category.service');
const { europeKeywords, cpvWords } = require('./europeGlossary');

const ID_PREFIX = 'na-';
const REGION = 'North America';
const COUNTRY_PREFIX = 'North America: ';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
let SYNC_MS = 3 * 60 * 60 * 1000;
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
        console.warn('[North America] keywords unavailable:', err.message);
    }
    return kw;
}

/* ------------------------------------------------------------------ */
/*  The portals                                                        */
/* ------------------------------------------------------------------ */

// NAICS industry codes (SAM.gov) → English words for the keyword matching; longest prefix wins
const NAICS_WORDS = [
    ['237990', 'civil construction infrastructure'], ['237310', 'highway road bridge construction'], ['237110', 'water supply pipeline construction'],
    ['237120', 'pipeline construction'], ['237130', 'infrastructure construction'], ['2373', 'road bridge construction'], ['2371', 'pipeline construction'],
    ['236', 'building construction'], ['238910', 'construction'], ['238110', 'construction'], ['238220', 'plumbing'], ['2382', 'construction'], ['238', 'construction'],
    ['488310', 'port harbor'], ['488320', 'cargo port'], ['488330', 'navigation'], ['488390', 'shipping'], ['4883', 'port'], ['483', 'shipping vessel'],
    ['336611', 'shipbuilding ship repair'], ['336612', 'vessel'], ['3366', 'shipbuilding'], ['541360', 'hydrographic survey'], ['541330', 'engineering'],
    ['541370', 'hydrographic survey'], ['221310', 'water supply'], ['221320', 'water supply'], ['562910', 'remediation'], ['482', 'railway'],
];
NAICS_WORDS.sort((a, b) => b[0].length - a[0].length);
const naicsWords = (code) => (NAICS_WORDS.find(([p]) => String(code || '').startsWith(p)) || [, ''])[1];

const PORTALS = {
    usa: {
        country: 'United States',
        name: 'SAM.gov (USA)',
        website: 'https://sam.gov/search/?index=opp',
        currency: 'USD',
        // SAM.gov Contract Opportunities: the official public data extract (data.gov, no key):
        // falextracts/Contract Opportunities/datagov/ContractOpportunitiesFullCSV.csv (~220 MB,
        // every notice), streamed and read twice a day. Kept: Active = Yes, a response deadline
        // still ahead, notice type solicitation / combined synopsis-solicitation / presolicitation.
        // The contact columns (names, e-mails, phones) and awardee are never read.
        cache: null,
        async load(health) {
            if (this.cache && Date.now() - this.cache.at < 11 * 3600 * 1000) return this.cache.items;
            const TYPES = /^(Solicitation|Combined Synopsis\/Solicitation|Presolicitation)$/i;
            const now = Date.now();
            const items = [];
            const byKey = new Map();
            const res = await http(health, { url: 'https://s3.amazonaws.com/falextracts/Contract%20Opportunities/datagov/ContractOpportunitiesFullCSV.csv', responseType: 'stream', timeout: 900000, headers: { Accept: 'text/csv, */*' } });
            await new Promise((resolve, reject) => {
                // streaming CSV: quoted fields may hold commas and line breaks
                let head = null;
                let row = [];
                let cur = '';
                let q = false;
                let pendingQuote = false;
                const done = () => {
                    row.push(cur);
                    cur = '';
                    if (!head) { head = row.map((h) => h.replace(/^﻿/, '')); row = []; return; }
                    const r = row;
                    row = [];
                    const at = (name) => r[head.indexOf(name)] || '';
                    if (at('Active') !== 'Yes' || !TYPES.test(at('Type'))) return;
                    const deadline = iso(at('ResponseDeadLine'));
                    if (!deadline || new Date(deadline).getTime() < now) return;
                    const id = at('NoticeId');
                    // one entry per solicitation number: a solicitation replaces its presolicitation
                    const key = at('Sol#') || id;
                    const prev = byKey.get(key);
                    if (prev && String(prev.date) > String(iso(at('PostedDate')))) return;
                    const naics = at('NaicsCode');
                    byKey.set(key, {
                        id: `us-${id}`,
                        portal: 'usa',
                        title: clean(at('Title')),
                        text: clean(at('Description')).slice(0, 600),
                        reference: `SAM ${at('Sol#') || id.slice(0, 10)}`,
                        buyer: [clean(at('Department/Ind.Agency')), clean(at('Office'))].filter(Boolean).join(' — ') || null,
                        city: [clean(at('PopCity')), clean(at('PopState'))].filter(Boolean).join(', ') || [clean(at('City')), clean(at('State'))].filter(Boolean).join(', ') || null,
                        deadline,
                        date: iso(at('PostedDate')),
                        type: [at('Type'), at('SetASide')].filter(Boolean).join(' · '),
                        value: null,
                        cpv: [],
                        // matched on the title + the NAICS industry, not the long description
                        // (descriptions of parts orders mention ports of delivery, shipping, storage …)
                        match: `${clean(at('Title')).replace(/^\d{2,4}--/, '')} ${naicsWords(naics)}`,
                        link: `https://sam.gov/opp/${id}/view`,
                    });
                };
                res.data.setEncoding('latin1');
                res.data.on('data', (chunk) => {
                    for (let i = 0; i < chunk.length; i++) {
                        const ch = chunk[i];
                        if (pendingQuote) {
                            pendingQuote = false;
                            if (ch === '"') { cur += '"'; continue; }
                            q = false;
                        }
                        if (q) {
                            if (ch === '"') pendingQuote = true;
                            else if (cur.length < 2000) cur += ch;
                        }
                        else if (ch === '"') q = true;
                        else if (ch === ',') { row.push(cur); cur = ''; }
                        else if (ch === '\n') done();
                        else if (ch !== '\r') cur += ch;
                    }
                });
                res.data.on('end', () => { if (cur || row.length) done(); resolve(); });
                res.data.on('error', reject);
            });
            items.push(...byKey.values());
            this.cache = { at: Date.now(), items };
            return items;
        },
    },

    canada: {
        country: 'Canada',
        name: 'CanadaBuys (Canada)',
        website: 'https://canadabuys.canada.ca/en/tender-opportunities',
        currency: 'CAD',
        // CanadaBuys open data: the official CSV of every open tender notice
        // (canadabuys.canada.ca/opendata/pub/openTenderNotice-ouvertAvisAppelOffres.csv, ~6 MB,
        // ~900 notices, refreshed by CanadaBuys every few hours). Federal departments plus many
        // provincial / municipal buyers that publish there. The contact person's name, e-mail and
        // phone columns are never read.
        async load(health) {
            const res = await http(health, { url: 'https://canadabuys.canada.ca/opendata/pub/openTenderNotice-ouvertAvisAppelOffres.csv', responseType: 'text', timeout: 300000, headers: { Accept: 'text/csv, */*' } });
            const s = String(res.data);
            const rows = [];
            let row = [];
            let cur = '';
            let q = false;
            for (let i = 0; i < s.length; i++) {
                const ch = s[i];
                if (q) { if (ch === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
                else if (ch === '"') q = true;
                else if (ch === ',') { row.push(cur); cur = ''; }
                else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
                else if (ch !== '\r') cur += ch;
            }
            const head = (rows.shift() || []).map((h) => h.replace(/^﻿/, ''));
            const col = (name) => head.indexOf(name);
            const C = {
                title: col('title-titre-eng'), ref: col('referenceNumber-numeroReference'), sol: col('solicitationNumber-numeroSollicitation'),
                date: col('publicationDate-datePublication'), close: col('tenderClosingDate-appelOffresDateCloture'), status: col('tenderStatus-appelOffresStatut-eng'),
                unspsc: col('unspscDescription-eng'), gsin: col('gsinDescription-nibsDescription-eng'), method: col('procurementMethod-methodeApprovisionnement-eng'),
                buyer: col('contractingEntityName-nomEntitContractante-eng'), city: col('contractingEntityAddressCity-entiteContractanteAdresseVille-eng'),
                prov: col('contractingEntityAddressProvince-entiteContractanteAdresseProvince-eng'), url: col('noticeURL-URLavis-eng'),
                desc: col('tenderDescription-descriptionAppelOffres-eng'), cat: col('procurementCategory-categorieApprovisionnement'),
            };
            const now = Date.now();
            const items = [];
            for (const r of rows) {
                const v = (k) => (C[k] >= 0 ? r[C[k]] || '' : '');
                if (!v('title') || (v('status') && !/open/i.test(v('status')))) continue;
                // closing time is Eastern time
                const deadline = v('close') ? iso(`${v('close')}${/T/.test(v('close')) ? '' : 'T23:59:00'}-05:00`) : null;
                if (!deadline || new Date(deadline).getTime() < now) continue;
                items.push({
                    id: `ca-${v('ref').replace(/[^\w-]/g, '')}`,
                    portal: 'canada',
                    title: clean(v('title')),
                    text: clean([v('unspsc'), v('gsin'), v('desc')].filter(Boolean).join(' · ')).slice(0, 600),
                    reference: v('sol') ? `${v('ref')} (${clean(v('sol'))})` : v('ref'),
                    buyer: clean(v('buyer')) || null,
                    city: [clean(v('city')), clean(v('prov'))].filter(Boolean).join(', ') || null,
                    deadline,
                    date: iso(v('date')),
                    type: [clean(v('method')), /CNST/.test(v('cat')) ? 'construction' : ''].filter(Boolean).join(' · ') || null,
                    value: null,
                    cpv: [],
                    link: v('url') || 'https://canadabuys.canada.ca/en/tender-opportunities',
                });
            }
            return items;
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
            require('../services/sourceHealth.service').recordLive('northamerica', key, p.name, { found: list.length });
            console.log(`[North America] ${p.name}: ${list.length} open tenders read, ${kept.size} match the company keywords`);
            saveCacheSoon();
        }
        catch (err) {
            st.health.last_error = err.message;
            require('../services/sourceHealth.service').recordLive('northamerica', key, PORTALS[key].name, { error: err.message });
            st.health.last_error_at = new Date().toISOString();
            console.error(`[North America] ${p.name} failed: ${err.message}`);
        }
    })().finally(() => { st.loading = null; });
    return st.loading;
}

let syncing = null;
function sync() {
    if (!syncing) syncing = Promise.all(Object.keys(PORTALS).map((k) => syncPortal(k))).finally(() => { syncing = null; });
    return syncing;
}

const CACHE_FILE = path.join(process.env.LIVE_CACHE_DIR || path.join(require('os').tmpdir(), 'tenderiq-live-cache'), 'northamerica.json.gz');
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
        catch (err) { console.warn('[North America] cache not saved:', err.message); }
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
    // big files (SAM.gov ~220 MB, itself read twice a day): never more often than every 2 hours
    SYNC_MS = Math.min(12 * 60, Math.max(120, Number(minutes) || 180)) * 60 * 1000;
    if (timer) { stopSync(); warmUp(); }
}

const anyLoaded = () => Object.values(state).some((s) => s.last_sync_at || s.items.size);
const stillLoading = () => Object.entries(state).filter(([, s]) => !s.last_sync_at && s.loading).map(([k]) => PORTALS[k].country);
async function ready(waitMs = 20000) {
    if (anyLoaded()) return;
    await Promise.race([sync(), wait(waitMs)]);
    if (!anyLoaded()) throw new AppError('North America tenders are loading (the first load after the server starts takes a few minutes). Please try again shortly.', 503);
}
const allItems = () => Object.values(state).flatMap((s) => [...s.items.values()]);

/* ------------------------------------------------------------------ */
/*  Region, country and city words                                    */
/* ------------------------------------------------------------------ */

// the countries of the region (Mexico: ComprasMX has no open feed yet)
const NA_COUNTRIES = ['United States', 'Canada', 'Mexico'];
const COUNTRY_WORDS = {
    'United States': ['united states', 'usa', 'u.s.a', 'us federal', 'sam.gov'], Canada: ['canada', 'canadian'],
};
const CITY_WORDS = {
    'United States': ['new york', 'los angeles', 'houston', 'seattle', 'tacoma', 'norfolk', 'baltimore', 'savannah', 'charleston', 'new orleans', 'long beach', 'oakland', 'san diego', 'galveston', 'corpus christi', 'jacksonville', 'miami', 'boston', 'philadelphia', 'honolulu', 'anchorage', 'guam', 'chicago', 'san francisco', 'pearl harbor', 'puerto rico'],
    Canada: ['vancouver', 'toronto', 'montreal', 'halifax', 'ottawa', 'quebec', 'calgary', 'edmonton', 'winnipeg', 'victoria', 'saint john', 'thunder bay', 'prince rupert', 'esquimalt', 'iqaluit', 'yellowknife', 'kingston'],
};
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const wordRx = (words) => new RegExp(`(^|[^a-z])(${[...new Set(words.map(norm))].map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?=[^a-z]|$)`);
const COUNTRY_RX = Object.entries(COUNTRY_WORDS).map(([country, words]) => [country, wordRx(words)]);
const CITY_RX = Object.entries(CITY_WORDS).flatMap(([country, cities]) => [...new Set(cities.map(norm))].map((name) => ({ country, name, rx: wordRx([name]) })));

/** { country, rest, city } when the text names a North American country or city, else null. */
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
const isNorthAmericaRegion = (region) => region === REGION || String(region || '').startsWith(COUNTRY_PREFIX)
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
    // (the World Bank does not lend to the United States / Canada)
    const all = require('./dedupe').dedupe(list.map(toTender));
    const synced = Object.values(state).map((s) => s.last_sync_at).filter(Boolean).sort();
    return {
        items: all.slice((pageNo - 1) * size, pageNo * size),
        total: all.length,
        page: pageNo,
        page_size: size,
        total_pages: Math.max(1, Math.ceil(all.length / size)),
        live_source: 'North America',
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
            open: st.items.size,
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
        source: { name: t.source_name, type: 'northamerica', url: t.source_url, can_fetch: false, live: true },
        fetched_at: null,
        fetch_error: null,
        notice_text: t.description,
        notice_text_original: null,
        note: { text: `Shown live from ${t.source_name}, nothing is stored. Tender documents are on the portal.`, link: t.source_url, link_label: `Open on ${t.source_name}` },
    };
}

async function countNorthAmerica() {
    if (!anyLoaded()) return null;
    return allItems().length;
}

async function sourceInfo({ fresh = false, offline = false } = {}) {
    if (fresh && !offline) await sync().catch(() => {});
    const ok = anyLoaded();
    const failing = Object.entries(state).filter(([, s]) => s.health.last_error).map(([k, s]) => `${PORTALS[k].name}: ${s.health.last_error}`);
    const calls = Object.values(state).reduce((a, s) => a + s.health.calls, 0);
    const okCalls = Object.values(state).reduce((a, s) => a + s.health.ok_calls, 0);
    const lastOk = Object.values(state).map((s) => s.health.last_ok_at).filter(Boolean).sort().pop() || null;
    return {
        id: 'northamerica',
        short_name: 'North America',
        adapter: 'northamerica',
        name: 'North America (SAM.gov USA, CanadaBuys Canada)',
        type: 'live',
        base_url: 'sam.gov (data.gov extract) · canadabuys.canada.ca (open data)',
        website: PORTALS.usa.website,
        open_path: `/tenders?country=${encodeURIComponent(REGION)}`,
        region_label: REGION,
        coverage: Object.entries(PORTALS).map(([k, p]) => `${p.country}: ${state[k].last_sync_at ? `${state[k].items.size} of ${state[k].read} open match the keywords` : state[k].loading ? 'loading' : state[k].health.last_error ? 'not working' : 'loading'}`).join(' · '),
        storage: `Not stored — kept in server memory, reloaded every ${SYNC_MS / 60000} minutes`,
        api_key: 'Not needed',
        status: ok ? (failing.length ? 'degraded' : 'online') : Object.values(state).some((s) => s.loading) ? 'loading' : 'unreachable',
        open_tenders: await countNorthAmerica(),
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
    REGION, COUNTRY_PREFIX, NA_COUNTRIES, isNorthAmericaRegion, countryInText, isLiveId: (id) => String(id || '').startsWith(ID_PREFIX),
    warmUp, stopSync, setSyncMinutes, sync, syncPortal, searchTenders, getTender, getDocuments, countNorthAmerica, countries, sourceInfo, status,
    PORTALS, state,
    // the Refresh button: which tenders are listed now (to count new ones after a sync)
    liveIds: () => Object.values(state).flatMap((st) => [...st.items.keys()]),
};
