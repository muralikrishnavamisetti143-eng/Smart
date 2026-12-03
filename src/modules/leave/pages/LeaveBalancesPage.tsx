import { useState } from 'react';
import { CalendarPlus, SlidersHorizontal, Users } from 'lucide-react';
import { employeeOptions, useEmployeeOptions } from '@/api/lookups';
import { usePermissions } from '@/auth/store';
import { Can } from '@/auth/guards';
import { Badge, Button, Card, ConfirmDialog, DataTable, EmptyState, ErrorState, Field, FilterBar, FormGrid, Input, Modal, PageHeader, SearchInput, Select, Textarea, type Column } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { formatDateTime, titleCase } from '@/lib/utils';
import { useAdjustBalance, useEmployeeBalances, useLedger } from '../api';
import { ApplyLeaveForm } from '../components/ApplyLeaveForm';
import { BalanceCards } from '../components/BalanceCards';
import { LeaveTabs, fmtNum } from '../components/shared';
import type { LedgerEntry, LedgerReason } from '../types';

const REASON_TONE: Record<LedgerReason, 'green' | 'red' | 'blue' | 'amber' | 'gray' | 'purple' | 'teal'> = {
  accrual: 'green',
  carryforward: 'teal',
  compoff: 'teal',
  leave: 'red',
  cancel: 'blue',
  adjust: 'amber',
  lapse: 'gray',
  encash: 'purple',
};

export default function LeaveBalancesPage() {
  const { user } = usePermissions();
  const [search, setSearch] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [onBehalf, setOnBehalf] = useState(false);
  const emps = useEmployeeOptions({ q: search || undefined });
  const balances = useEmployeeBalances(employeeId || undefined);
  const ledger = useLedger(employeeId || undefined, typeFilter || undefined);
  const selected = emps.data?.find((e) => e.id === employeeId);

  const cols: Column<LedgerEntry>[] = [
    { key: 'ts', header: 'When', cell: (l) => <span className="whitespace-nowrap text-xs">{formatDateTime(l.timestamp)}</span> },
    { key: 'type', header: 'Type', cell: (l) => <span className="font-medium text-ink">{l.type_code}</span> },
    { key: 'reason', header: 'Movement', cell: (l) => <Badge tone={REASON_TONE[l.reason]}>{titleCase(l.reason)}</Badge> },
    { key: 'delta', header: 'Days', align: 'right', cell: (l) => <span className={l.delta < 0 ? 'font-medium text-red-600' : 'font-medium text-emerald-700'}>{l.delta > 0 ? `+${fmtNum(l.delta)}` : fmtNum(l.delta)}</span> },
    { key: 'bal', header: 'Balance after', align: 'right', cell: (l) => fmtNum(l.balance_after ?? 0) },
    { key: 'note', header: 'Note', cell: (l) => <span className="text-xs">{l.note ?? '—'}</span> },
    { key: 'actor', header: 'By', cell: (l) => <span className="text-xs">{l.actor}</span> },
  ];

  return (
    <div>
      <PageHeader title="Leave" subtitle="Balances are derived only from the ledger — every movement is explained below." />
      <LeaveTabs />
      <FilterBar>
        <SearchInput value={search} onChange={setSearch} placeholder="Search employee…" className="w-64" />
        <Select aria-label="Employee" value={employeeId} onChange={(e) => (setEmployeeId(e.target.value), setTypeFilter(''))} placeholder={emps.isLoading ? 'Loading…' : 'Select an employee'} options={employeeOptions(emps.data)} className="w-72" />
        {employeeId && (
          <div className="ml-auto flex gap-2">
            <Can permission={['leave.manage', 'leave.approve']}>
              <Button variant="outline" icon={<CalendarPlus className="h-4 w-4" />} disabled={employeeId === user?.employee_id} onClick={() => setOnBehalf(true)}>
                Apply on behalf
              </Button>
            </Can>
            <Can permission="leave.adjust">
              <Button icon={<SlidersHorizontal className="h-4 w-4" />} disabled={employeeId === user?.employee_id} title={employeeId === user?.employee_id ? 'You cannot adjust your own balance' : undefined} onClick={() => setAdjustOpen(true)}>
                Adjust balance
              </Button>
            </Can>
          </div>
        )}
      </FilterBar>

      {!employeeId ? (
        <Card>
          <EmptyState icon={Users} title="Select an employee" description="Choose someone in your scope to see balances by type and the full ledger." />
        </Card>
      ) : balances.isError ? (
        <ErrorState message={apiErrorMessage(balances.error)} onRetry={() => balances.refetch()} />
      ) : (
        <div className="space-y-5">
          <BalanceCards balances={balances.data} loading={balances.isLoading} showIneligible onSelect={(c) => setTypeFilter(typeFilter === c ? '' : c)} selected={typeFilter} />
          <div>
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-ink">
                Ledger {typeFilter && <span className="font-normal text-ink-muted">· {typeFilter} only</span>}
              </h2>
              {typeFilter && (
                <Button size="sm" variant="ghost" onClick={() => setTypeFilter('')}>
                  Show all types
                </Button>
              )}
            </div>
            <DataTable
              dense
              columns={cols}
              rows={ledger.data?.items}
              rowKey={(l) => l.id}
              loading={ledger.isLoading}
              error={ledger.isError ? apiErrorMessage(ledger.error) : null}
              onRetry={() => ledger.refetch()}
              empty={<EmptyState title="No ledger entries" />}
            />
          </div>
        </div>
      )}

      {adjustOpen && selected && <AdjustModal employeeId={employeeId} employeeName={selected.name} types={(balances.data ?? []).map((b) => ({ value: b.type_code, label: `${b.type_name} (${fmtNum(b.balance)})` }))} onClose={() => setAdjustOpen(false)} />}
      <Modal open={onBehalf} onClose={() => setOnBehalf(false)} title={`Apply leave on behalf of ${selected?.name ?? ''}`} size="xl">
        <ApplyLeaveForm employeeId={employeeId} balances={balances.data} balancesLoading={balances.isLoading} onDone={() => setOnBehalf(false)} />
      </Modal>
    </div>
  );
}

