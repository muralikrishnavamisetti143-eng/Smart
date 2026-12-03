import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { http } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { viaBackend } from '@/lib/backend';
import { useAuth } from '@/auth/store';
import type { EmployeeRef } from '@/api/lookups';
import type { Paginated } from '@/types/common';
import type {
  AckCampaign,
  AckCampaignStatus,
  AuditPack,
  ComplianceDashboard,
  ComplianceDocument,
  ComplianceRequirement,
  ComplianceState,
  Credential,
  CredentialType,
  DocVersion,
  DocumentType,
  EmployeeCredentialsResponse,
  EmployeeDocumentsResponse,
  FitnessBlock,
  IsoCertificate,
  IsoFinding,
  IsoItem,
  IssuingAuthority,
  SignatureRequest,
  SignedUrl,
} from './types';
import {
  absoluteUrl,
  formData,
  fromBeBlock,
  fromBeCampaign,
  fromBeCampaignStatus,
  fromBeCertificate,
  fromBeCredential,
  fromBeDashboard,
  fromBeFinding,
  fromBeIsoItem,
  fromBePack,
  fromBeRequirement,
  fromBeSignature,
  toBeRequirementKind,
  toBeSections,
  toRef,
  untilDate,
} from './be';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Be = Record<string, any>;

const B = '/compliance';
type Params = Record<string, string | number | boolean | undefined>;
const clean = (p: Params) => Object.fromEntries(Object.entries(p).filter(([, v]) => v !== '' && v !== undefined));
const ALL = { page_size: 200 };
const MP = { headers: { 'Content-Type': 'multipart/form-data' } };

/** Query-key roots (invalidate broadly after writes â€” compliance status is derived everywhere). */
export const ck = {
  all: ['compliance'] as const,
  employee: (id: string) => ['compliance', 'employee', id] as const,
};

const long = { staleTime: 10 * 60_000 };

/* ---------- Reference ---------- */
export const useDocumentTypes = () => useQuery({ queryKey: ['compliance', 'ref', 'doc-types'], queryFn: async () => (await http.get<DocumentType[]>(`${B}/document-types`)).data, ...long });
export const useCredentialTypes = () => useQuery({ queryKey: ['compliance', 'ref', 'cred-types'], queryFn: async () => (await http.get<CredentialType[]>(`${B}/credential-types`)).data, ...long });
export const useAuthorities = () => useQuery({ queryKey: ['compliance', 'ref', 'authorities'], queryFn: async () => (await http.get<IssuingAuthority[]>(`${B}/authorities`)).data, ...long });

/* ---------- Dashboard / status ---------- */
export const useComplianceDashboard = (p: { facility?: string; department?: string }) =>
  useQuery({
    queryKey: ['compliance', 'dashboard', p],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<ComplianceDashboard>(`${B}/dashboard`, { params: clean(p) })).data,
        async () => fromBeDashboard((await http.get<Be>(`${B}/dashboard`, { params: clean({ facility_id: p.facility, department_id: p.department }) })).data),
      ),
  });

export interface StatusRow {
  employee: EmployeeRef;
  state: ComplianceState;
  total: number;
  met: number;
  gaps: string[];
  completeness_pct: number | null;
}
export const useComplianceStatus = (p: Params) =>
  useQuery({
    queryKey: ['compliance', 'status', p],
    placeholderData: keepPreviousData,
    queryFn: () =>
      viaBackend(
        async () => (await http.get<Paginated<StatusRow>>(`${B}/status`, { params: clean(p) })).data,
        async () => {
          const { data } = await http.get<Paginated<Be>>(`${B}/status`, { params: clean({ ...p, department_id: p.department, facility_id: p.facility, department: undefined, facility: undefined }) });
          return {
            ...data,
            items: data.items.map((r): StatusRow => {
              const items: Be[] = (r.items ?? []).filter((i: Be) => i.mandatory !== false);
              const met = items.filter((i) => i.state === 'compliant' || i.state === 'expiring').length;
              return {
                employee: toRef(r.employee) ?? { id: r.employee_id, employee_code: '', name: r.employee_id },
                state: r.state,
                total: items.length,
                met,
                gaps: items.filter((i) => i.state === 'non_compliant' || i.state === 'in_grace').map((i) => String(i.name)),
                completeness_pct: items.length ? Math.round((met / items.length) * 100) : null,
              };
            }),
          };
        },
      ),
  });

