/**
 * Mock API handlers for module: performance (Module 9). Registered once by src/lib/mock/handlers/index.ts.
 * Real paths from the spec (§7) under /perf/*. Collections are prefixed `perf_`.
 * This module never changes employee lifecycle state or pay — it records outcomes and hand-off status only.
 */
import { badRequest, conflict, forbidden, mock, MockError, notFound, paginate, textMatch } from '@/lib/mock/adapter';
import { db, newId, nowIso } from '@/lib/mock/db';
import { approverFor, audit, col, ctx, empById, empRef, inScope, notify, notifyRole, type Ctx } from '@/lib/mock/shared';
import { dayjs } from '@/lib/utils';
import type {
  Appraisal,
  AppraisalPermissions,
  AppraisalStage,
  Criterion,
  Cycle,
  FeedbackView,
  Goal,
  GoalDraft,
  Outcome,
  ProbationReview,
  Scores,
  Training,
  TrainingRecord,
} from './types';
import { APPRAISAL_STAGES, STAGE_LABELS } from './types';

/* ------------------------------------------------------------------ */
/* Stored shapes                                                       */
/* ------------------------------------------------------------------ */

type SCycle = Omit<Cycle, 'stats'>;
type SGoal = Omit<Goal, 'employee' | 'department_name' | 'aligned_to_title'>;
type SAppraisal = Omit<Appraisal, 'employee' | 'manager' | 'cycle_name' | 'cycle_status'>;
type SFeedback = { id: string; appraisal_id: string; reviewer_id: string; anonymous: boolean; scores: Scores; comments: string; submitted_at: string };
type SProbation = Omit<ProbationReview, 'employee' | 'manager' | 'days_to_end' | 'status' | 'overdue'>;
type STraining = Omit<Training, 'stats'>;
type SRecord = {
  id: string;
  employee_id: string;
  training_id: string;
  assigned_at: string;
  assigned_by_name: string;
  due_date: string | null;
  completed_at: string | null;
  expiry_date: string | null;
  verified: boolean;
  verified_by_name: string | null;
  evidence_name: string | null;
};
type SOutcome = Omit<Outcome, 'employee' | 'cycle_name'> & { employee_id: string; cycle_id: string };

/* ------------------------------------------------------------------ */
/* Seeds                                                               */
/* ------------------------------------------------------------------ */

const SCALE = { min: 1, max: 5, labels: ['Unsatisfactory', 'Needs improvement', 'Meets expectations', 'Exceeds expectations', 'Outstanding'] };

const CRITERIA: Criterion[] = [
  { id: 'c_clin', name: 'Clinical / technical competence', weight: 30, kind: 'competency', description: 'Safe, evidence-based practice for the role' },
  { id: 'c_care', name: 'Patient care & safety', weight: 25, kind: 'competency', description: 'Patient experience, safety incidents, protocols' },
  { id: 'c_goals', name: 'Goal / KPI achievement', weight: 25, kind: 'goals', description: 'Weighted roll-up of agreed goals' },
  { id: 'c_team', name: 'Teamwork & communication', weight: 10, kind: 'competency' },
  { id: 'c_att', name: 'Attendance & punctuality', weight: 10, kind: 'competency', description: 'Auto KPI from Attendance' },
];

function seedCycles(): SCycle[] {
  return [
    {
      id: 'cyc_fy2627',
      name: 'Annual Appraisal FY 2026-27',
      type: 'annual',
      period_start: '2026-04-01',
      period_end: '2027-03-31',
      rating_scale: SCALE,
      criteria: CRITERIA,
      stage_dates: { self_due: '2026-11-15', manager_due: '2026-12-10', feedback_due: '2026-12-20', calibration_due: '2027-01-10', signoff_due: '2027-01-25' },
      status: 'open',
      anonymous_360: true,
      version: 1,
      created_at: '2026-10-20T05:00:00Z',
      locked_at: null,
    },
    {
      id: 'cyc_prob26',
      name: 'Probation-end reviews 2026',
      type: 'probation',
      period_start: '2026-01-01',
      period_end: '2026-12-31',
      rating_scale: SCALE,
      criteria: [
        { id: 'c_clin', name: 'Clinical / technical competence', weight: 40, kind: 'competency' },
        { id: 'c_care', name: 'Patient care & safety', weight: 30, kind: 'competency' },
        { id: 'c_team', name: 'Teamwork & communication', weight: 15, kind: 'competency' },
        { id: 'c_att', name: 'Attendance & punctuality', weight: 15, kind: 'competency' },
      ],
      stage_dates: { self_due: '2026-12-31', manager_due: '2026-12-31', feedback_due: '2026-12-31', calibration_due: '2026-12-31', signoff_due: '2026-12-31' },
      status: 'open',
      anonymous_360: false,
      version: 1,
      created_at: '2026-01-02T05:00:00Z',
      locked_at: null,
    },
    {
      id: 'cyc_fy2526',
      name: 'Annual Appraisal FY 2025-26',
      type: 'annual',
      period_start: '2025-04-01',
      period_end: '2026-03-31',
      rating_scale: SCALE,
      criteria: CRITERIA,
      stage_dates: { self_due: '2025-11-15', manager_due: '2025-12-10', feedback_due: '2025-12-20', calibration_due: '2026-01-10', signoff_due: '2026-01-25' },
      status: 'locked',
      anonymous_360: true,
      version: 2,
      created_at: '2025-10-15T05:00:00Z',
      locked_at: '2026-02-15T10:00:00Z',
    },
  ];
}

function seedGoals(): SGoal[] {
  const g = (
    id: string,
    level: SGoal['level'],
    employee_id: string | null,
    department_id: string,
    title: string,
    target: string,
    weight: number,
    progress: number,
    aligned_to: string | null = null,
    kpi_type: SGoal['kpi_type'] = 'manager_rated',
    kpi_ref: string | null = null,
    kpi_source_available = true,
  ): SGoal => ({
    id,
    cycle_id: 'cyc_fy2627',
    level,
    employee_id,
    department_id,
    title,
    target,
    weight,
    progress,
    aligned_to,
    kpi_type,
    kpi_ref,
    kpi_source_available,
    due_date: '2027-03-31',
    status: 'agreed',
    updated_at: '2026-11-10T06:00:00Z',
  });
  const individual = (emp: string, p: number[], prefix: string): SGoal[] => [
    g(`${prefix}_1`, 'individual', emp, 'dep_icu', 'Zero central-line infections on assigned patients', '0 CLABSI on assigned lines', 30, p[0]!, 'gl_icu_1'),
    g(`${prefix}_2`, 'individual', emp, 'dep_icu', 'Complete all mandatory clinical training on time', 'BLS/ACLS/IC valid all year', 25, p[1]!, 'gl_icu_2', 'auto', 'training.compliance'),
    g(`${prefix}_3`, 'individual', emp, 'dep_icu', 'Patient feedback score for shifts worked', '≥ 4.5 / 5 average', 25, p[2]!, 'gl_icu_3', 'auto', 'his.patient_feedback', false),
    g(`${prefix}_4`, 'individual', emp, 'dep_icu', 'Punctuality — on-time shift starts', '≥ 97% on-time', 20, p[3]!, null, 'auto', 'attendance.punctuality'),
  ];
  return [
    g('gl_icu_1', 'department', null, 'dep_icu', 'Reduce CLABSI rate', '< 1.0 per 1,000 line days', 40, 55),
    g('gl_icu_2', 'department', null, 'dep_icu', '100% mandatory-training compliance', 'No lapsed BLS/ACLS in ICU', 30, 70, null, 'auto', 'training.compliance'),
    g('gl_icu_3', 'department', null, 'dep_icu', 'Improve patient & family satisfaction', '≥ 4.5 / 5', 30, 60, null, 'auto', 'his.patient_feedback', false),
    ...individual('emp_008', [60, 80, 55, 90], 'gl_008'),
    ...individual('emp_011', [50, 40, 60, 85], 'gl_011'),
    ...individual('emp_015', [45, 30, 50, 70], 'gl_015'),
    ...individual('emp_023', [70, 100, 65, 95], 'gl_023'),
  ];
}

const sc = (a: number, b: number, c: number, d: number, e: number): Scores => ({ c_clin: a, c_care: b, c_goals: c, c_team: d, c_att: e });

function weighted(scores: Scores, criteria: Criterion[]) {
  let sum = 0;
  let w = 0;
  criteria.forEach((cr) => {
    const v = scores[cr.id];
    if (typeof v === 'number') {
      sum += v * cr.weight;
      w += cr.weight;
    }
  });
  return w ? Math.round((sum / w) * 10) / 10 : 0;
}

