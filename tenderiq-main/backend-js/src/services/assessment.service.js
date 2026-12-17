"use strict";
/**
 * Tender Assessment Sheet (4 Dec 2026).
 *
 * One sheet per tender: tender details, value and commercial terms, key dates, scope of work,
 * qualification criteria and the bid team's decision. Opening a tender's assessment fills every
 * field it can from the tender (its row, the GeM bid document's doc_details, its documents and
 * source); the rest are left for the bid team. Saved values are kept per field, so an
 * auto-filled value the team corrected stays corrected. Downloads: Word (.docx, built here with
 * the `docx` package) and PDF (the page's print view, saved as PDF by the browser).
 */
const { v4: uuidv4 } = require('uuid');
const { pool } = require('../db');
const { AppError } = require('../middleware/errorHandler');

/* ------------------------------------------------------------------ */
/*  Fields (the sheet's layout; the page and the Word file both use it) */
/* ------------------------------------------------------------------ */

// Laid out like the company's own Tender Note (7 Dec 2026): a title block, the key-facts table, then
// Part A scope of work, Part B qualification criteria, Part C commercial mechanism, and the bid
// team's decision. [key, label, kind ('short' | 'long' | 'text'), optional]. Optional fields are
// not shaded "To be filled" and are left out of the Word / PDF when empty.
const SECTIONS = [
    { key: 'title', title: 'Title of the note', fields: [
        ['name_of_work', 'Name of work (the title)', 'long'],
        ['subtitle', 'Sub-title — site / channel / location', 'short', true],
        ['authority_short', 'Authority (under the title)'],
        ['summary', 'One-line summary (tender type · period · place)', 'short', true],
    ] },
    { key: 'facts', title: 'Key facts', fields: [
        ['ref_no', 'Tender Ref. No.'], ['authority', 'Authority', 'long'], ['contacts', 'Contacts', 'long'],
        ['estimated_value', 'Estimated Value', 'long'], ['contract_period', 'Period of contract', 'long'],
        ['volume_norms', 'Annual volume norm', 'long', true], ['emd', 'EMD', 'long'], ['bid_type', 'Bidding', 'long'],
        ['portal', 'Portals', 'long'], ['prebid_queries', 'Pre-bid queries', 'short', true], ['prebid', 'Pre-Bid Meeting', 'long', true],
        ['bid_submission', 'Bid submission', 'long'], ['bid_opening', 'Techno-Commercial Bid opening'], ['document', 'Document', 'long'],
        // more facts — printed only when filled
        ['annual_value', 'Annual value', 'short', true], ['tender_fee', 'Tender fee', 'short', true],
        ['performance_guarantee', 'Performance guarantee', 'short', true], ['offer_validity', 'Offer validity', 'short', true],
        ['relaxations', 'MSE / Startup relaxation', 'short', true], ['location', 'Location', 'short', true],
    ] },
    { key: 'scope', title: 'PART A — SCOPE OF WORK', fields: [
        ['scope_source', 'Source', 'short', true], ['scope', 'Scope of work', 'text'],
        ['site_conditions', 'Site conditions', 'text', true],
    ] },
    // Sorted like the note (8 Dec 2026): each part has its own field, printed under its own sub-heading
    { key: 'qualification', title: 'PART B — QUALIFICATION CRITERIA', fields: [
        // Like the note (8 Dec 2026): a basis line above B1; B3 = turnover + other conditions, one point per
        // clause; B4 equipment as a Ref. | Requirement table; B5 technical evaluation; B6 availability.
        // A first line "Clause 2.2" is printed in the sub-heading ("B2. Similar work experience — Clause 2.2").
        ['qual_basis', 'Basis of the criteria — printed in bold above B1', 'long', true],
        ['qual_consortium', 'B1. Consortium / joint venture', 'long', true],
        ['qual_experience', 'B2. Similar work experience', 'text'],
        ['qual_turnover', 'B3. Turnover and other conditions — turnover', 'long'],
        ['qual_other', 'B3. Turnover and other conditions — net worth, registrations, licences, debarment', 'text', true],
        ['qual_equipment', 'B4. Equipment / specification', 'text', true],
        ['qual_evaluation', 'B5. Technical evaluation', 'text', true],
        ['qual_availability', 'B6. Availability and substitution', 'text', true],
        ['qualification', 'Full criteria text from the tender (printed only when B1–B6 are empty)', 'text', true],
    ] },
    { key: 'commercial', title: 'PART C — COMMERCIAL MECHANISM', fields: [
        ['comm_penalty', 'C1. Liquidated damages / incentive / disincentive', 'text', true],
        ['comm_compensation', 'C2. Compensation', 'text', true],
        ['comm_payment', 'C3. Payment terms', 'text', true],
        ['comm_price', 'C4. Price variation', 'text', true],
        ['comm_security', 'C5. Performance security / defect liability', 'text', true],
        ['comm_value_check', 'C6. Verification of the estimated value', 'text', true],
        ['commercial', 'Other commercial terms (printed only when C1–C6 are empty)', 'text', true],
    ] },
    // (Part D "Our assessment" was removed on 8 Dec 2026 — the company's note has no such part)
];
const FIELD_KEYS = new Set([...SECTIONS.flatMap((s) => s.fields.map((f) => f[0])), 'company', 'sheet_no', 'prepared_on', 'scope_layout']);

/* ------------------------------------------------------------------ */
/*  Auto-fill                                                          */
/* ------------------------------------------------------------------ */

const inr = (n) => (n == null || n === '' || !Number.isFinite(Number(n)) ? null : `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`);
const money = (n, cur) => (n == null || n === '' ? null : (!cur || cur === 'INR' ? inr(n) : `${cur} ${Number(n).toLocaleString('en-US')}`));
/** A short fingerprint of a text (spaces ignored) — to tell "still the tender's own text" from "typed". */
const fingerprint = (s) => require('crypto').createHash('sha1').update(String(s ?? '').replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 16);

const fmtDate = (d, withTime) => {
    if (!d) return null;
    const x = new Date(d);
    if (Number.isNaN(x.getTime())) return null;
    const day = x.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
    const t = x.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true });
    return withTime && t !== '12:00 am' ? `${day}, ${t.toUpperCase()}` : day;
};
/** GeM's own "11-12-2026 18:00:00" (Indian time) → "11 Dec 2026, 6:00 PM" */
function gemDate(text) {
    const m = String(text || '').match(/^(\d{2})-(\d{2})-(\d{4})\s+(\d{1,2}):(\d{2})/);
    if (!m) return null;
    const d = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1], +m[4] - 5, +m[5] - 30));
    return fmtDate(d, true);
}
const titleCase0 = (s) => String(s || '').replace(/\w\S*/g, (w) => (w.length <= 3 && w === w.toUpperCase() ? w : w[0].toUpperCase() + w.slice(1).toLowerCase()));
/** GeM organisation names: "Bharat Sanchar Nigam Limited Portal(bsnl)" → "Bharat Sanchar Nigam Limited (BSNL)" */
const orgCase = (s) => titleCase0(s)
    .replace(/\s*Portal\s*(?=\()/gi, ' ')
    .replace(/\(([^)]+)\)/g, (m, x) => `(${x.toUpperCase()})`)
    .replace(/\b(Of|And)\b/g, (w) => w.toLowerCase())
    .replace(/\bBsnl\b/g, 'BSNL');

/** "4 Month(s)" / "2 Year(s)" / "90 Days" → months */
function contractMonths(text) {
    const m = String(text || '').match(/(\d+(?:\.\d+)?)\s*(year|month|week|day)/i);
    if (!m) return null;
    const n = parseFloat(m[1]);
    const unit = m[2].toLowerCase();
    return unit === 'year' ? n * 12 : unit === 'month' ? n : unit === 'week' ? n / 4.345 : n / 30.44;
}

async function loadTender(tenderId) {
    const [rows] = await pool.execute(
        `SELECT t.*, s.name AS source_name, s.adapter_type
           FROM tenders t LEFT JOIN tender_sources s ON s.id = t.source_id WHERE t.id = ?`,
        [tenderId]
    );
    if (!rows[0]) throw new AppError('Tender not found', 404);
    const t = rows[0];
    const d = typeof t.doc_details === 'string' ? JSON.parse(t.doc_details || '{}') : (t.doc_details || {});
    const [docs] = await pool.execute('SELECT file_name FROM tender_documents WHERE tender_id = ? ORDER BY is_primary DESC, created_at ASC', [tenderId]);
    return { t, d, docs: docs.map((x) => x.file_name).filter(Boolean) };
}

