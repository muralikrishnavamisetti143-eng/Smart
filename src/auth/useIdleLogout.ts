import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { env } from '@/config/env';
import { useAuth } from './store';

/** Configurable session timeout (Overview §6): sign out after N minutes without interaction. */
export function useIdleLogout() {
  const logout = useAuth((s) => s.logout);
  const navigate = useNavigate();

  useEffect(() => {
    const ms = env.sessionIdleTimeoutMin * 60_000;
    let t: number;
    const reset = () => {
      window.clearTimeout(t);
      t = window.setTimeout(() => {
        logout();
        toast.info('You were signed out after a period of inactivity.');
        navigate('/login', { replace: true });
      }, ms);
    };
    const events = ['mousemove', 'keydown', 'click', 'scroll', 'touchstart'];
    events.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    reset();
    return () => {
      window.clearTimeout(t);
      events.forEach((e) => window.removeEventListener(e, reset));
    };
  }, [logout, navigate]);
}
