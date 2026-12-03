/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_APP_NAME: string;
  readonly VITE_APP_ENV: string;
  readonly VITE_API_BASE_URL: string;
  readonly VITE_API_TIMEOUT_MS: string;
  readonly VITE_USE_MOCK_API: string;
  readonly VITE_SHOW_DEMO_LOGINS?: string;
  readonly VITE_DEFAULT_TIMEZONE: string;
  readonly VITE_DEFAULT_CURRENCY: string;
  readonly VITE_DEFAULT_LOCALE: string;
  readonly VITE_SESSION_IDLE_TIMEOUT_MIN: string;
  readonly VITE_MAP_TILE_URL: string;
  readonly VITE_MAP_ATTRIBUTION: string;
  readonly VITE_MAX_UPLOAD_MB: string;
  readonly VITE_ALLOWED_UPLOAD_TYPES: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
