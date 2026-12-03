import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Plane, Plus } from 'lucide-react';
import { Alert, Button, Card, DataTable, Drawer, EmptyState, Field, FilterBar, FormGrid, Input, Modal, PageHeader, SearchInput, Select, Tabs, Textarea, type Column } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { formatDate } from '@/lib/utils';
import { useCreateTravel, useMyTravel, useTravel, useTravelEstimate, useTravelQueue } from '../api';
import { EmployeeCell, Money, MoneyInput, PayStatus, PlaceholderNote, QueryState, TRAVEL_MODES, handleFormError, labelOf, moneyStr } from '../components/common';
import { TravelDetail } from '../components/TravelDetail';
import type { TravelRequest } from '../types';

const cols = (withEmployee: boolean): Column<TravelRequest>[] => [
  { key: 'no', header: 'Request', cell: (t) => <div><p className="font-medium text-ink">{t.travel_no}</p><p className="text-xs text-ink-muted">{labelOf(TRAVEL_MODES, t.mode)}</p></div> },
  ...(withEmployee ? [{ key: 'emp', header: 'Employee', cell: (t: TravelRequest) => <EmployeeCell employee={t.employee} /> }] : []),
  { key: 'route', header: 'Route & purpose', cell: (t) => <div className="max-w-xs"><p>{t.origin} → {t.destination}</p><p className="truncate text-xs text-ink-muted">{t.purpose}</p></div> },
  { key: 'dates', header: 'Dates', cell: (t) => `${formatDate(t.departure_at, 'DD MMM')} – ${formatDate(t.return_at)}` },
  { key: 'est', header: 'Estimated', align: 'right', cell: (t) => <Money value={t.estimated_cost} /> },
  { key: 'appr', header: 'Approved', align: 'right', cell: (t) => <Money value={t.approved_amount} /> },
  { key: 'act', header: 'Actual', align: 'right', cell: (t) => (t.expenses.length ? <Money value={t.actual_total} /> : '—') },
  { key: 'status', header: 'Status', cell: (t) => <PayStatus status={t.status} kind="travel" /> },
];

export function TravelQueue() {
  const { can } = usePermissions();
  const [sp, setSp] = useSearchParams();
  const queue = sp.get('queue') ?? (can('travel.settle') ? 'settlement' : 'approval');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const list = useTravelQueue({ queue, q: q || undefined, page, page_size: 20 });
  const one = useTravel(open);
  return (
    <div>
      <PageHeader title="Travel" subtitle="Approve official travel (shared approvals engine), then settle actual expenses. Estimated, approved and actual amounts are kept separate." />
      <Tabs
        className="mb-4"
        value={queue}
        onChange={(k) => {
          setSp({ queue: k });
          setPage(1);
        }}
        tabs={[
          { key: 'approval', label: 'Awaiting my approval', hidden: !can('approvals.decide') },
          { key: 'settlement', label: 'Settlement queue', hidden: !can('travel.settle') },
          { key: 'active', label: 'In progress', hidden: !can('travel.settle') },
          { key: 'settled', label: 'Settled', hidden: !can('travel.settle') },
          { key: 'all', label: 'All', hidden: !can('travel.settle') },
        ]}
      />
      <FilterBar>
        <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search request, employee, destination" className="w-72" />
      </FilterBar>
      <DataTable columns={cols(true)} rows={list.data?.items} rowKey={(t) => t.id} loading={list.isLoading} error={list.error ? apiErrorMessage(list.error) : null} onRetry={list.refetch} onRowClick={(t) => setOpen(t.id)} page={page} pageSize={20} total={list.data?.total} onPageChange={setPage} empty={<EmptyState icon={Plane} title="Nothing in this queue" />} />
      <Drawer open={!!open} onClose={() => setOpen(null)} width="xl" title={one.data ? `Travel ${one.data.travel_no}` : 'Travel'}>
        <QueryState isLoading={one.isLoading} error={one.error} onRetry={one.refetch}>
          {one.data && <TravelDetail trip={one.data} />}
        </QueryState>
      </Drawer>
    </div>
  );
}

export function MyTravel() {
  const q = useMyTravel();
  const nav = useNavigate();
  const [creating, setCreating] = useState(false);
  return (
    <div>
      <PageHeader
        title="My travel"
        subtitle="Request official travel, record actual expenses after the trip, and track settlement."
        actions={
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)}>
            New travel request
          </Button>
        }
      />
      <DataTable columns={cols(false)} rows={q.data} rowKey={(t) => t.id} loading={q.isLoading} error={q.error ? apiErrorMessage(q.error) : null} onRetry={q.refetch} onRowClick={(t) => nav(`/me/travel/${t.id}`)} empty={<EmptyState icon={Plane} title="No travel requests" action={<Button onClick={() => setCreating(true)}>New travel request</Button>} />} />
      {creating && <TravelFormModal onClose={() => setCreating(false)} onCreated={(id) => nav(`/me/travel/${id}`)} />}
    </div>
  );
}

