import { useEffect, useState } from 'react';
import { Plus, Save, X } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { refreshSession } from '@/auth/api';
import { Alert, Badge, Button, Card, CardHeader, Checkbox, ErrorState, Field, Input, PageHeader, Skeleton, Tabs } from '@/components/ui';
import { apiErrorMessage, http } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { cn } from '@/lib/utils';
import { companyKeys, useAccessRules, type AccessRules, type RulesView } from '../api';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const STATES = [
  { key: 'suspended', label: 'Suspended', hint: 'Signed out while the suspension lasts' },
  { key: 'separated', label: 'Left the company', hint: 'Ends access immediately. Without this, access ends at the time approved in the separation.' },
  { key: 'on_notice', label: 'Serving notice', hint: 'Employees who resigned and are still working' },
  { key: 'probation', label: 'On probation', hint: 'New employees who are not confirmed yet' },
];
const IP = /^(\d{1,3}(\.\d{1,3}){3}|[0-9a-f:]+:[0-9a-f:]*)(\/\d{1,3})?$/i;

const without = (list: string[], v: string) => list.filter((x) => x !== v);
const flip = (list: string[], v: string) => (list.includes(v) ? without(list, v) : [...list, v]);

export default function AccessRulesPage() {
  const q = useAccessRules();
  const qc = useQueryClient();
  const [tab, setTab] = useState('modules');
  const [r, setR] = useState<AccessRules | null>(null);
  useEffect(() => {
    if (q.data) setR(structuredClone(q.data.rules));
  }, [q.data]);
  const save = useApiMutation(async () => (await http.put<RulesView>('/company/access-rules', r)).data, {
    success: 'Access rules saved. They apply immediately.',
    onSuccess: (v) => {
      qc.setQueryData(companyKeys.rules, v);
      void refreshSession();
    },
  });
  if (q.error)
    return (
      <Card>
        <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
      </Card>
    );
  if (!q.data || !r) return <Skeleton className="h-96 w-full" />;
  const dirty = JSON.stringify(r) !== JSON.stringify(q.data.rules);
  const set = (patch: Partial<AccessRules>) => setR({ ...r, ...patch });
  const windowInvalid = r.login_window.enabled && !r.login_window.days.length;
  return (
    <div>
      <PageHeader
        title="Access Rules"
        subtitle="Decide what your employees can open, what they can do and when they can sign in. Company Admins are never restricted."
        actions={
          <>
            {dirty && (
              <Button variant="outline" onClick={() => setR(structuredClone(q.data.rules))}>
                Discard
              </Button>
            )}
            <Button icon={<Save className="h-4 w-4" />} disabled={!dirty || windowInvalid} loading={save.isPending} onClick={() => save.mutate()}>
              Save rules
            </Button>
          </>
        }
      />
      <Tabs
        className="mb-5 rounded-t-xl bg-white px-3"
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'modules', label: 'Modules' },
          { key: 'roles', label: 'Access by role' },
          { key: 'actions', label: 'Employee actions' },
          { key: 'login', label: 'Sign-in rules' },
        ]}
      />
      {tab === 'modules' && <Modules view={q.data} r={r} set={set} />}
      {tab === 'roles' && <Roles view={q.data} r={r} set={set} />}
      {tab === 'actions' && (
        <Card>
          <CardHeader title="What employees can do themselves" subtitle="Untick an action to take it away from everybody except Company Admins. HR can still do it for them." />
          <div className="grid gap-3 sm:grid-cols-2">
            {q.data.restrictable.map((a) => (
              <Checkbox key={a.key} checked={!r.employee_restrictions.includes(a.key)} onChange={() => set({ employee_restrictions: flip(r.employee_restrictions, a.key) })} label={a.label} />
            ))}
          </div>
        </Card>
      )}
      {tab === 'login' && <SignIn r={r} set={set} invalid={windowInvalid} />}
    </div>
  );
}

interface PartProps {
  r: AccessRules;
  set: (patch: Partial<AccessRules>) => void;
}

function Modules({ view, r, set }: PartProps & { view: RulesView }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {view.modules.map((m) => {
        const on = m.always_on || (m.subscribed && !r.disabled_modules.includes(m.key));
        const locked = m.always_on || !m.subscribed;
        return (
          <Card key={m.key} className={cn(!m.subscribed && 'bg-slate-50')}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-sm font-semibold">{m.name}</p>
                <p className="mt-0.5 text-xs text-ink-muted">{m.description}</p>
              </div>
              {locked ? (
                <Badge tone={m.always_on ? 'green' : 'gray'}>{m.always_on ? 'Always on' : 'Not in your plan'}</Badge>
              ) : (
                <button type="button" role="switch" aria-checked={on} aria-label={m.name} onClick={() => set({ disabled_modules: flip(r.disabled_modules, m.key) })} className={cn('relative h-6 w-11 shrink-0 rounded-full transition-colors', on ? 'bg-brand-600' : 'bg-slate-300')}>
                  <span className={cn('absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform', on && 'translate-x-5')} />
                </button>
              )}
            </div>
          </Card>
        );
      })}
    </div>
  );
}

