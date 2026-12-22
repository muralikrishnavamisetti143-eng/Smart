import { lazy, Suspense } from 'react';
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router-dom';
import { modules } from '@/modules/registry';
import { AppLayout } from '@/layouts/AppLayout';
import { Can, RequireAuth, RequirePermission } from '@/auth/guards';
import { LoginPage } from '@/pages/auth/LoginPage';
import { ForgotPasswordPage } from '@/pages/auth/ForgotPasswordPage';
import { ChangePasswordPage } from '@/pages/auth/ChangePasswordPage';
import { AcceptInvitePage } from '@/pages/auth/AcceptInvitePage';
import { NotFoundPage } from '@/pages/NotFoundPage';
import { Spinner } from '@/components/ui';

const Loading = () => (
  <div className="flex h-64 items-center justify-center">
    <Spinner />
  </div>
);

const GuidePage = lazy(() => import('@/modules/guide/GuidePage'));

const appRoutes = modules.flatMap((m) => m.routes);
const publicRoutes = modules.flatMap((m) => m.publicRoutes ?? []);
const hasHome = appRoutes.some((r) => r.path === '/');

const router = createBrowserRouter([
  { path: '/login', element: <LoginPage /> },
  { path: '/forgot-password', element: <ForgotPasswordPage /> },
  { path: '/change-password', element: <ChangePasswordPage /> },
  { path: '/accept-invite/:token', element: <AcceptInvitePage /> },
  { path: '/guide', element: <Suspense fallback={<Loading />}><GuidePage /></Suspense> },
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
              // A company may block dashboards and reports for a role: those users land on Account Info instead of an error.
              element: (
                <Can permission={r.permission} fallback={<Navigate to="/account" replace />}>
                  <Suspense fallback={<Loading />}>{r.element}</Suspense>
                </Can>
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
