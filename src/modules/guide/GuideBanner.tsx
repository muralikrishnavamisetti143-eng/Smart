import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { PlayCircle, X } from 'lucide-react';
import { useAuth } from '@/auth/store';
import { forRole } from './role';

/** First days after sign-in: points to the guide video of the person's role, until they open or close it. */
export function GuideBanner() {
  const user = useAuth((s) => s.user);
  const { pathname } = useLocation();
  const key = `hrms-guide-seen:${user?.id}`;
  const [closed, setClosed] = useState(() => localStorage.getItem(key) === '1');
  if (!user || closed || (pathname !== '/' && pathname !== '/platform')) return null;
  const done = () => {
    localStorage.setItem(key, '1');
    setClosed(true);
  };
  return (
    <div className="mb-5 flex items-center gap-3 rounded-xl border border-brand-200 bg-brand-50 px-4 py-3">
      <PlayCircle className="h-6 w-6 shrink-0 text-brand-600" aria-hidden />
      <p className="flex-1 text-sm text-ink">
        New here? A short video shows you every step for your role.{' '}
        <Link to={`/guide?video=${forRole(user)}`} onClick={done} className="font-semibold text-brand-700 underline">
          Watch the video
        </Link>
      </p>
      <button type="button" onClick={done} aria-label="Close this message" className="rounded p-1 text-ink-muted hover:bg-brand-100">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}