import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { ArrowLeft, Eye, Megaphone, Pencil, Plus, Trash2, Users } from 'lucide-react';
import {
  Alert,
  Button,
  Checkbox,
  ConfirmDialog,
  DataTable,
  DescriptionList,
  EmptyState,
  Field,
  FilterBar,
  FormGrid,
  Input,
  Modal,
  PageHeader,
  SearchInput,
  Select,
  Skeleton,
  Textarea,
  type Column,
} from '@/components/ui';
import { useDepartments } from '@/api/lookups';
import { http, apiErrorMessage } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { cn, formatDate, formatDateTime } from '@/lib/utils';
import { adminAnnouncementsApi, keys, useAdminAnnouncement, useAdminAnnouncements, useAnnouncementMeta } from '../api';
import {
  AnnouncementPriorityBadge,
  AnnouncementStatusBadge,
  CATEGORIES,
  CATEGORY_LABELS,
  CategoryBadge,
  PRIORITY_LABELS,
  STATUS_LABELS,
} from '../components/AnnouncementBadges';
import type { AdminAnnouncement, AdminAnnouncementInput, AnnouncementStatus } from '../types';

const PAGE_SIZES = [10, 25, 50, 100];
const LIVE: AnnouncementStatus[] = ['published', 'scheduled'];

