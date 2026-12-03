/** Leave Management — typed API functions + React Query hooks (mock or real backend via `viaBackend`, see ./be.ts). */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { http } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { viaBackend } from '@/lib/backend';
import type { Paginated } from '@/types/common';
import * as be from './be';
import type {
  ApplyInput,
  CompOff,
  Encashment,
  Holiday,
  LeaveBalance,
  LeavePolicy,
  LeavePolicyInput,
  LeavePreview,
  LeaveRequest,
  LeaveRequestDetail,
  LeaveType,
  LeaveTypeInput,
  LedgerEntry,
  TeamCalendar,
  WeeklyOffPattern,
} from './types';

export type QueueRow = LeaveRequest & { shift_count: number; coverage_risk: 'ok' | 'warning' | 'below_min'; can_decide: boolean };
export type EncashmentRow = Encashment & { rate_per_day: string; amount: string };
export type ReportResult = { key: string; rows: Record<string, string | number>[]; total?: string };

const K = {
  all: ['leave'] as const,
  types: ['leave', 'types'] as const,
  policies: ['leave', 'policies'] as const,
  balances: ['leave', 'balances'] as const,
  ledger: ['leave', 'ledger'] as const,
  requests: ['leave', 'requests'] as const,
  calendar: ['leave', 'calendar'] as const,
  holidays: ['leave', 'holidays'] as const,
  weeklyOffs: ['leave', 'weekly-offs'] as const,
  compOff: ['leave', 'comp-off'] as const,
  encash: ['leave', 'encashment'] as const,
  reports: ['leave', 'reports'] as const,
};
export const leaveKeys = K;

