import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { clsx } from 'clsx';
import useAlertNotifications from '@/hooks/useAlertNotifications';
import SystemAlertPopup from '@/components/admin/system-alert-popup';
import { DeadlineAlertPopup } from '@/components/deadline-alert';
import SearchSuggest from './search-suggest';
import SidebarScroll from '@/components/layout/sidebar-scroll';
import useAuth from '@/hooks/useAuth';
import { Link } from 'react-router-dom';
import { Files,
  LayoutDashboard,
  Briefcase,
  FileText,
  Bell,
  Globe,
  FileCode,
  Users,
  Shield,
  ChevronLeft,
  ChevronRight,
  LogOut,
  Menu,
  X,
  Search,
  User,
  Settings,
  HelpCircle,
  KeyRound,
  LifeBuoy,
  Star,
} from 'lucide-react';

/* ------------------------------------------------------------------ */
/*  Navigation config                                                  */
/* ------------------------------------------------------------------ */

const navigation = [
  {
    items: [
      { label: 'Dashboard', href: '/dashboard', icon: LayoutDashboard },
      { label: 'Tenders', href: '/tenders', icon: Search },
      { label: 'Shortlisted', href: '/shortlisted', icon: Star },
      { label: 'Tender Notes', href: '/tender-notes', icon: FileText },
      { label: 'Documents', href: '/documents', icon: Files },
      { label: 'Alerts', href: '/alerts', icon: Bell },
    ],
  },
  {
    title: 'Admin Section',
    // Only admins see these links (the server also restricts these pages to admins)
    adminOnly: true,
    items: [
      { label: 'Sources', href: '/admin/sources', icon: Globe },
      { label: 'Keywords', href: '/admin/keywords', icon: KeyRound },
      { label: 'Templates', href: '/admin/templates', icon: FileCode },
      { label: 'Users', href: '/admin/users', icon: Users },
      { label: 'Audit Log', href: '/admin/audit-log', icon: Shield },
    ],
  },
];

/* ------------------------------------------------------------------ */
/*  AppLayout                                                          */
/* ------------------------------------------------------------------ */

