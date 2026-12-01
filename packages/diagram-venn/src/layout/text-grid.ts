/**
 * Venn text-area layout (D750, D857): places each area's text nodes inside its exact
 * stroke-adjusted region, lifting a cramped area's own label upward before shrinking the area's
 * text-node font size down toward `minTextFontSize`. An unlabelled area keeps v12's grid when
 * its nodes clear all labels, other areas' text nodes, and its exact region. Any area whose
 * nodes still cross its outline at the floor size is marked `overflow` and reported in one
 * batched `VENN_REGION_TOO_SMALL` warning, while still clearing all labels and other text nodes.
 */
import type { Warning } from '@mermaid-js/core';
import { formatList } from '@mermaid-js/core/parser-kit';
import type { FontKey, MeasuredLabel } from '@mermaid-js/core/text';
import { VENN_REGION_TOO_SMALL } from '../codes.ts';
import { idsKey, type VennModel } from '../model.ts';
import { idText } from '../parser/text.ts';
import type { Solved, TextCentre } from '../solver/index.ts';
import { boxUnion, overlaps, placeCentred } from './geometry.ts';
import { VENN_METRICS } from './metrics.ts';
import {
  areaRegion,
  bandInterval,
  interiorYBounds,
  overlappingSets,
  rectInRegion,
  verticalSpan,
  type AreaRegion,
  type Interval,
} from './region.ts';
import type {
  Circle,
  PlacedLabel,
  Point,
  Rect,
  VennCircle,
  VennStyleProperties,
  VennTextArea,
  VennTextNodeLayout,
} from './types.ts';

/** A text laid out by the label handler; `markdown`: the parser marked it a markdown string. */
export type TextMeasure = (
  text: string,
  font: FontKey,
  maxWidth: number,
  markdown?: boolean
) => MeasuredLabel;

/** Minimal area entry needed to lay out text grids. */
export interface TextAreaDatum {
  readonly sets: readonly string[];
  readonly label?: string;
}

/** Inputs shared across all text areas. */
export interface TextGridParts {
  readonly scale: number;
  /** Mutable map of placed area labels: a cramped area may lift its own label upward (D857). */
  readonly labels: Map<string, PlacedLabel | undefined>;
  readonly setCircles: ReadonlyMap<string, VennCircle>;
  readonly font: FontKey;
  readonly measure: TextMeasure;
  readonly styles: ReadonlyMap<string, VennStyleProperties>;
  readonly warn: (w: Warning) => void;
}

/** Regular-grid spatial index for O(1) amortized overlap queries against a text area's labels. */
export interface GridIndex {
  readonly grid: Rect;
  readonly nodes: readonly VennTextNodeLayout[];
  readonly cols: number;
  readonly rows: number;
  readonly cellW: number;
  readonly cellH: number;
  readonly padX: number;
  readonly padY: number;
  readonly bounds: Rect;
}

/** Builds a spatial index for `nodes` placed in `grid` (row-major). */
export function indexTextGrid(grid: Rect, nodes: readonly VennTextNodeLayout[]): GridIndex {
  const first = nodes[0];
  const cellW = first ? Math.max(1e-6, first.cell.width) : 1;
  const cellH = first ? Math.max(1e-6, first.cell.height) : 1;
  const cols = first ? Math.max(1, Math.round(grid.width / cellW)) : 1;
  const rows = Math.max(1, Math.ceil(nodes.length / cols));
  let maxW = 0;
  let maxH = 0;
  for (const n of nodes) {
    if (n.label.width > maxW) maxW = n.label.width;
    if (n.label.height > maxH) maxH = n.label.height;
  }
  const padX = Math.max(0, (maxW - cellW) / 2);
  const padY = Math.max(0, (maxH - cellH) / 2);
  const bounds =
    nodes.length > 0 ? boxUnion(nodes.map((n) => n.label)) : { x: 0, y: 0, width: 0, height: 0 };
  return { grid, nodes, cols, rows, cellW, cellH, padX, padY, bounds };
}

