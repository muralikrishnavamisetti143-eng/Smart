import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Download } from 'lucide-react';
import { Avatar, Button, DataTable, EmptyState, FilterBar, PageHeader, SearchInput, Select } from '@/components/ui';
import { useDepartments, toOptions } from '@/api/lookups';
import { downloadText, fromNow, toCsv } from '@/lib/utils';
import { useTeamAppraisals } from '../api';
import { CycleStatusBadge, RatingValue, StageBadge } from '../components/shared';
import { useDefaultCycle } from '../components/useDefaultCycle';
import { APPRAISAL_STAGES, STAGE_LABELS, type Appraisal } from '../types';

export default function AppraisalsPage() {
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const { cycles, cycleId, setCycleId, cycle } = useDefaultCycle();
  const [q, setQ] = useState('');
  const [dept, setDept] = useState('');
  const [page, setPage] = useState(1);
  const stage = sp.get('stage') ?? '';
  const depts = useDepartments();
  const list = useTeamAppraisals({ cycle_id: cycleId, stage, department_id: dept, q, page, page_size: 20 });

  const exportCsv = () => {
    const rows = (list.data?.items ?? []).map((a) => ({
      employee: a.employee?.name ?? '',
      code: a.employee?.employee_code ?? '',
      department: a.employee?.department ?? '',
      manager: a.manager?.name ?? '',
      stage: STAGE_LABELS[a.stage],
      manager_rating: a.manager_review?.rating ?? '',
      final_rating: a.final_rating ?? '',
    }));
    downloadText(
      `appraisal-completion-${cycle?.name ?? 'cycle'}.csv`,
      toCsv(rows, [
        { key: 'employee', label: 'Employee' },
        { key: 'code', label: 'Code' },
        { key: 'department', label: 'Department' },
        { key: 'manager', label: 'Manager' },
        { key: 'stage', label: 'Stage' },
        { key: 'manager_rating', label: 'Manager rating' },
        { key: 'final_rating', label: 'Final rating' },
      ]),
    );
  };

  return (
    <div>
      <PageHeader
        title="Appraisals"
        subtitle={cycle ? <span className="inline-flex items-center gap-2">Team queue · {cycle.name} <CycleStatusBadge status={cycle.status} /></span> : 'Team queue'}
        actions={
          <Button variant="outline" icon={<Download className="h-4 w-4" />} onClick={exportCsv} disabled={!list.data?.items.length}>
            Export CSV
          </Button>
        }
      />
      <FilterBar>
        <SearchInput
          value={q}
          onChange={(v) => {
            setQ(v);
            setPage(1);
          }}
          placeholder="Search employee"
        />
        <Select aria-label="Cycle" value={cycleId} onChange={(e) => { setCycleId(e.target.value); setPage(1); }} options={(cycles.data ?? []).map((c) => ({ value: c.id, label: c.name }))} />
        <Select
          aria-label="Stage"
          value={stage}
          placeholder="All stages"
          onChange={(e) => {
            const n = new URLSearchParams(sp);
            if (e.target.value) n.set('stage', e.target.value);
            else n.delete('stage');
            setSp(n, { replace: true });
            setPage(1);
          }}
          options={APPRAISAL_STAGES.map((s) => ({ value: s, label: STAGE_LABELS[s] }))}
        />
        <Select aria-label="Department" value={dept} placeholder="All departments" onChange={(e) => { setDept(e.target.value); setPage(1); }} options={toOptions(depts.data)} />
      </FilterBar>
      <DataTable<Appraisal>
        rows={list.data?.items}
        loading={list.isLoading || !cycleId}
        error={list.error ? 'Could not load appraisals' : null}
        onRetry={() => list.refetch()}
        rowKey={(r) => r.id}
        onRowClick={(r) => nav(`/performance/appraisals/${r.id}`)}
        page={page}
        pageSize={20}
        total={list.data?.total}
        onPageChange={setPage}
        empty={<EmptyState title="No appraisals match" description="Try another stage or cycle. Your own appraisal is under My Workspace → My Appraisal." />}
        columns={[
          {
            key: 'emp',
            header: 'Employee',
            cell: (a) => (
              <div className="flex items-center gap-2">
                <Avatar name={a.employee?.name} size="sm" />
                <div>
                  <p className="font-medium text-ink">{a.employee?.name}</p>
                  <p className="text-xs text-ink-muted">
                    {a.employee?.designation} · {a.employee?.department}
                  </p>
                </div>
              </div>
            ),
          },
          { key: 'mgr', header: 'Reviewer', cell: (a) => a.manager?.name ?? '—' },
          { key: 'stage', header: 'Stage', cell: (a) => <StageBadge stage={a.stage} /> },
          {
            key: 'fb',
            header: '360',
            cell: (a) => (a.feedback_requests.length ? `${a.feedback_requests.filter((r) => r.status === 'submitted').length}/${a.feedback_requests.length}` : '—'),
          },
          { key: 'mr', header: 'Manager rating', cell: (a) => <RatingValue value={a.manager_review?.rating} /> },
          { key: 'fr', header: 'Final', cell: (a) => <RatingValue value={a.final_rating ?? a.calibration?.adjusted_rating} /> },
          { key: 'upd', header: 'Updated', cell: (a) => <span className="text-xs">{fromNow(a.updated_at)}</span> },
        ]}
      />
    </div>
  );
}
