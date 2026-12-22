import { lazy } from 'react';
import {
  Activity,
  AlertOctagon,
  BellRing,
  CalendarDays,
  CheckSquare,
  ClipboardCheck,
  FileBarChart,
  Fingerprint,
  Grid3x3,
  HardDrive,
  IdCard,
  LockKeyhole,
  Map as MapIcon,
  MapPin,
  MapPinned,
  MessageSquarePlus,
  MonitorSmartphone,
  ShieldAlert,
  Table2,
  Waypoints,
} from 'lucide-react';
import { env } from '@/config/env';
import type { AppModule } from '../types';

const LiveBoardPage = lazy(() => import('./pages/LiveBoardPage'));
const TeamAttendancePage = lazy(() => import('./pages/TeamAttendancePage'));
const ExceptionsPage = lazy(() => import('./pages/ExceptionsPage'));
const RegularizationsPage = lazy(() => import('./pages/RegularizationsPage'));
const GeofencesPage = lazy(() => import('./pages/GeofencesPage'));
const PolicyAttendancePage = lazy(() => import('./pages/PolicyAttendancePage'));
const WorkModesPage = lazy(() => import('./pages/WorkModesPage'));
const PunchMapPage = lazy(() => import('./pages/PunchMapPage'));
const PeriodsPage = lazy(() => import('./pages/PeriodsPage'));
const ReportsPage = lazy(() => import('./pages/ReportsPage'));
const DevicesPage = lazy(() => import('./pages/DevicesPage'));
const DeviceHealthPage = lazy(() => import('./pages/DeviceHealthPage'));
const DeviceAlertsPage = lazy(() => import('./pages/DeviceAlertsPage'));
const EnrolmentPage = lazy(() => import('./pages/EnrolmentPage'));
const CapturePage = lazy(() => import('./pages/CapturePage'));
const MyAttendancePage = lazy(() => import('./pages/MyAttendancePage'));
const KioskPage = lazy(() => import('./pages/KioskPage'));
const GeoPoliciesPage = lazy(() => import('./pages/GeoPoliciesPage'));
const GeoPolicyWizard = lazy(() => import('./pages/GeoPolicyWizard'));
const GeoApprovalsPage = lazy(() => import('./pages/GeoApprovalsPage'));
const MyGeoRequestsPage = lazy(() => import('./pages/MyGeoRequestsPage'));
const GeoReportsPage = lazy(() => import('./pages/GeoReportsPage'));
const MonthlyAttendancePage = lazy(() => import('./pages/MonthlyAttendancePage'));

const P = {
  view: 'attendance.view',
  live: 'attendance.live',
  edit: 'attendance.edit',
  geofence: 'attendance.geofence.manage',
  lock: 'attendance.lock',
  approve: 'attendance.regularization.approve',
  devView: 'devices.view',
  devManage: 'devices.manage',
};

