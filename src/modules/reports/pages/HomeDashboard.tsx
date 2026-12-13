import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useIsFetching, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlarmClock,
  BadgeCheck,
  Banknote,
  CalendarCheck2,
  CalendarClock,
  ClipboardList,
  Clock,
  FileWarning,
  Gauge,
  HeartPulse,
  Hourglass,
  Landmark,
  LogIn,
  Receipt,
  RefreshCw,
  Settings2,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  UserMinus,
  UserPlus,
  Users,
  UserX,
  Wallet,
} from 'lucide-react';
import { Alert, Badge, Button, Card, Checkbox, EmptyState, ErrorState, FilterBar, Modal, PageHeader, ProgressBar, Select, Skeleton, StatusBadge } from '@/components/ui';
import { useAuth, usePermissions } from '@/auth/store';
import { pathAvailable } from '@/auth/modules';
import { TodayInCompany } from '@/modules/company/components/TodayInCompany';
import { env } from '@/config/env';
import type { RoleCode } from '@/auth/rbac';
import { toOptions, useDepartments, useFacilities } from '@/api/lookups';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { cn, formatDate, formatDateTime, formatMoney, formatTime } from '@/lib/utils';
import { BirthdaysWidget } from '@/modules/ess/components/BirthdaysWidget';
import { QuickActions } from '@/modules/ess/components/QuickActions';
import { useDashboard, useDashboards, useSaveDashboardPrefs, useWidget } from '../api';
import type {
  CredentialReminderData,
  DashboardDef,
  DashboardFilters,
  DashboardId,
  KpiData,
  LeaveBalanceData,
  NextShiftsData,
  PayslipData,
  PendingRequestsData,
  Period,
  SeriesData,
  TableData,
  TodayShiftData,
  WidgetEnvelope,
} from '../types';
import { KpiTile, MiniTable, SeriesChart, WidgetBoundary, WidgetFrame } from '../components/Widget';
import type { UseQueryResult } from '@tanstack/react-query';

const ROLE_DASH: Record<RoleCode, DashboardId> = {
  super_admin: 'leadership',
  hr_manager: 'hr',
  hr_executive: 'hr',
  payroll_officer: 'payroll',
  department_head: 'department',
  doctor: 'employee',
  nurse: 'employee',
  technician: 'employee',
  employee: 'employee',
  system_admin: 'leadership',
  finance_approver: 'payroll',
  compliance_officer: 'hr',
  it_agent: 'employee',
  auditor: 'leadership',
};

/** Widget → subscription module, so tiles of unavailable modules are not requested. */
const WIDGET_MODULE: [RegExp, string][] = [
  [/reimbursements/, 'expenses'],
  [/payroll|payslip|variance|statutory|chart_cost_by_dept|overtime_(cost|trend)|ot_budget/, 'payroll'],
  [/compliance|cred/, 'compliance'],
  [/leave(?!rs)/, 'leave'],
  [/recruitment/, 'recruitment'],
  [/coverage|next_shifts/, 'roster'],
  [/overtime|ot_budget|absent|present|live_status|card_today/, 'attendance'],
];
const widgetAvailable = (wid: string, modules?: string[]) => {
  const m = WIDGET_MODULE.find(([rx]) => rx.test(wid))?.[1];
  return !m || !modules || modules.includes(m);
};
const linkTo = (path?: string) => (path && pathAvailable(path.split('?')[0]!, useAuth.getState().user?.modules) ? path : undefined);

const PERIODS: { value: Period; label: string }[] = [
  { value: 'this_month', label: 'This month' },
  { value: 'last_month', label: 'Last month' },
  { value: 'last_3_months', label: 'Last 3 months' },
  { value: 'last_6_months', label: 'Last 6 months' },
  { value: 'last_12_months', label: 'Last 12 months' },
];

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

interface DashProps {
  id: DashboardId;
  f: DashboardFilters;
  show: (wid: string) => boolean;
}

