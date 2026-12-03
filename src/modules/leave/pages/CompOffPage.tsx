import { useState } from 'react';
import { Plus } from 'lucide-react';
import { employeeOptions, useEmployeeOptions } from '@/api/lookups';
import { usePermissions } from '@/auth/store';
import { Can } from '@/auth/guards';
import { Avatar, Button, ConfirmDialog, DataTable, EmptyState, Field, FilterBar, FormGrid, Input, Modal, PageHeader, Select, StatusBadge, type Column } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { dayjs, formatDate } from '@/lib/utils';
import { useCompOffs, useGrantCompOff } from '../api';
import { LeaveTabs, fmtDays } from '../components/shared';
import type { CompOff } from '../types';

export default function CompOffPage() {
  const [status, setStatus] = useState('');
  const [open, setOpen] = useState(false);
  const q = useCompOffs({ status: status || undefined });
  const cols: Column<CompOff>[] = [
    {
      key: 'emp',
      header: 'Employee',
      cell: (c) => (
        <span className="flex items-center gap-2">
          <Avatar name={c.employee?.name} size="sm" />
          <span>
            <span className="block font-medium text-ink">{c.employee?.name}</span>
            <span className="block text-xs text-ink-muted">{c.employee?.department}</span>
          </span>
        </span>
      ),
    },
    { key: 'ref', header: 'Earned for', cell: (c) => c.earned_ref },
    { key: 'on', header: 'Earned on', cell: (c) => formatDate(c.earned_on) },
    { key: 'days', header: 'Days', align: 'right', cell: (c) => c.days },
    { key: 'exp', header: 'Expires', cell: (c) => formatDate(c.expiry) },
    { key: 'status', header: 'Status', cell: (c) => <StatusBadge status={c.status} label={c.status === 'expired' ? 'Lapsed' : undefined} tone={c.status === 'earned' ? 'blue' : undefined} /> },
  ];
  return (
    <div>
      <PageHeader
        title="Leave"
        subtitle="Compensatory off earned for extra duty or holiday working (expires after 90 days)"
        actions={
          <Can permission="leave.compoff.approve">
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setOpen(true)}>
              Grant comp-off
            </Button>
          </Can>
        }
      />
      <LeaveTabs />
      <FilterBar>
        <Select
          aria-label="Status"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          placeholder="All statuses"
          options={[
            { value: 'earned', label: 'Earned' },
            { value: 'redeemed', label: 'Redeemed' },
            { value: 'expired', label: 'Lapsed' },
          ]}
          className="w-48"
        />
      </FilterBar>
      <DataTable columns={cols} rows={q.data?.items} rowKey={(c) => c.id} loading={q.isLoading} error={q.isError ? apiErrorMessage(q.error) : null} onRetry={() => q.refetch()} empty={<EmptyState title="No comp-offs" description="Grant comp-off when staff work on a holiday or weekly-off." />} />
      {open && <GrantModal onClose={() => setOpen(false)} />}
    </div>
  );
}

function GrantModal({ onClose }: { onClose: () => void }) {
  const { user } = usePermissions();
  const emps = useEmployeeOptions();
  const grant = useGrantCompOff();
  const [form, setForm] = useState({ employee_id: '', earned_on: dayjs().subtract(1, 'day').format('YYYY-MM-DD'), earned_ref: '', days: '1' });
  const [confirm, setConfirm] = useState(false);
  const valid = form.employee_id && form.earned_on && form.earned_ref.trim().length >= 3;
  const name = emps.data?.find((e) => e.id === form.employee_id)?.name;
  return (
    <Modal
      open
      onClose={onClose}
      title="Grant comp-off"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!valid} onClick={() => setConfirm(true)}>
            Grant
          </Button>
        </>
      }
    >
      <FormGrid>
        <Field label="Employee" required className="sm:col-span-2">
          <Select value={form.employee_id} onChange={(e) => setForm({ ...form, employee_id: e.target.value })} placeholder="Select…" options={employeeOptions(emps.data).filter((o) => o.value !== user?.employee_id)} />
        </Field>
        <Field label="Date worked" required>
          <Input type="date" max={dayjs().format('YYYY-MM-DD')} value={form.earned_on} onChange={(e) => setForm({ ...form, earned_on: e.target.value })} />
        </Field>
        <Field label="Days" required>
          <Select
            value={form.days}
            onChange={(e) => setForm({ ...form, days: e.target.value })}
            options={[
              { value: '1', label: '1 day' },
              { value: '0.5', label: '0.5 day' },
            ]}
          />
        </Field>
        <Field label="Extra duty / holiday worked" required className="sm:col-span-2" hint="e.g. Christmas holiday duty — ICU night">
          <Input value={form.earned_ref} onChange={(e) => setForm({ ...form, earned_ref: e.target.value })} />
        </Field>
      </FormGrid>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Credit comp-off?"
        message={`${fmtDays(Number(form.days))} will be credited to ${name ?? 'the employee'}'s Comp-off balance (ledger entry).`}
        confirmLabel="Credit"
        loading={grant.isPending}
        onConfirm={() => grant.mutate({ ...form, days: Number(form.days) }, { onSuccess: () => (setConfirm(false), onClose()) })}
      />
    </Modal>
  );
}
