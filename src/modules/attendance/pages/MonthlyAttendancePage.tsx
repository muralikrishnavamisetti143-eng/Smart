import { useEffect, useState } from 'react';
import { Calculator, ChevronLeft, Download, ListChecks } from 'lucide-react';
import { toast } from 'sonner';
import { toOptions, useDepartments } from '@/api/lookups';
import { usePermissions } from '@/auth/store';
import { Alert, Button, Card, EmptyState, Field, Input, Modal, PageHeader, Select, Textarea } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { cn } from '@/lib/utils';
import {
  CODE_META,
  geoViewsApi,
  policySummary,
  useCalculateLop,
  useMonthly,
  useMonthlyReasons,
  usePolicyOptions,
  useSetDayCode,
  useSetTotal,
  type MonthCode,
  type MonthlyRow,
  type TotalField,
} from '../geoViewsApi';
import { orgToday } from '../time';

const EDITABLE: MonthCode[] = ['P', 'HD', 'A', 'WO', 'H', 'PL', 'PLN', 'UL'];
const TOTAL_COLS: { key: TotalField; label: string }[] = [
  { key: 'P', label: 'P' },
  { key: 'A', label: 'A' },
  { key: 'HD', label: 'HD' },
  { key: 'PL', label: 'PL' },
  { key: 'PLN', label: 'PLN' },
  { key: 'UL', label: 'UL' },
];