/** Administration → Announcements: list, search, publish toggle, view / edit / delete. */
export default function AnnouncementsAdminPage() {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [category, setCategory] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [editing, setEditing] = useState<AdminAnnouncement | 'new' | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<AdminAnnouncement | null>(null);

  useEffect(() => setPage(1), [q, status, category, pageSize]);
  const list = useAdminAnnouncements({ q: q || undefined, status: status || undefined, category: category || undefined, page, page_size: pageSize });
  const meta = useAnnouncementMeta();
  const categoryOptions = (meta.data?.categories ?? CATEGORIES.map((k) => ({ key: k, label: CATEGORY_LABELS[k] }))).map((c) => ({ value: c.key, label: c.label }));

  const toggle = useApiMutation((a: AdminAnnouncement) => (LIVE.includes(a.status) ? adminAnnouncementsApi.unpublish(a.id) : adminAnnouncementsApi.publish(a.id)), {
    invalidate: [keys.announcements],
    success: (a) => (a.status === 'unpublished' ? 'Announcement unpublished' : a.status === 'scheduled' ? 'Announcement scheduled' : 'Announcement published'),
  });
  const remove = useApiMutation((a: AdminAnnouncement) => adminAnnouncementsApi.remove(a.id), {
    invalidate: [keys.announcements],
    success: 'Announcement deleted',
    onSuccess: () => setDeleting(null),
  });

  const columns: Column<AdminAnnouncement>[] = [
    { key: 'sno', header: 'S.No', className: 'w-14', cell: (a) => (page - 1) * pageSize + (list.data?.items.indexOf(a) ?? 0) + 1 },
    { key: 'title', header: 'Title', cell: (a) => <span className="font-medium text-ink">{a.title}</span> },
    { key: 'department', header: 'Department', cell: (a) => <span className="line-clamp-2 max-w-[220px]">{a.audience_label}</span> },
    { key: 'category', header: 'Category', cell: (a) => <CategoryBadge category={a.category} /> },
    { key: 'priority', header: 'Priority', cell: (a) => <AnnouncementPriorityBadge priority={a.priority} /> },
    { key: 'publish', header: 'Publish date', cell: (a) => <span className="whitespace-nowrap">{formatDate(a.published_at ?? a.publish_at)}</span> },
    { key: 'status', header: 'Status', cell: (a) => <AnnouncementStatusBadge status={a.status} expired={a.expired} /> },
    {
      key: 'toggle',
      header: 'Publish',
      align: 'center',
      cell: (a) => (
        <Switch
          on={LIVE.includes(a.status)}
          disabled={a.status === 'archived' || (toggle.isPending && toggle.variables?.id === a.id)}
          label={LIVE.includes(a.status) ? `Unpublish ${a.title}` : `Publish ${a.title}`}
          onChange={() => toggle.mutate(a)}
        />
      ),
    },
    {
      key: 'actions',
      header: 'Action',
      align: 'right',
      cell: (a) => (
        <div className="flex justify-end gap-1">
          <Button variant="ghost" size="icon" aria-label={`View ${a.title}`} title="View" onClick={() => setViewing(a.id)}>
            <Eye className="h-4 w-4" />
          </Button>
          <Button variant="ghost" size="icon" aria-label={`Edit ${a.title}`} title="Edit" disabled={a.status === 'archived'} onClick={() => setEditing(a)}>
            <Pencil className="h-4 w-4" />
          </Button>
          <Button variant="ghost" size="icon" aria-label={`Delete ${a.title}`} title="Delete" className="text-red-600 hover:bg-red-50" onClick={() => setDeleting(a)}>
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div>
      <button
        type="button"
        onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/'))}
        className="mb-3 inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-ink"
      >
        <ArrowLeft className="h-4 w-4" /> Back
      </button>
      <PageHeader
        title="Announcements"
        subtitle="Create, schedule and publish notices for all departments or selected ones."
        actions={
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEditing('new')}>
            New Announcement
          </Button>
        }
      />
      <FilterBar>
        <SearchInput value={q} onChange={setQ} placeholder="Search title or message…" className="w-full sm:w-72" />
        <Select
          aria-label="Status"
          className="w-full sm:w-40"
          value={status}
          placeholder="All statuses"
          onChange={(e) => setStatus(e.target.value)}
          options={(Object.keys(STATUS_LABELS) as AnnouncementStatus[]).map((s) => ({ value: s, label: STATUS_LABELS[s] }))}
        />
        <Select aria-label="Category" className="w-full sm:w-44" value={category} placeholder="All categories" onChange={(e) => setCategory(e.target.value)} options={categoryOptions} />
        <Select
          aria-label="Items per page"
          className="w-full sm:w-32 sm:ml-auto"
          value={String(pageSize)}
          onChange={(e) => setPageSize(Number(e.target.value))}
          options={PAGE_SIZES.map((n) => ({ value: String(n), label: `${n} Items` }))}
        />
      </FilterBar>

      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(a) => a.id}
        loading={list.isLoading}
        error={list.isError ? apiErrorMessage(list.error) : null}
        onRetry={() => list.refetch()}
        page={page}
        pageSize={pageSize}
        total={list.data?.total}
        onPageChange={setPage}
        empty={
          <EmptyState
            icon={Megaphone}
            title="No announcements"
            description={q || status || category ? 'Try clearing the filters.' : 'Create the first announcement for your staff.'}
            action={
              !q && !status && !category ? (
                <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEditing('new')}>
                  New Announcement
                </Button>
              ) : undefined
            }
          />
        }
      />

      {editing && <AnnouncementFormModal key={editing === 'new' ? 'new' : editing.id} item={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      <ViewModal id={viewing} onClose={() => setViewing(null)} onEdit={(a) => { setViewing(null); setEditing(a); }} />
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && remove.mutate(deleting)}
        title="Delete announcement?"
        message={deleting ? `"${deleting.title}" will be removed from the list and from every employee's feed.` : undefined}
        confirmLabel="Delete"
        tone="danger"
        loading={remove.isPending}
      />
    </div>
  );
}

function Switch({ on, onChange, disabled, label }: { on: boolean; onChange: () => void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={on ? 'Published — click to unpublish' : 'Click to publish'}
      disabled={disabled}
      onClick={onChange}
      className={cn(
        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:opacity-50',
        on ? 'bg-brand-600' : 'bg-slate-300',
      )}
    >
      <span className={cn('inline-block h-4 w-4 transform rounded-full bg-white shadow transition', on ? 'translate-x-4' : 'translate-x-0.5')} />
    </button>
  );
}

