import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { AxiosError } from 'axios';
import { db } from './db';
import { registerAllHandlers } from './handlers';

/**
 * In-browser mock backend. Mirrors the real REST contract (/api/v1/...) so
 * screens are built against real paths; flip VITE_USE_MOCK_API=false to hit FastAPI.
 */

export interface MockRequest {
  method: string;
  path: string;
  params: Record<string, string>;
  query: Record<string, string>;
  body: any;
  userId: string | null;
  activeRole: string | null;
}

export type MockHandler = (req: MockRequest) => unknown | Promise<unknown>;

export class MockError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public field_errors?: Record<string, string>,
  ) {
    super(message);
  }
}

interface Route {
  method: string;
  regex: RegExp;
  keys: string[];
  handler: MockHandler;
}

const routes: Route[] = [];

function compile(path: string) {
  const keys: string[] = [];
  const pattern = path.replace(/:([a-zA-Z_]+)/g, (_, k) => {
    keys.push(k);
    return '([^/]+)';
  });
  return { regex: new RegExp(`^${pattern}/?$`), keys };
}

export const mock = {
  on(method: string, path: string, handler: MockHandler) {
    const { regex, keys } = compile(path);
    routes.push({ method: method.toUpperCase(), regex, keys, handler });
  },
  get: (p: string, h: MockHandler) => mock.on('GET', p, h),
  post: (p: string, h: MockHandler) => mock.on('POST', p, h),
  put: (p: string, h: MockHandler) => mock.on('PUT', p, h),
  patch: (p: string, h: MockHandler) => mock.on('PATCH', p, h),
  delete: (p: string, h: MockHandler) => mock.on('DELETE', p, h),
};

let registered = false;

function userFromAuth(header?: string): string | null {
  if (!header) return null;
  const token = header.replace('Bearer ', '');
  const m = /^mock\.access\.([^.]+)\./.exec(token);
  return m ? m[1]! : null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const mockAdapter: AxiosAdapter = async (config: InternalAxiosRequestConfig) => {
  if (!registered) {
    registerAllHandlers();
    registered = true;
  }
  const base = config.baseURL ?? '';
  let url = config.url ?? '';
  if (url.startsWith(base)) url = url.slice(base.length);
  url = url.replace(/^https?:\/\/[^/]+\/api\/v1/, '');
  const [rawPath, qs] = url.split('?');
  const path = rawPath!.startsWith('/') ? rawPath! : `/${rawPath}`;
  const query: Record<string, string> = {};
  new URLSearchParams(qs ?? '').forEach((v, k) => (query[k] = v));
  Object.entries((config.params ?? {}) as Record<string, unknown>).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') query[k] = String(v);
  });
  const method = (config.method ?? 'get').toUpperCase();
  let body: any = config.data;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      /* keep raw */
    }
  }

  await sleep(150 + Math.random() * 200);

  const authHeader = (config.headers?.get?.('Authorization') as string | undefined) ?? (config.headers as any)?.Authorization;
  const userId = userFromAuth(authHeader);
  const activeRole = ((config.headers?.get?.('X-Active-Role') as string | undefined) ?? (config.headers as any)?.['X-Active-Role'] ?? null) as string | null;

  const respond = (status: number, data: unknown): AxiosResponse => ({
    data,
    status,
    statusText: String(status),
    headers: {},
    config,
  });

  const route = routes.find((r) => r.method === method && r.regex.test(path));
  if (!route) {
    const res = respond(404, { error: { code: 'not_found', message: `Mock route not implemented: ${method} ${path}` } });
    throw new AxiosError(res.data.error.message, 'ERR_BAD_REQUEST', config, null, res);
  }

  const isPublic = path.startsWith('/auth/') || path.startsWith('/portal/') || path.startsWith('/kiosk/');
  if (!isPublic && !userId) {
    const res = respond(401, { error: { code: 'unauthenticated', message: 'Session expired. Please sign in again.' } });
    throw new AxiosError('Unauthorized', 'ERR_BAD_REQUEST', config, null, res);
  }

  const match = route.regex.exec(path)!;
  const params: Record<string, string> = {};
  route.keys.forEach((k, i) => (params[k] = decodeURIComponent(match[i + 1]!)));

  try {
    const data = await route.handler({ method, path, params, query, body, userId, activeRole });
    db.persist();
    return respond(method === 'POST' ? 201 : 200, data ?? { ok: true });
  } catch (e) {
    if (e instanceof MockError) {
      const res = respond(e.status, { error: { code: e.code, message: e.message, field_errors: e.field_errors } });
      throw new AxiosError(e.message, 'ERR_BAD_REQUEST', config, null, res);
    }
    console.error('[mock] handler crashed', e);
    const res = respond(500, { error: { code: 'server_error', message: 'Mock server error' } });
    throw new AxiosError('Server error', 'ERR_BAD_RESPONSE', config, null, res);
  }
};

/** Helpers shared by handlers */
export function paginate<T>(items: T[], query: Record<string, string>) {
  const page = Math.max(1, Number(query.page ?? 1));
  const page_size = Math.min(200, Math.max(1, Number(query.page_size ?? 20)));
  const start = (page - 1) * page_size;
  return { items: items.slice(start, start + page_size), total: items.length, page, page_size };
}

export function textMatch(q: string | undefined, ...fields: (string | undefined | null)[]) {
  if (!q) return true;
  const needle = q.toLowerCase();
  return fields.some((f) => f?.toLowerCase().includes(needle));
}

export function notFound(what = 'Record'): never {
  throw new MockError(404, 'not_found', `${what} not found`);
}

export function badRequest(message: string, field_errors?: Record<string, string>): never {
  throw new MockError(422, 'validation_error', message, field_errors);
}

export function conflict(code: string, message: string): never {
  throw new MockError(409, code, message);
}

export function forbidden(message = 'You do not have permission to perform this action.'): never {
  throw new MockError(403, 'forbidden', message);
}
