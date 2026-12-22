import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AlertTriangle, ChevronDown, ChevronRight, Copy, Lock, Power, Save, Trash2 } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  FormGrid,
  Input,
  PageHeader,
  SearchInput,
  Select,
  Skeleton,
  StatusBadge,
  Textarea,
} from '@/components/ui';
import { useFacilities } from '@/api/lookups';
import { ROLE_LABELS, type RoleCode } from '@/auth/rbac';
import { usePermissions } from '@/auth/store';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { cn } from '@/lib/utils';
import { fieldErrorsOf, K, roleApi, useAdminMutation, usePermissionCatalogue, useRole, useRoles } from '../api';
import { ActiveBadge, AdminCrumbs, ConflictBanner, VersionBadge } from '../components/common';
import { PermissionTree } from '../components/PermissionTree';
import { grantorHolds } from '../lib/permissions';
import { buildPermissionTree } from '../lib/permissionTree';

const SCOPES = [
  { value: 'all', label: 'All' },
  { value: 'facility', label: 'Facility' },
  { value: 'department', label: 'Department' },
  { value: 'self', label: 'Self' },
];

export default function RoleEditorPage() {
  const { id = 'new' } = useParams();
  const [sp] = useSearchParams();
  return <RoleEditor id={id} cloneFrom={sp.get('clone')} />;
}

/**
 * Role editor: details + "Permissions (Hierarchical)" tree that mirrors the menu. Used as its own page
 * (/admin/roles/:id) and embedded in Roles → "Add Custom Role".
 */
