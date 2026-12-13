/**
 * Sidebar tree. Modules contribute links under broad section labels; this file arranges them as
 * parent → group → link (e.g. Time & Attendance → Attendance → Policy Attendance).
 * Rules are matched by exact path or path prefix ('/x/*'); the first matching rule wins.
 */
import {
  BarChart3,
  Briefcase,
  Building2,
  CalendarDays,
  CalendarRange,
  CircleUser,
  Clock,
  Fingerprint,
  GraduationCap,
  Headset,
  HelpCircle,
  KeyRound,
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
  { label: 'My Workspace', icon: CircleUser },
  { label: 'HR Management', icon: Users },
  { label: 'Time & Attendance', icon: Clock },
  { label: 'Payroll & Finance', icon: Wallet },
  { label: 'Compliance', icon: ShieldCheck },
  { label: 'Insights', icon: BarChart3 },
  { label: 'Administration', icon: Settings },
];
/** Section label used by modules → parent shown in the sidebar. */
const RENAMED: Record<string, string> = { People: 'HR Management' };

interface Group {
  parent: string;
  label: string;
  icon: LucideIcon;
  paths: string[];
}

const GROUPS: Group[] = [
  // self-service
  { parent: 'My Workspace', label: 'My Work', icon: Briefcase, paths: ['/me/profile', '/me/attendance', '/me/roster', '/me/leave', '/approvals'] },
  { parent: 'My Workspace', label: 'Pay & Benefits', icon: Wallet, paths: ['/me/payslips', '/me/bank-details', '/me/reimbursements', '/me/travel'] },
  { parent: 'My Workspace', label: 'Growth & Documents', icon: GraduationCap, paths: ['/me/goals', '/me/appraisal', '/me/training', '/me/feedback', '/me/documents', '/me/credentials', '/me/sign'] },
  { parent: 'My Workspace', label: 'Help & Requests', icon: HelpCircle, paths: ['/me/requests', '/helpdesk', '/feedback', '/me/resignation'] },
  { parent: 'My Workspace', label: 'Company', icon: Building2, paths: ['/directory', '/directory/directors', '/announcements', '/notifications'] },
  // people
  { parent: 'HR Management', label: 'Employees', icon: Users, paths: ['/employees/new', '/employees', '/employees/import', '/org', '/change-requests', '/separations'] },
  { parent: 'HR Management', label: 'Recruitment', icon: UserPlus, paths: ['/recruitment', '/recruitment/*'] },
  { parent: 'HR Management', label: 'Performance', icon: TrendingUp, paths: ['/performance', '/performance/*'] },
  { parent: 'HR Management', label: 'Service Desk', icon: Headset, paths: ['/helpdesk/queue', '/feedback/review'] },
  // time
  { parent: 'Time & Attendance', label: 'Attendance', icon: Fingerprint, paths: ['/attendance/live', '/attendance/policy', '/attendance/team', '/attendance/*'] },
  { parent: 'Time & Attendance', label: 'Devices', icon: MonitorSmartphone, paths: ['/devices', '/devices/*', '/enrolment', '/capture/*'] },
  { parent: 'Time & Attendance', label: 'Roster', icon: CalendarRange, paths: ['/roster', '/roster/*', '/shift-rules'] },
  { parent: 'Time & Attendance', label: 'Leave', icon: CalendarDays, paths: ['/leave', '/leave/*'] },
  // administration
  { parent: 'Administration', label: 'Company', icon: Building2, paths: ['/company/settings', '/company/access-rules', '/admin'] },
  { parent: 'Administration', label: 'Users & Roles', icon: KeyRound, paths: ['/admin/users', '/admin/roles'] },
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
      return items.length === 1 ? items[0]! : { key: `${label}/${g.label}`, label: g.label, icon: g.icon, children: items };
    });
    const children = [...groups, ...p.items.map(leaf)];
    // One group only: skip the extra level.
    return { key: label, label, icon, children: children.length === 1 && children[0]!.children ? children[0]!.children : children };
  });

  // Staff with self-service only: their groups are the menu.
  if (tree.length === 1 && tree[0]!.key === 'My Workspace') return [...top, ...tree[0]!.children!];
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
