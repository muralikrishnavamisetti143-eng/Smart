/**
 * Shared seed data (facilities, departments, designations, grades, employees, users).
 * Every module references employees by `id` (the canonical Employee Master).
 */
import type { RoleCode } from '@/auth/rbac';

export const FACILITIES = [
  {
    id: 'fac_main',
    code: 'CGH',
    name: 'City General Hospital',
    type: 'hospital',
    address: '12 MG Road, Bengaluru, Karnataka 560001',
    timezone: 'Asia/Kolkata',
    status: 'active',
    geofence: { type: 'circle', center: { lat: 12.9756, lng: 77.6066 }, radius_m: 250 },
  },
  {
    id: 'fac_north',
    code: 'NWC',
    name: 'Northside Women & Child Centre',
    type: 'hospital',
    address: '88 Hebbal Ring Road, Bengaluru, Karnataka 560024',
    timezone: 'Asia/Kolkata',
    status: 'active',
    geofence: { type: 'circle', center: { lat: 13.0358, lng: 77.597 }, radius_m: 180 },
  },
  {
    id: 'fac_clinic',
    code: 'WFC',
    name: 'Whitefield Clinic',
    type: 'clinic',
    address: '4 ITPL Main Road, Bengaluru, Karnataka 560066',
    timezone: 'Asia/Kolkata',
    status: 'active',
    geofence: { type: 'circle', center: { lat: 12.9698, lng: 77.75 }, radius_m: 120 },
  },
];

export const DEPARTMENTS = [
  { id: 'dep_icu', facility_id: 'fac_main', code: 'ICU', name: 'Intensive Care Unit', type: 'ICU', clinical: true, head_id: 'emp_004', status: 'active' },
  { id: 'dep_ot', facility_id: 'fac_main', code: 'OT', name: 'Operation Theatre', type: 'OT', clinical: true, head_id: 'emp_002', status: 'active' },
  { id: 'dep_ward', facility_id: 'fac_main', code: 'GW', name: 'General Ward', type: 'ward', clinical: true, head_id: 'emp_005', status: 'active' },
  { id: 'dep_er', facility_id: 'fac_main', code: 'ER', name: 'Emergency', type: 'emergency', clinical: true, head_id: 'emp_003', status: 'active' },
  { id: 'dep_rad', facility_id: 'fac_main', code: 'RAD', name: 'Radiology', type: 'radiology', clinical: true, head_id: 'emp_012', status: 'active' },
  { id: 'dep_lab', facility_id: 'fac_main', code: 'LAB', name: 'Laboratory', type: 'lab', clinical: true, head_id: 'emp_013', status: 'active' },
  { id: 'dep_pha', facility_id: 'fac_main', code: 'PHA', name: 'Pharmacy', type: 'pharmacy', clinical: true, head_id: null, status: 'active' },
  { id: 'dep_hr', facility_id: 'fac_main', code: 'HR', name: 'Human Resources', type: 'admin', clinical: false, head_id: 'emp_001', status: 'active' },
  { id: 'dep_fin', facility_id: 'fac_main', code: 'FIN', name: 'Finance & Payroll', type: 'admin', clinical: false, head_id: 'emp_006', status: 'active' },
  { id: 'dep_it', facility_id: 'fac_main', code: 'IT', name: 'Information Technology', type: 'admin', clinical: false, head_id: 'emp_007', status: 'active' },
  { id: 'dep_hk', facility_id: 'fac_main', code: 'HK', name: 'Housekeeping', type: 'support', clinical: false, head_id: null, status: 'active' },
  { id: 'dep_sec', facility_id: 'fac_main', code: 'SEC', name: 'Security', type: 'support', clinical: false, head_id: null, status: 'active' },
  { id: 'dep_nicu', facility_id: 'fac_north', code: 'NICU', name: 'Neonatal ICU', type: 'ICU', clinical: true, head_id: 'emp_020', status: 'active' },
  { id: 'dep_obg', facility_id: 'fac_north', code: 'OBG', name: 'Obstetrics & Gynaecology', type: 'ward', clinical: true, head_id: null, status: 'active' },
  { id: 'dep_opd', facility_id: 'fac_clinic', code: 'OPD', name: 'Outpatient Department', type: 'opd', clinical: true, head_id: null, status: 'active' },
];

