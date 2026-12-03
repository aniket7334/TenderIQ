import React, { useCallback, useEffect, useRef, useState } from 'react';
import { clsx } from 'clsx';

/*
 * Sidebar menu scrolling without a visible scrollbar (premium look on the navy sidebar):
 * the bar is hidden (`.no-scrollbar` in globals.css) but the menu still scrolls with the mouse
 * wheel, touchpad, touch and keyboard. A soft navy fade at the top / bottom edge shows when there
 * is more menu in that direction, and disappears at the ends.
 */
export default function SidebarScroll({ children, className = '' }) {
  const ref = useRef(null);
  const [edges, setEdges] = useState({ top: false, bottom: false });

  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const top = el.scrollTop > 4;
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 4;
    setEdges((e) => (e.top === top && e.bottom === bottom ? e : { top, bottom }));
  }, []);

  useEffect(() => {
    update();
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    // window resized, admin section shown / hidden, sidebar collapsed … → recheck the fades
    const ro = new ResizeObserver(update);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [update]);

  return (
    <div className={clsx('relative min-h-0 flex-1', className)}>
      <div ref={ref} onScroll={update} className="no-scrollbar h-full overflow-y-auto">
        {children}
      </div>
      <div
        aria-hidden
        className={clsx(
          'pointer-events-none absolute inset-x-0 top-0 h-8 bg-gradient-to-b from-brand-500 to-transparent transition-opacity duration-200',
          edges.top ? 'opacity-100' : 'opacity-0',
        )}
      />
      <div
        aria-hidden
        className={clsx(
          'pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-brand-800 to-transparent transition-opacity duration-200',
          edges.bottom ? 'opacity-100' : 'opacity-0',
        )}
      />
    </div>
  );
}
