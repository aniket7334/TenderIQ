"use strict";
/**
 * Source health: tell the admins when a tender source stops working, and again when it recovers.
 *
 * Every scrape run reports here (scrapeTasks.scrapeSource). A run counts as failing when
 *   - it read nothing and the reader recorded an error (refused, timed out, HTTP 403, certificate …)
 *   - it threw an error, or
 *   - it read nothing, with no error, from a source that used to have tenders ("silent" failure:
 *     usually the website changed).
 * After FAIL_THRESHOLD failing runs in a row every active admin gets ONE in-app alert (bell +
 * Alerts page) naming the source and the problem in plain words. No repeats while it stays
 * broken; when a run works again they get a "working again" alert.
 * State per source lives in `source_health` (created here).
 */
const { v4: uuidv4 } = require('uuid');
const { pool } = require('../db');

const FAIL_THRESHOLD = 2; // one-off blips (a slow minute) don't alert anyone

let ready = null;
function ensureTable() {
    if (!ready) {
        ready = pool.query(`CREATE TABLE IF NOT EXISTS source_health (
            source_id VARCHAR(36) NOT NULL PRIMARY KEY,
            consecutive_failures INT NOT NULL DEFAULT 0,
            failing_since DATETIME NULL,
            last_error VARCHAR(500) NULL,
            last_ok_at DATETIME NULL,
            last_found INT NULL,
            notified_at DATETIME NULL,
            updated_at DATETIME NOT NULL
        )`).catch((e) => { ready = null; throw e; });
    }
    return ready;
}

/** The technical error → what happened, in plain words. */
function explain(error) {
    const e = String(error || '');
    // the portal's own notices: nothing to fix on our side, it comes back by itself
    if (/^MAINTENANCE:/.test(e)) return 'is under maintenance (the portal shows its own "Portal under maintenance" notice) — it will work again when the maintenance ends';
    if (/PORTAL DOWN/.test(e)) return 'is down on its side (it answers every page, even its home page, with "Problem in accessing the portal") — it will work again when the portal is back';
    if (/^STALE:/.test(e)) return `is read correctly, but the portal has stopped adding new tenders to it (${e.replace(/^STALE:\s*/, '').split(' — ')[0]}) — TenderIQ keeps reading it every run and adds new tenders as soon as they appear`;
    if (/^PORTAL_CHANGED:/.test(e) && /JavaScript app/i.test(e)) return 'moved to a new website built as a JavaScript app: its old tender pages and file links return only an empty page, and the new site loads its tenders from its own internal service, which TenderIQ does not use — it cannot be read until the portal offers a public list again';
    if (/^PORTAL_CHANGED:/.test(e)) return 'moved to a new website: its tender list now needs a CAPTCHA, which TenderIQ does not bypass — it cannot be read automatically until the portal offers a public list again';
    if (/Cloudflare/i.test(e)) return 'refuses automated readers (Cloudflare bot check)';
    if (/GeM relay unreachable/i.test(e)) return 'cannot be reached: the GeM relay (Vercel, Mumbai) does not answer — check that the Vercel site is up and GEM_PROXY_URL / GEM_PROXY_KEY match on Render and Vercel';
    if (/India relay unreachable/i.test(e)) return 'cannot be reached: the India relay (Vercel, Mumbai) does not answer — check that the Vercel site is up and GEM_PROXY_URL / GEM_PROXY_KEY match on Render and Vercel';
    if (/India relay could not reach/i.test(e)) return 'does not answer, even from the India relay in Mumbai — the portal is down or refuses the relay';
    if (/GeM relay could not reach GeM/i.test(e)) return 'cannot be reached even from the GeM relay in Mumbai — GeM is down or refuses the relay';
    if (/ECONNREFUSED/i.test(e)) return 'refused our connection — the website may be blocking servers outside India';
    if (/ECONNRESET|socket hang up|UND_ERR_SOCKET/i.test(e)) return 'dropped the connection (often bot protection on the website refusing our requests)';
    if (/ETIMEDOUT|ECONNABORTED|UND_ERR_CONNECT_TIMEOUT|timeout|TimeoutError|aborted/i.test(e)) return 'is not responding (the request timed out)';
    if (/ENOTFOUND|EAI_AGAIN/i.test(e)) return 'could not be found — its web address does not resolve';
    if (/CERT|SSL|TLS|LEAF_SIGNATURE|self.signed/i.test(e)) return 'has a security certificate problem, so the connection was refused';
    if (/\b(401|403)\b/.test(e)) return 'denied access (HTTP 403 — permission refused)';
    if (/\b429\b/.test(e)) return 'is limiting our requests (too many requests)';
    if (/\b404\b/.test(e)) return 'no longer has the page we read (HTTP 404) — the website may have changed';
    if (/\b5\d\d\b/.test(e)) return 'has a server error on its side';
    if (/^EMPTY:/.test(e)) return 'returned no tenders although it had some before — the website may have changed';
    return 'is not working';
}

