import { useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Banknote, CheckCircle2, Download, FileSpreadsheet, FileText, GitBranch, Lock, Play, RefreshCw, RotateCcw, ShieldCheck, Undo2, UserRound } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  Checkbox,
  ConfirmDialog,
  DataTable,
  DescriptionList,
  Drawer,
  EmptyState,
  Field,
  FilterBar,
  FormGrid,
  Input,
  Modal,
  PageHeader,
  ProgressBar,
  SearchInput,
  Select,
  Tabs,
  Timeline,
  type Column,
} from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { downloadText, formatDate, formatDateTime } from '@/lib/utils';
import { fetchRegister, useBankFile, useCreateCorrection, useHoldException, useRecheckException, useRun, useRunExceptions, useRunLine, useRunPayslips, useRunRegister, useRunStep } from '../api';
import { BreakupTable, CsvButton, EmployeeCell, Money, MoneyInput, PayStatus, QueryState, ReportTable, handleFormError, moneyStr } from '../components/common';
import { RunStepper } from '../components/RunStepper';
import type { BankFileResult, PayrollRun, RegisterRow, TableReport } from '../types';

const RUN_PERMS = ['payroll.run', 'payroll.approve', 'payroll.lock', 'payroll.disburse'];

/** Disabled control with an accessible explanation (title tooltip + sr text). */
function Gate({ reason, children }: { reason: string | null; children: ReactNode }) {
  if (!reason) return <>{children}</>;
  return (
    <span title={reason} className="inline-flex" tabIndex={0} aria-label={reason}>
      {children}
    </span>
  );
}

