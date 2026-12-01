"use strict";
/**
 * South America — national tender portals, live (NOT stored), shown in the "South America" region
 * of the Tenders page (all countries, or one country).
 *
 *   Brazil     PNCP (Portal Nacional de Contratações Públicas) public API — calls open for proposals
 *   Colombia   SECOP II processes (datos.gov.co open data, Socrata) — competitive calls only
 *   Uruguay    Compras Estatales (ARCE) publications RSS
 *   Paraguay   DNCP OCDS API (contrataciones.gov.py) — "En Convocatoria (Abierta)"
 *
 * Like Europe's national portals, only tenders that match the company keyword list (Admin →
 * Keywords, "include") are kept; Spanish / Portuguese titles are turned into English keywords by
 * europeGlossary.js (Spain / Portugal entries) and the CPV / UNSPSC-free text. Kept in memory,
 * reloaded every few hours, with a small disk cache so a restart shows tenders at once.
 * Not read: anything about people (Colombia's direct contracts with individuals, suppliers,
 * contact points) — only competitive calls and the buying organisation.
 */
const axios = require('axios');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const { AppError } = require('../middleware/errorHandler');
const { detectCategories } = require('../services/category.service');
const { europeKeywords, cpvWords } = require('./europeGlossary');

const ID_PREFIX = 'sa-';
const REGION = 'South America';
const COUNTRY_PREFIX = 'South America: ';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
let SYNC_MS = 3 * 60 * 60 * 1000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (s) => String(s || '').replace(/<[^>]*>/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&nbsp;/g, ' ').replace(/&sol;/g, '/').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&([a-z]+);/gi, (m, n) => ({ Uacute: 'Ú', uacute: 'ú', oacute: 'ó', aacute: 'á', eacute: 'é', iacute: 'í', ntilde: 'ñ', Ntilde: 'Ñ' }[n] || m))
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
        console.warn('[South America] keywords unavailable:', err.message);
    }
    return kw;
}

/* ------------------------------------------------------------------ */
/*  The portals                                                        */
/* ------------------------------------------------------------------ */

