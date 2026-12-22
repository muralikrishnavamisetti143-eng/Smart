import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Briefcase, Building2, Check, Globe2, Home, Lock, MapPinned, Pencil, Plus, Truck } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, Checkbox, DescriptionList, ErrorState, Field, FormGrid, Input, Modal, PageHeader, Select, Skeleton, Stepper, Textarea } from '@/components/ui';
import { toOptions, useFacilities } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { cn } from '@/lib/utils';
import { useGeoFences, useSaveGeoFence } from '../api';
import { FenceMap } from '../components/FenceMap';
import { orgToday } from '../time';
import type { GeoFence, LatLng } from '../types';
import { DEFAULT_CONFIG, MODE_INFO, useGeoPolicy, useSaveGeoPolicy, type GeoPolicyConfig, type GeoPolicyMode, type PunchRule } from '../geoPoliciesApi';
import { VersionLabel } from './GeoPoliciesPage';

const STEPS = ['Basic Info', 'Select Mode', 'Configure', 'Review'];
const MODES: { mode: GeoPolicyMode; icon: LucideIcon }[] = [
  { mode: 'office', icon: Building2 },
  { mode: 'work_from_home', icon: Home },
  { mode: 'hybrid', icon: Briefcase },
  { mode: 'anywhere', icon: Globe2 },
  { mode: 'field', icon: Truck },
];
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const RULE_OPTIONS = [
  { value: 'inside_only', label: 'Only inside an enabled location' },
  { value: 'anywhere', label: 'Anywhere (location is recorded)' },
];
const DEVICE_OPTIONS = [
  { value: 'both', label: 'Mobile app and web' },
  { value: 'mobile', label: 'Mobile app only' },
  { value: 'web', label: 'Web only' },
];

interface Form {
  name: string;
  description: string;
  effective_from: string;
  mode: GeoPolicyMode | null;
  config: GeoPolicyConfig;
}

const usesLocations = (m: GeoPolicyMode | null) => m === 'office' || m === 'hybrid' || m === 'field' || m === 'anywhere';
const usesHome = (m: GeoPolicyMode | null) => m === 'work_from_home' || m === 'hybrid';

