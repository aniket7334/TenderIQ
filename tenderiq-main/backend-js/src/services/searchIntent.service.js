"use strict";
/**
 * What a search box text asks for, beyond words to look for:
 *   a region / country / nation / city  → that Region (live or stored), e.g. "portugal",
 *                                         "deutschland", "hamburg port", "jorden", "kenya"
 *   a source                            → that source, e.g. "GeM", "CPPP", "JNPA", "TED",
 *                                         "BOAMP", "Doffin", "World Bank", "Etimad"
 *   a status                            → open / closed / shortlisted
 * The rest of the text stays the search ("portugal dredging" = Portugal + "dredging").
 *
 * parse(text, { dbSources }) → { region, city, sourceId, status, shortlisted, rest, understood: [] }
 */

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Europe (TED countries): English name → other names people type (local names, short forms)
const EUROPE_WORDS = {
    Austria: ['austria', 'osterreich', 'oesterreich'], Belgium: ['belgium', 'belgie', 'belgique'], Bulgaria: ['bulgaria'],
    Croatia: ['croatia', 'hrvatska'], Cyprus: ['cyprus'], Czechia: ['czechia', 'czech republic', 'cesko'], Denmark: ['denmark', 'danmark'],
    Estonia: ['estonia', 'eesti'], Finland: ['finland', 'suomi'], France: ['france'], Germany: ['germany', 'deutschland'],
    Greece: ['greece', 'hellas', 'ellada', 'ελλαδα'], Hungary: ['hungary', 'magyarorszag'], Ireland: ['ireland', 'eire', 'republic of ireland'],
    Italy: ['italy', 'italia'], Latvia: ['latvia', 'latvija'], Lithuania: ['lithuania', 'lietuva'], Luxembourg: ['luxembourg'],
    Malta: ['malta'], Netherlands: ['netherlands', 'nederland', 'holland', 'the netherlands'], Poland: ['poland', 'polska'],
    Portugal: ['portugal'], Romania: ['romania'], Slovakia: ['slovakia', 'slovensko'], Slovenia: ['slovenia', 'slovenija'],
    Spain: ['spain', 'espana'], Sweden: ['sweden', 'sverige'], Norway: ['norway', 'norge'], Iceland: ['iceland', 'island'],
    Switzerland: ['switzerland', 'schweiz', 'suisse', 'svizzera'], Liechtenstein: ['liechtenstein'],
};
// Big port / capital cities → country (the city also becomes the City filter)
const EUROPE_CITIES = {
    Germany: ['hamburg', 'bremen', 'bremerhaven', 'kiel', 'rostock', 'wilhelmshaven', 'berlin', 'munich', 'munchen', 'cologne', 'koln', 'frankfurt', 'duisburg'],
    Netherlands: ['rotterdam', 'amsterdam', 'den helder', 'vlissingen', 'the hague', 'den haag', 'utrecht'],
    Belgium: ['antwerp', 'antwerpen', 'zeebrugge', 'ostend', 'oostende', 'ghent', 'gent', 'brussels', 'bruxelles'],
    France: ['marseille', 'le havre', 'dunkirk', 'dunkerque', 'nantes', 'bordeaux', 'calais', 'paris', 'lyon', 'brest'],
    Spain: ['algeciras', 'valencia', 'barcelona', 'bilbao', 'cadiz', 'vigo', 'gijon', 'las palmas', 'madrid', 'sevilla', 'seville', 'malaga'],
    Italy: ['genoa', 'genova', 'trieste', 'venice', 'venezia', 'naples', 'napoli', 'livorno', 'la spezia', 'taranto', 'ravenna', 'rome', 'roma', 'milan', 'milano'],
    Portugal: ['lisbon', 'lisboa', 'sines', 'leixoes', 'setubal', 'aveiro', 'funchal'],
    Greece: ['piraeus', 'thessaloniki', 'athens', 'patras'],
    Poland: ['gdansk', 'gdynia', 'szczecin', 'swinoujscie', 'warsaw', 'warszawa', 'krakow'],
    Sweden: ['gothenburg', 'goteborg', 'stockholm', 'malmo', 'lulea', 'helsingborg'],
    Denmark: ['copenhagen', 'kobenhavn', 'aarhus', 'esbjerg', 'aalborg'],
    Norway: ['oslo', 'bergen', 'stavanger', 'trondheim', 'tromso', 'bodo'],
    Finland: ['helsinki', 'turku', 'kotka', 'oulu', 'tampere', 'vaasa'],
    Ireland: ['dublin', 'cork', 'galway', 'limerick', 'waterford'],
    Austria: ['vienna', 'wien', 'linz', 'graz', 'salzburg', 'innsbruck'],
    Switzerland: ['zurich', 'geneva', 'geneve', 'basel', 'bern', 'lausanne'],
    Croatia: ['rijeka', 'split', 'zagreb'], Romania: ['constanta', 'bucharest', 'bucuresti'], Bulgaria: ['varna', 'burgas', 'sofia'],
    Estonia: ['tallinn', 'tartu', 'parnu', 'muuga', 'paldiski'], Latvia: ['riga', 'ventspils', 'liepaja', 'daugavpils', 'jurmala'], Lithuania: ['klaipeda', 'vilnius', 'kaunas', 'siauliai', 'panevezys'], Slovenia: ['koper', 'ljubljana'], Malta: ['valletta', 'marsaxlokk'],
};
const UK_WORDS = { 'United Kingdom': ['united kingdom', 'uk', 'great britain', 'britain'], England: ['england'], Scotland: ['scotland'], Wales: ['wales'], 'Northern Ireland': ['northern ireland'] };
const REGION_WORDS = { Europe: ['europe', 'european union'], 'World Bank': ['world bank'], 'Middle East': ['middle east', 'gulf'], 'North America': ['north america'], 'Southeast Asia': ['southeast asia', 'south east asia', 'asean'], 'South America': ['south america', 'latin america', 'latam', 'sudamerica', 'america del sur', 'america do sul'], India: ['india', 'bharat'] };

