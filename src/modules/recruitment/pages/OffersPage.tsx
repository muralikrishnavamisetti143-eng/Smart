import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FileSignature, Rocket } from 'lucide-react';
import { Button, Card, CardHeader, ConfirmDialog, DataTable, EmptyState, Modal, PageHeader, StatusBadge, Tabs, type Column } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { formatDate, formatMoney } from '@/lib/utils';
import { useApplications, useOfferResponse, useOffers, useStartOnboarding } from '../api';
import type { Application, Offer } from '../types';
import { OfferModal } from '../components/OfferModal';

export default function OffersPage() {
  const nav = useNavigate();
  const { can } = usePermissions();
  const canOffer = can('recruitment.offer.manage');
  const [tab, setTab] = useState('sent');
  const list = useOffers({ status: tab === 'all' ? undefined : tab, page_size: 100 });
  const ready = useApplications({ stage: 'selected', status: 'active', page_size: 50 });
  const respond = useOfferResponse();
  const startOnb = useStartOnboarding();
  const [offerFor, setOfferFor] = useState<Application | null>(null);
  const [revise, setRevise] = useState<Offer | null>(null);
  const [confirm, setConfirm] = useState<{ o: Offer; action: 'accept' | 'decline' } | null>(null);
  const [letter, setLetter] = useState<Offer | null>(null);

  const columns: Column<Offer>[] = [
    {
      key: 'cand',
      header: 'Candidate',
      cell: (o) => (
        <div>
          <Link to={`/recruitment/candidates/${o.candidate_id}`} className="font-medium text-ink hover:text-brand-700" onClick={(e) => e.stopPropagation()}>
            {o.candidate_name}
          </Link>
          <p className="text-xs text-ink-muted">{o.job_title}</p>
        </div>
      ),
    },
    { key: 'role', header: 'Designation', cell: (o) => `${o.designation} · v${o.version}` },
    { key: 'ctc', header: 'Annual CTC', align: 'right', cell: (o) => formatMoney(o.ctc) },
    { key: 'join', header: 'Joining', cell: (o) => formatDate(o.joining_date) },
    { key: 'sent', header: 'Sent', cell: (o) => formatDate(o.sent_at) },
    {
      key: 'status',
      header: 'Status',
      cell: (o) => (
        <div>
          <StatusBadge status={o.status} />
          {o.decline_reason && <p className="mt-0.5 max-w-[200px] truncate text-xs text-red-700" title={o.decline_reason}>{o.decline_reason}</p>}
        </div>
      ),
    },
    {
      key: 'actions',
      header: '',
      align: 'right',
      cell: (o) => (
        <div className="flex flex-wrap justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
          <Button size="sm" variant="ghost" onClick={() => setLetter(o)}>
            Letter
          </Button>
          {canOffer && o.status === 'sent' && (
            <>
              <Button size="sm" variant="success" onClick={() => setConfirm({ o, action: 'accept' })}>
                Accepted
              </Button>
              <Button size="sm" variant="outline" onClick={() => setConfirm({ o, action: 'decline' })}>
                Declined
              </Button>
            </>
          )}
          {canOffer && (o.status === 'sent' || o.status === 'declined') && (
            <Button size="sm" variant="outline" onClick={() => setRevise(o)}>
              Revise
            </Button>
          )}
          {o.status === 'accepted' &&
            (o.onboarding_id ? (
              <Button size="sm" variant="outline" onClick={() => nav(`/recruitment/onboarding/${o.onboarding_id}`)}>
                Onboarding
              </Button>
            ) : (
              can('onboarding.manage') && (
                <Button size="sm" icon={<Rocket className="h-3.5 w-3.5" />} loading={startOnb.isPending} onClick={async () => nav(`/recruitment/onboarding/${(await startOnb.mutateAsync(o.id)).id}`)}>
                  Start onboarding
                </Button>
              )
            ))}
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader title="Offers" subtitle="Generate offers from templates, track responses and roll accepted candidates into onboarding." />
      {canOffer && (ready.data?.items.length ?? 0) > 0 && (
        <Card className="mb-5">
          <CardHeader title="Ready for offer" subtitle="Selected candidates without an offer" />
          <ul className="divide-y divide-slate-100">
            {ready.data!.items.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div>
                  <Link to={`/recruitment/candidates/${a.candidate_id}`} className="text-sm font-medium text-ink hover:text-brand-700">
                    {a.candidate.name}
                  </Link>
                  <p className="text-xs text-ink-muted">{a.job_title}</p>
                </div>
                <Button size="sm" icon={<FileSignature className="h-3.5 w-3.5" />} onClick={() => setOfferFor(a)}>
                  Generate offer
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Tabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'sent', label: 'Awaiting response' },
          { key: 'accepted', label: 'Accepted' },
          { key: 'declined', label: 'Declined' },
          { key: 'all', label: 'All' },
        ]}
      />
      <DataTable
        columns={columns}
        rows={list.data?.items}
        rowKey={(o) => o.id}
        loading={list.isLoading}
        error={list.isError ? apiErrorMessage(list.error) : null}
        onRetry={() => list.refetch()}
        empty={<EmptyState icon={FileSignature} title="No offers here" description="Offers are generated for Selected candidates from the pipeline or above." />}
      />
      {offerFor && <OfferModal open onClose={() => setOfferFor(null)} application={offerFor} />}
      {revise && <OfferModal open onClose={() => setRevise(null)} application={{ id: revise.application_id, job_title: revise.job_title, candidate: { name: revise.candidate_name } }} revise={revise} />}
      <ConfirmDialog
        open={!!confirm}
        onClose={() => setConfirm(null)}
        title={confirm?.action === 'accept' ? `Record acceptance — ${confirm.o.candidate_name}?` : `Record decline — ${confirm?.o.candidate_name}?`}
        message={confirm?.action === 'accept' ? 'Recruiter and hiring manager are notified. You can then start onboarding.' : 'Record the reason. You can revise and resend, or close the application.'}
        confirmLabel={confirm?.action === 'accept' ? 'Record acceptance' : 'Record decline'}
        tone={confirm?.action === 'accept' ? 'success' : 'danger'}
        requireReason={confirm?.action === 'decline'}
        reasonLabel="Decline / renegotiation reason"
        loading={respond.isPending}
        onConfirm={async (reason) => {
          if (!confirm) return;
          await respond.mutateAsync({ id: confirm.o.id, action: confirm.action, reason });
          setConfirm(null);
        }}
      />
      <Modal open={!!letter} onClose={() => setLetter(null)} size="lg" title={letter ? `Offer letter — ${letter.candidate_name} (v${letter.version})` : ''}>
        <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-ink">{letter?.letter}</pre>
      </Modal>
    </div>
  );
}
