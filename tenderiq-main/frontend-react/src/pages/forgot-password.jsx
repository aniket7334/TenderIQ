import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ArrowLeft, Info, Mail, MailCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import AuthLayout, { authInputClass } from '@/components/layout/auth-layout';

/*
 * Forgot password — the page only (2 Dec 2026). The reset process is not built yet: the form
 * checks the email and shows the confirmation screen the finished feature will show, but nothing
 * is sent; a "Preview" note says so. Planned process (agreed design): admins get the request as an
 * alert, issue a one-time temporary password, the user sets a new one at the next sign-in; later
 * an emailed reset link once email (SMTP) is set up.
 */

const schema = z.object({
  email: z.string().min(1, 'Email is required').email('Enter a valid email address'),
});

function PreviewNote() {
  return (
    <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
      <Info className="mt-0.5 h-4 w-4 shrink-0" />
      <span>
        <strong className="font-semibold">Preview:</strong> reset requests aren&apos;t sent yet. For now, please ask your
        admin to reset your password.
      </span>
    </div>
  );
}

export default function ForgotPasswordPage() {
  const navigate = useNavigate();
  const [sentTo, setSentTo] = useState(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm({ resolver: zodResolver(schema) });

  // Nothing is sent yet (preview): show the confirmation screen of the finished feature
  const onSubmit = async ({ email }) => {
    setSentTo(email.trim());
  };

  const backToSignIn = (
    <p className="text-center text-sm text-gray-500">
      Remembered it?{' '}
      <Link to="/login" className="font-semibold text-brand-600 hover:text-brand-700">
        Back to sign in
      </Link>
    </p>
  );

  if (sentTo) {
    return (
      <AuthLayout
        title="Check with your admin"
        subtitle="Your request has been received."
        footer={backToSignIn}
      >
        <div className="space-y-5">
          <div className="flex items-start gap-3 rounded-xl border border-gray-200 bg-gray-50 px-4 py-4">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-brand-50 text-brand-700">
              <MailCheck className="h-5 w-5" />
            </span>
            <div className="text-sm leading-relaxed text-gray-700">
              If an account exists for <span className="font-semibold text-gray-900">{sentTo}</span>, your TenderIQ
              admins have been told. One of them will send you a <span className="font-semibold">temporary password</span>;
              you&apos;ll choose your own new password when you sign in with it.
            </div>
          </div>
          <PreviewNote />
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button type="button" className="flex-1" size="md" onClick={() => navigate('/login')}>
              <ArrowLeft className="h-4 w-4" /> Back to sign in
            </Button>
            <Button type="button" variant="outline" size="md" className="flex-1" onClick={() => setSentTo(null)}>
              Use a different email
            </Button>
          </div>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Forgot your password?"
      subtitle="Enter the email you sign in with. We'll ask your admin to reset your password."
      footer={backToSignIn}
    >
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-5" noValidate>
        <Input
          id="forgot-email"
          label="Work email"
          type="email"
          placeholder="you@company.com"
          autoComplete="email"
          autoFocus
          className={authInputClass}
          leftIcon={<Mail className="h-4 w-4" />}
          error={errors.email?.message}
          {...register('email')}
        />
        <Button type="submit" className="w-full" size="lg" disabled={isSubmitting}>
          Send reset request
        </Button>
        <PreviewNote />
      </form>
    </AuthLayout>
  );
}
