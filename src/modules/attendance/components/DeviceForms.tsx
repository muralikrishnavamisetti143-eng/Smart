import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Copy, ExternalLink, KeyRound } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, Button, Checkbox, Drawer, Field, FormGrid, Input, Modal, Select } from '@/components/ui';
import { toOptions, useFacilities } from '@/api/lookups';
import { formatDateTime } from '@/lib/utils';
import { useKioskConfig, useRegisterDevice, useUpdateDevice } from '../api';
import type { Device, IdentificationMethod, TokenIssue } from '../types';
import { EmployeeSelect } from './shared';

const schema = z
  .object({
    name: z.string().trim().min(3, 'Name is required'),
    device_code: z.string().trim().regex(/^[A-Za-z0-9-]{3,24}$/, '3–24 letters, digits or dashes'),
    type: z.enum(['kiosk', 'reader', 'app']),
    facility_id: z.string().optional(),
    entry_point: z.string().optional(),
    assigned_employee_id: z.string().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.type !== 'app' && !v.facility_id) ctx.addIssue({ code: 'custom', path: ['facility_id'], message: 'Facility is required' });
    if (v.type !== 'app' && !v.entry_point?.trim()) ctx.addIssue({ code: 'custom', path: ['entry_point'], message: 'Entry point is required' });
    if (v.type === 'app' && !v.assigned_employee_id) ctx.addIssue({ code: 'custom', path: ['assigned_employee_id'], message: 'Assign the install to an employee' });
  });
type Values = z.infer<typeof schema>;

export function RegisterDeviceModal({ open, onClose, onIssued }: { open: boolean; onClose: () => void; onIssued: (t: TokenIssue, d: Device) => void }) {
  const facilities = useFacilities();
  const { register, handleSubmit, watch, reset, setValue, formState: { errors } } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { type: 'kiosk', name: '', device_code: '' } });
  const type = watch('type');
  const emp = watch('assigned_employee_id') ?? '';
  useEffect(() => {
    if (open) reset({ type: 'kiosk', name: '', device_code: '', facility_id: '', entry_point: '', assigned_employee_id: '' });
  }, [open, reset]);
  const reg = useRegisterDevice((r) => {
    onClose();
    onIssued(r.token, r.device);
  });
  const submit = handleSubmit((v) => reg.mutate({ ...v, device_code: v.device_code.toUpperCase(), facility_id: v.type === 'app' ? null : v.facility_id, entry_point: v.type === 'app' ? null : v.entry_point, assigned_employee_id: v.type === 'app' ? v.assigned_employee_id : null }));
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Register device"
      description="A scoped device token (capture only) is issued on registration and shown once."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={reg.isPending}>
            Register & issue token
          </Button>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-4" noValidate>
        <FormGrid cols={2}>
          <Field label="Type" required htmlFor="dv-type">
            <Select id="dv-type" {...register('type')} options={[{ value: 'kiosk', label: 'Kiosk / tablet' }, { value: 'reader', label: 'Access-card reader' }, { value: 'app', label: 'Mobile app install' }]} />
          </Field>
          <Field label="Device code" required error={errors.device_code?.message} htmlFor="dv-code" hint="e.g. ICU-ENTRY-03">
            <Input id="dv-code" {...register('device_code')} invalid={!!errors.device_code} className="uppercase" />
          </Field>
          <Field label="Name" required error={errors.name?.message} htmlFor="dv-name" className="sm:col-span-2">
            <Input id="dv-name" {...register('name')} invalid={!!errors.name} placeholder="ICU East Corridor Kiosk" />
          </Field>
          {type === 'app' ? (
            <Field label="Assigned employee" required error={errors.assigned_employee_id?.message} className="sm:col-span-2">
              <EmployeeSelect value={emp} onChange={(v) => setValue('assigned_employee_id', v, { shouldValidate: true })} invalid={!!errors.assigned_employee_id} />
            </Field>
          ) : (
            <>
              <Field label="Facility" required error={errors.facility_id?.message} htmlFor="dv-fac">
                <Select id="dv-fac" {...register('facility_id')} options={toOptions(facilities.data)} placeholder="Select facility" invalid={!!errors.facility_id} />
              </Field>
              <Field label="Entry point" required error={errors.entry_point?.message} htmlFor="dv-ep">
                <Input id="dv-ep" {...register('entry_point')} invalid={!!errors.entry_point} placeholder="ICU East Corridor" />
              </Field>
            </>
          )}
        </FormGrid>
      </form>
    </Modal>
  );
}

