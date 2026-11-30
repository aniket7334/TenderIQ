"use strict";
/**
 * One entry per tender in the merged live views.
 *
 * The same tender can reach a view from two sources (a national portal and TED, the World Bank
 * and a country portal …). Each portal already leaves out what it marks as sent to TED; this is
 * the second check: tenders are compared by their normalised title (TED's "Country – CPV –"
 * prefix removed, accents / punctuation / case ignored) and closing day, and only the first one
 * is kept.
 */

const norm = (s) => String(s || '')
    .replace(/^[^–]{2,40} – [^–]{2,80} – /, '') // TED: "Germany – Construction work – <title>"
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .slice(0, 90);

/** Key of a mapped tender (title + closing day); null when the title is too short to compare. */
function tenderKey(t) {
    const title = norm(t.title);
    if (title.length < 12) return null;
    return `${title}|${String(t.submission_end_date || t.closing_date || '').slice(0, 10)}`;
}

/** The list without later duplicates (keeps order). */
function dedupe(list) {
    const seen = new Set();
    return list.filter((t) => {
        const k = tenderKey(t);
        if (!k) return true;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
    });
}

/** Set of keys of a list (to drop the same tenders from another source's page). */
const keysOf = (list) => new Set(list.map(tenderKey).filter(Boolean));

module.exports = { dedupe, keysOf, tenderKey };
