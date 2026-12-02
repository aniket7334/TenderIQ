"use strict";
/**
 * Live tender sources (read live, never stored in the database):
 *   ted.js — Europe (TED)
 *   fts.js — United Kingdom (Find a Tender)
 *   worldbank.js — Worldwide (World Bank procurement notices)
 *   middleeast.js — Middle East (Etimad, CAPT Kuwait, Monaqasat, Bahrain Tender Board)
 *   southamerica.js — South America (PNCP Brazil, SECOP II Colombia, Uruguay, Paraguay)
 *   northamerica.js — North America (SAM.gov USA, CanadaBuys Canada)
 *   southeastasia.js — Southeast Asia (GeBIZ Singapore, PhilGEPS Philippines)
 * The routes ask this registry which source serves a Region value or a
 * tender id, so adding a region means adding one module here.
 *
 * Each source can be switched off or given its own refresh interval in
 * Admin → Sources (saved by settings.js).
 */
const ted = require('./ted');
const fts = require('./fts');
const worldbank = require('./worldbank');
const middleeast = require('./middleeast');
const southamerica = require('./southamerica');
const northamerica = require('./northamerica');
const southeastasia = require('./southeastasia');
// Europe's national portals (France, Germany, Norway …): merged into the TED Europe views
const europe = require('./europe');
const settings = require('./settings');

const DEFAULT_MINUTES = Math.min(60, Math.max(2, Number(process.env.LIVE_SYNC_MINUTES) || 5));

const SOURCES = [
    { id: 'ted', module: ted, forRegion: ted.isEuropeRegion, forId: ted.isLiveId },
    { id: 'fts', module: fts, forRegion: fts.isUkRegion, forId: fts.isLiveId },
    { id: 'worldbank', module: worldbank, forRegion: worldbank.isWorldBankRegion, forId: worldbank.isLiveId },
    { id: 'mideast', module: middleeast, forRegion: middleeast.isMiddleEastRegion, forId: middleeast.isLiveId },
    { id: 'southamerica', module: southamerica, forRegion: southamerica.isSouthAmericaRegion, forId: southamerica.isLiveId },
    { id: 'northamerica', module: northamerica, forRegion: northamerica.isNorthAmericaRegion, forId: northamerica.isLiveId },
    { id: 'southeastasia', module: southeastasia, forRegion: southeastasia.isSoutheastAsiaRegion, forId: southeastasia.isLiveId },
    // never answers a Region itself (TED's Europe views include it); its own tender ids, Sources row, on/off
    { id: 'eunational', module: europe, forRegion: () => false, forId: europe.isLiveId },
];
const byId = (id) => SOURCES.find((s) => s.id === id) || null;

const isActive = (id) => settings.get(id).is_active;
const minutesFor = (id) => settings.get(id).sync_minutes || DEFAULT_MINUTES;

/** Source module for a Region filter value, or null (→ database). */
const sourceForRegion = (region) => SOURCES.find((s) => s.forRegion(region))?.module || null;
/** { id, module, active } for a Region value, or null. */
const entryForRegion = (region) => {
    const s = SOURCES.find((x) => x.forRegion(region));
    return s ? { id: s.id, module: s.module, active: isActive(s.id) } : null;
};
/** Source module for a tender id (ted-…, uk-…, wb-…), or null (→ database). */
const sourceForId = (id) => SOURCES.find((s) => s.forId(id))?.module || null;

/** Start the background sync of every active source (called once at server start). */
async function init() {
    try {
        await settings.init();
    }
    catch (err) {
        console.error('[Live sources] settings unavailable, using defaults:', err.message);
    }
    for (const s of SOURCES) {
        s.module.setSyncMinutes(minutesFor(s.id));
        if (!isActive(s.id)) { console.log(`[Live sources] ${s.id} is deactivated (Admin → Sources)`); continue; }
        // On the live server (Render, 512 MB) the regions start one after another instead of all at
        // once — after a restart they all loaded together, which could crash the server again. Their
        // hourly timers start then too, so they stay apart afterwards. Locally they start at once.
        const delay = process.env.RENDER ? (START_OFFSET_MIN[s.id] || 0) * 60 * 1000 : 0;
        if (delay) {
            console.log(`[Live sources] ${s.id} starts in ${START_OFFSET_MIN[s.id]} min`);
            setTimeout(() => { if (isActive(s.id)) s.module.warmUp(); }, delay);
        }
        else s.module.warmUp();
    }
}