/** Every field the tender can fill; null where it has nothing. */
function autoValues({ t, d, docs }) {
    const isGem = t.adapter_type === 'gem';
    const isRA = /^GEM\/[^/]+\/R\//i.test(t.reference_no || '');
    // Closing date extended after the bid document (GeM keeps Indian time in the row as it is):
    // { now: the current closing date, was: what the bid document said }
    const extended = (() => {
        const m = String(d.bid_end || '').match(/^(\d{2})-(\d{2})-(\d{4})\s+(\d{1,2}):(\d{2})/);
        if (!isGem || !m || !t.submission_end_date) return null;
        const docEnd = Date.UTC(+m[3], +m[2] - 1, +m[1], +m[4], +m[5]);
        const rowEnd = new Date(t.submission_end_date).getTime();
        if (!(rowEnd > docEnd + 60000)) return null;
        const wall = new Date(rowEnd);
        const day = wall.toLocaleDateString('en-GB', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' });
        const time = wall.toLocaleTimeString('en-GB', { timeZone: 'UTC', hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase();
        return { now: `${day}, ${time}`, was: gemDate(d.bid_end) };
    })();
    const host = (() => { try { return new URL(t.source_url).hostname.replace(/^www\./, ''); } catch { return null; } })();
    const authority = isGem && (d.organisation || d.office)
        ? [orgCase([d.organisation, d.office].filter(Boolean).join(' — ')), orgCase([d.department, d.ministry].filter(Boolean).join(', '))].filter(Boolean).join('\n')
        : [t.client_name, t.issued_by && t.issued_by !== t.client_name ? t.issued_by : null].filter(Boolean).join('\n') || null;
    const estimated = d.estimated_value || t.estimated_project_cost;
    const months = contractMonths(d.contract_period);
    const annual = estimated && months ? Math.round(Number(estimated) * 12 / months) : null;
    const emd = d.emd_amount || t.emd_amount;

    // Until the tender's PDF has been read (scopeExtract.service.js): its short description
    const scopeLines = [t.scope_of_work || t.name_of_work || t.title];
    if (t.deliverables) scopeLines.push(t.deliverables);
    if (d.item_category && !String(scopeLines[0] || '').includes(d.item_category.slice(0, 40))) scopeLines.push(`Items: ${d.item_category}`);
    if (d.total_quantity) scopeLines.push(`Total quantity: ${d.total_quantity}`);
    if (t.technical_requirements) scopeLines.push(`Technical requirements: ${t.technical_requirements}`);

    const qual = [];
    if (d.min_turnover) qual.push(`Minimum average annual turnover: ${d.min_turnover}`);
    if (d.oem_turnover) qual.push(`OEM average turnover: ${d.oem_turnover}`);
    if (d.experience_years) qual.push(`Experience: ${d.experience_years}`);
    if (d.past_performance) qual.push(`Past performance: ${d.past_performance} of the bid quantity`);
    if (t.financial_criteria) qual.push(`Financial: ${t.financial_criteria}`);
    if (t.experience_criteria) qual.push(`Experience: ${t.experience_criteria}`);
    if (Array.isArray(d.required_documents) && d.required_documents.length) {
        qual.push('Documents the bidder must submit:', ...d.required_documents.map((x) => `• ${x}`));
    }

    return {
        ref_no: t.reference_no || null,
        name_of_work: t.name_of_work || t.title || null,
        authority,
        // GeM's bid document: the buyer's and the grievance officer's official e-mail addresses (15 Dec 2026)
        contacts: d.contacts || null,
        // GeM: the delivery address(es) from the bid document's consignee table, with the state
        location: Array.isArray(d.consignees) && d.consignees.length
            ? d.consignees.slice(0, 4).map((c) => [c.address, c.state, c.pin].filter(Boolean).join(', ')).join('\n') + (d.consignees.length > 4 ? `\n… and ${d.consignees.length - 4} more delivery addresses` : '')
            : ([t.location, t.state].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i && v !== 'India').join(', ') || null),
        portal: [t.source_name, host].filter(Boolean).join(' — ') || null,
        bid_type: isRA ? 'Reverse auction (qualified sellers only)'
            : ([d.bid_type, d.evaluation_method,
                d.ra_enabled === 'Yes' ? `Reverse auction after the bid${d.ra_rule ? ` (${d.ra_rule})` : ''}` : d.ra_enabled === 'No' ? 'No reverse auction' : null,
            ].filter(Boolean).join(' · ') || null),
        estimated_value: money(estimated, t.estimated_cost_currency),
        contract_period: d.contract_period ? d.contract_period.replace(/\(s\)/g, 's')
            : (d.delivery_days ? `Delivery within ${d.delivery_days} days (bid document's consignee table)` : null),
        annual_value: annual ? `${inr(annual)} per year (worked out from the estimated value and contract period)` : null,
        volume_norms: null,
        emd: emd ? [money(emd, t.emd_currency), d.emd_bank ? titleCase0(d.emd_bank) : null].filter(Boolean).join(' — ')
            : Array.isArray(d.emd_schedules) && d.emd_schedules.length
                ? `${d.emd_schedules.map((x) => `Schedule ${x.schedule}: ${inr(x.amount)}`).join('; ')}${d.emd_bank ? ` — ${titleCase0(d.emd_bank)}` : ''}`
                : (d.emd_required === 'No' ? 'Not required (GeM bid document: EMD — Required: No)' : null),
        tender_fee: t.tender_fee ? money(t.tender_fee, t.tender_fee_currency) : (isGem ? 'Not applicable on GeM' : null),
        performance_guarantee: d.epbg_percent ? `${d.epbg_percent}%${d.epbg_months ? ` for ${d.epbg_months} months` : ''}`
            : (d.epbg_required === 'No' ? 'Not required (GeM bid document: ePBG — Required: No)' : null),
        offer_validity: d.offer_validity ? String(d.offer_validity).replace(/\((Days?)\)/i, 'days').trim() : null,
        relaxations: d.mse_relaxation || d.startup_relaxation ? `MSE: ${d.mse_relaxation || '-'} / Startup: ${d.startup_relaxation || '-'}` : null,
        // GeM's bid document states the times itself (Indian time); prefer those
        // …unless the closing date was extended after the bid document was published (corrigendum):
        // then the tender's current closing date is shown, with the bid document's original date
        bid_submission: (() => {
            const from = gemDate(d.bid_start) || fmtDate(t.issue_date);
            const to = extended ? `${extended.now} (extended — the bid document said ${extended.was})` : (gemDate(d.bid_end) || fmtDate(t.submission_end_date, true));
            return to ? (from ? `${from} to ${to}` : `Up to ${to}`) : null;
        })(),
        bid_opening: extended
            ? `After the extended closing date (${extended.now}) — the bid document's ${gemDate(d.bid_opening) || 'opening date'} no longer applies; check the new opening time on ${isGem ? 'GeM' : 'the portal'}`
            : (gemDate(d.bid_opening) || fmtDate(t.opening_date, true)),
        prebid: fmtDate(t.clarification_date, true),
        prebid_queries: null,
        // Title block (the note's first lines)
        subtitle: null,
        authority_short: isGem && d.organisation ? orgCase(d.organisation) : ([t.client_name, t.location].filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join(', ') || null),
        summary: [
            isRA ? 'Reverse auction' : (d.bid_type || (isGem ? 'GeM bid' : 'Open tender')),
            d.contract_period ? d.contract_period.replace(/\(s\)/g, 's') : null,
            [t.location, t.state].filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join(', ') || null,
        ].filter(Boolean).join(' · ') || null,
        // The tender's files, by name
        document: docs.length ? `${docs.length} file${docs.length === 1 ? '' : 's'} — ${docs.slice(0, 8).join(' · ')}${docs.length > 8 ? ' …' : ''}` : null,
        commercial: null,
        scope_source: null,
        scope: scopeLines.filter(Boolean).join('\n'),
        qualification: qual.length ? qual.join('\n') : null,
        // Part B sorted (8 Dec 2026): GeM's bid document states turnover, years of experience and documents
        qual_turnover: d.min_turnover || d.oem_turnover
            ? [d.min_turnover ? `Minimum average annual turnover: ${d.min_turnover}` : null, d.oem_turnover ? `OEM average annual turnover: ${d.oem_turnover}` : null].filter(Boolean).join('\n')
            : (t.financial_criteria || null),
        qual_experience: d.experience_years || d.past_performance
            ? [d.experience_years ? `Years of past experience required: ${d.experience_years}` : null,
                d.past_performance ? `Past performance: ${d.past_performance} of the bid quantity supplied before (GeM's past performance clause)` : null].filter(Boolean).join('\n')
            : (t.experience_criteria || null),
        qual_other: [
            Array.isArray(d.required_documents) && d.required_documents.length ? ['Documents the bidder must submit:', ...d.required_documents.map((x) => `• ${x}`)].join('\n') : null,
            d.mse_preference || d.mii_preference ? `Purchase preference — MSE: ${d.mse_preference || '-'} / Make in India (MII): ${d.mii_preference || '-'}` : null,
        ].filter(Boolean).join('\n') || null,
        qual_consortium: null, qual_equipment: null, qual_evaluation: null, qual_basis: null, qual_availability: null,
        comm_penalty: null, comm_compensation: null, comm_payment: d.payment_terms || null, comm_price: null, comm_security: null, comm_value_check: null,
        site_conditions: null,
        eligible: null, risks: null, recommendation: null, prepared_by: null, reviewed_by: null,
    };
}

/* ------------------------------------------------------------------ */
/*  Storage                                                            */
/* ------------------------------------------------------------------ */

let ready = null;
function ensureTable() {
    if (!ready) {
        ready = pool.query(`CREATE TABLE IF NOT EXISTS tender_assessments (
            id VARCHAR(36) NOT NULL PRIMARY KEY,
            tender_id VARCHAR(36) NOT NULL,
            sheet_no VARCHAR(40) NOT NULL,
            data_json LONGTEXT NULL,
            status VARCHAR(20) NOT NULL DEFAULT 'draft',
            version INT NOT NULL DEFAULT 1,
            created_by VARCHAR(36) NULL,
            updated_by VARCHAR(36) NULL,
            created_at DATETIME NOT NULL,
            updated_at DATETIME NOT NULL,
            UNIQUE KEY uq_assessment_tender (tender_id)
        )`).catch((e) => { ready = null; throw e; });
    }
    return ready;
}

async function savedRow(tenderId) {
    await ensureTable();
    const [rows] = await pool.execute(
        `SELECT a.*, cu.full_name AS created_by_name, uu.full_name AS updated_by_name
           FROM tender_assessments a
           LEFT JOIN users cu ON cu.id = a.created_by LEFT JOIN users uu ON uu.id = a.updated_by
          WHERE a.tender_id = ?`,
        [tenderId]
    );
    return rows[0] || null;
}

/** The sheet for a tender: auto values, saved values, and the merged values to show. */
async function getAssessment(tenderId) {
    const src = await loadTender(tenderId);
    // GeM reverse auction: EMD, value, opening date, validity, ePBG from the original bid document (the same
    // tender before the auction — read by tenderReader.service.js); what the RA document states comes first
    const early = await require('./tenderReader.service').cachedReading(tenderId).catch(() => null);
    if (early && early.gem_original) src.d = { ...early.gem_original, ...src.d };
    const auto = autoValues(src);
    // Scope of work word for word from the tender's own PDF, when it has been read (scopeExtract.service.js)
    const scopeSource = await require('./scopeExtract.service').cachedScope(tenderId).catch(() => null);
    if (scopeSource && scopeSource.status === 'found' && scopeSource.text) {
        auto.scope = scopeSource.text;
        auto.scope_source = scopeSource.from_boq
            ? `The tender's “${scopeSource.file_name}” — its bill of quantities (the items of work; the documents have no scope-of-work section)`
            : scopeSource.name_of_work
            ? `The tender's “${scopeSource.file_name}” — its “${scopeSource.heading}” box (the documents have no scope-of-work section; this is all they say about the work)`
            : scopeSource.from_notice
            ? `The tender's “${scopeSource.file_name}” — its own words on what is tendered (the documents have no scope-of-work section, e.g. a lease, charter or expression of interest)${scopeSource.ocr ? ' — read by OCR from a scanned page' : ''}`
            : scopeSource.from_bid_document
            ? "GeM's bid document — its items, quantities and technical specifications (the bid has no separate scope of work)"
            : scopeSource.whole_file
                ? `The tender's “${scopeSource.file_name}” PDF — the whole file (it is the scope; it has no scope heading)${scopeSource.truncated ? ', first part' : ''}${scopeSource.ocr ? ' — read by OCR from a scanned page: check names and figures against the PDF' : ''}`
                : `The tender's “${scopeSource.file_name}” PDF${scopeSource.heading ? `, section “${scopeSource.heading.replace(/[:\s]+$/, '')}”` : ''}${scopeSource.truncated ? ' (first part — the full scope continues in that file)' : ''}${scopeSource.ocr ? ' — read by OCR from a scanned page: check names and figures against the PDF' : ''}`;
    } else if (scopeSource && scopeSource.status) {
        // The files were tried and no scope came out of them: the listing's title (or a piece of it,
        // "…Power Substa") is not a scope of work — the field stays empty and says why (scope_note)
        const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        const sc = norm(auto.scope);
        const titles = [src.t.title, src.t.name_of_work].map(norm).filter(Boolean);
        // (also the listing's short labels — "Type: NIT, E-tender" — anything under 200 characters)
        if (!sc || sc.length < 200 || titles.some((tt) => tt.includes(sc) || sc.includes(tt))) auto.scope = '';
    }
    // Everything else the tender's own documents state (tenderReader.service.js): key facts and Parts B / C
    const reading = await require('./tenderReader.service').cachedReading(tenderId).catch(() => null);
    if (reading) applyReading(auto, reading, src);
    auto.comm_value_check = valueCheck(auto, src);
    const row = await savedRow(tenderId);
    const saved = row && row.data_json ? JSON.parse(row.data_json) : {};
    // Sheets saved before 7 Dec 2026 had "Published" and "Bid submission deadline"
    if (!('bid_submission' in saved) && (saved.bid_deadline || saved.published)) {
        saved.bid_submission = saved.bid_deadline ? (saved.published ? `${saved.published} to ${saved.bid_deadline}` : `Up to ${saved.bid_deadline}`) : saved.published;
    }
    // …and kept the PDF's name at the end of the scope text; it is a field of its own now
    if (typeof saved.scope === 'string') saved.scope = saved.scope.replace(/\n*\(Word for word from the tender's “[^”]*” PDF[^)]*\.\)\s*$/, '');
    const year = new Date().getFullYear();
    const values = {
        company: saved.company ?? '',
        sheet_no: row ? row.sheet_no : null,
        prepared_on: saved.prepared_on ?? fmtDate(new Date()),
        // Part A in the Word / PDF is always the full text table (8 Dec 2026: the other layouts were removed)
        scope_layout: 'full',
    };
    // A field saved empty takes what the tender's documents say (read later than the sheet was saved);
    // anything the person typed stays as typed
    const blank = (x) => x == null || !String(x).trim();
    // A field saved with the tender's own text (not typed) follows a newer reading of the tender
    const fromTender = saved._auto_fp || {};
    for (const s of SECTIONS) {
        for (const [k] of s.fields) {
            // (an old automatic scope saved before 8 Dec — the tender's title plus "Tender files: …", not a scope —
            // gives way to the scope now read from the tender, in sheets saved earlier too; 14 Dec 2026)
            const oldTitleScope = k === 'scope' && !blank(saved[k]) && !blank(auto[k]) && /\nTender files:\s/.test(saved[k])
                && String(saved[k]).split('\n').filter((l) => l.trim()).length <= 3;
            const keepSaved = k in saved && !blank(saved[k]) && !oldTitleScope
                && !(fromTender[k] && fromTender[k] === fingerprint(saved[k]) && !blank(auto[k]) && fingerprint(auto[k]) !== fromTender[k]);
            values[k] = keepSaved ? saved[k] : (auto[k] ?? '');
        }
    }
    // The tender PDF's page footers ("27 | P a g e", "Page 3 of 90") are never printed — also in sheets saved earlier
    const { PAGE_FOOTER } = require('./scopeExtract.service');
    const running = new Set(((reading && reading.running_lines) || []).map((x) => x.replace(/\s+/g, ' ').trim()));
    for (const k of Object.keys(values)) {
        if (typeof values[k] === 'string' && values[k].includes('\n')) {
            const ls = values[k].split('\n');
            const kept = ls.filter((l) => !PAGE_FOOTER.test(l) && !running.has(l.replace(/\s+/g, ' ').trim()));
            if (kept.length === ls.length) continue;
            // a sentence the page break cut in two ("… requirements as" / "desired by …") is joined again
            values[k] = kept.join('\n').replace(/\n{3,}/g, '\n\n').replace(/([a-z,])\n+(?=[a-z])/g, '$1 ');
        }
    }
    return {
        tender_id: tenderId,
        exists: !!row,
        sheet_no: row ? row.sheet_no : `TA-${year}-new`,
        status: row ? row.status : 'draft',
        version: row ? row.version : 0,
        updated_at: row ? row.updated_at : null,
        updated_by: row ? row.updated_by_name : null,
        created_by: row ? row.created_by_name : null,
        sections: SECTIONS.map((s) => ({ key: s.key, title: s.title, fields: s.fields.map(([key, label, kind, optional]) => ({ key, label, kind: kind || 'short', optional: !!optional, auto: auto[key] ?? null })) })),
        values,
        source: { name: src.t.source_name, reference_no: src.t.reference_no, title: src.t.title },
        // Where section D came from: status found | scanned | not_found | no_pdf | unreachable (null = not read yet)
        scope_source: scopeSource ? { ...scopeSource, text: undefined } : null,
        // Why the scope of work could not be read from the tender — shown in the field on the page and
        // printed in its place in the Word / PDF instead of a bare "To be filled" (8 Dec 2026)
        scope_note: scopeNote(scopeSource, reading),
        // Which of the tender's files were read, and which file each fact came from
        reading: reading ? { read_at: reading.read_at, files: reading.files, scanned: reading.scanned, fact_source: reading.fact_source } : null,
    };
}

async function saveAssessment(tenderId, body, user) {
    await loadTender(tenderId); // 404 if missing
    const clean = {};
    for (const [k, v] of Object.entries(body?.values || {})) {
        if (FIELD_KEYS.has(k) && k !== 'sheet_no') clean[k] = String(v ?? '').slice(0, 20000);
    }
    const status = ['draft', 'final'].includes(body?.status) ? body.status : undefined;
    // Which fields still hold the tender's own text as read (not typed by a person): when the
    // tender is read again later, those fields follow the new reading (getAssessment)
    const current = await getAssessment(tenderId);
    const autoNow = Object.fromEntries(current.sections.flatMap((s) => s.fields.map((f) => [f.key, f.auto])));
    clean._auto_fp = {};
    for (const [k, v] of Object.entries(clean)) {
        if (k !== '_auto_fp' && v.trim() && autoNow[k] != null && fingerprint(v) === fingerprint(autoNow[k])) clean._auto_fp[k] = fingerprint(v);
    }
    const row = await savedRow(tenderId);
    const now = new Date();
    if (!row) {
        const [[c]] = await pool.query('SELECT COUNT(*) AS n FROM tender_assessments WHERE YEAR(created_at) = ?', [now.getFullYear()]);
        const sheetNo = `TA-${now.getFullYear()}-${String(Number(c.n) + 1).padStart(3, '0')}`;
        await pool.execute(
            `INSERT INTO tender_assessments (id, tender_id, sheet_no, data_json, status, version, created_by, updated_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
            [uuidv4(), tenderId, sheetNo, JSON.stringify(clean), status || 'draft', user?.id || null, user?.id || null, now, now]
        );
    } else {
        await pool.execute(
            'UPDATE tender_assessments SET data_json = ?, status = COALESCE(?, status), version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?',
            [JSON.stringify(clean), status || null, user?.id || null, now, row.id]
        );
    }
    return getAssessment(tenderId);
}

/** Every saved sheet, newest first — shown on the Tender Notes page. */
async function listAssessments({ search = '', status = '' } = {}) {
    await ensureTable();
    const where = [];
    const params = [];
    if (status === 'draft' || status === 'final') { where.push('a.status = ?'); params.push(status); }
    if (search) {
        where.push('(t.title LIKE ? OR t.reference_no LIKE ? OR a.sheet_no LIKE ? OR t.client_name LIKE ?)');
        const like = `%${String(search).slice(0, 100)}%`;
        params.push(like, like, like, like);
    }
    const [rows] = await pool.query(
        `SELECT a.id, a.tender_id, a.sheet_no, a.status, a.version, a.created_at, a.updated_at,
                t.title AS tender_title, t.reference_no, t.client_name, t.submission_end_date,
                cu.full_name AS created_by_name, uu.full_name AS updated_by_name
           FROM tender_assessments a
           JOIN tenders t ON t.id = a.tender_id
           LEFT JOIN users cu ON cu.id = a.created_by
           LEFT JOIN users uu ON uu.id = a.updated_by
          ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
          ORDER BY a.updated_at DESC
          LIMIT 200`,
        params
    );
    return rows;
}

/* ------------------------------------------------------------------ */
/*  Word (.docx) in the sample layout                                  */
/* ------------------------------------------------------------------ */

/**
 * The Word file, laid out like the company's Tender Note (7 Dec 2026): letterhead at the top of every
 * page (logo + company, or a full-width letterhead image), a centred title block, the key-facts table,
 * PART A / B / C / D, and a footer "Company | Tender | Page N". Calibri; navy headings 1F3864; label
 * cells EEF1F7; table header rows C5D9F0; "NOTE …" lines in a red box FDECEA / 8B1A10.
 *
 * Long text fields understand a few simple marks, so a note can be written like the sample:
 *   "A1. The work — Clause 24.1"  → sub-heading          "• item" or "- item" → bullet
 *   "Area | Reach | Target"        → table (first row is the header row)
 *   "NOTE …" / "! …"               → highlighted note
 */
/**
 * Word opens the file in Print Layout at 100% — one page under the other, like the company's note
 * (whose settings.xml has <w:zoom w:percent="100"/>). Without a zoom setting Word may show the
 * pages side by side.
 */
async function openOnePageAtATime(buffer) {
    const JSZip = require('jszip');
    const zip = await JSZip.loadAsync(buffer);
    const file = zip.file('word/settings.xml');
    if (!file) return buffer;
    let xml = await file.async('string');
    xml = xml.replace(/<w:view [^>]*\/>|<w:zoom [^>]*\/>/g, '')
        .replace(/(<w:settings\b[^>]*>)/, '$1<w:view w:val="print"/><w:zoom w:val="bestFit" w:percent="100"/>');
    zip.file('word/settings.xml', xml);
    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/** The plain reason the scope was not read (null when it was, or nothing has been tried yet). */
function scopeNote(s, reading) {
    if (!s || s.status === 'found') return null;
    // PDFs actually read from inside the ZIP files (not just picked)
    const zipRead = reading && reading.files ? reading.files.filter((f) => f.in_zip).length : 0;
    const zipNote = reading && reading.zips && reading.zips.length
        ? ` The ZIP file${reading.zips.length === 1 ? '' : 's'} (${reading.zips.map((z) => `“${z.name}”`).join(', ')}) ${reading.zips.length === 1 ? 'was' : 'were'} opened and ${zipRead} PDF${zipRead === 1 ? '' : 's'} inside read.`
        : '';
    // files the portal did not send (slow or down) — the scope may be in one of them
    const missed = (reading && reading.unreachable
        ? ` ${reading.unreachable} of the tender's file${reading.unreachable === 1 ? '' : 's'} could not be downloaded from the portal just now (it may be slow) — use Read again later.`
        : '')
        // and PDFs that were downloaded but would not open
        + (reading && reading.damaged && reading.damaged.length
            ? ` ${reading.damaged.map((n) => `“${n.split(' › ').pop()}”`).join(', ')} could not be opened (damaged file).`
            : '');
    if (s.status === 'scanned') {
        return `Not read automatically: the tender's “${s.file_name}” PDF is a scanned picture${s.pages ? ` (${s.pages} page${s.pages === 1 ? '' : 's'})` : ''}, so its text cannot be read${s.ocr_off ? ' while OCR is switched off (an admin can switch it on in Admin → Sources; the file is then read in the background)' : ''}.${zipNote}${missed} Open the file and type the scope here${s.file_url ? `: ${s.file_url}` : '.'}`;
    }
    if (s.status === 'not_found') {
        return s.tried && s.tried.length
            ? `Not read automatically: no “Scope of work” section was found in the tender's files (checked: ${s.tried.slice(0, 5).join(', ')}).${zipNote}${missed} Type the scope from the tender documents.`
            : `Not read automatically: the tender's files do not include a scope document${s.skipped && s.skipped.length ? ` (only: ${s.skipped.slice(0, 5).join(', ')})` : ''}. Type the scope from the tender documents.`;
    }
    if (s.status === 'no_pdf') return 'Not read automatically: this tender has no file TenderIQ can open (the portal asks for a captcha, or publishes no files). Type the scope from the tender documents.';
    if (s.status === 'unreachable') return "Not read automatically: the tender's portal could not be reached when its files were read. Use Read again on the Assessment page, or type the scope from the tender documents.";
    return null;
}

// The Word / PDF (14 Dec 2026, user's request): an item with nothing from the tender says this, and no
// "Source:" lines are printed (the page still shows them, and the reason when the scope could not be read)
const NOT_AVAILABLE = 'Not available in the documents — fill manually';
const SHOW_SOURCES = false;

async function assessmentDocx(tenderId) {
    const {
        Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, AlignmentType,
        ShadingType, BorderStyle, Header, Footer, PageNumber, ImageRun, VerticalAlign, TableLayoutType,
    } = require('docx');
    const a = await getAssessment(tenderId);
    const v = a.values;
    const lh = await require('./letterhead.service').getLetterhead().catch(() => ({}));
    const NAVY = '1F3864', LABEL = 'EEF1F7', HEAD = 'C5D9F0', NOTE_BG = 'FDECEA', NOTE_TX = '8B1A10', GREY = '404040', LIGHTGREY = '808080';
    const FILL_BG = 'FFF7E6', FILL_TX = 'B45309';
    const FONT = 'Calibri', SIZE = 21; // 10.5 pt, as in the sample
    const line = { style: BorderStyle.SINGLE, size: 4, color: '000000' };
    const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
    const allBorders = { top: line, bottom: line, left: line, right: line };
    const noBorders = { top: none, bottom: none, left: none, right: none };
    const empty = (x) => x == null || String(x).trim() === '';
    const fieldOf = (k) => { for (const s of a.sections) for (const f of s.fields) if (f.key === k) return f; return null; };
    const company = lh.company || v.company || '';

    const runs = (text, o = {}) => String(text).split('\n').map((ln, i) => new TextRun({ text: ln, break: i ? 1 : 0, font: FONT, size: SIZE, ...o }));
    const para = (text, o = {}, p = {}) => new Paragraph({ spacing: { after: 100, line: 264 }, ...p, children: runs(text, o) });
    const cell = (children, o = {}) => new TableCell({ borders: allBorders, margins: { top: 90, bottom: 90, left: 120, right: 120 }, verticalAlign: VerticalAlign.CENTER, ...o, children });

    /* ---------- letterhead (page header) ---------- */
    const headerChildren = [];
    const img = lh.image ? Buffer.from(lh.image, 'base64') : null;
    const PAGE_W_PX = 660; // content width of A4 with these margins, at 96 dpi
    if (img && lh.mode === 'banner') {
        // full width at most, never larger than the image itself, never taller than 160 px — in proportion
        let w = Math.min(PAGE_W_PX, lh.width || PAGE_W_PX);
        let h = Math.round(w * lh.height / lh.width);
        if (h > 160) { h = 160; w = Math.round(h * lh.width / lh.height); }
        headerChildren.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new ImageRun({ type: lh.image_type, data: img, transformation: { width: w, height: h } })] }));
    } else if (img || company) {
        const textLines = [
            company ? new Paragraph({ children: [new TextRun({ text: company.toUpperCase(), bold: true, color: NAVY, font: FONT, size: 28 })] }) : null,
            lh.address ? new Paragraph({ children: [new TextRun({ text: lh.address, color: GREY, font: FONT, size: 17 })] }) : null,
            lh.contact ? new Paragraph({ children: [new TextRun({ text: lh.contact, color: GREY, font: FONT, size: 17 })] }) : null,
        ].filter(Boolean);
        // the logo at 50 px high, in proportion (a wide wordmark is wider), at most 230 px wide; its column fits it
        let logoH = 50, logoW = img ? Math.round(logoH * lh.width / lh.height) : 0;
        if (logoW > 230) { logoW = 230; logoH = Math.round(logoW * lh.height / lh.width); }
        const logoPct = img ? Math.min(40, Math.max(14, Math.ceil((logoW + 16) / PAGE_W_PX * 100))) : 0;
        headerChildren.push(new Table({
            width: { size: 100, type: WidthType.PERCENTAGE }, layout: TableLayoutType.FIXED,
            borders: { ...noBorders, insideHorizontal: none, insideVertical: none },
            rows: [new TableRow({ children: [
                ...(img ? [new TableCell({ borders: noBorders, width: { size: logoPct, type: WidthType.PERCENTAGE }, verticalAlign: VerticalAlign.CENTER,
                    children: [new Paragraph({ children: [new ImageRun({ type: lh.image_type, data: img, transformation: { width: logoW, height: logoH } })] })] })] : []),
                new TableCell({ borders: noBorders, width: { size: img ? 100 - logoPct : 100, type: WidthType.PERCENTAGE }, verticalAlign: VerticalAlign.CENTER,
                    children: textLines.length ? textLines : [new Paragraph({})] }),
            ] })],
        }));
        headerChildren.push(new Paragraph({ spacing: { after: 120 }, border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: NAVY, space: 1 } }, children: [] }));
    }

    /* ---------- title block ---------- */
    // The letterhead (logo, company name, line) is printed once, at the top of page 1 — not on every page
    const children = [...headerChildren];
    if (company && !img) {
        // (with a letterhead image the company is already at the top)
    }
    children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 80 }, border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: 'BFBFBF', space: 4 } },
        children: [new TextRun({ text: 'Tender Assessment — Scope of Work and Qualification', color: LIGHTGREY, font: FONT, size: 18 })] }));
    children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 120, after: 40 },
        children: [new TextRun({ text: String(v.name_of_work || a.source.title || '').toUpperCase(), bold: true, color: NAVY, font: FONT, size: 30 })] }));
    if (!empty(v.subtitle)) children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 20 }, children: runs(v.subtitle, { bold: true, size: 23 }) }));
    if (!empty(v.authority_short)) children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 20 }, children: runs(v.authority_short, { bold: true, size: 24 }) }));
    if (!empty(v.summary)) children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 200 }, children: runs(v.summary, { color: GREY }) }));

    /* ---------- key facts ---------- */
    const factRow = (label, value) => new TableRow({ cantSplit: true, children: [
        cell([new Paragraph({ spacing: { line: 264 }, children: runs(label, { bold: true }) })], { width: { size: 27, type: WidthType.PERCENTAGE }, shading: { type: ShadingType.CLEAR, color: 'auto', fill: LABEL } }),
        cell([new Paragraph({ spacing: { line: 264 }, children: empty(value) ? runs(NOT_AVAILABLE, { italics: true, color: FILL_TX }) : runs(value) })],
            { width: { size: 73, type: WidthType.PERCENTAGE }, ...(empty(value) ? { shading: { type: ShadingType.CLEAR, color: 'auto', fill: FILL_BG } } : {}) }),
    ] });
    const factsSection = a.sections.find((s) => s.key === 'facts');
    const facts = factsSection.fields.filter((f) => !(f.optional && empty(v[f.key])));
    children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: facts.map((f) => factRow(f.label, v[f.key])) }));

    /* ---------- long text with the simple marks ---------- */
    const SUB = /^\s*([A-Z]\d{1,2}\.|\d+(?:\.\d+)+\.?)\s+\S/;          // "A1. …", "2.1 …"
    const BULLET = /^\s*[•●▪\-*–]\s+/;
    const NOTE = /^\s*(NOTE\b|!\s)/;
    function textBlock(value) {
        if (empty(value)) return [new Paragraph({ spacing: { before: 60, after: 60 }, shading: { type: ShadingType.CLEAR, color: 'auto', fill: FILL_BG }, children: runs(NOT_AVAILABLE, { italics: true, color: FILL_TX }) })];
        const out = [];
        const lines = String(value).replace(/\r/g, '').split('\n');
        for (let i = 0; i < lines.length; i++) {
            const ln = lines[i];
            if (!ln.trim()) continue;
            if (ln.includes(' | ')) {
                const rows = [];
                while (i < lines.length && lines[i].includes(' | ')) { rows.push(lines[i].split('|').map((c) => c.trim())); i++; }
                i--;
                const cols = Math.max(...rows.map((r) => r.length));
                // Like the note's B2 / B4 tables: "Option" / "Ref." column narrow, centred and bold; in an
                // Option table the amounts (Value, OR executed quantity) are bold too
                // ("Sl. No." — an item table from the tender: Sl. No. | Description | Quantity …)
                const head0 = String(rows[0][0] || '').replace(/\.?\s*no\.?$/i, '').replace(/\.$/, '').toLowerCase();
                const keyed = ['option', 'ref', 'sl', 'clause'].includes(head0);
                const widths = head0 === 'sl' ? (cols === 3 ? [10, 68, 22] : cols === 4 ? [8, 50, 18, 24] : null)
                    : keyed ? (cols === 2 ? [12, 88] : cols === 3 ? [12, 58, 30] : cols === 4 ? [10, 44, 23, 23] : null) : null;
                out.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: rows.map((r, ri) => new TableRow({ tableHeader: ri === 0, cantSplit: true, children:
                    Array.from({ length: cols }, (_, ci) => {
                        const strong = ri === 0 || (keyed && ci === 0) || (head0 === 'option' && ci >= 2);
                        return cell([new Paragraph({ alignment: keyed && ci === 0 && ri > 0 ? AlignmentType.CENTER : undefined, children: runs(r[ci] || '', strong ? { bold: true } : {}) })],
                            { ...(ri === 0 ? { shading: { type: ShadingType.CLEAR, color: 'auto', fill: HEAD } } : {}), ...(widths ? { width: { size: widths[ci], type: WidthType.PERCENTAGE } } : {}) });
                    }) })) }));
                out.push(new Paragraph({ spacing: { after: 120 }, children: [] }));
            } else if (/^\s*>\s/.test(ln)) {
                // an explanation from the tender ("> Similar work means …"): italic, with a navy bar on the left, like the note
                out.push(new Paragraph({ spacing: { before: 60, after: 100, line: 264 }, indent: { left: 240 },
                    border: { left: { style: BorderStyle.SINGLE, size: 18, color: NAVY, space: 10 } }, children: runs(ln.replace(/^\s*>\s/, ''), { italics: true }) }));
            } else if (SUB.test(ln) && ln.trim().length <= 110) {
                out.push(new Paragraph({ spacing: { before: 240, after: 120 }, keepNext: true, children: runs(ln.trim(), { bold: true, color: NAVY, size: 23 }) }));
            } else if (BULLET.test(ln)) {
                out.push(new Paragraph({ bullet: { level: 0 }, spacing: { after: 70, line: 264 }, children: runs(ln.replace(BULLET, '')) }));
            } else if (NOTE.test(ln)) {
                out.push(new Paragraph({ spacing: { before: 80, after: 80 }, shading: { type: ShadingType.CLEAR, color: 'auto', fill: NOTE_BG },
                    border: { left: { style: BorderStyle.SINGLE, size: 18, color: NOTE_TX, space: 6 } }, children: runs(ln.replace(/^\s*!\s/, '').replace(/^\s*NOTE\s+/, ''), { color: NOTE_TX, bold: true }) })); // (bold red, like the note)
            } else {
                out.push(new Paragraph({ spacing: { after: 130, line: 280 }, alignment: AlignmentType.JUSTIFIED, children: runs(ln.trim()) }));
            }
        }
        return out;
    }
    const partHeading = (t) => new Paragraph({ pageBreakBefore: true, spacing: { before: 0, after: 160 }, keepNext: true, // each Part on a new page, like the note
        border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: NAVY, space: 2 } },
        children: [new TextRun({ text: t, bold: true, color: NAVY, font: FONT, size: 28 })] });

    /* Part A as the full text table (scopeTable.js): Ref. | Item | Details, or Sl. | Scope item; every word of the box */
    function scopeTable(value) {
        // an item table in the scope ("Sl. No. | Description | Quantity …" rows, read from the tender): printed
        // as that table, the text before and after it as Part A's usual table / text
        const segs = require('./scopeTable').splitTables(value);
        if (segs.some((g) => g.table)) return segs.flatMap((g) => (g.table ? textBlock(g.text) : scopeTable(g.text)));
        const p = require('./scopeTable').parseScope(value, { short: false });
        if (!p) return textBlock(value);
        const out = [];
        const textPara = (l) => new Paragraph({ spacing: { after: 130, line: 280 }, alignment: AlignmentType.JUSTIFIED, children: runs(l) });
        const cellLines = (ls) => (ls.length ? ls : ['—']).map((l) => (/^\s*[•●▪\-*–]\s+/.test(l)
            ? new Paragraph({ bullet: { level: 0 }, spacing: { after: 50, line: 264 }, children: runs(l.replace(/^\s*[•●▪\-*–]\s+/, '')) })
            : /^… \d+ more item/.test(l)
                ? new Paragraph({ spacing: { after: 50 }, children: runs(l, { italics: true, color: LIGHTGREY, size: 19 }) })
                : new Paragraph({ spacing: { after: 50, line: 264 }, children: runs(l) })));
        const headCell = (t, w) => cell([new Paragraph({ children: runs(t, { bold: true }) })], { width: { size: w, type: WidthType.PERCENTAGE }, shading: { type: ShadingType.CLEAR, color: 'auto', fill: HEAD } });
        p.intro.forEach((l) => out.push(textPara(l)));
        if (p.kind === 'parts' || p.kind === 'clauses') {
            const [w1, w2, w3] = p.kind === 'clauses' ? [8, 11, 81] : [8, 30, 62];
            out.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [
                new TableRow({ tableHeader: true, cantSplit: true, children: [headCell('Ref.', w1), headCell(p.kind === 'clauses' ? 'Clause' : 'Item', w2), headCell('Details', w3)] }),
                ...p.rows.map((r) => new TableRow({ cantSplit: true, children: [ // a row stays on one page
                    cell([new Paragraph({ children: runs(r.ref, { bold: true }) })], { width: { size: w1, type: WidthType.PERCENTAGE }, shading: { type: ShadingType.CLEAR, color: 'auto', fill: LABEL } }),
                    cell([new Paragraph({ children: runs(r.title, { bold: true }) })], { width: { size: w2, type: WidthType.PERCENTAGE }, shading: { type: ShadingType.CLEAR, color: 'auto', fill: LABEL } }),
                    cell(cellLines(r.lines), { width: { size: w3, type: WidthType.PERCENTAGE } }),
                ] })),
            ] }));
        } else {
            out.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [
                new TableRow({ tableHeader: true, cantSplit: true, children: [headCell('Sl.', 8), headCell('Scope item', 92)] }),
                ...p.items.map((it, i) => new TableRow({ cantSplit: true, children: [
                    cell([new Paragraph({ alignment: AlignmentType.CENTER, children: runs(String(i + 1), { bold: true }) })], { width: { size: 8, type: WidthType.PERCENTAGE }, shading: { type: ShadingType.CLEAR, color: 'auto', fill: LABEL } }),
                    cell([new Paragraph({ children: runs(it) })], { width: { size: 92, type: WidthType.PERCENTAGE } }),
                ] })),
            ] }));
            p.after.forEach((l) => out.push(textPara(l)));
        }
        out.push(new Paragraph({ spacing: { after: 120 }, children: [] }));
        return out;
    }

    // A field's own sub-heading ("B2. Similar work experience"), like the note
    const subHeading = (t) => new Paragraph({ spacing: { before: 240, after: 120 }, keepNext: true, children: runs(t, { bold: true, color: NAVY, size: 23 }) });
    // A source line written by the reader ("Source: NIT, “2. Minimum Eligibility Criteria”.") is printed small and grey
    const sourceFirst = (value, { hideSource = false } = {}) => {
        // (SHOW_SOURCES false: no "Source:" line is printed anywhere — user's request, 14 Dec 2026)
        // every "Source:" line (a field can hold two clauses, each with its own source)
        // (Part B prints only the criteria from the tender — its "Source:" lines are left out, also in sheets saved earlier)
        const out = [];
        let buf = [];
        const flush = () => { if (buf.length) out.push(...textBlock(buf.join('\n'))); buf = []; };
        for (const l of String(value).split('\n')) {
            if (/^Source:\s/.test(l.trim())) { flush(); if (!hideSource && SHOW_SOURCES) out.push(para(l.trim(), { italics: true, color: GREY, size: 19 })); } else buf.push(l);
        }
        flush();
        return out.length ? out : textBlock(value);
    };
    for (const s of a.sections) {
        if (s.key === 'title' || s.key === 'facts') continue;
        const texts = s.fields.filter((f) => f.kind === 'text');
        if (texts.length && texts.every((f) => f.optional && empty(v[f.key])) && s.fields.every((f) => f.kind === 'text' || empty(v[f.key]))) continue; // empty optional part
        children.push(partHeading(s.title));
        if (SHOW_SOURCES && s.key === 'scope' && !empty(v.scope_source)) children.push(para(`Source: ${v.scope_source}.`, { italics: true, color: GREY, size: 19 }));
        if (s.key === 'qualification' || s.key === 'commercial') {
            // Sorted sub-parts (B1 … B6 / C1 … C6); the full text only when none of them is filled
            const legacy = s.key === 'qualification' ? 'qualification' : 'commercial';
            const subs = s.fields.filter((f) => f.key !== legacy);
            const anySub = subs.some((f) => !empty(v[f.key]));
            const shown = (anySub ? subs : s.fields.filter((x) => x.key === legacy || !x.optional)).filter((f) => !(f.optional && empty(v[f.key])));
            // Like the note: the basis line in bold above B1; fields sharing a number (B3 turnover + other
            // conditions) under one sub-heading; the clause number(s) in the sub-heading —
            // "B2. Similar work experience — Clause 2.2", "B3. Turnover and other conditions — Clauses 2.3 to 2.6"
            const groups = [];
            for (const f of shown) {
                if (f.key === 'qual_basis') { children.push(para(String(v[f.key]).trim(), { bold: true }, { spacing: { after: 160, line: 280 } })); continue; }
                const num = (f.label.match(/^([BC]\d+)\./) || [])[1] || f.key;
                const last = groups[groups.length - 1];
                if (last && last.num === num) last.fields.push(f); else groups.push({ num, title: f.label.replace(/\s+—.*$/, ''), fields: [f] });
            }
            for (const g of groups) {
                const clauses = [];
                const bodies = g.fields.map((f) => {
                    if (empty(v[f.key])) return '';
                    const ls = String(v[f.key]).replace(/\r/g, '').split('\n');
                    // a "Clause 2.2" line among the first two lines goes into the sub-heading
                    for (let k = 0; k < Math.min(2, ls.length); k++) {
                        const m = ls[k].trim().match(/^Clauses?\s+([\d.]+(?:\s*(?:to|-|–|&|and)\s*[\d.]+)?)$/i);
                        if (m) { clauses.push(m[1]); ls.splice(k, 1); break; }
                    }
                    // and the "• Clause 2.3 — …" points give the range
                    ls.forEach((l) => { const m = l.match(/^\s*[•●▪\-*–]\s+Clause\s+([\d.]+)\s+—/); if (m) clauses.push(m[1]); });
                    return ls.join('\n');
                });
                const uniq = clauses.filter((c, i) => clauses.indexOf(c) === i);
                // all the points from one clause: it is in the sub-heading, not repeated before every point
                if (uniq.length === 1) bodies.forEach((b, i) => { bodies[i] = b.replace(/^(\s*[•●▪\-*–]\s+)Clause\s+[\d.]+\s+—\s+/gm, '$1'); });
                const suffix = g.num === legacy || !uniq.length ? '' : uniq.length === 1 ? ` — Clause ${uniq[0]}` : ` — Clauses ${uniq[0]} to ${uniq[uniq.length - 1]}`;
                if (g.num !== legacy) children.push(subHeading(`${g.title}${suffix}`));
                g.fields.forEach((f, i) => { children.push(...(empty(v[f.key]) ? (g.fields.length > 1 ? [] : textBlock('')) : sourceFirst(bodies[i], { hideSource: s.key === 'qualification' }))); });
            }
        } else if (texts.length) {
            for (const f of texts) {
                if (f.optional && empty(v[f.key])) continue;
                if (f.key === 'site_conditions') {
                    // like A7 in the note: "A7. Site conditions", then Item | Details (the source line above it)
                    const sp = require('./scopeTable').parseScope(v.scope);
                    const nA = sp && sp.rows ? sp.rows.filter((r) => /^A\d/.test(r.ref)).length : 0;
                    children.push(subHeading(nA ? `A${nA + 1}. Site conditions` : 'Site conditions'));
                    const ls = String(v[f.key]).split('\n');
                    if (/^Source:\s/.test(ls[0])) { const src = ls.shift(); if (SHOW_SOURCES) children.push(para(src, { italics: true, color: GREY, size: 19 })); }
                    children.push(...scopeTable(ls.join('\n')));
                    continue;
                }
                if (f.key === 'scope' && empty(v[f.key]) && a.scope_note) {
                    // why it could not be read, in the amber "to be filled" box (the link stays a plain address)
                    children.push(new Paragraph({ spacing: { before: 60, after: 60 }, shading: { type: ShadingType.CLEAR, color: 'auto', fill: FILL_BG },
                        children: runs(NOT_AVAILABLE, { italics: true, color: FILL_TX }) }));
                    continue;
                }
                children.push(...(f.key === 'scope' && !empty(v[f.key]) ? scopeTable(v[f.key]) : sourceFirst(v[f.key])));
            }
        } else {
            const fs = s.fields.filter((f) => !(f.optional && empty(v[f.key])));
            children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: fs.map((f) => factRow(f.label, v[f.key])) }));
        }
    }
    // (no closing "Sheet … · Prepared on … · Source: … Check every value …" line — user's request, 14 Dec 2026)

    const doc = new Document({
        creator: company || 'TenderIQ', title: `Tender Assessment ${a.sheet_no}`,
        styles: { default: { document: { run: { font: FONT, size: SIZE } } } },
        sections: [{
            properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1000, right: 1000, bottom: 900, left: 1000, header: 500, footer: 500 } } },
            // (no footer on the pages — user's request, 14 Dec 2026)
            children,
        }],
    });
    const buffer = await openOnePageAtATime(await Packer.toBuffer(doc));
    const fileName = `Tender_Assessment_${String(a.source.reference_no || a.sheet_no).replace(/[^\w.-]+/g, '-').slice(0, 80)}.docx`;
    return { buffer, fileName };
}

