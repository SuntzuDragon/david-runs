import { PROFILE_POINTS, SHAPE_POINTS } from './model';

/**
 * Shared by the Worker (API streams), the browser (export upload) and the
 * sample generator, so every source reduces a track the same way.
 */

/** Resample a [distance, elevation] series to `n` evenly spaced points. */
export function resampleProfile(
  dist: number[],
  elev: number[],
  n = PROFILE_POINTS,
): [number, number][] {
  const len = Math.min(dist.length, elev.length);
  if (len < 2) return [];
  const total = dist[len - 1]!;
  if (!(total > 0)) return [];
  const out: [number, number][] = [];
  let j = 0;
  for (let i = 0; i < n; i++) {
    const d = (total * i) / (n - 1);
    while (j < len - 2 && dist[j + 1]! < d) j++;
    const d0 = dist[j]!;
    const d1 = dist[j + 1]!;
    const t = d1 > d0 ? Math.min(1, Math.max(0, (d - d0) / (d1 - d0))) : 0;
    const e = elev[j]! + (elev[j + 1]! - elev[j]!) * t;
    out.push([Math.round(d), Math.round(e * 10) / 10]);
  }
  return out;
}

/**
 * Turn lat/lng into an anonymous silhouette. The coordinates are projected
 * locally, centred and scaled so the longest side is 1, which throws away
 * every bit of position and size. Points are picked evenly along the track so
 * a long run and a short one cost the same bytes.
 */
export function shapeFromLatLng(latlng: [number, number][], n = SHAPE_POINTS): [number, number][] {
  if (latlng.length < 2) return [];
  const lat0 = (latlng.reduce((s, p) => s + p[0], 0) / latlng.length) * (Math.PI / 180);
  const xy = latlng.map(([lat, lng]) => [lng * Math.cos(lat0), -lat] as [number, number]);
  return shapeFromXY(xy, n);
}

/** Same as shapeFromLatLng for points that are already planar. */
export function shapeFromXY(xy: [number, number][], n = SHAPE_POINTS): [number, number][] {
  if (xy.length < 2) return [];
  return normalizeShape(pickEvenly(xy, n));
}

export function normalizeShape(pts: [number, number][]): [number, number][] {
  if (pts.length === 0) return [];
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity;
  for (const [x, y] of pts) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const span = Math.max(maxX - minX, maxY - minY) || 1;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const r = (v: number) => Math.round(v * 1000) / 1000;
  return pts.map(([x, y]) => [r((x - cx) / span), r((y - cy) / span)]);
}

/** Evenly spaced points by cumulative path length. */
function pickEvenly(pts: [number, number][], n: number): [number, number][] {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1]!;
    const [x1, y1] = pts[i]!;
    cum.push(cum[i - 1]! + Math.hypot(x1 - x0, y1 - y0));
  }
  const total = cum[cum.length - 1]!;
  if (total === 0) return [pts[0]!];
  const out: [number, number][] = [];
  let j = 0;
  for (let i = 0; i < n; i++) {
    const d = (total * i) / (n - 1);
    while (j < pts.length - 2 && cum[j + 1]! < d) j++;
    const seg = cum[j + 1]! - cum[j]!;
    const t = seg > 0 ? (d - cum[j]!) / seg : 0;
    const [x0, y0] = pts[j]!;
    const [x1, y1] = pts[j + 1]!;
    out.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]);
  }
  return out;
}

/**
 * Minetti et al. (2002) metabolic cost of running on a gradient, J/kg/m.
 * Grade is rise/run, clamped to the ±45% the fit was measured over.
 */
export function minettiCost(grade: number): number {
  const g = Math.max(-0.45, Math.min(0.45, grade));
  return 155.4 * g ** 5 - 30.4 * g ** 4 - 43.3 * g ** 3 + 46.3 * g ** 2 + 19.5 * g + 3.6;
}

/**
 * Flat-equivalent distance of a profile: each stretch is weighted by how much
 * harder it is than flat ground. Dividing by moving time gives a
 * grade-adjusted pace, which is the only fair way to compare a Grandeur
 * climb with a road loop.
 */
export function flatEquivalentDistance(profile: [number, number][]): number {
  let eq = 0;
  const flat = minettiCost(0);
  for (let i = 1; i < profile.length; i++) {
    const [d0, e0] = profile[i - 1]!;
    const [d1, e1] = profile[i]!;
    const run = d1 - d0;
    if (run <= 0) continue;
    eq += run * (minettiCost((e1 - e0) / run) / flat);
  }
  return eq;
}
