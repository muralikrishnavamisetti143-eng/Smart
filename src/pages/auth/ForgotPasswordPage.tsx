import { useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2 } from 'lucide-react';
import { http, apiErrorMessage } from '@/lib/http';
import { Alert, Button, Field, Input } from '@/components/ui';
import { AuthShell } from './AuthShell';

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [step, setStep] = useState<'email' | 'code' | 'done'>('email');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const mismatch = !!confirm && confirm !== password;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (call: () => Promise<unknown>, next: 'code' | 'done') => {
    setBusy(true);
    setError(null);
    try {
      await call();
      setStep(next);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell>
      {step === 'done' ? (
        <div className="space-y-4 text-center">
          <div className="mx-auto inline-flex rounded-full bg-emerald-50 p-3 text-emerald-600">
            <CheckCircle2 className="h-6 w-6" aria-hidden />
          </div>
          <h1 className="text-xl font-semibold">Password changed</h1>
          <p className="text-sm text-ink-muted">You have been signed out on all devices. Sign in with your new password.</p>
          <Link to="/login" className="inline-block text-sm font-medium text-brand-600 hover:underline">
            Go to sign in
          </Link>
        </div>
      ) : step === 'code' ? (
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (password === confirm) void run(() => http.post('/auth/reset-password', { email: email.trim(), otp: code.trim(), new_password: password }), 'done');
          }}
        >
          <div>
            <h1 className="text-xl font-semibold">Enter the code</h1>
            <p className="mt-1 text-sm text-ink-muted">If an account exists for {email}, we've emailed a 6-digit code. It works for 10 minutes.</p>
          </div>
          {error && <Alert tone="red">{error}</Alert>}
          <Field label="Code from the email" required htmlFor="rp-code">
            <Input id="rp-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus />
          </Field>
          <Field label="New password" required htmlFor="rp-new" hint="8+ characters with upper, lower, number and symbol">
            <Input id="rp-new" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Field label="Confirm new password" required htmlFor="rp-confirm" error={mismatch ? 'Passwords do not match' : undefined}>
            <Input id="rp-confirm" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} invalid={mismatch} />
          </Field>
          <Button type="submit" className="w-full" size="lg" loading={busy} disabled={code.length < 6 || !password || password !== confirm}>
            Change password
          </Button>
          <div className="flex justify-between text-sm">
            <button type="button" className="text-brand-600 hover:underline" onClick={() => (setStep('email'), setCode(''), setError(null))}>
              Send a new code
            </button>
            <Link to="/login" className="text-ink-muted hover:text-ink">
              Back to sign in
            </Link>
          </div>
        </form>
      ) : (
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => http.post('/auth/forgot-password', { email: email.trim() }), 'code');
          }}
        >
          <div>
            <h1 className="text-xl font-semibold">Reset your password</h1>
            <p className="mt-1 text-sm text-ink-muted">Enter your work email and we'll send you a code.</p>
          </div>
          {error && <Alert tone="red">{error}</Alert>}
          <Field label="Work email" required htmlFor="rp-email">
            <Input id="rp-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
          </Field>
          <Button type="submit" className="w-full" size="lg" loading={busy} disabled={!email}>
            Send code
          </Button>
          <Link to="/login" className="block text-center text-sm text-ink-muted hover:text-ink">
            Back to sign in
          </Link>
        </form>
      )}
    </AuthShell>
  );
}