/** Finds every node of `idx` whose `label` overlaps `rect` (beyond `eps`). */
function findGridOverlaps(idx: GridIndex, rect: Rect, eps = 0): VennTextNodeLayout[] {
  if (idx.nodes.length === 0 || !overlaps(idx.bounds, rect, eps)) return [];
  const x0 = rect.x - idx.padX;
  const y0 = rect.y - idx.padY;
  const x1 = rect.x + rect.width + idx.padX;
  const y1 = rect.y + rect.height + idx.padY;
  const c0 = Math.max(0, Math.floor((x0 - idx.grid.x) / idx.cellW));
  const c1 = Math.min(idx.cols - 1, Math.floor((x1 - idx.grid.x) / idx.cellW));
  const r0 = Math.max(0, Math.floor((y0 - idx.grid.y) / idx.cellH));
  const r1 = Math.min(idx.rows - 1, Math.floor((y1 - idx.grid.y) / idx.cellH));
  const hit: VennTextNodeLayout[] = [];
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const n = idx.nodes[r * idx.cols + c];
      if (n && overlaps(n.label, rect, eps)) hit.push(n);
    }
  }
  return hit;
}

/** First overlapping pair of nodes between `a` and `b`, or undefined when disjoint. */
export function firstAreaOverlap(
  a: GridIndex,
  b: GridIndex,
  eps = 0
): readonly [VennTextNodeLayout, VennTextNodeLayout] | undefined {
  if (a.nodes.length === 0 || b.nodes.length === 0 || !overlaps(a.bounds, b.bounds, eps)) {
    return undefined;
  }
  for (const nb of b.nodes) {
    if (!overlaps(a.bounds, nb.label, eps)) continue;
    const hits = findGridOverlaps(a, nb.label, eps);
    if (hits[0]) return [hits[0], nb];
  }
  return undefined;
}

/** One area's working state across Phases 1 and 2. */
interface AreaState {
  readonly key: string;
  readonly sets: readonly string[];
  readonly nodes: VennModel['textNodes'];
  readonly centre: Point;
  readonly inner: Readonly<Circle>;
  readonly v12Grid: Rect;
  readonly region: AreaRegion;
  readonly own: PlacedLabel | undefined;
  grid: Rect;
  fontSize: number;
  placed: VennTextNodeLayout[];
  index: GridIndex;
  mode: 'v12' | 'fitted' | 'overflow';
}

/** Result of trying to place an area's grid at a specific font size and column count. */
interface Candidate {
  readonly grid: Rect;
  readonly fontSize: number;
  readonly placed: VennTextNodeLayout[];
  readonly lifted: PlacedLabel | undefined;
  readonly fits: boolean;
}

/** Options controlling `fitArea` during Phase 1 vs Phase 2. */
interface FitOptions {
  readonly minTop?: number;
  /** Keep the area's already-committed label unchanged (used after Phase-1 label lifting). */
  readonly freezeLabel?: boolean;
}

/** Font-level search specification shared between `tryFont` and `tryCandidate`. */
interface FontTrySpec {
  readonly font: FontKey;
  readonly lift: boolean;
  readonly others: readonly PlacedLabel[];
  readonly minTop?: number;
  readonly freezeLabel?: boolean;
}

/** Candidate placement specification with a chosen column count. */
interface TrySpec extends FontTrySpec {
  readonly cols: number;
}

/** Visible text centre point, or undefined for a disjoint area. */
function visibleCentre(centre: TextCentre | undefined): Point | undefined {
  return centre && !centre.disjoint ? { x: centre.x, y: centre.y } : undefined;
}

/** Places `nodes` into `grid` using `layout.cols` and `layout.font`. */
function placeNodes(
  nodes: VennModel['textNodes'],
  grid: Rect,
  layout: { readonly cols: number; readonly font: FontKey },
  parts: TextGridParts
): VennTextNodeLayout[] {
  const { cellFactor } = VENN_METRICS;
  const { cols, font } = layout;
  const rows = Math.max(1, Math.ceil(nodes.length / cols));
  const cellW = grid.width / cols;
  const cellH = grid.height / rows;
  const boxW = cellW * cellFactor;
  const boxH = cellH * cellFactor;
  return nodes.map((node, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const cx = grid.x + cellW * (col + 1 / 2);
    const cy = grid.y + cellH * (row + 1 / 2);
    const text = parts.measure(node.label ?? node.id, font, boxW, node.markdown);
    const style = parts.styles.get(idsKey([node.id]));
    return {
      ast: node.ast,
      id: node.id,
      cell: { x: grid.x + cellW * col, y: grid.y + cellH * row, width: cellW, height: cellH },
      box: { x: cx - boxW / 2, y: cy - boxH / 2, width: boxW, height: boxH },
      label: placeCentred(text, cx, cy),
      ...(style ? { style } : {}),
    };
  });
}