/* ---------- Documents ---------- */
const docDetail = async (id: string) => (await http.get<ComplianceDocument>(`${B}/employee-documents/${id}`)).data;

export const useDocuments = (p: Params) =>
  useQuery({
    queryKey: ['compliance', 'documents', p],
    placeholderData: keepPreviousData,
    queryFn: () =>
      viaBackend(
        async () => (await http.get<Paginated<ComplianceDocument>>(`${B}/documents`, { params: clean(p) })).data,
        async () => (await http.get<Paginated<ComplianceDocument>>(`${B}/employee-documents`, { params: clean(p) })).data,
      ),
  });

export const useDocument = (id?: string) =>
  useQuery({
    queryKey: ['compliance', 'document', id],
    enabled: !!id,
    queryFn: () =>
      viaBackend(
        async () => (await http.get<ComplianceDocument>(`${B}/documents/${id}`)).data,
        () => docDetail(id!),
      ),
  });

export const useDocVersions = (id?: string, enabled = true) =>
  useQuery({
    queryKey: ['compliance', 'document', id, 'versions'],
    enabled: !!id && enabled,
    queryFn: () =>
      viaBackend(
        async () => (await http.get<DocVersion[]>(`${B}/documents/${id}/versions`)).data,
        async () => (await docDetail(id!)).versions ?? [],
      ),
  });

export interface DocumentInput {
  owner_employee_id?: string;
  type_id: string;
  title: string;
  issue_date?: string;
  expiry_date?: string;
  reference_no?: string;
  tags?: string[];
  file_name: string;
  size_kb: number;
  /** The selected file (sent as multipart to the real backend). */
  file?: File;
}

export const useUploadDocument = (employeeId?: string) =>
  useApiMutation(
    (v: DocumentInput) =>
      viaBackend(
        async () => (await (employeeId ? http.post<ComplianceDocument>(`/employees/${employeeId}/documents`, v) : http.post<ComplianceDocument>(`${B}/documents`, v))).data,
        async () => {
          const owner = employeeId ?? v.owner_employee_id;
          const fd = formData({ document_type: v.type_id, title: v.title, issue_date: v.issue_date, expiry_date: v.expiry_date, reference_no: v.reference_no, tags: v.tags?.join(','), file: v.file });
          const { data } = await http.post<Be>(`/employees/${owner}/documents`, fd, MP);
          return docDetail(data.id);
        },
      ),
    { success: 'Document uploaded â€” pending verification', invalidate: [ck.all] },
  );

export const useAddVersion = (docId: string) =>
  useApiMutation(
    (v: { file_name: string; size_kb: number; note?: string; expiry_date?: string; file?: File }) =>
      viaBackend(
        async () => (await http.post<ComplianceDocument>(`${B}/documents/${docId}/versions`, v)).data,
        async () => {
          const cur = await docDetail(docId);
          const fd = formData({ document_type: cur.type_id, expiry_date: v.expiry_date, remarks: v.note, file: v.file });
          const { data } = await http.post<Be>(`/employees/${cur.owner_employee_id}/documents`, fd, MP);
          return docDetail(data.id);
        },
      ),
    { success: 'New version uploaded', invalidate: [ck.all] },
  );

export const useVerifyDocument = () =>
  useApiMutation(
    (v: { id: string; result: 'verified' | 'rejected'; notes?: string }) =>
      viaBackend(
        async () => (await http.post<ComplianceDocument>(`/documents/${v.id}/verify`, v)).data,
        async () => {
          await http.post(`/documents/${v.id}/verify`, { decision: v.result, remarks: v.notes });
          return docDetail(v.id);
        },
      ),
    { success: (d) => `Document ${d.status === 'verified' ? 'verified' : 'rejected'}`, invalidate: [ck.all] },
  );

export async function getDownloadUrl(docId: string, versionId: string, fileName = 'document') {
  return viaBackend(
    async () => (await http.get<SignedUrl>(`${B}/documents/${docId}/versions/${versionId}/download`)).data,
    async (): Promise<SignedUrl> => {
      const { data } = await http.get<{ url: string; expires_in: number }>(`/documents/${versionId}/link`);
      return { url: absoluteUrl(data.url), expires_at: new Date(Date.now() + (data.expires_in ?? 300) * 1000).toISOString(), file_name: fileName };
    },
  );
}

