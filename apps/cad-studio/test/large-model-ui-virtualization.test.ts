import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server.edge';
import { rectanglePart, type PartInstance, type StudioDoc } from '@barocss/cad-model/doc';
import type { ProjectStore } from '../src/storage/store';
import { readCachedBodies, writeCachedBodies } from '../src/storage/project';

function createMemoryStore(): ProjectStore {
  const files = new Map<string, { bytes: Uint8Array; tag: string }>();
  let nextTag = 1;
  return {
    kind: 'memory',
    name: 'test-mem',
    async list(dir) {
      return [...files.entries()]
        .filter(([p]) => !dir || p.startsWith(dir))
        .map(([path, v]) => ({ path, size: v.bytes.length, tag: v.tag }));
    },
    async read(path) {
      const f = files.get(path);
      return f ? { bytes: f.bytes.slice(), tag: f.tag } : null;
    },
    async write(path, bytes) {
      const tag = String(nextTag++);
      files.set(path, { bytes: bytes.slice(), tag });
      return { tag };
    },
    async remove(path) {
      files.delete(path);
    },
  };
}
import { BodyBrowserRows } from '../src/ui/BodyBrowserRows';
import { OutlinerInstances } from '../src/ui/OutlinerInstances';

const studioRoot = resolve(import.meta.dirname, '..');
const { build } = createRequire(join(studioRoot, 'package.json'))('esbuild') as typeof import('esbuild');
// ModelBrowser imports '@/…' and CSS: bundle it like the other ModelBrowser SSR tests do.
const renderModelBrowser = await (async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'large-model-ui-virtualization-'));
  const outfile = join(outDir, 'bundle.mjs');
  try {
    await build({
      stdin: {
        contents: `
          import { createElement } from 'react';
          import { renderToStaticMarkup } from 'react-dom/server.edge';
          import { ModelBrowser } from './src/ui/ModelBrowser.tsx';
          export const render = (props) => renderToStaticMarkup(createElement(ModelBrowser, props));
        `,
        resolveDir: studioRoot,
        loader: 'tsx',
      },
      outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent',
      alias: { '@': join(studioRoot, 'src') },
      plugins: [{
        name: 'stub-css',
        setup(b) {
          b.onResolve({ filter: /\.css$/ }, args => ({ path: args.path, namespace: 'empty-css' }));
          b.onLoad({ filter: /.*/, namespace: 'empty-css' }, () => ({ contents: '', loader: 'js' }));
        },
      }],
    });
    return (await import(pathToFileURL(outfile).href) as { render(props: unknown): string }).render;
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
})();
import { FeatureHistoryBar } from '../src/ui/FeatureHistoryBar';
import { DesignHistory } from '../src/ui/DesignHistory';
import { computeHorizontalChipWindow, computeVirtualWindow, VIRTUALIZATION_THRESHOLD } from '../src/ui/useVirtualWindow';

test('pure virtualization window math computes accurate ranges and spacer offsets', () => {
  const heights = Array.from({ length: 1200 }, () => 26);
  const topWin = computeVirtualWindow(heights, 0, 520, 104);
  assert.equal(topWin.startIndex, 0);
  assert.ok(topWin.endIndex < 40);
  assert.equal(topWin.topSpacerPx, 0);
  assert.ok(topWin.bottomSpacerPx > 28000);

  const midWin = computeVirtualWindow(heights, 13000, 520, 104);
  assert.ok(midWin.startIndex > 450 && midWin.endIndex < 550);
  assert.ok(midWin.topSpacerPx > 12000 && midWin.bottomSpacerPx > 15000);

  const hWin = computeHorizontalChipWindow(1200, 32, 3200, 960, 128);
  assert.ok(hWin.startIndex >= 90 && hWin.endIndex <= 140);
  assert.equal(hWin.leftSpacerPx, hWin.startIndex * 32);
});

test('OPFS/project sidecar display-mesh cache roundtrips and invalidates on document mutation', async () => {
  const store = createMemoryStore();
  const doc = rectanglePart(20, 20, 10);
  const fakeBody = {
    key: 'b0',
    ref: { node: 0, side: 'solid' as const },
    family: 'upright',
    volume: 100,
    mass: 0.27,
    area: 120,
    areaBasis: 'exact' as const,
    centroid: [0, 0, 5] as [number, number, number],
    mesh: {
      positions: new Float64Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      faceOfVertex: new Float32Array([0, 0, 0]),
      indices: new Uint32Array([0, 1, 2]),
      faces: [],
      edgeLines: new Float64Array([0, 0, 0, 10, 0, 0]),
      edgeOfSegment: new Float32Array([0]),
      edges: [],
      bounds: { min: [0, 0, 0] as [number, number, number], max: [10, 10, 0] as [number, number, number] },
    },
  };
  await writeCachedBodies(store, 'part.bcad', doc, [fakeBody]);
  const hit = await readCachedBodies(store, 'part.bcad', doc);
  assert.equal(hit?.length, 1);
  assert.equal(hit![0].key, 'b0');
  assert.equal(hit![0].mesh.positions.length, 9);

  const altered = rectanglePart(25, 20, 10);
  assert.equal(await readCachedBodies(store, 'part.bcad', altered), null);
});

