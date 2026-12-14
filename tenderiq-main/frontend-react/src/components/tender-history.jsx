import React, { useEffect, useState } from 'react';
import {
  CalendarClock, FileStack, RefreshCw, ClipboardCheck, Star, Pencil, Search, History, Loader2, ArrowRight,
} from 'lucide-react';
import { clsx } from 'clsx';
import api from '@/lib/api';

const dt = (d, withTime = true) => {
  if (!d) return '';
  const x = new Date(d);
  if (Number.isNaN(x.getTime())) return '';
  return x.toLocaleString('en-IN', withTime
    ? { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }
    : { day: '2-digit', month: 'short', year: 'numeric' });
};
const days = (from, to) => Math.round((new Date(to) - new Date(from)) / 86400000);

/* ------------------------------------------------------------------ */
/*  "Deadline extended" — tender page banner and card chip             */
/* ------------------------------------------------------------------ */

/** Banner under the tender title when the portal gave more time. */
export function DeadlineExtendedBanner({ tender }) {
  const from = tender?.deadline_extended_from;
  const to = tender?.submission_deadline || tender?.submission_end_date;
  if (!from || !to) return null;
  const n = days(from, to);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-violet-200 bg-violet-50 px-4 py-3 text-sm text-violet-900">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-violet-600 text-white">
        <CalendarClock className="h-4 w-4" />
      </span>
      <span className="font-semibold">Deadline extended{n >= 1 ? ` by ${n} day${n === 1 ? '' : 's'}` : ''}</span>
      <span className="inline-flex items-center gap-1.5">
        <span className="text-violet-500 line-through">{dt(from, false)}</span>
        <ArrowRight className="h-3.5 w-3.5 text-violet-500" />
        <span className="font-semibold">{dt(to)}</span>
      </span>
      {tender.deadline_extended_at && (
        <span className="text-xs text-violet-600">· found {dt(tender.deadline_extended_at)} — see History</span>
      )}
    </div>
  );
}

/** Small chip for tender cards / lists. */
export function ExtendedChip({ tender, className }) {
  if (!tender?.deadline_extended_from) return null;
  const to = tender.submission_deadline || tender.submission_end_date;
  return (
    <span
      title={`Deadline extended: ${dt(tender.deadline_extended_from, false)} → ${dt(to, false)}`}
      className={clsx('inline-flex items-center gap-1 rounded-full bg-violet-50 px-2 py-0.5 text-[11px] font-semibold text-violet-700 ring-1 ring-violet-200', className)}>
      <CalendarClock className="h-3 w-3" /> Extended
    </span>
  );
}

/* ------------------------------------------------------------------ */
/*  History tab                                                        */
/* ------------------------------------------------------------------ */

const KIND = {
  extended: { icon: CalendarClock, dot: 'bg-violet-600 text-white', ring: 'border-violet-200 bg-violet-50/70' },
  earlier: { icon: CalendarClock, dot: 'bg-red-600 text-white', ring: 'border-red-200 bg-red-50/70' },
  check: { icon: RefreshCw, dot: 'bg-gray-400 text-white', ring: 'border-gray-200 bg-white' },
  documents: { icon: FileStack, dot: 'bg-sky-500 text-white', ring: 'border-sky-100 bg-sky-50/50' },
  // a corrigendum: value / EMD / fee changed, or a corrigendum document added (deadlineWatch.onCorrigendum)
  corrigendum: { icon: FileStack, dot: 'bg-amber-500 text-white', ring: 'border-amber-200 bg-amber-50/70' },
  updated: { icon: RefreshCw, dot: 'bg-sky-500 text-white', ring: 'border-gray-200 bg-white' },
  found: { icon: Search, dot: 'bg-emerald-500 text-white', ring: 'border-gray-200 bg-white' },
  assessment: { icon: ClipboardCheck, dot: 'bg-brand-500 text-white', ring: 'border-gray-200 bg-white' },
  shortlist: { icon: Star, dot: 'bg-amber-400 text-white', ring: 'border-gray-200 bg-white' },
  update: { icon: Pencil, dot: 'bg-gray-500 text-white', ring: 'border-gray-200 bg-white' },
};
const kindOf = (k) => KIND[k] || { icon: History, dot: 'bg-gray-400 text-white', ring: 'border-gray-200 bg-white' };

const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'portal', label: 'Portal changes' },
  { key: 'team', label: 'Team activity' },
];