function seedAppraisals(): SAppraisal[] {
  const T = (d: string) => `${d}T06:00:00Z`;
  const mk = (
    id: string,
    cycle_id: string,
    employee_id: string,
    manager_id: string,
    stage: AppraisalStage,
    self?: Scores,
    mgr?: Scores,
    cal?: { to: number; note: string },
    reviewers: { id: string; done: boolean }[] = [],
  ): SAppraisal => {
    const e = empById(employee_id)!;
    const idx = APPRAISAL_STAGES.indexOf(stage);
    const mgrName = empById(manager_id)?.full_name ?? 'Manager';
    const rating = mgr ? weighted(mgr, CRITERIA) : null;
    const history: SAppraisal['history'] = [{ at: T(cycle_id === 'cyc_fy2627' ? '2026-10-21' : '2025-10-16'), by_name: 'Ananya Rao', action: 'Cycle launched — self-assessment due' }];
    if (self && idx >= 1) history.unshift({ at: T(cycle_id === 'cyc_fy2627' ? '2026-11-12' : '2025-11-12'), by_name: e.full_name, action: 'Self-assessment submitted' });
    if (mgr && idx >= 2) history.unshift({ at: T(cycle_id === 'cyc_fy2627' ? '2026-11-28' : '2025-12-05'), by_name: mgrName, action: `Manager review submitted (${rating})` });
    if (idx >= 3) history.unshift({ at: T(cycle_id === 'cyc_fy2627' ? '2026-11-30' : '2025-12-20'), by_name: mgrName, action: '360 feedback closed' });
    if (cal && idx >= 4) history.unshift({ at: T(cycle_id === 'cyc_fy2627' ? '2026-11-30' : '2026-01-08'), by_name: 'Ananya Rao', action: `Calibrated ${rating} → ${cal.to}`, note: cal.note });
    const final = idx >= 5 ? (cal?.to ?? rating) : null;
    if (idx >= 5) history.unshift({ at: T(cycle_id === 'cyc_fy2627' ? '2026-11-30' : '2026-01-20'), by_name: mgrName, action: 'Signed off — rating available' });
    if (idx >= 6) history.unshift({ at: T(cycle_id === 'cyc_fy2627' ? '2026-12-01' : '2026-01-24'), by_name: e.full_name, action: 'Acknowledged by employee' });
    return {
      id,
      cycle_id,
      employee_id,
      manager_id,
      department_id: e.department_id,
      stage,
      self_assessment: self && idx >= 1 ? { scores: self, comments: 'Consistently covered extra shifts during the monsoon surge; completed ventilator workshop.', submitted_at: T('2026-11-12') } : null,
      manager_review: mgr && idx >= 2 ? { scores: mgr, comments: 'Reliable, calm under pressure. Needs to mentor juniors more actively.', rating: rating!, submitted_at: T('2026-11-28'), by_name: mgrName } : null,
      feedback_requests: reviewers.map((r, i) => ({ id: `${id}_fr${i}`, reviewer_id: r.id, status: r.done ? 'submitted' : 'requested', requested_at: T('2026-11-05'), submitted_at: r.done ? T('2026-11-25') : null })),
      calibration: cal && idx >= 4 ? { original_rating: rating!, adjusted_rating: cal.to, note: cal.note, by_name: 'Ananya Rao', at: T('2026-11-30') } : null,
      final_rating: final,
      signoff: idx >= 5 ? { by_name: mgrName, at: T('2026-11-30') } : null,
      acknowledgement: idx >= 6 ? { at: T('2026-12-01'), comment: 'Thank you — agree with the development plan.' } : null,
      outcome_id: null,
      history,
      updated_at: T('2026-11-30'),
    };
  };
  const C = 'cyc_fy2627';
  return [
    mk('apr_008', C, 'emp_008', 'emp_004', 'self', undefined, undefined, undefined, [{ id: 'emp_011', done: false }, { id: 'emp_023', done: false }]),
    mk('apr_011', C, 'emp_011', 'emp_004', 'manager', sc(4, 4, 3, 4, 5), undefined, undefined, [{ id: 'emp_008', done: false }]),
    mk('apr_023', C, 'emp_023', 'emp_004', 'feedback', sc(4, 5, 4, 4, 5), sc(4, 4, 4, 5, 5), undefined, [{ id: 'emp_011', done: true }, { id: 'emp_029', done: true }, { id: 'emp_008', done: false }]),
    mk('apr_004', C, 'emp_004', 'emp_002', 'manager', sc(5, 5, 4, 4, 5)),
    mk('apr_005', C, 'emp_005', 'emp_004', 'calibration', sc(4, 4, 4, 5, 4), sc(4, 5, 4, 4, 4)),
    mk('apr_017', C, 'emp_017', 'emp_005', 'calibration', sc(4, 4, 3, 4, 4), sc(3, 4, 3, 3, 4)),
    mk('apr_021', C, 'emp_021', 'emp_020', 'calibration', sc(3, 3, 3, 3, 3), sc(2, 3, 2, 3, 2)),
    mk('apr_003', C, 'emp_003', 'emp_002', 'calibration', sc(5, 5, 5, 4, 4), sc(5, 5, 4, 4, 5)),
    mk('apr_029', C, 'emp_029', 'emp_002', 'signoff', sc(4, 4, 4, 4, 4), sc(4, 4, 3, 4, 4), { to: 3.8, note: 'Aligned with OT nursing peers after calibration panel.' }),
    mk('apr_012', C, 'emp_012', 'emp_002', 'acknowledgement', sc(4, 4, 4, 4, 4), sc(4, 4, 4, 4, 4), { to: 4.0, note: 'No change — consistent with radiology cohort.' }),
    mk('apr_013', C, 'emp_013', 'emp_002', 'completed', sc(5, 4, 5, 4, 5), sc(5, 4, 4, 5, 5), { to: 4.5, note: 'Upheld — NABL audit lead.' }),
    mk('apr_009', C, 'emp_009', 'emp_003', 'manager', sc(4, 4, 4, 3, 4)),
    mk('apr_027', C, 'emp_027', 'emp_013', 'manager', sc(3, 4, 3, 4, 4)),
    mk('apr_019', C, 'emp_019', 'emp_002', 'self'),
    mk('apr_010', C, 'emp_010', 'emp_001', 'self'),
    // Locked FY 2025-26 history
    mk('apr_h008', 'cyc_fy2526', 'emp_008', 'emp_004', 'completed', sc(4, 4, 4, 4, 4), sc(4, 4, 4, 3, 4), { to: 3.9, note: 'Upheld.' }),
    mk('apr_h011', 'cyc_fy2526', 'emp_011', 'emp_004', 'completed', sc(4, 4, 3, 4, 4), sc(4, 3, 3, 4, 4), { to: 3.6, note: 'Upheld.' }),
    mk('apr_h005', 'cyc_fy2526', 'emp_005', 'emp_004', 'completed', sc(4, 4, 4, 4, 4), sc(4, 4, 4, 5, 4), { to: 4.1, note: 'Upheld.' }),
    mk('apr_h013', 'cyc_fy2526', 'emp_013', 'emp_002', 'completed', sc(4, 4, 4, 4, 5), sc(4, 4, 4, 5, 5), { to: 4.3, note: 'Upheld.' }),
    mk('apr_h021', 'cyc_fy2526', 'emp_021', 'emp_020', 'completed', sc(3, 3, 3, 3, 3), sc(3, 2, 2, 3, 3), { to: 2.6, note: 'Lowered — repeated medication-chart omissions.' }),
  ].map((a) => (a.id === 'apr_013' ? { ...a, outcome_id: 'out_013' } : a.id === 'apr_h021' ? { ...a, outcome_id: 'out_h021' } : a.id === 'apr_h013' ? { ...a, outcome_id: 'out_h013' } : a));
}

function seedFeedback(): SFeedback[] {
  return [
    { id: 'fb_1', appraisal_id: 'apr_023', reviewer_id: 'emp_011', anonymous: true, scores: { c_clin: 4, c_care: 5, c_team: 5 }, comments: 'Always first to help during codes. Could document handovers in more detail.', submitted_at: '2026-11-25T08:00:00Z' },
    { id: 'fb_2', appraisal_id: 'apr_023', reviewer_id: 'emp_029', anonymous: true, scores: { c_clin: 4, c_care: 4, c_team: 4 }, comments: 'Strong with families of critical patients. Keen to learn new equipment.', submitted_at: '2026-11-26T08:00:00Z' },
  ];
}

function seedProbation(): SProbation[] {
  return [
    {
      id: 'prb_015',
      employee_id: 'emp_015',
      department_id: 'dep_icu',
      probation_start: '2024-06-03',
      probation_end: '2026-11-25',
      recommendation: null,
      decision: null,
      handoff_status: null,
      extensions: 1,
      history: [{ at: '2025-12-01T06:00:00Z', by_name: 'Ananya Rao', action: 'Probation extended to 25 Nov 2026', note: 'Contract renewal; complete ICU competency sign-off.' }],
    },
    { id: 'prb_025', employee_id: 'emp_025', department_id: 'dep_icu', probation_start: '2026-07-01', probation_end: '2026-12-31', recommendation: null, decision: null, handoff_status: null, extensions: 0, history: [] },
    {
      id: 'prb_027',
      employee_id: 'emp_027',
      department_id: 'dep_lab',
      probation_start: '2024-11-18',
      probation_end: '2026-12-15',
      recommendation: { value: 'confirm', comment: 'Meets all bench competencies; zero QC failures in last quarter.', by_name: 'Deepa Kulkarni', at: '2026-11-27T07:00:00Z' },
      decision: null,
      handoff_status: null,
      extensions: 0,
      history: [{ at: '2026-11-27T07:00:00Z', by_name: 'Deepa Kulkarni', action: 'Recommended: Confirm' }],
    },
    {
      id: 'prb_023',
      employee_id: 'emp_023',
      department_id: 'dep_icu',
      probation_start: '2023-09-11',
      probation_end: '2024-03-11',
      recommendation: { value: 'confirm', comment: 'Excellent ICU orientation outcome.', by_name: 'Meera Iyer', at: '2024-03-01T07:00:00Z' },
      decision: { value: 'confirm', reason: 'Recommendation accepted.', by_name: 'Ananya Rao', at: '2024-03-05T07:00:00Z', new_end: null },
      handoff_status: 'handed_off',
      extensions: 0,
      history: [{ at: '2024-03-05T07:00:00Z', by_name: 'Ananya Rao', action: 'Decision: Confirm — handed to Core HR' }],
    },
  ];
}

function seedTrainings(): STraining[] {
  return [
    { id: 'trn_bls', code: 'BLS', name: 'Basic Life Support (BLS)', type: 'clinical_mandatory', provider: 'AHA-certified training centre', mandatory_for_roles: ['doctor', 'nurse', 'technician'], validity_months: 24, description: 'Adult & paediatric CPR, AED, choking.' },
    { id: 'trn_acls', code: 'ACLS', name: 'Advanced Cardiac Life Support (ACLS)', type: 'clinical_mandatory', provider: 'AHA-certified training centre', mandatory_for_roles: ['doctor', 'nurse'], validity_months: 24, description: 'Required for doctors and ICU/ER nurses.' },
    { id: 'trn_ic', code: 'IC', name: 'Infection Prevention & Control', type: 'clinical_mandatory', provider: 'Hospital Infection Control Committee', mandatory_for_roles: ['doctor', 'nurse', 'technician'], validity_months: 12, description: 'Hand hygiene, PPE, BMW segregation, bundle care.' },
    { id: 'trn_fire', code: 'FIRE', name: 'Fire Safety & Evacuation', type: 'mandatory', provider: 'Facilities & Safety', mandatory_for_roles: ['all'], validity_months: 12, description: 'Fire drill, RACE/PASS, evacuation routes.' },
    { id: 'trn_vent', code: 'VENT', name: 'Ventilator Management Workshop', type: 'professional', provider: 'Dept. of Critical Care', mandatory_for_roles: [], validity_months: null },
    { id: 'trn_comm', code: 'COMM', name: 'Compassionate Communication with Families', type: 'soft_skill', provider: 'L&D', mandatory_for_roles: [], validity_months: null },
  ];
}

