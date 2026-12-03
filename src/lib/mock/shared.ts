/**
 * Shared mock services — the mock equivalents of the backend's reusable services
 * (Overview §31.15): current user/employee, data scope, audit log, notifications,
 * and the shared APPROVAL engine every module plugs into.
 *
 * Collection names used across modules (read freely, write only in the owning module):
 *   facilities, departments, designations, grades, employees, users       (core — org/seed)
 *   audit_log, notifications, approvals                                   (shared — this file)
 */
import { db, newId, nowIso } from './db';
import { DEMO_USERS, DEPARTMENTS, DESIGNATIONS, FACILITIES, GRADES, seedEmployees, type SeedUser } from './seed/org';
import { forbidden, MockError, type MockRequest } from './adapter';
import { permissionsFor, can, ROLE_DEFAULT_SCOPE, type RoleCode } from '@/auth/rbac';

export type Emp = ReturnType<typeof seedEmployees>[number];

/** Reference lists must never be empty (repairs demo data persisted before the seed was registered). */
function reseedIfEmpty<T>(rows: T[], seed: readonly unknown[]): T[] {
  if (!rows.length) rows.push(...(seed.map((s) => ({ ...(s as object) })) as T[]));
  return rows;
}

export const col = {
  facilities: () => db.collection('facilities', () => FACILITIES as any),
  departments: () => db.collection('departments', () => DEPARTMENTS as any),
  designations: () => reseedIfEmpty(db.collection('designations', () => DESIGNATIONS as any), DESIGNATIONS),
  grades: () => reseedIfEmpty(db.collection('grades', () => GRADES as any), GRADES),
  employees: () => db.collection<Emp>('employees', seedEmployees as any),
  users: () => db.collection<SeedUser>('users', () => DEMO_USERS.map((u) => ({ ...u }))),
  audit: () => db.collection<any>('audit_log', () => []),
  notifications: () => db.collection<any>('notifications', seedNotifications),
  approvals: () => db.collection<Approval>('approvals', () => []),
};

export function userById(id: string | null) {
  return id ? col.users().find((u) => u.id === id) : undefined;
}

export function ctx(req: MockRequest) {
  const user = userById(req.userId);
  if (!user) throw new MockError(401, 'unauthenticated', 'Session expired. Please sign in again.');
  // Role sent by the UI in X-Active-Role, accepted only if actually assigned.
  const role = (req.activeRole && user.roles.includes(req.activeRole as RoleCode) ? req.activeRole : user.roles[0]) as RoleCode;
  const perms = permissionsFor([role]);
  const employee = col.employees().find((e) => e.id === user.employee_id)!;
  return {
    user,
    role,
    employee,
    scope: ROLE_DEFAULT_SCOPE[role],
    can: (p: string | string[]) => can(perms, p),
    require(p: string | string[]) {
      if (!can(perms, p)) forbidden();
    },
  };
}

export type Ctx = ReturnType<typeof ctx>;

/** Row-level data-scope filter for employee-linked records. */
export function inScope(c: Ctx, emp: Pick<Emp, 'id' | 'department_id' | 'facility_id' | 'reporting_manager_id'> | undefined) {
  if (!emp) return false;
  switch (c.scope) {
    case 'all':
      return true;
    case 'facility':
      return emp.facility_id === c.employee.facility_id;
    case 'department':
      return emp.department_id === c.employee.department_id || emp.id === c.employee.id;
    case 'team':
      return emp.reporting_manager_id === c.employee.id || emp.id === c.employee.id;
    default:
      return emp.id === c.employee.id;
  }
}

export function empById(id?: string | null) {
  return id ? col.employees().find((e) => e.id === id) : undefined;
}

/** Light employee reference returned inside other records. */
export function empRef(id?: string | null) {
  const e = empById(id);
  if (!e) return null;
  const d = col.departments().find((x) => x.id === e.department_id);
  const g = col.designations().find((x) => x.id === e.designation_id);
  return { id: e.id, employee_code: e.employee_code, name: e.full_name, department: d?.name, designation: g?.name, photo_url: e.photo_url };
}

