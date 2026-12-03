import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Alert, Button, Field, FormGrid, Input, Modal, Select, Textarea } from '@/components/ui';
import { useDepartments, useDesignations, useEmployeeOptions, useFacilities, useGrades, employeeOptions, toOptions } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { dayjs } from '@/lib/utils';
import { coreApi, coreKeys } from '../api';
import { ACTION_LABEL, type EmployeeDetail, type LifecycleAction } from '../types';

const DESCRIPTIONS: Partial<Record<LifecycleAction, string>> = {
  confirm: 'Moves the employee from Probation to Confirmed.',
  extend_probation: 'Keeps the employee on probation with a new end date.',
  transfer: 'Moves the employee to another facility / department. Attendance geo-fence, roster and reporting update from the effective date.',
  promote: 'Changes designation and/or grade. Payroll applies the new band from the effective date (retro dates create arrears).',
  suspend: 'Restricts access and rostering until reinstated.',
  reinstate: 'Returns a suspended employee to Confirmed.',
  resign: 'Puts the employee on notice. The Separation workflow handles clearance and exit.',
  terminate: 'Ends employment immediately (Separated). Login is disabled at the approved time; the record is retained.',
  exit_complete: 'Completes the exit after clearance. Login is disabled; full-and-final settlement is triggered in Payroll.',
  rehire: 'Starts a new employment spell on the same employee record.',
};

export function LifecycleModal({ employee, action, onClose }: { employee: EmployeeDetail; action: LifecycleAction | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [effective, setEffective] = useState(dayjs().format('YYYY-MM-DD'));
  const [reason, setReason] = useState('');
  const [facilityId, setFacilityId] = useState(employee.facility_id);
  const [departmentId, setDepartmentId] = useState('');
  const [designationId, setDesignationId] = useState('');
  const [gradeId, setGradeId] = useState('');
  const [managerId, setManagerId] = useState('');
  const [newProbationEnd, setNewProbationEnd] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const facilities = useFacilities();
  const departments = useDepartments(facilityId);
  const designations = useDesignations();
  const grades = useGrades();
  const managers = useEmployeeOptions({ facility_id: facilityId });

  useEffect(() => {
    if (action) {
      setEffective(dayjs().format('YYYY-MM-DD'));
      setReason('');
      setError(null);
      setDepartmentId('');
      setDesignationId('');
      setGradeId('');
      setManagerId('');
      setNewProbationEnd('');
      setFacilityId(employee.facility_id);
    }
  }, [action, employee.facility_id]);

  if (!action) return null;
  const future = dayjs(effective).isAfter(dayjs(), 'day');
  const initiateOnly = employee.viewer.lifecycle_initiate_only;

  const submit = async () => {
    setError(null);
    if (reason.trim().length < 3) return setError('Please enter a reason.');
    if (action === 'transfer' && !departmentId) return setError('Choose the new department.');
    if (action === 'promote' && !designationId && !gradeId) return setError('Choose a new designation or grade.');
    if (action === 'extend_probation' && !newProbationEnd) return setError('Choose the new probation end date.');
    setBusy(true);
    try {
      const res = await coreApi.lifecycle(employee.id, {
        action,
        effective_date: effective,
        reason: reason.trim(),
        ...(action === 'transfer' ? { facility_id: facilityId, department_id: departmentId, designation_id: designationId || undefined, reporting_manager_id: managerId || undefined } : {}),
        ...(action === 'promote' ? { designation_id: designationId || undefined, grade_id: gradeId || undefined } : {}),
        ...(action === 'extend_probation' ? { new_probation_end: newProbationEnd } : {}),
      });
      toast.success(
        res.status === 'pending_approval'
          ? 'Submitted for HR approval'
          : res.status === 'scheduled'
            ? `Scheduled for ${dayjs(effective).format('DD MMM YYYY')}`
            : `${ACTION_LABEL[action]} applied`,
      );
      qc.invalidateQueries({ queryKey: coreKeys.employees });
      onClose();
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const destructive = ['terminate', 'suspend', 'exit_complete'].includes(action);

  return (
    <Modal
      open={!!action}
      onClose={onClose}
      title={`${ACTION_LABEL[action]} — ${employee.full_name}`}
      description={DESCRIPTIONS[action]}
      size="lg"
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant={destructive ? 'danger' : 'primary'} loading={busy} onClick={submit}>
            {initiateOnly ? 'Submit for approval' : future ? 'Schedule change' : ACTION_LABEL[action]}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {error && <Alert tone="red">{error}</Alert>}
        {initiateOnly && <Alert tone="blue">Your role can initiate this change; an HR Manager approves it before it takes effect.</Alert>}
        {future && !initiateOnly && <Alert tone="amber">The effective date is in the future — the change will show as “scheduled” until then.</Alert>}

        {action === 'transfer' && (
          <FormGrid>
            <Field label="New facility" required>
              <Select
                value={facilityId}
                onChange={(e) => {
                  setFacilityId(e.target.value);
                  setDepartmentId('');
                }}
                options={toOptions(facilities.data?.filter((f) => f.status === 'active'))}
              />
            </Field>
            <Field label="New department" required>
              <Select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} options={toOptions(departments.data?.filter((d) => d.status === 'active' && d.id !== employee.department_id))} placeholder="Select department" />
            </Field>
            <Field label="New designation" hint="Leave blank to keep the current designation">
              <Select value={designationId} onChange={(e) => setDesignationId(e.target.value)} options={toOptions(designations.data)} placeholder="Keep current" />
            </Field>
            <Field label="New reporting manager" hint="Leave blank to keep the current manager">
              <Select value={managerId} onChange={(e) => setManagerId(e.target.value)} options={employeeOptions(managers.data?.filter((m) => m.id !== employee.id))} placeholder="Keep current" />
            </Field>
          </FormGrid>
        )}

        {action === 'promote' && (
          <FormGrid>
            <Field label="New designation">
              <Select value={designationId} onChange={(e) => setDesignationId(e.target.value)} options={toOptions(designations.data?.filter((d) => d.id !== employee.designation_id))} placeholder="Keep current" />
            </Field>
            <Field label="New grade">
              <Select value={gradeId} onChange={(e) => setGradeId(e.target.value)} options={(grades.data ?? []).filter((g) => g.id !== employee.grade_id).map((g) => ({ value: g.id, label: `${g.code} — ${g.name}` }))} placeholder="Keep current" />
            </Field>
          </FormGrid>
        )}

        {action === 'extend_probation' && (
          <Field label="New probation end date" required hint={employee.probation_end_date ? `Currently ends ${dayjs(employee.probation_end_date).format('DD MMM YYYY')}` : undefined}>
            <Input type="date" value={newProbationEnd} min={employee.probation_end_date ?? undefined} onChange={(e) => setNewProbationEnd(e.target.value)} />
          </Field>
        )}

        <FormGrid>
          <Field label="Effective date" required>
            <Input type="date" value={effective} onChange={(e) => setEffective(e.target.value)} />
          </Field>
        </FormGrid>
        <Field label="Reason" required hint="Recorded in the employee's history and the audit log.">
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} />
        </Field>
      </div>
    </Modal>
  );
}
