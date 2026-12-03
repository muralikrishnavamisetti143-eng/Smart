import { useEffect, useState } from 'react';
import { CreditCard, KeyRound, Plus, UserPlus } from 'lucide-react';
import { Alert, Button, Card, CardHeader, ConfirmDialog, DataTable, EmptyState, ErrorState, Field, FilterBar, Input, Modal, PageHeader, ProgressBar, SearchInput, Select, Skeleton, StatusBadge, Tabs, type Column } from '@/components/ui';
import { Can } from '@/auth/guards';
import { apiErrorMessage } from '@/lib/http';
import { formatDate, formatDateTime } from '@/lib/utils';
import { useAccessCards, useEnroll, useEnrollmentCoverage, useEnrollments, useMapCard, useResetPin, useRevokeCard, useRevokeEnrollment } from '../api';
import { EmployeeCell, EmployeeSelect } from '../components/shared';
import type { AccessCard, Enrollment, EnrollmentChannel } from '../types';

const CHANNEL_LABEL: Record<string, string> = { pin: 'Kiosk PIN', qr: 'Personal QR', mobile: 'Mobile app', web: 'Web punch', card: 'Access card' };
const CHANNEL_OPTIONS = (['pin', 'qr', 'mobile', 'web'] as EnrollmentChannel[]).map((c) => ({ value: c, label: CHANNEL_LABEL[c]! }));

export default function EnrolmentPage() {
  const [tab, setTab] = useState('enrolments');
  return (
    <div>
      <PageHeader title="Enrolment & access cards" subtitle="Enrol staff on capture channels (PIN, QR, mobile, web) and map or revoke access cards. PINs and card secrets are never displayed." />
      <Tabs className="mb-4" value={tab} onChange={setTab} tabs={[{ key: 'enrolments', label: 'Channel enrolments' }, { key: 'cards', label: 'Access cards' }, { key: 'coverage', label: 'Coverage' }]} />
      {tab === 'enrolments' ? <Enrolments /> : tab === 'cards' ? <Cards /> : <Coverage />}
    </div>
  );
}

function PinInput({ value, onChange, id, label }: { value: string; onChange: (v: string) => void; id: string; label: string }) {
  return (
    <Field label={label} required htmlFor={id} error={value && !/^\d{4,6}$/.test(value) ? '4–6 digits' : undefined}>
      <Input id={id} type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))} />
    </Field>
  );
}

