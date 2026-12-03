import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { ArrowLeft, CheckCircle2, Copy, Link2, Lock, Plus, Rocket, ShieldAlert, ShieldCheck, Upload, UserCheck } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  Checkbox,
  ConfirmDialog,
  DescriptionList,
  ErrorState,
  Field,
  FileUpload,
  FormGrid,
  Input,
  Modal,
  PageHeader,
  ProgressBar,
  Select,
  StatusBadge,
  Textarea,
} from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { employeeOptions, useEmployeeOptions } from '@/api/lookups';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { cn, dayjs, formatDate, formatDateTime, titleCase } from '@/lib/utils';
import {
  useActivate,
  useAddTask,
  useBackgroundCheck,
  useDocumentAction,
  useOnboarding,
  useSendPreboardingLink,
  useSubmitCredential,
  useUpdateTask,
  useVerifyCredential,
} from '../api';
import type { ActivationResult, CredentialVerification, OnboardingDocument, OnboardingTask } from '../types';
import { PageSkeleton } from '../components/shared';

export default function OnboardingDetailPage() {
  const { id } = useParams();
  const { can } = usePermissions();
  const q = useOnboarding(id);
  const activate = useActivate();
  const sendLink = useSendPreboardingLink();
  const docAction = useDocumentAction();
  const verify = useVerifyCredential();
  const updateTask = useUpdateTask();
  const bgc = useBackgroundCheck();
  const [confirmActivate, setConfirmActivate] = useState(false);
  const [activated, setActivated] = useState<ActivationResult | null>(null);
  const [activationError, setActivationError] = useState<{ code?: string; message: string } | null>(null);
  const [uploadDoc, setUploadDoc] = useState<OnboardingDocument | null>(null);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [rejectDoc, setRejectDoc] = useState<OnboardingDocument | null>(null);
  const [verifyCred, setVerifyCred] = useState<{ cr: CredentialVerification; status: 'verified' | 'rejected' } | null>(null);
  const [credForm, setCredForm] = useState<CredentialVerification | 'new' | null>(null);
  const [taskOpen, setTaskOpen] = useState(false);
  const [bgForm, setBgForm] = useState<{ status: string; provider: string; remarks: string } | null>(null);

  if (q.isLoading) return <PageSkeleton rows={3} />;
  if (q.isError) return <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />;
  const o = q.data!;
  const done = o.status === 'activated';
  const canManage = can('onboarding.manage') && !done;
  const canVerify = can('onboarding.verify_credentials') && !done;
  const link = `${window.location.origin}/careers/onboarding/${o.preboarding_token}`;
  const result = activated ?? (done && o.employee_id ? { employee_id: o.employee_id, employee_code: o.employee_code ?? '', name: o.candidate_name } : null);

  const doActivate = async () => {
    setActivationError(null);
    try {
      const r = await activate.mutateAsync(o.id);
      setActivated(r);
      toast.success(`Activated as ${r.employee_code}`);
    } catch (e) {
      setActivationError({ code: apiErrorCode(e), message: apiErrorMessage(e) });
    } finally {
      setConfirmActivate(false);
    }
  };

  return (
    <div>
      <PageHeader
        breadcrumbs={
          <Link to="/recruitment/onboarding" className="inline-flex items-center gap-1 hover:text-ink">
            <ArrowLeft className="h-3 w-3" /> Onboarding
          </Link>
        }
        title={
          <span className="flex flex-wrap items-center gap-3">
            {o.candidate_name} <StatusBadge status={o.status} />
            {o.clinical && <Badge tone="teal">Clinical</Badge>}
          </span>
        }
        subtitle={`${o.designation_name} · ${o.department_name} · joining ${formatDate(o.joining_date)}`}
        actions={
          can('onboarding.manage') &&
          !done && (
            <Button
              variant="success"
              icon={<Rocket className="h-4 w-4" />}
              disabled={!o.gate.passed}
              title={!o.gate.passed ? `Blocked: ${o.gate.missing.length} item(s) outstanding` : 'Create the Core HR employee'}
              onClick={() => setConfirmActivate(true)}
            >
              Activate employee
            </Button>
          )
        }
      />

      {result && (
        <Alert tone="green" className="mb-4" title="Activation complete — one canonical Core HR employee created">
          <span className="font-medium">{result.name}</span> is now employee <span className="font-mono font-semibold">{result.employee_code}</span> (status: probation).{' '}
          <Link to={`/employees/${result.employee_id}`} className="font-medium underline">
            Open employee record →
          </Link>
        </Alert>
      )}

      {/* Activation gate */}
      {!done && (
        <Card className={cn('mb-6 border-2', o.gate.passed ? 'border-emerald-200' : 'border-red-200')}>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              {o.gate.passed ? <ShieldCheck className="mt-0.5 h-6 w-6 text-emerald-600" aria-hidden /> : <ShieldAlert className="mt-0.5 h-6 w-6 text-red-600" aria-hidden />}
              <div>
                <h3 className="text-sm font-semibold text-ink">{o.gate.passed ? 'Activation gate passed' : 'Activation blocked (ACTIVATION_BLOCKED)'}</h3>
                <p className="text-xs text-ink-muted">
                  {o.gate.passed
                    ? 'All mandatory documents, credentials, background check and tasks are complete.'
                    : `${o.gate.missing.length} item${o.gate.missing.length > 1 ? 's' : ''} must be completed before this person can be activated${o.clinical ? ' or clinically rostered' : ''}.`}
                </p>
              </div>
            </div>
            <div className="w-48">
              <ProgressBar value={o.progress} tone={o.gate.passed ? 'green' : 'blue'} label="Onboarding progress" />
              <p className="mt-1 text-right text-xs text-ink-muted">{o.progress}% complete</p>
            </div>
          </div>
          {!o.gate.passed && (
            <ul className="mt-4 grid gap-1.5 sm:grid-cols-2">
              {o.gate.missing.map((m, i) => (
                <li key={i} className="flex items-start gap-2 text-sm text-red-800">
                  <span className={cn('mt-0.5 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold', m.code === 'CREDENTIAL_NOT_VERIFIED' ? 'bg-red-100' : 'bg-slate-100 text-slate-700')}>{m.code}</span>
                  <span>{m.label}</span>
                </li>
              ))}
            </ul>
          )}
          {activationError && (
            <Alert tone="red" className="mt-4" title={activationError.code}>
              {activationError.message}
            </Alert>
          )}
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {/* Documents */}
          <Card padded={false}>
            <div className="p-5 pb-3">
              <CardHeader title="Documents" subtitle="Mandatory documents gate activation." className="mb-0" />
            </div>
            <ul className="divide-y divide-slate-100 border-t border-slate-100">
              {o.documents.map((d) => (
                <li key={d.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-ink">
                      {d.label} {d.mandatory && <span className="text-xs font-normal text-red-600">· mandatory</span>}
                    </p>
                    <p className="text-xs text-ink-muted">
                      {d.file_name ? `${d.file_name} · ${d.uploaded_by === 'hr' ? 'uploaded by HR' : 'uploaded by candidate'} · ${formatDate(d.uploaded_at)}` : 'Not received'}
                      {d.reject_reason && <span className="text-red-700"> · Rejected: {d.reject_reason}</span>}
                    </p>
                  </div>
                  <StatusBadge status={d.status} tone={d.status === 'missing' ? (d.mandatory ? 'red' : 'gray') : undefined} />
                  {canManage && (
                    <div className="flex gap-1.5">
                      {d.status === 'uploaded' && (
                        <>
                          <Button size="sm" variant="success" loading={docAction.isPending} onClick={() => docAction.mutate({ id: o.id, docId: d.id, action: 'verify' })}>
                            Verify
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => setRejectDoc(d)}>
                            Reject
                          </Button>
                        </>
                      )}
                      {(d.status === 'missing' || d.status === 'rejected') && (
                        <Button size="sm" variant="outline" icon={<Upload className="h-3.5 w-3.5" />} onClick={() => { setUploadDoc(d); setUploadFile(null); }}>
                          Upload
                        </Button>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </Card>

          {/* Credentials */}
          <Card padded={false}>
            <div className="p-5 pb-3">
              <CardHeader
                className="mb-0"
                title="Credential verification"
                subtitle={o.clinical ? 'Clinical hire — council registration / licence must be Verified before activation (CREDENTIAL_NOT_VERIFIED). The verifier cannot be the submitter.' : 'Non-clinical hire — no licence gating.'}
                actions={
                  canManage && (
                    <Button size="sm" variant="outline" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setCredForm('new')}>
                      Add credential
                    </Button>
                  )
                }
              />
            </div>
            {o.credentials.length === 0 ? (
              <p className="border-t border-slate-100 px-5 py-6 text-sm text-ink-muted">No credentials required.</p>
            ) : (
              <ul className="divide-y divide-slate-100 border-t border-slate-100">
                {o.credentials.map((cr) => (
                  <li key={cr.id} className="px-5 py-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-ink">
                          {cr.label} {cr.mandatory && <span className="text-xs font-normal text-red-600">· mandatory</span>}
                        </p>
                        <p className="text-xs text-ink-muted">
                          {cr.issuing_body || 'Issuing body —'} · <span className="font-mono">{cr.number || 'number not submitted'}</span>
                          {cr.expiry_date && ` · expires ${formatDate(cr.expiry_date)}`}
                        </p>
                        <p className="mt-0.5 text-xs text-ink-muted">
                          Evidence: {cr.evidence_name ?? '—'} · Submitted by {cr.submitted_by_name}
                        </p>
                        {cr.verified_by_name && (
                          <p className="mt-0.5 text-xs text-ink-muted">
                            {cr.verification_status === 'verified' ? 'Verified' : 'Reviewed'} by {cr.verified_by_name} · {formatDateTime(cr.verified_at)}
                          </p>
                        )}
                        {cr.reject_reason && <p className="mt-0.5 text-xs text-red-700">Rejected: {cr.reject_reason}</p>}
                      </div>
                      <div className="flex flex-col items-end gap-2">
                        <StatusBadge status={cr.verification_status} />
                        {canVerify && cr.verification_status === 'pending' && cr.number && (
                          <div className="flex gap-1.5">
                            <Button size="sm" variant="success" disabled={!cr.can_verify} title={cr.cannot_verify_reason ?? undefined} onClick={() => setVerifyCred({ cr, status: 'verified' })}>
                              Verify
                            </Button>
                            <Button size="sm" variant="outline" disabled={!cr.can_verify} title={cr.cannot_verify_reason ?? undefined} onClick={() => setVerifyCred({ cr, status: 'rejected' })}>
                              Reject
                            </Button>
                          </div>
                        )}
                        {canManage && (cr.verification_status === 'rejected' || !cr.number) && (
                          <Button size="sm" variant="outline" onClick={() => setCredForm(cr)}>
                            {cr.number ? 'Resubmit' : 'Enter details'}
                          </Button>
                        )}
                      </div>
                    </div>
                    {canVerify && cr.verification_status === 'pending' && cr.number && !cr.can_verify && cr.cannot_verify_reason && (
                      <p className="mt-2 flex items-center gap-1 text-xs text-amber-700">
                        <Lock className="h-3 w-3" aria-hidden /> {cr.cannot_verify_reason}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {/* Tasks */}
          <Card padded={false}>
            <div className="p-5 pb-3">
              <CardHeader
                className="mb-0"
                title="Onboarding checklist"
                subtitle="Tasks with owners and due dates. Mandatory tasks gate activation."
                actions={
                  canManage && (
                    <Button size="sm" variant="outline" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setTaskOpen(true)}>
                      Add task
                    </Button>
                  )
                }
              />
            </div>
            <ul className="divide-y divide-slate-100 border-t border-slate-100">
              {o.tasks.map((t) => (
                <TaskRow key={t.id} t={t} editable={!done && (can('onboarding.manage') || false)} busy={updateTask.isPending} onChange={(status) => updateTask.mutate({ id: t.id, status })} />
              ))}
              {o.tasks.length === 0 && <li className="px-5 py-6 text-sm text-ink-muted">No tasks yet.</li>}
            </ul>
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Pre-boarding" subtitle="Secure link for the joiner to upload documents and fill forms." />
            <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <Link2 className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden />
              <span className="truncate font-mono text-xs text-ink-soft">{link}</span>
              <button
                type="button"
                className="ml-auto rounded p-1 hover:bg-slate-200"
                aria-label="Copy link"
                onClick={() => {
                  void navigator.clipboard?.writeText(link);
                  toast.success('Link copied');
                }}
              >
                <Copy className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-2 text-xs text-ink-muted">Last sent {formatDateTime(o.preboarding_link_sent_at)}</p>
            {canManage && (
              <Button size="sm" variant="outline" className="mt-3" loading={sendLink.isPending} onClick={() => sendLink.mutate(o.id)}>
                Re-send link
              </Button>
            )}
          </Card>
          <Card>
            <CardHeader title="Personal details" />
            {o.personal_details ? (
              <DescriptionList
                cols={1}
                items={[
                  { label: 'Date of birth', value: formatDate(o.personal_details.dob) },
                  { label: 'Gender', value: titleCase(o.personal_details.gender) },
                  { label: 'Blood group', value: o.personal_details.blood_group },
                  { label: 'Address', value: o.personal_details.address },
                  { label: 'Emergency contact', value: `${o.personal_details.emergency_contact_name} (${o.personal_details.emergency_contact_relation ?? '—'}) · ${o.personal_details.emergency_contact_phone}` },
                ]}
              />
            ) : (
              <Alert tone="amber">Not yet submitted by the joiner via the pre-boarding link.</Alert>
            )}
          </Card>
          <Card>
            <CardHeader
              title="Background check"
              subtitle="Confidential — HR only"
              actions={
                canVerify && (
                  <Button size="sm" variant="outline" onClick={() => setBgForm({ status: o.background_check.status, provider: o.background_check.provider ?? '', remarks: o.background_check.remarks ?? '' })}>
                    Update
                  </Button>
                )
              }
            />
            <div className="flex items-center gap-2">
              <StatusBadge status={o.background_check.status} tone={o.background_check.status === 'clear' ? 'green' : o.background_check.status === 'flagged' ? 'red' : o.background_check.status === 'in_progress' ? 'blue' : 'gray'} />
              {o.background_check.provider && <span className="text-sm text-ink-soft">{o.background_check.provider}</span>}
            </div>
            {o.background_check.remarks && <p className="mt-2 text-xs text-ink-muted">{o.background_check.remarks}</p>}
          </Card>
          <Card>
            <CardHeader title="Employment" />
            <DescriptionList
              cols={1}
              items={[
                { label: 'Role', value: o.job_title },
                { label: 'Employment type', value: titleCase(o.employment_type) },
                { label: 'Contact', value: `${o.email} · ${o.phone}` },
                { label: 'Candidate profile', value: <Link className="text-brand-700 hover:underline" to={`/recruitment/candidates/${o.candidate_id}`}>Open</Link> },
              ]}
            />
          </Card>
        </div>
      </div>

      {/* Dialogs */}
      <ConfirmDialog
        open={confirmActivate}
        onClose={() => setConfirmActivate(false)}
        title={`Activate ${o.candidate_name}?`}
        message={
          <div className="space-y-2">
            <p>This creates ONE canonical employee in Core HR (status: probation) with an employee code, carries verified credentials with expiry to Compliance, and marks onboarding complete.</p>
            <p className="text-xs text-ink-muted">Safe to retry — activation is idempotent.</p>
          </div>
        }
        confirmLabel="Activate"
        tone="success"
        loading={activate.isPending}
        onConfirm={doActivate}
      />
      <Modal
        open={!!activated}
        onClose={() => setActivated(null)}
        size="sm"
        title="Employee activated"
        footer={
          <>
            <Button variant="outline" onClick={() => setActivated(null)}>
              Close
            </Button>
            <Link to={`/employees/${activated?.employee_id}`}>
              <Button icon={<UserCheck className="h-4 w-4" />}>Open employee record</Button>
            </Link>
          </>
        }
      >
        <div className="flex flex-col items-center py-4 text-center">
          <CheckCircle2 className="h-12 w-12 text-emerald-500" aria-hidden />
          <p className="mt-3 text-sm text-ink-soft">{activated?.name} has been created in Core HR.</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-ink">{activated?.employee_code}</p>
          <p className="mt-1 text-xs text-ink-muted">Status: probation · clinical access {o.clinical ? 'active (licence verified)' : 'not applicable'}</p>
        </div>
      </Modal>

      <Modal
        open={!!uploadDoc}
        onClose={() => setUploadDoc(null)}
        size="sm"
        title={`Upload — ${uploadDoc?.label ?? ''}`}
        footer={
          <>
            <Button variant="outline" onClick={() => setUploadDoc(null)}>
              Cancel
            </Button>
            <Button
              disabled={!uploadFile}
              loading={docAction.isPending}
              onClick={async () => {
                if (!uploadDoc || !uploadFile) return;
                await docAction.mutateAsync({ id: o.id, docId: uploadDoc.id, action: 'upload', file_name: uploadFile.name, file: uploadFile });
                setUploadDoc(null);
              }}
            >
              Upload
            </Button>
          </>
        }
      >
        <FileUpload value={uploadFile} onChange={setUploadFile} />
        <p className="mt-2 text-xs text-ink-muted">Stored in private storage; access via signed URLs only.</p>
      </Modal>

      <ConfirmDialog
        open={!!rejectDoc}
        onClose={() => setRejectDoc(null)}
        title={`Reject ${rejectDoc?.label ?? ''}?`}
        message="The joiner will be asked to re-upload. This blocks activation until resolved."
        confirmLabel="Reject document"
        tone="danger"
        requireReason
        loading={docAction.isPending}
        onConfirm={async (reason) => {
          if (!rejectDoc) return;
          await docAction.mutateAsync({ id: o.id, docId: rejectDoc.id, action: 'reject', reason });
          setRejectDoc(null);
        }}
      />

      <ConfirmDialog
        open={!!verifyCred}
        onClose={() => setVerifyCred(null)}
        title={verifyCred?.status === 'verified' ? `Mark ${verifyCred.cr.label} as Verified?` : `Reject ${verifyCred?.cr.label ?? ''}?`}
        message={
          verifyCred?.status === 'verified'
            ? `Confirm you have checked ${verifyCred.cr.number} with ${verifyCred.cr.issuing_body} (register lookup or original evidence). This is audited and carried to Compliance with expiry ${formatDate(verifyCred.cr.expiry_date)}.`
            : 'The credential will be marked Rejected; activation and clinical rostering stay blocked.'
        }
        confirmLabel={verifyCred?.status === 'verified' ? 'Verify' : 'Reject'}
        tone={verifyCred?.status === 'verified' ? 'success' : 'danger'}
        requireReason={verifyCred?.status === 'rejected'}
        loading={verify.isPending}
        onConfirm={async (reason) => {
          if (!verifyCred) return;
          try {
            await verify.mutateAsync({ id: o.id, credential_id: verifyCred.cr.id, status: verifyCred.status, reason });
          } finally {
            setVerifyCred(null);
          }
        }}
      />

      {credForm && <CredentialModal onboardingId={o.id} existing={credForm === 'new' ? null : credForm} onClose={() => setCredForm(null)} />}
      {taskOpen && <AddTaskModal onboardingId={o.id} joiningDate={o.joining_date} onClose={() => setTaskOpen(false)} />}

      <Modal
        open={!!bgForm}
        onClose={() => setBgForm(null)}
        size="sm"
        title="Update background check"
        footer={
          <>
            <Button variant="outline" onClick={() => setBgForm(null)}>
              Cancel
            </Button>
            <Button
              loading={bgc.isPending}
              disabled={!bgForm || (bgForm.status === 'flagged' && bgForm.remarks.trim().length < 3)}
              onClick={async () => {
                if (!bgForm) return;
                await bgc.mutateAsync({ id: o.id, ...bgForm });
                setBgForm(null);
              }}
            >
              Save
            </Button>
          </>
        }
      >
        {bgForm && (
          <div className="space-y-4">
            <Field label="Status" required>
              <Select
                value={bgForm.status}
                onChange={(e) => setBgForm({ ...bgForm, status: e.target.value })}
                options={[
                  { value: 'not_started', label: 'Not started' },
                  { value: 'in_progress', label: 'In progress' },
                  { value: 'clear', label: 'Clear' },
                  { value: 'flagged', label: 'Flagged' },
                ]}
              />
            </Field>
            <Field label="Provider">
              <Input value={bgForm.provider} onChange={(e) => setBgForm({ ...bgForm, provider: e.target.value })} />
            </Field>
            <Field label="Remarks" required={bgForm.status === 'flagged'}>
              <Textarea value={bgForm.remarks} onChange={(e) => setBgForm({ ...bgForm, remarks: e.target.value })} />
            </Field>
          </div>
        )}
      </Modal>
    </div>
  );
}

function TaskRow({ t, editable, busy, onChange }: { t: OnboardingTask; editable: boolean; busy: boolean; onChange: (s: OnboardingTask['status']) => void }) {
  return (
    <li className="flex flex-wrap items-center gap-3 px-5 py-3">
      <div className="min-w-0 flex-1">
        <p className={cn('text-sm font-medium', t.status === 'completed' ? 'text-ink-muted line-through' : 'text-ink')}>
          {t.name} {t.mandatory && <span className="text-xs font-normal text-red-600 no-underline">· mandatory</span>}
        </p>
        <p className="text-xs text-ink-muted">
          {titleCase(t.category)} · {t.owner_team}
          {t.owner ? ` (${t.owner.name})` : ''} · due {formatDate(t.due_date)}
          {t.overdue && <span className="ml-1 font-semibold text-red-700">· OVERDUE</span>}
        </p>
      </div>
      {editable ? (
        <Select
          aria-label={`Status of ${t.name}`}
          className="w-36"
          value={t.status}
          disabled={busy}
          onChange={(e) => onChange(e.target.value as OnboardingTask['status'])}
          options={[
            { value: 'pending', label: 'Pending' },
            { value: 'in_progress', label: 'In progress' },
            { value: 'completed', label: 'Completed' },
          ]}
        />
      ) : (
        <StatusBadge status={t.overdue ? 'overdue' : t.status} />
      )}
    </li>
  );
}

function CredentialModal({ onboardingId, existing, onClose }: { onboardingId: string; existing: CredentialVerification | null; onClose: () => void }) {
  const submit = useSubmitCredential();
  const [f, setF] = useState({
    type: existing?.type ?? 'certification',
    label: existing?.label ?? '',
    issuing_body: existing?.issuing_body ?? '',
    number: existing?.number ?? '',
    issue_date: existing?.issue_date ?? '',
    expiry_date: existing?.expiry_date ?? '',
    mandatory: existing?.mandatory ?? false,
  });
  const [file, setFile] = useState<File | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const valid = f.label && f.issuing_body && f.number && (file || existing?.evidence_name) && (!f.expiry_date || f.expiry_date >= dayjs().format('YYYY-MM-DD'));

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={existing ? `Submit details — ${existing.label}` : 'Add credential'}
      description="Submitting on the candidate's behalf — another verifier must check it (maker-checker)."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!valid}
            loading={submit.isPending}
            onClick={async () => {
              try {
                await submit.mutateAsync({
                  id: onboardingId,
                  data: { credential_id: existing?.id, ...f, issue_date: f.issue_date || undefined, expiry_date: f.expiry_date || undefined, evidence_name: file?.name ?? existing?.evidence_name ?? '' },
                  file,
                });
                onClose();
              } catch (e) {
                setErr(apiErrorMessage(e));
              }
            }}
          >
            Submit for verification
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {err && <Alert tone="red">{err}</Alert>}
        <FormGrid>
          <Field label="Type" required>
            <Select
              value={f.type}
              disabled={!!existing}
              onChange={(e) => setF({ ...f, type: e.target.value as CredentialVerification['type'] })}
              options={[
                { value: 'registration', label: 'Council registration' },
                { value: 'licence', label: 'Licence' },
                { value: 'qualification', label: 'Qualification' },
                { value: 'certification', label: 'Certification / mandatory training' },
              ]}
            />
          </Field>
          <Field label="Name" required>
            <Input value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder="e.g. BLS — Basic Life Support" disabled={!!existing} />
          </Field>
          <Field label="Issuing body" required>
            <Input value={f.issuing_body} onChange={(e) => setF({ ...f, issuing_body: e.target.value })} placeholder="e.g. Karnataka State Nursing Council" />
          </Field>
          <Field label="Registration / certificate no." required>
            <Input value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} />
          </Field>
          <Field label="Issue date">
            <Input type="date" value={f.issue_date} onChange={(e) => setF({ ...f, issue_date: e.target.value })} />
          </Field>
          <Field label="Expiry date" error={f.expiry_date && f.expiry_date < dayjs().format('YYYY-MM-DD') ? 'Already expired — cannot be verified' : undefined}>
            <Input type="date" value={f.expiry_date} onChange={(e) => setF({ ...f, expiry_date: e.target.value })} />
          </Field>
        </FormGrid>
        {!existing && <Checkbox label="Mandatory for activation" checked={f.mandatory} onChange={(e) => setF({ ...f, mandatory: e.target.checked })} />}
        <Field label="Evidence" required={!existing?.evidence_name} hint={existing?.evidence_name ? `Current: ${existing.evidence_name}` : undefined}>
          <FileUpload value={file} onChange={setFile} />
        </Field>
      </div>
    </Modal>
  );
}

function AddTaskModal({ onboardingId, joiningDate, onClose }: { onboardingId: string; joiningDate: string; onClose: () => void }) {
  const add = useAddTask();
  const emps = useEmployeeOptions({ status: 'active' });
  const [f, setF] = useState({ name: '', category: 'other' as OnboardingTask['category'], owner_team: 'HR', owner_id: '', due_date: joiningDate, mandatory: false });
  return (
    <Modal
      open
      onClose={onClose}
      title="Add onboarding task"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={f.name.trim().length < 3 || !f.due_date}
            loading={add.isPending}
            onClick={async () => {
              await add.mutateAsync({ id: onboardingId, data: { ...f, owner_id: f.owner_id || undefined } });
              onClose();
            }}
          >
            Add task
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Task" required>
          <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Issue stethoscope & pager" />
        </Field>
        <FormGrid>
          <Field label="Category">
            <Select
              value={f.category}
              onChange={(e) => setF({ ...f, category: e.target.value as OnboardingTask['category'] })}
              options={['asset', 'system_access', 'orientation', 'induction', 'hr', 'other'].map((c) => ({ value: c, label: titleCase(c) }))}
            />
          </Field>
          <Field label="Owner team" required>
            <Select value={f.owner_team} onChange={(e) => setF({ ...f, owner_team: e.target.value })} options={['HR', 'IT', 'Administration', 'Department', 'Infection Control'].map((c) => ({ value: c, label: c }))} />
          </Field>
          <Field label="Owner">
            <Select value={f.owner_id} onChange={(e) => setF({ ...f, owner_id: e.target.value })} options={employeeOptions(emps.data)} placeholder="Unassigned" />
          </Field>
          <Field label="Due date" required>
            <Input type="date" value={f.due_date} onChange={(e) => setF({ ...f, due_date: e.target.value })} />
          </Field>
        </FormGrid>
        <Checkbox label="Mandatory (gates activation)" checked={f.mandatory} onChange={(e) => setF({ ...f, mandatory: e.target.checked })} />
      </div>
    </Modal>
  );
}
