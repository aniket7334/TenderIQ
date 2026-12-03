import React, { useEffect, useRef, useState } from 'react';
import api from '@/lib/api';
import { Link, useLocation } from 'react-router-dom';
import {
  Globe,
  Tags,
  Users,
  FileText,
  ClipboardList,
  Settings,
} from 'lucide-react';

// Admin tabs as stat cards (3 Dec 2026): each has its own colour, a count, and a clear "open" state
const adminNavItems = [
  { key: 'sources', href: '/admin/sources', label: 'Sources', icon: Globe, tile: 'bg-sky-100 text-sky-600' },
  { key: 'keywords', href: '/admin/keywords', label: 'Keywords', icon: Tags, tile: 'bg-emerald-100 text-emerald-600' },
  { key: 'users', href: '/admin/users', label: 'Users', icon: Users, tile: 'bg-violet-100 text-violet-600' },
  { key: 'templates', href: '/admin/templates', label: 'Templates', icon: FileText, tile: 'bg-amber-100 text-amber-600' },
  { key: 'audit', href: '/admin/audit-log', label: 'Audit Log', icon: ClipboardList, tile: 'bg-rose-100 text-rose-600' },
];

const countOf = (d) => (Array.isArray(d) ? d.length : d?.total ?? d?.items?.length ?? null);

// Counts for the tab cards, loaded once while the admin pages are open (a failed one shows "–")
function useAdminCounts() {
  const [counts, setCounts] = useState({});
  useEffect(() => {
    let alive = true;
    const load = (key, req) => req.then((r) => alive && setCounts((c) => ({ ...c, [key]: countOf(r.data) }))).catch(() => {});
    // Sources = stored sources + live regions, the same total the Sources page shows
    Promise.all([api.get('/sources'), api.get('/sources/live', { timeout: 60000 }).catch(() => ({ data: [] }))])
      .then(([st, lv]) => alive && setCounts((c) => ({ ...c, sources: (countOf(st.data) || 0) + (countOf(lv.data) || 0) })))
      .catch(() => {});
    load('keywords', api.get('/keywords'));
    load('users', api.get('/admin/users'));
    load('templates', api.get('/templates'));
    load('audit', api.get('/admin/audit-logs', { params: { page: 1, page_size: 1 } }));
    return () => { alive = false; };
  }, []);
  return counts;
}

export default function AdminLayout({ children }) {
  const pathname = useLocation().pathname;
  const activeRef = useRef(null);
  const counts = useAdminCounts();

  // On narrow screens the tab bar scrolls sideways — keep the current tab in view
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [pathname]);

  return (
    <div className="space-y-6">
      {/* Admin header */}
      <div className="flex items-center gap-3">
        <div className="rounded-lg bg-brand-500 bg-brand-gradient p-2">
          <Settings className="h-5 w-5 text-white" />
        </div>
        <div>
          <h1 className="text-xl font-bold text-gray-900 sm:text-2xl">Administration</h1>
          <p className="text-xs text-gray-500 sm:text-sm">Manage sources, keywords, users, and system settings</p>
        </div>
      </div>

      {/* Admin tabs as cards; the open one is tinted blue with an "Open" chip */}
      <nav className="scrollbar-none -mx-1 flex gap-3 overflow-x-auto px-1 pb-1 sm:grid sm:grid-cols-3 sm:overflow-visible lg:grid-cols-5">
        {adminNavItems.map((item) => {
          const isActive = pathname === item.href;
          const n = counts[item.key];
          return (
            <Link
              key={item.href}
              to={item.href}
              ref={isActive ? activeRef : undefined}
              aria-current={isActive ? 'page' : undefined}
              className={`group relative flex min-w-[11rem] shrink-0 items-center gap-3 rounded-2xl border p-4 transition-all duration-200 sm:min-w-0 ${
                isActive
                  ? 'border-brand-400 bg-brand-50 shadow-md shadow-brand-500/15 ring-1 ring-brand-300'
                  : 'border-gray-200 bg-gradient-to-r from-white to-gray-50 hover:-translate-y-0.5 hover:border-brand-200 hover:shadow-md'
              }`}
            >
              {isActive && (
                <span className="absolute right-3 top-2.5 inline-flex items-center gap-1 rounded-full bg-white/80 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-brand-600">
                  <span className="h-1.5 w-1.5 rounded-full bg-brand-500" /> Open
                </span>
              )}
              <span
                className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl transition-colors ${
                  isActive ? 'bg-brand-500 bg-brand-gradient text-white shadow-md shadow-brand-500/30' : item.tile
                }`}
              >
                <item.icon className="h-5 w-5" />
              </span>
              <span className="min-w-0">
                <span className={`block text-[11px] font-semibold uppercase tracking-[0.12em] ${isActive ? 'text-brand-600' : 'text-gray-500'}`}>
                  {item.label}
                </span>
                <span className="block text-2xl font-bold leading-tight text-gray-900">
                  {n == null ? '–' : n.toLocaleString()}
                </span>
              </span>
            </Link>
          );
        })}
      </nav>

      {/* Page content */}
      {children}
    </div>
  );
}
