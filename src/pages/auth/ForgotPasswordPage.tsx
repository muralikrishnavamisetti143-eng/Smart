import { useState } from 'react';
import { Link } from 'react-router-dom';
import { MailCheck } from 'lucide-react';
import { http, apiErrorMessage } from '@/lib/http';
import { Alert, Button, Field, Input } from '@/components/ui';
import { AuthShell } from './AuthShell';

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await http.post('/auth/forgot-password', { email });
      setSent(true);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell>
      {sent ? (
        <div className="space-y-4 text-center">
          <div className="mx-auto inline-flex rounded-full bg-emerald-50 p-3 text-emerald-600">
            <MailCheck className="h-6 w-6" />
          </div>
          <h1 className="text-xl font-semibold">Check your email</h1>
          <p className="text-sm text-ink-muted">If an account exists for {email}, we've sent a link to reset your password.</p>
          <Link to="/login" className="inline-block text-sm text-brand-600 hover:underline">
            Back to sign in
          </Link>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-5">
          <div>
            <h1 className="text-xl font-semibold">Reset your password</h1>
            <p className="mt-1 text-sm text-ink-muted">Enter your work email and we'll send you a reset link.</p>
          </div>
          {error && <Alert tone="red">{error}</Alert>}
          <Field label="Work email" required>
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
          </Field>
          <Button type="submit" className="w-full" size="lg" loading={busy} disabled={!email}>
            Send reset link
          </Button>
          <Link to="/login" className="block text-center text-sm text-ink-muted hover:text-ink">
            Back to sign in
          </Link>
        </form>
      )}
    </AuthShell>
  );
}
