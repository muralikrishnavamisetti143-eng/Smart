import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Download, Eye, EyeOff, FileText, Pencil, Plus, ScrollText, Trash2, Users } from 'lucide-react';
import { usePermissions } from '@/auth/store';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  Drawer,
  EmptyState,
  ErrorState,
  Field,
  FileUpload,
  FormGrid,
  Input,
  Modal,
  PageHeader,
  ProgressBar,
  SearchInput,
  Select,
  Skeleton,
  Spinner,
  Textarea,
} from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { formatDate, formatDateTime } from '@/lib/utils';
import {
  POLICY_CATEGORIES,
  policiesApi,
  readAsDataUrl,
  useAcknowledgePolicy,
  useDeletePolicy,
  usePolicies,
  usePolicyAcks,
  useSavePolicy,
  useTogglePublish,
  type HrPolicy,
  type HrPolicyInput,
} from '../policiesApi';

function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

const CATEGORY_OPTIONS = POLICY_CATEGORIES.map((c) => ({ value: c, label: c }));

export default function PoliciesPage() {
  const { can, user } = usePermissions();
  const manager = can(['admin.policies.manage', 'admin.templates.manage']);
  const isEmployee = !!user?.employee_id;
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const dq = useDebounced(q.trim());
  const list = usePolicies({ q: dq || undefined, category: category || undefined });

  const [viewing, setViewing] = useState<HrPolicy | null>(null);
  const [editing, setEditing] = useState<HrPolicy | 'new' | null>(null);
  const [deleting, setDeleting] = useState<HrPolicy | null>(null);
  const [acksFor, setAcksFor] = useState<HrPolicy | null>(null);

  const ack = useAcknowledgePolicy();
  const publish = useTogglePublish();
  const del = useDeletePolicy(() => setDeleting(null));

  // Keep the open drawer in sync with refreshed list data (e.g. after acknowledging).
  const viewed = viewing ? list.data?.find((p) => p.id === viewing.id) ?? viewing : null;

  return (
    <div className="min-w-0">
      <PageHeader
        title="Policies"
        subtitle={manager ? 'Publish company policies and track who has read and acknowledged them.' : 'Company policies that apply to you.'}
        actions={
          manager && (
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEditing('new')}>
              Add policy
            </Button>
          )
        }
      />

      <div className="mb-4 grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-center">
        <SearchInput value={q} onChange={setQ} placeholder="Search policies…" className="w-full sm:w-72" />
        <Select value={category} onChange={(e) => setCategory(e.target.value)} placeholder="All categories" options={CATEGORY_OPTIONS} className="w-full sm:w-56" aria-label="Category" />
      </div>

      {list.isLoading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-44" />
          ))}
        </div>
      ) : list.isError ? (
        <ErrorState message={apiErrorMessage(list.error)} onRetry={() => void list.refetch()} />
      ) : !list.data?.length ? (
        <Card>
          <EmptyState
            icon={ScrollText}
            title={dq || category ? 'No policies match your filters' : 'No policies yet'}
            description={manager && !dq && !category ? 'Add your first policy — for example a leave policy or code of conduct.' : undefined}
            action={
              manager && !dq && !category ? (
                <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEditing('new')}>
                  Add policy
                </Button>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {list.data.map((p) => (
            <PolicyCard
              key={p.id}
              p={p}
              manager={manager}
              isEmployee={isEmployee}
              onView={() => setViewing(p)}
              onEdit={() => setEditing(p)}
              onDelete={() => setDeleting(p)}
              onAcks={() => setAcksFor(p)}
              onAck={() => ack.mutate(p.id)}
              acking={ack.isPending && ack.variables === p.id}
              onTogglePublish={() => publish.mutate({ id: p.id, published: !p.published })}
              publishing={publish.isPending && publish.variables?.id === p.id}
            />
          ))}
        </div>
      )}

      <PolicyDrawer
        policy={viewed}
        onClose={() => setViewing(null)}
        canAck={isEmployee}
        onAck={(id) => ack.mutate(id)}
        acking={ack.isPending}
      />
      <PolicyFormModal open={editing !== null} policy={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      <AcksModal policy={acksFor} onClose={() => setAcksFor(null)} />
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && del.mutate(deleting.id)}
        title="Delete policy?"
        message={`"${deleting?.title ?? ''}" and its acknowledgement history will be removed.`}
        confirmLabel="Delete"
        tone="danger"
        loading={del.isPending}
      />
    </div>
  );
}