/** Module: Attendance & Geo-fencing (spec 03) + Attendance Devices & Kiosks (spec 04). */
export const attendanceModule: AppModule = {
  id: 'attendance',
  nav: [
    {
      label: 'My Workspace',
      order: 10,
      items: [
        { label: 'My Attendance', path: '/me/attendance', icon: Fingerprint, permission: ['self.attendance.view', 'self.attendance.punch'] },
        ...(env.useMockApi ? [] : [{ label: 'My Geo Requests', path: '/attendance/my-requests', icon: MessageSquarePlus, permission: ['self.attendance.view', 'self.attendance.punch'] }]),
      ],
    },
    {
      label: 'Time & Attendance',
      order: 30,
      items: [
        { label: 'Attendance View', path: '/attendance/team', icon: Grid3x3, permission: P.view },
        // Geo attendance (real backend only)
        ...(env.useMockApi
          ? []
          : [
              { label: 'Geo Policies', path: '/attendance/geo-policies', icon: MapPin, permission: [P.geofence, P.edit, P.view] },
              { label: 'Policy Attendance', path: '/attendance/policy', icon: Waypoints, permission: P.view },
              { label: 'Geo Approvals', path: '/attendance/geo-approvals', icon: CheckSquare, permission: [P.approve, P.view] },
              { label: 'Geo Reports', path: '/attendance/geo-reports', icon: Table2, permission: P.view },
              { label: 'Monthly Attendance', path: '/attendance/monthly', icon: CalendarDays, permission: P.view },
            ]),
        { label: 'Live Board', path: '/attendance/live', icon: Activity, permission: P.live },
        { label: 'Exceptions', path: '/attendance/exceptions', icon: AlertOctagon, permission: [P.live, P.view] },
        { label: 'Regularisations', path: '/attendance/regularizations', icon: ClipboardCheck, permission: [P.approve, P.view] },
        { label: 'Punch Map', path: '/attendance/map', icon: MapIcon, permission: ['attendance.correct', P.geofence] },
        { label: 'Geo-fences', path: '/attendance/geofences', icon: MapPinned, permission: P.geofence },
        { label: 'Work Modes', path: '/attendance/work-modes', icon: Waypoints, permission: [P.edit, P.geofence] },
        { label: 'Attendance Periods', path: '/attendance/periods', icon: LockKeyhole, permission: P.lock },
        { label: 'Attendance Reports', path: '/attendance/reports', icon: FileBarChart, permission: P.view },
        { label: 'Devices', path: '/devices', icon: MonitorSmartphone, permission: P.devView, matchPrefix: false },
        { label: 'Device Health', path: '/devices/health', icon: HardDrive, permission: P.devView },
        { label: 'Device Alerts', path: '/devices/alerts', icon: BellRing, permission: P.devView },
        { label: 'Enrolment & Cards', path: '/enrolment', icon: IdCard, permission: P.devView },
        { label: 'Capture Quarantine', path: '/capture/quarantine', icon: ShieldAlert, permission: P.devView },
      ],
    },
  ],
  routes: [
    { path: '/me/attendance', element: <MyAttendancePage />, permission: ['self.attendance.view', 'self.attendance.punch'] },
    { path: '/attendance', element: <TeamAttendancePage />, permission: P.view },
    { path: '/attendance/live', element: <LiveBoardPage />, permission: P.live },
    ...(env.useMockApi
      ? []
      : [
          { path: '/attendance/policy', element: <PolicyAttendancePage />, permission: P.view },
          { path: '/attendance/geo-policies', element: <GeoPoliciesPage />, permission: [P.geofence, P.edit, P.view] },
          { path: '/attendance/geo-policies/new', element: <GeoPolicyWizard />, permission: [P.geofence, P.edit] },
          { path: '/attendance/geo-policies/:id/edit', element: <GeoPolicyWizard />, permission: [P.geofence, P.edit] },
          { path: '/attendance/geo-approvals', element: <GeoApprovalsPage />, permission: [P.approve, P.view] },
          { path: '/attendance/geo-reports', element: <GeoReportsPage />, permission: P.view },
          { path: '/attendance/monthly', element: <MonthlyAttendancePage />, permission: P.view },
          { path: '/attendance/my-requests', element: <MyGeoRequestsPage />, permission: ['self.attendance.view', 'self.attendance.punch'] },
        ]),
    { path: '/attendance/team', element: <TeamAttendancePage />, permission: P.view },
    { path: '/attendance/exceptions', element: <ExceptionsPage />, permission: [P.live, P.view] },
    { path: '/attendance/regularizations', element: <RegularizationsPage />, permission: [P.approve, P.view] },
    { path: '/attendance/map', element: <PunchMapPage />, permission: ['attendance.correct', P.geofence] },
    { path: '/attendance/geofences', element: <GeofencesPage />, permission: P.geofence },
    { path: '/attendance/work-modes', element: <WorkModesPage />, permission: [P.edit, P.geofence] },
    { path: '/attendance/periods', element: <PeriodsPage />, permission: P.lock },
    { path: '/attendance/reports', element: <ReportsPage />, permission: P.view },
    { path: '/attendance/devices', element: <DeviceHealthPage />, permission: P.devView },
    { path: '/devices', element: <DevicesPage />, permission: P.devView },
    { path: '/devices/health', element: <DeviceHealthPage />, permission: P.devView },
    { path: '/devices/alerts', element: <DeviceAlertsPage />, permission: P.devView },
    { path: '/enrolment', element: <EnrolmentPage />, permission: P.devView },
    { path: '/capture/quarantine', element: <CapturePage />, permission: P.devView },
  ],
  publicRoutes: [{ path: '/kiosk', element: <KioskPage /> }],
};