export function audit(c: Ctx | null, action: string, entity: string, entity_id: string, before?: unknown, after?: unknown) {
  db.insert('audit_log', {
    id: newId('aud'),
    actor_id: c?.user.id ?? 'system',
    actor_name: c?.employee.full_name ?? 'System',
    action,
    entity,
    entity_id,
    before: before ?? null,
    after: after ?? null,
    ip: '10.0.0.24',
    timestamp: nowIso(),
  });
}

/** In-app notification for the user linked to an employee. */
export function notify(employeeId: string | null | undefined, title: string, body?: string, link?: string) {
  if (!employeeId) return;
  const u = col.users().find((x) => x.employee_id === employeeId);
  if (!u) return;
  db.insert('notifications', { id: newId('ntf'), user_id: u.id, title, body, link, read: false, created_at: nowIso() });
}

export function notifyRole(role: RoleCode, title: string, body?: string, link?: string) {
  col.users()
    .filter((u) => u.roles.includes(role))
    .forEach((u) => db.insert('notifications', { id: newId('ntf'), user_id: u.id, title, body, link, read: false, created_at: nowIso() }));
}

function seedNotifications() {
  const t = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
  return [
    { id: 'ntf_1', user_id: 'usr_nurse', title: 'Roster published for next week', body: 'ICU roster for 07–13 Dec is now live.', link: '/me/roster', read: false, created_at: t(2) },
    { id: 'ntf_2', user_id: 'usr_nurse', title: 'Payslip available', body: 'Your November 2026 payslip is ready.', link: '/me/payslips', read: false, created_at: t(20) },
    { id: 'ntf_3', user_id: 'usr_hr', title: '3 credentials expiring in 30 days', body: 'Review the credential expiry report.', link: '/compliance/credentials', read: false, created_at: t(5) },
    { id: 'ntf_4', user_id: 'usr_head', title: 'Leave request awaiting approval', body: 'Priya Nair — Sick leave, 2 days', link: '/approvals', read: false, created_at: t(1) },
    { id: 'ntf_5', user_id: 'usr_pay', title: 'November payroll ready for review', body: '2 exceptions need attention.', link: '/payroll/runs', read: false, created_at: t(8) },
    { id: 'ntf_6', user_id: 'usr_admin', title: 'Kiosk ICU-ENTRY-02 offline', body: 'No heartbeat for 25 minutes.', link: '/attendance/devices', read: false, created_at: t(0.5) },
  ];
}

/* ------------------------------------------------------------------ */
/* Shared approval engine                                              */
/* ------------------------------------------------------------------ */

export interface Approval {
  id: string;
  entity_type: string; // e.g. leave_request, regularization, shift_swap, reimbursement, travel, requisition, change_request, separation
  entity_id: string;
  module: string;
  title: string;
  summary?: string;
  link?: string;
  requester_id: string;
  approver_id?: string | null;
  approver_role?: RoleCode | null;
  step_no: number;
  total_steps: number;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  decision_comment?: string;
  decided_by?: string;
  decided_at?: string;
  created_at: string;
  meta?: Record<string, unknown>;
}

type DecisionHandler = (approval: Approval, decision: 'approved' | 'rejected', comment: string | undefined, c: Ctx) => void;
const decisionHandlers: Record<string, DecisionHandler> = {};

/** Modules register what happens to their record when an approval is decided. */
export function onApprovalDecision(entity_type: string, handler: DecisionHandler) {
  decisionHandlers[entity_type] = handler;
}

export function createApproval(a: Omit<Approval, 'id' | 'status' | 'created_at' | 'step_no' | 'total_steps'> & { step_no?: number; total_steps?: number }) {
  const approval: Approval = { id: newId('apr'), status: 'pending', created_at: nowIso(), step_no: a.step_no ?? 1, total_steps: a.total_steps ?? 1, ...a };
  db.insert('approvals', approval);
  if (approval.approver_id) notify(approval.approver_id, `Approval needed: ${approval.title}`, approval.summary, '/approvals');
  else if (approval.approver_role) notifyRole(approval.approver_role, `Approval needed: ${approval.title}`, approval.summary, '/approvals');
  return approval;
}

export function cancelApprovalsFor(entity_type: string, entity_id: string) {
  col.approvals()
    .filter((a) => a.entity_type === entity_type && a.entity_id === entity_id && a.status === 'pending')
    .forEach((a) => (a.status = 'cancelled'));
}

