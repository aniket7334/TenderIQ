import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, MemoryStick, RotateCcw, ServerCrash, X } from 'lucide-react';
import { clsx } from 'clsx';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import api from '@/lib/api';
import { ALERTS_CHANGED_EVENT, notifyAlertsChanged } from '@/hooks/useAlertNotifications';

/*
 * Admin pop-up for system problems: a tender source stopped working (or works again), the
 * server's memory is close to its limit, or the server restarted after a crash. Checks every
 * minute; each problem pops up once. "Remind me later" hides it for this browser session,
 * "Mark as read" clears it (it stays on the Alerts page).
 */

const POLL_MS = 60 * 1000;
const SNOOZE_KEY = 'tenderiq_system_alerts_snoozed';

export const SYSTEM_ALERT_STYLES = {
  source_failed: { icon: ServerCrash, tone: 'red', label: 'Source not working' },
  source_recovered: { icon: CheckCircle2, tone: 'green', label: 'Source working again' },
  memory_high: { icon: MemoryStick, tone: 'amber', label: 'Server memory high' },
  server_restarted: { icon: RotateCcw, tone: 'red', label: 'Server restarted' },
};

const TONES = {
  red: 'bg-red-50 text-red-700 ring-red-100',
  amber: 'bg-amber-50 text-amber-700 ring-amber-100',
  green: 'bg-emerald-50 text-emerald-700 ring-emerald-100',
};

const snoozed = () => {
  try { return new Set(JSON.parse(sessionStorage.getItem(SNOOZE_KEY) || '[]')); } catch { return new Set(); }
};

const ago = (d) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};

/** Split "Source not working: GeM is … Technical detail: …" into headline, text and detail. */
function parts(message) {
  const m = String(message || '');
  const [main, detail] = m.split(/\s*Technical detail:\s*/);
  const idx = main.indexOf(': ');
  return {
    text: idx > 0 && idx < 40 ? main.charAt(idx + 2).toUpperCase() + main.slice(idx + 3) : main,
    detail: detail ? detail.replace(/\.\s*TenderIQ keeps trying.*$/, '') : null,
  };
}

export default function SystemAlertPopup({ isAdmin, canOpenSources = true }) {
  const navigate = useNavigate();
  const [items, setItems] = useState([]);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const { data } = await api.get('/alerts/system');
      const hidden = snoozed();
      setItems((data?.items || []).filter((a) => !hidden.has(a.id)));
    } catch {
      // best-effort, like the bell
    }
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin) return undefined;
    refresh();
    const timer = setInterval(refresh, POLL_MS);
    window.addEventListener(ALERTS_CHANGED_EVENT, refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener(ALERTS_CHANGED_EVENT, refresh);
    };
  }, [isAdmin, refresh]);

  const later = () => {
    const hidden = snoozed();
    items.forEach((a) => hidden.add(a.id));
    sessionStorage.setItem(SNOOZE_KEY, JSON.stringify([...hidden]));
    setItems([]);
  };

  const markRead = async (then) => {
    setBusy(true);
    try {
      await Promise.all(items.map((a) => api.post(`/alerts/${a.id}/read`).catch(() => {})));
      setItems([]);
      notifyAlertsChanged();
      then?.();
    } finally {
      setBusy(false);
    }
  };

  if (!isAdmin || !items.length) return null;

  const problems = items.filter((a) => a.alert_type !== 'source_recovered');
  const onlyGood = problems.length === 0;
  // Admin → Sources is admin-only: analysts and managers open the Alerts page
  const hasSource = canOpenSources && items.some((a) => /^source_/.test(a.alert_type));
  const HeadIcon = onlyGood ? CheckCircle2 : AlertTriangle;

  return (
    <Modal isOpen onClose={later} size="lg">
      <div className="-mt-1 flex items-start gap-3">
        <span className={clsx('grid h-10 w-10 shrink-0 place-items-center rounded-full ring-4',
          onlyGood ? 'bg-emerald-100 text-emerald-700 ring-emerald-50' : 'bg-red-100 text-red-700 ring-red-50')}>
          <HeadIcon className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold text-gray-900">
            {onlyGood
              ? 'Back to normal'
              : problems.length === 1 ? 'TenderIQ needs your attention' : `${problems.length} problems need your attention`}
          </h2>
          <p className="mt-0.5 text-sm text-gray-500">
            {onlyGood ? 'A problem reported earlier is fixed.' : 'Only analysts, managers and admins see this. It is also saved on the Alerts page.'}
          </p>
        </div>
        <button type="button" onClick={later} aria-label="Close"
          className="rounded-lg p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600">
          <X className="h-5 w-5" />
        </button>
      </div>

      <ul className="mt-5 max-h-[55vh] space-y-3 overflow-y-auto pr-1">
        {items.map((a) => {
          const st = SYSTEM_ALERT_STYLES[a.alert_type] || SYSTEM_ALERT_STYLES.source_failed;
          const Icon = st.icon;
          const { text, detail } = parts(a.message);
          return (
            <li key={a.id} className="rounded-lg border border-gray-200 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className={clsx('inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ring-1', TONES[st.tone])}>
                  <Icon className="h-3.5 w-3.5" /> {st.label}
                </span>
                <span className="text-xs text-gray-400">{ago(a.created_at)}</span>
              </div>
              <p className="mt-2 text-sm leading-relaxed text-gray-800">{text}</p>
              {detail && (
                <p className="mt-1.5 break-words rounded bg-gray-50 px-2 py-1 font-mono text-xs text-gray-500">{detail}</p>
              )}
            </li>
          );
        })}
      </ul>

      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="ghost" onClick={later} disabled={busy}>Remind me later</Button>
        <Button variant="outline" onClick={() => markRead()} disabled={busy}>Mark as read</Button>
        <Button onClick={() => markRead(() => navigate(hasSource ? '/admin/sources' : '/alerts'))} disabled={busy}>
          {hasSource ? 'Open Sources' : 'Open Alerts'}
        </Button>
      </div>
    </Modal>
  );
}