/* Helpers so each widget gets its own query (independent loading/error). */
function Kpi(props: { dash: DashboardId; wid: string; f: DashboardFilters; title: string; icon: Parameters<typeof KpiTile>[0]['icon']; tone?: Parameters<typeof KpiTile>[0]['tone']; to?: string }) {
  const q = useWidget<KpiData>(props.dash, props.wid, props.f);
  return (
    <WidgetBoundary title={props.title}>
      <KpiTile title={props.title} q={q} icon={props.icon} tone={props.tone} to={linkTo(props.to)} />
    </WidgetBoundary>
  );
}

function Chart(props: { dash: DashboardId; wid: string; f: DashboardFilters; title: string; kind: 'line' | 'bar' | 'stacked' | 'donut' | 'hbar'; link?: string; className?: string }) {
  const q = useWidget<SeriesData>(props.dash, props.wid, props.f);
  return (
    <WidgetBoundary title={props.title}>
      <WidgetFrame title={props.title} q={q} link={linkTo(props.link)} className={props.className}>
        {(d) => <SeriesChart data={d} kind={props.kind} title={props.title} />}
      </WidgetFrame>
    </WidgetBoundary>
  );
}

function Table(props: { dash: DashboardId; wid: string; f: DashboardFilters; title: string; className?: string }) {
  const q = useWidget<TableData>(props.dash, props.wid, props.f);
  return (
    <WidgetBoundary title={props.title}>
      <WidgetFrame title={props.title} q={q} link={linkTo(q.data?.data.link)} className={props.className} height="h-40">
        {(d) => <MiniTable data={d} />}
      </WidgetFrame>
    </WidgetBoundary>
  );
}

const Grid = ({ children, cols = 4 }: { children: React.ReactNode; cols?: 2 | 3 | 4 | 5 }) => (
  <div className={cn('grid gap-4 sm:grid-cols-2', cols === 3 && 'lg:grid-cols-3', cols === 4 && 'lg:grid-cols-4', cols === 5 && 'lg:grid-cols-3 xl:grid-cols-5')}>{children}</div>
);

function LeadershipDashboard({ id, f, show }: DashProps) {
  return (
    <div className="space-y-6">
      <Grid cols={5}>
        {show('kpi_headcount') && <Kpi dash={id} wid="kpi_headcount" f={f} title="Headcount" icon={Users} to="/reports/wf_headcount" />}
        {show('kpi_attrition') && <Kpi dash={id} wid="kpi_attrition" f={f} title="Attrition (annualised)" icon={TrendingDown} tone="amber" to="/reports/wf_attrition" />}
        {show('kpi_overtime_cost') && <Kpi dash={id} wid="kpi_overtime_cost" f={f} title="Overtime cost" icon={Clock} tone="purple" to="/reports/att_overtime" />}
        {show('kpi_absenteeism') && <Kpi dash={id} wid="kpi_absenteeism" f={f} title="Absenteeism" icon={UserX} tone="red" to="/reports/att_absenteeism" />}
        {show('kpi_compliance') && <Kpi dash={id} wid="kpi_compliance" f={f} title="Compliance" icon={ShieldCheck} tone="green" to="/compliance" />}
      </Grid>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {show('chart_headcount_trend') && <Chart dash={id} wid="chart_headcount_trend" f={f} title="Headcount trend (12 months)" kind="line" link="/reports/wf_headcount" />}
        {show('chart_payroll_by_dept') && <Chart dash={id} wid="chart_payroll_by_dept" f={f} title="Payroll cost by department (this month)" kind="stacked" link="/reports/pay_cost_by_dept" />}
        {show('chart_overtime_trend') && <Chart dash={id} wid="chart_overtime_trend" f={f} title="Overtime cost trend" kind="line" link="/reports/att_overtime" />}
        {show('chart_absenteeism_by_dept') && <Chart dash={id} wid="chart_absenteeism_by_dept" f={f} title="Absenteeism by department" kind="bar" link="/reports/att_absenteeism" />}
        {show('chart_compliance_status') && <Chart dash={id} wid="chart_compliance_status" f={f} title="Compliance status (employees)" kind="donut" link="/compliance" />}
        {show('table_ot_budget') && <Table dash={id} wid="table_ot_budget" f={f} title="Departments over overtime budget" />}
      </div>
    </div>
  );
}

