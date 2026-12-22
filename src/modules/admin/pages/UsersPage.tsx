import { OneTimeLoginModal, type OneTimeLogin } from '@/components/OneTimeLoginModal';
import { useEffect, useMemo, useState } from 'react';
import { Check, Copy, KeyRound, Lock, LockOpen, Mail, Pencil, Plus, Send, ShieldCheck, ShieldOff, UserCog, Users, UserX, XCircle } from 'lucide-react';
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
  Tabs,
  type Column,
} from '@/components/ui';
import { toOptions, useFacilities } from '@/api/lookups';
import { ROLE_LABELS, ROLE_PERMISSIONS, type RoleCode } from '@/auth/rbac';
import { usePermissions } from '@/auth/store';
import { isBackend } from '@/lib/backend';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { cn, formatDate, formatDateTime, fromNow, titleCase } from '@/lib/utils';
import {
  fieldErrorsOf,
  inviteApi,
  K,
  useAdminMutation,
  useAdminUsers,
  useEligibleEmployees,
  useGrantorPermissions,
  useInvites,
  useRoles,
  userApi,
  type RoleAssignment,
  type UserInvite,
} from '../api';
import { AdminCrumbs, ConflictBanner } from '../components/common';
import { grantorHolds } from '../lib/permissions';
import type { AdminRole, AdminUser } from '../types';

const SCOPES = [
  { value: 'all', label: 'All — whole organisation' },
  { value: 'facility', label: 'Facility — selected facilities' },
  { value: 'department', label: 'Department — own department' },
  { value: 'self', label: 'Self — own records only' },
];

const STATUS_TONE = { active: 'green', pending: 'amber', locked: 'purple', disabled: 'red' } as const;
const STATUS_LABEL = { active: 'Active', pending: 'Pending', locked: 'Locked', disabled: 'Disabled' } as const;

const displayName = (u: AdminUser) => u.employee?.name ?? u.name ?? u.username;

