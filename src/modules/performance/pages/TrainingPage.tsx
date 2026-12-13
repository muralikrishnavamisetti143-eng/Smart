import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { BadgeCheck, Download, Plus, UserPlus } from 'lucide-react';
import { Alert, Badge, Button, Card, Checkbox, ConfirmDialog, DataTable, EmptyState, FilterBar, PageHeader, SearchInput, Select, Tabs } from '@/components/ui';
import { Can } from '@/auth/guards';
import { usePermissions } from '@/auth/store';
import { useDepartments, toOptions } from '@/api/lookups';
import { downloadText, formatDate, toCsv, titleCase } from '@/lib/utils';
import { useTrainingRecords, useTrainings, useVerifyTraining } from '../api';
import { QueryBlock, TRAINING_TYPE_LABEL, TrainingStatus } from '../components/shared';
import { AssignTrainingModal, CompleteTrainingModal, NewTrainingModal } from '../components/TrainingModals';
import type { TrainingRecord } from '../types';

const STATUS_OPTIONS = [
  { value: 'attention', label: 'Needs attention (lapsed + expiring)' },
  { value: 'lapsed', label: 'Lapsed (overdue / expired)' },
  { value: 'expiring', label: 'Expiring ≤ 90 days' },
  { value: 'assigned', label: 'Assigned, not completed' },
  { value: 'valid', label: 'Valid' },
];

