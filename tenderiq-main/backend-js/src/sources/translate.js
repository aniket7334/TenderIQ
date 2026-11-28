"use strict";
/**
 * Translating foreign-language tender notices (French, Spanish, Portuguese…)
 * so they can be matched to TenderIQ's English category keywords and shown in
 * English. NOTHING IS STORED — translations live in server memory only.
 *
 * Two layers:
 *  1. Glossary (always on, free): known procurement words → English, used for
 *     category / priority matching ("dragage" → "dredging", "oléoduc" → "pipeline").
 *  2. Full English text (when OPENAI_API_KEY is set): titles and notice texts
 *     are translated with OpenAI and cached in memory. Without a key, the
 *     original text is shown and matching still works through the glossary.
 */

/* ------------------------------------------------------------------ */
/*  1. Glossary — French / Spanish / Portuguese → English              */
/* ------------------------------------------------------------------ */

// [regex body (matched case-insensitively, accents allowed), English words]
const GLOSSARY = [
    // Dredging & marine works
    ['dragag\\w*|dragado\\w*|dragagem|desenvasement|désenvasement', 'dredging'],
    // exact words only: "Porto Alegre" / "Puerto Princesa" are place names, not ports
    ['ports?|puertos?|portos?|portuaire\\w*|portuari\\w*|portu[aá]ri\\w*', 'port'],
    ['jet[ée]es?|embarcad[eé]ro\\w*|wharf|appontement\\w*|muelle\\w*', 'jetty wharf'], // (not Portuguese "cais": it matches acronyms like "CAIs")
    ['quais?\\b|quai\\w*', 'quay berth'],
    ['digues?|brise-lames|rompeolas|quebra-mar\\w*|escollera\\w*', 'breakwater'],
    ['ouvrages? maritimes?|obras? mar[ií]timas?|travaux maritimes', 'marine works maritime'],
    ['maritime\\w*|mar[ií]tim\\w*', 'maritime'],
    ['c[oô]ti[eè]re?s?|costera?s?|costeir\\w*|littoral\\w*', 'coastal'],
    ['protection c[oô]ti[eè]re|erosi[oó]n costera|érosion c[oô]ti[eè]re', 'coastal protection'],
    ['voies? navigables?|v[ií]as? navegables?|hidrovi\\w*|fluvial\\w*', 'waterway'],
    ['navigation|navegaci[oó]n|navega[cç][aã]o', 'navigation'],
    ['phares?\\b|faro\\b|farol\\b', 'lighthouse'],
    ['navires?|bateaux?|embarcations?|buques?|barcos?|embarca[cç][oõ]es|navios?', 'vessel boat'],
    ['chantier naval|astillero\\w*|estaleiro\\w*|construction navale', 'shipbuilding'],
    ['r[ée]paration (de )?navires?|reparaci[oó]n (de )?buques?', 'ship repair'],
    ['remorqueurs?|remolcadores?|rebocadores?', 'tugboat'],
    ['cale s[eè]che|dique seco|doca seca', 'dry dock'],
    ['fret|carga\\b|marchandises', 'cargo'],
    // Pipelines & water
    ['ol[ée]oducs?|gazoducs?|oleoductos?|gasoductos?|oleodutos?|gasodutos?|pipelines?', 'pipeline'],
    ['conduites?|canalisations?|tuyauteries?|tuber[ií]as?|tubula[cç][oõ]es|condutas?', 'pipeline pipe laying'],
    ['adduction d.eau|eau potable|agua potable|[aá]gua pot[aá]vel|approvisionnement en eau|abastecimiento de agua|abastecimento de [aá]gua', 'water supply'],
    ['assainissement|alcantarillado|saneamento|eaux us[ée]es|aguas residuales|esgoto', 'sewage drainage'],
    ['forages?|pozos?|furos?', 'water supply boreholes'],
    // Infrastructure
    ['routes?\\b|routi[eè]re?s?|pistes?\\b|carreteras?|caminos?|estradas?|rodovi\\w*|pavage|bitumage|asfalt\\w*', 'road'],
    ['ponts?\\b|puentes?|pontes?\\b|dalots?', 'bridge'],
    ['chemins? de fer|ferroviaire\\w*|ferrocarril\\w*|ferrovi\\w*', 'railway'],
    ['travaux|construction|r[ée]habilitation|b[aâ]timents?|obras?|construcci[oó]n|constru[cç][aã]o|edif[ií]cios?|reabilita[cç][aã]o|rehabilitaci[oó]n', 'construction civil work'],
    ['[ée]lectri\\w*|el[ée]ctric\\w*|[ée]nergie|energ[ií]a|solaire|solar|transformateurs?|transformadores?|r[ée]seau [ée]lectrique', 'electrical power'],
    ['entretien|maintenance|mantenimiento|manuten[cç][aã]o', 'maintenance'],
    ['s[ée]curit[ée]|seguridad|seguran[cç]a|surveillance|vigilancia|vigil[aâ]ncia|gardiennage', 'security'],
    ['informatique|logiciels?|ordinateurs?|inform[aá]tic\\w*|software|computadoras?|computadores?|num[ée]rique|digital', 'it software computer'],
    ['consultants?|consultor\\w*|cabinet|assistance technique|asistencia t[eé]cnica|assist[eê]ncia t[eé]cnica|[ée]tudes?|estudios?|estudos?|audit\\w*', 'consultancy'],
    ['acquisition|fourniture|achat|adquisici[oó]n|suministro|aquisi[cç][aã]o|fornecimento|[ée]quipements?|equipos?|equipamentos?', 'procurement supply equipment'],
];
const GLOSSARY_RX = GLOSSARY.map(([body, en]) => [new RegExp(`(^|[^\\p{L}])(${body})(?=[^\\p{L}]|$)`, 'iu'), en]);

