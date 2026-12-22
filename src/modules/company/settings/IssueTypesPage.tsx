import { TicketCategories } from './TicketCategoriesPage';

/** Company Settings → Helpdesk: issue types people pick when they raise an IT / HR / general request. */
export default function IssueTypesPage() {
  return <TicketCategories kinds={['it', 'hr', 'general']} title="Issue types" />;
}
