import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useForm, Controller } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { Network, Pencil, Plus, Power } from 'lucide-react';
import {
  Badge,
  Button,
  Checkbox,
  DataTable,
  EmptyState,
  Field,
  FilterBar,
  FormGrid,
  Input,
  Modal,
  PageHeader,
  SearchInput,
  Select,
  StatusBadge,
  Tabs,
  type Column,
} from '@/components/ui';
import { toOptions, useDepartments, useDesignations, useFacilities, useGrades, type Department, type Designation, type Grade } from '@/api/lookups';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { titleCase } from '@/lib/utils';
import { fieldErrorsOf, K, orgApi, useAdminMutation, useRoles } from '../api';
import { AdminCrumbs, ConflictBanner, ImpactConfirm } from '../components/common';
import { EmployeePicker, useEmployeeNames } from '../components/EmployeePicker';

type Tab = 'departments' | 'designations' | 'grades';
const DEPT_TYPES = ['ICU', 'OT', 'ward', 'emergency', 'opd', 'radiology', 'lab', 'pharmacy', 'admin', 'support'].map((v) => ({ value: v, label: titleCase(v) }));
const CADRES = ['doctor', 'nurse', 'technician', 'allied_health', 'admin', 'support'].map((v) => ({ value: v, label: titleCase(v) }));

const statusOptions = [
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Inactive' },
];

export default function OrgMastersPage() {
  const { tab = 'departments' } = useParams();
  const nav = useNavigate();
  const current = (['departments', 'designations', 'grades'].includes(tab) ? tab : 'departments') as Tab;
  const deps = useDepartments();
  const des = useDesignations();
  const grd = useGrades();
  return (
    <div>
      <PageHeader
        breadcrumbs={<AdminCrumbs items={[{ label: 'Org structure' }]} />}
        title="Org structure"
        subtitle="Departments, designations and grades shared by every module. Values in use are deactivated, never deleted."
      />
      <Tabs
        className="mb-4"
        value={current}
        onChange={(k) => nav(`/admin/org/${k}`)}
        tabs={[
          { key: 'departments', label: 'Departments', count: deps.data?.length },
          { key: 'designations', label: 'Designations', count: des.data?.length },
          { key: 'grades', label: 'Grades', count: grd.data?.length },
        ]}
      />
      {current === 'departments' && <DepartmentsTab />}
      {current === 'designations' && <DesignationsTab />}
      {current === 'grades' && <GradesTab />}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Departments                                                         */
/* ------------------------------------------------------------------ */
const deptSchema = z.object({
  name: z.string().trim().min(2, 'Required'),
  code: z.string().trim().min(2, 'At least 2 characters').max(10).regex(/^[A-Z0-9-]+$/, 'Upper-case letters, digits or -'),
  facility_id: z.string().min(1, 'Required'),
  type: z.string().min(1, 'Required'),
  clinical: z.boolean(),
  head_id: z.string().nullable().optional(),
  parent_department_id: z.string().nullable().optional(),
});
type DeptForm = z.infer<typeof deptSchema>;

function DepartmentsTab() {
  const [facility, setFacility] = useState('');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<Department | 'new' | null>(null);
  const [toggle, setToggle] = useState<Department | null>(null);
  const facs = useFacilities();
  const { data, isLoading, error, refetch } = useDepartments(facility || undefined);
  const all = useDepartments();
  const names = useEmployeeNames();
  const facName = new Map((facs.data ?? []).map((f) => [f.id, f.name]));
  const depName = new Map((all.data ?? []).map((d) => [d.id, d.name]));
  const rows = (data ?? []).filter((d) => (!status || d.status === status) && (!q || `${d.name} ${d.code}`.toLowerCase().includes(q.toLowerCase())));

  const toggleM = useAdminMutation((d: Department) => orgApi.updateDepartment(d.id, { status: d.status === 'active' ? 'inactive' : 'active', version: (d as any).version }), {
    invalidate: [K.org],
    success: (_, d) => `${d.name} ${d.status === 'active' ? 'deactivated' : 'reactivated'}`,
    onSuccess: () => setToggle(null),
  });

  const columns: Column<Department>[] = [
    {
      key: 'name',
      header: 'Department',
      cell: (d) => (
        <div>
          <p className="font-medium text-ink">{d.name}</p>
          <p className="text-xs text-ink-muted">
            {d.code} · {titleCase(d.type)}
          </p>
        </div>
      ),
    },
    { key: 'facility', header: 'Facility', cell: (d) => facName.get(d.facility_id) ?? d.facility_id },
    { key: 'parent', header: 'Parent', cell: (d) => (d.parent_department_id ? depName.get(d.parent_department_id) ?? '—' : '—') },
    { key: 'clinical', header: 'Category', cell: (d) => <Badge tone={d.clinical ? 'teal' : 'gray'}>{d.clinical ? 'Clinical' : 'Non-clinical'}</Badge> },
    { key: 'head', header: 'Head', cell: (d) => (d.head_id ? names.get(d.head_id) ?? d.head_id : <span className="text-amber-700">Not assigned</span>) },
    { key: 'staff', header: 'Staff', align: 'right', cell: (d) => d.employee_count ?? '—' },
    { key: 'status', header: 'Status', cell: (d) => <StatusBadge status={d.status} /> },
    {
      key: 'actions',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      cell: (d) => (
        <div className="flex justify-end gap-1">
          <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEdit(d)}>
            Edit
          </Button>
          <Button size="sm" variant="ghost" icon={<Power className="h-3.5 w-3.5" />} onClick={() => setToggle(d)}>
            {d.status === 'active' ? 'Deactivate' : 'Activate'}
          </Button>
        </div>
      ),
    },
  ];

  return (
    <>
      <FilterBar>
        <SearchInput value={q} onChange={setQ} placeholder="Search departments" className="w-56" />
        <Select value={facility} onChange={(e) => setFacility(e.target.value)} placeholder="All facilities" options={toOptions(facs.data)} aria-label="Facility" />
        <Select value={status} onChange={(e) => setStatus(e.target.value)} placeholder="All statuses" options={statusOptions} aria-label="Status" />
        <div className="ml-auto !min-w-0">
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEdit('new')}>
            Add department
          </Button>
        </div>
      </FilterBar>
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(d) => d.id}
        loading={isLoading}
        error={error ? apiErrorMessage(error) : null}
        onRetry={() => refetch()}
        empty={<EmptyState icon={Network} title="No departments" description="Add departments and map them to a facility." action={<Button onClick={() => setEdit('new')}>Add department</Button>} />}
      />
      {edit && <DepartmentModal dept={edit === 'new' ? null : edit} all={all.data ?? []} defaultFacility={facility} onClose={() => setEdit(null)} />}
      <ImpactConfirm
        open={!!toggle}
        onClose={() => setToggle(null)}
        entity="department"
        id={toggle?.id ?? null}
        name={toggle?.name ?? ''}
        activating={toggle?.status !== 'active'}
        loading={toggleM.isPending}
        onConfirm={() => toggle && toggleM.mutate(toggle)}
      />
    </>
  );
}

