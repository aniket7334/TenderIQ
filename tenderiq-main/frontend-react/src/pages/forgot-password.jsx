import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ArrowLeft, CheckCircle2, Eye, EyeOff, KeyRound, Lock, Mail, MailCheck, RotateCw, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import AuthLayout, { authInputClass } from '@/components/layout/auth-layout';
import { PasswordStrength } from '@/pages/register';
import api from '@/lib/api';
import useAuth from '@/hooks/useAuth';
import toast from 'react-hot-toast';

/*
 * Forgot password with a 6-digit code by email (14 Dec 2026; the page was a preview before):
 *   1. email → POST /auth/forgot-password (the answer is the same whether or not the account exists)
 *   2. the 6-digit code from the email → POST /auth/forgot-password/verify → a one-time reset token
 *   3. the new password (same rule as sign-up) → POST /auth/forgot-password/reset → sign in again
 * The code is valid 10 minutes; a new one can be asked for after 60 seconds.
 */

const emailSchema = z.object({ email: z.string().min(1, 'Email is required').email('Enter a valid email address') });
const passwordSchema = z
  .object({
    password: z.string().min(8, 'Use at least 8 characters').regex(/[A-Za-z]/, 'Include at least one letter').regex(/[0-9]/, 'Include at least one number'),
    confirmPassword: z.string().min(1, 'Confirm your password'),
  })
  .refine((d) => d.password === d.confirmPassword, { path: ['confirmPassword'], message: 'Passwords do not match' });

const RESEND_SECONDS = 60;

function StepDots({ step }) {
  return (
    <div className="mb-6 flex items-center gap-2" aria-label={`Step ${step} of 3`}>
      {[1, 2, 3].map((i) => (
        <span key={i} className={`h-1.5 flex-1 rounded-full transition-colors ${i <= step ? 'bg-brand-500' : 'bg-gray-200'}`} />
      ))}
    </div>
  );
}

function ErrorNote({ children }) {
  if (!children) return null;
  return <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{children}</p>;
}

/** Six boxes for the code: typing moves on, Backspace moves back, pasting fills all six. */
function CodeBoxes({ value, onChange, disabled }) {
  const refs = useRef([]);
  // the latest code, also between two re-draws: fast typing (or a phone filling the code in) sends the
  // next digit before React has drawn the previous one, so each digit builds on this, not on `value`
  const current = useRef(value);
  current.current = value;
  const digits = Array.from({ length: 6 }, (_, i) => value[i] || '');
  const setAt = (i, d) => {
    const next = Array.from({ length: 6 }, (_, k) => current.current[k] || '');
    next[i] = d;
    // keep the digits packed from the left (no gaps), so a full code is always 6 characters
    const joined = next.join('');
    current.current = joined;
    onChange(joined);
  };
  return (
    <div className="flex justify-between gap-2" onPaste={(e) => {
      const pasted = (e.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, 6);
      if (pasted) { e.preventDefault(); onChange(pasted); refs.current[Math.min(pasted.length, 5)]?.focus(); }
    }}>
      {digits.map((d, i) => (
        <input
          key={i}
          ref={(el) => { refs.current[i] = el; }}
          value={d}
          disabled={disabled}
          inputMode="numeric"
          autoComplete={i === 0 ? 'one-time-code' : 'off'}
          aria-label={`Digit ${i + 1}`}
          autoFocus={i === 0}
          className="h-14 w-12 rounded-xl border border-gray-200 bg-gray-50/60 text-center font-mono text-2xl font-bold text-gray-900 transition-colors focus:border-brand-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-brand-200 disabled:opacity-60 sm:w-14"
          onChange={(e) => {
            let typed = e.target.value.replace(/\D/g, '');
            // typing into a box that already has a digit replaces it (the box then holds old + new)
            const old = digits[i];
            if (old && typed.length === 2 && typed.includes(old)) typed = typed[0] === old ? typed[1] : typed[0];
            // several digits at once (a phone filling in the code, autofill, fast input): spread them
            // over this box and the next ones
            if (typed.length > 1) {
              const before = current.current.slice(0, i);
              const full = (before + typed).slice(0, 6);
              current.current = full;
              onChange(full);
              refs.current[Math.min(full.length, 5)]?.focus();
              return;
            }
            setAt(i, typed);
            if (typed && i < 5) refs.current[i + 1]?.focus();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Backspace' && !digits[i] && i > 0) { setAt(i - 1, ''); refs.current[i - 1]?.focus(); }
            if (e.key === 'ArrowLeft' && i > 0) refs.current[i - 1]?.focus();
            if (e.key === 'ArrowRight' && i < 5) refs.current[i + 1]?.focus();
          }}
        />
      ))}
    </div>
  );
}

