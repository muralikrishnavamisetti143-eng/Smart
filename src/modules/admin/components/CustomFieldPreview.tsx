import { useState } from 'react';
import { Checkbox, Field, FormGrid, Input, Select, Textarea } from '@/components/ui';
import type { CustomField } from '../types';

/** Client-side validation mirroring the server rules a form renderer would apply. */
export function validateCustomValue(f: CustomField, v: unknown): string | undefined {
  const empty = v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
  if (f.required && empty && f.data_type !== 'boolean') return 'Required';
  if (empty) return undefined;
  const s = String(v);
  if (f.data_type === 'number') {
    const n = Number(s);
    if (Number.isNaN(n)) return 'Must be a number';
    if (f.validation.min != null && n < f.validation.min) return `Minimum ${f.validation.min}`;
    if (f.validation.max != null && n > f.validation.max) return `Maximum ${f.validation.max}`;
  }
  if (f.data_type === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s)) return 'Enter a valid email';
  if (f.data_type === 'phone' && !/^[+0-9 ()-]{7,20}$/.test(s)) return 'Enter a valid phone number';
  if (f.validation.max_length && s.length > f.validation.max_length) return `At most ${f.validation.max_length} characters`;
  if (f.validation.regex) {
    try {
      if (!new RegExp(f.validation.regex).test(s)) return 'Does not match the required format';
    } catch {
      /* invalid pattern — ignored in preview */
    }
  }
  return undefined;
}

/** Renders the configured custom fields exactly as a host form would, for a given role. */
export function CustomFieldPreview({ fields, role }: { fields: CustomField[]; role: string }) {
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const visible = fields.filter((f) => f.active && (!f.visible_roles.length || f.visible_roles.includes(role))).sort((a, b) => a.sort_order - b.sort_order);
  if (!visible.length) return <p className="py-6 text-center text-sm text-ink-muted">No custom fields are visible to this role on this form.</p>;
  const sections = new Map<string, CustomField[]>();
  visible.forEach((f) => sections.set(f.section || 'Additional details', [...(sections.get(f.section || 'Additional details') ?? []), f]));
  const set = (k: string, v: unknown) => {
    setValues((s) => ({ ...s, [k]: v }));
    setTouched((t) => ({ ...t, [k]: true }));
  };
  return (
    <div className="space-y-5">
      {Array.from(sections.entries()).map(([section, list]) => (
        <fieldset key={section}>
          <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-muted">{section}</legend>
          <FormGrid>
            {list.map((f) => {
              const readOnly = f.editable_roles.length > 0 && !f.editable_roles.includes(role);
              const v = values[f.field_key];
              const error = touched[f.field_key] ? validateCustomValue(f, v) : undefined;
              const id = `cfp_${f.id}`;
              const opts = f.options.length ? f.options : f.options_ref ? [{ value: 'from_master', label: `(values from master list: ${f.options_ref})` }] : [];
              let control;
              switch (f.data_type) {
                case 'textarea':
                  control = <Textarea id={id} rows={2} value={String(v ?? '')} disabled={readOnly} onChange={(e) => set(f.field_key, e.target.value)} invalid={!!error} />;
                  break;
                case 'select':
                  control = <Select id={id} value={String(v ?? '')} disabled={readOnly} onChange={(e) => set(f.field_key, e.target.value)} placeholder="Select…" options={opts} invalid={!!error} />;
                  break;
                case 'multiselect':
                  control = (
                    <div className="flex flex-wrap gap-3 rounded-lg border border-slate-200 p-2">
                      {opts.map((o) => {
                        const arr = (v as string[] | undefined) ?? [];
                        return <Checkbox key={o.value} disabled={readOnly} checked={arr.includes(o.value)} onChange={(e) => set(f.field_key, e.target.checked ? [...arr, o.value] : arr.filter((x) => x !== o.value))} label={o.label} />;
                      })}
                    </div>
                  );
                  break;
                case 'boolean':
                  control = <Checkbox id={id} disabled={readOnly} checked={!!v} onChange={(e) => set(f.field_key, e.target.checked)} label="Yes" />;
                  break;
                default:
                  control = (
                    <Input
                      id={id}
                      type={f.data_type === 'number' ? 'number' : f.data_type === 'date' ? 'date' : f.data_type === 'email' ? 'email' : f.data_type === 'phone' ? 'tel' : 'text'}
                      value={String(v ?? '')}
                      disabled={readOnly}
                      maxLength={f.validation.max_length ?? undefined}
                      onChange={(e) => set(f.field_key, e.target.value)}
                      invalid={!!error}
                    />
                  );
              }
              return (
                <Field key={f.id} htmlFor={id} label={f.label} required={f.required} error={error} hint={readOnly ? 'Read-only for this role' : f.help_text ?? undefined}>
                  {control}
                </Field>
              );
            })}
          </FormGrid>
        </fieldset>
      ))}
    </div>
  );
}
