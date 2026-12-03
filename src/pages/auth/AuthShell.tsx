import type { ReactNode } from 'react';
import { CalendarClock, MapPin, ShieldCheck, Wallet } from 'lucide-react';
import { env } from '@/config/env';

export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="hidden flex-col justify-between bg-slate-900 p-10 text-white lg:flex">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-600">
            <svg viewBox="0 0 32 32" className="h-6 w-6" aria-hidden>
              <path d="M13 7h6v6h6v6h-6v6h-6v-6H7v-6h6z" fill="#fff" />
            </svg>
          </span>
          <span className="text-lg font-semibold">{env.appName}</span>
        </div>
        <div className="max-w-md">
          <h2 className="text-3xl font-semibold leading-tight">One platform for every shift, every clinician, every payslip.</h2>
          <ul className="mt-8 space-y-4 text-sm text-slate-300">
            {[
              [MapPin, 'Geo-fenced attendance from the ward, kiosk or desk'],
              [CalendarClock, '24×7 rosters with coverage and fatigue rules'],
              [Wallet, 'Attendance-linked, auditable payroll'],
              [ShieldCheck, 'Credential and licence compliance, always audit-ready'],
            ].map(([Icon, text], i) => {
              const I = Icon as typeof MapPin;
              return (
                <li key={i} className="flex items-center gap-3">
                  <span className="rounded-lg bg-slate-800 p-2">
                    <I className="h-4 w-4 text-brand-300" />
                  </span>
                  {text as string}
                </li>
              );
            })}
          </ul>
        </div>
        <p className="text-xs text-slate-500">Authorised hospital staff only. Activity is logged.</p>
      </div>
      <div className="flex items-center justify-center bg-white px-4 py-10 sm:px-8">
        <div className="w-full max-w-sm">{children}</div>
      </div>
    </div>
  );
}
