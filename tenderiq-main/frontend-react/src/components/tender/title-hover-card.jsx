import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Building2, CalendarClock, MapPin, Tag } from 'lucide-react';
import { formatDate } from '@/lib/utils';

/*
 * Tenders list: hover a (cut-off) tender title → a small card with the full title, buyer, place,
 * closing date and sector, on the same page. Opens after a short pause so moving the mouse across
 * the list doesn't flash cards. The card is drawn above the page (portal, fixed position) because
 * the table scrolls sideways and would cut off a card under its last rows; it opens below the
 * title, or above it near the bottom of the window. Mouse only — touch screens open the tender.
 */

const OPEN_DELAY = 250;
const CARD_WIDTH = 380;

export default function TitleHoverCard({ tender, children }) {
  const anchor = useRef(null);
  const timer = useRef(null);
  const [pos, setPos] = useState(null);

  const close = useCallback(() => {
    clearTimeout(timer.current);
    setPos(null);
  }, []);

  const open = () => {
    // Phones and tablets without a mouse: a tap would flash the card just before the tender opens
    if (!window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const r = anchor.current?.getBoundingClientRect();
      if (!r) return;
      const width = Math.min(CARD_WIDTH, window.innerWidth - 16); // never wider than the screen
      const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
      // room for the card (about 170–230 px with a long title) below the title, else above it
      const below = window.innerHeight - r.bottom > 240;
      setPos(below ? { left, width, top: r.bottom + 6 } : { left, width, bottom: window.innerHeight - r.top + 6 });
    }, OPEN_DELAY);
  };

  // A scroll moves the title away from the card: close it
  useEffect(() => {
    if (!pos) return undefined;
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [pos, close]);

  useEffect(() => () => clearTimeout(timer.current), []);

  const place = [tender.city, tender.country].filter(Boolean).join(', ') || tender.location;
  const sector = (tender.categories || [tender.category]).filter(Boolean)[0];
  const deadline = tender.submission_deadline;
  const closed = deadline && new Date(deadline).getTime() < Date.now();

  return (
    <div ref={anchor} onMouseEnter={open} onMouseLeave={close} className="min-w-0">
      {children}
      {pos && createPortal(
        <div
          role="tooltip"
          className="pointer-events-none fixed z-50 rounded-lg border border-gray-200 bg-white p-3 shadow-lg"
          style={pos}
        >
          <p className="text-sm font-semibold leading-snug text-gray-900">{tender.title}</p>
          {tender.original_title && tender.original_title !== tender.title && (
            <p className="mt-1 text-xs italic leading-snug text-gray-500">{tender.original_title}</p>
          )}
          <div className="mt-2 space-y-1 text-xs text-gray-600">
            {tender.organization && (
              <p className="flex items-start gap-1.5"><Building2 className="mt-px h-3.5 w-3.5 flex-shrink-0 text-gray-400" />{tender.organization}</p>
            )}
            {place && (
              <p className="flex items-start gap-1.5"><MapPin className="mt-px h-3.5 w-3.5 flex-shrink-0 text-gray-400" />{place}</p>
            )}
            {deadline && (
              <p className="flex items-start gap-1.5">
                <CalendarClock className="mt-px h-3.5 w-3.5 flex-shrink-0 text-gray-400" />
                <span className={closed ? 'text-gray-500' : 'text-gray-700'}>{closed ? 'Closed' : 'Closes'} {formatDate(deadline)}</span>
              </p>
            )}
            {sector && (
              <p className="flex items-start gap-1.5"><Tag className="mt-px h-3.5 w-3.5 flex-shrink-0 text-gray-400" />{sector}</p>
            )}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