// City / country names that contain "port" words but say nothing about ports
const PLACE_NAMES = /\b(porto[- ]alegre|porto[- ]novo|porto velho|puerto rico|puerto princesa|puerto pr[ií]ncipe|puerto montt|puerto cabezas|port[- ]moresby|port[- ]au[- ]prince|port[- ]louis|port[- ]vila|port of spain|port[- ]sudan|port[- ]harcourt|port[- ]gentil|port[- ]blair|port[- ]elizabeth|port said)\b/giu;
/** Remove place names like "Porto Alegre" or "Port Moresby" before keyword matching. */
const stripPlaceNames = (text) => String(text || '').replace(PLACE_NAMES, ' ');

// Arabic (Middle East portals). Arabic glues "the" / "and" / "for" to the word (الميناء, والموانئ,
// للسفن), so these match anywhere inside a word, not on word boundaries.
const ARABIC_GLOSSARY = [
    ['تجريف|كراكة|كراكات|الحفر البحري|تعميق (ال)?(قناة|قنوات|ممر|ممرات|حوض|أحواض|ميناء|مدخل|مجرى|مآخذ|مأخذ)', 'dredging'],
    ['ميناء|موانئ|موانى|مرفأ|مرافئ', 'port'],
    ['رصيف بحري|الرصيف البحري|رصيف الميناء|أرصفة الميناء|أرصفة بحرية|رصيف عائم|جسر عائم|مرسى|مراسي|مرابط', 'jetty berth quay'],
    ['كاسر الأمواج|كواسر الأمواج|حاجز الأمواج|حواجز الأمواج|مصدات الأمواج|حواجز المياه', 'breakwater'],
    ['بحري|بحرية|البحر', 'marine maritime'],
    ['ساحل|سواحل|شاطئ|شواطئ|الواجهة البحرية', 'coastal'],
    ['حماية الشواطئ|حماية السواحل|تآكل الشواطئ', 'coastal protection'],
    ['سفن|سفينة|قوارب|قارب|زوارق|زورق|مراكب|العبارات البحرية', 'vessel boat'],
    ['حوض جاف|أحواض السفن|بناء السفن|ترسانة', 'shipbuilding dry dock'],
    ['إصلاح السفن|صيانة السفن', 'ship repair'],
    ['قاطرة بحرية|قاطرات بحرية|سحب السفن', 'tugboat'],
    ['منارة|منارات|فنار|علامات ملاحية|العلامات الملاحية|ملاحة|ملاحي', 'navigation lighthouse'],
    ['هيدروغراف|مسح بحري|المسح البحري|أعماق البحر|قياس الأعماق', 'hydrographic survey'],
    ['غوص|غواص', 'diving underwater'],
    ['خط أنابيب|خطوط أنابيب|خطوط الأنابيب|خط الأنابيب|أنابيب بحرية', 'pipeline'],
    ['مأخذ|مآخذ|مخرج مياه|مصب|مصبات', 'intake outfall'],
    ['تحلية', 'desalination water'],
    ['خوازيق|الخوازيق|دق الأوتاد', 'piling'],
    ['نفق|أنفاق', 'tunnel'],
    ['رافعة|رافعات|روافع|ونش', 'crane'],
    ['حاويات الشحن|محطة حاويات|محطة الحاويات|رصيف الحاويات|بضائع|شحن البضائع', 'cargo container'],
    ['صرف صحي|الصرف|مياه الأمطار', 'sewage drainage'],
    ['مياه|المياه', 'water supply'],
    ['طرق|طريق|الطرق', 'road'],
    ['جسر|جسور|كوبري', 'bridge'],
    ['كهرب|محطة تحويل|محولات|الطاقة', 'electrical power'],
    ['إنشاء|تشييد|بناء|أعمال مدنية|ترميم|إعادة تأهيل', 'construction civil work'],
    ['صيانة|تشغيل', 'maintenance'],
    ['أمن|حراسة|مراقبة', 'security'],
    ['برامج|برمجيات|الحاسب|حاسب آلي|تقنية المعلومات|أنظمة معلومات|شبكات', 'it software computer'],
    ['استشار|دراسة|دراسات|تصميم', 'consultancy design'],
    ['توريد|شراء|تأمين احتياجات|معدات|أجهزة', 'procurement supply equipment'],
];
// "البحرين" (Bahrain) contains بحري (marine); "رصيف" alone is also a pavement / the town Russeifa
const ARABIC_PLACE_NAMES = /البحرين|بحرين|الرصيفة/g;
// Phrases read first and then removed, so their "بحري" doesn't also count as marine works:
// the Navy and the Border Guard's "marine craft" (boat spare parts, engines …)
const ARABIC_PHRASES = [
    [/القوات البحرية|البحرية الملكية|القاعدة البحرية|قاعدة [^\s]+( [^\s]+)? البحرية/gu, 'navy'],
    [/(ال)?وسائط (ال)?بحرية|(ب?ال)?واسطة (ال)?بحرية|وسائل بحرية/gu, 'vessel boat'],
];
const ARABIC_RX = ARABIC_GLOSSARY.map(([body, en]) => [new RegExp(`(${body})`, 'u'), en]);
const hasArabic = (text) => /[؀-ۿ]/.test(String(text || ''));

