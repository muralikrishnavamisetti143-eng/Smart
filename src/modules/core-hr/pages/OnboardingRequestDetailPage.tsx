import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Ban, CheckCircle2, Copy, Send, XCircle } from 'lucide-react';
import { employeeOptions, toOptions, useDepartments, useDesignations, useEmployeeOptions, useFacilities, useGrades } from '@/api/lookups';
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, DescriptionList, EmptyState, ErrorState, Field, FormGrid, Input, Modal, PageHeader, Select, Skeleton } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { formatDate, formatDateTime, titleCase } from '@/lib/utils';
import { useEmploymentTypeOptions } from '../employmentTypes';
import {
  ONB_STATUS_LABEL,
  ONB_STATUS_TONE,
  copyText,
  inviteLink,
  useApproveOnboarding,
  useCancelOnboarding,
  useOnboardingRequest,
  useRejectOnboarding,
  useResendOnboarding,
  type JoinerForm,
  type OnboardingApprove,
  type OnboardingRequestDetail,
} from '../onboardingApi';

const dash = (v?: string | null) => (v && String(v).trim() ? v : '—');

export default function OnboardingRequestDetailPage() {
  const { id } = useParams();
  const q = useOnboardingRequest(id);
  const [approving, setApproving] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const resend = useResendOnboarding();
  const reject = useRejectOnboarding(() => setRejecting(false));
  const cancel = useCancelOnboarding(() => setCancelling(false));

  if (q.isLoading)
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-40" />
        <Skeleton className="h-64" />
      </div>
    );
  if (q.isError || !q.data) return <ErrorState message={apiErrorMessage(q.error, 'Could not load this onboarding request.')} onRetry={() => void q.refetch()} />;

  const r = q.data;
  const link = inviteLink(r);
  const open = r.status === 'pending' || r.status === 'submitted';
  const form = r.form ?? null;
  const hasForm = !!form && Object.values(form).some((s) => s && Object.values(s).some((v) => v !== null && v !== '' && v !== undefined));

  return (
    <div className="min-w-0 space-y-5">
      <PageHeader
        breadcrumbs={
          <Link to="/hr/onboarding" className="inline-flex items-center gap-1 hover:text-ink">
            <ArrowLeft className="h-3.5 w-3.5" /> On Boarding
          </Link>
        }
        title={
          <span className="flex flex-wrap items-center gap-2">
            <span className="truncate">{r.name || [r.first_name, r.last_name].filter(Boolean).join(' ')}</span>
            <Badge tone={ONB_STATUS_TONE[r.status] ?? 'gray'}>{ONB_STATUS_LABEL[r.status] ?? titleCase(r.status)}</Badge>
          </span>
        }
        subtitle={<span className="break-all">{r.email}</span>}
        actions={
          <>
            {r.status === 'submitted' && (
              <Button variant="success" icon={<CheckCircle2 className="h-4 w-4" />} onClick={() => setApproving(true)}>
                Approve
              </Button>
            )}
            {r.status === 'submitted' && (
              <Button variant="outline" icon={<XCircle className="h-4 w-4" />} onClick={() => setRejecting(true)}>
                Reject
              </Button>
            )}
            {r.status === 'pending' && (
              <Button variant="outline" icon={<Send className="h-4 w-4" />} loading={resend.isPending} onClick={() => resend.mutate(r.id)}>
                Resend
              </Button>
            )}
            {open && link && (
              <Button variant="outline" icon={<Copy className="h-4 w-4" />} onClick={() => void copyText(link)}>
                Copy link
              </Button>
            )}
            {open && (
              <Button variant="ghost" icon={<Ban className="h-4 w-4" />} onClick={() => setCancelling(true)} className="text-red-600 hover:bg-red-50">
                Cancel
              </Button>
            )}
          </>
        }
      />

      {r.status === 'approved' && r.employee_id && (
        <Alert tone="green" title="Approved">
          The employee record has been created.{' '}
          <Link to={`/employees/${r.employee_id}`} className="font-medium underline">
            Open employee
          </Link>
        </Alert>
      )}
      {r.status === 'rejected' && (
        <Alert tone="red" title="Rejected">
          {r.reject_reason || 'This request was rejected.'}
        </Alert>
      )}
      {r.status === 'pending' && <Alert tone="amber">Waiting for the joiner to fill in and submit the form.</Alert>}

      <Card>
        <CardHeader title="Request" />
        <DescriptionList
          cols={3}
          items={[
            { label: 'Job title', value: dash(r.job_title) },
            { label: 'Work location', value: dash(r.work_location) },
            { label: 'Date of joining', value: r.doj ? formatDate(r.doj) : '—' },
            { label: 'Date of birth', value: r.dob ? formatDate(r.dob) : '—' },
            { label: 'Gender', value: r.gender ? titleCase(r.gender) : '—' },
            { label: 'Requested on', value: r.created_at ? formatDateTime(r.created_at) : '—' },
            { label: 'Submitted on', value: r.submitted_at ? formatDateTime(r.submitted_at) : '—' },
            { label: 'Message', value: dash(r.message), hidden: !r.message },
          ]}
        />
      </Card>

      {hasForm && form ? (
        <FormSections form={form} />
      ) : (
        <Card>
          <EmptyState title="No details submitted yet" description="The joiner's personal, bank and statutory details appear here once they save or submit the form." />
        </Card>
      )}

      <ApproveModal open={approving} onClose={() => setApproving(false)} request={r} />
      <ConfirmDialog
        open={rejecting}
        onClose={() => setRejecting(false)}
        onConfirm={(reason) => reject.mutate({ id: r.id, reason: reason ?? '' })}
        title="Reject onboarding request?"
        message="The joiner will no longer be able to edit the form."
        confirmLabel="Reject"
        tone="danger"
        requireReason
        loading={reject.isPending}
      />
      <ConfirmDialog
        open={cancelling}
        onClose={() => setCancelling(false)}
        onConfirm={() => cancel.mutate(r.id)}
        title="Cancel onboarding request?"
        message="The invite link will stop working."
        confirmLabel="Cancel request"
        tone="danger"
        loading={cancel.isPending}
      />
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader title={title} />
      {children}
    </Card>
  );
}