/** Shifts a placed grid and all its nodes vertically by `dy`. */
function shiftNodes(
  grid: Rect,
  placed: readonly VennTextNodeLayout[],
  dy: number
): { grid: Rect; placed: VennTextNodeLayout[] } {
  return {
    grid: { ...grid, y: grid.y + dy },
    placed: placed.map((n) => ({
      ...n,
      cell: { ...n.cell, y: n.cell.y + dy },
      box: { ...n.box, y: n.box.y + dy },
      label: { ...n.label, y: n.label.y + dy },
    })),
  };
}

/** All placed area labels except the one belonging to `skipKey`. */
function otherLabelsOf(
  labels: ReadonlyMap<string, PlacedLabel | undefined>,
  skipKey: string
): PlacedLabel[] {
  const out: PlacedLabel[] = [];
  for (const [k, l] of labels) if (k !== skipKey && l) out.push(l);
  return out;
}

/** All placed area labels (including any lifted ones). */
function allLabelsOf(labels: ReadonlyMap<string, PlacedLabel | undefined>): PlacedLabel[] {
  const out: PlacedLabel[] = [];
  for (const l of labels.values()) if (l) out.push(l);
  return out;
}

/** Returns labels in `labels` whose box overlaps any node label in `placed`. */
function labelsMet(
  placed: readonly VennTextNodeLayout[],
  labels: readonly PlacedLabel[]
): PlacedLabel[] {
  return labels.filter((l) => placed.some((n) => overlaps(n.label, l)));
}

/** Scaled label-to-text gap proportional to `fontSize / fullFontSize` (D857). */
function scaledGap(fontSize: number, parts: TextGridParts): number {
  const ratio = parts.font.size > 0 ? fontSize / parts.font.size : 1;
  return VENN_METRICS.labelTextGap * parts.scale * ratio;
}

/** Widest single word among `nodes` at `font`. */
function maxWordWidth(nodes: VennModel['textNodes'], font: FontKey, measure: TextMeasure): number {
  let wide = 0;
  for (const n of nodes) {
    const w = measure(n.label ?? n.id, font, 0, n.markdown).width;
    if (w > wide) wide = w;
  }
  return wide;
}

/** O(1) candidate column counts for `state` at `font`. */
function candidateCols(state: AreaState, font: FontKey, parts: TextGridParts): number[] {
  const n = state.nodes.length;
  const base = Math.max(1, Math.ceil(Math.sqrt(n)));
  const span = bandInterval(state.region, state.centre.y, state.centre.y, state.centre.x);
  const vSpan = verticalSpan(state.region, state.centre.x, state.centre.y);
  const availW = span ? span.hi - span.lo : state.v12Grid.width;
  const availH = vSpan ? vSpan.hi - vSpan.lo : state.v12Grid.height;
  const word = maxWordWidth(state.nodes, font, parts.measure);
  const wideW = Math.max(availW, state.v12Grid.width);
  const wordCols = word > 0 ? Math.max(1, Math.floor((wideW * VENN_METRICS.cellFactor) / word)) : n;
  const v12 = Math.max(1, Math.min(base, wordCols));
  const aspect =
    availH > 0 && availW > 0
      ? Math.max(1, Math.min(n, wordCols, Math.round(Math.sqrt((n * availW) / availH))))
      : v12;
  const list = [v12, aspect, 1, Math.min(n, wordCols)];
  return list.filter((c, i) => list.indexOf(c) === i);
}

/** Centres a grid of `width` inside `span`, staying as close to `preferX` as possible. */
function placeInSpan(span: Interval, width: number, preferX: number): number {
  const avail = span.hi - span.lo;
  if (width >= avail) return (span.lo + span.hi) / 2 - width / 2;
  const mid = Math.max(span.lo + width / 2, Math.min(preferX, span.hi - width / 2));
  return mid - width / 2;
}