const PORTALS = {
    brazil: {
        country: 'Brazil',
        name: 'PNCP (Brazil)',
        light: true, // small pages, slow server: not held back by loadLimit.js
        website: 'https://pncp.gov.br/app/editais',
        currency: 'BRL',
        // The PNCP public "consulta" API: calls whose proposal period is open
        // (/contratacoes/proposta), 50 a page, per procedure type: Concorrência (works / large
        // services) and Pregão (goods and common services incl. engineering). Direct awards
        // (dispensa / inexigibilidade) and accreditation calls (credenciamento) are not tenders.
        // The API is slow (15–60 s a page, sometimes HTTP 500): 4 pages at a time, a page that
        // still fails after the retries is skipped, and tenders are shown as they come in.
        async load(health, onPartial) {
            const until = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10).replace(/-/g, '');
            const now = Date.now();
            const items = new Map();
            const get = (mod, page) => http(health, { url: 'https://pncp.gov.br/api/consulta/v1/contratacoes/proposta', timeout: 180000, params: { dataFinal: until, codigoModalidadeContratacao: mod, pagina: page, tamanhoPagina: 50 } });
            const queue = [];
            let failed = 0;
            let firstOk = 0;
            for (const mod of [4, 5, 6, 7]) {
                let res;
                try { res = await get(mod, 1); }
                catch (err) { failed++; console.warn(`[South America] PNCP type ${mod} page 1: ${err.message}`); continue; }
                firstOk++;
                take(res);
                const pages = Math.min(Number(res.data?.totalPaginas) || 1, 600);
                for (let p = 2; p <= pages; p++) queue.push([mod, p]);
            }
            if (!firstOk) throw new Error('PNCP did not answer');
            function take(res) {
                if (res.status === 204 || !res.data) return;
                const fresh = [];
                {
                    for (const x of res.data.data || []) {
                        const deadline = x.dataEncerramentoProposta ? iso(`${x.dataEncerramentoProposta}-03:00`) : null;
                        if (!deadline || new Date(deadline).getTime() < now) continue;
                        const org = x.orgaoEntidade || {};
                        const unit = x.unidadeOrgao || {};
                        const id = String(x.numeroControlePNCP || '').replace(/[^\w]/g, '-');
                        const c = {
                            id: `br-${id}`,
                            portal: 'brazil',
                            title: clean(x.objetoCompra).slice(0, 400),
                            text: clean(x.informacaoComplementar).slice(0, 400),
                            reference: `PNCP ${x.numeroControlePNCP}`,
                            buyer: clean(org.razaoSocial) || null,
                            city: [clean(unit.municipioNome), unit.ufSigla].filter(Boolean).join(' - ') || null,
                            deadline,
                            date: iso(x.dataPublicacaoPncp ? `${x.dataPublicacaoPncp}-03:00` : null),
                            type: clean(x.modalidadeNome) || null,
                            value: Number(x.valorTotalEstimado) > 0 ? Number(x.valorTotalEstimado) : null,
                            cpv: [],
                            link: org.cnpj ? `https://pncp.gov.br/app/editais/${org.cnpj}/${x.anoCompra}/${x.sequencialCompra}` : 'https://pncp.gov.br/app/editais',
                        };
                        items.set(id, c);
                        fresh.push(c);
                    }
                }
                if (fresh.length) onPartial?.(fresh);
            }
            const worker = async () => {
                for (let job = queue.shift(); job; job = queue.shift()) {
                    try { take(await get(job[0], job[1])); }
                    catch { failed++; }
                    await wait(300);
                }
            };
            await Promise.all([worker(), worker(), worker(), worker()]);
            if (failed) console.warn(`[South America] PNCP: ${failed} pages did not answer (skipped)`);
            return [...items.values()];
        },
    },

    colombia: {
        country: 'Colombia',
        name: 'SECOP II (Colombia)',
        website: 'https://community.secop.gov.co/Public/Tendering/ContractNoticeManagement/Index',
        currency: 'COP',
        // SECOP II processes as open data (datos.gov.co, dataset p6dx-8zbt, Socrata API, no key):
        // competitive calls only (public tender, abbreviated selection, merit contest, minimum
        // amount) that are published with an offer deadline still ahead. Direct contracting /
        // "régimen especial" rows are left out: those are often contracts with a named person.
        // Supplier / person fields are never asked for ($select).
        async load(health) {
            const MODES = ['Licitación pública', 'Licitación pública Obra Publica', 'Licitación Pública Acuerdo Marco de Precios', 'Concurso de méritos abierto',
                'Selección Abreviada de Menor Cuantía', 'Seleccion Abreviada Menor Cuantia Sin Manifestacion Interes', 'Selección abreviada subasta inversa', 'Mínima cuantía'];
            const now = new Date();
            const items = new Map();
            const select = ['id_del_proceso', 'referencia_del_proceso', 'entidad', 'departamento_entidad', 'ciudad_entidad', 'nombre_del_procedimiento',
                'descripci_n_del_procedimiento', 'fecha_de_publicacion_del', 'fecha_de_recepcion_de', 'precio_base', 'modalidad_de_contratacion', 'urlproceso', 'codigo_principal_de_categoria'].join(',');
            const where = `estado_del_procedimiento in ('Publicado','Abierto') AND fecha_de_recepcion_de > '${now.toISOString().slice(0, 19)}' AND modalidad_de_contratacion in (${MODES.map((m) => `'${m}'`).join(',')})`;
            for (let offset = 0; offset < 50000; offset += 1000) {
                const res = await http(health, { url: 'https://www.datos.gov.co/resource/p6dx-8zbt.json', params: { $select: select, $where: where, $order: 'id_del_proceso', $limit: 1000, $offset: offset } });
                const rows = Array.isArray(res.data) ? res.data : [];
                for (const x of rows) {
                    // (SECOP adds the phase to names / references: "… (Fase de Selección (Presentación de ofertas))")
                    const phase = /\s*\((?:Fase|Presentaci|Manifestaci)[\s\S]*$/i;
                    const name = clean(x.nombre_del_procedimiento).replace(phase, '');
                    x.referencia_del_proceso = clean(x.referencia_del_proceso).replace(phase, '');
                    items.set(x.id_del_proceso, {
                        id: `co-${x.id_del_proceso}`,
                        portal: 'colombia',
                        title: name || clean(x.descripci_n_del_procedimiento).slice(0, 300),
                        text: clean(x.descripci_n_del_procedimiento).slice(0, 600),
                        reference: `SECOP ${x.referencia_del_proceso || x.id_del_proceso}`,
                        buyer: clean(x.entidad) || null,
                        city: [clean(x.ciudad_entidad), clean(x.departamento_entidad)].filter((v) => v && !/no definido/i.test(v)).join(', ') || null,
                        deadline: iso(`${x.fecha_de_recepcion_de}-05:00`),
                        date: iso(x.fecha_de_publicacion_del ? `${x.fecha_de_publicacion_del}-05:00` : null),
                        type: clean(x.modalidad_de_contratacion) || null,
                        value: Number(x.precio_base) > 0 ? Number(x.precio_base) : null,
                        cpv: [],
                        link: x.urlproceso?.url && !/Login/.test(x.urlproceso.url) ? x.urlproceso.url : 'https://community.secop.gov.co/Public/Tendering/ContractNoticeManagement/Index',
                    });
                }
                if (rows.length < 1000) break;
                await wait(1000);
            }
            return [...items.values()];
        },
    },

    uruguay: {
        country: 'Uruguay',
        name: 'Compras Estatales (Uruguay)',
        website: 'https://www.comprasestatales.gub.uy/consultas/',
        currency: 'UYU',
        // The Agencia Reguladora de Compras Estatales publications RSS (~800 newest calls, one
        // request). Each item says "Recepción de ofertas hasta: dd/mm/yyyy hh:mmhs" — only calls
        // with that date still ahead are kept.
        async load(health) {
            const res = await http(health, { url: 'https://www.comprasestatales.gub.uy/consultas/rss', responseType: 'text', headers: { Accept: 'application/rss+xml, application/xml, */*' } });
            const now = Date.now();
            const items = [];
            for (const block of String(res.data).split('<item>').slice(1)) {
                const g = (re) => (block.match(re) || [])[1] || '';
                const head = clean(g(/<title>([\s\S]*?)<\/title>/));
                const desc = g(/<description><!\[CDATA\[([\s\S]*?)\]\]><\/description>/);
                const link = clean(g(/<link>([\s\S]*?)<\/link>/));
                const dl = desc.match(/Recepción de ofertas hasta:\s*(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})/);
                const deadline = dl ? iso(`${dl[3]}-${dl[2]}-${dl[1]}T${dl[4]}:${dl[5]}:00-03:00`) : null;
                if (!deadline || new Date(deadline).getTime() < now) continue;
                const [kind, ...buyer] = head.split(' - ');
                const text = clean(desc.split(/<br\s*\/?>\s*Recepción/i)[0]);
                items.push({
                    id: `uy-${(link.match(/id\/(\d+)/) || [])[1] || items.length}`,
                    portal: 'uruguay',
                    title: text.slice(0, 300) || head,
                    text: text.length > 300 ? text.slice(300, 800) : '',
                    reference: clean(kind) || 'ARCE',
                    buyer: clean(buyer.join(' - ')) || null,
                    city: null,
                    deadline,
                    date: iso(g(/<pubDate>([^<]+)</)),
                    type: clean(kind).replace(/\s+\d+\/\d{4}$/, '') || null,
                    value: null,
                    cpv: [],
                    link: link || 'https://www.comprasestatales.gub.uy/consultas/',
                });
            }
            return items;
        },
    },

    paraguay: {
        country: 'Paraguay',
        name: 'DNCP (Paraguay)',
        website: 'https://www.contrataciones.gov.py/',
        currency: 'PYG',
        // The DNCP open-data OCDS API: processes "En Convocatoria (Abierta)" (~950; many of them
        // with a tender period that already ended, which are left out). Contact points in the
        // OCDS records are never read.
        async load(health) {
            const now = Date.now();
            const items = [];
            for (let page = 1; page <= 60; page++) {
                const res = await http(health, { url: 'https://www.contrataciones.gov.py/datos/api/v3/doc/search/processes', params: { 'tender.statusDetails': 'En Convocatoria (Abierta)', items_per_page: 50, page } });
                const recs = res.data?.records || [];
                for (const r of recs) {
                    const c = r.compiledRelease || {};
                    const t = c.tender || {};
                    const deadline = iso(t.tenderPeriod?.endDate);
                    if (!deadline || new Date(deadline).getTime() < now) continue;
                    const num = String(r.ocid || '').split('-').pop();
                    const amount = Number(t.value?.amount);
                    items.push({
                        id: `py-${num}`,
                        portal: 'paraguay',
                        title: clean(t.title),
                        text: clean(t.description).slice(0, 600),
                        reference: `DNCP ${num}`,
                        buyer: clean(c.buyer?.name || t.procuringEntity?.name) || null,
                        city: null,
                        deadline,
                        date: iso(t.datePublished || t.tenderPeriod?.startDate),
                        type: clean(t.procurementMethodDetails) || null,
                        value: amount > 0 ? amount : null,
                        cpv: [],
                        link: `https://www.contrataciones.gov.py/licitaciones/convocatoria/${num}.html`,
                    });
                }
                const p = res.data?.pagination || {};
                if (!recs.length || page >= Number(p.total_pages || 0)) break;
                await wait(800);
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

// Removed before matching: town names with "Puerto" / "Porto" (Puerto Asís, Puerto Boyacá,
// Porto Alegre … — "puerto de …" / "puerto marítimo" stay), the "Litoral" regions of Uruguay /
// Argentina, and renewals of licences / subscriptions / insurance (not building renovation)
const IGNORE = new RegExp([
    'puerto\\s+(?!(?:de|del|la|el|los|las|y|e|marítimo|maritimo|fluvial|pesquero|deportivo|seco|comercial|industrial|público|publico|multipropósito|multiproposito)(?![\\p{L}]))\\p{L}+',
    'porto\\s+(?:alegre|velho|seguro|nacional|feliz|real|ferreira|murtinho|belo|franco|união|uniao|grande|walter|calvo|rico|esperança|esperanca)',
    '(?:cenur |ruta |región |region |zona )?litoral (?:norte|sur|oeste|este)',
    'renova(?:ción|cion|ção|cao) d[eo]l? ?(?:la |o |a )?(?:licen|suscrip|assinatura|soporte|suporte|póliza|poliza|apólice|apolice|seguro|certificad|contrato|registro)\\p{L}*',
].join('|'), 'giu');

/** English keywords, matched company keywords, categories, priority. false when no keyword matches. */
function classify(c, k) {
    const words = `${c.title} ${c.text || ''}`.replace(IGNORE, ' ');
    const english = [europeKeywords(words), cpvWords(c.cpv)].filter(Boolean).join(' ');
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
            require('../services/sourceHealth.service').recordLive('southamerica', key, p.name, { found: list.length });
            console.log(`[South America] ${p.name}: ${list.length} open tenders read, ${kept.size} match the company keywords`);
            saveCacheSoon();
        }
        catch (err) {
            st.health.last_error = err.message;
            require('../services/sourceHealth.service').recordLive('southamerica', key, PORTALS[key].name, { error: err.message });
            st.health.last_error_at = new Date().toISOString();
            console.error(`[South America] ${p.name} failed: ${err.message}`);
        }
    })().finally(() => { st.loading = null; });
    return st.loading;
}