function PolicyCard({
  p,
  manager,
  isEmployee,
  onView,
  onEdit,
  onDelete,
  onAcks,
  onAck,
  acking,
  onTogglePublish,
  publishing,
}: {
  p: HrPolicy;
  manager: boolean;
  isEmployee: boolean;
  onView: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onAcks: () => void;
  onAck: () => void;
  acking: boolean;
  onTogglePublish: () => void;
  publishing: boolean;
}) {
  const total = p.employee_count ?? 0;
  const done = p.ack_count ?? 0;
  return (
    <Card className="flex min-w-0 flex-col">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <button type="button" onClick={onView} className="text-left text-sm font-semibold text-ink hover:text-brand-700 hover:underline">
            {p.title}
          </button>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <Badge tone="blue">{p.category}</Badge>
            {manager && <Badge tone={p.published ? 'green' : 'gray'}>{p.published ? 'Published' : 'Draft'}</Badge>}
            {p.file && (
              <Badge tone="gray" icon={<FileText className="h-3 w-3" aria-hidden />}>
                PDF
              </Badge>
            )}
          </div>
        </div>
        {manager && (
          <div className="flex shrink-0 items-center">
            <Button variant="ghost" size="icon" aria-label={`Edit ${p.title}`} onClick={onEdit}>
              <Pencil className="h-4 w-4" />
            </Button>
            <Button variant="ghost" size="icon" aria-label={`Delete ${p.title}`} onClick={onDelete} className="text-red-600 hover:bg-red-50">
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        )}
      </div>

      {p.description && <p className="mt-3 line-clamp-3 text-sm text-ink-soft">{p.description}</p>}

      <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
        <div>
          <dt className="text-ink-muted">Effective</dt>
          <dd className="text-ink">{p.effective_from ? formatDate(p.effective_from) : '—'}</dd>
        </div>
        <div>
          <dt className="text-ink-muted">Version</dt>
          <dd className="text-ink">{p.version ?? '—'}</dd>
        </div>
      </dl>

      {manager && p.requires_ack && (
        <div className="mt-3">
          <div className="mb-1 flex justify-between text-xs text-ink-muted">
            <span>Acknowledged</span>
            <span>
              {done} / {total}
            </span>
          </div>
          <ProgressBar value={done} max={Math.max(total, 1)} tone={total > 0 && done >= total ? 'green' : 'blue'} label={`Acknowledged ${done} of ${total}`} />
        </div>
      )}

      <div className="mt-auto flex flex-wrap items-center gap-2 pt-4">
        <Button size="sm" variant="outline" icon={<Eye className="h-3.5 w-3.5" />} onClick={onView}>
          View
        </Button>
        {isEmployee && p.requires_ack && p.published &&
          (p.acknowledged ? (
            <Badge tone="green" icon={<CheckCircle2 className="h-3.5 w-3.5" aria-hidden />}>
              Acknowledged
            </Badge>
          ) : (
            <Button size="sm" loading={acking} onClick={onAck}>
              Acknowledge
            </Button>
          ))}
        {manager && p.requires_ack && (
          <Button size="sm" variant="ghost" icon={<Users className="h-3.5 w-3.5" />} onClick={onAcks}>
            Acknowledgements
          </Button>
        )}
        {manager && (
          <Button size="sm" variant="ghost" loading={publishing} icon={p.published ? <EyeOff className="h-3.5 w-3.5" /> : <CheckCircle2 className="h-3.5 w-3.5" />} onClick={onTogglePublish}>
            {p.published ? 'Unpublish' : 'Publish'}
          </Button>
        )}
      </div>
    </Card>
  );
}