function AdjustModal({ employeeId, employeeName, types, onClose }: { employeeId: string; employeeName: string; types: { value: string; label: string }[]; onClose: () => void }) {
  const [type, setType] = useState('');
  const [delta, setDelta] = useState('');
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState(false);
  const adjust = useAdjustBalance();
  const d = Number(delta);
  const deltaErr = delta && (Number.isNaN(d) || d === 0 || (d * 2) % 1 !== 0) ? 'Enter a non-zero value in steps of 0.5 (use − to deduct)' : undefined;
  const valid = !!type && !!delta && !deltaErr && reason.trim().length >= 5;
  return (
    <Modal
      open
      onClose={onClose}
      title="Adjust leave balance"
      description={`${employeeName} — creates an audited ledger entry (no direct balance edits).`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!valid} onClick={() => setConfirm(true)}>
            Review adjustment
          </Button>
        </>
      }
    >
      <FormGrid>
        <Field label="Leave type" required>
          <Select value={type} onChange={(e) => setType(e.target.value)} placeholder="Select…" options={types} />
        </Field>
        <Field label="Days (±)" required error={deltaErr} hint="e.g. 1, -0.5">
          <Input type="number" step="0.5" value={delta} onChange={(e) => setDelta(e.target.value)} invalid={!!deltaErr} />
        </Field>
      </FormGrid>
      <Field label="Reason" required className="mt-4" hint="Min 5 characters; recorded in the audit log and shown to the employee.">
        <Textarea value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Confirm balance adjustment"
        message={`${d > 0 ? 'Credit' : 'Debit'} ${Math.abs(d)} day(s) of ${type} for ${employeeName}. This is recorded in the ledger and audit log.`}
        confirmLabel="Post adjustment"
        loading={adjust.isPending}
        onConfirm={() =>
          adjust.mutate(
            { employee_id: employeeId, type_code: type, delta: d, reason: reason.trim() },
            {
              onSuccess: () => {
                setConfirm(false);
                onClose();
              },
            },
          )
        }
      />
    </Modal>
  );
}
