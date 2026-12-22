import { useState } from 'react';
import { Crosshair, Plus, Undo2, X } from 'lucide-react';
import { Alert, Badge, Button, ConfirmDialog, DataTable, EmptyState, Field, FormGrid, Input, Modal, PageHeader, Select, Tabs, Textarea, type Column } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { formatDateTime } from '@/lib/utils';
import { FenceMap } from '../components/FenceMap';
import { fmtBizDate } from '../time';
import { KIND_LABEL, KIND_TONE, useCancelGeoRequest, useCreateGeoRequest, useMyGeoRequests, type GeoRequest, type GeoRequestKind } from '../geoRequestsApi';
import { DateChips, RequestStatus } from './GeoApprovalsPage';

const MAX_DATES = 31;
const GPS_BACKDATE_DAYS = 7;

const isoDay = (offset = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function rangeDates(from: string, to: string): string[] {
  const out: string[] = [];
  const d = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (d <= end && out.length <= MAX_DATES) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

export default function MyGeoRequestsPage() {
  const [status, setStatus] = useState('all');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [cancelling, setCancelling] = useState<GeoRequest | null>(null);
  const list = useMyGeoRequests({ status, page });
  const cancel = useCancelGeoRequest();
  const counts = list.data?.counts;

  const columns: Column<GeoRequest>[] = [
    {
      key: 'kind',
      header: 'Request',
      cell: (r) => (
        <div className="min-w-[12rem]">
          <Badge tone={KIND_TONE[r.kind]}>
            {r.kind_label} · {r.dates.length} day{r.dates.length === 1 ? '' : 's'}
          </Badge>
          <DateChips r={r} max={8} />
        </div>
      ),
    },
    {
      key: 'loc',
      header: 'Location',
      cell: (r) =>
        r.kind === 'location_change' ? (
          <span className="text-xs">
            {r.requested_location}
            {r.radius_m != null && ` · ${r.radius_m} m`}
          </span>
        ) : (
          '—'
        ),
    },
    { key: 'reason', header: 'Reason', cell: (r) => <span className="line-clamp-2 max-w-[16rem] text-xs" title={r.reason}>{r.reason}</span> },
    { key: 'at', header: 'Requested at', cell: (r) => <span className="whitespace-nowrap text-xs">{formatDateTime(r.created_at)}</span> },
    {
      key: 'status',
      header: 'Status',
      cell: (r) => (
        <div>
          <RequestStatus r={r} />
          {r.remarks && <p className="mt-1 max-w-[14rem] text-xs text-ink-muted">“{r.remarks}”{r.decided_by_name ? ` — ${r.decided_by_name}` : ''}</p>}
        </div>
      ),
    },
    {
      key: 'action',
      header: '',
      cell: (r) =>
        r.can_cancel ? (
          <Button size="sm" variant="ghost" icon={<Undo2 className="h-3.5 w-3.5" />} onClick={() => setCancelling(r)}>
            Withdraw
          </Button>
        ) : null,
    },
  ];

  return (
    <div>
      <PageHeader
        title="My geo requests"
        subtitle="Ask your manager to work from home, punch from another location, or excuse a day your phone's GPS failed."
        actions={
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)}>
            New request
          </Button>
        }
      />
      <Tabs
        className="mb-4"
        value={status}
        onChange={(k) => {
          setStatus(k);
          setPage(1);
        }}
        tabs={[
          { key: 'all', label: 'All', count: counts?.total },
          { key: 'pending', label: 'Pending', count: counts?.pending },
          { key: 'approved', label: 'Approved', count: counts?.approved },
          { key: 'rejected', label: 'Rejected', count: counts?.rejected },
          { key: 'expired', label: 'Expired', count: counts?.expired },
          { key: 'cancelled', label: 'Withdrawn', count: counts?.cancelled },
        ]}
      />
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(r) => r.id}
        loading={list.isLoading}
        error={list.isError ? apiErrorMessage(list.error) : null}
        onRetry={() => list.refetch()}
        page={page}
        pageSize={list.data?.page_size}
        total={list.data?.total}
        onPageChange={setPage}
        empty={<EmptyState title="No requests" description="Raise a request when you need to work away from your usual location." action={<Button size="sm" onClick={() => setCreating(true)}>New request</Button>} />}
      />
      <NewRequestModal open={creating} onClose={() => setCreating(false)} />
      <ConfirmDialog
        open={!!cancelling}
        onClose={() => setCancelling(null)}
        loading={cancel.isPending}
        title="Withdraw this request?"
        message="Pending dates and approved dates that have not started yet are withdrawn. Past approved dates stay as they are."
        confirmLabel="Withdraw"
        tone="danger"
        onConfirm={() => cancelling && cancel.mutate(cancelling.id, { onSuccess: () => setCancelling(null) })}
      />
    </div>
  );
}

function NewRequestModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [kind, setKind] = useState<GeoRequestKind>('wfh');
  const [dates, setDates] = useState<string[]>([]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [label, setLabel] = useState('');
  const [lat, setLat] = useState('');
  const [lng, setLng] = useState('');
  const [radius, setRadius] = useState('200');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);

  const reset = () => {
    setKind('wfh');
    setDates([]);
    setFrom('');
    setTo('');
    setLabel('');
    setLat('');
    setLng('');
    setRadius('200');
    setReason('');
    setError(null);
  };
  const close = () => {
    reset();
    onClose();
  };
  const create = useCreateGeoRequest(close);

  const minDate = kind === 'gps_issue' ? isoDay(-GPS_BACKDATE_DAYS) : isoDay(0);
  const maxDate = kind === 'gps_issue' ? isoDay(0) : undefined;

  const addDates = () => {
    if (!from) return;
    const add = rangeDates(from, to && to >= from ? to : from);
    const next = Array.from(new Set([...dates, ...add])).sort();
    if (next.length > MAX_DATES) {
      setError(`At most ${MAX_DATES} dates per request`);
      return;
    }
    setDates(next);
    setFrom('');
    setTo('');
    setError(null);
  };

  const locateMe = () => {
    if (!navigator.geolocation) {
      setError('Location is not available in this browser');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLat(pos.coords.latitude.toFixed(6));
        setLng(pos.coords.longitude.toFixed(6));
        setLocating(false);
        setError(null);
      },
      (err) => {
        setLocating(false);
        setError(err.code === err.PERMISSION_DENIED ? 'Location permission was denied — enter the coordinates manually.' : 'Could not read your location — enter the coordinates manually.');
      },
      { enableHighAccuracy: true, timeout: 15000 },
    );
  };

  const submit = () => {
    if (!dates.length) return setError('Add at least one date');
    if (reason.trim().length < 3) return setError('Enter a reason (at least 3 characters)');
    let location = null;
    if (kind === 'location_change') {
      const la = Number(lat);
      const ln = Number(lng);
      const r = Number(radius);
      if (label.trim().length < 2) return setError('Enter a name for the location');
      if (!lat || !lng || Number.isNaN(la) || Number.isNaN(ln) || Math.abs(la) > 90 || Math.abs(ln) > 180) return setError('Enter a valid latitude and longitude');
      if (!Number.isInteger(r) || r < 25 || r > 1000) return setError('Radius must be between 25 and 1000 metres');
      location = { label: label.trim(), lat: la, lng: ln, radius_m: r };
    }
    setError(null);
    create.mutate({ kind, dates, reason: reason.trim(), location });
  };

  const la = Number(lat);
  const ln = Number(lng);
  const hasPoint = kind === 'location_change' && lat !== '' && lng !== '' && !Number.isNaN(la) && !Number.isNaN(ln) && Math.abs(la) <= 90 && Math.abs(ln) <= 180;

  return (
    <Modal
      open={open}
      onClose={close}
      size="lg"
      title="New geo request"
      description="Your reporting manager is notified and decides each date."
      footer={
        <>
          <Button variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button loading={create.isPending} onClick={submit}>
            Submit request
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Request type" required>
          <Select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as GeoRequestKind);
              setDates([]);
            }}
            options={(Object.keys(KIND_LABEL) as GeoRequestKind[]).map((k) => ({ value: k, label: KIND_LABEL[k] }))}
          />
        </Field>
        {kind === 'gps_issue' && <Alert tone="blue">For a day your phone could not get a GPS fix. You can report up to {GPS_BACKDATE_DAYS} days back.</Alert>}

        <div>
          <p className="mb-1.5 text-xs font-medium text-ink-soft">
            Dates<span className="ml-0.5 text-red-500">*</span>
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <Field label="From" className="w-40">
              <Input type="date" value={from} min={minDate} max={maxDate} onChange={(e) => setFrom(e.target.value)} />
            </Field>
            <Field label="To (optional)" className="w-40">
              <Input type="date" value={to} min={from || minDate} max={maxDate} onChange={(e) => setTo(e.target.value)} />
            </Field>
            <Button variant="secondary" disabled={!from} onClick={addDates}>
              Add
            </Button>
          </div>
          {dates.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {dates.map((d) => (
                <span key={d} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs text-ink">
                  {fmtBizDate(d, 'ddd, DD MMM')}
                  <button type="button" aria-label={`Remove ${d}`} className="text-ink-muted hover:text-red-600" onClick={() => setDates(dates.filter((x) => x !== d))}>
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
              <span className="self-center text-xs text-ink-muted">
                {dates.length} day{dates.length === 1 ? '' : 's'}
              </span>
            </div>
          )}
        </div>

        {kind === 'location_change' && (
          <div className="space-y-3 rounded-lg border border-slate-200 p-3">
            <Field label="Location name" required>
              <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Hoskote health camp" />
            </Field>
            <FormGrid cols={3}>
              <Field label="Latitude" required>
                <Input inputMode="decimal" value={lat} onChange={(e) => setLat(e.target.value)} placeholder="12.971600" />
              </Field>
              <Field label="Longitude" required>
                <Input inputMode="decimal" value={lng} onChange={(e) => setLng(e.target.value)} placeholder="77.594600" />
              </Field>
              <Field label="Radius (m)" required hint="25 – 1000 m">
                <Input type="number" min={25} max={1000} value={radius} onChange={(e) => setRadius(e.target.value)} />
              </Field>
            </FormGrid>
            <Button variant="outline" size="sm" icon={<Crosshair className="h-3.5 w-3.5" />} loading={locating} onClick={locateMe}>
              Use my current location
            </Button>
            <FenceMap
              height={220}
              draft={hasPoint ? { shape: 'circle', center: { lat: la, lng: ln }, radius_m: Number(radius) || 100, polygon: [] } : null}
              onMapClick={(p) => {
                setLat(String(p.lat));
                setLng(String(p.lng));
              }}
              fitKey={hasPoint ? `${la},${ln}` : 'none'}
            />
            <p className="text-xs text-ink-muted">Tip: click the map to set the centre.</p>
          </div>
        )}

        <Field label="Reason" required>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} placeholder="Why do you need this?" />
        </Field>
        {error && <Alert tone="red">{error}</Alert>}
      </div>
    </Modal>
  );
}
