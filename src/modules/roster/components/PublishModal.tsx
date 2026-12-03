import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Lock, ShieldAlert } from 'lucide-react';
import { Alert, Badge, Button, ErrorState, Field, Modal, Skeleton, Textarea } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { rk, ruleErrorInfo, usePublishRoster, validateRoster } from '../api';
import type { Roster, RuleIssue } from '../types';
import { RULE_LABELS } from './ShiftBits';

function IssueList({ items, tone }: { items: RuleIssue[]; tone: 'red' | 'amber' }) {
  return (
    <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">
      {items.map((i, idx) => (
        <li key={idx} className="flex items-start gap-2 px-3 py-2">
          <Badge tone={tone}>{RULE_LABELS[i.code] ?? i.code}</Badge>
          <span className="min-w-0 flex-1 text-ink-soft">{i.message}</span>
          {tone === 'red' && !i.overridable && (
            <Badge tone="gray" icon={<Lock className="h-3 w-3" />}>
              Hard limit
            </Badge>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Validate → publish (draft → published). Blockers must be fixed, or overridden with a reason when permitted. */
export function PublishModal({ open, onClose, roster, onPublished }: { open: boolean; onClose: () => void; roster: Roster; onPublished: () => void }) {
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const v = useQuery({ queryKey: [...rk.roster(roster.id), 'validate', roster.version], queryFn: () => validateRoster(roster.id), enabled: open });
  const pub = usePublishRoster(roster.id);
  useEffect(() => {
    if (open) {
      setReason('');
      setErr(null);
    }
  }, [open]);

  const blockers = v.data?.blockers ?? [];
  const warnings = v.data?.warnings ?? [];
  const hard = blockers.filter((b) => !b.overridable);
  const needsOverride = blockers.length > 0;
  const canGo = !v.isLoading && !v.isError && hard.length === 0 && (!needsOverride || (v.data?.can_override && reason.trim().length >= 5));

  const submit = () => {
    setErr(null);
    pub.mutate(
      { version: roster.version, override_reason: needsOverride ? reason.trim() : undefined },
      {
        onSuccess: () => {
          onPublished();
          onClose();
        },
        onError: (e) => {
          const info = ruleErrorInfo(e);
          setErr(info.code === 'VERSION_CONFLICT' ? `${info.message} Close this dialog and reload.` : apiErrorMessage(e));
        },
      },
    );
  };

  const republish = roster.status === 'published';
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={republish ? 'Re-publish roster' : 'Publish roster'}
      description={republish ? 'Re-notifies rostered staff of tracked changes.' : 'Publishing locks the roster, notifies staff and sends expected shifts to Attendance and differentials to Payroll.'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={needsOverride ? 'danger' : 'primary'} onClick={submit} loading={pub.isPending} disabled={!canGo}>
            {needsOverride ? 'Publish with override' : republish ? 'Re-publish' : 'Publish'}
          </Button>
        </>
      }
    >
      {v.isLoading && (
        <div className="space-y-2">
          <Skeleton className="h-5 w-1/2" />
          <Skeleton className="h-16 w-full" />
        </div>
      )}
      {v.isError && <ErrorState message={apiErrorMessage(v.error)} onRetry={() => v.refetch()} />}
      {v.data && (
        <div className="space-y-4">
          {blockers.length === 0 ? (
            <Alert tone="green" title="Ready to publish">
              Coverage, rest, consecutive-night and hour rules all pass.
            </Alert>
          ) : (
            <div>
              <p className="mb-2 text-sm font-semibold text-ink">Blockers ({blockers.length})</p>
              <IssueList items={blockers} tone="red" />
            </div>
          )}
          {warnings.length > 0 && (
            <div>
              <p className="mb-2 text-sm font-semibold text-ink">Warnings ({warnings.length})</p>
              <IssueList items={warnings} tone="amber" />
            </div>
          )}
          {hard.length > 0 && (
            <Alert tone="red" title="Hard limits cannot be overridden">
              Fix the issues marked "Hard limit" (e.g. blocked staff, legal hour maximum) before publishing.
            </Alert>
          )}
          {hard.length === 0 && needsOverride && (
            v.data.can_override ? (
              <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3">
                <p className="mb-2 flex items-center gap-1.5 text-sm font-medium text-amber-900">
                  <ShieldAlert className="h-4 w-4" /> Override with reason (audited and reported as an understaffing incident)
                </p>
                <Field label="Override reason" required>
                  <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Agency nurse confirmed for Saturday night; float pool on standby" />
                </Field>
              </div>
            ) : (
              <Alert tone="amber">You do not have permission to override roster rules. Fix the blockers or ask HR.</Alert>
            )
          )}
          {err && <Alert tone="red">{err}</Alert>}
        </div>
      )}
    </Modal>
  );
}
