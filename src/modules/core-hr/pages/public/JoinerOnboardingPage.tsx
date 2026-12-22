import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { AxiosError } from 'axios';
import { Building2, CheckCircle2, Link2Off, Save, Send, ShieldCheck } from 'lucide-react';
import { Alert, Button, Card, Field, FormGrid, Input, Select, Skeleton } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { formatDate, titleCase } from '@/lib/utils';
import { BLOOD_GROUPS, GENDER_OPTIONS, MARITAL_OPTIONS, onbKeys, publicOnboardingApi, usePublicOnboarding, type JoinerForm, type PublicOnboarding } from '../../onboardingApi';

const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const AADHAAR = /^\d{12}$/;
const PHONE = /^\+?[0-9 ()-]{7,20}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PIN = /^\d{6}$/;

/** Values the server sends back masked (e.g. "XXXXXX1234", "••••1234") are left untouched unless retyped. */
const isMasked = (v?: string) => !!v && /[*•]|X{3,}|x{3,}/.test(v);

type Errors = Record<string, string>;

function emptyForm(): JoinerForm {
  return {
    identity: { first_name: '', middle_name: '', last_name: '', dob: '', gender: '', marital_status: '', father_name: '', mother_name: '', blood_group: '' },
    contact: { personal_phone: '', personal_email: '', address: { line1: '', line2: '', city: '', state: '', postal_code: '' } },
    emergency: { name: '', relationship: '', phone: '' },
    bank: { ifsc: '', bank_name: '', branch: '', account_holder_name: '', account_number: '' },
    statutory: { pan: '', aadhaar: '', uan: '', esi_no: '' },
  };
}

function initialForm(d: PublicOnboarding): JoinerForm {
  const f = emptyForm();
  const src = d.form ?? {};
  const basics = { ...(d.request ?? {}), ...d };
  return {
    identity: {
      ...f.identity,
      first_name: basics.first_name ?? '',
      last_name: basics.last_name ?? '',
      ...strip(src.identity),
    },
    contact: {
      ...f.contact,
      personal_email: basics.email ?? '',
      ...strip(src.contact),
      address: { ...f.contact.address, ...strip(src.contact?.address) },
    },
    emergency: { ...f.emergency, ...strip(src.emergency) },
    bank: { ...f.bank, ...strip(src.bank) },
    statutory: { ...f.statutory, ...strip(src.statutory) },
  };
}

/** Drop null/undefined so they don't overwrite '' defaults (inputs must stay controlled). */
function strip<T extends object>(o?: T | null): Partial<T> {
  if (!o) return {};
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && typeof v !== 'object')) as Partial<T>;
}

function clean<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => typeof v !== 'string' || v.trim() !== '').map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v])) as Partial<T>;
}

