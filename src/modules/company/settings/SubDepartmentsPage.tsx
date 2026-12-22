import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Alert, Button, DataTable, EmptyState, Field, FormGrid, Input, Modal, Select, type Column } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { titleCase } from '@/lib/utils';
import { SettingsToolbar, Switch } from './parts';
import { useAllDepartments, useOrgFacilities, useSaveDepartment, type Dept } from './settingsApi';

const DEPT_TYPES = ['ward', 'icu', 'ot', 'emergency', 'opd', 'radiology', 'lab', 'pharmacy', 'admin', 'support', 'nursing', 'medical', 'other'].map((v) => ({
  value: v,
  label: ['icu', 'ot', 'opd'].includes(v) ? v.toUpperCase() : titleCase(v),
}));

/** Company Settings → Company → Sub departments: departments that sit under another department. */
export default function SubDepartmentsPage() {
  const { can } = usePermissions();
  const manage = can('org.edit');
  const depts = useAllDepartments();
  const facs = useOrgFacilities();
  const save = useSaveDepartment();
  const [q, setQ] = useState('');
  const [info, setInfo] = useState(false);
  const [adding, setAdding] = useState(false);
  const byId = useMemo(() => new Map((depts.data ?? []).map((d) => [d.id, d])), [depts.data]);
  const facName = new Map((facs.data ?? []).map((f) => [f.id, f.name]));
  const multiFacility = (facs.data?.length ?? 0) > 1;
  const rows = (depts.data ?? [])
    .filter((d) => d.parent_department_id)
    .filter((d) => !q || `${d.code} ${d.name} ${byId.get(d.parent_department_id ?? '')?.name ?? ''}`.toLowerCase().includes(q.toLowerCase()));

  const toggle = (d: Dept) =>
    save.mutate(
      { id: d.id, version: d.version, active: !d.active },
      { onSuccess: () => toast.success(`${d.name} switched ${d.active ? 'off' : 'on'}`), onError: (e) => toast.error(apiErrorMessage(e)) },
    );

  const cols: Column<Dept>[] = [
    { key: 'code', header: 'Code', cell: (d) => <span className="font-mono text-xs">{d.code}</span> },
    {
      key: 'name',
      header: 'Sub department',
      cell: (d) => (
        <div>
          <p className="font-medium text-ink">{d.name}</p>
          {multiFacility && <p className="text-xs text-ink-muted">{facName.get(d.facility_id) ?? ''}</p>}
        </div>
      ),
    },
    { key: 'parent', header: 'Parent department', cell: (d) => byId.get(d.parent_department_id ?? '')?.name ?? '—' },
    { key: 'status', header: 'Status', cell: (d) => (d.active ? 'Active' : <span className="text-ink-muted">Inactive</span>) },
    {
      key: 'a',
      header: 'Action',
      cell: (d) => <Switch on={d.active} label={`${d.active ? 'Switch off' : 'Switch on'} ${d.name}`} disabled={!manage || save.isPending} onChange={() => toggle(d)} />,
    },
  ];

  return (
    <div>
      <SettingsToolbar
        title="Sub departments"
        onAdd={manage ? () => setAdding(true) : undefined}
        info={
          <>
            A sub department is a unit inside a department, for example NICU under Paediatrics. Employees can be placed in a sub department like any department. A sub department
            with employees in it cannot be switched off; move them first.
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
        rowKey={(d) => d.id}
        loading={depts.isLoading}
        error={depts.error ? apiErrorMessage(depts.error) : null}
        onRetry={depts.refetch}
        empty={<EmptyState title="No sub departments yet" description="Add one and choose the department it belongs to." action={manage ? <Button onClick={() => setAdding(true)}>Add New</Button> : undefined} />}
      />
      {adding && <AddModal departments={depts.data ?? []} onClose={() => setAdding(false)} />}
    </div>
  );
}

function AddModal({ departments, onClose }: { departments: Dept[]; onClose: () => void }) {
  const save = useSaveDepartment();
  const facs = useOrgFacilities();
  const [parent, setParent] = useState('');
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [type, setType] = useState('');
  const parentDept = departments.find((d) => d.id === parent);
  const facName = new Map((facs.data ?? []).map((f) => [f.id, f.name]));
  const multi = new Set(departments.map((d) => d.facility_id)).size > 1;
  const parentOptions = departments
    .filter((d) => d.active)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((d) => ({ value: d.id, label: multi ? `${d.name} · ${facName.get(d.facility_id) ?? ''}` : d.name }));
  const codeOk = /^[A-Za-z0-9_-]{2,20}$/.test(code.trim());
  const valid = !!parentDept && name.trim().length >= 2 && codeOk;
  const err = save.error;
  const fe = (err as { response?: { data?: { error?: { field_errors?: Record<string, string> } } } } | null)?.response?.data?.error?.field_errors ?? {};

  return (
    <Modal
      open
      onClose={onClose}
      title="Add sub department"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={save.isPending}
            disabled={!valid}
            onClick={() =>
              parentDept &&
              save.mutate(
                { name: name.trim(), code: code.trim().toUpperCase(), facility_id: parentDept.facility_id, type: type || parentDept.type || 'other', parent_department_id: parentDept.id },
                {
                  onSuccess: () => {
                    toast.success(`${name.trim()} added`);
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
      <FormGrid>
        <Field label="Parent department" required className="sm:col-span-2">
          <Select value={parent} onChange={(e) => setParent(e.target.value)} placeholder="Select department" options={parentOptions} />
        </Field>
        <Field label="Sub department name" required error={fe.name}>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="e.g. NICU" />
        </Field>
        <Field label="Code" required hint="2-20 letters, digits, - or _" error={apiErrorCode(err) === 'DUPLICATE_CODE' || apiErrorCode(err) === 'DUPLICATE' ? 'This code is already used in this location' : fe.code}>
          <Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={20} placeholder="e.g. NICU" />
        </Field>
        <Field label="Type" hint="Same as the parent when left empty" className="sm:col-span-2">
          <Select value={type} onChange={(e) => setType(e.target.value)} placeholder={parentDept ? `Same as parent (${titleCase(parentDept.type)})` : 'Same as parent'} options={DEPT_TYPES} />
        </Field>
      </FormGrid>
      {err && !fe.name && !fe.code && (
        <Alert tone="red" className="mt-3">
          {apiErrorMessage(err)}
        </Alert>
      )}
    </Modal>
  );
}