/** A few words for the Sources table ("Portal under maintenance", "Site not responding" …). */
function shortLabel(error) {
    const e = String(error || '');
    if (/^MAINTENANCE:/.test(e)) return 'Portal under maintenance';
    if (/PORTAL DOWN/.test(e)) return 'Portal down on its side';
    if (/^STALE:/.test(e)) return 'List not updated by portal';
    if (/^PORTAL_CHANGED:/.test(e) && /JavaScript app/i.test(e)) return 'New website (no public list)';
    if (/^PORTAL_CHANGED:/.test(e)) return 'New website (CAPTCHA)';
    if (/Cloudflare/i.test(e)) return 'Blocked by bot check';
    if (/GeM relay/i.test(e)) return 'GeM relay problem';
    if (/India relay/i.test(e)) return 'India relay problem';
    if (/ECONNRESET|socket hang up|UND_ERR_SOCKET/i.test(e)) return 'Connection dropped';
    if (/ECONNREFUSED/i.test(e)) return 'Connection refused';
    if (/ETIMEDOUT|ECONNABORTED|timeout|aborted/i.test(e)) return 'Site not responding';
    if (/ENOTFOUND|EAI_AGAIN/i.test(e)) return 'Address not found';
    if (/CERT|SSL|TLS|LEAF_SIGNATURE/i.test(e)) return 'Certificate problem';
    if (/\b(401|403)\b/.test(e)) return 'Access denied';
    if (/\b429\b/.test(e)) return 'Too many requests';
    if (/\b404\b/.test(e)) return 'Page not found';
    if (/\b5\d\d\b/.test(e)) return 'Server error on its side';
    if (/^EMPTY:/.test(e)) return 'No tenders read';
    return 'Error';
}

/**
 * A system alert to the people who look after the sources. roles: who gets it — admins only by default (server
 * memory / restart); source alerts also go to managers and analysts, never to viewers (user's request, 14 Dec 2026:
 * viewers see only tender alerts).
 */
async function alertAdmins(type, message, roles = ['admin']) {
    const [admins] = await pool.query('SELECT id FROM users WHERE role IN (?) AND is_active = 1', [roles]);
    for (const a of admins) {
        await pool.execute(
            'INSERT INTO alerts (id, user_id, alert_type, message, tender_id, created_at) VALUES (?, ?, ?, ?, NULL, NOW())',
            [uuidv4(), a.id, type, message.slice(0, 1000)]);
    }
    return admins.length;
}

/**
 * Record one scrape run. source: { id, name }.
 * result: { found, error } — error is null when it worked.
 */
