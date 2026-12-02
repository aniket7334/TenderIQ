import React from 'react';
import { clsx } from 'clsx';

/*
 * Skeleton loading: grey shapes in the page's own layout, with a soft shimmer, while data loads —
 * instead of a spinner on an empty page. The shimmer (`.skeleton` in globals.css) stops for people
 * who turned on "reduce motion". Each page skeleton says "Loading …" to screen readers.
 */

export function Skeleton({ className = '', rounded = 'rounded-md' }) {
  return <span aria-hidden className={clsx('skeleton block', rounded, className)} />;
}

const Sr = ({ children }) => <span className="sr-only" role="status">{children}</span>;

/* Tenders list — table rows, phone rows, or cards (same layout as the real list) */
export function TenderListSkeleton({ layout = 'table', rows = 8 }) {
  const list = Array.from({ length: rows });
  if (layout === 'cards') {
    return (
      <ul className="space-y-3 bg-gray-50/60 p-3 sm:p-4" aria-busy="true">
        <Sr>Loading tenders…</Sr>
        {list.map((_, i) => (
          <li key={i} className="rounded-xl border border-gray-200 bg-white p-4 sm:p-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:gap-5">
              <div className="flex min-w-0 flex-1 gap-3">
                <Skeleton className="mt-0.5 h-5 w-6" />
                <div className="min-w-0 flex-1 space-y-2.5">
                  <div className="flex gap-1.5">
                    <Skeleton className="h-5 w-20" rounded="rounded-full" />
                    <Skeleton className="h-5 w-16" rounded="rounded-full" />
                    <Skeleton className="h-5 w-28" rounded="rounded-full" />
                  </div>
                  <Skeleton className="h-4 w-11/12" />
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-4 w-56" />
                  <Skeleton className="h-3.5 w-40" />
                </div>
              </div>
              <div className="flex items-center gap-2 pl-9 sm:flex-col sm:items-end sm:pl-0">
                <Skeleton className="h-6 w-32" rounded="rounded-full" />
                <Skeleton className="h-9 w-32" rounded="rounded-lg" />
              </div>
            </div>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div aria-busy="true">
      <Sr>Loading tenders…</Sr>
      {/* laptop and up: table rows */}
      <div className="hidden xl:block">
        {/* header row, same column widths as the table */}
        <div className="flex items-center gap-4 border-b border-gray-100 px-4 py-3">
          {[3, 22, 11, 16, 9, 10, 12, 9, 8].map((w, i) => (
            <div key={i} style={{ width: `${w}%` }}><Skeleton className="h-3 w-3/5" rounded="rounded" /></div>
          ))}
        </div>
        {list.map((_, i) => (
          <div key={i} className="flex items-center gap-4 border-b border-gray-50 px-4 py-5">
            <div style={{ width: '3%' }}><Skeleton className="h-4 w-4" rounded="rounded" /></div>
            <div style={{ width: '22%' }} className="space-y-2">
              <Skeleton className={clsx('h-4', i % 3 === 0 ? 'w-11/12' : i % 3 === 1 ? 'w-4/5' : 'w-3/4')} />
              <Skeleton className="h-3 w-1/2" />
            </div>
            <div style={{ width: '11%' }}><Skeleton className="h-5 w-20" rounded="rounded-full" /></div>
            <div style={{ width: '16%' }} className="space-y-1.5"><Skeleton className="h-4 w-28" /><Skeleton className="h-3 w-12" /></div>
            <div style={{ width: '9%' }}><Skeleton className="h-7 w-16" /></div>
            <div style={{ width: '10%' }} className="space-y-1.5"><Skeleton className="h-4 w-14" /><Skeleton className="h-3 w-10" /></div>
            <div style={{ width: '12%' }} className="flex justify-end"><Skeleton className="h-4 w-20" /></div>
            <div style={{ width: '9%' }}><Skeleton className="h-4 w-16" /></div>
            <div style={{ width: '8%' }} className="flex justify-center gap-2"><Skeleton className="h-5 w-5" /><Skeleton className="h-5 w-5" /></div>
          </div>
        ))}
      </div>
      {/* phone and tablet: stacked rows */}
      <ul className="divide-y divide-gray-100 xl:hidden">
        {list.map((_, i) => (
          <li key={i} className="space-y-2 px-4 py-4">
            <div className="flex justify-between gap-3"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-5 w-16" rounded="rounded-full" /></div>
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-3 w-40" />
            <Skeleton className="h-3 w-32" />
            <div className="flex gap-2 pt-1"><Skeleton className="h-5 w-16" rounded="rounded-full" /><Skeleton className="h-5 w-20" rounded="rounded-full" /></div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* Tender page — header, tabs, details card on the left; timeline / tags / owner on the right */
export function TenderDetailSkeleton() {
  return (
    <div className="space-y-5" aria-busy="true">
      <Sr>Loading tender…</Sr>
      <Skeleton className="h-4 w-32" />
      <div className="space-y-3">
        <div className="flex gap-2"><Skeleton className="h-4 w-40" /><Skeleton className="h-5 w-20" rounded="rounded-full" /></div>
        <Skeleton className="h-7 w-3/4" />
        <Skeleton className="h-7 w-1/2" />
        <Skeleton className="h-4 w-64" />
      </div>
      {/* action buttons */}
      <div className="flex flex-wrap gap-2">
        {[6, 7, 9, 7, 6].map((w, i) => (
          <div key={i} style={{ width: `${w}rem` }}><Skeleton className="h-9 w-full" rounded="rounded-lg" /></div>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <div className="flex gap-6 border-b border-gray-200 pb-3">
            {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-4 w-20" />)}
          </div>
          <div className="rounded-xl border border-gray-200 bg-white p-6">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="mt-2 h-4 w-11/12" />
            <div className="mt-6 grid grid-cols-1 gap-6 sm:grid-cols-2">
              {Array.from({ length: 10 }).map((_, i) => (
                <div key={i} className="space-y-2"><Skeleton className="h-3 w-24" /><Skeleton className={clsx('h-4', i % 2 ? 'w-32' : 'w-44')} /></div>
              ))}
            </div>
          </div>
        </div>
        <div className="space-y-6">
          <div className="rounded-xl border border-gray-200 bg-white p-5">
            <div className="flex items-center gap-3"><Skeleton className="h-8 w-8" rounded="rounded-lg" /><Skeleton className="h-4 w-28" /></div>
            {[0, 1].map((i) => (
              <div key={i} className="mt-5 flex gap-3">
                <Skeleton className="h-4 w-4" rounded="rounded-full" />
                <div className="flex-1 space-y-2"><Skeleton className="h-3 w-24" /><Skeleton className="h-4 w-40" /><Skeleton className="h-5 w-20" /></div>
              </div>
            ))}
          </div>
          {[0, 1].map((i) => (
            <div key={i} className="space-y-3 rounded-xl border border-gray-200 bg-white p-5">
              <Skeleton className="h-4 w-24" /><Skeleton className="h-9 w-full" rounded="rounded-lg" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* Dashboard — heading, four total cards, two list panels */
export function DashboardSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true">
      <Sr>Loading dashboard…</Sr>
      <div className="space-y-2"><Skeleton className="h-7 w-48" /><Skeleton className="h-4 w-72" /></div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="space-y-3 rounded-xl border border-gray-200 bg-white p-5">
            <div className="flex items-center justify-between"><Skeleton className="h-3.5 w-28" /><Skeleton className="h-9 w-9" rounded="rounded-lg" /></div>
            <Skeleton className="h-8 w-24" />
            <Skeleton className="h-3 w-40" />
          </div>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <div className="rounded-xl border border-gray-200 bg-white p-5 xl:col-span-2">
          <Skeleton className="h-5 w-40" />
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="mt-4 flex items-center gap-4">
              <div className="flex-1 space-y-2"><Skeleton className={clsx('h-4', i % 2 ? 'w-2/3' : 'w-4/5')} /><Skeleton className="h-3 w-40" /></div>
              <Skeleton className="h-6 w-20" rounded="rounded-full" />
            </div>
          ))}
        </div>
        <div className="rounded-xl border border-gray-200 bg-white p-5">
          <Skeleton className="h-5 w-36" />
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="mt-4 flex items-center gap-3"><Skeleton className="h-10 w-10" rounded="rounded-lg" /><div className="flex-1 space-y-2"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-3 w-1/2" /></div></div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* Shortlisted — list rows */
export function ShortlistSkeleton({ rows = 6 }) {
  return (
    <ul className="divide-y divide-gray-100" aria-busy="true">
      <Sr>Loading shortlist…</Sr>
      {Array.from({ length: rows }).map((_, i) => (
        <li key={i} className="flex items-center gap-4 px-5 py-4">
          <div className="flex-1 space-y-2"><Skeleton className={clsx('h-4', i % 2 ? 'w-2/3' : 'w-5/6')} /><Skeleton className="h-3 w-48" /></div>
          <Skeleton className="h-4 w-20" />
          <Skeleton className="h-9 w-9" rounded="rounded-lg" />
        </li>
      ))}
    </ul>
  );
}
