/** Auth, session, notifications and approvals inbox — cross-cutting mock endpoints. */
import { mock, MockError, paginate } from '../adapter';
import { db, nowIso } from '../db';
import { col, ctx, decideApproval, canDecide, empRef } from '../shared';
import { ROLE_DEFAULT_SCOPE, type RoleCode } from '@/auth/rbac';

const attempts: Record<string, number> = {};

function sessionFor(userId: string) {
  const u = col.users().find((x) => x.id === userId)!;
  const e = col.employees().find((x) => x.id === u.employee_id)!;
  const d = col.departments().find((x) => x.id === e.department_id);
  const f = col.facilities().find((x) => x.id === e.facility_id);
  const g = col.designations().find((x) => x.id === e.designation_id);
  const role = u.roles[0]!;
  return {
    access_token: `mock.access.${u.id}.${Date.now()}`,
    refresh_token: `mock.refresh.${u.id}.${Date.now()}`,
    user: {
      id: u.id,
      employee_id: e.id,
      name: e.full_name,
      email: u.email,
      designation: g?.name,
      department: d?.name,
      department_id: e.department_id,
      facility: f?.name,
      facility_id: e.facility_id,
      roles: u.roles,
      active_role: role,
      data_scope: ROLE_DEFAULT_SCOPE[role],
      mfa_enabled: u.mfa_enabled,
    },
  };
}

export function registerCoreHandlers() {
  /* ---------------- Auth ---------------- */
  mock.post('/auth/login', ({ body }) => {
    const id = String(body?.username ?? '').trim().toLowerCase();
    const u = col.users().find((x) => x.username === id || x.email.toLowerCase() === id);
    if (!u) throw new MockError(401, 'INVALID_CREDENTIALS', 'Incorrect username or password.');
    if (u.status === 'locked') throw new MockError(423, 'ACCOUNT_LOCKED', 'Your account is locked after repeated failed attempts. Contact your administrator.');
    if (u.status === 'disabled') throw new MockError(403, 'ACCOUNT_DISABLED', 'Your account is disabled.');
    if (u.password !== body?.password) {
      attempts[u.id] = (attempts[u.id] ?? 0) + 1;
      if (attempts[u.id]! >= 5) u.status = 'locked';
      throw new MockError(401, 'INVALID_CREDENTIALS', `Incorrect username or password. ${Math.max(0, 5 - attempts[u.id]!)} attempt(s) left.`);
    }
    attempts[u.id] = 0;
    if (u.mfa_enabled) return { mfa_required: true, mfa_token: `mfa.${u.id}`, channel: 'sms', masked_destination: '+91 ••••• ••321' };
    u.last_login_at = nowIso();
    return sessionFor(u.id);
  });

  mock.post('/auth/mfa/verify', ({ body }) => {
    const userId = String(body?.mfa_token ?? '').replace('mfa.', '');
    if (body?.code !== '123456') throw new MockError(401, 'INVALID_OTP', 'The code is incorrect or has expired.');
    return sessionFor(userId);
  });

  mock.post('/auth/refresh', ({ body }) => {
    const m = /^mock\.refresh\.([^.]+)\./.exec(String(body?.refresh_token ?? ''));
    if (!m) throw new MockError(401, 'invalid_refresh', 'Session expired.');
    const s = sessionFor(m[1]!);
    return { access_token: s.access_token, refresh_token: s.refresh_token };
  });

  mock.post('/auth/logout', () => ({ ok: true }));
  mock.post('/auth/forgot-password', () => ({ ok: true, message: 'If the account exists, a reset link has been sent.' }));
  mock.post('/auth/reset-password', ({ body }) => {
    if (!body?.password || String(body.password).length < 8) throw new MockError(422, 'validation_error', 'Password must be at least 8 characters.');
    return { ok: true };
  });

  mock.post('/auth/switch-role', (req) => {
    const c = ctx(req);
    const role = req.body?.role as RoleCode;
    if (!c.user.roles.includes(role)) throw new MockError(403, 'forbidden', 'Role not assigned to you.');
    return { ok: true, active_role: role, data_scope: ROLE_DEFAULT_SCOPE[role] };
  });

  mock.get('/auth/me', (req) => sessionFor(ctx(req).user.id).user);

  mock.post('/auth/change-password', (req) => {
    const c = ctx(req);
    if (req.body?.current_password !== c.user.password) throw new MockError(422, 'validation_error', 'Current password is incorrect.', { current_password: 'Incorrect password' });
    c.user.password = req.body.new_password;
    return { ok: true };
  });

  mock.post('/auth/mfa/toggle', (req) => {
    const c = ctx(req);
    c.user.mfa_enabled = !!req.body?.enabled;
    return { mfa_enabled: c.user.mfa_enabled };
  });

  /* ---------------- Notifications ---------------- */
  mock.get('/notifications', (req) => {
    const c = ctx(req);
    const mine = col.notifications().filter((n) => n.user_id === c.user.id);
    const filtered = req.query.unread === 'true' ? mine.filter((n) => !n.read) : mine;
    return { ...paginate(filtered, req.query), unread: mine.filter((n) => !n.read).length };
  });
  mock.post('/notifications/:id/read', (req) => {
    const c = ctx(req);
    const n = col.notifications().find((x) => x.id === req.params.id && x.user_id === c.user.id);
    if (n) n.read = true;
    return { ok: true };
  });
  mock.post('/notifications/read-all', (req) => {
    const c = ctx(req);
    col.notifications()
      .filter((n) => n.user_id === c.user.id)
      .forEach((n) => (n.read = true));
    return { ok: true };
  });

  /* ---------------- Approvals inbox (shared engine) ---------------- */
  mock.get('/approvals/mine', (req) => {
    const c = ctx(req);
    const status = req.query.status ?? 'pending';
    let items = col.approvals().filter((a) => (status === 'all' ? true : a.status === status));
    items = status === 'pending' ? items.filter((a) => canDecide(c, a)) : items.filter((a) => a.decided_by === c.employee.id || canDecide(c, a));
    if (req.query.module) items = items.filter((a) => a.module === req.query.module);
    return paginate(
      items.map((a) => ({ ...a, requester: empRef(a.requester_id) })),
      req.query,
    );
  });
  mock.get('/approvals/requested', (req) => {
    const c = ctx(req);
    return paginate(
      col.approvals().filter((a) => a.requester_id === c.employee.id),
      req.query,
    );
  });
  mock.get('/approvals/:id', (req) => {
    ctx(req);
    const a = col.approvals().find((x) => x.id === req.params.id);
    if (!a) throw new MockError(404, 'not_found', 'Approval not found');
    return { ...a, requester: empRef(a.requester_id) };
  });
  mock.post('/approvals/:id/approve', (req) => decideApproval(ctx(req), req.params.id!, 'approved', req.body?.comment));
  mock.post('/approvals/:id/reject', (req) => decideApproval(ctx(req), req.params.id!, 'rejected', req.body?.comment));

  /* ---------------- Audit log (read) ---------------- */
  mock.get('/audit-log', (req) => {
    const c = ctx(req);
    c.require('audit.view');
    let items = col.audit();
    if (req.query.entity) items = items.filter((a) => a.entity === req.query.entity);
    if (req.query.actor) items = items.filter((a) => a.actor_name?.toLowerCase().includes(req.query.actor!.toLowerCase()));
    return paginate(items, req.query);
  });

  /* ---------------- Demo utility ---------------- */
  mock.post('/demo/reset', () => {
    db.reset();
    return { ok: true };
  });
}
