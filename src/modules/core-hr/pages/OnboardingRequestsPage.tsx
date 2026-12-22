import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { Ban, Check, Copy, Eye, Mail, MoreVertical, Send } from 'lucide-react';
import { useDepartments, useDesignations, useFacilities, toOptions } from '@/api/lookups';
import { Alert, Badge, Button, ConfirmDialog, DataTable, Field, FormGrid, Input, Modal, PageHeader, SearchInput, Select, Textarea, type Column } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { cn, formatDate, titleCase } from '@/lib/utils';
import {
  GENDER_OPTIONS,
  ONB_STATUS_LABEL,
  ONB_STATUS_TONE,
  ONBOARDING_STATUSES,
  copyText,
  inviteLink,
  useCancelOnboarding,
  useCreateOnboardingRequest,
  useOnboardingRequests,
  useResendOnboarding,
  type OnboardingCreate,
  type OnboardingRequest,
  type OnboardingStatus,
} from '../onboardingApi';

const PAGE_SIZE = 20;

function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export default function OnboardingRequestsPage() {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<OnboardingStatus | ''>('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [cancelling, setCancelling] = useState<OnboardingRequest | null>(null);
  const dq = useDebounced(q.trim());

  useEffect(() => setPage(1), [dq, status]);

  const list = useOnboardingRequests({ q: dq || undefined, status: status || undefined, page, page_size: PAGE_SIZE });
  const resend = useResendOnboarding();
  const cancel = useCancelOnboarding(() => setCancelling(null));
  const counts = list.data?.counts;

  const columns: Column<OnboardingRequest>[] = [
    {
      key: 'name',
      header: 'Employee Name',
      cell: (r) => (
        <Link to={`/hr/onboarding/${r.id}`} className="font-medium text-brand-700 hover:underline">
          {r.name || [r.first_name, r.last_name].filter(Boolean).join(' ')}
        </Link>
      ),
    },
    { key: 'email', header: 'Email', cell: (r) => <span className="break-all">{r.email}</span> },
    { key: 'dob', header: 'Date of Birth', cell: (r) => (r.dob ? formatDate(r.dob) : '—'), className: 'whitespace-nowrap' },
    { key: 'gender', header: 'Gender', cell: (r) => (r.gender ? titleCase(r.gender) : '—') },
    { key: 'title', header: 'Title', cell: (r) => r.job_title || '—' },
    { key: 'loc', header: 'Work Location', cell: (r) => r.work_location || '—' },
    { key: 'status', header: 'Status', cell: (r) => <Badge tone={ONB_STATUS_TONE[r.status] ?? 'gray'}>{ONB_STATUS_LABEL[r.status] ?? titleCase(r.status)}</Badge> },
    {
      key: 'action',
      header: 'Action',
      align: 'right',
      cell: (r) => {
        const open = r.status === 'pending' || r.status === 'submitted';
        const link = inviteLink(r);
        return (
          <RowMenu
            label={`Actions for ${r.name}`}
            items={[
              { label: 'View', icon: Eye, to: `/hr/onboarding/${r.id}` },
              { label: 'Copy link', icon: Copy, onClick: () => link && void copyText(link), disabled: !link || !open },
              { label: 'Resend', icon: Send, onClick: () => resend.mutate(r.id), disabled: r.status !== 'pending' },
              { label: 'Cancel', icon: Ban, onClick: () => setCancelling(r), disabled: !open, danger: true },
            ]}
          />
        );
      },
    },
  ];

  return (
    <div className="min-w-0">
      <PageHeader
        title="On Boarding"
        subtitle="Invite new joiners to fill in their own details, then approve them into the employee directory."
        actions={
          <Button icon={<Mail className="h-4 w-4" />} onClick={() => setCreating(true)}>
            Employee Onboarding Request
          </Button>
        }
      />

      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Filter by status">
        <StatusChip label="All" active={status === ''} onClick={() => setStatus('')} count={counts ? Object.values(counts).reduce((a, b) => a + (b ?? 0), 0) : undefined} />
        {ONBOARDING_STATUSES.map((s) => (
          <StatusChip key={s} label={ONB_STATUS_LABEL[s]} tone={ONB_STATUS_TONE[s]} active={status === s} count={counts?.[s]} onClick={() => setStatus(status === s ? '' : s)} />
        ))}
      </div>

      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-ink">Employee Onboarding History</h2>
        <SearchInput value={q} onChange={setQ} placeholder="Search name or email…" className="w-full sm:w-72" />
      </div>

      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(r) => r.id}
        loading={list.isLoading}
        error={list.isError ? apiErrorMessage(list.error) : null}
        onRetry={() => void list.refetch()}
        page={page}
        pageSize={PAGE_SIZE}
        total={list.data?.total}
        onPageChange={setPage}
        dense
      />

      <CreateRequestModal open={creating} onClose={() => setCreating(false)} />

      <ConfirmDialog
        open={!!cancelling}
        onClose={() => setCancelling(null)}
        onConfirm={() => cancelling && cancel.mutate(cancelling.id)}
        title="Cancel onboarding request?"
        message={`The invite link sent to ${cancelling?.email ?? ''} will stop working.`}
        confirmLabel="Cancel request"
        tone="danger"
        loading={cancel.isPending}
      />
    </div>
  );
}