function Roles({ view, r, set }: PartProps & { view: RulesView }) {
  const modules = view.modules.filter((m) => !m.always_on && m.subscribed && !r.disabled_modules.includes(m.key));
  const toggle = (role: string, module: string) => set({ role_blocks: { ...r.role_blocks, [role]: flip(r.role_blocks[role] ?? [], module) } });
  return (
    <Card padded={false}>
      <div className="p-5 pb-3">
        <CardHeader className="mb-0" title="Which role can open which module" subtitle="A tick means the role can open the module. What it can do inside still depends on the role's permissions. People with several roles keep a module if one of their roles allows it." />
      </div>
      <div className="max-h-[65vh] overflow-auto">
        <table className="min-w-full text-sm">
          <thead className="sticky top-0 z-10 bg-slate-50">
            <tr>
              <th scope="col" className="sticky left-0 bg-slate-50 px-4 py-3 text-left text-xs font-semibold text-ink-muted">
                Role
              </th>
              {modules.map((m) => (
                <th key={m.key} scope="col" className="px-3 py-3 text-center text-xs font-semibold text-ink-muted">
                  {m.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {view.roles.map((role) => (
              <tr key={role.code}>
                <th scope="row" className="sticky left-0 whitespace-nowrap bg-white px-4 py-2.5 text-left font-medium">
                  {role.name}
                </th>
                {modules.map((m) => (
                  <td key={m.key} className="px-3 py-2.5 text-center">
                    <input type="checkbox" className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500" aria-label={`${role.name}: ${m.name}`} checked={!(r.role_blocks[role.code] ?? []).includes(m.key)} onChange={() => toggle(role.code, m.key)} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function SignIn({ r, set, invalid }: PartProps & { invalid: boolean }) {
  const [ip, setIp] = useState('');
  const w = r.login_window;
  const setW = (patch: Partial<typeof w>) => set({ login_window: { ...w, ...patch } });
  const badIp = !!ip && !IP.test(ip.trim());
  const add = () => {
    const v = ip.trim();
    if (!v || badIp) return;
    set({ allowed_ips: [...without(r.allowed_ips, v), v] });
    setIp('');
  };
  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader title="Who cannot sign in" subtitle="Based on employment status" />
        <div className="space-y-3">
          {STATES.map((s) => (
            <div key={s.key}>
              <Checkbox checked={r.blocked_states.includes(s.key)} onChange={() => set({ blocked_states: flip(r.blocked_states, s.key) })} label={<span className="text-ink">{s.label}</span>} />
              <p className="pl-6 text-xs text-ink-muted">{s.hint}</p>
            </div>
          ))}
        </div>
      </Card>
      <div className="space-y-4">
        <Card>
          <CardHeader title="Sign-in hours" subtitle="Night shifts can cross midnight, for example 18:00 to 08:00." />
          <Checkbox checked={w.enabled} onChange={(e) => setW({ enabled: e.target.checked })} label="Allow sign-in only during these hours" />
          {w.enabled && (
            <div className="mt-4 space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <Field label="From" htmlFor="lw-s">
                  <Input id="lw-s" type="time" value={w.start} onChange={(e) => e.target.value && setW({ start: e.target.value })} />
                </Field>
                <Field label="To" htmlFor="lw-e">
                  <Input id="lw-e" type="time" value={w.end} onChange={(e) => e.target.value && setW({ end: e.target.value })} />
                </Field>
              </div>
              <Field label="Days" error={invalid ? 'Choose at least one day' : undefined}>
                <div className="flex flex-wrap gap-3">
                  {DAYS.map((d, i) => (
                    <Checkbox key={d} label={d} checked={w.days.includes(i)} onChange={() => setW({ days: w.days.includes(i) ? w.days.filter((x) => x !== i) : [...w.days, i].sort() })} />
                  ))}
                </div>
              </Field>
            </div>
          )}
        </Card>
        <Card>
          <CardHeader title="Allowed networks" subtitle="Leave empty to allow sign-in from anywhere" />
          <Field error={badIp ? 'Enter an address such as 203.0.113.10 or a range such as 203.0.113.0/24' : undefined}>
            <div className="flex gap-2">
              <Input aria-label="IP address or range" placeholder="203.0.113.0/24" value={ip} onChange={(e) => setIp(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), add())} />
              <Button variant="outline" icon={<Plus className="h-4 w-4" />} disabled={!ip || badIp} onClick={add}>
                Add
              </Button>
            </div>
          </Field>
          {r.allowed_ips.length > 0 && (
            <>
              <ul className="mt-3 flex flex-wrap gap-2">
                {r.allowed_ips.map((v) => (
                  <li key={v} className="inline-flex items-center gap-1 rounded-full bg-slate-100 py-1 pl-3 pr-1 text-sm">
                    {v}
                    <button type="button" aria-label={`Remove ${v}`} onClick={() => set({ allowed_ips: without(r.allowed_ips, v) })} className="rounded-full p-1 hover:bg-slate-200">
                      <X className="h-3 w-3" />
                    </button>
                  </li>
                ))}
              </ul>
              <Alert tone="amber" className="mt-3">
                Employees outside these networks cannot sign in, including from home and on mobile data.
              </Alert>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}