export default function ForgotPasswordPage() {
  const navigate = useNavigate();
  const login = useAuth((s) => s.login);
  const [step, setStep] = useState(1); // 1 email · 2 code · 3 new password · 4 done
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);
  const [showPassword, setShowPassword] = useState(false);

  useEffect(() => {
    if (wait <= 0) return undefined;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  const emailForm = useForm({ resolver: zodResolver(emailSchema) });
  const pwForm = useForm({ resolver: zodResolver(passwordSchema), defaultValues: { password: '', confirmPassword: '' } });
  const newPassword = pwForm.watch('password') || '';

  const sendCode = async (address) => {
    setError(''); setBusy(true);
    try {
      await api.post('/auth/forgot-password', { email: address });
      setEmail(address); setCode(''); setStep(2); setWait(RESEND_SECONDS);
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };

  const verify = async (value = code) => {
    if (value.length !== 6) { setError('Enter all 6 digits of the code.'); return; }
    setError(''); setBusy(true);
    try {
      const { data } = await api.post('/auth/forgot-password/verify', { email, code: value });
      setResetToken(data.reset_token); setStep(3);
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };

  const savePassword = async ({ password }) => {
    setError(''); setBusy(true);
    try {
      await api.post('/auth/forgot-password/reset', { reset_token: resetToken, password });
    } catch (e) { setError(e.message); setBusy(false); return; }
    // Signed in straight away with the new password (the normal sign-in: approval check, new session,
    // audit), then the home page — no second trip through the sign-in page (14 Dec 2026)
    try {
      await login({ email, password });
      toast.success('Password changed — you are signed in', { id: 'reset' });
      navigate('/dashboard', { replace: true });
    } catch {
      setStep(4); // could not sign in automatically: the "Password changed" screen with a Sign in button
    } finally { setBusy(false); }
  };

  const backToSignIn = (
    <p className="text-center text-sm text-gray-500">
      Remembered it?{' '}
      <Link to="/login" className="font-semibold text-brand-600 hover:text-brand-700">Back to sign in</Link>
    </p>
  );
  const eye = (
    <button type="button" onClick={() => setShowPassword((v) => !v)} className="pointer-events-auto cursor-pointer text-gray-400 hover:text-gray-600"
      aria-label={showPassword ? 'Hide password' : 'Show password'}>
      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
    </button>
  );

  if (step === 4) {
    return (
      <AuthLayout title="Password changed" subtitle="You can now sign in with your new password." footer={null}>
        <div className="space-y-5">
          <div className="flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-4">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
            <p className="text-sm leading-relaxed text-emerald-800">
              Your password has been changed and you were signed out on every device. We also emailed
              <span className="font-semibold"> {email}</span> to let you know.
            </p>
          </div>
          <Button type="button" className="w-full" size="lg" onClick={() => navigate('/login')}>Sign in</Button>
        </div>
      </AuthLayout>
    );
  }

  if (step === 3) {
    return (
      <AuthLayout title="Choose a new password" subtitle="Use at least 8 characters with a letter and a number." footer={backToSignIn}>
        <StepDots step={3} />
        <form onSubmit={pwForm.handleSubmit(savePassword)} className="space-y-5" noValidate>
          <div>
            <Input id="reset-password" label="New password" type={showPassword ? 'text' : 'password'} placeholder="Create a new password"
              autoComplete="new-password" autoFocus className={authInputClass} leftIcon={<Lock className="h-4 w-4" />} rightIcon={eye}
              error={pwForm.formState.errors.password?.message} {...pwForm.register('password')} />
            <PasswordStrength value={newPassword} />
          </div>
          <Input id="reset-confirm" label="Confirm new password" type={showPassword ? 'text' : 'password'} placeholder="Re-enter the new password"
            autoComplete="new-password" className={authInputClass} leftIcon={<Lock className="h-4 w-4" />}
            error={pwForm.formState.errors.confirmPassword?.message} {...pwForm.register('confirmPassword')} />
          <ErrorNote>{error}</ErrorNote>
          <Button type="submit" className="w-full" size="lg" disabled={busy}>
            <ShieldCheck className="h-4 w-4" /> {busy ? 'Saving…' : 'Save new password'}
          </Button>
        </form>
      </AuthLayout>
    );
  }

  if (step === 2) {
    return (
      <AuthLayout title="Enter your code" subtitle="We sent a 6-digit code to your email." footer={backToSignIn}>
        <StepDots step={2} />
        <div className="space-y-5">
          <div className="flex items-start gap-3 rounded-xl border border-gray-200 bg-gray-50 px-4 py-3.5">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand-50 text-brand-700"><MailCheck className="h-4 w-4" /></span>
            <p className="text-sm leading-relaxed text-gray-700">
              If an account exists for <span className="font-semibold text-gray-900">{email}</span>, a code is on its way.
              It is valid for <span className="font-semibold">10 minutes</span>. Check your spam folder if you don&apos;t see it.
            </p>
          </div>
          <form onSubmit={(e) => { e.preventDefault(); verify(); }} className="space-y-5" noValidate>
            <CodeBoxes value={code} disabled={busy} onChange={(v) => { setCode(v); setError(''); if (v.length === 6) verify(v); }} />
            <ErrorNote>{error}</ErrorNote>
            <Button type="submit" className="w-full" size="lg" disabled={busy || code.length !== 6}>
              <KeyRound className="h-4 w-4" /> {busy ? 'Checking…' : 'Verify code'}
            </Button>
          </form>
          <div className="flex items-center justify-between text-sm">
            <button type="button" onClick={() => { setStep(1); setError(''); }} className="inline-flex items-center gap-1 font-medium text-gray-500 hover:text-gray-700">
              <ArrowLeft className="h-4 w-4" /> Change email
            </button>
            <button type="button" disabled={wait > 0 || busy} onClick={() => sendCode(email)}
              className="inline-flex items-center gap-1 font-semibold text-brand-600 hover:text-brand-700 disabled:cursor-not-allowed disabled:text-gray-400">
              <RotateCw className="h-4 w-4" /> {wait > 0 ? `Resend code in ${wait}s` : 'Resend code'}
            </button>
          </div>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Forgot your password?" subtitle="Enter the email you sign in with. We'll email you a 6-digit code." footer={backToSignIn}>
      <StepDots step={1} />
      <form onSubmit={emailForm.handleSubmit(({ email: e }) => sendCode(e.trim()))} className="space-y-5" noValidate>
        <Input id="forgot-email" label="Work email" type="email" placeholder="you@company.com" autoComplete="email" autoFocus
          className={authInputClass} leftIcon={<Mail className="h-4 w-4" />} defaultValue={email}
          error={emailForm.formState.errors.email?.message} {...emailForm.register('email')} />
        <ErrorNote>{error}</ErrorNote>
        <Button type="submit" className="w-full" size="lg" disabled={busy}>
          <Mail className="h-4 w-4" /> {busy ? 'Sending…' : 'Send code'}
        </Button>
      </form>
    </AuthLayout>
  );
}