/**
 * Put what the tender's documents state into the automatic values. A value TenderIQ already has
 * from the tender's listing / GeM's bid document stays, unless the documents say more (EMD with how
 * to pay it; bidding type). Nothing here is worked out — every value is the tender's own text.
 */
function applyReading(auto, reading, src) {
    const f = reading.facts || {};
    const take = (key, val) => { if (val && !auto[key]) auto[key] = val; };
    take('contacts', f.contacts);
    take('contract_period', f.contract_period);
    take('prebid', f.prebid);
    take('prebid_queries', f.prebid_queries);
    take('bid_opening', f.bid_opening);
    take('offer_validity', f.offer_validity);
    take('performance_guarantee', f.performance_guarantee);
    take('estimated_value', f.estimated_value);
    take('tender_fee', f.tender_fee);
    // EMD: the documents' sentence when it says more than the amount (how / to whom it is paid)
    if (f.emd && (!auto.emd || (f.emd.length > 25 && /[a-z]{4,}/i.test(f.emd.replace(/rupees[^)]*\)/i, ''))))) auto.emd = f.emd;
    if (f.bid_type) auto.bid_type = [auto.bid_type, f.bid_type].filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join(' · ');
    if (Array.isArray(f.portal_urls) && f.portal_urls.length) {
        const extra = f.portal_urls.filter((u) => !String(auto.portal || '').toLowerCase().includes(u.replace(/^https?:\/\/(www\.)?/i, '').split('/')[0].toLowerCase()));
        if (extra.length) auto.portal = [auto.portal, ...extra].filter(Boolean).join('\n');
    }
    if (f.document) auto.document = f.document;
    const p = reading.parts || {};
    if (p.qualification && p.qualification.text) {
        // GeM: keep the bid document's own list (turnover, experience, documents) after the ATC's section
        auto.qualification = src.t.adapter_type === 'gem' && auto.qualification
            ? `${p.qualification.text}\n\nFrom GeM's bid document:\n${auto.qualification}` : p.qualification.text;
    }
    // Part B sorted like the note: the documents' own sentences (and the similar-work options as a table)
    const q = p.qual || {};
    // (B2 shows only the experience criteria from the tender — no "Source: …" line, 14 Dec 2026)
    if (q.experience) auto.qual_experience = `${q.experience}${auto.qual_experience && /Years of past experience/.test(auto.qual_experience) && !/Years of past experience/.test(q.experience) ? `\n${auto.qual_experience}` : ''}`;
    if (q.turnover) auto.qual_turnover = q.turnover;
    if (q.consortium) auto.qual_consortium = q.consortium;
    if (q.other) auto.qual_other = auto.qual_other && /Documents the bidder/.test(auto.qual_other) ? `${q.other}\n${auto.qual_other}` : q.other;
    if (q.equipment) auto.qual_equipment = q.equipment;
    if (q.basis) auto.qual_basis = q.basis;
    if (q.evaluation) auto.qual_evaluation = q.evaluation;
    if (q.availability) auto.qual_availability = q.availability;
    // Part C, each kind on its own
    const ck = p.commercial_by_kind || {};
    auto.comm_penalty = ck.penalty || null;
    auto.comm_compensation = ck.compensation || null;
    auto.comm_payment = ck.payment || auto.comm_payment || null;
    auto.comm_price = ck.price || null;
    auto.comm_security = ck.security || null;
    if (!Object.keys(ck).length && p.commercial && p.commercial.text) auto.commercial = p.commercial.text;
    if (p.site && p.site.text) auto.site_conditions = p.site.text;
}

