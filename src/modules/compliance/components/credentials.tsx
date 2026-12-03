import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { AlertTriangle, BadgeCheck, CheckCircle2, History, RefreshCw, ShieldAlert, XCircle } from 'lucide-react';
import { Alert, Badge, Button, Checkbox, DescriptionList, Field, FileUpload, FormGrid, Input, Modal, Select, Textarea, Timeline } from '@/components/ui';
import { cn, formatDate, formatDateTime } from '@/lib/utils';
import { useAddCredential, useAuthorities, useCredentialTypes, useRenewCredential, useResubmitCredential, useVerifyCredential, type VerifyCredentialInput } from '../api';
import type { Credential } from '../types';
import { applyFieldErrors } from './documents';
import { CredentialStatusBadge, ExpiryText, VERIFY_METHODS, today } from './status';

const credSchema = z
  .object({
    cred_type: z.string().min(1, 'Choose a credential type'),
    number: z.string().trim().min(3, 'Enter the registration / certificate number'),
    authority_id: z.string().optional(),
    issue_date: z.string().min(1, 'Issue date is required'),
    expiry_date: z.string().min(1, 'Expiry date is required'),
  })
  .refine((v) => v.expiry_date > v.issue_date, { path: ['expiry_date'], message: 'Expiry must be after the issue date' })
  .refine((v) => v.issue_date <= today(), { path: ['issue_date'], message: 'Issue date cannot be in the future' });
type CredForm = z.infer<typeof credSchema>;

