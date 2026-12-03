/**
 * Mock API handlers for module: admin (Company Administration).
 * Owns /admin/* and /director-contacts. Facilities / departments / designations / grades
 * are served by Core HR under /org/* — this module only adds setup/impact read models.
 */
import { mock, MockError, badRequest, conflict, forbidden, notFound, paginate, textMatch } from '@/lib/mock/adapter';
import { db, newId, nowIso } from '@/lib/mock/db';
import { audit, col, ctx, empRef, notify, type Ctx } from '@/lib/mock/shared';
import { ROLE_DEFAULT_SCOPE, ROLE_LABELS, ROLE_PERMISSIONS, permissionsFor, type RoleCode } from '@/auth/rbac';
import type { SeedUser } from '@/lib/mock/seed/org';
import type {
  AdminRole,
  AdminUser,
  CustomField,
  DirectorContact,
  DirectorField,
  FacilitySetup,
  Integration,
  MasterValue,
  Policy,
  PolicyScope,
  PolicyValue,
  RetentionRule,
  SettingsSection,
  SsoConfig,
  SystemSettings,
  Template,
  VisibilityTier,
  WorkflowDefinition,
  WorkflowStep,
  WorkflowVersion,
} from './types';
import { DIRECTOR_FIELDS } from './types';
import {
  CUSTOM_FIELD_ENTITIES,
  HOLIDAY_CALENDARS,
  LOCKED_THROUGH,
  MASTER_TYPES,
  seedCustomFields,
  seedCustomRoles,
  seedDirectors,
  seedFacilitySetup,
  seedIntegrations,
  seedMasterValues,
  seedPolicies,
  seedRetention,
  seedSettings,
  seedSso,
  seedTemplates,
  seedUserMeta,
  seedWorkflows,
  seedWorkflowVersions,
  type CustomRoleDoc,
  type UserMetaDoc,
} from './seed';
import { computeStatuses, definitionFor, POLICY_DEFINITIONS, resolvePolicy, SCOPE_PRECEDENCE } from './lib/policy';
import { validateWorkflow } from './lib/workflow';
import { extractMergeFields, MERGE_FIELDS, renderSample, TEMPLATE_EVENTS, unresolvedFields } from './lib/templates';
import { grantorHolds, permissionCatalogue } from './lib/permissions';

/* ------------------------------------------------------------------ */
/* Collections                                                         */
/* ------------------------------------------------------------------ */
const C = {
  masters: () => db.collection<MasterValue>('admin_master_values', seedMasterValues),
  facilitySetup: () => db.collection<FacilitySetup & { id: string }>('admin_facility_setup', seedFacilitySetup),
  policies: () => db.collection<Policy>('admin_policies', seedPolicies),
  workflows: () => db.collection<WorkflowDefinition>('admin_workflows', seedWorkflows),
  workflowVersions: () => db.collection<WorkflowVersion>('admin_workflow_versions', seedWorkflowVersions),
  templates: () => db.collection<Template>('admin_templates', seedTemplates),
  roles: () => db.collection<CustomRoleDoc>('admin_roles', seedCustomRoles),
  userMeta: () => db.collection<UserMetaDoc>('admin_users_meta', seedUserMeta),
  settings: () => db.collection<SystemSettings & { id: string }>('admin_settings', seedSettings),
  sso: () => db.collection<SsoConfig & { id: string; _secret_ref?: string }>('admin_sso', seedSso),
  integrations: () => db.collection<Integration & { _secret_ref?: string }>('admin_integrations', seedIntegrations),
  retention: () => db.collection<RetentionRule>('admin_retention', seedRetention),
  customFields: () => db.collection<CustomField>('admin_custom_fields', seedCustomFields),
  directors: () => db.collection<DirectorContact>('director_contacts', seedDirectors),
};

const today = () => new Date().toISOString().slice(0, 10);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function checkVersion(doc: { version: number }, body: any) {
  if (body?.version !== undefined && body.version !== null && Number(body.version) !== doc.version) {
    conflict('VERSION_CONFLICT', 'Someone else changed this record since you opened it. Reload to see the latest version.');
  }
}

function bump<T extends { version: number; updated_at?: string; updated_by?: string | null }>(doc: T, c: Ctx) {
  doc.version += 1;
  doc.updated_at = nowIso();
  doc.updated_by = c.employee.full_name;
}

function strip<T extends Record<string, any>>(doc: T): T {
  const out: Record<string, any> = {};
  Object.keys(doc).forEach((k) => {
    if (!k.startsWith('_')) out[k] = doc[k];
  });
  return out as T;
}

function activeStaff(filter: (e: any) => boolean) {
  const all = col.employees().filter(filter);
  return { total: all.length, active: all.filter((e) => !['exited', 'separated'].includes(e.status)).length };
}

/* ------------------------------------------------------------------ */
/* Facilities: setup completeness + impact                             */
/* ------------------------------------------------------------------ */
function setupFor(facilityId: string) {
  let s = C.facilitySetup().find((x) => x.facility_id === facilityId);
  if (!s) {
    s = { id: facilityId, facility_id: facilityId, calendar_ref: null, default_shift_template: null, working_hours: null, version: 1 };
    C.facilitySetup().push(s);
  }
  return s;
}

function setupStatus(f: any) {
  const s = setupFor(f.id);
  const cal = HOLIDAY_CALENDARS.find((h) => h.id === s.calendar_ref);
  const staff = activeStaff((e) => e.facility_id === f.id);
  const has_address = !!f.address?.trim();
  const has_geofence = !!(f.geofence && ((f.geofence.type === 'circle' && f.geofence.center && f.geofence.radius_m) || (f.geofence.type === 'polygon' && f.geofence.polygon?.length >= 3)));
  const has_calendar = !!cal;
  const has_policy = C.policies().some((p) => p.status !== 'inactive' && (p.scope === 'group' || (p.scope === 'facility' && p.scope_ref === f.id)));
  return {
    facility_id: f.id,
    has_address,
    has_geofence,
    has_calendar,
    has_policy,
    departments: col.departments().filter((d: any) => d.facility_id === f.id).length,
    active_staff: staff.active,
    calendar_ref: s.calendar_ref,
    calendar_name: cal?.name ?? null,
    default_shift_template: s.default_shift_template,
    complete: has_address && has_calendar && has_policy,
  };
}

/* ------------------------------------------------------------------ */
/* Users & roles helpers                                               */
/* ------------------------------------------------------------------ */
function metaFor(userId: string) {
  let m = C.userMeta().find((x) => x.id === userId);
  if (!m) {
    m = { id: userId, custom_role_ids: [], data_scope: null, facility_scope: [], password_reset_sent_at: null, created_at: nowIso(), last_login_at: null, version: 1 };
    C.userMeta().push(m);
  }
  return m;
}

function toAdminUser(u: SeedUser): AdminUser {
  const m = metaFor(u.id);
  const e = col.employees().find((x) => x.id === u.employee_id);
  const ref = empRef(u.employee_id);
  const customNames = m.custom_role_ids.map((id) => C.roles().find((r) => r.id === id)?.name).filter(Boolean) as string[];
  return {
    id: u.id,
    username: u.username,
    email: u.email,
    employee: ref ? { ...ref, facility_id: e?.facility_id, status: e?.status } : null,
    roles: u.roles,
    custom_role_ids: m.custom_role_ids,
    role_labels: [...u.roles.map((r) => ROLE_LABELS[r] ?? r), ...customNames],
    data_scope: m.data_scope ?? ROLE_DEFAULT_SCOPE[u.roles[0] ?? 'employee'],
    facility_scope: m.facility_scope,
    status: u.status,
    mfa_enabled: u.mfa_enabled,
    last_login_at: u.last_login_at ?? m.last_login_at,
    password_reset_sent_at: m.password_reset_sent_at,
    created_at: m.created_at,
    version: m.version,
  };
}

const SYSTEM_DESCRIPTIONS: Record<RoleCode, string> = {
  super_admin: 'Full platform access. Use sparingly — every action is audited.',
  hr_manager: 'HR operations across all facilities, approvals and audit view.',
  hr_executive: 'Day-to-day HR operations within assigned facility.',
  payroll_officer: 'Payroll processing, statutory, bank files and claims payout.',
  department_head: 'Approvals, roster and attendance for own department.',
  doctor: 'Self-service for medical staff.',
  nurse: 'Self-service for nursing staff.',
  technician: 'Self-service for technical staff.',
  employee: 'Standard self-service.',
  system_admin: 'IT administration: users, roles, SSO, devices and settings.',
  finance_approver: 'Checker for payroll runs: approve and lock.',
  compliance_officer: 'Credentialing, document verification, audit packs.',
  it_agent: 'Works the IT help-desk queue and monitors devices.',
  auditor: 'Read-only access for internal / external audit.',
};

function roleUserCount(id: string, system: boolean) {
  if (system) return col.users().filter((u) => u.roles.includes(id as RoleCode)).length;
  return C.userMeta().filter((m) => m.custom_role_ids.includes(id)).length;
}

function allRoles(): AdminRole[] {
  const system: AdminRole[] = (Object.keys(ROLE_LABELS) as RoleCode[]).map((code) => ({
    id: code,
    name: ROLE_LABELS[code],
    description: SYSTEM_DESCRIPTIONS[code],
    system: true,
    permissions: ROLE_PERMISSIONS[code],
    data_scope: ROLE_DEFAULT_SCOPE[code],
    facility_scope: [],
    active: true,
    user_count: roleUserCount(code, true),
    version: 1,
  }));
  const custom: AdminRole[] = C.roles().map((r) => ({ ...r, system: false, user_count: roleUserCount(r.id, false) }));
  return [...system, ...custom];
}

