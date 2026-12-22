import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertTriangle, Award, FileDown, FileSignature, FileText, LogOut, Pencil, Plus, TrendingUp, UserX, type LucideIcon } from 'lucide-react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Card, CardHeader, EmptyState, ErrorState, Field, FileUpload, FormGrid, Input, Select, Skeleton, StatusBadge } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { http, apiErrorMessage } from '@/lib/http';
import { cn, formatDateTime } from '@/lib/utils';
import { EmployeePicker } from '@/modules/admin/components/EmployeePicker';
import { SettingsToolbar, Switch } from './parts';
import { DATE_FIELDS, LETTER_FIELD_LABEL, LETTER_STARTERS, letterFieldsIn } from './letterStarters';
import {
  LETTER_DOC_TYPE,
  SK,
  blobErrorBody,
  fileNameFrom,
  saveBlob,
  useCreateLetterTemplate,
  useIssued,
  useLetterTemplates,
  useLetterTypes,
  useSaveStamp,
  useStamp,
  type DocTemplate,
  type LetterType,
  type Mark,
  type StampSettings,
} from './settingsApi';

const ICONS: Record<string, LucideIcon> = {
  increment_letter: TrendingUp,
  promotion_letter: Award,
  relieving_letter: LogOut,
  warning_letter: AlertTriangle,
  experience_certificate: FileSignature,
  termination_letter: UserX,
  other_letter: FileText,
};

/** Company Settings → Letters → HR letters & documents. */
export default function HrLettersPage() {
  const types = useLetterTypes();
  const templates = useLetterTemplates();
  const [info, setInfo] = useState(false);
  const [selected, setSelected] = useState<string>('increment_letter');
  const current = types.data?.find((t) => t.type === selected);
  const ofType = (templates.data ?? []).filter((t) => t.doc_type === LETTER_DOC_TYPE[selected]);

  return (
    <div className="space-y-5">
      <SettingsToolbar
        title="HR letters & documents"
        info={
          <>
            Pick a letter type to see its templates. Edit a template to change its text; words in double braces such as {'{{employee.name}}'} are filled in for each employee.
            Then generate a letter for an employee below: it is downloaded as a PDF with your company logo, stamp and signature, and kept in the list of generated letters.
          </>
        }
        infoOpen={info}
        onInfo={() => setInfo(!info)}
      />
      {types.error ? (
        <ErrorState message={apiErrorMessage(types.error)} onRetry={() => types.refetch()} />
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {(types.data ?? Array.from({ length: 7 }, () => null)).map((t, i) =>
            t ? <TypeCard key={t.type} t={t} active={t.type === selected} onClick={() => setSelected(t.type)} /> : <Skeleton key={i} className="h-24" />,
          )}
        </div>
      )}
      <TemplatesCard type={selected} label={current?.label ?? ''} templates={ofType} loading={templates.isLoading} error={templates.error} />
      <GenerateCard type={selected} label={current?.label ?? ''} templates={ofType} />
      <StampCard />
      <IssuedCard />
    </div>
  );
}

function TypeCard({ t, active, onClick }: { t: LetterType; active: boolean; onClick: () => void }) {
  const Icon = ICONS[t.type] ?? FileText;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'flex flex-col items-start gap-2 rounded-xl border bg-white p-4 text-left shadow-card transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500',
        active ? 'border-brand-500 ring-1 ring-brand-500' : 'border-slate-200 hover:border-brand-300',
      )}
    >
      <span className={cn('rounded-lg p-2', active ? 'bg-brand-600 text-white' : 'bg-brand-50 text-brand-600')}>
        <Icon className="h-5 w-5" aria-hidden />
      </span>
      <span className="text-sm font-medium text-ink">{t.label}</span>
      <span className="text-xs text-ink-muted">
        {t.templates} template{t.templates === 1 ? '' : 's'}
      </span>
    </button>
  );
}

