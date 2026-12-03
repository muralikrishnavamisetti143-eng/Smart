import { useEffect } from 'react';
import { Circle, CircleMarker, MapContainer, Polygon, TileLayer, useMap, useMapEvents } from 'react-leaflet';
import { Undo2, Trash2 } from 'lucide-react';
import { env } from '@/config/env';
import { Button, Field, FormGrid, Input, Select } from '@/components/ui';
import type { Facility } from '@/api/lookups';

export type Geofence = NonNullable<Facility['geofence']>;

const DEFAULT_CENTER = { lat: 12.9716, lng: 77.5946 };

function ClickCapture({ onClick }: { onClick: (lat: number, lng: number) => void }) {
  useMapEvents({ click: (e) => onClick(Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6))) });
  return null;
}

function Recenter({ lat, lng }: { lat: number; lng: number }) {
  const map = useMap();
  useEffect(() => {
    map.setView([lat, lng], map.getZoom(), { animate: true });
  }, [lat, lng, map]);
  return null;
}

/**
 * Geo-fence editor: circle (click to set centre, radius in metres) or polygon (click to add
 * vertices). Coordinates can also be typed for keyboard-only use.
 */
export function GeofenceEditor({ value, onChange }: { value: Geofence | undefined; onChange: (g: Geofence) => void }) {
  const g: Geofence = value ?? { type: 'circle', center: DEFAULT_CENTER, radius_m: 200 };
  const center = g.center ?? (g.polygon?.length ? { lat: g.polygon[0]![0], lng: g.polygon[0]![1] } : DEFAULT_CENTER);
  const radiusInvalid = g.type === 'circle' && (!g.radius_m || g.radius_m < 25 || g.radius_m > 5000);
  const polyInvalid = g.type === 'polygon' && (g.polygon?.length ?? 0) < 3;

  const onMapClick = (lat: number, lng: number) => {
    if (g.type === 'circle') onChange({ ...g, center: { lat, lng } });
    else onChange({ ...g, center: g.center ?? { lat, lng }, polygon: [...(g.polygon ?? []), [lat, lng]] });
  };

  return (
    <div className="space-y-3">
      <FormGrid cols={4}>
        <Field label="Shape">
          <Select
            value={g.type}
            onChange={(e) => onChange(e.target.value === 'polygon' ? { type: 'polygon', center, polygon: g.polygon ?? [] } : { type: 'circle', center, radius_m: g.radius_m ?? 200 })}
            options={[
              { value: 'circle', label: 'Circle (radius)' },
              { value: 'polygon', label: 'Polygon' },
            ]}
          />
        </Field>
        <Field label="Centre latitude">
          <Input type="number" step="0.000001" value={center.lat} onChange={(e) => onChange({ ...g, center: { lat: Number(e.target.value), lng: center.lng } })} />
        </Field>
        <Field label="Centre longitude">
          <Input type="number" step="0.000001" value={center.lng} onChange={(e) => onChange({ ...g, center: { lat: center.lat, lng: Number(e.target.value) } })} />
        </Field>
        {g.type === 'circle' ? (
          <Field label="Radius (m)" error={radiusInvalid ? '25 – 5000 m' : undefined}>
            <Input type="number" min={25} max={5000} step={5} value={g.radius_m ?? ''} invalid={radiusInvalid} onChange={(e) => onChange({ ...g, radius_m: Number(e.target.value) })} />
          </Field>
        ) : (
          <Field label="Vertices" error={polyInvalid ? 'At least 3 points' : undefined}>
            <div className="flex gap-1">
              <Button size="sm" variant="outline" icon={<Undo2 className="h-3.5 w-3.5" />} disabled={!g.polygon?.length} onClick={() => onChange({ ...g, polygon: (g.polygon ?? []).slice(0, -1) })}>
                Undo
              </Button>
              <Button size="sm" variant="outline" icon={<Trash2 className="h-3.5 w-3.5" />} disabled={!g.polygon?.length} onClick={() => onChange({ ...g, polygon: [] })}>
                Clear
              </Button>
            </div>
          </Field>
        )}
      </FormGrid>
      {g.type === 'circle' && (
        <input
          type="range"
          min={25}
          max={1500}
          step={5}
          value={g.radius_m ?? 200}
          onChange={(e) => onChange({ ...g, radius_m: Number(e.target.value) })}
          className="w-full accent-brand-600"
          aria-label="Geo-fence radius in metres"
        />
      )}
      <div className="h-72 overflow-hidden rounded-lg border border-slate-200">
        <MapContainer center={[center.lat, center.lng]} zoom={16} className="h-full w-full" scrollWheelZoom>
          <TileLayer url={env.mapTileUrl} attribution={env.mapAttribution} />
          <ClickCapture onClick={onMapClick} />
          <Recenter lat={center.lat} lng={center.lng} />
          {g.type === 'circle' && g.center && <Circle center={[g.center.lat, g.center.lng]} radius={g.radius_m || 0} pathOptions={{ color: '#2563eb', fillOpacity: 0.15 }} />}
          {g.type === 'polygon' && (g.polygon?.length ?? 0) >= 2 && <Polygon positions={g.polygon!} pathOptions={{ color: '#2563eb', fillOpacity: 0.15 }} />}
          {g.type === 'polygon' && g.polygon?.map((p, i) => <CircleMarker key={i} center={p} radius={4} pathOptions={{ color: '#1d4ed8' }} />)}
          <CircleMarker center={[center.lat, center.lng]} radius={5} pathOptions={{ color: '#dc2626', fillOpacity: 1 }} />
        </MapContainer>
      </div>
      <p className="text-xs text-ink-muted">
        {g.type === 'circle' ? 'Click the map to move the centre. Mobile punches outside this circle are flagged or blocked per the attendance policy.' : 'Click the map to add boundary points in order. Use Undo to remove the last point.'}
      </p>
    </div>
  );
}

export function geofenceValid(g?: Geofence) {
  if (!g) return false;
  if (g.type === 'circle') return !!g.center && !!g.radius_m && g.radius_m >= 25 && g.radius_m <= 5000;
  return (g.polygon?.length ?? 0) >= 3;
}
