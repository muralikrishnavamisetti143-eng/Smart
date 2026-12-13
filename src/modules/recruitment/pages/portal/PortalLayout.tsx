import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { HeartPulse } from 'lucide-react';
import { usePortalCompany } from '../../api';

/** Minimal public shell for the careers portal (no login, no app chrome). */
export function PortalLayout({ children }: { children: ReactNode }) {
  const name = usePortalCompany().data?.name;
  return (
    <div className="flex min-h-screen flex-col bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-4">
          <Link to="/careers" className="flex items-center gap-2">
            <span className="rounded-lg bg-brand-600 p-1.5 text-white">
              <HeartPulse className="h-5 w-5" aria-hidden />
            </span>
            <span>
              <span className="block text-sm font-semibold text-ink">{name ?? 'Careers'}</span>
              {name && <span className="block text-xs text-ink-muted">Careers</span>}
            </span>
          </Link>
          <Link to="/careers" className="text-sm font-medium text-brand-700 hover:underline">
            All openings
          </Link>
        </div>
      </header>
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8">{children}</main>
      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto max-w-5xl px-4 py-5 text-xs text-ink-muted">
          © {new Date().getFullYear()} {name ? `${name}. ` : ''}We are an equal-opportunity employer. Personal data you submit is processed only for recruitment, stored securely
          and retained per our candidate privacy notice.
        </div>
      </footer>
    </div>
  );
}
