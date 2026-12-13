import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Archive, Download, FileSpreadsheet, Landmark, Package, ScrollText, ShieldCheck } from 'lucide-react';
import { Badge, Button, Card, CardHeader, Checkbox, DataTable, EmptyState, Field, FormGrid, Input, Modal, PageHeader, ProgressBar, Select, StatusBadge } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { toOptions, useDepartments, useFacilities } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { downloadText, formatDate, formatDateTime, toCsv } from '@/lib/utils';
import { exportPack, useAuditPacks, useCompilePack } from '../api';
import type { AuditPack } from '../types';
import { PACK_SCOPES, today } from '../components/status';

function CompileModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const facilities = useFacilities();
  const [f, setF] = useState({ name: '', standard: 'NABH', facility_id: '', department_id: '', as_of: today(), scope: ['credential_register', 'training_records', 'acknowledgements'] as string[] });
  const depts = useDepartments(f.facility_id || undefined);
  const compile = useCompilePack();
  const [err, setErr] = useState<Record<string, string>>({});
  useEffect(() => {
    if (open) setErr({});
  }, [open]);
  const submit = () => {
    const e: Record<string, string> = {};
    if (!f.facility_id) e.facility_id = 'Choose a facility';
    if (!f.as_of || f.as_of > today()) e.as_of = 'As-of date cannot be in the future';
    if (!f.scope.length) e.scope = 'Pick at least one register';
    setErr(e);
    if (Object.keys(e).length) return;
    compile.mutate({ ...f, department_id: f.department_id || undefined, name: f.name || undefined }, { onSuccess: onClose });
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title="Compile audit pack"
      description="Point-in-time and snapshot-based, so the same pack can be reproduced later. The export is audited."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={<Package className="h-4 w-4" />} onClick={submit} loading={compile.isPending}>
            Compile
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FormGrid>
          <Field label="Pack name" className="sm:col-span-2">
            <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. NABH surveillance — HRM chapter" />
          </Field>
          <Field label="Standard">
            <Select value={f.standard} onChange={(e) => setF({ ...f, standard: e.target.value })} options={[{ value: 'NABH', label: 'NABH' }, { value: 'JCI', label: 'JCI' }, { value: 'Internal', label: 'Internal audit' }]} />
          </Field>
          <Field label="As of" required error={err.as_of}>
            <Input type="date" max={today()} value={f.as_of} onChange={(e) => setF({ ...f, as_of: e.target.value })} />
          </Field>
          <Field label="Facility" required error={err.facility_id}>
            <Select value={f.facility_id} onChange={(e) => setF({ ...f, facility_id: e.target.value, department_id: '' })} options={toOptions(facilities.data)} placeholder="Select facility" />
          </Field>
          <Field label="Department">
            <Select value={f.department_id} onChange={(e) => setF({ ...f, department_id: e.target.value })} options={toOptions(depts.data)} placeholder="Whole facility" />
          </Field>
        </FormGrid>
        <fieldset>
          <legend className="mb-1.5 text-xs font-medium text-ink-soft">Scope</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {PACK_SCOPES.map((s) => (
              <Checkbox key={s.value} label={s.label} checked={f.scope.includes(s.value)} onChange={(e) => setF({ ...f, scope: e.target.checked ? [...f.scope, s.value] : f.scope.filter((x) => x !== s.value) })} />
            ))}
          </div>
          {err.scope && <p className="mt-1 text-xs text-red-600">{err.scope}</p>}
        </fieldset>
      </div>
    </Modal>
  );
}

