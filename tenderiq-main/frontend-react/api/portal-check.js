// Reachability check for the India relay: from this Vercel region (Mumbai), does each Indian
// tender portal answer, and is it showing its own maintenance page?
// Fixed list, no inputs — returns only HTTP status, timing and a maintenance flag per portal,
// no tender data. Open /api/portal-check after a deploy to see which portals the live server
// can read through the relay.
import axios from 'axios';
import { agentFor } from './_extra-ca.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const PORTALS = [
  ['CPPP', 'https://eprocure.gov.in/eprocure/app'],
  ['eTenders (CPSEs)', 'https://etenders.gov.in/eprocure/app'],
  ['Tamil Nadu eTender', 'https://tntenders.gov.in/nicgep/app'],
  ['Kerala eTender', 'https://etenders.kerala.gov.in/nicgep/app'],
  ['Odisha eProcurement', 'https://tendersodisha.gov.in/nicgep/app'],
  ['Coal India', 'https://coalindiatenders.nic.in/nicgep/app'],
  ['NTPC', 'https://eprocurentpc.nic.in/nicgep/app'],
  ['IOCL', 'https://iocletenders.nic.in/nicgep/app'],
  ['Defence', 'https://defproc.gov.in/nicgep/app'],
  ['Karnataka KPPP', 'https://kppp.karnataka.gov.in/'],
  ['AP eProcurement', 'https://tender.apeprocurement.gov.in/'],
  ['Gujarat Maritime Board', 'https://gmbports.org/'],
  ['Dredging Corporation of India', 'https://dredge-india.com/right-related-links/tenders'],
  ['Paradip Port', 'https://paradipport.gov.in/tenders/'],
  ['New Mangalore Port', 'https://newmangaloreport.gov.in/tenders'],
  ['Kamarajar Port', 'https://www.kamarajarport.in/tenders'],
];

export const config = { maxDuration: 60 };

export default async function handler(_req, res) {
  const started = Date.now();
  const results = await Promise.all(PORTALS.map(async ([name, url]) => {
    const t0 = Date.now();
    try {
      const r = await axios.get(url, {
        headers: { 'User-Agent': UA, Accept: 'text/html' },
        responseType: 'text', maxRedirects: 5, validateStatus: () => true, timeout: 25000,
        httpsAgent: agentFor(new URL(url).hostname),
      });
      const body = String(r.data || '');
      const finalUrl = r.request?.res?.responseUrl || url;
      return {
        portal: name,
        status: r.status,
        ms: Date.now() - t0,
        // the portal's own notice ("Portal Under Maintenance", NIC's Announcement.html) — not tender
        // titles such as "maintenance dredging"
        maintenance: /Announcement\.html/i.test(finalUrl)
          || /portal\s+(is\s+)?under\s+maintenance|<title>[^<]*maintenance/i.test(body.slice(0, 20000)),
      };
    } catch (err) {
      return { portal: name, error: err.code || err.cause?.code || err.message, ms: Date.now() - t0 };
    }
  }));
  const ok = results.filter((r) => r.status >= 200 && r.status < 400 && !r.maintenance).length;
  res.status(200).json({
    region: process.env.VERCEL_REGION || null,
    working: ok,
    of: results.length,
    ms: Date.now() - started,
    portals: results,
  });
}
