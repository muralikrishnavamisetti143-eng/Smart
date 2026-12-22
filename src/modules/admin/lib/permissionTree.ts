/**
 * "Permissions (Hierarchical)": the role editor's checkbox tree mirrors the app menu.
 *
 *   menu section (HR Management, Payroll & Finance, …) → menu group (Employees, Leave, …) → page (New Employee, …)
 *
 * The tree is built from the real menu (`buildNav` over the module registry), so a page added to a module's nav
 * shows up here automatically. Each page grants the permissions its screen needs: the nav item's (first) permission,
 * translated to backend keys with PERMISSION_MAP (in demo mode the frontend code is the key itself).
 * Codes no page covers are listed separately ("Advanced"), so nothing in the catalogue becomes unreachable.
 */
import { buildNav, type NavNode } from '@/layouts/navGroups';
import { isBackend, PERMISSION_MAP } from '@/lib/backend';
import { modules } from '@/modules/registry';
import type { NavItem } from '@/modules/types';

export interface PermNode {
  key: string;
  label: string;
  /** Permission codes this node grants (for groups/sections: every code below it). */
  codes: string[];
  children?: PermNode[];
  /** Page with nothing to grant: shown to everyone, or to anyone holding a permission from several areas. */
  automatic?: boolean;
  path?: string;
}

/** A visibility rule listing more than this many areas is "any of" (e.g. Admin console, Approvals): not a grant. */
const MAX_PAGE_PERMS = 3;
const MAX_PAGE_KEYS = 6;

/**
 * Backend actions a page performs beyond the permission that shows it (e.g. My Leave also applies for leave).
 * Approvals, payments, exports and sensitive data are deliberately not here: they stay under "Advanced".
 */
const PAGE_ACTIONS: Record<string, string[]> = {
  '/me/profile': ['employee.edit.personal'],
  '/me/attendance': ['attendance.punch.self'],
  '/me/roster': ['swap.request'],
  '/me/leave': ['leave.apply.self'],
  '/attendance/work-modes': ['workmode.assign'],
  '/devices': ['kiosk.configure'],
  '/enrolment': ['channel.enrol', 'card.manage'],
  '/roster': ['roster.publish', 'openshift.manage'],
  '/shift-rules': ['coverage.configure'],
  '/leave': ['leave.apply.onbehalf'],
  '/recruitment/jobs': ['job.publish'],
  '/recruitment/candidates': ['pipeline.move'],
  '/recruitment/interviews': ['interview.schedule', 'feedback.give'],
  '/performance/goals': ['goal.set'],
  '/payroll/statutory': ['payroll.statutory.manage'],
  '/admin/settings': ['sso.configure'],
};

function pageCodes(item: NavItem | undefined, known: Set<string>): string[] {
  const perms = item?.permission === undefined ? [] : Array.isArray(item.permission) ? item.permission : [item.permission];
  // An "any of" list just widens who may see the page; the first entry is the permission the page is about.
  if (!perms.length || perms.length > MAX_PAGE_PERMS) return [];
  const keys = isBackend ? PERMISSION_MAP[perms[0]!] ?? [] : [perms[0]!];
  if (keys.length > MAX_PAGE_KEYS) return [];
  const actions = isBackend ? PAGE_ACTIONS[item!.path] ?? [] : [];
  return [...new Set([...keys, ...actions].filter((k) => known.has(k)))];
}

const uniq = (nodes: PermNode[]) => [...new Set(nodes.flatMap((n) => n.codes))];

/**
 * @param known  codes in the permission catalogue (anything else is dropped)
 * @param available  the company's subscribed modules (undefined = all)
 */
export function buildPermissionTree(known: Set<string>, available?: string[]): { sections: PermNode[]; covered: Set<string> } {
  const items = new Map<string, NavItem>();
  modules.flatMap((m) => m.nav).flatMap((s) => s.items).forEach((i) => !items.has(i.path) && items.set(i.path, i));
  const nav = buildNav(modules, () => true, available);

  const convert = (n: NavNode): PermNode => {
    if (n.path) {
      const codes = pageCodes(items.get(n.path), known);
      return { key: n.key, label: n.label, codes, automatic: !codes.length, path: n.path };
    }
    const children = (n.children ?? []).map(convert);
    return { key: n.key, label: n.label, codes: uniq(children), children };
  };

  const top = nav.filter((n) => n.path).map(convert);
  const sections = nav.filter((n) => !n.path).map(convert);
  if (top.length) sections.unshift({ key: 'general', label: 'General', codes: uniq(top), children: top });
  return { sections, covered: new Set(sections.flatMap((s) => s.codes)) };
}

/** Tri-state of a node against the selected codes. Nodes without codes report "none". */
export function nodeState(node: PermNode, selected: Set<string>): 'all' | 'some' | 'none' {
  if (!node.codes.length) return 'none';
  const n = node.codes.filter((c) => selected.has(c)).length;
  return n === node.codes.length ? 'all' : n ? 'some' : 'none';
}

/** Leaf pages under a node (for counts). */
export function pagesOf(node: PermNode): PermNode[] {
  return node.children ? node.children.flatMap(pagesOf) : [node];
}
