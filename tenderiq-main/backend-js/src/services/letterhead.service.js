"use strict";
/**
 * Company letterhead for the Tender Assessment (Word and PDF), 7 Dec 2026.
 *
 * One letterhead for the whole company, set on the Assessment page: company name, address line,
 * contact line and an optional image — either a LOGO (shown at the left of the company name) or a
 * full-width LETTERHEAD image (a wide banner, used as it is). Stored in app_settings (key
 * 'letterhead') so it survives restarts on the free server, where uploaded files on disk do not.
 */
const { pool } = require('../db');
const { AppError } = require('../middleware/errorHandler');

const MAX_IMAGE_BYTES = 1.5 * 1024 * 1024;
const DEFAULT = { company: '', address: '', contact: '', image: null, image_type: null, width: 0, height: 0, mode: 'logo', updated_at: null, updated_by: null };

let ready = null;
function ensureTable() {
    if (!ready) {
        ready = pool.query(`CREATE TABLE IF NOT EXISTS app_settings (
            k VARCHAR(64) NOT NULL PRIMARY KEY,
            v MEDIUMTEXT NULL,
            updated_by VARCHAR(36) NULL,
            updated_at DATETIME NULL
        )`).catch((e) => { ready = null; throw e; });
    }
    return ready;
}

/** Width and height of a PNG or JPEG, read from its bytes (no image library needed). */
function imageSize(buf, type) {
    if (type === 'png') {
        if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) return null;
        return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    // JPEG: walk the markers to the start-of-frame
    let i = 2;
    while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i++; continue; }
        const marker = buf[i + 1];
        const len = buf.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
            return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
        }
        i += 2 + len;
    }
    return null;
}

async function getLetterhead() {
    await ensureTable();
    const [[row]] = await pool.query("SELECT v, updated_at, updated_by FROM app_settings WHERE k = 'letterhead'");
    if (!row || !row.v) return { ...DEFAULT };
    try { return { ...DEFAULT, ...JSON.parse(row.v), updated_at: row.updated_at }; } catch { return { ...DEFAULT }; }
}

/**
 * Save the letterhead. body: { company, address, contact, image (data URL, or null to remove,
 * or undefined to keep), mode: 'logo' | 'banner' }
 */
async function saveLetterhead(body, user) {
    await ensureTable();
    const cur = await getLetterhead();
    const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
    const next = {
        ...cur,
        company: body.company !== undefined ? clip(body.company, 120) : cur.company,
        address: body.address !== undefined ? clip(body.address, 200) : cur.address,
        contact: body.contact !== undefined ? clip(body.contact, 200) : cur.contact,
        mode: body.mode === 'banner' ? 'banner' : 'logo',
    };
    if (body.image === null) Object.assign(next, { image: null, image_type: null, width: 0, height: 0 });
    else if (typeof body.image === 'string' && body.image) {
        const m = body.image.match(/^data:image\/(png|jpe?g);base64,([A-Za-z0-9+/=]+)$/);
        if (!m) throw new AppError('The logo must be a PNG or JPG image', 400);
        const type = m[1] === 'png' ? 'png' : 'jpg';
        const buf = Buffer.from(m[2], 'base64');
        if (buf.length > MAX_IMAGE_BYTES) throw new AppError('The image is larger than 1.5 MB — please use a smaller one', 400);
        const size = imageSize(buf, type);
        if (!size || !size.width || !size.height) throw new AppError('Could not read that image — please save it again as PNG or JPG', 400);
        Object.assign(next, { image: m[2], image_type: type, width: size.width, height: size.height });
        // A large, wide image is a full letterhead banner; a logo — also a wide wordmark like "MEKA"
        // (256 × 76) — sits beside the company name (the user can change it)
        if (body.mode === undefined) next.mode = size.width / size.height >= 3 && size.width >= 900 ? 'banner' : 'logo';
    }
    next.updated_by = user?.full_name || user?.email || null;
    await pool.query(
        `INSERT INTO app_settings (k, v, updated_by, updated_at) VALUES ('letterhead', ?, ?, NOW())
         ON DUPLICATE KEY UPDATE v = VALUES(v), updated_by = VALUES(updated_by), updated_at = NOW()`,
        [JSON.stringify({ ...next, updated_at: undefined }), user?.id || null]);
    return getLetterhead();
}

/** For the page: the image as a data URL instead of raw base64. */
function forClient(lh) {
    return { ...lh, image: lh.image ? `data:image/${lh.image_type === 'png' ? 'png' : 'jpeg'};base64,${lh.image}` : null };
}

module.exports = { getLetterhead, saveLetterhead, forClient, ensureTable };
