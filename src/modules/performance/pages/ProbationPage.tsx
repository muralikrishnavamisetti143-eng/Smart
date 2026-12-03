import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertOctagon, Gavel, ThumbsUp } from 'lucide-react';
import { Alert, Badge, Button, DataTable, DescriptionList, Drawer, EmptyState, Field, Input, Modal, PageHeader, SearchInput, Select, StatusBadge, Tabs, Textarea, Timeline, FilterBar } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { dayjs, formatDate, formatDateTime } from '@/lib/utils';
import { useDecideProbation, useProbation, useRecommendProbation } from '../api';
import type { ProbationDecisionValue, ProbationReview } from '../types';

const DECISION_LABEL: Record<ProbationDecisionValue, string> = { confirm: 'Confirm', extend: 'Extend', not_confirm: 'Do not confirm' };

function DecisionModal({ row, mode, onClose }: { row: ProbationReview; mode: 'recommend' | 'decide'; onClose: () => void }) {
  const [value, setValue] = useState<ProbationDecisionValue>(row.recommendation?.value ?? 'confirm');
  const [reason, setReason] = useState('');
  const [newEnd, setNewEnd] = useState(dayjs(row.probation_end).add(3, 'month').format('YYYY-MM-DD'));
  const rec = useRecommendProbation(onClose);
  const dec = useDecideProbation(onClose);
  const extendInvalid = value === 'extend' && (!newEnd || newEnd <= row.probation_end || newEnd <= dayjs().format('YYYY-MM-DD'));
  const invalid = reason.trim().length < 3 || extendInvalid;
  const submit = () =>
    mode === 'recommend'
      ? rec.mutate({ id: row.id, value, comment: reason, new_end: value === 'extend' ? newEnd : undefined })
      : dec.mutate({ id: row.id, decision: value, reason, new_end: value === 'extend' ? newEnd : undefined });
  return (
    <Modal
      open
      onClose={onClose}
      title={mode === 'recommend' ? 'Recommend probation outcome' : 'Probation decision'}
      description={`${row.employee?.name} · probation ends ${formatDate(row.probation_end)}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={value === 'not_confirm' ? 'danger' : 'primary'} disabled={invalid} loading={rec.isPending || dec.isPending} onClick={submit}>
            {mode === 'recommend' ? 'Send recommendation' : `Record: ${DECISION_LABEL[value]}`}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {row.overdue && <Alert tone="red" title="PROBATION_OVERDUE">The probation end date has passed without a decision.</Alert>}
        {mode === 'decide' && row.recommendation && (
          <Alert tone="blue" title={`Manager recommends: ${DECISION_LABEL[row.recommendation.value]}`}>
            “{row.recommendation.comment}” — {row.recommendation.by_name}
          </Alert>
        )}
        {mode === 'decide' && <p className="text-xs text-ink-muted">Confirmation is handed to Core HR, which records Probation → Confirmed. This screen does not change the employee's status directly.</p>}
        <Field label={mode === 'recommend' ? 'Recommendation' : 'Decision'} required>
          <Select value={value} onChange={(e) => setValue(e.target.value as ProbationDecisionValue)} options={(Object.keys(DECISION_LABEL) as ProbationDecisionValue[]).map((k) => ({ value: k, label: DECISION_LABEL[k] }))} />
        </Field>
        {value === 'extend' && (
          <Field label="New probation end date" required error={extendInvalid ? 'Must be after the current end date and today' : undefined}>
            <Input type="date" value={newEnd} onChange={(e) => setNewEnd(e.target.value)} invalid={extendInvalid} />
          </Field>
        )}
        <Field label="Reason" required hint="Minimum 3 characters">
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

export default function ProbationPage() {
  const { can } = usePermissions();
  const [sp, setSp] = useSearchParams();
  const status = sp.get('status') ?? 'open';
  const [q, setQ] = useState('');
  const list = useProbation({ status: status === 'all' ? undefined : status, q });
  const all = useProbation({});
  const [modal, setModal] = useState<{ row: ProbationReview; mode: 'recommend' | 'decide' } | null>(null);
  const [view, setView] = useState<ProbationReview | null>(null);
  const counts = (s: string) => (all.data?.items ?? []).filter((r) => (s === 'open' ? r.status !== 'decided' : r.status === s)).length;
  const canDecide = can('performance.manage');
  const canRecommend = can(['performance.review.manager', 'performance.manage']);

  return (
    <div>
      <PageHeader title="Probation" subtitle="Upcoming and overdue confirmations. Managers recommend; HR decides." />
      <Tabs
        className="mb-4"
        value={status}
        onChange={(k) => setSp(k === 'open' ? {} : { status: k }, { replace: true })}
        tabs={[
          { key: 'open', label: 'Open', count: counts('open') },
          { key: 'overdue', label: 'Overdue', count: counts('overdue') },
          { key: 'due', label: 'Due ≤ 30 days', count: counts('due') },
          { key: 'recommended', label: 'Recommended', count: counts('recommended') },
          { key: 'decided', label: 'Decided', count: counts('decided') },
          { key: 'all', label: 'All' },
        ]}
      />
      <FilterBar>
        <SearchInput value={q} onChange={setQ} placeholder="Search employee" />
      </FilterBar>
      <DataTable<ProbationReview>
        rows={list.data?.items}
        loading={list.isLoading}
        error={list.error ? 'Could not load probation reviews' : null}
        onRetry={() => list.refetch()}
        rowKey={(r) => r.id}
        onRowClick={setView}
        empty={<EmptyState title="No probation reviews here" description="Reviews are auto-created ahead of each probation end date." />}
        columns={[
          {
            key: 'e',
            header: 'Employee',
            cell: (r) => (
              <div>
                <p className="font-medium text-ink">{r.employee?.name}</p>
                <p className="text-xs text-ink-muted">
                  {r.employee?.designation} · {r.employee?.department}
                </p>
              </div>
            ),
          },
          { key: 'm', header: 'Manager', cell: (r) => r.manager?.name ?? '—' },
          {
            key: 'end',
            header: 'Probation end',
            cell: (r) => (
              <div>
                <p>{formatDate(r.probation_end)}</p>
                {r.status !== 'decided' && (
                  <p className={r.overdue ? 'text-xs font-semibold text-red-700' : 'text-xs text-ink-muted'}>
                    {r.overdue ? `${Math.abs(r.days_to_end)} days overdue` : `in ${r.days_to_end} days`}
                  </p>
                )}
              </div>
            ),
          },
          {
            key: 's',
            header: 'Status',
            cell: (r) => (
              <div className="flex flex-col items-start gap-1">
                <StatusBadge status={r.status === 'due' ? 'pending' : r.status === 'decided' ? 'completed' : r.status} label={r.status === 'due' ? 'Due' : undefined} />
                {r.overdue && (
                  <Badge tone="red" icon={<AlertOctagon className="h-3 w-3" />}>
                    PROBATION_OVERDUE
                  </Badge>
                )}
                {r.extensions > 0 && <span className="text-[11px] text-ink-muted">Extended ×{r.extensions}</span>}
              </div>
            ),
          },
          { key: 'r', header: 'Recommendation', cell: (r) => (r.recommendation ? <span className="text-sm">{DECISION_LABEL[r.recommendation.value]} <span className="text-xs text-ink-muted">· {r.recommendation.by_name}</span></span> : '—') },
          {
            key: 'd',
            header: 'Decision',
            cell: (r) =>
              r.decision ? (
                <div className="flex flex-col items-start gap-1">
                  <StatusBadge status={r.decision.value === 'confirm' ? 'confirmed' : 'rejected'} label={DECISION_LABEL[r.decision.value]} />
                  {r.handoff_status === 'handed_off' && <span className="text-[11px] text-emerald-700">Handed to Core HR</span>}
                </div>
              ) : (
                '—'
              ),
          },
          {
            key: 'a',
            header: '',
            cell: (r) =>
              r.status === 'decided' ? null : (
                <div className="flex gap-2" onClick={(e) => e.stopPropagation()}>
                  {canRecommend && !canDecide && (
                    <Button size="sm" variant="outline" icon={<ThumbsUp className="h-3.5 w-3.5" />} onClick={() => setModal({ row: r, mode: 'recommend' })}>
                      Recommend
                    </Button>
                  )}
                  {canDecide && (
                    <Button size="sm" icon={<Gavel className="h-3.5 w-3.5" />} onClick={() => setModal({ row: r, mode: 'decide' })}>
                      Decide
                    </Button>
                  )}
                </div>
              ),
          },
        ]}
      />
      {modal && <DecisionModal row={modal.row} mode={modal.mode} onClose={() => setModal(null)} />}
      <Drawer open={!!view} onClose={() => setView(null)} title={view?.employee?.name ?? 'Probation'}>
        {view && (
          <div className="space-y-6">
            <DescriptionList
              cols={2}
              items={[
                { label: 'Probation start', value: formatDate(view.probation_start) },
                { label: 'Probation end', value: formatDate(view.probation_end) },
                { label: 'Manager', value: view.manager?.name },
                { label: 'Extensions', value: view.extensions },
                { label: 'Recommendation', value: view.recommendation ? `${DECISION_LABEL[view.recommendation.value]} — ${view.recommendation.comment}` : '—' },
                { label: 'Decision', value: view.decision ? `${DECISION_LABEL[view.decision.value]} — ${view.decision.reason}` : '—' },
              ]}
            />
            <Timeline items={view.history.map((h, i) => ({ id: String(i), title: h.action, meta: `${h.by_name} · ${formatDateTime(h.at)}`, body: h.note }))} />
          </div>
        )}
      </Drawer>
    </div>
  );
}
