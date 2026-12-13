/** Dashboard quick actions for every staff member. Links go to the owning modules' self-service screens. */
import { Link } from 'react-router-dom';
import { CalendarPlus, MapPin, Headset, ReceiptText, type LucideIcon } from 'lucide-react';
import { Card, CardHeader } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { pathAvailable } from '@/auth/modules';
import { cn } from '@/lib/utils';

interface QuickAction {
  label: string;
  hint: string;
  to: string;
  icon: LucideIcon;
  permission: string;
  tone: string;
}

const ACTIONS: QuickAction[] = [
  { label: 'Punch in / out', hint: 'Geo-fenced attendance', to: '/me/attendance', icon: MapPin, permission: 'self.attendance.punch', tone: 'bg-brand-50 text-brand-700' },
  { label: 'Apply leave', hint: 'Check balance & apply', to: '/me/leave', icon: CalendarPlus, permission: 'self.leave.apply', tone: 'bg-emerald-50 text-emerald-700' },
  { label: 'Payslips', hint: 'View & download', to: '/me/payslips', icon: ReceiptText, permission: 'self.payslip.view', tone: 'bg-amber-50 text-amber-800' },
  { label: 'Raise a request', hint: 'IT or HR help desk', to: '/helpdesk/new', icon: Headset, permission: 'self.requests.create', tone: 'bg-violet-50 text-violet-700' },
];

export function QuickActions({ className, title = 'Quick actions' }: { className?: string; title?: string }) {
  const { can, user } = usePermissions();
  const items = ACTIONS.filter((a) => can(a.permission) && pathAvailable(a.to, user?.modules));
  if (!items.length) return null;
  return (
    <Card className={className}>
      <CardHeader title={title} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {items.map((a) => (
          <Link
            key={a.to}
            to={a.to}
            className="group flex min-h-[88px] flex-col items-start gap-2 rounded-xl border border-slate-200 p-3 transition hover:border-brand-300 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            <span className={cn('rounded-lg p-2', a.tone)}>
              <a.icon className="h-5 w-5" aria-hidden />
            </span>
            <span>
              <span className="block text-sm font-medium text-ink group-hover:text-brand-700">{a.label}</span>
              <span className="block text-xs text-ink-muted">{a.hint}</span>
            </span>
          </Link>
        ))}
      </div>
    </Card>
  );
}

export default QuickActions;