function grantorPerms(c: Ctx) {
  return permissionsFor([c.role]);
}

function assertGrantable(c: Ctx, permissions: string[]) {
  const g = grantorPerms(c);
  const missing = permissions.filter((p) => !grantorHolds(g, p));
  if (missing.length) {
    throw new MockError(403, 'PERMISSION_EXCEEDS_GRANTOR', `You cannot grant permissions you do not hold: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''}`);
  }
}

/* ------------------------------------------------------------------ */
/* Directors visibility                                                */
/* ------------------------------------------------------------------ */
const LEADERSHIP: RoleCode[] = ['super_admin', 'hr_manager', 'hr_executive', 'payroll_officer', 'department_head'];
const TIER_RANK: Record<VisibilityTier, number> = { all: 0, leadership: 1, admin: 2 };

function viewerTier(c: Ctx): VisibilityTier {
  if (c.can('admin.directors.manage')) return 'admin';
  if (LEADERSHIP.includes(c.role)) return 'leadership';
  return 'all';
}

function redactDirector(d: DirectorContact, tier: VisibilityTier): DirectorContact {
  const out = { ...d, hidden_fields: [] as DirectorField[] };
  DIRECTOR_FIELDS.forEach((f) => {
    if (TIER_RANK[d.field_visibility[f] ?? 'admin'] > TIER_RANK[tier]) {
      (out as any)[f] = null;
      out.hidden_fields.push(f);
    }
  });
  if (tier !== 'admin') {
    // field_visibility is admin metadata
    out.field_visibility = {} as DirectorContact['field_visibility'];
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Policies helpers                                                    */
/* ------------------------------------------------------------------ */
function scopeLabel(scope: PolicyScope, ref: string | null) {
  if (scope === 'group') return 'Group default';
  if (scope === 'facility') return `Facility · ${col.facilities().find((f: any) => f.id === ref)?.name ?? ref}`;
  if (scope === 'department') return `Department · ${col.departments().find((d: any) => d.id === ref)?.name ?? ref}`;
  const g = col.grades().find((x: any) => x.id === ref);
  return `Grade · ${g ? `${g.code} ${g.name}` : ref}`;
}

function validatePolicyValue(key: string, scope: PolicyScope, value: PolicyValue) {
  const def = definitionFor(key)!;
  const fe: Record<string, string> = {};
  def.fields.forEach((f) => {
    const v = value[f.name];
    if (v === undefined || v === '' || v === null) {
      if (scope === 'group') fe[f.name] = 'Required for the group default';
      return;
    }
    if (f.type === 'number' || f.type === 'decimal') {
      const n = Number(v);
      if (Number.isNaN(n)) fe[f.name] = 'Must be a number';
      else if (f.min !== undefined && n < f.min) fe[f.name] = `Minimum ${f.min}`;
      else if (f.max !== undefined && n > f.max) fe[f.name] = `Maximum ${f.max}`;
      else if (n < 0) fe[f.name] = 'Cannot be negative';
    }
  });
  const known = new Set(def.fields.map((f) => f.name));
  Object.keys(value).forEach((k) => {
    if (!known.has(k)) delete value[k];
  });
  if (Object.keys(fe).length) badRequest('Some values are invalid.', fe);
  if (scope !== 'group' && !Object.keys(value).length) badRequest('An override must set at least one value.');
}

/* ------------------------------------------------------------------ */
/* Register                                                            */
/* ------------------------------------------------------------------ */
export function registerMock() {
  /* ================= Summary ================= */
  mock.get('/admin/summary', (req) => {
    const c = ctx(req);
    if (!c.can(['admin.facilities.manage', 'admin.master.manage', 'admin.policies.manage', 'admin.workflows.manage', 'admin.templates.manage', 'admin.users.manage', 'admin.roles.manage', 'admin.settings.manage', 'admin.integrations.manage', 'admin.customfields.manage', 'admin.directors.manage', 'audit.view'])) forbidden();
    const facilities = col.facilities();
    const policies = computeStatuses(C.policies(), today());
    const users = col.users();
    return {
      facilities: facilities.length,
      facilities_incomplete: facilities.filter((f: any) => !setupStatus(f).complete).length,
      departments: col.departments().length,
      master_types: MASTER_TYPES.length,
      master_values: C.masters().length,
      policies: policies.filter((p) => p.status === 'active').length,
      policies_scheduled: policies.filter((p) => p.status === 'scheduled').length,
      workflows: C.workflows().length,
      workflows_draft: C.workflows().filter((w) => w.has_unpublished_changes).length,
      templates: C.templates().length,
      templates_draft: C.templates().filter((t) => t.status === 'draft').length,
      users: users.length,
      users_locked: users.filter((u) => u.status !== 'active').length,
      users_mfa: users.filter((u) => u.mfa_enabled).length,
      roles: allRoles().length,
      custom_roles: C.roles().length,
      custom_fields: C.customFields().filter((f) => f.active).length,
      directors: C.directors().filter((d) => d.active).length,
      integrations: C.integrations().length,
      integrations_unhealthy: C.integrations().filter((i) => i.status === 'degraded' || i.status === 'failing').length,
      retention_rules: C.retention().length,
    };
  });

  mock.get('/admin/impact/:entity/:id', (req) => {
    const c = ctx(req);
    c.require(['admin.facilities.manage', 'admin.master.manage']);
    const { entity, id } = req.params as { entity: string; id: string };
    const field = { facility: 'facility_id', department: 'department_id', designation: 'designation_id', grade: 'grade_id' }[entity];
    if (!field) notFound('Entity type');
    const staff = activeStaff((e) => e[field] === id);
    const departments = entity === 'facility' ? col.departments().filter((d: any) => d.facility_id === id && d.status !== 'inactive').length : undefined;
    const child_departments = entity === 'department' ? col.departments().filter((d: any) => d.parent_department_id === id && d.status !== 'inactive').length : undefined;
    const blocking = entity === 'facility' && staff.active > 0;
    const message = blocking
      ? `${staff.active} active staff are assigned to this facility. Transfer or separate them before deactivating.`
      : staff.active > 0
        ? `${staff.active} active staff reference this ${entity}. They keep it on their record, but it can no longer be selected for new assignments.`
        : `No active staff reference this ${entity}.`;
    return { entity, id, active_staff: staff.active, total_staff: staff.total, departments, child_departments, blocking, message };
  });

  /* ================= Facility setup (admin read model) ================= */
  mock.get('/admin/holiday-calendars', (req) => {
    ctx(req);
    return HOLIDAY_CALENDARS;
  });

  mock.get('/admin/facilities/setup-status', (req) => {
    const c = ctx(req);
    c.require('admin.facilities.manage');
    return col.facilities().map((f: any) => setupStatus(f));
  });

  mock.get('/admin/facilities/:id/setup', (req) => {
    const c = ctx(req);
    c.require('admin.facilities.manage');
    if (!col.facilities().some((f: any) => f.id === req.params.id)) notFound('Facility');
    return setupFor(req.params.id!);
  });

  mock.put('/admin/facilities/:id/setup', (req) => {
    const c = ctx(req);
    c.require('admin.facilities.manage');
    if (!col.facilities().some((f: any) => f.id === req.params.id)) notFound('Facility');
    const s = setupFor(req.params.id!);
    checkVersion(s, req.body);
    if (req.body?.calendar_ref && !HOLIDAY_CALENDARS.some((h) => h.id === req.body.calendar_ref)) badRequest('Unknown holiday calendar', { calendar_ref: 'Not found' });
    const before = clone(s);
    s.calendar_ref = req.body?.calendar_ref ?? null;
    s.default_shift_template = req.body?.default_shift_template ?? null;
    s.working_hours = req.body?.working_hours ?? null;
    s.version += 1;
    audit(c, 'facility.setup.updated', 'facility', s.facility_id, before, clone(s));
    return s;
  });

  /* ================= Master data (§31.11) ================= */
  // Spec 07 says /admin/master/{type}; overview §31.11 says /admin/masters/{type}. Both are served.
  (['/admin/masters', '/admin/master'] as const).forEach((base) => {
    mock.get(base, (req) => {
      const c = ctx(req);
      c.require(['admin.master.manage', 'master.view']);
      return MASTER_TYPES.map((t) => {
        const vals = C.masters().filter((v) => v.type === t.type);
        return { ...t, count: vals.length, active_count: vals.filter((v) => v.active).length };
      });
    });

    mock.get(`${base}/:type`, (req) => {
      const c = ctx(req);
      c.require(['admin.master.manage', 'master.view']);
      const t = MASTER_TYPES.find((x) => x.type === req.params.type);
      if (!t) notFound('Master type');
      let items = C.masters().filter((v) => v.type === t.type && textMatch(req.query.q, v.code, v.label, v.description));
      if (req.query.active === 'true') items = items.filter((v) => v.active);
      if (req.query.active === 'false') items = items.filter((v) => !v.active);
      items = [...items].sort((a, b) => a.sort_order - b.sort_order || a.label.localeCompare(b.label));
      return paginate(items, { page_size: '200', ...req.query });
    });

    mock.post(`${base}/:type`, (req) => {
      const c = ctx(req);
      c.require('admin.master.manage');
      const t = MASTER_TYPES.find((x) => x.type === req.params.type);
      if (!t) notFound('Master type');
      const b = req.body ?? {};
      const code = String(b.code ?? '').trim().toUpperCase();
      const label = String(b.label ?? '').trim();
      const fe: Record<string, string> = {};
      if (!/^[A-Z0-9][A-Z0-9_-]{0,23}$/.test(code)) fe.code = 'Use 1–24 letters, digits, - or _';
      if (!label) fe.label = 'Required';
      if (!b.effective_from) fe.effective_from = 'Required';
      if (b.effective_to && b.effective_from && b.effective_to < b.effective_from) fe.effective_to = 'Must be on or after the effective-from date';
      if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
      if (C.masters().some((v) => v.type === t.type && v.code.toUpperCase() === code)) throw new MockError(409, 'DUPLICATE_CODE', `Code ${code} already exists in ${t.label}.`, { code: 'Already in use' });
      const doc: MasterValue = {
        id: newId('mv'),
        type: t.type,
        code,
        label,
        description: b.description || null,
        active: b.active ?? true,
        sort_order: Number(b.sort_order ?? 100),
        effective_from: b.effective_from,
        effective_to: b.effective_to || null,
        attributes: b.attributes ?? {},
        in_use_count: 0,
        created_at: nowIso(),
        version: 1,
        updated_at: nowIso(),
        updated_by: c.employee.full_name,
      };
      C.masters().push(doc);
      audit(c, 'master.created', 'master_value', doc.id, null, doc);
      return doc;
    });

    mock.patch(`${base}/:type/:id`, (req) => {
      const c = ctx(req);
      c.require('admin.master.manage');
      const v = C.masters().find((x) => x.id === req.params.id && x.type === req.params.type);
      if (!v) notFound('Master value');
      checkVersion(v, req.body);
      const b = req.body ?? {};
      const before = clone(v);
      if (b.code !== undefined) {
        const code = String(b.code).trim().toUpperCase();
        if (code !== v.code) {
          if (v.in_use_count > 0) throw new MockError(409, 'REFERENCED_CANNOT_CHANGE_CODE', 'This value is referenced by existing records; its code cannot change. Deactivate it and add a new value instead.');
          if (C.masters().some((x) => x.type === v.type && x.id !== v.id && x.code.toUpperCase() === code)) throw new MockError(409, 'DUPLICATE_CODE', `Code ${code} already exists.`, { code: 'Already in use' });
          v.code = code;
        }
      }
      if (b.label !== undefined) {
        if (!String(b.label).trim()) badRequest('Label is required', { label: 'Required' });
        v.label = String(b.label).trim();
      }
      if (b.description !== undefined) v.description = b.description || null;
      if (b.sort_order !== undefined) v.sort_order = Number(b.sort_order);
      if (b.effective_from !== undefined) v.effective_from = b.effective_from;
      if (b.effective_to !== undefined) v.effective_to = b.effective_to || null;
      if (v.effective_to && v.effective_to < v.effective_from) badRequest('Effective-to must be on or after effective-from', { effective_to: 'Invalid range' });
      if (b.attributes !== undefined) v.attributes = b.attributes;
      if (b.active !== undefined) v.active = !!b.active;
      bump(v, c);
      audit(c, b.active === false && before.active ? 'master.deactivated' : 'master.updated', 'master_value', v.id, before, clone(v));
      return v;
    });

    mock.delete(`${base}/:type/:id`, (req) => {
      const c = ctx(req);
      c.require('admin.master.manage');
      const v = C.masters().find((x) => x.id === req.params.id && x.type === req.params.type);
      if (!v) notFound('Master value');
      if (v.in_use_count > 0) throw new MockError(409, 'REFERENCED_CANNOT_DELETE', `${v.label} is referenced by ${v.in_use_count} record(s) and cannot be deleted. Deactivate it instead.`);
      db.remove('admin_master_values', v.id);
      audit(c, 'master.deleted', 'master_value', v.id, v, null);
      return { ok: true };
    });
  });

  /* ================= Policies ================= */
  mock.get('/admin/policies/meta', (req) => {
    const c = ctx(req);
    c.require('admin.policies.manage');
    return { definitions: POLICY_DEFINITIONS, locked_through: LOCKED_THROUGH, precedence: SCOPE_PRECEDENCE };
  });

  mock.get('/admin/policies/resolve', (req) => {
    const c = ctx(req);
    c.require('admin.policies.manage');
    const q = req.query;
    if (!q.key || !definitionFor(q.key)) badRequest('Unknown policy key', { key: 'Required' });
    let facility_id = q.facility_id || null;
    let department_id = q.department_id || null;
    let grade_id = q.grade_id || null;
    let employeeName: string | null = null;
    if (q.employee_id) {
      const e = col.employees().find((x) => x.id === q.employee_id);
      if (!e) notFound('Employee');
      facility_id = e.facility_id;
      department_id = e.department_id;
      grade_id = e.grade_id;
      employeeName = `${e.full_name} (${e.employee_code})`;
    }
    const as_of = q.as_of || today();
    const policies = computeStatuses(C.policies(), today());
    const r = resolvePolicy(policies, q.key, { facility_id, department_id, grade_id, as_of });
    return {
      ...r,
      context: {
        facility: facility_id ? col.facilities().find((f: any) => f.id === facility_id)?.name : null,
        department: department_id ? col.departments().find((d: any) => d.id === department_id)?.name : null,
        grade: grade_id ? col.grades().find((g: any) => g.id === grade_id)?.code : null,
        employee: employeeName,
      },
    };
  });

  mock.get('/admin/policies', (req) => {
    const c = ctx(req);
    c.require('admin.policies.manage');
    let items = computeStatuses(C.policies(), today());
    if (req.query.area) items = items.filter((p) => p.area === req.query.area);
    if (req.query.key) items = items.filter((p) => p.key === req.query.key);
    if (req.query.scope) items = items.filter((p) => p.scope === req.query.scope);
    const rank = (s: PolicyScope) => SCOPE_PRECEDENCE.indexOf(s);
    items = [...items].sort((a, b) => a.key.localeCompare(b.key) || rank(a.scope) - rank(b.scope) || a.scope_label.localeCompare(b.scope_label) || (a.effective_from < b.effective_from ? 1 : -1));
    return items;
  });

  mock.post('/admin/policies', (req) => {
    const c = ctx(req);
    c.require('admin.policies.manage');
    const b = req.body ?? {};
    const def = definitionFor(b.key);
    if (!def) badRequest('Unknown policy key', { key: 'Required' });
    const scope = b.scope as PolicyScope;
    if (!def.overridable_at.includes(scope)) badRequest(`${def.label} cannot be overridden at ${scope} level.`, { scope: 'Not allowed for this policy' });
    const scope_ref: string | null = scope === 'group' ? null : b.scope_ref || null;
    if (scope !== 'group') {
      const exists =
        scope === 'facility' ? col.facilities().some((f: any) => f.id === scope_ref) : scope === 'department' ? col.departments().some((d: any) => d.id === scope_ref) : col.grades().some((g: any) => g.id === scope_ref);
      if (!exists) badRequest('The selected scope does not exist.', { scope_ref: 'Choose a valid value' });
    }
    if (!b.effective_from) badRequest('Effective date is required', { effective_from: 'Required' });
    if (b.effective_from <= LOCKED_THROUGH) throw new MockError(422, 'EFFECTIVE_DATE_LOCKED', `Effective date cannot be on or before ${LOCKED_THROUGH} — that period is locked (payroll processed). Choose a later date.`, { effective_from: `Must be after ${LOCKED_THROUGH}` });
    const value: PolicyValue = { ...(b.value ?? {}) };
    validatePolicyValue(def.key, scope, value);
    const same = C.policies().filter((p) => p.key === def.key && p.scope === scope && (p.scope_ref ?? null) === scope_ref);
    const latestVersion = same.reduce((m, p) => Math.max(m, p.version), 0);
    if (b.base_version !== undefined && b.base_version !== null && Number(b.base_version) !== latestVersion) conflict('VERSION_CONFLICT', 'A newer version of this policy was saved by someone else. Reload before creating another version.');
    if (same.some((p) => p.status !== 'inactive' && p.effective_from === b.effective_from)) conflict('DUPLICATE_POLICY', 'A version for this scope already takes effect on that date. Edit it or choose another date.');
    const doc: Policy = {
      id: newId('pol'),
      key: def.key,
      area: def.area,
      scope,
      scope_ref,
      scope_label: scopeLabel(scope, scope_ref),
      value,
      effective_from: b.effective_from,
      status: 'scheduled',
      notes: b.notes || null,
      version: latestVersion + 1,
      created_at: nowIso(),
      created_by_name: c.employee.full_name,
      updated_at: nowIso(),
    };
    C.policies().push(doc);
    computeStatuses(C.policies(), today());
    audit(c, 'policy.version_created', 'policy', doc.id, null, doc);
    return doc;
  });

  mock.patch('/admin/policies/:id', (req) => {
    const c = ctx(req);
    c.require('admin.policies.manage');
    const p = C.policies().find((x) => x.id === req.params.id);
    if (!p) notFound('Policy');
    checkVersion(p, req.body);
    // `version` is the policy's number in its scope chain; edits use updated_at as the concurrency token.
    if (req.body?.updated_at && p.updated_at && req.body.updated_at !== p.updated_at) conflict('VERSION_CONFLICT', 'Someone else changed this policy version since you opened it. Reload to see the latest.');
    computeStatuses(C.policies(), today());
    const b = req.body ?? {};
    const before = clone(p);
    if (b.status === 'inactive') {
      if (p.scope === 'group' && p.status === 'active') throw new MockError(422, 'GROUP_DEFAULT_REQUIRED', 'The group default in force cannot be withdrawn. Create a new version instead.');
      p.status = 'inactive';
      p.updated_at = nowIso();
      p.updated_by = c.employee.full_name;
      audit(c, 'policy.withdrawn', 'policy', p.id, before, clone(p));
      computeStatuses(C.policies(), today());
      return p;
    }
    if (p.status !== 'scheduled') throw new MockError(422, 'EFFECTIVE_DATE_LOCKED', 'Only future (scheduled) versions can be edited. Create a new version to change a policy in force — history is never rewritten.');
    if (b.effective_from !== undefined) {
      if (b.effective_from <= LOCKED_THROUGH) throw new MockError(422, 'EFFECTIVE_DATE_LOCKED', `Effective date must be after ${LOCKED_THROUGH} (locked period).`, { effective_from: `Must be after ${LOCKED_THROUGH}` });
      if (C.policies().some((x) => x.id !== p.id && x.key === p.key && x.scope === p.scope && x.scope_ref === p.scope_ref && x.status !== 'inactive' && x.effective_from === b.effective_from)) conflict('DUPLICATE_POLICY', 'Another version already takes effect on that date.');
      p.effective_from = b.effective_from;
    }
    if (b.value !== undefined) {
      const value: PolicyValue = { ...b.value };
      validatePolicyValue(p.key, p.scope, value);
      p.value = value;
    }
    if (b.notes !== undefined) p.notes = b.notes || null;
    p.updated_at = nowIso();
    p.updated_by = c.employee.full_name;
    // Policy `version` is the version number in its scope chain; concurrency uses updated_at implicitly here.
    computeStatuses(C.policies(), today());
    audit(c, 'policy.updated', 'policy', p.id, before, clone(p));
    return p;
  });

  /* ================= Workflows ================= */
  const wfIssuesToError = (issues: { step_id?: string; message: string }[]) => {
    const fe: Record<string, string> = {};
    issues.forEach((i, idx) => (fe[i.step_id ? `${i.step_id}#${idx}` : `_${idx}`] = i.message));
    throw new MockError(422, 'INVALID_WORKFLOW', issues[0]!.message + (issues.length > 1 ? ` (+${issues.length - 1} more)` : ''), fe);
  };

  const enrichSteps = (steps: WorkflowStep[]): WorkflowStep[] =>
    steps.map((s) => ({
      ...s,
      approvers: s.approvers.map((a) => (a.type === 'specific_user' ? { ...a, user_name: empRef(a.user_id)?.name ?? a.user_name ?? null } : { ...a, user_id: null, user_name: null })),
    }));

  mock.get('/admin/workflows', (req) => {
    const c = ctx(req);
    c.require('admin.workflows.manage');
    let items = C.workflows().filter((w) => textMatch(req.query.q, w.name, w.key, w.applies_to));
    if (req.query.active === 'true') items = items.filter((w) => w.active);
    return items;
  });

  mock.post('/admin/workflows/validate', (req) => {
    const c = ctx(req);
    c.require('admin.workflows.manage');
    const issues = validateWorkflow(req.body?.steps ?? []);
    return { valid: issues.length === 0, issues };
  });

  mock.post('/admin/workflows', (req) => {
    const c = ctx(req);
    c.require('admin.workflows.manage');
    const b = req.body ?? {};
    const key = String(b.key ?? '').trim().toLowerCase();
    const fe: Record<string, string> = {};
    if (!/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/.test(key)) fe.key = 'Use dotted lower-case, e.g. training.nomination';
    if (!String(b.name ?? '').trim()) fe.name = 'Required';
    if (!String(b.applies_to ?? '').trim()) fe.applies_to = 'Required';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
    if (C.workflows().some((w) => w.key === key)) throw new MockError(409, 'DUPLICATE_CODE', `A workflow with key ${key} already exists.`, { key: 'Already in use' });
    const doc: WorkflowDefinition = {
      id: newId('wf'),
      key,
      name: String(b.name).trim(),
      applies_to: String(b.applies_to).trim(),
      description: b.description || null,
      condition_fields: Array.isArray(b.condition_fields) ? b.condition_fields : [{ field: 'amount', label: 'Amount' }],
      steps: [{ id: 's1', name: 'Reporting manager', approvers: [{ type: 'manager' }], mode: 'any', condition: null, escalation: null, next: 'END', action: 'none' }],
      published_version: null,
      published_at: null,
      has_unpublished_changes: true,
      active: true,
      in_flight: 0,
      version: 1,
      updated_at: nowIso(),
      updated_by: c.employee.full_name,
    };
    C.workflows().push(doc);
    audit(c, 'workflow.created', 'workflow', doc.id, null, doc);
    return doc;
  });

  mock.get('/admin/workflows/:id', (req) => {
    const c = ctx(req);
    c.require('admin.workflows.manage');
    const w = C.workflows().find((x) => x.id === req.params.id);
    if (!w) notFound('Workflow');
    return w;
  });

  mock.get('/admin/workflows/:id/versions', (req) => {
    const c = ctx(req);
    c.require('admin.workflows.manage');
    return C.workflowVersions()
      .filter((v) => v.workflow_id === req.params.id)
      .sort((a, b) => b.version - a.version);
  });

  mock.patch('/admin/workflows/:id', (req) => {
    const c = ctx(req);
    c.require('admin.workflows.manage');
    const w = C.workflows().find((x) => x.id === req.params.id);
    if (!w) notFound('Workflow');
    checkVersion(w, req.body);
    const b = req.body ?? {};
    const before = clone(w);
    if (b.steps !== undefined) {
      const issues = validateWorkflow(b.steps);
      if (issues.length) wfIssuesToError(issues);
      w.steps = enrichSteps(b.steps);
      w.has_unpublished_changes = true;
    }
    if (b.name !== undefined) w.name = String(b.name).trim() || w.name;
    if (b.description !== undefined) w.description = b.description || null;
    if (b.condition_fields !== undefined) w.condition_fields = b.condition_fields;
    if (b.active !== undefined) w.active = !!b.active;
    bump(w, c);
    audit(c, b.active === false && before.active ? 'workflow.deactivated' : 'workflow.draft_saved', 'workflow', w.id, before, clone(w));
    return w;
  });

  mock.post('/admin/workflows/:id/publish', (req) => {
    const c = ctx(req);
    c.require('admin.workflows.manage');
    const w = C.workflows().find((x) => x.id === req.params.id);
    if (!w) notFound('Workflow');
    checkVersion(w, req.body);
    const issues = validateWorkflow(w.steps);
    if (issues.length) wfIssuesToError(issues);
    const before = clone(w);
    const version = (w.published_version ?? 0) + 1;
    const v: WorkflowVersion = { id: newId('wfv'), workflow_id: w.id, version, steps: clone(w.steps), notes: req.body?.notes || null, published_at: nowIso(), published_by_name: c.employee.full_name };
    db.insert('admin_workflow_versions', v);
    w.published_version = version;
    w.published_at = v.published_at;
    w.has_unpublished_changes = false;
    bump(w, c);
    audit(c, 'workflow.published', 'workflow', w.id, before, clone(w));
    return w;
  });

  mock.post('/admin/workflows/:id/restore', (req) => {
    const c = ctx(req);
    c.require('admin.workflows.manage');
    const w = C.workflows().find((x) => x.id === req.params.id);
    if (!w) notFound('Workflow');
    checkVersion(w, req.body);
    const v = C.workflowVersions().find((x) => x.workflow_id === w.id && x.version === Number(req.body?.restore_version));
    if (!v) notFound('Workflow version');
    const before = clone(w);
    w.steps = clone(v.steps);
    w.has_unpublished_changes = true;
    bump(w, c);
    audit(c, 'workflow.version_restored', 'workflow', w.id, before, clone(w));
    return w;
  });

  /* ================= Templates ================= */
  mock.get('/admin/templates/merge-fields', (req) => {
    ctx(req).require('admin.templates.manage');
    return { fields: MERGE_FIELDS, events: TEMPLATE_EVENTS };
  });

  mock.get('/admin/templates', (req) => {
    const c = ctx(req);
    c.require('admin.templates.manage');
    let items = C.templates().filter((t) => textMatch(req.query.q, t.name, t.event, t.subject, t.doc_type));
    if (req.query.kind) items = items.filter((t) => t.kind === req.query.kind);
    if (req.query.channel) items = items.filter((t) => t.channel === req.query.channel);
    if (req.query.status) items = items.filter((t) => t.status === req.query.status);
    if (req.query.locale) items = items.filter((t) => t.locale === req.query.locale);
    return paginate(items, { page_size: '100', ...req.query });
  });

  mock.get('/admin/templates/:id', (req) => {
    ctx(req).require('admin.templates.manage');
    const t = C.templates().find((x) => x.id === req.params.id);
    if (!t) notFound('Template');
    return t;
  });

  const validateTemplateBody = (t: Partial<Template>) => {
    const fe: Record<string, string> = {};
    if (!String(t.name ?? '').trim()) fe.name = 'Required';
    if (!String(t.body ?? '').trim()) fe.body = 'Required';
    if (t.kind === 'notification' && !t.event) fe.event = 'Required';
    if (t.kind === 'notification' && !t.channel) fe.channel = 'Required';
    if (t.kind === 'document' && !t.doc_type) fe.doc_type = 'Required';
    if (t.kind === 'notification' && t.channel === 'email' && !String(t.subject ?? '').trim()) fe.subject = 'Email needs a subject';
    if (t.channel === 'sms' && (t.body ?? '').length > 480) fe.body = 'SMS body is limited to 480 characters (3 segments)';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
  };

  mock.post('/admin/templates', (req) => {
    const c = ctx(req);
    c.require('admin.templates.manage');
    const b = req.body ?? {};
    const doc: Template = {
      id: newId('tpl'),
      kind: b.kind === 'document' ? 'document' : 'notification',
      name: String(b.name ?? '').trim(),
      event: b.kind === 'document' ? null : b.event ?? null,
      doc_type: b.kind === 'document' ? b.doc_type ?? null : null,
      channel: b.kind === 'document' ? null : b.channel ?? null,
      locale: b.locale || 'en-IN',
      subject: b.subject ?? null,
      body: b.body ?? '',
      merge_fields: extractMergeFields(b.subject, b.body),
      status: 'draft',
      version: 1,
      updated_at: nowIso(),
      updated_by: c.employee.full_name,
    };
    validateTemplateBody(doc);
    C.templates().push(doc);
    audit(c, 'template.created', 'template', doc.id, null, doc);
    return doc;
  });

  mock.patch('/admin/templates/:id', (req) => {
    const c = ctx(req);
    c.require('admin.templates.manage');
    const t = C.templates().find((x) => x.id === req.params.id);
    if (!t) notFound('Template');
    checkVersion(t, req.body);
    const b = req.body ?? {};
    const before = clone(t);
    (['name', 'subject', 'body', 'locale', 'event', 'channel', 'doc_type'] as const).forEach((k) => {
      if (b[k] !== undefined) (t as any)[k] = b[k];
    });
    if (b.status === 'inactive' || b.status === 'draft') t.status = b.status;
    validateTemplateBody(t);
    t.merge_fields = extractMergeFields(t.subject, t.body);
    if (t.status === 'active') {
      const bad = unresolvedFields(t.subject, t.body);
      if (bad.length) throw new MockError(422, 'UNRESOLVED_MERGE_FIELD', `This template is active, so unknown merge fields are not allowed: ${bad.join(', ')}.`, { body: `Unknown: ${bad.join(', ')}` });
    }
    bump(t, c);
    audit(c, 'template.updated', 'template', t.id, before, clone(t));
    return t;
  });

  mock.post('/admin/templates/:id/activate', (req) => {
    const c = ctx(req);
    c.require('admin.templates.manage');
    const t = C.templates().find((x) => x.id === req.params.id);
    if (!t) notFound('Template');
    checkVersion(t, req.body);
    const bad = unresolvedFields(t.subject, t.body);
    if (bad.length) throw new MockError(422, 'UNRESOLVED_MERGE_FIELD', `Cannot activate: unknown merge field(s) ${bad.map((b) => `{{${b}}}`).join(', ')}. Fix or remove them first.`, { body: `Unknown: ${bad.join(', ')}` });
    const before = clone(t);
    // One active template per event × channel × locale (or doc type × locale).
    C.templates()
      .filter((x) => x.id !== t.id && x.status === 'active' && x.kind === t.kind && x.locale === t.locale && (t.kind === 'notification' ? x.event === t.event && x.channel === t.channel : x.doc_type === t.doc_type))
      .forEach((x) => {
        x.status = 'inactive';
        bump(x, c);
        audit(c, 'template.superseded', 'template', x.id, { status: 'active' }, { status: 'inactive', superseded_by: t.id });
      });
    t.status = 'active';
    bump(t, c);
    audit(c, 'template.activated', 'template', t.id, before, clone(t));
    return t;
  });

  mock.post('/admin/templates/:id/test-send', (req) => {
    const c = ctx(req);
    c.require('admin.templates.manage');
    const t = C.templates().find((x) => x.id === req.params.id);
    if (!t) notFound('Template');
    notify(c.employee.id, `[Test] ${renderSample(t.subject) || t.name}`, renderSample(t.body).slice(0, 240), '/admin/templates');
    return { ok: true, message: t.channel === 'in_app' || t.kind === 'document' ? 'Test notification added to your inbox.' : `Test ${t.channel} queued to your registered contact (sample data).` };
  });

  /* ================= Permissions & roles ================= */
  mock.get('/admin/permissions', (req) => {
    const c = ctx(req);
    c.require(['admin.roles.manage', 'admin.users.manage']);
    return { modules: permissionCatalogue(), grantor_permissions: Array.from(grantorPerms(c)) };
  });

  mock.get('/admin/roles', (req) => {
    const c = ctx(req);
    c.require(['admin.roles.manage', 'admin.users.manage']);
    return allRoles().filter((r) => textMatch(req.query.q, r.name, r.description));
  });

  mock.get('/admin/roles/:id', (req) => {
    const c = ctx(req);
    c.require(['admin.roles.manage', 'admin.users.manage']);
    const r = allRoles().find((x) => x.id === req.params.id);
    if (!r) notFound('Role');
    const users = col.users()
      .filter((u) => (r.system ? u.roles.includes(r.id as RoleCode) : metaFor(u.id).custom_role_ids.includes(r.id)))
      .map((u) => ({ id: u.id, username: u.username, name: empRef(u.employee_id)?.name ?? u.username, status: u.status }));
    return { ...r, users };
  });

  const SCOPES = ['all', 'facility', 'department', 'self'];

  mock.post('/admin/roles', (req) => {
    const c = ctx(req);
    c.require('admin.roles.manage');
    const b = req.body ?? {};
    const name = String(b.name ?? '').trim();
    if (!name) badRequest('Role name is required', { name: 'Required' });
    if (allRoles().some((r) => r.name.toLowerCase() === name.toLowerCase())) throw new MockError(409, 'DUPLICATE_CODE', 'A role with this name already exists.', { name: 'Already in use' });
    let permissions: string[] = Array.isArray(b.permissions) ? b.permissions : [];
    if (b.clone_from) {
      const src = allRoles().find((r) => r.id === b.clone_from);
      if (!src) notFound('Source role');
      if (!b.permissions) permissions = src.permissions.filter((p) => p !== '*');
    }
    permissions = Array.from(new Set(permissions.filter((p) => p !== '*')));
    assertGrantable(c, permissions);
    const data_scope = SCOPES.includes(b.data_scope) ? b.data_scope : 'self';
    const facility_scope: string[] = Array.isArray(b.facility_scope) ? b.facility_scope : [];
    if (data_scope === 'facility' && !facility_scope.length) badRequest('Pick at least one facility for a facility-scoped role.', { facility_scope: 'Required' });
    const doc: CustomRoleDoc = { id: newId('role'), name, description: b.description || '', permissions, data_scope, facility_scope, active: true, cloned_from: b.clone_from || null, version: 1, updated_at: nowIso() };
    C.roles().push(doc);
    audit(c, 'role.created', 'role', doc.id, null, doc);
    return { ...doc, system: false, user_count: 0 };
  });

  mock.patch('/admin/roles/:id', (req) => {
    const c = ctx(req);
    c.require('admin.roles.manage');
    if (ROLE_LABELS[req.params.id as RoleCode]) throw new MockError(403, 'SYSTEM_ROLE_READONLY', 'Shipped system roles are read-only. Clone the role to customise it.');
    const r = C.roles().find((x) => x.id === req.params.id);
    if (!r) notFound('Role');
    checkVersion(r, req.body);
    const b = req.body ?? {};
    const before = clone(r);
    if (b.name !== undefined) {
      const name = String(b.name).trim();
      if (!name) badRequest('Role name is required', { name: 'Required' });
      if (allRoles().some((x) => x.id !== r.id && x.name.toLowerCase() === name.toLowerCase())) throw new MockError(409, 'DUPLICATE_CODE', 'A role with this name already exists.', { name: 'Already in use' });
      r.name = name;
    }
    if (b.description !== undefined) r.description = b.description || '';
    if (b.permissions !== undefined) {
      const next: string[] = Array.from(new Set((b.permissions as string[]).filter((p) => p !== '*')));
      const added = next.filter((p) => !r.permissions.includes(p));
      assertGrantable(c, added);
      r.permissions = next;
    }
    if (b.data_scope !== undefined) r.data_scope = SCOPES.includes(b.data_scope) ? b.data_scope : r.data_scope;
    if (b.facility_scope !== undefined) r.facility_scope = b.facility_scope;
    if (r.data_scope === 'facility' && !r.facility_scope.length) badRequest('Pick at least one facility for a facility-scoped role.', { facility_scope: 'Required' });
    if (b.active !== undefined) r.active = !!b.active;
    r.version += 1;
    r.updated_at = nowIso();
    audit(c, b.active === false && before.active ? 'role.deactivated' : 'role.updated', 'role', r.id, before, clone(r));
    return { ...r, system: false, user_count: roleUserCount(r.id, false) };
  });

  mock.delete('/admin/roles/:id', (req) => {
    const c = ctx(req);
    c.require('admin.roles.manage');
    if (ROLE_LABELS[req.params.id as RoleCode]) throw new MockError(403, 'SYSTEM_ROLE_READONLY', 'Shipped system roles cannot be retired.');
    const r = C.roles().find((x) => x.id === req.params.id);
    if (!r) notFound('Role');
    const n = roleUserCount(r.id, false);
    if (n > 0) throw new MockError(409, 'ROLE_IN_USE', `${r.name} is assigned to ${n} user(s). Reassign them first, or deactivate the role to stop new assignments.`);
    db.remove('admin_roles', r.id);
    audit(c, 'role.retired', 'role', r.id, r, null);
    return { ok: true };
  });

  /* ================= Users ================= */
  mock.get('/admin/users/eligible-employees', (req) => {
    const c = ctx(req);
    c.require('admin.users.manage');
    const linked = new Set(col.users().map((u) => u.employee_id));
    return col.employees()
      .filter((e) => !linked.has(e.id) && !['exited', 'separated'].includes(e.status) && textMatch(req.query.q, e.full_name, e.employee_code))
      .slice(0, 50)
      .map((e) => ({ ...empRef(e.id), work_email: e.work_email, status: e.status, facility_id: e.facility_id }));
  });

  mock.get('/admin/users', (req) => {
    const c = ctx(req);
    c.require('admin.users.manage');
    let items = col.users().map(toAdminUser);
    const q = req.query;
    items = items.filter((u) => textMatch(q.q, u.username, u.email, u.employee?.name, u.employee?.employee_code));
    if (q.status) items = items.filter((u) => u.status === q.status);
    if (q.role) items = items.filter((u) => u.roles.includes(q.role as RoleCode) || u.custom_role_ids.includes(q.role!));
    if (q.facility_id) items = items.filter((u) => u.employee?.facility_id === q.facility_id || u.facility_scope.includes(q.facility_id!));
    if (q.mfa === 'true') items = items.filter((u) => u.mfa_enabled);
    if (q.mfa === 'false') items = items.filter((u) => !u.mfa_enabled);
    items.sort((a, b) => (a.employee?.name ?? a.username).localeCompare(b.employee?.name ?? b.username));
    return paginate(items, q);
  });

  mock.get('/admin/users/:id', (req) => {
    ctx(req).require('admin.users.manage');
    const u = col.users().find((x) => x.id === req.params.id);
    if (!u) notFound('User');
    return toAdminUser(u);
  });

  const validateAssignment = (c: Ctx, roles: RoleCode[], customIds: string[], prevCustom: string[] = []) => {
    if (!roles.length) badRequest('Assign at least one standard role (e.g. General Employee).', { roles: 'At least one standard role is required' });
    roles.forEach((r) => {
      if (!ROLE_LABELS[r]) badRequest(`Unknown role ${r}`, { roles: 'Unknown role' });
    });
    customIds.forEach((id) => {
      const r = C.roles().find((x) => x.id === id);
      if (!r) badRequest('Unknown custom role', { custom_role_ids: 'Unknown role' });
      if (!r.active && !prevCustom.includes(id)) throw new MockError(409, 'ROLE_INACTIVE', `${r.name} is deactivated and cannot be newly assigned.`);
    });
    const perms = [...roles.flatMap((r) => ROLE_PERMISSIONS[r]), ...customIds.flatMap((id) => C.roles().find((x) => x.id === id)?.permissions ?? [])];
    if (perms.includes('*') && !grantorPerms(c).has('*')) throw new MockError(403, 'PERMISSION_EXCEEDS_GRANTOR', 'Only a Super Admin can grant the Super Admin role.');
    assertGrantable(c, perms.filter((p) => p !== '*'));
  };

  mock.post('/admin/users', (req) => {
    const c = ctx(req);
    c.require('admin.users.manage');
    const b = req.body ?? {};
    const e = col.employees().find((x) => x.id === b.employee_id);
    if (!e) badRequest('Choose an employee', { employee_id: 'Required' });
    if (col.users().some((u) => u.employee_id === e.id)) throw new MockError(409, 'USER_EXISTS', `${e.full_name} already has a user account.`);
    const username = String(b.username ?? '').trim().toLowerCase();
    if (!/^[a-z][a-z0-9._-]{2,31}$/.test(username)) badRequest('Invalid username', { username: '3–32 chars: letters, digits, . _ -' });
    if (col.users().some((u) => u.username === username)) throw new MockError(409, 'DUPLICATE_USERNAME', 'That username is taken.', { username: 'Already in use' });
    const email = String(b.email ?? e.work_email).trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) badRequest('Invalid email', { email: 'Enter a valid email' });
    const roles: RoleCode[] = Array.isArray(b.roles) && b.roles.length ? b.roles : ['employee'];
    const customIds: string[] = Array.isArray(b.custom_role_ids) ? b.custom_role_ids : [];
    validateAssignment(c, roles, customIds);
    const id = newId('usr');
    col.users().push({ id, employee_id: e.id, username, email, password: crypto.randomUUID(), roles, status: 'active', mfa_enabled: !!b.mfa_enabled, last_login_at: null });
    const m = metaFor(id);
    m.custom_role_ids = customIds;
    m.data_scope = SCOPES.includes(b.data_scope) ? b.data_scope : null;
    m.facility_scope = Array.isArray(b.facility_scope) ? b.facility_scope : [];
    m.password_reset_sent_at = nowIso();
    m.created_at = nowIso();
    const out = toAdminUser(col.users().find((u) => u.id === id)!);
    audit(c, 'user.created', 'user', id, null, { username, email, roles, custom_role_ids: customIds, data_scope: out.data_scope, facility_scope: out.facility_scope });
    notify(e.id, 'Your HRMS account is ready', 'Check your email for a link to set your password.', '/me/profile');
    return out;
  });

  mock.put('/admin/users/:id/roles', (req) => {
    const c = ctx(req);
    c.require('admin.users.manage');
    const u = col.users().find((x) => x.id === req.params.id);
    if (!u) notFound('User');
    const m = metaFor(u.id);
    checkVersion(m, req.body);
    if (u.id === c.user.id) throw new MockError(403, 'SELF_ROLE_CHANGE', 'You cannot change your own roles. Ask another administrator.');
    const b = req.body ?? {};
    const roles: RoleCode[] = Array.isArray(b.roles) ? b.roles : u.roles;
    const customIds: string[] = Array.isArray(b.custom_role_ids) ? b.custom_role_ids : m.custom_role_ids;
    validateAssignment(c, roles, customIds, m.custom_role_ids);
    if (u.roles.includes('super_admin') && !roles.includes('super_admin')) {
      const others = col.users().filter((x) => x.id !== u.id && x.roles.includes('super_admin') && x.status === 'active');
      if (!others.length) conflict('LAST_SUPER_ADMIN', 'This is the last active Super Admin. Assign another Super Admin first.');
    }
    const before = toAdminUser(u);
    u.roles = roles;
    m.custom_role_ids = customIds;
    if (b.data_scope !== undefined) m.data_scope = SCOPES.includes(b.data_scope) ? b.data_scope : null;
    if (b.facility_scope !== undefined) m.facility_scope = Array.isArray(b.facility_scope) ? b.facility_scope : [];
    if (m.data_scope === 'facility' && !m.facility_scope.length) badRequest('Pick at least one facility for facility scope.', { facility_scope: 'Required' });
    m.version += 1;
    const after = toAdminUser(u);
    audit(c, 'user.role.assigned', 'user', u.id, { roles: before.roles, custom_role_ids: before.custom_role_ids, data_scope: before.data_scope, facility_scope: before.facility_scope }, { roles: after.roles, custom_role_ids: after.custom_role_ids, data_scope: after.data_scope, facility_scope: after.facility_scope });
    return after;
  });

  mock.post('/admin/users/:id/status', (req) => {
    const c = ctx(req);
    c.require('admin.users.manage');
    const u = col.users().find((x) => x.id === req.params.id);
    if (!u) notFound('User');
    const m = metaFor(u.id);
    checkVersion(m, req.body);
    const status = req.body?.status as 'active' | 'locked' | 'disabled';
    if (!['active', 'locked', 'disabled'].includes(status)) badRequest('Invalid status');
    if (u.id === c.user.id && status !== 'active') throw new MockError(409, 'SELF_LOCKOUT', 'You cannot lock or disable your own account.');
    if (status !== 'active' && u.roles.includes('super_admin') && !col.users().some((x) => x.id !== u.id && x.roles.includes('super_admin') && x.status === 'active')) conflict('LAST_SUPER_ADMIN', 'This is the last active Super Admin and cannot be locked.');
    const before = u.status;
    u.status = status;
    m.version += 1;
    audit(c, `user.${status === 'active' ? (before === 'locked' ? 'unlocked' : 'enabled') : status}`, 'user', u.id, { status: before }, { status, reason: req.body?.reason ?? null });
    return toAdminUser(u);
  });

  mock.post('/admin/users/:id/reset-password', (req) => {
    const c = ctx(req);
    c.require('admin.users.manage');
    const u = col.users().find((x) => x.id === req.params.id);
    if (!u) notFound('User');
    if (u.status === 'disabled') conflict('ACCOUNT_DISABLED', 'Enable the account before sending a reset link.');
    const m = metaFor(u.id);
    m.password_reset_sent_at = nowIso();
    m.version += 1;
    audit(c, 'user.password_reset_sent', 'user', u.id, null, { channel: 'email' });
    const [name, domain] = u.email.split('@');
    return { ok: true, message: `Reset link sent to ${name!.slice(0, 2)}•••@${domain}. It expires in 30 minutes.`, user: toAdminUser(u) };
  });

  mock.post('/admin/users/:id/mfa', (req) => {
    const c = ctx(req);
    c.require('admin.users.manage');
    const u = col.users().find((x) => x.id === req.params.id);
    if (!u) notFound('User');
    const m = metaFor(u.id);
    checkVersion(m, req.body);
    const enabled = !!req.body?.enabled;
    const policy = C.settings()[0]!.security.mfa.policy;
    const isAdmin = u.roles.includes('super_admin') || m.custom_role_ids.some((id) => C.roles().find((r) => r.id === id)?.permissions.some((p) => p.startsWith('admin.')));
    if (!enabled && (policy === 'required_all' || (policy === 'required_admins' && isAdmin))) throw new MockError(422, 'MFA_REQUIRED_BY_POLICY', 'Security policy requires MFA for this user. Change the policy in Settings first.');
    const before = u.mfa_enabled;
    u.mfa_enabled = enabled;
    m.version += 1;
    audit(c, enabled ? 'user.mfa_enabled' : 'user.mfa_disabled', 'user', u.id, { mfa_enabled: before }, { mfa_enabled: enabled });
    return toAdminUser(u);
  });

  /* ================= Settings ================= */
  mock.get('/admin/settings', (req) => {
    ctx(req).require('admin.settings.manage');
    return C.settings()[0];
  });

  mock.put('/admin/settings', (req) => {
    const c = ctx(req);
    c.require('admin.settings.manage');
    const s = C.settings()[0]!;
    checkVersion(s, req.body);
    const section = req.body?.section as SettingsSection;
    const value = req.body?.value;
    if (!['branding', 'localisation', 'fiscal_year', 'employee_code', 'security'].includes(section) || !value) badRequest('Unknown settings section');
    const fe: Record<string, string> = {};
    if (section === 'employee_code') {
      if (!String(value.pattern).includes('{SEQ}')) fe.pattern = 'Pattern must contain {SEQ}';
      const bad = (String(value.pattern).match(/\{([A-Z_]+)\}/g) ?? []).filter((t) => !['{FACILITY}', '{SEQ}', '{YEAR}', '{DEPT}', '{TYPE}'].includes(t));
      if (bad.length) fe.pattern = `Unknown token(s): ${bad.join(', ')}`;
      if (Number(value.next_seq) < s.employee_code.next_seq) fe.next_seq = `Cannot go below ${s.employee_code.next_seq} (codes already issued)`;
    }
    if (section === 'security') {
      if (value.password.min_length < 8) fe['password.min_length'] = 'Minimum 8';
      if (value.session_timeout_min < 5 || value.session_timeout_min > 480) fe.session_timeout_min = 'Between 5 and 480 minutes';
      if (value.jwt.access_ttl_min > 60) fe['jwt.access_ttl_min'] = 'Access tokens should live at most 60 minutes';
    }
    if (section === 'branding' && value.logo_data_url && String(value.logo_data_url).length > 700_000) fe.logo_data_url = 'Logo must be under 500 KB';
    if (section === 'fiscal_year' && !(value.start_month >= 1 && value.start_month <= 12)) fe.start_month = 'Choose a month';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
    const before = clone((s as any)[section]);
    (s as any)[section] = value;
    bump(s, c);
    audit(c, section === 'security' ? 'settings.security_changed' : 'config.updated', 'settings', section, before, clone(value));
    return s;
  });

  /* ================= SSO ================= */
  const ssoOut = () => strip(C.sso()[0]!);

  mock.get('/admin/sso', (req) => {
    ctx(req).require('admin.settings.manage');
    return ssoOut();
  });

  mock.put('/admin/sso', (req) => {
    const c = ctx(req);
    c.require('admin.settings.manage');
    const s = C.sso()[0]!;
    checkVersion(s, req.body);
    const b = req.body ?? {};
    const before = strip(clone(s));
    if (b.protocol) s.protocol = b.protocol === 'oauth' ? 'oauth' : 'saml';
    if (b.idp_name !== undefined) s.idp_name = b.idp_name;
    if (b.saml) s.saml = { ...s.saml, ...b.saml, certificate_set: s.saml.certificate_set };
    if (b.oauth) s.oauth = { ...s.oauth, ...b.oauth, client_secret_set: s.oauth.client_secret_set };
    if (b.attribute_mapping) s.attribute_mapping = { ...s.attribute_mapping, ...b.attribute_mapping };
    // Secrets: write-only, stored as a vault reference, never echoed.
    if (b.client_secret) {
      s._secret_ref = `vault://sso/oauth/${Date.now()}`;
      s.oauth.client_secret_set = true;
    }
    if (b.saml_certificate) s.saml.certificate_set = true;
    if (b.fallback_password_login !== undefined) {
      if (!b.fallback_password_login && !(s.last_test?.ok)) throw new MockError(409, 'SSO_UNTESTED', 'Run a successful connection test before turning off password fallback — a misconfigured IdP would otherwise lock everyone out.');
      s.fallback_password_login = !!b.fallback_password_login;
    }
    if (b.enabled !== undefined) {
      if (b.enabled) {
        const missing = s.protocol === 'saml' ? (!s.saml.entity_id || !s.saml.sso_url || !s.saml.certificate_set ? 'Entity ID, SSO URL and IdP certificate are required.' : '') : !s.oauth.client_id || !s.oauth.authorize_url || !s.oauth.token_url || !s.oauth.client_secret_set ? 'Client ID, authorize URL, token URL and client secret are required.' : '';
        if (missing) throw new MockError(422, 'SSO_INCOMPLETE', `Cannot enable SSO: ${missing}`);
      }
      s.enabled = !!b.enabled;
    }
    bump(s, c);
    audit(c, 'sso.updated', 'sso', 'sso', before, strip(clone(s)));
    return ssoOut();
  });

  mock.post('/admin/sso/test', (req) => {
    const c = ctx(req);
    c.require('admin.settings.manage');
    const s = C.sso()[0]!;
    const ok = s.protocol === 'saml' ? !!(s.saml.entity_id && s.saml.sso_url && s.saml.certificate_set) : !!(s.oauth.client_id && s.oauth.authorize_url && s.oauth.token_url && s.oauth.client_secret_set);
    s.last_test = {
      ok,
      message: ok ? `Metadata fetched from ${s.idp_name}; signature verified; test assertion mapped to ${c.user.email}.` : 'IdP configuration is incomplete — password login remains available.',
      at: nowIso(),
    };
    audit(c, 'sso.tested', 'sso', 'sso', null, s.last_test);
    return s.last_test;
  });

  /* ================= Integrations ================= */
  mock.get('/admin/integrations', (req) => {
    ctx(req).require(['admin.integrations.manage', 'admin.settings.manage']);
    return C.integrations().map(strip);
  });

  mock.patch('/admin/integrations/:id', (req) => {
    const c = ctx(req);
    c.require('admin.integrations.manage');
    const i = C.integrations().find((x) => x.id === req.params.id);
    if (!i) notFound('Integration');
    checkVersion(i, req.body);
    const b = req.body ?? {};
    const before = strip(clone(i));
    if (b.config) {
      const cfg: Record<string, string> = {};
      Object.entries(b.config as Record<string, unknown>).forEach(([k, v]) => {
        if (/secret|password|token|key$/i.test(k)) return; // never store secrets in config
        cfg[k] = String(v ?? '');
      });
      i.config = cfg;
    }
    if (b.provider !== undefined) i.provider = b.provider;
    if (b.secret) {
      i._secret_ref = `vault://integrations/${i.id}/${Date.now()}`;
      i.secret_set = true;
    }
    if (b.enabled !== undefined) {
      i.enabled = !!b.enabled;
      i.status = i.enabled ? (i.status === 'disabled' ? 'degraded' : i.status) : 'disabled';
      if (i.enabled && i.status === 'degraded') i.last_error = 'Enabled — run a connection test to confirm health.';
    }
    bump(i, c);
    audit(c, 'integration.updated', 'integration', i.id, before, strip(clone(i)));
    return strip(i);
  });

  mock.post('/admin/integrations/:id/test', (req) => {
    const c = ctx(req);
    c.require('admin.integrations.manage');
    const i = C.integrations().find((x) => x.id === req.params.id);
    if (!i) notFound('Integration');
    let ok = true;
    let message = '';
    if (!i.enabled) {
      ok = false;
      message = 'Connection is disabled.';
    } else if (!i.secret_set) {
      ok = false;
      message = 'No credentials set. Add the API key / secret first.';
    } else {
      const empty = Object.entries(i.config).filter(([, v]) => !String(v).trim());
      if (empty.length) {
        ok = false;
        message = `Missing configuration: ${empty.map(([k]) => k).join(', ')}.`;
      } else if (i.type === 'accounting' && i.config.endpoint?.includes('tally-gw')) {
        ok = false;
        message = 'Connection refused by Tally gateway (ECONNREFUSED). Check the endpoint and that the gateway service is running.';
      }
    }
    const before = { status: i.status };
    i.last_checked_at = nowIso();
    if (ok) {
      i.status = 'healthy';
      i.last_error = null;
      message = `Connected to ${i.provider} in ${120 + Math.round(Math.random() * 300)} ms.${i.queued ? ` ${i.queued} queued message(s) released.` : ''}`;
      i.queued = 0;
    } else if (i.enabled) {
      i.status = 'failing';
      i.last_error = message;
    }
    audit(c, ok ? 'integration.test_passed' : 'integration.test_failed', 'integration', i.id, before, { status: i.status, message });
    return { ok, message, integration: strip(i) };
  });

  /* ================= Retention ================= */
  mock.get('/admin/retention', (req) => {
    ctx(req).require('admin.settings.manage');
    return C.retention();
  });

  mock.patch('/admin/retention/:id', (req) => {
    const c = ctx(req);
    c.require('admin.settings.manage');
    const r = C.retention().find((x) => x.id === req.params.id);
    if (!r) notFound('Retention rule');
    checkVersion(r, req.body);
    const b = req.body ?? {};
    const before = clone(r);
    if (b.retention_years !== undefined) {
      const y = Number(b.retention_years);
      if (!(y >= 0 && y <= 99)) badRequest('Invalid period', { retention_years: '0–99 years' });
      if (y < r.min_years) throw new MockError(422, 'BELOW_STATUTORY_MINIMUM', `${r.label} must be kept at least ${r.min_years} year(s) (${r.legal_basis}).`, { retention_years: `Minimum ${r.min_years}` });
      r.retention_years = y;
    }
    if (b.action !== undefined) {
      if (r.record_type === 'audit_log' && b.action === 'delete') throw new MockError(422, 'AUDIT_APPEND_ONLY', 'Audit log entries may be archived but never deleted.');
      r.action = b.action;
    }
    if (b.trigger !== undefined) r.trigger = b.trigger;
    if (b.active !== undefined) r.active = !!b.active;
    bump(r, c);
    audit(c, 'retention.updated', 'retention_rule', r.id, before, clone(r));
    return r;
  });

  /* ================= Custom fields ================= */
  mock.get('/admin/custom-fields/entities', (req) => {
    ctx(req);
    return CUSTOM_FIELD_ENTITIES.map((e) => ({ ...e, count: C.customFields().filter((f) => f.entity_type === e.value && f.active).length }));
  });

  mock.get('/admin/custom-fields', (req) => {
    const c = ctx(req);
    let items = C.customFields();
    if (req.query.entity_type) items = items.filter((f) => f.entity_type === req.query.entity_type);
    if (!c.can('admin.customfields.manage')) {
      // Form renderers in other modules read active fields visible to the caller's role.
      items = items.filter((f) => f.active && (!f.visible_roles.length || f.visible_roles.includes(c.role)));
    }
    return [...items].sort((a, b) => a.entity_type.localeCompare(b.entity_type) || a.sort_order - b.sort_order);
  });

  const TYPES = ['text', 'textarea', 'number', 'date', 'select', 'multiselect', 'boolean', 'email', 'phone'];
  const validateCf = (f: Partial<CustomField>) => {
    const fe: Record<string, string> = {};
    if (!String(f.label ?? '').trim()) fe.label = 'Required';
    if (!TYPES.includes(f.data_type as string)) fe.data_type = 'Choose a type';
    if ((f.data_type === 'select' || f.data_type === 'multiselect') && !(f.options?.length || f.options_ref)) fe.options = 'Add options or link a master list';
    if (f.options?.length) {
      const vals = f.options.map((o) => o.value);
      if (new Set(vals).size !== vals.length) fe.options = 'Option values must be unique';
      if (f.options.some((o) => !String(o.value).trim() || !String(o.label).trim())) fe.options = 'Every option needs a value and a label';
    }
    if (f.validation?.regex) {
      try {
        new RegExp(f.validation.regex);
      } catch {
        fe['validation.regex'] = 'Not a valid pattern';
      }
    }
    if (f.validation?.min != null && f.validation?.max != null && Number(f.validation.min) > Number(f.validation.max)) fe['validation.max'] = 'Max must be ≥ min';
    if (f.options_ref && !MASTER_TYPES.some((t) => t.type === f.options_ref)) fe.options_ref = 'Unknown master list';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
  };

  mock.post('/admin/custom-fields', (req) => {
    const c = ctx(req);
    c.require('admin.customfields.manage');
    const b = req.body ?? {};
    if (!CUSTOM_FIELD_ENTITIES.some((e) => e.value === b.entity_type)) badRequest('Choose an entity', { entity_type: 'Required' });
    const field_key = String(b.field_key ?? '').trim();
    if (!/^[a-z][a-z0-9_]{1,39}$/.test(field_key)) badRequest('Invalid field key', { field_key: 'snake_case, 2–40 chars, starts with a letter' });
    if (C.customFields().some((f) => f.entity_type === b.entity_type && f.field_key === field_key)) throw new MockError(409, 'DUPLICATE_CODE', `Field key ${field_key} already exists on this form.`, { field_key: 'Already in use' });
    const doc: CustomField = {
      id: newId('cf'),
      entity_type: b.entity_type,
      field_key,
      label: String(b.label ?? '').trim(),
      data_type: b.data_type,
      required: !!b.required,
      options: b.options ?? [],
      options_ref: b.options_ref || null,
      validation: b.validation ?? {},
      help_text: b.help_text || null,
      section: b.section || null,
      visible_roles: b.visible_roles ?? [],
      editable_roles: b.editable_roles ?? [],
      sort_order: Number(b.sort_order ?? 100),
      active: b.active ?? true,
      version: 1,
      updated_at: nowIso(),
      updated_by: c.employee.full_name,
    };
    validateCf(doc);
    C.customFields().push(doc);
    audit(c, 'custom_field.created', 'custom_field', doc.id, null, doc);
    return doc;
  });

  mock.patch('/admin/custom-fields/:id', (req) => {
    const c = ctx(req);
    c.require('admin.customfields.manage');
    const f = C.customFields().find((x) => x.id === req.params.id);
    if (!f) notFound('Custom field');
    checkVersion(f, req.body);
    const b = req.body ?? {};
    if ((b.field_key !== undefined && b.field_key !== f.field_key) || (b.entity_type !== undefined && b.entity_type !== f.entity_type)) throw new MockError(422, 'FIELD_KEY_IMMUTABLE', 'The field key and form cannot change after creation — stored values depend on them. Deactivate and create a new field.');
    if (b.data_type !== undefined && b.data_type !== f.data_type) throw new MockError(422, 'FIELD_TYPE_IMMUTABLE', 'The data type cannot change after creation. Deactivate and create a new field.');
    const before = clone(f);
    (['label', 'required', 'options', 'options_ref', 'validation', 'help_text', 'section', 'visible_roles', 'editable_roles', 'sort_order', 'active'] as const).forEach((k) => {
      if (b[k] !== undefined) (f as any)[k] = b[k];
    });
    validateCf(f);
    bump(f, c);
    audit(c, b.active === false && before.active ? 'custom_field.deactivated' : 'custom_field.updated', 'custom_field', f.id, before, clone(f));
    return f;
  });

  /* ================= Directors contact book (§31.5) ================= */
  mock.get('/director-contacts', (req) => {
    const c = ctx(req);
    c.require(['directory.view', 'admin.directors.manage']);
    const tier = viewerTier(c);
    const adminView = req.query.admin === 'true';
    if (adminView && tier !== 'admin') forbidden();
    let items = C.directors().filter((d) => textMatch(req.query.q, d.name, d.designation, d.company, d.department));
    if (!adminView) items = items.filter((d) => d.active && TIER_RANK[d.visibility] <= TIER_RANK[tier]);
    else if (req.query.active === 'true') items = items.filter((d) => d.active);
    else if (req.query.active === 'false') items = items.filter((d) => !d.active);
    items = [...items].sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
    return { items: items.map((d) => redactDirector(d, adminView ? 'admin' : tier)), viewer_tier: tier };
  });

  mock.get('/director-contacts/:id', (req) => {
    const c = ctx(req);
    c.require(['directory.view', 'admin.directors.manage']);
    const tier = viewerTier(c);
    const d = C.directors().find((x) => x.id === req.params.id);
    if (!d || (tier !== 'admin' && (!d.active || TIER_RANK[d.visibility] > TIER_RANK[tier]))) notFound('Contact');
    return redactDirector(d, tier);
  });

  const validateDirector = (d: Partial<DirectorContact>) => {
    const fe: Record<string, string> = {};
    if (!String(d.name ?? '').trim()) fe.name = 'Required';
    if (!String(d.designation ?? '').trim()) fe.designation = 'Required';
    if (!String(d.company ?? '').trim()) fe.company = 'Required';
    if (d.official_email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.official_email)) fe.official_email = 'Enter a valid email';
    ['official_phone', 'mobile'].forEach((k) => {
      const v = (d as any)[k];
      if (v && !/^[+0-9 ()-]{7,20}$/.test(v)) fe[k] = 'Enter a valid phone number';
    });
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
  };

  const DEFAULT_FV: DirectorContact['field_visibility'] = { official_email: 'all', official_phone: 'all', mobile: 'admin', office_location: 'all', assistant: 'leadership', notes: 'admin' };

  mock.post('/director-contacts', (req) => {
    const c = ctx(req);
    c.require('admin.directors.manage');
    const b = req.body ?? {};
    const doc: DirectorContact = {
      id: newId('dir'),
      name: String(b.name ?? '').trim(),
      designation: String(b.designation ?? '').trim(),
      company: String(b.company ?? '').trim(),
      department: b.department || null,
      official_email: b.official_email || null,
      official_phone: b.official_phone || null,
      mobile: b.mobile || null,
      office_location: b.office_location || null,
      assistant: b.assistant || null,
      notes: b.notes || null,
      visibility: ['all', 'leadership', 'admin'].includes(b.visibility) ? b.visibility : 'all',
      field_visibility: { ...DEFAULT_FV, ...(b.field_visibility ?? {}) },
      active: b.active ?? true,
      sort_order: Number(b.sort_order ?? 100),
      version: 1,
      updated_at: nowIso(),
      updated_by: c.employee.full_name,
    };
    validateDirector(doc);
    C.directors().push(doc);
    audit(c, 'director_contact.created', 'director_contact', doc.id, null, doc);
    return doc;
  });

  mock.patch('/director-contacts/:id', (req) => {
    const c = ctx(req);
    c.require('admin.directors.manage');
    const d = C.directors().find((x) => x.id === req.params.id);
    if (!d) notFound('Contact');
    checkVersion(d, req.body);
    const b = req.body ?? {};
    const before = clone(d);
    (['name', 'designation', 'company', 'department', 'official_email', 'official_phone', 'mobile', 'office_location', 'assistant', 'notes', 'visibility', 'active', 'sort_order'] as const).forEach((k) => {
      if (b[k] !== undefined) (d as any)[k] = b[k] === '' ? null : b[k];
    });
    if (b.field_visibility) d.field_visibility = { ...d.field_visibility, ...b.field_visibility };
    validateDirector(d);
    bump(d, c);
    audit(c, 'director_contact.updated', 'director_contact', d.id, before, clone(d));
    return d;
  });

  mock.delete('/director-contacts/:id', (req) => {
    const c = ctx(req);
    c.require('admin.directors.manage');
    const d = C.directors().find((x) => x.id === req.params.id);
    if (!d) notFound('Contact');
    db.remove('director_contacts', d.id);
    audit(c, 'director_contact.deleted', 'director_contact', d.id, d, null);
    return { ok: true };
  });

  /* ================= Audit export ================= */
  mock.post('/admin/audit/export', (req) => {
    const c = ctx(req);
    c.require('audit.export');
    const b = req.body ?? {};
    audit(c, 'audit.exported', 'audit_log', 'export', null, { filters: b.filters ?? {}, rows: b.rows ?? 0, sha256: b.sha256 ?? null, format: 'csv' });
    notify(c.employee.id, 'Audit export completed', `${b.rows ?? 0} entries exported (SHA-256 ${String(b.sha256 ?? '').slice(0, 12)}…).`, '/admin/audit');
    return { ok: true };
  });
}
