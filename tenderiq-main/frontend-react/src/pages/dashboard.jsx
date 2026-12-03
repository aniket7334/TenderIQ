import React, { useEffect, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { clsx } from 'clsx';
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  FolderOpen,
  Landmark,
  ListChecks,
  Loader2,
  Moon,
  Sun,
  Sunrise,
  Sunset,
  RefreshCw,
  Star,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { Button } from '@/components/ui/button';
import api from '@/lib/api';
import { useRefreshAll } from '@/hooks/useRefreshAll';
import { RefreshAllButton } from '@/components/ui/refresh-all-button';
import { formatCurrency, formatDate, getStatusLabel } from '@/lib/utils';
import { useLiveTenders } from '@/hooks/useLiveTenders';
import { LiveStatus } from '@/components/ui/live-status';
import useAuth from '@/hooks/useAuth';
import { DashboardSkeleton } from '@/components/ui/skeleton';

/* Classic & simple: white cards, navy text, grey details. No status colours —
   urgency is shown with words ("Today", "2 days left") and weight, not red. */

const RECENT_LIMIT = 5;
const DEADLINE_LIMIT = 5;

const daysUntil = (d) => {
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return null;
  // Count calendar days, so a deadline later today reads "Today", not "1 day left"
  const today = new Date();
  const a = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const b = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.max(0, Math.round((b - a) / 86400000));
};

const daysLabel = (days) => (days === 0 ? 'Today' : days === 1 ? '1 day left' : `${days} days left`);

// Bold gradient style (3 Dec 2026): each key number sits on its own blue-family gradient
const STAT_TONES = {
  blue: 'from-brand-400 via-brand-500 to-brand-700 shadow-brand-500/30',
  teal: 'from-cyan-400 via-sky-500 to-brand-600 shadow-cyan-500/30',
  violet: 'from-violet-500 via-brand-500 to-brand-400 shadow-violet-500/30',
  ocean: 'from-brand-600 via-brand-700 to-brand-900 shadow-brand-800/30',
};

function StatCard({ label, value, note, icon: Icon, to, tone = 'blue' }) {
  const body = (
    <>
      {/* soft light circle for depth */}
      <span aria-hidden className="pointer-events-none absolute -right-8 -top-10 h-28 w-28 rounded-full bg-white/15 transition-transform duration-300 group-hover:scale-125" />
      <div className="relative flex items-center justify-between">
        <p className="text-sm font-medium text-white/85">{label}</p>
        <span className="grid h-8 w-8 place-items-center rounded-lg bg-white/20 text-white ring-1 ring-white/25">
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <p className="relative mt-2 text-3xl font-semibold tracking-tight text-white">
        {typeof value === 'number' ? value.toLocaleString() : value}
      </p>
      {note && <p className="relative mt-1 text-xs text-white/80">{note}</p>}
    </>
  );
  const cls = clsx(
    'group relative block overflow-hidden rounded-xl bg-gradient-to-br p-5 shadow-lg transition-all duration-200',
    STAT_TONES[tone] || STAT_TONES.blue,
  );
  return to ? (
    <Link
      to={to}
      className={clsx(cls, 'hover:-translate-y-1 hover:shadow-xl hover:brightness-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:ring-offset-2')}
    >
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

// Greeting card (3 Dec 2026): a small card in the header — "Good morning / afternoon / evening"
// with the day, date and time, updated every 30 seconds
function greetingFor(h) {
  if (h >= 5 && h < 12) return { text: 'Good morning', Icon: Sunrise };
  if (h >= 12 && h < 17) return { text: 'Good afternoon', Icon: Sun };
  if (h >= 17 && h < 21) return { text: 'Good evening', Icon: Sunset };
  return { text: 'Good evening', Icon: Moon };
}

const ROLE_NAMES = { admin: 'Admin', manager: 'Manager', analyst: 'Analyst', viewer: 'Viewer' };

// Who to greet: the person's first name; for an account without a personal name (no name, or a
// built-in one such as "TenderIQ Admin") the role instead, e.g. "Good morning, Admin"
function greetName(name, role) {
  const n = (name || '').trim();
  if (n && !/^tenderiq\b/i.test(n)) return n.split(/\s+/)[0];
  return ROLE_NAMES[role] || 'there';
}

function GreetingCard({ name, role }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(t);
  }, []);
  const { text, Icon } = greetingFor(now.getHours());
  const who = greetName(name, role);
  const roleLabel = ROLE_NAMES[role];
  const day = now.toLocaleDateString('en-IN', { weekday: 'long' });
  const date = now.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  const time = now.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
  return (
    <section className="relative w-full overflow-hidden rounded-xl bg-brand-500 bg-gradient-to-br from-brand-400 via-brand-500 to-brand-700 px-4 py-3.5 text-white shadow-lg shadow-brand-500/25 sm:w-80">
      <span aria-hidden className="pointer-events-none absolute -right-8 -top-10 h-28 w-28 rounded-full bg-white/15" />
      <div className="relative flex items-center gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-white/20 ring-1 ring-white/30">
          <Icon className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <p className="truncate text-base font-semibold leading-tight">
            {text}, {who}
          </p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-white/85">
            {roleLabel && who !== roleLabel && (
              <span className="rounded-full bg-white/20 px-1.5 py-px text-[10px] font-semibold uppercase tracking-wider text-white">{roleLabel}</span>
            )}
            <span>{day}, {date} · {time}</span>
          </p>
        </div>
      </div>
    </section>
  );
}

function Panel({ title, subtitle, action, children }) {
  return (
    <section className="flex flex-col rounded-xl border border-gray-200 bg-white">
      <header className="flex items-start justify-between gap-3 border-b border-gray-100 px-5 py-4">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-gray-900">{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs text-gray-500">{subtitle}</p>}
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}

const ViewAll = ({ to }) => (
  <Link to={to} className="inline-flex flex-shrink-0 items-center gap-1 text-sm font-medium text-brand-700 hover:text-brand-700">
    View all <ArrowRight className="h-4 w-4" />
  </Link>
);

export default function DashboardPage() {
  const user = useAuth((s) => s.user);
  const role = user?.role;
  // GeM Now / Scrape Now: admins, managers and analysts (viewers are read-only)
  const canFetch = role === 'admin' || role === 'manager' || role === 'analyst';
  const [stats, setStats] = useState(null);
  const [recentTenders, setRecentTenders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [scrapingGem, setScrapingGem] = useState(false);
  const [error, setError] = useState(null);

  // silent: refresh in place (live updates) without the full-page spinner
  const fetchDashboard = useCallback(async (silent = false) => {
    try {
      if (silent !== true) setLoading(true);
      setError(null);
      const [statsRes, tendersRes] = await Promise.all([
        api.get('/admin/dashboard'),
        api.get('/tenders', {
          params: { page: 1, page_size: RECENT_LIMIT, sort_by: 'created_at', sort_order: 'desc', priority_first: 1 },
        }),
      ]);
      setStats(statsRes.data);
      setRecentTenders((tendersRes.data.items || tendersRes.data || []).slice(0, RECENT_LIMIT));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchDashboard();
  }, [fetchDashboard]);

  // Live: when new GeM tenders arrive, update the numbers and lists by themselves
  const { sync } = useLiveTenders((count) => {
    fetchDashboard(true);
    toast.success(`${count.toLocaleString()} new tender${count === 1 ? '' : 's'} added`, { id: 'live-new' });
  });

  // Scrape Now (same as the Tenders page; every role): fetches from every source and the numbers
  // and lists reload as new tenders come in.
  const refreshAll = useRefreshAll(() => fetchDashboard(true));

  // Fetch only the newest GeM bids (since the last run) — usually done in under a minute
  const handleGemNow = async () => {
    try {
      setScrapingGem(true);
      const res = await api.post('/sources/scrape-type/gem');
      toast.success(res.data?.message || 'Fetching the latest GeM tenders');
      setTimeout(() => fetchDashboard(true), 30000);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not start the GeM scrape';
      if (/already being scraped/i.test(message)) toast(message, { icon: '⏳' });
      else toast.error(message);
    } finally {
      setScrapingGem(false);
    }
  };

  if (loading) {
    // skeleton in the dashboard's own layout while it loads
    return <DashboardSkeleton />;
  }

  if (error) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="flex flex-col items-center gap-3 text-center">
          <AlertTriangle className="h-9 w-9 text-gray-400" />
          <p className="text-lg font-medium text-gray-900">Couldn't load the dashboard</p>
          <p className="text-sm text-gray-500">{error}</p>
          <Button onClick={fetchDashboard} variant="outline" size="sm">
            <RefreshCw className="h-4 w-4" />
            Try again
          </Button>
        </div>
      </div>
    );
  }

  const deadlines = (stats?.upcoming_deadlines || []).slice(0, DEADLINE_LIMIT).map((t) => ({
    ...t,
    days: daysUntil(t.submission_deadline),
  }));
  const monthlyTrend = stats?.monthly_trend ?? [];
  const thisMonth = monthlyTrend[monthlyTrend.length - 1]?.count ?? 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        {/* Left: the title on top, the small greeting card under it, then the live status */}
        <div className="flex flex-col gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-gray-900 sm:text-3xl">Dashboard</h1>
            <p className="mt-1 text-sm text-gray-500">Overview of your tender pipeline</p>
          </div>
          {/* Small greeting card: good morning / afternoon / evening, day, date and time */}
          <GreetingCard name={user?.full_name || user?.fullName} role={user?.role} />
          <LiveStatus sync={sync} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* GeM Now: admins, managers and analysts (the server refuses viewers) */}
          {canFetch && (
          <Button
            onClick={handleGemNow}
            loading={scrapingGem}
            variant="outline"
            size="md"
            title="Fetch the newest tenders from GeM (Government e-Marketplace) only"
          >
            <Landmark className="h-4 w-4" />
            GeM Now
          </Button>
          )}
          <RefreshAllButton {...refreshAll} />
        </div>
      </div>


      {/* Key numbers — Total = India tenders (stored) + Europe (TED) and UK (Find a Tender) counted live, not stored */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          tone="blue"
          label="Total tenders"
          value={(stats?.total_tenders ?? 0) + (stats?.europe_live_total ?? 0) + (stats?.uk_live_total ?? 0) + (stats?.worldbank_live_total ?? 0) + (stats?.mideast_live_total ?? 0) + (stats?.southamerica_live_total ?? 0) + (stats?.northamerica_live_total ?? 0) + (stats?.southeastasia_live_total ?? 0)}
          note={
            stats?.europe_live_total != null || stats?.uk_live_total != null || stats?.worldbank_live_total != null
              ? [
                  `India ${(stats?.total_tenders ?? 0).toLocaleString()}`,
                  stats?.europe_live_total != null && `Europe ${stats.europe_live_total.toLocaleString()}`,
                  stats?.uk_live_total != null && `UK ${stats.uk_live_total.toLocaleString()}`,
                  stats?.worldbank_live_total != null && `World Bank ${stats.worldbank_live_total.toLocaleString()}`,
                  stats?.mideast_live_total != null && `Middle East ${stats.mideast_live_total.toLocaleString()}`,
                  stats?.southamerica_live_total != null && `South America ${stats.southamerica_live_total.toLocaleString()}`,
                  stats?.northamerica_live_total != null && `North America ${stats.northamerica_live_total.toLocaleString()}`,
                  stats?.southeastasia_live_total != null && `Southeast Asia ${stats.southeastasia_live_total.toLocaleString()}`,
                ].filter(Boolean).join(' · ') + ` (live) · ${(stats?.new_today ?? 0).toLocaleString()} added today`
              : `${(stats?.new_today ?? 0).toLocaleString()} added today`
          }
          icon={FolderOpen}
          to="/tenders"
        />
        <StatCard
          tone="teal"
          label="Shortlisted"
          value={stats?.tenders_by_status?.['interested'] ?? stats?.active_tenders ?? 0}
          note="Marked for follow-up"
          icon={Star}
          to="/shortlisted"
        />
        <StatCard
          tone="violet"
          label="Pending review"
          value={stats?.tenders_by_status?.['new'] ?? stats?.tenders_by_status?.['scraped'] ?? 0}
          note="Not yet reviewed"
          icon={ListChecks}
          to="/tenders?status=new"
        />
        <StatCard
          tone="ocean"
          label="Closing soon"
          value={stats?.closing_soon ?? 0}
          note="Within the next 7 days"
          icon={CalendarClock}
          to="/tenders?sort_by=submission_deadline&sort_order=asc"
        />
      </div>

      {/* Deadlines + trend */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Panel
          title="Upcoming deadlines"
          subtitle="Next to close — priority categories first"
          action={<ViewAll to="/tenders?sort_by=submission_deadline&sort_order=asc" />}
        >
          {deadlines.length ? (
            <ul className="divide-y divide-gray-100">
              {deadlines.map((t) => (
                <li key={t.id}>
                  <Link to={`/tenders/${t.id}`} state={{ fromList: '/dashboard' }} className="flex items-center gap-4 px-5 py-3 transition-colors hover:bg-gray-50" title={t.title}>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-gray-900">{t.title}</p>
                      <p className="mt-0.5 truncate text-xs text-gray-500">
                        {[t.organization || t.source_name, formatDate(t.submission_deadline, 'd MMM yyyy')].filter(Boolean).join(' · ')}
                      </p>
                    </div>
                    <span className={clsx('flex-shrink-0 text-xs', t.days !== null && t.days <= 1 ? 'font-semibold text-gray-900' : 'text-gray-500')}>
                      {t.days === null ? '—' : daysLabel(t.days)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-5 py-12 text-center text-sm text-gray-500">No upcoming deadlines</p>
          )}
        </Panel>

        <Panel title="Tenders per month" subtitle="Added in the last 6 months">
          <div className="px-5 pb-4 pt-4">
            <p className="text-2xl font-semibold text-gray-900">
              {thisMonth.toLocaleString()} <span className="text-sm font-normal text-gray-500">this month</span>
            </p>
            {monthlyTrend.length ? (
              <div className="mt-3">
                <ResponsiveContainer width="100%" height={210}>
                  <BarChart data={monthlyTrend} margin={{ left: 0, right: 0, top: 5, bottom: 0 }}>
                    <CartesianGrid vertical={false} stroke="#e1e7ee" />
                    <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#6b7686' }} axisLine={false} tickLine={false} />
                    <YAxis hide />
                    <Tooltip
                      cursor={{ fill: '#edf1f6' }}
                      contentStyle={{ borderRadius: 8, border: '1px solid #e6e4df', fontSize: 12 }}
                      formatter={(value) => [`${Number(value).toLocaleString()} tenders`, 'Added']}
                    />
                    <Bar dataKey="count" fill="#168de4" radius={[4, 4, 0, 0]} barSize={26} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <p className="py-16 text-center text-sm text-gray-500">No data yet</p>
            )}
          </div>
        </Panel>
      </div>

      {/* Recent tenders (latest 5) */}
      <Panel title="Recent tenders" subtitle={`Latest ${RECENT_LIMIT} — dredging, marine & pipeline tenders first`} action={<ViewAll to="/tenders" />}>
        {recentTenders.length === 0 ? (
          <p className="px-5 py-12 text-center text-sm text-gray-500">No tenders yet. Click "Scrape Now" to fetch them.</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {recentTenders.map((tender) => {
              const status = tender.internal_status || tender.status;
              const days = tender.submission_deadline ? daysUntil(tender.submission_deadline) : null;
              const value = tender.estimated_value
                ? formatCurrency(tender.estimated_value, tender.currency || tender.estimated_cost_currency || 'INR', tender.country)
                : null;
              return (
                <li key={tender.id}>
                  <Link to={`/tenders/${tender.id}`} state={{ fromList: '/dashboard' }} className="flex items-center gap-4 px-5 py-3.5 transition-colors hover:bg-gray-50">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-gray-900">{tender.title}</p>
                      <p className="mt-0.5 truncate text-xs text-gray-500">
                        {[tender.organization, tender.source_name, tender.reference_number].filter(Boolean).join(' · ')}
                      </p>
                    </div>
                    <div className="hidden flex-shrink-0 text-right sm:block">
                      {value && <p className="text-sm font-medium text-gray-900">{value}</p>}
                      <p className="text-xs text-gray-500">
                        {days === null ? '' : days <= 30 ? daysLabel(days) : `Closes ${formatDate(tender.submission_deadline, 'd MMM')}`}
                      </p>
                    </div>
                    <span className="hidden flex-shrink-0 rounded border border-gray-200 px-2 py-0.5 text-[11px] font-medium text-gray-600 md:inline">
                      {getStatusLabel(status)}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </div>
  );
}
