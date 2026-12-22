import { useRef, useState } from 'react';
import { FileText, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { parseResume, type ResumeParse } from './api';

const MAX = 5 * 1024 * 1024;

/** "Upload Resume to auto-fill" banner at the top of the new-employee form. */
export function ResumeBanner({ onParsed, disabled }: { onParsed: (r: ResumeParse) => void; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState<string | null>(null);

  const pick = async (file?: File) => {
    if (!file) return;
    if (!/\.(pdf|docx?|txt)$/i.test(file.name)) return void toast.error('Choose a PDF, DOC, DOCX or TXT file');
    if (file.size > MAX) return void toast.error('The file is larger than 5 MB');
    setBusy(true);
    setName(file.name);
    try {
      onParsed(await parseResume(file));
    } catch (e) {
      toast.error(apiErrorMessage(e, 'Could not read the resume'));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-dashed border-brand-300 bg-brand-50/60 p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-white text-brand-700 shadow-sm">
          <FileText className="h-5 w-5" aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-ink">Upload Resume to auto-fill</p>
          <p className="text-xs text-ink-muted">PDF, DOC, DOCX or TXT up to 5 MB. Name, emails, mobile, job title and description are filled in for you to check.</p>
          {name && <p className="mt-1 truncate text-xs text-brand-700">{name}</p>}
        </div>
      </div>
      <input ref={input} type="file" accept=".pdf,.doc,.docx,.txt,application/pdf,text/plain,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
      <Button type="button" variant="outline" loading={busy} disabled={disabled} icon={<Upload className="h-4 w-4" />} onClick={() => input.current?.click()} className="shrink-0">
        Upload resume
      </Button>
    </div>
  );
}
