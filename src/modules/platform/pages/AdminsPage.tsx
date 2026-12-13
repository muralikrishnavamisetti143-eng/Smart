import { useState } from 'react';
import { Plus } from 'lucide-react';
import { useAuth } from '@/auth/store';
import { Button, ConfirmDialog, DataTable, Field, Input, Modal, PageHeader, StatusBadge, type Column } from '@/components/ui';
import { apiErrorMessage, http } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { formatDateTime } from '@/lib/utils';
import { PLATFORM_KEYS, useAdmins, type OneTimeLogin, type PlatformAdmin } from '../api';
import { OneTimeLoginModal } from '../components';

export default function AdminsPage() {
  const me = useAuth((s) => s.user?.id);
  const q = useAdmins();
  const [add, setAdd] = useState(false);
  const [f, setF] = useState({ name: '', email: '' });
  const [login, setLogin] = useState<OneTimeLogin | null>(null);
  const [pick, setPick] = useState<PlatformAdmin | null>(null);
  const create = useApiMutation<void, { admin: PlatformAdmin; temporary_password: string }>(async () => (await http.post('/platform/admins', f)).data, {
    success: 'Super Admin added',
    invalidate: PLATFORM_KEYS,
    onSuccess: (r) => {
      setAdd(false);
      setF({ name: '', email: '' });
      setLogin({ email: r.admin.email, temporary_password: r.temporary_password });
    },
  });
  const next = pick?.status === 'active' ? 'disabled' : 'active';
  const change = useApiMutation(async () => (await http.patch(`/platform/admins/${pick!.id}`, { status: next })).data, { success: 'Access changed', invalidate: PLATFORM_KEYS, onSuccess: () => setPick(null) });
  const cols: Column<PlatformAdmin>[] = [
    { key: 'name', header: 'Name', cell: (a) => <span className="font-medium text-ink">{a.name}</span> },
    { key: 'email', header: 'E-mail', cell: (a) => a.email },
    { key: 'last', header: 'Last sign-in', cell: (a) => formatDateTime(a.last_login_at) },
    { key: 'status', header: 'Status', cell: (a) => <StatusBadge status={a.status} tone={a.status === 'active' ? 'green' : 'gray'} /> },
    {
      key: 'act',
      header: '',
      align: 'right',
      cell: (a) =>
        a.id === me ? (
          <span className="text-xs text-ink-muted">You</span>
        ) : (
          <Button size="sm" variant="outline" onClick={() => setPick(a)}>
            {a.status === 'active' ? 'Disable' : 'Enable'}
          </Button>
        ),
    },
  ];
  return (
    <div>
      <PageHeader
        title="Super Admins"
        subtitle="They manage companies and subscriptions, and cannot see any company's employees or payroll."
        actions={
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setAdd(true)}>
            Add Super Admin
          </Button>
        }
      />
      <DataTable columns={cols} rows={q.data} rowKey={(a) => a.id} loading={q.isLoading} error={q.error ? apiErrorMessage(q.error) : null} onRetry={() => q.refetch()} />
      <Modal
        open={add}
        onClose={() => setAdd(false)}
        title="Add Super Admin"
        footer={
          <>
            <Button variant="outline" onClick={() => setAdd(false)}>
              Cancel
            </Button>
            <Button loading={create.isPending} disabled={f.name.trim().length < 2 || !/.+@.+\..+/.test(f.email)} onClick={() => create.mutate()}>
              Add
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Name" required htmlFor="ad-name">
            <Input id="ad-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </Field>
          <Field label="E-mail" required htmlFor="ad-mail">
            <Input id="ad-mail" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
          </Field>
        </div>
      </Modal>
      <ConfirmDialog open={!!pick} onClose={() => setPick(null)} tone={next === 'disabled' ? 'danger' : 'primary'} title={next === 'disabled' ? `Disable ${pick?.name}?` : `Enable ${pick?.name}?`} message={next === 'disabled' ? 'They are signed out at once and cannot sign in.' : 'They can sign in again with their password.'} confirmLabel={next === 'disabled' ? 'Disable' : 'Enable'} loading={change.isPending} onConfirm={() => change.mutate()} />
      <OneTimeLoginModal login={login} title="Super Admin added" onClose={() => setLogin(null)} />
    </div>
  );
}
