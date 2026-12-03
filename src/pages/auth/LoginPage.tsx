import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { apiErrorMessage } from '@/lib/http';
import { useAuth } from '@/auth/store';
import * as authApi from '@/auth/api';
import type { LoginResult } from '@/auth/api';
import { env } from '@/config/env';
import { Alert, Button, Field, Input } from '@/components/ui';
import { AuthShell } from './AuthShell';

const schema = z.object({
  username: z.string().min(1, 'Enter your username or email'),
  password: z.string().min(1, 'Enter your password'),
});
type Form = z.infer<typeof schema>;

const DEMO = [
  ['admin', 'Super Admin'],
  ['hr', 'HR Manager'],
  ['hrexec', 'HR Executive'],
  ['payroll', 'Payroll Officer'],
  ['finance', 'Finance Approver'],
  ['head', 'Dept Head (ICU)'],
  ['doctor', 'Doctor'],
  ['nurse', 'Nurse'],
  ['tech', 'Technician'],
  ['staff', 'General Employee'],
];

export function LoginPage() {
  const token = useAuth((s) => s.accessToken);
  const setSession = useAuth((s) => s.setSession);
  const navigate = useNavigate();
  const location = useLocation();
  const [error, setError] = useState<string | null>(null);
  const [showPw, setShowPw] = useState(false);
  const [mfa, setMfa] = useState<{ token: string; dest?: string } | null>(null);
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);

  const { register, handleSubmit, setValue, formState } = useForm<Form>({ resolver: zodResolver(schema) });

  if (token) return <Navigate to="/" replace />;

  const finish = (res: LoginResult) => {
    if (res.kind === 'mfa') return setMfa({ token: res.mfa_token, dest: res.destination });
    setSession({ user: res.user, access_token: res.tokens.access_token, refresh_token: res.tokens.refresh_token });
    const from = (location.state as { from?: string } | null)?.from;
    navigate(from && from !== '/login' ? from : '/', { replace: true });
  };

  const onSubmit = async (values: Form) => {
    setError(null);
    setBusy(true);
    try {
      finish(await authApi.login(values.username, values.password));
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const verifyOtp = async () => {
    setError(null);
    setBusy(true);
    try {
      finish(await authApi.verifyMfa(mfa!.token, otp));
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell>
      {mfa ? (
        <div className="space-y-5">
          <div>
            <div className="mb-3 inline-flex rounded-full bg-brand-50 p-2.5 text-brand-600">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <h1 className="text-xl font-semibold">Verify it's you</h1>
            <p className="mt-1 text-sm text-ink-muted">Enter the 6-digit code sent to {mfa.dest ?? 'your registered device'}.</p>
          </div>
          {error && <Alert tone="red">{error}</Alert>}
          <Field label="One-time code" required>
            <Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))} placeholder="••••••" className="tracking-[0.5em]" />
          </Field>
          <Button className="w-full" size="lg" loading={busy} disabled={otp.length !== 6} onClick={verifyOtp}>
            Verify and sign in
          </Button>
          <button className="w-full text-center text-sm text-ink-muted hover:text-ink" onClick={() => setMfa(null)}>
            Back to sign in
          </button>
          {env.useMockApi && <p className="text-center text-xs text-ink-muted">Demo code: 123456</p>}
        </div>
      ) : (
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-5" noValidate>
          <div>
            <h1 className="text-xl font-semibold">Sign in</h1>
            <p className="mt-1 text-sm text-ink-muted">Use your hospital account. You'll land on the dashboard for your role.</p>
          </div>
          {error && <Alert tone="red">{error}</Alert>}
          <Field label="Username or email" required error={formState.errors.username?.message} htmlFor="username">
            <Input id="username" autoComplete="username" invalid={!!formState.errors.username} {...register('username')} />
          </Field>
          <Field label="Password" required error={formState.errors.password?.message} htmlFor="password">
            <div className="relative">
              <Input id="password" type={showPw ? 'text' : 'password'} autoComplete="current-password" invalid={!!formState.errors.password} className="pr-10" {...register('password')} />
              <button type="button" className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-ink-muted" onClick={() => setShowPw((v) => !v)} aria-label={showPw ? 'Hide password' : 'Show password'}>
                {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </Field>
          <div className="flex justify-end">
            <Link to="/forgot-password" className="text-sm text-brand-600 hover:underline">
              Forgot password?
            </Link>
          </div>
          <Button type="submit" className="w-full" size="lg" loading={busy}>
            Sign in
          </Button>
          <div className="relative py-1 text-center text-xs text-ink-muted">
            <span className="relative z-10 bg-white px-2">or</span>
            <span className="absolute inset-x-0 top-1/2 h-px bg-slate-200" />
          </div>
          <Button variant="outline" className="w-full" size="lg" onClick={() => setError('Single sign-on is not configured for this environment.')}>
            Sign in with hospital SSO
          </Button>

          {env.showDemoLogins && (
            <div className="rounded-lg border border-dashed border-slate-300 p-3">
              <p className="mb-2 text-xs font-medium text-ink-soft">Demo accounts (password: Demo@123)</p>
              <div className="flex flex-wrap gap-1.5">
                {DEMO.map(([u, label]) => (
                  <button
                    key={u}
                    type="button"
                    className="rounded-md bg-slate-100 px-2 py-1 text-xs text-ink-soft hover:bg-brand-50 hover:text-brand-700"
                    onClick={() => {
                      setValue('username', u!);
                      setValue('password', 'Demo@123');
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </form>
      )}
    </AuthShell>
  );
}
