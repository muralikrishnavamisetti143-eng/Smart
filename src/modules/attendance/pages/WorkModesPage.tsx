import { useEffect, useState } from 'react';
import { Pencil, UsersRound } from 'lucide-react';
import { Alert, Badge, Button, Card, Checkbox, ConfirmDialog, DataTable, Drawer, EmptyState, Field, FilterBar, Input, PageHeader, SearchInput, Select, Tabs, type Column } from '@/components/ui';
import { Can } from '@/auth/guards';
import { usePermissions } from '@/auth/store';
import { toOptions, useDepartments } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { formatDate } from '@/lib/utils';
import { useAssignWorkMode, useGeoFences, useUpdatePolicy, useWorkModeAssignments, useWorkModePolicies } from '../api';
import { DOW_SHORT, SOURCE_LABEL, WORK_MODE_LABEL, WORK_MODE_OPTIONS } from '../constants';
import { EmployeeCell } from '../components/shared';
import { fmtBizDate, orgToday } from '../time';
import type { PunchSource, WorkMode, WorkModeAssignment, WorkModePolicy } from '../types';

const MODE_TONE: Record<WorkMode, 'blue' | 'purple' | 'teal' | 'amber' | 'gray'> = { office: 'blue', work_from_home: 'purple', hybrid: 'teal', field: 'amber', anywhere: 'gray' };

export default function WorkModesPage() {
  const [tab, setTab] = useState('assignments');
  return (
    <div>
      <PageHeader title="Work modes" subtitle="Assign office, work-from-home, hybrid, field or anywhere modes per employee or group. The mode active on a date governs which location rule validates the punch." />
      <Tabs className="mb-4" value={tab} onChange={setTab} tabs={[{ key: 'assignments', label: 'Assignments' }, { key: 'policies', label: 'Mode policies' }]} />
      {tab === 'assignments' ? <Assignments /> : <Policies />}
    </div>
  );
}

