import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { clsx } from 'clsx';
import toast from 'react-hot-toast';
import { AlertTriangle, ArrowLeft, CheckCircle2, ClipboardCheck, ExternalLink, FileDown, FileSearch, FileText, Loader2, Printer, RefreshCw, RotateCcw, Save, Sparkles } from 'lucide-react';
import api from '@/lib/api';
import useAuth, { canEditTenders } from '@/hooks/useAuth';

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

  useEffect(() => { if (data) { setValues(data.values); setDirty(false); } }, [data]);

  // Section D: the scope of work read word for word from the tender's own PDF (5 Dec 2026).
  // Read once in the background when the sheet opens; it fills the field only when that still holds
  // the automatic text (never over something typed).
  const [scope, setScope] = useState({ source: undefined, auto: undefined, reading: false });
  useEffect(() => { if (data) setScope((p) => ({ ...p, source: data.scope_source })); }, [data]);

  const autoOf = useMemo(() => {
    const m = {};
    for (const s of data?.sections || []) for (const f of s.fields) m[f.key] = f.auto;
    if (scope.auto !== undefined) m.scope = scope.auto;
    return m;
  }, [data, scope.auto]);

  const readScope = useCallback(async (force) => {
    setScope((p) => ({ ...p, reading: true }));
    try {
      const { data: r } = await api.post(`/tenders/${id}/assessment/scope`, { force }, { timeout: 180000 });
      const newAuto = r.sections.find((x) => x.key === 'scope')?.fields[0]?.auto ?? null;
      setScope({ source: r.scope_source, auto: newAuto, reading: false });
      if (r.scope_source?.status === 'found') {
        setValues((prev) => {
          const cur = String(prev.scope || '');
          const oldAuto = String(autoOf.scope || '');
          if (cur.trim() && cur !== oldAuto) return prev; // typed by someone: keep it (↺ offers the PDF text)
          if (cur === newAuto) return prev;
          if (data?.exists) setDirty(true);
          return { ...prev, scope: newAuto };
        });
        if (force) toast.success('Scope of work read again from the tender PDF', { id: 'scope' });
      } else if (force) {
        toast('No readable scope section in the tender PDFs', { icon: 'ℹ️', id: 'scope' });
      }
    } catch (e) {
      setScope((p) => ({ ...p, reading: false, source: p.source ?? { status: 'unreachable' } }));
      if (force) toast.error(e?.response?.data?.detail || 'Could not read the tender documents', { id: 'scope' });
    }
  }, [id, autoOf.scope, data?.exists]);

  // First visit: read the PDFs (cached on the server afterwards)
  useEffect(() => {
    if (data && data.scope_source === null && scope.source === null && !scope.reading) readScope(false);
  }, [data, scope.source, scope.reading, readScope]);

  const counts = useMemo(() => {
    let filled = 0, total = 0;
    for (const s of data?.sections || []) for (const f of s.fields) { total += 1; if (String(values[f.key] || '').trim()) filled += 1; }
    return { filled, total };
  }, [data, values]);

  const set = (k, v) => { setValues((p) => ({ ...p, [k]: v })); setDirty(true); };

  const save = async (status) => {
    try {
      setSaving(true);
      const { data: d } = await api.put(`/tenders/${id}/assessment`, { values, status });
      setData(d);
      toast.success(status === 'final' ? 'Saved and marked final — find it in Tender Notes' : 'Saved — find it in Tender Notes', { id: 'assessment' });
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
        </div>
      </div>

      {/* company name (top of the Word / PDF) */}
      <div className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-gray-600">Company name (top of the Word / PDF)</span>
            <input disabled={!canEdit} value={values.company || ''} onChange={(e) => set('company', e.target.value)} placeholder="Your company name"
              className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-100 disabled:bg-gray-50" />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-gray-600">Prepared on</span>
            <input disabled={!canEdit} value={values.prepared_on || ''} onChange={(e) => set('prepared_on', e.target.value)}
              className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-100 disabled:bg-gray-50" />
          </label>
        </div>
      </div>

      {data.sections.map((s) => (
        <section key={s.key} className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
          <header className="bg-brand-500 bg-gradient-to-r from-brand-600 to-brand-400 px-4 py-2.5 text-sm font-semibold text-white">{s.title}</header>
          <div className="divide-y divide-gray-100">
            {s.fields.map((f) => {
              const v = values[f.key] ?? '';
              const empty = !String(v).trim();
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
                    <input disabled={!canEdit} value={v} onChange={(e) => set(f.key, e.target.value)} placeholder="To be filled"
                      className={clsx('w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-100 disabled:text-gray-700',
                        empty ? 'border-amber-200 bg-amber-50/70 placeholder:italic placeholder:text-amber-600' : 'border-gray-200 bg-white focus:border-brand-400')} />
                  ) : (
                    <textarea disabled={!canEdit} value={v} onChange={(e) => set(f.key, e.target.value)} rows={f.key === 'scope' ? 14 : big ? 8 : 2}
                      placeholder={big ? (f.key === 'scope' ? 'To be filled — detailed scope (manpower, shifts, equipment, site) from the buyer’s scope of work' : 'To be filled — turnover, years and value of similar work, other conditions from the tender') : 'To be filled'}
                      className={clsx('w-full rounded-lg border px-3 py-2 text-sm leading-relaxed focus:outline-none focus:ring-2 focus:ring-brand-100 disabled:text-gray-700',
                        empty ? 'border-amber-200 bg-amber-50/70 placeholder:italic placeholder:text-amber-600' : 'border-gray-200 bg-white focus:border-brand-400')} />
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
    text = 'Reading the tender’s PDFs for the scope of work…';
  } else if (s.status === 'found') {
    tone = 'border-emerald-100 bg-emerald-50/60 text-emerald-800';
    icon = <CheckCircle2 className="h-3.5 w-3.5" />;
    text = <>Word for word from the tender’s <b>“{s.file_name}”</b> PDF{s.heading ? <> — section “{s.heading}”</> : null}{s.truncated ? '; the full scope continues in that file' : ''}.</>;
  } else if (s.status === 'scanned') {
    tone = 'border-amber-200 bg-amber-50/70 text-amber-800';
    icon = <AlertTriangle className="h-3.5 w-3.5" />;
    text = <>The tender’s <b>“{s.file_name}”</b> PDF is a scanned picture{s.pages ? ` (${s.pages} pages)` : ''}, so its text can’t be read. Open it and type the scope here.</>;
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

export function TenderAssessmentPrint() {
  const { id } = useParams();
  const { data, error } = useAssessment(id);
  useEffect(() => {
    if (!data) return undefined;
    document.title = `Tender_Assessment_${(data.source.reference_no || data.sheet_no).replace(/[^\w.-]+/g, '-')}`;
    const t = setTimeout(() => window.print(), 600);
    return () => clearTimeout(t);
  }, [data]);

  if (error) return <p style={{ padding: 24 }}>{error}</p>;
  if (!data) return <p style={{ padding: 24, color: '#6b7686' }}>Preparing the sheet…</p>;
  const v = data.values;
  const blank = (x) => !String(x ?? '').trim();
  const lines = (x) => String(x).split('\n');

  return (
    <div className="ta-print">
      <style>{`
        @page { size: A4; margin: 16mm 14mm; }
        body { background: #fff !important; }
        .ta-print { font-family: 'Work Sans', Arial, sans-serif; color: #161b23; font-size: 10.5pt; max-width: 800px; margin: 0 auto; padding: 24px; }
        @media print { .ta-print { padding: 0; } .ta-noprint { display: none !important; } }
        .ta-head { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 3px solid #168de4; padding-bottom: 8px; }
        .ta-brand { font-size: 9pt; color: #6b7686; text-transform: uppercase; letter-spacing: .12em; font-weight: 600; }
        .ta-print h1 { margin: 2px 0 0; font-size: 19pt; color: #0a74c9 !important; background: none !important; -webkit-text-fill-color: #0a74c9; }
        .ta-meta { text-align: right; font-size: 8.5pt; color: #515b69; line-height: 1.5; }
        .ta-work { margin: 12px 0 4px; font-size: 11pt; font-weight: 600; }
        .ta-print h2 { font-size: 11pt; color: #fff; background: #0a74c9; background-image: linear-gradient(90deg,#0a74c9,#43a6ee); padding: 5px 9px; margin: 14px 0 0; border-radius: 4px 4px 0 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        .ta-print table { width: 100%; border-collapse: collapse; }
        .ta-print th, .ta-print td { border: 1px solid #cdd5df; padding: 5px 8px; vertical-align: top; text-align: left; }
        .ta-print th { width: 34%; background: #eef7fe; font-weight: 600; color: #0b5ea3; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        .ta-print td.fill, .ta-print .fillbox { background: #fff7e6; color: #b45309; font-style: italic; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        .ta-box { border: 1px solid #cdd5df; border-top: 0; padding: 7px 10px; }
        .ta-box p { margin: 3px 0; } .ta-box ul { margin: 2px 0 4px 18px; padding: 0; }
        .fillbox { border: 1px dashed #f5c26b; padding: 6px 8px; border-radius: 4px; }
        .ta-foot { margin-top: 14px; font-size: 8pt; color: #98a3b3; border-top: 1px solid #e1e7ee; padding-top: 6px; }
      `}</style>
      <div className="ta-noprint" style={{ marginBottom: 12, padding: 10, background: '#eef7fe', borderRadius: 8, fontSize: 13 }}>
        In the print window choose <b>Save as PDF</b>. <button type="button" onClick={() => window.print()} style={{ marginLeft: 8, color: '#0a74c9', fontWeight: 600 }}>Open the print window again</button>
      </div>
      <div className="ta-head">
        <div><div className="ta-brand">{v.company || 'Your Company Name'}</div><h1>Tender Assessment Sheet</h1></div>
        <div className="ta-meta">Sheet no. <b>{data.sheet_no}</b>{data.status === 'final' ? ' · FINAL' : ''}<br />Prepared on {v.prepared_on}<br />Made with TenderIQ</div>
      </div>
      <div className="ta-work">{v.name_of_work || data.source.title}</div>
      {data.sections.map((s) => (
        <div key={s.key} style={{ breakInside: 'avoid' }}>
          <h2>{s.title}</h2>
          {s.fields.length === 1 && s.fields[0].kind === 'text' ? (
            <div className="ta-box">
              {blank(v[s.fields[0].key]) ? <div className="fillbox">To be filled</div> : (() => {
                const ls = lines(v[s.fields[0].key]);
                return ls.map((l, i) => (/^\s*[•\-*]\s+/.test(l) ? <ul key={i}><li>{l.replace(/^\s*[•\-*]\s+/, '')}</li></ul> : <p key={i}>{l}</p>));
              })()}
            </div>
          ) : (
            <table><tbody>
              {s.fields.map((f) => (
                <tr key={f.key}><th>{f.label}</th>{blank(v[f.key]) ? <td className="fill">To be filled</td> : <td>{lines(v[f.key]).map((l, i) => <React.Fragment key={i}>{i ? <br /> : null}{l}</React.Fragment>)}</td>}</tr>
              ))}
            </tbody></table>
          )}
        </div>
      ))}
      <div className="ta-foot">Source: {data.source.name} · {data.source.reference_no}. Check every value against the official tender documents before bidding.</div>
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
