/**
 * The venn custom layout (spec #429 T3, `layoutKind: 'custom'`): `VennModel` in, `VennLayout`
 * out. It follows v12's `vennRenderer.ts` with the drawing taken out, and draws from one solve
 * (D412), the one v12's visible circles came from: the pairs v12 adds for an overlap of three or
 * more (`ensurePairwiseSubsets`), the zero-size sets dropped with their overlaps (venn.js's
 * `VennDiagram`), then the ported venn.js solver (D411, D413) into `width × (height − titleH)`
 * with the padding. Every text is measured first through the injected measurer and laid out by
 * core's label layout (D414): set and overlap labels wrapped to at most three lines, text nodes
 * to their box in v12's grid. Lengths come from the `venn` config and the metrics table
 * (pitfall 13).
 *
 * Fixed on the way (D417): sizes as `../sizes.ts` reads them (a negative or too large size counts
 * as 0), a padding that leaves no room counts as 0, an area that is not on the chart (venn.js's
 * y −1000) gets no label and no text nodes, and a label that would lie on an earlier one moves
 * down below it.
 */
import type { RenderContext, Warning } from '@mermaid-js/core';
import { formatList } from '@mermaid-js/core/parser-kit';
import { layoutLabel, type FontKey, type MeasuredLabel } from '@mermaid-js/core/text';
import { readLabel, type MarkdownWarningContext } from '@mermaid-js/core/text/markdown-warning';
import { VENN_ZERO_SET } from '../codes.ts';
import { vennLayoutConfig } from '../config.ts';
import { idsKey, pairwiseRule, setIdOf, type VennModel, type VennSubset } from '../model.ts';
import { idText } from '../parser/text.ts';
import { laidOutSize } from '../sizes.ts';
import {
  intersectionAreaPath,
  solveVenn,
  type Area,
  type Solved,
  type TextCentre,
} from '../solver/index.ts';
import { slotOf } from '../theme/slots.ts';
import { boxUnion, drawnBoxes, overlaps, placeCentred } from './geometry.ts';
import { NORMAL_WEIGHT, VENN_METRICS } from './metrics.ts';
import { vennStyles } from './styles.ts';
import {
  layoutTextAreas,
  type TextAreaDatum,
  type TextGridParts,
  type TextMeasure,
} from './text-grid.ts';
import type {
  PlacedLabel,
  Point,
  VennAreaLayout,
  VennCircle,
  VennDebugShapes,
  VennLayout,
  VennStyleProperties,
} from './types.ts';

/** What the layout reads from the render context. */
export type VennLayoutContext = Pick<RenderContext, 'config' | 'measurer' | 'theme'> &
  Partial<Pick<RenderContext, 'inline' | 'warn'>>;

/** For a layout run without a `warn` sink (unit tests, the invariants). */
const ignoreWarning = (): void => undefined;

/** An area to draw: the model's entry (none for an added pair) and its laid-out size. */
interface Datum extends Area {
  readonly ast?: VennSubset['ast'];
  readonly label?: string;
  readonly markdown?: true;
}

/**
 * `subsets` and, after them, the pairs v12 adds (`ensurePairwiseSubsets`, `pairwiseRule`), each
 * at `min(a, b) / 4` (the last `set` size of each).
 */
function withPairs(subsets: readonly Datum[]): Datum[] {
  const sizes = new Map<string, number>();
  for (const s of subsets) {
    const id = setIdOf(s);
    if (id !== undefined) sizes.set(id, s.size);
  }
  // v12 falls back to the default union size for an undeclared set; the parser rejects one.
  const added = pairwiseRule(subsets)
    .added()
    .map(
      (pair): Datum => ({
        sets: pair,
        size: Math.min(sizes.get(pair[0]) ?? 0, sizes.get(pair[1]) ?? 0) / 4,
      })
    );
  return [...subsets, ...added];
}

