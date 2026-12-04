import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlarmClock, BellRing, BellOff, Check, ChevronDown, X, ArrowRight, CalendarClock, Loader2 } from 'lucide-react';
import { clsx } from 'clsx';
import toast from 'react-hot-toast';
import { Modal } from '@/components/ui/modal';
import api from '@/lib/api';
import { notifyAlertsChanged } from '@/hooks/useAlertNotifications';

/*
 * Personal deadline alerts.
 *  - DeadlineAlertButton: on a tender page, "Deadline alert" → 7 / 3 / 1 days before, or turn off.
 *  - DeadlineAlertPopup:  in the app frame; from that many days before the bid deadline it pops up
 *    on screen every day until the deadline ("Remind me tomorrow" hides it for the day).
 *  - MyDeadlineAlerts:    the user's list, on the Alerts page.
 */

export const REMINDERS_CHANGED = 'tenderiq:reminders-changed';
const changed = () => window.dispatchEvent(new Event(REMINDERS_CHANGED));
const CHOICES = [
  { days: 7, label: '1 week before', hint: 'Recommended' },
  { days: 3, label: '3 days before' },
  { days: 1, label: '1 day before' },
];
const whenLabel = (d) => (d === 7 ? '1 week' : `${d} day${d === 1 ? '' : 's'}`);

const fmt = (d, time = true) => (d ? new Date(d).toLocaleString('en-IN', time
  ? { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }
  : { day: '2-digit', month: 'short', year: 'numeric' }) : '');