export default function RunDetail() {
  const { id = '', tab: tabParam } = useParams();
  const [sp, setSp] = useSearchParams();
  const pathTab = tabParam ? ({ approve: 'summary', payslips: 'outputs' } as Record<string, string>)[tabParam] ?? tabParam : undefined;
  const tab = sp.get('tab') ?? pathTab ?? 'summary';
  const setTab = (t: string) => setSp(t === 'summary' ? {} : { tab: t }, { replace: true });
  const q = useRun(id);
  const ex = useRunExceptions(id);
  const { can, user } = usePermissions();
  const run = q.data;

  const compute = useRunStep(id, 'compute');
  const approve = useRunStep(id, 'approve');
  const ret = useRunStep(id, 'return');
  const lock = useRunStep(id, 'lock');
  const [confirm, setConfirm] = useState<null | 'recompute' | 'approve' | 'return' | 'lock'>(null);
  const [disburseOpen, setDisburseOpen] = useState(false);
  const [correctionOpen, setCorrectionOpen] = useState(false);

  const locked = run ? ['locked', 'disbursed'].includes(run.status) : false;
  const openEx = ex.data?.filter((e) => e.status === 'open').length ?? 0;

  return (
    <div>
      <QueryState isLoading={q.isLoading} error={q.error} onRetry={q.refetch}>
        {run && (
          <>
            <PageHeader
              breadcrumbs={
                <Link to="/payroll/runs" className="hover:underline">
                  Payroll runs
                </Link>
              }
              title={
                <span className="flex flex-wrap items-center gap-2">
                  {run.run_no} · {run.period_label}
                  <PayStatus status={run.status} />
                  {locked && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-violet-50 px-2 py-0.5 text-xs font-medium text-violet-700 ring-1 ring-inset ring-violet-200">
                      <Lock className="h-3 w-3" aria-hidden /> Read-only
                    </span>
                  )}
                </span>
              }
              subtitle={`${run.run_type === 'regular' ? 'Regular run' : run.run_type === 'arrears' ? `Arrears / correction of ${run.corrects_run_no}` : `Off-cycle run linked to ${run.corrects_run_no}`} · ${run.facility_scope_name}`}
              actions={<RunActions run={run} onConfirm={setConfirm} onDisburse={() => setDisburseOpen(true)} onCorrection={() => setCorrectionOpen(true)} computeLoading={compute.isPending} onCompute={() => compute.mutate(undefined)} />}
            />

            <Card className="mb-6">
              <RunStepper run={run} />
              <StageHint run={run} />
              {run.status === 'computing' && (
                <div className="mt-4 max-w-lg">
                  <ProgressBar value={run.progress} label="Compute progress" />
                  <p className="mt-1 text-xs text-ink-muted" aria-live="polite">
                    Computing payable days, hospital allowances, statutory deductions and loans… {run.progress}%
                  </p>
                </div>
              )}
              {run.status === 'compute_failed' && (
                <Alert tone="red" className="mt-4" title="Compute failed — nothing was saved">
                  {run.compute_error} Fix the cause and retry; re-running is safe.
                </Alert>
              )}
              {run.correction_reason && (
                <Alert tone="blue" className="mt-4" title="Correction run">
                  {run.correction_reason}. Original payslips are retained and marked superseded once this run's payslips are generated.
                </Alert>
              )}
            </Card>

            <Tabs
              className="mb-4"
              value={tab}
              onChange={setTab}
              tabs={[
                { key: 'summary', label: 'Summary' },
                { key: 'register', label: 'Register', hidden: !can(RUN_PERMS) },
                { key: 'exceptions', label: 'Exceptions', count: openEx },
                { key: 'outputs', label: 'Outputs' },
                { key: 'timeline', label: 'Timeline' },
              ]}
            />
            {tab === 'summary' && <SummaryTab run={run} />}
            {tab === 'register' && can(RUN_PERMS) && <RegisterTab run={run} />}
            {tab === 'exceptions' && <ExceptionsTab run={run} />}
            {tab === 'outputs' && <OutputsTab run={run} onDisburse={() => setDisburseOpen(true)} />}
            {tab === 'timeline' && (
              <Card>
                <Timeline items={run.timeline.map((t) => ({ id: t.id, title: t.action, meta: `${t.by_name} · ${formatDateTime(t.at)}`, body: t.comment ?? undefined, tone: /fail|sent back/i.test(t.action) ? 'red' : /approved|locked|disbursed|resolved/i.test(t.action) ? 'green' : undefined }))} />
              </Card>
            )}

            <ConfirmDialog
              open={confirm === 'recompute'}
              onClose={() => setConfirm(null)}
              title="Recompute this run?"
              message="Current line items and exceptions are discarded and recalculated from the locked input snapshot and the latest configuration. Any approval is cleared."
              confirmLabel="Recompute"
              loading={compute.isPending}
              onConfirm={() => compute.mutate(undefined, { onSuccess: () => setConfirm(null) })}
            />
            <ConfirmDialog
              open={confirm === 'approve'}
              onClose={() => setConfirm(null)}
              title={`Approve ${run.run_no}?`}
              tone="success"
              confirmLabel="Approve run"
              loading={approve.isPending}
              message={
                <div className="space-y-3">
                  <p>You are approving as checker. This is recorded in the audit trail.</p>
                  <DescriptionList
                    cols={2}
                    items={[
                      { label: 'Maker', value: run.maker?.name },
                      { label: 'Computed by', value: run.computed_by?.name },
                      { label: 'Checker (you)', value: user?.name },
                      { label: 'Employees', value: run.totals?.headcount },
                      { label: 'Gross', value: <Money value={run.totals?.gross} /> },
                      { label: 'Net', value: <Money value={run.totals?.net} strong /> },
                    ]}
                  />
                </div>
              }
              onConfirm={() => approve.mutate(undefined, { onSuccess: () => setConfirm(null) })}
            />
            <ConfirmDialog
              open={confirm === 'return'}
              onClose={() => setConfirm(null)}
              title="Send back to maker"
              tone="danger"
              requireReason
              reasonLabel="What needs fixing?"
              confirmLabel="Send back"
              loading={ret.isPending}
              onConfirm={(reason) => ret.mutate({ reason }, { onSuccess: () => setConfirm(null) })}
            />
            <ConfirmDialog
              open={confirm === 'lock'}
              onClose={() => setConfirm(null)}
              title={`Lock ${run.run_no}?`}
              confirmLabel="Lock run"
              loading={lock.isPending}
              message={
                <div className="space-y-2">
                  <p>Locking makes the run immutable. Payslips, bank file and statutory registers will all be produced from this locked run. Changes after this require a correction run.</p>
                  <p className="text-xs text-ink-muted">
                    Approved by <strong>{run.checker?.name}</strong> on {formatDateTime(run.approved_at)}
                  </p>
                </div>
              }
              onConfirm={() => lock.mutate(undefined, { onSuccess: () => setConfirm(null) })}
            />
            <DisburseModal run={run} open={disburseOpen} onClose={() => setDisburseOpen(false)} />
            {correctionOpen && <CorrectionModal run={run} onClose={() => setCorrectionOpen(false)} />}
          </>
        )}
      </QueryState>
    </div>
  );
}

