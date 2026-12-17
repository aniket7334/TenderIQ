import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { clsx } from 'clsx';
import toast from 'react-hot-toast';
import { AlertTriangle, ArrowLeft, CheckCircle2, ClipboardCheck, ExternalLink, FileDown, FileSearch, FileText, Loader2, Printer, RefreshCw, RotateCcw, Save, Share2, Sparkles } from 'lucide-react';
import ShareDialog from '@/components/share-dialog';
import api from '@/lib/api';
import useAuth, { canEditTenders } from '@/hooks/useAuth';
import LetterheadCard, { LetterheadPreview, useLetterhead } from '@/components/letterhead-card';

/*
 * Tender Assessment Sheet (4 Dec 2026): /tenders/:id/assessment
 * Every field TenderIQ can fill comes pre-filled from the tender (marked "Auto"); the rest are
 * shaded "To be filled". Analysts, managers and admins edit and save; everyone can download the
 * sheet as Word (made by the server) or PDF (the print view below, saved as PDF by the browser).
 */

function useAssessment(id) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const load = useCallback(async () => {
    try {
      setError(null);
      const { data: d } = await api.get(`/tenders/${id}/assessment`);
      setData(d);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the assessment');
    }
  }, [id]);
  useEffect(() => { load(); }, [load]);
  return { data, setData, error, reload: load };
}

export async function downloadWord(id) {
  try {
    const res = await api.get(`/tenders/${id}/assessment/docx`, { responseType: 'blob' });
    const name = (res.headers['content-disposition'] || '').match(/filename="([^"]+)"/)?.[1] || 'Tender_Assessment.docx';
    const url = URL.createObjectURL(res.data);
    const a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  } catch {
    toast.error('Could not make the Word file');
  }
}

/* ------------------------------------------------------------------ */
/*  The page                                                           */
/* ------------------------------------------------------------------ */

