import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Activity, CheckCircle2, KeyRound, Plug, Save, Settings2, XCircle } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  ConfirmDialog,
  DataTable,
  EmptyState,
  ErrorState,
  Field,
  FormGrid,
  Input,
  Modal,
  Select,
  StatusBadge,
  Textarea,
  type Column,
  type Tone,
} from '@/components/ui';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { formatDateTime, fromNow, titleCase } from '@/lib/utils';
import { integrationApi, K, retentionApi, ssoApi, useAdminMutation, useIntegrations, useRetention, useSso } from '../api';
import { ConflictBanner, SectionSkeleton, Toggle } from './common';
import type { Integration, RetentionRule, SsoConfig } from '../types';

/* ------------------------------------------------------------------ */
/* Write-only secret input                                             */
/* ------------------------------------------------------------------ */
function SecretInput({ isSet, value, onChange, label, multiline }: { isSet: boolean; value: string; onChange: (v: string) => void; label: string; multiline?: boolean }) {
  const [replacing, setReplacing] = useState(!isSet);
  useEffect(() => setReplacing(!isSet), [isSet]);
  return (
    <Field label={label} hint={isSet && !replacing ? 'Stored in the secrets vault — never displayed.' : 'Write-only. Saved to the vault on Save.'}>
      {!replacing ? (
        <div className="flex gap-2">
          <Input value="••••••••••••" disabled aria-label={`${label} (set)`} />
          <Button variant="outline" onClick={() => setReplacing(true)} icon={<KeyRound className="h-4 w-4" />}>
            Replace
          </Button>
        </div>
      ) : multiline ? (
        <Textarea value={value} onChange={(e) => onChange(e.target.value)} rows={4} placeholder="-----BEGIN CERTIFICATE-----" className="font-mono text-xs" autoComplete="off" />
      ) : (
        <Input type="password" value={value} onChange={(e) => onChange(e.target.value)} autoComplete="new-password" placeholder={isSet ? 'Enter new value' : 'Not set'} />
      )}
    </Field>
  );
}

