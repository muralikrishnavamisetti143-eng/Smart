/**
 * Workflow definition validation — the same rules run in the editor (live) and in the
 * mock backend (authoritative, INVALID_WORKFLOW). Rules: at least one step, every step
 * has approvers with valid roles/users, no cycles, every step reachable from the first,
 * and every path reaches END (terminal step).
 */
import { ROLE_LABELS } from '@/auth/rbac';
import type { WorkflowIssue, WorkflowStep } from '../types';

export const END = 'END';

/** Approver roles usable in workflows: shipped roles plus functional queues. */
export const WORKFLOW_ROLES: { value: string; label: string }[] = [
  ...Object.entries(ROLE_LABELS)
    .filter(([k]) => !['doctor', 'nurse', 'technician', 'employee'].includes(k))
    .map(([value, label]) => ({ value, label })),
  { value: 'finance', label: 'Finance (queue)' },
  { value: 'it_admin', label: 'IT Admin (queue)' },
  { value: 'medical_director', label: 'Medical Director' },
  { value: 'nursing_superintendent', label: 'Nursing Superintendent' },
];

export const VALID_ROLE_CODES = new Set(WORKFLOW_ROLES.map((r) => r.value));

export function validateWorkflow(steps: WorkflowStep[]): WorkflowIssue[] {
  const issues: WorkflowIssue[] = [];
  if (!steps.length) return [{ message: 'Add at least one step.' }];

  const ids = new Set<string>();
  steps.forEach((s, i) => {
    if (ids.has(s.id)) issues.push({ step_id: s.id, message: `Step ${i + 1}: duplicate step id.` });
    ids.add(s.id);
  });

  steps.forEach((s, i) => {
    const label = `Step ${i + 1} (${s.name || 'unnamed'})`;
    if (!s.name?.trim()) issues.push({ step_id: s.id, message: `Step ${i + 1}: name is required.` });
    if (!s.approvers.length) issues.push({ step_id: s.id, message: `${label}: add at least one approver.` });
    s.approvers.forEach((a) => {
      if (a.type === 'role' && (!a.role || !VALID_ROLE_CODES.has(a.role))) issues.push({ step_id: s.id, message: `${label}: "${a.role || 'blank'}" is not a valid approver role.` });
      if (a.type === 'specific_user' && !a.user_id) issues.push({ step_id: s.id, message: `${label}: choose the specific approver.` });
    });
    if (s.next !== END && !ids.has(s.next)) issues.push({ step_id: s.id, message: `${label}: "next" points to a step that does not exist.` });
    if (s.next === s.id) issues.push({ step_id: s.id, message: `${label}: a step cannot route to itself.` });
    if (s.escalation) {
      if (!(s.escalation.after_hours > 0)) issues.push({ step_id: s.id, message: `${label}: escalation hours must be greater than 0.` });
      if (!VALID_ROLE_CODES.has(s.escalation.to_role)) issues.push({ step_id: s.id, message: `${label}: escalation role is not valid.` });
    }
    if (s.condition) {
      if (!s.condition.field) issues.push({ step_id: s.id, message: `${label}: condition field is required.` });
      if (s.condition.value === '' || s.condition.value === undefined) issues.push({ step_id: s.id, message: `${label}: condition value is required.` });
    }
  });

  // Cycle detection + reachability by following `next` from the first step.
  const byId = new Map(steps.map((s) => [s.id, s]));
  const reachable = new Set<string>();
  let cur: string | undefined = steps[0]!.id;
  const path: string[] = [];
  let reachesEnd = false;
  let cyclic = false;
  while (cur && cur !== END) {
    if (path.includes(cur)) {
      cyclic = true;
      issues.push({ step_id: cur, message: `Circular route detected: ${[...path.slice(path.indexOf(cur)), cur].map((id) => byId.get(id)?.name || id).join(' → ')}.` });
      break;
    }
    path.push(cur);
    reachable.add(cur);
    const step = byId.get(cur);
    if (!step) break;
    if (step.next === END) reachesEnd = true;
    cur = step.next;
  }
  if (!reachesEnd && !cyclic) issues.push({ message: 'No terminal step: the route never reaches END.' });

  steps.forEach((st, i) => {
    if (!reachable.has(st.id)) issues.push({ step_id: st.id, message: `Step ${i + 1} (${st.name || 'unnamed'}) is unreachable from the first step.` });
  });
  return issues;
}

export function approverLabel(a: { type: string; role?: string | null; user_name?: string | null }) {
  if (a.type === 'manager') return 'Reporting manager';
  if (a.type === 'department_head') return 'Department head';
  if (a.type === 'specific_user') return a.user_name || 'Specific user';
  return WORKFLOW_ROLES.find((r) => r.value === a.role)?.label ?? a.role ?? 'Role';
}

export const OP_LABELS: Record<string, string> = { gt: '>', gte: '≥', lt: '<', lte: '≤', eq: '=', neq: '≠' };
