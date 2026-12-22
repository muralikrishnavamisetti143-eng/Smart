/** Typed API functions + React Query hooks for the ESS module. */
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { http } from '@/lib/http';
import { viaBackend } from '@/lib/backend';
import type { Paginated } from '@/types/common';
import type { EmployeeRef } from '@/api/lookups';
import { beAnnouncements, beApprovals, beBirthdays, beCases, beDirectory, beHelpdesk, beMyRequests, beSeparation, beSettings } from './be';
import type {
  AdminAnnouncement,
  AdminAnnouncementInput,
  Announcement,
  AnnouncementMeta,
  ApprovalItem,
  BirthdayPreference,
  BirthdaysResponse,
  ClearanceTask,
  DeviceSession,
  DirectoryEntry,
  EmployeeCase,
  ExitRecord,
  MyRequestItem,
  MySeparationResponse,
  NotificationItem,
  NotificationPrefs,
  Separation,
  Ticket,
  TicketCreate,
} from './types';

type Params = Record<string, string | number | boolean | undefined>;

const get = async <T,>(url: string, params?: Params) => (await http.get<T>(url, { params })).data;
const post = async <T,>(url: string, body?: unknown) => (await http.post<T>(url, body)).data;
const patch = async <T,>(url: string, body?: unknown) => (await http.patch<T>(url, body)).data;
const put = async <T,>(url: string, body?: unknown) => (await http.put<T>(url, body)).data;
const del = async <T,>(url: string) => (await http.delete<T>(url)).data;

export const keys = {
  approvals: ['approvals'] as const,
  notifications: ['notifications'] as const,
  tickets: ['ess', 'tickets'] as const,
  cases: ['ess', 'cases'] as const,
  separations: ['ess', 'separations'] as const,
  clearance: ['ess', 'clearance'] as const,
  announcements: ['ess', 'announcements'] as const,
  directory: ['ess', 'directory'] as const,
  birthdays: ['ess', 'birthdays'] as const,
  settings: ['ess', 'settings'] as const,
  myRequests: ['ess', 'my-requests'] as const,
};

/* ---------------- Approvals (core endpoints; backend: unified /app/approvals inbox + workflow history) ---------------- */
export const approvalsApi = {
  mine: (status: string, module?: string) =>
    viaBackend(() => get<Paginated<ApprovalItem>>('/approvals/mine', { status, module, page_size: 200 }), () => beApprovals.mine(status)),
  requested: () => viaBackend(() => get<Paginated<ApprovalItem>>('/approvals/requested', { page_size: 200 }), beApprovals.requested),
  get: (id: string) => viaBackend(() => get<ApprovalItem>(`/approvals/${id}`), () => beApprovals.get(id)),
  approve: (id: string, comment?: string) => viaBackend(() => post<ApprovalItem>(`/approvals/${id}/approve`, { comment }), () => beApprovals.approve(id, comment)),
  reject: (id: string, comment: string) => viaBackend(() => post<ApprovalItem>(`/approvals/${id}/reject`, { comment }), () => beApprovals.reject(id, comment)),
};

export const useApprovals = (status: 'pending' | 'all') =>
  useQuery({ queryKey: [...keys.approvals, 'mine', status], queryFn: () => approvalsApi.mine(status) });
export const useRequestedApprovals = (enabled = true) =>
  useQuery({ queryKey: [...keys.approvals, 'requested'], queryFn: approvalsApi.requested, enabled });
export const useApproval = (id: string | null) =>
  useQuery({ queryKey: [...keys.approvals, 'detail', id], queryFn: () => approvalsApi.get(id!), enabled: !!id });

/* ---------------- Notifications (core endpoints — same contract on both sides) ---------------- */
export const notificationsApi = {
  list: (p: { unread?: boolean; page: number; page_size: number }) =>
    get<Paginated<NotificationItem> & { unread: number }>('/notifications', { unread: p.unread ? 'true' : undefined, page: p.page, page_size: p.page_size }),
  read: (id: string) => post(`/notifications/${id}/read`),
  readAll: () => post('/notifications/read-all'),
};
export const useNotifications = (p: { unread?: boolean; page: number; page_size: number }) =>
  useQuery({ queryKey: [...keys.notifications, 'list', p], queryFn: () => notificationsApi.list(p), placeholderData: keepPreviousData });

