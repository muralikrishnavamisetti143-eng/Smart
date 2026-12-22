import { lazy } from 'react';
import { Briefcase, CalendarClock, ClipboardCheck, ClipboardList, FileSignature, UserSearch, UsersRound } from 'lucide-react';
import type { AppModule } from '../types';

const RecruitmentDashboard = lazy(() => import('./pages/RecruitmentDashboard'));
const RequisitionsPage = lazy(() => import('./pages/RequisitionsPage'));
const RequisitionDetailPage = lazy(() => import('./pages/RequisitionDetailPage'));
const JobsPage = lazy(() => import('./pages/JobsPage'));
const JobPipelinePage = lazy(() => import('./pages/JobPipelinePage'));
const CandidatesPage = lazy(() => import('./pages/CandidatesPage'));
const CandidateProfilePage = lazy(() => import('./pages/CandidateProfilePage'));
const InterviewsPage = lazy(() => import('./pages/InterviewsPage'));
const OffersPage = lazy(() => import('./pages/OffersPage'));
const OnboardingPage = lazy(() => import('./pages/OnboardingPage'));
const OnboardingDetailPage = lazy(() => import('./pages/OnboardingDetailPage'));
const ReportsPage = lazy(() => import('./pages/ReportsPage'));
const CareersPage = lazy(() => import('./pages/portal/CareersPage'));
const JobDetailPage = lazy(() => import('./pages/portal/JobDetailPage'));
const ApplyPage = lazy(() => import('./pages/portal/ApplyPage'));
const AppliedPage = lazy(() => import('./pages/portal/AppliedPage'));
const PreboardingPage = lazy(() => import('./pages/portal/PreboardingPage'));
// HR Management → On Boarding invite link (page lives in Core HR; public routes are registered here with the other portal links).
const JoinerOnboardingPage = lazy(() => import('../core-hr/pages/public/JoinerOnboardingPage'));

// Backend: requisition list needs requisition.create/approve; candidate lists need candidate.view.
// Panel interviewers (clinical staff) use /recruitment/interviews, which lists only their assigned candidates.
const REQ_PERMS = ['recruitment.requisition.create', 'recruitment.approve_requisition'];
const CAND_PERMS = ['recruitment.view'];
const ONB_PERMS = ['onboarding.manage', 'onboarding.verify_credentials'];

/** Module: Recruitment & Onboarding (+ public job portal). */
export const recruitmentModule: AppModule = {
  id: 'recruitment',
  nav: [
    {
      label: 'People',
      order: 20,
      items: [
        { label: 'Recruitment', path: '/recruitment', icon: UsersRound, permission: 'recruitment.view', matchPrefix: false },
        { label: 'Requisitions', path: '/recruitment/requisitions', icon: ClipboardList, permission: REQ_PERMS },
        { label: 'Jobs', path: '/recruitment/jobs', icon: Briefcase, permission: 'recruitment.view' },
        { label: 'Candidates', path: '/recruitment/candidates', icon: UserSearch, permission: CAND_PERMS },
        { label: 'Interviews', path: '/recruitment/interviews', icon: CalendarClock, permission: CAND_PERMS },
        { label: 'Offers', path: '/recruitment/offers', icon: FileSignature, permission: 'recruitment.offer.manage' },
        { label: 'Onboarding', path: '/recruitment/onboarding', icon: ClipboardCheck, permission: ONB_PERMS },
      ],
    },
  ],
  routes: [
    { path: '/recruitment', element: <RecruitmentDashboard />, permission: 'recruitment.view' },
    { path: '/recruitment/requisitions', element: <RequisitionsPage />, permission: REQ_PERMS },
    { path: '/recruitment/requisitions/:id', element: <RequisitionDetailPage />, permission: REQ_PERMS },
    { path: '/recruitment/jobs', element: <JobsPage />, permission: 'recruitment.view' },
    { path: '/recruitment/jobs/:id/pipeline', element: <JobPipelinePage />, permission: CAND_PERMS },
    { path: '/recruitment/candidates', element: <CandidatesPage />, permission: CAND_PERMS },
    { path: '/recruitment/candidates/:id', element: <CandidateProfilePage />, permission: CAND_PERMS },
    { path: '/recruitment/interviews', element: <InterviewsPage />, permission: CAND_PERMS },
    { path: '/recruitment/offers', element: <OffersPage />, permission: ['recruitment.offer.manage', 'recruitment.view'] },
    { path: '/recruitment/onboarding', element: <OnboardingPage />, permission: ONB_PERMS },
    { path: '/recruitment/onboarding/:id', element: <OnboardingDetailPage />, permission: ONB_PERMS },
    { path: '/recruitment/reports', element: <ReportsPage />, permission: ['recruitment.view', 'recruitment.requisition.create'] },
  ],
  publicRoutes: [
    { path: '/careers', element: <CareersPage /> },
    { path: '/careers/onboarding/:token', element: <PreboardingPage /> },
    { path: '/join/:token', element: <JoinerOnboardingPage /> },
    { path: '/careers/:slug', element: <JobDetailPage /> },
    { path: '/careers/:slug/apply', element: <ApplyPage /> },
    { path: '/careers/:slug/applied', element: <AppliedPage /> },
  ],
};
