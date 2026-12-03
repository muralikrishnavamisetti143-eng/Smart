import { useEffect, useState } from 'react';
import { Eye, Send } from 'lucide-react';
import { Alert, Button, Field, FormGrid, Input, Modal, Select, Skeleton, Textarea } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { dayjs } from '@/lib/utils';
import { previewOffer, useOfferTemplates, useSendOffer } from '../api';
import type { Offer, OfferInput } from '../types';
import { fieldErrors } from './shared';

interface Target {
  id: string;
  job_title: string;
  candidate: { name: string };
}

/** Generate an offer from a template (preview merged letter, then send) — or revise an existing one. */
export function OfferModal({ open, onClose, application, revise }: { open: boolean; onClose: () => void; application: Target; revise?: Offer | null }) {
  const templates = useOfferTemplates(open);
  const send = useSendOffer();
  const [form, setForm] = useState<OfferInput>({ template_id: '', designation: '', ctc: '', joining_date: '', terms: '' });
  const [letter, setLetter] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setLetter(null);
    setErrors({});
    setFormError(null);
    setForm(
      revise
        ? { template_id: revise.template_id, designation: revise.designation, ctc: revise.ctc, joining_date: revise.joining_date, terms: '' }
        : {
            template_id: '',
            designation: application.job_title.split('–')[0]!.split('(')[0]!.trim(),
            ctc: '',
            joining_date: dayjs().add(30, 'day').format('YYYY-MM-DD'),
            terms: '',
          },
    );
  }, [open, revise, application]);

  useEffect(() => {
    if (!form.template_id && templates.data?.length) setForm((f) => ({ ...f, template_id: templates.data![0]!.id }));
  }, [templates.data, form.template_id]);

  const set = (k: keyof OfferInput, v: string) => {
    setForm((f) => ({ ...f, [k]: v }));
    setLetter(null);
  };

  const validate = () => {
    const fe: Record<string, string> = {};
    if (!form.template_id) fe.template_id = 'Choose a template';
    if (!form.designation.trim()) fe.designation = 'Required';
    if (!/^\d+(\.\d{1,2})?$/.test(form.ctc)) fe.ctc = 'Enter annual CTC as a number, e.g. 540000';
    if (!form.joining_date) fe.joining_date = 'Required';
    else if (form.joining_date < dayjs().format('YYYY-MM-DD')) fe.joining_date = 'Cannot be in the past';
    setErrors(fe);
    return !Object.keys(fe).length;
  };

  const doPreview = async () => {
    if (!validate()) return;
    setPreviewing(true);
    setFormError(null);
    try {
      const r = await previewOffer(application.id, form);
      setLetter(r.letter);
    } catch (e) {
      setFormError(apiErrorMessage(e));
    } finally {
      setPreviewing(false);
    }
  };

  const doSend = async () => {
    if (!validate() || !letter) return;
    try {
      await send.mutateAsync({ application_id: application.id, data: form, revise_offer_id: revise?.id });
      onClose();
    } catch (e) {
      setErrors(fieldErrors(e));
      setFormError(apiErrorMessage(e));
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="xl"
      title={revise ? `Revise offer v${revise.version} — ${application.candidate.name}` : `Generate offer — ${application.candidate.name}`}
      description={application.job_title}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="secondary" icon={<Eye className="h-4 w-4" />} onClick={doPreview} loading={previewing}>
            Preview letter
          </Button>
          <Button icon={<Send className="h-4 w-4" />} onClick={doSend} loading={send.isPending} disabled={!letter} title={!letter ? 'Preview the merged letter before sending' : undefined}>
            {revise ? 'Send revised offer' : 'Send offer'}
          </Button>
        </>
      }
    >
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="space-y-4">
          {formError && <Alert tone="red">{formError}</Alert>}
          {templates.isLoading ? (
            <Skeleton className="h-9" />
          ) : (
            <Field label="Offer template" required error={errors.template_id} hint="Templates are managed in Company Admin.">
              <Select value={form.template_id} onChange={(e) => set('template_id', e.target.value)} options={(templates.data ?? []).map((t) => ({ value: t.id, label: t.name }))} placeholder="Select template" />
            </Field>
          )}
          <FormGrid>
            <Field label="Designation" required error={errors.designation}>
              <Input value={form.designation} onChange={(e) => set('designation', e.target.value)} invalid={!!errors.designation} />
            </Field>
            <Field label="Annual CTC (INR)" required error={errors.ctc}>
              <Input inputMode="decimal" value={form.ctc} onChange={(e) => set('ctc', e.target.value.replace(/[^\d.]/g, ''))} placeholder="540000" invalid={!!errors.ctc} />
            </Field>
            <Field label="Joining date" required error={errors.joining_date}>
              <Input type="date" value={form.joining_date} onChange={(e) => set('joining_date', e.target.value)} invalid={!!errors.joining_date} />
            </Field>
          </FormGrid>
          <Field label="Additional terms" hint="Merged into {{terms}} in the template.">
            <Textarea rows={3} value={form.terms} onChange={(e) => set('terms', e.target.value)} placeholder="Allowances, relocation support, bond…" />
          </Field>
          {templates.data && form.template_id && (
            <p className="text-xs text-ink-muted">
              Merge fields: {templates.data.find((t) => t.id === form.template_id)?.merge_fields.map((m) => `{{${m}}}`).join(' ')}
            </p>
          )}
        </div>
        <div>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-muted">Letter preview</p>
          {letter ? (
            <pre className="max-h-[420px] overflow-y-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-slate-50 p-4 font-sans text-sm leading-relaxed text-ink">{letter}</pre>
          ) : (
            <div className="flex h-64 items-center justify-center rounded-lg border-2 border-dashed border-slate-200 p-6 text-center text-sm text-ink-muted">
              Fill in the terms and click “Preview letter” to see the merged offer before sending.
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