export default function UsersPage() {
  const [tab, setTab] = useState<'users' | 'invites'>('users');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [role, setRole] = useState('');
  const [facility, setFacility] = useState('');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [roleEdit, setRoleEdit] = useState<AdminUser | null>(null);
  const [creating, setCreating] = useState(false);
  const [inviting, setInviting] = useState(false);
  useEffect(() => setPage(1), [q, status, role, facility]);
  const { data, isLoading, error, refetch } = useAdminUsers({ q: q || undefined, status: status || undefined, role: role || undefined, facility_id: facility || undefined, page, page_size: 15 });
  const openInvites = useInvites('open');
  const roles = useRoles();
  const facs = useFacilities();
  const { user: me } = usePermissions();
  const selected = data?.items.find((u) => u.id === selectedId) ?? null;

  const columns: Column<AdminUser>[] = [
    {
      key: 'user',
      header: 'User Name',
      cell: (u) => (
        <div className="flex items-center gap-3">
          <Avatar name={displayName(u)} size="sm" />
          <div className="min-w-0">
            <p className="truncate font-medium text-ink">{displayName(u)}</p>
            <p className="truncate text-xs text-ink-muted">{u.employee?.employee_code ?? 'Not an employee'}</p>
          </div>
        </div>
      ),
    },
    { key: 'email', header: 'Email', cell: (u) => <span className="break-all text-sm">{u.email}</span> },
    {
      key: 'roles',
      header: 'User Type (Role)',
      cell: (u) => (
        <div className="flex max-w-xs items-start gap-1.5">
          <div className="flex flex-wrap gap-1">
            {u.role_labels.length ? (
              u.role_labels.map((r) => (
                <Badge key={r} tone={r === 'Super Admin' ? 'red' : 'blue'}>
                  {r}
                </Badge>
              ))
            ) : (
              <span className="text-xs text-ink-muted">No role</span>
            )}
          </div>
          {me?.id !== u.id && (
            <button
              type="button"
              className="shrink-0 rounded p-1 text-ink-muted hover:bg-slate-100 hover:text-brand-700"
              title="Change role"
              aria-label={`Change role of ${displayName(u)}`}
              onClick={(e) => {
                e.stopPropagation();
                setRoleEdit(u);
              }}
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      ),
    },
    { key: 'since', header: 'User Since', cell: (u) => <span className="text-xs">{u.created_at ? formatDate(u.created_at) : '—'}</span> },
    { key: 'login', header: 'Last login', cell: (u) => <span className="text-xs" title={formatDateTime(u.last_login_at)}>{u.last_login_at ? fromNow(u.last_login_at) : 'Never'}</span> },
    { key: 'status', header: 'Status', cell: (u) => <StatusBadge status={u.status} tone={STATUS_TONE[u.status]} label={STATUS_LABEL[u.status]} /> },
  ];

  const roleFilterOptions = (roles.data ?? []).map((r) => ({ value: r.id, label: r.system ? r.name : `${r.name} (custom)` }));
  const openAdd = () => (isBackend ? setInviting(true) : setCreating(true));

  return (
    <div>
      <PageHeader
        breadcrumbs={<AdminCrumbs items={[{ label: 'Users' }]} />}
        title="Users"
        subtitle="Invite employees (or outside users) by email, choose their role and manage access. Nobody sees passwords here — invitations and resets send a secure link."
        actions={
          <Button icon={<Plus className="h-4 w-4" />} onClick={openAdd}>
            {isBackend ? 'Invite Employee' : 'Create user'}
          </Button>
        }
      />
      <Tabs
        className="mb-4"
        value={tab}
        onChange={(k) => setTab(k as 'users' | 'invites')}
        tabs={[
          { key: 'users', label: 'Users', count: data?.total },
          { key: 'invites', label: 'Invites', count: openInvites.data?.length, hidden: !isBackend },
        ]}
      />
      {tab === 'invites' ? (
        <InvitesTab onInvite={() => setInviting(true)} />
      ) : (
        <>
          <FilterBar>
            <SearchInput value={q} onChange={setQ} placeholder="Name, code, username, email" className="w-64" />
            <Select value={role} onChange={(e) => setRole(e.target.value)} placeholder="All roles" options={roleFilterOptions} aria-label="Role" />
            <Select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              placeholder="All statuses"
              options={[
                { value: 'active', label: 'Active' },
                ...(isBackend ? [{ value: 'pending', label: 'Pending' }] : []),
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
            empty={<EmptyState icon={Users} title="No users match" description="Adjust filters or invite an employee." action={<Button onClick={openAdd}>{isBackend ? 'Invite Employee' : 'Create user'}</Button>} />}
          />
          {data && <p className="mt-2 text-xs text-ink-muted">Total records: {data.total}</p>}
        </>
      )}
      {selected && <UserDrawer user={selected} roles={roles.data ?? []} onClose={() => setSelectedId(null)} />}
      {roleEdit && <ChangeRoleModal user={roleEdit} roles={roles.data ?? []} onClose={() => setRoleEdit(null)} />}
      {creating && <CreateUserModal roles={roles.data ?? []} onClose={() => setCreating(false)} onCreated={(u) => setSelectedId(u.id)} />}
      {inviting && <InviteModal roles={roles.data ?? []} onClose={() => setInviting(false)} onSent={() => setTab('invites')} />}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Change role (pencil in the Users table)                             */
/* ------------------------------------------------------------------ */
function ChangeRoleModal({ user, roles, onClose }: { user: AdminUser; roles: AdminRole[]; onClose: () => void }) {
  const [assign, setAssign] = useState<RoleAssignment>({ roles: user.roles, custom_role_ids: user.custom_role_ids, data_scope: user.data_scope, facility_scope: user.facility_scope });
  const [err, setErr] = useState<unknown>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const save = useAdminMutation(() => userApi.assignRoles(user.id, { ...assign, version: user.version }), {
    invalidate: [K.users, K.roles],
    success: 'Role updated',
    quietCodes: ['validation_error', 'PERMISSION_EXCEEDS_GRANTOR', 'SELF_ROLE_CHANGE', 'LAST_SUPER_ADMIN', 'ROLE_INVALID'],
    onSuccess: onClose,
    onError: (e) => {
      setErr(e);
      setFe(fieldErrorsOf(e));
    },
  });
  const none = !assign.roles.length && !assign.custom_role_ids.length;
  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={`Change role — ${displayName(user)}`}
      description="Takes effect on the user's next request. The change is audited."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={<UserCog className="h-4 w-4" />} loading={save.isPending} disabled={none} onClick={() => save.mutate(undefined)}>
            Save
          </Button>
        </>
      }
    >
      {!!err && apiErrorCode(err) !== 'validation_error' && (
        <Alert tone="red" className="mb-3">
          {apiErrorMessage(err)}
        </Alert>
      )}
      <RoleScopeEditor value={assign} onChange={setAssign} roles={roles} errors={fe} />
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Invites tab                                                         */
/* ------------------------------------------------------------------ */
const INVITE_TONE = { pending: 'amber', expired: 'gray', accepted: 'green', revoked: 'red' } as const;

function InvitesTab({ onInvite }: { onInvite: () => void }) {
  const [status, setStatus] = useState('open');
  const [q, setQ] = useState('');
  const { data, isLoading, error, refetch } = useInvites(status);
  const [revoking, setRevoking] = useState<UserInvite | null>(null);
  const [link, setLink] = useState<{ email: string; link: string } | null>(null);
  const inv = [K.users];
  const resend = useAdminMutation((i: UserInvite) => inviteApi.resend(i.id), {
    invalidate: inv,
    success: (_r, i) => `Invitation sent again to ${i.email}`,
    onSuccess: (r, i) => r.invite_link && setLink({ email: i.email, link: r.invite_link }),
  });
  const revoke = useAdminMutation((i: UserInvite) => inviteApi.revoke(i.id), {
    invalidate: inv,
    success: (_r, i) => `Invitation to ${i.email} revoked`,
    onSuccess: () => setRevoking(null),
  });
  const rows = (data ?? []).filter((i) => !q || `${i.name ?? ''} ${i.email}`.toLowerCase().includes(q.toLowerCase()));
  const open = (i: UserInvite) => i.status === 'pending' || i.status === 'expired';

  const columns: Column<UserInvite>[] = [
    {
      key: 'name',
      header: 'Name',
      cell: (i) => (
        <div>
          <p className="font-medium text-ink">{i.name ?? '—'}</p>
          <p className="text-xs text-ink-muted">{i.kind === 'employee' ? `Employee${i.employee_code ? ` · ${i.employee_code}` : ''}` : 'User (not an employee)'}</p>
        </div>
      ),
    },
    { key: 'email', header: 'Email', cell: (i) => <span className="break-all text-sm">{i.email}</span> },
    { key: 'role', header: 'Role', cell: (i) => <span className="text-xs">{i.roles.map((r) => r.name).join(', ') || '—'}</span> },
    {
      key: 'sent',
      header: 'Invited',
      cell: (i) => (
        <span className="text-xs" title={formatDateTime(i.last_sent_at)}>
          {i.created_at ? formatDate(i.created_at) : '—'}
          {i.invited_by && <span className="block text-ink-muted">by {i.invited_by}</span>}
          {i.sent_count > 1 && <span className="block text-ink-muted">sent {i.sent_count}×</span>}
        </span>
      ),
    },
    {
      key: 'expires',
      header: 'Expires',
      cell: (i) => (open(i) ? <span className={cn('text-xs', i.status === 'expired' && 'text-red-600')}>{formatDateTime(i.expires_at)}</span> : <span className="text-xs text-ink-muted">—</span>),
    },
    { key: 'status', header: 'Status', cell: (i) => <StatusBadge status={i.status} tone={INVITE_TONE[i.status]} label={titleCase(i.status)} /> },
    {
      key: 'a',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      cell: (i) =>
        open(i) && (
          <div className="flex justify-end gap-1">
            <Button size="sm" variant="ghost" icon={<Send className="h-3.5 w-3.5" />} loading={resend.isPending && resend.variables?.id === i.id} onClick={() => resend.mutate(i)}>
              Resend
            </Button>
            <Button size="sm" variant="ghost" icon={<XCircle className="h-3.5 w-3.5 text-red-600" />} onClick={() => setRevoking(i)}>
              Revoke
            </Button>
          </div>
        ),
    },
  ];

  return (
    <>
      <FilterBar>
        <SearchInput value={q} onChange={setQ} placeholder="Name or email" className="w-64" />
        <Select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          options={[
            { value: 'open', label: 'Open (pending + expired)' },
            { value: 'pending', label: 'Pending' },
            { value: 'expired', label: 'Expired' },
            { value: 'accepted', label: 'Accepted' },
            { value: 'revoked', label: 'Revoked' },
            { value: 'all', label: 'All' },
          ]}
          aria-label="Invitation status"
        />
      </FilterBar>
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(i) => i.id}
        loading={isLoading}
        error={error ? apiErrorMessage(error) : null}
        onRetry={() => refetch()}
        empty={<EmptyState icon={Mail} title="No invitations" description="Invite an employee or an outside user to give them a login." action={<Button onClick={onInvite}>Invite Employee</Button>} />}
      />
      {data && <p className="mt-2 text-xs text-ink-muted">Total records: {rows.length}</p>}
      <ConfirmDialog
        open={!!revoking}
        onClose={() => setRevoking(null)}
        loading={revoke.isPending}
        tone="danger"
        title="Revoke this invitation?"
        confirmLabel="Revoke"
        message={`The link sent to ${revoking?.email ?? ''} stops working and the pending login is removed. You can invite them again later.`}
        onConfirm={() => revoking && revoke.mutate(revoking)}
      />
      <InviteLinkModal value={link} onClose={() => setLink(null)} />
    </>
  );
}

function InviteLinkModal({ value, onClose }: { value: { email: string; link: string } | null; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  if (!value) return null;
  const link = value.link.startsWith('http') ? value.link : `${window.location.origin}${value.link}`;
  return (
    <Modal open onClose={onClose} title="Invitation sent" footer={<Button onClick={onClose}>Done</Button>}>
      <p className="text-sm text-ink-soft">
        We emailed a secure link to <strong>{value.email}</strong>. It can be used once and expires in 7 days. If email isn't set up yet, share this link with them directly:
      </p>
      <p className="mt-3 break-all rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs">{link}</p>
      <Button
        variant="outline"
        className="mt-3"
        icon={copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
        onClick={async () => {
          await navigator.clipboard.writeText(link);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        }}
      >
        {copied ? 'Copied' : 'Copy link'}
      </Button>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Invite Employee / User Invite                                       */
/* ------------------------------------------------------------------ */
function InviteModal({ roles, onClose, onSent }: { roles: AdminRole[]; onClose: () => void; onSent: () => void }) {
  const [kind, setKind] = useState<'employee' | 'user'>('employee');
  const [q, setQ] = useState('');
  const eligible = useEligibleEmployees(q, kind === 'employee');
  const [employeeId, setEmployeeId] = useState('');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const grantable = useGrantable();
  const usable = roles.filter((r) => r.active && grantable(r));
  const defaultRole = usable.find((r) => r.default_for_new_users);
  const [roleId, setRoleId] = useState(defaultRole?.id ?? '');
  const [err, setErr] = useState<unknown>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const [link, setLink] = useState<{ email: string; link: string } | null>(null);
  const emp = eligible.data?.find((e) => e.id === employeeId);
  const emailOptions = (emp?.emails?.length ? emp.emails : emp?.work_email ? [{ kind: 'official' as const, email: emp.work_email }] : []).map((x) => ({
    value: x.email,
    label: `${x.email} (${x.kind === 'official' ? 'Official' : 'Personal'})`,
  }));

  const send = useAdminMutation(
    () => inviteApi.send(kind === 'employee' ? { employee_id: employeeId, email, role_id: roleId || undefined } : { email: email.trim(), name: name.trim(), role_id: roleId || undefined }),
    {
      invalidate: [K.users, K.roles],
      success: (r) => `Invitation sent to ${r.invite.email}`,
      quietCodes: ['validation_error', 'DUPLICATE_EMAIL', 'DUPLICATE_LOGIN', 'EMAIL_NOT_OF_EMPLOYEE', 'NAME_REQUIRED', 'ROLE_REQUIRED', 'PERMISSION_EXCEEDS_GRANTOR', 'ROLE_INVALID'],
      onSuccess: (r) => {
        onSent();
        if (r.invite_link) setLink({ email: r.invite.email, link: r.invite_link });
        else onClose();
      },
      onError: (e) => {
        setErr(e);
        setFe(fieldErrorsOf(e));
      },
    },
  );
  if (link) return <InviteLinkModal value={link} onClose={onClose} />;

  const ready = kind === 'employee' ? !!employeeId && !!email && (!!roleId || !!defaultRole) : !!name.trim() && /\S+@\S+\.\S+/.test(email) && (!!roleId || !!defaultRole);
  const roleField = (
    <Field label="Select Role" required error={fe.role_id} hint={defaultRole ? `Default for new users: ${defaultRole.name}` : undefined}>
      <Select value={roleId} onChange={(e) => setRoleId(e.target.value)} placeholder="Select role" options={usable.map((r) => ({ value: r.id, label: r.system ? r.name : `${r.name} (custom)` }))} />
    </Field>
  );

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="Invite Employee"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={<Send className="h-4 w-4" />} loading={send.isPending} disabled={!ready} onClick={() => send.mutate(undefined)}>
            Send Invite
          </Button>
        </>
      }
    >
      <Tabs
        className="mb-4"
        value={kind}
        onChange={(k) => {
          setKind(k as 'employee' | 'user');
          setErr(null);
          setFe({});
          setEmail('');
        }}
        tabs={[
          { key: 'employee', label: 'Employee' },
          { key: 'user', label: 'User Invite' },
        ]}
      />
      <div className="space-y-4">
        {!!err && apiErrorCode(err) !== 'validation_error' && <Alert tone="red">{apiErrorMessage(err)}</Alert>}
        {kind === 'employee' ? (
          <>
            <Alert tone="blue">You can invite an Employee using their Email.</Alert>
            <Field label="Select Employee" required error={fe.employee_id} hint="Only employees without a login are listed.">
              <div className="flex gap-2">
                <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search…" className="w-32 shrink-0" aria-label="Search employees" />
                <Select
                  value={employeeId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setEmployeeId(id);
                    const em = eligible.data?.find((x) => x.id === id);
                    setEmail(em?.emails?.[0]?.email ?? em?.work_email ?? '');
                  }}
                  placeholder={eligible.isLoading ? 'Loading…' : eligible.data?.length ? 'Select employee' : 'No eligible employees'}
                  options={(eligible.data ?? []).map((e) => ({ value: e.id, label: `${e.name} · ${e.employee_code}` }))}
                />
              </div>
            </Field>
            {emp && (
              <p className="-mt-2 text-xs text-ink-muted">
                {[emp.designation, emp.department].filter(Boolean).join(' · ')}
              </p>
            )}
            <Field label="Select Email Id" required error={fe.email} hint={emp && !emailOptions.length ? 'This employee has no email on file — add one to their profile first.' : 'This becomes their login.'}>
              <Select value={email} onChange={(e) => setEmail(e.target.value)} placeholder={emp ? 'Select email' : 'Select an employee first'} options={emailOptions} disabled={!emp} />
            </Field>
            {roleField}
            <p className="text-xs text-ink-muted">Employees also keep the General Employee self-service role.</p>
          </>
        ) : (
          <>
            <Alert tone="blue">Invite someone who is not an employee (e.g. an auditor or consultant). They get a login with the role you choose.</Alert>
            <FormGrid>
              <Field label="Name" required error={fe.name}>
                <Input value={name} onChange={(e) => setName(e.target.value)} invalid={!!fe.name} />
              </Field>
              <Field label="Email" required error={fe.email}>
                <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} invalid={!!fe.email} />
              </Field>
            </FormGrid>
            {roleField}
          </>
        )}
        <p className="text-xs text-ink-muted">They receive an email with a secure link to set their password (valid 7 days). Until then the account shows as Pending.</p>
      </div>
    </Modal>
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
type Action = { kind: 'lock' | 'unlock' | 'disable' | 'enable' | 'reset' | 'mfa_on' | 'mfa_off' | 'roles' | 'revoke' } | null;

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
  const [inviteLink, setInviteLink] = useState<{ email: string; link: string } | null>(null);
  const resendInvite = useAdminMutation(() => inviteApi.resend(user.invite!.id), {
    invalidate: inv,
    success: `Invitation sent again to ${user.email}`,
    onSuccess: (r) => (done(), r.invite_link && setInviteLink({ email: user.email, link: r.invite_link })),
  });
  const revokeInvite = useAdminMutation(() => inviteApi.revoke(user.invite!.id), {
    invalidate: inv,
    success: 'Invitation revoked — the pending login was removed',
    onSuccess: () => (done(), onClose()),
  });
  const pending = user.status === 'pending';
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
  const loading = saveRoles.isPending || status.isPending || reset.isPending || mfa.isPending || revokeInvite.isPending;

  return (
    <Drawer
      open
      onClose={onClose}
      width="lg"
      title={displayName(user)}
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
      <InviteLinkModal value={inviteLink} onClose={() => setInviteLink(null)} />
      <div className="space-y-5">
        <ConflictBanner error={err} invalidate={inv} />
        {errCode && errCode !== 'VERSION_CONFLICT' && (
          <Alert tone="red" title={errCode === 'PERMISSION_EXCEEDS_GRANTOR' ? 'Permission exceeds yours' : undefined}>
            {apiErrorMessage(err)}
          </Alert>
        )}
        {pending && (
          <Alert tone="amber" title="Invitation pending">
            {user.invite
              ? `${user.invite.expired ? 'The invitation link expired on' : 'The invitation link is valid until'} ${formatDateTime(user.invite.expires_at)}. The account becomes active when they set their password.`
              : 'The account becomes active when they set their password from the invitation email.'}
          </Alert>
        )}
        <div className="flex items-center gap-3">
          <Avatar name={displayName(user)} size="lg" />
          <div>
            <p className="font-semibold text-ink">{displayName(user)}</p>
            <p className="text-sm text-ink-muted">{user.employee ? `${user.employee.designation ?? ''} · ${user.employee.department ?? ''}` : 'Not an employee'}</p>
            <div className="mt-1 flex gap-1">
              <StatusBadge status={user.status} tone={STATUS_TONE[user.status]} label={STATUS_LABEL[user.status]} />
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
            {pending && user.invite && (
              <>
                <Button size="sm" variant="outline" icon={<Send className="h-3.5 w-3.5" />} loading={resendInvite.isPending} onClick={() => resendInvite.mutate(undefined)}>
                  Resend invite
                </Button>
                <Button size="sm" variant="outline" icon={<XCircle className="h-3.5 w-3.5" />} onClick={() => setAction({ kind: 'revoke' })}>
                  Revoke invite
                </Button>
              </>
            )}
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
            {!pending && (
              <Button size="sm" variant="outline" icon={<Mail className="h-3.5 w-3.5" />} disabled={user.status === 'disabled'} onClick={() => setAction({ kind: 'reset' })}>
                Send password reset link
              </Button>
            )}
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
        open={action?.kind === 'revoke'}
        onClose={() => setAction(null)}
        loading={loading}
        tone="danger"
        title="Revoke this invitation?"
        confirmLabel="Revoke"
        message={`The link sent to ${user.email} stops working and this pending login is removed. You can invite them again later.`}
        onConfirm={() => revokeInvite.mutate(undefined)}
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