export const DESIGNATIONS = [
  { id: 'des_cmo', name: 'Chief Medical Officer', clinical: true, cadre: 'doctor' },
  { id: 'des_cons', name: 'Consultant', clinical: true, cadre: 'doctor' },
  { id: 'des_ro', name: 'Resident Medical Officer', clinical: true, cadre: 'doctor' },
  { id: 'des_ns', name: 'Nursing Superintendent', clinical: true, cadre: 'nurse' },
  { id: 'des_sn', name: 'Staff Nurse', clinical: true, cadre: 'nurse' },
  { id: 'des_cn', name: 'Charge Nurse', clinical: true, cadre: 'nurse' },
  { id: 'des_labt', name: 'Lab Technician', clinical: true, cadre: 'technician' },
  { id: 'des_radt', name: 'Radiographer', clinical: true, cadre: 'technician' },
  { id: 'des_phar', name: 'Pharmacist', clinical: true, cadre: 'technician' },
  { id: 'des_hrm', name: 'HR Manager', clinical: false, cadre: 'admin' },
  { id: 'des_hre', name: 'HR Executive', clinical: false, cadre: 'admin' },
  { id: 'des_pay', name: 'Payroll Officer', clinical: false, cadre: 'admin' },
  { id: 'des_itm', name: 'IT Manager', clinical: false, cadre: 'admin' },
  { id: 'des_hk', name: 'Housekeeping Attendant', clinical: false, cadre: 'support' },
  { id: 'des_sec', name: 'Security Guard', clinical: false, cadre: 'support' },
];

export const GRADES = [
  { id: 'grd_m1', code: 'M1', name: 'Medical Senior', band: 'M' },
  { id: 'grd_m2', code: 'M2', name: 'Medical', band: 'M' },
  { id: 'grd_n1', code: 'N1', name: 'Nursing Senior', band: 'N' },
  { id: 'grd_n2', code: 'N2', name: 'Nursing', band: 'N' },
  { id: 'grd_t1', code: 'T1', name: 'Technical', band: 'T' },
  { id: 'grd_a1', code: 'A1', name: 'Administrative Senior', band: 'A' },
  { id: 'grd_a2', code: 'A2', name: 'Administrative', band: 'A' },
  { id: 'grd_s1', code: 'S1', name: 'Support', band: 'S' },
];

export const EMPLOYMENT_TYPES = [
  'permanent',
  'contract',
  'visiting_consultant',
  'locum',
  'intern',
  'outsourced',
] as const;

type SeedEmp = [
  id: string,
  code: string,
  first: string,
  last: string,
  gender: 'female' | 'male',
  dept: string,
  desig: string,
  grade: string,
  type: (typeof EMPLOYMENT_TYPES)[number],
  doj: string,
  manager: string | null,
  status: 'active' | 'probation' | 'notice' | 'suspended' | 'exited' | 'pre_joining',
];