/* ------------------------------------------------------------------ */
/* SSO                                                                 */
/* ------------------------------------------------------------------ */
export function SsoTab() {
  const q = useSso();
  const [d, setD] = useState<SsoConfig | null>(null);
  const [secret, setSecret] = useState('');
  const [cert, setCert] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [confirmEnable, setConfirmEnable] = useState(false);
  useEffect(() => {
    if (q.data) setD(structuredClone(q.data));
  }, [q.data]);
  const save = useAdminMutation(
    (enabled?: boolean) =>
      ssoApi.save({
        protocol: d!.protocol,
        idp_name: d!.idp_name,
        saml: d!.saml,
        oauth: d!.oauth,
        attribute_mapping: d!.attribute_mapping,
        fallback_password_login: d!.fallback_password_login,
        ...(enabled !== undefined ? { enabled } : {}),
        ...(secret ? { client_secret: secret } : {}),
        ...(cert ? { saml_certificate: cert } : {}),
        version: q.data!.version,
      }),
    {
      invalidate: [K.sso],
      success: 'SSO configuration saved',
      quietCodes: ['SSO_INCOMPLETE', 'SSO_UNTESTED'],
      onSuccess: () => {
        setSecret('');
        setCert('');
        setErr(null);
        setConfirmEnable(false);
      },
      onError: (e) => {
        setErr(e);
        setConfirmEnable(false);
      },
    },
  );
  const test = useAdminMutation(() => ssoApi.test(), { invalidate: [K.sso], success: (r) => (r.ok ? 'Connection test passed' : 'Connection test failed') });

  if (q.error)
    return (
      <Card>
        <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
      </Card>
    );
  if (q.isLoading || !d) return <SectionSkeleton rows={6} />;
  const dirty = JSON.stringify(d) !== JSON.stringify(q.data) || !!secret || !!cert;
  const code = apiErrorCode(err);

  return (
    <div className="space-y-4">
      <ConflictBanner error={err} invalidate={[K.sso]} />
      {code && code !== 'VERSION_CONFLICT' && <Alert tone="red">{apiErrorMessage(err)}</Alert>}
      <Card>
        <CardHeader
          title="Single sign-on"
          subtitle="On IdP failure users fall back to password login — never a lockout."
          actions={
            <div className="flex items-center gap-3">
              <StatusBadge status={q.data!.enabled ? 'enabled' : 'disabled'} tone={q.data!.enabled ? 'green' : 'gray'} />
              <Button size="sm" variant={q.data!.enabled ? 'outline' : 'success'} onClick={() => setConfirmEnable(true)}>
                {q.data!.enabled ? 'Disable SSO' : 'Enable SSO'}
              </Button>
            </div>
          }
        />
        <FormGrid cols={3}>
          <Field label="Protocol">
            <Select
              value={d.protocol}
              onChange={(e) => setD({ ...d, protocol: e.target.value as SsoConfig['protocol'] })}
              options={[
                { value: 'saml', label: 'SAML 2.0' },
                { value: 'oauth', label: 'OAuth 2.0 / OIDC' },
              ]}
            />
          </Field>
          <Field label="Identity provider">
            <Input value={d.idp_name} onChange={(e) => setD({ ...d, idp_name: e.target.value })} placeholder="Azure AD (Entra ID)" />
          </Field>
          <div className="flex items-end pb-2">
            <Toggle checked={d.fallback_password_login} onChange={(v) => setD({ ...d, fallback_password_login: v })} label="Allow password login fallback" />
          </div>
        </FormGrid>
        <div className="mt-4">
          {d.protocol === 'saml' ? (
            <FormGrid>
              <Field label="SP entity ID">
                <Input value={d.saml.entity_id} onChange={(e) => setD({ ...d, saml: { ...d.saml, entity_id: e.target.value } })} />
              </Field>
              <Field label="IdP SSO URL">
                <Input value={d.saml.sso_url} onChange={(e) => setD({ ...d, saml: { ...d.saml, sso_url: e.target.value } })} />
              </Field>
              <Field label="IdP logout URL (optional)">
                <Input value={d.saml.slo_url} onChange={(e) => setD({ ...d, saml: { ...d.saml, slo_url: e.target.value } })} />
              </Field>
              <Field label="NameID format">
                <Select value={d.saml.name_id_format} onChange={(e) => setD({ ...d, saml: { ...d.saml, name_id_format: e.target.value } })} options={['emailAddress', 'persistent', 'unspecified'].map((v) => ({ value: v, label: v }))} />
              </Field>
              <div className="sm:col-span-2">
                <SecretInput label="IdP signing certificate" isSet={d.saml.certificate_set} value={cert} onChange={setCert} multiline />
              </div>
            </FormGrid>
          ) : (
            <FormGrid>
              <Field label="Issuer">
                <Input value={d.oauth.issuer} onChange={(e) => setD({ ...d, oauth: { ...d.oauth, issuer: e.target.value } })} />
              </Field>
              <Field label="Client ID">
                <Input value={d.oauth.client_id} onChange={(e) => setD({ ...d, oauth: { ...d.oauth, client_id: e.target.value } })} />
              </Field>
              <Field label="Authorize URL">
                <Input value={d.oauth.authorize_url} onChange={(e) => setD({ ...d, oauth: { ...d.oauth, authorize_url: e.target.value } })} />
              </Field>
              <Field label="Token URL">
                <Input value={d.oauth.token_url} onChange={(e) => setD({ ...d, oauth: { ...d.oauth, token_url: e.target.value } })} />
              </Field>
              <Field label="Scopes">
                <Input value={d.oauth.scopes} onChange={(e) => setD({ ...d, oauth: { ...d.oauth, scopes: e.target.value } })} />
              </Field>
              <SecretInput label="Client secret" isSet={d.oauth.client_secret_set} value={secret} onChange={setSecret} />
            </FormGrid>
          )}
        </div>
        <CardHeader title="Attribute mapping" className="mt-6" />
        <FormGrid>
          <Field label="Email claim">
            <Input value={d.attribute_mapping.email} onChange={(e) => setD({ ...d, attribute_mapping: { ...d.attribute_mapping, email: e.target.value } })} className="font-mono text-xs" />
          </Field>
          <Field label="Employee code claim">
            <Input value={d.attribute_mapping.employee_code} onChange={(e) => setD({ ...d, attribute_mapping: { ...d.attribute_mapping, employee_code: e.target.value } })} className="font-mono text-xs" />
          </Field>
        </FormGrid>
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
          <div className="text-sm">
            {q.data!.last_test ? (
              <span className={q.data!.last_test.ok ? 'text-emerald-700' : 'text-red-700'}>
                {q.data!.last_test.ok ? <CheckCircle2 className="mr-1 inline h-4 w-4" aria-hidden /> : <XCircle className="mr-1 inline h-4 w-4" aria-hidden />}
                {q.data!.last_test.message} <span className="text-ink-muted">({fromNow(q.data!.last_test.at)})</span>
              </span>
            ) : (
              <span className="text-ink-muted">Not tested yet.</span>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" icon={<Activity className="h-4 w-4" />} loading={test.isPending} disabled={dirty} title={dirty ? 'Save first' : undefined} onClick={() => test.mutate(undefined)}>
              Test connection
            </Button>
            <Button icon={<Save className="h-4 w-4" />} disabled={!dirty} loading={save.isPending && !confirmEnable} onClick={() => save.mutate(undefined)}>
              Save
            </Button>
          </div>
        </div>
      </Card>
      <ConfirmDialog
        open={confirmEnable}
        onClose={() => setConfirmEnable(false)}
        loading={save.isPending}
        onConfirm={() => save.mutate(!q.data!.enabled)}
        tone={q.data!.enabled ? 'danger' : 'primary'}
        title={q.data!.enabled ? 'Disable single sign-on?' : 'Enable single sign-on?'}
        confirmLabel={q.data!.enabled ? 'Disable' : 'Enable'}
        message={
          q.data!.enabled
            ? 'Users will sign in with their HRMS password. Users who never set one will need a reset link.'
            : `Users will be redirected to ${d.idp_name}. ${d.fallback_password_login ? 'Password login stays available as fallback.' : 'Password fallback is OFF — make sure the connection test has passed.'}`
        }
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Integrations                                                        */
/* ------------------------------------------------------------------ */
const HEALTH: Record<Integration['status'], Tone> = { healthy: 'green', degraded: 'amber', failing: 'red', disabled: 'gray' };

export function IntegrationsTab({ readOnly }: { readOnly?: boolean }) {
  const { data, isLoading, error, refetch } = useIntegrations();
  const [edit, setEdit] = useState<Integration | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const test = useAdminMutation((i: Integration) => integrationApi.test(i.id), {
    invalidate: [K.integrations],
    onSuccess: () => setTestingId(null),
    onError: () => setTestingId(null),
  });
  const columns: Column<Integration>[] = [
    {
      key: 'name',
      header: 'Connection',
      cell: (i) => (
        <div>
          <p className="font-medium text-ink">{i.name}</p>
          <p className="text-xs text-ink-muted">
            {titleCase(i.type)} · {i.provider}
          </p>
        </div>
      ),
    },
    { key: 'status', header: 'Health', cell: (i) => <StatusBadge status={i.status} tone={HEALTH[i.status]} /> },
    {
      key: 'detail',
      header: 'Detail',
      cell: (i) => (
        <div className="max-w-sm text-xs">
          {i.last_error ? <p className="text-red-700">{i.last_error}</p> : <p className="text-ink-muted">{i.enabled ? 'No recent errors' : 'Disabled'}</p>}
          {!!i.queued && <p className="mt-0.5 text-amber-700">{i.queued} message(s) queued for retry</p>}
        </div>
      ),
    },
    { key: 'checked', header: 'Last checked', cell: (i) => <span className="text-xs" title={formatDateTime(i.last_checked_at)}>{i.last_checked_at ? fromNow(i.last_checked_at) : 'Never'}</span> },
    { key: 'secret', header: 'Credentials', cell: (i) => (i.secret_set ? <Badge tone="green">Set (vault)</Badge> : <Badge tone="amber">Not set</Badge>) },
    {
      key: 'a',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      cell: (i) => (
        <div className="flex justify-end gap-1">
          <Button
            size="sm"
            variant="outline"
            icon={<Activity className="h-3.5 w-3.5" />}
            disabled={readOnly}
            loading={testingId === i.id}
            onClick={() => {
              setTestingId(i.id);
              test.mutate(i, { onSuccess: (r) => (r.ok ? toastOk(r.message) : toastFail(r.message)) });
            }}
          >
            Test
          </Button>
          <Button size="sm" variant="ghost" icon={<Settings2 className="h-3.5 w-3.5" />} disabled={readOnly} onClick={() => setEdit(i)}>
            Configure
          </Button>
        </div>
      ),
    },
  ];
  const unhealthy = (data ?? []).filter((i) => i.status === 'degraded' || i.status === 'failing');
  return (
    <div className="space-y-4">
      {unhealthy.length > 0 && (
        <Alert tone="amber" title={`${unhealthy.length} connection(s) need attention`}>
          Dependent sends are queued and retried with back-off; IT is alerted on prolonged failure.
        </Alert>
      )}
      {readOnly && <Alert tone="blue">You can view integration health. Changing connections needs admin.integrations.manage.</Alert>}
      <DataTable columns={columns} rows={data} rowKey={(i) => i.id} loading={isLoading} error={error ? apiErrorMessage(error) : null} onRetry={() => refetch()} empty={<EmptyState icon={Plug} title="No integrations configured" />} />
      {edit && <IntegrationModal integration={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

// Show the server's test message (success or failure are both 200 responses).
const toastOk = (m: string) => toast.success(m);
const toastFail = (m: string) => toast.error(m);

function IntegrationModal({ integration, onClose }: { integration: Integration; onClose: () => void }) {
  const [provider, setProvider] = useState(integration.provider);
  const [config, setConfig] = useState<Record<string, string>>({ ...integration.config });
  const [enabled, setEnabled] = useState(integration.enabled);
  const [secret, setSecret] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [confirmDisable, setConfirmDisable] = useState(false);
  const save = useAdminMutation(() => integrationApi.update(integration.id, { provider, config, enabled, ...(secret ? { secret } : {}), version: integration.version }), {
    invalidate: [K.integrations],
    success: 'Connection updated — run a test to confirm health',
    onSuccess: onClose,
    onError: setErr,
  });
  const submit = () => (integration.enabled && !enabled ? setConfirmDisable(true) : save.mutate(undefined));
  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={`Configure ${integration.name}`}
      description={titleCase(integration.type)}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={submit}>
            Save
          </Button>
        </>
      }
    >
      <ConflictBanner error={err} invalidate={[K.integrations]} onReload={onClose} />
      <div className="space-y-4">
        <Toggle checked={enabled} onChange={setEnabled} label={enabled ? 'Enabled' : 'Disabled'} />
        <FormGrid>
          <Field label="Provider">
            <Input value={provider} onChange={(e) => setProvider(e.target.value)} />
          </Field>
          {Object.keys(config).map((k) => (
            <Field key={k} label={titleCase(k)}>
              <Input value={config[k]} onChange={(e) => setConfig({ ...config, [k]: e.target.value })} />
            </Field>
          ))}
        </FormGrid>
        <SecretInput label="API key / secret" isSet={integration.secret_set} value={secret} onChange={setSecret} />
        <p className="text-xs text-ink-muted">Non-secret settings are stored as configuration; keys and passwords go only to the secrets vault (secret_ref).</p>
      </div>
      <ConfirmDialog
        open={confirmDisable}
        onClose={() => setConfirmDisable(false)}
        onConfirm={() => save.mutate(undefined)}
        loading={save.isPending}
        tone="danger"
        title={`Disable ${integration.name}?`}
        confirmLabel="Disable"
        message={`Messages and files that depend on this connection (${titleCase(integration.type)}) will be held until it is re-enabled.`}
      />
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Retention                                                           */
/* ------------------------------------------------------------------ */
export function RetentionTab() {
  const { data, isLoading, error, refetch } = useRetention();
  const [edit, setEdit] = useState<RetentionRule | null>(null);
  if (error)
    return (
      <Card>
        <ErrorState message={apiErrorMessage(error)} onRetry={() => refetch()} />
      </Card>
    );
  const columns: Column<RetentionRule>[] = [
    {
      key: 'label',
      header: 'Record type',
      cell: (r) => (
        <div>
          <p className="font-medium text-ink">{r.label}</p>
          <p className="text-xs text-ink-muted">{r.legal_basis}</p>
        </div>
      ),
    },
    { key: 'years', header: 'Keep for', cell: (r) => `${r.retention_years} year(s)` },
    { key: 'trigger', header: 'Counted from', cell: (r) => titleCase(r.trigger.replace('after_', '')) },
    { key: 'action', header: 'Then', cell: (r) => <Badge tone={r.action === 'delete' ? 'red' : r.action === 'anonymise' ? 'purple' : 'blue'}>{titleCase(r.action)}</Badge> },
    { key: 'min', header: 'Statutory minimum', cell: (r) => (r.min_years ? `${r.min_years} yr` : '—') },
    { key: 'active', header: 'Status', cell: (r) => <StatusBadge status={r.active ? 'active' : 'inactive'} tone={r.active ? 'green' : 'gray'} /> },
    {
      key: 'a',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      cell: (r) => (
        <Button size="sm" variant="ghost" onClick={() => setEdit(r)}>
          Edit
        </Button>
      ),
    },
  ];
  return (
    <div className="space-y-4">
      <Alert tone="blue">Archival and anonymisation run as scheduled jobs. Records under legal hold are skipped. Audit logs can be archived but never deleted.</Alert>
      <DataTable columns={columns} rows={data} rowKey={(r) => r.id} loading={isLoading} empty={<EmptyState title="No retention rules" />} />
      {edit && <RetentionModal rule={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function RetentionModal({ rule, onClose }: { rule: RetentionRule; onClose: () => void }) {
  const [years, setYears] = useState(rule.retention_years);
  const [trigger, setTrigger] = useState(rule.trigger);
  const [action, setAction] = useState(rule.action);
  const [active, setActive] = useState(rule.active);
  const [err, setErr] = useState<unknown>(null);
  const [confirm, setConfirm] = useState(false);
  const save = useAdminMutation(() => retentionApi.update(rule.id, { retention_years: years, trigger, action, active, version: rule.version }), {
    invalidate: [K.retention],
    success: 'Retention rule updated',
    quietCodes: ['BELOW_STATUTORY_MINIMUM', 'AUDIT_APPEND_ONLY'],
    onSuccess: onClose,
    onError: (e) => {
      setErr(e);
      setConfirm(false);
    },
  });
  const belowMin = years < rule.min_years;
  const shorter = years < rule.retention_years || (action === 'delete' && rule.action !== 'delete');
  const code = apiErrorCode(err);
  return (
    <Modal
      open
      onClose={onClose}
      title={rule.label}
      description={rule.legal_basis}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={belowMin} loading={save.isPending} onClick={() => (shorter ? setConfirm(true) : save.mutate(undefined))}>
            Save
          </Button>
        </>
      }
    >
      <ConflictBanner error={err} invalidate={[K.retention]} onReload={onClose} />
      {code && code !== 'VERSION_CONFLICT' && (
        <Alert tone="red" className="mb-3">
          {apiErrorMessage(err)}
        </Alert>
      )}
      <FormGrid>
        <Field label="Retention period (years)" error={belowMin ? `Statutory minimum is ${rule.min_years} years` : undefined}>
          <Input type="number" min={0} max={99} value={years} onChange={(e) => setYears(Number(e.target.value))} invalid={belowMin} />
        </Field>
        <Field label="Counted from">
          <Select
            value={trigger}
            onChange={(e) => setTrigger(e.target.value as RetentionRule['trigger'])}
            options={[
              { value: 'after_creation', label: 'Record creation' },
              { value: 'after_exit', label: 'Employee exit' },
              { value: 'after_closure', label: 'Case / requisition closure' },
            ]}
          />
        </Field>
        <Field label="Then">
          <Select
            value={action}
            onChange={(e) => setAction(e.target.value as RetentionRule['action'])}
            options={[
              { value: 'archive', label: 'Archive (cold storage)' },
              { value: 'anonymise', label: 'Anonymise personal data' },
              { value: 'delete', label: 'Delete', disabled: rule.record_type === 'audit_log' },
            ]}
          />
        </Field>
        <div className="flex items-end pb-2">
          <Toggle checked={active} onChange={setActive} label="Rule active" />
        </div>
      </FormGrid>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={() => save.mutate(undefined)}
        loading={save.isPending}
        tone="danger"
        title="Shorten retention?"
        confirmLabel="Apply"
        message={`Records older than ${years} year(s) become eligible for ${action} at the next scheduled run. This cannot be reversed for deleted data.`}
      />
    </Modal>
  );
}