/** Measures `nodes` inside a grid of `(cols, width, font)`. */
function measureGrid(
  nodes: VennModel['textNodes'],
  layout: { readonly cols: number; readonly width: number; readonly font: FontKey },
  measure: TextMeasure
): { height: number; tallest: number; maxWidth: number } {
  const { cellFactor } = VENN_METRICS;
  const rows = Math.max(1, Math.ceil(nodes.length / layout.cols));
  const boxW = (layout.width / layout.cols) * cellFactor;
  let tallest = 0;
  let maxWidth = 0;
  for (const n of nodes) {
    const t = measure(n.label ?? n.id, layout.font, boxW, n.markdown);
    if (t.height > tallest) tallest = t.height;
    if (t.width > maxWidth) maxWidth = t.width;
  }
  return { height: (rows * tallest) / cellFactor, tallest, maxWidth };
}

/**
 * Fits `state`'s nodes in `band.cols` columns starting at `band.top` inside `state.region`,
 * narrowing/shifting horizontally to the widest valid band `[xMin, xMax]` across the grid's rows.
 */
function layoutBand(
  state: AreaState,
  band: { readonly cols: number; readonly font: FontKey; readonly top: number },
  parts: TextGridParts
): { grid: Rect; placed: VennTextNodeLayout[]; inRegion: boolean } {
  const m = VENN_METRICS;
  const { cols, font, top } = band;
  const rows = Math.max(1, Math.ceil(state.nodes.length / cols));
  let width = state.v12Grid.width;
  let { height, tallest, maxWidth } = measureGrid(
    state.nodes,
    { cols, width, font },
    parts.measure
  );
  let x = state.centre.x - width / 2;

  for (let pass = 0; pass < m.gridPasses; pass++) {
    const pad = Math.max(0, (height / rows - tallest) / 2);
    const span =
      bandInterval(state.region, top + pad, top + height - pad, state.centre.x) ??
      bandInterval(state.region, top, top + height, state.centre.x);
    if (!span) break;
    const avail = span.hi - span.lo;
    // Stay within v12's width when nodes fit there; expand up to `avail` when a wider band helps.
    const needed = (maxWidth * cols) / m.cellFactor;
    const target = needed > state.v12Grid.width ? avail : Math.min(state.v12Grid.width, avail);
    const nextW = Math.min(avail, Math.max(1e-6, target));
    const nextX = placeInSpan(span, nextW, state.centre.x);
    const next = measureGrid(state.nodes, { cols, width: nextW, font }, parts.measure);
    const same = Math.abs(nextW - width) <= 1e-6 && Math.abs(next.height - height) <= 1e-6;
    width = nextW;
    height = next.height;
    tallest = next.tallest;
    maxWidth = next.maxWidth;
    x = nextX;
    if (same) break;
  }

  const grid: Rect = { x, y: top, width, height };
  const placed = placeNodes(state.nodes, grid, { cols, font }, parts);
  const inRegion = placed.every((n) => rectInRegion(n.label, state.region));
  return { grid, placed, inRegion };
}

/**
 * Lifts a cramped area's own label upward within the region's vertical span (centring label + gap
 * + grid), while never overlapping other labels and never moving below its original position.
 */
function liftOwnLabel(
  state: AreaState,
  own: PlacedLabel,
  spec: {
    readonly gridHeight: number;
    readonly gap: number;
    readonly others: readonly PlacedLabel[];
  }
): PlacedLabel {
  const vSpan =
    verticalSpan(state.region, state.centre.x, state.centre.y) ?? interiorYBounds(state.region);
  if (!vSpan) return own;
  const total = own.height + spec.gap + spec.gridHeight;
  let y = Math.min(own.y, Math.max(vSpan.lo, (vSpan.lo + vSpan.hi - total) / 2));
  for (let pass = 0; pass <= spec.others.length; pass++) {
    const trial: PlacedLabel = { ...own, y };
    const met = spec.others.filter((l) => overlaps(trial, l));
    if (met.length === 0) return trial;
    const pushed = Math.max(y, ...met.map((l) => l.y + l.height));
    if (pushed >= own.y) return own;
    y = pushed;
  }
  return own;
}

