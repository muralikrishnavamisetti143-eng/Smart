import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ArrowLeft, Megaphone, Pin, Plus, Users } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  ErrorState,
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
  type Tone,
} from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { toOptions, useDepartments, useFacilities } from '@/api/lookups';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { cn, formatDateTime, fromNow, titleCase } from '@/lib/utils';
import { announcementsApi, keys, useAnnouncement, useAnnouncements } from '../api';
import { ListSkeleton } from '../components/shared';
import type { Announcement } from '../types';

const CATEGORIES = ['general', 'clinical', 'hr', 'it', 'event', 'safety'] as const;
const CAT_TONE: Record<string, Tone> = { general: 'gray', clinical: 'teal', hr: 'purple', it: 'blue', event: 'green', safety: 'red' };
const catLabel = (c: string) => (c === 'hr' || c === 'it' ? c.toUpperCase() : titleCase(c));

function PriorityChip({ p }: { p: Announcement['priority'] }) {
  if (p === 'normal') return null;
  return <Badge tone={p === 'urgent' ? 'red' : 'amber'}>{p === 'urgent' ? 'Urgent' : 'Important'}</Badge>;
}

export function AnnouncementsPage() {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [postOpen, setPostOpen] = useState(false);
  const list = useAnnouncements({ q: q || undefined, category: category || undefined, page_size: 50 });

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        title="Announcements"
        subtitle="Hospital notices for your facility and department."
        actions={
          list.data?.can_manage ? (
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setPostOpen(true)}>
              Post announcement
            </Button>
          ) : undefined
        }
      />
      <FilterBar>
        <SearchInput value={q} onChange={setQ} placeholder="Search notices…" className="w-full sm:w-72" />
        <Select aria-label="Category" className="w-full sm:w-44" value={category} placeholder="All categories" onChange={(e) => setCategory(e.target.value)} options={CATEGORIES.map((c) => ({ value: c, label: catLabel(c) }))} />
      </FilterBar>

      {list.isLoading && <ListSkeleton rows={4} />}
      {list.isError && (
        <Card>
          <ErrorState message={apiErrorMessage(list.error)} onRetry={() => list.refetch()} />
        </Card>
      )}
      {list.data && list.data.items.length === 0 && (
        <Card>
          <EmptyState icon={Megaphone} title="No announcements" description={q || category ? 'Try clearing the filters.' : 'Hospital notices for you will appear here.'} />
        </Card>
      )}
      {list.data && list.data.items.length > 0 && (
        <ul className="space-y-3">
          {list.data.items.map((a) => (
            <li key={a.id}>
              <button
                onClick={() => navigate(`/announcements/${a.id}`)}
                className={cn(
                  'block w-full rounded-xl border bg-white p-4 text-left shadow-card transition hover:border-brand-300',
                  a.priority === 'urgent' ? 'border-red-200' : 'border-slate-200',
                )}
              >
                <div className="flex flex-wrap items-center gap-2">
                  {a.pinned && <Pin className="h-3.5 w-3.5 text-brand-600" aria-label="Pinned" />}
                  <Badge tone={CAT_TONE[a.category] ?? 'gray'}>{catLabel(a.category)}</Badge>
                  <PriorityChip p={a.priority} />
                  <span className="text-xs text-ink-muted">
                    {fromNow(a.published_at)} · {a.audience_label}
                  </span>
                </div>
                <p className="mt-2 font-semibold text-ink">{a.title}</p>
                <p className="mt-1 line-clamp-2 text-sm text-ink-muted">{a.body}</p>
              </button>
            </li>
          ))}
        </ul>
      )}
      <PostAnnouncementModal open={postOpen} onClose={() => setPostOpen(false)} />
    </div>
  );
}

export function AnnouncementDetailPage() {
  const { id } = useParams();
  const a = useAnnouncement(id);
  return (
    <div className="mx-auto max-w-3xl">
      <Link to="/announcements" className="mb-4 inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-ink">
        <ArrowLeft className="h-4 w-4" /> All announcements
      </Link>
      {a.isLoading && (
        <Card className="space-y-3">
          <Skeleton className="h-6 w-2/3" />
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-32 w-full" />
        </Card>
      )}
      {a.isError && (
        <Card>
          {apiErrorCode(a.error) === 'not_found' ? (
            <EmptyState icon={Megaphone} title="Announcement not available" description="It may have expired or is not addressed to you." />
          ) : (
            <ErrorState message={apiErrorMessage(a.error)} onRetry={() => a.refetch()} />
          )}
        </Card>
      )}
      {a.data && (
        <Card>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={CAT_TONE[a.data.category] ?? 'gray'}>{catLabel(a.data.category)}</Badge>
            <PriorityChip p={a.data.priority} />
            {a.data.pinned && (
              <Badge tone="blue" icon={<Pin className="h-3 w-3" />}>
                Pinned
              </Badge>
            )}
          </div>
          <h1 className="mt-3 text-xl font-semibold text-ink">{a.data.title}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
            <span>
              Posted by {a.data.author_name} · {formatDateTime(a.data.published_at)}
            </span>
            <span className="inline-flex items-center gap-1">
              <Users className="h-3.5 w-3.5" /> {a.data.audience_label}
            </span>
            {a.data.expires_at && <span>Until {formatDateTime(a.data.expires_at)}</span>}
          </p>
          <div className="mt-5 whitespace-pre-wrap text-sm leading-relaxed text-ink-soft">{a.data.body}</div>
        </Card>
      )}
    </div>
  );
}

