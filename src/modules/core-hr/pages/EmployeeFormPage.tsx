import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Plus, Save } from 'lucide-react';
import { toast } from 'sonner';
import { useDepartments, useDesignations, useEmployeeOptions, useFacilities, useGrades, employeeOptions, toOptions } from '@/api/lookups';
import { Alert, Button, Card, CardHeader, Checkbox, ErrorState, Field, FormGrid, Input, Modal, Select, Skeleton, Textarea } from '@/components/ui';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { usePermissions } from '@/auth/store';
import { pathAvailable } from '@/auth/modules';
import { env } from '@/config/env';
import { useSeatUsage } from '@/modules/company/api';
import { useAssignWorkMode } from '@/modules/attendance/api';
import { DOW_SHORT } from '@/modules/attendance/constants';
import { orgToday } from '@/modules/attendance/time';
import type { WorkMode } from '@/modules/attendance/types';
import { coreApi, coreKeys, useEmployee, type MasterKind } from '../api';
import { MasterModal } from './OrganisationPage';
import { EMPLOYMENT_TYPE_LABEL, type EmployeeFormValues } from '../types';

const phone = z.string().regex(/^\+?[0-9 ()-]{8,18}$/, 'Enter a valid phone number');
const optionalEmail = z.string().email('Enter a valid email').or(z.literal('')).optional();

const schema = z.object({
  title: z.string().optional(),
  first_name: z.string().trim().min(1, 'First name is required').max(60),
  middle_name: z.string().optional(),
  last_name: z.string().trim().min(1, 'Last name is required').max(60),
  dob: z.string().min(1, 'Date of birth is required'),
  gender: z.string().min(1, 'Gender is required'),
  blood_group: z.string().optional(),
  nationality: z.string().optional(),
  marital_status: z.string().optional(),
  national_id: z.string().regex(/^[0-9A-Za-z-]{6,20}$/, 'Enter a valid ID number').or(z.literal('')).optional(),
  personal_email: optionalEmail,
  work_email: optionalEmail,
  phone,
  official_phone: phone.or(z.literal('')).optional(),
  present_address: z.string().optional(),
  permanent_address: z.string().optional(),
  emergency_name: z.string().trim().min(1, 'Emergency contact name is required'),
  emergency_relation: z.string().optional(),
  emergency_phone: phone,
  facility_id: z.string().min(1, 'Facility is required'),
  department_id: z.string().min(1, 'Department is required'),
  designation_id: z.string().min(1, 'Designation is required'),
  grade_id: z.string().min(1, 'Grade is required'),
  employment_type: z.string().min(1, 'Employment type is required'),
  date_of_joining: z.string().min(1, 'Date of joining is required'),
  reporting_manager_id: z.string().optional(),
  probation_months: z.string().optional(),
  notice_period_days: z.string().optional(),
  registration_no: z.string().optional(),
  council: z.string().optional(),
  specialisation: z.string().optional(),
  qualifications: z.string().optional(),
});