function seedRecords(): SRecord[] {
  const r = (id: string, emp: string, trn: string, completed: string | null, due: string | null = null, verified = true): SRecord => {
    const t = seedTrainings().find((x) => x.id === trn)!;
    return {
      id,
      employee_id: emp,
      training_id: trn,
      assigned_at: '2024-01-10T05:00:00Z',
      assigned_by_name: 'Ananya Rao',
      due_date: due,
      completed_at: completed,
      expiry_date: completed && t.validity_months ? dayjs(completed).add(t.validity_months, 'month').format('YYYY-MM-DD') : null,
      verified: completed ? verified : false,
      verified_by_name: completed && verified ? 'Kavya Sharma' : null,
      evidence_name: completed ? `${t.code}-certificate.pdf` : null,
    };
  };
  return [
    r('tr_01', 'emp_008', 'trn_bls', '2025-01-10'), // expires 10 Jan 2027 → 60-day band
    r('tr_02', 'emp_008', 'trn_ic', '2026-03-05'),
    r('tr_03', 'emp_011', 'trn_bls', '2024-11-20'), // expired → blocks rostering
    r('tr_04', 'emp_011', 'trn_acls', '2025-06-14'),
    r('tr_05', 'emp_009', 'trn_acls', '2024-12-15'), // expires 15 Dec 2026 → 30-day band
    r('tr_06', 'emp_003', 'trn_acls', '2025-02-20'), // 90-day band
    r('tr_07', 'emp_003', 'trn_bls', '2025-08-02'),
    r('tr_08', 'emp_015', 'trn_ic', null, '2026-11-15'), // assigned, overdue
    r('tr_09', 'emp_015', 'trn_bls', '2025-09-01'),
    r('tr_10', 'emp_025', 'trn_bls', null, '2026-12-20'),
    r('tr_11', 'emp_025', 'trn_ic', '2026-07-08'),
    r('tr_12', 'emp_021', 'trn_fire', '2025-12-05'), // 4 days left
    r('tr_13', 'emp_023', 'trn_bls', '2026-02-11'),
    r('tr_14', 'emp_023', 'trn_acls', '2026-02-12'),
    r('tr_15', 'emp_004', 'trn_acls', '2024-10-30'), // expired
    r('tr_16', 'emp_005', 'trn_bls', '2025-05-19'),
    r('tr_17', 'emp_017', 'trn_ic', '2025-11-10'), // expired IC
    r('tr_18', 'emp_029', 'trn_bls', '2025-03-03'),
    r('tr_19', 'emp_012', 'trn_ic', '2026-01-15'),
    r('tr_20', 'emp_013', 'trn_bls', '2025-12-22'),
    r('tr_21', 'emp_014', 'trn_fire', '2026-01-20'),
    r('tr_22', 'emp_030', 'trn_acls', '2024-10-01'),
    r('tr_23', 'emp_008', 'trn_vent', '2026-08-18'),
    r('tr_24', 'emp_024', 'trn_acls', '2026-11-28', null, false), // completed, awaiting verification
    r('tr_25', 'emp_021', 'trn_bls', null, '2027-01-15'),
  ];
}

function seedOutcomes(): SOutcome[] {
  return [
    {
      id: 'out_013',
      appraisal_id: 'apr_013',
      employee_id: 'emp_013',
      cycle_id: 'cyc_fy2627',
      type: 'increment',
      final_rating: 4.5,
      rating_band: 'Outstanding',
      basis: "Rating band 'Outstanding' → increment band A (per policy matrix)",
      effective_date: '2027-04-01',
      notes: 'Payroll to compute revised CTC.',
      proposed_designation: null,
      proposed_grade: null,
      pip: null,
      handoff_target: 'payroll',
      handoff_status: 'handed_off',
      created_by_name: 'Ananya Rao',
      created_at: '2026-12-01T05:00:00Z',
    },
    {
      id: 'out_h013',
      appraisal_id: 'apr_h013',
      employee_id: 'emp_013',
      cycle_id: 'cyc_fy2526',
      type: 'promotion',
      final_rating: 4.3,
      rating_band: 'Exceeds expectations',
      basis: 'Promotion to Senior Lab Technician',
      effective_date: '2026-04-01',
      proposed_designation: 'Senior Lab Technician',
      proposed_grade: 'T1',
      pip: null,
      handoff_target: 'core_hr',
      handoff_status: 'handed_off',
      created_by_name: 'Ananya Rao',
      created_at: '2026-02-10T05:00:00Z',
    },
    {
      id: 'out_h021',
      appraisal_id: 'apr_h021',
      employee_id: 'emp_021',
      cycle_id: 'cyc_fy2526',
      type: 'pip',
      final_rating: 2.6,
      rating_band: 'Needs improvement',
      basis: 'Rating below 3.0 — PIP per policy',
      effective_date: '2026-03-01',
      pip: { objectives: 'Zero medication-chart omissions for 90 days; complete MAR refresher.', support: 'Buddy nurse (Rekha Bhat), weekly 1:1, pharmacy refresher.', review_date: '2026-12-20', outcome: null, outcome_note: null },
      handoff_target: 'none',
      handoff_status: 'not_applicable',
      created_by_name: 'Ananya Rao',
      created_at: '2026-02-12T05:00:00Z',
    },
  ];
}

const C = {
  cycles: () => db.collection<SCycle>('perf_cycles', seedCycles),
  goals: () => db.collection<SGoal>('perf_goals', seedGoals),
  appraisals: () => db.collection<SAppraisal>('perf_appraisals', seedAppraisals),
  feedback: () => db.collection<SFeedback>('perf_feedback_360', seedFeedback),
  probation: () => db.collection<SProbation>('perf_probation_reviews', seedProbation),
  trainings: () => db.collection<STraining>('perf_trainings', seedTrainings),
  records: () => db.collection<SRecord>('perf_training_records', seedRecords),
  outcomes: () => db.collection<SOutcome>('perf_outcomes', seedOutcomes),
};

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const today = () => dayjs().format('YYYY-MM-DD');
const daysTo = (d: string) => dayjs(d).startOf('day').diff(dayjs().startOf('day'), 'day');
const isHR = (c: Ctx) => c.can('performance.manage');
const deptName = (id?: string | null) => (id ? col.departments().find((d: any) => d.id === id)?.name ?? id : null);

function cycleById(id: string) {
  const cy = C.cycles().find((x) => x.id === id);
  if (!cy) notFound('Appraisal cycle');
  return cy;
}

function assertWritable(cy: SCycle) {
  if (cy.status === 'locked' || cy.status === 'closed')
    throw new MockError(409, 'CYCLE_LOCKED', `${cy.name} is ${cy.status}. Changes must be made as a tracked adjustment by HR.`);
}

function canSeeEmployee(c: Ctx, empId: string) {
  if (empId === c.employee.id) return true;
  const e = empById(empId);
  if (!e) return false;
  if (e.reporting_manager_id === c.employee.id && c.can(['performance.view', 'training.manage'])) return true;
  return c.can(['performance.view', 'training.manage']) && c.scope !== 'self' && inScope(c, e);
}

function isManagerOf(c: Ctx, a: SAppraisal) {
  if (a.employee_id === c.employee.id) return false;
  if (a.manager_id === c.employee.id) return true;
  // Department heads review their own department (data scope = department).
  const e = empById(a.employee_id);
  return c.can('performance.review.manager') && c.scope === 'department' && !!e && e.department_id === c.employee.department_id;
}

function permsFor(c: Ctx, a: SAppraisal, cy: SCycle): AppraisalPermissions {
  const self = a.employee_id === c.employee.id;
  const mgr = isManagerOf(c, a);
  const hr = isHR(c) && !self && inScope(c, empById(a.employee_id));
  const reviewer = mgr || hr;
  const locked = cy.status === 'locked' || cy.status === 'closed';
  const st = a.stage;
  const reasons: AppraisalPermissions['reasons'] = {};
  const lockMsg = 'Cycle is locked (CYCLE_LOCKED)';
  const p = {
    self: self && st === 'self' && !locked,
    review: reviewer && st === 'manager' && !locked,
    request_feedback: reviewer && ['self', 'manager', 'feedback'].includes(st) && !locked,
    close_feedback: reviewer && st === 'feedback' && !locked,
    calibrate: c.can('performance.calibrate') && !self && st === 'calibration' && !locked,
    signoff: reviewer && st === 'signoff' && !locked,
    acknowledge: self && st === 'acknowledgement' && !locked,
    outcome: hr && ['acknowledgement', 'completed'].includes(st) && !a.outcome_id,
  };
  if (!p.self) reasons.self = locked ? lockMsg : !self ? 'Only the employee can submit their self-assessment' : 'Self-assessment already submitted';
  if (!p.review)
    reasons.review = locked ? lockMsg : self ? 'You cannot review your own appraisal' : !reviewer ? 'Only the assigned reviewer can review (NOT_ASSIGNED_REVIEWER)' : st === 'self' ? 'Waiting for the self-assessment (SELF_ASSESSMENT_REQUIRED)' : 'Manager review already submitted';
  if (!p.request_feedback) reasons.request_feedback = locked ? lockMsg : !reviewer ? 'Only the manager or HR can request 360 feedback' : '360 requests are closed for this stage';
  if (!p.close_feedback) reasons.close_feedback = !reviewer ? 'Only the manager or HR can close 360 feedback' : 'Available at the 360 feedback stage';
  if (!p.calibrate) reasons.calibrate = !c.can('performance.calibrate') ? 'Calibration is done by HR' : self ? 'You cannot calibrate your own rating' : 'Available at the calibration stage';
  if (!p.signoff) reasons.signoff = self ? 'Nobody signs off their own appraisal' : !reviewer ? 'Only the manager or HR can sign off' : 'Available after calibration';
  if (!p.acknowledge) reasons.acknowledge = !self ? 'Only the employee acknowledges' : 'Available after sign-off';
  if (!p.outcome) reasons.outcome = !hr ? 'Outcomes are produced by HR' : a.outcome_id ? 'Outcome already recorded' : 'Available after sign-off';
  return { ...p, reasons };
}

function themesOf(fb: SFeedback[]) {
  const out = new Set<string>();
  fb.forEach((f) =>
    f.comments
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 8)
      .forEach((s) => out.add(s.replace(/\.$/, ''))),
  );
  return Array.from(out).sort();
}

function feedbackView(c: Ctx, a: SAppraisal, cy: SCycle): FeedbackView {
  const fb = C.feedback().filter((f) => f.appraisal_id === a.id);
  const self = a.employee_id === c.employee.id;
  const anonymous = cy.anonymous_360 || fb.some((f) => f.anonymous);
  const avg: Scores = {};
  cy.criteria.forEach((cr) => {
    const vals = fb.map((f) => f.scores[cr.id]).filter((v): v is number => typeof v === 'number');
    if (vals.length) avg[cr.id] = Math.round((vals.reduce((s, v) => s + v, 0) / vals.length) * 10) / 10;
  });
  const base = { anonymous, requested: a.feedback_requests.length, received: fb.length, average_scores: avg, themes: themesOf(fb) };
  if (self && APPRAISAL_STAGES.indexOf(a.stage) < APPRAISAL_STAGES.indexOf('acknowledgement')) return { ...base, mode: 'hidden', average_scores: {}, themes: [] };
  if (isHR(c) && !self) {
    if (fb.length) audit(c, 'feedback.raw_viewed', 'appraisal', a.id);
    return {
      ...base,
      mode: 'raw',
      raw: fb.map((f) => ({ id: f.id, reviewer: empRef(f.reviewer_id), anonymous: f.anonymous, scores: f.scores, comments: f.comments, submitted_at: f.submitted_at })),
    };
  }
  return { ...base, mode: 'consolidated' };
}

