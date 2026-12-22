import { useRef, useState } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import { Upload } from 'lucide-react';
import { toast } from 'sonner';
import { Button, Field, Input, Select } from '@/components/ui';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { parseCard, type CardParse } from './api';
import type { EmployeeForm } from './schema';
import { MARITAL, RELATIONS } from './constants';
import { Grid, Section } from './parts';

export function FamilySection({ form }: { form: UseFormReturn<EmployeeForm> }) {
  const { register, watch } = form;
  const ms = watch('marital_status');
  const options = ms && !MARITAL.some((m) => m.value === ms) ? [...MARITAL, { value: ms, label: ms[0]!.toUpperCase() + ms.slice(1) }] : MARITAL;
  return (
    <Section id="ef-family" title="Family Information">
      <Grid>
        <Field label="Father Name">
          <Input {...register('father_name')} />
        </Field>
        <Field label="Mother Name">
          <Input {...register('mother_name')} />
        </Field>
        <Field label="Marital Status">
          <Select {...register('marital_status')} options={options} placeholder="Select" />
        </Field>
      </Grid>
    </Section>
  );
}

function CardButton({ kind, label, onParsed }: { kind: 'pan' | 'aadhaar'; label: string; onParsed: (r: CardParse) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const pick = async (file?: File) => {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) return void toast.error('The file is larger than 5 MB');
    setBusy(true);
    try {
      onParsed(await parseCard(kind, file));
    } catch (e) {
      const msg = apiErrorMessage(e, 'Could not read the card');
      if (apiErrorCode(e) === 'OCR_UNAVAILABLE') toast.warning(msg);
      else toast.error(msg);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  return (
    <>
      <input ref={input} type="file" accept=".pdf,.txt,image/*,application/pdf" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
      <Button type="button" size="sm" variant="outline" loading={busy} icon={<Upload className="h-3.5 w-3.5" />} onClick={() => input.current?.click()}>
        {label}
      </Button>
    </>
  );
}

export function StatutorySection({
  form,
  isEdit,
  panMasked,
  aadhaarMasked,
  onCard,
}: {
  form: UseFormReturn<EmployeeForm>;
  isEdit: boolean;
  panMasked?: string | null;
  aadhaarMasked?: string | null;
  onCard: (r: CardParse) => void;
}) {
  const { register, formState } = form;
  const err = formState.errors;
  const keep = 'Leave blank to keep the stored number.';
  return (
    <Section
      id="ef-statutory"
      title="Statutory"
      subtitle="Stored encrypted and shown masked."
      actions={
        <>
          <span className="hidden text-xs text-ink-muted sm:inline">Auto-fill from card:</span>
          <CardButton kind="pan" label="Upload PAN" onParsed={onCard} />
          <CardButton kind="aadhaar" label="Upload Aadhaar" onParsed={onCard} />
        </>
      }
    >
      <Grid>
        <Field label="PAN" error={err.pan?.message} hint={isEdit && panMasked ? keep : undefined}>
          <Input {...register('pan')} invalid={!!err.pan} maxLength={10} className="uppercase" placeholder={isEdit && panMasked ? panMasked : 'ABCDE1234F'} autoComplete="off" />
        </Field>
        <Field label="Aadhaar" error={err.national_id?.message} hint={isEdit && aadhaarMasked ? keep : 'Used to block duplicate identities.'}>
          <Input {...register('national_id')} invalid={!!err.national_id} inputMode="numeric" maxLength={14} placeholder={isEdit && aadhaarMasked ? aadhaarMasked : '1234 5678 9012'} autoComplete="off" />
        </Field>
        <Field label="UAN" error={err.uan?.message}>
          <Input {...register('uan')} invalid={!!err.uan} inputMode="numeric" maxLength={12} />
        </Field>
        <Field label="PF No" error={err.pf_no?.message}>
          <Input {...register('pf_no')} invalid={!!err.pf_no} className="uppercase" maxLength={30} />
        </Field>
        <Field label="ESI No" error={err.esi_no?.message}>
          <Input {...register('esi_no')} invalid={!!err.esi_no} inputMode="numeric" maxLength={17} />
        </Field>
      </Grid>
    </Section>
  );
}

export function EmergencySection({ form }: { form: UseFormReturn<EmployeeForm> }) {
  const { register, formState } = form;
  const err = formState.errors;
  return (
    <Section id="ef-emergency" title="Emergency Contact" subtitle="Needed before the employee can be activated.">
      <Grid>
        <Field label="Name" error={err.emergency_name?.message}>
          <Input {...register('emergency_name')} invalid={!!err.emergency_name} />
        </Field>
        <Field label="Relation">
          <Select {...register('emergency_relation')} options={RELATIONS.map((r) => ({ value: r, label: r[0]!.toUpperCase() + r.slice(1) }))} placeholder="Select" />
        </Field>
        <Field label="Phone" error={err.emergency_phone?.message}>
          <Input {...register('emergency_phone')} invalid={!!err.emergency_phone} inputMode="tel" />
        </Field>
      </Grid>
    </Section>
  );
}
