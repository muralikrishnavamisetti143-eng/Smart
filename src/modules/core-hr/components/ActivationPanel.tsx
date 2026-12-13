import { useState } from 'react';
import { OneTimeLoginModal, type OneTimeLogin } from '@/components/OneTimeLoginModal';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CircleAlert, Rocket } from 'lucide-react';
import { toast } from 'sonner';
import { env } from '@/config/env';
import { Alert, Button, Card, CardHeader, Skeleton } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { coreApi, coreKeys, useActivationCheck } from '../api';
import type { EmployeeDetail } from '../types';

/**
 * Activation gate (Core HR S1): Activate stays disabled and lists exactly what is missing
 * (fields, mandatory documents, verified clinical licence) until everything is complete.
 */
export function ActivationPanel({ employee }: { employee: EmployeeDetail }) {
  const qc = useQueryClient();
  const [login, setLogin] = useState<OneTimeLogin | null>(null);
  const check = useActivationCheck(employee.id, true);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: coreKeys.activation(employee.id) });
    qc.invalidateQueries({ queryKey: coreKeys.employees });
  };
  const activate = useApiMutation(() => coreApi.activate(employee.id), {
    success: (e) => `Activated — employee code ${e.employee_code} and self-service login created`,
    // Refreshing removes this panel, so show the one-time password first.
    onSuccess: (e) => (e.one_time_login ? setLogin(e.one_time_login) : refresh()),
  });
  const closeLogin = () => {
    setLogin(null);
    refresh();
  };
  const markDone = async (body: { documents?: boolean; background?: boolean; credentials?: boolean }) => {
    try {
      await coreApi.onboardingChecks(employee.id, body);
      refresh();
    } catch (e) {
      toast.error(apiErrorMessage(e));
    }
  };

  return (
    <Card className="border-brand-200 bg-brand-50/40">
      <OneTimeLoginModal login={login} title="Employee activated" onClose={closeLogin} />
      <CardHeader
        title="Pre-boarding — ready to activate?"
        subtitle="Activation generates the employee code and self-service login, and makes the employee visible to attendance, roster and payroll."
        actions={
          <Button icon={<Rocket className="h-4 w-4" />} disabled={!check.data?.ready} loading={activate.isPending} onClick={() => activate.mutate(undefined)}>
            Activate employee
          </Button>
        }
      />
      {check.isLoading ? (
        <Skeleton className="h-16 w-full" />
      ) : check.data?.ready ? (
        <Alert tone="green">All mandatory checks are complete.</Alert>
      ) : (
        <div className="space-y-2">
          <p className="text-sm font-medium text-ink">Activation is blocked until these are complete:</p>
          <ul className="space-y-1.5">
            {check.data?.missing.map((m) => (
              <li key={m} className="flex items-start gap-2 text-sm text-ink-soft">
                <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                {m}
              </li>
            ))}
          </ul>
          <p className="pt-1 text-xs text-ink-muted">
            Documents and credentials are verified in the Documents and Credentials tabs (or from Onboarding). Clinical staff need a verified council registration / licence.
          </p>
          {env.useMockApi && (
            <div className="flex flex-wrap gap-2 pt-2">
              <span className="self-center text-xs text-ink-muted">Demo shortcuts:</span>
              <Button size="sm" variant="outline" icon={<CheckCircle2 className="h-3.5 w-3.5" />} onClick={() => markDone({ documents: true })}>
                Mark documents verified
              </Button>
              <Button size="sm" variant="outline" icon={<CheckCircle2 className="h-3.5 w-3.5" />} onClick={() => markDone({ background: true })}>
                Clear background check
              </Button>
              {employee.staff_category === 'clinical' && (
                <Button size="sm" variant="outline" icon={<CheckCircle2 className="h-3.5 w-3.5" />} onClick={() => markDone({ credentials: true })}>
                  Verify licence
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
