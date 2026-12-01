import { describe, expect, it } from 'vitest';
import { layered, pxProfile, titleCrossings, validateLayout } from '../index.ts';
import type { LayoutEdge, LayoutGraph, LayoutGroup, LayoutModel, LayoutNode } from '../types.ts';

const GAP = pxProfile.engine.endLabelAcross;
const PAD = 20;
const SPACING = { node: 20, rank: 50, edge: 20 };

function baseGraph(
  nodes: LayoutNode[],
  edges: LayoutEdge[],
  groups: LayoutGroup[],
  extra: Partial<LayoutGraph> = {}
): LayoutGraph {
  return {
    direction: 'TB',
    nodes,
    edges,
    groups,
    spacing: SPACING,
    ...extra,
  };
}

function group(
  id: string,
  title?: { width: number; height: number },
  extra: Partial<LayoutGroup> = {}
): LayoutGroup {
  return {
    id,
    padding: { top: 20, right: PAD, bottom: 20, left: PAD },
    ...(title ? { title } : {}),
    ...extra,
  };
}

/** X coordinate where edge `edgeId` crosses the title band of `groupId`. */
function routeXInBand(model: LayoutModel, edgeId: string, groupId: string): number {
  const y = model.groups.get(groupId)!.title.y;
  const pts = model.edges.get(edgeId)!.points;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    if ((a.y <= y && b.y >= y) || (b.y <= y && a.y >= y)) {
      if (a.y === b.y) return (a.x + b.x) / 2;
      return a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y);
    }
  }
  throw new Error(`edge '${edgeId}' does not cross band y=${y}`);
}

