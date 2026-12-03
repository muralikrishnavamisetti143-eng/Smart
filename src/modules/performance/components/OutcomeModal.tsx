import { useState } from 'react';
import { Alert, Button, Field, FormGrid, Input, Modal, Select, Textarea } from '@/components/ui';
import { useDesignations, useGrades, toOptions } from '@/api/lookups';
import { dayjs } from '@/lib/utils';
import { useCreateOutcome, type OutcomeInput } from '../api';
import type { AppraisalDetail, OutcomeType } from '../types';

export function OutcomeModal({ appraisal, onClose }: { appraisal: AppraisalDetail; onClose: () => void }) {
  const scale = appraisal.cycle.rating_scale;
  const r = appraisal.final_rating ?? null;
  const band = r === null ? '—' : scale.labels[Math.min(scale.max, Math.max(scale.min, Math.round(r))) - scale.min];
  const suggested: OutcomeType = r === null ? 'none' : r < 3 ? 'pip' : 'increment';
  const [type, setType] = useState<OutcomeType>(suggested);
  const [basis, setBasis] = useState(r === null ? '' : `Rating band '${band}' (${r.toFixed(1)}) → increment basis per policy matrix`);
  const [effective, setEffective] = useState(dayjs().add(1, 'year').startOf('year').month(3).format('YYYY-MM-DD'));
  const [notes, setNotes] = useState('');
  const [desig, setDesig] = useState('');
  const [grade, setGrade] = useState('');
  const [obj, setObj] = useState('');
  const [support, setSupport] = useState('');
  const [review, setReview] = useState(dayjs().add(90, 'day').format('YYYY-MM-DD'));
  const designations = useDesignations();
  const grades = useGrades();
  const m = useCreateOutcome(appraisal.id, onClose);

  const invalid =
    !effective ||
    (type !== 'none' && basis.trim().length < 3) ||
    (type === 'promotion' && !desig) ||
    (type === 'pip' && (obj.trim().length < 5 || !review));

  const submit = () => {
    const body: OutcomeInput = { type, basis: type === 'none' ? 'No change' : basis, effective_date: effective, notes };
    if (type === 'promotion') {
      body.proposed_designation = designations.data?.find((d) => d.id === desig)?.name ?? desig;
      body.proposed_grade = grades.data?.find((g) => g.id === grade)?.code;
      body.designation_id = desig;
      body.grade_id = grade || undefined;
    }
    if (type === 'pip') body.pip = { objectives: obj, support, review_date: review };
    m.mutate(body);
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="Produce outcome"
      description={`${appraisal.employee?.name} · final rating ${r?.toFixed(1) ?? '—'} (${band})`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={m.isPending} disabled={invalid}>
            Record outcome
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Alert tone="blue">
          Outcomes carry the <strong>basis</strong> only. Payroll computes any pay change; Core HR applies designation/grade changes from the effective date.
        </Alert>
        <FormGrid cols={2}>
          <Field label="Outcome" required>
            <Select
              value={type}
              onChange={(e) => setType(e.target.value as OutcomeType)}
              options={[
                { value: 'increment', label: 'Increment recommendation → Payroll' },
                { value: 'promotion', label: 'Promotion → Core HR' },
                { value: 'pip', label: 'Performance improvement plan (PIP)' },
                { value: 'none', label: 'No change' },
              ]}
            />
          </Field>
          <Field label="Effective date" required>
            <Input type="date" value={effective} onChange={(e) => setEffective(e.target.value)} />
          </Field>
        </FormGrid>
        {type !== 'none' && (
          <Field label="Basis" required hint="Rating band / policy reference — no amounts">
            <Input value={basis} onChange={(e) => setBasis(e.target.value)} />
          </Field>
        )}
        {type === 'promotion' && (
          <FormGrid cols={2}>
            <Field label="Proposed designation" required>
              <Select value={desig} onChange={(e) => setDesig(e.target.value)} placeholder="Choose" options={toOptions(designations.data)} />
            </Field>
            <Field label="Proposed grade">
              <Select value={grade} onChange={(e) => setGrade(e.target.value)} placeholder="Choose" options={toOptions(grades.data, true)} />
            </Field>
          </FormGrid>
        )}
        {type === 'pip' && (
          <>
            <Field label="Objectives" required>
              <Textarea value={obj} onChange={(e) => setObj(e.target.value)} placeholder="Specific, measurable improvement objectives" />
            </Field>
            <FormGrid cols={2}>
              <Field label="Support provided">
                <Input value={support} onChange={(e) => setSupport(e.target.value)} placeholder="Buddy, training, weekly 1:1" />
              </Field>
              <Field label="Review date" required>
                <Input type="date" value={review} onChange={(e) => setReview(e.target.value)} />
              </Field>
            </FormGrid>
          </>
        )}
        <Field label="Notes">
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
        </Field>
      </div>
    </Modal>
  );
}