/* ---------------------------------------------------------------- view */
function ViewModal({ id, onClose, onEdit }: { id: string | null; onClose: () => void; onEdit: (a: AdminAnnouncement) => void }) {
  const a = useAdminAnnouncement(id ?? undefined);
  const receipts = useQuery({
    queryKey: [...keys.announcements, 'receipts', id],
    queryFn: async () => (await http.get<{ audience_count: number; read_count: number; pending_count: number }>(`/announcements/${id}/receipts`)).data,
    enabled: !!id && !!a.data && a.data.status !== 'draft',
  });
  const d = a.data;
  return (
    <Modal
      open={!!id}
      onClose={onClose}
      title={d?.title ?? 'Announcement'}
      size="lg"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          {d && d.status !== 'archived' && (
            <Button icon={<Pencil className="h-4 w-4" />} onClick={() => onEdit(d)}>
              Edit
            </Button>
          )}
        </>
      }
    >
      {a.isLoading && (
        <div className="space-y-3">
          <Skeleton className="h-5 w-1/2" />
          <Skeleton className="h-24 w-full" />
        </div>
      )}
      {a.isError && <Alert tone="red">{apiErrorMessage(a.error)}</Alert>}
      {d && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <AnnouncementStatusBadge status={d.status} expired={d.expired} />
            <CategoryBadge category={d.category} />
            <AnnouncementPriorityBadge priority={d.priority} />
          </div>
          <DescriptionList
            items={[
              { label: 'Department', value: d.audience_label },
              { label: 'Posted by', value: d.author_name ?? '—' },
              { label: d.status === 'scheduled' ? 'Scheduled for' : 'Publish date', value: formatDateTime(d.published_at ?? d.publish_at) },
              { label: 'Expires', value: d.expires_at ? formatDateTime(d.expires_at) : 'No expiry' },
              { label: 'Acknowledgement', value: d.require_ack ? 'Required' : 'Not required' },
              {
                label: 'Read by',
                hidden: !receipts.data,
                value: receipts.data ? (
                  <span className="inline-flex items-center gap-1">
                    <Users className="h-3.5 w-3.5" /> {receipts.data.read_count} of {receipts.data.audience_count}
                  </span>
                ) : null,
              },
            ]}
          />
          <div className="whitespace-pre-wrap rounded-lg border border-slate-100 bg-slate-50 p-4 text-sm leading-relaxed text-ink-soft">{d.body}</div>
        </div>
      )}
    </Modal>
  );
}

/* ---------------------------------------------------------------- create / edit */
const schema = z
  .object({
    title: z.string().trim().min(3, 'At least 3 characters').max(200),
    audience_mode: z.enum(['all', 'departments', 'keep']),
    department_ids: z.array(z.string()),
    category: z.enum(CATEGORIES),
    priority: z.enum(['high', 'medium', 'low']),
    when: z.enum(['now', 'schedule', 'draft']),
    publish_at: z.string().optional(),
    expires_on: z.string().optional(),
    body: z.string().trim().min(1, 'Enter the message').max(20000),
    require_ack: z.boolean(),
    pinned: z.boolean(),
  })
  .refine((v) => v.audience_mode !== 'departments' || v.department_ids.length > 0, { message: 'Choose at least one department', path: ['department_ids'] })
  .refine((v) => v.when !== 'schedule' || (!!v.publish_at && new Date(v.publish_at).getTime() > Date.now()), { message: 'Choose a future date and time', path: ['publish_at'] })
  .refine(
    (v) => {
      if (!v.expires_on) return true;
      const start = v.when === 'schedule' && v.publish_at ? new Date(v.publish_at).getTime() : Date.now();
      return endOfDay(v.expires_on).getTime() > start;
    },
    { message: 'Expiry must be after the publish date', path: ['expires_on'] },
  );
type FormValues = z.infer<typeof schema>;

