import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { changePassword } from '@/auth/api';
import { useAuth } from '@/auth/store';
import { Alert, Button, Field, Input } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { AuthShell } from './AuthShell';

/** Required after the first sign-in with a one-time password; Super Admins also open it from their menu. */
export function ChangePasswordPage() {
  const { accessToken, user, logout } = useAuth();
  const navigate = useNavigate();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!accessToken) return <Navigate to="/login" replace />;
  const forced = !!user?.must_change_password;
  const mismatch = !!again && again !== next;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await changePassword(current, next);
      toast.success('Password changed');
      navigate('/', { replace: true });
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell>
      <form onSubmit={submit} className="space-y-5">
        <div>
          <h1 className="text-xl font-semibold">{forced ? 'Choose your own password' : 'Change password'}</h1>
          <p className="mt-1 text-sm text-ink-muted">
            {forced ? `You signed in with a one-time password. Set your own to continue${user?.company ? ` to ${user.company.name}` : ''}.` : user?.email}
          </p>
        </div>
        {error && <Alert tone="red">{error}</Alert>}
        <Field label={forced ? 'One-time password' : 'Current password'} required htmlFor="cp-cur">
          <Input id="cp-cur" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </Field>
        <Field label="New password" required htmlFor="cp-new" hint="At least 8 characters with upper- and lower-case letters, a number and a symbol.">
          <Input id="cp-new" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        </Field>
        <Field label="Repeat new password" required htmlFor="cp-again" error={mismatch ? 'The passwords do not match' : undefined}>
          <Input id="cp-again" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} invalid={mismatch} />
        </Field>
        <Button type="submit" size="lg" className="w-full justify-center" loading={busy} disabled={!current || !next || next !== again}>
          Save password
        </Button>
        <button
          type="button"
          className="w-full text-center text-sm text-ink-muted hover:text-ink"
          onClick={() => {
            if (!forced) return navigate(-1);
            logout();
            navigate('/login', { replace: true });
          }}
        >
          {forced ? 'Sign out' : 'Cancel'}
        </button>
      </form>
    </AuthShell>
  );
}