export default function TenderAssessmentPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const canEdit = canEditTenders(useAuth((s) => s.user));
  const { data, setData, error } = useAssessment(id);
  const [values, setValues] = useState({});
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [sharing, setSharing] = useState(false); // the Share pop-up (share-dialog.jsx)

  useEffect(() => { if (data) { setValues(data.values); setDirty(false); } }, [data]);

  // Section D: the scope of work read word for word from the tender's own PDF (5 Dec 2026).
  // Read once in the background when the sheet opens; it fills the field only when that still holds
  // the automatic text (never over something typed).
  // 7 Dec 2026: the whole tender is read (tenderReader.service.js) — key facts and Parts A / B / C —
  // and every field still holding its automatic value (or empty) takes what the documents state.
  const [scope, setScope] = useState({ source: undefined, autos: undefined, reading: false, files: undefined });
  useEffect(() => { if (data) setScope((p) => ({ ...p, source: data.scope_source, files: data.reading })); }, [data]);

  const autoOf = useMemo(() => {
    const m = {};
    for (const s of data?.sections || []) for (const f of s.fields) m[f.key] = f.auto;
    if (scope.autos) Object.assign(m, scope.autos);
    return m;
  }, [data, scope.autos]);

  const readScope = useCallback(async (force) => {
    setScope((p) => ({ ...p, reading: true, progress: null }));
    try {
      // The server reads in the background: the sheet comes back at once when the read is quick,
      // otherwise 202 + progress, and the page asks again every 3 seconds (at most 6 minutes)
      let res = await api.post(`/tenders/${id}/assessment/scope`, { force }, { timeout: 60000 });
      const until = Date.now() + 6 * 60 * 1000;
      while (res.status === 202) {
        setScope((p) => ({ ...p, progress: res.data?.progress || null }));
        if (Date.now() > until) throw new Error('The tender documents are taking too long — try Read again later');
        await new Promise((ok) => setTimeout(ok, 3000));
        res = await api.get(`/tenders/${id}/assessment/scope`, { timeout: 30000 });
      }
      applyReading(res.data);
      const nFiles = res.data.reading?.files?.length || 0;
      if (force) toast.success(nFiles ? `Read again: ${nFiles} tender file${nFiles === 1 ? '' : 's'}` : 'No readable tender files', { id: 'scope' });
    } catch (e) {
      setScope((p) => ({ ...p, reading: false, progress: null, failed: true, source: p.source ?? { status: 'unreachable' } }));
      toast.error(e?.response?.data?.detail || e?.message || 'Could not read the tender documents', { id: 'scope' });
    }
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  // What the server read (quick or full): fields still holding the automatic text (or empty) take the
  // new text; anything typed stays. lastAutos = the automatic values the page knows of so far.
  const lastAutos = React.useRef(null);
  if (data && !lastAutos.current) lastAutos.current = Object.fromEntries((data.sections || []).flatMap((s) => s.fields.map((f) => [f.key, f.auto])));
  function applyReading(r) {
    const newAutos = {};
    for (const s of r.sections) for (const f of s.fields) newAutos[f.key] = f.auto;
    const oldAutos = lastAutos.current || {};
    lastAutos.current = newAutos;
    setScope((p) => ({ ...p, source: r.scope_source, autos: newAutos, reading: false, files: r.reading, progress: null }));
    setValues((prev) => {
      const next = { ...prev };
      let filled = 0;
      for (const [k, nv] of Object.entries(newAutos)) {
        if (nv == null) continue;
        const cur = String(prev[k] ?? '');
        if (cur.trim() && cur !== String(oldAutos[k] ?? '')) continue; // typed by someone: keep it (↺ offers the tender's text)
        if (cur === nv) continue;
        next[k] = nv;
        filled++;
      }
      if (filled && data?.exists) setDirty(true);
      return filled ? next : prev;
    });
  }

  // After the quick read (reading.partial), the full read runs on the server: ask quietly every
  // 6 seconds (at most 5 minutes) and add what it found — no spinner, the page stays usable.
  const partial = !!(scope.files && scope.files.partial);
  useEffect(() => {
    if (!partial) return undefined;
    let stop = false;
    const until = Date.now() + 5 * 60 * 1000;
    (async () => {
      while (!stop && Date.now() < until) {
        await new Promise((ok) => setTimeout(ok, 6000));
        if (stop) return;
        try {
          const res = await api.get(`/tenders/${id}/assessment/scope`, { timeout: 30000 });
          if (res.status === 200 && !res.data.reading?.partial) {
            if (!stop) { applyReading(res.data); toast.success('The rest of the tender’s documents was read', { id: 'scope-full' }); }
            return;
          }
        } catch { return; }
      }
    })();
    return () => { stop = true; };
  }, [partial, id]); // eslint-disable-line react-hooks/exhaustive-deps

  // First visit: read the PDFs once (cached on the server afterwards). Only once per visit — a
  // failed read is not started again by itself (that was the endless "loading" on the live site);
  // "Read again" is there for that.
  const autoRead = React.useRef(false);
  useEffect(() => {
    if (autoRead.current || !data || data.reading !== null || scope.files !== null || scope.reading) return;
    autoRead.current = true;
    readScope(false);
  }, [data, scope.files, scope.reading, readScope]);

  const counts = useMemo(() => {
    let filled = 0, total = 0;
    for (const s of data?.sections || []) for (const f of s.fields) { if (f.optional) continue; total += 1; if (String(values[f.key] || '').trim()) filled += 1; }
    return { filled, total };
  }, [data, values]);

  const set = (k, v) => { setValues((p) => ({ ...p, [k]: v })); setDirty(true); };

  const save = async (status) => {
    try {
      setSaving(true);
      const { data: d } = await api.put(`/tenders/${id}/assessment`, { values, status });
      setData(d);
      if (status === 'draft') { toast.success('Back to draft', { id: 'assessment' }); return; }
      // Save / Save as final → the Tender Notes tab, with this sheet highlighted (8 Dec 2026)
      setDirty(false);
      toast.success(status === 'final' ? 'Saved and marked final' : 'Saved', { id: 'assessment' });
      navigate('/tender-notes', { state: { savedTenderId: id } });
    } catch {
      // the API helper reports errors
    } finally {
      setSaving(false);
    }
  };

  // Leaving with unsaved changes: the browser asks first
  useEffect(() => {
    if (!dirty) return undefined;
    const h = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  if (error) {
    return (
      <div className="flex flex-col items-center py-20 text-center">
        <p className="text-sm text-gray-600">{error}</p>
        <button type="button" onClick={() => navigate(`/tenders/${id}`)} className="mt-3 text-sm font-semibold text-brand-600">Back to the tender</button>
      </div>
    );
  }
  if (!data) {
    return <div className="flex items-center justify-center py-24 text-gray-400"><Loader2 className="h-6 w-6 animate-spin" /></div>;
  }

  return (
    <div className="mx-auto max-w-4xl space-y-5 pb-24">
      {/* back */}
      <button
        type="button"
        onClick={() => navigate(`/tenders/${id}`)}
        className="group inline-flex items-center gap-2 rounded-full border border-brand-200 bg-white py-1.5 pl-1.5 pr-4 text-sm font-medium text-brand-700 shadow-sm transition-all hover:-translate-x-0.5 hover:border-brand-400"
      >
        <span className="grid h-7 w-7 place-items-center rounded-full bg-brand-500 bg-brand-gradient text-white"><ArrowLeft className="h-4 w-4" /></span>
        Back to the tender
      </button>

      {/* header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-full bg-gray-100 px-2.5 py-0.5 font-mono text-gray-600">{data.sheet_no}</span>
            <span className={clsx('rounded-full px-2.5 py-0.5 font-semibold', data.status === 'final' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700')}>
              {data.status === 'final' ? 'Final' : data.exists ? 'Draft' : 'Not saved yet'}
            </span>
            {data.updated_at && (
              <span className="text-gray-500">Saved {new Date(data.updated_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}{data.updated_by ? ` by ${data.updated_by}` : ''}</span>
            )}
          </div>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-gray-900 sm:text-3xl">Tender Assessment Sheet</h1>
          <p className="mt-1 line-clamp-2 text-sm text-gray-600">{data.source.title}</p>
          <p className="mt-1 text-xs text-gray-500">
            <span className="font-semibold text-gray-700">{counts.filled} of {counts.total}</span> fields filled ·
            <span className="ml-1 inline-flex items-center gap-1"><Sparkles className="h-3 w-3 text-brand-500" /> Auto = filled from the tender</span>
          </p>
          {/* which of the tender's documents were read */}
          {scope.reading ? (
            <p className="mt-1.5 inline-flex items-center gap-1.5 rounded-md bg-brand-50 px-2 py-1 text-xs font-medium text-brand-700">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {scope.progress?.step
                ? <>Reading the tender’s documents — {scope.progress.step}… <span className="font-normal text-brand-600">You can keep working; the fields fill in when it is done.</span></>
                : 'Reading the tender’s documents — key facts, scope, qualification and payment terms…'}
            </p>
          ) : scope.files?.files?.length ? (
            <p className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-gray-500">
              <FileSearch className="h-3.5 w-3.5 text-emerald-600" /> Read from the tender’s documents:
              {scope.files.files.map((f) => (
                <a key={f.url} href={f.url} target="_blank" rel="noopener noreferrer" className="rounded bg-emerald-50 px-1.5 py-0.5 font-medium text-emerald-800 hover:underline">
                  {f.name}{f.pages ? ` · ${f.pages} p` : ''}
                </a>
              ))}
              {scope.files.partial && <span className="inline-flex items-center gap-1 text-brand-600"><Loader2 className="h-3 w-3 animate-spin" /> first pages — the rest is being read in the background</span>}
              {canEdit && !scope.files.partial && <button type="button" onClick={() => readScope(true)} className="ml-1 inline-flex items-center gap-1 font-semibold text-brand-600 hover:text-brand-700"><RefreshCw className="h-3 w-3" /> Read again</button>}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2 sm:justify-end">
          <button type="button" onClick={() => downloadWord(id)} disabled={dirty} title={dirty ? 'Save first, then download' : 'Download as Word (.docx)'}
            className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 disabled:opacity-50">
            <FileDown className="h-4 w-4 text-brand-500" /> Word
          </button>
          <a href={`/tenders/${id}/assessment/print`} target="_blank" rel="noopener noreferrer" onClick={(e) => { if (dirty) { e.preventDefault(); toast('Save first, then download', { icon: '💾' }); } }}
            className={clsx('inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700', dirty && 'opacity-50')}>
            <Printer className="h-4 w-4 text-brand-500" /> PDF
          </a>
          <button type="button" onClick={() => (dirty ? toast('Save first, then share', { icon: '💾' }) : setSharing(true))} title="Share this sheet"
            className={clsx('inline-flex items-center gap-2 rounded-lg bg-brand-500 bg-brand-gradient px-3 py-2 text-sm font-semibold text-white', dirty && 'opacity-50')}>
            <Share2 className="h-4 w-4" /> Share
          </button>
        </div>
        <ShareDialog open={sharing} onClose={() => setSharing(false)} tenderId={id} title={values.name_of_work || data.source.title} sheetNo={data.exists ? data.sheet_no : null} />
      </div>

      {/* company letterhead (logo / letterhead image + name) — top of every Word / PDF page */}
      <LetterheadCard canEdit={canEdit} preparedOn={values.prepared_on} onPreparedOn={(x) => set('prepared_on', x)} />

      {data.sections.map((s) => (
        <section key={s.key} className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
          <header className="bg-brand-500 bg-gradient-to-r from-brand-600 to-brand-400 px-4 py-2.5 text-sm font-semibold text-white">{s.title}</header>
          <div className="divide-y divide-gray-100">
            {s.fields.map((f) => {
              const v = values[f.key] ?? '';
              const empty = !String(v).trim();
              const amber = empty && !f.optional;
              const auto = autoOf[f.key];
              const isAuto = !empty && auto != null && v === auto;
              const changed = auto != null && v !== auto;
              const big = f.kind === 'text';
              return (
                <div key={f.key} className={clsx('grid gap-1.5 px-4 py-3', big ? '' : 'sm:grid-cols-[13rem_minmax(0,1fr)] sm:gap-4')}>
                  <div className="flex items-start justify-between gap-2 pt-1.5">
                    <span className="text-sm font-semibold text-brand-700">{f.label}</span>
                    <span className="flex shrink-0 items-center gap-1">
                      {isAuto && <span className="inline-flex items-center gap-0.5 rounded bg-brand-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-brand-600"><Sparkles className="h-3 w-3" /> Auto</span>}
                      {canEdit && changed && (
                        <button type="button" onClick={() => set(f.key, auto)} title={f.key === 'scope' && scope.source?.status === 'found' ? 'Put back the scope from the tender PDF' : 'Put back the value from the tender'} className="rounded p-0.5 text-gray-400 hover:text-brand-600">
                          <RotateCcw className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </span>
                  </div>
                  {f.kind === 'short' ? (
                    <input disabled={!canEdit} value={v} onChange={(e) => set(f.key, e.target.value)} placeholder={f.optional ? 'Optional — left out of the Word / PDF when empty' : 'Not available in the documents — fill manually'}
                      className={clsx('w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-100 disabled:text-gray-700',
                        amber ? 'border-amber-200 bg-amber-50/70 placeholder:italic placeholder:text-amber-600' : 'border-gray-200 bg-white placeholder:text-gray-400 focus:border-brand-400')} />
                  ) : (
                    <textarea disabled={!canEdit} value={v} onChange={(e) => set(f.key, e.target.value)} rows={f.key === 'scope' ? 14 : big ? 9 : 2}
                      placeholder={big ? ({
                        scope: data.scope_note
                          ? `Not available in the documents — fill manually. ${data.scope_note}`
                          : 'To be filled — detailed scope (work, site, equipment, disposal, monitoring) from the tender’s scope of work',
                        qualification: 'To be filled — similar work, turnover, consortium, equipment / specification, other conditions',
                        commercial: 'Optional — payment terms, incentive / disincentive, compensation, price variation',
                      }[f.key] || 'Not available in the documents — fill manually') : (f.optional ? 'Optional' : 'Not available in the documents — fill manually')}
                      className={clsx('w-full rounded-lg border px-3 py-2 text-sm leading-relaxed focus:outline-none focus:ring-2 focus:ring-brand-100 disabled:text-gray-700',
                        amber ? 'border-amber-200 bg-amber-50/70 placeholder:italic placeholder:text-amber-600' : 'border-gray-200 bg-white placeholder:text-gray-400 focus:border-brand-400')} />
                  )}
                  {big && canEdit && (
                    <p className="text-[11px] text-gray-400">
                      Formatting for the Word / PDF: <code className="rounded bg-gray-100 px-1">A1. Title</code> sub-heading ·
                      <code className="mx-1 rounded bg-gray-100 px-1">• item</code> bullet ·
                      <code className="mx-1 rounded bg-gray-100 px-1">Area | Reach | Target</code> table (first row = header) ·
                      <code className="ml-1 rounded bg-gray-100 px-1">NOTE …</code> highlighted note
                    </p>
                  )}
                  {f.key === 'scope' && (
                    <p className="text-xs text-gray-400"><span className="font-semibold text-gray-600">In the Word / PDF:</span> full text table — Ref. | Item | Details, every word of the box</p>
                  )}
                  {f.key === 'scope' && <ScopeSourceNote scope={scope} canEdit={canEdit} onRead={() => readScope(true)}
                    differs={scope.source?.status === 'found' && auto != null && v !== auto} onUse={() => set('scope', auto)} />}
                </div>
              );
            })}
          </div>
        </section>
      ))}

      {/* save bar */}
      {canEdit ? (
        <div className="sticky bottom-3 z-20 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-200 bg-white/95 px-4 py-3 shadow-lg backdrop-blur">
          <p className="text-sm text-gray-600">{dirty ? 'You have unsaved changes.' : data.exists ? 'All changes saved.' : 'Not saved yet.'}</p>
          <div className="flex gap-2">
            <button type="button" onClick={() => save()} disabled={saving}
              className="inline-flex items-center gap-2 rounded-lg bg-brand-500 bg-brand-gradient px-4 py-2 text-sm font-semibold text-white shadow-md shadow-brand-500/30 disabled:opacity-60">
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save
            </button>
            <button type="button" onClick={() => save(data.status === 'final' ? 'draft' : 'final')} disabled={saving}
              className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" /> {data.status === 'final' ? 'Back to draft' : 'Save as final'}
            </button>
          </div>
        </div>
      ) : (
        <p className="rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-600">You can view and download this sheet. Analysts, managers and admins can edit it.</p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Where section D came from                                          */
/* ------------------------------------------------------------------ */

function ScopeSourceNote({ scope, canEdit, onRead, differs, onUse }) {
  const s = scope.source;
  const again = canEdit && !scope.reading && s && s.status !== 'no_pdf' && (
    <button type="button" onClick={onRead} className="inline-flex items-center gap-1 font-semibold text-brand-600 hover:text-brand-700">
      <RefreshCw className="h-3 w-3" /> Read again
    </button>
  );
  const file = s?.file_url && (
    <a href={s.file_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold text-brand-600 hover:text-brand-700">
      Open the PDF <ExternalLink className="h-3 w-3" />
    </a>
  );
  let tone = 'border-gray-200 bg-gray-50 text-gray-600', icon = <FileSearch className="h-3.5 w-3.5" />, text;
  if (scope.reading || s === undefined || s === null) {
    tone = 'border-brand-100 bg-brand-50/60 text-brand-700';
    icon = <Loader2 className="h-3.5 w-3.5 animate-spin" />;
    text = scope.progress?.step ? `Reading the tender’s PDFs — ${scope.progress.step}…` : 'Reading the tender’s PDFs for the scope of work…';
  } else if (s.status === 'found') {
    tone = 'border-emerald-100 bg-emerald-50/60 text-emerald-800';
    icon = <CheckCircle2 className="h-3.5 w-3.5" />;
    text = <>Word for word from the tender’s <b>“{s.file_name}”</b> PDF{s.heading ? <> — section “{s.heading}”</> : null}{s.truncated ? '; the full scope continues in that file' : ''}.</>;
  } else if (s.status === 'scanned') {
    tone = 'border-amber-200 bg-amber-50/70 text-amber-800';
    icon = <AlertTriangle className="h-3.5 w-3.5" />;
    // (17 Dec 2026: the scope is in this file — nothing else is put in its place; OCR reads it once switched on)
    text = s.ocr_off
      ? <>The scope of work is in the tender’s <b>“{s.file_name}”</b> PDF, a scanned picture{s.pages ? ` (${s.pages} page${s.pages === 1 ? '' : 's'})` : ''}. OCR is switched off, so it hasn’t been read — an admin can switch it on in Admin → Sources, and the file is then read in the background. Until then, open it and type the scope here.</>
      : <>The tender’s <b>“{s.file_name}”</b> PDF is a scanned picture{s.pages ? ` (${s.pages} pages)` : ''}, so its text can’t be read. Open it and type the scope here.</>;
  } else if (s.status === 'not_found') {
    text = s.tried?.length
      ? <>No “Scope of work” section found in the tender’s PDFs (checked: {s.tried.join(', ')}). Type it from the tender documents.</>
      : <>This tender’s files don’t include a scope document{s.skipped?.length ? <> (only: {s.skipped.join(', ')})</> : null}. Type the scope from the tender documents.</>;
  } else if (s.status === 'no_pdf') {
    text = 'This tender has no PDF TenderIQ can read (CPPP, eTenders and NIC portals ask for a captcha; some portals publish no files). Type the scope from the tender documents.';
  } else {
    tone = 'border-amber-200 bg-amber-50/70 text-amber-800';
    icon = <AlertTriangle className="h-3.5 w-3.5" />;
    text = 'The tender’s portal could not be reached just now.';
  }
  return (
    <div className={clsx('mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2 text-xs', tone)}>
      <span className="inline-flex items-start gap-1.5"><span className="mt-px shrink-0">{icon}</span><span>{text}</span></span>
      {canEdit && differs && (
        <button type="button" onClick={onUse} className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2 py-0.5 font-semibold text-white hover:bg-emerald-700">
          Use the PDF text
        </button>
      )}
      {file}
      {again}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Print view → PDF (/tenders/:id/assessment/print, no app frame)     */
/* ------------------------------------------------------------------ */

/* Part A as a table, like the company's note — same rules as backend-js/src/services/scopeTable.js:
   sub-parts ("A1. …") → Ref. | Item | Details; clause rows → Ref. | Clause | Details; one list →
   Sl. | Scope item (opening text above). short (default): the tender's first sentence per row and at
   most 3 bullets, then "… N more items in the tender's file". */
const SCOPE_SUB = /^\s*([A-Z]\d{1,2})\.\s+(.+)$/;
const SCOPE_BULLET = /^\s*[•●▪\-*–]\s+/;
const SCOPE_ABBR = /(?:^|\s|\()(?:rs|no|nos|viz|etc|e\.g|i\.e|sq|mm|hrs?|dt|ltd|pvt|co|st|govt|dept|approx|min|max|ref|cl|para|incl|m\/s)$/i;
function firstSentence(t, n = 160) {
  const s = String(t).trim();
  const re = /(?<=[a-z0-9)\]%"”])[.;](?=\s|$)/gi;
  let m;
  let end = -1;
  while ((m = re.exec(s))) { if (!SCOPE_ABBR.test(s.slice(Math.max(0, m.index - 6), m.index))) { end = m.index; break; } }
  let out = end > 0 ? s.slice(0, end + 1) : s;
  if (out.length > n) out = `${out.slice(0, n).replace(/\s+\S*$/, '').replace(/[,;:(\s]+$/, '')} …`;
  return out;
}
const SCOPE_TITLED = /^\(?(?:[ivx]{1,4}|[a-h]|\d{1,2})[.)]\s+([A-Z][^:.;]{2,60}):\s+(.+)$/;
function shortenLines(lines, maxBullets = 3) {
  const text = lines.filter((l) => !SCOPE_BULLET.test(l));
  const bullets = lines.filter((l) => SCOPE_BULLET.test(l));
  const out = [];
  if (text.length) out.push(firstSentence(text[0]));
  bullets.slice(0, maxBullets).forEach((b) => out.push(`• ${firstSentence(b.replace(SCOPE_BULLET, ''), 110)}`));
  if (bullets.length > maxBullets) out.push(`… ${bullets.length - maxBullets} more item${bullets.length - maxBullets === 1 ? '' : 's'} in the tender's file`);
  return out;
}
function parseScope(text, { short = false } = {}) {
  const lines = String(text || '').replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length || lines.some((l) => l.includes(' | '))) return null;
  const intro = [];
  const rows = [];
  // two or more titled one-line items ("(i) Civil Works: Providing …") → sub-parts A1, A2 …
  const titled = !lines.some((l) => SCOPE_SUB.test(l)) && lines.filter((l) => SCOPE_TITLED.test(l)).length >= 2;
  for (const l of lines) {
    const t = titled && l.match(SCOPE_TITLED);
    if (t) { rows.push({ ref: `A${rows.length + 1}`, title: t[1].trim(), lines: [t[2].trim()] }); continue; }
    const m = l.match(SCOPE_SUB);
    if (m && l.length <= 110) { rows.push({ ref: m[1], title: m[2].replace(/[:\s]+$/, ''), lines: [] }); continue; }
    if (rows.length) rows[rows.length - 1].lines.push(l); else intro.push(l);
  }
  const introOut = short ? intro.filter((l) => !SCOPE_BULLET.test(l)).slice(0, 1).map((l) => firstSentence(l, 220)) : intro;
  if (rows.length && rows.every((r) => /^clause\s+[\d.]+$/i.test(r.title))) {
    return { kind: 'clauses', intro: introOut, rows: rows.map((r) => ({ ...r, title: r.title.replace(/^clause\s+/i, ''), lines: short ? shortenLines(r.lines) : r.lines })) };
  }
  if (rows.length) return { kind: 'parts', intro: introOut, rows: rows.map((r) => ({ ...r, lines: short ? shortenLines(r.lines) : r.lines })) };
  const first = intro.findIndex((l) => SCOPE_BULLET.test(l));
  if (first < 0) return null;
  const items = [];
  const after = [];
  for (const l of intro.slice(first)) {
    if (SCOPE_BULLET.test(l)) items.push(l.replace(SCOPE_BULLET, ''));
    else if (!after.length && items.length && !/^[A-Z][^.]{0,40}:$/.test(l)) items[items.length - 1] += ` ${l}`;
    else after.push(l);
  }
  if (items.length < 2) return null;
  const before = intro.slice(0, first);
  return {
    kind: 'list',
    intro: short ? before.slice(0, 1).map((l) => firstSentence(l, 220)) : before,
    items: short ? items.map((it) => firstSentence(it, 150)) : items,
    after: short ? [] : after,
  };
}

/* A scope holding an item table ("Sl. No. | Description | Quantity …" rows read from the tender) among
   ordinary text — same as splitTables() in backend-js/src/services/scopeTable.js */
function splitTables(text) {
  const segs = [];
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  for (let i = 0; i < lines.length;) {
    let k = i;
    while (k < lines.length && lines[k].includes(' | ')) k++;
    if (k - i >= 2) { segs.push({ table: true, text: lines.slice(i, k).join('\n') }); i = k; continue; }
    const start = i;
    i = Math.max(k, i + 1);
    while (i < lines.length && !(lines[i].includes(' | ') && (lines[i + 1] || '').includes(' | '))) i++;
    const t = lines.slice(start, i).join('\n');
    if (t.trim()) segs.push({ table: false, text: t });
  }
  return segs;
}

function ScopeTable({ text, Fallback, short }) {
  const segs = splitTables(text);
  if (segs.some((g) => g.table)) {
    return <>{segs.map((g, i) => (g.table ? <Fallback key={i} text={g.text} /> : <ScopeTable key={i} text={g.text} Fallback={Fallback} short={short} />))}</>;
  }
  const p = parseScope(text, { short });
  if (!p) return <Fallback text={text} />;
  const cellLines = (ls) => (ls.length ? ls : ['—']).map((l, i) => (SCOPE_BULLET.test(l)
    ? <ul key={i}><li>{l.replace(SCOPE_BULLET, '')}</li></ul>
    : /^… \d+ more item/.test(l) ? <p key={i} className="more">{l}</p> : <p key={i}>{l}</p>));
  return (
    <>
      {p.intro.map((l, i) => <p key={`i${i}`}>{l}</p>)}
      {p.kind === 'parts' || p.kind === 'clauses' ? (
        <table className="scope"><thead>
          <tr><th className="hd" style={{ width: '7%' }}>Ref.</th><th className="hd" style={{ width: p.kind === 'clauses' ? '10%' : '28%' }}>{p.kind === 'clauses' ? 'Clause' : 'Item'}</th><th className="hd">Details</th></tr>
          </thead><tbody>
          {p.rows.map((r) => <tr key={r.ref}><td className="lbl">{r.ref}</td><td className="lbl">{r.title}</td><td>{cellLines(r.lines)}</td></tr>)}
        </tbody></table>
      ) : (
        <table className="scope"><thead>
          <tr><th className="hd" style={{ width: '7%' }}>Sl.</th><th className="hd">Scope item</th></tr>
          </thead><tbody>
          {p.items.map((it, i) => <tr key={i}><td className="num">{i + 1}</td><td>{it}</td></tr>)}
        </tbody></table>
      )}
      {p.kind === 'list' && p.after.map((l, i) => <p key={`a${i}`}>{l}</p>)}
    </>
  );
}

export function TenderAssessmentPrint() {
  const { id } = useParams();
  const { data, error } = useAssessment(id);
  const [lh] = useLetterhead();
  const pdfRecorded = useRef(false);
  useEffect(() => {
    if (!data || !lh) return undefined;
    document.title = `Tender_Assessment_${(data.source.reference_no || data.sheet_no).replace(/[^\w.-]+/g, '-')}`;
    // (recorded once per opening, for the Documents tab — documents.service.js)
    if (!pdfRecorded.current) {
      pdfRecorded.current = true;
      api.post(`/tenders/${id}/assessment/pdf-made`, { file_name: document.title }).catch(() => {});
    }
    const t = setTimeout(() => window.print(), 800);
    return () => clearTimeout(t);
  }, [data, lh]);

  if (error) return <p style={{ padding: 24 }}>{error}</p>;
  if (!data || !lh) return <p style={{ padding: 24, color: '#6b7686' }}>Preparing the sheet…</p>;
  const v = data.values;
  const blank = (x) => !String(x ?? '').trim();
  const lines = (x) => String(x).split('\n');
  const facts = data.sections.find((s) => s.key === 'facts');

  // The same simple marks as the Word file: "A1. …" sub-heading, "• …" bullet, "a | b" table, "NOTE …" note
  const Marked = ({ text }) => {
    if (blank(text)) return <div className="fillbox">Not available in the documents — fill manually</div>;
    const ls = String(text).replace(/\r/g, '').split('\n');
    const out = [];
    for (let i = 0; i < ls.length; i++) {
      const l = ls[i];
      if (!l.trim()) continue;
      if (l.includes(' | ')) {
        const rows = [];
        while (i < ls.length && ls[i].includes(' | ')) { rows.push(ls[i].split('|').map((c) => c.trim())); i++; }
        i--;
        // like the Word file: an "Option" / "Ref." column narrow, centred and bold; amounts bold in an Option table
        // ("Sl. No." — an item table from the tender: Sl. No. | Description | Quantity …)
        const head0 = String(rows[0][0] || '').replace(/\.?\s*no\.?$/i, '').replace(/\.$/, '').toLowerCase();
        const keyed = ['option', 'ref', 'sl', 'clause'].includes(head0);
        const rowOf = (r, ri) => <tr key={ri}>{r.map((c, ci) => (ri === 0
          ? <th key={ci} className="hd" style={keyed && ci === 0 ? { width: head0 === 'sl' ? '9%' : '11%' } : head0 === 'sl' && ci === 2 ? { width: '22%' } : undefined}>{c}</th>
          : <td key={ci} style={{ ...(keyed && ci === 0 ? { textAlign: 'center', fontWeight: 700 } : {}), ...(head0 === 'option' && ci >= 2 ? { fontWeight: 700 } : {}) }}>{c}</td>))}</tr>;
        out.push(<table key={i} className={head0 === 'sl' ? 'ta-tbl items' : 'ta-tbl'}><thead>{rowOf(rows[0], 0)}</thead><tbody>{rows.slice(1).map((r, k) => rowOf(r, k + 1))}</tbody></table>);
      } else if (/^\s*>\s/.test(l)) out.push(<p key={i} className="quote">{l.replace(/^\s*>\s/, '')}</p>);
      else if (/^\s*([A-Z]\d{1,2}\.|\d+(?:\.\d+)+\.?)\s+\S/.test(l) && l.trim().length <= 110) out.push(<h3 key={i}>{l.trim()}</h3>);
      else if (/^\s*[•●▪\-*–]\s+/.test(l)) out.push(<ul key={i}><li>{l.replace(/^\s*[•●▪\-*–]\s+/, '')}</li></ul>);
      else if (/^Source:\s/.test(l.trim())) continue; // (no source lines in the document)
      else if (/^\s*(NOTE\b|!\s)/.test(l)) out.push(<div key={i} className="note">{l.replace(/^\s*!\s/, '').replace(/^\s*NOTE\s+/, '')}</div>);
      else out.push(<p key={i}>{l.trim()}</p>);
    }
    return <>{out}</>;
  };
  // A first line "Source: …" written by the reader prints small and grey
  // (hideSource: Part B shows only the criteria from the tender, without its "Source:" line — like the Word file)
  const SourceFirst = ({ text, hideSource }) => {
    const ls = String(text ?? '').split('\n');
    if (/^Source:\s/.test(ls[0])) return <Marked text={ls.slice(1).join('\n')} />; // (no source lines in the document — hideSource kept for callers)
    return <Marked text={text} />;
  };

  // No footer on the PDF pages (14 Dec 2026). The page-margin boxes (@page) stay, empty: with them Chrome leaves
  // out its own date / page title / web address on the PDF
  return (
    <div className="ta-print">
      <style>{`
        @page {
          size: A4; margin: 16mm 17mm 15mm;
          @top-left { content: ""; } @top-center { content: ""; } @top-right { content: ""; }
          @bottom-left { content: ""; } @bottom-right { content: ""; }
          @bottom-center { content: ""; }
        }
        body { background: #fff !important; }
        .ta-print { font-family: Calibri, Carlito, 'Segoe UI', Arial, sans-serif; color: #000; font-size: 10.5pt; line-height: 1.4; max-width: 760px; margin: 0 auto; padding: 24px; }
        .ta-print * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        @media print { .ta-print { padding: 0; } .ta-noprint { display: none !important; } }
        .ta-print .lh { margin-bottom: 14px; }
        .ta-print .kicker { text-align: center; color: #808080; font-size: 9pt; border-bottom: 1px solid #bfbfbf; padding-bottom: 4px; }
        .ta-print .work { text-align: center; color: #1F3864; font-size: 15pt; font-weight: 700; text-transform: uppercase; margin: 10px 0 2px; }
        .ta-print .sub { text-align: center; font-weight: 700; font-size: 11.5pt; margin: 0; }
        .ta-print .auth { text-align: center; font-weight: 700; font-size: 12pt; margin: 0; }
        .ta-print .summary { text-align: center; color: #404040; margin: 2px 0 12px; }
        .ta-print table { width: 100%; border-collapse: collapse; margin: 4px 0 8px; }
        .ta-print tr { break-inside: avoid; } .ta-print thead { display: table-header-group; }
        .ta-print table.items { table-layout: fixed; }
        .ta-print th, .ta-print td { border: 1px solid #000; padding: 6px 9px; vertical-align: top; text-align: left; }
        .ta-print table.facts th { width: 27%; background: #EEF1F7; font-weight: 700; }
        .ta-print th.hd { background: #C5D9F0; font-weight: 700; }
        .ta-print td.fill, .ta-print .fillbox { background: #FFF7E6; color: #B45309; font-style: italic; }
        .ta-print .fillbox { padding: 6px 8px; }
        .ta-print h2 { color: #1F3864; font-size: 14pt; font-weight: 700; border-bottom: 1.5px solid #1F3864; margin: 18px 0 6px; padding-bottom: 2px; break-after: avoid; break-before: page; }
        @media screen { .ta-print h2 { margin-top: 36px; padding-top: 18px; border-top: 2px dashed #c8d0dc; } }
        .ta-print h3 { color: #1F3864; font-size: 11.5pt; font-weight: 700; margin: 16px 0 8px; break-after: avoid; }
        .ta-print p { margin: 0 0 9px; line-height: 1.45; text-align: justify; }
        .ta-print ul { margin: 0 0 5px 22px; padding: 0; list-style: disc outside; }
        .ta-print ul li { display: list-item; line-height: 1.35; }
        .ta-print .src { color: #404040; font-style: italic; font-size: 9.5pt; }
        .ta-print .note { background: #FDECEA; color: #8B1A10; border-left: 4px solid #8B1A10; padding: 5px 8px; margin: 5px 0; font-weight: 700; }
        .ta-print .quote { font-style: italic; border-left: 4px solid #1F3864; padding: 2px 0 2px 12px; margin: 4px 0 8px 12px; text-align: left; }
        .ta-print table.scope td.lbl { background: #EEF1F7; font-weight: 700; }
        .ta-print table.scope td.num { background: #EEF1F7; font-weight: 700; text-align: center; width: 7%; }
        .ta-print table.scope td ul { margin: 3px 0 4px 18px; }
        .ta-print table.scope td p { margin: 0 0 5px; text-align: left; }
        .ta-print table.scope td p.more { color: #808080; font-style: italic; font-size: 9.5pt; }
        .ta-print .foot { margin-top: 16px; font-size: 8pt; color: #808080; }
      `}</style>
      <div className="ta-noprint" style={{ marginBottom: 12, padding: 10, background: '#eef7fe', borderRadius: 8, fontSize: 13 }}>
        In the print window choose <b>Save as PDF</b>. <button type="button" onClick={() => window.print()} style={{ marginLeft: 8, color: '#0a74c9', fontWeight: 600 }}>Open the print window again</button>
      </div>

      {(lh.image || lh.company) && <div className="lh"><LetterheadPreview lh={lh} /></div>}
      <div className="kicker">Tender Assessment — Scope of Work and Qualification</div>
      <div className="work">{v.name_of_work || data.source.title}</div>
      {!blank(v.subtitle) && <p className="sub">{v.subtitle}</p>}
      {!blank(v.authority_short) && <p className="auth">{v.authority_short}</p>}
      {!blank(v.summary) && <p className="summary">{v.summary}</p>}

      <table className="facts"><tbody>
        {facts.fields.filter((f) => !(f.optional && blank(v[f.key]))).map((f) => (
          <tr key={f.key}><th>{f.label}</th>{blank(v[f.key]) ? <td className="fill">Not available in the documents — fill manually</td> : <td>{lines(v[f.key]).map((l, i) => <React.Fragment key={i}>{i ? <br /> : null}{l}</React.Fragment>)}</td>}</tr>
        ))}
      </tbody></table>

      {data.sections.filter((s) => s.key !== 'title' && s.key !== 'facts').map((s) => {
        const texts = s.fields.filter((f) => f.kind === 'text');
        if (texts.length && texts.every((f) => f.optional && blank(v[f.key])) && s.fields.every((f) => f.kind === 'text' || blank(v[f.key]))) return null;
        if (s.key === 'qualification' || s.key === 'commercial') {
          // Sorted sub-parts (B1 … B6 / C1 … C6) under their own headings; the full text only when none is filled
          const legacy = s.key;
          const subs = s.fields.filter((f) => f.key !== legacy);
          const anySub = subs.some((f) => !blank(v[f.key]));
          const shown = (anySub ? subs : s.fields.filter((x) => x.key === legacy || !x.optional)).filter((f) => !(f.optional && blank(v[f.key])));
          // Same as the Word file: the basis line in bold above B1; fields sharing a number (B3) under one
          // heading; "Clause 2.2" lines and "• Clause 2.3 — …" points give the clause(s) in the heading
          const basis = shown.find((f) => f.key === 'qual_basis');
          const groups = [];
          for (const f of shown) {
            if (f.key === 'qual_basis') continue;
            const num = (f.label.match(/^([BC]\d+)\./) || [])[1] || f.key;
            const last = groups[groups.length - 1];
            if (last && last.num === num) last.fields.push(f); else groups.push({ num, title: f.label.replace(/\s+—.*$/, ''), fields: [f] });
          }
          return (
            <div key={s.key}>
              <h2>{s.title}</h2>
              {basis && <p style={{ fontWeight: 700 }}>{String(v[basis.key]).trim()}</p>}
              {groups.map((g) => {
                const clauses = [];
                const bodies = g.fields.map((f) => {
                  if (blank(v[f.key])) return '';
                  const ls = String(v[f.key]).replace(/\r/g, '').split('\n');
                  for (let k = 0; k < Math.min(2, ls.length); k++) {
                    const m = ls[k].trim().match(/^Clauses?\s+([\d.]+(?:\s*(?:to|-|–|&|and)\s*[\d.]+)?)$/i);
                    if (m) { clauses.push(m[1]); ls.splice(k, 1); break; }
                  }
                  ls.forEach((l) => { const m = l.match(/^\s*[•●▪\-*–]\s+Clause\s+([\d.]+)\s+—/); if (m) clauses.push(m[1]); });
                  return ls.join('\n');
                });
                const uniq = clauses.filter((c, i) => clauses.indexOf(c) === i);
                const shownBodies = uniq.length === 1 ? bodies.map((b) => b.replace(/^(\s*[•●▪\-*–]\s+)Clause\s+[\d.]+\s+—\s+/gm, '$1')) : bodies;
                const suffix = g.num === legacy || !uniq.length ? '' : uniq.length === 1 ? ` — Clause ${uniq[0]}` : ` — Clauses ${uniq[0]} to ${uniq[uniq.length - 1]}`;
                return (
                  <React.Fragment key={g.num}>
                    {g.num !== legacy && <h3>{g.title}{suffix}</h3>}
                    {g.fields.map((f, i) => (blank(v[f.key]) ? (g.fields.length > 1 ? null : <SourceFirst key={f.key} text="" />) : <SourceFirst key={f.key} text={shownBodies[i]} hideSource={s.key === 'qualification'} />))}
                  </React.Fragment>
                );
              })}
            </div>
          );
        }
        return (
          <div key={s.key}>
            <h2>{s.title}</h2>
            {texts.length ? texts.filter((f) => !(f.optional && blank(v[f.key]))).map((f) => {
              if (f.key === 'scope' && blank(v[f.key]) && data.scope_note) return <div key={f.key} className="fillbox">Not available in the documents — fill manually</div>;
              if (f.key === 'scope') return <ScopeTable key={f.key} text={v[f.key]} Fallback={Marked} short={false} />;
              if (f.key === 'site_conditions') {
                // like A7 in the note: "A7. Site conditions", then Item | Details, the source line above it
                const ls = String(v[f.key]).split('\n');
                const src = /^Source:\s/.test(ls[0]) ? ls.shift() : null;
                const sp = parseScope(v.scope);
                const nA = sp && sp.rows ? sp.rows.filter((r) => /^A\d/.test(r.ref)).length : 0;
                return (
                  <React.Fragment key={f.key}>
                    <h3>{nA ? `A${nA + 1}. Site conditions` : 'Site conditions'}</h3>
                    <ScopeTable text={ls.join('\n')} Fallback={Marked} short={false} />
                  </React.Fragment>
                );
              }
              return <SourceFirst key={f.key} text={v[f.key]} />;
            }) : (
              <table className="facts"><tbody>
                {s.fields.filter((f) => !(f.optional && blank(v[f.key]))).map((f) => (
                  <tr key={f.key}><th>{f.label}</th>{blank(v[f.key]) ? <td className="fill">Not available in the documents — fill manually</td> : <td>{lines(v[f.key]).map((l, i) => <React.Fragment key={i}>{i ? <br /> : null}{l}</React.Fragment>)}</td>}</tr>
                ))}
              </tbody></table>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Small entry point for the tender page header */
export function AssessmentButton({ tenderId }) {
  return (
    <Link to={`/tenders/${tenderId}/assessment`}
      className="inline-flex items-center gap-2 rounded-lg bg-brand-500 bg-brand-gradient px-3 py-1.5 text-sm font-semibold text-white shadow-md shadow-brand-500/30">
      <ClipboardCheck className="h-4 w-4" /> <span className="hidden sm:inline">Assessment</span>
    </Link>
  );
}

export { FileText as AssessmentIcon };
