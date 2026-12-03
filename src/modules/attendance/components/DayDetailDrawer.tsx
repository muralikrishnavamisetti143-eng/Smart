import { useEffect, useState } from 'react';
import { FilePen, Lock, Wrench } from 'lucide-react';
import { Alert, Button, Card, ConfirmDialog, Drawer, ErrorState, Field, FormGrid, Input, Select, Skeleton, StatusBadge, Textarea } from '@/components/ui';
import { Can } from '@/auth/guards';
import { apiErrorMessage } from '@/lib/http';
import { formatDateTime, formatTime } from '@/lib/utils';
import { useCorrectAttendance, useDayDetail } from '../api';
import { DAILY_STATUS_OPTIONS, FLAG_LABEL, REG_TYPE_LABEL, fmtMinutes } from '../constants';
import { fmtBizDate, isNextDay, isoToLocalHm, localToIso } from '../time';
import type { DailyStatus } from '../types';
import { DailyStatusBadge, EmployeeCell, KeyValue, PunchList, ShiftLabel } from './shared';
import { RegularizationForm } from './RegularizationForm';

/** Drill-down into one employee-day: derived record, raw punches (scoped/masked), regularisations, HR correction. */
export function DayDetailDrawer({ employeeId, date, onClose, selfView = false }: { employeeId: string | null; date: string | null; onClose: () => void; selfView?: boolean }) {
  const open = !!employeeId && !!date;
  const q = useDayDetail(employeeId ?? undefined, date ?? undefined);
  const [regOpen, setRegOpen] = useState(false);
  const [fix, setFix] = useState<{ status: DailyStatus | ''; inT: string; outT: string; outNext: boolean; reason: string }>({ status: '', inT: '', outT: '', outNext: false, reason: '' });
  const [confirm, setConfirm] = useState(false);
  const correct = useCorrectAttendance(() => setConfirm(false));
  const rec = q.data?.record;

  useEffect(() => {
    if (rec) setFix({ status: '', inT: isoToLocalHm(rec.first_in), outT: isoToLocalHm(rec.last_out), outNext: isNextDay(rec.work_date, rec.last_out), reason: '' });
  }, [rec?.id, rec?.first_in, rec?.last_out]);

  const timesChanged = rec && (fix.inT !== isoToLocalHm(rec.first_in) || fix.outT !== isoToLocalHm(rec.last_out));
  const canSubmitFix = !!rec && fix.reason.trim().length >= 5 && (!!fix.status || !!timesChanged);

  return (
    <Drawer open={open} onClose={onClose} width="lg" title={date ? `Attendance — ${fmtBizDate(date)}` : 'Attendance'}>
      {q.isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      ) : q.isError ? (
        <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
      ) : q.data && rec ? (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <EmployeeCell emp={q.data.employee} />
            <div className="flex items-center gap-2">
              {rec.locked && <StatusBadge status="locked" label="Period locked" />}
              <DailyStatusBadge status={rec.status} />
            </div>
          </div>

          <Card>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              <KeyValue label="Shift" value={<ShiftLabel shift={rec.shift} />} />
              <KeyValue label="First in" value={rec.first_in ? formatTime(rec.first_in) : '—'} />
              <KeyValue label="Last out" value={rec.last_out ? formatTime(rec.last_out) : '—'} />
              <KeyValue label="Worked" value={fmtMinutes(rec.worked_minutes)} />
              <KeyValue label="Late / early" value={`${fmtMinutes(rec.late_minutes)} / ${fmtMinutes(rec.early_minutes)}`} />
              <KeyValue label="Overtime" value={rec.ot_minutes ? `${fmtMinutes(rec.ot_minutes)} (${rec.ot_approved ? 'approved' : 'pending approval'})` : '—'} />
            </div>
            {rec.flags.length > 0 && (
              <div className="mt-4 flex flex-wrap gap-1.5">
                {rec.flags.map((f) => (
                  <StatusBadge key={f} status={f === 'regularized' || f === 'corrected' ? 'completed' : 'warning'} label={FLAG_LABEL[f] ?? f} />
                ))}
              </div>
            )}
            {rec.correction_reason && <p className="mt-3 text-xs text-ink-muted">HR correction: {rec.correction_reason}</p>}
          </Card>

          <section>
            <h3 className="mb-1 text-sm font-semibold text-ink">Punches</h3>
            {q.data.location_masked && <p className="mb-1 text-xs text-ink-muted">Precise coordinates are restricted for your role — only inside/outside-fence status is shown.</p>}
            <PunchList events={q.data.events} emptyText={q.data.events_retained ? 'No punches recorded for this day.' : 'Raw punch detail is outside the retention window; the derived record above is retained.'} />
          </section>

          {q.data.regularizations.length > 0 && (
            <section>
              <h3 className="mb-2 text-sm font-semibold text-ink">Regularisations</h3>
              <ul className="space-y-2">
                {q.data.regularizations.map((r) => (
                  <li key={r.id} className="rounded-lg border border-slate-200 p-3 text-sm">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{REG_TYPE_LABEL[r.type]}</span>
                      <StatusBadge status={r.status} />
                    </div>
                    <p className="mt-1 text-xs text-ink-muted">
                      Requested {r.requested_in ? formatTime(r.requested_in) : '—'} – {r.requested_out ? formatTime(r.requested_out) : '—'} · raised {formatDateTime(r.created_at)}
                      {r.on_behalf && r.raised_by ? ` by ${r.raised_by.name}` : ''}
                    </p>
                    <p className="mt-1 text-ink-soft">{r.reason}</p>
                    {r.decision_reason && <p className="mt-1 text-xs text-ink-muted">Decision note: {r.decision_reason}</p>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {rec.locked ? (
            <Alert tone="amber" title="Locked period">
              <span className="inline-flex items-center gap-1">
                <Lock className="h-3.5 w-3.5" /> Records in a locked period are immutable. Changes go into the next open period as adjustments.
              </span>
            </Alert>
          ) : selfView ? (
            <Can permission="self.regularization.create">
              <Button variant="outline" icon={<FilePen className="h-4 w-4" />} onClick={() => setRegOpen(true)}>
                Request regularisation for this day
              </Button>
            </Can>
          ) : (
            <>
              <Can permission={['attendance.regularization.approve', 'attendance.edit']}>
                <Button variant="outline" icon={<FilePen className="h-4 w-4" />} onClick={() => setRegOpen(true)}>
                  Raise regularisation on behalf
                </Button>
              </Can>
              <Can permission="attendance.edit">
                <Card>
                  <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-ink">
                    <Wrench className="h-4 w-4" /> HR correction
                  </h3>
                  <FormGrid cols={3}>
                    <Field label="Override status" htmlFor="fx-st">
                      <Select id="fx-st" value={fix.status} onChange={(e) => setFix({ ...fix, status: e.target.value as DailyStatus | '' })} options={DAILY_STATUS_OPTIONS} placeholder="Keep derived" />
                    </Field>
                    <Field label="Check-in" htmlFor="fx-in">
                      <Input id="fx-in" type="time" value={fix.inT} onChange={(e) => setFix({ ...fix, inT: e.target.value })} />
                    </Field>
                    <Field label="Check-out" htmlFor="fx-out">
                      <Input id="fx-out" type="time" value={fix.outT} onChange={(e) => setFix({ ...fix, outT: e.target.value })} />
                      <label className="mt-1 flex items-center gap-1.5 text-xs text-ink-muted">
                        <input type="checkbox" checked={fix.outNext} onChange={(e) => setFix({ ...fix, outNext: e.target.checked })} /> next day
                      </label>
                    </Field>
                  </FormGrid>
                  <Field label="Documented reason" required className="mt-3" htmlFor="fx-reason" hint="e.g. system outage, mass off-site event. Audited.">
                    <Textarea id="fx-reason" rows={2} value={fix.reason} onChange={(e) => setFix({ ...fix, reason: e.target.value })} />
                  </Field>
                  <div className="mt-3 flex justify-end">
                    <Button disabled={!canSubmitFix} onClick={() => setConfirm(true)}>
                      Apply correction
                    </Button>
                  </div>
                </Card>
              </Can>
            </>
          )}

          <ConfirmDialog
            open={confirm}
            onClose={() => setConfirm(false)}
            loading={correct.isPending}
            title="Apply HR correction?"
            message="The derived daily record will be overridden. Original punches are retained and the change is audited."
            confirmLabel="Apply correction"
            onConfirm={() =>
              correct.mutate({
                employee_id: rec.employee_id,
                work_date: rec.work_date,
                status: fix.status,
                first_in: timesChanged && fix.inT ? localToIso(rec.work_date, fix.inT) : undefined,
                last_out: timesChanged && fix.outT ? localToIso(rec.work_date, fix.outT, fix.outNext) : undefined,
                reason: fix.reason.trim(),
              })
            }
          />
          <RegularizationForm
            open={regOpen}
            onClose={() => setRegOpen(false)}
            employeeId={selfView ? undefined : rec.employee_id}
            employeeName={selfView ? undefined : q.data.employee.name}
            defaultDate={rec.work_date}
            defaultType={!rec.first_in ? 'missed_both' : !rec.last_out ? 'missed_out' : 'wrong_time'}
          />
        </div>
      ) : null}
    </Drawer>
  );
}