const RAW: SeedEmp[] = [
  ['emp_001', 'CGH-0001', 'Ananya', 'Rao', 'female', 'dep_hr', 'des_hrm', 'grd_a1', 'permanent', '2016-04-11', null, 'active'],
  ['emp_002', 'CGH-0002', 'Vikram', 'Menon', 'male', 'dep_ot', 'des_cmo', 'grd_m1', 'permanent', '2012-07-02', null, 'active'],
  ['emp_003', 'CGH-0003', 'Farah', 'Siddiqui', 'female', 'dep_er', 'des_cons', 'grd_m1', 'permanent', '2015-01-19', 'emp_002', 'active'],
  ['emp_004', 'CGH-0004', 'Meera', 'Iyer', 'female', 'dep_icu', 'des_ns', 'grd_n1', 'permanent', '2014-09-08', 'emp_002', 'active'],
  ['emp_005', 'CGH-0005', 'Joseph', 'Mathew', 'male', 'dep_ward', 'des_cn', 'grd_n1', 'permanent', '2017-03-27', 'emp_004', 'active'],
  ['emp_006', 'CGH-0006', 'Rahul', 'Kapoor', 'male', 'dep_fin', 'des_pay', 'grd_a1', 'permanent', '2018-06-04', null, 'active'],
  ['emp_007', 'CGH-0007', 'Sanjay', 'Gupta', 'male', 'dep_it', 'des_itm', 'grd_a1', 'permanent', '2019-02-11', null, 'active'],
  ['emp_008', 'CGH-0008', 'Priya', 'Nair', 'female', 'dep_icu', 'des_sn', 'grd_n2', 'permanent', '2020-08-17', 'emp_004', 'active'],
  ['emp_009', 'CGH-0009', 'Arjun', 'Reddy', 'male', 'dep_er', 'des_ro', 'grd_m2', 'permanent', '2021-05-03', 'emp_003', 'active'],
  ['emp_010', 'CGH-0010', 'Kavya', 'Sharma', 'female', 'dep_hr', 'des_hre', 'grd_a2', 'permanent', '2022-01-10', 'emp_001', 'active'],
  ['emp_011', 'CGH-0011', 'Lakshmi', 'Pillai', 'female', 'dep_icu', 'des_sn', 'grd_n2', 'permanent', '2021-11-22', 'emp_004', 'active'],
  ['emp_012', 'CGH-0012', 'Imran', 'Khan', 'male', 'dep_rad', 'des_radt', 'grd_t1', 'permanent', '2018-10-01', 'emp_002', 'active'],
  ['emp_013', 'CGH-0013', 'Deepa', 'Kulkarni', 'female', 'dep_lab', 'des_labt', 'grd_t1', 'permanent', '2019-07-15', 'emp_002', 'active'],
  ['emp_014', 'CGH-0014', 'Ravi', 'Shankar', 'male', 'dep_hk', 'des_hk', 'grd_s1', 'outsourced', '2023-02-06', null, 'active'],
  ['emp_015', 'CGH-0015', 'Sunita', 'Das', 'female', 'dep_icu', 'des_sn', 'grd_n2', 'contract', '2024-06-03', 'emp_004', 'probation'],
  ['emp_016', 'CGH-0016', 'Mohammed', 'Ali', 'male', 'dep_sec', 'des_sec', 'grd_s1', 'outsourced', '2022-09-12', null, 'active'],
  ['emp_017', 'CGH-0017', 'Neha', 'Joshi', 'female', 'dep_ward', 'des_sn', 'grd_n2', 'permanent', '2020-12-01', 'emp_005', 'active'],
  ['emp_018', 'CGH-0018', 'Karthik', 'Subramanian', 'male', 'dep_ot', 'des_cons', 'grd_m1', 'visiting_consultant', '2023-04-17', 'emp_002', 'active'],
  ['emp_019', 'CGH-0019', 'Aisha', 'Fernandes', 'female', 'dep_pha', 'des_phar', 'grd_t1', 'permanent', '2021-03-08', null, 'active'],
  ['emp_020', 'NWC-0020', 'Rekha', 'Bhat', 'female', 'dep_nicu', 'des_ns', 'grd_n1', 'permanent', '2016-08-22', null, 'active'],
  ['emp_021', 'NWC-0021', 'Pooja', 'Hegde', 'female', 'dep_nicu', 'des_sn', 'grd_n2', 'permanent', '2022-07-04', 'emp_020', 'active'],
  ['emp_022', 'CGH-0022', 'Suresh', 'Babu', 'male', 'dep_ward', 'des_sn', 'grd_n2', 'permanent', '2019-05-20', 'emp_005', 'notice'],
  ['emp_023', 'CGH-0023', 'Divya', 'Krishnan', 'female', 'dep_icu', 'des_sn', 'grd_n2', 'permanent', '2023-09-11', 'emp_004', 'active'],
  ['emp_024', 'CGH-0024', 'Nikhil', 'Verma', 'male', 'dep_er', 'des_ro', 'grd_m2', 'locum', '2025-01-06', 'emp_003', 'active'],
  ['emp_025', 'CGH-0025', 'Swathi', 'Gowda', 'female', 'dep_icu', 'des_sn', 'grd_n2', 'intern', '2026-07-01', 'emp_004', 'probation'],
  ['emp_026', 'WFC-0026', 'Harish', 'Patel', 'male', 'dep_opd', 'des_cons', 'grd_m1', 'permanent', '2020-02-03', null, 'active'],
  ['emp_027', 'CGH-0027', 'Fatima', 'Sheikh', 'female', 'dep_lab', 'des_labt', 'grd_t1', 'contract', '2024-11-18', 'emp_013', 'active'],
  ['emp_028', 'CGH-0028', 'Ganesh', 'Murthy', 'male', 'dep_hk', 'des_hk', 'grd_s1', 'outsourced', '2025-03-03', null, 'active'],
  ['emp_029', 'CGH-0029', 'Shalini', 'Raj', 'female', 'dep_ot', 'des_sn', 'grd_n2', 'permanent', '2018-01-29', 'emp_002', 'active'],
  ['emp_030', 'CGH-0030', 'Tarun', 'Malhotra', 'male', 'dep_icu', 'des_ro', 'grd_m2', 'permanent', '2022-10-10', 'emp_004', 'suspended'],
];

const dept = (id: string) => DEPARTMENTS.find((d) => d.id === id)!;
const desig = (id: string) => DESIGNATIONS.find((d) => d.id === id)!;
const grade = (id: string) => GRADES.find((g) => g.id === id)!;

