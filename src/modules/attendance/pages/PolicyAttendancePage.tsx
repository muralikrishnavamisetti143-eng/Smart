import { useEffect, useState } from 'react';
import { MapPin, Pencil } from 'lucide-react';
import { toOptions, useDepartments } from '@/api/lookups';
import { usePermissions } from '@/auth/store';
import { Alert, Button, Card, DataTable, EmptyState, Field, Input, Modal, PageHeader, Select, StatusBadge, Textarea, type Column } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { STATUS_LABEL, hms, useCorrectDay, useGeoDay, usePolicyAttendance, usePolicyOptions, type GeoDay, type PolicyAttendanceRow, policySummary } from '../geoViewsApi';
import { isoToLocalHm, localToIso, orgToday } from '../time';

const EDIT_STATUSES = [
  { value: '', label: 'Keep derived status' },
  { value: 'present', label: 'Present' },
  { value: 'late', label: 'Late' },
  { value: 'half_day', label: 'Half Day' },
  { value: 'absent', label: 'Absent' },
  { value: 'on_leave', label: 'On Leave' },
  { value: 'weekly_off', label: 'Week Off' },
  { value: 'holiday', label: 'Holiday' },
];


export function DayStatusBadge({ status, late }: { status: string; late?: number }) {
  return <StatusBadge status={status === 'week_off' ? 'weekly_off' : status} label={`${STATUS_LABEL[status] ?? status}${status === 'late' && late ? ` (${late}m)` : ''}`} />;
}

const placeLabel = (inside?: boolean | null, distance?: number | null) =>
  inside == null ? '—' : inside ? `Inside${distance != null ? ` (${Math.round(distance)} m)` : ''}` : `Outside${distance != null ? ` (${Math.round(distance)} m)` : ''}`;

