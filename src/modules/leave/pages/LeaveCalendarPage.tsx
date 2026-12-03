import { PageHeader } from '@/components/ui';
import { LeaveTabs } from '../components/shared';
import { TeamCalendarView } from '../components/TeamCalendarView';

export default function LeaveCalendarPage() {
  return (
    <div>
      <PageHeader title="Leave" subtitle="Who is off when — plan coverage ahead. Reasons are never shown here." />
      <LeaveTabs />
      <TeamCalendarView showDepartmentFilter />
    </div>
  );
}