// Minutes after a server start at which each live region starts loading on Render: small ones first,
// the heavy ones (Europe's national portals ~300 MB while loading, Brazil ~280 MB) last and apart.
const START_OFFSET_MIN = { fts: 0, worldbank: 1, ted: 2, mideast: 4, southeastasia: 7, northamerica: 10, eunational: 14, southamerica: 22 };

/** Edit from Admin → Sources: { is_active, sync_minutes }. */
async function updateSource(id, patch) {
    const s = byId(id);
    if (!s) return null;
    const before = isActive(id);
    const next = await settings.update(id, patch);
    s.module.setSyncMinutes(next.sync_minutes || DEFAULT_MINUTES);
    if (next.is_active && !before) s.module.warmUp();
    if (!next.is_active && before) s.module.stopSync();
    return sourceInfo(id);
}

/** "Sync now" from Admin → Sources. */
async function syncNow(id) {
    const s = byId(id);
    if (!s) return null;
    if (!isActive(id)) return sourceInfo(id);
    await s.module.sourceInfo({ fresh: true });
    return sourceInfo(id);
}

/** Live count for totals, or null when the source is off / not loaded. */
async function count(id) {
    if (!isActive(id)) return null;
    if (id === 'ted') return ted.countEurope();
    if (id === 'fts') return fts.countUk();
    if (id === 'worldbank') return worldbank.countWorldBank();
    if (id === 'mideast') return middleeast.countMiddleEast();
    if (id === 'southamerica') return southamerica.countSouthAmerica();
    if (id === 'northamerica') return northamerica.countNorthAmerica();
    if (id === 'southeastasia') return southeastasia.countSoutheastAsia();
    return null;
}

async function sourceInfo(id, { fresh = false } = {}) {
    const s = byId(id);
    const base = { is_active: isActive(id), sync_minutes: minutesFor(id), default_sync_minutes: DEFAULT_MINUTES };
    if (!base.is_active) {
        // Don't call a source that is switched off
        const info = await s.module.sourceInfo({ fresh: false, offline: true }).catch(() => ({ id }));
        return { ...info, ...base, status: 'inactive', open_tenders: null };
    }
    const info = await s.module.sourceInfo({ fresh }).catch((err) => ({ id, status: 'unreachable', last_error: err.message }));
    return { ...info, ...base };
}

/** Rows for the Sources table. */
async function sourceInfos({ fresh = false } = {}) {
    return Promise.all(SOURCES.map((s) => sourceInfo(s.id, { fresh })));
}

/* ------------------------------------------------------------------ */
/*  Sector counts for a live region (the Sector dropdown, like India)  */
/* ------------------------------------------------------------------ */
// Each sector is counted by asking the region's own list for one row (its total). In-memory
// sources answer at once; TED makes one small count request per sector, so the counts are
// worked out in the background (3 at a time) and kept 30 minutes per region.
const SECTOR_TTL_MS = 30 * 60 * 1000;
const sectorCache = new Map(); // region → { at, done, counts: {sector: n}, total, defaultSectors, running }

function sectorCountsJob(region, module) {
    const { CATEGORY_NAMES } = require('../services/category.service');
    const job = { at: Date.now(), done: false, counts: {}, total: null, defaultSectors: true, running: null };
    sectorCache.set(region, job);
    job.running = (async () => {
        try {
            const base = await module.searchTenders({ region, page: 1, pageSize: 1 });
            job.total = base.total;
            job.defaultSectors = base.default_sectors !== false;
        }
        catch { /* total stays unknown */ }
        const queue = [...CATEGORY_NAMES];
        const worker = async () => {
            for (let s = queue.shift(); s; s = queue.shift()) {
                try { job.counts[s] = (await module.searchTenders({ region, category: s, page: 1, pageSize: 1 })).total; }
                catch { job.counts[s] = null; }
            }
        };
        await Promise.all([worker(), worker(), worker()]);
        job.done = true;
        job.at = Date.now();
    })().finally(() => { job.running = null; });
    return job;
}

