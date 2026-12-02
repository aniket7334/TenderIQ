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
 *   Spain        PLACSP open-data ATOM feed (incremental)      ~1,300 open national tenders
 *   Italy        ANAC Pubblicità Legale API (keyword searches) calls with a future deadline
 *   Switzerland  SIMAP REST search + details (cookie session)  ~360 open national tenders
 *   Ireland      eTenders below-threshold list (HTML)           ~340 open national tenders
 *   Denmark      udbud.dk search API (DKE = below threshold)    ~30 open national tenders
 *   Portugal     BASE / IMPIC open-data file (daily)            ~680 open national tenders
 *   Sweden       Kommersannons list + details (Annan LOU)       ~45 open national tenders
 *   Austria      ANKÖ Kerndaten eForms feed (E3, incremental)   ~175 open national tenders
 *   Greece       KIMDIS open-data API (κάτω των ορίων)          ~5,400 open national tenders
 *   Czechia      VVZ eForms API (uverejnitTed false)            ~125 open national tenders
 *   Latvia       IUB open data, daily JSON files (pil-under …)  ~345 open national tenders
 *   Estonia      Riigihangete register monthly eForms XML      ~250 open national tenders
 *   Lithuania    CVP IS latest-procurements list + details     ~2,000 open calls (below-threshold kept)
 *   Malta        etenders.gov.mt (same ePPS software) + details  ~1,650 open calls (below-threshold kept)
 *
 * Kept in memory, reloaded every 60 minutes, and in a small disk cache (like the Middle East
 * module) so a restart shows tenders at once.
 */
const axios = require('axios');
const cheerio = require('cheerio');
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
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', aring: 'å', Aring: 'Å', auml: 'ä', Auml: 'Ä', ouml: 'ö', Ouml: 'Ö',
    uuml: 'ü', Uuml: 'Ü', oslash: 'ø', Oslash: 'Ø', aelig: 'æ', AElig: 'Æ', eacute: 'é', egrave: 'è', szlig: 'ß' };
const clean = (s) => String(s || '').replace(/<[^>]*>/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n] ?? ENTITIES[n.toLowerCase()] ?? m)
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

/**
 * A national portal on European Dynamics' ePPS software (Lithuania's CVP IS, Malta's
 * etenders.gov.mt): the public "latest calls for tenders" list (10 a page, newest first, session
 * cookie). Each call that matches the company keywords is opened once (kept in memory): "Above or
 * Below EU Threshold: Below" / "… tarptautinio pirkimo vertės ribos: Žemiau" = national (kept);
 * "Above" / "Virš" = on TED (left out); CPV codes and value from the page. Later loads read the
 * list only until they reach calls already seen. Columns are found by their headings (each
 * portal has its own set and language).
 */
