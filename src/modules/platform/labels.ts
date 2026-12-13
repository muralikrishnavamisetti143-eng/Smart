import { titleCase } from '@/lib/utils';

const ACTIONS: Record<string, string> = {
  login: 'Signed in',
  'password.change': 'Changed own password',
  'company.create': 'Company created',
  'company.update': 'Company or modules changed',
  'company.suspend': 'Company suspended',
  'company.activate': 'Company activated',
  'company.reset_admin_password': 'Administrator password reset',
  'subscription.update': 'Subscription changed',
  'payment.record': 'Payment recorded',
  'request.approve': 'Employee limit request approved',
  'request.decline': 'Employee limit request declined',
  'plan.create': 'Plan created',
  'plan.update': 'Plan changed',
  'settings.update': 'Billing settings changed',
  'admin.create': 'Super Admin added',
  'admin.status': 'Super Admin access changed',
};

export const actionLabel = (a: string) => ACTIONS[a] ?? titleCase(a.replace(/\./g, ' '));
