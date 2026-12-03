import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { ShieldOff } from 'lucide-react';
import { useAuth, usePermissions } from './store';
import { EmptyState, Button } from '@/components/ui';

export function RequireAuth({ children }: { children: ReactNode }) {
  const token = useAuth((s) => s.accessToken);
  const location = useLocation();
  if (!token) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return <>{children}</>;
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
  const { can } = usePermissions();
  if (!can(permission)) return <Forbidden />;
  return <>{children}</>;
}

/** Render children only when the user has the permission (for buttons/sections). */
export function Can({ permission, children, fallback = null }: { permission?: string | string[]; children: ReactNode; fallback?: ReactNode }) {
  const { can } = usePermissions();
  return <>{can(permission) ? children : fallback}</>;
}