/* ------------------------------------------------------------------ */
/*  C6 — checking the estimated value with the tender's own figures    */
/* ------------------------------------------------------------------ */

/** "Rs.1,21,90,900/-", "₹ 2,11,02,100", "INR 565.88 Crore", "8,084 Lakh" → rupees */
function rupees(text) {
    const m = String(text || '').match(/(?:rs\.?|inr|₹)?\s*([\d,]+(?:\.\d+)?)\s*(?:\/-)?\s*(crores?|cr\.?|lakhs?|lacs?)?/i);
    if (!m) return null;
    let n = parseFloat(m[1].replace(/,/g, ''));
    if (!Number.isFinite(n) || n <= 0) return null;
    if (/^cr/i.test(m[2] || '')) n *= 1e7; else if (/^la/i.test(m[2] || '')) n *= 1e5;
    return n;
}
const pct = (a, b) => `${(Math.round((a / b) * 1000) / 10).toLocaleString('en-IN')}%`;

/**
 * Like "C4. Verification of the estimated value" in the note: the tender's own figures set against
 * each other — EMD as a share of the value, the annual value over the contract period, and the
 * experience / turnover thresholds as shares of the annual (or total) value. Arithmetic only.
 */
function valueCheck(v, src) {
    const est = Number(src.t.estimated_project_cost) || rupees(v.estimated_value);
    if (!est) return null;
    const lines = [`Worked out from the tender's own figures (estimated value ${inr(est)}):`];
    const emd = Number(src.t.emd_amount) || rupees(String(v.emd || '').match(/(?:rs\.?|inr|₹)\s*[\d,.]+/i)?.[0]);
    if (emd) lines.push(`• EMD ${inr(emd)} is ${pct(emd, est)} of the estimated value.`);
    const months = contractMonths(src.d.contract_period || v.contract_period);
    const yearly = months && months > 12 ? Math.round(est * 12 / months) : null;
    if (yearly) lines.push(`• Annual value ${inr(yearly)} (estimated value ÷ ${Math.round(months)} months × 12)${emd ? `; EMD is ${pct(emd, yearly)} of it` : ''}.`);
    const base = yearly || est;
    const baseName = yearly ? 'annual value' : 'estimated value';
    const rows = String(v.qual_experience || '').split('\n').filter((l) => l.includes(' | ') && /(?:rs\.?|inr|₹)\s*[\d,]/i.test(l));
    if (rows.length) {
        lines.push(`• Similar-work thresholds as a share of the ${baseName}: ${rows.map((l) => { const c = l.split('|').map((x) => x.trim()); const n = rupees(c[2]); return n ? `${c[0]} ${pct(n, base)}` : null; }).filter(Boolean).join(' · ')}.`);
    }
    const turn = rupees(String(v.qual_turnover || '').match(/(?:rs\.?|inr|₹)\s*[\d,.]+(?:\s*(?:crores?|lakhs?))?/i)?.[0]);
    if (turn) lines.push(`• Turnover requirement ${inr(turn)} is ${pct(turn, base)} of the ${baseName}.`);
    return lines.length > 2 ? lines.join('\n') : null;
}

