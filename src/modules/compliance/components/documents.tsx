import { useEffect, useState } from 'react';
import { useForm, Controller, type FieldValues, type Path, type UseFormSetError } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import type { AxiosError } from 'axios';
import { CheckCircle2, Download, FileText, Link2, Lock, ShieldOff, Upload, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import {
  Alert,
  Badge,
  Button,
  ConfirmDialog,
  DescriptionList,
  EmptyState,
  ErrorState,
  Field,
  FileUpload,
  FormGrid,
  Input,
  Modal,
  Select,
  Skeleton,
  StatusBadge,
  Timeline,
} from '@/components/ui';
import { employeeOptions, useEmployeeOptions } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { isBackend } from '@/lib/backend';
import type { ApiErrorBody } from '@/types/common';
import { downloadText, formatDate, formatDateTime } from '@/lib/utils';
import { getDownloadUrl, useAddVersion, useDocumentTypes, useUploadDocument, useVerifyDocument } from '../api';
import type { ComplianceDocument, DocVersion, SignedUrl } from '../types';
import { DocStatusBadge, ExpiryText, RestrictedBadge, SealedBadge } from './status';

/** Copy server field_errors into a react-hook-form instance. */
export function applyFieldErrors<T extends FieldValues>(err: unknown, setError: UseFormSetError<T>) {
  const fe = (err as AxiosError<ApiErrorBody>)?.response?.data?.error?.field_errors;
  if (fe) Object.entries(fe).forEach(([k, v]) => setError(k as Path<T>, { message: v }));
}

const uploadSchema = z
  .object({
    owner_employee_id: z.string().optional(),
    type_id: z.string().min(1, 'Choose a document type'),
    title: z.string().trim().min(2, 'Enter a title'),
    issue_date: z.string().optional(),
    expiry_date: z.string().optional(),
    reference_no: z.string().optional(),
    file: z.custom<File | null>((v) => v instanceof File, 'Choose a file to upload'),
  })
  .refine((v) => !v.issue_date || !v.expiry_date || v.expiry_date > v.issue_date, { path: ['expiry_date'], message: 'Expiry must be after the issue date' });
type UploadForm = z.infer<typeof uploadSchema>;

/** Upload a document. With `employeeId` it uploads to that employee; otherwise asks for the owner (library). */
export function UploadDocumentModal({ open, onClose, employeeId }: { open: boolean; onClose: () => void; employeeId?: string }) {
  const types = useDocumentTypes();
  const emps = useEmployeeOptions({});
  const upload = useUploadDocument(employeeId);
  const { register, handleSubmit, control, watch, reset, setError, formState } = useForm<UploadForm>({
    resolver: zodResolver(uploadSchema),
    defaultValues: { type_id: '', title: '', file: null },
  });
  useEffect(() => {
    if (open) reset({ type_id: '', title: '', file: null, owner_employee_id: '' });
  }, [open, reset]);
  const typeId = watch('type_id');
  const t = types.data?.find((x) => x.id === typeId);

  const submit = handleSubmit(async (v) => {
    if (!employeeId && !v.owner_employee_id) return setError('owner_employee_id', { message: 'Choose the employee' });
    if (t?.has_expiry && !v.expiry_date) return setError('expiry_date', { message: 'This document type needs an expiry date' });
    try {
      await upload.mutateAsync({
        owner_employee_id: v.owner_employee_id || undefined,
        type_id: v.type_id,
        title: v.title,
        issue_date: v.issue_date || undefined,
        expiry_date: v.expiry_date || undefined,
        reference_no: v.reference_no || undefined,
        file_name: v.file!.name,
        size_kb: Math.round(v.file!.size / 1024),
        file: v.file!,
      });
      onClose();
    } catch (e) {
      applyFieldErrors(e, setError);
    }
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Upload document"
      description="The file is virus-scanned and becomes available once clean. HR verifies it before it counts towards compliance."
      size="lg"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={upload.isPending} icon={<Upload className="h-4 w-4" />}>
            Upload
          </Button>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-4">
        <FormGrid>
          {!employeeId && (
            <Field label="Employee" required error={formState.errors.owner_employee_id?.message} className="sm:col-span-2">
              <Select {...register('owner_employee_id')} options={employeeOptions(emps.data)} placeholder={emps.isLoading ? 'Loading…' : 'Select employee'} />
            </Field>
          )}
          <Field label="Document type" required error={formState.errors.type_id?.message}>
            <Select {...register('type_id')} options={(types.data ?? []).filter((x) => x.category !== 'policy').map((x) => ({ value: x.id, label: `${x.name}${x.sensitive ? ' (sensitive)' : ''}` }))} placeholder="Select type" />
          </Field>
          <Field label="Title" required error={formState.errors.title?.message}>
            <Input {...register('title')} placeholder="e.g. B.Sc Nursing degree certificate" />
          </Field>
          <Field label="Issue date" error={formState.errors.issue_date?.message}>
            <Input type="date" {...register('issue_date')} />
          </Field>
          <Field label="Expiry date" required={t?.has_expiry} error={formState.errors.expiry_date?.message}>
            <Input type="date" {...register('expiry_date')} />
          </Field>
          <Field label="Reference number" className="sm:col-span-2">
            <Input {...register('reference_no')} placeholder="Optional" />
          </Field>
        </FormGrid>
        {t?.sensitive && (
          <Alert tone="amber" title="Sensitive document">
            {t.name} is access-restricted. Only you and authorised HR roles can open it; every access is logged.
          </Alert>
        )}
        <Field label="File" required error={formState.errors.file?.message as string | undefined}>
          <Controller control={control} name="file" render={({ field }) => <FileUpload value={field.value ?? null} onChange={field.onChange} />} />
        </Field>
      </form>
    </Modal>
  );
}

export function AddVersionModal({ open, onClose, doc }: { open: boolean; onClose: () => void; doc: ComplianceDocument }) {
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState('');
  const [expiry, setExpiry] = useState('');
  const add = useAddVersion(doc.id);
  useEffect(() => {
    if (open) {
      setFile(null);
      setNote('');
      setExpiry('');
    }
  }, [open]);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`New version — ${doc.title}`}
      description={doc.sealed ? 'The current version is signed and sealed; it stays unchanged in the history. A new version will need new signatures.' : 'The new version replaces the current one and needs re-verification.'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!file}
            loading={add.isPending}
            onClick={() => file && add.mutate({ file_name: file.name, size_kb: Math.round(file.size / 1024), note: note || undefined, expiry_date: expiry || undefined, file }, { onSuccess: onClose })}
          >
            Upload version {doc.current_version_no + 1}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="File" required>
          <FileUpload value={file} onChange={setFile} />
        </Field>
        <FormGrid>
          <Field label="New expiry date" hint="Leave empty to keep the current expiry">
            <Input type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
          </Field>
          <Field label="Note">
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What changed?" />
          </Field>
        </FormGrid>
      </div>
    </Modal>
  );
}