function HrDashboard({ id, f, show }: DashProps) {
  return (
    <div className="space-y-6">
      <Grid>
        {show('kpi_joiners') && <Kpi dash={id} wid="kpi_joiners" f={f} title="Joiners" icon={UserPlus} tone="green" to="/reports/wf_joiners_leavers" />}
        {show('kpi_leavers') && <Kpi dash={id} wid="kpi_leavers" f={f} title="Leavers" icon={UserMinus} tone="amber" to="/reports/wf_attrition" />}
        {show('kpi_pending_approvals') && <Kpi dash={id} wid="kpi_pending_approvals" f={f} title="Pending approvals" icon={ClipboardList} to="/approvals" />}
        {show('kpi_cred_expiring') && <Kpi dash={id} wid="kpi_cred_expiring" f={f} title="Credentials expiring (30d)" icon={FileWarning} tone="red" to="/compliance/credentials?expiring_within=30" />}
      </Grid>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {show('chart_joiners_leavers') && <Chart dash={id} wid="chart_joiners_leavers" f={f} title="Joiners vs leavers" kind="bar" link="/reports/wf_joiners_leavers" />}
        {show('chart_leave_trend') && <Chart dash={id} wid="chart_leave_trend" f={f} title="Leave applications by type" kind="line" link="/reports/lv_availed" />}
        {show('chart_recruitment_pipeline') && <Chart dash={id} wid="chart_recruitment_pipeline" f={f} title="Recruitment pipeline" kind="hbar" link="/recruitment" />}
        {show('chart_headcount_by_dept') && <Chart dash={id} wid="chart_headcount_by_dept" f={f} title="Headcount by department" kind="bar" link="/reports/wf_headcount" />}
        {show('table_expiring_credentials') && <Table dash={id} wid="table_expiring_credentials" f={f} title="Credentials expiring soon" className="lg:col-span-2" />}
      </div>
    </div>
  );
}

function PayrollDashboard({ id, f, show }: DashProps) {
  const { can } = usePermissions();
  return (
    <div className="space-y-6">
      <Grid>
        {show('kpi_payroll_cost') && <Kpi dash={id} wid="kpi_payroll_cost" f={f} title="Payroll cost (this cycle)" icon={Wallet} to="/reports/pay_cost_by_dept" />}
        {show('kpi_variance') && <Kpi dash={id} wid="kpi_variance" f={f} title="Variance vs last cycle" icon={TrendingUp} tone="amber" to="/reports/pay_variance" />}
        {show('kpi_statutory') && <Kpi dash={id} wid="kpi_statutory" f={f} title="Statutory liabilities" icon={Landmark} tone="purple" to="/reports?category=statutory" />}
        {show('kpi_reimbursements') && can(['reimbursement.review', 'reimbursement.pay']) && <Kpi dash={id} wid="kpi_reimbursements" f={f} title="Pending reimbursements" icon={Receipt} tone="gray" />}
      </Grid>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {show('chart_payroll_trend') && <Chart dash={id} wid="chart_payroll_trend" f={f} title="Gross payroll trend" kind="line" link="/reports/pay_variance" />}
        {show('chart_statutory') && <Chart dash={id} wid="chart_statutory" f={f} title="Statutory liabilities (this cycle)" kind="bar" link="/reports?category=statutory" />}
        {show('chart_cost_by_dept') && <Chart dash={id} wid="chart_cost_by_dept" f={f} title="Cost by department" kind="stacked" link="/reports/pay_cost_by_dept" />}
        {show('table_variance') && <Table dash={id} wid="table_variance" f={f} title="Variance by department" />}
      </div>
    </div>
  );
}

