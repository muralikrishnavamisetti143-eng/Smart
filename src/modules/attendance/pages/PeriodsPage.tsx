import { useMemo, useState } from 'react';
import { Lock, LockOpen } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, Button, ConfirmDialog, DataTable, EmptyState, Field, Modal, PageHeader, Select, StatusBadge, type Column } from '@/components/ui';
import { Can } from '@/auth/guards';
import { useFacilities } from '@/api/lookups';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { dayjs, formatDateTime } from '@/lib/utils';
import { useLockPeriod, usePeriods, useUnlockPeriod } from '../api';
import { orgToday } from '../time';
import type { AttendancePeriod } from '../types';

export default function PeriodsPage() {
  const periods = usePeriods();
  const facilities = useFacilities();
  const [lockTarget, setLockTarget] = useState<{ period: string; facility_scope: string; label: string; stats?: AttendancePeriod['stats'] } | null>(null);
  const [pendingWarn, setPendingWarn] = useState<string | null>(null);
  const [unlockTarget, setUnlockTarget] = useState<AttendancePeriod | null>(null);
  const [picker, setPicker] = useState(false);
  const [pick, setPick] = useState({ period: '', scope: 'all' });
  const lock = useLockPeriod(() => {
    setLockTarget(null);
    setPendingWarn(null);
  });
  const unlock = useUnlockPeriod(() => setUnlockTarget(null));

  const doLock = (force = false) => {
    if (!lockTarget) return;
    lock.mutate(
      { period: lockTarget.period, facility_scope: lockTarget.facility_scope, force },
      {
        onError: (err) => {
          if (apiErrorCode(err) === 'PENDING_ITEMS') setPendingWarn(apiErrorMessage(err));
          else toast.error(apiErrorMessage(err));
        },
      },
    );
  };

  const endedMonths = useMemo(() => {
    const out: { value: string; label: string }[] = [];
    const first = dayjs.utc(`${orgToday().slice(0, 7)}-01`);
    for (let i = 1; i <= 6; i++) {
      const m = first.subtract(i, 'month');
      out.push({ value: m.format('YYYY-MM'), label: m.format('MMMM YYYY') });
    }
    return out;
  }, []);

  const columns: Column<AttendancePeriod>[] = [
    { key: 'period', header: 'Period', cell: (p) => <div><p className="font-medium text-ink">{p.label}</p><p className="text-xs text-ink-muted">{p.start_date} → {p.end_date}</p></div> },
    { key: 'scope', header: 'Scope', cell: (p) => p.facility_name },
    { key: 'status', header: 'Status', cell: (p) => <StatusBadge status={p.status === 'locked' ? 'locked' : 'open'} /> },
    {
      key: 'stats',
      header: 'Open items',
      cell: (p) => (
        <div className="text-xs">
          <span className={p.stats.pending_regularizations ? 'font-medium text-amber-700' : ''}>{p.stats.pending_regularizations} pending regularisations</span> ·{' '}
          <span className={p.stats.pending_flagged ? 'font-medium text-amber-700' : ''}>{p.stats.pending_flagged} flagged punches</span> · {p.stats.missing_punches} missing punches
        </div>
      ),
    },
    {
      key: 'locked',
      header: 'Locked / re-opened',
      cell: (p) =>
        p.status === 'locked' ? (
          <span className="text-xs">{formatDateTime(p.locked_at)} by {p.locked_by?.name ?? '—'}</span>
        ) : p.unlocked_at ? (
          <span className="text-xs">Re-opened {formatDateTime(p.unlocked_at)}{p.unlock_reason ? ` — ${p.unlock_reason}` : ''}</span>
        ) : (
          <span className="text-ink-muted">—</span>
        ),
    },
    {
      key: 'act',
      header: '',
      align: 'right',
      cell: (p) => (
        <Can permission="attendance.lock">
          {p.status === 'locked' ? (
            <Button size="sm" variant="outline" icon={<LockOpen className="h-3.5 w-3.5" />} onClick={() => setUnlockTarget(p)}>
              Unlock
            </Button>
          ) : p.end_date < orgToday() ? (
            <Button size="sm" icon={<Lock className="h-3.5 w-3.5" />} onClick={() => setLockTarget({ period: p.period, facility_scope: p.facility_scope, label: `${p.label} · ${p.facility_name}`, stats: p.stats })}>
              Lock
            </Button>
          ) : (
            <span className="text-xs text-ink-muted">In progress</span>
          )}
        </Can>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="Attendance periods"
        subtitle="After manager/HR review, lock the period so daily records become immutable payroll input. Later changes become adjustments in the next open period."
        actions={
          <Can permission="attendance.lock">
            <Button icon={<Lock className="h-4 w-4" />} onClick={() => { setPick({ period: endedMonths[0]?.value ?? '', scope: 'all' }); setPicker(true); }}>
              Lock a period
            </Button>
          </Can>
        }
      />
      <DataTable
        columns={columns}
        rows={periods.data}
        rowKey={(p) => p.id}
        loading={periods.isLoading}
        error={periods.isError ? apiErrorMessage(periods.error) : null}
        onRetry={() => periods.refetch()}
        empty={<EmptyState title="No periods yet" />}
      />

      <Modal
        open={picker}
        onClose={() => setPicker(false)}
        size="sm"
        title="Lock attendance period"
        footer={
          <>
            <Button variant="outline" onClick={() => setPicker(false)}>
              Cancel
            </Button>
            <Button
              disabled={!pick.period}
              onClick={() => {
                const existing = periods.data?.find((p) => p.period === pick.period && p.facility_scope === pick.scope);
                setPicker(false);
                setLockTarget({ period: pick.period, facility_scope: pick.scope, label: `${endedMonths.find((m) => m.value === pick.period)?.label ?? pick.period} · ${pick.scope === 'all' ? 'All facilities' : facilities.data?.find((f) => f.id === pick.scope)?.name ?? pick.scope}`, stats: existing?.stats });
              }}
            >
              Continue
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Period" required>
            <Select value={pick.period} onChange={(e) => setPick({ ...pick, period: e.target.value })} options={endedMonths} />
          </Field>
          <Field label="Facility scope" required>
            <Select value={pick.scope} onChange={(e) => setPick({ ...pick, scope: e.target.value })} options={[{ value: 'all', label: 'All facilities' }, ...(facilities.data ?? []).map((f) => ({ value: f.id, label: f.name }))]} />
          </Field>
        </div>
      </Modal>

      <ConfirmDialog
        open={!!lockTarget && !pendingWarn}
        onClose={() => setLockTarget(null)}
        loading={lock.isPending}
        title={`Lock ${lockTarget?.label ?? ''}?`}
        message={
          <div className="space-y-2">
            <p>Daily records become immutable and are released to Payroll (payable days, OT, night hours, LOP). Payroll and HR are notified.</p>
            {lockTarget?.stats && (lockTarget.stats.pending_regularizations > 0 || lockTarget.stats.pending_flagged > 0) && (
              <Alert tone="amber">
                {lockTarget.stats.pending_regularizations} regularisation(s) and {lockTarget.stats.pending_flagged} flagged punch(es) are still pending. Resolve them first if possible.
              </Alert>
            )}
          </div>
        }
        confirmLabel="Lock period"
        onConfirm={() => doLock(false)}
      />
      <ConfirmDialog
        open={!!pendingWarn}
        onClose={() => { setPendingWarn(null); setLockTarget(null); }}
        loading={lock.isPending}
        tone="danger"
        title="Pending items remain"
        message={<p>{pendingWarn} Pending requests in a locked period can no longer be approved. Lock anyway?</p>}
        confirmLabel="Lock anyway"
        onConfirm={() => doLock(true)}
      />
      <ConfirmDialog
        open={!!unlockTarget}
        onClose={() => setUnlockTarget(null)}
        loading={unlock.isPending}
        tone="danger"
        title={`Unlock ${unlockTarget?.label ?? ''}?`}
        message="Re-opening a locked period allows edits to payroll input. Payroll is notified and the action is audited."
        requireReason
        reasonLabel="Reason for unlocking"
        confirmLabel="Unlock period"
        onConfirm={(reason) => unlockTarget && reason && unlock.mutate({ period: unlockTarget.period, facility_scope: unlockTarget.facility_scope, reason })}
      />
    </div>
  );
}