const endOfDay = (d: string) => new Date(`${d}T23:59:59`);
const pad = (n: number) => String(n).padStart(2, '0');
/** ISO → value for <input type="datetime-local"> / <input type="date"> in the browser's time zone. */
const toLocalInput = (iso?: string | null, dateOnly = false) => {
  if (!iso) return '';
  const d = new Date(iso);
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return dateOnly ? date : `${date}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function defaults(item: AdminAnnouncement | null): FormValues {
  if (!item) {
    return { title: '', audience_mode: 'all', department_ids: [], category: 'general', priority: 'medium', when: 'now', publish_at: '', expires_on: '', body: '', require_ack: false, pinned: false };
  }
  const future = !!item.publish_at && new Date(item.publish_at).getTime() > Date.now();
  return {
    title: item.title,
    audience_mode: item.audience.type === 'all' ? 'all' : item.audience.type === 'department' ? 'departments' : 'keep',
    department_ids: item.audience.type === 'department' ? item.audience.ids : [],
    category: item.category,
    priority: item.priority,
    when: item.status === 'published' ? 'now' : item.status === 'scheduled' || future ? 'schedule' : 'draft',
    publish_at: future ? toLocalInput(item.publish_at) : '',
    expires_on: toLocalInput(item.expires_at, true),
    body: item.body,
    require_ack: item.require_ack,
    pinned: item.pinned,
  };
}

function AnnouncementFormModal({ item, onClose }: { item: AdminAnnouncement | null; onClose: () => void }) {
  const departments = useDepartments();
  const meta = useAnnouncementMeta();
  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors },
  } = useForm<FormValues>({ resolver: zodResolver(schema), defaultValues: defaults(item) });
  const mode = watch('audience_mode');
  const when = watch('when');
  const selected = watch('department_ids');
  const [deptQ, setDeptQ] = useState('');
  const deptRows = useMemo(() => (departments.data ?? []).filter((d) => !deptQ || d.name.toLowerCase().includes(deptQ.toLowerCase())), [departments.data, deptQ]);

  const save = useApiMutation(
    async (v: FormValues) => {
      const audience: AdminAnnouncementInput['audience'] | undefined =
        v.audience_mode === 'keep' ? undefined : v.audience_mode === 'all' ? { type: 'all', ids: [] } : { type: 'department', ids: v.department_ids };
      const publishAt = v.when === 'schedule' && v.publish_at ? new Date(v.publish_at).toISOString() : null;
      const fields = {
        title: v.title,
        body: v.body,
        category: v.category,
        priority: v.priority,
        require_ack: v.require_ack,
        pinned: v.pinned,
        expires_at: v.expires_on ? endOfDay(v.expires_on).toISOString() : null,
      };
      let a: AdminAnnouncement;
      if (!item) {
        a = await adminAnnouncementsApi.create({ ...fields, audience: audience ?? { type: 'all', ids: [] }, publish_at: publishAt });
      } else {
        const wasLive = LIVE.includes(item.status);
        // "Publish now" on something already published keeps its original publish date.
        const publish_at = v.when === 'schedule' ? publishAt : v.when === 'now' && item.status === 'published' ? undefined : null;
        a = await adminAnnouncementsApi.update(item.id, { ...fields, ...(audience ? { audience } : {}), ...(publish_at !== undefined ? { publish_at } : {}), version: item.version });
        if (v.when === 'draft' && wasLive) return adminAnnouncementsApi.unpublish(item.id);
      }
      if (v.when !== 'draft' && a.status !== 'published' && !(v.when === 'schedule' && a.status === 'scheduled')) a = await adminAnnouncementsApi.publish(a.id);
      return a;
    },
    {
      invalidate: [keys.announcements],
      success: (a) =>
        a.status === 'published' ? 'Announcement published' : a.status === 'scheduled' ? `Announcement scheduled for ${formatDateTime(a.publish_at)}` : 'Announcement saved (not published)',
      onSuccess: onClose,
    },
  );

  const toggleDept = (id: string) =>
    setValue('department_ids', selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id], { shouldValidate: true });

  return (
    <Modal
      open
      onClose={onClose}
      title={item ? 'Edit Announcement' : 'New Announcement'}
      size="lg"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="ann-admin-form" loading={save.isPending}>
            {when === 'draft' ? 'Save' : when === 'schedule' ? 'Schedule' : item?.status === 'published' ? 'Save' : 'Publish'}
          </Button>
        </>
      }
    >
      <form id="ann-admin-form" className="space-y-4" onSubmit={handleSubmit((v) => save.mutate(v))} noValidate>
        <Field label="Title" required error={errors.title?.message}>
          <Input {...register('title')} invalid={!!errors.title} placeholder="e.g. Annual day celebration" />
        </Field>

        <Field label="Department" required error={errors.department_ids?.message}>
          <Select
            {...register('audience_mode')}
            options={[
              { value: 'all', label: 'All Departments' },
              { value: 'departments', label: 'Selected departments' },
              ...(item && item.audience.type === 'facility' ? [{ value: 'keep', label: `Keep current audience (${item.audience_label})` }] : []),
            ]}
          />
        </Field>
        {mode === 'departments' && (
          <div className="rounded-lg border border-slate-200 p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <SearchInput value={deptQ} onChange={setDeptQ} placeholder="Find a department…" className="w-full sm:w-64" />
              <span className="text-xs text-ink-muted">{selected.length} selected</span>
            </div>
            {departments.isLoading ? (
              <Skeleton className="h-24 w-full" />
            ) : (
              <div className="grid max-h-44 grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2">
                {deptRows.map((d) => (
                  <Checkbox key={d.id} label={d.name} checked={selected.includes(d.id)} onChange={() => toggleDept(d.id)} />
                ))}
                {deptRows.length === 0 && <p className="text-sm text-ink-muted">No departments found.</p>}
              </div>
            )}
          </div>
        )}

        <FormGrid cols={2}>
          <Field label="Category" required error={errors.category?.message}>
            <Select
              {...register('category')}
              options={(meta.data?.categories ?? CATEGORIES.map((k) => ({ key: k, label: CATEGORY_LABELS[k] }))).map((c) => ({ value: c.key, label: c.label }))}
            />
          </Field>
          <Field label="Priority" required error={errors.priority?.message}>
            <Select {...register('priority')} options={(['high', 'medium', 'low'] as const).map((p) => ({ value: p, label: PRIORITY_LABELS[p] }))} />
          </Field>
        </FormGrid>

        <FormGrid cols={3}>
          <Field label="Publish">
            <Select
              {...register('when')}
              options={[
                { value: 'now', label: item?.status === 'published' ? 'Published (keep live)' : 'Publish now' },
                { value: 'schedule', label: 'Schedule for later' },
                { value: 'draft', label: item && LIVE.includes(item.status) ? 'Unpublish (keep as draft)' : 'Save as draft' },
              ]}
            />
          </Field>
          {when === 'schedule' && (
            <Field label="Publish date & time" required error={errors.publish_at?.message}>
              <Input type="datetime-local" {...register('publish_at')} invalid={!!errors.publish_at} />
            </Field>
          )}
          <Field label="Expiry date" hint="Optional — hidden from the feed after this day" error={errors.expires_on?.message}>
            <Input type="date" {...register('expires_on')} invalid={!!errors.expires_on} />
          </Field>
        </FormGrid>

        <Field label="Message" required error={errors.body?.message}>
          <Textarea rows={7} {...register('body')} invalid={!!errors.body} />
        </Field>

        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <Checkbox {...register('require_ack')} label="Require acknowledgement" />
          <Checkbox {...register('pinned')} label="Pin to the top of the feed" />
        </div>
        {item?.status === 'published' && <Alert tone="amber">This announcement is live — changes are visible to employees immediately.</Alert>}
        {!item && <Alert tone="blue">Employees in the selected departments get an in-app notification when it is published.</Alert>}
      </form>
    </Modal>
  );
}