function leftText(r) {
  if (r.closed) return 'Closed';
  const h = r.hours_left ?? 0;
  if (h < 1) return 'Less than an hour left';
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} left`;
  const d = Math.floor(h / 24), rh = h % 24;
  return `${d} day${d === 1 ? '' : 's'}${rh ? ` ${rh} h` : ''} left`;
}
const urgency = (r) => (r.hours_left < 24 ? 'red' : r.hours_left < 72 ? 'orange' : 'amber');
const TONE = {
  red: { chip: 'bg-red-600 text-white', bar: 'bg-red-500', ring: 'border-red-200 bg-red-50/60' },
  orange: { chip: 'bg-orange-500 text-white', bar: 'bg-orange-500', ring: 'border-orange-200 bg-orange-50/50' },
  amber: { chip: 'bg-amber-500 text-white', bar: 'bg-amber-500', ring: 'border-amber-200 bg-amber-50/40' },
};

/* ------------------------------------------------------------------ */
/*  Button on the tender page                                          */
/* ------------------------------------------------------------------ */

export function DeadlineAlertButton({ tenderId, deadline }) {
  const [reminder, setReminder] = useState(undefined);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef(null);
  const closed = deadline && new Date(deadline).getTime() <= Date.now();

  useEffect(() => {
    let alive = true;
    api.get(`/tenders/${tenderId}/reminder`).then((r) => alive && setReminder(r.data.reminder)).catch(() => alive && setReminder(null));
    return () => { alive = false; };
  }, [tenderId]);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const set = async (days) => {
    setBusy(true);
    try {
      const { data } = await api.put(`/tenders/${tenderId}/reminder`, { days_before: days });
      setReminder(data.reminder);
      toast.success(data.reminder?.active
        ? `Deadline alert on — it starts now (${leftText(data.reminder).toLowerCase()})`
        : `Deadline alert on — from ${fmt(data.reminder?.starts_at, false)} you'll see it on screen every day`, { id: 'reminder' });
      changed(); notifyAlertsChanged();
    } catch { /* interceptor */ } finally { setBusy(false); setOpen(false); }
  };
  const off = async () => {
    setBusy(true);
    try {
      await api.delete(`/tenders/${tenderId}/reminder`);
      setReminder(null);
      toast('Deadline alert turned off', { icon: '🔕', id: 'reminder' });
      changed();
    } catch { /* interceptor */ } finally { setBusy(false); setOpen(false); }
  };

  if (reminder === undefined || (closed && !reminder)) return null;
  const on = !!reminder;

  return (
    <div className="relative" ref={box}>
      <button type="button" onClick={() => setOpen((v) => !v)} disabled={busy}
        title={on ? `Alert ${whenLabel(reminder.days_before)} before the deadline` : 'Get an on-screen alert before the bid deadline'}
        className={clsx('inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors',
          on ? 'border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100' : 'border border-gray-300 bg-white text-gray-700 hover:bg-gray-50')}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : on ? <BellRing className="h-4 w-4 text-amber-600" /> : <AlarmClock className="h-4 w-4" />}
        <span className="hidden sm:inline">{on ? `Alert · ${whenLabel(reminder.days_before)} before` : 'Deadline alert'}</span>
        <ChevronDown className="h-3.5 w-3.5 opacity-60" />
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-2 w-72 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-xl">
          <div className="border-b border-gray-100 bg-gray-50 px-4 py-3">
            <p className="text-sm font-semibold text-gray-900">Alert me before the deadline</p>
            <p className="mt-0.5 text-xs text-gray-500">A pop-up on screen every day from then until the bid closes{deadline ? ` (${fmt(deadline)})` : ''}.</p>
          </div>
          <ul className="py-1">
            {CHOICES.map((c) => (
              <li key={c.days}>
                <button type="button" onClick={() => set(c.days)}
                  className="flex w-full items-center justify-between px-4 py-2 text-left text-sm hover:bg-brand-50">
                  <span className="text-gray-800">{c.label}{c.hint && <span className="ml-2 rounded bg-brand-50 px-1.5 py-0.5 text-[10px] font-semibold text-brand-700">{c.hint}</span>}</span>
                  {reminder?.days_before === c.days && <Check className="h-4 w-4 text-brand-600" />}
                </button>
              </li>
            ))}
          </ul>
          {on && (
            <button type="button" onClick={off} className="flex w-full items-center gap-2 border-t border-gray-100 px-4 py-2.5 text-left text-sm text-red-600 hover:bg-red-50">
              <BellOff className="h-4 w-4" /> Turn off this alert
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  On-screen pop-up (app frame)                                       */
/* ------------------------------------------------------------------ */

const POLL_MS = 5 * 60 * 1000;

export function DeadlineAlertPopup() {
  const navigate = useNavigate();
  const [items, setItems] = useState([]);

  const refresh = useCallback(async () => {
    if (!localStorage.getItem('tenderiq_user')) return;
    try {
      const { data } = await api.get('/alerts/reminders/due');
      setItems(data.items || []);
    } catch { /* best-effort */ }
  }, []);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, POLL_MS);
    window.addEventListener(REMINDERS_CHANGED, refresh);
    return () => { clearInterval(t); window.removeEventListener(REMINDERS_CHANGED, refresh); };
  }, [refresh]);

  const hide = async (tenderId) => {
    setItems((list) => (tenderId ? list.filter((r) => r.tender_id !== tenderId) : []));
    await api.post('/alerts/reminders/hide', tenderId ? { tender_id: tenderId } : {}).catch(() => {});
  };
  const open = (r) => { hide(r.tender_id); navigate(`/tenders/${r.tender_id}`); };

  if (!items.length) return null;
  const soonest = items[0];

  return (
    <Modal isOpen onClose={() => hide()} size="lg">
      <div className="-mt-1 flex items-start gap-3">
        <span className={clsx('grid h-11 w-11 shrink-0 place-items-center rounded-full ring-4',
          urgency(soonest) === 'red' ? 'bg-red-100 text-red-600 ring-red-50' : 'bg-amber-100 text-amber-600 ring-amber-50')}>
          <AlarmClock className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold text-gray-900">
            {items.length === 1 ? 'A bid deadline is coming up' : `${items.length} bid deadlines are coming up`}
          </h2>
          <p className="mt-0.5 text-sm text-gray-500">From your deadline alerts. You'll see this every day until the bid closes.</p>
        </div>
        <button type="button" onClick={() => hide()} aria-label="Close" className="rounded-lg p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600">
          <X className="h-5 w-5" />
        </button>
      </div>

      <ul className="mt-5 max-h-[55vh] space-y-3 overflow-y-auto pr-1">
        {items.map((r) => {
          const tone = TONE[urgency(r)];
          const windowH = r.days_before * 24;
          const pct = Math.max(4, Math.min(100, 100 - (r.hours_left / windowH) * 100));
          return (
            <li key={r.id} className={clsx('rounded-xl border p-3.5', tone.ring)}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className={clsx('rounded-full px-2.5 py-0.5 text-xs font-bold', tone.chip)}>{leftText(r)}</span>
                <span className="text-xs text-gray-500">Closes <b className="text-gray-800">{fmt(r.deadline)}</b></span>
              </div>
              <button type="button" onClick={() => open(r)} className="mt-2 block text-left text-sm font-semibold leading-snug text-gray-900 hover:text-brand-700">
                {r.title}
              </button>
              <p className="mt-0.5 text-xs text-gray-500">{[r.reference_no, r.organization].filter(Boolean).join(' · ')}</p>
              {r.deadline_extended_from && (
                <p className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-violet-700"><CalendarClock className="h-3.5 w-3.5" />Deadline was extended from {fmt(r.deadline_extended_from, false)}</p>
              )}
              <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-white/80 ring-1 ring-black/5">
                <div className={clsx('h-full rounded-full', tone.bar)} style={{ width: `${pct}%` }} />
              </div>
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => open(r)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-brand-500 bg-brand-gradient px-3 py-1.5 text-xs font-semibold text-white">
                  Open tender <ArrowRight className="h-3.5 w-3.5" />
                </button>
                <button type="button" onClick={() => hide(r.tender_id)} className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50">
                  Remind me tomorrow
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-4">
        <button type="button" onClick={() => { hide(); navigate('/alerts'); }} className="text-sm font-medium text-brand-600 hover:text-brand-700">
          Manage my deadline alerts
        </button>
        <button type="button" onClick={() => hide()} className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800">
          Remind me tomorrow
        </button>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/*  The user's list (Alerts page)                                      */
/* ------------------------------------------------------------------ */

export function MyDeadlineAlerts() {
  const navigate = useNavigate();
  const [items, setItems] = useState(null);

  const load = useCallback(() => {
    api.get('/alerts/reminders').then((r) => setItems(r.data.items || [])).catch(() => setItems([]));
  }, []);
  useEffect(() => {
    load();
    window.addEventListener(REMINDERS_CHANGED, load);
    return () => window.removeEventListener(REMINDERS_CHANGED, load);
  }, [load]);

  const remove = async (r) => {
    setItems((l) => l.filter((x) => x.id !== r.id));
    await api.delete(`/tenders/${r.tender_id}/reminder`).catch(() => {});
    changed();
  };

  return (
    <section className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
      <header className="flex items-center justify-between gap-3 border-b border-gray-100 px-5 py-4">
        <div className="flex items-center gap-2.5">
          <span className="grid h-9 w-9 place-items-center rounded-xl bg-amber-100 text-amber-600"><AlarmClock className="h-5 w-5" /></span>
          <div>
            <h2 className="text-base font-semibold text-gray-900">My deadline alerts</h2>
            <p className="text-xs text-gray-500">Set on a tender page with <b>Deadline alert</b>. They pop up on screen every day once the deadline is near.</p>
          </div>
        </div>
        {items?.length > 0 && <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-semibold text-gray-600">{items.length}</span>}
      </header>
      {items === null ? (
        <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-brand-500" /></div>
      ) : items.length === 0 ? (
        <p className="px-5 py-6 text-center text-sm text-gray-500">No deadline alerts yet. Open a tender and click <b className="text-gray-700">Deadline alert</b>.</p>
      ) : (
        <ul className="divide-y divide-gray-100">
          {items.map((r) => {
            const tone = r.active ? TONE[urgency(r)] : null;
            return (
              <li key={r.id} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center">
                <button type="button" onClick={() => navigate(`/tenders/${r.tender_id}`)} className="min-w-0 flex-1 text-left">
                  <p className="truncate text-sm font-semibold text-gray-900 hover:text-brand-700">{r.title}</p>
                  <p className="mt-0.5 truncate text-xs text-gray-500">
                    {r.reference_no} · Closes {fmt(r.deadline)} · alert {whenLabel(r.days_before)} before
                  </p>
                </button>
                <div className="flex shrink-0 items-center gap-2">
                  {r.closed ? (
                    <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-semibold text-gray-500">Closed</span>
                  ) : r.active ? (
                    <span className={clsx('rounded-full px-2.5 py-0.5 text-xs font-bold', tone.chip)}>{leftText(r)}</span>
                  ) : (
                    <span className="rounded-full bg-brand-50 px-2.5 py-0.5 text-xs font-semibold text-brand-700">Starts {fmt(r.starts_at, false)}</span>
                  )}
                  <button type="button" onClick={() => remove(r)} title="Turn off this alert" className="rounded-lg p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-600">
                    <BellOff className="h-4 w-4" />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