function Assignments() {
  const [q, setQ] = useState('');
  const [department, setDepartment] = useState('');
  const [mode, setMode] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const [editing, setEditing] = useState<{ employees: WorkModeAssignment[]; department?: string } | null>(null);
  const { can } = usePermissions();
  const departments = useDepartments();
  const list = useWorkModeAssignments({ q, department_id: department, mode, page });
  const rows = list.data?.items;
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  const columns: Column<WorkModeAssignment>[] = [
    ...(can('attendance.edit')
      ? [
          {
            key: 'sel',
            header: <span className="sr-only">Select</span>,
            cell: (r: WorkModeAssignment) => <input type="checkbox" aria-label={`Select ${r.employee.name}`} checked={selected.includes(r.employee.id)} onChange={() => toggle(r.employee.id)} className="h-4 w-4 rounded border-slate-300" />,
            className: 'w-8',
          },
        ]
      : []),
    { key: 'emp', header: 'Employee', cell: (r) => <EmployeeCell emp={r.employee} sub={r.employee.department} /> },
    {
      key: 'mode',
      header: 'Current mode',
      cell: (r) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={MODE_TONE[r.mode]}>{WORK_MODE_LABEL[r.mode]}</Badge>
          {r.is_default && <span className="text-xs text-ink-muted">(default)</span>}
        </div>
      ),
    },
    {
      key: 'rule',
      header: 'Rule detail',
      cell: (r) =>
        r.mode === 'hybrid' ? (
          <span className="text-xs">Office days: {r.office_days.map((d) => DOW_SHORT[d]).join(', ')}{r.home_fence_name ? ' · home registered' : ' · no home fence'}</span>
        ) : r.mode === 'work_from_home' ? (
          <span className="text-xs">{r.home_fence_name ? 'Home fence registered' : 'No home fence — punches flagged'}</span>
        ) : r.mode === 'field' ? (
          <span className="text-xs">{r.zone_fence_ids.length} field zone(s)</span>
        ) : (
          <span className="text-xs text-ink-muted">—</span>
        ),
    },
    { key: 'eff', header: 'Effective from', cell: (r) => (r.effective_from ? fmtBizDate(r.effective_from, 'DD MMM YYYY') : '—') },
    { key: 'next', header: 'Scheduled change', cell: (r) => (r.scheduled_change ? <span className="text-xs">{WORK_MODE_LABEL[r.scheduled_change.mode]} from {fmtBizDate(r.scheduled_change.effective_from, 'DD MMM')}</span> : <span className="text-ink-muted">—</span>) },
    {
      key: 'act',
      header: '',
      align: 'right',
      cell: (r) => (
        <Can permission="attendance.edit">
          <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEditing({ employees: [r] })}>
            Change
          </Button>
        </Can>
      ),
    },
  ];

  return (
    <>
      <div className="mb-4 flex flex-wrap gap-2">
        {WORK_MODE_OPTIONS.map((m) => (
          <button key={m.value} onClick={() => { setMode(mode === m.value ? '' : m.value); setPage(1); }} aria-pressed={mode === m.value} className="rounded-full">
            <Badge tone={mode === m.value ? MODE_TONE[m.value as WorkMode] : 'gray'} className="px-3 py-1 text-sm">
              {m.label}: {list.data?.counts?.[m.value] ?? '…'}
            </Badge>
          </button>
        ))}
      </div>
      <FilterBar>
        <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search employee…" />
        <Select aria-label="Department" value={department} onChange={(e) => { setDepartment(e.target.value); setPage(1); }} options={toOptions(departments.data)} placeholder="All departments" />
        <Select aria-label="Mode" value={mode} onChange={(e) => { setMode(e.target.value); setPage(1); }} options={WORK_MODE_OPTIONS} placeholder="All modes" />
        <Can permission="attendance.edit">
          <div className="flex gap-2">
            <Button variant="outline" icon={<UsersRound className="h-4 w-4" />} disabled={!selected.length} onClick={() => setEditing({ employees: (rows ?? []).filter((r) => selected.includes(r.employee.id)) })}>
              Assign to selected ({selected.length})
            </Button>
            <Button variant="outline" disabled={!department} onClick={() => setEditing({ employees: [], department })} title={department ? '' : 'Pick a department filter first'}>
              Assign to department
            </Button>
          </div>
        </Can>
      </FilterBar>
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(r) => r.employee.id}
        loading={list.isLoading}
        error={list.isError ? apiErrorMessage(list.error) : null}
        onRetry={() => list.refetch()}
        page={page}
        pageSize={list.data?.page_size}
        total={list.data?.total}
        onPageChange={setPage}
        empty={<EmptyState title="No employees" description="No employees match these filters." />}
      />
      <AssignDrawer
        target={editing}
        departmentName={departments.data?.find((d) => d.id === editing?.department)?.name}
        onClose={() => setEditing(null)}
        onDone={() => {
          setEditing(null);
          setSelected([]);
        }}
      />
    </>
  );
}