/** Lays out a venn diagram in px. */
export function layoutVenn(model: VennModel, ctx: VennLayoutContext): VennLayout {
  const config = vennLayoutConfig(ctx.config.venn as Readonly<Record<string, unknown>> | undefined);
  const m = VENN_METRICS;
  const { width, height } = config;
  const scale = width / m.referenceWidth;
  const family = ctx.theme.value('fontFamily');
  const font = (size: number): FontKey => ({ family, size, weight: NORMAL_WEIGHT });
  const fonts = {
    label: font(m.labelFontSize * scale),
    text: font(m.textFontSize * scale),
    title: font(m.titleFontSize),
  };
  const inline = ctx.inline ? { inline: ctx.inline } : {};
  // Every text through core's label handler (#1368), which also warns about markdown drawn as
  // written. A text the parser marked as a markdown string holds its backticks, without its
  // quotes; the text between them is the markdown.
  const reading: MarkdownWarningContext = {
    config: ctx.config,
    warn: ctx.warn ?? ignoreWarning,
    ...inline,
  };
  // The layout measures a label at several widths; each text is read, and warned about, once.
  const sources = new Map<string, ReturnType<typeof readLabel>>();
  const measure: TextMeasure = (text, labelFont, maxWidth, markdown = false) => {
    const written = markdown ? text.slice(1, -1) : text;
    const key = `${markdown ? 'm' : 'p'}${written}`;
    const source = sources.get(key) ?? readLabel(written, { markdown }, reading);
    sources.set(key, source);
    return layoutLabel(source.text, labelFont, maxWidth, ctx.measurer, {
      ...inline,
      ...source,
      keepWords: true,
    });
  };

  // Measure first: the title.
  const titleText =
    model.title === undefined
      ? undefined
      : measure(model.title, fonts.title, Infinity, model.titleMarkdown);
  const titleHeight = titleText ? m.titleHeight * scale : 0;
  const chartHeight = Math.max(0, height - titleHeight);
  // The padding of the one solve (D412); one that leaves no room counts as 0.
  const padding = 2 * config.padding < Math.min(width, chartHeight) ? config.padding : 0;

  const drawn = drawnAreas(model, ctx.warn ?? ignoreWarning);
  const solved = solveVenn(drawn, { width, height: chartHeight, padding });
  const labels = placeLabels(drawn, solved, (text, maxWidth, markdown) =>
    capped(text, fonts.label, maxWidth, (t, f, w) => measure(t, f, w, markdown))
  );
  const styles = vennStyles(model);
  const circleStroke = m.circleStroke * scale;
  const setCircles = setCirclesOf(drawn, solved, styles, circleStroke);

  // Text nodes (v12 `renderTextNodes`, D750, D856), on the areas drawn, keyed as v12 (the last
  // copy). Laid out before `areasOf` so a cramped area may lift its own label upward (D856).
  const byKey = new Map<string, TextAreaDatum>();
  for (const d of drawn) byKey.set(idsKey(d.sets), d);
  const gridParts: TextGridParts = {
    scale,
    labels,
    setCircles,
    font: fonts.text,
    measure,
    styles,
    warn: ctx.warn ?? ignoreWarning,
  };
  const textAreas = layoutTextAreas(model, byKey, solved, gridParts);

  const areas = areasOf({
    drawn,
    solved,
    labels,
    styles,
    setCircles,
  });

  const debug: VennDebugShapes | undefined = config.useDebugLayout
    ? {
        circles: textAreas.map((t) => t.inner),
        cells: textAreas.flatMap((t) => t.nodes.map((n) => n.cell)),
        circleStroke: m.debugCircleStroke * scale,
        cellStroke: m.debugCellStroke * scale,
      }
    : undefined;

  const title = titleText && placeCentred(titleText, width / 2, m.titleBaseline * scale);
  const offset = { x: 0, y: titleHeight };
  const drawing = {
    width,
    height,
    offset,
    areas,
    textAreas,
    ...(title ? { title } : {}),
    ...(debug ? { debug } : {}),
  };
  return {
    ...drawing,
    scale,
    titleHeight,
    padding,
    fonts,
    bounds: boxUnion([...drawnBoxes(drawing)].map(([, box]) => box)),
  };
}

