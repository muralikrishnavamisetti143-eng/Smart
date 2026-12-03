/** Mock endpoints — Attendance Devices & Kiosks (spec 04) incl. the public kiosk API (device token). */
import { badRequest, conflict, mock, MockError, notFound, paginate, textMatch, type MockRequest } from '@/lib/mock/adapter';
import { db, newId, nowIso } from '@/lib/mock/db';
import { audit, col, ctx, empById, empRef, inScope, notify, notifyRole, type Ctx, type Emp } from '@/lib/mock/shared';
import { env } from '@/config/env';
import type { Device, DeviceAlert, DeviceAlertType, DeviceHealth, IdentificationMethod, PunchDirection } from '../types';
import {
  ac,
  attEmployees,
  counts,
  deptName,
  ensureSeeded,
  evaluatePunch,
  eventsFor,
  facilityName,
  isLocked,
  LATEST_DEVICE_VERSION,
  raiseFlagApproval,
  recomputeDaily,
  RULES,
  secretHash,
  SHIFTS,
  shiftCodeFor,
  todayLocal,
  workDateFor,
  type CaptureDoc,
  type CardDoc,
  type DeviceDoc,
  type EnrollDoc,
  type EventDoc,
} from './engine';

const MIN = 60_000;

function start(req: MockRequest): Ctx {
  ensureSeeded();
  return ctx(req);
}

const revokedTokens = () => db.collection<{ id: string; device_id: string; revoked_at: string }>('device_revoked_tokens', () => []);

function versionLt(a: string | null, b: string) {
  if (!a) return false;
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0);
  }
  return false;
}

/** Simulated devices keep "phoning home" so the health board stays realistic. */
function refreshSim(d: DeviceDoc) {
  if (d.status !== 'active') return;
  const now = Date.now();
  const jitter = (s: number) => new Date(now - Math.round(Math.random() * s * 1000)).toISOString();
  if (d.sim === 'healthy') {
    if (!d.last_heartbeat || now - Date.parse(d.last_heartbeat) > 90_000) d.last_heartbeat = jitter(40);
    if (!d.last_sync || now - Date.parse(d.last_sync) > 5 * MIN) d.last_sync = jitter(150);
  } else if (d.sim === 'stale') {
    if (!d.last_heartbeat || now - Date.parse(d.last_heartbeat) > 90_000) d.last_heartbeat = jitter(40);
  }
}

function issuesOf(d: DeviceDoc): string[] {
  if (d.status === 'decommissioned' || !d.last_heartbeat) return [];
  const now = Date.now();
  const out: string[] = [];
  const hb = (now - Date.parse(d.last_heartbeat)) / MIN;
  if (hb > RULES.offline_after_minutes) out.push(`No heartbeat for ${Math.round(hb)} min`);
  if (d.last_sync && (now - Date.parse(d.last_sync)) / MIN > RULES.stale_sync_minutes) out.push(`Last sync ${Math.round((now - Date.parse(d.last_sync)) / MIN)} min ago`);
  if (d.pending_count > RULES.large_buffer) out.push(`${d.pending_count} punches buffered`);
  if (d.battery !== null && d.battery < RULES.low_battery) out.push(`Battery ${d.battery}%`);
  if (versionLt(d.app_version, LATEST_DEVICE_VERSION)) out.push(`Outdated version ${d.app_version} (latest ${LATEST_DEVICE_VERSION})`);
  return out;
}

function healthOf(d: DeviceDoc): DeviceHealth {
  if (d.status === 'decommissioned') return 'decommissioned';
  if (!d.last_heartbeat) return 'never_seen';
  const hb = (Date.now() - Date.parse(d.last_heartbeat)) / MIN;
  if (hb > RULES.offline_after_minutes) return 'offline';
  if (hb > RULES.degraded_after_minutes || issuesOf(d).length) return 'degraded';
  return 'online';
}

function serializeDevice(d: DeviceDoc): Device {
  return {
    id: d.id,
    device_code: d.device_code,
    name: d.name,
    type: d.type,
    facility_id: d.facility_id,
    facility_name: facilityName(d.facility_id),
    entry_point: d.entry_point,
    assigned_employee: empRef(d.assigned_employee_id),
    status: d.status,
    health: healthOf(d),
    token_ref: d.token_ref,
    token_issued_at: d.token_issued_at,
    app_version: d.app_version,
    outdated: versionLt(d.app_version, LATEST_DEVICE_VERSION),
    last_heartbeat: d.last_heartbeat,
    last_sync: d.last_sync,
    pending_count: d.pending_count,
    battery: d.battery,
    kiosk_config: d.kiosk_config,
    issues: issuesOf(d),
    created_at: d.created_at,
    decommissioned_at: d.decommissioned_at,
  };
}

/** Facility scope on device management (spec rule 14). */
function deviceInScope(c: Ctx, d: DeviceDoc) {
  if (c.scope === 'all') return true;
  if (c.scope === 'facility') return !d.facility_id || d.facility_id === c.employee.facility_id;
  return false;
}

function findDevice(c: Ctx, id: string) {
  const d = ac.devices().find((x) => x.id === id);
  if (!d || !deviceInScope(c, d)) notFound('Device');
  return d;
}