function RecordsTab() {
  const [sp, setSp] = useSearchParams();
  const { can, user } = usePermissions();
  const [q, setQ] = useState('');
  const [trainingId, setTrainingId] = useState('');
  const [dept, setDept] = useState('');
  const [mandatory, setMandatory] = useState(false);
  const [page, setPage] = useState(1);
  const status = sp.get('status') ?? '';
  const trainings = useTrainings();
  const depts = useDepartments();
  const list = useTrainingRecords({ q, status, training_id: trainingId, department_id: dept, mandatory: mandatory ? '1' : undefined, page, page_size: 25 });
  const blocking = useTrainingRecords({ status: 'lapsed', mandatory: '1', page_size: 200 });
  const blockingCount = (blocking.data?.items ?? []).filter((r) => r.blocks_rostering).length;
  const [complete, setComplete] = useState<TrainingRecord | null>(null);
  const [verify, setVerify] = useState<{ r: TrainingRecord; decision: 'verify' | 'reject' } | null>(null);
  const v = useVerifyTraining(() => setVerify(null));
  const manage = can('training.manage');

  const exportCsv = () =>
    downloadText(
      'training-certification-status.csv',
      toCsv(
        (list.data?.items ?? []).map((r) => ({
          employee: r.employee?.name ?? '',
          code: r.employee?.employee_code ?? '',
          department: r.employee?.department ?? '',
          training: r.training_name,
          status: r.status,
          expiry: r.expiry_date ?? '',
          due: r.due_date ?? '',
          blocks: r.blocks_rostering ? 'Yes' : 'No',
          verified: r.verified ? 'Yes' : 'No',
        })),
        [
          { key: 'employee', label: 'Employee' },
          { key: 'code', label: 'Code' },
          { key: 'department', label: 'Department' },
          { key: 'training', label: 'Training' },
          { key: 'status', label: 'Status' },
          { key: 'expiry', label: 'Expiry' },
          { key: 'due', label: 'Due' },
          { key: 'blocks', label: 'Blocks clinical rostering' },
          { key: 'verified', label: 'Verified' },
        ],
      ),
    );

  return (
    <>
      {blockingCount > 0 && (
        <Alert tone="red" className="mb-4" title={`${blockingCount} staff have lapsed mandatory clinical training`}>
          Overdue BLS / ACLS / infection-control training blocks clinical rostering until a renewal is recorded and verified.{' '}
          <button className="font-medium underline" onClick={() => setSp({ status: 'lapsed' }, { replace: true })}>
            Show them
          </button>
        </Alert>
      )}
      <FilterBar>
        <SearchInput value={q} onChange={(x) => { setQ(x); setPage(1); }} placeholder="Search employee or training" />
        <Select aria-label="Status" value={status} placeholder="All statuses" onChange={(e) => { setSp(e.target.value ? { status: e.target.value } : {}, { replace: true }); setPage(1); }} options={STATUS_OPTIONS} />
        <Select aria-label="Training" value={trainingId} placeholder="All trainings" onChange={(e) => { setTrainingId(e.target.value); setPage(1); }} options={(trainings.data ?? []).map((t) => ({ value: t.id, label: t.code }))} />
        <Select aria-label="Department" value={dept} placeholder="All departments" onChange={(e) => { setDept(e.target.value); setPage(1); }} options={toOptions(depts.data)} />
        <Checkbox checked={mandatory} onChange={(e) => { setMandatory(e.target.checked); setPage(1); }} label="Mandatory clinical only" />
        <Button variant="outline" icon={<Download className="h-4 w-4" />} onClick={exportCsv} disabled={!list.data?.items.length}>
          CSV
        </Button>
      </FilterBar>
      <DataTable<TrainingRecord>
        rows={list.data?.items}
        loading={list.isLoading}
        error={list.error ? 'Could not load training records' : null}
        onRetry={() => list.refetch()}
        rowKey={(r) => r.id}
        page={page}
        pageSize={25}
        total={list.data?.total}
        onPageChange={setPage}
        empty={<EmptyState title="No training records match" />}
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
          {
            key: 't',
            header: 'Training',
            cell: (r) => (
              <div>
                <p>{r.training_name}</p>
                {r.mandatory_clinical && <Badge tone="red">Mandatory clinical</Badge>}
              </div>
            ),
          },
          { key: 's', header: 'Status', cell: (r) => <TrainingStatus r={r} /> },
          {
            key: 'x',
            header: 'Expiry / due',
            cell: (r) =>
              r.completed_at ? (
                <div>
                  <p>{r.expiry_date ? formatDate(r.expiry_date) : 'No expiry'}</p>
                  {r.days_to_expiry !== null && <p className={r.days_to_expiry < 0 ? 'text-xs font-semibold text-red-700' : 'text-xs text-ink-muted'}>{r.days_to_expiry < 0 ? `${Math.abs(r.days_to_expiry)} days ago` : `in ${r.days_to_expiry} days`}</p>}
                </div>
              ) : (
                <span>Due {formatDate(r.due_date)}</span>
              ),
          },
          {
            key: 'v',
            header: 'Verification',
            cell: (r) => (r.completed_at ? r.verified ? <span className="text-xs text-emerald-700">Verified · {r.verified_by_name}</span> : <Badge tone="amber">Awaiting verification</Badge> : '—'),
          },
          {
            key: 'a',
            header: '',
            cell: (r) =>
              manage ? (
                <div className="flex flex-wrap gap-1.5">
                  {r.completed_at && !r.verified && r.employee_id !== user?.employee_id && (
                    <>
                      <Button size="sm" variant="success" icon={<BadgeCheck className="h-3.5 w-3.5" />} onClick={() => setVerify({ r, decision: 'verify' })}>
                        Verify
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setVerify({ r, decision: 'reject' })}>
                        Reject
                      </Button>
                    </>
                  )}
                  {(!r.completed_at || r.status === 'expired' || r.status === 'expiring') && (
                    <Button size="sm" variant="outline" onClick={() => setComplete(r)}>
                      {r.completed_at ? 'Record renewal' : 'Record completion'}
                    </Button>
                  )}
                </div>
              ) : null,
          },
        ]}
      />
      {complete && <CompleteTrainingModal record={complete} onClose={() => setComplete(null)} />}
      <ConfirmDialog
        open={!!verify}
        onClose={() => setVerify(null)}
        title={verify?.decision === 'verify' ? 'Verify training completion?' : 'Reject evidence?'}
        message={verify ? `${verify.r.employee?.name} · ${verify.r.training_name} · certificate ${verify.r.evidence_name ?? ''}` : undefined}
        confirmLabel={verify?.decision === 'verify' ? 'Verify' : 'Reject'}
        tone={verify?.decision === 'verify' ? 'success' : 'danger'}
        requireReason={verify?.decision === 'reject'}
        loading={v.isPending}
        onConfirm={(reason) => verify && v.mutate({ id: verify.r.id, decision: verify.decision, reason })}
      />
    </>
  );
}

