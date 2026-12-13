import { useEffect, useState } from 'react';
import { Download, Pencil, Plus, Trash2 } from 'lucide-react';
import { toOptions, useFacilities } from '@/api/lookups';
import { usePermissions } from '@/auth/store';
import { Alert, Badge, Button, Card, CardHeader, Checkbox, ConfirmDialog, DataTable, EmptyState, Field, FilterBar, FormGrid, Input, Modal, PageHeader, Select, StatusBadge, type Column } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { dayjs, downloadText, titleCase, toCsv } from '@/lib/utils';
import { useDeleteHoliday, useHolidays, useSaveHoliday, useSaveWeeklyOff, useWeeklyOffs } from '../api';
import { LeaveTabs } from '../components/shared';
import type { Holiday, WeeklyOffPattern } from '../types';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export default function HolidaysPage() {
  const { user, can } = usePermissions();
  const facilities = useFacilities();
  const [chosen, setFacility] = useState(user?.facility_id ?? '');
  const facility = chosen || facilities.data?.[0]?.id || '';
  const [year, setYear] = useState(dayjs().year());
  const q = useHolidays(facility, year);
  const del = useDeleteHoliday();
  const [edit, setEdit] = useState<Partial<Holiday> | null>(null);
  const [remove, setRemove] = useState<Holiday | null>(null);
  const manage = can('holiday.manage');
  const facName = facilities.data?.find((f) => f.id === facility)?.name ?? facility;

  const cols: Column<Holiday>[] = [
    { key: 'date', header: 'Date', cell: (h) => <span className="font-medium text-ink">{dayjs(h.date).format('DD MMM YYYY')}</span> },
    { key: 'day', header: 'Day', cell: (h) => dayjs(h.date).format('dddd') },
    { key: 'name', header: 'Holiday', cell: (h) => h.name },
    { key: 'type', header: 'Type', cell: (h) => <Badge tone={h.type === 'public' ? 'purple' : 'gray'}>{h.type === 'public' ? 'Public' : 'Optional'}</Badge> },
    { key: 'past', header: '', cell: (h) => (h.date < dayjs().format('YYYY-MM-DD') ? <span className="text-xs text-ink-muted">Past</span> : null) },
    {
      key: 'act',
      header: '',
      align: 'right',
      cell: (h) =>
        manage ? (
          <span className="flex justify-end gap-1">
            <Button size="icon" variant="ghost" aria-label={`Edit ${h.name}`} onClick={() => setEdit(h)}>
              <Pencil className="h-4 w-4" />
            </Button>
            <Button size="icon" variant="ghost" aria-label={`Delete ${h.name}`} onClick={() => setRemove(h)}>
              <Trash2 className="h-4 w-4 text-red-600" />
            </Button>
          </span>
        ) : null,
    },
  ];

  const exportCsv = () =>
    downloadText(
      `holidays-${facility}-${year}.csv`,
      toCsv(
        (q.data ?? []).map((h) => ({ date: h.date, day: dayjs(h.date).format('dddd'), name: h.name, type: h.type })),
        [
          { key: 'date', label: 'Date' },
          { key: 'day', label: 'Day' },
          { key: 'name', label: 'Holiday' },
          { key: 'type', label: 'Type' },
        ],
      ),
    );

  const pub = q.data?.filter((h) => h.type === 'public').length ?? 0;

  return (
    <div>
      <PageHeader title="Holidays" subtitle="Holiday calendar per facility and weekly-off patterns used when counting leave days" />
      <LeaveTabs />
      <FilterBar>
        <Select aria-label="Facility" value={facility} onChange={(e) => setFacility(e.target.value)} options={toOptions(facilities.data)} className="w-64" />
        <Select aria-label="Year" value={String(year)} onChange={(e) => setYear(Number(e.target.value))} options={[-1, 0, 1, 2].map((n) => dayjs().year() + n).map((y) => ({ value: String(y), label: String(y) }))} className="w-28" />
        <div className="ml-auto flex gap-2">
          <Button variant="outline" icon={<Download className="h-4 w-4" />} disabled={!q.data?.length} onClick={exportCsv}>
            Export
          </Button>
          {manage && (
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEdit({ facility_id: facility, type: 'public', date: `${year}-01-01`, name: '' })}>
              Add holiday
            </Button>
          )}
        </div>
      </FilterBar>
      {q.data && (
        <p className="mb-2 text-xs text-ink-muted">
          {facName} · {year}: {pub} public, {(q.data.length ?? 0) - pub} optional holiday(s). Public holidays are excluded from leave days; optional holidays are an employee choice.
        </p>
      )}
      <DataTable
        dense
        columns={cols}
        rows={q.data}
        rowKey={(h) => h.id}
        loading={q.isLoading}
        error={q.isError ? apiErrorMessage(q.error) : null}
        onRetry={() => q.refetch()}
        empty={<EmptyState title={`No holidays for ${year}`} description="Add the facility's public and optional holidays." action={manage ? <Button onClick={() => setEdit({ facility_id: facility, type: 'public', date: `${year}-01-01`, name: '' })}>Add holiday</Button> : undefined} />}
      />

      <WeeklyOffs facilityId={facility} manage={manage} />

      {edit && <HolidayModal value={edit} onClose={() => setEdit(null)} />}
      <ConfirmDialog
        open={!!remove}
        onClose={() => setRemove(null)}
        tone="danger"
        title="Delete holiday?"
        message={remove && `${remove.name} (${dayjs(remove.date).format('DD MMM YYYY')}) will be removed from ${facName}. Leave already applied is not recalculated.`}
        confirmLabel="Delete"
        loading={del.isPending}
        onConfirm={() => remove && del.mutate(remove.id, { onSuccess: () => setRemove(null) })}
      />
    </div>
  );
}