/** Places a grid starting at `spec.startTop`, stepping down below any area label a node meets. */
function placeClearOfLabels(
  state: AreaState,
  spec: {
    readonly cols: number;
    readonly font: FontKey;
    readonly startTop: number;
    readonly activeLabels: readonly PlacedLabel[];
  },
  parts: TextGridParts
): { grid: Rect; placed: VennTextNodeLayout[]; inRegion: boolean } {
  const { cols, font, activeLabels } = spec;
  const gap = scaledGap(font.size, parts);
  let top = spec.startTop;
  let res = layoutBand(state, { cols, font, top }, parts);
  for (let step = 0; step <= activeLabels.length; step++) {
    const met = labelsMet(res.placed, activeLabels);
    if (met.length === 0) return res;
    top = Math.max(...met.map((l) => l.y + l.height + gap));
    res = layoutBand(state, { cols, font, top }, parts);
  }
  return res;
}

/** Clamps `y` to be at least `minTop` when `minTop` is given. */
const clampTop = (y: number, minTop: number | undefined): number =>
  minTop !== undefined ? Math.max(y, minTop) : y;

/** Tries placing a labelled area at `(cols, font)` with optional label lifting (`lift`). */
function tryLabelledCandidate(
  state: AreaState,
  own: PlacedLabel,
  spec: TrySpec,
  parts: TextGridParts
): Candidate {
  const { cols, font, lift, others, minTop, freezeLabel } = spec;
  const gap = scaledGap(font.size, parts);
  const committed = freezeLabel ? (parts.labels.get(state.key) ?? own) : own;
  let label = committed;
  if (lift && !freezeLabel) {
    const est = measureGrid(state.nodes, { cols, width: state.v12Grid.width, font }, parts.measure);
    label = liftOwnLabel(state, own, { gridHeight: est.height, gap, others });
  }
  const below = label.y + label.height + gap;
  const startTop = clampTop(lift || freezeLabel ? below : Math.max(state.v12Grid.y, below), minTop);
  const active = [label, ...others];
  const res = placeClearOfLabels(state, { cols, font, startTop, activeLabels: active }, parts);
  const clear = labelsMet(res.placed, active).length === 0;
  return {
    grid: res.grid,
    fontSize: font.size,
    placed: res.placed,
    lifted: lift && !freezeLabel && label.y !== own.y ? label : undefined,
    fits: res.inRegion && clear,
  };
}

/** Candidate vertical starting lines for an unlabelled area. */
function unlabelledStarts(
  state: AreaState,
  estHeight: number,
  minTop: number | undefined
): number[] {
  const starts = [clampTop(state.v12Grid.y, minTop)];
  const vSpan =
    verticalSpan(state.region, state.centre.x, state.centre.y) ?? interiorYBounds(state.region);
  if (vSpan) {
    starts.push(
      clampTop((vSpan.lo + vSpan.hi - estHeight) / 2, minTop),
      clampTop(vSpan.lo, minTop)
    );
  }
  return starts;
}

/** Tries placing an unlabelled area at `(cols, font)`. */
function tryUnlabelledCandidate(state: AreaState, spec: TrySpec, parts: TextGridParts): Candidate {
  const { cols, font, others, minTop } = spec;
  const est = measureGrid(state.nodes, { cols, width: state.v12Grid.width, font }, parts.measure);
  let fallback: Candidate | undefined;
  for (const startTop of unlabelledStarts(state, est.height, minTop)) {
    const res = placeClearOfLabels(state, { cols, font, startTop, activeLabels: others }, parts);
    const clear = labelsMet(res.placed, others).length === 0;
    const choice: Candidate = {
      grid: res.grid,
      fontSize: font.size,
      placed: res.placed,
      lifted: undefined,
      fits: res.inRegion && clear,
    };
    if (choice.fits) return choice;
    fallback ??= choice;
  }
  return fallback!;
}

/** Tries placing an area at `(cols, font)` with optional label lifting (`lift`). */
function tryCandidate(state: AreaState, spec: TrySpec, parts: TextGridParts): Candidate {
  return state.own
    ? tryLabelledCandidate(state, state.own, spec, parts)
    : tryUnlabelledCandidate(state, spec, parts);
}

/** Tries all O(1) candidate column counts for `spec`, returning the first fit or best fallback. */
function tryFont(state: AreaState, spec: FontTrySpec, parts: TextGridParts): Candidate {
  const colsList = candidateCols(state, spec.font, parts);
  let fallback: Candidate | undefined;
  for (const cols of colsList) {
    const choice = tryCandidate(state, { ...spec, cols }, parts);
    if (choice.fits) return choice;
    fallback ??= choice;
  }
  return fallback!;
}

