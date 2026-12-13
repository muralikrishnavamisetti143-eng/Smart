import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Alert, Button, Modal } from '@/components/ui';

export interface OneTimeLogin {
  email: string;
  temporary_password: string;
}

/** The password is shown once and never stored in readable form. */
export function OneTimeLoginModal({ login, title, onClose }: { login: OneTimeLogin | null; title: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  if (!login) return null;
  const copy = async () => {
    await navigator.clipboard.writeText(`Login: ${login.email}\nOne-time password: ${login.temporary_password}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <Modal open onClose={onClose} title={title} footer={<Button onClick={onClose}>Done</Button>}>
      <Alert tone="amber">Copy this now: the password is not shown again. They must choose their own password at the first sign-in.</Alert>
      <dl className="mt-4 space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm">
        <div>
          <dt className="text-xs text-ink-muted">Login</dt>
          <dd className="break-all font-medium">{login.email}</dd>
        </div>
        <div>
          <dt className="text-xs text-ink-muted">One-time password</dt>
          <dd className="break-all font-mono text-base" data-testid="temp-password">
            {login.temporary_password}
          </dd>
        </div>
      </dl>
      <Button variant="outline" className="mt-3" icon={copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} onClick={copy}>
        {copied ? 'Copied' : 'Copy login details'}
      </Button>
    </Modal>
  );
}
