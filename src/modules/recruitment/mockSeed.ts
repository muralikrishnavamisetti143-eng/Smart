/**
 * Seed data for the recruitment mock backend. Internal (stored) row shapes —
 * API responses are built from these in mock.ts with computed fields added.
 */
import { PORTAL_CONSENT_VERSION } from './types';
import type {
  ApplicationStatus,
  CredentialVerification,
  EmploymentType,
  HistoryEntry,
  InterviewFeedback,
  InterviewMode,
  InterviewStatus,
  JobStatus,
  JobVisibility,
  OfferStatus,
  OnboardingDocument,
  OnboardingStatus,
  OnboardingTask,
  PersonalDetails,
  RequisitionStatus,
  Stage,
  CandidateCredential,
  CandidateNote,
} from './types';

export interface ReqRow {
  id: string;
  req_no: string;
  title: string;
  facility_id: string;
  department_id: string;
  designation_id: string;
  grade_id: string | null;
  employment_type: EmploymentType;
  headcount: number;
  filled_count: number;
  target_date: string | null;
  justification: string;
  required_credentials: string[];
  over_budget_reason: string | null;
  requested_by: string;
  status: RequisitionStatus;
  approval_id: string | null;
  decision_comment: string | null;
  decided_by_name: string | null;
  history: HistoryEntry[];
  created_at: string;
  updated_at: string;
}

export interface JobRow {
  id: string;
  slug: string;
  requisition_id: string;
  title: string;
  description: string;
  requirements: string;
  location: string;
  channels: string[];
  visibility: JobVisibility;
  status: JobStatus;
  published_at: string | null;
  closing_at: string | null;
  created_at: string;
}

export interface CandRow {
  id: string;
  name: string;
  email: string;
  phone: string;
  source: string;
  location?: string;
  current_role?: string;
  experience_years?: number;
  skills: string[];
  resume_file_name: string | null;
  resume_summary?: string;
  consent_version: string | null;
  consent_at: string | null;
  prior_employee_id: string | null;
  duplicate_of: string | null;
  rating: number | null;
  notes: CandidateNote[];
  credentials: CandidateCredential[];
  background_check: { status: string; provider?: string; remarks?: string } | null;
  created_at: string;
}

export interface AppRow {
  id: string;
  candidate_id: string;
  job_id: string;
  stage: Stage;
  status: ApplicationStatus;
  source: string;
  submitted_at: string;
  stage_entered_at: string;
  hired_at: string | null;
  version: number;
  duplicate: boolean;
  close_reason: string | null;
  history: HistoryEntry[];
}

export interface IntRow {
  id: string;
  application_id: string;
  round: string;
  interviewer_ids: string[];
  scheduled_at: string;
  duration_min: number;
  mode: InterviewMode;
  location: string | null;
  meeting_link: string | null;
  status: InterviewStatus;
  feedback: InterviewFeedback[];
}

export interface OfferRow {
  id: string;
  application_id: string;
  designation: string;
  ctc: string;
  joining_date: string;
  template_id: string;
  terms: string;
  letter: string;
  status: OfferStatus;
  version: number;
  sent_at: string;
  responded_at: string | null;
  decline_reason: string | null;
  onboarding_id: string | null;
  created_by_name: string;
}

export type CredRow = Omit<CredentialVerification, 'can_verify' | 'cannot_verify_reason'>;

export interface OnbRow {
  id: string;
  candidate_id: string;
  application_id: string;
  offer_id: string;
  designation_id: string;
  department_id: string;
  facility_id: string;
  grade_id: string | null;
  employment_type: EmploymentType;
  reporting_manager_id: string | null;
  joining_date: string;
  clinical: boolean;
  status: OnboardingStatus;
  preboarding_token: string;
  preboarding_link_sent_at: string | null;
  personal_details: PersonalDetails | null;
  documents: OnboardingDocument[];
  credentials: CredRow[];
  background_check: { status: 'not_started' | 'in_progress' | 'clear' | 'flagged'; provider?: string | null; remarks?: string | null };
  employee_id: string | null;
  employee_code: string | null;
  activated_at: string | null;
  created_at: string;
}

export type TaskRow = Omit<OnboardingTask, 'owner' | 'overdue'> & { owner_id: string | null };

/** Sanctioned (budgeted) headcount per department — from Company Admin manpower budget. */
export const SANCTIONED_HEADCOUNT: Record<string, number> = {
  dep_icu: 10,
  dep_ot: 5,
  dep_ward: 5,
  dep_er: 4,
  dep_rad: 2,
  dep_lab: 4,
  dep_pha: 2,
  dep_hr: 3,
  dep_fin: 2,
  dep_it: 2,
  dep_hk: 3,
  dep_sec: 2,
  dep_nicu: 4,
  dep_obg: 3,
  dep_opd: 3,
};

export const CONSENT_VERSION = PORTAL_CONSENT_VERSION;

const iso = (d: string, t = '04:30') => `${d}T${t}:00Z`;
const h = (id: string, at: string, by_name: string, action: string, note?: string): HistoryEntry => ({ id, at, by_name, action, note: note ?? null });

