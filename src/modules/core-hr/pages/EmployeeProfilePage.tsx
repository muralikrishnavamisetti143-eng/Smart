import { pathAvailable } from '@/auth/modules';
import { useAuth } from '@/auth/store';
import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ChevronDown, Pencil } from 'lucide-react';
import { Button, Card, ErrorState, Skeleton, Tabs } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { EmployeeCredentialsPanel, EmployeeDocumentsPanel } from '@/modules/compliance/components/EmployeePanels';
import { useEmployee, useEmployeeHistory } from '../api';
import { ACTION_LABEL, type LifecycleAction } from '../types';
import { EmploymentSection, HistorySection, PersonalSection, ProfileHeader } from '../components/ProfileSections';
import { LifecycleModal } from '../components/LifecycleModal';
import { ActivationPanel } from '../components/ActivationPanel';

export function EmployeeProfilePage() {
  const { id = '' } = useParams();
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') ?? 'personal';
  const { data: e, isLoading, error, refetch } = useEmployee(id);
  const history = useEmployeeHistory(tab === 'history' ? id : undefined);
  const [action, setAction] = useState<LifecycleAction | null>(null);
  const [menu, setMenu] = useState(false);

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

  const canEdit = e.viewer.can_edit_personal || e.viewer.can_edit_core;

  return (
    <div>
      <Link to="/employees" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-ink">
        <ArrowLeft className="h-4 w-4" /> Employees
      </Link>

      <ProfileHeader
        e={e}
        actions={
          <>
            {canEdit && e.lifecycle_state !== 'separated' && (
              <Link to={`/employees/${e.id}/edit`}>
                <Button variant="outline" icon={<Pencil className="h-4 w-4" />}>
                  Edit
                </Button>
              </Link>
            )}
            {e.allowed_actions.length > 0 && (
              <div className="relative">
                <Button onClick={() => setMenu((v) => !v)} aria-haspopup="menu">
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
                          setAction(a);
                        }}
                      >
                        {ACTION_LABEL[a]}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        }
      />

      {e.lifecycle_state === 'pre_boarding' && e.viewer.can_edit_personal && (
        <div className="mb-6">
          <ActivationPanel employee={e} />
        </div>
      )}

      <Tabs
        className="mb-6"
        value={tab}
        onChange={(k) => setSp({ tab: k }, { replace: true })}
        tabs={[
          { key: 'personal', label: 'Personal' },
          { key: 'employment', label: 'Employment' },
          { key: 'documents', label: 'Documents' },
          { key: 'credentials', label: 'Credentials', hidden: e.staff_category !== 'clinical' || !pathAvailable('/compliance', useAuth.getState().user?.modules) },
          { key: 'history', label: 'History' },
        ]}
      />

      {tab === 'personal' && <PersonalSection e={e} />}
      {tab === 'employment' && <EmploymentSection e={e} />}
      {tab === 'documents' && <EmployeeDocumentsPanel employeeId={e.id} />}
      {tab === 'credentials' && <EmployeeCredentialsPanel employeeId={e.id} />}
      {tab === 'history' && <HistorySection events={history.data} loading={history.isLoading} />}

      <LifecycleModal employee={e} action={action} onClose={() => setAction(null)} />
    </div>
  );
}
