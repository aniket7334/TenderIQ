"use strict";
/**
 * Indian tender portals through the India relay (Vercel, Mumbai) — on the live server only.
 *
 * Render runs in Singapore. Most Indian government portals do not answer servers outside India
 * (1 Dec 2026, live Sources page: CPPP, etenders.gov.in, the NIC state portals, KPPP, AP
 * eProcurement, Gujarat Maritime Board — "Site not responding", never read once), so the live
 * site had none of their tenders. GeM had the same problem and already went through the relay.
 *
 * install() wraps axios's default adapter: a request to one of these hosts goes through the relay
 * (frontend-react/api/gem-proxy.js, same GEM_PROXY_URL / GEM_PROXY_KEY); everything else, and
 * everything when the relay is not configured (local development in India), goes directly.
 * Every reader that uses axios gets this without changes. Call it before any reader is loaded.
 */
const axiosModule = require('axios');
const axios = axiosModule.default || axiosModule;
const { relayAdapter, useProxy, PROXY_URL } = require('./gemHttp');

// Must match ALLOWED_HOSTS in frontend-react/api/gem-proxy.js (GeM itself uses gemHttp)
const HOSTS = new Set([
    'eprocure.gov.in', 'etenders.gov.in', 'defproc.gov.in',
    'coalindiatenders.nic.in', 'eprocurentpc.nic.in', 'iocletenders.nic.in',
    'tntenders.gov.in', 'etenders.kerala.gov.in', 'tendersodisha.gov.in', 'mahatenders.gov.in',
    'kppp.karnataka.gov.in', 'tender.apeprocurement.gov.in',
    'gmbports.org', 'www.gmbports.org', 'dredge-india.com', 'paradipport.gov.in', 'www.paradipport.gov.in',
    'newmangaloreport.gov.in', 'www.kamarajarport.in', 'kamarajarport.in',
    // CPPP tenders listed on GeM (gemCpppAdapter.js, gem.gov.in/cppp)
    'gem.gov.in',
]);

let installed = false;

function hostOf(config) {
    try { return new URL(axios.getUri(config)).host.toLowerCase(); } catch { return ''; }
}

function install() {
    if (installed || !useProxy) return false;
    installed = true;
    const direct = axios.getAdapter(axios.defaults.adapter);
    const relayHost = (() => { try { return new URL(PROXY_URL).host; } catch { return ''; } })();
    axios.defaults.adapter = (config) => {
        const h = hostOf(config);
        return h && h !== relayHost && HOSTS.has(h) ? relayAdapter(config) : direct(config);
    };
    console.log(`[Relay] ${HOSTS.size} Indian portal hosts go through the India relay (Mumbai)`);
    return true;
}

module.exports = { install, HOSTS };
