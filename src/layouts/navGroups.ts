/**
 * Sidebar tree. Modules contribute links under broad section labels; this file arranges them as
 * parent → group → link (e.g. Time & Attendance → Attendance → Policy Attendance).
 * Rules are matched by exact path or path prefix ('/x/*'); the first matching rule wins.
 */
import {
  Banknote,
  BarChart3,
  Briefcase,
  Building2,
  CalendarDays,
  CalendarRange,
  CircleUser,
  Clock,
  FileText,
  Fingerprint,
  GraduationCap,
  Headset,
  HelpCircle,
  KeyRound,
  Megaphone,
  MonitorSmartphone,
  Network,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  TrendingUp,
  UserPlus,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { pathAvailable } from '@/auth/modules';
import type { AppModule, NavItem } from '@/modules/types';

export interface NavNode {
  key: string;
  label: string;
  icon: LucideIcon;
  path?: string;
  children?: NavNode[];
}

const PARENTS: { label: string; icon: LucideIcon }[] = [
  // Sidebar order (after Overview): Administration, Payroll, HR, Time & Attendance, then the rest.
  { label: 'Administration', icon: Settings },
  { label: 'Payroll & Finance', icon: Wallet },
  { label: 'HR Management', icon: Users },
  { label: 'Time & Attendance', icon: Clock },
  { label: 'My Workspace', icon: CircleUser },
  { label: 'Compliance', icon: ShieldCheck },
  { label: 'Insights', icon: BarChart3 },
];
/** Section label used by modules → parent shown in the sidebar. */
const RENAMED: Record<string, string> = { People: 'HR Management' };
/** Links every employee sees; on their own they don't turn a self-service menu into a manager menu. */
const EVERYONE_PATHS = new Set(['/hr/policies']);

interface Group {
  parent: string;
  label: string;
  icon: LucideIcon;
  paths: string[];
  /** Show the group heading even when it holds a single link. */
  keep?: boolean;
}

const GROUPS: Group[] = [
  // self-service
  { parent: 'My Workspace', label: 'My Work', icon: Briefcase, paths: ['/me/profile', '/me/attendance', '/attendance/my-requests', '/me/roster', '/me/leave', '/approvals'] },
  { parent: 'My Workspace', label: 'Pay & Benefits', icon: Wallet, paths: ['/me/payslips', '/me/bank-details', '/me/reimbursements', '/me/travel'] },
  { parent: 'My Workspace', label: 'Growth & Documents', icon: GraduationCap, paths: ['/me/goals', '/me/appraisal', '/me/training', '/me/feedback', '/me/documents', '/me/credentials', '/me/sign'] },
  { parent: 'My Workspace', label: 'Help & Requests', icon: HelpCircle, paths: ['/me/requests', '/helpdesk', '/feedback', '/me/resignation'] },
  { parent: 'My Workspace', label: 'Company', icon: Building2, paths: ['/directory', '/directory/directors', '/announcements', '/notifications'] },
  // people
  {
    parent: 'HR Management',
    label: 'Employees',
    icon: Users,
    paths: ['/employees/new', '/employees', '/hr/compensation', '/hr/bonus', '/employees/import', '/hr/departments', '/org', '/hr/onboarding', '/change-requests', '/separations'],
  },
  { parent: 'HR Management', label: 'Policies Management', icon: FileText, paths: ['/hr/policies'], keep: true },
  { parent: 'HR Management', label: 'Recruitment', icon: UserPlus, paths: ['/recruitment', '/recruitment/*'] },
  { parent: 'HR Management', label: 'Performance', icon: TrendingUp, paths: ['/performance', '/performance/*'] },
  { parent: 'HR Management', label: 'Service Desk', icon: Headset, paths: ['/helpdesk/queue', '/feedback/review'] },
  // time
  {
    parent: 'Time & Attendance',
    label: 'Attendance',
    icon: Fingerprint,
    paths: ['/attendance/team', '/attendance/geo-policies', '/attendance/policy', '/attendance/geo-approvals', '/attendance/geo-reports', '/attendance/monthly', '/attendance/live', '/attendance/*'],
  },
  { parent: 'Time & Attendance', label: 'Devices', icon: MonitorSmartphone, paths: ['/devices', '/devices/*', '/enrolment', '/capture/*'] },
  { parent: 'Time & Attendance', label: 'Roster', icon: CalendarRange, paths: ['/roster', '/roster/*', '/shift-rules'] },
  { parent: 'Time & Attendance', label: 'Leave', icon: CalendarDays, paths: ['/leave', '/leave/*'] },
  // payroll
  { parent: 'Payroll & Finance', label: 'Run & batches', icon: Banknote, paths: ['/payroll/run', '/payroll/summary', '/payroll/batches', '/payroll/runs'] },
  // administration
  { parent: 'Administration', label: 'Company', icon: Building2, paths: ['/company/settings', '/company/access-rules', '/admin'] },
  { parent: 'Administration', label: 'Users & Roles', icon: KeyRound, paths: ['/admin/users', '/admin/roles'] },
  { parent: 'Administration', label: 'Announcements', icon: Megaphone, paths: ['/admin/announcements'] },
  { parent: 'Administration', label: 'Structure', icon: Network, paths: ['/admin/facilities', '/admin/org', '/admin/master', '/admin/custom-fields', '/admin/directors'] },
  { parent: 'Administration', label: 'Policies & Templates', icon: SlidersHorizontal, paths: ['/admin/policies', '/admin/workflows', '/admin/templates'] },
  { parent: 'Administration', label: 'System', icon: Settings, paths: ['/admin/settings', '/admin/audit'] },
];

function groupOf(path: string): { group: Group; index: number } | null {
  const find = (test: (rule: string) => boolean) => {
    for (const group of GROUPS) {
      const index = group.paths.findIndex(test);
      if (index >= 0) return { group, index };
    }
    return null;
  };
  // Exact matches first ('/helpdesk/queue' must not fall into a broader prefix elsewhere).
  return find((r) => r === path) ?? find((r) => r.endsWith('/*') && path.startsWith(r.slice(0, -1)));
}

const leaf = (i: NavItem): NavNode => ({ key: i.path, label: i.label, icon: i.icon, path: i.path });

export function buildNav(modules: AppModule[], can: (p?: string | string[]) => boolean, available: string[] | undefined): NavNode[] {
  const top: NavNode[] = [];
  const parents = new Map<string, { groups: Map<Group, { index: number; item: NavItem }[]>; items: NavItem[] }>();
  const sections = modules.flatMap((m) => m.nav).sort((a, b) => a.order - b.order);
  for (const section of sections) {
    for (const item of section.items) {
      if (!can(item.permission) || !pathAvailable(item.path, available)) continue;
      if (section.label === 'Overview') {
        top.push(leaf(item));
        continue;
      }
      const g = groupOf(item.path);
      const parent = g?.group.parent ?? RENAMED[section.label] ?? section.label;
      if (!parents.has(parent)) parents.set(parent, { groups: new Map(), items: [] });
      const p = parents.get(parent)!;
      if (g) p.groups.set(g.group, [...(p.groups.get(g.group) ?? []), { index: g.index, item }]);
      else p.items.push(item);
    }
  }

  const tree = PARENTS.filter((p) => parents.has(p.label)).map(({ label, icon }): NavNode => {
    const p = parents.get(label)!;
    const groups = GROUPS.filter((g) => p.groups.has(g)).map((g): NavNode => {
      const items = p.groups.get(g)!.sort((a, b) => a.index - b.index).map((x) => leaf(x.item));
      return items.length === 1 && !g.keep ? items[0]! : { key: `${label}/${g.label}`, label: g.label, icon: g.icon, children: items };
    });
    const children = [...groups, ...p.items.map(leaf)];
    // One group only: skip the extra level.
    return { key: label, label, icon, children: children.length === 1 && children[0]!.children ? children[0]!.children : children };
  });

  // Staff with self-service only (plus pages every employee reads, e.g. policies): their groups are the menu.
  const self = tree.find((n) => n.key === 'My Workspace');
  const rest = tree.filter((n) => n !== self);
  const leaves = (n: NavNode): NavNode[] => (n.path ? [n] : (n.children ?? []).flatMap(leaves));
  if (self && rest.every((n) => leaves(n).every((l) => EVERYONE_PATHS.has(l.path!)))) return [...top, ...self.children!, ...rest.flatMap(leaves)];
  return [...top, ...tree];
}

/** Path of the link that represents the current page: the longest one that contains it. */
export function activePath(nodes: NavNode[], pathname: string): string | undefined {
  const paths = nodes.flatMap(function walk(n): string[] {
    return n.path ? [n.path] : (n.children ?? []).flatMap(walk);
  });
  return paths.filter((p) => pathname === p || (p !== '/' && pathname.startsWith(`${p}/`))).sort((a, b) => b.length - a.length)[0];
}

export const containsPath = (n: NavNode, path?: string): boolean => !!path && (n.path === path || !!n.children?.some((c) => containsPath(c, path)));
