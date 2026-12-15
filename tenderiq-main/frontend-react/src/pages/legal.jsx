import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';

/*
 * Privacy Policy and Terms of Service (15 Dec 2026) — public pages (/privacy, /terms), linked from sign-up, the
 * sign-in footer and Profile. Written to match what TenderIQ actually does (see PROJECT_DOCUMENTATION step 194).
 * A standard draft: have it checked by a lawyer before relying on it.
 *
 * Set these in frontend-react/.env (and in Vercel → Environment Variables) — the defaults are used until then:
 *   VITE_LEGAL_COMPANY   the company's legal name            (default: "TenderIQ")
 *   VITE_PRIVACY_EMAIL   email for privacy requests          (default: none — the Support page is named)
 *   VITE_LEGAL_CITY      city whose courts apply             (default: none — "the courts of India")
 */
const COMPANY = import.meta.env.VITE_LEGAL_COMPANY || 'TenderIQ';
const EMAIL = import.meta.env.VITE_PRIVACY_EMAIL || '';
const CITY = import.meta.env.VITE_LEGAL_CITY || '';
const UPDATED = '15 December 2026'; // section 6 time limits = backend-js/src/services/dataRetention.service.js

function Contact() {
  return EMAIL
    ? <>email <a href={`mailto:${EMAIL}`} className="font-medium text-brand-600 hover:underline">{EMAIL}</a></>
    : <>use the <Link to="/support" className="font-medium text-brand-600 hover:underline">Support</Link> page in TenderIQ, or ask your company's TenderIQ administrator</>;
}

function LegalLayout({ title, children, other }) {
  return (
    <div className="min-h-screen bg-gray-50">
      <header className="border-b border-gray-200 bg-white">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-5 py-4">
          <Link to="/" className="flex items-center gap-2">
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand-500 bg-brand-gradient text-xs font-bold text-white">TQ</span>
            <span className="font-semibold text-gray-900">TenderIQ</span>
          </Link>
          <Link to="/login" className="inline-flex items-center gap-1 text-sm text-gray-600 hover:text-brand-700"><ArrowLeft className="h-4 w-4" /> Back to TenderIQ</Link>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-5 py-10">
        <h1 className="text-3xl font-bold tracking-tight text-gray-900">{title}</h1>
        <p className="mt-2 text-sm text-gray-500">Last updated {UPDATED} · {COMPANY}</p>
        <article className="legal mt-8 space-y-6 text-[15px] leading-7 text-gray-700">{children}</article>
        <p className="mt-12 border-t border-gray-200 pt-6 text-sm text-gray-500">See also: {other}</p>
      </main>
      <style>{`.legal h2{font-size:1.15rem;font-weight:700;color:#111827;margin-top:2rem}.legal ul{list-style:disc;padding-left:1.4rem}.legal li{margin:.25rem 0}`}</style>
    </div>
  );
}

