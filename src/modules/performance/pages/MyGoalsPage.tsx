import { useState } from 'react';
import { Card, CardHeader, PageHeader, Select, Button } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { useMyGoals } from '../api';
import { EditGoalsButton, GoalSetEditor, GoalTable } from '../components/Goals';
import { CycleStatusBadge, QueryBlock, WeightTotal } from '../components/shared';
import { useDefaultCycle } from '../components/useDefaultCycle';

export default function MyGoalsPage() {
  const { user } = usePermissions();
  const { cycles, cycleId, setCycleId, cycle } = useDefaultCycle();
  const q = useMyGoals(cycleId || undefined);
  const [edit, setEdit] = useState(false);
  const parents = (q.data ?? []).filter((g) => g.level !== 'individual');
  const mine = (q.data ?? []).filter((g) => g.level === 'individual');
  const total = mine.reduce((s, g) => s + g.weight, 0);
  const locked = cycle?.status === 'locked' || cycle?.status === 'closed';

  return (
    <div>
      <PageHeader
        title="My goals"
        subtitle="Your goals for the cycle and how they align to department goals"
        actions={
          <div className="flex items-center gap-2">
            {cycle && <CycleStatusBadge status={cycle.status} />}
            <Select aria-label="Cycle" value={cycleId} onChange={(e) => setCycleId(e.target.value)} options={(cycles.data ?? []).map((c) => ({ value: c.id, label: c.name }))} />
          </div>
        }
      />
      <QueryBlock isLoading={q.isLoading || cycles.isLoading} error={q.error ?? cycles.error} onRetry={() => q.refetch()}>
        <div className="space-y-6">
          <Card padded={false}>
            <div className="p-5 pb-0">
              <CardHeader
                title="My goals"
                subtitle={mine.length ? <WeightTotal total={total} /> : 'Propose goals for your manager to agree'}
                actions={cycle && <EditGoalsButton locked={locked} onClick={() => setEdit(true)} label={mine.length ? 'Propose changes' : 'Propose goals'} />}
              />
            </div>
            <GoalTable
              goals={mine}
              canUpdateProgress={!locked}
              emptyText="No goals set for you in this cycle yet"
              emptyAction={cycle && !locked ? <Button onClick={() => setEdit(true)}>Propose goals</Button> : undefined}
            />
          </Card>
          <Card padded={false}>
            <div className="p-5 pb-0">
              <CardHeader title="Department goals" subtitle="Your goals cascade from these" />
            </div>
            <GoalTable goals={parents} emptyText="Your department has no goals for this cycle" />
          </Card>
        </div>
      </QueryBlock>
      {edit && cycle && user && (
        <GoalSetEditor cycle={cycle} level="individual" employeeId={user.employee_id} title="Propose my goals" existing={mine} parentGoals={parents} onClose={() => setEdit(false)} />
      )}
    </div>
  );
}
