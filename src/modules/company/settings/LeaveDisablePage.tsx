import { useState } from 'react';
import { Pencil } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, Button, Checkbox, DataTable, EmptyState, Field, FormGrid, Input, Modal, Select, Textarea, type Column } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { formatDate } from '@/lib/utils';
import { SettingsToolbar, Switch, today } from './parts';
import { useAllDepartments, useBlackouts, useLeaveTypeRefs, useOrgFacilities, useSaveBlackout, type Blackout } from './settingsApi';

const fmt = (d: string) => formatDate(d, 'DD MMM YYYY');

/** Company Settings → Leave & Holidays → Leave disable: dates on which new leave requests are refused. */
export default function LeaveDisablePage() {
  const { can } = usePermissions();
  const manage = can('leave.policy.manage');
  const list = useBlackouts();
  const types = useLeaveTypeRefs();
  const depts = useAllDepartments();
  const facs = useOrgFacilities();
  const save = useSaveBlackout();
  const [q, setQ] = useState('');
  const [info, setInfo] = useState(false);
  const [editing, setEditing] = useState<Blackout | 'new' | null>(null);
  const typeName = new Map((types.data ?? []).map((t) => [t.code, t.name]));
  const deptName = new Map((depts.data ?? []).map((d) => [d.id, d.name]));
  const facName = new Map((facs.data ?? []).map((f) => [f.id, f.name]));
  const rows = (list.data ?? []).filter((b) => !q || `${b.name} ${b.reason ?? ''}`.toLowerCase().includes(q.toLowerCase()));

  const cols: Column<Blackout>[] = [
    { key: 'name', header: 'Name', cell: (b) => <span className="font-medium text-ink">{b.name}</span> },
    { key: 'dates', header: 'Dates', cell: (b) => <span className="whitespace-nowrap">{b.from_date === b.to_date ? fmt(b.from_date) : `${fmt(b.from_date)} – ${fmt(b.to_date)}`}</span> },
    {
      key: 'scope',
      header: 'Applies to',
      cell: (b) => (
        <div className="max-w-xs text-xs">
          <p>
            <span className="text-ink-muted">Leave: </span>
            {b.leave_type_codes.length ? b.leave_type_codes.map((c) => typeName.get(c) ?? c).join(', ') : 'All'}
          </p>
          <p>
            <span className="text-ink-muted">Departments: </span>
            {b.department_ids.length ? b.department_ids.map((d) => deptName.get(d) ?? '?').join(', ') : 'All'}
          </p>
          {b.facility_id && (
            <p>
              <span className="text-ink-muted">Location: </span>
              {facName.get(b.facility_id) ?? '—'}
            </p>
          )}
        </div>
      ),
    },
    { key: 'reason', header: 'Reason', cell: (b) => (b.reason ? <span className="line-clamp-2 max-w-xs">{b.reason}</span> : <span className="text-ink-muted">—</span>) },
    { key: 'status', header: 'Status', cell: (b) => (b.active ? 'Active' : <span className="text-ink-muted">Inactive</span>) },
    {
      key: 'a',
      header: 'Action',
      cell: (b) => (
        <div className="flex items-center gap-2">
          <Switch
            on={b.active}
            label={`${b.active ? 'Switch off' : 'Switch on'} ${b.name}`}
            disabled={!manage || save.isPending}
            onChange={() => save.mutate({ id: b.id, active: !b.active }, { onError: (e) => toast.error(apiErrorMessage(e)) })}
          />
          {manage && <Button size="sm" variant="ghost" aria-label={`Edit ${b.name}`} icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEditing(b)} />}
        </div>
      ),
    },
  ];

  return (
    <div>
      <SettingsToolbar
        title="Leave disable"
        onAdd={manage ? () => setEditing('new') : undefined}
        info={
          <>
            Stop leave on certain dates, for example during an audit or an inspection. New leave requests touching these dates are refused; requests already submitted are not
            changed. Leave the leave types or departments empty to apply to all of them.
          </>
        }
        infoOpen={info}
        onInfo={() => setInfo(!info)}
        search={q}
        onSearch={setQ}
      />
      <DataTable
        columns={cols}
        rows={rows}
        rowKey={(b) => b.id}
        loading={list.isLoading}
        error={list.error ? apiErrorMessage(list.error) : null}
        onRetry={list.refetch}
        empty={<EmptyState title="No leave-disable periods" description="Add dates on which nobody may apply for leave." action={manage ? <Button onClick={() => setEditing('new')}>Add New</Button> : undefined} />}
      />
      {editing && <BlackoutModal item={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function toggleIn(list: string[], v: string) {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

function BlackoutModal({ item, onClose }: { item: Blackout | null; onClose: () => void }) {
  const types = useLeaveTypeRefs();
  const depts = useAllDepartments();
  const facs = useOrgFacilities();
  const save = useSaveBlackout();
  const [name, setName] = useState(item?.name ?? '');
  const [from, setFrom] = useState(item?.from_date ?? today());
  const [to, setTo] = useState(item?.to_date ?? today());
  const [codes, setCodes] = useState<string[]>(item?.leave_type_codes ?? []);
  const [deptIds, setDeptIds] = useState<string[]>(item?.department_ids ?? []);
  const [facility, setFacility] = useState(item?.facility_id ?? '');
  const [reason, setReason] = useState(item?.reason ?? '');
  const rangeErr = from && to && to < from ? 'The end date must be on or after the start date' : undefined;
  const valid = name.trim().length >= 2 && !!from && !!to && !rangeErr;
  const deptList = (depts.data ?? []).filter((d) => (d.active || deptIds.includes(d.id)) && (!facility || d.facility_id === facility)).sort((a, b) => a.name.localeCompare(b.name));

  const submit = () =>
    save.mutate(
      { id: item?.id, name: name.trim(), from_date: from, to_date: to, leave_type_codes: codes, department_ids: deptIds, facility_id: facility || null, reason: reason.trim() || null },
      { onSuccess: onClose },
    );

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={item ? `Edit ${item.name}` : 'Add leave-disable period'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={!valid} onClick={submit}>
            Save
          </Button>
        </>
      }
    >
      <FormGrid>
        <Field label="Name" required className="sm:col-span-2">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="e.g. NABH inspection week" autoFocus />
        </Field>
        <Field label="From" required>
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-full" />
        </Field>
        <Field label="To" required error={rangeErr}>
          <Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className="w-full" />
        </Field>
        {(facs.data?.length ?? 0) > 1 && (
          <Field label="Work location" className="sm:col-span-2">
            <Select value={facility} onChange={(e) => setFacility(e.target.value)} placeholder="All locations" options={(facs.data ?? []).map((f) => ({ value: f.id, label: f.name }))} />
          </Field>
        )}
        <Field label="Leave types" hint={codes.length ? `${codes.length} selected` : 'None selected = all leave types'} className="sm:col-span-2">
          <div className="flex max-h-36 flex-wrap gap-x-4 gap-y-2 overflow-y-auto rounded-lg border border-slate-200 p-3">
            {(types.data ?? []).map((t) => (
              <Checkbox key={t.code} checked={codes.includes(t.code)} onChange={() => setCodes(toggleIn(codes, t.code))} label={t.name} />
            ))}
            {types.data && !types.data.length && <span className="text-xs text-ink-muted">No leave types</span>}
          </div>
        </Field>
        <Field label="Departments" hint={deptIds.length ? `${deptIds.length} selected` : 'None selected = all departments'} className="sm:col-span-2">
          <div className="grid max-h-44 grid-cols-1 gap-2 overflow-y-auto rounded-lg border border-slate-200 p-3 sm:grid-cols-2">
            {deptList.map((d) => (
              <Checkbox key={d.id} checked={deptIds.includes(d.id)} onChange={() => setDeptIds(toggleIn(deptIds, d.id))} label={d.name} />
            ))}
          </div>
        </Field>
        <Field label="Reason" hint="Shown to people whose request is refused" className="sm:col-span-2">
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={300} />
        </Field>
      </FormGrid>
      {save.error && (
        <Alert tone="red" className="mt-3">
          {apiErrorMessage(save.error)}
        </Alert>
      )}
    </Modal>
  );
}
