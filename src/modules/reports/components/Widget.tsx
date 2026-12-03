import { Component, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDownRight, ArrowUpRight, ChevronRight, Minus, RefreshCw, type LucideIcon } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Card, EmptyState, ErrorState, Skeleton, StatusBadge } from '@/components/ui';
import { apiErrorMessage } from '@/lib/http';
import { cn, fromNow, formatDateTime } from '@/lib/utils';
import type { UseQueryResult } from '@tanstack/react-query';
import type { KpiData, SeriesData, TableData, WidgetEnvelope } from '../types';
import { compact, fmtValue, PALETTE } from './format';

/** Catches render errors inside a single widget so the rest of the dashboard keeps working. */
export class WidgetBoundary extends Component<{ children: ReactNode; title: string }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error)
      return (
        <Card>
          <p className="text-sm font-semibold text-ink">{this.props.title}</p>
          <ErrorState message="This widget failed to render." onRetry={() => this.setState({ error: null })} />
        </Card>
      );
    return this.props.children;
  }
}

/** Frame for chart/table widgets: title, last-updated marker, refresh, drill-down, per-widget loading & error. */
export function WidgetFrame<T>({ title, q, children, link, className, height = 'h-64' }: { title: string; q: UseQueryResult<WidgetEnvelope<T>>; children: (d: T) => ReactNode; link?: string; className?: string; height?: string }) {
  return (
    <Card className={cn('flex flex-col', className)}>
      <div className="mb-3 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-ink">{title}</h3>
          {q.data && (
            <p className="text-[11px] text-ink-muted" title={`Data as of ${formatDateTime(q.data.as_of)}`}>
              Updated {fromNow(q.data.as_of)}
            </p>
          )}
        </div>
        <div className="flex items-center gap-1">
          {link && (
            <Link to={link} className="inline-flex items-center rounded-md px-1.5 py-1 text-xs font-medium text-brand-700 hover:bg-brand-50" aria-label={`Drill into ${title}`}>
              Details <ChevronRight className="h-3 w-3" aria-hidden />
            </Link>
          )}
          <button type="button" onClick={() => q.refetch()} className="rounded-md p-1 text-ink-muted hover:bg-slate-100" aria-label={`Refresh ${title}`} title="Refresh">
            <RefreshCw className={cn('h-3.5 w-3.5', q.isFetching && 'animate-spin')} />
          </button>
        </div>
      </div>
      <div className="flex-1">
        {q.isLoading ? (
          <Skeleton className={cn('w-full', height)} />
        ) : q.error ? (
          <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
        ) : q.data ? (
          children(q.data.data)
        ) : null}
      </div>
    </Card>
  );
}

const TONES = { blue: 'bg-brand-50 text-brand-600', green: 'bg-emerald-50 text-emerald-600', amber: 'bg-amber-50 text-amber-600', red: 'bg-red-50 text-red-600', purple: 'bg-violet-50 text-violet-600', gray: 'bg-slate-100 text-slate-600' } as const;

