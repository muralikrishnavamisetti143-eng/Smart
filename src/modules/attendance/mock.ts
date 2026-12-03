/** Mock API handlers for module: attendance (Attendance & Geo-fencing + Devices & Kiosks). Registered once by src/lib/mock/handlers/index.ts. */
import { registerAttendanceHandlers } from './mocks/attendanceHandlers';
import { registerDeviceHandlers } from './mocks/deviceHandlers';
import { ensureSeeded } from './mocks/engine';

export function registerMock() {
  registerAttendanceHandlers();
  registerDeviceHandlers();
  // Seed eagerly so attendance approvals also show in the shared /approvals inbox before any attendance screen is opened.
  try {
    ensureSeeded();
  } catch (e) {
    console.error('[mock] attendance seed failed', e);
  }
}
