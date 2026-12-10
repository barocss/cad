/**
 * Tests for `@barocss/cad-react/sdk`:
 * - useCadDocument (state, edits, undo/redo, evaluation, error recovery)
 * - useCadSelection (single/multiple face, edge, body selection & hover)
 * - <CadDrawing /> (2D HLR SVG via @barocss/cad-projection)
 * - <CadViewport /> (host mount, resize, mesh updates, cleanup)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { JSDOM } from 'jsdom';
import { loadSource } from './compile.mjs';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const h = React.createElement;

function mount(t) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  t.after(async () => {
    await React.act(async () => root.unmount());
    container.remove();
  });
  return {
    container,
    render: el => React.act(async () => root.render(el)),
    unmount: () => React.act(async () => root.unmount()),
  };
}

test('useCadDocument manages parameters, feature edits, undo/redo, and B-rep evaluation', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const dsl = await loadSource(t, 'src/dsl.ts');
  const cad = await loadSource(t, '../barocss-cad/src/index.ts');
  const host = mount(t);

  const initialDoc = dsl.compileCadElement(
    h(dsl.Part, { parameters: { W: 40, D: 20, H: 10 } },
      h(dsl.Box, { id: 'plate', width: dsl.param('W'), depth: dsl.param('D'), height: dsl.param('H') }),
    ),
  );

  let api;
  function Harness() {
    api = sdk.useCadDocument(initialDoc);
    return null;
  }

  await host.render(h(Harness));
  assert.equal(api.error, null);
  assert.equal(api.outputs.length, 1);
  assert.equal(api.canUndo, false);
  assert.equal(api.canRedo, false);
  assert.ok(Math.abs(cad.massPropertiesOf(api.outputs[0]).volume - 8000) < 1e-3);

  // Edit parameter -> volume doubles
  await React.act(async () => api.setParameter('W', 80));
  assert.equal(api.error, null);
  assert.equal(api.canUndo, true);
  assert.equal(api.canRedo, false);
  assert.ok(Math.abs(cad.massPropertiesOf(api.outputs[0]).volume - 16000) < 1e-3);

  // Add a hole feature -> volume decreases
  await React.act(async () => api.addFeature({
    id: 'hole1',
    kind: 'hole',
    target: 'plate',
    center: [40, 10],
    radius: 4,
  }));
  assert.equal(api.error, null);
  assert.equal(api.historyLength, 2);
  const expectedWithHole = 16000 - Math.PI * 16 * 10;
  assert.ok(Math.abs(cad.massPropertiesOf(api.outputs[0]).volume - expectedWithHole) < 1e-1);

  // Undo hole, then undo W edit
  await React.act(async () => api.undo());
  assert.equal(api.canRedo, true);
  assert.ok(Math.abs(cad.massPropertiesOf(api.outputs[0]).volume - 16000) < 1e-3);

  await React.act(async () => api.undo());
  assert.equal(api.canUndo, false);
  assert.ok(Math.abs(cad.massPropertiesOf(api.outputs[0]).volume - 8000) < 1e-3);

  // Redo W edit
  await React.act(async () => api.redo());
  assert.ok(Math.abs(cad.massPropertiesOf(api.outputs[0]).volume - 16000) < 1e-3);

  // Invalid edit surfaces error without crashing, and undo recovers cleanly
  await React.act(async () => api.setParameter('W', -10));
  assert.ok(api.error instanceof Error);
  assert.equal(api.snapshot, null);

  await React.act(async () => api.undo());
  assert.equal(api.error, null);
  assert.ok(api.snapshot !== null);

  // Reset returns to initial document with clean history
  await React.act(async () => api.reset());
  assert.equal(api.canUndo, false);
  assert.equal(api.canRedo, false);
  assert.ok(Math.abs(cad.massPropertiesOf(api.outputs[0]).volume - 8000) < 1e-3);
});

test('useCadSelection manages single/multiple face, edge, and body selections and hover state', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const host = mount(t);
  const changes = [];

  let sel;
  function Harness({ mode }) {
    sel = sdk.useCadSelection({ mode, onChange: items => changes.push(items) });
    return null;
  }

  await host.render(h(Harness, { mode: 'single' }));
  assert.equal(sel.selected, null);
  assert.equal(sel.selection.length, 0);

  await React.act(async () => sel.select({ kind: 'face', id: 'plate.top', bodyId: 'plate' }));
  assert.equal(sel.faces.length, 1);
  assert.equal(sel.isSelected('face', 'plate.top', 'plate'), true);

  // Single mode replaces unless additive
  await React.act(async () => sel.select({ kind: 'edge', id: 'plate.top|plate.side0', bodyId: 'plate' }));
  assert.equal(sel.faces.length, 0);
  assert.equal(sel.edges.length, 1);

  await React.act(async () => sel.select({ kind: 'body', id: 'plate' }, { additive: true }));
  assert.equal(sel.selection.length, 2);
  assert.equal(sel.edges.length, 1);
  assert.equal(sel.bodies.length, 1);

  // Hover & toggle & clear
  await React.act(async () => sel.setHovered({ kind: 'face', id: 'plate.bottom' }));
  assert.equal(sel.hovered?.id, 'plate.bottom');

  await React.act(async () => sel.toggle({ kind: 'body', id: 'plate' }));
  assert.equal(sel.bodies.length, 0);

  await React.act(async () => sel.clear());
  assert.equal(sel.selection.length, 0);
  assert.ok(changes.length >= 4);
});

test('<CadDrawing /> embeds precision 2D HLR SVG from a CadPartSnapshot', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const dsl = await loadSource(t, 'src/dsl.ts');
  const host = mount(t);

  const snapshot = dsl.evaluateCadElement(
    h(dsl.Part, null,
      h(dsl.Hole, { center: [20, 15], radius: 4 },
        h(dsl.Box, { id: 'plate', width: 40, depth: 30, height: 10 }),
      ),
    ),
  );

  const projectedCalls = [];
  await host.render(
    h(sdk.CadDrawing, {
      snapshot,
      view: 'iso',
      hiddenLines: true,
      width: 480,
      height: 320,
      title: 'Drilled Plate Isometric',
      onProjected: (doc, svg) => projectedCalls.push({ doc, svg }),
    }),
  );

  const wrapper = host.container.querySelector('[data-cad-drawing="ready"]');
  assert.ok(wrapper, 'CadDrawing should render ready wrapper');
  assert.equal(wrapper.getAttribute('aria-label'), 'Drilled Plate Isometric');
  const svg = wrapper.querySelector('svg');
  assert.ok(svg, 'CadDrawing should embed an <svg> element');
  assert.equal(svg.getAttribute('width'), '480');
  assert.equal(svg.getAttribute('height'), '320');
  assert.ok(wrapper.innerHTML.includes('stroke-dasharray="4 4"'), 'hiddenLines should emit dashed hidden edges');
  assert.ok(svg.querySelectorAll('path').length > 0, 'SVG should contain projected paths');
  assert.equal(projectedCalls.length, 1);
  assert.equal(projectedCalls[0].doc.complete, true);

  // Four-view engineering sheet
  await host.render(
    h(sdk.CadDrawing, {
      snapshot,
      fourViews: true,
      width: 600,
      height: 600,
    }),
  );
  const views = host.container.querySelectorAll('[data-view]');
  assert.equal(views.length, 4);

  // Empty fallback when no geometry provided
  await host.render(
    h(sdk.CadDrawing, {
      snapshot: null,
      fallback: h('p', { 'data-empty': 'yes' }, 'No geometry'),
    }),
  );
  assert.ok(host.container.querySelector('[data-empty="yes"]'));
});

test('<CadDrawing /> supports interactive edge/item/face click & hover callbacks and SSR semantic metadata', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const dsl = await loadSource(t, 'src/dsl.ts');
  const host = mount(t);

  const snapshot = dsl.evaluateCadElement(
    h(dsl.Part, null,
      h(dsl.Box, { id: 'plate', width: 40, depth: 30, height: 10 }),
    ),
  );
  const topFace = snapshot.outputs[0].brep.faces.find(f => f.name?.endsWith('.top'));
  assert.ok(topFace);

  // SSR renders semantic SVG metadata cleanly without DOM interaction
  const ssrHtml = renderToStaticMarkup(
    h(sdk.CadDrawing, {
      snapshot,
      view: 'iso',
      hiddenLines: true,
      semanticMetadata: true,
      fills: [{ item: 'plate', face: topFace.name, color: '#cfe0ff' }],
    }),
  );
  assert.ok(ssrHtml.includes('data-item="plate"'));
  assert.ok(ssrHtml.includes('data-edge-kind='));
  assert.ok(ssrHtml.includes('data-visible="true"'));
  assert.ok(ssrHtml.includes(`data-face="${topFace.id}"`));

  // Interactive DOM event delegation auto-enables semantic metadata
  const edgeClicks = [];
  const edgeHovers = [];
  const itemClicks = [];
  const itemHovers = [];
  const faceClicks = [];
  const faceHovers = [];

  await host.render(
    h(sdk.CadDrawing, {
      snapshot,
      view: 'iso',
      hiddenLines: true,
      fills: [{ item: 'plate', face: topFace.name, color: '#cfe0ff' }],
      onEdgeClick: hit => edgeClicks.push(hit),
      onEdgeHover: hit => edgeHovers.push(hit),
      onItemClick: hit => itemClicks.push(hit),
      onItemHover: hit => itemHovers.push(hit),
      onFaceClick: hit => faceClicks.push(hit),
      onFaceHover: hit => faceHovers.push(hit),
    }),
  );

  const wrapper = host.container.querySelector('[data-cad-drawing="ready"]');
  const edgePath = wrapper.querySelector('g[data-edge][data-visible="true"] path');
  const fillPath = wrapper.querySelector('path[data-face][fill="#cfe0ff"]');
  const bgRect = wrapper.querySelector('rect');
  assert.ok(edgePath, 'expected visible semantic edge path');
  assert.ok(fillPath, 'expected semantic fill path');
  assert.ok(bgRect, 'expected background rect');

  // Click edge -> fires edge, item, and face click callbacks with rich metadata
  await React.act(async () => {
    edgePath.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  });
  assert.equal(edgeClicks.length, 1);
  assert.equal(edgeClicks[0].item, 'plate');
  assert.equal(edgeClicks[0].view, 'iso');
  assert.equal(edgeClicks[0].visible, true);
  assert.ok(edgeClicks[0].edge.startsWith('plate/'));
  assert.ok(edgeClicks[0].faces.length >= 1);
  assert.equal(itemClicks.length, 1);
  assert.equal(itemClicks[0].kind, 'edge');
  assert.equal(itemClicks[0].item, 'plate');
  assert.equal(faceClicks.length, 1);
  assert.equal(faceClicks[0].source, 'edge');

  // Click fill -> fires fill item & face click without firing edge click
  await React.act(async () => {
    fillPath.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  });
  assert.equal(edgeClicks.length, 1);
  assert.equal(itemClicks.length, 2);
  assert.equal(itemClicks[1].kind, 'fill');
  assert.equal(itemClicks[1].item, 'plate');
  assert.equal(faceClicks.length, 2);
  assert.equal(faceClicks[1].source, 'fill');
  assert.equal(faceClicks[1].face, topFace.id);

  // Hover edge twice (deduped), move to background (clears to null), hover fill, then mouseleave (clears to null)
  await React.act(async () => {
    edgePath.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
    edgePath.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
  });
  assert.equal(edgeHovers.length, 1);
  assert.equal(edgeHovers[0]?.item, 'plate');
  assert.equal(itemHovers.length, 1);
  assert.equal(itemHovers[0]?.kind, 'edge');

  await React.act(async () => {
    bgRect.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
  });
  assert.equal(edgeHovers.length, 2);
  assert.equal(edgeHovers[1], null);
  assert.equal(itemHovers.length, 2);
  assert.equal(itemHovers[1], null);

  await React.act(async () => {
    fillPath.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
  });
  assert.equal(itemHovers.length, 3);
  assert.equal(itemHovers[2]?.kind, 'fill');
  assert.equal(faceHovers.at(-1)?.source, 'fill');

  await React.act(async () => {
    wrapper.dispatchEvent(new window.MouseEvent('mouseout', { bubbles: true }));
  });
  assert.equal(itemHovers.at(-1), null);
  assert.equal(faceHovers.at(-1), null);
});

test('<CadViewport /> encapsulates viewer mount, mesh loading, resize, and unmount cleanup', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const dsl = await loadSource(t, 'src/dsl.ts');
  const host = mount(t);

  const snapshot = dsl.evaluateCadElement(
    h(dsl.Box, { id: 'cube', width: 20, depth: 20, height: 20 }),
  );
  const displayMeshes = sdk.snapshotToDisplayMeshes(snapshot, 1);
  assert.ok(displayMeshes);
  assert.equal(displayMeshes.bodies.length, 1);
  assert.ok(displayMeshes.bodies[0].positions instanceof Float32Array);
  assert.ok(displayMeshes.bodies[0].normals instanceof Float32Array);
  assert.ok(displayMeshes.bodies[0].indices instanceof Uint32Array);

  // Mock ResizeObserver to verify resize forwarding and disconnect
  let resizeCallback = null;
  let observerDisconnected = false;
  const PrevResizeObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class MockResizeObserver {
    constructor(cb) { resizeCallback = cb; }
    observe() {}
    disconnect() { observerDisconnected = true; }
  };
  t.after(() => { globalThis.ResizeObserver = PrevResizeObserver; });

  const events = [];
  const fakeViewer = {
    attachPointerControls() {
      events.push('attachPointer');
      return { dispose() { events.push('disposePointer'); } };
    },
    attachKeyboardControls() {
      events.push('attachKeyboard');
      return { dispose() { events.push('disposeKeyboard'); } };
    },
    loadDisplayMeshes(input) {
      events.push(`load:${input.bodies.map(b => b.bodyId).join(',')}`);
    },
    resize(w, h) {
      events.push(`resize:${w}x${h}`);
    },
    dispose() {
      events.push('disposeViewer');
    },
  };

  let readyViewer = null;
  const resizeEvents = [];

  await host.render(
    h(sdk.CadViewport, {
      snapshot,
      width: 640,
      height: 480,
      devicePixelRatio: 1,
      createViewer: async () => fakeViewer,
      onReady: v => { readyViewer = v; },
      onResize: size => resizeEvents.push(size),
    }),
  );
  // Flush microtasks for async createViewer resolution
  await React.act(async () => { await Promise.resolve(); });

  assert.equal(readyViewer, fakeViewer);
  assert.ok(events.includes('attachPointer'));
  assert.ok(events.includes('attachKeyboard'));
  assert.ok(events.includes('load:cube'));

  // Trigger resize through ResizeObserver
  assert.ok(resizeCallback, 'ResizeObserver should be attached');
  resizeCallback([{ contentRect: { width: 800, height: 600 } }]);
  assert.ok(events.includes('resize:800x600'));
  assert.deepEqual(resizeEvents, [{ width: 800, height: 600 }]);

  // Unmount cleanly disposes controls, observer, and viewer
  await host.unmount();
  assert.equal(observerDisconnected, true);
  assert.ok(events.includes('disposePointer'));
  assert.ok(events.includes('disposeKeyboard'));
  assert.ok(events.includes('disposeViewer'));
});

test('<CadDrawing /> reuses projected document when only render options change (#1107)', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const dsl = await loadSource(t, 'src/dsl.ts');
  const host = mount(t);

  const snapshot = dsl.evaluateCadElement(
    h(dsl.Part, null, h(dsl.Box, { id: 'b', width: 30, depth: 20, height: 10 })),
  );
  const projectedDocs = [];
  const svgs = [];
  const onProjected = (doc, svg) => {
    projectedDocs.push(doc);
    svgs.push(svg);
  };

  await host.render(h(sdk.CadDrawing, { snapshot, view: 'iso', hiddenLines: true, width: 400, height: 300, onProjected }));
  assert.equal(projectedDocs.length, 1);

  // Toggling hiddenLines and resizing SVG should re-render SVG without re-projecting 3D HLR
  await host.render(h(sdk.CadDrawing, { snapshot, view: 'iso', hiddenLines: false, width: 800, height: 600, onProjected }));
  assert.equal(projectedDocs.length, 2);
  assert.equal(projectedDocs[1], projectedDocs[0], 'GeometryProjectionDocument reference should be preserved across render-only prop changes');
  assert.notEqual(svgs[1], svgs[0]);
});

test('<CadViewport /> resizes without recreating viewer and caches per-Brep display meshes (#1107)', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const dsl = await loadSource(t, 'src/dsl.ts');
  const viewerDisplay = await loadSource(t, '../barocss-viewer/src/display-mesh.ts');
  const host = mount(t);

  const snapshot = dsl.evaluateCadElement(
    h(dsl.Box, { id: 'cube', width: 20, depth: 20, height: 20 }),
  );
  let brepReads = 0;
  const trackedSnapshot = {
    ...snapshot,
    outputs: snapshot.outputs.map(output => ({
      ...output,
      brep: new Proxy(output.brep, {
        get(target, prop, receiver) {
          brepReads++;
          return Reflect.get(target, prop, receiver);
        },
      }),
    })),
  };

  const first = sdk.snapshotToDisplayMeshes(trackedSnapshot, 1, { segmentsPerQuarter: 8 });
  const readsAfterFirst = brepReads;
  assert.ok(readsAfterFirst > 0, 'initial snapshotToDisplayMeshes should tessellate the B-rep');

  const second = sdk.snapshotToDisplayMeshes(trackedSnapshot, 2, { segmentsPerQuarter: 8 });
  assert.equal(brepReads, readsAfterFirst, 'repeated snapshotToDisplayMeshes for same Brep should reuse internal tessellation cache without re-tessellating');
  assert.ok(first && second);
  assert.notEqual(second.bodies[0].positions, first.bodies[0].positions, 'caller buffers must be isolated copies');
  assert.notEqual(second.bodies[0].positions.buffer, first.bodies[0].positions.buffer);
  assert.notEqual(second.bodies[0].normals.buffer, first.bodies[0].normals.buffer);
  assert.notEqual(second.bodies[0].indices.buffer, first.bodies[0].indices.buffer);
  assert.deepEqual(second.bodies[0].positions, first.bodies[0].positions);
  assert.deepEqual(second.bodies[0].normals, first.bodies[0].normals);
  assert.deepEqual(second.bodies[0].indices, first.bodies[0].indices);
  assert.deepEqual(
    viewerDisplay.prepareViewerDisplayMeshes(second, 0.01).boundsScene,
    viewerDisplay.prepareViewerDisplayMeshes(first, 0.01).boundsScene,
  );

  let createCalls = 0;
  let disposeCalls = 0;
  const loadCalls = [];
  const resizeCalls = [];
  const fakeViewer = {
    attachPointerControls() { return { dispose() {} }; },
    attachKeyboardControls() { return { dispose() {} }; },
    loadDisplayMeshes(input) { loadCalls.push(input); },
    resize(w, h) { resizeCalls.push(`${w}x${h}`); },
    dispose() { disposeCalls++; },
  };
  const createViewer = async () => { createCalls++; return fakeViewer; };

  await host.render(h(sdk.CadViewport, { snapshot, width: 400, height: 300, devicePixelRatio: 1, tessellationOptions: { segmentsPerQuarter: 8 }, createViewer }));
  await React.act(async () => { await Promise.resolve(); });
  assert.equal(createCalls, 1);
  assert.equal(disposeCalls, 0);
  assert.equal(loadCalls.length, 1);

  // Changing width/height props and passing a fresh inline tessellationOptions object should resize in-place
  // without tearing down the viewer or reloading display meshes
  await host.render(h(sdk.CadViewport, { snapshot, width: 640, height: 480, devicePixelRatio: 1, tessellationOptions: { segmentsPerQuarter: 8 }, createViewer }));
  assert.equal(createCalls, 1, 'viewer must not be recreated on width/height prop changes');
  assert.equal(disposeCalls, 0, 'viewer must not be disposed on width/height prop changes');
  assert.deepEqual(resizeCalls, ['640x480']);
  assert.equal(loadCalls.length, 1, 'inline equivalent tessellationOptions must not trigger mesh reload');
});

test('snapshotToDisplayMeshes isolates cached buffers from transfer and caller mutation (#1115)', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const dsl = await loadSource(t, 'src/dsl.ts');
  const viewerDisplay = await loadSource(t, '../barocss-viewer/src/display-mesh.ts');

  const buildCylinder = () => dsl.evaluateCadElement(
    h(dsl.Part, null, h(dsl.Cylinder, { id: 'c', radius: 10, height: 20 })),
  );

  // 1. Transferring returned buffers via structuredClone must not detach subsequent results
  //    and must still reuse the internal per-Brep tessellation cache.
  const rawTransferSnapshot = buildCylinder();
  let brepReads = 0;
  const transferSnapshot = {
    ...rawTransferSnapshot,
    outputs: rawTransferSnapshot.outputs.map(output => ({
      ...output,
      brep: new Proxy(output.brep, {
        get(target, prop, receiver) {
          brepReads++;
          return Reflect.get(target, prop, receiver);
        },
      }),
    })),
  };

  const first = sdk.snapshotToDisplayMeshes(transferSnapshot, 1);
  assert.ok(first);
  const readsAfterFirst = brepReads;
  assert.ok(readsAfterFirst > 0, 'first conversion should tessellate the B-rep');

  const { positions, normals, indices } = first.bodies[0];
  const expectedPosBytes = positions.byteLength;
  const expectedNormBytes = normals.byteLength;
  const expectedIdxBytes = indices.byteLength;
  assert.ok(expectedPosBytes > 0 && expectedNormBytes > 0 && expectedIdxBytes > 0);

  const receiver = structuredClone(first, {
    transfer: [positions.buffer, normals.buffer, indices.buffer],
  });
  assert.equal(first.bodies[0].positions.byteLength, 0, 'transferred caller positions buffer should be detached');
  assert.equal(receiver.bodies[0].positions.byteLength, expectedPosBytes);

  const next = sdk.snapshotToDisplayMeshes(transferSnapshot, 2);
  assert.ok(next);
  assert.equal(brepReads, readsAfterFirst, 'cache hit must avoid re-tessellating after transfer');
  assert.equal(next.bodies[0].positions.byteLength, expectedPosBytes);
  assert.equal(next.bodies[0].normals.byteLength, expectedNormBytes);
  assert.equal(next.bodies[0].indices.byteLength, expectedIdxBytes);
  assert.deepEqual(next.bodies[0].positions, receiver.bodies[0].positions);
  assert.deepEqual(next.bodies[0].normals, receiver.bodies[0].normals);
  assert.deepEqual(next.bodies[0].indices, receiver.bodies[0].indices);

  const receiverPrepared = viewerDisplay.prepareViewerDisplayMeshes(receiver, 0.01);
  const nextPrepared = viewerDisplay.prepareViewerDisplayMeshes(next, 0.01);
  assert.deepEqual(nextPrepared.boundsScene, receiverPrepared.boundsScene);
  assert.deepEqual(nextPrepared.bodies, receiverPrepared.bodies);

  // Different tessellation options should miss the cache and tessellate cleanly
  const finer = sdk.snapshotToDisplayMeshes(transferSnapshot, 3, { segmentsPerQuarter: 12 });
  assert.ok(finer);
  assert.ok(brepReads > readsAfterFirst, 'different segmentsPerQuarter should re-tessellate the B-rep');
  assert.ok(finer.bodies[0].positions.byteLength > expectedPosBytes);
  viewerDisplay.prepareViewerDisplayMeshes(finer, 0.01);

  // 2. Mutating returned positions/normals/indices must not pollute subsequent conversions or Viewer bounds.
  const mutateSnapshot = buildCylinder();
  const controlSnapshot = buildCylinder();
  const controlPrepared = viewerDisplay.prepareViewerDisplayMeshes(
    sdk.snapshotToDisplayMeshes(controlSnapshot, 1),
    0.01,
  );

  const mutated = sdk.snapshotToDisplayMeshes(mutateSnapshot, 1);
  assert.ok(mutated);
  const origPos0 = mutated.bodies[0].positions[0];
  const origNorm0 = mutated.bodies[0].normals[0];
  const origIdx0 = mutated.bodies[0].indices[0];
  mutated.bodies[0].positions[0] = 500;
  mutated.bodies[0].normals[0] = 99;
  mutated.bodies[0].indices[0] = 999999;

  const afterMutate = sdk.snapshotToDisplayMeshes(mutateSnapshot, 2);
  assert.ok(afterMutate);
  assert.equal(afterMutate.bodies[0].positions[0], origPos0);
  assert.equal(afterMutate.bodies[0].normals[0], origNorm0);
  assert.equal(afterMutate.bodies[0].indices[0], origIdx0);

  const afterMutatePrepared = viewerDisplay.prepareViewerDisplayMeshes(afterMutate, 0.01);
  assert.ok(Math.abs(afterMutatePrepared.boundsScene.max[0] - 0.1) < 1e-4, `expected Viewer X max ~0.1, got ${afterMutatePrepared.boundsScene.max[0]}`);
  assert.deepEqual(afterMutatePrepared.boundsScene, controlPrepared.boundsScene);
  assert.deepEqual(afterMutatePrepared.bodies, controlPrepared.bodies);
});

test('useCadDocument preserves stable EMPTY_OUTPUTS and avoids re-evaluating on inline options (#1107)', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const dsl = await loadSource(t, 'src/dsl.ts');
  const host = mount(t);

  const initialDoc = dsl.compileCadElement(
    h(dsl.Part, null, h(dsl.Box, { id: 'b', width: 10, depth: 10, height: 10 })),
  );

  const snapshots = [];
  const outputsList = [];
  function Harness({ tick, autoEvaluate }) {
    void tick;
    const res = sdk.useCadDocument(initialDoc, { autoEvaluate, evaluationOptions: { profile: false } });
    snapshots.push(res.snapshot);
    outputsList.push(res.outputs);
    return null;
  }

  await host.render(h(Harness, { tick: 0, autoEvaluate: false }));
  await host.render(h(Harness, { tick: 1, autoEvaluate: false }));
  assert.equal(outputsList[0], outputsList[1], 'EMPTY_OUTPUTS reference should stay stable when snapshot is null');

  await host.render(h(Harness, { tick: 2, autoEvaluate: true }));
  await host.render(h(Harness, { tick: 3, autoEvaluate: true }));
  assert.ok(snapshots[2] !== null);
  assert.equal(snapshots[3], snapshots[2], 'inline equivalent evaluationOptions should not trigger full re-evaluation');
});

test('renderCadDrawingSvg and <CadDrawing /> support ExtendedViewId, sixViews, and detail callouts (#2961)', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const dsl = await loadSource(t, 'src/dsl.ts');
  const cad = await loadSource(t, '../barocss-cad/src/index.ts');

  const doc = dsl.compileCadElement(
    h(dsl.Part, null, h(dsl.Box, { id: 'block', width: 40, depth: 24, height: 14 })),
  );
  const snapshot = cad.evaluateCadPart(doc);

  const backRes = sdk.renderCadDrawingSvg({ snapshot, view: 'back' });
  assert.ok(backRes && backRes.document.views.length === 1);
  assert.equal(backRes.document.views[0].id, 'back');

  const dimRes = sdk.renderCadDrawingSvg({ snapshot, view: 'dimetric' });
  assert.ok(dimRes && dimRes.document.views[0].id === 'dimetric');

  const sixRes = sdk.renderCadDrawingSvg({
    snapshot,
    sixViews: true,
    hiddenLines: true,
    details: [{ id: 'A', parentId: 'front', region: { shape: 'circle', center: [20, 7], radius: 8 }, scale: 2 }],
  });
  assert.ok(sixRes);
  assert.deepEqual(sixRes.document.views.map(v => v.id), ['front', 'back', 'top', 'bottom', 'right', 'left']);
  assert.ok(sixRes.svg.includes('data-view="back"'));
  assert.ok(sixRes.svg.includes('data-view="bottom"'));
  assert.ok(sixRes.svg.includes('data-view="left"'));
  assert.ok(sixRes.svg.includes('data-detail="A"'));
});
