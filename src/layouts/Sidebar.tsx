import { useMemo, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { ChevronDown, LogOut } from 'lucide-react';
import { usePermissions } from '@/auth/store';
import { ROLE_LABELS } from '@/auth/rbac';
import { env } from '@/config/env';
import { cn } from '@/lib/utils';
import { modules } from '@/modules/registry';
import { PLATFORM_NAV } from '@/modules/platform/nav';
import { activePath, buildNav, containsPath, type NavNode } from './navGroups';

export function CompanyLogo({ src, className }: { src?: string; className?: string }) {
  if (src) return <img src={src} alt="" className={cn('rounded-xl bg-white object-contain p-1', className)} />;
  return (
    <span className={cn('flex items-center justify-center rounded-xl bg-white/15', className)}>
      <svg viewBox="0 0 32 32" className="h-3/5 w-3/5" aria-hidden>
        <path d="M13 7h6v6h6v6h-6v6h-6v-6H7v-6h6z" fill="#fff" />
      </svg>
    </span>
  );
}

export function Sidebar({ onLogout }: { onLogout: () => void }) {
  const { user, can } = usePermissions();
  const { pathname } = useLocation();
  const [toggled, setToggled] = useState<Record<string, boolean>>({});

  const tree = useMemo(
    () => (user?.platform ? PLATFORM_NAV : buildNav(modules, can, user?.modules)),
    // Two users can share a role but hold different grants; modules change when the Company Admin edits the rules.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [user?.id, user?.active_role, user?.permissions?.join(','), user?.modules?.join(',')],
  );
  const active = activePath(tree, pathname);

  const render = (n: NavNode, depth: number) => {
    const pad = { paddingLeft: `${0.75 + depth * 0.9}rem` };
    const row = cn('flex w-full items-center gap-3 rounded-lg py-2 pr-2.5 text-left transition-colors', depth === 0 ? 'text-sm font-medium' : 'text-[13px]');
    if (n.path)
      return (
        <li key={n.key}>
          <NavLink to={n.path} style={pad} aria-current={n.path === active ? 'page' : undefined} className={cn(row, n.path === active ? 'bg-white/20 font-semibold text-white' : 'text-white hover:bg-white/10')}>
            <n.icon className="h-4 w-4 shrink-0" aria-hidden />
            <span className="truncate">{n.label}</span>
          </NavLink>
        </li>
      );
    const open = toggled[n.key] ?? containsPath(n, active);
    return (
      <li key={n.key}>
        <button type="button" style={pad} aria-expanded={open} onClick={() => setToggled((t) => ({ ...t, [n.key]: !open }))} className={cn(row, 'text-white hover:bg-white/10')}>
          <n.icon className="h-4 w-4 shrink-0" aria-hidden />
          <span className="flex-1 truncate">{n.label}</span>
          <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 transition-transform', !open && '-rotate-90')} aria-hidden />
        </button>
        {open && <ul className="mt-0.5 space-y-0.5">{n.children!.map((c) => render(c, depth + 1))}</ul>}
      </li>
    );
  };

  return (
    <div className="flex h-full flex-col">
      <div className="px-5 pb-4 pt-5">
        <div className="flex items-center gap-3">
          <CompanyLogo src={user?.company?.branding.logo} className="h-11 w-11 shrink-0" />
          <div className="min-w-0">
            <p className="truncate text-[15px] font-semibold text-white" title={user?.company?.name}>
              {user?.platform ? 'HRMS Platform' : user?.company?.name ?? env.appName}
            </p>
            <p className="truncate text-xs text-white">{user?.platform ? 'Super Admin' : user && ROLE_LABELS[user.active_role]}</p>
          </div>
        </div>
        <button onClick={onLogout} className="mt-3 inline-flex items-center gap-2 rounded-lg px-1 py-1 text-sm text-white hover:underline">
          <LogOut className="h-4 w-4" aria-hidden /> Logout
        </button>
      </div>
      <nav className="sidebar-scroll flex-1 overflow-y-auto border-t border-white/15 px-3 py-3" aria-label="Main">
        <ul className="space-y-1">{tree.map((n) => render(n, 0))}</ul>
      </nav>
      {env.useMockApi && (
        <p className="m-3 rounded-lg bg-white/10 px-3 py-2 text-[11px] text-white">
          Demo mode: sample data. Set <code>VITE_USE_MOCK_API=false</code> to use the backend.
        </p>
      )}
    </div>
  );
}
