import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useForm, type Path } from 'react-hook-form';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Save } from 'lucide-react';
import { toast } from 'sonner';
import { useDepartments, useDesignations, useEmployeeOptions, useFacilities, useGrades } from '@/api/lookups';
import { Alert, Button, ErrorState, Field, Modal, Skeleton, Textarea } from '@/components/ui';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { isBackend } from '@/lib/backend';
import { usePermissions } from '@/auth/store';
import { pathAvailable } from '@/auth/modules';
import { env } from '@/config/env';
import { useSeatUsage } from '@/modules/company/api';
import { useAssignWorkMode } from '@/modules/attendance/api';
import { useActiveShifts, useRotations } from '@/modules/company/settings/shiftsApi';
import { useBatches } from '@/modules/payroll/batches';
import { useLeaveTypes } from '@/modules/leave/api';
import { coreApi, coreKeys, useEmployee, type MasterKind } from '../api';
import { MasterModal } from './OrganisationPage';
import type { EmployeeFormValues } from '../types';
import { useEmploymentTypeOptions } from '../employmentTypes';
import { useBankDetails, useEmpCodeAuto, useEmployeeCategories, useEmployeeShift, usePayrollSettings, type CardParse, type ResumeParse } from '../employeeForm/api';
import { DEFAULTS, dynamicResolver, fromEmployee, fromPayrollSettings, type EmployeeForm, type SchemaOptions } from '../employeeForm/schema';
import { runPostSave, WORK_MODE_FOR } from '../employeeForm/postSave';
import { ResumeBanner } from '../employeeForm/ResumeBanner';
import { BasicSection } from '../employeeForm/BasicSection';
import { JobSection } from '../employeeForm/JobSection';
import { PoliciesSection } from '../employeeForm/PoliciesSection';
import { AddressSection } from '../employeeForm/AddressSection';
import { PayrollSection } from '../employeeForm/PayrollSection';
import { BankSection } from '../employeeForm/BankSection';
import { EmergencySection, FamilySection, StatutorySection } from '../employeeForm/PersonalSections';
import { FacilityQuickAdd } from '../employeeForm/FacilityQuickAdd';

/** Keys that are not part of the employee record (saved by the follow-up calls). */
const EXTRA_KEYS: (keyof EmployeeForm)[] = [
  'shift_mode', 'shift_code', 'rotation_id', 'prev_leave_type', 'prev_leave_days', 'prev_leave_period',
  'include_in_payroll', 'hra_mode', 'hra_percent', 'batch_id', 'pt_enabled', 'pt_amount', 'pf_enabled', 'pf_rate_mode', 'pf_rate', 'employee_pf', 'employer_pf', 'tds_enabled',
  'bank_ifsc', 'bank_name', 'bank_branch', 'bank_holder', 'bank_account', 'bank_account_confirm',
];

const employeeValues = (v: EmployeeForm): EmployeeFormValues => {
  const o: Record<string, unknown> = { ...v };
  EXTRA_KEYS.forEach((k) => delete o[k]);
  o.phone = String(v.phone ?? '').replace(/\D/g, '').slice(-10);
  return o as unknown as EmployeeFormValues;
};

/** Backend field names (dotted or not) → form fields. */
const FIELD_ALIAS: Record<string, Path<EmployeeForm>> = {
  official_email: 'work_email',
  personal_phone: 'phone',
  doj: 'date_of_joining',
  type: 'employment_type',
  manager_id: 'reporting_manager_id',
  postal_code: 'present_postal_code',
  notice_days: 'notice_period_days',
};

const tenDigits = (p?: string | null) => (p ?? '').replace(/\D/g, '').slice(-10);
const blank = (v: unknown) => v === undefined || v === null || String(v).trim() === '';