// Hebrew (Israel's mr.gov.il). Hebrew glues "the / and / in / to / from / that" (ה ו ב ל מ ש כ)
// to the front of words, so each word may carry up to two of those letters; the word itself
// must end there (Hebrew "ימים" = days is not "ימית" = marine).
const HEBREW_GLOSSARY = [
    ['גריפה|גריפת|חפירה ימית|חפירה תת ימית|העמקת (ה)?(נמל|תעלה|ערוץ|מעגן|אגן)', 'dredging'],
    ['נמל|נמלים|נמלי', 'port'],
    ['מרינה|מרינות|מעגן|מעגנה|מזח|מזחים|רציף ימי', 'jetty berth quay'],
    ['שובר גלים|שוברי גלים|שובר הגלים', 'breakwater'],
    ['ימית|ימיים|ימיות|תת ימי|תת ימית|מי ים', 'marine maritime'],
    ['חוף|חופים|חופי|קו החוף|רצועת החוף', 'coastal'],
    ['הגנת חופים|הגנת החוף|מצוק החוף|מצוק חופי', 'coastal protection'],
    ['אוניה|אוניות|אנייה|ספינה|ספינות|כלי שיט|סירה|סירות', 'vessel boat'],
    ['מספנה|מספנות|מבדוק', 'shipbuilding dry dock'],
    ['מגדלור|ניווט ימי|סימון ימי', 'navigation lighthouse'],
    ['הידרוגרפי|הידרוגרפית|מיפוי ימי|באתימטרי|באתימטרית', 'hydrographic survey'],
    ['צלילה|צוללים', 'diving underwater'],
    ['צנרת|צינור|צינורות|קו צינור|קווי צנרת', 'pipeline'],
    ['התפלה|מתקן התפלה', 'desalination water'],
    ['מוצא ימי|קו מוצא|יניקה', 'intake outfall'],
    ['מנהרה|מנהרות', 'tunnel'],
    ['כלונס|כלונסאות|כלונסים', 'piling'],
    ['עגורן|עגורנים', 'crane'],
    ['מכולות|מסוף מכולות', 'cargo container'],
    ['ביוב|שפכים|ניקוז', 'sewage drainage'],
    ['מים|אספקת מים', 'water supply'],
    ['כביש|כבישים|סלילה', 'road'],
    ['גשר|גשרים', 'bridge'],
    ['חשמל|חשמלי|חשמלית', 'electrical power'],
    ['בנייה|בניה|הקמה|הקמת|שיפוץ|שיפוצים|עבודות בניה|עבודות בנייה', 'construction civil work'],
    ['אחזקה|תחזוקה|תחזוקת', 'maintenance'],
    ['אבטחה|שמירה', 'security'],
    ['מחשוב|תוכנה|מערכות מידע|מערכת מידע|סייבר', 'it software computer'],
    ['ייעוץ|יועץ|יועצים|תכנון|סקר|סקרים', 'consultancy design'],
    ['אספקה|אספקת|רכש|רכישת|ציוד', 'procurement supply equipment'],
];
// "נמל תעופה" is an airport: read first and removed so it isn't counted as a port
const HEBREW_PHRASES = [[/(^|[^֐-׿])[הובלמש]{0,2}(נמל|נמלי) (ה)?תעופה/gu, 'airport']];
const HEBREW_RX = HEBREW_GLOSSARY.map(([body, en]) => [new RegExp(`(^|[^\\u0590-\\u05FF])[הובלמש]{0,2}(${body})(?=[^\\u0590-\\u05FF]|$)`, 'u'), en]);
const hasHebrew = (text) => /[֐-׿]/.test(String(text || ''));