/* ---------- Per-employee ---------- */
export const useEmployeeDocuments = (employeeId: string) =>
  useQuery({
    queryKey: [...ck.employee(employeeId), 'documents'],
    enabled: !!employeeId,
    queryFn: () =>
      viaBackend(
        async () => (await http.get<EmployeeDocumentsResponse>(`/employees/${employeeId}/documents`)).data,
        async () => (await http.get<EmployeeDocumentsResponse>(`${B}/employees/${employeeId}/documents`)).data,
      ),
  });

export const useEmployeeCredentials = (employeeId: string) =>
  useQuery({
    queryKey: [...ck.employee(employeeId), 'credentials'],
    enabled: !!employeeId,
    queryFn: () =>
      viaBackend(
        async () => (await http.get<EmployeeCredentialsResponse>(`/employees/${employeeId}/credentials`)).data,
        async (): Promise<EmployeeCredentialsResponse> => {
          const { data } = await http.get<Be>(`${B}/employees/${employeeId}/credentials`);
          return { employee: toRef(data.employee), items: (data.items ?? []).map(fromBeCredential), requirements: data.requirements ?? [], fitness_block: data.fitness_block ? fromBeBlock(data.fitness_block) : null, can_add: !!data.can_add };
        },
      ),
  });

/* ---------- Credentials ---------- */
export const useCredentials = (p: Params) =>
  useQuery({
    queryKey: ['compliance', 'credentials', p],
    placeholderData: keepPreviousData,
    queryFn: () =>
      viaBackend(
        async () => (await http.get<Paginated<Credential>>(`${B}/credentials`, { params: clean(p) })).data,
        async () => {
          const { data } = await http.get<Paginated<Be>>(`${B}/credentials`, { params: clean(p) });
          return { ...data, items: data.items.map(fromBeCredential) };
        },
      ),
  });

export interface CredentialInput {
  cred_type: string;
  number: string;
  authority_id?: string;
  issue_date: string;
  expiry_date: string;
  evidence_file_name?: string;
  size_kb?: number;
  /** Evidence file (multipart to the real backend). */
  file?: File;
}

export const useAddCredential = (employeeId: string) =>
  useApiMutation(
    (v: CredentialInput) =>
      viaBackend(
        async () => (await http.post<Credential>(`/employees/${employeeId}/credentials`, v)).data,
        async () => fromBeCredential((await http.post<Be>(`${B}/credentials`, formData({ employee_id: employeeId, cred_type: v.cred_type, number: v.number, authority_id: v.authority_id, issue_date: v.issue_date, expiry_date: v.expiry_date, file: v.file }), MP)).data),
      ),
    { success: 'Credential submitted for verification', invalidate: [ck.all] },
  );

export const useResubmitCredential = () =>
  useApiMutation(
    (v: CredentialInput & { id: string }) =>
      viaBackend(
        async () => (await http.put<Credential>(`${B}/credentials/${v.id}`, v)).data,
        async () => fromBeCredential((await http.put<Be>(`${B}/credentials/${v.id}`, formData({ number: v.number, authority_id: v.authority_id, issue_date: v.issue_date, expiry_date: v.expiry_date, file: v.file }), MP)).data),
      ),
    { success: 'Credential resubmitted for verification', invalidate: [ck.all] },
  );

export const useRenewCredential = () =>
  useApiMutation(
    (v: { id: string; number?: string; issue_date: string; expiry_date: string; evidence_file_name: string; size_kb?: number; file?: File }) =>
      viaBackend(
        async () => (await http.post<Credential>(`${B}/credentials/${v.id}/renew`, v)).data,
        async () => fromBeCredential((await http.post<Be>(`${B}/credentials/${v.id}/renew`, formData({ number: v.number, issue_date: v.issue_date, expiry_date: v.expiry_date, file: v.file }), MP)).data),
      ),
    { success: 'Renewal submitted â€” it will apply once re-verified', invalidate: [ck.all] },
  );