export function EmployeeFormPage() {
  const employmentTypes = useEmploymentTypeOptions();
  const { id } = useParams();
  const isEdit = !!id;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { user, can } = usePermissions();
  const { pathname } = useLocation();
  const saas = !env.useMockApi;
  const seats = useSeatUsage(saas && !isEdit && pathname.endsWith('/new'));
  const full = seats.data?.available === 0;
  // Work mode belongs to the attendance module and needs its own permission.
  const canSetMode = !isEdit && can(['attendance.workmode.assign', 'attendance.edit']) && pathAvailable('/attendance/work-modes', user?.modules);
  const assignMode = useAssignWorkMode();
  const existing = useEmployee(id);
  const coreLocked = isEdit && !existing.data?.viewer.can_edit_core;
  const canAssignShift = isBackend && can('shift.manage') && !coreLocked;
  const canAdjustLeave = can('leave.adjust');

  /* ---------------- lookups ---------------- */
  const codeAuto = useEmpCodeAuto();
  const categories = useEmployeeCategories();
  const shifts = useActiveShifts();
  const rotations = useRotations();
  const batches = useBatches();
  const leaveTypes = useLeaveTypes();
  const payroll = usePayrollSettings(id, !coreLocked);
  const bank = useBankDetails(id, !coreLocked);
  const shiftQ = existing.data ? existing.data.employee_code || existing.data.full_name : undefined;
  const currentShift = useEmployeeShift(canAssignShift ? id : undefined, shiftQ);

  const [master, setMaster] = useState<MasterKind | null>(null);
  const [facilityAdd, setFacilityAdd] = useState(false);
  const [officeDays, setOfficeDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [serverError, setServerError] = useState<string | null>(null);
  const [dup, setDup] = useState<{ message: string; existingId?: string; hard: boolean } | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [saving, setSaving] = useState(false);

  /* ---------------- form ---------------- */
  const schemaOpts = useRef<SchemaOptions>({ isEdit, codeRequired: false, shiftRequired: false, batchRequired: false, subDeptRequired: false, payrollEditable: true });
  const form = useForm<EmployeeForm>({
    resolver: dynamicResolver(() => schemaOpts.current),
    mode: 'onTouched',
    defaultValues: { ...DEFAULTS, facility_id: user?.facility_id ?? '' } as EmployeeForm,
  });
  const { handleSubmit, watch, reset, setValue, getValues, setError, formState } = form;

  const facilityId = watch('facility_id');
  const departmentId = watch('department_id');
  const subDepartmentId = watch('sub_department_id');
  const includePayroll = watch('include_in_payroll');
  const facilities = useFacilities();
  const departments = useDepartments(facilityId || undefined);
  const designations = useDesignations();
  const grades = useGrades();
  const managers = useEmployeeOptions({ facility_id: facilityId || undefined });

  const children = useMemo(() => (departments.data ?? []).filter((d) => d.status === 'active' && d.parent_department_id && d.parent_department_id === departmentId), [departments.data, departmentId]);
  const shiftList = canAssignShift ? shifts.data ?? [] : [];
  const activeBatches = (batches.data ?? []).filter((b) => b.active);

  // Payroll section: on edit it needs the stored settings; without them we do not overwrite anything.
  const payrollEditable = isBackend && (!isEdit || (!coreLocked && !!payroll.data));
  const payrollReason = !isBackend
    ? 'Payroll settings are available with the live server.'
    : coreLocked
      ? 'Only HR / payroll can change payroll settings.'
      : payroll.error
        ? `Payroll settings could not be loaded: ${apiErrorMessage(payroll.error)}`
        : undefined;

  schemaOpts.current = {
    isEdit,
    codeRequired: !isEdit && codeAuto.data === false,
    shiftRequired: !isEdit && canAssignShift && (shiftList.length > 0 || (rotations.data?.length ?? 0) > 0),
    batchRequired: payrollEditable && includePayroll === 'yes' && activeBatches.length > 0,
    subDeptRequired: !coreLocked && children.length > 0,
    payrollEditable,
  };

  // Edit: load the record (+ payroll settings and shift once known) into the form, once.
  const loaded = useRef(false);
  const payrollSettled = !isEdit || coreLocked || !isBackend || payroll.isFetched || payroll.isError;
  const shiftSettled = !canAssignShift || !shiftQ || currentShift.isFetched;
  useEffect(() => {
    const e = existing.data;
    if (!e || loaded.current || !payrollSettled || !shiftSettled) return;
    loaded.current = true;
    const cs = currentShift.data;
    reset({
      ...(fromEmployee(e) as EmployeeForm),
      ...(payroll.data ? fromPayrollSettings(payroll.data) : {}),
      shift_mode: cs && cs.mode !== 'none' ? cs.mode : '',
      shift_code: cs?.shift_code ?? '',
      rotation_id: cs?.rotation_id ?? '',
    });
  }, [existing.data, payroll.data, currentShift.data, payrollSettled, shiftSettled, reset]);

  // Inline-added masters are selected once they appear in their list.
  const [pending, setPending] = useState<{ kind: MasterKind | 'facility'; id: string } | null>(null);
  useEffect(() => {
    if (!pending) return;
    const lists = { department: departments.data, designation: designations.data, grade: grades.data, facility: facilities.data } as Record<string, { id: string; parent_department_id?: string | null }[] | undefined>;
    const row = lists[pending.kind]?.find((x) => x.id === pending.id);
    if (!row) return;
    const timer = setTimeout(() => {
      const opts = { shouldValidate: true, shouldDirty: true };
      if (pending.kind === 'facility') setValue('facility_id', pending.id, opts);
      else if (pending.kind === 'department' && row.parent_department_id && row.parent_department_id === getValues('department_id')) setValue('sub_department_id', pending.id, opts);
      else setValue(`${pending.kind}_id` as Path<EmployeeForm>, pending.id, opts);
      setPending(null);
    });
    return () => clearTimeout(timer);
  }, [pending, departments.data, designations.data, grades.data, facilities.data, setValue, getValues]);

  // Keep department / sub-department consistent with their parents.
  useEffect(() => {
    if (departmentId && departments.data && !departments.data.some((d) => d.id === departmentId)) setValue('department_id', '');
  }, [departments.data, departmentId, setValue]);
  useEffect(() => {
    if (subDepartmentId && departments.data && !children.some((d) => d.id === subDepartmentId)) setValue('sub_department_id', '');
  }, [children, subDepartmentId, departments.data, setValue]);

  /* ---------------- auto-fill ---------------- */
  const fill = (pairs: [Path<EmployeeForm>, string, string][], onlyEmpty: Path<EmployeeForm>[] = []) => {
    const done: string[] = [];
    pairs.forEach(([field, value, label]) => {
      if (blank(value)) return;
      if (onlyEmpty.includes(field) && !blank(getValues(field))) return;
      setValue(field, value as never, { shouldDirty: true, shouldValidate: formState.isSubmitted });
      done.push(label);
    });
    return done;
  };

  const onResume = (r: ResumeParse) => {
    const email = r.email && /\S+@\S+\.\S+/.test(r.email) ? r.email : '';
    const done = fill(
      [
        ['first_name', r.first_name ?? '', 'first name'],
        ['middle_name', r.middle_name ?? '', 'middle name'],
        ['last_name', r.last_name ?? '', 'last name'],
        ['personal_email', email, 'email'],
        ['phone', tenDigits(r.phone), 'mobile'],
        ['job_title', r.job_title ?? '', 'job title'],
        ['job_description', (r.job_description ?? '').slice(0, 2000), 'job description'],
        ['gender', ['male', 'female', 'other'].includes(String(r.gender).toLowerCase()) ? String(r.gender).toLowerCase() : '', 'gender'],
        ['dob', r.dob ?? '', 'date of birth'],
      ],
      ['gender', 'dob'],
    );
    if (done.length) toast.success(`Filled from resume: ${done.join(', ')}. Please check them.`);
    else toast.info('Nothing could be read from this resume. Please fill in the form.');
  };

  const onCard = (r: CardParse) => {
    const num = (r.number ?? '').replace(/\s+/g, '');
    const [first, ...rest] = (r.name ?? '').trim().split(/\s+/);
    const done = fill(
      [
        [r.kind === 'pan' ? 'pan' : 'national_id', r.kind === 'pan' ? num.toUpperCase() : num, r.kind === 'pan' ? 'PAN' : 'Aadhaar'],
        ['first_name', first ?? '', 'first name'],
        ['last_name', rest.length ? rest[rest.length - 1]! : '', 'last name'],
        ['dob', r.dob ?? '', 'date of birth'],
        ['gender', ['male', 'female', 'other'].includes(String(r.gender).toLowerCase()) ? String(r.gender).toLowerCase() : '', 'gender'],
        ['father_name', r.father_name ?? '', "father's name"],
      ],
      ['first_name', 'last_name', 'dob', 'gender', 'father_name'],
    );
    if (!num) toast.warning(`No ${r.kind === 'pan' ? 'PAN' : 'Aadhaar'} number found on this file.`);
    else toast.success(`Filled from card: ${done.join(', ')}.`);
  };

  /* ---------------- save ---------------- */
  const save = async (values: EmployeeForm, override?: string) => {
    setServerError(null);
    setSaving(true);
    let savedId: string | null = null;
    try {
      const body = employeeValues(values);
      const saved = isEdit ? await coreApi.update(id!, body, existing.data?.version) : await coreApi.create(body, override);
      savedId = saved.id;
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
        if (fe)
          Object.entries(fe).forEach(([k, v]) => {
            if (!v || k === 'existing_id') return;
            const leaf = k.split('.').pop()!;
            const field = FIELD_ALIAS[leaf] ?? (leaf in getValues() ? (leaf as Path<EmployeeForm>) : null);
            if (field) setError(field, { message: v });
          });
        setServerError(apiErrorMessage(e));
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
      setSaving(false);
      return;
    }

    // The employee exists now: the rest is best-effort, one call at a time, each reported.
    const results = await runPostSave({
      id: savedId,
      isEdit,
      values,
      assignMode: canSetMode && WORK_MODE_FOR[values.work_preference ?? ''] ? (p) => assignMode.mutateAsync(p) : null,
      officeDays,
      canAssignShift,
      currentShift: currentShift.data,
      payrollEditable,
      payrollLoaded: payroll.data,
      canAdjustLeave,
      leaveTypeName: (c) => leaveTypes.data?.find((t) => t.code === c)?.name ?? c,
    });
    [coreKeys.employees, ['company'], ['payroll'], ['company-settings', 'shift-assignments'], ['leave'], ['work-modes']].forEach((k) => qc.invalidateQueries({ queryKey: k }));
    setSaving(false);

    const failed = results.filter((r) => !r.ok);
    toast.success(isEdit ? 'Employee updated' : 'Employee created in pre-boarding. Complete checks, then activate.');
    failed.forEach((r) => toast.error(`Employee ${isEdit ? 'updated' : 'saved'}, but the ${r.label} could not be saved: ${r.message}`, { duration: 10_000 }));
    results.filter((r) => r.ok && r.note).forEach((r) => toast.info(r.note!, { duration: 8000 }));
    navigate(`/employees/${savedId}`);
  };

  const onInvalid = () => {
    toast.error('Please fix the highlighted fields.');
    requestAnimationFrame(() => document.querySelector('[aria-invalid="true"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  };

  if (isEdit && existing.isLoading) return <Skeleton className="h-96 w-full" />;
  if (isEdit && existing.error) return <ErrorState message={apiErrorMessage(existing.error)} onRetry={existing.refetch} />;
  if (isEdit && !loaded.current && (!payrollSettled || !shiftSettled)) return <Skeleton className="h-96 w-full" />;

  const backTo = isEdit ? `/employees/${id}` : '/employees';

  return (
    <div className="mx-auto w-full max-w-5xl min-w-0">
      <form onSubmit={handleSubmit((v) => save(v), onInvalid)} noValidate>
        <div className="mb-5">
          <Link to={backTo} className="mb-1 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-ink">
            <ArrowLeft className="h-4 w-4" /> {isEdit ? 'Back to profile' : 'Employees'}
          </Link>
          <h1 className="text-xl font-semibold">{isEdit ? `Edit ${existing.data?.full_name}` : 'New Employee'}</h1>
          <p className="mt-1 text-sm text-ink-muted">
            {isEdit ? 'Changes are written to the audit log.' : 'The employee starts in pre-boarding; the login is created when you activate the employee.'}
          </p>
        </div>

        <div className="space-y-5">
          {seats.data && seats.data.limit !== null && (
            <Alert tone={full ? 'red' : seats.data.available! <= Math.min(3, seats.data.limit / 10) ? 'amber' : 'blue'}>
              {full ? 'Your subscription is full: ' : ''}
              {seats.data.used} of {seats.data.limit} employees in your subscription are used.{' '}
              {full && (can('admin.settings.manage') ? <Link to="/account" className="font-medium underline">Request more employees</Link> : 'Ask your Company Admin to request more.')}
            </Alert>
          )}
          {serverError && <Alert tone="red">{serverError}</Alert>}

          {!isEdit && isBackend && <ResumeBanner onParsed={onResume} />}

          <BasicSection form={form} isEdit={isEdit} codeRequired={schemaOpts.current.codeRequired} currentCode={existing.data?.employeeCode ?? existing.data?.employee_code} categories={categories.data ?? []} />

          <JobSection
            form={form}
            isEdit={isEdit}
            employeeId={id}
            coreLocked={coreLocked}
            facilities={facilities.data}
            departments={departments.data}
            designations={designations.data}
            grades={grades.data}
            managers={managers.data?.filter((m) => (m as { status?: string }).status !== 'suspended')}
            employmentTypes={employmentTypes.options}
            onAddMaster={can('org.edit') ? setMaster : null}
            onAddFacility={can('admin.facilities.manage') ? () => setFacilityAdd(true) : null}
            canManageTypes={can('admin.master.manage')}
            showOfficeDays={canSetMode}
            officeDays={officeDays}
            setOfficeDays={setOfficeDays}
          />

          <PoliciesSection
            form={form}
            isEdit={isEdit}
            canAssignShift={canAssignShift}
            shifts={shiftList}
            rotations={rotations.data}
            leaveTypes={leaveTypes.data?.filter((t) => t.status === 'active')}
            showOpeningLeave={!isEdit && isBackend}
          />

          <AddressSection form={form} />

          <PayrollSection form={form} editable={payrollEditable} unavailableReason={payrollReason} batches={batches.data} />

          {!coreLocked && <BankSection form={form} isEdit={isEdit} current={bank.data?.current} pending={bank.data?.pending} />}

          <FamilySection form={form} />

          <StatutorySection
            form={form}
            isEdit={isEdit}
            panMasked={existing.data?.statutory?.pan ?? existing.data?.payroll_refs?.pan_masked}
            aadhaarMasked={existing.data?.national_id_masked}
            onCard={onCard}
          />

          <EmergencySection form={form} />
        </div>

        <div className="sticky bottom-0 z-20 mt-6 flex flex-wrap items-center justify-end gap-2 rounded-xl border border-slate-200 bg-white/95 px-4 py-3 shadow-lg backdrop-blur">
          {full && <span className="mr-auto text-xs text-red-600">Subscription full</span>}
          <Button variant="outline" onClick={() => navigate(backTo)} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" loading={saving} disabled={full} icon={<Save className="h-4 w-4" />}>
            {isEdit ? 'Save changes' : 'Save employee'}
          </Button>
        </div>
      </form>

      <MasterModal key={master ?? 'none'} kind={master} record={null} facilityId={facilityId} onClose={() => setMaster(null)} onSaved={(r) => r?.id && setPending({ kind: master!, id: r.id })} />
      <FacilityQuickAdd open={facilityAdd} onClose={() => setFacilityAdd(false)} onSaved={(fid) => setPending({ kind: 'facility', id: fid })} />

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
                  handleSubmit((v) => save(v, overrideReason.trim()), onInvalid)();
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

export default EmployeeFormPage;