// Live sources → the Region that shows them
const LIVE_SOURCES = {
    Europe: ['ted', 'tenders electronic daily'], France: ['boamp'], Germany: ['oeffentlichevergabe', 'offentliche vergabe'],
    Norway: ['doffin'], Finland: ['hilma'], Netherlands: ['tenderned'], Poland: ['ezamowienia', 'e-zamowienia', 'bzp'],
    Spain: ['placsp'], Italy: ['anac', 'pubblicita legale'], Switzerland: ['simap'], Denmark: ['udbud.dk', 'udbud'],
    Sweden: ['kommersannons'], Austria: ['ankoe', 'anko'], Portugal: ['base.gov', 'impic'], Greece: ['kimdis', 'khmdhs', 'diavgeia'], Czechia: ['vvz', 'vestnik verejnych zakazek'],
    Latvia: ['iub', 'eis.gov.lv'], Estonia: ['riigihanked', 'riigihangete register'], Lithuania: ['cvp is', 'cvpis', 'viesiejipirkimai'], Malta: ['etenders.gov.mt', 'etenders malta'], 'United Kingdom': ['find a tender', 'fts', 'contracts finder', 'contractsfinder'], Scotland: ['public contracts scotland', 'pcs'], 'Northern Ireland': ['etendersni', 'etenders ni'],
    'Southeast Asia: Singapore': ['gebiz'], 'Southeast Asia: Philippines': ['philgeps'],
    'North America: United States': ['sam.gov', 'sam gov'], 'North America: Canada': ['canadabuys', 'canada buys', 'buyandsell'],
    'South America: Brazil': ['pncp', 'compras.gov.br', 'comprasnet'], 'South America: Colombia': ['secop', 'colombia compra'], 'South America: Uruguay': ['compras estatales', 'arce'], 'South America: Paraguay': ['dncp'],
    'World Bank': ['worldbank'], 'Middle East: Saudi Arabia': ['etimad'], 'Middle East: Qatar': ['monaqasat'], 'Middle East: Kuwait': ['capt'],
    'Middle East: Bahrain': ['tender board bahrain'], 'Middle East: Jordan': ['joneps'], 'Middle East: Oman': ['oman tender board'],
};

