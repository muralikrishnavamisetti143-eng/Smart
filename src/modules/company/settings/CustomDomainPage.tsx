import { useEffect, useState } from 'react';
import { Copy, ExternalLink, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, Badge, Button, Card, CardHeader, ErrorState, Field, FormGrid, Input, Skeleton } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { formatDateTime } from '@/lib/utils';
import { SettingsToolbar } from './parts';
import { useDomain, useSaveDomain, useVerifyDomain, type DomainView } from './settingsApi';

function StatusChip({ status }: { status: DomainView['status'] }) {
  if (status === 'verified') return <Badge tone="green">Verified</Badge>;
  if (status === 'pending') return <Badge tone="amber">Pending verification</Badge>;
  return <Badge>Not set</Badge>;
}

function CopyButton({ value, label }: { value: string | null; label: string }) {
  if (!value) return null;
  return (
    <button
      type="button"
      aria-label={`Copy ${label}`}
      onClick={() =>
        void navigator.clipboard
          .writeText(value)
          .then(() => toast.success('Copied'))
          .catch(() => toast.error('Could not copy'))
      }
      className="ml-1 inline-flex shrink-0 rounded p-1 text-ink-muted hover:bg-slate-100 hover:text-ink"
    >
      <Copy className="h-3.5 w-3.5" />
    </button>
  );
}

/** Company Settings → Company → Custom domain: own domain (DNS-verified) and a subdomain of ours. */
export default function CustomDomainPage() {
  const { can } = usePermissions();
  const manage = can('admin.settings.manage');
  const view = useDomain();
  const save = useSaveDomain();
  const verify = useVerifyDomain();
  const [info, setInfo] = useState(false);
  const [domain, setDomain] = useState('');
  const [sub, setSub] = useState('');

  useEffect(() => {
    if (view.data) {
      setDomain(view.data.domain ?? '');
      setSub(view.data.subdomain ?? '');
    }
  }, [view.data]);

  if (view.error) return <ErrorState message={apiErrorMessage(view.error)} onRetry={() => view.refetch()} />;
  const d = view.data;
  if (!d) return <Skeleton className="h-64 w-full" />;

  const code = apiErrorCode(save.error);
  const fe = (save.error as { response?: { data?: { error?: { field_errors?: Record<string, string> } } } } | null)?.response?.data?.error?.field_errors ?? {};
  const domainErr = code === 'DOMAIN_TAKEN' ? 'Another company already uses this domain' : fe.domain;
  const subErr = code === 'SUBDOMAIN_TAKEN' ? 'This subdomain is already taken' : fe.subdomain;
  const dirty = domain.trim().toLowerCase() !== (d.domain ?? '') || sub.trim().toLowerCase() !== (d.subdomain ?? '');
  const subPreview = sub.trim().toLowerCase() || 'acme';

  return (
    <div>
      <SettingsToolbar
        title="Custom domain"
        info={
          <>
            People can open your portal at your own address. A subdomain of ours works at once. Your own domain (for example hr.yourcompany.com) needs two DNS records added at
            your domain provider; then press Verify DNS. DNS changes can take a few hours to show.
          </>
        }
        infoOpen={info}
        onInfo={() => setInfo(!info)}
      />
      <Card>
        <CardHeader title="Portal address" actions={<StatusChip status={d.status} />} />
        <FormGrid>
          <Field label="Your own domain" error={domainErr} hint="e.g. hr.yourcompany.com. Leave empty to remove.">
            <Input value={domain} onChange={(e) => setDomain(e.target.value)} disabled={!manage} maxLength={253} placeholder="hr.yourcompany.com" className="w-full" autoComplete="off" />
          </Field>
          <Field label="Subdomain" error={subErr} hint={`${subPreview} → ${subPreview}.${d.base_domain} — works at once, no DNS needed`}>
            <div className="flex items-center">
              <Input value={sub} onChange={(e) => setSub(e.target.value.toLowerCase())} disabled={!manage} maxLength={32} placeholder="acme" className="w-full min-w-0 rounded-r-none" autoComplete="off" />
              <span className="flex h-9 shrink-0 items-center rounded-r-lg border border-l-0 border-slate-300 bg-slate-50 px-2 text-xs text-ink-muted">.{d.base_domain}</span>
            </div>
          </Field>
        </FormGrid>
        {d.subdomain_url && (
          <p className="mt-3 text-sm text-ink-soft">
            Your portal:{' '}
            <a href={`https://${d.subdomain_url}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-brand-700 underline">
              {d.subdomain_url} <ExternalLink className="h-3.5 w-3.5" aria-hidden />
            </a>
          </p>
        )}
        {save.error && !domainErr && !subErr && (
          <Alert tone="red" className="mt-3">
            {apiErrorMessage(save.error)}
          </Alert>
        )}
        {manage && (
          <div className="mt-4 flex justify-end">
            <Button loading={save.isPending} disabled={!dirty} onClick={() => save.mutate({ domain: domain.trim(), subdomain: sub.trim() })}>
              Save
            </Button>
          </div>
        )}
      </Card>

      {d.domain && (
        <Card className="mt-4" padded={false}>
          <div className="p-5 pb-0">
            <CardHeader
              title={`DNS records for ${d.domain}`}
              subtitle="Add both records at your domain provider, then press Verify DNS."
              actions={
                manage ? (
                  <Button size="sm" variant={d.status === 'verified' ? 'outline' : 'primary'} icon={<RefreshCw className="h-3.5 w-3.5" />} loading={verify.isPending} onClick={() => verify.mutate()}>
                    Verify DNS
                  </Button>
                ) : undefined
              }
            />
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50">
                <tr>
                  {['Type', 'Name', 'Value'].map((h) => (
                    <th key={h} scope="col" className="whitespace-nowrap px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-ink-muted">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {d.records.map((r) => (
                  <tr key={r.type}>
                    <td className="px-4 py-2.5 font-medium text-ink">{r.type}</td>
                    <td className="px-4 py-2.5">
                      <span className="inline-flex items-center font-mono text-xs text-ink-soft">
                        <span className="break-all">{r.name}</span>
                        <CopyButton value={r.name} label={`${r.type} name`} />
                      </span>
                    </td>
                    <td className="px-4 py-2.5">
                      <span className="inline-flex items-center font-mono text-xs text-ink-soft">
                        <span className="break-all">{r.value ?? '—'}</span>
                        <CopyButton value={r.value} label={`${r.type} value`} />
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="space-y-2 p-5 pt-3">
            {d.status === 'verified' && d.verified_at && (
              <Alert tone="green">
                Verified on {formatDateTime(d.verified_at)}. Your portal works at {d.domain}.
              </Alert>
            )}
            {d.status !== 'verified' && d.last_error && <Alert tone="amber">{d.last_error}</Alert>}
            {d.last_check && <p className="text-xs text-ink-muted">Last checked {formatDateTime(d.last_check)}</p>}
          </div>
        </Card>
      )}
    </div>
  );
}
