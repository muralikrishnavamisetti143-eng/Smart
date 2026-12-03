import { useState } from 'react';
import { Check, Eye, FilePen, X } from 'lucide-react';
import { Badge, Button, ConfirmDialog, DataTable, EmptyState, FilterBar, Input, PageHeader, Select, StatusBadge, Tabs, type Column } from '@/components/ui';
import { toOptions, useDepartments } from '@/api/lookups';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { formatTime } from '@/lib/utils';
import { useExceptions, useReviewPunch } from '../api';
import { EXCEPTION_LABEL } from '../constants';
import { DayDetailDrawer } from '../components/DayDetailDrawer';
import { RegularizationForm } from '../components/RegularizationForm';
import { EmployeeCell } from '../components/shared';
import { fmtBizDate, orgToday } from '../time';
import type { AttendanceException, ExceptionType } from '../types';

const TYPES: ExceptionType[] = ['flagged_punch', 'no_show', 'late', 'missing_punch', 'out_of_fence', 'mock_location', 'low_accuracy'];
const TYPE_TONE: Record<ExceptionType, 'red' | 'amber' | 'blue' | 'gray' | 'purple'> = {
  flagged_punch: 'amber',
  no_show: 'red',
  late: 'amber',
  missing_punch: 'blue',
  out_of_fence: 'red',
  mock_location: 'red',
  low_accuracy: 'gray',
};

export default function ExceptionsPage() {
  const { can, user } = usePermissions();
  const [date, setDate] = useState(orgToday());
  const [type, setType] = useState<'' | ExceptionType>('');
  const [department, setDepartment] = useState('');
  const departments = useDepartments();
  const ex = useExceptions({ date, type, department_id: department });
  const [review, setReview] = useState<{ item: AttendanceException; decision: 'accept' | 'reject' } | null>(null);
  const [drill, setDrill] = useState<{ emp: string; date: string } | null>(null);
  const [reg, setReg] = useState<AttendanceException | null>(null);
  const reviewM = useReviewPunch(() => setReview(null));
  const counts = ex.data?.counts ?? {};
  const total = Object.values(counts).reduce((a, b) => a + b, 0);

  const columns: Column<AttendanceException>[] = [
    {
      key: 'type',
      header: 'Exception',
      cell: (r) => (
        <div className="flex flex-col gap-1">
          <Badge tone={TYPE_TONE[r.type]}>{EXCEPTION_LABEL[r.type]}</Badge>
          <span className="text-[11px] uppercase tracking-wide text-ink-muted">{r.severity} priority</span>
        </div>
      ),
    },
    { key: 'emp', header: 'Employee', cell: (r) => <EmployeeCell emp={r.employee} sub={r.employee.department} /> },
    { key: 'when', header: 'When', cell: (r) => <span className="whitespace-nowrap">{fmtBizDate(r.work_date, 'DD MMM')}{r.timestamp ? ` · ${formatTime(r.timestamp)}` : ''}</span> },
    { key: 'detail', header: 'Detail', cell: (r) => <span className="text-sm">{r.detail}</span>, className: 'max-w-md' },
    { key: 'review', header: 'Status', cell: (r) => (r.review_status ? <StatusBadge status={r.review_status} /> : <StatusBadge status="open" label="Open" />) },
    {
      key: 'actions',
      header: '',
      align: 'right',
      cell: (r) => (
        <div className="flex justify-end gap-1.5">
          {r.type === 'flagged_punch' && r.review_status === 'pending' && r.can_review && r.employee.id !== user?.employee_id && (
            <>
              <Button size="sm" variant="success" icon={<Check className="h-3.5 w-3.5" />} onClick={() => setReview({ item: r, decision: 'accept' })}>
                Accept
              </Button>
              <Button size="sm" variant="outline" icon={<X className="h-3.5 w-3.5" />} onClick={() => setReview({ item: r, decision: 'reject' })}>
                Reject
              </Button>
            </>
          )}
          {(r.type === 'missing_punch' || r.type === 'no_show') && can(['attendance.regularization.approve', 'attendance.edit']) && (
            <Button size="sm" variant="outline" icon={<FilePen className="h-3.5 w-3.5" />} onClick={() => setReg(r)}>
              Regularise
            </Button>
          )}
          <Button size="sm" variant="ghost" icon={<Eye className="h-3.5 w-3.5" />} onClick={() => setDrill({ emp: r.employee.id, date: r.work_date })} aria-label="View day">
            Day
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader title="Attendance exceptions" subtitle="No-shows, late arrivals, missing punches, out-of-fence attempts and flagged punches awaiting review." />
      <FilterBar>
        <Input type="date" aria-label="Date" value={date} max={orgToday()} onChange={(e) => setDate(e.target.value || orgToday())} />
        <Select aria-label="Department" value={department} onChange={(e) => setDepartment(e.target.value)} options={toOptions(departments.data)} placeholder="All departments" />
      </FilterBar>
      <Tabs
        className="mb-4"
        value={type || 'all'}
        onChange={(k) => setType(k === 'all' ? '' : (k as ExceptionType))}
        tabs={[{ key: 'all', label: 'All', count: total }, ...TYPES.map((t) => ({ key: t, label: EXCEPTION_LABEL[t], count: counts[t] ?? 0 }))]}
      />
      <p className="mb-3 text-xs text-ink-muted">Flagged punches are listed regardless of date until reviewed; missing check-outs from the previous 6 days stay listed until regularised.</p>
      <DataTable
        columns={columns}
        rows={ex.data?.items}
        rowKey={(r) => r.id}
        loading={ex.isLoading}
        error={ex.isError ? apiErrorMessage(ex.error) : null}
        onRetry={() => ex.refetch()}
        empty={<EmptyState title="No exceptions" description={`Nothing needs attention for ${fmtBizDate(date)} in your scope.`} />}
      />

      <ConfirmDialog
        open={!!review}
        onClose={() => setReview(null)}
        loading={reviewM.isPending}
        tone={review?.decision === 'reject' ? 'danger' : 'success'}
        title={review?.decision === 'reject' ? 'Reject flagged punch?' : 'Accept flagged punch?'}
        message={
          review && (
            <div className="space-y-2">
              <p>
                <span className="font-medium">{review.item.employee.name}</span> — {review.item.detail}
              </p>
              <p>{review.decision === 'reject' ? 'The time will be treated as not worked. The employee is notified.' : 'The punch will count towards attendance. The employee is notified.'}</p>
            </div>
          )
        }
        confirmLabel={review?.decision === 'reject' ? 'Reject punch' : 'Accept punch'}
        requireReason={review?.decision === 'reject'}
        onConfirm={(reason) => review?.item.event_id && reviewM.mutate({ id: review.item.event_id, decision: review.decision, reason })}
      />
      <DayDetailDrawer employeeId={drill?.emp ?? null} date={drill?.date ?? null} onClose={() => setDrill(null)} />
      <RegularizationForm
        open={!!reg}
        onClose={() => setReg(null)}
        employeeId={reg?.employee.id}
        employeeName={reg?.employee.name}
        defaultDate={reg?.work_date}
        defaultType={reg?.type === 'no_show' ? 'missed_both' : 'missed_out'}
      />
    </div>
  );
}