export interface VerifyCredentialInput {
  id: string;
  /** Backend: the record to verify when a renewal is pending (defaults to `id`). */
  target_id?: string;
  result: 'verified' | 'rejected';
  method: 'document_review' | 'primary_source' | 'registry_api';
  notes?: string;
  source_ref?: string;
  primary_source_confirmed?: boolean;
}

export const useVerifyCredential = () =>
  useApiMutation(
    (v: VerifyCredentialInput) =>
      viaBackend(
        async () => (await http.post<Credential>(`/credentials/${v.id}/verify`, v)).data,
        async () => {
          // Primary-source methods count as confirmation on the backend; only claim it when the officer ticked it.
          const method = v.method !== 'document_review' && !v.primary_source_confirmed ? 'document_review' : v.method;
          const { data } = await http.post<Be>(`${B}/credentials/${v.target_id ?? v.id}/verify`, {
            decision: v.result,
            method,
            remarks: v.notes,
            source_ref: v.source_ref,
            primary_source_confirmed: !!v.primary_source_confirmed,
          });
          return fromBeCredential(data.credential_view ?? data.credential);
        },
      ),
    { success: (d) => (d.verification_status === 'rejected' ? 'Credential rejected' : 'Verification recorded'), invalidate: [ck.all] },
  );

export const useVerificationQueue = () =>
  useQuery({
    queryKey: ['compliance', 'queue'],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<{ credentials: Credential[]; documents: ComplianceDocument[] }>(`${B}/verification-queue`)).data,
        async () => {
          const { data } = await http.get<{ credentials: Be[]; documents: ComplianceDocument[] }>(`${B}/verification-queue`);
          return { credentials: data.credentials.map(fromBeCredential), documents: data.documents };
        },
      ),
  });

/* ---------- Requirements ---------- */
export const useRequirements = () =>
  useQuery({
    queryKey: ['compliance', 'requirements'],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<ComplianceRequirement[]>(`${B}/requirements`)).data,
        async () => (await http.get<Be[]>(`${B}/requirements`)).data.map(fromBeRequirement),
      ),
  });

export type RequirementInput = Pick<ComplianceRequirement, 'name' | 'kind' | 'type_key' | 'applies_to' | 'blocking' | 'grace_days' | 'validity_rule' | 'effective_from'> & { id?: string };
export const useSaveRequirement = () =>
  useApiMutation(
    (v: RequirementInput) =>
      viaBackend(
        async () => (await (v.id ? http.put(`${B}/requirements/${v.id}`, v) : http.post(`${B}/requirements`, v))).data,
        async () => {
          const common = { name: v.name, applies_to: v.applies_to, blocking: v.blocking, grace_days: v.grace_days, validity_rule: v.validity_rule || undefined, effective_from: v.effective_from || undefined };
          return (await (v.id ? http.patch(`${B}/requirements/${v.id}`, common) : http.post(`${B}/requirements`, { ...common, kind: toBeRequirementKind(v.kind), type_key: v.type_key }))).data;
        },
      ),
    { success: 'Requirement saved â€” compliance re-evaluated', invalidate: [ck.all] },
  );
export const useDeleteRequirement = () => useApiMutation(async (id: string) => (await http.delete(`${B}/requirements/${id}`)).data, { success: 'Requirement removed', invalidate: [ck.all] });

/* ---------- Fitness blocks ---------- */
export const useFitnessBlocks = (state: 'active' | 'all' | 'cleared' = 'active') =>
  useQuery({
    queryKey: ['compliance', 'blocks', state],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<FitnessBlock[]>(`${B}/fitness-blocks`, { params: { state } })).data,
        async () => (await http.get<Paginated<Be>>(`${B}/fitness-blocks`, { params: { state, ...ALL } })).data.items.map(fromBeBlock),
      ),
  });
export const useOverrideBlock = () =>
  useApiMutation(
    (v: { id: string; reason: string; hours: number }) =>
      viaBackend(
        async () => (await http.post<FitnessBlock>(`${B}/fitness-blocks/${v.id}/override`, v)).data,
        async () => fromBeBlock((await http.post<Be>(`${B}/fitness-blocks/${v.id}/override`, { reason: v.reason, valid_until: untilDate(v.hours) })).data),
      ),
    { success: 'Time-boxed override recorded', invalidate: [ck.all] },
  );
