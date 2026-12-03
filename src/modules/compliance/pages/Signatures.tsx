import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Bell, FileSignature, Megaphone, Plus, Send } from 'lucide-react';
import {
  Alert,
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
  ErrorState,
  Field,
  FormGrid,
  Input,
  Modal,
  PageHeader,
  ProgressBar,
  Select,
  Skeleton,
  StatusBadge,
  Tabs,
  Timeline,
} from '@/components/ui';
import { Can } from '@/auth/guards';
import { employeeOptions, toOptions, useDepartments, useEmployeeOptions } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { formatDate, formatDateTime } from '@/lib/utils';
import { markSignatureViewed, useCampaignAction, useCampaignStatus, useCampaigns, useCreateCampaign, useCreateSignature, useSignatureAction, useSignatureRequests } from '../api';
import type { AckCampaign, SignatureRequest } from '../types';
import { addDays, CADRES } from '../components/status';

export function SignersList({ r }: { r: SignatureRequest }) {
  return (
    <ul className="space-y-1">
      {r.signers.map((s) => (
        <li key={s.employee_id + s.order} className="flex items-center gap-2 text-xs">
          <span className="w-4 text-ink-muted">{s.order}.</span>
          <span className="text-ink">{s.employee?.name}</span>
          <span className="text-ink-muted">({s.role})</span>
          <StatusBadge status={s.status} />
        </li>
      ))}
    </ul>
  );
}