const emptyMesh = () => ({
  positions: new Float32Array(0),
  normals: new Float32Array(0),
  faceOfVertex: new Float32Array(0),
  indices: new Uint32Array(0),
  faces: [],
  edgeLines: new Float32Array(0),
  edgeOfSegment: new Float32Array(0),
  edges: [],
  bounds: { min: [0, 0, 0] as [number, number, number], max: [10, 10, 10] as [number, number, number] },
});

/** A part with `count` bodies (one extrude each) plus free sketches and construction planes, without evaluation. */
function largeDoc(count: number) {
  const base = rectanglePart(20, 20, 10);
  const skNode = base.nodes[0];
  const extNode = base.nodes[1];
  const nodes = Array.from({ length: count }, (_, i) => (i === 0 ? skNode : { ...extNode, name: `pad_${i}` }));
  const outputs = Object.fromEntries(Array.from({ length: count }, (_, i) => [`b${i}`, { node: i, side: 'solid' as const }]));
  const doc: StudioDoc = {
    ...base,
    nodes,
    outputs,
    history: Array.from({ length: count }, (_, i) => ({
      id: `h${i}`, kind: 'change' as const, summary: `step ${i}`, by: { agent: 'user' as const }, at: '2026-01-01T00:00:00.000Z',
    })),
  };
  const bodies = Array.from({ length: count }, (_, i) => ({ key: `b${i}`, ref: { node: i, side: 'solid' as const }, family: 'upright', volume: 1000, mass: 2.7, mesh: emptyMesh() }));
  return { base, doc, bodies };
}

const noop = () => {};
const modelBrowserProps = (doc: StudioDoc, bodies: unknown[], sketches: number[], instances: { open: ReadonlySet<string> } = { open: new Set() }) => ({
  ref: null,
  embedded: true,
  model: { doc, evaluated: doc, namesDoc: doc, bodies, generation: 1, fresh: true, busy: false },
  state: { open: true, toggle: noop, blocked: null, onCollapse: noop },
  actions: {
    reveal: { register: noop, registerInstance: noop, registerTree: noop, pointerDown: noop, reveal: noop, feedback: null, openPaths: instances.open, togglePath: noop },
    queryOwner: {}, selectQueryMatches: () => true, isolationAction: undefined,
  },
  geometry: {
    bodies: {
      selection: { faces: [], edges: [], bodies: [0] },
      rows: { expanded: [], setExpanded: noop, renaming: null, setRenaming: noop, editNode: null, setRowHover: noop },
      changes: { commit: () => true, commitVisibility: () => true, setSelection: noop, setDirectSel: noop, setInstanceSel: noop, rememberFocus: noop, editRepair: async () => {}, editFeature: noop },
    },
    sketches: { indices: sketches, selected: undefined, onPick: noop },
    instances: { selection: [], edit: null, onPick: noop, onEdit: noop },
    cuts: { editing: null, onEdit: noop, onDelete: noop },
    direct: { selected: [], actions: { retarget: () => false, commit: () => true, selectGeometry: noop, selectModel: noop } },
    locked: false,
  },
});

