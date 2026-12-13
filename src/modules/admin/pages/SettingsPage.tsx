import { useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ImageIcon, Save, ShieldAlert, Trash2 } from 'lucide-react';
import {
  Alert,
  Button,
  Card,
  CardHeader,
  Checkbox,
  ConfirmDialog,
  ErrorState,
  Field,
  FileUpload,
  FormGrid,
  Input,
  PageHeader,
  Select,
  Tabs,
} from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { fieldErrorsOf, K, saveSettings, useAdminMutation, useSettings } from '../api';
import { AdminCrumbs, ConflictBanner, SectionSkeleton } from '../components/common';
import { IntegrationsTab, RetentionTab, SsoTab } from '../components/SettingsTabs';
import { TIMEZONES } from './FacilitiesPage';
import { LOCALES } from '../lib/templates';
import type { SettingsSection, SystemSettings } from '../types';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'].map((m, i) => ({ value: String(i + 1), label: m }));

export default function SettingsPage() {
  const { can } = usePermissions();
  const [sp, setSp] = useSearchParams();
  const canSettings = can('admin.settings.manage');
  const canIntegrations = can('admin.integrations.manage');
  const tab = sp.get('tab') ?? (canSettings ? 'general' : 'integrations');
  return (
    <div>
      <PageHeader
        breadcrumbs={<AdminCrumbs items={[{ label: 'Settings' }]} />}
        title="Settings & integrations"
        subtitle="Group-wide configuration. Secrets are write-only: they go to the secrets vault and are never shown again."
      />
      <Tabs
        className="mb-4"
        value={tab}
        onChange={(k) => setSp({ tab: k }, { replace: true })}
        tabs={[
          { key: 'general', label: 'General', hidden: !canSettings },
          { key: 'security', label: 'Security', hidden: !canSettings },
          { key: 'sso', label: 'Single sign-on', hidden: !canSettings },
          { key: 'integrations', label: 'Integrations', hidden: !canIntegrations && !canSettings },
          { key: 'retention', label: 'Data retention', hidden: !canSettings },
        ]}
      />
      {tab === 'general' && canSettings && <GeneralTab />}
      {tab === 'security' && canSettings && <SecurityTab />}
      {tab === 'sso' && canSettings && <SsoTab />}
      {tab === 'integrations' && <IntegrationsTab readOnly={!canIntegrations} />}
      {tab === 'retention' && canSettings && <RetentionTab />}
    </div>
  );
}

/** Shared section wrapper: local draft + save with version + inline errors. */
function useSection<S extends SettingsSection>(settings: SystemSettings | undefined, section: S) {
  const [draft, setDraft] = useState<SystemSettings[S] | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    if (settings) setDraft(structuredClone(settings[section]));
  }, [settings, section]);
  const dirty = !!settings && !!draft && JSON.stringify(draft) !== JSON.stringify(settings[section]);
  const save = useAdminMutation(() => saveSettings(section, draft as SystemSettings[S], settings!.version), {
    invalidate: [K.settings],
    success: 'Settings saved',
    quietCodes: ['validation_error'],
    onSuccess: () => {
      setFe({});
      setErr(null);
    },
    onError: (e) => {
      setErr(e);
      setFe(fieldErrorsOf(e));
    },
  });
  return { draft, setDraft, fe, err, dirty, save };
}

function SectionCard({ title, subtitle, children, dirty, saving, onSave, err }: { title: string; subtitle?: string; children: ReactNode; dirty: boolean; saving: boolean; onSave: () => void; err: unknown }) {
  return (
    <Card>
      <CardHeader
        title={title}
        subtitle={subtitle}
        actions={
          <Button size="sm" icon={<Save className="h-3.5 w-3.5" />} disabled={!dirty} loading={saving} onClick={onSave}>
            Save
          </Button>
        }
      />
      <ConflictBanner error={err} invalidate={[K.settings]} />
      {children}
    </Card>
  );
}