/* ---------------- plain API functions (mock | backend) ---------------- */
export const leaveApi = {
  types: () => viaBackend(async () => (await http.get<LeaveType[]>('/leave/types')).data, be.listTypes),
  policies: () => viaBackend(async () => (await http.get<LeavePolicy[]>('/leave/policies')).data, be.listPolicies),
  /** New types get an auto-created blank policy in the mock; the backend has none until the first version is saved. */
  findPolicyId: (code: string) =>
    viaBackend(
      async () => (await http.get<LeavePolicy[]>('/leave/policies')).data.find((x) => x.type_code === code)?.id,
      () => be.findPolicyId(code),
    ),
  saveType: (v: { id?: string; data: Partial<LeaveTypeInput> }) =>
    viaBackend(async () => (await (v.id ? http.patch(`/leave/types/${v.id}`, v.data) : http.post('/leave/types', v.data))).data as LeaveType, () => be.saveType(v)),
  savePolicy: (v: { id?: string; data: Partial<LeavePolicyInput> }) =>
    viaBackend(async () => (await (v.id ? http.patch(`/leave/policies/${v.id}`, v.data) : http.post('/leave/policies', v.data))).data as LeavePolicy, () => be.savePolicy(v)),
  myBalances: () => viaBackend(async () => (await http.get<LeaveBalance[]>('/leave/balances/me')).data, be.myBalances),
  employeeBalances: (id: string) => viaBackend(async () => (await http.get<LeaveBalance[]>(`/leave/balances/${id}`)).data, () => be.employeeBalances(id)),
  ledger: (employeeId: string, typeCode?: string) =>
    viaBackend(
      async () => (await http.get<Paginated<LedgerEntry>>('/leave/ledger', { params: { employee_id: employeeId, type_code: typeCode || undefined, page_size: 200 } })).data,
      () => be.ledger(employeeId, typeCode),
    ),
  adjust: (v: { employee_id: string; type_code: string; delta: number; reason: string }) =>
    viaBackend(async () => (await http.post('/leave/balance-adjust', v)).data, () => be.adjustBalance(v)),
  preview: (v: ApplyInput) =>
    viaBackend(async () => (await http.post<LeavePreview>('/leave/requests/preview', { ...v, attachment_file: undefined })).data, () => be.preview(v)),
  apply: (v: ApplyInput) => viaBackend(async () => (await http.post('/leave/requests', { ...v, attachment_file: undefined })).data, () => be.apply(v)),
  myRequests: (status?: string) =>
    viaBackend(
      async () => (await http.get<Paginated<LeaveRequest & { can_cancel: boolean }>>('/leave/requests/mine', { params: { status: status || undefined, page_size: 100 } })).data,
      () => be.myRequests(status),
    ),
  queue: (params: { status?: string; scope?: string; q?: string; type_code?: string; page?: number }) =>
    viaBackend(async () => (await http.get<Paginated<QueueRow>>('/leave/requests/queue', { params: { page_size: 20, ...params } })).data, () => be.queue(params)),
  request: (id: string) => viaBackend(async () => (await http.get<LeaveRequestDetail>(`/leave/requests/${id}`)).data, () => be.requestDetail(id)),
  approve: (v: { id: string; comment?: string; raise_open_shifts?: boolean }) =>
    viaBackend(async () => (await http.post(`/leave/requests/${v.id}/approve`, v)).data, () => be.approve(v)),
  reject: (v: { id: string; reason: string }) => viaBackend(async () => (await http.post(`/leave/requests/${v.id}/reject`, v)).data, () => be.reject(v)),
  cancel: (v: { id: string; reason?: string }) =>
    viaBackend(async () => (await http.post(`/leave/requests/${v.id}/cancel`, v)).data as { shifts_restored: number }, () => be.cancel(v)),
  teamCalendar: (params: { from: string; to: string; department_id?: string }) =>
    viaBackend(async () => (await http.get<TeamCalendar>('/leave/calendar/team', { params })).data, () => be.teamCalendar(params)),
  holidays: (facilityId: string, year?: number) =>
    viaBackend(async () => (await http.get<Holiday[]>('/holidays', { params: { facility_id: facilityId, year } })).data, () => be.listHolidays(facilityId, year)),
  saveHoliday: (v: { id?: string; data: Partial<Holiday> }) =>
    viaBackend(async () => (await (v.id ? http.patch(`/holidays/${v.id}`, v.data) : http.post('/holidays', v.data))).data, () => be.saveHoliday(v)),
  deleteHoliday: (id: string) => viaBackend(async () => (await http.delete(`/holidays/${id}`)).data, () => be.deleteHoliday(id)),
  weeklyOffs: (facilityId?: string) =>
    viaBackend(async () => (await http.get<WeeklyOffPattern[]>('/holidays/weekly-offs', { params: { facility_id: facilityId } })).data, () => be.listWeeklyOffs(facilityId)),
  saveWeeklyOff: (v: { id?: string; data: Partial<WeeklyOffPattern> }) =>
    viaBackend(async () => (await (v.id ? http.patch(`/holidays/weekly-offs/${v.id}`, v.data) : http.post('/holidays/weekly-offs', v.data))).data, () => be.saveWeeklyOff(v)),
  compOffs: (params: { mine?: boolean; status?: string; employee_id?: string }) =>
    viaBackend(
      async () => (await http.get<Paginated<CompOff>>('/comp-off', { params: { page_size: 100, ...params, mine: params.mine ? 'true' : undefined } })).data,
      () => be.listCompOffs(params),
    ),
  grantCompOff: (v: { employee_id: string; earned_on: string; earned_ref: string; days: number }) =>
    viaBackend(async () => (await http.post('/comp-off', v)).data, () => be.grantCompOff(v)),
  redeemCompOff: (v: { id: string; date: string }) => viaBackend(async () => (await http.post(`/comp-off/${v.id}/redeem`, v)).data, () => be.redeemCompOff(v)),
  encashments: (status?: string) =>
    viaBackend(async () => (await http.get<Paginated<EncashmentRow>>('/leave/encashment', { params: { status: status || undefined, page_size: 100 } })).data, () => be.listEncashments(status)),
  requestEncashment: (v: { employee_id?: string; type_code: string; days: number; reason: string }) =>
    viaBackend(async () => (await http.post('/leave/encashment', v)).data, () => be.requestEncashment(v)),
  decideEncashment: (v: { id: string; decision: 'approve' | 'reject'; reason?: string }) =>
    viaBackend(async () => (await http.post(`/leave/encashment/${v.id}/${v.decision}`, { reason: v.reason })).data, () => be.decideEncashment(v)),
  report: (key: string, params: { department_id?: string; type_code?: string; year?: number }) =>
    viaBackend(async () => (await http.get<ReportResult>(`/leave/reports/${key}`, { params })).data, () => be.report(key, params)),
};

/* ---------------- config ---------------- */
export const useLeaveTypes = () => useQuery({ queryKey: K.types, queryFn: leaveApi.types, staleTime: 60_000 });
export const useLeavePolicies = () => useQuery({ queryKey: K.policies, queryFn: leaveApi.policies });

export const useSaveLeaveType = () =>
  useApiMutation(leaveApi.saveType, {
    success: 'Leave type saved',
    invalidate: [K.types, K.policies, K.balances],
  });
export const useSaveLeavePolicy = () =>
  useApiMutation(leaveApi.savePolicy, {
    success: 'Policy saved — new version effective',
    invalidate: [K.policies, K.types, K.balances],
    silentError: true,
  });

/* ---------------- balances / ledger ---------------- */
export const useMyBalances = () => useQuery({ queryKey: [...K.balances, 'me'], queryFn: leaveApi.myBalances });
export const useEmployeeBalances = (employeeId?: string) =>
  useQuery({ queryKey: [...K.balances, employeeId], queryFn: () => leaveApi.employeeBalances(employeeId!), enabled: !!employeeId });
export const useLedger = (employeeId?: string, typeCode?: string) =>
  useQuery({
    queryKey: [...K.ledger, employeeId, typeCode ?? ''],
    queryFn: () => leaveApi.ledger(employeeId!, typeCode),
    enabled: !!employeeId,
  });
