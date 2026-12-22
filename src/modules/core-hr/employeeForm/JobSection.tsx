import { Link } from 'react-router-dom';
import type { UseFormReturn } from 'react-hook-form';
import type { Department, Designation, EmployeeRef, Facility, Grade } from '@/api/lookups';
import { employeeOptions, toOptions } from '@/api/lookups';
import { Alert, Checkbox, Field, Input, Select, Textarea } from '@/components/ui';
import { DOW_SHORT } from '@/modules/attendance/constants';
import type { MasterKind } from '../api';
import type { EmployeeForm } from './schema';
import { COUNCILS, WORK_PREFERENCES } from './constants';
import { Grid, InfoTip, LabelWithAdd, RadioGroup, Section } from './parts';

export function JobSection({
  form,
  isEdit,
  employeeId,
  coreLocked,
  facilities,
  departments,
  designations,
  grades,
  managers,
  employmentTypes,
  onAddMaster,
  onAddFacility,
  canManageTypes,
  showOfficeDays,
  officeDays,
  setOfficeDays,
}: {
  form: UseFormReturn<EmployeeForm>;
  isEdit: boolean;
  employeeId?: string;
  coreLocked: boolean;
  facilities?: Facility[];
  departments?: Department[];
  designations?: Designation[];
  grades?: Grade[];
  managers?: EmployeeRef[];
  employmentTypes: { value: string; label: string }[];
  /** null = user cannot add org masters. */
  onAddMaster: ((k: MasterKind) => void) | null;
  onAddFacility: (() => void) | null;
  canManageTypes: boolean;
  showOfficeDays: boolean;
  officeDays: number[];
  setOfficeDays: (f: (s: number[]) => number[]) => void;
}) {
  const { register, formState, watch } = form;
  const err = formState.errors;
  const facilityId = watch('facility_id');
  const departmentId = watch('department_id');
  const designationId = watch('designation_id');
  const pref = watch('work_preference');

  const active = (departments ?? []).filter((d) => d.status === 'active');
  // Top-level departments (plus the current value, so older records still show).
  const topLevel = active.filter((d) => !d.parent_department_id || d.id === departmentId);
  const children = active.filter((d) => d.parent_department_id && d.parent_department_id === departmentId);
  const isClinical = !!designations?.find((d) => d.id === designationId)?.clinical;
  const addFor = (k: MasterKind) => (onAddMaster && !coreLocked ? () => onAddMaster(k) : undefined);

  return (
    <>
      <Section id="ef-job" title="Job Information">
        {coreLocked && (
          <Alert tone="blue" className="mb-4">
            Work location, department, designation, grade, type, start date and manager are changed through an employment action (transfer / promote) on the profile.
          </Alert>
        )}
        <Grid>
          <Field label="Start Date" required error={err.date_of_joining?.message}>
            <Input type="date" {...register('date_of_joining')} disabled={coreLocked} invalid={!!err.date_of_joining} />
          </Field>
          <Field label={<LabelWithAdd label="Work Location" required onAdd={onAddFacility && !coreLocked ? onAddFacility : undefined} addLabel="Add work location" />} error={err.facility_id?.message}>
            <Select {...register('facility_id')} disabled={coreLocked} invalid={!!err.facility_id} options={toOptions(facilities?.filter((f) => f.status === 'active'))} placeholder="Select work location" />
          </Field>
          <Field
            label={
              <LabelWithAdd
                label="Employee Type"
                required
                extra={
                  canManageTypes && !coreLocked ? (
                    <Link to="/company/settings/employee/types" className="text-[11px] font-medium text-brand-700 hover:underline" target="_blank" rel="noreferrer">
                      Manage types
                    </Link>
                  ) : undefined
                }
              />
            }
            error={err.employment_type?.message}
          >
            <Select {...register('employment_type')} disabled={coreLocked} invalid={!!err.employment_type} options={employmentTypes} placeholder="Select type" />
          </Field>
          <Field label={<LabelWithAdd label="Department" required onAdd={addFor('department')} addLabel="Add department" />} error={err.department_id?.message}>
            <Select {...register('department_id')} disabled={coreLocked || !facilityId} invalid={!!err.department_id} options={toOptions(topLevel)} placeholder={facilityId ? 'Select department' : 'Select work location first'} />
          </Field>
          <Field label={<LabelWithAdd label="Sub Department" required={children.length > 0} onAdd={departmentId ? addFor('department') : undefined} addLabel="Add sub department" />} error={err.sub_department_id?.message} hint={departmentId && !children.length ? 'This department has no sub departments.' : undefined}>
            <Select
              {...register('sub_department_id')}
              disabled={coreLocked || !departmentId || !children.length}
              invalid={!!err.sub_department_id}
              options={toOptions(children)}
              placeholder={!departmentId ? 'Select Department First' : children.length ? 'Select sub department' : 'None'}
            />
          </Field>
          <Field label={<LabelWithAdd label="Designation" required onAdd={addFor('designation')} addLabel="Add designation" />} error={err.designation_id?.message}>
            <Select
              {...register('designation_id')}
              disabled={coreLocked}
              invalid={!!err.designation_id}
              options={(designations ?? []).filter((d) => d.status !== 'inactive' || d.id === designationId).map((d) => ({ value: d.id, label: `${d.name}${d.clinical ? ' · clinical' : ''}` }))}
              placeholder="Select designation"
            />
          </Field>
          <Field label={<LabelWithAdd label="Grade" required onAdd={addFor('grade')} addLabel="Add grade" />} error={err.grade_id?.message}>
            <Select {...register('grade_id')} disabled={coreLocked} invalid={!!err.grade_id} options={(grades ?? []).map((g) => ({ value: g.id, label: `${g.code} — ${g.name}` }))} placeholder="Select grade" />
          </Field>
          <Field
            label={
              <span>
                Reports To
                <InfoTip text="The manager who approves this employee's leave, attendance and expenses. Leave blank only for the top of the hierarchy." />
              </span>
            }
            error={err.reporting_manager_id?.message}
          >
            <Select {...register('reporting_manager_id')} disabled={coreLocked} options={employeeOptions(managers?.filter((m) => m.id !== employeeId))} placeholder="Select manager" />
          </Field>
          <Field label="Work Preference" required error={err.work_preference?.message}>
            <RadioGroup reg={register('work_preference')} options={WORK_PREFERENCES} invalid={!!err.work_preference} />
          </Field>
          {showOfficeDays && pref === 'hybrid' && (
            <Field label="Office days" className="md:col-span-2" error={!officeDays.length ? 'Choose at least one day' : undefined} hint="Days this employee is expected at the work location.">
              <div className="flex flex-wrap gap-3">
                {DOW_SHORT.map((d, i) => (
                  <Checkbox key={d} label={d} checked={officeDays.includes(i)} onChange={() => setOfficeDays((s) => (s.includes(i) ? s.filter((x) => x !== i) : [...s, i].sort()))} />
                ))}
              </div>
            </Field>
          )}
          <Field label="Job Title" required error={err.job_title?.message}>
            <Input {...register('job_title')} invalid={!!err.job_title} placeholder="e.g. Senior Staff Nurse" />
          </Field>
          {!isEdit ? (
            <Field label="Probation period" hint="Default comes from the probation policy for the grade.">
              <Select {...register('probation_months')} options={['0', '3', '6', '12'].map((m) => ({ value: m, label: m === '0' ? 'No probation' : `${m} months` }))} />
            </Field>
          ) : (
            <span className="hidden md:block" />
          )}
          <Field label="Notice period (days)" hint="Leave blank to use the policy default.">
            <Input type="number" min={0} max={365} {...register('notice_period_days')} disabled={coreLocked} />
          </Field>
          <div className="flex items-end pb-1">
            <Checkbox {...register('reports_view')} label={<span>Enable Reports View<InfoTip text="Lets this employee open the reports of the people who report to them." /></span>} />
          </div>
          <Field label="Job Description" className="md:col-span-2" error={err.job_description?.message}>
            <Textarea rows={3} {...register('job_description')} maxLength={2000} />
          </Field>
          <Field label="Asset Description" className="md:col-span-2" error={err.asset_description?.message} hint="Laptop, ID card, keys, uniform… handed over to the employee.">
            <Textarea rows={2} {...register('asset_description')} maxLength={2000} />
          </Field>
        </Grid>
      </Section>

      {isClinical && (
        <Section id="ef-clinical" title="Clinical Registration" subtitle="Clinical staff cannot be activated until their licence is verified.">
          <Grid>
            <Field label="Registration number" hint="Required before clinical activation.">
              <Input {...register('registration_no')} />
            </Field>
            <Field label="Council / registry">
              <Select {...register('council')} options={COUNCILS.map((c) => ({ value: c, label: c }))} placeholder="Select council" />
            </Field>
            <Field label="Specialisation">
              <Input {...register('specialisation')} />
            </Field>
            <Field label="Qualifications">
              <Input {...register('qualifications')} placeholder="e.g. MBBS, MD" />
            </Field>
          </Grid>
        </Section>
      )}
    </>
  );
}
