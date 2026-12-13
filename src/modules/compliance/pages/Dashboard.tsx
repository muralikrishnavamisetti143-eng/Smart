import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Ban, CalendarClock, ClipboardCheck, FileWarning, Hourglass, RefreshCw, ShieldCheck, ShieldQuestion, Users } from 'lucide-react';
import { Button, Card, CardHeader, DataTable, EmptyState, ErrorState, FilterBar, PageHeader, Select, Skeleton, StatCard } from '@/components/ui';
import { toOptions, useDepartments, useFacilities } from '@/api/lookups';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { formatDateTime } from '@/lib/utils';
import { useComplianceDashboard } from '../api';
import { CredentialStatusBadge, ExpiryText } from '../components/status';

export const CB_PALETTE = { compliant: '#009E73', expiring: '#E69F00', in_grace: '#CC79A7', non_compliant: '#D55E00', captured: '#0072B2', rejected: '#7F7F7F' };
const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${v}%`);

export function ComplianceDashboardPage() {
  const [facility, setFacility] = useState('');
  const [department, setDepartment] = useState('');
  const facilities = useFacilities();
  const departments = useDepartments(facility || undefined);
  const q = useComplianceDashboard({ facility, department });
  const nav = useNavigate();
  const { can } = usePermissions();
  const d = q.data;

  const credPie = d
    ? [
        { name: 'Valid', value: d.credentials.active, color: CB_PALETTE.compliant },
        { name: 'Expiring', value: d.credentials.expiring, color: CB_PALETTE.expiring },
        { name: 'Expired (in grace)', value: d.credentials.in_grace, color: CB_PALETTE.in_grace },
        { name: 'Restricted', value: d.credentials.restricted, color: CB_PALETTE.non_compliant },
        { name: 'Pending verification', value: d.credentials.captured, color: CB_PALETTE.captured },
        { name: 'Rejected', value: d.credentials.rejected, color: CB_PALETTE.rejected },
      ].filter((x) => x.value > 0)
    : [];

  return (
    <div>
      <PageHeader
        title="Compliance dashboard"
        subtitle={d ? `Last evaluated ${formatDateTime(d.evaluated_at)} · live status, scoped to your access` : 'Credential, document and policy compliance across your scope'}
        actions={
          <Button variant="outline" icon={<RefreshCw className="h-4 w-4" />} onClick={() => q.refetch()} loading={q.isFetching}>
            Re-evaluate
          </Button>
        }
      />
      <FilterBar>
        <Select aria-label="Facility" value={facility} onChange={(e) => (setFacility(e.target.value), setDepartment(''))} options={toOptions(facilities.data)} placeholder="All facilities" />
        <Select aria-label="Department" value={department} onChange={(e) => setDepartment(e.target.value)} options={toOptions(departments.data)} placeholder="All departments" />
      </FilterBar>

      {q.error ? (
        <Card>
          <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
        </Card>
      ) : q.isLoading || !d ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="h-24" />
          ))}
        </div>
      ) : (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label="Employees compliant" value={pct(d.employees.compliant_pct)} hint={`${d.employees.compliant + d.employees.expiring} of ${d.employees.total} fully meet role requirements`} icon={ShieldCheck} tone="green" />
            <StatCard label="Credentials expiring (60d)" value={d.credentials.expiring} hint="Renewal reminders sent at 90/60/30/7 days" icon={Hourglass} tone="amber" onClick={() => nav('/compliance/credentials?status=expiring')} />
            <StatCard label="Expired — in grace" value={d.credentials.in_grace} hint="Flagged, not yet blocking" icon={CalendarClock} tone="purple" onClick={() => nav('/compliance/credentials?status=expired')} />
            <StatCard label="Fitness-to-work blocks" value={d.active_blocks} hint={`${d.credentials.restricted} restricted credential(s)`} icon={Ban} tone="red" onClick={() => nav('/compliance/fitness-blocks')} />
            <StatCard label="Pending verifications" value={d.pending_verifications} hint="Credentials & documents in the queue" icon={ShieldQuestion} tone="blue" onClick={() => nav('/compliance/verification-queue')} />
            <StatCard label="Policy acknowledgement" value={pct(d.policy_ack.pct)} hint={`${d.policy_ack.acknowledged}/${d.policy_ack.targeted} across ${d.policy_ack.campaigns} active campaign(s)`} icon={ClipboardCheck} tone="green" onClick={can('compliance.esign') ? () => nav('/compliance/signatures?tab=campaigns') : undefined} />
            <StatCard label="Certificates expiring (90d)" value={d.certificates_expiring_90} hint="Organisation certificates (ISO, NABH, NOCs)" icon={FileWarning} tone="amber" onClick={() => nav('/compliance/iso?tab=certificates')} />
            <StatCard label="Open audit findings" value={d.open_findings} hint="Tracked to closure with evidence" icon={Users} tone="gray" onClick={() => nav('/compliance/iso?tab=findings')} />
          </div>

          <Card>
            <CardHeader title="Credential expiry windows" subtitle="Credentials expiring from today (cumulative)" />
            <div className="grid gap-3 sm:grid-cols-3">
              {([['30', d.expiry_windows.d30, 'red'], ['60', d.expiry_windows.d60, 'amber'], ['90', d.expiry_windows.d90, 'blue']] as const).map(([w, n, tone]) => (
                <Link key={w} to={`/compliance/credentials?expiring_within=${w}`} className="rounded-lg border border-slate-200 p-4 transition hover:border-brand-300">
                  <p className="text-xs font-medium text-ink-muted">Next {w} days</p>
                  <p className={`mt-1 text-2xl font-semibold ${tone === 'red' ? 'text-red-700' : tone === 'amber' ? 'text-amber-700' : 'text-brand-700'}`}>{n}</p>
                  <p className="text-xs text-ink-muted">View credentials →</p>
                </Link>
              ))}
            </div>
          </Card>

          <div className="grid gap-6 lg:grid-cols-5">
            <Card className="lg:col-span-2">
              <CardHeader title="Credential status" subtitle={`${d.credentials.total} credentials in scope`} />
              {credPie.length === 0 ? (
                <EmptyState title="No credentials in scope" />
              ) : (
                <figure aria-label={`Credential status: ${credPie.map((x) => `${x.name} ${x.value}`).join(', ')}`}>
                  <div className="h-64">
                    <ResponsiveContainer>
                      <PieChart>
                        <Pie data={credPie} dataKey="value" nameKey="name" innerRadius={55} outerRadius={90} paddingAngle={2}>
                          {credPie.map((x) => (
                            <Cell key={x.name} fill={x.color} />
                          ))}
                        </Pie>
                        <Tooltip />
                        <Legend verticalAlign="bottom" height={48} wrapperStyle={{ fontSize: 12 }} />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                  <table className="sr-only">
                    <caption>Credential status counts</caption>
                    <tbody>
                      {credPie.map((x) => (
                        <tr key={x.name}>
                          <th>{x.name}</th>
                          <td>{x.value}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </figure>
              )}
            </Card>
            <Card className="lg:col-span-3">
              <CardHeader title="Employee compliance by department" subtitle="Worst state per employee across all requirements" />
              {d.by_department.length === 0 ? (
                <EmptyState title="No employees in scope" />
              ) : (
                <figure aria-label="Stacked bar chart of employee compliance state by department">
                  <div className="h-64">
                    <ResponsiveContainer>
                      <BarChart data={d.by_department} margin={{ left: -16 }}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} />
                        <XAxis dataKey="department" tick={{ fontSize: 11 }} interval={0} angle={-20} textAnchor="end" height={60} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11 }} label={{ value: 'Employees', angle: -90, position: 'insideLeft', offset: 24, fontSize: 11 }} />
                        <Tooltip />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        <Bar dataKey="compliant" name="Compliant" stackId="a" fill={CB_PALETTE.compliant} />
                        <Bar dataKey="expiring" name="Expiring" stackId="a" fill={CB_PALETTE.expiring} />
                        <Bar dataKey="in_grace" name="In grace" stackId="a" fill={CB_PALETTE.in_grace} />
                        <Bar dataKey="non_compliant" name="Non-compliant" stackId="a" fill={CB_PALETTE.non_compliant} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                  <table className="sr-only">
                    <caption>Compliance by department</caption>
                    <thead>
                      <tr>
                        <th>Department</th>
                        <th>Compliant</th>
                        <th>Expiring</th>
                        <th>In grace</th>
                        <th>Non-compliant</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.by_department.map((r) => (
                        <tr key={r.department_id}>
                          <th>{r.department}</th>
                          <td>{r.compliant}</td>
                          <td>{r.expiring}</td>
                          <td>{r.in_grace}</td>
                          <td>{r.non_compliant}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </figure>
              )}
            </Card>
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-ink">Expiring & expired credentials</h2>
              <Link to="/compliance/credentials" className="text-sm font-medium text-brand-700 hover:underline">
                Credential registry →
              </Link>
            </div>
            <DataTable
              rows={d.expiring_soon}
              rowKey={(r) => r.id}
              onRowClick={(r) => nav(`/compliance/employees/${r.employee_id}/credentials`)}
              empty={<EmptyState title="Nothing expiring" description="All credentials in scope are valid beyond 60 days." />}
              columns={[
                { key: 'emp', header: 'Employee', cell: (r) => <div><p className="font-medium text-ink">{r.employee?.name}</p><p className="text-xs text-ink-muted">{r.employee?.department}</p></div> },
                { key: 'type', header: 'Credential', cell: (r) => r.cred_type_label },
                { key: 'exp', header: 'Valid through', cell: (r) => <ExpiryText date={r.expiry_date} days={r.days_to_expiry} /> },
                { key: 'st', header: 'Status', cell: (r) => <CredentialStatusBadge status={r.status} /> },
              ]}
            />
          </div>
        </div>
      )}
    </div>
  );
}
