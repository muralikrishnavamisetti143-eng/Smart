import { useState } from 'react';
import { Link } from 'react-router-dom';
import { BookUser, Building, Lock, Mail, MapPin, Phone, Smartphone, UserRound } from 'lucide-react';
import { Avatar, Card, EmptyState, ErrorState, PageHeader, SearchInput, Skeleton } from '@/components/ui';
import { Can } from '@/auth/guards';
import { apiErrorMessage } from '@/lib/http';
import { useDirectors } from '../api';
import type { DirectorContact, DirectorField } from '../types';

function Row({ icon: Icon, label, value, hidden, href }: { icon: typeof Mail; label: string; value: string | null; hidden: boolean; href?: string }) {
  if (hidden)
    return (
      <div className="flex items-center gap-2 text-xs text-ink-muted">
        <Lock className="h-3.5 w-3.5" aria-hidden />
        <span>{label} restricted</span>
      </div>
    );
  if (!value) return null;
  return (
    <div className="flex items-center gap-2 text-sm text-ink-soft">
      <Icon className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden />
      <span className="sr-only">{label}:</span>
      {href ? (
        <a href={href} className="truncate text-brand-700 hover:underline">
          {value}
        </a>
      ) : (
        <span className="truncate">{value}</span>
      )}
    </div>
  );
}

function ContactCard({ d }: { d: DirectorContact }) {
  const hid = (f: DirectorField) => d.hidden_fields?.includes(f) ?? false;
  return (
    <Card>
      <div className="flex items-start gap-3">
        <Avatar name={d.name.replace(/^(Dr\.|Mr\.|Ms\.|Mrs\.)\s*/, '')} size="lg" />
        <div className="min-w-0">
          <p className="font-semibold text-ink">{d.name}</p>
          <p className="text-sm text-ink-soft">{d.designation}</p>
          <p className="mt-0.5 flex items-center gap-1 text-xs text-ink-muted">
            <Building className="h-3 w-3" aria-hidden /> {d.company}
            {d.department && ` · ${d.department}`}
          </p>
        </div>
      </div>
      <div className="mt-4 space-y-1.5">
        <Row icon={Mail} label="Email" value={d.official_email} hidden={hid('official_email')} href={d.official_email ? `mailto:${d.official_email}` : undefined} />
        <Row icon={Phone} label="Office phone" value={d.official_phone} hidden={hid('official_phone')} href={d.official_phone ? `tel:${d.official_phone.replace(/\s/g, '')}` : undefined} />
        <Row icon={Smartphone} label="Mobile" value={d.mobile} hidden={hid('mobile')} href={d.mobile ? `tel:${d.mobile.replace(/\s/g, '')}` : undefined} />
        <Row icon={MapPin} label="Office" value={d.office_location} hidden={hid('office_location')} />
        <Row icon={UserRound} label="Assistant" value={d.assistant} hidden={hid('assistant')} />
        {d.notes && !hid('notes') && <p className="mt-2 rounded-md bg-slate-50 p-2 text-xs text-ink-soft">{d.notes}</p>}
      </div>
    </Card>
  );
}

/** Read-only directory for permitted staff (fields filtered server-side by role). */
export default function DirectorsDirectoryPage() {
  const [q, setQ] = useState('');
  const { data, isLoading, error, refetch } = useDirectors({ q: q || undefined });
  return (
    <div>
      <PageHeader
        title="Directors directory"
        subtitle="Official contacts of the group's directors. Some details are visible only to certain roles."
        actions={
          <Can permission="admin.directors.manage">
            <Link to="/admin/directors" className="text-sm font-medium text-brand-700 hover:underline">
              Manage contacts
            </Link>
          </Can>
        }
      />
      <SearchInput value={q} onChange={setQ} placeholder="Search by name, designation or company" className="mb-4 max-w-md" />
      {error ? (
        <Card>
          <ErrorState message={apiErrorMessage(error)} onRetry={() => refetch()} />
        </Card>
      ) : isLoading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-48" />
          ))}
        </div>
      ) : !data?.items.length ? (
        <Card>
          <EmptyState icon={BookUser} title={q ? 'No directors match your search' : 'No director contacts available'} description={q ? 'Try a different name or designation.' : 'Contacts appear here once an administrator publishes them.'} />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {data.items.map((d) => (
            <ContactCard key={d.id} d={d} />
          ))}
        </div>
      )}
    </div>
  );
}