function GeneralTab() {
  const s = useSettings();
  const branding = useSection(s.data, 'branding');
  const loc = useSection(s.data, 'localisation');
  const fy = useSection(s.data, 'fiscal_year');
  const code = useSection(s.data, 'employee_code');
  const [logoFile, setLogoFile] = useState<File | null>(null);

  if (s.isLoading || !branding.draft || !loc.draft || !fy.draft || !code.draft) {
    if (s.error)
      return (
        <Card>
          <ErrorState message={apiErrorMessage(s.error)} onRetry={() => s.refetch()} />
        </Card>
      );
    return <SectionSkeleton rows={8} />;
  }
  const b = branding.draft;
  const l = loc.draft;
  const c = code.draft;
  const preview = c.pattern
    .replace('{FACILITY}', 'CGH')
    .replace('{SEQ}', String(c.next_seq).padStart(c.padding, '0'))
    .replace('{YEAR}', String(new Date().getFullYear()))
    .replace('{DEPT}', 'ICU')
    .replace('{TYPE}', 'PERM');

  const onLogo = (f: File | null) => {
    setLogoFile(f);
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => branding.setDraft({ ...b, logo_data_url: String(reader.result) });
    reader.readAsDataURL(f);
  };

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      <SectionCard title="Branding" subtitle="Used in e-mails and generated letters. The menu uses the name, logo and colour under Company Settings." dirty={branding.dirty} saving={branding.save.isPending} onSave={() => branding.save.mutate(undefined)} err={branding.err}>
        <FormGrid>
          <Field label="Organisation name" required>
            <Input value={b.org_name} onChange={(e) => branding.setDraft({ ...b, org_name: e.target.value })} />
          </Field>
          <Field label="Short name">
            <Input value={b.short_name} onChange={(e) => branding.setDraft({ ...b, short_name: e.target.value })} />
          </Field>
          <Field label="Tagline">
            <Input value={b.tagline} onChange={(e) => branding.setDraft({ ...b, tagline: e.target.value })} />
          </Field>
          <Field label="Primary colour">
            <div className="flex items-center gap-2">
              <input type="color" value={b.primary_color} onChange={(e) => branding.setDraft({ ...b, primary_color: e.target.value })} className="h-9 w-12 cursor-pointer rounded border border-slate-300" aria-label="Pick colour" />
              <Input value={b.primary_color} onChange={(e) => branding.setDraft({ ...b, primary_color: e.target.value })} className="font-mono" />
            </div>
          </Field>
          <Field label="Logo" error={branding.fe.logo_data_url} hint="PNG, JPG or SVG, max 500 KB." className="sm:col-span-2">
            <FileUpload value={logoFile} onChange={onLogo} accept=".png,.jpg,.jpeg,.svg" maxMb={0.5} label="Upload logo" />
          </Field>
        </FormGrid>
        <div className="mt-4 flex items-center gap-3 rounded-lg border border-slate-200 p-3" style={{ borderTopColor: b.primary_color, borderTopWidth: 4 }}>
          {b.logo_data_url ? (
            <img src={b.logo_data_url} alt="Logo preview" className="h-10 w-10 rounded object-contain" />
          ) : (
            <span className="flex h-10 w-10 items-center justify-center rounded bg-slate-100">
              <ImageIcon className="h-5 w-5 text-slate-400" aria-hidden />
            </span>
          )}
          <div className="min-w-0 flex-1">
            <p className="font-semibold" style={{ color: b.primary_color }}>
              {b.org_name || 'Organisation'}
            </p>
            <p className="text-xs text-ink-muted">{b.tagline}</p>
          </div>
          {b.logo_data_url && (
            <Button
              size="icon"
              variant="ghost"
              aria-label="Remove logo"
              onClick={() => {
                setLogoFile(null);
                branding.setDraft({ ...b, logo_data_url: null });
              }}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
        </div>
      </SectionCard>

      <SectionCard title="Localisation" subtitle="Defaults for all users; dates are stored in UTC and shown in this timezone." dirty={loc.dirty} saving={loc.save.isPending} onSave={() => loc.save.mutate(undefined)} err={loc.err}>
        <FormGrid>
          <Field label="Default language">
            <Select value={l.language} onChange={(e) => loc.setDraft({ ...l, language: e.target.value })} options={LOCALES} />
          </Field>
          <Field label="Timezone">
            <Select value={l.timezone} onChange={(e) => loc.setDraft({ ...l, timezone: e.target.value })} options={TIMEZONES} />
          </Field>
          <Field label="Date format">
            <Select
              value={l.date_format}
              onChange={(e) => loc.setDraft({ ...l, date_format: e.target.value })}
              options={['DD MMM YYYY', 'DD/MM/YYYY', 'YYYY-MM-DD', 'MM/DD/YYYY'].map((v) => ({ value: v, label: v }))}
            />
          </Field>
          <Field label="Time format">
            <Select
              value={l.time_format}
              onChange={(e) => loc.setDraft({ ...l, time_format: e.target.value as '12h' | '24h' })}
              options={[
                { value: '12h', label: '12-hour (02:30 PM)' },
                { value: '24h', label: '24-hour (14:30)' },
              ]}
            />
          </Field>
          <Field label="Currency">
            <Select value={l.currency} onChange={(e) => loc.setDraft({ ...l, currency: e.target.value })} options={['INR', 'AED', 'USD', 'GBP', 'SGD', 'LKR', 'NPR'].map((v) => ({ value: v, label: v }))} />
          </Field>
          <Field label="Week starts on">
            <Select
              value={l.week_start}
              onChange={(e) => loc.setDraft({ ...l, week_start: e.target.value as 'monday' | 'sunday' })}
              options={[
                { value: 'monday', label: 'Monday' },
                { value: 'sunday', label: 'Sunday' },
              ]}
            />
          </Field>
        </FormGrid>
      </SectionCard>

      <SectionCard title="Fiscal year" subtitle="Used for leave years, payroll statutory periods and reports." dirty={fy.dirty} saving={fy.save.isPending} onSave={() => fy.save.mutate(undefined)} err={fy.err}>
        <FormGrid>
          <Field label="Fiscal year starts in" error={fy.fe.start_month}>
            <Select value={String(fy.draft.start_month)} onChange={(e) => fy.setDraft({ ...fy.draft!, start_month: Number(e.target.value) })} options={MONTHS} />
          </Field>
          <Field label="Current fiscal year label">
            <Input value={fy.draft.current_label} onChange={(e) => fy.setDraft({ ...fy.draft!, current_label: e.target.value })} />
          </Field>
        </FormGrid>
        {fy.dirty && (
          <Alert tone="amber" className="mt-3">
            Changing the fiscal year start affects leave-year resets and statutory reports from the next cycle. Past periods are unchanged.
          </Alert>
        )}
      </SectionCard>

      <SectionCard title="Employee code pattern" subtitle="Applied by Core HR when new employees are created." dirty={code.dirty} saving={code.save.isPending} onSave={() => code.save.mutate(undefined)} err={code.err}>
        <FormGrid cols={3}>
          <Field label="Pattern" error={code.fe.pattern} hint="Tokens: {FACILITY} {SEQ} {YEAR} {DEPT} {TYPE}" className="sm:col-span-3">
            <Input value={c.pattern} onChange={(e) => code.setDraft({ ...c, pattern: e.target.value.toUpperCase() })} className="font-mono" invalid={!!code.fe.pattern || !c.pattern.includes('{SEQ}')} />
          </Field>
          <Field label="Sequence digits">
            <Input type="number" min={2} max={8} value={c.padding} onChange={(e) => code.setDraft({ ...c, padding: Number(e.target.value) })} />
          </Field>
          <Field label="Next sequence" error={code.fe.next_seq}>
            <Input type="number" min={1} value={c.next_seq} onChange={(e) => code.setDraft({ ...c, next_seq: Number(e.target.value) })} invalid={!!code.fe.next_seq} />
          </Field>
          <Field label="Preview">
            <div className="flex h-9 items-center rounded-lg bg-slate-50 px-3 font-mono text-sm font-semibold text-ink">{preview}</div>
          </Field>
        </FormGrid>
        {!c.pattern.includes('{SEQ}') && (
          <p className="mt-2 text-xs text-red-600" role="alert">
            The pattern must include {'{SEQ}'} so codes are unique.
          </p>
        )}
      </SectionCard>
    </div>
  );
}

function SecurityTab() {
  const s = useSettings();
  const sec = useSection(s.data, 'security');
  const [confirm, setConfirm] = useState(false);
  if (s.error)
    return (
      <Card>
        <ErrorState message={apiErrorMessage(s.error)} onRetry={() => s.refetch()} />
      </Card>
    );
  if (s.isLoading || !sec.draft) return <SectionSkeleton rows={8} />;
  const d = sec.draft;
  const p = d.password;
  const setP = (patch: Partial<typeof p>) => sec.setDraft({ ...d, password: { ...p, ...patch } });
  const orig = s.data!.security;
  const stricter = p.min_length > orig.password.min_length || p.expiry_days !== orig.password.expiry_days || d.mfa.policy !== orig.mfa.policy;

  return (
    <div className="space-y-4">
      <ConflictBanner error={sec.err} invalidate={[K.settings]} />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title="Password policy" />
          <FormGrid>
            <Field label="Minimum length" error={sec.fe['password.min_length']}>
              <Input type="number" min={8} max={64} value={p.min_length} onChange={(e) => setP({ min_length: Number(e.target.value) })} invalid={p.min_length < 8} />
            </Field>
            <Field label="Expiry (days)" hint="0 = never expires">
              <Input type="number" min={0} value={p.expiry_days} onChange={(e) => setP({ expiry_days: Number(e.target.value) })} />
            </Field>
            <Field label="Remember last N passwords">
              <Input type="number" min={0} max={24} value={p.history} onChange={(e) => setP({ history: Number(e.target.value) })} />
            </Field>
            <div className="space-y-1.5 pt-5">
              <Checkbox checked={p.require_upper} onChange={(e) => setP({ require_upper: e.target.checked })} label="Require upper-case letter" />
              <Checkbox checked={p.require_number} onChange={(e) => setP({ require_number: e.target.checked })} label="Require a number" />
              <Checkbox checked={p.require_symbol} onChange={(e) => setP({ require_symbol: e.target.checked })} label="Require a symbol" />
            </div>
            <Field label="Lock after failed attempts">
              <Input type="number" min={3} max={20} value={p.lockout_attempts} onChange={(e) => setP({ lockout_attempts: Number(e.target.value) })} />
            </Field>
            <Field label="Auto-unlock after (minutes)" hint="0 = admin unlock only">
              <Input type="number" min={0} value={p.lockout_minutes} onChange={(e) => setP({ lockout_minutes: Number(e.target.value) })} />
            </Field>
          </FormGrid>
        </Card>
        <Card>
          <CardHeader title="Multi-factor authentication" />
          <div className="space-y-4">
            <Field label="MFA requirement">
              <Select
                value={d.mfa.policy}
                onChange={(e) => sec.setDraft({ ...d, mfa: { ...d.mfa, policy: e.target.value as typeof d.mfa.policy } })}
                options={[
                  { value: 'optional', label: 'Optional — users choose' },
                  { value: 'required_admins', label: 'Required for admin roles' },
                  { value: 'required_all', label: 'Required for everyone' },
                ]}
              />
            </Field>
            <div>
              <p className="mb-1.5 text-xs font-medium text-ink-soft">Allowed OTP methods</p>
              <div className="flex flex-wrap gap-4">
                {[
                  ['sms', 'SMS OTP'],
                  ['email', 'Email OTP'],
                  ['authenticator', 'Authenticator app'],
                ].map(([v, label]) => (
                  <Checkbox
                    key={v}
                    checked={d.mfa.methods.includes(v!)}
                    onChange={(e) => sec.setDraft({ ...d, mfa: { ...d.mfa, methods: e.target.checked ? [...d.mfa.methods, v!] : d.mfa.methods.filter((m) => m !== v) } })}
                    label={label}
                  />
                ))}
              </div>
              <p className="mt-2 text-xs text-ink-muted">Device biometrics may unlock the mobile app only — no biometric data is captured or stored.</p>
            </div>
          </div>
          <CardHeader title="Sessions & tokens" className="mt-6" />
          <FormGrid>
            <Field label="Idle session timeout (min)" error={sec.fe.session_timeout_min}>
              <Input type="number" min={5} max={480} value={d.session_timeout_min} onChange={(e) => sec.setDraft({ ...d, session_timeout_min: Number(e.target.value) })} />
            </Field>
            <Field label="Concurrent sessions per user">
              <Input type="number" min={1} max={10} value={d.concurrent_sessions} onChange={(e) => sec.setDraft({ ...d, concurrent_sessions: Number(e.target.value) })} />
            </Field>
            <Field label="Access token lifetime (min)" error={sec.fe['jwt.access_ttl_min']}>
              <Input type="number" min={5} max={60} value={d.jwt.access_ttl_min} onChange={(e) => sec.setDraft({ ...d, jwt: { ...d.jwt, access_ttl_min: Number(e.target.value) } })} />
            </Field>
            <Field label="Refresh token lifetime (days)">
              <Input type="number" min={1} max={90} value={d.jwt.refresh_ttl_days} onChange={(e) => sec.setDraft({ ...d, jwt: { ...d.jwt, refresh_ttl_days: Number(e.target.value) } })} />
            </Field>
          </FormGrid>
        </Card>
      </div>
      <div className="flex justify-end">
        <Button icon={<ShieldAlert className="h-4 w-4" />} disabled={!sec.dirty} loading={sec.save.isPending} onClick={() => setConfirm(true)}>
          Review & apply security changes
        </Button>
      </div>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        loading={sec.save.isPending}
        onConfirm={() => sec.save.mutate(undefined, { onSettled: () => setConfirm(false) })}
        tone="danger"
        title="Apply security policy changes?"
        confirmLabel="Apply to all users"
        message={
          <div className="space-y-2">
            <p>These settings apply to every user in the group.</p>
            <ul className="list-disc space-y-0.5 pl-5 text-xs">
              {stricter && <li>Users whose password no longer meets the policy must change it at next sign-in.</li>}
              {d.mfa.policy !== orig.mfa.policy && <li>MFA requirement changes to “{d.mfa.policy.replace('_', ' ')}” — affected users enrol at next sign-in.</li>}
              {d.session_timeout_min !== orig.session_timeout_min && <li>Idle timeout becomes {d.session_timeout_min} min.</li>}
              {d.concurrent_sessions < orig.concurrent_sessions && <li>Extra sessions beyond {d.concurrent_sessions} are signed out.</li>}
              <li>The change is recorded in the audit log (settings.security_changed).</li>
            </ul>
          </div>
        }
      />
    </div>
  );
}
