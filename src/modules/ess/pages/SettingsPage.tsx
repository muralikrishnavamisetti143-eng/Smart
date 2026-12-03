import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Cake, KeyRound, Lock, LogOut, Monitor, ShieldCheck, Smartphone, Tablet } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, Checkbox, ConfirmDialog, ErrorState, Field, FormGrid, Input, Modal, PageHeader, Skeleton } from '@/components/ui';
import { useAuth } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { cn, formatDateTime, fromNow } from '@/lib/utils';
import { birthdaysApi, keys, settingsApi, useBirthdayPref, useDevices, useMe, useNotificationPrefs } from '../api';
import type { BirthdayPreference, DeviceSession, NotificationChannel, NotificationPrefs } from '../types';

export default function SettingsPage() {
  const { hash } = useLocation();
  useEffect(() => {
    if (!hash) return;
    const t = setTimeout(() => document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300);
    return () => clearTimeout(t);
  }, [hash]);

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title="Account & security" subtitle="Password, two-step verification, signed-in devices and notification preferences." />
      <PasswordCard />
      <MfaCard />
      <DevicesCard />
      <NotificationPrefsCard />
      <BirthdayCard />
    </div>
  );
}

/* ---------------- Password ---------------- */
const pwSchema = z
  .object({
    current_password: z.string().min(1, 'Enter your current password'),
    new_password: z
      .string()
      .min(8, 'At least 8 characters')
      .regex(/[A-Z]/, 'Include an uppercase letter')
      .regex(/[a-z]/, 'Include a lowercase letter')
      .regex(/\d/, 'Include a number')
      .regex(/[^A-Za-z0-9]/, 'Include a symbol'),
    confirm: z.string(),
  })
  .refine((v) => v.new_password === v.confirm, { message: 'Passwords do not match', path: ['confirm'] })
  .refine((v) => v.new_password !== v.current_password, { message: 'Choose a password different from the current one', path: ['new_password'] });
type PwValues = z.infer<typeof pwSchema>;

function PasswordCard() {
  const {
    register,
    handleSubmit,
    reset,
    setError,
    formState: { errors },
  } = useForm<PwValues>({ resolver: zodResolver(pwSchema), defaultValues: { current_password: '', new_password: '', confirm: '' } });
  const change = useApiMutation((v: PwValues) => settingsApi.changePassword({ current_password: v.current_password, new_password: v.new_password }), {
    success: 'Password changed. Use the new password next time you sign in.',
    silentError: true,
    onSuccess: () => reset(),
  });
  return (
    <Card>
      <CardHeader title={<span className="flex items-center gap-2"><KeyRound className="h-4 w-4 text-brand-600" /> Change password</span>} />
      <form
        className="space-y-4"
        noValidate
        onSubmit={handleSubmit((v) =>
          change.mutate(v, {
            onError: (err) => setError('current_password', { message: apiErrorMessage(err) }),
          }),
        )}
      >
        <FormGrid cols={3}>
          <Field label="Current password" required error={errors.current_password?.message} htmlFor="pw-cur">
            <Input id="pw-cur" type="password" autoComplete="current-password" {...register('current_password')} invalid={!!errors.current_password} />
          </Field>
          <Field label="New password" required error={errors.new_password?.message} htmlFor="pw-new" hint="8+ characters with upper, lower, number and symbol">
            <Input id="pw-new" type="password" autoComplete="new-password" {...register('new_password')} invalid={!!errors.new_password} />
          </Field>
          <Field label="Confirm new password" required error={errors.confirm?.message} htmlFor="pw-conf">
            <Input id="pw-conf" type="password" autoComplete="new-password" {...register('confirm')} invalid={!!errors.confirm} />
          </Field>
        </FormGrid>
        <div className="flex justify-end">
          <Button type="submit" loading={change.isPending}>
            Update password
          </Button>
        </div>
      </form>
    </Card>
  );
}

