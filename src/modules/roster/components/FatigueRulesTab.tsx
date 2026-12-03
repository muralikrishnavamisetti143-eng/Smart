import { useEffect, useState, type ChangeEvent } from 'react';
import { Lock } from 'lucide-react';
import { Alert, Button, Card, CardHeader, Checkbox, ErrorState, Field, FormGrid, Input, Skeleton } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { fromNow } from '@/lib/utils';
import { ruleErrorInfo, useFatigueRules, useSaveFatigueRules } from '../api';
import type { FatigueRules } from '../types';

export function FatigueRulesTab() {
  const { can } = usePermissions();
  const manage = can('roster.rules.manage');
  const q = useFatigueRules();
  const save = useSaveFatigueRules();
  const [v, setV] = useState<FatigueRules | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (q.data) setV(q.data);
  }, [q.data]);

  if (q.isLoading || (!v && !q.isError)) return <Skeleton className="h-72 w-full" />;
  if (q.isError || !v) return <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />;

  const num = (k: keyof FatigueRules) => (e: ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: Number(e.target.value) });
  const ov = (k: keyof FatigueRules['overridable']) => (e: ChangeEvent<HTMLInputElement>) => setV({ ...v, overridable: { ...v.overridable, [k]: e.target.checked } });
  const submit = () => {
    setErr(null);
    setFe({});
    save.mutate(v, {
      onError: (e) => {
        setFe(ruleErrorInfo(e).fieldErrors ?? {});
        setErr(apiErrorMessage(e));
      },
    });
  };

  return (
    <div className="grid gap-5 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <CardHeader title="Fatigue & fairness rules" subtitle={`Applied to every assignment, auto-schedule and swap. Last updated ${fromNow(v.updated_at)}${v.updated_by ? ` by ${v.updated_by}` : ''}.`} />
        {err && (
          <Alert tone="red" className="mb-3">
            {err}
          </Alert>
        )}
        <fieldset disabled={!manage}>
          <FormGrid>
            <Field label="Minimum rest between shifts (hours)" required error={fe.min_rest_hours} hint="REST_VIOLATION when the gap is shorter">
              <Input type="number" min={6} max={24} value={v.min_rest_hours} onChange={num('min_rest_hours')} />
            </Field>
            <Field label="Maximum consecutive nights" required error={fe.max_consecutive_nights} hint="CONSECUTIVE_NIGHTS_EXCEEDED">
              <Input type="number" min={1} max={14} value={v.max_consecutive_nights} onChange={num('max_consecutive_nights')} />
            </Field>
            <Field label="Weekly hour cap — policy (hours)" required error={fe.weekly_hour_cap} hint="HOUR_CAP_EXCEEDED (overridable if allowed)">
              <Input type="number" min={1} value={v.weekly_hour_cap} onChange={num('weekly_hour_cap')} />
            </Field>
            <Field label="Weekly hour cap — legal maximum (hours)" required error={fe.legal_weekly_hour_cap} hint="Never overridable">
              <Input type="number" min={1} value={v.legal_weekly_hour_cap} onChange={num('legal_weekly_hour_cap')} />
            </Field>
            <Field label="Max consecutive working days before a weekly off" required error={fe.max_consecutive_days}>
              <Input type="number" min={1} max={14} value={v.max_consecutive_days} onChange={num('max_consecutive_days')} />
            </Field>
          </FormGrid>
          <div className="mt-5">
            <p className="mb-2 text-sm font-semibold text-ink">Manager may override with a reason (audited)</p>
            <div className="grid gap-2 sm:grid-cols-2">
              <Checkbox checked={v.overridable.rest} onChange={ov('rest')} label="Minimum rest" />
              <Checkbox checked={v.overridable.consecutive_nights} onChange={ov('consecutive_nights')} label="Consecutive nights" />
              <Checkbox checked={v.overridable.hour_cap} onChange={ov('hour_cap')} label="Policy hour cap (up to legal max)" />
              <Checkbox checked={v.overridable.coverage} onChange={ov('coverage')} label="Coverage below minimum (publish)" />
            </div>
          </div>
        </fieldset>
        {manage && (
          <div className="mt-5 flex justify-end">
            <Button onClick={submit} loading={save.isPending}>
              Save rules
            </Button>
          </div>
        )}
      </Card>
      <Card>
        <CardHeader title="How rules are enforced" />
        <ul className="space-y-3 text-sm text-ink-soft">
          <li>Every cell edit is validated on the server; violations are shown with the reason.</li>
          <li>Overridable rules prompt for a reason; the override is stored on the assignment and in the audit log.</li>
          <li className="flex gap-2">
            <Lock className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" aria-hidden />
            Blocked staff (lapsed credential, suspension), approved leave, double-booking and the legal hour maximum are hard limits.
          </li>
          <li>Night shifts crossing midnight count once on their business date.</li>
        </ul>
      </Card>
    </div>
  );
}
