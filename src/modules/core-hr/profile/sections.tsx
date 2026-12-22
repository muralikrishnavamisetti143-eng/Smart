/** Read-only blocks of the employee profile ("editEmployee" view). */
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ExternalLink, Lock } from 'lucide-react';
import { Badge, DescriptionList, Masked, Skeleton, StatusBadge } from '@/components/ui';
import { formatDate, formatMoney, titleCase } from '@/lib/utils';
import { isBackend } from '@/lib/backend';
import { useShiftAssignments, useWorkSchedules } from '@/modules/company/settings/shiftsApi';
import type { EmployeeDetail } from '../types';
import { errorStatus, useEmployeeBank, usePayrollSettings, useSalaryOverview, type EmployeeExtras, type StructuredAddress } from './api';

const dash = (v?: ReactNode) => (v === undefined || v === null || v === '' ? '—' : v);
const yesNo = (v?: boolean) => (v === undefined ? '—' : v ? 'Yes' : 'No');

export const WORK_PREFERENCE_LABEL: Record<string, string> = { office: 'Work from office', remote: 'Remote', hybrid: 'Hybrid' };

function Restricted({ children = "You don't have access to this information." }: { children?: ReactNode }) {
  return (
    <p className="inline-flex items-center gap-1.5 text-sm text-ink-muted">
      <Lock className="h-3.5 w-3.5" aria-hidden /> {children}
    </p>
  );
}

function Loading() {
  return (
    <div className="space-y-2">
      <Skeleton className="h-4 w-1/2" />
      <Skeleton className="h-4 w-2/3" />
      <Skeleton className="h-4 w-1/3" />
    </div>
  );
}

/** Shared handling of a section query: loading / 403 / other error / not available in mock mode. */
function QueryState({ loading, error, children }: { loading: boolean; error: unknown; children: ReactNode }) {
  if (!isBackend) return <p className="text-sm text-ink-muted">Not available in demo mode.</p>;
  if (loading) return <Loading />;
  if (error) return errorStatus(error) === 403 ? <Restricted /> : <p className="text-sm text-ink-muted">Couldn't load this right now.</p>;
  return <>{children}</>;
}

const addressLines = (a?: StructuredAddress, fallback?: string) => {
  if (!a) return fallback || '—';
  const line = [a.line1, a.line2, a.city, a.state, a.postalCode, a.country].filter(Boolean).join(', ');
  return (
    <span>
      {line || fallback || '—'}
      {a.notes && <span className="mt-0.5 block text-xs text-ink-muted">Note: {a.notes}</span>}
    </span>
  );
};

/** Never show a full identity number on the profile: keep the last 4 characters only. */
const maskTail = (v?: string | null) => {
  const s = (v ?? '').replace(/\s+/g, '');
  if (!s || /[X*•]/.test(s) || s.length <= 4) return v ?? null;
  return 'X'.repeat(s.length - 4) + s.slice(-4);
};

const sensitive = (e: EmployeeDetail, v?: string | null) => (e.viewer.can_view_sensitive ? <Masked value={maskTail(v)} /> : <Restricted>Restricted</Restricted>);

/* ---------------- sections ---------------- */

export function ContactInfo({ e }: { e: EmployeeDetail }) {
  return (
    <DescriptionList
      items={[
        { label: 'Personal phone', value: dash(e.phone) },
        { label: 'Official phone', value: dash(e.official_phone) },
        { label: 'Official email', value: dash(e.work_email) },
        { label: 'Personal email', value: dash(e.personal_email) },
        {
          label: 'Emergency contact',
          value: e.emergency_contact ? `${e.emergency_contact.name}${e.emergency_contact.relation ? ` (${titleCase(e.emergency_contact.relation)})` : ''} · ${e.emergency_contact.phone}` : '—',
        },
      ]}
    />
  );
}

