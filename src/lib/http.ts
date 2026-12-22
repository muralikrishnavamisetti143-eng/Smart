import axios, { AxiosError, type AxiosRequestConfig, type InternalAxiosRequestConfig } from 'axios';
import { env } from '@/config/env';
import { useAuth } from '@/auth/store';
import type { ApiErrorBody } from '@/types/common';
import { mockAdapter } from './mock/adapter';
import { readApiIssues } from './validation';

/** Single axios instance for the whole app. Base path already contains /api/v1. */
export const http = axios.create({
  baseURL: env.apiBaseUrl,
  timeout: env.apiTimeoutMs,
  headers: { 'Content-Type': 'application/json' },
  ...(env.useMockApi ? { adapter: mockAdapter } : {}),
});

http.interceptors.request.use((config: InternalAxiosRequestConfig) => {
  const { accessToken, user } = useAuth.getState();
  // Keep an explicitly supplied token (e.g. /auth/me right after login, before the session is stored).
  if (accessToken && !config.headers.get('Authorization')) config.headers.set('Authorization', `Bearer ${accessToken}`);
  // Users holding several roles act as one at a time; the backend still checks the role is assigned.
  if (user?.active_role) config.headers.set('X-Active-Role', user.active_role);
  // Public pages (careers portal) have no session: tell the API which company they belong to.
  const code = !accessToken && publicCompany();
  if (code && !env.useMockApi) config.headers.set('X-Company', code);
  // Portal opened on a company's own domain or subdomain: the API picks that company from the host name.
  else if (!accessToken && !env.useMockApi && typeof window !== 'undefined') config.headers.set('X-Company-Host', window.location.hostname);
  return config;
});

const COMPANY_KEY = 'hrms.public-company';

function publicCompany() {
  try {
    return sessionStorage.getItem(COMPANY_KEY);
  } catch {
    return null;
  }
}

/** `/careers?company=sunrise`: remember the company while the visitor moves between public pages. */
export function rememberCompanyFromUrl() {
  const code = new URLSearchParams(window.location.search).get('company');
  if (!code) return;
  try {
    sessionStorage.setItem(COMPANY_KEY, code.toLowerCase());
  } catch {
    /* storage blocked: the default company is shown */
  }
}

/** Why the last session ended (shown once on the sign-in page). */
let endedReason: string | null = null;
export function takeEndedReason() {
  const r = endedReason;
  endedReason = null;
  return r;
}

let refreshing: Promise<string | null> | null = null;

async function refreshAccessToken(): Promise<string | null> {
  const { refreshToken, setTokens, logout } = useAuth.getState();
  if (!refreshToken) return null;
  try {
    const { data } = await axios.post(
      `${env.apiBaseUrl}/auth/refresh`,
      { refresh_token: refreshToken },
      env.useMockApi ? { adapter: mockAdapter } : undefined,
    );
    setTokens(data.access_token, data.refresh_token);
    return data.access_token as string;
  } catch (e) {
    const err = (e as AxiosError<ApiErrorBody>)?.response;
    if (err?.status === 403) endedReason = err.data?.error?.message ?? null; // company suspended, outside sign-in hours...
    logout();
    return null;
  }
}

http.interceptors.response.use(
  (r) => r,
  async (error: AxiosError<ApiErrorBody>) => {
    // Backend puts per-field messages in error.details.field_errors; screens read error.field_errors.
    const body = error.response?.data?.error as (ApiErrorBody['error'] & { details?: { field_errors?: Record<string, string> } }) | undefined;
    if (body && ['COMPANY_SUSPENDED', 'SUBSCRIPTION_EXPIRED'].includes(body.code) && useAuth.getState().accessToken) {
      endedReason = body.message;
      useAuth.getState().logout();
    }
    if (body && !body.field_errors && body.details?.field_errors) body.field_errors = body.details.field_errors;
    if (body?.code === 'validation_failed') {
      const issues = readApiIssues(body.details);
      if (issues) {
        body.field_errors ??= issues.fields;
        body.message = issues.message;
      }
    } else if (body?.code === 'VALIDATION_ERROR' && !body.field_errors && body.details && !Array.isArray(body.details) && Object.values(body.details).every((v) => typeof v === 'string')) {
      body.field_errors = body.details as unknown as Record<string, string>;
    }
    const original = error.config as (AxiosRequestConfig & { _retry?: boolean }) | undefined;
    const isAuthCall = original?.url?.includes('/auth/');
    if (error.response?.status === 401 && original && !original._retry && !isAuthCall) {
      original._retry = true;
      refreshing ??= refreshAccessToken().finally(() => (refreshing = null));
      const token = await refreshing;
      if (token) {
        original.headers = { ...(original.headers ?? {}), Authorization: `Bearer ${token}` };
        return http(original);
      }
    }
    return Promise.reject(error);
  },
);

/** Human-readable message from any thrown API error. */
export function apiErrorMessage(err: unknown, fallback = 'Something went wrong. Please try again.') {
  const e = err as AxiosError<ApiErrorBody>;
  if (e?.response?.data?.error?.message) return e.response.data.error.message;
  if (e?.code === 'ECONNABORTED') return 'The server took too long to respond.';
  if (e?.message === 'Network Error') return 'Cannot reach the server. Check your connection.';
  return fallback;
}

export function apiErrorCode(err: unknown): string | undefined {
  return (err as AxiosError<ApiErrorBody>)?.response?.data?.error?.code;
}

/** Idempotency key for writes where duplicate execution is harmful (punch, payroll, payments). */
export function idempotencyKey() {
  return crypto.randomUUID();
}
