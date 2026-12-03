import { useState } from 'react';
import { Plus } from 'lucide-react';
import { employeeOptions, useEmployeeOptions } from '@/api/lookups';
import { usePermissions } from '@/auth/store';
import { Avatar, Button, ConfirmDialog, DataTable, EmptyState, Field, FormGrid, Input, Modal, PageHeader, Select, StatusBadge, Tabs, type Column } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { formatDate, formatMoney, titleCase } from '@/lib/utils';
import { useDecideEncashment, useEmployeeBalances, useEncashments, useLeaveTypes, useRequestEncashment, type EncashmentRow } from '../api';
import { LeaveTabs, fmtNum } from '../components/shared';

export default function EncashmentPage() {
  const { user, can } = usePermissions();
  const canDecide = can('leave.encashment.approve');
  const [status, setStatus] = useState('pending');
  const [open, setOpen] = useState(false);
  const [decide, setDecide] = useState<{ row: EncashmentRow; decision: 'approve' | 'reject' } | null>(null);
  const q = useEncashments(status === 'all' ? undefined : status);
  const dec = useDecideEncashment();
  const cols: Column<EncashmentRow>[] = [
    {
      key: 'emp',
      header: 'Employee',
      cell: (r) => (
        <span className="flex items-center gap-2">
          <Avatar name={r.employee?.name} size="sm" />
          <span className="font-medium text-ink">{r.employee?.name}</span>
        </span>
      ),
    },
    { key: 'type', header: 'Type', cell: (r) => r.type_code },
    { key: 'reason', header: 'Basis', cell: (r) => titleCase(r.reason) },
    { key: 'days', header: 'Days', align: 'right', cell: (r) => r.days },
    { key: 'rate', header: 'Rate / day (basic)', align: 'right', cell: (r) => formatMoney(r.rate_per_day) },
    { key: 'amt', header: 'Est. amount', align: 'right', cell: (r) => <span className="font-medium text-ink">{formatMoney(r.amount)}</span> },
    { key: 'status', header: 'Status', cell: (r) => <StatusBadge status={r.status} /> },
    { key: 'date', header: 'Requested', cell: (r) => formatDate(r.created_at) },
    {
      key: 'act',
      header: '',
      align: 'right',
      cell: (r) =>
        canDecide && r.status === 'pending' && r.employee_id !== user?.employee_id ? (
          <span className="flex justify-end gap-1">
            <Button size="sm" variant="outline" onClick={() => setDecide({ row: r, decision: 'reject' })}>
              Reject
            </Button>
            <Button size="sm" variant="success" onClick={() => setDecide({ row: r, decision: 'approve' })}>
              Approve
            </Button>
          </span>
        ) : null,
    },
  ];
  return (
    <div>
      <PageHeader
        title="Leave"
        subtitle="Encash unused encashable leave at year-end or exit — days and rate basis flow to Payroll"
        actions={
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setOpen(true)}>
            New encashment
          </Button>
        }
      />
      <LeaveTabs />
      <Tabs
        className="mb-4"
        value={status}
        onChange={setStatus}
        tabs={[
          { key: 'pending', label: 'Pending' },
          { key: 'approved', label: 'Approved' },
          { key: 'rejected', label: 'Rejected' },
          { key: 'all', label: 'All' },
        ]}
      />
      <DataTable columns={cols} rows={q.data?.items} rowKey={(r) => r.id} loading={q.isLoading} error={q.isError ? apiErrorMessage(q.error) : null} onRetry={() => q.refetch()} empty={<EmptyState title="No encashment requests" />} />
      <p className="mt-2 text-xs text-ink-muted">Amounts are estimates from the per-day basic; Payroll computes the final value in the next run / F&amp;F.</p>
      {open && <NewEncashment onClose={() => setOpen(false)} />}
      <ConfirmDialog
        open={!!decide}
        onClose={() => setDecide(null)}
        tone={decide?.decision === 'approve' ? 'success' : 'danger'}
        title={decide?.decision === 'approve' ? 'Approve encashment?' : 'Reject encashment?'}
        message={decide && (decide.decision === 'approve' ? `${decide.row.days} day(s) of ${decide.row.type_code} will be debited from ${decide.row.employee?.name}'s balance and sent to Payroll (${formatMoney(decide.row.amount)} est.).` : undefined)}
        requireReason={decide?.decision === 'reject'}
        confirmLabel={decide?.decision === 'approve' ? 'Approve' : 'Reject'}
        loading={dec.isPending}
        onConfirm={(reason) => decide && dec.mutate({ id: decide.row.id, decision: decide.decision, reason }, { onSuccess: () => setDecide(null) })}
      />
    </div>
  );
}

function NewEncashment({ onClose }: { onClose: () => void }) {
  const emps = useEmployeeOptions();
  const types = useLeaveTypes();
  const req = useRequestEncashment();
  const [f, setF] = useState({ employee_id: '', type_code: 'EL', days: '', reason: 'year_end' });
  const bal = useEmployeeBalances(f.employee_id || undefined);
  const avail = bal.data?.find((b) => b.type_code === f.type_code)?.available;
  const d = Number(f.days);
  const valid = f.employee_id && f.type_code && d > 0 && (avail === undefined || d <= avail);
  return (
    <Modal
      open
      onClose={onClose}
      title="New encashment"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!valid} loading={req.isPending} onClick={() => req.mutate({ ...f, days: d }, { onSuccess: onClose })}>
            Create request
          </Button>
        </>
      }
    >
      <FormGrid>
        <Field label="Employee" required className="sm:col-span-2">
          <Select value={f.employee_id} onChange={(e) => setF({ ...f, employee_id: e.target.value })} placeholder="Select…" options={employeeOptions(emps.data)} />
        </Field>
        <Field label="Leave type" required hint="Only encashable types">
          <Select value={f.type_code} onChange={(e) => setF({ ...f, type_code: e.target.value })} options={(types.data ?? []).filter((t) => t.encashable).map((t) => ({ value: t.code, label: t.name }))} />
        </Field>
        <Field label="Basis" required>
          <Select
            value={f.reason}
            onChange={(e) => setF({ ...f, reason: e.target.value })}
            options={[
              { value: 'year_end', label: 'Year-end' },
              { value: 'exit', label: 'Exit (F&F)' },
              { value: 'request', label: 'Employee request' },
            ]}
          />
        </Field>
        <Field label="Days" required hint={avail !== undefined ? `${fmtNum(avail)} available` : undefined} error={avail !== undefined && d > avail ? 'More than available balance' : undefined}>
          <Input type="number" step="0.5" min="0.5" value={f.days} onChange={(e) => setF({ ...f, days: e.target.value })} />
        </Field>
      </FormGrid>
    </Modal>
  );
}
