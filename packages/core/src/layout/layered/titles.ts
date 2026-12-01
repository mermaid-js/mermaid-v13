// A pass over the pixel model, after the routes are final (D850, D857, #675, #1364). A group's
// title sits in its top (or bottom, with `titlePosition`) padding (`groupModels`), where routes
// entering or leaving the group there can run. A title that a route runs through moves along its
// band to the nearest place `endLabelAcross` clear of every route, inside the group's side
// padding; on a tie the left side wins. When no clear slot fits inside the group's current width
// (a tight group), the group widens on the side that needs less extra room (left on a tie) and
// lays out again so the title sits beside the route without overflowing. Uncrossed titles do not
// move. On the grid `placeTitles` does this.
import type { LayoutGraph, LayoutGroup, LayoutModel, LayoutModelGroup } from '../types.ts';
import { pxProfile } from '../units.ts';

/** Extra width needed on the left or right of a tight group whose crossed title needs widening. */
export interface TitleExtra {
  readonly left: number;
  readonly right: number;
}

export type TitleGrow = Map<string, TitleExtra>;

type Span = readonly [number, number];

const EPS = 1e-6;

export function clearTitles(
  graph: LayoutGraph,
  model: LayoutModel,
  padScale: number,
  layOut: (grow: TitleGrow) => LayoutModel
): LayoutModel {
  const grow: TitleGrow = new Map();
  // One pass per nesting level so inner tight groups widen before their ancestors, plus slack for
  // any residual adjustment after widening.
  const maxPasses = Math.max(3, maxGroupDepth(graph) + 2);
  let cur = model;
  for (let pass = 0; pass <= maxPasses; pass++) {
    const need = placePass(graph, cur, padScale, grow);
    if (need.size === 0 || pass === maxPasses) return cur;
    for (const [id, extra] of deepestNeed(graph, need)) {
      const prev = grow.get(id);
      // Only one side grows at a time so `minW` slack is never absorbed on both sides.
      const next: TitleExtra =
        extra.left > 0
          ? { left: (prev?.left ?? 0) + extra.left, right: 0 }
          : { left: 0, right: (prev?.right ?? 0) + extra.right };
      grow.set(id, next);
    }
    cur = layOut(grow);
  }
  return cur;
}

function maxGroupDepth(graph: LayoutGraph): number {
  const parentOf = new Map(graph.groups.map((g) => [g.id, g.parent]));
  let max = 0;
  for (const g of graph.groups) {
    let depth = 0;
    for (let p = g.parent; p !== undefined && depth < graph.groups.length; p = parentOf.get(p))
      depth++;
    if (depth > max) max = depth;
  }
  return max;
}

// Widening an inner group already widens its ancestors; skip any ancestor of a tight group so
// outer groups inherit the new room before deciding if they still need more.
function deepestNeed(graph: LayoutGraph, need: TitleGrow): TitleGrow {
  if (need.size < 2) return need;
  const parentOf = new Map(graph.groups.map((g) => [g.id, g.parent]));
  const skip = new Set<string>();
  for (const id of need.keys()) {
    for (let p = parentOf.get(id); p !== undefined; p = parentOf.get(p))
      if (need.has(p)) skip.add(p);
  }
  if (skip.size === 0) return need;
  const out: TitleGrow = new Map();
  for (const [id, v] of need) if (!skip.has(id)) out.set(id, v);
  return out;
}

// Covered, `d` inside a span's ends: d = gap where a route runs through the title itself, 0 for
// the full clearance band.
const covered = (list: readonly Span[], c: number, d: number): boolean =>
  list.some(([lo, hi]) => c > lo + d && c < hi - d);

// Uncovered span endpoints: candidate title centres immediately beside a blocking route.
const uncovered = (list: readonly Span[]): number[] =>
  list.flat().filter((c) => !covered(list, c, 0));

function placePass(
  graph: LayoutGraph,
  model: LayoutModel,
  padScale: number,
  widened: TitleGrow
): TitleGrow {
  const gap = (graph.metrics ?? pxProfile.engine).endLabelAcross;
  const need: TitleGrow = new Map();
  for (const g of graph.groups) {
    const box = model.groups.get(g.id)!;
    const size = g.title;
    if (!size) continue;
    const { x, y } = box.title;
    const half = size.width / 2;
    const padX = Math.max(g.padding.left, g.padding.right) * padScale;
    const taken = spans(model, y, size.height / 2, gap + half);
    const room = box.width / 2 - padX - half;
    // A group already widened for its title keeps the full `gap` clear (d = 0).
    if (!covered(taken, x, widened.has(g.id) ? 0 : gap)) continue;
    // The nearest end of a span that no span covers, left side on a tie.
    const fits = uncovered(taken).filter((c) => Math.abs(c - box.x) <= room + EPS);
    const at = fits.sort((a, b) => Math.abs(a - x) - Math.abs(b - x) || a - b)[0];
    if (at !== undefined) {
      box.title.x = at;
    } else {
      const grow = tightGrowth(g, box, model, gap, padX, room);
      if (grow) need.set(g.id, grow);
    }
  }
  return need;
}

// Extra `{ left, right }` width needed for a tight group so its title fits beside the routes
// within its clearance bounds, picking the side that adds less width (left on a tie).
function tightGrowth(
  g: LayoutGroup,
  box: LayoutModelGroup,
  model: LayoutModel,
  gap: number,
  padX: number,
  room: number
): TitleExtra | undefined {
  const size = g.title!;
  // When side padding is smaller than `gap`, an edge just outside the border can still reject a
  // title slot inside the padding; include those edges so `placePass` and `tightGrowth` agree.
  const margin = Math.max(0, gap - padX);
  const inside = spans(
    model,
    box.title.y,
    size.height / 2,
    gap + size.width / 2,
    box.x - box.width / 2 - margin,
    box.x + box.width / 2 + margin
  );
  const x = box.title.x;
  const choices = uncovered(inside)
    .map((c) => ({
      c,
      left: Math.max(0, box.x - room - c),
      right: Math.max(0, c - (box.x + room)),
    }))
    .filter((k) => k.left + k.right > EPS);
  choices.sort(
    (a, b) =>
      a.left + a.right - (b.left + b.right) || Math.abs(a.c - x) - Math.abs(b.c - x) || a.c - b.c
  );
  const best = choices[0];
  return best ? { left: best.left, right: best.right } : undefined;
}

// The open spans of title centres that would put a title, `reach` wide either side of its
// centre, over a route segment that runs in the band `half` above and below `y`.
function spans(
  model: LayoutModel,
  y: number,
  half: number,
  reach: number,
  minX = -Infinity,
  maxX = Infinity
): Span[] {
  const out: Span[] = [];
  for (const { points: p } of model.edges.values()) {
    p.forEach((b, i) => {
      const a = p[i - 1];
      if (
        a &&
        Math.min(a.y, b.y) < y + half &&
        Math.max(a.y, b.y) > y - half &&
        Math.max(a.x, b.x) >= minX &&
        Math.min(a.x, b.x) <= maxX
      )
        out.push([Math.min(a.x, b.x) - reach, Math.max(a.x, b.x) + reach]);
    });
  }
  return out;
}