/** Capture a new credential, or resubmit a rejected / pending one (`existing`). */
export function CredentialFormModal({ open, onClose, employeeId, existing }: { open: boolean; onClose: () => void; employeeId: string; existing?: Credential }) {
  const types = useCredentialTypes();
  const auths = useAuthorities();
  const add = useAddCredential(employeeId);
  const resubmit = useResubmitCredential();
  const [file, setFile] = useState<File | null>(null);
  const [fileErr, setFileErr] = useState<string | null>(null);
  const { register, handleSubmit, reset, setError, watch, setValue, formState } = useForm<CredForm>({ resolver: zodResolver(credSchema) });
  useEffect(() => {
    if (!open) return;
    setFile(null);
    setFileErr(null);
    reset(
      existing
        ? { cred_type: existing.cred_type, number: existing.number, authority_id: existing.authority_id, issue_date: existing.issue_date, expiry_date: existing.expiry_date }
        : { cred_type: '', number: '', authority_id: '', issue_date: '', expiry_date: '' },
    );
  }, [open, existing, reset]);
  const typeKey = watch('cred_type');
  const t = types.data?.find((x) => x.key === typeKey);
  useEffect(() => {
    if (t?.default_authority_id && !existing) setValue('authority_id', t.default_authority_id);
  }, [t, existing, setValue]);

  const submit = handleSubmit(async (v) => {
    if (!file && !existing) return setFileErr('Attach the certificate / licence copy');
    try {
      const payload = { ...v, authority_id: v.authority_id || undefined, evidence_file_name: file?.name ?? existing?.evidence_file_name ?? undefined, size_kb: file ? Math.round(file.size / 1024) : undefined, file: file ?? undefined };
      if (existing) await resubmit.mutateAsync({ ...payload, id: existing.id });
      else await add.mutateAsync(payload);
      onClose();
    } catch (e) {
      applyFieldErrors(e, setError);
    }
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={existing ? `Resubmit — ${existing.cred_type_label}` : 'Add credential / licence'}
      description="Submitted credentials are verified by a credentialing officer before they count as valid."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={add.isPending || resubmit.isPending}>
            Submit for verification
          </Button>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-4">
        {existing?.reject_reason && (
          <Alert tone="red" title="Previously rejected">
            {existing.reject_reason}
          </Alert>
        )}
        <FormGrid>
          <Field label="Credential type" required error={formState.errors.cred_type?.message}>
            <Select {...register('cred_type')} disabled={!!existing} options={(types.data ?? []).map((x) => ({ value: x.key, label: x.label }))} placeholder="Select type" />
          </Field>
          <Field label="Registration / certificate no." required error={formState.errors.number?.message}>
            <Input {...register('number')} placeholder="e.g. KNC-123456" />
          </Field>
          <Field label="Issuing authority" className="sm:col-span-2" hint={t?.primary_source_required ? 'Requires primary-source verification with this authority.' : undefined}>
            <Select {...register('authority_id')} options={(auths.data ?? []).map((a) => ({ value: a.id, label: a.name }))} placeholder="Select authority" />
          </Field>
          <Field label="Issue date" required error={formState.errors.issue_date?.message}>
            <Input type="date" max={today()} {...register('issue_date')} />
          </Field>
          <Field label="Valid through (expiry)" required error={formState.errors.expiry_date?.message}>
            <Input type="date" {...register('expiry_date')} />
          </Field>
        </FormGrid>
        <Field label="Evidence (certificate copy)" required={!existing} error={fileErr ?? undefined} hint={existing?.evidence_file_name ? `Current: ${existing.evidence_file_name}` : undefined}>
          <FileUpload
            value={file}
            onChange={(f) => {
              setFile(f);
              setFileErr(null);
            }}
          />
        </Field>
      </form>
    </Modal>
  );
}

export function RenewCredentialModal({ open, onClose, cred }: { open: boolean; onClose: () => void; cred: Credential }) {
  const renew = useRenewCredential();
  const [number, setNumber] = useState('');
  const [issue, setIssue] = useState('');
  const [expiry, setExpiry] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  useEffect(() => {
    if (open) {
      setNumber(cred.number);
      setIssue('');
      setExpiry('');
      setFile(null);
      setErrors({});
    }
  }, [open, cred.number]);
  const submit = () => {
    const e: Record<string, string> = {};
    if (!issue) e.issue_date = 'Issue date is required';
    if (issue > today()) e.issue_date = 'Issue date cannot be in the future';
    if (!expiry) e.expiry_date = 'Expiry date is required';
    else if (expiry <= cred.expiry_date) e.expiry_date = `Must be later than the current expiry (${formatDate(cred.expiry_date)})`;
    if (!file) e.file = 'Attach the renewed certificate';
    setErrors(e);
    if (Object.keys(e).length || !file) return;
    renew.mutate({ id: cred.id, number, issue_date: issue, expiry_date: expiry, evidence_file_name: file.name, size_kb: Math.round(file.size / 1024), file }, { onSuccess: onClose });
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Renew — ${cred.cred_type_label}`}
      description="The current validity stays in force (and is shown as-is) until the renewal is re-verified."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={renew.isPending} icon={<RefreshCw className="h-4 w-4" />}>
            Submit renewal
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FormGrid>
          <Field label="Registration / certificate no." className="sm:col-span-2">
            <Input value={number} onChange={(e) => setNumber(e.target.value)} />
          </Field>
          <Field label="New issue date" required error={errors.issue_date}>
            <Input type="date" max={today()} value={issue} onChange={(e) => setIssue(e.target.value)} />
          </Field>
          <Field label="New valid-through date" required error={errors.expiry_date}>
            <Input type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
          </Field>
        </FormGrid>
        <Field label="Renewed certificate" required error={errors.file}>
          <FileUpload value={file} onChange={setFile} />
        </Field>
      </div>
    </Modal>
  );
}

/** Credentialing officer verification with primary-source note. */
export function VerifyCredentialModal({ open, onClose, cred }: { open: boolean; onClose: () => void; cred: Credential }) {
  const verify = useVerifyCredential();
  const [result, setResult] = useState<'verified' | 'rejected'>('verified');
  const [method, setMethod] = useState<VerifyCredentialInput['method']>('document_review');
  const [notes, setNotes] = useState('');
  const [sourceRef, setSourceRef] = useState('');
  const [psv, setPsv] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setResult('verified');
      setMethod(cred.primary_source_required ? 'primary_source' : 'document_review');
      setNotes('');
      setSourceRef('');
      setPsv(false);
      setErr(null);
    }
  }, [open, cred.primary_source_required]);
  const r = cred.pending_renewal;
  const submit = () => {
    if (result === 'rejected' && notes.trim().length < 3) return setErr('A reason is required to reject');
    if (result === 'verified' && method === 'primary_source' && psv && !sourceRef.trim()) return setErr('Record the authority reference for primary-source confirmation');
    verify.mutate({ id: cred.id, target_id: cred.pending_renewal?.id, result, method, notes: notes.trim() || undefined, source_ref: sourceRef.trim() || undefined, primary_source_confirmed: psv }, { onSuccess: onClose });
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={`Verify ${r ? 'renewal' : 'credential'} — ${cred.cred_type_label}`}
      description={`${cred.employee?.name ?? ''} · submitted by ${r?.submitted_by_name ?? cred.submitted_by_name}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={result === 'verified' ? 'success' : 'danger'} onClick={submit} loading={verify.isPending}>
            {result === 'verified' ? 'Record verification' : 'Reject'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <DescriptionList
          items={[
            { label: 'Number', value: r?.number ?? cred.number },
            { label: 'Authority', value: cred.authority_name },
            { label: 'Issue date', value: formatDate(r?.issue_date ?? cred.issue_date) },
            { label: 'Valid through', value: formatDate(r?.expiry_date ?? cred.expiry_date) },
            { label: 'Evidence', value: r?.evidence_file_name ?? cred.evidence_file_name ?? '—' },
            { label: 'Current status', value: <CredentialStatusBadge status={cred.status} /> },
          ]}
        />
        {cred.primary_source_note && <Alert tone="blue" title="Primary-source note">{cred.primary_source_note}</Alert>}
        <div className="flex gap-2" role="radiogroup" aria-label="Verification result">
          {(['verified', 'rejected'] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="radio"
              aria-checked={result === v}
              onClick={() => setResult(v)}
              className={cn('flex flex-1 items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium', result === v ? (v === 'verified' ? 'border-emerald-500 bg-emerald-50 text-emerald-800' : 'border-red-500 bg-red-50 text-red-800') : 'border-slate-200 text-ink-soft')}
            >
              {v === 'verified' ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
              {v === 'verified' ? 'Verify' : 'Reject'}
            </button>
          ))}
        </div>
        {result === 'verified' && (
          <FormGrid>
            <Field label="Method" className="sm:col-span-2">
              <Select value={method} onChange={(e) => setMethod(e.target.value as VerifyCredentialInput['method'])} options={VERIFY_METHODS} />
            </Field>
            {cred.primary_source_required && (
              <>
                <div className="sm:col-span-2">
                  <Checkbox checked={psv} onChange={(e) => setPsv(e.target.checked)} label="Issuing authority has confirmed this registration (primary source)" />
                  {!psv && <p className="mt-1 text-xs text-amber-700">Without confirmation the credential stays “Pending verification” — it is never shown as valid until the authority confirms.</p>}
                </div>
                <Field label="Authority reference" hint="Registry entry / letter reference">
                  <Input value={sourceRef} onChange={(e) => setSourceRef(e.target.value)} />
                </Field>
              </>
            )}
          </FormGrid>
        )}
        <Field label={result === 'rejected' ? 'Reason for rejection' : 'Notes'} required={result === 'rejected'} error={err ?? undefined}>
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={result === 'rejected' ? 'Explain what is wrong so the employee can fix it' : 'e.g. Original sighted, details match'} />
        </Field>
      </div>
    </Modal>
  );
}

/** Wallet card: status colour + icon + label, expiry countdown, next action. */
export function CredentialCard({ cred, onVerify, onRenew, onResubmit, readOnly }: { cred: Credential; onVerify?: () => void; onRenew?: () => void; onResubmit?: () => void; readOnly?: boolean }) {
  const [showHistory, setShowHistory] = useState(false);
  const ring =
    cred.status === 'active' ? 'border-l-emerald-500' : cred.status === 'expiring' ? 'border-l-amber-500' : cred.status === 'captured' ? 'border-l-blue-500' : 'border-l-red-500';
  return (
    <div className={cn('rounded-xl border border-l-4 border-slate-200 bg-white p-4 shadow-card', ring)}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-ink">
            {cred.cred_type_label}
            {cred.blocking && <Badge tone="red" icon={<ShieldAlert className="h-3 w-3" aria-hidden />}>Blocking</Badge>}
            {cred.primary_source_required && (
              <Badge tone={cred.primary_source_confirmed ? 'teal' : 'gray'} icon={<BadgeCheck className="h-3 w-3" aria-hidden />}>
                {cred.primary_source_confirmed ? 'Primary source confirmed' : 'Primary source required'}
              </Badge>
            )}
          </p>
          <p className="mt-0.5 text-xs text-ink-muted">
            {cred.number} · {cred.authority_name}
          </p>
        </div>
        <CredentialStatusBadge status={cred.status} />
      </div>
      <div className="mt-3 grid grid-cols-1 gap-2 text-sm sm:grid-cols-3">
        <div>
          <p className="text-xs text-ink-muted">Valid through</p>
          <ExpiryText date={cred.expiry_date} days={cred.days_to_expiry} />
        </div>
        <div>
          <p className="text-xs text-ink-muted">Verification</p>
          <p className="text-ink-soft">{cred.verified_at ? `${cred.verification_status === 'rejected' ? 'Rejected' : 'Verified'} ${formatDate(cred.verified_at)} · ${cred.verified_by_name}` : 'Not yet verified'}</p>
        </div>
        <div>
          <p className="text-xs text-ink-muted">Evidence</p>
          <p className="truncate text-ink-soft">{cred.evidence_file_name ?? '—'}</p>
        </div>
      </div>
      {cred.status === 'expired' && (
        <Alert tone="amber" className="mt-3" title="Expired — grace period">
          This credential has expired. Grace of {cred.grace_days} day(s) applies before it {cred.blocking ? 'blocks clinical rostering' : 'is reported as a breach'}. Renew now.
        </Alert>
      )}
      {cred.status === 'restricted' && (
        <Alert tone="red" className="mt-3" title="Restricted — fitness-to-work block">
          Expired blocking credential. Clinical rostering and duty assignment are blocked until a renewal is verified.
        </Alert>
      )}
      {cred.reject_reason && cred.status === 'rejected' && (
        <Alert tone="red" className="mt-3" title="Rejected">
          {cred.reject_reason}
        </Alert>
      )}
      {cred.pending_renewal && (
        <Alert tone="blue" className="mt-3" title="Renewal pending verification">
          New validity through {formatDate(cred.pending_renewal.expiry_date)} submitted {formatDateTime(cred.pending_renewal.submitted_at)} by {cred.pending_renewal.submitted_by_name}. The dates above apply until it is verified.
        </Alert>
      )}
      {cred.primary_source_note && cred.status === 'captured' && <p className="mt-2 flex items-center gap-1.5 text-xs text-ink-muted"><AlertTriangle className="h-3.5 w-3.5" aria-hidden /> {cred.primary_source_note}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {!readOnly && cred.can_verify && onVerify && (
          <Button size="sm" variant="success" icon={<CheckCircle2 className="h-3.5 w-3.5" />} onClick={onVerify}>
            Verify
          </Button>
        )}
        {!readOnly && !cred.can_verify && cred.verification_status === 'pending' && (
          <span className="text-xs text-ink-muted" title="Separation of duties">Awaiting a credentialing officer (submitter cannot verify)</span>
        )}
        {!readOnly && cred.can_renew && cred.status !== 'rejected' && cred.verification_status === 'verified' && !cred.pending_renewal && onRenew && (
          <Button size="sm" variant={cred.status === 'active' ? 'outline' : 'primary'} icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={onRenew}>
            Renew
          </Button>
        )}
        {!readOnly && cred.can_renew && cred.verification_status !== 'verified' && onResubmit && (
          <Button size="sm" variant="outline" onClick={onResubmit}>
            {cred.status === 'rejected' ? 'Resubmit' : 'Edit submission'}
          </Button>
        )}
        <Button size="sm" variant="ghost" icon={<History className="h-3.5 w-3.5" />} onClick={() => setShowHistory((s) => !s)} aria-expanded={showHistory}>
          History
        </Button>
      </div>
      {showHistory && (
        <div className="mt-3 border-t border-slate-100 pt-3">
          <Timeline items={cred.history.map((h, i) => ({ id: String(i), title: h.action, meta: `${formatDateTime(h.at)} · ${h.by_name}`, body: h.note ?? undefined, tone: /reject/i.test(h.action) ? 'red' : /verif/i.test(h.action) ? 'green' : undefined }))} />
        </div>
      )}
    </div>
  );
}