export function MyTravelDetail() {
  const { id = '' } = useParams();
  const q = useTravel(id);
  return (
    <div>
      <PageHeader
        breadcrumbs={
          <Link to="/me/travel" className="hover:underline">
            My travel
          </Link>
        }
        title={q.data ? `${q.data.travel_no} · ${q.data.origin} → ${q.data.destination}` : 'Travel request'}
      />
      <QueryState isLoading={q.isLoading} error={q.error} onRetry={q.refetch}>
        {q.data && (
          <Card>
            <TravelDetail trip={q.data} />
          </Card>
        )}
      </QueryState>
    </div>
  );
}

const today = () => new Date().toISOString().slice(0, 10);
const schema = z
  .object({
    purpose: z.string().trim().min(5, 'Describe the purpose (min 5 characters)'),
    origin: z.string().trim().min(2, 'Origin is required'),
    destination: z.string().trim().min(2, 'Destination is required'),
    departure_at: z.string().min(1, 'Departure date is required').refine((d) => d >= today(), 'Cannot be in the past'),
    return_at: z.string().min(1, 'Return date is required'),
    mode: z.string().min(1, 'Choose a mode'),
    estimated_cost: moneyStr.refine((v) => Number(v) > 0, 'Must be more than zero'),
    cost_center: z.string().trim().min(2, 'Cost centre is required'),
  })
  .refine((v) => !v.return_at || !v.departure_at || v.return_at >= v.departure_at, { path: ['return_at'], message: 'Return must be on or after departure' })
  .refine((v) => v.origin.trim().toLowerCase() !== v.destination.trim().toLowerCase(), { path: ['destination'], message: 'Destination must differ from origin' });
type Form = z.infer<typeof schema>;

function TravelFormModal({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const { user } = usePermissions();
  const create = useCreateTravel();
  const { register, handleSubmit, formState, watch, setError } = useForm<Form>({
    resolver: zodResolver(schema),
    defaultValues: { origin: 'Bengaluru', mode: 'train', cost_center: (user?.department_id ?? '').replace('dep_', 'CC-').toUpperCase(), departure_at: '', return_at: '', estimated_cost: '', purpose: '', destination: '' },
  });
  const [dep, ret] = watch(['departure_at', 'return_at']);
  const est = useTravelEstimate(dep, ret);
  const e = formState.errors;
  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="New travel request"
      description="Your manager (or HR) approves; record actual expenses with receipts after the trip."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={create.isPending} onClick={handleSubmit((v) => create.mutate(v, { onSuccess: (t) => { onClose(); onCreated(t.id); }, onError: (err) => handleFormError(err, setError) }))}>
            Submit for approval
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Purpose" required error={e.purpose?.message}>
          <Textarea rows={2} {...register('purpose')} />
        </Field>
        <FormGrid>
          <Field label="Origin" required error={e.origin?.message}>
            <Input {...register('origin')} />
          </Field>
          <Field label="Destination" required error={e.destination?.message}>
            <Input {...register('destination')} />
          </Field>
          <Field label="Departure" required error={e.departure_at?.message}>
            <Input type="date" min={today()} {...register('departure_at')} />
          </Field>
          <Field label="Return" required error={e.return_at?.message}>
            <Input type="date" min={dep || today()} {...register('return_at')} />
          </Field>
          <Field label="Mode" required error={e.mode?.message}>
            <Select options={TRAVEL_MODES} {...register('mode')} />
          </Field>
          <Field label="Estimated cost (fares + lodging)" required error={e.estimated_cost?.message}>
            <MoneyInput {...register('estimated_cost')} />
          </Field>
          <Field label="Cost centre" required error={e.cost_center?.message}>
            <Input {...register('cost_center')} />
          </Field>
        </FormGrid>
        {est.data && (
          <Alert tone="blue" title="Allowance estimate">
            {est.data.rule_code ? (
              <span className="flex flex-wrap items-center gap-2">
                {est.data.days} day(s) × <Money value={est.data.per_diem} /> per diem = <Money value={est.data.per_diem_total} strong /> ({est.data.rule_code} v{est.data.rule_version}) <PlaceholderNote />
              </span>
            ) : (
              est.data.note
            )}
          </Alert>
        )}
        {est.error && <Alert tone="amber">{apiErrorMessage(est.error)}</Alert>}
      </div>
    </Modal>
  );
}
