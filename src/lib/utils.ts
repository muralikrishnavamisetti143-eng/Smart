import clsx, { type ClassValue } from 'clsx';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import relativeTime from 'dayjs/plugin/relativeTime';
import { env } from '@/config/env';

dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.extend(relativeTime);

export { dayjs };

export function cn(...inputs: ClassValue[]) {
  return clsx(inputs);
}

/**
 * Money is carried as a decimal STRING from the API (never float math in the UI).
 * We only format for display here.
 */
export function formatMoney(value: string | number | null | undefined, currency = env.currency) {
  if (value === null || value === undefined || value === '') return '—';
  const n = typeof value === 'number' ? value : Number(value);
  if (Number.isNaN(n)) return String(value);
  return new Intl.NumberFormat(env.locale, { style: 'currency', currency, maximumFractionDigits: 2 }).format(n);
}

export function formatNumber(value: number | string | null | undefined, digits = 0) {
  if (value === null || value === undefined || value === '') return '—';
  return new Intl.NumberFormat(env.locale, { maximumFractionDigits: digits }).format(Number(value));
}

/** Timestamps are stored in UTC; render in the organisation timezone. */
export function formatDate(value?: string | null, fmt = 'DD MMM YYYY') {
  if (!value) return '—';
  return dayjs.utc(value).tz(env.timezone).format(fmt);
}

export function formatDateTime(value?: string | null) {
  return formatDate(value, 'DD MMM YYYY, hh:mm A');
}

export function formatTime(value?: string | null) {
  return formatDate(value, 'hh:mm A');
}

export function fromNow(value?: string | null) {
  if (!value) return '—';
  return dayjs.utc(value).fromNow();
}

export function daysUntil(value?: string | null) {
  if (!value) return null;
  return dayjs.utc(value).startOf('day').diff(dayjs().utc().startOf('day'), 'day');
}

/** Mask sensitive identifiers (bank account, PAN, national ID): show last 4 only. */
export function mask(value?: string | null, visible = 4) {
  if (!value) return '—';
  if (value.length <= visible) return value;
  return '•'.repeat(Math.max(4, value.length - visible)) + value.slice(-visible);
}

export function initials(name?: string) {
  if (!name) return '?';
  return name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
}

export function titleCase(s?: string | null) {
  if (!s) return '';
  return s.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function uid(prefix = 'id') {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

export function downloadText(filename: string, content: string, mime = 'text/csv') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function toCsv<T extends Record<string, unknown>>(rows: T[], columns: { key: keyof T; label: string }[]) {
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.map((c) => esc(c.label)).join(','), ...rows.map((r) => columns.map((c) => esc(r[c.key])).join(','))].join('\n');
}
