import { useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Bell, ChevronDown, ChevronRight, CircleHelp, LogOut, Menu, Settings, UserCircle2, X, ShieldCheck } from 'lucide-react';
import { useAuth, usePermissions } from '@/auth/store';
import { ROLE_LABELS, type RoleCode } from '@/auth/rbac';
import { env } from '@/config/env';
import { cn, dayjs, fromNow, initials } from '@/lib/utils';
import { http } from '@/lib/http';
import { useIdleLogout } from '@/auth/useIdleLogout';
import { logout as authLogout, refreshSession } from '@/auth/api';
import { GuideBanner } from '@/modules/guide/GuideBanner';
import { Sidebar } from './Sidebar';
import { CommandPalette } from './CommandPalette';
import { activePath } from './navGroups';
import { navLeaves, useNavTree } from './navTree';

const COLLAPSE_KEY = 'hrms.sidebar.collapsed';

function UserInitials({ name, large }: { name?: string; large?: boolean }) {
  return (
    <span className={cn('inline-flex shrink-0 items-center justify-center rounded-full bg-brand-100 font-semibold text-brand-700 ring-1 ring-brand-200', large ? 'h-11 w-11 text-sm' : 'h-8 w-8 text-xs')} aria-hidden>
      {initials(name)}
    </span>
  );
}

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
  const [searchOpen, setSearchOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(COLLAPSE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const menuRef = useRef<HTMLDivElement>(null);
  const bellRef = useRef<HTMLDivElement>(null);
  useIdleLogout();

  const tree = useNavTree();
  const leaves = useMemo(() => navLeaves(tree), [tree]);
  const crumbs = useMemo(() => {
    const path = activePath(tree, location.pathname);
    const hit = leaves.find((l) => l.node.path === path);
    return hit ? [...hit.trail, hit.node.label] : [];
  }, [tree, leaves, location.pathname]);

  useEffect(() => {
    setMobileOpen(false);
    setMenuOpen(false);
    setBellOpen(false);
    setSearchOpen(false);
  }, [location.pathname]);

  // Ctrl/Cmd+K: search pages. Clicks outside close the account and notification menus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      } else if (e.key === 'Escape') {
        setMenuOpen(false);
        setBellOpen(false);
      }
    };
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
      if (bellRef.current && !bellRef.current.contains(e.target as Node)) setBellOpen(false);
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, []);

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

  const openSearch = () => {
    setMobileOpen(false);
    setSearchOpen(true);
  };
  const toggleCollapsed = () =>
    setCollapsed((v) => {
      try {
        localStorage.setItem(COLLAPSE_KEY, v ? '0' : '1');
      } catch {
        /* private mode */
      }
      return !v;
    });
  // Menu: deep shades of the company colour (the second colour, when set, shades the lower end).
  const menuBg = { backgroundImage: 'linear-gradient(180deg, rgb(var(--brand-sidebar)) 0%, rgb(var(--brand-sidebar-end)) 100%)' };

  return (
    <div className="flex min-h-screen flex-col bg-canvas">
      <aside className={cn('fixed inset-y-0 left-0 z-30 hidden overflow-hidden bg-brand-sidebar transition-[width] duration-200 lg:block', collapsed ? 'w-[72px]' : 'w-64')} style={menuBg}>
        <Sidebar collapsed={collapsed} onToggleCollapse={toggleCollapsed} onSearch={openSearch} />
      </aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-slate-900/50" onClick={() => setMobileOpen(false)} />
          <aside className="relative h-full w-72 max-w-[85vw] bg-brand-sidebar shadow-2xl" style={menuBg}>
            <button className="absolute right-3 top-5 z-10 rounded-lg p-1.5 text-white/80 hover:bg-white/10" onClick={() => setMobileOpen(false)} aria-label="Close menu">
              <X className="h-5 w-5" />
            </button>
            <Sidebar onSearch={openSearch} />
          </aside>
        </div>
      )}
      <CommandPalette open={searchOpen} onClose={() => setSearchOpen(false)} leaves={leaves} />

      <div className={cn('flex min-w-0 flex-1 flex-col transition-[padding] duration-200', collapsed ? 'lg:pl-[72px]' : 'lg:pl-64')}>
        <header className="sticky top-0 z-20 flex h-16 items-center gap-2 border-b border-line bg-white px-3 sm:gap-3 sm:px-6">
          <button className="rounded-lg p-2 text-ink-soft hover:bg-slate-100 lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open menu">
            <Menu className="h-5 w-5" />
          </button>
          <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
            {crumbs.length > 0 && (
              <ol className="flex min-w-0 items-center gap-1.5 text-sm">
                {crumbs.map((c, i) => {
                  const last = i === crumbs.length - 1;
                  return (
                    <li key={`${c}-${i}`} className={cn('flex min-w-0 items-center gap-1.5', !last && 'hidden md:flex')}>
                      <span className={cn('truncate', last ? 'font-semibold text-ink' : 'text-ink-muted')} aria-current={last ? 'page' : undefined}>
                        {c}
                      </span>
                      {!last && <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden />}
                    </li>
                  );
                })}
              </ol>
            )}
          </nav>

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

          <NavLink to="/guide" className="inline-flex shrink-0 items-center gap-1.5 rounded-lg p-2 text-sm font-medium text-ink-soft hover:bg-slate-100" aria-label="Help: guide videos">
            <CircleHelp className="h-5 w-5" aria-hidden />
            <span className="hidden sm:inline">Help</span>
          </NavLink>

          {!user?.platform && <div className="relative" ref={bellRef}>
            <button className="relative rounded-lg p-2 text-ink-soft hover:bg-slate-100" onClick={() => setBellOpen((v) => !v)} aria-label="Notifications">
              <Bell className="h-5 w-5" />
              {!!notifications.data?.unread && (
                <span className="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-semibold text-white ring-2 ring-white">
                  {notifications.data.unread}
                </span>
              )}
            </button>
            {bellOpen && (
              <div className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-xl border border-line bg-white shadow-lg">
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

          <div className="relative" ref={menuRef}>
            <button
              className={cn('flex items-center gap-2.5 rounded-xl border border-transparent p-1 pr-2 hover:border-line hover:bg-canvas', menuOpen && 'border-line bg-canvas')}
              onClick={() => setMenuOpen((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label="Account menu"
            >
              <UserInitials name={user?.name} />
              <span className="hidden text-left md:block">
                <span className="block max-w-[160px] truncate text-sm font-semibold leading-tight text-ink">{user?.name}</span>
                <span className="block max-w-[160px] truncate text-[11px] leading-tight text-ink-muted">{roleLabel}</span>
              </span>
              <ChevronDown className={cn('h-4 w-4 text-ink-muted transition-transform', menuOpen && 'rotate-180')} />
            </button>
            {menuOpen && (
              <div className="absolute right-0 mt-2 w-72 max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-xl border border-line bg-white shadow-xl" role="menu">
                <div className="flex items-center gap-3 px-4 py-4">
                  <UserInitials name={user?.name} large />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-ink">{user?.name}</p>
                    <p className="truncate text-xs text-ink-muted">{user?.email}</p>
                    {roleLabel && <p className="mt-0.5 truncate text-[11px] font-medium text-brand-700">{roleLabel}</p>}
                  </div>
                </div>
                <div className="border-t border-line py-1.5">
                  {!user?.platform && (
                    <>
                      <NavLink to="/me/profile" role="menuitem" className="flex items-center gap-2.5 px-4 py-2 text-sm text-ink-soft hover:bg-canvas hover:text-ink">
                        <UserCircle2 className="h-4 w-4 text-ink-muted" /> My profile
                      </NavLink>
                      <NavLink to="/me/settings" role="menuitem" className="flex items-center gap-2.5 px-4 py-2 text-sm text-ink-soft hover:bg-canvas hover:text-ink">
                        <Settings className="h-4 w-4 text-ink-muted" /> Account & security
                      </NavLink>
                    </>
                  )}
                  {user?.platform && (
                    <NavLink to="/change-password" role="menuitem" className="flex items-center gap-2.5 px-4 py-2 text-sm text-ink-soft hover:bg-canvas hover:text-ink">
                      <Settings className="h-4 w-4 text-ink-muted" /> Change password
                    </NavLink>
                  )}
                </div>
                <div className="border-t border-line py-1.5">
                  <button onClick={doLogout} role="menuitem" className="flex w-full items-center gap-2.5 px-4 py-2 text-left text-sm font-medium text-red-600 hover:bg-red-50">
                    <LogOut className="h-4 w-4" /> Sign out
                  </button>
                </div>
              </div>
            )}
          </div>
        </header>

        <main className="mx-auto w-full min-w-0 max-w-[1400px] flex-1 px-4 py-6 sm:px-6">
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