function TemplatesCard({ type, label, templates, loading, error }: { type: string; label: string; templates: DocTemplate[]; loading: boolean; error: unknown }) {
  const { can } = usePermissions();
  const manage = can('admin.templates.manage');
  const nav = useNavigate();
  const create = useCreateLetterTemplate();
  const starter = LETTER_STARTERS[type] ?? LETTER_STARTERS.other_letter!;
  const add = () =>
    create.mutate(
      { doc_type: LETTER_DOC_TYPE[type] ?? 'other_letter', name: templates.length ? `${starter.name} ${templates.length + 1}` : starter.name, body: starter.body },
      { onSuccess: (t) => nav(`/admin/templates/${t.id}`) },
    );
  return (
    <Card>
      <CardHeader
        title={`${label || 'Letter'} templates`}
        subtitle="A new template starts as a draft with sample text. Activate it in the editor when it is ready."
        actions={
          manage ? (
            <Button size="sm" icon={<Plus className="h-4 w-4" />} loading={create.isPending} onClick={add}>
              New template
            </Button>
          ) : undefined
        }
      />
      {loading ? (
        <Skeleton className="h-16 w-full" />
      ) : error ? (
        <Alert tone="red">{apiErrorMessage(error)}</Alert>
      ) : !templates.length ? (
        <EmptyState icon={FileText} title="No templates for this letter yet" description="Press New template to start from sample text." />
      ) : (
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
          {templates.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-ink">{t.name}</p>
                {t.updated_at && <p className="text-xs text-ink-muted">Changed {formatDateTime(t.updated_at)}</p>}
              </div>
              <div className="flex items-center gap-2">
                <StatusBadge status={t.status} />
                {manage && (
                  <Link to={`/admin/templates/${t.id}`} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-300 px-3 text-xs font-medium text-ink hover:bg-slate-50">
                    <Pencil className="h-3.5 w-3.5" aria-hidden /> Edit
                  </Link>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function GenerateCard({ type, label, templates }: { type: string; label: string; templates: DocTemplate[] }) {
  const qc = useQueryClient();
  const [templateId, setTemplateId] = useState('');
  const [employeeId, setEmployeeId] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; missing?: string[] } | null>(null);
  const tpl = templates.find((t) => t.id === templateId);
  const fields = useMemo(() => letterFieldsIn(tpl?.body), [tpl?.body]);

  useEffect(() => {
    setTemplateId((cur) => (templates.some((t) => t.id === cur) ? cur : (templates.find((t) => t.status === 'active') ?? templates[0])?.id ?? ''));
  }, [templates, type]);
  useEffect(() => setError(null), [templateId, employeeId]);

  const generate = async () => {
    if (!tpl || !employeeId) return;
    setBusy(true);
    setError(null);
    try {
      const fieldsOut = Object.fromEntries(fields.filter((f) => values[f]?.trim()).map((f) => [f, values[f]!.trim()]));
      const res = await http.post<Blob>('/hr-letters/generate', { template_id: tpl.id, employee_id: employeeId, fields: fieldsOut }, { responseType: 'blob' });
      saveBlob(res.data, fileNameFrom(res.headers['content-disposition'], `${label || 'Letter'}.pdf`));
      toast.success('Letter generated');
      void qc.invalidateQueries({ queryKey: SK.issued });
    } catch (e) {
      const body = await blobErrorBody(e);
      const missing = body?.details?.missing_fields;
      setError({ message: body?.message ?? apiErrorMessage(e), missing: Array.isArray(missing) ? (missing as string[]) : undefined });
    } finally {
      setBusy(false);
    }
  };

  const missingLabel = (f: string) => (f.startsWith('letter.') ? LETTER_FIELD_LABEL[f.slice(7)] ?? f : f.startsWith('employee.') ? `${f.slice(9).replace(/_/g, ' ')} (from the employee record)` : f);

  return (
    <Card>
      <CardHeader title="Generate letter" subtitle={`Fill a ${label ? label.toLowerCase() : 'letter'} template for an employee and download it as a PDF.`} />
      {!templates.length ? (
        <p className="text-sm text-ink-muted">Add a template for this letter type first.</p>
      ) : (
        <>
          <FormGrid>
            <Field label="Template" required>
              <Select
                value={templateId}
                onChange={(e) => setTemplateId(e.target.value)}
                options={templates.map((t) => ({ value: t.id, label: t.status === 'active' ? t.name : `${t.name} (${t.status})` }))}
              />
            </Field>
            <Field label="Employee" required>
              <EmployeePicker value={employeeId} onChange={(id) => setEmployeeId(id)} />
            </Field>
            {fields.map((f) => (
              <Field key={f} label={LETTER_FIELD_LABEL[f] ?? f.replace(/_/g, ' ')} error={error?.missing?.includes(`letter.${f}`) ? 'Required for this template' : undefined}>
                <Input
                  type={DATE_FIELDS.has(f) ? 'date' : 'text'}
                  value={values[f] ?? ''}
                  onChange={(e) => setValues({ ...values, [f]: e.target.value })}
                  className="w-full"
                  maxLength={300}
                  placeholder={f.endsWith('ctc') ? 'e.g. ₹6,60,000 per annum' : undefined}
                />
              </Field>
            ))}
          </FormGrid>
          {tpl && tpl.status !== 'active' && (
            <p className="mt-3 text-xs text-amber-700">This template is still a {tpl.status}. You can try it out, but activate it before using it for real letters.</p>
          )}
          {error && (
            <Alert tone="red" className="mt-3" title={error.missing?.length ? 'Some details are missing' : undefined}>
              {error.missing?.length ? (
                <ul className="list-disc pl-4">
                  {error.missing.map((m) => (
                    <li key={m}>{missingLabel(m)}</li>
                  ))}
                </ul>
              ) : (
                error.message
              )}
            </Alert>
          )}
          <div className="mt-4 flex justify-end">
            <Button icon={<FileDown className="h-4 w-4" />} loading={busy} disabled={!tpl || !employeeId} onClick={() => void generate()}>
              Generate PDF
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}

const POSITIONS = [
  { value: 'bottom_left', label: 'Bottom left' },
  { value: 'bottom_center', label: 'Bottom center' },
  { value: 'bottom_right', label: 'Bottom right' },
];

const EMPTY: StampSettings = {
  combined: false,
  stamp: { kind: 'image', image: null, text: null, position: 'bottom_left' },
  signature: { kind: 'image', image: null, text: null, position: 'bottom_right' },
  signatory_name: '',
  signatory_title: '',
};

function StampCard() {
  const { can } = usePermissions();
  const manage = can('admin.templates.manage');
  const stamp = useStamp();
  const save = useSaveStamp();
  const [d, setD] = useState<StampSettings | null>(null);
  useEffect(() => {
    if (stamp.data) setD({ ...EMPTY, ...stamp.data, stamp: { ...EMPTY.stamp, ...stamp.data.stamp }, signature: { ...EMPTY.signature, ...stamp.data.signature } });
  }, [stamp.data]);

  if (stamp.error)
    return (
      <Card>
        <ErrorState message={apiErrorMessage(stamp.error)} onRetry={() => stamp.refetch()} />
      </Card>
    );
  if (!d) return <Skeleton className="h-48 w-full" />;

  const clean = (m: Mark): Mark => ({ kind: m.kind, position: m.position, image: m.image || null, text: m.text?.trim() || null });
  const submit = () =>
    save.mutate({ combined: d.combined, stamp: clean(d.stamp), signature: clean(d.signature), signatory_name: d.signatory_name?.trim() || null, signatory_title: d.signatory_title?.trim() || null });

  return (
    <Card>
      <CardHeader
        title="Company stamp & signature"
        subtitle="Placed at the bottom of every generated letter."
        actions={
          manage ? (
            <Button size="sm" loading={save.isPending} onClick={submit}>
              Save
            </Button>
          ) : undefined
        }
      />
      <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
        <div>
          <p className="text-sm font-medium text-ink">Single combined image (stamp + signature)</p>
          <p className="text-xs text-ink-muted">Use one image that already has both the stamp and the signature.</p>
        </div>
        <Switch on={d.combined} label="Single combined image" disabled={!manage} onChange={() => setD({ ...d, combined: !d.combined })} />
      </div>
      <div className={cn('grid gap-4', !d.combined && 'lg:grid-cols-2')}>
        <MarkEditor title={d.combined ? 'Stamp and signature' : 'Stamp'} mark={d.stamp} disabled={!manage} onChange={(m) => setD({ ...d, stamp: m })} />
        {!d.combined && <MarkEditor title="Signature" mark={d.signature} disabled={!manage} onChange={(m) => setD({ ...d, signature: m })} />}
      </div>
      <FormGrid className="mt-4">
        <Field label="Signatory name">
          <Input value={d.signatory_name ?? ''} onChange={(e) => setD({ ...d, signatory_name: e.target.value })} maxLength={80} disabled={!manage} placeholder="e.g. Dr. Priya Rao" className="w-full" />
        </Field>
        <Field label="Signatory title">
          <Input value={d.signatory_title ?? ''} onChange={(e) => setD({ ...d, signatory_title: e.target.value })} maxLength={80} disabled={!manage} placeholder="e.g. HR Manager" className="w-full" />
        </Field>
      </FormGrid>
      {save.error && (
        <Alert tone="red" className="mt-3">
          {apiErrorMessage(save.error)}
        </Alert>
      )}
    </Card>
  );
}

function MarkEditor({ title, mark, disabled, onChange }: { title: string; mark: Mark; disabled: boolean; onChange: (m: Mark) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const pick = (f: File | null) => {
    setFile(f);
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => onChange({ ...mark, image: String(reader.result) });
    reader.readAsDataURL(f);
  };
  const name = title.replace(/\W+/g, '-').toLowerCase();
  return (
    <div className="rounded-lg border border-slate-200 p-4">
      <p className="mb-3 text-sm font-semibold text-ink">{title}</p>
      <div className="mb-3 flex flex-wrap gap-4 text-sm" role="radiogroup" aria-label={`${title}: image or text`}>
        {(['image', 'text'] as const).map((k) => (
          <label key={k} className="inline-flex cursor-pointer items-center gap-2 text-ink-soft">
            <input type="radio" name={`mark-${name}`} checked={mark.kind === k} disabled={disabled} onChange={() => onChange({ ...mark, kind: k })} className="h-4 w-4 text-brand-600" />
            {k === 'image' ? 'Upload image' : 'Type text'}
          </label>
        ))}
      </div>
      {mark.kind === 'image' ? (
        <div className="space-y-2">
          {mark.image ? (
            <div className="flex flex-wrap items-center gap-3">
              <img src={mark.image} alt={`${title} preview`} className="h-20 max-w-[200px] rounded border border-slate-200 bg-white object-contain p-1" />
              {!disabled && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setFile(null);
                    onChange({ ...mark, image: null });
                  }}
                >
                  Remove
                </Button>
              )}
            </div>
          ) : (
            !disabled && <FileUpload value={file} onChange={pick} accept=".png,.jpg,.jpeg" maxMb={0.29} label="Upload PNG or JPEG (up to 300 KB)" />
          )}
        </div>
      ) : (
        <Field label="Text">
          <Input value={mark.text ?? ''} onChange={(e) => onChange({ ...mark, text: e.target.value })} maxLength={120} disabled={disabled} placeholder={title === 'Signature' ? 'e.g. P. Rao' : 'e.g. Kamala Hospital — HR'} className="w-full" />
          {mark.text && <p className="mt-2 rounded border border-dashed border-slate-300 px-3 py-2 text-sm font-semibold italic text-ink">{mark.text}</p>}
        </Field>
      )}
      <Field label="Position" className="mt-3">
        <Select value={mark.position} onChange={(e) => onChange({ ...mark, position: e.target.value as Mark['position'] })} disabled={disabled} options={POSITIONS} />
      </Field>
    </div>
  );
}

function IssuedCard() {
  const issued = useIssued();
  return (
    <Card padded={false}>
      <div className="px-5 pt-5">
        <CardHeader title="Recently generated letters" />
      </div>
      {issued.error ? (
        <ErrorState message={apiErrorMessage(issued.error)} onRetry={() => issued.refetch()} />
      ) : issued.isLoading ? (
        <div className="px-5 pb-5">
          <Skeleton className="h-16 w-full" />
        </div>
      ) : !issued.data?.length ? (
        <EmptyState title="No letters generated yet" />
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50">
              <tr>
                {['Employee', 'Letter', 'Generated on'].map((h) => (
                  <th key={h} scope="col" className="whitespace-nowrap px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-ink-muted">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {issued.data.slice(0, 20).map((r) => (
                <tr key={r.id}>
                  <td className="px-4 py-2.5">
                    <p className="font-medium text-ink">{r.employee_name ?? '—'}</p>
                    {r.employee_code && <p className="text-xs text-ink-muted">{r.employee_code}</p>}
                  </td>
                  <td className="px-4 py-2.5 text-ink-soft">
                    {r.label}
                    {r.template_name && <span className="block text-xs text-ink-muted">{r.template_name}</span>}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-ink-soft">{formatDateTime(r.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
