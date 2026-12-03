import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { Alert, Button, Drawer, Field, FormGrid, Input, Select, Skeleton, Textarea } from '@/components/ui';
import { toOptions, useDepartments, useDesignations, useFacilities, useGrades } from '@/api/lookups';
import { usePermissions } from '@/auth/store';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { useBudgetCheck, useRequisitionAction, useSaveRequisition } from '../api';
import { EMPLOYMENT_TYPES, type Requisition } from '../types';
import { BudgetIndicator, EMPLOYMENT_TYPE_OPTIONS, fieldErrors } from './shared';

const schema = z.object({
  title: z.string().trim().min(3, 'Title is required'),
  facility_id: z.string().min(1, 'Facility is required'),
  department_id: z.string().min(1, 'Department is required'),
  designation_id: z.string().min(1, 'Designation is required'),
  grade_id: z.string().optional(),
  employment_type: z.enum(EMPLOYMENT_TYPES),
  headcount: z.coerce.number().int('Whole number').min(1, 'At least 1').max(50, 'Max 50'),
  target_date: z.string().optional(),
  justification: z.string().trim().min(10, 'Explain the need (min 10 characters)'),
  required_credentials: z.string().optional(),
  over_budget_reason: z.string().optional(),
});
type FormValues = z.infer<typeof schema>;