export const seedRequisitions = (): ReqRow[] => [
  {
    id: 'req_041', req_no: 'REQ-2026-041', title: 'Staff Nurse – ICU', facility_id: 'fac_main', department_id: 'dep_icu', designation_id: 'des_sn', grade_id: 'grd_n2',
    employment_type: 'permanent', headcount: 2, filled_count: 0, target_date: '2027-01-05',
    justification: 'Two ICU beds added in October; nurse-to-patient ratio at 1:3 on nights. Need two experienced critical-care nurses to restore 1:2.',
    required_credentials: ['Nursing council registration', 'BLS (valid)', 'ACLS preferred'], over_budget_reason: null, requested_by: 'emp_004', status: 'open',
    approval_id: null, decision_comment: 'Within sanctioned headcount. Approved.', decided_by_name: 'Ananya Rao',
    history: [
      h('rh1', iso('2026-10-20'), 'Meera Iyer', 'Created'),
      h('rh2', iso('2026-10-20', '05:00'), 'Meera Iyer', 'Submitted for approval'),
      h('rh3', iso('2026-10-22'), 'Ananya Rao', 'Approved', 'Within sanctioned headcount.'),
      h('rh4', iso('2026-10-23'), 'Kavya Sharma', 'Published as job posting'),
    ],
    created_at: iso('2026-10-20'), updated_at: iso('2026-10-23'),
  },
  {
    id: 'req_042', req_no: 'REQ-2026-042', title: 'Resident Medical Officer – Emergency', facility_id: 'fac_main', department_id: 'dep_er', designation_id: 'des_ro', grade_id: 'grd_m2',
    employment_type: 'permanent', headcount: 2, filled_count: 0, target_date: '2027-02-01',
    justification: 'ER footfall up 28% YoY; night shifts covered by locum. Converting locum cover into two permanent RMO posts.',
    required_credentials: ['Medical council registration', 'ACLS (valid)'], over_budget_reason: 'Locum spend for Q3 exceeds the cost of two permanent RMOs; finance has agreed in principle.',
    requested_by: 'emp_003', status: 'submitted', approval_id: null, decision_comment: null, decided_by_name: null,
    history: [h('rh5', iso('2026-11-26'), 'Farah Siddiqui', 'Created'), h('rh6', iso('2026-11-26', '06:00'), 'Farah Siddiqui', 'Submitted for approval', 'Over budget — override justification provided.')],
    created_at: iso('2026-11-26'), updated_at: iso('2026-11-26', '06:00'),
  },
  {
    id: 'req_038', req_no: 'REQ-2026-038', title: 'Lab Technician', facility_id: 'fac_main', department_id: 'dep_lab', designation_id: 'des_labt', grade_id: 'grd_t1',
    employment_type: 'contract', headcount: 1, filled_count: 0, target_date: '2026-12-20',
    justification: 'Replacement for a technician who resigned in October; histopathology backlog growing.',
    required_credentials: ['DMLT / B.Sc MLT'], over_budget_reason: null, requested_by: 'emp_013', status: 'open', approval_id: null,
    decision_comment: 'Replacement post — approved.', decided_by_name: 'Ananya Rao',
    history: [h('rh7', iso('2026-10-28'), 'Deepa Kulkarni', 'Created'), h('rh8', iso('2026-10-29'), 'Ananya Rao', 'Approved'), h('rh9', iso('2026-10-30'), 'Kavya Sharma', 'Published as job posting')],
    created_at: iso('2026-10-28'), updated_at: iso('2026-10-30'),
  },
  {
    id: 'req_039', req_no: 'REQ-2026-039', title: 'Radiographer (CT / MRI)', facility_id: 'fac_main', department_id: 'dep_rad', designation_id: 'des_radt', grade_id: 'grd_t1',
    employment_type: 'permanent', headcount: 1, filled_count: 0, target_date: '2027-01-15',
    justification: 'New 1.5T MRI commissioned in November; evening slots need a second radiographer.',
    required_credentials: ['B.Sc Radiology / Imaging Technology', 'AERB radiation safety certification'], over_budget_reason: null, requested_by: 'emp_012', status: 'approved',
    approval_id: null, decision_comment: 'Approved against new MRI sanction.', decided_by_name: 'Ananya Rao',
    history: [h('rh10', iso('2026-11-18'), 'Imran Khan', 'Created'), h('rh11', iso('2026-11-18', '05:00'), 'Imran Khan', 'Submitted for approval'), h('rh12', iso('2026-11-20'), 'Ananya Rao', 'Approved')],
    created_at: iso('2026-11-18'), updated_at: iso('2026-11-20'),
  },
  {
    id: 'req_044', req_no: 'REQ-2026-044', title: 'Charge Nurse – ICU', facility_id: 'fac_main', department_id: 'dep_icu', designation_id: 'des_cn', grade_id: 'grd_n1',
    employment_type: 'permanent', headcount: 1, filled_count: 0, target_date: '2027-03-01',
    justification: 'Night-shift charge cover for the expanded ICU.', required_credentials: ['Nursing council registration', 'BLS', 'ACLS'], over_budget_reason: null,
    requested_by: 'emp_004', status: 'draft', approval_id: null, decision_comment: null, decided_by_name: null,
    history: [h('rh13', iso('2026-11-29'), 'Meera Iyer', 'Created (draft)')], created_at: iso('2026-11-29'), updated_at: iso('2026-11-29'),
  },
  {
    id: 'req_033', req_no: 'REQ-2026-033', title: 'HR Executive', facility_id: 'fac_main', department_id: 'dep_hr', designation_id: 'des_hre', grade_id: 'grd_a2',
    employment_type: 'permanent', headcount: 1, filled_count: 0, target_date: '2026-12-07',
    justification: 'Onboarding & compliance workload; one executive for credential tracking.', required_credentials: [], over_budget_reason: null,
    requested_by: 'emp_001', status: 'open', approval_id: null, decision_comment: 'Approved by CMO office.', decided_by_name: 'Vikram Menon',
    history: [h('rh14', iso('2026-09-15'), 'Ananya Rao', 'Created'), h('rh15', iso('2026-09-17'), 'Vikram Menon', 'Approved'), h('rh16', iso('2026-09-18'), 'Kavya Sharma', 'Published as job posting')],
    created_at: iso('2026-09-15'), updated_at: iso('2026-09-18'),
  },
  {
    id: 'req_029', req_no: 'REQ-2026-029', title: 'Housekeeping Attendant', facility_id: 'fac_main', department_id: 'dep_hk', designation_id: 'des_hk', grade_id: 'grd_s1',
    employment_type: 'outsourced', headcount: 3, filled_count: 0, target_date: '2026-11-01',
    justification: 'Additional cover for new ICU wing.', required_credentials: [], over_budget_reason: null, requested_by: 'emp_001', status: 'rejected',
    approval_id: null, decision_comment: 'Covered by the outsourced vendor contract renewal — no direct hire needed.', decided_by_name: 'Vikram Menon',
    history: [h('rh17', iso('2026-09-02'), 'Ananya Rao', 'Created'), h('rh18', iso('2026-09-05'), 'Vikram Menon', 'Rejected', 'Covered by vendor contract.')],
    created_at: iso('2026-09-02'), updated_at: iso('2026-09-05'),
  },
  {
    id: 'req_025', req_no: 'REQ-2026-025', title: 'Staff Nurse – Operation Theatre', facility_id: 'fac_main', department_id: 'dep_ot', designation_id: 'des_sn', grade_id: 'grd_n2',
    employment_type: 'permanent', headcount: 1, filled_count: 1, target_date: '2026-08-01',
    justification: 'Scrub nurse replacement.', required_credentials: ['Nursing council registration', 'BLS'], over_budget_reason: null, requested_by: 'emp_002', status: 'filled',
    approval_id: null, decision_comment: 'Approved.', decided_by_name: 'Ananya Rao',
    history: [h('rh19', iso('2026-05-04'), 'Vikram Menon', 'Created'), h('rh20', iso('2026-05-06'), 'Ananya Rao', 'Approved'), h('rh21', iso('2026-07-10'), 'System', 'Filled — headcount reached')],
    created_at: iso('2026-05-04'), updated_at: iso('2026-07-10'),
  },
];