function DepartmentDashboard({ id, f, show }: DashProps) {
  return (
    <div className="space-y-6">
      <Grid>
        {show('kpi_present') && <Kpi dash={id} wid="kpi_present" f={f} title="Present now" icon={Activity} tone="green" to="/attendance" />}
        {show('kpi_absent') && <Kpi dash={id} wid="kpi_absent" f={f} title="Absent today" icon={UserX} tone="red" to="/attendance" />}
        {show('kpi_on_leave') && <Kpi dash={id} wid="kpi_on_leave" f={f} title="On leave today" icon={CalendarClock} tone="purple" to="/leave" />}
        {show('kpi_coverage') && <Kpi dash={id} wid="kpi_coverage" f={f} title="Coverage vs required" icon={Gauge} to="/roster" />}
      </Grid>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {show('chart_coverage') && <Chart dash={id} wid="chart_coverage" f={f} title="Coverage by shift (today)" kind="bar" link="/reports/ros_coverage_gaps" />}
        {show('chart_dept_overtime') && <Chart dash={id} wid="chart_dept_overtime" f={f} title="Team overtime hours" kind="line" link="/reports/att_overtime" />}
        {show('table_live_status') && <Table dash={id} wid="table_live_status" f={f} title="Live team status" />}
        {show('table_team_leave') && <Table dash={id} wid="table_team_leave" f={f} title="Team leave calendar (next 14 days)" />}
      </div>
    </div>
  );
}

/* ---------------- Employee (doctor / nurse / technician / staff) ---------------- */

function CardShell<T>({ title, q, icon: Icon, link, linkLabel, children }: { title: string; q: UseQueryResult<WidgetEnvelope<T>>; icon: typeof Clock; link?: string; linkLabel?: string; children: (d: T) => React.ReactNode }) {
  return (
    <WidgetBoundary title={title}>
      <Card className="flex h-full flex-col">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
            <Icon className="h-4 w-4 text-brand-600" aria-hidden /> {title}
          </h3>
          {link && (
            <Link to={link} className="text-xs font-medium text-brand-700 hover:underline">
              {linkLabel ?? 'View all'}
            </Link>
          )}
        </div>
        <div className="flex-1">{q.isLoading ? <Skeleton className="h-24 w-full" /> : apiErrorCode(q.error) === 'NOT_FOUND' ? <EmptyState title="Nothing here yet" description={apiErrorMessage(q.error)} /> : q.error ? <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} /> : q.data ? children(q.data.data) : null}</div>
      </Card>
    </WidgetBoundary>
  );
}