const STATUS_WORDS = [
    [/^(open|active|live|ongoing|current)$/, { status: 'open' }],
    [/^(closed|expired|past)$/, { status: 'closed' }],
    [/^(shortlisted|shortlist|bookmarked|starred)$/, { shortlisted: true }],
];

const escapeRx = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const phraseRx = (words) => new RegExp(`(^|[^\\p{L}\\p{N}])(${words.map(escapeRx).join('|')})(?=[^\\p{L}\\p{N}]|$)`, 'iu');

function editDistance(a, b) {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
    return d[a.length][b.length];
}

/** Remove the first phrase matching rx from text; returns [found, rest]. */
function take(text, rx) {
    const m = text.match(rx);
    if (!m) return [null, text];
    return [m[2], (text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length)).replace(/\s+/g, ' ').trim()];
}

/**
 * opts.dbSources: [{ id, name, adapter_type }] (stored sources); opts.wbCountries: World Bank country names.
 */
function parse(text, { dbSources = [], wbCountries = [] } = {}) {
    let rest = String(text || '').trim();
    const out = { region: null, city: null, sourceId: null, status: null, shortlisted: false, reverseAuction: false, rest, understood: [] };
    if (!rest) return out;
    // A bid / reference number ("GEM/2026/B/8330390", "TED 757708-2026", "26-112730") is searched as typed
    if (/^[\w./-]*\d[\w./-]*$/.test(rest) || /^(ted|boamp|placsp|doffin|hilma)\s+[\w./-]*\d/i.test(rest)) return out;
    let n = norm(rest);
    const cut = (rx) => { const [hit, r] = take(n, rx); if (hit) n = r; return hit; };

    // 0. "reverse auction(s)" → GeM reverse auctions (bid numbers GEM/…/R/…), 4 Dec 2026
    if (cut(/(^|[^\p{L}\p{N}])(reverse[\s-]*auctions?|gem\s+ra)(?=[^\p{L}\p{N}]|$)/iu)) {
        out.reverseAuction = true;
        out.region = 'India';
        out.understood.push('type: reverse auction');
    }
    // 1. live sources (they also decide the region)
    for (const [region, words] of Object.entries(LIVE_SOURCES)) {
        if (cut(phraseRx(words))) { out.region = region; out.understood.push(`source: ${words[0].toUpperCase()}`); break; }
    }
    // 2. stored sources. Each source answers to its full name, the name without "(…)", the part in
    // brackets, its acronyms (GeM, JNPA, IWAI …) and its portal ("cppp" = every source read from
    // CPPP: JNPA, Mumbai Port, Chennai …; "etenders"; "gem"). The word typed is found first, then
    // every source it applies to is used — "CPPP" covers all the CPPP organisation sources.
    if (!out.region && dbSources.length) {
        const PORTAL_WORDS = { cppp: ['cppp', 'cppp_org', 'gem_cppp'], etenders: ['etenders'], gem: ['gem'], ireps: ['ireps'], kppp: ['kppp'] };
        const wordsOf = (s) => {
            const name = norm(s.name);
            const words = new Set([name, name.replace(/\s*\(.*\)\s*/g, ' ').trim()]);
            for (const m of String(s.name).matchAll(/\(([^)]+)\)/g)) words.add(norm(m[1]));
            for (const m of String(s.name).matchAll(/\b([A-Z][A-Za-z]*[A-Z][A-Za-z]*)\b/g)) if (m[1].length >= 3) words.add(norm(m[1]));
            for (const [w, adapters] of Object.entries(PORTAL_WORDS)) if (adapters.includes(s.adapter_type)) words.add(w);
            return [...words].filter((w) => w.length >= 3);
        };
        const all = dbSources.map((s) => ({ s, words: wordsOf(s) }));
        // the longest word typed that names a source ("cochin port authority" before "cochin")
        const candidates = [...new Set(all.flatMap((x) => x.words))].sort((a, b) => b.length - a.length);
        const word = candidates.find((w) => phraseRx([w]).test(n));
        if (word) {
            cut(phraseRx([word]));
            // every source named by it ("mumbai port" = Mumbai Port (CPPP) and Mumbai Port Authority)
            const hits = all.filter((x) => x.words.includes(word) || phraseRx([word]).test(norm(x.s.name))).map((x) => x.s);
            out.sourceIds = hits.map((s) => s.id);
            out.sourceId = hits.length === 1 ? hits[0].id : null;
            out.region = 'India';
            out.understood.push(`source: ${hits.length === 1 ? hits[0].name : `${word.toUpperCase()} (${hits.length} sources)`}`);
        }
    }
    // 3. status words
    for (const word of n.split(/\s+/)) {
        const hit = STATUS_WORDS.find(([rx]) => rx.test(word));
        if (hit) { Object.assign(out, hit[1]); n = n.replace(new RegExp(`(^|\\s)${word}(?=\\s|$)`), ' ').replace(/\s+/g, ' ').trim(); out.understood.push(`status: ${word}`); }
    }
    // 4. region / country / nation / city
    if (!out.region) {
        const tries = [
            ...Object.entries(REGION_WORDS),
            ...Object.entries(UK_WORDS),
            ...Object.entries(EUROPE_WORDS),
        ];
        for (const [region, words] of tries) {
            if (cut(phraseRx(words))) { out.region = region; break; }
        }
        if (!out.region) {
            for (const [country, cities] of Object.entries(EUROPE_CITIES)) {
                const hit = cut(phraseRx(cities));
                if (hit) { out.region = country; out.city = hit; break; }
            }
        }
        if (!out.region) {
            const me = require('../sources/middleeast').countryInText(n);
            if (me) { out.region = `Middle East: ${me.country}`; n = norm(me.rest); }
        }
        if (!out.region) {
            const sa = require('../sources/southamerica').countryInText(n);
            if (sa) { out.region = `South America: ${sa.country}`; out.city = sa.city || null; n = norm(sa.rest); }
        }
        if (!out.region) {
            const sea = require('../sources/southeastasia').countryInText(n);
            if (sea) { out.region = `Southeast Asia: ${sea.country}`; out.city = sea.city || null; n = norm(sea.rest); }
        }
        if (!out.region) {
            const na = require('../sources/northamerica').countryInText(n);
            if (na) { out.region = `North America: ${na.country}`; out.city = na.city || null; n = norm(na.rest); }
        }
        if (!out.region && wbCountries.length) {
            const hit = cut(phraseRx(wbCountries.map(norm)));
            if (hit) out.region = `World Bank: ${wbCountries.find((c) => norm(c) === hit)}`;
        }
        // one wrong / missing / swapped letter in a European country name ("portgal", "swedan")
        if (!out.region) {
            for (const w of n.split(/\s+/)) {
                if (w.length < 5 || !/^[a-z]+$/.test(w)) continue;
                const c = Object.entries(EUROPE_WORDS).find(([, ws]) => ws.some((x) => x.length >= 5 && !x.includes(' ') && editDistance(w, x) <= 1));
                if (c) { out.region = c[0]; n = n.replace(w, ' ').replace(/\s+/g, ' ').trim(); break; }
            }
        }
        if (out.region) out.understood.push(`region: ${out.region}${out.city ? ` (${out.city})` : ''}`);
    }
    // The rest keeps the user's own spelling when nothing was taken out
    out.rest = n === norm(rest) ? rest : n;
    return out;
}

module.exports = { parse };
