import React from 'react';
import { clsx } from 'clsx';
import { BadgeCheck, Mail, Phone, ShieldCheck } from 'lucide-react';

/*
 * Profile card on Settings — name, email, role and phone (2 Dec 2026): a navy banner with the
 * avatar (initials) overlapping it, the role badge, the user ID, then email and phone.
 * Phone numbers aren't stored yet, so the phone shows "Not added".
 */

const ROLE_LABELS = { admin: 'Admin', manager: 'Manager', analyst: 'Analyst', viewer: 'Viewer' };
const ROLE_TINT = {
  admin: 'bg-rose-50 text-rose-700 ring-rose-200',
  manager: 'bg-brand-50 text-brand-700 ring-brand-200',
  analyst: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  viewer: 'bg-gray-100 text-gray-700 ring-gray-200',
};

function initials(name, email) {
  const src = (name || email || '?').trim();
  const parts = src.split(/\s+/).filter(Boolean);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : src.slice(0, 2)).toUpperCase();
}

function profileOf(user) {
  return {
    name: user?.full_name || user?.fullName || '—',
    email: user?.email || '—',
    role: user?.role,
    roleLabel: ROLE_LABELS[user?.role] || user?.role || '—',
    phone: user?.phone || null,
    code: user?.userCode || user?.user_code || null,
  };
}

function RoleBadge({ role, label, className }) {
  return (
    <span className={clsx('inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1', ROLE_TINT[role] || ROLE_TINT.viewer, className)}>
      <ShieldCheck className="h-3.5 w-3.5" /> {label}
    </span>
  );
}

function Detail({ icon: Icon, label, value, muted }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-gray-50 text-gray-500 ring-1 ring-gray-200">
        <Icon className="h-4 w-4" />
      </span>
      <div className="min-w-0">
        <p className="text-[11px] uppercase tracking-wide text-gray-400">{label}</p>
        <p className={clsx('truncate text-sm', muted ? 'italic text-gray-400' : 'font-medium text-gray-900')}>{value}</p>
      </div>
    </div>
  );
}

function BannerCard({ p }) {
  return (
    <div className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
      <div className="h-20 bg-gradient-to-r from-brand-900 via-brand-800 to-indigo-700" />
      <div className="px-6 pb-6">
        <div className="-mt-10 flex items-end justify-between gap-3">
          <span className="grid h-20 w-20 place-items-center rounded-2xl bg-white text-2xl font-bold text-brand-900 shadow-md ring-4 ring-white">
            {initials(p.name, p.email)}
          </span>
          <RoleBadge role={p.role} label={p.roleLabel} className="mb-1" />
        </div>
        <h3 className="mt-3 flex items-center gap-1.5 text-lg font-semibold text-gray-900">
          {p.name} <BadgeCheck className="h-4 w-4 text-brand-600" />
        </h3>
        {p.code && <p className="text-xs text-gray-500">{p.code}</p>}
        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <Detail icon={Mail} label="Email" value={p.email} />
          <Detail icon={Phone} label="Phone" value={p.phone || 'Not added'} muted={!p.phone} />
        </div>
      </div>
    </div>
  );
}

export default function ProfileCard({ user }) {
  return <BannerCard p={profileOf(user)} />;
}
