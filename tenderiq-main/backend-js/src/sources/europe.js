"use strict";
/**
 * Europe — national tender portals, live (NOT stored), shown together with TED in the
 * Europe / country views of the Tenders page.
 *
 * TED (ted.js) already has every tender above the EU thresholds. These portals add the
 * smaller, national tenders that never go to TED. Each portal marks which of its tenders
 * are also on TED; those are left out here, so every tender is listed once (TED's entry).
 *
 * Only tenders that match the company keyword list (Admin → Keywords, "include", all of
 * them — marine, construction, road, rail, water …) are kept; "exclude" words drop a tender.
 * Titles are in French / German / Dutch / Norwegian / Finnish / Polish: europeGlossary.js
 * turns their words and the tenders' CPV codes into English keywords for that matching.
 *
 *   France       BOAMP open-data API (opendatasoft)           ~2,760 national tenders
 *   Germany      oeffentlichevergabe.de search (lots)          ~3,000 national lots
 *   Norway       Doffin search API                             ~45 % of 1,300 not on TED
 *   Finland      HILMA search                                  ~40 % of 1,550 national
 *   Netherlands  TenderNed public API                          ~10 % of 2,800 national
 *   Poland       e-Zamówienia (BZP) notices                    below-EU-threshold notices
 *
 * Kept in memory, reloaded every 60 minutes, and in a small disk cache (like the Middle East
 * module) so a restart shows tenders at once.
 */
const axios = require('axios');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const { AppError } = require('../middleware/errorHandler');
const { detectCategories } = require('../services/category.service');
const { europeKeywords, cpvWords } = require('./europeGlossary');

const ID_PREFIX = 'eun-';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
let SYNC_MS = 60 * 60 * 1000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const clean = (s) => String(s || '').replace(/<[^>]*>/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/[ \s]+/g, ' ').trim();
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
        console.warn('[Europe national] keywords unavailable:', err.message);
    }
    return kw;
}

/* ------------------------------------------------------------------ */
/*  The portals                                                        */
/* ------------------------------------------------------------------ */

