import { useEffect, useState } from 'react';
import { Input, Select } from '@/components/ui';
import { employeeOptions, useEmployeeOptions } from '@/api/lookups';

/** Search-as-you-type employee picker backed by GET /employees/options (Core HR). */
export function EmployeePicker({
  value,
  onChange,
  placeholder = '— Select employee —',
  filter,
  invalid,
  id,
}: {
  value: string | null | undefined;
  onChange: (id: string | null, name?: string) => void;
  placeholder?: string;
  filter?: { department_id?: string; facility_id?: string };
  invalid?: boolean;
  id?: string;
}) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 250);
    return () => clearTimeout(t);
  }, [q]);
  const { data, isLoading, isError } = useEmployeeOptions({ q: debounced || undefined, ...filter });
  const all = useEmployeeOptions({});
  const selected = all.data?.find((e) => e.id === value) ?? data?.find((e) => e.id === value);
  const opts = employeeOptions(data);
  if (selected && !opts.some((o) => o.value === selected.id)) opts.unshift({ value: selected.id, label: `${selected.name} · ${selected.employee_code}` });

  return (
    <div className="flex gap-2">
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search…" className="w-32 shrink-0" aria-label="Search employees" />
      <Select
        id={id}
        value={value ?? ''}
        invalid={invalid}
        onChange={(e) => {
          const v = e.target.value || null;
          const emp = [...(data ?? []), ...(all.data ?? [])].find((x) => x.id === v);
          onChange(v, emp?.name);
        }}
        placeholder={isLoading ? 'Loading…' : isError ? 'Could not load employees' : placeholder}
        options={opts}
      />
    </div>
  );
}

/** id → name map for displaying employee references held as ids. */
export function useEmployeeNames() {
  const { data } = useEmployeeOptions({});
  return new Map((data ?? []).map((e) => [e.id, e.name]));
}
