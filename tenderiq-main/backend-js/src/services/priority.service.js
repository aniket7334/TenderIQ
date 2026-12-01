"use strict";
/**
 * First-priority tenders: dredging, marine construction, pipelines, shipping
 * and vessels. They get tenders.is_priority = 2 (3 for the company keyword list,
 * 1 for procurement in the middle; see priorityLevel)
 * which comes first of all) and are listed first on the
 * Tenders page and the Dashboard.
 *
 * Priority is decided from the tender's work description (title + name of
 * work) with marine-specific phrases, not from the broad category tags: tags
 * such as "Port" or "Navigation" also catch "DVR 4 port" or "multi channel
 * pipette", which must not jump to the top.
 *
 * The flag is (re)computed:
 *  - on server start, for every tender (this also creates the column on
 *    databases that don't have it yet — Render doesn't run migrate.js);
 *  - after each scrape, for the tenders it touched;
 *  - hourly, for every tender;
 *  - when someone adds or removes a tag by hand.
 */
const { pool } = require('../db');
const { detectCategories } = require('./category.service');
const { v4: uuidv4 } = require('uuid');

/* ------------------------------------------------------------------ */
/*  What counts as priority                                            */
/* ------------------------------------------------------------------ */

// Each entry is a regex body; matched case-insensitively on word boundaries.
const PRIORITY_PATTERNS = [
    // Dredging
    'dredg\\w*', 'desilting', 'de-silting', 'silt removal', 'capital dredging', 'maintenance dredging',
    // Marine construction
    'jett(y|ies)', 'wharf', 'wharves', 'breakwaters?', 'harbou?rs?', 'berthing',
    '(cargo|container|multi-?purpose|oil|coal|liquid|bulk|passenger|fishing|chemical|lpg|lng|pol|deep[- ]?draft|construction of( the)?|repairs? (to|of)( the)?) berths?',
    'berths? (no\.?|construction|repairs?|works?|structure|extension)',
    'dry ?docks?', 'dockyards?', 'floating docks?', 'slipways?', 'quay( walls?)?', 'groynes?',
    'sea ?walls?', 'shore protection', 'coastal( protection| works| erosion)?', 'coast protection',
    'marine (works?|construction|structures?|engineering|survey)', 'maritime', 'offshore', 'subsea',
    'mooring', 'buoys?', 'navigation(al)? (channel|aids?|buoys?)', 'approach channel',
    'waterways?', 'inland water', 'fairway',
    'port (trust|authority|area|premises|road|connectivity|development|infrastructure)',
    'sea ?ports?', 'minor ports?', 'major ports?', 'fishing (harbou?r|port|jetty)',
    // Pipelines
    'pipe ?lines?', 'pipe[- ]?laying', 'laying of (\\w+ )?pipes?', 'subsea pipe',
    // Shipping & vessels
    'ship ?building', 'ship ?repairs?', 'ship ?yard', 'ships?', 'vessels?', 'tugs?', 'tug ?boats?',
    'barges?', 'dredgers?', 'boats?', 'pontoons?', 'lighthouses?', 'light houses?', 'cargo handling',
    'diving( works?| services?| operations?)?', 'divers?', 'salvage', 'marinas?', 'waterfront',
    // Company focus list (Nov 2026): reclamation, terminals, piling, desilting, intake / outfall,
    // tunnelling, trenching, HDD, subsea cables, marine surveys, MLD plants
    '(land )?reclamation', 'reservoir (dredging|desilting)', 'sediment removal', 'desiltation',
    '(container|cargo|cruise|passenger|ro-?ro|liquid|bulk|lng|oil|marine) terminals?',
    'piling', 'pile foundations?', 'marine foundations?', 'sheet piles?', 'bored piles?', '(mooring |berthing )?dolphins?',
    '(water|raw water|sea ?water|river|cooling[- ]water) intakes?', 'intake (wells?|structures?|pipe ?lines?|pump ?house|channel|jett(y|ies)|works?)', 'outfalls?', 'cooling[- ]water',
    'tunnel(l)?ing', 'tbm', 'tunnel boring( machines?)?', 'micro ?tunnel(l)?ing', 'tunnel (construction|lining|excavation|works?)',
    '(road|rail|railway|metro|subsea|undersea|marine|utility|cable|water) tunnels?',
    'trenching', 'trench(es)?', 'hdd (crossings?|method|works?|drilling|technique|technology)', '(by|through) hdd', 'horizontal directional drilling', 'directional drilling', 'trenchless',
    '(subsea|submarine|undersea|marine|offshore) cables?', 'duct banks?', 'cable landing',
    'hydrographic( surveys?)?', 'bathymetr(y|ic)( surveys?)?', '(marine|offshore) geotechnical', 'geotechnical investigations?', 'seabed surveys?',
    'mld', '[0-9]+ ?mld', 'million lit(re|er)s? per day',
];
// Phrases that look marine but aren't
// (also the buyer's own name: "... at Mumbai Port Authority" says who buys, not what the work is)
const NOT_PRIORITY = ['reclamation estates?', '(sewree|sewri|mazgaon|colaba|wadala|haji bunder|frere) reclamation', 'mumbai port( authority| trust)?', 'mbp[at]', 'port authority hospital', 'pressure vessels?', '(cryogenic|vacuum|mixing|culture|lpg|gas|chemical|process) vessels?', 'vessel sealing', 'blood vessels?', 'without vessels?', 'storage vessels?', 'reaction vessels?', 'marine plywood', 'ship(ping|ment) charges?', 'shipping address'];