async function recordRun(source, { found = 0, error = null } = {}) {
    try {
        await ensureTable();
        const [[h]] = await pool.query('SELECT * FROM source_health WHERE source_id = ?', [source.id]);
        // Read nothing, no error, but it had tenders before → a silent failure
        if (!error && found === 0 && h && Number(h.last_found) > 0) error = `EMPTY: read 0 tenders (last good run read ${h.last_found})`;

        if (!error) {
            if (h && h.notified_at) {
                const since = h.failing_since ? new Date(h.failing_since).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) : 'earlier';
                await alertAdmins('source_recovered', `Source working again: ${source.name} — read ${found} tender${found === 1 ? '' : 's'} (it was not working since ${since} IST).`, SOURCE_ALERT_ROLES);
                console.log(`[Sources] ${source.name} is working again — admins told`);
            }
            await pool.query(
                `INSERT INTO source_health (source_id, consecutive_failures, failing_since, last_error, last_ok_at, last_found, notified_at, updated_at)
                 VALUES (?, 0, NULL, NULL, NOW(), ?, NULL, NOW())
                 ON DUPLICATE KEY UPDATE consecutive_failures = 0, failing_since = NULL, last_error = NULL, last_ok_at = NOW(),
                    last_found = VALUES(last_found), notified_at = NULL, updated_at = NOW()`,
                [source.id, found]);
            return;
        }

        const failures = (h ? Number(h.consecutive_failures) : 0) + 1;
        const err = String(error).slice(0, 500);
        await pool.query(
            `INSERT INTO source_health (source_id, consecutive_failures, failing_since, last_error, updated_at)
             VALUES (?, 1, NOW(), ?, NOW())
             ON DUPLICATE KEY UPDATE consecutive_failures = consecutive_failures + 1,
                failing_since = COALESCE(failing_since, NOW()), last_error = VALUES(last_error), updated_at = NOW()`,
            [source.id, err]);
        if (failures >= FAIL_THRESHOLD && !(h && h.notified_at)) {
            const plain = explain(err);
            const msg = /^STALE:/.test(err)
                ? `Source not updated: ${source.name} ${plain}. Tenders already listed are still kept up to date; you will be told when new ones appear again.`
                : `Source not working: ${source.name} ${plain}. ${failures} runs in a row failed — no new tenders from it until this is fixed. `
                + `Technical detail: ${err.replace(/^EMPTY:\s*/, '')}. TenderIQ keeps trying every hour and will tell you when it works again.`;
            const n = await alertAdmins('source_failed', msg, SOURCE_ALERT_ROLES);
            await pool.query('UPDATE source_health SET notified_at = NOW() WHERE source_id = ?', [source.id]);
            console.warn(`[Sources] ${source.name} not working (${err}) — ${n} admin(s) told`);
        }
    }
    catch (e) {
        console.error('[Sources] health check could not be recorded:', e.message);
    }
}

/** Health of every source, for the Sources page: { [source_id]: { failing, since, error, reason } } */
async function healthBySource() {
    await ensureTable();
    const [rows] = await pool.query('SELECT * FROM source_health');
    const out = {};
    for (const r of rows) {
        out[r.source_id] = {
            // a list the portal stopped updating: shown at once, as "Not updated", not "Not working"
            stale: /^STALE:/.test(r.last_error || ''),
            failing: Number(r.consecutive_failures) >= FAIL_THRESHOLD && !/^STALE:/.test(r.last_error || ''),
            failures: Number(r.consecutive_failures),
            since: r.failing_since, error: r.last_error, reason: r.last_error ? explain(r.last_error) : null,
            label: r.last_error ? shortLabel(r.last_error) : null,
            last_ok_at: r.last_ok_at,
        };
    }
    return out;
}

/**
 * Live (not stored) region portals — Europe's national portals, the Middle East, South / North
 * America, Southeast Asia — report each hourly read here, so a portal that stops working alerts
 * the admins the same way as a stored source. Their id is "live:<region>:<portal>".
 */
function recordLive(region, key, name, result) {
    return recordRun({ id: `live:${region}:${key}`.slice(0, 36), name: `${name} (live source)` }, result);
}

/** Who gets source alerts (not viewers). */
const SOURCE_ALERT_ROLES = ['admin', 'manager', 'analyst'];

/** Alert types shown as a pop-up (system problems, not tender news) — never to viewers. */
const SYSTEM_ALERT_TYPES = ['source_failed', 'source_recovered', 'memory_high', 'server_restarted'];

module.exports = { recordRun, recordLive, healthBySource, explain, ensureTable, alertAdmins, FAIL_THRESHOLD, SYSTEM_ALERT_TYPES, SOURCE_ALERT_ROLES };