/**
 * The areas venn.js drew: the model's (sizes as D417 reads them), v12's added pairs, then every
 * set laid out at 0 dropped with the overlaps it is in, and any overlap naming a set no `set`
 * declares (a hand-built model; the parser rejects one). Sets written with size 0 get one
 * `VENN_ZERO_SET`; a negative or too large size is the parser's `VENN_INVALID_SIZE`.
 */
function drawnAreas(model: VennModel, warn: (w: Warning) => void): Datum[] {
  const data = withPairs(
    model.subsets.map((s) => ({
      sets: s.sets,
      size: laidOutSize(s.size),
      ast: s.ast,
      ...(s.label !== undefined ? { label: s.label } : {}),
      ...(s.markdown ? { markdown: s.markdown } : {}),
    }))
  );
  const dropped = new Set<string>();
  const declared = new Set<string>();
  for (const d of data) {
    const id = setIdOf(d);
    if (id === undefined) continue;
    declared.add(id);
    if (d.size === 0) dropped.add(id);
  }
  const zero = new Set<string>();
  for (const s of model.subsets) {
    const id = setIdOf(s);
    if (id !== undefined && s.size === 0) zero.add(id);
  }
  if (zero.size > 0) {
    const ids = formatList([...zero].map((id) => `\`${idText(id)}\``));
    const one = zero.size === 1;
    warn({
      code: VENN_ZERO_SET,
      message: `Not drawn: ${one ? 'set' : 'sets'} ${ids} of size 0, and every overlap with ${one ? 'it' : 'them'}. Give each set a size above 0.`,
    });
  }
  return data.filter((d) => d.sets.every((id) => declared.has(id) && !dropped.has(id)));
}

/**
 * Each area's label once (venn.js `VennDiagram`): the last non-empty label of its sets, else a
 * set's own id, wrapped against its first set's radius (venn.js's `wrapText` width), centred on
 * the floored text centre. One that would lie on an earlier one moves down below it.
 */
function placeLabels(
  drawn: readonly Datum[],
  { circles, centres }: Solved,
  wrap: (text: string, maxWidth: number, markdown?: boolean) => MeasuredLabel
): Map<string, PlacedLabel | undefined> {
  const texts = new Map<string, Datum>();
  for (const d of drawn) if (d.label) texts.set(idsKey(d.sets), d);
  const placed = new Map<string, PlacedLabel | undefined>();
  const taken: PlacedLabel[] = [];
  for (const d of drawn) {
    const key = idsKey(d.sets);
    if (placed.has(key)) continue;
    const at = visible(centres.get(key));
    // The label, else a set's id; the parser marked either one that is a markdown string.
    const labelled = texts.get(key);
    const text = labelled?.label ?? setIdOf(d);
    if (!at || text === undefined || text === '') {
      placed.set(key, undefined);
      continue;
    }
    const wrapped = wrap(text, circles[d.sets[0]!]!.radius, (labelled ?? d).markdown);
    const label = clear(placeCentred(wrapped, Math.floor(at.x), Math.floor(at.y)), taken);
    taken.push(label);
    placed.set(key, label);
  }
  return placed;
}

/** Builds each drawn set's circle with its resolved stroke width. */
function setCirclesOf(
  drawn: readonly Datum[],
  { circles }: Solved,
  styles: ReadonlyMap<string, VennStyleProperties>,
  circleStroke: number
): Map<string, VennCircle> {
  const out = new Map<string, VennCircle>();
  for (const d of drawn) {
    const id = setIdOf(d);
    if (id === undefined) continue;
    const { x, y, radius } = circles[id]!;
    const style = styles.get(idsKey(d.sets));
    out.set(id, { x, y, radius, strokeWidth: strokeOf(style?.['stroke-width'], circleStroke) });
  }
  return out;
}

