import { useState } from 'react';
import { GraduationCap } from 'lucide-react';
import { Alert, Badge, Button, DataTable, EmptyState, PageHeader } from '@/components/ui';
import { formatDate } from '@/lib/utils';
import { useMyTraining } from '../api';
import { TrainingStatus } from '../components/shared';
import { CompleteTrainingModal } from '../components/TrainingModals';
import type { TrainingRecord } from '../types';

export default function MyTrainingPage() {
  const q = useMyTraining();
  const [rec, setRec] = useState<TrainingRecord | null>(null);
  const rows = q.data ?? [];
  const blocking = rows.filter((r) => r.blocks_rostering);
  const expiring = rows.filter((r) => r.status === 'expiring');

  return (
    <div>
      <PageHeader title="My training" subtitle="Required and completed training, certifications and expiry alerts" />
      {blocking.length > 0 && (
        <Alert tone="red" className="mb-4" title="Mandatory clinical training lapsed — this blocks clinical rostering">
          {blocking.map((r) => r.training_name).join(', ')}. Record your renewal with the certificate so HR can verify it.
        </Alert>
      )}
      {expiring.length > 0 && (
        <Alert tone="amber" className="mb-4" title="Expiring soon">
          {expiring.map((r) => `${r.training_name} (${formatDate(r.expiry_date)})`).join(', ')}
        </Alert>
      )}
      <DataTable<TrainingRecord>
        rows={q.data}
        loading={q.isLoading}
        error={q.error ? 'Could not load your training' : null}
        onRetry={() => q.refetch()}
        rowKey={(r) => r.id}
        empty={<EmptyState title="No training assigned" icon={GraduationCap} />}
        columns={[
          { key: 't', header: 'Training', cell: (r) => <div><p className="font-medium text-ink">{r.training_name}</p>{r.mandatory_clinical && <Badge tone="red">Mandatory clinical</Badge>}</div> },
          { key: 's', header: 'Status', cell: (r) => <TrainingStatus r={r} /> },
          { key: 'c', header: 'Completed', cell: (r) => formatDate(r.completed_at) },
          { key: 'x', header: 'Expiry / due', cell: (r) => (r.completed_at ? (r.expiry_date ? formatDate(r.expiry_date) : 'No expiry') : `Due ${formatDate(r.due_date)}`) },
          { key: 'v', header: 'Verification', cell: (r) => (r.completed_at ? (r.verified ? <span className="text-xs text-emerald-700">Verified</span> : <Badge tone="amber">Awaiting HR</Badge>) : '—') },
          {
            key: 'a',
            header: '',
            cell: (r) =>
              !r.completed_at || r.status === 'expired' || r.status === 'expiring' ? (
                <Button size="sm" variant="outline" onClick={() => setRec(r)}>
                  {r.completed_at ? 'Record renewal' : 'Mark complete'}
                </Button>
              ) : null,
          },
        ]}
      />
      {rec && <CompleteTrainingModal record={rec} onClose={() => setRec(null)} />}
    </div>
  );
}
