import { pathAvailable } from '@/auth/modules';
import { useAuth, usePermissions } from '@/auth/store';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ChevronDown, ChevronsDownUp, ChevronsUpDown, Pencil } from 'lucide-react';
import { Alert, Avatar, Badge, Button, Card, DescriptionList, ErrorState, Skeleton } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { formatDate, titleCase } from '@/lib/utils';
import { EmployeeCredentialsPanel, EmployeeDocumentsPanel } from '@/modules/compliance/components/EmployeePanels';
import { useEmployee, useEmployeeHistory } from '../api';
import { ACTION_LABEL, LIFECYCLE_LABEL, type EmployeeDetail, type LifecycleAction } from '../types';
import { useEmploymentTypeOptions } from '../employmentTypes';
import { HistorySection } from '../components/ProfileSections';
import { LifecycleModal } from '../components/LifecycleModal';
import { ActivationPanel } from '../components/ActivationPanel';
import { CollapsibleSection, useSectionState } from '../profile/Collapsible';
import { directoryStatus } from '../profile/status';
import { mergeExtras, useEmployeeExtras, type EmployeeExtras } from '../profile/api';
import {
  AddressInfo,
  BankInfo,
  CompensationInfo,
  ContactInfo,
  FamilyInfo,
  JobInfo,
  PayrollInfo,
  ShiftInfo,
  StatutoryInfo,
  UserInfo,
  WORK_PREFERENCE_LABEL,
  WorkScheduleInfo,
  useShiftLabel,
  useWorkSchedule,
} from '../profile/sections';

const SECTION_KEYS = ['contact', 'address', 'family', 'payroll', 'statutory', 'compensation', 'bank', 'shift', 'schedule', 'job', 'user', 'documents', 'credentials', 'history'];

const STAFF_CATEGORY_LABEL: Record<EmployeeDetail['staff_category'], string> = { clinical: 'Clinical', non_clinical: 'Non-clinical', support: 'Support' };

