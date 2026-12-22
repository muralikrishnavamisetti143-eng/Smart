/** Follow-up calls after the employee record is saved. Run one by one; each failure is reported, none undoes the save. */
import { apiErrorMessage } from '@/lib/http';
import type { WorkMode } from '@/modules/attendance/types';
import { orgToday } from '@/modules/attendance/time';
import { adjustOpeningLeave, assignShift, savePayrollSettings, storeOpeningLeave, submitBankDetails, type CurrentShift, type PayrollSettings } from './api';
import { fromPayrollSettings, toPayrollSettings, type EmployeeForm } from './schema';

export interface StepResult {
  label: string;
  ok: boolean;
  message?: string;
  /** Informational note (not a failure). */
  note?: string;
}

/** Work preference → attendance work mode (only those that need no extra set-up). */
export const WORK_MODE_FOR: Record<string, WorkMode | undefined> = { hybrid: 'hybrid', remote: 'anywhere' };

export interface PostSaveCtx {
  id: string;
  isEdit: boolean;
  values: EmployeeForm;
  /** Assign the attendance work mode (create only; null when not allowed). */
  assignMode: ((p: { employee_id: string; mode: WorkMode; office_days?: number[]; effective_from: string }) => Promise<unknown>) | null;
  officeDays: number[];
  canAssignShift: boolean;
  currentShift?: CurrentShift | null;
  payrollEditable: boolean;
  /** Edit: settings as loaded (to skip the call when nothing changed). */
  payrollLoaded?: PayrollSettings | null;
  canAdjustLeave: boolean;
  leaveTypeName?: (code: string) => string;
}

async function step(label: string, fn: () => Promise<string | void>): Promise<StepResult> {
  try {
    const note = await fn();
    return { label, ok: true, note: note || undefined };
  } catch (e) {
    return { label, ok: false, message: apiErrorMessage(e) };
  }
}

export async function runPostSave(c: PostSaveCtx): Promise<StepResult[]> {
  const v = c.values;
  const out: StepResult[] = [];
  const startFrom = v.date_of_joining > orgToday() ? v.date_of_joining : orgToday();

  // 1. attendance work mode (create only — on edit it is changed under Work Modes)
  const mode = WORK_MODE_FOR[v.work_preference ?? ''];
  if (!c.isEdit && c.assignMode && mode) {
    out.push(await step('work mode', async () => void (await c.assignMode!({ employee_id: c.id, mode, office_days: mode === 'hybrid' ? c.officeDays : undefined, effective_from: startFrom }))));
  }

  // 2. shift
  if (c.canAssignShift && v.shift_mode) {
    const cur = c.currentShift;
    const changed = !c.isEdit || !cur || cur.mode !== v.shift_mode || (v.shift_mode === 'fixed' ? cur.shift_code !== v.shift_code : cur.rotation_id !== v.rotation_id);
    if (changed) {
      out.push(
        await step('shift', async () => {
          await assignShift(
            v.shift_mode === 'rotational'
              ? { employee_ids: [c.id], mode: 'rotational', rotation_id: v.rotation_id, rotation_start: startFrom }
              : { employee_ids: [c.id], mode: 'fixed', shift_code: v.shift_code },
          );
        }),
      );
    }
  }

  // 3. payroll settings
  if (c.payrollEditable) {
    const body = toPayrollSettings(v);
    const loaded = c.payrollLoaded;
    const same = c.isEdit && !!loaded && JSON.stringify(body) === JSON.stringify(toPayrollSettings({ ...v, ...fromPayrollSettings(loaded) } as EmployeeForm));
    if (!same) out.push(await step('payroll settings', async () => void (await savePayrollSettings(c.id, body))));
  }

  // 4. bank details (only when entered)
  if (v.bank_account.trim()) {
    out.push(
      await step('bank details', async () => {
        await submitBankDetails(c.id, { ifsc: v.bank_ifsc, bank_name: v.bank_name, branch: v.bank_branch, account_holder_name: v.bank_holder, account_number: v.bank_account });
        return 'Bank details sent to payroll for verification.';
      }),
    );
  }

  // 5. opening leave balance (create only)
  if (!c.isEdit && v.prev_leave_type && Number(v.prev_leave_days) > 0) {
    const days = Number(v.prev_leave_days);
    const name = c.leaveTypeName?.(v.prev_leave_type) ?? v.prev_leave_type;
    const reason = `Opening balance carried in (${v.prev_leave_period === 'monthly' ? 'monthly' : 'yearly'}) — entered on the new-employee form`;
    out.push(
      await step('opening leave', async () => {
        if (c.canAdjustLeave) {
          try {
            await adjustOpeningLeave({ employee_id: c.id, leave_type_code: v.prev_leave_type, delta: days, reason });
            return `${days} day(s) of ${name} added as opening balance.`;
          } catch {
            // Pre-boarding employees may not take ledger entries yet: keep it on the record instead.
          }
        }
        await storeOpeningLeave(c.id, { leave_type_code: v.prev_leave_type, days, period: v.prev_leave_period });
        return `Opening balance of ${days} day(s) ${name} saved on the record. Apply it under Leave → Balances once the employee is active.`;
      }),
    );
  }
  return out;
}
