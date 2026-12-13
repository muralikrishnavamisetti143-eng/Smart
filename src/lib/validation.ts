/**
 * One wording for validation messages, whether a rule is checked in the browser (zod) or by the API (pydantic).
 */
import { z } from 'zod';

const chars = (n: unknown) => `${n} character${Number(n) === 1 ? '' : 's'}`;

z.setErrorMap((issue, ctx) => {
  if (issue.code === 'too_small' && issue.type === 'string') return { message: issue.minimum === 1 ? 'Required' : `Enter at least ${chars(issue.minimum)}` };
  if (issue.code === 'too_big' && issue.type === 'string') return { message: `Use at most ${chars(issue.maximum)}` };
  if (issue.code === 'too_small' && issue.type === 'number') return { message: `Must be ${issue.inclusive ? 'at least' : 'more than'} ${issue.minimum}` };
  if (issue.code === 'too_big' && issue.type === 'number') return { message: `Must be ${issue.inclusive ? 'at most' : 'less than'} ${issue.maximum}` };
  if (issue.code === 'too_small' && issue.type === 'array') return { message: `Choose at least ${issue.minimum}` };
  if (issue.code === 'invalid_type') {
    if (issue.received === 'undefined' || issue.received === 'null') return { message: 'Required' };
    if (issue.expected === 'number') return { message: 'Enter a number' };
  }
  if (issue.code === 'invalid_enum_value') return { message: 'Choose one of the options' };
  return { message: ctx.defaultError };
});

interface ApiIssue {
  loc?: (string | number)[];
  msg?: string;
  type?: string;
}

function friendly({ msg = 'Not valid', type = '' }: ApiIssue): string {
  const n = msg.match(/-?\d+(\.\d+)?/)?.[0];
  if (type === 'missing' || type.endsWith('_type') || (type === 'string_too_short' && n === '1')) return 'Required';
  if (type === 'string_too_short') return `Enter at least ${chars(n)}`;
  if (type === 'string_too_long') return `Use at most ${chars(n)}`;
  if (type === 'string_pattern_mismatch') return 'This format is not allowed';
  if (type === 'greater_than_equal') return `Must be at least ${n}`;
  if (type === 'less_than_equal') return `Must be at most ${n}`;
  if (type === 'greater_than') return `Must be more than ${n}`;
  if (type === 'less_than') return `Must be less than ${n}`;
  if (/^(date|datetime|time)_/.test(type)) return 'Enter a valid date or time';
  if (/(int|float|decimal)_parsing/.test(type)) return 'Enter a number';
  if (type === 'too_short') return 'Choose at least one';
  if (type === 'enum' || type === 'literal_error') return 'Choose one of the options';
  return msg.replace(/^Value error, /, '');
}

const label = (key: string) => {
  const s = key.replace(/_id$/, '').replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** FastAPI's list of problems → messages per field and one sentence that names the fields. */
export function readApiIssues(details: unknown): { fields: Record<string, string>; message: string } | null {
  if (!Array.isArray(details) || !details.length) return null;
  const fields: Record<string, string> = {};
  for (const d of details as ApiIssue[]) {
    const key = [...(d.loc ?? [])].reverse().find((x) => typeof x === 'string' && x !== 'body' && x !== 'query') as string | undefined;
    if (key && !fields[key]) fields[key] = friendly(d);
  }
  const named = Object.entries(fields).map(([k, v]) => `${label(k)}: ${v.charAt(0).toLowerCase()}${v.slice(1)}`);
  return { fields, message: named.length ? `Please check ${named.slice(0, 3).join('; ')}${named.length > 3 ? ` and ${named.length - 3} more` : ''}.` : friendly(details[0] as ApiIssue) };
}
