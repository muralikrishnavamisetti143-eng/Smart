import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { BarChart3, Eye, Save, Share2, Table2, X } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, Checkbox, DataTable, EmptyState, Field, FormGrid, Input, Modal, PageHeader, Select, Skeleton, Textarea } from '@/components/ui';
import { ROLE_LABELS, type RoleCode } from '@/auth/rbac';
import { employeeOptions, toOptions, useDepartments, useEmployeeOptions, useFacilities } from '@/api/lookups';
import { useDatasets, usePreview, useSaveAdhoc, useShareReport } from '../api';
import type { AdhocQuery, Aggregation, ReportDef } from '../types';
import { SeriesChart } from '../components/Widget';
import { fmtValue } from '../components/format';

const AGGS: { value: Aggregation; label: string }[] = [
  { value: 'sum', label: 'Sum' },
  { value: 'average', label: 'Average' },
  { value: 'count', label: 'Count' },
  { value: 'min', label: 'Minimum' },
  { value: 'max', label: 'Maximum' },
];
const EMPLOYMENT = ['permanent', 'contract', 'visiting_consultant', 'locum', 'intern', 'outsourced'].map((v) => ({ value: v, label: v.replace(/_/g, ' ') }));

export function ShareModal({ report, open, onClose }: { report: ReportDef | null; open: boolean; onClose: () => void }) {
  const share = useShareReport();
  const emps = useEmployeeOptions({});
  const [roles, setRoles] = useState<string[]>([]);
  const [users, setUsers] = useState<string[]>([]);
  const [pick, setPick] = useState('');
  useEffect(() => {
    if (open) {
      setRoles([]);
      setUsers([]);
      setPick('');
    }
  }, [open]);
  const empName = (id: string) => emps.data?.find((e) => e.id === id)?.name ?? id;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Share “${report?.name ?? ''}”`}
      description="Recipients see only rows within their own data scope — a shared report may be empty for them, by design."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={<Share2 className="h-4 w-4" />} loading={share.isPending} onClick={() => report && share.mutate({ id: report.id, roles, users }, { onSuccess: onClose })}>
            Share
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <fieldset>
          <legend className="mb-1.5 text-xs font-medium text-ink-soft">Roles</legend>
          <div className="grid grid-cols-2 gap-2">
            {(Object.keys(ROLE_LABELS) as RoleCode[])
              .filter((r) => r !== 'super_admin')
              .map((r) => (
                <Checkbox key={r} label={ROLE_LABELS[r]} checked={roles.includes(r)} onChange={(e) => setRoles(e.target.checked ? [...roles, r] : roles.filter((x) => x !== r))} />
              ))}
          </div>
        </fieldset>
        <Field label="People">
          <div className="flex gap-2">
            <Select value={pick} onChange={(e) => setPick(e.target.value)} options={employeeOptions(emps.data).filter((o) => !users.includes(o.value))} placeholder="Select a person" />
            <Button variant="outline" disabled={!pick} onClick={() => (setUsers([...users, pick]), setPick(''))}>
              Add
            </Button>
          </div>
        </Field>
        {users.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {users.map((u) => (
              <Badge key={u} tone="blue">
                {empName(u)}
                <button type="button" className="ml-1" aria-label={`Remove ${empName(u)}`} onClick={() => setUsers(users.filter((x) => x !== u))}>
                  <X className="h-3 w-3" />
                </button>
              </Badge>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

export function ReportBuilderPage() {
  const datasets = useDatasets();
  const facilities = useFacilities();
  const preview = usePreview();
  const save = useSaveAdhoc();
  const [dataset, setDataset] = useState('');
  const [dims, setDims] = useState<string[]>([]);
  const [measures, setMeasures] = useState<string[]>([]);
  const [agg, setAgg] = useState<Aggregation>('sum');
  const [filters, setFilters] = useState<AdhocQuery['filters']>({});
  const [sort, setSort] = useState('');
  const [topN, setTopN] = useState('');
  const [visual, setVisual] = useState<'table' | 'chart'>('table');
  const [saveOpen, setSaveOpen] = useState(false);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [saved, setSaved] = useState<ReportDef | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const departments = useDepartments(filters.facility || undefined);
  const ds = datasets.data?.find((d) => d.id === dataset);

  useEffect(() => {
    if (!dataset && datasets.data?.length) setDataset(datasets.data[0]!.id);
  }, [datasets.data, dataset]);
  useEffect(() => {
    setDims([]);
    setMeasures([]);
    setSort('');
    preview.reset();
    setSaved(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataset]);

  const query: AdhocQuery = useMemo(() => ({ dataset, dimensions: dims, measures, aggregation: agg, filters, sort: sort || undefined, top_n: topN ? Number(topN) : null }), [dataset, dims, measures, agg, filters, sort, topN]);
  const toggle = (list: string[], set: (v: string[]) => void, k: string) => set(list.includes(k) ? list.filter((x) => x !== k) : [...list, k]);
  const p = preview.data;

  return (
    <div>
      <PageHeader
        title="Report builder"
        subtitle="Build ad-hoc reports from governed datasets. Only curated fields are offered; results are always limited to your data scope."
        actions={
          <>
            {saved && (
              <>
                <Link to={`/reports/${saved.id}`}>
                  <Button variant="outline">Open saved report</Button>
                </Link>
                <Button variant="outline" icon={<Share2 className="h-4 w-4" />} onClick={() => setShareOpen(true)}>
                  Share
                </Button>
              </>
            )}
            <Button icon={<Save className="h-4 w-4" />} disabled={!p} onClick={() => setSaveOpen(true)} title={p ? 'Save this report' : 'Preview first'}>
              Save
            </Button>
          </>
        }
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-4">
          <Card>
            <CardHeader title="1 · Dataset" />
            {datasets.isLoading ? (
              <Skeleton className="h-9" />
            ) : (
              <Select aria-label="Dataset" value={dataset} onChange={(e) => setDataset(e.target.value)} options={(datasets.data ?? []).map((d) => ({ value: d.id, label: `${d.name} (${d.subject_area})` }))} />
            )}
            {ds?.pii_fields.length ? <p className="mt-2 text-xs text-ink-muted">Contains sensitive measures — visible only because your role permits them in the source module.</p> : null}
          </Card>
          {ds && (
            <>
              <Card>
                <CardHeader title="2 · Group by (dimensions)" />
                <div className="grid grid-cols-2 gap-2">
                  {ds.dimensions.map((d) => (
                    <Checkbox key={d.key} label={d.label} checked={dims.includes(d.key)} onChange={() => toggle(dims, setDims, d.key)} />
                  ))}
                </div>
              </Card>
              <Card>
                <CardHeader title="3 · Measures" />
                <div className="space-y-2">
                  {ds.measures.map((m) => (
                    <Checkbox key={m.key} label={m.label} checked={measures.includes(m.key)} onChange={() => toggle(measures, setMeasures, m.key)} />
                  ))}
                </div>
                <Field label="Aggregation" className="mt-3">
                  <Select value={agg} onChange={(e) => setAgg(e.target.value as Aggregation)} options={AGGS} />
                </Field>
              </Card>
              <Card>
                <CardHeader title="4 · Filters, sort & limit" />
                <FormGrid cols={1}>
                  <Field label="Facility">
                    <Select value={filters.facility ?? ''} onChange={(e) => setFilters({ ...filters, facility: e.target.value || undefined, department: undefined })} options={toOptions(facilities.data)} placeholder="All in scope" />
                  </Field>
                  <Field label="Department">
                    <Select value={filters.department ?? ''} onChange={(e) => setFilters({ ...filters, department: e.target.value || undefined })} options={toOptions(departments.data)} placeholder="All in scope" />
                  </Field>
                  <Field label="Employment type">
                    <Select value={filters.employment_type ?? ''} onChange={(e) => setFilters({ ...filters, employment_type: e.target.value || undefined })} options={EMPLOYMENT} placeholder="Any" />
                  </Field>
                  {dataset !== 'ds_workforce' && dataset !== 'workforce' && (
                    <div className="grid grid-cols-2 gap-2">
                      <Field label="From">
                        <Input type="date" value={filters.from ?? ''} onChange={(e) => setFilters({ ...filters, from: e.target.value || undefined })} />
                      </Field>
                      <Field label="To">
                        <Input type="date" value={filters.to ?? ''} onChange={(e) => setFilters({ ...filters, to: e.target.value || undefined })} />
                      </Field>
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-2">
                    <Field label="Sort by">
                      <Select
                        value={sort}
                        onChange={(e) => setSort(e.target.value)}
                        placeholder="First measure ↓"
                        options={[...dims, ...measures].flatMap((k) => {
                          const label = ds.dimensions.find((d) => d.key === k)?.label ?? ds.measures.find((m) => m.key === k)?.label ?? k;
                          return [
                            { value: `-${k}`, label: `${label} ↓` },
                            { value: k, label: `${label} ↑` },
                          ];
                        })}
                      />
                    </Field>
                    <Field label="Top N">
                      <Input type="number" min={1} max={500} value={topN} onChange={(e) => setTopN(e.target.value)} placeholder="All" />
                    </Field>
                  </div>
                </FormGrid>
              </Card>
              <Button className="w-full justify-center" icon={<Eye className="h-4 w-4" />} disabled={!measures.length} loading={preview.isPending} onClick={() => preview.mutate(query)}>
                Preview
              </Button>
              {!measures.length && <p className="text-center text-xs text-ink-muted">Pick at least one measure to preview.</p>}
            </>
          )}
        </div>
        <div className="lg:col-span-2">
          <Card className="min-h-[400px]">
            <CardHeader
              title="Live preview"
              subtitle={p ? `${p.total_groups} group(s)${p.capped ? ' — preview capped at 50 rows' : ''}` : 'Capped preview of the first 50 rows'}
              actions={
                <div className="flex rounded-lg border border-slate-200 p-0.5" role="radiogroup" aria-label="Visual">
                  {(['table', 'chart'] as const).map((v) => (
                    <button key={v} type="button" role="radio" aria-checked={visual === v} onClick={() => setVisual(v)} className={`flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium ${visual === v ? 'bg-brand-600 text-white' : 'text-ink-soft'}`}>
                      {v === 'table' ? <Table2 className="h-3.5 w-3.5" /> : <BarChart3 className="h-3.5 w-3.5" />} {v === 'table' ? 'Table' : 'Chart'}
                    </button>
                  ))}
                </div>
              }
            />
            {preview.isError ? (
              <Alert tone="red" title="Invalid query">
                Adjust the fields and try again.
              </Alert>
            ) : !p ? (
              <EmptyState icon={Eye} title="No preview yet" description="Choose dimensions and measures, then press Preview." />
            ) : visual === 'chart' ? (
              dims.length && measures.length ? (
                <SeriesChart
                  title="Preview"
                  kind={dims.length === 1 && p.rows.length > 8 ? 'hbar' : 'bar'}
                  height={Math.max(260, dims.length === 1 && p.rows.length > 8 ? p.rows.length * 26 : 260)}
                  data={{ x: dims[0]!, keys: measures.map((m) => ({ key: m, label: p.columns.find((c) => c.key === m)?.label ?? m })), rows: p.rows.map((r) => ({ ...r, ...Object.fromEntries(measures.map((m) => [m, Number(r[m])])) })), unit: p.columns.find((c) => c.key === measures[0])?.type === 'money' ? 'money' : 'number' }}
                />
              ) : (
                <EmptyState title="Charts need a dimension" description="Pick at least one group-by dimension to chart the preview." />
              )
            ) : (
              <DataTable<Record<string, string | number | null>>
                dense
                rows={p.rows.map((r, i) => ({ ...r, __k: i }))}
                rowKey={(r) => String(r.__k)}
                columns={p.columns.map((c) => ({ key: c.key, header: c.label, align: c.type === 'text' ? ('left' as const) : ('right' as const), cell: (r: Record<string, string | number | null>) => fmtValue(r[c.key], c.type) }))}
                empty={<EmptyState title="No data for these filters" />}
              />
            )}
          </Card>
        </div>
      </div>
      <Modal
        open={saveOpen}
        onClose={() => setSaveOpen(false)}
        title="Save report"
        description="Saved privately to My reports. Share it afterwards with roles or people."
        footer={
          <>
            <Button variant="outline" onClick={() => setSaveOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={name.trim().length < 3}
              loading={save.isPending}
              onClick={() =>
                save.mutate(
                  { name: name.trim(), description: desc.trim() || undefined, query },
                  {
                    onSuccess: (r) => {
                      setSaved(r);
                      setSaveOpen(false);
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
        <div className="space-y-4">
          <Field label="Name" required hint="At least 3 characters">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. ICU overtime by cadre" />
          </Field>
          <Field label="Description">
            <Textarea value={desc} onChange={(e) => setDesc(e.target.value)} />
          </Field>
        </div>
      </Modal>
      <ShareModal report={saved} open={shareOpen} onClose={() => setShareOpen(false)} />
    </div>
  );
}