function RunActions({
  run,
  onConfirm,
  onDisburse,
  onCorrection,
  onCompute,
  computeLoading,
}: {
  run: PayrollRun;
  onConfirm: (k: 'recompute' | 'approve' | 'return' | 'lock') => void;
  onDisburse: () => void;
  onCorrection: () => void;
  onCompute: () => void;
  computeLoading: boolean;
}) {
  const { can } = usePermissions();
  const s = run.status;
  const lockReason = !can('payroll.lock') ? 'You do not have lock permission.' : run.is_maker ? 'Maker-checker: the maker cannot lock their own run.' : null;
  return (
    <>
      {can('payroll.run') && ['draft', 'compute_failed'].includes(s) && (
        <Button icon={s === 'compute_failed' ? <RotateCcw className="h-4 w-4" /> : <Play className="h-4 w-4" />} loading={computeLoading} onClick={onCompute}>
          {s === 'compute_failed' ? 'Retry compute' : 'Compute'}
        </Button>
      )}
      {can('payroll.run') && s === 'review' && (
        <Button variant="outline" icon={<RefreshCw className="h-4 w-4" />} onClick={() => onConfirm('recompute')}>
          Recompute
        </Button>
      )}
      {s === 'review' && can('payroll.approve') && !run.is_maker && (
        <Button variant="outline" icon={<Undo2 className="h-4 w-4" />} onClick={() => onConfirm('return')}>
          Send back
        </Button>
      )}
      {s === 'review' && (can('payroll.approve') || can('payroll.run')) && (
        <Gate reason={run.approve_block_reason}>
          <Button variant="success" icon={<ShieldCheck className="h-4 w-4" />} disabled={!run.can_approve} onClick={() => onConfirm('approve')}>
            Approve
          </Button>
        </Gate>
      )}
      {s === 'approved' && (can('payroll.lock') || can('payroll.run')) && (
        <Gate reason={lockReason}>
          <Button icon={<Lock className="h-4 w-4" />} disabled={!!lockReason} onClick={() => onConfirm('lock')}>
            Lock run
          </Button>
        </Gate>
      )}
      {s === 'locked' && can('payroll.disburse') && (
        <Gate reason={!run.outputs.payslips_generated_at || !run.outputs.bank_file_generated_at ? 'Generate payslips and the bank file first (Outputs tab).' : null}>
          <Button variant="success" icon={<Banknote className="h-4 w-4" />} disabled={!run.outputs.payslips_generated_at || !run.outputs.bank_file_generated_at} onClick={onDisburse}>
            Disburse
          </Button>
        </Gate>
      )}
      {['locked', 'disbursed'].includes(s) && can('payroll.run') && (
        <Button variant="outline" icon={<GitBranch className="h-4 w-4" />} onClick={onCorrection}>
          Correction run
        </Button>
      )}
    </>
  );
}

function StageHint({ run }: { run: PayrollRun }) {
  const msg: Record<string, string> = {
    draft: 'Inputs are locked. Compute to generate line items and draft results.',
    computing: 'Background compute in progress — this page updates automatically.',
    compute_failed: 'Compute failed safely. Retry once the cause is fixed.',
    review: run.exceptions_blocking_open ? `Resolve ${run.exceptions_blocking_open} blocking exception(s), then a checker can approve.` : run.is_maker ? 'Ready for approval by a checker (not you — maker-checker).' : 'Ready for checker approval.',
    approved: `Approved by ${run.checker?.name ?? '—'}. Lock to make it immutable and produce outputs.`,
    locked: 'Locked. Generate payslips, bank file and registers, then disburse with the UTR / payment reference.',
    disbursed: `Disbursed on ${formatDate(run.payment_date)} · ref ${run.payment_reference}.`,
  };
  return <p className="mt-3 text-sm text-ink-muted">{msg[run.status]}</p>;
}

/* ---------------- Summary ---------------- */

