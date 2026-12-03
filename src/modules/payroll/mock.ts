/** Mock API handlers for module: payroll. Registered once by src/lib/mock/handlers/index.ts. */
import { P } from './mockData';
import { registerRunHandlers } from './mockRuns';
import { registerFinanceHandlers } from './mockFinance';

export function registerMock() {
  registerRunHandlers();
  registerFinanceHandlers();
  // Seed eagerly so pending reimbursement/travel approvals appear in the shared /approvals inbox
  // even before any payroll screen is opened.
  try {
    P.runs();
  } catch (e) {
    console.error('[mock] payroll seed failed', e);
  }
}