/** Day detail + punch sessions for one employee (no coordinates). */
export function DayDetailModal({ employeeId, date, name, onClose }: { employeeId: string | null; date: string; name?: string; onClose: () => void }) {
  const q = useGeoDay(employeeId, date);
  const d: GeoDay | undefined = q.data;
  return (
    <Modal open={!!employeeId} onClose={onClose} size="xl" title={`Attendance details — ${name ?? ''}`} description={date}>
      {q.isLoading && <p className="text-sm text-ink-muted">Loading…</p>}
      {q.error && <Alert tone="red">{apiErrorMessage(q.error)}</Alert>}
      {d && (
        <div className="space-y-5">
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-ink-muted">
                <tr>
                  {['Date', 'First In', 'In Location', 'Last Out', 'Out Location', 'Punches', 'Hours', 'Worked', 'Schedule', 'Status'].map((h) => (
                    <th key={h} className="px-3 py-2 font-medium">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr className="border-t border-slate-100">
                  <td className="px-3 py-2">{d.date}</td>
                  <td className="px-3 py-2">{isoToLocalHm(d.first_in) || '—'}</td>
                  <td className="px-3 py-2">{placeLabel(d.in_location.inside, d.in_location.distance_m)}</td>
                  <td className="px-3 py-2">
                    {isoToLocalHm(d.last_out) || '—'}
                    {d.out_auto && <span className="ml-1 rounded bg-amber-100 px-1 text-xs text-amber-800">auto</span>}
                  </td>
                  <td className="px-3 py-2">{placeLabel(d.out_location.inside, d.out_location.distance_m)}</td>
                  <td className="px-3 py-2">{d.punches}</td>
                  <td className="px-3 py-2">{hms(d.hours)}</td>
                  <td className="px-3 py-2">{hms(d.worked_minutes)}</td>
                  <td className="px-3 py-2 capitalize">{d.schedule ?? '—'}</td>
                  <td className="px-3 py-2"><DayStatusBadge status={d.status} late={d.late_minutes} /></td>
                </tr>
              </tbody>
            </table>
          </div>
          {d.out_of_location_minutes > 0 && <Alert tone="amber">Out-of-location time: {hms(d.out_of_location_minutes)}</Alert>}
          {d.correction_reason && <Alert>Corrected: {d.correction_reason}</Alert>}
          <div>
            <h3 className="mb-2 text-sm font-semibold text-ink">Punch sessions</h3>
            {d.sessions.length === 0 ? (
              <p className="text-sm text-ink-muted">No punches on this day.</p>
            ) : (
              <table className="min-w-full text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase text-ink-muted">
                  <tr>
                    {['#', 'Date', 'In', 'Out', 'Duration', 'Location', 'Auto Punch-out'].map((h) => (
                      <th key={h} className="px-3 py-2 font-medium">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {d.sessions.map((s) => (
                    <tr key={s.n} className="border-t border-slate-100">
                      <td className="px-3 py-2">{s.n}</td>
                      <td className="px-3 py-2">{s.date}</td>
                      <td className="px-3 py-2">{isoToLocalHm(s.in) || '—'}</td>
                      <td className="px-3 py-2">{s.out ? isoToLocalHm(s.out) : <span className="text-sky-700">In progress</span>}</td>
                      <td className="px-3 py-2">{hms(s.minutes)}</td>
                      <td className="px-3 py-2">{s.in_inside === false ? <span className="text-red-700">Outside</span> : s.in_inside ? 'Inside' : '—'}</td>
                      <td className="px-3 py-2">{s.auto ? 'Yes' : 'No'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

/** HR correction of one employee-day (status and/or first-in / last-out) with a reason. */
export function EditDayModal({ row, date, onClose }: { row: { employee_id: string; name: string } | null; date: string; onClose: () => void }) {
  const day = useGeoDay(row?.employee_id ?? null, date);
  const [form, setForm] = useState({ status: '', in_hm: '', out_hm: '', reason: '' });
  useEffect(() => {
    if (day.data) setForm((f) => ({ ...f, in_hm: isoToLocalHm(day.data.first_in), out_hm: isoToLocalHm(day.data.last_out) }));
  }, [day.data]);
  const m = useCorrectDay();
  const changed = form.status || (day.data && (form.in_hm !== isoToLocalHm(day.data.first_in) || form.out_hm !== isoToLocalHm(day.data.last_out)));
  const valid = !!changed && form.reason.trim().length >= 5;
  return (
    <Modal
      open={!!row}
      onClose={onClose}
      title={`Edit attendance — ${row?.name ?? ''}`}
      description={date}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            disabled={!valid}
            loading={m.isPending}
            onClick={() =>
              row &&
              m.mutate(
                {
                  employee_id: row.employee_id,
                  work_date: date,
                  status: form.status || undefined,
                  in_at: form.in_hm && form.in_hm !== isoToLocalHm(day.data?.first_in) ? localToIso(date, form.in_hm) : undefined,
                  out_at: form.out_hm && form.out_hm !== isoToLocalHm(day.data?.last_out) ? localToIso(date, form.out_hm, !!form.in_hm && form.out_hm < form.in_hm) : undefined,
                  reason: form.reason.trim(),
                },
                { onSuccess: onClose },
              )
            }
          >
            Save
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Status" htmlFor="ed-status">
          <Select id="ed-status" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })} options={EDIT_STATUSES} />
        </Field>
        <Field label="First in" htmlFor="ed-in">
          <Input id="ed-in" type="time" value={form.in_hm} onChange={(e) => setForm({ ...form, in_hm: e.target.value })} />
        </Field>
        <Field label="Last out" htmlFor="ed-out">
          <Input id="ed-out" type="time" value={form.out_hm} onChange={(e) => setForm({ ...form, out_hm: e.target.value })} />
        </Field>
        <Field label="Reason" required htmlFor="ed-reason" className="sm:col-span-3" hint="At least 5 characters; recorded in the audit trail.">
          <Textarea id="ed-reason" rows={3} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
        </Field>
      </div>
    </Modal>
  );
}

/** Attendance of everyone on one geo policy, for one day. */
export default function PolicyAttendancePage() {
  const today = orgToday();
  const policies = usePolicyOptions();
  const departments = useDepartments();
  const { can } = usePermissions();
  const canEdit = can(['attendance.edit', 'attendance.correct']);
  const [draft, setDraft] = useState({ policy_id: '', department_id: '', date: today });
  const [filters, setFilters] = useState<typeof draft | null>(null);
  const [detail, setDetail] = useState<PolicyAttendanceRow | null>(null);
  const [edit, setEdit] = useState<PolicyAttendanceRow | null>(null);
  useEffect(() => {
    if (!draft.policy_id && policies.data?.length) {
      const first = { ...draft, policy_id: policies.data[0].id };
      setDraft(first);
      setFilters(first);
    }
  }, [policies.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const q = usePolicyAttendance(filters ? { ...filters, department_id: filters.department_id || undefined } : null);
  const d = q.data;
  const columns: Column<PolicyAttendanceRow>[] = [
    {
      key: 'emp',
      header: 'Employee',
      cell: (r) => (
        <div>
          <div className="font-medium text-ink">{r.name}</div>
          <div className="text-xs text-ink-muted">{r.code}{r.employee?.department ? ` · ${r.employee.department}` : ''}</div>
        </div>
      ),
    },
    { key: 'rec', header: 'Records (In/Out)', cell: (r) => `${r.punch_in_count} / ${r.punch_out_count}` },
    { key: 'hrs', header: 'Worked Hours', cell: (r) => <span className="tabular-nums">{hms(r.worked_minutes)}</span> },
    {
      key: 'out',
      header: 'Out-of-location Time',
      cell: (r) => <span className={r.out_of_location_minutes ? 'font-medium text-red-700 tabular-nums' : 'tabular-nums'}>{hms(r.out_of_location_minutes)}</span>,
    },
    {
      key: 'st',
      header: 'Status',
      cell: (r) => (
        <div className="flex items-center gap-2">
          <DayStatusBadge status={r.status} late={r.late_minutes} />
          {canEdit && filters && filters.date <= today && (
            <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEdit(r)} aria-label={`Edit ${r.name}`}>
              Edit
            </Button>
          )}
        </div>
      ),
    },
    {
      key: 'act',
      header: '',
      align: 'right',
      cell: (r) => (
        <Button size="sm" variant="outline" onClick={() => setDetail(r)}>
          View details
        </Button>
      ),
    },
  ];
  return (
    <div>
      <PageHeader title="Policy Attendance" subtitle="Day attendance of every employee on one geo policy." />
      <Card className="mb-4">
        <form
          className="grid items-end gap-4 sm:grid-cols-2 lg:grid-cols-4"
          onSubmit={(e) => {
            e.preventDefault();
            setFilters(draft);
          }}
        >
          <Field label="Policy" required htmlFor="pa-policy">
            <Select id="pa-policy" value={draft.policy_id} onChange={(e) => setDraft({ ...draft, policy_id: e.target.value })} options={(policies.data ?? []).map((p) => ({ value: p.id, label: p.kind === 'geo' ? `${p.name} (${p.mode_label})` : p.name }))} placeholder={policies.isLoading ? 'Loading…' : 'Select policy'} />
          </Field>
          <Field label="Department" htmlFor="pa-dept">
            <Select id="pa-dept" placeholder="All departments" value={draft.department_id} onChange={(e) => setDraft({ ...draft, department_id: e.target.value })} options={toOptions(departments.data)} />
          </Field>
          <Field label="Date" htmlFor="pa-date">
            <Input id="pa-date" type="date" max={today} value={draft.date} onChange={(e) => setDraft({ ...draft, date: e.target.value })} />
          </Field>
          <Button type="submit" disabled={!draft.policy_id || !draft.date} loading={q.isFetching} className="justify-center">
            Load
          </Button>
        </form>
        {d && (
          <p className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-sm">
            <MapPin className="h-4 w-4 text-brand-600" aria-hidden />
            <span className="text-ink">{policySummary(d.policy)}</span>
          </p>
        )}
      </Card>
      <Card padded={false}>
        <div className="border-b border-slate-100 px-4 py-3 text-xs font-semibold uppercase tracking-wide text-ink-muted">
          Employees on this policy {d ? `(${d.items.length})` : ''}
        </div>
        <DataTable
          columns={columns}
          rows={d?.items}
          rowKey={(r) => r.employee_id}
          loading={q.isLoading || policies.isLoading}
          error={q.error ? apiErrorMessage(q.error) : null}
          onRetry={() => q.refetch()}
          empty={<EmptyState title="No employees on this policy" description="Employees are assigned automatically from their work preference." />}
        />
      </Card>
      <DayDetailModal employeeId={detail?.employee_id ?? null} date={filters?.date ?? today} name={detail?.name} onClose={() => setDetail(null)} />
      {edit && <EditDayModal row={edit} date={filters?.date ?? today} onClose={() => setEdit(null)} />}
    </div>
  );
}
