import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Alert, Badge, Button, DataTable, EmptyState, Field, Input, Modal, Textarea, type Column } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { EMPLOYMENT_TYPE_LABEL } from '@/modules/core-hr/types';
import { SettingsToolbar, Switch } from './parts';
import { useEmploymentTypeValues, useSaveEmploymentType, type MasterValue } from './settingsApi';

interface Row {
  code: string;
  label: string;
  description?: string | null;
  builtIn: boolean;
  active: boolean;
  master: MasterValue | null;
}

/** Company Settings → Employee → Employee types: built-in employment types plus the company's own. */
export default function EmployeeTypesPage() {
  const { can } = usePermissions();
  const manage = can('admin.master.manage');
  const values = useEmploymentTypeValues();
  const save = useSaveEmploymentType();
  const [q, setQ] = useState('');
  const [info, setInfo] = useState(false);
  const [adding, setAdding] = useState(false);

  const all = useMemo<Row[]>(() => {
    const masters = values.data ?? [];
    const byCode = new Map(masters.map((m) => [m.code.toLowerCase(), m]));
    const builtIn = Object.entries(EMPLOYMENT_TYPE_LABEL).map(([code, label]) => {
      const m = byCode.get(code) ?? null;
      return { code, label, description: null, builtIn: true, active: !m || m.active, master: m };
    });
    const added = masters
      // older list values that only re-describe a built-in type (e.g. PERM "Permanent") are not separate types
      .filter((m) => !(m.code.toLowerCase() in EMPLOYMENT_TYPE_LABEL) && !Object.keys(EMPLOYMENT_TYPE_LABEL).some((c) => c.replace(/_/g, ' ') === m.label.trim().toLowerCase()))
      .map((m) => ({ code: m.code.toLowerCase(), label: m.label, description: m.description, builtIn: false, active: m.active, master: m }));
    return [...builtIn, ...added];
  }, [values.data]);
  const rows = all.filter((r) => !q || `${r.code} ${r.label}`.toLowerCase().includes(q.toLowerCase()));

  const toggle = (r: Row) => {
    const next = !r.active;
    const done = { onSuccess: () => toast.success(`${r.label} switched ${next ? 'on' : 'off'}`), onError: (e: unknown) => toast.error(apiErrorMessage(e)) };
    if (r.master) save.mutate({ id: r.master.id, version: r.master.version, active: next }, done);
    // A built-in type is switched off by a company value with the same code that is inactive.
    else save.mutate({ code: r.code.toUpperCase(), label: r.label, description: 'Built-in type switched off for this company', active: false }, done);
  };

  const cols: Column<Row>[] = [
    { key: 'code', header: 'Code', cell: (r) => <span className="font-mono text-xs">{r.code.toUpperCase()}</span> },
    {
      key: 'label',
      header: 'Employee type',
      cell: (r) => (
        <div>
          <p className="font-medium text-ink">{r.label}</p>
          {r.description && !r.builtIn && <p className="text-xs text-ink-muted">{r.description}</p>}
        </div>
      ),
    },
    { key: 'src', header: 'Source', cell: (r) => (r.builtIn ? <Badge>Built-in</Badge> : <Badge tone="blue">Added</Badge>) },
    { key: 'status', header: 'Status', cell: (r) => (r.active ? 'Active' : <span className="text-ink-muted">Inactive</span>) },
    {
      key: 'a',
      header: 'Action',
      cell: (r) => <Switch on={r.active} label={`${r.active ? 'Switch off' : 'Switch on'} ${r.label}`} disabled={!manage || save.isPending} onChange={() => toggle(r)} />,
    },
  ];

  return (
    <div>
      <SettingsToolbar
        title="Employee types"
        onAdd={manage ? () => setAdding(true) : undefined}
        info={
          <>
            The types offered when an employee is added (permanent, contract…). The built-in types are always there; switch one off if your company does not use it. Add your own
            types with + Add New. A switched-off type cannot be given to new employees; people who already have it keep it.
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
        rowKey={(r) => r.code}
        loading={values.isLoading}
        error={values.error ? apiErrorMessage(values.error) : null}
        onRetry={values.refetch}
        empty={<EmptyState title="No employee types match" />}
      />
      {adding && <AddTypeModal existing={all.map((r) => r.code)} onClose={() => setAdding(false)} />}
    </div>
  );
}

function AddTypeModal({ existing, onClose }: { existing: string[]; onClose: () => void }) {
  const save = useSaveEmploymentType();
  const [code, setCode] = useState('');
  const [label, setLabel] = useState('');
  const [description, setDescription] = useState('');
  const c = code.trim().toUpperCase();
  const taken = existing.includes(c.toLowerCase());
  const codeErr = taken ? 'This code is already used' : apiErrorCode(save.error) === 'DUPLICATE' || apiErrorCode(save.error) === 'DUPLICATE_CODE' ? 'This code is already used' : undefined;
  const valid = /^[A-Z][A-Z0-9_]{1,29}$/.test(c) && !taken && label.trim().length >= 2;
  return (
    <Modal
      open
      onClose={onClose}
      title="Add employee type"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={save.isPending}
            disabled={!valid}
            onClick={() =>
              save.mutate(
                { code: c, label: label.trim(), description: description.trim() || null },
                {
                  onSuccess: () => {
                    toast.success(`${label.trim()} added`);
                    onClose();
                  },
                },
              )
            }
          >
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Code" required hint="Letters, digits or _ , e.g. PART_TIME" error={codeErr}>
          <Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/\s+/g, '_'))} maxLength={30} placeholder="PART_TIME" autoFocus />
        </Field>
        <Field label="Employee type" required>
          <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} placeholder="e.g. Part time" />
        </Field>
        <Field label="Description">
          <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} maxLength={200} />
        </Field>
        {save.error && !codeErr && <Alert tone="red">{apiErrorMessage(save.error)}</Alert>}
      </div>
    </Modal>
  );
}
