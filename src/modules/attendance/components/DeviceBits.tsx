import { useState } from 'react';
import { BatteryFull, BatteryLow, BatteryMedium, BellOff, RefreshCw } from 'lucide-react';
import { Badge, Button, ConfirmDialog, EmptyState, ErrorState, Skeleton, StatusBadge } from '@/components/ui';
import { Can } from '@/auth/guards';
import { apiErrorMessage } from '@/lib/http';
import { cn, formatDateTime, fromNow } from '@/lib/utils';
import { useAckAlert, useDeviceAlerts, useDeviceCommand } from '../api';
import type { DeviceAlert, DeviceAlertType, DeviceHealth } from '../types';

const HEALTH_LABEL: Record<DeviceHealth, string> = { online: 'Online', offline: 'Offline', degraded: 'Degraded', never_seen: 'Never connected', decommissioned: 'Decommissioned' };

export function HealthBadge({ health }: { health: DeviceHealth }) {
  return <StatusBadge status={health === 'never_seen' ? 'pending' : health === 'decommissioned' ? 'closed' : health} label={HEALTH_LABEL[health]} />;
}

export function Battery({ value }: { value: number | null }) {
  if (value === null) return <span className="text-ink-muted">—</span>;
  const Icon = value < 20 ? BatteryLow : value < 60 ? BatteryMedium : BatteryFull;
  return (
    <span className={cn('inline-flex items-center gap-1 text-sm', value < 20 ? 'text-red-700' : 'text-ink-soft')}>
      <Icon className="h-4 w-4" aria-hidden />
      {value}%
    </span>
  );
}

export const ALERT_LABEL: Record<DeviceAlertType, string> = { offline: 'Offline', stale_sync: 'Stale sync', large_buffer: 'Large buffer', low_battery: 'Low battery', outdated_version: 'Outdated version' };

/** Device alert list with acknowledge + remediation actions (IT/admin only; HR sees read-only). */
export function AlertsList({ onlyOpen = false, limit }: { onlyOpen?: boolean; limit?: number }) {
  const alerts = useDeviceAlerts(onlyOpen ? { acknowledged: 'false' } : {});
  const ack = useAckAlert();
  const cmd = useDeviceCommand();
  const [confirmAck, setConfirmAck] = useState<DeviceAlert | null>(null);
  if (alerts.isLoading) return <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-16 w-full" />)}</div>;
  if (alerts.isError) return <ErrorState message={apiErrorMessage(alerts.error)} onRetry={() => alerts.refetch()} />;
  const items = (alerts.data ?? []).slice(0, limit ?? 999);
  if (!items.length) return <EmptyState icon={BellOff} title="No device alerts" description="All devices are reporting normally." />;
  return (
    <>
      <ul className="divide-y divide-slate-100">
        {items.map((a) => (
          <li key={a.id} className={cn('flex flex-wrap items-start justify-between gap-3 py-3', a.acknowledged && 'opacity-70')}>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status={a.severity === 'critical' ? 'failed' : 'warning'} label={a.severity === 'critical' ? 'Critical' : 'Warning'} />
                <Badge tone="gray">{ALERT_LABEL[a.type]}</Badge>
                <span className="text-sm font-medium text-ink">{a.device_name}</span>
                <span className="font-mono text-xs text-ink-muted">{a.device_code}</span>
              </div>
              <p className="mt-1 text-sm text-ink-soft">{a.message}</p>
              <p className="mt-0.5 text-xs text-ink-muted">
                {a.facility_name ?? 'Personal device'}
                {a.since ? ` · since ${fromNow(a.since)}` : ''}
                {a.acknowledged ? ` · acknowledged by ${a.acknowledged_by} ${formatDateTime(a.acknowledged_at)}` : ''}
              </p>
            </div>
            <Can permission="devices.manage">
              <div className="flex gap-1.5">
                {(a.type === 'stale_sync' || a.type === 'large_buffer' || a.type === 'offline') && (
                  <Button size="sm" variant="outline" icon={<RefreshCw className="h-3.5 w-3.5" />} loading={cmd.isPending && cmd.variables?.id === a.device_id} onClick={() => cmd.mutate({ id: a.device_id, command: 'resync' })}>
                    Force re-sync
                  </Button>
                )}
                {a.type === 'outdated_version' && (
                  <Button size="sm" variant="outline" onClick={() => cmd.mutate({ id: a.device_id, command: 'push-config' })}>
                    Push update
                  </Button>
                )}
                {!a.acknowledged && (
                  <Button size="sm" variant="ghost" onClick={() => setConfirmAck(a)}>
                    Acknowledge
                  </Button>
                )}
              </div>
            </Can>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={!!confirmAck}
        onClose={() => setConfirmAck(null)}
        loading={ack.isPending}
        title="Acknowledge alert?"
        message={confirmAck ? `${ALERT_LABEL[confirmAck.type]} on ${confirmAck.device_name}. Acknowledging stops repeat notifications; the alert clears when the device recovers.` : ''}
        confirmLabel="Acknowledge"
        onConfirm={() => confirmAck && ack.mutate(confirmAck.id, { onSuccess: () => setConfirmAck(null) })}
      />
    </>
  );
}
