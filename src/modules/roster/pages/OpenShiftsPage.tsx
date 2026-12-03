import { useEffect, useState } from 'react';
import { CalendarPlus, Megaphone, UserCheck } from 'lucide-react';
import { Alert, Avatar, Badge, Button, ConfirmDialog, DataTable, Drawer, EmptyState, Field, FormGrid, Input, Modal, PageHeader, Select, StatusBadge, Tabs, Textarea, type Column } from '@/components/ui';
import { Can } from '@/auth/guards';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { dayjs, fromNow } from '@/lib/utils';
import { useCreateOpenShift, useOpenShiftAction, useOpenShifts, useRosters, useShifts } from '../api';
import { RosterTabs, ShiftChip } from '../components/ShiftBits';
import type { OpenShift } from '../types';

export function OpenShiftsPage() {
  const { can, user } = usePermissions();
  const [status, setStatus] = useState('open');
  const q = useOpenShifts('manage', status === 'all' ? undefined : status);
  const shifts = useShifts();
  const act = useOpenShiftAction();
  const [creating, setCreating] = useState(false);
  const [viewId, setViewId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ o: OpenShift; action: 'confirm' | 'escalate' | 'cancel'; employee_id?: string; name?: string } | null>(null);
  const shiftBy = (c: string) => shifts.data?.find((s) => s.code === c);
  const view = q.data?.find((o) => o.id === viewId) ?? null;
  const manage = can('roster.openshift.manage');

  const cols: Column<OpenShift>[] = [
    { key: 'date', header: 'Date', cell: (o) => <span className="font-medium text-ink">{dayjs(o.date).format('ddd DD MMM')}</span> },
    { key: 'shift', header: 'Shift', cell: (o) => <ShiftChip shift={shiftBy(o.shift_code)} code={o.shift_code} /> },
    { key: 'dep', header: 'Department', cell: (o) => o.department_name },
    { key: 'elig', header: 'Eligibility', cell: (o) => (o.eligibility.cadre ? `Any ${o.eligibility.cadre}` : 'Any staff') },
    {
      key: 'vol',
      header: 'Volunteers',
      cell: (o) =>
        o.status === 'filled' ? (
          <span className="inline-flex items-center gap-1 text-sm">
            <UserCheck className="h-4 w-4 text-emerald-600" aria-hidden /> {o.filled_employee?.name}
          </span>
        ) : (
          <Badge tone={o.volunteers.length ? 'blue' : 'gray'}>{o.volunteers.length} volunteer(s)</Badge>
        ),
    },
    { key: 'status', header: 'Status', cell: (o) => <StatusBadge status={o.status} /> },
    { key: 'age', header: 'Published', cell: (o) => fromNow(o.created_at) },
  ];

  return (
    <div>
      <PageHeader
        title="Open shifts"
        subtitle="Publish an uncovered shift → eligible staff volunteer → confirm one. No eligible volunteer? Escalate for manual assignment."
        actions={
          <Can permission="roster.openshift.manage">
            <Button icon={<CalendarPlus className="h-4 w-4" />} onClick={() => setCreating(true)}>
              Publish open shift
            </Button>
          </Can>
        }
      />
      <RosterTabs />
      <Tabs
        className="mb-4"
        value={status}
        onChange={setStatus}
        tabs={[
          { key: 'open', label: 'Open' },
          { key: 'escalated', label: 'Escalated' },
          { key: 'filled', label: 'Filled' },
          { key: 'all', label: 'All' },
        ]}
      />
      <DataTable
        columns={cols}
        rows={q.data}
        rowKey={(o) => o.id}
        loading={q.isLoading}
        error={q.isError ? apiErrorMessage(q.error) : null}
        onRetry={() => q.refetch()}
        onRowClick={(o) => setViewId(o.id)}
        empty={<EmptyState title="No open shifts" description="Publish a shift that needs cover so eligible staff can volunteer." icon={Megaphone} action={manage ? <Button onClick={() => setCreating(true)}>Publish open shift</Button> : undefined} />}
      />

      <Drawer
        open={!!view}
        onClose={() => setViewId(null)}
        title={view ? `${view.shift_code} · ${dayjs(view.date).format('ddd DD MMM YYYY')}` : ''}
        footer={
          view && manage && (view.status === 'open' || view.status === 'escalated') ? (
            <>
              <Button variant="outline" onClick={() => setConfirm({ o: view, action: 'cancel' })}>
                Cancel shift
              </Button>
              {view.status === 'open' && (
                <Button variant="secondary" onClick={() => setConfirm({ o: view, action: 'escalate' })}>
                  Escalate
                </Button>
              )}
            </>
          ) : undefined
        }
      >
        {view && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <ShiftChip shift={shiftBy(view.shift_code)} code={view.shift_code} />
              <StatusBadge status={view.status} />
              <span className="text-sm text-ink-muted">{view.department_name}</span>
            </div>
            {view.note && <p className="text-sm text-ink-soft">{view.note}</p>}
            {view.status === 'filled' && <Alert tone="green">Filled by {view.filled_employee?.name}. Other volunteers were notified.</Alert>}
            {view.status === 'escalated' && <Alert tone="amber">Escalated — assign someone directly in the roster, or confirm a late volunteer.</Alert>}
            <div>
              <p className="mb-2 text-sm font-semibold text-ink">Volunteers ({view.volunteers.length})</p>
              {view.volunteers.length === 0 ? (
                <EmptyState title="No volunteers yet" description="Eligible staff were notified when this shift was published." />
              ) : (
                <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                  {view.volunteers.map((v) => (
                    <li key={v.employee_id} className="flex items-start justify-between gap-3 px-3 py-2.5">
                      <div className="flex min-w-0 items-start gap-2">
                        <Avatar name={v.employee?.name} size="sm" />
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-ink">{v.employee?.name}</p>
                          <p className="text-xs text-ink-muted">
                            {v.employee?.designation} · {v.employee?.department} · volunteered {fromNow(v.at)}
                          </p>
                          {v.eligible ? <StatusBadge status="ok" label="Eligible — rules pass" /> : <p className="mt-0.5 text-xs text-red-600">{v.issues?.join(' · ')}</p>}
                        </div>
                      </div>
                      {manage && (view.status === 'open' || view.status === 'escalated') && (
                        <Button size="sm" variant="success" disabled={!v.eligible || v.employee_id === user?.employee_id} onClick={() => setConfirm({ o: view, action: 'confirm', employee_id: v.employee_id, name: v.employee?.name })}>
                          Confirm
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </Drawer>

      <ConfirmDialog
        open={!!confirm}
        onClose={() => setConfirm(null)}
        loading={act.isPending}
        tone={confirm?.action === 'confirm' ? 'success' : confirm?.action === 'cancel' ? 'danger' : 'primary'}
        title={confirm?.action === 'confirm' ? `Confirm ${confirm.name}?` : confirm?.action === 'escalate' ? 'Escalate open shift?' : 'Cancel open shift?'}
        message={
          confirm?.action === 'confirm'
            ? `${confirm.name} will be rostered for ${confirm.o.shift_code} on ${dayjs(confirm.o.date).format('ddd DD MMM')}. Other volunteers are told the shift is taken.`
            : confirm?.action === 'escalate'
              ? 'The department head is alerted that no eligible volunteer is available and manual assignment is needed.'
              : 'Volunteers will no longer be able to take this shift.'
        }
        confirmLabel={confirm?.action === 'confirm' ? 'Confirm volunteer' : confirm?.action === 'escalate' ? 'Escalate' : 'Cancel shift'}
        onConfirm={() => confirm && act.mutate({ id: confirm.o.id, action: confirm.action, employee_id: confirm.employee_id }, { onSuccess: () => setConfirm(null) })}
      />
      <CreateOpenShiftModal open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}

function CreateOpenShiftModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const rosters = useRosters();
  const shifts = useShifts('active');
  const create = useCreateOpenShift();
  const today = dayjs().format('YYYY-MM-DD');
  const [rosterId, setRosterId] = useState('');
  const [date, setDate] = useState(today);
  const [shift, setShift] = useState('');
  const [cadre, setCadre] = useState('nurse');
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setErr(null);
      setNote('');
    }
  }, [open]);
  const current = (rosters.data?.items ?? []).filter((r) => r.end_date >= today);
  const roster = current.find((r) => r.id === rosterId);
  const submit = () => {
    setErr(null);
    create.mutate({ roster_id: rosterId, date, shift_code: shift, eligibility: { cadre: cadre || null, designation_ids: [] }, note }, { onSuccess: onClose, onError: (e) => setErr(apiErrorMessage(e)) });
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Publish open shift"
      description="Eligible staff (same facility, matching cadre, not blocked) are notified and can volunteer."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={create.isPending} disabled={!rosterId || !shift || !date}>
            Publish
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
        <Field label="Roster" required>
          <Select
            value={rosterId}
            onChange={(e) => {
              setRosterId(e.target.value);
              const r = current.find((x) => x.id === e.target.value);
              if (r) setDate(r.start_date > today ? r.start_date : today);
            }}
            options={current.map((r) => ({ value: r.id, label: `${r.department_name} · ${dayjs(r.start_date).format('DD MMM')}–${dayjs(r.end_date).format('DD MMM')} (${r.status})` }))}
            placeholder={rosters.isLoading ? 'Loading…' : 'Select roster'}
          />
        </Field>
        <FormGrid>
          <Field label="Date" required>
            <Input type="date" value={date} min={roster && roster.start_date > today ? roster.start_date : today} max={roster?.end_date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Shift" required>
            <Select value={shift} onChange={(e) => setShift(e.target.value)} options={(shifts.data ?? []).map((s) => ({ value: s.code, label: `${s.code} · ${s.name} (${s.start}–${s.end})` }))} placeholder="Select" />
          </Field>
        </FormGrid>
        <Field label="Eligible cadre">
          <Select
            value={cadre}
            onChange={(e) => setCadre(e.target.value)}
            options={[
              { value: 'nurse', label: 'Nurses' },
              { value: 'doctor', label: 'Doctors' },
              { value: 'technician', label: 'Technicians' },
              { value: 'support', label: 'Support staff' },
            ]}
            placeholder="Any staff"
          />
        </Field>
        <Field label="Note to staff">
          <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Cover for sick call-off" />
        </Field>
      </FormGrid>
    </Modal>
  );
}
