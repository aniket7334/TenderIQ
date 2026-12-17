"use strict";
/**
 * OCR for scanned tender PDFs (17 Dec 2026, user's request).
 *
 * A scanned PDF is a picture of each page, with no text inside. Most store each page as a JPEG image (DCTDecode) or
 * as compressed raw pixels (FlateDecode). Those images are taken straight out of the PDF — no PDF renderer needed —
 * and read with tesseract.js (English, data from the @tesseract.js-data/eng package: nothing is downloaded at run
 * time). Images in other encodings (fax / JBIG2) are skipped and counted.
 *
 * Memory (the live server has 512 MB): one page at a time, one OCR worker, at most MAX_PAGES pages a file, and no OCR
 * when the server's memory is already above 60% of its limit. The worker is closed after each file.
 */
const zlib = require('zlib');
const path = require('path');
const os = require('os');

const MAX_PAGES = Number(process.env.OCR_MAX_PAGES) || 25;
// (the LSTM "best_int" data tesseract.js 5 uses by default)
const LANG_PATH = path.join(path.dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int');

/* ------------------------------------------------------------------ */
/*  Page images out of the PDF                                          */
/* ------------------------------------------------------------------ */

const num = (dict, key) => { const m = dict.match(new RegExp(`/${key}\\s+(\\d+)`)); return m ? Number(m[1]) : null; };

/** PNG predictors (DecodeParms /Predictor 10–15) undone, row by row */
function unpredict(data, width, colors, bpc) {
    const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
    const rowLen = Math.ceil((width * colors * bpc) / 8);
    const rows = Math.floor(data.length / (rowLen + 1));
    const out = Buffer.alloc(rows * rowLen);
    let prev = Buffer.alloc(rowLen);
    for (let r = 0; r < rows; r++) {
        const type = data[r * (rowLen + 1)];
        const row = Buffer.from(data.subarray(r * (rowLen + 1) + 1, (r + 1) * (rowLen + 1)));
        for (let i = 0; i < rowLen; i++) {
            const a = i >= bpp ? row[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
            let v = row[i];
            if (type === 1) v += a; else if (type === 2) v += b; else if (type === 3) v += (a + b) >> 1;
            else if (type === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
            row[i] = v & 0xff;
        }
        row.copy(out, r * rowLen);
        prev = row;
    }
    return out;
}

/** The page images of a PDF, in file order: [{ kind: 'jpeg' | 'pnm', data }] (+ how many were skipped) */
function pageImages(buf) {
    const raw = buf.toString('latin1');
    const images = [];
    let skipped = 0;
    const re = /<<((?:(?!>>\s*stream)[\s\S]){0,3000}?\/Subtype\s*\/Image[\s\S]{0,3000}?)>>\s*stream(?:\r\n|\r|\n)/g;
    let m;
    while ((m = re.exec(raw))) {
        const dict = m[1];
        const start = m.index + m[0].length;
        const end = raw.indexOf('endstream', start);
        if (end < 0) break;
        re.lastIndex = end;
        const width = num(dict, 'Width'), height = num(dict, 'Height');
        // small pictures (logos, stamps, signatures) are not pages
        if (!width || !height || width < 600 || height < 600) continue;
        let bytes = buf.subarray(start, end);
        const filters = (dict.match(/\/Filter\s*(\[[^\]]*\]|\/\w+)/) || [])[1] || '';
        if (/DCTDecode/.test(filters) && !/FlateDecode/.test(filters)) { images.push({ kind: 'jpeg', data: Buffer.from(bytes) }); continue; }
        // a JPEG that is also zip-compressed ([/FlateDecode /DCTDecode]): unzipped, it is a JPEG
        if (/FlateDecode[\s\S]*DCTDecode/.test(filters)) {
            try { images.push({ kind: 'jpeg', data: zlib.inflateSync(bytes, { finishFlush: zlib.constants.Z_SYNC_FLUSH }) }); } catch { skipped++; }
            continue;
        }
        if (/FlateDecode/.test(filters) && !/DCT|CCITT|JBIG2|JPX/.test(filters)) {
            try {
                bytes = zlib.inflateSync(bytes, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
            } catch { skipped++; continue; }
            const bpc = num(dict, 'BitsPerComponent') || 8;
            const rgb = /DeviceRGB|CalRGB/.test(dict);
            const gray = /DeviceGray|CalGray/.test(dict) || bpc === 1;
            if ((!rgb && !gray) || (bpc !== 8 && bpc !== 1)) { skipped++; continue; } // indexed / CMYK colours: skipped
            const colors = rgb ? 3 : 1;
            const pred = num(dict, 'Predictor');
            if (pred && pred >= 10) bytes = unpredict(bytes, width, colors, bpc);
            // as a PNM image (PBM / PGM / PPM), which tesseract reads directly
            if (bpc === 1) {
                const rowLen = Math.ceil(width / 8);
                const px = Buffer.from(bytes.subarray(0, rowLen * height));
                // PDF gray: 0 = black; PBM: 1 = black (unless /Decode [1 0] already swaps it)
                if (!/\/Decode\s*\[\s*1\s+0\s*\]/.test(dict)) for (let i = 0; i < px.length; i++) px[i] = ~px[i] & 0xff;
                images.push({ kind: 'pnm', data: Buffer.concat([Buffer.from(`P4\n${width} ${height}\n`), px]) });
            } else {
                const len = width * height * colors;
                if (bytes.length < len) { skipped++; continue; }
                images.push({ kind: 'pnm', data: Buffer.concat([Buffer.from(`${rgb ? 'P6' : 'P5'}\n${width} ${height}\n255\n`), bytes.subarray(0, len)]) });
            }
            continue;
        }
        skipped++; // fax (CCITT), JBIG2, JPEG 2000: not read
    }
    return { images, skipped };
}

/* ------------------------------------------------------------------ */
/*  OCR                                                                 */
/* ------------------------------------------------------------------ */

/** OCR text tidied: a wide gap between columns becomes " | "; lines of one or two stray marks are dropped */
function tidyOcr(text) {
    return String(text || '').split('\n')
        .map((l) => l.replace(/\s+$/, '').replace(/(\S)\s{3,}(?=\S)/g, '$1 | ').replace(/\|\s*\|/g, '|').replace(/^\s+/, ''))
        // a table's left border read as ")" or "|" in front of a wrapped cell (") | Engine (As Per Sample)")
        .map((l) => l.replace(/^[)\]|]\s*\|\s*/, ''))
        .filter((l) => !/^\W{0,3}$|^\S{1,2}$/.test(l.trim()) || l.trim() === '')
        // a table cell's text that wrapped onto the next line belongs to that row ("(d) | Scope of Work | … Tank T-72" +
        // "Engine (As Per Sample)"), also across one blank line
        .reduce((out, l) => {
            const t = l.trim();
            let k = out.length - 1;
            while (k >= 0 && out[k].trim() === '' && out.length - 1 - k < 2) k--;
            const prev = k >= 0 ? out[k] : '';
            // (only under a real table row — "(d) | …" or two column gaps — and never a letter's "To / Sub / Ref / Sir" line)
            const tableRow = /^\(?[a-z0-9]{1,3}[.)]\s*\|/i.test(prev.trim()) || (prev.match(/ \| /g) || []).length >= 2;
            if (t && tableRow && !t.includes(' | ') && !/^\(?[a-z0-9]{1,3}[.)]/i.test(t) && !/^(?:sub(?:ject)?|to|ref|reference|sir|madam|dear|date|no\.)\b/i.test(t) && !/[.:;]$/.test(prev.trim()) && t.length < 90) {
                out.length = k + 1;
                out[k] = `${prev} ${t}`;
            } else out.push(l);
            return out;
        }, [])
        .join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

let busy = Promise.resolve(); // one file at a time, whoever asks

function memoryHigh() {
    const limitMb = Number(process.env.MEMORY_LIMIT_MB) || (process.env.RENDER ? 512 : 0);
    return limitMb ? process.memoryUsage().rss / 1048576 > limitMb * 0.6 : false;
}

/**
 * Text of a scanned PDF by OCR. Returns { text, pages, read, skipped, truncated } or null when it holds no page
 * images it can read (or memory is high).
 */
async function ocrPdf(buf, { maxPages = MAX_PAGES, label = 'PDF' } = {}) {
    const run = busy.then(async () => {
        // the admin's on/off switch (Admin → Sources; off by default on Render's free server — 17 Dec 2026)
        if (!(await require('./appSettings.service').isOn('ocr_enabled'))) { console.log(`[OCR] ${label}: skipped — OCR is switched off`); return { off: true }; }
        if (memoryHigh()) { console.log(`[OCR] ${label}: skipped — server memory is high`); return null; }
        const { images, skipped } = pageImages(buf);
        if (!images.length) return null;
        const { createWorker } = require('tesseract.js');
        const worker = await createWorker('eng', 1, { langPath: LANG_PATH, cachePath: path.join(os.tmpdir(), 'tenderiq-ocr'), gzip: true, logger: () => {} });
        // Automatic page layout (PSM 3) with the spaces between columns kept — tesseract.js reads a page as one block of
        // text by default, which scrambled tables: "(c) Qty | 10 Nos" came out as "©lQty ~~ J%Nes" (17 Dec 2026, GeM
        // bid 8391996's scanned Scope of Work). Columns are then joined with " | ", so a table row stays one readable line.
        await worker.setParameters({ tessedit_pageseg_mode: '3', preserve_interword_spaces: '1' });
        const texts = [];
        const started = Date.now();
        try {
            for (let i = 0; i < Math.min(images.length, maxPages); i++) {
                if (memoryHigh()) break;
                const { data } = await worker.recognize(images[i].data);
                texts.push(tidyOcr(data.text));
                images[i].data = null; // free the page as soon as it is read
            }
        } finally {
            await worker.terminate().catch(() => {});
        }
        const text = texts.join('\n\n');
        console.log(`[OCR] ${label}: ${texts.length} of ${images.length} page(s) read in ${Math.round((Date.now() - started) / 1000)} s, ${text.replace(/\s/g, '').length} characters`);
        return { text, pages: images.length, read: texts.length, skipped, truncated: images.length > texts.length };
    });
    busy = run.catch(() => null);
    return run;
}

module.exports = { ocrPdf, pageImages };