export default function JoinerOnboardingPage() {
  const { token } = useParams();
  const [search] = useSearchParams();
  const company = search.get('c') || search.get('company');
  const q = usePublicOnboarding(token, company);

  const status = (q.error as AxiosError | null)?.response?.status;
  const data = q.data;
  const companyName = data?.company?.name ?? null;
  const logo = data?.company?.logo ?? null;

  useEffect(() => {
    document.title = companyName ? `Joining form · ${companyName}` : 'Joining form';
  }, [companyName]);

  return (
    <div className="min-h-screen bg-gradient-to-b from-brand-50 via-slate-50 to-slate-50 px-3 py-6 sm:px-4 sm:py-10">
      <div className="mx-auto w-full max-w-3xl">
        <header className="mb-6 flex flex-col items-center text-center">
          {logo ? (
            <img src={logo} alt={companyName ?? 'Company logo'} className="mb-3 h-14 max-w-[200px] object-contain" />
          ) : (
            <span className="mb-3 rounded-2xl bg-brand-600 p-3 text-white shadow-sm">
              <Building2 className="h-7 w-7" aria-hidden />
            </span>
          )}
          <h1 className="text-xl font-semibold text-ink sm:text-2xl">{companyName ?? 'Employee joining form'}</h1>
          {companyName && <p className="mt-1 text-sm text-ink-muted">Employee joining form</p>}
        </header>

        {q.isLoading ? (
          <Card>
            <div className="space-y-4">
              <Skeleton className="h-6 w-1/2" />
              <Skeleton className="h-40" />
              <Skeleton className="h-40" />
            </div>
          </Card>
        ) : q.isError || !data ? (
          <Card className="mx-auto max-w-lg text-center">
            <Link2Off className="mx-auto mb-3 h-10 w-10 text-slate-400" aria-hidden />
            <h2 className="text-base font-semibold text-ink">{status === 410 ? 'This link has expired' : "This link isn't valid"}</h2>
            <p className="mt-2 text-sm text-ink-muted">
              {status === 410
                ? 'This onboarding link has expired or was cancelled. Please contact the HR team for a new link.'
                : apiErrorMessage(q.error, 'The onboarding link is invalid. Please check the link in your email or contact HR.')}
            </p>
          </Card>
        ) : data.status === 'pending' ? (
          <JoinerFormCard token={token!} company={company} data={data} />
        ) : (
          <Submitted data={data} />
        )}

        <p className="mt-6 flex items-center justify-center gap-1.5 text-center text-xs text-ink-muted">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden /> Your details are sent securely and are visible only to the HR team.
        </p>
      </div>
    </div>
  );
}

function Submitted({ data }: { data: PublicOnboarding }) {
  const f = initialForm(data);
  const label: Record<string, string> = {
    submitted: 'Your details have been submitted. The HR team will review them and get in touch.',
    approved: 'Your details have been reviewed and accepted. Welcome aboard!',
    rejected: 'Your submission was not accepted. Please contact the HR team.',
    cancelled: 'This onboarding request was cancelled. Please contact the HR team.',
  };
  const good = data.status === 'submitted' || data.status === 'approved';
  const id = f.identity;
  const a = f.contact.address ?? {};
  return (
    <Card>
      <div className="text-center">
        {good ? <CheckCircle2 className="mx-auto mb-3 h-12 w-12 text-emerald-600" aria-hidden /> : <Link2Off className="mx-auto mb-3 h-10 w-10 text-slate-400" aria-hidden />}
        <h2 className="text-lg font-semibold text-ink">{good ? `Thank you${id.first_name ? `, ${id.first_name}` : ''}!` : titleCase(data.status)}</h2>
        <p className="mx-auto mt-1 max-w-md text-sm text-ink-muted">{label[data.status] ?? ''}</p>
      </div>
      {good && (
        <dl className="mt-6 grid grid-cols-1 gap-x-6 gap-y-3 border-t border-slate-100 pt-5 text-sm sm:grid-cols-2">
          <ReadOnly label="Name" value={[id.first_name, id.middle_name, id.last_name].filter(Boolean).join(' ')} />
          <ReadOnly label="Date of birth" value={id.dob ? formatDate(id.dob) : ''} />
          <ReadOnly label="Gender" value={titleCase(id.gender)} />
          <ReadOnly label="Phone" value={f.contact.personal_phone} />
          <ReadOnly label="Email" value={f.contact.personal_email} />
          <ReadOnly label="Address" value={[a.line1, a.line2, a.city, a.state, a.postal_code].filter(Boolean).join(', ')} />
          <ReadOnly label="Emergency contact" value={[f.emergency.name, f.emergency.relationship, f.emergency.phone].filter(Boolean).join(' · ')} />
          <ReadOnly label="Bank account" value={[f.bank.bank_name, f.bank.account_number].filter(Boolean).join(' · ')} />
        </dl>
      )}
    </Card>
  );
}

function ReadOnly({ label, value }: { label: string; value?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-ink-muted">{label}</dt>
      <dd className="break-words text-ink">{value || '—'}</dd>
    </div>
  );
}

