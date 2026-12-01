import type { EndMarker, Point, RoutePoint, Side } from '../types.ts';

/** The axis a side faces along, and which way is out of the box. */
export const OUTWARD: Readonly<Record<Side, { axis: 'x' | 'y'; sign: 1 | -1 }>> = {
  top: { axis: 'y', sign: -1 },
  bottom: { axis: 'y', sign: 1 },
  left: { axis: 'x', sign: -1 },
  right: { axis: 'x', sign: 1 },
};

/** A box: left, top, right, bottom. */
export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * The box a marker at the end `points[0]` is drawn in (`LayoutEdge.startMarker`, #201): out along
 * the first leg (its own direction on straight routes, else straight `out` of the end's side),
 * `marker.width` across, centred on the line.
 */
export function markerRect(
  points: readonly RoutePoint[],
  out: { axis: 'x' | 'y'; sign: 1 | -1 },
  marker: EndMarker,
  straight: boolean
): Rect {
  const a = points[0]!;
  const b = points[1] ?? a;
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const side = { x: out.axis === 'x' ? out.sign : 0, y: out.axis === 'y' ? out.sign : 0 };
  const along = straight && len > 0;
  const dx = along ? (b.x - a.x) / len : side.x;
  const dy = along ? (b.y - a.y) / len : side.y;
  const h = marker.width / 2;
  const r = marker.length;
  const xs = [a.x - dy * h, a.x + dy * h, a.x + dx * r - dy * h, a.x + dx * r + dy * h];
  const ys = [a.y + dx * h, a.y - dx * h, a.y + dy * r + dx * h, a.y + dy * r - dx * h];
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/** The box of size `s` centred on `c`. */
export function rectOf(c: Point, s: { width: number; height: number }): Rect {
  return {
    x0: c.x - s.width / 2,
    y0: c.y - s.height / 2,
    x1: c.x + s.width / 2,
    y1: c.y + s.height / 2,
  };
}

/** Overlap by more than float noise; boxes that share an edge are clear. */
export function hits(a: Rect, b: Rect): boolean {
  const e = 1e-6;
  return a.x0 < b.x1 - e && b.x0 < a.x1 - e && a.y0 < b.y1 - e && b.y0 < a.y1 - e;
}

/** True when `r` (grown by `pad`) meets the segment from `a` to `b`. */
export function hitsSegment(r: Rect, a: Point, b: Point, pad = 1): boolean {
  let t0 = 0;
  let t1 = 1;
  const clip = (o: number, d: number, lo: number, hi: number): boolean => {
    if (Math.abs(d) < 1e-9) return o > lo && o < hi;
    const u = (lo - o) / d;
    const v = (hi - o) / d;
    t0 = Math.max(t0, Math.min(u, v));
    t1 = Math.min(t1, Math.max(u, v));
    return t0 < t1;
  };
  return (
    clip(a.x, b.x - a.x, r.x0 - pad, r.x1 + pad) && clip(a.y, b.y - a.y, r.y0 - pad, r.y1 + pad)
  );
}