export const useRevokeOverride = () =>
  useApiMutation(
    (id: string) =>
      viaBackend(
        async () => (await http.post<FitnessBlock>(`${B}/fitness-blocks/${id}/revoke-override`)).data,
        async () => fromBeBlock((await http.post<Be>(`${B}/fitness-blocks/${id}/revoke-override`, {})).data),
      ),
    { success: 'Override revoked â€” block active again', invalidate: [ck.all] },
  );

/* ---------- Signatures & campaigns ---------- */
export const useSignatureRequests = (p: { assignee?: 'me'; state?: string } = {}) =>
  useQuery({
    queryKey: ['compliance', 'signatures', p],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<SignatureRequest[]>(`${B}/signature-requests`, { params: clean(p) })).data,
        async () => {
          // "me": every request I am a party to (pending ones carry my_action; the rest are history).
          const params = p.assignee === 'me' ? { involved: true, state: p.state, ...ALL } : { state: p.state, ...ALL };
          return (await http.get<Paginated<Be>>(`${B}/signature-requests`, { params: clean(params) })).data.items.map(fromBeSignature);
        },
      ),
  });

export interface SignatureInput {
  title: string;
  kind: 'sign' | 'ack';
  mode: 'sequential' | 'parallel';
  signers: { employee_id: string; role: 'signer' | 'countersigner' | 'acknowledger' }[];
  deadline: string;
  send: boolean;
}
export const useCreateSignature = () =>
  useApiMutation(
    (v: SignatureInput) =>
      viaBackend(
        async () => (await http.post<SignatureRequest>(`${B}/signature-requests`, v)).data,
        async () =>
          fromBeSignature(
            (
              await http.post<Be>(`${B}/signature-requests`, {
                title: v.title,
                mode: v.kind,
                routing: v.mode,
                deadline: v.deadline || undefined,
                send: v.send,
                signers: v.signers.map((x, i) => ({ employee_id: x.employee_id, role: x.role, order: v.mode === 'sequential' ? i + 1 : 1 })),
              })
            ).data,
          ),
      ),
    { success: (d) => (d.state === 'draft' ? 'Saved as draft' : 'Request sent'), invalidate: [ck.all] },
  );

type SigAction = { id: string; action: 'send' | 'view' | 'sign' | 'acknowledge' | 'decline'; reason?: string; consent?: boolean; confirm?: boolean; version_no?: number };
export const useSignatureAction = () =>
  useApiMutation(
    (v: SigAction) =>
      viaBackend(
        async () => (await http.post<SignatureRequest>(`${B}/signature-requests/${v.id}/${v.action}`, v)).data,
        async () => {
          const typed = useAuth.getState().user?.name ?? 'Signed electronically';
          const body = v.action === 'decline' ? { reason: v.reason } : v.action === 'sign' || v.action === 'acknowledge' ? { consent: !!v.consent, typed_name: typed, method: 'typed' } : {};
          const { data } = await http.post<Be>(`${B}/signature-requests/${v.id}/${v.action}`, body);
          if (!data.events) return fromBeSignature((await http.get<Be>(`${B}/signature-requests/${v.id}`)).data);
          return fromBeSignature(data);
        },
      ),
    { invalidate: [ck.all], success: (d) => (d.state === 'completed' ? 'Completed â€” evidence sealed' : d.state === 'declined' ? 'Declined' : 'Updated') },
  );

/** Records "Viewed" silently when a signer opens the document. */
export async function markSignatureViewed(id: string) {
  await http.post(`${B}/signature-requests/${id}/view`);
}

export const useCampaigns = (mine = false) =>
  useQuery({
    queryKey: ['compliance', 'campaigns', mine],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<AckCampaign[]>(`${B}/ack-campaigns`, { params: mine ? { mine: 'true' } : {} })).data,
        async () => (await http.get<Paginated<Be>>(`${B}/ack-campaigns`, { params: { ...(mine ? { mine: true } : {}), ...ALL } })).data.items.map(fromBeCampaign),
      ),
  });
