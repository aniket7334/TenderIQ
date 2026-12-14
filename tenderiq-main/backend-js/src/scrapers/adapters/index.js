"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getAdapter = getAdapter;
exports.listAdapterTypes = listAdapterTypes;
const genericListingAdapter_1 = require("./genericListingAdapter");
const gemAdapter_1 = require("./gemAdapter");
const cpppAdapter_1 = require("./cpppAdapter");
const irepsAdapter_1 = require("./irepsAdapter");
const etendersAdapter_1 = require("./etendersAdapter");
const { MbptAdapter } = require("./mbptAdapter");
const { DpaAdapter } = require("./dpaAdapter");
const { CopaAdapter } = require("./copaAdapter");
const { GmbAdapter } = require("./gmbAdapter");
const { KpppAdapter } = require("./kpppAdapter");
const { ApeprocAdapter } = require("./apeprocAdapter");
const { PortSitesAdapter } = require("./portSitesAdapter");
const { GemCpppAdapter } = require("./gemCpppAdapter");
const registry = new Map();
registry.set('generic', genericListingAdapter_1.GenericListingAdapter);
registry.set('gem', gemAdapter_1.GemAdapter);
registry.set('cppp', cpppAdapter_1.CpppAdapter);
registry.set('ireps', irepsAdapter_1.IrepsAdapter);
registry.set('etenders', etendersAdapter_1.EtendersAdapter);
// One organisation's tenders on CPPP (eprocure.gov.in): JNPA, Kolkata, New Mangalore …
registry.set('cppp_org', etendersAdapter_1.CpppOrgAdapter);
// One organisation on a state e-procurement portal (mahatenders, tntenders, Kerala, Odisha …)
registry.set('nic_state', etendersAdapter_1.NicStateAdapter);
// Mumbai Port Authority's own tender pages (mumbaiport.gov.in)
registry.set('mbpt', MbptAdapter);
// Deendayal Port Authority, Kandla (deendayalport.gov.in JSON API)
registry.set('dpa', DpaAdapter);
// Cochin Port Authority (cochinport.gov.in — without www)
registry.set('copa', CopaAdapter);
// Gujarat Maritime Board's own live-tenders list (gmbports.org)
registry.set('gmb', GmbAdapter);
// Karnataka Public Procurement Portal (JSON API), chosen departments
registry.set('kppp', KpppAdapter);
// Andhra Pradesh e-Procurement portal (tender.apeprocurement.gov.in), chosen departments
registry.set('apeproc', ApeprocAdapter);
// Ports' / agencies' own websites (DCI, Paradip, New Mangalore, Kamarajar) — a route besides CPPP
registry.set('port_site', PortSitesAdapter);
// CPPP tenders as listed on GeM (gem.gov.in/cppp) — public, no CAPTCHA (CPPP's own lists need one)
registry.set('gem_cppp', GemCpppAdapter);
function getAdapter(adapterType, baseUrl, config) {
    const Ctor = registry.get(adapterType) || genericListingAdapter_1.GenericListingAdapter;
    return new Ctor(baseUrl, config);
}
function listAdapterTypes() {
    return [...registry.keys()];
}
//# sourceMappingURL=index.js.map