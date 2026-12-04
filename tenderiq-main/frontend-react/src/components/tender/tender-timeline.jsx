import React, { useEffect, useState } from 'react';
import { Clock } from 'lucide-react';
import { clsx } from 'clsx';

/*
 * Tender page → Overview: the tender's key dates as a vertical timeline (Indian time, IST).
 * Steps (only those the tender has, in date order): Tender published · Bid submission opens ·
 * Clarification / pre-bid queries · Bid submission deadline · Bid opening.
 * Past steps: green dot + "Completed". The next step: navy dot + "Today" / "Upcoming · N days".
 * Later steps: hollow dot + "Upcoming · N days". A passed deadline reads "Closed".
 * `compact`: for a narrow column — the date sits above each step instead of in its own column.
 * Live: the line between two steps fills (red) with the time that has passed, and a pulsing red
 * "now" dot sits on it at today's position, moving toward the next date; the timeline redraws
 * every minute, so the fill, the dot and the "Upcoming · N days" / "Today" badges stay current.
 */

const TICK_MS = 60 * 1000;
const clamp01 = (x) => Math.min(1, Math.max(0, x));

const TZ = 'Asia/Kolkata';
const DAY = 24 * 60 * 60 * 1000;

const toDate = (v) => {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

// "Dec 01, 2026" and "11:30 IST"; no time for date-only values (midnight IST)
const fmtDay = (d) => d.toLocaleDateString('en-US', { timeZone: TZ, month: 'short', day: '2-digit', year: 'numeric' });
const fmtTime = (d) => {
  const t = d.toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
  return t === '00:00' ? null : `${t} IST`;
};
// Whole calendar days between today and the date, in India
const istDayNumber = (d) => {
  const [y, m, day] = d.toLocaleDateString('en-CA', { timeZone: TZ }).split('-').map(Number);
  return Date.UTC(y, m - 1, day) / DAY;
};

export default function TenderTimeline({ tender, compact = false }) {
  // the current time, refreshed every minute (live fill, "now" dot and badges)
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(t);
  }, []);

  if (!tender) return null;
  // GeM reverse auctions ("GEM/…/R/…"): GeM gives the auction's start time, not a publish date
  const isReverseAuction = /^GEM\/.*\/R\//i.test(tender.reference_number || tender.reference_no || '');
  const portal = tender.source_name ? tender.source_name.replace(/\s*\(.*\)\s*$/, '') : null;
  const steps = [
    isReverseAuction
      ? { key: 'published', title: 'Reverse Auction Starts', text: 'Sellers can start bidding in the reverse auction.', date: tender.published_date || tender.issue_date }
      : { key: 'published', title: 'Tender Published', text: 'Tender notice published.', date: tender.published_date || tender.issue_date },
    { key: 'start', title: 'Bid Submission Opens', text: 'Bids can be submitted from this date.', date: tender.submission_start_date },
    { key: 'clarify', title: 'Clarification / Pre-bid Queries', text: 'Last date to send questions to the buyer.', date: tender.clarification_date },
    {
      key: 'deadline',
      title: isReverseAuction ? 'Reverse Auction Ends' : 'Bid Submission Deadline',
      text: isReverseAuction
        ? 'The lowest price when the auction closes wins.'
        : portal ? `Online submission via ${portal}.` : 'Online submission via the eProcurement portal.',
      date: tender.submission_deadline || tender.closing_date || tender.submission_end_date,
      deadline: true,
    },
    { key: 'opening', title: 'Bid Opening', text: 'Bids are opened by the buyer.', date: tender.opening_date },
  ]
    .map((s) => ({ ...s, d: toDate(s.date) }))
    .filter((s) => s.d)
    // the same moment twice (e.g. a portal giving one date for two steps) is shown once
    .filter((s, i, all) => all.findIndex((x) => x.d.getTime() === s.d.getTime()) === i)
    .sort((a, b) => a.d - b.d);

  if (!steps.length) return null;

  const today = istDayNumber(new Date(now));
  const nextIdx = steps.findIndex((s) => s.d.getTime() > now);
  // Today is before the first date (e.g. a reverse auction that starts tomorrow): a live "Now"
  // step goes on top, counting down to the first date, so the timeline never looks stuck
  const beforeStart = now < steps[0].d.getTime();
  const untilFirstMs = beforeStart ? steps[0].d.getTime() - now : 0;
  const untilFirst = untilFirstMs >= DAY
    ? `${Math.floor(untilFirstMs / DAY)} d ${Math.floor((untilFirstMs % DAY) / 3600000)} h`
    : `${Math.floor(untilFirstMs / 3600000)} h ${Math.floor((untilFirstMs % 3600000) / 60000)} min`;
  const nowDate = new Date(now);

  return (
    <section className={clsx('rounded-xl border border-gray-200 bg-white shadow-sm', compact ? 'p-5' : 'p-4 sm:p-6')} aria-labelledby="tender-timeline-title">
      <div className={clsx('flex items-center gap-3', compact ? 'mb-4' : 'mb-5')}>
        <span className={clsx('grid place-items-center rounded-lg bg-brand-50 text-brand-600', compact ? 'h-8 w-8' : 'h-10 w-10')}>
          <Clock className={compact ? 'h-4 w-4' : 'h-5 w-5'} />
        </span>
        <h2 id="tender-timeline-title" className={clsx('font-semibold text-gray-900', compact ? 'text-sm' : 'text-lg')}>Tender Timeline</h2>
      </div>

      <ol className="relative">
        {beforeStart && (
          <li
            className={compact
              ? 'grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-3'
              : 'grid grid-cols-[minmax(0,7.5rem)_1.5rem_minmax(0,1fr)] gap-x-3 sm:grid-cols-[9rem_2rem_minmax(0,1fr)] sm:gap-x-4'}
          >
            {!compact && (
              <div className="pb-7 pt-0.5 text-right sm:text-left">
                <p className="text-sm font-bold text-red-600 sm:text-base">{fmtDay(nowDate)}</p>
                <p className="text-xs text-gray-400 sm:text-sm">{fmtTime(nowDate) || '00:00 IST'}</p>
              </div>
            )}
            {/* dashed red line from "now" down to the first date */}
            <div className="relative flex justify-center">
              <span className="absolute top-5 bottom-0 border-l-2 border-dashed border-red-300" aria-hidden />
              <span className="relative z-10 mt-1 grid h-4 w-4 place-items-center" aria-hidden>
                <span className="absolute inset-0 animate-ping rounded-full bg-red-400 opacity-60" />
                <span className="relative block h-3 w-3 rounded-full border-2 border-white bg-red-600 shadow" />
              </span>
            </div>
            <div className={compact ? 'pb-6' : 'pb-7'}>
              {compact && (
                <p className="text-xs font-semibold text-red-600">
                  {fmtDay(nowDate)}<span className="font-normal text-gray-400"> · {fmtTime(nowDate) || '00:00 IST'}</span>
                </p>
              )}
              <p className={clsx('font-semibold text-gray-900', compact && 'mt-0.5 text-sm')}>Now</p>
              <p className="mt-0.5 text-sm text-gray-500">{steps[0].title} in {untilFirst}.</p>
              <span className="mt-3 inline-block rounded-md bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-600">Live · not started yet</span>
            </div>
          </li>
        )}
        {steps.map((s, i) => {
          const past = s.d.getTime() <= now;
          const isNext = i === nextIdx;
          const days = istDayNumber(s.d) - today;
          const badge = past
            ? (s.deadline ? { text: 'Closed', cls: 'bg-gray-100 text-gray-600' } : { text: 'Completed', cls: 'bg-green-50 text-green-700' })
            : days <= 0
              ? (() => {
                const ms = s.d.getTime() - now;
                return { text: `Today · ${Math.floor(ms / 3600000)} h ${Math.floor((ms % 3600000) / 60000)} min left`, cls: 'bg-amber-50 text-amber-700' };
              })()
              : { text: `Upcoming · ${days} day${days === 1 ? '' : 's'}`, cls: isNext ? 'bg-brand-50 text-brand-700' : 'bg-gray-100 text-gray-500' };
          const time = fmtTime(s.d);
          const last = i === steps.length - 1;
          // Live line to the next step: how much of the time between the two dates has passed
          const nextD = !last ? steps[i + 1].d.getTime() : null;
          const span = nextD ? nextD - s.d.getTime() : 0;
          const filled = nextD ? (span > 0 ? clamp01((now - s.d.getTime()) / span) : (now >= nextD ? 1 : 0)) : 0;
          const nowHere = nextD && now >= s.d.getTime() && now < nextD; // "now" lies on this segment
          const leftMs = nowHere ? nextD - now : 0;
          const leftText = leftMs >= DAY ? `${Math.floor(leftMs / DAY)} d ${Math.floor((leftMs % DAY) / 3600000)} h left`
            : `${Math.floor(leftMs / 3600000)} h ${Math.floor((leftMs % 3600000) / 60000)} min left`;
          return (
            <li
              key={s.key}
              className={compact
                // narrow (right column): dot | date above the step
                ? 'grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-3'
                : 'grid grid-cols-[minmax(0,7.5rem)_1.5rem_minmax(0,1fr)] gap-x-3 sm:grid-cols-[9rem_2rem_minmax(0,1fr)] sm:gap-x-4'}
            >
              {/* date (wide layout: its own column) */}
              {!compact && (
                <div className="pb-7 pt-0.5 text-right sm:text-left">
                  <p className="text-sm font-bold text-gray-900 sm:text-base">{fmtDay(s.d)}</p>
                  {time && <p className="text-xs text-gray-400 sm:text-sm">{time}</p>}
                </div>
              )}
              {/* dot + line */}
              <div className="relative flex justify-center">
                {!last && <span className="absolute top-5 bottom-0 w-0.5 bg-gray-200" aria-hidden />}
                {/* live: the part of the line that time has already covered */}
                {!last && filled > 0 && (
                  <span
                    className="absolute top-5 w-0.5 bg-red-500 transition-[height] duration-700"
                    style={{ height: `calc((100% - 1.25rem) * ${filled})` }}
                    aria-hidden
                  />
                )}
                {/* live: "now" on the line, moving toward the next date */}
                {nowHere && (
                  <span
                    className="absolute left-1/2 z-20 -translate-x-1/2 transition-[top] duration-700"
                    style={{ top: `calc(1.25rem + (100% - 1.25rem) * ${filled} - 6px)` }}
                    title={`Now · ${leftText} to ${steps[i + 1].title.toLowerCase()}`}
                  >
                    <span className="absolute inset-0 animate-ping rounded-full bg-red-400 opacity-60" aria-hidden />
                    <span className="relative block h-3 w-3 rounded-full border-2 border-white bg-red-600 shadow" aria-hidden />
                    <span className="sr-only">Now: {leftText} to {steps[i + 1].title}</span>
                  </span>
                )}
                <span
                  className={clsx(
                    'relative z-10 mt-1 h-4 w-4 rounded-full',
                    past ? 'bg-green-500' : isNext ? 'border-[3px] border-brand-700 bg-white' : 'border-2 border-gray-300 bg-white',
                  )}
                  aria-hidden
                />
              </div>
              {/* step */}
              <div className={compact ? 'pb-6' : 'pb-7'}>
                {compact && (
                  <p className="text-xs font-semibold text-gray-500">
                    {fmtDay(s.d)}{time ? <span className="font-normal text-gray-400"> · {time}</span> : null}
                  </p>
                )}
                <p className={clsx('font-semibold text-gray-900', compact && 'mt-0.5 text-sm')}>{s.title}</p>
                <p className="mt-0.5 text-sm text-gray-500">{s.text}</p>
                <span className={clsx('mt-3 inline-block rounded-md px-2 py-0.5 text-xs font-semibold', badge.cls)}>{badge.text}</span>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
