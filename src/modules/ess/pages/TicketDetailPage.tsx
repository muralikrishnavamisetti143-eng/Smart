import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { CheckCircle2, FileText, HelpCircle, Lock, MessageSquare, Play, RotateCcw, Send, UserCheck, XCircle } from 'lucide-react';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  CardHeader,
  ConfirmDialog,
  DescriptionList,
  EmptyState,
  ErrorState,
  Field,
  PageHeader,
  Select,
  Textarea,
  Timeline,
} from '@/components/ui';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { cn, formatDateTime, fromNow, titleCase } from '@/lib/utils';
import { helpdeskApi, keys, useAgents, useTicket } from '../api';
import { DetailSkeleton, EssStatus, PriorityBadge } from '../components/shared';
import type { Ticket, TicketEvent } from '../types';

function eventTitle(e: TicketEvent) {
  switch (e.event_type) {
    case 'created':
      return 'Request raised';
    case 'assigned':
      return `Assigned to ${e.new_value}`;
    case 'team_changed':
      return `Routed from ${e.old_value} to ${e.new_value} team`;
    case 'info_requested':
      return 'More information requested';
    case 'reopened':
      return 'Reopened';
    case 'comment':
      return 'Comment';
    default:
      return `Status changed: ${titleCase(e.old_value)} → ${titleCase(e.new_value)}`;
  }
}

const tone = (e: TicketEvent) =>
  e.event_type === 'info_requested' ? 'amber' : e.new_value === 'resolved' || e.new_value === 'closed' ? 'green' : e.event_type === 'reopened' ? 'red' : undefined;

export default function TicketDetailPage() {
  const { id } = useParams();
  const t = useTicket(id);

  if (t.isLoading) return <DetailSkeleton />;
  if (t.isError || !t.data)
    return (
      <Card>
        {apiErrorCode(t.error) === 'not_found' ? (
          <EmptyState
            title="Request not available"
            description="It may not exist, or you may not have access to it."
            action={
              <Link to="/helpdesk">
                <Button variant="outline">Back to Help Desk</Button>
              </Link>
            }
          />
        ) : (
          <ErrorState message={apiErrorMessage(t.error)} onRetry={() => t.refetch()} />
        )}
      </Card>
    );

  return <TicketView ticket={t.data} />;
}

const invalidate = [keys.tickets, keys.myRequests];

