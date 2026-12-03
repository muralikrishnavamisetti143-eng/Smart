import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CheckCircle2, FileUp, Pencil, Plus } from 'lucide-react';
import { Alert, Badge, Button, DataTable, EmptyState, Field, FileUpload, FormGrid, Input, Modal, PageHeader, Select, StatusBadge, Tabs, Textarea, type Option, type Tone } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { employeeOptions, useEmployeeOptions } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { formatDate } from '@/lib/utils';
import {
  useAddEvidence,
  useCloseFinding,
  useCreateCertificate,
  useCreateFinding,
  useCreateIsoItem,
  useIsoCertificates,
  useIsoFindings,
  useIsoItems,
  useUpdateFinding,
  useUpdateIsoItem,
} from '../api';
import type { IsoFinding, IsoItem } from '../types';
import { addDays, ExpiryText } from '../components/status';

interface FieldDef {
  name: string;
  label: string;
  type?: 'text' | 'date' | 'select' | 'textarea' | 'file';
  options?: Option[];
  required?: boolean;
  full?: boolean;
  hint?: string;
}

/** Small config-driven form modal for the ISO registers. File fields submit `file_name` + `size_kb`. */
function FormModal({ open, onClose, title, description, fields, initial, submitLabel, loading, onSubmit }: { open: boolean; onClose: () => void; title: string; description?: string; fields: FieldDef[]; initial?: Record<string, string>; submitLabel: string; loading?: boolean; onSubmit: (v: Record<string, string | number>, files: Record<string, File | undefined>) => void }) {
  const [v, setV] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<Record<string, File | null>>({});
  const [err, setErr] = useState<Record<string, string>>({});
  useEffect(() => {
    if (open) {
      setV(initial ?? {});
      setFiles({});
      setErr({});
    }
  }, [open, initial]);
  const submit = () => {
    const e: Record<string, string> = {};
    fields.forEach((f) => {
      if (f.required && (f.type === 'file' ? !files[f.name] : !v[f.name]?.trim())) e[f.name] = 'Required';
    });
    setErr(e);
    if (Object.keys(e).length) return;
    const out: Record<string, string | number> = { ...v };
    fields.filter((f) => f.type === 'file').forEach((f) => {
      const file = files[f.name];
      if (file) {
        out[f.name] = file.name;
        out.size_kb = Math.round(file.size / 1024);
      }
    });
    onSubmit(out, Object.fromEntries(Object.entries(files).map(([k, f]) => [k, f ?? undefined])));
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={title}
      description={description}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={loading}>
            {submitLabel}
          </Button>
        </>
      }
    >
      <FormGrid>
        {fields.map((f) => (
          <Field key={f.name} label={f.label} required={f.required} error={err[f.name]} hint={f.hint} className={f.full || f.type === 'textarea' || f.type === 'file' ? 'sm:col-span-2' : undefined}>
            {f.type === 'select' ? (
              <Select value={v[f.name] ?? ''} onChange={(e) => setV({ ...v, [f.name]: e.target.value })} options={f.options ?? []} placeholder="Select" />
            ) : f.type === 'textarea' ? (
              <Textarea value={v[f.name] ?? ''} onChange={(e) => setV({ ...v, [f.name]: e.target.value })} />
            ) : f.type === 'file' ? (
              <FileUpload value={files[f.name] ?? null} onChange={(file) => setFiles({ ...files, [f.name]: file })} />
            ) : (
              <Input type={f.type === 'date' ? 'date' : 'text'} value={v[f.name] ?? ''} onChange={(e) => setV({ ...v, [f.name]: e.target.value })} />
            )}
          </Field>
        ))}
      </FormGrid>
    </Modal>
  );
}

const SEV_TONE: Record<IsoFinding['severity'], Tone> = { low: 'gray', medium: 'amber', high: 'red', critical: 'red' };
const FREQ: Option[] = [
  { value: 'monthly', label: 'Monthly' },
  { value: 'quarterly', label: 'Quarterly' },
  { value: 'half_yearly', label: 'Half-yearly' },
  { value: 'annual', label: 'Annual' },
];
const FREQ_DAYS: Record<IsoItem['review_frequency'], number> = { monthly: 30, quarterly: 91, half_yearly: 182, annual: 365 };

