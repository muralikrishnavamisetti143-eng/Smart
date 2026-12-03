import { forwardRef, type InputHTMLAttributes, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { z } from 'zod';
import { toast } from 'sonner';
import type { AxiosError } from 'axios';
import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';
import { AlertTriangle, Download } from 'lucide-react';
import { Avatar, Badge, Button, Card, EmptyState, ErrorState, Input, Skeleton, StatusBadge, type Tone } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { cn, downloadText, formatMoney, toCsv } from '@/lib/utils';
import type { ApiErrorBody } from '@/types/common';
import type { BreakupLine, TableReport } from '../types';

/* ---------------- Status ---------------- */

const META: Record<string, [string, Tone]> = {
  // runs
  draft: ['Draft', 'gray'],
  computing: ['Computing', 'blue'],
  compute_failed: ['Compute failed', 'red'],
  review: ['In review', 'amber'],
  approved: ['Approved', 'green'],
  locked: ['Locked', 'purple'],
  disbursed: ['Disbursed', 'green'],
  // claims
  submitted: ['Awaiting manager', 'amber'],
  manager_approved: ['Finance review', 'amber'],
  clarification: ['Clarification needed', 'amber'],
  partially_approved: ['Partially approved', 'teal'],
  paid: ['Paid', 'green'],
  rejected: ['Rejected', 'red'],
  cancelled: ['Withdrawn', 'gray'],
  // travel
  expenses_submitted: ['Settlement pending', 'amber'],
  settled: ['Settled', 'green'],
  // bank
  pending_verification: ['Pending verification', 'amber'],
  verified: ['Verified', 'green'],
  missing: ['Missing', 'red'],
  // loans
  requested: ['Awaiting approval', 'amber'],
  active: ['Active', 'blue'],
  paused: ['Paused', 'amber'],
  closed: ['Closed', 'gray'],
  foreclosed: ['Foreclosed', 'gray'],
  recovered: ['Recovered', 'green'],
  due: ['Due', 'blue'],
  skipped: ['Skipped', 'gray'],
  waived: ['Waived', 'gray'],
  // allowance / fnf / misc
  open: ['Open', 'gray'],
  calculated: ['Calculated', 'blue'],
  computed: ['Computed', 'blue'],
  not_started: ['Not started', 'gray'],
  superseded: ['Superseded', 'gray'],
  scheduled: ['Scheduled', 'blue'],
  published: ['Published', 'green'],
  resolved: ['Resolved', 'green'],
  held: ['Salary held', 'amber'],
  projected: ['Projected', 'blue'],
  available: ['Available', 'green'],
};

export function PayStatus({ status, kind }: { status?: string | null; kind?: 'exception' | 'travel' | 'claim' }) {
  if (!status) return <StatusBadge status={null} />;
  if (kind === 'exception' && status === 'open') return <StatusBadge status="open" label="Open" tone="red" />;
  if (kind === 'travel' && status === 'submitted') return <StatusBadge status="submitted" label="Awaiting approval" tone="amber" />;
  if (kind === 'travel' && status === 'approved') return <StatusBadge status="approved" label="Approved — record actuals" tone="blue" />;
  if (kind === 'claim' && status === 'approved') return <StatusBadge status="approved" label="Approved — to pay" tone="green" />;
  const m = META[status];
  return <StatusBadge status={status} label={m?.[0]} tone={m?.[1]} />;
}

/* ---------------- Money ---------------- */

export function Money({ value, className, strong }: { value?: string | null; className?: string; strong?: boolean }) {
  return <span className={cn('tabular-nums', strong && 'font-semibold text-ink', className)}>{formatMoney(value)}</span>;
}

export const moneyStr = z.string().trim().regex(/^\d+(\.\d{1,2})?$/, 'Enter an amount like 1250.00');
export const optionalMoney = z.union([z.literal(''), moneyStr]).optional();

export const MoneyInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }>(function MoneyInput({ className, ...rest }, ref) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-ink-muted">₹</span>
      <Input ref={ref} inputMode="decimal" autoComplete="off" placeholder="0.00" className={cn('pl-7 tabular-nums', className)} {...rest} />
    </div>
  );
});