/* ---------------- Service desk (shared ticket engine) ---------------- */
const HD = '/assistance-requests';
export const helpdeskApi = {
  create: (body: TicketCreate) => viaBackend(() => post<Ticket>(HD, body), () => beHelpdesk.create(body)),
  mine: (p: Params) => viaBackend(() => get<Paginated<Ticket>>(`${HD}/mine`, p), () => beHelpdesk.mine(p)),
  queue: (p: Params) => viaBackend(() => get<Paginated<Ticket> & { teams: ('IT' | 'HR')[] }>(`${HD}/queue`, p), () => beHelpdesk.queue(p)),
  agents: (team: 'IT' | 'HR') => viaBackend(() => get<EmployeeRef[]>(`${HD}/agents`, { team }), () => beHelpdesk.agents(team)),
  get: (id: string) => viaBackend(() => get<Ticket>(`${HD}/${id}`), () => beHelpdesk.get(id)),
  assign: (id: string, body: { assigned_to?: string | null; team?: 'IT' | 'HR' }) =>
    viaBackend(() => post<Ticket>(`${HD}/${id}/assign`, body), () => beHelpdesk.assign(id, body)),
  comment: (id: string, body: { message: string; visibility: 'public' | 'internal' }) =>
    viaBackend(() => post<Ticket>(`${HD}/${id}/comments`, body), () => beHelpdesk.comment(id, body)),
  status: (id: string, body: { status: string; note?: string }) => viaBackend(() => patch<Ticket>(`${HD}/${id}/status`, body), () => beHelpdesk.status(id, body)),
  reopen: (id: string, reason: string) => viaBackend(() => post<Ticket>(`${HD}/${id}/reopen`, { reason }), () => beHelpdesk.reopen(id, reason)),
};
export const useMyTickets = (p: Params) =>
  useQuery({ queryKey: [...keys.tickets, 'mine', p], queryFn: () => helpdeskApi.mine(p), placeholderData: keepPreviousData });
export const useTicketQueue = (p: Params) =>
  useQuery({ queryKey: [...keys.tickets, 'queue', p], queryFn: () => helpdeskApi.queue(p), placeholderData: keepPreviousData });
export const useTicket = (id?: string) => useQuery({ queryKey: [...keys.tickets, 'detail', id], queryFn: () => helpdeskApi.get(id!), enabled: !!id });
export const useAgents = (team: 'IT' | 'HR', enabled: boolean) =>
  useQuery({ queryKey: [...keys.tickets, 'agents', team], queryFn: () => helpdeskApi.agents(team), enabled, staleTime: 5 * 60_000 });

/* ---------------- Complaints & feedback ---------------- */
export const casesApi = {
  create: (body: { type: string; category: string; subject: string; description: string; confidentiality: string }) =>
    viaBackend(() => post<EmployeeCase>('/employee-cases', body), () => beCases.create(body)),
  mine: () => viaBackend(() => get<Paginated<EmployeeCase>>('/employee-cases/mine', { page_size: 100 }), beCases.mine),
  queue: (p: Params) => viaBackend(() => get<Paginated<EmployeeCase> & { restricted_hidden: boolean }>('/employee-cases/queue', p), () => beCases.queue(p)),
  reviewers: () => viaBackend(() => get<(EmployeeRef & { senior: boolean })[]>('/employee-cases/reviewers'), beCases.reviewers),
  get: (id: string) => viaBackend(() => get<EmployeeCase>(`/employee-cases/${id}`), () => beCases.get(id)),
  assign: (id: string, assigned_to: string) =>
    viaBackend(() => post<EmployeeCase>(`/employee-cases/${id}/assign`, { assigned_to }), () => beCases.assign(id, assigned_to)),
  action: (id: string, body: { action?: string; note: string; status?: string; visibility?: string }) =>
    viaBackend(() => post<EmployeeCase>(`/employee-cases/${id}/actions`, body), () => beCases.action(id, body)),
  close: (id: string, body: { outcome_note: string; share_with_submitter: boolean }) =>
    viaBackend(() => patch<EmployeeCase>(`/employee-cases/${id}/close`, body), () => beCases.close(id, body)),
};
export const useMyCases = () => useQuery({ queryKey: [...keys.cases, 'mine'], queryFn: casesApi.mine });
export const useCaseQueue = (p: Params) =>
  useQuery({ queryKey: [...keys.cases, 'queue', p], queryFn: () => casesApi.queue(p), placeholderData: keepPreviousData });
export const useCase = (id?: string) => useQuery({ queryKey: [...keys.cases, 'detail', id], queryFn: () => casesApi.get(id!), enabled: !!id });
export const useCaseReviewers = (enabled: boolean) =>
  useQuery({ queryKey: [...keys.cases, 'reviewers'], queryFn: casesApi.reviewers, enabled, staleTime: 5 * 60_000 });