/** Commits a chosen `Candidate` onto `state`, updating `parts.labels` unless frozen. */
function applyCandidate(
  state: AreaState,
  choice: Candidate,
  commit: { readonly overflow: boolean; readonly freezeLabel: boolean },
  parts: TextGridParts
): boolean {
  state.grid = choice.grid;
  state.fontSize = choice.fontSize;
  state.placed = choice.placed;
  state.mode = commit.overflow ? 'overflow' : 'fitted';
  state.index = indexTextGrid(choice.grid, choice.placed);
  if (state.own && !commit.freezeLabel) parts.labels.set(state.key, choice.lifted ?? state.own);
  return commit.overflow;
}

/**
 * Fits `state` inside its exact region: full size → lifted label at full size → binary-search
 * font size down to `minTextFontSize` → floor fallback (`overflow: true`). Returns whether it
 * overflowed.
 */
function fitArea(state: AreaState, parts: TextGridParts, options: FitOptions = {}): boolean {
  const { minTop, freezeLabel = false } = options;
  const others = otherLabelsOf(parts.labels, state.key);
  const full = parts.font;
  const base = {
    others,
    ...(minTop !== undefined ? { minTop } : {}),
    ...(freezeLabel ? { freezeLabel } : {}),
  };

  const atFull = tryFont(state, { ...base, font: full, lift: false }, parts);
  if (atFull.fits) return applyCandidate(state, atFull, { overflow: false, freezeLabel }, parts);

  const allowLift = state.own !== undefined && !freezeLabel && minTop === undefined;
  if (allowLift) {
    const lifted = tryFont(state, { ...base, font: full, lift: true }, parts);
    if (lifted.fits) return applyCandidate(state, lifted, { overflow: false, freezeLabel }, parts);
  }

  const minSize = VENN_METRICS.minTextFontSize * parts.scale;
  const floorFont: FontKey = { ...full, size: minSize };
  const atFloor = tryFont(state, { ...base, font: floorFont, lift: allowLift }, parts);
  if (!atFloor.fits) return applyCandidate(state, atFloor, { overflow: true, freezeLabel }, parts);

  let lo = minSize;
  let hi = full.size;
  let best = atFloor;
  for (let step = 0; step < VENN_METRICS.fontSearchSteps; step++) {
    const mid = (lo + hi) / 2;
    const trial = tryFont(state, { ...base, font: { ...full, size: mid }, lift: allowLift }, parts);
    if (trial.fits) {
      lo = mid;
      best = trial;
    } else {
      hi = mid;
    }
  }
  return applyCandidate(state, best, { overflow: false, freezeLabel }, parts);
}

/**
 * Next y-coordinate strictly below every area label and every `fixed` text area's full bounds
 * currently overlapping `state`. Jumping past each hit area's full bounds guarantees every fixed
 * area and label can be hit at most once.
 */
function nextClearTop(
  state: AreaState,
  fixed: readonly AreaState[],
  labels: readonly PlacedLabel[],
  gap: number
): number {
  let targetY = -Infinity;
  for (const l of labelsMet(state.placed, labels))
    targetY = Math.max(targetY, l.y + l.height + gap);
  for (const other of fixed) {
    if (firstAreaOverlap(other.index, state.index) !== undefined) {
      targetY = Math.max(targetY, other.index.bounds.y + other.index.bounds.height + gap);
    }
  }
  return targetY;
}

/** Topmost label y among `placed`. */
function minLabelY(placed: readonly VennTextNodeLayout[]): number {
  let y = Infinity;
  for (const n of placed) if (n.label.y < y) y = n.label.y;
  return y;
}

/** Pushes an overflowing area's grid downward until it clears all labels and `fixed` text areas. */
function pushDownClear(
  state: AreaState,
  fixed: readonly AreaState[],
  labels: readonly PlacedLabel[],
  parts: TextGridParts
): void {
  const gap = scaledGap(state.fontSize, parts);
  const limit = labels.length + fixed.length + 2;
  for (let step = 0; step < limit; step++) {
    const targetY = nextClearTop(state, fixed, labels, gap);
    if (!Number.isFinite(targetY)) return;
    const dy = Math.max(1e-6, targetY - minLabelY(state.placed));
    const shifted = shiftNodes(state.grid, state.placed, dy);
    state.grid = shifted.grid;
    state.placed = shifted.placed;
    state.index = indexTextGrid(shifted.grid, shifted.placed);
  }
}

