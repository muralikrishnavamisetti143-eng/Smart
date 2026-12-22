import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { refreshSession } from '@/auth/api';
import { useAuth, usePermissions } from '@/auth/store';
import { Alert, Button, Card, Field, FormGrid, Input } from '@/components/ui';
import { env } from '@/config/env';
import { CompanyLogo } from '@/layouts/Sidebar';
import { http, apiErrorMessage } from '@/lib/http';
import { useApiMutation } from '@/lib/query';
import { applyBrand, brandPalette, DEFAULT_BRAND } from '@/lib/theme';
import { useAccount } from '../api';
import { SettingsToolbar } from './parts';
import type { BrandingView } from './settingsApi';

const HEX = /^#[0-9a-f]{6}$/i;

function ColourField({ label, value, onChange, hint, disabled }: { label: string; value: string; onChange: (v: string) => void; hint?: string; disabled?: boolean }) {
  const id = label.replace(/\W+/g, '-').toLowerCase();
  return (
    <Field label={label} hint={hint} error={value && !HEX.test(value) ? 'Use a colour like #1d4ed8' : undefined} htmlFor={id}>
      <div className="flex items-center gap-2">
        <input type="color" aria-label={`Pick ${label.toLowerCase()}`} value={HEX.test(value) ? value : '#000000'} onChange={(e) => onChange(e.target.value)} disabled={disabled} className="h-9 w-12 shrink-0 cursor-pointer rounded border border-slate-300" />
        <Input id={id} value={value} onChange={(e) => onChange(e.target.value.trim())} disabled={disabled} maxLength={7} placeholder="#1d4ed8" className="w-full font-mono sm:w-36" />
      </div>
    </Field>
  );
}

/** Company Settings → Company → Branding: app name and the two company colours. */
export default function BrandingPage() {
  const { can } = usePermissions();
  const manage = can('admin.settings.manage');
  const company = useAuth((s) => s.user?.company);
  const account = useAccount(true);
  const qc = useQueryClient();
  const [info, setInfo] = useState(false);
  const [appName, setAppName] = useState('');
  const [color, setColor] = useState('');
  const [secondary, setSecondary] = useState('');
  const [loaded, setLoaded] = useState(false);

  const current: BrandingView = ((account.data as unknown as { branding?: BrandingView } | undefined)?.branding ?? company?.branding ?? {}) as BrandingView;
  useEffect(() => {
    if (loaded || (account.isLoading && !company)) return;
    setAppName(current.app_name ?? '');
    setColor(current.color || DEFAULT_BRAND);
    setSecondary(current.secondary_color ?? '');
    setLoaded(true);
  }, [account.isLoading, account.data, company, loaded, current.app_name, current.color, current.secondary_color]);

  const valid = HEX.test(color) && (!secondary || HEX.test(secondary)) && appName.trim().length <= 40;
  const save = useApiMutation(
    async () => (await http.put('/company/profile', { app_name: appName.trim(), color, ...(secondary ? { secondary_color: secondary } : {}) })).data,
    {
      success: 'Branding saved',
      silentError: true,
      onSuccess: () => {
        applyBrand(color, secondary || null);
        void refreshSession();
        void qc.invalidateQueries({ queryKey: ['company', 'account'] });
      },
    },
  );

  const primaryRgb = `rgb(${brandPalette(HEX.test(color) ? color : DEFAULT_BRAND)['--brand-600']})`;
  const secondRgb = secondary && HEX.test(secondary) ? `rgb(${brandPalette(secondary)['--brand-600']})` : primaryRgb;

  return (
    <div>
      <SettingsToolbar
        title="Branding"
        info={
          <>
            The app name replaces “{env.appName}” in the menu for everyone in your company. The primary colour is used for the menu, buttons and links; the secondary colour
            blends into the lower part of the menu. Very light colours are darkened so that white text stays readable. The logo is set under Name, logo &amp; colour.
          </>
        }
        infoOpen={info}
        onInfo={() => setInfo(!info)}
      />
      <Card>
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="space-y-4">
            <Field label="App name" hint="Up to 40 characters. Leave empty to show your company name." htmlFor="br-app">
              <Input id="br-app" value={appName} onChange={(e) => setAppName(e.target.value)} maxLength={40} placeholder="e.g. Acme HR" disabled={!manage} className="w-full" />
            </Field>
            <FormGrid>
              <ColourField label="Primary colour" value={color} onChange={setColor} disabled={!manage} />
              <ColourField label="Secondary colour" value={secondary} onChange={setSecondary} disabled={!manage} hint="Optional. To stop using it, set it to the primary colour." />
            </FormGrid>
          </div>
          <div>
            <p className="mb-1.5 text-xs font-medium text-ink-soft">Preview</p>
            <div className="flex gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="w-40 shrink-0 rounded-xl p-3 text-white" style={{ backgroundImage: `linear-gradient(180deg, ${primaryRgb} 35%, ${secondRgb})` }}>
                <div className="flex items-center gap-2">
                  <CompanyLogo src={company?.branding.logo} className="h-8 w-8 shrink-0" />
                  <p className="truncate text-sm font-semibold">{appName.trim() || company?.name || env.appName}</p>
                </div>
                <div className="mt-4 space-y-2">
                  <span className="block h-2 w-3/4 rounded-full bg-white/70" />
                  <span className="block h-2 w-2/3 rounded-full bg-white/40" />
                  <span className="block h-2 w-1/2 rounded-full bg-white/40" />
                  <span className="block h-2 w-2/3 rounded-full bg-white/40" />
                </div>
                <div className="h-16" />
              </div>
              <div className="min-w-0 flex-1 space-y-2 pt-1">
                <span className="block h-2 w-2/3 rounded-full bg-slate-300" />
                <span className="block h-2 w-1/2 rounded-full bg-slate-200" />
                <span className="mt-3 inline-block rounded-lg px-3 py-1.5 text-xs font-medium text-white" style={{ backgroundColor: primaryRgb }}>
                  Button
                </span>
              </div>
            </div>
          </div>
        </div>
        {save.error && (
          <Alert tone="red" className="mt-4">
            {apiErrorMessage(save.error)}
          </Alert>
        )}
        {manage && (
          <div className="mt-4 flex justify-end">
            <Button loading={save.isPending} disabled={!valid || !loaded} onClick={() => save.mutate()}>
              Save branding
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}