export const useCampaignStatus = (id?: string) =>
  useQuery({
    queryKey: ['compliance', 'campaign', id],
    enabled: !!id,
    queryFn: () =>
      viaBackend(
        async () => (await http.get<AckCampaignStatus>(`${B}/ack-campaigns/${id}/status`)).data,
        async () => fromBeCampaignStatus((await http.get<Be>(`${B}/ack-campaigns/${id}/status`)).data),
      ),
  });
export const useCreateCampaign = () =>
  useApiMutation(
    (v: { title: string; document_title?: string; version: string; due_date: string; cadres?: string[]; department_ids?: string[]; target_label?: string }) =>
      viaBackend(
        async () => (await http.post<AckCampaign>(`${B}/ack-campaigns`, v)).data,
        async () => fromBeCampaign((await http.post<Be>(`${B}/ack-campaigns`, { title: v.title, document_title: v.document_title, version: v.version, due_date: v.due_date, cadres: v.cadres ?? [], department_ids: v.department_ids ?? [] })).data),
      ),
    { success: 'Campaign launched', invalidate: [ck.all] },
  );
export const useCampaignAction = () =>
  useApiMutation(async (v: { id: string; action: 'acknowledge' | 'remind' | 'close' }) => (await http.post<{ reminded?: number }>(`${B}/ack-campaigns/${v.id}/${v.action}`, { confirm: true })).data, {
    success: (d) => (d?.reminded !== undefined ? `Reminder sent to ${d.reminded} people` : 'Done'),
    invalidate: [ck.all],
  });

/* ---------- Audit packs ---------- */
export const useAuditPacks = () =>
  useQuery({
    queryKey: ['compliance', 'packs'],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<AuditPack[]>(`${B}/audit-packs`)).data,
        async () => (await http.get<Paginated<Be>>(`${B}/audit-packs`, { params: { page_size: 100 } })).data.items.map(fromBePack),
      ),
    refetchInterval: (q) => (q.state.data?.some((p) => p.status !== 'ready' && p.status !== 'failed') ? 1500 : false),
  });
export const useCompilePack = () =>
  useApiMutation(
    (v: { name?: string; standard: string; facility_id: string; department_id?: string; as_of: string; scope: string[] }) =>
      viaBackend(
        async () => (await http.post<AuditPack>(`${B}/audit-packs`, v)).data,
        async () => fromBePack((await http.post<Be>(`${B}/audit-packs`, { name: v.name, standard: v.standard === 'Internal' ? 'CUSTOM' : v.standard, facility_id: v.facility_id, department_id: v.department_id, as_of: v.as_of, sections: toBeSections(v.scope) })).data),
      ),
    { success: 'Compiling audit packâ€¦', invalidate: [ck.all] },
  );
export async function exportPack(id: string) {
  await viaBackend(
    async () => {
      await http.post(`${B}/audit-packs/${id}/export`);
    },
    async () => {
      const { data } = await http.post<{ url: string }>(`${B}/audit-packs/${id}/export`);
      if (data?.url) window.open(absoluteUrl(data.url), '_blank', 'noopener');
    },
  );
}

/* ---------- ISO ---------- */
const isoItems = async () => (await http.get<Paginated<Be>>(`${B}/items`, { params: ALL })).data.items.map(fromBeIsoItem);
export const useIsoItems = () =>
  useQuery({ queryKey: ['compliance', 'iso', 'items'], queryFn: () => viaBackend(async () => (await http.get<IsoItem[]>(`${B}/items`)).data, isoItems) });
export const useIsoCertificates = () =>
  useQuery({
    queryKey: ['compliance', 'iso', 'certs'],
    queryFn: () => viaBackend(async () => (await http.get<IsoCertificate[]>(`${B}/certificates`)).data, async () => (await http.get<Be[]>(`${B}/certificates`)).data.map(fromBeCertificate)),
  });
export const useIsoFindings = () =>
  useQuery({
    queryKey: ['compliance', 'iso', 'findings'],
    queryFn: () =>
      viaBackend(
        async () => (await http.get<IsoFinding[]>(`${B}/findings`)).data,
        async () => (await http.get<Paginated<Be>>(`${B}/findings`, { params: ALL })).data.items.map(fromBeFinding),
      ),
  });
