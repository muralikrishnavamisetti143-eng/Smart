import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CalendarClock, History, Pencil, Play, Plus, RotateCcw, Trash2, Users } from 'lucide-react';
import { Alert, Badge, Button, Checkbox, ConfirmDialog, DataTable, Drawer, EmptyState, Field, FormGrid, Input, Modal, PageHeader, Select, Skeleton, StatusBadge, Tabs, Textarea } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { formatDateTime } from '@/lib/utils';
import { useDeleteSchedule, useDistributionLists, useReportCatalog, useRetryRun, useRunScheduleNow, useSaveList, useSaveSchedule, useScheduleRuns, useSchedules, type ScheduleInput } from '../api';
import type { Cadence, DistributionList, Schedule } from '../types';

const CADENCES: { value: Cadence; label: string }[] = [
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'period_end', label: 'Period end (after payroll close)' },
  { value: 'one_off', label: 'One-off' },
];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((d, i) => ({ value: String(i), label: d }));

export function cadenceLabel(s: Pick<Schedule, 'cadence' | 'time' | 'weekday' | 'day_of_month' | 'run_on'>) {
  switch (s.cadence) {
    case 'daily':
      return `Daily at ${s.time}`;
    case 'weekly':
      return `Every ${WEEKDAYS[s.weekday ?? 1]?.label} at ${s.time}`;
    case 'monthly':
      return `Monthly on day ${s.day_of_month ?? 1} at ${s.time}`;
    case 'period_end':
      return `Period end at ${s.time}`;
    default:
      return `Once on ${s.run_on ?? '—'} at ${s.time}`;
  }
}

const empty = (report_id = ''): ScheduleInput => ({ report_id, name: '', cadence: 'weekly', time: '08:00', weekday: 1, day_of_month: 1, run_on: null, formats: ['xlsx'], recipients: [], distribution_list_id: null, burst_by: null, active: true });

