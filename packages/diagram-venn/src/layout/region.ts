/**
 * Exact stroke-adjusted region geometry for venn text layout and invariants (D856): a region's
 * interior is inside every member circle (`r - strokeWidth / 2`) and outside every non-member
 * circle (`r + strokeWidth / 2`, excluding full containers as `solver/regions.ts` does). Both
 * `text-grid.ts` and `invariants.ts` share `rectInRegion` so layout and invariants never diverge.
 */
import { getOverlappingCircles } from '../solver/index.ts';
import type { Circle, Rect, VennCircle } from './types.ts';

/** Stroke-adjusted interior and exterior circles bounding one venn area. */
export interface AreaRegion {
  readonly interior: readonly Circle[];
  readonly exterior: readonly Circle[];
}

/** A closed 1D interval `[lo, hi]`. */
export interface Interval {
  readonly lo: number;
  readonly hi: number;
}

/**
 * Builds the exact stroke-adjusted region of `sets` from all drawn set circles. Circles that
 * completely contain a member circle are excluded from `exterior`, matching `computeTextCentres`.
 */
export function areaRegion(
  sets: readonly string[],
  setCircles: ReadonlyMap<string, VennCircle>,
  overlapped: Readonly<Record<string, readonly string[]>>
): AreaRegion {
  const members = new Set(sets);
  const excluded = new Set<string>();
  for (const id of sets) {
    for (const o of overlapped[id] ?? []) excluded.add(o);
  }
  const interior: Circle[] = [];
  const exterior: Circle[] = [];
  for (const [id, c] of setCircles) {
    if (members.has(id)) {
      interior.push({ x: c.x, y: c.y, radius: Math.max(0, c.radius - c.strokeWidth / 2) });
    } else if (!excluded.has(id)) {
      exterior.push({ x: c.x, y: c.y, radius: c.radius + c.strokeWidth / 2 });
    }
  }
  return { interior, exterior };
}

/** Computes the full-containment map for `setCircles` (for repeated `areaRegion` calls). */
export function overlappingSets(
  setCircles: ReadonlyMap<string, VennCircle>
): Record<string, string[]> {
  const plain: Record<string, Circle> = Object.create(null) as Record<string, Circle>;
  for (const [id, c] of setCircles) plain[id] = c;
  return getOverlappingCircles(plain);
}

/** Whether `rect` lies wholly inside `region` (within tolerance `eps`). */
export function rectInRegion(rect: Rect, region: AreaRegion, eps = 0): boolean {
  if (region.interior.length === 0) return false;
  const x0 = rect.x;
  const y0 = rect.y;
  const x1 = x0 + rect.width;
  const y1 = y0 + rect.height;
  for (const c of region.interior) {
    const r = c.radius + eps;
    if (
      Math.hypot(x0 - c.x, y0 - c.y) > r ||
      Math.hypot(x1 - c.x, y0 - c.y) > r ||
      Math.hypot(x0 - c.x, y1 - c.y) > r ||
      Math.hypot(x1 - c.x, y1 - c.y) > r
    ) {
      return false;
    }
  }
  for (const e of region.exterior) {
    const nearX = Math.max(x0, Math.min(e.x, x1));
    const nearY = Math.max(y0, Math.min(e.y, y1));
    if (Math.hypot(nearX - e.x, nearY - e.y) < e.radius - eps) return false;
  }
  return true;
}

/** Subtracts open interval `(cutLo, cutHi)` from every interval in `spans`. */
function subtractInterval(spans: readonly Interval[], cutLo: number, cutHi: number): Interval[] {
  const out: Interval[] = [];
  for (const s of spans) {
    if (cutHi <= s.lo || cutLo >= s.hi) {
      out.push(s);
    } else {
      if (cutLo > s.lo) out.push({ lo: s.lo, hi: cutLo });
      if (cutHi < s.hi) out.push({ lo: cutHi, hi: s.hi });
    }
  }
  return out;
}

/** Picks the widest interval in `spans`, tie-breaking by midpoint closest to `prefer`. */
function widestInterval(spans: readonly Interval[], prefer: number): Interval | undefined {
  let best: Interval | undefined;
  let bestWidth = -1;
  let bestDist = Infinity;
  for (const s of spans) {
    const width = s.hi - s.lo;
    const dist = Math.abs((s.lo + s.hi) / 2 - prefer);
    if (width > bestWidth || (width === bestWidth && dist < bestDist)) {
      best = s;
      bestWidth = width;
      bestDist = dist;
    }
  }
  return best;
}

/**
 * Widest horizontal interval `[lo, hi]` such that `[lo, hi] × [y0, y1]` lies wholly inside
 * `region`, preferring midpoints closer to `preferX`. Undefined when no positive-width strip fits.
 */
export function bandInterval(
  region: AreaRegion,
  y0: number,
  y1: number,
  preferX: number
): Interval | undefined {
  if (region.interior.length === 0 || y0 > y1) return undefined;
  let lo = -Infinity;
  let hi = Infinity;
  for (const c of region.interior) {
    const dy = Math.max(Math.abs(y0 - c.y), Math.abs(y1 - c.y));
    if (dy >= c.radius) return undefined;
    const dx = Math.sqrt(c.radius * c.radius - dy * dy);
    lo = Math.max(lo, c.x - dx);
    hi = Math.min(hi, c.x + dx);
    if (lo >= hi) return undefined;
  }
  let spans: Interval[] = [{ lo, hi }];
  for (const e of region.exterior) {
    const nearY = Math.max(y0, Math.min(e.y, y1));
    const dy = Math.abs(nearY - e.y);
    if (dy >= e.radius) continue;
    const dx = Math.sqrt(e.radius * e.radius - dy * dy);
    spans = subtractInterval(spans, e.x - dx, e.x + dx);
    if (spans.length === 0) return undefined;
  }
  return widestInterval(spans, preferX);
}

/** Vertical bounds `[lo, hi]` of the intersection of `region`'s interior circles. */
export function interiorYBounds(region: AreaRegion): Interval | undefined {
  if (region.interior.length === 0) return undefined;
  let lo = -Infinity;
  let hi = Infinity;
  for (const c of region.interior) {
    lo = Math.max(lo, c.y - c.radius);
    hi = Math.min(hi, c.y + c.radius);
  }
  return lo < hi ? { lo, hi } : undefined;
}

/**
 * Vertical chord of `region` at `x` holding `preferY` (or the widest one), falling back to the
 * interior circles' vertical bounds when `x` sits outside a tiny stroke-shrunk chord.
 */
export function verticalSpan(region: AreaRegion, x: number, preferY: number): Interval | undefined {
  if (region.interior.length === 0) return undefined;
  let lo = -Infinity;
  let hi = Infinity;
  for (const c of region.interior) {
    const dx = Math.abs(x - c.x);
    if (dx >= c.radius) return interiorYBounds(region);
    const dy = Math.sqrt(c.radius * c.radius - dx * dx);
    lo = Math.max(lo, c.y - dy);
    hi = Math.min(hi, c.y + dy);
  }
  if (lo >= hi) return interiorYBounds(region);
  let spans: Interval[] = [{ lo, hi }];
  for (const e of region.exterior) {
    const dx = Math.abs(x - e.x);
    if (dx >= e.radius) continue;
    const dy = Math.sqrt(e.radius * e.radius - dx * dx);
    spans = subtractInterval(spans, e.y - dy, e.y + dy);
    if (spans.length === 0) return { lo, hi };
  }
  const holding = spans.find((s) => s.lo <= preferY && preferY <= s.hi);
  return holding ?? widestInterval(spans, preferY) ?? { lo, hi };
}