/**
 * { complete, total, default_label, counts } for a live Region value, or null (database region).
 * Waits up to waitMs for the counts; the page asks again while complete is false.
 */
async function sectorCounts(region, { waitMs = 8000 } = {}) {
    const entry = entryForRegion(region);
    if (!entry || !entry.active) return null;
    let job = sectorCache.get(region);
    if (!job || (job.done && Date.now() - job.at > SECTOR_TTL_MS)) job = sectorCountsJob(region, entry.module);
    if (job.running) await Promise.race([job.running, new Promise((r) => setTimeout(r, waitMs))]);
    return {
        complete: job.done,
        total: job.total,
        // TED / Find a Tender / World Bank open on the marine sectors; the Middle East on all tenders
        default_label: job.defaultSectors ? 'Marine, dredging & pipelines' : 'All Categories',
        counts: { ...job.counts },
    };
}

/* ------------------------------------------------------------------ */
/*  Tender counts per country for the Region dropdown                  */
/* ------------------------------------------------------------------ */
// Each country / nation is counted by asking its own view for its total (the same number the
// list shows when it is chosen). Europe needs one TED request per country, so this runs in the
// background (3 at a time) and is kept 30 minutes; the dropdown shows what is ready.
let regionJob = null;
function regionCounts() {
    const fresh = regionJob && (regionJob.running || Date.now() - regionJob.at < SECTOR_TTL_MS);
    if (!fresh) {
        const job = { at: Date.now(), done: false, counts: {}, running: null };
        regionJob = job;
        const tasks = [];
        if (isActive('ted')) for (const name of Object.keys(ted.EUROPE_COUNTRIES)) tasks.push([name, ted]);
        if (isActive('fts')) for (const name of ['England', 'Scotland', 'Wales', 'Northern Ireland']) tasks.push([name, fts]);
        if (isActive('southeastasia')) for (const name of Object.values(southeastasia.PORTALS).map((p) => p.country)) tasks.push([`${southeastasia.COUNTRY_PREFIX}${name}`, southeastasia]);
        if (isActive('northamerica')) for (const name of Object.values(northamerica.PORTALS).map((p) => p.country)) tasks.push([`${northamerica.COUNTRY_PREFIX}${name}`, northamerica]);
        if (isActive('southamerica')) for (const name of Object.values(southamerica.PORTALS).map((p) => p.country)) tasks.push([`${southamerica.COUNTRY_PREFIX}${name}`, southamerica]);
        if (isActive('mideast')) for (const name of middleeast.ME_COUNTRIES.filter((c) => c !== 'UAE')) tasks.push([`${middleeast.COUNTRY_PREFIX}${name}`, middleeast]);
        job.running = (async () => {
            const queue = [...tasks];
            let missed = 0;
            const worker = async () => {
                for (let t = queue.shift(); t; t = queue.shift()) {
                    // TED sometimes answers "too many requests" while other counts run: try twice more
                    for (let attempt = 1; attempt <= 3; attempt++) {
                        try { job.counts[t[0]] = (await t[1].searchTenders({ region: t[0], page: 1, pageSize: 1 })).total; break; }
                        catch { if (attempt === 3) missed++; else await new Promise((r) => setTimeout(r, 4000 * attempt)); }
                    }
                }
            };
            await Promise.all([worker(), worker()]);
            job.done = true;
            // some still unknown → count again in 2 minutes instead of 30
            job.at = missed ? Date.now() - SECTOR_TTL_MS + 2 * 60 * 1000 : Date.now();
        })().catch(() => {}).finally(() => { job.running = null; });
    }
    return { complete: regionJob.done, counts: { ...regionJob.counts } };
}

/** Which live regions are switched on (for the Region dropdown). */
const activeMap = () => Object.fromEntries(SOURCES.map((s) => [s.id, isActive(s.id)]));

module.exports = {
    ted, fts, worldbank, middleeast, southamerica, northamerica, southeastasia, europe,
    sourceForRegion, entryForRegion, sourceForId,
    init, updateSource, syncNow, count, sourceInfo, sourceInfos, activeMap, isActive, sectorCounts, regionCounts,
};