export const seedJobs = (): JobRow[] => [
  {
    id: 'job_icu_sn', slug: 'staff-nurse-icu-cgh', requisition_id: 'req_041', title: 'Staff Nurse – Intensive Care Unit',
    description: 'Join the 18-bed adult ICU at City General Hospital. You will deliver critical care to ventilated and post-operative patients, work closely with intensivists, and take part in our nurse-led sepsis bundle programme. 12-hour rotating shifts.',
    requirements: 'B.Sc / GNM Nursing with valid nursing council registration\n2+ years ICU experience\nValid BLS; ACLS preferred\nComfortable with ventilators, central lines and infusion pumps',
    location: 'City General Hospital, MG Road, Bengaluru', channels: ['careers_page', 'referral', 'linkedin'], visibility: 'public', status: 'published',
    published_at: iso('2026-10-23'), closing_at: '2026-12-31', created_at: iso('2026-10-23'),
  },
  {
    id: 'job_lab', slug: 'lab-technician-cgh', requisition_id: 'req_038', title: 'Laboratory Technician (Histopathology)',
    description: 'Process and analyse tissue samples in our NABL-accredited laboratory. Rotating day/evening shifts.',
    requirements: 'DMLT or B.Sc MLT\n1+ year histopathology experience\nFamiliarity with LIS',
    location: 'City General Hospital, MG Road, Bengaluru', channels: ['careers_page', 'naukri'], visibility: 'public', status: 'published',
    published_at: iso('2026-10-30'), closing_at: '2026-12-15', created_at: iso('2026-10-30'),
  },
  {
    id: 'job_hre', slug: 'hr-executive-cgh', requisition_id: 'req_033', title: 'HR Executive – Onboarding & Compliance',
    description: 'Run onboarding and credential tracking for clinical and non-clinical hires.',
    requirements: 'MBA / PG in HR\n2+ years HR operations, hospital experience preferred',
    location: 'City General Hospital, MG Road, Bengaluru', channels: ['careers_page'], visibility: 'internal', status: 'closed',
    published_at: iso('2026-09-18'), closing_at: '2026-10-15', created_at: iso('2026-09-18'),
  },
  {
    id: 'job_ot', slug: 'staff-nurse-ot-cgh', requisition_id: 'req_025', title: 'Staff Nurse – Operation Theatre (Scrub)',
    description: 'Scrub and circulating nurse for general and orthopaedic surgery lists.',
    requirements: 'B.Sc Nursing\nOT experience\nValid BLS', location: 'City General Hospital, MG Road, Bengaluru', channels: ['careers_page'], visibility: 'public', status: 'closed',
    published_at: iso('2026-05-07'), closing_at: '2026-06-07', created_at: iso('2026-05-07'),
  },
];

type CandSeed = [id: string, name: string, phone: string, source: string, role: string, exp: number, skills: string[], rating: number | null, created: string];

