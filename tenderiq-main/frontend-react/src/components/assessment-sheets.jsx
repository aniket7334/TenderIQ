import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ClipboardCheck, FileDown, Printer, Loader2, CheckCircle, Clock, ArrowRight } from 'lucide-react';
import api from '@/lib/api';
import { downloadWord } from '@/pages/tender-assessment';

/**
 * Saved Tender Assessment Sheets, shown at the top of the Tender Notes page.
 * Each row: open the sheet, download Word, or open the PDF print view.
 * `search` and `status` follow the page's own search box and status filter.
 */
export default function AssessmentSheets({ search = '', status = '', onCount, highlight = null }) {
  const navigate = useNavigate();
  const [items, setItems] = useState(null);
  const [busy, setBusy] = useState(null);

  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => {
      api.get('/tender-notes/assessments', { params: { search: search || undefined, status: status || undefined } })
        .then((res) => { if (alive) { const list = res.data.items || []; setItems(list); onCount?.(list.length); } })
        .catch(() => { if (alive) { setItems([]); onCount?.(0); } });
    }, search ? 300 : 0);
    return () => { alive = false; clearTimeout(t); };
  }, [search, status]);

  const word = async (e, tenderId) => {
    e.stopPropagation();
    setBusy(tenderId);
    await downloadWord(tenderId);
    setBusy(null);
  };

  const fmt = (d) => (d ? new Date(d).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

  return (
    <section className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
      <header className="flex items-center justify-between gap-3 bg-brand-500 bg-brand-gradient px-4 py-3 text-white sm:px-6">
        <div className="flex items-center gap-2">
          <ClipboardCheck className="h-5 w-5" />
          <h2 className="text-sm font-semibold sm:text-base">Assessment sheets</h2>
          {items && <span className="rounded-full bg-white/20 px-2 py-0.5 text-xs font-semibold">{items.length}</span>}
        </div>
        <p className="hidden text-xs text-white/80 sm:block">Saved from a tender's Assessment page · download as Word or PDF</p>
      </header>

      {items === null ? (
        <div className="flex items-center justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-brand-500" /></div>
      ) : items.length === 0 ? (
        <div className="px-6 py-8 text-center text-sm text-gray-500">
          {search || status ? 'No assessment sheets match.' : <>No assessment sheets yet. Open a tender, click <b className="text-gray-700">Assessment</b>, then <b className="text-gray-700">Save</b> — it appears here.</>}
        </div>
      ) : (
        <ul className="divide-y divide-gray-100">
          {items.map((a) => (
            <li key={a.id}
              ref={highlight === a.tender_id ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
              onClick={() => navigate(`/tenders/${a.tender_id}/assessment`)}
              className={`group flex cursor-pointer flex-col gap-3 px-4 py-3.5 transition-colors hover:bg-brand-50/60 sm:flex-row sm:items-center sm:px-6 ${highlight === a.tender_id ? 'border-l-4 border-emerald-500 bg-emerald-50/60' : ''}`}>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-md bg-brand-50 px-2 py-0.5 font-mono text-xs font-semibold text-brand-700">{a.sheet_no}</span>
                  {a.status === 'final' ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700"><CheckCircle className="h-3 w-3" />Final</span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-700"><Clock className="h-3 w-3" />Draft</span>
                  )}
                  <span className="text-xs text-gray-400">v{a.version}</span>
                  {highlight === a.tender_id && <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-xs font-semibold text-white">Just saved</span>}
                </div>
                <p className="mt-1 truncate text-sm font-semibold text-gray-900 group-hover:text-brand-700" title={a.tender_title}>{a.tender_title}</p>
                <p className="mt-0.5 truncate text-xs text-gray-500">
                  {[a.reference_no, a.client_name].filter(Boolean).join(' · ')}
                  <span className="text-gray-400"> · Saved {fmt(a.updated_at)}{a.updated_by_name ? ` by ${a.updated_by_name}` : ''}</span>
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button type="button" onClick={(e) => word(e, a.tender_id)} disabled={busy === a.tender_id}
                  title="Download as Word (.docx)"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:border-brand-300 hover:text-brand-700 disabled:opacity-60">
                  {busy === a.tender_id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileDown className="h-3.5 w-3.5 text-brand-500" />} Word
                </button>
                <a href={`/tenders/${a.tender_id}/assessment/print`} target="_blank" rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()} title="Open the print view and choose Save as PDF"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:border-brand-300 hover:text-brand-700">
                  <Printer className="h-3.5 w-3.5 text-brand-500" /> PDF
                </a>
                <span className="hidden items-center gap-1 rounded-lg bg-brand-500 bg-brand-gradient px-3 py-1.5 text-xs font-semibold text-white sm:inline-flex">
                  Open <ArrowRight className="h-3.5 w-3.5" />
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