export const useAdjustBalance = () =>
  useApiMutation(leaveApi.adjust, {
    success: 'Balance adjusted — ledger entry recorded',
    invalidate: [K.balances, K.ledger, K.reports],
  });

/* ---------------- requests ---------------- */
export const previewLeave = (v: ApplyInput) => leaveApi.preview(v);
export const useApplyLeave = () =>
  useApiMutation(leaveApi.apply, {
    success: 'Leave request submitted for approval',
    invalidate: [K.requests, K.balances, K.calendar],
    silentError: true,
  });
export const useMyRequests = (status?: string) =>
  useQuery({
    queryKey: [...K.requests, 'mine', status ?? ''],
    queryFn: () => leaveApi.myRequests(status),
  });
export const useLeaveQueue = (params: { status?: string; scope?: string; q?: string; type_code?: string; page?: number }) =>
  useQuery({
    queryKey: [...K.requests, 'queue', params],
    queryFn: () => leaveApi.queue(params),
    placeholderData: keepPreviousData,
  });
export const useLeaveRequest = (id?: string | null) =>
  useQuery({ queryKey: [...K.requests, 'detail', id], queryFn: () => leaveApi.request(id!), enabled: !!id });

const decisionInvalidate = [K.requests, K.balances, K.calendar, K.ledger, ['approvals'], ['roster'], ['rosters']];
export const useApproveLeave = () =>
  useApiMutation(leaveApi.approve, {
    success: 'Leave approved — balance deducted',
    invalidate: decisionInvalidate,
  });
export const useRejectLeave = () => useApiMutation(leaveApi.reject, { success: 'Leave rejected', invalidate: decisionInvalidate });
export const useCancelLeave = () =>
  useApiMutation(leaveApi.cancel, {
    success: (d) => `Leave cancelled${d.shifts_restored ? ` — ${d.shifts_restored} shift(s) restored` : ''}`,
    invalidate: decisionInvalidate,
  });

/* ---------------- calendar ---------------- */
export const useTeamCalendar = (params: { from: string; to: string; department_id?: string }) =>
  useQuery({
    queryKey: [...K.calendar, params],
    queryFn: () => leaveApi.teamCalendar(params),
    placeholderData: keepPreviousData,
  });

/* ---------------- holidays ---------------- */
export const useHolidays = (facilityId?: string, year?: number) =>
  useQuery({ queryKey: [...K.holidays, facilityId, year], queryFn: () => leaveApi.holidays(facilityId!, year), enabled: !!facilityId });
export const useSaveHoliday = () =>
  useApiMutation(leaveApi.saveHoliday, {
    success: 'Holiday saved',
    invalidate: [K.holidays, K.calendar],
    silentError: true,
  });
export const useDeleteHoliday = () => useApiMutation(leaveApi.deleteHoliday, { success: 'Holiday removed', invalidate: [K.holidays, K.calendar] });
export const useWeeklyOffs = (facilityId?: string) => useQuery({ queryKey: [...K.weeklyOffs, facilityId ?? ''], queryFn: () => leaveApi.weeklyOffs(facilityId) });
export const useSaveWeeklyOff = () =>
  useApiMutation(leaveApi.saveWeeklyOff, {
    success: 'Weekly-off pattern saved',
    invalidate: [K.weeklyOffs],
  });

/* ---------------- comp-off ---------------- */
export const useCompOffs = (params: { mine?: boolean; status?: string; employee_id?: string } = {}) =>
  useQuery({
    queryKey: [...K.compOff, params],
    queryFn: () => leaveApi.compOffs(params),
  });
export const useGrantCompOff = () =>
  useApiMutation(leaveApi.grantCompOff, {
    success: 'Comp-off credited',
    invalidate: [K.compOff, K.balances, K.ledger],
  });
export const useRedeemCompOff = () =>
  useApiMutation(leaveApi.redeemCompOff, {
    success: 'Comp-off leave request submitted',
    invalidate: [K.compOff, K.balances, K.requests],
  });

/* ---------------- encashment ---------------- */
export const useEncashments = (status?: string) => useQuery({ queryKey: [...K.encash, status ?? ''], queryFn: () => leaveApi.encashments(status) });
export const useRequestEncashment = () =>
  useApiMutation(leaveApi.requestEncashment, {
    success: 'Encashment request created',
    invalidate: [K.encash],
  });
export const useDecideEncashment = () =>
  useApiMutation(leaveApi.decideEncashment, {
    success: 'Encashment decision recorded',
    invalidate: [K.encash, K.balances, K.ledger, K.reports],
  });

/* ---------------- reports ---------------- */
export const useLeaveReport = (key: string, params: { department_id?: string; type_code?: string; year?: number }) =>
  useQuery({ queryKey: [...K.reports, key, params], queryFn: () => leaveApi.report(key, params) });
