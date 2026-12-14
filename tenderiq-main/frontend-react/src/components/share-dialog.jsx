import React, { useState } from 'react';
import toast from 'react-hot-toast';
import { Copy, Loader2, Mail, Send } from 'lucide-react';
import { Modal } from '@/components/ui/modal';
import api from '@/lib/api';
import useAuth, { canEditTenders } from '@/hooks/useAuth';

/*
 * Share a Tender Assessment Sheet (14 Dec 2026) — from the Documents tab and the Assessment page:
 *  - Email: the sheet's Word file, made fresh, sent as an attachment to 1–5 people (POST …/assessment/share-email)
 *    (analysts, managers and admins; at most 20 people a day)
 *  - Copy link: the sheet's page in TenderIQ (opening it needs a TenderIQ account) — everyone
 * WhatsApp and the device's share menu were removed on the user's request (14 Dec 2026).
 */
export default function ShareDialog({ open, onClose, tenderId, title, sheetNo }) {
  const [to, setTo] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(null);
  const link = `${window.location.origin}/tenders/${tenderId}/assessment`;
  const name = title || 'Tender Assessment Sheet';
  // Emailing the file: analysts, managers and admins, at most 20 people a day (server limit, 14 Dec 2026)
  const canEmail = canEditTenders(useAuth((s) => s.user));

  const sendEmail = async (e) => {
    e.preventDefault();
    setBusy('email');
    try {
      const { data } = await api.post(`/tenders/${tenderId}/assessment/share-email`, { to, message });
      toast.success(`Sent to ${data.to.join(', ')}${data.failed ? ` (${data.failed} failed)` : ''}`);
      setTo(''); setMessage('');
      onClose?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not send');
    } finally { setBusy(null); }
  };

  const copyLink = async () => {
    try { await navigator.clipboard.writeText(link); toast.success('Link copied'); } catch { toast.error('Could not copy — the link is ' + link); }
  };

  const option = 'flex w-full items-center gap-3 rounded-xl border border-gray-200 bg-white px-4 py-3 text-left text-sm transition-colors hover:border-brand-300 hover:bg-brand-50/40 disabled:opacity-60';

  return (
    <Modal isOpen={!!open} onClose={onClose} title="Share assessment sheet" size="lg">
      <div className="space-y-5">
        <div className="rounded-xl bg-gray-50 px-4 py-3">
          <p className="text-sm font-semibold text-gray-900">{name}</p>
          {sheetNo && <p className="mt-0.5 font-mono text-xs text-gray-500">{sheetNo}</p>}
        </div>

        {/* Email with the Word file attached */}
        {canEmail ? (
        <form onSubmit={sendEmail} className="space-y-3 rounded-xl border border-gray-200 p-4">
          <p className="flex items-center gap-2 text-sm font-semibold text-gray-900"><Mail className="h-4 w-4 text-brand-500" /> Email the Word file</p>
          <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="name@company.com, another@company.com" required
            className="block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200" />
          <textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={3} placeholder="Message (optional)"
            className="block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200" />
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs text-gray-500">Up to 5 people at a time, 20 a day. They get the Word file and a link.</p>
            <button type="submit" disabled={!!busy || !to.trim()}
              className="inline-flex items-center gap-2 rounded-lg bg-brand-500 bg-brand-gradient px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">
              {busy === 'email' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Send
            </button>
          </div>
        </form>
        ) : (
          <p className="rounded-xl border border-gray-200 px-4 py-3 text-sm text-gray-500"><Mail className="mr-1.5 inline h-4 w-4 text-gray-400" />Emailing the Word file is for analysts, managers and admins. You can share the link below.</p>
        )}

        <button type="button" className={option} onClick={copyLink}>
          <Copy className="h-5 w-5 text-brand-500" />
          <span><span className="block font-semibold text-gray-900">Copy link</span><span className="text-xs text-gray-500">Opens in TenderIQ (sign-in needed)</span></span>
        </button>
      </div>
    </Modal>
  );
}
