import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { Building2, CalendarDays, CheckCircle2, Circle, MapPin, Pencil, Plus, Power } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  DataTable,
  Drawer,
  EmptyState,
  Field,
  FilterBar,
  FormGrid,
  Input,
  PageHeader,
  SearchInput,
  Select,
  StatusBadge,
  Textarea,
  type Column,
} from '@/components/ui';
import { type Facility } from '@/api/lookups';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { titleCase } from '@/lib/utils';
import { adminCaps, fieldErrorsOf, K, orgApi, saveFacilitySetup, useAdminFacilities, useAdminMutation, useFacilitySetup, useFacilitySetupStatus, useHolidayCalendars } from '../api';
import { AdminCrumbs, ConflictBanner, ImpactConfirm } from '../components/common';
import { GeofenceEditor, geofenceValid, type Geofence } from '../components/GeofenceEditor';
import type { FacilitySetupStatus } from '../types';

const FACILITY_TYPES = ['hospital', 'clinic', 'diagnostic_centre', 'nursing_home', 'pharmacy', 'admin_office'].map((v) => ({ value: v, label: titleCase(v) }));
export const TIMEZONES = ['Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Asia/Kathmandu', 'Asia/Dhaka', 'Asia/Colombo', 'Europe/London', 'UTC'].map((v) => ({ value: v, label: v }));
const SHIFT_TEMPLATES = ['Clinical 3-shift (M/E/N)', 'Clinical 2-shift (12h D/N)', 'OPD day (09:00–17:00)', 'General (09:30–18:00)'].map((v) => ({ value: v, label: v }));

const schema = z.object({
  name: z.string().trim().min(3, 'At least 3 characters'),
  code: z
    .string()
    .trim()
    .min(2, 'At least 2 characters')
    .max(8, 'At most 8 characters')
    .regex(/^[A-Z0-9-]+$/, 'Upper-case letters, digits or -'),
  type: z.string().min(1, 'Required'),
  address: z.string().trim().min(10, 'Enter the full address'),
  timezone: z.string().min(1, 'Required'),
  calendar_ref: z.string().optional(),
  default_shift_template: z.string().optional(),
  working_hours: z.string().optional(),
});
type FormValues = z.infer<typeof schema>;

function SetupChips({ s }: { s?: FacilitySetupStatus }) {
  if (!s) return <span className="text-ink-muted">—</span>;
  const item = (ok: boolean, label: string) => (
    <span className={`inline-flex items-center gap-1 text-xs ${ok ? 'text-emerald-700' : 'text-amber-700'}`}>
      {ok ? <CheckCircle2 className="h-3.5 w-3.5" aria-hidden /> : <Circle className="h-3.5 w-3.5" aria-hidden />}
      {label}
      <span className="sr-only">{ok ? 'done' : 'missing'}</span>
    </span>
  );
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1">
      {item(s.has_address, 'Address')}
      {item(s.has_geofence, 'Geo-fence')}
      {item(s.has_calendar, 'Calendar')}
      {item(s.has_policy, 'Policy set')}
    </div>
  );
}