function Section({ n, title, subtitle, children }: { n: number; title: string; subtitle?: string; children: ReactNode }) {
  return (
    <section className="border-t border-slate-100 pt-6 first:border-t-0 first:pt-0">
      <div className="mb-4 flex items-start gap-3">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand-100 text-xs font-semibold text-brand-700">{n}</span>
        <div>
          <h2 className="text-sm font-semibold text-ink">{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs text-ink-muted">{subtitle}</p>}
        </div>
      </div>
      {children}
    </section>
  );
}

function JoinerFormCard({ token, company, data }: { token: string; company: string | null; data: PublicOnboarding }) {
  const qc = useQueryClient();
  const original = useMemo(() => initialForm(data), [data]);
  const [f, setF] = useState<JoinerForm>(original);
  const [confirmAcc, setConfirmAcc] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState<'draft' | 'submit' | null>(null);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const today = new Date().toISOString().slice(0, 10);

  const setSec = <S extends keyof JoinerForm>(s: S, k: keyof JoinerForm[S], v: string) => setF((x) => ({ ...x, [s]: { ...x[s], [k]: v } }));
  const setAddr = (k: string, v: string) => setF((x) => ({ ...x, contact: { ...x.contact, address: { ...x.contact.address, [k]: v } } }));
  const up = (v: string) => v.toUpperCase().replace(/\s/g, '');
  const digits = (v: string) => v.replace(/\D/g, '');

  /** A sensitive field the server returned masked and the joiner hasn't retyped: don't validate or resend it. */
  const unchangedMasked = (v: string | undefined, orig: string | undefined) => isMasked(orig) && v === orig;
  const accChanged = !unchangedMasked(f.bank.account_number, original.bank.account_number);

  const validate = (submit: boolean): Errors => {
    const e: Errors = {};
    const need = (key: string, v: string | undefined, label: string) => {
      if (submit && !v?.trim()) e[key] = `${label} is required`;
    };
    const id = f.identity;
    const c = f.contact;
    const a = c.address ?? {};
    need('identity.first_name', id.first_name, 'First name');
    need('identity.dob', id.dob, 'Date of birth');
    need('identity.gender', id.gender, 'Gender');
    need('contact.personal_phone', c.personal_phone, 'Phone');
    need('contact.address.line1', a.line1, 'Address');
    need('contact.address.city', a.city, 'City');
    need('contact.address.state', a.state, 'State');
    need('contact.address.postal_code', a.postal_code, 'PIN code');
    need('emergency.name', f.emergency.name, 'Contact name');
    need('emergency.phone', f.emergency.phone, 'Contact phone');
    need('bank.ifsc', f.bank.ifsc, 'IFSC');
    need('bank.account_holder_name', f.bank.account_holder_name, 'Name on account');
    need('bank.account_number', f.bank.account_number, 'Account number');
    need('statutory.pan', f.statutory.pan, 'PAN');
    need('statutory.aadhaar', f.statutory.aadhaar, 'Aadhaar');

    if (id.dob && id.dob > today) e['identity.dob'] = 'Date of birth cannot be in the future';
    if (c.personal_phone && !PHONE.test(c.personal_phone)) e['contact.personal_phone'] = 'Enter a valid phone number';
    if (c.personal_email && !EMAIL.test(c.personal_email)) e['contact.personal_email'] = 'Enter a valid email address';
    if (a.postal_code && !PIN.test(a.postal_code)) e['contact.address.postal_code'] = 'PIN code must be 6 digits';
    if (f.emergency.phone && !PHONE.test(f.emergency.phone)) e['emergency.phone'] = 'Enter a valid phone number';
    if (f.bank.ifsc && !unchangedMasked(f.bank.ifsc, original.bank.ifsc) && !IFSC.test(f.bank.ifsc)) e['bank.ifsc'] = 'IFSC is 11 characters, e.g. SBIN0001234';
    if (accChanged && f.bank.account_number) {
      if (!/^\d{6,18}$/.test(f.bank.account_number)) e['bank.account_number'] = 'Account number must be 6–18 digits';
      else if (confirmAcc !== f.bank.account_number) e['bank.confirm'] = 'Account numbers do not match';
    }
    if (f.statutory.pan && !unchangedMasked(f.statutory.pan, original.statutory.pan) && !PAN.test(f.statutory.pan)) e['statutory.pan'] = 'PAN format is ABCDE1234F';
    if (f.statutory.aadhaar && !unchangedMasked(f.statutory.aadhaar, original.statutory.aadhaar) && !AADHAAR.test(f.statutory.aadhaar)) e['statutory.aadhaar'] = 'Aadhaar must be 12 digits';
    if (f.statutory.uan && !unchangedMasked(f.statutory.uan, original.statutory.uan) && !/^\d{12}$/.test(f.statutory.uan)) e['statutory.uan'] = 'UAN must be 12 digits';
    if (f.statutory.esi_no && !unchangedMasked(f.statutory.esi_no, original.statutory.esi_no) && !/^\d{10,17}$/.test(f.statutory.esi_no)) e['statutory.esi_no'] = 'ESI number must be 10–17 digits';
    return e;
  };

  const payload = (submit: boolean): JoinerForm & { submit: boolean } => {
    const dropMasked = <T extends object>(sec: T, orig: T): Partial<T> =>
      Object.fromEntries(Object.entries(clean(sec)).filter(([k, v]) => !(typeof v === 'string' && unchangedMasked(v, (orig as Record<string, string | undefined>)[k])))) as Partial<T>;
    return {
      identity: clean(f.identity),
      contact: { ...clean({ personal_phone: f.contact.personal_phone, personal_email: f.contact.personal_email }), address: clean(f.contact.address ?? {}) },
      emergency: clean(f.emergency),
      bank: dropMasked(f.bank, original.bank),
      statutory: dropMasked(f.statutory, original.statutory),
      submit,
    };
  };

  const save = async (submit: boolean) => {
    setMsg(null);
    const e = validate(submit);
    setErrors(e);
    if (Object.keys(e).length) {
      setMsg({ tone: 'red', text: 'Please correct the highlighted fields.' });
      const first = Object.keys(e)[0];
      document.getElementById(`f-${first}`)?.focus();
      return;
    }
    setBusy(submit ? 'submit' : 'draft');
    try {
      const res = await publicOnboardingApi.save(token, payload(submit), company);
      if (submit) {
        // Show the thank-you screen with the server's (masked) copy of the data.
        qc.setQueryData(onbKeys.public(token), res && typeof res === 'object' && 'status' in res ? res : { ...data, status: 'submitted', form: payload(true) });
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else {
        setMsg({ tone: 'green', text: 'Draft saved. You can come back to this link and finish later.' });
      }
    } catch (err) {
      const fe = (err as AxiosError<{ error?: { field_errors?: Errors } }>)?.response?.data?.error?.field_errors;
      if (fe) setErrors(Object.fromEntries(Object.entries(fe).map(([k, v]) => [k.replace(/^body\./, ''), v])));
      const st = (err as AxiosError)?.response?.status;
      setMsg({ tone: 'red', text: st === 410 ? 'This link has expired. Please contact HR for a new link.' : apiErrorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  const err = (k: string) => errors[k];
  const fid = (k: string) => `f-${k}`;
  const welcome = data.first_name ?? data.request?.first_name ?? f.identity.first_name;
  const jobTitle = data.job_title ?? data.request?.job_title;
  const doj = data.doj ?? data.request?.doj;
  const loc = data.work_location ?? data.request?.work_location;

  return (
    <Card className="!p-4 sm:!p-6">
      <div className="mb-6">
        <h2 className="text-lg font-semibold text-ink">Welcome{welcome ? `, ${welcome}` : ''}!</h2>
        <p className="mt-1 text-sm text-ink-soft">
          Please fill in your details before your first day
          {jobTitle ? (
            <>
              {' '}as <strong>{jobTitle}</strong>
            </>
          ) : null}
          {loc ? ` at ${loc}` : ''}
          {doj ? (
            <>
              {' '}(joining <strong>{formatDate(doj)}</strong>)
            </>
          ) : null}
          . You can save a draft and finish later. Fields marked <span className="text-red-500">*</span> are needed to submit.
        </p>
      </div>

      <div className="space-y-6">
        <Section n={1} title="Personal details">
          <FormGrid cols={3}>
            <Field label="First name" required error={err('identity.first_name')} htmlFor={fid('identity.first_name')}>
              <Input id={fid('identity.first_name')} value={f.identity.first_name} onChange={(e) => setSec('identity', 'first_name', e.target.value)} invalid={!!err('identity.first_name')} autoComplete="given-name" />
            </Field>
            <Field label="Middle name" htmlFor={fid('identity.middle_name')}>
              <Input id={fid('identity.middle_name')} value={f.identity.middle_name} onChange={(e) => setSec('identity', 'middle_name', e.target.value)} autoComplete="additional-name" />
            </Field>
            <Field label="Last name" error={err('identity.last_name')} htmlFor={fid('identity.last_name')}>
              <Input id={fid('identity.last_name')} value={f.identity.last_name} onChange={(e) => setSec('identity', 'last_name', e.target.value)} autoComplete="family-name" />
            </Field>
            <Field label="Date of birth" required error={err('identity.dob')} htmlFor={fid('identity.dob')}>
              <Input id={fid('identity.dob')} type="date" max={today} value={f.identity.dob} onChange={(e) => setSec('identity', 'dob', e.target.value)} invalid={!!err('identity.dob')} />
            </Field>
            <Field label="Gender" required error={err('identity.gender')} htmlFor={fid('identity.gender')}>
              <Select id={fid('identity.gender')} value={f.identity.gender} onChange={(e) => setSec('identity', 'gender', e.target.value)} placeholder="Select" options={GENDER_OPTIONS} invalid={!!err('identity.gender')} />
            </Field>
            <Field label="Marital status" error={err('identity.marital_status')} htmlFor={fid('identity.marital_status')}>
              <Select id={fid('identity.marital_status')} value={f.identity.marital_status} onChange={(e) => setSec('identity', 'marital_status', e.target.value)} placeholder="Select" options={MARITAL_OPTIONS} />
            </Field>
            <Field label="Father's name" error={err('identity.father_name')} htmlFor={fid('identity.father_name')}>
              <Input id={fid('identity.father_name')} value={f.identity.father_name} onChange={(e) => setSec('identity', 'father_name', e.target.value)} />
            </Field>
            <Field label="Mother's name" error={err('identity.mother_name')} htmlFor={fid('identity.mother_name')}>
              <Input id={fid('identity.mother_name')} value={f.identity.mother_name} onChange={(e) => setSec('identity', 'mother_name', e.target.value)} />
            </Field>
            <Field label="Blood group" htmlFor={fid('identity.blood_group')}>
              <Select id={fid('identity.blood_group')} value={f.identity.blood_group} onChange={(e) => setSec('identity', 'blood_group', e.target.value)} placeholder="Select" options={BLOOD_GROUPS} />
            </Field>
          </FormGrid>
        </Section>

        <Section n={2} title="Contact & address">
          <FormGrid>
            <Field label="Mobile number" required error={err('contact.personal_phone')} htmlFor={fid('contact.personal_phone')}>
              <Input id={fid('contact.personal_phone')} type="tel" inputMode="tel" value={f.contact.personal_phone} onChange={(e) => setSec('contact', 'personal_phone', e.target.value)} invalid={!!err('contact.personal_phone')} autoComplete="tel" />
            </Field>
            <Field label="Personal email" error={err('contact.personal_email')} htmlFor={fid('contact.personal_email')}>
              <Input id={fid('contact.personal_email')} type="email" value={f.contact.personal_email} onChange={(e) => setSec('contact', 'personal_email', e.target.value)} invalid={!!err('contact.personal_email')} autoComplete="email" />
            </Field>
            <Field label="Address line 1" required error={err('contact.address.line1')} htmlFor={fid('contact.address.line1')} className="sm:col-span-2">
              <Input id={fid('contact.address.line1')} value={f.contact.address?.line1 ?? ''} onChange={(e) => setAddr('line1', e.target.value)} invalid={!!err('contact.address.line1')} autoComplete="address-line1" />
            </Field>
            <Field label="Address line 2" htmlFor={fid('contact.address.line2')} className="sm:col-span-2">
              <Input id={fid('contact.address.line2')} value={f.contact.address?.line2 ?? ''} onChange={(e) => setAddr('line2', e.target.value)} autoComplete="address-line2" />
            </Field>
            <Field label="City" required error={err('contact.address.city')} htmlFor={fid('contact.address.city')}>
              <Input id={fid('contact.address.city')} value={f.contact.address?.city ?? ''} onChange={(e) => setAddr('city', e.target.value)} invalid={!!err('contact.address.city')} autoComplete="address-level2" />
            </Field>
            <Field label="State" required error={err('contact.address.state')} htmlFor={fid('contact.address.state')}>
              <Input id={fid('contact.address.state')} value={f.contact.address?.state ?? ''} onChange={(e) => setAddr('state', e.target.value)} invalid={!!err('contact.address.state')} autoComplete="address-level1" />
            </Field>
            <Field label="PIN code" required error={err('contact.address.postal_code')} htmlFor={fid('contact.address.postal_code')}>
              <Input id={fid('contact.address.postal_code')} inputMode="numeric" maxLength={6} value={f.contact.address?.postal_code ?? ''} onChange={(e) => setAddr('postal_code', digits(e.target.value))} invalid={!!err('contact.address.postal_code')} autoComplete="postal-code" />
            </Field>
          </FormGrid>
        </Section>

        <Section n={3} title="Emergency contact">
          <FormGrid cols={3}>
            <Field label="Name" required error={err('emergency.name')} htmlFor={fid('emergency.name')}>
              <Input id={fid('emergency.name')} value={f.emergency.name} onChange={(e) => setSec('emergency', 'name', e.target.value)} invalid={!!err('emergency.name')} />
            </Field>
            <Field label="Relationship" htmlFor={fid('emergency.relationship')}>
              <Input id={fid('emergency.relationship')} value={f.emergency.relationship} onChange={(e) => setSec('emergency', 'relationship', e.target.value)} placeholder="e.g. Spouse" />
            </Field>
            <Field label="Phone" required error={err('emergency.phone')} htmlFor={fid('emergency.phone')}>
              <Input id={fid('emergency.phone')} type="tel" inputMode="tel" value={f.emergency.phone} onChange={(e) => setSec('emergency', 'phone', e.target.value)} invalid={!!err('emergency.phone')} />
            </Field>
          </FormGrid>
        </Section>

        <Section n={4} title="Bank details" subtitle="Your salary is paid into this account.">
          <FormGrid>
            <Field label="IFSC" required error={err('bank.ifsc')} htmlFor={fid('bank.ifsc')} hint="11 characters, e.g. SBIN0001234">
              <Input id={fid('bank.ifsc')} maxLength={11} value={f.bank.ifsc} onChange={(e) => setSec('bank', 'ifsc', up(e.target.value))} invalid={!!err('bank.ifsc')} className="font-mono uppercase" />
            </Field>
            <Field label="Bank name" error={err('bank.bank_name')} htmlFor={fid('bank.bank_name')}>
              <Input id={fid('bank.bank_name')} value={f.bank.bank_name} onChange={(e) => setSec('bank', 'bank_name', e.target.value)} />
            </Field>
            <Field label="Branch" error={err('bank.branch')} htmlFor={fid('bank.branch')}>
              <Input id={fid('bank.branch')} value={f.bank.branch} onChange={(e) => setSec('bank', 'branch', e.target.value)} />
            </Field>
            <Field label="Name on account" required error={err('bank.account_holder_name')} htmlFor={fid('bank.account_holder_name')}>
              <Input id={fid('bank.account_holder_name')} value={f.bank.account_holder_name} onChange={(e) => setSec('bank', 'account_holder_name', e.target.value)} invalid={!!err('bank.account_holder_name')} />
            </Field>
            <Field label="Account number" required error={err('bank.account_number')} htmlFor={fid('bank.account_number')}>
              <Input
                id={fid('bank.account_number')}
                inputMode="numeric"
                autoComplete="off"
                value={f.bank.account_number}
                onFocus={() => unchangedMasked(f.bank.account_number, original.bank.account_number) && setSec('bank', 'account_number', '')}
                onChange={(e) => setSec('bank', 'account_number', digits(e.target.value))}
                invalid={!!err('bank.account_number')}
                className="font-mono"
              />
            </Field>
            {accChanged && (
              <Field label="Confirm account number" required error={err('bank.confirm')} htmlFor={fid('bank.confirm')}>
                <Input
                  id={fid('bank.confirm')}
                  inputMode="numeric"
                  autoComplete="off"
                  value={confirmAcc}
                  onChange={(e) => setConfirmAcc(digits(e.target.value))}
                  onPaste={(e) => e.preventDefault()}
                  invalid={!!err('bank.confirm')}
                  className="font-mono"
                />
              </Field>
            )}
          </FormGrid>
        </Section>

        <Section n={5} title="Statutory details" subtitle="Needed for PF, ESI and income tax. Stored encrypted and shown masked.">
          <FormGrid>
            <Field label="PAN" required error={err('statutory.pan')} htmlFor={fid('statutory.pan')} hint="Format ABCDE1234F">
              <Input id={fid('statutory.pan')} maxLength={10} value={f.statutory.pan} onFocus={() => unchangedMasked(f.statutory.pan, original.statutory.pan) && setSec('statutory', 'pan', '')} onChange={(e) => setSec('statutory', 'pan', up(e.target.value))} invalid={!!err('statutory.pan')} className="font-mono uppercase" autoComplete="off" />
            </Field>
            <Field label="Aadhaar" required error={err('statutory.aadhaar')} htmlFor={fid('statutory.aadhaar')} hint="12 digits">
              <Input id={fid('statutory.aadhaar')} inputMode="numeric" maxLength={12} value={f.statutory.aadhaar} onFocus={() => unchangedMasked(f.statutory.aadhaar, original.statutory.aadhaar) && setSec('statutory', 'aadhaar', '')} onChange={(e) => setSec('statutory', 'aadhaar', digits(e.target.value))} invalid={!!err('statutory.aadhaar')} className="font-mono" autoComplete="off" />
            </Field>
            <Field label="UAN (if you have one)" error={err('statutory.uan')} htmlFor={fid('statutory.uan')}>
              <Input id={fid('statutory.uan')} inputMode="numeric" maxLength={12} value={f.statutory.uan} onFocus={() => unchangedMasked(f.statutory.uan, original.statutory.uan) && setSec('statutory', 'uan', '')} onChange={(e) => setSec('statutory', 'uan', digits(e.target.value))} invalid={!!err('statutory.uan')} className="font-mono" autoComplete="off" />
            </Field>
            <Field label="ESI number (if you have one)" error={err('statutory.esi_no')} htmlFor={fid('statutory.esi_no')}>
              <Input id={fid('statutory.esi_no')} inputMode="numeric" maxLength={17} value={f.statutory.esi_no} onFocus={() => unchangedMasked(f.statutory.esi_no, original.statutory.esi_no) && setSec('statutory', 'esi_no', '')} onChange={(e) => setSec('statutory', 'esi_no', digits(e.target.value))} invalid={!!err('statutory.esi_no')} className="font-mono" autoComplete="off" />
            </Field>
          </FormGrid>
        </Section>
      </div>

      {msg && (
        <Alert tone={msg.tone} className="mt-6">
          {msg.text}
        </Alert>
      )}

      <div className="mt-6 flex flex-col-reverse gap-2 border-t border-slate-100 pt-5 sm:flex-row sm:justify-end">
        <Button variant="outline" icon={<Save className="h-4 w-4" />} loading={busy === 'draft'} disabled={!!busy} onClick={() => void save(false)} className="justify-center">
          Save draft
        </Button>
        <Button icon={<Send className="h-4 w-4" />} loading={busy === 'submit'} disabled={!!busy} onClick={() => void save(true)} className="justify-center">
          Submit
        </Button>
      </div>
    </Card>
  );
}