/** Read the tender's documents — scope, key facts, Parts B / C (force: read again) — then return the sheet. */
async function refreshScope(tenderId, { force = false } = {}) {
    await loadTender(tenderId); // 404 if missing
    await require('./tenderReader.service').readTender(tenderId, { force });
    return getAssessment(tenderId);
}

/**
 * The page's "read the tender" (8 Dec 2026): the read runs on the server in the background. If it
 * finishes within a few seconds the sheet comes back at once ({ done: true, sheet }); otherwise
 * { done: false, status } and the page asks readingStatus() every few seconds — no request is
 * held open for minutes (the website → server link cuts long requests, and the page used to
 * start the same read again and again).
 */
async function startReading(tenderId, { force = false, waitMs = 8000 } = {}) {
    await loadTender(tenderId); // 404 if missing
    const R = require('./tenderReader.service');
    // A quick read first (the first pages of the most useful files — seconds), then the full read in
    // the background; the page shows the quick result and takes the full one when it is there
    const job = R.readTender(tenderId, { force, quick: true });
    job.then(() => R.readAhead(tenderId), () => {}).catch(() => {});
    job.catch(() => {}); // the failure is kept in readStatus()
    const finished = await Promise.race([job.then(() => true, () => true), new Promise((r) => setTimeout(() => r(false), waitMs))]);
    if (!finished) return { done: false, status: R.readStatus(tenderId) };
    const st = R.readStatus(tenderId);
    if (st.state === 'failed') return { done: false, status: st };
    return { done: true, sheet: await getAssessment(tenderId) };
}

/** Where the background read of a tender is: still reading, failed, or done (the sheet). */
async function readingStatus(tenderId) {
    const R = require('./tenderReader.service');
    const st = R.readStatus(tenderId);
    if (st.state === 'reading' || st.state === 'failed') return { done: false, status: st };
    // the full read is on but nothing has been saved yet (it was started before the page asked): wait for it
    if (st.state === 'finishing' && !(await R.cachedReading(tenderId))) return { done: false, status: { ...st, state: 'reading' } };
    return { done: true, sheet: await getAssessment(tenderId) };
}

module.exports = { refreshScope, startReading, readingStatus, getAssessment, saveAssessment, listAssessments, assessmentDocx, ensureTable, SECTIONS };