function EmployeeDashboard({ id, f, show }: DashProps) {
  const today = useWidget<TodayShiftData>(id, 'card_today', f, show('card_today'));
  const leave = useWidget<LeaveBalanceData>(id, 'card_leave_balance', f, show('card_leave_balance'));
  const next = useWidget<NextShiftsData>(id, 'card_next_shifts', f, show('card_next_shifts'));
  const pay = useWidget<PayslipData>(id, 'card_payslip', f, show('card_payslip'));
  const creds = useWidget<CredentialReminderData>(id, 'card_credentials', f, show('card_credentials'));
  const reqs = useWidget<PendingRequestsData>(id, 'card_requests', f, show('card_requests'));
  const punchLabel: Record<TodayShiftData['punch']['status'], string> = { not_yet_in: 'Not yet punched in', checked_in: 'Checked in', checked_out: 'Checked out', on_leave: 'On leave today', weekly_off: 'Weekly off' };
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {show('card_today') && (
          <div className="lg:col-span-2">
            <CardShell title="Today" q={today} icon={AlarmClock} link="/me/attendance" linkLabel="My attendance">
              {(d) => (
                <div className="space-y-3">
                  {d.blocked && (
                    <Alert tone="red" title="Blocked from clinical duty">
                      {d.blocked} <Link to="/me/credentials" className="font-medium underline">Renew now</Link>
                    </Alert>
                  )}
                  {d.shift ? (
                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <div>
                        <p className="text-2xl font-semibold text-ink">
                          {d.shift.name} · {d.shift.start}–{d.shift.end}
                        </p>
                        <p className="text-sm text-ink-muted">
                          {d.shift.department} · {d.shift.location}
                        </p>
                      </div>
                      <div className="text-right">
                        <StatusBadge status={d.punch.status} label={punchLabel[d.punch.status]} />
                        {d.punch.in_at && <p className="mt-1 text-xs text-ink-muted">In at {formatTime(d.punch.in_at)}</p>}
                        {d.punch.status === 'not_yet_in' && (
                          <Link to="/me/attendance" className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700">
                            <LogIn className="h-4 w-4" aria-hidden /> Punch in
                          </Link>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between">
                      <p className="text-lg font-medium text-ink">No shift today</p>
                      <StatusBadge status={d.punch.status} label={punchLabel[d.punch.status]} />
                    </div>
                  )}
                </div>
              )}
            </CardShell>
          </div>
        )}
        {show('card_payslip') && (
          <CardShell title="Latest payslip" q={pay} icon={Banknote} link="/me/payslips" linkLabel="All payslips">
            {(d) => (
              <div>
                <p className="text-xs text-ink-muted">{d.period}</p>
                <p className="mt-1 text-2xl font-semibold text-ink">{formatMoney(d.net_pay)}</p>
                <p className="text-xs text-ink-muted">
                  Net pay · gross {formatMoney(d.gross)} · paid {formatDate(d.paid_on)}
                </p>
              </div>
            )}
          </CardShell>
        )}
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
        {show('card_leave_balance') && (
          <CardShell title="Leave balance" q={leave} icon={CalendarCheck2} link="/me/leave" linkLabel="Apply leave">
            {(d) => (
              <ul className="space-y-3">
                {d.balances.map((b) => (
                  <li key={b.type}>
                    <div className="mb-1 flex justify-between text-sm">
                      <span className="text-ink-soft">{b.type}</span>
                      <span className="font-medium text-ink">
                        {b.available} <span className="text-xs font-normal text-ink-muted">/ {b.total}</span>
                      </span>
                    </div>
                    <ProgressBar value={b.available} max={b.total} label={`${b.type} available`} />
                  </li>
                ))}
              </ul>
            )}
          </CardShell>
        )}
        {show('card_next_shifts') && (
          <CardShell title="Next shifts" q={next} icon={CalendarClock} link="/me/roster" linkLabel="My roster">
            {(d) =>
              d.shifts.length ? (
                <ul className="divide-y divide-slate-100">
                  {d.shifts.map((s) => (
                    <li key={s.date} className="flex justify-between py-2 text-sm">
                      <span className="text-ink">{formatDate(s.date, 'ddd, DD MMM')}</span>
                      <span className="text-ink-soft">
                        {s.name} {s.start}–{s.end}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState title="No upcoming shifts" description="Your roster for the next two weeks isn't published yet." />
              )
            }
          </CardShell>
        )}
        {show('card_credentials') && (
          <CardShell title="Credential reminders" q={creds} icon={BadgeCheck} link="/me/credentials" linkLabel="My credentials">
            {(d) =>
              d.items.length ? (
                <ul className="space-y-2">
                  {d.items.slice(0, 4).map((c) => (
                    <li key={c.id} className="flex items-center justify-between gap-2 text-sm">
                      <div className="min-w-0">
                        <p className="truncate text-ink">{c.label}</p>
                        <p className="text-xs text-ink-muted">
                          {c.days === null ? '—' : c.days < 0 ? `Expired ${-c.days} day(s) ago` : `Expires in ${c.days} day(s)`} · {formatDate(c.expiry_date)}
                        </p>
                      </div>
                      <StatusBadge status={c.status} label={c.status === 'captured' ? 'Pending verification' : c.status === 'restricted' ? 'Restricted' : undefined} />
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="flex items-center gap-2 text-sm text-emerald-700">
                  <HeartPulse className="h-4 w-4" aria-hidden /> All credentials valid
                </div>
              )
            }
          </CardShell>
        )}
        {show('card_requests') && (
          <CardShell title="My pending requests" q={reqs} icon={Hourglass} link="/me/requests" linkLabel="All requests">
            {(d) =>
              d.items.length ? (
                <ul className="divide-y divide-slate-100">
                  {d.items.slice(0, 5).map((r) => (
                    <li key={r.id} className="py-2">
                      <Link to={r.link} className="flex items-center justify-between gap-2 text-sm hover:underline">
                        <span className="min-w-0 truncate text-ink">{r.title}</span>
                        <Badge tone={r.status === 'awaiting you' ? 'amber' : 'blue'}>{r.status}</Badge>
                      </Link>
                      <p className="text-xs capitalize text-ink-muted">{r.kind}</p>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState title="Nothing pending" description="Your requests and approvals are all up to date." />
              )
            }
          </CardShell>
        )}
        <WidgetBoundary title="Quick actions">
          <QuickActions />
        </WidgetBoundary>
        <WidgetBoundary title="Birthdays">
          <BirthdaysWidget />
        </WidgetBoundary>
      </div>
    </div>
  );
}

function CustomizeModal({ def, open, onClose }: { def: DashboardDef; open: boolean; onClose: () => void }) {
  const save = useSaveDashboardPrefs(def.id);
  const [hidden, setHidden] = useState<string[]>(def.hidden);
  const [period, setPeriod] = useState<Period>(def.default_period);
  useEffect(() => {
    if (open) {
      setHidden(def.hidden);
      setPeriod(def.default_period);
    }
  }, [open, def]);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Customise dashboard"
      description="Hide tiles you don't need. Tiles marked mandatory are set by your administrator."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={() => save.mutate({ hidden, default_period: period }, { onSuccess: onClose })}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {def.id !== 'employee' && (
          <label className="block text-xs font-medium text-ink-soft">
            Default period
            <Select className="mt-1" value={period} onChange={(e) => setPeriod(e.target.value as Period)} options={PERIODS} />
          </label>
        )}
        <ul className="space-y-2">
          {def.widgets.filter((w) => widgetAvailable(w.id, useAuth.getState().user?.modules)).map((w) => (
            <li key={w.id} className="flex items-center justify-between">
              <Checkbox
                label={w.title}
                checked={!hidden.includes(w.id)}
                disabled={w.mandatory}
                onChange={(e) => setHidden(e.target.checked ? hidden.filter((x) => x !== w.id) : [...hidden, w.id])}
              />
              {w.mandatory && <Badge tone="gray">Mandatory</Badge>}
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}

/** App landing page for every role: renders the dashboard for the active role. */
export function HomeDashboardPage() {
  const { user } = usePermissions();
  const qc = useQueryClient();
  const list = useDashboards();
  const [chosen, setChosen] = useState<DashboardId | null>(null);
  const roleDefault = user ? ROLE_DASH[user.active_role] : 'employee';
  useEffect(() => setChosen(null), [user?.active_role]);
  const available = list.data?.map((d) => d.id) ?? [];
  const id: DashboardId | undefined = list.data ? (chosen && available.includes(chosen) ? chosen : available.includes(roleDefault) ? roleDefault : available[0]) : undefined;
  const def = useDashboard(id);
  const facilities = useFacilities();
  const [period, setPeriod] = useState<Period | null>(null);
  const [facility, setFacility] = useState('');
  const [department, setDepartment] = useState('');
  const departments = useDepartments(facility || undefined);
  const [customize, setCustomize] = useState(false);

  useEffect(() => {
    setPeriod(null);
    setFacility('');
    setDepartment('');
  }, [id]);

  const filters: DashboardFilters = useMemo(
    () => ({ period: period ?? def.data?.default_period ?? 'last_6_months', facility: facility || undefined, department: def.data?.locked_department ?? (department || undefined) }),
    [period, facility, department, def.data],
  );

  // "Data as of" = oldest timestamp among loaded widgets (never present stale as live).
  const fetching = useIsFetching({ queryKey: ['reporting', 'widget', id] });
  const asOf = useMemo(() => {
    const entries = qc.getQueriesData<WidgetEnvelope<unknown>>({ queryKey: ['reporting', 'widget', id] });
    const ts = entries.map(([, d]) => d?.as_of).filter((x): x is string => !!x);
    return ts.length ? ts.sort()[0] : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qc, id, fetching, filters]);

  const refreshAll = () => qc.invalidateQueries({ queryKey: ['reporting', 'widget', id] });
  const first = user?.name.split(' ')[0] ?? '';
  const show = (wid: string) => !def.data?.hidden.includes(wid) && widgetAvailable(wid, user?.modules);
  const deptName = departments.data?.find((d) => d.id === filters.department)?.name;
  const facName = facilities.data?.find((x) => x.id === filters.facility)?.name;

  if (list.error) return <Card><ErrorState message={apiErrorMessage(list.error)} onRetry={() => list.refetch()} /></Card>;

  return (
    <div>
      <PageHeader
        title={`${greeting()}${first ? `, ${first}` : ''}`}
        subtitle={def.data ? def.data.description : 'Loading your dashboard…'}
        actions={
          <>
            {available.length > 1 && (
              <Select aria-label="Dashboard" className="w-52" value={id ?? ''} onChange={(e) => setChosen(e.target.value as DashboardId)} options={(list.data ?? []).map((d) => ({ value: d.id, label: d.name }))} />
            )}
            <Button variant="outline" icon={<Settings2 className="h-4 w-4" />} onClick={() => setCustomize(true)} disabled={!def.data}>
              Customise
            </Button>
            <Button variant="outline" icon={<RefreshCw className={cn('h-4 w-4', fetching > 0 && 'animate-spin')} />} onClick={refreshAll} aria-label="Refresh all widgets">
              Refresh
            </Button>
          </>
        }
      />
      {!env.useMockApi && <TodayInCompany className="mb-6" />}
      {id && id !== 'employee' && (
        <FilterBar className="items-center">
          <Select aria-label="Period" value={filters.period} onChange={(e) => setPeriod(e.target.value as Period)} options={PERIODS} />
          {!def.data?.locked_department && (
            <>
              <Select aria-label="Facility" value={facility} onChange={(e) => (setFacility(e.target.value), setDepartment(''))} options={toOptions(facilities.data)} placeholder="All facilities" />
              <Select aria-label="Department" value={department} onChange={(e) => setDepartment(e.target.value)} options={toOptions(departments.data)} placeholder="All departments" />
            </>
          )}
        </FilterBar>
      )}
      {id && (
        <div className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-muted" role="status">
          <span>
            <span className="font-medium text-ink-soft">Scope:</span>{' '}
            {id === 'employee' ? 'Your own records' : [facName ?? (user?.data_scope === 'facility' ? user?.facility : 'All facilities'), def.data?.locked_department ? user?.department : deptName ?? 'All departments', PERIODS.find((p) => p.value === filters.period)?.label].join(' · ')}
          </span>
          <span>
            <span className="font-medium text-ink-soft">Data as of:</span> {asOf ? formatDateTime(asOf) : '—'}
          </span>
        </div>
      )}
      {!id || def.isLoading ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className={i < 4 ? 'h-24' : 'h-64'} />
          ))}
        </div>
      ) : def.error ? (
        <Card>
          <ErrorState message={apiErrorMessage(def.error)} onRetry={() => def.refetch()} />
        </Card>
      ) : id === 'leadership' ? (
        <LeadershipDashboard id={id} f={filters} show={show} />
      ) : id === 'hr' ? (
        <HrDashboard id={id} f={filters} show={show} />
      ) : id === 'payroll' ? (
        <PayrollDashboard id={id} f={filters} show={show} />
      ) : id === 'department' ? (
        <DepartmentDashboard id={id} f={filters} show={show} />
      ) : (
        <EmployeeDashboard id={id} f={filters} show={show} />
      )}
      {id && id !== 'employee' && (
        <div className="mt-6 grid gap-4 md:grid-cols-2">
          <WidgetBoundary title="Quick actions">
            <QuickActions />
          </WidgetBoundary>
          <WidgetBoundary title="Birthdays">
            <BirthdaysWidget />
          </WidgetBoundary>
        </div>
      )}
      {def.data && <CustomizeModal def={def.data} open={customize} onClose={() => setCustomize(false)} />}
    </div>
  );
}