export function IsoPage() {
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') ?? 'controls';
  const { can } = usePermissions();
  const manage = can('compliance.manage');
  const items = useIsoItems();
  const certs = useIsoCertificates();
  const findings = useIsoFindings();
  const emps = useEmployeeOptions({});
  const empOpts = employeeOptions(emps.data);
  const createItem = useCreateIsoItem();
  const updateItem = useUpdateIsoItem();
  const addEvidence = useAddEvidence();
  const createCert = useCreateCertificate();
  const createFinding = useCreateFinding();
  const updateFinding = useUpdateFinding();
  const closeFinding = useCloseFinding();
  const [modal, setModal] = useState<null | 'item' | 'cert' | 'finding'>(null);
  const [evidenceFor, setEvidenceFor] = useState<IsoItem | null>(null);
  const [remFor, setRemFor] = useState<IsoFinding | null>(null);
  const [closeFor, setCloseFor] = useState<IsoFinding | null>(null);

  const newLabel = tab === 'controls' ? 'Register control' : tab === 'certificates' ? 'Add certificate' : 'Raise finding';

  return (
    <div>
      <PageHeader
        title="ISO & compliance controls"
        subtitle="Standards/controls with owners and review cadence, organisation certificates with expiry, and audit findings tracked to closure with evidence."
        actions={
          manage ? (
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setModal(tab === 'controls' ? 'item' : tab === 'certificates' ? 'cert' : 'finding')}>
              {newLabel}
            </Button>
          ) : undefined
        }
      />
      <Tabs
        className="mb-4"
        value={tab}
        onChange={(k) => setSp({ tab: k }, { replace: true })}
        tabs={[
          { key: 'controls', label: 'Controls', count: items.data?.length },
          { key: 'certificates', label: 'Certificates', count: certs.data?.length },
          { key: 'findings', label: 'Findings', count: findings.data?.filter((f) => f.closure_status !== 'closed').length },
        ]}
      />

      {tab === 'controls' && (
        <DataTable
          rows={items.data}
          rowKey={(r) => r.id}
          loading={items.isLoading}
          error={items.error ? apiErrorMessage(items.error) : null}
          onRetry={() => items.refetch()}
          empty={<EmptyState title="No controls registered" />}
          columns={[
            { key: 't', header: 'Control', cell: (r) => <div className="max-w-sm"><p className="font-medium text-ink">{r.title}</p><p className="text-xs text-ink-muted">{r.standard} · {r.control_ref}</p></div> },
            { key: 'o', header: 'Owner', cell: (r) => r.owner?.name ?? '—' },
            { key: 'f', header: 'Review', cell: (r) => <div><p className="text-xs capitalize">{r.review_frequency.replace('_', '-')}</p><ExpiryText date={r.next_review_date} days={r.days_to_review} /></div> },
            { key: 's', header: 'Status', cell: (r) => <StatusBadge status={r.status} /> },
            { key: 'e', header: 'Evidence', cell: (r) => (r.evidence.length ? <ul className="text-xs">{r.evidence.slice(0, 2).map((e) => <li key={e.id}>{e.file_name} <span className="text-ink-muted">· {formatDate(e.uploaded_at)}</span></li>)}{r.evidence.length > 2 && <li className="text-ink-muted">+{r.evidence.length - 2} more</li>}</ul> : <span className="text-xs text-ink-muted">None</span>) },
            {
              key: 'a',
              header: '',
              cell: (r) =>
                manage ? (
                  <div className="flex gap-1">
                    <Button size="sm" variant="outline" icon={<FileUp className="h-3.5 w-3.5" />} onClick={() => setEvidenceFor(r)}>
                      Evidence
                    </Button>
                    <Button size="sm" variant="ghost" icon={<CheckCircle2 className="h-3.5 w-3.5" />} loading={updateItem.isPending && updateItem.variables?.id === r.id} onClick={() => updateItem.mutate({ id: r.id, status: 'compliant', next_review_date: addDays(FREQ_DAYS[r.review_frequency]) })} title="Record review and schedule the next one">
                      Reviewed
                    </Button>
                  </div>
                ) : null,
            },
          ]}
        />
      )}

      {tab === 'certificates' && (
        <>
          <Alert tone="blue" className="mb-4">
            Uploading a certificate records evidence and reminds owners before expiry — it does not by itself prove organisational certification.
          </Alert>
          <DataTable
            rows={certs.data}
            rowKey={(r) => r.id}
            loading={certs.isLoading}
            error={certs.error ? apiErrorMessage(certs.error) : null}
            onRetry={() => certs.refetch()}
            empty={<EmptyState title="No certificates" />}
            columns={[
              { key: 't', header: 'Certificate', cell: (r) => <div className="max-w-xs"><p className="font-medium text-ink">{r.title}</p><p className="text-xs text-ink-muted">{r.issuer}</p></div> },
              { key: 'n', header: 'Number', cell: (r) => <span className="font-mono text-xs">{r.certificate_no}</span> },
              { key: 'sc', header: 'Scope', cell: (r) => <span className="text-xs">{r.scope}</span> },
              { key: 'i', header: 'Issued', cell: (r) => formatDate(r.issue_date) },
              { key: 'e', header: 'Expiry', cell: (r) => <ExpiryText date={r.expiry_date} days={r.days_to_expiry} /> },
              { key: 's', header: 'Status', cell: (r) => <StatusBadge status={r.status} label={r.status === 'active' ? 'Valid' : undefined} /> },
              { key: 'f', header: 'File', cell: (r) => <span className="text-xs">{r.file_ref ?? '—'}</span> },
            ]}
          />
        </>
      )}

      {tab === 'findings' && (
        <DataTable
          rows={findings.data}
          rowKey={(r) => r.id}
          loading={findings.isLoading}
          error={findings.error ? apiErrorMessage(findings.error) : null}
          onRetry={() => findings.refetch()}
          empty={<EmptyState title="No findings" />}
          columns={[
            { key: 'sv', header: 'Severity', cell: (r) => <Badge tone={SEV_TONE[r.severity]}>{r.severity}</Badge> },
            { key: 'd', header: 'Finding', cell: (r) => <div className="max-w-sm"><p className="text-ink">{r.description}</p><p className="text-xs text-ink-muted">{r.source}{r.item_label ? ` · ${r.item_label}` : ''}</p></div> },
            { key: 'o', header: 'Owner', cell: (r) => r.owner?.name },
            { key: 'du', header: 'Due', cell: (r) => <span className={r.overdue ? 'font-medium text-red-700' : undefined}>{formatDate(r.due_date)}{r.overdue ? ' (overdue)' : ''}</span> },
            { key: 'r', header: 'Remediation / evidence', cell: (r) => <div className="max-w-xs text-xs"><p>{r.remediation ?? <span className="text-ink-muted">Not yet defined</span>}</p>{r.evidence_ref && <p className="text-ink-muted">Evidence: {r.evidence_ref}</p>}</div> },
            { key: 's', header: 'Status', cell: (r) => <div><StatusBadge status={r.closure_status} />{r.closed_at && <p className="mt-0.5 text-xs text-ink-muted">{formatDate(r.closed_at)} · {r.closed_by_name}</p>}</div> },
            {
              key: 'a',
              header: '',
              cell: (r) =>
                r.closure_status !== 'closed' && manage ? (
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setRemFor(r)}>
                      Remediate
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setCloseFor(r)}>
                      Close
                    </Button>
                  </div>
                ) : null,
            },
          ]}
        />
      )}

      <FormModal
        open={modal === 'item'}
        onClose={() => setModal(null)}
        title="Register control"
        submitLabel="Register"
        loading={createItem.isPending}
        fields={[
          { name: 'title', label: 'Title', required: true, full: true },
          { name: 'standard', label: 'Standard / framework', required: true, hint: 'e.g. ISO 9001:2015, NABH 5th Ed.' },
          { name: 'control_ref', label: 'Control reference', required: true, hint: 'e.g. 7.2, HRM.7' },
          { name: 'owner_id', label: 'Owner', type: 'select', options: empOpts, required: true },
          { name: 'review_frequency', label: 'Review frequency', type: 'select', options: FREQ, required: true },
          { name: 'next_review_date', label: 'Next review', type: 'date', required: true },
        ]}
        onSubmit={(v) => createItem.mutate(v, { onSuccess: () => setModal(null) })}
      />
      <FormModal
        open={modal === 'cert'}
        onClose={() => setModal(null)}
        title="Add certificate"
        submitLabel="Add certificate"
        loading={createCert.isPending}
        fields={[
          { name: 'title', label: 'Title', required: true, full: true },
          { name: 'standard', label: 'Standard' },
          { name: 'issuer', label: 'Issuer', required: true },
          { name: 'certificate_no', label: 'Certificate number', required: true },
          { name: 'scope', label: 'Scope' },
          { name: 'issue_date', label: 'Issue date', type: 'date', required: true },
          { name: 'expiry_date', label: 'Expiry date', type: 'date', required: true },
          { name: 'file_ref', label: 'Certificate file', type: 'file' },
        ]}
        onSubmit={(v, files) => createCert.mutate({ ...v, file: files.file_ref }, { onSuccess: () => setModal(null) })}
      />
      <FormModal
        open={modal === 'finding'}
        onClose={() => setModal(null)}
        title="Raise audit finding"
        submitLabel="Raise finding"
        loading={createFinding.isPending}
        fields={[
          { name: 'source', label: 'Source', required: true, hint: 'e.g. NABH mock survey' },
          { name: 'severity', label: 'Severity', type: 'select', required: true, options: ['low', 'medium', 'high', 'critical'].map((s) => ({ value: s, label: s[0]!.toUpperCase() + s.slice(1) })) },
          { name: 'description', label: 'Description', type: 'textarea', required: true },
          { name: 'item_id', label: 'Related control', type: 'select', options: (items.data ?? []).map((i) => ({ value: i.id, label: `${i.standard} ${i.control_ref} — ${i.title}` })) },
          { name: 'owner_id', label: 'Owner', type: 'select', options: empOpts, required: true },
          { name: 'due_date', label: 'Due date', type: 'date', required: true },
        ]}
        onSubmit={(v) => createFinding.mutate(v, { onSuccess: () => setModal(null) })}
      />
      <FormModal
        open={!!evidenceFor}
        onClose={() => setEvidenceFor(null)}
        title={`Upload evidence — ${evidenceFor?.control_ref ?? ''}`}
        description="Evidence is access-restricted; versions and audit logs are retained."
        submitLabel="Upload"
        loading={addEvidence.isPending}
        fields={[
          { name: 'file_name', label: 'Evidence file', type: 'file', required: true },
          { name: 'note', label: 'Note', full: true },
        ]}
        onSubmit={(v, files) => evidenceFor && addEvidence.mutate({ id: evidenceFor.id, file_name: String(v.file_name), size_kb: Number(v.size_kb ?? 100), note: v.note ? String(v.note) : undefined, file: files.file_name }, { onSuccess: () => setEvidenceFor(null) })}
      />
      <FormModal
        open={!!remFor}
        onClose={() => setRemFor(null)}
        title="Update remediation"
        submitLabel="Save"
        loading={updateFinding.isPending}
        initial={remFor ? { remediation: remFor.remediation ?? '', due_date: remFor.due_date } : undefined}
        fields={[
          { name: 'remediation', label: 'Remediation plan / action taken', type: 'textarea', required: true },
          { name: 'due_date', label: 'Due date', type: 'date', required: true },
        ]}
        onSubmit={(v) => remFor && updateFinding.mutate({ id: remFor.id, ...v, closure_status: 'in_progress' }, { onSuccess: () => setRemFor(null) })}
      />
      <FormModal
        open={!!closeFor}
        onClose={() => setCloseFor(null)}
        title="Close finding with evidence"
        description="Closure requires a remediation description and evidence. Closed findings are immutable."
        submitLabel="Close finding"
        loading={closeFinding.isPending}
        initial={closeFor ? { remediation: closeFor.remediation ?? '' } : undefined}
        fields={[
          { name: 'remediation', label: 'Remediation', type: 'textarea', required: true },
          { name: 'evidence_ref', label: 'Closure evidence', type: 'file', required: true },
        ]}
        onSubmit={(v, files) => closeFor && closeFinding.mutate({ id: closeFor.id, remediation: String(v.remediation), evidence_ref: String(v.evidence_ref), file: files.evidence_ref }, { onSuccess: () => setCloseFor(null) })}
      />
    </div>
  );
}
