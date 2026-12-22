import { lazy } from 'react';
import { BarChart3, Calculator, ClipboardList, FileText, HandCoins, Landmark, LayoutDashboard, Layers, PlayCircle, Plane, Receipt, Rocket, Scale, SlidersHorizontal } from 'lucide-react';
import type { AppModule } from '../types';

const PayrollDashboard = lazy(() => import('./pages/PayrollDashboard'));
const RunsList = lazy(() => import('./pages/RunsList'));
const RunDetail = lazy(() => import('./pages/RunDetail'));
const SalarySetup = lazy(() => import('./pages/SalarySetup'));
const CompensationPage = lazy(() => import('./pages/CompensationPage'));
const EmployeeSalaryPage = lazy(() => import('./pages/EmployeeSalaryPage'));
const StatutoryPage = lazy(() => import('./pages/StatutoryPage'));
const LoansPage = lazy(() => import('./pages/LoansPage'));
const FnfList = lazy(() => import('./pages/FnfPages').then((m) => ({ default: m.FnfList })));
const FnfDetail = lazy(() => import('./pages/FnfPages').then((m) => ({ default: m.FnfDetail })));
const ReimbursementsQueue = lazy(() => import('./pages/ReimbursementsQueue'));
const MyClaims = lazy(() => import('./pages/MyClaims'));
const TravelQueue = lazy(() => import('./pages/TravelPages').then((m) => ({ default: m.TravelQueue })));
const MyTravel = lazy(() => import('./pages/TravelPages').then((m) => ({ default: m.MyTravel })));
const MyTravelDetail = lazy(() => import('./pages/TravelPages').then((m) => ({ default: m.MyTravelDetail })));
const AllowancesPage = lazy(() => import('./pages/AllowancesPage'));
const BankVerificationPage = lazy(() => import('./pages/BankPages').then((m) => ({ default: m.BankVerificationPage })));
const MyBankDetails = lazy(() => import('./pages/BankPages').then((m) => ({ default: m.MyBankDetails })));
const MyPayslips = lazy(() => import('./pages/PayslipPages').then((m) => ({ default: m.MyPayslips })));
const PayslipDetail = lazy(() => import('./pages/PayslipPages').then((m) => ({ default: m.PayslipDetail })));
const ReportsPage = lazy(() => import('./pages/ReportsPage'));
const BatchesPage = lazy(() => import('./pages/BatchesPage'));
const RunPayrollPage = lazy(() => import('./pages/RunPayrollPage'));
const RunProcessPage = lazy(() => import('./pages/RunProcessPage'));
const PayrollSummaryPage = lazy(() => import('./pages/PayrollSummaryPage'));

const RUN_PERMS = ['payroll.run', 'payroll.approve', 'payroll.lock', 'payroll.disburse'];
const SETUP = ['payroll.view', 'payroll.structure.manage'];

