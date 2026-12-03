"""Geometry helpers for geo-fence validation (deterministic, no network calls)."""
from __future__ import annotations

import math

EARTH_RADIUS_M = 6_371_000.0


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dphi, dl = math.radians(lat2 - lat1), math.radians(lng2 - lng1)
    a = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(math.sqrt(a))


def point_in_polygon(lat: float, lng: float, ring: list[list[float]]) -> bool:
    """Ray casting on a GeoJSON ring ([lng, lat] pairs)."""
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if (yi > lat) != (yj > lat) and lng < (xj - xi) * (lat - yi) / ((yj - yi) or 1e-15) + xi:
            inside = not inside
        j = i
    return inside


def inside_fence(fence: dict, lat: float, lng: float) -> tuple[bool, float | None]:
    """Returns (inside, distance_to_centre_m for circles)."""
    if fence.get("shape_type") == "circle":
        c = fence["center"]
        d = haversine_m(lat, lng, c["lat"], c["lng"])
        return d <= float(fence["radius_m"]), round(d, 1)
    ring = fence["geometry"]["coordinates"][0]
    return point_in_polygon(lat, lng, ring), None


def validate_polygon(coords: list[list[float]]) -> list[list[float]]:
    if len(coords) < 3:
        raise ValueError("Polygon needs at least 3 points")
    ring = [list(map(float, c)) for c in coords]
    if ring[0] != ring[-1]:
        ring.append(ring[0])
    for lng, lat in ring:
        if not (-180 <= lng <= 180 and -90 <= lat <= 90):
            raise ValueError("Coordinates must be [lng, lat] within valid ranges")
    return ring
