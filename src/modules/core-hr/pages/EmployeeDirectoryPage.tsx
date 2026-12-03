import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Download, Plus, Upload, Users, Stethoscope, Hourglass, DoorOpen, UserX, Inbox } from 'lucide-react';
import { toast } from 'sonner';
import { usePermissions } from '@/auth/store';
import { Can } from '@/auth/guards';
import { useDepartments, useDesignations, useFacilities, toOptions } from '@/api/lookups';
import { Avatar, Button, DataTable, EmptyState, FilterBar, PageHeader, SearchInput, Select, StatCard, StatusBadge, type Column } from '@/components/ui';
import { downloadText, formatDate, toCsv } from '@/lib/utils';
import { apiErrorMessage } from '@/lib/http';
import { coreApi, useEmployees, useEmployeeStats } from '../api';
import { EMPLOYMENT_TYPE_LABEL, LIFECYCLE_LABEL, type EmployeeListItem, type LifecycleState } from '../types';

export function EmployeeDirectoryPage() {
  const navigate = useNavigate();
  const { can } = usePermissions();
  const [sp, setSp] = useSearchParams();
  const [q, setQ] = useState(sp.get('q') ?? '');
  const params = {
    q: q || undefined,
    facility: sp.get('facility') || undefined,
    department: sp.get('department') || undefined,
    designation: sp.get('designation') || undefined,
    status: sp.get('status') || undefined,
    type: sp.get('type') || undefined,
    sort: sp.get('sort') || 'full_name',
    page: Number(sp.get('page') ?? 1),
    page_size: 20,
  };
  const set = (k: string, v?: string) => {
    const next = new URLSearchParams(sp);
    if (v) next.set(k, v);
    else next.delete(k);
    if (k !== 'page') next.delete('page');
    setSp(next, { replace: true });
  };

  const { data, isLoading, error, refetch, isFetching } = useEmployees(params);
  const stats = useEmployeeStats(can('employee.edit'));
  const facilities = useFacilities();
  const departments = useDepartments(params.facility);
  const designations = useDesignations();
  const [exporting, setExporting] = useState(false);

  const exportCsv = async () => {
    setExporting(true);
    try {
      const rows = await coreApi.exportAll(params);
      downloadText(
        `employees-${new Date().toISOString().slice(0, 10)}.csv`,
        toCsv(
          rows.map((r) => ({ ...r, lifecycle_state: LIFECYCLE_LABEL[r.lifecycle_state], employment_type: EMPLOYMENT_TYPE_LABEL[r.employment_type] ?? r.employment_type })),
          [
            { key: 'employee_code', label: 'Employee code' },
            { key: 'full_name', label: 'Name' },
            { key: 'designation', label: 'Designation' },
            { key: 'department', label: 'Department' },
            { key: 'facility', label: 'Facility' },
            { key: 'employment_type', label: 'Employment type' },
            { key: 'lifecycle_state', label: 'Status' },
            { key: 'work_email', label: 'Official email' },
            { key: 'date_of_joining', label: 'Date of joining' },
          ],
        ),
      );
      toast.success(`Exported ${rows.length} employees`);
    } catch (e) {
      toast.error(apiErrorMessage(e));
    } finally {
      setExporting(false);
    }
  };

  const columns: Column<EmployeeListItem>[] = [
    {
      key: 'full_name',
      header: 'Employee',
      sortable: true,
      cell: (r) => (
        <div className="flex items-center gap-3">
          <Avatar name={r.full_name} src={r.photo_url} size="sm" />
          <div className="min-w-0">
            <p className="truncate font-medium text-ink">{r.full_name}</p>
            <p className="text-xs text-ink-muted">{r.employee_code ?? 'Code on activation'}</p>
          </div>
        </div>
      ),
    },
    { key: 'designation', header: 'Designation', cell: (r) => r.designation },
    { key: 'department', header: 'Department', cell: (r) => <span>{r.department}<span className="block text-xs text-ink-muted">{r.facility}</span></span> },
    { key: 'employment_type', header: 'Type', cell: (r) => EMPLOYMENT_TYPE_LABEL[r.employment_type] ?? r.employment_type },
    { key: 'date_of_joining', header: 'Joined', sortable: true, cell: (r) => formatDate(r.date_of_joining) },
    { key: 'lifecycle_state', header: 'Status', cell: (r) => <StatusBadge status={r.lifecycle_state} label={LIFECYCLE_LABEL[r.lifecycle_state]} /> },
  ];

  return (
    <div>
      <PageHeader
        title="Employees"
        subtitle="The single employee master every module reads from."
        actions={
          <>
            <Can permission="employee.export">
              <Button variant="outline" icon={<Download className="h-4 w-4" />} loading={exporting} onClick={exportCsv}>
                Export
              </Button>
            </Can>
            <Can permission="employee.import">
              <Link to="/employees/import">
                <Button variant="outline" icon={<Upload className="h-4 w-4" />}>
                  Bulk import
                </Button>
              </Link>
            </Can>
            <Can permission="employee.create">
              <Link to="/employees/new">
                <Button icon={<Plus className="h-4 w-4" />}>Add employee</Button>
              </Link>
            </Can>
          </>
        }
      />

      {stats.data && (
        <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          <StatCard label="Active headcount" value={stats.data.total} icon={Users} onClick={() => set('status')} />
          <StatCard label="Clinical staff" value={stats.data.clinical} icon={Stethoscope} tone="green" />
          <StatCard label="On probation" value={stats.data.probation} hint={`${stats.data.probation_due_soon} due within 45 days`} icon={Hourglass} tone="amber" onClick={() => set('status', 'probation')} />
          <StatCard label="On notice" value={stats.data.on_notice} icon={DoorOpen} tone="purple" onClick={() => set('status', 'on_notice')} />
          <StatCard label="Suspended" value={stats.data.suspended} icon={UserX} tone="red" onClick={() => set('status', 'suspended')} />
          <StatCard label="Change requests" value={stats.data.pending_change_requests} hint="Pending HR decision" icon={Inbox} tone="gray" onClick={() => navigate('/change-requests')} />
        </div>
      )}

      <FilterBar>
        <SearchInput
          value={q}
          onChange={(v) => {
            setQ(v);
            set('q', v || undefined);
          }}
          placeholder="Search name, code or email"
          className="min-w-[240px] flex-1"
        />
        <Select value={params.facility ?? ''} onChange={(e) => set('facility', e.target.value)} options={toOptions(facilities.data)} placeholder="All facilities" aria-label="Facility" />
        <Select value={params.department ?? ''} onChange={(e) => set('department', e.target.value)} options={toOptions(departments.data)} placeholder="All departments" aria-label="Department" />
        <Select value={params.designation ?? ''} onChange={(e) => set('designation', e.target.value)} options={toOptions(designations.data)} placeholder="All designations" aria-label="Designation" />
        <Select
          value={params.type ?? ''}
          onChange={(e) => set('type', e.target.value)}
          options={Object.entries(EMPLOYMENT_TYPE_LABEL).map(([value, label]) => ({ value, label }))}
          placeholder="All types"
          aria-label="Employment type"
        />
        <Select
          value={params.status ?? ''}
          onChange={(e) => set('status', e.target.value)}
          options={(Object.keys(LIFECYCLE_LABEL) as LifecycleState[]).map((s) => ({ value: s, label: LIFECYCLE_LABEL[s] }))}
          placeholder="Current staff"
          aria-label="Status"
        />
      </FilterBar>

      <DataTable
        columns={columns}
        rows={data?.items}
        rowKey={(r) => r.id}
        loading={isLoading}
        error={error ? apiErrorMessage(error) : null}
        onRetry={refetch}
        onRowClick={(r) => navigate(`/employees/${r.id}`)}
        page={data?.page}
        pageSize={data?.page_size}
        total={data?.total}
        onPageChange={(p) => set('page', String(p))}
        sort={params.sort}
        onSortChange={(s) => set('sort', s)}
        empty={
          <EmptyState
            title={isFetching ? 'Searching…' : 'No employees match these filters'}
            description="Try clearing a filter, or add a new employee."
            action={
              <Button variant="outline" onClick={() => setSp(new URLSearchParams(), { replace: true })}>
                Clear filters
              </Button>
            }
          />
        }
      />
    </div>
  );
}
