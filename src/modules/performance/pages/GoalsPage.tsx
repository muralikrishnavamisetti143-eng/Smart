import { useMemo, useState } from 'react';
import { Card, CardHeader, DataTable, EmptyState, Field, FilterBar, PageHeader, ProgressBar, Select, Tabs, Badge } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { useDepartments, toOptions } from '@/api/lookups';
import { useGoals, usePeople } from '../api';
import { EditGoalsButton, GoalSetEditor, GoalTable } from '../components/Goals';
import { CycleStatusBadge, QueryBlock } from '../components/shared';
import { useDefaultCycle } from '../components/useDefaultCycle';
import type { Goal } from '../types';

export default function GoalsPage() {
  const { user, can } = usePermissions();
  const { cycles, cycleId, setCycleId, cycle } = useDefaultCycle();
  const [tab, setTab] = useState('department');
  const depts = useDepartments();
  const [deptId, setDeptId] = useState(user?.department_id ?? '');
  const people = usePeople();
  const [empId, setEmpId] = useState('');
  const [editing, setEditing] = useState<'department' | 'individual' | null>(null);
  const canManage = can(['performance.goals.manage', 'performance.manage']);
  const locked = cycle?.status === 'locked' || cycle?.status === 'closed';

  const deptGoals = useGoals({ cycle_id: cycleId, level: 'department', department_id: deptId }, !!cycleId && !!deptId);
  const person = people.data?.find((p) => p.id === empId);
  const empGoals = useGoals({ cycle_id: cycleId, level: 'individual', employee_id: empId }, !!cycleId && !!empId);
  const parentGoals = useGoals({ cycle_id: cycleId, level: 'department', department_id: person?.department_id }, !!cycleId && !!person);
  const allIndividual = useGoals({ cycle_id: cycleId, level: 'individual' }, !!cycleId && tab === 'overview');

  const overview = useMemo(() => {
    const map = new Map<string, { id: string; name: string; code: string; department: string; goals: Goal[] }>();
    (allIndividual.data ?? []).forEach((g) => {
      if (!g.employee) return;
      const e = map.get(g.employee.id) ?? { id: g.employee.id, name: g.employee.name, code: g.employee.employee_code, department: g.employee.department ?? '', goals: [] };
      e.goals.push(g);
      map.set(g.employee.id, e);
    });
    return Array.from(map.values());
  }, [allIndividual.data]);

  return (
    <div>
      <PageHeader
        title="Goals & KPIs"
        subtitle="Cascade department goals to individuals; weights in each set must total 100%"
        actions={
          <div className="flex items-center gap-2">
            {cycle && <CycleStatusBadge status={cycle.status} />}
            <Select aria-label="Cycle" value={cycleId} onChange={(e) => setCycleId(e.target.value)} options={(cycles.data ?? []).map((c) => ({ value: c.id, label: c.name }))} />
          </div>
        }
      />
      <Tabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'department', label: 'Department goals' },
          { key: 'individual', label: 'Individual goals' },
          { key: 'overview', label: 'Team overview' },
        ]}
      />
      <QueryBlock isLoading={cycles.isLoading} error={cycles.error} onRetry={() => cycles.refetch()}>
        {tab === 'department' && (
          <Card padded={false}>
            <div className="p-5 pb-0">
              <CardHeader
                title="Department goals"
                subtitle="Individual goals align to these"
                actions={
                  <div className="flex items-center gap-2">
                    <Select aria-label="Department" value={deptId} onChange={(e) => setDeptId(e.target.value)} placeholder="Choose department" options={toOptions(depts.data)} />
                    {canManage && cycle && deptId && <EditGoalsButton locked={locked} onClick={() => setEditing('department')} />}
                  </div>
                }
              />
            </div>
            {!deptId ? (
              <EmptyState title="Choose a department" />
            ) : (
              <QueryBlock isLoading={deptGoals.isLoading} error={deptGoals.error} onRetry={() => deptGoals.refetch()}>
                <GoalTable goals={deptGoals.data ?? []} canUpdateProgress={canManage && !locked} emptyText="No department goals set for this cycle" />
              </QueryBlock>
            )}
          </Card>
        )}

        {tab === 'individual' && (
          <Card padded={false}>
            <div className="p-5 pb-0">
              <FilterBar>
                <Field label="Employee">
                  <Select value={empId} onChange={(e) => setEmpId(e.target.value)} placeholder={people.isLoading ? 'Loading…' : 'Choose an employee'} options={(people.data ?? []).map((p) => ({ value: p.id, label: `${p.name} · ${p.designation ?? ''} · ${p.department ?? ''}` }))} />
                </Field>
                {person && cycle && canManage && (
                  <div className="self-end">
                    <EditGoalsButton locked={locked} onClick={() => setEditing('individual')} label={empGoals.data?.length ? 'Edit goals' : 'Set goals'} />
                  </div>
                )}
              </FilterBar>
            </div>
            {!empId ? (
              <EmptyState title="Choose a team member" description="Their goals and alignment to department goals appear here." />
            ) : (
              <QueryBlock isLoading={empGoals.isLoading} error={empGoals.error} onRetry={() => empGoals.refetch()}>
                <GoalTable goals={empGoals.data ?? []} canUpdateProgress={canManage && !locked} emptyText="No goals set yet for this person" />
              </QueryBlock>
            )}
          </Card>
        )}

        {tab === 'overview' && (
          <DataTable
            rows={overview}
            loading={allIndividual.isLoading}
            error={allIndividual.error ? 'Could not load goals' : null}
            onRetry={() => allIndividual.refetch()}
            rowKey={(r) => r.id}
            onRowClick={(r) => {
              setEmpId(r.id);
              setTab('individual');
            }}
            empty={<EmptyState title="No individual goals in your scope" />}
            columns={[
              { key: 'name', header: 'Employee', cell: (r) => <span className="font-medium text-ink">{r.name} <span className="text-xs text-ink-muted">· {r.code}</span></span> },
              { key: 'dept', header: 'Department', cell: (r) => r.department },
              { key: 'n', header: 'Goals', align: 'right', cell: (r) => r.goals.length },
              {
                key: 'w',
                header: 'Weight',
                align: 'right',
                cell: (r) => {
                  const t = r.goals.reduce((s, g) => s + g.weight, 0);
                  return <span className={t === 100 ? 'text-emerald-700' : 'font-semibold text-red-700'}>{t}%</span>;
                },
              },
              {
                key: 'p',
                header: 'Weighted progress',
                className: 'w-48',
                cell: (r) => {
                  const p = Math.round(r.goals.reduce((s, g) => s + (g.progress * g.weight) / 100, 0));
                  return (
                    <div className="flex items-center gap-2">
                      <ProgressBar value={p} label="Weighted progress" />
                      <span className="text-xs">{p}%</span>
                    </div>
                  );
                },
              },
              { key: 's', header: 'Status', cell: (r) => (r.goals.some((g) => g.status === 'proposed') ? <Badge tone="amber">Proposed by employee</Badge> : <Badge tone="green">Agreed</Badge>) },
            ]}
          />
        )}
      </QueryBlock>

      {editing === 'department' && cycle && (
        <GoalSetEditor
          cycle={cycle}
          level="department"
          departmentId={deptId}
          title={`Department goals — ${depts.data?.find((d) => d.id === deptId)?.name ?? ''}`}
          existing={deptGoals.data ?? []}
          parentGoals={[]}
          onClose={() => setEditing(null)}
        />
      )}
      {editing === 'individual' && cycle && person && (
        <GoalSetEditor
          cycle={cycle}
          level="individual"
          employeeId={person.id}
          title={`Goals — ${person.name}`}
          existing={empGoals.data ?? []}
          parentGoals={parentGoals.data ?? []}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
