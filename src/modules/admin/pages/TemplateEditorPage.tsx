import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Braces, CheckCircle2, Languages, Power, Save, Send } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  ConfirmDialog,
  ErrorState,
  Field,
  FormGrid,
  Input,
  PageHeader,
  SearchInput,
  Select,
  Skeleton,
  StatusBadge,
  Textarea,
} from '@/components/ui';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { cn, titleCase } from '@/lib/utils';
import { fieldErrorsOf, K, templateApi, useAdminMutation, useMergeFields, useTemplate } from '../api';
import { AdminCrumbs, ConflictBanner, VersionBadge } from '../components/common';
import { extractMergeFields, LOCALES, renderSample, unresolvedFields } from '../lib/templates';
import type { DocTemplateType, Template, TemplateChannel } from '../types';
import { CHANNELS } from './TemplatesPage';

const DOC_TYPES: DocTemplateType[] = ['offer', 'appointment', 'contract', 'certificate', 'experience', 'relieving', 'payslip'];

interface Draft {
  kind: 'notification' | 'document';
  name: string;
  event: string;
  doc_type: string;
  channel: TemplateChannel;
  locale: string;
  subject: string;
  body: string;
}

const toDraft = (t: Partial<Template>, kind: 'notification' | 'document'): Draft => ({
  kind: t.kind ?? kind,
  name: t.name ?? '',
  event: t.event ?? '',
  doc_type: t.doc_type ?? '',
  channel: (t.channel ?? 'email') as TemplateChannel,
  locale: t.locale ?? 'en-IN',
  subject: t.subject ?? '',
  body: t.body ?? '',
});

