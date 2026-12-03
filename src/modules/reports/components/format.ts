import { formatDate, formatMoney, formatNumber } from '@/lib/utils';
import { env } from '@/config/env';

export type Unit = 'number' | 'percent' | 'money' | 'hours' | 'days';

/** Colour-blind-safe categorical palette (Okabe–Ito). */
export const PALETTE = ['#0072B2', '#E69F00', '#009E73', '#CC79A7', '#56B4E9', '#D55E00', '#7F7F7F'];

/** Zero denominators arrive as null → render "—" (never NaN/Infinity). */
export function fmtValue(v: string | number | null | undefined, unit: Unit | string = 'number'): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'number' && !Number.isFinite(v)) return '—';
  switch (unit) {
    case 'percent':
      return `${formatNumber(v, 1)}%`;
    case 'money':
      return formatMoney(v);
    case 'hours':
      return `${formatNumber(v, 1)} h`;
    case 'days':
      return `${formatNumber(v, 1)} d`;
    case 'date':
      return formatDate(String(v));
    default:
      return typeof v === 'number' ? formatNumber(v, 2) : String(v);
  }
}

/** Compact axis labels: ₹1.2L / ₹3.4Cr / 12k. */
export function compact(v: number, unit?: string) {
  const abs = Math.abs(v);
  const sym = unit === 'money' ? (env.currency === 'INR' ? '₹' : '') : '';
  if (unit === 'money' && env.currency === 'INR') {
    if (abs >= 1e7) return `${sym}${(v / 1e7).toFixed(1)}Cr`;
    if (abs >= 1e5) return `${sym}${(v / 1e5).toFixed(1)}L`;
    if (abs >= 1e3) return `${sym}${(v / 1e3).toFixed(0)}k`;
    return `${sym}${v}`;
  }
  if (abs >= 1e6) return `${sym}${(v / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${sym}${(v / 1e3).toFixed(1)}k`;
  return `${sym}${unit === 'percent' ? v + '%' : v}`;
}