function eppsPortal(cfg) {
    const H = cfg.host;
    return {
        country: cfg.country,
        name: cfg.name,
        light: true, // ePPS lists (Lithuania, Malta, Northern Ireland): small pages, not held back by loadLimit.js
        website: `${H}/epps/home.do`,
        currency: cfg.currency || 'EUR',
        english: !!cfg.english,
        uk: !!cfg.uk,
        ignore: cfg.ignore,
        seen: new Map(),    // resourceId → list entry
        details: new Map(), // resourceId → { above, cpv, nature, value }
        async load(health, { wanted }) {
            const jar = {};
            const take = (res) => (res.headers['set-cookie'] || []).forEach((c) => { const kv = c.split(';')[0]; const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); });
            const headers = () => ({ Accept: 'text/html,application/xhtml+xml', Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') });
            take(await http(health, { url: `${H}/epps/home.do`, headers: headers(), responseType: 'text' }));
            const MON = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };
            const TZ = { EET: '+02:00', EEST: '+03:00', CET: '+01:00', CEST: '+02:00', GMT: '+00:00', BST: '+01:00', UTC: '+00:00' };
            // "Wed Dec 09 09:00:00 EET 2026"
            const when = (s) => { const m = String(s).match(/(\w{3}) (\d{2}) (\d{2}:\d{2}:\d{2}) ([A-Z]{3,4}) (\d{4})/); return m && MON[m[1]] ? iso(`${m[5]}-${MON[m[1]]}-${m[2]}T${m[3]}${TZ[m[4]] || '+01:00'}`) : null; };
            const first = !this.seen.size;
            let pages = 250;
            let pager = 'd-3680175-p';
            let knownRun = 0;
            let col = null;
            for (let page = 1; page <= Math.min(pages, 250); page++) {
                const res = await http(health, { url: `${H}/epps/quickSearchAction.do?searchType=cftFTS&latest=true&${pager}=${page}`, headers: headers(), responseType: 'text' });
                take(res);
                const html = String(res.data);
                const $ = cheerio.load(html);
                if (page === 1) {
                    pager = (html.match(/\?(d-\d+-p)=\d+/) || [])[1] || pager;
                    const total = Number(((clean($('body').text()).match(/([\d,]+)\s+(?:rezultat|results)/i) || [])[1] || '').replace(/,/g, ''));
                    if (total) pages = Math.ceil(total / 10);
                    const heads = $('thead th').toArray().map((th) => clean($(th).text()).toLowerCase());
                    const find = (re) => heads.findIndex((h) => re.test(h));
                    col = {
                        title: find(/pavadinimas|^title/), ref: find(/pirkimo id|unique id/), buyer: find(/^pv$|^ca$|contracting/),
                        info: find(/informacija|info/), date: find(/paskelbimo|publication/), deadline: find(/terminas|deadline/),
                        proc: find(/būdas|procedure/), value: find(/vertė|value/),
                    };
                    if (col.title < 0) col.title = 1;
                }
                const rows = $('tbody tr').toArray();
                let fresh = 0;
                for (const tr of rows) {
                    const td = $(tr).find('td');
                    const cell = (i) => (i >= 0 ? td.eq(i) : $(''));
                    const a = cell(col.title).find('a').first();
                    const id = ((a.attr('href') || '').match(/resourceId=(\d+)/) || [])[1];
                    if (!id) continue;
                    if (!this.seen.has(id)) fresh++;
                    const title = clean(a.text());
                    const about = clean(cell(col.info).find('img').attr('title'));
                    const value = Number(clean(cell(col.value).text()).replace(/,/g, ''));
                    this.seen.set(id, {
                        id: `${cfg.prefix}-${id}`,
                        portal: cfg.key,
                        nation: cfg.nation || null,
                        title,
                        text: about && about !== title ? about.slice(0, 600) : '',
                        reference: `${cfg.ref} ${clean(cell(col.ref).text()) || id}`,
                        buyer: clean(cell(col.buyer).text()).replace(/\s*\(PV\)$/, '') || null,
                        city: null,
                        deadline: when(cell(col.deadline).text()),
                        date: when(cell(col.date).text()),
                        type: clean(cell(col.proc).text()) || null,
                        value: value > 0 ? value : null,
                        cpv: [],
                        link: `${H}/epps/cft/prepareViewCfTWS.do?resourceId=${id}`,
                    });
                }
                if (!rows.length) break;
                knownRun = fresh ? 0 : knownRun + 1;
                if (!first && knownRun >= 2) break; // reached calls already seen
                await wait(900);
            }
            const now = Date.now();
            const items = [];
            for (const [id, c] of this.seen) {
                if (!c.deadline || new Date(c.deadline).getTime() < now) { this.seen.delete(id); this.details.delete(id); continue; }
                if (!wanted(c)) continue;
                let d = this.details.get(id);
                if (!d) {
                    try {
                        const det = await http(health, { url: c.link, headers: headers(), responseType: 'text' });
                        const text = String(det.data).replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, '\n').replace(/&nbsp;/g, ' ').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n');
                        const level = (text.match(/(?:tarptautinio pirkimo vertės ribos|Above or Below EU Threshold)\s*:\n(\S+)/i) || [])[1] || '';
                        const val = Number(((text.match(/(?:Estimated Contract Value|Numatoma vertė) \(EUR\)\s*:\n([\d,.]+)/i) || [])[1] || '').replace(/,/g, ''));
                        d = {
                            above: /^(Virš|Above)/i.test(level),
                            cpv: [...new Set([...text.matchAll(/\n(\d{8})-/g)].map((m) => m[1]))],
                            nature: clean((text.match(/(?:Pirkimo objekto tipas|Procurement Type)\s*:\n([^\n]+)/) || [])[1]) || null,
                            value: val > 0 ? val : null,
                        };
                    }
                    catch { continue; }
                    this.details.set(id, d);
                    await wait(600);
                }
                if (d.above) continue; // above the EU threshold: on TED
                items.push({ ...c, cpv: d.cpv, value: c.value || d.value, type: [c.type, d.nature, 'below EU threshold'].filter(Boolean).join(' · ') });
            }
            return items;
        },
    };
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

    spain: {
        country: 'Spain',
        name: 'PLACSP (Spain)',
        website: 'https://contrataciondelestado.es/',
        currency: 'EUR',
        // The open-data ATOM feed (CODICE) of every tender update, newest first, ~2 days a file
        // (~10 MB), each file linking to the previous one. The first load reads back 4 weeks
        // (~14 files); later loads only the files newer than what is already known. Notices sent
        // to the EU journal ("DOUE") are on TED and left out; only "PUB" (open) ones are kept.
        // The feed also carries buyers' contact e-mails / phones — not read.
        known: new Map(),
        newest: null,
        seed(items, at) {
            for (const c of items) this.known.set(c.id, c);
            this.newest = new Date(new Date(at).getTime() - 3600 * 1000).toISOString();
        },
        async load(health) {
            const g = (e, re) => (e.match(re) || [])[1];
            const now = Date.now();
            const stopAt = this.newest || new Date(now - 28 * 86400000).toISOString();
            const seen = new Set();
            let url = 'https://contrataciondelestado.es/sindicacion/sindicacion_643/licitacionesPerfilesContratanteCompleto3.atom';
            let newest = null;
            for (let file = 0; file < 16 && url; file++) {
                const res = await http(health, { url, responseType: 'text', timeout: 180000, headers: { Accept: 'application/atom+xml, text/xml, */*' } });
                const xml = String(res.data);
                if (!xml.includes('<feed')) throw new Error('the feed answered with a web page (blocked?)');
                const entries = xml.split('<entry>').slice(1).map((e) => e.split('</entry>')[0]);
                let older = false;
                for (const e of entries) {
                    const updated = iso(g(e, /<updated>([^<]+)</));
                    if (!newest || (updated && updated > newest)) newest = updated;
                    if (updated && updated < stopAt) { older = true; continue; }
                    const num = g(e, /<id>[^<]*\/(\d+)<\/id>/);
                    if (!num || seen.has(num)) continue; // the newest version of a tender comes first
                    seen.add(num);
                    const id = `es-${num}`;
                    const status = g(e, /ContractFolderStatusCode[^>]*>([^<]+)</);
                    const endDate = g(e, /<cac:TenderSubmissionDeadlinePeriod>[\s\S]*?<cbc:EndDate>([^<]+)</);
                    const endTime = g(e, /<cac:TenderSubmissionDeadlinePeriod>[\s\S]*?<cbc:EndTime>([^<]+)</) || '23:59:00';
                    const deadline = endDate ? iso(`${endDate.slice(0, 10)}T${endTime.slice(0, 8)}+01:00`) : null;
                    if (status !== 'PUB' || /DOUE/.test(e) || !deadline || new Date(deadline).getTime() < now) {
                        this.known.delete(id); // awarded / closed / on TED since
                        continue;
                    }
                    const party = g(e, /<cac-place-ext:LocatedContractingParty>([\s\S]*?)<\/cac-place-ext:LocatedContractingParty>/) || '';
                    const value = Number(g(e, /<cbc:TaxExclusiveAmount[^>]*>([\d.]+)</) || g(e, /<cbc:EstimatedOverallContractAmount[^>]*>([\d.]+)</));
                    const typeCode = g(e, /<cac:ProcurementProject>[\s\S]*?<cbc:TypeCode[^>]*>(\d+)</);
                    this.known.set(id, {
                        id,
                        portal: 'spain',
                        title: clean(g(e, /<title>([\s\S]*?)<\/title>/)),
                        text: '',
                        reference: `PLACSP ${clean(g(e, /<cbc:ContractFolderID>([^<]+)</)) || num}`,
                        buyer: clean(g(party, /<cac:PartyName>\s*<cbc:Name>([^<]+)</)) || null,
                        city: clean(g(party, /<cbc:CityName>([^<]+)</)) || clean(g(e, /<cac:RealizedLocation>\s*<cbc:CountrySubentity>([^<]+)</)) || null,
                        deadline,
                        date: updated,
                        type: { 1: 'Supplies', 2: 'Services', 3: 'Works', 7: 'Works concession', 8: 'Services concession', 21: 'Public works concession' }[typeCode] || null,
                        value: value > 0 ? value : null,
                        cpv: [...e.matchAll(/<cbc:ItemClassificationCode[^>]*>(\d+)</g)].map((m) => m[1]),
                        link: clean(g(e, /<link href="([^"]+)"/)).replace(/&amp;/g, '&') || 'https://contrataciondelestado.es/',
                    });
                }
                if (older) break;
                url = clean(g(xml, /<link href="([^"]+)" rel="next"/)) || null;
                await wait(1500);
            }
            if (newest) this.newest = newest;
            for (const [id, c] of this.known) if (!c.deadline || new Date(c.deadline).getTime() < now) this.known.delete(id);
            return [...this.known.values()];
        },
    },

    simap: {
        country: 'Switzerland',
        name: 'SIMAP (Switzerland)',
        light: true, // small pages + details: not held back by loadLimit.js
        website: 'https://www.simap.ch/',
        currency: 'CHF',
        // The public REST search the site uses (a session cookie first: the site answers the first
        // request with a cookie check). Newest calls for tender first, 20 a page, last 60 days.
        // The list has no deadline, so the publication details are read — only for tenders that
        // match the company keywords, and once each (kept in memory). "publicationTed" ones are
        // on TED. The details also carry contact names / phones / e-mails — not kept.
        details: new Map(),
        async load(health, { wanted }) {
            const H = 'https://www.simap.ch';
            const jar = {};
            const get = async (url, params) => {
                for (let hop = 0; hop < 5; hop++) {
                    const res = await http(health, {
                        url, params: hop === 0 ? params : undefined, maxRedirects: 0, validateStatus: (s) => s < 400,
                        paramsSerializer: { indexes: null },
                        headers: { Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') },
                    });
                    (res.headers['set-cookie'] || []).forEach((c) => { const kv = c.split(';')[0]; const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); });
                    if (res.status >= 300 && res.headers.location) { url = new URL(res.headers.location, url).href; continue; }
                    return res;
                }
                throw new Error('too many redirects (cookie check)');
            };
            const pick = (o) => clean(o?.de || o?.fr || o?.it || o?.en);
            const cutoff = new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10);
            const now = Date.now();
            const items = [];
            let lastItem;
            for (let page = 0; page < 250; page++) {
                const res = await get(`${H}/rest/publications/v2/project/project-search`, {
                    lang: ['de', 'fr', 'it', 'en'], orderAddressCountryOnlySwitzerland: false, newestPubTypes: 'tender', ...(lastItem ? { lastItem } : {}),
                });
                const projects = res.data?.projects || [];
                let older = false;
                for (const p of projects) {
                    if (p.publicationDate && p.publicationDate < cutoff) { older = true; continue; }
                    if (p.pubType !== 'tender') continue;
                    const c = {
                        id: `ch-${p.projectNumber}`,
                        portal: 'simap',
                        title: pick(p.title),
                        text: (p.lots || []).map((l) => pick(l.title)).filter(Boolean).join(' · ').slice(0, 600),
                        reference: `SIMAP ${p.publicationNumber || p.projectNumber}`,
                        buyer: pick(p.procOfficeName) || null,
                        city: [pick(p.orderAddress?.city), p.orderAddress?.cantonId].filter(Boolean).join(', ') || null,
                        deadline: null,
                        date: iso(p.publicationDate),
                        type: [p.projectSubType, p.processType].filter(Boolean).join(' · '),
                        value: null,
                        cpv: [],
                        link: `${H}/en/project-detail/${p.id}`,
                    };
                    if (!c.title || !wanted(c)) continue;
                    let d = this.details.get(p.publicationId);
                    if (!d) {
                        const det = await get(`${H}/rest/publications/v1/project/${p.id}/publication-details/${p.publicationId}`);
                        d = { deadline: iso(det.data?.dates?.offerDeadline), ted: !!det.data?.['project-info']?.publicationTed };
                        this.details.set(p.publicationId, d);
                        await wait(400);
                    }
                    if (d.ted || !d.deadline || new Date(d.deadline).getTime() < now) continue;
                    items.push({ ...c, deadline: d.deadline });
                }
                lastItem = res.data?.pagination?.lastItem;
                if (older || projects.length < 20 || !lastItem) break;
                await wait(600);
            }
            if (this.details.size > 5000) this.details.clear();
            return items;
        },
    },

    anac: {
        country: 'Italy',
        name: 'ANAC Pubblicità Legale (Italy)',
        website: 'https://pubblicitalegale.anticorruzione.it/bandi',
        currency: 'EUR',
        // Italy's legal publication platform (since 2024): public JSON API. It is slow (up to ~20 s
        // a request) and its notice-type filter barely works, so it is searched with Italian
        // subject words over the last 60 days and only notices with a future deadline
        // (dataScadenza — calls for tender) and no TED link are kept. Award notices (with the
        // winners' tax codes) have no deadline and are dropped; those fields are never read.
        async load(health) {
            const API = 'https://pubblicitalegale.anticorruzione.it/api/v0/avvisi';
            const fmt = (d) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
            const now = new Date();
            const base = {
                dataPubblicazioneStart: fmt(new Date(now.getTime() - 60 * 86400000)), dataPubblicazioneEnd: fmt(now),
                codiceScheda: '1,3,5a,5b,6,8b,10', sortField: 'dataPubblicazione', sortDirection: 'desc', size: 50,
            };
            const WORDS = ['dragaggio', 'portuale', 'banchina', 'molo', 'pontile', 'scogliera', 'opere marittime', 'difesa costiera', 'ripascimento',
                'condotta sottomarina', 'darsena', 'palificazione', 'galleria stradale', 'tunnel', 'ponte', 'viadotto', 'stradale', 'ferroviaria', 'metropolitana',
                'acquedotto', 'fognatura', 'depuratore', 'impianti idraulici', 'ristrutturazione', 'nuova costruzione', 'riqualificazione'];
            const items = new Map();
            for (const w of WORDS) {
                for (let page = 0; page < 2; page++) {
                    let res;
                    try { res = await http(health, { url: API, params: { ...base, page, keywords: w }, timeout: 90000 }); }
                    catch (err) { if (/HTTP 5/.test(err.message)) break; throw err; }
                    const rows = res.data?.content || [];
                    for (const a of rows) {
                        if (!a.dataScadenza || new Date(a.dataScadenza) < now) continue;
                        const t = a.templates?.[0]?.template || {};
                        if (t.metadata?.link_eform_ted) continue; // on TED
                        const secs = Object.fromEntries((t.sections || []).map((x) => [x.name, x]));
                        const sa = (secs['SEZ. A - Committente']?.fields?.soggetti_sa || [])[0]?.denominazione_amministrazione;
                        const lots = secs['SEZ. C - Oggetto']?.items || [];
                        const lot = lots[0] || {};
                        const value = lots.reduce((s, l) => s + (Number(l.importo_complessivo_appalto || l.valore_appalto) || 0), 0);
                        items.set(a.idAvviso, {
                            id: `it-${a.idAvviso}`,
                            portal: 'anac',
                            title: clean(t.metadata?.titolo || t.metadata?.descrizione || lot.descrizione),
                            text: clean(lots.map((l) => l.descrizione).filter(Boolean).join(' · ')).slice(0, 600),
                            reference: lot.cig ? `CIG ${lot.cig}` : `ANAC ${String(a.idAvviso).slice(0, 8)}`,
                            buyer: clean(sa) || null,
                            city: clean(lot.luogo_istat) || null,
                            deadline: iso(a.dataScadenza),
                            date: iso(a.dataPubblicazione),
                            type: [lot.natura_principale, a.tipologia].filter(Boolean).join(' · ').replace(/_/g, ' ').toLowerCase(),
                            value: value > 0 ? value : null,
                            cpv: [],
                            link: lot.documenti_di_gara_link && !/superset/.test(lot.documenti_di_gara_link) ? lot.documenti_di_gara_link : `https://pubblicitalegale.anticorruzione.it/bandi/${a.idAvviso}`,
                        });
                    }
                    if (rows.length < 50) break;
                    await wait(1500);
                }
                await wait(1500);
            }
            return [...items.values()];
        },
    },

    denmark: {
        country: 'Denmark',
        name: 'udbud.dk (Denmark)',
        website: 'https://udbud.dk/',
        currency: 'DKK',
        // The public search API: all active notices, newest first, 100 a page (~25 pages).
        // National ones are "Annoncering under tærskelværdien" (bkSubTypeKode DKE…); the others are
        // EU directive notices with a TED number. Only calls for competition with a future deadline.
        async load(health) {
            const items = [];
            const now = Date.now();
            for (let page = 1; page <= 40; page++) {
                const res = await http(health, {
                    method: 'post', url: 'https://udbud.dk/soegning/public/soegeresultat',
                    headers: { 'Content-Type': 'application/json' },
                    data: {
                        fritekstQuery: '', filterDto: { cpvKoder: [] }, udbudStatusFilter: 'AKTIV',
                        pagineringDto: { aktuelSide: page, maksElementer: 100, sorteringFelt: 'PUBLIKATION_DATO', retning: 'Desc' },
                    },
                });
                const rows = res.data?.resultatElementDtoList || [];
                for (const r of rows) {
                    const d = r.dataDa || {};
                    if (!String(d.bkSubTypeKode || '').startsWith('DKE') || d.formulartypeKode !== 'competition') continue;
                    const deadline = iso((d.tidsfrister || [])[0]);
                    if (!deadline || new Date(deadline).getTime() < now) continue;
                    const pub = String(d.publiceringsdato || '').match(/(\d{2})-(\d{2})-(\d{4})/);
                    items.push({
                        id: `dk-${r.noticeId}`,
                        portal: 'denmark',
                        title: clean(d.titel),
                        text: clean(d.beskrivelse).slice(0, 600),
                        reference: `udbud.dk ${String(r.noticeId).slice(0, 8)}`,
                        buyer: clean(d.ordregiver) || null,
                        city: null,
                        deadline,
                        date: pub ? iso(`${pub[3]}-${pub[2]}-${pub[1]}T12:00:00+01:00`) : null,
                        type: 'Below EU threshold',
                        value: Number(d.anslaaetVaerdi) > 0 ? Number(d.anslaaetVaerdi) : null,
                        cpv: [d.cpvKode].filter(Boolean),
                        link: `https://udbud.dk/detaljevisning?noticeId=${r.noticeId}&noticeVersion=${r.noticeVersion || '01'}&noticePublicationNumber=${r.noticePublicationNumber || ''}`,
                    });
                }
                if (rows.length < 100 || page * 100 >= Number(res.data?.totaltAntalResultater || 0)) break;
                await wait(1000);
            }
            return items;
        },
    },

    ireland: {
        country: 'Ireland',
        name: 'eTenders (Ireland)',
        website: 'https://www.etenders.gov.ie/epps/viewCFTSAction.do?mode=search&threshold=prompt.below&isFTS=true&status=cft.status.tender.submission',
        currency: 'EUR',
        english: true,
        // The portal's own "below threshold, open for tender submission" list (10 a page, ~35 pages)
        // — below-threshold tenders are not on TED. The site rejects requests without normal
        // browser headers; nothing else is needed (no sign-in). Preliminary market consultations
        // are not calls for tender and are left out.
        async load(health) {
            const H = 'https://www.etenders.gov.ie';
            const headers = { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'en-GB,en;q=0.9' };
            const dmyt = (t) => { const m = clean(t).match(/(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})/); return m ? iso(`${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:00+00:00`) : null; };
            const items = [];
            const now = Date.now();
            let last = 1;
            for (let page = 1; page <= Math.min(last, 80); page++) {
                const res = await http(health, { url: `${H}/epps/viewCFTSAction.do?mode=search&threshold=prompt.below&d-3680175-p=${page}&isFTS=true&status=cft.status.tender.submission`, headers, responseType: 'text' });
                const html = String(res.data);
                if (/Request Rejected/i.test(html)) throw new Error('the portal rejected the request (bot defence)');
                if (page === 1) last = Math.max(1, ...[...html.matchAll(/d-3680175-p=(\d+)/g)].map((m) => Number(m[1])));
                const $ = cheerio.load(html);
                $('table#T01 tbody tr').each((_, tr) => {
                    const td = $(tr).find('td');
                    const cell = (i) => clean($(td[i]).text());
                    const href = $(tr).find('a[href*="resourceId="]').first().attr('href') || '';
                    if (!/prepareViewCfTWS/.test(href)) return; // market consultations etc.
                    const deadline = dmyt(cell(6));
                    if (!cell(1) || !deadline || new Date(deadline).getTime() < now) return;
                    const value = Number(cell(11).replace(/[^\d.]/g, ''));
                    items.push({
                        id: `ie-${cell(2)}`,
                        portal: 'ireland',
                        title: cell(1),
                        text: cell(4).slice(0, 600),
                        reference: `eTenders ${cell(2)}`,
                        buyer: cell(3) || null,
                        city: null,
                        deadline,
                        date: dmyt(cell(5)),
                        type: [cell(7), 'below EU threshold'].filter(Boolean).join(' · '),
                        value: value > 0 ? value : null,
                        cpv: [],
                        link: `${H}${href}`,
                    });
                });
                await wait(1200);
            }
            return items;
        },
    },

    portugal: {
        country: 'Portugal',
        name: 'BASE / IMPIC open data (Portugal)',
        website: 'https://www.base.gov.pt/',
        currency: 'EUR',
        // The portals (base.gov.pt, diariodarepublica.pt) refuse automated access, so the official
        // open-data file of every BASE notice of the year is used (dados.gov.pt, IMPIC, updated
        // weekly — newest notices up to a week late; ~66 MB, read once a day). Open = procedure /
        // urgent notices with a future proposal deadline; an amendment replaces its earlier notice
        // (one entry per procedure). There is no "on TED" flag: notices above the EU thresholds
        // (works ≥ €5.538 M, others ≥ €221 k) or saying "JOUE" / "Publicidade Internacional" are on
        // TED and left out.
        cache: null,
        async load(health) {
            if (this.cache && Date.now() - this.cache.at < 20 * 3600 * 1000) return this.cache.items;
            const year = new Date().getFullYear();
            const ds = await http(health, { url: 'https://dados.gov.pt/api/1/datasets/contratos-publicos-portal-base-impic-anuncios-de-2012-a-2026/' });
            const res = (ds.data?.resources || []).find((r) => String(r.title || '').toLowerCase() === `anuncios${year}.json`);
            if (!res?.url) throw new Error(`the open-data set has no anuncios${year}.json`);
            // The file is ~66 MB: read as a stream, one notice at a time (parsing it whole took
            // several hundred MB — more than the live server has), keeping only the fields used
            const today = new Date().toISOString().slice(0, 10);
            const latest = new Map(); // procedure → newest notice (procedure / urgent / amendment)
            const KEEP = ['tipoActo', 'nAnuncio', 'IDAnuncio', 'dataPublicacao', 'DataLimitePropostas', 'descricaoAnuncio', 'PrecoBase',
                'tiposContrato', 'designacaoEntidade', 'modeloAnuncio', 'CPVs', 'url', 'PecasProcedimento'];
            const take = (a) => {
                const act = String(a.tipoActo || '');
                if (!/procedimento|urgente|altera/i.test(act)) return;
                const root = (a.anuncioAnterior || []).map((p) => p.antNAnuncio).filter(Boolean)[0] || a.nAnuncio;
                const prev = latest.get(root);
                if (!prev || String(a.dataPublicacao) >= String(prev.dataPublicacao)) latest.set(root, Object.fromEntries(KEEP.map((k) => [k, a[k]])));
            };
            const file = await http(health, { url: res.url, timeout: 300000, responseType: 'stream' });
            await new Promise((resolve, reject) => {
                // split the top-level JSON array into its objects (strings and escapes respected)
                let depth = 0; let inStr = false; let esc = false; let buf = '';
                file.data.setEncoding('utf8');
                file.data.on('data', (chunk) => {
                    for (let i = 0; i < chunk.length; i++) {
                        const ch = chunk[i];
                        if (depth >= 2) buf += ch;
                        if (inStr) {
                            if (esc) esc = false;
                            else if (ch === '\\') esc = true;
                            else if (ch === '"') inStr = false;
                            continue;
                        }
                        if (ch === '"') inStr = true;
                        else if (ch === '{' || ch === '[') {
                            depth++;
                            if (depth === 2 && ch === '{') buf = '{';
                        }
                        else if (ch === '}' || ch === ']') {
                            depth--;
                            if (depth === 1 && ch === '}') {
                                try { take(JSON.parse(buf)); } catch { /* a broken notice is skipped */ }
                                buf = '';
                            }
                        }
                    }
                });
                file.data.on('end', resolve);
                file.data.on('error', reject);
            });
            const items = [];
            for (const a of latest.values()) {
                if (!a.DataLimitePropostas || String(a.DataLimitePropostas) < today) continue;
                const title = clean(a.descricaoAnuncio);
                const price = Number(a.PrecoBase) || 0;
                const works = (a.tiposContrato || []).some((t) => /empreitada/i.test(t));
                if (/JOUE|publicidade internacional/i.test(title) || price >= (works ? 5538000 : 221000)) continue; // on TED
                items.push({
                    id: `pt-${a.IDAnuncio || a.nAnuncio}`,
                    portal: 'portugal',
                    title,
                    text: [...new Set(a.tiposContrato || [])].join(' · '),
                    reference: `DR ${a.nAnuncio}`,
                    buyer: clean(a.designacaoEntidade) || null,
                    city: null,
                    deadline: iso(`${String(a.DataLimitePropostas).slice(0, 10)}T23:59:00+00:00`),
                    date: iso(a.dataPublicacao),
                    type: [a.modeloAnuncio, a.tipoActo].filter(Boolean).join(' · '),
                    value: price > 0 ? price : null,
                    cpv: (a.CPVs || []).map((c) => String(c).split(' ')[0]),
                    link: a.url || a.PecasProcedimento || 'https://www.base.gov.pt/',
                });
            }
            this.cache = { at: Date.now(), items };
            return items;
        },
    },

    sweden: {
        country: 'Sweden',
        name: 'Kommersannons (Sweden)',
        light: true, // small pages + details: not held back by loadLimit.js
        website: 'https://www.kommersannons.se/Notices/TenderNotices',
        currency: 'SEK',
        // Sweden has ~6 registered notice databases; e-Avrop and Visma TendSign forbid robots,
        // Mercell / Opic sit behind a bot check. Kommersannons (Trafikverket, Stockholm, Gothenburg
        // and other buyers) is public: 40 notices a page (~19 pages, page 2+ is the page's own form
        // with its token and cookie). The list has no deadline or legal basis, so each notice that
        // matches the company keywords is opened once (kept in memory): "Rättslig grund: Annan
        // LOU" = national (kept), "Direktiv 2014/2x/EU" = on TED (left out).
        details: new Map(),
        async load(health, { wanted }) {
            const H = 'https://www.kommersannons.se';
            const jar = {};
            const cookie = () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
            const take = (res) => (res.headers['set-cookie'] || []).forEach((c) => { const kv = c.split(';')[0]; const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); });
            const headers = () => ({ Accept: 'text/html,application/xhtml+xml', Cookie: cookie() });
            const now = Date.now();
            const items = [];
            let token = '';
            let last = 1;
            for (let page = 1; page <= Math.min(last, 40); page++) {
                const res = page === 1
                    ? await http(health, { url: `${H}/Notices/TenderNotices`, headers: headers(), responseType: 'text' })
                    : await http(health, {
                        method: 'post', url: `${H}/Notices/TenderNotices`, responseType: 'text',
                        headers: { ...headers(), 'Content-Type': 'application/x-www-form-urlencoded' },
                        data: new URLSearchParams({ PageIndex: String(page), SearchString: '', SortAscending: 'True', __RequestVerificationToken: token }).toString(),
                    });
                take(res);
                const html = String(res.data);
                const $ = cheerio.load(html);
                if (page === 1) {
                    token = $('input[name="__RequestVerificationToken"]').first().attr('value') || '';
                    last = Number((html.match(/\d+\s*\/\s*(\d+)/) || [])[1]) || 1;
                }
                const cards = $('h4 a[href*="/Notices/"]');
                for (const el of cards.toArray()) {
                    const a = $(el);
                    const href = a.attr('href') || '';
                    const id = (href.match(/\/(\d+)$/) || [])[1];
                    const card = a.closest('h4').parent();
                    const head = clean(a.text());
                    const [ref, ...rest] = head.split(' - ');
                    const c = {
                        id: `se-${href.replace(/\D+/g, '-').replace(/^-|-$/g, '')}`,
                        portal: 'sweden',
                        title: clean(rest.join(' - ')) || head,
                        text: clean(card.find('p').first().text()).slice(0, 600),
                        reference: clean(ref) || `Kommers ${id}`,
                        buyer: null, city: null, deadline: null,
                        date: iso((card.text().match(/publicering\s+(\d{4}-\d{2}-\d{2})/) || [])[1]),
                        type: /Qualification/.test(href) ? 'Qualification notice' : 'Tender notice',
                        value: null, cpv: [],
                        link: `${H}${href}`,
                    };
                    if (!id || !wanted(c)) continue;
                    let d = this.details.get(href);
                    if (!d) {
                        const det = await http(health, { url: `${H}${href.replace('/Notices/', '/Notice/')}`, headers: headers(), responseType: 'text' });
                        const text = String(det.data).replace(/<[^>]+>/g, '\n').replace(/&nbsp;/g, ' ').replace(/\s*\n\s*/g, '\n');
                        const grab = (label) => clean((text.match(new RegExp(`${label}\\s*:?\\s*\\n?\\s*([^\\n]+)`)) || [])[1]);
                        // the date and the time are on separate lines: "30/11/2026" "23:59 +01:00"
                        const after = (label) => { const i = text.indexOf(label); return i < 0 ? '' : text.slice(i + label.length, i + label.length + 80).replace(/\n/g, ' '); };
                        const dl = after('Tidsfrist för mottagande av anbud').match(/(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})\s*([+-]\d{2}:\d{2})?/);
                        d = {
                            national: /Rättslig grund\s*:?\s*\n?\s*Annan/i.test(text),
                            eu: /Direktiv 2014\/2[345]\/EU/i.test(text),
                            deadline: dl ? iso(`${dl[3]}-${dl[2]}-${dl[1]}T${dl[4]}:${dl[5]}:00${dl[6] || '+01:00'}`) : null,
                            buyer: grab('Officiellt namn') || null,
                            city: grab('Ort') || null,
                            cpv: (text.match(/Huvudklassificering\s*\(\s*cpv\s*\)\s*:\s*(\d{8})/) || [])[1] || null,
                        };
                        this.details.set(href, d);
                        await wait(600);
                    }
                    if (!d.national || d.eu || !d.deadline || new Date(d.deadline).getTime() < now) continue;
                    items.push({ ...c, deadline: d.deadline, buyer: d.buyer, city: d.city, cpv: [d.cpv].filter(Boolean) });
                }
                if (!cards.length) break;
                await wait(1000);
            }
            if (this.details.size > 5000) this.details.clear();
            return items;
        },
    },

    austria: {
        country: 'Austria',
        name: 'ANKÖ Kerndaten (Austria)',
        website: 'https://www.ankoe.at/',
        currency: 'EUR',
        // The legally required open-data feed ("Kerndaten", BVergG 2018) of the ANKÖ platform: an
        // index of every notice (newest first) and each notice as eForms XML. EVI / USP forbid
        // robots on their search pages, so this feed is used. National = notice subtype E3
        // (below-threshold contract notice); EU subtypes (16/17/20, directive 2014/2x) are on TED.
        // First load reads notices changed in the last 30 days (~1,300); later loads only new or
        // changed ones. Contact e-mails / phones in the XML are not read.
        known: new Map(),   // id → item or null (not a national open call)
        lastmod: null,
        async load(health) {
            const idx = await http(health, { url: 'https://ogd.ankoe.at/api/v1/notices', responseType: 'text', timeout: 180000 });
            const entries = [...String(idx.data).matchAll(/<item[^>]*id="([^"]+)"[^>]*lastmod="([^"]+)"/g)].map((m) => ({ id: m[1], lastmod: m[2] }));
            const since = this.lastmod || new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 19);
            const todo = entries.filter((e) => e.lastmod > since).slice(0, 2500);
            const g = (x, re) => (x.match(re) || [])[1];
            const now = Date.now();
            let newest = this.lastmod;
            const queue = [...todo];
            const worker = async () => {
                for (let e = queue.shift(); e; e = queue.shift()) {
                    if (!newest || e.lastmod > newest) newest = e.lastmod;
                    let xml;
                    try { xml = String((await http(health, { url: `https://ogd.ankoe.at/api/v1/notices/${e.id}`, responseType: 'text' })).data); }
                    catch { continue; }
                    await wait(250);
                    const sub = g(xml, /<cbc:SubTypeCode[^>]*>([^<]+)</);
                    if (sub !== 'E3' || !/ContractNotice/.test(xml.slice(0, 400))) { this.known.set(e.id, null); continue; }
                    const end = g(xml, /<cac:TenderSubmissionDeadlinePeriod>[\s\S]*?<cbc:EndDate>([^<]+)</);
                    const endTime = g(xml, /<cac:TenderSubmissionDeadlinePeriod>[\s\S]*?<cbc:EndTime>([^<]+)</);
                    const tz = (String(end || '').match(/([+-]\d{2}:\d{2})$/) || [])[1] || '+01:00';
                    const deadline = end ? iso(`${end.slice(0, 10)}T${(endTime || '23:59:00').slice(0, 8)}${tz}`) : null;
                    // the buyer: the first organisation of the notice (eForms efac:Company)
                    const party = g(xml, /<efac:Company>([\s\S]*?)<\/efac:Company>/) || '';
                    const value = Number(g(xml, /<cbc:EstimatedOverallContractAmount[^>]*>([\d.]+)</));
                    this.known.set(e.id, {
                        id: `at-${e.id.slice(0, 13)}`,
                        portal: 'austria',
                        title: clean(g(xml, /<cac:ProcurementProject>[\s\S]*?<cbc:Name[^>]*>([^<]+)</)),
                        text: clean(g(xml, /<cac:ProcurementProject>[\s\S]*?<cbc:Description[^>]*>([^<]+)</)).slice(0, 600),
                        reference: `ANKÖ ${e.id.slice(0, 8).toUpperCase()}`,
                        buyer: clean(g(party, /<cac:PartyName>\s*<cbc:Name[^>]*>([^<]+)</)) || null,
                        city: clean(g(party, /<cbc:CityName>([^<]+)</)) || null,
                        deadline,
                        date: iso(g(xml, /<cbc:IssueDate>([^<]+)</)?.slice(0, 10)),
                        type: 'Below EU threshold',
                        value: value > 0 ? value : null,
                        cpv: [...new Set([...xml.matchAll(/<cbc:ItemClassificationCode listName="cpv">(\d+)</g)].map((m) => m[1]))],
                        link: `https://ogd.ankoe.at/api/v1/notices/${e.id}`,
                    });
                }
            };
            await Promise.all([worker(), worker()]);
            if (newest) this.lastmod = newest;
            const items = [];
            for (const [id, c] of this.known) {
                if (!c) continue;
                if (!c.deadline || new Date(c.deadline).getTime() < now) { this.known.delete(id); continue; }
                items.push(c);
            }
            return items;
        },
        seed(items, at) {
            for (const c of items) this.known.set(c.id.replace(/^at-/, ''), c);
            this.lastmod = new Date(new Date(at).getTime() - 3600 * 1000).toISOString().slice(0, 19);
        },
    },

    greece: {
        country: 'Greece',
        name: 'KIMDIS open data (Greece)',
        website: 'https://cerpp.eprocurement.gov.gr/',
        currency: 'EUR',
        // KIMDIS (the central public-procurement register) open-data API: calls with a deadline in
        // the next 180 days, 50 a page (~150 pages). National = legalContext "κάτω των ορίων"
        // (below the EU thresholds); "άνω των ορίων" ones are on TED. Cancelled notices are dropped
        // and an amendment replaces the notice it amends (one entry per call). The person who
        // signed / authored a notice (signers, authorEmail) is never read.
        async load(health) {
            const day = (d) => d.toISOString().slice(0, 10);
            const body = { finalDateFrom: `${day(new Date())} 00:00`, finalDateTo: `${day(new Date(Date.now() + 179 * 86400000))} 23:59` };
            const now = Date.now();
            const byRef = new Map();
            const amended = new Set();
            for (let page = 0; page < 300; page++) {
                let res;
                try {
                    res = await http(health, { method: 'post', url: `https://cerpp.eprocurement.gov.gr/khmdhs-opendata/notice?page=${page}`, data: body, headers: { 'Content-Type': 'application/json' } });
                }
                catch (err) {
                    if (/HTTP 404/.test(err.message)) break; // 404 = no (more) notices
                    // the connection dropped late in a long read: keep the pages already read
                    if (page >= 20) { console.warn(`[Europe national] KIMDIS stopped at page ${page}: ${err.message} — keeping what was read`); break; }
                    throw err;
                }
                const rows = res.data?.content || [];
                for (const x of rows) {
                    if (x.amendedNoticeADAM) amended.add(x.amendedNoticeADAM);
                    if (x.cancelled || x.revoked) continue;
                    if (!/κάτω των ορίων/.test(String(x.legalContext?.value || ''))) continue; // above thresholds → on TED
                    const deadline = x.finalSubmissionDate ? iso(`${String(x.finalSubmissionDate).slice(0, 19)}+02:00`) : null;
                    if (!deadline || new Date(deadline).getTime() < now) continue;
                    const cpv = (x.objectDetails || []).flatMap((o) => (o.cpvs || []).map((c) => String(c.key || '').split('-')[0])).filter(Boolean);
                    byRef.set(x.referenceNumber, {
                        id: `gr-${x.referenceNumber}`,
                        portal: 'greece',
                        title: clean(x.title),
                        text: clean((x.objectDetails || []).map((o) => o.shortDescription).filter((t) => t && t !== x.title).join(' · ')).slice(0, 600),
                        reference: `KIMDIS ${x.referenceNumber}`,
                        buyer: clean(x.organization?.value) || null,
                        city: clean(x.nutsCity) || null,
                        deadline,
                        date: iso(x.submissionDate || x.signedDate),
                        type: [x.contractType?.value, x.typeOfProcedure?.value].filter(Boolean).join(' · '),
                        value: Number(x.totalCostWithoutVAT) > 0 ? Number(x.totalCostWithoutVAT) : null,
                        cpv: [...new Set(cpv)],
                        link: x.diavgeiaLink || x.documentLink || x.biddingWebsite || 'https://cerpp.eprocurement.gov.gr/',
                    });
                }
                if (res.data?.last || !rows.length) break;
                await wait(400);
            }
            for (const ref of amended) byRef.delete(ref); // the amendment is the current notice
            return [...byRef.values()];
        },
    },

    czechia: {
        country: 'Czechia',
        name: 'Věstník veřejných zakázek (Czechia)',
        website: 'https://vvz.nipez.cz/',
        currency: 'CZK',
        // The public eForms API of the Czech procurement journal (VVZ): calls for competition with
        // a future deadline (~1,400, 100 a page). National = uverejnitTed false (below threshold);
        // the rest also go to TED. Cancelled / invalidated forms are left out. The API's user fields
        // (owner, createdBy, updatedBy) are never read.
        async load(health) {
            const FORMS = ['10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21', '22', '23', '24', 'F02', 'F05', 'F12', 'F17', 'F21', 'F22', 'F23', 'F24', 'CZ02', 'CZ07'];
            const items = [];
            const now = Date.now();
            for (let page = 1; page <= 40; page++) {
                const q = new URLSearchParams([
                    ['formGroup', 'vz'], ['form', 'vz'], ['workflowPlace', 'UVEREJNENO_VVZ'],
                    ['data.formularZneplatnen', 'false'], ['data.zakazkaZrusena', 'false'],
                    ...FORMS.map((f) => ['data.druhFormulare[]', f]),
                    ['data.lhutaNabidkyZadosti[gte]', new Date().toISOString()],
                    ['order[data.lhutaNabidkyZadosti]', 'ASC'], ['page', String(page)], ['limit', '100'],
                ]);
                const res = await http(health, { url: `https://api.vvz.nipez.cz/api/submissions/search?${q}` });
                const rows = Array.isArray(res.data) ? res.data : [];
                for (const x of rows) {
                    const d = x.data || {};
                    if (d.uverejnitTed !== false) continue; // on TED
                    const deadline = iso(d.lhutaNabidkyZadosti);
                    if (!deadline || new Date(deadline).getTime() < now) continue;
                    items.push({
                        id: `cz-${x.id}`,
                        portal: 'czechia',
                        title: clean(d.nazevZakazky),
                        text: '',
                        reference: `VVZ ${d.evCisloZakazkyVvz || x.variableId}`,
                        buyer: clean((d.zadavatele || [])[0]?.nazev) || null,
                        city: null,
                        deadline,
                        date: iso(d.datumUverejneniVvz),
                        type: 'Below EU threshold',
                        value: null,
                        cpv: [],
                        link: `https://vvz.nipez.cz/vyhledat-formular/${x.id}`,
                    });
                }
                const total = Number(res.headers['x-total-count'] || 0);
                if (rows.length < 100 || page * 100 >= total) break;
                await wait(1200);
            }
            return items;
        },
    },

    latvia: {
        country: 'Latvia',
        name: 'IUB open data (Latvia)',
        website: 'https://www.iub.gov.lv/',
        currency: 'EUR',
        // The Procurement Monitoring Bureau's (IUB) open data (open.iub.gov.lv, CC0): one JSON file
        // of every notice per day. The last 45 days are read once; later loads read only new days
        // (and the last two again). National = legal basis "pil-under" / "law-9" / "mk_104" (below
        // the EU thresholds); "pil-over" / "spsil-over" are on TED. The newest notice of a procedure
        // counts (an amendment replaces the call, a result notice closes it). The contact points
        // in the file (names, phones, e-mails) are never read.
        days: new Map(), // 'DD-MM-YYYY' → [{ proc, item }]
        async load(health) {
            const pad = (n) => String(n).padStart(2, '0');
            const now = Date.now();
            const order = [];
            for (let back = 45; back >= 0; back--) {
                const d = new Date(now - back * 86400000);
                const y = d.getUTCFullYear();
                const m = pad(d.getUTCMonth() + 1);
                const day = `${pad(d.getUTCDate())}-${m}-${y}`;
                order.push(day);
                if (this.days.has(day) && back > 1) continue;
                let res;
                try {
                    res = await http(health, { url: `https://open.iub.gov.lv/data/notice/${y}/${m}/${day}.json`, timeout: 180000, maxContentLength: 200 * 1024 * 1024 });
                }
                catch (err) {
                    if (/HTTP 404/.test(err.message)) { if (back > 1) this.days.set(day, []); continue; } // no file (yet) for that day
                    throw err;
                }
                const recs = [];
                for (const x of Array.isArray(res.data) ? res.data : []) {
                    const proc = x.procurementProcedureIdentifier || x.identifier;
                    if (!proc) continue;
                    const rec = { proc, item: null };
                    recs.push(rec);
                    if (x.formType !== 'competition' || !/under|law-9|mk_104/.test(String(x.procedureLegalBasis || ''))) continue;
                    const lots = Array.isArray(x.lots) ? x.lots : [];
                    const ends = lots.map((l) => {
                        const t = l.tenderingProcess || {};
                        const dm = String(t.deadlineReceiptTendersEndDate || '').match(/(\d{2})\/(\d{2})\/(\d{4})/);
                        return dm ? iso(`${dm[3]}-${dm[2]}-${dm[1]}T${String(t.deadlineReceiptTendersEndTime || '23:59').slice(0, 5)}:00+02:00`) : null;
                    }).filter(Boolean).sort();
                    const org = Array.isArray(x.organizationData) ? x.organizationData[0] : x.organizationData;
                    const value = lots.reduce((s, l) => s + (Number(l.additionalInformation?.estimatedValue) || 0), 0);
                    const title = clean(x.name);
                    rec.item = {
                        id: `lv-${proc}`,
                        portal: 'latvia',
                        title,
                        text: clean(lots.map((l) => l.name).filter((n) => n && n !== x.name).slice(0, 8).join(' · ')).slice(0, 600),
                        reference: `IUB ${x.procurementProject?.procurementIdentifier || proc.slice(0, 8)}`,
                        buyer: clean(org?.name) || null,
                        city: clean(lots.map((l) => l.place?.placePerformanceCity).find(Boolean) || org?.city) || null,
                        deadline: ends[ends.length - 1] || null,
                        date: iso(`${y}-${m}-${day.slice(0, 2)}T12:00:00+02:00`),
                        type: ['Below EU threshold', x.tenderingProcess?.procedureType].filter(Boolean).join(' · '),
                        value: value > 0 ? value : null,
                        cpv: [x.cpvType, ...(Array.isArray(x.additionalCpvType) ? x.additionalCpvType : [])].map((c) => String(c || '').split('-')[0]).filter(Boolean),
                        link: x.tenderingProcess?.documentsURL || x.tenderingTerms?.submissionURL || 'https://www.eis.gov.lv/EKEIS/Supplier',
                    };
                }
                this.days.set(day, recs);
                await wait(500);
            }
            for (const day of this.days.keys()) if (!order.includes(day)) this.days.delete(day);
            const latest = new Map(); // procedure → its newest notice
            for (const day of order) for (const r of this.days.get(day) || []) latest.set(r.proc, r);
            return [...latest.values()].map((r) => r.item).filter((c) => c && c.deadline && new Date(c.deadline).getTime() >= now);
        },
    },

    estonia: {
        country: 'Estonia',
        name: 'Riigihangete register (Estonia)',
        website: 'https://riigihanked.riik.ee/',
        currency: 'EUR',
        // The public-procurement register's open data: every contract notice of a month as eForms
        // XML (~30 MB a month). This month and last month are read; this month again every 6 hours.
        // National = the simplified national procedures (lihthange, väikehange, toetuse saaja ost …,
        // eForms "oth-single"), plus other procedures whose estimated value is below the EU
        // thresholds; the rest are on TED. A newer version of a notice replaces the older one.
        // Contact blocks in the XML are not read.
        months: new Map(), // 'YYYY/month/M' → { at, notices }
        async load(health) {
            const now = new Date();
            const keys = [-1, 0].map((k) => { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + k, 1)); return `${d.getUTCFullYear()}/month/${d.getUTCMonth() + 1}`; });
            const g = (x, re) => (x.match(re) || [])[1];
            for (const key of keys) {
                const old = this.months.get(key);
                const ttl = (key === keys[1] ? 6 : 24) * 3600 * 1000;
                if (old && Date.now() - old.at < ttl) continue;
                const res = await http(health, { url: `https://riigihanked.riik.ee/rhr/api/public/v1/opendata/notice/${key}/xml`, headers: { Accept: 'application/xml, */*' }, responseType: 'text', timeout: 300000, maxContentLength: 300 * 1024 * 1024 });
                const notices = [];
                for (const doc of String(res.data).split(/<ContractNotice[\s>]/).slice(1)) {
                    const x = doc.replace(/<cac:Contact>[\s\S]*?<\/cac:Contact>/g, '');
                    const body = x.slice(x.indexOf('</ext:UBLExtensions>') + 1);
                    const code = g(body, /<cbc:ProcedureCode[^>]*>([^<]+)</);
                    const nature = g(body, /<cbc:ProcurementTypeCode[^>]*>([^<]+)</);
                    const value = Number(g(x, /<cbc:EstimatedOverallContractAmount[^>]*>([\d.]+)</)) || 0;
                    const national = code === 'oth-single' || (value > 0 && value < (nature === 'works' ? 5538000 : 221000));
                    if (!national) continue; // above the EU thresholds: on TED
                    const ends = [...x.matchAll(/<cac:TenderSubmissionDeadlinePeriod>\s*<cbc:EndDate>([^<]+)<\/cbc:EndDate>\s*(?:<cbc:EndTime>([^<]+)<)?/g)]
                        .map((m) => { const tz = (m[1].match(/([+-]\d{2}:\d{2})$/) || [])[1] || '+02:00'; return iso(`${m[1].slice(0, 10)}T${(m[2] || '23:59:00').slice(0, 8)}${tz}`); })
                        .filter(Boolean).sort();
                    const company = g(x, /<efac:Company>([\s\S]*?)<\/efac:Company>/) || '';
                    const procNo = g(x, /procurement\/(\d+)\//);
                    const ref = g(body, /<cac:ProcurementProject>\s*<cbc:ID>([^<]+)</);
                    notices.push({
                        folder: g(body, /<cbc:ContractFolderID>([^<]+)</),
                        version: `${g(body, /<cbc:IssueDate>([^<]+)</) || ''}${g(body, /<cbc:VersionID>([^<]+)</) || ''}`,
                        item: {
                            id: `ee-${procNo || ref}`,
                            portal: 'estonia',
                            title: clean(g(body, /<cac:ProcurementProject>[\s\S]*?<cbc:Name[^>]*>([^<]+)</)),
                            text: clean(g(body, /<cac:ProcurementProject>[\s\S]*?<cbc:Description[^>]*>([^<]+)</)).slice(0, 600),
                            reference: `RHR ${ref || procNo}`,
                            buyer: clean(g(company, /<cac:PartyName>\s*<cbc:Name[^>]*>([^<]+)</)) || null,
                            city: clean(g(company, /<cbc:CityName>([^<]+)</)) || null,
                            deadline: ends[ends.length - 1] || null,
                            date: iso(g(body, /<cbc:IssueDate>([^<]+)</)?.slice(0, 10)),
                            type: clean(g(body, /<cac:TenderingProcess>\s*<cbc:Description[^>]*>([^<]+)</)) || 'Below EU threshold',
                            value: value > 0 ? value : null,
                            cpv: [...new Set([...x.matchAll(/<cbc:ItemClassificationCode listName="cpv">(\d+)</g)].map((m) => m[1]))],
                            link: procNo ? `https://riigihanked.riik.ee/rhr-web/#/procurement/${procNo}/general-info` : 'https://riigihanked.riik.ee/rhr-web/',
                        },
                    });
                }
                this.months.set(key, { at: Date.now(), notices });
                await wait(2000);
            }
            for (const key of this.months.keys()) if (!keys.includes(key)) this.months.delete(key);
            const latest = new Map(); // procurement → its newest notice version
            for (const key of keys) {
                for (const n of this.months.get(key)?.notices || []) {
                    const k = n.folder || n.item.id;
                    if (!latest.has(k) || n.version >= latest.get(k).version) latest.set(k, n);
                }
            }
            const t = Date.now();
            return [...latest.values()].map((n) => n.item).filter((c) => c.title && c.deadline && new Date(c.deadline).getTime() >= t);
        },
    },

    lithuania: eppsPortal({
        key: 'lithuania', prefix: 'lt', country: 'Lithuania', name: 'CVP IS (Lithuania)', host: 'https://viesiejipirkimai.lt', ref: 'CVP IS',
        // "kai" = when, and many word forms end in -kai ("diagnostikai"); Norwegian "kai" = quay
        ignore: /\p{L}*kai(?![\p{L}])/giu,
    }),

    malta: eppsPortal({
        key: 'malta', prefix: 'mt', country: 'Malta', name: 'etenders.gov.mt (Malta)', host: 'https://www.etenders.gov.mt', ref: 'eTenders MT', english: true,
    }),

    /* ---------- United Kingdom (merged into the UK views with Find a Tender) ---------- */

    contractsfinder: {
        country: 'United Kingdom',
        uk: true,
        english: true,
        name: 'Contracts Finder (UK)',
        website: 'https://www.contractsfinder.service.gov.uk/Search',
        currency: 'GBP',
        // Contracts Finder's public OCDS search API: tender-stage notices published in the last 60
        // days (100 a page, cursor paging), kept while active with a deadline ahead. Mostly England
        // and UK central government, incl. below-threshold contracts that never go to Find a
        // Tender; ones also on Find a Tender are listed once (dedupe). Contact points never read.
        async load(health) {
            const from = new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 19) + 'Z';
            const now = Date.now();
            const items = new Map();
            let url = `https://www.contractsfinder.service.gov.uk/Published/Notices/OCDS/Search?stages=tender&limit=100&publishedFrom=${from}`;
            for (let page = 0; url && page < 150; page++) {
                const res = await http(health, { url });
                for (const r of res.data?.releases || []) {
                    const t = r.tender || {};
                    const deadline = iso(t.tenderPeriod?.endDate);
                    if (t.status !== 'active' || !deadline || new Date(deadline).getTime() < now) continue;
                    const buyer = (r.parties || []).find((p) => (p.roles || []).includes('buyer')) || {};
                    const key = String(r.ocid || r.id);
                    const prev = items.get(key);
                    if (prev && String(prev.date) > String(iso(r.date))) continue; // newest release of a notice
                    const cpv = [t.classification?.id, ...(t.items || []).flatMap((i) => [i.classification?.id, ...(i.additionalClassifications || []).map((a) => a.id)])].filter(Boolean);
                    items.set(key, {
                        id: `cf-${key.replace(/^ocds-[a-z0-9]+-/, '').slice(0, 40)}`,
                        portal: 'contractsfinder',
                        nation: 'England',
                        title: clean(t.title),
                        text: clean(t.description).slice(0, 600),
                        reference: `CF ${String(r.id || '').slice(0, 8)}`,
                        buyer: clean(r.buyer?.name || buyer.name) || null,
                        city: clean(buyer.address?.locality) || null,
                        deadline,
                        date: iso(r.date),
                        type: clean(t.procurementMethodDetails || t.procurementMethod) || null,
                        value: Number(t.value?.amount) > 0 ? Number(t.value.amount) : null,
                        cpv: [...new Set(cpv.map((c) => String(c).slice(0, 8)))],
                        link: (t.documents || []).map((d) => d.url).find((u) => /contractsfinder/.test(u || '')) || 'https://www.contractsfinder.service.gov.uk/Search',
                    });
                }
                url = res.data?.links?.next || null;
                await wait(500);
            }
            return [...items.values()];
        },
    },

    scotland: {
        country: 'United Kingdom',
        uk: true,
        english: true,
        name: 'Public Contracts Scotland (UK)',
        website: 'https://www.publiccontractsscotland.gov.uk/',
        currency: 'GBP',
        // Public Contracts Scotland's official public API (api.publiccontractsscotland.gov.uk, OCDS,
        // one month a request): contract notices (type 2) and below-threshold site notices
        // (type 102) of this month and last month, kept while the deadline is ahead. The website
        // itself forbids robots; the API host is the published route for reuse.
        async load(health) {
            const now = new Date();
            const months = [-1, 0].map((k) => { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + k, 1)); return `${String(d.getUTCMonth() + 1).padStart(2, '0')}-${d.getUTCFullYear()}`; });
            const items = new Map();
            for (const month of months) {
                for (const type of [2, 102]) {
                    const res = await http(health, { url: 'https://api.publiccontractsscotland.gov.uk/v1/Notices', params: { dateFrom: month, noticeType: type, outputType: 0 }, timeout: 180000 });
                    for (const r of res.data?.releases || []) {
                        const t = r.tender || {};
                        const deadline = iso(t.tenderPeriod?.endDate);
                        if (!deadline || new Date(deadline).getTime() < now.getTime()) continue;
                        const buyer = (r.parties || []).find((p) => (p.roles || []).includes('buyer')) || {};
                        const ref = String(r.id || '').replace(/^rls-\d+-/, '');
                        const cpv = [t.classification?.id, ...(t.items || []).flatMap((i) => (i.additionalClassifications || []).map((a) => a.id))].filter(Boolean);
                        items.set(String(r.ocid || ref), {
                            id: `sc-${ref}`,
                            portal: 'scotland',
                            nation: 'Scotland',
                            title: clean(t.title),
                            text: clean(t.description).slice(0, 600),
                            reference: `PCS ${ref}`,
                            buyer: clean(r.buyer?.name || buyer.name) || null,
                            city: clean(buyer.address?.locality) || null,
                            deadline,
                            date: iso(r.date),
                            type: [clean(t.procurementMethodDetails), type === 102 ? 'below threshold' : ''].filter(Boolean).join(' · ') || null,
                            value: Number(t.value?.amount) > 0 ? Number(t.value.amount) : null,
                            cpv: [...new Set(cpv.map((c) => String(c).slice(0, 8)))],
                            link: `https://www.publiccontractsscotland.gov.uk/search/show/search_view.aspx?ID=${ref}`,
                        });
                    }
                    await wait(1500);
                }
            }
            return [...items.values()];
        },
    },

    nireland: eppsPortal({
        key: 'nireland', prefix: 'ni', country: 'United Kingdom', name: 'eTendersNI (UK)', host: 'https://etendersni.gov.uk', ref: 'eTendersNI', english: true, uk: true, nation: 'Northern Ireland', currency: 'GBP',
    }),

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
    // English-language portals (Ireland): the title itself is matched too
    // UK sources: the title + CPV codes only (their long descriptions — "continuous-wave laser",
    // "calibration of pipettes" — matched navigation / marine words that say nothing about the work)
    const uk = PORTALS[c.portal]?.uk;
    const ukTitle = uk ? c.title.replace(/\p{L}*haven|navigation house/giu, ' ') : '';
    const own = PORTALS[c.portal]?.english ? (uk ? ukTitle : `${c.title} ${c.text || ''}`) : '';
    // (a portal can drop words of its language that mean something else in another: Lithuanian
    // "kai" = when, Norwegian "kai" = quay)
    // (UK town names ending in -haven — Stonehaven, Whitehaven — are not the Dutch "haven" = port;
    // "Navigation House" is a building's name)
    const words = (uk ? ukTitle : `${c.title} ${c.text || ''}`).replace(PORTALS[c.portal]?.ignore || /$^/, ' ');
    const english = [own, europeKeywords(words), cpvWords(c.cpv)].filter(Boolean).join(' ');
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
    // 2 = dredging / dredging-related (first of all), 1 = a priority-1 keyword or a marine sector, 0 = rest
    const top = matched.some((x) => x.priority === 1) || c.categories.some((x) => PRIORITY_CATS.has(x));
    c.is_priority = require('../services/priority.service').isDredgingText(english) || c.categories.includes('Dredging') ? 2 : top ? 1 : 0;
    // (+ the reference and the portal's name, so a notice number or "boamp" finds it)
    // (+ the buyer and city without accents, so "riga" / "klaipeda" find "Rīga" / "Klaipėda")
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
            // wanted(c): would this tender match the company keywords? (lets a portal skip the
            // extra detail request for tenders that would be dropped anyway)
            // (on Render a few portal lists at a time, slow-but-small ones at once — see loadLimit.js)
            const list = await require('./loadLimit').limited(!p.light, () => p.load(st.health, { wanted: (c) => classify({ ...c }, k) }));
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
            require('../services/sourceHealth.service').recordLive('europe', key, p.name, { found: list.length });
            console.log(`[Europe national] ${p.name}: ${list.length} open national tenders read, ${kept.size} match the company keywords`);
            saveCacheSoon();
        }
        catch (err) {
            st.health.last_error = err.message;
            require('../services/sourceHealth.service').recordLive('europe', key, PORTALS[key].name, { error: err.message });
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
const SAVED = ['id', 'portal', 'nation', 'title', 'text', 'reference', 'buyer', 'city', 'deadline', 'date', 'type', 'value', 'cpv', 'link'];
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
        // a portal read incrementally (Spain's feed) continues from the cached list
        PORTALS[key].seed?.(v.items || [], v.at);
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
    // Default every hour; on the live server (Render, 512 MB) every 3 hours — reading the national
    // portals peaks at ~300 MB and their lists change slowly. Admin → Sources can set 30–360 minutes.
    const m = Number(minutes) || 60;
    const def = process.env.RENDER ? 180 : 60;
    SYNC_MS = Math.min(360, Math.max(30, m < 30 ? def : m)) * 60 * 1000;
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
    // UK portals (Contracts Finder, Scotland, NI) belong to the UK views (fts.js), not to Europe's
    const NATIONS = ['England', 'Scotland', 'Wales', 'Northern Ireland'];
    const nation = NATIONS.includes(region) ? region : null;
    const country = nation ? 'United Kingdom' : region && region !== 'Europe' ? region : null;
    const q = String(search || '').trim();
    const matches = require('../services/search.service').matcher(q);
    const cityQ = String(city || '').trim().toLowerCase();
    const out = allItems().filter((c) => (!c.deadline || c.deadline >= now)
        && (country ? PORTALS[c.portal].country === country : !PORTALS[c.portal].uk)
        && (!nation || c.nation === nation)
        && (!cityQ || c.search_text.includes(cityQ))
        && (!category || c.categories.includes(category))
        && (!q || matches(c.search_text)));
    // the closest matches to the search first (words in the title / its English keywords)
    const rel = require('../services/search.service').relevance(q);
    const score = new Map(q ? out.map((c) => [c.id, rel(`${c.title} ${c.keywords.join(' ')}`)]) : []);
    const pri = (a, b) => ((score.get(b.id) || 0) - (score.get(a.id) || 0)) || Number(b.is_priority) - Number(a.is_priority);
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
        location: [c.city, c.nation, p.country].filter(Boolean).join(', '),
        country: p.country,
        source_name: p.name,
        source_label: p.uk ? `${p.name} — shown live` : `${p.name} — national tender (not on TED), shown live`,
        source_url: c.link,
        is_priority: c.is_priority,
        priority_level: c.is_priority === 2 ? 5 : c.is_priority ? 4 : 0,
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
        base_url: 'boamp.fr · oeffentlichevergabe.de · doffin.no · hankintailmoitukset.fi · tenderned.nl · ezamowienia.gov.pl · contrataciondelestado.es · pubblicitalegale.anticorruzione.it · simap.ch · etenders.gov.ie · udbud.dk · dados.gov.pt · kommersannons.se · ogd.ankoe.at · cerpp.eprocurement.gov.gr · vvz.nipez.cz · open.iub.gov.lv · riigihanked.riik.ee · viesiejipirkimai.lt · etenders.gov.mt',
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
    // the Refresh button: which tenders are listed now (to count new ones after a sync)
    liveIds: () => Object.values(state).flatMap((st) => [...st.items.keys()]),
    // the Europe views are served by ted.js, which merges these in
    searchTenders: async () => { throw new AppError('Use the Europe region', 400); },
};
