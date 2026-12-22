import { useState } from 'react';
import { LifeBuoy, ShieldCheck, ShieldOff } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, EmptyState, ErrorState, Field, FormGrid, Select, Skeleton, Textarea } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { formatDateTime } from '@/lib/utils';
import { SettingsToolbar } from './parts';
import { useSaveSupportAccess, useSupportAccess } from './settingsApi';

const DAYS = [1, 3, 7, 14, 30].map((d) => ({ value: String(d), label: d === 1 ? '1 day' : `${d} days` }));

/** Company Settings → Company → Support access: let the provider's support team in for a few days. */
export default function SupportAccessPage() {
  const { can } = usePermissions();
  const manage = can('admin.settings.manage');
  const view = useSupportAccess();
  const save = useSaveSupportAccess();
  const [info, setInfo] = useState(false);
  const [days, setDays] = useState('3');
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState(false);

  if (view.error) return <ErrorState message={apiErrorMessage(view.error)} onRetry={() => view.refetch()} />;
  const s = view.data;
  if (!s) return <Skeleton className="h-64 w-full" />;

  return (
    <div>
      <SettingsToolbar
        title="Support access"
        info={
          <>
            Lets the software provider&apos;s support team look into your company to fix a problem. Access ends automatically after the number of days you choose, and you can
            revoke it at any time. Every grant and revoke is recorded below.
          </>
        }
        infoOpen={info}
        onInfo={() => setInfo(!info)}
      />
      <Alert tone="blue" className="mb-4">
        Lets the software provider&apos;s support team look into your company to fix a problem. Access ends automatically.
      </Alert>
      <Card>
        <CardHeader
          title="Current status"
          actions={s.enabled ? <Badge tone="green" icon={<ShieldCheck className="h-3 w-3" aria-hidden />}>Access granted</Badge> : <Badge icon={<ShieldOff className="h-3 w-3" aria-hidden />}>No access</Badge>}
        />
        {s.enabled ? (
          <div className="space-y-3">
            <p className="text-sm text-ink-soft">
              The support team can look into your company until <span className="font-medium text-ink">{formatDateTime(s.until)}</span>.
              {s.granted_by && (
                <>
                  {' '}
                  Granted by {s.granted_by}
                  {s.granted_at ? ` on ${formatDateTime(s.granted_at)}` : ''}.
                </>
              )}
            </p>
            {s.reason && <p className="text-sm text-ink-muted">Reason: {s.reason}</p>}
            {manage && (
              <div className="flex justify-end">
                <Button variant="danger" onClick={() => setConfirm(true)}>
                  Revoke access
                </Button>
              </div>
            )}
          </div>
        ) : manage ? (
          <>
            <FormGrid>
              <Field label="Allow access for">
                <Select value={days} onChange={(e) => setDays(e.target.value)} options={DAYS} />
              </Field>
              <Field label="Reason" hint="What should the support team look at?" className="sm:col-span-2">
                <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={300} placeholder="e.g. Payslips for June do not show the overtime amount" />
              </Field>
            </FormGrid>
            {save.error && (
              <Alert tone="red" className="mt-3">
                {apiErrorMessage(save.error)}
              </Alert>
            )}
            <div className="mt-4 flex justify-end">
              <Button icon={<LifeBuoy className="h-4 w-4" />} loading={save.isPending} onClick={() => save.mutate({ enabled: true, days: Number(days), reason: reason.trim() || null }, { onSuccess: () => setReason('') })}>
                Grant access
              </Button>
            </div>
          </>
        ) : (
          <p className="text-sm text-ink-muted">The support team cannot look into your company.</p>
        )}
      </Card>

      <Card className="mt-4">
        <CardHeader title="History" subtitle="Last 10 changes" />
        {!s.history.length ? (
          <EmptyState title="Support access has never been granted" />
        ) : (
          <ul className="divide-y divide-slate-100">
            {s.history.map((h, i) => (
              <li key={`${h.at}-${i}`} className="flex flex-wrap items-start justify-between gap-2 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm text-ink">
                    <Badge tone={h.action === 'granted' ? 'green' : 'gray'}>{h.action === 'granted' ? 'Granted' : 'Revoked'}</Badge>
                    <span className="ml-2">
                      {h.by}
                      {h.action === 'granted' && h.days ? ` · ${h.days} day${h.days === 1 ? '' : 's'}` : ''}
                    </span>
                  </p>
                  {h.reason && <p className="mt-0.5 text-xs text-ink-muted">{h.reason}</p>}
                </div>
                <span className="text-xs text-ink-muted">{formatDateTime(h.at)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Revoke support access?"
        message="The support team will lose access to your company straight away."
        confirmLabel="Revoke"
        tone="danger"
        loading={save.isPending}
        onConfirm={() => save.mutate({ enabled: false }, { onSuccess: () => setConfirm(false) })}
      />
    </div>
  );
}
