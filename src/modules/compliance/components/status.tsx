import { Lock, ShieldAlert, ShieldCheck, ShieldQuestion, ShieldX, Clock3, Ban } from 'lucide-react';
import { Badge, StatusBadge, type Tone } from '@/components/ui';
import { cn, formatDate } from '@/lib/utils';
import type { ComplianceState, CredentialStatus, DocumentStatus } from '../types';

/** Credential wallet labels (spec: valid / expiring / expired / restricted) — colour + icon + text. */
const CRED: Record<CredentialStatus, { label: string; tone: Tone; Icon: typeof ShieldCheck }> = {
  active: { label: 'Valid', tone: 'green', Icon: ShieldCheck },
  expiring: { label: 'Expiring', tone: 'amber', Icon: Clock3 },
  expired: { label: 'Expired (in grace)', tone: 'red', Icon: ShieldAlert },
  restricted: { label: 'Expired — restricted', tone: 'red', Icon: Ban },
  captured: { label: 'Pending verification', tone: 'blue', Icon: ShieldQuestion },
  rejected: { label: 'Rejected', tone: 'red', Icon: ShieldX },
};

export function CredentialStatusBadge({ status }: { status: CredentialStatus }) {
  const s = CRED[status];
  return (
    <Badge tone={s.tone} icon={<s.Icon className="h-3 w-3" aria-hidden />}>
      {s.label}
    </Badge>
  );
}

const STATE_LABEL: Record<ComplianceState, string> = { compliant: 'Compliant', non_compliant: 'Non-compliant', expiring: 'Expiring', in_grace: 'In grace' };
export function ComplianceStateBadge({ state }: { state: ComplianceState }) {
  return <StatusBadge status={state} label={STATE_LABEL[state]} />;
}

const DOC_LABEL: Record<DocumentStatus, string> = { pending_verification: 'Pending verification', verified: 'Verified', rejected: 'Rejected', expired: 'Expired', active: 'Active' };
export function DocStatusBadge({ status }: { status: DocumentStatus }) {
  return <StatusBadge status={status} label={DOC_LABEL[status]} />;
}

export function SealedBadge() {
  return (
    <Badge tone="purple" icon={<Lock className="h-3 w-3" aria-hidden />}>
      Sealed
    </Badge>
  );
}

export function RestrictedBadge() {
  return (
    <Badge tone="gray" icon={<Lock className="h-3 w-3" aria-hidden />}>
      Restricted
    </Badge>
  );
}

/** Expiry date with countdown — never implies validity past expiry. */
export function ExpiryText({ date, days, className }: { date?: string | null; days: number | null; className?: string }) {
  if (!date) return <span className="text-ink-muted">No expiry</span>;
  const tone = days === null ? '' : days < 0 ? 'text-red-700' : days <= 30 ? 'text-red-600' : days <= 60 ? 'text-amber-700' : 'text-ink-soft';
  const text = days === null ? '' : days < 0 ? `expired ${-days}d ago` : days === 0 ? 'expires today' : `in ${days}d`;
  return (
    <span className={cn('whitespace-nowrap', className)}>
      {formatDate(date)} <span className={cn('text-xs font-medium', tone)}>({text})</span>
    </span>
  );
}

export const VERIFY_METHODS = [
  { value: 'document_review', label: 'Document review (original sighted)' },
  { value: 'primary_source', label: 'Primary-source verification with issuing authority' },
  { value: 'registry_api', label: 'Online registry lookup' },
];

export const PACK_SCOPES = [
  { value: 'credential_register', label: 'Credential register' },
  { value: 'credential_evidence', label: 'Credential evidence (copies + provenance)' },
  { value: 'training_records', label: 'Mandatory training records' },
  { value: 'mandatory_documents', label: 'Mandatory-document compliance' },
  { value: 'acknowledgements', label: 'Policy acknowledgements' },
  { value: 'duty_rosters', label: 'Duty rosters' },
  { value: 'hr_policies', label: 'HR policies index' },
  { value: 'fitness_blocks', label: 'Fitness-to-work blocks' },
];

export const CADRES = [
  { value: 'doctor', label: 'Doctors' },
  { value: 'nurse', label: 'Nurses' },
  { value: 'technician', label: 'Technicians' },
  { value: 'admin', label: 'Administrative' },
  { value: 'support', label: 'Support staff' },
];

export const EMPLOYMENT_TYPES = ['permanent', 'contract', 'visiting_consultant', 'locum', 'intern', 'outsourced'].map((v) => ({ value: v, label: v.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) }));

export const today = () => new Date().toISOString().slice(0, 10);
export const addDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