export function RoleEditor({ id, cloneFrom, embedded, onCancel }: { id: string; cloneFrom?: string | null; embedded?: boolean; onCancel?: () => void }) {
  const isNew = id === 'new';
  const nav = useNavigate();
  const { user } = usePermissions();
  const role = useRole(isNew ? undefined : id);
  const roles = useRoles();
  const cat = usePermissionCatalogue();
  const facs = useFacilities();
  const source = cloneFrom ? roles.data?.find((r) => r.id === cloneFrom) : undefined;

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  const [perms, setPerms] = useState<Set<string>>(new Set());
  const [scope, setScope] = useState('self');
  const [facScope, setFacScope] = useState<string[]>([]);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [confirmSave, setConfirmSave] = useState(false);
  const [confirmToggle, setConfirmToggle] = useState(false);
  const [confirmRetire, setConfirmRetire] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [fe, setFe] = useState<Record<string, string>>({});

  // Initialise form from the role, or from the clone source.
  useEffect(() => {
    const r = isNew ? source : role.data;
    const key = isNew ? `new:${cloneFrom ?? ''}:${source ? 'src' : ''}` : `${role.data?.id}:${role.data?.version}`;
    if (key === loadedKey) return;
    if (!isNew && !role.data) return;
    if (isNew && cloneFrom && !source) return;
    if (isNew && !cat.data) return;
    // A new role starts with the dashboard, but only where the server's catalogue has that permission.
    const starter = (cat.data?.modules ?? []).flatMap((m) => m.permissions).filter((p) => p.code === 'dashboard.view').map((p) => p.code);
    setName(isNew ? (r ? `${r.name} (copy)` : '') : r!.name);
    setDescription(isNew ? (r ? `Cloned from ${r.name}.` : '') : r!.description ?? '');
    setIsDefault(isNew ? false : !!r!.default_for_new_users);
    setPerms(new Set((r?.permissions ?? starter).filter((p) => p !== '*')));
    setScope(r?.data_scope === 'team' ? 'department' : r?.data_scope ?? 'self');
    setFacScope(r?.facility_scope ?? []);
    setLoadedKey(key);
  }, [isNew, source, role.data, cat.data, cloneFrom, loadedKey]);

  const known = useMemo(() => new Set((cat.data?.modules ?? []).flatMap((m) => m.permissions.map((p) => p.code))), [cat.data]);
  const labels = useMemo(() => new Map((cat.data?.modules ?? []).flatMap((m) => m.permissions.map((p) => [p.code, p.label ?? p.action] as const))), [cat.data]);
  const tree = useMemo(() => buildPermissionTree(known, user?.modules), [known, user?.modules]);
  const grantor = useMemo(() => new Set(cat.data?.grantor_permissions ?? []), [cat.data]);
  const isSystem = !!role.data?.system;
  const readOnly = isSystem;
  const original = useMemo(() => new Set((role.data?.permissions ?? []).filter((p) => p !== '*')), [role.data]);
  const added = [...perms].filter((p) => !original.has(p));
  const removed = [...original].filter((p) => !perms.has(p));
  const exceeding = [...perms].filter((p) => !grantorHolds(grantor, p) && !original.has(p));
  const superAdmin = !!role.data?.permissions.includes('*');
  const defaultChanged = !isNew && isDefault !== !!role.data?.default_for_new_users;

  const inv = [K.roles, K.users];
  const save = useAdminMutation(
    () => {
      if (isSystem) return roleApi.update(id, { default_for_new_users: isDefault, version: role.data!.version });
      const body = { name: name.trim(), description: description.trim(), permissions: [...perms], data_scope: scope as any, facility_scope: facScope, default_for_new_users: isDefault };
      return isNew ? roleApi.create({ ...body, clone_from: cloneFrom ?? undefined }) : roleApi.update(id, { ...body, version: role.data!.version });
    },
    {
      invalidate: inv,
      success: isNew ? 'Role created' : 'Role saved',
      quietCodes: ['validation_error', 'PERMISSION_EXCEEDS_GRANTOR', 'DUPLICATE_CODE', 'SYSTEM_ROLE_READONLY', 'DEFAULT_ROLE_INACTIVE', 'DEFAULT_ROLE_FORBIDDEN'],
      onSuccess: (r) => {
        setConfirmSave(false);
        setErr(null);
        setFe({});
        if (isNew) nav(`/admin/roles/${r.id}`, { replace: !embedded });
      },
      onError: (e) => {
        setConfirmSave(false);
        setErr(e);
        setFe(fieldErrorsOf(e));
      },
    },
  );
  const toggle = useAdminMutation(() => roleApi.update(id, { active: !role.data!.active, version: role.data!.version }), {
    invalidate: inv,
    success: (r) => (r.active ? 'Role reactivated' : 'Role deactivated — no new assignments'),
    onSuccess: () => setConfirmToggle(false),
  });
  const retire = useAdminMutation(() => roleApi.remove(id), {
    invalidate: inv,
    success: 'Role deleted',
    quietCodes: ['ROLE_IN_USE', 'REFERENCED_CANNOT_DELETE'],
    onSuccess: () => nav('/admin/roles'),
    onError: (e) => {
      setConfirmRetire(false);
      setErr(e);
    },
  });

  if ((!isNew && role.isLoading) || cat.isLoading || (cloneFrom && roles.isLoading)) return <Skeleton className="h-96 w-full" />;
  if ((!isNew && role.error) || cat.error)
    return (
      <Card>
        <ErrorState message={apiErrorMessage(role.error ?? cat.error)} onRetry={() => (role.refetch(), cat.refetch())} />
      </Card>
    );

  const errCode = apiErrorCode(err);
  const cancel = () => (onCancel ? onCancel() : nav('/admin/roles'));
  const canSave = isSystem ? defaultChanged : !!name.trim() && !!description.trim() && !(scope === 'facility' && !facScope.length);
  const pageCodes = tree.covered;
  const advanced = (cat.data?.modules ?? [])
    .map((m) => ({ ...m, permissions: m.permissions.filter((p) => !pageCodes.has(p.code) && (!q || p.code.includes(q.toLowerCase()) || (p.label ?? '').toLowerCase().includes(q.toLowerCase()))) }))
    .filter((m) => m.permissions.length);
  const advancedSelected = [...perms].filter((p) => !pageCodes.has(p)).length;

  const actions = (
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="outline" onClick={cancel}>
        Cancel
      </Button>
      {(!readOnly || isSystem) && (
        <Button icon={<Save className="h-4 w-4" />} onClick={() => setConfirmSave(true)} disabled={!canSave} loading={save.isPending}>
          Save
        </Button>
      )}
    </div>
  );

  return (
    <div>
      {!embedded && (
        <PageHeader
          breadcrumbs={<AdminCrumbs items={[{ label: 'Roles & permissions', to: '/admin/roles' }, { label: isNew ? 'New role' : role.data!.name }]} />}
          title={
            <span className="flex flex-wrap items-center gap-2">
              {isNew ? (source ? `Clone ${source.name}` : 'Add custom role') : role.data!.name}
              {isSystem && (
                <Badge tone="gray" icon={<Lock className="h-3 w-3" aria-hidden />}>
                  System — read-only
                </Badge>
              )}
              {!isNew && !isSystem && <VersionBadge version={role.data!.version} />}
              {!isNew && <ActiveBadge active={role.data!.active} />}
              {!isNew && role.data!.default_for_new_users && <Badge tone="blue">Default for new users</Badge>}
            </span>
          }
          actions={
            <>
              {!isNew && (
                <Button variant="outline" icon={<Copy className="h-4 w-4" />} onClick={() => nav(`/admin/roles/new?clone=${id}`)}>
                  Clone
                </Button>
              )}
              {!isNew && !isSystem && (
                <>
                  <Button variant="ghost" icon={<Power className="h-4 w-4" />} onClick={() => setConfirmToggle(true)}>
                    {role.data!.active ? 'Deactivate' : 'Reactivate'}
                  </Button>
                  <Button variant="ghost" icon={<Trash2 className="h-4 w-4 text-red-600" />} onClick={() => setConfirmRetire(true)}>
                    Delete
                  </Button>
                </>
              )}
            </>
          }
        />
      )}
      <ConflictBanner error={err} invalidate={inv} onReload={() => setLoadedKey(null)} />
      {errCode && errCode !== 'VERSION_CONFLICT' && (
        <Alert tone="red" className="mb-4" title={errCode === 'PERMISSION_EXCEEDS_GRANTOR' ? 'You cannot grant permissions you do not hold' : errCode === 'REFERENCED_CANNOT_DELETE' ? 'Role in use' : undefined}>
          {apiErrorMessage(err)}
        </Alert>
      )}
      {isSystem && (
        <Alert tone="blue" className="mb-4">
          Shipped roles can't be edited, so upgrades stay predictable. Clone this role to create a customised version. You can still make it the default role for new users.
        </Alert>
      )}
      {exceeding.length > 0 && (
        <Alert tone="amber" className="mb-4" title="Some selected permissions exceed yours">
          {exceeding.join(', ')} — the server will refuse (PERMISSION_EXCEEDS_GRANTOR).
        </Alert>
      )}

      <Card className="mb-4">
        <CardHeader title={isNew ? 'Add custom role' : 'Role details'} actions={actions} />
        <FormGrid cols={2}>
          <Field label="Role Name" required error={fe.name}>
            <Input value={name} onChange={(e) => setName(e.target.value)} disabled={readOnly} invalid={!!fe.name} placeholder="e.g. Front Office Executive" />
          </Field>
          <Field label="Data scope" hint="Whose records this role can see by default.">
            <Select value={scope} onChange={(e) => setScope(e.target.value)} options={SCOPES} disabled={readOnly} />
          </Field>
          <Field label="Role Description" required error={fe.description} className="md:col-span-2">
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} disabled={readOnly} placeholder="What this role is for" />
          </Field>
          {(scope === 'facility' || facScope.length > 0) && (
            <Field label="Facility scope" error={fe.facility_scope} className="md:col-span-2">
              <div className="flex flex-wrap gap-x-4 gap-y-1 rounded-lg border border-slate-200 p-2">
                {(facs.data ?? []).map((f) => (
                  <Checkbox key={f.id} disabled={readOnly} checked={facScope.includes(f.id)} onChange={(e) => setFacScope(e.target.checked ? [...facScope, f.id] : facScope.filter((x) => x !== f.id))} label={`${f.name} (${f.code})`} />
                ))}
              </div>
            </Field>
          )}
        </FormGrid>
        <div className="mt-3 space-y-1">
          <Checkbox
            checked={isDefault}
            disabled={superAdmin || (!isNew && !role.data!.active)}
            onChange={(e) => setIsDefault(e.target.checked)}
            label={<span className="font-medium text-ink">Default for new users?</span>}
          />
          <p className="text-xs text-ink-muted">
            Given to users who are created or invited without choosing a role (and added at employee activation). Only one role can be the default — ticking this clears it on the others.
          </p>
          {source && <p className="text-xs text-ink-muted">Starting from {source.name} ({source.permissions.includes('*') ? 'all' : source.permissions.length} permissions).</p>}
          {role.data?.cloned_from && <p className="text-xs text-ink-muted">Cloned from {ROLE_LABELS[role.data.cloned_from as RoleCode] ?? role.data.cloned_from}.</p>}
        </div>
      </Card>

      <Card className="mb-4">
        <CardHeader
          title="Permissions (Hierarchical)"
          subtitle={
            superAdmin
              ? 'Super Admin holds every permission (*).'
              : `Mirrors the menu: tick a section, a group or single pages. ${perms.size} permission(s) selected · locked items are ones you don't hold.`
          }
          actions={<SearchInput value={q} onChange={setQ} placeholder="Filter pages" className="w-48" />}
        />
        <PermissionTree sections={tree.sections} selected={perms} onChange={setPerms} grantor={grantor} labels={labels} readOnly={readOnly} allOn={superAdmin} filter={q} />
      </Card>

      <Card className="mb-4">
        <button type="button" className="flex w-full items-center gap-2 text-left" onClick={() => setAdvancedOpen((o) => !o)} aria-expanded={advancedOpen}>
          {advancedOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          <span className="font-semibold text-ink">Advanced: individual permissions</span>
          <span className="text-xs text-ink-muted">
            Actions not tied to a menu page (approvals, exports, sensitive data…) · {advancedSelected} selected
          </span>
        </button>
        {advancedOpen &&
          (!advanced.length ? (
            <EmptyState title="Every permission is covered by a page" />
          ) : (
            <div className="mt-3 divide-y divide-slate-100">
              {advanced.map((m) => (
                <div key={m.module} className="flex flex-col gap-1.5 py-2 md:flex-row">
                  <p className="w-48 shrink-0 text-sm font-medium text-ink">{m.label}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {m.permissions.map((p) => {
                      const on = superAdmin || perms.has(p.code);
                      const held = grantorHolds(grantor, p.code);
                      const disabled = readOnly || superAdmin || (!held && !on);
                      return (
                        <label
                          key={p.code}
                          title={`${p.label ?? p.code}${!held ? ' — you do not hold this permission' : ''}${p.sensitive ? ' — sensitive' : ''}`}
                          className={cn(
                            'inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs',
                            on ? 'border-brand-300 bg-brand-50 text-brand-800' : 'border-slate-200 bg-white text-ink-soft',
                            disabled && 'cursor-not-allowed opacity-60',
                          )}
                        >
                          <input
                            type="checkbox"
                            className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600"
                            checked={on}
                            disabled={disabled}
                            onChange={(e) => {
                              const next = new Set(perms);
                              if (e.target.checked) next.add(p.code);
                              else next.delete(p.code);
                              setPerms(next);
                            }}
                          />
                          <span className="font-mono">{p.code}</span>
                          {p.sensitive && <AlertTriangle className="h-3 w-3 text-amber-600" aria-label="sensitive" />}
                          {!held && <Lock className="h-3 w-3 text-ink-muted" aria-label="not held by you" />}
                        </label>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          ))}
      </Card>

      {!isNew && (
        <Card>
          <CardHeader title={`Assigned users (${role.data!.users.length})`} subtitle="Change a user's role from the Users screen." />
          {role.data!.users.length ? (
            <ul className="grid grid-cols-1 gap-x-6 divide-y divide-slate-100 md:grid-cols-2">
              {role.data!.users.map((u) => (
                <li key={u.id} className="flex items-center justify-between py-1.5 text-sm">
                  <span>
                    {u.name} <span className="text-xs text-ink-muted">({u.username})</span>
                  </span>
                  <StatusBadge status={u.status} />
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="Nobody has this role" />
          )}
        </Card>
      )}

      <ConfirmDialog
        open={confirmSave}
        onClose={() => setConfirmSave(false)}
        onConfirm={() => save.mutate(undefined)}
        loading={save.isPending}
        title={isNew ? 'Create this role?' : isSystem ? 'Change the default role?' : 'Save permission changes?'}
        confirmLabel={isNew ? 'Create' : 'Save'}
        message={
          <div className="space-y-2">
            {isNew ? (
              <p>
                {perms.size} permissions, scope {scope}.
              </p>
            ) : isSystem ? (
              <p>{isDefault ? `${role.data!.name} becomes the role for new users (replacing any other default).` : `${role.data!.name} stops being the default role for new users.`}</p>
            ) : (
              <>
                <p>
                  +{added.length} granted · −{removed.length} removed. Affects {role.data!.user_count} user(s) on their next request.
                </p>
                {added.length > 0 && <p className="break-words text-xs">Added: {added.join(', ')}</p>}
                {removed.length > 0 && <p className="break-words text-xs">Removed: {removed.join(', ')}</p>}
              </>
            )}
            {isDefault && !isSystem && (isNew || defaultChanged) && <p className="text-xs">This role becomes the default for new users.</p>}
            <p className="text-xs text-ink-muted">Recorded in the audit log (role.changed).</p>
          </div>
        }
      />
      <ConfirmDialog
        open={confirmToggle}
        onClose={() => setConfirmToggle(false)}
        onConfirm={() => toggle.mutate(undefined)}
        loading={toggle.isPending}
        tone={role.data?.active ? 'danger' : 'success'}
        title={role.data?.active ? 'Deactivate role?' : 'Reactivate role?'}
        confirmLabel={role.data?.active ? 'Deactivate' : 'Reactivate'}
        message={role.data?.active ? `Stops new assignments${role.data.default_for_new_users ? ' and stops it being the default for new users' : ''}. The ${role.data.user_count} user(s) who hold it keep it until reassigned.` : 'It can be assigned again.'}
      />
      <ConfirmDialog
        open={confirmRetire}
        onClose={() => setConfirmRetire(false)}
        onConfirm={() => retire.mutate(undefined)}
        loading={retire.isPending}
        tone="danger"
        title="Delete this role permanently?"
        confirmLabel="Delete"
        message={role.data?.user_count ? `Blocked: ${role.data.user_count} user(s) still hold this role. Reassign them first, or deactivate the role instead.` : 'The role is removed. This cannot be undone.'}
      />
    </div>
  );
}
