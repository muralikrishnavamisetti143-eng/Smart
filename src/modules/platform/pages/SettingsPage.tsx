import { useEffect, useState } from 'react';
import { Button, Card, CardHeader, ErrorState, Field, FormGrid, Input, PageHeader, Skeleton } from '@/components/ui';
import { apiErrorMessage, http } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { PLATFORM_KEYS, usePlatformSettings, type PlatformSettings } from '../api';

export default function SettingsPage() {
  const q = usePlatformSettings();
  const [f, setF] = useState<PlatformSettings | null>(null);
  useEffect(() => {
    if (q.data) setF(q.data);
  }, [q.data]);
  const save = useApiMutation(
    async () => {
      const { gst_percent, trial_days, support_email, support_phone } = f!;
      return (await http.put('/platform/settings', { gst_percent, trial_days, support_email, support_phone })).data;
    },
    { success: 'Settings saved', invalidate: PLATFORM_KEYS },
  );
  return (
    <div className="max-w-3xl">
      <PageHeader title="Tax & Billing" subtitle="Applies to every company from the next calculation." />
      {q.error ? (
        <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
      ) : !f ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <Card>
          <CardHeader
            title="Billing and support"
            actions={
              <Button loading={save.isPending} disabled={JSON.stringify(f) === JSON.stringify(q.data)} onClick={() => save.mutate()}>
                Save
              </Button>
            }
          />
          <FormGrid>
            <Field label="GST (%)" htmlFor="st-gst" hint="Added to every subscription amount">
              <Input id="st-gst" inputMode="decimal" value={f.gst_percent} onChange={(e) => setF({ ...f, gst_percent: e.target.value })} />
            </Field>
            <Field label="Free trial (days)" htmlFor="st-trial">
              <Input id="st-trial" type="number" min={1} max={365} value={f.trial_days} onChange={(e) => setF({ ...f, trial_days: Number(e.target.value) })} />
            </Field>
            <Field label="Support e-mail" htmlFor="st-mail" hint="Shown to company administrators">
              <Input id="st-mail" type="email" value={f.support_email} onChange={(e) => setF({ ...f, support_email: e.target.value })} />
            </Field>
            <Field label="Support phone" htmlFor="st-phone">
              <Input id="st-phone" value={f.support_phone} onChange={(e) => setF({ ...f, support_phone: e.target.value })} />
            </Field>
          </FormGrid>
        </Card>
      )}
    </div>
  );
}