export function RequisitionForm({ open, onClose, initial, onSaved }: { open: boolean; onClose: () => void; initial?: Requisition | null; onSaved?: (r: Requisition) => void }) {
  const { user, can } = usePermissions();
  const isHrUser = can('recruitment.manage');
  const facilities = useFacilities();
  const designations = useDesignations();
  const grades = useGrades();
  const save = useSaveRequisition();
  const action = useRequisitionAction();

  const {
    register,
    handleSubmit,
    watch,
    reset,
    setValue,
    setError,
    formState: { errors },
  } = useForm<FormValues>({ resolver: zodResolver(schema) });

  useEffect(() => {
    if (!open) return;
    reset(
      initial
        ? {
            title: initial.title,
            facility_id: initial.facility_id,
            department_id: initial.department_id,
            designation_id: initial.designation_id,
            grade_id: initial.grade_id ?? '',
            employment_type: initial.employment_type,
            headcount: initial.headcount,
            target_date: initial.target_date ?? '',
            justification: initial.justification,
            required_credentials: initial.required_credentials.join(', '),
            over_budget_reason: initial.over_budget_reason ?? '',
          }
        : {
            title: '',
            facility_id: user?.facility_id ?? 'fac_main',
            department_id: isHrUser ? '' : user?.department_id ?? '',
            designation_id: '',
            grade_id: '',
            employment_type: 'permanent',
            headcount: 1,
            target_date: '',
            justification: '',
            required_credentials: '',
            over_budget_reason: '',
          },
    );
  }, [open, initial, reset, user, isHrUser]);

  const facilityId = watch('facility_id');
  const departmentId = watch('department_id');
  const designationId = watch('designation_id');
  const headcount = Number(watch('headcount')) || 0;
  const departments = useDepartments(facilityId || undefined);
  const budget = useBudgetCheck(departmentId || undefined, headcount, initial?.id, designationId || undefined);
  const desig = designations.data?.find((d) => d.id === designationId);

  useEffect(() => {
    if (desig?.clinical && !watch('required_credentials')) {
      setValue('required_credentials', desig.cadre === 'doctor' ? 'Medical council registration, ACLS' : desig.cadre === 'nurse' ? 'Nursing council registration, BLS' : 'Professional registration / qualification');
    }
  }, [desig, setValue, watch]);

  const submitWith = (andSubmit: boolean) =>
    handleSubmit(async (v) => {
      if (andSubmit && budget.data?.over_budget && !v.over_budget_reason?.trim()) {
        setError('over_budget_reason', { message: 'Over sanctioned headcount — a documented justification is required to submit.' });
        return;
      }
      const data = {
        ...v,
        grade_id: v.grade_id || undefined,
        target_date: v.target_date || undefined,
        required_credentials: (v.required_credentials ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        over_budget_reason: v.over_budget_reason?.trim() || undefined,
      };
      try {
        const saved = await save.mutateAsync({ id: initial?.id, data });
        let final = saved;
        if (andSubmit) {
          try {
            final = await action.mutateAsync({ id: saved.id, action: 'submit', over_budget_reason: data.over_budget_reason });
          } catch (e) {
            if (apiErrorCode(e) === 'OVER_BUDGET') setError('over_budget_reason', { message: apiErrorMessage(e) });
            else setError('root', { message: apiErrorMessage(e) });
            return;
          }
        }
        onSaved?.(final);
        onClose();
      } catch (e) {
        Object.entries(fieldErrors(e)).forEach(([k, m]) => setError(k as keyof FormValues, { message: m }));
      }
    });

  const busy = save.isPending || action.isPending;
  const deptOptions = toOptions(departments.data).filter((o) => isHrUser || o.value === user?.department_id);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width="lg"
      title={initial ? `Edit ${initial.req_no}` : 'Raise manpower requisition'}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="secondary" onClick={submitWith(false)} loading={save.isPending && !action.isPending} disabled={busy}>
            Save draft
          </Button>
          <Button onClick={submitWith(true)} loading={action.isPending} disabled={busy}>
            Save &amp; submit for approval
          </Button>
        </>
      }
    >
      {facilities.isLoading || designations.isLoading ? (
        <div className="space-y-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-9" />
          ))}
        </div>
      ) : (
        <form className="space-y-5" onSubmit={(e) => e.preventDefault()}>
          {errors.root?.message && <Alert tone="red">{errors.root.message}</Alert>}
          <Field label="Position title" required error={errors.title?.message} htmlFor="rq-title">
            <Input id="rq-title" placeholder="e.g. Staff Nurse – ICU" {...register('title')} invalid={!!errors.title} />
          </Field>
          <FormGrid>
            <Field label="Facility" required error={errors.facility_id?.message}>
              <Select options={toOptions(facilities.data)} placeholder="Select facility" {...register('facility_id')} invalid={!!errors.facility_id} disabled={!isHrUser} />
            </Field>
            <Field label="Department" required error={errors.department_id?.message} hint={!isHrUser ? 'Hiring managers raise requisitions for their own department.' : undefined}>
              <Select options={deptOptions} placeholder="Select department" {...register('department_id')} invalid={!!errors.department_id} disabled={!isHrUser && deptOptions.length <= 1} />
            </Field>
            <Field label="Designation" required error={errors.designation_id?.message}>
              <Select options={toOptions(designations.data)} placeholder="Select designation" {...register('designation_id')} invalid={!!errors.designation_id} />
            </Field>
            <Field label="Grade">
              <Select options={toOptions(grades.data, true)} placeholder="Select grade" {...register('grade_id')} />
            </Field>
            <Field label="Employment type" required>
              <Select options={EMPLOYMENT_TYPE_OPTIONS} {...register('employment_type')} />
            </Field>
            <Field label="Headcount" required error={errors.headcount?.message}>
              <Input type="number" min={1} max={50} {...register('headcount')} invalid={!!errors.headcount} />
            </Field>
            <Field label="Target joining date">
              <Input type="date" {...register('target_date')} />
            </Field>
          </FormGrid>
          <Field label="Justification" required error={errors.justification?.message}>
            <Textarea rows={4} placeholder="Why is this post needed? Workload, ratios, replacement…" {...register('justification')} invalid={!!errors.justification} />
          </Field>
          <Field label="Required credentials / skills" hint={desig?.clinical ? 'Clinical role — registration/licence will gate activation at onboarding.' : 'Comma-separated'}>
            <Input placeholder="Nursing council registration, BLS" {...register('required_credentials')} />
          </Field>

          <div className="rounded-lg border border-slate-200 p-4">
            <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-ink-muted">Budget indicator</p>
            {!departmentId ? (
              <p className="text-sm text-ink-muted">Pick a department to check sanctioned headcount.</p>
            ) : budget.isLoading ? (
              <Skeleton className="h-12" />
            ) : budget.data ? (
              <BudgetIndicator budget={budget.data} />
            ) : (
              <p className="text-sm text-ink-muted">Budget data unavailable.</p>
            )}
            {budget.data?.over_budget && (
              <Field label="Over-budget justification" required className="mt-4" error={errors.over_budget_reason?.message}>
                <Textarea rows={3} placeholder="Document why hiring beyond sanctioned headcount is needed (cost offset, approvals obtained…)" {...register('over_budget_reason')} invalid={!!errors.over_budget_reason} />
              </Field>
            )}
          </div>
        </form>
      )}
    </Drawer>
  );
}
