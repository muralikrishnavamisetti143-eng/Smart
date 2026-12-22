import { Suspense } from 'react';
import { NavLink, useNavigate, useParams } from 'react-router-dom';
import { usePermissions } from '@/auth/store';
import { pathAvailable } from '@/auth/modules';
import { Forbidden } from '@/auth/guards';
import { Card, Skeleton } from '@/components/ui';
import { cn } from '@/lib/utils';
import { SETTINGS_TABS } from '../sections';

export default function CompanySettingsPage() {
  const { can, user } = usePermissions();
  const params = useParams();
  const navigate = useNavigate();
  const tabs = SETTINGS_TABS.map((t) => ({ ...t, items: t.items.filter((i) => can(i.permission) && pathAvailable(i.path, user?.modules)) })).filter((t) => t.items.length);
  const tab = tabs.find((t) => t.key === params.tab) ?? (params.tab ? undefined : tabs[0]);
  const item = tab && (tab.items.find((i) => i.key === params.item) ?? (params.item ? undefined : tab.items[0]));
  const Page = item?.page;
  return (
    <div>
      <h1 className="mb-3 text-xl font-semibold">Company Settings</h1>
      {/* Many tabs: they wrap onto a second row (like a settings ribbon) instead of scrolling sideways. */}
      <div role="tablist" aria-label="Company settings" className="mb-5 flex flex-wrap gap-x-1 gap-y-1 rounded-xl border-b border-slate-200 bg-white px-2 pt-2">
        {tabs.map((t) => {
          const on = t.key === tab?.key;
          return (
            <button key={t.key} type="button" role="tab" aria-selected={on} onClick={() => navigate(`/company/settings/${t.key}`)}
              className={cn('-mb-px whitespace-nowrap rounded-t-lg border px-3 py-2 text-sm transition-colors', on ? 'border-slate-200 border-b-white bg-white font-medium text-brand-700' : 'border-transparent text-ink-soft hover:text-ink')}>
              {t.label}
            </button>
          );
        })}
      </div>
      {!tab || !item || !Page ? (
        <Forbidden />
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[200px_minmax(0,1fr)]">
          <Card padded={false} className="min-w-0 p-2">
            <nav aria-label={`${tab.label} settings`}>
              <ul className="flex gap-1 overflow-x-auto lg:flex-col">
                {tab.items.map((i) => (
                  <li key={i.key}>
                    <NavLink to={`/company/settings/${tab.key}/${i.key}`} className={cn('block whitespace-nowrap rounded-lg px-3 py-2 text-sm lg:whitespace-normal', i.key === item.key ? 'bg-brand-50 font-medium text-brand-700' : 'text-ink-soft hover:bg-slate-50')}>
                      {i.label}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </nav>
          </Card>
          <div className="min-w-0">
            <Suspense fallback={<Skeleton className="h-64 w-full" />}>
              <Page key={`${tab.key}/${item.key}`} />
            </Suspense>
          </div>
        </div>
      )}
    </div>
  );
}
