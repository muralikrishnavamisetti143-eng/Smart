/**
 * Central module registry. Each module owns its folder (src/modules/<id>/) and exports
 * an AppModule (routes + sidebar). Order here does not matter — sidebar sections sort by `order`.
 */
import type { AppModule } from './types';
import { reportsModule } from './reports';
import { coreHrModule } from './core-hr';
import { attendanceModule } from './attendance';
import { rosterModule } from './roster';
import { leaveModule } from './leave';
import { payrollModule } from './payroll';
import { adminModule } from './admin';
import { recruitmentModule } from './recruitment';
import { performanceModule } from './performance';
import { essModule } from './ess';
import { complianceModule } from './compliance';

export const modules: AppModule[] = [
  reportsModule,
  essModule,
  coreHrModule,
  attendanceModule,
  rosterModule,
  leaveModule,
  payrollModule,
  recruitmentModule,
  performanceModule,
  complianceModule,
  adminModule,
];
