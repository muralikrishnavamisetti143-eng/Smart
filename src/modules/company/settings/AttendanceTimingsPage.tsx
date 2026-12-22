import { useEffect, useState, type ReactNode } from 'react';
import { Info } from 'lucide-react';
import { Alert, Button, Card, ErrorState, Field, Input, Select, Skeleton } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { cn, formatDateTime } from '@/lib/utils';
import { Switch } from './parts';
import { blocksMinutes, hrs, time12, useAttendanceTimings, useSaveAttendanceTimings, type AttendanceTimings, type AttendanceTimingsInput, type TimingShift } from './shiftsApi';

interface Form {
  default_shift_code: string;
  hour_rules: boolean;
  full_day_hours: string;
  absent_below_hours: string;
  half_day_hours: string;
  grace_minutes: string;
  early_out_grace_minutes: string;
  mark_late: boolean;
  mark_early_out: boolean;
  overtime_requires_approval: boolean;
  regularization_monthly_cap: string;
}

const h = (min: number | null | undefined, dflt: number) => String(Math.round(((min ?? dflt) / 60) * 100) / 100);
const toMinutes = (hours: string) => Math.round((Number(hours) || 0) * 60);

function fromData(d: AttendanceTimings): Form {
  return {
    default_shift_code: d.default_shift_code ?? '',
    hour_rules: d.hour_rules ?? false,
    full_day_hours: h(d.full_day_minutes, 480),
    absent_below_hours: h(d.absent_below_minutes, 240),
    half_day_hours: h(d.half_day_minutes, 240),
    grace_minutes: String(d.grace_minutes ?? 10),
    early_out_grace_minutes: String(d.early_out_grace_minutes ?? 10),
    mark_late: d.mark_late ?? true,
    mark_early_out: d.mark_early_out ?? true,
    overtime_requires_approval: d.overtime_requires_approval ?? true,
    regularization_monthly_cap: String(d.regularization_monthly_cap ?? 5),
  };
}

function toBody(f: Form): AttendanceTimingsInput {
  return {
    default_shift_code: f.default_shift_code || null,
    hour_rules: f.hour_rules,
    full_day_minutes: toMinutes(f.full_day_hours),
    absent_below_minutes: toMinutes(f.absent_below_hours),
    half_day_minutes: toMinutes(f.half_day_hours),
    grace_minutes: Number(f.grace_minutes) || 0,
    early_out_grace_minutes: Number(f.early_out_grace_minutes) || 0,
    mark_late: f.mark_late,
    mark_early_out: f.mark_early_out,
    overtime_requires_approval: f.overtime_requires_approval,
    regularization_monthly_cap: Number(f.regularization_monthly_cap) || 0,
  };
}

function shiftFacts(s: TimingShift | undefined) {
  if (!s || !s.blocks?.length) return null;
  const total = s.duration_minutes || blocksMinutes(s.blocks);
  const working = s.type === 'flexible' && s.min_work_minutes ? s.min_work_minutes : Math.max(0, total - (s.break_minutes || 0));
  return { in: s.blocks[0].start, out: s.blocks[s.blocks.length - 1].end, brk: s.break_minutes || 0, working, total, flexible: s.type === 'flexible', latest: s.flex_latest_start };
}

function Step({ n, title, children, hint }: { n: number; title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <div className="mb-4 flex items-start gap-3">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand-600 text-sm font-semibold text-white">{n}</span>
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-ink">{title}</h3>
          {hint && <p className="mt-0.5 text-xs text-ink-muted">{hint}</p>}
        </div>
      </div>
      {children}
    </Card>
  );
}

function RuleCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-lg border border-slate-200 p-3">
      <p className="mb-3 text-sm font-semibold text-ink">{title}</p>
      <div className="space-y-3">{children}</div>
    </div>
  );
}

function Toggle({ label, on, onChange, disabled }: { label: string; on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-sm text-ink-soft">{label}</span>
      <Switch on={on} label={label} disabled={disabled} onChange={() => onChange(!on)} />
    </div>
  );
}

