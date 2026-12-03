import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Download, FileSpreadsheet } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, Button, Card, CardHeader, DataTable, FileUpload, StatCard, StatusBadge, Stepper } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { downloadText } from '@/lib/utils';
import { coreApi, useImportTemplate } from '../api';
import type { ImportResult } from '../types';

export function ImportWizardPage() {
  const navigate = useNavigate();
  const template = useImportTemplate();
  const [step, setStep] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dryRun = async () => {
    if (!file) return;
    setError(null);
    setBusy(true);
    try {
      setResult(await coreApi.import(file, 'dry_run'));
      setStep(1);
    } catch (e) {
      setError(e instanceof Error && !(e as any).response ? e.message : apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const commit = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const r = await coreApi.import(file, 'commit');
      setResult(r);
      setStep(2);
      toast.success(`${r.committed} employees imported as pre-boarding`);
    } catch (e) {
      toast.error(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl">
      <Link to="/employees" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-ink">
        <ArrowLeft className="h-4 w-4" /> Employees
      </Link>
      <h1 className="mb-1 text-xl font-semibold">Bulk import employees</h1>
      <p className="mb-5 text-sm text-ink-muted">Upload → validate (dry run) → commit valid rows. Invalid rows are never partially imported.</p>
      <div className="mb-5">
        <Stepper steps={['Upload', 'Review dry run', 'Results']} current={step} />
      </div>

      {step === 0 && (
        <Card>
          <CardHeader
            title="Upload a file"
            subtitle="One row per employee. Department codes, designations and grades must match active master data."
            actions={
              <Button variant="outline" size="sm" icon={<Download className="h-4 w-4" />} disabled={!template.data} onClick={() => template.data && downloadText('employee-import-template.csv', template.data.sample)}>
                Download template
              </Button>
            }
          />
          {error && <Alert tone="red" className="mb-4">{error}</Alert>}
          {template.error && <Alert tone="amber" className="mb-4">Could not load the import template: {apiErrorMessage(template.error)}</Alert>}
          <FileUpload value={file} onChange={setFile} accept={template.data?.accept ?? '.csv'} label={template.data?.label ?? 'Choose a CSV file'} />
          <p className="mt-3 text-xs text-ink-muted">Columns: {template.data?.columns.join(', ') ?? '…'}</p>
          <div className="mt-5 flex justify-end">
            <Button icon={<FileSpreadsheet className="h-4 w-4" />} disabled={!file} loading={busy} onClick={dryRun}>
              Validate file
            </Button>
          </div>
        </Card>
      )}

      {step >= 1 && result && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <StatCard label="Rows" value={result.total} tone="gray" />
            <StatCard label="Valid" value={result.valid} tone="green" />
            <StatCard label="Warnings" value={result.warnings} tone="amber" />
            <StatCard label="Errors" value={result.errors} tone="red" />
          </div>
          {step === 2 ? (
            <Alert tone="green" title={`${result.committed} employees imported`}>
              They're in pre-boarding — complete documents and checks, then activate each one. {result.errors} row(s) were rejected and listed below.
            </Alert>
          ) : result.errors > 0 ? (
            <Alert tone="amber">Rows with errors will be skipped. Fix them in the file and import again, or commit the valid rows now.</Alert>
          ) : null}
          <DataTable
            rows={result.rows}
            rowKey={(r) => String(r.row)}
            dense
            columns={[
              { key: 'row', header: 'Row', cell: (r) => r.row },
              { key: 'name', header: 'Name', cell: (r) => <span className="font-medium text-ink">{r.name}</span> },
              { key: 'status', header: 'Result', cell: (r) => <StatusBadge status={r.status === 'error' ? 'rejected' : r.status === 'warning' ? 'warning' : 'valid'} label={r.status === 'error' ? 'Error' : r.status === 'warning' ? 'Warning' : 'Valid'} /> },
              { key: 'messages', header: 'Messages', cell: (r) => (r.messages.length ? <ul className="list-disc pl-4 text-xs">{r.messages.map((m) => <li key={m}>{m}</li>)}</ul> : '—') },
            ]}
          />
          <div className="flex justify-between">
            <Button variant="outline" onClick={() => { setStep(0); setResult(null); setFile(null); }}>
              Start over
            </Button>
            {step === 1 ? (
              <Button disabled={result.valid + result.warnings === 0} loading={busy} onClick={commit}>
                Commit {result.valid + result.warnings} valid row(s)
              </Button>
            ) : (
              <Button onClick={() => navigate('/employees?status=pre_boarding')}>View pre-boarding employees</Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