const prevMonth = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`;
};

type DayEdit = { row: MonthlyRow; date: string; code: MonthCode | null };
type TotalEdit = { row: MonthlyRow; field: TotalField; value: number | null };

/** Month grid of attendance codes per employee, leave allowance, LOP calculation and HR overrides with reasons. */
export default function MonthlyAttendancePage() {
  const today = orgToday();
  const policies = usePolicyOptions();
  const departments = useDepartments();
  const { can } = usePermissions();
  const canEdit = can(['attendance.edit', 'attendance.correct']);
  const [draft, setDraft] = useState({ policy_id: '', month: today.slice(0, 7), department_id: '' });
  const [filters, setFilters] = useState<typeof draft | null>(null);
  const [dayEdit, setDayEdit] = useState<DayEdit | null>(null);
  const [totalEdit, setTotalEdit] = useState<TotalEdit | null>(null);
  const [showReasons, setShowReasons] = useState(false);
  const [exporting, setExporting] = useState(false);
  useEffect(() => {
    if (!draft.policy_id && policies.data?.length) {
      const first = { ...draft, policy_id: policies.data[0].id };
      setDraft(first);
      setFilters(first);
    }
  }, [policies.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const params = filters ? { month: filters.month, policy_id: filters.policy_id || undefined, department_id: filters.department_id || undefined } : null;
  const q = useMonthly(params);
  const calc = useCalculateLop();
  const d = q.data;

  const load = (next: typeof draft) => {
    setDraft(next);
    setFilters(next);
  };
  const exportExcel = async () => {
    if (!params) return;
    setExporting(true);
    try {
      await geoViewsApi.monthlyExcel(params);
    } catch (e) {
      toast.error(apiErrorMessage(e));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div>
      <PageHeader title="Monthly Attendance" subtitle="Attendance codes for the month, monthly leave allowance and loss of pay." />
      <Card className="mb-4">
        <form
          className="grid items-end gap-4 sm:grid-cols-2 lg:grid-cols-4"
          onSubmit={(e) => {
            e.preventDefault();
            load(draft);
          }}
        >
          <Field label="Geo Policy" htmlFor="ma-policy">
            <Select id="ma-policy" value={draft.policy_id} onChange={(e) => setDraft({ ...draft, policy_id: e.target.value })} options={(policies.data ?? []).map((p) => ({ value: p.id, label: p.name }))} placeholder="All policies" />
          </Field>
          <Field label="Month" htmlFor="ma-month">
            <Input id="ma-month" type="month" max={today.slice(0, 7)} value={draft.month} onChange={(e) => setDraft({ ...draft, month: e.target.value })} />
          </Field>
          <Field label="Department" htmlFor="ma-dept">
            <Select id="ma-dept" placeholder="All departments" value={draft.department_id} onChange={(e) => setDraft({ ...draft, department_id: e.target.value })} options={toOptions(departments.data)} />
          </Field>
          <Button type="submit" disabled={!draft.month} loading={q.isFetching} className="justify-center">
            Load
          </Button>
        </form>
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
          <Button size="sm" variant="outline" icon={<ChevronLeft className="h-4 w-4" />} onClick={() => load({ ...draft, month: prevMonth(draft.month) })}>
            Previous Month
          </Button>
          {canEdit && (
            <Button
              size="sm"
              icon={<Calculator className="h-4 w-4" />}
              disabled={!d?.can_calculate}
              loading={calc.isPending}
              title={d && !d.can_calculate ? 'Available from the last day of the month' : undefined}
              onClick={() => params && calc.mutate({ month: params.month, policy_id: params.policy_id, department_id: params.department_id })}
            >
              {d?.lop_calculated ? 'Recalculate LOP' : 'Calculate LOP'}
            </Button>
          )}
          <Button size="sm" variant="outline" icon={<ListChecks className="h-4 w-4" />} disabled={!d} onClick={() => setShowReasons(true)}>
            View Reasons ({d?.reasons_count ?? 0})
          </Button>
          <Button size="sm" variant="outline" icon={<Download className="h-4 w-4" />} disabled={!d} loading={exporting} onClick={exportExcel}>
            Export Excel
          </Button>
          {d?.policy && <span className="ml-auto text-sm text-ink-muted">{policySummary(d.policy)}</span>}
        </div>
        <div className="mt-3 flex flex-wrap gap-2 text-xs">
          {(Object.keys(CODE_META) as MonthCode[]).map((c) => (
            <span key={c} className={cn('rounded px-2 py-0.5 font-medium', CODE_META[c].cls)}>
              {c} · {CODE_META[c].label}
            </span>
          ))}
        </div>
      </Card>
      {d && !d.can_calculate && <Alert className="mb-4">LOP can be calculated from the last day of the month. The LOP column shows an estimate until then.</Alert>}
      {d?.rows.some((r) => r.stale) && <Alert tone="amber" className="mb-4">Days were changed after LOP was calculated. Recalculate LOP to update it.</Alert>}
      {q.error && <Alert tone="red" className="mb-4">{apiErrorMessage(q.error)}</Alert>}
      {q.isLoading && <p className="text-sm text-ink-muted">Loading…</p>}
      {d && d.rows.length === 0 && <EmptyState title="No employees for these filters" />}
      {d && d.rows.length > 0 && (
        <Card padded={false}>
          <div className="overflow-x-auto">
            <table className="min-w-full border-separate border-spacing-0 text-xs">
              <thead>
                <tr className="bg-slate-50 text-ink-muted">
                  <th className="sticky left-0 z-10 min-w-[180px] border-b border-slate-200 bg-slate-50 px-3 py-2 text-left font-medium">Employee</th>
                  {d.days.map((x) => (
                    <th key={x.d} className={cn('border-b border-slate-200 px-1 py-2 text-center font-medium', ['Sat', 'Sun'].includes(x.dow) && 'bg-slate-100')}>
                      <div>{x.d}</div>
                      <div className="text-[10px] font-normal">{x.dow.slice(0, 2)}</div>
                    </th>
                  ))}
                  {TOTAL_COLS.map((c) => (
                    <th key={c.key} className="border-b border-l border-slate-200 px-2 py-2 text-center font-medium">{c.label}</th>
                  ))}
                  <th className="border-b border-slate-200 px-2 py-2 text-center font-medium">Monthly Leaves</th>
                  <th className="border-b border-slate-200 px-2 py-2 text-center font-medium">Used</th>
                  <th className="border-b border-slate-200 px-2 py-2 text-center font-medium">Balance</th>
                  <th className="border-b border-slate-200 px-2 py-2 text-center font-medium">LOP</th>
                </tr>
              </thead>
              <tbody>
                {d.rows.map((r) => (
                  <tr key={r.employee_id} className="hover:bg-slate-50/60">
                    <td className="sticky left-0 z-10 border-b border-slate-100 bg-white px-3 py-1.5">
                      <div className="font-medium text-ink">{r.name}</div>
                      <div className="text-[11px] text-ink-muted">{r.code}</div>
                    </td>
                    {d.days.map((x) => {
                      const code = r.codes[String(x.d)];
                      const reason = r.changed_days[String(x.d)];
                      const editable = canEdit && x.date <= today;
                      return (
                        <td key={x.d} className="border-b border-slate-100 p-0.5 text-center">
                          {code || editable ? (
                            <button
                              type="button"
                              disabled={!editable}
                              title={reason ? `Changed: ${reason}` : code ? CODE_META[code].label : 'Not recorded'}
                              onClick={() => setDayEdit({ row: r, date: x.date, code })}
                              className={cn(
                                'h-7 w-9 rounded text-[11px] font-semibold',
                                code ? CODE_META[code].cls : 'text-ink-muted',
                                reason && 'ring-1 ring-brand-500',
                                editable ? 'cursor-pointer hover:opacity-80' : 'cursor-default',
                              )}
                            >
                              {code ?? '–'}
                            </button>
                          ) : (
                            <span className="text-ink-muted">·</span>
                          )}
                        </td>
                      );
                    })}
                    {TOTAL_COLS.map((c) => (
                      <TotalCell key={c.key} row={r} field={c.key} value={r.totals[c.key] ?? 0} editable={canEdit && r.lop_calculated} onEdit={setTotalEdit} className="border-l" />
                    ))}
                    <td className="border-b border-slate-100 px-2 text-center tabular-nums">{r.monthly_leaves}</td>
                    <TotalCell row={r} field="used" value={r.used} editable={canEdit && r.lop_calculated} onEdit={setTotalEdit} />
                    <TotalCell row={r} field="balance" value={r.balance} editable={canEdit && r.lop_calculated} onEdit={setTotalEdit} />
                    {r.lop_calculated ? (
                      <TotalCell row={r} field="lop" value={r.lop ?? 0} editable={canEdit} onEdit={setTotalEdit} strong />
                    ) : (
                      <td className="border-b border-slate-100 px-2 text-center text-ink-muted tabular-nums" title="Estimate — not calculated yet">
                        ~{r.lop_estimate}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      {dayEdit && <DayCodeModal edit={dayEdit} onClose={() => setDayEdit(null)} />}
      {totalEdit && filters && <TotalModal edit={totalEdit} month={filters.month} onClose={() => setTotalEdit(null)} />}
      {showReasons && filters && <ReasonsModal month={filters.month} onClose={() => setShowReasons(false)} />}
    </div>
  );
}

function TotalCell({ row, field, value, editable, onEdit, strong, className }: { row: MonthlyRow; field: TotalField; value: number; editable: boolean; onEdit: (e: TotalEdit) => void; strong?: boolean; className?: string }) {
  const ov = row.overrides[field];
  return (
    <td className={cn('border-b border-slate-100 px-2 text-center tabular-nums', strong && 'font-semibold', className)}>
      {editable ? (
        <button type="button" className={cn('rounded px-1.5 py-0.5 hover:bg-slate-100', ov && 'text-brand-700 underline decoration-dotted')} title={ov ? `Changed: ${ov.reason}` : 'Click to change'} onClick={() => onEdit({ row, field, value })}>
          {value}
        </button>
      ) : (
        value
      )}
    </td>
  );
}

function DayCodeModal({ edit, onClose }: { edit: DayEdit; onClose: () => void }) {
  const [code, setCode] = useState<MonthCode>(edit.code && edit.code !== 'IP' ? edit.code : 'P');
  const [reason, setReason] = useState('');
  const m = useSetDayCode();
  const valid = reason.trim().length >= 3 && code !== edit.code;
  return (
    <Modal
      open
      onClose={onClose}
      title={`Change day — ${edit.row.name}`}
      description={`${edit.date} · currently ${edit.code ?? 'not recorded'}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!valid} loading={m.isPending} onClick={() => m.mutate({ employee_id: edit.row.employee_id, date: edit.date, code, reason: reason.trim() }, { onSuccess: onClose })}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2">
          {EDITABLE.map((c) => (
            <button key={c} type="button" onClick={() => setCode(c)} className={cn('rounded-md px-3 py-1.5 text-xs font-semibold', CODE_META[c].cls, code === c ? 'ring-2 ring-brand-600' : 'opacity-70 hover:opacity-100')} title={CODE_META[c].label}>
              {c}
            </button>
          ))}
        </div>
        <p className="text-sm text-ink-muted">{CODE_META[code].label}</p>
        <Field label="Reason" required htmlFor="dc-reason" hint="Shown under View Reasons and kept in the audit trail.">
          <Textarea id="dc-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

