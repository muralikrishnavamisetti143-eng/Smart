import { lazy } from 'react';
import { Award, ClipboardCheck, GraduationCap, MessageSquare, RefreshCcw, Scale, Target, TrendingUp, UserCheck } from 'lucide-react';
import type { AppModule } from '../types';

const PerformanceDashboard = lazy(() => import('./pages/PerformanceDashboard'));
const CyclesPage = lazy(() => import('./pages/CyclesPage'));
const GoalsPage = lazy(() => import('./pages/GoalsPage'));
const AppraisalsPage = lazy(() => import('./pages/AppraisalsPage'));
const AppraisalDetailPage = lazy(() => import('./pages/AppraisalDetailPage'));
const CalibrationPage = lazy(() => import('./pages/CalibrationPage'));
const ProbationPage = lazy(() => import('./pages/ProbationPage'));
const TrainingPage = lazy(() => import('./pages/TrainingPage'));
const OutcomesPage = lazy(() => import('./pages/OutcomesPage'));
const MyGoalsPage = lazy(() => import('./pages/MyGoalsPage'));
const MyAppraisalPage = lazy(() => import('./pages/MyAppraisalPage'));
const MyTrainingPage = lazy(() => import('./pages/MyTrainingPage'));
const MyFeedbackPage = lazy(() => import('./pages/MyFeedbackPage'));

const VIEW = 'performance.view';
const TRAINING = ['training.manage', 'performance.view'];

/** Module 9 — Performance Management. */
export const performanceModule: AppModule = {
  id: 'performance',
  nav: [
    {
      label: 'My Workspace',
      order: 10,
      items: [
        { label: 'My Goals', path: '/me/goals', icon: Target, permission: 'self.performance.view' },
        { label: 'My Appraisal', path: '/me/appraisal', icon: ClipboardCheck, permission: 'self.performance.view' },
        { label: 'My Training', path: '/me/training', icon: GraduationCap, permission: 'self.training.view' },
        { label: '360 Feedback', path: '/me/feedback', icon: MessageSquare, permission: 'self.performance.view' },
      ],
    },
    {
      label: 'People',
      order: 20,
      items: [
        { label: 'Performance', path: '/performance', icon: TrendingUp, permission: VIEW, matchPrefix: false },
        { label: 'Cycles', path: '/performance/cycles', icon: RefreshCcw, permission: VIEW },
        { label: 'Goals', path: '/performance/goals', icon: Target, permission: VIEW },
        { label: 'Appraisals', path: '/performance/appraisals', icon: ClipboardCheck, permission: VIEW },
        { label: 'Calibration', path: '/performance/calibration', icon: Scale, permission: ['performance.calibrate', VIEW] },
        { label: 'Probation', path: '/performance/probation', icon: UserCheck, permission: VIEW },
        { label: 'Training', path: '/performance/training', icon: GraduationCap, permission: TRAINING },
        { label: 'Outcomes', path: '/performance/outcomes', icon: Award, permission: ['performance.manage', 'performance.review.manager'] },
      ],
    },
  ],
  routes: [
    { path: '/performance', element: <PerformanceDashboard />, permission: [VIEW, 'training.manage'] },
    { path: '/performance/cycles', element: <CyclesPage />, permission: VIEW },
    { path: '/performance/goals', element: <GoalsPage />, permission: VIEW },
    { path: '/performance/appraisals', element: <AppraisalsPage />, permission: [VIEW, 'performance.review.manager'] },
    { path: '/performance/appraisals/:id', element: <AppraisalDetailPage />, permission: [VIEW, 'self.performance.view'] },
    { path: '/performance/calibration', element: <CalibrationPage />, permission: ['performance.calibrate', VIEW] },
    { path: '/performance/probation', element: <ProbationPage />, permission: [VIEW, 'performance.manage'] },
    { path: '/performance/training', element: <TrainingPage />, permission: TRAINING },
    { path: '/performance/outcomes', element: <OutcomesPage />, permission: ['performance.manage', 'performance.review.manager'] },
    { path: '/me/goals', element: <MyGoalsPage />, permission: 'self.performance.view' },
    { path: '/me/appraisal', element: <MyAppraisalPage />, permission: 'self.performance.view' },
    { path: '/me/training', element: <MyTrainingPage />, permission: 'self.training.view' },
    { path: '/me/feedback', element: <MyFeedbackPage />, permission: 'self.performance.view' },
  ],
};
