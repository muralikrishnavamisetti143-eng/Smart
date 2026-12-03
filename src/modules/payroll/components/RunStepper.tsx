import { Stepper } from '@/components/ui';
import type { PayrollRun } from '../types';

export const RUN_STEPS = ['Create', 'Compute', 'Review', 'Approve', 'Lock', 'Outputs', 'Disburse'];

/** Current step index driven purely by backend status (+ outputs flags). */
export function runStepIndex(run: Pick<PayrollRun, 'status' | 'exceptions_blocking_open' | 'outputs'>): number {
  switch (run.status) {
    case 'draft':
    case 'computing':
    case 'compute_failed':
      return 1;
    case 'review':
      return run.exceptions_blocking_open > 0 ? 2 : 3;
    case 'approved':
      return 4;
    case 'locked':
      return run.outputs.payslips_generated_at && run.outputs.bank_file_generated_at ? 6 : 5;
    case 'disbursed':
      return RUN_STEPS.length;
    default:
      return 0;
  }
}

export function RunStepper({ run }: { run: Pick<PayrollRun, 'status' | 'exceptions_blocking_open' | 'outputs'> }) {
  return <Stepper steps={RUN_STEPS} current={runStepIndex(run)} />;
}