function Enrolments() {
  const [channel, setChannel] = useState('');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const list = useEnrollments({ channel, status, q, page });
  const [enrolOpen, setEnrolOpen] = useState(false);
  const [form, setForm] = useState({ employee_id: '', channel: 'pin' as EnrollmentChannel, pin: '', pin2: '' });
  const [reset, setReset] = useState<Enrollment | null>(null);
  const [newPin, setNewPin] = useState({ a: '', b: '' });
  const [revoke, setRevoke] = useState<Enrollment | null>(null);
  const enroll = useEnroll(() => setEnrolOpen(false));
  const resetM = useResetPin(() => setReset(null));
  const revokeM = useRevokeEnrollment();

  useEffect(() => {
    if (enrolOpen) setForm({ employee_id: '', channel: 'pin', pin: '', pin2: '' });
  }, [enrolOpen]);
  useEffect(() => setNewPin({ a: '', b: '' }), [reset]);

  const pinOk = form.channel !== 'pin' || (/^\d{4,6}$/.test(form.pin) && form.pin === form.pin2);
  const columns: Column<Enrollment>[] = [
    { key: 'emp', header: 'Employee', cell: (r) => <EmployeeCell emp={r.employee} /> },
    { key: 'ch', header: 'Channel', cell: (r) => CHANNEL_LABEL[r.channel] },
    { key: 'st', header: 'Status', cell: (r) => <div><StatusBadge status={r.status === 'locked' ? 'blocked' : r.status} label={r.status === 'locked' ? 'PIN locked' : undefined} />{r.locked_until && r.status === 'locked' && <p className="mt-0.5 text-xs text-ink-muted">until {formatDateTime(r.locked_until)}</p>}</div> },
    { key: 'pin', header: 'PIN', cell: (r) => (r.channel === 'pin' ? (r.pin_set ? <span className="font-mono text-ink-muted">••••</span> : 'Not set') : '—') },
    { key: 'at', header: 'Enrolled', cell: (r) => <span className="text-xs">{formatDate(r.enrolled_at)}{r.enrolled_by ? ` · ${r.enrolled_by}` : ''}</span> },
    {
      key: 'act',
      header: '',
      align: 'right',
      cell: (r) =>
        r.status !== 'revoked' ? (
          <Can permission="devices.manage">
            <div className="flex justify-end gap-1">
              {r.channel === 'pin' && (
                <Button size="sm" variant="ghost" icon={<KeyRound className="h-3.5 w-3.5" />} onClick={() => setReset(r)}>
                  {r.status === 'locked' ? 'Unlock / reset' : 'Reset PIN'}
                </Button>
              )}
              <Button size="sm" variant="ghost" className="text-red-700" onClick={() => setRevoke(r)}>
                Revoke
              </Button>
            </div>
          </Can>
        ) : null,
    },
  ];

  return (
    <>
      <FilterBar>
        <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search employee…" />
        <Select aria-label="Channel" value={channel} onChange={(e) => { setChannel(e.target.value); setPage(1); }} options={CHANNEL_OPTIONS} placeholder="All channels" />
        <Select aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} options={[{ value: 'active', label: 'Active' }, { value: 'locked', label: 'PIN locked' }, { value: 'revoked', label: 'Revoked' }]} placeholder="Any status" />
        <Can permission="devices.manage">
          <Button icon={<UserPlus className="h-4 w-4" />} onClick={() => setEnrolOpen(true)}>
            Enrol employee
          </Button>
        </Can>
      </FilterBar>
      <DataTable columns={columns} rows={list.data?.items} rowKey={(r) => r.id} loading={list.isLoading} error={list.isError ? apiErrorMessage(list.error) : null} onRetry={() => list.refetch()} page={page} pageSize={list.data?.page_size} total={list.data?.total} onPageChange={setPage} empty={<EmptyState title="No enrolments" />} />

      <Modal
        open={enrolOpen}
        onClose={() => setEnrolOpen(false)}
        title="Enrol employee on a channel"
        footer={
          <>
            <Button variant="outline" onClick={() => setEnrolOpen(false)}>
              Cancel
            </Button>
            <Button disabled={!form.employee_id || !pinOk} loading={enroll.isPending} onClick={() => enroll.mutate({ employee_id: form.employee_id, channel: form.channel, pin: form.channel === 'pin' ? form.pin : undefined })}>
              Enrol
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Employee" required>
            <EmployeeSelect value={form.employee_id} onChange={(v) => setForm({ ...form, employee_id: v })} />
          </Field>
          <Field label="Channel" required>
            <Select value={form.channel} onChange={(e) => setForm({ ...form, channel: e.target.value as EnrollmentChannel })} options={CHANNEL_OPTIONS} />
          </Field>
          {form.channel === 'pin' && (
            <>
              <PinInput id="en-pin" label="Kiosk PIN (4–6 digits)" value={form.pin} onChange={(v) => setForm({ ...form, pin: v })} />
              <PinInput id="en-pin2" label="Confirm PIN" value={form.pin2} onChange={(v) => setForm({ ...form, pin2: v })} />
              {form.pin2 && form.pin !== form.pin2 && <p className="text-xs text-red-600">PINs do not match.</p>}
              <p className="text-xs text-ink-muted">The PIN is stored hashed and is never shown again. Share it with the employee in person.</p>
            </>
          )}
          {form.channel === 'qr' && <Alert tone="blue">A personal, rotating QR is generated server-side and shown in the employee's mobile app.</Alert>}
        </div>
      </Modal>

      <Modal
        open={!!reset}
        onClose={() => setReset(null)}
        size="sm"
        title={`Reset kiosk PIN — ${reset?.employee?.name ?? ''}`}
        footer={
          <>
            <Button variant="outline" onClick={() => setReset(null)}>
              Cancel
            </Button>
            <Button disabled={!/^\d{4,6}$/.test(newPin.a) || newPin.a !== newPin.b} loading={resetM.isPending} onClick={() => reset && resetM.mutate({ id: reset.id, pin: newPin.a })}>
              Reset PIN
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <PinInput id="rp-a" label="New PIN" value={newPin.a} onChange={(v) => setNewPin({ ...newPin, a: v })} />
          <PinInput id="rp-b" label="Confirm new PIN" value={newPin.b} onChange={(v) => setNewPin({ ...newPin, b: v })} />
          <p className="text-xs text-ink-muted">Resetting also clears any lockout. The employee is notified.</p>
        </div>
      </Modal>

      <ConfirmDialog
        open={!!revoke}
        onClose={() => setRevoke(null)}
        loading={revokeM.isPending}
        tone="danger"
        title={`Revoke ${revoke ? CHANNEL_LABEL[revoke.channel] : ''} for ${revoke?.employee?.name ?? ''}?`}
        message="The employee can no longer identify on this channel. Re-enrol to restore access."
        requireReason
        confirmLabel="Revoke"
        onConfirm={(reason) => revoke && revokeM.mutate({ id: revoke.id, reason }, { onSuccess: () => setRevoke(null) })}
      />
    </>
  );
}

function Cards() {
  const [status, setStatus] = useState('active');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const cards = useAccessCards({ status, q, page });
  const [mapOpen, setMapOpen] = useState(false);
  const [form, setForm] = useState({ card_uid: '', employee_id: '' });
  const [revoke, setRevoke] = useState<AccessCard | null>(null);
  const mapM = useMapCard(() => setMapOpen(false));
  const revokeM = useRevokeCard(() => setRevoke(null));
  useEffect(() => {
    if (mapOpen) setForm({ card_uid: '', employee_id: '' });
  }, [mapOpen]);
  const uidOk = /^[0-9A-Fa-f]{8,20}$/.test(form.card_uid);

  const columns: Column<AccessCard>[] = [
    { key: 'uid', header: 'Card UID', cell: (c) => <span className="font-mono text-sm">{c.card_uid}</span> },
    { key: 'emp', header: 'Employee', cell: (c) => <EmployeeCell emp={c.employee} /> },
    { key: 'st', header: 'Status', cell: (c) => <StatusBadge status={c.status} /> },
    { key: 'iss', header: 'Issued', cell: (c) => formatDate(c.issued_at) },
    { key: 'rev', header: 'Revoked', cell: (c) => (c.revoked_at ? <span className="text-xs">{formatDate(c.revoked_at)} — {c.revoke_reason}</span> : '—') },
    {
      key: 'act',
      header: '',
      align: 'right',
      cell: (c) =>
        c.status === 'active' ? (
          <Can permission="devices.manage">
            <Button size="sm" variant="ghost" className="text-red-700" onClick={() => setRevoke(c)}>
              Revoke
            </Button>
          </Can>
        ) : null,
    },
  ];

  return (
    <>
      <FilterBar>
        <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search employee or UID…" />
        <Select aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} options={[{ value: 'active', label: 'Active' }, { value: 'revoked', label: 'Revoked' }]} placeholder="Any status" />
        <Can permission="devices.manage">
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setMapOpen(true)}>
            Map card
          </Button>
        </Can>
      </FilterBar>
      <DataTable columns={columns} rows={cards.data?.items} rowKey={(c) => c.id} loading={cards.isLoading} error={cards.isError ? apiErrorMessage(cards.error) : null} onRetry={() => cards.refetch()} page={page} pageSize={cards.data?.page_size} total={cards.data?.total} onPageChange={setPage} empty={<EmptyState icon={CreditCard} title="No cards" />} />

      <Modal
        open={mapOpen}
        onClose={() => setMapOpen(false)}
        title="Map access card"
        footer={
          <>
            <Button variant="outline" onClick={() => setMapOpen(false)}>
              Cancel
            </Button>
            <Button disabled={!uidOk || !form.employee_id} loading={mapM.isPending} onClick={() => mapM.mutate({ card_uid: form.card_uid.toUpperCase(), employee_id: form.employee_id })}>
              Map card
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Card UID" required htmlFor="cd-uid" error={form.card_uid && !uidOk ? '8–20 hex characters' : undefined} hint="Tap the card on a USB reader or type the UID printed on it.">
            <Input id="cd-uid" className="font-mono uppercase" value={form.card_uid} onChange={(e) => setForm({ ...form, card_uid: e.target.value.trim() })} autoComplete="off" />
          </Field>
          <Field label="Employee" required>
            <EmployeeSelect value={form.employee_id} onChange={(v) => setForm({ ...form, employee_id: v })} />
          </Field>
          <Alert tone="amber">One active card per employee: if they already hold a card, it is revoked automatically (re-issue for lost cards).</Alert>
        </div>
      </Modal>
      <ConfirmDialog
        open={!!revoke}
        onClose={() => setRevoke(null)}
        loading={revokeM.isPending}
        tone="danger"
        title={`Revoke card ${revoke?.card_uid ?? ''}?`}
        message={`Further swipes with this card (${revoke?.employee?.name ?? ''}) will be quarantined for review. Revoked cards cannot be re-used.`}
        requireReason
        reasonLabel="Reason (e.g. lost, damaged, employee exited)"
        confirmLabel="Revoke card"
        onConfirm={(reason) => revoke && reason && revokeM.mutate({ uid: revoke.card_uid, id: revoke.id, reason })}
      />
    </>
  );
}

function Coverage() {
  const cov = useEnrollmentCoverage();
  if (cov.isLoading) return <Skeleton className="h-64 w-full" />;
  if (cov.isError) return <Card><ErrorState message={apiErrorMessage(cov.error)} onRetry={() => cov.refetch()} /></Card>;
  const d = cov.data!;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader title="Enrolment coverage" subtitle={`${d.headcount} staff in scope`} />
        <ul className="space-y-4">
          {d.channels.map((c) => (
            <li key={c.channel}>
              <div className="mb-1 flex justify-between text-sm">
                <span>{CHANNEL_LABEL[c.channel] ?? c.channel}</span>
                <span className="font-medium">
                  {c.enrolled} / {d.headcount} ({d.headcount ? Math.round((c.enrolled / d.headcount) * 100) : 0}%)
                </span>
              </div>
              <ProgressBar value={c.enrolled} max={d.headcount} label={`${CHANNEL_LABEL[c.channel]} coverage`} />
            </li>
          ))}
        </ul>
      </Card>
      <Card>
        <CardHeader title="Not enrolled for kiosk PIN" subtitle="These staff cannot identify at kiosks by code + PIN." />
        {d.missing_pin.length ? (
          <ul className="divide-y divide-slate-100">
            {d.missing_pin.map((e) => (
              <li key={e.id} className="py-2">
                <EmployeeCell emp={e} />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title="Everyone is enrolled" />
        )}
      </Card>
    </div>
  );
}