const CANDS: CandSeed[] = [
  ['cand_01', 'Anjali Menon', '+91 98450 11201', 'careers_page', 'Staff Nurse, MICU – Manipal Hospital', 5, ['Ventilator care', 'CRRT', 'BLS', 'ACLS'], 5, '2026-10-25'],
  ['cand_02', 'Rohit Bhaskar', '+91 98450 11202', 'referral', 'ICU Nurse – Sakra World Hospital', 4, ['ICU', 'BLS', 'Central line care'], 4, '2026-10-26'],
  ['cand_03', 'Sneha Thomas', '+91 98450 11203', 'linkedin', 'Staff Nurse, CCU – Narayana Health', 3, ['Cardiac care', 'BLS'], 4, '2026-10-28'],
  ['cand_04', 'Meghana Rao', '+91 98450 11204', 'careers_page', 'Staff Nurse – Apollo Clinic', 2, ['Ward nursing', 'BLS'], 3, '2026-11-02'],
  ['cand_05', 'Ajay Kumar', '+91 98450 11205', 'careers_page', 'ICU Nurse – Fortis', 6, ['ICU', 'ACLS', 'Dialysis'], 4, '2026-11-04'],
  ['cand_06', 'Bindu Varghese', '+91 98450 11206', 'naukri', 'Staff Nurse – Govt. District Hospital', 7, ['Emergency', 'BLS'], null, '2026-11-12'],
  ['cand_07', 'Kiran Patil', '+91 98450 11207', 'careers_page', 'Fresher – B.Sc Nursing 2026', 0, ['BLS'], null, '2026-11-20'],
  ['cand_08', 'Reshma Ali', '+91 98450 11208', 'linkedin', 'Staff Nurse, SICU – Aster CMI', 3, ['Post-op care', 'BLS'], null, '2026-11-24'],
  ['cand_09', 'Reshma A.', '+91 98450 11208', 'careers_page', 'Staff Nurse – Aster CMI', 3, ['BLS'], null, '2026-11-27'],
  ['cand_10', 'Vinod Shetty', '+91 98450 11210', 'referral', 'Staff Nurse, ICU – Columbia Asia', 4, ['ICU', 'BLS'], 2, '2026-10-29'],
  ['cand_11', 'Lavanya Iyer', '+91 98450 11211', 'careers_page', 'ICU Nurse – BGS Gleneagles', 5, ['ICU', 'ECMO exposure', 'ACLS'], 4, '2026-10-27'],
  ['cand_12', 'Prakash Naidu', '+91 98450 11212', 'naukri', 'Lab Technician – Metropolis', 3, ['Histopathology', 'Microtomy'], 4, '2026-11-01'],
  ['cand_13', 'Asha Kamath', '+91 98450 11213', 'careers_page', 'Lab Technician – Neuberg', 2, ['Biochemistry', 'LIS'], 3, '2026-11-05'],
  ['cand_14', 'Faisal Ahmed', '+91 98450 11214', 'careers_page', 'Lab Assistant – Thyrocare', 1, ['Sample processing'], null, '2026-11-15'],
  ['cand_15', 'Nandini Gowda', '+91 98450 11215', 'referral', 'Lab Technician – Manipal', 4, ['Histopathology', 'IHC'], 4, '2026-11-03'],
  ['cand_16', 'Rakesh Nair', '+91 98450 11216', 'referral', 'HR Executive – Cloudnine Hospitals', 3, ['Onboarding', 'HRIS', 'Compliance'], 5, '2026-09-20'],
  ['cand_17', 'Pallavi Desai', '+91 98450 11217', 'careers_page', 'HR Generalist – Practo', 2, ['Recruitment', 'Payroll inputs'], 3, '2026-09-22'],
  ['cand_18', 'Joel D’Souza', '+91 98450 11218', 'careers_page', 'Scrub Nurse – St. John’s', 4, ['OT', 'Orthopaedics', 'BLS'], 4, '2026-05-10'],
  ['cand_19', 'Harini Srinivas', '+91 98450 11219', 'linkedin', 'Staff Nurse – ex City General (2019–2023)', 6, ['ICU', 'BLS', 'ACLS'], 4, '2026-11-18'],
  ['cand_20', 'Mahesh Gowda', '+91 98450 11220', 'careers_page', 'ICU Nurse – Vydehi', 3, ['ICU', 'BLS'], null, '2026-11-29'],
];

export const seedCandidates = (): CandRow[] =>
  CANDS.map(([id, name, phone, source, role, exp, skills, rating, created]) => {
    const email = id === 'cand_09' ? 'reshma.ali@mail.example' : `${name.toLowerCase().replace(/[^a-z]+/g, '.').replace(/\.+$/, '')}@mail.example`;
    const clinical = !['cand_16', 'cand_17'].includes(id);
    return {
      id,
      name,
      email,
      phone,
      source,
      location: 'Bengaluru',
      current_role: role,
      experience_years: exp,
      skills,
      resume_file_name: `${name.split(' ')[0]!.replace(/[^A-Za-z]/g, '')}_Resume.pdf`,
      resume_summary: `${exp} year${exp === 1 ? '' : 's'} of experience. Currently ${role}. Key skills: ${skills.join(', ')}.`,
      consent_version: CONSENT_VERSION,
      consent_at: iso(created),
      prior_employee_id: id === 'cand_19' ? 'emp_ex_0112' : null,
      duplicate_of: id === 'cand_09' ? 'cand_08' : null,
      rating,
      notes:
        id === 'cand_01'
          ? [{ id: 'cn1', by_name: 'Kavya Sharma', at: iso('2026-10-28'), text: 'Strong MICU background, handled CRRT independently. Notice period 30 days.' }]
          : id === 'cand_10'
            ? [{ id: 'cn2', by_name: 'Meera Iyer', at: iso('2026-11-10'), text: 'Struggled with ventilator scenario questions.' }]
            : [],
      credentials: clinical
        ? [
            { type: id.startsWith('cand_1') && ['cand_12', 'cand_13', 'cand_14', 'cand_15'].includes(id) ? 'Qualification' : 'Nursing council registration', issuing_body: ['cand_12', 'cand_13', 'cand_14', 'cand_15'].includes(id) ? 'Rajiv Gandhi University of Health Sciences' : 'Karnataka State Nursing Council', number: `KNC-${String(40000 + Number(id.slice(5)) * 137)}`, expiry_date: '2029-03-31' },
          ]
        : [],
      background_check: id === 'cand_01' ? { status: 'in_progress', provider: 'AuthBridge' } : id === 'cand_16' ? { status: 'clear', provider: 'AuthBridge', remarks: 'Employment and education verified.' } : null,
      created_at: iso(created),
    };
  });

