import { useEffect, useState } from 'react';
import { Alert, Button, Field, FileUpload, FormGrid, Input, Modal, Select } from '@/components/ui';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { useAddCandidate, useJobs } from '../api';
import type { CandidateInput } from '../types';
import { SOURCE_OPTIONS, fieldErrors } from './shared';

const empty: CandidateInput = { name: '', email: '', phone: '', source: 'referral', job_id: '', current_role: '', experience_years: undefined };

export function AddCandidateModal({ open, onClose, jobId }: { open: boolean; onClose: () => void; jobId?: string }) {
  const jobs = useJobs({ status: 'published,draft', page_size: 100 });
  const add = useAddCandidate();
  const [form, setForm] = useState<CandidateInput>(empty);
  const [resume, setResume] = useState<File | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [dup, setDup] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setForm({ ...empty, job_id: jobId ?? '' });
      setResume(null);
      setErrors({});
      setDup(null);
      setFormError(null);
    }
  }, [open, jobId]);

  const set = <K extends keyof CandidateInput>(k: K, v: CandidateInput[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    if (k === 'email' || k === 'phone') setDup(null);
  };

  const submit = async (force = false) => {
    const fe: Record<string, string> = {};
    if (form.name.trim().length < 2) fe.name = 'Required';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(form.email)) fe.email = 'Valid email required';
    if (!/^[+\d][\d\s-]{7,}$/.test(form.phone)) fe.phone = 'Valid phone required';
    if (!form.job_id) fe.job_id = 'Choose a job';
    setErrors(fe);
    if (Object.keys(fe).length) return;
    setFormError(null);
    try {
      await add.mutateAsync({ ...form, resume_file_name: resume?.name, resume, force });
      onClose();
    } catch (e) {
      if (apiErrorCode(e) === 'DUPLICATE_CANDIDATE' && !force && !apiErrorMessage(e).includes('already applied')) setDup(apiErrorMessage(e));
      else {
        setErrors(fieldErrors(e));
        setFormError(apiErrorMessage(e));
      }
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title="Add candidate"
      description="Record a referral, walk-in or agency candidate against a job."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          {dup ? (
            <Button variant="primary" onClick={() => submit(true)} loading={add.isPending}>
              Link to existing profile
            </Button>
          ) : (
            <Button onClick={() => submit(false)} loading={add.isPending}>
              Add to pipeline
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        {dup && (
          <Alert tone="amber" title="DUPLICATE_CANDIDATE">
            {dup}
          </Alert>
        )}
        {formError && <Alert tone="red">{formError}</Alert>}
        <FormGrid>
          <Field label="Full name" required error={errors.name}>
            <Input value={form.name} onChange={(e) => set('name', e.target.value)} invalid={!!errors.name} />
          </Field>
          <Field label="Job" required error={errors.job_id}>
            <Select value={form.job_id} onChange={(e) => set('job_id', e.target.value)} options={(jobs.data?.items ?? []).map((j) => ({ value: j.id, label: `${j.title} (${j.status})` }))} placeholder="Select job" invalid={!!errors.job_id} />
          </Field>
          <Field label="Email" required error={errors.email}>
            <Input type="email" value={form.email} onChange={(e) => set('email', e.target.value)} invalid={!!errors.email} />
          </Field>
          <Field label="Phone" required error={errors.phone}>
            <Input value={form.phone} onChange={(e) => set('phone', e.target.value)} placeholder="+91 98xxx xxxxx" invalid={!!errors.phone} />
          </Field>
          <Field label="Source">
            <Select value={form.source} onChange={(e) => set('source', e.target.value)} options={SOURCE_OPTIONS} />
          </Field>
          <Field label="Experience (years)">
            <Input type="number" min={0} value={form.experience_years ?? ''} onChange={(e) => set('experience_years', e.target.value === '' ? undefined : Number(e.target.value))} />
          </Field>
        </FormGrid>
        <Field label="Current role / employer">
          <Input value={form.current_role} onChange={(e) => set('current_role', e.target.value)} />
        </Field>
        <Field label="Resume">
          <FileUpload value={resume} onChange={setResume} accept=".pdf,.doc,.docx" maxMb={5} />
        </Field>
      </div>
    </Modal>
  );
}