export const useCreateIsoItem = () =>
  useApiMutation(
    (v: Record<string, unknown>) =>
      viaBackend(
        async () => (await http.post<IsoItem>(`${B}/items`, v)).data,
        async () =>
          fromBeIsoItem((await http.post<Be>(`${B}/items`, { title: v.title, standard: v.standard, control_ref: v.control_ref, owner_employee_id: v.owner_id, review_frequency: v.review_frequency, next_review_date: v.next_review_date })).data),
      ),
    { success: 'Control registered', invalidate: [ck.all] },
  );
export const useUpdateIsoItem = () =>
  useApiMutation(
    (v: { id: string } & Record<string, unknown>) =>
      viaBackend(
        async () => (await http.patch<IsoItem>(`${B}/items/${v.id}`, v)).data,
        async () => {
          // "Reviewed" = record a periodic review (the backend rolls the next review date by the frequency).
          if (v.status === 'compliant') return fromBeIsoItem((await http.post<Be>(`${B}/items/${v.id}/review`, { outcome: 'effective' })).data);
          const { id, owner_id, status: _s, ...rest } = v;
          return fromBeIsoItem((await http.patch<Be>(`${B}/items/${id}`, { ...rest, owner_employee_id: owner_id })).data);
        },
      ),
    { success: 'Control updated', invalidate: [ck.all] },
  );
export const useAddEvidence = () =>
  useApiMutation(
    (v: { id: string; file_name: string; size_kb: number; note?: string; file?: File }) =>
      viaBackend(
        async () => (await http.post<IsoItem>(`${B}/items/${v.id}/evidence`, v)).data,
        async () => {
          await http.post(`${B}/items/${v.id}/evidence`, formData({ note: v.note, file: v.file }), MP);
          return (await isoItems()).find((i) => i.id === v.id)!;
        },
      ),
    { success: 'Evidence uploaded', invalidate: [ck.all] },
  );
export const useCreateCertificate = () =>
  useApiMutation(
    (v: Record<string, unknown>) =>
      viaBackend(
        async () => (await http.post<IsoCertificate>(`${B}/certificates`, v)).data,
        async () =>
          fromBeCertificate(
            (
              await http.post<Be>(
                `${B}/certificates`,
                formData({ title: v.title as string, standard: v.standard as string, issuer: v.issuer as string, certificate_no: v.certificate_no as string, scope: v.scope as string, issue_date: v.issue_date as string, expiry_date: v.expiry_date as string, file: v.file as File | undefined }),
                MP,
              )
            ).data,
          ),
      ),
    { success: 'Certificate added', invalidate: [ck.all] },
  );
export const useCreateFinding = () =>
  useApiMutation(
    (v: Record<string, unknown>) =>
      viaBackend(
        async () => (await http.post<IsoFinding>(`${B}/findings`, v)).data,
        async () =>
          fromBeFinding((await http.post<Be>(`${B}/findings`, { source: v.source, severity: v.severity, description: v.description, item_id: v.item_id || undefined, owner_employee_id: v.owner_id, due_date: v.due_date })).data),
      ),
    { success: 'Finding raised', invalidate: [ck.all] },
  );
export const useUpdateFinding = () =>
  useApiMutation(
    (v: { id: string } & Record<string, unknown>) =>
      viaBackend(
        async () => (await http.patch<IsoFinding>(`${B}/findings/${v.id}`, v)).data,
        async () =>
          fromBeFinding(
            (await http.patch<Be>(`${B}/findings/${v.id}`, { remediation: v.remediation, due_date: v.due_date, severity: v.severity, status: v.closure_status === 'open' || v.closure_status === 'in_progress' ? v.closure_status : undefined })).data,
          ),
      ),
    { success: 'Finding updated', invalidate: [ck.all] },
  );
export const useCloseFinding = () =>
  useApiMutation(
    (v: { id: string; remediation: string; evidence_ref: string; file?: File }) =>
      viaBackend(
        async () => (await http.post<IsoFinding>(`${B}/findings/${v.id}/close`, v)).data,
        async () => {
          if (v.file) await http.post(`${B}/findings/${v.id}/evidence`, formData({ note: 'Closure evidence', file: v.file }), MP);
          return fromBeFinding((await http.post<Be>(`${B}/findings/${v.id}/close`, { closure_note: v.remediation, remediation: v.remediation })).data);
        },
      ),
    { success: 'Finding closed', invalidate: [ck.all] },
  );