/** Requests a short-lived pre-signed URL (access + audit checked server-side) and simulates the download. */
export function DownloadVersionButton({ docId, version, size = 'sm' }: { docId: string; version: DocVersion; size?: 'sm' | 'md' }) {
  const [signed, setSigned] = useState<SignedUrl | null>(null);
  const [loading, setLoading] = useState(false);
  const disabled = version.virus_scan !== 'clean';
  const go = async () => {
    setLoading(true);
    try {
      setSigned(await getDownloadUrl(docId, version.id, version.file_name));
    } catch (e) {
      toast.error(apiErrorMessage(e));
    } finally {
      setLoading(false);
    }
  };
  return (
    <>
      <Button
        variant="outline"
        size={size}
        icon={<Download className="h-3.5 w-3.5" />}
        onClick={go}
        loading={loading}
        disabled={disabled}
        title={version.virus_scan === 'quarantined' ? 'Quarantined — failed virus scan' : version.virus_scan === 'pending' ? 'Virus scan in progress' : 'Download (pre-signed link)'}
      >
        Download
      </Button>
      <Modal
        open={!!signed}
        onClose={() => setSigned(null)}
        title="Secure download link"
        description="This pre-signed link is single-file and expires in 5 minutes. The download has been recorded in the audit trail."
        footer={
          <>
            <Button variant="outline" onClick={() => setSigned(null)}>
              Close
            </Button>
            <Button
              icon={<Download className="h-4 w-4" />}
              onClick={() => {
                if (!signed) return;
                if (isBackend) {
                  // Real backend: the pre-signed link serves the stored file.
                  window.open(signed.url, '_blank', 'noopener');
                  setSigned(null);
                  return;
                }
                downloadText(signed.file_name.replace(/\.(pdf|png|jpe?g)$/i, '') + '.txt', `Demo placeholder for ${signed.file_name}\nSigned URL: ${signed.url}\nExpires: ${signed.expires_at}\n`, 'text/plain');
                setSigned(null);
              }}
            >
              Download file
            </Button>
          </>
        }
      >
        {signed && (
          <div className="space-y-3 text-sm">
            <p className="flex items-center gap-2 font-medium text-ink">
              <FileText className="h-4 w-4 text-brand-600" aria-hidden /> {signed.file_name}
            </p>
            <p className="flex items-start gap-2 break-all rounded-lg bg-slate-50 p-3 font-mono text-xs text-ink-soft">
              <Link2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
              {signed.url}
            </p>
            <p className="text-xs text-ink-muted">Expires {formatDateTime(signed.expires_at)}</p>
          </div>
        )}
      </Modal>
    </>
  );
}

