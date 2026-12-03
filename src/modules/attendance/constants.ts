import type { Option } from '@/components/ui';
import type { DailyStatus, ExceptionType, LiveStatus, PunchReason, PunchSource, RegularizationType, WorkMode } from './types';

export const DAILY_STATUS_LABEL: Record<DailyStatus, string> = {
  present: 'Present',
  late: 'Late',
  early_out: 'Early out',
  half_day: 'Half day',
  absent: 'Absent',
  on_leave: 'On leave',
  holiday: 'Holiday',
  weekly_off: 'Weekly off',
  not_yet_in: 'Not yet in',
  in_progress: 'In progress',
  no_shift: 'No shift',
};

/** Grid cell styling — always paired with a text code (never colour alone). */
export const DAILY_CELL: Record<DailyStatus, { code: string; cls: string }> = {
  present: { code: 'P', cls: 'bg-emerald-50 text-emerald-700' },
  late: { code: 'LT', cls: 'bg-amber-50 text-amber-800' },
  early_out: { code: 'EO', cls: 'bg-amber-50 text-amber-800' },
  half_day: { code: 'HD', cls: 'bg-orange-50 text-orange-700' },
  absent: { code: 'A', cls: 'bg-red-50 text-red-700' },
  on_leave: { code: 'L', cls: 'bg-violet-50 text-violet-700' },
  holiday: { code: 'H', cls: 'bg-sky-50 text-sky-700' },
  weekly_off: { code: 'WO', cls: 'bg-slate-50 text-slate-500' },
  not_yet_in: { code: '·', cls: 'bg-white text-slate-400' },
  in_progress: { code: 'IN', cls: 'bg-blue-50 text-blue-700' },
  no_shift: { code: '?', cls: 'bg-slate-100 text-slate-600' },
};

export const DAILY_STATUS_OPTIONS: Option[] = (['present', 'late', 'early_out', 'half_day', 'absent', 'on_leave', 'weekly_off'] as DailyStatus[]).map((s) => ({ value: s, label: DAILY_STATUS_LABEL[s] }));

export const LIVE_STATUS_LABEL: Record<LiveStatus, string> = {
  present: 'Present',
  late: 'Late',
  absent: 'Absent / no-show',
  on_leave: 'On leave',
  not_yet_in: 'Not yet in',
  checked_out: 'Checked out',
  off_duty: 'Off duty',
};

export const WORK_MODE_LABEL: Record<WorkMode, string> = {
  office: 'Office',
  work_from_home: 'Work from home',
  hybrid: 'Hybrid',
  field: 'Field',
  anywhere: 'Anywhere',
};
export const WORK_MODE_OPTIONS: Option[] = (Object.keys(WORK_MODE_LABEL) as WorkMode[]).map((m) => ({ value: m, label: WORK_MODE_LABEL[m] }));

export const SOURCE_LABEL: Record<PunchSource, string> = { mobile: 'Mobile GPS', web: 'Web', kiosk: 'Kiosk', card: 'Access card' };

export const REASON_LABEL: Record<PunchReason, string> = {
  OUTSIDE_GEOFENCE: 'Outside geo-fence',
  LOW_ACCURACY: 'Low GPS accuracy',
  MOCK_LOCATION: 'Mock location detected',
  LOCATION_REQUIRED: 'Location required',
  SOURCE_NOT_ALLOWED: 'Channel not allowed',
  HOME_NOT_REGISTERED: 'Home not registered',
  CLOCK_SKEW: 'Device clock skew',
  MANUAL_RESOLUTION: 'Manual resolution',
};

export const EXCEPTION_LABEL: Record<ExceptionType, string> = {
  no_show: 'No-show',
  late: 'Late arrival',
  missing_punch: 'Missing punch',
  out_of_fence: 'Out of fence',
  flagged_punch: 'Flagged punch',
  mock_location: 'Mock location',
  low_accuracy: 'Low accuracy',
};

export const REG_TYPE_LABEL: Record<RegularizationType, string> = {
  missed_in: 'Missed check-in',
  missed_out: 'Missed check-out',
  missed_both: 'Missed check-in and check-out',
  wrong_time: 'Wrong time recorded',
  off_site: 'Approved off-site work',
};
export const REG_TYPE_OPTIONS: Option[] = (Object.keys(REG_TYPE_LABEL) as RegularizationType[]).map((t) => ({ value: t, label: REG_TYPE_LABEL[t] }));

export const DOW_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const FLAG_LABEL: Record<string, string> = {
  missing_out: 'Missing check-out',
  missing_in: 'Missing check-in',
  flagged_pending: 'Flagged punch pending',
  out_of_fence: 'Out-of-fence attempt',
  regularized: 'Regularised',
  corrected: 'HR corrected',
  no_show: 'No-show',
  worked_on_off: 'Worked on weekly off',
};

/** Minutes → "7h 45m". */
export function fmtMinutes(m?: number | null) {
  if (!m) return '0m';
  const h = Math.floor(m / 60);
  const mm = Math.round(m % 60);
  return h ? `${h}h${mm ? ` ${mm}m` : ''}` : `${mm}m`;
}
