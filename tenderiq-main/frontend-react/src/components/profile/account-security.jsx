import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { AlertTriangle, Download, KeyRound, Loader2, ShieldCheck, Trash2 } from 'lucide-react';
import api from '@/lib/api';
import useAuth from '@/hooks/useAuth';
import { PasswordStrength } from '@/pages/register';

/*
 * Profile → Security and your data (15 Dec 2026): change password, download my data, delete my account.
 * Server: POST /auth/change-password, GET /auth/my-data, POST /auth/delete-account (myAccount.service.js).
 * Demo accounts (*@tenderiq.com / *@tenderiq.local, local testing only) keep their password and cannot be
 * deleted — the same rule is enforced on the server.
 */
const isDemo = (email) => /@tenderiq\.(com|local)$/i.test(String(email || ''));
const field = 'block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200';

function Card({ icon: Icon, title, text, tone = 'default', children }) {
  return (
    <section className={`rounded-xl border bg-white p-5 shadow-sm ${tone === 'danger' ? 'border-red-200' : 'border-gray-200'}`}>
      <div className="flex items-start gap-3">
        <span className={`grid h-9 w-9 flex-shrink-0 place-items-center rounded-lg ring-1 ${tone === 'danger' ? 'bg-red-50 text-red-600 ring-red-100' : 'bg-gray-50 text-gray-500 ring-gray-200'}`}>
          <Icon className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className={`text-sm font-semibold ${tone === 'danger' ? 'text-red-700' : 'text-gray-900'}`}>{title}</h3>
          <p className="mt-0.5 text-xs text-gray-500">{text}</p>
          <div className="mt-4">{children}</div>
        </div>
      </div>
    </section>
  );
}

function ChangePassword({ demo }) {
  const [f, setF] = useState({ current: '', next: '', again: '' });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }));
  const submit = async (e) => {
    e.preventDefault();
    if (f.next !== f.again) { toast.error('The new passwords do not match'); return; }
    setBusy(true);
    try {
      await api.post('/auth/change-password', { current_password: f.current, new_password: f.next });
      setF({ current: '', next: '', again: '' });
      toast.success('Password changed. You were signed out on your other devices.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not change the password');
    } finally { setBusy(false); }
  };
  if (demo) return <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">This is a demo account for local testing — its password stays the same.</p>;
  return (
    <form onSubmit={submit} className="grid max-w-md gap-3">
      <input type="password" autoComplete="current-password" placeholder="Current password" value={f.current} onChange={set('current')} required className={field} />
      <div>
        <input type="password" autoComplete="new-password" placeholder="New password" value={f.next} onChange={set('next')} required className={field} />
        {f.next && <PasswordStrength value={f.next} />}
      </div>
      <input type="password" autoComplete="new-password" placeholder="New password again" value={f.again} onChange={set('again')} required className={field} />
      <div>
        <button type="submit" disabled={busy || !f.current || !f.next || !f.again}
          className="inline-flex items-center gap-2 rounded-lg bg-brand-500 bg-brand-gradient px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">
          {busy && <Loader2 className="h-4 w-4 animate-spin" />} Change password
        </button>
      </div>
    </form>
  );
}

function DownloadData() {
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    try {
      const res = await api.get('/auth/my-data', { responseType: 'blob' });
      const name = (res.headers['content-disposition'] || '').match(/filename="([^"]+)"/)?.[1] || 'TenderIQ_my_data.json';
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      toast.success('Your data is downloading');
    } catch {
      toast.error('Could not make the file');
    } finally { setBusy(false); }
  };
  return (
    <button type="button" onClick={download} disabled={busy}
      className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:border-brand-300 hover:text-brand-700 disabled:opacity-60">
      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4 text-brand-500" />} Download my data (.json)
    </button>
  );
}

function DeleteAccount({ demo }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post('/auth/delete-account', { password, confirm });
      toast.success('Your account was deleted');
      localStorage.removeItem('tenderiq_user');
      useAuth.setState({ user: null, isAuthenticated: false, isLoading: false });
      window.location.href = '/login';
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not delete the account');
      setBusy(false);
    }
  };
  if (demo) return <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">This is a demo account for local testing — it cannot be deleted.</p>;
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)}
        className="inline-flex items-center gap-2 rounded-lg border border-red-300 bg-white px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50">
        <Trash2 className="h-4 w-4" /> Delete my account…
      </button>
    );
  }
  return (
    <form onSubmit={submit} className="grid max-w-md gap-3 rounded-lg border border-red-200 bg-red-50/50 p-4">
      <p className="flex gap-2 text-xs text-red-800">
        <AlertTriangle className="h-4 w-4 flex-shrink-0" />
        This cannot be undone. Your name, email, password, sign-ins, alerts, settings and reminders are removed and you are signed out.
        Work you did on tenders (comments, assessment sheets) stays with your company, shown as “Deleted user”.
      </p>
      <input type="password" autoComplete="current-password" placeholder="Your password" value={password} onChange={(e) => setPassword(e.target.value)} required className={field} />
      <input placeholder="Type DELETE to confirm" value={confirm} onChange={(e) => setConfirm(e.target.value)} required className={field} />
      <div className="flex gap-2">
        <button type="submit" disabled={busy || !password || confirm.trim().toUpperCase() !== 'DELETE'}
          className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
          {busy && <Loader2 className="h-4 w-4 animate-spin" />} Delete my account
        </button>
        <button type="button" onClick={() => { setOpen(false); setPassword(''); setConfirm(''); }} className="rounded-lg px-3 py-2 text-sm text-gray-600 hover:bg-gray-100">Cancel</button>
      </div>
    </form>
  );
}

export default function AccountSecurity({ user }) {
  const demo = isDemo(user?.email);
  return (
    <div className="space-y-4">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-900"><ShieldCheck className="h-5 w-5 text-brand-500" /> Security and your data</h2>
        <p className="mt-0.5 text-sm text-gray-500">How we use your data: <Link to="/privacy" className="font-medium text-brand-600 hover:underline">Privacy Policy</Link></p>
      </div>
      <Card icon={KeyRound} title="Change password" text="At least 8 characters with a letter and a number. You stay signed in here; other devices are signed out.">
        <ChangePassword demo={demo} />
      </Card>
      <Card icon={Download} title="Download my data" text="Everything TenderIQ keeps about you — account, settings, sign-ins, alerts, reminders, comments, documents and activity — as one file.">
        <DownloadData />
      </Card>
      <Card icon={Trash2} tone="danger" title="Delete my account" text="Close your account for good and remove your personal data.">
        <DeleteAccount demo={demo} />
      </Card>
    </div>
  );
}
