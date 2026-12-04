import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, Clock, Gavel, Loader2, SearchX } from 'lucide-react';
import api from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { isReverseAuction } from '@/lib/reverse-auction';

/*
 * Header search suggestions (4 Dec 2026): while typing in the search bar on any page, the top
 * matching open tenders appear under it, or a clear "No results" message. Enter or "See all"
 * opens the full results on the Tenders page; clicking a tender opens it directly.
 * Same search as the Tenders page (smart words such as "reverse auction", sources, places).
 */

const MIN_CHARS = 2;
const WAIT_MS = 300;
const SHOW = 5;

export default function SearchSuggest({ query, open, onClose, onSeeAll, onOpenTender }) {
  const q = query.trim();
  const [state, setState] = useState({ q: '', loading: false, items: [], total: 0, error: false });
  const seq = useRef(0);

  useEffect(() => {
    if (!open || q.length < MIN_CHARS) return undefined;
    const my = ++seq.current;
    setState((s) => ({ ...s, loading: true }));
    const t = setTimeout(async () => {
      try {
        const { data } = await api.get('/tenders', { params: { search: q, page: 1, page_size: SHOW } });
        if (my !== seq.current) return;
        setState({ q, loading: false, items: data.items || [], total: Number(data.total || 0), error: false });
      } catch {
        if (my === seq.current) setState({ q, loading: false, items: [], total: 0, error: true });
      }
    }, WAIT_MS);
    return () => clearTimeout(t);
  }, [q, open]);

  if (!open || q.length < MIN_CHARS) return null;
  const fresh = state.q === q;
  const waiting = state.loading || !fresh;

  return (
    <div
      className="absolute left-0 right-0 top-full z-50 mt-2 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-xl shadow-brand-900/10"
      role="listbox"
      aria-label="Search results"
      onMouseDown={(e) => e.preventDefault()} // keep the input focused while clicking inside
    >
      {waiting && !fresh ? (
        <div className="flex items-center gap-2 px-4 py-4 text-sm text-gray-500">
          <Loader2 className="h-4 w-4 animate-spin text-brand-500" /> Searching for “{q}”…
        </div>
      ) : state.error ? (
        <div className="px-4 py-4 text-sm text-gray-500">Search didn’t answer. Press Enter to try on the Tenders page.</div>
      ) : state.total === 0 ? (
        // No results: say so plainly
        <div className="flex items-start gap-3 px-4 py-5">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-gray-100 text-gray-400">
            <SearchX className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-gray-900">No results for “{q}”</p>
            <p className="mt-0.5 text-xs leading-relaxed text-gray-500">
              No open tender matches. Check the spelling, try a shorter or more general word, or search by bid number.
            </p>
          </div>
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between px-4 pb-1.5 pt-3">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-400">
              {state.total.toLocaleString()} open tender{state.total === 1 ? '' : 's'}
            </p>
            {waiting && <Loader2 className="h-3.5 w-3.5 animate-spin text-brand-500" />}
          </div>
          <ul className="max-h-80 overflow-y-auto px-1.5 pb-1.5">
            {state.items.map((t) => {
              const auction = isReverseAuction(t);
              return (
                <li key={t.id}>
                  <button
                    type="button"
                    onClick={() => { onOpenTender(t.id); onClose(); }}
                    className="suggest-row flex w-full items-start gap-3 rounded-lg px-2.5 py-2 text-left"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-1 text-sm font-medium text-gray-900">{t.title}</span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-gray-500">
                        {t.reference_number && <span className="font-mono">{t.reference_number}</span>}
                        {auction && (
                          <span className="inline-flex items-center gap-0.5 font-semibold text-violet-700"><Gavel className="h-3 w-3" /> Reverse auction</span>
                        )}
                        {t.organization && <span className="truncate">{t.organization}</span>}
                      </span>
                    </span>
                    {t.submission_deadline && (
                      <span className="flex shrink-0 items-center gap-1 pt-0.5 text-[11px] text-gray-500">
                        <Clock className="h-3 w-3" /> {formatDate(t.submission_deadline, 'dd MMM')}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
          <button
            type="button"
            onClick={() => { onSeeAll(); onClose(); }}
            className="suggest-row flex w-full items-center justify-between border-t border-gray-100 px-4 py-2.5 text-sm font-semibold text-brand-600"
          >
            See all {state.total.toLocaleString()} result{state.total === 1 ? '' : 's'} for “{q}”
            <ArrowRight className="h-4 w-4" />
          </button>
        </>
      )}
    </div>
  );
}