export function EmployeeFormPage() {
  const { id } = useParams();
  const isEdit = !!id;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { user, can } = usePermissions();
  const { pathname } = useLocation();
  const saas = !env.useMockApi;
  const seats = useSeatUsage(saas && !isEdit && pathname.endsWith('/new'));
  const full = seats.data?.available === 0;
  // Work preference belongs to the attendance module and needs its own permission.
  const canSetMode = !isEdit && can(['attendance.workmode.assign', 'attendance.edit']) && pathAvailable('/attendance/work-modes', user?.modules);
  const assignMode = useAssignWorkMode();
  const existing = useEmployee(id);
  const [master, setMaster] = useState<MasterKind | null>(null);
  const [mode, setMode] = useState<WorkMode>('office');
  const [officeDays, setOfficeDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [serverError, setServerError] = useState<string | null>(null);
  const [dup, setDup] = useState<{ message: string; existingId?: string; hard: boolean } | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [saving, setSaving] = useState(false);

  const form = useForm<EmployeeFormValues>({
    resolver: zodResolver(schema),
    mode: 'onTouched',
    defaultValues: { nationality: 'Indian', probation_months: '6', facility_id: user?.facility_id ?? '' },
  });
  const { register, handleSubmit, watch, reset, setValue, setError, formState } = form;
  const err = formState.errors;

  useEffect(() => {
    const e = existing.data;
    if (!e) return;
    reset({
      title: e.title,
      first_name: e.first_name,
      middle_name: e.middle_name,
      last_name: e.last_name,
      dob: e.dob ?? '',
      gender: e.gender,
      blood_group: e.blood_group,
      nationality: e.nationality,
      marital_status: e.marital_status,
      personal_email: e.personal_email ?? '',
      work_email: e.work_email ?? '',
      phone: e.phone,
      official_phone: e.official_phone ?? '',
      present_address: e.present_address,
      permanent_address: e.permanent_address,
      emergency_name: e.emergency_contact?.name ?? '',
      emergency_relation: e.emergency_contact?.relation,
      emergency_phone: e.emergency_contact?.phone ?? '',
      facility_id: e.facility_id,
      department_id: e.department_id,
      designation_id: e.designation_id,
      grade_id: e.grade_id,
      employment_type: e.employment_type,
      date_of_joining: e.date_of_joining,
      reporting_manager_id: e.reporting_manager_id ?? '',
      notice_period_days: e.notice_period_days ? String(e.notice_period_days) : '',
      registration_no: e.clinical?.registration_no,
      council: e.clinical?.council,
      specialisation: e.clinical?.specialisation,
      qualifications: e.clinical?.qualifications,
    });
  }, [existing.data, reset]);

  const facilityId = watch('facility_id');
  const departmentId = watch('department_id');
  const designationId = watch('designation_id');
  const facilities = useFacilities();
  const departments = useDepartments(facilityId || undefined);
  const designations = useDesignations();
  const grades = useGrades();
  const managers = useEmployeeOptions({ facility_id: facilityId || undefined });

  const isClinical = useMemo(() => !!designations.data?.find((d) => d.id === designationId)?.clinical, [designations.data, designationId]);
  const [pendingMaster, setPendingMaster] = useState<{ kind: MasterKind; id: string } | null>(null);
  useEffect(() => {
    if (!pendingMaster) return;
    const list: { id: string }[] | undefined = { department: departments.data, designation: designations.data, grade: grades.data }[pendingMaster.kind];
    if (!list?.some((x) => x.id === pendingMaster.id)) return;
    // After the new option is rendered.
    const timer = setTimeout(() => {
      setValue(`${pendingMaster.kind}_id`, pendingMaster.id, { shouldValidate: true });
      setPendingMaster(null);
    });
    return () => clearTimeout(timer);
  }, [pendingMaster, departments.data, designations.data, grades.data, setValue]);
  const coreLocked = isEdit && !existing.data?.viewer.can_edit_core;

  useEffect(() => {
    if (departmentId && departments.data && !departments.data.some((d) => d.id === departmentId)) setValue('department_id', '');
  }, [departments.data, departmentId, setValue]);

  const save = async (values: EmployeeFormValues, override?: string) => {
    setServerError(null);
    setSaving(true);
    try {
      const saved = isEdit ? await coreApi.update(id!, values, existing.data?.version) : await coreApi.create(values, override);
      qc.invalidateQueries({ queryKey: coreKeys.employees });
      qc.invalidateQueries({ queryKey: ['company'] });
      if (canSetMode && mode !== 'office') {
        const from = values.date_of_joining > orgToday() ? values.date_of_joining : orgToday();
        // The employee exists either way; a failure here shows its own message and can be fixed under Work Modes.
        await assignMode.mutateAsync({ employee_id: saved.id, mode, office_days: mode === 'hybrid' ? officeDays : undefined, effective_from: from }).catch(() => undefined);
      }
      toast.success(isEdit ? 'Employee updated' : 'Employee created in pre-boarding. Complete checks, then activate.');
      navigate(`/employees/${saved.id}`);
    } catch (e: any) {
      const code = apiErrorCode(e);
      const fe = e?.response?.data?.error?.field_errors as Record<string, string> | undefined;
      // mock: field_errors.existing_id · backend: details.employee_id (hard) / details.candidates[0].employee_id (fuzzy)
      const details = e?.response?.data?.error?.details as { employee_id?: string; candidates?: { employee_id: string }[] } | undefined;
      if (code === 'DUPLICATE_IDENTITY' || code === 'POSSIBLE_DUPLICATE') {
        setDup({ message: apiErrorMessage(e), existingId: fe?.existing_id ?? details?.employee_id ?? details?.candidates?.[0]?.employee_id, hard: code === 'DUPLICATE_IDENTITY' });
      } else if (code === 'VERSION_CONFLICT') {
        setServerError('Someone else updated this employee while you were editing. Reload the page to see the latest version.');
      } else {
        if (fe) Object.entries(fe).forEach(([k, v]) => v && setError(k as keyof EmployeeFormValues, { message: v }));
        setServerError(apiErrorMessage(e));
      }
    } finally {
      setSaving(false);
    }
  };

  if (isEdit && existing.isLoading) return <Skeleton className="h-96 w-full" />;
  if (isEdit && existing.error) return <ErrorState message={apiErrorMessage(existing.error)} onRetry={existing.refetch} />;

  const withAdd = (label: string, kind: MasterKind) => (
    <span className="flex items-center justify-between">
      <span>
        {label}
        <span className="ml-0.5 text-red-500">*</span>
      </span>
      {can('org.edit') && !coreLocked && (
        <button type="button" onClick={() => setMaster(kind)} className="inline-flex items-center gap-0.5 rounded px-1 font-medium text-brand-700 hover:underline" aria-label={`Add ${kind}`}>
          <Plus className="h-3 w-3" aria-hidden /> Add
        </button>
      )}
    </span>
  );
  const actions = (
    <Button type="submit" loading={saving} disabled={full} icon={<Save className="h-4 w-4" />}>
      {isEdit ? 'Save changes' : 'Save employee'}
    </Button>
  );

  return (
    <div>
      <form onSubmit={handleSubmit((v) => save(v))} noValidate>
        <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
          <div>
            <Link to={isEdit ? `/employees/${id}` : '/employees'} className="mb-1 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-ink">
              <ArrowLeft className="h-4 w-4" /> {isEdit ? 'Back to profile' : 'Employees'}
            </Link>
            <h1 className="text-xl font-semibold">{isEdit ? `Edit ${existing.data?.full_name}` : 'New Employee'}</h1>
            <p className="mt-1 text-sm text-ink-muted">{isEdit ? 'Changes are written to the audit log.' : 'The employee code and login are created when you activate the employee.'}</p>
          </div>
          {actions}
        </div>

        {seats.data && seats.data.limit !== null && (
          <Alert tone={full ? 'red' : seats.data.available! <= Math.min(3, seats.data.limit / 10) ? 'amber' : 'blue'} className="mb-4">
            {full ? 'Your subscription is full: ' : ''}
            {seats.data.used} of {seats.data.limit} employees in your subscription are used.{' '}
            {full && (can('admin.settings.manage') ? <Link to="/account" className="font-medium underline">Request more employees</Link> : 'Ask your Company Admin to request more.')}
          </Alert>
        )}
        {serverError && (
          <Alert tone="red" className="mb-4">
            {serverError}
          </Alert>
        )}

        <div className="grid items-start gap-5 xl:grid-cols-2">
          <Card>
            <CardHeader title="Basic Information" />
            <FormGrid>
                <Field label="Title">
                  <Select {...register('title')} options={['Dr', 'Mr', 'Ms', 'Mrs'].map((t) => ({ value: t, label: t }))} placeholder="—" />
                </Field>
                <Field label="First name" required error={err.first_name?.message}>
                  <Input {...register('first_name')} invalid={!!err.first_name} />
                </Field>
                <Field label="Middle name">
                  <Input {...register('middle_name')} />
                </Field>
                <Field label="Last name" required error={err.last_name?.message}>
                  <Input {...register('last_name')} invalid={!!err.last_name} />
                </Field>
                <Field label="Date of birth" required error={err.dob?.message}>
                  <Input type="date" {...register('dob')} invalid={!!err.dob} />
                </Field>
                <Field label="Gender" required error={err.gender?.message}>
                  <Select {...register('gender')} invalid={!!err.gender} options={[{ value: 'female', label: 'Female' }, { value: 'male', label: 'Male' }, { value: 'other', label: 'Other' }]} placeholder="Select" />
                </Field>
                <Field label="Blood group">
                  <Select {...register('blood_group')} options={['A+', 'A-', 'B+', 'B-', 'O+', 'O-', 'AB+', 'AB-'].map((b) => ({ value: b, label: b }))} placeholder="—" />
                </Field>
                <Field label="Nationality">
                  <Input {...register('nationality')} />
                </Field>
                <Field label="Marital status">
                  <Select {...register('marital_status')} options={['single', 'married', 'divorced', 'widowed'].map((m) => ({ value: m, label: m[0]!.toUpperCase() + m.slice(1) }))} placeholder="—" />
                </Field>
                <Field label="National ID" error={err.national_id?.message} hint={isEdit ? 'Leave blank to keep the stored value (shown masked).' : 'Used to block duplicate identities. Stored encrypted, shown masked.'}>
                  <Input {...register('national_id')} autoComplete="off" placeholder={isEdit ? existing.data?.national_id_masked ?? '' : ''} />
                </Field>
                <Field label="Personal phone" required error={err.phone?.message}>
                  <Input {...register('phone')} invalid={!!err.phone} placeholder="+91 98450 00000" />
                </Field>
                <Field label="Official phone" error={err.official_phone?.message}>
                  <Input {...register('official_phone')} />
                </Field>
                <Field label="Personal email" error={err.personal_email?.message}>
                  <Input type="email" {...register('personal_email')} />
                </Field>
                <Field label="Official email" error={err.work_email?.message} hint="Generated on activation if left blank.">
                  <Input type="email" {...register('work_email')} />
                </Field>
            </FormGrid>
          </Card>

          <div className="space-y-5">
            <Card>
              <CardHeader title="Job Information" />
              {coreLocked && (
                <Alert tone="blue" className="mb-4">
                  Use an employment action (transfer / promote) from the profile to request changes to these fields.
                </Alert>
              )}
              <FormGrid>
                <Field label="Work location" required error={err.facility_id?.message}>
                  <Select {...register('facility_id')} disabled={coreLocked} invalid={!!err.facility_id} options={toOptions(facilities.data?.filter((f) => f.status === 'active'))} placeholder="Select work location" />
                </Field>
                <Field label={withAdd('Department', 'department')} error={err.department_id?.message}>
                  <Select {...register('department_id')} disabled={coreLocked || !facilityId} invalid={!!err.department_id} options={toOptions(departments.data?.filter((d) => d.status === 'active'))} placeholder={facilityId ? 'Select department' : 'Choose a work location first'} />
                </Field>
                <Field label={withAdd('Designation', 'designation')} error={err.designation_id?.message}>
                  <Select {...register('designation_id')} disabled={coreLocked} invalid={!!err.designation_id} options={(designations.data ?? []).map((d) => ({ value: d.id, label: `${d.name}${d.clinical ? ' · clinical' : ''}` }))} placeholder="Select designation" />
                </Field>
                <Field label={withAdd('Grade', 'grade')} error={err.grade_id?.message}>
                  <Select {...register('grade_id')} disabled={coreLocked} invalid={!!err.grade_id} options={(grades.data ?? []).map((g) => ({ value: g.id, label: `${g.code} — ${g.name}` }))} placeholder="Select grade" />
                </Field>
                <Field label="Employment type" required error={err.employment_type?.message}>
                  <Select {...register('employment_type')} disabled={coreLocked} invalid={!!err.employment_type} options={Object.entries(EMPLOYMENT_TYPE_LABEL).map(([value, label]) => ({ value, label }))} placeholder="Select type" />
                </Field>
                <Field label="Date of joining" required error={err.date_of_joining?.message}>
                  <Input type="date" {...register('date_of_joining')} disabled={coreLocked} invalid={!!err.date_of_joining} />
                </Field>
                <Field label="Reports to" error={err.reporting_manager_id?.message} hint="Required for everyone except the top of the hierarchy. Must be an active employee.">
                  <Select {...register('reporting_manager_id')} disabled={coreLocked} options={employeeOptions(managers.data?.filter((m) => m.id !== id && m.status !== 'suspended'))} placeholder="Select manager" />
                </Field>
                {!isEdit && (
                  <Field label="Probation period (months)" hint="Default comes from the probation policy for the grade.">
                    <Select {...register('probation_months')} options={['0', '3', '6', '12'].map((m) => ({ value: m, label: m === '0' ? 'No probation' : `${m} months` }))} />
                  </Field>
                )}
                <Field label="Notice period (days)" hint="Leave blank to use the policy default.">
                  <Input type="number" min={0} {...register('notice_period_days')} disabled={coreLocked} />
                </Field>
                {canSetMode && (
                  <Field label="Work preference" htmlFor="ef-mode" hint="Decides where this employee can punch in.">
                    <Select
                      id="ef-mode"
                      value={mode}
                      onChange={(e) => setMode(e.target.value as WorkMode)}
                      options={[
                        { value: 'office', label: 'Office' },
                        { value: 'hybrid', label: 'Hybrid' },
                        { value: 'anywhere', label: 'Anywhere' },
                        { value: 'work_from_home', label: 'Work from home (add the home location first)', disabled: true },
                        { value: 'field', label: 'Field (choose zones under Work Modes)', disabled: true },
                      ]}
                    />
                  </Field>
                )}
                {canSetMode && mode === 'hybrid' && (
                  <Field label="Office days" className="sm:col-span-2" error={!officeDays.length ? 'Choose at least one day' : undefined}>
                    <div className="flex flex-wrap gap-3">
                      {DOW_SHORT.map((d, i) => (
                        <Checkbox key={d} label={d} checked={officeDays.includes(i)} onChange={() => setOfficeDays((s) => (s.includes(i) ? s.filter((x) => x !== i) : [...s, i].sort()))} />
                      ))}
                    </div>
                  </Field>
                )}
              </FormGrid>
            </Card>
            {isClinical && (
              <Card>
                <CardHeader title="Clinical Registration" subtitle="Clinical staff cannot be activated until their licence is verified." />
                <FormGrid>
                <Field label="Registration number" error={err.registration_no?.message} hint="Required before clinical activation.">
                  <Input {...register('registration_no')} />
                </Field>
                <Field label="Council / registry">
                  <Select
                    {...register('council')}
                    options={['Karnataka Medical Council', 'National Medical Commission', 'Karnataka Nursing Council', 'Indian Nursing Council', 'Karnataka Pharmacy Council', 'Allied Health Council'].map((c) => ({ value: c, label: c }))}
                    placeholder="Select council"
                  />
                </Field>
                <Field label="Specialisation">
                  <Input {...register('specialisation')} />
                </Field>
                <Field label="Qualifications">
                  <Input {...register('qualifications')} placeholder="e.g. MBBS, MD" />
                </Field>
                </FormGrid>
              </Card>
            )}
          </div>

          <Card>
            <CardHeader title="Address" />
            <FormGrid>
                <Field label="Present address" className="sm:col-span-2">
                  <Textarea rows={2} {...register('present_address')} />
                </Field>
                <Field label="Permanent address" className="sm:col-span-2">
                  <Textarea rows={2} {...register('permanent_address')} />
                </Field>
            </FormGrid>
          </Card>
          <Card>
            <CardHeader title="Emergency Contact" />
            <FormGrid>
                <Field label="Name" required error={err.emergency_name?.message}>
                  <Input {...register('emergency_name')} invalid={!!err.emergency_name} />
                </Field>
                <Field label="Relation">
                  <Select {...register('emergency_relation')} options={['spouse', 'parent', 'sibling', 'child', 'friend', 'other'].map((r) => ({ value: r, label: r[0]!.toUpperCase() + r.slice(1) }))} placeholder="—" />
                </Field>
                <Field label="Phone" required error={err.emergency_phone?.message}>
                  <Input {...register('emergency_phone')} invalid={!!err.emergency_phone} />
                </Field>
            </FormGrid>
          </Card>
        </div>
        <div className="mt-5 flex justify-end">{actions}</div>
      </form>

      <MasterModal key={master ?? 'none'} kind={master} record={null} facilityId={facilityId} onClose={() => setMaster(null)} onSaved={(r) => r?.id && setPendingMaster({ kind: master!, id: r.id })} />

      <Modal
        open={!!dup}
        onClose={() => setDup(null)}
        title={dup?.hard ? 'Duplicate identity — cannot create' : 'Possible duplicate found'}
        footer={
          <>
            {dup?.existingId && (
              <Link to={`/employees/${dup.existingId}`}>
                <Button variant="outline">View existing record</Button>
              </Link>
            )}
            {!dup?.hard && (
              <Button
                disabled={overrideReason.trim().length < 5}
                loading={saving}
                onClick={() => {
                  setDup(null);
                  handleSubmit((v) => save(v, overrideReason.trim()))();
                }}
              >
                Create anyway
              </Button>
            )}
          </>
        }
      >
        <Alert tone={dup?.hard ? 'red' : 'amber'}>{dup?.message}</Alert>
        {dup?.hard ? (
          <p className="mt-3 text-sm text-ink-soft">One person has one employee record. If this is a returning employee, open the existing record and use Rehire.</p>
        ) : (
          <Field label="Reason for creating a separate record" required className="mt-4" hint="Recorded in the audit log.">
            <Textarea value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} />
          </Field>
        )}
      </Modal>
    </div>
  );
}
