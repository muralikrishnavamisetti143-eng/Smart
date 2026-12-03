import { useState } from 'react';
import { matchPath, useNavigate } from 'react-router-dom';
import { Bell, BellOff, CheckCheck, ChevronRight, Link2Off, ShieldOff } from 'lucide-react';
import { Button, Card, EmptyState, ErrorState, Modal, PageHeader, Tabs } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { modules } from '@/modules/registry';
import { apiErrorMessage } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { cn, formatDateTime, fromNow } from '@/lib/utils';
import { keys, notificationsApi, useNotifications } from '../api';
import { ListSkeleton } from '../components/shared';
import type { NotificationItem } from '../types';

const PAGE_SIZE = 20;

type LinkCheck = { ok: true } | { ok: false; reason: 'forbidden' | 'missing' };

export default function NotificationsPage() {
  const navigate = useNavigate();
  const { can } = usePermissions();
  const [tab, setTab] = useState<'all' | 'unread'>('all');
  const [page, setPage] = useState(1);
  const [unavailable, setUnavailable] = useState<'forbidden' | 'missing' | null>(null);
  const list = useNotifications({ unread: tab === 'unread', page, page_size: PAGE_SIZE });

  const markRead = useApiMutation((id: string) => notificationsApi.read(id), { invalidate: [keys.notifications] });
  const markAll = useApiMutation(() => notificationsApi.readAll(), { invalidate: [keys.notifications], success: 'All notifications marked as read' });

  /** Deep links are re-authorised: unknown or forbidden targets show "not available" instead of navigating. */
  const checkLink = (link: string): LinkCheck => {
    const path = link.split('?')[0]!.split('#')[0]!;
    const routes = modules.flatMap((m) => m.routes);
    const route = routes.find((r) => matchPath({ path: r.path, end: true }, path));
    if (!route) return { ok: false, reason: 'missing' };
    if (!can(route.permission)) return { ok: false, reason: 'forbidden' };
    return { ok: true };
  };

  const open = (n: NotificationItem) => {
    if (!n.read) markRead.mutate(n.id);
    if (!n.link) return;
    const res = checkLink(n.link);
    if (res.ok) navigate(n.link);
    else setUnavailable(res.reason);
  };

  const data = list.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="Notifications"
        subtitle="Alerts about your requests, approvals, roster, payslips and hospital notices."
        actions={
          <Button variant="outline" icon={<CheckCheck className="h-4 w-4" />} disabled={!data?.unread} loading={markAll.isPending} onClick={() => markAll.mutate(undefined)}>
            Mark all as read
          </Button>
        }
      />
      <Tabs
        className="mb-4"
        value={tab}
        onChange={(k) => {
          setTab(k as 'all' | 'unread');
          setPage(1);
        }}
        tabs={[
          { key: 'all', label: 'All' },
          { key: 'unread', label: 'Unread', count: data?.unread },
        ]}
      />

      {list.isLoading && <ListSkeleton rows={6} />}
      {list.isError && (
        <Card>
          <ErrorState message={apiErrorMessage(list.error)} onRetry={() => list.refetch()} />
        </Card>
      )}
      {data && data.items.length === 0 && (
        <Card>
          <EmptyState
            icon={tab === 'unread' ? BellOff : Bell}
            title={tab === 'unread' ? 'No unread notifications' : 'No notifications yet'}
            description={tab === 'unread' ? "You're all caught up." : 'When something needs your attention it will show up here.'}
            action={
              tab === 'unread' ? (
                <Button variant="outline" size="sm" onClick={() => setTab('all')}>
                  View all
                </Button>
              ) : undefined
            }
          />
        </Card>
      )}
      {data && data.items.length > 0 && (
        <Card padded={false}>
          <ul className="divide-y divide-slate-100">
            {data.items.map((n) => (
              <li key={n.id} className={cn('flex items-start gap-3 px-4 py-3', !n.read && 'bg-brand-50/40')}>
                <span className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', n.read ? 'bg-transparent' : 'bg-brand-600')} aria-hidden />
                <button className="min-w-0 flex-1 text-left" onClick={() => open(n)}>
                  <p className={cn('text-sm text-ink', !n.read && 'font-semibold')}>
                    {n.title}
                    {!n.read && <span className="sr-only"> (unread)</span>}
                  </p>
                  {n.body && <p className="mt-0.5 line-clamp-2 text-sm text-ink-muted">{n.body}</p>}
                  <p className="mt-1 text-xs text-ink-muted" title={formatDateTime(n.created_at)}>
                    {fromNow(n.created_at)}
                  </p>
                </button>
                <div className="flex shrink-0 items-center gap-1">
                  {!n.read && (
                    <Button variant="ghost" size="sm" onClick={() => markRead.mutate(n.id)} aria-label={`Mark "${n.title}" as read`}>
                      Mark read
                    </Button>
                  )}
                  {n.link && <ChevronRight className="h-4 w-4 text-ink-muted" aria-hidden />}
                </div>
              </li>
            ))}
          </ul>
          {pages > 1 && (
            <div className="flex items-center justify-between border-t border-slate-100 px-4 py-2.5 text-xs text-ink-muted">
              <span>
                Page {page} of {pages} · {data.total} total
              </span>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                  Previous
                </Button>
                <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
                  Next
                </Button>
              </div>
            </div>
          )}
        </Card>
      )}

      <Modal
        open={!!unavailable}
        onClose={() => setUnavailable(null)}
        title="Not available"
        size="sm"
        footer={<Button onClick={() => setUnavailable(null)}>OK</Button>}
      >
        <div className="flex items-start gap-3 text-sm text-ink-soft">
          {unavailable === 'forbidden' ? <ShieldOff className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" /> : <Link2Off className="mt-0.5 h-5 w-5 shrink-0 text-slate-400" />}
          <p>
            {unavailable === 'forbidden'
              ? 'You no longer have access to the item this notification points to (your role or data scope may have changed).'
              : 'The item this notification points to is no longer available. It may have been removed or moved.'}
          </p>
        </div>
      </Modal>
    </div>
  );
}
