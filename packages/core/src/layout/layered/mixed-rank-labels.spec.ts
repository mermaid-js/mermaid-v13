import { describe, expect, it } from 'vitest';
import type { Dir, LayoutEdge, LayoutGraph, LayoutModel } from '../types.ts';
import { cellProfile, pxProfile } from '../units.ts';
import { validateLayout } from '../validate.ts';
import { layered } from './index.ts';

// #1318, D820 (amending D682): in a label rank mixing edges with one arrowhead and edges with
// none or two (or opposite ends), each single-headed edge shifts its own label `headRoom / 2`
// toward its head-less end, while edges with no heads or two heads stay midway.

const HEAD_ROOM = pxProfile.builder.headRoom; // 7 px (D154)
const NODE = { width: 80, height: 40 };
const LABEL = { width: 50, height: 20 };

interface EdgeSpec {
  id: string;
  heads?: LayoutEdge['heads'];
}

function mixedGraph(
  direction: Dir,
  routing: LayoutGraph['routing'],
  specs: readonly EdgeSpec[]
): LayoutGraph {
  const nodes: LayoutGraph['nodes'] = [];
  const edges: LayoutGraph['edges'] = [];
  specs.forEach((s, i) => {
    const a = `a${i}`;
    const b = `b${i}`;
    nodes.push({ id: a, ...NODE }, { id: b, ...NODE });
    edges.push({
      id: s.id,
      source: a,
      target: b,
      minLen: 1,
      label: LABEL,
      ...(s.heads ? { heads: s.heads } : {}),
    });
  });
  return {
    direction,
    nodes,
    edges,
    groups: [],
    spacing: pxProfile.builder.spacing,
    diagramPadding: pxProfile.builder.diagramPadding,
    routing,
    headRoom: HEAD_ROOM,
    metrics: pxProfile.engine,
  };
}

/** Distance from source border to label (`before`) and label to target border (`after`) along flow. */
function gapsOf(
  graph: LayoutGraph,
  model: LayoutModel,
  id: string
): { before: number; after: number } {
  const e = graph.edges.find((x) => x.id === id)!;
  const placed = model.edges.get(id)!;
  const axis = model.direction === 'LR' || model.direction === 'RL' ? 'x' : 'y';
  const half = (axis === 'x' ? e.label!.width : e.label!.height) / 2;
  const s = placed.points[0]![axis];
  const t = placed.points.at(-1)![axis];
  const c = placed.label![axis];
  const sign = Math.sign(t - s);
  return { before: sign * (c - s) - half, after: sign * (t - c) - half };
}