/* ---------------- Separation ---------------- */
export const separationApi = {
  mine: () => viaBackend(() => get<MySeparationResponse>('/separations/mine'), beSeparation.mine),
  list: (p: Params) => viaBackend(() => get<Paginated<Separation>>('/separations', p), () => beSeparation.list(p)),
  get: (id: string) => viaBackend(() => get<Separation>(`/separations/${id}`), () => beSeparation.get(id)),
  create: (body: { reason_category: string; reason: string; proposed_lwd: string; early_release_requested?: boolean; employee_id?: string; separation_type?: string }) =>
    viaBackend(() => post<Separation>('/separations', body), () => beSeparation.create(body)),
  withdraw: (id: string, reason: string) => viaBackend(() => post<Separation>(`/separations/${id}/withdraw`, { reason }), () => beSeparation.withdraw(id, reason)),
  approve: (id: string, body: { confirmed_lwd: string; comment?: string; access_revocation_at?: string }) =>
    viaBackend(() => post<Separation>(`/separations/${id}/approve`, body), () => beSeparation.approve(id, body)),
  tasks: (id: string) => viaBackend(() => get<ClearanceTask[]>(`/separations/${id}/clearance-tasks`), () => beSeparation.tasks(id)),
  createTasks: (id: string, body: { template: true } | { department: string; title: string; owner_id: string; due_date: string }) =>
    viaBackend(() => post<ClearanceTask[]>(`/separations/${id}/clearance-tasks`, body), () => beSeparation.createTasks(id, body)),
  updateTask: (taskId: string, body: { status?: string; remarks?: string; owner_id?: string; due_date?: string }) =>
    viaBackend(() => patch<ClearanceTask>(`/clearance-tasks/${taskId}`, body), () => beSeparation.updateTask(taskId, body)),
  myTasks: () => viaBackend(() => get<ClearanceTask[]>('/clearance-tasks/mine'), beSeparation.myTasks),
  exitRecord: (id: string, body: Partial<ExitRecord>) => viaBackend(() => put<Separation>(`/separations/${id}/exit-record`, body), () => beSeparation.exitRecord(id, body)),
  complete: (id: string) => viaBackend(() => post<Separation>(`/separations/${id}/complete`), () => beSeparation.complete(id)),
};
export const useMySeparation = () => useQuery({ queryKey: [...keys.separations, 'mine'], queryFn: separationApi.mine });
export const useSeparations = (p: Params) =>
  useQuery({ queryKey: [...keys.separations, 'list', p], queryFn: () => separationApi.list(p), placeholderData: keepPreviousData });
export const useSeparation = (id?: string) => useQuery({ queryKey: [...keys.separations, 'detail', id], queryFn: () => separationApi.get(id!), enabled: !!id });
export const useClearanceTasks = (id?: string) =>
  useQuery({ queryKey: [...keys.clearance, 'sep', id], queryFn: () => separationApi.tasks(id!), enabled: !!id });
export const useMyClearanceTasks = (enabled = true) => useQuery({ enabled, queryKey: [...keys.clearance, 'mine'], queryFn: separationApi.myTasks });

/* ---------------- Announcements & directory ---------------- */
export const announcementsApi = {
  list: (p: Params) => viaBackend(() => get<Paginated<Announcement> & { can_manage: boolean }>('/announcements', p), () => beAnnouncements.list(p)),
  get: (id: string) => viaBackend(() => get<Announcement>(`/announcements/${id}`), () => beAnnouncements.get(id)),
  create: (body: Omit<Announcement, 'id' | 'author_name' | 'published_at' | 'audience_label'>) =>
    viaBackend(() => post<Announcement>('/announcements', body), () => beAnnouncements.create(body)),
};
export const useAnnouncements = (p: Params) =>
  useQuery({ queryKey: [...keys.announcements, 'list', p], queryFn: () => announcementsApi.list(p), placeholderData: keepPreviousData });
export const useAnnouncement = (id?: string) =>
  useQuery({ queryKey: [...keys.announcements, 'detail', id], queryFn: () => announcementsApi.get(id!), enabled: !!id });

