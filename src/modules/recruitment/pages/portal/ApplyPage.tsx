import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Briefcase, ShieldCheck } from 'lucide-react';
import { Alert, Button, Card, Checkbox, EmptyState, Field, FileUpload, FormGrid, Input, Select, Skeleton, Textarea } from '@/components/ui';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { applyToJob, usePortalJob } from '../../api';
import { PORTAL_CONSENT_VERSION } from '../../types';
import { fieldErrors } from '../../components/shared';
import { PortalLayout } from './PortalLayout';

const SOURCES = [
  { value: 'careers_page', label: 'Hospital website' },
  { value: 'referral', label: 'Referred by a staff member' },
  { value: 'linkedin', label: 'LinkedIn' },
  { value: 'naukri', label: 'Naukri' },
  { value: 'walk_in', label: 'Newspaper / walk-in drive' },
];

const DEFAULT_NOTICE =
  'We collect the details and resume you submit only to assess your application for employment. They are visible to our recruitment team and the hiring department, kept for the period set by our retention policy and then erased or anonymised. You may ask us to withdraw or erase your data.';

export default function ApplyPage() {
  const { slug } = useParams();
  const nav = useNavigate();
  const job = usePortalJob(slug);
  // The company's own notice; the version the visitor read is sent back with the application.
  const notice = job.data?.privacy_notice ?? { version: PORTAL_CONSENT_VERSION, text: DEFAULT_NOTICE };
  const [f, setF] = useState({ name: '', email: '', phone: '', source: 'careers_page', cover_note: '' });
  const [resume, setResume] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<{ tone: 'red' | 'amber'; title?: string; msg: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!job.data) return;
    const fe: Record<string, string> = {};
    if (f.name.trim().length < 2) fe.name = 'Enter your full name';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email.trim())) fe.email = 'Enter a valid email address';
    if (!/^[+\d][\d\s-]{7,15}$/.test(f.phone.trim())) fe.phone = 'Enter a valid phone number';
    if (!resume) fe.resume = 'Upload your resume';
    if (!consent) fe.consent = 'Please accept the privacy notice to continue';
    setErrors(fe);
    setBanner(null);
    if (Object.keys(fe).length) return;
    setBusy(true);
    try {
      const r = await applyToJob(job.data.id, {
        name: f.name.trim(),
        email: f.email.trim(),
        phone: f.phone.trim(),
        source: f.source,
        cover_note: f.cover_note.trim() || undefined,
        resume_file_name: resume!.name,
        resume_size_kb: Math.round(resume!.size / 1024),
        consent: true,
        consent_version: notice.version,
      }, resume);
      nav(`/careers/${job.data.slug}/applied`, { replace: true, state: r });
    } catch (err) {
      const code = apiErrorCode(err);
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (status === 429 || code === 'RATE_LIMITED') setBanner({ tone: 'amber', title: 'Please slow down', msg: 'We received several applications from this device in a short time. Please wait a minute and try again.' });
      else if (code === 'DUPLICATE_CANDIDATE') setBanner({ tone: 'amber', title: 'Already applied', msg: apiErrorMessage(err) });
      else {
        setErrors(fieldErrors(err));
        setBanner({ tone: 'red', msg: apiErrorMessage(err, 'We could not submit your application. Please try again.') });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <PortalLayout>
      <Link to={slug ? `/careers/${slug}` : '/careers'} className="mb-4 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-ink">
        <ArrowLeft className="h-4 w-4" /> Back to job
      </Link>
      {job.isLoading ? (
        <Skeleton className="h-96" />
      ) : job.isError || !job.data ? (
        <Card>
          <EmptyState icon={Briefcase} title="This job is no longer accepting applications" action={<Link to="/careers"><Button variant="outline">Browse openings</Button></Link>} />
        </Card>
      ) : (
        <Card className="mx-auto max-w-2xl">
          <h1 className="text-lg font-semibold text-ink">Apply — {job.data.title}</h1>
          <p className="mt-1 text-sm text-ink-muted">{job.data.department_name} · {job.data.location}</p>
          <form className="mt-6 space-y-4" onSubmit={submit} noValidate>
            {banner && (
              <Alert tone={banner.tone} title={banner.title}>
                {banner.msg}
              </Alert>
            )}
            <FormGrid>
              <Field label="Full name" required error={errors.name} htmlFor="ap-name">
                <Input id="ap-name" autoComplete="name" value={f.name} onChange={(e) => set('name', e.target.value)} invalid={!!errors.name} maxLength={100} />
              </Field>
              <Field label="Email" required error={errors.email} htmlFor="ap-email">
                <Input id="ap-email" type="email" autoComplete="email" value={f.email} onChange={(e) => set('email', e.target.value)} invalid={!!errors.email} maxLength={120} />
              </Field>
              <Field label="Mobile number" required error={errors.phone} htmlFor="ap-phone">
                <Input id="ap-phone" type="tel" autoComplete="tel" value={f.phone} onChange={(e) => set('phone', e.target.value)} invalid={!!errors.phone} placeholder="+91 98xxx xxxxx" maxLength={16} />
              </Field>
              <Field label="How did you hear about us?" htmlFor="ap-src">
                <Select id="ap-src" value={f.source} onChange={(e) => set('source', e.target.value)} options={SOURCES} />
              </Field>
            </FormGrid>
            <Field label="Resume" required error={errors.resume}>
              <FileUpload value={resume} onChange={setResume} accept=".pdf,.doc,.docx" maxMb={5} label="Upload your resume" />
            </Field>
            <Field label="Cover note (optional)" htmlFor="ap-note">
              <Textarea id="ap-note" rows={3} value={f.cover_note} onChange={(e) => set('cover_note', e.target.value)} maxLength={1000} placeholder="Anything you'd like us to know — notice period, preferred shifts…" />
            </Field>
            <div className={`rounded-lg border p-4 ${errors.consent ? 'border-red-300 bg-red-50' : 'border-slate-200 bg-slate-50'}`}>
              <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-ink">
                <ShieldCheck className="h-4 w-4 text-brand-600" aria-hidden /> Candidate privacy notice ({notice.version})
              </p>
              <div className="max-h-28 overflow-y-auto text-xs leading-relaxed text-ink-soft" tabIndex={0}>
                {notice.text}
              </div>
              <Checkbox className="mt-3" checked={consent} onChange={(e) => setConsent(e.target.checked)} label="I have read the privacy notice and consent to my data being processed for recruitment." />
              {errors.consent && (
                <p className="mt-1 text-xs text-red-600" role="alert">
                  {errors.consent}
                </p>
              )}
            </div>
            <Button type="submit" size="lg" className="w-full justify-center" loading={busy}>
              Submit application
            </Button>
          </form>
        </Card>
      )}
    </PortalLayout>
  );
}