type AppSeed = [id: string, cand: string, job: string, stage: Stage, status: ApplicationStatus, submitted: string, stageAt: string, reason?: string];

const APPS: AppSeed[] = [
  ['app_01', 'cand_01', 'job_icu_sn', 'offer', 'active', '2026-10-25', '2026-11-20'],
  ['app_02', 'cand_02', 'job_icu_sn', 'offer', 'active', '2026-10-26', '2026-11-28'],
  ['app_03', 'cand_03', 'job_icu_sn', 'selected', 'active', '2026-10-28', '2026-11-27'],
  ['app_04', 'cand_04', 'job_icu_sn', 'screened', 'active', '2026-11-02', '2026-11-10'],
  ['app_05', 'cand_05', 'job_icu_sn', 'interview', 'active', '2026-11-04', '2026-11-18'],
  ['app_06', 'cand_06', 'job_icu_sn', 'screened', 'active', '2026-11-12', '2026-11-19'],
  ['app_07', 'cand_07', 'job_icu_sn', 'applied', 'active', '2026-11-20', '2026-11-20'],
  ['app_08', 'cand_08', 'job_icu_sn', 'applied', 'active', '2026-11-24', '2026-11-24'],
  ['app_09', 'cand_09', 'job_icu_sn', 'applied', 'active', '2026-11-27', '2026-11-27'],
  ['app_10', 'cand_10', 'job_icu_sn', 'interview', 'rejected', '2026-10-29', '2026-11-10', 'Did not meet ICU clinical competency bar in panel round.'],
  ['app_11', 'cand_11', 'job_icu_sn', 'interview', 'active', '2026-10-27', '2026-11-25'],
  ['app_12', 'cand_12', 'job_lab', 'interview', 'active', '2026-11-01', '2026-11-22'],
  ['app_13', 'cand_13', 'job_lab', 'screened', 'active', '2026-11-05', '2026-11-12'],
  ['app_14', 'cand_14', 'job_lab', 'applied', 'active', '2026-11-15', '2026-11-15'],
  ['app_15', 'cand_15', 'job_lab', 'screened', 'withdrawn', '2026-11-03', '2026-11-09', 'Accepted a counter-offer from current employer.'],
  ['app_16', 'cand_16', 'job_hre', 'offer', 'active', '2026-09-20', '2026-11-05'],
  ['app_17', 'cand_17', 'job_hre', 'screened', 'rejected', '2026-09-22', '2026-09-30', 'Insufficient HR operations experience.'],
  ['app_18', 'cand_18', 'job_ot', 'hired', 'hired', '2026-05-10', '2026-07-10'],
  ['app_19', 'cand_19', 'job_icu_sn', 'screened', 'active', '2026-11-18', '2026-11-21'],
  ['app_20', 'cand_20', 'job_icu_sn', 'applied', 'active', '2026-11-29', '2026-11-29'],
];

export const seedApplications = (): AppRow[] =>
  APPS.map(([id, cand, job, stage, status, submitted, stageAt, reason], i) => ({
    id,
    candidate_id: cand,
    job_id: job,
    stage,
    status,
    source: CANDS.find((c) => c[0] === cand)![3],
    submitted_at: iso(submitted, '06:15'),
    stage_entered_at: iso(stageAt, '07:00'),
    hired_at: status === 'hired' ? iso(stageAt, '07:00') : null,
    version: 1,
    duplicate: cand === 'cand_09',
    close_reason: reason ?? null,
    history: [
      h(`ah${i}a`, iso(submitted, '06:15'), 'Candidate', 'Applied', `Source: ${CANDS.find((c) => c[0] === cand)![3]}`),
      ...(stage !== 'applied' ? [h(`ah${i}b`, iso(stageAt, '07:00'), 'Kavya Sharma', `Moved to ${stage}`)] : []),
      ...(reason ? [h(`ah${i}c`, iso(stageAt, '08:00'), 'Kavya Sharma', status === 'withdrawn' ? 'Withdrawn' : 'Rejected', reason)] : []),
    ],
  }));

const fb = (interviewer_id: string, interviewer_name: string, s: [number, number, number, number], rec: InterviewFeedback['recommendation'], comments: string, at: string): InterviewFeedback => ({
  interviewer_id,
  interviewer_name,
  scores: { clinical_competence: s[0], communication: s[1], patient_focus: s[2], culture_fit: s[3] },
  comments,
  recommendation: rec,
  submitted_at: iso(at, '10:00'),
});

