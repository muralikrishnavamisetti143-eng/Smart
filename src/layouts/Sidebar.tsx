import { useEffect, useMemo, useState, type FocusEvent, type MouseEvent } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { ChevronDown, ChevronsLeft, ChevronsRight, Search } from 'lucide-react';
import { usePermissions } from '@/auth/store';
import { env } from '@/config/env';
import { cn } from '@/lib/utils';
import { activePath, containsPath, type NavNode } from './navGroups';
import { countLeaves, navLeaves, navSections, useNavTree } from './navTree';

/** Company logo, or the medical cross. `solid`: cross on the company colour (menu header) instead of a translucent tile. */
export function CompanyLogo({ src, className, solid }: { src?: string; className?: string; solid?: boolean }) {
  if (src) return <img src={src} alt="" className={cn('rounded-xl bg-white object-contain p-1', className)} />;
  return (
    <span className={cn('flex items-center justify-center rounded-xl', solid ? 'bg-brand-600 shadow-sm ring-1 ring-white/10' : 'bg-white/15', className)}>
      <svg viewBox="0 0 32 32" className="h-3/5 w-3/5" aria-hidden>
        <path d="M13 7h6v6h6v6h-6v6h-6v-6H7v-6h6z" fill="#fff" />
      </svg>
    </span>
  );
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export function Sidebar({ collapsed = false, onToggleCollapse, onSearch }: { collapsed?: boolean; onToggleCollapse?: () => void; onSearch: () => void }) {
  const { user } = usePermissions();
  const { pathname } = useLocation();
  const tree = useNavTree();
  const active = activePath(tree, pathname);
  const sections = useMemo(() => navSections(tree), [tree]);
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [tip, setTip] = useState<{ label: string; top: number } | null>(null);
  useEffect(() => setTip(null), [pathname, collapsed]);

  const sectionOpen = (s: { key: string; items: NavNode[] }, i: number) => toggled[s.key] ?? (i === 0 || s.items.some((n) => containsPath(n, active)));
  const allOpen = sections.every((s, i) => sectionOpen(s, i));
  const setAll = (open: boolean) => setToggled(Object.fromEntries(sections.map((s) => [s.key, open])));

  const appName = user?.platform ? 'HRMS Platform' : user?.company?.branding.app_name || env.appName;
  const subName = user?.platform ? 'Super Admin' : user?.facility || user?.company?.name;

  const render = (n: NavNode, depth: number) => {
    const pad = { paddingLeft: `${0.75 + depth * 0.85}rem` };
    const row = cn('flex w-full items-center gap-3 rounded-lg py-2 pr-2.5 text-left text-[13.5px] transition-colors', depth > 0 && 'text-[13px]');
    if (n.path) {
      const on = n.path === active;
      return (
        <li key={n.key}>
          <NavLink
            to={n.path}
            style={pad}
            aria-current={on ? 'page' : undefined}
            className={cn(row, on ? 'bg-white/[0.12] font-semibold text-white shadow-[inset_0_0_0_1px_rgb(255_255_255/0.06)]' : 'text-white/80 hover:bg-white/[0.06] hover:text-white')}
          >
            <n.icon className={cn('h-4 w-4 shrink-0', on ? 'text-white' : 'text-brand-sidebar-muted')} aria-hidden />
            <span className="truncate">{n.label}</span>
          </NavLink>
        </li>
      );
    }
    const open = toggled[n.key] ?? containsPath(n, active);
    return (
      <li key={n.key}>
        <button type="button" style={pad} aria-expanded={open} onClick={() => setToggled((t) => ({ ...t, [n.key]: !open }))} className={cn(row, 'text-white/80 hover:bg-white/[0.06] hover:text-white')}>
          <n.icon className="h-4 w-4 shrink-0 text-brand-sidebar-muted" aria-hidden />
          <span className="flex-1 truncate">{n.label}</span>
          <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 text-brand-sidebar-muted transition-transform', !open && '-rotate-90')} aria-hidden />
        </button>
        {open && <ul className="mb-1 ml-5 mt-0.5 space-y-0.5 border-l border-white/10 pl-1">{n.children!.map((c) => render(c, 0))}</ul>}
      </li>
    );
  };

  const showTip = (label: string) => (e: MouseEvent<HTMLElement> | FocusEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setTip({ label, top: r.top + r.height / 2 });
  };
  const tipProps = (label: string) => ({ onMouseEnter: showTip(label), onFocus: showTip(label), onMouseLeave: () => setTip(null), onBlur: () => setTip(null), 'aria-label': label });

  if (collapsed) {
    return (
      <div className="flex h-full flex-col items-center">
        <div className="flex w-full justify-center border-b border-white/10 py-4">
          <CompanyLogo src={user?.company?.branding.logo} solid className="h-10 w-10" />
        </div>
        <button type="button" onClick={onSearch} className="mt-3 rounded-lg p-2.5 text-white/80 hover:bg-white/10 hover:text-white" {...tipProps(`Search pages (${isMac ? '⌘' : 'Ctrl'} K)`)}>
          <Search className="h-[18px] w-[18px]" aria-hidden />
        </button>
        <nav className="sidebar-scroll mt-2 w-full flex-1 overflow-y-auto overflow-x-hidden px-2 pb-3" aria-label="Main">
          {sections.map((s, i) => (
            <ul key={s.key} className={cn('space-y-1', i > 0 && 'mt-2 border-t border-white/10 pt-2')}>
              {navLeaves(s.items).map(({ node }) => {
                const on = node.path === active;
                return (
                  <li key={node.key}>
                    <NavLink
                      to={node.path!}
                      aria-current={on ? 'page' : undefined}
                      className={cn('flex h-10 w-full items-center justify-center rounded-lg transition-colors', on ? 'bg-white/[0.14] text-white' : 'text-brand-sidebar-muted hover:bg-white/[0.06] hover:text-white')}
                      {...tipProps(node.label)}
                    >
                      <node.icon className="h-[18px] w-[18px]" aria-hidden />
                    </NavLink>
                  </li>
                );
              })}
            </ul>
          ))}
        </nav>
        {onToggleCollapse && (
          <button type="button" onClick={onToggleCollapse} className="mb-3 rounded-lg p-2.5 text-brand-sidebar-muted hover:bg-white/10 hover:text-white" {...tipProps('Expand menu')}>
            <ChevronsRight className="h-[18px] w-[18px]" aria-hidden />
          </button>
        )}
        {tip && (
          <span className="pointer-events-none fixed left-[80px] z-50 -translate-y-1/2 whitespace-nowrap rounded-md bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white shadow-lg" style={{ top: tip.top }} role="tooltip">
            {tip.label}
          </span>
        )}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="px-4 pb-3 pt-5">
        <div className="flex items-center gap-3 px-1">
          <CompanyLogo src={user?.company?.branding.logo} solid className="h-10 w-10 shrink-0" />
          <div className="min-w-0">
            {/* App name set under Company Settings → Branding replaces the product name here. */}
            <p className="truncate text-[15px] font-semibold text-white" title={appName}>
              {appName}
            </p>
            {subName && (
              <p className="truncate text-xs text-brand-sidebar-muted" title={subName}>
                {subName}
              </p>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={onSearch}
          className="mt-4 flex w-full items-center gap-2.5 rounded-lg border border-white/10 bg-white/[0.06] px-3 py-2 text-left text-sm text-white/70 transition-colors hover:bg-white/10 hover:text-white"
        >
          <Search className="h-4 w-4" aria-hidden />
          <span className="flex-1">Search pages</span>
          <kbd className="hidden rounded border [@media(hover:hover)]:inline border-white/15 bg-white/5 px-1.5 py-px font-sans text-[10.5px] text-white/60">{isMac ? '⌘' : 'Ctrl'} K</kbd>
        </button>
        {sections.length > 1 && (
          <button type="button" onClick={() => setAll(!allOpen)} className="mt-3 px-1 text-xs font-medium text-brand-300 hover:text-white hover:underline">
            {allOpen ? 'Collapse all sections' : 'Expand all sections'}
          </button>
        )}
      </div>
      <nav className="sidebar-scroll flex-1 overflow-y-auto px-3 pb-3" aria-label="Main">
        {sections.map((s, i) => {
          const open = sectionOpen(s, i);
          return (
            <div key={s.key} className={cn(i > 0 && 'mt-1')}>
              <button
                type="button"
                aria-expanded={open}
                onClick={() => setToggled((t) => ({ ...t, [s.key]: !open }))}
                className="flex w-full items-center gap-2 rounded-md px-3 pb-1.5 pt-3 text-left text-[11px] font-semibold uppercase tracking-[0.08em] text-brand-sidebar-muted hover:text-white"
              >
                <span className="flex-1 truncate">{s.label}</span>
                {!open && <span className="rounded-full bg-white/10 px-1.5 text-[10px] font-medium tracking-normal text-white/70">{countLeaves(s.items)}</span>}
                <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 transition-transform', !open && '-rotate-90')} aria-hidden />
              </button>
              {open && <ul className="space-y-0.5">{s.items.map((n) => render(n, 0))}</ul>}
            </div>
          );
        })}
      </nav>
      {env.useMockApi && (
        <p className="mx-3 mb-2 rounded-lg bg-white/10 px-3 py-2 text-[11px] text-white">
          Demo mode: sample data. Set <code>VITE_USE_MOCK_API=false</code> to use the backend.
        </p>
      )}
      {onToggleCollapse && (
        <div className="border-t border-white/10 px-3 py-2.5">
          <button type="button" onClick={onToggleCollapse} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-brand-sidebar-muted hover:bg-white/[0.06] hover:text-white">
            <ChevronsLeft className="h-4 w-4" aria-hidden /> Collapse
          </button>
        </div>
      )}
    </div>
  );
}
