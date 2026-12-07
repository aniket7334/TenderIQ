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

// "(i) Civil Works: Providing …" — a titled item written on one line
const TITLED = /^\(?(?:[ivx]{1,4}|[a-h]|\d{1,2})[.)]\s+([A-Z][^:.;]{2,60}):\s+(.+)$/;

function parseScope(text, { short = false } = {}) {
    const lines = String(text || '').replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.length || lines.some((l) => l.includes(' | '))) return null;
    const intro = [];
    const rows = [];
    // two or more titled one-line items → sub-parts A1, A2 … (title + its text)
    const titled = !lines.some((l) => SUB.test(l)) && lines.filter((l) => TITLED.test(l)).length >= 2;
    for (const l of lines) {
        const t = titled && l.match(TITLED);
        if (t) { rows.push({ ref: `A${rows.length + 1}`, title: t[1].trim(), lines: [t[2].trim()] }); continue; }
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

/** A long one-sentence list ("Providing …, Installation of …, RCC work …") → its items (commas outside brackets). */
function listItems(line) {
    if (line.length < 250 || (line.match(/, /g) || []).length < 5 || /[“"]/.test(line)) return null; // (a quoted work title is one sentence)
    if ((line.match(/[a-z)]\.\s+[A-Z]/g) || []).length > 1) return null; // several sentences: not a list
    const items = [];
    let depth = 0, cur = '';
    for (const ch of line) {
        if (ch === '(') depth++; else if (ch === ')') depth = Math.max(0, depth - 1);
        if ((ch === ',' || ch === ';') && !depth) { items.push(cur); cur = ''; } else cur += ch;
    }
    items.push(cur);
    const out = items.map((x) => x.trim().replace(/^(?:and|&)\s+/i, '').replace(/\.$/, '')).filter((x) => x.length > 2);
    return out.length >= 5 ? out.map((x) => x.replace(/^./, (c) => c.toUpperCase())) : null;
}

/**
 * Part A laid out like the company's note (the default): each sub-part is a navy sub-heading
 * ("A1. Civil works — Clause 2.1"), then its text and its points as bullets; one list stays an
 * opening sentence + bullets. short: the first sentence of each text, at most 6 points, then
 * "… N more items in the tender's file". Blocks: {h} sub-heading, {p} text, {b} bullet, {more}.
 * table: sub-parts as a two-column "Item | Details" table instead (used for site conditions, like A7).
 * Returns null when the text has no structure (it is then printed as written).
 */
function noteBlocks(text, { short = true, table = false } = {}) {
    const p = parseScope(text, { short: false });
    if (!p) return null;
    const maxPts = 6;
    const body = (ls) => {
        const out = [];
        let pts = 0, more = 0, firstText = true;
        for (const l of ls) {
            if (BULLET.test(l)) {
                if (!short || pts < maxPts) { out.push({ b: short ? firstSentence(l.replace(BULLET, ''), 220) : l.replace(BULLET, '') }); pts++; } else more++;
                continue;
            }
            const items = listItems(l);
            if (items) {
                for (const it of items) { if (!short || pts < maxPts) { out.push({ b: it }); pts++; } else more++; }
                continue;
            }
            if (!short) { out.push({ p: l }); continue; }
            if (firstText) { out.push({ p: firstSentence(l, 320) }); firstText = false; } else more++;
        }
        if (more) out.push({ more: `… ${more} more item${more === 1 ? '' : 's'} in the tender's file` });
        return out;
    };
    const blocks = [];
    if (p.intro.length) blocks.push(...body(short ? p.intro.filter((l) => !BULLET.test(l)).slice(0, 1) : p.intro.filter((l) => !(p.kind === 'list' && BULLET.test(l)))));
    if (p.kind === 'list') {
        const its = short ? p.items.slice(0, 10) : p.items;
        its.forEach((it) => blocks.push({ b: short ? firstSentence(it, 220) : it }));
        if (short && p.items.length > its.length) blocks.push({ more: `… ${p.items.length - its.length} more item${p.items.length - its.length === 1 ? "" : "s"} in the tender's file` });
        if (!short) p.after.forEach((l) => blocks.push({ p: l }));
        return blocks;
    }
    const heading = (r) => (p.kind === 'clauses' ? `${r.ref}. Clause ${r.title.replace(/^clause\s+/i, '')}` : `${r.ref}. ${r.title}`);
    if (table) {
        // like A7 "Site conditions" in the note: the item's own title | its first sentence(s)
        blocks.push({ table: p.rows.map((r) => {
            const title = r.title.replace(/\s+—\s+Clause\s+[\d.]+$/i, '');
            const text = r.lines.filter((l) => !BULLET.test(l)).join(' ');
            return [title, short ? firstSentence(text, 260) : text];
        }) });
        return blocks;
    }
    for (const r of p.rows) { blocks.push({ h: heading(r) }); blocks.push(...body(r.lines)); }
    return blocks;
}

module.exports = { parseScope, noteBlocks, listItems, firstSentence, shortenText, BULLET };