const toRegex = (list) => new RegExp(`(^|[^a-z0-9])(${list.join('|')})(?=[^a-z0-9]|$)`, 'i');
const POSITIVE = toRegex(PRIORITY_PATTERNS);
const NEGATIVE = new RegExp(`(${NOT_PRIORITY.join('|')})`, 'gi');

/** Is this work description a dredging / marine / pipeline / shipping tender? */
function isPriorityText(text) {
    if (!text) return false;
    return POSITIVE.test(String(text).replace(NEGATIVE, ' '));
}

/*
 * TOP priority (level 3): the company's own keyword list (Nov 2026) — dredging,
 * reclamation, breakwaters, marine structures, shore protection, berths, jetties,
 * quays, wharves, port expansion, terminals, offshore marine works, piling /
 * dolphins, desilting, intake / outfall / marine pipelines, tunnelling, TBM,
 * trenching, HDD, subsea cables, marine surveys, MLD. These come above the other
 * priority tenders (level 2: tugs, boats, lighthouses, general pipelines …) and
 * procurement (level 1, middle).
 * Phrases are specific on purpose: bare "port" ("4 port DVR"), "berth" (railway
 * coach berths), "offshore" (ONGC spare parts) or "HDD" (hard disks) are not used.
 */
const FOCUS_PATTERNS = [
    // Dredging, reclamation, desilting
    'dredg\\w*', 'desilting', 'de-silting', 'desiltation', 'silt removal', 'sediment (removal|management)',
    '(land )?reclamation',
    // Marine structures & coastal protection
    'breakwaters?', 'marine (works?|construction|structures?|civil)', 'shore protection', 'coast(al)? protection',
    'sea ?walls?', 'revetments?', 'groynes?', 'anti[- ]sea erosion',
    '(cargo|container|multi-?purpose|oil|coal|liquid|bulk|passenger|fishing|chemical|lpg|lng|pol|deep[- ]?draft|construction of( the)?|repairs? (to|of)( the)?) berths?',
    'berths? (no\\.?|construction|repairs?|works?|structure|extension)', 'berthing',
    'jett(y|ies)', 'wharf', 'wharves', 'quays?( walls?)?',
    // Ports & terminals
    'port (expansion|development|infrastructure|connectivity)', 'sea ?ports?', 'minor ports?', 'major ports?',
    '(container|cargo|cruise|passenger|ro-?ro|liquid|bulk|lng|oil|marine|multi-?purpose) terminals?',
    'fishing (harbou?rs?|ports?|jett(y|ies))',
    // Offshore, piling, foundations
    'offshore (works?|construction|structures?|jett(y|ies)|pipe ?lines?|marine|civil)', 'nearshore',
    'piling', 'pile foundations?', 'marine foundations?', 'sheet piles?', 'bored piles?', '(mooring |berthing )?dolphins?',
    // Intake / outfall / marine pipelines
    '(water|raw water|sea ?water|river|cooling[- ]water) intakes?', 'intake (wells?|structures?|pipe ?lines?|pump ?house|channel|jett(y|ies)|works?)',
    'outfalls?', 'cooling[- ]water (intakes?|outfalls?|systems?|pump ?houses?|pipe ?lines?|channels?|culverts?)', '(marine|subsea|submarine|undersea|offshore) pipe ?lines?',
    // Tunnelling, trenching, HDD
    'tunnel(l)?ing', 'tbm', 'tunnel boring( machines?)?', 'micro ?tunnel(l)?ing', 'tunnel (construction|lining|excavation|works?)',
    '(road|rail|railway|metro|subsea|undersea|marine|utility|cable|water) tunnels?',
    'trenching', '(cable|pipe ?line|marine) trench(es)?',
    'hdd (crossings?|method|works?|drilling|technique|technology)', '(by|through) hdd', 'horizontal directional drilling', 'directional drilling', 'trenchless',
    // Subsea cables, surveys, MLD
    '(subsea|submarine|undersea|marine|offshore) cables?', 'duct banks?', 'cable landing',
    'hydrographic( surveys?)?', 'bathymetr(y|ic)( surveys?)?', '(marine|offshore) geotechnical', 'geotechnical investigations?', 'seabed surveys?',
    'mld', '[0-9]+ ?mld', 'million lit(re|er)s? per day',
    // marine docks / harbours are core marine work
    'dry ?docks?', 'dry ?docking', 'dockyards?', 'floating docks?', 'harbou?rs?',
];
// The broader words added to the company list (Nov 2026): shipping, dock, bridge, water supply,
// plumbing, vessel — still the top group (level 3), but below the core marine work (level 4),
// so dredging / jetties / berths / ports come first and water-supply or bridge supply bids
// don't push them down.
const BROAD_FOCUS_PATTERNS = [
    'shipping', 'docks?', 'bridges?',
    'water supply', 'plumbing', 'drainage', 'sewage', 'sewerage', 'sewers?( lines?)?', 'water (pipe ?lines?|treatment|distribution)',
    'vessels?',
];
const FOCUS = toRegex(FOCUS_PATTERNS);
const BROAD_FOCUS = toRegex(BROAD_FOCUS_PATTERNS);
// Other meanings of the added words, left out of the TOP level only
const NOT_FOCUS = ['reclamation estates?', '(sewree|sewri|mazgaon|colaba|wadala|haji bunder|frere) reclamation', '(usb[- ]?c?|laptop|docking) docks?', 'weigh(ing)? ?bridges?', 'diode bridges?', '(rectifier|thyristor|scr) bridges?', '(cryogenic|vacuum|mixing|culture|lpg|gas|chemical|process) vessels?', 'bridge rectifiers?', 'wheatstone bridges?', 'network bridges?', 'h[- ]bridges?', 'bridge (cameras?|amplifiers?|circuits?)',
    // desilting / cleaning of septic tanks, small drains, pits and toilets is sanitation, not dredging
    'mechani[sz]ed cleaning', '(pits?|toilets?|drains?|floors?),? (&|and )?(pits? (&|and )?toilets?,? )?de-?silting','(de-?silting|desiltation|cleaning) (and de-?silting )?of (small |storm )?(septic tanks?|drains?|sewers?|manholes?|toilets?|pits?|nallahs?|gutters?|soak pits?)', 'septic tanks?',
    '(de-?silting|desiltation) of [0-9.]+ ?(million )?(tons?|tonnes?|mt) (of )?slime',
    // measuring instruments called "bridges" (DCC / LCR / Kelvin resistance bridges)
    '(dcc |dc |ac |lcr |kelvin |schering |maxwell |wien |measuring |impedance |capacitance )?resistance bridges?', 'lcr bridges?', '(kelvin|schering|maxwell|wien|measuring|impedance|capacitance) bridges?'];