export function AddressInfo({ e, x }: { e: EmployeeDetail; x?: EmployeeExtras }) {
  return (
    <DescriptionList
      items={[
        { label: 'Present address', value: addressLines(x?.presentAddress, e.present_address) },
        { label: 'Permanent address', value: addressLines(x?.permanentAddress, e.permanent_address) },
      ]}
    />
  );
}

export function FamilyInfo({ e, x }: { e: EmployeeDetail; x?: EmployeeExtras }) {
  return (
    <DescriptionList
      items={[
        { label: "Father's name", value: dash(x?.fatherName) },
        { label: "Mother's name", value: dash(x?.motherName) },
        { label: 'Marital status', value: dash(titleCase(x?.maritalStatus ?? e.marital_status)) },
        { label: 'Blood group', value: dash(e.blood_group) },
        { label: 'Nationality', value: dash(e.nationality) },
      ]}
    />
  );
}

const HRA_LABEL: Record<string, string> = { structure: 'As per salary structure', metro: 'Metro (50% of basic)', non_metro: 'Non-metro (40% of basic)', custom: 'Custom' };
const PF_BASIS: Record<string, string> = { actual: 'On actual basic', capped: 'Capped (basic up to ₹15,000)' };

export function PayrollInfo({ id, enabled, canSee }: { id: string; enabled: boolean; canSee: boolean }) {
  const q = usePayrollSettings(id, enabled && canSee);
  if (!canSee) return <Restricted />;
  const s = q.data;
  return (
    <QueryState loading={q.isLoading} error={q.error}>
      {s && (
        <DescriptionList
          items={[
            { label: 'Include in payroll', value: s.include_in_payroll ? <Badge tone="green">Included</Badge> : <Badge tone="red">Excluded</Badge> },
            { label: 'Payroll batch', value: dash(s.batch_name) },
            { label: 'HRA', value: `${HRA_LABEL[s.hra_mode] ?? titleCase(s.hra_mode)}${s.hra_mode === 'custom' && s.hra_percent != null ? ` — ${s.hra_percent}% of basic` : ''}` },
            { label: 'Professional tax', value: s.pt_enabled ? (s.pt_amount != null ? formatMoney(s.pt_amount) : 'Default / state slab') : 'Not deducted' },
            { label: 'Provident fund', value: s.pf_enabled ? `${s.pf_rate}% · Employee: ${PF_BASIS[s.employee_pf] ?? s.employee_pf} · Employer: ${PF_BASIS[s.employer_pf] ?? s.employer_pf}` : 'Not deducted' },
            { label: 'TDS', value: s.tds_enabled ? 'Deducted' : 'Not deducted' },
          ]}
        />
      )}
    </QueryState>
  );
}

export function StatutoryInfo({ e, x }: { e: EmployeeDetail; x?: EmployeeExtras }) {
  if (!e.viewer.can_view_sensitive && !e.payroll_refs) return <Restricted />;
  return (
    <DescriptionList
      items={[
        { label: 'PAN', value: sensitive(e, x?.pan ?? e.payroll_refs?.pan_masked) },
        { label: 'Aadhaar', value: sensitive(e, x?.aadhaar ?? e.national_id_masked) },
        { label: 'UAN', value: sensitive(e, x?.uan) },
        { label: 'PF number', value: sensitive(e, x?.pfNo ?? e.payroll_refs?.pf_no) },
        { label: 'ESI number', value: x?.esiNo || e.payroll_refs?.esi_no ? sensitive(e, x?.esiNo ?? e.payroll_refs?.esi_no) : 'Not applicable' },
      ]}
    />
  );
}