/** Groups `textNodes` by sorted area key in first-node order. */
function groupTextNodes(
  textNodes: VennModel['textNodes']
): Map<string, VennModel['textNodes'][number][]> {
  const groups = new Map<string, VennModel['textNodes'][number][]>();
  for (const node of textNodes) {
    const key = idsKey(node.sets);
    const group = groups.get(key);
    if (group) group.push(node);
    else groups.set(key, [node]);
  }
  return groups;
}

/** Computes v12's inner circle and default text grid for an area at `spec.centre`. */
function v12Geometry(
  area: TextAreaDatum,
  members: readonly Circle[],
  spec: { readonly centre: Point; readonly nodeCount: number; readonly scale: number }
): { inner: Circle; v12Grid: Rect } {
  const m = VENN_METRICS;
  const { centre, nodeCount, scale } = spec;
  const minCircleRadius = Math.min(...members.map((c) => c.radius));
  const raw = Math.min(
    ...members.map((c) => c.radius - Math.hypot(centre.x - c.x, centre.y - c.y))
  );
  let radius = Number.isFinite(raw) ? Math.max(0, raw) : 0;
  if (radius === 0 && Number.isFinite(minCircleRadius)) {
    radius = minCircleRadius * m.innerRadiusFallback;
  }
  const width = Math.max(m.textBoxMinWidth * scale, radius * m.textBoxFactor);
  const height = Math.max(m.textBoxMinHeight * scale, radius * m.textBoxFactor);
  const labelOffset = area.label
    ? Math.min(m.labelOffsetMax * scale, radius * m.labelOffsetFactor)
    : 0;
  const fewOffset = nodeCount <= m.fewNodes ? m.fewNodesOffset * scale : 0;
  return {
    inner: { x: centre.x, y: centre.y, radius },
    v12Grid: {
      x: centre.x - width / 2,
      y: centre.y - height / 2 + labelOffset + fewOffset,
      width,
      height,
    },
  };
}

/** Inputs for building one area's initial state. */
interface InitAreaInput {
  readonly key: string;
  readonly area: TextAreaDatum;
  readonly nodes: VennModel['textNodes'];
  readonly centre: Point;
  readonly solved: Solved;
  readonly overlapped: Readonly<Record<string, readonly string[]>>;
  readonly allLabels: readonly PlacedLabel[];
}

/** Builds initial `AreaState` for one visible area, fitting it immediately unless v12's grid fits. */
function initialAreaState(input: InitAreaInput, parts: TextGridParts): AreaState {
  const { key, area, nodes, centre, solved, overlapped, allLabels } = input;
  const members = area.sets.map((id) => solved.circles[id]!);
  const { inner, v12Grid } = v12Geometry(area, members, {
    centre,
    nodeCount: nodes.length,
    scale: parts.scale,
  });
  const cols = Math.max(1, Math.ceil(Math.sqrt(nodes.length)));
  const region = areaRegion(area.sets, parts.setCircles, overlapped);
  const own = parts.labels.get(key);
  const v12Nodes = placeNodes(nodes, v12Grid, { cols, font: parts.font }, parts);
  const keepV12 =
    own === undefined &&
    labelsMet(v12Nodes, allLabels).length === 0 &&
    v12Nodes.every((n) => rectInRegion(n.label, region));

  const state: AreaState = {
    key,
    sets: area.sets,
    nodes,
    centre,
    inner,
    v12Grid,
    region,
    own,
    grid: v12Grid,
    fontSize: parts.font.size,
    placed: v12Nodes,
    index: indexTextGrid(v12Grid, v12Nodes),
    mode: 'v12',
  };
  if (!keepV12) fitArea(state, parts);
  return state;
}

