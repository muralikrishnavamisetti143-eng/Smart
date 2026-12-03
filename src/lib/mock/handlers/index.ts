import { registerCoreHandlers } from './core';
import { registerMock as coreHr } from '@/modules/core-hr/mock';
import { registerMock as attendance } from '@/modules/attendance/mock';
import { registerMock as roster } from '@/modules/roster/mock';
import { registerMock as leave } from '@/modules/leave/mock';
import { registerMock as payroll } from '@/modules/payroll/mock';
import { registerMock as admin } from '@/modules/admin/mock';
import { registerMock as recruitment } from '@/modules/recruitment/mock';
import { registerMock as performance } from '@/modules/performance/mock';
import { registerMock as ess } from '@/modules/ess/mock';
import { registerMock as reports } from '@/modules/reports/mock';
import { registerMock as compliance } from '@/modules/compliance/mock';

export function registerAllHandlers() {
  registerCoreHandlers();
  [coreHr, attendance, roster, leave, payroll, admin, recruitment, performance, ess, reports, compliance].forEach((r) => r());
}