/** English keywords for a foreign-language text (for category matching). */
function glossaryKeywords(text) {
    if (!text) return '';
    const s = stripPlaceNames(text);
    const out = [];
    for (const [rx, en] of GLOSSARY_RX) if (rx.test(s)) out.push(en);
    if (hasArabic(s)) {
        let ar = s.replace(ARABIC_PLACE_NAMES, ' ');
        for (const [rx, en] of ARABIC_PHRASES) { rx.lastIndex = 0; if (rx.test(ar)) { out.push(en); ar = ar.replace(rx, ' '); } }
        for (const [rx, en] of ARABIC_RX) if (rx.test(ar)) out.push(en);
    }
    if (hasHebrew(s)) {
        let he = s;
        for (const [rx, en] of HEBREW_PHRASES) { rx.lastIndex = 0; if (rx.test(he)) { out.push(en); he = he.replace(rx, ' '); } }
        for (const [rx, en] of HEBREW_RX) if (rx.test(he)) out.push(en);
    }
    return [...new Set(out)].join(' ');
}

/* ------------------------------------------------------------------ */
/*  2. Full translation with OpenAI (optional), cached in memory       */
/* ------------------------------------------------------------------ */

const cache = new Map(); // key → English text
let client = null;
// Paused after OpenAI says the account has no credits (no point retrying every load)
let pausedUntil = 0;
let pauseReason = null;
const enabled = () => !!process.env.OPENAI_API_KEY && Date.now() > pausedUntil;
function noteFailure(err) {
    stats.failures++;
    stats.last_error = err.message;
    if (err.status === 429 && /credit|quota|billing/i.test(err.message || '')) {
        pausedUntil = Date.now() + 60 * 60 * 1000;
        pauseReason = 'OpenAI account has no credits — add credits to get English translations';
        console.warn('[Translate] paused for 1 hour:', pauseReason);
    }
}
function openai() {
    if (!client) {
        const OpenAI = require('openai');
        client = new (OpenAI.default || OpenAI)({ apiKey: process.env.OPENAI_API_KEY, maxRetries: 1, timeout: 30000 });
    }
    return client;
}
const MODEL = process.env.TRANSLATE_MODEL || 'gpt-4o-mini';
const stats = { calls: 0, failures: 0, last_error: null };

