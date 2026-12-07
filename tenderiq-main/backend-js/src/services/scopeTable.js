"use strict";
/**
 * Part A (scope of work) as a table in the Word / PDF, like the company's note (7 Dec 2026).
 *
 *  - with sub-parts ("A1. Civil works at Ernakulam Wharf" + its bullets / text):
 *        Ref. | Item | Details          one row per sub-part
 *  - sub-parts that are only clause numbers ("A2. Clause 1.2"):
 *        Ref. | Clause | Details
 *  - one list (an opening sentence + bullets):
 *        Sl. | Scope item               one row per bullet; the opening sentence stays above
 *
 * short (the default, like the note): each row keeps the tender's first sentence (about 160
 * characters, cut at a word) and at most 3 bullets, then "… N more items in the tender's file".
 * The wording is still the tender's own — only shortened; the full text stays in the sheet.
 * Text the person typed as their own table ("a | b | c" lines) is left as it is (no table built).
 * The same rules are in the page's print view (frontend-react/src/pages/tender-assessment.jsx).
 */
const SUB = /^\s*([A-Z]\d{1,2})\.\s+(.+)$/;
const BULLET = /^\s*[•●▪\-*–]\s+/;
const ABBR = /(?:^|\s|\()(?:rs|no|nos|viz|etc|e\.g|i\.e|sq|mm|hrs?|dt|ltd|pvt|co|st|govt|dept|approx|min|max|ref|cl|para|incl|m\/s)$/i;

/** The first sentence of a text, at most n characters (cut at a word, with "…"). */
function firstSentence(t, n = 160) {
    const s = String(t).trim();
    const re = /(?<=[a-z0-9)\]%"”])[.;](?=\s|$)/gi;
    let m;
    let end = -1;
    while ((m = re.exec(s))) { if (!ABBR.test(s.slice(Math.max(0, m.index - 6), m.index))) { end = m.index; break; } }
    let out = end > 0 ? s.slice(0, end + 1) : s;
    if (out.length > n) out = `${out.slice(0, n).replace(/\s+\S*$/, '').replace(/[,;:(\s]+$/, '')} …`;
    return out;
}

function shortenLines(lines, maxBullets = 3) {
    const text = lines.filter((l) => !BULLET.test(l));
    const bullets = lines.filter((l) => BULLET.test(l));
    const out = [];
    if (text.length) out.push(firstSentence(text[0]));
    bullets.slice(0, maxBullets).forEach((b) => out.push(`• ${firstSentence(b.replace(BULLET, ''), 110)}`));
    if (bullets.length > maxBullets) out.push(`… ${bullets.length - maxBullets} more item${bullets.length - maxBullets === 1 ? '' : 's'} in the tender's file`);
    return out;
}

function parseScope(text, { short = false } = {}) {
    const lines = String(text || '').replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.length || lines.some((l) => l.includes(' | '))) return null;
    const intro = [];
    const rows = [];
    for (const l of lines) {
        const m = l.match(SUB);
        if (m && l.length <= 110) { rows.push({ ref: m[1], title: m[2].replace(/[:\s]+$/, ''), lines: [] }); continue; }
        if (rows.length) rows[rows.length - 1].lines.push(l);
        else intro.push(l);
    }
    const introOut = short ? intro.filter((l) => !BULLET.test(l)).slice(0, 1).map((l) => firstSentence(l, 220)) : intro;
    // every row is just "Clause 1.2": Ref. | Clause | Details (a narrow clause column)
    if (rows.length && rows.every((r) => /^clause\s+[\d.]+$/i.test(r.title))) {
        return { kind: 'clauses', short, intro: introOut, rows: rows.map((r) => ({ ...r, title: r.title.replace(/^clause\s+/i, ''), lines: short ? shortenLines(r.lines) : r.lines })) };
    }
    if (rows.length) return { kind: 'parts', short, intro: introOut, rows: rows.map((r) => ({ ...r, lines: short ? shortenLines(r.lines) : r.lines })) };
    // one list: the bullets become numbered rows; text before them stays above, text after them below
    const first = intro.findIndex((l) => BULLET.test(l));
    if (first < 0) return null;
    const items = [];
    const after = [];
    for (const l of intro.slice(first)) {
        if (BULLET.test(l)) items.push(l.replace(BULLET, ''));
        else if (!after.length && items.length && !/^[A-Z][^.]{0,40}:$/.test(l)) items[items.length - 1] += ` ${l}`; // a wrapped bullet
        else after.push(l);
    }
    if (items.length < 2) return null;
    const before = intro.slice(0, first);
    return {
        kind: 'list', short,
        intro: short ? before.slice(0, 1).map((l) => firstSentence(l, 220)) : before,
        items: short ? items.map((it) => firstSentence(it, 150)) : items,
        after: short ? [] : after,
    };
}

/**
 * A long copied clause made short, for Part C in the short layout: the source line, the first
 * sentence of its text, at most 4 points, then "… more in the tender's file". The tender's own words.
 */
function shortenText(value, maxPoints = 4) {
    const lines = String(value || '').replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
    const out = [];
    let points = 0, skipped = 0, firstText = true;
    for (const l of lines) {
        if (/^Source:\s/.test(l)) { out.push(l); firstText = true; continue; }
        if (BULLET.test(l)) {
            if (points < maxPoints) { out.push(`• ${firstSentence(l.replace(BULLET, ''), 160)}`); points++; } else skipped++;
            continue;
        }
        if (firstText) { out.push(firstSentence(l, 260)); firstText = false; } else skipped++;
    }
    if (skipped) out.push(`… more in the tender's file`);
    return out.join('\n');
}

module.exports = { parseScope, firstSentence, shortenText, BULLET };
