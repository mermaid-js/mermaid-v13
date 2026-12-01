/**
 * The venn layout's invariants (R-LAYOUT-3, spec #429 §Testing): what every layout of every
 * model must satisfy. Empty when they hold; otherwise one line per violation. The conformance
 * sweep runs them over the parser-produced corpus, the layout specs over the edge cases.
 *
 * - no number is NaN or infinite;
 * - circle areas are proportional to the sizes (one px² per unit of size for every set; a
 *   repeated set is one circle, at its last size);
 * - circles are inside the chart's box, `width × (height − titleHeight)`;
 * - text: each text node's cell is inside its area's grid and cells within an area do not
 *   overlap; every text node's label lies inside its area's exact stroke-adjusted region unless
 *   the area is flagged `overflow` (warned via `VENN_REGION_TOO_SMALL`, D857);
 * - the labels of different areas do not overlap (a repeated area's copies share one place);
 * - no text node's label meets a set or overlap label, its own area's or a neighbour's (D750);
 * - no two text nodes' labels of different areas overlap (D857);
 * - everything drawn is inside `bounds`.
 */
import { idsKey, setIdOf, type VennModel } from '../model.ts';
import { circleBox, drawnBoxes, overlaps } from './geometry.ts';
import { areaRegion, overlappingSets, rectInRegion } from './region.ts';
import { firstAreaOverlap, indexTextGrid, type GridIndex } from './text-grid.ts';
import type { Circle, Rect, VennCircle, VennLayout } from './types.ts';
import {
  EPS,
  numbers,
  rectInside as inside,
  rectText,
} from '@mermaid-js/shared/testing/layout-invariants';

/** A rectangle as a violation message prints it. */
const printed = (r: Rect): string => rectText(r, 2);

/** The violations of `layout`, laid out from `model`. */
export function vennLayoutViolations(model: VennModel, layout: VennLayout): string[] {
  const out: string[] = [];
  for (const [path, n] of numbers(layout, 'layout')) {
    if (!Number.isFinite(n)) out.push(`${path} is ${n}`);
  }
  if (out.length > 0) return out;
  // Lengths are compared to the canvas: the tolerance scales with it.
  const eps = EPS * Math.max(1, layout.width, layout.height);
  circlesProportional(model, layout, eps, out);
  textInRegions(layout, eps, out);
  labelsApart(layout, eps, out);
  textClearOfLabels(layout, eps, out);
  textNodesApart(layout, eps, out);
  for (const [what, box] of drawnBoxes(layout)) {
    if (!inside(box, layout.bounds, eps)) {
      out.push(`${what} ${printed(box)} is outside the bounds ${printed(layout.bounds)}`);
    }
  }
  return out;
}

/** One circle per set id, inside the chart, its area proportional to the set's last size. */
function circlesProportional(
  model: VennModel,
  layout: VennLayout,
  eps: number,
  out: string[]
): void {
  const lastSize = new Map<string, number>();
  for (const s of model.subsets) {
    const id = setIdOf(s);
    if (id !== undefined) lastSize.set(id, s.size);
  }
  const chart = { x: 0, y: 0, width: layout.width, height: layout.height - layout.titleHeight };
  let perUnit: number | undefined;
  const seen = new Map<string, Readonly<Circle>>();
  for (const area of layout.areas) {
    if (area.kind !== 'set') continue;
    const id = area.sets[0]!;
    const c = area.circle;
    const before = seen.get(id);
    if (before && (before.x !== c.x || before.y !== c.y || before.radius !== c.radius)) {
      out.push(`the copies of set ${id} have different circles`);
    }
    seen.set(id, c);
    const size = lastSize.get(id);
    if (size === undefined || !(size > 0)) {
      out.push(`set ${id} is drawn with size ${String(size)}`);
      continue;
    }
    const k = (Math.PI * c.radius * c.radius) / size;
    perUnit ??= k;
    if (Math.abs(k - perUnit) > EPS * perUnit) {
      out.push(`set ${id}: area per unit of size ${k} is not ${perUnit}`);
    }
    const box = circleBox(c);
    if (!inside(box, chart, eps)) {
      out.push(`set ${id}: circle ${printed(box)} is outside the chart ${printed(chart)}`);
    }
  }
}

/**
 * Each text node's cell in its grid, cells in an area apart, and each non-overflowing area's
 * node labels inside its exact stroke-adjusted region (D857).
 */
function textInRegions(layout: VennLayout, eps: number, out: string[]): void {
  const setCircles = new Map<string, VennCircle>();
  for (const a of layout.areas) if (a.kind === 'set') setCircles.set(a.sets[0]!, a.circle);
  const overlapped = overlappingSets(setCircles);

  for (const t of layout.textAreas) {
    const region = areaRegion(t.sets, setCircles, overlapped);
    t.nodes.forEach((n, i) => {
      if (!t.overflow && !rectInRegion(n.label, region, eps)) {
        out.push(
          `text node ${n.id}: label ${printed(n.label)} crosses the outline of ${t.sets.join(' ∩ ')}`
        );
      }
      if (!inside(n.cell, t.grid, eps)) {
        out.push(
          `text node ${n.id}: cell ${printed(n.cell)} is outside the grid ${printed(t.grid)}`
        );
      }
      for (const other of t.nodes.slice(i + 1)) {
        if (overlaps(n.cell, other.cell, eps)) {
          out.push(`text nodes ${n.id} and ${other.id}: the cells overlap`);
        }
      }
    });
  }
}

/** No two text nodes' labels of different areas overlap (D857). */
function textNodesApart(layout: VennLayout, eps: number, out: string[]): void {
  const indexed: { name: string; index: GridIndex }[] = layout.textAreas.map((t) => ({
    name: t.sets.join(' ∩ '),
    index: indexTextGrid(t.grid, t.nodes),
  }));
  for (let i = 0; i < indexed.length; i++) {
    for (let j = i + 1; j < indexed.length; j++) {
      const hit = firstAreaOverlap(indexed[i]!.index, indexed[j]!.index, eps);
      if (hit) {
        out.push(
          `text node ${hit[0].id} (${indexed[i]!.name}) meets text node ${hit[1].id} (${indexed[j]!.name})`
        );
      }
    }
  }
}

/** Labels of different areas never on top of one another. */
function labelsApart(layout: VennLayout, eps: number, out: string[]): void {
  const labelled = layout.areas.filter((a) => a.label);
  labelled.forEach((a, i) => {
    for (const b of labelled.slice(i + 1)) {
      if (idsKey(a.sets) === idsKey(b.sets)) continue;
      if (overlaps(a.label!, b.label!, eps)) {
        out.push(`labels of ${a.sets.join(' ∩ ')} and ${b.sets.join(' ∩ ')} overlap`);
      }
    }
  });
}

/** No text node's label on a set or overlap label, its own area's or a neighbour's (D750). */
function textClearOfLabels(layout: VennLayout, eps: number, out: string[]): void {
  // A repeated area's copies share one label.
  const labels = new Map<string, Rect>();
  for (const a of layout.areas) if (a.label) labels.set(a.sets.join(' ∩ '), a.label);
  for (const t of layout.textAreas) {
    for (const n of t.nodes) {
      for (const [name, label] of labels) {
        if (overlaps(n.label, label, eps)) out.push(`text node ${n.id} meets the label of ${name}`);
      }
    }
  }
}
