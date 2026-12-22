import { useMemo, useState } from 'react';
import { Alert, Button, DataTable, EmptyState, Field, Input, Modal, Select, Textarea, type Column } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { cn } from '@/lib/utils';
import { SettingsToolbar, Switch } from './parts';
import { useFacilities, useSaveSchedule, useWorkSchedules, type DayKind, type WorkSchedule } from './shiftsApi';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKS = ['1st', '2nd', '3rd', '4th', '5th'];
const NEXT: Record<DayKind, DayKind> = { full: 'half', half: 'off', off: 'full' };
const CELL: Record<DayKind, { cls: string; label: string }> = {
  full: { cls: 'bg-blue-500 hover:bg-blue-600', label: 'Full day' },
  half: { cls: 'bg-amber-400 hover:bg-amber-500', label: 'Half day' },
  off: { cls: 'bg-red-500 hover:bg-red-600', label: 'Holiday / off' },
};

const INFO = (
  <>
    A work schedule says which days are working days, half days or weekly offs for a work location. Click a square to change it: full day → half day → off. Click a square in the
    &quot;All&quot; row to set that day for every week. Week 1 = days 1–7 of the month, so 2nd Saturday is the Saturday between the 8th and 14th.
  </>
);

const join = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} & ${xs[xs.length - 1]}`);

/** "Sun off · 2nd & 4th Sat off · other Sat half day". */
function scheduleSummary(grid: DayKind[][]): string {
  const parts: string[] = [];
  for (let d = 0; d < 7; d++) {
    const col = grid.map((r) => r[d]);
    if (col.every((c) => c === 'full')) continue;
    if (col.every((c) => c === 'off')) {
      parts.push(`${DAYS[d]} off`);
      continue;
    }
    if (col.every((c) => c === 'half')) {
      parts.push(`${DAYS[d]} half day`);
      continue;
    }
    const off = WEEKS.filter((_, i) => col[i] === 'off');
    const half = WEEKS.filter((_, i) => col[i] === 'half');
    if (off.length) parts.push(`${join(off)} ${DAYS[d]} off`);
    if (half.length) parts.push(off.length && half.length + off.length === 5 ? `other ${DAYS[d]} half day` : `${join(half)} ${DAYS[d]} half day`);
  }
  return parts.length ? parts.join(' · ') : 'All days are full working days';
}

const defaultGrid = (): DayKind[][] => WEEKS.map(() => DAYS.map((_, d) => (d === 0 ? 'off' : 'full')));

/** Company Settings → Work schedule (weekly offs per work location). */
export default function WorkSchedulePage() {
  const { can } = usePermissions();
  const manage = can('holiday.manage');
  const list = useWorkSchedules();
  const facilities = useFacilities();
  const save = useSaveSchedule();
  const [q, setQ] = useState('');
  const [info, setInfo] = useState(false);
  const [editing, setEditing] = useState<WorkSchedule | 'new' | null>(null);
  const facName = (id: string) => facilities.data?.find((f) => f.id === id)?.name ?? '—';

  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    const fac = (id: string) => facilities.data?.find((f) => f.id === id)?.name ?? '';
    return (list.data ?? []).filter((r) => !s || r.name.toLowerCase().includes(s) || fac(r.facility_id).toLowerCase().includes(s));
  }, [list.data, facilities.data, q]);

  const cols: Column<WorkSchedule>[] = [
    {
      key: 'name',
      header: 'Name',
      cell: (r) => (
        <button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => setEditing(r)}>
          {r.name}
        </button>
      ),
    },
    { key: 'loc', header: 'Work location', cell: (r) => facName(r.facility_id) },
    { key: 'sum', header: 'Summary', cell: (r) => <span className="block max-w-sm text-xs">{scheduleSummary(r.schedule)}</span> },
    { key: 'status', header: 'Status', cell: (r) => (r.status === 'active' ? 'Active' : <span className="text-ink-muted">Inactive</span>) },
    {
      key: 'a',
      header: 'Action',
      cell: (r) => (
        <Switch
          on={r.status === 'active'}
          label={`${r.status === 'active' ? 'Switch off' : 'Switch on'} ${r.name}`}
          disabled={!manage || save.isPending}
          onChange={() => save.mutate({ id: r.id, data: { status: r.status === 'active' ? 'inactive' : 'active' } })}
        />
      ),
    },
  ];

  return (
    <div>
      <SettingsToolbar
        title="Work schedule"
        subtitle="Working days, half days and weekly offs for each work location."
        onAdd={manage ? () => setEditing('new') : undefined}
        info={INFO}
        infoOpen={info}
        onInfo={() => setInfo(!info)}
        search={q}
        onSearch={setQ}
      />
      {save.error && !editing && (
        <Alert tone="red" className="mb-3">
          {apiErrorMessage(save.error)}
        </Alert>
      )}
      <DataTable
        columns={cols}
        rows={rows}
        rowKey={(r) => r.id}
        loading={list.isLoading}
        error={list.error ? apiErrorMessage(list.error) : null}
        onRetry={list.refetch}
        empty={<EmptyState title="No work schedules yet" description="Add one for each work location." action={manage ? <Button onClick={() => setEditing('new')}>Add work schedule</Button> : undefined} />}
      />
      <p className="mt-2 text-right text-xs text-ink-muted">Total records: {rows.length}</p>
      {editing && <ScheduleModal schedule={editing === 'new' ? null : editing} manage={manage} onClose={() => setEditing(null)} />}
    </div>
  );
}

function ScheduleModal({ schedule, manage, onClose }: { schedule: WorkSchedule | null; manage: boolean; onClose: () => void }) {
  const facilities = useFacilities();
  const save = useSaveSchedule();
  const [name, setName] = useState(schedule?.name ?? '');
  const [desc, setDesc] = useState(schedule?.description ?? '');
  const [facility, setFacility] = useState(schedule?.facility_id ?? '');
  const [grid, setGrid] = useState<DayKind[][]>(() => (schedule?.schedule?.length === 5 ? schedule.schedule.map((r) => [...r]) : defaultGrid()));
  const [err, setErr] = useState<string | null>(null);

  const setCell = (w: number, d: number) => setGrid(grid.map((r, i) => (i === w ? r.map((c, j) => (j === d ? NEXT[c] : c)) : r)));
  const setColumn = (d: number) => {
    const col = grid.map((r) => r[d]);
    const same = col.every((c) => c === col[0]);
    const v: DayKind = same ? NEXT[col[0]] : 'full';
    setGrid(grid.map((r) => r.map((c, j) => (j === d ? v : c))));
  };
  const columnValue = (d: number): DayKind | null => {
    const col = grid.map((r) => r[d]);
    return col.every((c) => c === col[0]) ? col[0] : null;
  };

  const submit = () => {
    setErr(null);
    if (name.trim().length < 2) return setErr('Enter a name (at least 2 letters)');
    if (!facility) return setErr('Choose the work location');
    const bad = grid.findIndex((r) => r.every((c) => c === 'off'));
    if (bad >= 0) return setErr(`The ${WEEKS[bad]} week has no working day`);
    const data = schedule
      ? { name: name.trim(), description: desc.trim() || null, schedule: grid }
      : { name: name.trim(), description: desc.trim() || null, facility_id: facility, applies_to: 'all', schedule: grid };
    save.mutate({ id: schedule?.id, data }, { onSuccess: onClose, onError: (e) => setErr(apiErrorMessage(e)) });
  };

  const square = (kind: DayKind | null, label: string, onClick: () => void) => (
    <button
      type="button"
      disabled={!manage}
      onClick={onClick}
      aria-label={label}
      title={kind ? CELL[kind].label : 'Mixed'}
      className={cn(
        'mx-auto block h-7 w-7 rounded-md transition-colors disabled:cursor-default sm:h-8 sm:w-8',
        kind ? CELL[kind].cls : 'bg-[repeating-linear-gradient(45deg,#cbd5e1,#cbd5e1_4px,#f1f5f9_4px,#f1f5f9_8px)]',
      )}
    />
  );

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={schedule ? `Edit ${schedule.name}` : 'Add work schedule policy'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {manage ? 'Cancel' : 'Close'}
          </Button>
          {manage && (
            <Button loading={save.isPending} onClick={submit}>
              Save
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        {err && <Alert tone="red">{err}</Alert>}
        <Field label="Name" required>
          <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} disabled={!manage} placeholder="For example: Hospital staff – 2nd & 4th Saturday off" autoFocus={!schedule} />
        </Field>
        <Field label="Description">
          <Textarea rows={2} maxLength={300} value={desc} onChange={(e) => setDesc(e.target.value)} disabled={!manage} />
        </Field>
        <Field label="Work location" required hint={schedule ? 'The work location cannot be changed; add a new schedule instead' : undefined}>
          <Select
            value={facility}
            onChange={(e) => setFacility(e.target.value)}
            placeholder="Choose a work location"
            disabled={!!schedule || !manage}
            options={(facilities.data ?? []).map((f) => ({ value: f.id, label: f.code ? `${f.name} (${f.code})` : f.name }))}
          />
        </Field>
        <div>
          <p className="mb-1.5 text-xs font-medium text-ink-soft">Working days</p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[300px] border-separate border-spacing-y-1 text-xs">
              <thead>
                <tr>
                  <th className="w-12 text-left font-semibold text-ink-muted">Weeks</th>
                  {DAYS.map((d) => (
                    <th key={d} className="font-semibold text-ink-muted">
                      {d}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="font-medium text-ink">All</td>
                  {DAYS.map((d, j) => (
                    <td key={d}>{square(columnValue(j), `All ${d}: ${columnValue(j) ? CELL[columnValue(j)!].label : 'mixed'} (click to change every week)`, () => setColumn(j))}</td>
                  ))}
                </tr>
                {WEEKS.map((w, i) => (
                  <tr key={w}>
                    <td className="text-ink-soft">{w}</td>
                    {DAYS.map((d, j) => (
                      <td key={d}>{square(grid[i][j], `${w} ${d}: ${CELL[grid[i][j]].label}`, () => setCell(i, j))}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-soft">
            {(Object.keys(CELL) as DayKind[]).map((k) => (
              <span key={k} className="inline-flex items-center gap-1.5">
                <span className={cn('inline-block h-3 w-3 rounded-sm', CELL[k].cls)} aria-hidden />
                {CELL[k].label}
              </span>
            ))}
          </div>
          <p className="mt-2 rounded-lg bg-slate-50 p-2 text-xs text-ink-soft">{scheduleSummary(grid)}</p>
        </div>
      </div>
    </Modal>
  );
}
