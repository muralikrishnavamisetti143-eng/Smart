import { CalendarClock, Lock } from 'lucide-react';
import { Alert, Avatar, Badge, Card, CardHeader, DescriptionList, Masked, StatusBadge, Timeline } from '@/components/ui';
import { formatDate, formatDateTime, titleCase } from '@/lib/utils';
import { EMPLOYMENT_TYPE_LABEL, LIFECYCLE_LABEL, type EmployeeDetail, type HistoryEvent } from '../types';

export function ProfileHeader({ e, actions }: { e: EmployeeDetail; actions?: React.ReactNode }) {
  return (
    <Card className="mb-6">
      <div className="flex flex-wrap items-start gap-5">
        <Avatar name={e.full_name} src={e.photo_url} size="xl" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold text-ink">{e.full_name}</h1>
            <StatusBadge status={e.lifecycle_state} label={LIFECYCLE_LABEL[e.lifecycle_state]} />
            {e.staff_category === 'clinical' && (
              <Badge tone={e.clinical_access === 'active' ? 'teal' : e.clinical_access === 'blocked' ? 'red' : 'amber'}>
                Clinical · {titleCase(e.clinical_access === 'active' ? 'access active' : e.clinical_access)}
              </Badge>
            )}
          </div>
          <p className="mt-1 text-sm text-ink-soft">
            {e.designation} · {e.department} · {e.facility}
          </p>
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-ink-muted">
            <span>Code: <span className="font-medium text-ink-soft">{e.employee_code ?? 'Assigned on activation'}</span></span>
            <span>Joined: <span className="font-medium text-ink-soft">{formatDate(e.date_of_joining)}</span></span>
            <span>Type: <span className="font-medium text-ink-soft">{EMPLOYMENT_TYPE_LABEL[e.employment_type] ?? e.employment_type}</span></span>
            {e.reporting_manager && <span>Reports to: <span className="font-medium text-ink-soft">{e.reporting_manager.name}</span></span>}
          </div>
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
      {!!e.scheduled_changes?.length && (
        <div className="mt-4 space-y-2">
          {e.scheduled_changes.map((s) => (
            <Alert
              key={s.id}
              tone={s.status === 'pending_approval' ? 'amber' : 'blue'}
              title={`${s.status === 'pending_approval' ? 'Pending approval' : 'Scheduled'}: ${titleCase(s.action)} on ${formatDate(s.effective_date)}`}
            >
              {s.summary}
            </Alert>
          ))}
        </div>
      )}
    </Card>
  );
}

const sensitive = (e: EmployeeDetail, v?: string | null) => (e.viewer.can_view_sensitive ? <Masked value={v} /> : <span className="inline-flex items-center gap-1 text-ink-muted"><Lock className="h-3 w-3" /> Restricted</span>);

export function PersonalSection({ e }: { e: EmployeeDetail }) {
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader title="Identity" />
        <DescriptionList
          items={[
            { label: 'Full name', value: [e.title, e.first_name, e.middle_name, e.last_name].filter(Boolean).join(' ') },
            { label: 'Gender', value: titleCase(e.gender) },
            { label: 'Date of birth', value: e.dob ? formatDate(e.dob) : '—' },
            { label: 'Blood group', value: e.blood_group },
            { label: 'Nationality', value: e.nationality },
            { label: 'Marital status', value: titleCase(e.marital_status) },
            { label: 'National ID', value: sensitive(e, e.national_id_masked) },
          ]}
        />
      </Card>
      <Card>
        <CardHeader title="Contact" />
        <DescriptionList
          items={[
            { label: 'Personal phone', value: e.phone },
            { label: 'Official phone', value: e.official_phone },
            { label: 'Official email', value: e.work_email || '—' },
            { label: 'Personal email', value: e.personal_email },
            { label: 'Present address', value: e.present_address },
            { label: 'Permanent address', value: e.permanent_address },
            {
              label: 'Emergency contact',
              value: e.emergency_contact ? `${e.emergency_contact.name}${e.emergency_contact.relation ? ` (${titleCase(e.emergency_contact.relation)})` : ''} · ${e.emergency_contact.phone}` : '—',
            },
          ]}
        />
      </Card>
    </div>
  );
}

