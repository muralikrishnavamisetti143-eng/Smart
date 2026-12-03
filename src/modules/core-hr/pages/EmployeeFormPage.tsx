import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Save } from 'lucide-react';
import { toast } from 'sonner';
import { useDepartments, useDesignations, useEmployeeOptions, useFacilities, useGrades, employeeOptions, toOptions } from '@/api/lookups';
import { Alert, Button, Card, CardHeader, ErrorState, Field, FormGrid, Input, Modal, Select, Skeleton, Stepper, Textarea } from '@/components/ui';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { usePermissions } from '@/auth/store';
import { coreApi, coreKeys, useEmployee } from '../api';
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

const STEP_FIELDS: (keyof EmployeeFormValues)[][] = [
  ['first_name', 'last_name', 'dob', 'gender', 'national_id'],
  ['phone', 'emergency_name', 'emergency_phone', 'personal_email', 'work_email', 'official_phone'],
  ['facility_id', 'department_id', 'designation_id', 'grade_id', 'employment_type', 'date_of_joining', 'reporting_manager_id'],
  ['registration_no', 'council'],
];

export function EmployeeFormPage() {
  const { id } = useParams();
  const isEdit = !!id;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { user } = usePermissions();
  const existing = useEmployee(id);
  const [step, setStep] = useState(0);
  const [serverError, setServerError] = useState<string | null>(null);
  const [dup, setDup] = useState<{ message: string; existingId?: string; hard: boolean } | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [saving, setSaving] = useState(false);

  const form = useForm<EmployeeFormValues>({
    resolver: zodResolver(schema),
    mode: 'onTouched',
    defaultValues: { nationality: 'Indian', probation_months: '6', facility_id: user?.facility_id ?? '' },
  });
  const { register, handleSubmit, watch, trigger, reset, setValue, setError, formState } = form;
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
  const steps = isClinical ? ['Identity', 'Contact', 'Employment', 'Clinical'] : ['Identity', 'Contact', 'Employment'];
  const coreLocked = isEdit && !existing.data?.viewer.can_edit_core;

  useEffect(() => {
    if (departmentId && departments.data && !departments.data.some((d) => d.id === departmentId)) setValue('department_id', '');
  }, [departments.data, departmentId, setValue]);

  const next = async () => {
    const ok = await trigger(STEP_FIELDS[step]);
    if (ok) setStep((s) => Math.min(s + 1, steps.length - 1));
  };

  const save = async (values: EmployeeFormValues, override?: string) => {
    setServerError(null);
    setSaving(true);
    try {
      const saved = isEdit ? await coreApi.update(id!, values, existing.data?.version) : await coreApi.create(values, override);
      qc.invalidateQueries({ queryKey: coreKeys.employees });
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

  return (
    <div className="mx-auto max-w-4xl">
      <Link to={isEdit ? `/employees/${id}` : '/employees'} className="mb-3 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-ink">
        <ArrowLeft className="h-4 w-4" /> {isEdit ? 'Back to profile' : 'Employees'}
      </Link>
      <h1 className="mb-1 text-xl font-semibold">{isEdit ? `Edit ${existing.data?.full_name}` : 'Add employee'}</h1>
      <p className="mb-5 text-sm text-ink-muted">
        {isEdit ? 'Changes are versioned and written to the audit log.' : 'New records start in pre-boarding. The employee code and login are generated on activation.'}
      </p>

      <div className="mb-5">
        <Stepper steps={steps} current={step} onStepClick={setStep} />
      </div>

      <form onSubmit={handleSubmit((v) => save(v))} noValidate>
        <Card>
          {serverError && (
            <Alert tone="red" className="mb-4">
              {serverError}
            </Alert>
          )}

          {step === 0 && (
            <>
              <CardHeader title="Identity" subtitle="Name, date of birth and gender are mandatory before activation." />
              <FormGrid cols={3}>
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
              </FormGrid>
            </>
          )}

          {step === 1 && (
            <>
              <CardHeader title="Contact" subtitle="At least one phone number and an emergency contact are required." />
              <FormGrid>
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
                <Field label="Present address" className="sm:col-span-2">
                  <Textarea rows={2} {...register('present_address')} />
                </Field>
                <Field label="Permanent address" className="sm:col-span-2">
                  <Textarea rows={2} {...register('permanent_address')} />
                </Field>
              </FormGrid>
              <h4 className="mb-3 mt-6 text-sm font-semibold">Emergency contact</h4>
              <FormGrid cols={3}>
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
            </>
          )}

          {step === 2 && (
            <>
              <CardHeader title="Employment" subtitle={coreLocked ? 'Core employment fields can only be changed by an HR Manager or Super Admin.' : 'Department options depend on the facility. Only active references are listed.'} />
              {coreLocked && (
                <Alert tone="blue" className="mb-4">
                  Use an employment action (transfer / promote) from the profile to request changes to these fields.
                </Alert>
              )}
              <FormGrid>
                <Field label="Facility" required error={err.facility_id?.message}>
                  <Select {...register('facility_id')} disabled={coreLocked} invalid={!!err.facility_id} options={toOptions(facilities.data?.filter((f) => f.status === 'active'))} placeholder="Select facility" />
                </Field>
                <Field label="Department" required error={err.department_id?.message}>
                  <Select {...register('department_id')} disabled={coreLocked || !facilityId} invalid={!!err.department_id} options={toOptions(departments.data?.filter((d) => d.status === 'active'))} placeholder={facilityId ? 'Select department' : 'Choose a facility first'} />
                </Field>
                <Field label="Designation" required error={err.designation_id?.message}>
                  <Select {...register('designation_id')} disabled={coreLocked} invalid={!!err.designation_id} options={(designations.data ?? []).map((d) => ({ value: d.id, label: `${d.name}${d.clinical ? ' · clinical' : ''}` }))} placeholder="Select designation" />
                </Field>
                <Field label="Grade" required error={err.grade_id?.message}>
                  <Select {...register('grade_id')} disabled={coreLocked} invalid={!!err.grade_id} options={(grades.data ?? []).map((g) => ({ value: g.id, label: `${g.code} — ${g.name}` }))} placeholder="Select grade" />
                </Field>
                <Field label="Employment type" required error={err.employment_type?.message}>
                  <Select {...register('employment_type')} disabled={coreLocked} invalid={!!err.employment_type} options={Object.entries(EMPLOYMENT_TYPE_LABEL).map(([value, label]) => ({ value, label }))} placeholder="Select type" />
                </Field>
                <Field label="Date of joining" required error={err.date_of_joining?.message}>
                  <Input type="date" {...register('date_of_joining')} disabled={coreLocked} invalid={!!err.date_of_joining} />
                </Field>
                <Field label="Reporting manager" error={err.reporting_manager_id?.message} hint="Required for everyone except the top of the hierarchy. Must be an active employee.">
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
              </FormGrid>
            </>
          )}

          {step === 3 && isClinical && (
            <>
              <CardHeader title="Clinical registration" subtitle="Clinical staff cannot be activated, rostered to clinical duty or paid clinical allowances until their licence is verified." />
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
              <Alert tone="blue" className="mt-4">
                Licence expiry and verification evidence are captured in the employee's Credentials tab after saving.
              </Alert>
            </>
          )}

          <div className="mt-6 flex justify-between border-t border-slate-100 pt-4">
            <Button variant="outline" onClick={() => setStep((s) => Math.max(0, s - 1))} disabled={step === 0} icon={<ArrowLeft className="h-4 w-4" />}>
              Back
            </Button>
            <div className="flex gap-2">
              {(isEdit || step === steps.length - 1) && (
                <Button type="submit" loading={saving} icon={<Save className="h-4 w-4" />}>
                  {isEdit ? 'Save changes' : 'Create employee'}
                </Button>
              )}
              {step < steps.length - 1 && (
                <Button variant={isEdit ? 'outline' : 'primary'} onClick={next}>
                  Next <ArrowRight className="h-4 w-4" />
                </Button>
              )}
            </div>
          </div>
        </Card>
      </form>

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
