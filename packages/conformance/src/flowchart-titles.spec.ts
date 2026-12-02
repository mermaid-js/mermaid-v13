import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  layered,
  titleCrossings,
  type LayoutGraph,
  type LayoutModel,
} from '@mermaid-js/core/layout';
import { createMermaid } from 'mermaid';
import { REPO_ROOT } from './index.ts';

// D850 (#675): under `layered` an edge entering or leaving a titled group through its top ran
// through the title text. The graphs come from the parser through `createMermaid().render()` and
// are laid out with `layered` whatever engine the text names.
async function renderAndCapture(
  source: string,
  init: Record<string, unknown> = {}
): Promise<{ graph: LayoutGraph; model: LayoutModel; svg: string }> {
  let captured: LayoutGraph | undefined;
  let laid: LayoutModel | undefined;
  const m = createMermaid();
  m.initialize({ deterministic: true, ...init });
  const capture = (graph: LayoutGraph) => {
    captured = graph;
    laid = layered(graph);
    return laid;
  };
  m.registerLayoutLoaders(
    ['layered', 'dagre', 'swimlane'].map((name) => ({
      name,
      loader: () => Promise.resolve(capture),
    }))
  );
  const { svg } = await m.render('mermaid-0', source);
  return { graph: captured!, model: laid!, svg };
}

async function fixtureSource(file: string): Promise<string> {
  return readFile(join(REPO_ROOT, 'e2e/diagrams', file), 'utf8');
}

// Moved, not dropped: each title stays on its own band, inside its group's frame.
function expectTitlesInside(graph: LayoutGraph, model: LayoutModel): void {
  for (const g of graph.groups) {
    if (!g.title) continue;
    const box = model.groups.get(g.id)!;
    expect(Math.abs(box.title.x - box.x) + g.title.width / 2).toBeLessThanOrEqual(
      box.width / 2 + 1e-6
    );
  }
}

