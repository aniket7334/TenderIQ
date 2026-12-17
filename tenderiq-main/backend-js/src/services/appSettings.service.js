"use strict";
/**
 * Small on/off switches an admin sets in the app (17 Dec 2026), kept in app_settings so they survive restarts.
 *
 *   ocr_enabled — OCR for scanned tender PDFs (pdfOcr.service.js). Default: on, except on Render's free server
 *                 (RENDER is set there), where OCR is slow and heavy for 512 MB — an admin can turn it on to test.
 *
 * Read often (every scanned file), so the value is kept in memory and read from the database at most every 30 s.
 */
const { pool } = require('../db');

const DEFAULTS = { ocr_enabled: !process.env.RENDER };
const cache = new Map(); // key → { value, at }
const TTL_MS = 30 * 1000;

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

/** { value, updated_at, updated_by_name, is_default } */
async function getSwitch(key) {
    await ensureTable();
    const [[row]] = await pool.query(
        `SELECT s.v, s.updated_at, u.full_name AS updated_by_name
           FROM app_settings s LEFT JOIN users u ON u.id = s.updated_by WHERE s.k = ?`, [key]);
    const value = row && row.v != null ? row.v === 'true' : DEFAULTS[key];
    cache.set(key, { value, at: Date.now() });
    return { value: !!value, updated_at: row ? row.updated_at : null, updated_by_name: row ? row.updated_by_name : null, is_default: !row };
}

/** The switch's value, from memory when read in the last 30 s */
async function isOn(key) {
    const c = cache.get(key);
    if (c && Date.now() - c.at < TTL_MS) return c.value;
    try { return (await getSwitch(key)).value; } catch { return DEFAULTS[key]; }
}

/** The last value read (no database) — for code that cannot wait */
function isOnCached(key) {
    const c = cache.get(key);
    return c ? c.value : DEFAULTS[key];
}

async function setSwitch(key, value, user) {
    if (!(key in DEFAULTS)) throw new Error(`Unknown setting ${key}`);
    await ensureTable();
    await pool.query(
        `INSERT INTO app_settings (k, v, updated_by, updated_at) VALUES (?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE v = VALUES(v), updated_by = VALUES(updated_by), updated_at = NOW()`,
        [key, value ? 'true' : 'false', user ? user.id : null]);
    cache.set(key, { value: !!value, at: Date.now() });
    return getSwitch(key);
}

module.exports = { getSwitch, setSwitch, isOn, isOnCached, DEFAULTS };
