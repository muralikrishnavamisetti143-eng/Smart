import { useEffect, useState } from 'react';
import { PhoneCall, Plus } from 'lucide-react';
import { Alert, Avatar, Button, ConfirmDialog, DataTable, EmptyState, Field, FilterBar, FormGrid, Input, Modal, PageHeader, Select, StatusBadge, Textarea, type Column } from '@/components/ui';
import { Can } from '@/auth/guards';
import { usePermissions } from '@/auth/store';
import { employeeOptions, toOptions, useDepartments, useEmployeeOptions } from '@/api/lookups';
import { env } from '@/config/env';
import { apiErrorMessage } from '@/lib/http';
import { dayjs, formatDateTime } from '@/lib/utils';
import { useCreateOnCall, useOnCall, useUpdateOnCall } from '../api';
import { RosterTabs } from '../components/ShiftBits';
import type { OnCallSchedule } from '../types';

const STATUS_LABEL: Record<string, string> = { called_in: 'Called in' };

export function OnCallPage() {
  const { can } = usePermissions();
  const deps = useDepartments();
  const [dep, setDep] = useState('');
  const [from, setFrom] = useState(dayjs().subtract(7, 'day').format('YYYY-MM-DD'));
  const [to, setTo] = useState(dayjs().add(21, 'day').format('YYYY-MM-DD'));
  const q = useOnCall('manage', { department_id: dep || undefined, from, to });
  const upd = useUpdateOnCall();
  const [creating, setCreating] = useState(false);
  const [confirm, setConfirm] = useState<{ o: OnCallSchedule; status: OnCallSchedule['status'] } | null>(null);
  const edit = can('roster.oncall.manage');

  const cols: Column<OnCallSchedule>[] = [
    {
      key: 'emp',
      header: 'Employee',
      cell: (o) => (
        <div className="flex items-center gap-2">
          <Avatar name={o.employee?.name} size="sm" />
          <div>
            <p className="font-medium text-ink">{o.employee?.name}</p>
            <p className="text-xs text-ink-muted">{o.employee?.designation}</p>
          </div>
        </div>
      ),
    },
    { key: 'dep', header: 'Department', cell: (o) => o.department_name },
    { key: 'start', header: 'From', cell: (o) => formatDateTime(o.start) },
    { key: 'end', header: 'To', cell: (o) => formatDateTime(o.end) },
    { key: 'hrs', header: 'Hours', align: 'right', cell: (o) => Math.round(dayjs(o.end).diff(o.start, 'minute') / 6) / 10 },
    { key: 'note', header: 'Note', cell: (o) => <span className="text-xs">{o.note || '—'}</span> },
    { key: 'status', header: 'Status', cell: (o) => <StatusBadge status={o.status} label={STATUS_LABEL[o.status]} tone={o.status === 'called_in' ? 'purple' : undefined} /> },
    {
      key: 'act',
      header: '',
      align: 'right',
      cell: (o) =>
        edit && o.status === 'scheduled' ? (
          <div className="flex justify-end gap-1">
            <Button size="sm" variant="outline" onClick={() => setConfirm({ o, status: 'called_in' })}>
              Called in
            </Button>
            <Button size="sm" variant="ghost" className="text-red-600" onClick={() => setConfirm({ o, status: 'cancelled' })}>
              Cancel
            </Button>
          </div>
        ) : edit && o.status === 'called_in' ? (
          <Button size="sm" variant="outline" onClick={() => setConfirm({ o, status: 'completed' })}>
            Mark completed
          </Button>
        ) : null,
    },
  ];

  return (
    <div>
      <PageHeader
        title="On-call schedule"
        subtitle="Standby windows carry the on-call allowance; a call-in converts to worked time for rest, caps and overtime."
        actions={
          <Can permission="roster.oncall.manage">
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)}>
              Schedule on-call
            </Button>
          </Can>
        }
      />
      <RosterTabs />
      <FilterBar>
        <Select aria-label="Department" value={dep} onChange={(e) => setDep(e.target.value)} options={toOptions((deps.data ?? []).filter((d) => d.clinical))} placeholder="All departments" />
        <Input type="date" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} />
        <Input type="date" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} />
      </FilterBar>
      <DataTable
        columns={cols}
        rows={q.data}
        rowKey={(o) => o.id}
        loading={q.isLoading}
        error={q.isError ? apiErrorMessage(q.error) : null}
        onRetry={() => q.refetch()}
        empty={<EmptyState title="No on-call windows in this period" icon={PhoneCall} action={edit ? <Button onClick={() => setCreating(true)}>Schedule on-call</Button> : undefined} />}
      />
      <ConfirmDialog
        open={!!confirm}
        onClose={() => setConfirm(null)}
        loading={upd.isPending}
        tone={confirm?.status === 'cancelled' ? 'danger' : 'primary'}
        title={confirm?.status === 'called_in' ? 'Record call-in?' : confirm?.status === 'cancelled' ? 'Cancel on-call window?' : 'Mark on-call completed?'}
        message={
          confirm?.status === 'called_in'
            ? `${confirm.o.employee?.name} was called in. The window converts to worked time and counts toward rest, hour caps and overtime.`
            : confirm?.status === 'cancelled'
              ? `${confirm?.o.employee?.name} will be notified that the on-call window is cancelled.`
              : 'The window will be closed.'
        }
        confirmLabel={confirm?.status === 'called_in' ? 'Record call-in' : confirm?.status === 'cancelled' ? 'Cancel window' : 'Complete'}
        onConfirm={() => confirm && upd.mutate({ id: confirm.o.id, status: confirm.status }, { onSuccess: () => setConfirm(null) })}
      />
      <CreateOnCallModal open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}

function CreateOnCallModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { user } = usePermissions();
  const deps = useDepartments();
  const [dep, setDep] = useState(user?.department_id ?? '');
  const emps = useEmployeeOptions({ department_id: dep || undefined });
  const create = useCreateOnCall();
  const sat = dayjs().day(6);
  const [emp, setEmp] = useState('');
  const [start, setStart] = useState(sat.format('YYYY-MM-DD') + 'T20:00');
  const [end, setEnd] = useState(sat.add(1, 'day').format('YYYY-MM-DD') + 'T08:00');
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (open) setErr(null);
  }, [open]);
  const iso = (v: string) => dayjs.tz(v, env.timezone).toISOString();
  const submit = () => {
    setErr(null);
    if (!(end > start)) return setErr('End must be after start');
    create.mutate({ department_id: dep, employee_id: emp, start: iso(start), end: iso(end), note }, { onSuccess: onClose, onError: (e) => setErr(apiErrorMessage(e)) });
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Schedule on-call"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={create.isPending} disabled={!dep || !emp}>
            Schedule
          </Button>
        </>
      }
    >
      {err && (
        <Alert tone="red" className="mb-3">
          {err}
        </Alert>
      )}
      <FormGrid cols={1}>
        <Field label="Department" required>
          <Select
            value={dep}
            onChange={(e) => {
              setDep(e.target.value);
              setEmp('');
            }}
            options={toOptions((deps.data ?? []).filter((d) => d.clinical))}
            placeholder="Select"
          />
        </Field>
        <Field label="Employee" required>
          <Select value={emp} onChange={(e) => setEmp(e.target.value)} options={employeeOptions(emps.data)} placeholder={emps.isLoading ? 'Loading…' : 'Select employee'} />
        </Field>
        <FormGrid>
          <Field label="From" required hint={`Times in ${env.timezone}`}>
            <Input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
          </Field>
          <Field label="To" required>
            <Input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
          </Field>
        </FormGrid>
        <Field label="Note">
          <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Weekend ICU standby" />
        </Field>
      </FormGrid>
    </Modal>
  );
}
