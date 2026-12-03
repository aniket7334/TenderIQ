import React, { useEffect, useRef } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  Globe,
  Tags,
  Users,
  FileText,
  ClipboardList,
  Settings,
} from 'lucide-react';

const adminNavItems = [
  { href: '/admin/sources', label: 'Sources', icon: Globe },
  { href: '/admin/keywords', label: 'Keywords', icon: Tags },
  { href: '/admin/users', label: 'Users', icon: Users },
  { href: '/admin/templates', label: 'Templates', icon: FileText },
  { href: '/admin/audit-log', label: 'Audit Log', icon: ClipboardList },
];

export default function AdminLayout({ children }) {
  const pathname = useLocation().pathname;
  const activeRef = useRef(null);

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

      {/* Admin sub-nav: pill tabs, the active one in the blue gradient (3 Dec 2026) */}
      <div className="rounded-xl border border-gray-200 bg-white p-1.5 shadow-sm">
        <nav className="scrollbar-none flex gap-1 overflow-x-auto">
          {adminNavItems.map((item) => {
            const isActive = pathname === item.href;
            return (
              <Link
                key={item.href}
                to={item.href}
                ref={isActive ? activeRef : undefined}
                className={`flex items-center gap-2 whitespace-nowrap rounded-lg px-4 py-2 text-sm font-medium transition-all ${
                  isActive
                    ? 'bg-brand-500 bg-brand-gradient text-white shadow-md shadow-brand-500/30'
                    : 'text-gray-600 hover:bg-[#eef7fe] hover:text-brand-600'
                }`}
              >
                <item.icon className="h-4 w-4" />
                {item.label}
              </Link>
            );
          })}
        </nav>
      </div>

      {/* Page content */}
      {children}
    </div>
  );
}
