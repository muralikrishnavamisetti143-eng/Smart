import { useState } from 'react';
import { Card, PageHeader, Tabs } from '@/components/ui';
import { AlertsList } from '../components/DeviceBits';

export default function DeviceAlertsPage() {
  const [tab, setTab] = useState('open');
  return (
    <div>
      <PageHeader title="Device alerts" subtitle="Offline, stale-sync, large-buffer, low-battery and outdated-version alerts. Staff fall back to the mobile app while a kiosk is down." />
      <Tabs className="mb-4" value={tab} onChange={setTab} tabs={[{ key: 'open', label: 'Unacknowledged' }, { key: 'all', label: 'All active' }]} />
      <Card>
        <AlertsList key={tab} onlyOpen={tab === 'open'} />
      </Card>
    </div>
  );
}