function newToken(d: DeviceDoc) {
  const raw = `dvt_${d.device_code.replace(/[^A-Z0-9]/gi, '').toLowerCase()}_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;
  if (d.token_hash) revokedTokens().push({ id: d.token_hash, device_id: d.id, revoked_at: nowIso() });
  d.token_hash = secretHash('tok', raw);
  d.token_ref = `…${raw.slice(-4).toUpperCase()}`;
  d.token_issued_at = nowIso();
  return { device_id: d.id, token: raw, token_ref: d.token_ref, issued_at: d.token_issued_at };
}

const maskCard = (uid: string) => `••••${uid.slice(-4)}`;

function serializeCapture(cp: CaptureDoc) {
  const dev = cp.device_id ? ac.devices().find((d) => d.id === cp.device_id) : null;
  return {
    id: cp.id,
    client_punch_id: cp.client_punch_id,
    device_id: cp.device_id,
    device_name: dev?.name ?? null,
    channel: cp.channel,
    employee: empRef(cp.employee_id),
    direction: cp.direction,
    device_time: cp.device_time,
    server_time: cp.server_time,
    status: cp.status,
    reason: cp.reason,
    identifier_masked: cp.identifier_masked,
    clock_skew_s: cp.clock_skew_s,
    resolution: cp.resolution ? { ...cp.resolution, employee: empRef(cp.resolution.employee_id), by: empById(cp.resolution.by)?.full_name ?? cp.resolution.by } : null,
  };
}

/* ------------------------------------------------------------------ */
/* Kiosk ingestion (shared by /kiosk/punch and /kiosk/sync)            */
/* ------------------------------------------------------------------ */

function authDevice(token: unknown): DeviceDoc {
  if (!token || typeof token !== 'string') throw new MockError(401, 'DEVICE_UNREGISTERED', 'This kiosk is not registered. Ask IT to pair it with a device token.');
  const h = secretHash('tok', token);
  const d = ac.devices().find((x) => x.token_hash === h);
  if (!d) {
    if (revokedTokens().some((r) => r.id === h)) throw new MockError(401, 'DEVICE_REVOKED', 'This kiosk token has been revoked or the device was decommissioned.');
    throw new MockError(401, 'DEVICE_UNREGISTERED', 'This kiosk is not registered. Ask IT to pair it with a device token.');
  }
  if (d.status === 'decommissioned') throw new MockError(401, 'DEVICE_REVOKED', 'This device has been decommissioned.');
  return d;
}

const identifyTokens = new Map<string, { employee_id: string; device_id: string; exp: number }>();

function identifyEmployee(d: DeviceDoc, body: any): Emp {
  const method = body?.method as IdentificationMethod;
  const allowed = d.kiosk_config?.identification_methods ?? ['pin', 'qr', 'card'];
  if (!allowed.includes(method)) throw new MockError(422, 'IDENTIFY_FAILED', 'This identification method is not enabled on this kiosk.');
  const active = attEmployees();
  if (method === 'pin') {
    const code = String(body.employee_code ?? '').trim().toUpperCase();
    const pin = String(body.pin ?? '');
    const emp = active.find((e) => e.employee_code.toUpperCase() === code);
    const enr = emp ? ac.enrollments().find((x) => x.employee_id === emp.id && x.channel === 'pin' && x.status === 'active') : undefined;
    if (!emp || !enr) throw new MockError(422, 'IDENTIFY_FAILED', 'Employee code or PIN is incorrect.');
    if (enr.locked_until && Date.parse(enr.locked_until) > Date.now()) throw new MockError(423, 'PIN_LOCKED', `Too many wrong attempts. PIN locked until ${new Date(enr.locked_until).toLocaleTimeString()}. Use the mobile app or contact HR.`);
    if (enr.pin_hash !== secretHash('pin', `${emp.id}:${pin}`)) {
      enr.failed_attempts += 1;
      if (enr.failed_attempts >= RULES.pin_max_attempts) {
        enr.locked_until = new Date(Date.now() + RULES.pin_lock_minutes * MIN).toISOString();
        enr.failed_attempts = 0;
        db.persist();
        throw new MockError(423, 'PIN_LOCKED', `Too many wrong attempts. PIN locked for ${RULES.pin_lock_minutes} minutes.`);
      }
      db.persist();
      throw new MockError(422, 'IDENTIFY_FAILED', `Employee code or PIN is incorrect. ${RULES.pin_max_attempts - enr.failed_attempts} attempt(s) left.`);
    }
    enr.failed_attempts = 0;
    enr.locked_until = null;
    return emp;
  }
  if (method === 'qr') {
    const m = /^HRMSQR:([^:]+):([^:]+)$/.exec(String(body.code ?? '').trim());
    const emp = m ? active.find((e) => e.employee_code.toUpperCase() === m[1]!.toUpperCase()) : undefined;
    const enr = emp ? ac.enrollments().find((x) => x.employee_id === emp.id && x.channel === 'qr' && x.status === 'active') : undefined;
    if (!emp || !enr || enr.qr_secret !== m![2]) throw new MockError(422, 'IDENTIFY_FAILED', 'QR code not recognised or expired. Refresh your QR in the mobile app.');
    return emp;
  }
  // card
  const uid = String(body.code ?? '').trim().toUpperCase();
  if (!uid) throw new MockError(422, 'IDENTIFY_FAILED', 'No card detected.');
  const card = ac.cards().find((x) => x.card_uid.toUpperCase() === uid && x.status === 'active');
  const emp = card ? active.find((e) => e.id === card.employee_id) : undefined;
  if (!card || !emp) {
    const revoked = ac.cards().some((x) => x.card_uid.toUpperCase() === uid && x.status === 'revoked');
    const cap: CaptureDoc = {
      id: newId('cap'), client_punch_id: `card-${Date.now()}`, device_id: d.id, channel: 'card', employee_id: null, direction: 'in', device_time: nowIso(), server_time: nowIso(),
      dedup_key: null, status: 'quarantined', reason: revoked ? 'REVOKED_CARD' : 'UNMAPPED_CARD', identifier_masked: maskCard(uid), clock_skew_s: 0, event_id: null, resolution: null,
    };
    ac.captures().unshift(cap);
    notifyRole('hr_manager', 'Capture quarantined', `${revoked ? 'Revoked' : 'Unmapped'} card ${maskCard(uid)} tapped at ${d.name}.`, '/capture/quarantine');
    db.persist();
    throw new MockError(422, 'UNMAPPED_CARD', revoked ? 'This card has been revoked. Please contact HR.' : 'Card not recognised. It has been sent to HR/IT for review.');
  }
  return emp;
}

function ingestKioskPunch(d: DeviceDoc, emp: Emp, direction: PunchDirection, clientPunchId: string, deviceTime: string | undefined) {
  const existing = ac.captures().find((x) => x.client_punch_id === clientPunchId && x.device_id === d.id);
  if (existing) {
    const ev = existing.event_id ? ac.events().find((e) => e.id === existing.event_id) : null;
    return { capture: existing, event: ev ?? null, replay: true };
  }
  const now = Date.now();
  const ts = new Date(now).toISOString();
  const workDate = workDateFor(emp, ts, direction);
  if (isLocked(workDate, emp.facility_id)) throw new MockError(409, 'PERIOD_LOCKED', 'The attendance period for this date is locked.');
  const dedupKey = `${emp.id}|${direction}|${Math.round(now / (RULES.dedup_window_seconds * 1000))}`;
  const recent = eventsFor(emp.id, workDate)
    .filter(counts)
    .find((e) => e.direction === direction && now - Date.parse(e.timestamp) < RULES.dedup_window_seconds * 1000);
  const skew = deviceTime ? Math.round((Date.parse(deviceTime) - now) / 1000) : 0;
  const cap: CaptureDoc = {
    id: newId('cap'), client_punch_id: clientPunchId, device_id: d.id, channel: d.type === 'reader' ? 'card' : 'kiosk', employee_id: emp.id, direction,
    device_time: deviceTime ?? ts, server_time: ts, dedup_key: dedupKey, status: recent ? 'duplicate' : 'ingested', reason: Math.abs(skew) > RULES.clock_skew_seconds ? 'CLOCK_SKEW' : null,
    identifier_masked: null, clock_skew_s: skew, event_id: recent?.id ?? null, resolution: null,
  };
  ac.captures().unshift(cap);
  d.last_sync = ts;
  if (recent) return { capture: cap, event: recent, replay: false };
  const v = evaluatePunch(emp, workDate, cap.channel, null, false);
  const flaggedSkew = Math.abs(skew) > RULES.clock_skew_seconds;
  const validation = flaggedSkew && v.validation === 'accepted' ? 'flagged' : v.validation;
  const ev: EventDoc = {
    id: newId('ev'), employee_id: emp.id, timestamp: ts, work_date: workDate, direction, source: cap.channel, validation, reason_code: flaggedSkew ? 'CLOCK_SKEW' : v.reason,
    lat: null, lng: null, accuracy_m: null, mock_flag: false, fence_id: null, inside: null, distance_m: null, client_punch_id: clientPunchId, device_id: d.id, capture_id: cap.id,
    review_status: validation === 'flagged' ? 'pending' : null, review_reason: null, reviewed_by: null, reviewed_at: null, approval_id: null,
  };
  ac.events().push(ev);
  cap.event_id = ev.id;
  if (validation === 'flagged') raiseFlagApproval(ev);
  if (workDate < todayLocal()) recomputeDaily(emp, workDate);
  return { capture: cap, event: ev, replay: false };
}

/* ------------------------------------------------------------------ */
/* Alerts                                                              */
/* ------------------------------------------------------------------ */

function alertsFor(d: DeviceDoc): DeviceAlert[] {
  if (d.status !== 'active' || !d.last_heartbeat) return [];
  const now = Date.now();
  const out: DeviceAlert[] = [];
  const base = { device_id: d.id, device_name: d.name, device_code: d.device_code, facility_name: facilityName(d.facility_id) };
  const add = (type: DeviceAlertType, severity: 'critical' | 'warning', message: string, since: string | null) => {
    const id = `${d.id}:${type}`;
    const ack = ac.acks().find((a) => a.id === id);
    out.push({ ...base, id, type, severity, message, since, acknowledged: !!ack, acknowledged_by: ack ? empById(ack.acknowledged_by)?.full_name ?? ack.acknowledged_by : null, acknowledged_at: ack?.acknowledged_at ?? null });
  };
  const hb = (now - Date.parse(d.last_heartbeat)) / MIN;
  if (hb > RULES.offline_after_minutes) add('offline', 'critical', `No heartbeat for ${Math.round(hb)} minutes. Staff should use the mobile app meanwhile.`, d.last_heartbeat);
  if (d.last_sync && (now - Date.parse(d.last_sync)) / MIN > RULES.stale_sync_minutes) add('stale_sync', 'warning', `Last successful sync ${Math.round((now - Date.parse(d.last_sync)) / MIN)} minutes ago.`, d.last_sync);
  if (d.pending_count > RULES.large_buffer) add('large_buffer', d.pending_count > 200 ? 'critical' : 'warning', `${d.pending_count} punches buffered on the device awaiting sync.`, d.last_sync);
  if (d.battery !== null && d.battery < RULES.low_battery) add('low_battery', 'warning', `Battery at ${d.battery}%. Connect the kiosk to power.`, null);
  if (versionLt(d.app_version, LATEST_DEVICE_VERSION)) add('outdated_version', 'warning', `Running ${d.app_version}; latest is ${LATEST_DEVICE_VERSION}. Capturing continues; schedule an update.`, null);
  return out;
}

/* ------------------------------------------------------------------ */
/* Registration                                                         */
/* ------------------------------------------------------------------ */

export function registerDeviceHandlers() {
  /* ---------------- Registry ---------------- */

  mock.get('/devices', (req) => {
    const c = start(req);
    c.require('devices.view');
    let items = ac.devices().filter((d) => deviceInScope(c, d));
    items.forEach(refreshSim);
    if (req.query.facility_id) items = items.filter((d) => d.facility_id === req.query.facility_id);
    if (req.query.type) items = items.filter((d) => d.type === req.query.type);
    if (req.query.status) items = items.filter((d) => d.status === req.query.status);
    if (req.query.q) items = items.filter((d) => textMatch(req.query.q, d.name, d.device_code, d.entry_point));
    return paginate(items.map(serializeDevice), { ...req.query, page_size: req.query.page_size ?? '50' });
  });

  mock.get('/devices/health', (req) => {
    const c = start(req);
    c.require('devices.view');
    const items = ac.devices().filter((d) => deviceInScope(c, d) && d.status !== 'decommissioned');
    items.forEach(refreshSim);
    const devices = items.map(serializeDevice);
    const countsBy = { online: 0, offline: 0, degraded: 0, never_seen: 0 };
    devices.forEach((d) => {
      if (d.health in countsBy) countsBy[d.health as keyof typeof countsBy]++;
    });
    const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const evs = ac.events().filter((e) => e.timestamp >= since && e.timestamp <= nowIso() && e.validation !== 'rejected');
    const channel_volume = (['kiosk', 'mobile', 'web', 'card'] as const).map((ch) => ({ channel: ch, count: evs.filter((e) => e.source === ch).length }));
    return { as_of: nowIso(), latest_version: LATEST_DEVICE_VERSION, devices, counts: countsBy, channel_volume };
  });

  mock.get('/devices/alerts', (req) => {
    const c = start(req);
    c.require('devices.view');
    const devs = ac.devices().filter((d) => deviceInScope(c, d));
    devs.forEach(refreshSim);
    let items = devs.flatMap(alertsFor);
    if (req.query.acknowledged === 'false') items = items.filter((a) => !a.acknowledged);
    items.sort((a, b) => Number(a.acknowledged) - Number(b.acknowledged) || (a.severity === b.severity ? 0 : a.severity === 'critical' ? -1 : 1));
    return items;
  });

  mock.post('/devices/alerts/:id/ack', (req) => {
    const c = start(req);
    c.require('devices.manage');
    const id = req.params.id!;
    if (!ac.acks().some((a) => a.id === id)) ac.acks().push({ id, acknowledged_by: c.employee.id, acknowledged_at: nowIso() });
    audit(c, 'device.alert.ack', 'device_alert', id);
    return { ok: true };
  });

  mock.get('/devices/:id', (req) => {
    const c = start(req);
    c.require('devices.view');
    const d = findDevice(c, req.params.id!);
    refreshSim(d);
    return serializeDevice(d);
  });

  mock.post('/devices', (req) => {
    const c = start(req);
    c.require('devices.manage');
    const b = req.body ?? {};
    const fe: Record<string, string> = {};
    if (!b.name || String(b.name).trim().length < 3) fe.name = 'Name is required';
    if (!b.device_code || !/^[A-Z0-9-]{3,24}$/i.test(String(b.device_code))) fe.device_code = '3–24 letters, digits or dashes';
    if (!['kiosk', 'reader', 'app'].includes(b.type)) fe.type = 'Choose a type';
    if (b.type !== 'app' && !b.facility_id) fe.facility_id = 'Facility is required';
    if (b.type !== 'app' && !b.entry_point) fe.entry_point = 'Entry point is required';
    if (b.type === 'app' && !b.assigned_employee_id) fe.assigned_employee_id = 'Assign the app install to an employee';
    if (Object.keys(fe).length) badRequest('Please fix the highlighted fields.', fe);
    const code = String(b.device_code).toUpperCase();
    if (ac.devices().some((d) => d.device_code === code)) conflict('DEVICE_CODE_EXISTS', 'A device with this code already exists.');
    if (c.scope === 'facility' && b.facility_id && b.facility_id !== c.employee.facility_id) throw new MockError(403, 'FORBIDDEN', 'You can only register devices for your facility.');
    const d: DeviceDoc = {
      id: newId('dev'),
      device_code: code,
      name: String(b.name).trim(),
      type: b.type,
      facility_id: b.type === 'app' ? null : b.facility_id,
      entry_point: b.type === 'app' ? null : String(b.entry_point).trim(),
      assigned_employee_id: b.type === 'app' ? b.assigned_employee_id : null,
      status: 'provisioned',
      token_hash: null,
      token_ref: null,
      token_issued_at: null,
      app_version: null,
      last_heartbeat: null,
      last_sync: null,
      pending_count: 0,
      battery: null,
      kiosk_config: b.type === 'kiosk' ? { identification_methods: ['pin', 'qr', 'card'], lockdown: true, display_photo: true, assigned_entry_point: String(b.entry_point ?? '').trim(), auto_reset_seconds: 6 } : null,
      sim: 'none',
      created_at: nowIso(),
      decommissioned_at: null,
    };
    ac.devices().unshift(d);
    const token = newToken(d);
    audit(c, 'device.registered', 'device', d.id, null, { name: d.name, type: d.type, facility_id: d.facility_id });
    audit(c, 'device.token.issued', 'device', d.id);
    return { device: serializeDevice(d), token };
  });

  mock.patch('/devices/:id', (req) => {
    const c = start(req);
    c.require('devices.manage');
    const d = findDevice(c, req.params.id!);
    if (d.status === 'decommissioned') conflict('DEVICE_REVOKED', 'Decommissioned devices cannot be edited.');
    const b = req.body ?? {};
    const before = { name: d.name, facility_id: d.facility_id, entry_point: d.entry_point, assigned_employee_id: d.assigned_employee_id };
    if (b.name !== undefined) {
      if (String(b.name).trim().length < 3) badRequest('Name is required.', { name: 'Required' });
      d.name = String(b.name).trim();
    }
    if (d.type !== 'app') {
      if (b.facility_id !== undefined) d.facility_id = b.facility_id;
      if (b.entry_point !== undefined) {
        d.entry_point = String(b.entry_point).trim();
        if (d.kiosk_config) d.kiosk_config.assigned_entry_point = d.entry_point;
      }
    } else if (b.assigned_employee_id !== undefined) d.assigned_employee_id = b.assigned_employee_id;
    audit(c, 'device.updated', 'device', d.id, before, { name: d.name, facility_id: d.facility_id, entry_point: d.entry_point, assigned_employee_id: d.assigned_employee_id });
    return serializeDevice(d);
  });

  mock.patch('/devices/:id/kiosk-config', (req) => {
    const c = start(req);
    c.require('devices.manage');
    const d = findDevice(c, req.params.id!);
    if (d.type !== 'kiosk') badRequest('Only kiosks have a kiosk configuration.');
    const b = req.body ?? {};
    const methods = (Array.isArray(b.identification_methods) ? b.identification_methods : []).filter((m: string) => ['pin', 'qr', 'card'].includes(m));
    if (!methods.length) badRequest('Enable at least one identification method.', { identification_methods: 'Required' });
    const secs = Number(b.auto_reset_seconds ?? 6);
    if (!(secs >= 3 && secs <= 30)) badRequest('Auto-reset must be between 3 and 30 seconds.', { auto_reset_seconds: '3–30' });
    const before = d.kiosk_config;
    d.kiosk_config = { identification_methods: methods, lockdown: !!b.lockdown, display_photo: !!b.display_photo, assigned_entry_point: String(b.assigned_entry_point ?? d.entry_point ?? '').trim(), auto_reset_seconds: secs };
    d.entry_point = d.kiosk_config.assigned_entry_point || d.entry_point;
    audit(c, 'kiosk.configured', 'device', d.id, before, d.kiosk_config);
    return serializeDevice(d);
  });

  mock.post('/devices/:id/token', (req) => {
    const c = start(req);
    c.require('devices.manage');
    const d = findDevice(c, req.params.id!);
    if (d.status === 'decommissioned') conflict('DEVICE_REVOKED', 'Decommissioned devices cannot receive a token.');
    const t = newToken(d);
    audit(c, 'device.token.rotated', 'device', d.id);
    return t;
  });

  mock.post('/devices/:id/decommission', (req) => {
    const c = start(req);
    c.require('devices.manage');
    const d = findDevice(c, req.params.id!);
    if (d.status === 'decommissioned') conflict('DEVICE_REVOKED', 'Device is already decommissioned.');
    const reason = String(req.body?.reason ?? '').trim();
    if (reason.length < 3) badRequest('A reason is required.', { reason: 'Required' });
    if (d.token_hash) revokedTokens().push({ id: d.token_hash, device_id: d.id, revoked_at: nowIso() });
    d.status = 'decommissioned';
    d.token_hash = null;
    d.token_ref = null;
    d.decommissioned_at = nowIso();
    d.sim = 'none';
    audit(c, 'device.decommissioned', 'device', d.id, { status: 'active' }, { status: 'decommissioned', reason });
    return serializeDevice(d);
  });

  mock.post('/devices/:id/resync', (req) => {
    const c = start(req);
    c.require('devices.manage');
    const d = findDevice(c, req.params.id!);
    if (d.status !== 'active') conflict('DEVICE_NOT_ACTIVE', 'Only active devices can be re-synced.');
    const offline = d.last_heartbeat && (Date.now() - Date.parse(d.last_heartbeat)) / MIN > RULES.offline_after_minutes;
    if (offline) throw new MockError(409, 'DEVICE_OFFLINE', 'The device is offline; the re-sync command is queued and will run when it reconnects.');
    d.last_sync = nowIso();
    d.pending_count = 0;
    if (d.sim === 'stale') d.sim = 'healthy';
    audit(c, 'device.sync.forced', 'device', d.id);
    return serializeDevice(d);
  });

  mock.post('/devices/:id/push-config', (req) => {
    const c = start(req);
    c.require('devices.manage');
    const d = findDevice(c, req.params.id!);
    audit(c, 'device.config.pushed', 'device', d.id);
    return { ok: true, message: `Configuration push queued for ${d.name}.` };
  });

  /* ---------------- Enrolment ---------------- */

  const serializeEnr = (e: EnrollDoc) => ({
    id: e.id,
    employee_id: e.employee_id,
    employee: empRef(e.employee_id),
    channel: e.channel,
    status: e.status === 'active' && e.locked_until && Date.parse(e.locked_until) > Date.now() ? 'locked' : e.status,
    pin_set: !!e.pin_hash,
    enrolled_at: e.enrolled_at,
    enrolled_by: empById(e.enrolled_by)?.full_name ?? e.enrolled_by,
    locked_until: e.locked_until,
  });

  const empScoped = (c: Ctx) => attEmployees().filter((e) => inScope(c, e) || c.scope === 'all');

  mock.get('/enrollments', (req) => {
    const c = start(req);
    c.require('devices.view');
    const ids = new Set(empScoped(c).map((e) => e.id));
    let items = ac.enrollments().filter((e) => ids.has(e.employee_id));
    if (req.query.channel) items = items.filter((e) => e.channel === req.query.channel);
    if (req.query.status) items = items.filter((e) => serializeEnr(e).status === req.query.status);
    if (req.query.q) items = items.filter((e) => {
      const emp = empById(e.employee_id);
      return textMatch(req.query.q, emp?.full_name, emp?.employee_code);
    });
    items = items.slice().sort((a, b) => b.enrolled_at.localeCompare(a.enrolled_at));
    return paginate(items.map(serializeEnr), req.query);
  });

  mock.get('/enrollments/coverage', (req) => {
    const c = start(req);
    c.require('devices.view');
    const emps = empScoped(c);
    const ids = new Set(emps.map((e) => e.id));
    const active = (ch: string) => new Set(ac.enrollments().filter((e) => e.channel === ch && e.status === 'active' && ids.has(e.employee_id)).map((e) => e.employee_id)).size;
    const cards = new Set(ac.cards().filter((x) => x.status === 'active' && ids.has(x.employee_id)).map((x) => x.employee_id)).size;
    const missingPin = emps.filter((e) => !ac.enrollments().some((x) => x.employee_id === e.id && x.channel === 'pin' && x.status === 'active')).map((e) => empRef(e.id));
    return { headcount: emps.length, channels: [{ channel: 'pin', enrolled: active('pin') }, { channel: 'qr', enrolled: active('qr') }, { channel: 'card', enrolled: cards }, { channel: 'mobile', enrolled: active('mobile') }, { channel: 'web', enrolled: active('web') }], missing_pin: missingPin };
  });

  mock.post('/enrollments', (req) => {
    const c = start(req);
    c.require('devices.manage');
    const b = req.body ?? {};
    const emp = empById(b.employee_id);
    if (!emp) badRequest('Choose an employee.', { employee_id: 'Required' });
    if (!inScope(c, emp)) throw new MockError(403, 'FORBIDDEN', 'Employee is outside your scope.');
    if (!['pin', 'qr', 'mobile', 'web'].includes(b.channel)) badRequest('Choose a channel.', { channel: 'Required' });
    if (b.channel === 'pin' && !/^\d{4,6}$/.test(String(b.pin ?? ''))) badRequest('PIN must be 4–6 digits.', { pin: '4–6 digits' });
    if (ac.enrollments().some((e) => e.employee_id === emp.id && e.channel === b.channel && e.status === 'active')) conflict('ALREADY_ENROLLED', 'Employee is already enrolled on this channel.');
    const doc: EnrollDoc = {
      id: newId('enr'),
      employee_id: emp.id,
      channel: b.channel,
      pin_hash: b.channel === 'pin' ? secretHash('pin', `${emp.id}:${b.pin}`) : null,
      qr_secret: b.channel === 'qr' ? `qs${Math.random().toString(36).slice(2, 10)}` : null,
      status: 'active',
      enrolled_at: nowIso(),
      enrolled_by: c.employee.id,
      failed_attempts: 0,
      locked_until: null,
    };
    ac.enrollments().unshift(doc);
    notify(c.employee.id, 'Enrolment complete', `${emp.full_name} enrolled on ${b.channel.toUpperCase()}.`, '/enrolment');
    notify(emp.id, 'You have been enrolled for attendance', `Channel: ${b.channel.toUpperCase()}`, '/me/attendance');
    audit(c, 'channel.enrolled', 'channel_enrollment', doc.id, null, { employee_id: emp.id, channel: b.channel });
    return serializeEnr(doc);
  });

  mock.post('/enrollments/:id/revoke', (req) => {
    const c = start(req);
    c.require('devices.manage');
    const e = ac.enrollments().find((x) => x.id === req.params.id);
    if (!e || !inScope(c, empById(e.employee_id))) notFound('Enrolment');
    if (e.status === 'revoked') conflict('ALREADY_REVOKED', 'Already revoked.');
    e.status = 'revoked';
    audit(c, 'channel.revoked', 'channel_enrollment', e.id, null, { reason: req.body?.reason });
    return serializeEnr(e);
  });

  mock.post('/enrollments/:id/reset-pin', (req) => {
    const c = start(req);
    c.require('devices.manage');
    const e = ac.enrollments().find((x) => x.id === req.params.id);
    if (!e || !inScope(c, empById(e.employee_id))) notFound('Enrolment');
    if (e.channel !== 'pin' || e.status !== 'active') badRequest('Only active PIN enrolments can be reset.');
    if (!/^\d{4,6}$/.test(String(req.body?.pin ?? ''))) badRequest('PIN must be 4–6 digits.', { pin: '4–6 digits' });
    e.pin_hash = secretHash('pin', `${e.employee_id}:${req.body.pin}`);
    e.failed_attempts = 0;
    e.locked_until = null;
    notify(e.employee_id, 'Kiosk PIN reset', 'Your kiosk PIN was reset by HR/IT.', '/me/attendance');
    audit(c, 'channel.pin_reset', 'channel_enrollment', e.id);
    return serializeEnr(e);
  });

  /* ---------------- Access cards ---------------- */

  const serializeCard = (x: CardDoc, full: boolean) => ({
    id: x.id,
    card_uid: full ? x.card_uid : maskCard(x.card_uid),
    employee_id: x.employee_id,
    employee: empRef(x.employee_id),
    status: x.status,
    issued_at: x.issued_at,
    revoked_at: x.revoked_at,
    revoke_reason: x.revoke_reason,
  });

  mock.get('/access-cards', (req) => {
    const c = start(req);
    c.require('devices.view');
    const ids = new Set(empScoped(c).map((e) => e.id));
    let items = ac.cards().filter((x) => ids.has(x.employee_id));
    if (req.query.status) items = items.filter((x) => x.status === req.query.status);
    if (req.query.q) items = items.filter((x) => {
      const emp = empById(x.employee_id);
      return textMatch(req.query.q, emp?.full_name, emp?.employee_code, x.card_uid);
    });
    items = items.slice().sort((a, b) => (a.status === b.status ? b.issued_at.localeCompare(a.issued_at) : a.status === 'active' ? -1 : 1));
    return paginate(items.map((x) => serializeCard(x, c.can('devices.manage'))), req.query);
  });

  mock.post('/access-cards', (req) => {
    const c = start(req);
    c.require('devices.manage');
    const b = req.body ?? {};
    const uid = String(b.card_uid ?? '').trim().toUpperCase();
    if (!/^[0-9A-F]{8,20}$/.test(uid)) badRequest('Card UID must be 8–20 hex characters.', { card_uid: 'Invalid UID' });
    const emp = empById(b.employee_id);
    if (!emp) badRequest('Choose an employee.', { employee_id: 'Required' });
    if (!inScope(c, emp)) throw new MockError(403, 'FORBIDDEN', 'Employee is outside your scope.');
    if (ac.cards().some((x) => x.card_uid === uid && x.status === 'active')) conflict('CARD_IN_USE', 'This card is already mapped to an active employee.');
    if (ac.cards().some((x) => x.card_uid === uid && x.status === 'revoked')) conflict('CARD_REVOKED', 'This card was revoked and cannot be re-used.');
    // Re-issue: one active card per employee — the old mapping is revoked.
    ac.cards()
      .filter((x) => x.employee_id === emp.id && x.status === 'active')
      .forEach((x) => {
        x.status = 'revoked';
        x.revoked_at = nowIso();
        x.revoke_reason = 'Replaced by re-issued card';
        audit(c, 'card.revoked', 'access_card', x.id, null, { reason: x.revoke_reason });
      });
    const doc = { id: newId('card'), card_uid: uid, employee_id: emp.id, status: 'active' as const, issued_at: nowIso(), revoked_at: null, revoke_reason: null };
    ac.cards().unshift(doc);
    notify(c.employee.id, 'Access card mapped', `${maskCard(uid)} → ${emp.full_name}`, '/enrolment');
    audit(c, 'card.mapped', 'access_card', doc.id, null, { employee_id: emp.id, card: maskCard(uid) });
    return serializeCard(doc, true);
  });

  mock.post('/access-cards/:uid/revoke', (req) => {
    const c = start(req);
    c.require('devices.manage');
    const key = req.params.uid!.toUpperCase();
    const x = ac.cards().find((k) => (k.card_uid.toUpperCase() === key || k.id === req.params.uid) && k.status === 'active');
    if (!x || !inScope(c, empById(x.employee_id))) notFound('Active card');
    const reason = String(req.body?.reason ?? '').trim();
    if (reason.length < 3) badRequest('A reason is required.', { reason: 'Required' });
    x.status = 'revoked';
    x.revoked_at = nowIso();
    x.revoke_reason = reason;
    audit(c, 'card.revoked', 'access_card', x.id, null, { reason });
    return serializeCard(x, true);
  });

  /* ---------------- Capture logs & quarantine ---------------- */

  mock.get('/capture/logs', (req) => {
    const c = start(req);
    c.require('devices.view');
    let items = ac.captures().filter((x) => {
      const d = x.device_id ? ac.devices().find((k) => k.id === x.device_id) : null;
      return !d || deviceInScope(c, d);
    });
    if (req.query.status) items = items.filter((x) => x.status === req.query.status);
    if (req.query.device_id) items = items.filter((x) => x.device_id === req.query.device_id);
    if (req.query.channel) items = items.filter((x) => x.channel === req.query.channel);
    if (req.query.q) items = items.filter((x) => {
      const emp = empById(x.employee_id);
      return textMatch(req.query.q, emp?.full_name, emp?.employee_code, x.client_punch_id, x.identifier_masked);
    });
    return paginate(items.map(serializeCapture), req.query);
  });

  mock.get('/capture/quarantine', (req) => {
    const c = start(req);
    c.require('devices.view');
    const resolved = req.query.resolved === 'true';
    const items = ac
      .captures()
      .filter((x) => (x.status === 'quarantined' || x.reason === 'CLOCK_SKEW') && (resolved ? !!x.resolution : !x.resolution))
      .filter((x) => {
        const d = x.device_id ? ac.devices().find((k) => k.id === x.device_id) : null;
        return !d || deviceInScope(c, d);
      });
    return paginate(items.map(serializeCapture), req.query);
  });

  mock.post('/capture/quarantine/:id/resolve', (req) => {
    const c = start(req);
    c.require('devices.manage');
    const cp = ac.captures().find((x) => x.id === req.params.id);
    if (!cp) notFound('Capture');
    if (cp.resolution) conflict('ALREADY_RESOLVED', 'This capture has already been resolved.');
    const action = req.body?.action === 'assign' ? 'assign' : 'discard';
    const note = String(req.body?.note ?? '').trim();
    if (note.length < 3) badRequest('A resolution note is required.', { note: 'Required' });
    let empId: string | null = null;
    if (action === 'assign') {
      const emp = empById(req.body?.employee_id);
      if (!emp) badRequest('Choose the employee this capture belongs to.', { employee_id: 'Required' });
      empId = emp.id;
      const workDate = workDateFor(emp, cp.device_time, cp.direction);
      if (isLocked(workDate, emp.facility_id)) throw new MockError(409, 'PERIOD_LOCKED', 'The attendance period for this capture is locked.');
      if (!cp.event_id) {
        const ev: EventDoc = {
          id: newId('ev'), employee_id: emp.id, timestamp: cp.device_time, work_date: workDate, direction: cp.direction, source: cp.channel, validation: 'accepted', reason_code: 'MANUAL_RESOLUTION',
          lat: null, lng: null, accuracy_m: null, mock_flag: false, fence_id: null, inside: null, distance_m: null, client_punch_id: cp.client_punch_id, device_id: cp.device_id, capture_id: cp.id,
          review_status: null, review_reason: null, reviewed_by: null, reviewed_at: null, approval_id: null,
        };
        ac.events().push(ev);
        cp.event_id = ev.id;
        recomputeDaily(emp, workDate);
      }
    }
    cp.resolution = { status: action === 'assign' ? 'resolved' : 'discarded', employee_id: empId, note, by: c.employee.id, at: nowIso() };
    audit(c, `capture.quarantine.${cp.resolution.status}`, 'capture_log', cp.id, null, cp.resolution);
    return serializeCapture(cp);
  });

  /* ---------------- Public kiosk API (device token) ---------------- */

  mock.get('/kiosk/session', (req) => {
    ensureSeeded();
    const d = authDevice(req.query.token);
    if (d.type !== 'kiosk') throw new MockError(403, 'FORBIDDEN', 'This token does not belong to a kiosk.');
    return {
      device: { id: d.id, name: d.name, device_code: d.device_code, facility_name: facilityName(d.facility_id), entry_point: d.entry_point },
      config: d.kiosk_config,
      server_time: nowIso(),
      org_name: env.appName,
    };
  });

  mock.post('/kiosk/heartbeat', (req) => {
    ensureSeeded();
    const d = authDevice(req.body?.token);
    d.last_heartbeat = nowIso();
    if (d.status === 'provisioned') d.status = 'active';
    if (d.sim === 'none' || d.sim === 'offline') d.sim = 'healthy';
    d.pending_count = Math.max(0, Number(req.body?.pending_count ?? 0));
    if (req.body?.app_version) d.app_version = String(req.body.app_version);
    if (typeof req.body?.battery === 'number') d.battery = Math.round(req.body.battery);
    if (!d.pending_count) d.last_sync = nowIso();
    return { server_time: nowIso(), config: d.kiosk_config, status: d.status };
  });

  mock.post('/kiosk/identify', (req) => {
    ensureSeeded();
    const d = authDevice(req.body?.token);
    const emp = identifyEmployee(d, req.body);
    const tok = `idt_${crypto.randomUUID().slice(0, 18)}`;
    identifyTokens.set(tok, { employee_id: emp.id, device_id: d.id, exp: Date.now() + 90_000 });
    const today = todayLocal();
    const code = shiftCodeFor(emp, today);
    const evs = ac.events().filter((e) => e.employee_id === emp.id && e.timestamp <= nowIso() && e.validation !== 'rejected').sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    const last = evs[0];
    const recentLast = last && Date.now() - Date.parse(last.timestamp) < 16 * 3600_000 ? last : null;
    return {
      identify_token: tok,
      employee: { id: emp.id, name: emp.full_name, employee_code: emp.employee_code, department: deptName(emp.department_id), designation: (col.designations() as any[]).find((x) => x.id === emp.designation_id)?.name, photo_url: d.kiosk_config?.display_photo ? emp.photo_url : null },
      shift: code ? SHIFTS[code] : null,
      next_direction: recentLast?.direction === 'in' ? 'out' : 'in',
      last_punch: recentLast ? { direction: recentLast.direction, timestamp: recentLast.timestamp } : null,
    };
  });

  mock.post('/kiosk/punch', (req) => {
    ensureSeeded();
    const b = req.body ?? {};
    const d = authDevice(b.token);
    const idt = identifyTokens.get(String(b.identify_token ?? ''));
    if (!idt || idt.device_id !== d.id || idt.exp < Date.now()) throw new MockError(401, 'IDENTIFY_FAILED', 'Identification expired. Please identify again.');
    if (b.direction !== 'in' && b.direction !== 'out') badRequest('Direction must be in or out.');
    if (!b.client_punch_id) badRequest('client_punch_id is required.');
    const emp = empById(idt.employee_id)!;
    const r = ingestKioskPunch(d, emp, b.direction, String(b.client_punch_id), b.device_time);
    identifyTokens.delete(String(b.identify_token));
    const v = r.event?.validation ?? 'accepted';
    return {
      capture_id: r.capture.id,
      status: r.capture.status,
      validation: v,
      direction: b.direction,
      timestamp: r.event?.timestamp ?? r.capture.server_time,
      employee_name: emp.full_name,
      message:
        r.capture.status === 'duplicate'
          ? `Already punched ${b.direction} a moment ago — no new entry created.`
          : v === 'flagged'
            ? 'Punch recorded and sent to your manager for review.'
            : `Punch ${b.direction === 'in' ? 'in' : 'out'} recorded.`,
    };
  });

  /** Batch upload of buffered kiosk punches; per-item ack so the kiosk only clears acknowledged items. */
  mock.post('/kiosk/sync', (req) => {
    ensureSeeded();
    const d = authDevice(req.body?.token);
    const punches: any[] = Array.isArray(req.body?.punches) ? req.body.punches : [];
    const results = punches.map((p) => {
      try {
        const emp = identifyEmployee(d, p.identify ?? {});
        const r = ingestKioskPunch(d, emp, p.direction === 'out' ? 'out' : 'in', String(p.client_punch_id), p.device_time);
        return { client_punch_id: p.client_punch_id, status: r.capture.status };
      } catch (e) {
        if (e instanceof MockError) {
          if (e.code === 'PERIOD_LOCKED' || e.code === 'UNMAPPED_CARD') return { client_punch_id: p.client_punch_id, status: 'quarantined', error: e.code };
          const cap: CaptureDoc = {
            id: newId('cap'), client_punch_id: String(p.client_punch_id), device_id: d.id, channel: 'kiosk', employee_id: null, direction: p.direction === 'out' ? 'out' : 'in', device_time: p.device_time ?? nowIso(), server_time: nowIso(),
            dedup_key: null, status: 'quarantined', reason: e.code, identifier_masked: p.identify?.employee_code ? `Code ${p.identify.employee_code}` : null, clock_skew_s: 0, event_id: null, resolution: null,
          };
          ac.captures().unshift(cap);
          return { client_punch_id: p.client_punch_id, status: 'quarantined', error: e.code };
        }
        throw e;
      }
    });
    d.last_sync = nowIso();
    d.pending_count = 0;
    return { results };
  });
}
