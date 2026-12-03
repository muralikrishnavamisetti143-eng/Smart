import { CalendarClock, CalendarRange, Settings2 } from 'lucide-react';
import type { AppModule } from '../types';
import { MyRosterPage } from './pages/MyRosterPage';
import { OnCallPage } from './pages/OnCallPage';
import { OpenShiftsPage } from './pages/OpenShiftsPage';
import { RosterBuilderPage } from './pages/RosterBuilderPage';
import { RosterListPage } from './pages/RosterListPage';
import { ShiftRulesPage } from './pages/ShiftRulesPage';
import { SwapsPage } from './pages/SwapsPage';

/** Module 5 — Flexible Shift & Roster Management. */
export const rosterModule: AppModule = {
  id: 'roster',
  nav: [
    {
      label: 'Time & Attendance',
      order: 30,
      items: [
        { label: 'Roster', path: '/roster', icon: CalendarRange, permission: 'roster.view' },
        { label: 'Shifts & Rules', path: '/shift-rules', icon: Settings2, permission: ['shift.manage', 'roster.rules.manage', 'roster.view'] },
      ],
    },
    {
      label: 'My Workspace',
      order: 10,
      items: [{ label: 'My Roster', path: '/me/roster', icon: CalendarClock, permission: 'self.roster.view' }],
    },
  ],
  routes: [
    { path: '/roster', element: <RosterListPage />, permission: 'roster.view' },
    { path: '/roster/swaps', element: <SwapsPage />, permission: ['roster.swap.approve', 'roster.view'] },
    { path: '/roster/open-shifts', element: <OpenShiftsPage />, permission: ['roster.openshift.manage', 'roster.view'] },
    { path: '/roster/on-call', element: <OnCallPage />, permission: 'roster.view' },
    { path: '/roster/:id', element: <RosterBuilderPage />, permission: 'roster.view' },
    { path: '/shift-rules', element: <ShiftRulesPage />, permission: ['shift.manage', 'roster.rules.manage', 'roster.view'] },
    { path: '/me/roster', element: <MyRosterPage />, permission: 'self.roster.view' },
  ],
};