function toAppraisal(a: SAppraisal): Appraisal {
  const cy = C.cycles().find((x) => x.id === a.cycle_id);
  return {
    ...a,
    feedback_requests: a.feedback_requests.map((r) => ({ ...r, reviewer: empRef(r.reviewer_id) })),
    employee: empRef(a.employee_id),
    manager: empRef(a.manager_id),
    cycle_name: cy?.name,
    cycle_status: cy?.status,
  };
}

function toGoal(g: SGoal): Goal {
  const parent = g.aligned_to ? C.goals().find((x) => x.id === g.aligned_to) : undefined;
  return { ...g, employee: empRef(g.employee_id), department_name: deptName(g.department_id), aligned_to_title: parent?.title ?? null };
}

function appraisalFor(c: Ctx, id: string) {
  const a = C.appraisals().find((x) => x.id === id);
  if (!a) notFound('Appraisal');
  const visible = a.employee_id === c.employee.id || isManagerOf(c, a) || (c.can('performance.view') && canSeeEmployee(c, a.employee_id));
  if (!visible) forbidden('You can only open your own or your team’s appraisals.');
  return a;
}

function push(a: SAppraisal, c: Ctx, action: string, note?: string) {
  a.history.unshift({ at: nowIso(), by_name: c.employee.full_name, action, note });
  a.updated_at = nowIso();
}

function validScores(scores: unknown, criteria: Criterion[], scale: SCycle['rating_scale'], only?: (cr: Criterion) => boolean) {
  const s = (scores ?? {}) as Scores;
  const errs: Record<string, string> = {};
  criteria.filter(only ?? (() => true)).forEach((cr) => {
    const v = s[cr.id];
    if (typeof v !== 'number' || v < scale.min || v > scale.max) errs[cr.id] = `Rate ${cr.name} (${scale.min}–${scale.max})`;
  });
  if (Object.keys(errs).length) badRequest('Please rate every criterion.', errs);
  return s;
}

function bandLabel(r: number | null | undefined, scale: SCycle['rating_scale']) {
  if (r === null || r === undefined) return '—';
  const i = Math.min(scale.max, Math.max(scale.min, Math.round(r))) - scale.min;
  return scale.labels[i] ?? String(r);
}

function probationView(p: SProbation): ProbationReview {
  const e = empById(p.employee_id);
  const d = daysTo(p.probation_end);
  const status: ProbationReview['status'] = p.decision ? 'decided' : d < 0 ? 'overdue' : p.recommendation ? 'recommended' : d <= 30 ? 'due' : 'upcoming';
  return {
    ...p,
    employee: empRef(p.employee_id),
    manager: empRef(e?.reporting_manager_id ?? approverFor(p.employee_id)),
    days_to_end: d,
    status,
    overdue: !p.decision && d < 0,
  };
}

/** Auto-create a probation review for any probationer without an open one (lead-time trigger). */
function syncProbation() {
  const list = C.probation();
  col.employees()
    .filter((e) => e.status === 'probation')
    .forEach((e) => {
      if (list.some((p) => p.employee_id === e.id && !p.decision)) return;
      if (list.some((p) => p.employee_id === e.id && p.decision && p.decision.value !== 'extend')) return;
      list.push({
        id: newId('prb'),
        employee_id: e.id,
        department_id: e.department_id,
        probation_start: e.date_of_joining,
        probation_end: e.probation_end_date ?? dayjs(e.date_of_joining).add(6, 'month').format('YYYY-MM-DD'),
        recommendation: null,
        decision: null,
        handoff_status: null,
        extensions: 0,
        history: [{ at: nowIso(), by_name: 'System', action: 'Confirmation review auto-created' }],
      });
    });
  return list;
}

function isClinicalEmp(empId: string) {
  return empById(empId)?.staff_category === 'clinical';
}

function recordView(r: SRecord): TrainingRecord {
  const t = C.trainings().find((x) => x.id === r.training_id);
  const mandatoryClinical = t?.type === 'clinical_mandatory';
  let status: TrainingRecord['status'];
  let days: number | null = null;
  let band: TrainingRecord['alert_band'] = null;
  if (r.completed_at) {
    if (!r.expiry_date) status = 'valid';
    else {
      days = daysTo(r.expiry_date);
      if (days < 0) status = 'expired';
      else if (days <= 90) {
        status = 'expiring';
        band = days <= 30 ? 30 : days <= 60 ? 60 : 90;
      } else status = 'valid';
    }
  } else status = r.due_date && r.due_date < today() ? 'overdue' : 'assigned';
  const lapsed = status === 'expired' || status === 'overdue';
  return {
    id: r.id,
    employee_id: r.employee_id,
    employee: empRef(r.employee_id),
    training_id: r.training_id,
    training_name: t?.name ?? r.training_id,
    training_type: t?.type ?? 'professional',
    mandatory_clinical: !!mandatoryClinical,
    assigned_at: r.assigned_at,
    due_date: r.due_date,
    completed_at: r.completed_at,
    expiry_date: r.expiry_date,
    days_to_expiry: days,
    alert_band: band,
    status,
    blocks_rostering: !!mandatoryClinical && lapsed && isClinicalEmp(r.employee_id),
    verified: r.verified,
    verified_by_name: r.verified_by_name,
    evidence_name: r.evidence_name,
  };
}

function scopedAppraisals(c: Ctx) {
  return C.appraisals().filter((a) => a.employee_id !== c.employee.id && (isManagerOf(c, a) || (c.can('performance.view') && canSeeEmployee(c, a.employee_id))));
}

function activeCycle() {
  return C.cycles().find((x) => x.status === 'open' && x.type === 'annual') ?? C.cycles().find((x) => x.status === 'open') ?? null;
}

function validateCycle(b: any) {
  const errs: Record<string, string> = {};
  if (!b?.name || String(b.name).trim().length < 3) errs.name = 'Name is required';
  if (!['annual', 'half_yearly', 'probation'].includes(b?.type)) errs.type = 'Choose a cycle type';
  if (!b?.period_start || !b?.period_end || b.period_end <= b.period_start) errs.period_end = 'Period end must be after start';
  const scale = b?.rating_scale;
  if (!scale || scale.max <= scale.min || (scale.labels?.length ?? 0) !== scale.max - scale.min + 1) errs.rating_scale = 'Provide one label per rating point';
  if (Object.keys(errs).length) badRequest('Please fix the highlighted fields.', errs);
  const crit: Criterion[] = b.criteria ?? [];
  if (!crit.length) badRequest('Add at least one criterion.', { criteria: 'Add at least one criterion' });
  const total = crit.reduce((s, cr) => s + Number(cr.weight || 0), 0);
  if (total !== 100) throw new MockError(422, 'WEIGHTS_NOT_100', `Criteria weights total ${total}%. They must total 100%.`, { criteria: `Total ${total}% — must be 100%` });
  const sd = b.stage_dates ?? {};
  const order = ['self_due', 'manager_due', 'feedback_due', 'calibration_due', 'signoff_due'];
  for (let i = 1; i < order.length; i++) if (sd[order[i]!] && sd[order[i - 1]!] && sd[order[i]!] < sd[order[i - 1]!]) badRequest('Stage dates must be in order.', { [order[i]!]: 'Must be on or after the previous stage date' });
}

/* ------------------------------------------------------------------ */
/* Handlers                                                            */
/* ------------------------------------------------------------------ */