function AssignDrawer({ target, departmentName, onClose, onDone }: { target: { employees: WorkModeAssignment[]; department?: string } | null; departmentName?: string; onClose: () => void; onDone: () => void }) {
  const single = target?.employees.length === 1 ? target.employees[0]! : null;
  const [mode, setMode] = useState<WorkMode>('office');
  const [eff, setEff] = useState(orgToday());
  const [days, setDays] = useState<number[]>([1, 3, 5]);
  const [home, setHome] = useState('');
  const [zones, setZones] = useState<string[]>([]);
  const [confirm, setConfirm] = useState(false);
  const { can } = usePermissions();
  const fences = useGeoFences({});
  const assign = useAssignWorkMode(() => {
    setConfirm(false);
    onDone();
  });

  useEffect(() => {
    if (!target) return;
    setMode(single?.mode ?? 'office');
    setDays(single?.office_days?.length && single.mode === 'hybrid' ? single.office_days : [1, 3, 5]);
    setHome(single?.home_fence_id ?? '');
    setZones(single?.zone_fence_ids ?? []);
    setEff(orgToday());
  }, [target, single]);

  const homeFences = (fences.data ?? []).filter((f) => f.type === 'home' && (!single || f.employee_id === single.employee.id));
  const zoneFences = (fences.data ?? []).filter((f) => f.type === 'zone' && f.status === 'active');
  const invalid = (mode === 'hybrid' && !days.length) || (mode === 'field' && !zones.length) || !eff || eff < orgToday();
  const who = single ? single.employee.name : target?.department ? `everyone in ${departmentName ?? 'the department'}` : `${target?.employees.length ?? 0} employees`;

  return (
    <Drawer
      open={!!target}
      onClose={onClose}
      title="Assign work mode"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={invalid} onClick={() => setConfirm(true)}>
            Assign
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Alert tone="blue">Assigning to {who}. Effective-dated — past attendance is never altered.</Alert>
        <Field label="Work mode" required htmlFor="wm-mode">
          <Select id="wm-mode" value={mode} onChange={(e) => setMode(e.target.value as WorkMode)} options={WORK_MODE_OPTIONS} />
        </Field>
        <Field label="Effective from" required htmlFor="wm-eff" error={eff && eff < orgToday() ? 'Cannot be back-dated' : undefined}>
          <Input id="wm-eff" type="date" min={orgToday()} value={eff} onChange={(e) => setEff(e.target.value)} />
        </Field>
        {mode === 'hybrid' && (
          <Field label="Office days" required error={!days.length ? 'Pick at least one day' : undefined} hint="Other days follow the home rule (flag on failure).">
            <div className="flex flex-wrap gap-2">
              {DOW_SHORT.map((d, i) => (
                <Checkbox key={d} label={d} checked={days.includes(i)} onChange={() => setDays((s) => (s.includes(i) ? s.filter((x) => x !== i) : [...s, i].sort()))} />
              ))}
            </div>
          </Field>
        )}
        {(mode === 'work_from_home' || mode === 'hybrid') && (
          <Field label="Home location" hint={single ? 'Register a home fence on the Geo-fences screen if none is listed. Without one, WFH punches are flagged.' : 'Each employee’s own registered home fence is used.'}>
            {single ? (
              can('attendance.geofence.manage') ? (
                <Select value={home} onChange={(e) => setHome(e.target.value)} options={homeFences.map((f) => ({ value: f.id, label: f.name }))} placeholder="No home fence" />
              ) : (
                <p className="text-sm text-ink-muted">Home location is managed by HR.</p>
              )
            ) : (
              <p className="text-sm text-ink-muted">Uses each employee's registered home fence.</p>
            )}
          </Field>
        )}
        {mode === 'field' && (
          <Field label="Field zones" required error={!zones.length ? 'Assign at least one zone' : undefined}>
            {zoneFences.length ? (
              <div className="space-y-1.5">
                {zoneFences.map((z) => (
                  <Checkbox key={z.id} label={z.name} checked={zones.includes(z.id)} onChange={() => setZones((s) => (s.includes(z.id) ? s.filter((x) => x !== z.id) : [...s, z.id]))} />
                ))}
              </div>
            ) : (
              <p className="text-sm text-ink-muted">No field zones defined. Create one on the Geo-fences screen.</p>
            )}
          </Field>
        )}
        {single && !single.is_default && (
          <p className="text-xs text-ink-muted">
            Current: {WORK_MODE_LABEL[single.mode]} since {single.effective_from ? formatDate(single.effective_from) : '—'}
            {single.assigned_by ? ` (by ${single.assigned_by})` : ''}
          </p>
        )}
      </div>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        loading={assign.isPending}
        title="Assign work mode?"
        message={`${WORK_MODE_LABEL[mode]} for ${who} from ${fmtBizDate(eff)}.`}
        confirmLabel="Assign"
        onConfirm={() =>
          assign.mutate({
            employee_id: single?.employee.id,
            employee_ids: single ? undefined : target?.department ? undefined : target?.employees.map((e) => e.employee.id),
            department_id: !single && target?.department ? target.department : undefined,
            mode,
            effective_from: eff,
            office_days: mode === 'hybrid' ? days : undefined,
            home_fence_id: single && home ? home : undefined,
            zone_fence_ids: mode === 'field' ? zones : undefined,
          })
        }
      />
    </Drawer>
  );
}

