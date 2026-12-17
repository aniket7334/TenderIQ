import React, { useEffect, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Plus,
  Edit,
  Trash2,
  Play,
  Power,
  PowerOff,
  History,
  Loader2,
  Globe,
  AlertTriangle,
  RefreshCw,
  X,
  CheckCircle,
  ArrowRight,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import api from '@/lib/api';
import { formatDate } from '@/lib/utils';
import useAuth from '@/hooks/useAuth';

const ADAPTER_TYPES = [
  { value: 'gem', label: 'GeM' },
  { value: 'cppp', label: 'CPPP' },
  { value: 'ireps', label: 'IREPS' },
  { value: 'generic', label: 'Generic' },
];

/* Portal a source READS from (its Base URL) → a short name. Many ports publish on CPPP, so
   several sources share eprocure.gov.in: that is where their tenders are, not a wrong link. */
const PORTAL_NAMES = {
  'eprocure.gov.in': 'CPPP',
  'etenders.gov.in': 'eTenders (CPSEs)',
  'bidplus.gem.gov.in': 'GeM',
  'mahatenders.gov.in': 'Maharashtra eTender',
  'tntenders.gov.in': 'Tamil Nadu eTender',
  'etenders.kerala.gov.in': 'Kerala eTender',
  'tendersodisha.gov.in': 'Odisha eProcurement',
  'kppp.karnataka.gov.in': 'Karnataka KPPP',
  'tender.apeprocurement.gov.in': 'AP eProcurement',
};
const hostOf = (u) => { try { return new URL(u).host.replace(/^www\./, ''); } catch { return ''; } };

function SourceLinks({ source }) {
  const cfg = source.config && typeof source.config === 'object' ? source.config : {};
  const readHost = hostOf(source.base_url);
  const siteHost = hostOf(cfg.website);
  const portal = PORTAL_NAMES[readHost];
  const ownSite = siteHost && readHost && (siteHost === readHost || siteHost.endsWith(`.${readHost}`) || readHost.endsWith(`.${siteHost}`));
  if (!siteHost && !readHost) return null;
  return (
    <span className="mt-0.5 block text-xs font-normal leading-relaxed text-gray-500">
      {siteHost && (
        <>
          <a href={cfg.website} target="_blank" rel="noopener noreferrer" className="text-brand-700 hover:underline"
            title={cfg.website_unreachable ? `Official website — ${cfg.website_unreachable}` : 'Official website'}>
            {siteHost}
          </a>
          {cfg.website_unreachable && <span className="text-amber-600" title={cfg.website_unreachable}> (not found)</span>}
          {cfg.tenders_page && (
            <>
              {' · '}
              <a href={cfg.tenders_page} target="_blank" rel="noopener noreferrer" className="text-brand-700 hover:underline">tenders</a>
            </>
          )}
        </>
      )}
      {readHost && !ownSite && (
        <span className="block" title={source.base_url}>
          reads from {portal ? `${portal} (${readHost})` : readHost}
        </span>
      )}
    </span>
  );
}

/**
 * OCR for scanned tender PDFs: an admin turns it on or off here (no deploy needed). Off by default on Render's free
 * server, where it is slow and heavy for 512 MB; shows the server's memory now so the test can be watched.
 */
function OcrSwitch({ onToast }) {
  const [state, setState] = useState(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState('');
  const load = useCallback(() => {
    api.get('/sources/ocr').then(({ data }) => { setState(data); setFailed(''); }).catch(() => setFailed('Could not read the OCR setting.'));
  }, []);
  useEffect(() => { load(); const t = setInterval(load, 30000); return () => clearInterval(t); }, [load]);
  const toggle = async () => {
    if (!state) return;
    setSaving(true);
    try {
      const { data } = await api.put('/sources/ocr', { enabled: !state.enabled });
      setState(data);
      onToast?.(`OCR for scanned PDFs switched ${data.enabled ? 'on' : 'off'}`);
    } catch (e) {
      setFailed(e?.response?.data?.detail || 'Could not change the OCR setting.');
    } finally { setSaving(false); }
  };
  if (!state && !failed) return null;
  const on = !!state?.enabled;
  const mem = state?.memory_mb;
  const limit = state?.memory_limit_mb;
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-gray-200 bg-white px-5 py-4 shadow-sm sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-sm font-semibold text-gray-900">
          OCR for scanned PDFs{' '}
          <span className={`ml-1 rounded-md px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${on ? 'bg-green-50 text-green-700 ring-green-200' : 'bg-gray-50 text-gray-600 ring-gray-200'}`}>{on ? 'On' : 'Off'}</span>
        </p>
        <p className="mt-1 text-xs text-gray-500">
          Reads tender PDFs that are scans (pictures of pages) so their scope and details appear in the Assessment. Slow and
          memory-heavy on a small server{state && !state.default_on_this_server ? ' — off by default here' : ''}.
          {state?.ocr_pauses_above_mb ? ` It pauses by itself while the server uses more than ${state.ocr_pauses_above_mb} MB.` : ''}
        </p>
        {state && (
          <p className="mt-1 text-xs text-gray-400">
            Server memory now: {mem} MB{limit ? ` of ${limit} MB` : ''}
            {state.updated_at ? ` · last changed ${formatDate(state.updated_at)}${state.updated_by_name ? ` by ${state.updated_by_name}` : ''}` : ''}
          </p>
        )}
        {failed && <p className="mt-1 text-xs text-red-600">{failed}</p>}
      </div>
      {state && (
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="OCR for scanned PDFs"
          disabled={saving}
          onClick={toggle}
          className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-blue-300 disabled:opacity-60 ${on ? 'bg-green-500' : 'bg-gray-300'}`}
        >
          <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${on ? 'translate-x-5' : 'translate-x-0.5'}`} />
        </button>
      )}
    </div>
  );
}