export function seedEmployees() {
  return RAW.map(([id, code, first, last, gender, dep, des, grd, type, doj, manager, status], i) => {
    const d = dept(dep);
    const g = desig(des);
    const n = i + 1;
    return {
      id,
      employee_code: code,
      first_name: first,
      last_name: last,
      full_name: `${first} ${last}`,
      gender,
      dob: `19${80 + (n % 18)}-${String((n % 12) + 1).padStart(2, '0')}-${String((n % 27) + 1).padStart(2, '0')}`,
      blood_group: ['A+', 'B+', 'O+', 'AB+', 'O-', 'A-'][n % 6],
      marital_status: n % 3 === 0 ? 'single' : 'married',
      nationality: 'Indian',
      national_id_masked: `XXXX-XXXX-${String(1000 + n * 37).slice(-4)}`,
      photo_url: null,
      work_email: `${first.toLowerCase()}.${last.toLowerCase()}@cityhospital.example`,
      personal_email: `${first.toLowerCase()}${n}@mail.example`,
      phone: `+91 98${String(45000000 + n * 1371).slice(0, 8)}`,
      present_address: `${10 + n}, ${['Indiranagar', 'Koramangala', 'Jayanagar', 'HSR Layout', 'Malleshwaram'][n % 5]}, Bengaluru`,
      permanent_address: `${10 + n}, ${['Mysuru', 'Mangaluru', 'Kochi', 'Chennai', 'Hyderabad'][n % 5]}`,
      emergency_contact: { name: `${['Ramesh', 'Lata', 'Vijay', 'Anita', 'Prakash'][n % 5]} ${last}`, relation: ['spouse', 'parent', 'sibling'][n % 3], phone: `+91 97${String(31000000 + n * 997).slice(0, 8)}` },
      facility_id: d.facility_id,
      department_id: dep,
      designation_id: des,
      grade_id: grd,
      employment_type: type,
      staff_category: g.clinical ? 'clinical' : d.type === 'support' ? 'support' : 'non_clinical',
      cadre: g.cadre,
      date_of_joining: doj,
      probation_end_date: status === 'probation' ? '2027-01-15' : null,
      confirmation_date: status === 'probation' ? null : doj,
      notice_period_days: g.clinical ? 60 : 30,
      reporting_manager_id: manager,
      work_location: d.facility_id,
      status,
      lifecycle_state: status,
      clinical_access: g.clinical ? (status === 'pre_joining' ? 'pending_verification' : 'active') : 'not_applicable',
      grade_code: grade(grd).code,
      created_at: `${doj}T04:30:00Z`,
      updated_at: '2026-11-20T09:00:00Z',
    };
  });
}

export interface SeedUser {
  id: string;
  employee_id: string;
  username: string;
  email: string;
  password: string;
  roles: RoleCode[];
  status: 'active' | 'locked' | 'disabled';
  mfa_enabled: boolean;
  last_login_at: string | null;
}

/** Demo logins — one per role. Password for all: Demo@123 */
export const DEMO_USERS: SeedUser[] = [
  { id: 'usr_admin', employee_id: 'emp_007', username: 'admin', email: 'admin@cityhospital.example', password: 'Demo@123', roles: ['super_admin'], status: 'active', mfa_enabled: false, last_login_at: null },
  { id: 'usr_hr', employee_id: 'emp_001', username: 'hr', email: 'ananya.rao@cityhospital.example', password: 'Demo@123', roles: ['hr_manager'], status: 'active', mfa_enabled: false, last_login_at: null },
  { id: 'usr_hre', employee_id: 'emp_010', username: 'hrexec', email: 'kavya.sharma@cityhospital.example', password: 'Demo@123', roles: ['hr_executive'], status: 'active', mfa_enabled: false, last_login_at: null },
  { id: 'usr_pay', employee_id: 'emp_006', username: 'payroll', email: 'rahul.kapoor@cityhospital.example', password: 'Demo@123', roles: ['payroll_officer'], status: 'active', mfa_enabled: false, last_login_at: null },
  { id: 'usr_head', employee_id: 'emp_004', username: 'head', email: 'meera.iyer@cityhospital.example', password: 'Demo@123', roles: ['department_head', 'nurse'], status: 'active', mfa_enabled: false, last_login_at: null },
  { id: 'usr_doc', employee_id: 'emp_003', username: 'doctor', email: 'farah.siddiqui@cityhospital.example', password: 'Demo@123', roles: ['doctor'], status: 'active', mfa_enabled: false, last_login_at: null },
  { id: 'usr_nurse', employee_id: 'emp_008', username: 'nurse', email: 'priya.nair@cityhospital.example', password: 'Demo@123', roles: ['nurse'], status: 'active', mfa_enabled: false, last_login_at: null },
  { id: 'usr_tech', employee_id: 'emp_013', username: 'tech', email: 'deepa.kulkarni@cityhospital.example', password: 'Demo@123', roles: ['technician'], status: 'active', mfa_enabled: false, last_login_at: null },
  { id: 'usr_finance', employee_id: 'emp_002', username: 'finance', email: 'finance.approver@cityhospital.example', password: 'Demo@123', roles: ['finance_approver'], status: 'active', mfa_enabled: false, last_login_at: null },
  { id: 'usr_emp', employee_id: 'emp_014', username: 'staff', email: 'ravi.shankar@cityhospital.example', password: 'Demo@123', roles: ['employee'], status: 'active', mfa_enabled: false, last_login_at: null },
];