function Policies() {
  const pol = useWorkModePolicies();
  const [edit, setEdit] = useState<WorkModePolicy | null>(null);
  const update = useUpdatePolicy();
  const columns: Column<WorkModePolicy>[] = [
    { key: 'mode', header: 'Mode', cell: (p) => <Badge tone={MODE_TONE[p.mode]}>{p.label}</Badge> },
    { key: 'rule', header: 'Location rule', cell: (p) => <span className="text-sm">{p.location_rule}</span> },
    { key: 'src', header: 'Allowed sources', cell: (p) => <span className="text-xs">{p.allowed_sources.map((s) => SOURCE_LABEL[s]).join(', ')}</span> },
    { key: 'fail', header: 'On failure', cell: (p) => (p.mode === 'anywhere' ? <span className="text-xs text-ink-muted">Always accepted</span> : <Badge tone={p.on_failure === 'reject' ? 'red' : 'amber'}>{p.on_failure === 'reject' ? 'Reject' : 'Flag for approval'}</Badge>) },
    { key: 'selfie', header: 'Photo at punch', cell: (p) => (p.selfie_required ? 'Required' : 'Off') },
    { key: 'act', header: '', align: 'right', cell: (p) => <Can permission="attendance.geofence.manage"><Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEdit({ ...p })}>Edit</Button></Can> },
  ];
  return (
    <>
      <Card className="mb-4">
        <p className="text-sm text-ink-soft">
          Pipeline for every mobile/web punch: <strong>mock-location check → accuracy threshold → work mode on that date → fence test → on-failure policy</strong>. Kiosk and card punches come from fixed on-site devices and skip the GPS test.
        </p>
      </Card>
      <DataTable columns={columns} rows={pol.data} rowKey={(p) => p.mode} loading={pol.isLoading} error={pol.isError ? apiErrorMessage(pol.error) : null} onRetry={() => pol.refetch()} />
      <Drawer
        open={!!edit}
        onClose={() => setEdit(null)}
        title={`Edit policy — ${edit?.label ?? ''}`}
        footer={
          <>
            <Button variant="outline" onClick={() => setEdit(null)}>
              Cancel
            </Button>
            <Button
              loading={update.isPending}
              disabled={!edit?.allowed_sources.length}
              onClick={() => edit && update.mutate({ mode: edit.mode, on_failure: edit.on_failure, allowed_sources: edit.allowed_sources, selfie_required: edit.selfie_required }, { onSuccess: () => setEdit(null) })}
            >
              Save policy
            </Button>
          </>
        }
      >
        {edit && (
          <div className="space-y-4">
            <Field label="Allowed punch sources" required error={!edit.allowed_sources.length ? 'Allow at least one source' : undefined}>
              <div className="space-y-1.5">
                {(['mobile', 'web', 'kiosk', 'card'] as PunchSource[]).map((s) => (
                  <Checkbox key={s} label={SOURCE_LABEL[s]} checked={edit.allowed_sources.includes(s)} onChange={() => setEdit({ ...edit, allowed_sources: edit.allowed_sources.includes(s) ? edit.allowed_sources.filter((x) => x !== s) : [...edit.allowed_sources, s] })} />
                ))}
              </div>
            </Field>
            {edit.mode !== 'anywhere' && edit.mode !== 'hybrid' && (
              <Field label="When the location test fails">
                <Select value={edit.on_failure} onChange={(e) => setEdit({ ...edit, on_failure: e.target.value as 'reject' | 'flag' })} options={[{ value: 'flag', label: 'Flag for manager approval' }, { value: 'reject', label: 'Reject the punch' }]} />
              </Field>
            )}
            {edit.mode === 'hybrid' && <p className="text-sm text-ink-muted">Hybrid always rejects on office days and flags on home days (spec rule).</p>}
            <Checkbox label="Require a photo at punch (visual record only)" checked={edit.selfie_required} onChange={(e) => setEdit({ ...edit, selfie_required: e.target.checked })} />
            <Alert tone="amber">Photos are never used for face recognition or verification — no biometric processing anywhere.</Alert>
          </div>
        )}
      </Drawer>
    </>
  );
}