export default function SourcesPage() {
  const navigate = useNavigate();
  const { user, isLoading: authLoading } = useAuth();
  const [sources, setSources] = useState([]);
  // Live sources (TED for Europe) aren't in the database; they're listed in the same table
  const [liveSources, setLiveSources] = useState([]);
  const [checkingLive, setCheckingLive] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Form modal
  const [showModal, setShowModal] = useState(false);
  const [editingSource, setEditingSource] = useState(null);
  const [formData, setFormData] = useState({
    name: '',
    adapter_type: 'generic',
    base_url: '',
    config: '{}',
    scrape_interval_minutes: 60,
    is_active: true,
  });
  const [saving, setSaving] = useState(false);

  // Scrape history modal
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [historySource, setHistorySource] = useState(null);
  const [scrapeRuns, setScrapeRuns] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // Toast
  const [toast, setToast] = useState(null);

  const isAdmin = user?.role === 'admin' || authLoading;

  const fetchSources = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const [res, live] = await Promise.all([
        api.get('/sources'),
        api.get('/sources/live', { timeout: 60000 }).catch(() => null),
      ]);
      setSources(res.data.items || res.data || []);
      setLiveSources(live?.data?.items || []);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load sources';
      setError(message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSources();
  }, [fetchSources]);

  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(null), 3000);
      return () => clearTimeout(timer);
    }
  }, [toast]);

  const openAddModal = () => {
    setEditingSource(null);
    setFormData({ name: '', adapter_type: 'generic', base_url: '', config: '{}', scrape_interval_minutes: 60, is_active: true });
    setShowModal(true);
  };

  const openEditModal = (source) => {
    setEditingSource(source);
    setFormData({
      name: source.name,
      adapter_type: source.adapter_type || 'generic',
      base_url: source.base_url || '',
      config: source.config ? JSON.stringify(source.config, null, 2) : '{}',
      scrape_interval_minutes: source.scrape_interval_minutes || 60,
      is_active: source.is_active,
    });
    setShowModal(true);
  };

  const handleSave = async () => {
    try {
      setSaving(true);
      let parsedConfig = {};
      try {
        parsedConfig = JSON.parse(formData.config);
      } catch {
        setToast('Invalid JSON in config field');
        setSaving(false);
        return;
      }

      const payload = {
        name: formData.name,
        adapter_type: formData.adapter_type,
        base_url: formData.base_url,
        config: parsedConfig,
        scrape_interval_minutes: formData.scrape_interval_minutes,
        is_active: formData.is_active,
      };

      if (editingSource) {
        await api.patch(`/sources/${editingSource.id}`, payload);
        setToast('Source updated successfully');
      } else {
        await api.post('/sources', payload);
        setToast('Source created successfully');
      }
      setShowModal(false);
      fetchSources();
    } catch {
      // handled by interceptor
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (source) => {
    try {
      await api.patch(`/sources/${source.id}`, { is_active: !source.is_active });
      setSources((prev) => prev.map((s) => s.id === source.id ? { ...s, is_active: !s.is_active } : s));
      setToast(`Source ${source.is_active ? 'deactivated' : 'activated'}`);
    } catch {
      // handled by interceptor
    }
  };

  const handleTriggerScrape = async (source) => {
    try {
      await api.post(`/sources/${source.id}/scrape`);
      setToast(`Scrape task queued for "${source.name}"`);
    } catch {
      // handled by interceptor
    }
  };

  const handleDelete = async (source) => {
    if (!confirm(`Delete source "${source.name}"?`)) return;
    try {
      await api.post(`/sources/${source.id}/delete`);
      setSources((prev) => prev.filter((s) => s.id !== source.id));
      setToast('Source deleted');
    } catch {
      // handled by interceptor
    }
  };

  const openHistoryModal = async (source) => {
    setHistorySource(source);
    setShowHistoryModal(true);
    setLoadingHistory(true);
    try {
      const res = await api.get(`/sources/${source.id}/runs`);
      setScrapeRuns(res.data.items || res.data || []);
    } catch {
      setScrapeRuns([]);
    } finally {
      setLoadingHistory(false);
    }
  };

  /* ---- Live sources (TED, Find a Tender, World Bank): same three buttons as the others ---- */
  const replaceLive = (info) => setLiveSources((prev) => prev.map((s) => (s.id === info.id ? info : s)));

  // ▶ Sync now — refresh this source immediately (like "Trigger Scrape")
  const handleSyncLive = async (row) => {
    try {
      setCheckingLive(row.live_id);
      const { data } = await api.post(`/sources/live/${row.live_id}/sync`, null, { timeout: 120000 });
      replaceLive(data);
      setToast(data.status === 'online'
        ? `${data.short_name} synced — ${(data.open_tenders ?? 0).toLocaleString()} open tenders`
        : `${data.short_name} is ${data.status === 'loading' ? 'still loading' : data.status === 'inactive' ? 'deactivated' : 'not answering'} — try again shortly`);
    } catch {
      // handled by interceptor
    } finally {
      setCheckingLive(false);
    }
  };

  // Deactivate / Activate
  const handleToggleLive = async (row) => {
    try {
      const { data } = await api.patch(`/sources/live/${row.live_id}`, { is_active: !row.is_active }, { timeout: 60000 });
      replaceLive(data);
      setToast(`${row.name} ${row.is_active ? 'deactivated — it no longer syncs or shows in Tenders' : 'activated'}`);
    } catch {
      // handled by interceptor
    }
  };

  // Edit (sync interval + on/off)
  const [liveEdit, setLiveEdit] = useState(null);
  const openLiveEdit = (row) => {
    const s = liveSources.find((x) => x.id === row.live_id);
    setLiveEdit({ ...s, form_active: s.is_active, form_minutes: String(s.sync_minutes || '') });
  };
  const saveLiveEdit = async () => {
    try {
      setSaving(true);
      const { data } = await api.patch(`/sources/live/${liveEdit.id}`, {
        is_active: liveEdit.form_active,
        sync_minutes: liveEdit.form_minutes === '' ? null : Number(liveEdit.form_minutes),
      }, { timeout: 60000 });
      replaceLive(data);
      setLiveEdit(null);
      setToast(`${data.short_name} updated — syncs every ${data.sync_minutes} minutes${data.is_active ? '' : ' (deactivated)'}`);
    } catch {
      // handled by interceptor
    } finally {
      setSaving(false);
    }
  };

  // Live sources (TED, Find a Tender) shown as normal rows: name, adapter, URL, status, last checked, success rate
  const rows = [
    ...sources,
    ...liveSources.map((s) => ({
      id: `live-${s.id}`,
      live: true,
      live_id: s.id,
      name: s.short_name,
      adapter_type: s.adapter,
      base_url: s.website,
      region_label: s.region_label,
      open_path: s.open_path,
      is_active: s.is_active !== false,
      sync_minutes: s.sync_minutes,
      status: s.status,
      last_scraped_at: s.last_ok_at,
      success_rate: s.success_rate,
      open_tenders: s.open_tenders,
    })),
  ];

  const getStatusBadge = (source) => {
    if (source.live) {
      if (!source.is_active) return <Badge variant="default">Inactive</Badge>;
      if (source.status === 'online') return <Badge variant="success">Active</Badge>;
      return <Badge variant="default">{source.status === 'busy' ? 'Busy' : source.status === 'loading' ? 'Loading' : 'Unreachable'}</Badge>;
    }
    if (!source.is_active) return <Badge variant="default">Inactive</Badge>;
    // Read fine, but the portal has stopped adding tenders to its list (CPPP via GeM): not "Not working"
    if (source.health?.stale) {
      return (
        <span title={`This source ${source.health.reason}. Detail: ${source.health.error || '-'}`} className="inline-flex flex-col items-start gap-0.5">
          <Badge variant="warning">Not updated</Badge>
          {source.health.label && <span className="text-[11px] leading-tight text-yellow-800">{source.health.label}</span>}
        </span>
      );
    }
    // Failed several runs in a row (admins got an alert): say what's wrong on hover
    if (source.health?.failing) {
      return (
        <span title={`This source ${source.health.reason}. Detail: ${source.health.error || '-'}`} className="inline-flex flex-col items-start gap-0.5">
          <Badge variant="danger">Not working</Badge>
          {source.health.label && <span className="text-[11px] leading-tight text-red-700">{source.health.label}</span>}
        </span>
      );
    }
    if (source.status === 'error') return <Badge variant="danger">Error</Badge>;
    return <Badge variant="success">Active</Badge>;
  };

  if (!isAdmin) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3">
        <AlertTriangle className="h-10 w-10 text-amber-500" />
        <p className="text-lg font-medium text-gray-900">Access Denied</p>
        <p className="text-sm text-gray-500">You need admin privileges to access this page.</p>
        <Button onClick={() => navigate('/dashboard')} variant="outline" size="sm">Go to Dashboard</Button>
      </div>
    );
  }

  return (
    <>
      <div className="space-y-4">
        {/* Toast */}
        {toast && (
          <div className="fixed right-4 top-20 z-50 flex items-center gap-2 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800 shadow-lg">
            <CheckCircle className="h-4 w-4" />
            {toast}
            <button onClick={() => setToast(null)} className="ml-2 text-green-600 hover:text-green-800">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Header */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-gray-900 sm:text-2xl">Source Management</h1>
            <p className="mt-1 text-sm text-gray-500">{rows.length} sources configured</p>
          </div>
          <Button onClick={openAddModal} variant="primary" size="md" className="self-start sm:self-auto">
            <Plus className="h-4 w-4" />
            Add Source
          </Button>
        </div>

        {/* OCR for scanned PDFs: on / off (17 Dec 2026) */}
        <OcrSwitch onToast={setToast} />

        {/* Data table */}
        <div className="rounded-xl border border-gray-200 bg-white shadow-sm">
          {loading ? (
            <div className="flex items-center justify-center py-20">
              <Loader2 className="h-8 w-8 animate-spin text-blue-600" />
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <AlertTriangle className="mb-3 h-10 w-10 text-red-500" />
              <p className="text-sm text-gray-600">{error}</p>
              <Button onClick={fetchSources} variant="outline" size="sm" className="mt-3">
                <RefreshCw className="h-4 w-4" />
                Retry
              </Button>
            </div>
          ) : rows.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <Globe className="mb-3 h-10 w-10 text-gray-300" />
              <p className="text-sm font-medium text-gray-600">No sources configured</p>
              <p className="mt-1 text-sm text-gray-400">Add a source to start scraping tenders</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-gray-100 bg-gray-50">
                    <th className="px-3 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500 sm:px-6">Name</th>
                    <th className="hidden sm:table-cell px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500">Adapter</th>
                    {/* Columns appear only when the content area (screen minus the sidebar) has room */}
                    <th className="hidden 2xl:table-cell px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500">Base URL</th>
                    <th className="px-2 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500 sm:px-6">Status</th>
                    <th className="hidden xl:table-cell px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500">Last Scraped</th>
                    <th className="hidden 2xl:table-cell px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500">Success Rate</th>
                    {/* Pinned to the right edge: the buttons stay visible even if the table scrolls */}
                    <th className="sticky right-0 bg-gray-50 px-4 py-3 text-right text-xs font-medium uppercase tracking-wider text-gray-500 sm:px-6">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {rows.map((source) => (
                    <tr key={source.id} className="group hover:bg-gray-50/50 transition-colors">
                      <td className="min-w-[110px] px-3 py-4 text-sm font-medium text-gray-900 sm:min-w-[150px] sm:px-6">
                        <span className="line-clamp-2">{source.name}</span>
                        {!source.live && <SourceLinks source={source} />}
                        {source.live && (
                          <span className="block text-xs font-normal text-gray-500">
                            {source.region_label} · live, not stored{source.open_tenders != null ? ` · ${source.open_tenders.toLocaleString()} open` : ''}
                          </span>
                        )}
                      </td>
                      <td className="hidden sm:table-cell whitespace-nowrap px-6 py-4 text-sm text-gray-600">
                        <Badge variant="info">{source.adapter_type?.toUpperCase() || 'N/A'}</Badge>
                      </td>
                      <td className="hidden 2xl:table-cell max-w-xs truncate px-6 py-4 text-sm text-gray-600 font-mono">
                        {source.base_url || '-'}
                      </td>
                      <td className="whitespace-nowrap px-2 py-4 sm:px-6">{getStatusBadge(source)}</td>
                      <td className="hidden xl:table-cell whitespace-nowrap px-6 py-4 text-sm text-gray-600">
                        {source.last_scraped_at ? formatDate(source.last_scraped_at) : 'Never'}
                      </td>
                      <td className="hidden 2xl:table-cell whitespace-nowrap px-6 py-4 text-sm text-gray-600">
                        {source.success_rate != null ? `${Math.round(source.success_rate)}%` : '-'}
                      </td>
                      <td className="sticky right-0 whitespace-nowrap bg-white px-2 py-4 text-right group-hover:bg-gray-50 sm:px-6">
                        {source.live ? (
                        <div className="flex items-center justify-end gap-1">
                          <button onClick={() => openLiveEdit(source)} title="Edit" className="rounded-lg p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-600">
                            <Edit className="h-4 w-4" />
                          </button>
                          <button onClick={() => handleToggleLive(source)} title={source.is_active ? 'Deactivate' : 'Activate'} className="hidden sm:inline-flex rounded-lg p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-600">
                            {source.is_active ? <PowerOff className="h-4 w-4" /> : <Power className="h-4 w-4" />}
                          </button>
                          <button
                            onClick={() => handleSyncLive(source)}
                            disabled={!source.is_active || checkingLive === source.live_id}
                            title="Sync now"
                            className="rounded-lg p-2 text-gray-400 hover:bg-green-50 hover:text-green-600 disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            {checkingLive === source.live_id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                          </button>
                          <button
                            onClick={() => navigate(source.open_path)}
                            title={`Open ${source.region_label} tenders`}
                            className="rounded-lg p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-600"
                          >
                            <ArrowRight className="h-4 w-4" />
                          </button>
                        </div>
                        ) : (
                        <div className="flex items-center justify-end gap-1">
                          <button onClick={() => openEditModal(source)} title="Edit" className="rounded-lg p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-600">
                            <Edit className="h-4 w-4" />
                          </button>
                          <button onClick={() => handleToggleActive(source)} title={source.is_active ? 'Deactivate' : 'Activate'} className="hidden sm:inline-flex rounded-lg p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-600">
                            {source.is_active ? <PowerOff className="h-4 w-4" /> : <Power className="h-4 w-4" />}
                          </button>
                          <button
                            onClick={() => handleTriggerScrape(source)}
                            title="Trigger Scrape"
                            disabled={!source.is_active}
                            className="rounded-lg p-2 text-gray-400 hover:bg-green-50 hover:text-green-600 disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            <Play className="h-4 w-4" />
                          </button>
                          <button onClick={() => openHistoryModal(source)} title="View Scrape History" className="hidden sm:inline-flex rounded-lg p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-600">
                            <History className="h-4 w-4" />
                          </button>
                          <button onClick={() => handleDelete(source)} title="Delete" className="rounded-lg p-2 text-gray-400 hover:bg-red-50 hover:text-red-500">
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Add/Edit Source Modal */}
      <Modal isOpen={showModal} onClose={() => setShowModal(false)} title={editingSource ? 'Edit Source' : 'Add Source'} size="lg">
        <div className="space-y-4">
          <div>
            <label className="mb-1.5 block text-sm font-medium text-gray-700">Name *</label>
            <Input value={formData.name} onChange={(e) => setFormData({ ...formData, name: e.target.value })} placeholder="Source name" />
          </div>
          <div>
            <label className="mb-1.5 block text-sm font-medium text-gray-700">Adapter Type *</label>
            <select
              value={formData.adapter_type}
              onChange={(e) => setFormData({ ...formData, adapter_type: e.target.value })}
              className="block w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
            >
              {ADAPTER_TYPES.map((t) => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1.5 block text-sm font-medium text-gray-700">Base URL *</label>
            <Input value={formData.base_url} onChange={(e) => setFormData({ ...formData, base_url: e.target.value })} placeholder="https://..." />
          </div>
          <div>
            <label className="mb-1.5 block text-sm font-medium text-gray-700">Config (JSON)</label>
            <textarea
              value={formData.config}
              onChange={(e) => setFormData({ ...formData, config: e.target.value })}
              rows={4}
              className="block w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-mono focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-sm font-medium text-gray-700">Scrape Interval (minutes)</label>
            <Input
              type="number"
              value={String(formData.scrape_interval_minutes)}
              onChange={(e) => setFormData({ ...formData, scrape_interval_minutes: Number(e.target.value) })}
              min={5}
            />
          </div>
          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="is_active"
              checked={formData.is_active}
              onChange={(e) => setFormData({ ...formData, is_active: e.target.checked })}
              className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
            />
            <label htmlFor="is_active" className="text-sm font-medium text-gray-700">Active</label>
          </div>
          <div className="flex justify-end gap-3 pt-2">
            <Button variant="outline" onClick={() => setShowModal(false)}>Cancel</Button>
            <Button onClick={handleSave} loading={saving} disabled={!formData.name || !formData.base_url}>
              {editingSource ? 'Update' : 'Create'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Edit Live Source Modal (TED, Find a Tender, World Bank) */}
      <Modal isOpen={!!liveEdit} onClose={() => setLiveEdit(null)} title={`Edit Source - ${liveEdit?.short_name || ''}`} size="lg">
        {liveEdit && (
          <div className="space-y-4">
            <div className="rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-600">
              Live source — tenders are read from {liveEdit.name} when needed and are <span className="font-medium text-gray-900">not stored</span>.
              Only these settings are saved.
            </div>
            <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs text-gray-500">Name</dt>
                <dd className="mt-0.5 text-gray-900">{liveEdit.name}</dd>
              </div>
              <div>
                <dt className="text-xs text-gray-500">Region in Tenders</dt>
                <dd className="mt-0.5 text-gray-900">{liveEdit.region_label}</dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-xs text-gray-500">Website</dt>
                <dd className="mt-0.5 break-all font-mono text-xs text-gray-700">{liveEdit.website}</dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-xs text-gray-500">Coverage</dt>
                <dd className="mt-0.5 text-gray-900">{liveEdit.coverage}</dd>
              </div>
            </dl>
            <div>
              <label className="mb-1.5 block text-sm font-medium text-gray-700">Sync Interval (minutes)</label>
              <Input
                type="number"
                min={2}
                max={60}
                value={liveEdit.form_minutes}
                placeholder={String(liveEdit.default_sync_minutes || 5)}
                onChange={(e) => setLiveEdit({ ...liveEdit, form_minutes: e.target.value })}
              />
              <p className="mt-1 text-xs text-gray-500">
                2–60 minutes. Empty = default ({liveEdit.default_sync_minutes || 5}). Below 5 minutes the source may rate-limit TenderIQ.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="live_is_active"
                checked={liveEdit.form_active}
                onChange={(e) => setLiveEdit({ ...liveEdit, form_active: e.target.checked })}
                className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
              />
              <label htmlFor="live_is_active" className="text-sm font-medium text-gray-700">
                Active <span className="font-normal text-gray-500">(off = stops syncing and hides this region in Tenders)</span>
              </label>
            </div>
            <div className="flex justify-end gap-3 pt-2">
              <Button variant="outline" onClick={() => setLiveEdit(null)}>Cancel</Button>
              <Button onClick={saveLiveEdit} loading={saving}>Update</Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Scrape History Modal */}
      <Modal isOpen={showHistoryModal} onClose={() => setShowHistoryModal(false)} title={`Scrape History - ${historySource?.name}`} size="lg">
        {loadingHistory ? (
          <div className="flex items-center justify-center py-10">
            <Loader2 className="h-6 w-6 animate-spin text-blue-600" />
          </div>
        ) : scrapeRuns.length === 0 ? (
          <div className="py-10 text-center text-sm text-gray-500">No scrape history found</div>
        ) : (
          <div className="max-h-96 overflow-auto">
            <table className="w-full min-w-[500px]">
              <thead>
                <tr className="border-b border-gray-100 bg-gray-50/50">
                  <th className="px-4 py-2 text-left text-xs font-medium text-gray-500">Status</th>
                  <th className="px-4 py-2 text-left text-xs font-medium text-gray-500">Started</th>
                  <th className="px-4 py-2 text-left text-xs font-medium text-gray-500">Found</th>
                  <th className="px-4 py-2 text-left text-xs font-medium text-gray-500">New</th>
                  <th className="px-4 py-2 text-left text-xs font-medium text-gray-500">Error</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {scrapeRuns.map((run) => (
                  <tr key={run.id}>
                    <td className="px-4 py-2">
                      <Badge variant={run.status === 'completed' ? 'success' : run.status === 'failed' ? 'danger' : 'warning'}>
                        {run.status}
                      </Badge>
                    </td>
                    <td className="px-4 py-2 text-xs text-gray-600">{run.started_at ? formatDate(run.started_at) : '-'}</td>
                    <td className="px-4 py-2 text-sm text-gray-600">{run.tenders_found}</td>
                    <td className="px-4 py-2 text-sm text-gray-600">{run.tenders_new}</td>
                    <td className="max-w-xs truncate px-4 py-2 text-xs text-red-500">{run.error_log || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Modal>
    </>
  );
}