function SummaryTab({ run }: { run: PayrollRun }) {
  const t = run.totals;
  if (!t)
    return (
      <Card>
        <EmptyState title="Not computed yet" description="Totals appear after compute completes." />
      </Card>
    );
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <CardHeader title="Totals" subtitle="Server-computed; net = gross − deductions" />
        <DescriptionList
          cols={3}
          items={[
            { label: 'Employees', value: t.headcount },
            { label: 'Gross pay', value: <Money value={t.gross} strong /> },
            { label: 'Total deductions', value: <Money value={t.deductions} /> },
            { label: 'Net pay', value: <Money value={t.net} strong /> },
            { label: 'Employer cost', value: <Money value={t.employer_cost} /> },
            { label: 'Salary held', value: t.held_count ? <Badge tone="amber">{t.held_count} employee(s)</Badge> : '—' },
            { label: 'PF (employee / employer)', value: <><Money value={t.pf_employee} /> / <Money value={t.pf_employer} /></> },
            { label: 'ESI (employee / employer)', value: <><Money value={t.esi_employee} /> / <Money value={t.esi_employer} /></> },
            { label: 'Professional Tax', value: <Money value={t.pt} /> },
            { label: 'TDS', value: <Money value={t.tds} /> },
            { label: 'Net payable after reconciliation', value: <Money value={t.net_payable_delta} strong />, hidden: t.net_payable_delta === undefined },
          ]}
        />
      </Card>
      <Card>
        <CardHeader title="Control trail" subtitle="Maker-checker" />
        <DescriptionList
          cols={1}
          items={[
            { label: 'Created by (maker)', value: run.maker ? `${run.maker.name} · ${formatDateTime(run.created_at)}` : '—' },
            { label: 'Computed by', value: run.computed_by ? `${run.computed_by.name} · ${formatDateTime(run.computed_at)}` : '—' },
            { label: 'Approved by (checker)', value: run.checker ? `${run.checker.name} · ${formatDateTime(run.approved_at)}` : 'Pending' },
            { label: 'Locked by', value: run.locked_by ? `${run.locked_by.name} · ${formatDateTime(run.locked_at)}` : '—' },
            { label: 'Disbursed', value: run.disbursed_by ? `${run.disbursed_by.name} · ref ${run.payment_reference}` : '—' },
          ]}
        />
      </Card>
    </div>
  );
}

/* ---------------- Register ---------------- */

function RegisterTab({ run }: { run: PayrollRun }) {
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('');
  const [emp, setEmp] = useState<string | null>(null);
  const reg = useRunRegister(run.id, { page, page_size: 25, q: q || undefined, filter: filter || undefined }, !!run.totals);
  const isArrears = run.run_type === 'arrears';
  const cols: Column<RegisterRow>[] = [
    { key: 'emp', header: 'Employee', cell: (r) => <EmployeeCell employee={r.employee} /> },
    { key: 'days', header: 'Payable / LOP', cell: (r) => `${r.payable_days} / ${r.lop_days}` },
    { key: 'gross', header: 'Gross', align: 'right', cell: (r) => <Money value={r.gross} /> },
    { key: 'ded', header: 'Deductions', align: 'right', cell: (r) => <Money value={r.deductions} /> },
    { key: 'net', header: 'Net', align: 'right', cell: (r) => <Money value={r.net} strong /> },
    ...(isArrears
      ? [
          { key: 'prev', header: 'Previously paid', align: 'right' as const, cell: (r: RegisterRow) => <Money value={r.previously_paid} /> },
          { key: 'delta', header: 'Difference', align: 'right' as const, cell: (r: RegisterRow) => <Money value={r.net_delta} strong /> },
        ]
      : []),
    { key: 'bank', header: 'Bank', cell: (r) => <PayStatus status={r.bank_status} /> },
    { key: 'flags', header: '', cell: (r) => (r.held ? <Badge tone="amber">Held</Badge> : r.has_exception ? <Badge tone="red">Exception</Badge> : null) },
  ];
  if (!run.totals)
    return (
      <Card>
        <EmptyState title="Register available after compute" />
      </Card>
    );
  return (
    <>
      <FilterBar>
        <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search employee or department" className="w-72" />
        <Select options={[{ value: 'exceptions', label: 'With exceptions' }, { value: 'held', label: 'Salary held' }]} placeholder="All employees" value={filter} onChange={(e) => { setFilter(e.target.value); setPage(1); }} className="w-48" aria-label="Filter" />
      </FilterBar>
      <DataTable
        dense
        columns={cols}
        rows={reg.data?.items}
        rowKey={(r) => r.id}
        loading={reg.isLoading}
        error={reg.error ? apiErrorMessage(reg.error) : null}
        onRetry={reg.refetch}
        onRowClick={(r) => setEmp(r.employee.id)}
        page={page}
        pageSize={25}
        total={reg.data?.total}
        onPageChange={setPage}
        empty={<EmptyState title="No employees match" />}
      />
      <LineDrawer runId={run.id} employeeId={emp} onClose={() => setEmp(null)} />
    </>
  );
}