export function PlaceholderNote({ children = 'Confirm with HR/Finance', className }: { children?: ReactNode; className?: string }) {
  return (
    <Badge tone="amber" icon={<AlertTriangle className="h-3 w-3" aria-hidden />} className={className}>
      {children}
    </Badge>
  );
}

/* ---------------- People ---------------- */

export function EmployeeCell({ employee, sub }: { employee?: { id?: string; name: string; employee_code?: string; department?: string } | null; sub?: ReactNode }) {
  if (!employee) return <span className="text-ink-muted">—</span>;
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <Avatar name={employee.name} size="sm" />
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-ink">{employee.name}</p>
        <p className="truncate text-xs text-ink-muted">{sub ?? [employee.employee_code, employee.department].filter(Boolean).join(' · ')}</p>
      </div>
    </div>
  );
}

/* ---------------- States ---------------- */

export function LoadingBlock({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-3">
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-16 w-full" />
      ))}
    </div>
  );
}

export function QueryState({ isLoading, error, onRetry, children, rows }: { isLoading: boolean; error: unknown; onRetry?: () => void; children: ReactNode; rows?: number }) {
  if (isLoading) return <LoadingBlock rows={rows} />;
  if (error)
    return (
      <Card>
        <ErrorState message={apiErrorMessage(error)} onRetry={onRetry} />
      </Card>
    );
  return <>{children}</>;
}

/** Toast the API error and map field errors into react-hook-form. */
export function handleFormError<T extends FieldValues>(err: unknown, setError?: UseFormSetError<T>) {
  toast.error(apiErrorMessage(err));
  const fe = (err as AxiosError<ApiErrorBody>)?.response?.data?.error?.field_errors;
  if (fe && setError) Object.entries(fe).forEach(([k, v]) => setError(k as Path<T>, { type: 'server', message: v }));
}

export function fieldErrors(err: unknown): Record<string, string> {
  return (err as AxiosError<ApiErrorBody>)?.response?.data?.error?.field_errors ?? {};
}

/* ---------------- Breakup ---------------- */