test('ModelBrowser renders 10,000 bodies + sketches + planes + instances as ONE virtualized tree with bounded DOM rows', () => {
  const { base, doc: bodiesDoc, bodies } = largeDoc(10_000);
  const planeDoc = { ...bodiesDoc, nodes: [...bodiesDoc.nodes, { kind: 'three-point-plane', name: 'Datum plane', points: [] } as unknown as StudioDoc['nodes'][number]] };
  const instances: PartInstance[] = Array.from({ length: 2_000 }, (_, i) => ({ id: `inst_${i}`, name: `Inst ${i}`, doc: base, position: [i * 10, 0, 0], rotation: [0, 0, 0] }));
  const doc: StudioDoc = { ...planeDoc, instances };
  const sketches = Array.from({ length: 3_000 }, (_, i) => i);
  const t0 = performance.now();
  const html = renderModelBrowser(modelBrowserProps(doc, bodies, sketches));
  const ms = performance.now() - t0;
  assert.equal((html.match(/role="tree"/g) ?? []).length, 1, 'one tree for every section');
  assert.match(html, /data-virtual-list="model-tree"/);
  const total = Number(html.match(/data-virtual-total="(\d+)"/)?.[1]);
  assert.ok(total > 15_000, `flattened rows: ${total}`);
  const items = (html.match(/role="treeitem"/g) ?? []).length;
  assert.ok(items > 10 && items < 80, `Expected bounded tree rows, rendered ${items}`);
  const bodyButtons = (html.match(/data-browser-body-key="/g) ?? []).length;
  assert.ok(bodyButtons > 10 && bodyButtons < 80, `Expected virtualized body rows, rendered ${bodyButtons}`);
  assert.equal((html.match(/data-browser-instance-path="/g) ?? []).length, 0, 'instances far below are not mounted');
  assert.match(html, /aria-level="1"[^>]*aria-expanded="true"[^>]*aria-setsize="\d+" aria-posinset="1"/, 'header carries tree semantics');
  assert.match(html, /aria-level="2"[^>]*aria-setsize="10000" aria-posinset="1"/, 'body rows carry set size / position');
  assert.ok(ms < 2_000, `SSR render took ${ms.toFixed(0)} ms`);
});

test('a small model renders every row of the unified tree (no spacers, no window)', () => {
  const { doc, bodies } = largeDoc(5);
  const html = renderModelBrowser(modelBrowserProps(doc, bodies, [0, 1]));
  assert.equal((html.match(/data-browser-body-key="/g) ?? []).length, 5);
  assert.match(html, /<div class="ol-head">Bodies<\/div>/);
  assert.match(html, /<div class="ol-head">Sketches<\/div>/);
  assert.doesNotMatch(html, /data-tree-spacer/);
  assert.doesNotMatch(html, /data-virtualized/);
});

test('standalone BodyBrowserRows / OutlinerInstances, FeatureHistoryBar, and DesignHistory virtualize 1,200+ items to bounded DOM nodes', () => {
  const { base, doc, bodies } = largeDoc(1200);
  const bodyHtml = renderToString(createElement(BodyBrowserRows, {
    model: { doc, evaluated: doc, namesDoc: doc, bodies, fresh: true, busy: false },
    selection: { faces: [], edges: [], bodies: [0] },
    rows: { expanded: [], setExpanded() {}, renaming: null, setRenaming() {}, editNode: null, setRowHover() {} },
    changes: { commit: () => true, commitVisibility: () => true, setSelection() {}, setDirectSel() {}, setInstanceSel() {}, editFeature() {}, rememberFocus() {}, async editRepair() {} },
  }));
  const renderedBodyButtons = (bodyHtml.match(/data-browser-body-key="/g) ?? []).length;
  assert.ok(renderedBodyButtons > 10 && renderedBodyButtons < 60, `Expected virtualized body rows, rendered ${renderedBodyButtons}`);
  assert.match(bodyHtml, /data-virtual-list="model-tree"/);

  const instances: PartInstance[] = Array.from({ length: 1200 }, (_, i) => ({
    id: `inst_${i}`,
    name: `Inst ${i}`,
    doc: base,
    position: [i * 10, 0, 0],
    rotation: [0, 0, 0],
  }));
  const instHtml = renderToString(createElement(OutlinerInstances, {
    instances,
    selection: [],
    edit: null,
    locked: false,
    open: new Set<string>(),
    onToggle() {},
    onPick() {},
    onEdit() {},
    iconFor: () => '',
  }));
  const renderedInstButtons = (instHtml.match(/data-browser-instance-path="/g) ?? []).length;
  assert.ok(renderedInstButtons > 10 && renderedInstButtons < 60, `Expected virtualized instance rows, rendered ${renderedInstButtons}`);
  assert.match(instHtml, /data-virtual-list="model-tree"/);

  const historyHtml = renderToString(createElement(FeatureHistoryBar, {
    doc,
    selection: { faces: [], edges: [], bodies: [] },
    editNode: null,
    marker: null,
    source: { innerSteps: new Set<number>(), freeSketches: [] },
    layout: { historyBar: { current: null }, historyRows: false, setHistoryRows() {}, historyLabels: false, setHistoryLabels() {}, historyHidden: 0 },
    actions: { pickProfile() {}, openHistorySketch() {}, setMarker() {}, setHistoryMenu() {}, openHistoryFeature() {}, rememberFocus() {}, takeFocus: () => null },
  }));
  const renderedChips = (historyHtml.match(/data-node-index="/g) ?? []).length;
  assert.equal(renderedChips, VIRTUALIZATION_THRESHOLD);
  assert.match(historyHtml, /\+1119/);

  const designHistHtml = renderToString(createElement(DesignHistory, {
    doc,
    historyOpen: true,
    setHistoryOpen() {},
    saveShared() {},
  }));
  const renderedHistRows = (designHistHtml.match(/class="hist /g) ?? []).length;
  assert.equal(renderedHistRows, 40);
});
