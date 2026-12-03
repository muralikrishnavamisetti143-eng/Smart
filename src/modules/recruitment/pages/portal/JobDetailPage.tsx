import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Briefcase, CalendarDays, MapPin } from 'lucide-react';
import { Badge, Button, Card, EmptyState, Skeleton } from '@/components/ui';
import { formatDate, titleCase } from '@/lib/utils';
import { usePortalJob } from '../../api';
import { PortalLayout } from './PortalLayout';

export default function JobDetailPage() {
  const { slug } = useParams();
  const q = usePortalJob(slug);

  return (
    <PortalLayout>
      <Link to="/careers" className="mb-4 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-ink">
        <ArrowLeft className="h-4 w-4" /> All openings
      </Link>
      {q.isLoading ? (
        <Skeleton className="h-96" />
      ) : q.isError || !q.data ? (
        <Card>
          <EmptyState icon={Briefcase} title="This job is no longer available" description="It may have closed or been filled." action={<Link to="/careers"><Button variant="outline">Browse openings</Button></Link>} />
        </Card>
      ) : (
        <div className="grid gap-6 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <h1 className="text-xl font-semibold text-ink">{q.data.title}</h1>
            <p className="mt-1 text-sm text-ink-muted">{q.data.department_name}</p>
            <div className="mt-6 space-y-5 text-sm leading-relaxed text-ink-soft">
              <div>
                <h2 className="mb-1.5 text-sm font-semibold text-ink">About the role</h2>
                <p className="whitespace-pre-line">{q.data.description}</p>
              </div>
              {q.data.requirements && (
                <div>
                  <h2 className="mb-1.5 text-sm font-semibold text-ink">What we're looking for</h2>
                  <ul className="list-inside list-disc space-y-1">
                    {q.data.requirements
                      .split('\n')
                      .filter(Boolean)
                      .map((r) => (
                        <li key={r}>{r}</li>
                      ))}
                  </ul>
                </div>
              )}
            </div>
          </Card>
          <Card className="h-fit">
            <dl className="space-y-3 text-sm">
              <div className="flex items-start gap-2">
                <Briefcase className="mt-0.5 h-4 w-4 text-ink-muted" aria-hidden />
                <div>
                  <dt className="text-xs text-ink-muted">Employment type</dt>
                  <dd>
                    <Badge tone="blue">{titleCase(q.data.employment_type)}</Badge>
                  </dd>
                </div>
              </div>
              <div className="flex items-start gap-2">
                <MapPin className="mt-0.5 h-4 w-4 text-ink-muted" aria-hidden />
                <div>
                  <dt className="text-xs text-ink-muted">Location</dt>
                  <dd className="text-ink">{q.data.location}</dd>
                </div>
              </div>
              <div className="flex items-start gap-2">
                <CalendarDays className="mt-0.5 h-4 w-4 text-ink-muted" aria-hidden />
                <div>
                  <dt className="text-xs text-ink-muted">Apply by</dt>
                  <dd className="text-ink">{formatDate(q.data.closing_at)}</dd>
                </div>
              </div>
            </dl>
            <Link to={`/careers/${q.data.slug}/apply`} className="mt-5 block">
              <Button size="lg" className="w-full justify-center">
                Apply now
              </Button>
            </Link>
            <p className="mt-3 text-xs text-ink-muted">Takes about 3 minutes. You'll need your resume (PDF or Word).</p>
          </Card>
        </div>
      )}
    </PortalLayout>
  );
}