function HoursInput({ value, onChange, disabled, label }: { value: string; onChange: (v: string) => void; disabled?: boolean; label: string }) {
  return (
    <div className="flex items-center gap-2">
      <Input type="number" min={0} max={24} step={0.5} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} aria-label={label} className="w-20" />
      <span className="text-xs text-ink-muted">hrs</span>
    </div>
  );
}

function MinutesInput({ value, onChange, disabled, label }: { value: string; onChange: (v: string) => void; disabled?: boolean; label: string }) {
  return (
    <div className="flex items-center gap-2">
      <Input type="number" min={0} max={240} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} aria-label={label} className="w-20" />
      <span className="text-xs text-ink-muted">min</span>
    </div>
  );
}

function SummaryRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1.5 text-sm">
      <span className="text-ink-muted">{label}</span>
      <span className="text-right font-medium text-ink">{value}</span>
    </div>
  );
}

/** Company Settings → Attendance timings: how present / half day / absent / late are worked out. */
export default function AttendanceTimingsPage() {
  const { can } = usePermissions();
  const manage = can('admin.policies.manage') || can('admin.settings.manage');
  const q = useAttendanceTimings();
  const save = useSaveAttendanceTimings();
  const [f, setF] = useState<Form | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState(false);

  useEffect(() => {
    if (q.data) setF(fromData(q.data));
  }, [q.data]);

  if (q.isLoading || (q.data && !f))
    return (
      <div className="space-y-4">
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  if (q.isError || !q.data || !f) return <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />;

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF({ ...f, [k]: v });
  const shifts = q.data.shifts ?? [];
  const shift = shifts.find((s) => s.code === f.default_shift_code);
  const facts = shiftFacts(shift);
  const body = toBody(f);
  const dirty = JSON.stringify(body) !== JSON.stringify(toBody(fromData(q.data)));

  const submit = () => {
    setErr(null);
    if (body.hour_rules) {
      if (body.full_day_minutes < 30) return setErr('Full day hours must be at least 0.5');
      if (body.absent_below_minutes >= body.full_day_minutes) return setErr('Half-day hours must be less than full-day hours');
    }
    save.mutate(body, { onError: (e) => setErr(apiErrorMessage(e)) });
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-ink">Attendance timings</h2>
          <p className="mt-0.5 text-sm text-ink-muted">How the company works out present, half day, absent, late and early exit.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" icon={<Info className="h-4 w-4" />} onClick={() => setInfo(!info)} aria-expanded={info}>
            Info
          </Button>
          {manage && (
            <Button loading={save.isPending} disabled={!dirty} onClick={submit}>
              Save changes
            </Button>
          )}
        </div>
      </div>
      {info && (
        <Alert tone="blue" className="mb-4">
          These rules apply to the whole company from today. Late and early exit are judged against each person&apos;s shift for the day. Overtime starts after the &quot;overtime after&quot;
          minutes set on each shift.
        </Alert>
      )}
      {err && (
        <Alert tone="red" className="mb-4">
          {err}
        </Alert>
      )}
      {!manage && (
        <Alert tone="amber" className="mb-4">
          You can view these settings but not change them.
        </Alert>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="min-w-0 space-y-4 lg:col-span-2">
          <Step n={1} title="Attendance calculation method">
            <label className="flex cursor-default items-start gap-3 rounded-lg border border-brand-300 bg-brand-50/50 p-3">
              <input type="radio" checked readOnly className="mt-1 h-4 w-4 text-brand-600" aria-label="Shift based attendance" />
              <span>
                <span className="block text-sm font-medium text-ink">Shift based attendance</span>
                <span className="mt-0.5 block text-xs text-ink-muted">
                  Each day&apos;s shift comes from the roster first; with no roster entry, from the employee&apos;s own shift or rotation (Employee shifts); otherwise the company default
                  shift below.
                </span>
              </span>
            </label>
          </Step>

          <Step n={2} title="Default shift" hint="Used for people who have no roster entry and no own shift.">
            <Field label="Company default shift">
              <Select
                value={f.default_shift_code}
                onChange={(e) => set('default_shift_code', e.target.value)}
                disabled={!manage}
                placeholder="No default shift"
                options={shifts.map((s) => ({ value: s.code, label: `${s.name} (${s.code})${s.type === 'flexible' ? ' · flexible' : ''}` }))}
                className="w-full sm:max-w-sm"
              />
            </Field>
            {facts ? (
              <div className="mt-4 grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3 sm:grid-cols-5">
                <Fact label={facts.flexible ? 'Window from' : 'In time'} value={time12(facts.in)} />
                <Fact label={facts.flexible ? 'Window to' : 'Out time'} value={time12(facts.out)} />
                <Fact label="Break" value={`${facts.brk} min`} />
                <Fact label={facts.flexible ? 'Minimum hours' : 'Actual working hours'} value={hrs(facts.working)} />
                <Fact label="Total shift hours" value={hrs(facts.total)} />
                {facts.flexible && facts.latest && <Fact label="Latest start" value={time12(facts.latest)} />}
              </div>
            ) : (
              <p className="mt-3 text-xs text-ink-muted">No default shift: people without a roster entry or own shift have no expected timing.</p>
            )}
          </Step>

          <Step n={3} title="Rules">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              <RuleCard title="Attendance rules">
                <Toggle label="Mark by hours worked" on={f.hour_rules} disabled={!manage} onChange={(v) => set('hour_rules', v)} />
                {f.hour_rules ? (
                  <>
                    <Field label="Full day if worked at least">
                      <HoursInput label="Full day hours" value={f.full_day_hours} disabled={!manage} onChange={(v) => set('full_day_hours', v)} />
                    </Field>
                    <Field label="Half day if worked at least">
                      <HoursInput label="Half day hours" value={f.absent_below_hours} disabled={!manage} onChange={(v) => set('absent_below_hours', v)} />
                    </Field>
                    <p className="text-xs text-ink-muted">Absent if worked less than {f.absent_below_hours || 0} hrs.</p>
                  </>
                ) : (
                  <Field label="Half day if worked less than" hint="Otherwise present for the shift">
                    <HoursInput label="Half day below hours" value={f.half_day_hours} disabled={!manage} onChange={(v) => set('half_day_hours', v)} />
                  </Field>
                )}
              </RuleCard>
              <RuleCard title="Late entry">
                <Field label="Grace time after shift start">
                  <MinutesInput label="Late grace minutes" value={f.grace_minutes} disabled={!manage} onChange={(v) => set('grace_minutes', v)} />
                </Field>
                <Toggle label="Mark as late" on={f.mark_late} disabled={!manage} onChange={(v) => set('mark_late', v)} />
              </RuleCard>
              <RuleCard title="Early exit">
                <Field label="Grace time before shift end">
                  <MinutesInput label="Early exit grace minutes" value={f.early_out_grace_minutes} disabled={!manage} onChange={(v) => set('early_out_grace_minutes', v)} />
                </Field>
                <Toggle label="Mark early exit" on={f.mark_early_out} disabled={!manage} onChange={(v) => set('mark_early_out', v)} />
              </RuleCard>
              <RuleCard title="Overtime">
                <Toggle label="Overtime needs approval" on={f.overtime_requires_approval} disabled={!manage} onChange={(v) => set('overtime_requires_approval', v)} />
                <p className="text-xs text-ink-muted">When overtime starts (&quot;overtime after&quot; minutes) is set on each shift in Shifts.</p>
              </RuleCard>
              <RuleCard title="Regularisation">
                <Field label="Max requests per month">
                  <Input
                    type="number"
                    min={0}
                    max={31}
                    value={f.regularization_monthly_cap}
                    onChange={(e) => set('regularization_monthly_cap', e.target.value)}
                    disabled={!manage}
                    aria-label="Max regularisation requests per month"
                    className="w-20"
                  />
                </Field>
              </RuleCard>
            </div>
          </Step>
        </div>

        <div className="min-w-0 space-y-4">
          <Card>
            <h3 className="mb-2 text-sm font-semibold text-ink">Current configuration summary</h3>
            <div className="divide-y divide-slate-100">
              <SummaryRow label="Method" value="Shift based" />
              <SummaryRow label="Default shift" value={shift ? `${shift.name} (${shift.code})` : 'None'} />
              {facts && <SummaryRow label="Shift timing" value={`${time12(facts.in)} – ${time12(facts.out)}`} />}
              <SummaryRow label="Mark by hours" value={f.hour_rules ? 'Yes' : 'No'} />
              {f.hour_rules ? (
                <>
                  <SummaryRow label="Full day" value={`≥ ${f.full_day_hours} hrs`} />
                  <SummaryRow label="Half day" value={`≥ ${f.absent_below_hours} hrs`} />
                  <SummaryRow label="Absent" value={`< ${f.absent_below_hours} hrs`} />
                </>
              ) : (
                <SummaryRow label="Half day" value={`< ${f.half_day_hours} hrs`} />
              )}
              <SummaryRow label="Late grace" value={`${f.grace_minutes} min${f.mark_late ? '' : ' (not marked)'}`} />
              <SummaryRow label="Early exit grace" value={`${f.early_out_grace_minutes} min${f.mark_early_out ? '' : ' (not marked)'}`} />
              <SummaryRow label="Overtime approval" value={f.overtime_requires_approval ? 'Required' : 'Not required'} />
              <SummaryRow label="Regularisation" value={`${f.regularization_monthly_cap} per month`} />
            </div>
            {q.data.updated_at && <p className="mt-2 text-xs text-ink-muted">Last saved {formatDateTime(q.data.updated_at)}</p>}
            {dirty && <p className="mt-2 text-xs font-medium text-amber-700">You have unsaved changes.</p>}
          </Card>
          <Card>
            <h3 className="mb-3 text-sm font-semibold text-ink">Attendance status criteria</h3>
            <ul className="space-y-2 text-sm">
              {f.hour_rules ? (
                <>
                  <Criteria tone="green" label="Present" text={`Worked ${f.full_day_hours} hrs or more`} />
                  <Criteria tone="amber" label="Half day" text={`Worked ${f.absent_below_hours} to ${f.full_day_hours} hrs`} />
                  <Criteria tone="red" label="Absent" text={`Worked less than ${f.absent_below_hours} hrs`} />
                </>
              ) : (
                <>
                  <Criteria tone="green" label="Present" text="Punched in for the shift" />
                  <Criteria tone="amber" label="Half day" text={`Worked less than ${f.half_day_hours} hrs`} />
                  <Criteria tone="red" label="Absent" text="No punch on a working day" />
                </>
              )}
              {f.mark_late && <Criteria tone="amber" label="Late" text={`In more than ${f.grace_minutes} min after shift start`} />}
              {f.mark_early_out && <Criteria tone="amber" label="Early exit" text={`Out more than ${f.early_out_grace_minutes} min before shift end`} />}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-ink-muted">{label}</p>
      <p className="text-sm font-semibold text-ink">{value}</p>
    </div>
  );
}

function Criteria({ tone, label, text }: { tone: 'green' | 'amber' | 'red'; label: string; text: string }) {
  return (
    <li className="flex items-start gap-2">
      <span className={cn('mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full', tone === 'green' ? 'bg-emerald-500' : tone === 'amber' ? 'bg-amber-500' : 'bg-red-500')} aria-hidden />
      <span>
        <span className="font-medium text-ink">{label}:</span> <span className="text-ink-soft">{text}</span>
      </span>
    </li>
  );
}
