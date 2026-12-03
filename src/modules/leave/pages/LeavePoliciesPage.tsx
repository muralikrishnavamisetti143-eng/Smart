import { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { useGrades } from '@/api/lookups';
import { Alert, Badge, Button, Checkbox, DataTable, Drawer, EmptyState, Field, FormGrid, Input, PageHeader, Select, StatusBadge, type Column } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { titleCase } from '@/lib/utils';
import { leaveApi, useLeavePolicies, useLeaveTypes, useSaveLeavePolicy, useSaveLeaveType } from '../api';
import { LeaveTabs, TONES, toneOf } from '../components/shared';
import type { LeavePolicy, LeaveType } from '../types';
import type { AxiosError } from 'axios';
import type { ApiErrorBody } from '@/types/common';

const EMP_TYPES = ['permanent', 'contract', 'visiting_consultant', 'locum', 'intern', 'outsourced'];

type Row = LeaveType & { policy?: LeavePolicy };

export default function LeavePoliciesPage() {
  const types = useLeaveTypes();
  const policies = useLeavePolicies();
  const [edit, setEdit] = useState<Row | 'new' | null>(null);
  const rows: Row[] = (types.data ?? []).map((t) => ({ ...t, policy: policies.data?.find((p) => p.type_code === t.code) }));
  const cols: Column<Row>[] = [
    {
      key: 'name',
      header: 'Leave type',
      cell: (r) => (
        <span className="flex items-center gap-2">
          <Badge tone={toneOf(r.color)}>{r.code}</Badge>
          <span className="font-medium text-ink">{r.name}</span>
        </span>
      ),
    },
    { key: 'ent', header: 'Entitlement', align: 'right', cell: (r) => (r.policy?.entitlement ? `${r.policy.entitlement} d/yr` : '—') },
    { key: 'acc', header: 'Accrual', cell: (r) => (r.policy ? (r.policy.accrual.method === 'monthly' ? `Monthly ${r.policy.accrual.rate}` : titleCase(r.policy.accrual.method)) : '—') },
    { key: 'cf', header: 'Carry fwd cap', align: 'right', cell: (r) => r.policy?.carry_forward_cap || '—' },
    { key: 'notice', header: 'Min notice', align: 'right', cell: (r) => (r.policy?.min_notice_days ? `${r.policy.min_notice_days} d` : '—') },
    {
      key: 'flags',
      header: 'Rules',
      cell: (r) => (
        <span className="flex flex-wrap gap-1">
          {!r.paid && <Badge tone="gray">Unpaid</Badge>}
          {r.encashable && <Badge tone="purple">Encashable</Badge>}
          {r.half_day_allowed && <Badge tone="blue">Half-day</Badge>}
          {r.policy?.allow_negative && <Badge tone="amber">Negative ≤ {r.policy.negative_limit}</Badge>}
          {r.policy?.docs_required && <Badge tone="teal">Docs {r.policy.docs_required_after_days ? `> ${r.policy.docs_required_after_days} d` : 'required'}</Badge>}
          {r.confidential && <Badge tone="red">Confidential</Badge>}
        </span>
      ),
    },
    { key: 'v', header: 'Version', cell: (r) => (r.policy ? `v${r.policy.version} · ${r.policy.effective_from}` : '—') },
    { key: 'st', header: 'Status', cell: (r) => <StatusBadge status={r.status} /> },
  ];
  return (
    <div>
      <PageHeader
        title="Leave"
        subtitle="Leave types and their policies. Edits create a new effective-dated version."
        actions={
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEdit('new')}>
            New leave type
          </Button>
        }
      />
      <LeaveTabs />
      <DataTable
        columns={cols}
        rows={types.data && policies.data ? rows : undefined}
        rowKey={(r) => r.id}
        loading={types.isLoading || policies.isLoading}
        error={types.isError || policies.isError ? apiErrorMessage(types.error ?? policies.error) : null}
        onRetry={() => (types.refetch(), policies.refetch())}
        onRowClick={(r) => setEdit(r)}
        empty={<EmptyState title="No leave types configured" />}
      />
      {edit && <PolicyDrawer row={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

const blankPolicy = (code: string): Omit<LeavePolicy, 'id' | 'version' | 'updated_at'> => ({
  type_code: code,
  entitlement: 0,
  accrual: { method: 'annual', rate: 0, pro_rata: true, start_from: 'doj' },
  carry_forward_cap: 0,
  encashable: false,
  encash_max_days: 0,
  eligibility: { grades: [], employment_types: [], genders: [], min_tenure_days: 0, exclude_probation: false },
  min_notice_days: 0,
  max_days_per_request: null,
  allow_negative: false,
  negative_limit: 0,
  docs_required: false,
  docs_required_after_days: 0,
  half_day_allowed: false,
  count_calendar_days: false,
  effective_from: new Date().toISOString().slice(0, 10),
});

function PolicyDrawer({ row, onClose }: { row: Row | null; onClose: () => void }) {
  const grades = useGrades();
  const saveType = useSaveLeaveType();
  const savePolicy = useSaveLeavePolicy();
  const [t, setT] = useState({ code: row?.code ?? '', name: row?.name ?? '', paid: row?.paid ?? true, confidential: row?.confidential ?? false, color: row?.color ?? 'blue', status: row?.status ?? 'active' });
  const [p, setP] = useState(() => (row?.policy ? { ...row.policy } : blankPolicy(row?.code ?? '')));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  useEffect(() => setErrors({}), [row]);

  const num = (v: string) => (v === '' ? 0 : Number(v));
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const busy = saveType.isPending || savePolicy.isPending;

  const submit = async () => {
    setFormError(null);
    setErrors({});
    if (!t.code.trim() || !t.name.trim()) return setErrors({ code: !t.code.trim() ? 'Required' : '', name: !t.name.trim() ? 'Required' : '' });
    try {
      const typeData = { ...t, code: t.code.trim().toUpperCase(), encashable: p.encashable, half_day_allowed: p.half_day_allowed };
      const saved = await saveType.mutateAsync({ id: row?.id, data: typeData });
      const policyId = row?.policy?.id;
      const { id: _i, version: _v, updated_at: _u, ...data } = p as LeavePolicy;
      await savePolicy.mutateAsync({ id: policyId ?? (await findPolicyId(saved.code)), data: { ...data, type_code: saved.code } });
      onClose();
    } catch (e) {
      const fe = (e as AxiosError<ApiErrorBody>)?.response?.data?.error?.field_errors;
      if (fe) setErrors(fe);
      setFormError(apiErrorMessage(e));
    }
  };

  return (
    <Drawer
      open
      onClose={onClose}
      width="xl"
      title={row ? `Edit ${row.name}` : 'New leave type'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={busy} onClick={submit}>
            Save {row ? 'new version' : 'leave type'}
          </Button>
        </>
      }
    >
      <div className="space-y-6">
        {formError && <Alert tone="red">{formError}</Alert>}
        <section>
          <h3 className="mb-3 text-sm font-semibold text-ink">Leave type</h3>
          <FormGrid cols={3}>
            <Field label="Code" required error={errors.code}>
              <Input value={t.code} disabled={!!row} onChange={(e) => setT({ ...t, code: e.target.value })} maxLength={6} />
            </Field>
            <Field label="Name" required error={errors.name} className="lg:col-span-2">
              <Input value={t.name} onChange={(e) => setT({ ...t, name: e.target.value })} />
            </Field>
            <Field label="Colour">
              <Select value={t.color} onChange={(e) => setT({ ...t, color: e.target.value })} options={TONES.map((c) => ({ value: c, label: titleCase(c) }))} />
            </Field>
            <Field label="Status">
              <Select
                value={t.status}
                onChange={(e) => setT({ ...t, status: e.target.value as LeaveType['status'] })}
                options={[
                  { value: 'active', label: 'Active' },
                  { value: 'inactive', label: 'Inactive' },
                ]}
              />
            </Field>
          </FormGrid>
          <div className="mt-3 flex flex-wrap gap-4">
            <Checkbox label="Paid" checked={t.paid} onChange={(e) => setT({ ...t, paid: e.target.checked })} />
            <Checkbox label="Confidential (hide reason from managers)" checked={t.confidential} onChange={(e) => setT({ ...t, confidential: e.target.checked })} />
          </div>
        </section>

        <section>
          <h3 className="mb-3 text-sm font-semibold text-ink">Entitlement &amp; accrual</h3>
          <FormGrid cols={3}>
            <Field label="Entitlement (days / year)" error={errors.entitlement}>
              <Input type="number" min="0" step="0.5" value={p.entitlement} onChange={(e) => setP({ ...p, entitlement: num(e.target.value) })} />
            </Field>
            <Field label="Accrual method">
              <Select
                value={p.accrual.method}
                onChange={(e) => setP({ ...p, accrual: { ...p.accrual, method: e.target.value as LeavePolicy['accrual']['method'] } })}
                options={[
                  { value: 'monthly', label: 'Monthly' },
                  { value: 'annual', label: 'Annual (1 Jan)' },
                  { value: 'upfront', label: 'Up-front entitlement' },
                  { value: 'none', label: 'None (earned / unpaid)' },
                ]}
              />
            </Field>
            <Field label="Accrual rate" error={errors['accrual.rate']} hint={p.accrual.method === 'monthly' ? 'Days per month (× 12 = entitlement)' : 'Days per credit'}>
              <Input type="number" min="0" step="0.25" value={p.accrual.rate} onChange={(e) => setP({ ...p, accrual: { ...p.accrual, rate: num(e.target.value) } })} />
            </Field>
            <Field label="Accrue from">
              <Select
                value={p.accrual.start_from}
                onChange={(e) => setP({ ...p, accrual: { ...p.accrual, start_from: e.target.value as 'doj' | 'confirmation' } })}
                options={[
                  { value: 'doj', label: 'Date of joining' },
                  { value: 'confirmation', label: 'Confirmation' },
                ]}
              />
            </Field>
            <Field label="Carry-forward cap" error={errors.carry_forward_cap} hint="Excess lapses at year-end">
              <Input type="number" min="0" value={p.carry_forward_cap} onChange={(e) => setP({ ...p, carry_forward_cap: num(e.target.value) })} />
            </Field>
            <Field label="Effective from">
              <Input type="date" value={p.effective_from} onChange={(e) => setP({ ...p, effective_from: e.target.value })} />
            </Field>
          </FormGrid>
          <div className="mt-3 flex flex-wrap gap-4">
            <Checkbox label="Pro-rata for mid-year joiners" checked={p.accrual.pro_rata} onChange={(e) => setP({ ...p, accrual: { ...p.accrual, pro_rata: e.target.checked } })} />
            <Checkbox label="Count calendar days (don't exclude holidays / offs)" checked={p.count_calendar_days} onChange={(e) => setP({ ...p, count_calendar_days: e.target.checked })} />
          </div>
        </section>

        <section>
          <h3 className="mb-3 text-sm font-semibold text-ink">Application rules</h3>
          <FormGrid cols={3}>
            <Field label="Minimum notice (days)">
              <Input type="number" min="0" value={p.min_notice_days} onChange={(e) => setP({ ...p, min_notice_days: num(e.target.value) })} />
            </Field>
            <Field label="Max days per request" hint="Blank = no limit">
              <Input type="number" min="0" value={p.max_days_per_request ?? ''} onChange={(e) => setP({ ...p, max_days_per_request: e.target.value === '' ? null : Number(e.target.value) })} />
            </Field>
            <Field label="Document required after (days)" hint="0 = always when required">
              <Input type="number" min="0" disabled={!p.docs_required} value={p.docs_required_after_days} onChange={(e) => setP({ ...p, docs_required_after_days: num(e.target.value) })} />
            </Field>
            <Field label="Negative balance limit" error={errors.negative_limit}>
              <Input type="number" min="0" step="0.5" disabled={!p.allow_negative} value={p.negative_limit} onChange={(e) => setP({ ...p, negative_limit: num(e.target.value) })} />
            </Field>
            <Field label="Max encashable days / year" error={errors.encash_max_days}>
              <Input type="number" min="0" disabled={!p.encashable} value={p.encash_max_days} onChange={(e) => setP({ ...p, encash_max_days: num(e.target.value) })} />
            </Field>
          </FormGrid>
          <div className="mt-3 flex flex-wrap gap-4">
            <Checkbox label="Half-day allowed" checked={p.half_day_allowed} onChange={(e) => setP({ ...p, half_day_allowed: e.target.checked })} />
            <Checkbox label="Document required" checked={p.docs_required} onChange={(e) => setP({ ...p, docs_required: e.target.checked })} />
            <Checkbox label="Allow negative balance" checked={p.allow_negative} onChange={(e) => setP({ ...p, allow_negative: e.target.checked })} />
            <Checkbox label="Encashable (maps to Payroll leave-encashment component)" checked={p.encashable} onChange={(e) => setP({ ...p, encashable: e.target.checked })} />
          </div>
        </section>

        <section>
          <h3 className="mb-3 text-sm font-semibold text-ink">Eligibility</h3>
          <p className="mb-2 text-xs text-ink-muted">Leave a group empty to allow everyone.</p>
          <Field label="Grades">
            <div className="flex flex-wrap gap-3">
              {(grades.data ?? []).map((g) => (
                <Checkbox key={g.id} label={`${g.code} · ${g.name}`} checked={p.eligibility.grades.includes(g.code)} onChange={() => setP({ ...p, eligibility: { ...p.eligibility, grades: toggle(p.eligibility.grades, g.code) } })} />
              ))}
            </div>
          </Field>
          <Field label="Employment types" className="mt-3">
            <div className="flex flex-wrap gap-3">
              {EMP_TYPES.map((et) => (
                <Checkbox key={et} label={titleCase(et)} checked={p.eligibility.employment_types.includes(et)} onChange={() => setP({ ...p, eligibility: { ...p.eligibility, employment_types: toggle(p.eligibility.employment_types, et) } })} />
              ))}
            </div>
          </Field>
          <FormGrid cols={3} className="mt-3">
            <Field label="Gender">
              <Select
                value={p.eligibility.genders.join(',')}
                onChange={(e) => setP({ ...p, eligibility: { ...p.eligibility, genders: e.target.value ? e.target.value.split(',') : [] } })}
                options={[
                  { value: '', label: 'All' },
                  { value: 'female', label: 'Female' },
                  { value: 'male', label: 'Male' },
                ]}
              />
            </Field>
            <Field label="Minimum tenure (days)">
              <Input type="number" min="0" value={p.eligibility.min_tenure_days} onChange={(e) => setP({ ...p, eligibility: { ...p.eligibility, min_tenure_days: num(e.target.value) } })} />
            </Field>
          </FormGrid>
          <Checkbox className="mt-3" label="Not available during probation / internship" checked={p.eligibility.exclude_probation} onChange={(e) => setP({ ...p, eligibility: { ...p.eligibility, exclude_probation: e.target.checked } })} />
        </section>
      </div>
    </Drawer>
  );
}

/** New types may get an auto-created blank policy server-side; find it to update. */
const findPolicyId = (code: string) => leaveApi.findPolicyId(code);
