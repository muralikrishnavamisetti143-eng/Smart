import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { CheckCircle2, XCircle } from 'lucide-react';
import { http, apiErrorCode, apiErrorMessage } from '@/lib/http';
import { Alert, Button, Field, Input, Spinner } from '@/components/ui';
import { AuthShell } from './AuthShell';

interface InviteInfo {
  email: string;
  name: string | null;
  expires_at: string;
  company: { code: string | null; name: string | null };
}

/** Public: set the first password from an invitation link (Administration → Users → Invite). */
export function AcceptInvitePage() {
  const { token = '' } = useParams();
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [loadError, setLoadError] = useState<{ code: string | null; message: string } | null>(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const mismatch = !!confirm && confirm !== password;

  useEffect(() => {
    let live = true;
    http
      .get<InviteInfo>(`/auth/invite/${encodeURIComponent(token)}`)
      .then((r) => live && setInfo(r.data))
      .catch((e) => live && setLoadError({ code: apiErrorCode(e) ?? null, message: apiErrorMessage(e) }));
    return () => {
      live = false;
    };
  }, [token]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await http.post('/auth/accept-invite', { token, password });
      setDone(true);
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell>
      {done ? (
        <div className="space-y-4 text-center">
          <div className="mx-auto inline-flex rounded-full bg-emerald-50 p-3 text-emerald-600">
            <CheckCircle2 className="h-6 w-6" aria-hidden />
          </div>
          <h1 className="text-xl font-semibold">Your account is ready</h1>
          <p className="text-sm text-ink-muted">Sign in with {info?.email} and the password you just set.</p>
          <Link to="/login" className="inline-block text-sm font-medium text-brand-600 hover:underline">
            Go to sign in
          </Link>
        </div>
      ) : loadError ? (
        <div className="space-y-4 text-center">
          <div className="mx-auto inline-flex rounded-full bg-red-50 p-3 text-red-600">
            <XCircle className="h-6 w-6" aria-hidden />
          </div>
          <h1 className="text-xl font-semibold">{loadError.code === 'invite_expired' ? 'This invitation has expired' : 'This link is not valid'}</h1>
          <p className="text-sm text-ink-muted">{loadError.message} If you already set your password, just sign in.</p>
          <Link to="/login" className="inline-block text-sm font-medium text-brand-600 hover:underline">
            Go to sign in
          </Link>
        </div>
      ) : !info ? (
        <div className="flex justify-center py-10">
          <Spinner className="h-6 w-6" />
        </div>
      ) : (
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (password === confirm) void submit();
          }}
        >
          <div>
            <h1 className="text-xl font-semibold">Welcome{info.name ? `, ${info.name}` : ''}</h1>
            <p className="mt-1 text-sm text-ink-muted">
              You've been invited to {info.company.name ?? 'the HR portal'}. Choose a password to activate your account.
            </p>
          </div>
          {error && <Alert tone="red">{error}</Alert>}
          <Field label="Login" htmlFor="ai-email">
            <Input id="ai-email" value={info.email} readOnly disabled autoComplete="username" />
          </Field>
          <Field label="Password" required htmlFor="ai-new" hint="8+ characters with upper, lower, number and symbol">
            <Input id="ai-new" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
          </Field>
          <Field label="Confirm password" required htmlFor="ai-confirm" error={mismatch ? 'Passwords do not match' : undefined}>
            <Input id="ai-confirm" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} invalid={mismatch} />
          </Field>
          <Button type="submit" className="w-full" size="lg" loading={busy} disabled={!password || password !== confirm}>
            Set password & activate
          </Button>
          <Link to="/login" className="block text-center text-sm text-ink-muted hover:text-ink">
            Back to sign in
          </Link>
        </form>
      )}
    </AuthShell>
  );
}