/** Administration → Announcements (backend endpoints; needs announcement.manage). */
export const adminAnnouncementsApi = {
  meta: () => get<AnnouncementMeta>('/announcements/categories'),
  list: (p: Params) => get<Paginated<AdminAnnouncement>>('/announcements/manage', p),
  get: (id: string) => get<AdminAnnouncement>(`/announcements/${id}`),
  create: (body: AdminAnnouncementInput) => post<AdminAnnouncement>('/announcements', body),
  update: (id: string, body: Partial<AdminAnnouncementInput> & { version?: number }) => patch<AdminAnnouncement>(`/announcements/${id}`, body),
  publish: (id: string) => post<AdminAnnouncement>(`/announcements/${id}/publish`, {}),
  unpublish: (id: string) => post<AdminAnnouncement>(`/announcements/${id}/unpublish`, {}),
  remove: (id: string) => del<{ ok: boolean }>(`/announcements/${id}`),
};
export const useAnnouncementMeta = () =>
  useQuery({ queryKey: [...keys.announcements, 'meta'], queryFn: adminAnnouncementsApi.meta, staleTime: 60 * 60_000 });
export const useAdminAnnouncements = (p: Params) =>
  useQuery({ queryKey: [...keys.announcements, 'manage', p], queryFn: () => adminAnnouncementsApi.list(p), placeholderData: keepPreviousData });
export const useAdminAnnouncement = (id?: string) =>
  useQuery({ queryKey: [...keys.announcements, 'manage-detail', id], queryFn: () => adminAnnouncementsApi.get(id!), enabled: !!id });

export const useDirectory = (p: Params) =>
  useQuery({
    queryKey: [...keys.directory, p],
    queryFn: () => viaBackend(() => get<Paginated<DirectoryEntry>>('/directory', p), () => beDirectory(p)),
    placeholderData: keepPreviousData,
  });

/* ---------------- Birthdays ---------------- */
export const birthdaysApi = {
  list: () => viaBackend(() => get<BirthdaysResponse>('/birthdays'), beBirthdays.list),
  pref: () => viaBackend(() => get<BirthdayPreference>('/employees/me/birthday-preference'), beBirthdays.pref),
  savePref: (body: Partial<BirthdayPreference>) =>
    viaBackend(() => patch<BirthdayPreference>('/employees/me/birthday-preference', body), () => beBirthdays.savePref(body)),
};
export const useBirthdays = () => useQuery({ queryKey: [...keys.birthdays, 'list'], queryFn: birthdaysApi.list, staleTime: 10 * 60_000 });
export const useBirthdayPref = () => useQuery({ queryKey: [...keys.birthdays, 'pref'], queryFn: birthdaysApi.pref });

/* ---------------- Account & security ---------------- */
export const settingsApi = {
  me: () => viaBackend(() => get<{ mfa_enabled?: boolean; email: string; name: string }>('/auth/me'), beSettings.me),
  changePassword: (body: { current_password: string; new_password: string }) => post('/auth/change-password', body),
  /** The backend re-checks the password before changing MFA (POST /auth/mfa {enable, method, password}). */
  toggleMfa: (enabled: boolean, password?: string) =>
    viaBackend(() => post<{ mfa_enabled: boolean }>('/auth/mfa/toggle', { enabled }), () => beSettings.toggleMfa(enabled, password)),
  devices: () => viaBackend(() => get<DeviceSession[]>('/me/devices'), beSettings.devices),
  revokeDevice: (id: string) => viaBackend(() => del(`/me/devices/${id}`), () => beSettings.revokeDevice(id)),
  revokeOthers: () => viaBackend(() => post<{ revoked: number }>('/me/devices/revoke-others'), beSettings.revokeOthers),
  prefs: () => viaBackend(() => get<NotificationPrefs>('/me/notification-preferences'), beSettings.prefs),
  savePrefs: (body: NotificationPrefs) => viaBackend(() => put<NotificationPrefs>('/me/notification-preferences', body), () => beSettings.savePrefs(body)),
};
export const useMe = () => useQuery({ queryKey: [...keys.settings, 'me'], queryFn: settingsApi.me });
export const useDevices = () => useQuery({ queryKey: [...keys.settings, 'devices'], queryFn: settingsApi.devices });
export const useNotificationPrefs = () => useQuery({ queryKey: [...keys.settings, 'prefs'], queryFn: settingsApi.prefs });

/* ---------------- My Requests (BFF aggregate) ---------------- */
export const useMyRequests = (p: Params) =>
  useQuery({
    queryKey: [...keys.myRequests, p],
    queryFn: () => viaBackend(() => get<Paginated<MyRequestItem>>('/app/requests', p), () => beMyRequests(p)),
    placeholderData: keepPreviousData,
  });
