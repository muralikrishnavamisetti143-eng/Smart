import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { apiErrorCode, apiErrorMessage, takeEndedReason } from '@/lib/http';
import { useAuth } from '@/auth/store';
import * as authApi from '@/auth/api';
import type { LoginResult } from '@/auth/api';
import { env } from '@/config/env';
import { Alert, Button, Field, Input } from '@/components/ui';
import { AuthShell } from './AuthShell';

const schema = z.object({
  username: z.string().min(1, 'Enter your username or email'),
  password: z.string().min(1, 'Enter your password'),
  company_code: z.string().optional(),
});
type Form = z.infer<typeof schema>;

export function LoginPage() {
  const token = useAuth((s) => s.accessToken);
  const setSession = useAuth((s) => s.setSession);
  const navigate = useNavigate();
  const location = useLocation();
  const [error, setError] = useState<string | null>(takeEndedReason);
  const [companies, setCompanies] = useState<{ code: string; name: string }[]>([]);
  const [pending, setPending] = useState<Form | null>(null);
  const [showPw, setShowPw] = useState(false);
  const [mfa, setMfa] = useState<{ token: string; dest?: string } | null>(null);
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);

  const { register, handleSubmit, formState } = useForm<Form>({ resolver: zodResolver(schema) });

  if (token) return <Navigate to="/" replace />;

  const finish = (res: LoginResult) => {
    if (res.kind === 'mfa') return setMfa({ token: res.mfa_token, dest: res.destination });
    setSession({ user: res.user, access_token: res.tokens.access_token, refresh_token: res.tokens.refresh_token });
    const from = (location.state as { from?: string } | null)?.from;
    navigate(from && from !== '/login' ? from : '/', { replace: true });
  };

  const signIn = async (values: Form, companyCode?: string) => {
    setError(null);
    setBusy(true);
    try {
      finish(await authApi.login(values.username, values.password, companyCode ?? (values.company_code?.trim() || undefined)));
    } catch (e) {
      if (apiErrorCode(e) === 'COMPANY_REQUIRED') {
        // The same login and password exist in several companies.
        setCompanies((e as { response: { data: { error: { details: { companies: { code: string; name: string }[] } } } } }).response.data.error.details.companies);
        setPending(values);
      } else setError(apiErrorMessage(e));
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
      ) : pending ? (
        <div className="space-y-5">
          <div>
            <h1 className="text-xl font-semibold">Choose your company</h1>
            <p className="mt-1 text-sm text-ink-muted">This login works in more than one company.</p>
          </div>
          {error && <Alert tone="red">{error}</Alert>}
          <div className="space-y-2">
            {companies.map((c) => (
              <Button key={c.code} variant="outline" size="lg" className="w-full justify-between" disabled={busy} onClick={() => signIn(pending, c.code)}>
                {c.name} <span className="text-xs text-ink-muted">{c.code}</span>
              </Button>
            ))}
          </div>
          <button className="w-full text-center text-sm text-ink-muted hover:text-ink" onClick={() => setPending(null)}>
            Back to sign in
          </button>
        </div>
      ) : (
        <form onSubmit={handleSubmit((v) => signIn(v))} className="space-y-5" noValidate>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-ink sm:text-[28px]">Welcome back</h1>
            <p className="mt-1.5 text-sm text-ink-muted">Sign in with your hospital account.</p>
          </div>
          {error && <Alert tone="red">{error}</Alert>}
          <Field label="Company code" htmlFor="company_code">
            <Input id="company_code" autoComplete="organization" placeholder="Leave blank for platform or existing accounts" className="h-11" {...register('company_code')} />
          </Field>
          <Field label="Username or email" required error={formState.errors.username?.message} htmlFor="username">
            <Input id="username" autoComplete="username" className="h-11" invalid={!!formState.errors.username} {...register('username')} />
          </Field>
          <Field label="Password" required error={formState.errors.password?.message} htmlFor="password">
            <div className="relative">
              <Input id="password" type={showPw ? 'text' : 'password'} autoComplete="current-password" invalid={!!formState.errors.password} className="h-11 pr-10" {...register('password')} />
              <button type="button" className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-ink-muted" onClick={() => setShowPw((v) => !v)} aria-label={showPw ? 'Hide password' : 'Show password'}>
                {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </Field>
          <div className="-mt-2 flex justify-end">
            <Link to="/forgot-password" className="text-sm font-medium text-brand-600 hover:underline">
              Forgot password?
            </Link>
          </div>
          <Button type="submit" className="w-full justify-center" size="lg" loading={busy}>
            Sign in
          </Button>
          <div className="relative py-1 text-center text-xs font-medium tracking-wider text-ink-muted">
            <span className="relative z-10 bg-white px-3">OR</span>
            <span className="absolute inset-x-0 top-1/2 h-px bg-slate-200" />
          </div>
          <Button variant="outline" className="w-full justify-center" size="lg" onClick={() => setError('Single sign-on is not configured for this environment.')}>
            Sign in with hospital SSO
          </Button>
        </form>
      )}
    </AuthShell>
  );
}