function DepartmentModal({ dept, all, defaultFacility, onClose }: { dept: Department | null; all: Department[]; defaultFacility: string; onClose: () => void }) {
  const facs = useFacilities();
  const [err, setErr] = useState<unknown>(null);
  const {
    register,
    handleSubmit,
    control,
    watch,
    setError,
    formState: { errors },
  } = useForm<DeptForm>({
    resolver: zodResolver(deptSchema),
    defaultValues: {
      name: dept?.name ?? '',
      code: dept?.code ?? '',
      facility_id: dept?.facility_id ?? defaultFacility ?? '',
      type: dept?.type ?? 'ward',
      clinical: dept?.clinical ?? true,
      head_id: dept?.head_id ?? null,
      parent_department_id: dept?.parent_department_id ?? null,
    },
  });
  const facilityId = watch('facility_id');
  const parents = all.filter((d) => d.facility_id === facilityId && d.id !== dept?.id && d.status === 'active');

  const save = useAdminMutation(
    (v: DeptForm) => {
      const body = { ...v, head_id: v.head_id || null, parent_department_id: v.parent_department_id || null };
      return dept ? orgApi.updateDepartment(dept.id, { ...body, version: (dept as any).version }) : orgApi.createDepartment({ ...body, status: 'active' });
    },
    {
      invalidate: [K.org],
      success: dept ? 'Department updated' : 'Department created',
      quietCodes: ['DUPLICATE_CODE', 'validation_error'],
      onSuccess: onClose,
      onError: (e) => {
        setErr(e);
        Object.entries(fieldErrorsOf(e)).forEach(([k, m]) => setError(k as keyof DeptForm, { message: m }));
        if (apiErrorCode(e) === 'DUPLICATE_CODE') setError('code', { message: 'Code already exists' });
      },
    },
  );

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={dept ? `Edit ${dept.name}` : 'Add department'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={handleSubmit((v) => save.mutate(v))}>
            Save
          </Button>
        </>
      }
    >
      <ConflictBanner error={err} invalidate={[K.org]} onReload={onClose} />
      <FormGrid>
        <Field label="Name" required error={errors.name?.message}>
          <Input {...register('name')} invalid={!!errors.name} />
        </Field>
        <Field label="Code" required error={errors.code?.message}>
          <Input {...register('code', { setValueAs: (v: string) => v.toUpperCase() })} invalid={!!errors.code} />
        </Field>
        <Field label="Facility" required error={errors.facility_id?.message}>
          <Select {...register('facility_id')} placeholder="Select facility" options={toOptions((facs.data ?? []).filter((f) => f.status === 'active' || f.id === dept?.facility_id))} />
        </Field>
        <Field label="Type" required>
          <Select {...register('type')} options={DEPT_TYPES} />
        </Field>
        <Field label="Parent department" hint="Optional — for sub-units (e.g. NICU under Paediatrics).">
          <Select {...register('parent_department_id', { setValueAs: (v) => v || null })} placeholder="— None (top level) —" options={toOptions(parents)} />
        </Field>
        <Field label="Department head">
          <Controller control={control} name="head_id" render={({ field }) => <EmployeePicker value={field.value} onChange={(id) => field.onChange(id)} filter={facilityId ? { facility_id: facilityId } : undefined} />} />
        </Field>
        <div className="sm:col-span-2">
          <Checkbox {...register('clinical')} label="Clinical department (credential checks apply to rostering)" />
        </div>
      </FormGrid>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Designations                                                        */
/* ------------------------------------------------------------------ */
const desSchema = z.object({
  name: z.string().trim().min(2, 'Required'),
  code: z.string().trim().max(12).regex(/^[A-Z0-9-]*$/, 'Upper-case letters, digits or -').optional(),
  clinical: z.boolean(),
  cadre: z.string().min(1, 'Required'),
  default_role_code: z.string().optional(),
});
type DesForm = z.infer<typeof desSchema>;

function DesignationsTab() {
  const { data, isLoading, error, refetch } = useDesignations();
  const roles = useRoles();
  const [q, setQ] = useState('');
  const [cadre, setCadre] = useState('');
  const [edit, setEdit] = useState<Designation | 'new' | null>(null);
  const [toggle, setToggle] = useState<Designation | null>(null);
  const rows = (data ?? []).filter((d) => (!cadre || d.cadre === cadre) && (!q || `${d.name} ${d.code ?? ''}`.toLowerCase().includes(q.toLowerCase())));
  const toggleM = useAdminMutation((d: Designation) => orgApi.updateDesignation(d.id, { status: (d.status ?? 'active') === 'active' ? 'inactive' : 'active', version: (d as any).version }), {
    invalidate: [K.org],
    success: 'Designation updated',
    onSuccess: () => setToggle(null),
  });
  const columns: Column<Designation>[] = [
    { key: 'name', header: 'Designation', cell: (d) => <span className="font-medium text-ink">{d.name}</span> },
    { key: 'code', header: 'Code', cell: (d) => d.code ?? '—' },
    { key: 'cadre', header: 'Cadre', cell: (d) => titleCase(d.cadre) },
    { key: 'role', header: 'Default role', cell: (d) => roles.data?.find((r) => r.code === d.default_role_code)?.name ?? (d.default_role_code ? titleCase(d.default_role_code) : 'General Employee') },
    { key: 'clinical', header: 'Category', cell: (d) => <Badge tone={d.clinical ? 'teal' : 'gray'}>{d.clinical ? 'Clinical' : 'Non-clinical'}</Badge> },
    { key: 'status', header: 'Status', cell: (d) => <StatusBadge status={d.status ?? 'active'} /> },
    {
      key: 'a',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      cell: (d) => (
        <div className="flex justify-end gap-1">
          <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEdit(d)}>
            Edit
          </Button>
          <Button size="sm" variant="ghost" icon={<Power className="h-3.5 w-3.5" />} onClick={() => setToggle(d)}>
            {(d.status ?? 'active') === 'active' ? 'Deactivate' : 'Activate'}
          </Button>
        </div>
      ),
    },
  ];
  return (
    <>
      <FilterBar>
        <SearchInput value={q} onChange={setQ} placeholder="Search designations" className="w-56" />
        <Select value={cadre} onChange={(e) => setCadre(e.target.value)} placeholder="All cadres" options={CADRES} aria-label="Cadre" />
        <div className="ml-auto !min-w-0">
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEdit('new')}>
            Add designation
          </Button>
        </div>
      </FilterBar>
      <DataTable columns={columns} rows={rows} rowKey={(d) => d.id} loading={isLoading} error={error ? apiErrorMessage(error) : null} onRetry={() => refetch()} empty={<EmptyState title="No designations" action={<Button onClick={() => setEdit('new')}>Add designation</Button>} />} />
      {edit && <DesignationModal des={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      <ImpactConfirm open={!!toggle} onClose={() => setToggle(null)} entity="designation" id={toggle?.id ?? null} name={toggle?.name ?? ''} activating={(toggle?.status ?? 'active') !== 'active'} loading={toggleM.isPending} onConfirm={() => toggle && toggleM.mutate(toggle)} />
    </>
  );
}

function DesignationModal({ des, onClose }: { des: Designation | null; onClose: () => void }) {
  const roles = useRoles();
  const [err, setErr] = useState<unknown>(null);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<DesForm>({ resolver: zodResolver(desSchema), defaultValues: { name: des?.name ?? '', code: des?.code ?? '', clinical: des?.clinical ?? false, cadre: des?.cadre ?? 'admin', default_role_code: des?.default_role_code ?? '' } });
  const save = useAdminMutation((v: DesForm) => (des ? orgApi.updateDesignation(des.id, { ...v, version: (des as any).version }) : orgApi.createDesignation({ ...v, status: 'active' })), {
    invalidate: [K.org],
    success: des ? 'Designation updated' : 'Designation created — available across modules immediately',
    quietCodes: ['DUPLICATE_CODE', 'validation_error'],
    onSuccess: onClose,
    onError: (e) => {
      setErr(e);
      Object.entries(fieldErrorsOf(e)).forEach(([k, m]) => setError(k as keyof DesForm, { message: m }));
      if (apiErrorCode(e) === 'DUPLICATE_CODE') setError('code', { message: 'Code already exists' });
    },
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={des ? `Edit ${des.name}` : 'Add designation'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={handleSubmit((v) => save.mutate(v))}>
            Save
          </Button>
        </>
      }
    >
      <ConflictBanner error={err} invalidate={[K.org]} onReload={onClose} />
      <FormGrid>
        <Field label="Name" required error={errors.name?.message} className="sm:col-span-2">
          <Input {...register('name')} invalid={!!errors.name} />
        </Field>
        <Field label="Code" error={errors.code?.message}>
          <Input {...register('code', { setValueAs: (v: string) => v.toUpperCase() })} />
        </Field>
        <Field label="Cadre" required>
          <Select {...register('cadre')} options={CADRES} />
        </Field>
        {roles.data && (
          <Field label="Default role" className="sm:col-span-2" hint="Given automatically when a new employee with this job title is activated. Everyone also gets General Employee.">
            <Select {...register('default_role_code')} placeholder="General Employee only" options={roles.data.filter((r) => r.code && (r.active || r.code === des?.default_role_code) && r.code !== 'employee' && r.code !== 'super_admin').map((r) => ({ value: r.code!, label: r.name }))} />
          </Field>
        )}
        <div className="sm:col-span-2">
          <Checkbox {...register('clinical')} label="Clinical designation (requires professional credentials)" />
        </div>
      </FormGrid>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Grades                                                              */
/* ------------------------------------------------------------------ */
const grdSchema = z.object({
  code: z.string().trim().min(1, 'Required').max(6).regex(/^[A-Z0-9-]+$/, 'Upper-case letters, digits or -'),
  name: z.string().trim().min(2, 'Required'),
  band: z.string().trim().min(1, 'Required').max(4),
  rank: z.coerce.number().int().min(1, '≥ 1').max(99),
});
type GrdForm = z.infer<typeof grdSchema>;

function GradesTab() {
  const { data, isLoading, error, refetch } = useGrades();
  const [edit, setEdit] = useState<Grade | 'new' | null>(null);
  const [toggle, setToggle] = useState<Grade | null>(null);
  const rows = [...(data ?? [])].sort((a, b) => a.band.localeCompare(b.band) || (a.rank ?? 99) - (b.rank ?? 99));
  const toggleM = useAdminMutation((g: Grade) => orgApi.updateGrade(g.id, { status: (g.status ?? 'active') === 'active' ? 'inactive' : 'active', version: (g as any).version }), {
    invalidate: [K.org],
    success: 'Grade updated',
    onSuccess: () => setToggle(null),
  });
  const columns: Column<Grade>[] = [
    { key: 'code', header: 'Code', cell: (g) => <span className="font-mono font-medium text-ink">{g.code}</span> },
    { key: 'name', header: 'Name', cell: (g) => g.name },
    { key: 'band', header: 'Band', cell: (g) => <Badge tone="blue">{g.band}</Badge> },
    { key: 'rank', header: 'Rank', align: 'right', cell: (g) => g.rank ?? '—' },
    { key: 'status', header: 'Status', cell: (g) => <StatusBadge status={g.status ?? 'active'} /> },
    {
      key: 'a',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      cell: (g) => (
        <div className="flex justify-end gap-1">
          <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEdit(g)}>
            Edit
          </Button>
          <Button size="sm" variant="ghost" icon={<Power className="h-3.5 w-3.5" />} onClick={() => setToggle(g)}>
            {(g.status ?? 'active') === 'active' ? 'Deactivate' : 'Activate'}
          </Button>
        </div>
      ),
    },
  ];
  return (
    <>
      <FilterBar>
        <p className="text-sm text-ink-muted">Grades drive policy overrides (overtime, notice) and pay bands.</p>
        <div className="ml-auto !min-w-0">
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEdit('new')}>
            Add grade
          </Button>
        </div>
      </FilterBar>
      <DataTable columns={columns} rows={rows} rowKey={(g) => g.id} loading={isLoading} error={error ? apiErrorMessage(error) : null} onRetry={() => refetch()} empty={<EmptyState title="No grades" action={<Button onClick={() => setEdit('new')}>Add grade</Button>} />} />
      {edit && <GradeModal grade={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      <ImpactConfirm open={!!toggle} onClose={() => setToggle(null)} entity="grade" id={toggle?.id ?? null} name={toggle ? `${toggle.code} ${toggle.name}` : ''} activating={(toggle?.status ?? 'active') !== 'active'} loading={toggleM.isPending} onConfirm={() => toggle && toggleM.mutate(toggle)} />
    </>
  );
}

function GradeModal({ grade, onClose }: { grade: Grade | null; onClose: () => void }) {
  const [err, setErr] = useState<unknown>(null);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<GrdForm>({ resolver: zodResolver(grdSchema), defaultValues: { code: grade?.code ?? '', name: grade?.name ?? '', band: grade?.band ?? '', rank: grade?.rank ?? 10 } });
  const save = useAdminMutation((v: GrdForm) => (grade ? orgApi.updateGrade(grade.id, { ...v, version: (grade as any).version }) : orgApi.createGrade({ ...v, status: 'active' })), {
    invalidate: [K.org],
    success: grade ? 'Grade updated' : 'Grade created',
    quietCodes: ['DUPLICATE_CODE', 'validation_error'],
    onSuccess: onClose,
    onError: (e) => {
      setErr(e);
      Object.entries(fieldErrorsOf(e)).forEach(([k, m]) => setError(k as keyof GrdForm, { message: m }));
      if (apiErrorCode(e) === 'DUPLICATE_CODE') setError('code', { message: 'Code already exists' });
    },
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={grade ? `Edit grade ${grade.code}` : 'Add grade'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={handleSubmit((v) => save.mutate(v))}>
            Save
          </Button>
        </>
      }
    >
      <ConflictBanner error={err} invalidate={[K.org]} onReload={onClose} />
      <FormGrid>
        <Field label="Code" required error={errors.code?.message}>
          <Input {...register('code', { setValueAs: (v: string) => v.toUpperCase() })} invalid={!!errors.code} disabled={!!grade} />
        </Field>
        <Field label="Name" required error={errors.name?.message}>
          <Input {...register('name')} invalid={!!errors.name} />
        </Field>
        <Field label="Band" required error={errors.band?.message} hint="e.g. M, N, T, A, S">
          <Input {...register('band', { setValueAs: (v: string) => v.toUpperCase() })} invalid={!!errors.band} />
        </Field>
        <Field label="Rank within band" required error={errors.rank?.message} hint="1 = most senior">
          <Input type="number" {...register('rank')} invalid={!!errors.rank} />
        </Field>
      </FormGrid>
    </Modal>
  );
}
