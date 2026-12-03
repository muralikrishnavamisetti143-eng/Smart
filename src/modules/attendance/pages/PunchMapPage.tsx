import { useMemo, useState } from 'react';
import { Lock, MapPin } from 'lucide-react';
import { Alert, Card, CardHeader, DataTable, EmptyState, ErrorState, FilterBar, Input, PageHeader, Select, Skeleton, StatCard, StatusBadge, type Column } from '@/components/ui';
import { toOptions, useDepartments, useFacilities } from '@/api/lookups';
import { apiErrorMessage } from '@/lib/http';
import { formatTime } from '@/lib/utils';
import { usePunchMap } from '../api';
import { FenceMap, MapLegend } from '../components/FenceMap';
import { EmployeeCell, SourceChip } from '../components/shared';
import { fmtBizDate, orgToday } from '../time';
import type { MapPoint } from '../types';

export default function PunchMapPage() {
  const [date, setDate] = useState(orgToday());
  const [facility, setFacility] = useState('');
  const [department, setDepartment] = useState('');
  const facilities = useFacilities();
  const departments = useDepartments(facility || undefined);
  const map = usePunchMap({ date, facility_id: facility, department_id: department });
  const d = map.data;

  const stats = useMemo(() => {
    if (!d) return null;
    if (d.precise) return { total: d.points.length, inside: d.points.filter((p) => p.inside === true).length, outside: d.points.filter((p) => p.inside === false).length, flagged: d.points.filter((p) => p.validation === 'flagged').length };
    return d.aggregates.reduce((a, x) => ({ total: a.total + x.total, inside: a.inside + x.inside, outside: a.outside + x.outside, flagged: a.flagged + x.flagged }), { total: 0, inside: 0, outside: 0, flagged: 0 });
  }, [d]);

  const columns: Column<MapPoint>[] = [
    { key: 'emp', header: 'Employee', cell: (p) => <EmployeeCell emp={p.employee} /> },
    { key: 'time', header: 'Time', cell: (p) => `${p.direction === 'in' ? 'In' : 'Out'} · ${formatTime(p.timestamp)}` },
    { key: 'src', header: 'Source', cell: (p) => <SourceChip source={p.source} /> },
    { key: 'fence', header: 'Fence', cell: (p) => (p.inside === true ? <StatusBadge status="ok" label="Inside" /> : p.inside === false ? <StatusBadge status="failed" label="Outside" /> : <span className="text-ink-muted">No rule</span>) },
    { key: 'res', header: 'Result', cell: (p) => <StatusBadge status={p.validation} /> },
    { key: 'coord', header: 'Coordinates', cell: (p) => <span className="font-mono text-xs">{p.lat.toFixed(5)}, {p.lng.toFixed(5)}</span> },
  ];

  return (
    <div>
      <PageHeader title="Punch-location map" subtitle="Where mobile and web punches were made. Punch points only — location is captured at punch time; there is no continuous tracking or movement trail." />
      <FilterBar>
        <Input type="date" aria-label="Date" value={date} max={orgToday()} onChange={(e) => setDate(e.target.value || orgToday())} />
        <Select aria-label="Facility" value={facility} onChange={(e) => { setFacility(e.target.value); setDepartment(''); }} options={toOptions(facilities.data)} placeholder="All facilities" />
        <Select aria-label="Department" value={department} onChange={(e) => setDepartment(e.target.value)} options={toOptions(departments.data)} placeholder="All departments" />
      </FilterBar>

      {d && !d.precise && (
        <Alert tone="blue" className="mb-4" title="Coarse view">
          <span className="inline-flex items-center gap-1">
            <Lock className="h-3.5 w-3.5" /> Precise punch coordinates are restricted to geo-fence administrators. You see counts per facility (inside / outside fence) only.
          </span>
        </Alert>
      )}

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {!stats ? (
          Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[84px]" />)
        ) : (
          <>
            <StatCard label="GPS / web punches" value={stats.total} icon={MapPin} />
            <StatCard label="Inside fence" value={stats.inside} tone="green" />
            <StatCard label="Outside fence" value={stats.outside} tone="red" />
            <StatCard label="Flagged" value={stats.flagged} tone="amber" />
          </>
        )}
      </div>

      <Card padded={false} className="mb-4 p-3">
        {map.isLoading ? (
          <Skeleton className="h-[460px] w-full" />
        ) : map.isError ? (
          <ErrorState message={apiErrorMessage(map.error)} onRetry={() => map.refetch()} />
        ) : d ? (
          <>
            <FenceMap fences={d.fences} points={d.points} aggregates={d.precise ? [] : d.aggregates} height={460} fitKey={`${date}|${facility}|${department}|${d.precise}`} />
            <MapLegend showPoints={d.precise} />
          </>
        ) : null}
      </Card>

      {d?.precise && (
        <Card padded={false}>
          <div className="p-4 pb-0">
            <CardHeader title={`Punch points — ${fmtBizDate(date)}`} subtitle="Access to this list is audited." />
          </div>
          <DataTable columns={columns} rows={d.points.slice().sort((a, b) => b.timestamp.localeCompare(a.timestamp))} rowKey={(p) => p.id} dense empty={<EmptyState title="No GPS or web punches" description="Kiosk and card punches have no GPS coordinates." />} />
        </Card>
      )}
    </div>
  );
}
