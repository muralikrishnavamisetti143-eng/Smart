import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { HeartPulse } from 'lucide-react';

/** Minimal public shell for the careers portal (no login, no app chrome). */
export function PortalLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-4">
          <Link to="/careers" className="flex items-center gap-2">
            <span className="rounded-lg bg-brand-600 p-1.5 text-white">
              <HeartPulse className="h-5 w-5" aria-hidden />
            </span>
            <span>
              <span className="block text-sm font-semibold text-ink">City General Hospital</span>
              <span className="block text-xs text-ink-muted">Careers</span>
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
          © {new Date().getFullYear()} City General Hospital group. We are an equal-opportunity employer. Personal data you submit is processed only for recruitment, stored securely
          and retained per our candidate privacy notice.
        </div>
      </footer>
    </div>
  );
}

export const PRIVACY_NOTICE = `We collect your name, contact details, resume and any information you choose to share in order to assess your application for this and similar roles. Your data is stored in secure, access-controlled systems in India and is visible only to our recruitment team and the hiring managers and interviewers involved. We retain unsuccessful applications for 12 months, after which they are deleted or anonymised. You can request access, correction or erasure at any time by writing to careers-privacy@cityhospital.example. Professional registration and background checks are carried out only if you receive an offer.`;