export function CompensationInfo({ id, enabled, canSee }: { id: string; enabled: boolean; canSee: boolean }) {
  const q = useSalaryOverview(id, enabled && canSee);
  if (!canSee) return <Restricted />;
  const s = q.data;
  return (
    <QueryState loading={q.isLoading} error={q.error}>
      {s && !s.assigned ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-ink-muted">No salary assigned yet.</p>
          <OpenCompensation id={id} label="Assign salary" />
        </div>
      ) : s ? (
        <div className="space-y-4">
          <DescriptionList
            cols={3}
            items={[
              { label: 'CTC (annual)', value: <span className="font-semibold">{formatMoney(s.ctcAnnual)}</span> },
              { label: 'CTC (monthly)', value: formatMoney(s.ctcMonthly) },
              { label: 'Gross (monthly)', value: formatMoney(s.grossMonthly) },
              { label: 'Deductions (monthly)', value: formatMoney(s.deductionsMonthly) },
              { label: 'Net pay (monthly)', value: <span className="font-semibold text-emerald-700">{formatMoney(s.netMonthly)}</span> },
              { label: 'Salary structure', value: dash(s.structureName) },
              { label: 'Effective from', value: s.effectiveFrom ? formatDate(s.effectiveFrom) : '—', hidden: !s.effectiveFrom },
              { label: 'Gross (annual)', value: s.grossAnnual ? formatMoney(s.grossAnnual) : '—', hidden: !s.grossAnnual },
              { label: 'Net (annual)', value: s.netAnnual ? formatMoney(s.netAnnual) : '—', hidden: !s.netAnnual },
              { label: `Income tax${s.tax?.fy ? ` (${s.tax.fy})` : ''}`, value: s.tax?.annual_tax ? `${formatMoney(s.tax.annual_tax)} / yr${s.tax.regime ? ` · ${titleCase(s.tax.regime)} regime` : ''}` : '—', hidden: !s.tax?.annual_tax },
              { label: 'Monthly TDS', value: s.tax?.monthly_tds ? formatMoney(s.tax.monthly_tds) : '—', hidden: !s.tax?.monthly_tds },
            ]}
          />
          <OpenCompensation id={id} />
        </div>
      ) : null}
    </QueryState>
  );
}

function OpenCompensation({ id, label = 'Open compensation' }: { id: string; label?: string }) {
  return (
    <Link to={`/hr/compensation?employee=${id}`} className="inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:underline">
      {label} <ExternalLink className="h-3.5 w-3.5" aria-hidden />
    </Link>
  );
}

export function BankInfo({ e, enabled, canSee }: { e: EmployeeDetail; enabled: boolean; canSee: boolean }) {
  const q = useEmployeeBank(e.id, enabled && canSee);
  if (!canSee)
    return e.payroll_refs?.bank_account_masked ? (
      <DescriptionList items={[{ label: 'Bank account', value: <Masked value={e.payroll_refs.bank_account_masked} /> }]} />
    ) : (
      <Restricted />
    );
  const b = q.data;
  return (
    <QueryState loading={q.isLoading} error={q.error}>
      {b === null ? (
        <p className="text-sm text-ink-muted">No verified bank account on file.</p>
      ) : b ? (
        <DescriptionList
          items={[
            { label: 'Account holder', value: dash(b.holder) },
            { label: 'Bank', value: dash(b.bankName) },
            { label: 'Account number', value: <Masked value={b.accountMasked} /> },
            { label: 'IFSC', value: dash(b.ifsc) },
            { label: 'Account type', value: dash(titleCase(b.accountType)) },
            { label: 'Verification', value: <StatusBadge status={b.status} /> },
          ]}
        />
      ) : null}
    </QueryState>
  );
}

