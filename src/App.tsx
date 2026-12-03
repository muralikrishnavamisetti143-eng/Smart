import { Suspense } from 'react';
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router-dom';
import { modules } from '@/modules/registry';
import { AppLayout } from '@/layouts/AppLayout';
import { RequireAuth, RequirePermission } from '@/auth/guards';
import { LoginPage } from '@/pages/auth/LoginPage';
import { ForgotPasswordPage } from '@/pages/auth/ForgotPasswordPage';
import { NotFoundPage } from '@/pages/NotFoundPage';
import { Spinner } from '@/components/ui';

const Loading = () => (
  <div className="flex h-64 items-center justify-center">
    <Spinner />
  </div>
);

const appRoutes = modules.flatMap((m) => m.routes);
const publicRoutes = modules.flatMap((m) => m.publicRoutes ?? []);
const hasHome = appRoutes.some((r) => r.path === '/');

const router = createBrowserRouter([
  { path: '/login', element: <LoginPage /> },
  { path: '/forgot-password', element: <ForgotPasswordPage /> },
  ...publicRoutes.map((r) => ({ path: r.path, element: <Suspense fallback={<Loading />}>{r.element}</Suspense> })),
  {
    path: '/',
    element: (
      <RequireAuth>
        <AppLayout />
      </RequireAuth>
    ),
    children: [
      ...(hasHome ? [] : [{ index: true, element: <Navigate to="/me/profile" replace /> }]),
      ...appRoutes.map((r) =>
        r.path === '/'
          ? {
              index: true as const,
              element: (
                <RequirePermission permission={r.permission}>
                  <Suspense fallback={<Loading />}>{r.element}</Suspense>
                </RequirePermission>
              ),
            }
          : {
              path: r.path.replace(/^\//, ''),
              element: (
                <RequirePermission permission={r.permission}>
                  <Suspense fallback={<Loading />}>{r.element}</Suspense>
                </RequirePermission>
              ),
            },
      ),
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]);

export default function App() {
  return <RouterProvider router={router} />;
}