const NEGATIVE_FOCUS = new RegExp(`(${NOT_FOCUS.join('|')})`, 'gi');

// Procurement: the MIDDLE of the list (below marine, above everything else) — it
// matches about a quarter of all tenders, mostly GeM supply bids
const PROCUREMENT = toRegex(['procurement', 'supply', 'purchase', 'equipments?']);

// DREDGING — the company's first priority, above all other work: dredging and everything
// done with or for it (dredgers, desilting of reservoirs / rivers / channels, sediment removal,
// reclamation by dredged fill, dredged-material disposal)
const DREDGING_PATTERNS = [
    'dredg\\w*', 'desilting', 'de-silting', 'desiltation', 'silt removal', 'sediment (removal|management|dredging)',
    '(land )?reclamation', 'reservoir (dredging|desilting|de-silting)', 'capital dredging', 'maintenance dredging',
    'cutter suction', 'trailer suction', 'grab dredger', 'backhoe dredger', 'hopper barges?', 'spoil disposal',
];
const DREDGING = toRegex(DREDGING_PATTERNS);
/** Is this a dredging (or dredging-related) tender? Same exclusions as the top level. */
function isDredgingText(text) {
    if (!text) return false;
    return DREDGING.test(String(text).replace(NEGATIVE, ' ').replace(NEGATIVE_FOCUS, ' '));
}

