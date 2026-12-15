import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { clsx } from 'clsx';
import { CheckCircle, Clock, FileDown, FileText, Files, Loader2, Printer, Search, Share2, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import api from '@/lib/api';
import { downloadWord } from '@/pages/tender-assessment';
import ShareDialog from '@/components/share-dialog';

/*
 * Documents (14 Dec 2026): every Word file and PDF made from a Tender Assessment Sheet — who made it and when —
 * with Download again and Share (email with the Word file, WhatsApp, copy link, the device's share menu).
 * Recorded by the server: Word downloads (GET …/assessment/docx), PDFs (the print view), shares (documents.service.js).
 */
const fmt = (d) => (d ? new Date(d).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

export default function DocumentsPage() {
  const [items, setItems] = useState(null);
  const [search, setSearch] = useState('');
  const [format, setFormat] = useState('');
  const [busy, setBusy] = useState(null);
  const [share, setShare] = useState(null);

  const load = () => api.get('/documents', { params: { search: search || undefined, format: format || undefined } })
    .then((r) => setItems(r.data.items || [])).catch(() => setItems([]));
  useEffect(() => {
    const t = setTimeout(load, search ? 300 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, format]);

  const again = async (d) => {
    if (d.format === 'pdf') { window.open(`/tenders/${d.tender_id}/assessment/print`, '_blank', 'noopener'); return; }
    setBusy(d.id);
    await downloadWord(d.tender_id);
    setBusy(null);
    load();
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold text-gray-900 sm:text-2xl">Documents</h1>
        <p className="mt-1 text-sm text-gray-500">
          Word files and PDFs made from assessment sheets{items ? ` · ${items.length} shown` : ''}
        </p>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="flex-1">
          <Input
            placeholder="Search by tender, reference, sheet no or file name..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            leftIcon={<Search className="h-4 w-4" />}
            rightIcon={search ? (
              <button onClick={() => setSearch('')} className="pointer-events-auto cursor-pointer"><X className="h-4 w-4" /></button>
            ) : undefined}
          />
        </div>
        <select value={format} onChange={(e) => setFormat(e.target.value)}
          className="block rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200">
          <option value="">Word and PDF</option>
          <option value="word">Word only</option>
          <option value="pdf">PDF only</option>
        </select>
      </div>

      <section className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
        <header className="flex items-center justify-between gap-3 bg-brand-500 bg-brand-gradient px-4 py-3 text-white sm:px-6">
          <div className="flex items-center gap-2">
            <Files className="h-5 w-5" />
            <h2 className="text-sm font-semibold sm:text-base">Downloaded and shared documents</h2>
          </div>
          <p className="hidden text-xs text-white/80 sm:block">Download again or share with your team</p>
        </header>

        {items === null ? (
          <div className="flex items-center justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-brand-500" /></div>
        ) : items.length === 0 ? (
          <div className="px-6 py-10 text-center text-sm text-gray-500">
            {search || format ? 'No documents match.' : <>No documents yet. Open a tender's <b className="text-gray-700">Assessment</b> and click <b className="text-gray-700">Word</b> or <b className="text-gray-700">PDF</b> — it appears here.</>}
          </div>
        ) : (
          <ul className="divide-y divide-gray-100">
            {items.map((d) => (
              <li key={d.id} className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:px-6">
                <span className={clsx('flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg',
                  d.format === 'pdf' ? 'bg-red-50 text-red-600' : 'bg-blue-50 text-blue-600')}>
                  {d.format === 'pdf' ? <Printer className="h-5 w-5" /> : <FileText className="h-5 w-5" />}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={clsx('rounded-md px-2 py-0.5 text-xs font-semibold', d.format === 'pdf' ? 'bg-red-50 text-red-700' : 'bg-blue-50 text-blue-700')}>
                      {d.format === 'pdf' ? 'PDF' : 'Word'}
                    </span>
                    {d.sheet_no && <span className="rounded-md bg-brand-50 px-2 py-0.5 font-mono text-xs font-semibold text-brand-700">{d.sheet_no}</span>}
                    {d.sheet_status === 'final'
                      ? <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700"><CheckCircle className="h-3 w-3" />Final</span>
                      : d.sheet_status ? <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-700"><Clock className="h-3 w-3" />Draft</span> : null}
                    {d.action === 'share' && <span className="inline-flex items-center gap-1 rounded-full bg-violet-50 px-2 py-0.5 text-xs font-semibold text-violet-700"><Share2 className="h-3 w-3" />Shared</span>}
                  </div>
                  <Link to={`/tenders/${d.tender_id}/assessment`} className="mt-1 block truncate text-sm font-semibold text-gray-900 hover:text-brand-700" title={d.tender_title}>
                    {d.tender_title || 'Tender'}
                  </Link>
                  <p className="mt-0.5 truncate text-xs text-gray-500">{[d.file_name, d.reference_no].filter(Boolean).join(' · ')}</p>
                  <p className="mt-0.5 truncate text-xs text-gray-400">
                    {d.action === 'share' ? (d.recipients_hidden ? `Emailed to ${d.shared_count} ${d.shared_count === 1 ? 'person' : 'people'}` : `Shared with ${d.shared_with || '—'}`) : `${d.format === 'pdf' ? 'PDF' : 'Word file'} made`} · {fmt(d.created_at)}{d.user_name ? ` · by ${d.user_name}` : ''}
                  </p>
                </div>
                <div className="flex flex-shrink-0 items-center gap-2">
                  <button type="button" onClick={() => again(d)} disabled={busy === d.id}
                    title={d.format === 'pdf' ? 'Open the print view and choose Save as PDF' : 'Download the Word file again'}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:border-brand-300 hover:text-brand-700 disabled:opacity-60">
                    {busy === d.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileDown className="h-3.5 w-3.5 text-brand-500" />} Download
                  </button>
                  <button type="button" onClick={() => setShare(d)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-brand-500 bg-brand-gradient px-3 py-1.5 text-xs font-semibold text-white">
                    <Share2 className="h-3.5 w-3.5" /> Share
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <ShareDialog open={!!share} onClose={() => { setShare(null); load(); }} tenderId={share?.tender_id} title={share?.tender_title} sheetNo={share?.sheet_no} />
    </div>
  );
}
