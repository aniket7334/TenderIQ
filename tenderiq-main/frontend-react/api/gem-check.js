// Reachability check: can this Vercel region (Mumbai) reach GeM, and does GeM's bid search
// (the request the GeM reader makes, page 1 of ongoing bids) answer from here?
// Uses axios, like the reader and the relay (GeM drops fetch()'s search requests since 1 Dec 2026).
// Fixed URLs, no inputs — returns only HTTP statuses, counts and timing, no tender data.
import axios from 'axios';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

export default async function handler(_req, res) {
  const started = Date.now();
  const out = { region: process.env.VERCEL_REGION || null };
  try {
    const r = await axios.get('https://bidplus.gem.gov.in/all-bids', {
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' },
      responseType: 'text', maxRedirects: 5, validateStatus: () => true, timeout: 15000,
    });
    const body = String(r.data);
    out.gem_status = r.status;
    out.has_csrf = /csrf_bd_gem_nk/.test(body);
    const cookies = [].concat(r.headers['set-cookie'] || [])
      .map((c) => c.split(';')[0]).join('; ');

    const payload = new URLSearchParams({
      payload: JSON.stringify({
        param: { searchBid: '', searchType: 'fullText' },
        filter: { bidStatusType: 'ongoing_bids', byType: 'all', highBidValue: '', byEndDate: { from: '', to: '' }, sort: 'Bid-Start-Date-Latest' },
        page: 1,
      }),
    });
    const token = (body.match(/csrf_bd_gem_nk['"]?\s*[:=]\s*['"]?([0-9a-f]{16,})/i) || [])[1]
      || (body.match(/name="csrf_bd_gem_nk"[^>]*value="([^"]+)"/i) || [])[1];
    if (token) payload.set('csrf_bd_gem_nk', token);
    const s = await axios.post('https://bidplus.gem.gov.in/all-bids-data', payload.toString(), {
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'User-Agent': UA,
        Accept: 'application/json, text/javascript, */*; q=0.01',
        'X-Requested-With': 'XMLHttpRequest',
        Referer: 'https://bidplus.gem.gov.in/all-bids',
        Origin: 'https://bidplus.gem.gov.in',
        ...(cookies ? { Cookie: cookies } : {}),
      },
      responseType: 'text', validateStatus: () => true, timeout: 20000,
    });
    const text = String(s.data);
    out.search_status = s.status;
    out.search_type = String(s.headers['content-type'] || '');
    let docs = null;
    try {
      const d = JSON.parse(text);
      docs = d?.response?.response?.docs || d?.data?.response?.response?.docs || null;
    } catch { /* not JSON */ }
    out.search_bids = Array.isArray(docs) ? docs.length : 0;
    if (!out.search_bids) out.search_note = /TSPD|bobcmn/i.test(text) ? 'bot check page' : `${text.length} bytes, no bids`;
  } catch (err) {
    out.error = err.code || err.cause?.code || err.name || err.message;
  }
  out.ms = Date.now() - started;
  res.status(200).json(out);
}
