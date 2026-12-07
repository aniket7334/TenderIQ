import React, { useEffect, useRef, useState } from 'react';
import { ImagePlus, Loader2, Save, Trash2, Building2 } from 'lucide-react';
import { clsx } from 'clsx';
import toast from 'react-hot-toast';
import api from '@/lib/api';

/*
 * Company letterhead for the Tender Assessment Word / PDF (7 Dec 2026) — one for the whole company.
 * Upload a LOGO (shown left of the company name) or a full-width LETTERHEAD image (a wide banner,
 * used as it is), plus company name, address and contact lines. Analysts, managers and admins can
 * change it; everyone sees it on the downloads.
 */

export function useLetterhead() {
  const [lh, setLh] = useState(null);
  useEffect(() => {
    let alive = true;
    api.get('/letterhead').then((r) => alive && setLh(r.data)).catch(() => alive && setLh({}));
    return () => { alive = false; };
  }, []);
  return [lh, setLh];
}

/** The letterhead as it will look at the top of the Word / PDF. */
export function LetterheadPreview({ lh, compact }) {
  if (!lh) return null;
  if (lh.image && lh.mode === 'banner') {
    // full width at most, never larger than the image itself, in proportion (same rule as the Word file)
    return <img src={lh.image} alt="Company letterhead" className="mx-auto block h-auto max-h-40 max-w-full" />;
  }
  if (!lh.image && !lh.company) return null;
  return (
    <div className={clsx('flex items-center gap-4 border-b-[3px] border-[#1F3864]', compact ? 'pb-2' : 'pb-3')}>
      {lh.image && <img src={lh.image} alt="Company logo" className={clsx('w-auto max-w-[230px] shrink-0 object-contain', compact ? 'h-11' : 'h-[50px]')} />}
      <div className="min-w-0">
        {lh.company && <div className={clsx('font-bold uppercase tracking-wide text-[#1F3864]', compact ? 'text-xs leading-snug' : 'text-lg')}>{lh.company}</div>}
        {lh.address && <div className="text-xs text-gray-600">{lh.address}</div>}
        {lh.contact && <div className="text-xs text-gray-600">{lh.contact}</div>}
      </div>
    </div>
  );
}