/**
 * Priority level (stored in tenders.is_priority, higher = listed first):
 *   5 = DREDGING and dredging-related work (first of all)
 *   4 = company keyword list, core marine work (jetties, berths, ports, piling …)
 *   3 = company keyword list, broader words (shipping, dock, bridge, water supply, plumbing, vessel)
 *   2 = other marine / shipping / pipeline    1 = procurement (middle)    0 = everything else
 */
function priorityLevel(text) {
    if (!text) return 0;
    const clean = String(text).replace(NEGATIVE, ' ');
    const focus = clean.replace(NEGATIVE_FOCUS, ' ');
    if (DREDGING.test(focus)) return 5;
    if (FOCUS.test(focus)) return 4;
    if (BROAD_FOCUS.test(focus)) return 3;
    if (POSITIVE.test(clean)) return 2;
    return PROCUREMENT.test(clean) ? 1 : 0;
}

/* ------------------------------------------------------------------ */
/*  Storage                                                            */
/* ------------------------------------------------------------------ */

let ready = false;
/** True once the is_priority column exists (queries only use it then). */
const isPriorityReady = () => ready;

async function ignoreExists(sql) {
    try {
        await pool.query(sql);
    }
    catch (err) {
        if (!['ER_DUP_FIELDNAME', 'ER_DUP_KEYNAME'].includes(err.code) && !/Duplicate/i.test(err.message)) throw err;
    }
}

async function ensureSchema() {
    await ignoreExists('ALTER TABLE tenders ADD COLUMN is_priority TINYINT(1) NOT NULL DEFAULT 0');
    await ignoreExists('CREATE INDEX idx_tenders_priority_created ON tenders (is_priority, created_at)');
    await ignoreExists('CREATE INDEX idx_tenders_priority_deadline ON tenders (is_priority, submission_end_date)');
    ready = true;
}

/**
 * Sectors added or widened after tenders were imported: older tenders get these
 * tags too, so the Sector filter counts and lists them. Only adds missing tags
 * (never removes one); cheap when nothing is missing.
 */
