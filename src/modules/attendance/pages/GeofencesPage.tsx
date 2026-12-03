import { useEffect, useMemo, useState } from 'react';
import { Circle as CircleIcon, Hexagon, MapPinned, Plus, Undo2, Trash2 } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, Checkbox, ConfirmDialog, EmptyState, ErrorState, Field, FilterBar, FormGrid, Input, PageHeader, Select, Skeleton, StatusBadge } from '@/components/ui';
import { toOptions, useFacilities } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { cn, formatDateTime } from '@/lib/utils';
import { useGeoFences, useSaveGeoFence } from '../api';
import { FenceMap, MapLegend, type DraftFence } from '../components/FenceMap';
import { EmployeeSelect } from '../components/shared';
import { fenceCenter } from '../geo';
import { orgToday } from '../time';
import type { GeoFence, GeoFencePayload, GeoFenceType, LatLng } from '../types';

type Draft = Omit<GeoFencePayload, 'polygon'> & { id?: string; polygon: [number, number][] };

const TYPE_LABEL: Record<GeoFenceType, string> = { facility: 'Facility', home: 'Home (WFH)', zone: 'Field zone' };

function toDraft(f: GeoFence): Draft {
  return {
    id: f.id,
    name: f.name,
    type: f.type,
    facility_id: f.facility_id,
    employee_id: f.employee_id ?? null,
    shape: f.shape,
    center: f.center,
    radius_m: f.radius_m,
    polygon: f.polygon ?? [],
    accuracy_threshold_m: f.accuracy_threshold_m,
    low_accuracy_action: f.low_accuracy_action,
    reject_mock_location: f.reject_mock_location,
    effective_from: f.effective_from,
    status: f.status,
  };
}

