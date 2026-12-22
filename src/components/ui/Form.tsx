import { cloneElement, forwardRef, isValidElement, useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

const base =
  'field-control block rounded-lg border border-slate-300/80 bg-white px-3 text-sm text-ink placeholder:text-slate-400 shadow-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 disabled:bg-slate-50 disabled:text-slate-500';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }>(
  function Input({ className, invalid, ...rest }, ref) {
    return <input ref={ref} className={cn(base, 'h-9', invalid && 'border-red-400 focus:border-red-500 focus:ring-red-500/20', className)} aria-invalid={invalid || undefined} {...rest} />;
  },
);

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }>(
  function Textarea({ className, invalid, rows = 3, ...rest }, ref) {
    return <textarea ref={ref} rows={rows} className={cn(base, 'py-2', invalid && 'border-red-400', className)} aria-invalid={invalid || undefined} {...rest} />;
  },
);

export interface Option {
  value: string;
  label: string;
  disabled?: boolean;
}

export const Select = forwardRef<
  HTMLSelectElement,
  SelectHTMLAttributes<HTMLSelectElement> & { options: Option[]; placeholder?: string; invalid?: boolean }
>(function Select({ options, placeholder, className, invalid, ...rest }, ref) {
  return (
    <select ref={ref} className={cn(base, 'h-9 pr-8', invalid && 'border-red-400', className)} aria-invalid={invalid || undefined} {...rest}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value} disabled={o.disabled}>
          {o.label}
        </option>
      ))}
    </select>
  );
});

export const Checkbox = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { label?: ReactNode }>(
  function Checkbox({ label, className, id, ...rest }, ref) {
    const auto = useId();
    const cid = id ?? auto;
    return (
      <label htmlFor={cid} className={cn('inline-flex cursor-pointer items-center gap-2 text-sm text-ink-soft', className)}>
        <input ref={ref} id={cid} type="checkbox" className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500" {...rest} />
        {label}
      </label>
    );
  },
);

/** Label + control + help/error. Pass the control as children. */
const LINKABLE = new Set<unknown>([Input, Textarea, Select, 'input', 'select', 'textarea']);

export function Field({
  label,
  required,
  error,
  hint,
  children,
  className,
  htmlFor,
}: {
  label?: ReactNode;
  required?: boolean;
  error?: string;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
  htmlFor?: string;
}) {
  // Link the label to a single Input / Select / Textarea child automatically (screen readers, getByLabel).
  const autoId = useId();
  let control = children;
  let forId = htmlFor;
  if (!forId && isValidElement<{ id?: string }>(children) && LINKABLE.has(children.type)) {
    forId = children.props.id ?? autoId;
    if (!children.props.id) control = cloneElement(children, { id: forId });
  }
  return (
    <div className={cn('space-y-1.5', className)}>
      {label && (
        <label htmlFor={forId} className="block text-xs font-medium text-ink-soft">
          {label}
          {required && <span className="ml-0.5 text-red-500">*</span>}
        </label>
      )}
      {control}
      {error ? <p className="text-xs text-red-600" role="alert">{error}</p> : hint ? <p className="text-xs text-ink-muted">{hint}</p> : null}
    </div>
  );
}

export function FormGrid({ children, cols = 2, className }: { children: ReactNode; cols?: 1 | 2 | 3 | 4; className?: string }) {
  const c = { 1: 'sm:grid-cols-1', 2: 'sm:grid-cols-2', 3: 'sm:grid-cols-2 lg:grid-cols-3', 4: 'sm:grid-cols-2 lg:grid-cols-4' }[cols];
  return <div className={cn('grid grid-cols-1 gap-4', c, className)}>{children}</div>;
}