function LineDrawer({ runId, employeeId, onClose }: { runId: string; employeeId: string | null; onClose: () => void }) {
  const l = useRunLine(runId, employeeId);
  return (
    <Drawer open={!!employeeId} onClose={onClose} title="Employee pay breakup" width="lg">
      <QueryState isLoading={l.isLoading} error={l.error} onRetry={l.refetch}>
        {l.data && (
          <div className="space-y-5">
            <EmployeeCell employee={l.data.employee} />
            {l.data.held && <Alert tone="amber" title="Salary held for this run">{l.data.hold_reason}</Alert>}
            <BreakupTable earnings={l.data.earnings} deductions={l.data.deductions} employer={l.data.employer} gross={l.data.gross} deductionsTotal={l.data.deductions_total} net={l.data.net} />
            {l.data.previously_paid && (
              <Alert tone="blue" title="Reconciliation">
                Previously paid <Money value={l.data.previously_paid} /> · difference this run <Money value={l.data.net_delta} strong />
              </Alert>
            )}
            <Card padded>
              <CardHeader title="Locked input snapshot" subtitle="Attendance / roster / leave inputs captured at run creation" />
              <DescriptionList cols={2} items={Object.entries(l.data.inputs).map(([k, v]) => ({ label: k, value: v }))} />
            </Card>
          </div>
        )}
      </QueryState>
    </Drawer>
  );
}

/* ---------------- Exceptions ---------------- */

const EX_LABEL: Record<string, string> = {
  MISSING_BANK: 'Missing / unverified bank',
  BANK_UNVERIFIED: 'Bank unverified',
  MISSING_RATE: 'Missing rate',
  NEGATIVE_NET: 'Negative net',
  MISSING_SALARY: 'No salary assignment',
  EMI_DEFERRED: 'EMI deferred',
};