/** Honest signing: signer sees the exact version + hash and what the signature means. */
export function SignModal({ r, onClose }: { r: SignatureRequest | null; onClose: () => void }) {
  const act = useSignatureAction();
  const [consent, setConsent] = useState(false);
  const [decline, setDecline] = useState(false);
  const rid = r?.id;
  const needsView = !!r?.my_action;
  useEffect(() => {
    setConsent(false);
    if (rid && needsView) markSignatureViewed(rid).catch(() => undefined);
  }, [rid, needsView]);
  if (!r) return null;
  const isAck = r.my_action === 'acknowledge';
  return (
    <>
      <Modal
        open={!!r && !decline}
        onClose={onClose}
        size="lg"
        title={isAck ? 'Acknowledge document' : 'Review & sign'}
        description={r.title}
        footer={
          <>
            <Button variant="outline" onClick={() => setDecline(true)}>
              Decline…
            </Button>
            <Button
              disabled={!consent}
              loading={act.isPending}
              icon={<FileSignature className="h-4 w-4" />}
              onClick={() => act.mutate({ id: r.id, action: isAck ? 'acknowledge' : 'sign', consent: true, confirm: true, version_no: r.version_no }, { onSuccess: onClose })}
            >
              {isAck ? 'Acknowledge' : 'Sign'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <DescriptionList
            items={[
              { label: 'Document', value: r.title },
              { label: 'Version', value: `v${r.version_no}` },
              { label: 'Document fingerprint', value: <span className="font-mono text-xs">{r.doc_hash}</span> },
              { label: 'Deadline', value: formatDate(r.deadline) },
              { label: 'Issued by', value: r.created_by_name },
              { label: 'Order', value: r.mode === 'sequential' ? 'Sequential' : 'Parallel' },
            ]}
          />
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-ink-soft">
            <p className="font-medium text-ink">Document preview</p>
            <p className="mt-1">This is a demo preview of “{r.title}” (v{r.version_no}). In production the exact PDF version you are signing is shown here.</p>
          </div>
          <SignersList r={r} />
          <Checkbox
            checked={consent}
            onChange={(e) => setConsent(e.target.checked)}
            label={isAck ? 'I have read and understood this document (version shown above).' : 'I intend to electronically sign this exact version. My identity, time, device and the document fingerprint will be recorded.'}
          />
        </div>
      </Modal>
      <ConfirmDialog
        open={decline}
        onClose={() => setDecline(false)}
        title="Decline to sign?"
        message="HR will be notified with your reason and may reissue a corrected version."
        tone="danger"
        confirmLabel="Decline"
        requireReason
        loading={act.isPending}
        onConfirm={(reason) => act.mutate({ id: r.id, action: 'decline', reason }, { onSuccess: () => (setDecline(false), onClose()) })}
      />
    </>
  );
}

function NewSignatureModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const emps = useEmployeeOptions({});
  const create = useCreateSignature();
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<'sign' | 'ack'>('sign');
  const [mode, setMode] = useState<'sequential' | 'parallel'>('sequential');
  const [signer, setSigner] = useState('');
  const [counter, setCounter] = useState('');
  const [deadline, setDeadline] = useState(addDays(7));
  const [err, setErr] = useState<Record<string, string>>({});
  useEffect(() => {
    if (open) {
      setTitle('');
      setKind('sign');
      setMode('sequential');
      setSigner('');
      setCounter('');
      setDeadline(addDays(7));
      setErr({});
    }
  }, [open]);
  const opts = employeeOptions(emps.data);
  const submit = (send: boolean) => {
    const e: Record<string, string> = {};
    if (!title.trim()) e.title = 'Required';
    if (!signer) e.signer = 'Choose the signer';
    if (counter && counter === signer) e.counter = 'Countersigner must be a different person';
    if (!deadline) e.deadline = 'Required';
    setErr(e);
    if (Object.keys(e).length) return;
    create.mutate(
      {
        title: title.trim(),
        kind,
        mode,
        deadline,
        send,
        signers: [{ employee_id: signer, role: kind === 'ack' ? 'acknowledger' : 'signer' }, ...(kind === 'sign' && counter ? [{ employee_id: counter, role: 'countersigner' as const }] : [])],
      },
      { onSuccess: onClose },
    );
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title="New signature / acknowledgement request"
      footer={
        <>
          <Button variant="outline" onClick={() => submit(false)} loading={create.isPending}>
            Save draft
          </Button>
          <Button icon={<Send className="h-4 w-4" />} onClick={() => submit(true)} loading={create.isPending}>
            Send now
          </Button>
        </>
      }
    >
      <FormGrid>
        <Field label="Document title" required error={err.title} className="sm:col-span-2">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Contract amendment — on-call allowance" />
        </Field>
        <Field label="Type">
          <Select value={kind} onChange={(e) => setKind(e.target.value as 'sign' | 'ack')} options={[{ value: 'sign', label: 'E-signature' }, { value: 'ack', label: 'Acknowledgement' }]} />
        </Field>
        <Field label="Order">
          <Select value={mode} onChange={(e) => setMode(e.target.value as 'sequential' | 'parallel')} options={[{ value: 'sequential', label: 'Sequential (signer, then countersigner)' }, { value: 'parallel', label: 'Parallel' }]} />
        </Field>
        <Field label={kind === 'ack' ? 'Employee' : 'Signer'} required error={err.signer}>
          <Select value={signer} onChange={(e) => setSigner(e.target.value)} options={opts} placeholder="Select employee" />
        </Field>
        {kind === 'sign' && (
          <Field label="Countersigner" error={err.counter} hint="Must differ from the signer">
            <Select value={counter} onChange={(e) => setCounter(e.target.value)} options={opts.filter((o) => o.value !== signer)} placeholder="Optional" />
          </Field>
        )}
        <Field label="Deadline" required error={err.deadline}>
          <Input type="date" min={addDays(0)} value={deadline} onChange={(e) => setDeadline(e.target.value)} />
        </Field>
      </FormGrid>
    </Modal>
  );
}

function NewCampaignModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const depts = useDepartments();
  const create = useCreateCampaign();
  const [f, setF] = useState({ title: '', document_title: '', version: 'v1.0', due_date: addDays(14), cadres: [] as string[], department: '' });
  const [err, setErr] = useState<Record<string, string>>({});
  useEffect(() => {
    if (open) {
      setF({ title: '', document_title: '', version: 'v1.0', due_date: addDays(14), cadres: [], department: '' });
      setErr({});
    }
  }, [open]);
  const submit = () => {
    const e: Record<string, string> = {};
    if (!f.title.trim()) e.title = 'Required';
    if (!f.version.trim()) e.version = 'Required';
    if (!f.due_date) e.due_date = 'Required';
    setErr(e);
    if (Object.keys(e).length) return;
    create.mutate({ title: f.title, document_title: f.document_title || undefined, version: f.version, due_date: f.due_date, cadres: f.cadres, department_ids: f.department ? [f.department] : undefined }, { onSuccess: onClose });
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title="Launch policy acknowledgement campaign"
      description="Acknowledgements are version-specific — publishing a new version re-opens the requirement."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={<Megaphone className="h-4 w-4" />} onClick={submit} loading={create.isPending}>
            Launch campaign
          </Button>
        </>
      }
    >
      <FormGrid>
        <Field label="Campaign title" required error={err.title} className="sm:col-span-2">
          <Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Hand Hygiene Policy v4" />
        </Field>
        <Field label="Policy document">
          <Input value={f.document_title} onChange={(e) => setF({ ...f, document_title: e.target.value })} />
        </Field>
        <Field label="Version" required error={err.version}>
          <Input value={f.version} onChange={(e) => setF({ ...f, version: e.target.value })} />
        </Field>
        <Field label="Due date" required error={err.due_date}>
          <Input type="date" min={addDays(0)} value={f.due_date} onChange={(e) => setF({ ...f, due_date: e.target.value })} />
        </Field>
        <Field label="Department (optional)">
          <Select value={f.department} onChange={(e) => setF({ ...f, department: e.target.value })} options={toOptions(depts.data)} placeholder="All departments" />
        </Field>
        <fieldset className="sm:col-span-2">
          <legend className="mb-1.5 text-xs font-medium text-ink-soft">Target cadres (empty = everyone)</legend>
          <div className="flex flex-wrap gap-4">
            {CADRES.map((c) => (
              <Checkbox key={c.value} label={c.label} checked={f.cadres.includes(c.value)} onChange={(e) => setF({ ...f, cadres: e.target.checked ? [...f.cadres, c.value] : f.cadres.filter((x) => x !== c.value) })} />
            ))}
          </div>
        </fieldset>
      </FormGrid>
    </Modal>
  );
}

function CampaignDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const q = useCampaignStatus(id ?? undefined);
  const act = useCampaignAction();
  const [close, setClose] = useState(false);
  const d = q.data;
  return (
    <Drawer
      open={!!id}
      onClose={onClose}
      width="lg"
      title={d?.title ?? 'Campaign'}
      footer={
        d?.status === 'active' ? (
          <Can permission={['compliance.manage', 'documents.manage']}>
            <Button variant="outline" onClick={() => setClose(true)}>
              Close campaign
            </Button>
            <Button icon={<Bell className="h-4 w-4" />} disabled={!d.outstanding.length} loading={act.isPending} onClick={() => act.mutate({ id: d.id, action: 'remind' })}>
              Chase {d.outstanding.length} outstanding
            </Button>
          </Can>
        ) : undefined
      }
    >
      {q.isLoading ? (
        <Skeleton className="h-64" />
      ) : q.error ? (
        <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
      ) : d ? (
        <div className="space-y-5">
          <DescriptionList items={[{ label: 'Document', value: `${d.document_title} (${d.version})` }, { label: 'Target', value: d.target_label }, { label: 'Due', value: formatDate(d.due_date) }, { label: 'Status', value: <StatusBadge status={d.status} /> }]} />
          <div>
            <p className="mb-1 text-sm font-medium text-ink">
              {d.pct === null ? '—' : `${d.pct}%`} acknowledged ({d.acknowledged}/{d.targeted})
            </p>
            <ProgressBar value={d.pct ?? 0} tone={(d.pct ?? 0) >= 90 ? 'green' : (d.pct ?? 0) >= 60 ? 'amber' : 'red'} label="Completion" />
          </div>
          <section>
            <h3 className="mb-2 text-sm font-semibold text-ink">Outstanding ({d.outstanding.length})</h3>
            {d.outstanding.length ? (
              <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">
                {d.outstanding.map((e) => (
                  <li key={e.id} className="flex justify-between px-3 py-2">
                    <span>{e.name}</span>
                    <span className="text-xs text-ink-muted">{e.department}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-ink-muted">Everyone has acknowledged.</p>
            )}
          </section>
          <section>
            <h3 className="mb-2 text-sm font-semibold text-ink">Acknowledged ({d.done.length})</h3>
            <ul className="max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200 text-sm">
              {d.done.map((e) => (
                <li key={e.id} className="flex justify-between px-3 py-2">
                  <span>{e.name}</span>
                  <span className="text-xs text-ink-muted">
                    {e.version_acked} · {formatDateTime(e.acknowledged_at)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      ) : null}
      <ConfirmDialog open={close} onClose={() => setClose(false)} title="Close campaign?" message="Outstanding employees will no longer be chased." confirmLabel="Close campaign" loading={act.isPending} onConfirm={() => d && act.mutate({ id: d.id, action: 'close' }, { onSuccess: () => setClose(false) })} />
    </Drawer>
  );
}

export function SignaturesPage() {
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') ?? 'requests';
  const [state, setState] = useState('');
  const reqs = useSignatureRequests({ state: state || undefined });
  const camps = useCampaigns();
  const act = useSignatureAction();
  const [open, setOpen] = useState<SignatureRequest | null>(null);
  const [newReq, setNewReq] = useState(false);
  const [newCamp, setNewCamp] = useState(false);
  const [campId, setCampId] = useState<string | null>(null);
  const current = useMemo(() => (open ? reqs.data?.find((r) => r.id === open.id) ?? open : null), [open, reqs.data]);

  return (
    <div>
      <PageHeader
        title="E-sign & acknowledgements"
        subtitle="Draft → Sent → Viewed → Signed/Acknowledged → Completed, or Declined/Expired. Every transition is recorded; completed evidence is sealed."
        actions={
          <Can permission={['compliance.manage', 'documents.manage']}>
            {tab === 'requests' ? (
              <Button icon={<Plus className="h-4 w-4" />} onClick={() => setNewReq(true)}>
                New request
              </Button>
            ) : (
              <Button icon={<Megaphone className="h-4 w-4" />} onClick={() => setNewCamp(true)}>
                New campaign
              </Button>
            )}
          </Can>
        }
      />
      <Tabs
        className="mb-4"
        value={tab}
        onChange={(k) => setSp({ tab: k }, { replace: true })}
        tabs={[
          { key: 'requests', label: 'Signature requests', count: reqs.data?.length },
          { key: 'campaigns', label: 'Policy campaigns', count: camps.data?.length },
        ]}
      />
      {tab === 'requests' ? (
        <>
          <div className="mb-4 flex">
            <Select
              aria-label="State"
              className="w-56"
              value={state}
              onChange={(e) => setState(e.target.value)}
              placeholder="All states"
              options={['draft', 'sent', 'viewed', 'signed', 'acknowledged', 'completed', 'declined', 'expired'].map((s) => ({ value: s, label: s[0]!.toUpperCase() + s.slice(1) }))}
            />
          </div>
          <DataTable
            rows={reqs.data}
            rowKey={(r) => r.id}
            loading={reqs.isLoading}
            error={reqs.error ? apiErrorMessage(reqs.error) : null}
            onRetry={() => reqs.refetch()}
            onRowClick={setOpen}
            empty={<EmptyState icon={FileSignature} title="No signature requests" />}
            columns={[
              { key: 't', header: 'Document', cell: (r) => <div><p className="font-medium text-ink">{r.title}</p><p className="text-xs text-ink-muted">v{r.version_no} · {r.kind === 'ack' ? 'Acknowledgement' : 'E-signature'} · {r.mode}</p></div> },
              { key: 's', header: 'Signers', cell: (r) => <SignersList r={r} /> },
              { key: 'st', header: 'State', cell: (r) => <StatusBadge status={r.state} /> },
              { key: 'd', header: 'Deadline', cell: (r) => formatDate(r.deadline) },
              { key: 'c', header: 'Created', cell: (r) => <div><p>{r.created_by_name}</p><p className="text-xs text-ink-muted">{formatDate(r.created_at)}</p></div> },
            ]}
          />
        </>
      ) : camps.isLoading ? (
        <Skeleton className="h-48" />
      ) : camps.error ? (
        <Card>
          <ErrorState message={apiErrorMessage(camps.error)} onRetry={() => camps.refetch()} />
        </Card>
      ) : !camps.data?.length ? (
        <Card>
          <EmptyState icon={Megaphone} title="No campaigns yet" description="Launch a campaign to collect policy acknowledgements." />
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {camps.data.map((c: AckCampaign) => (
            <button key={c.id} onClick={() => setCampId(c.id)} className="text-left">
              <Card className="h-full transition hover:border-brand-300">
                <CardHeader title={c.title} subtitle={`${c.document_title} · ${c.version} · ${c.target_label}`} actions={<StatusBadge status={c.status} />} />
                <p className="mb-1 text-sm text-ink">
                  <span className="text-lg font-semibold">{c.pct === null ? '—' : `${c.pct}%`}</span> <span className="text-ink-muted">acknowledged ({c.acknowledged}/{c.targeted})</span>
                </p>
                <ProgressBar value={c.pct ?? 0} tone={(c.pct ?? 0) >= 90 ? 'green' : (c.pct ?? 0) >= 60 ? 'amber' : 'red'} label={`${c.title} completion`} />
                <p className="mt-2 text-xs text-ink-muted">Due {formatDate(c.due_date)} · created by {c.created_by_name}</p>
              </Card>
            </button>
          ))}
        </div>
      )}

      <Drawer
        open={!!current}
        onClose={() => setOpen(null)}
        width="lg"
        title={current?.title ?? ''}
        footer={
          current?.state === 'draft' ? (
            <Can permission={['compliance.manage', 'documents.manage']}>
              <Button icon={<Send className="h-4 w-4" />} loading={act.isPending} onClick={() => act.mutate({ id: current.id, action: 'send' })}>
                Send
              </Button>
            </Can>
          ) : undefined
        }
      >
        {current && (
          <div className="space-y-5">
            <div className="flex flex-wrap gap-2">
              <StatusBadge status={current.state} />
              {current.state === 'completed' && <Badge tone="purple">Evidence sealed</Badge>}
            </div>
            {current.state === 'declined' && <Alert tone="red" title="Declined">{current.signers.find((s) => s.status === 'declined')?.decline_reason}</Alert>}
            {current.state === 'expired' && <Alert tone="amber" title="Expired">The deadline passed before all parties signed. Reissue the document to continue.</Alert>}
            <DescriptionList items={[{ label: 'Version', value: `v${current.version_no}` }, { label: 'Fingerprint', value: <span className="font-mono text-xs">{current.doc_hash}</span> }, { label: 'Deadline', value: formatDate(current.deadline) }, { label: 'Order', value: current.mode }]} />
            <section>
              <h3 className="mb-2 text-sm font-semibold text-ink">Signers</h3>
              <SignersList r={current} />
            </section>
            <section>
              <h3 className="mb-3 text-sm font-semibold text-ink">Event trail</h3>
              <Timeline items={current.events.map((e, i) => ({ id: String(i), title: e.action, meta: formatDateTime(e.at), body: e.note ?? undefined, tone: /declin/i.test(e.action) ? 'red' : /complet|sign|acknowledg/i.test(e.action) ? 'green' : undefined }))} />
            </section>
          </div>
        )}
      </Drawer>
      <NewSignatureModal open={newReq} onClose={() => setNewReq(false)} />
      <NewCampaignModal open={newCamp} onClose={() => setNewCamp(false)} />
      <CampaignDrawer id={campId} onClose={() => setCampId(null)} />
    </div>
  );
}
