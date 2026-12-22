import type { ReactNode } from 'react';
import { ShieldCheck } from 'lucide-react';
import { env } from '@/config/env';
import { useAuth } from '@/auth/store';
import { cn } from '@/lib/utils';
import { HospitalIllustration } from './HospitalIllustration';

/** Teal rounded square with a white medical cross (or the company's logo once it is known). */
export function BrandMark({ className, logo }: { className?: string; logo?: string }) {
  if (logo) return <img src={logo} alt="" className={cn('rounded-xl bg-white object-contain p-1 shadow-sm', className)} />;
  return (
    <span className={cn('flex items-center justify-center rounded-xl bg-brand-600 shadow-sm', className)}>
      <svg viewBox="0 0 32 32" className="h-3/5 w-3/5" aria-hidden>
        <path d="M13 7h6v6h6v6h-6v6h-6v-6H7v-6h6z" fill="#fff" />
      </svg>
    </span>
  );
}

// Soft mint fading to a light sky blue, as in the reference sign-in screen.
const panelBg = { backgroundImage: 'linear-gradient(120deg, #e6f6f1 0%, #def3ef 45%, #cdeaf0 100%)' };

/** Split sign-in layout: brand panel with the hospital scene on the left, the form on the right (stacked on phones). */
export function AuthShell({ children }: { children: ReactNode }) {
  const branding = useAuth((s) => s.user?.company?.branding);
  const appName = branding?.app_name || env.appName;
  return (
    <div className="flex min-h-screen flex-col bg-white lg:grid lg:grid-cols-2">
      {/* Phones / tablets: compact banner */}
      <div className="relative overflow-hidden px-5 pb-6 pt-5 lg:hidden" style={panelBg}>
        <div className="flex items-center gap-2.5">
          <BrandMark logo={branding?.logo} className="h-9 w-9" />
          <span className="text-base font-semibold text-ink">{appName}</span>
        </div>
        <p className="mt-4 text-2xl font-bold leading-tight tracking-tight text-ink">
          For the people <span className="text-brand-600">who care for us.</span>
        </p>
        <p className="mt-1 text-sm text-ink-soft">Your hospital team, shifts and pay in one place.</p>
      </div>

      {/* Desktop: brand panel */}
      <div className="relative hidden flex-col overflow-hidden lg:flex" style={panelBg}>
        <div className="flex items-center gap-3 px-12 pt-10">
          <BrandMark logo={branding?.logo} className="h-11 w-11" />
          <span className="text-lg font-semibold text-ink">{appName}</span>
        </div>
        <div className="px-12 pt-14 xl:pt-20">
          <h2 className="text-5xl font-extrabold leading-[1.08] tracking-tight text-ink xl:text-6xl">
            For the people
            <br />
            who <span className="text-brand-600">care for us.</span>
          </h2>
          <p className="mt-5 max-w-md text-lg text-ink-soft">Your hospital team, shifts and pay in one place.</p>
        </div>
        <div className="mt-auto pt-8">
          <HospitalIllustration className="w-full" />
        </div>
      </div>

      {/* Form */}
      <div className="flex flex-1 flex-col bg-white">
        <div className="flex flex-1 items-center justify-center px-5 py-8 sm:px-10 lg:py-12">
          <div className="w-full max-w-[400px]">{children}</div>
        </div>
        <p className="flex items-center justify-center gap-2 px-5 pb-6 text-xs text-ink-muted">
          <ShieldCheck className="h-4 w-4 text-brand-600" aria-hidden />
          Authorised hospital staff only. Activity is logged.
        </p>
      </div>
    </div>
  );
}
