import { useState } from 'react';
import { useEmploymentTypeOptions } from '../employmentTypes';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ChevronDown, Download, FileClock, Plus, SlidersHorizontal, Upload, UserCheck, UserMinus } from 'lucide-react';
import { toast } from 'sonner';
import { usePermissions } from '@/auth/store';
import { Can } from '@/auth/guards';
import { useDepartments, useDesignations, useFacilities, toOptions } from '@/api/lookups';
import { Avatar, Badge, Button, DataTable, EmptyState, PageHeader, SearchInput, Select, type Column } from '@/components/ui';
import { cn, downloadText, formatDate, toCsv } from '@/lib/utils';
import { apiErrorMessage } from '@/lib/http';
import { coreApi, useEmployees, useEmployeeStats, type EmployeeStats } from '../api';
import { LIFECYCLE_LABEL, type EmployeeListItem, type LifecycleState } from '../types';
import { BUCKET_STATUS, directoryStatus, type DirectoryBucket } from '../profile/status';
import { RowActions } from '../profile/RowActions';

/** Stats keys added for the "View Employee" tiles (older backends only have total / on_notice / pre_boarding). */
type DirectoryStats = EmployeeStats & { active?: number; exit_in_process?: number; draft?: number };

/** Job title when the list item carries one (HR rebuild field), else the designation. */
function titleOf(r: EmployeeListItem): string {
  const rec = r as unknown as Record<string, unknown>;
  const t = rec.jobTitle ?? rec.job_title;
  return typeof t === 'string' && t.trim() ? t : r.designation;
}

const TILES: { key: DirectoryBucket; label: string; icon: typeof UserCheck; ring: string; iconCls: string }[] = [
  { key: 'active', label: 'ACTIVE', icon: UserCheck, ring: 'ring-emerald-400 border-emerald-300', iconCls: 'bg-emerald-50 text-emerald-600' },
  { key: 'exit', label: 'EXIT IN PROCESS', icon: UserMinus, ring: 'ring-amber-400 border-amber-300', iconCls: 'bg-amber-50 text-amber-600' },
  { key: 'draft', label: 'DRAFT', icon: FileClock, ring: 'ring-slate-400 border-slate-300', iconCls: 'bg-slate-100 text-slate-600' },
];