const PORTALS = {
    boamp: {
        country: 'France',
        name: 'BOAMP (France)',
        website: 'https://www.boamp.fr/',
        currency: 'EUR',
        async load(health) {
            // One export call: every open contract notice that is NOT in the "Marchés européens"
            // family (those are the TED notices)
            const res = await http(health, {
                url: 'https://boamp-datadila.opendatasoft.com/api/explore/v2.1/catalog/datasets/boamp/exports/json',
                params: {
                    where: 'datelimitereponse>=now() and nature="APPEL_OFFRE" and famille!="JOUE"',
                    select: 'idweb,objet,nomacheteur,datelimitereponse,dateparution,famille_libelle,code_departement,type_marche,descripteur_libelle,url_avis,procedure_libelle',
                },
            });
            const rows = Array.isArray(res.data) ? res.data : [];
            return rows.map((r) => ({
                id: `boamp-${r.idweb}`,
                portal: 'boamp',
                title: clean(r.objet),
                text: (r.descripteur_libelle || []).join(' · '),
                reference: `BOAMP ${r.idweb}`,
                buyer: clean(r.nomacheteur) || null,
                city: (r.code_departement || []).length ? `Département ${(r.code_departement || []).join(', ')}` : null,
                deadline: iso(r.datelimitereponse),
                date: iso(r.dateparution),
                type: [(r.type_marche || []).join(', '), r.procedure_libelle, r.famille_libelle].filter(Boolean).join(' · '),
                value: null,
                cpv: [],
                link: r.url_avis || `https://www.boamp.fr/pages/avis/?q=idweb:${r.idweb}`,
            }));
        },
    },

    germany: {
        country: 'Germany',
        name: 'Öffentliche Vergabe (Germany)',
        website: 'https://oeffentlichevergabe.de/ui/de/search',
        currency: 'EUR',
        async load(health) {
            // The site's own search (lots), only national legal bases (UVgO / VOB/A / other) —
            // EU-directive procedures go to TED. 500 lots a page; one tender per notice.
            const today = new Date().toISOString().slice(0, 10);
            const notices = new Map();
            for (let page = 0; page < 20; page++) {
                const res = await http(health, {
                    method: 'post', url: 'https://oeffentlichevergabe.de/bkmk/searches',
                    headers: { 'Content-Type': 'application/json' },
                    data: {
                        SELECT: 'ALL', FROM: 'lots',
                        WHERE: [
                            { fields: ['allDeadlines'], operator: '>=', operands: [today] },
                            { fields: ['procedureLegalBasis'], operator: 'IN', operands: ['de-uvgo', 'de-vob', 'de-vob-a', 'de-other'] },
                        ],
                        PAGE: { number: page, size: 500 },
                        ORDER: { field: 'publicationDate', direction: 'DESC' },
                    },
                });
                const rows = res.data?.elements || [];
                for (const r of rows) {
                    const id = r.noticeIdentifier;
                    const title = clean(r.noticeTitle?.[0]?.value);
                    const lot = clean(r.lotTitle?.[0]?.value);
                    const n = notices.get(id) || {
                        id: `de-${id}`,
                        portal: 'germany',
                        title,
                        text: '',
                        reference: `Vergabe ${id}`,
                        // the buyer field sometimes carries a contact's phone / e-mail after the name: keep the name only
                        buyer: clean(String(r.buyers?.[0]?.name || '').split(',')[0]) || null,
                        city: clean(String(r.placesOfPerformance?.[0]?.city || '').replace(/^\d{4,5}\s+/, '')) || null,
                        deadline: iso(r.deadlineReceiptTenders || r.firstDeadline),
                        date: iso(r.publicationDate),
                        type: 'National procedure (below EU threshold)',
                        value: null,
                        cpv: [],
                        link: `https://oeffentlichevergabe.de/ui/de/search/details?noticeId=${encodeURIComponent(id)}`,
                    };
                    if (lot && lot !== title && !n.text.includes(lot)) n.text = [n.text, lot].filter(Boolean).join(' · ').slice(0, 600);
                    if (r.mainCpvCode && !n.cpv.includes(r.mainCpvCode)) n.cpv.push(r.mainCpvCode);
                    notices.set(id, n);
                }
                if (rows.length < 500 || (page + 1) * 500 >= Number(res.data?.totalElements || 0)) break;
                await wait(1000);
            }
            return [...notices.values()];
        },
    },

    doffin: {
        country: 'Norway',
        name: 'Doffin (Norway)',
        website: 'https://www.doffin.no/',
        currency: 'NOK',
        async load(health) {
            // The web app's search API: every ACTIVE notice, 100 a page; "sentToTed" ones are on TED.
            // It serves only the top 1,000 hits of a sort order, so the newest 1,000 are read
            // newest-first and the rest oldest-first.
            const items = new Map();
            const plan = [...Array(10)].map((_, i) => ['PUBLICATION_DATE_DESC', i + 1]);
            let total = Infinity;
            for (let i = 0; i < plan.length; i++) {
                const [sortBy, page] = plan[i];
                const res = await http(health, {
                    method: 'post', url: 'https://api.doffin.no/webclient/api/v2/search-api/search',
                    headers: { 'Content-Type': 'application/json' },
                    data: {
                        numHitsPerPage: 100, page, searchString: '', sortBy,
                        facets: {
                            cpvCodesLabel: { checkedItems: [] }, cpvCodesId: { checkedItems: [] }, type: { checkedItems: [] },
                            status: { checkedItems: ['ACTIVE'] }, contractNature: { checkedItems: [] },
                            procurementStrategicLabels: { checkedItems: [] }, publicationDate: { from: null, to: null },
                            location: { checkedItems: [] }, buyer: { checkedItems: [] }, winner: { checkedItems: [] },
                        },
                    },
                });
                const hits = res.data?.hits || [];
                total = Number(res.data?.numHitsTotal || 0);
                for (const h of hits) {
                    if (h.sentToTed) continue;
                    items.set(h.id, {
                        id: `doffin-${h.id}`,
                        portal: 'doffin',
                        title: clean(h.heading),
                        text: clean(h.description).slice(0, 600),
                        reference: `Doffin ${h.id}`,
                        buyer: clean((h.buyer || [])[0]?.name) || null,
                        city: (h.placeOfPerformance || []).join(', ') || null,
                        deadline: iso(h.deadline),
                        date: iso(h.issueDate || h.publicationDate),
                        type: 'National notice (not on TED)',
                        value: Number(h.estimatedValue?.amount) > 0 ? Number(h.estimatedValue.amount) : null,
                        cpv: [],
                        link: `https://www.doffin.no/notices/${h.id}`,
                    });
                }
                if (sortBy === 'PUBLICATION_DATE_DESC') {
                    if (hits.length < 100 || page * 100 >= total) break;
                    // last newest-first page: the rest from the oldest end
                    if (page === 10 && total > 1000) {
                        const rest = Math.min(10, Math.ceil((total - 1000) / 100));
                        for (let p = 1; p <= rest; p++) plan.push(['PUBLICATION_DATE_ASC', p]);
                    }
                }
                else if (hits.length < 100) break;
                await wait(1000);
            }
            return [...items.values()];
        },
    },

    hilma: {
        country: 'Finland',
        name: 'HILMA (Finland)',
        website: 'https://www.hankintailmoitukset.fi/',
        currency: 'EUR',
        async load(health) {
            // The public notice search, national procurements only (EU ones are on TED)
            const now = new Date().toISOString();
            const filter = `(search.in(mainType, 'ContractNotices|NationalNotices', '|') and expirationDate ge ${now}) and isPlan eq false and isNationalProcurement eq true`;
            const items = [];
            for (let skip = 0; skip < 5000; skip += 100) {
                const res = await http(health, {
                    url: 'https://www.hankintailmoitukset.fi/search/eformnotices',
                    params: { queryType: 'full', searchMode: 'all', $top: 100, $skip: skip, $count: true, $orderby: 'datePublished desc', $filter: filter },
                });
                const rows = res.data?.value || [];
                for (const n of rows) {
                    if (n.tedPublicationId) continue;
                    // "Eliel Saarisen tie 2 58900 RANTASALMI FIN" → "Rantasalmi"
                    const town = (String(n.organisationAddress || '').match(/\d{5}\s+([^\d]+?)\s+FIN?$/) || [])[1];
                    items.push({
                        id: `hilma-${n.noticeId}`,
                        portal: 'hilma',
                        title: clean(n.titleFi || n.titleEn || n.titleSv),
                        text: clean(n.descriptionFi || n.descriptionEn || '').slice(0, 600),
                        reference: `HILMA ${n.noticeNumber}`,
                        buyer: clean(n.organisationNameFi || n.organisationNameEn) || null,
                        city: town ? town.charAt(0) + town.slice(1).toLowerCase() : null,
                        deadline: iso(n.deadline || n.expirationDate),
                        date: iso(n.datePublished),
                        type: ['National procurement', n.procurementTypeCode].filter(Boolean).join(' · '),
                        value: Number(n.estimatedValue) > 0 ? Number(n.estimatedValue) : null,
                        cpv: String(n.cpvCodes || '').split(/\s+/).filter(Boolean),
                        link: n.procurementDocumentsUrl || (n.procedureId ? `https://www.hankintailmoitukset.fi/fi/public/procedure/${n.procedureId}/enotice/${n.noticeId}` : 'https://www.hankintailmoitukset.fi/'),
                    });
                }
                if (rows.length < 100 || skip + 100 >= Number(res.data?.['@odata.count'] || 0)) break;
                await wait(800);
            }
            return items;
        },
    },

    tenderned: {
        country: 'Netherlands',
        name: 'TenderNed (Netherlands)',
        website: 'https://www.tenderned.nl/aankondigingen/overzicht',
        currency: 'EUR',
        async load(health) {
            // Public API: every open contract notice (AAO), 100 a page; "europees" ones are on TED.
            // (The API has no national-only filter, so all pages are read.)
            const today = new Date().toISOString().slice(0, 10);
            const items = [];
            for (let page = 0; page < 60; page++) {
                const res = await http(health, {
                    url: 'https://www.tenderned.nl/papi/tenderned-rs-tns/v2/publicaties',
                    params: { publicatieType: 'AAO', sluitingsDatumVanaf: today, page, size: 100 },
                });
                const rows = res.data?.content || [];
                for (const c of rows) {
                    if (c.europees) continue;
                    items.push({
                        id: `tenderned-${c.publicatieId}`,
                        portal: 'tenderned',
                        title: clean(c.aanbestedingNaam),
                        text: clean(c.opdrachtBeschrijving).slice(0, 600),
                        reference: `TenderNed ${c.publicatieId}`,
                        buyer: clean(c.opdrachtgeverNaam) || null,
                        city: null,
                        deadline: c.sluitingsDatum ? iso(`${String(c.sluitingsDatum).slice(0, 19)}+01:00`) : null,
                        date: iso(c.publicatieDatum),
                        type: [c.typeOpdracht?.omschrijving, c.procedure?.omschrijving, 'national'].filter(Boolean).join(' · '),
                        value: null,
                        cpv: [],
                        link: `https://www.tenderned.nl/aankondigingen/overzicht/${c.publicatieId}`,
                    });
                }
                if (rows.length < 100 || page + 1 >= Number(res.data?.totalPages || 0)) break;
                await wait(800);
            }
            return items;
        },
    },

    poland: {
        country: 'Poland',
        name: 'e-Zamówienia BZP (Poland)',
        website: 'https://ezamowienia.gov.pl/mo-client-board/bzp/list',
        currency: 'PLN',
        async load(health) {
            // The BZP (below-EU-threshold notices; EU ones go to TED). Poland publishes thousands of
            // notices a month and every answer carries the full notice HTML (~40 KB each), so the
            // reader asks for the company's subjects (Polish words + CPV codes) over the last 60
            // days instead of everything. Broad subjects (construction, roads) give their newest 100.
            const API = 'https://ezamowienia.gov.pl/mo-board/api/v1/notice';
            const d = new Date();
            const to = d.toISOString().slice(0, 10);
            const from = new Date(d.getTime() - 60 * 86400000).toISOString().slice(0, 10);
            const SEARCHES = [
                ...['nabrzeż', 'falochron', 'pogłębian', 'bagrowan', 'portu', 'portow', 'morsk', 'umocnien', 'wybrzeż', 'rurociąg', 'przewiert',
                    'tunel', 'most', 'wiadukt', 'kolej', 'tramwaj', 'wodociąg', 'kanalizac', 'drog', 'budowa', 'przebudowa', 'statk', 'stoczni']
                    .map((w) => ({ OrderObject: w })),
                ...['45241000-1', '45243000-2', '45244000-3', '45246000-3', '45247000-0', '45252124-9', '45231100-6', '45221000-2']
                    .map((c) => ({ CpvCode: c })),
            ];
            const items = new Map();
            const now = Date.now();
            for (const q of SEARCHES) {
                for (let page = 1; page <= 4; page++) {
                    const res = await http(health, {
                        url: API,
                        params: { NoticeType: 'ContractNotice', PublicationDateFrom: from, PublicationDateTo: to, PageSize: 25, PageNumber: page, SortingColumnName: 'PublicationDate', SortingDirection: 'DESC', ...q },
                    });
                    const rows = Array.isArray(res.data) ? res.data : [];
                    for (const x of rows) {
                        if (x.isTenderAmountBelowEU === false) continue; // EU-threshold: on TED
                        if (!x.submittingOffersDate || new Date(x.submittingOffersDate).getTime() < now) continue;
                        items.set(x.noticeNumber, {
                            id: `pl-${String(x.bzpNumber || x.noticeNumber).replace(/[^\w]/g, '')}`,
                            portal: 'poland',
                            title: clean(x.orderObject),
                            text: '',
                            reference: x.bzpNumber || x.noticeNumber,
                            buyer: clean(x.organizationName) || null,
                            city: clean(x.organizationCity) || null,
                            deadline: iso(x.submittingOffersDate),
                            date: iso(x.publicationDate),
                            type: [x.orderType, 'below EU threshold'].filter(Boolean).join(' · '),
                            value: null,
                            cpv: [String(x.cpvCode || '').split(' ')[0]].filter(Boolean),
                            // no fixed public page per notice: the board's list (search the BZP number there)
                            link: 'https://ezamowienia.gov.pl/mo-client-board/bzp/list',
                        });
                    }
                    if (rows.length < 25) break;
                    await wait(700);
                }
                await wait(700);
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

/** English keywords, matched company keywords, categories, priority. Returns false when no keyword matches. */
function classify(c, k) {
    const english = [europeKeywords(`${c.title} ${c.text || ''}`), cpvWords(c.cpv)].filter(Boolean).join(' ');
    const all = `${c.title} ${c.text || ''} ${english}`.toLowerCase();
    if (k.exclude.some((w) => all.includes(w))) return false;
    const matched = k.include.filter((x) => x.match(english.toLowerCase()));
    if (!matched.length) return false;
    c.english = english;
    // Shown: the keywords whose own words are in the tender (a synonym match like "dolphin" for
    // piling is only shown when nothing literal matched)
    matched.sort((a, b) => a.priority - b.priority);
    const lower = english.toLowerCase();
    const literal = matched.filter((x) => lower.includes(x.word.toLowerCase()));
    c.keywords = (literal.length ? literal : matched.slice(0, 1)).map((x) => x.word);
    c.categories = detectCategories(english).map((x) => x.category).slice(0, 4);
    c.is_priority = matched.some((x) => x.priority === 1) || c.categories.some((x) => PRIORITY_CATS.has(x));
    c.search_text = `${all} ${c.keywords.join(' ')} ${c.buyer || ''} ${c.city || ''} ${PORTALS[c.portal].country}`.toLowerCase();
    return true;
}

async function syncPortal(key) {
    const st = state[key];
    if (st.loading) return st.loading;
    st.loading = (async () => {
        const p = PORTALS[key];
        try {
            const k = await keywords();
            const list = await p.load(st.health);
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
            console.log(`[Europe national] ${p.name}: ${list.length} open national tenders read, ${kept.size} match the company keywords`);
            saveCacheSoon();
        }
        catch (err) {
            st.health.last_error = err.message;
            st.health.last_error_at = new Date().toISOString();
            console.error(`[Europe national] ${p.name} failed: ${err.message}`);
        }
    })().finally(() => { st.loading = null; });
    return st.loading;
}

let syncing = null;
function sync() {
    if (!syncing) syncing = Promise.all(Object.keys(PORTALS).map((k) => syncPortal(k))).finally(() => { syncing = null; });
    return syncing;
}

const CACHE_FILE = path.join(process.env.LIVE_CACHE_DIR || path.join(require('os').tmpdir(), 'tenderiq-live-cache'), 'europe-national.json.gz');
const SAVED = ['id', 'portal', 'title', 'text', 'reference', 'buyer', 'city', 'deadline', 'date', 'type', 'value', 'cpv', 'link'];
let saveTimer = null;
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
        catch (err) { console.warn('[Europe national] cache not saved:', err.message); }
    }, 5000);
    saveTimer.unref?.();
}
function readCache() {
    try { return JSON.parse(zlib.gunzipSync(fs.readFileSync(CACHE_FILE)).toString('utf8')); }
    catch { return null; }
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
    const m = Number(minutes) || 60;
    SYNC_MS = Math.min(180, Math.max(30, m < 30 ? 60 : m)) * 60 * 1000;
    if (timer) { stopSync(); warmUp(); }
}

/* ------------------------------------------------------------------ */
/*  Filtering + mapping (used by ted.js for the Europe views)          */
/* ------------------------------------------------------------------ */

const allItems = () => Object.values(state).flatMap((s) => [...s.items.values()]);
const countries = () => [...new Set(Object.values(PORTALS).map((p) => p.country))];

/**
 * National tenders for a Europe view, best first (marine / priority keywords, then newest).
 * region: 'Europe' or a country name. Same filters as TED.
 */
function list({ region, city, category, search, sortBy } = {}) {
    const now = new Date().toISOString();
    const country = region && region !== 'Europe' ? region : null;
    const q = String(search || '').trim();
    const matches = require('../services/search.service').matcher(q);
    const cityQ = String(city || '').trim().toLowerCase();
    const out = allItems().filter((c) => (!c.deadline || c.deadline >= now)
        && (!country || PORTALS[c.portal].country === country)
        && (!cityQ || c.search_text.includes(cityQ))
        && (!category || c.categories.includes(category))
        && (!q || matches(c.search_text)));
    const pri = (a, b) => Number(b.is_priority) - Number(a.is_priority);
    if (sortBy === 'submission_deadline' || sortBy === 'submission_end_date') out.sort((a, b) => pri(a, b) || String(a.deadline).localeCompare(String(b.deadline)));
    else out.sort((a, b) => pri(a, b) || String(b.date).localeCompare(String(a.date)));
    return out;
}

function toTender(c) {
    const p = PORTALS[c.portal];
    return {
        id: `${ID_PREFIX}${c.id}`,
        is_live: true,
        live_source: p.name,
        title: c.title,
        original_language: null,
        title_keywords: c.keywords.join(', '),
        reference_number: c.reference,
        reference_no: c.reference,
        organization: c.buyer || '',
        client_name: c.buyer || '',
        category: c.categories[0] || 'General',
        categories: c.categories,
        tags: c.categories,
        cpv_codes: c.cpv || [],
        tender_type: c.type || 'open',
        procedure: c.type || null,
        status: 'new',
        internal_status: 'new',
        estimated_value: c.value || null,
        currency: p.currency,
        published_date: c.date,
        submission_deadline: c.deadline || '',
        submission_end_date: c.deadline,
        closing_date: c.deadline,
        city: c.city,
        location: [c.city, p.country].filter(Boolean).join(', '),
        country: p.country,
        source_name: p.name,
        source_label: `${p.name} — national tender (not on TED), shown live`,
        source_url: c.link,
        is_priority: c.is_priority,
        is_shortlisted: false,
        created_at: c.date,
    };
}

function find(id) {
    const key = String(id || '').slice(ID_PREFIX.length);
    for (const s of Object.values(state)) if (s.items.has(key)) return s.items.get(key);
    return null;
}

async function getTender(id) {
    const c = find(id);
    if (!c) throw new AppError('This tender is no longer listed as open on its portal (or the list is reloading).', 404);
    const p = PORTALS[c.portal];
    const t = toTender(c);
    const lines = [
        c.title,
        c.text ? `Details: ${c.text}` : null,
        `Matches your keywords: ${c.keywords.join(', ')}`,
        c.buyer ? `Buyer: ${c.buyer}` : null,
        c.type ? `Type: ${c.type}` : null,
        c.cpv?.length ? `CPV: ${c.cpv.join(', ')}` : null,
        'National tender — below the EU threshold, so it is not on TED.',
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
            notice_label: `Notice on ${p.name}`,
            submission_note: `The notice on ${p.name} links to the buyer's tender platform, where the documents are downloaded and bids submitted (usually after a free registration).`,
            buyer: { name: c.buyer, contact_name: null, email: null, phone: null, website: null, address: [c.city, p.country].filter(Boolean).join(', ') },
            language_note: `Original language of ${p.country}; matched to your keywords through TenderIQ's ${p.country} keyword list.`,
        },
    };
}