export default function GeoPolicyWizard() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const existing = useGeoPolicy(id);
  const [step, setStep] = useState(0);
  const [form, setForm] = useState<Form>({ name: '', description: '', effective_from: orgToday(), mode: null, config: DEFAULT_CONFIG });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loaded, setLoaded] = useState(!id);
  const save = useSaveGeoPolicy(() => navigate('/attendance/geo-policies'));

  useEffect(() => {
    const p = existing.data;
    if (!p || loaded) return;
    const v = p.draft ?? p.current;
    setForm({ name: p.name, description: p.description ?? '', effective_from: v?.effective_from ?? orgToday(), mode: p.mode, config: { ...DEFAULT_CONFIG, ...(v?.config ?? {}) } });
    setLoaded(true);
  }, [existing.data, loaded]);

  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const setCfg = (patch: Partial<GeoPolicyConfig>) => setForm((f) => ({ ...f, config: { ...f.config, ...patch } }));

  const validate = (upTo: number) => {
    const e: Record<string, string> = {};
    if (upTo >= 0) {
      if (form.name.trim().length < 3) e.name = 'Enter a policy name (min 3 characters)';
      if (!form.effective_from) e.effective_from = 'Required';
    }
    if (upTo >= 1 && !form.mode) e.mode = 'Choose a mode';
    if (upTo >= 2) {
      const c = form.config;
      if ((form.mode === 'office' || form.mode === 'field' || form.mode === 'hybrid') && !c.location_ids.length) e.locations = 'Enable at least one location';
      if (form.mode === 'hybrid' && !(c.hybrid?.office_days.length)) e.office_days = 'Choose at least one office day';
      if (c.auto_punch_out.enabled && !(c.auto_punch_out.outside_minutes >= 5 && c.auto_punch_out.outside_minutes <= 240)) e.outside_minutes = '5–240 minutes';
      if (!(c.gps_accuracy_m >= 5 && c.gps_accuracy_m <= 2000)) e.gps = '5–2000 m';
      if (usesHome(form.mode) && !(c.home_radius_m >= 20 && c.home_radius_m <= 5000)) e.home_radius = '20–5000 m';
    }
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const next = () => validate(step) && setStep((s) => Math.min(STEPS.length - 1, s + 1));

  const submit = (publish: boolean) => {
    if (!validate(2) || !form.mode) return;
    const config: GeoPolicyConfig = {
      ...form.config,
      hybrid: form.mode === 'hybrid' ? form.config.hybrid ?? { office_days: [0, 1, 2, 3, 4] } : null,
      ...(form.mode === 'anywhere' ? { punch_in_rule: 'anywhere' as PunchRule, punch_out_rule: 'anywhere' as PunchRule } : {}),
    };
    save.mutate({ id, publish, data: { name: form.name.trim(), description: form.description.trim() || null, mode: form.mode, effective_from: form.effective_from, config } });
  };

  if (id && existing.isLoading) return <Skeleton className="h-96 w-full" />;
  if (id && existing.isError) return <ErrorState message={apiErrorMessage(existing.error)} onRetry={() => existing.refetch()} />;

  return (
    <div>
      <PageHeader
        title={id ? `Edit ${existing.data?.name ?? 'geo policy'}` : 'Create Geo Policy'}
        subtitle={id && existing.data ? <VersionLabel p={existing.data} /> : 'Define where employees may punch in and out.'}
        actions={
          <Link to="/attendance/geo-policies">
            <Button variant="outline" icon={<ArrowLeft className="h-4 w-4" />}>
              Back to policies
            </Button>
          </Link>
        }
      />
      <Card className="mb-4">
        <Stepper steps={STEPS} current={step} onStepClick={(i) => setStep(i)} />
      </Card>

      <Card className="mb-4">
        {step === 0 && <BasicInfo form={form} set={set} errors={errors} />}
        {step === 1 && <ModeStep form={form} set={set} locked={!!id} error={errors.mode} />}
        {step === 2 && <Configure form={form} setCfg={setCfg} errors={errors} />}
        {step === 3 && <Review form={form} />}

        <div className="mt-6 flex flex-wrap justify-between gap-2 border-t border-slate-100 pt-4">
          <Button variant="outline" disabled={step === 0} onClick={() => setStep((s) => s - 1)}>
            Previous
          </Button>
          {step < 3 ? (
            <Button onClick={next}>Next</Button>
          ) : (
            <div className="flex gap-2">
              <Button variant="outline" loading={save.isPending} onClick={() => submit(false)}>
                Save as Draft
              </Button>
              <Button loading={save.isPending} onClick={() => submit(true)}>
                {id ? 'Update & Publish' : 'Publish'}
              </Button>
            </div>
          )}
        </div>
      </Card>

      <PolicySummary form={form} />
    </div>
  );
}

function BasicInfo({ form, set, errors }: { form: Form; set: (p: Partial<Form>) => void; errors: Record<string, string> }) {
  return (
    <>
      <CardHeader title="Basic Info" subtitle="Name the policy and choose when it takes effect." />
      <FormGrid cols={2}>
        <Field label="Policy name" required error={errors.name} htmlFor="gp-name">
          <Input id="gp-name" value={form.name} maxLength={120} onChange={(e) => set({ name: e.target.value })} invalid={!!errors.name} placeholder="e.g. HYD Office Policy" />
        </Field>
        <Field label="Effective from" required error={errors.effective_from} htmlFor="gp-eff">
          <Input id="gp-eff" type="date" value={form.effective_from} onChange={(e) => set({ effective_from: e.target.value })} invalid={!!errors.effective_from} />
        </Field>
      </FormGrid>
      <Field label="Description" htmlFor="gp-desc" className="mt-4">
        <Textarea id="gp-desc" rows={3} maxLength={1000} value={form.description} onChange={(e) => set({ description: e.target.value })} />
      </Field>
      <Alert className="mt-4">Employees are assigned automatically based on their Work Preference: Office → Office policy, Remote → Anywhere (or Work From Home), Hybrid → Hybrid policy.</Alert>
    </>
  );
}