export function EmployeeDirectoryPage() {
  const employmentTypes = useEmploymentTypeOptions();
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
  const activeFilterCount = [params.facility, params.department, params.designation, params.type, params.status && !Object.values(BUCKET_STATUS).includes(params.status) ? params.status : undefined].filter(Boolean).length;
  const [showFilters, setShowFilters] = useState(activeFilterCount > 0);

  const s: DirectoryStats | undefined = stats.data;
  const counts: Record<DirectoryBucket, number | undefined> = {
    active: s ? (s.active ?? s.total) : undefined,
    exit: s ? (s.exit_in_process ?? s.on_notice) : undefined,
    draft: s ? (s.draft ?? s.pre_boarding) : undefined,
  };
  const activeBucket = (Object.keys(BUCKET_STATUS) as DirectoryBucket[]).find((b) => BUCKET_STATUS[b] === params.status);

  const exportCsv = async () => {
    setExporting(true);
    try {
      const rows = await coreApi.exportAll(params);
      downloadText(
        `employees-${new Date().toISOString().slice(0, 10)}.csv`,
        toCsv(
          rows.map((r) => ({
            ...r,
            job_title: titleOf(r),
            lifecycle_state: LIFECYCLE_LABEL[r.lifecycle_state],
            status: directoryStatus(r.lifecycle_state).label,
            employment_type: employmentTypes.labelOf(r.employment_type),
          })),
          [
            { key: 'employee_code', label: 'Employee code' },
            { key: 'full_name', label: 'Name' },
            { key: 'job_title', label: 'Title' },
            { key: 'designation', label: 'Designation' },
            { key: 'department', label: 'Department' },
            { key: 'facility', label: 'Facility' },
            { key: 'employment_type', label: 'Employment type' },
            { key: 'status', label: 'Status' },
            { key: 'lifecycle_state', label: 'Lifecycle state' },
            { key: 'work_email', label: 'Official email' },
            { key: 'date_of_joining', label: 'Start date' },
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
    { key: 'image', header: 'Image', className: 'w-14', cell: (r) => <Avatar name={r.full_name} src={r.photo_url} size="md" /> },
    { key: 'employee_code', header: 'Emp ID', sortable: true, className: 'whitespace-nowrap', cell: (r) => <span className="font-medium text-ink">{r.employee_code ?? '—'}</span> },
    {
      key: 'full_name',
      header: 'Name',
      sortable: true,
      className: 'whitespace-nowrap',
      cell: (r) => (
        <Link to={`/employees/${r.id}`} onClick={(e) => e.stopPropagation()} className="font-medium text-brand-700 hover:underline">
          {r.full_name}
        </Link>
      ),
    },
    { key: 'title', header: 'Title', className: 'whitespace-nowrap', cell: (r) => titleOf(r) },
    { key: 'department', header: 'Department', className: 'whitespace-nowrap', cell: (r) => r.department },
    { key: 'date_of_joining', header: 'Start Date', sortable: true, className: 'whitespace-nowrap', cell: (r) => formatDate(r.date_of_joining) },
    {
      key: 'status',
      header: 'Status',
      cell: (r) => {
        const st = directoryStatus(r.lifecycle_state);
        return (
          <span title={LIFECYCLE_LABEL[r.lifecycle_state]}>
            <Badge tone={st.tone}>{st.label}</Badge>
          </span>
        );
      },
    },
    {
      key: 'action',
      header: 'Action',
      align: 'center',
      cell: (r) => (
        <RowActions
          label={`Actions for ${r.full_name}`}
          actions={[
            { label: 'View', onSelect: () => navigate(`/employees/${r.id}`) },
            { label: 'Edit', hidden: !can('employee.edit') || r.lifecycle_state === 'separated', onSelect: () => navigate(`/employees/${r.id}/edit`) },
            { label: 'Compensation', onSelect: () => navigate(`/hr/compensation?employee=${r.id}`) },
            { label: 'Bonus', onSelect: () => navigate(`/hr/bonus?employee=${r.id}`) },
          ]}
        />
      ),
    },
  ];

  return (
    <div className="min-w-0">
      <PageHeader
        title="View Employee"
        subtitle="The single employee master every module reads from."
        actions={
          <>
            <Can permission="employee.export">
              <Button variant="outline" icon={<Download className="h-4 w-4" />} loading={exporting} onClick={exportCsv}>
                Export CSV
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
        <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
          {TILES.map((t) => {
            const on = activeBucket === t.key;
            return (
              <button
                key={t.key}
                type="button"
                aria-pressed={on}
                onClick={() => set('status', on ? undefined : BUCKET_STATUS[t.key])}
                className={cn(
                  'flex w-full items-center gap-4 rounded-xl border border-slate-200 bg-white p-4 text-left shadow-card transition hover:border-brand-300 hover:shadow',
                  on && `ring-2 ${t.ring}`,
                )}
              >
                <span className={cn('rounded-lg p-2.5', t.iconCls)}>
                  <t.icon className="h-5 w-5" aria-hidden />
                </span>
                <span className="min-w-0">
                  <span className="block text-xs font-semibold tracking-wide text-ink-muted">{t.label}</span>
                  <span className="mt-0.5 block text-2xl font-semibold text-ink">{counts[t.key] ?? '—'}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <SearchInput
          value={q}
          onChange={(v) => {
            setQ(v);
            set('q', v || undefined);
          }}
          placeholder="Search name, code or email"
          className="min-w-0 flex-1 sm:min-w-[240px]"
        />
        <Button variant="outline" icon={<SlidersHorizontal className="h-4 w-4" />} aria-expanded={showFilters} onClick={() => setShowFilters((v) => !v)}>
          Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
          <ChevronDown className={cn('h-4 w-4 transition-transform', showFilters && 'rotate-180')} aria-hidden />
        </Button>
      </div>

      {showFilters && (
        <div className="mb-4 grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-card sm:grid-cols-2 lg:grid-cols-5">
          <Select value={params.facility ?? ''} onChange={(e) => set('facility', e.target.value)} options={toOptions(facilities.data)} placeholder="All facilities" aria-label="Facility" />
          <Select value={params.department ?? ''} onChange={(e) => set('department', e.target.value)} options={toOptions(departments.data)} placeholder="All departments" aria-label="Department" />
          <Select value={params.designation ?? ''} onChange={(e) => set('designation', e.target.value)} options={toOptions(designations.data)} placeholder="All designations" aria-label="Designation" />
          <Select value={params.type ?? ''} onChange={(e) => set('type', e.target.value)} options={employmentTypes.options} placeholder="All types" aria-label="Employment type" />
          <Select
            value={activeBucket ? '' : (params.status ?? '')}
            onChange={(e) => set('status', e.target.value)}
            options={(Object.keys(LIFECYCLE_LABEL) as LifecycleState[]).map((st) => ({ value: st, label: LIFECYCLE_LABEL[st] }))}
            placeholder={activeBucket ? `${TILES.find((t) => t.key === activeBucket)?.label.toLowerCase()} (tile)` : 'Current staff'}
            aria-label="Status"
          />
        </div>
      )}

      <div className="min-w-0">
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
          onSortChange={(v) => set('sort', v)}
          empty={
            <EmptyState
              title={isFetching ? 'Searching…' : 'No employees match these filters'}
              description="Try clearing a filter, or add a new employee."
              action={
                <Button
                  variant="outline"
                  onClick={() => {
                    setQ('');
                    setSp(new URLSearchParams(), { replace: true });
                  }}
                >
                  Clear filters
                </Button>
              }
            />
          }
        />
      </div>
    </div>
  );
}

export default EmployeeDirectoryPage;