/** What {@link areasOf} builds the drawn areas from. */
interface AreaParts {
  readonly drawn: readonly Datum[];
  readonly solved: Solved;
  readonly labels: ReadonlyMap<string, PlacedLabel | undefined>;
  readonly styles: ReadonlyMap<string, VennStyleProperties>;
  readonly setCircles: ReadonlyMap<string, VennCircle>;
}

/** The drawn areas in v12's order, a set's with its circle and slot. */
function areasOf({ drawn, solved, labels, styles, setCircles }: AreaParts): VennAreaLayout[] {
  const { circles, centres } = solved;
  let setIndex = 0;
  return drawn.map((d): VennAreaLayout => {
    const key = idsKey(d.sets);
    const members = d.sets.map((id) => circles[id]!);
    const path = intersectionAreaPath(members);
    const at = visible(centres.get(key));
    const label = labels.get(key);
    const style = styles.get(key);
    const common = {
      sets: d.sets,
      ...(d.ast !== undefined ? { ast: d.ast } : {}),
      size: d.size,
      ...(path ? { path } : {}),
      ...(at ? { centre: at } : {}),
      ...(label ? { label } : {}),
      ...(style ? { style } : {}),
    };
    const id = setIdOf(d);
    if (id === undefined) return { kind: 'overlap', ...common };
    const index = setIndex++;
    return {
      kind: 'set',
      ...common,
      circle: setCircles.get(id)!,
      index,
      slot: slotOf(index),
    };
  });
}

/** A text centre that is on the chart. */
function visible(centre: TextCentre | undefined): Point | undefined {
  return centre && !centre.disjoint ? { x: centre.x, y: centre.y } : undefined;
}

/** A style's `stroke-width` as a number of px, else `fallback`. */
function strokeOf(value: string | undefined, fallback: number): number {
  const n = value === undefined ? Number.NaN : Number.parseFloat(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** A line break as core's label layout reads one. */
const RE_BREAK = /\\n|\r\n?|\n|<br\s*\/?>/gi;

/**
 * `text` in at most three lines (D414). v12 drew every line venn.js's `wrapText` made, so no
 * text is dropped: lines written past the second are joined into the third with a blank; then
 * the label wraps at `maxWidth`, and when that needs more than three lines, at the narrowest
 * wider width that keeps it to three, found by halving.
 */
function capped(
  text: string,
  font: FontKey,
  maxWidth: number,
  measure: TextMeasure
): MeasuredLabel {
  const { maxLabelLines: max, labelWidthSteps } = VENN_METRICS;
  const parts = text.split(RE_BREAK);
  const source =
    parts.length > max
      ? [...parts.slice(0, max - 1), parts.slice(max - 1).join(' ')].join('<br>')
      : text;
  const first = measure(source, font, maxWidth);
  if (first.lines.length <= max) return first;
  const natural = measure(source, font, Infinity);
  if (natural.lines.length >= max) return natural;
  let lo = maxWidth;
  let hi = natural.width;
  let best = natural;
  for (let step = 0; step < labelWidthSteps; step++) {
    const mid = (lo + hi) / 2;
    const at = measure(source, font, mid);
    if (at.lines.length <= max) {
      hi = mid;
      best = at;
    } else lo = mid;
  }
  return best;
}

/**
 * `label`, moved down below every label of `taken` it lies on, until it lies on none. v12 drew
 * labels where venn.js put them, on top of one another when the font (`48s`, which follows the
 * width only) is large for the circles; v13 keeps that place whenever it is free.
 */
function clear(label: PlacedLabel, taken: readonly PlacedLabel[]): PlacedLabel {
  let at = label;
  for (;;) {
    const on = taken.filter((t) => overlaps(at, t));
    if (on.length === 0) return at;
    at = { ...at, y: Math.max(at.y, ...on.map((t) => t.y + t.height)) };
  }
}
