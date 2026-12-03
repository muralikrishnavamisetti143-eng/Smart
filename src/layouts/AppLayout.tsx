import { useEffect, useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Bell, ChevronDown, LogOut, Menu, Settings, UserCircle2, X, ShieldCheck } from 'lucide-react';
import { useAuth, usePermissions } from '@/auth/store';
import { ROLE_LABELS, type RoleCode } from '@/auth/rbac';
import { modules } from '@/modules/registry';
import { env } from '@/config/env';
import { cn, fromNow } from '@/lib/utils';
import { Avatar, Badge } from '@/components/ui';
import { http } from '@/lib/http';
import { useIdleLogout } from '@/auth/useIdleLogout';
import { logout as authLogout } from '@/auth/api';
import { REGROUPED_SECTIONS, navGroupOf } from './navGroups';

interface NotificationItem {
  id: string;
  title: string;
  body?: string;
  link?: string;
  read: boolean;
  created_at: string;
}

export function AppLayout() {
  const { user, can } = usePermissions();
  const logout = useAuth((s) => s.logout);
  const switchRole = useAuth((s) => s.switchRole);
  const navigate = useNavigate();
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);
  useIdleLogout();

  useEffect(() => {
    setMobileOpen(false);
    setMenuOpen(false);
    setBellOpen(false);
  }, [location.pathname]);

  const sections = useMemo(() => {
    type Item = (typeof modules)[number]['nav'][number]['items'][number];
    // Self-service links (contributed by many modules) are regrouped by purpose — see navGroups.ts.
    const regrouped = modules
      .flatMap((m) => m.nav)
      .flatMap((s) =>
        !REGROUPED_SECTIONS.has(s.label)
          ? [s]
          : s.items.map((i, n) => {
              const g = navGroupOf(i.path);
              // Within a group: rule order first, then the module's own item order.
              return { label: g?.group.label ?? s.label, order: g ? g.group.order + g.index / 100 + n / 10000 : s.order + 0.99, items: [i] };
            }),
      );
    return regrouped
      .map((s) => ({ ...s, items: s.items.filter((i) => can(i.permission)) }))
      .filter((s) => s.items.length)
      .reduce<{ label: string; order: number; items: (Item & { _o?: number })[] }[]>((acc, s) => {
        const existing = acc.find((a) => a.label === s.label);
        const items = s.items.map((i) => ({ ...i, _o: s.order }));
        if (existing) {
          existing.items.push(...items);
          existing.order = Math.min(existing.order, Math.floor(s.order));
        } else acc.push({ label: s.label, order: Math.floor(s.order), items });
        return acc;
      }, [])
      .map((s) => ({ ...s, items: [...s.items].sort((a, b) => (a._o ?? 0) - (b._o ?? 0)) }))
      .sort((a, b) => a.order - b.order);
    // Recompute per user + role + permission set (two users can share a role but hold different grants).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, user?.active_role, user?.permissions?.join(',')]);

  const totalItems = sections.reduce((n, s) => n + s.items.length, 0);
  // "General Employee" is everyone's base role (self-service is always included) — don't offer it as a separate choice.
  const switchableRoles = (user?.roles ?? []).filter((r) => r !== 'employee' || (user?.roles.length ?? 0) === 1);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem('hrms.nav.collapsed') ?? '{}');
    } catch {
      return {};
    }
  });
  const toggleSection = (label: string, value: boolean) =>
    setCollapsed((prev) => {
      const next = { ...prev, [label]: value };
      try {
        localStorage.setItem('hrms.nav.collapsed', JSON.stringify(next));
      } catch {
        /* storage blocked — keep in memory */
      }
      return next;
    });

  const notifications = useQuery({
    queryKey: ['notifications', 'bell'],
    queryFn: async () => (await http.get<{ items: NotificationItem[]; unread: number }>('/notifications', { params: { page_size: 8 } })).data,
    refetchInterval: 60_000,
    enabled: !!user,
  });

  const doLogout = async () => {
    try {
      await authLogout(useAuth.getState().refreshToken);
    } catch {
      /* ignore */
    }
    logout();
    navigate('/login', { replace: true });
  };

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="flex h-16 items-center gap-2.5 border-b border-slate-800 px-5">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-600">
          <svg viewBox="0 0 32 32" className="h-5 w-5" aria-hidden>
            <path d="M13 7h6v6h6v6h-6v6h-6v-6H7v-6h6z" fill="#fff" />
          </svg>
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-white">{env.appName}</p>
          <p className="truncate text-[11px] text-slate-400">{user?.facility ?? 'All facilities'}</p>
        </div>
      </div>
      <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4" aria-label="Main">
        {sections.map((s) => {
          const hasActive = s.items.some((i) => (i.path === '/' ? location.pathname === '/' : location.pathname.startsWith(i.path)));
          // Long menus (HR/admin) start with inactive sections collapsed; the user's choice is remembered.
          const isCollapsed = collapsed[s.label] ?? (totalItems > 30 && !hasActive && s.order > 10);
          return (
          <div key={s.label}>
            <button
              type="button"
              onClick={() => toggleSection(s.label, !isCollapsed)}
              aria-expanded={!isCollapsed}
              className="mb-1.5 flex w-full items-center justify-between rounded px-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500 hover:text-slate-300"
            >
              {s.label}
              <span className="flex items-center gap-1 normal-case tracking-normal">
                {isCollapsed && <span className="text-[10px] text-slate-600">{s.items.length}</span>}
                <ChevronDown className={cn('h-3 w-3 transition-transform', isCollapsed && '-rotate-90')} aria-hidden />
              </span>
            </button>
            {!isCollapsed && (
            <ul className="space-y-0.5">
              {s.items.map((i) => (
                <li key={i.path}>
                  <NavLink
                    to={i.path}
                    end={i.matchPrefix === false || i.path === '/'}
                    className={({ isActive }) =>
                      cn(
                        'flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition-colors',
                        isActive ? 'bg-brand-600 text-white' : 'text-slate-300 hover:bg-slate-800 hover:text-white',
                      )
                    }
                  >
                    <i.icon className="h-4 w-4 shrink-0" aria-hidden />
                    <span className="truncate">{i.label}</span>
                  </NavLink>
                </li>
              ))}
            </ul>
            )}
          </div>
          );
        })}
      </nav>
      {env.useMockApi && (
        <div className="m-3 rounded-lg bg-slate-800/70 px-3 py-2 text-[11px] text-slate-400">
          Demo mode — mock API. Set <code className="text-slate-300">VITE_USE_MOCK_API=false</code> to use the backend.
        </div>
      )}
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 bg-slate-900 lg:block">{sidebar}</aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-slate-900/50" onClick={() => setMobileOpen(false)} />
          <aside className="relative h-full w-72 bg-slate-900">
            <button className="absolute right-3 top-4 rounded p-1 text-slate-300" onClick={() => setMobileOpen(false)} aria-label="Close menu">
              <X className="h-5 w-5" />
            </button>
            {sidebar}
          </aside>
        </div>
      )}

      <div className="lg:pl-64">
        <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-slate-200 bg-white/90 px-4 backdrop-blur sm:px-6">
          <button className="rounded-lg p-2 text-ink-soft hover:bg-slate-100 lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open menu">
            <Menu className="h-5 w-5" />
          </button>
          <div className="flex-1" />

          {user && switchableRoles.length > 1 && (
            <label className="hidden items-center gap-2 text-xs text-ink-muted sm:flex">
              <ShieldCheck className="h-4 w-4" />
              <select
                className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-ink"
                value={user.active_role}
                onChange={(e) => {
                  switchRole(e.target.value as RoleCode);
                  navigate('/');
                }}
                aria-label="Active role"
              >
                {switchableRoles.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r]}
                  </option>
                ))}
              </select>
            </label>
          )}

          <div className="relative">
            <button className="relative rounded-lg p-2 text-ink-soft hover:bg-slate-100" onClick={() => setBellOpen((v) => !v)} aria-label="Notifications">
              <Bell className="h-5 w-5" />
              {!!notifications.data?.unread && (
                <span className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-semibold text-white">
                  {notifications.data.unread}
                </span>
              )}
            </button>
            {bellOpen && (
              <div className="absolute right-0 mt-2 w-80 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg">
                <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5">
                  <p className="text-sm font-semibold">Notifications</p>
                  <NavLink to="/notifications" className="text-xs text-brand-600 hover:underline">
                    View all
                  </NavLink>
                </div>
                <ul className="max-h-80 divide-y divide-slate-100 overflow-y-auto">
                  {notifications.data?.items.length ? (
                    notifications.data.items.map((n) => (
                      <li key={n.id}>
                        <button
                          className={cn('block w-full px-4 py-2.5 text-left hover:bg-slate-50', !n.read && 'bg-brand-50/40')}
                          onClick={() => n.link && navigate(n.link)}
                        >
                          <p className="text-sm text-ink">{n.title}</p>
                          {n.body && <p className="line-clamp-2 text-xs text-ink-muted">{n.body}</p>}
                          <p className="mt-0.5 text-[11px] text-ink-muted">{fromNow(n.created_at)}</p>
                        </button>
                      </li>
                    ))
                  ) : (
                    <li className="px-4 py-6 text-center text-sm text-ink-muted">You're all caught up.</li>
                  )}
                </ul>
              </div>
            )}
          </div>

          <div className="relative">
            <button className="flex items-center gap-2 rounded-lg p-1.5 pr-2 hover:bg-slate-100" onClick={() => setMenuOpen((v) => !v)} aria-haspopup="menu">
              <Avatar name={user?.name} size="sm" />
              <span className="hidden text-left sm:block">
                <span className="block max-w-[160px] truncate text-sm font-medium text-ink">{user?.name}</span>
                <span className="block text-[11px] text-ink-muted">{user && ROLE_LABELS[user.active_role]}</span>
              </span>
              <ChevronDown className="h-4 w-4 text-ink-muted" />
            </button>
            {menuOpen && (
              <div className="absolute right-0 mt-2 w-56 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-lg" role="menu">
                <div className="border-b border-slate-100 px-4 py-2.5">
                  <p className="truncate text-sm font-medium">{user?.name}</p>
                  <p className="truncate text-xs text-ink-muted">{user?.email}</p>
                  <div className="mt-1.5">
                    <Badge tone="blue">{user && ROLE_LABELS[user.active_role]}</Badge>
                  </div>
                </div>
                <NavLink to="/me/profile" className="flex items-center gap-2 px-4 py-2 text-sm hover:bg-slate-50">
                  <UserCircle2 className="h-4 w-4" /> My profile
                </NavLink>
                <NavLink to="/me/settings" className="flex items-center gap-2 px-4 py-2 text-sm hover:bg-slate-50">
                  <Settings className="h-4 w-4" /> Account & security
                </NavLink>
                <button onClick={doLogout} className="flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-red-600 hover:bg-red-50">
                  <LogOut className="h-4 w-4" /> Sign out
                </button>
              </div>
            )}
          </div>
        </header>

        <main className="mx-auto max-w-[1400px] px-4 py-6 sm:px-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
