import { useState } from 'react';
import { CheckCircle2, Eye } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, Badge, Button, ErrorState, Skeleton } from '@/components/ui';
import { usePermissions } from '@/auth/store';
import { http, apiErrorMessage } from '@/lib/http';
import { cn } from '@/lib/utils';
import { SettingsToolbar } from './parts';
import { blobErrorBody, openBlob, useAdminSettings, useSaveAdminSettings } from './settingsApi';

type Layout = 'standard' | 'professional' | 'elegant';

const LAYOUTS: { key: Layout; name: string; description: string }[] = [
  { key: 'standard', name: 'Standard', description: 'Simple and clear: earnings and deductions side by side.' },
  { key: 'professional', name: 'Professional', description: 'Coloured header band with your logo and a summary box.' },
  { key: 'elegant', name: 'Elegant', description: 'Light lines, generous spacing and a centred heading.' },
];

const Line = ({ w, className }: { w: string; className?: string }) => <span className={cn('block h-1.5 rounded-full bg-slate-200', w, className)} />;

/** Small drawing of each payslip layout (not an image, not real data). */
function Mock({ layout }: { layout: Layout }) {
  const rows = (
    <div className="grid grid-cols-2 gap-2">
      {[0, 1].map((c) => (
        <div key={c} className="space-y-1.5">
          <Line w="w-2/3" className={c === 0 ? 'bg-emerald-300' : 'bg-rose-300'} />
          <Line w="w-full" />
          <Line w="w-5/6" />
          <Line w="w-3/4" />
        </div>
      ))}
    </div>
  );
  if (layout === 'professional')
    return (
      <div className="overflow-hidden rounded-md border border-slate-200 bg-white">
        <div className="flex items-center gap-2 bg-brand-600 px-3 py-2">
          <span className="h-5 w-5 rounded bg-white/80" />
          <span className="block h-1.5 w-20 rounded-full bg-white/80" />
        </div>
        <div className="space-y-3 p-3">
          <div className="grid grid-cols-3 gap-1.5">
            {[0, 1, 2].map((i) => (
              <span key={i} className="h-6 rounded bg-brand-50" />
            ))}
          </div>
          {rows}
          <div className="flex justify-end">
            <span className="h-4 w-20 rounded bg-brand-100" />
          </div>
        </div>
      </div>
    );
  if (layout === 'elegant')
    return (
      <div className="rounded-md border border-slate-200 bg-white p-4">
        <div className="mb-3 flex flex-col items-center gap-1.5 border-b border-slate-200 pb-3">
          <span className="block h-2 w-24 rounded-full bg-slate-400" />
          <Line w="w-16" />
        </div>
        <div className="space-y-2.5">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex justify-between border-b border-dotted border-slate-200 pb-1">
              <Line w="w-20" />
              <Line w="w-8" />
            </div>
          ))}
        </div>
        <div className="mt-3 flex justify-center">
          <span className="block h-2 w-16 rounded-full bg-slate-400" />
        </div>
      </div>
    );
  return (
    <div className="rounded-md border border-slate-300 bg-white p-3">
      <div className="mb-3 flex items-center justify-between border-b border-slate-300 pb-2">
        <span className="block h-2 w-20 rounded-full bg-slate-400" />
        <Line w="w-12" />
      </div>
      <div className="mb-3 grid grid-cols-2 gap-1.5">
        <Line w="w-full" />
        <Line w="w-full" />
        <Line w="w-2/3" />
        <Line w="w-2/3" />
      </div>
      {rows}
      <div className="mt-3 border-t border-slate-300 pt-2">
        <Line w="w-1/2" className="bg-slate-400" />
      </div>
    </div>
  );
}

/** Company Settings → Payroll → Payslip templates. */
export default function PayslipTemplatesPage() {
  const { can } = usePermissions();
  const manage = can('admin.settings.manage');
  const settings = useAdminSettings();
  const save = useSaveAdminSettings('Payslip template saved');
  const [info, setInfo] = useState(false);
  const [previewing, setPreviewing] = useState<Layout | null>(null);
  const current = (settings.data?.payslip_template?.template as Layout | undefined) ?? 'standard';

  const preview = async (t: Layout) => {
    setPreviewing(t);
    try {
      const r = await http.get<Blob>(`/settings/payslip-templates/${t}/preview`, { responseType: 'blob' });
      openBlob(r.data, `payslip-${t}.pdf`);
    } catch (e) {
      toast.error((await blobErrorBody(e))?.message ?? apiErrorMessage(e));
    } finally {
      setPreviewing(null);
    }
  };

  if (settings.error) return <ErrorState message={apiErrorMessage(settings.error)} onRetry={() => settings.refetch()} />;

  return (
    <div>
      <SettingsToolbar
        title="Payslip templates"
        info={<>Choose how payslips look. Press Preview to see a sample payslip in that layout. The choice applies to payslips generated from now on; payslips already issued keep their look.</>}
        infoOpen={info}
        onInfo={() => setInfo(!info)}
      />
      <Alert tone="blue" className="mb-4">
        Applies to payslips generated from now on.
      </Alert>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {LAYOUTS.map((l) => {
          const selected = current === l.key;
          return (
            <div key={l.key} className={cn('flex flex-col rounded-xl border bg-white p-4 shadow-card', selected ? 'border-brand-500 ring-1 ring-brand-500' : 'border-slate-200')}>
              <div className="mb-3 flex items-center justify-between gap-2">
                <p className="text-sm font-semibold text-ink">{l.name}</p>
                {settings.isLoading ? (
                  <Skeleton className="h-5 w-16" />
                ) : (
                  selected && (
                    <Badge tone="green" icon={<CheckCircle2 className="h-3 w-3" aria-hidden />}>
                      Selected
                    </Badge>
                  )
                )}
              </div>
              <div className="bg-slate-50 p-3" aria-hidden>
                <Mock layout={l.key} />
              </div>
              <p className="mt-3 flex-1 text-xs text-ink-muted">{l.description}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" icon={<Eye className="h-3.5 w-3.5" />} loading={previewing === l.key} onClick={() => void preview(l.key)}>
                  Preview
                </Button>
                {manage && !selected && (
                  <Button size="sm" loading={save.isPending && save.variables?.payslip_template?.template === l.key} disabled={settings.isLoading} onClick={() => save.mutate({ payslip_template: { template: l.key } })}>
                    Use this template
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {save.error && (
        <Alert tone="red" className="mt-4">
          {apiErrorMessage(save.error)}
        </Alert>
      )}
    </div>
  );
}
