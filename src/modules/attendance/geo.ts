/** Geo helpers shared by the UI and the mock backend (the real backend re-validates every punch). */
import type { GeoFence, LatLng } from './types';

const EARTH_RADIUS_M = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in metres. */
export function haversine(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Ray-casting point-in-polygon. Polygon vertices are [lat, lng]. */
export function pointInPolygon(p: LatLng, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = poly[i]!;
    const [yj, xj] = poly[j]!;
    const intersect = yi > p.lat !== yj > p.lat && p.lng < ((xj - xi) * (p.lat - yi)) / (yj - yi || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** Approximate distance (m) from a point to a polygon's boundary using a local equirectangular projection. */
function distanceToPolygonEdge(p: LatLng, poly: [number, number][]): number {
  const kx = 111_320 * Math.cos(rad(p.lat));
  const ky = 110_540;
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const ax = (poly[j]![1] - p.lng) * kx;
    const ay = (poly[j]![0] - p.lat) * ky;
    const bx = (poly[i]![1] - p.lng) * kx;
    const by = (poly[i]![0] - p.lat) * ky;
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1e-12)));
    const cx = ax + t * dx;
    const cy = ay + t * dy;
    best = Math.min(best, Math.sqrt(cx * cx + cy * cy));
  }
  return best;
}

export function polygonCentroid(poly: [number, number][]): LatLng {
  const n = poly.length || 1;
  return { lat: poly.reduce((a, v) => a + v[0], 0) / n, lng: poly.reduce((a, v) => a + v[1], 0) / n };
}

export function fenceCenter(f: Pick<GeoFence, 'shape' | 'center' | 'polygon'>): LatLng | null {
  if (f.shape === 'circle') return f.center;
  return f.polygon?.length ? polygonCentroid(f.polygon) : null;
}

/** Tests a point against a fence. `distance_m` = distance outside the boundary (0 when inside). */
export function testFence(f: Pick<GeoFence, 'shape' | 'center' | 'radius_m' | 'polygon'>, p: LatLng): { inside: boolean; distance_m: number } {
  if (f.shape === 'circle' && f.center && f.radius_m) {
    const d = haversine(f.center, p);
    return { inside: d <= f.radius_m, distance_m: Math.max(0, Math.round(d - f.radius_m)) };
  }
  if (f.shape === 'polygon' && f.polygon && f.polygon.length >= 3) {
    const inside = pointInPolygon(p, f.polygon);
    return { inside, distance_m: inside ? 0 : Math.round(distanceToPolygonEdge(p, f.polygon)) };
  }
  return { inside: false, distance_m: Infinity };
}

/** Offset a point by metres north/east (used for demo location simulation and seeding). */
export function offsetMeters(p: LatLng, north: number, east: number): LatLng {
  return { lat: p.lat + north / 110_540, lng: p.lng + east / (111_320 * Math.cos(rad(p.lat))) };
}
