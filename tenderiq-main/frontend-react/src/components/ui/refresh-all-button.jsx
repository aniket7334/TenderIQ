import React from 'react';
import { Loader2, Rocket } from 'lucide-react';
import { Button } from '@/components/ui/button';
import useAuth, { canEditTenders } from '@/hooks/useAuth';

/**
 * "Scrape Now" — the one button for new tenders (it replaced the separate Refresh and Scrape Now
 * buttons, 2 Dec 2026). Fetches the newest tenders from every source (GeM, CPPP, eTenders, ports,
 * state portals and the live regions), reloads the page as they come in, and shows the progress
 * under it ("7/32 · Mumbai Port Authority · 12 new"). Analysts, managers and admins (14 Dec 2026: the server
 * refuses viewers and a second run within 5 minutes — each run reads every source).
 * Pair it with useRefreshAll(): <RefreshAllButton {...useRefreshAll(reload)} />
 */
export function RefreshAllButton({ refresh, run, className = '' }) {
  const canScrape = canEditTenders(useAuth((s) => s.user));
  const running = !!run?.running;
  if (!canScrape) return null;
  return (
    <div className={`flex shrink-0 flex-col items-end gap-1 ${className}`}>
      <Button
        variant="primary"
        size="md"
        onClick={refresh}
        disabled={running}
        title="Fetch new tenders from all sources (GeM, CPPP, eTenders, ports, state portals and the live regions) and reload"
      >
        {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Rocket className="h-4 w-4" />}
        {running ? 'Scraping…' : 'Scrape Now'}
      </Button>
      {running && (
        <p className="max-w-[16rem] truncate text-right text-[11px] text-gray-500" aria-live="polite">
          {run.total ? `${Math.min(run.done + 1, run.total)}/${run.total}` : 'Starting'}
          {run.current ? ` · ${run.current}` : ''}
          {run.newTenders ? ` · ${run.newTenders.toLocaleString()} new` : ''}
        </p>
      )}
    </div>
  );
}