const FIELD_LABEL: Record<TotalField, string> = { lop: 'LOP days', P: 'Present', A: 'Absent', HD: 'Half days', PL: 'Paid leave', PLN: 'Planned leave', UL: 'Unplanned leave', used: 'Monthly leaves used', balance: 'Monthly leave balance' };

function TotalModal({ edit, month, onClose }: { edit: TotalEdit; month: string; onClose: () => void }) {
  const [value, setValue] = useState(String(edit.value ?? 0));
  const [reason, setReason] = useState('');
  const m = useSetTotal();
  const num = Number(value);
  const valid = value !== '' && !Number.isNaN(num) && num >= 0 && num <= 31 && reason.trim().length >= 3;
  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title={`Change ${FIELD_LABEL[edit.field]} — ${edit.row.name}`}
      description={`${month} · currently ${edit.value ?? 0}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!valid} loading={m.isPending} onClick={() => m.mutate({ employee_id: edit.row.employee_id, month, field: edit.field, value: num, reason: reason.trim() }, { onSuccess: onClose })}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Value" required htmlFor="tm-value">
          <Input id="tm-value" type="number" min={0} max={31} step={0.5} value={value} onChange={(e) => setValue(e.target.value)} />
        </Field>
        <Field label="Reason" required htmlFor="tm-reason">
          <Textarea id="tm-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {edit.field === 'lop' && <Alert>Payroll uses this LOP for {month} unless the payroll run itself is changed.</Alert>}
      </div>
    </Modal>
  );
}

function ReasonsModal({ month, onClose }: { month: string; onClose: () => void }) {
  const q = useMonthlyReasons(month, true);
  return (
    <Modal open onClose={onClose} size="xl" title={`Reasons — ${month}`}>
      {q.isLoading && <p className="text-sm text-ink-muted">Loading…</p>}
      {q.error && <Alert tone="red">{apiErrorMessage(q.error)}</Alert>}
      {q.data && q.data.length === 0 && <EmptyState title="No changes this month" />}
      {q.data && q.data.length > 0 && (
        <table className="min-w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase text-ink-muted">
            <tr>
              {['Employee', 'Change', 'From', 'To', 'Reason', 'By', 'When'].map((h) => (
                <th key={h} className="px-3 py-2 font-medium">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {q.data.map((r) => (
              <tr key={r.id} className="border-t border-slate-100">
                <td className="px-3 py-2">{r.employee?.name}<div className="text-xs text-ink-muted">{r.employee?.employee_code}</div></td>
                <td className="px-3 py-2">{r.kind === 'day' ? `Day ${r.date}` : `Total ${r.field ? FIELD_LABEL[r.field as TotalField] ?? r.field : ''}`}</td>
                <td className="px-3 py-2">{r.previous ?? '—'}</td>
                <td className="px-3 py-2 font-medium">{r.value}</td>
                <td className="px-3 py-2">{r.reason}</td>
                <td className="px-3 py-2">{r.by ?? '—'}</td>
                <td className="px-3 py-2 whitespace-nowrap">{new Date(r.at).toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Modal>
  );
}