let syncing = null;
function sync() {
    if (!syncing) syncing = Promise.all(Object.keys(PORTALS).map((k) => syncPortal(k))).finally(() => { syncing = null; });
    return syncing;
}

const CACHE_FILE = path.join(process.env.LIVE_CACHE_DIR || path.join(require('os').tmpdir(), 'tenderiq-live-cache'), 'southamerica.json.gz');
const SAVED = ['id', 'portal', 'title', 'text', 'reference', 'buyer', 'city', 'deadline', 'date', 'type', 'value', 'cpv', 'link'];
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
        catch (err) { console.warn('[South America] cache not saved:', err.message); }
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
    // big national lists (Brazil ~23,000 calls): never more often than every 2 hours
    SYNC_MS = Math.min(12 * 60, Math.max(120, Number(minutes) || 180)) * 60 * 1000;
    if (timer) { stopSync(); warmUp(); }
}

const anyLoaded = () => Object.values(state).some((s) => s.last_sync_at || s.items.size);
const stillLoading = () => Object.entries(state).filter(([, s]) => !s.last_sync_at && s.loading).map(([k]) => PORTALS[k].country);
async function ready(waitMs = 20000) {
    if (anyLoaded()) return;
    await Promise.race([sync(), wait(waitMs)]);
    if (!anyLoaded()) throw new AppError('South America tenders are loading (the first load after the server starts takes a few minutes). Please try again shortly.', 503);
}
const allItems = () => Object.values(state).flatMap((s) => [...s.items.values()]);