/** Builds initial `AreaState` for each area with text nodes (Phase 1). */
function buildInitialStates(
  model: VennModel,
  byKey: ReadonlyMap<string, TextAreaDatum>,
  solved: Solved,
  parts: TextGridParts
): AreaState[] {
  const overlapped = overlappingSets(parts.setCircles);
  const allLabels = allLabelsOf(parts.labels);
  const states: AreaState[] = [];
  for (const [key, nodes] of groupTextNodes(model.textNodes)) {
    const area = byKey.get(key);
    const centre = visibleCentre(solved.centres.get(key));
    if (!area || !centre) continue;
    states.push(
      initialAreaState({ key, area, nodes, centre, solved, overlapped, allLabels }, parts)
    );
  }
  return states;
}

/** Pass 2a: upgrades any untouched v12 grid colliding with another area's text nodes or a lifted label. */
function upgradeCollidingV12(states: readonly AreaState[], parts: TextGridParts): void {
  const labels = allLabelsOf(parts.labels);
  for (let i = 0; i < states.length; i++) {
    const s = states[i]!;
    if (s.mode !== 'v12') continue;
    const hitLabel = labelsMet(s.placed, labels).length > 0;
    const hitNode = states.some(
      (other, j) => j !== i && firstAreaOverlap(s.index, other.index) !== undefined
    );
    if (hitLabel || hitNode) fitArea(s, parts);
  }
}

/**
 * Refits `state` below any colliding label or earlier `fixed` area with labels frozen. Returns
 * true when `state` could not fit inside its region even at `minTextFontSize` (`overflow`).
 */
function refitClearOfFixed(
  state: AreaState,
  fixed: readonly AreaState[],
  labels: readonly PlacedLabel[],
  parts: TextGridParts
): boolean {
  const limit = fixed.length + labels.length + 2;
  for (let step = 0; step < limit; step++) {
    const nextTop = nextClearTop(state, fixed, labels, scaledGap(state.fontSize, parts));
    if (!Number.isFinite(nextTop)) return false;
    if (fitArea(state, parts, { minTop: nextTop, freezeLabel: true })) return true;
  }
  return true;
}

/** Pass 2b: verifies non-overflowing areas against frozen labels and earlier fixed areas. */
function partitionFixedAndOverflowing(
  states: readonly AreaState[],
  parts: TextGridParts
): { fixed: AreaState[]; overflowing: AreaState[] } {
  const fixed: AreaState[] = [];
  const overflowing: AreaState[] = [];
  const labels = allLabelsOf(parts.labels);
  for (const s of states) {
    if (s.mode === 'overflow' || refitClearOfFixed(s, fixed, labels, parts)) {
      overflowing.push(s);
    } else {
      fixed.push(s);
    }
  }
  return { fixed, overflowing };
}

/** Phase 2: resolve any cross-area text-node collisions and ensure lifted labels clear all grids. */
function resolveCollisions(states: AreaState[], parts: TextGridParts): void {
  upgradeCollidingV12(states, parts);
  const { fixed, overflowing } = partitionFixedAndOverflowing(states, parts);
  const finalLabels = allLabelsOf(parts.labels);
  for (const s of overflowing) {
    pushDownClear(s, fixed, finalLabels, parts);
    fixed.push(s);
  }
}

/** Lays out every area's text nodes, lifting cramped labels and emitting one warning if any overflow. */
export function layoutTextAreas(
  model: VennModel,
  byKey: ReadonlyMap<string, TextAreaDatum>,
  solved: Solved,
  parts: TextGridParts
): VennTextArea[] {
  if (model.textNodes.length === 0) return [];
  const states = buildInitialStates(model, byKey, solved, parts);
  resolveCollisions(states, parts);

  const tooSmall = states.filter((s) => s.mode === 'overflow');
  if (tooSmall.length > 0) {
    const names = formatList(tooSmall.map((s) => `\`${s.sets.map(idText).join(' ∩ ')}\``));
    const one = tooSmall.length === 1;
    parts.warn({
      code: VENN_REGION_TOO_SMALL,
      message: `Text nodes do not fit inside ${one ? 'region' : 'regions'} ${names} even at the smallest font size.`,
    });
  }

  return states.map((s) => ({
    sets: s.sets,
    inner: s.inner,
    grid: s.grid,
    fontSize: s.fontSize,
    ...(s.mode === 'overflow' ? { overflow: true as const } : {}),
    nodes: s.placed,
  }));
}