export default function GeofencesPage() {
  const [facility, setFacility] = useState('');
  const [type, setType] = useState('');
  const facilities = useFacilities();
  const fences = useGeoFences({ facility_id: facility, type });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState(false);
  const save = useSaveGeoFence((f) => {
    setConfirm(false);
    setDraft(toDraft(f));
  });

  useEffect(() => {
    // keep the draft in sync after the list refreshes
    if (draft?.id && fences.data && !fences.data.some((f) => f.id === draft.id)) setDraft(null);
  }, [fences.data, draft?.id]);

  const facilityCenter = (fid: string | null): LatLng => {
    const f = facilities.data?.find((x) => x.id === fid);
    return f?.geofence?.center ?? { lat: 12.9756, lng: 77.6066 };
  };

  const startNew = () => {
    const fid = facility || facilities.data?.[0]?.id || null;
    setErrors({});
    setDraft({ name: '', type: 'facility', facility_id: fid, employee_id: null, shape: 'circle', center: facilityCenter(fid), radius_m: 200, polygon: [], accuracy_threshold_m: 50, low_accuracy_action: 'flag', reject_mock_location: true, effective_from: orgToday(), status: 'active' });
  };

  const mapDraft: DraftFence | null = draft ? { shape: draft.shape, center: draft.center, radius_m: draft.radius_m, polygon: draft.polygon } : null;
  const onMapClick = (p: LatLng) => {
    if (!draft) return;
    if (draft.shape === 'circle') setDraft({ ...draft, center: p });
    else setDraft({ ...draft, polygon: [...draft.polygon, [p.lat, p.lng]] });
  };

  const validate = (d: Draft) => {
    const e: Record<string, string> = {};
    if (d.name.trim().length < 3) e.name = 'Enter a name (min 3 characters)';
    if (d.type === 'facility' && !d.facility_id) e.facility_id = 'Choose a facility';
    if (d.type === 'home' && !d.employee_id) e.employee_id = 'Choose the employee';
    if (d.shape === 'circle') {
      if (!d.center) e.center = 'Click the map to set the centre';
      if (!d.radius_m || d.radius_m < 20 || d.radius_m > 5000) e.radius_m = 'Radius must be 20–5000 m';
    } else if (d.polygon.length < 3) e.polygon = 'Click at least 3 points on the map';
    if (!(d.accuracy_threshold_m >= 5 && d.accuracy_threshold_m <= 500)) e.accuracy_threshold_m = '5–500 m';
    if (!d.effective_from) e.effective_from = 'Required';
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const submit = () => {
    if (!draft) return;
    const { id, ...rest } = draft;
    save.mutate({ id, data: { ...rest, name: rest.name.trim(), polygon: rest.shape === 'polygon' ? rest.polygon : null, center: rest.shape === 'circle' ? rest.center : null, radius_m: rest.shape === 'circle' ? rest.radius_m : null } });
  };

  const list = fences.data ?? [];
  const selectedId = draft?.id ?? null;
  const fitKey = useMemo(() => `${facility}|${type}|${selectedId ?? (draft ? 'new' : '')}|${list.length}`, [facility, type, selectedId, draft, list.length]);

  return (
    <div>
      <PageHeader
        title="Geo-fences"
        subtitle="Facility fences (circle or polygon, several per campus), WFH home fences and field zones. Changes are effective-dated and never alter past attendance."
        actions={
          <Button icon={<Plus className="h-4 w-4" />} onClick={startNew}>
            New geo-fence
          </Button>
        }
      />
      <FilterBar>
        <Select aria-label="Facility" value={facility} onChange={(e) => setFacility(e.target.value)} options={toOptions(facilities.data)} placeholder="All facilities" />
        <Select aria-label="Type" value={type} onChange={(e) => setType(e.target.value)} options={Object.entries(TYPE_LABEL).map(([value, label]) => ({ value, label }))} placeholder="All types" />
      </FilterBar>

      <div className="grid gap-4 xl:grid-cols-[340px_1fr]">
        <Card padded={false} className="max-h-[640px] overflow-y-auto">
          {fences.isLoading ? (
            <div className="space-y-2 p-4">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-14 w-full" />
              ))}
            </div>
          ) : fences.isError ? (
            <ErrorState message={apiErrorMessage(fences.error)} onRetry={() => fences.refetch()} />
          ) : list.length === 0 ? (
            <EmptyState icon={MapPinned} title="No geo-fences" description="Create a fence for each facility so mobile and web punches can be validated." action={<Button onClick={startNew}>New geo-fence</Button>} />
          ) : (
            <ul className="divide-y divide-slate-100">
              {list.map((f) => (
                <li key={f.id}>
                  <button
                    onClick={() => { setErrors({}); setDraft(toDraft(f)); }}
                    className={cn('flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-slate-50', selectedId === f.id && 'bg-brand-50/60')}
                    aria-current={selectedId === f.id}
                  >
                    {f.shape === 'circle' ? <CircleIcon className="mt-0.5 h-4 w-4 text-brand-600" aria-hidden /> : <Hexagon className="mt-0.5 h-4 w-4 text-teal-600" aria-hidden />}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-ink">{f.name}</p>
                      <p className="truncate text-xs text-ink-muted">
                        {TYPE_LABEL[f.type]} · {f.type === 'home' ? f.employee?.name : f.facility_name ?? '—'} · {f.shape === 'circle' ? `${f.radius_m} m radius` : `${f.polygon?.length ?? 0}-point polygon`}
                      </p>
                      <p className="text-xs text-ink-muted">Accuracy ≤ {f.accuracy_threshold_m} m · mock {f.reject_mock_location ? 'rejected' : 'allowed'}</p>
                    </div>
                    <StatusBadge status={f.status} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="space-y-4">
          <Card padded={false} className="p-3">
            <FenceMap fences={list} draft={mapDraft} selectedId={selectedId} onSelect={(id) => { const f = list.find((x) => x.id === id); if (f) { setErrors({}); setDraft(toDraft(f)); } }} onMapClick={draft ? onMapClick : undefined} height={440} fitKey={fitKey} />
            <MapLegend />
            {draft && <p className="mt-1 text-xs text-ink-muted">{draft.shape === 'circle' ? 'Click the map to move the centre.' : 'Click the map to add polygon points in order.'}</p>}
          </Card>

          {draft && (
            <Card>
              <CardHeader
                title={draft.id ? `Edit: ${draft.name || 'geo-fence'}` : 'New geo-fence'}
                subtitle={draft.id ? `Last updated ${formatDateTime(list.find((f) => f.id === draft.id)?.updated_at)}` : 'Set the shape on the map, then save.'}
                actions={
                  <div className="flex rounded-lg border border-slate-200 p-0.5">
                    {(['circle', 'polygon'] as const).map((s) => (
                      <button
                        key={s}
                        onClick={() =>
                          setDraft({
                            ...draft,
                            shape: s,
                            center: s === 'circle' ? draft.center ?? (draft.polygon.length ? fenceCenter({ shape: 'polygon', center: null, polygon: draft.polygon }) : facilityCenter(draft.facility_id)) : draft.center,
                            radius_m: s === 'circle' ? draft.radius_m ?? 200 : draft.radius_m,
                          })
                        }
                        className={cn('rounded-md px-3 py-1 text-xs font-medium', draft.shape === s ? 'bg-brand-600 text-white' : 'text-ink-soft hover:bg-slate-100')}
                        aria-pressed={draft.shape === s}
                      >
                        {s === 'circle' ? 'Circle' : 'Polygon'}
                      </button>
                    ))}
                  </div>
                }
              />
              <FormGrid cols={3}>
                <Field label="Name" required error={errors.name} htmlFor="gf-name">
                  <Input id="gf-name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} invalid={!!errors.name} />
                </Field>
                <Field label="Type" required htmlFor="gf-type">
                  <Select id="gf-type" value={draft.type} disabled={!!draft.id} onChange={(e) => setDraft({ ...draft, type: e.target.value as GeoFenceType })} options={Object.entries(TYPE_LABEL).map(([value, label]) => ({ value, label }))} />
                </Field>
                {draft.type === 'home' ? (
                  <Field label="Employee" required error={errors.employee_id} htmlFor="gf-emp">
                    <EmployeeSelect id="gf-emp" value={draft.employee_id ?? ''} onChange={(v) => setDraft({ ...draft, employee_id: v || null })} invalid={!!errors.employee_id} />
                  </Field>
                ) : (
                  <Field label="Facility" required={draft.type === 'facility'} error={errors.facility_id} htmlFor="gf-fac">
                    <Select id="gf-fac" value={draft.facility_id ?? ''} onChange={(e) => setDraft({ ...draft, facility_id: e.target.value || null })} options={toOptions(facilities.data)} placeholder="Select facility" invalid={!!errors.facility_id} />
                  </Field>
                )}
              </FormGrid>

              {draft.shape === 'circle' ? (
                <FormGrid cols={3} className="mt-4">
                  <Field label="Centre latitude" error={errors.center} htmlFor="gf-lat">
                    <Input id="gf-lat" type="number" step="0.000001" value={draft.center?.lat ?? ''} onChange={(e) => setDraft({ ...draft, center: { lat: Number(e.target.value), lng: draft.center?.lng ?? 0 } })} />
                  </Field>
                  <Field label="Centre longitude" htmlFor="gf-lng">
                    <Input id="gf-lng" type="number" step="0.000001" value={draft.center?.lng ?? ''} onChange={(e) => setDraft({ ...draft, center: { lat: draft.center?.lat ?? 0, lng: Number(e.target.value) } })} />
                  </Field>
                  <Field label={`Radius: ${draft.radius_m ?? 0} m`} required error={errors.radius_m} htmlFor="gf-rad">
                    <div className="flex items-center gap-2">
                      <input id="gf-rad" type="range" min={20} max={1500} step={10} value={draft.radius_m ?? 100} onChange={(e) => setDraft({ ...draft, radius_m: Number(e.target.value) })} className="flex-1 accent-brand-600" aria-label="Radius in metres" />
                      <Input type="number" min={20} max={5000} className="w-24" value={draft.radius_m ?? ''} onChange={(e) => setDraft({ ...draft, radius_m: Number(e.target.value) })} aria-label="Radius value" />
                    </div>
                  </Field>
                </FormGrid>
              ) : (
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <Badge tone={draft.polygon.length >= 3 ? 'green' : 'amber'}>{draft.polygon.length} point(s)</Badge>
                  <Button size="sm" variant="outline" icon={<Undo2 className="h-3.5 w-3.5" />} disabled={!draft.polygon.length} onClick={() => setDraft({ ...draft, polygon: draft.polygon.slice(0, -1) })}>
                    Undo last point
                  </Button>
                  <Button size="sm" variant="outline" icon={<Trash2 className="h-3.5 w-3.5" />} disabled={!draft.polygon.length} onClick={() => setDraft({ ...draft, polygon: [] })}>
                    Clear
                  </Button>
                  {errors.polygon && <span className="text-xs text-red-600">{errors.polygon}</span>}
                </div>
              )}

              <h4 className="mb-2 mt-5 text-xs font-semibold uppercase tracking-wide text-ink-muted">Anti-spoof & accuracy</h4>
              <FormGrid cols={4}>
                <Field label="GPS accuracy threshold (m)" required error={errors.accuracy_threshold_m} htmlFor="gf-acc" hint="Punches with worse accuracy are flagged or rejected.">
                  <Input id="gf-acc" type="number" min={5} max={500} value={draft.accuracy_threshold_m} onChange={(e) => setDraft({ ...draft, accuracy_threshold_m: Number(e.target.value) })} invalid={!!errors.accuracy_threshold_m} />
                </Field>
                <Field label="When accuracy is too low" htmlFor="gf-la">
                  <Select id="gf-la" value={draft.low_accuracy_action} onChange={(e) => setDraft({ ...draft, low_accuracy_action: e.target.value as 'flag' | 'reject' })} options={[{ value: 'flag', label: 'Flag for approval' }, { value: 'reject', label: 'Reject' }]} />
                </Field>
                <Field label="Effective from" required error={errors.effective_from} htmlFor="gf-eff">
                  <Input id="gf-eff" type="date" value={draft.effective_from} onChange={(e) => setDraft({ ...draft, effective_from: e.target.value })} />
                </Field>
                <Field label="Status" htmlFor="gf-st">
                  <Select id="gf-st" value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value as 'active' | 'inactive' })} options={[{ value: 'active', label: 'Active' }, { value: 'inactive', label: 'Inactive' }]} />
                </Field>
              </FormGrid>
              <Checkbox className="mt-3" checked={draft.reject_mock_location} onChange={(e) => setDraft({ ...draft, reject_mock_location: e.target.checked })} label="Reject punches when a mock-location app / spoofed GPS is detected (logged; repeated attempts alert HR)" />

              {draft.type === 'home' && <Alert tone="amber" className="mt-4">Home locations are personal data — visible only to geo-fence administrators and never shown on manager views.</Alert>}

              <div className="mt-5 flex justify-end gap-2">
                <Button variant="outline" onClick={() => setDraft(null)}>
                  Close
                </Button>
                <Button onClick={() => validate(draft) && setConfirm(true)} loading={save.isPending}>
                  {draft.id ? 'Save changes' : 'Create geo-fence'}
                </Button>
              </div>
            </Card>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        loading={save.isPending}
        title={draft?.id ? 'Save geo-fence changes?' : 'Create geo-fence?'}
        message={`Punches from ${draft?.effective_from ?? ''} onward will be validated against this fence. Past attendance is not changed. The change is audited.`}
        confirmLabel="Save"
        onConfirm={submit}
      />
    </div>
  );
}
