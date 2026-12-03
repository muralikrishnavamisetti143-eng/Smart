import { Link, useNavigate } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { BarChart3, Briefcase, CalendarClock, ClipboardList, FileSignature, Hourglass, Plus, ShieldAlert, UserCheck, Users } from 'lucide-react';
import { Button, Card, CardHeader, EmptyState, ErrorState, PageHeader, StatCard, StatusBadge } from '@/components/ui';
import { Can } from '@/auth/guards';
import { apiErrorMessage } from '@/lib/http';
import { formatDateTime, fromNow } from '@/lib/utils';
import { useRecruitmentDashboard } from '../api';
import { PageSkeleton, STAGE_LABEL, sourceLabel } from '../components/shared';

const FUNNEL_COLORS = ['#94a3b8', '#60a5fa', '#3b82f6', '#14b8a6', '#0d9488', '#059669'];

export default function RecruitmentDashboard() {
  const q = useRecruitmentDashboard();
  const nav = useNavigate();

  if (q.isLoading) return <PageSkeleton />;
  if (q.isError) return <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />;
  const d = q.data!;
  const funnel = d.funnel.map((f) => ({ name: STAGE_LABEL[f.stage], count: f.count }));

  return (
    <div>
      <PageHeader
        title="Recruitment"
        subtitle="Requisitions, hiring pipeline, offers and onboarding at a glance."
        actions={
          <>
            <Button variant="outline" icon={<BarChart3 className="h-4 w-4" />} onClick={() => nav('/recruitment/reports')}>
              Reports
            </Button>
            <Can permission={['recruitment.requisition.create', 'recruitment.manage']}>
              <Button icon={<Plus className="h-4 w-4" />} onClick={() => nav('/recruitment/requisitions?new=1')}>
                New requisition
              </Button>
            </Can>
          </>
        }
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Open requisitions" value={d.open_requisitions} hint={`${d.pending_approval} awaiting approval`} icon={ClipboardList} onClick={() => nav('/recruitment/requisitions')} />
        <StatCard label="Active candidates" value={d.active_candidates} hint={`${d.published_jobs} published jobs`} icon={Users} tone="purple" onClick={() => nav('/recruitment/candidates')} />
        <StatCard label="Offers pending" value={d.offers_pending} hint="Sent, awaiting response" icon={FileSignature} tone="amber" onClick={() => nav('/recruitment/offers')} />
        <StatCard
          label="Onboarding"
          value={d.onboarding_in_progress}
          hint={d.activation_blocked ? `${d.activation_blocked} blocked from activation` : 'All gates clear'}
          icon={d.activation_blocked ? ShieldAlert : UserCheck}
          tone={d.activation_blocked ? 'red' : 'green'}
          onClick={() => nav('/recruitment/onboarding')}
        />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Pipeline funnel" subtitle="Candidates who reached each stage (all visible jobs)" />
          {funnel.every((f) => f.count === 0) ? (
            <EmptyState title="No applications yet" />
          ) : (
            <div className="h-64" role="img" aria-label={`Funnel: ${funnel.map((f) => `${f.name} ${f.count}`).join(', ')}`}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={funnel} layout="vertical" margin={{ left: 10, right: 20 }}>
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                  <XAxis type="number" allowDecimals={false} tick={{ fontSize: 12 }} />
                  <YAxis type="category" dataKey="name" width={80} tick={{ fontSize: 12 }} />
                  <Tooltip cursor={{ fill: '#f1f5f9' }} />
                  <Bar dataKey="count" radius={[0, 4, 4, 0]} label={{ position: 'right', fontSize: 12 }}>
                    {funnel.map((_, i) => (
                      <Cell key={i} fill={FUNNEL_COLORS[i]} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>
        <Card>
          <CardHeader title="Time to hire" subtitle="Requisition raised → activation" />
          <div className="flex items-center gap-4">
            <span className="rounded-lg bg-brand-50 p-3 text-brand-600">
              <Hourglass className="h-6 w-6" aria-hidden />
            </span>
            <div>
              <p className="text-3xl font-semibold text-ink">{d.avg_time_to_hire_days ?? '—'}</p>
              <p className="text-xs text-ink-muted">average days</p>
            </div>
          </div>
          <Link to="/recruitment/reports?tab=time_to_hire" className="mt-4 inline-block text-sm font-medium text-brand-700 hover:underline">
            View time-to-hire report →
          </Link>
        </Card>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card padded={false}>
          <div className="p-5 pb-0">
            <CardHeader title="Upcoming interviews" actions={<Link to="/recruitment/interviews" className="text-xs font-medium text-brand-700 hover:underline">All interviews</Link>} />
          </div>
          {d.upcoming_interviews.length === 0 ? (
            <EmptyState icon={CalendarClock} title="No interviews scheduled" />
          ) : (
            <ul className="divide-y divide-slate-100">
              {d.upcoming_interviews.map((i) => (
                <li key={i.id} className="flex items-center justify-between gap-3 px-5 py-3">
                  <div className="min-w-0">
                    <Link to={`/recruitment/candidates/${i.candidate_id}`} className="text-sm font-medium text-ink hover:text-brand-700">
                      {i.candidate_name}
                    </Link>
                    <p className="truncate text-xs text-ink-muted">
                      {i.round} · {i.job_title}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-xs font-medium text-ink">{formatDateTime(i.scheduled_at)}</p>
                    <p className="text-xs text-ink-muted">{i.mode === 'online' ? 'Online' : 'In person'}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card padded={false}>
          <div className="p-5 pb-0">
            <CardHeader title="Recent applications" actions={<Link to="/recruitment/candidates" className="text-xs font-medium text-brand-700 hover:underline">All candidates</Link>} />
          </div>
          {d.recent_applications.length === 0 ? (
            <EmptyState icon={Briefcase} title="No applications yet" />
          ) : (
            <ul className="divide-y divide-slate-100">
              {d.recent_applications.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-3 px-5 py-3">
                  <div className="min-w-0">
                    <Link to={`/recruitment/candidates/${a.candidate_id}`} className="text-sm font-medium text-ink hover:text-brand-700">
                      {a.candidate.name}
                    </Link>
                    <p className="truncate text-xs text-ink-muted">
                      {a.job_title} · {sourceLabel(a.source)} · {fromNow(a.submitted_at)}
                    </p>
                  </div>
                  <StatusBadge status={a.status === 'active' ? a.stage : a.status} />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