function PolicyDrawer({ policy, onClose, canAck, onAck, acking }: { policy: HrPolicy | null; onClose: () => void; canAck: boolean; onAck: (id: string) => void; acking: boolean }) {
  const [pdf, setPdf] = useState<{ id: string; url: string } | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [loadingPdf, setLoadingPdf] = useState(false);
  const id = policy?.id;
  const hasFile = !!policy?.file;

  useEffect(() => {
    if (!id || !hasFile) return;
    let url: string | null = null;
    let live = true;
    setPdf(null);
    setPdfError(null);
    setLoadingPdf(true);
    policiesApi
      .file(id)
      .then((blob) => {
        if (!live) return;
        url = URL.createObjectURL(blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' }));
        setPdf({ id, url });
      })
      .catch((e) => live && setPdfError(apiErrorMessage(e, 'Could not load the PDF.')))
      .finally(() => live && setLoadingPdf(false));
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, hasFile]);

  const p = policy;
  return (
    <Drawer
      open={!!p}
      onClose={onClose}
      width="xl"
      title={p?.title ?? ''}
      footer={
        p &&
        canAck &&
        p.requires_ack &&
        p.published &&
        (p.acknowledged ? (
          <Badge tone="green" icon={<CheckCircle2 className="h-3.5 w-3.5" aria-hidden />}>
            You acknowledged this policy
          </Badge>
        ) : (
          <Button loading={acking} onClick={() => onAck(p.id)} icon={<CheckCircle2 className="h-4 w-4" />}>
            I have read and acknowledge this policy
          </Button>
        ))
      }
    >
      {p && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
            <Badge tone="blue">{p.category}</Badge>
            {p.effective_from && <span>Effective {formatDate(p.effective_from)}</span>}
            {p.version != null && p.version !== '' && <span>· Version {p.version}</span>}
            {p.updated_at && <span>· Updated {formatDate(p.updated_at)}</span>}
          </div>
          {p.description && <p className="text-sm text-ink-soft">{p.description}</p>}
          {p.content && <div className="whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-4 text-sm leading-relaxed text-ink">{p.content}</div>}

          {p.file && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2">
                <span className="flex min-w-0 items-center gap-2 text-sm">
                  <FileText className="h-4 w-4 shrink-0 text-brand-600" aria-hidden />
                  <span className="truncate">{p.file.name}</span>
                  {p.file.size ? <span className="shrink-0 text-xs text-ink-muted">{Math.max(1, Math.round(p.file.size / 1024))} KB</span> : null}
                </span>
                {loadingPdf ? (
                  <Spinner className="h-4 w-4" />
                ) : pdf?.id === p.id ? (
                  <span className="flex gap-2">
                    <a href={pdf.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline">
                      <Eye className="h-3.5 w-3.5" /> Open
                    </a>
                    <a href={pdf.url} download={p.file.name} className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline">
                      <Download className="h-3.5 w-3.5" /> Download
                    </a>
                  </span>
                ) : null}
              </div>
              {pdfError && <Alert tone="red">{pdfError}</Alert>}
              {pdf?.id === p.id && <iframe title={p.file.name} src={pdf.url} className="hidden h-[65vh] w-full rounded-lg border border-slate-200 sm:block" />}
            </div>
          )}
          {!p.content && !p.file && !p.description && <p className="text-sm text-ink-muted">This policy has no content yet.</p>}
        </div>
      )}
    </Drawer>
  );
}

type FormState = Omit<HrPolicyInput, 'file_data' | 'file_name'>;

