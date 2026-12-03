import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { CheckCircle2, FileText, Link2Off, PartyPopper, Upload } from 'lucide-react';
import { Alert, Button, Card, CardHeader, EmptyState, Field, FileUpload, FormGrid, Input, ProgressBar, Select, Skeleton, StatusBadge, Textarea } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { formatDate, titleCase } from '@/lib/utils';
import { submitPreboardingCredential, submitPreboardingDetails, uploadPreboardingDocument, usePreboarding } from '../../api';
import type { PersonalDetails, PortalPreboarding } from '../../types';
import { fieldErrors } from '../../components/shared';
import { PortalLayout } from './PortalLayout';

export default function PreboardingPage() {
  const { token } = useParams();
  const q = usePreboarding(token);

  if (q.isLoading)
    return (
      <PortalLayout>
        <Skeleton className="h-96" />
      </PortalLayout>
    );
  if (q.isError || !q.data)
    return (
      <PortalLayout>
        <Card className="mx-auto max-w-lg">
          <EmptyState icon={Link2Off} title="This link isn't valid" description={apiErrorMessage(q.error, 'The pre-boarding link is invalid or has expired. Please contact HR for a new link.')} />
        </Card>
      </PortalLayout>
    );

  const p = q.data;
  const mandatoryDocs = p.documents.filter((d) => d.mandatory);
  const mandatoryCreds = p.credentials.filter((c) => c.mandatory);
  const total = mandatoryDocs.length + mandatoryCreds.length + 1;
  const done = mandatoryDocs.filter((d) => d.status === 'uploaded' || d.status === 'verified').length + mandatoryCreds.filter((c) => c.evidence_name && c.verification_status !== 'rejected').length + (p.personal_details ? 1 : 0);
  const refresh = () => void q.refetch();

  return (
    <PortalLayout>
      <div className="mx-auto max-w-3xl space-y-6">
        <Card>
          <div className="flex items-start gap-3">
            <PartyPopper className="h-8 w-8 shrink-0 text-brand-600" aria-hidden />
            <div className="flex-1">
              <h1 className="text-lg font-semibold text-ink">Welcome aboard, {p.candidate_name.split(' ')[0]}!</h1>
              <p className="mt-1 text-sm text-ink-soft">
                You're joining as <strong>{p.job_title}</strong>
                {p.department_name ? ` in ${p.department_name}` : ''} on <strong>{formatDate(p.joining_date)}</strong>. Please complete the items below before your first day.
              </p>
            </div>
          </div>
          {p.status === 'activated' ? (
            <Alert tone="green" className="mt-4" title="All done">
              Your onboarding is complete. See you on day one!
            </Alert>
          ) : (
            <div className="mt-4">
              <div className="mb-1 flex justify-between text-xs text-ink-muted">
                <span>Your mandatory items</span>
                <span>
                  {done} / {total}
                </span>
              </div>
              <ProgressBar value={done} max={total} tone={done === total ? 'green' : 'blue'} label="Pre-boarding progress" />
              {p.clinical && (
                <p className="mt-3 text-xs text-ink-muted">
                  As a clinical hire, your professional registration / licence must be verified by HR before you can be activated and rostered for clinical duty.
                </p>
              )}
            </div>
          )}
        </Card>

        <DetailsSection token={token!} p={p} onSaved={refresh} />
        <DocumentsSection token={token!} p={p} onSaved={refresh} />
        {p.credentials.length > 0 && <CredentialsSection token={token!} p={p} onSaved={refresh} />}

        <Card>
          <CardHeader title="What happens next" subtitle="Tasks our teams complete for you" />
          <ul className="divide-y divide-slate-100">
            {p.tasks.map((t) => (
              <li key={t.name} className="flex items-center justify-between py-2.5 text-sm">
                <span className="text-ink">{t.name}</span>
                <span className="flex items-center gap-2 text-xs text-ink-muted">
                  by {formatDate(t.due_date)} <StatusBadge status={t.status} />
                </span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </PortalLayout>
  );
}

function DetailsSection({ token, p, onSaved }: { token: string; p: PortalPreboarding; onSaved: () => void }) {
  const [editing, setEditing] = useState(!p.personal_details);
  const [f, setF] = useState<PersonalDetails>(
    p.personal_details ?? { dob: '', gender: '', blood_group: '', address: '', emergency_contact_name: '', emergency_contact_phone: '', emergency_contact_relation: '' },
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = p.status === 'activated';
  const set = (k: keyof PersonalDetails, v: string) => setF((x) => ({ ...x, [k]: v }));

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await submitPreboardingDetails(token, f);
      setEditing(false);
      setErrors({});
      onSaved();
    } catch (e) {
      setErrors(fieldErrors(e));
      setMsg(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            Personal details <span className="text-xs font-normal text-red-600">mandatory</span>
            {p.personal_details && <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-label="Completed" />}
          </span>
        }
        actions={
          !editing && !locked && (
            <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
              Edit
            </Button>
          )
        }
      />
      {!editing && p.personal_details ? (
        <p className="text-sm text-ink-soft">
          {formatDate(p.personal_details.dob)} · {titleCase(p.personal_details.gender)} · {p.personal_details.address} · Emergency: {p.personal_details.emergency_contact_name} ({p.personal_details.emergency_contact_phone})
        </p>
      ) : (
        <div className="space-y-4">
          {msg && <Alert tone="red">{msg}</Alert>}
          <FormGrid>
            <Field label="Date of birth" required error={errors.dob}>
              <Input type="date" value={f.dob} onChange={(e) => set('dob', e.target.value)} invalid={!!errors.dob} />
            </Field>
            <Field label="Gender" required error={errors.gender}>
              <Select
                value={f.gender}
                onChange={(e) => set('gender', e.target.value)}
                placeholder="Select"
                options={[
                  { value: 'female', label: 'Female' },
                  { value: 'male', label: 'Male' },
                  { value: 'other', label: 'Other / prefer to self-describe' },
                ]}
              />
            </Field>
            <Field label="Blood group">
              <Select value={f.blood_group ?? ''} onChange={(e) => set('blood_group', e.target.value)} placeholder="Select" options={['A+', 'A-', 'B+', 'B-', 'O+', 'O-', 'AB+', 'AB-'].map((b) => ({ value: b, label: b }))} />
            </Field>
          </FormGrid>
          <Field label="Current address" required error={errors.address}>
            <Textarea rows={2} value={f.address} onChange={(e) => set('address', e.target.value)} invalid={!!errors.address} />
          </Field>
          <FormGrid cols={3}>
            <Field label="Emergency contact name" required error={errors.emergency_contact_name}>
              <Input value={f.emergency_contact_name} onChange={(e) => set('emergency_contact_name', e.target.value)} />
            </Field>
            <Field label="Relationship">
              <Input value={f.emergency_contact_relation ?? ''} onChange={(e) => set('emergency_contact_relation', e.target.value)} />
            </Field>
            <Field label="Emergency contact phone" required error={errors.emergency_contact_phone}>
              <Input type="tel" value={f.emergency_contact_phone} onChange={(e) => set('emergency_contact_phone', e.target.value)} />
            </Field>
          </FormGrid>
          <div className="flex justify-end">
            <Button onClick={save} loading={busy}>
              Save details
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}

function DocumentsSection({ token, p, onSaved }: { token: string; p: PortalPreboarding; onSaved: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const locked = p.status === 'activated';

  const upload = async (id: string) => {
    if (!file) return;
    setBusy(true);
    setMsg(null);
    try {
      await uploadPreboardingDocument(token, id, file.name, file);
      setOpen(null);
      setFile(null);
      onSaved();
    } catch (e) {
      setMsg(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader title="Documents" subtitle="PDF, JPG or PNG · max 10 MB each. Files are stored privately." />
      {msg && (
        <Alert tone="red" className="mb-3">
          {msg}
        </Alert>
      )}
      <ul className="divide-y divide-slate-100">
        {p.documents.map((d) => (
          <li key={d.id} className="py-3">
            <div className="flex flex-wrap items-center gap-3">
              <FileText className="h-4 w-4 text-ink-muted" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-ink">
                  {d.label} {d.mandatory && <span className="text-xs font-normal text-red-600">· mandatory</span>}
                </p>
                {d.file_name && <p className="text-xs text-ink-muted">{d.file_name}</p>}
                {d.reject_reason && <p className="text-xs text-red-700">Please re-upload: {d.reject_reason}</p>}
              </div>
              <StatusBadge status={d.status} tone={d.status === 'missing' ? (d.mandatory ? 'red' : 'gray') : undefined} label={d.status === 'missing' ? 'Not uploaded' : undefined} />
              {!locked && d.status !== 'verified' && (
                <Button size="sm" variant="outline" icon={<Upload className="h-3.5 w-3.5" />} onClick={() => { setOpen(open === d.id ? null : d.id); setFile(null); }}>
                  {d.status === 'missing' ? 'Upload' : 'Replace'}
                </Button>
              )}
            </div>
            {open === d.id && (
              <div className="mt-3 space-y-2 rounded-lg bg-slate-50 p-3">
                <FileUpload value={file} onChange={setFile} />
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setOpen(null)}>
                    Cancel
                  </Button>
                  <Button size="sm" disabled={!file} loading={busy} onClick={() => upload(d.id)}>
                    Upload
                  </Button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function CredentialsSection({ token, p, onSaved }: { token: string; p: PortalPreboarding; onSaved: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [f, setF] = useState({ issuing_body: '', number: '', issue_date: '', expiry_date: '' });
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const locked = p.status === 'activated';

  const submit = async (id: string) => {
    setBusy(true);
    try {
      await submitPreboardingCredential(token, { credential_id: id, ...f, issue_date: f.issue_date || undefined, expiry_date: f.expiry_date || undefined, evidence_name: file?.name ?? '' }, file);
      setOpen(null);
      setErrors({});
      onSaved();
    } catch (e) {
      setErrors({ ...fieldErrors(e), _: apiErrorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader title="Professional registration & certifications" subtitle="HR verifies these with the issuing body before activation." />
      <ul className="divide-y divide-slate-100">
        {p.credentials.map((c) => (
          <li key={c.id} className="py-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-ink">
                  {c.label} {c.mandatory && <span className="text-xs font-normal text-red-600">· mandatory</span>}
                </p>
                <p className="text-xs text-ink-muted">{c.evidence_name ? `${c.issuing_body} · ${c.evidence_name}` : 'Not submitted yet'}</p>
              </div>
              <StatusBadge status={c.evidence_name ? c.verification_status : 'missing'} label={!c.evidence_name ? 'Not submitted' : c.verification_status === 'pending' ? 'Pending verification' : undefined} tone={!c.evidence_name ? 'red' : undefined} />
              {!locked && c.verification_status !== 'verified' && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setOpen(open === c.id ? null : c.id);
                    setF({ issuing_body: c.issuing_body ?? '', number: '', issue_date: '', expiry_date: '' });
                    setFile(null);
                    setErrors({});
                  }}
                >
                  {c.evidence_name ? 'Resubmit' : 'Submit'}
                </Button>
              )}
            </div>
            {open === c.id && (
              <div className="mt-3 space-y-3 rounded-lg bg-slate-50 p-3">
                {errors._ && <Alert tone="red">{errors._}</Alert>}
                <FormGrid>
                  <Field label="Issuing council / body" required error={errors.issuing_body}>
                    <Input value={f.issuing_body} onChange={(e) => setF({ ...f, issuing_body: e.target.value })} placeholder="e.g. Karnataka State Nursing Council" />
                  </Field>
                  <Field label="Registration / licence number" required error={errors.number}>
                    <Input value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} />
                  </Field>
                  <Field label="Issue date">
                    <Input type="date" value={f.issue_date} onChange={(e) => setF({ ...f, issue_date: e.target.value })} />
                  </Field>
                  <Field label="Valid until" error={errors.expiry_date}>
                    <Input type="date" value={f.expiry_date} onChange={(e) => setF({ ...f, expiry_date: e.target.value })} />
                  </Field>
                </FormGrid>
                <Field label="Certificate copy" required error={errors.evidence_name}>
                  <FileUpload value={file} onChange={setFile} />
                </Field>
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setOpen(null)}>
                    Cancel
                  </Button>
                  <Button size="sm" disabled={!file || !f.issuing_body || !f.number} loading={busy} onClick={() => submit(c.id)}>
                    Submit for verification
                  </Button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