export default function TemplateEditorPage() {
  const { id = 'new' } = useParams();
  const isNew = id === 'new';
  const [sp] = useSearchParams();
  const location = useLocation();
  const nav = useNavigate();
  const fromTemplate = (location.state as { from?: Template } | null)?.from;
  const tpl = useTemplate(isNew ? undefined : id);
  const mf = useMergeFields();
  const [draft, setDraft] = useState<Draft>(() => toDraft(fromTemplate ? { ...fromTemplate, name: `${fromTemplate.name} (variant)`, locale: '' } : {}, (sp.get('kind') as 'document') ?? 'notification'));
  const [loadedVersion, setLoadedVersion] = useState<number | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const [err, setErr] = useState<unknown>(null);
  const [activateOpen, setActivateOpen] = useState(false);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [fieldQ, setFieldQ] = useState('');
  const [target, setTarget] = useState<'subject' | 'body'>('body');
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const subjectRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (tpl.data && tpl.data.version !== loadedVersion) {
      setDraft(toDraft(tpl.data, tpl.data.kind));
      setLoadedVersion(tpl.data.version);
    }
  }, [tpl.data, loadedVersion]);

  const t = tpl.data;
  const dirty = isNew || (t ? JSON.stringify(toDraft(t, t.kind)) !== JSON.stringify(draft) : false);
  const used = useMemo(() => extractMergeFields(draft.subject, draft.body), [draft.subject, draft.body]);
  const unresolved = useMemo(() => unresolvedFields(draft.subject, draft.body), [draft.subject, draft.body]);
  const isNotif = draft.kind === 'notification';
  const hasSubject = !isNotif || draft.channel === 'email' || draft.channel === 'push' || draft.channel === 'in_app';
  const set = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }));

  const insert = (key: string) => {
    const token = `{{${key}}}`;
    if (target === 'subject' && hasSubject) {
      const el = subjectRef.current;
      const pos = el?.selectionStart ?? draft.subject.length;
      set({ subject: draft.subject.slice(0, pos) + token + draft.subject.slice(pos) });
      requestAnimationFrame(() => el?.focus());
    } else {
      const el = bodyRef.current;
      const pos = el?.selectionStart ?? draft.body.length;
      set({ body: draft.body.slice(0, pos) + token + draft.body.slice(pos) });
      requestAnimationFrame(() => {
        el?.focus();
        el?.setSelectionRange(pos + token.length, pos + token.length);
      });
    }
  };

  const payload = (): Partial<Template> => ({
    kind: draft.kind,
    name: draft.name,
    event: isNotif ? draft.event || null : null,
    doc_type: isNotif ? null : ((draft.doc_type || null) as DocTemplateType | null),
    channel: isNotif ? draft.channel : null,
    locale: draft.locale,
    subject: hasSubject ? draft.subject : null,
    body: draft.body,
  });

  const onError = (e: unknown) => {
    setErr(e);
    setFe(fieldErrorsOf(e));
  };
  const save = useAdminMutation(() => (isNew ? templateApi.create(payload()) : templateApi.update(id, { ...payload(), version: t!.version })), {
    invalidate: [K.templates],
    success: isNew ? 'Template created as draft' : 'Template saved',
    quietCodes: ['validation_error', 'UNRESOLVED_MERGE_FIELD'],
    onError,
    onSuccess: (r) => {
      setErr(null);
      setFe({});
      if (isNew) nav(`/admin/templates/${r.id}`, { replace: true });
    },
  });
  const activate = useAdminMutation(
    async () => {
      let version = t!.version;
      if (dirty) version = (await templateApi.update(id, { ...payload(), version })).version;
      return templateApi.activate(id, version);
    },
    { invalidate: [K.templates], success: 'Template activated', quietCodes: ['UNRESOLVED_MERGE_FIELD'], onError, onSuccess: () => setActivateOpen(false) },
  );
  const deactivate = useAdminMutation(() => templateApi.update(id, { status: 'inactive', version: t!.version }), {
    invalidate: [K.templates],
    success: 'Template deactivated',
    onSuccess: () => setDeactivateOpen(false),
  });
  const test = useAdminMutation(() => templateApi.testSend(id), { success: (r) => r.message });

  if (!isNew && tpl.isLoading) return <Skeleton className="h-96 w-full" />;
  if (!isNew && (tpl.error || !t))
    return (
      <Card>
        <ErrorState message={apiErrorMessage(tpl.error)} onRetry={() => tpl.refetch()} />
      </Card>
    );

  const groups = new Map<string, NonNullable<typeof mf.data>['fields']>();
  (mf.data?.fields ?? [])
    .filter((f) => !fieldQ || `${f.key} ${f.label}`.toLowerCase().includes(fieldQ.toLowerCase()))
    .forEach((f) => groups.set(f.group, [...(groups.get(f.group) ?? []), f]));

  const previewSubject = renderSample(draft.subject);
  const previewBody = renderSample(draft.body);
  const smsLen = draft.body.length;
  const errCode = apiErrorCode(err);

  return (
    <div>
      <PageHeader
        breadcrumbs={<AdminCrumbs items={[{ label: 'Templates', to: '/admin/templates' }, { label: isNew ? 'New' : t!.name }]} />}
        title={
          <span className="flex flex-wrap items-center gap-2">
            {isNew ? `New ${draft.kind} template` : t!.name}
            {t && <StatusBadge status={t.status} />}
            {t && <VersionBadge version={t.version} />}
            {!isNew && dirty && <Badge tone="amber">Unsaved changes</Badge>}
          </span>
        }
        actions={
          <>
            {!isNew && t && (
              <>
                <Button variant="ghost" icon={<Languages className="h-4 w-4" />} onClick={() => nav('/admin/templates/new', { state: { from: t } })}>
                  Add language variant
                </Button>
                <Button variant="ghost" icon={<Send className="h-4 w-4" />} loading={test.isPending} onClick={() => test.mutate(undefined)} disabled={dirty}>
                  Send test
                </Button>
                {t.status === 'active' ? (
                  <Button variant="outline" icon={<Power className="h-4 w-4" />} onClick={() => setDeactivateOpen(true)}>
                    Deactivate
                  </Button>
                ) : (
                  <Button variant="success" icon={<CheckCircle2 className="h-4 w-4" />} disabled={unresolved.length > 0} title={unresolved.length ? 'Resolve all merge fields first' : undefined} onClick={() => setActivateOpen(true)}>
                    Activate
                  </Button>
                )}
              </>
            )}
            <Button icon={<Save className="h-4 w-4" />} loading={save.isPending} disabled={!dirty} onClick={() => save.mutate(undefined)}>
              {isNew ? 'Create draft' : 'Save'}
            </Button>
          </>
        }
      />
      <ConflictBanner error={err} invalidate={[K.templates]} onReload={() => setLoadedVersion(null)} />
      {errCode === 'UNRESOLVED_MERGE_FIELD' && (
        <Alert tone="red" className="mb-4">
          {apiErrorMessage(err)}
        </Alert>
      )}
      {unresolved.length > 0 && (
        <Alert tone="amber" title="Unresolved merge fields" className="mb-4">
          {unresolved.map((u) => `{{${u}}}`).join(', ')} {unresolved.length === 1 ? 'is' : 'are'} not in the merge-field catalogue. Fix or remove before activating.
        </Alert>
      )}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_300px]">
        <div className="space-y-4">
          <Card>
            <CardHeader title="Template" />
            <FormGrid cols={isNotif ? 4 : 3}>
              <Field label="Name" required error={fe.name} className={isNotif ? 'sm:col-span-2' : ''}>
                <Input value={draft.name} onChange={(e) => set({ name: e.target.value })} invalid={!!fe.name} />
              </Field>
              {isNotif ? (
                <>
                  <Field label="Event" required error={fe.event}>
                    <Select value={draft.event} onChange={(e) => set({ event: e.target.value })} placeholder="Select event" options={(mf.data?.events ?? []).map((e) => ({ value: e.event, label: `${e.module} — ${e.label}` }))} invalid={!!fe.event} />
                  </Field>
                  <Field label="Channel" required error={fe.channel}>
                    <Select value={draft.channel} onChange={(e) => set({ channel: e.target.value as TemplateChannel })} options={CHANNELS} />
                  </Field>
                </>
              ) : (
                <Field label="Document type" required error={fe.doc_type}>
                  <Select value={draft.doc_type} onChange={(e) => set({ doc_type: e.target.value })} placeholder="Select type" options={DOC_TYPES.map((d) => ({ value: d, label: titleCase(d) }))} invalid={!!fe.doc_type} />
                </Field>
              )}
              <Field label="Language" required>
                <Select value={draft.locale} onChange={(e) => set({ locale: e.target.value })} placeholder="Select language" options={LOCALES} />
              </Field>
            </FormGrid>
          </Card>
          <Card>
            <CardHeader title="Content" subtitle="Click a merge field on the right to insert it at the cursor." />
            <div className="space-y-4">
              {hasSubject && (
                <Field label={isNotif ? (draft.channel === 'email' ? 'Subject' : 'Title') : 'Heading'} required={draft.channel === 'email' && isNotif} error={fe.subject}>
                  <Input ref={subjectRef} value={draft.subject} onFocus={() => setTarget('subject')} onChange={(e) => set({ subject: e.target.value })} invalid={!!fe.subject} />
                </Field>
              )}
              <Field
                label="Body"
                required
                error={fe.body}
                hint={draft.channel === 'sms' && isNotif ? `${smsLen} / 480 characters · ${Math.max(1, Math.ceil(smsLen / 160))} segment(s) (before merge)` : undefined}
              >
                <Textarea ref={bodyRef} value={draft.body} onFocus={() => setTarget('body')} onChange={(e) => set({ body: e.target.value })} rows={isNotif && draft.channel !== 'email' ? 5 : 14} className="font-mono text-[13px]" invalid={!!fe.body || (draft.channel === 'sms' && smsLen > 480)} />
              </Field>
              {used.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {used.map((u) => (
                    <Badge key={u} tone={unresolved.includes(u) ? 'red' : 'teal'}>{`{{${u}}}`}</Badge>
                  ))}
                </div>
              )}
            </div>
          </Card>
          <Card>
            <CardHeader title="Preview" subtitle="Rendered with sample data." />
            <Preview kind={draft.kind} channel={draft.channel} subject={previewSubject} body={previewBody} hasSubject={hasSubject} />
          </Card>
        </div>

        <Card className="h-fit xl:sticky xl:top-4">
          <CardHeader title="Merge fields" subtitle={`Inserting into ${target === 'subject' && hasSubject ? 'subject' : 'body'}`} />
          <SearchInput value={fieldQ} onChange={setFieldQ} placeholder="Find field" className="mb-3" />
          <div className="max-h-[60vh] space-y-3 overflow-y-auto pr-1">
            {mf.isLoading && <Skeleton className="h-40 w-full" />}
            {mf.error && <ErrorState message={apiErrorMessage(mf.error)} onRetry={() => mf.refetch()} />}
            {Array.from(groups.entries()).map(([g, fields]) => (
              <div key={g}>
                <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ink-muted">{g}</p>
                <ul className="space-y-0.5">
                  {fields.map((f) => (
                    <li key={f.key}>
                      <button
                        type="button"
                        onClick={() => insert(f.key)}
                        className={cn('flex w-full items-start gap-2 rounded-md px-2 py-1 text-left text-xs hover:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500', used.includes(f.key) && 'bg-teal-50')}
                        title={`Sample: ${f.sample}`}
                      >
                        <Braces className="mt-0.5 h-3 w-3 shrink-0 text-brand-600" aria-hidden />
                        <span>
                          <span className="block font-mono text-ink">{f.key}</span>
                          <span className="block text-ink-muted">{f.label}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <ConfirmDialog
        open={activateOpen}
        onClose={() => setActivateOpen(false)}
        onConfirm={() => activate.mutate(undefined)}
        loading={activate.isPending}
        tone="success"
        confirmLabel="Activate"
        title="Activate this template?"
        message={
          isNotif
            ? `It will be used for "${mf.data?.events.find((e) => e.event === draft.event)?.label ?? draft.event}" ${draft.channel} messages in ${LOCALES.find((l) => l.value === draft.locale)?.label}. Any other active template for the same event, channel and language becomes inactive.`
            : `It becomes the active ${titleCase(draft.doc_type)} template for ${LOCALES.find((l) => l.value === draft.locale)?.label}.`
        }
      />
      <ConfirmDialog
        open={deactivateOpen}
        onClose={() => setDeactivateOpen(false)}
        onConfirm={() => deactivate.mutate(undefined)}
        loading={deactivate.isPending}
        tone="danger"
        confirmLabel="Deactivate"
        title="Deactivate this template?"
        message="Messages for this event/channel/language fall back to the default-language template; if none is active, sends are held and flagged."
      />
    </div>
  );
}

function Preview({ kind, channel, subject, body, hasSubject }: { kind: string; channel: TemplateChannel; subject: string; body: string; hasSubject: boolean }) {
  const highlight = (s: string) =>
    s.split(/(\[\[missing: [^\]]+\]\])/g).map((part, i) =>
      part.startsWith('[[missing') ? (
        <mark key={i} className="rounded bg-red-100 px-0.5 text-red-700">
          {part}
        </mark>
      ) : (
        <span key={i}>{part}</span>
      ),
    );
  if (kind === 'document') {
    return (
      <div className="mx-auto max-w-2xl rounded-lg border border-slate-200 bg-white p-8 shadow-sm">
        {hasSubject && subject && <h3 className="mb-4 text-center text-base font-semibold text-ink">{highlight(subject)}</h3>}
        <div className="whitespace-pre-wrap font-serif text-sm leading-relaxed text-ink">{highlight(body)}</div>
      </div>
    );
  }
  if (channel === 'sms' || channel === 'whatsapp') {
    return (
      <div className="max-w-sm rounded-2xl bg-slate-100 p-4">
        <div className={cn('rounded-2xl rounded-bl-sm p-3 text-sm shadow-sm', channel === 'whatsapp' ? 'bg-emerald-100' : 'bg-white')}>
          <p className="whitespace-pre-wrap text-ink">{highlight(body)}</p>
        </div>
      </div>
    );
  }
  if (channel === 'push' || channel === 'in_app') {
    return (
      <div className="max-w-sm rounded-xl border border-slate-200 bg-white p-3 shadow">
        <p className="text-xs text-ink-muted">{channel === 'push' ? 'HRMS · now' : 'Notification'}</p>
        {subject && <p className="mt-0.5 text-sm font-semibold text-ink">{highlight(subject)}</p>}
        <p className="mt-0.5 whitespace-pre-wrap text-sm text-ink-soft">{highlight(body)}</p>
      </div>
    );
  }
  return (
    <div className="overflow-hidden rounded-lg border border-slate-200">
      <div className="border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs text-ink-muted">
        <p>
          <span className="font-medium">To:</span> priya.nair@cityhospital.example
        </p>
        <p>
          <span className="font-medium">Subject:</span> <span className="text-ink">{highlight(subject)}</span>
        </p>
      </div>
      <div className="whitespace-pre-wrap p-4 text-sm text-ink">{highlight(body)}</div>
    </div>
  );
}