export function PrivacyPage() {
  return (
    <LegalLayout title="Privacy Policy" other={<Link to="/terms" className="font-medium text-brand-600 hover:underline">Terms of Service</Link>}>
      <p>
        This policy explains what personal data {COMPANY} (“we”) keeps when you use TenderIQ, a tool that collects public
        tender notices and helps bid teams track and assess them, why we keep it, and the choices you have. We follow India's
        Digital Personal Data Protection Act, 2023.
      </p>

      <h2>1. What we keep</h2>
      <ul>
        <li><b>Your account:</b> name, work email, role (viewer, analyst, manager or admin), when you signed up and last signed in. Your password is never stored — only a one-way scrambled form (bcrypt) that cannot be turned back into it.</li>
        <li><b>Sign-in records:</b> for each sign-in, the time, your network (IP) address and browser name, so you can be signed out and we can spot misuse.</li>
        <li><b>Activity log:</b> what was done in TenderIQ (for example a tender shortlisted, an assessment saved, a sheet shared), by whom, when and from which IP address — for security and so a team can see its history.</li>
        <li><b>Your settings and alerts:</b> alert choices, keywords and categories, reminders you set, and the alerts sent to you.</li>
        <li><b>Work you add:</b> comments, notes, assessment sheets, keywords and templates. These belong to your company's workspace.</li>
        <li><b>Documents and sharing:</b> which Word / PDF files you made from assessment sheets, and the email addresses you shared them with.</li>
        <li><b>Emails we send you:</b> sign-in codes, password-change notices, alert summaries and shared sheets.</li>
      </ul>
      <p>Tender notices themselves come from public government and company portals and are not personal data about you.</p>

      <h2>2. What we do not do</h2>
      <ul>
        <li>No advertising, and we do not sell or rent your data.</li>
        <li>No tracking or analytics tools (such as Google Analytics) in TenderIQ.</li>
        <li>No paid AI services: tender documents are read on our own servers.</li>
      </ul>

      <h2>3. Cookies and browser storage</h2>
      <p>
        TenderIQ uses only the cookies it needs to keep you signed in: two sign-in cookies that page scripts cannot read
        (HttpOnly, same-site only, secure). It also keeps a few preferences in your browser (for example whether alert pop-ups
        are on, and where you were in a list). There are no advertising or tracking cookies, so no cookie banner is shown.
      </p>

      <h2>4. Why we use it</h2>
      <ul>
        <li>To run TenderIQ for you and your team — your account, alerts, reminders and shared work (needed for the service you signed up for).</li>
        <li>To keep accounts safe — sign-in records, locks after wrong passwords, the activity log.</li>
        <li>To send the emails you ask for — codes, summaries, shared sheets. You can switch the daily summary off in Settings.</li>
      </ul>

      <h2>5. Who else handles it</h2>
      <p>We use these providers to host and run TenderIQ. They process data only to provide their service to us:</p>
      <ul>
        <li><b>Render</b> — runs the TenderIQ server (Singapore).</li>
        <li><b>Vercel</b> — serves the website and a small relay in Mumbai for Indian tender portals.</li>
        <li><b>TiDB Cloud</b> — stores the database.</li>
        <li><b>Google (Gmail)</b> — sends TenderIQ's emails.</li>
      </ul>
      <p>
        So your data may be stored or processed outside India. Within your company, other TenderIQ users see your name next
        to work you did, and admins can see the user list and the activity log. We share data with authorities only when
        the law requires it.
      </p>

      <h2>6. How long we keep it</h2>
      <p>Old data is removed automatically every night:</p>
      <ul>
        <li>Your account and settings: while your account is open.</li>
        <li>Sign-in records: removed 30 days after the sign-in ends (you sign out, it expires, or it is ended by a password change).</li>
        <li>Password-reset codes: they stop working after 10 minutes and are removed after 1 day.</li>
        <li>Records of wrong passwords: removed after 1 day (an account lock lasts 15 minutes).</li>
        <li>Activity log: network (IP) addresses are cleared after 90 days; failed sign-in entries, which can contain an email address someone typed, are removed after 90 days. The rest of the activity history is kept while your company uses TenderIQ.</li>
        <li>Alerts: alerts you have read are removed after 180 days.</li>
        <li>When you delete your account, your sign-ins, alerts, settings and reminders are removed at once and the IP addresses in your activity log are cleared.</li>
        <li>Work you added for your company (comments, assessment sheets): kept for the company after your account is deleted, shown as “Deleted user”.</li>
      </ul>

      <h2>7. Your choices and rights</h2>
      <ul>
        <li><b>See your data:</b> Profile → <i>Download my data</i> gives you everything we keep about you in one file.</li>
        <li><b>Correct it:</b> ask your company's TenderIQ administrator to change your name or email.</li>
        <li><b>Delete it:</b> Profile → <i>Delete my account</i> removes your personal data and closes the account.</li>
        <li><b>Change your password</b> at any time in Profile; other devices are signed out.</li>
        <li><b>Questions or complaints:</b> <Contact />. If you are not satisfied with our answer, you may complain to the Data Protection Board of India.</li>
      </ul>

      <h2>8. How we protect it</h2>
      <p>
        Encrypted connections (HTTPS) everywhere, scrambled passwords, sign-in cookies scripts cannot read, accounts locked
        after repeated wrong passwords, role-based access (viewers cannot change data), new accounts approved by an admin, and
        an activity log. No system is perfectly secure; if a breach affects your data, we will tell you and the authorities as the law requires.
      </p>

      <h2>9. Children</h2>
      <p>TenderIQ is a business tool for people aged 18 and over. We do not knowingly keep data about children.</p>

      <h2>10. Changes</h2>
      <p>If we change this policy, we will update the date above and tell users in TenderIQ when the change matters.</p>

      <h2>11. Contact</h2>
      <p>For anything about your data, <Contact />.</p>
    </LegalLayout>
  );
}

