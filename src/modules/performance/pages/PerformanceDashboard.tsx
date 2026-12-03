import { Link, useNavigate } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ArrowRight, Award, ClipboardCheck, GraduationCap, ShieldAlert, Target, UserCheck } from 'lucide-react';
import { Alert, Card, CardHeader, EmptyState, PageHeader, StatCard, Button } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { formatDate } from '@/lib/utils';
import { usePerfDashboard } from '../api';
import { CycleStatusBadge, QueryBlock } from '../components/shared';

export default function PerformanceDashboard() {
  const q = usePerfDashboard();
  const nav = useNavigate();
  const { can } = usePermissions();
  const d = q.data;
  const total = d?.stage_counts.reduce((s, x) => s + x.count, 0) ?? 0;

  return (
    <div>
      <PageHeader
        title="Performance"
        subtitle={d?.active_cycle ? <span className="inline-flex items-center gap-2">{d.active_cycle.name} <CycleStatusBadge status={d.active_cycle.status} /></span> : 'Goals, appraisals, probation and training'}
        actions={
          <>
            <Button variant="outline" icon={<Target className="h-4 w-4" />} onClick={() => nav('/performance/goals')}>
              Goals
            </Button>
            <Button icon={<ClipboardCheck className="h-4 w-4" />} onClick={() => nav('/performance/appraisals')}>
              Appraisals
            </Button>
          </>
        }
      />
      <QueryBlock isLoading={q.isLoading} error={q.error} onRetry={() => q.refetch()}>
        {d && (
          <div className="space-y-6">
            {d.training.blocks_rostering > 0 && (
              <Alert tone="red" title={`${d.training.blocks_rostering} lapsed mandatory clinical training record(s)`}>
                Lapsed BLS/ACLS/infection-control training blocks clinical rostering until renewed and verified.{' '}
                <Link className="font-medium underline" to="/performance/training?status=lapsed">
                  Review now
                </Link>
              </Alert>
            )}
            {d.probation.overdue > 0 && (
              <Alert tone="amber" title={`${d.probation.overdue} probation confirmation(s) overdue (PROBATION_OVERDUE)`}>
                <Link className="font-medium underline" to="/performance/probation?status=overdue">
                  Open probation dashboard
                </Link>
              </Alert>
            )}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <StatCard label="Appraisals in cycle" value={total} hint={d.active_cycle ? `Self-assessment due ${formatDate(d.active_cycle.stage_dates.self_due)}` : 'No open cycle'} icon={ClipboardCheck} onClick={() => nav('/performance/appraisals')} />
              <StatCard label="Probation due / overdue" value={`${d.probation.due} / ${d.probation.overdue}`} hint="Next 30 days / past end date" icon={UserCheck} tone={d.probation.overdue ? 'amber' : 'blue'} onClick={() => nav('/performance/probation')} />
              <StatCard label="Training lapsed / expiring" value={`${d.training.overdue} / ${d.training.expiring}`} hint="Expiring within 90 days" icon={GraduationCap} tone={d.training.overdue ? 'red' : 'green'} onClick={() => nav('/performance/training')} />
              <StatCard label="Outcomes to produce" value={d.pending_outcomes} hint="Signed-off appraisals without outcome" icon={Award} tone="purple" onClick={can('performance.manage') ? () => nav('/performance/outcomes') : undefined} />
            </div>
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
              <Card className="lg:col-span-2">
                <CardHeader title="Appraisal progress by stage" subtitle="Your scope · strict stage order self → manager → 360 → calibration → sign-off" />
                {total === 0 ? (
                  <EmptyState title="No appraisals in scope" description="Launch a cycle from Cycles to create appraisals." />
                ) : (
                  <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={d.stage_counts} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                        <XAxis dataKey="label" tick={{ fontSize: 11 }} interval={0} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                        <Tooltip />
                        <Bar dataKey="count" name="Appraisals" fill="#2563eb" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </Card>
              <Card>
                <CardHeader title="Waiting on you" />
                {d.my_actions.length === 0 ? (
                  <EmptyState title="You're all caught up" icon={ShieldAlert} />
                ) : (
                  <ul className="divide-y divide-slate-100">
                    {d.my_actions.map((a) => (
                      <li key={a.label}>
                        <Link to={a.link} className="flex items-center justify-between gap-3 py-3 text-sm hover:text-brand-700">
                          <span>{a.label}</span>
                          <span className="inline-flex items-center gap-2">
                            <span className="rounded-full bg-brand-50 px-2 py-0.5 text-xs font-semibold text-brand-700">{a.count}</span>
                            <ArrowRight className="h-4 w-4" aria-hidden />
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          </div>
        )}
      </QueryBlock>
    </div>
  );
}
