import type { Tone } from '@/components/ui';
import type { LifecycleState } from '../types';

/** "View Employee" status buckets (Key Payroll style) over the lifecycle states. */
export type DirectoryBucket = 'active' | 'exit' | 'draft';

export const BUCKET_STATUS: Record<DirectoryBucket, string> = {
  active: 'probation,confirmed,suspended',
  exit: 'on_notice',
  draft: 'pre_boarding',
};

export function directoryStatus(state: LifecycleState | string): { label: string; tone: Tone; key: string } {
  if (state === 'pre_boarding') return { key: 'draft', label: 'Draft', tone: 'gray' };
  if (state === 'on_notice') return { key: 'exit', label: 'Exit in process', tone: 'amber' };
  if (state === 'separated' || state === 'suspended') return { key: 'deactivated', label: 'Deactivated', tone: 'red' };
  return { key: 'active', label: 'Active', tone: 'green' };
}
