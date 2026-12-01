import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { clsx } from 'clsx';

/*
 * "Rows per page" for list footers: a button with the current number that opens a small menu
 * ABOVE it (it sits at the bottom of the page). Each choice has a short hint; the current one is
 * ticked. Keyboard: Enter / Space / ↑ / ↓ open it, ↑ ↓ move, Enter picks, Escape or a click
 * outside closes it. Replaces the browser <select>, whose arrow overlapped the number. On phones the
 * button and the menu rows are taller, for fingers.
 */

const DEFAULT_OPTIONS = [
  { value: 20, hint: 'default' },
  { value: 50, hint: 'more at once' },
  { value: 100, hint: 'long lists' },
];

export function RowsPerPage({ value, onChange, options = DEFAULT_OPTIONS }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(() => Math.max(0, options.findIndex((o) => o.value === value)));
  const root = useRef(null);
  const button = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (!root.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const openMenu = () => {
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };

  const pick = (v) => {
    setOpen(false);
    button.current?.focus();
    if (v !== value) onChange(v);
  };

  const onKeyDown = (e) => {
    if (!open) {
      if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(e.key)) { e.preventDefault(); openMenu(); }
      return;
    }
    if (e.key === 'Escape') { e.preventDefault(); setOpen(false); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => (i + 1) % options.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => (i - 1 + options.length) % options.length); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(options[active].value); }
    else if (e.key === 'Tab') setOpen(false);
  };

  return (
    <div ref={root} className="relative" onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Rows per page: ${value}`}
        onClick={() => (open ? setOpen(false) : openMenu())}
        className={clsx(
          'inline-flex h-9 items-center gap-1.5 rounded-lg border bg-white pl-3 pr-2 text-sm font-semibold text-gray-900 transition-colors sm:h-8',
          open ? 'border-blue-400 ring-4 ring-blue-50' : 'border-gray-200 hover:border-gray-300',
        )}
      >
        {value}
        <ChevronDown className={clsx('h-4 w-4 text-gray-400 transition-transform', open && 'rotate-180')} />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label="Rows per page"
          className="absolute bottom-full left-0 z-30 mb-1.5 w-52 rounded-xl border border-gray-200 bg-white p-1.5 shadow-lg"
        >
          <p className="px-2 pb-1 pt-0.5 text-[11px] font-medium text-gray-400">Show per page</p>
          {options.map((o, i) => {
            const selected = o.value === value;
            return (
              <button
                key={o.value}
                type="button"
                role="option"
                aria-selected={selected}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(o.value)}
                className={clsx(
                  'flex w-full items-center justify-between rounded-md px-2 py-2.5 text-left text-sm sm:py-1.5',
                  selected ? 'bg-blue-50 font-semibold text-blue-700' : 'text-gray-800',
                  !selected && i === active && 'bg-gray-50',
                )}
              >
                <span>
                  {o.value}
                  {o.hint && <span className={clsx('ml-1.5 text-[11px] font-normal', selected ? 'text-blue-500' : 'text-gray-400')}>{o.hint}</span>}
                </span>
                {selected && <Check className="h-4 w-4" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
