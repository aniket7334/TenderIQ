import React, { useEffect, useState, useCallback, useRef, Suspense } from 'react';
import { Link, useLocation, useNavigate, useNavigationType, useSearchParams } from 'react-router-dom';
import {
  ChevronUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Star,
  Eye,
  Loader2,
  FileText,
  X,
  AlertTriangle,
  RefreshCw,
  Download,
  SlidersHorizontal,
  Calculator,
  Plus,
  Globe,
  Search,
  Clock,
  Building2,
  MapPin,
  ArrowRight,
  Gavel,
  SearchX,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import api from '@/lib/api';
import { ALL_COUNTRIES, EUROPE, EUROPE_COUNTRY_NAMES, UK, UK_NATIONS, isUkRegion, isLiveRegion, WORLD_BANK, isWorldBankRegion, MIDDLE_EAST, isMiddleEastRegion, MIDDLE_EAST_COUNTRY_NAMES, SOUTH_AMERICA, isSouthAmericaRegion, SOUTH_AMERICA_COUNTRY_NAMES, NORTH_AMERICA, isNorthAmericaRegion, NORTH_AMERICA_COUNTRY_NAMES, SOUTHEAST_ASIA, isSoutheastAsiaRegion, SOUTHEAST_ASIA_COUNTRY_NAMES, wbCountryName } from '@/lib/countries';
import { formatCurrency, formatDate, getStatusColor, getStatusLabel } from '@/lib/utils';
import toast from 'react-hot-toast';
import { useLiveTenders } from '@/hooks/useLiveTenders';
import { useRefreshAll } from '@/hooks/useRefreshAll';
import RegionSelect from '@/components/ui/region-select';
import { isReverseAuction, REVERSE_AUCTION_LABEL, REVERSE_AUCTION_SHORT } from '@/lib/reverse-auction';
import { ExtendedChip } from '@/components/tender-history';
import {
  LayoutGrid as SecAll, Shovel as SecShovel, Mountain as SecMountain, Waves as SecWaves, Anchor as SecAnchor,
  Sailboat as SecSailboat, Ship as SecShip, Warehouse as SecWarehouse, Container as SecContainer, Building2 as SecBuilding,
  Droplets as SecDroplets, Droplet as SecDroplet, Filter as SecFilter, ArrowDownUp as SecArrows, Waypoints as SecPipe,
  Route as SecRoute, Drill as SecDrill, Cable as SecCable, Radar as SecRadar, LifeBuoy as SecBuoy, ShoppingCart as SecCart,
  Wrench as SecWrench, Zap as SecZap, Monitor as SecMonitor, TrainFront as SecTrain, ShieldCheck as SecShield,
  HardHat as SecHardHat, Briefcase as SecBriefcase, Compass as SecCompass, Package as SecPackage, TowerControl as SecTower,
  Hammer as SecHammer, Fence as SecFence, Construction as SecConstruction, Landmark as SecLandmark, Pickaxe as SecPickaxe, Tag as SecTag,
} from 'lucide-react';
import { RefreshAllButton } from '@/components/ui/refresh-all-button';
import { LiveStatus } from '@/components/ui/live-status';
import TitleHoverCard from '@/components/tender/title-hover-card';
import { RowsPerPage } from '@/components/ui/rows-per-page';
import { TenderListSkeleton } from '@/components/ui/skeleton';
import useAuth, { canEditTenders } from '@/hooks/useAuth';

const STATUS_OPTIONS = [
  { value: '', label: 'All Statuses' },
  { value: 'new', label: 'New' },
  { value: 'scraped', label: 'Reviewed' },
  { value: 'submitted', label: 'Submitted' },
  { value: 'awarded', label: 'Awarded' },
  // no "Closed": closed tenders are not listed anywhere (4 Dec 2026)
];

const COUNTRY_OPTIONS = [
  { value: '', label: 'All Countries', flag: '🌐' },
  { value: 'India', label: 'India', flag: '🇮🇳' },
  { value: 'USA', label: 'USA', flag: '🇺🇸' },
  { value: 'European Union', label: 'EU', flag: '🇪🇺' },
  { value: 'United Kingdom', label: 'UK', flag: '🇬🇧' },
  { value: 'UAE', label: 'UAE', flag: '🇦🇪' },
  { value: 'Saudi Arabia', label: 'Saudi Arabia', flag: '🇸🇦' },
  { value: 'Qatar', label: 'Qatar', flag: '🇶🇦' },
  { value: 'Australia', label: 'Australia', flag: '🇦🇺' },
  { value: 'Canada', label: 'Canada', flag: '🇨🇦' },
  { value: 'World Bank', label: 'World Bank', flag: '🏦' },
  { value: 'United Nations', label: 'UN', flag: '🇺🇳' },
];

const COUNTRY_MORE = [
  // Middle East
  { value: 'Oman', label: 'Oman' },
  { value: 'Kuwait', label: 'Kuwait' },
  { value: 'Bahrain', label: 'Bahrain' },
  { value: 'Jordan', label: 'Jordan' },
  { value: 'Egypt', label: 'Egypt' },
  // Africa
  { value: 'Kenya', label: 'Kenya' },
  { value: 'Nigeria', label: 'Nigeria' },
  { value: 'South Africa', label: 'South Africa' },
  { value: 'Tanzania', label: 'Tanzania' },
  { value: 'Ghana', label: 'Ghana' },
  { value: 'Ethiopia', label: 'Ethiopia' },
  { value: 'Morocco', label: 'Morocco' },
  { value: 'Algeria', label: 'Algeria' },
  { value: 'Tunisia', label: 'Tunisia' },
  { value: 'Senegal', label: 'Senegal' },
  { value: "Côte d'Ivoire", label: "Côte d'Ivoire" },
  { value: 'Uganda', label: 'Uganda' },
  { value: 'Rwanda', label: 'Rwanda' },
  { value: 'Cameroon', label: 'Cameroon' },
  { value: 'Botswana', label: 'Botswana' },
  { value: 'Zambia', label: 'Zambia' },
  // SE Asia
  { value: 'Singapore', label: 'Singapore' },
  { value: 'Malaysia', label: 'Malaysia' },
  { value: 'Indonesia', label: 'Indonesia' },
  { value: 'Philippines', label: 'Philippines' },
  { value: 'Thailand', label: 'Thailand' },
  { value: 'Vietnam', label: 'Vietnam' },
  // East Asia & Pacific
  { value: 'Japan', label: 'Japan' },
  { value: 'South Korea', label: 'South Korea' },
  { value: 'New Zealand', label: 'New Zealand' },
  // Europe (non-EU)
  { value: 'Norway', label: 'Norway' },
  { value: 'Switzerland', label: 'Switzerland' },
  { value: 'Turkey', label: 'Turkey' },
  // Americas
  { value: 'Brazil', label: 'Brazil' },
  { value: 'Mexico', label: 'Mexico' },
  { value: 'Chile', label: 'Chile' },
  { value: 'Colombia', label: 'Colombia' },
  { value: 'Peru', label: 'Peru' },
  { value: 'Argentina', label: 'Argentina' },
  { value: 'Ecuador', label: 'Ecuador' },
  { value: 'Panama', label: 'Panama' },
  // South Asia
  { value: 'Bangladesh', label: 'Bangladesh' },
  { value: 'Sri Lanka', label: 'Sri Lanka' },
  { value: 'Nepal', label: 'Nepal' },
  { value: 'Maldives', label: 'Maldives' },
  // Central Asia
  { value: 'Kazakhstan', label: 'Kazakhstan' },
  { value: 'Uzbekistan', label: 'Uzbekistan' },
  { value: 'Georgia', label: 'Georgia' },
  { value: 'Azerbaijan', label: 'Azerbaijan' },
  { value: 'Kyrgyzstan', label: 'Kyrgyzstan' },
  { value: 'Armenia', label: 'Armenia' },
  // Multilateral / dev banks
  { value: 'Asian Development Bank', label: 'Asian Development Bank' },
  { value: 'African Development Bank', label: 'African Development Bank' },
  { value: 'Inter-American Development Bank', label: 'Inter-American Dev Bank' },
  { value: 'EBRD', label: 'EBRD' },
  { value: 'AIIB', label: 'AIIB' },
  { value: 'Islamic Development Bank', label: 'Islamic Development Bank' },
  { value: 'New Development Bank', label: 'New Development Bank' },
  { value: 'European Investment Bank', label: 'European Investment Bank' },
  { value: 'KfW', label: 'KfW (Germany)' },
  { value: 'JICA', label: 'JICA (Japan)' },
  { value: 'FCDO', label: 'FCDO (UK)' },
  { value: 'USAID', label: 'USAID' },
  // Misc
  { value: 'Netherlands', label: 'Netherlands' },
  { value: 'Global', label: 'Global (Oil & Gas)' },
];

// Icon for each sector in the Sector dropdown (3 Dec 2026); anything not listed gets a tag
const SECTOR_ICONS = {
  Dredging: SecShovel, Reclamation: SecMountain, Breakwater: SecWaves, 'Marine Structures': SecConstruction, Coastal: SecWaves,
  Berth: SecShip, Jetty: SecFence, Quay: SecWarehouse, Wharf: SecContainer, Port: SecAnchor, Terminal: SecBuilding,
  Offshore: SecDroplets, 'Piling & Foundations': SecHammer, Desilting: SecFilter, 'Intake & Outfall': SecArrows,
  Pipeline: SecPipe, Tunnelling: SecRoute, Trenching: SecPickaxe, HDD: SecDrill, 'Subsea Cable': SecCable,
  'Marine Survey': SecRadar, MLD: SecDroplet, Shipping: SecShip, Dock: SecAnchor, Harbour: SecBuoy, Bridge: SecLandmark,
  'Water/Plumbing': SecDroplets, Vessel: SecSailboat, Procurement: SecCart, Maintenance: SecWrench, Electrical: SecZap,
  'IT/Software': SecMonitor, Railway: SecTrain, Security: SecShield, Road: SecRoute, Construction: SecHardHat,
  Consultancy: SecBriefcase, Waterway: SecWaves, Navigation: SecCompass, Cargo: SecPackage, Maritime: SecAnchor,
  Lighthouse: SecTower, Tugboat: SecSailboat, 'Ship Repair': SecWrench, Shipbuilding: SecShip,
};
const sectorIcon = (name) => SECTOR_ICONS[name] || SecTag;

const CATEGORY_OPTIONS = [
  { value: '', label: 'All Categories', color: 'bg-gray-100 text-gray-600' },
  { value: 'Port', label: 'Port', color: 'bg-blue-100 text-blue-700' },
  { value: 'Jetty', label: 'Jetty', color: 'bg-cyan-100 text-cyan-700' },
  { value: 'Wharf', label: 'Wharf', color: 'bg-teal-100 text-teal-700' },
  { value: 'Breakwater', label: 'Breakwater', color: 'bg-indigo-100 text-indigo-700' },
  { value: 'Harbour', label: 'Harbour', color: 'bg-sky-100 text-sky-700' },
  { value: 'Dredging', label: 'Dredging', color: 'bg-amber-100 text-amber-700' },
  // Company focus list (Nov 2026) — the server sends the full list with counts;
  // this is only the fallback when that request fails
  { value: 'Reclamation', label: 'Reclamation', color: 'bg-amber-100 text-amber-700' },
  { value: 'Marine Structures', label: 'Marine Structures', color: 'bg-blue-100 text-blue-700' },
  { value: 'Quay', label: 'Quay', color: 'bg-teal-100 text-teal-700' },
  { value: 'Terminal', label: 'Terminal', color: 'bg-sky-100 text-sky-700' },
  { value: 'Offshore', label: 'Offshore', color: 'bg-indigo-100 text-indigo-700' },
  { value: 'Piling & Foundations', label: 'Piling & Foundations', color: 'bg-slate-100 text-slate-700' },
  { value: 'Desilting', label: 'Desilting', color: 'bg-amber-100 text-amber-700' },
  { value: 'Intake & Outfall', label: 'Intake & Outfall', color: 'bg-cyan-100 text-cyan-700' },
  { value: 'Pipeline', label: 'Pipeline', color: 'bg-slate-100 text-slate-700' },
  { value: 'Tunnelling', label: 'Tunnelling', color: 'bg-stone-100 text-stone-700' },
  { value: 'Trenching', label: 'Trenching', color: 'bg-stone-100 text-stone-700' },
  { value: 'HDD', label: 'HDD (directional drilling)', color: 'bg-orange-100 text-orange-700' },
  { value: 'Subsea Cable', label: 'Subsea Cable', color: 'bg-violet-100 text-violet-700' },
  { value: 'Marine Survey', label: 'Marine Survey', color: 'bg-lime-100 text-lime-700' },
  { value: 'MLD', label: 'MLD (water plants)', color: 'bg-blue-100 text-blue-700' },
  { value: 'Maritime', label: 'Maritime', color: 'bg-blue-100 text-blue-700' },
  { value: 'Dock', label: 'Dock', color: 'bg-slate-100 text-slate-700' },
  { value: 'Berth', label: 'Berth', color: 'bg-violet-100 text-violet-700' },
  { value: 'Shipping', label: 'Shipping', color: 'bg-emerald-100 text-emerald-700' },
  { value: 'Cargo', label: 'Cargo', color: 'bg-orange-100 text-orange-700' },
  { value: 'Vessel', label: 'Vessel', color: 'bg-purple-100 text-purple-700' },
  { value: 'Tugboat', label: 'Tugboat', color: 'bg-rose-100 text-rose-700' },
  { value: 'Navigation', label: 'Navigation', color: 'bg-lime-100 text-lime-700' },
  { value: 'Coastal', label: 'Coastal', color: 'bg-cyan-100 text-cyan-700' },
  { value: 'Waterway', label: 'Waterway', color: 'bg-blue-100 text-blue-700' },
  { value: 'Shipbuilding', label: 'Shipbuilding', color: 'bg-fuchsia-100 text-fuchsia-700' },
  { value: 'Ship Repair', label: 'Ship Repair', color: 'bg-pink-100 text-pink-700' },
  { value: 'Railway', label: 'Railway', color: 'bg-red-100 text-red-700' },
  { value: 'Construction', label: 'Construction', color: 'bg-orange-100 text-orange-700' },
  { value: 'Road', label: 'Road', color: 'bg-gray-100 text-gray-700' },
  { value: 'Maintenance', label: 'Maintenance', color: 'bg-green-100 text-green-700' },
  { value: 'Consultancy', label: 'Consultancy', color: 'bg-indigo-100 text-indigo-700' },
  { value: 'Procurement', label: 'Procurement', color: 'bg-emerald-100 text-emerald-700' },
];

/** Small label for tenders matching the company keyword list (listed first); dredging = first of all. */
const FocusLabel = ({ dredging = false }) => (dredging ? (
  <span
    title="Dredging or dredging-related work — your first priority, listed first of all"
    className="inline-flex items-center rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800"
  >
    Dredging
  </span>
) : (
  <span
    title="Matches your focus keywords — listed first"
    className="inline-flex items-center rounded-md border border-brand-200 bg-brand-50 px-1.5 py-0.5 text-[10px] font-semibold text-brand-700"
  >
    Focus
  </span>
));

/** Deadline already passed? (No deadline = not shown as closed.) */
const isClosedTender = (t) => !!t.submission_deadline && new Date(t.submission_deadline).getTime() < Date.now();

/*
 * Tenders list, card view: one tender per card — number, sector / status / reference chips, the place
 * on the right; the title; closing date with days left (orange when 3 days or less) and the value;
 * the buyer; the source; View tender, shortlist and download. Only fields the list already has.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
function TenderCard({ tender, number, onOpen, onShortlist, canEdit }) {
  // A click anywhere on the card opens the tender (3 Dec 2026). Its own buttons and links (title,
  // View tender, star, download) keep their own action, and selecting text does not open it.
  const openFromCard = (e) => {
    if (e.target.closest('button, a, input, select, label')) return;
    if (window.getSelection()?.toString()) return;
    onOpen(tender.id);
  };
  const cats = (tender.categories || [tender.category]).filter(Boolean).slice(0, 2);
  const deadline = tender.submission_deadline ? new Date(tender.submission_deadline) : null;
  const closed = isClosedTender(tender);
  const daysLeft = deadline && !closed ? Math.ceil((deadline.getTime() - Date.now()) / DAY_MS) : null;
  const soon = daysLeft != null && daysLeft <= 3;
  // GeM reverse auction: a short final price round of an earlier bid, labelled as such
  const auction = isReverseAuction(tender);
  const country = tender.country;
  const city = tender.city && country && tender.city.toLowerCase() !== country.toLowerCase() ? tender.city : '';
  // no city known: the state (GeM: the delivery state from the bid document) — "Kerala, India", not just "India"
  const region = city || (tender.state && tender.state !== country ? tender.state : '');
  const place = [region, country].filter(Boolean).join(', ') || tender.location;
  // "Shortlisted" only when a person starred it (is_shortlisted); otherwise the tender's status
  const statusText = tender.is_live ? 'Live' : tender.is_shortlisted ? 'Shortlisted' : getStatusLabel(tender.internal_status || tender.status);
  const statusCls = tender.is_live ? 'border-gray-200 text-gray-600' : getStatusColor(tender.is_shortlisted ? 'interested' : (tender.internal_status || tender.status));
  return (
    <li
      onClick={openFromCard}
      className="cursor-pointer rounded-xl border border-gray-200 bg-white p-4 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:border-brand-200 hover:shadow-xl hover:shadow-brand-500/15 active:translate-y-0 active:shadow-md active:shadow-brand-500/10 sm:p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:gap-5">
        <div className="flex min-w-0 flex-1 gap-3">
          <span className="w-7 flex-shrink-0 pt-0.5 text-base font-bold text-gray-900">{number}.</span>
          <div className="min-w-0 flex-1">
            {/* chips: sector(s), status, reference, focus */}
            <div className="flex flex-wrap items-center gap-1.5">
              {cats.map((c) => (
                <span key={c} className="rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-medium text-gray-700">{c}</span>
              ))}
              <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${statusCls}`}>{statusText}</span>
              {tender.reference_number && (
                <span className="max-w-[16rem] truncate rounded-full bg-gray-100 px-2.5 py-0.5 font-mono text-xs text-gray-600" title={tender.reference_number}>
                  #{tender.reference_number}
                </span>
              )}
              {tender.priority_level >= 3 && <FocusLabel dredging={tender.priority_level >= 5} />}
              {auction && (
                <span
                  title={REVERSE_AUCTION_SHORT}
                  className="inline-flex items-center gap-1 rounded-md border border-violet-200 bg-violet-50 px-1.5 py-0.5 text-[10px] font-semibold text-violet-700"
                >
                  <Gavel className="h-3 w-3" /> {REVERSE_AUCTION_LABEL}
                </span>
              )}
            </div>
            {/* title */}
            <button type="button" onClick={() => onOpen(tender.id)} className="mt-2 block text-left text-[15px] font-semibold leading-snug text-gray-900 hover:text-brand-700">
              <span className="line-clamp-2">{tender.title}</span>
            </button>
            {/* closing date and value */}
            <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
              {deadline && (
                <span className={`inline-flex items-center gap-1.5 font-semibold ${closed ? 'text-gray-500' : soon ? 'text-orange-600' : 'text-gray-700'}`}>
                  <Clock className="h-4 w-4" />
                  {closed
                    ? `Closed ${formatDate(tender.submission_deadline, 'MMM dd, yyyy')}`
                    : `${auction ? 'Auction ends' : 'Closes'} ${formatDate(tender.submission_deadline, 'MMM dd, yyyy')} · ${daysLeft <= 0 ? 'today' : `${daysLeft} day${daysLeft === 1 ? '' : 's'} left`}`}
                </span>
              )}
              {/* the portal gave more time */}
              <ExtendedChip tender={tender} />
              {tender.deadline_extended_from && (
                <span className="text-xs text-gray-400 line-through" title="Original deadline">{formatDate(tender.deadline_extended_from, 'MMM dd')}</span>
              )}
              {tender.estimated_value ? (
                <span className="font-semibold text-gray-700">
                  {formatCurrency(tender.estimated_value, tender.currency || tender.estimated_cost_currency || 'INR', tender.country)}
                </span>
              ) : null}
              {/* EMD (GeM: from the bid document) */}
              {tender.emd_amount ? (
                <span className="text-xs font-medium text-gray-500">EMD {formatCurrency(tender.emd_amount, 'INR', tender.country)}</span>
              ) : tender.emd_required === 'No' ? (
                <span className="text-xs text-gray-400">No EMD</span>
              ) : null}
            </div>
            {/* buyer */}
            {tender.organization && (
              <p className="mt-2 flex items-start gap-1.5 text-sm text-gray-600">
                <Building2 className="mt-0.5 h-4 w-4 flex-shrink-0 text-gray-400" />
                <span className="line-clamp-1">{tender.organization}</span>
              </p>
            )}
            {/* source */}
            {(tender.source_name || tender.also_on?.length > 0) && (
              <p className="mt-1.5 flex items-start gap-1.5 text-sm text-gray-700">
                <Globe className="mt-0.5 h-4 w-4 flex-shrink-0 text-gray-400" />
                <span className="min-w-0">
                  {tender.source_name && <span className="font-medium">{tender.source_name}</span>}
                  {tender.also_on?.length > 0 && (
                    <span className="text-xs text-gray-500"> · also on {tender.also_on.map((a) => a.source_name).join(', ')}</span>
                  )}
                </span>
              </p>
            )}
          </div>
        </div>
        {/* right: place, View tender, actions */}
        <div className="flex flex-shrink-0 flex-wrap items-center gap-2 pl-10 sm:flex-col sm:flex-nowrap sm:items-end sm:pl-0">
          {place && (
            <span className="inline-flex max-w-[14rem] items-center gap-1 rounded-full bg-gray-100 px-2.5 py-1 text-xs font-medium text-gray-700" title={place}>
              <MapPin className="h-3.5 w-3.5 flex-shrink-0 text-gray-500" />
              <span className="truncate">{place}</span>
            </span>
          )}
          <div className="flex w-full items-center gap-1.5 sm:w-auto sm:flex-col sm:items-end sm:gap-2">
            <button
              type="button"
              onClick={() => onOpen(tender.id)}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-brand-500 bg-brand-gradient px-4 py-2 text-sm font-semibold text-white shadow-md shadow-brand-500/30 transition-all hover:shadow-lg hover:shadow-brand-500/40 active:scale-[0.98]"
            >
              View tender <ArrowRight className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={(e) => onShortlist(tender.id, e)}
                title={tender.is_shortlisted ? 'Remove from shortlist' : 'Shortlist tender'}
                className={`${tender.is_live || !canEdit ? 'hidden ' : ''}rounded-lg p-1.5 transition-colors ${tender.is_shortlisted ? 'text-amber-500 hover:bg-amber-50' : 'text-gray-400 hover:bg-amber-50 hover:text-amber-500'}`}
              >
                <Star className="h-4 w-4" fill={tender.is_shortlisted ? 'currentColor' : 'none'} />
              </button>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); if (tender.source_url) window.open(tender.source_url, '_blank'); }}
                disabled={!tender.source_url}
                title="Download / open source"
                className="rounded-lg p-1.5 text-gray-400 transition-colors hover:bg-blue-50 hover:text-blue-600 disabled:opacity-40"
              >
                <Download className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </li>
  );
}

function TendersPageContent() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigationType = useNavigationType();
  const [tenders, setTenders] = useState([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [sources, setSources] = useState([]);
  const [regionFacets, setRegionFacets] = useState([]);
  // Live count of open Europe tenders (TED) — counted, not stored
  const [europeTotal, setEuropeTotal] = useState(null);
  const [ukTotal, setUkTotal] = useState(null);
  const [wbTotal, setWbTotal] = useState(null);
  const [wbCountries, setWbCountries] = useState([]);
  const [meTotal, setMeTotal] = useState(null);
  const [meCountries, setMeCountries] = useState([]);
  const [saTotal, setSaTotal] = useState(null);
  const [saCountries, setSaCountries] = useState([]);
  const [naTotal, setNaTotal] = useState(null);
  const [naCountries, setNaCountries] = useState([]);
  const [seaTotal, setSeaTotal] = useState(null);
  const [seaCountries, setSeaCountries] = useState([]);
  // Which live regions are switched on in Admin → Sources
  const [liveActive, setLiveActive] = useState({ ted: true, fts: true, worldbank: true, mideast: true, southamerica: true, northamerica: true, southeastasia: true });
  const [sectorFacets, setSectorFacets] = useState([]);
  // Live regions: { complete, total, default_label, counts: { sector: n } } for the Sector dropdown
  const [liveSectors, setLiveSectors] = useState(null);
  // Tender counts per country / nation of the live regions ({ Germany: 2726, 'Middle East: Jordan': 361 … })
  const [regionCounts, setRegionCounts] = useState({});
  // What the search text was understood as ("region: Portugal", "source: CPPP", "status: open")
  const [searchIntent, setSearchIntent] = useState(null);
  const [showFilters, setShowFilters] = useState(false);

  const [selectedCategory, setSelectedCategory] = useState(searchParams.get('category') || '');
  const [selectedCountry, setSelectedCountry] = useState(searchParams.get('country') || '');
  // Europe (TED) and UK (Find a Tender) regions are loaded live (not stored); they can also filter by city
  // Viewers are read-only (no shortlist stars)
  const canEdit = canEditTenders(useAuth((s) => s.user));
  // Extract costs: managers and admins only (the server refuses other roles)
  const canExtractCosts = ['admin', 'manager'].includes(useAuth((s) => s.user?.role));
  const europeMode = isLiveRegion(selectedCountry);
  const ukMode = isUkRegion(selectedCountry);
  const wbMode = isWorldBankRegion(selectedCountry);
  const meMode = isMiddleEastRegion(selectedCountry);
  const saMode = isSouthAmericaRegion(selectedCountry);
  const naMode = isNorthAmericaRegion(selectedCountry);
  const seaMode = isSoutheastAsiaRegion(selectedCountry);
  const [selectedCity, setSelectedCity] = useState(searchParams.get('city') || '');
  const [cityInput, setCityInput] = useState(searchParams.get('city') || '');
  const [liveInfo, setLiveInfo] = useState(null);
  // How the server understood the search (topic or words + synonyms)
  const [searchUnderstood, setSearchUnderstood] = useState(null);
  // With a search: how many results are still open (they are listed first)
  const [openTotal, setOpenTotal] = useState(null);
  // Tenders are listed as cards only (3 Dec 2026; the Table layout and row-spacing switch were removed).
  // The table code below stays for now but is not shown.
  const layout = 'cards';
  const density = 'relaxed';
  const [filters, setFilters] = useState({
    search: searchParams.get('search') || '',
    status: searchParams.get('status') || '',
    source_id: searchParams.get('source_id') ? Number(searchParams.get('source_id')) : undefined,
    state: searchParams.get('state') || '',
    emd: searchParams.get('emd') || '',
    date_from: searchParams.get('date_from') || '',
    date_to: searchParams.get('date_to') || '',
    min_value: searchParams.get('min_value') || undefined,
    max_value: searchParams.get('max_value') || undefined,
    page: Number(searchParams.get('page')) || 1,
    page_size: 20,
    sort_by: searchParams.get('sort_by') || 'created_at',
    sort_order: searchParams.get('sort_order') || 'desc',
  });

  // The header search bar navigates to /tenders?search=…; apply it whenever it
  // changes, even when this page is already open.
  const urlSearch = searchParams.get('search') || '';
  useEffect(() => {
    setFilters((prev) => (prev.search === urlSearch ? prev : { ...prev, search: urlSearch, page: 1 }));
  }, [urlSearch]);

  /* ---- Back to the same list ----
   * The address always describes the list on screen (search, region, city, sector,
   * filters, sort, page), so the browser's Back button, the tender page's "Back to
   * results" and a refresh all bring back the same results. The scroll position is
   * remembered per list address (sessionStorage) and restored when coming back. */
  useEffect(() => {
    const p = new URLSearchParams();
    if (filters.search) p.set('search', filters.search);
    if (selectedCountry) p.set('country', selectedCountry);
    if (europeMode && selectedCity) p.set('city', selectedCity);
    if (selectedCategory) p.set('category', selectedCategory);
    if (filters.status) p.set('status', filters.status);
    if (filters.source_id) p.set('source_id', String(filters.source_id));
    if (filters.state) p.set('state', filters.state);
    if (filters.emd) p.set('emd', filters.emd);
    if (filters.date_from) p.set('date_from', filters.date_from);
    if (filters.date_to) p.set('date_to', filters.date_to);
    if (filters.min_value) p.set('min_value', String(filters.min_value));
    if (filters.max_value) p.set('max_value', String(filters.max_value));
    if (filters.sort_by && filters.sort_by !== 'created_at') p.set('sort_by', filters.sort_by);
    if (filters.sort_order && filters.sort_order !== 'desc') p.set('sort_order', filters.sort_order);
    if (filters.page > 1) p.set('page', String(filters.page));
    if (p.toString() !== searchParams.toString()) setSearchParams(p, { replace: true, state: location.state });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters, selectedCategory, selectedCountry, selectedCity, europeMode]);

  const listUrl = location.pathname + location.search;
  const scrollKey = (url) => `tenderiq:listScroll:${url}`;
  const scroller = () => document.querySelector('main');
  // Remember where the list is scrolled to (for this exact list address)
  useEffect(() => {
    const main = scroller();
    if (!main) return undefined;
    let raf = 0;
    const save = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        try { sessionStorage.setItem(scrollKey(listUrl), String(main.scrollTop)); } catch { /* storage full / blocked */ }
      });
    };
    main.addEventListener('scroll', save, { passive: true });
    return () => { main.removeEventListener('scroll', save); cancelAnimationFrame(raf); };
  }, [listUrl]);
  // Coming back (browser Back, or "Back to results"): scroll to where the user was
  const restoredRef = useRef(false);
  const comingBack = navigationType === 'POP' || !!location.state?.backToList;
  useEffect(() => {
    if (restoredRef.current || loading || !comingBack) return;
    restoredRef.current = true;
    const y = Number(sessionStorage.getItem(scrollKey(listUrl)) || 0);
    const main = scroller();
    if (main && y > 0) requestAnimationFrame(() => { main.scrollTop = y; });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, tenders]);
  /** Open a tender, remembering this list (for its "Back to results" button). */
  const openTender = (id, hash = '') => {
    rememberList(id);
    navigate(`/tenders/${id}${hash}`, { state: { fromList: listUrl } });
  };
  const rememberList = (id) => {
    try {
      sessionStorage.setItem(`tenderiq:fromList:${id}`, listUrl);
      const main = scroller();
      if (main) sessionStorage.setItem(scrollKey(listUrl), String(main.scrollTop));
    } catch { /* ignore */ }
  };

  // silent: refresh the list in place (live updates) without the loading state
  const fetchTenders = useCallback(async (silent = false) => {
    try {
      if (silent !== true) setLoading(true);
      setError(null);
      const params = {};
      if (filters.search) params.search = filters.search;
      if (filters.status) params.internal_status = filters.status;
      if (filters.source_id) params.source_id = filters.source_id;
      if (filters.state) params.state = filters.state;
      if (filters.emd) params.emd = filters.emd;
      if (filters.date_from) params.date_from = filters.date_from;
      if (filters.date_to) params.date_to = filters.date_to;
      if (filters.min_value) params.min_value = filters.min_value;
      if (filters.max_value) params.max_value = filters.max_value;
      if (selectedCategory) params.category = selectedCategory;
      if (selectedCountry) params.country = selectedCountry;
      if (europeMode && selectedCity) params.city = selectedCity;
      params.page = filters.page || 1;
      params.page_size = filters.page_size || 20;
      if (filters.sort_by) params.sort_by = filters.sort_by;
      if (filters.sort_order) params.sort_order = filters.sort_order;
      // Dredging, marine, pipeline and shipping tenders first, then the chosen order
      params.priority_first = 1;

      const res = await api.get('/tenders', { params });
      setTenders(res.data.items);
      setSearchIntent(res.data.search_intent?.length ? { parts: res.data.search_intent, region: res.data.search_region } : null);
      setLiveInfo(res.data.live_source ? { source: res.data.live_source, defaultSectors: res.data.default_sectors, syncedAt: res.data.synced_at, inactive: !!res.data.inactive, detail: res.data.detail, loadingCountries: res.data.loading_countries || [] } : null);
      setTotal(res.data.total);
      setSearchUnderstood(res.data.search_understood || null);
      setOpenTotal(typeof res.data.open_total === 'number' ? res.data.open_total : null);
      setTotalPages(res.data.total_pages);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load tenders';
      setError(message);
    } finally {
      setLoading(false);
    }
  }, [filters, selectedCategory, selectedCountry, selectedCity, europeMode]);

  const fetchSources = useCallback(async () => {
    try {
      const res = await api.get('/sources');
      setSources(res.data.items || res.data || []);
    } catch {
      // non-critical
    }
  }, []);

  const facetRetries = useRef(0);
  const fetchFacetsRef = useRef(null);
  const fetchFacets = useCallback(async () => {
    try {
      const res = await api.get('/tenders/facets');
      setRegionFacets(res.data.regions || []);
      setEuropeTotal(res.data.europe_total ?? null);
      setUkTotal(res.data.uk_total ?? null);
      setWbTotal(res.data.worldbank_total ?? null);
      setWbCountries(res.data.worldbank_countries || []);
      setMeTotal(res.data.mideast_total ?? null);
      setMeCountries(res.data.mideast_countries || []);
      setSaTotal(res.data.southamerica_total ?? null);
      setSaCountries(res.data.southamerica_countries || []);
      setNaTotal(res.data.northamerica_total ?? null);
      setNaCountries(res.data.northamerica_countries || []);
      setSeaTotal(res.data.southeastasia_total ?? null);
      setSeaCountries(res.data.southeastasia_countries || []);
      if (res.data.live_active) setLiveActive(res.data.live_active);
      setSectorFacets(res.data.sectors || []);
      setRegionCounts(res.data.region_counts?.counts || {});
      if (res.data.region_counts && !res.data.region_counts.complete && (facetRetries.current += 1) < 15) {
        setTimeout(() => fetchFacetsRef.current?.(), 5000);
      }
    } catch {
      // non-critical — dropdowns fall back to hardcoded lists
    }
  }, []);

  fetchFacetsRef.current = fetchFacets;

  useEffect(() => {
    fetchTenders();
  }, [fetchTenders]);

  // Live region chosen: every sector's count for it (asked again every few seconds until
  // the server has counted them all — TED needs one small request per sector)
  useEffect(() => {
    setLiveSectors(null);
    if (!europeMode || !selectedCountry) return undefined;
    let stopped = false;
    let timer = null;
    let tries = 0;
    const load = async () => {
      try {
        const res = await api.get('/tenders/sector-counts', { params: { country: selectedCountry, wait: 1500 } });
        if (stopped || res.data?.database) return;
        setLiveSectors(res.data);
        if (!res.data.complete && tries++ < 20) timer = setTimeout(load, 4000);
      } catch {
        // non-critical: the dropdown just shows no counts
      }
    };
    load();
    return () => { stopped = true; clearTimeout(timer); };
  }, [europeMode, selectedCountry]);

  // Live: new GeM tenders show up in the list by themselves
  // Live regions (TED / Find a Tender / World Bank): re-check every minute while the page
  // is open. The server refreshes each source every 5 minutes, so this costs the source nothing.
  const seenLiveIds = useRef(null);
  useEffect(() => {
    seenLiveIds.current = null;
    if (!europeMode) return undefined;
    const tick = () => {
      if (document.visibilityState !== 'visible') return;
      fetchTenders(true);
      // Middle East portals still loading after a server start: keep the dropdown counts current too
      if (meMode || saMode || naMode || seaMode) fetchFacets();
    };
    const timer = setInterval(tick, 60 * 1000);
    return () => clearInterval(timer);
  }, [europeMode, meMode, saMode, naMode, seaMode, fetchTenders, fetchFacets]);
  useEffect(() => {
    if (!europeMode || !liveInfo) return;
    const ids = new Set(tenders.map((t) => t.id));
    if (seenLiveIds.current && (filters.page || 1) === 1) {
      const fresh = [...ids].filter((id) => !seenLiveIds.current.has(id)).length;
      if (fresh > 0) toast.success(`${fresh} new ${liveInfo.source} tender${fresh === 1 ? '' : 's'}`, { id: 'live-region-new' });
    }
    seenLiveIds.current = new Set([...(seenLiveIds.current || []), ...ids]);
  }, [tenders]); // eslint-disable-line react-hooks/exhaustive-deps

  const { sync } = useLiveTenders((count) => {
    if (europeMode) return; // new GeM tenders don't change the live TED view
    fetchTenders(true);
    fetchFacets();
    toast.success(`${count.toLocaleString()} new tender${count === 1 ? '' : 's'} added`, { id: 'live-new' });
  });

  // Refresh button (shared with the Dashboard): admins fetch from every source and the list
  // reloads as new tenders come in; others (and the live Europe / UK / World Bank views) just reload.
  const refreshAll = useRefreshAll(() => { fetchTenders(true); fetchFacets(); });

  useEffect(() => {
    fetchSources();
    fetchFacets();
  }, [fetchSources, fetchFacets]);

  const updateFilter = (key, value) => {
    setFilters((prev) => ({ ...prev, [key]: value, page: key === 'page' ? value : 1 }));
  };

  const handleSort = (column) => {
    setFilters((prev) => ({
      ...prev,
      sort_by: column,
      sort_order: prev.sort_by === column && prev.sort_order === 'asc' ? 'desc' : 'asc',
      page: 1,
    }));
  };

  const handleShortlist = async (tenderId, e) => {
    e.preventDefault();
    e.stopPropagation();
    // Star toggles: shortlist, or remove from the shortlist if already starred
    const current = tenders.find((t) => t.id === tenderId);
    // Shortlisted = the star (is_shortlisted), set only by a person (4 Dec 2026)
    const next = !current?.is_shortlisted;
    try {
      await api.patch(`/tenders/${tenderId}`, { is_shortlisted: next });
      setTenders((prev) =>
        prev.map((t) => (t.id === tenderId ? { ...t, is_shortlisted: next } : t)),
      );
      toast.success(next ? 'Added to Shortlisted' : 'Removed from Shortlisted', { id: 'shortlist' });
    } catch {
      // error handled by interceptor
    }
  };

  const clearFilters = () => {
    setSelectedCategory('');
    setSelectedCountry('');
    setSelectedCity('');
    setCityInput('');
    setFilters({
      search: '',
      status: '',
      source_id: undefined,
      state: '',
      emd: '',
      date_from: '',
      date_to: '',
      min_value: undefined,
      max_value: undefined,
      page: 1,
      page_size: 20,
      sort_by: 'created_at',
      sort_order: 'desc',
    });
    // Also drop ?search= so the header search box clears
    if (urlSearch) navigate('/tenders', { replace: true });
  };

  const SortIcon = ({ column }) => {
    if (filters.sort_by !== column) return <ChevronUp className="h-3 w-3 text-gray-300" />;
    return filters.sort_order === 'asc' ? (
      <ChevronUp className="h-3 w-3 text-blue-600" />
    ) : (
      <ChevronDown className="h-3 w-3 text-blue-600" />
    );
  };

  const handleDownloadCSV = () => {
    if (!tenders.length) return;
    const headers = ['Title', 'Reference No', 'Client', 'Category', 'Source', 'Estimated Value', 'Deadline', 'Status', 'Location', 'Source URL'];
    const rows = tenders.map((t) => [
      `"${(t.title || '').replace(/"/g, '""')}"`,
      `"${t.reference_number || ''}"`,
      `"${(t.organization || '').replace(/"/g, '""')}"`,
      `"${t.category || ''}"`,
      `"${t.source_name || ''}"`,
      t.estimated_value || '',
      t.submission_deadline || '',
      t.internal_status || t.status || '',
      `"${[t.city, t.state, t.location].filter(Boolean).join(', ')}"`,
      t.source_url || '',
    ]);
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tenders_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const [extracting, setExtracting] = useState(false);
  const [extractResult, setExtractResult] = useState(null);

  const handleExtractCosts = async () => {
    try {
      setExtracting(true);
      setExtractResult(null);
      const res = await api.post('/extract-costs');
      const d = res.data;
      setExtractResult(`Checked ${d.checked_on_portal} tenders on their portals: ${d.updated_from_portal} got an EMD or estimated cost from the tender${d.from_tender_text ? `, ${d.from_tender_text} from the tender's own text` : ''}. Amounts are only what each tender states — nothing is estimated. Open tenders still without a stated cost: ${d.still_without_cost} of ${d.open_tenders} (most GeM bids don't publish one); click again to check more.`);
      fetchTenders();
    } catch (err) {
      setExtractResult(err instanceof Error ? err.message : 'Failed to extract costs');
    } finally {
      setExtracting(false);
    }
  };

  const hasActiveFilters =
    filters.status || filters.source_id || filters.state || filters.emd || filters.date_from || filters.date_to || filters.min_value || filters.max_value || selectedCategory || selectedCountry || filters.search;

  const activeFilterCount = [
    filters.status,
    filters.source_id,
    filters.state,
    filters.emd,
    filters.date_from,
    filters.date_to,
    filters.min_value,
    filters.max_value,
    selectedCategory,
    selectedCountry,
    filters.search,
  ].filter(Boolean).length;

  const fromIdx = total ? (filters.page - 1) * filters.page_size + 1 : 0;
  // Divider before the first closed tender (search results list open ones first)
  const firstClosedIdx = (() => {
    if (!filters.search || openTotal === null || openTotal >= total) return -1;
    const i = tenders.findIndex(isClosedTender);
    if (i < 0) return -1;
    // On a later page the closed group may start at the very first row
    return i > 0 || fromIdx - 1 === openTotal ? i : -1;
  })();
  const closedDividerText = `Closed tenders — deadline passed (${(total - (openTotal || 0)).toLocaleString()})`;
  const toIdx = Math.min(filters.page * filters.page_size, total);

  // Density-driven row padding
  const rowPad = density === 'compact' ? 'py-2.5' : density === 'standard' ? 'py-4' : 'py-6';

  // Compact pagination range "1 2 3 … N"
  const pageNumbers = (() => {
    const cur = filters.page ?? 1;
    const last = Math.max(1, totalPages);
    if (last <= 7) return Array.from({ length: last }, (_, i) => i + 1);
    if (cur <= 3) return [1, 2, 3, '…', last];
    if (cur >= last - 2) return [1, '…', last - 2, last - 1, last];
    return [1, '…', cur - 1, cur, cur + 1, '…', last];
  })();

  // Status → label + colour for top-of-table badges
  const statusBadge = (raw) => {
    const s = (raw || 'new').toLowerCase();
    if (['new', 'open', 'scraped', 'live'].includes(s))
      return { label: 'OPEN', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20' };
    if (['interested', 'shortlisted', 'reviewing', 'review', 'in_review'].includes(s))
      return { label: 'UNDER REVIEW', cls: 'bg-blue-50 text-blue-700 ring-blue-600/20' };
    if (['pending', 'awaiting', 'submitted'].includes(s))
      return { label: 'PENDING', cls: 'bg-amber-50 text-amber-700 ring-amber-600/20' };
    if (['awarded', 'won'].includes(s))
      return { label: 'AWARDED', cls: 'bg-violet-50 text-violet-700 ring-violet-600/20' };
    if (['closed', 'lost', 'rejected'].includes(s))
      return { label: 'CLOSED', cls: 'bg-gray-100 text-gray-600 ring-gray-500/20' };
    return { label: getStatusLabel(s).toUpperCase(), cls: 'bg-gray-100 text-gray-600 ring-gray-500/20' };
  };


  return (
    <div className="space-y-4 pb-20">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-gray-900 sm:text-2xl">Global Tenders</h1>
          {europeMode && liveInfo ? (
            <LiveStatus sync={{ last_success_at: liveInfo.syncedAt }} label={liveInfo.source} className="mt-1" />
          ) : (
            <LiveStatus sync={sync} className="mt-1" />
          )}
        </div>
        <RefreshAllButton {...refreshAll} />
      </div>

      {/* Top control row: Advanced Filters | density | results | Export / Extract costs */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setShowFilters(!showFilters)}
            className="inline-flex items-center gap-2 rounded-lg bg-brand-500 bg-brand-gradient px-4 py-2 text-sm font-semibold text-white shadow-sm shadow-brand-500/30 focus:outline-none focus:ring-2 focus:ring-gray-400"
          >
            <SlidersHorizontal className="h-4 w-4" />
            Advanced Filters
            {activeFilterCount > 0 && (
              <span className="ml-1 rounded-full bg-white/20 px-1.5 text-[11px] font-semibold">
                {activeFilterCount}
              </span>
            )}
          </button>

          <span className="hidden h-6 w-px bg-gray-200 lg:block" />
          <p className="text-sm text-gray-500">
            Viewing <span className="font-medium text-gray-900">{fromIdx}-{toIdx}</span> of{' '}
            <span className="font-medium text-gray-900">{total.toLocaleString()}</span> results
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="md"
            onClick={handleDownloadCSV}
            disabled={!tenders.length}
          >
            <Download className="h-4 w-4" />
            Export CSV
          </Button>
          {canExtractCosts && (
            <Button
              variant="outline"
              size="md"
              onClick={handleExtractCosts}
              loading={extracting}
              disabled={extracting}
              title="Fill in EMD and estimated cost from each tender itself: its portal's EMD and value fields, GeM's bid document, or its own text where it states the estimated cost. Nothing is estimated; a tender that states no value shows Not stated."
            >
              <Calculator className="h-4 w-4" />
              Extract costs
            </Button>
          )}
        </div>
      </div>

      {extractResult && (
        <div className="rounded-lg bg-blue-50 border border-blue-200 px-4 py-2 text-sm text-blue-700">
          {extractResult}
        </div>
      )}

      {/* How the search was understood: a whole topic from the keyword list, or
          words (each with its synonyms / plurals) that must all appear */}
      {filters.search && searchUnderstood && searchUnderstood.groups?.length > 0 && (
        <div className="flex items-start gap-2 rounded-lg border border-gray-200 bg-white px-4 py-2.5 text-sm text-gray-600">
          <Search className="mt-0.5 h-4 w-4 flex-shrink-0 text-gray-400" />
          <p className="min-w-0">
            <span className="font-medium text-gray-900">Searching for “{filters.search}”</span>
            {searchUnderstood.topic ? ' — any of: ' : ' — '}
            {searchUnderstood.topic
              ? searchUnderstood.groups[0].slice(0, 12).join(', ') + (searchUnderstood.groups[0].length > 12 ? ' …' : '')
              : searchUnderstood.groups
                  .map((g) => (g.length > 1 ? `(${g.slice(0, 4).join(' / ')})` : g[0]))
                  .join(' + ')}
            <span className="text-gray-400"> · in titles, work descriptions, buyers and places; bid numbers too</span>
            {openTotal !== null && (
              <span className="mt-1 block text-gray-700">
                {/* only open tenders are listed (closed ones are hidden everywhere, 4 Dec 2026) */}
                <span className="font-medium text-gray-900">{openTotal.toLocaleString()} open tender{openTotal === 1 ? '' : 's'}</span> found
              </span>
            )}
          </p>
        </div>
      )}

      {/* Region / Sector / Contract Value filter card — on phones it stays folded
          until "Advanced Filters" is tapped, so the tender list is visible first */}
      <div className={`${showFilters ? 'block' : 'hidden'} rounded-xl border border-gray-200 bg-gray-50/60 p-4 shadow-sm sm:p-5 md:block`}>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:items-end lg:grid-cols-[1fr_1fr_1fr_auto]">
          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-gray-500">
              Region
            </label>
            {/* Modern Region dropdown with real flags and search (3 Dec 2026); same groups and counts as before */}
            <RegionSelect
              value={selectedCountry}
              onChange={(v) => {
                setSelectedCountry(v);
                setSelectedCity('');
                setCityInput('');
                setFilters((prev) => ({ ...prev, page: 1 }));
              }}
              allOption={{
                value: '',
                label: 'All Regions',
                icon: 'globe',
                count: regionFacets.length > 0 ? regionFacets.reduce((s, r) => s + r.count, 0) : undefined,
              }}
              groups={(() => {
                const flagOf = (name) => ALL_COUNTRIES.find((c) => c.value === name)?.flag;
                const NATION_FLAGS = {
                  England: '🏴󠁧󠁢󠁥󠁮󠁧󠁿',
                  Scotland: '🏴󠁧󠁢󠁳󠁣󠁴󠁿',
                  Wales: '🏴󠁧󠁢󠁷󠁬󠁳󠁿',
                  'Northern Ireland': '🇬🇧',
                };
                const liveCount = (c) =>
                  c.status === 'not working' ? 'not working'
                    : c.status === 'loading' ? (c.open ? `${c.open} so far, loading…` : 'loading…')
                      : (regionCounts[c.value] ?? c.open);
                const g = [];
                if (regionFacets.length > 0) {
                  g.push({ label: 'With tenders', options: regionFacets.map((r) => ({ value: r.country, label: r.country, flag: flagOf(r.country), count: r.count })) });
                }
                if (liveActive.ted !== false) {
                  g.push({ label: 'Europe — live from TED', options: [
                    { value: EUROPE, label: 'All Europe', flag: '🇪🇺', count: europeTotal ?? undefined },
                    ...EUROPE_COUNTRY_NAMES.map((name) => ({ value: name, label: name, flag: flagOf(name), count: regionCounts[name] ?? undefined })),
                  ] });
                }
                if (liveActive.fts !== false) {
                  g.push({ label: 'United Kingdom — live from Find a Tender', options: [
                    { value: UK, label: 'All UK', flag: '🇬🇧', count: ukTotal ?? undefined },
                    ...UK_NATIONS.map((name) => ({ value: name, label: name, flag: NATION_FLAGS[name], count: regionCounts[name] ?? undefined })),
                  ] });
                }
                if (liveActive.worldbank !== false) {
                  g.push({ label: 'Worldwide — live from the World Bank', options: [
                    { value: WORLD_BANK, label: 'All World Bank countries', icon: 'bank', count: wbTotal ?? undefined },
                    ...wbCountries
                      .filter((c) => !EUROPE_COUNTRY_NAMES.includes(c.label) && !MIDDLE_EAST_COUNTRY_NAMES.includes(c.label) && !SOUTH_AMERICA_COUNTRY_NAMES.includes(c.label) && !NORTH_AMERICA_COUNTRY_NAMES.includes(c.label) && !SOUTHEAST_ASIA_COUNTRY_NAMES.includes(c.label) && c.label !== 'India')
                      .map((c) => ({ value: c.value, label: c.label, flag: flagOf(wbCountryName(c.label)), icon: 'bank', count: c.open })),
                  ] });
                }
                const liveGroup = (on, label, allValue, allLabel, total, list) => {
                  if (on === false) return;
                  g.push({ label, options: [
                    { value: allValue, label: allLabel, icon: 'globe', count: total ?? undefined },
                    ...list.map((c) => ({ value: c.value, label: c.label, flag: flagOf(c.label), count: liveCount(c) })),
                  ] });
                };
                liveGroup(liveActive.mideast, 'Middle East — live from government portals', MIDDLE_EAST, 'All Middle East', meTotal, meCountries);
                liveGroup(liveActive.southeastasia, 'Southeast Asia — live from government portals', SOUTHEAST_ASIA, 'All Southeast Asia', seaTotal, seaCountries);
                liveGroup(liveActive.northamerica, 'North America — live from official sources', NORTH_AMERICA, 'All North America', naTotal, naCountries);
                liveGroup(liveActive.southamerica, 'South America — live from government portals', SOUTH_AMERICA, 'All South America', saTotal, saCountries);
                // No "United Nations" option: UNGM (where UN agencies publish) blocks automated access
                g.push({ label: 'All countries', options: ALL_COUNTRIES
                  .filter((c) => !regionFacets.some((r) => r.country === c.value) && !EUROPE_COUNTRY_NAMES.includes(c.value) && !MIDDLE_EAST_COUNTRY_NAMES.includes(c.value) && !SOUTH_AMERICA_COUNTRY_NAMES.includes(c.value) && !NORTH_AMERICA_COUNTRY_NAMES.includes(c.value) && !SOUTHEAST_ASIA_COUNTRY_NAMES.includes(c.value) && c.value !== UK
                    && !(liveActive.worldbank !== false && wbCountries.some((w) => wbCountryName(w.label) === c.value)))
                  .map((opt) => ({ value: opt.value, label: opt.label, flag: opt.flag, count: 0 })) });
                return g;
              })()}
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-gray-500">
              Sector
            </label>
            {/* Modern Sector dropdown (3 Dec 2026): search, an icon per sector, counts in brackets,
                the chosen sector filled blue; same groups and counts as before */}
            <RegionSelect
              value={selectedCategory}
              onChange={(v) => {
                setSelectedCategory(v);
                setFilters((prev) => ({ ...prev, page: 1 }));
              }}
              placeholder="All Categories"
              searchPlaceholder="Search category…"
              countStyle="paren"
              solidSelected
              allOption={{
                value: '',
                label: europeMode ? (liveSectors?.default_label || 'Marine, dredging & pipelines') : 'All Categories',
                Icon: SecAll,
                count: europeMode
                  ? (liveSectors?.total ?? (!selectedCategory && !loading ? total : undefined))
                  : (sectorFacets.length > 0 ? sectorFacets.reduce((n, x) => n + x.count, 0) : undefined),
              }}
              groups={(() => {
                // Live regions: every sector's count for the chosen region ("…" while TED's counts come in)
                const liveCount = (sector) => {
                  const n = liveSectors?.counts?.[sector];
                  if (n != null) return n;
                  if (selectedCategory === sector && !loading) return total;
                  return !liveSectors || !liveSectors.complete ? '…' : undefined;
                };
                const opt = (x) => ({ value: x.sector, label: x.sector, Icon: sectorIcon(x.sector), count: europeMode ? liveCount(x.sector) : x.count });
                if (sectorFacets.length === 0) {
                  return [{ label: 'Sectors', options: CATEGORY_OPTIONS.slice(1).map((c) => ({ value: c.value, label: c.label, Icon: sectorIcon(c.value) })) }];
                }
                // The company's focus sectors (its keyword list) on top, then Next priority, then the rest
                const focus = sectorFacets.filter((x) => x.focus);
                const middle = sectorFacets.filter((x) => x.group === 'middle');
                const other = sectorFacets.filter((x) => !x.focus && x.group !== 'middle');
                if (focus.length === 0) return [{ label: 'Sectors', options: sectorFacets.map(opt) }];
                return [
                  { label: 'Your focus sectors', options: focus.map(opt) },
                  ...(middle.length > 0 ? [{ label: 'Next priority', options: middle.map(opt) }] : []),
                  { label: 'Other sectors', options: other.map(opt) },
                ];
              })()}
            />
          </div>
          {europeMode ? (
          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-gray-500">
              City
            </label>
            <Input
              placeholder={ukMode ? 'e.g. Aberdeen, Lerwick' : wbMode ? 'e.g. Maputo, Dhaka' : 'e.g. Rotterdam, Hamburg'}
              value={cityInput}
              onChange={(e) => setCityInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  setSelectedCity(cityInput.trim());
                  setFilters((prev) => ({ ...prev, page: 1 }));
                }
              }}
              onBlur={() => {
                if (cityInput.trim() !== selectedCity) {
                  setSelectedCity(cityInput.trim());
                  setFilters((prev) => ({ ...prev, page: 1 }));
                }
              }}
            />
          </div>
          ) : (
          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-gray-500">
              Contract Value
            </label>
            <div className="flex items-center gap-2">
              <Input
                placeholder="Min"
                type="number"
                value={filters.min_value || ''}
                onChange={(e) =>
                  setFilters((prev) => ({
                    ...prev,
                    min_value: e.target.value ? Number(e.target.value) : undefined,
                    page: 1,
                  }))
                }
              />
              <span className="text-gray-400">-</span>
              <Input
                placeholder="Max"
                type="number"
                value={filters.max_value || ''}
                onChange={(e) =>
                  setFilters((prev) => ({
                    ...prev,
                    max_value: e.target.value ? Number(e.target.value) : undefined,
                    page: 1,
                  }))
                }
              />
            </div>
          </div>
          )}
          <div className="flex items-end gap-2">
            {hasActiveFilters && (
              <Button variant="outline" size="md" onClick={clearFilters}>
                <X className="h-4 w-4" />
                Clear
              </Button>
            )}
            <Button variant="primary" size="md" onClick={fetchTenders}>
              Apply{activeFilterCount ? ` ${activeFilterCount} Active` : ''} Filters
            </Button>
          </div>
        </div>
      </div>

      {searchIntent && (
        <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800">
          Your search was understood as <span className="font-medium">{searchIntent.parts.join(' · ')}</span>
          {searchIntent.region && !selectedCountry ? " — showing that region's tenders (live regions are not stored with the Indian tenders)." : '.'}
          {' '}The other words are searched in the tenders.
        </div>
      )}
      {europeMode && liveInfo?.loadingCountries?.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Still loading {liveInfo.loadingCountries.join(', ')} — the server reads these portals again after every restart (nothing is
          stored), which takes a few minutes. Tenders appear here as they come in; the list refreshes by itself.
        </div>
      )}
      {europeMode && liveInfo?.inactive && (
        <div className="rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm text-gray-700">{liveInfo.detail}</div>
      )}
      {europeMode && !liveInfo?.inactive && (
        <div className="flex items-start gap-2.5 rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm text-gray-600">
          <Globe className="mt-0.5 h-4 w-4 flex-shrink-0 text-gray-400" />
          <p>
            {meMode ? (
              <>
                <span className="font-medium text-gray-900">Live from Middle East government portals</span> — Etimad (Saudi
                Arabia), Monaqasat (Qatar), Bahrain Tender Board, UAE Ministry of Finance, Oman Tender Board, JONEPS (Jordan), Israel's Government Procurement Administration and CAPT
                (Kuwait); open tenders only, nothing is stored. Arabic and Hebrew titles are matched to your categories through English keywords (titles translated when available). Bidding needs
                registration on each portal.{' '}
              </>
            ) : wbMode ? (
              <>
                <span className="font-medium text-gray-900">Live from the World Bank</span> — open notices for World Bank–financed
                projects, nothing is stored. Notices in French, Spanish or Portuguese are matched to your categories in English
                (titles translated when available).{' '}
              </>
            ) : seaMode ? (
              <>
                <span className="font-medium text-gray-900">Live from Southeast Asian government portals</span> — GeBIZ
                (Singapore; its newest calls, kept until they close) and PhilGEPS (Philippines, open opportunities), plus the World
                Bank's notices for the Philippines; open tenders that match your company keywords only, nothing is stored. Bidding
                needs registration on each portal.{' '}
              </>
            ) : naMode ? (
              <>
                <span className="font-medium text-gray-900">Live from official North American sources</span> — SAM.gov (US federal
                contract opportunities, from its public data extract) and CanadaBuys (Canada's open tender notices); open tenders that
                match your company keywords only, nothing is stored. Bidding needs registration on each site (SAM.gov entity
                registration in the USA).{' '}
              </>
            ) : saMode ? (
              <>
                <span className="font-medium text-gray-900">Live from South American government portals</span> — PNCP (Brazil),
                SECOP II (Colombia), Compras Estatales (Uruguay) and DNCP (Paraguay), plus the World Bank's notices for these countries; open
                tenders that match your company keywords only, nothing is stored. Portuguese and Spanish titles are matched through English
                keywords. Bidding needs registration on each portal.{' '}
              </>
            ) : ukMode ? (
              <>
                <span className="font-medium text-gray-900">Live from Find a Tender</span>, the UK government's official tender
                service, plus Contracts Finder, Public Contracts Scotland and eTendersNI tenders that match your company keywords — open
                tenders only, each tender listed once, nothing is stored.{' '}
              </>
            ) : (
              <>
                <span className="font-medium text-gray-900">Live from TED</span>, the EU's official tender journal — open
                calls for tender only, nothing is stored. Listed first: smaller <span className="font-medium text-gray-900">national
                tenders</span> (not on TED) from BOAMP (France), Öffentliche Vergabe (Germany), Doffin (Norway), HILMA (Finland),
                TenderNed (Netherlands), e-Zamówienia (Poland), PLACSP (Spain), ANAC (Italy), SIMAP (Switzerland), eTenders (Ireland), udbud.dk (Denmark), BASE (Portugal), Kommersannons (Sweden), ANKÖ (Austria), KIMDIS (Greece), VVZ (Czechia), IUB (Latvia), Riigihangete register (Estonia), CVP IS (Lithuania) and eTenders (Malta) that match your company keywords — each tender listed once.{' '}
              </>
            )}
            {(!selectedCategory) && !saMode && !naMode && !seaMode && (meMode ? 'Showing every open tender, dredging / marine / pipeline / shipping ones first — pick a Sector to narrow it. ' : 'Showing dredging, marine, pipeline & shipping tenders — pick a Sector to see others. ')}
            Open a tender for its documents and how to apply.
          </p>
        </div>
      )}

      {/* Hidden legacy category chips kept for SEO/bookmarks but not displayed */}
      <div className="hidden">
        {CATEGORY_OPTIONS.map((cat) => {
          const isActive = selectedCategory === cat.value;
          return (
            <button
              key={cat.value}
              onClick={() => {
                setSelectedCategory(cat.value);
                setFilters(prev => ({ ...prev, page: 1 }));
              }}
              className={`inline-flex items-center rounded-full px-3 py-1.5 text-xs font-semibold transition-all border ${
                isActive
                  ? `${cat.color} border-current ring-2 ring-offset-1 ring-current/20 shadow-sm`
                  : 'bg-white border-gray-200 text-gray-500 hover:bg-gray-50 hover:text-gray-700'
              }`}
            >
              {cat.label}
            </button>
          );
        })}
      </div>

      {/* Country - hidden (replaced by Region dropdown above) */}
      <div className="hidden flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-gray-500">Country:</span>
        {COUNTRY_OPTIONS.map((opt) => {
          const isActive = selectedCountry === opt.value;
          return (
            <button
              key={opt.value || 'all'}
              onClick={() => {
                setSelectedCountry(opt.value);
                setFilters((prev) => ({ ...prev, page: 1 }));
              }}
              className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-all ${
                isActive
                  ? 'border-indigo-500 bg-indigo-50 text-indigo-700 ring-2 ring-indigo-200'
                  : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50 hover:text-gray-900'
              }`}
            >
              <span aria-hidden>{opt.flag}</span>
              {opt.label}
            </button>
          );
        })}
        {/* More countries dropdown */}
        <select
          value={
            COUNTRY_MORE.some((c) => c.value === selectedCountry) ? selectedCountry : ''
          }
          onChange={(e) => {
            setSelectedCountry(e.target.value);
            setFilters((prev) => ({ ...prev, page: 1 }));
          }}
          className={`rounded-full border px-3 py-1.5 text-xs font-medium transition-all focus:outline-none focus:ring-2 ${
            COUNTRY_MORE.some((c) => c.value === selectedCountry)
              ? 'border-indigo-500 bg-indigo-50 text-indigo-700 ring-2 ring-indigo-200'
              : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50 hover:text-gray-900 focus:ring-indigo-200'
          }`}
        >
          <option value="">More countries…</option>
          {COUNTRY_MORE.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      {/* Estimated Value - hidden (replaced by Min/Max in filter card above) */}
      <div className="hidden flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-gray-500">Estimated Value:</span>
        {[
          { label: 'All Values', min: undefined, max: undefined },
          { label: '₹5Cr - ₹10Cr', min: 50000000, max: 100000000 },
          { label: '₹10Cr - ₹25Cr', min: 100000000, max: 250000000 },
          { label: '₹25Cr - ₹50Cr', min: 250000000, max: 500000000 },
          { label: '₹50Cr - ₹100Cr', min: 500000000, max: 1000000000 },
          { label: '₹100Cr - ₹500Cr', min: 1000000000, max: 5000000000 },
          { label: 'Above ₹500Cr', min: 5000000000, max: undefined },
        ].map((range) => {
          const isActive =
            filters.min_value === range.min && filters.max_value === range.max;
          return (
            <button
              key={range.label}
              onClick={() => {
                setFilters((prev) => ({
                  ...prev,
                  min_value: range.min,
                  max_value: range.max,
                  page: 1,
                }));
              }}
              className={`rounded-full border px-3 py-1.5 text-xs font-medium transition-all ${
                isActive
                  ? 'border-green-500 bg-green-50 text-green-700 ring-2 ring-green-200'
                  : 'border-gray-200 bg-white text-gray-500 hover:bg-gray-50 hover:text-gray-700'
              }`}
            >
              {range.label}
            </button>
          );
        })}
      </div>

      {/* Expandable filter row */}
      {showFilters && (
        <div className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
          {/* Other Filters */}
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-gray-500">Status</label>
              <select
                value={filters.status || ''}
                onChange={(e) => updateFilter('status', e.target.value)}
                className="block w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
              >
                {STATUS_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-gray-500">Source</label>
              <select
                value={filters.source_id || ''}
                onChange={(e) =>
                  updateFilter('source_id', e.target.value ? Number(e.target.value) : undefined)
                }
                className="block w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
              >
                <option value="">All Sources</option>
                {sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-gray-500">Location</label>
              <Input
                placeholder="State or city..."
                value={filters.state || ''}
                onChange={(e) => updateFilter('state', e.target.value)}
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-gray-500">EMD</label>
              <select
                value={filters.emd || ''}
                onChange={(e) => updateFilter('emd', e.target.value)}
                className="block w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
              >
                <option value="">Any</option>
                <option value="required">EMD required</option>
                <option value="not_required">No EMD</option>
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-gray-500">From Date</label>
              <Input
                type="date"
                value={filters.date_from || ''}
                onChange={(e) => updateFilter('date_from', e.target.value)}
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-gray-500">To Date</label>
              <Input
                type="date"
                value={filters.date_to || ''}
                onChange={(e) => updateFilter('date_to', e.target.value)}
              />
            </div>
          </div>
          {hasActiveFilters && (
            <div className="mt-3 flex justify-end">
              <Button variant="ghost" size="sm" onClick={clearFilters}>
                <X className="h-4 w-4" />
                Clear all filters
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Data table */}
      <div className="rounded-xl border border-gray-200 bg-white shadow-sm">
        {loading ? (
          <TenderListSkeleton layout={layout} rows={Math.min(filters.page_size || 20, 8)} />
        ) : error ? (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <AlertTriangle className="mb-3 h-10 w-10 text-red-500" />
            <p className="text-sm text-gray-600">{error}</p>
            <Button onClick={fetchTenders} variant="outline" size="sm" className="mt-3">
              <RefreshCw className="h-4 w-4" />
              Retry
            </Button>
          </div>
        ) : tenders.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            {/* No results: name the search and offer a way out (4 Dec 2026) */}
            <span className="mb-3 grid h-14 w-14 place-items-center rounded-full bg-gray-100 text-gray-400">
              <SearchX className="h-7 w-7" />
            </span>
            <p className="text-base font-semibold text-gray-900">
              {filters.search ? <>No results for “{filters.search}”</> : 'No tenders found'}
            </p>
            <p className="mt-1 max-w-md text-sm text-gray-500">
              {filters.search
                ? 'No open tender matches this search. Check the spelling, try a shorter or more general word, or search by bid number.'
                : 'No open tender matches these filters. Try removing a filter.'}
            </p>
            {filters.search && (
              <button
                type="button"
                onClick={() => navigate('/tenders')}
                className="mt-4 inline-flex items-center gap-2 rounded-full border border-brand-200 bg-white px-4 py-2 text-sm font-medium text-brand-700 shadow-sm hover:border-brand-400"
              >
                <X className="h-4 w-4" /> Clear search
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Desktop only: table (lg and up) */}
            {layout === 'cards' ? (
              <ul className="space-y-3 bg-gray-50/60 p-3 sm:p-4">
                {tenders.map((tender, idx) => (
                  <React.Fragment key={tender.id}>
                    {idx === firstClosedIdx && (
                      <li className="px-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-gray-500">{closedDividerText}</li>
                    )}
                    <TenderCard
                      tender={tender}
                      number={(filters.page - 1) * filters.page_size + idx + 1}
                      onOpen={(id) => openTender(id)}
                      onShortlist={handleShortlist}
                      canEdit={canEdit}
                    />
                  </React.Fragment>
                ))}
              </ul>
            ) : (
            <>
            <div className="hidden xl:block overflow-x-auto">
              <table className="w-full table-fixed">
                <thead>
                  <tr className="border-b border-gray-100 bg-gray-50/50">
                    <th className="w-[3%] px-4 py-3">
                      <input type="checkbox" className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500" />
                    </th>
                    <th
                      onClick={() => handleSort('title')}
                      className="w-[22%] cursor-pointer px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-gray-500 hover:text-gray-700"
                    >
                      <span className="inline-flex items-center gap-1">
                        Tender Title
                        <SortIcon column="title" />
                      </span>
                    </th>
                    <th
                      onClick={() => handleSort('category')}
                      className="w-[11%] cursor-pointer px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-gray-500 hover:text-gray-700"
                    >
                      Sector
                    </th>
                    <th className="w-[16%] px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-gray-500">
                      Region
                    </th>
                    <th
                      onClick={() => handleSort('internal_status')}
                      className="w-[9%] cursor-pointer px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-gray-500 hover:text-gray-700"
                    >
                      Status
                    </th>
                    <th
                      onClick={() => handleSort('submission_deadline')}
                      className="w-[10%] cursor-pointer px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-gray-500 hover:text-gray-700"
                    >
                      Deadline
                    </th>
                    <th
                      onClick={() => handleSort('estimated_value')}
                      className="w-[12%] cursor-pointer px-4 py-3 text-right text-[11px] font-semibold uppercase tracking-wider text-gray-500 hover:text-gray-700"
                    >
                      Estimated Value
                    </th>
                    <th className="w-[9%] px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-gray-500">
                      Internal Notes
                    </th>
                    <th className="w-[8%] px-4 py-3 text-center text-[11px] font-semibold uppercase tracking-wider text-gray-500">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {tenders.map((tender, idx) => {
                    const rawStatus = String(tender.internal_status || tender.status || 'new').toLowerCase();
                    const badge = tender.is_live
                      ? { label: 'Live', cls: 'bg-gray-50 text-gray-600 ring-gray-200' }
                      // Deadline passed and nobody worked on it: "CLOSED", not "OPEN"
                      : isClosedTender(tender) && ['new', 'open', 'scraped', 'live'].includes(rawStatus)
                        ? { label: 'CLOSED', cls: 'bg-gray-100 text-gray-600 ring-gray-500/20' }
                        : statusBadge(rawStatus);
                    return (
                      <React.Fragment key={tender.id}>
                      {idx === firstClosedIdx && (
                        <tr>
                          <td colSpan={10} className="bg-gray-50 px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-gray-500">
                            {closedDividerText}
                          </td>
                        </tr>
                      )}
                      <tr
                        className="group transition-colors hover:bg-gray-50/70"
                      >
                        <td className={`px-4 ${rowPad}`} onClick={(e) => e.stopPropagation()}>
                          <input type="checkbox" className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500" />
                        </td>
                        <td className={`px-4 ${rowPad}`}>
                          <Link
                            to={`/tenders/${tender.id}`}
                            state={{ fromList: listUrl }}
                            onClick={() => rememberList(tender.id)}
                            className="block min-w-0"
                          >
                            {/* Hover: full title, buyer, place, closing date and sector in a small card */}
                            <TitleHoverCard tender={tender}>
                              <p className="truncate text-sm font-semibold text-gray-900 group-hover:text-blue-600">
                                {tender.title}
                              </p>
                            </TitleHoverCard>
                            {tender.reference_number && (
                              <p className="mt-0.5 truncate font-mono text-[11px] text-gray-400">
                                {tender.priority_level >= 3 && <span className="mr-1.5 align-middle font-sans"><FocusLabel dredging={tender.priority_level >= 5} /></span>}
                                {tender.reference_number}
                              </p>
                            )}
                            {tender.also_on?.length > 0 && (
                              <p className="mt-0.5 truncate text-[11px] text-gray-500">
                                Also on {tender.also_on.map((a) => a.source_name).join(', ')}
                              </p>
                            )}
                            {tender.original_language && (
                              <p className="mt-0.5 truncate text-[11px] text-gray-500">
                                {tender.original_title ? `Translated from ${tender.original_language}` : `${tender.original_language} notice`}
                                {tender.title_keywords ? ` · about: ${[...new Set(tender.title_keywords.split(' '))].slice(0, 6).join(', ')}` : ''}
                              </p>
                            )}
                            {/* Europe's national portals: national tender (not on TED) + the company keywords it matched */}
                            {!tender.original_language && tender.title_keywords && (
                              <p className="mt-0.5 truncate text-[11px] text-gray-500">
                                National tender · matches: {tender.title_keywords}
                              </p>
                            )}
                          </Link>
                        </td>
                        <td className={`px-4 ${rowPad}`}>
                          {(() => {
                            const cats = (tender.categories || [tender.category]).filter(Boolean);
                            const primary = cats[0];
                            if (!primary) return <span className="text-gray-300">-</span>;
                            const opt = CATEGORY_OPTIONS.find((c) => c.value === primary);
                            const cls = opt?.color || 'bg-gray-100 text-gray-600';
                            return (
                              <div className="flex flex-wrap gap-1">
                                <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${cls}`}>
                                  {primary}
                                </span>
                                {cats.length > 1 && (
                                  <span className="inline-flex items-center rounded-full bg-gray-100 px-1.5 py-0.5 text-[10px] font-medium text-gray-500">
                                    +{cats.length - 1}
                                  </span>
                                )}
                              </div>
                            );
                          })()}
                        </td>
                        <td className={`px-4 ${rowPad}`}>
                          {(() => {
                            const country = tender.country;
                            if (!country) return <span className="text-gray-300">-</span>;
                            const opt = COUNTRY_OPTIONS.find((c) => c.value === country);
                            // City on one line, country under it — never cut off ("Visakhapatnam, Ind…"
                            // used to hide the country). A city that already names the country isn't repeated.
                            const rawCity = String(tender.city || '').trim();
                            const city = rawCity && rawCity.toLowerCase() !== country.toLowerCase()
                              ? rawCity.replace(new RegExp(`,?\\s*${country.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), '')
                              : '';
                            return (
                              <span className="flex min-w-0 items-start gap-1.5 text-sm" title={city ? `${city}, ${country}` : country}>
                                <span aria-hidden className="leading-5">{opt?.flag || '📍'}</span>
                                <span className="min-w-0">
                                  {city && <span className="block font-medium leading-5 text-gray-800">{city}</span>}
                                  <span className={city ? 'block text-xs leading-4 text-gray-500' : 'block leading-5 text-gray-700'}>{country}</span>
                                </span>
                              </span>
                            );
                          })()}
                        </td>
                        <td className={`px-4 ${rowPad}`}>
                          <span
                            className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${badge.cls}`}
                          >
                            {badge.label}
                          </span>
                        </td>
                        <td className={`px-4 ${rowPad} text-sm text-gray-700`}>
                          {formatDate(tender.submission_deadline)}
                          {isClosedTender(tender) && (
                            <span className="mt-0.5 block text-[11px] font-medium text-gray-500">Closed</span>
                          )}
                        </td>
                        <td className={`px-4 ${rowPad} text-right font-mono text-sm text-gray-900`}>
                          {tender.estimated_value
                            ? formatCurrency(tender.estimated_value, tender.currency || tender.estimated_cost_currency || 'INR', tender.country)
                            : <span className="text-gray-300">-</span>}
                          {/* EMD from the tender (GeM: its bid document) — "No EMD" when the bid document says so */}
                          {tender.emd_amount ? (
                            <span className="mt-0.5 block font-sans text-[11px] text-gray-500">EMD {formatCurrency(tender.emd_amount, 'INR', tender.country)}</span>
                          ) : tender.emd_required === 'No' ? (
                            <span className="mt-0.5 block font-sans text-[11px] text-gray-400">No EMD</span>
                          ) : null}
                        </td>
                        <td className={`px-4 ${rowPad}`}>
                          {tender.is_live ? (
                            <span className="text-xs text-gray-400">Live · {tender.source_name}</span>
                          ) : (
                          <Link
                            to={`/tenders/${tender.id}#notes`}
                            state={{ fromList: listUrl }}
                            onClick={() => rememberList(tender.id)}
                            className="block truncate text-sm italic text-gray-400 hover:text-gray-600 hover:not-italic"
                          >
                            Click to add note...
                          </Link>
                          )}
                        </td>
                        <td className={`px-4 ${rowPad}`}>
                          <div className="flex items-center justify-center gap-1">
                            <button
                              onClick={(e) => handleShortlist(tender.id, e)}
                              title={tender.is_shortlisted ? 'Remove from shortlist' : 'Shortlist tender'}
                              className={`${tender.is_live || !canEdit ? 'hidden ' : ''}rounded-lg p-1.5 transition-colors ${
                                tender.is_shortlisted
                                  ? 'text-amber-500 hover:bg-amber-50'
                                  : 'text-gray-400 hover:bg-amber-50 hover:text-amber-500'
                              }`}
                            >
                              <Star
                                className="h-4 w-4"
                                fill={tender.is_shortlisted ? 'currentColor' : 'none'}
                              />
                            </button>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                if (tender.source_url) window.open(tender.source_url, '_blank');
                              }}
                              disabled={!tender.source_url}
                              title="Download / open source"
                              className="rounded-lg p-1.5 text-gray-400 transition-colors hover:bg-blue-50 hover:text-blue-600 disabled:opacity-40"
                            >
                              <Download className="h-4 w-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile + tablet: stacked cards (below lg) */}
            <ul className="xl:hidden divide-y divide-gray-100">
              {tenders.map((tender, idx) => {
                const cats = (tender.categories || [tender.category]).filter(Boolean).slice(0, 2);
                return (
                  <React.Fragment key={tender.id}>
                  {idx === firstClosedIdx && (
                    <li className="bg-gray-50 px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-gray-500">
                      {closedDividerText}
                    </li>
                  )}
                  <li
                    className="px-4 py-3 active:bg-blue-50/40 transition-colors"
                    onClick={() => openTender(tender.id)}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="line-clamp-2 text-sm font-semibold text-gray-900">
                        {tender.title}
                      </p>
                      <span
                        className={`flex-shrink-0 inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${tender.is_live ? 'border-gray-200 text-gray-600' : getStatusColor(tender.internal_status || tender.status)}`}
                      >
                        {tender.is_live ? 'Live' : getStatusLabel(tender.internal_status || tender.status)}
                      </span>
                    </div>
                    <p className="mt-1 truncate font-mono text-xs text-gray-400">
                      {tender.reference_number}
                    </p>
                    {tender.organization && (
                      <p className="mt-1 truncate text-xs text-gray-600">{tender.organization}</p>
                    )}
                    {tender.is_live && tender.location && (
                      <p className="mt-0.5 truncate text-xs text-gray-500">{tender.location}</p>
                    )}
                    {/* Where: "Mumbai, India" (city when known, else the country) */}
                    {!tender.is_live && tender.country && (
                      <p className="mt-0.5 truncate text-xs text-gray-500">
                        <span aria-hidden className="mr-1">{COUNTRY_OPTIONS.find((c) => c.value === tender.country)?.flag || '📍'}</span>
                        {tender.city ? `${tender.city}, ` : ''}{tender.country}
                      </p>
                    )}
                    {tender.original_language && (
                      <p className="mt-0.5 text-[11px] text-gray-500">
                        {tender.original_title ? `Translated from ${tender.original_language}` : `${tender.original_language} notice`}
                                {tender.title_keywords ? ` · about: ${[...new Set(tender.title_keywords.split(' '))].slice(0, 6).join(', ')}` : ''}
                      </p>
                    )}
                    {!tender.original_language && tender.title_keywords && (
                      <p className="mt-0.5 text-[11px] text-gray-500">National tender · matches: {tender.title_keywords}</p>
                    )}
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500">
                      {tender.priority_level >= 3 && <FocusLabel dredging={tender.priority_level >= 5} />}
                      {tender.estimated_value && (
                        <span className="font-medium text-gray-700">{formatCurrency(tender.estimated_value, tender.currency || tender.estimated_cost_currency || 'INR', tender.country)}</span>
                      )}
                      {isClosedTender(tender) ? (
                        <span className="rounded-md bg-gray-100 px-1.5 py-0.5 text-[10px] font-semibold text-gray-600">
                          Closed {formatDate(tender.submission_deadline)}
                        </span>
                      ) : (
                        <span>Due {formatDate(tender.submission_deadline)}</span>
                      )}
                      {tender.source_name && (
                        <span className="rounded-md bg-gray-100 px-1.5 py-0.5 text-[10px] font-medium text-gray-600">
                          {tender.source_name}
                        </span>
                      )}
                      {tender.also_on?.length > 0 && (
                        <span className="text-[10px] text-gray-500" title={tender.also_on.map((a) => `${a.source_name}${a.reference_no ? ` (${a.reference_no})` : ''}`).join(', ')}>
                          Also on {tender.also_on.map((a) => a.source_name).join(', ')}
                        </span>
                      )}
                    </div>
                    {cats.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {cats.map((cat, idx) => (
                          <span
                            key={idx}
                            className="inline-flex items-center rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-blue-700"
                          >
                            {cat}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="mt-2 flex items-center gap-1">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          openTender(tender.id);
                        }}
                        title="View tender"
                        className="rounded-lg p-2 text-gray-500 hover:bg-blue-100 hover:text-blue-600"
                      >
                        <Eye className="h-4 w-4" />
                      </button>
                      <button
                        onClick={(e) => handleShortlist(tender.id, e)}
                        title={tender.is_shortlisted ? 'Remove from shortlist' : 'Shortlist tender'}
                        className={`${tender.is_live || !canEdit ? 'hidden ' : ''}rounded-lg p-2 ${
                          tender.is_shortlisted
                            ? 'text-amber-500 hover:bg-amber-50'
                            : 'text-gray-500 hover:bg-amber-50 hover:text-amber-500'
                        }`}
                      >
                        <Star
                          className="h-4 w-4"
                          fill={tender.is_shortlisted ? 'currentColor' : 'none'}
                        />
                      </button>
                    </div>
                  </li>
                  </React.Fragment>
                );
              })}
            </ul>

            </>
            )}

            {/* Load-more affordance + pagination */}
            {filters.page < totalPages && (
              <div className="flex items-center gap-3 border-t border-gray-100 px-4 py-3 sm:px-6">
                <div className="hidden h-10 w-16 flex-shrink-0 overflow-hidden rounded-md border border-gray-200 bg-gradient-to-br from-gray-50 to-white p-2 sm:block">
                  <div className="h-1 w-full rounded bg-gray-200" />
                  <div className="mt-1 h-1 w-2/3 rounded bg-gray-200" />
                  <div className="mt-1 h-1 w-1/2 rounded bg-blue-500" />
                </div>
                <button
                  onClick={() => updateFilter('page', (filters.page || 1) + 1)}
                  className="text-left"
                >
                  <p className="text-sm font-medium text-gray-700 hover:text-blue-600">
                    Load more results...
                  </p>
                  <p className="text-xs text-gray-500">
                    {Math.max(0, total - filters.page * filters.page_size).toLocaleString()} items remaining in current filter set
                  </p>
                </button>
              </div>
            )}

            {/* Footer, by screen: phone = "Per page" + count, then ‹ Prev · Page x of y · Next ›;
                tablet = dropdown + count left, page numbers right; laptop and up adds "Page x of y" */}
            <div className="flex flex-col gap-3 border-t border-gray-200 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-6 sm:py-4">
              <div className="flex min-w-0 items-center justify-between gap-3 text-sm text-gray-500 sm:justify-start">
                <div className="flex flex-shrink-0 items-center gap-2">
                  <span className="hidden sm:inline">Rows per page</span>
                  <span className="sm:hidden">Per page</span>
                  <RowsPerPage
                    value={filters.page_size}
                    onChange={(n) => setFilters((prev) => ({ ...prev, page_size: n, page: 1 }))}
                  />
                </div>
                {total > 0 && (
                  <span className="truncate">
                    <span className="mr-2 hidden text-gray-300 sm:inline" aria-hidden>·</span>
                    Showing <span className="font-semibold text-gray-900">{fromIdx}–{toIdx}</span> of {total.toLocaleString()}
                  </span>
                )}
              </div>

              {/* Phone: big Prev / Next buttons instead of small page numbers */}
              <div className="flex items-center justify-between gap-2 sm:hidden">
                <button
                  disabled={filters.page === 1}
                  onClick={() => updateFilter('page', (filters.page || 1) - 1)}
                  className="inline-flex h-10 items-center gap-1 rounded-lg border border-gray-200 bg-white px-3 text-sm font-medium text-gray-700 active:bg-gray-50 disabled:opacity-40"
                >
                  <ChevronLeft className="h-4 w-4" /> Prev
                </button>
                <span className="text-sm text-gray-500">
                  Page <span className="font-semibold text-gray-900">{filters.page}</span> of {Math.max(1, totalPages).toLocaleString()}
                </span>
                <button
                  disabled={filters.page >= totalPages}
                  onClick={() => updateFilter('page', (filters.page || 1) + 1)}
                  className="inline-flex h-10 items-center gap-1 rounded-lg border border-gray-200 bg-white px-3 text-sm font-medium text-gray-700 active:bg-gray-50 disabled:opacity-40"
                >
                  Next <ChevronRight className="h-4 w-4" />
                </button>
              </div>

              <div className="hidden flex-shrink-0 items-center gap-1 sm:flex">
                <button
                  disabled={filters.page === 1}
                  onClick={() => updateFilter('page', (filters.page || 1) - 1)}
                  className="rounded-md p-1.5 text-gray-500 hover:bg-gray-100 disabled:opacity-30"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                {pageNumbers.map((p, i) =>
                  p === '…' ? (
                    <span key={`gap-${i}`} className="px-2 text-sm text-gray-400">…</span>
                  ) : (
                    <button
                      key={p}
                      onClick={() => updateFilter('page', p)}
                      className={`min-w-[32px] rounded-md px-2 py-1 text-sm font-medium ${
                        filters.page === p
                          ? 'bg-brand-500 bg-brand-gradient text-white'
                          : 'text-gray-700 hover:bg-gray-100'
                      }`}
                    >
                      {p}
                    </button>
                  ),
                )}
                <button
                  disabled={filters.page === totalPages}
                  onClick={() => updateFilter('page', (filters.page || 1) + 1)}
                  className="rounded-md p-1.5 text-gray-500 hover:bg-gray-100 disabled:opacity-30"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>

              <p className="hidden flex-shrink-0 text-sm text-gray-500 lg:block">
                Page {filters.page} of {Math.max(1, totalPages).toLocaleString()}
              </p>
            </div>
          </>
        )}
      </div>

      {/* Phones: room under the list so the floating "+" button never covers "Next" */}
      <div className="h-16 sm:hidden" aria-hidden />

      {/* Floating action button */}
      <button
        type="button"
        onClick={() => navigate('/tenders/new')}
        title="Create tender"
        className="fixed bottom-6 right-6 z-30 flex h-12 w-12 items-center justify-center rounded-full bg-blue-600 text-white shadow-lg transition-transform hover:scale-105 hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-400 focus:ring-offset-2"
      >
        <Plus className="h-5 w-5" />
      </button>
    </div>
  );
}

export default function TendersPage() {
  return (
    <Suspense fallback={<div className="flex h-screen items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-blue-600" /></div>}>
      <TendersPageContent />
    </Suspense>
  );
}