export default function LetterheadCard({ canEdit, preparedOn, onPreparedOn }) {
  const [lh, setLh] = useLetterhead();
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const fileRef = useRef(null);

  useEffect(() => { if (lh && !form) setForm({ company: lh.company || '', address: lh.address || '', contact: lh.contact || '', image: lh.image || null, mode: lh.mode || 'logo' }); }, [lh, form]);
  if (!form) return <div className="flex justify-center rounded-xl border border-gray-200 bg-white p-6"><Loader2 className="h-5 w-5 animate-spin text-brand-500" /></div>;

  const changed = lh && (form.company !== (lh.company || '') || form.address !== (lh.address || '') || form.contact !== (lh.contact || '') || form.image !== (lh.image || null) || form.mode !== (lh.mode || 'logo'));
  const set = (k, val) => setForm((f) => ({ ...f, [k]: val }));

  const pick = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!/^image\/(png|jpe?g)$/.test(file.type)) { toast.error('Please choose a PNG or JPG image'); return; }
    if (file.size > 1.5 * 1024 * 1024) { toast.error('The image is larger than 1.5 MB — please use a smaller one'); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      const im = new Image();
      im.onload = () => setForm((f) => ({ ...f, image: url, mode: im.width / im.height >= 3 ? 'banner' : 'logo' }));
      im.src = url;
    };
    reader.readAsDataURL(file);
  };

  const save = async () => {
    setSaving(true);
    try {
      const body = { company: form.company, address: form.address, contact: form.contact, mode: form.mode };
      if (form.image !== (lh.image || null)) body.image = form.image; // new image, or null to remove
      const { data } = await api.put('/letterhead', body);
      setLh(data);
      setForm({ company: data.company || '', address: data.address || '', contact: data.contact || '', image: data.image || null, mode: data.mode || 'logo' });
      toast.success('Letterhead saved — it is on every Word and PDF from now on', { id: 'lh' });
    } catch (e) {
      toast.error(e?.response?.data?.detail || 'Could not save the letterhead', { id: 'lh' });
    } finally { setSaving(false); }
  };

  const input = 'w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-100 disabled:bg-gray-50';

  return (
    <section className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <Building2 className="h-4 w-4 text-brand-500" />
          <h2 className="text-sm font-semibold text-gray-900">Company letterhead</h2>
          <span className="text-xs text-gray-500">— top of every page of the Word / PDF, for all tenders</span>
        </div>
        {canEdit && changed && (
          <button type="button" onClick={save} disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-500 bg-brand-gradient px-3 py-1.5 text-xs font-semibold text-white shadow-sm disabled:opacity-60">
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Save letterhead
          </button>
        )}
      </header>

      <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        {/* the inputs */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <input ref={fileRef} type="file" accept="image/png,image/jpeg" className="hidden" onChange={pick} />
            <button type="button" disabled={!canEdit} onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-brand-200 bg-brand-50 px-3 py-1.5 text-xs font-semibold text-brand-700 hover:bg-brand-100 disabled:opacity-50">
              <ImagePlus className="h-4 w-4" /> {form.image ? 'Change image' : 'Upload logo or letterhead'}
            </button>
            {form.image && canEdit && (
              <button type="button" onClick={() => set('image', null)} className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50">
                <Trash2 className="h-3.5 w-3.5" /> Remove
              </button>
            )}
            {form.image && (
              <div className="ml-auto flex rounded-lg bg-gray-100 p-0.5 text-[11px] font-medium">
                {[['logo', 'Logo + name'], ['banner', 'Full letterhead image']].map(([k, label]) => (
                  <button key={k} type="button" disabled={!canEdit} onClick={() => set('mode', k)}
                    className={clsx('rounded-md px-2.5 py-1', form.mode === k ? 'bg-white text-brand-700 shadow-sm' : 'text-gray-500')}>{label}</button>
                ))}
              </div>
            )}
          </div>
          <p className="text-[11px] text-gray-500">PNG or JPG, up to 1.5 MB. A wide image (like a printed letterhead) is used across the full width; a small logo goes left of the company name.</p>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-gray-600">Company name</span>
            <input disabled={!canEdit} value={form.company} onChange={(e) => set('company', e.target.value)} placeholder="e.g. MEKA INFRASTRUCTURE PRIVATE LIMITED" className={input} />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-gray-600">Address line (optional)</span>
            <input disabled={!canEdit} value={form.address} onChange={(e) => set('address', e.target.value)} placeholder="Registered office address" className={input} />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-gray-600">Contact line (optional)</span>
              <input disabled={!canEdit} value={form.contact} onChange={(e) => set('contact', e.target.value)} placeholder="Phone · email · website" className={input} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-gray-600">Prepared on (this sheet)</span>
              <input disabled={!canEdit} value={preparedOn || ''} onChange={(e) => onPreparedOn(e.target.value)} className={input} />
            </label>
          </div>
        </div>

        {/* how it will look */}
        <div className="rounded-lg border border-dashed border-gray-300 bg-gray-50/60 p-4">
          <p className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-gray-400">Preview — top of the Word / PDF page</p>
          <div className="rounded bg-white p-4 shadow-sm">
            {(form.image || form.company)
              ? <LetterheadPreview lh={form} compact />
              : <p className="text-center text-xs italic text-gray-400">No letterhead yet — upload a logo or type the company name</p>}
            <div className="mt-3 text-center text-[10px] text-gray-400">Tender Assessment — Scope of Work and Qualification</div>
          </div>
        </div>
      </div>
    </section>
  );
}
