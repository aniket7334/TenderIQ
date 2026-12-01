"use strict";
/**
 * Each tender source's OFFICIAL website and tender page (the company's list, Dec 2026), shown on
 * Admin → Sources next to the portal the source actually reads from.
 *
 * Why two links: many ports publish their tenders on CPPP (eprocure.gov.in), so their sources read
 * CPPP — that is their "Base URL" and must stay CPPP for the reader to work. The port's own site
 * is a different page; it is kept here as config.website / config.tenders_page.
 *
 * Added at server start, only where a source has no website yet (an admin's edit is never
 * overwritten). `dns: false` = the address on the list does not exist (checked 1 Dec 2026 with
 * public DNS) — kept so the admin sees it, marked on the Sources page.
 */
const { pool } = require('../db');

const W = (website, tenders_page, extra = {}) => ({ website, tenders_page, ...extra });
const NO_DNS = { dns: false };

const PORTS = {
    mumbai: W('https://mumbaiport.gov.in/', 'https://mumbaiport.gov.in/show_tenders.php?lang=1&depid=1&catid=3'),
    jnpa: W('https://www.jnport.gov.in/', 'https://www.jnport.gov.in/page/tenders/MHZWU1Q2ZGNLQTE5Nm1CN2w3MERrdz09'),
    deendayal: W('https://www.deendayalport.gov.in/', 'https://www.deendayalport.gov.in/en/tenders/'),
    // the list's paradipport.gov.in/Tender.aspx answers 404 — the site's tender page is /tenders/
    paradip: W('https://paradipport.gov.in/', 'https://paradipport.gov.in/tenders/'),
    vizag: W('https://vizagport.com/', 'https://vpt.shipping.gov.in/Template/navigateTemplate/gnt/VGVuZGVycyA='),
    chennai: W('https://www.chennaiport.gov.in/', 'https://www.chennaiport.gov.in/tenders'),
    kamarajar: W('https://www.kamarajarport.in/', 'https://www.kamarajarport.in/public/tenders/active-tenders?slug=active-tenders'),
    voc: W('https://www.vocport.gov.in/', 'https://www.vocport.gov.in/NewTenders.aspx'),
    cochin: W('https://www.cochinport.gov.in/', 'https://cochinport.gov.in/tenders'),
    nmpa: W('https://newmangaloreport.gov.in/', 'https://newmangaloreport.gov.in/tenders'),
    mormugao: W('https://mptgoa.gov.in/', 'https://www.mptgoa.gov.in/tenders/tender', NO_DNS),
    kolkata: W('https://smp.smportkolkata.in/smpk/en/', null),
    vadhvan: W('https://vadhvanport.com/', null),
    ipa: W('https://ipa.nic.in/', null),
    gmb: W('https://gmbports.org/', 'https://gmbports.org/showpage.aspx?contentid=63'),
    mmb: W('https://mahammb.maharashtra.gov.in/', null),
    kmb: W('https://keralamaritimeboard.in/', null, NO_DNS),
    tnmb: W('https://tnmaritime.in/', null),
    karnataka: W('https://karnatakammb.karnataka.gov.in/', null, NO_DNS),
    apmb: W('https://apmaritime.in/', null),
    odisha: W('https://odishamaritime.in/', null, NO_DNS),
    dci: W('https://dredge-india.com/', 'https://dredge-india.com/right-related-links/tenders'),
    iwai: W('https://iwai.nic.in/', null),
};

/** Source name (exactly as on the Sources page) → official links. */
const BY_NAME = {
    'GeM': W('https://gem.gov.in/', 'https://bidplus.gem.gov.in/all-bids'),
    'CPPP': W('https://eprocure.gov.in/eprocure/app', 'https://eprocure.gov.in/eprocure/app'),
    'CPPP eProcure (all organisations)': W('https://eprocure.gov.in/eprocure/app', 'https://eprocure.gov.in/eprocure/app'),
    'IREPS': W('https://www.ireps.gov.in/', null),
    'Maharashtra eTendering (all departments)': W('https://mahatenders.gov.in/', null),
    'Tamil Nadu Minor Ports (TN Maritime Board)': PORTS.tnmb,
    'Kerala Maritime Board': PORTS.kmb,
    'Karnataka Ports and Inland Water Transport (KPPP)': PORTS.karnataka,
    'Odisha Ports and Inland Water Transport': PORTS.odisha,
    'Mumbai Port Authority': PORTS.mumbai,
    'Mumbai Port (CPPP)': PORTS.mumbai,
    'JNPA (Jawaharlal Nehru Port)': PORTS.jnpa,
    'Deendayal Port Authority (Kandla)': PORTS.deendayal,
    'Paradip Port, DCI and Kamarajar Port (CPPP)': PORTS.paradip,
    'Paradip Port Authority (own website)': PORTS.paradip,
    'Vizag Port Trust': PORTS.vizag,
    'Chennai Port': PORTS.chennai,
    'Kamarajar Port Limited (own website)': PORTS.kamarajar,
    'VOC Port Trust': PORTS.voc,
    'Cochin Port Authority': PORTS.cochin,
    'New Mangalore Port': PORTS.nmpa,
    'New Mangalore Port Authority (own website)': PORTS.nmpa,
    'Mormugao Port': PORTS.mormugao,
    'Syama Prasad Mookerjee Port (Kolkata / Haldia)': PORTS.kolkata,
    'Vadhvan Port': PORTS.vadhvan,
    'Indian Ports Association': PORTS.ipa,
    'Gujarat Maritime Board': PORTS.gmb,
    'Maharashtra Maritime Board': PORTS.mmb,
    'Andhra Pradesh Maritime Board (AP eProcurement)': PORTS.apmb,
    'Dredging Corporation of India (own website)': PORTS.dci,
    'IWAI (Inland Waterways Authority)': PORTS.iwai,
};

async function ensureSourceWebsites() {
    const [rows] = await pool.query('SELECT id, name, config FROM tender_sources');
    let n = 0;
    for (const r of rows) {
        const want = BY_NAME[r.name];
        if (!want) continue;
        let cfg = r.config;
        if (typeof cfg === 'string') { try { cfg = JSON.parse(cfg); } catch { cfg = {}; } }
        cfg = cfg && typeof cfg === 'object' ? cfg : {};
        if (cfg.website) continue; // already set (by this or by an admin)
        const next = { ...cfg, website: want.website };
        if (want.tenders_page) next.tenders_page = want.tenders_page;
        if (want.dns === false) next.website_unreachable = 'address does not exist (DNS)';
        await pool.query('UPDATE tender_sources SET config = ?, updated_at = NOW() WHERE id = ?', [JSON.stringify(next), r.id]);
        n++;
    }
    if (n) console.log(`[Sources] official website added to ${n} source(s)`);
    return n;
}

module.exports = { ensureSourceWebsites, BY_NAME };
