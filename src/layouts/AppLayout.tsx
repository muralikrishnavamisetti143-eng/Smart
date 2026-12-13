import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Bell, ChevronDown, CircleHelp, LogOut, Menu, Settings, UserCircle2, X, ShieldCheck } from 'lucide-react';
import { useAuth, usePermissions } from '@/auth/store';
import { ROLE_LABELS, type RoleCode } from '@/auth/rbac';
import { env } from '@/config/env';
import { cn, dayjs, fromNow } from '@/lib/utils';
import { Avatar, Badge } from '@/components/ui';
import { http } from '@/lib/http';
import { useIdleLogout } from '@/auth/useIdleLogout';
import { logout as authLogout, refreshSession } from '@/auth/api';
import { GuideBanner } from '@/modules/guide/GuideBanner';
import { Sidebar } from './Sidebar';

interface NotificationItem {
  id: string;
  title: string;
  body?: string;
  link?: string;
  read: boolean;
  created_at: string;
}

export function AppLayout() {
  const { user } = usePermissions();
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

  // "General Employee" is everyone's base role (self-service is always included) — don't offer it as a separate choice.
  const switchableRoles = (user?.roles ?? []).filter((r) => r !== 'employee' || (user?.roles.length ?? 0) === 1);
  const notifications = useQuery({
    queryKey: ['notifications', 'bell'],
    queryFn: async () => (await http.get<{ items: NotificationItem[]; unread: number }>('/notifications', { params: { page_size: 8 } })).data,
    refetchInterval: 60_000,
    enabled: !!user && !user.platform,
  });
  // Pick up changed roles, modules and branding while people stay signed in.
  useQuery({ queryKey: ['session', user?.id], queryFn: refreshSession, refetchInterval: 60_000, refetchOnWindowFocus: true, enabled: !!user && !user.platform && !env.useMockApi });

  const roleLabel = user?.platform ? 'Super Admin' : user && ROLE_LABELS[user.active_role];
  const doLogout = async () => {
    try {
      await authLogout(useAuth.getState().refreshToken);
    } catch {
      /* ignore */
    }
    logout();
    navigate('/login', { replace: true });
  };

  const sidebar = <Sidebar onLogout={doLogout} />;

  return (
    <div className="flex min-h-screen flex-col bg-slate-100/70">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 overflow-hidden rounded-r-2xl bg-brand-600 lg:block">{sidebar}</aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-slate-900/50" onClick={() => setMobileOpen(false)} />
          <aside className="relative h-full w-72 bg-brand-600">
            <button className="absolute right-3 top-4 z-10 rounded p-1 text-white" onClick={() => setMobileOpen(false)} aria-label="Close menu">
              <X className="h-5 w-5" />
            </button>
            {sidebar}
          </aside>
        </div>
      )}

      <div className="flex flex-1 flex-col lg:pl-64">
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

          <NavLink to="/guide" className="inline-flex items-center gap-1.5 rounded-lg p-2 text-sm font-medium text-ink-soft hover:bg-slate-100" aria-label="Help: guide videos">
            <CircleHelp className="h-5 w-5" aria-hidden />
            <span className="hidden sm:inline">Help</span>
          </NavLink>

          {!user?.platform && <div className="relative">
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
          </div>}

          <div className="relative">
            <button className="flex items-center gap-2 rounded-lg p-1.5 pr-2 hover:bg-slate-100" onClick={() => setMenuOpen((v) => !v)} aria-haspopup="menu">
              <Avatar name={user?.name} size="sm" />
              <span className="hidden text-left sm:block">
                <span className="block max-w-[160px] truncate text-sm font-medium text-ink">{user?.name}</span>
                <span className="block text-[11px] text-ink-muted">{roleLabel}</span>
              </span>
              <ChevronDown className="h-4 w-4 text-ink-muted" />
            </button>
            {menuOpen && (
              <div className="absolute right-0 mt-2 w-56 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-lg" role="menu">
                <div className="border-b border-slate-100 px-4 py-2.5">
                  <p className="truncate text-sm font-medium">{user?.name}</p>
                  <p className="truncate text-xs text-ink-muted">{user?.email}</p>
                  <div className="mt-1.5">
                    <Badge tone="blue">{roleLabel}</Badge>
                  </div>
                </div>
                {!user?.platform && <><NavLink to="/me/profile" className="flex items-center gap-2 px-4 py-2 text-sm hover:bg-slate-50">
                  <UserCircle2 className="h-4 w-4" /> My profile
                </NavLink>
                <NavLink to="/me/settings" className="flex items-center gap-2 px-4 py-2 text-sm hover:bg-slate-50">
                  <Settings className="h-4 w-4" /> Account & security
                </NavLink></>}
                {user?.platform && (
                  <NavLink to="/change-password" className="flex items-center gap-2 px-4 py-2 text-sm hover:bg-slate-50">
                    <Settings className="h-4 w-4" /> Change password
                  </NavLink>
                )}
                <button onClick={doLogout} className="flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-red-600 hover:bg-red-50">
                  <LogOut className="h-4 w-4" /> Sign out
                </button>
              </div>
            )}
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 sm:px-6">
          <GuideBanner />
          <Outlet />
        </main>
        <footer className="px-4 pb-4 text-center text-xs text-ink-muted sm:px-6">
          © {dayjs().year()} {user?.company?.name ?? env.appName}
        </footer>
      </div>
    </div>
  );
}
