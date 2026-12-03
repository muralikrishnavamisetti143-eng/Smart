import { useEffect, useMemo } from 'react';
import { Circle, CircleMarker, MapContainer, Polygon, TileLayer, Tooltip, useMap, useMapEvents } from 'react-leaflet';
import L from 'leaflet';
import { env } from '@/config/env';
import { formatTime } from '@/lib/utils';
import type { GeoFence, LatLng, MapAggregate, MapPoint } from '../types';

const FENCE_COLOR: Record<GeoFence['type'], string> = { facility: '#2563eb', home: '#7c3aed', zone: '#0d9488' };
const POINT_COLOR = { accepted: '#059669', flagged: '#d97706', rejected: '#dc2626' } as const;

export interface DraftFence {
  shape: 'circle' | 'polygon';
  center: LatLng | null;
  radius_m: number | null;
  polygon: [number, number][];
}

function FitBounds({ coords, fitKey }: { coords: [number, number][]; fitKey: string }) {
  const map = useMap();
  useEffect(() => {
    if (!coords.length) return;
    if (coords.length === 1) map.setView(coords[0]!, 16);
    else map.fitBounds(L.latLngBounds(coords), { padding: [30, 30], maxZoom: 17 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey]);
  return null;
}

function ClickCapture({ onClick }: { onClick: (p: LatLng) => void }) {
  useMapEvents({ click: (e) => onClick({ lat: +e.latlng.lat.toFixed(6), lng: +e.latlng.lng.toFixed(6) }) });
  return null;
}

/**
 * Map of geo-fences, punch points (permissioned, no trails) and/or coarse per-facility aggregates.
 * In edit mode, clicking the map sets the circle centre or appends a polygon vertex.
 */
export function FenceMap({
  fences = [],
  points = [],
  aggregates = [],
  draft,
  selectedId,
  onSelect,
  onMapClick,
  height = 420,
  fitKey,
}: {
  fences?: GeoFence[];
  points?: MapPoint[];
  aggregates?: MapAggregate[];
  draft?: DraftFence | null;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  onMapClick?: (p: LatLng) => void;
  height?: number;
  fitKey?: string;
}) {
  const coords = useMemo(() => {
    const c: [number, number][] = [];
    if (draft) {
      if (draft.shape === 'circle' && draft.center) c.push([draft.center.lat, draft.center.lng]);
      draft.polygon.forEach((v) => c.push(v));
    }
    if (!c.length) {
      const sel = fences.find((f) => f.id === selectedId);
      const list = sel ? [sel] : fences;
      list.forEach((f) => {
        if (f.shape === 'polygon') f.polygon?.forEach((v) => c.push(v));
        else if (f.center) {
          const r = (f.radius_m ?? 100) / 111_000;
          c.push([f.center.lat - r, f.center.lng - r], [f.center.lat + r, f.center.lng + r]);
        }
      });
      points.forEach((p) => c.push([p.lat, p.lng]));
      aggregates.forEach((a) => c.push([a.lat, a.lng]));
    }
    return c;
  }, [fences, points, aggregates, draft, selectedId]);

  const center: [number, number] = coords[0] ?? [12.9716, 77.5946];

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200" style={{ height }}>
      <MapContainer center={center} zoom={14} scrollWheelZoom className="h-full w-full" style={{ height: '100%', cursor: onMapClick ? 'crosshair' : undefined }}>
        <TileLayer url={env.mapTileUrl} attribution={env.mapAttribution} />
        <FitBounds coords={coords} fitKey={fitKey ?? `${selectedId ?? ''}|${fences.length}|${points.length}|${aggregates.length}|${draft ? 'd' : ''}`} />
        {onMapClick && <ClickCapture onClick={onMapClick} />}

        {fences.map((f) => {
          const color = FENCE_COLOR[f.type];
          const selected = f.id === selectedId;
          const style = { color, weight: selected ? 3 : 1.5, fillOpacity: selected ? 0.18 : 0.08, dashArray: f.status === 'inactive' ? '6 6' : undefined };
          const handlers = onSelect ? { click: () => onSelect(f.id) } : undefined;
          const label = (
            <Tooltip sticky>
              <span className="font-medium">{f.name}</span> · {f.type}
              {f.shape === 'circle' && f.radius_m ? ` · ${f.radius_m} m` : ''}
            </Tooltip>
          );
          if (draft && selected) return null;
          return f.shape === 'polygon' && f.polygon ? (
            <Polygon key={f.id} positions={f.polygon} pathOptions={style} eventHandlers={handlers}>
              {label}
            </Polygon>
          ) : f.center && f.radius_m ? (
            <Circle key={f.id} center={[f.center.lat, f.center.lng]} radius={f.radius_m} pathOptions={style} eventHandlers={handlers}>
              {label}
            </Circle>
          ) : null;
        })}

        {draft && draft.shape === 'circle' && draft.center && (
          <>
            <Circle center={[draft.center.lat, draft.center.lng]} radius={draft.radius_m ?? 100} pathOptions={{ color: '#ea580c', weight: 2.5, fillOpacity: 0.15 }} />
            <CircleMarker center={[draft.center.lat, draft.center.lng]} radius={5} pathOptions={{ color: '#ea580c', fillOpacity: 1 }}>
              <Tooltip>Centre</Tooltip>
            </CircleMarker>
          </>
        )}
        {draft && draft.shape === 'polygon' && draft.polygon.length > 0 && (
          <>
            {draft.polygon.length >= 3 && <Polygon positions={draft.polygon} pathOptions={{ color: '#ea580c', weight: 2.5, fillOpacity: 0.15 }} />}
            {draft.polygon.map((v, i) => (
              <CircleMarker key={i} center={v} radius={5} pathOptions={{ color: '#ea580c', fillOpacity: 1 }}>
                <Tooltip>Point {i + 1}</Tooltip>
              </CircleMarker>
            ))}
          </>
        )}

        {points.map((p) => (
          <CircleMarker key={p.id} center={[p.lat, p.lng]} radius={6} pathOptions={{ color: '#fff', weight: 1.5, fillColor: POINT_COLOR[p.validation], fillOpacity: 0.95 }}>
            <Tooltip>
              <div className="text-xs">
                <div className="font-medium">{p.employee?.name ?? 'Employee'}</div>
                <div>
                  {p.direction === 'in' ? 'Check-in' : 'Check-out'} · {formatTime(p.timestamp)} · {p.validation}
                </div>
                <div>{p.inside === true ? 'Inside fence' : p.inside === false ? 'Outside fence' : 'No fence rule'}</div>
              </div>
            </Tooltip>
          </CircleMarker>
        ))}

        {aggregates.map((a) => (
          <CircleMarker key={a.facility_id} center={[a.lat, a.lng]} radius={Math.min(28, 10 + Math.sqrt(a.total) * 3)} pathOptions={{ color: '#1d4ed8', fillColor: '#3b82f6', fillOpacity: 0.35 }}>
            <Tooltip permanent direction="top">
              <div className="text-xs">
                <div className="font-medium">{a.facility_name}</div>
                <div>
                  {a.inside} inside · {a.outside} outside · {a.flagged} flagged
                </div>
              </div>
            </Tooltip>
          </CircleMarker>
        ))}
      </MapContainer>
    </div>
  );
}

export function MapLegend({ showPoints }: { showPoints?: boolean }) {
  const dot = (c: string) => <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: c }} aria-hidden />;
  return (
    <div className="mt-2 flex flex-wrap gap-4 text-xs text-ink-muted">
      <span className="inline-flex items-center gap-1.5">{dot(FENCE_COLOR.facility)} Facility fence</span>
      <span className="inline-flex items-center gap-1.5">{dot(FENCE_COLOR.home)} Home fence</span>
      <span className="inline-flex items-center gap-1.5">{dot(FENCE_COLOR.zone)} Field zone</span>
      {showPoints && (
        <>
          <span className="inline-flex items-center gap-1.5">{dot(POINT_COLOR.accepted)} Accepted punch</span>
          <span className="inline-flex items-center gap-1.5">{dot(POINT_COLOR.flagged)} Flagged punch</span>
          <span className="inline-flex items-center gap-1.5">{dot(POINT_COLOR.rejected)} Rejected attempt</span>
        </>
      )}
    </div>
  );
}