/** Verify / reject a document (HR). Submitter can never verify their own upload (server enforces too). */
export function VerifyDocumentActions({ doc, size = 'sm' }: { doc: ComplianceDocument; size?: 'sm' | 'md' }) {
  const verify = useVerifyDocument();
  const [mode, setMode] = useState<'verified' | 'rejected' | null>(null);
  if (doc.status !== 'pending_verification') return null;
  if (!doc.can_verify)
    return (
      <span className="text-xs text-ink-muted" title="Separation of duties: the uploader or the document owner cannot verify it.">
        Awaiting another verifier
      </span>
    );
  return (
    <>
      <div className="flex gap-2">
        <Button size={size} variant="success" icon={<CheckCircle2 className="h-3.5 w-3.5" />} onClick={() => setMode('verified')}>
          Verify
        </Button>
        <Button size={size} variant="outline" icon={<XCircle className="h-3.5 w-3.5" />} onClick={() => setMode('rejected')}>
          Reject
        </Button>
      </div>
      <ConfirmDialog
        open={!!mode}
        onClose={() => setMode(null)}
        title={mode === 'verified' ? 'Verify document?' : 'Reject document?'}
        message={
          mode === 'verified'
            ? `Confirm you have checked "${doc.title}" for ${doc.owner?.name} against the original.`
            : `The employee will be asked to upload a corrected copy of "${doc.title}".`
        }
        tone={mode === 'verified' ? 'success' : 'danger'}
        confirmLabel={mode === 'verified' ? 'Verify' : 'Reject'}
        requireReason={mode === 'rejected'}
        reasonLabel="Reason for rejection"
        loading={verify.isPending}
        onConfirm={(reason) => mode && verify.mutate({ id: doc.id, result: mode, notes: reason }, { onSuccess: () => setMode(null) })}
      />
    </>
  );
}