const schema = z
  .object({
    title: z.string().trim().min(5, 'At least 5 characters').max(140),
    body: z.string().trim().min(10, 'At least 10 characters').max(5000),
    category: z.enum(CATEGORIES),
    priority: z.enum(['normal', 'important', 'urgent']),
    audience_type: z.enum(['all', 'facility', 'department']),
    facility_id: z.string().optional(),
    department_id: z.string().optional(),
    pinned: z.boolean(),
    expires_at: z.string().optional(),
  })
  .refine((v) => v.audience_type !== 'facility' || !!v.facility_id, { message: 'Choose a facility', path: ['facility_id'] })
  .refine((v) => v.audience_type !== 'department' || !!v.department_id, { message: 'Choose a department', path: ['department_id'] });
type FormValues = z.infer<typeof schema>;

function PostAnnouncementModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { user } = usePermissions();
  const facilities = useFacilities();
  const {
    register,
    handleSubmit,
    watch,
    reset,
    formState: { errors },
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { title: '', body: '', category: 'general', priority: 'normal', audience_type: user?.data_scope === 'facility' ? 'facility' : 'all', facility_id: user?.facility_id ?? '', department_id: '', pinned: false, expires_at: '' },
  });
  const audience = watch('audience_type');
  const facilityId = watch('facility_id');
  const departments = useDepartments(facilityId || undefined);

  const post = useApiMutation(
    (v: FormValues) =>
      announcementsApi.create({
        title: v.title,
        body: v.body,
        category: v.category,
        priority: v.priority,
        pinned: v.pinned,
        expires_at: v.expires_at || null,
        audience: { type: v.audience_type, facility_id: v.audience_type === 'all' ? null : v.facility_id || null, department_id: v.audience_type === 'department' ? v.department_id || null : null },
      }),
    {
      invalidate: [keys.announcements],
      success: 'Announcement published — the audience has been notified',
      onSuccess: () => {
        reset();
        onClose();
      },
    },
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Post announcement"
      size="lg"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="ann-form" loading={post.isPending}>
            Publish
          </Button>
        </>
      }
    >
      <form id="ann-form" className="space-y-4" onSubmit={handleSubmit((v) => post.mutate(v))} noValidate>
        <Field label="Title" required error={errors.title?.message}>
          <Input {...register('title')} invalid={!!errors.title} />
        </Field>
        <Field label="Message" required error={errors.body?.message}>
          <Textarea rows={6} {...register('body')} invalid={!!errors.body} />
        </Field>
        <FormGrid cols={3}>
          <Field label="Category">
            <Select {...register('category')} options={CATEGORIES.map((c) => ({ value: c, label: catLabel(c) }))} />
          </Field>
          <Field label="Priority">
            <Select
              {...register('priority')}
              options={[
                { value: 'normal', label: 'Normal' },
                { value: 'important', label: 'Important' },
                { value: 'urgent', label: 'Urgent' },
              ]}
            />
          </Field>
          <Field label="Show until (optional)">
            <Input type="date" {...register('expires_at')} />
          </Field>
        </FormGrid>
        <FormGrid cols={3}>
          <Field label="Audience" required>
            <Select
              {...register('audience_type')}
              options={[
                { value: 'all', label: 'Everyone (all facilities)', disabled: user?.data_scope === 'facility' },
                { value: 'facility', label: 'A facility' },
                { value: 'department', label: 'A department' },
              ]}
            />
          </Field>
          {audience !== 'all' && (
            <Field label="Facility" required error={errors.facility_id?.message}>
              <Select {...register('facility_id')} placeholder="Select…" options={toOptions(facilities.data)} invalid={!!errors.facility_id} />
            </Field>
          )}
          {audience === 'department' && (
            <Field label="Department" required error={errors.department_id?.message}>
              <Select {...register('department_id')} placeholder={departments.isLoading ? 'Loading…' : 'Select…'} options={toOptions(departments.data)} invalid={!!errors.department_id} />
            </Field>
          )}
        </FormGrid>
        <Checkbox {...register('pinned')} label="Pin to the top" />
        <Alert tone="blue">Everyone in the audience receives an in-app notification. Do not include patient information.</Alert>
      </form>
    </Modal>
  );
}