function ModeStep({ form, set, locked, error }: { form: Form; set: (p: Partial<Form>) => void; locked: boolean; error?: string }) {
  return (
    <>
      <CardHeader title="Select Mode" subtitle={locked ? 'The mode of an existing policy cannot be changed.' : 'How do employees on this policy work?'} />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5" role="radiogroup" aria-label="Policy mode">
        {MODES.map(({ mode, icon: Icon }) => {
          const active = form.mode === mode;
          const disabled = locked && !active;
          return (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={disabled}
              onClick={() => set({ mode })}
              className={cn(
                'rounded-xl border p-4 text-left transition-colors',
                active ? 'border-brand-600 bg-brand-50/60 ring-1 ring-brand-600' : 'border-slate-200 hover:border-slate-300',
                disabled && 'cursor-not-allowed opacity-50',
              )}
            >
              <div className="mb-2 flex items-center justify-between">
                <Icon className="h-5 w-5 text-brand-600" aria-hidden />
                {active && (locked ? <Lock className="h-4 w-4 text-ink-muted" aria-label="Locked" /> : <Check className="h-4 w-4 text-brand-600" aria-hidden />)}
              </div>
              <p className="text-sm font-semibold text-ink">{MODE_INFO[mode].label}</p>
              <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-ink-muted">
                {MODE_INFO[mode].features.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </button>
          );
        })}
      </div>
      {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
    </>
  );
}

function Configure({ form, setCfg, errors }: { form: Form; setCfg: (p: Partial<GeoPolicyConfig>) => void; errors: Record<string, string> }) {
  const c = form.config;
  const anywhere = form.mode === 'anywhere';
  const days = c.hybrid?.office_days ?? [0, 1, 2, 3, 4];
  return (
    <>
      <CardHeader title="Configure" subtitle={`Rules for ${form.mode ? MODE_INFO[form.mode].label : 'the policy'}.`} />
      {usesLocations(form.mode) && <Locations form={form} setCfg={setCfg} error={errors.locations} />}

      <h4 className="mb-2 mt-6 text-xs font-semibold uppercase tracking-wide text-ink-muted">Punch rules</h4>
      <FormGrid cols={3}>
        <Field label="Punch in" htmlFor="gp-in">
          <Select id="gp-in" value={anywhere ? 'anywhere' : c.punch_in_rule} disabled={anywhere} onChange={(e) => setCfg({ punch_in_rule: e.target.value as PunchRule })} options={RULE_OPTIONS} />
        </Field>
        <Field label="Punch out" htmlFor="gp-out">
          <Select id="gp-out" value={anywhere ? 'anywhere' : c.punch_out_rule} disabled={anywhere} onChange={(e) => setCfg({ punch_out_rule: e.target.value as PunchRule })} options={RULE_OPTIONS} />
        </Field>
        <Field label="Device restriction" htmlFor="gp-dev">
          <Select id="gp-dev" value={c.device} onChange={(e) => setCfg({ device: e.target.value as GeoPolicyConfig['device'] })} options={DEVICE_OPTIONS} />
        </Field>
        <Field label="GPS accuracy (m)" required error={errors.gps} htmlFor="gp-gps" hint="Punches with worse accuracy cannot prove the employee is inside.">
          <Input id="gp-gps" type="number" min={5} max={2000} value={c.gps_accuracy_m} onChange={(e) => setCfg({ gps_accuracy_m: Number(e.target.value) })} invalid={!!errors.gps} />
        </Field>
        {usesHome(form.mode) && (
          <Field label="Home radius (m)" required error={errors.home_radius} htmlFor="gp-home" hint="Around the employee's registered home location.">
            <Input id="gp-home" type="number" min={20} max={5000} value={c.home_radius_m} onChange={(e) => setCfg({ home_radius_m: Number(e.target.value) })} invalid={!!errors.home_radius} />
          </Field>
        )}
      </FormGrid>
      {!anywhere && (
        <Checkbox
          className="mt-3"
          checked={c.allow_outside_with_flag}
          onChange={(e) => setCfg({ allow_outside_with_flag: e.target.checked })}
          label="Allow punches from outside but flag them for manager approval (instead of rejecting)"
        />
      )}

      {form.mode === 'hybrid' && (
        <>
          <h4 className="mb-2 mt-6 text-xs font-semibold uppercase tracking-wide text-ink-muted">Office days</h4>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Office days">
            {DAYS.map((d, i) => {
              const on = days.includes(i);
              return (
                <button
                  key={d}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setCfg({ hybrid: { office_days: on ? days.filter((x) => x !== i) : [...days, i].sort() } })}
                  className={cn('rounded-full border px-3 py-1 text-xs font-medium', on ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-200 text-ink-soft hover:bg-slate-50')}
                >
                  {d}
                </button>
              );
            })}
          </div>
          <p className="mt-1 text-xs text-ink-muted">Other days are home days: the employee punches at their registered home location.</p>
          {errors.office_days && <p className="mt-1 text-xs text-red-600">{errors.office_days}</p>}
        </>
      )}

      <h4 className="mb-2 mt-6 text-xs font-semibold uppercase tracking-wide text-ink-muted">Auto punch-out</h4>
      <div className="flex flex-wrap items-end gap-4">
        <Checkbox
          checked={c.auto_punch_out.enabled}
          onChange={(e) => setCfg({ auto_punch_out: { ...c.auto_punch_out, enabled: e.target.checked } })}
          label="Punch the employee out automatically after leaving the permitted area"
        />
        {c.auto_punch_out.enabled && (
          <Field label="Allowed minutes outside" error={errors.outside_minutes} htmlFor="gp-min">
            <Input id="gp-min" type="number" min={5} max={240} className="w-32" value={c.auto_punch_out.outside_minutes} onChange={(e) => setCfg({ auto_punch_out: { ...c.auto_punch_out, outside_minutes: Number(e.target.value) } })} invalid={!!errors.outside_minutes} />
          </Field>
        )}
      </div>
      <p className="mt-1 text-xs text-ink-muted">The mobile app reports the location only while the employee is punched in. Open sessions are also closed automatically at the end of the shift.</p>
    </>
  );
}

interface OfficeDraft {
  id?: string;
  name: string;
  facility_id: string;
  center: LatLng;
  radius_m: number;
}

function Locations({ form, setCfg, error }: { form: Form; setCfg: (p: Partial<GeoPolicyConfig>) => void; error?: string }) {
  const fences = useGeoFences();
  const facilities = useFacilities();
  const [draft, setDraft] = useState<OfficeDraft | null>(null);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const ids = form.config.location_ids;
  const list = useMemo(() => (fences.data ?? []).filter((f) => (form.mode === 'field' ? f.type === 'zone' : f.type === 'facility' || f.type === 'zone') && (f.status === 'active' || ids.includes(f.id))), [fences.data, form.mode, ids]);
  const toggle = (fid: string) => setCfg({ location_ids: ids.includes(fid) ? ids.filter((x) => x !== fid) : [...ids, fid] });
  const saveFence = useSaveGeoFence((f) => {
    if (!ids.includes(f.id)) setCfg({ location_ids: [...ids, f.id] });
    setDraft(null);
  });

  const startNew = () => {
    setErrs({});
    const fid = facilities.data?.[0]?.id ?? '';
    setDraft({ name: '', facility_id: fid, center: { lat: 17.385, lng: 78.4867 }, radius_m: 100 });
  };
  const edit = (f: GeoFence) => {
    setErrs({});
    setDraft({ id: f.id, name: f.name, facility_id: f.facility_id ?? '', center: f.center ?? { lat: 17.385, lng: 78.4867 }, radius_m: f.radius_m ?? 100 });
  };
  const submit = () => {
    if (!draft) return;
    const e: Record<string, string> = {};
    if (draft.name.trim().length < 3) e.name = 'Enter a name (min 3 characters)';
    if (!draft.id && form.mode !== 'field' && !draft.facility_id) e.facility_id = 'Choose the facility';
    if (!(draft.radius_m >= 20 && draft.radius_m <= 5000)) e.radius_m = '20–5000 m';
    if (!(Math.abs(draft.center.lat) <= 90 && Math.abs(draft.center.lng) <= 180)) e.center = 'Invalid coordinates';
    setErrs(e);
    if (Object.keys(e).length) return;
    const type = form.mode === 'field' ? 'zone' : 'facility';
    saveFence.mutate({
      id: draft.id,
      data: draft.id
        ? { name: draft.name.trim(), shape: 'circle', center: draft.center, radius_m: draft.radius_m }
        : { name: draft.name.trim(), type, facility_id: type === 'facility' ? draft.facility_id : null, shape: 'circle', center: draft.center, radius_m: draft.radius_m, polygon: null, effective_from: orgToday(), status: 'active', accuracy_threshold_m: 50, low_accuracy_action: 'flag', reject_mock_location: true },
    });
  };

  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">{form.mode === 'field' ? 'Field zones' : 'Office locations'}</h4>
        <Button size="sm" variant="outline" icon={<Plus className="h-3.5 w-3.5" />} onClick={startNew}>
          {form.mode === 'field' ? 'Add Zone' : 'Add Office'}
        </Button>
      </div>
      {fences.isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : !list.length ? (
        <div className="rounded-lg border border-dashed border-slate-200 p-6 text-center text-sm text-ink-muted">
          <MapPinned className="mx-auto mb-2 h-5 w-5" aria-hidden />
          No locations yet. Add the first one.
        </div>
      ) : (
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
          {list.map((f) => {
            const on = ids.includes(f.id);
            return (
              <li key={f.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
                <Checkbox checked={on} onChange={() => toggle(f.id)} label={<span className="font-medium text-ink">{f.name}</span>} />
                <span className="text-xs text-ink-muted">
                  {f.shape === 'circle' ? `${f.radius_m} m radius` : `${f.polygon?.length ?? 0}-point area`}
                  {f.facility_name ? ` · ${f.facility_name}` : ''}
                </span>
                {f.status === 'inactive' && <Badge tone="red">Inactive fence</Badge>}
                <span className="ml-auto flex items-center gap-2">
                  <Badge tone={on ? 'green' : 'gray'}>{on ? 'Enabled' : 'Disabled'}</Badge>
                  {f.shape === 'circle' && (
                    <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => edit(f)}>
                      Edit
                    </Button>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}

      <Modal
        open={!!draft}
        onClose={() => setDraft(null)}
        size="lg"
        title={draft?.id ? `Edit ${draft.name}` : form.mode === 'field' ? 'Add Zone' : 'Add Office'}
        description="Click the map to set the centre, or type the coordinates."
        footer={
          <>
            <Button variant="outline" onClick={() => setDraft(null)}>
              Cancel
            </Button>
            <Button loading={saveFence.isPending} onClick={submit}>
              Save location
            </Button>
          </>
        }
      >
        {draft && (
          <div className="space-y-4">
            <FormGrid cols={2}>
              <Field label="Name" required error={errs.name} htmlFor="loc-name">
                <Input id="loc-name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} invalid={!!errs.name} />
              </Field>
              {form.mode !== 'field' && !draft.id && (
                <Field label="Facility" required error={errs.facility_id} htmlFor="loc-fac">
                  <Select id="loc-fac" value={draft.facility_id} onChange={(e) => setDraft({ ...draft, facility_id: e.target.value })} options={toOptions(facilities.data)} placeholder="Select facility" invalid={!!errs.facility_id} />
                </Field>
              )}
            </FormGrid>
            <FormGrid cols={3}>
              <Field label="Latitude" required error={errs.center} htmlFor="loc-lat">
                <Input id="loc-lat" type="number" step="0.000001" value={draft.center.lat} onChange={(e) => setDraft({ ...draft, center: { ...draft.center, lat: Number(e.target.value) } })} />
              </Field>
              <Field label="Longitude" required htmlFor="loc-lng">
                <Input id="loc-lng" type="number" step="0.000001" value={draft.center.lng} onChange={(e) => setDraft({ ...draft, center: { ...draft.center, lng: Number(e.target.value) } })} />
              </Field>
              <Field label="Radius (m)" required error={errs.radius_m} htmlFor="loc-rad">
                <Input id="loc-rad" type="number" min={20} max={5000} value={draft.radius_m} onChange={(e) => setDraft({ ...draft, radius_m: Number(e.target.value) })} />
              </Field>
            </FormGrid>
            <FenceMap
              draft={{ shape: 'circle', center: draft.center, radius_m: draft.radius_m, polygon: [] }}
              onMapClick={(p) => setDraft({ ...draft, center: p })}
              height={280}
              fitKey={draft.id ?? 'new'}
            />
          </div>
        )}
      </Modal>
    </div>
  );
}

function summaryItems(form: Form, names: Record<string, string>) {
  const c = form.config;
  const anywhere = form.mode === 'anywhere';
  const rule = (r: PunchRule) => (anywhere || r === 'anywhere' ? 'Anywhere' : 'Inside location only');
  return [
    { label: 'Policy name', value: form.name || '—' },
    { label: 'Mode', value: form.mode ? MODE_INFO[form.mode].label : '—' },
    { label: 'Effective from', value: form.effective_from || '—' },
    { label: 'Locations', value: c.location_ids.map((i) => names[i] ?? '…').join(', ') || '—', hidden: !usesLocations(form.mode) },
    { label: 'Office days', value: (c.hybrid?.office_days ?? [0, 1, 2, 3, 4]).map((d) => DAYS[d]).join(', '), hidden: form.mode !== 'hybrid' },
    { label: 'Home radius', value: `${c.home_radius_m} m`, hidden: !usesHome(form.mode) },
    { label: 'Punch in', value: rule(c.punch_in_rule) },
    { label: 'Punch out', value: rule(c.punch_out_rule) },
    { label: 'Device', value: DEVICE_OPTIONS.find((o) => o.value === c.device)?.label },
    { label: 'GPS accuracy', value: `${c.gps_accuracy_m} m or better` },
    { label: 'Auto punch-out', value: c.auto_punch_out.enabled ? `After ${c.auto_punch_out.outside_minutes} min outside` : 'Off' },
    { label: 'Outside punches', value: anywhere ? 'Allowed' : c.allow_outside_with_flag ? 'Allowed, flagged for approval' : 'Rejected', hidden: false },
  ];
}

function useFenceNames() {
  const fences = useGeoFences();
  return useMemo(() => Object.fromEntries((fences.data ?? []).map((f) => [f.id, f.name])), [fences.data]);
}

function Review({ form }: { form: Form }) {
  const names = useFenceNames();
  return (
    <>
      <CardHeader title="Review" subtitle="Check the policy, then save it as a draft or publish it. A published version never changes; edits create a new version." />
      <DescriptionList cols={3} items={summaryItems(form, names)} />
      {form.description && <p className="mt-4 text-sm text-ink-soft">{form.description}</p>}
    </>
  );
}

function PolicySummary({ form }: { form: Form }) {
  const names = useFenceNames();
  return (
    <Card>
      <CardHeader title="Policy Summary" />
      <DescriptionList cols={3} items={summaryItems(form, names).filter((i) => !i.hidden).slice(0, 9)} />
    </Card>
  );
}