/* ------------------------------------------------------------------ */
/*  Region, country and city words                                    */
/* ------------------------------------------------------------------ */

// every South American country (the Region dropdown lists the ones with a portal; the others
// still find their World Bank notices)
const SA_COUNTRIES = ['Brazil', 'Colombia', 'Uruguay', 'Paraguay', 'Chile', 'Peru', 'Argentina', 'Ecuador', 'Bolivia', 'Venezuela', 'Guyana', 'Suriname'];
const COUNTRY_WORDS = {
    Brazil: ['brazil', 'brasil'], Colombia: ['colombia'], Uruguay: ['uruguay'], Paraguay: ['paraguay'],
};
const CITY_WORDS = {
    Brazil: ['sao paulo', 'são paulo', 'rio de janeiro', 'brasilia', 'brasília', 'santos', 'salvador', 'recife', 'fortaleza', 'belem', 'belém', 'manaus', 'porto alegre', 'curitiba', 'belo horizonte', 'itajai', 'itajaí', 'paranagua', 'paranaguá', 'suape', 'vitoria', 'vitória', 'rio grande', 'florianopolis', 'florianópolis', 'natal', 'sao luis', 'são luís'],
    Colombia: ['bogota', 'bogotá', 'medellin', 'medellín', 'cali', 'barranquilla', 'cartagena', 'buenaventura', 'santa marta', 'bucaramanga'],
    Uruguay: ['montevideo', 'punta del este', 'colonia', 'nueva palmira', 'paysandu', 'paysandú'],
    Paraguay: ['asuncion', 'asunción', 'ciudad del este', 'encarnacion', 'encarnación', 'villeta', 'concepcion'],
};
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const wordRx = (words) => new RegExp(`(^|[^a-z])(${[...new Set(words.map(norm))].map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?=[^a-z]|$)`);
const COUNTRY_RX = Object.entries(COUNTRY_WORDS).map(([country, words]) => [country, wordRx(words)]);
const CITY_RX = Object.entries(CITY_WORDS).flatMap(([country, cities]) => [...new Set(cities.map(norm))].map((name) => ({ country, name, rx: wordRx([name]) })));

