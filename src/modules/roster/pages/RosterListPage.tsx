import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CalendarPlus, Lock, XCircle } from 'lucide-react';
import { Badge, Button, DataTable, EmptyState, Field, FilterBar, FormGrid, Input, Modal, PageHeader, Select, StatusBadge, type Column } from '@/components/ui';
import { Can } from '@/auth/guards';
import { usePermissions } from '@/auth/store';
import { toOptions, useDepartments } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { dayjs, formatDateTime } from '@/lib/utils';
import { useCreateRoster, useRosters } from '../api';
import { RosterTabs } from '../components/ShiftBits';
import type { Roster } from '../types';

export function RosterListPage() {
  const nav = useNavigate();
  const { user } = usePermissions();
  const [dep, setDep] = useState('');
  const [status, setStatus] = useState('');
  const [open, setOpen] = useState(false);
  const q = useRosters({ department_id: dep || undefined, status: status || undefined });
  const deps = useDepartments();
  const clinical = (deps.data ?? []).filter((d) => d.clinical);

  const cols: Column<Roster>[] = [
    { key: 'dept', header: 'Department', cell: (r) => <span className="font-medium text-ink">{r.department_name}</span> },
    {
      key: 'period',
      header: 'Period',
      cell: (r) => (
        <span>
          {dayjs(r.start_date).format('DD MMM')} – {dayjs(r.end_date).format('DD MMM YYYY')}
          <span className="ml-2 text-xs text-ink-muted">({r.period_type === 'week' ? 'Week' : 'Month'})</span>
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      cell: (r) => (
        <span className="inline-flex items-center gap-1.5">
          <StatusBadge status={r.status} />
          {r.status === 'published' && <Lock className="h-3.5 w-3.5 text-ink-muted" aria-label="Locked" />}
        </span>
      ),
    },
    { key: 'assign', header: 'Shifts', align: 'right', cell: (r) => r.assignment_count ?? 0 },
    { key: 'staff', header: 'Staff', align: 'right', cell: (r) => r.staff_count ?? 0 },
    {
      key: 'cov',
      header: 'Coverage',
      cell: (r) =>
        r.below_min_count ? (
          <Badge tone="red" icon={<XCircle className="h-3 w-3" />}>
            {r.below_min_count} below min
          </Badge>
        ) : (
          <StatusBadge status="ok" label="All covered" />
        ),
    },
    { key: 'ver', header: 'Version', align: 'right', cell: (r) => `v${r.version}` },
    { key: 'pub', header: 'Published', cell: (r) => (r.published_at ? formatDateTime(r.published_at) : '—') },
  ];

  return (
    <div>
      <PageHeader
        title="Duty rosters"
        subtitle="Build, validate and publish department rosters. Coverage, rest and hour rules are checked on every change."
        actions={
          <Can permission="roster.edit">
            <Button icon={<CalendarPlus className="h-4 w-4" />} onClick={() => setOpen(true)}>
              New roster
            </Button>
          </Can>
        }
      />
      <RosterTabs />
      <FilterBar>
        <Select aria-label="Department" value={dep} onChange={(e) => setDep(e.target.value)} options={toOptions(clinical)} placeholder="All departments" />
        <Select
          aria-label="Status"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          options={[
            { value: 'draft', label: 'Draft' },
            { value: 'published', label: 'Published' },
          ]}
          placeholder="All statuses"
        />
      </FilterBar>
      <DataTable
        columns={cols}
        rows={q.data?.items}
        rowKey={(r) => r.id}
        loading={q.isLoading}
        error={q.isError ? apiErrorMessage(q.error) : null}
        onRetry={() => q.refetch()}
        onRowClick={(r) => nav(`/roster/${r.id}`)}
        empty={
          <EmptyState
            title="No rosters yet"
            description="Create a weekly or monthly roster for a department to start assigning shifts."
            action={
              <Can permission="roster.edit">
                <Button onClick={() => setOpen(true)}>New roster</Button>
              </Can>
            }
          />
        }
      />
      <CreateRosterModal open={open} onClose={() => setOpen(false)} defaultDept={user?.department_id} onCreated={(r) => nav(`/roster/${r.id}`)} />
    </div>
  );
}

function CreateRosterModal({ open, onClose, defaultDept, onCreated }: { open: boolean; onClose: () => void; defaultDept?: string; onCreated: (r: Roster) => void }) {
  const deps = useDepartments();
  const [department, setDepartment] = useState(defaultDept ?? '');
  const [period, setPeriod] = useState<'week' | 'month'>('week');
  const [start, setStart] = useState(dayjs().add(7, 'day').format('YYYY-MM-DD'));
  const [err, setErr] = useState<string | null>(null);
  const m = useCreateRoster();
  const submit = () => {
    setErr(null);
    m.mutate(
      { department_id: department, period_type: period, start_date: start },
      {
        onSuccess: (r) => {
          onClose();
          onCreated(r);
        },
        onError: (e) => setErr(apiErrorMessage(e)),
      },
    );
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New roster"
      description="Weekly rosters start on Monday; monthly rosters cover the calendar month."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={m.isPending} disabled={!department || !start}>
            Create draft
          </Button>
        </>
      }
    >
      <FormGrid cols={1}>
        <Field label="Department" required>
          <Select value={department} onChange={(e) => setDepartment(e.target.value)} options={toOptions((deps.data ?? []).filter((d) => d.clinical))} placeholder="Select department" />
        </Field>
        <Field label="Period" required>
          <Select
            value={period}
            onChange={(e) => setPeriod(e.target.value as 'week' | 'month')}
            options={[
              { value: 'week', label: 'Week (Mon–Sun)' },
              { value: 'month', label: 'Month' },
            ]}
          />
        </Field>
        <Field label={period === 'week' ? 'Any date in the week' : 'Any date in the month'} required>
          <Input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
        </Field>
        {err && <p className="text-sm text-red-600" role="alert">{err}</p>}
      </FormGrid>
    </Modal>
  );
}