function ScheduleModal({ open, onClose, existing, presetReport }: { open: boolean; onClose: () => void; existing?: Schedule | null; presetReport?: string }) {
  const catalog = useReportCatalog();
  const lists = useDistributionLists();
  const save = useSaveSchedule();
  const [f, setF] = useState<ScheduleInput>(empty());
  const [emails, setEmails] = useState('');
  const [err, setErr] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!open) return;
    setErr({});
    if (existing) {
      const { id, report_id, name, cadence, time, weekday, day_of_month, run_on, formats, recipients, distribution_list_id, burst_by, active } = existing;
      setF({ id, report_id, name, cadence, time, weekday, day_of_month, run_on, formats, recipients, distribution_list_id, burst_by, active });
      setEmails(recipients.join(', '));
    } else {
      const r = catalog.data?.find((x) => x.id === presetReport);
      setF({ ...empty(presetReport ?? ''), name: r ? `${r.name} — scheduled` : '' });
      setEmails('');
    }
  }, [open, existing, presetReport, catalog.data]);
  const submit = () => {
    const recipients = emails.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
    const e: Record<string, string> = {};
    if (!f.name.trim()) e.name = 'Required';
    if (!f.report_id) e.report_id = 'Choose a report';
    if (!f.formats.length) e.formats = 'Pick at least one format';
    if (f.cadence === 'one_off' && !f.run_on) e.run_on = 'Pick a date';
    if (!f.distribution_list_id && !recipients.length) e.recipients = 'Add recipients or choose a distribution list';
    const bad = recipients.find((r) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r));
    if (bad) e.recipients = `Invalid email: ${bad}`;
    setErr(e);
    if (Object.keys(e).length) return;
    save.mutate({ ...f, recipients }, { onSuccess: onClose });
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={existing ? 'Edit schedule' : 'New schedule'}
      description="Parameters are fixed at schedule time; the report runs as you (owner) and respects each recipient's scope when bursting."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={save.isPending}>
            Save schedule
          </Button>
        </>
      }
    >
      <FormGrid>
        <Field label="Name" required error={err.name} className="sm:col-span-2">
          <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Monthly Board Pack" />
        </Field>
        <Field label="Report" required error={err.report_id} className="sm:col-span-2">
          <Select value={f.report_id} onChange={(e) => setF({ ...f, report_id: e.target.value })} options={(catalog.data ?? []).map((r) => ({ value: r.id, label: r.name }))} placeholder="Select report" />
        </Field>
        <Field label="Cadence" required>
          <Select value={f.cadence} onChange={(e) => setF({ ...f, cadence: e.target.value as Cadence })} options={CADENCES} />
        </Field>
        <Field label="Time (facility timezone)" required>
          <Input type="time" value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} />
        </Field>
        {f.cadence === 'weekly' && (
          <Field label="Day of week">
            <Select value={String(f.weekday ?? 1)} onChange={(e) => setF({ ...f, weekday: Number(e.target.value) })} options={WEEKDAYS} />
          </Field>
        )}
        {f.cadence === 'monthly' && (
          <Field label="Day of month">
            <Input type="number" min={1} max={28} value={f.day_of_month ?? 1} onChange={(e) => setF({ ...f, day_of_month: Number(e.target.value) })} />
          </Field>
        )}
        {f.cadence === 'one_off' && (
          <Field label="Run on" required error={err.run_on}>
            <Input type="date" value={f.run_on ?? ''} onChange={(e) => setF({ ...f, run_on: e.target.value })} />
          </Field>
        )}
        <Field label="Burst by" hint="One output per slice, each sent to that slice's recipients">
          <Select value={f.burst_by ?? ''} onChange={(e) => setF({ ...f, burst_by: (e.target.value || null) as Schedule['burst_by'] })} options={[{ value: 'facility', label: 'Facility' }, { value: 'department', label: 'Department' }]} placeholder="No bursting" />
        </Field>
        <fieldset className="sm:col-span-2">
          <legend className="mb-1.5 text-xs font-medium text-ink-soft">Formats</legend>
          <div className="flex gap-4">
            {(['pdf', 'xlsx', 'csv'] as const).map((fm) => (
              <Checkbox key={fm} label={fm === 'xlsx' ? 'Excel' : fm.toUpperCase()} checked={f.formats.includes(fm)} onChange={(e) => setF({ ...f, formats: e.target.checked ? [...f.formats, fm] : f.formats.filter((x) => x !== fm) })} />
            ))}
          </div>
          {err.formats && <p className="mt-1 text-xs text-red-600">{err.formats}</p>}
        </fieldset>
        <Field label="Distribution list">
          <Select value={f.distribution_list_id ?? ''} onChange={(e) => setF({ ...f, distribution_list_id: e.target.value || null })} options={(lists.data ?? []).map((l) => ({ value: l.id, label: `${l.name} (${l.members.length})` }))} placeholder="None" />
        </Field>
        <Field label="Additional recipients" error={err.recipients} hint="Comma-separated emails">
          <Input value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="name@cityhospital.example" />
        </Field>
        <div className="sm:col-span-2">
          <Checkbox label="Active" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />
        </div>
      </FormGrid>
    </Modal>
  );
}