const BACKFILL_SECTORS = [
    'Pipeline', 'Port', 'Coastal', 'Quay', 'Reclamation', 'Marine Structures', 'Terminal', 'Offshore',
    'Piling & Foundations', 'Desilting', 'Intake & Outfall', 'Tunnelling', 'Trenching', 'HDD',
    'Subsea Cable', 'Marine Survey', 'MLD',
];
async function backfillSectorTags() {
    const wanted = new Set(BACKFILL_SECTORS);
    const [rows] = await pool.query('SELECT t.id, t.title, t.name_of_work, t.scope_of_work FROM tenders t');
    const [tagRows] = await pool.query(
        `SELECT tender_id, tag_name FROM tender_tags WHERE tag_name IN (${BACKFILL_SECTORS.map(() => '?').join(',')})`,
        BACKFILL_SECTORS);
    const have = new Set(tagRows.map((r) => `${r.tender_id}|${r.tag_name}`));
    const toAdd = [];
    for (const r of rows) {
        const cats = detectCategories([r.title, r.name_of_work, r.scope_of_work].filter(Boolean).join(' '));
        for (const c of cats) {
            if (wanted.has(c.category) && !have.has(`${r.id}|${c.category}`)) toAdd.push([uuidv4(), r.id, c.category]);
        }
    }
    for (let i = 0; i < toAdd.length; i += 500) {
        const chunk = toAdd.slice(i, i + 500);
        await pool.query(
            `INSERT INTO tender_tags (id, tender_id, tag_name, created_at) VALUES ${chunk.map(() => '(?, ?, ?, NOW())').join(', ')}`,
            chunk.flat());
    }
    return toAdd.length;
}

/**
 * Recompute is_priority.
 *   refreshPriority()                 — every tender
 *   refreshPriority({ ids: [...] })   — just these tenders
 *   refreshPriority({ since: Date })  — tenders created or updated since then
 * Returns how many flags changed.
 */
async function refreshPriority({ ids, since } = {}) {
    if (!ready) return 0;
    let where = '';
    const params = [];
    if (ids && ids.length) {
        where = `WHERE id IN (${ids.map(() => '?').join(',')})`;
        params.push(...ids);
    }
    else if (since) {
        where = 'WHERE created_at >= ? OR updated_at >= ?';
        params.push(since, since);
    }
    const [rows] = await pool.query(`SELECT id, title, name_of_work, is_priority FROM tenders ${where}`, params);
    // is_priority holds the LEVEL: 4 company list (core marine), 3 company list (broader words),
    // 2 other marine, 1 procurement, 0 other
    const byLevel = { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [] };
    for (const r of rows) {
        const want = priorityLevel(`${r.title || ''} ${r.name_of_work || ''}`);
        if (want !== Number(r.is_priority || 0)) byLevel[want].push(r.id);
    }
    const apply = async (list, value) => {
        for (let i = 0; i < list.length; i += 500) {
            const chunk = list.slice(i, i + 500);
            await pool.query(`UPDATE tenders SET is_priority = ? WHERE id IN (${chunk.map(() => '?').join(',')})`, [value, ...chunk]);
        }
    };
    for (const level of [5, 4, 3, 2, 1, 0]) await apply(byLevel[level], level);
    return Object.values(byLevel).reduce((n, l) => n + l.length, 0);
}

/** Server start: column, Pipeline tags for older tenders, full refresh. */
async function initPriority() {
    try {
        await ensureSchema();
        const tagged = await backfillSectorTags();
        const changed = await refreshPriority();
        const [[{ c, top }]] = await pool.query('SELECT SUM(is_priority >= 2) AS c, SUM(is_priority >= 3) AS top FROM tenders');
        console.log(`[Priority] ready — ${c} priority tenders (${top} from the company keyword list) (${changed} flags updated, ${tagged} sector tags added to older tenders)`);
    }
    catch (err) {
        console.error('[Priority] setup failed:', err.message);
    }
}

module.exports = { initPriority, refreshPriority, isPriorityReady, isPriorityText, isDredgingText, priorityLevel };
