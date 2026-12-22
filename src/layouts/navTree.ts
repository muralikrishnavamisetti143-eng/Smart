/** Presentation helpers over the sidebar tree (navGroups.ts): one memoised tree for the menu, search and breadcrumb. */
import { useMemo } from 'react';
import { usePermissions } from '@/auth/store';
import { modules } from '@/modules/registry';
import { PLATFORM_NAV } from '@/modules/platform/nav';
import { buildNav, type NavNode } from './navGroups';

export function useNavTree(): NavNode[] {
  const { user, can } = usePermissions();
  return useMemo(
    () => (user?.platform ? PLATFORM_NAV : buildNav(modules, can, user?.modules)),
    // Two users can share a role but hold different grants; modules change when the Company Admin edits the rules.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [user?.id, user?.active_role, user?.permissions?.join(','), user?.modules?.join(',')],
  );
}

export interface NavLeaf {
  node: NavNode;
  /** Labels of the sections / groups above the link. */
  trail: string[];
}

export function navLeaves(nodes: NavNode[], trail: string[] = []): NavLeaf[] {
  return nodes.flatMap((n) => (n.path ? [{ node: n, trail }] : navLeaves(n.children ?? [], [...trail, n.label])));
}

/** Section headings for the menu: consecutive top-level links are gathered under "Overview". */
export interface NavSection {
  key: string;
  label: string;
  items: NavNode[];
}

export function navSections(tree: NavNode[]): NavSection[] {
  const out: NavSection[] = [];
  for (const n of tree) {
    if (n.path) {
      const last = out[out.length - 1];
      if (last?.key.startsWith('__links')) last.items.push(n);
      else out.push({ key: `__links${out.length}`, label: out.length ? 'More' : 'Overview', items: [n] });
    } else out.push({ key: n.key, label: n.label, items: n.children ?? [] });
  }
  return out;
}

export const countLeaves = (nodes: NavNode[]): number => nodes.reduce((s, n) => s + (n.path ? 1 : countLeaves(n.children ?? [])), 0);
