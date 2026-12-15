import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Bell } from 'lucide-react';
import ProfileCard from '@/components/profile/profile-card';
import AccountSecurity from '@/components/profile/account-security';
import useAuth from '@/hooks/useAuth';

/* Profile — opened from the account menu (avatar, top right): the profile card (2 Dec 2026). */
export default function ProfilePage() {
  const user = useAuth((s) => s.user);

  return (
    <div className="mx-auto max-w-3xl space-y-6 pb-16">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-gray-900 sm:text-3xl">Profile</h1>
        <p className="mt-1 text-sm text-gray-500">Your TenderIQ account.</p>
      </div>

      <ProfileCard user={user} />

      <Link
        to="/settings"
        className="flex items-center justify-between gap-3 rounded-xl border border-gray-200 bg-white px-5 py-4 transition-colors hover:border-brand-600"
      >
        <span className="flex items-center gap-3">
          <span className="grid h-9 w-9 place-items-center rounded-lg bg-gray-50 text-gray-500 ring-1 ring-gray-200">
            <Bell className="h-4 w-4" />
          </span>
          <span>
            <span className="block text-sm font-semibold text-gray-900">Notification settings</span>
            <span className="block text-xs text-gray-500">Choose which tender alerts you get.</span>
          </span>
        </span>
        <ArrowRight className="h-4 w-4 text-gray-400" />
      </Link>

      {/* change password, download my data, delete my account (15 Dec 2026) */}
      <AccountSecurity user={user} />
    </div>
  );
}