/* ---------------- MFA ---------------- */
function MfaCard() {
  const me = useMe();
  const [confirm, setConfirm] = useState(false);
  const [pwFor, setPwFor] = useState<boolean | null>(null);
  const [password, setPassword] = useState('');
  const enabled = !!me.data?.mfa_enabled;
  const toggle = useApiMutation((v: { enabled: boolean; password: string }) => settingsApi.toggleMfa(v.enabled, v.password), {
    invalidate: [[...keys.settings, 'me']],
    success: (r) => (r.mfa_enabled ? 'Two-step verification turned on' : 'Two-step verification turned off'),
    onSuccess: (r) => {
      setConfirm(false);
      setPwFor(null);
      setPassword('');
      useAuth.setState((s) => (s.user ? { user: { ...s.user, mfa_enabled: r.mfa_enabled } } : s));
    },
  });
  return (
    <Card>
      <CardHeader
        title={<span className="flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-brand-600" /> Two-step verification (MFA)</span>}
        subtitle="A one-time code is sent to your registered mobile at sign-in."
        actions={me.data ? <Badge tone={enabled ? 'green' : 'gray'}>{enabled ? 'On' : 'Off'}</Badge> : undefined}
      />
      {me.isLoading && <Skeleton className="h-9 w-40" />}
      {me.isError && <ErrorState message={apiErrorMessage(me.error)} onRetry={() => me.refetch()} />}
      {me.data && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-ink-muted">{enabled ? 'Your account is protected with a second step at sign-in.' : 'Recommended for everyone — required for HR, payroll and admin roles by policy.'}</p>
          <Button variant={enabled ? 'outline' : 'primary'} onClick={() => (enabled ? setConfirm(true) : setPwFor(true))}>
            {enabled ? 'Turn off' : 'Turn on'}
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={() => {
          setConfirm(false);
          setPwFor(false);
        }}
        tone="danger"
        title="Turn off two-step verification?"
        message="Your account will be protected by your password only. Your organisation may require MFA for your role."
        confirmLabel="Continue"
      />
      <Modal
        open={pwFor !== null}
        onClose={() => {
          setPwFor(null);
          setPassword('');
        }}
        size="sm"
        title={pwFor ? 'Turn on two-step verification' : 'Turn off two-step verification'}
        description="Confirm with your current password."
        footer={
          <>
            <Button variant="outline" onClick={() => setPwFor(null)}>
              Cancel
            </Button>
            <Button variant={pwFor ? 'primary' : 'danger'} disabled={!password} loading={toggle.isPending} onClick={() => pwFor !== null && toggle.mutate({ enabled: pwFor, password })}>
              {pwFor ? 'Turn on' : 'Turn off'}
            </Button>
          </>
        }
      >
        <Field label="Current password" required htmlFor="mfa-pw">
          <Input id="mfa-pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
        </Field>
      </Modal>
    </Card>
  );
}

/* ---------------- Devices & sessions ---------------- */
const deviceIcon = (d: DeviceSession) => (d.platform === 'web' ? Monitor : /ipad|tab/i.test(d.device_name) ? Tablet : Smartphone);

function DevicesCard() {
  const list = useDevices();
  const [revoke, setRevoke] = useState<DeviceSession | null>(null);
  const [all, setAll] = useState(false);
  const inv = { invalidate: [[...keys.settings, 'devices']] };
  const one = useApiMutation((id: string) => settingsApi.revokeDevice(id), { ...inv, success: 'Device signed out', onSuccess: () => setRevoke(null) });
  const others = useApiMutation(() => settingsApi.revokeOthers(), { ...inv, success: (r) => `${r.revoked} device(s) signed out`, onSuccess: () => setAll(false) });
  const otherCount = (list.data ?? []).filter((d) => !d.current).length;

  return (
    <Card>
      <CardHeader
        title={<span className="flex items-center gap-2"><Smartphone className="h-4 w-4 text-brand-600" /> Devices & sessions</span>}
        subtitle="Lost a phone? Sign it out remotely — its access tokens are revoked and cached data is wiped on next launch."
        actions={
          otherCount > 0 ? (
            <Button size="sm" variant="outline" icon={<LogOut className="h-3.5 w-3.5" />} onClick={() => setAll(true)}>
              Sign out all others
            </Button>
          ) : undefined
        }
      />
      {list.isLoading && (
        <div className="space-y-2">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      )}
      {list.isError && <ErrorState message={apiErrorMessage(list.error)} onRetry={() => list.refetch()} />}
      {list.data && (
        <ul className="divide-y divide-slate-100">
          {list.data.map((d) => {
            const Icon = deviceIcon(d);
            return (
              <li key={d.id} className="flex flex-wrap items-center gap-3 py-3">
                <span className="rounded-lg bg-slate-100 p-2">
                  <Icon className="h-5 w-5 text-ink-soft" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink">
                    {d.device_name}
                    {d.current && <Badge tone="green">This device</Badge>}
                  </p>
                  <p className="text-xs text-ink-muted">
                    {d.client}
                    {d.app_version ? ` v${d.app_version}` : ''} · {d.location} · {d.ip_masked}
                  </p>
                  <p className="text-xs text-ink-muted" title={formatDateTime(d.last_seen)}>
                    {d.current ? 'Active now' : `Last active ${fromNow(d.last_seen)}`} · signed in {fromNow(d.created_at)}
                  </p>
                </div>
                {!d.current && (
                  <Button size="sm" variant="outline" onClick={() => setRevoke(d)}>
                    Sign out
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <ConfirmDialog
        open={!!revoke}
        onClose={() => setRevoke(null)}
        onConfirm={() => revoke && one.mutate(revoke.id)}
        loading={one.isPending}
        tone="danger"
        title={`Sign out ${revoke?.device_name}?`}
        message="The device must sign in again with your password (and MFA if enabled)."
        confirmLabel="Sign out device"
      />
      <ConfirmDialog
        open={all}
        onClose={() => setAll(false)}
        onConfirm={() => others.mutate(undefined)}
        loading={others.isPending}
        tone="danger"
        title="Sign out all other devices?"
        message={`${otherCount} device(s) will be signed out. This browser stays signed in.`}
        confirmLabel="Sign out all others"
      />
    </Card>
  );
}

/* ---------------- Notification preferences ---------------- */
const CHANNELS: { key: NotificationChannel; label: string }[] = [
  { key: 'in_app', label: 'In-app' },
  { key: 'email', label: 'Email' },
  { key: 'push', label: 'Push' },
  { key: 'sms', label: 'SMS' },
];

function NotificationPrefsCard() {
  const q = useNotificationPrefs();
  const [draft, setDraft] = useState<NotificationPrefs | null>(null);
  useEffect(() => {
    if (q.data) setDraft(structuredClone(q.data));
  }, [q.data]);
  const save = useApiMutation((v: NotificationPrefs) => settingsApi.savePrefs(v), { invalidate: [[...keys.settings, 'prefs']], success: 'Notification preferences saved' });
  const dirty = !!draft && !!q.data && JSON.stringify(draft) !== JSON.stringify(q.data);

  const setChannel = (cat: string, ch: NotificationChannel, v: boolean) =>
    setDraft((d) => (d ? { ...d, categories: d.categories.map((c) => (c.category === cat ? { ...c, channels: { ...c.channels, [ch]: v } } : c)) } : d));

  return (
    <Card padded={false}>
      <div className="p-5 pb-0">
        <CardHeader title="Notification preferences" subtitle="Choose how you hear about each kind of update. Categories marked mandatory always reach you in-app." />
      </div>
      {q.isLoading && (
        <div className="space-y-2 p-5">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
      )}
      {q.isError && <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />}
      {draft && (
        <>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-ink-muted">
                <tr>
                  <th scope="col" className="px-5 py-2 text-left font-semibold">
                    Category
                  </th>
                  {CHANNELS.map((c) => (
                    <th key={c.key} scope="col" className="px-3 py-2 text-center font-semibold">
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {draft.categories.map((c) => (
                  <tr key={c.category}>
                    <td className="px-5 py-2.5">
                      <p className="flex items-center gap-1.5 font-medium text-ink">
                        {c.label}
                        {c.mandatory && (
                          <Badge tone="gray" icon={<Lock className="h-3 w-3" />}>
                            Mandatory
                          </Badge>
                        )}
                      </p>
                      <p className="text-xs text-ink-muted">{c.description}</p>
                    </td>
                    {CHANNELS.map((ch) => {
                      const locked = c.mandatory && ch.key === 'in_app';
                      return (
                        <td key={ch.key} className="px-3 py-2.5 text-center">
                          <input
                            type="checkbox"
                            className={cn('h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500', locked && 'opacity-60')}
                            checked={c.channels[ch.key]}
                            disabled={locked}
                            title={locked ? 'Required by policy' : undefined}
                            aria-label={`${c.label} via ${ch.label}`}
                            onChange={(e) => setChannel(c.category, ch.key, e.target.checked)}
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="space-y-3 border-t border-slate-100 p-5">
            <Checkbox
              checked={draft.quiet_hours.enabled}
              onChange={(e) => setDraft({ ...draft, quiet_hours: { ...draft.quiet_hours, enabled: e.target.checked } })}
              label={<span className="font-medium text-ink">Quiet hours — hold push & SMS (except critical alerts)</span>}
            />
            {draft.quiet_hours.enabled && (
              <div className="flex flex-wrap items-end gap-3 pl-6">
                <Field label="From">
                  <Input type="time" value={draft.quiet_hours.start} onChange={(e) => setDraft({ ...draft, quiet_hours: { ...draft.quiet_hours, start: e.target.value } })} />
                </Field>
                <Field label="To">
                  <Input type="time" value={draft.quiet_hours.end} onChange={(e) => setDraft({ ...draft, quiet_hours: { ...draft.quiet_hours, end: e.target.value } })} />
                </Field>
              </div>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" disabled={!dirty} onClick={() => q.data && setDraft(structuredClone(q.data))}>
                Discard
              </Button>
              <Button disabled={!dirty} loading={save.isPending} onClick={() => save.mutate(draft)}>
                Save preferences
              </Button>
            </div>
          </div>
        </>
      )}
    </Card>
  );
}

/* ---------------- Birthday preference ---------------- */
const VIS_OPTIONS: { v: BirthdayPreference['visibility']; label: string; desc: string }[] = [
  { v: 'everyone', label: 'Colleagues at my facility', desc: 'Your name appears in birthday reminders for your facility.' },
  { v: 'department', label: 'My department only', desc: 'Only colleagues in your department are reminded.' },
  { v: 'hidden', label: "Don't show my birthday", desc: 'Opt out — no reminders are sent about you.' },
];

function BirthdayCard() {
  const q = useBirthdayPref();
  const save = useApiMutation((v: Partial<BirthdayPreference>) => birthdaysApi.savePref(v), {
    invalidate: [keys.birthdays],
    success: 'Birthday preference saved',
  });
  return (
    <div id="birthday" className="scroll-mt-20">
      <Card>
        <CardHeader title={<span className="flex items-center gap-2"><Cake className="h-4 w-4 text-amber-500" /> Birthday reminders</span>} subtitle="Only the day and month are ever shown — never your year of birth." />
        {q.isLoading && <Skeleton className="h-24 w-full" />}
        {q.isError && <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />}
        {q.data && (
          <div className="space-y-4">
            <fieldset>
              <legend className="mb-2 text-xs font-medium text-ink-soft">Who can see my birthday</legend>
              <div className="grid gap-2 sm:grid-cols-3">
                {VIS_OPTIONS.map((o) => (
                  <label
                    key={o.v}
                    className={cn(
                      'flex cursor-pointer flex-col rounded-lg border p-3 text-sm transition',
                      q.data.visibility === o.v ? 'border-brand-500 bg-brand-50 ring-2 ring-brand-500/20' : 'border-slate-200 hover:border-slate-300',
                    )}
                  >
                    <span className="flex items-center gap-2 font-medium text-ink">
                      <input type="radio" name="bday-vis" className="h-4 w-4 text-brand-600" checked={q.data.visibility === o.v} disabled={save.isPending} onChange={() => save.mutate({ visibility: o.v })} />
                      {o.label}
                    </span>
                    <span className="mt-1 pl-6 text-xs text-ink-muted">{o.desc}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <Checkbox checked={q.data.notify_me} disabled={save.isPending} onChange={(e) => save.mutate({ notify_me: e.target.checked })} label="Remind me about colleagues' birthdays" />
            {q.data.visibility === 'hidden' && <Alert tone="blue">Your birthday is hidden. HR records are unaffected.</Alert>}
          </div>
        )}
      </Card>
    </div>
  );
}