export default function FacilitiesPage() {
  const { data, isLoading, error, refetch } = useAdminFacilities();
  const status = useFacilitySetupStatus();
  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [editing, setEditing] = useState<Facility | 'new' | null>(null);
  const [toggle, setToggle] = useState<Facility | null>(null);

  const byId = useMemo(() => new Map((status.data ?? []).map((s) => [s.facility_id, s])), [status.data]);
  const rows = (data ?? []).filter((f) => (!statusFilter || f.status === statusFilter) && (!q || `${f.name} ${f.code} ${f.address}`.toLowerCase().includes(q.toLowerCase())));

  const toggleM = useAdminMutation((f: Facility) => orgApi.updateFacility(f.id, { status: f.status === 'active' ? 'inactive' : 'active', version: (f as any).version }), {
    invalidate: [K.org, K.setup],
    success: (_, f) => (f.status === 'active' ? `${f.name} deactivated` : `${f.name} reactivated`),
    onSuccess: () => setToggle(null),
  });

  const columns: Column<Facility>[] = [
    {
      key: 'name',
      header: 'Facility',
      cell: (f) => (
        <div>
          <p className="font-medium text-ink">{f.name}</p>
          <p className="text-xs text-ink-muted">
            {f.code} · {titleCase(f.type)}
          </p>
        </div>
      ),
    },
    { key: 'tz', header: 'Timezone', cell: (f) => f.timezone ?? '—' },
    {
      key: 'geo',
      header: 'Geo-fence',
      cell: (f) =>
        f.geofence ? (
          <span className="inline-flex items-center gap-1 text-xs">
            <MapPin className="h-3.5 w-3.5 text-brand-600" aria-hidden />
            {f.geofence.type === 'circle' ? `Circle · ${f.geofence.radius_m} m` : `Polygon · ${f.geofence.polygon?.length ?? 0} pts`}
          </span>
        ) : (
          <Badge tone="amber">Not set</Badge>
        ),
    },
    { key: 'setup', header: 'Setup', cell: (f) => <SetupChips s={byId.get(f.id)} /> },
    {
      key: 'ready',
      header: 'Ready for staff',
      cell: (f) => {
        const s = byId.get(f.id);
        if (!s) return '—';
        return s.complete ? <StatusBadge status="complete" tone="green" label="Ready" /> : <StatusBadge status="incomplete" tone="amber" label="Incomplete" />;
      },
    },
    { key: 'staff', header: 'Active staff', align: 'right', cell: (f) => byId.get(f.id)?.active_staff ?? '—' },
    { key: 'status', header: 'Status', cell: (f) => <StatusBadge status={f.status} /> },
    {
      key: 'actions',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      cell: (f) => (
        <div className="flex justify-end gap-1">
          <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEditing(f)} aria-label={`Edit ${f.name}`}>
            Edit
          </Button>
          <Button size="sm" variant="ghost" icon={<Power className="h-3.5 w-3.5" />} onClick={() => setToggle(f)}>
            {f.status === 'active' ? 'Deactivate' : 'Activate'}
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        breadcrumbs={<AdminCrumbs items={[{ label: 'Facilities' }]} />}
        title="Facilities"
        subtitle="Hospitals, clinics and units in the group. Minimum setup (address, holiday calendar, a policy set) is required before staff can be activated at a facility."
        actions={
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEditing('new')}>
            Add facility
          </Button>
        }
      />
      <FilterBar>
        <SearchInput value={q} onChange={setQ} placeholder="Search name, code, address" className="w-64" />
        <Select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          placeholder="All statuses"
          options={[
            { value: 'active', label: 'Active' },
            { value: 'inactive', label: 'Inactive' },
          ]}
          aria-label="Status filter"
        />
      </FilterBar>
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(f) => f.id}
        loading={isLoading}
        error={error ? apiErrorMessage(error) : null}
        onRetry={() => refetch()}
        empty={
          <EmptyState
            icon={Building2}
            title={q || statusFilter ? 'No facilities match' : 'No facilities yet'}
            description="Add the first hospital or clinic to start configuring the group."
            action={<Button onClick={() => setEditing('new')}>Add facility</Button>}
          />
        }
      />
      {editing && <FacilityDrawer facility={editing === 'new' ? null : editing} existingCodes={(data ?? []).map((f) => f.code)} onClose={() => setEditing(null)} />}
      <ImpactConfirm
        open={!!toggle}
        onClose={() => setToggle(null)}
        entity="facility"
        id={toggle?.id ?? null}
        name={toggle?.name ?? ''}
        activating={toggle?.status !== 'active'}
        loading={toggleM.isPending}
        onConfirm={() => toggle && toggleM.mutate(toggle)}
      />
    </div>
  );
}