export function TenderHistory({ tenderId }) {
  const [items, setItems] = useState(null);
  const [filter, setFilter] = useState('all');

  useEffect(() => {
    let alive = true;
    api.get(`/tenders/${tenderId}/history`)
      .then((r) => { if (alive) setItems(Array.isArray(r.data) ? r.data : (r.data.items || [])); })
      .catch(() => { if (alive) setItems([]); });
    return () => { alive = false; };
  }, [tenderId]);

  if (items === null) {
    return <div className="flex justify-center rounded-xl border border-gray-200 bg-white py-16"><Loader2 className="h-6 w-6 animate-spin text-brand-500" /></div>;
  }
  const shown = items.filter((i) => filter === 'all' || i.by === filter);
  const extensions = items.filter((i) => i.kind === 'extended').length;

  return (
    <div className="rounded-xl border border-gray-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 px-4 py-3 sm:px-6">
        <div>
          <h3 className="text-sm font-semibold text-gray-900">Tender history</h3>
          <p className="text-xs text-gray-500">
            {extensions ? <span className="font-semibold text-violet-700">{extensions} deadline extension{extensions === 1 ? '' : 's'} · </span> : null}
            What changed on the portal and what your team did, newest first
          </p>
        </div>
        <div className="flex rounded-lg bg-gray-100 p-0.5 text-xs font-medium">
          {FILTERS.map((f) => (
            <button key={f.key} type="button" onClick={() => setFilter(f.key)}
              className={clsx('rounded-md px-3 py-1.5 transition-colors', filter === f.key ? 'bg-white text-brand-700 shadow-sm' : 'text-gray-500 hover:text-gray-700')}>
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {shown.length === 0 ? (
        <div className="flex flex-col items-center py-14 text-center">
          <History className="mb-3 h-9 w-9 text-gray-300" />
          <p className="text-sm font-medium text-gray-600">Nothing here yet</p>
          <p className="mt-1 text-xs text-gray-400">{filter === 'team' ? 'Stars, edits and assessment sheets appear here.' : 'Deadline extensions and new documents appear here when the portal changes them.'}</p>
        </div>
      ) : (
        <ol className="relative space-y-3 px-4 py-5 sm:px-6">
          <span className="absolute bottom-6 left-[31px] top-6 w-px bg-gray-200 sm:left-[39px]" aria-hidden />
          {shown.map((i) => {
            const k = kindOf(i.kind);
            const Icon = k.icon;
            return (
              <li key={i.id} className="relative flex gap-3">
                <span className={clsx('relative z-10 grid h-8 w-8 shrink-0 place-items-center rounded-full ring-4 ring-white', k.dot)}>
                  <Icon className="h-4 w-4" />
                </span>
                <div className={clsx('min-w-0 flex-1 rounded-lg border px-3.5 py-2.5', k.ring)}>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <p className={clsx('text-sm font-semibold', i.kind === 'extended' ? 'text-violet-900' : 'text-gray-900')}>{i.title}</p>
                    <p className="text-xs text-gray-400">{dt(i.at)}</p>
                  </div>
                  {i.kind === 'earlier' && i.from && i.to && (
                    <p className="mt-1 flex flex-wrap items-center gap-1.5 text-sm text-red-900">
                      <span className="text-red-400 line-through">{dt(i.from, false)}</span>
                      <ArrowRight className="h-3.5 w-3.5 text-red-400" />
                      <span className="font-semibold">{dt(i.to, false)}</span>
                      <span className="rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-semibold text-white">{days(i.to, i.from)} day{days(i.to, i.from) === 1 ? '' : 's'} less</span>
                    </p>
                  )}
                  {i.kind === 'extended' && i.from && i.to && (
                    <p className="mt-1 flex flex-wrap items-center gap-1.5 text-sm text-violet-900">
                      <span className="text-violet-500 line-through">{dt(i.from, false)}</span>
                      <ArrowRight className="h-3.5 w-3.5 text-violet-500" />
                      <span className="font-semibold">{dt(i.to, false)}</span>
                      <span className="rounded-full bg-violet-600 px-2 py-0.5 text-[11px] font-semibold text-white">+{days(i.from, i.to)} day{days(i.from, i.to) === 1 ? '' : 's'}</span>
                    </p>
                  )}
                  {i.kind === 'found' && i.to && (
                    <p className="mt-1 text-xs text-gray-500">Original deadline: {dt(i.to, false)}</p>
                  )}
                  {i.parts?.length > 0 && (
                    <ul className="mt-1 space-y-0.5 text-xs text-gray-600">
                      {i.parts.map((p, n) => (
                        <li key={n}><span className="font-medium text-gray-700">{p.label}:</span>{' '}
                          {p.from ? <>{dt(p.from)} → {dt(p.to)}</> : p.text}</li>
                      ))}
                    </ul>
                  )}
                  <p className="mt-1 text-[11px] font-medium uppercase tracking-wide text-gray-400">
                    {i.by === 'portal' ? `Portal · ${i.actor}` : `Team · ${i.actor}`}
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