export function canDecide(c: Ctx, a: Approval) {
  if (a.status !== 'pending') return false;
  if (a.requester_id === c.employee.id) return false; // no self-approval
  if (c.role === 'super_admin') return true;
  if (a.approver_id) return a.approver_id === c.employee.id;
  if (a.approver_role) return a.approver_role === c.role || (a.approver_role === 'hr_manager' && c.role === 'hr_executive');
  return false;
}

export function decideApproval(c: Ctx, id: string, decision: 'approved' | 'rejected', comment?: string) {
  const a = col.approvals().find((x) => x.id === id);
  if (!a) throw new MockError(404, 'not_found', 'Approval not found');
  if (a.status !== 'pending') throw new MockError(409, 'ALREADY_DECIDED', 'This request has already been decided.');
  if (a.requester_id === c.employee.id) throw new MockError(403, 'SELF_APPROVAL_FORBIDDEN', 'You cannot approve your own request.');
  if (!canDecide(c, a)) forbidden('You are not the approver for this request.');
  if (decision === 'rejected' && !comment) throw new MockError(422, 'validation_error', 'A reason is required to reject.');
  a.status = decision;
  a.decision_comment = comment;
  a.decided_by = c.employee.id;
  a.decided_at = nowIso();
  decisionHandlers[a.entity_type]?.(a, decision, comment, c);
  notify(a.requester_id, `${a.title} — ${decision}`, comment, a.link);
  audit(c, `approval.${decision}`, a.entity_type, a.entity_id);
  return a;
}

/**
 * Self-service login for a newly activated employee (Core HR S1 / Recruitment activation).
 * Idempotent: returns the existing account if the employee already has one.
 */
export function provisionLogin(emp: Pick<Emp, 'id' | 'employee_code' | 'work_email' | 'cadre'>) {
  const existing = col.users().find((u) => u.employee_id === emp.id);
  if (existing) return existing;
  const role: RoleCode = emp.cadre === 'doctor' ? 'doctor' : emp.cadre === 'nurse' ? 'nurse' : emp.cadre === 'technician' ? 'technician' : 'employee';
  const user: SeedUser = {
    id: newId('usr'),
    employee_id: emp.id,
    username: String(emp.employee_code ?? emp.id).toLowerCase(),
    email: emp.work_email,
    password: 'Welcome@123',
    roles: [role],
    status: 'active',
    mfa_enabled: false,
    last_login_at: null,
  };
  col.users().push(user);
  notify(emp.id, 'Welcome to the Hospital HRMS', `Your login is ${user.username}. Please change your temporary password on first sign-in.`, '/me/settings');
  return user;
}

/**
 * Employment-state change requested by another module (Separation workflow → Core HR record).
 * Core HR remains the owner of the employee record; this mirrors its lifecycle fields and history.
 */
export function setEmployeeLifecycle(c: Ctx, employeeId: string, state: 'on_notice' | 'separated', effectiveDate: string, reason: string) {
  const e: any = empById(employeeId);
  if (!e) return;
  const from = e.lifecycle_state;
  e.lifecycle_state = state;
  e.status = state === 'on_notice' ? 'notice' : 'exited';
  e.updated_at = nowIso();
  if (state === 'separated') {
    col.users()
      .filter((u) => u.employee_id === employeeId)
      .forEach((u) => (u.status = 'disabled'));
  }
  db.collection<any>('corehr_history').unshift({
    id: newId('his'),
    employee_id: employeeId,
    event_type: state === 'on_notice' ? 'resign' : 'exit_complete',
    from,
    to: state === 'on_notice' ? 'On notice' : 'Separated',
    effective_date: effectiveDate,
    reason,
    actor_name: c.employee.full_name,
    timestamp: nowIso(),
    status: 'applied',
  });
  audit(c, `employee.lifecycle.${state}`, 'employee', employeeId, { state: from }, { state });
}

/** Manager of an employee, falling back to department head. */
export function approverFor(employeeId: string): string | null {
  const e = empById(employeeId);
  if (!e) return null;
  if (e.reporting_manager_id) return e.reporting_manager_id;
  const d = col.departments().find((x) => x.id === e.department_id);
  return d?.head_id && d.head_id !== employeeId ? d.head_id : null;
}
