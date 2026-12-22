import { TicketCategories } from './TicketCategoriesPage';

/** Company Settings → Helpdesk: categories for employee complaints, feedback and suggestions. */
export default function FeedbackCategoriesPage() {
  return <TicketCategories kinds={['complaint', 'feedback']} title="Employee feedback categories" />;
}