describe('layered group title clearing (D850, #675)', () => {
  it('moves a centred title left on a tie when an edge enters straight through its centre', () => {
    const title = { width: 40, height: 14 };
    const g = baseGraph(
      [
        { id: 'a', width: 60, height: 30 },
        { id: 'b', width: 200, height: 30, parent: 'g' },
      ],
      [{ id: 'e', source: 'a', target: 'b', minLen: 1 }],
      [group('g', title)]
    );
    const model = layered(g);
    expect(validateLayout(g, model)).toEqual([]);
    expect(titleCrossings(g, model)).toEqual([]);
    const box = model.groups.get('g')!;
    const rx = routeXInBand(model, 'e', 'g');
    expect(rx).toBeCloseTo(box.x, 6);
    // Left side wins the tie, `endLabelAcross` (6 px) clear of the route.
    expect(box.title.x).toBeCloseTo(rx - GAP - title.width / 2, 6);
    expect(box.title.x - title.width / 2).toBeGreaterThanOrEqual(box.x - box.width / 2 + PAD);
  });

  it('moves a crossed title to the nearer clear side (right when route is left of centre, left when right)', () => {
    const title = { width: 80, height: 14 };
    // Inside `g`: `b` sits over `c1(60)` and `c2(160)` -> `b` is 25 px left of `g.x` (inside the
    // 80-wide centred title). Both sides fit in padding, and right is nearer to `g.x`.
    const leftEntry = baseGraph(
      [
        { id: 'a', width: 40, height: 30 },
        { id: 'b', width: 40, height: 30, parent: 'g' },
        { id: 'c1', width: 60, height: 30, parent: 'g' },
        { id: 'c2', width: 160, height: 30, parent: 'g' },
      ],
      [
        { id: 'e', source: 'a', target: 'b', minLen: 1 },
        { id: 'e1', source: 'b', target: 'c1', minLen: 1 },
        { id: 'e2', source: 'b', target: 'c2', minLen: 1 },
      ],
      [group('g', title)]
    );
    const mRight = layered(leftEntry);
    const bRight = mRight.groups.get('g')!;
    const rxLeft = routeXInBand(mRight, 'e', 'g');
    expect(rxLeft).toBeLessThan(bRight.x);
    expect(titleCrossings(leftEntry, mRight)).toEqual([]);
    expect(bRight.title.x - title.width / 2).toBeCloseTo(rxLeft + GAP, 4);

    // Mirror: `c1(160)` and `c2(60)` -> `b` is 25 px right of `g.x` -> left side is nearer.
    const rightEntry = baseGraph(
      [
        { id: 'a', width: 40, height: 30 },
        { id: 'b', width: 40, height: 30, parent: 'g' },
        { id: 'c1', width: 160, height: 30, parent: 'g' },
        { id: 'c2', width: 60, height: 30, parent: 'g' },
      ],
      [
        { id: 'e', source: 'a', target: 'b', minLen: 1 },
        { id: 'e1', source: 'b', target: 'c1', minLen: 1 },
        { id: 'e2', source: 'b', target: 'c2', minLen: 1 },
      ],
      [group('g', title)]
    );
    const mLeft = layered(rightEntry);
    const bLeft = mLeft.groups.get('g')!;
    const rxRight = routeXInBand(mLeft, 'e', 'g');
    expect(rxRight).toBeGreaterThan(bLeft.x);
    expect(titleCrossings(rightEntry, mLeft)).toEqual([]);
    expect(bLeft.title.x + title.width / 2).toBeCloseTo(rxRight - GAP, 4);
  });

  it('keeps a gap clear of every crossing edge in the band and stays within padding bounds', () => {
    const title = { width: 70, height: 14 };
    // Three siblings: n1(60) at 50, n2(60) at 130, n3(140) at 250 -> g.width = 340, centre = 170.
    // Wait: n1(80) + 20 + n2(40) + 20 + n3(140) -> g.width = 340, centre = 170, n1=60, n2=140, n3=250.
    // Actually put n1(100), n2(40), n3(100) -> centre = 160, n2 = 160; add edges to n1(70) and n2(160):
    // Left of n2 (160 - 6 - 35 = 119, span 84..154) is clear of n1(70), wait: make n1 closer!
    // n1(50), n2(50), n3(140): PAD=20, SPACING.node=20 -> g.width = 20+50+20+50+20+140+20 = 320, g.x = 160.
    // n1 at 45, n2 at 115, n3 at 230. Title width 100 (centred 110..210) -> e2(115) crosses it.
    // Even better: n1(100), n2(40), n3(40), n4(100): e to n2 and n3 -> both cross a 100-wide title!
    const g = baseGraph(
      [
        { id: 'top1', width: 40, height: 30 },
        { id: 'top2', width: 40, height: 30 },
        { id: 'n1', width: 80, height: 30, parent: 'g' },
        { id: 'n2', width: 40, height: 30, parent: 'g' },
        { id: 'n3', width: 140, height: 30, parent: 'g' },
      ],
      [
        { id: 'e1', source: 'top1', target: 'n1', minLen: 1 },
        { id: 'e2', source: 'top2', target: 'n2', minLen: 1 },
      ],
      [group('g', title)]
    );
    const model = layered(g);
    expect(validateLayout(g, model)).toEqual([]);
    expect(titleCrossings(g, model)).toEqual([]);
    const box = model.groups.get('g')!;
    const left = box.title.x - title.width / 2;
    const right = box.title.x + title.width / 2;
    // Title shifted off e2 AND stays >= GAP clear of both e1 and e2 AND within padding.
    expect(box.title.x).toBeGreaterThan(box.x);
    expect(left).toBeGreaterThanOrEqual(box.x - box.width / 2 + PAD - 1e-6);
    expect(right).toBeLessThanOrEqual(box.x + box.width / 2 - PAD + 1e-6);
    for (const eid of ['e1', 'e2']) {
      const rx = routeXInBand(model, eid, 'g');
      expect(rx <= left - GAP + 1e-6 || rx >= right + GAP - 1e-6).toBe(true);
    }
  });

  it('widens a tight group on the left (on a tie) so a wide crossed title clears the edge inside padding (D857, #1364)', () => {
    const wideTitle = { width: 180, height: 14 };
    const g = baseGraph(
      [
        { id: 'a', width: 60, height: 30 },
        { id: 'b', width: 80, height: 30, parent: 'g' },
      ],
      [{ id: 'e', source: 'a', target: 'b', minLen: 1 }],
      [group('g', wideTitle)]
    );
    const model = layered(g);
    expect(validateLayout(g, model)).toEqual([]);
    expect(titleCrossings(g, model)).toEqual([]);
    const box = model.groups.get('g')!;
    const rx = routeXInBand(model, 'e', 'g');
    // Left side wins the tie: title sits `GAP` left of the route and `PAD` inside the left border,
    // while the right side keeps only `PAD` past `b` (no wasted slack).
    expect(box.title.x + wideTitle.width / 2).toBeCloseTo(rx - GAP, 4);
    expect(box.title.x - wideTitle.width / 2).toBeCloseTo(box.x - box.width / 2 + PAD, 4);
    expect(box.width).toBeCloseTo(PAD + wideTitle.width + GAP + 40 + PAD, 4);
    // Entering edge stays straight vertical into `b`.
    const pts = model.edges.get('e')!.points;
    expect(pts[0]!.x).toBeCloseTo(pts[pts.length - 1]!.x, 4);
  });

  it('widens a 3-edge tight group on the side needing less room so the title clears every edge (D857)', () => {
    const title = { width: 120, height: 14 };
    const g = baseGraph(
      [
        { id: 'top', width: 60, height: 30 },
        { id: 'n1', width: 60, height: 30, parent: 'g' },
        { id: 'n2', width: 60, height: 30, parent: 'g' },
        { id: 'n3', width: 60, height: 30, parent: 'g' },
      ],
      [
        { id: 'e1', source: 'top', target: 'n1', minLen: 1 },
        { id: 'e2', source: 'top', target: 'n2', minLen: 1 },
        { id: 'e3', source: 'top', target: 'n3', minLen: 1 },
      ],
      [group('g', title)]
    );
    const model = layered(g);
    expect(validateLayout(g, model)).toEqual([]);
    expect(titleCrossings(g, model)).toEqual([]);
    const box = model.groups.get('g')!;
    const left = box.title.x - title.width / 2;
    const right = box.title.x + title.width / 2;
    expect(left).toBeGreaterThanOrEqual(box.x - box.width / 2 + PAD - 1e-6);
    expect(right).toBeLessThanOrEqual(box.x + box.width / 2 - PAD + 1e-6);
    for (const eid of ['e1', 'e2', 'e3']) {
      const rx = routeXInBand(model, eid, 'g');
      expect(rx <= left - GAP + 1e-6 || rx >= right + GAP - 1e-6).toBe(true);
    }
  });

  it('widens a tight group on the right when right adds less width than left (D857)', () => {
    const title = { width: 160, height: 14 };
    // `n1(40)` sits left of `n2(120)` so the group is 220 wide (`rx = 40`, centred title 30..190).
    // Placing the 160-wide title right of `e` (46..206) adds only 6 px on the right, vs 146 px left.
    const g = baseGraph(
      [
        { id: 'top', width: 40, height: 30 },
        { id: 'n1', width: 40, height: 30, parent: 'g' },
        { id: 'n2', width: 120, height: 30, parent: 'g' },
      ],
      [{ id: 'e', source: 'top', target: 'n1', minLen: 1 }],
      [group('g', title)]
    );
    const model = layered(g);
    expect(validateLayout(g, model)).toEqual([]);
    expect(titleCrossings(g, model)).toEqual([]);
    const box = model.groups.get('g')!;
    const rx = routeXInBand(model, 'e', 'g');
    expect(box.width).toBeCloseTo(226, 4);
    expect(box.title.x - title.width / 2).toBeCloseTo(rx + GAP, 4);
    expect(box.title.x + title.width / 2).toBeCloseTo(box.x + box.width / 2 - PAD, 4);
  });

  it('widens nested tight groups inner-first so outer groups inherit the added width (D857)', () => {
    const g = baseGraph(
      [
        { id: 'top', width: 60, height: 30 },
        { id: 'leaf', width: 80, height: 30, parent: 'inner' },
      ],
      [{ id: 'e', source: 'top', target: 'leaf', minLen: 1 }],
      [
        group('outer', { width: 110, height: 14 }),
        group('inner', { width: 110, height: 14 }, { parent: 'outer' }),
      ]
    );
    const model = layered(g);
    expect(validateLayout(g, model)).toEqual([]);
    expect(titleCrossings(g, model)).toEqual([]);
    const outer = model.groups.get('outer')!;
    const inner = model.groups.get('inner')!;
    // Inner widened enough that outer only wraps inner with its own side padding (no double widening).
    expect(outer.width).toBeCloseTo(inner.width + 2 * PAD, 4);
  });

  it('clears a 4-level stack of nested tight groups without hitting a fixed pass cap (D857)', () => {
    const g = baseGraph(
      [
        { id: 'top', width: 60, height: 30 },
        { id: 'leaf', width: 60, height: 30, parent: 'g3' },
      ],
      [{ id: 'e', source: 'top', target: 'leaf', minLen: 1 }],
      [
        group('g0', { width: 220, height: 14 }),
        group('g1', { width: 180, height: 14 }, { parent: 'g0' }),
        group('g2', { width: 140, height: 14 }, { parent: 'g1' }),
        group('g3', { width: 100, height: 14 }, { parent: 'g2' }),
      ]
    );
    const model = layered(g);
    expect(validateLayout(g, model)).toEqual([]);
    expect(titleCrossings(g, model)).toEqual([]);
  });

  it('leaves an uncrossed title centred and leaves routes and group dimensions unchanged', () => {
    const title = { width: 60, height: 14 };
    const internal = baseGraph(
      [
        { id: 'a', width: 120, height: 30, parent: 'g' },
        { id: 'b', width: 120, height: 30, parent: 'g' },
      ],
      [{ id: 'e', source: 'a', target: 'b', minLen: 1 }],
      [group('g', title)]
    );
    const model = layered(internal);
    const box = model.groups.get('g')!;
    expect(box.title.x).toBeCloseTo(box.x, 6);
    expect(titleCrossings(internal, model)).toEqual([]);

    const crossed = baseGraph(
      [
        { id: 'a', width: 60, height: 30 },
        { id: 'b', width: 200, height: 30, parent: 'g' },
      ],
      [{ id: 'e', source: 'a', target: 'b', minLen: 1 }],
      [group('g', { width: 40, height: 14 })]
    );
    const laid = layered(crossed);
    expect(laid.groups.get('g')!.width).toBe(200 + 2 * PAD);
  });

  it('skips a group without a title and still clears a later titled group', () => {
    const title = { width: 40, height: 14 };
    const g = baseGraph(
      [
        { id: 'a', width: 60, height: 30, parent: 'u' },
        { id: 'b', width: 200, height: 30, parent: 'g' },
      ],
      [{ id: 'e', source: 'a', target: 'b', minLen: 1 }],
      [group('u'), group('g', title)]
    );
    const model = layered(g);
    expect(titleCrossings(g, model)).toEqual([]);
    const box = model.groups.get('g')!;
    expect(box.title.x).not.toBeCloseTo(box.x, 2);
  });

  it('handles bottom-center and top-left titlePosition without overflowing the group frame', () => {
    const title = { width: 40, height: 14 };
    const bottomCrossed = baseGraph(
      [
        { id: 'a', width: 200, height: 30, parent: 'g' },
        { id: 'b', width: 60, height: 30 },
      ],
      [{ id: 'e', source: 'a', target: 'b', minLen: 1 }],
      [group('g', title, { titlePosition: 'bottom-center' })]
    );
    const mBottom = layered(bottomCrossed);
    expect(titleCrossings(bottomCrossed, mBottom)).toEqual([]);
    const bBox = mBottom.groups.get('g')!;
    expect(bBox.title.x - title.width / 2).toBeGreaterThanOrEqual(
      bBox.x - bBox.width / 2 + PAD - 1e-6
    );
    expect(bBox.title.x + title.width / 2).toBeLessThanOrEqual(
      bBox.x + bBox.width / 2 - PAD + 1e-6
    );

    // Top-left title crossed by an edge entering the left-most child: must shift right inside the
    // group frame, NEVER left outside the group's left padding.
    const leftCrossed = baseGraph(
      [
        { id: 'top', width: 40, height: 30 },
        { id: 'l', width: 60, height: 30, parent: 'g' },
        { id: 'r', width: 160, height: 30, parent: 'g' },
      ],
      [{ id: 'e', source: 'top', target: 'l', minLen: 1 }],
      [group('g', { width: 60, height: 14 }, { titlePosition: 'top-left' })]
    );
    const mLeft = layered(leftCrossed);
    expect(titleCrossings(leftCrossed, mLeft)).toEqual([]);
    const lBox = mLeft.groups.get('g')!;
    expect(lBox.title.x - 30).toBeGreaterThanOrEqual(lBox.x - lBox.width / 2 + PAD - 1e-6);
    expect(lBox.title.x + 30).toBeLessThanOrEqual(lBox.x + lBox.width / 2 - PAD + 1e-6);
  });
});
