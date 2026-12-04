import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { clsx } from 'clsx';
import {
  Activity,
  AlertCircle,
  Bell,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  CircleDollarSign,
  HelpCircle,
  Inbox,
  Info,
  LifeBuoy,
  MessageSquare,
  PauseCircle,
  Search,
  Send,
  Star,
  UserRound,
  XCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import api from '@/lib/api';
import useAuth from '@/hooks/useAuth';
import { REVERSE_AUCTION_HELP } from '@/lib/reverse-auction';

/*
 * Support page — preview (2 Dec 2026). Help guides, FAQ and System status work; the
 * Contact form shows the finished layout but sends nothing yet (tickets to admins are planned,
 * together with the forgot-password requests).
 */

const TABS = [
  { key: 'help', label: 'Help guides', icon: BookOpen },
  { key: 'faq', label: 'FAQ', icon: HelpCircle },
  { key: 'contact', label: 'Contact admin', icon: MessageSquare },
  { key: 'requests', label: 'Requests', icon: Inbox },
  { key: 'status', label: 'System status', icon: Activity },
];

// Which tabs each role sees: admins answer requests and see System status (no Contact admin);
// everyone else contacts the admin
function tabsForRole(role) {
  return TABS.filter((t) => {
    if (t.key === 'contact') return role !== 'admin';
    if (t.key === 'requests' || t.key === 'status') return role === 'admin';
    return true;
  });
}

const GUIDES = [
  {
    icon: UserRound,
    title: 'Roles and what you can do',
    points: [
      'Admin: everything, including Sources, Keywords, Users and the Audit log.',
      'Manager and Analyst: shortlist, tag, comment and edit tenders.',
      'Viewer: read-only access to tenders, alerts and the dashboard.',
    ],
  },
  {
    icon: Search,
    title: 'Finding tenders',
    points: [
      'Search by title, reference or organisation on the Tenders page.',
      'Filter by region, source, category and closing date.',
      'Switch between Table and Cards, and pick how many rows to show.',
    ],
  },
  {
    icon: Star,
    title: 'Shortlist, tags and notes',
    points: [
      'Star a tender to add it to Shortlisted for follow-up.',
      'Add tags and comments so your team sees the same context.',
      'Tender notes keep longer write-ups for a bid.',
    ],
  },
  {
    icon: Bell,
    title: 'Alerts and keywords',
    points: [
      'You get an alert when a new tender matches a keyword.',
      'Deadline reminders arrive a few days before closing.',
      'Change what you are alerted about in Settings.',
    ],
  },
  {
    icon: CalendarClock,
    title: 'Reading the Tender Timeline',
    points: [
      'The timeline on a tender page shows published, opening and closing dates.',
      'The red line and dot show where today falls; it moves every minute.',
    ],
  },
  {
    icon: CircleDollarSign,
    title: 'Amounts and currency',
    points: [
      'Indian tenders show the estimated cost in rupees (₹).',
      'Tenders outside India show the amount in US dollars ($).',
    ],
  },
];

const FAQS = [
  {
    q: "Why don't I see a tender that is on GeM or CPPP?",
    a: 'Sources are read at set times, so a brand-new tender can take a little while to appear. Some portals also limit automated reading. If it is still missing after a few hours, tell your admin from the Contact admin tab.',
  },
  {
    q: 'Why does a source show "Not working"?',
    a: 'The portal did not answer or changed its page. TenderIQ keeps trying and admins are alerted. Check System status to see which sources are working right now.',
  },
  {
    q: 'Why do I see a tender only once when it is on two portals?',
    a: 'TenderIQ compares tenders across sources and shows each tender once, so your list has no duplicates.',
  },
  {
    q: 'I forgot my password. What do I do?',
    a: 'Use "Forgot password?" on the sign-in page, or ask your admin to reset it for you.',
    link: { to: '/forgot-password', label: 'Open Forgot password' },
  },
  {
    q: 'My account says it is waiting for approval.',
    a: 'New sign-ups are approved by an admin before they can sign in. Once approved, sign in again.',
  },
  {
    q: 'Why are some regions paused?',
    a: 'Some outside-India regions are paused for now to keep the server fast. They will be turned back on step by step.',
  },
  {
    q: 'What is a reverse auction, and why does it close one or two days after it starts?',
    a: REVERSE_AUCTION_HELP.join(' '),
  },
];

const CATEGORIES = ['Bug or error', 'Missing tender', 'Wrong tender data', 'Account or access', 'Feature request'];

function PreviewNote({ children }) {
  return (
    <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
      <Info className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{children}</span>
    </div>
  );
}

function HelpTab() {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {GUIDES.map(({ icon: Icon, title, points }) => (
        <section key={title} className="rounded-xl border border-gray-200 bg-white p-5">
          <div className="flex items-center gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-700">
              <Icon className="h-[18px] w-[18px]" />
            </span>
            <h3 className="text-sm font-semibold text-gray-900">{title}</h3>
          </div>
          <ul className="mt-3 space-y-1.5 pl-1">
            {points.map((p) => (
              <li key={p} className="flex gap-2 text-sm leading-relaxed text-gray-600">
                <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-gray-400" />
                {p}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function FaqTab() {
  const [open, setOpen] = useState(0);
  return (
    <div className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
      {FAQS.map((f, i) => {
        const isOpen = open === i;
        return (
          <div key={f.q}>
            <button
              type="button"
              onClick={() => setOpen(isOpen ? -1 : i)}
              aria-expanded={isOpen}
              className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left"
            >
              <span className="text-sm font-semibold text-gray-900">{f.q}</span>
              <ChevronDown className={clsx('h-4 w-4 shrink-0 text-gray-400 transition-transform', isOpen && 'rotate-180')} />
            </button>
            {isOpen && (
              <div className="px-5 pb-4 text-sm leading-relaxed text-gray-600">
                {f.a}
                {f.link && (
                  <Link to={f.link.to} className="ml-1 font-semibold text-brand-600 hover:text-brand-700 hover:underline">
                    {f.link.label}
                  </Link>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function ContactTab() {
  const user = useAuth((s) => s.user);
  const [category, setCategory] = useState(CATEGORIES[0]);
  const [message, setMessage] = useState('');
  const [sent, setSent] = useState(false);

  if (sent) {
    return (
      <div className="space-y-4 rounded-xl border border-gray-200 bg-white p-6">
        <div className="flex items-start gap-3">
          <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-emerald-600" />
          <div>
            <h3 className="text-base font-semibold text-gray-900">Request received</h3>
            <p className="mt-1 text-sm text-gray-600">
              Your admins have been told about your <span className="font-medium">{category.toLowerCase()}</span> request.
              You&apos;ll see their reply in Alerts.
            </p>
          </div>
        </div>
        <PreviewNote>
          <strong className="font-semibold">Preview:</strong> requests aren&apos;t sent yet.
        </PreviewNote>
        <Button variant="outline" onClick={() => { setSent(false); setMessage(''); }}>
          Send another request
        </Button>
      </div>
    );
  }

  return (
    <form
      onSubmit={(e) => { e.preventDefault(); if (message.trim()) setSent(true); }}
      className="space-y-5 rounded-xl border border-gray-200 bg-white p-6"
    >
      <div>
        <p className="mb-2 text-sm font-medium text-gray-700">What is it about?</p>
        <div className="flex flex-wrap gap-2">
          {CATEGORIES.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setCategory(c)}
              className={clsx(
                'rounded-full border px-3 py-1.5 text-sm transition-colors',
                category === c
                  ? 'border-brand-500 bg-brand-500 bg-brand-gradient text-white'
                  : 'border-gray-300 bg-white text-gray-700 hover:border-brand-600',
              )}
            >
              {c}
            </button>
          ))}
        </div>
      </div>
      <div>
        <label htmlFor="support-message" className="mb-1.5 block text-sm font-medium text-gray-700">
          Describe the problem or request
        </label>
        <textarea
          id="support-message"
          rows={5}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="For a missing or wrong tender, paste its reference number or link."
          className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 placeholder:text-gray-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
        />
      </div>
      <p className="text-xs text-gray-500">
        Sent as <span className="font-medium text-gray-700">{user?.full_name || user?.fullName || user?.email || 'you'}</span>
        {user?.role ? ` (${user.role})` : ''}. Admins reply through your Alerts.
      </p>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <Button type="submit" disabled={!message.trim()}>
          <Send className="h-4 w-4" /> Send to admins
        </Button>
      </div>
      <PreviewNote>
        <strong className="font-semibold">Preview:</strong> requests aren&apos;t sent yet. For now, contact your admin directly.
      </PreviewNote>
    </form>
  );
}

/* Admin: requests sent from Contact admin by viewers, analysts and managers. Preview: example
 * requests only — the real list comes once requests are saved on the server. */
const EXAMPLE_REQUESTS = [
  { id: 1, name: 'Example Viewer', role: 'viewer', category: 'Missing tender', message: 'A GeM bid for marine fenders published this morning is not in the Tenders list yet.', minsAgo: 25, status: 'open' },
  { id: 2, name: 'Example Manager', role: 'manager', category: 'Wrong tender data', message: 'Closing date on a CPPP port dredging tender shows 5 Dec, the portal says 12 Dec.', minsAgo: 140, status: 'open' },
  { id: 3, name: 'Example Viewer', role: 'viewer', category: 'Account or access', message: 'I need to shortlist tenders for my team. Can my role be changed?', minsAgo: 60 * 26, status: 'in_progress' },
  { id: 4, name: 'Example Manager', role: 'manager', category: 'Feature request', message: 'Could we export the Shortlisted page to Excel?', minsAgo: 60 * 50, status: 'resolved' },
];

const REQUEST_STATUS = {
  open: { label: 'Open', cls: 'bg-blue-50 text-blue-700 ring-blue-200' },
  in_progress: { label: 'In progress', cls: 'bg-amber-50 text-amber-700 ring-amber-200' },
  resolved: { label: 'Resolved', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
};

const ROLE_BADGE = {
  viewer: 'bg-gray-100 text-gray-700',
  analyst: 'bg-emerald-50 text-emerald-700',
  manager: 'bg-brand-50 text-brand-700',
};

function RequestsTab() {
  const [items, setItems] = useState(EXAMPLE_REQUESTS);
  const [filter, setFilter] = useState('open');
  const setStatus = (id, status) => setItems((xs) => xs.map((x) => (x.id === id ? { ...x, status } : x)));

  const counts = { all: items.length };
  items.forEach((x) => { counts[x.status] = (counts[x.status] || 0) + 1; });
  const shown = items.filter((x) => filter === 'all' || x.status === filter);
  const filters = [['open', 'Open'], ['in_progress', 'In progress'], ['resolved', 'Resolved'], ['all', 'All']];

  return (
    <div className="space-y-4">
      <PreviewNote>
        <strong className="font-semibold">Preview:</strong> these are example requests. Real requests from viewers,
        analysts and managers will appear here once Contact admin starts sending.
      </PreviewNote>

      <div className="flex flex-wrap gap-2">
        {filters.map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setFilter(key)}
            className={clsx(
              'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm transition-colors',
              filter === key ? 'border-brand-500 bg-brand-500 bg-brand-gradient text-white' : 'border-gray-300 bg-white text-gray-700 hover:border-brand-600',
            )}
          >
            {label}
            <span className={clsx('rounded-full px-1.5 text-xs', filter === key ? 'bg-white/20' : 'bg-gray-100 text-gray-500')}>
              {counts[key] || 0}
            </span>
          </button>
        ))}
      </div>

      {shown.length === 0 ? (
        <div className="rounded-xl border border-dashed border-gray-300 bg-white px-6 py-12 text-center text-sm text-gray-500">
          <Inbox className="mx-auto mb-2 h-6 w-6 text-gray-400" />
          No {filter === 'all' ? '' : REQUEST_STATUS[filter].label.toLowerCase()} requests.
        </div>
      ) : (
        <ul className="space-y-3">
          {shown.map((r) => {
            const st = REQUEST_STATUS[r.status];
            return (
              <li key={r.id} className="rounded-xl border border-gray-200 bg-white p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-gray-100 text-sm font-semibold text-gray-600">
                      {r.name.split(' ').map((w) => w[0]).join('').slice(0, 2)}
                    </span>
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-gray-900">
                        {r.name}
                        <span className={clsx('rounded-full px-2 py-0.5 text-[11px] font-medium capitalize', ROLE_BADGE[r.role])}>{r.role}</span>
                      </p>
                      <p className="text-xs text-gray-500">{r.category} · {timeAgo(new Date(Date.now() - r.minsAgo * 60000))}</p>
                    </div>
                  </div>
                  <span className={clsx('rounded-full px-2.5 py-1 text-xs font-medium ring-1', st.cls)}>{st.label}</span>
                </div>
                <p className="mt-3 text-sm leading-relaxed text-gray-700">{r.message}</p>
                {r.status !== 'resolved' && (
                  <div className="mt-4 flex flex-wrap gap-2">
                    {r.status === 'open' && (
                      <Button size="sm" variant="outline" onClick={() => setStatus(r.id, 'in_progress')}>Mark in progress</Button>
                    )}
                    <Button size="sm" onClick={() => setStatus(r.id, 'resolved')}>
                      <CheckCircle2 className="h-4 w-4" /> Resolve
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function sourceState(s) {
  if (!s.is_active) return { label: 'Paused', icon: PauseCircle, cls: 'text-gray-500 bg-gray-100' };
  if (s.health?.failing) return { label: 'Not working', icon: XCircle, cls: 'text-red-700 bg-red-50' };
  return { label: 'Working', icon: CheckCircle2, cls: 'text-emerald-700 bg-emerald-50' };
}

function timeAgo(v) {
  if (!v) return 'never';
  const mins = Math.round((Date.now() - new Date(v).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

function StatusTab() {
  const [sources, setSources] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    api.get('/sources')
      .then((res) => setSources(Array.isArray(res.data) ? res.data : res.data?.items || []))
      .catch(() => setError('Could not load source status.'));
  }, []);

  const counts = useMemo(() => {
    const c = { Working: 0, 'Not working': 0, Paused: 0 };
    (sources || []).forEach((s) => { c[sourceState(s).label] += 1; });
    return c;
  }, [sources]);

  if (error) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
        <AlertCircle className="h-4 w-4" /> {error}
      </div>
    );
  }
  if (!sources) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 6 }).map((_, i) => <div key={i} className="skeleton h-12 rounded-lg" />)}
      </div>
    );
  }

  const allGood = counts['Not working'] === 0;
  return (
    <div className="space-y-4">
      <div className={clsx(
        'flex items-center gap-3 rounded-xl border px-5 py-4',
        allGood ? 'border-emerald-200 bg-emerald-50' : 'border-amber-200 bg-amber-50',
      )}>
        {allGood ? <CheckCircle2 className="h-5 w-5 text-emerald-600" /> : <AlertCircle className="h-5 w-5 text-amber-600" />}
        <div className="text-sm">
          <p className={clsx('font-semibold', allGood ? 'text-emerald-800' : 'text-amber-800')}>
            {allGood ? 'All active sources are working' : `${counts['Not working']} source${counts['Not working'] === 1 ? '' : 's'} not working right now`}
          </p>
          <p className="text-gray-600">
            {counts.Working} working · {counts['Not working']} not working · {counts.Paused} paused
          </p>
        </div>
      </div>
      <div className="overflow-hidden rounded-xl border border-gray-200 bg-white">
        <ul className="divide-y divide-gray-100">
          {sources.map((s) => {
            const st = sourceState(s);
            const Icon = st.icon;
            return (
              <li key={s.id} className="flex items-center justify-between gap-4 px-5 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-gray-900">{s.name}</p>
                  <p className="text-xs text-gray-500">Last checked {timeAgo(s.last_scraped_at)}</p>
                </div>
                <span className={clsx('inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium', st.cls)}>
                  <Icon className="h-3.5 w-3.5" /> {st.label}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

export default function SupportPage() {
  const role = useAuth((s) => s.user?.role);
  const tabs = useMemo(() => tabsForRole(role), [role]);
  const [tab, setTab] = useState('help');
  const current = tabs.some((t) => t.key === tab) ? tab : 'help';

  return (
    <div className="mx-auto max-w-4xl space-y-6 pb-16">
      <div className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-brand-500 text-white">
          <LifeBuoy className="h-5 w-5" />
        </span>
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-gray-900 sm:text-3xl">Support</h1>
          <p className="mt-1 text-sm text-gray-500">Guides, answers, and a direct line to your admins.</p>
        </div>
      </div>

      <div className="flex gap-1 overflow-x-auto rounded-xl border border-gray-200 bg-gray-50 p-1 no-scrollbar" role="tablist">
        {tabs.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={current === key}
            onClick={() => setTab(key)}
            className={clsx(
              'flex shrink-0 items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors sm:flex-1 sm:justify-center',
              current === key ? 'bg-white text-gray-900 shadow-sm ring-1 ring-gray-200' : 'text-gray-500 hover:text-gray-900',
            )}
          >
            <Icon className="h-4 w-4" /> {label}
          </button>
        ))}
      </div>

      {current === 'help' && <HelpTab />}
      {current === 'faq' && <FaqTab />}
      {current === 'contact' && <ContactTab />}
      {current === 'requests' && <RequestsTab />}
      {current === 'status' && <StatusTab />}
    </div>
  );
}
