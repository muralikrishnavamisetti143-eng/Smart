/** Module-local building blocks shared by ESS screens. */
import type { ReactNode } from 'react';
import { ArrowDown, ArrowUp, Equal, Flame } from 'lucide-react';
import { Badge, Card, Skeleton, StatusBadge, type Tone } from '@/components/ui';
import type { Option } from '@/components/ui';
import { titleCase } from '@/lib/utils';

/* ---------------- Status chips for ESS-specific workflows ---------------- */
const ESS_STATUS: Record<string, { label: string; tone: Tone }> = {
  // tickets
  open: { label: 'Open', tone: 'blue' },
  assigned: { label: 'Assigned', tone: 'blue' },
  in_progress: { label: 'In progress', tone: 'blue' },
  awaiting_info: { label: 'Awaiting your info', tone: 'amber' },
  resolved: { label: 'Resolved', tone: 'green' },
  closed: { label: 'Closed', tone: 'gray' },
  // cases
  submitted: { label: 'Submitted', tone: 'amber' },
  under_review: { label: 'Under review', tone: 'blue' },
  action_taken: { label: 'Action taken', tone: 'green' },
  // separation
  pending_manager: { label: 'Awaiting manager', tone: 'amber' },
  pending_hr: { label: 'Awaiting HR', tone: 'amber' },
  approved: { label: 'Approved — in clearance', tone: 'teal' },
  completed: { label: 'Completed', tone: 'green' },
  withdrawn: { label: 'Withdrawn', tone: 'gray' },
  // clearance
  pending: { label: 'Pending', tone: 'amber' },
  waived: { label: 'Waived', tone: 'gray' },
};

/** StatusBadge with ESS-specific labels. `agentView` rewords "awaiting your info" for agents. */
export function EssStatus({ status, agentView, plain }: { status?: string | null; agentView?: boolean; plain?: boolean }) {
  if (!status) return <StatusBadge status={null} />;
  const m = ESS_STATUS[status];
  if (!m || plain) return <StatusBadge status={status} />;
  const label = status === 'awaiting_info' && agentView ? 'Awaiting requester' : m.label;
  return <StatusBadge status={status} label={label} tone={m.tone} />;
}

export function PriorityBadge({ priority }: { priority: string }) {
  const map: Record<string, { tone: Tone; icon: ReactNode }> = {
    urgent: { tone: 'red', icon: <Flame className="h-3 w-3" aria-hidden /> },
    high: { tone: 'amber', icon: <ArrowUp className="h-3 w-3" aria-hidden /> },
    medium: { tone: 'blue', icon: <Equal className="h-3 w-3" aria-hidden /> },
    low: { tone: 'gray', icon: <ArrowDown className="h-3 w-3" aria-hidden /> },
  };
  const m = map[priority] ?? map.medium!;
  return (
    <Badge tone={m.tone} icon={m.icon}>
      {titleCase(priority)}
    </Badge>
  );
}

export function ConfidentialityBadge({ level }: { level: string }) {
  if (level === 'normal') return <Badge tone="gray">Normal</Badge>;
  return <Badge tone={level === 'anonymous' ? 'purple' : 'red'}>{titleCase(level)}</Badge>;
}

/* ---------------- Skeletons ---------------- */
export function ListSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4">
          <Skeleton className="h-9 w-9 rounded-full" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-3 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function DetailSkeleton() {
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <Card className="space-y-3 lg:col-span-2">
        <Skeleton className="h-6 w-2/3" />
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-24 w-full" />
      </Card>
      <Card className="space-y-3">
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-4 w-1/3" />
      </Card>
    </div>
  );
}

/* ---------------- Reference data ---------------- */
export const HELPDESK_SUBCATEGORIES: Record<'IT' | 'HR', string[]> = {
  IT: ['Hardware', 'Software / HIS', 'Network & Wi-Fi', 'Email & Accounts', 'Access request', 'Printer', 'Kiosk / ID card', 'Other'],
  HR: ['Payroll query', 'Leave & attendance', 'Letters & certificates', 'Policy clarification', 'Benefits & insurance', 'Personal / confidential', 'Other'],
};

export const PRIORITY_OPTIONS: Option[] = [
  { value: 'low', label: 'Low — no impact on work' },
  { value: 'medium', label: 'Medium — workaround available' },
  { value: 'high', label: 'High — blocks my work' },
  { value: 'urgent', label: 'Urgent — affects patient care' },
];

export const CASE_CATEGORIES: Option[] = [
  'Workplace conduct',
  'Facilities & safety',
  'Patient-care process',
  'Workload & staffing',
  'Pay & benefits',
  'Canteen & amenities',
  'IT & equipment',
  'Training & development',
  'Other',
].map((v) => ({ value: v, label: v }));

export const REASON_CATEGORIES: Option[] = [
  { value: 'better_opportunity', label: 'Better opportunity' },
  { value: 'higher_studies', label: 'Higher studies' },
  { value: 'relocation', label: 'Relocation' },
  { value: 'personal_family', label: 'Personal / family' },
  { value: 'health', label: 'Health' },
  { value: 'compensation', label: 'Compensation' },
  { value: 'work_environment', label: 'Work environment' },
  { value: 'retirement', label: 'Retirement' },
  { value: 'other', label: 'Other' },
];

export const reasonLabel = (v?: string) => REASON_CATEGORIES.find((r) => r.value === v)?.label ?? titleCase(v);

/** Friendly module names for the approvals inbox filter. */
export const MODULE_LABELS: Record<string, string> = {
  leave: 'Leave',
  attendance: 'Regularization',
  regularization: 'Regularization',
  roster: 'Shift swap',
  shift_swap: 'Shift swap',
  payroll: 'Payroll',
  reimbursement: 'Reimbursement',
  travel: 'Travel',
  recruitment: 'Requisition',
  requisition: 'Requisition',
  core_hr: 'Change request',
  change_request: 'Change request',
  separation: 'Separation',
  performance: 'Performance',
  compliance: 'Compliance',
};
export const moduleLabel = (m?: string) => (m ? MODULE_LABELS[m] ?? titleCase(m) : '—');
