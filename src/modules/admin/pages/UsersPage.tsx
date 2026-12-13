import { OneTimeLoginModal, type OneTimeLogin } from '@/components/OneTimeLoginModal';
import { useEffect, useMemo, useState } from 'react';
import { KeyRound, Lock, LockOpen, Mail, Plus, ShieldCheck, ShieldOff, UserCog, UserPlus, Users, UserX } from 'lucide-react';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  CardHeader,
  Checkbox,
  ConfirmDialog,
  DataTable,
  DescriptionList,
  Drawer,
  EmptyState,
  Field,
  FilterBar,
  FormGrid,
  Input,
  Modal,
  PageHeader,
  SearchInput,
  Select,
  StatusBadge,
  type Column,
} from '@/components/ui';
import { toOptions, useFacilities } from '@/api/lookups';
import { ROLE_LABELS, ROLE_PERMISSIONS, type RoleCode } from '@/auth/rbac';
import { usePermissions } from '@/auth/store';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { formatDateTime, fromNow, titleCase } from '@/lib/utils';
import { fieldErrorsOf, K, useAdminMutation, useAdminUsers, useEligibleEmployees, useGrantorPermissions, useRoles, userApi, type RoleAssignment } from '../api';
import { AdminCrumbs, ConflictBanner } from '../components/common';
import { grantorHolds } from '../lib/permissions';
import type { AdminRole, AdminUser } from '../types';

const SCOPES = [
  { value: 'all', label: 'All — whole organisation' },
  { value: 'facility', label: 'Facility — selected facilities' },
  { value: 'department', label: 'Department — own department' },
  { value: 'self', label: 'Self — own records only' },
];

const STATUS_TONE = { active: 'green', locked: 'purple', disabled: 'red' } as const;

