/** Policy catalogue + resolution (most-specific wins, field by field, effective-dated). */
import type { Policy, PolicyArea, PolicyDefinition, PolicyScope } from '../types';

export const POLICY_AREAS: { value: PolicyArea; label: string }[] = [
  { value: 'attendance', label: 'Attendance' },
  { value: 'overtime', label: 'Overtime' },
  { value: 'leave', label: 'Leave' },
  { value: 'probation_notice', label: 'Probation & notice' },
  { value: 'payroll', label: 'Payroll cut-offs' },
];

/** Lowest → highest precedence. Department and grade are both third-tier; department wins a tie. */
export const SCOPE_PRECEDENCE: PolicyScope[] = ['group', 'facility', 'grade', 'department'];

export const SCOPE_LABELS: Record<PolicyScope, string> = {
  group: 'Group default',
  facility: 'Facility',
  department: 'Department',
  grade: 'Grade',
};

const allScopes: PolicyScope[] = ['group', 'facility', 'department', 'grade'];

export const POLICY_DEFINITIONS: PolicyDefinition[] = [
  {
    key: 'attendance.rules',
    area: 'attendance',
    label: 'Attendance rules',
    description: 'Grace period, late marks, half-day thresholds and punch channels.',
    overridable_at: allScopes,
    fields: [
      { name: 'grace_minutes', label: 'Grace period', type: 'number', unit: 'min', min: 0, max: 60 },
      { name: 'late_marks_per_deduction', label: 'Late marks per half-day deduction', type: 'number', min: 0, max: 10 },
      { name: 'half_day_after_minutes', label: 'Half-day if late beyond', type: 'number', unit: 'min', min: 0, max: 480 },
      { name: 'min_hours_full_day', label: 'Minimum hours for full day', type: 'decimal', unit: 'h' },
      { name: 'geofence_required', label: 'Mobile punch must be inside geo-fence', type: 'boolean' },
      { name: 'allow_mobile_punch', label: 'Allow mobile app punch', type: 'boolean' },
      { name: 'auto_checkout', label: 'Auto check-out at shift end + 4h', type: 'boolean' },
    ],
  },
  {
    key: 'overtime.rules',
    area: 'overtime',
    label: 'Overtime rules',
    description: 'Eligibility thresholds, multipliers and caps. Clinical cadres often override.',
    overridable_at: allScopes,
    fields: [
      { name: 'eligible', label: 'Overtime eligible', type: 'boolean' },
      { name: 'daily_threshold_hours', label: 'OT after (daily)', type: 'decimal', unit: 'h' },
      { name: 'weekly_threshold_hours', label: 'OT after (weekly)', type: 'decimal', unit: 'h' },
      { name: 'multiplier', label: 'Rate multiplier', type: 'decimal', unit: '×' },
      { name: 'holiday_multiplier', label: 'Holiday multiplier', type: 'decimal', unit: '×' },
      { name: 'monthly_cap_hours', label: 'Monthly cap', type: 'number', unit: 'h' },
      { name: 'preapproval_required', label: 'Pre-approval required', type: 'boolean' },
    ],
  },
  {
    key: 'leave.earned',
    area: 'leave',
    label: 'Earned leave',
    description: 'Accrual, carry-forward and encashment for earned/privilege leave.',
    overridable_at: allScopes,
    fields: [
      { name: 'accrual_per_month', label: 'Accrual per month', type: 'decimal', unit: 'days' },
      { name: 'accrual_starts_after_months', label: 'Accrual starts after', type: 'number', unit: 'months' },
      { name: 'carry_forward_max', label: 'Carry-forward cap', type: 'number', unit: 'days' },
      { name: 'encashable', label: 'Encashable at exit', type: 'boolean' },
      { name: 'min_days_per_request', label: 'Minimum days per request', type: 'decimal', unit: 'days' },
    ],
  },
  {
    key: 'leave.sick',
    area: 'leave',
    label: 'Sick leave',
    description: 'Annual quota and medical-certificate requirement.',
    overridable_at: allScopes,
    fields: [
      { name: 'annual_quota', label: 'Annual quota', type: 'number', unit: 'days' },
      { name: 'certificate_after_days', label: 'Medical certificate after', type: 'number', unit: 'days' },
      { name: 'carry_forward', label: 'Carry forward unused', type: 'boolean' },
    ],
  },
  {
    key: 'probation.rules',
    area: 'probation_notice',
    label: 'Probation',
    description: 'Probation length, extension and confirmation review.',
    overridable_at: allScopes,
    fields: [
      { name: 'probation_months', label: 'Probation period', type: 'number', unit: 'months' },
      { name: 'max_extension_months', label: 'Maximum extension', type: 'number', unit: 'months' },
      { name: 'review_days_before_end', label: 'Review reminder before end', type: 'number', unit: 'days' },
      { name: 'notice_days_during_probation', label: 'Notice during probation', type: 'number', unit: 'days' },
    ],
  },
  {
    key: 'notice.rules',
    area: 'probation_notice',
    label: 'Notice period',
    description: 'Notice after confirmation and buy-out rules.',
    overridable_at: allScopes,
    fields: [
      { name: 'notice_days', label: 'Notice period', type: 'number', unit: 'days' },
      { name: 'buyout_allowed', label: 'Notice buy-out allowed', type: 'boolean' },
      { name: 'leave_adjustable', label: 'Leave can be adjusted against notice', type: 'boolean' },
    ],
  },
  {
    key: 'payroll.cutoffs',
    area: 'payroll',
    label: 'Payroll cut-offs',
    description: 'Attendance/input cut-off days and pay date for the monthly cycle.',
    overridable_at: ['group', 'facility'],
    fields: [
      { name: 'attendance_cutoff_day', label: 'Attendance cut-off day', type: 'number', min: 1, max: 31 },
      { name: 'inputs_cutoff_day', label: 'Variable inputs cut-off day', type: 'number', min: 1, max: 31 },
      { name: 'pay_day', label: 'Pay day', type: 'number', min: 1, max: 31 },
      { name: 'arrears_window_months', label: 'Arrears look-back window', type: 'number', unit: 'months' },
      {
        name: 'payslip_release',
        label: 'Payslip release',
        type: 'select',
        options: [
          { value: 'on_lock', label: 'When payroll is locked' },
          { value: 'on_pay_day', label: 'On pay day' },
        ],
      },
    ],
  },
];