export function EditDeviceDrawer({ device, onClose }: { device: Device | null; onClose: () => void }) {
  const facilities = useFacilities();
  const [form, setForm] = useState({ name: '', facility_id: '', entry_point: '', assigned_employee_id: '' });
  useEffect(() => {
    if (device) setForm({ name: device.name, facility_id: device.facility_id ?? '', entry_point: device.entry_point ?? '', assigned_employee_id: device.assigned_employee?.id ?? '' });
  }, [device]);
  const upd = useUpdateDevice(onClose);
  const invalid = form.name.trim().length < 3 || (device?.type !== 'app' && (!form.facility_id || !form.entry_point.trim()));
  return (
    <Drawer
      open={!!device}
      onClose={onClose}
      title={`Edit ${device?.device_code ?? 'device'}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={invalid} loading={upd.isPending} onClick={() => device && upd.mutate({ id: device.id, name: form.name.trim(), ...(device.type === 'app' ? { assigned_employee_id: form.assigned_employee_id } : { facility_id: form.facility_id, entry_point: form.entry_point.trim() }) })}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Name" required htmlFor="ed-name">
          <Input id="ed-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Field>
        {device?.type === 'app' ? (
          <Field label="Assigned employee" required>
            <EmployeeSelect value={form.assigned_employee_id} onChange={(v) => setForm({ ...form, assigned_employee_id: v })} />
          </Field>
        ) : (
          <>
            <Field label="Facility" required htmlFor="ed-fac">
              <Select id="ed-fac" value={form.facility_id} onChange={(e) => setForm({ ...form, facility_id: e.target.value })} options={toOptions(facilities.data)} placeholder="Select facility" />
            </Field>
            <Field label="Entry point" required htmlFor="ed-ep">
              <Input id="ed-ep" value={form.entry_point} onChange={(e) => setForm({ ...form, entry_point: e.target.value })} />
            </Field>
          </>
        )}
      </div>
    </Drawer>
  );
}

const METHODS: { value: IdentificationMethod; label: string }[] = [
  { value: 'pin', label: 'Employee code + PIN' },
  { value: 'qr', label: 'Personal QR (from mobile app)' },
  { value: 'card', label: 'Access card / RFID' },
];

export function KioskConfigDrawer({ device, onClose }: { device: Device | null; onClose: () => void }) {
  const [cfg, setCfg] = useState({ identification_methods: [] as IdentificationMethod[], lockdown: true, display_photo: true, assigned_entry_point: '', auto_reset_seconds: 6 });
  useEffect(() => {
    if (device?.kiosk_config) setCfg({ ...device.kiosk_config });
  }, [device]);
  const save = useKioskConfig(onClose);
  const invalid = !cfg.identification_methods.length || cfg.auto_reset_seconds < 3 || cfg.auto_reset_seconds > 30;
  return (
    <Drawer
      open={!!device}
      onClose={onClose}
      title={`Kiosk configuration — ${device?.device_code ?? ''}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={invalid} loading={save.isPending} onClick={() => device && save.mutate({ id: device.id, ...cfg })}>
            Save & push to kiosk
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <Field label="Identification methods" required error={!cfg.identification_methods.length ? 'Enable at least one method' : undefined}>
          <div className="space-y-1.5">
            {METHODS.map((m) => (
              <Checkbox
                key={m.value}
                label={m.label}
                checked={cfg.identification_methods.includes(m.value)}
                onChange={() => setCfg({ ...cfg, identification_methods: cfg.identification_methods.includes(m.value) ? cfg.identification_methods.filter((x) => x !== m.value) : [...cfg.identification_methods, m.value] })}
              />
            ))}
          </div>
        </Field>
        <Alert tone="blue">No biometric identification (fingerprint / face) is available or stored.</Alert>
        <Field label="Assigned entry point" htmlFor="kc-ep">
          <Input id="kc-ep" value={cfg.assigned_entry_point} onChange={(e) => setCfg({ ...cfg, assigned_entry_point: e.target.value })} />
        </Field>
        <Field label="Auto-return to identify (seconds)" htmlFor="kc-ar" error={cfg.auto_reset_seconds < 3 || cfg.auto_reset_seconds > 30 ? '3–30 seconds' : undefined}>
          <Input id="kc-ar" type="number" min={3} max={30} value={cfg.auto_reset_seconds} onChange={(e) => setCfg({ ...cfg, auto_reset_seconds: Number(e.target.value) })} />
        </Field>
        <Checkbox label="Lockdown (single-app kiosk mode via MDM)" checked={cfg.lockdown} onChange={(e) => setCfg({ ...cfg, lockdown: e.target.checked })} />
        <Checkbox label="Show employee photo on confirm (visual check only)" checked={cfg.display_photo} onChange={(e) => setCfg({ ...cfg, display_photo: e.target.checked })} />
      </div>
    </Drawer>
  );
}

/** Device token is displayed exactly once — never retrievable again. */
export function TokenRevealModal({ issue, device, onClose }: { issue: TokenIssue | null; device?: Device | null; onClose: () => void }) {
  const [ack, setAck] = useState(false);
  useEffect(() => setAck(false), [issue]);
  const copy = async () => {
    if (!issue) return;
    try {
      await navigator.clipboard.writeText(issue.token);
      toast.success('Token copied');
    } catch {
      toast.error('Copy failed — select and copy manually');
    }
  };
  const kioskUrl = issue ? `${window.location.origin}/kiosk?token=${encodeURIComponent(issue.token)}` : '';
  return (
    <Modal
      open={!!issue}
      onClose={() => ack && onClose()}
      title="Device token issued"
      description={device ? `${device.name} (${device.device_code})` : undefined}
      footer={
        <Button disabled={!ack} onClick={onClose}>
          Done
        </Button>
      }
    >
      {issue && (
        <div className="space-y-4">
          <Alert tone="amber" title="Shown only once">
            Copy this token into the device now. It cannot be displayed again — rotate it if lost. Any previous token for this device is revoked.
          </Alert>
          <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <KeyRound className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden />
            <code className="min-w-0 flex-1 break-all text-sm">{issue.token}</code>
            <Button size="sm" variant="outline" icon={<Copy className="h-3.5 w-3.5" />} onClick={copy}>
              Copy
            </Button>
          </div>
          <p className="text-xs text-ink-muted">
            Reference {issue.token_ref} · issued {formatDateTime(issue.issued_at)} · scope: capture.submit only
          </p>
          {device?.type === 'kiosk' && (
            <a href={kioskUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:underline">
              <ExternalLink className="h-4 w-4" /> Open the kiosk screen paired with this token
            </a>
          )}
          <Checkbox label="I have stored the token on the device" checked={ack} onChange={(e) => setAck(e.target.checked)} />
        </div>
      )}
    </Modal>
  );
}