const CHIP_TONES: Record<string, string> = {
  amber: 'bg-amber-500',
  blue: 'bg-blue-500',
  green: 'bg-emerald-500',
  red: 'bg-red-500',
  gray: 'bg-slate-400',
};

function StatusChip({ label, count, active, onClick, tone }: { label: string; count?: number; active: boolean; onClick: () => void; tone?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition',
        active ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-slate-200 bg-white text-ink-soft hover:bg-slate-50',
      )}
    >
      {tone && <span className={cn('h-2 w-2 rounded-full', CHIP_TONES[tone])} aria-hidden />}
      {label}
      {count !== undefined && <span className="rounded-full bg-slate-100 px-1.5 text-[11px] text-ink">{count}</span>}
    </button>
  );
}

/* ---- row action menu (fixed-position so the table's scroll box never clips it) ---- */

export interface MenuItem {
  label: string;
  icon: typeof Copy;
  onClick?: () => void;
  to?: string;
  disabled?: boolean;
  danger?: boolean;
}

export function RowMenu({ items, label }: { items: MenuItem[]; label: string }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const r = btn.current.getBoundingClientRect();
    const w = 176;
    const h = items.length * 36 + 8;
    const top = r.bottom + h + 8 > window.innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4;
    setPos({ top, left: Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)) });
  }, [open, items.length]);

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (menu.current?.contains(e.target as Node) || btn.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);

  return (
    <>
      <Button ref={btn} variant="ghost" size="icon" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}>
        <MoreVertical className="h-4 w-4" />
      </Button>
      {open &&
        pos &&
        createPortal(
          <div ref={menu} role="menu" className="fixed z-50 w-44 rounded-lg border border-slate-200 bg-white py-1 text-left shadow-lg" style={{ top: pos.top, left: pos.left }}>
            {items.map((it) => {
              const cls = cn(
                'flex w-full items-center gap-2 px-3 py-2 text-sm',
                it.disabled ? 'cursor-not-allowed text-slate-300' : it.danger ? 'text-red-600 hover:bg-red-50' : 'text-ink hover:bg-slate-50',
              );
              const Icon = it.icon;
              return it.to && !it.disabled ? (
                <Link key={it.label} to={it.to} role="menuitem" className={cls} onClick={() => setOpen(false)}>
                  <Icon className="h-4 w-4" aria-hidden /> {it.label}
                </Link>
              ) : (
                <button
                  key={it.label}
                  type="button"
                  role="menuitem"
                  disabled={it.disabled}
                  className={cls}
                  onClick={() => {
                    setOpen(false);
                    it.onClick?.();
                  }}
                >
                  <Icon className="h-4 w-4" aria-hidden /> {it.label}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}

/* ---- create request ---- */

const EMPTY: OnboardingCreate = { first_name: '', last_name: '', email: '', dob: '', gender: '', job_title: '', facility_id: '', department_id: '', doj: '', message: '' };

function CreateRequestModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [f, setF] = useState<OnboardingCreate>(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [created, setCreated] = useState<OnboardingRequest | null>(null);
  const facilities = useFacilities();
  const departments = useDepartments(f.facility_id || undefined);
  const designations = useDesignations();
  const create = useCreateOnboardingRequest((r) => setCreated(r));

  useEffect(() => {
    if (open) {
      setF(EMPTY);
      setErrors({});
      setCreated(null);
      create.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const set = <K extends keyof OnboardingCreate>(k: K, v: OnboardingCreate[K]) => setF((x) => ({ ...x, [k]: v }));
  const serverErrors = ((create.error as { response?: { data?: { error?: { field_errors?: Record<string, string> } } } } | null)?.response?.data?.error?.field_errors) ?? {};
  const err = (k: string) => errors[k] ?? serverErrors[k];

  const submit = () => {
    const e: Record<string, string> = {};
    if (!f.first_name.trim()) e.first_name = 'First name is required';
    if (!f.email.trim()) e.email = 'Email is required';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) e.email = 'Enter a valid email address';
    setErrors(e);
    if (Object.keys(e).length) return;
    // Pick a designation whose name matches the typed job title, so approval can pre-fill it.
    const match = designations.data?.find((d) => d.name.toLowerCase() === (f.job_title ?? '').trim().toLowerCase());
    create.mutate({ ...f, first_name: f.first_name.trim(), email: f.email.trim(), designation_id: match?.id });
  };

  const link = created ? inviteLink(created) : null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={created ? 'Invite sent' : 'Employee Onboarding Request'}
      description={created ? undefined : 'The joiner receives an email with a secure link to fill in their details (valid for 14 days).'}
      footer={
        created ? (
          <Button onClick={onClose}>Done</Button>
        ) : (
          <>
            <Button variant="outline" onClick={onClose} disabled={create.isPending}>
              Cancel
            </Button>
            <Button icon={<Send className="h-4 w-4" />} loading={create.isPending} onClick={submit}>
              Send request
            </Button>
          </>
        )
      }
    >
      {created ? (
        <div className="space-y-4">
          <Alert tone="green" title={`Request created for ${created.name || created.first_name}`}>
            An invitation email has been queued to <strong className="break-all">{created.email}</strong>. You can also share the link below directly.
          </Alert>
          {link ? (
            <Field label="Invite link">
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input readOnly value={link} onFocus={(e) => e.currentTarget.select()} className="w-full min-w-0 flex-1" />
                <Button variant="outline" icon={<Copy className="h-4 w-4" />} onClick={() => void copyText(link)}>
                  Copy
                </Button>
              </div>
            </Field>
          ) : (
            <p className="text-sm text-ink-muted">The link is available from the request's action menu.</p>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <FormGrid>
            <Field label="First Name" required error={err('first_name')}>
              <Input value={f.first_name} onChange={(e) => set('first_name', e.target.value)} invalid={!!err('first_name')} autoFocus />
            </Field>
            <Field label="Last Name" error={err('last_name')}>
              <Input value={f.last_name} onChange={(e) => set('last_name', e.target.value)} />
            </Field>
            <Field label="Email" required error={err('email')}>
              <Input type="email" value={f.email} onChange={(e) => set('email', e.target.value)} invalid={!!err('email')} />
            </Field>
            <Field label="Date of Birth" error={err('dob')}>
              <Input type="date" value={f.dob} onChange={(e) => set('dob', e.target.value)} max={new Date().toISOString().slice(0, 10)} />
            </Field>
            <Field label="Gender" error={err('gender')}>
              <Select value={f.gender} onChange={(e) => set('gender', e.target.value)} placeholder="Select" options={GENDER_OPTIONS} />
            </Field>
            <Field label="Job Title" htmlFor="onb-job-title" error={err('job_title')}>
              <Input id="onb-job-title" value={f.job_title} onChange={(e) => set('job_title', e.target.value)} list="onb-designations" placeholder="e.g. Staff Nurse" />
              <datalist id="onb-designations">
                {designations.data?.map((d) => <option key={d.id} value={d.name} />)}
              </datalist>
            </Field>
            <Field label="Work Location" error={err('facility_id')}>
              <Select
                value={f.facility_id}
                onChange={(e) => setF((x) => ({ ...x, facility_id: e.target.value, department_id: '' }))}
                placeholder="Select"
                options={toOptions(facilities.data)}
              />
            </Field>
            <Field label="Department" error={err('department_id')}>
              <Select value={f.department_id} onChange={(e) => set('department_id', e.target.value)} placeholder="Select" options={toOptions(departments.data)} />
            </Field>
            <Field label="Date of joining" error={err('doj')}>
              <Input type="date" value={f.doj} onChange={(e) => set('doj', e.target.value)} />
            </Field>
          </FormGrid>
          <Field label="Message" hint="Included in the invitation email." error={err('message')}>
            <Textarea rows={3} value={f.message} onChange={(e) => set('message', e.target.value)} maxLength={1000} />
          </Field>
          {create.isError && !Object.keys(serverErrors).length && <Alert tone="red">{apiErrorMessage(create.error)}</Alert>}
          <p className="flex items-center gap-1.5 text-xs text-ink-muted">
            <Check className="h-3.5 w-3.5" aria-hidden /> Bank and ID numbers are collected from the joiner directly and stored masked.
          </p>
        </div>
      )}
    </Modal>
  );
}