function CatalogueTab({ onAssign }: { onAssign: (id: string) => void }) {
  const q = useTrainings();
  const { can } = usePermissions();
  return (
    <QueryBlock isLoading={q.isLoading} error={q.error} onRetry={() => q.refetch()}>
      {q.data?.length === 0 ? (
        <Card>
          <EmptyState title="Catalogue is empty" />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {q.data?.map((t) => (
            <Card key={t.id}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold text-ink-muted">{t.code}</p>
                  <h3 className="text-sm font-semibold text-ink">{t.name}</h3>
                  <p className="mt-0.5 text-xs text-ink-muted">{t.provider}</p>
                </div>
                <Badge tone={t.type === 'clinical_mandatory' ? 'red' : t.type === 'mandatory' ? 'amber' : 'blue'}>{TRAINING_TYPE_LABEL[t.type]}</Badge>
              </div>
              {t.description && <p className="mt-2 text-sm text-ink-soft">{t.description}</p>}
              <div className="mt-3 flex flex-wrap gap-1.5 text-xs">
                <Badge tone="gray">{t.validity_months ? `Valid ${t.validity_months} months` : 'No expiry'}</Badge>
                {t.mandatory_for_roles.map((r) => (
                  <Badge key={r} tone="purple">
                    {titleCase(r)}
                  </Badge>
                ))}
              </div>
              {t.stats && (
                <div className="mt-3 grid grid-cols-4 gap-2 border-t border-slate-100 pt-3 text-center text-xs">
                  <div>
                    <p className="text-base font-semibold text-ink">{t.stats.assigned}</p>
                    <p className="text-ink-muted">Records</p>
                  </div>
                  <div>
                    <p className="text-base font-semibold text-emerald-700">{t.stats.valid}</p>
                    <p className="text-ink-muted">Valid</p>
                  </div>
                  <div>
                    <p className="text-base font-semibold text-amber-700">{t.stats.expiring}</p>
                    <p className="text-ink-muted">Expiring</p>
                  </div>
                  <div>
                    <p className="text-base font-semibold text-red-700">{t.stats.overdue}</p>
                    <p className="text-ink-muted">Lapsed</p>
                  </div>
                </div>
              )}
              {can(['training.manage', 'performance.goals.manage']) && (
                <Button size="sm" variant="outline" className="mt-3" icon={<UserPlus className="h-3.5 w-3.5" />} onClick={() => onAssign(t.id)}>
                  Assign
                </Button>
              )}
            </Card>
          ))}
        </div>
      )}
    </QueryBlock>
  );
}

export default function TrainingPage() {
  const [tab, setTab] = useState('records');
  const [assign, setAssign] = useState<string | null>(null);
  const [create, setCreate] = useState(false);
  return (
    <div>
      <PageHeader
        title="Training & certification"
        subtitle="Mandatory clinical training (BLS, ACLS, infection control) with expiry alerts at 90 / 60 / 30 days"
        actions={
          <>
            <Can permission={['training.manage', 'performance.goals.manage']}>
              <Button variant="outline" icon={<UserPlus className="h-4 w-4" />} onClick={() => setAssign('')}>
                Assign training
              </Button>
            </Can>
            <Can permission="performance.manage">
              <Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreate(true)}>
                Add to catalogue
              </Button>
            </Can>
          </>
        }
      />
      <Tabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'records', label: 'Compliance status' },
          { key: 'catalogue', label: 'Catalogue' },
        ]}
      />
      {tab === 'records' ? <RecordsTab /> : <CatalogueTab onAssign={(id) => setAssign(id)} />}
      {assign !== null && <AssignTrainingModal defaultTrainingId={assign || undefined} onClose={() => setAssign(null)} />}
      {create && <NewTrainingModal onClose={() => setCreate(false)} />}
    </div>
  );
}