function HolidayModal({ value, onClose }: { value: Partial<Holiday>; onClose: () => void }) {
  const save = useSaveHoliday();
  const [f, setF] = useState(value);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setF(value), [value]);
  const valid = !!f.date && (f.name ?? '').trim().length >= 2;
  return (
    <Modal
      open
      onClose={onClose}
      title={value.id ? 'Edit holiday' : 'Add holiday'}
      size="sm"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!valid}
            loading={save.isPending}
            onClick={() => {
              setErr(null);
              save.mutate({ id: value.id, data: { facility_id: f.facility_id, date: f.date, name: f.name?.trim(), type: f.type } }, { onSuccess: onClose, onError: (e) => setErr(apiErrorMessage(e)) });
            }}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {err && <Alert tone="red">{err}</Alert>}
        <Field label="Date" required>
          <Input type="date" value={f.date ?? ''} onChange={(e) => setF({ ...f, date: e.target.value })} />
        </Field>
        <Field label="Name" required>
          <Input value={f.name ?? ''} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Kannada Rajyotsava" />
        </Field>
        <Field label="Type">
          <Select
            value={f.type ?? 'public'}
            onChange={(e) => setF({ ...f, type: e.target.value as Holiday['type'] })}
            options={[
              { value: 'public', label: 'Public — facility-wide, not charged as leave' },
              { value: 'optional', label: 'Optional — employee may choose (restricted)' },
            ]}
          />
        </Field>
      </div>
    </Modal>
  );
}

