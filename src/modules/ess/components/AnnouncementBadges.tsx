import { Badge, type Tone } from '@/components/ui';
import type { AnnouncementCategory, AnnouncementPriority, AnnouncementStatus } from '../types';

/** Fallback labels; the server list (GET /announcements/categories) is used for forms when available. */
export const CATEGORY_LABELS: Record<AnnouncementCategory, string> = {
  general: 'General',
  event: 'Events',
  hr: 'HR Policy',
  holiday: 'Holiday',
  celebration: 'Celebration',
  training: 'Training',
  safety: 'Safety',
  it: 'IT',
  clinical: 'Clinical',
};
export const CATEGORIES = ['general', 'event', 'hr', 'holiday', 'celebration', 'training', 'safety', 'it', 'clinical'] as const satisfies readonly AnnouncementCategory[];
const CAT_TONE: Record<AnnouncementCategory, Tone> = {
  general: 'gray',
  event: 'green',
  hr: 'purple',
  holiday: 'teal',
  celebration: 'amber',
  training: 'blue',
  safety: 'red',
  it: 'blue',
  clinical: 'teal',
};
export const PRIORITY_LABELS: Record<AnnouncementPriority, string> = { high: 'High', medium: 'Medium', low: 'Low' };
const PRIORITY_TONE: Record<AnnouncementPriority, Tone> = { high: 'red', medium: 'amber', low: 'gray' };
export const STATUS_LABELS: Record<AnnouncementStatus, string> = {
  draft: 'Draft',
  scheduled: 'Scheduled',
  published: 'Published',
  unpublished: 'Unpublished',
  archived: 'Archived',
};
const STATUS_TONE: Record<AnnouncementStatus, Tone> = { draft: 'gray', scheduled: 'blue', published: 'green', unpublished: 'amber', archived: 'gray' };

export const catLabel = (c: string) => CATEGORY_LABELS[c as AnnouncementCategory] ?? c;

export function CategoryBadge({ category }: { category: string }) {
  return <Badge tone={CAT_TONE[category as AnnouncementCategory] ?? 'gray'}>{catLabel(category)}</Badge>;
}

export function AnnouncementPriorityBadge({ priority }: { priority: AnnouncementPriority }) {
  return <Badge tone={PRIORITY_TONE[priority] ?? 'gray'}>{PRIORITY_LABELS[priority] ?? priority}</Badge>;
}

export function AnnouncementStatusBadge({ status, expired }: { status: AnnouncementStatus; expired?: boolean }) {
  if (status === 'published' && expired) return <Badge tone="gray">Expired</Badge>;
  return <Badge tone={STATUS_TONE[status] ?? 'gray'}>{STATUS_LABELS[status] ?? status}</Badge>;
}