/** Module: payroll — Payroll & Finance (payroll, salary setup, statutory, loans, F&F, reimbursements, travel, allowances, bank). */
export const payrollModule: AppModule = {
  id: 'payroll',
  nav: [
    {
      label: 'Payroll & Finance',
      order: 40,
      items: [
        { label: 'Payroll', path: '/payroll', icon: LayoutDashboard, permission: 'payroll.view', matchPrefix: false },
        { label: 'Run payroll', path: '/payroll/run', icon: Rocket, permission: 'payroll.run' },
        { label: 'Payroll summary', path: '/payroll/summary', icon: ClipboardList, permission: 'payroll.view' },
        { label: 'Payroll batches', path: '/payroll/batches', icon: Layers, permission: 'payroll.structure.manage' },
        { label: 'Runs & approval', path: '/payroll/runs', icon: PlayCircle, permission: 'payroll.view' },
        { label: 'Salary Setup', path: '/payroll/salary-setup', icon: SlidersHorizontal, permission: SETUP },
        { label: 'Statutory', path: '/payroll/statutory', icon: Scale, permission: ['payroll.view', 'payroll.statutory.manage'] },
        { label: 'Loans', path: '/payroll/loans', icon: HandCoins, permission: ['payroll.loans.manage', 'payroll.approve', 'payroll.fnf'] },
        { label: 'Reimbursements', path: '/payroll/reimbursements', icon: Receipt, permission: ['reimbursement.review', 'reimbursement.pay'] },
        { label: 'Travel', path: '/payroll/travel', icon: Plane, permission: 'travel.settle' },
        { label: 'Allowances', path: '/payroll/allowances', icon: Calculator, permission: 'allowance.manage' },
        { label: 'Bank Verification', path: '/payroll/bank-verification', icon: Landmark, permission: ['payroll.bank.view', 'payroll.bank.verify'] },
        { label: 'Reports', path: '/payroll/reports', icon: BarChart3, permission: 'payroll.view' },
      ],
    },
    {
      label: 'My Workspace',
      order: 10,
      items: [
        { label: 'My Payslips', path: '/me/payslips', icon: FileText, permission: 'self.payslip.view' },
        { label: 'My Claims', path: '/me/reimbursements', icon: Receipt, permission: 'self.reimbursement.create' },
        { label: 'My Travel', path: '/me/travel', icon: Plane, permission: 'self.travel.create' },
        { label: 'Bank Details', path: '/me/bank-details', icon: Landmark, permission: 'self.payslip.view' },
      ],
    },
  ],
  routes: [
    { path: '/payroll', element: <PayrollDashboard />, permission: 'payroll.view' },
    { path: '/payroll/run', element: <RunPayrollPage />, permission: 'payroll.run' },
    { path: '/payroll/process/:id', element: <RunProcessPage />, permission: 'payroll.view' },
    { path: '/payroll/summary', element: <PayrollSummaryPage />, permission: 'payroll.view' },
    { path: '/payroll/batches', element: <BatchesPage />, permission: ['payroll.structure.manage', 'payroll.view'] },
    { path: '/payroll/runs', element: <RunsList />, permission: 'payroll.view' },
    { path: '/payroll/runs/:id', element: <RunDetail />, permission: 'payroll.view' },
    { path: '/payroll/runs/:id/:tab', element: <RunDetail />, permission: 'payroll.view' },
    { path: '/payroll/salary-setup', element: <SalarySetup />, permission: SETUP },
    { path: '/payroll/components', element: <SalarySetup initialTab="components" />, permission: SETUP },
    { path: '/payroll/structures', element: <SalarySetup initialTab="structures" />, permission: SETUP },
    { path: '/payroll/compensation', element: <CompensationPage />, permission: 'payroll.structure.manage' },
    { path: '/payroll/employees/:id/salary', element: <EmployeeSalaryPage />, permission: ['payroll.structure.manage', ...RUN_PERMS] },
    { path: '/payroll/statutory', element: <StatutoryPage />, permission: ['payroll.view', 'payroll.statutory.manage'] },
    { path: '/payroll/loans', element: <LoansPage />, permission: ['payroll.loans.manage', 'payroll.approve', 'payroll.fnf'] },
    { path: '/payroll/fnf', element: <FnfList />, permission: 'payroll.fnf' },
    { path: '/payroll/fnf/:employeeId', element: <FnfDetail />, permission: 'payroll.fnf' },
    { path: '/payroll/reimbursements', element: <ReimbursementsQueue />, permission: ['reimbursement.review', 'reimbursement.pay', 'approvals.decide'] },
    { path: '/payroll/travel', element: <TravelQueue />, permission: ['travel.settle', 'approvals.decide'] },
    { path: '/payroll/allowances', element: <AllowancesPage />, permission: ['allowance.manage', 'payroll.view'] },
    { path: '/payroll/bank-verification', element: <BankVerificationPage />, permission: ['payroll.bank.view', 'payroll.bank.verify'] },
    { path: '/payroll/reports', element: <ReportsPage />, permission: ['payroll.view'] },
    { path: '/payroll/payslips/:id', element: <PayslipDetail />, permission: RUN_PERMS },
    { path: '/me/payslips', element: <MyPayslips />, permission: 'self.payslip.view' },
    { path: '/me/payslips/:id', element: <PayslipDetail />, permission: 'self.payslip.view' },
    { path: '/me/reimbursements', element: <MyClaims />, permission: 'self.reimbursement.create' },
    { path: '/me/travel', element: <MyTravel />, permission: 'self.travel.create' },
    { path: '/me/travel/:id', element: <MyTravelDetail />, permission: 'self.travel.create' },
    { path: '/me/bank-details', element: <MyBankDetails />, permission: 'self.payslip.view' },
  ],
};
