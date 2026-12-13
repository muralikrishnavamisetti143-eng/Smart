import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { refreshSession } from '@/auth/api';
import { useAuth } from '@/auth/store';
import { Button, Card, CardHeader, Field, FileUpload, Input } from '@/components/ui';
import { CompanyLogo } from '@/layouts/Sidebar';
import { http } from '@/lib/http';
import { applyBrand, brandPalette, DEFAULT_BRAND } from '@/lib/theme';
import { useApiMutation } from '@/lib/query';

const SWATCHES = ['#4f46e5', '#1d4ed8', '#0f766e', '#15803d', '#b45309', '#be123c', '#7e22ce', '#334155'];

/** Company name, logo and colour: used for the menu, buttons and the job portal of this company. */
export default function ProfilePage() {
  const company = useAuth((s) => s.user?.company);
  const [name, setName] = useState(company?.name ?? '');
  const [color, setColor] = useState(company?.branding.color || DEFAULT_BRAND);
  const [logo, setLogo] = useState(company?.branding.logo ?? '');
  const [file, setFile] = useState<File | null>(null);
  const valid = name.trim().length > 1 && /^#[0-9a-f]{6}$/i.test(color);
  const save = useApiMutation(async () => (await http.put('/company/profile', { name: name.trim(), color, logo })).data, {
    success: 'Company details saved',
    onSuccess: () => {
      setFile(null);
      void refreshSession();
      applyBrand(color);
    },
  });
  const pick = (f: File | null) => {
    setFile(f);
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => setLogo(String(reader.result));
    reader.readAsDataURL(f);
  };
  return (
    <Card>
      <CardHeader
        title="Company name, logo and colour"
        subtitle="Everyone in your company sees these."
        actions={
          <Button disabled={!valid} loading={save.isPending} onClick={() => save.mutate()}>
            Save
          </Button>
        }
      />
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-4">
          <Field label="Company name" required htmlFor="cp-name">
            <Input id="cp-name" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Colour" hint="Very light colours are darkened so that text stays readable.">
            <div className="flex flex-wrap items-center gap-2">
              {SWATCHES.map((s) => (
                <button key={s} type="button" aria-label={`Use colour ${s}`} aria-pressed={color === s} onClick={() => setColor(s)} className="h-8 w-8 rounded-full ring-offset-2 aria-pressed:ring-2 aria-pressed:ring-slate-500" style={{ backgroundColor: s }} />
              ))}
              <input type="color" aria-label="Pick another colour" value={color} onChange={(e) => setColor(e.target.value)} className="h-9 w-12 cursor-pointer rounded border border-slate-300" />
            </div>
          </Field>
          <Field label="Logo">
            <FileUpload value={file} onChange={pick} accept=".png,.jpg,.jpeg" maxMb={0.195} label="Upload logo (PNG or JPG, up to 200 KB)" />
            {logo && (
              <Button
                variant="ghost"
                size="sm"
                className="mt-2"
                icon={<Trash2 className="h-3.5 w-3.5" />}
                onClick={() => {
                  setLogo('');
                  setFile(null);
                }}
              >
                Remove logo
              </Button>
            )}
          </Field>
        </div>
        <div>
          <p className="mb-1.5 text-xs font-medium text-ink-soft">Preview</p>
          <div className="flex items-center gap-3 rounded-xl p-5 text-white" style={{ backgroundColor: `rgb(${brandPalette(color)['--brand-600']})` }}>
            <CompanyLogo src={logo || undefined} className="h-12 w-12" />
            <div className="min-w-0">
              <p className="truncate font-semibold">{name || 'Company name'}</p>
              <p className="text-xs">Company Admin</p>
            </div>
          </div>
        </div>
      </div>
    </Card>
  );
}