/**
 * Translate many short texts (titles) to English in batches.
 * items: [{ key, text }] → Map(key → English). Missing entries = not translated.
 */
async function translateTitles(items) {
    const result = new Map();
    const todo = [];
    for (const it of items) {
        if (!it.text) continue;
        if (cache.has(it.key)) result.set(it.key, cache.get(it.key));
        else todo.push(it);
    }
    if (!enabled() || !todo.length) return result;
    for (let i = 0; i < todo.length; i += 40) {
        const batch = todo.slice(i, i + 40);
        try {
            stats.calls++;
            const res = await openai().chat.completions.create({
                model: MODEL,
                temperature: 0,
                response_format: { type: 'json_object' },
                messages: [
                    { role: 'system', content: 'You translate public tender titles into concise, natural English. Keep names, places, numbers and lot labels. Reply only with JSON: {"t": ["…", …]} in the same order.' },
                    { role: 'user', content: JSON.stringify({ t: batch.map((b) => b.text.slice(0, 400)) }) },
                ],
            });
            const out = JSON.parse(res.choices[0].message.content || '{}').t || [];
            batch.forEach((b, k) => {
                if (typeof out[k] === 'string' && out[k].trim()) {
                    cache.set(b.key, out[k].trim());
                    result.set(b.key, out[k].trim());
                }
            });
        }
        catch (err) {
            noteFailure(err);
            console.warn('[Translate] title batch failed:', err.message);
            if (!enabled()) break;
        }
    }
    return result;
}

/** Translate one longer text (a notice) to English; null if unavailable. */
async function translateText(key, text) {
    if (!text) return null;
    if (cache.has(key)) return cache.get(key);
    if (!enabled()) return null;
    try {
        stats.calls++;
        const res = await openai().chat.completions.create({
            model: MODEL,
            temperature: 0,
            messages: [
                { role: 'system', content: 'Translate this public procurement notice into clear English. Keep all names, addresses, emails, phone numbers, dates, amounts and references exactly. Keep paragraph breaks. Output only the translation.' },
                { role: 'user', content: String(text).slice(0, 12000) },
            ],
        });
        const en = (res.choices[0].message.content || '').trim();
        if (en) cache.set(key, en);
        return en || null;
    }
    catch (err) {
        noteFailure(err);
        console.warn('[Translate] notice failed:', err.message);
        return null;
    }
}

const isEnglish = (lang) => !lang || /^english/i.test(String(lang));

module.exports = { glossaryKeywords, hasArabic, hasHebrew, stripPlaceNames, translateTitles, translateText, isEnglish, translationEnabled: enabled, translationStats: () => ({ ...stats, cached: cache.size, enabled: enabled(), configured: !!process.env.OPENAI_API_KEY, paused_reason: Date.now() < pausedUntil ? pauseReason : null }) };
