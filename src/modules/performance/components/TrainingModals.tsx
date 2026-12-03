import { useState } from 'react';
import { Alert, Button, Checkbox, Field, FileUpload, FormGrid, Input, Modal, Select, Textarea } from '@/components/ui';
import { useDepartments, toOptions } from '@/api/lookups';
import { dayjs } from '@/lib/utils';
import { useAssignTraining, useCompleteTraining, useCreateTraining, usePeople, useTrainings } from '../api';
import type { TrainingRecord, TrainingType } from '../types';
import { TRAINING_TYPE_LABEL } from './shared';

export function CompleteTrainingModal({ record, onClose }: { record: TrainingRecord; onClose: () => void }) {
  const [date, setDate] = useState(dayjs().format('YYYY-MM-DD'));
  const [file, setFile] = useState<File | null>(null);
  const m = useCompleteTraining(onClose);
  const future = date > dayjs().format('YYYY-MM-DD');
  return (
    <Modal
      open
      onClose={onClose}
      title={record.completed_at ? 'Record renewal' : 'Record completion'}
      description={`${record.training_name}${record.employee ? ` · ${record.employee.name}` : ''}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!file || !date || future} loading={m.isPending} onClick={() => file && m.mutate({ id: record.id, completed_at: date, evidence_name: file.name, file })}>
            Submit for verification
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Completion date" required error={future ? 'Cannot be in the future' : undefined}>
          <Input type="date" value={date} max={dayjs().format('YYYY-MM-DD')} onChange={(e) => setDate(e.target.value)} invalid={future} />
        </Field>
        <Field label="Certificate (evidence)" required>
          <FileUpload value={file} onChange={setFile} />
        </Field>
        <p className="text-xs text-ink-muted">Expiry is computed from the catalogue validity. HR verifies the certificate before the record counts as valid for rostering.</p>
      </div>
    </Modal>
  );
}

export function AssignTrainingModal({ onClose, defaultTrainingId }: { onClose: () => void; defaultTrainingId?: string }) {
  const trainings = useTrainings();
  const depts = useDepartments();
  const [trainingId, setTrainingId] = useState(defaultTrainingId ?? '');
  const [dept, setDept] = useState('');
  const people = usePeople({ department_id: dept });
  const [sel, setSel] = useState<string[]>([]);
  const [due, setDue] = useState(dayjs().add(30, 'day').format('YYYY-MM-DD'));
  const m = useAssignTraining(onClose);
  const t = trainings.data?.find((x) => x.id === trainingId);
  const eligible = (people.data ?? []).filter((p) => !t || !t.mandatory_for_roles.length || t.mandatory_for_roles.includes('all') || t.mandatory_for_roles.includes(p.cadre ?? ''));
  const toggle = (id: string) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="Assign training"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!trainingId || !sel.length || !due} loading={m.isPending} onClick={() => m.mutate({ training_id: trainingId, employee_ids: sel, due_date: due })}>
            Assign to {sel.length || ''} employee(s)
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FormGrid cols={3}>
          <Field label="Training" required>
            <Select value={trainingId} onChange={(e) => setTrainingId(e.target.value)} placeholder="Choose" options={(trainings.data ?? []).map((x) => ({ value: x.id, label: x.name }))} />
          </Field>
          <Field label="Department">
            <Select value={dept} onChange={(e) => { setDept(e.target.value); setSel([]); }} placeholder="All in my scope" options={toOptions(depts.data)} />
          </Field>
          <Field label="Due date" required>
            <Input type="date" value={due} min={dayjs().format('YYYY-MM-DD')} onChange={(e) => setDue(e.target.value)} />
          </Field>
        </FormGrid>
        {t && t.mandatory_for_roles.length > 0 && <Alert>Showing staff in roles this training is mandatory for: {t.mandatory_for_roles.join(', ')}.</Alert>}
        <div className="flex items-center justify-between text-xs text-ink-muted">
          <span>{eligible.length} eligible</span>
          <button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => setSel(sel.length === eligible.length ? [] : eligible.map((p) => p.id))}>
            {sel.length === eligible.length && eligible.length ? 'Clear all' : 'Select all'}
          </button>
        </div>
        <div className="max-h-64 space-y-1 overflow-y-auto rounded-lg border border-slate-200 p-2">
          {people.isLoading ? (
            <p className="p-2 text-sm text-ink-muted">Loading…</p>
          ) : eligible.length === 0 ? (
            <p className="p-2 text-sm text-ink-muted">No eligible staff in your scope.</p>
          ) : (
            eligible.map((p) => <Checkbox key={p.id} className="flex w-full rounded px-2 py-1 hover:bg-slate-50" checked={sel.includes(p.id)} onChange={() => toggle(p.id)} label={`${p.name} · ${p.designation ?? ''} · ${p.department ?? ''}`} />)
          )}
        </div>
      </div>
    </Modal>
  );
}

const ROLE_CHOICES = ['doctor', 'nurse', 'technician', 'admin', 'support', 'all'];

export function NewTrainingModal({ onClose }: { onClose: () => void }) {
  const [f, setF] = useState({ code: '', name: '', type: 'clinical_mandatory' as TrainingType, provider: '', validity: '24', description: '' });
  const [roles, setRoles] = useState<string[]>(['doctor', 'nurse']);
  const m = useCreateTraining(onClose);
  const valid = f.code.trim() && f.name.trim().length >= 3 && (!f.validity || Number(f.validity) > 0);
  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="Add training to catalogue"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!valid}
            loading={m.isPending}
            onClick={() => m.mutate({ code: f.code, name: f.name, type: f.type, provider: f.provider, validity_months: f.validity ? Number(f.validity) : null, mandatory_for_roles: roles, description: f.description })}
          >
            Add training
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FormGrid cols={2}>
          <Field label="Code" required>
            <Input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="PALS" />
          </Field>
          <Field label="Name" required>
            <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </Field>
          <Field label="Type" required>
            <Select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as TrainingType })} options={Object.entries(TRAINING_TYPE_LABEL).map(([value, label]) => ({ value, label }))} />
          </Field>
          <Field label="Validity (months)" hint="Blank = does not expire">
            <Input type="number" min={1} value={f.validity} onChange={(e) => setF({ ...f, validity: e.target.value })} />
          </Field>
          <Field label="Provider">
            <Input value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value })} />
          </Field>
        </FormGrid>
        <Field label="Mandatory for roles">
          <div className="flex flex-wrap gap-3">
            {ROLE_CHOICES.map((r) => (
              <Checkbox key={r} label={r} checked={roles.includes(r)} onChange={() => setRoles((s) => (s.includes(r) ? s.filter((x) => x !== r) : [...s, r]))} />
            ))}
          </div>
        </Field>
        <Field label="Description">
          <Textarea rows={2} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
        </Field>
      </div>
    </Modal>
  );
}