export function BreakupTable({
  earnings,
  deductions,
  employer,
  gross,
  deductionsTotal,
  net,
  netLabel = 'Net pay',
}: {
  earnings: BreakupLine[];
  deductions: BreakupLine[];
  employer?: BreakupLine[];
  gross: string;
  deductionsTotal: string;
  net: string;
  netLabel?: string;
}) {
  const Section = ({ title, lines, total, totalLabel }: { title: string; lines: BreakupLine[]; total?: string; totalLabel?: string }) => (
    <div className="overflow-hidden rounded-lg border border-slate-200">
      <div className="bg-slate-50 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-ink-muted">{title}</div>
      <table className="w-full text-sm">
        <tbody className="divide-y divide-slate-100">
          {lines.length === 0 && (
            <tr>
              <td className="px-3 py-2 text-ink-muted">None</td>
            </tr>
          )}
          {lines.map((l, i) => (
            <tr key={`${l.code}-${i}`}>
              <td className="px-3 py-2">
                <p className="text-ink">{l.name}</p>
                {l.note && <p className="text-xs text-ink-muted">{l.note}</p>}
              </td>
              <td className="px-3 py-2 text-right align-top">
                <Money value={l.amount} />
              </td>
            </tr>
          ))}
        </tbody>
        {total !== undefined && (
          <tfoot>
            <tr className="border-t border-slate-200 bg-slate-50/60">
              <td className="px-3 py-2 font-medium text-ink">{totalLabel}</td>
              <td className="px-3 py-2 text-right">
                <Money value={total} strong />
              </td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2">
        <Section title="Earnings" lines={earnings} total={gross} totalLabel="Gross earnings" />
        <Section title="Deductions" lines={deductions} total={deductionsTotal} totalLabel="Total deductions" />
      </div>
      <div className="flex items-center justify-between rounded-lg bg-brand-50 px-4 py-3">
        <span className="text-sm font-medium text-brand-800">{netLabel}</span>
        <Money value={net} className="text-lg font-semibold text-brand-800" />
      </div>
      {employer && employer.length > 0 && <Section title="Employer contributions (not deducted)" lines={employer} />}
    </div>
  );
}

/* ---------------- Reports ---------------- */

export function exportReportCsv(r: TableReport) {
  const rows = r.totals ? [...r.rows, r.totals] : r.rows;
  downloadText(`${r.key}.csv`, toCsv(rows as Record<string, unknown>[], r.columns.map((c) => ({ key: c.key, label: c.label }))));
}

export function ReportTable({ report, maxHeight }: { report: TableReport; maxHeight?: string }) {
  if (!report.columns.length || !report.rows.length) return <EmptyState title="No data for this report" description={report.subtitle} />;
  const cell = (c: TableReport['columns'][number], v: unknown) => (c.money ? <Money value={v as string} /> : v === null || v === undefined || v === '' ? '—' : String(v));
  return (
    <div className="overflow-auto rounded-xl border border-slate-200 bg-white shadow-card" style={{ maxHeight }}>
      <table className="min-w-full divide-y divide-slate-200 text-sm">
        <thead className="sticky top-0 bg-slate-50">
          <tr>
            {report.columns.map((c) => (
              <th key={c.key} scope="col" className={cn('whitespace-nowrap px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-ink-muted', c.money && 'text-right')}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {report.rows.map((r, i) => (
            <tr key={i}>
              {report.columns.map((c) => (
                <td key={c.key} className={cn('whitespace-nowrap px-3 py-2 text-ink-soft', c.money && 'text-right')}>
                  {cell(c, r[c.key])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {report.totals && (
          <tfoot className="sticky bottom-0 bg-slate-50">
            <tr className="border-t-2 border-slate-200">
              {report.columns.map((c) => (
                <td key={c.key} className={cn('whitespace-nowrap px-3 py-2 font-semibold text-ink', c.money && 'text-right')}>
                  {cell(c, report.totals![c.key])}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

export function CsvButton({ report, label = 'Export CSV' }: { report?: TableReport; label?: string }) {
  return (
    <Button variant="outline" size="sm" icon={<Download className="h-3.5 w-3.5" />} disabled={!report || !report.rows.length} onClick={() => report && exportReportCsv(report)}>
      {label}
    </Button>
  );
}

export function FixLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="text-sm font-medium text-brand-700 hover:underline">
      {children}
    </Link>
  );
}

export const CLAIM_CATEGORIES = [
  { value: 'medical', label: 'Medical' },
  { value: 'travel', label: 'Local travel / conveyance' },
  { value: 'conference', label: 'Conference / CME' },
  { value: 'books', label: 'Books & journals' },
  { value: 'mobile', label: 'Mobile / on-call phone' },
  { value: 'internet', label: 'Internet' },
  { value: 'uniform', label: 'Uniform / PPE' },
  { value: 'education', label: 'Education' },
  { value: 'other', label: 'Other' },
];

export const TRAVEL_MODES = [
  { value: 'flight', label: 'Flight' },
  { value: 'train', label: 'Train' },
  { value: 'bus', label: 'Bus' },
  { value: 'car', label: 'Own / hired car' },
  { value: 'other', label: 'Other' },
];

export const EXPENSE_TYPES = [
  { value: 'airfare', label: 'Airfare' },
  { value: 'rail_fare', label: 'Rail fare' },
  { value: 'bus_fare', label: 'Bus fare' },
  { value: 'lodging', label: 'Lodging' },
  { value: 'local_conveyance', label: 'Local conveyance' },
  { value: 'meals', label: 'Meals' },
  { value: 'registration', label: 'Registration fee' },
  { value: 'other', label: 'Other' },
];

export const labelOf = (opts: { value: string; label: string }[], v?: string | null) => opts.find((o) => o.value === v)?.label ?? (v ? v.replace(/_/g, ' ') : '—');

/** Current & recent pay periods for selectors. */
export function periodOptions(count = 6, from = new Date()) {
  const out: { value: string; label: string }[] = [];
  for (let i = -1; i < count - 1; i++) {
    const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() - i, 1));
    const v = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    out.push({ value: v, label: d.toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }) });
  }
  return out;
}

/** Next `n` pay periods starting with next month (for schedules). */
export function futurePeriods(n = 6, from = new Date()) {
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1 + i, 1));
    const v = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    return { value: v, label: d.toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }) };
  });
}

export function periodLabel(p: string) {
  const [y, m] = p.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}