function FormSections({ form }: { form: Partial<JoinerForm> }) {
  const id = form.identity ?? {};
  const c = form.contact ?? {};
  const a = c.address ?? {};
  const em = form.emergency ?? {};
  const b = form.bank ?? {};
  const s = form.statutory ?? {};
  const mono = (v?: string) => <span className="font-mono">{dash(v)}</span>;
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
      <Section title="Personal details">
        <DescriptionList
          items={[
            { label: 'Name', value: dash([id.first_name, id.middle_name, id.last_name].filter(Boolean).join(' ')) },
            { label: 'Date of birth', value: id.dob ? formatDate(id.dob) : '—' },
            { label: 'Gender', value: id.gender ? titleCase(id.gender) : '—' },
            { label: 'Marital status', value: id.marital_status ? titleCase(id.marital_status) : '—' },
            { label: "Father's name", value: dash(id.father_name) },
            { label: "Mother's name", value: dash(id.mother_name) },
            { label: 'Blood group', value: dash(id.blood_group) },
          ]}
        />
      </Section>
      <Section title="Contact & address">
        <DescriptionList
          items={[
            { label: 'Personal phone', value: dash(c.personal_phone) },
            { label: 'Personal email', value: <span className="break-all">{dash(c.personal_email)}</span> },
            { label: 'Address', value: dash([a.line1, a.line2, a.city, a.state, a.postal_code].filter(Boolean).join(', ')) },
          ]}
        />
      </Section>
      <Section title="Emergency contact">
        <DescriptionList
          items={[
            { label: 'Name', value: dash(em.name) },
            { label: 'Relationship', value: dash(em.relationship) },
            { label: 'Phone', value: dash(em.phone) },
          ]}
        />
      </Section>
      <Section title="Bank details">
        <DescriptionList
          items={[
            { label: 'Account holder', value: dash(b.account_holder_name) },
            { label: 'Account number', value: mono(b.account_number) },
            { label: 'IFSC', value: mono(b.ifsc) },
            { label: 'Bank / branch', value: dash([b.bank_name, b.branch].filter(Boolean).join(' · ')) },
          ]}
        />
      </Section>
      <Section title="Statutory">
        <DescriptionList
          items={[
            { label: 'PAN', value: mono(s.pan) },
            { label: 'Aadhaar', value: mono(s.aadhaar) },
            { label: 'UAN', value: mono(s.uan) },
            { label: 'ESI number', value: mono(s.esi_no) },
          ]}
        />
      </Section>
    </div>
  );
}

