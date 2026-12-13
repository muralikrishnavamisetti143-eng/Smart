import { pathAvailable } from '@/auth/modules';
import { useAuth } from '@/auth/store';
import { useEffect, useState } from 'react';
import { Pencil } from 'lucide-react';
import { Alert, Button, Card, CardHeader, ErrorState, Field, FormGrid, Input, Modal, Select, Skeleton, StatusBadge, Tabs, Textarea } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { formatDateTime } from '@/lib/utils';
import { EmployeeCredentialsPanel, EmployeeDocumentsPanel } from '@/modules/compliance/components/EmployeePanels';
import { coreApi, useEmployeeHistory, useMyChangeRequests, useMyEmployee } from '../api';
import { EmploymentSection, HistorySection, PersonalSection, ProfileHeader } from '../components/ProfileSections';
import type { EmployeeDetail } from '../types';

function RequestChangeModal({ e, open, onClose }: { e: EmployeeDetail; open: boolean; onClose: () => void }) {
  const initial = {
    phone: e.phone ?? '',
    personal_email: e.personal_email ?? '',
    present_address: e.present_address ?? '',
    permanent_address: e.permanent_address ?? '',
    'emergency_contact.name': e.emergency_contact?.name ?? '',
    'emergency_contact.relation': e.emergency_contact?.relation ?? '',
    'emergency_contact.phone': e.emergency_contact?.phone ?? '',
    marital_status: e.marital_status ?? '',
    blood_group: e.blood_group ?? '',
  };
  const [v, setV] = useState<Record<string, string>>(initial);
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (open) {
      setV(initial);
      setReason('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const changed = Object.fromEntries(Object.entries(v).filter(([k, val]) => val !== (initial as Record<string, string>)[k]));
  const submit = useApiMutation(() => coreApi.requestChange(e.id, changed, reason || undefined), {
    success: 'Sent to HR for approval',
    invalidate: [['change-requests'], ['employees', 'me']],
    onSuccess: onClose,
  });
  const f = (k: string) => ({ value: v[k] ?? '', onChange: (ev: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setV({ ...v, [k]: ev.target.value }) });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Request a profile change"
      description="HR reviews personal and contact changes before they update your record. Job details can only be changed by HR."
      size="lg"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!Object.keys(changed).length} loading={submit.isPending} onClick={() => submit.mutate(undefined)}>
            Submit {Object.keys(changed).length ? `(${Object.keys(changed).length} change${Object.keys(changed).length > 1 ? 's' : ''})` : ''}
          </Button>
        </>
      }
    >
      <FormGrid>
        <Field label="Personal phone"><Input {...f('phone')} /></Field>
        <Field label="Personal email"><Input type="email" {...f('personal_email')} /></Field>
        <Field label="Present address" className="sm:col-span-2"><Textarea rows={2} {...f('present_address')} /></Field>
        <Field label="Permanent address" className="sm:col-span-2"><Textarea rows={2} {...f('permanent_address')} /></Field>
        <Field label="Emergency contact name"><Input {...f('emergency_contact.name')} /></Field>
        <Field label="Emergency contact phone"><Input {...f('emergency_contact.phone')} /></Field>
        <Field label="Relation"><Select {...f('emergency_contact.relation')} options={['spouse', 'parent', 'sibling', 'child', 'friend', 'other'].map((r) => ({ value: r, label: r }))} placeholder="—" /></Field>
        <Field label="Marital status"><Select {...f('marital_status')} options={['single', 'married', 'divorced', 'widowed'].map((r) => ({ value: r, label: r }))} placeholder="—" /></Field>
        <Field label="Blood group"><Select {...f('blood_group')} options={['A+', 'A-', 'B+', 'B-', 'O+', 'O-', 'AB+', 'AB-'].map((b) => ({ value: b, label: b }))} placeholder="—" /></Field>
        <Field label="Note for HR" className="sm:col-span-2"><Textarea rows={2} value={reason} onChange={(ev) => setReason(ev.target.value)} placeholder="Optional — e.g. moved house" /></Field>
      </FormGrid>
    </Modal>
  );
}

export function MyProfilePage() {
  const { data: e, isLoading, error, refetch } = useMyEmployee();
  const [tab, setTab] = useState('personal');
  const [open, setOpen] = useState(false);
  const requests = useMyChangeRequests(e?.id);
  const history = useEmployeeHistory(tab === 'history' ? e?.id : undefined);

  if (isLoading) return <Skeleton className="h-96 w-full" />;
  if (error || !e) return <Card><ErrorState message={apiErrorMessage(error)} onRetry={refetch} /></Card>;
  const pending = requests.data?.find((r) => r.status === 'pending');

  return (
    <div>
      <ProfileHeader
        e={e}
        actions={
          <Button variant="outline" icon={<Pencil className="h-4 w-4" />} disabled={!!pending} onClick={() => setOpen(true)} title={pending ? 'You already have a pending request' : undefined}>
            Request change
          </Button>
        }
      />
      {pending && (
        <Alert tone="amber" className="mb-6" title="Change request pending with HR">
          {pending.changes.map((c) => c.label).join(', ')} — submitted {formatDateTime(pending.created_at)}
        </Alert>
      )}
      <Tabs
        className="mb-6"
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'personal', label: 'Personal' },
          { key: 'employment', label: 'Employment' },
          { key: 'documents', label: 'Documents' },
          { key: 'credentials', label: 'Credentials', hidden: e.staff_category !== 'clinical' || !pathAvailable('/compliance', useAuth.getState().user?.modules) },
          { key: 'requests', label: 'Change requests', count: requests.data?.length },
          { key: 'history', label: 'History' },
        ]}
      />
      {tab === 'personal' && <PersonalSection e={e} />}
      {tab === 'employment' && <EmploymentSection e={e} />}
      {tab === 'documents' && <EmployeeDocumentsPanel employeeId={e.id} />}
      {tab === 'credentials' && <EmployeeCredentialsPanel employeeId={e.id} />}
      {tab === 'history' && <HistorySection events={history.data} loading={history.isLoading} />}
      {tab === 'requests' && (
        <Card>
          <CardHeader title="My change requests" />
          {!requests.data?.length ? (
            <p className="text-sm text-ink-muted">You haven't requested any changes.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {requests.data.map((r) => (
                <li key={r.id} className="flex flex-wrap items-start justify-between gap-2 py-3">
                  <div>
                    <p className="text-sm font-medium text-ink">{r.changes.map((c) => c.label).join(', ')}</p>
                    <p className="text-xs text-ink-muted">Submitted {formatDateTime(r.created_at)}{r.decision_reason ? ` · HR note: ${r.decision_reason}` : ''}</p>
                  </div>
                  <StatusBadge status={r.status} />
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      <RequestChangeModal e={e} open={open} onClose={() => setOpen(false)} />
    </div>
  );
}