export const definitionFor = (key: string) => POLICY_DEFINITIONS.find((d) => d.key === key);

export interface ResolveContext {
  facility_id?: string | null;
  department_id?: string | null;
  grade_id?: string | null;
  as_of: string; // YYYY-MM-DD
}

/** Policy in force for one scope node on a date: latest effective_from ≤ as_of, not inactive. */
export function inForce(policies: Policy[], key: string, scope: PolicyScope, scopeRef: string | null, asOf: string) {
  return policies
    .filter((p) => p.key === key && p.scope === scope && (p.scope_ref ?? null) === (scopeRef ?? null) && p.status !== 'inactive' && p.effective_from <= asOf)
    .sort((a, b) => (a.effective_from < b.effective_from ? 1 : -1))[0];
}

export function resolvePolicy(policies: Policy[], key: string, c: ResolveContext) {
  const def = definitionFor(key);
  const nodes: { scope: PolicyScope; ref: string | null }[] = [
    { scope: 'group', ref: null },
    ...(c.facility_id ? [{ scope: 'facility' as const, ref: c.facility_id }] : []),
    ...(c.grade_id ? [{ scope: 'grade' as const, ref: c.grade_id }] : []),
    ...(c.department_id ? [{ scope: 'department' as const, ref: c.department_id }] : []),
  ];
  const chain = nodes.map((n) => inForce(policies, key, n.scope, n.ref, c.as_of)).filter((p): p is Policy => !!p);
  const fields = (def?.fields ?? []).map((f) => {
    let hit: Policy | undefined;
    chain.forEach((p) => {
      if (p.value[f.name] !== undefined && p.value[f.name] !== '') hit = p;
    });
    return {
      name: f.name,
      label: f.label,
      value: hit ? hit.value[f.name]! : null,
      source_scope: hit?.scope ?? null,
      source_label: hit?.scope_label ?? null,
      policy_id: hit?.id ?? null,
      policy_version: hit?.version ?? null,
      effective_from: hit?.effective_from ?? null,
    };
  });
  return {
    key,
    as_of: c.as_of,
    fields,
    chain: chain.map((p) => ({ scope: p.scope, label: p.scope_label, policy_id: p.id, version: p.version, effective_from: p.effective_from, value: p.value })),
  };
}

/** Compute active / scheduled / superseded for display. */
export function computeStatuses(policies: Policy[], today: string) {
  const groups = new Map<string, Policy[]>();
  policies.forEach((p) => {
    const k = `${p.key}|${p.scope}|${p.scope_ref ?? ''}`;
    groups.set(k, [...(groups.get(k) ?? []), p]);
  });
  groups.forEach((list) => {
    const live = list.filter((p) => p.status !== 'inactive');
    const current = live.filter((p) => p.effective_from <= today).sort((a, b) => (a.effective_from < b.effective_from ? 1 : -1))[0];
    live.forEach((p) => {
      p.status = p.effective_from > today ? 'scheduled' : p === current ? 'active' : 'superseded';
    });
  });
  return policies;
}

export function formatPolicyValue(v: unknown, unit?: string) {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return unit ? `${v} ${unit}` : String(v);
}