export default function AppLayout({ children }) {
  const pathname = useLocation().pathname;
  const navigate = useNavigate();

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [userDropdownOpen, setUserDropdownOpen] = useState(false);
  const userMenuRef = useRef(null);

  // Account menu: closes on a click anywhere outside it (sidebar tabs included), on Esc,
  // and whenever the page changes
  useEffect(() => {
    if (!userDropdownOpen) return undefined;
    const onPointer = (e) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target)) setUserDropdownOpen(false);
    };
    const onKey = (e) => { if (e.key === 'Escape') setUserDropdownOpen(false); };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [userDropdownOpen]);
  useEffect(() => { setUserDropdownOpen(false); }, [pathname]);

  // Signed-in user from the auth store (kept in sync with the server via /auth/me)
  const user = useAuth((s) => s.user);

  /* ---- Header bell: unread alert count (+ browser notifications when enabled) ---- */
  const { unread } = useAlertNotifications((alert) =>
    navigate(alert.tender_id ? `/tenders/${alert.tender_id}` : '/alerts'),
  );

  /* ---- Header search: Enter / search button opens Tenders filtered by the query ---- */
  const location = useLocation();
  const urlSearch = new URLSearchParams(location.search).get('search') || '';
  const [searchQuery, setSearchQuery] = useState(urlSearch);
  // Instant results under the search bar while typing (SearchSuggest)
  const [suggestOpen, setSuggestOpen] = useState(false);
  useEffect(() => { setSuggestOpen(false); }, [pathname]);

  // Phones and tablets get a shorter search placeholder (the long one gets cut off)
  const [isPhone, setIsPhone] = useState(() => window.matchMedia('(max-width: 1023px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1023px)');
    const onChange = (e) => setIsPhone(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Keep the box in sync when the URL search changes (e.g. cleared on Tenders page)
  useEffect(() => {
    if (pathname.startsWith('/tenders')) setSearchQuery(urlSearch);
  }, [pathname, urlSearch]);

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    const q = searchQuery.trim();
    setSuggestOpen(false);
    navigate(q ? `/tenders?search=${encodeURIComponent(q)}` : '/tenders');
  };
  // A tender picked from the instant results: open it, with "Back to results" for this search
  const openSuggested = (id) => {
    const q = searchQuery.trim();
    navigate(`/tenders/${id}`, { state: { fromList: `/tenders?search=${encodeURIComponent(q)}` } });
  };

  const handleSearchClear = () => {
    setSearchQuery('');
    setSuggestOpen(false);
    // If a search is currently applied on the Tenders page, remove it too
    if (pathname.startsWith('/tenders') && urlSearch) navigate('/tenders');
  };

  // Ends the session on the server too (useAuth.logout → POST /auth/logout)
  const handleLogout = () => {
    useAuth.getState().logout();
  };

  const isActive = (href) => {
    if (href === '/dashboard') return pathname === '/dashboard' || pathname === '/';
    return pathname.startsWith(href);
  };

  const initials =
    (user?.full_name || user?.fullName)
      ?.split(' ')
      .map((n) => n[0])
      .join('')
      .toUpperCase()
      .slice(0, 2) || 'U';

  /* ---- Sidebar content (shared between mobile drawer and desktop) ---- */
  const sidebarContent = (
    <>
      {/* Logo */}
      <div className="flex h-20 items-center border-b border-white/15 px-5">
        <Link to="/dashboard" className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white text-brand-600 shadow-md shadow-brand-900/25">
            <Briefcase className="h-5 w-5" strokeWidth={1.75} />
          </div>
          {!sidebarCollapsed && (
            <div className="flex flex-col leading-tight">
              <span className="text-[19px] font-semibold tracking-tight text-white">TenderIQ</span>
              <span className="whitespace-nowrap text-[9.5px] font-medium uppercase tracking-[0.12em] text-white/70">
                Enterprise Procurement
              </span>
            </div>
          )}
        </Link>
        {/* Mobile close */}
        <button
          onClick={() => setMobileSidebarOpen(false)}
          className="ml-auto rounded-lg p-1 text-white/75 hover:bg-white/15 hover:text-white lg:hidden"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Nav links */}
      {/* hidden scrollbar + soft fades at the edges (sidebar-scroll.jsx) */}
      <SidebarScroll>
      <nav className="px-3 py-4">
        {navigation.map((section, idx) => {
          // Admin section: admins only (it used to compare the title with 'Admin', which never matched)
          if (section.adminOnly && user?.role !== 'admin') {
            return null;
          }
          return (
          <div key={idx} className={clsx(idx > 0 && 'mt-6')}>
            {section.title && !sidebarCollapsed && (
              <p className="mb-2 px-3 text-[10px] font-semibold uppercase tracking-[0.16em] text-white/60">
                {section.title}
              </p>
            )}
            {section.title && sidebarCollapsed && (
              <div className="mb-2 border-t border-white/15" />
            )}
            <ul className="space-y-1">
              {section.items.map((item) => {
                const Icon = item.icon;
                const active = isActive(item.href);
                return (
                  <li key={item.href}>
                    <Link
                      to={item.href}
                      onClick={() => setMobileSidebarOpen(false)}
                      className={clsx(
                        'relative flex items-center gap-3 rounded-md px-3 py-2.5 text-sm font-medium transition-colors',
                        active
                          ? 'bg-white font-semibold text-brand-600 shadow-md shadow-brand-900/20'
                          : 'text-white/85 hover:bg-white/15 hover:text-white',
                        sidebarCollapsed && 'justify-center',
                      )}
                      title={sidebarCollapsed ? item.label : undefined}
                    >
                      <Icon className={clsx('h-[18px] w-[18px] flex-shrink-0', active ? 'text-brand-600' : 'text-white/75')} strokeWidth={1.75} />
                      {!sidebarCollapsed && <span>{item.label}</span>}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
          );
        })}
      </nav>
      </SidebarScroll>

      {/* Collapse toggle (desktop only) */}
      <div className="hidden border-t border-white/15 px-3 py-2 lg:block">
        <button
          onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
          className="flex w-full items-center justify-center rounded-md p-2 text-white/75 hover:bg-white/15 hover:text-white"
          aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {sidebarCollapsed ? (
            <ChevronRight className="h-5 w-5" />
          ) : (
            <ChevronLeft className="h-5 w-5" />
          )}
        </button>
      </div>

      {/* Bottom links */}
      <div className="border-t border-white/15 px-3 py-3">
        <ul className="space-y-1">
          <li>
            <Link
              to="/settings"
              className={clsx(
                'flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-sm font-medium transition-colors',
                isActive('/settings') ? 'bg-white font-semibold text-brand-600 shadow-md shadow-brand-900/20' : 'text-white/85 hover:bg-white/15 hover:text-white',
                sidebarCollapsed && 'justify-center',
              )}
              title={sidebarCollapsed ? 'Settings' : undefined}
            >
              <Settings className="h-5 w-5 flex-shrink-0" />
              {!sidebarCollapsed && <span>Settings</span>}
            </Link>
          </li>
          <li>
            <Link
              to="/support"
              className={clsx(
                'flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-sm font-medium transition-colors',
                isActive('/support') ? 'bg-white font-semibold text-brand-600 shadow-md shadow-brand-900/20' : 'text-white/85 hover:bg-white/15 hover:text-white',
                sidebarCollapsed && 'justify-center',
              )}
              title={sidebarCollapsed ? 'Support' : undefined}
            >
              <LifeBuoy className="h-5 w-5 flex-shrink-0" />
              {!sidebarCollapsed && <span>Support</span>}
            </Link>
          </li>
        </ul>
      </div>
    </>
  );

  return (
    <div className="flex h-screen overflow-hidden bg-gray-50">
      {/* Mobile overlay */}
      {mobileSidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/40 lg:hidden"
          onClick={() => setMobileSidebarOpen(false)}
        />
      )}

      {/* Sidebar - mobile drawer */}
      <aside
        className={clsx(
          'fixed inset-y-0 left-0 z-50 flex w-64 flex-col bg-gradient-to-b from-brand-400 via-brand-600 to-brand-900 shadow-xl transition-transform duration-200 lg:hidden',
          mobileSidebarOpen ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        {sidebarContent}
      </aside>

      {/* Sidebar - desktop */}
      <aside
        className={clsx(
          'hidden lg:flex h-screen flex-col bg-gradient-to-b from-brand-400 via-brand-600 to-brand-900 transition-all duration-200',
          sidebarCollapsed ? 'w-[68px]' : 'w-60',
        )}
      >
        {sidebarContent}
      </aside>

      {/* Main area */}
      <div className="flex flex-1 flex-col overflow-hidden">
        {/* Header */}
        {/* relative z-30: the header (and its account menu) stays above the page — its backdrop-blur
            makes it its own layer, and pinned table columns (Sources → Actions) were drawn over the menu.
            Still below the phone sidebar and its overlay (z-40 / z-50). */}
        <header className="relative z-30 flex h-16 items-center gap-2 border-b border-gray-200 bg-white/95 px-3 backdrop-blur sm:h-[72px] sm:gap-4 sm:px-4 lg:px-8">
          <button
            onClick={() => setMobileSidebarOpen(true)}
            className="rounded-lg p-2 text-gray-500 hover:bg-gray-100 lg:hidden"
          >
            <Menu className="h-5 w-5" />
          </button>

          {/* Search (full-width, primary header element) */}
          <div className="flex flex-1 items-center">
            <form role="search" onSubmit={handleSearchSubmit} className="relative w-full max-w-2xl">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-brand-500 sm:left-4" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => { setSearchQuery(e.target.value); setSuggestOpen(true); }}
                onFocus={() => { if (searchQuery.trim()) setSuggestOpen(true); }}
                onBlur={() => setSuggestOpen(false)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') { if (suggestOpen) setSuggestOpen(false); else handleSearchClear(); }
                }}
                aria-expanded={suggestOpen}
                autoComplete="off"
                placeholder={isPhone ? 'Search tenders…' : 'Search tenders by title, bid number or keyword…'}
                aria-label="Search tenders"
                className={`w-full rounded-lg border border-gray-200 bg-gray-50 py-2.5 pl-10 text-sm sm:pl-11 ${searchQuery ? 'pr-[84px]' : 'pr-12'} text-gray-900 placeholder:text-gray-400 transition-colors focus:border-brand-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-brand-100`}
              />
              <div className="absolute inset-y-0 right-1.5 flex items-center gap-1">
                {searchQuery && (
                  <button
                    type="button"
                    onClick={handleSearchClear}
                    className="flex h-7 w-7 items-center justify-center rounded-md text-gray-400 transition-colors hover:bg-gray-200 hover:text-gray-700"
                    aria-label="Clear search"
                    title="Clear search"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
                <button
                  type="submit"
                  className="flex h-8 w-9 items-center justify-center rounded-md bg-brand-500 bg-brand-gradient text-white shadow-sm shadow-brand-500/40 transition-colors hover:bg-brand-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400"
                  aria-label="Search"
                  title="Search (Enter)"
                >
                  <Search className="h-4 w-4" />
                </button>
              </div>
              <SearchSuggest
                query={searchQuery}
                open={suggestOpen}
                onClose={() => setSuggestOpen(false)}
                onSeeAll={() => handleSearchSubmit({ preventDefault() {} })}
                onOpenTender={openSuggested}
              />
            </form>
          </div>

          <div className="flex flex-shrink-0 items-center gap-1 sm:gap-2">
            {/* Notifications */}
            <Link
              to="/alerts"
              className={clsx(
                'relative inline-flex rounded-full p-2 transition-colors hover:bg-brand-600 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500',
                isActive('/alerts') ? 'bg-gray-100 text-gray-900' : 'text-gray-500',
              )}
              aria-label={unread ? `Alerts, ${unread} unread` : 'Alerts'}
              title={unread ? `${unread} unread alert${unread === 1 ? '' : 's'}` : 'Alerts'}
            >
              <Bell className="h-5 w-5" />
              {unread > 0 && (
                <span className="absolute -right-0.5 -top-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold leading-none text-white ring-2 ring-white">
                  {unread > 99 ? '99+' : unread}
                </span>
              )}
            </Link>

            {/* Help → the Support page */}
            <Link
              to="/support"
              aria-label="Support"
              title="Support"
              className={clsx(
                'hidden rounded-full p-2 transition-colors hover:bg-brand-600 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 sm:inline-flex',
                isActive('/support') ? 'bg-gray-100 text-gray-900' : 'text-gray-500',
              )}
            >
              <HelpCircle className="h-5 w-5" />
            </Link>

            {/* Divider */}
            <span className="mx-1 hidden h-8 w-px bg-gray-200 sm:block" />

            {/* User profile panel */}
            <div className="relative" ref={userMenuRef}>
              <button
                onClick={() => setUserDropdownOpen(!userDropdownOpen)}
                // no hover effect on the profile button (2 Dec 2026); keyboard focus still shows a ring
                className="flex items-center gap-3 rounded-xl p-1 pl-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400"
              >
                <div className="hidden text-right leading-tight sm:block">
                  <p className="text-sm font-semibold text-gray-900">
                    {(user?.full_name || user?.fullName) || 'User'}
                  </p>
                  <p className="text-xs text-gray-500">
                    {user?.role === 'admin' ? 'Procurement Lead' : (user?.role || 'Member')}
                  </p>
                </div>
                <div className="flex h-9 w-9 items-center justify-center rounded-full bg-brand-500 bg-brand-gradient font-serif sm:h-10 sm:w-10 text-sm font-semibold text-white ring-2 ring-gray-200">
                  {initials}
                </div>
              </button>

              {userDropdownOpen && (
                <>
                  <div className="absolute right-0 top-full z-50 mt-1 w-56 rounded-xl border border-gray-200 bg-white py-1 shadow-lg">
                    <div className="border-b border-gray-100 px-4 py-3">
                      <p className="text-sm font-medium text-gray-900">
                        {(user?.full_name || user?.fullName) || 'User'}
                      </p>
                      <p className="text-xs text-gray-500">
                        {user?.email || ''}
                      </p>
                    </div>
                    <button
                      onClick={() => {
                        setUserDropdownOpen(false);
                        navigate('/profile');
                      }}
                      className="flex w-full items-center gap-3 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50"
                    >
                      <User className="h-4 w-4" />
                      Profile
                    </button>
                    <button
                      onClick={() => {
                        setUserDropdownOpen(false);
                        navigate('/settings');
                      }}
                      className="flex w-full items-center gap-3 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50"
                    >
                      <Settings className="h-4 w-4" />
                      Settings
                    </button>
                    <div className="border-t border-gray-100">
                      <button
                        onClick={() => {
                          setUserDropdownOpen(false);
                          handleLogout();
                        }}
                        className="flex w-full items-center gap-3 px-4 py-2 text-sm text-red-600 hover:bg-red-50"
                      >
                        <LogOut className="h-4 w-4" />
                        Log out
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </header>

        {/* Page content */}
        <main className="flex-1 overflow-y-auto p-4 lg:px-8 lg:py-7">{children}</main>
        {/* Admins: pop-up when a source stops working, memory is high or the server restarted */}
        {/* source alerts: analysts, managers and admins (not viewers); server alerts reach admins only */}
        <SystemAlertPopup isAdmin={['analyst', 'manager', 'admin'].includes(user?.role)} canOpenSources={user?.role === 'admin'} />
        {/* Everyone: their deadline alerts, every day from the chosen days before the bid deadline */}
        <DeadlineAlertPopup />
      </div>
    </div>
  );
}