export const seedInterviews = (): IntRow[] => [
  { id: 'int_01', application_id: 'app_01', round: 'Clinical / Technical', interviewer_ids: ['emp_004', 'emp_001'], scheduled_at: iso('2026-11-12', '05:30'), duration_min: 45, mode: 'in_person', location: 'ICU seminar room, 3rd floor', meeting_link: null, status: 'completed',
    feedback: [fb('emp_004', 'Meera Iyer', [5, 4, 5, 4], 'proceed', 'Excellent ventilator management and sepsis bundle knowledge.', '2026-11-12'), fb('emp_001', 'Ananya Rao', [4, 5, 4, 5], 'proceed', 'Clear communicator, good fit for night team.', '2026-11-12')] },
  { id: 'int_02', application_id: 'app_02', round: 'Clinical / Technical', interviewer_ids: ['emp_004', 'emp_010'], scheduled_at: iso('2026-11-19', '06:00'), duration_min: 45, mode: 'in_person', location: 'ICU seminar room, 3rd floor', meeting_link: null, status: 'completed',
    feedback: [fb('emp_004', 'Meera Iyer', [4, 4, 4, 4], 'proceed', 'Solid ICU fundamentals.', '2026-11-19'), fb('emp_010', 'Kavya Sharma', [3, 4, 4, 5], 'proceed', 'Good attitude; salary expectation slightly high.', '2026-11-19')] },
  { id: 'int_03', application_id: 'app_03', round: 'Panel', interviewer_ids: ['emp_004', 'emp_011'], scheduled_at: iso('2026-11-25', '08:30'), duration_min: 60, mode: 'online', location: null, meeting_link: 'https://meet.example/icu-panel-0325', status: 'completed',
    feedback: [fb('emp_004', 'Meera Iyer', [4, 4, 5, 4], 'proceed', 'CCU experience transfers well.', '2026-11-25'), fb('emp_011', 'Lakshmi Pillai', [4, 3, 4, 4], 'proceed', 'Would benefit from ICU orientation buddy.', '2026-11-26')] },
  { id: 'int_04', application_id: 'app_05', round: 'Clinical / Technical', interviewer_ids: ['emp_004', 'emp_010'], scheduled_at: iso('2026-12-03', '04:30'), duration_min: 45, mode: 'in_person', location: 'ICU seminar room, 3rd floor', meeting_link: null, status: 'scheduled', feedback: [] },
  { id: 'int_05', application_id: 'app_11', round: 'Clinical / Technical', interviewer_ids: ['emp_004', 'emp_001'], scheduled_at: iso('2026-11-28', '05:30'), duration_min: 45, mode: 'online', location: null, meeting_link: 'https://meet.example/icu-1128', status: 'completed',
    feedback: [fb('emp_001', 'Ananya Rao', [4, 5, 4, 4], 'proceed', 'ECMO exposure is a plus.', '2026-11-28')] },
  { id: 'int_06', application_id: 'app_12', round: 'Clinical / Technical', interviewer_ids: ['emp_013', 'emp_010'], scheduled_at: iso('2026-12-02', '09:00'), duration_min: 30, mode: 'online', location: null, meeting_link: 'https://meet.example/lab-1202', status: 'scheduled', feedback: [] },
  { id: 'int_07', application_id: 'app_10', round: 'Panel', interviewer_ids: ['emp_004', 'emp_011'], scheduled_at: iso('2026-11-08', '06:00'), duration_min: 45, mode: 'in_person', location: 'ICU seminar room', meeting_link: null, status: 'completed',
    feedback: [fb('emp_004', 'Meera Iyer', [2, 3, 3, 3], 'reject', 'Weak on ventilator troubleshooting.', '2026-11-08'), fb('emp_011', 'Lakshmi Pillai', [2, 3, 2, 3], 'reject', 'Not ready for ICU independently.', '2026-11-08')] },
  { id: 'int_08', application_id: 'app_16', round: 'HR', interviewer_ids: ['emp_001'], scheduled_at: iso('2026-10-10', '06:00'), duration_min: 45, mode: 'in_person', location: 'HR conference room', meeting_link: null, status: 'completed',
    feedback: [fb('emp_001', 'Ananya Rao', [4, 5, 4, 5], 'proceed', 'Strong onboarding process knowledge.', '2026-10-10')] },
];

export const seedTemplates = () => [
  {
    id: 'tpl_clinical',
    name: 'Clinical staff offer letter',
    body:
      'Dear {{candidate_name}},\n\nWe are pleased to offer you the position of {{designation}} in the {{department}} department at {{facility}}.\n\nYour annual cost to company (CTC) will be {{ctc}}. Your expected date of joining is {{joining_date}}.\n\nThis offer is conditional on (a) verification of your professional council registration / licence and mandatory clinical certifications, (b) a satisfactory background check, and (c) a pre-employment medical fitness certificate. You will be on probation for six months from the date of joining.\n\n{{terms}}\n\nPlease confirm your acceptance by replying to this letter.\n\nWarm regards,\n{{signatory}}\nHuman Resources, City General Hospital',
    merge_fields: ['candidate_name', 'designation', 'department', 'facility', 'ctc', 'joining_date', 'terms', 'signatory'],
  },
  {
    id: 'tpl_standard',
    name: 'Standard offer letter (non-clinical)',
    body:
      'Dear {{candidate_name}},\n\nFurther to your interviews, we are delighted to offer you the role of {{designation}} ({{department}}) at {{facility}}.\n\nCTC: {{ctc}} per annum\nDate of joining: {{joining_date}}\n\nThe offer is subject to document verification and a satisfactory background check. Probation: six months.\n\n{{terms}}\n\nWe look forward to welcoming you.\n\n{{signatory}}\nHuman Resources',
    merge_fields: ['candidate_name', 'designation', 'department', 'facility', 'ctc', 'joining_date', 'terms', 'signatory'],
  },
];

