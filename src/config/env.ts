/** Typed, defaulted access to VITE_* environment variables. Import `env` instead of touching import.meta.env. */
const e = import.meta.env;

export const env = {
  appName: e.VITE_APP_NAME || 'Hospital HRMS',
  appEnv: e.VITE_APP_ENV || 'development',
  apiBaseUrl: e.VITE_API_BASE_URL || 'http://localhost:8000/api/v1',
  apiTimeoutMs: Number(e.VITE_API_TIMEOUT_MS || 20000),
  useMockApi: (e.VITE_USE_MOCK_API ?? 'true') === 'true',
  /** Show the one-click demo account buttons on the login page (dev/demo only — turn off in production). */
  showDemoLogins: (e.VITE_SHOW_DEMO_LOGINS ?? (e.VITE_USE_MOCK_API ?? 'true')) === 'true',
  timezone: e.VITE_DEFAULT_TIMEZONE || 'Asia/Kolkata',
  currency: e.VITE_DEFAULT_CURRENCY || 'INR',
  locale: e.VITE_DEFAULT_LOCALE || 'en-IN',
  sessionIdleTimeoutMin: Number(e.VITE_SESSION_IDLE_TIMEOUT_MIN || 30),
  mapTileUrl: e.VITE_MAP_TILE_URL || 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
  mapAttribution: e.VITE_MAP_ATTRIBUTION || '&copy; OpenStreetMap contributors',
  maxUploadMb: Number(e.VITE_MAX_UPLOAD_MB || 10),
  allowedUploadTypes: (e.VITE_ALLOWED_UPLOAD_TYPES || '.pdf,.jpg,.jpeg,.png').split(','),
} as const;