async function getDocuments(id) {
    const t = await getTender(id);
    return {
        items: [{ id: 'notice', file_name: `Notice on ${t.source_name}`, file_type: 'web', file_url: t.source_url, kind: 'bid' }],
        required_documents: [],
        details: {},
        source: { name: t.source_name, type: 'europe-national', url: t.source_url, can_fetch: false, live: true },
        fetched_at: null,
        fetch_error: null,
        notice_text: t.description,
        notice_text_original: null,
        note: { text: `Shown live from ${t.source_name}, nothing is stored. The notice links to the tender documents.`, link: t.source_url, link_label: `Open on ${t.source_name}` },
    };
}

const count = (region = 'Europe') => list({ region }).length;

async function sourceInfo({ fresh = false, offline = false } = {}) {
    if (fresh && !offline) await sync().catch(() => {});
    const ok = Object.values(state).some((s) => s.last_sync_at);
    const failing = Object.entries(state).filter(([, s]) => s.health.last_error).map(([k, s]) => `${PORTALS[k].name}: ${s.health.last_error}`);
    const calls = Object.values(state).reduce((a, s) => a + s.health.calls, 0);
    const okCalls = Object.values(state).reduce((a, s) => a + s.health.ok_calls, 0);
    const lastOk = Object.values(state).map((s) => s.health.last_ok_at).filter(Boolean).sort().pop() || null;
    return {
        id: 'eunational',
        short_name: 'Europe national',
        adapter: 'europe-national',
        name: `Europe national portals (${Object.values(PORTALS).map((p) => p.name).join(', ')})`,
        type: 'live',
        base_url: 'boamp.fr · oeffentlichevergabe.de · doffin.no · hankintailmoitukset.fi · tenderned.nl · ezamowienia.gov.pl',
        website: PORTALS.boamp.website,
        open_path: '/tenders?country=Europe',
        region_label: 'Europe (with TED)',
        coverage: Object.entries(PORTALS).map(([k, p]) => `${p.country}: ${state[k].last_sync_at ? `${state[k].items.size} of ${state[k].read}` : state[k].health.last_error ? 'not working' : 'loading'}`).join(' · '),
        storage: `Not stored — kept in server memory (and a small disk cache), reloaded every ${SYNC_MS / 60000} minutes; only tenders matching the company keywords, not on TED`,
        api_key: 'Not needed',
        status: ok ? (failing.length ? 'degraded' : 'online') : Object.values(state).some((s) => s.loading) ? 'loading' : 'unreachable',
        open_tenders: ok ? count() : null,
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

const status = async () => Object.fromEntries(Object.entries(state).map(([k, s]) => [k, { read: s.read, kept: s.items.size, last_sync_at: s.last_sync_at, last_error: s.health.last_error }]));

module.exports = {
    isLiveId: (id) => String(id || '').startsWith(ID_PREFIX),
    warmUp, stopSync, setSyncMinutes, sync, syncPortal, list, toTender, count, countries,
    getTender, getDocuments, sourceInfo, status, PORTALS, state,
    // the Europe views are served by ted.js, which merges these in
    searchTenders: async () => { throw new AppError('Use the Europe region', 400); },
};
