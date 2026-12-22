import { useMemo, useState } from 'react';
import { Pencil } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, Button, Checkbox, DataTable, EmptyState, Field, FormGrid, Input, Modal, Select, Textarea, type Column } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { SettingsToolbar, Switch } from './parts';
import { useSaveCategory, useTicketCategories, useTicketTeams, type CategoryInput, type TicketCategory, type TicketKind } from './settingsApi';

const KIND_LABEL: Record<TicketKind, string> = { it: 'IT', hr: 'HR', general: 'General', complaint: 'Complaint', feedback: 'Feedback / suggestion' };
const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
const PRIORITY_LABEL: Record<string, string> = { low: 'Low', medium: 'Medium', high: 'High', urgent: 'Urgent' };

function slaText(c: TicketCategory) {
  const h = c.sla_hours?.[c.default_priority];
  if (h == null) return <span className="text-ink-muted">Standard</span>;
  return `${h} h (${PRIORITY_LABEL[c.default_priority] ?? c.default_priority})`;
}

/**
 * Ticket categories of some kinds (helpdesk "issue types", or complaint / feedback categories).
 * Shown inside Company Settings; `title` is the small heading.
 */
export function TicketCategories({ kinds, title }: { kinds: TicketKind[]; title: string }) {
  const { can } = usePermissions();
  const manage = can('admin.master.manage');
  const list = useTicketCategories(kinds);
  const save = useSaveCategory();
  const [q, setQ] = useState('');
  const [info, setInfo] = useState(false);
  const [editing, setEditing] = useState<TicketCategory | 'new' | null>(null);
  // The list endpoint returns active categories only: keep the ones switched off here so they can be switched on again.
  const [switchedOff, setSwitchedOff] = useState<Record<string, TicketCategory>>({});

  const rows = useMemo(() => {
    const live = list.data ?? [];
    const ids = new Set(live.map((c) => c.id));
    const off = Object.values(switchedOff).filter((c) => !ids.has(c.id));
    return [...live, ...off]
      .filter((c) => !q || `${c.code} ${c.name} ${c.subcategories.map((s) => s.name).join(' ')}`.toLowerCase().includes(q.toLowerCase()))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [list.data, switchedOff, q]);

  const toggle = (c: TicketCategory) =>
    save.mutate(
      { id: c.id, active: !c.active },
      {
        onSuccess: (r) =>
          setSwitchedOff((m) => {
            const n = { ...m };
            if (r.active) delete n[r.id];
            else n[r.id] = { ...c, ...r, active: false };
            return n;
          }),
        onError: (e) => toast.error(apiErrorMessage(e)),
      },
    );

  const cols: Column<TicketCategory>[] = [
    { key: 'code', header: 'Code', cell: (c) => <span className="font-mono text-xs">{c.code}</span> },
    {
      key: 'name',
      header: title.toLowerCase().includes('feedback') ? 'Category' : 'Issue type',
      cell: (c) => (
        <div>
          <p className="font-medium text-ink">{c.name}</p>
          {kinds.length > 1 && <p className="text-xs text-ink-muted">{KIND_LABEL[c.kind]}</p>}
        </div>
      ),
    },
    {
      key: 'subs',
      header: 'Sub-categories',
      cell: (c) => (c.subcategories.length ? <span className="line-clamp-2 max-w-xs">{c.subcategories.map((s) => s.name).join(', ')}</span> : <span className="text-ink-muted">—</span>),
    },
    { key: 'sla', header: 'SLA', cell: slaText },
    { key: 'status', header: 'Status', cell: (c) => (c.active ? 'Active' : <span className="text-ink-muted">Inactive</span>) },
    {
      key: 'a',
      header: 'Action',
      cell: (c) => (
        <div className="flex items-center gap-2">
          <Switch on={c.active} label={`${c.active ? 'Switch off' : 'Switch on'} ${c.name}`} disabled={!manage || save.isPending} onChange={() => toggle(c)} />
          {manage && c.active && <Button size="sm" variant="ghost" aria-label={`Edit ${c.name}`} icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEditing(c)} />}
        </div>
      ),
    },
  ];

  return (
    <div>
      <SettingsToolbar
        title={title}
        onAdd={manage ? () => setEditing('new') : undefined}
        info={
          <>
            These are the choices people see when they raise a request. Each one goes to a team, and the SLA sets how many hours the team has to resolve it (by priority).
            Switch one off to stop new requests in it; existing requests are not changed.
          </>
        }
        infoOpen={info}
        onInfo={() => setInfo(!info)}
        search={q}
        onSearch={setQ}
      />
      <DataTable
        columns={cols}
        rows={rows}
        rowKey={(c) => c.id}
        loading={list.isLoading}
        error={list.error ? apiErrorMessage(list.error) : null}
        onRetry={list.refetch}
        empty={<EmptyState title="Nothing added yet" action={manage ? <Button onClick={() => setEditing('new')}>Add New</Button> : undefined} />}
      />
      {editing && <CategoryModal kinds={kinds} category={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function CategoryModal({ kinds, category, onClose }: { kinds: TicketKind[]; category: TicketCategory | null; onClose: () => void }) {
  const teams = useTicketTeams();
  const save = useSaveCategory();
  const [code, setCode] = useState(category?.code ?? '');
  const [name, setName] = useState(category?.name ?? '');
  const [kind, setKind] = useState<TicketKind>(category?.kind ?? kinds[0]!);
  const [team, setTeam] = useState(category?.team_code ?? '');
  const [subs, setSubs] = useState((category?.subcategories ?? []).map((s) => s.name).join('\n'));
  const [priority, setPriority] = useState(category?.default_priority ?? 'medium');
  const [sla, setSla] = useState<Record<string, string>>(
    Object.fromEntries(
      PRIORITIES.map((p) => {
        const h = category?.sla_hours?.[p];
        return [p, h == null ? '' : String(h)];
      }),
    ),
  );
  const [hrPrivate, setHrPrivate] = useState(category?.hr_private ?? false);
  const [anonymous, setAnonymous] = useState(category?.allow_anonymous ?? true);
  const err = save.error;
  const codeOk = /^[A-Za-z0-9_-]{2,30}$/.test(code.trim());
  const valid = name.trim().length >= 2 && !!team && (!!category || codeOk);
  const isCase = kind === 'complaint' || kind === 'feedback';
  const teamOptions = (teams.data ?? []).filter((t) => t.active !== false || t.code === team).map((t) => ({ value: t.code, label: `${t.name}${t.private ? ' (private)' : ''}` }));

  const submit = () => {
    const sla_hours = Object.fromEntries(
      Object.entries(sla)
        .filter(([, v]) => v.trim() !== '' && Number(v) > 0)
        .map(([k, v]) => [k, Number(v)]),
    );
    const prev = new Map((category?.subcategories ?? []).map((s) => [s.name, s]));
    const body: CategoryInput = {
      code: code.trim().toUpperCase(),
      name: name.trim(),
      kind,
      team_code: team,
      subcategories: subs
        .split(/\n|,/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => prev.get(s) ?? { code: s, name: s }),
      default_priority: priority,
      sla_hours: Object.keys(sla_hours).length ? sla_hours : null,
      hr_private: kind === 'hr' && hrPrivate,
      allow_anonymous: anonymous,
    };
    save.mutate(category ? { id: category.id, ...body } : body, { onSuccess: onClose });
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={category ? `Edit ${category.name}` : 'Add New'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={!valid} onClick={submit}>
            Save
          </Button>
        </>
      }
    >
      <FormGrid>
        <Field label="Code" required hint="2-30 letters, digits, - or _" error={apiErrorCode(err) === 'DUPLICATE_CODE' ? 'This code is already used' : undefined}>
          <Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} disabled={!!category} maxLength={30} placeholder="e.g. PAYROLL" />
        </Field>
        <Field label="Name" required>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="e.g. Payroll query" autoFocus />
        </Field>
        {kinds.length > 1 && (
          <Field label="Kind" required>
            <Select value={kind} onChange={(e) => setKind(e.target.value as TicketKind)} disabled={!!category} options={kinds.map((k) => ({ value: k, label: KIND_LABEL[k] }))} />
          </Field>
        )}
        <Field label="Handled by team" required hint={teams.error ? apiErrorMessage(teams.error) : undefined}>
          <Select value={team} onChange={(e) => setTeam(e.target.value)} placeholder={teams.isLoading ? 'Loading…' : 'Select team'} options={teamOptions} />
        </Field>
        <Field label="Default priority">
          <Select value={priority} onChange={(e) => setPriority(e.target.value)} options={PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABEL[p]! }))} />
        </Field>
        <Field label="Sub-categories" hint="One per line" className="sm:col-span-2">
          <Textarea value={subs} onChange={(e) => setSubs(e.target.value)} rows={3} placeholder={'e.g.\nSalary not credited\nPayslip correction'} />
        </Field>
        <div className="sm:col-span-2">
          <p className="mb-1.5 text-xs font-medium text-ink-soft">SLA: hours to resolve, by priority (leave empty for the standard time)</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {PRIORITIES.map((p) => (
              <label key={p} className="text-xs text-ink-muted">
                {PRIORITY_LABEL[p]}
                <Input type="number" min={1} value={sla[p]} onChange={(e) => setSla({ ...sla, [p]: e.target.value })} className="mt-1 w-full" />
              </label>
            ))}
          </div>
        </div>
        {kind === 'hr' && <Checkbox className="sm:col-span-2" checked={hrPrivate} onChange={(e) => setHrPrivate(e.target.checked)} label="HR-private: only a private team sees these requests" />}
        {isCase && <Checkbox className="sm:col-span-2" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} label="Allow people to submit without their name" />}
      </FormGrid>
      {err && apiErrorCode(err) !== 'DUPLICATE_CODE' && (
        <Alert tone="red" className="mt-3">
          {apiErrorMessage(err)}
        </Alert>
      )}
    </Modal>
  );
}
