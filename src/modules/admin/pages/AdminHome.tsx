import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  BookUser,
  Building2,
  Database,
  FileText,
  FormInput,
  GitBranch,
  KeyRound,
  Network,
  Plug,
  ScrollText,
  Settings,
  SlidersHorizontal,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { Alert, Badge, Card, ErrorState, PageHeader, Skeleton } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { useAdminSummary } from '../api';
import type { AdminSummary } from '../types';

interface Area {
  to: string;
  title: string;
  description: string;
  icon: LucideIcon;
  permission: string | string[];
  stat: (s: AdminSummary) => string;
  warn?: (s: AdminSummary) => string | null;
}

const AREAS: Area[] = [
  { to: '/admin/facilities', title: 'Facilities', description: 'Hospitals, clinics, geo-fences, holiday calendars.', icon: Building2, permission: 'admin.facilities.manage', stat: (s) => `${s.facilities} facilities`, warn: (s) => (s.facilities_incomplete ? `${s.facilities_incomplete} with incomplete setup` : null) },
  { to: '/admin/org', title: 'Org structure', description: 'Departments, designations and grades.', icon: Network, permission: 'admin.master.manage', stat: (s) => `${s.departments} departments` },
  { to: '/admin/master', title: 'Master data', description: 'Employment types, document types, banks, reason codes…', icon: Database, permission: 'admin.master.manage', stat: (s) => `${s.master_types} lists · ${s.master_values} values` },
  { to: '/admin/policies', title: 'Policies', description: 'Attendance, overtime, leave, probation & payroll rules by scope.', icon: SlidersHorizontal, permission: 'admin.policies.manage', stat: (s) => `${s.policies} in force`, warn: (s) => (s.policies_scheduled ? `${s.policies_scheduled} scheduled change(s)` : null) },
  { to: '/admin/workflows', title: 'Workflows', description: 'Approval chains with conditions and escalation.', icon: GitBranch, permission: 'admin.workflows.manage', stat: (s) => `${s.workflows} workflows`, warn: (s) => (s.workflows_draft ? `${s.workflows_draft} with unpublished changes` : null) },
  { to: '/admin/templates', title: 'Templates', description: 'Notification and document templates with merge fields.', icon: FileText, permission: 'admin.templates.manage', stat: (s) => `${s.templates} templates`, warn: (s) => (s.templates_draft ? `${s.templates_draft} draft(s)` : null) },
  { to: '/admin/users', title: 'Users', description: 'Accounts, role assignment, MFA, lock/unlock.', icon: Users, permission: 'admin.users.manage', stat: (s) => `${s.users} users · ${s.users_mfa} with MFA`, warn: (s) => (s.users_locked ? `${s.users_locked} locked/disabled` : null) },
  { to: '/admin/roles', title: 'Roles & permissions', description: 'Permission matrix, custom roles and data scope.', icon: KeyRound, permission: 'admin.roles.manage', stat: (s) => `${s.roles} roles · ${s.custom_roles} custom` },
  { to: '/admin/custom-fields', title: 'Custom fields', description: 'Extra fields on approved forms, with validation.', icon: FormInput, permission: 'admin.customfields.manage', stat: (s) => `${s.custom_fields} active fields` },
  { to: '/admin/directors', title: 'Directors contacts', description: "Permission-controlled directors' contact book.", icon: BookUser, permission: 'admin.directors.manage', stat: (s) => `${s.directors} active contacts` },
  { to: '/admin/settings', title: 'Settings & security', description: 'Branding, localisation, password policy, SSO, retention.', icon: Settings, permission: 'admin.settings.manage', stat: (s) => `${s.retention_rules} retention rules` },
  { to: '/admin/settings?tab=integrations', title: 'Integrations', description: 'SMS, email, WhatsApp, bank, accounting, kiosks.', icon: Plug, permission: ['admin.integrations.manage', 'admin.settings.manage'], stat: (s) => `${s.integrations} connections`, warn: (s) => (s.integrations_unhealthy ? `${s.integrations_unhealthy} degraded / failing` : null) },
  { to: '/admin/audit', title: 'Audit log', description: 'Who changed what, when — with before/after.', icon: ScrollText, permission: 'audit.view', stat: () => 'Append-only' },
];

export default function AdminHome() {
  const { can } = usePermissions();
  const { data, isLoading, error, refetch } = useAdminSummary();
  const areas = AREAS.filter((a) => can(a.permission));

  return (
    <div>
      <PageHeader title="Company administration" subtitle="Configure the platform once — every module follows these settings, policies and workflows." />
      {data && data.integrations_unhealthy > 0 && can(['admin.integrations.manage', 'admin.settings.manage']) && (
        <Alert tone="amber" title="Integration health needs attention" className="mb-4">
          {data.integrations_unhealthy} connection(s) are degraded or failing. Dependent messages are queued and retried.{' '}
          <Link to="/admin/settings?tab=integrations" className="font-medium underline">
            Review integrations
          </Link>
        </Alert>
      )}
      {error ? (
        <Card>
          <ErrorState message={apiErrorMessage(error)} onRetry={() => refetch()} />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {areas.map((a) => {
            const warn = data && a.warn ? a.warn(data) : null;
            return (
              <Link key={a.to} to={a.to} className="group rounded-xl border border-slate-200 bg-white p-5 shadow-card transition hover:border-brand-300 hover:shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                <div className="flex items-start gap-4">
                  <span className="rounded-lg bg-brand-50 p-2.5 text-brand-600">
                    <a.icon className="h-5 w-5" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-ink group-hover:text-brand-700">{a.title}</p>
                    <p className="mt-0.5 text-sm text-ink-muted">{a.description}</p>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      {isLoading || !data ? <Skeleton className="h-5 w-32" /> : <Badge tone="blue">{a.stat(data)}</Badge>}
                      {warn && (
                        <Badge tone="amber" icon={<AlertTriangle className="h-3 w-3" aria-hidden />}>
                          {warn}
                        </Badge>
                      )}
                    </div>
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
