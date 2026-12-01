import test from 'node:test';
import assert from 'node:assert/strict';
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

test('BodyBrowserRows, OutlinerInstances, FeatureHistoryBar, and DesignHistory virtualize 1,200+ items to bounded DOM nodes', () => {
  const base = rectanglePart(20, 20, 10);
  const skNode = base.nodes[0];
  const extNode = base.nodes[1];
  const nodes = Array.from({ length: 1200 }, (_, i) => (
    i === 0 ? skNode : { ...extNode, name: `pad_${i}` }
  ));
  const outputs = Object.fromEntries(
    Array.from({ length: 1200 }, (_, i) => [`b${i}`, { node: i, side: 'solid' as const }]),
  );
  const doc: StudioDoc = {
    ...base,
    nodes,
    outputs,
    history: Array.from({ length: 1200 }, (_, i) => ({
      id: `h${i}`,
      kind: 'change' as const,
      summary: `step ${i}`,
      by: { agent: 'user' as const },
      at: '2026-01-01T00:00:00.000Z',
    })),
  };

  const bodies = Array.from({ length: 1200 }, (_, i) => ({
    key: `b${i}`,
    ref: { node: i, side: 'solid' as const },
    family: 'upright',
    volume: 1000,
    mass: 2.7,
    mesh: {
      positions: new Float32Array(0),
      normals: new Float32Array(0),
      faceOfVertex: new Float32Array(0),
      indices: new Uint32Array(0),
      faces: [],
      edgeLines: new Float32Array(0),
      edgeOfSegment: new Float32Array(0),
      edges: [],
      bounds: { min: [0, 0, 0] as [number, number, number], max: [10, 10, 10] as [number, number, number] },
    },
  }));

  const bodyHtml = renderToString(createElement(BodyBrowserRows, {
    model: { doc, evaluated: doc, namesDoc: doc, bodies, fresh: true, busy: false },
    selection: { faces: [], edges: [], bodies: [0] },
    rows: { expanded: [], setExpanded() {}, renaming: null, setRenaming() {}, editNode: null, setRowHover() {} },
    changes: { commit: () => true, commitVisibility: () => true, setSelection() {}, setDirectSel() {}, setInstanceSel() {}, editFeature() {}, rememberFocus() {}, async editRepair() {} },
  }));
  const renderedBodyButtons = (bodyHtml.match(/data-browser-body-key="/g) ?? []).length;
  assert.ok(renderedBodyButtons > 10 && renderedBodyButtons < 60, `Expected virtualized body rows, rendered ${renderedBodyButtons}`);
  assert.match(bodyHtml, /data-virtual-list="bodies"/);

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
  assert.match(instHtml, /data-virtual-list="instances"/);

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
