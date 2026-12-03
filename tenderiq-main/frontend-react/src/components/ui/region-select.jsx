import React, { useEffect, useMemo, useRef, useState } from 'react';
import { clsx } from 'clsx';
import { Check, ChevronDown, Globe2, Landmark, Search, X } from 'lucide-react';

/*
 * Region dropdown (3 Dec 2026): a searchable list with real flags, grouped like the old <select>.
 * Flags are emoji drawn with the Noto Color Emoji font (index.html), so Windows shows real flags
 * instead of the two letters ("IN", "GB") it draws for flag emoji on its own.
 *
 * groups: [{ label, options: [{ value, label, flag?, icon?: 'globe' | 'bank', count?, note? }] }]
 *   count: a number (shown as 1,234) or text such as "loading…"; 0 shows dimmed.
 *   Icon: a lucide icon component, used instead of a flag (the Sector filter uses this).
 * Props: searchPlaceholder, countStyle ('badge' or 'paren'), solidSelected (chosen row filled blue).
 */

export function Flag({ flag, icon, Icon: OptIcon, className, onSolid }) {
  if (OptIcon) {
    return (
      <span aria-hidden className={clsx('grid h-5 w-6 shrink-0 place-items-center', onSolid ? 'text-white' : 'text-brand-500', className)}>
        <OptIcon className="h-[18px] w-[18px]" strokeWidth={1.75} />
      </span>
    );
  }
  if (flag) {
    return (
      <span aria-hidden className={clsx('inline-flex w-6 shrink-0 justify-center text-[18px] leading-none', className)} style={{ fontFamily: '"Noto Color Emoji", "Segoe UI Emoji", sans-serif' }}>
        {flag}
      </span>
    );
  }
  const Icon = icon === 'bank' ? Landmark : Globe2;
  return (
    <span aria-hidden className={clsx('grid h-5 w-6 shrink-0 place-items-center rounded bg-brand-50 text-brand-600', className)}>
      <Icon className="h-3.5 w-3.5" />
    </span>
  );
}

const fmt = (c) => (typeof c === 'number' ? c.toLocaleString() : c);

