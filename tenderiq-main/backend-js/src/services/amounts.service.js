"use strict";
/**
 * EMD and estimated cost: only amounts the tender itself states (5 Dec 2026).
 *
 * Until now a tender with no stated value got a GUESS: EMD × 50, tender fee × 500, or any
 * "₹… / … lakh / … crore" found in the title (e.g. "DM water plant capacity 3 Lakhs" → ₹3,00,000).
 * Those are gone. Each amount now records where it came from:
 *   gem_bid_document — GeM's bid document (PDF) for that bid
 *   gem              — GeM's own bid listing
 *   portal           — the tender's portal: its labelled field (Tender value / EMD / Estimated cost)
 *   tender_text      — the tender's own text, only as "Estimated cost / value … ₹ amount"
 *   team             — typed in by someone in TenderIQ
 * No source → not stated by the tender → shown as "Not stated in the tender".
 */
const { pool } = require('../db');

const SOURCES = ['gem_bid_document', 'gem', 'portal', 'tender_text', 'team'];

let ready = null;
function ensureColumns() {
    if (!ready) {
        ready = (async () => {
            const [cols] = await pool.query(
                `SELECT COLUMN_NAME FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tenders'
                    AND COLUMN_NAME IN ('estimated_cost_source', 'emd_source')`);
            const have = new Set(cols.map((c) => c.COLUMN_NAME));
            if (!have.has('estimated_cost_source')) await pool.query('ALTER TABLE tenders ADD COLUMN estimated_cost_source VARCHAR(30) NULL');
            if (!have.has('emd_source')) await pool.query('ALTER TABLE tenders ADD COLUMN emd_source VARCHAR(30) NULL');
            await cleanUp();
        })().catch((e) => { ready = null; throw e; });
    }
    return ready;
}