export function TermsPage() {
  return (
    <LegalLayout title="Terms of Service" other={<Link to="/privacy" className="font-medium text-brand-600 hover:underline">Privacy Policy</Link>}>
      <p>These terms apply when you use TenderIQ, run by {COMPANY} (“we”). By creating an account or signing in, you agree to them.</p>

      <h2>1. Your account</h2>
      <ul>
        <li>Accounts are for people working for, or with, a company using TenderIQ. New accounts may need an administrator's approval, and the administrator sets your role.</li>
        <li>Keep your password to yourself and tell your administrator if you think someone else has used your account. You are responsible for what is done with it.</li>
        <li>Give your real name and a work email you control.</li>
      </ul>

      <h2>2. Tender information</h2>
      <ul>
        <li>TenderIQ collects tender notices from public portals (such as GeM, CPPP and port authorities' websites) and shows them in one place. We read only what those sites publish openly and respect their rules for automated access.</li>
        <li>Portals change and can be slow, incomplete or wrong. Dates, values, eligibility rules and other details in TenderIQ — including assessment sheets made from tender documents — may be missing or out of date.</li>
        <li><b>Always check the official tender documents on the issuing portal before you bid.</b> Bid decisions are yours; we are not responsible for a missed deadline, a rejected bid or any loss caused by relying on information in TenderIQ.</li>
      </ul>

      <h2>3. Acceptable use</h2>
      <p>Do not:</p>
      <ul>
        <li>try to get into accounts or data you are not allowed to see, or get round TenderIQ's security or limits;</li>
        <li>copy TenderIQ's data in bulk with automated tools, or overload it;</li>
        <li>use sharing to send spam or to send files to people who should not have them;</li>
        <li>upload anything unlawful, harmful or that you have no right to share.</li>
      </ul>
      <p>We may limit, suspend or close an account that breaks these rules.</p>

      <h2>4. Your work</h2>
      <p>
        Comments, notes, assessment sheets, keywords and templates you add belong to your company. We keep them so TenderIQ
        can show them to your team. How we handle personal data is in the <Link to="/privacy" className="font-medium text-brand-600 hover:underline">Privacy Policy</Link>.
      </p>

      <h2>5. Availability</h2>
      <p>We work to keep TenderIQ running, but it may sometimes be slow or unavailable, and features may change. We do not promise that it will always be available or free of errors.</p>

      <h2>6. Closing your account</h2>
      <p>You can delete your account at any time in Profile. Your administrator can also deactivate it. Some records stay as described in the Privacy Policy.</p>

      <h2>7. Limits of our responsibility</h2>
      <p>
        TenderIQ is provided “as is”. To the extent the law allows, we are not responsible for indirect losses — such as lost
        contracts, profits or business — arising from your use of TenderIQ. Nothing in these terms removes rights you have
        under Indian law that cannot be removed.
      </p>

      <h2>8. Changes</h2>
      <p>We may update these terms. We will change the date above and tell users in TenderIQ when a change matters. Continuing to use TenderIQ means you accept the updated terms.</p>

      <h2>9. Law</h2>
      <p>These terms are governed by the laws of India. Disputes go to the courts of {CITY ? `${CITY}, India` : 'India'}.</p>

      <h2>10. Contact</h2>
      <p>Questions about these terms: <Contact />.</p>
    </LegalLayout>
  );
}
