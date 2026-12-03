import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { GitBranch, Plus } from 'lucide-react';
import { Badge, Button, DataTable, EmptyState, Field, FilterBar, FormGrid, Input, Modal, PageHeader, SearchInput, Select, Textarea, type Column } from '@/components/ui';
import { apiErrorCode, apiErrorMessage } from '@/lib/http';
import { formatDateTime, titleCase } from '@/lib/utils';
import { fieldErrorsOf, K, useAdminMutation, useWorkflows, workflowApi } from '../api';
import { ActiveBadge, AdminCrumbs, VersionBadge } from '../components/common';
import { approverLabel } from '../lib/workflow';
import type { WorkflowDefinition } from '../types';

export const APPLIES_TO = ['leave_request', 'regularization', 'reimbursement', 'requisition', 'shift_swap', 'separation', 'travel', 'overtime', 'training_nomination', 'change_request', 'loan_request'].map((v) => ({ value: v, label: titleCase(v) }));

const schema = z.object({
  key: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/, 'Dotted lower-case, e.g. overtime.approval'),
  name: z.string().trim().min(3, 'Required'),
  applies_to: z.string().min(1, 'Required'),
  description: z.string().optional(),
  condition_field: z.string().trim().regex(/^[a-z_]*$/, 'snake_case').optional(),
  condition_label: z.string().optional(),
});
type Form = z.infer<typeof schema>;

export default function WorkflowsPage() {
  const nav = useNavigate();
  const { data, isLoading, error, refetch } = useWorkflows();
  const [q, setQ] = useState('');
  const [applies, setApplies] = useState('');
  const [creating, setCreating] = useState(false);
  const rows = (data ?? []).filter((w) => (!applies || w.applies_to === applies) && (!q || `${w.name} ${w.key}`.toLowerCase().includes(q.toLowerCase())));

  const columns: Column<WorkflowDefinition>[] = [
    {
      key: 'name',
      header: 'Workflow',
      cell: (w) => (
        <div>
          <p className="font-medium text-ink">{w.name}</p>
          <p className="font-mono text-xs text-ink-muted">{w.key}</p>
        </div>
      ),
    },
    { key: 'applies', header: 'Applies to', cell: (w) => titleCase(w.applies_to) },
    {
      key: 'steps',
      header: 'Route',
      cell: (w) => (
        <p className="max-w-xs truncate text-xs text-ink-soft" title={w.steps.map((s) => s.approvers.map(approverLabel).join(' + ')).join(' → ')}>
          {w.steps.map((s) => s.approvers.map(approverLabel).join(s.mode === 'all' ? ' + ' : ' / ')).join(' → ')}
        </p>
      ),
    },
    {
      key: 'version',
      header: 'Published',
      cell: (w) => (
        <div className="flex flex-wrap items-center gap-1">
          <VersionBadge version={w.published_version} />
          {w.has_unpublished_changes && w.published_version && <Badge tone="amber">Draft changes</Badge>}
        </div>
      ),
    },
    { key: 'inflight', header: 'In flight', align: 'right', cell: (w) => w.in_flight },
    { key: 'updated', header: 'Last change', cell: (w) => <span className="text-xs">{formatDateTime(w.updated_at)}</span> },
    { key: 'status', header: 'Status', cell: (w) => <ActiveBadge active={w.active} /> },
  ];

  return (
    <div>
      <PageHeader
        breadcrumbs={<AdminCrumbs items={[{ label: 'Workflows' }]} />}
        title="Workflow builder"
        subtitle="Approval chains used by every module. Publishing creates a new version; requests already in flight keep the version they started with."
        actions={
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)}>
            New workflow
          </Button>
        }
      />
      <FilterBar>
        <SearchInput value={q} onChange={setQ} placeholder="Search workflows" className="w-60" />
        <Select value={applies} onChange={(e) => setApplies(e.target.value)} placeholder="Applies to: all" options={APPLIES_TO} aria-label="Applies to" />
      </FilterBar>
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(w) => w.id}
        loading={isLoading}
        error={error ? apiErrorMessage(error) : null}
        onRetry={() => refetch()}
        onRowClick={(w) => nav(`/admin/workflows/${w.id}`)}
        empty={<EmptyState icon={GitBranch} title="No workflows" action={<Button onClick={() => setCreating(true)}>New workflow</Button>} />}
      />
      {creating && <CreateWorkflow onClose={() => setCreating(false)} onCreated={(w) => nav(`/admin/workflows/${w.id}`)} />}
    </div>
  );
}

function CreateWorkflow({ onClose, onCreated }: { onClose: () => void; onCreated: (w: WorkflowDefinition) => void }) {
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<Form>({ resolver: zodResolver(schema), defaultValues: { applies_to: 'overtime', condition_field: 'amount', condition_label: 'Amount (₹)' } });
  const create = useAdminMutation(
    (v: Form) =>
      workflowApi.create({
        key: v.key,
        name: v.name,
        applies_to: v.applies_to,
        description: v.description,
        condition_fields: v.condition_field ? [{ field: v.condition_field, label: v.condition_label || titleCase(v.condition_field) }] : [],
      }),
    {
      invalidate: [K.workflows],
      success: 'Workflow created as draft',
      quietCodes: ['DUPLICATE_CODE', 'validation_error'],
      onSuccess: (w) => onCreated(w),
      onError: (e) => {
        Object.entries(fieldErrorsOf(e)).forEach(([k, m]) => setError(k as keyof Form, { message: m }));
        if (apiErrorCode(e) === 'DUPLICATE_CODE') setError('key', { message: 'Key already exists' });
      },
    },
  );
  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="New workflow"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={create.isPending} onClick={handleSubmit((v) => create.mutate(v))}>
            Create & open builder
          </Button>
        </>
      }
    >
      <FormGrid>
        <Field label="Name" required error={errors.name?.message}>
          <Input {...register('name')} invalid={!!errors.name} placeholder="Overtime approval" />
        </Field>
        <Field label="Key" required error={errors.key?.message} hint="Modules start instances by this key.">
          <Input {...register('key')} invalid={!!errors.key} placeholder="overtime.approval" />
        </Field>
        <Field label="Applies to" required>
          <Select {...register('applies_to')} options={APPLIES_TO} />
        </Field>
        <div />
        <Field label="Condition field (optional)" error={errors.condition_field?.message} hint="A request attribute steps can test, e.g. amount, days.">
          <Input {...register('condition_field')} />
        </Field>
        <Field label="Condition field label">
          <Input {...register('condition_label')} />
        </Field>
        <Field label="Description" className="sm:col-span-2">
          <Textarea {...register('description')} rows={2} />
        </Field>
      </FormGrid>
    </Modal>
  );
}
