import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, CheckCircle2, AlertTriangle } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import toast from 'react-hot-toast';
import api from '@/lib/api';
import useAuth, { canEditTenders } from '@/hooks/useAuth';

/*
 * "Fetch from source" for a stored tender (5 Dec 2026).
 * The button checks the tender on its own portal now (GeM: GeM's search + the bid document; other
 * portals: the tender's row in the portal's current list + its detail page). When the page opens and
 * the tender hasn't been checked for 6 hours, the same check runs by itself in the background.
 * Changes (deadline extended / brought forward, EMD, value, fee, new files) are saved, shown in a
 * message and recorded in History.
 */

const AUTO_AFTER_MS = 6 * 3600 * 1000;
const ago = (d) => { try { return formatDistanceToNow(new Date(d), { addSuffix: true }); } catch { return ''; } };
const shortName = (s) => String(s || 'the portal').replace(/\s*\((own website|CPPP|AP eProcurement|Kandla|KPPP)\)\s*$/i, '');

export function SourceCheckButton({ tender, onUpdated }) {
  const [checking, setChecking] = useState(null); // 'auto' | 'manual' | null
  const [checkedAt, setCheckedAt] = useState(tender?.source_checked_at || null);
  const [failed, setFailed] = useState(null);
  const autoDone = useRef(null);
  const portal = shortName(tender?.source_name);
  // The button is for analysts, managers and admins; viewers still get the automatic check (14 Dec 2026)
  const canCheck = canEditTenders(useAuth((s) => s.user));

  useEffect(() => { setCheckedAt(tender?.source_checked_at || null); }, [tender?.id, tender?.source_checked_at]);

  const run = useCallback(async (auto) => {
    if (!tender?.id) return;
    setChecking(auto ? 'auto' : 'manual');
    setFailed(null);
    try {
      const { data } = await api.post(`/tenders/${tender.id}/refresh`, { auto }, { timeout: 120000 });
      if (data.checked_at) setCheckedAt(data.checked_at);
      const summary = data.summary || [];
      const real = summary.filter((s) => s !== 'bid document re-read');
      if (data.updates > 0) {
        onUpdated?.(data);
        toast.success(`Updated from ${portal}: ${real.join(', ')}`, { duration: 7000, id: 'source-check' });
      } else if (!auto) {
        if (data.skipped === 'just_checked') toast(`Checked on ${portal} less than a minute ago — no changes`, { icon: '✓', id: 'source-check' });
        else if (data.found === false) toast(`Not in ${portal}'s current list — it may have closed or been withdrawn`, { icon: 'ℹ️', id: 'source-check', duration: 6000 });
        else toast.success(`Checked on ${portal}: no changes${summary.includes('bid document re-read') ? ' (bid document re-read)' : ''}`, { id: 'source-check' });
        onUpdated?.(data);
      }
    } catch (err) {
      const msg = err?.response?.data?.detail || err?.message || 'Could not reach the portal';
      setFailed(msg);
      if (!auto) toast.error(msg, { id: 'source-check', duration: 7000 });
    } finally {
      setChecking(null);
    }
  }, [tender?.id, portal, onUpdated]);

  // Auto-check when opened (once per tender per visit) if not checked for 6 hours
  useEffect(() => {
    if (!tender?.id || tender.is_live || autoDone.current === tender.id) return;
    autoDone.current = tender.id;
    const last = tender.source_checked_at ? new Date(tender.source_checked_at).getTime() : 0;
    if (Date.now() - last > AUTO_AFTER_MS) run(true);
  }, [tender?.id, tender?.is_live, tender?.source_checked_at, run]);

  if (!tender || tender.is_live || !tender.source_name) return null;
  if (!canCheck) return <SourceCheckBridge checking={checking} checkedAt={checkedAt} failed={failed} portal={portal} tenderId={tender.id} />;

  return (
    <button type="button" onClick={() => run(false)} disabled={!!checking}
      title={`Check this tender on ${portal} now: deadline, EMD, value and documents`}
      className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-70">
      <RefreshCw className={`h-4 w-4 ${checking ? 'animate-spin text-brand-500' : ''}`} />
      <span className="hidden sm:inline">{checking === 'manual' ? `Checking ${portal}…` : 'Fetch from source'}</span>
      {/* small status line under the title is rendered by SourceCheckStatus; this keeps state in sync */}
      <SourceCheckBridge checking={checking} checkedAt={checkedAt} failed={failed} portal={portal} tenderId={tender.id} />
    </button>
  );
}

/* The status line ("Checked on GeM 5 minutes ago") sits under the tender title; the button owns the
   state, so it is passed through a tiny event bus. */
const EVT = 'tenderiq:source-check';
function SourceCheckBridge({ checking, checkedAt, failed, portal, tenderId }) {
  useEffect(() => {
    window.dispatchEvent(new CustomEvent(EVT, { detail: { checking, checkedAt, failed, portal, tenderId } }));
  }, [checking, checkedAt, failed, portal, tenderId]);
  return null;
}

export function SourceCheckStatus({ tender }) {
  const [s, setS] = useState({ checkedAt: tender?.source_checked_at, portal: shortName(tender?.source_name) });
  const [, tick] = useState(0);
  useEffect(() => {
    const on = (e) => { if (e.detail.tenderId === tender?.id) setS(e.detail); };
    window.addEventListener(EVT, on);
    const t = setInterval(() => tick((n) => n + 1), 60000); // keep "x minutes ago" current
    return () => { window.removeEventListener(EVT, on); clearInterval(t); };
  }, [tender?.id]);
  if (!tender || tender.is_live || !tender.source_name) return null;
  if (!canCheck) return <SourceCheckBridge checking={checking} checkedAt={checkedAt} failed={failed} portal={portal} tenderId={tender.id} />;
  if (s.checking) {
    return (
      <p className="mt-1.5 inline-flex items-center gap-1.5 text-xs font-medium text-brand-600">
        <RefreshCw className="h-3.5 w-3.5 animate-spin" /> Checking {s.portal} for updates…
      </p>
    );
  }
  if (s.failed) {
    return (
      <p className="mt-1.5 inline-flex items-center gap-1.5 text-xs text-amber-700" title={s.failed}>
        <AlertTriangle className="h-3.5 w-3.5" /> Couldn't check {s.portal} just now{s.checkedAt ? ` · last checked ${ago(s.checkedAt)}` : ''}
      </p>
    );
  }
  return s.checkedAt ? (
    <p className="mt-1.5 inline-flex items-center gap-1.5 text-xs text-gray-500">
      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" /> Checked on {s.portal} {ago(s.checkedAt)}
    </p>
  ) : null;
}