function WeeklyOffs({ facilityId, manage }: { facilityId: string; manage: boolean }) {
  const q = useWeeklyOffs(facilityId);
  const save = useSaveWeeklyOff();
  const [edit, setEdit] = useState<Partial<WeeklyOffPattern> | null>(null);
  const cols: Column<WeeklyOffPattern>[] = [
    { key: 'name', header: 'Pattern', cell: (w) => <span className="font-medium text-ink">{w.name}</span> },
    { key: 'applies', header: 'Applies to', cell: (w) => titleCase(w.applies_to) },
    { key: 'days', header: 'Weekly off', cell: (w) => w.days.map((d) => DAYS[d]).join(', ') },
    { key: 'sa', header: 'Shift-aware', cell: (w) => (w.shift_aware ? <Badge tone="teal">Roster overrides</Badge> : <span className="text-xs text-ink-muted">Fixed</span>) },
    { key: 'st', header: 'Status', cell: (w) => <StatusBadge status={w.status} /> },
    {
      key: 'act',
      header: '',
      align: 'right',
      cell: (w) =>
        manage ? (
          <Button size="icon" variant="ghost" aria-label={`Edit ${w.name}`} onClick={() => setEdit(w)}>
            <Pencil className="h-4 w-4" />
          </Button>
        ) : null,
    },
  ];
  return (
    <Card className="mt-6" padded={false}>
      <div className="p-5 pb-0">
        <CardHeader
          title="Weekly-off patterns"
          subtitle="Staff on a published roster take their offs from the roster; these patterns apply otherwise."
          actions={
            manage && (
              <Button size="sm" variant="outline" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setEdit({ facility_id: facilityId, applies_to: 'all', days: [0], shift_aware: true, status: 'active', name: '' })}>
                Add pattern
              </Button>
            )
          }
        />
      </div>
      <div className="px-5 pb-5">
        <DataTable dense columns={cols} rows={q.data} rowKey={(w) => w.id} loading={q.isLoading} error={q.isError ? apiErrorMessage(q.error) : null} onRetry={() => q.refetch()} empty={<EmptyState title="No weekly-off patterns" />} />
      </div>
      {edit && (
        <Modal
          open
          onClose={() => setEdit(null)}
          title={edit.id ? 'Edit weekly-off pattern' : 'Add weekly-off pattern'}
          size="sm"
          footer={
            <>
              <Button variant="outline" onClick={() => setEdit(null)}>
                Cancel
              </Button>
              <Button
                loading={save.isPending}
                disabled={!edit.name?.trim() || !edit.days?.length}
                onClick={() => save.mutate({ id: edit.id, data: { name: edit.name, facility_id: edit.facility_id, applies_to: edit.applies_to, days: edit.days, shift_aware: edit.shift_aware, status: edit.status } }, { onSuccess: () => setEdit(null) })}
              >
                Save
              </Button>
            </>
          }
        >
          <FormGrid cols={1}>
            <Field label="Name" required>
              <Input value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
            </Field>
            <Field label="Applies to">
              <Select
                value={edit.applies_to ?? 'all'}
                onChange={(e) => setEdit({ ...edit, applies_to: e.target.value as WeeklyOffPattern['applies_to'] })}
                options={['all', 'clinical', 'non_clinical', 'support'].map((v) => ({ value: v, label: titleCase(v) }))}
              />
            </Field>
            <Field label="Weekly-off days" required>
              <div className="flex flex-wrap gap-3">
                {DAYS.map((d, i) => (
                  <Checkbox key={d} label={d} checked={edit.days?.includes(i) ?? false} onChange={() => setEdit({ ...edit, days: edit.days?.includes(i) ? edit.days.filter((x) => x !== i) : [...(edit.days ?? []), i].sort() })} />
                ))}
              </div>
            </Field>
            <Checkbox label="Shift-aware (published roster overrides)" checked={!!edit.shift_aware} onChange={(e) => setEdit({ ...edit, shift_aware: e.target.checked })} />
            <Field label="Status">
              <Select
                value={edit.status ?? 'active'}
                onChange={(e) => setEdit({ ...edit, status: e.target.value as WeeklyOffPattern['status'] })}
                options={[
                  { value: 'active', label: 'Active' },
                  { value: 'inactive', label: 'Inactive' },
                ]}
              />
            </Field>
          </FormGrid>
        </Modal>
      )}
    </Card>
  );
}
