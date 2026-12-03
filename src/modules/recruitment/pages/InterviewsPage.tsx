import { useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock, MessageSquarePlus, Video, MapPin } from 'lucide-react';
import { Alert, Badge, Button, ConfirmDialog, DataTable, EmptyState, Field, Input, Modal, PageHeader, StatusBadge, Tabs, type Column } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { dayjs, formatDateTime } from '@/lib/utils';
import { useInterviews, useUpdateInterview } from '../api';
import type { Interview } from '../types';
import { FeedbackModal } from '../components/FeedbackModal';

export default function InterviewsPage() {
  const { can } = usePermissions();
  const isHr = can('recruitment.view');
  const canManage = can('recruitment.manage');
  const [tab, setTab] = useState(isHr ? 'upcoming' : 'mine');
  const params = tab === 'mine' ? { mine: 'true' } : tab === 'upcoming' ? { status: 'scheduled' } : { status: 'completed,cancelled,no_show' };
  const list = useInterviews(params);
  const mine = useInterviews({ mine: 'true' });
  const update = useUpdateInterview();
  const [feedbackFor, setFeedbackFor] = useState<Interview | null>(null);
  const [cancel, setCancel] = useState<{ i: Interview; kind: 'cancelled' | 'no_show' } | null>(null);
  const [resched, setResched] = useState<Interview | null>(null);
  const [newTime, setNewTime] = useState('');

  const due = (mine.data?.items ?? []).filter((i) => i.my_feedback_due && dayjs(i.scheduled_at).isBefore(dayjs()));

  const columns: Column<Interview>[] = [
    {
      key: 'cand',
      header: 'Candidate',
      cell: (i) => (
        <div>
          <Link to={`/recruitment/candidates/${i.candidate_id}`} className="font-medium text-ink hover:text-brand-700" onClick={(e) => e.stopPropagation()}>
            {i.candidate_name}
          </Link>
          <p className="text-xs text-ink-muted">{i.job_title}</p>
        </div>
      ),
    },
    { key: 'round', header: 'Round', cell: (i) => i.round },
    { key: 'when', header: 'When', cell: (i) => <span className="whitespace-nowrap">{formatDateTime(i.scheduled_at)}</span> },
    {
      key: 'mode',
      header: 'Mode',
      cell: (i) =>
        i.mode === 'online' ? (
          i.meeting_link && i.status === 'scheduled' ? (
            <a href={i.meeting_link} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-brand-700 hover:underline">
              <Video className="h-3.5 w-3.5" /> Join link
            </a>
          ) : (
            <span className="inline-flex items-center gap-1">
              <Video className="h-3.5 w-3.5" /> Online
            </span>
          )
        ) : (
          <span className="inline-flex items-center gap-1">
            <MapPin className="h-3.5 w-3.5" /> {i.location}
          </span>
        ),
    },
    { key: 'panel', header: 'Panel', cell: (i) => <span className="text-xs">{i.interviewers.map((p) => p.name).join(', ')}</span> },
    {
      key: 'fb',
      header: 'Feedback',
      cell: (i) =>
        i.feedback_pending.length === 0 ? (
          <Badge tone="green">Complete{i.average_score != null ? ` · ${i.average_score}/5` : ''}</Badge>
        ) : (
          <Badge tone="amber">{i.feedback_pending.length} pending</Badge>
        ),
    },
    { key: 'status', header: 'Status', cell: (i) => <StatusBadge status={i.status} /> },
    {
      key: 'actions',
      header: '',
      align: 'right',
      cell: (i) => (
        <div className="flex justify-end gap-1.5">
          {i.my_feedback_due && (
            <Button size="sm" icon={<MessageSquarePlus className="h-3.5 w-3.5" />} onClick={() => setFeedbackFor(i)}>
              Feedback
            </Button>
          )}
          {canManage && i.status === 'scheduled' && (
            <>
              <Button size="sm" variant="outline" onClick={() => { setResched(i); setNewTime(dayjs(i.scheduled_at).add(1, 'day').format('YYYY-MM-DDTHH:mm')); }}>
                Reschedule
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setCancel({ i, kind: dayjs(i.scheduled_at).isBefore(dayjs()) ? 'no_show' : 'cancelled' })}>
                {dayjs(i.scheduled_at).isBefore(dayjs()) ? 'No-show' : 'Cancel'}
              </Button>
            </>
          )}
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader title="Interviews" subtitle={isHr ? 'Panels, slots and interviewer feedback.' : 'Interviews you are on the panel for. You see only your assigned candidates and your own feedback.'} />
      {due.length > 0 && (
        <Alert tone="amber" className="mb-4" title={`Feedback pending — ${due.length} interview${due.length > 1 ? 's' : ''}`}>
          Selection decisions are blocked until every panel member submits feedback.
        </Alert>
      )}
      <Tabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'mine', label: 'My panels', count: mine.data?.items.filter((i) => i.my_feedback_due).length },
          { key: 'upcoming', label: 'All scheduled', hidden: !isHr },
          { key: 'past', label: 'Completed / cancelled', hidden: !isHr },
        ]}
      />
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(i) => i.id}
        loading={list.isLoading}
        error={list.isError ? apiErrorMessage(list.error) : null}
        onRetry={() => list.refetch()}
        empty={<EmptyState icon={CalendarClock} title={tab === 'mine' ? 'You are not on any interview panels' : 'No interviews'} description={isHr ? 'Schedule interviews from the pipeline board or a candidate profile.' : undefined} />}
      />
      {feedbackFor && <FeedbackModal open onClose={() => setFeedbackFor(null)} interview={feedbackFor} />}
      <ConfirmDialog
        open={!!cancel}
        onClose={() => setCancel(null)}
        title={cancel?.kind === 'no_show' ? 'Mark as no-show?' : 'Cancel interview?'}
        message={cancel?.kind === 'no_show' ? 'Record that the candidate did not attend. You can schedule a new slot afterwards.' : 'The panel and candidate will be notified.'}
        confirmLabel={cancel?.kind === 'no_show' ? 'Mark no-show' : 'Cancel interview'}
        tone="danger"
        loading={update.isPending}
        onConfirm={async () => {
          if (!cancel) return;
          await update.mutateAsync({ id: cancel.i.id, status: cancel.kind });
          setCancel(null);
        }}
      />
      <Modal
        open={!!resched}
        onClose={() => setResched(null)}
        size="sm"
        title="Reschedule interview"
        description={resched ? `${resched.candidate_name} · ${resched.round}` : undefined}
        footer={
          <>
            <Button variant="outline" onClick={() => setResched(null)}>
              Cancel
            </Button>
            <Button
              loading={update.isPending}
              disabled={!newTime || dayjs(newTime).isBefore(dayjs())}
              onClick={async () => {
                if (!resched) return;
                await update.mutateAsync({ id: resched.id, scheduled_at: dayjs(newTime).toISOString() });
                setResched(null);
              }}
            >
              Reschedule &amp; notify
            </Button>
          </>
        }
      >
        <Field label="New date & time" required error={newTime && dayjs(newTime).isBefore(dayjs()) ? 'Must be in the future' : undefined}>
          <Input type="datetime-local" value={newTime} onChange={(e) => setNewTime(e.target.value)} />
        </Field>
      </Modal>
    </div>
  );
}
