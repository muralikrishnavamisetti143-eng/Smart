import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Alert, Button, Card, Field, FormGrid, PageHeader, Select } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { useBatchPeriods, useBatches, useStartRun } from '../batches';

const DONE: Record<string, string> = { locked: 'paid', disbursed: 'paid', approved: 'approved', computed: 'in progress', created: 'in progress', returned: 'sent back', compute_failed: 'in progress' };

/** Run payroll, step 0: choose the batch and the pay period. */
export default function RunPayrollPage() {
  const nav = useNavigate();
  const batches = useBatches();
  const [batchId, setBatchId] = useState('');
  const [period, setPeriod] = useState('');
  const periods = useBatchPeriods(batchId);
  const start = useStartRun();
  const active = (batches.data ?? []).filter((b) => b.active);
  const batch = active.find((b) => b.id === batchId);
  const chosen = periods.data?.find((p) => p.period === period);

  return (
    <div className="max-w-5xl">
      <PageHeader title="Payroll create" subtitle="Payroll - Batch & Period" />
      <Card>
        <FormGrid>
          <Field label="Select batch" required>
            <Select
              value={batchId}
              placeholder="Select batch"
              onChange={(e) => {
                setBatchId(e.target.value);
                setPeriod('');
              }}
              options={active.map((b) => ({ value: b.id, label: `${b.name} (${b.employee_count})` }))}
            />
          </Field>
          <Field label="Pay period" required>
            <Select
              value={period}
              placeholder="Select pay period"
              disabled={!batchId || periods.isLoading}
              onChange={(e) => setPeriod(e.target.value)}
              options={(periods.data ?? []).map((p) => ({ value: p.period, label: p.status ? `${p.label} · ${DONE[p.status] ?? p.status}` : p.label }))}
            />
          </Field>
        </FormGrid>
        {batches.data && !active.length && (
          <Alert tone="amber" className="mt-4" title="No batches yet">
            Add a batch and its employees first, in <Link to="/payroll/batches" className="underline">Payroll batches</Link>.
          </Alert>
        )}
        {batch && batch.employee_count === 0 && (
          <Alert tone="amber" className="mt-4">
            {batch.name} has no employees. <Link to="/payroll/batches" className="underline">Add employees</Link> first.
          </Alert>
        )}
        {chosen?.status && (
          <Alert tone="blue" className="mt-4">
            This month already has a payroll for {batch?.name}. Continue opens it.
          </Alert>
        )}
        {start.error && <Alert tone="red" className="mt-4">{apiErrorMessage(start.error)}</Alert>}
        <div className="mt-5 flex justify-end">
          <Button
            disabled={!batchId || !period || batch?.employee_count === 0}
            loading={start.isPending}
            onClick={() => start.mutate({ batch_id: batchId, period }, { onSuccess: (r) => nav(`/payroll/process/${r.id}`) })}
          >
            Continue
          </Button>
        </div>
      </Card>
    </div>
  );
}
