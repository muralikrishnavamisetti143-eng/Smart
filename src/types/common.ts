export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}

export interface ListParams {
  page?: number;
  page_size?: number;
  q?: string;
  sort?: string;
  [key: string]: string | number | boolean | undefined;
}

/** Consistent error envelope returned by the API. */
export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
    field_errors?: Record<string, string>;
  };
}

export type Id = string;

export interface AuditStamp {
  created_at: string;
  created_by?: string;
  updated_at?: string;
  updated_by?: string;
}