/** { country, rest, city } when the text names a South American portal country or city, else null. */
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
const isSouthAmericaRegion = (region) => region === REGION || String(region || '').startsWith(COUNTRY_PREFIX)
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
    // + World Bank notices of these countries, so a country is one entry with all its tenders
    const wbNames = list.country ? [list.country] : Object.values(PORTALS).map((p) => p.country);
    const all = require('./dedupe').dedupe(list.map(toTender).concat(require('./worldbank').tendersFor(wbNames, { city, category, search: list.rest })));
    const synced = Object.values(state).map((s) => s.last_sync_at).filter(Boolean).sort();
    return {
        items: all.slice((pageNo - 1) * size, pageNo * size),
        total: all.length,
        page: pageNo,
        page_size: size,
        total_pages: Math.max(1, Math.ceil(all.length / size)),
        live_source: 'South America',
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
        const wb = require('./worldbank').tendersFor([p.country]).length;
        return {
            value: `${COUNTRY_PREFIX}${p.country}`,
            label: `${p.country} (${p.name.replace(/ \(.*\)$/, '')})`,
            open: st.items.size + wb,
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
            language_note: `Listed in ${p.country === 'Brazil' ? 'Portuguese' : 'Spanish'} — the English keywords come from TenderIQ's glossary.`,
        },
    };
}