export const seedOffers = (): OfferRow[] => [
  { id: 'off_01', application_id: 'app_01', designation: 'Staff Nurse', ctc: '540000.00', joining_date: '2026-12-15', template_id: 'tpl_clinical', terms: 'Night-shift allowance as per hospital policy.', letter: '', status: 'accepted', version: 1, sent_at: iso('2026-11-20'), responded_at: iso('2026-11-22'), decline_reason: null, onboarding_id: 'onb_01', created_by_name: 'Kavya Sharma' },
  { id: 'off_02', application_id: 'app_02', designation: 'Staff Nurse', ctc: '510000.00', joining_date: '2027-01-02', template_id: 'tpl_clinical', terms: 'Night-shift allowance as per hospital policy.', letter: '', status: 'sent', version: 1, sent_at: iso('2026-11-28'), responded_at: null, decline_reason: null, onboarding_id: null, created_by_name: 'Kavya Sharma' },
  { id: 'off_03', application_id: 'app_16', designation: 'HR Executive', ctc: '480000.00', joining_date: '2026-12-07', template_id: 'tpl_standard', terms: '', letter: '', status: 'accepted', version: 1, sent_at: iso('2026-11-05'), responded_at: iso('2026-11-07'), decline_reason: null, onboarding_id: 'onb_02', created_by_name: 'Ananya Rao' },
];

const doc = (id: string, type: string, label: string, mandatory: boolean, status: OnboardingDocument['status'], file?: string, at?: string): OnboardingDocument => ({
  id, type, label, mandatory, status, file_name: file ?? null, uploaded_at: at ? iso(at) : null, uploaded_by: file ? 'candidate' : undefined, reject_reason: null,
});

export const seedOnboarding = (): OnbRow[] => [
  {
    id: 'onb_01', candidate_id: 'cand_01', application_id: 'app_01', offer_id: 'off_01', designation_id: 'des_sn', department_id: 'dep_icu', facility_id: 'fac_main', grade_id: 'grd_n2',
    employment_type: 'permanent', reporting_manager_id: 'emp_004', joining_date: '2026-12-15', clinical: true, status: 'in_progress', preboarding_token: 'pb-anjali-7f3k2', preboarding_link_sent_at: iso('2026-11-22', '09:00'),
    personal_details: { dob: '1994-03-14', gender: 'female', blood_group: 'B+', address: '22, 4th Cross, HSR Layout, Bengaluru 560102', emergency_contact_name: 'Suresh Menon', emergency_contact_phone: '+91 98860 22110', emergency_contact_relation: 'parent' },
    documents: [
      doc('d1', 'id_proof', 'Government photo ID (Aadhaar / Passport)', true, 'verified', 'Anjali_Aadhaar.pdf', '2026-11-23'),
      doc('d2', 'address_proof', 'Address proof', true, 'uploaded', 'Anjali_Address.pdf', '2026-11-23'),
      doc('d3', 'education', 'Educational certificates (B.Sc Nursing)', true, 'uploaded', 'Anjali_BScN.pdf', '2026-11-23'),
      doc('d4', 'experience', 'Experience / relieving letters', true, 'uploaded', 'Anjali_Experience.pdf', '2026-11-24'),
      doc('d5', 'pan', 'PAN card', true, 'uploaded', 'Anjali_PAN.jpg', '2026-11-23'),
      doc('d6', 'medical_fitness', 'Pre-employment medical fitness certificate', true, 'missing'),
      doc('d7', 'photo', 'Passport-size photograph', false, 'uploaded', 'Anjali_photo.jpg', '2026-11-23'),
    ],
    credentials: [
      { id: 'cr1', type: 'registration', label: 'Nursing council registration', issuing_body: 'Karnataka State Nursing Council', number: 'KNC-2016-0414377', issue_date: '2016-07-01', expiry_date: '2029-03-31', mandatory: true, verification_status: 'pending', evidence_name: 'KNC_Registration.pdf', submitted_by_id: 'emp_010', submitted_by_name: 'Kavya Sharma (on behalf of candidate)', verified_by_name: null, verified_at: null, reject_reason: null },
      { id: 'cr2', type: 'certification', label: 'BLS — Basic Life Support', issuing_body: 'American Heart Association', number: 'AHA-BLS-88213', issue_date: '2025-08-10', expiry_date: '2027-08-10', mandatory: true, verification_status: 'verified', evidence_name: 'BLS_card.pdf', submitted_by_id: null, submitted_by_name: 'Candidate (pre-boarding portal)', verified_by_name: 'Ananya Rao', verified_at: iso('2026-11-25'), reject_reason: null },
      { id: 'cr3', type: 'certification', label: 'ACLS — Advanced Cardiac Life Support', issuing_body: 'American Heart Association', number: 'AHA-ACLS-55102', issue_date: '2025-02-02', expiry_date: '2027-02-02', mandatory: false, verification_status: 'pending', evidence_name: 'ACLS_card.pdf', submitted_by_id: null, submitted_by_name: 'Candidate (pre-boarding portal)', verified_by_name: null, verified_at: null, reject_reason: null },
    ],
    background_check: { status: 'in_progress', provider: 'AuthBridge', remarks: 'Employment verification with previous employer pending.' },
    employee_id: null, employee_code: null, activated_at: null, created_at: iso('2026-11-22', '08:30'),
  },
  {
    id: 'onb_02', candidate_id: 'cand_16', application_id: 'app_16', offer_id: 'off_03', designation_id: 'des_hre', department_id: 'dep_hr', facility_id: 'fac_main', grade_id: 'grd_a2',
    employment_type: 'permanent', reporting_manager_id: 'emp_001', joining_date: '2026-12-07', clinical: false, status: 'in_progress', preboarding_token: 'pb-rakesh-91xq4', preboarding_link_sent_at: iso('2026-11-07', '09:00'),
    personal_details: { dob: '1993-11-02', gender: 'male', blood_group: 'O+', address: '7, 2nd Main, Jayanagar 4th Block, Bengaluru 560011', emergency_contact_name: 'Leela Nair', emergency_contact_phone: '+91 98450 77812', emergency_contact_relation: 'spouse' },
    documents: [
      doc('d1', 'id_proof', 'Government photo ID (Aadhaar / Passport)', true, 'verified', 'Rakesh_Aadhaar.pdf', '2026-11-08'),
      doc('d2', 'address_proof', 'Address proof', true, 'verified', 'Rakesh_Address.pdf', '2026-11-08'),
      doc('d3', 'education', 'Educational certificates (MBA HR)', true, 'verified', 'Rakesh_MBA.pdf', '2026-11-08'),
      doc('d4', 'experience', 'Experience / relieving letters', true, 'verified', 'Rakesh_Relieving.pdf', '2026-11-09'),
      doc('d5', 'pan', 'PAN card', true, 'verified', 'Rakesh_PAN.jpg', '2026-11-08'),
      doc('d7', 'photo', 'Passport-size photograph', false, 'uploaded', 'Rakesh_photo.jpg', '2026-11-08'),
    ],
    credentials: [],
    background_check: { status: 'clear', provider: 'AuthBridge', remarks: 'Employment and education verified.' },
    employee_id: null, employee_code: null, activated_at: null, created_at: iso('2026-11-07', '08:30'),
  },
];