function ExceptionsTab({ run }: { run: PayrollRun }) {
  const ex = useRunExceptions(run.id);
  const { can } = usePermissions();
  const recheck = useRecheckException(run.id);
  const hold = useHoldException(run.id);
  const [holdFor, setHoldFor] = useState<string | null>(null);
  const editable = run.status === 'review' && can('payroll.run');
  return (
    <QueryState isLoading={ex.isLoading} error={ex.error} onRetry={ex.refetch}>
      {ex.data && ex.data.length === 0 ? (
        <Card>
          <EmptyState icon={CheckCircle2} title={run.totals ? 'No exceptions' : 'Exceptions appear after compute'} description={run.totals ? 'All employees passed validation.' : undefined} />
        </Card>
      ) : (
        <div className="space-y-3">
          {run.exceptions_blocking_open > 0 && (
            <Alert tone="red" title="Approval blocked">
              Fix each item using its link, then re-check. Alternatively hold that employee's salary (with reason) so the rest of the run can proceed.
            </Alert>
          )}
          {ex.data?.map((e) => (
            <Card key={e.id} className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
              <div className="min-w-0 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={e.severity === 'blocking' ? 'red' : 'amber'}>{e.severity === 'blocking' ? 'Blocking' : 'Warning'}</Badge>
                  <span className="text-sm font-semibold text-ink">{EX_LABEL[e.code] ?? e.code}</span>
                  <PayStatus status={e.status} kind="exception" />
                </div>
                <EmployeeCell employee={e.employee} />
                <p className="text-sm text-ink-soft">{e.message}</p>
                {e.resolution && (
                  <p className="text-xs text-ink-muted">
                    {e.resolution} — {e.resolved_by_name}, {formatDateTime(e.resolved_at)}
                  </p>
                )}
                {e.status === 'open' && (
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    {e.fix_link && (
                      <Link to={e.fix_link} className="text-sm font-medium text-brand-700 hover:underline">
                        {e.fix_label} →
                      </Link>
                    )}
                    {e.alt_link && (
                      <Link to={e.alt_link} className="text-sm font-medium text-brand-700 hover:underline">
                        {e.alt_label} →
                      </Link>
                    )}
                    {e.employee && e.fix_link !== `/employees/${e.employee.id}` && (
                      <Link to={`/employees/${e.employee.id}`} className="inline-flex items-center gap-1 text-sm text-ink-muted hover:underline">
                        <UserRound className="h-3.5 w-3.5" /> Employee profile
                      </Link>
                    )}
                  </div>
                )}
              </div>
              {e.status === 'open' && editable && (
                <div className="flex shrink-0 gap-2">
                  <Button size="sm" variant="outline" icon={<RefreshCw className="h-3.5 w-3.5" />} loading={recheck.isPending && recheck.variables === e.id} onClick={() => recheck.mutate(e.id)}>
                    Re-check
                  </Button>
                  {e.severity === 'blocking' && (
                    <Button size="sm" variant="ghost" onClick={() => setHoldFor(e.id)}>
                      Hold salary
                    </Button>
                  )}
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
      <ConfirmDialog
        open={!!holdFor}
        onClose={() => setHoldFor(null)}
        title="Hold this employee's salary?"
        message="The employee is excluded from payslips and the bank file for this run. Release later via a correction / off-cycle run."
        requireReason
        tone="danger"
        confirmLabel="Hold salary"
        loading={hold.isPending}
        onConfirm={(reason) => holdFor && hold.mutate({ exId: holdFor, reason: reason ?? '' }, { onSuccess: () => setHoldFor(null) })}
      />
    </QueryState>
  );
}

/* ---------------- Outputs ---------------- */

function OutputsTab({ run, onDisburse }: { run: PayrollRun; onDisburse: () => void }) {
  const { can } = usePermissions();
  const nav = useNavigate();
  const locked = ['locked', 'disbursed'].includes(run.status);
  const payslipsStep = useRunStep(run.id, 'payslips');
  const bank = useBankFile(run.id);
  const slips = useRunPayslips(run.id, locked && !!run.outputs.payslips_generated_at && can(RUN_PERMS));
  const [bankResult, setBankResult] = useState<BankFileResult | null>(null);
  const [reg, setReg] = useState<{ type: string; report?: TableReport; error?: string } | null>(null);

  const openRegister = async (type: string) => {
    setReg({ type });
    try {
      setReg({ type, report: await fetchRegister(run.id, type) });
    } catch (e) {
      setReg({ type, error: apiErrorMessage(e) });
    }
  };

  if (!locked)
    return (
      <Card>
        <EmptyState icon={Lock} title="Outputs come from the locked run" description="Payslips, bank file and statutory registers are generated only after approval and lock, so they always reconcile." />
      </Card>
    );

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader
          title="Payslips"
          subtitle={run.outputs.payslips_generated_at ? `Generated ${formatDateTime(run.outputs.payslips_generated_at)} · employees notified` : 'Not generated yet'}
          actions={
            !run.outputs.payslips_generated_at && can(['payroll.run', 'payroll.approve']) ? (
              <Button size="sm" icon={<FileText className="h-3.5 w-3.5" />} loading={payslipsStep.isPending} onClick={() => payslipsStep.mutate(undefined)}>
                Generate payslips
              </Button>
            ) : undefined
          }
        />
        {slips.data && (
          <div className="max-h-72 overflow-y-auto rounded-lg border border-slate-100">
            <table className="w-full text-sm">
              <tbody className="divide-y divide-slate-100">
                {slips.data.map((s) => (
                  <tr key={s.id} className="cursor-pointer hover:bg-slate-50" onClick={() => nav(`/payroll/payslips/${s.id}`)}>
                    <td className="px-3 py-2">{s.employee.name}</td>
                    <td className="px-3 py-2">
                      <PayStatus status={s.status} />
                    </td>
                    <td className="px-3 py-2 text-right">
                      <Money value={s.net} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card>
        <CardHeader
          title="Bank disbursement file"
          subtitle={run.outputs.bank_file_generated_at ? `Generated ${formatDateTime(run.outputs.bank_file_generated_at)} · ${run.outputs.bank_excluded} excluded` : 'Not generated yet'}
          actions={
            can(['payroll.run', 'payroll.approve', 'payroll.disburse']) ? (
              <Button size="sm" variant={run.outputs.bank_file_generated_at ? 'outline' : 'primary'} icon={<FileSpreadsheet className="h-3.5 w-3.5" />} loading={bank.isPending} onClick={() => bank.mutate(undefined, { onSuccess: setBankResult })}>
                {run.outputs.bank_file_generated_at ? 'Regenerate' : 'Generate bank file'}
              </Button>
            ) : undefined
          }
        />
        {bankResult ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
              <span>
                {bankResult.included} credits · <Money value={bankResult.total} strong />
              </span>
              <Button size="sm" variant="outline" icon={<Download className="h-3.5 w-3.5" />} onClick={() => downloadText(bankResult.filename, bankResult.content, bankResult.mime)}>
                Download CSV
              </Button>
            </div>
            {bankResult.excluded.length > 0 && (
              <Alert tone="amber" title={`${bankResult.excluded.length} employee(s) excluded`}>
                <ul className="mt-1 space-y-1">
                  {bankResult.excluded.map((x) => (
                    <li key={x.employee.id}>
                      <Link to={`/employees/${x.employee.id}`} className="font-medium underline">
                        {x.employee.name}
                      </Link>{' '}
                      — {x.reason}
                    </li>
                  ))}
                </ul>
              </Alert>
            )}
            <p className="text-xs text-ink-muted">Account numbers are tokenised in the file; the bank integration resolves tokens. File generation is audited.</p>
          </div>
        ) : (
          <p className="text-sm text-ink-muted">Generate to download the NEFT/ACH-format CSV and see employees excluded for missing or unverified bank details.</p>
        )}
      </Card>

      <Card>
        <CardHeader title="Statutory registers" subtitle="PF / ESI / PT / TDS from this locked run" />
        <div className="flex flex-wrap gap-2">
          {['pf', 'esi', 'pt', 'tds'].map((t) => (
            <Button key={t} variant="outline" size="sm" onClick={() => openRegister(t)}>
              {t.toUpperCase()} register
            </Button>
          ))}
        </div>
        {run.outputs.registers_generated_at && <p className="mt-3 text-xs text-ink-muted">First exported {formatDateTime(run.outputs.registers_generated_at)}</p>}
      </Card>

      <Card>
        <CardHeader title="Disbursement" subtitle={run.status === 'disbursed' ? 'Completed' : 'Pending'} />
        {run.status === 'disbursed' ? (
          <DescriptionList
            cols={2}
            items={[
              { label: 'UTR / reference', value: <span className="font-mono">{run.payment_reference}</span> },
              { label: 'Payment date', value: formatDate(run.payment_date) },
              { label: 'Marked by', value: run.disbursed_by?.name },
              { label: 'Approved by', value: run.checker?.name },
            ]}
          />
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-ink-muted">After the bank processes the file, record the UTR / batch reference to mark salaries credited and notify employees.</p>
            {can('payroll.disburse') && (
              <Gate reason={!run.outputs.payslips_generated_at || !run.outputs.bank_file_generated_at ? 'Generate payslips and the bank file first.' : null}>
                <Button variant="success" icon={<Banknote className="h-4 w-4" />} disabled={!run.outputs.payslips_generated_at || !run.outputs.bank_file_generated_at} onClick={onDisburse}>
                  Record disbursement
                </Button>
              </Gate>
            )}
          </div>
        )}
      </Card>

      <Modal open={!!reg} onClose={() => setReg(null)} title={reg?.report?.title ?? `${reg?.type.toUpperCase()} register`} description={reg?.report?.subtitle} size="xl" footer={<CsvButton report={reg?.report} />}>
        {reg?.error ? <Alert tone="red">{reg.error}</Alert> : reg?.report ? <ReportTable report={reg.report} maxHeight="60vh" /> : <p className="text-sm text-ink-muted">Loading…</p>}
      </Modal>
    </div>
  );
}

/* ---------------- Disburse ---------------- */

function DisburseModal({ run, open, onClose }: { run: PayrollRun; open: boolean; onClose: () => void }) {
  const disburse = useRunStep(run.id, 'disburse');
  const [refNo, setRefNo] = useState('');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [ack, setAck] = useState(false);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Disburse ${run.run_no}`}
      description="Confirms salaries were credited by the bank. Employees are notified. This cannot be undone."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="success" loading={disburse.isPending} disabled={refNo.trim().length < 6 || !date || !ack} onClick={() => disburse.mutate({ payment_reference: refNo.trim(), payment_date: date }, { onSuccess: onClose })}>
            Mark disbursed
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <DescriptionList
          cols={2}
          items={[
            { label: 'Net pay', value: <Money value={run.totals?.net_payable_delta ?? run.totals?.net} strong /> },
            { label: 'Excluded from bank file', value: run.outputs.bank_excluded },
            { label: 'Approved by', value: `${run.checker?.name ?? '—'} · ${formatDateTime(run.approved_at)}` },
            { label: 'Locked by', value: `${run.locked_by?.name ?? '—'} · ${formatDateTime(run.locked_at)}` },
          ]}
        />
        <FormGrid>
          <Field label="UTR / payment reference" required hint="Bank batch or UTR number">
            <Input value={refNo} onChange={(e) => setRefNo(e.target.value)} placeholder="e.g. HDFCN26335512345" />
          </Field>
          <Field label="Payment date" required>
            <Input type="date" value={date} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </FormGrid>
        <Checkbox checked={ack} onChange={(e) => setAck(e.target.checked)} label="I confirm the bank has processed this file." />
      </div>
    </Modal>
  );
}

/* ---------------- Correction ---------------- */

interface AdjRow {
  employee_id: string;
  type: 'earning' | 'deduction';
  name: string;
  amount: string;
}

function CorrectionModal({ run, onClose }: { run: PayrollRun; onClose: () => void }) {
  const nav = useNavigate();
  const reg = useRunRegister(run.id, { page_size: 200 });
  const create = useCreateCorrection(run.id);
  const [type, setType] = useState<'arrears' | 'off_cycle'>('arrears');
  const [selected, setSelected] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [q, setQ] = useState('');
  const [adj, setAdj] = useState<AdjRow[]>([]);
  const emps = useMemo(() => (reg.data?.items ?? []).filter((r) => !q || r.employee.name.toLowerCase().includes(q.toLowerCase())), [reg.data, q]);
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const adjValid = adj.every((a) => a.employee_id && a.name.trim() && moneyStr.safeParse(a.amount).success);
  const canSubmit = selected.length > 0 && reason.trim().length >= 5 && adjValid && (type === 'arrears' || adj.length > 0);
  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={`Correction for ${run.run_no}`}
      description="The locked run stays untouched. A new run computes the difference; original payslips are marked superseded and amounts already paid are reconciled, not double-paid."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!canSubmit}
            loading={create.isPending}
            onClick={() =>
              create.mutate(
                { run_type: type, employee_ids: selected, reason: reason.trim(), adjustments: adj.map((a) => ({ ...a, name: a.name.trim() })) },
                { onSuccess: (r) => nav(`/payroll/runs/${r.id}`), onError: (e) => handleFormError(e) },
              )
            }
          >
            Create correction run
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FormGrid>
          <Field label="Correction type" required>
            <Select
              value={type}
              onChange={(e) => setType(e.target.value as 'arrears' | 'off_cycle')}
              options={[
                { value: 'arrears', label: 'Arrears / recompute (current salary vs paid)' },
                { value: 'off_cycle', label: 'Off-cycle payment (adjustments only)' },
              ]}
            />
          </Field>
          <Field label="Reason" required>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Retro promotion effective 01-Oct" />
          </Field>
        </FormGrid>
        <Field label={`Employees (${selected.length} selected)`} required>
          <SearchInput value={q} onChange={setQ} placeholder="Filter employees" />
          <div className="mt-2 max-h-48 space-y-1 overflow-y-auto rounded-lg border border-slate-200 p-2">
            {reg.isLoading && <p className="text-sm text-ink-muted">Loading…</p>}
            {emps.map((r) => (
              <Checkbox key={r.employee.id} checked={selected.includes(r.employee.id)} onChange={() => toggle(r.employee.id)} label={`${r.employee.name} · ${r.employee.employee_code} · net ₹${r.net}`} className="flex w-full" />
            ))}
          </div>
        </Field>
        <div>
          <div className="mb-2 flex items-center justify-between">
            <p className="text-xs font-medium text-ink-soft">Adjustment lines {type === 'off_cycle' && <span className="text-red-500">*</span>}</p>
            <Button size="sm" variant="ghost" disabled={!selected.length} onClick={() => setAdj((a) => [...a, { employee_id: selected[0]!, type: 'earning', name: type === 'arrears' ? 'Arrears' : 'Off-cycle payment', amount: '' }])}>
              + Add line
            </Button>
          </div>
          {adj.map((a, i) => (
            <div key={i} className="mb-2 grid grid-cols-1 gap-2 sm:grid-cols-[1.4fr_1fr_1.2fr_1fr_auto]">
              <Select aria-label="Employee" value={a.employee_id} onChange={(e) => setAdj((x) => x.map((y, j) => (j === i ? { ...y, employee_id: e.target.value } : y)))} options={selected.map((id) => ({ value: id, label: reg.data?.items.find((r) => r.employee.id === id)?.employee.name ?? id }))} />
              <Select aria-label="Type" value={a.type} onChange={(e) => setAdj((x) => x.map((y, j) => (j === i ? { ...y, type: e.target.value as AdjRow['type'] } : y)))} options={[{ value: 'earning', label: 'Earning' }, { value: 'deduction', label: 'Recovery' }]} />
              <Input aria-label="Description" value={a.name} onChange={(e) => setAdj((x) => x.map((y, j) => (j === i ? { ...y, name: e.target.value } : y)))} />
              <MoneyInput aria-label="Amount" value={a.amount} invalid={!!a.amount && !moneyStr.safeParse(a.amount).success} onChange={(e) => setAdj((x) => x.map((y, j) => (j === i ? { ...y, amount: e.target.value } : y)))} />
              <Button variant="ghost" size="sm" onClick={() => setAdj((x) => x.filter((_, j) => j !== i))} aria-label="Remove line">
                ✕
              </Button>
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
}
