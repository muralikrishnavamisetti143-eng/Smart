import { useQuery } from '@tanstack/react-query';
import { http } from '@/lib/http';
import { env } from '@/config/env';
import { EMPLOYMENT_TYPE_LABEL } from './types';

export interface EmploymentTypeOption {
  value: string;
  label: string;
}

const BUILT_IN: EmploymentTypeOption[] = Object.entries(EMPLOYMENT_TYPE_LABEL).map(([value, label]) => ({ value, label }));

/** Employment types usable now: built-in ones plus the company's own (Company Settings → Employee → Types). */
export function useEmploymentTypeOptions() {
  const q = useQuery({
    queryKey: ['settings', 'employment-types'],
    enabled: !env.useMockApi,
    staleTime: 5 * 60_000,
    queryFn: async () => (await http.get<{ code: string; label: string }[]>('/settings/employment-types')).data,
  });
  const options: EmploymentTypeOption[] = q.data
    ? q.data.map((t) => ({ value: t.code, label: (EMPLOYMENT_TYPE_LABEL as Record<string, string>)[t.code] ?? t.label }))
    : BUILT_IN;
  const labelOf = (code: string) => options.find((o) => o.value === code.toLowerCase())?.label ?? (EMPLOYMENT_TYPE_LABEL as Record<string, string>)[code] ?? code;
  return { options, labelOf };
}