async function getDocuments(id) {
    const t = await getTender(id);
    return {
        items: [{ id: 'notice', file_name: `Tender on ${t.source_name}`, file_type: 'web', file_url: t.source_url, kind: 'bid' }],
        required_documents: [],
        details: {},
        source: { name: t.source_name, type: 'southamerica', url: t.source_url, can_fetch: false, live: true },
        fetched_at: null,
        fetch_error: null,
        notice_text: t.description,
        notice_text_original: null,
        note: { text: `Shown live from ${t.source_name}, nothing is stored. Tender documents are on the portal.`, link: t.source_url, link_label: `Open on ${t.source_name}` },
    };
}

async function countSouthAmerica() {
    if (!anyLoaded()) return null;
    const wb = require('./worldbank').tendersFor(Object.values(PORTALS).map((p) => p.country)).length;
    return allItems().length + wb;
}

async function sourceInfo({ fresh = false, offline = false } = {}) {
    if (fresh && !offline) await sync().catch(() => {});
    const ok = anyLoaded();
    const failing = Object.entries(state).filter(([, s]) => s.health.last_error).map(([k, s]) => `${PORTALS[k].name}: ${s.health.last_error}`);
    const calls = Object.values(state).reduce((a, s) => a + s.health.calls, 0);
    const okCalls = Object.values(state).reduce((a, s) => a + s.health.ok_calls, 0);
    const lastOk = Object.values(state).map((s) => s.health.last_ok_at).filter(Boolean).sort().pop() || null;
    return {
        id: 'southamerica',
        short_name: 'South America',
        adapter: 'southamerica',
        name: 'South America portals (PNCP Brazil, SECOP II Colombia, Compras Estatales Uruguay, DNCP Paraguay)',
        type: 'live',
        base_url: 'pncp.gov.br · datos.gov.co (SECOP II) · comprasestatales.gub.uy · contrataciones.gov.py',
        website: PORTALS.brazil.website,
        open_path: `/tenders?country=${encodeURIComponent(REGION)}`,
        region_label: REGION,
        coverage: Object.entries(PORTALS).map(([k, p]) => `${p.country}: ${state[k].last_sync_at ? `${state[k].items.size} of ${state[k].read} open match the keywords` : state[k].loading ? 'loading' : state[k].health.last_error ? 'not working' : 'loading'}`).join(' · '),
        storage: `Not stored — kept in server memory, reloaded every ${SYNC_MS / 60000} minutes`,
        api_key: 'Not needed',
        status: ok ? (failing.length ? 'degraded' : 'online') : Object.values(state).some((s) => s.loading) ? 'loading' : 'unreachable',
        open_tenders: await countSouthAmerica(),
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
    REGION, COUNTRY_PREFIX, SA_COUNTRIES, isSouthAmericaRegion, countryInText, isLiveId: (id) => String(id || '').startsWith(ID_PREFIX),
    warmUp, stopSync, setSyncMinutes, sync, syncPortal, searchTenders, getTender, getDocuments, countSouthAmerica, countries, sourceInfo, status,
    PORTALS, state,
    // the Refresh button: which tenders are listed now (to count new ones after a sync)
    liveIds: () => Object.values(state).flatMap((st) => [...st.items.keys()]),
};