export function AuditPacksPage() {
  const q = useAuditPacks();
  const [open, setOpen] = useState(false);
  const download = async (p: AuditPack) => {
    await exportPack(p.id).catch(() => undefined);
    downloadText(
      `${p.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-manifest.csv`,
      toCsv(
        p.files.map((f) => ({ file: f.name, records: f.records, description: f.description, as_of: p.as_of, facility: p.facility_name })),
        [{ key: 'file', label: 'File' }, { key: 'records', label: 'Records' }, { key: 'description', label: 'Description' }, { key: 'as_of', label: 'As of' }, { key: 'facility', label: 'Facility' }],
      ),
    );
  };
  return (
    <div>
      <PageHeader
        title="Audit packs"
        subtitle="NABH / JCI evidence packs: credentials, training, acknowledgements, rosters and policies as of a date."
        actions={
          <Button icon={<Package className="h-4 w-4" />} onClick={() => setOpen(true)}>
            New audit pack
          </Button>
        }
      />
      <DataTable
        rows={q.data}
        rowKey={(p) => p.id}
        loading={q.isLoading}
        error={q.error ? apiErrorMessage(q.error) : null}
        onRetry={() => q.refetch()}
        empty={<EmptyState icon={Archive} title="No audit packs yet" action={<Button onClick={() => setOpen(true)}>Compile the first pack</Button>} />}
        columns={[
          { key: 'n', header: 'Pack', cell: (p) => <div><p className="font-medium text-ink">{p.name}</p><p className="text-xs text-ink-muted">{p.facility_name}{p.department_name ? ` · ${p.department_name}` : ''}</p></div> },
          { key: 's', header: 'Standard', cell: (p) => <Badge tone="blue">{p.standard}</Badge> },
          { key: 'a', header: 'As of', cell: (p) => formatDate(p.as_of) },
          {
            key: 'st',
            header: 'Status',
            cell: (p) =>
              p.status === 'ready' ? (
                <StatusBadge status="completed" label="Ready" />
              ) : (
                <div className="w-36">
                  <StatusBadge status="in_progress" label={p.status === 'queued' ? 'Queued' : `Compiling ${p.progress}%`} />
                  <div className="mt-1">
                    <ProgressBar value={p.progress} label="Compile progress" />
                  </div>
                </div>
              ),
          },
          { key: 'f', header: 'Contents', cell: (p) => (p.files.length ? <ul className="text-xs">{p.files.map((f) => <li key={f.name}>{f.name} <span className="text-ink-muted">({f.records})</span></li>)}</ul> : <span className="text-xs text-ink-muted">{p.scope.length} register(s)</span>) },
          { key: 'c', header: 'Created', cell: (p) => <div><p>{p.created_by_name}</p><p className="text-xs text-ink-muted">{formatDateTime(p.created_at)}</p></div> },
          {
            key: 'd',
            header: '',
            cell: (p) => (
              <Button size="sm" variant="outline" icon={<Download className="h-3.5 w-3.5" />} disabled={p.status !== 'ready'} onClick={() => download(p)}>
                Download list
              </Button>
            ),
          },
        ]}
      />
      <CompileModal open={open} onClose={() => setOpen(false)} />
    </div>
  );
}

/** Statutory & compliance registers — links to the governed reports (Payroll owns the statutory data). */
export function RegistersPage() {
  const { can } = usePermissions();
  const statutory = [
    { key: 'stat_pf', title: 'PF register (ECR)', desc: 'Provident Fund contributions by employee for the pay period' },
    { key: 'stat_esi', title: 'ESI register', desc: 'ESI contributions for eligible employees' },
    { key: 'stat_pt', title: 'Professional Tax register', desc: 'PT deductions by state slab' },
    { key: 'stat_tds', title: 'TDS register', desc: 'Tax deducted at source (Form 24Q basis)' },
  ];
  const compliance = [
    { to: '/reports/comp_credential_expiry', title: 'Credential expiry register', desc: 'Valid / expiring / expired / restricted by facility & department', icon: ShieldCheck },
    { to: '/reports/comp_mandatory_docs', title: 'Mandatory-document compliance', desc: 'Who holds / is missing each required document', icon: ScrollText },
    { to: '/reports/comp_training', title: 'Mandatory-training compliance', desc: 'Completion & expiry per role; flags fitness-to-work gaps', icon: FileSpreadsheet },
    { to: '/compliance/fitness-blocks', title: 'Fitness-to-work blocks', desc: 'Active & historical, reason, raised/cleared', icon: ShieldCheck },
    ...(can('compliance.esign') ? [{ to: '/compliance/signatures?tab=campaigns', title: 'Acknowledgement status', desc: 'Completion per policy campaign', icon: ScrollText }] : []),
  ];
  return (
    <div>
      <PageHeader title="Registers" subtitle="Statutory registers are produced by Payroll after each run; compliance registers are live and reconcile with Reports." />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Statutory registers" subtitle="Locked templates from the payroll run — read-only here" />
          <ul className="divide-y divide-slate-100">
            {statutory.map((s) => (
              <li key={s.key} className="flex items-center justify-between gap-3 py-3">
                <div className="flex items-start gap-3">
                  <Landmark className="mt-0.5 h-4 w-4 text-brand-600" aria-hidden />
                  <div>
                    <p className="text-sm font-medium text-ink">{s.title}</p>
                    <p className="text-xs text-ink-muted">{s.desc}</p>
                  </div>
                </div>
                {can(['reports.view']) && can(['payroll.view']) ? (
                  <Link to={`/reports/${s.key}`} className="text-sm font-medium text-brand-700 hover:underline">
                    Open →
                  </Link>
                ) : (
                  <span className="text-xs text-ink-muted" title="Requires payroll report access">No access</span>
                )}
              </li>
            ))}
          </ul>
        </Card>
        <Card>
          <CardHeader title="Compliance registers" subtitle="Live, scoped to your access, with drill-down to evidence" />
          <ul className="divide-y divide-slate-100">
            {compliance.map((s) => (
              <li key={s.to} className="flex items-center justify-between gap-3 py-3">
                <div className="flex items-start gap-3">
                  <s.icon className="mt-0.5 h-4 w-4 text-brand-600" aria-hidden />
                  <div>
                    <p className="text-sm font-medium text-ink">{s.title}</p>
                    <p className="text-xs text-ink-muted">{s.desc}</p>
                  </div>
                </div>
                <Link to={s.to} className="text-sm font-medium text-brand-700 hover:underline">
                  Open →
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}
