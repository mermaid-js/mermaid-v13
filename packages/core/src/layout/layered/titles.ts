// A pass over the pixel model, after the routes are final (D850, D865, #675, #1364). A group's
// title sits in its top (or bottom, with `titlePosition`) padding (`groupModels`), where routes
// entering or leaving the group there can run. A title that a route runs through moves along its
// band to the nearest place `endLabelAcross` clear of every route, inside the group's side
// padding; on a tie the left side wins. When no clear slot fits inside the group's current width
// (a tight group), the group widens on the side that needs less extra room (left on a tie) and
// lays out again so the title sits beside the route without overflowing. Uncrossed titles do not
// move. On the grid `placeTitles` does this.
import type { LayoutGraph, LayoutModel } from '../types.ts';
import { pxProfile } from '../units.ts';

/** Signed extra width per tight group: negative widens left, positive widens right. */
export type TitleGrow = Map<string, number>;

export function clearTitles(
  graph: LayoutGraph,
  model: LayoutModel,
  layOut: (grow: TitleGrow) => LayoutModel
): LayoutModel {
  const gap = (graph.metrics ?? pxProfile.engine).endLabelAcross;
  const grow: TitleGrow = new Map();
  let cur = model;
  for (let pass = 0; ; pass++) {
    const need: TitleGrow = new Map();
    // Every route segment once per pass, as its x span then its y span.
    const spans: number[] = [];
    for (const { points: p } of cur.edges.values())
      for (let i = 1; i < p.length; i++) {
        const a = p[i - 1]!;
        const b = p[i]!;
        spans.push(Math.min(a.x, b.x), Math.max(a.x, b.x), Math.min(a.y, b.y), Math.max(a.y, b.y));
      }
    for (const g of graph.groups) {
      const box = cur.groups.get(g.id)!;
      const size = g.title;
      if (!size) continue;
      const { x, y } = box.title;
      const half = size.width / 2;
      const rh = size.height / 2;
      const reach = gap + half;
      const hw = box.width / 2;
      const room = hw - Math.max(g.padding.left, g.padding.right) - half;
      const lim = Math.max(hw, room + reach);
      const taken: (readonly [number, number])[] = [];
      for (let k = 0; k < spans.length; k += 4)
        if (
          spans[k + 2]! < y + rh &&
          spans[k + 3]! > y - rh &&
          spans[k + 1]! >= box.x - lim &&
          spans[k]! <= box.x + lim
        )
          taken.push([spans[k]! - reach, spans[k + 1]! + reach]);
      const hit = (c: number, d: number): boolean =>
        taken.some(([lo, hi]) => c > lo + d && c < hi - d);
      if (!hit(x, grow.has(g.id) ? 0 : gap)) continue;
      const over = (c: number) => Math.max(0, Math.abs(c - box.x) - room);
      const nz = (v: number) => (Math.abs(v) > 1e-6 ? v : 0);
      const c = taken
        .flat()
        .filter((v) => !hit(v, 0))
        .sort(
          (a, k) => nz(over(a) - over(k)) || nz(Math.abs(a - x) - Math.abs(k - x)) || a - k
        )[0]!;
      const d = over(c);
      if (d > 1e-6) need.set(g.id, c < box.x ? -d : d);
      else box.title.x = c;
    }
    if (!need.size || pass > graph.groups.length) return cur;
    for (const [id, d] of need) {
      if (graph.groups.some((g) => g.parent === id && need.has(g.id))) continue;
      const p = grow.get(id) ?? 0;
      grow.set(id, p * d > 0 ? p + d : d);
    }
    cur = layOut(grow);
  }
}
