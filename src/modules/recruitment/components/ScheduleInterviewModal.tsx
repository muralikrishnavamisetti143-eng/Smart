import { useState } from 'react';
import { Alert, Button, Checkbox, Field, FormGrid, Input, Modal, SearchInput, Select, Skeleton } from '@/components/ui';
import { useEmployeeOptions } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { dayjs } from '@/lib/utils';
import { useScheduleInterview } from '../api';
import { INTERVIEW_ROUNDS, type Application, type InterviewMode } from '../types';
import { fieldErrors } from './shared';

export function ScheduleInterviewModal({ open, onClose, application }: { open: boolean; onClose: () => void; application: Application }) {
  const [round, setRound] = useState<string>(INTERVIEW_ROUNDS[1]);
  const [interviewers, setInterviewers] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [when, setWhen] = useState(dayjs().add(2, 'day').hour(10).minute(0).format('YYYY-MM-DDTHH:mm'));
  const [duration, setDuration] = useState('45');
  const [mode, setMode] = useState<InterviewMode>('in_person');
  const [location, setLocation] = useState('');
  const [link, setLink] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const emps = useEmployeeOptions({ q: search || undefined, status: 'active' });
  const schedule = useScheduleInterview();

  const toggle = (id: string) => setInterviewers((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  const submit = async () => {
    const fe: Record<string, string> = {};
    if (!interviewers.length) fe.interviewer_ids = 'Pick at least one interviewer';
    if (!when) fe.scheduled_at = 'Date & time are required';
    else if (dayjs(when).isBefore(dayjs())) fe.scheduled_at = 'Slot must be in the future';
    if (mode === 'online' && !/^https?:\/\//.test(link)) fe.meeting_link = 'Enter a valid meeting link (https://…)';
    if (mode === 'in_person' && !location.trim()) fe.location = 'Location is required';
    setErrors(fe);
    setFormError(null);
    if (Object.keys(fe).length) return;
    try {
      await schedule.mutateAsync({
        application_id: application.id,
        data: {
          round,
          interviewer_ids: interviewers,
          // datetime-local is in the user's local (org) time; send UTC ISO.
          scheduled_at: dayjs(when).toISOString(),
          duration_min: Number(duration),
          mode,
          location: mode === 'in_person' ? location : undefined,
          meeting_link: mode === 'online' ? link : undefined,
        },
      });
      onClose();
    } catch (e) {
      setErrors(fieldErrors(e));
      setFormError(apiErrorMessage(e));
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={`Schedule interview — ${application.candidate.name}`}
      description={application.job_title}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={schedule.isPending}>
            Schedule &amp; send invites
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {formError && <Alert tone="red">{formError}</Alert>}
        <FormGrid>
          <Field label="Round" required>
            <Select value={round} onChange={(e) => setRound(e.target.value)} options={INTERVIEW_ROUNDS.map((r) => ({ value: r, label: r }))} />
          </Field>
          <Field label="Date & time" required error={errors.scheduled_at}>
            <Input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} invalid={!!errors.scheduled_at} />
          </Field>
          <Field label="Duration">
            <Select value={duration} onChange={(e) => setDuration(e.target.value)} options={['30', '45', '60', '90'].map((d) => ({ value: d, label: `${d} minutes` }))} />
          </Field>
          <Field label="Mode" required>
            <Select
              value={mode}
              onChange={(e) => setMode(e.target.value as InterviewMode)}
              options={[
                { value: 'in_person', label: 'In person' },
                { value: 'online', label: 'Online (video)' },
              ]}
            />
          </Field>
        </FormGrid>
        {mode === 'online' ? (
          <Field label="Meeting link" required error={errors.meeting_link}>
            <Input value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://meet.example/…" invalid={!!errors.meeting_link} />
          </Field>
        ) : (
          <Field label="Location" required error={errors.location}>
            <Input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="e.g. ICU seminar room, 3rd floor" invalid={!!errors.location} />
          </Field>
        )}
        <Field label={`Interview panel (${interviewers.length} selected)`} required error={errors.interviewer_ids}>
          <SearchInput value={search} onChange={setSearch} placeholder="Search employees…" />
          <div className="mt-2 max-h-48 space-y-1 overflow-y-auto rounded-lg border border-slate-200 p-2">
            {emps.isLoading ? (
              <Skeleton className="h-24" />
            ) : emps.isError ? (
              <p className="text-xs text-red-600">Couldn't load employees.</p>
            ) : !emps.data?.length ? (
              <p className="text-xs text-ink-muted">No employees found.</p>
            ) : (
              emps.data.map((e) => (
                <Checkbox key={e.id} checked={interviewers.includes(e.id)} onChange={() => toggle(e.id)} label={`${e.name} · ${e.designation ?? ''} · ${e.department ?? ''}`} className="flex w-full py-0.5" />
              ))
            )}
          </div>
        </Field>
        <p className="text-xs text-ink-muted">Interviewers see only this candidate's evaluation fields and their own feedback. The candidate is notified by email.</p>
      </div>
    </Modal>
  );
}