describe('mixed-rank edge label centring (D820, #1318)', () => {
  const MIXED: readonly EdgeSpec[] = [
    { id: 'targetOnly', heads: { source: false, target: true } },
    { id: 'sourceOnly', heads: { source: true, target: false } },
    { id: 'none', heads: { source: false, target: false } },
    { id: 'both', heads: { source: true, target: true } },
  ];

  const CASES = (['TB', 'BT', 'LR', 'RL'] as const).flatMap((dir) =>
    (['stepped', 'curved', 'straight'] as const).map((routing) => [dir, routing] as const)
  );

  it.each(CASES)(
    '%s %s: shifts each single-headed label headRoom/2 toward its head-less end and leaves none/both midway',
    (dir, routing) => {
      const g = mixedGraph(dir, routing, MIXED);
      const m = layered(g);
      expect(validateLayout(g, m)).toEqual([]);

      const targetOnly = gapsOf(g, m, 'targetOnly');
      const sourceOnly = gapsOf(g, m, 'sourceOnly');
      const none = gapsOf(g, m, 'none');
      const both = gapsOf(g, m, 'both');

      // Target-only head: shifted headRoom/2 toward source, so after - before === headRoom.
      expect(targetOnly.after - targetOnly.before).toBeCloseTo(HEAD_ROOM, 5);
      // Source-only head: shifted headRoom/2 toward target, so before - after === headRoom.
      expect(sourceOnly.before - sourceOnly.after).toBeCloseTo(HEAD_ROOM, 5);
      // Head-less and double-headed: stay midway (0 shift).
      expect(none.after - none.before).toBeCloseTo(0, 5);
      expect(both.after - both.before).toBeCloseTo(0, 5);
    }
  );

  it('shifts each label toward its own head-less end on opposite-direction edges in a cycle', () => {
    const g: LayoutGraph = {
      direction: 'TB',
      nodes: [
        { id: 'A', ...NODE },
        { id: 'B', ...NODE },
      ],
      edges: [
        { id: 'fwd', source: 'A', target: 'B', minLen: 1, label: LABEL },
        { id: 'back', source: 'B', target: 'A', minLen: 1, label: LABEL },
      ],
      groups: [],
      spacing: pxProfile.builder.spacing,
      diagramPadding: pxProfile.builder.diagramPadding,
      routing: 'stepped',
      headRoom: HEAD_ROOM,
      metrics: pxProfile.engine,
    };
    const m = layered(g);
    expect(validateLayout(g, m)).toEqual([]);

    const fwd = gapsOf(g, m, 'fwd');
    const back = gapsOf(g, m, 'back');
    expect(fwd.after - fwd.before).toBeCloseTo(HEAD_ROOM, 5);
    expect(back.after - back.before).toBeCloseTo(HEAD_ROOM, 5);
  });

  it('shifts single-headed labels on bent curved and stepped fan-out edges without losing route alignment', () => {
    const g: LayoutGraph = {
      direction: 'TB',
      nodes: [
        { id: 'A', ...NODE },
        { id: 'B', ...NODE },
        { id: 'C', ...NODE },
      ],
      edges: [
        { id: 'arrow', source: 'A', target: 'B', minLen: 1, label: LABEL },
        {
          id: 'plain',
          source: 'A',
          target: 'C',
          minLen: 1,
          label: LABEL,
          heads: { source: false, target: false },
        },
      ],
      groups: [],
      spacing: pxProfile.builder.spacing,
      diagramPadding: pxProfile.builder.diagramPadding,
      routing: 'curved',
      headRoom: HEAD_ROOM,
      metrics: pxProfile.engine,
    };
    const m = layered(g);
    expect(validateLayout(g, m)).toEqual([]);

    const arrow = gapsOf(g, m, 'arrow');
    const plain = gapsOf(g, m, 'plain');
    expect(arrow.after - arrow.before).toBeCloseTo(HEAD_ROOM, 5);
    expect(plain.after - plain.before).toBeCloseTo(0, 5);
  });

  it('skips the shift on the cell grid (ASCII text output)', () => {
    const cells = cellProfile();
    const g: LayoutGraph = {
      direction: 'TB',
      nodes: [
        { id: 'a0', width: 5, height: 3 },
        { id: 'b0', width: 5, height: 3 },
        { id: 'a1', width: 5, height: 3 },
        { id: 'b1', width: 5, height: 3 },
      ],
      edges: [
        {
          id: 'one',
          source: 'a0',
          target: 'b0',
          minLen: 1,
          label: { width: 5, height: 1 },
          heads: { source: false, target: true },
        },
        {
          id: 'none',
          source: 'a1',
          target: 'b1',
          minLen: 1,
          label: { width: 5, height: 1 },
          heads: { source: false, target: false },
        },
      ],
      groups: [],
      spacing: cells.builder.spacing,
      diagramPadding: cells.builder.diagramPadding,
      routing: 'stepped',
      headRoom: cells.builder.headRoom,
      metrics: cells.engine,
      grid: cells.grid,
    };
    const m = layered(g);
    expect(validateLayout(g, m)).toEqual([]);
    expect(m.edges.get('one')!.label!.y).toBe(m.edges.get('none')!.label!.y);
  });
});