const task = (id: string, onb: string, name: string, category: TaskRow['category'], owner_team: string, owner_id: string | null, due: string, mandatory: boolean, status: TaskRow['status']): TaskRow => ({
  id, onboarding_id: onb, name, category, owner_team, owner_id, due_date: due, mandatory, status, completed_at: status === 'completed' ? iso('2026-11-28') : null,
});

export const seedTasks = (): TaskRow[] => [
  task('ot_01', 'onb_01', 'Issue uniform, ID card & locker', 'asset', 'Administration', 'emp_010', '2026-12-12', true, 'pending'),
  task('ot_02', 'onb_01', 'Provision HIS / EMR & email access', 'system_access', 'IT', 'emp_007', '2026-12-12', true, 'in_progress'),
  task('ot_03', 'onb_01', 'Hospital orientation & fire-safety briefing', 'orientation', 'HR', 'emp_010', '2026-12-15', true, 'pending'),
  task('ot_04', 'onb_01', 'ICU department induction & buddy assignment', 'induction', 'ICU', 'emp_004', '2026-12-19', false, 'pending'),
  task('ot_05', 'onb_01', 'Infection-control module (e-learning)', 'orientation', 'Infection Control', null, '2026-11-29', false, 'pending'),
  task('ot_11', 'onb_02', 'Issue ID card & laptop', 'asset', 'IT', 'emp_007', '2026-12-05', true, 'completed'),
  task('ot_12', 'onb_02', 'Provision HRMS admin & email access', 'system_access', 'IT', 'emp_007', '2026-12-05', true, 'completed'),
  task('ot_13', 'onb_02', 'Hospital orientation & fire-safety briefing', 'orientation', 'HR', 'emp_010', '2026-12-07', true, 'in_progress'),
  task('ot_14', 'onb_02', 'HR department induction', 'induction', 'HR', 'emp_001', '2026-12-09', false, 'pending'),
];

export const DEFAULT_DOCS = (clinical: boolean): OnboardingDocument[] => [
  { id: 'd1', type: 'id_proof', label: 'Government photo ID (Aadhaar / Passport)', mandatory: true, status: 'missing' },
  { id: 'd2', type: 'address_proof', label: 'Address proof', mandatory: true, status: 'missing' },
  { id: 'd3', type: 'education', label: 'Educational certificates', mandatory: true, status: 'missing' },
  { id: 'd4', type: 'experience', label: 'Experience / relieving letters', mandatory: false, status: 'missing' },
  { id: 'd5', type: 'pan', label: 'PAN card', mandatory: true, status: 'missing' },
  ...(clinical ? [{ id: 'd6', type: 'medical_fitness', label: 'Pre-employment medical fitness certificate', mandatory: true, status: 'missing' as const }] : []),
  { id: 'd7', type: 'photo', label: 'Passport-size photograph', mandatory: false, status: 'missing' },
];

export const DEFAULT_TASKS: { name: string; category: TaskRow['category']; owner_team: string; owner_id: string | null; offsetDays: number; mandatory: boolean }[] = [
  { name: 'Issue uniform / ID card & assets', category: 'asset', owner_team: 'Administration', owner_id: 'emp_010', offsetDays: -3, mandatory: true },
  { name: 'Provision system access (HIS, email, HRMS)', category: 'system_access', owner_team: 'IT', owner_id: 'emp_007', offsetDays: -3, mandatory: true },
  { name: 'Hospital orientation & fire-safety briefing', category: 'orientation', owner_team: 'HR', owner_id: 'emp_010', offsetDays: 0, mandatory: true },
  { name: 'Department induction', category: 'induction', owner_team: 'Department', owner_id: null, offsetDays: 4, mandatory: false },
];