export default function UsersPage() {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [role, setRole] = useState('');
  const [facility, setFacility] = useState('');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  useEffect(() => setPage(1), [q, status, role, facility]);
  const { data, isLoading, error, refetch } = useAdminUsers({ q: q || undefined, status: status || undefined, role: role || undefined, facility_id: facility || undefined, page, page_size: 15 });
  const roles = useRoles();
  const facs = useFacilities();
  const selected = data?.items.find((u) => u.id === selectedId) ?? null;

  const columns: Column<AdminUser>[] = [
    {
      key: 'user',
      header: 'User',
      cell: (u) => (
        <div className="flex items-center gap-3">
          <Avatar name={u.employee?.name ?? u.username} size="sm" />
          <div className="min-w-0">
            <p className="truncate font-medium text-ink">{u.employee?.name ?? u.username}</p>
            <p className="truncate text-xs text-ink-muted">
              {u.username} · {u.employee?.employee_code ?? 'no employee link'}
            </p>
          </div>
        </div>
      ),
    },
    {
      key: 'roles',
      header: 'Roles',
      cell: (u) => (
        <div className="flex max-w-xs flex-wrap gap-1">
          {u.role_labels.map((r) => (
            <Badge key={r} tone={r === 'Super Admin' ? 'red' : 'blue'}>
              {r}
            </Badge>
          ))}
        </div>
      ),
    },
    {
      key: 'scope',
      header: 'Data scope',
      cell: (u) => (
        <span className="text-xs">
          {titleCase(u.data_scope)}
          {u.facility_scope.length > 0 && <span className="text-ink-muted"> · {u.facility_scope.map((f) => facs.data?.find((x) => x.id === f)?.code ?? f).join(', ')}</span>}
        </span>
      ),
    },
    { key: 'mfa', header: 'MFA', cell: (u) => (u.mfa_enabled ? <StatusBadge status="enabled" tone="green" label="On" /> : <StatusBadge status="off" tone="gray" label="Off" />) },
    { key: 'login', header: 'Last login', cell: (u) => <span className="text-xs" title={formatDateTime(u.last_login_at)}>{u.last_login_at ? fromNow(u.last_login_at) : 'Never'}</span> },
    { key: 'status', header: 'Status', cell: (u) => <StatusBadge status={u.status} tone={STATUS_TONE[u.status]} /> },
  ];

  const roleFilterOptions = (roles.data ?? []).map((r) => ({ value: r.id, label: r.system ? r.name : `${r.name} (custom)` }));

  return (
    <div>
      <PageHeader
        breadcrumbs={<AdminCrumbs items={[{ label: 'Users' }]} />}
        title="Users"
        subtitle="Accounts linked to Core HR employees. Assign roles and data scope, manage MFA and access. Users never see passwords here — resets send a secure link."
        actions={
          <Button icon={<UserPlus className="h-4 w-4" />} onClick={() => setCreating(true)}>
            Create user
          </Button>
        }
      />
      <FilterBar>
        <SearchInput value={q} onChange={setQ} placeholder="Name, code, username, email" className="w-64" />
        <Select value={role} onChange={(e) => setRole(e.target.value)} placeholder="All roles" options={roleFilterOptions} aria-label="Role" />
        <Select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          placeholder="All statuses"
          options={[
            { value: 'active', label: 'Active' },
            { value: 'locked', label: 'Locked' },
            { value: 'disabled', label: 'Disabled' },
          ]}
          aria-label="Status"
        />
        <Select value={facility} onChange={(e) => setFacility(e.target.value)} placeholder="All facilities" options={toOptions(facs.data)} aria-label="Facility" />
      </FilterBar>
      <DataTable
        columns={columns}
        rows={data?.items}
        rowKey={(u) => u.id}
        loading={isLoading}
        error={error ? apiErrorMessage(error) : null}
        onRetry={() => refetch()}
        onRowClick={(u) => setSelectedId(u.id)}
        page={page}
        pageSize={data?.page_size}
        total={data?.total}
        onPageChange={setPage}
        empty={<EmptyState icon={Users} title="No users match" description="Adjust filters or create a user for an employee." action={<Button onClick={() => setCreating(true)}>Create user</Button>} />}
      />
      {selected && <UserDrawer user={selected} roles={roles.data ?? []} onClose={() => setSelectedId(null)} />}
      {creating && <CreateUserModal roles={roles.data ?? []} onClose={() => setCreating(false)} onCreated={(u) => setSelectedId(u.id)} />}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Role & scope picker (shared by create + edit)                       */
/* ------------------------------------------------------------------ */
function useGrantable() {
  const perms = useGrantorPermissions();
  return (r: AdminRole) => r.permissions.every((p) => (p === '*' ? perms.has('*') : grantorHolds(perms, p)));
}

function RoleScopeEditor({ value, onChange, roles, errors }: { value: RoleAssignment; onChange: (v: RoleAssignment) => void; roles: AdminRole[]; errors?: Record<string, string> }) {
  const facs = useFacilities();
  const grantable = useGrantable();
  const system = roles.filter((r) => r.system);
  const custom = roles.filter((r) => !r.system);
  const toggle = (list: string[], id: string, on: boolean) => (on ? [...list, id] : list.filter((x) => x !== id));
  const roleRow = (r: AdminRole, checked: boolean, onToggle: (on: boolean) => void) => {
    const canGrant = grantable(r);
    const disabled = (!canGrant && !checked) || (!r.active && !checked);
    return (
      <li key={r.id} className="flex items-start justify-between gap-2 py-1.5">
        <Checkbox
          checked={checked}
          disabled={disabled}
          onChange={(e) => onToggle(e.target.checked)}
          label={
            <span>
              <span className="font-medium text-ink">{r.name}</span>
              {r.description && <span className="block text-xs text-ink-muted">{r.description}</span>}
            </span>
          }
        />
        <div className="flex shrink-0 gap-1">
          {!r.active && <Badge tone="gray">Deactivated</Badge>}
          {!canGrant && (
            <Badge tone="amber" icon={<Lock className="h-3 w-3" aria-hidden />}>
              Exceeds your permissions
            </Badge>
          )}
        </div>
      </li>
    );
  };
  return (
    <div className="space-y-4">
      <div>
        <p className="mb-1 text-xs font-medium text-ink-soft">Standard roles {errors?.roles && <span className="text-red-600">— {errors.roles}</span>}</p>
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 px-3">
          {system.map((r) => roleRow(r, value.roles.includes(r.id), (on) => onChange({ ...value, roles: toggle(value.roles, r.id, on) })))}
        </ul>
      </div>
      {custom.length > 0 && (
        <div>
          <p className="mb-1 text-xs font-medium text-ink-soft">Custom roles</p>
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 px-3">
            {custom.map((r) => roleRow(r, value.custom_role_ids.includes(r.id), (on) => onChange({ ...value, custom_role_ids: toggle(value.custom_role_ids, r.id, on) })))}
          </ul>
        </div>
      )}
      <FormGrid>
        <Field label="Data scope" hint="Narrows which records the user's roles can see.">
          <Select value={value.data_scope} onChange={(e) => onChange({ ...value, data_scope: e.target.value })} options={SCOPES} />
        </Field>
        <Field label="Facility scope" error={errors?.facility_scope} hint={value.data_scope === 'facility' ? 'Required for facility scope.' : 'Optional restriction.'}>
          <div className="space-y-1 rounded-lg border border-slate-200 p-2">
            {(facs.data ?? []).map((f) => (
              <Checkbox key={f.id} checked={value.facility_scope.includes(f.id)} onChange={(e) => onChange({ ...value, facility_scope: toggle(value.facility_scope, f.id, e.target.checked) })} label={`${f.name} (${f.code})`} />
            ))}
          </div>
        </Field>
      </FormGrid>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* User drawer                                                         */
/* ------------------------------------------------------------------ */
type Action = { kind: 'lock' | 'unlock' | 'disable' | 'enable' | 'reset' | 'mfa_on' | 'mfa_off' | 'roles' } | null;

function UserDrawer({ user, roles, onClose }: { user: AdminUser; roles: AdminRole[]; onClose: () => void }) {
  const { user: me } = usePermissions();
  const isSelf = me?.id === user.id;
  const initial: RoleAssignment = { roles: user.roles, custom_role_ids: user.custom_role_ids, data_scope: user.data_scope, facility_scope: user.facility_scope };
  const [assign, setAssign] = useState<RoleAssignment>(initial);
  const [action, setAction] = useState<Action>(null);
  const [err, setErr] = useState<unknown>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  useEffect(() => {
    setAssign({ roles: user.roles, custom_role_ids: user.custom_role_ids, data_scope: user.data_scope, facility_scope: user.facility_scope });
  }, [user.id, user.version]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = JSON.stringify(assign) !== JSON.stringify(initial);
  const inv = [K.users, K.roles];
  const done = () => {
    setAction(null);
    setErr(null);
    setFe({});
  };

  const saveRoles = useAdminMutation(() => userApi.assignRoles(user.id, { ...assign, version: user.version }), {
    invalidate: inv,
    success: 'Roles & scope updated',
    quietCodes: ['validation_error', 'PERMISSION_EXCEEDS_GRANTOR', 'SELF_ROLE_CHANGE', 'LAST_SUPER_ADMIN', 'ROLE_INACTIVE'],
    onSuccess: done,
    onError: (e) => {
      setErr(e);
      setFe(fieldErrorsOf(e));
      setAction(null);
    },
  });
  const status = useAdminMutation((p: { status: AdminUser['status']; reason?: string }) => userApi.setStatus(user.id, { ...p, version: user.version }), {
    invalidate: inv,
    success: (u) => `Account ${u.status === 'active' ? 'active' : u.status}`,
    onSuccess: done,
  });
  const reset = useAdminMutation(() => userApi.resetPassword(user.id), { invalidate: inv, success: (r) => r.message, onSuccess: (r) => (done(), setLogin(r.login ?? null)) });
  const [login, setLogin] = useState<OneTimeLogin | null>(null);
  const mfa = useAdminMutation((enabled: boolean) => userApi.setMfa(user.id, { enabled, version: user.version }), {
    invalidate: inv,
    success: (u) => (u.mfa_enabled ? 'MFA enabled — enrolment required at next sign-in' : 'MFA disabled'),
    onSuccess: done,
  });

  const changes = useMemo(() => {
    const label = (id: string) => ROLE_LABELS[id as RoleCode] ?? roles.find((r) => r.id === id)?.name ?? id;
    const before = [...initial.roles, ...initial.custom_role_ids];
    const after = [...assign.roles, ...assign.custom_role_ids];
    return { added: after.filter((x) => !before.includes(x)).map(label), removed: before.filter((x) => !after.includes(x)).map(label) };
  }, [assign, initial, roles]);

  const errCode = apiErrorCode(err);
  const loading = saveRoles.isPending || status.isPending || reset.isPending || mfa.isPending;

  return (
    <Drawer
      open
      onClose={onClose}
      width="lg"
      title={user.employee?.name ?? user.username}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button disabled={!dirty || isSelf} onClick={() => setAction({ kind: 'roles' })} icon={<UserCog className="h-4 w-4" />}>
            Save roles & scope
          </Button>
        </>
      }
    >
      <OneTimeLoginModal login={login} title="New one-time password" onClose={() => setLogin(null)} />
      <div className="space-y-5">
        <ConflictBanner error={err} invalidate={inv} />
        {errCode && errCode !== 'VERSION_CONFLICT' && (
          <Alert tone="red" title={errCode === 'PERMISSION_EXCEEDS_GRANTOR' ? 'Permission exceeds yours' : undefined}>
            {apiErrorMessage(err)}
          </Alert>
        )}
        <div className="flex items-center gap-3">
          <Avatar name={user.employee?.name ?? user.username} size="lg" />
          <div>
            <p className="font-semibold text-ink">{user.employee?.name ?? user.username}</p>
            <p className="text-sm text-ink-muted">
              {user.employee?.designation} · {user.employee?.department}
            </p>
            <div className="mt-1 flex gap-1">
              <StatusBadge status={user.status} tone={STATUS_TONE[user.status]} />
              {user.mfa_enabled && <Badge tone="green">MFA on</Badge>}
            </div>
          </div>
        </div>
        <DescriptionList
          items={[
            { label: 'Username', value: <span className="font-mono">{user.username}</span> },
            { label: 'Email', value: user.email },
            { label: 'Employee code', value: user.employee?.employee_code },
            { label: 'Employee status', value: user.employee?.status ? <StatusBadge status={user.employee.status} /> : '—' },
            { label: 'Last login', value: user.last_login_at ? formatDateTime(user.last_login_at) : 'Never' },
            { label: 'Password reset link sent', value: user.password_reset_sent_at ? formatDateTime(user.password_reset_sent_at) : '—' },
          ]}
        />

        <Card>
          <CardHeader title="Access" subtitle={isSelf ? 'You cannot change your own access.' : undefined} />
          <div className="flex flex-wrap gap-2">
            {user.status === 'locked' ? (
              <Button size="sm" variant="outline" icon={<LockOpen className="h-3.5 w-3.5" />} onClick={() => setAction({ kind: 'unlock' })}>
                Unlock
              </Button>
            ) : (
              user.status === 'active' && (
                <Button size="sm" variant="outline" icon={<Lock className="h-3.5 w-3.5" />} disabled={isSelf} onClick={() => setAction({ kind: 'lock' })}>
                  Lock
                </Button>
              )
            )}
            {user.status === 'disabled' ? (
              <Button size="sm" variant="outline" icon={<ShieldCheck className="h-3.5 w-3.5" />} onClick={() => setAction({ kind: 'enable' })}>
                Enable account
              </Button>
            ) : (
              <Button size="sm" variant="outline" icon={<UserX className="h-3.5 w-3.5" />} disabled={isSelf} onClick={() => setAction({ kind: 'disable' })}>
                Disable account
              </Button>
            )}
            <Button size="sm" variant="outline" icon={<Mail className="h-3.5 w-3.5" />} disabled={user.status === 'disabled'} onClick={() => setAction({ kind: 'reset' })}>
              Send password reset link
            </Button>
            {user.mfa_enabled ? (
              <Button size="sm" variant="outline" icon={<ShieldOff className="h-3.5 w-3.5" />} onClick={() => setAction({ kind: 'mfa_off' })}>
                Disable MFA
              </Button>
            ) : (
              <Button size="sm" variant="outline" icon={<KeyRound className="h-3.5 w-3.5" />} onClick={() => setAction({ kind: 'mfa_on' })}>
                Require MFA
              </Button>
            )}
          </div>
        </Card>

        <Card>
          <CardHeader title="Roles & data scope" subtitle="Permissions you don't hold can't be granted (PERMISSION_EXCEEDS_GRANTOR)." />
          <fieldset disabled={isSelf}>
            <RoleScopeEditor value={assign} onChange={setAssign} roles={roles} errors={fe} />
          </fieldset>
        </Card>
      </div>

      <ConfirmDialog
        open={action?.kind === 'roles'}
        onClose={() => setAction(null)}
        loading={loading}
        onConfirm={() => saveRoles.mutate(undefined)}
        title="Change roles & scope?"
        confirmLabel="Apply changes"
        message={
          <div className="space-y-2">
            {changes.added.length > 0 && <p>Grant: <strong>{changes.added.join(', ')}</strong></p>}
            {changes.removed.length > 0 && <p>Remove: <strong>{changes.removed.join(', ')}</strong></p>}
            {assign.data_scope !== initial.data_scope && <p>Data scope: {titleCase(initial.data_scope)} → <strong>{titleCase(assign.data_scope)}</strong></p>}
            <p className="text-xs text-ink-muted">Takes effect on the user's next request. The change is audited (user.role.assigned).</p>
          </div>
        }
      />
      <ConfirmDialog
        open={action?.kind === 'lock' || action?.kind === 'disable'}
        onClose={() => setAction(null)}
        loading={loading}
        tone="danger"
        requireReason
        title={action?.kind === 'lock' ? 'Lock this account?' : 'Disable this account?'}
        confirmLabel={action?.kind === 'lock' ? 'Lock' : 'Disable'}
        message={action?.kind === 'lock' ? 'The user is signed out and cannot sign in until unlocked.' : 'The user loses all access (e.g. on separation). History is kept.'}
        onConfirm={(reason) => status.mutate({ status: action?.kind === 'lock' ? 'locked' : 'disabled', reason })}
      />
      <ConfirmDialog
        open={action?.kind === 'unlock' || action?.kind === 'enable'}
        onClose={() => setAction(null)}
        loading={loading}
        tone="success"
        title={action?.kind === 'unlock' ? 'Unlock account?' : 'Enable account?'}
        confirmLabel={action?.kind === 'unlock' ? 'Unlock' : 'Enable'}
        message="The user can sign in again with their existing password and roles."
        onConfirm={() => status.mutate({ status: 'active' })}
      />
      <ConfirmDialog
        open={action?.kind === 'reset'}
        onClose={() => setAction(null)}
        loading={loading}
        title="Send password reset link?"
        confirmLabel="Send link"
        message={`A one-time link (valid 30 minutes) is emailed to ${user.email}. The current password keeps working until it is changed.`}
        onConfirm={() => reset.mutate(undefined)}
      />
      <ConfirmDialog
        open={action?.kind === 'mfa_on' || action?.kind === 'mfa_off'}
        onClose={() => setAction(null)}
        loading={loading}
        tone={action?.kind === 'mfa_off' ? 'danger' : 'primary'}
        title={action?.kind === 'mfa_on' ? 'Require MFA for this user?' : 'Disable MFA for this user?'}
        confirmLabel={action?.kind === 'mfa_on' ? 'Require MFA' : 'Disable MFA'}
        message={action?.kind === 'mfa_on' ? 'They will enrol an OTP method at next sign-in.' : 'This weakens account security. Blocked if the security policy requires MFA for this user.'}
        onConfirm={() => mfa.mutate(action?.kind === 'mfa_on')}
      />
    </Drawer>
  );
}

/* ------------------------------------------------------------------ */
/* Create user                                                         */
/* ------------------------------------------------------------------ */
function CreateUserModal({ roles, onClose, onCreated }: { roles: AdminRole[]; onClose: () => void; onCreated: (u: AdminUser) => void }) {
  const [q, setQ] = useState('');
  const eligible = useEligibleEmployees(q, true);
  const [employeeId, setEmployeeId] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [mfaOn, setMfaOn] = useState(false);
  const [assign, setAssign] = useState<RoleAssignment>({ roles: ['employee'], custom_role_ids: [], data_scope: 'self', facility_scope: [] });
  const [fe, setFe] = useState<Record<string, string>>({});
  const [err, setErr] = useState<unknown>(null);
  const emp = eligible.data?.find((e) => e.id === employeeId);

  const create = useAdminMutation(() => userApi.create({ employee_id: employeeId, username, email, mfa_enabled: mfaOn, ...assign }), {
    invalidate: [K.users, K.roles],
    success: 'User created — invitation link emailed',
    quietCodes: ['validation_error', 'DUPLICATE_USERNAME', 'USER_EXISTS', 'PERMISSION_EXCEEDS_GRANTOR'],
    onSuccess: (u) => {
      onClose();
      onCreated(u);
    },
    onError: (e) => {
      setErr(e);
      setFe(fieldErrorsOf(e));
    },
  });

  // ROLE_PERMISSIONS is read here only to explain what "General Employee" grants.
  const selfCount = ROLE_PERMISSIONS.employee.length;

  return (
    <Modal
      open
      onClose={onClose}
      size="xl"
      title="Create user"
      description="Link a login to an existing employee. They receive an email link to set a password."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={<Plus className="h-4 w-4" />} loading={create.isPending} disabled={!employeeId || !username || !email} onClick={() => create.mutate(undefined)}>
            Create user
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        {!!err && apiErrorCode(err) !== 'validation_error' && <Alert tone="red">{apiErrorMessage(err)}</Alert>}
        <FormGrid>
          <Field label="Employee" required error={fe.employee_id} hint="Only employees without an account are listed.">
            <div className="flex gap-2">
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search…" className="w-32 shrink-0" aria-label="Search employees" />
              <Select
                value={employeeId}
                onChange={(e) => {
                  const id = e.target.value;
                  setEmployeeId(id);
                  const em = eligible.data?.find((x) => x.id === id);
                  if (em) {
                    setEmail(em.work_email);
                    setUsername(em.work_email.split('@')[0]!.replace(/[^a-z0-9._-]/gi, '').toLowerCase());
                  }
                }}
                placeholder={eligible.isLoading ? 'Loading…' : eligible.data?.length ? 'Select employee' : 'No eligible employees'}
                options={(eligible.data ?? []).map((e) => ({ value: e.id, label: `${e.name} · ${e.employee_code}` }))}
              />
            </div>
          </Field>
          <div className="text-sm text-ink-muted">{emp && `${emp.designation ?? ''} · ${emp.department ?? ''}`}</div>
          <Field label="Username" required error={fe.username}>
            <Input value={username} onChange={(e) => setUsername(e.target.value.toLowerCase())} invalid={!!fe.username} />
          </Field>
          <Field label="Email" required error={fe.email}>
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} invalid={!!fe.email} />
          </Field>
        </FormGrid>
        <Checkbox checked={mfaOn} onChange={(e) => setMfaOn(e.target.checked)} label="Require MFA from first sign-in" />
        <RoleScopeEditor value={assign} onChange={setAssign} roles={roles} errors={fe} />
        <p className="text-xs text-ink-muted">General Employee grants {selfCount} self-service permissions. At least one standard role is required.</p>
      </div>
    </Modal>
  );
}