/** Document metadata + versions + history. Shows a clear access gate for locked (sensitive) documents. */
export function DocumentDetailView({ doc, loading, error, onRetry }: { doc?: ComplianceDocument; loading?: boolean; error?: string | null; onRetry?: () => void }) {
  const [versionOpen, setVersionOpen] = useState(false);
  if (loading)
    return (
      <div className="space-y-3">
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  if (error) return <ErrorState message={error} onRetry={onRetry} />;
  if (!doc) return <EmptyState title="Document not found" />;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <DocStatusBadge status={doc.status} />
        {doc.sealed && <SealedBadge />}
        {doc.sensitive && <Badge tone="amber" icon={<Lock className="h-3 w-3" aria-hidden />}>Sensitive</Badge>}
        {doc.locked && <RestrictedBadge />}
      </div>
      {doc.locked ? (
        <Alert tone="amber" title="Access restricted">
          This is a {doc.category} document. Its contents need an additional access grant beyond your role. You can see its status only — this access attempt has been recorded.
        </Alert>
      ) : null}
      {doc.status === 'rejected' && doc.reject_reason && (
        <Alert tone="red" title="Rejected">
          {doc.reject_reason}
        </Alert>
      )}
      <DescriptionList
        items={[
          { label: 'Employee', value: doc.owner ? `${doc.owner.name} · ${doc.owner.employee_code}` : '—' },
          { label: 'Type', value: doc.type_name },
          { label: 'Issue date', value: formatDate(doc.issue_date) },
          { label: 'Expiry', value: <ExpiryText date={doc.expiry_date} days={doc.days_to_expiry} /> },
          { label: 'Reference', value: doc.reference_no ?? '—' },
          { label: 'Uploaded', value: `${formatDateTime(doc.uploaded_at)} by ${doc.uploaded_by_name}` },
          { label: 'Verified', value: doc.verified_at ? `${formatDateTime(doc.verified_at)} by ${doc.verified_by_name}` : '—' },
          { label: 'Tags', value: doc.tags.length ? doc.tags.join(', ') : '—' },
        ]}
      />
      <div className="flex flex-wrap items-center gap-2">
        <VerifyDocumentActions doc={doc} size="md" />
        {doc.can_add_version && (
          <Button variant="outline" icon={<Upload className="h-4 w-4" />} onClick={() => setVersionOpen(true)}>
            Add new version
          </Button>
        )}
      </div>
      {!doc.locked && (
        <section>
          <h3 className="mb-2 text-sm font-semibold text-ink">Version history</h3>
          {doc.versions?.length ? (
            <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
              {doc.versions.map((v) => (
                <li key={v.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 text-sm">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 font-medium text-ink">
                      v{v.version_no} · <span className="truncate">{v.file_name}</span>
                      {v.version_no === doc.current_version_no && <Badge tone="blue">Current</Badge>}
                      {v.signed && <SealedBadge />}
                      {v.virus_scan !== 'clean' && <StatusBadge status={v.virus_scan === 'pending' ? 'in_progress' : 'quarantined'} label={v.virus_scan === 'pending' ? 'Scanning' : 'Quarantined'} />}
                    </p>
                    <p className="text-xs text-ink-muted">
                      {formatDateTime(v.uploaded_at)} · {v.uploaded_by_name} · {v.size_kb} KB · <span className="font-mono">{v.hash}</span>
                      {v.note ? ` · ${v.note}` : ''}
                    </p>
                  </div>
                  <DownloadVersionButton docId={doc.id} version={v} />
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="No versions" />
          )}
          {doc.sealed && <p className="mt-2 text-xs text-ink-muted">Signed versions are sealed and immutable — they cannot be edited or deleted. Changes require a new version and new signatures.</p>}
        </section>
      )}
      {doc.locked && (
        <div className="flex items-center gap-2 rounded-lg border border-dashed border-slate-300 p-4 text-sm text-ink-muted">
          <ShieldOff className="h-4 w-4" aria-hidden /> Versions and downloads are hidden for restricted documents.
        </div>
      )}
      {doc.history && (
        <section>
          <h3 className="mb-3 text-sm font-semibold text-ink">Audit trail</h3>
          <Timeline
            items={doc.history.map((h, i) => ({
              id: String(i),
              title: h.action,
              meta: `${formatDateTime(h.at)} · ${h.by_name}`,
              body: h.note ?? undefined,
              tone: /reject/i.test(h.action) ? 'red' : /verif/i.test(h.action) ? 'green' : undefined,
            }))}
          />
        </section>
      )}
      {doc.can_add_version && <AddVersionModal open={versionOpen} onClose={() => setVersionOpen(false)} doc={doc} />}
    </div>
  );
}