function TicketView({ ticket: t }: { ticket: Ticket }) {
  const agent = !!t.can_act;
  const [message, setMessage] = useState('');
  const [internal, setInternal] = useState(false);
  const [dialog, setDialog] = useState<null | 'info' | 'resolve' | 'close' | 'reopen' | 'start'>(null);
  const agents = useAgents(t.assigned_team, agent);

  const comment = useApiMutation((v: { message: string; visibility: 'public' | 'internal' }) => helpdeskApi.comment(t.id, v), {
    invalidate,
    success: 'Comment added',
    onSuccess: () => {
      setMessage('');
      setInternal(false);
    },
  });
  const status = useApiMutation((v: { status: string; note?: string }) => helpdeskApi.status(t.id, v), {
    invalidate,
    success: (r) => `${r.ticket_no} is now ${titleCase(r.status).toLowerCase()}`,
    onSuccess: () => setDialog(null),
  });
  const reopen = useApiMutation((reason: string) => helpdeskApi.reopen(t.id, reason), { invalidate, success: 'Request reopened', onSuccess: () => setDialog(null) });
  const assign = useApiMutation((v: { assigned_to?: string | null; team?: 'IT' | 'HR' }) => helpdeskApi.assign(t.id, v), { invalidate, success: 'Assignment updated' });

  const active = !['resolved', 'closed'].includes(t.status);
  const overdue = active && new Date(t.due_at).getTime() < Date.now();

  return (
    <div>
      <PageHeader
        breadcrumbs={
          <Link to={agent && !t.is_requester ? '/helpdesk/queue' : '/helpdesk'} className="hover:underline">
            {agent && !t.is_requester ? 'Help Desk Queue' : 'Help Desk'}
          </Link>
        }
        title={t.subject}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-mono">{t.ticket_no}</span>
            <EssStatus status={t.status} agentView={agent && !t.is_requester} />
            <PriorityBadge priority={t.priority} />
            {t.hr_private && (
              <Badge tone="red" icon={<Lock className="h-3 w-3" />}>
                HR-private
              </Badge>
            )}
          </span>
        }
        actions={
          <>
            {t.is_requester && t.status === 'resolved' && (
              <Button variant="success" icon={<CheckCircle2 className="h-4 w-4" />} onClick={() => setDialog('close')}>
                Confirm & close
              </Button>
            )}
            {(t.status === 'resolved' || t.status === 'closed') && (
              <Button variant="outline" icon={<RotateCcw className="h-4 w-4" />} onClick={() => setDialog('reopen')}>
                Reopen
              </Button>
            )}
            {t.is_requester && !agent && (t.status === 'open' || t.status === 'assigned') && (
              <Button variant="ghost" onClick={() => setDialog('close')}>
                Cancel request
              </Button>
            )}
          </>
        }
      />

      {t.is_requester && t.status === 'awaiting_info' && (
        <Alert tone="amber" title="The team needs more information" className="mb-4">
          Reply below — your request moves back to “In progress” as soon as you respond.
        </Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardHeader title="Description" subtitle={`Raised ${formatDateTime(t.created_at)} by ${t.requester?.name ?? '—'}`} />
            <p className="whitespace-pre-wrap text-sm text-ink-soft">{t.description}</p>
            {t.attachment && (
              <p className="mt-3 inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-ink-soft">
                <FileText className="h-4 w-4 text-brand-600" /> {t.attachment.name} · {(t.attachment.size / 1024).toFixed(0)} KB
              </p>
            )}
          </Card>

          <Card>
            <CardHeader title="Activity" subtitle="Status history is permanent and cannot be edited." />
            <Timeline
              items={t.events.map((e) => ({
                id: e.id,
                title: (
                  <span className="flex flex-wrap items-center gap-2">
                    {eventTitle(e)}
                    {e.visibility === 'internal' && (
                      <Badge tone="amber" icon={<Lock className="h-3 w-3" />}>
                        Internal note
                      </Badge>
                    )}
                  </span>
                ),
                meta: `${e.actor_name} · ${formatDateTime(e.timestamp)}`,
                body: e.comment ? (
                  <p className={cn('whitespace-pre-wrap rounded-lg px-3 py-2', e.visibility === 'internal' ? 'bg-amber-50' : 'bg-slate-50')}>{e.comment}</p>
                ) : undefined,
                tone: tone(e),
              }))}
            />

            {t.status !== 'closed' ? (
              <form
                className="mt-6 space-y-3 border-t border-slate-100 pt-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (message.trim().length >= 2) comment.mutate({ message: message.trim(), visibility: internal ? 'internal' : 'public' });
                }}
              >
                <Field label={agent ? 'Add a comment' : 'Reply to the team'} htmlFor="tkt-msg">
                  <Textarea
                    id="tkt-msg"
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    placeholder={internal ? 'Internal note — visible to agents only' : 'Write a message…'}
                    className={internal ? 'bg-amber-50/50' : undefined}
                  />
                </Field>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {agent ? (
                    <div className="inline-flex rounded-lg border border-slate-200 p-0.5 text-xs" role="radiogroup" aria-label="Comment visibility">
                      {[
                        { v: false, label: 'Public reply', icon: MessageSquare },
                        { v: true, label: 'Internal note', icon: Lock },
                      ].map((o) => (
                        <button
                          type="button"
                          key={o.label}
                          role="radio"
                          aria-checked={internal === o.v}
                          onClick={() => setInternal(o.v)}
                          className={cn('inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5', internal === o.v ? 'bg-brand-600 text-white' : 'text-ink-soft hover:bg-slate-100')}
                        >
                          <o.icon className="h-3.5 w-3.5" /> {o.label}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <span />
                  )}
                  <Button type="submit" icon={<Send className="h-4 w-4" />} loading={comment.isPending} disabled={message.trim().length < 2}>
                    {internal ? 'Add note' : 'Send'}
                  </Button>
                </div>
              </form>
            ) : (
              <p className="mt-6 border-t border-slate-100 pt-4 text-sm text-ink-muted">This request is closed. Reopen it to continue the conversation.</p>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Details" />
            <DescriptionList
              cols={1}
              items={[
                {
                  label: 'Requester',
                  value: (
                    <span className="flex items-center gap-2">
                      <Avatar name={t.requester?.name} size="sm" />
                      <span>
                        {t.requester?.name}
                        <span className="block text-xs text-ink-muted">{[t.requester?.designation, t.requester?.department].filter(Boolean).join(' · ')}</span>
                      </span>
                    </span>
                  ),
                },
                { label: 'Category', value: `${t.category} · ${t.subcategory}` },
                { label: 'Team', value: t.assigned_team },
                { label: 'Handled by', value: t.assignee?.name ?? 'Not yet assigned' },
                {
                  label: 'Target resolution',
                  value: (
                    <span className={cn(overdue && 'font-semibold text-red-600')}>
                      {formatDateTime(t.due_at)} {active && `(${overdue ? 'overdue' : fromNow(t.due_at)})`}
                    </span>
                  ),
                },
                { label: 'Resolved', value: formatDateTime(t.resolved_at), hidden: !t.resolved_at },
                { label: 'Last updated', value: fromNow(t.updated_at) },
              ]}
            />
          </Card>

          {agent && (
            <Card>
              <CardHeader title="Agent actions" />
              <div className="space-y-4">
                <Field label="Assignee" htmlFor="tkt-assignee">
                  <div className="flex gap-2">
                    <Select
                      id="tkt-assignee"
                      className="flex-1"
                      value={t.assigned_to ?? ''}
                      disabled={!active || assign.isPending}
                      onChange={(e) => e.target.value && assign.mutate({ assigned_to: e.target.value })}
                      placeholder="Unassigned"
                      options={(agents.data ?? []).map((a) => ({ value: a.id, label: a.name }))}
                    />
                    <Button variant="outline" size="icon" aria-label="Assign to me" title="Assign to me" disabled={!active} onClick={() => assign.mutate({ assigned_to: 'me' })}>
                      <UserCheck className="h-4 w-4" />
                    </Button>
                  </div>
                </Field>
                {!t.hr_private && active && (
                  <Field label="Route to team" hint="Use when the request was raised under the wrong team.">
                    <Select
                      value={t.assigned_team}
                      onChange={(e) => assign.mutate({ team: e.target.value as 'IT' | 'HR' })}
                      options={[
                        { value: 'IT', label: 'IT team' },
                        { value: 'HR', label: 'HR team' },
                      ]}
                    />
                  </Field>
                )}
                {t.hr_private && <p className="text-xs text-ink-muted">HR-private requests can't be routed to IT.</p>}
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
                  {(t.status === 'open' || t.status === 'assigned' || t.status === 'awaiting_info') && (
                    <Button variant="outline" icon={<Play className="h-4 w-4" />} onClick={() => setDialog('start')}>
                      {t.status === 'awaiting_info' ? 'Resume work' : 'Start work'}
                    </Button>
                  )}
                  {(t.status === 'assigned' || t.status === 'in_progress') && (
                    <Button variant="outline" icon={<HelpCircle className="h-4 w-4" />} onClick={() => setDialog('info')}>
                      Request info
                    </Button>
                  )}
                  {active && (
                    <Button variant="success" icon={<CheckCircle2 className="h-4 w-4" />} onClick={() => setDialog('resolve')}>
                      Resolve
                    </Button>
                  )}
                  {t.status === 'resolved' && (
                    <Button variant="outline" icon={<XCircle className="h-4 w-4" />} onClick={() => setDialog('close')}>
                      Close
                    </Button>
                  )}
                </div>
              </div>
            </Card>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={dialog === 'start'}
        onClose={() => setDialog(null)}
        onConfirm={() => status.mutate({ status: 'in_progress' })}
        loading={status.isPending}
        title="Start working on this request?"
        message={!t.assigned_to ? 'It will be assigned to you.' : 'The requester will see it as “In progress”.'}
        confirmLabel="Start"
      />
      <ConfirmDialog
        open={dialog === 'info'}
        onClose={() => setDialog(null)}
        onConfirm={(note) => status.mutate({ status: 'awaiting_info', note })}
        loading={status.isPending}
        requireReason
        reasonLabel="What information do you need? (sent to the requester)"
        title="Request more information"
        confirmLabel="Send request"
      />
      <ConfirmDialog
        open={dialog === 'resolve'}
        onClose={() => setDialog(null)}
        onConfirm={(note) => status.mutate({ status: 'resolved', note })}
        loading={status.isPending}
        tone="success"
        requireReason
        reasonLabel="Resolution note (shared with the requester)"
        title="Resolve this request?"
        confirmLabel="Resolve"
      />
      <ConfirmDialog
        open={dialog === 'close'}
        onClose={() => setDialog(null)}
        onConfirm={() => status.mutate({ status: 'closed', note: t.is_requester ? (t.status === 'resolved' ? 'Confirmed resolved by requester' : 'Cancelled by requester') : undefined })}
        loading={status.isPending}
        title={t.is_requester && t.status !== 'resolved' ? 'Cancel this request?' : 'Close this request?'}
        message="Closed requests can be reopened within 14 days."
        confirmLabel={t.is_requester && t.status !== 'resolved' ? 'Cancel request' : 'Close'}
      />
      <ConfirmDialog
        open={dialog === 'reopen'}
        onClose={() => setDialog(null)}
        onConfirm={(reason) => reopen.mutate(reason ?? '')}
        loading={reopen.isPending}
        tone="danger"
        requireReason
        reasonLabel="Why are you reopening it?"
        title="Reopen this request?"
        confirmLabel="Reopen"
      />
    </div>
  );
}
