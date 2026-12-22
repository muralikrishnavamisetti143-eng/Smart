import { lazy } from 'react';
import { Bell, BookUser, CheckSquare, DoorOpen, Headset, Inbox, Megaphone, MessageSquareWarning, ShieldCheck, UserMinus, LifeBuoy } from 'lucide-react';
import type { AppModule } from '../types';

/** Module: ess — Employee Self-Service web portal (approvals, requests, help desk, feedback, separation, notices, directory, settings). */

const ApprovalsPage = lazy(() => import('./pages/ApprovalsPage'));
const NotificationsPage = lazy(() => import('./pages/NotificationsPage'));
const MyRequestsPage = lazy(() => import('./pages/MyRequestsPage'));
const TicketDetailPage = lazy(() => import('./pages/TicketDetailPage'));
const ResignationPage = lazy(() => import('./pages/ResignationPage'));
const DirectoryPage = lazy(() => import('./pages/DirectoryPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const HelpdeskPage = lazy(() => import('./pages/HelpdeskPages').then((m) => ({ default: m.HelpdeskPage })));
const HelpdeskNewPage = lazy(() => import('./pages/HelpdeskPages').then((m) => ({ default: m.HelpdeskNewPage })));
const HelpdeskQueuePage = lazy(() => import('./pages/HelpdeskPages').then((m) => ({ default: m.HelpdeskQueuePage })));
const FeedbackPage = lazy(() => import('./pages/FeedbackPages').then((m) => ({ default: m.FeedbackPage })));
const FeedbackNewPage = lazy(() => import('./pages/FeedbackPages').then((m) => ({ default: m.FeedbackNewPage })));
const CaseDetailPage = lazy(() => import('./pages/FeedbackPages').then((m) => ({ default: m.CaseDetailPage })));
const ComplaintsReviewPage = lazy(() => import('./pages/FeedbackPages').then((m) => ({ default: m.ComplaintsReviewPage })));
const SeparationsPage = lazy(() => import('./pages/SeparationPages').then((m) => ({ default: m.SeparationsPage })));
const SeparationDetailPage = lazy(() => import('./pages/SeparationPages').then((m) => ({ default: m.SeparationDetailPage })));
const AnnouncementsPage = lazy(() => import('./pages/AnnouncementPages').then((m) => ({ default: m.AnnouncementsPage })));
const AnnouncementDetailPage = lazy(() => import('./pages/AnnouncementPages').then((m) => ({ default: m.AnnouncementDetailPage })));
const AnnouncementsAdminPage = lazy(() => import('./pages/AnnouncementsAdminPage'));

export const essModule: AppModule = {
  id: 'ess',
  nav: [
    {
      label: 'My Workspace',
      order: 10,
      items: [
        { label: 'Approvals', path: '/approvals', icon: CheckSquare, permission: 'approvals.view' },
        { label: 'My Requests', path: '/me/requests', icon: Inbox, permission: 'self.requests.view' },
        { label: 'Help Desk', path: '/helpdesk', icon: LifeBuoy, permission: 'self.requests.view', matchPrefix: false },
        { label: 'Feedback & Complaints', path: '/feedback', icon: MessageSquareWarning, permission: 'self.requests.view', matchPrefix: false },
        { label: 'Resignation', path: '/me/resignation', icon: DoorOpen, permission: 'self.separation.create' },
        { label: 'Directory', path: '/directory', icon: BookUser, permission: 'directory.view' },
        { label: 'Announcements', path: '/announcements', icon: Megaphone, permission: 'announcements.view' },
        { label: 'Notifications', path: '/notifications', icon: Bell, permission: 'notifications.view' },
      ],
    },
    {
      label: 'People',
      order: 20,
      items: [
        { label: 'Separations', path: '/separations', icon: UserMinus, permission: 'separation.manage' },
        { label: 'Help Desk Queue', path: '/helpdesk/queue', icon: Headset, permission: 'helpdesk.agent' },
        { label: 'Complaints Review', path: '/feedback/review', icon: ShieldCheck, permission: 'complaints.review' },
      ],
    },
    {
      label: 'Administration',
      order: 70,
      items: [{ label: 'Announcements', path: '/admin/announcements', icon: Megaphone, permission: 'announcements.manage' }],
    },
  ],
  routes: [
    { path: '/approvals', element: <ApprovalsPage />, permission: 'approvals.view' },
    { path: '/notifications', element: <NotificationsPage />, permission: 'notifications.view' },
    { path: '/me/requests', element: <MyRequestsPage />, permission: 'self.requests.view' },
    { path: '/me/resignation', element: <ResignationPage />, permission: 'self.separation.create' },
    { path: '/me/settings', element: <SettingsPage /> },
    { path: '/helpdesk', element: <HelpdeskPage />, permission: 'self.requests.view' },
    { path: '/helpdesk/new', element: <HelpdeskNewPage />, permission: 'self.requests.create' },
    { path: '/helpdesk/queue', element: <HelpdeskQueuePage />, permission: 'helpdesk.agent' },
    { path: '/helpdesk/:id', element: <TicketDetailPage />, permission: ['self.requests.view', 'helpdesk.agent'] },
    { path: '/feedback', element: <FeedbackPage />, permission: 'self.requests.view' },
    { path: '/feedback/new', element: <FeedbackNewPage />, permission: 'self.requests.create' },
    { path: '/feedback/review', element: <ComplaintsReviewPage />, permission: 'complaints.review' },
    { path: '/feedback/:id', element: <CaseDetailPage />, permission: ['self.requests.view', 'complaints.review'] },
    { path: '/separations', element: <SeparationsPage />, permission: 'separation.manage' },
    { path: '/separations/:id', element: <SeparationDetailPage />, permission: ['separation.manage', 'approvals.view', 'self.separation.create'] },
    { path: '/announcements', element: <AnnouncementsPage />, permission: 'announcements.view' },
    { path: '/announcements/:id', element: <AnnouncementDetailPage />, permission: 'announcements.view' },
    { path: '/admin/announcements', element: <AnnouncementsAdminPage />, permission: 'announcements.manage' },
    { path: '/directory', element: <DirectoryPage />, permission: 'directory.view' },
  ],
};

export { BirthdaysWidget } from './components/BirthdaysWidget';
export { QuickActions } from './components/QuickActions';
