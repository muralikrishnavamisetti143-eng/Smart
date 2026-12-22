import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import 'leaflet/dist/leaflet.css';
import './index.css';
import App from './App';
import { useAuth } from './auth/store';
import { rememberCompanyFromUrl } from './lib/http';
import { applyBrand } from './lib/theme';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: (count, err: any) => count < 2 && ![401, 403, 404, 422].includes(err?.response?.status),
      refetchOnWindowFocus: false,
    },
  },
});

// Never let one user's cached data show to the next user on the same tab.
useAuth.subscribe((state, prev) => {
  if (state.user?.id !== prev.user?.id) queryClient.clear();
});

// Company colour, also when the session is restored after a reload.
applyBrand(useAuth.getState().user?.company?.branding.color, useAuth.getState().user?.company?.branding.secondary_color ?? null);
useAuth.subscribe((s, prev) => {
  const b = s.user?.company?.branding;
  const p = prev.user?.company?.branding;
  if (b?.color !== p?.color || b?.secondary_color !== p?.secondary_color) applyBrand(b?.color, b?.secondary_color ?? null);
});
rememberCompanyFromUrl();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
      <Toaster position="top-right" richColors closeButton />
    </QueryClientProvider>
  </React.StrictMode>,
);