const toNum = (s) => {
    const n = parseFloat(String(s).replace(/,/g, ''));
    return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * An estimated cost written in the tender's own text — only when it is labelled as one:
 * "Estimated cost: Rs. 12,50,000", "Estimated value ₹ 2.5 Crore", "Tender value INR 45 lakh".
 * A bare "3 Lakhs" (capacity, quantity) is never read as money.
 */
function costFromText(text) {
    if (!text) return null;
    const m = String(text).match(/(?:estimated\s*(?:project\s*)?(?:cost|value)|tender\s*value|contract\s*value|project\s*cost)\s*(?:of|is|:|-|=)?\s*(?:rs\.?|inr|₹)\s*([\d,]+(?:\.\d+)?)\s*(crores?|cr\.?|lakhs?|lacs?)?/i);
    if (!m) return null;
    let n = toNum(m[1]);
    if (!n) return null;
    const unit = (m[2] || '').toLowerCase();
    if (/^cr/.test(unit)) n *= 1e7;
    else if (/^la/.test(unit)) n *= 1e5;
    return n >= 1000 ? Math.round(n * 100) / 100 : null;
}

/** Where a portal reader's amount came from: GeM's listing, or the portal's labelled field. */
const sourceFor = (sourceName) => (/^gem$/i.test(String(sourceName || '').trim()) ? 'gem' : 'portal');

/* ------------------------------------------------------------------ */
/*  One-time clean-up of stored amounts                                */
/* ------------------------------------------------------------------ */

// The old, loose text reader — only to recognise amounts it produced
function oldLooseTextCost(text) {
    if (!text) return null;
    const cr = text.match(/(?:rs\.?|inr|₹)?\s*([\d,.]+)\s*(?:crore|cr)\b/i);
    if (cr) { const n = parseFloat(cr[1].replace(/,/g, '')); if (!isNaN(n) && n > 0) return n * 10000000; }
    const lk = text.match(/(?:rs\.?|inr|₹)?\s*([\d,.]+)\s*(?:lakh|lac|lakhs)\b/i);
    if (lk) { const n = parseFloat(lk[1].replace(/,/g, '')); if (!isNaN(n) && n > 0) return n * 100000; }
    const cu = text.match(/(?:rs\.?|inr|₹)\s*([\d,]+(?:\.\d{1,2})?)/i);
    if (cu) { const n = parseFloat(cu[1].replace(/,/g, '')); if (!isNaN(n) && n >= 10000) return n; }
    const lb = text.match(/(?:estimated\s*(?:cost|value)|tender\s*value|contract\s*value)[\s:]*(?:rs\.?|inr|₹)?\s*([\d,]+(?:\.\d{1,2})?)/i);
    if (lb) { const n = parseFloat(lb[1].replace(/,/g, '')); if (!isNaN(n) && n >= 1000) return n; }
    return null;
}

/**
 * Once (app_migrations 'amounts_only_from_tender_2026_12_05'):
 *  1. GeM bid document values become the tender's EMD / estimated cost (source gem_bid_document).
 *  2. Guessed costs are removed: EMD × 50 or fee × 500 (not from a bid document), and costs the old
 *     loose text reader took from the title unless the text labels them as the estimated cost.
 *  3. Remaining amounts are labelled with where they came from (GeM listing / the portal's field).
 */
async function cleanUp() {
    const ID = 'amounts_only_from_tender_2026_12_05';
    await pool.query(`CREATE TABLE IF NOT EXISTS app_migrations (
        id VARCHAR(64) NOT NULL PRIMARY KEY, applied_at DATETIME NOT NULL, note VARCHAR(255) NULL
    )`);
    const [[done]] = await pool.query('SELECT id FROM app_migrations WHERE id = ?', [ID]);
    if (done) return;

    // 1. GeM bid document
    const [doc1] = await pool.query(
        `UPDATE tenders SET estimated_project_cost = CAST(JSON_UNQUOTE(JSON_EXTRACT(doc_details, '$.estimated_value')) AS DECIMAL(18,2)),
                estimated_cost_source = 'gem_bid_document'
          WHERE doc_details IS NOT NULL AND JSON_EXTRACT(doc_details, '$.estimated_value') IS NOT NULL
            AND CAST(JSON_UNQUOTE(JSON_EXTRACT(doc_details, '$.estimated_value')) AS DECIMAL(18,2)) > 0`);
    const [doc2] = await pool.query(
        `UPDATE tenders SET emd_amount = CAST(JSON_UNQUOTE(JSON_EXTRACT(doc_details, '$.emd_amount')) AS DECIMAL(18,2)),
                emd_source = 'gem_bid_document'
          WHERE doc_details IS NOT NULL AND JSON_EXTRACT(doc_details, '$.emd_amount') IS NOT NULL
            AND CAST(JSON_UNQUOTE(JSON_EXTRACT(doc_details, '$.emd_amount')) AS DECIMAL(18,2)) > 0`);

    // 2a. Formula guesses
    const [guess] = await pool.query(
        `UPDATE tenders SET estimated_project_cost = NULL
          WHERE estimated_cost_source IS NULL AND estimated_project_cost > 0
            AND ((emd_amount > 0 AND ABS(estimated_project_cost - emd_amount * 50) < 1)
              OR (tender_fee > 0 AND ABS(estimated_project_cost - tender_fee * 500) < 1))`);

    // 2b. Loose text guesses; 3. label the rest
    const [rows] = await pool.query(
        `SELECT t.id, t.title, t.name_of_work, t.scope_of_work, t.estimated_project_cost, t.emd_amount,
                t.estimated_cost_source, t.emd_source, s.adapter_type
           FROM tenders t LEFT JOIN tender_sources s ON s.id = t.source_id
          WHERE (t.estimated_project_cost > 0 AND t.estimated_cost_source IS NULL)
             OR (t.emd_amount > 0 AND t.emd_source IS NULL)`);
    let textRemoved = 0, textKept = 0, labelled = 0;
    for (const r of rows) {
        const src = r.adapter_type === 'gem' ? 'gem' : 'portal';
        if (Number(r.estimated_project_cost) > 0 && !r.estimated_cost_source) {
            const text = [r.title, r.name_of_work, r.scope_of_work].filter(Boolean).join(' ');
            const cost = Number(r.estimated_project_cost);
            const loose = oldLooseTextCost(text);
            if (loose && Math.abs(loose - cost) < 1) {
                const strict = costFromText(text);
                if (strict && Math.abs(strict - cost) < 1) {
                    await pool.query("UPDATE tenders SET estimated_cost_source = 'tender_text' WHERE id = ?", [r.id]); textKept++;
                } else {
                    await pool.query('UPDATE tenders SET estimated_project_cost = NULL WHERE id = ?', [r.id]); textRemoved++;
                }
            } else {
                await pool.query('UPDATE tenders SET estimated_cost_source = ? WHERE id = ?', [src, r.id]); labelled++;
            }
        }
        if (Number(r.emd_amount) > 0 && !r.emd_source) {
            await pool.query('UPDATE tenders SET emd_source = ? WHERE id = ?', [src, r.id]);
        }
    }
    const note = `bid doc ${doc1.affectedRows}/${doc2.affectedRows}; guesses removed ${guess.affectedRows}; text removed ${textRemoved}, kept ${textKept}; labelled ${labelled}`;
    await pool.query('INSERT INTO app_migrations (id, applied_at, note) VALUES (?, NOW(), ?)', [ID, note.slice(0, 255)]);
    console.log(`[Amounts] Only amounts stated by the tender: ${note}`);
}

module.exports = { ensureColumns, costFromText, sourceFor, SOURCES };
