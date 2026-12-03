import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { ArrowLeft, Briefcase, CheckCircle2, Eye, Pencil, Send, XCircle, Ban } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, DescriptionList, ErrorState, PageHeader, StatusBadge, Timeline } from '@/components/ui';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { formatDate, formatDateTime, titleCase } from '@/lib/utils';
import { useJobs, useRequisition, useRequisitionAction } from '../api';
import { BudgetIndicator, PageSkeleton } from '../components/shared';
import { RequisitionForm } from '../components/RequisitionForm';

type Act = 'submit' | 'review' | 'approve' | 'reject' | 'close';

export default function RequisitionDetailPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const q = useRequisition(id);
  const jobs = useJobs({ page_size: 100 });
  const action = useRequisitionAction();
  const [confirm, setConfirm] = useState<Act | null>(null);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (q.isLoading) return <PageSkeleton rows={2} />;
  if (q.isError) return <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />;
  const r = q.data!;
  const linkedJobs = (jobs.data?.items ?? []).filter((j) => j.requisition_id === r.id);
  const needsOverride = r.budget.over_budget && !r.over_budget_reason;

  const run = async (act: Act, reason?: string) => {
    setError(null);
    try {
      await action.mutateAsync({
        id: r.id,
        action: act,
        comment: act === 'approve' || act === 'reject' ? reason : undefined,
        override_reason: act === 'approve' && needsOverride ? reason : undefined,
        reason: act === 'close' ? reason : undefined,
      });
      setConfirm(null);
    } catch (e) {
      const code = apiErrorCode(e);
      setConfirm(null);
      setError(code ? `${code}: ${apiErrorMessage(e)}` : apiErrorMessage(e));
      toast.error(apiErrorMessage(e));
    }
  };

  const dialog: Record<Act, { title: string; message: string; label: string; tone: 'primary' | 'danger' | 'success'; reason?: boolean; reasonLabel?: string }> = {
    submit: { title: 'Submit for approval?', message: 'The requisition will be routed to HR for approval against sanctioned headcount.', label: 'Submit', tone: 'primary' },
    review: { title: 'Take under review?', message: 'Marks the requisition as under review so the requester knows HR is assessing it.', label: 'Start review', tone: 'primary' },
    approve: {
      title: `Approve ${r.req_no}?`,
      message: needsOverride ? 'This requisition is OVER BUDGET. Record a documented override justification to approve.' : `Approve ${r.headcount} × ${r.title}. It can then be published as a job posting.`,
      label: 'Approve',
      tone: 'success',
      reason: needsOverride,
      reasonLabel: 'Over-budget override justification',
    },
    reject: { title: `Reject ${r.req_no}?`, message: 'The requester will be notified with your reason.', label: 'Reject', tone: 'danger', reason: true },
    close: { title: `Close ${r.req_no}?`, message: 'Any published postings for this requisition will also be closed.', label: 'Close requisition', tone: 'danger', reason: true },
  };
  const d = confirm ? dialog[confirm] : null;

  return (
    <div>
      <PageHeader
        breadcrumbs={
          <Link to="/recruitment/requisitions" className="inline-flex items-center gap-1 hover:text-ink">
            <ArrowLeft className="h-3 w-3" /> Requisitions
          </Link>
        }
        title={
          <span className="flex flex-wrap items-center gap-3">
            {r.title} <StatusBadge status={r.status} />
          </span>
        }
        subtitle={`${r.req_no} · ${r.department_name} · ${r.facility_name}`}
        actions={
          <>
            {r.can.edit && (
              <Button variant="outline" icon={<Pencil className="h-4 w-4" />} onClick={() => setEditing(true)}>
                Edit
              </Button>
            )}
            {r.can.submit && (
              <Button icon={<Send className="h-4 w-4" />} onClick={() => setConfirm('submit')}>
                Submit
              </Button>
            )}
            {r.can.review && (
              <Button variant="outline" icon={<Eye className="h-4 w-4" />} onClick={() => setConfirm('review')}>
                Start review
              </Button>
            )}
            {r.can.approve && (
              <>
                <Button variant="danger" icon={<XCircle className="h-4 w-4" />} onClick={() => setConfirm('reject')}>
                  Reject
                </Button>
                <Button variant="success" icon={<CheckCircle2 className="h-4 w-4" />} onClick={() => setConfirm('approve')}>
                  Approve
                </Button>
              </>
            )}
            {r.can.publish && (
              <Button icon={<Briefcase className="h-4 w-4" />} onClick={() => nav(`/recruitment/jobs?new=${r.id}`)}>
                Create job posting
              </Button>
            )}
            {r.can.close && (
              <Button variant="ghost" icon={<Ban className="h-4 w-4" />} onClick={() => setConfirm('close')}>
                Close
              </Button>
            )}
          </>
        }
      />

      {error && (
        <Alert tone="red" className="mb-4">
          {error}
        </Alert>
      )}
      {['submitted', 'under_review'].includes(r.status) && !r.can.approve && (
        <Alert tone="amber" className="mb-4" title="Awaiting HR approval">
          This requisition is in the shared approvals inbox. {r.requested_by && 'Requesters cannot approve their own requisitions.'}
        </Alert>
      )}
      {r.status === 'rejected' && r.decision_comment && (
        <Alert tone="red" className="mb-4" title={`Rejected by ${r.decided_by_name ?? 'approver'}`}>
          {r.decision_comment}
        </Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardHeader title="Requisition details" />
            <DescriptionList
              items={[
                { label: 'Designation', value: r.designation_name },
                { label: 'Grade', value: r.grade_code },
                { label: 'Employment type', value: titleCase(r.employment_type) },
                { label: 'Headcount', value: `${r.headcount} (filled ${r.filled_count})` },
                { label: 'Target joining date', value: formatDate(r.target_date) },
                { label: 'Clinical role', value: r.clinical ? <Badge tone="teal">Clinical — licence gated</Badge> : 'No' },
                { label: 'Raised by', value: r.requested_by ? `${r.requested_by.name} (${r.requested_by.designation ?? ''})` : '—' },
                { label: 'Raised on', value: formatDateTime(r.created_at) },
              ]}
            />
            <div className="mt-5">
              <p className="text-xs font-medium text-ink-muted">Justification</p>
              <p className="mt-1 whitespace-pre-line text-sm text-ink">{r.justification}</p>
            </div>
            {r.required_credentials.length > 0 && (
              <div className="mt-4">
                <p className="text-xs font-medium text-ink-muted">Required credentials / skills</p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {r.required_credentials.map((c) => (
                    <Badge key={c} tone="blue">
                      {c}
                    </Badge>
                  ))}
                </div>
              </div>
            )}
          </Card>
          <Card>
            <CardHeader title="Job postings" subtitle="Postings can only be created from an approved requisition." />
            {linkedJobs.length === 0 ? (
              <p className="text-sm text-ink-muted">{r.can.publish ? 'No posting yet — create one to start receiving applications.' : 'No postings.'}</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {linkedJobs.map((j) => (
                  <li key={j.id} className="flex items-center justify-between py-2.5">
                    <Link to={`/recruitment/jobs/${j.id}/pipeline`} className="text-sm font-medium text-brand-700 hover:underline">
                      {j.title}
                    </Link>
                    <span className="flex items-center gap-2 text-xs text-ink-muted">
                      {j.application_count} applications <StatusBadge status={j.status} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
        <div className="space-y-6">
          <Card>
            <CardHeader title="Budget" subtitle={`${r.department_name} sanctioned headcount`} />
            <BudgetIndicator budget={r.budget} />
            {r.over_budget_reason && (
              <div className="mt-4 rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
                <p className="font-semibold">Override justification</p>
                <p className="mt-0.5">{r.over_budget_reason}</p>
              </div>
            )}
          </Card>
          <Card>
            <CardHeader title="History" />
            <Timeline
              items={[...r.history].reverse().map((h) => ({
                id: h.id,
                title: h.action,
                meta: `${h.by_name} · ${formatDateTime(h.at)}`,
                body: h.note,
                tone: /reject|closed/i.test(h.action) ? 'red' : /approv|filled/i.test(h.action) ? 'green' : undefined,
              }))}
            />
          </Card>
        </div>
      </div>

      {d && (
        <ConfirmDialog
          open
          onClose={() => setConfirm(null)}
          title={d.title}
          message={d.message}
          confirmLabel={d.label}
          tone={d.tone}
          requireReason={d.reason}
          reasonLabel={d.reasonLabel}
          loading={action.isPending}
          onConfirm={(reason) => run(confirm!, reason)}
        />
      )}
      <RequisitionForm open={editing} onClose={() => setEditing(false)} initial={r} />
    </div>
  );
}
