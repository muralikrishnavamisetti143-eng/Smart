import { useEffect, useState } from 'react';
import { ArrowRight, Loader2, Minus, Plus, Wand2 } from 'lucide-react';
import { Alert, Badge, Button, Checkbox, Field, Modal, Select, Tabs } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { dayjs } from '@/lib/utils';
import { discardProposal, useCommitProposal, useGenerate, usePatterns } from '../api';
import type { GenerateProposal, Shift } from '../types';
import { ShiftChip } from './ShiftBits';

/** Rotation / assisted auto-schedule: generate a proposal → review diff + unmet constraints → commit. */
export function GenerateModal({
  open,
  onClose,
  rosterId,
  departmentId,
  shifts,
  onCommitted,
}: {
  open: boolean;
  onClose: () => void;
  rosterId: string;
  departmentId: string;
  shifts: Shift[];
  onCommitted: () => void;
}) {
  const [mode, setMode] = useState<'auto' | 'rotation'>('auto');
  const [patternId, setPatternId] = useState('');
  const [keep, setKeep] = useState(true);
  const [proposal, setProposal] = useState<GenerateProposal | null>(null);
  const [tab, setTab] = useState('added');
  const [err, setErr] = useState<string | null>(null);
  const patterns = usePatterns(departmentId);
  const gen = useGenerate(rosterId);
  const commit = useCommitProposal(rosterId);
  const byCode = (c: string) => shifts.find((s) => s.code === c);

  useEffect(() => {
    if (open) {
      setProposal(null);
      setErr(null);
      setTab('added');
    }
  }, [open]);

  const close = () => {
    if (proposal && proposal.status === 'completed') void discardProposal(rosterId, proposal.id).catch(() => undefined);
    onClose();
  };

  const run = () => {
    setErr(null);
    gen.mutate({ mode, pattern_id: mode === 'rotation' ? patternId : undefined, keep_existing: keep }, { onSuccess: (p) => setProposal(p), onError: (e) => setErr(apiErrorMessage(e)) });
  };

  const apply = () =>
    proposal &&
    commit.mutate(proposal.id, {
      onSuccess: () => {
        onCommitted();
        onClose();
      },
      onError: (e) => setErr(apiErrorMessage(e)),
    });

  const d = proposal?.diff;
  const total = d ? d.added.length + d.removed.length + d.changed.length : 0;

  return (
    <Modal
      open={open}
      onClose={close}
      size="xl"
      title="Rotation & auto-schedule"
      description="Generates a proposal for this draft — nothing changes until you review the diff and apply it."
      footer={
        proposal ? (
          <>
            <Button variant="outline" onClick={() => setProposal(null)}>
              Back to options
            </Button>
            <Button onClick={apply} loading={commit.isPending} disabled={total === 0}>
              Apply {total} change{total === 1 ? '' : 's'}
            </Button>
          </>
        ) : (
          <>
            <Button variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button icon={<Wand2 className="h-4 w-4" />} onClick={run} loading={gen.isPending} disabled={mode === 'rotation' && !patternId}>
              Generate proposal
            </Button>
          </>
        )
      }
    >
      {err && (
        <Alert tone="red" className="mb-3">
          {err}
        </Alert>
      )}
      {!proposal && !gen.isPending && (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            {(
              [
                ['auto', 'Assisted auto-schedule', 'Fills every shift up to its coverage minimum and skill mix, balancing nights and hours, respecting leave, rest, consecutive-night and hour caps.'],
                ['rotation', 'Apply rotation pattern', 'Rotates staff through a fixed cycle (e.g. 2 mornings → 2 evenings → 2 nights → 2 off), staggered so each day is covered.'],
              ] as const
            ).map(([k, t, desc]) => (
              <label key={k} className={`cursor-pointer rounded-xl border p-4 ${mode === k ? 'border-brand-500 bg-brand-50/50 ring-2 ring-brand-500/20' : 'border-slate-200 hover:border-slate-300'}`}>
                <input type="radio" name="mode" className="sr-only" checked={mode === k} onChange={() => setMode(k)} />
                <p className="text-sm font-semibold text-ink">{t}</p>
                <p className="mt-1 text-xs text-ink-muted">{desc}</p>
              </label>
            ))}
          </div>
          {mode === 'rotation' && (
            <Field label="Rotation pattern" required hint={patterns.data && !patterns.data.length ? 'No pattern is scoped to this department — add one under Shifts & Rules.' : undefined}>
              <Select value={patternId} onChange={(e) => setPatternId(e.target.value)} options={(patterns.data ?? []).map((p) => ({ value: p.id, label: `${p.name} · ${p.cycle_length}-day cycle` }))} placeholder={patterns.isLoading ? 'Loading…' : 'Select pattern'} />
            </Field>
          )}
          {mode === 'rotation' && patternId && (
            <div className="flex flex-wrap gap-1">
              {patterns.data
                ?.find((p) => p.id === patternId)
                ?.sequence.map((c, i) => (c === 'OFF' ? <Badge key={i}>OFF</Badge> : <ShiftChip key={i} shift={byCode(c)} code={c} compact />))}
            </div>
          )}
          <Checkbox checked={keep} onChange={(e) => setKeep(e.target.checked)} label="Keep shifts already assigned (only fill gaps)" />
        </div>
      )}
      {gen.isPending && (
        <div className="flex flex-col items-center justify-center py-12 text-center" role="status">
          <Loader2 className="mb-3 h-8 w-8 animate-spin text-brand-600" />
          <p className="text-sm font-medium text-ink">Generating proposal…</p>
          <p className="mt-1 text-xs text-ink-muted">Checking coverage rules, leave, rest gaps and hour caps for every staff member.</p>
        </div>
      )}
      {proposal && d && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Badge tone="green" icon={<Plus className="h-3 w-3" />}>
              {d.added.length} added
            </Badge>
            <Badge tone="blue" icon={<ArrowRight className="h-3 w-3" />}>
              {d.changed.length} changed
            </Badge>
            <Badge tone="red" icon={<Minus className="h-3 w-3" />}>
              {d.removed.length} removed
            </Badge>
            <Badge tone={proposal.unmet.length ? 'amber' : 'green'}>{proposal.unmet.length} unmet constraint(s)</Badge>
          </div>
          {proposal.unmet.length > 0 && (
            <Alert tone="amber" title="Best partial plan — some constraints could not be met">
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs">
                {proposal.unmet.slice(0, 12).map((u, i) => (
                  <li key={i}>
                    {dayjs(u.date).format('ddd DD MMM')} · {u.shift_code}: {u.message}
                  </li>
                ))}
                {proposal.unmet.length > 12 && <li>…and {proposal.unmet.length - 12} more</li>}
              </ul>
            </Alert>
          )}
          <Tabs
            value={tab}
            onChange={setTab}
            tabs={[
              { key: 'added', label: 'Added', count: d.added.length },
              { key: 'changed', label: 'Changed', count: d.changed.length },
              { key: 'removed', label: 'Removed', count: d.removed.length },
              { key: 'why', label: 'Why these choices' },
            ]}
          />
          <div className="max-h-72 overflow-y-auto rounded-lg border border-slate-200">
            {tab === 'why' ? (
              <ul className="divide-y divide-slate-100 text-xs text-ink-soft">
                {proposal.explanations.map((x, i) => (
                  <li key={i} className="px-3 py-2">
                    {x}
                  </li>
                ))}
              </ul>
            ) : (
              <table className="min-w-full text-sm">
                <thead className="sticky top-0 bg-slate-50 text-left text-xs uppercase text-ink-muted">
                  <tr>
                    <th className="px-3 py-2">Date</th>
                    <th className="px-3 py-2">Staff</th>
                    <th className="px-3 py-2">Shift</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {tab === 'added' &&
                    d.added.map((x, i) => (
                      <tr key={i}>
                        <td className="px-3 py-1.5">{dayjs(x.date).format('ddd DD MMM')}</td>
                        <td className="px-3 py-1.5">{x.employee_name}</td>
                        <td className="px-3 py-1.5">
                          <ShiftChip shift={byCode(x.shift_code)} code={x.shift_code} compact />
                        </td>
                      </tr>
                    ))}
                  {tab === 'removed' &&
                    d.removed.map((x, i) => (
                      <tr key={i}>
                        <td className="px-3 py-1.5">{dayjs(x.date).format('ddd DD MMM')}</td>
                        <td className="px-3 py-1.5">{x.employee_name}</td>
                        <td className="px-3 py-1.5 line-through opacity-70">
                          <ShiftChip shift={byCode(x.shift_code)} code={x.shift_code} compact />
                        </td>
                      </tr>
                    ))}
                  {tab === 'changed' &&
                    d.changed.map((x, i) => (
                      <tr key={i}>
                        <td className="px-3 py-1.5">{dayjs(x.date).format('ddd DD MMM')}</td>
                        <td className="px-3 py-1.5">{x.employee_name}</td>
                        <td className="flex items-center gap-1 px-3 py-1.5">
                          <ShiftChip shift={byCode(x.from)} code={x.from} compact />
                          <ArrowRight className="h-3 w-3" aria-label="to" />
                          <ShiftChip shift={byCode(x.to)} code={x.to} compact />
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            )}
            {tab !== 'why' && (tab === 'added' ? d.added : tab === 'removed' ? d.removed : d.changed).length === 0 && <p className="px-3 py-6 text-center text-sm text-ink-muted">No changes in this group.</p>}
          </div>
        </div>
      )}
    </Modal>
  );
}