/** KPI tile: value + trend (arrow + text, never colour alone) + independent loading/error. */
export function KpiTile({ title, q, icon: Icon, tone = 'blue', to }: { title: string; q: UseQueryResult<WidgetEnvelope<KpiData>>; icon?: LucideIcon; tone?: keyof typeof TONES; to?: string }) {
  const d = q.data?.data;
  const delta = d?.delta;
  const good = d?.good ?? 'up';
  const deltaTone = delta === null || delta === undefined || delta === 0 ? 'text-ink-muted' : (delta > 0) === (good === 'up') ? 'text-emerald-700' : 'text-red-700';
  const DeltaIcon = !delta ? Minus : delta > 0 ? ArrowUpRight : ArrowDownRight;
  const body = (
    <div className="flex w-full items-start gap-3 rounded-xl border border-slate-200 bg-white p-4 text-left shadow-card transition hover:border-brand-300">
      {Icon && (
        <span className={cn('rounded-lg p-2.5', TONES[tone])}>
          <Icon className="h-5 w-5" aria-hidden />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <p className="truncate text-xs font-medium text-ink-muted">{title}</p>
          {q.data && <span className="text-[10px] text-ink-muted" title={`Data as of ${formatDateTime(q.data.as_of)}`}>{fromNow(q.data.as_of)}</span>}
        </div>
        {q.isLoading ? (
          <Skeleton className="mt-2 h-7 w-24" />
        ) : q.error ? (
          <p className="mt-1 text-sm text-red-700">
            Couldn't load ·{' '}
            <button
              type="button"
              className="underline"
              onClick={(e) => {
                e.preventDefault();
                q.refetch();
              }}
            >
              retry
            </button>
          </p>
        ) : d ? (
          <>
            <p className="mt-1 text-2xl font-semibold text-ink" aria-live="polite">
              {fmtValue(d.value, d.unit)}
            </p>
            {delta !== undefined && (
              <p className={cn('mt-0.5 flex items-center gap-0.5 text-xs font-medium', deltaTone)}>
                <DeltaIcon className="h-3.5 w-3.5" aria-hidden />
                {delta === null ? '—' : `${delta > 0 ? '+' : ''}${fmtValue(delta, 'number')}`} {d.delta_label}
              </p>
            )}
            {d.hint && <p className="mt-0.5 truncate text-xs text-ink-muted" title={d.hint}>{d.hint}</p>}
          </>
        ) : null}
      </div>
    </div>
  );
  return to ? (
    <Link to={to} className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500" aria-label={`${title} — open details`}>
      {body}
    </Link>
  ) : (
    body
  );
}

/** Accessible chart: figure with summary label + visually hidden data table fallback. */
export function SeriesChart({ data, kind, title, height = 256 }: { data: SeriesData; kind: 'line' | 'bar' | 'stacked' | 'donut' | 'hbar'; title: string; height?: number }) {
  if (!data.rows.length || data.rows.every((r) => data.keys.every((k) => !r[k.key])))
    return <EmptyState title="No data for these filters" description="Try a different period, facility or department." />;
  const unit = data.unit ?? 'number';
  const summary = `${title}: ` + data.rows.slice(0, 12).map((r) => `${r[data.x]} ${data.keys.map((k) => `${k.label} ${fmtValue(r[k.key], unit)}`).join(', ')}`).join('; ');
  const tooltipFmt = (v: unknown) => fmtValue(v as number, unit);
  const axis = { tick: { fontSize: 11, fill: '#64748b' }, stroke: '#cbd5e1' };
  return (
    <figure aria-label={summary}>
      <div style={{ height }}>
        <ResponsiveContainer>
          {kind === 'donut' ? (
            <PieChart>
              <Pie data={data.rows} dataKey={data.keys[0]!.key} nameKey={data.x} innerRadius="55%" outerRadius="85%" paddingAngle={2}>
                {data.rows.map((_, i) => (
                  <Cell key={i} fill={PALETTE[i % PALETTE.length]} />
                ))}
              </Pie>
              <Tooltip formatter={tooltipFmt} />
              <Legend verticalAlign="bottom" wrapperStyle={{ fontSize: 12 }} />
            </PieChart>
          ) : kind === 'line' ? (
            <LineChart data={data.rows} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey={data.x} {...axis} />
              <YAxis {...axis} width={56} tickFormatter={(v: number) => compact(v, unit)} />
              <Tooltip formatter={tooltipFmt} />
              {data.keys.length > 1 && <Legend wrapperStyle={{ fontSize: 12 }} />}
              {data.keys.map((k, i) => (
                <Line key={k.key} type="monotone" dataKey={k.key} name={k.label} stroke={PALETTE[i % PALETTE.length]} strokeWidth={2} dot={{ r: 2 }} strokeDasharray={i === 1 ? '5 3' : undefined} />
              ))}
            </LineChart>
          ) : (
            <BarChart data={data.rows} layout={kind === 'hbar' ? 'vertical' : 'horizontal'} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={kind === 'hbar'} horizontal={kind !== 'hbar'} />
              {kind === 'hbar' ? (
                <>
                  <XAxis type="number" {...axis} tickFormatter={(v: number) => compact(v, unit)} />
                  <YAxis type="category" dataKey={data.x} {...axis} width={80} />
                </>
              ) : (
                <>
                  <XAxis dataKey={data.x} {...axis} interval={0} />
                  <YAxis {...axis} width={56} tickFormatter={(v: number) => compact(v, unit)} />
                </>
              )}
              <Tooltip formatter={tooltipFmt} />
              {data.keys.length > 1 && <Legend wrapperStyle={{ fontSize: 12 }} />}
              {data.keys.map((k, i) => (
                <Bar key={k.key} dataKey={k.key} name={k.label} fill={PALETTE[i % PALETTE.length]} stackId={kind === 'stacked' ? 'a' : undefined} radius={kind === 'stacked' ? undefined : [3, 3, 0, 0]} />
              ))}
            </BarChart>
          )}
        </ResponsiveContainer>
      </div>
      <table className="sr-only">
        <caption>{title}</caption>
        <thead>
          <tr>
            <th scope="col">{data.x}</th>
            {data.keys.map((k) => (
              <th key={k.key} scope="col">
                {k.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rows.map((r, i) => (
            <tr key={i}>
              <th scope="row">{String(r[data.x])}</th>
              {data.keys.map((k) => (
                <td key={k.key}>{fmtValue(r[k.key], unit)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

export function MiniTable({ data }: { data: TableData }) {
  if (!data.rows.length) return <EmptyState title="Nothing to show" description="No rows for these filters." />;
  return (
    <div className="-mx-1 overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead>
          <tr className="border-b border-slate-100">
            {data.columns.map((c) => (
              <th key={c.key} scope="col" className={cn('px-1 py-1.5 text-left text-[11px] font-semibold uppercase tracking-wide text-ink-muted', c.align === 'right' && 'text-right')}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-50">
          {data.rows.map((r, i) => (
            <tr key={i}>
              {data.columns.map((c) => (
                <td key={c.key} className={cn('px-1 py-1.5 text-ink-soft', c.align === 'right' && 'text-right tabular-nums')}>
                  {c.type === 'status' ? <StatusBadge status={String(r[c.key] ?? '')} /> : fmtValue(r[c.key], c.type ?? 'text')}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