export function EmployeeProfilePage() {
  const { id = '' } = useParams();
  const { data: e, isLoading, error, refetch } = useEmployee(id);
  const extras = useEmployeeExtras(id);
  const [sp] = useSearchParams();
  // Old deep links used ?tab=documents|credentials|history|personal|employment.
  const tab = sp.get('tab');
  const initial = tab === 'personal' ? 'contact' : tab === 'employment' ? 'job' : tab && SECTION_KEYS.includes(tab) ? tab : 'contact';
  const { open, toggle, expandAll, collapseAll } = useSectionState(SECTION_KEYS, [initial]);
  const history = useEmployeeHistory(open.history ? id : undefined);
  const [action, setAction] = useState<LifecycleAction | null>(null);

  if (isLoading)
    return (
      <div className="space-y-4">
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  if (error || !e)
    return (
      <Card>
        <ErrorState message={apiErrorMessage(error)} onRetry={refetch} />
      </Card>
    );

  const x = mergeExtras(e, extras.data);
  const showCredentials = e.staff_category === 'clinical' && pathAvailable('/compliance', useAuth.getState().user?.modules);

  return (
    <div className="min-w-0">
      <Link to="/employees" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-ink">
        <ArrowLeft className="h-4 w-4" /> View Employee
      </Link>

      <HeaderCard e={e} x={x} onAction={setAction} />

      {e.lifecycle_state === 'pre_boarding' && e.viewer.can_edit_personal && (
        <div className="mb-6">
          <ActivationPanel employee={e} />
        </div>
      )}

      <Card className="mb-6">
        <SummaryList e={e} x={x} />
      </Card>

      <ProfileSectionsList e={e} x={x} open={open} toggle={toggle} expandAll={expandAll} collapseAll={collapseAll} history={history} showCredentials={showCredentials} />

      <LifecycleModal employee={e} action={action} onClose={() => setAction(null)} />
    </div>
  );
}

function HeaderCard({ e, x, onAction }: { e: EmployeeDetail; x?: EmployeeExtras; onAction: (a: LifecycleAction) => void }) {
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const canEdit = e.viewer.can_edit_personal || e.viewer.can_edit_core;
  const st = directoryStatus(e.lifecycle_state);

  useEffect(() => {
    if (!menu) return;
    const close = (ev: MouseEvent) => ev.target instanceof Node && !menuRef.current?.contains(ev.target) && setMenu(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menu]);

  return (
    <Card className="mb-6">
      <div className="flex flex-wrap items-start gap-4 sm:gap-5">
        <Avatar name={e.full_name} src={e.photo_url} size="xl" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="break-words text-xl font-semibold text-ink">{e.full_name}</h1>
            <span title={LIFECYCLE_LABEL[e.lifecycle_state]}>
              <Badge tone={st.tone}>{st.label}</Badge>
            </span>
            {st.key === 'active' && e.lifecycle_state !== 'confirmed' && <Badge tone="blue">{LIFECYCLE_LABEL[e.lifecycle_state]}</Badge>}
            {e.staff_category === 'clinical' && (
              <Badge tone={e.clinical_access === 'active' ? 'teal' : e.clinical_access === 'blocked' ? 'red' : 'amber'}>
                Clinical · {titleCase(e.clinical_access === 'active' ? 'access active' : e.clinical_access)}
              </Badge>
            )}
          </div>
          <p className="mt-1 text-sm text-ink-soft">{x?.jobTitle || e.designation}</p>
          <p className="mt-0.5 text-xs text-ink-muted">
            {e.employee_code ?? 'Code assigned on activation'} · {e.department} · {e.facility}
          </p>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          {canEdit && e.lifecycle_state !== 'separated' && (
            <Link to={`/employees/${e.id}/edit`}>
              <Button variant="outline" icon={<Pencil className="h-4 w-4" />}>
                Edit
              </Button>
            </Link>
          )}
          {e.allowed_actions.length > 0 && (
            <div className="relative" ref={menuRef}>
              <Button onClick={() => setMenu((v) => !v)} aria-haspopup="menu" aria-expanded={menu}>
                Employment action <ChevronDown className="h-4 w-4" />
              </Button>
              {menu && (
                <div className="absolute right-0 z-10 mt-2 w-56 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-lg" role="menu">
                  {e.allowed_actions.map((a) => (
                    <button
                      key={a}
                      role="menuitem"
                      className={`block w-full px-4 py-2 text-left text-sm hover:bg-slate-50 ${['terminate', 'suspend'].includes(a) ? 'text-red-600' : 'text-ink'}`}
                      onClick={() => {
                        setMenu(false);
                        onAction(a);
                      }}
                    >
                      {ACTION_LABEL[a]}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      {!!e.scheduled_changes?.length && (
        <div className="mt-4 space-y-2">
          {e.scheduled_changes.map((s) => (
            <Alert
              key={s.id}
              tone={s.status === 'pending_approval' ? 'amber' : 'blue'}
              title={`${s.status === 'pending_approval' ? 'Pending approval' : 'Scheduled'}: ${titleCase(s.action)} on ${formatDate(s.effective_date)}`}
            >
              {s.summary}
            </Alert>
          ))}
        </div>
      )}
    </Card>
  );
}

function SummaryList({ e, x }: { e: EmployeeDetail; x?: EmployeeExtras }) {
  const types = useEmploymentTypeOptions();
  const shift = useShiftLabel(e);
  const ws = useWorkSchedule(e, true);
  return (
    <DescriptionList
      items={[
        { label: 'Employee ID', value: e.employee_code ?? 'Assigned on activation' },
        { label: 'Work Location', value: e.facility || e.work_location || '—' },
        { label: 'Gender', value: titleCase(e.gender) || '—' },
        { label: 'Date of Birth', value: e.dob ? formatDate(e.dob) : '—' },
        { label: 'Employee Type', value: types.labelOf(e.employment_type) },
        { label: 'Employee Category', value: x?.category || STAFF_CATEGORY_LABEL[e.staff_category] },
        { label: 'Organisation / Department', value: `${e.facility} / ${e.department}` },
        { label: 'Sub-department', value: x?.subDepartment || '—' },
        { label: 'Start Date', value: formatDate(e.date_of_joining) },
        { label: 'Shift', value: shift },
        { label: 'Work Schedule Policy', value: ws.loading ? '…' : (ws.schedule?.name ?? 'Company default') },
        { label: 'Attendance Source', value: x?.attendanceSource ? titleCase(x.attendanceSource.replace(/_/g, ' ')) : 'Company default' },
        { label: 'Work Preference', value: x?.workPreference ? (WORK_PREFERENCE_LABEL[x.workPreference] ?? titleCase(x.workPreference)) : '—' },
        { label: 'Reports To', value: e.reporting_manager ? `${e.reporting_manager.name}${e.reporting_manager.employee_code ? ` (${e.reporting_manager.employee_code})` : ''}` : '—' },
        { label: 'Job Title', value: x?.jobTitle || e.designation },
      ]}
    />
  );
}

function ProfileSectionsList({
  e,
  x,
  open,
  toggle,
  expandAll,
  collapseAll,
  history,
  showCredentials,
}: {
  e: EmployeeDetail;
  x?: EmployeeExtras;
  open: Record<string, boolean>;
  toggle: (k: string) => void;
  expandAll: () => void;
  collapseAll: () => void;
  history: ReturnType<typeof useEmployeeHistory>;
  showCredentials: boolean;
}) {
  const { can } = usePermissions();
  const canPayroll = can(['payroll.view', 'payroll.structure.manage', 'payroll.run']);
  const canBank = can(['payroll.bank.view', 'payroll.disburse']);
  const self = e.viewer.is_self;
  const sec = (key: string, title: string, body: ReactNode, subtitle?: string) => (
    <CollapsibleSection key={key} id={key} title={title} subtitle={subtitle} open={!!open[key]} onToggle={() => toggle(key)}>
      {body}
    </CollapsibleSection>
  );

  return (
    <div className="min-w-0">
      <div className="mb-3 flex flex-wrap items-center justify-end gap-2">
        <Button variant="outline" size="sm" icon={<ChevronsUpDown className="h-3.5 w-3.5" />} onClick={expandAll}>
          Expand all
        </Button>
        <Button variant="outline" size="sm" icon={<ChevronsDownUp className="h-3.5 w-3.5" />} onClick={collapseAll}>
          Collapse all
        </Button>
      </div>
      <div className="space-y-3">
        {sec('contact', 'Contact Information', <ContactInfo e={e} />)}
        {sec('address', 'Address Information', <AddressInfo e={e} x={x} />)}
        {sec('family', 'Family Information', <FamilyInfo e={e} x={x} />)}
        {sec('payroll', 'Payroll Information', <PayrollInfo id={e.id} enabled={!!open.payroll} canSee={canPayroll} />, 'Payroll inclusion, HRA, batch, PT, PF and TDS')}
        {sec('statutory', 'PAN / Aadhaar / PF / ESI', <StatutoryInfo e={e} x={x} />, 'Masked for your role')}
        {sec('compensation', 'Compensation Information', <CompensationInfo id={e.id} enabled={!!open.compensation} canSee={canPayroll || self} />)}
        {sec('bank', 'Bank Information', <BankInfo e={e} enabled={!!open.bank} canSee={canBank} />, 'Masked — bank changes go through Payroll verification')}
        {sec('shift', 'Shift Information', <ShiftInfo e={e} enabled={!!open.shift} />)}
        {sec('schedule', 'Work Schedule', <WorkScheduleInfo e={e} x={x} enabled={!!open.schedule} />)}
        {sec('job', 'Job Description & Assets', <JobInfo e={e} x={x} />)}
        {x?.activated && sec('user', 'User Information', <UserInfo e={e} x={x} />)}
        {sec('documents', 'Documents', <EmployeeDocumentsPanel employeeId={e.id} />)}
        {showCredentials && sec('credentials', 'Credentials (clinical)', <EmployeeCredentialsPanel employeeId={e.id} />)}
        {sec('history', 'History', <HistorySection events={history.data} loading={history.isLoading} />)}
      </div>
    </div>
  );
}

export default EmployeeProfilePage;