const CLUSTER_TEXT =
  /<g class="cluster[^"]*" data-id="([^"]*)"[^>]*><rect x="([^"]*)" y="([^"]*)" width="([^"]*)" height="([^"]*)"[^>]*\/><text class="cluster-label"[^>]* x="([^"]*)" y="([^"]*)"/g;

function clusterGeometry(svg: string): Map<string, { x: number; width: number; titleX: number }> {
  const out = new Map<string, { x: number; width: number; titleX: number }>();
  for (const [, id, x, , width, , tx] of svg.matchAll(CLUSTER_TEXT)) {
    out.set(id!, { x: Number(x), width: Number(width), titleX: Number(tx) });
  }
  return out;
}

describe('layered keeps routes out of group titles (D850, #675)', () => {
  it('moves flowchart subgraph titles off edges that enter from above (tie-breaking left, inside padding)', async () => {
    const source = [
      'flowchart TD',
      '  A[Order] --> B',
      '  subgraph pay [Payments]',
      '    B[Charge the card] --> C[Send the receipt]',
      '  end',
      '  subgraph ship [Shipping]',
      '    D[Print the label]',
      '  end',
      '  C --> D',
    ].join('\n');
    const { graph, model, svg } = await renderAndCapture(source);
    expect(graph.groups.map((g) => g.title !== undefined)).toEqual([true, true]);
    expect(titleCrossings(graph, model)).toEqual([]);
    expectTitlesInside(graph, model);
    // SVG reflects the shifted title positions inside each cluster's frame.
    const clusters = clusterGeometry(svg);
    for (const id of ['pay', 'ship']) {
      const c = clusters.get(id)!;
      expect(c).toBeDefined();
      expect(c.titleX).toBeLessThan(c.x + c.width / 2);
      expect(c.titleX).toBeGreaterThan(c.x);
    }
  });

  it('moves a crossed flowchart title right or left to the nearer clear side through render()', async () => {
    // Wider right subtree pushes B left of grp's centre -> title shifts right.
    const moveRight = [
      'flowchart TD',
      '  A[Start] --> B',
      '  subgraph grp [Long Subgraph Title Here]',
      '    B[Entry] --> C1[Left]',
      '    B --> C2[Right]',
      '    C2 --> D1[R1]',
      '    C2 --> D2[R2]',
      '  end',
    ].join('\n');
    const rRight = await renderAndCapture(moveRight);
    expect(titleCrossings(rRight.graph, rRight.model)).toEqual([]);
    expectTitlesInside(rRight.graph, rRight.model);
    const gRight = rRight.model.groups.get('grp')!;
    expect(rRight.model.nodes.get('B')!.x).toBeLessThan(gRight.x);
    expect(gRight.title.x).toBeGreaterThan(gRight.x);

    // Mirror: wider left subtree pushes B right of grp's centre -> title shifts left.
    const moveLeft = [
      'flowchart TD',
      '  A[Start] --> B',
      '  subgraph grp [Long Subgraph Title Here]',
      '    B[Entry] --> C1[Left]',
      '    B --> C2[Right]',
      '    C1 --> D1[L1]',
      '    C1 --> D2[L2]',
      '  end',
    ].join('\n');
    const rLeft = await renderAndCapture(moveLeft);
    expect(titleCrossings(rLeft.graph, rLeft.model)).toEqual([]);
    expectTitlesInside(rLeft.graph, rLeft.model);
    const gLeft = rLeft.model.groups.get('grp')!;
    expect(rLeft.model.nodes.get('B')!.x).toBeGreaterThan(gLeft.x);
    expect(gLeft.title.x).toBeLessThan(gLeft.x);
  });

  it('clears crossed titles on existing movable flowchart, state, class, and forced-layered swimlane fixtures', async () => {
    for (const file of [
      'flowchart/pr-check/2-layout-dagre-subgraphs.mmd',
      'flowchart/baseline/subgraphs/nested.mmd',
      'state-diagram-v2/pr-check/v2-handle-transition-from-one-state-in-a-composite-state-to-a-composite-state.mmd',
      'class-diagram/nightly-check/renders-syntactically-nested-namespaces.mmd',
    ]) {
      const { graph, model } = await renderAndCapture(await fixtureSource(file));
      expect(titleCrossings(graph, model), file).toEqual([]);
      expectTitlesInside(graph, model);
    }

    const swimlane = await renderAndCapture(
      await fixtureSource('swimlanes/pr-check/13-disagree-exits-b-c-d.mmd'),
      { layout: 'layered' }
    );
    expect(titleCrossings(swimlane.graph, swimlane.model)).toEqual([]);
    expectTitlesInside(swimlane.graph, swimlane.model);
  });

  it('moves nested state composite titles off a transition into the innermost state', async () => {
    const source = [
      'stateDiagram-v2',
      '  [*] --> Outer',
      '  state Outer {',
      '    state Mid {',
      '      Deep --> Deeper',
      '    }',
      '  }',
      '  Start --> Deep',
      '  Deeper --> End',
    ].join('\n');
    const { graph, model } = await renderAndCapture(source);
    expect(graph.groups.map((g) => g.title !== undefined)).toEqual([true, true]);
    expect(titleCrossings(graph, model)).toEqual([]);
    expectTitlesInside(graph, model);
  });

  it('keeps an uncrossed flowchart subgraph title centred and leaves ASCII output unchanged', async () => {
    const source = [
      'flowchart TD',
      '  subgraph grp [Payments]',
      '    A[Charge the card] --> B[Send the receipt]',
      '  end',
    ].join('\n');
    const { graph, model, svg } = await renderAndCapture(source);
    expect(titleCrossings(graph, model)).toEqual([]);
    const box = model.groups.get('grp')!;
    expect(box.title.x).toBeCloseTo(box.x, 6);
    const c = clusterGeometry(svg).get('grp')!;
    expect(c.titleX).toBeCloseTo(c.x + c.width / 2, 2);

    const m = createMermaid();
    m.initialize({ deterministic: true });
    const ascii = await m.render('mermaid-ascii', source, { format: 'ascii' });
    expect(ascii.text).toContain('Payments');
  });

  it('widens tight groups so crossed titles clear entering edges inside the frame (flowchart, ER, and 3-edge c4-beta; D865, #1364)', async () => {
    const tightFlow = [
      'flowchart TD',
      '  A[Order] --> B',
      '  subgraph tight [A Very Long Subgraph Title That Fills The Box]',
      '    B[Go]',
      '  end',
    ].join('\n');
    const f = await renderAndCapture(tightFlow);
    expect(titleCrossings(f.graph, f.model)).toEqual([]);
    expectTitlesInside(f.graph, f.model);
    const box = f.model.groups.get('tight')!;
    expect(box.title.x).toBeLessThan(box.x);

    // #1364: ER tight subgraphs clear both the entering relationship line and its zeroOrMore circle.
    const md = await renderAndCapture(
      await fixtureSource('er-diagram/baseline/text/markdown-emphasis.mmd')
    );
    expect(titleCrossings(md.graph, md.model)).toEqual([]);
    expectTitlesInside(md.graph, md.model);
    const sales = md.model.groups.get('s:Sales')!;
    const salesTitle = md.graph.groups.find((g) => g.id === 's:Sales')!.title!;
    const circle =
      /<g class="marker zeroOrMore">[\s\S]*?<circle[^>]* cy="([^"]*)" r="([^"]*)"/.exec(md.svg);
    expect(circle).not.toBeNull();
    // Circle's top clears the bottom of the group title band.
    expect(Number(circle![1]) - Number(circle![2])).toBeGreaterThan(
      sales.title.y + salesTitle.height / 2
    );
    for (const file of [
      'er-diagram/nightly-check/label-syntax.mmd',
      'er-diagram/nightly-check/label-syntax-compat.mmd',
    ]) {
      const er = await renderAndCapture(await fixtureSource(file));
      expect(titleCrossings(er.graph, er.model), file).toEqual([]);
      expectTitlesInside(er.graph, er.model);
    }

    // 3-edge c4-beta tight container boundary case (#675, D865): boundary widens on the nearer
    // side so its title shifts cleanly off all three entering edges inside the frame.
    const c4Tight = [
      'c4-beta container',
      'person customer "Customer" "A bank customer."',
      'softwareSystem banking "Internet Banking System" {',
      '  container web "Web Application" "Delivers the static content." "Java and Spring MVC"',
      '  container spa "Single-Page App" "All banking features in the browser." "JavaScript and Angular"',
      '  container mobile "Mobile App" "Banking features on a phone." "Xamarin"',
      '  container api "API Application" "Banking features over JSON/HTTPS." "Java and Spring MVC"',
      '}',
      'customer --> web : "Visits" "HTTPS"',
      'customer --> spa : "Views account balances"',
      'customer --> mobile : "Views account balances"',
      'web --> spa : "Delivers to the browser"',
      'spa --> api : "Makes API calls to" "JSON/HTTPS"',
      'mobile --> api : "Makes API calls to" "JSON/HTTPS"',
    ].join('\n');
    const m = createMermaid();
    m.initialize({ deterministic: true });
    const { svg } = await m.render('mermaid-c4', c4Tight);
    const boundary =
      /<g class="c4-boundary"[^>]*data-id="banking"[^>]*><rect[^>]* x="([^"]*)" y="([^"]*)" width="([^"]*)" height="([^"]*)"[^>]*\/><text class="c4-boundary-label"[^>]*><tspan x="([^"]*)"/.exec(
        svg
      );
    expect(boundary).not.toBeNull();
    const bx = Number(boundary![1]);
    const bw = Number(boundary![3]);
    const titleX = Number(boundary![5]);
    expect(titleX).toBeLessThan(bx + bw / 2);
    expect(titleX).toBeGreaterThan(bx);
  });
});