export function registerMock() {
  /* ---------- Dashboard & people ---------- */
  mock.get('/perf/dashboard', (req) => {
    const c = ctx(req);
    c.require(['performance.view', 'training.manage']);
    const cy = activeCycle();
    const team = scopedAppraisals(c).filter((a) => a.cycle_id === cy?.id);
    const stage_counts = APPRAISAL_STAGES.map((s) => ({ stage: s, label: STAGE_LABELS[s], count: team.filter((a) => a.stage === s).length }));
    const prob = syncProbation().filter((p) => canSeeEmployee(c, p.employee_id) && p.employee_id !== c.employee.id).map(probationView);
    const recs = C.records().filter((r) => canSeeEmployee(c, r.employee_id)).map(recordView);
    const me = c.employee.id;
    const mine = C.appraisals().find((a) => a.employee_id === me && a.cycle_id === cy?.id);
    const fbReq = C.appraisals().flatMap((a) => a.feedback_requests.filter((r) => r.reviewer_id === me && r.status === 'requested'));
    const my_actions = [
      { label: 'My self-assessment due', link: mine ? `/performance/appraisals/${mine.id}` : '/me/appraisal', count: mine?.stage === 'self' ? 1 : 0 },
      { label: 'Manager reviews pending', link: '/performance/appraisals?stage=manager', count: team.filter((a) => a.stage === 'manager' && permsFor(c, a, cy!).review).length },
      { label: 'Sign-offs pending', link: '/performance/appraisals?stage=signoff', count: team.filter((a) => a.stage === 'signoff' && permsFor(c, a, cy!).signoff).length },
      { label: 'Calibration pending', link: '/performance/calibration', count: c.can('performance.calibrate') ? team.filter((a) => a.stage === 'calibration').length : 0 },
      { label: '360 feedback requested from you', link: '/me/feedback', count: fbReq.length },
    ].filter((x) => x.count > 0);
    return {
      active_cycle: cy ? { ...cy, stats: { total: team.length, by_stage: {} } } : null,
      stage_counts,
      probation: { due: prob.filter((p) => p.status === 'due' || p.status === 'recommended').length, overdue: prob.filter((p) => p.overdue).length },
      training: { overdue: recs.filter((r) => r.status === 'overdue' || r.status === 'expired').length, expiring: recs.filter((r) => r.status === 'expiring').length, blocks_rostering: recs.filter((r) => r.blocks_rostering).length },
      my_actions,
      pending_outcomes: isHR(c) ? team.filter((a) => ['acknowledgement', 'completed'].includes(a.stage) && !a.outcome_id).length : 0,
    };
  });

  mock.get('/perf/people', (req) => {
    const c = ctx(req);
    c.require(['performance.view', 'training.manage', 'performance.goals.manage']);
    return col.employees()
      .filter((e) => !['exited', 'pre_joining'].includes(e.status) && e.id !== c.employee.id && canSeeEmployee(c, e.id))
      .filter((e) => !req.query.department_id || e.department_id === req.query.department_id)
      .filter((e) => textMatch(req.query.q, e.full_name, e.employee_code))
      .map((e) => ({ ...empRef(e.id)!, department_id: e.department_id, cadre: e.cadre }));
  });

  /* ---------- Cycles ---------- */
  mock.get('/perf/cycles', (req) => {
    const c = ctx(req);
    c.require(['performance.view', 'self.performance.view']);
    return C.cycles().map((cy) => {
      const list = C.appraisals().filter((a) => a.cycle_id === cy.id);
      const by_stage: Partial<Record<AppraisalStage, number>> = {};
      list.forEach((a) => (by_stage[a.stage] = (by_stage[a.stage] ?? 0) + 1));
      return { ...cy, stats: { total: list.length, by_stage } };
    });
  });

  mock.get('/perf/cycles/:id', (req) => {
    ctx(req).require(['performance.view', 'self.performance.view']);
    return cycleById(req.params.id!);
  });

  mock.post('/perf/cycles', (req) => {
    const c = ctx(req);
    c.require('performance.manage');
    validateCycle(req.body);
    const cy: SCycle = { ...req.body, id: newId('cyc'), status: 'draft', version: 1, created_at: nowIso(), locked_at: null };
    C.cycles().unshift(cy);
    audit(c, 'cycle.created', 'appraisal_cycle', cy.id, null, cy);
    return cy;
  });

  mock.patch('/perf/cycles/:id', (req) => {
    const c = ctx(req);
    c.require('performance.manage');
    const cy = cycleById(req.params.id!);
    if (cy.status === 'locked') throw new MockError(409, 'CYCLE_LOCKED', 'This cycle is locked and immutable. Record a tracked adjustment instead.');
    const next = { ...cy, ...req.body };
    validateCycle(next);
    const before = { ...cy };
    Object.assign(cy, req.body, { version: cy.version + 1 });
    audit(c, 'cycle.updated', 'appraisal_cycle', cy.id, before, cy);
    return cy;
  });

  mock.post('/perf/cycles/:id/launch', (req) => {
    const c = ctx(req);
    c.require('performance.manage');
    const cy = cycleById(req.params.id!);
    if (cy.status !== 'draft') conflict('INVALID_STATE', 'Only a draft cycle can be launched.');
    cy.status = 'open';
    let created = 0;
    if (cy.type !== 'probation') {
      col.employees()
        .filter((e) => e.status === 'active' || e.status === 'notice')
        .forEach((e) => {
          if (C.appraisals().some((a) => a.cycle_id === cy.id && a.employee_id === e.id)) return;
          C.appraisals().push({
            id: newId('apr'),
            cycle_id: cy.id,
            employee_id: e.id,
            manager_id: e.reporting_manager_id ?? approverFor(e.id),
            department_id: e.department_id,
            stage: 'self',
            self_assessment: null,
            manager_review: null,
            feedback_requests: [],
            calibration: null,
            final_rating: null,
            signoff: null,
            acknowledgement: null,
            outcome_id: null,
            history: [{ at: nowIso(), by_name: c.employee.full_name, action: 'Cycle launched — self-assessment due' }],
            updated_at: nowIso(),
          });
          notify(e.id, `${cy.name}: self-assessment due`, `Please complete by ${cy.stage_dates.self_due}.`, '/me/appraisal');
          created++;
        });
    }
    audit(c, 'cycle.started', 'appraisal_cycle', cy.id);
    return { ...cy, created };
  });

  mock.post('/perf/cycles/:id/lock', (req) => {
    const c = ctx(req);
    c.require('performance.manage');
    const cy = cycleById(req.params.id!);
    if (cy.status === 'locked') conflict('CYCLE_LOCKED', 'Cycle is already locked.');
    const open = C.appraisals().filter((a) => a.cycle_id === cy.id && !['acknowledgement', 'completed'].includes(a.stage)).length;
    if (open && !req.body?.force) conflict('APPRAISALS_INCOMPLETE', `${open} appraisal(s) are not yet signed off. Finalise them before locking.`);
    cy.status = 'locked';
    cy.locked_at = nowIso();
    audit(c, 'cycle.locked', 'appraisal_cycle', cy.id);
    return cy;
  });

  /* ---------- Goals ---------- */
  mock.get('/perf/goals/me', (req) => {
    const c = ctx(req);
    c.require('self.performance.view');
    const cy = req.query.cycle_id ?? activeCycle()?.id;
    const mine = C.goals().filter((g) => g.employee_id === c.employee.id && g.cycle_id === cy);
    const parents = C.goals().filter((g) => g.level !== 'individual' && g.cycle_id === cy && g.department_id === c.employee.department_id);
    return [...parents, ...mine].map(toGoal);
  });

  mock.get('/perf/goals', (req) => {
    const c = ctx(req);
    c.require(['performance.view', 'self.performance.view']);
    const q = req.query;
    return C.goals()
      .filter((g) => !q.cycle_id || g.cycle_id === q.cycle_id)
      .filter((g) => !q.level || g.level === q.level)
      .filter((g) => !q.department_id || g.department_id === q.department_id)
      .filter((g) => !q.employee_id || g.employee_id === q.employee_id)
      .filter((g) => (g.employee_id ? canSeeEmployee(c, g.employee_id) : c.can('performance.view')))
      .map(toGoal);
  });

  mock.post('/perf/goals', (req) => {
    const c = ctx(req);
    const b = req.body ?? {};
    const cy = cycleById(b.cycle_id);
    assertWritable(cy);
    const level = b.level as SGoal['level'];
    const self = level === 'individual' && b.employee_id === c.employee.id;
    if (level === 'individual') {
      if (!b.employee_id) badRequest('Choose an employee.', { employee_id: 'Required' });
      if (!self && !(isHR(c) || (c.can('performance.goals.manage') && canSeeEmployee(c, b.employee_id)))) forbidden('You can only set goals for your own team.');
      if (self) c.require('self.performance.view');
    } else {
      if (!(isHR(c) || (c.can('performance.goals.manage') && (b.department_id === c.employee.department_id || c.scope === 'all')))) forbidden('Only HR or the department head can set department goals.');
    }
    const goals: GoalDraft[] = b.goals ?? [];
    if (!goals.length) badRequest('Add at least one goal.');
    const fe: Record<string, string> = {};
    goals.forEach((g, i) => {
      if (!g.title?.trim()) fe[`goals.${i}.title`] = 'Title is required';
      if (!g.target?.trim()) fe[`goals.${i}.target`] = 'Target is required';
      if (!g.due_date) fe[`goals.${i}.due_date`] = 'Due date is required';
      else if (g.due_date < cy.period_start || g.due_date > cy.period_end) fe[`goals.${i}.due_date`] = 'Must fall within the cycle period';
      if (!(g.weight > 0)) fe[`goals.${i}.weight`] = 'Weight must be > 0';
    });
    if (Object.keys(fe).length) badRequest('Please fix the highlighted goals.', fe);
    const total = goals.reduce((s, g) => s + Number(g.weight || 0), 0);
    if (total !== 100) throw new MockError(422, 'WEIGHTS_NOT_100', `Goal weights total ${total}%. They must total exactly 100%.`);
    const emp = b.employee_id ? empById(b.employee_id) : null;
    const deptId = level === 'individual' ? emp?.department_id ?? null : b.department_id;
    const key = (g: SGoal) => g.cycle_id === cy.id && g.level === level && (level === 'individual' ? g.employee_id === b.employee_id : g.department_id === deptId);
    const all = C.goals();
    const before = all.filter(key);
    for (let i = all.length - 1; i >= 0; i--) if (key(all[i]!)) all.splice(i, 1);
    const saved: SGoal[] = goals.map((g) => {
      const prev = before.find((p) => p.id === g.id);
      return {
        id: prev?.id ?? newId('gl'),
        cycle_id: cy.id,
        level,
        employee_id: level === 'individual' ? b.employee_id : null,
        department_id: deptId,
        title: g.title.trim(),
        description: g.description,
        target: g.target.trim(),
        weight: Number(g.weight),
        kpi_type: g.kpi_type,
        kpi_ref: g.kpi_type === 'auto' ? g.kpi_ref || null : null,
        kpi_source_available: g.kpi_type === 'auto' ? g.kpi_ref !== 'his.patient_feedback' : true,
        aligned_to: g.aligned_to || null,
        due_date: g.due_date,
        progress: Math.max(0, Math.min(100, Number(g.progress ?? prev?.progress ?? 0))),
        status: self && !isHR(c) ? 'proposed' : 'agreed',
        updated_at: nowIso(),
      };
    });
    all.push(...saved);
    audit(c, 'goals.set', 'goal_set', `${cy.id}:${b.employee_id ?? deptId}`, before, saved);
    if (self) {
      const m = emp?.reporting_manager_id;
      notify(m, 'Goals proposed', `${c.employee.full_name} proposed goals for ${cy.name}.`, '/performance/goals');
    } else if (b.employee_id) notify(b.employee_id, 'Your goals were updated', cy.name, '/me/goals');
    return saved.map(toGoal);
  });

  mock.patch('/perf/goals/:id', (req) => {
    const c = ctx(req);
    const g = C.goals().find((x) => x.id === req.params.id);
    if (!g) notFound('Goal');
    assertWritable(cycleById(g.cycle_id));
    const own = g.employee_id === c.employee.id;
    if (!own && !(isHR(c) || (c.can('performance.goals.manage') && (g.employee_id ? canSeeEmployee(c, g.employee_id) : g.department_id === c.employee.department_id)))) forbidden();
    const p = Number(req.body?.progress);
    if (Number.isNaN(p) || p < 0 || p > 100) badRequest('Progress must be 0–100.', { progress: '0–100' });
    const before = { ...g };
    g.progress = p;
    g.updated_at = nowIso();
    audit(c, 'goal.progress', 'goal', g.id, before, g);
    return toGoal(g);
  });

  /* ---------- Appraisals ---------- */
  mock.get('/perf/appraisals/me', (req) => {
    const c = ctx(req);
    c.require('self.performance.view');
    return C.appraisals()
      .filter((a) => a.employee_id === c.employee.id)
      .map(toAppraisal)
      .sort((a, b) => (b.updated_at > a.updated_at ? 1 : -1));
  });

  mock.get('/perf/appraisals/team', (req) => {
    const c = ctx(req);
    c.require(['performance.view', 'performance.review.manager']);
    const q = req.query;
    const rows = scopedAppraisals(c)
      .filter((a) => !q.cycle_id || a.cycle_id === q.cycle_id)
      .filter((a) => !q.stage || a.stage === q.stage)
      .filter((a) => !q.department_id || a.department_id === q.department_id)
      .map(toAppraisal)
      .filter((a) => textMatch(q.q, a.employee?.name, a.employee?.employee_code))
      .sort((a, b) => APPRAISAL_STAGES.indexOf(a.stage) - APPRAISAL_STAGES.indexOf(b.stage) || (a.employee?.name ?? '').localeCompare(b.employee?.name ?? ''));
    return paginate(rows, q);
  });

  mock.get('/perf/appraisals/:id', (req) => {
    const c = ctx(req);
    const a = appraisalFor(c, req.params.id!);
    const cy = cycleById(a.cycle_id);
    const goals = C.goals().filter((g) => g.cycle_id === a.cycle_id && g.employee_id === a.employee_id).map(toGoal);
    const out = a.outcome_id ? C.outcomes().find((o) => o.id === a.outcome_id) : null;
    const sensitiveOk = isHR(c) || isManagerOf(c, a) || a.employee_id === c.employee.id;
    // The employee sees the manager's review and calibration only once the appraisal is signed off.
    const hideFromSelf = a.employee_id === c.employee.id && APPRAISAL_STAGES.indexOf(a.stage) < APPRAISAL_STAGES.indexOf('acknowledgement');
    return {
      ...toAppraisal(a),
      ...(hideFromSelf ? { manager_review: null, calibration: null } : {}),
      cycle: cy,
      goals,
      feedback: feedbackView(c, a, cy),
      permissions: permsFor(c, a, cy),
      outcome: out && sensitiveOk ? { ...out, employee: empRef(out.employee_id), cycle_name: cy.name } : null,
    };
  });

  mock.post('/perf/appraisals/:id/self', (req) => {
    const c = ctx(req);
    const a = appraisalFor(c, req.params.id!);
    const cy = cycleById(a.cycle_id);
    assertWritable(cy);
    if (a.employee_id !== c.employee.id) forbidden('Only the employee can submit their self-assessment.');
    if (a.stage !== 'self') conflict('INVALID_STAGE', 'Self-assessment has already been submitted.');
    const scores = validScores(req.body?.scores, cy.criteria, cy.rating_scale);
    if (!req.body?.comments || String(req.body.comments).trim().length < 10) badRequest('Add a short summary (min 10 characters).', { comments: 'Min 10 characters' });
    a.self_assessment = { scores, comments: req.body.comments, submitted_at: nowIso() };
    a.stage = 'manager';
    push(a, c, 'Self-assessment submitted');
    notify(a.manager_id, 'Manager review pending', `${c.employee.full_name} submitted their self-assessment.`, `/performance/appraisals/${a.id}`);
    audit(c, 'appraisal.submitted', 'appraisal', a.id);
    return toAppraisal(a);
  });

  mock.post('/perf/appraisals/:id/review', (req) => {
    const c = ctx(req);
    const a = appraisalFor(c, req.params.id!);
    const cy = cycleById(a.cycle_id);
    assertWritable(cy);
    if (a.employee_id === c.employee.id) forbidden('You cannot review your own appraisal.');
    if (!isManagerOf(c, a) && !isHR(c)) throw new MockError(403, 'NOT_ASSIGNED_REVIEWER', 'You are not the assigned reviewer for this appraisal.');
    if (a.stage === 'self' || !a.self_assessment) throw new MockError(409, 'SELF_ASSESSMENT_REQUIRED', 'The employee has not submitted their self-assessment yet.');
    if (a.stage !== 'manager') conflict('INVALID_STAGE', 'Manager review has already been submitted.');
    const scores = validScores(req.body?.scores, cy.criteria, cy.rating_scale);
    if (!req.body?.comments || String(req.body.comments).trim().length < 10) badRequest('Add review comments (min 10 characters).', { comments: 'Min 10 characters' });
    const rating = weighted(scores, cy.criteria);
    a.manager_review = { scores, comments: req.body.comments, rating, submitted_at: nowIso(), by_name: c.employee.full_name };
    a.stage = 'feedback';
    push(a, c, `Manager review submitted (${rating})`);
    audit(c, 'appraisal.reviewed', 'appraisal', a.id, null, { rating });
    a.feedback_requests.filter((r) => r.status === 'requested').forEach((r) => notify(r.reviewer_id, 'Reminder: 360 feedback requested', empById(a.employee_id)?.full_name, '/me/feedback'));
    return toAppraisal(a);
  });

  mock.post('/perf/appraisals/:id/feedback-requests', (req) => {
    const c = ctx(req);
    const a = appraisalFor(c, req.params.id!);
    const cy = cycleById(a.cycle_id);
    assertWritable(cy);
    if (!permsFor(c, a, cy).request_feedback) forbidden('You cannot request 360 feedback for this appraisal at this stage.');
    const ids: string[] = Array.isArray(req.body?.reviewer_ids) ? req.body.reviewer_ids : [];
    if (!ids.length) badRequest('Choose at least one reviewer.', { reviewer_ids: 'Required' });
    if (ids.includes(a.employee_id)) badRequest('The employee cannot be their own 360 reviewer.', { reviewer_ids: 'Remove the appraisee' });
    let added = 0;
    ids.forEach((rid) => {
      if (a.feedback_requests.some((r) => r.reviewer_id === rid)) return;
      a.feedback_requests.push({ id: newId('fr'), reviewer_id: rid, status: 'requested', requested_at: nowIso(), submitted_at: null });
      notify(rid, '360 feedback requested', `Feedback for ${empById(a.employee_id)?.full_name} (${cy.anonymous_360 ? 'anonymous' : 'named'})`, '/me/feedback');
      added++;
    });
    push(a, c, `360 feedback requested from ${added} reviewer(s)`);
    audit(c, 'feedback.requested', 'appraisal', a.id, null, { reviewer_ids: ids });
    return toAppraisal(a);
  });

  mock.get('/perf/feedback/requests', (req) => {
    const c = ctx(req);
    c.require('self.performance.view');
    return C.appraisals()
      .flatMap((a) =>
        a.feedback_requests
          .filter((r) => r.reviewer_id === c.employee.id)
          .map((r) => {
            const cy = C.cycles().find((x) => x.id === a.cycle_id)!;
            return {
              id: r.id,
              appraisal_id: a.id,
              subject: empRef(a.employee_id),
              cycle_name: cy.name,
              criteria: cy.criteria.filter((cr) => cr.kind === 'competency'),
              rating_scale: cy.rating_scale,
              anonymous_default: cy.anonymous_360,
              due_date: cy.stage_dates.feedback_due,
              status: r.status,
              requested_at: r.requested_at,
              submitted_at: r.submitted_at,
              cycle_status: cy.status,
            };
          }),
      )
      .sort((x, y) => (x.status === y.status ? 0 : x.status === 'requested' ? -1 : 1));
  });

  mock.post('/perf/appraisals/:id/feedback', (req) => {
    const c = ctx(req);
    const a = C.appraisals().find((x) => x.id === req.params.id);
    if (!a) notFound('Appraisal');
    const cy = cycleById(a.cycle_id);
    assertWritable(cy);
    const r = a.feedback_requests.find((x) => x.reviewer_id === c.employee.id);
    if (!r) throw new MockError(403, 'NOT_ASSIGNED_REVIEWER', 'Only requested reviewers can submit 360 feedback for this person.');
    if (r.status === 'submitted') conflict('ALREADY_SUBMITTED', 'You have already submitted feedback.');
    if (['calibration', 'signoff', 'acknowledgement', 'completed'].includes(a.stage)) conflict('INVALID_STAGE', '360 feedback for this appraisal is closed.');
    const scores = validScores(req.body?.scores, cy.criteria, cy.rating_scale, (cr) => cr.kind === 'competency');
    if (!req.body?.comments || String(req.body.comments).trim().length < 10) badRequest('Add comments (min 10 characters).', { comments: 'Min 10 characters' });
    C.feedback().push({ id: newId('fb'), appraisal_id: a.id, reviewer_id: c.employee.id, anonymous: cy.anonymous_360 ? true : !!req.body.anonymous, scores, comments: req.body.comments, submitted_at: nowIso() });
    r.status = 'submitted';
    r.submitted_at = nowIso();
    a.updated_at = nowIso();
    a.history.unshift({ at: nowIso(), by_name: cy.anonymous_360 || req.body.anonymous ? 'Anonymous reviewer' : c.employee.full_name, action: '360 feedback submitted' });
    audit(c, 'feedback.submitted', 'appraisal', a.id);
    return { ok: true };
  });

  mock.post('/perf/appraisals/:id/feedback/close', (req) => {
    const c = ctx(req);
    const a = appraisalFor(c, req.params.id!);
    const cy = cycleById(a.cycle_id);
    assertWritable(cy);
    if (!permsFor(c, a, cy).close_feedback) forbidden('You cannot close 360 feedback at this stage.');
    const pending = a.feedback_requests.filter((r) => r.status === 'requested').length;
    a.stage = 'calibration';
    push(a, c, '360 feedback closed', pending ? `${pending} reviewer(s) did not respond — proceeding on available feedback` : undefined);
    notifyRole('hr_manager', 'Calibration pending', `${empById(a.employee_id)?.full_name} — ${cy.name}`, '/performance/calibration');
    audit(c, 'feedback.closed', 'appraisal', a.id);
    return toAppraisal(a);
  });

  mock.post('/perf/appraisals/:id/calibrate', (req) => {
    const c = ctx(req);
    c.require('performance.calibrate');
    const a = appraisalFor(c, req.params.id!);
    const cy = cycleById(a.cycle_id);
    assertWritable(cy);
    if (a.employee_id === c.employee.id) forbidden('You cannot calibrate your own rating.');
    if (a.stage !== 'calibration') conflict('INVALID_STAGE', 'This appraisal is not at the calibration stage.');
    const to = Number(req.body?.adjusted_rating);
    if (Number.isNaN(to) || to < cy.rating_scale.min || to > cy.rating_scale.max) badRequest('Enter a rating within the scale.', { adjusted_rating: `${cy.rating_scale.min}–${cy.rating_scale.max}` });
    if (!req.body?.note || String(req.body.note).trim().length < 3) badRequest('A calibration note is required.', { note: 'Required' });
    const from = a.manager_review?.rating ?? to;
    a.calibration = { original_rating: from, adjusted_rating: Math.round(to * 10) / 10, note: req.body.note, by_name: c.employee.full_name, at: nowIso() };
    a.stage = 'signoff';
    push(a, c, from === to ? `Calibrated — rating upheld at ${to}` : `Calibrated ${from} → ${to}`, req.body.note);
    notify(a.manager_id, 'Sign-off pending', `${empById(a.employee_id)?.full_name} — ${cy.name}`, `/performance/appraisals/${a.id}`);
    audit(c, 'appraisal.calibrated', 'appraisal', a.id, { rating: from }, { rating: to, note: req.body.note });
    return toAppraisal(a);
  });

  mock.post('/perf/appraisals/:id/signoff', (req) => {
    const c = ctx(req);
    const a = appraisalFor(c, req.params.id!);
    const cy = cycleById(a.cycle_id);
    assertWritable(cy);
    if (a.employee_id === c.employee.id) throw new MockError(403, 'SELF_SIGNOFF_FORBIDDEN', 'You cannot sign off your own appraisal.');
    if (!isManagerOf(c, a) && !isHR(c)) throw new MockError(403, 'NOT_ASSIGNED_REVIEWER', 'Only the manager or HR can sign off.');
    if (a.stage !== 'signoff') conflict('INVALID_STAGE', 'This appraisal is not ready for sign-off.');
    a.final_rating = a.calibration?.adjusted_rating ?? a.manager_review?.rating ?? null;
    a.signoff = { by_name: c.employee.full_name, at: nowIso(), comment: req.body?.comment };
    a.stage = 'acknowledgement';
    push(a, c, `Signed off — final rating ${a.final_rating}`, req.body?.comment);
    notify(a.employee_id, 'Your appraisal rating is available', cy.name, '/me/appraisal');
    audit(c, 'appraisal.signed', 'appraisal', a.id, null, { final_rating: a.final_rating });
    return toAppraisal(a);
  });

  mock.post('/perf/appraisals/:id/acknowledge', (req) => {
    const c = ctx(req);
    const a = appraisalFor(c, req.params.id!);
    assertWritable(cycleById(a.cycle_id));
    if (a.employee_id !== c.employee.id) forbidden('Only the employee can acknowledge.');
    if (a.stage !== 'acknowledgement') conflict('INVALID_STAGE', 'Nothing to acknowledge yet.');
    a.acknowledgement = { at: nowIso(), comment: req.body?.comment };
    a.stage = 'completed';
    push(a, c, 'Acknowledged by employee', req.body?.comment);
    audit(c, 'appraisal.acknowledged', 'appraisal', a.id);
    return toAppraisal(a);
  });

  mock.post('/perf/appraisals/:id/outcome', (req) => {
    const c = ctx(req);
    c.require('performance.manage');
    const a = appraisalFor(c, req.params.id!);
    const cy = cycleById(a.cycle_id);
    if (a.employee_id === c.employee.id) forbidden('You cannot produce an outcome for your own appraisal.');
    if (!['acknowledgement', 'completed'].includes(a.stage)) conflict('INVALID_STAGE', 'Outcomes can be produced only after sign-off.');
    if (a.outcome_id) conflict('OUTCOME_EXISTS', 'An outcome has already been recorded for this appraisal.');
    const b = req.body ?? {};
    const fe: Record<string, string> = {};
    if (!['increment', 'promotion', 'pip', 'none'].includes(b.type)) fe.type = 'Choose an outcome';
    if (!b.effective_date) fe.effective_date = 'Required';
    if (b.type !== 'none' && (!b.basis || String(b.basis).trim().length < 3)) fe.basis = 'Describe the basis';
    if (b.type === 'promotion' && !b.proposed_designation) fe.proposed_designation = 'Required for promotion';
    if (b.type === 'pip' && (!b.pip?.objectives || !b.pip?.review_date)) fe.pip = 'Objectives and review date are required';
    if (Object.keys(fe).length) badRequest('Please complete the outcome.', fe);
    const target: SOutcome['handoff_target'] = b.type === 'increment' ? 'payroll' : b.type === 'promotion' ? 'core_hr' : 'none';
    const o: SOutcome = {
      id: newId('out'),
      appraisal_id: a.id,
      employee_id: a.employee_id,
      cycle_id: a.cycle_id,
      type: b.type,
      final_rating: a.final_rating ?? null,
      rating_band: bandLabel(a.final_rating, cy.rating_scale),
      basis: b.basis ?? 'No change',
      effective_date: b.effective_date,
      notes: b.notes,
      proposed_designation: b.proposed_designation ?? null,
      proposed_grade: b.proposed_grade ?? null,
      pip: b.type === 'pip' ? { objectives: b.pip.objectives, support: b.pip.support ?? '', review_date: b.pip.review_date, outcome: null, outcome_note: null } : null,
      handoff_target: target,
      handoff_status: target === 'none' ? 'not_applicable' : 'handed_off',
      created_by_name: c.employee.full_name,
      created_at: nowIso(),
    };
    C.outcomes().unshift(o);
    a.outcome_id = o.id;
    push(a, c, `Outcome recorded: ${b.type}${target !== 'none' ? ` — handed to ${target === 'payroll' ? 'Payroll' : 'Core HR'}` : ''}`);
    if (target === 'payroll') notifyRole('payroll_officer', 'Increment basis received', `${empById(a.employee_id)?.full_name} — ${o.basis}`, '/payroll');
    if (b.type === 'pip') {
      notify(a.employee_id, 'Performance improvement plan', `Review on ${b.pip.review_date}`, '/me/appraisal');
      notify(a.manager_id, 'PIP review due', `${empById(a.employee_id)?.full_name} — ${b.pip.review_date}`, '/performance/outcomes');
    }
    audit(c, `outcome.${b.type}`, 'appraisal', a.id, null, o);
    return o;
  });

  /* ---------- Calibration ---------- */
  mock.get('/perf/calibration', (req) => {
    const c = ctx(req);
    c.require(['performance.calibrate', 'performance.view']);
    const cy = req.query.cycle_id ? cycleById(req.query.cycle_id) : activeCycle();
    if (!cy) return { cycle: null, rows: [], distribution: [], by_department: [] };
    const list = scopedAppraisals(c)
      .filter((a) => a.cycle_id === cy.id && a.manager_review)
      .filter((a) => !req.query.department_id || a.department_id === req.query.department_id);
    const rows = list.map((a) => ({
      appraisal_id: a.id,
      employee: empRef(a.employee_id),
      department_id: a.department_id,
      department_name: deptName(a.department_id) ?? '',
      grade_code: empById(a.employee_id)?.grade_code,
      stage: a.stage,
      manager_rating: a.manager_review?.rating ?? null,
      calibrated_rating: a.calibration?.adjusted_rating ?? null,
      calibration_note: a.calibration?.note ?? null,
    }));
    const eff = (r: (typeof rows)[number]) => Math.round(r.calibrated_rating ?? r.manager_rating ?? 0);
    const distribution = cy.rating_scale.labels.map((label, i) => {
      const v = cy.rating_scale.min + i;
      return { rating: String(v), label, count: rows.filter((r) => eff(r) === v).length };
    });
    const depts = Array.from(new Set(rows.map((r) => r.department_name)));
    const by_department = depts.map((d) => {
      const o: { department: string; [k: string]: number | string } = { department: d };
      cy.rating_scale.labels.forEach((_, i) => (o[String(cy.rating_scale.min + i)] = rows.filter((r) => r.department_name === d && eff(r) === cy.rating_scale.min + i).length));
      return o;
    });
    return { cycle: cy, rows, distribution, by_department };
  });

  /* ---------- Probation ---------- */
  mock.get('/perf/probation', (req) => {
    const c = ctx(req);
    c.require(['performance.view', 'performance.manage']);
    const rows = syncProbation()
      .filter((p) => p.employee_id !== c.employee.id && canSeeEmployee(c, p.employee_id))
      .map(probationView)
      .filter((p) => !req.query.status || (req.query.status === 'open' ? p.status !== 'decided' : p.status === req.query.status))
      .filter((p) => textMatch(req.query.q, p.employee?.name, p.employee?.employee_code))
      .sort((a, b) => a.days_to_end - b.days_to_end);
    return paginate(rows, req.query);
  });

  mock.post('/perf/probation/:id/recommend', (req) => {
    const c = ctx(req);
    c.require(['performance.review.manager', 'performance.manage']);
    const p = C.probation().find((x) => x.id === req.params.id);
    if (!p) notFound('Probation review');
    if (p.employee_id === c.employee.id) forbidden('You cannot recommend on your own probation.');
    if (!canSeeEmployee(c, p.employee_id)) forbidden();
    if (p.decision) conflict('ALREADY_DECIDED', 'A decision has already been recorded.');
    const b = req.body ?? {};
    if (!['confirm', 'extend', 'not_confirm'].includes(b.value)) badRequest('Choose a recommendation.', { value: 'Required' });
    if (!b.comment || String(b.comment).trim().length < 3) badRequest('A reason is required.', { comment: 'Required' });
    p.recommendation = { value: b.value, comment: b.comment, by_name: c.employee.full_name, at: nowIso(), new_end: b.new_end ?? null };
    p.history.unshift({ at: nowIso(), by_name: c.employee.full_name, action: `Recommended: ${b.value.replace('_', ' ')}`, note: b.comment });
    notifyRole('hr_manager', 'Probation recommendation received', `${empById(p.employee_id)?.full_name}: ${b.value}`, '/performance/probation');
    audit(c, 'probation.recommended', 'probation_review', p.id, null, p.recommendation);
    return probationView(p);
  });

  mock.post('/perf/probation/:id/decide', (req) => {
    const c = ctx(req);
    c.require('performance.manage');
    const p = C.probation().find((x) => x.id === req.params.id);
    if (!p) notFound('Probation review');
    if (p.employee_id === c.employee.id) forbidden('You cannot decide your own probation.');
    if (p.decision) conflict('ALREADY_DECIDED', 'A decision has already been recorded.');
    const b = req.body ?? {};
    if (!['confirm', 'extend', 'not_confirm'].includes(b.decision)) badRequest('Choose a decision.', { decision: 'Required' });
    if (!b.reason || String(b.reason).trim().length < 3) badRequest('A reason is required.', { reason: 'Required' });
    const name = empById(p.employee_id)?.full_name;
    if (b.decision === 'extend') {
      if (!b.new_end) badRequest('A new probation end date is required.', { new_end: 'Required' });
      if (b.new_end <= p.probation_end || b.new_end <= today()) badRequest('New end date must be after the current end date and today.', { new_end: 'Must be later' });
      p.history.unshift({ at: nowIso(), by_name: c.employee.full_name, action: `Extended to ${b.new_end}`, note: b.reason });
      p.probation_end = b.new_end;
      p.extensions += 1;
      p.recommendation = null;
      notify(p.employee_id, 'Probation extended', `New end date ${b.new_end}`, '/me/profile');
      audit(c, 'probation.extended', 'probation_review', p.id, null, { new_end: b.new_end, reason: b.reason });
      return probationView(p);
    }
    p.decision = { value: b.decision, reason: b.reason, by_name: c.employee.full_name, at: nowIso(), new_end: null };
    p.handoff_status = 'handed_off';
    p.history.unshift({ at: nowIso(), by_name: c.employee.full_name, action: `Decision: ${b.decision === 'confirm' ? 'Confirm' : 'Do not confirm'} — handed to Core HR`, note: b.reason });
    notifyRole('hr_manager', b.decision === 'confirm' ? 'probation.confirmed' : 'Probation not confirmed', `${name} — Core HR to update lifecycle`, '/employees');
    audit(c, b.decision === 'confirm' ? 'probation.confirmed' : 'probation.not_confirmed', 'probation_review', p.id, null, p.decision);
    return probationView(p);
  });

  /* ---------- Training ---------- */
  mock.get('/perf/trainings', (req) => {
    const c = ctx(req);
    c.require(['training.manage', 'performance.view', 'self.training.view']);
    const recs = C.records().filter((r) => canSeeEmployee(c, r.employee_id)).map(recordView);
    return C.trainings().map((t) => {
      const mine = recs.filter((r) => r.training_id === t.id);
      return {
        ...t,
        stats: {
          assigned: mine.length,
          valid: mine.filter((r) => r.status === 'valid').length,
          expiring: mine.filter((r) => r.status === 'expiring').length,
          overdue: mine.filter((r) => r.status === 'overdue' || r.status === 'expired').length,
        },
      };
    });
  });

  mock.post('/perf/trainings', (req) => {
    const c = ctx(req);
    c.require('training.manage');
    const b = req.body ?? {};
    const fe: Record<string, string> = {};
    if (!b.name?.trim()) fe.name = 'Required';
    if (!b.code?.trim()) fe.code = 'Required';
    else if (C.trainings().some((t) => t.code.toLowerCase() === String(b.code).toLowerCase())) fe.code = 'Code already exists';
    if (!['clinical_mandatory', 'mandatory', 'professional', 'soft_skill'].includes(b.type)) fe.type = 'Required';
    if (b.validity_months !== null && b.validity_months !== undefined && !(Number(b.validity_months) > 0)) fe.validity_months = 'Must be > 0 or blank';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
    const t: STraining = {
      id: newId('trn'),
      code: String(b.code).toUpperCase(),
      name: b.name.trim(),
      type: b.type,
      provider: b.provider ?? '',
      mandatory_for_roles: b.mandatory_for_roles ?? [],
      validity_months: b.validity_months ? Number(b.validity_months) : null,
      description: b.description,
    };
    C.trainings().push(t);
    audit(c, 'training.created', 'training', t.id, null, t);
    return t;
  });

  mock.get('/perf/training-records/me', (req) => {
    const c = ctx(req);
    c.require('self.training.view');
    return C.records().filter((r) => r.employee_id === c.employee.id).map(recordView);
  });

  mock.get('/perf/training-records', (req) => {
    const c = ctx(req);
    c.require(['training.manage', 'performance.view']);
    const q = req.query;
    const rows = C.records()
      .filter((r) => r.employee_id !== c.employee.id || c.can('training.manage'))
      .filter((r) => canSeeEmployee(c, r.employee_id))
      .map(recordView)
      .filter((r) => !q.training_id || r.training_id === q.training_id)
      .filter((r) => !q.employee_id || r.employee_id === q.employee_id)
      .filter((r) => !q.department_id || empById(r.employee_id)?.department_id === q.department_id)
      .filter((r) => !q.status || (q.status === 'attention' ? ['overdue', 'expired', 'expiring'].includes(r.status) : q.status === 'lapsed' ? ['overdue', 'expired'].includes(r.status) : r.status === q.status))
      .filter((r) => q.mandatory !== '1' || r.mandatory_clinical)
      .filter((r) => textMatch(q.q, r.employee?.name, r.employee?.employee_code, r.training_name))
      .sort((a, b) => {
        const rank = (s: string) => ['expired', 'overdue', 'expiring', 'assigned', 'valid'].indexOf(s);
        return rank(a.status) - rank(b.status) || (a.days_to_expiry ?? 9999) - (b.days_to_expiry ?? 9999);
      });
    return paginate(rows, q);
  });

  mock.post('/perf/training-records', (req) => {
    const c = ctx(req);
    c.require(['training.manage', 'performance.goals.manage']);
    const b = req.body ?? {};
    const t = C.trainings().find((x) => x.id === b.training_id);
    if (!t) badRequest('Choose a training.', { training_id: 'Required' });
    const ids: string[] = Array.isArray(b.employee_ids) ? b.employee_ids : [];
    if (!ids.length) badRequest('Choose at least one employee.', { employee_ids: 'Required' });
    if (!b.due_date || b.due_date < today()) badRequest('Due date must be today or later.', { due_date: 'Must be today or later' });
    const created: TrainingRecord[] = [];
    ids.forEach((id) => {
      if (!c.can('training.manage') && !canSeeEmployee(c, id)) forbidden('You can only assign training to your own team.');
      const open = C.records().find((r) => r.employee_id === id && r.training_id === t.id && !r.completed_at);
      if (open) return;
      const rec: SRecord = { id: newId('tr'), employee_id: id, training_id: t.id, assigned_at: nowIso(), assigned_by_name: c.employee.full_name, due_date: b.due_date, completed_at: null, expiry_date: null, verified: false, verified_by_name: null, evidence_name: null };
      C.records().unshift(rec);
      notify(id, 'Training assigned', `${t.name} — due ${b.due_date}`, '/me/training');
      created.push(recordView(rec));
    });
    audit(c, 'training.assigned', 'training', t.id, null, { employee_ids: ids, due_date: b.due_date });
    return { created: created.length, skipped: ids.length - created.length, items: created };
  });

  mock.post('/perf/training-records/:id/complete', (req) => {
    const c = ctx(req);
    const r = C.records().find((x) => x.id === req.params.id);
    if (!r) notFound('Training record');
    const own = r.employee_id === c.employee.id;
    if (!own && !c.can('training.manage')) forbidden();
    if (own) c.require('self.training.view');
    const b = req.body ?? {};
    if (!b.completed_at || b.completed_at > today()) badRequest('Completion date cannot be in the future.', { completed_at: 'Invalid date' });
    if (!b.evidence_name) badRequest('Upload the certificate as evidence.', { evidence: 'Required' });
    const t = C.trainings().find((x) => x.id === r.training_id)!;
    const before = { ...r };
    // Renewal: keep history by creating a new record when the previous one was completed.
    const target: SRecord = r.completed_at ? { ...r, id: newId('tr'), assigned_at: nowIso(), assigned_by_name: c.employee.full_name } : r;
    target.completed_at = b.completed_at;
    target.expiry_date = t.validity_months ? dayjs(b.completed_at).add(t.validity_months, 'month').format('YYYY-MM-DD') : null;
    target.evidence_name = b.evidence_name;
    target.verified = false;
    target.verified_by_name = null;
    if (target !== r) C.records().unshift(target);
    audit(c, 'training.completed', 'training_record', target.id, before, target);
    notifyRole('hr_executive', 'Training completion to verify', `${empById(r.employee_id)?.full_name} — ${t.name}`, '/performance/training');
    return recordView(target);
  });

  mock.post('/perf/training-records/:id/verify', (req) => {
    const c = ctx(req);
    c.require('training.manage');
    const r = C.records().find((x) => x.id === req.params.id);
    if (!r) notFound('Training record');
    if (r.employee_id === c.employee.id) forbidden('You cannot verify your own training.');
    if (!r.completed_at) conflict('NOT_COMPLETED', 'The training has not been completed yet.');
    if (req.body?.decision === 'reject') {
      if (!req.body?.reason) badRequest('A reason is required to reject.', { reason: 'Required' });
      r.completed_at = null;
      r.expiry_date = null;
      r.evidence_name = null;
      r.verified = false;
      notify(r.employee_id, 'Training evidence rejected', req.body.reason, '/me/training');
      audit(c, 'training.rejected', 'training_record', r.id, null, { reason: req.body.reason });
      return recordView(r);
    }
    r.verified = true;
    r.verified_by_name = c.employee.full_name;
    audit(c, 'training.verified', 'training_record', r.id);
    // Supersede older lapsed records of the same training (renewal clears the flag).
    const all = C.records();
    for (let i = all.length - 1; i >= 0; i--) {
      const o = all[i]!;
      if (o.id !== r.id && o.employee_id === r.employee_id && o.training_id === r.training_id && (o.completed_at ?? '') < (r.completed_at ?? '')) all.splice(i, 1);
    }
    return recordView(r);
  });

  /* ---------- Outcomes ---------- */
  mock.get('/perf/outcomes', (req) => {
    const c = ctx(req);
    c.require(['performance.manage', 'performance.review.manager']);
    const rows = C.outcomes()
      .filter((o) => o.employee_id !== c.employee.id && canSeeEmployee(c, o.employee_id))
      .filter((o) => !req.query.type || o.type === req.query.type)
      .map((o) => ({ ...o, employee: empRef(o.employee_id), cycle_name: C.cycles().find((x) => x.id === o.cycle_id)?.name }));
    return paginate(rows, req.query);
  });

  mock.patch('/perf/outcomes/:id', (req) => {
    const c = ctx(req);
    c.require('performance.manage');
    const o = C.outcomes().find((x) => x.id === req.params.id);
    if (!o) notFound('Outcome');
    if (o.type !== 'pip' || !o.pip) conflict('INVALID_STATE', 'Only PIP outcomes can be updated.');
    if (o.pip.outcome) conflict('ALREADY_DECIDED', 'This PIP has already been closed.');
    const b = req.body ?? {};
    if (!['improved', 'closed', 'escalated'].includes(b.outcome)) badRequest('Choose the PIP outcome.', { outcome: 'Required' });
    if (!b.note || String(b.note).trim().length < 3) badRequest('A note is required.', { note: 'Required' });
    o.pip.outcome = b.outcome;
    o.pip.outcome_note = b.note;
    notify(o.employee_id, `PIP ${b.outcome}`, b.note, '/me/appraisal');
    audit(c, 'pip.outcome', 'outcome', o.id, null, o.pip);
    return { ...o, employee: empRef(o.employee_id) };
  });
}
