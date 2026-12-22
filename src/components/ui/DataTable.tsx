import type { ReactNode } from 'react';
import { ChevronLeft, ChevronRight, ArrowUpDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { EmptyState, ErrorState, Skeleton } from './Display';
import { Button } from './Button';

export interface Column<T> {
  key: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  className?: string;
  sortable?: boolean;
  align?: 'left' | 'right' | 'center';
}

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  loading,
  error,
  onRetry,
  empty,
  onRowClick,
  page,
  pageSize,
  total,
  onPageChange,
  sort,
  onSortChange,
  dense,
}: {
  columns: Column<T>[];
  rows: T[] | undefined;
  rowKey: (row: T) => string;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  empty?: ReactNode;
  onRowClick?: (row: T) => void;
  page?: number;
  pageSize?: number;
  total?: number;
  onPageChange?: (p: number) => void;
  sort?: string;
  onSortChange?: (s: string) => void;
  dense?: boolean;
}) {
  const pages = total && pageSize ? Math.max(1, Math.ceil(total / pageSize)) : 1;
  const cellPad = dense ? 'px-3 py-2' : 'px-4 py-3';

  const toggleSort = (key: string) => {
    if (!onSortChange) return;
    onSortChange(sort === key ? `-${key}` : key);
  };

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card">
      <div className="relative overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50">
            <tr>
              {columns.map((c) => (
                <th
                  key={c.key}
                  scope="col"
                  className={cn(
                    cellPad,
                    'whitespace-nowrap text-left text-xs font-semibold uppercase tracking-wide text-ink-muted',
                    c.align === 'right' && 'text-right',
                    c.align === 'center' && 'text-center',
                    c.className,
                  )}
                >
                  {c.sortable && onSortChange ? (
                    <button className="inline-flex items-center gap-1 hover:text-ink" onClick={() => toggleSort(c.key)}>
                      {c.header}
                      <ArrowUpDown className="h-3 w-3" aria-hidden />
                    </button>
                  ) : (
                    c.header
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading &&
              Array.from({ length: 6 }).map((_, i) => (
                <tr key={`sk${i}`}>
                  {columns.map((c) => (
                    <td key={c.key} className={cellPad}>
                      <Skeleton className="h-4 w-full max-w-[160px]" />
                    </td>
                  ))}
                </tr>
              ))}
            {!loading &&
              !error &&
              rows?.map((r) => (
                <tr
                  key={rowKey(r)}
                  onClick={onRowClick ? () => onRowClick(r) : undefined}
                  className={cn(onRowClick && 'cursor-pointer hover:bg-slate-50')}
                >
                  {columns.map((c) => (
                    <td
                      key={c.key}
                      className={cn(cellPad, 'text-ink-soft', c.align === 'right' && 'text-right', c.align === 'center' && 'text-center', c.className)}
                    >
                      {c.cell(r)}
                    </td>
                  ))}
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      {!loading && error && <ErrorState message={error} onRetry={onRetry} />}
      {!loading && !error && rows && rows.length === 0 && (empty ?? <EmptyState title="Nothing here yet" />)}
      {onPageChange && total !== undefined && total > 0 && (
        <div className="flex items-center justify-between border-t border-slate-100 px-4 py-2.5 text-xs text-ink-muted">
          <span>
            Showing {((page ?? 1) - 1) * (pageSize ?? 0) + 1}–{Math.min((page ?? 1) * (pageSize ?? 0), total)} of {total}
          </span>
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="icon" disabled={(page ?? 1) <= 1} onClick={() => onPageChange((page ?? 1) - 1)} aria-label="Previous page">
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <span className="px-2">
              Page {page} / {pages}
            </span>
            <Button variant="ghost" size="icon" disabled={(page ?? 1) >= pages} onClick={() => onPageChange((page ?? 1) + 1)} aria-label="Next page">
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
