import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, HelpCircle, RefreshCw, Send, WifiOff } from 'lucide-react';
import { Button, Card, CardHeader, DataTable, EmptyState, ErrorState, FilterBar, PageHeader, SearchInput, Select, Skeleton, StatCard, type Column } from '@/components/ui';
import { Can } from '@/auth/guards';
import { toOptions, useFacilities } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { cn, formatDateTime, formatTime, fromNow } from '@/lib/utils';
import { useDeviceCommand, useDeviceHealth } from '../api';
import { SOURCE_LABEL } from '../constants';
import { AlertsList, Battery, HealthBadge } from '../components/DeviceBits';
import type { Device, PunchSource } from '../types';

export default function DeviceHealthPage() {
  const health = useDeviceHealth(20_000);
  const facilities = useFacilities();
  const cmd = useDeviceCommand();
  const [facility, setFacility] = useState('');
  const [type, setType] = useState('');
  const [state, setState] = useState('');
  const [q, setQ] = useState('');
  const d = health.data;

  const rows = useMemo(
    () =>
      (d?.devices ?? []).filter(
        (x) => (!facility || x.facility_id === facility) && (!type || x.type === type) && (!state || x.health === state) && (!q || `${x.name} ${x.device_code}`.toLowerCase().includes(q.toLowerCase())),
      ),
    [d, facility, type, state, q],
  );
  const maxVol = Math.max(1, ...(d?.channel_volume.map((c) => c.count) ?? [1]));

  const columns: Column<Device>[] = [
    { key: 'dev', header: 'Device', cell: (x) => <div><p className="font-medium text-ink">{x.name}</p><p className="font-mono text-xs text-ink-muted">{x.device_code}</p></div> },
    { key: 'where', header: 'Facility / entry', cell: (x) => (x.type === 'app' ? <span className="text-xs">App · {x.assigned_employee?.name}</span> : <div className="text-xs"><p>{x.facility_name}</p><p className="text-ink-muted">{x.entry_point}</p></div>) },
    { key: 'health', header: 'Status', cell: (x) => <HealthBadge health={x.health} /> },
    { key: 'hb', header: 'Last heartbeat', cell: (x) => (x.last_heartbeat ? <span title={formatDateTime(x.last_heartbeat)}>{fromNow(x.last_heartbeat)}</span> : '—') },
    { key: 'sync', header: 'Last sync', cell: (x) => (x.last_sync ? <span title={formatDateTime(x.last_sync)}>{formatTime(x.last_sync)}</span> : '—') },
    { key: 'pend', header: 'Buffered', align: 'right', cell: (x) => <span className={cn(x.pending_count > 50 && 'font-semibold text-red-700')}>{x.pending_count}</span> },
    { key: 'bat', header: 'Battery', cell: (x) => <Battery value={x.battery} /> },
    { key: 'ver', header: 'Version', cell: (x) => <span className={cn(x.outdated && 'font-medium text-amber-700')}>{x.app_version ?? '—'}{x.outdated ? ' (outdated)' : ''}</span> },
    { key: 'iss', header: 'Issues', cell: (x) => (x.issues.length ? <ul className="space-y-0.5 text-xs text-ink-soft">{x.issues.map((i) => <li key={i}>• {i}</li>)}</ul> : <span className="text-xs text-ink-muted">None</span>) },
    {
      key: 'act',
      header: '',
      align: 'right',
      cell: (x) =>
        x.status === 'active' ? (
          <Can permission="devices.manage">
            <div className="flex justify-end gap-1">
              <Button size="icon" variant="ghost" title="Force re-sync" aria-label={`Force re-sync ${x.name}`} onClick={() => cmd.mutate({ id: x.id, command: 'resync' })}>
                <RefreshCw className="h-4 w-4" />
              </Button>
              <Button size="icon" variant="ghost" title="Push config update" aria-label={`Push config to ${x.name}`} onClick={() => cmd.mutate({ id: x.id, command: 'push-config' })}>
                <Send className="h-4 w-4" />
              </Button>
            </div>
          </Can>
        ) : null,
    },
  ];

  return (
    <div>
      <PageHeader
        title="Device health"
        subtitle={d ? `Live monitoring · as of ${formatTime(d.as_of)} · refreshes every 20 s · latest version ${d.latest_version}` : 'Live monitoring of kiosks, readers and app installs'}
        actions={
          <Button variant="outline" icon={<RefreshCw className={cn('h-4 w-4', health.isFetching && 'animate-spin')} />} onClick={() => health.refetch()}>
            Refresh
          </Button>
        }
      />
      {health.isError && !d ? (
        <Card>
          <ErrorState message={apiErrorMessage(health.error)} onRetry={() => health.refetch()} />
        </Card>
      ) : (
        <>
          <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
            {!d ? (
              Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[84px]" />)
            ) : (
              <>
                <StatCard label="Online" value={d.counts.online} icon={CheckCircle2} tone="green" onClick={() => setState(state === 'online' ? '' : 'online')} />
                <StatCard label="Degraded" value={d.counts.degraded} icon={AlertTriangle} tone="amber" onClick={() => setState(state === 'degraded' ? '' : 'degraded')} />
                <StatCard label="Offline" value={d.counts.offline} icon={WifiOff} tone="red" onClick={() => setState(state === 'offline' ? '' : 'offline')} />
                <StatCard label="Never connected" value={d.counts.never_seen} icon={HelpCircle} tone="gray" onClick={() => setState(state === 'never_seen' ? '' : 'never_seen')} />
              </>
            )}
          </div>

          <div className="mb-6 grid gap-4 lg:grid-cols-[1fr_340px]">
            <Card>
              <CardHeader title="Open alerts" actions={<Link to="/devices/alerts" className="text-xs font-medium text-brand-700 hover:underline">View all</Link>} />
              <AlertsList onlyOpen limit={4} />
            </Card>
            <Card>
              <CardHeader title="Punches by channel" subtitle="Last 7 days, accepted + flagged" />
              {!d ? (
                <Skeleton className="h-32 w-full" />
              ) : (
                <ul className="space-y-3">
                  {d.channel_volume.map((c) => (
                    <li key={c.channel}>
                      <div className="mb-1 flex justify-between text-xs">
                        <span className="text-ink-soft">{SOURCE_LABEL[c.channel as PunchSource] ?? c.channel}</span>
                        <span className="font-medium text-ink">{c.count}</span>
                      </div>
                      <div className="h-2 rounded-full bg-slate-100" title={`${c.count} punches`}>
                        <div className="h-full rounded-full bg-brand-600" style={{ width: `${(c.count / maxVol) * 100}%` }} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          <FilterBar>
            <SearchInput value={q} onChange={setQ} placeholder="Search device…" />
            <Select aria-label="Facility" value={facility} onChange={(e) => setFacility(e.target.value)} options={toOptions(facilities.data)} placeholder="All facilities" />
            <Select aria-label="Type" value={type} onChange={(e) => setType(e.target.value)} options={[{ value: 'kiosk', label: 'Kiosk' }, { value: 'reader', label: 'Card reader' }, { value: 'app', label: 'App install' }]} placeholder="All types" />
            <Select aria-label="Status" value={state} onChange={(e) => setState(e.target.value)} options={[{ value: 'online', label: 'Online' }, { value: 'degraded', label: 'Degraded' }, { value: 'offline', label: 'Offline' }, { value: 'never_seen', label: 'Never connected' }]} placeholder="Any status" />
          </FilterBar>
          <DataTable columns={columns} rows={d ? rows : undefined} rowKey={(x) => x.id} loading={health.isLoading} dense empty={<EmptyState title="No devices match" />} />
        </>
      )}
    </div>
  );
}
