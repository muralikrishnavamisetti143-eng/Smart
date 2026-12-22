import { useEffect, useState } from 'react';
import { Alert, Button, Card, ErrorState, Field, FormGrid, Input, Skeleton } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { apiErrorMessage } from '@/lib/http';
import { SettingsToolbar, Switch } from './parts';
import { useAdminSettings, useSaveAdminSettings, type EmployeeCodeSetting } from './settingsApi';

const TOKENS: { token: string; meaning: string; sample: string }[] = [
  { token: '{FACILITY}', meaning: 'Work location code', sample: 'KMH' },
  { token: '{YEAR}', meaning: 'Year of joining', sample: String(new Date().getFullYear()) },
  { token: '{DEPT}', meaning: 'Department code', sample: 'ICU' },
  { token: '{TYPE}', meaning: 'Employee type (3 letters)', sample: 'PER' },
  { token: '{SEQ}', meaning: 'Running number', sample: '' },
];

const DEFAULT: EmployeeCodeSetting = { pattern: '{FACILITY}-{SEQ}', padding: 4, next_seq: 1, auto: true };

function preview(c: EmployeeCodeSetting) {
  const seq = String(Math.max(1, c.next_seq || 1)).padStart(Math.max(1, Math.min(c.padding || 4, 10)), '0');
  let out = c.pattern;
  TOKENS.forEach((t) => (out = out.split(t.token).join(t.token === '{SEQ}' ? seq : t.sample)));
  return c.pattern.includes('{SEQ}') ? out : out + seq;
}

/** Company Settings → Employee → Emp ID auto generation. */
export default function EmpIdPage() {
  const { can } = usePermissions();
  const manage = can('admin.settings.manage');
  const settings = useAdminSettings();
  const save = useSaveAdminSettings('Employee ID settings saved');
  const [info, setInfo] = useState(false);
  const [draft, setDraft] = useState<EmployeeCodeSetting | null>(null);
  const saved = settings.data?.employee_code;

  useEffect(() => {
    if (settings.data) setDraft({ ...DEFAULT, ...(settings.data.employee_code ?? {}) });
  }, [settings.data]);

  if (settings.error) return <ErrorState message={apiErrorMessage(settings.error)} onRetry={() => settings.refetch()} />;
  if (!draft) return <Skeleton className="h-64 w-full" />;

  const auto = draft.auto !== false;
  const minSeq = saved?.next_seq ?? 1;
  const seqErr = draft.next_seq < 1 ? 'Must be 1 or more' : saved && draft.next_seq < minSeq ? `Cannot go below ${minSeq}: lower numbers may already be given` : undefined;
  const patternErr = !draft.pattern.trim() ? 'Required' : /\{(?!FACILITY\}|SEQ\}|YEAR\}|DEPT\}|TYPE\})[^}]*\}/.test(draft.pattern) ? 'Unknown token. Use the ones listed below.' : undefined;
  const padErr = draft.padding < 1 || draft.padding > 10 ? 'Between 1 and 10' : undefined;
  const dirty = JSON.stringify({ ...DEFAULT, ...(saved ?? {}) }) !== JSON.stringify(draft);
  const insert = (t: string) => setDraft({ ...draft, pattern: draft.pattern + (draft.pattern && !/[-/_]$/.test(draft.pattern) ? '-' : '') + t });

  return (
    <div>
      <SettingsToolbar
        title="Emp ID auto generation"
        info={
          <>
            Every employee gets an ID made from this pattern when the employee is activated (not while still a draft). The running number moves forward by itself after each
            ID, and an ID is never given twice. Changing the pattern only affects employees activated from now on.
          </>
        }
        infoOpen={info}
        onInfo={() => setInfo(!info)}
      />
      <Card>
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div>
            <p className="text-sm font-medium text-ink">Generate employee IDs automatically</p>
            <p className="text-xs text-ink-muted">When this is off, the standard numbering of the system is used instead of your pattern.</p>
          </div>
          <Switch on={auto} label="Generate employee IDs automatically" disabled={!manage} onChange={() => setDraft({ ...draft, auto: !auto })} />
        </div>
        <FormGrid cols={3}>
          <Field label="Pattern" required error={patternErr} className="sm:col-span-2 lg:col-span-1">
            <Input value={draft.pattern} onChange={(e) => setDraft({ ...draft, pattern: e.target.value.toUpperCase() })} disabled={!manage} className="w-full font-mono" maxLength={60} />
          </Field>
          <Field label="Digits in the running number" error={padErr} hint="4 gives 0007">
            <Input type="number" min={1} max={10} value={draft.padding} onChange={(e) => setDraft({ ...draft, padding: Number(e.target.value) })} disabled={!manage} className="w-full" />
          </Field>
          <Field label="Next number" error={seqErr} hint="Moves forward automatically">
            <Input type="number" min={minSeq} value={draft.next_seq} onChange={(e) => setDraft({ ...draft, next_seq: Number(e.target.value) })} disabled={!manage} className="w-full" />
          </Field>
        </FormGrid>
        <div className="mt-4">
          <p className="mb-1.5 text-xs font-medium text-ink-soft">Tokens (click to add)</p>
          <div className="flex flex-wrap gap-2">
            {TOKENS.map((t) => (
              <button
                key={t.token}
                type="button"
                disabled={!manage}
                onClick={() => insert(t.token)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-left text-xs hover:border-brand-300 disabled:opacity-60"
              >
                <span className="font-mono font-semibold text-brand-700">{t.token}</span>
                <span className="ml-1.5 text-ink-muted">{t.meaning}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="mt-5 rounded-lg border border-brand-200 bg-brand-50 p-4">
          <p className="text-xs font-medium text-ink-soft">Next employee ID will look like</p>
          <p className="mt-1 break-all font-mono text-xl font-semibold text-brand-700">{patternErr ? '—' : preview(draft)}</p>
          <p className="mt-1 text-xs text-ink-muted">Sample values: work location KMH, department ICU, type PER (permanent).</p>
        </div>
        {save.error && (
          <Alert tone="red" className="mt-4">
            {apiErrorMessage(save.error)}
          </Alert>
        )}
        {manage && (
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="outline" disabled={!dirty} onClick={() => setDraft({ ...DEFAULT, ...(saved ?? {}) })}>
              Reset
            </Button>
            <Button loading={save.isPending} disabled={!dirty || !!seqErr || !!patternErr || !!padErr} onClick={() => save.mutate({ employee_code: { ...draft, pattern: draft.pattern.trim() } })}>
              Save
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}