function PolicyFormModal({ open, policy, onClose }: { open: boolean; policy: HrPolicy | null; onClose: () => void }) {
  const blank: FormState = { title: '', category: 'HR', description: '', content: '', effective_from: '', version: '1.0', requires_ack: true, published: false };
  const [f, setF] = useState<FormState>(blank);
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const save = useSavePolicy(onClose);

  useEffect(() => {
    if (!open) return;
    setF(
      policy
        ? {
            title: policy.title,
            category: policy.category,
            description: policy.description ?? '',
            content: policy.content ?? '',
            effective_from: policy.effective_from?.slice(0, 10) ?? '',
            version: policy.version != null ? String(policy.version) : '',
            requires_ack: policy.requires_ack,
            published: policy.published,
          }
        : blank,
    );
    setFile(null);
    setErrors({});
    save.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, policy]);

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((x) => ({ ...x, [k]: v }));
  const serverErrors = ((save.error as { response?: { data?: { error?: { field_errors?: Record<string, string> } } } } | null)?.response?.data?.error?.field_errors) ?? {};
  const err = (k: string) => errors[k] ?? serverErrors[k];

  const submit = async () => {
    const e: Record<string, string> = {};
    if (!f.title.trim()) e.title = 'Title is required';
    if (!f.category) e.category = 'Category is required';
    if (!f.content?.trim() && !file && !policy?.file) e.content = 'Add the policy text or attach a PDF';
    if (file && file.size > 5 * 1024 * 1024) e.file = 'PDF must be 5 MB or smaller';
    setErrors(e);
    if (Object.keys(e).length) return;
    const body: HrPolicyInput = {
      ...f,
      title: f.title.trim(),
      description: f.description?.trim() || undefined,
      content: f.content?.trim() || undefined,
      effective_from: f.effective_from || undefined,
      version: f.version?.trim() || undefined,
    };
    if (file) {
      body.file_data = await readAsDataUrl(file);
      body.file_name = file.name;
    }
    save.mutate({ id: policy?.id, body });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={policy ? 'Edit policy' : 'Add policy'}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={() => void submit()}>
            {policy ? 'Save changes' : 'Add policy'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {save.isError && !Object.keys(serverErrors).length && <Alert tone="red">{apiErrorMessage(save.error)}</Alert>}
        <Field label="Title" required error={err('title')}>
          <Input value={f.title} onChange={(e) => set('title', e.target.value)} invalid={!!err('title')} maxLength={200} autoFocus />
        </Field>
        <FormGrid cols={3}>
          <Field label="Category" required error={err('category')}>
            <Select value={f.category} onChange={(e) => set('category', e.target.value)} options={CATEGORY_OPTIONS} />
          </Field>
          <Field label="Effective from" error={err('effective_from')}>
            <Input type="date" value={f.effective_from} onChange={(e) => set('effective_from', e.target.value)} />
          </Field>
          <Field label="Version" error={err('version')}>
            <Input value={f.version} onChange={(e) => set('version', e.target.value)} maxLength={20} placeholder="1.0" />
          </Field>
        </FormGrid>
        <Field label="Short description" error={err('description')}>
          <Textarea rows={2} value={f.description} onChange={(e) => set('description', e.target.value)} maxLength={500} />
        </Field>
        <Field label="Policy text" error={err('content')} hint="Plain text; line breaks are kept.">
          <Textarea rows={8} value={f.content} onChange={(e) => set('content', e.target.value)} invalid={!!err('content')} />
        </Field>
        <Field label="PDF document" error={err('file') ?? err('file_data')} hint={policy?.file && !file ? `Current file: ${policy.file.name}. Upload a new PDF to replace it.` : 'Optional · PDF up to 5 MB'}>
          <FileUpload value={file} onChange={setFile} accept=".pdf" maxMb={5} label="Click to upload the policy PDF" />
        </Field>
        <div className="flex flex-col gap-2 sm:flex-row sm:gap-6">
          <Checkbox checked={f.requires_ack} onChange={(e) => set('requires_ack', e.target.checked)} label="Employees must acknowledge" />
          <Checkbox checked={f.published} onChange={(e) => set('published', e.target.checked)} label="Published (visible to employees)" />
        </div>
      </div>
    </Modal>
  );
}

function AcksModal({ policy, onClose }: { policy: HrPolicy | null; onClose: () => void }) {
  const acks = usePolicyAcks(policy?.id);
  const [q, setQ] = useState('');
  useEffect(() => setQ(''), [policy?.id]);
  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (acks.data ?? []).filter((a) => !s || a.name.toLowerCase().includes(s) || (a.code ?? '').toLowerCase().includes(s));
  }, [acks.data, q]);

  return (
    <Modal
      open={!!policy}
      onClose={onClose}
      title="Acknowledgements"
      description={policy ? `${policy.title} · ${policy.ack_count ?? acks.data?.length ?? 0} of ${policy.employee_count ?? '—'} employees` : undefined}
      footer={<Button onClick={onClose}>Close</Button>}
    >
      <SearchInput value={q} onChange={setQ} placeholder="Search name or code…" className="mb-3" />
      {acks.isLoading ? (
        <div className="space-y-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-10" />
          ))}
        </div>
      ) : acks.isError ? (
        <ErrorState message={apiErrorMessage(acks.error)} onRetry={() => void acks.refetch()} />
      ) : !rows.length ? (
        <EmptyState title={q ? 'No matches' : 'No acknowledgements yet'} />
      ) : (
        <ul className="divide-y divide-slate-100">
          {rows.map((a) => (
            <li key={a.employee_id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
              <span className="min-w-0">
                <span className="font-medium text-ink">{a.name}</span>
                {a.code && <span className="ml-2 text-xs text-ink-muted">{a.code}</span>}
              </span>
              <span className="text-xs text-ink-muted">{formatDateTime(a.acknowledged_at)}</span>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
