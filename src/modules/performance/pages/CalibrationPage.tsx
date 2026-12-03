import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Download, Scale } from 'lucide-react';
import { Alert, Button, Card, CardHeader, DataTable, EmptyState, Field, FilterBar, Input, Modal, PageHeader, Select, Textarea } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { useDepartments, toOptions } from '@/api/lookups';
import { downloadText, toCsv } from '@/lib/utils';
import { useCalibrate, useCalibration } from '../api';
import { CycleStatusBadge, QueryBlock, RatingValue, StageBadge } from '../components/shared';
import { useDefaultCycle } from '../components/useDefaultCycle';
import type { CalibrationRow, RatingScale } from '../types';

const BAND_COLORS = ['#dc2626', '#f59e0b', '#64748b', '#2563eb', '#059669', '#7c3aed', '#0891b2', '#be185d', '#4d7c0f', '#1e293b'];

function AdjustModal({ row, scale, onClose }: { row: CalibrationRow; scale: RatingScale; onClose: () => void }) {
  const [rating, setRating] = useState(String(row.manager_rating ?? scale.min));
  const [note, setNote] = useState('');
  const m = useCalibrate(onClose);
  const n = Number(rating);
  const valid = !Number.isNaN(n) && n >= scale.min && n <= scale.max && note.trim().length >= 3;
  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title={`Calibrate — ${row.employee?.name}`}
      description="Adjusting or upholding a rating requires a note; the change is audited."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!valid} loading={m.isPending} onClick={() => m.mutate({ id: row.appraisal_id, adjusted_rating: n, note })}>
            Save calibration
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Manager rating">
          <RatingValue value={row.manager_rating} scale={scale} />
        </Field>
        <Field label="Calibrated rating" required>
          <Input type="number" step={0.1} min={scale.min} max={scale.max} value={rating} onChange={(e) => setRating(e.target.value)} />
        </Field>
        <Field label="Calibration note" required hint="Why the rating is adjusted or upheld">
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

export default function CalibrationPage() {
  const { can } = usePermissions();
  const { cycles, cycleId, setCycleId } = useDefaultCycle();
  const [dept, setDept] = useState('');
  const depts = useDepartments();
  const q = useCalibration({ cycle_id: cycleId, department_id: dept });
  const [adjust, setAdjust] = useState<CalibrationRow | null>(null);
  const d = q.data;
  const scale = d?.cycle?.rating_scale;
  const canCal = can('performance.calibrate');
  const locked = d?.cycle?.status === 'locked' || d?.cycle?.status === 'closed';

  const exportCsv = () =>
    d &&
    downloadText(
      `calibration-${d.cycle?.name ?? ''}.csv`,
      toCsv(
        d.rows.map((r) => ({ employee: r.employee?.name ?? '', code: r.employee?.employee_code ?? '', department: r.department_name, grade: r.grade_code ?? '', manager: r.manager_rating ?? '', calibrated: r.calibrated_rating ?? '', note: r.calibration_note ?? '' })),
        [
          { key: 'employee', label: 'Employee' },
          { key: 'code', label: 'Code' },
          { key: 'department', label: 'Department' },
          { key: 'grade', label: 'Grade' },
          { key: 'manager', label: 'Manager rating' },
          { key: 'calibrated', label: 'Calibrated rating' },
          { key: 'note', label: 'Note' },
        ],
      ),
    );

  return (
    <div>
      <PageHeader
        title="Calibration"
        subtitle="Cross-team rating view to spot skew before sign-off"
        actions={
          <Button variant="outline" icon={<Download className="h-4 w-4" />} disabled={!d?.rows.length} onClick={exportCsv}>
            Export CSV
          </Button>
        }
      />
      <FilterBar>
        <Select aria-label="Cycle" value={cycleId} onChange={(e) => setCycleId(e.target.value)} options={(cycles.data ?? []).map((c) => ({ value: c.id, label: c.name }))} />
        <Select aria-label="Department" value={dept} onChange={(e) => setDept(e.target.value)} placeholder="All departments" options={toOptions(depts.data)} />
        {d?.cycle && <CycleStatusBadge status={d.cycle.status} />}
      </FilterBar>
      {!canCal && <Alert className="mb-4">You can view your scope's distribution. Rating adjustments are made by HR in the calibration panel.</Alert>}
      <QueryBlock isLoading={q.isLoading || !cycleId} error={q.error} onRetry={() => q.refetch()}>
        {d && !d.rows.length ? (
          <Card>
            <EmptyState title="No reviewed appraisals to calibrate yet" description="Appraisals appear here once the manager review is submitted." icon={Scale} />
          </Card>
        ) : (
          d && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <Card>
                  <CardHeader title="Rating distribution" subtitle="Calibrated rating where available, otherwise manager rating" />
                  <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={d.distribution} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                        <XAxis dataKey="rating" tick={{ fontSize: 11 }} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                        <Tooltip labelFormatter={(v) => `${v} · ${d.distribution.find((x) => x.rating === String(v))?.label ?? ''}`} />
                        <Bar dataKey="count" name="Staff" fill="#2563eb" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </Card>
                <Card>
                  <CardHeader title="By department" />
                  <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={d.by_department} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                        <XAxis dataKey="department" tick={{ fontSize: 10 }} interval={0} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                        <Tooltip />
                        <Legend wrapperStyle={{ fontSize: 11 }} />
                        {d.distribution.map((b, i) => (
                          <Bar key={b.rating} dataKey={b.rating} name={`${b.rating} ${b.label}`} stackId="r" fill={BAND_COLORS[i % BAND_COLORS.length]} />
                        ))}
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </Card>
              </div>
              <DataTable<CalibrationRow>
                rows={d.rows}
                rowKey={(r) => r.appraisal_id}
                columns={[
                  { key: 'e', header: 'Employee', cell: (r) => <Link className="font-medium text-ink hover:text-brand-700" to={`/performance/appraisals/${r.appraisal_id}`}>{r.employee?.name}</Link> },
                  { key: 'd', header: 'Department', cell: (r) => r.department_name },
                  { key: 'g', header: 'Grade', cell: (r) => r.grade_code ?? '—' },
                  { key: 's', header: 'Stage', cell: (r) => <StageBadge stage={r.stage} /> },
                  { key: 'm', header: 'Manager', cell: (r) => <RatingValue value={r.manager_rating} /> },
                  {
                    key: 'c',
                    header: 'Calibrated',
                    cell: (r) =>
                      r.calibrated_rating !== null ? (
                        <div>
                          <RatingValue value={r.calibrated_rating} />
                          {r.calibration_note && <p className="max-w-xs truncate text-xs text-ink-muted" title={r.calibration_note}>{r.calibration_note}</p>}
                        </div>
                      ) : (
                        '—'
                      ),
                  },
                  {
                    key: 'a',
                    header: '',
                    cell: (r) =>
                      canCal && r.stage === 'calibration' && !locked ? (
                        <Button size="sm" variant="outline" icon={<Scale className="h-3.5 w-3.5" />} onClick={() => setAdjust(r)}>
                          Calibrate
                        </Button>
                      ) : null,
                  },
                ]}
              />
            </div>
          )
        )}
      </QueryBlock>
      {adjust && scale && <AdjustModal row={adjust} scale={scale} onClose={() => setAdjust(null)} />}
    </div>
  );
}
