import { lazy } from 'react';
import { Navigate } from 'react-router-dom';
import { CalendarDays, CalendarHeart, PartyPopper } from 'lucide-react';
import { usePermissions } from '@/auth/store';
import type { AppModule } from '../types';
import { firstLeaveTab } from './components/shared';

const MyLeavePage = lazy(() => import('./pages/MyLeavePage'));
const LeaveApprovalsPage = lazy(() => import('./pages/LeaveApprovalsPage'));
const LeaveCalendarPage = lazy(() => import('./pages/LeaveCalendarPage'));
const LeaveBalancesPage = lazy(() => import('./pages/LeaveBalancesPage'));
const CompOffPage = lazy(() => import('./pages/CompOffPage'));
const EncashmentPage = lazy(() => import('./pages/EncashmentPage'));
const LeaveReportsPage = lazy(() => import('./pages/LeaveReportsPage'));
const LeavePoliciesPage = lazy(() => import('./pages/LeavePoliciesPage'));
const HolidaysPage = lazy(() => import('./pages/HolidaysPage'));

function LeaveHome() {
  const { can } = usePermissions();
  return <Navigate to={firstLeaveTab(can)} replace />;
}

const LEAVE_ANY = ['leave.view', 'leave.approve', 'leave.manage', 'leave.calendar.view', 'leave.policy.manage', 'holiday.manage'];

/** Module: Leave Management (Module 6). */
export const leaveModule: AppModule = {
  id: 'leave',
  nav: [
    {
      label: 'Time & Attendance',
      order: 30,
      items: [
        // prefix match keeps "Leave" active on all /leave/* tabs (it also lights up alongside Holidays — accepted)
        { label: 'Leave', path: '/leave', icon: CalendarDays, permission: ['leave.view', 'leave.approve'], matchPrefix: true },
        { label: 'Holidays', path: '/leave/admin/holidays', icon: PartyPopper, permission: ['holiday.manage'] },
      ],
    },
    { label: 'My Workspace', order: 10, items: [{ label: 'My Leave', path: '/me/leave', icon: CalendarHeart, permission: 'self.leave.view' }] },
  ],
  routes: [
    { path: '/me/leave', element: <MyLeavePage />, permission: 'self.leave.view' },
    { path: '/leave', element: <LeaveHome />, permission: LEAVE_ANY },
    { path: '/leave/approvals', element: <LeaveApprovalsPage />, permission: 'leave.approve' },
    { path: '/leave/calendar', element: <LeaveCalendarPage />, permission: ['leave.calendar.view', 'leave.view'] },
    { path: '/leave/balances', element: <LeaveBalancesPage />, permission: 'leave.view' },
    { path: '/leave/comp-off', element: <CompOffPage />, permission: ['leave.manage', 'leave.view'] },
    { path: '/leave/encashment', element: <EncashmentPage />, permission: 'leave.manage' },
    { path: '/leave/reports', element: <LeaveReportsPage />, permission: ['leave.view', 'reports.view'] },
    { path: '/leave/admin/policies', element: <LeavePoliciesPage />, permission: 'leave.policy.manage' },
    { path: '/leave/admin/holidays', element: <HolidaysPage />, permission: ['holiday.manage', 'leave.view'] },
  ],
};