function FacilityDrawer({ facility, existingCodes, onClose }: { facility: Facility | null; existingCodes: string[]; onClose: () => void }) {
  const setup = useFacilitySetup(facility?.id);
  const calendars = useHolidayCalendars();
  const [geofence, setGeofence] = useState<Geofence | undefined>(facility?.geofence);
  const [saveError, setSaveError] = useState<unknown>(null);
  const {
    register,
    handleSubmit,
    setValue,
    setError,
    formState: { errors },
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { name: facility?.name ?? '', code: facility?.code ?? '', type: facility?.type ?? 'hospital', address: facility?.address ?? '', timezone: facility?.timezone ?? 'Asia/Kolkata' },
  });

  useEffect(() => {
    if (!setup.data) return;
    setValue('calendar_ref', setup.data.calendar_ref ?? '');
    setValue('default_shift_template', setup.data.default_shift_template ?? '');
    setValue('working_hours', setup.data.working_hours ?? '');
  }, [setup.data, setValue]);

  const save = useAdminMutation(
    async (v: FormValues) => {
      const body = { name: v.name, code: v.code, type: v.type, address: v.address, timezone: v.timezone, geofence, status: facility?.status ?? ('active' as const) };
      const f = facility ? await orgApi.updateFacility(facility.id, { ...body, version: (facility as any).version }) : await orgApi.createFacility(body);
      await saveFacilitySetup(f.id, { calendar_ref: v.calendar_ref || null, default_shift_template: v.default_shift_template || null, working_hours: v.working_hours || null, version: setup.data?.version });
      return f;
    },
    {
      invalidate: [K.org, K.setup],
      success: facility ? 'Facility updated' : 'Facility created',
      quietCodes: ['DUPLICATE_CODE', 'validation_error'],
      onSuccess: onClose,
      onError: (err) => {
        setSaveError(err);
        const fe = fieldErrorsOf(err);
        Object.entries(fe).forEach(([k, m]) => setError(k as keyof FormValues, { message: m }));
        if (apiErrorCode(err) === 'DUPLICATE_CODE') setError('code', { message: 'This code is already used by another facility' });
      },
    },
  );

  const submit = handleSubmit((v) => {
    if (!facility && existingCodes.includes(v.code)) return setError('code', { message: 'This code is already used by another facility' });
    if (adminCaps.inlineGeofence && !geofenceValid(geofence)) return setSaveError(new Error('geofence'));
    setSaveError(null);
    save.mutate(v);
  });

  const geoMissing = saveError instanceof Error && saveError.message === 'geofence';
  const errCode = apiErrorCode(saveError);

  return (
    <Drawer
      open
      onClose={onClose}
      width="xl"
      title={facility ? `Edit ${facility.name}` : 'Add facility'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={save.isPending}>
            {facility ? 'Save changes' : 'Create facility'}
          </Button>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-6">
        <ConflictBanner error={saveError} invalidate={[K.org, K.setup]} onReload={onClose} />
        {!!saveError && !geoMissing && !!errCode && !['VERSION_CONFLICT', 'DUPLICATE_CODE', 'validation_error'].includes(errCode) && <Alert tone="red">{apiErrorMessage(saveError)}</Alert>}
        <Card>
          <CardHeader title="Details" />
          <FormGrid>
            <Field label="Facility name" required error={errors.name?.message}>
              <Input {...register('name')} invalid={!!errors.name} />
            </Field>
            <Field label="Code" required error={errors.code?.message} hint="Unique within the group; used in employee codes ({FACILITY}).">
              <Input {...register('code', { setValueAs: (v: string) => v.toUpperCase() })} invalid={!!errors.code} disabled={!!facility} />
            </Field>
            <Field label="Type" required error={errors.type?.message}>
              <Select {...register('type')} options={FACILITY_TYPES} />
            </Field>
            <Field label="Timezone" required error={errors.timezone?.message}>
              <Select {...register('timezone')} options={TIMEZONES} />
            </Field>
            <Field label="Address" required error={errors.address?.message} className="sm:col-span-2">
              <Textarea {...register('address')} rows={2} invalid={!!errors.address} />
            </Field>
          </FormGrid>
        </Card>

        <Card>
          <CardHeader title="Geo-fence" subtitle="Used by mobile punch validation in Attendance." />
          {geoMissing && (
            <Alert tone="red" className="mb-3">
              Set a valid geo-fence (circle radius 25–5000 m, or a polygon with at least 3 points).
            </Alert>
          )}
          {adminCaps.inlineGeofence ? (
            <GeofenceEditor value={geofence} onChange={setGeofence} />
          ) : (
            <p className="text-sm text-ink-soft">
              {facility?.geofence ? (facility.geofence.type === 'circle' ? `Circle · ${facility.geofence.radius_m} m. ` : `Polygon · ${facility.geofence.polygon?.length ?? 0} points. `) : 'No geo-fence yet. '}
              Geo-fences are managed in{' '}
              <Link to="/attendance/geofences" className="inline-flex items-center gap-1 font-medium text-brand-700 hover:underline">
                <MapPin className="h-3.5 w-3.5" aria-hidden /> Attendance → Geo-fences
              </Link>
              .
            </p>
          )}
        </Card>

        <Card>
          <CardHeader
            title="Calendar & working pattern"
            subtitle="A holiday calendar is part of minimum setup."
            actions={
              <Link to="/leave/holidays" className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline">
                <CalendarDays className="h-3.5 w-3.5" aria-hidden /> Manage holiday calendars
              </Link>
            }
          />
          <FormGrid>
            <Field label="Holiday calendar" hint={calendars.data?.find((c) => c.id === setup.data?.calendar_ref) ? undefined : 'Required before staff can be activated here.'}>
              <Select {...register('calendar_ref')} placeholder="— Not assigned —" options={(calendars.data ?? []).map((c) => ({ value: c.id, label: `${c.name} (${c.holidays} days)` }))} />
            </Field>
            <Field label="Default shift template">
              <Select {...register('default_shift_template')} placeholder="— None —" options={SHIFT_TEMPLATES} />
            </Field>
            <Field label="Operating hours" hint="e.g. 24×7 or Mon–Sat 08:00–20:00">
              <Input {...register('working_hours')} />
            </Field>
          </FormGrid>
          <p className="mt-3 text-xs text-ink-muted">
            Facility-specific policy overrides are set in{' '}
            <Link to="/admin/policies" className="text-brand-700 hover:underline">
              Policies
            </Link>
            ; departments are mapped in{' '}
            <Link to="/admin/org/departments" className="text-brand-700 hover:underline">
              Org structure
            </Link>
            .
          </p>
        </Card>
      </form>
    </Drawer>
  );
}
