/** Org-timezone helpers for business dates and local time inputs (stored as UTC ISO). */
import { dayjs } from '@/lib/utils';
import { env } from '@/config/env';

export const orgToday = () => dayjs().tz(env.timezone).format('YYYY-MM-DD');
export const shiftDate = (date: string, days: number) => dayjs.utc(date).add(days, 'day').format('YYYY-MM-DD');
export const monthStart = (date: string) => `${date.slice(0, 7)}-01`;
export const monthEnd = (date: string) => dayjs.utc(monthStart(date)).endOf('month').format('YYYY-MM-DD');
export const fmtBizDate = (date: string, fmt = 'ddd, DD MMM YYYY') => dayjs.utc(date).format(fmt);

/** Local "HH:mm" on a business date (org timezone) → UTC ISO. `nextDay` for times after midnight on a night shift. */
export function localToIso(date: string, hm: string, nextDay = false) {
  return dayjs.tz(`${date} ${hm}`, env.timezone).add(nextDay ? 1 : 0, 'day').toISOString();
}

/** UTC ISO → local "HH:mm" (org timezone). */
export function isoToLocalHm(iso?: string | null) {
  return iso ? dayjs.utc(iso).tz(env.timezone).format('HH:mm') : '';
}

/** Whether a UTC instant falls on the day after the business date (night shift check-out). */
export function isNextDay(date: string, iso?: string | null) {
  return !!iso && dayjs.utc(iso).tz(env.timezone).format('YYYY-MM-DD') > date;
}
