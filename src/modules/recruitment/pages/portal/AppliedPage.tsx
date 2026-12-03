import { Link, useLocation } from 'react-router-dom';
import { CheckCircle2 } from 'lucide-react';
import { Button, Card } from '@/components/ui';
import { PortalLayout } from './PortalLayout';

export default function AppliedPage() {
  const state = useLocation().state as { reference?: string; job_title?: string } | null;
  return (
    <PortalLayout>
      <Card className="mx-auto max-w-lg text-center">
        <CheckCircle2 className="mx-auto h-14 w-14 text-emerald-500" aria-hidden />
        <h1 className="mt-4 text-xl font-semibold text-ink">Application received</h1>
        <p className="mt-2 text-sm text-ink-soft">
          Thank you for applying{state?.job_title ? ` for ${state.job_title}` : ''}. Our recruitment team will review your application and contact you by email if you are shortlisted.
        </p>
        {state?.reference && (
          <p className="mt-4 text-sm text-ink-muted">
            Your reference: <span className="font-mono font-semibold text-ink">{state.reference}</span>
          </p>
        )}
        <p className="mt-4 text-xs text-ink-muted">A confirmation email is on its way. Please check your spam folder if you don't see it.</p>
        <Link to="/careers" className="mt-6 inline-block">
          <Button variant="outline">See other openings</Button>
        </Link>
      </Card>
    </PortalLayout>
  );
}
