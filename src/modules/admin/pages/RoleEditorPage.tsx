import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AlertTriangle, Copy, Lock, Power, Save, Trash2 } from 'lucide-react';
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
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { cn } from '@/lib/utils';
import { fieldErrorsOf, K, roleApi, useAdminMutation, usePermissionCatalogue, useRole, useRoles } from '../api';
import { ActiveBadge, AdminCrumbs, ConflictBanner, VersionBadge } from '../components/common';
import { grantorHolds } from '../lib/permissions';

const SCOPES = [
  { value: 'all', label: 'All' },
  { value: 'facility', label: 'Facility' },
  { value: 'department', label: 'Department' },
  { value: 'self', label: 'Self' },
];

export default function RoleEditorPage() {
  const { id = 'new' } = useParams();
  const [sp] = useSearchParams();
  const cloneFrom = sp.get('clone');
  const isNew = id === 'new';
  const nav = useNavigate();
  const role = useRole(isNew ? undefined : id);
  const roles = useRoles();
  const cat = usePermissionCatalogue();
  const facs = useFacilities();
  const source = cloneFrom ? roles.data?.find((r) => r.id === cloneFrom) : undefined;

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [perms, setPerms] = useState<Set<string>>(new Set());
  const [scope, setScope] = useState('self');
  const [facScope, setFacScope] = useState<string[]>([]);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [onlyGranted, setOnlyGranted] = useState(false);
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
    setPerms(new Set((r?.permissions ?? starter).filter((p) => p !== '*')));
    setScope(r?.data_scope === 'team' ? 'department' : r?.data_scope ?? 'self');
    setFacScope(r?.facility_scope ?? []);
    setLoadedKey(key);
  }, [isNew, source, role.data, cat.data, cloneFrom, loadedKey]);

  const grantor = useMemo(() => new Set(cat.data?.grantor_permissions ?? []), [cat.data]);
  const isSystem = !!role.data?.system;
  const readOnly = isSystem;
  const original = useMemo(() => new Set((role.data?.permissions ?? []).filter((p) => p !== '*')), [role.data]);
  const added = [...perms].filter((p) => !original.has(p));
  const removed = [...original].filter((p) => !perms.has(p));
  const exceeding = [...perms].filter((p) => !grantorHolds(grantor, p) && !original.has(p));

  const inv = [K.roles, K.users];
  const save = useAdminMutation(
    () => {
      const body = { name, description, permissions: [...perms], data_scope: scope as any, facility_scope: facScope };
      return isNew ? roleApi.create({ ...body, clone_from: cloneFrom ?? undefined }) : roleApi.update(id, { ...body, version: role.data!.version });
    },
    {
      invalidate: inv,
      success: isNew ? 'Role created' : 'Role saved',
      quietCodes: ['validation_error', 'PERMISSION_EXCEEDS_GRANTOR', 'DUPLICATE_CODE', 'SYSTEM_ROLE_READONLY'],
      onSuccess: (r) => {
        setConfirmSave(false);
        setErr(null);
        setFe({});
        if (isNew) nav(`/admin/roles/${r.id}`, { replace: true });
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
    success: 'Role retired',
    quietCodes: ['ROLE_IN_USE'],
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

  const toggleCode = (code: string, on: boolean) => {
    const next = new Set(perms);
    if (on) next.add(code);
    else next.delete(code);
    setPerms(next);
  };
  const superAdmin = role.data?.permissions.includes('*');
  const errCode = apiErrorCode(err);
  const modules = (cat.data?.modules ?? [])
    .map((m) => ({ ...m, permissions: m.permissions.filter((p) => (!q || p.code.includes(q.toLowerCase()) || m.label.toLowerCase().includes(q.toLowerCase())) && (!onlyGranted || perms.has(p.code) || superAdmin)) }))
    .filter((m) => m.permissions.length);

  return (
    <div>
      <PageHeader
        breadcrumbs={<AdminCrumbs items={[{ label: 'Roles & permissions', to: '/admin/roles' }, { label: isNew ? 'New role' : role.data!.name }]} />}
        title={
          <span className="flex flex-wrap items-center gap-2">
            {isNew ? (source ? `Clone ${source.name}` : 'New role') : role.data!.name}
            {isSystem && (
              <Badge tone="gray" icon={<Lock className="h-3 w-3" aria-hidden />}>
                System — read-only
              </Badge>
            )}
            {!isNew && !isSystem && <VersionBadge version={role.data!.version} />}
            {!isNew && <ActiveBadge active={role.data!.active} />}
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
                  Retire
                </Button>
              </>
            )}
            {!readOnly && (
              <Button icon={<Save className="h-4 w-4" />} onClick={() => setConfirmSave(true)} disabled={!name.trim() || (scope === 'facility' && !facScope.length)}>
                {isNew ? 'Create role' : 'Save'}
              </Button>
            )}
          </>
        }
      />
      <ConflictBanner error={err} invalidate={inv} onReload={() => setLoadedKey(null)} />
      {errCode && errCode !== 'VERSION_CONFLICT' && (
        <Alert tone="red" className="mb-4" title={errCode === 'PERMISSION_EXCEEDS_GRANTOR' ? 'You cannot grant permissions you do not hold' : errCode === 'ROLE_IN_USE' ? 'Role in use' : undefined}>
          {apiErrorMessage(err)}
        </Alert>
      )}
      {isSystem && (
        <Alert tone="blue" className="mb-4">
          Shipped roles can't be edited, so upgrades stay predictable. Clone this role to create a customised version.
        </Alert>
      )}
      {exceeding.length > 0 && (
        <Alert tone="amber" className="mb-4" title="Some selected permissions exceed yours">
          {exceeding.join(', ')} — the server will refuse (PERMISSION_EXCEEDS_GRANTOR).
        </Alert>
      )}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <Card>
          <CardHeader
            title="Permissions"
            subtitle={superAdmin ? 'Super Admin holds every permission (*).' : `${perms.size} selected · locked items are ones you don't hold`}
            actions={
              <>
                <SearchInput value={q} onChange={setQ} placeholder="Filter" className="w-40" />
                <Checkbox checked={onlyGranted} onChange={(e) => setOnlyGranted(e.target.checked)} label="Granted only" />
              </>
            }
          />
          {!modules.length ? (
            <EmptyState title="No permissions match" />
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-ink-muted">
                  <tr>
                    <th scope="col" className="w-48 px-3 py-2 font-semibold">
                      Module
                    </th>
                    <th scope="col" className="px-3 py-2 font-semibold">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {modules.map((m) => {
                    const grantable = m.permissions.filter((p) => grantorHolds(grantor, p.code) || perms.has(p.code));
                    const allOn = superAdmin || m.permissions.every((p) => perms.has(p.code));
                    return (
                      <tr key={m.module} className="align-top">
                        <th scope="row" className="px-3 py-2.5 text-left">
                          <Checkbox
                            checked={allOn}
                            disabled={readOnly || !grantable.length}
                            onChange={(e) => {
                              const next = new Set(perms);
                              m.permissions.forEach((p) => {
                                if (e.target.checked && grantorHolds(grantor, p.code)) next.add(p.code);
                                if (!e.target.checked) next.delete(p.code);
                              });
                              setPerms(next);
                            }}
                            label={<span className="font-medium text-ink">{m.label}</span>}
                          />
                        </th>
                        <td className="px-3 py-2">
                          <div className="flex flex-wrap gap-1.5">
                            {m.permissions.map((p) => {
                              const on = superAdmin || perms.has(p.code);
                              const held = grantorHolds(grantor, p.code);
                              const disabled = readOnly || (!held && !on);
                              return (
                                <label
                                  key={p.code}
                                  title={`${p.code}${!held ? ' — you do not hold this permission' : ''}${p.sensitive ? ' — sensitive' : ''}`}
                                  className={cn(
                                    'inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs',
                                    on ? 'border-brand-300 bg-brand-50 text-brand-800' : 'border-slate-200 bg-white text-ink-soft',
                                    disabled && 'cursor-not-allowed opacity-60',
                                  )}
                                >
                                  <input type="checkbox" className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600" checked={on} disabled={disabled} onChange={(e) => toggleCode(p.code, e.target.checked)} />
                                  <span className="font-mono">{p.action}</span>
                                  {p.sensitive && <AlertTriangle className="h-3 w-3 text-amber-600" aria-label="sensitive" />}
                                  {!held && <Lock className="h-3 w-3 text-ink-muted" aria-label="not held by you" />}
                                </label>
                              );
                            })}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader title="Role details" />
            <div className="space-y-3">
              <Field label="Name" required error={fe.name}>
                <Input value={name} onChange={(e) => setName(e.target.value)} disabled={readOnly} invalid={!!fe.name} />
              </Field>
              <Field label="Description">
                <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} disabled={readOnly} />
              </Field>
              <FormGrid cols={1}>
                <Field label="Data scope" hint="Default scope when this role is assigned.">
                  <Select value={scope} onChange={(e) => setScope(e.target.value)} options={SCOPES} disabled={readOnly} />
                </Field>
                {(scope === 'facility' || facScope.length > 0) && (
                  <Field label="Facility scope" error={fe.facility_scope}>
                    <div className="space-y-1 rounded-lg border border-slate-200 p-2">
                      {(facs.data ?? []).map((f) => (
                        <Checkbox key={f.id} disabled={readOnly} checked={facScope.includes(f.id)} onChange={(e) => setFacScope(e.target.checked ? [...facScope, f.id] : facScope.filter((x) => x !== f.id))} label={`${f.name} (${f.code})`} />
                      ))}
                    </div>
                  </Field>
                )}
              </FormGrid>
              {source && <p className="text-xs text-ink-muted">Starting from {source.name} ({source.permissions.includes('*') ? 'all' : source.permissions.length} permissions).</p>}
              {role.data?.cloned_from && <p className="text-xs text-ink-muted">Cloned from {ROLE_LABELS[role.data.cloned_from as RoleCode] ?? role.data.cloned_from}.</p>}
            </div>
          </Card>
          {!isNew && (
            <Card>
              <CardHeader title={`Assigned users (${role.data!.users.length})`} subtitle="Assign from the Users screen." />
              {role.data!.users.length ? (
                <ul className="divide-y divide-slate-100">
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
        </div>
      </div>

      <ConfirmDialog
        open={confirmSave}
        onClose={() => setConfirmSave(false)}
        onConfirm={() => save.mutate(undefined)}
        loading={save.isPending}
        title={isNew ? 'Create this role?' : 'Save permission changes?'}
        confirmLabel={isNew ? 'Create' : 'Save'}
        message={
          <div className="space-y-2">
            {isNew ? (
              <p>{perms.size} permissions, scope {scope}.</p>
            ) : (
              <>
                <p>
                  +{added.length} granted · −{removed.length} removed. Affects {role.data!.user_count} user(s) on their next request.
                </p>
                {added.length > 0 && <p className="break-words text-xs">Added: {added.join(', ')}</p>}
                {removed.length > 0 && <p className="break-words text-xs">Removed: {removed.join(', ')}</p>}
              </>
            )}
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
        message={role.data?.active ? `Stops new assignments. The ${role.data.user_count} user(s) who hold it keep it until reassigned.` : 'It can be assigned again.'}
      />
      <ConfirmDialog
        open={confirmRetire}
        onClose={() => setConfirmRetire(false)}
        onConfirm={() => retire.mutate(undefined)}
        loading={retire.isPending}
        tone="danger"
        title="Retire this role permanently?"
        confirmLabel="Retire"
        message={role.data?.user_count ? `Blocked: ${role.data.user_count} user(s) still hold this role. Reassign them first, or deactivate the role instead.` : 'The role is removed. This cannot be undone.'}
      />
    </div>
  );
}