export default function RegionSelect({
  value,
  onChange,
  groups,
  allOption,
  placeholder = 'All Regions',
  searchPlaceholder = 'Search countries…',
  countStyle = 'badge',
  solidSelected = false,
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [hi, setHi] = useState(0);
  const rootRef = useRef(null);
  const inputRef = useRef(null);
  const listRef = useRef(null);

  const allOptions = useMemo(() => [allOption, ...groups.flatMap((g) => g.options)].filter(Boolean), [groups, allOption]);
  const selected = allOptions.find((o) => o.value === value) || allOption;

  // Filtered groups and a flat list for keyboard moves
  const q = query.trim().toLowerCase();
  const shown = useMemo(() => {
    const match = (o) => !q || o.label.toLowerCase().includes(q);
    const gs = groups.map((g) => ({ ...g, options: g.options.filter(match) })).filter((g) => g.options.length);
    return { groups: gs, flat: [...(allOption && match(allOption) ? [allOption] : []), ...gs.flatMap((g) => g.options)] };
  }, [groups, allOption, q]);

  useEffect(() => {
    if (!open) return undefined;
    setQuery('');
    setTimeout(() => inputRef.current?.focus(), 0);
    const onDown = (e) => { if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false); };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  useEffect(() => {
    // start on the selected option
    const i = shown.flat.findIndex((o) => o.value === value);
    setHi(i >= 0 ? i : 0);
  }, [q, open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    listRef.current?.querySelector(`[data-idx="${hi}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [hi]);

  const choose = (o) => { onChange(o.value); setOpen(false); };

  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(h + 1, shown.flat.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (shown.flat[hi]) choose(shown.flat[hi]); }
    else if (e.key === 'Escape') { setOpen(false); }
  };

  let idx = -1;
  const row = (o) => {
    idx += 1;
    const i = idx;
    const isSel = o.value === value;
    const zero = o.count === 0;
    const solid = solidSelected && isSel;
    return (
      <li key={`${o.value}-${i}`}>
        <button
          type="button"
          data-idx={i}
          onMouseEnter={() => setHi(i)}
          onClick={() => choose(o)}
          className={clsx(
            'region-opt flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm',
            solid ? 'bg-brand-500 bg-brand-gradient text-white shadow-sm shadow-brand-500/30' : i === hi ? 'bg-brand-50 text-brand-700' : 'text-gray-700',
            zero && i !== hi && !solid && 'text-gray-400',
          )}
        >
          <Flag flag={o.flag} icon={o.icon} Icon={o.Icon} onSolid={solid} />
          <span className={clsx('min-w-0 flex-1 truncate', isSel && 'font-semibold')}>{o.label}</span>
          {o.count != null && (countStyle === 'paren' ? (
            <span className={clsx('shrink-0 text-xs tabular-nums', solid ? 'text-white/85' : 'text-gray-500')}>({fmt(o.count)})</span>
          ) : (
            <span className={clsx('shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium tabular-nums', zero ? 'text-gray-400' : 'bg-gray-100 text-gray-600')}>
              {fmt(o.count)}
            </span>
          ))}
          {isSel && <Check className={clsx('h-4 w-4 shrink-0', solid ? 'text-white' : 'text-brand-600')} />}
        </button>
      </li>
    );
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={clsx(
          'region-trigger flex w-full items-center gap-2.5 rounded-lg border bg-white px-3 py-2.5 text-left text-sm text-gray-900 transition-shadow',
          open ? 'border-brand-400 ring-2 ring-brand-100' : 'border-gray-200',
        )}
      >
        <Flag flag={selected?.flag} icon={selected?.icon || 'globe'} Icon={selected?.Icon} />
        <span className="min-w-0 flex-1 truncate">{selected?.label || placeholder}</span>
        {selected?.count != null && <span className="shrink-0 text-xs text-gray-500 tabular-nums">{fmt(selected.count)}</span>}
        <ChevronDown className={clsx('h-4 w-4 shrink-0 text-gray-400 transition-transform', open && 'rotate-180')} />
      </button>

      {open && (
        <div className="absolute left-0 right-0 top-full z-40 mt-2 min-w-[18rem] overflow-hidden rounded-xl border border-gray-200 bg-white shadow-xl shadow-brand-900/10">
          <div className="border-b border-gray-100 p-2">
            <div className="flex items-center gap-2 rounded-lg bg-gray-50 px-2.5 ring-1 ring-gray-200 focus-within:ring-2 focus-within:ring-brand-300">
              <Search className="h-4 w-4 shrink-0 text-brand-500" />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onKey}
                placeholder={searchPlaceholder}
                className="w-full border-0 bg-transparent px-0 py-2 text-sm focus:outline-none focus:ring-0"
              />
              {query && (
                <button type="button" onClick={() => setQuery('')} aria-label="Clear search" className="region-opt rounded p-0.5 text-gray-400">
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
          <ul ref={listRef} role="listbox" className="max-h-80 overflow-y-auto p-1.5">
            {allOption && (!q || allOption.label.toLowerCase().includes(q)) && row(allOption)}
            {shown.groups.map((g) => (
              <li key={g.label}>
                <p className="sticky top-0 z-10 bg-white/95 px-2.5 pb-1 pt-2.5 text-[10.5px] font-semibold uppercase tracking-wider text-gray-400 backdrop-blur">
                  {g.label}
                </p>
                <ul>{g.options.map(row)}</ul>
              </li>
            ))}
            {shown.flat.length === 0 && <li className="px-3 py-6 text-center text-sm text-gray-400">Nothing matches “{query}”</li>}
          </ul>
        </div>
      )}
    </div>
  );
}