function ApproveModal({ open, onClose, request }: { open: boolean; onClose: () => void; request: OnboardingRequestDetail }) {
  const navigate = useNavigate();
  const initial = (): OnboardingApprove => ({
    facility_id: request.facility_id ?? '',
    department_id: request.department_id ?? '',
    designation_id: request.designation_id ?? '',
    grade_id: '',
    type: '',
    doj: request.doj ?? '',
    manager_id: '',
  });
  const [f, setF] = useState<OnboardingApprove>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const facilities = useFacilities();
  const departments = useDepartments(f.facility_id || undefined);
  const designations = useDesignations();
  const grades = useGrades();
  const managers = useEmployeeOptions({ status: 'active' });
  const types = useEmploymentTypeOptions();
  const approve = useApproveOnboarding((d) => {
    onClose();
    if (d?.employee_id) navigate(`/employees/${d.employee_id}`);
  });

  useEffect(() => {
    if (open) {
      setF(initial());
      setErrors({});
      approve.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const set = <K extends keyof OnboardingApprove>(k: K, v: OnboardingApprove[K]) => setF((x) => ({ ...x, [k]: v }));
  const serverErrors = ((approve.error as { response?: { data?: { error?: { field_errors?: Record<string, string> } } } } | null)?.response?.data?.error?.field_errors) ?? {};
  const err = (k: string) => errors[k] ?? serverErrors[k];

  const submit = () => {
    const e: Record<string, string> = {};
    const required: [keyof OnboardingApprove, string][] = [
      ['facility_id', 'Work location'],
      ['department_id', 'Department'],
      ['designation_id', 'Designation'],
      ['grade_id', 'Grade'],
      ['type', 'Employee type'],
      ['doj', 'Date of joining'],
    ];
    required.forEach(([k, label]) => {
      if (!f[k]) e[k] = `${label} is required`;
    });
    setErrors(e);
    if (Object.keys(e).length) return;
    approve.mutate({ id: request.id, body: { ...f, manager_id: f.manager_id || undefined } });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title="Approve and create employee"
      description="Creates a pre-boarding employee record from the submitted details, including bank and statutory information."
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={approve.isPending}>
            Cancel
          </Button>
          <Button variant="success" loading={approve.isPending} onClick={submit} icon={<CheckCircle2 className="h-4 w-4" />}>
            Approve
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {approve.isError && !Object.keys(serverErrors).length && <Alert tone="red">{apiErrorMessage(approve.error)}</Alert>}
        <FormGrid>
          <Field label="Work Location" required error={err('facility_id')}>
            <Select
              value={f.facility_id}
              onChange={(e) => setF((x) => ({ ...x, facility_id: e.target.value, department_id: '' }))}
              placeholder="Select"
              options={toOptions(facilities.data)}
              invalid={!!err('facility_id')}
            />
          </Field>
          <Field label="Department" required error={err('department_id')}>
            <Select value={f.department_id} onChange={(e) => set('department_id', e.target.value)} placeholder="Select" options={toOptions(departments.data)} invalid={!!err('department_id')} />
          </Field>
          <Field label="Designation" required error={err('designation_id')}>
            <Select value={f.designation_id} onChange={(e) => set('designation_id', e.target.value)} placeholder="Select" options={toOptions(designations.data)} invalid={!!err('designation_id')} />
          </Field>
          <Field label="Grade" required error={err('grade_id')}>
            <Select value={f.grade_id} onChange={(e) => set('grade_id', e.target.value)} placeholder="Select" options={toOptions(grades.data, true)} invalid={!!err('grade_id')} />
          </Field>
          <Field label="Employee Type" required error={err('type')}>
            <Select value={f.type} onChange={(e) => set('type', e.target.value)} placeholder="Select" options={types.options} invalid={!!err('type')} />
          </Field>
          <Field label="Date of joining" required error={err('doj')}>
            <Input type="date" value={f.doj} onChange={(e) => set('doj', e.target.value)} invalid={!!err('doj')} />
          </Field>
          <Field label="Reports To" error={err('manager_id')} className="sm:col-span-2">
            <Select value={f.manager_id ?? ''} onChange={(e) => set('manager_id', e.target.value)} placeholder="None" options={employeeOptions(managers.data)} />
          </Field>
        </FormGrid>
      </div>
    </Modal>
  );
}