function RunsDrawer({ schedule, onClose }: { schedule: Schedule | null; onClose: () => void }) {
  const runs = useScheduleRuns(schedule?.id);
  const retry = useRetryRun();
  return (
    <Drawer open={!!schedule} onClose={onClose} title={`Run history — ${schedule?.name ?? ''}`} width="lg">
      {runs.isLoading ? (
        <Skeleton className="h-48" />
      ) : !runs.data?.length ? (
        <EmptyState icon={History} title="No runs yet" />
      ) : (
        <ul className="space-y-4">
          {runs.data.map((r) => (
            <li key={r.id} className="rounded-lg border border-slate-200 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-medium text-ink">{formatDateTime(r.started_at)}</p>
                  <p className="text-xs text-ink-muted">{r.row_count} rows</p>
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge status={r.status === 'partial' ? 'warning' : r.status} label={r.status === 'partial' ? 'Partial delivery' : undefined} />
                  {r.deliveries.some((d) => d.status === 'failed') && schedule && (
                    <Button size="sm" variant="outline" icon={<RotateCcw className="h-3.5 w-3.5" />} loading={retry.isPending} onClick={() => retry.mutate({ scheduleId: schedule.id, runId: r.id })}>
                      Retry failed
                    </Button>
                  )}
                </div>
              </div>
              <ul className="mt-2 divide-y divide-slate-100 text-xs">
                {r.deliveries.map((d, i) => (
                  <li key={`${i}-${d.recipient}`} className="flex items-center justify-between gap-2 py-1.5">
                    <span className="truncate">{d.recipient}</span>
                    <span className="flex items-center gap-2">
                      {d.error && <span className="text-red-700">{d.error}</span>}
                      <StatusBadge status={d.status === 'delivered' ? 'completed' : 'failed'} label={d.status === 'delivered' ? 'Delivered' : 'Failed'} />
                    </span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </Drawer>
  );
}

function ListModal({ open, onClose, existing }: { open: boolean; onClose: () => void; existing?: DistributionList | null }) {
  const save = useSaveList();
  const [name, setName] = useState('');
  const [members, setMembers] = useState('');
  const [scope, setScope] = useState('All facilities');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setName(existing?.name ?? '');
      setMembers(existing?.members.join('\n') ?? '');
      setScope(existing?.facility_scope ?? 'All facilities');
      setErr(null);
    }
  }, [open, existing]);
  const submit = () => {
    const list = members.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
    if (!name.trim()) return setErr('Name is required');
    if (!list.length) return setErr('Add at least one member');
    const bad = list.find((m) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(m));
    if (bad) return setErr(`Invalid email: ${bad}`);
    save.mutate({ id: existing?.id, name: name.trim(), members: list, facility_scope: scope }, { onSuccess: onClose });
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={existing ? 'Edit distribution list' : 'New distribution list'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {err && <Alert tone="red">{err}</Alert>}
        <Field label="Name" required>
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Members" required hint="One email per line">
          <Textarea rows={5} value={members} onChange={(e) => setMembers(e.target.value)} />
        </Field>
        <Field label="Facility scope">
          <Input value={scope} onChange={(e) => setScope(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

export function SchedulesPage() {
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') ?? 'schedules';
  const preset = sp.get('report') ?? undefined;
  const q = useSchedules();
  const lists = useDistributionLists();
  const del = useDeleteSchedule();
  const runNow = useRunScheduleNow();
  const [edit, setEdit] = useState<Schedule | null | undefined>(preset ? null : undefined);
  const [runs, setRuns] = useState<Schedule | null>(null);
  const [remove, setRemove] = useState<Schedule | null>(null);
  const [listEdit, setListEdit] = useState<DistributionList | null | undefined>(undefined);

  return (
    <div>
      <PageHeader
        title="Scheduled reports"
        subtitle="Automated runs with distribution. Partial deliveries are never marked successful; failed recipients can be retried."
        actions={
          tab === 'schedules' ? (
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEdit(null)}>
              New schedule
            </Button>
          ) : (
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setListEdit(null)}>
              New list
            </Button>
          )
        }
      />
      <Tabs
        className="mb-4"
        value={tab}
        onChange={(k) => setSp({ tab: k }, { replace: true })}
        tabs={[
          { key: 'schedules', label: 'Schedules', count: q.data?.length },
          { key: 'lists', label: 'Distribution lists', count: lists.data?.length },
        ]}
      />
      {tab === 'schedules' ? (
        <DataTable
          rows={q.data}
          rowKey={(s) => s.id}
          loading={q.isLoading}
          error={q.error ? apiErrorMessage(q.error) : null}
          onRetry={() => q.refetch()}
          empty={<EmptyState icon={CalendarClock} title="No schedules yet" action={<Button onClick={() => setEdit(null)}>Create a schedule</Button>} />}
          columns={[
            { key: 'n', header: 'Schedule', cell: (s) => <div><p className="font-medium text-ink">{s.name}</p><p className="text-xs text-ink-muted">{s.report_name} · owner {s.owner_name}</p></div> },
            { key: 'c', header: 'Frequency', cell: (s) => <div><p className="text-sm">{cadenceLabel(s)}</p>{s.burst_by && <p className="text-xs text-ink-muted">Burst by {s.burst_by}</p>}</div> },
            { key: 'f', header: 'Formats', cell: (s) => <div className="flex gap-1">{s.formats.map((x) => <Badge key={x}>{x === 'xlsx' ? 'Excel' : x.toUpperCase()}</Badge>)}</div> },
            { key: 'r', header: 'Recipients', cell: (s) => <div className="text-xs">{s.distribution_list_name && <p className="flex items-center gap-1"><Users className="h-3 w-3" aria-hidden />{s.distribution_list_name}</p>}{s.recipients.length > 0 && <p className="text-ink-muted">{s.recipients.length} address(es)</p>}</div> },
            { key: 'nx', header: 'Next run', cell: (s) => (s.active ? formatDateTime(s.next_run) : <StatusBadge status="draft" label="Paused" />) },
            {
              key: 'l',
              header: 'Last run',
              cell: (s) =>
                s.last_run ? (
                  <div>
                    <StatusBadge status={s.last_run.status === 'partial' ? 'warning' : s.last_run.status} label={s.last_run.status === 'partial' ? 'Partial' : undefined} />
                    <p className="mt-0.5 text-xs text-ink-muted">
                      {s.last_run.delivered} delivered{s.last_run.failed ? ` · ${s.last_run.failed} failed` : ''}
                    </p>
                  </div>
                ) : (
                  <span className="text-ink-muted">Never</span>
                ),
            },
            {
              key: 'a',
              header: '',
              cell: (s) => (
                <div className="flex gap-1">
                  <Button size="icon" variant="ghost" aria-label="Run now" title="Run now" onClick={() => runNow.mutate(s.id)} disabled={runNow.isPending}>
                    <Play className="h-4 w-4" />
                  </Button>
                  <Button size="icon" variant="ghost" aria-label="Run history" title="Run history" onClick={() => setRuns(s)}>
                    <History className="h-4 w-4" />
                  </Button>
                  <Button size="icon" variant="ghost" aria-label="Edit" title="Edit" onClick={() => setEdit(s)}>
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button size="icon" variant="ghost" aria-label="Delete" title="Delete" onClick={() => setRemove(s)}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ),
            },
          ]}
        />
      ) : (
        <DataTable
          rows={lists.data}
          rowKey={(l) => l.id}
          loading={lists.isLoading}
          error={lists.error ? apiErrorMessage(lists.error) : null}
          onRetry={() => lists.refetch()}
          onRowClick={(l) => setListEdit(l)}
          empty={<EmptyState icon={Users} title="No distribution lists" />}
          columns={[
            { key: 'n', header: 'Name', cell: (l) => <span className="font-medium text-ink">{l.name}</span> },
            { key: 'm', header: 'Members', cell: (l) => <span className="text-xs">{l.members.slice(0, 3).join(', ')}{l.members.length > 3 ? ` +${l.members.length - 3}` : ''}</span> },
            { key: 's', header: 'Facility scope', cell: (l) => l.facility_scope },
          ]}
        />
      )}
      <ScheduleModal
        open={edit !== undefined}
        onClose={() => {
          setEdit(undefined);
          if (preset) setSp({}, { replace: true });
        }}
        existing={edit}
        presetReport={preset}
      />
      <RunsDrawer schedule={runs} onClose={() => setRuns(null)} />
      <ListModal open={listEdit !== undefined} onClose={() => setListEdit(undefined)} existing={listEdit} />
      <ConfirmDialog
        open={!!remove}
        onClose={() => setRemove(null)}
        title="Delete schedule?"
        message={`“${remove?.name}” will stop running. Past outputs are kept until their retention date.`}
        tone="danger"
        confirmLabel="Delete"
        loading={del.isPending}
        onConfirm={() => remove && del.mutate(remove.id, { onSuccess: () => setRemove(null) })}
      />
    </div>
  );
}