/** Current shift (fixed / rotation) of this employee from the shift-assignment list. */
export function ShiftInfo({ e, enabled }: { e: EmployeeDetail; enabled: boolean }) {
  const term = e.employee_code || e.full_name;
  const q = useShiftAssignments({ q: term }, enabled && isBackend);
  const a = q.data?.find((r) => r.employee_id === e.id);
  return (
    <QueryState loading={q.isLoading} error={q.error}>
      {!a || a.mode === 'none' ? (
        <p className="text-sm text-ink-muted">No shift assigned — the company default shift applies.</p>
      ) : (
        <DescriptionList
          items={[
            { label: 'Assignment', value: a.mode === 'fixed' ? 'Fixed shift' : 'Rotational' },
            { label: 'Shift', value: dash(a.shift_code), hidden: a.mode !== 'fixed' },
            { label: 'Rotation', value: dash(a.rotation_name), hidden: a.mode !== 'rotational' },
            { label: 'Rotation start', value: a.rotation_start ? formatDate(a.rotation_start) : '—', hidden: a.mode !== 'rotational' },
          ]}
        />
      )}
    </QueryState>
  );
}

/** Short label of the shift for the summary list (loaded lazily with the summary). */
export function useShiftLabel(e: EmployeeDetail) {
  const q = useShiftAssignments({ q: e.employee_code || e.full_name }, isBackend && e.lifecycle_state !== 'separated');
  const a = q.data?.find((r) => r.employee_id === e.id);
  if (!isBackend || q.isError) return '—';
  if (q.isLoading) return '…';
  if (!a || a.mode === 'none') return 'Company default';
  return a.mode === 'fixed' ? (a.shift_code ?? '—') : `Rotation: ${a.rotation_name ?? '—'}`;
}

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Weekly-off pattern that applies to this employee's facility and staff group. */
export function useWorkSchedule(e: EmployeeDetail, enabled: boolean) {
  const q = useWorkSchedules();
  const list = enabled && isBackend ? q.data : undefined;
  const mine = list?.filter((w) => w.facility_id === e.facility_id && w.status !== 'inactive');
  const match = mine?.find((w) => w.applies_to === e.staff_category) ?? mine?.find((w) => w.applies_to === 'all');
  return { schedule: match, loading: q.isLoading, error: q.error };
}

export function WorkScheduleInfo({ e, x, enabled }: { e: EmployeeDetail; x?: EmployeeExtras; enabled: boolean }) {
  const { schedule, loading, error } = useWorkSchedule(e, enabled);
  const offDays = schedule?.days?.length ? schedule.days.map((d) => DAY[d] ?? d).join(', ') : undefined;
  return (
    <DescriptionList
      items={[
        { label: 'Work schedule policy', value: loading ? '…' : error ? '—' : (schedule?.name ?? 'Company default') },
        { label: 'Weekly offs', value: loading ? '…' : (offDays ?? 'Company default') },
        { label: 'Applies to', value: schedule ? titleCase(schedule.applies_to.replace(/_/g, ' ')) : '—', hidden: !schedule },
        { label: 'Work preference', value: x?.workPreference ? (WORK_PREFERENCE_LABEL[x.workPreference] ?? titleCase(x.workPreference)) : '—' },
      ]}
    />
  );
}

export function JobInfo({ e, x }: { e: EmployeeDetail; x?: EmployeeExtras }) {
  return (
    <DescriptionList
      cols={1}
      items={[
        { label: 'Job title', value: x?.jobTitle || e.designation },
        { label: 'Job description', value: x?.jobDescription ? <span className="whitespace-pre-line">{x.jobDescription}</span> : '—' },
        { label: 'Assets issued', value: x?.assetDescription ? <span className="whitespace-pre-line">{x.assetDescription}</span> : '—' },
      ]}
    />
  );
}

export function UserInfo({ e, x }: { e: EmployeeDetail; x?: EmployeeExtras }) {
  return (
    <DescriptionList
      items={[
        { label: 'Login (username)', value: dash(x?.loginEmail ?? e.work_email) },
        { label: 'Login status', value: <Badge tone={e.lifecycle_state === 'separated' ? 'red' : 'green'}>{e.lifecycle_state === 'separated' ? 'Disabled' : 'Active'}</Badge> },
        { label: 'Can view reports', value: yesNo(x?.reportsView) },
      ]}
    />
  );
}
