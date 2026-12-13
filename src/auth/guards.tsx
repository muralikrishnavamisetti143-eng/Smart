import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { ShieldOff } from 'lucide-react';
import { useAuth, usePermissions } from './store';
import { pathAvailable } from './modules';
import { EmptyState, Button } from '@/components/ui';

export function RequireAuth({ children }: { children: ReactNode }) {
  const token = useAuth((s) => s.accessToken);
  const user = useAuth((s) => s.user);
  const location = useLocation();
  if (!token) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  // First sign-in with a one-time password.
  if (user?.must_change_password) return <Navigate to="/change-password" replace />;
  // Super Admins work only in /platform; company users never do.
  const inPlatform = location.pathname.startsWith('/platform');
  if (user?.platform && !inPlatform) return <Navigate to="/platform" replace />;
  if (!user?.platform && inPlatform) return <Navigate to="/" replace />;
  return <>{children}</>;
}

/** The company does not have (or switched off) the module of this page. */
export function ModuleOff() {
  return (
    <div className="rounded-xl border border-slate-200 bg-white">
      <EmptyState
        icon={ShieldOff}
        title="This module is not available"
        description="It is not part of your company's plan, or your company administrator has turned it off for your role."
      />
    </div>
  );
}

export function Forbidden() {
  return (
    <div className="rounded-xl border border-slate-200 bg-white">
      <EmptyState
        icon={ShieldOff}
        title="You don't have access to this page"
        description="Your role doesn't include permission for this area. Contact your administrator if you think this is a mistake."
        action={
          <Button variant="outline" onClick={() => window.history.back()}>
            Go back
          </Button>
        }
      />
    </div>
  );
}

export function RequirePermission({ permission, children }: { permission?: string | string[]; children: ReactNode }) {
  const { can, user } = usePermissions();
  const { pathname } = useLocation();
  if (!pathAvailable(pathname, user?.modules)) return <ModuleOff />;
  if (!can(permission)) return <Forbidden />;
  return <>{children}</>;
}

/** Render children only when the user has the permission (for buttons/sections). */
export function Can({ permission, children, fallback = null }: { permission?: string | string[]; children: ReactNode; fallback?: ReactNode }) {
  const { can } = usePermissions();
  return <>{can(permission) ? children : fallback}</>;
}