export function EmploymentSection({ e }: { e: EmployeeDetail }) {
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader title="Employment" />
        <DescriptionList
          items={[
            { label: 'Facility', value: e.facility },
            { label: 'Department', value: e.department },
            { label: 'Designation', value: e.designation },
            { label: 'Grade', value: e.grade },
            { label: 'Employment type', value: EMPLOYMENT_TYPE_LABEL[e.employment_type] ?? e.employment_type },
            { label: 'Date of joining', value: formatDate(e.date_of_joining) },
            { label: 'Reporting manager', value: e.reporting_manager ? `${e.reporting_manager.name} (${e.reporting_manager.employee_code})` : '—' },
            { label: 'Work location', value: e.work_location },
            { label: 'Probation ends', value: e.probation_end_date ? formatDate(e.probation_end_date) : '—' },
            { label: 'Confirmation date', value: e.confirmation_date ? formatDate(e.confirmation_date) : '—' },
            { label: 'Notice period', value: e.notice_period_days ? `${e.notice_period_days} days` : '—' },
            { label: 'Lifecycle state', value: <StatusBadge status={e.lifecycle_state} label={LIFECYCLE_LABEL[e.lifecycle_state]} /> },
          ]}
        />
      </Card>
      <div className="space-y-6">
        {e.clinical && (
          <Card>
            <CardHeader title="Clinical registration" subtitle="Licence validity and verification are tracked in the Credentials tab." />
            <DescriptionList
              items={[
                { label: 'Registration no.', value: e.clinical.registration_no },
                { label: 'Council / registry', value: e.clinical.council },
                { label: 'Specialisation', value: e.clinical.specialisation },
                { label: 'Qualifications', value: e.clinical.qualifications },
              ]}
            />
          </Card>
        )}
        <Card>
          <CardHeader title="Payroll references" subtitle="Sensitive — masked for your role. Bank changes go through Payroll verification." />
          {e.payroll_refs ? (
            <DescriptionList
              items={[
                { label: 'Grade band', value: e.payroll_refs.grade_band },
                { label: 'Bank account', value: <Masked value={e.payroll_refs.bank_account_masked} /> },
                { label: 'PAN', value: <Masked value={e.payroll_refs.pan_masked} /> },
                { label: 'PF number', value: e.payroll_refs.pf_no ?? '—' },
                { label: 'ESI number', value: e.payroll_refs.esi_no ?? 'Not applicable' },
              ]}
            />
          ) : (
            <p className="inline-flex items-center gap-1.5 text-sm text-ink-muted">
              <Lock className="h-3.5 w-3.5" /> You don't have access to payroll references.
            </p>
          )}
        </Card>
        {e.compliance && (
          <Card>
            <CardHeader title="Compliance" />
            <DescriptionList
              items={[
                { label: 'Background check', value: <StatusBadge status={e.compliance.background_check} /> },
                { label: 'Document checklist', value: <StatusBadge status={e.compliance.document_checklist} tone={e.compliance.document_checklist === 'complete' ? 'green' : 'amber'} /> },
              ]}
            />
          </Card>
        )}
      </div>
    </div>
  );
}

const EVENT_LABEL: Record<string, string> = {
  joined: 'Joined',
  created: 'Record created',
  activated: 'Activated',
  confirmed: 'Confirmed',
  confirm: 'Confirmed',
  extend_probation: 'Probation extended',
  transfer: 'Transferred',
  promote: 'Promoted / grade change',
  suspend: 'Suspended',
  reinstate: 'Reinstated',
  resign: 'Resignation recorded',
  terminate: 'Terminated',
  exit_complete: 'Exit completed',
  rehire: 'Rehired',
};

export function HistorySection({ events, loading }: { events?: HistoryEvent[]; loading?: boolean }) {
  if (loading) return <Card>Loading history…</Card>;
  return (
    <Card>
      <CardHeader title="Lifecycle & change history" subtitle="Immutable record of every employment event." />
      <Timeline
        items={(events ?? []).map((h) => ({
          id: h.id,
          tone: h.status === 'scheduled' ? 'amber' : h.event_type === 'suspend' || h.event_type === 'terminate' ? 'red' : 'green',
          title: (
            <span className="flex flex-wrap items-center gap-2">
              {EVENT_LABEL[h.event_type] ?? titleCase(h.event_type)}
              {h.status !== 'applied' && <StatusBadge status={h.status} />}
            </span>
          ),
          meta: (
            <span className="inline-flex items-center gap-1">
              <CalendarClock className="h-3 w-3" /> Effective {formatDate(h.effective_date)} · by {h.actor_name} · recorded {formatDateTime(h.timestamp)}
            </span>
          ),
          body: (
            <>
              {(h.from || h.to) && (
                <p>
                  {h.from ?? '—'} → <span className="font-medium text-ink">{h.to ?? '—'}</span>
                </p>
              )}
              {h.reason && <p className="text-xs text-ink-muted">Reason: {h.reason}</p>}
            </>
          ),
        }))}
      />
    </Card>
  );
}
