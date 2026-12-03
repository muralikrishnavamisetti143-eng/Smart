import { useState } from 'react';
import { Ban, KeyRound, MonitorCog, Pencil, Plus } from 'lucide-react';
import { Badge, Button, ConfirmDialog, DataTable, EmptyState, FilterBar, PageHeader, SearchInput, Select, StatusBadge, type Column } from '@/components/ui';
import { Can } from '@/auth/guards';
import { toOptions, useFacilities } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { formatDate, fromNow } from '@/lib/utils';
import { useDecommission, useDevices, useRotateToken } from '../api';
import { EditDeviceDrawer, KioskConfigDrawer, RegisterDeviceModal, TokenRevealModal } from '../components/DeviceForms';
import { HealthBadge } from '../components/DeviceBits';
import type { Device, TokenIssue } from '../types';

const TYPE_LABEL = { kiosk: 'Kiosk', reader: 'Card reader', app: 'App install' } as const;

export default function DevicesPage() {
  const [facility, setFacility] = useState('');
  const [type, setType] = useState('');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const facilities = useFacilities();
  const devices = useDevices({ facility_id: facility, type, status, q });
  const [registerOpen, setRegisterOpen] = useState(false);
  const [issued, setIssued] = useState<{ token: TokenIssue; device: Device } | null>(null);
  const [edit, setEdit] = useState<Device | null>(null);
  const [kiosk, setKiosk] = useState<Device | null>(null);
  const [rotate, setRotate] = useState<Device | null>(null);
  const [decom, setDecom] = useState<Device | null>(null);
  const rotateM = useRotateToken((t) => {
    if (rotate) setIssued({ token: t, device: rotate });
    setRotate(null);
  });
  const decomM = useDecommission(() => setDecom(null));

  const columns: Column<Device>[] = [
    {
      key: 'dev',
      header: 'Device',
      cell: (d) => (
        <div>
          <p className="font-medium text-ink">{d.name}</p>
          <p className="font-mono text-xs text-ink-muted">{d.device_code}</p>
        </div>
      ),
    },
    { key: 'type', header: 'Type', cell: (d) => TYPE_LABEL[d.type] },
    { key: 'where', header: 'Facility / entry point', cell: (d) => (d.type === 'app' ? <span className="text-sm">Assigned to {d.assigned_employee?.name ?? '—'}</span> : <div className="text-sm"><p>{d.facility_name ?? '—'}</p><p className="text-xs text-ink-muted">{d.entry_point}</p></div>) },
    { key: 'status', header: 'Lifecycle', cell: (d) => <StatusBadge status={d.status === 'provisioned' ? 'pending' : d.status === 'decommissioned' ? 'closed' : 'active'} label={d.status === 'provisioned' ? 'Provisioned' : d.status === 'decommissioned' ? 'Decommissioned' : 'Active'} /> },
    { key: 'health', header: 'Health', cell: (d) => <div><HealthBadge health={d.health} /><p className="mt-0.5 text-xs text-ink-muted">{d.last_heartbeat ? `seen ${fromNow(d.last_heartbeat)}` : 'never connected'}</p></div> },
    { key: 'ver', header: 'Version', cell: (d) => (d.app_version ? <span className="inline-flex items-center gap-1.5 text-sm">{d.app_version}{d.outdated && <Badge tone="amber">Update</Badge>}</span> : '—') },
    { key: 'tok', header: 'Token', cell: (d) => (d.token_ref ? <span className="text-xs"><span className="font-mono">{d.token_ref}</span><br /><span className="text-ink-muted">issued {formatDate(d.token_issued_at)}</span></span> : <span className="text-xs text-ink-muted">revoked</span>) },
    {
      key: 'act',
      header: '',
      align: 'right',
      cell: (d) =>
        d.status === 'decommissioned' ? (
          <span className="text-xs text-ink-muted">Retired {formatDate(d.decommissioned_at)}</span>
        ) : (
          <Can permission="devices.manage">
            <div className="flex justify-end gap-1">
              <Button size="icon" variant="ghost" onClick={() => setEdit(d)} aria-label={`Edit ${d.name}`} title="Edit / assign">
                <Pencil className="h-4 w-4" />
              </Button>
              {d.type === 'kiosk' && (
                <Button size="icon" variant="ghost" onClick={() => setKiosk(d)} aria-label={`Kiosk config for ${d.name}`} title="Kiosk configuration">
                  <MonitorCog className="h-4 w-4" />
                </Button>
              )}
              <Button size="icon" variant="ghost" onClick={() => setRotate(d)} aria-label={`Rotate token for ${d.name}`} title="Issue / rotate token">
                <KeyRound className="h-4 w-4" />
              </Button>
              <Button size="icon" variant="ghost" onClick={() => setDecom(d)} aria-label={`Decommission ${d.name}`} title="Decommission">
                <Ban className="h-4 w-4 text-red-600" />
              </Button>
            </div>
          </Can>
        ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="Attendance devices"
        subtitle="Kiosks, access-card readers and registered app installs. Devices authenticate with their own scoped token, separate from user logins."
        actions={
          <Can permission="devices.manage">
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setRegisterOpen(true)}>
              Register device
            </Button>
          </Can>
        }
      />
      <FilterBar>
        <SearchInput value={q} onChange={setQ} placeholder="Search name, code, entry point…" />
        <Select aria-label="Facility" value={facility} onChange={(e) => setFacility(e.target.value)} options={toOptions(facilities.data)} placeholder="All facilities" />
        <Select aria-label="Type" value={type} onChange={(e) => setType(e.target.value)} options={Object.entries(TYPE_LABEL).map(([value, label]) => ({ value, label }))} placeholder="All types" />
        <Select aria-label="Lifecycle" value={status} onChange={(e) => setStatus(e.target.value)} options={[{ value: 'active', label: 'Active' }, { value: 'provisioned', label: 'Provisioned' }, { value: 'decommissioned', label: 'Decommissioned' }]} placeholder="Any status" />
      </FilterBar>
      <DataTable
        columns={columns}
        rows={devices.data?.items}
        rowKey={(d) => d.id}
        loading={devices.isLoading}
        error={devices.isError ? apiErrorMessage(devices.error) : null}
        onRetry={() => devices.refetch()}
        empty={<EmptyState title="No devices" description="Register a kiosk or card reader to start capturing punches." action={<Can permission="devices.manage"><Button onClick={() => setRegisterOpen(true)}>Register device</Button></Can>} />}
      />

      <RegisterDeviceModal open={registerOpen} onClose={() => setRegisterOpen(false)} onIssued={(token, device) => setIssued({ token, device })} />
      <TokenRevealModal issue={issued?.token ?? null} device={issued?.device} onClose={() => setIssued(null)} />
      <EditDeviceDrawer device={edit} onClose={() => setEdit(null)} />
      <KioskConfigDrawer device={kiosk} onClose={() => setKiosk(null)} />
      <ConfirmDialog
        open={!!rotate}
        onClose={() => setRotate(null)}
        loading={rotateM.isPending}
        title={`Rotate token for ${rotate?.name ?? ''}?`}
        message="A new token is issued and shown once. The current token stops working immediately — update the device before it next syncs or its punches will be rejected (buffered punches are kept on the device)."
        confirmLabel="Rotate token"
        onConfirm={() => rotate && rotateM.mutate(rotate.id)}
      />
      <ConfirmDialog
        open={!!decom}
        onClose={() => setDecom(null)}
        loading={decomM.isPending}
        tone="danger"
        title={`Decommission ${decom?.name ?? ''}?`}
        message="The device token is revoked; any further submissions are rejected and logged. Capture history is retained. This cannot be undone."
        requireReason
        confirmLabel="Decommission"
        onConfirm={(reason) => decom && reason && decomM.mutate({ id: decom.id, reason })}
      />
    </div>
  );
}
