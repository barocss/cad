import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { lookKey } from '@barocss/cad-model/app';
import { placePart, addPart } from '@barocss/cad-model/assembly';
import { rectanglePart, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc, evaluatePart, type BodyResult } from '@barocss/cad-model/engine';
import type { SketchPlane } from '@barocss/cad-model/sketch';
import { GpuRenderer } from '../src/viewport/gpuRenderer';
import { parseInstanceSelection } from '../src/viewport/instanceSelection';
import { findHiddenOrGhostUnderCursor } from '../src/viewport/hiddenUnderCursor';
import { lookKeyOf, renderLookOf, renderLooksOf } from '../src/viewport/instanceLook';
import { modelSketchSnaps } from '../src/viewport/modelSketchSnaps';
import { acceptedPlacedSketchSnaps } from '../src/viewport/placedSketchSnaps';
import { placedBoxSnapPoints } from '../src/viewport/placedBoxSnap';
import { raycastPlaceOnFaceViewport } from '../src/viewport/placeOnFaceSurface';
import { bodyEdgeOpacity, bodySurfaceOpacity, isBodyPickable } from '../src/viewport/viewportSceneShared';
import { ViewDisplayControls } from '../src/ui/ViewDisplayControls';
import { SelectionInspector } from '../src/ui/SelectionInspector';
import { OutlinerInstances } from '../src/ui/OutlinerInstances';
import { createValueStore } from '../src/state/valueStore';

const black = [0, 0, 0];
const cyan = [0, 1, 1];
const accent = [0.91, 0.761, 0.353];

function gpuRig() {
  const renderer = Object.create(GpuRenderer.prototype) as any;
  Object.assign(renderer, {
    theme: { selection: cyan, selectionHover: [0, 0.5, 0.5], edge: black, base: [1, 1, 1] },
    bodies: [],
    instances: [],
    settings: null,
    contactLinks: new Set(),
    hatchLines: new Map(),
    instanceTiles: new WeakMap(),
    instancePainted: new WeakMap(),
    instanceMeshes: new Map(),
    lastItems: [],
    instanceFaces: [],
    litBodies: parseInstanceSelection([]),
    viewer: { requestRender() {} },
    paint() {},
    applyClip() {},
    mapFor() { return null; },
    bindShares() { return false; },
    resolveDisplayMode(view: any) { return { effective: view.displayMode, requested: view.displayMode, supported: true }; },
  });
  return renderer;
}

function gpuBody(key = 'b1'): any {
  const geometry = { positions: new Float32Array([0, 0, 0, 10, 0, 0]) };
  return {
    result: { key, mesh: { positions: geometry.positions, faces: [], edgeLines: new Float32Array(), edgeOfSegment: new Uint32Array(), faceOfVertex: new Uint32Array() } },
    surface: { material: {}, geometry, pickable: true, pickTransparent: false, visible: true, outline: null },
    edges: { material: {}, geometry, pickable: true, visible: true },
    highlights: [],
    state: '',
  };
}

function enclosureScene() {
  // Large outer housing box (-30..30, -30..30, 0..30) and small inner block inside (-6..6, -6..6, 5..15)
  const housing = { ...rectanglePart(60, 60, 30), nodes: [{ kind: 'sketch', profile: 'rectangle', min: [-30, -30], max: [30, 30], id: 'n0' }, { kind: 'extrude', sketch: 0, height: 30, id: 'n1' }] } as StudioDoc;
  const inner = { ...rectanglePart(12, 12, 10), nodes: [{ kind: 'sketch', profile: 'rectangle', min: [-6, -6], max: [6, 6], id: 'n0' }, { kind: 'extrude', sketch: 0, from: 5, height: 10, id: 'n1' }] } as StudioDoc;
  const housingEv = evaluateDoc(housing, 1);
  const innerEv = evaluateDoc(inner, 1);
  assert.ok(housingEv.ok && innerEv.ok);
  const asm = addPart(housing, { name: 'Inner Core', doc: inner, position: [0, 0, 0] });
  return {
    asmDoc: asm.doc,
    housingBody: housingEv.bodies[0],
    innerBody: innerEv.bodies[0],
  };
}

test('Ghost pass-through disables surface/edge picking and translucency while non-ghost opacity remains pickable', () => {
  const r = gpuRig(), b0 = gpuBody('b1'), b1 = gpuBody('b2');
  r.bodies = [b0, b1];

  // Ghosted body 0 at 30% opacity; body 1 opaque
  r.setState({
    displayMode: 'shaded-with-edges',
    selectedBodies: [],
    selectedFaces: [],
    selectedEdges: [],
    hoverBody: null,
    ghostBodies: new Set([0]),
    bodyOpacities: new Map([[0, 0.3]]),
    offsets: new Map(),
  });
  assert.equal(b0.surface.pickable, false);
  assert.equal(b0.surface.pickTransparent, true);
  assert.equal(b0.surface.visible, true);
  assert.equal(b0.surface.material.opacity, 0.3);
  assert.equal(b0.edges.pickable, false);
  assert.equal(b1.surface.pickable, true);
  assert.equal(b1.surface.material.opacity, 1);

  // Per-body opacity 0.45 WITHOUT ghost stays translucent AND pickable
  r.setState({
    displayMode: 'shaded-with-edges',
    selectedBodies: [],
    selectedFaces: [],
    selectedEdges: [],
    hoverBody: null,
    ghostBodies: new Set(),
    bodyOpacities: new Map([[0, 0.45]]),
    offsets: new Map(),
  });
  assert.equal(b0.surface.pickable, true);
  assert.equal(b0.surface.pickTransparent, true);
  assert.equal(b0.surface.material.opacity, 0.45);
});

test('Ray picking (placeOnFace) and snaps pass straight through ghosted housing to inner core', () => {
  const { housingBody, innerBody } = enclosureScene();
  const hiddenKeys = new Set<string>();
  // When housing is opaque (not in hiddenKeys), ray from z=100 down at (0,0) hits housing top z=30
  const hitOpaque = raycastPlaceOnFaceViewport({
    rayOrigin: [0, 0, 100],
    rayDir: [0, 0, -1],
    sourceBodies: [housingBody],
    instances: [{ id: 'p1', bodies: [innerBody] }],
    hiddenBodyKeys: hiddenKeys,
    skipBodyKeys: new Set(),
    skipInstanceIds: new Set(),
  });
  assert.ok(hitOpaque);
  assert.equal(hitOpaque.instanceId, undefined);
  assert.ok(Math.abs(hitOpaque.point[2] - 30) < 1e-4);

  // When housing is ghosted (excluded from pickable candidates), ray passes through housing cover to inner core top z=15
  const hitPassThrough = raycastPlaceOnFaceViewport({
    rayOrigin: [0, 0, 100],
    rayDir: [0, 0, -1],
    sourceBodies: [housingBody],
    instances: [{ id: 'p1', bodies: [innerBody] }],
    hiddenBodyKeys: new Set([housingBody.key]),
    skipBodyKeys: new Set(),
    skipInstanceIds: new Set(),
  });
  assert.ok(hitPassThrough);
  assert.equal(hitPassThrough.instanceId, 'p1');
  assert.ok(Math.abs(hitPassThrough.point[2] - 15) < 1e-4);

  // Instance ghost look also passes through when another part is behind it
  const hitGhostInstance = raycastPlaceOnFaceViewport({
    rayOrigin: [0, 0, 100],
    rayDir: [0, 0, -1],
    sourceBodies: [],
    instances: [
      { id: 'cover', bodies: [housingBody], looks: new Map([[housingBody.key, { ghost: true, opacity: 0.3 }]]) },
      { id: 'core', bodies: [innerBody] },
    ],
    hiddenBodyKeys: new Set(),
    skipBodyKeys: new Set(),
    skipInstanceIds: new Set(),
  });
  assert.equal(hitGhostInstance?.instanceId, 'core');

  // Snaps exclude ghosted base bodies & ghosted placed instances
  const plane: SketchPlane = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  const allSnaps = modelSketchSnaps(null, [housingBody, innerBody], undefined, plane);
  assert.ok(allSnaps.points.length > 0);
  const ghostedSnaps = modelSketchSnaps(null, [housingBody, innerBody], new Set([0, 1]), plane);
  assert.equal(ghostedSnaps.points.length, 0);

  const instDoc = rectanglePart(20, 20, 10);
  const instEv = evaluatePart(instDoc, 1);
  assert.ok(instEv.ok);
  const opaqueInst = { id: 'p1', name: 'Housing', doc: instDoc, position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number] };
  assert.ok(placedBoxSnapPoints(opaqueInst, instEv.bodies[0], plane).length > 0);
  const inst = { ...opaqueInst, ghost: true, opacity: 0.3 };
  assert.deepEqual(placedBoxSnapPoints(inst, instEv.bodies[0], plane), []);
  const key = lookKey(instDoc.nodes, instEv.bodies[0]);
  const look = renderLooksOf([{}], instEv.bodies, { ghost: inst.ghost, opacity: inst.opacity })!;
  assert.equal(look.get(key)?.ghost, true);
  assert.equal(look.get(key)?.opacity, 0.3);
  assert.equal(
    acceptedPlacedSketchSnaps(
      { ...instDoc, instances: [inst] },
      new Map([['p1', { inst, sourceKey: 'k', bodies: instEv.bodies }]]),
      new Map([['p1', { ok: true, key: 'k', base: instDoc }]]),
      [{ id: 'p1', bodies: instEv.bodies, looks: look }],
    ).length,
    0,
  );
  assert.notEqual(
    lookKeyOf(renderLookOf({ ghost: true, opacity: 0.3 }) ?? undefined),
    lookKeyOf(renderLookOf({ ghost: false, opacity: 1 }) ?? undefined),
  );
});

test('Isolate supports Hide, Ghost, and Wireframe context modes for base bodies and instances', () => {
  const r = gpuRig(), isolatedBody = gpuBody('b1'), contextBody = gpuBody('b2');
  r.bodies = [isolatedBody, contextBody];
  const instFocused: any = {
    id: 'focus',
    surfaces: [{ material: {}, geometry: {}, pickable: true, visible: true, outline: null }],
    sharing: [false],
    edges: [{ material: {}, visible: true, pickable: true }],
    edgeBody: [0],
    looks: [undefined],
    threads: null,
  };
  const instContext: any = {
    id: 'ctx',
    surfaces: [{ material: {}, geometry: {}, pickable: true, visible: true, outline: null }],
    sharing: [false],
    edges: [{ material: {}, visible: true, pickable: true }],
    edgeBody: [0],
    looks: [undefined],
    threads: null,
  };
  r.instances = [instFocused, instContext];

  // Ghost context isolating base body 0 + instance 'focus'
  r.setState({
    displayMode: 'shaded-with-edges',
    selectedBodies: [],
    selectedFaces: [],
    selectedEdges: [],
    hoverBody: null,
    ghostBodies: new Set(),
    isolatedBodies: new Set([0]),
    isolatedInstances: ['focus'],
    isolationContextMode: 'ghost',
    offsets: new Map(),
  });
  assert.equal(isolatedBody.surface.visible, true);
  assert.equal(isolatedBody.surface.pickable, true);
  assert.equal(contextBody.surface.visible, true);
  assert.equal(contextBody.surface.pickable, false);
  assert.equal(contextBody.surface.material.opacity, bodySurfaceOpacity(1, 'shaded-with-edges', false, true));
  assert.equal(instFocused.surfaces[0].visible, true);
  assert.equal(instFocused.surfaces[0].pickable, true);
  assert.equal(instContext.surfaces[0].pickable, false);
  assert.equal(instContext.surfaces[0].material.opacity, 0.15);

  // Wireframe context: context hides surfaces, keeps crisp wireframe edges visible & unpickable
  r.setState({
    displayMode: 'shaded-with-edges',
    selectedBodies: [],
    selectedFaces: [],
    selectedEdges: [],
    hoverBody: null,
    ghostBodies: new Set(),
    isolatedBodies: new Set([0]),
    isolatedInstances: ['focus'],
    isolationContextMode: 'wireframe',
    offsets: new Map(),
  });
  assert.equal(isolatedBody.surface.visible, true);
  assert.equal(contextBody.surface.visible, false);
  assert.equal(contextBody.edges.visible, true);
  assert.equal(contextBody.edges.pickable, false);
  assert.equal(contextBody.edges.material.opacity, bodyEdgeOpacity(false, true, 'wireframe'));
  assert.equal(instContext.surfaces[0].visible, false);
  assert.equal(instContext.edges[0].visible, true);
  assert.equal(instContext.edges[0].pickable, false);

  // Hide context: context hides surfaces and edges completely
  r.setState({
    displayMode: 'shaded-with-edges',
    selectedBodies: [],
    selectedFaces: [],
    selectedEdges: [],
    hoverBody: null,
    ghostBodies: new Set(),
    isolatedBodies: new Set([0]),
    isolatedInstances: ['focus'],
    isolationContextMode: 'hide',
    offsets: new Map(),
  });
  assert.equal(isolatedBody.surface.visible, true);
  assert.equal(contextBody.surface.visible, false);
  assert.equal(contextBody.edges.visible, false);
  assert.equal(instContext.surfaces[0].visible, false);
  assert.equal(instContext.edges[0].visible, false);
  assert.equal(isBodyPickable({
    displayMode: 'shaded-with-edges',
    hoverFace: null, hoverEdge: null, selectedFaces: [], selectedEdges: [], selectedBodies: [],
    offsets: new Map(), ghostBodies: new Set(), isolatedBodies: new Set([0]),
  }, 0), true);
  assert.equal(isBodyPickable({
    displayMode: 'shaded-with-edges',
    hoverFace: null, hoverEdge: null, selectedFaces: [], selectedEdges: [], selectedBodies: [],
    offsets: new Map(), ghostBodies: new Set(), isolatedBodies: new Set([0]),
  }, 1), false);
});

test('Show Hidden / Ghost Body Under Cursor raycast and peek preview work for bodies and instances', () => {
  const { housingBody, innerBody } = enclosureScene();
  const hitHiddenBody = findHiddenOrGhostUnderCursor({
    rayOrigin: [0, 0, 100],
    rayDir: [0, 0, -1],
    bodies: [housingBody],
    hiddenBodies: new Set([0]),
  });
  assert.equal(hitHiddenBody?.kind, 'body');
  assert.equal(hitHiddenBody?.bodyIndex, 0);
  assert.equal(hitHiddenBody?.state, 'hidden');

  const hitGhostInstance = findHiddenOrGhostUnderCursor({
    rayOrigin: [0, 0, 100],
    rayDir: [0, 0, -1],
    bodies: [],
    instances: [{ id: 'p1', name: 'Inner Core', bodies: [innerBody], ghost: true }],
  });
  assert.equal(hitGhostInstance?.kind, 'instance-body');
  if (hitGhostInstance?.kind === 'instance-body') {
    assert.equal(hitGhostInstance.instanceId, 'p1');
    assert.equal(hitGhostInstance.state, 'ghost');
  }

  const miss = findHiddenOrGhostUnderCursor({
    rayOrigin: [200, 200, 100],
    rayDir: [0, 0, -1],
    bodies: [housingBody],
    hiddenBodies: new Set([0]),
  });
  assert.equal(miss, null);

  // Peek highlight renders hidden body translucent with accent edges temporarily
  const r = gpuRig(), b = gpuBody('b1');
  r.bodies = [b];
  r.setState({
    displayMode: 'shaded-with-edges',
    selectedBodies: [],
    selectedFaces: [],
    selectedEdges: [],
    hoverBody: null,
    ghostBodies: new Set(),
    hiddenBodies: new Set([0]),
    peekTarget: { kind: 'body', bodyIndex: 0, bodyKey: 'b1', state: 'hidden' },
    offsets: new Map(),
  });
  assert.equal(b.surface.visible, true);
  assert.equal(b.edges.visible, true);
  assert.deepEqual(b.surface.outline, accent);

  // World-placed instance bodies carrying InstanceItem.placement must not apply placement a second time
  const translated = {
    ...innerBody,
    mesh: {
      ...innerBody.mesh,
      positions: Float32Array.from(innerBody.mesh.positions, (v, i) => (i % 3 === 0 ? v + 30 : v)),
      bounds: {
        min: [innerBody.mesh.bounds.min[0] + 30, innerBody.mesh.bounds.min[1], innerBody.mesh.bounds.min[2]] as [number, number, number],
        max: [innerBody.mesh.bounds.max[0] + 30, innerBody.mesh.bounds.max[1], innerBody.mesh.bounds.max[2]] as [number, number, number],
      },
    },
  };
  const hitTranslated = findHiddenOrGhostUnderCursor({
    rayOrigin: [30, 0, 100],
    rayDir: [0, 0, -1],
    bodies: [],
    instances: [{
      id: 'p2',
      name: 'Moved Ghost',
      bodies: [translated],
      placement: new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 30, 0, 0, 1]),
      looks: new Map([[translated.key, { ghost: true }]]),
    } as never],
  });
  assert.equal(hitTranslated?.kind, 'instance-body');
  if (hitTranslated?.kind === 'instance-body') {
    assert.equal(hitTranslated.instanceId, 'p2');
    assert.equal(hitTranslated.state, 'ghost');
  }
});

test('UI controls render Ghost toggle, 10-100% opacity slider, Isolate context selector, and Peek toggle', () => {
  const doc = rectanglePart(40, 30, 20);
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);
  const body = ev.bodies[0];
  const ghostedDoc: StudioDoc = { ...doc, bodies: { [lookKey(doc.nodes, body)]: { ghost: true, opacity: 0.3 } } };

  const inspHtml = renderToStaticMarkup(createElement(SelectionInspector, {
    model: { doc: ghostedDoc, evaluated: ghostedDoc, bodies: ev.bodies, fresh: true, busy: false, massReady: true },
    selection: { faces: [], edges: [], bodies: [0] },
    materialSettings: { material: 'al6061', setMaterial: () => {} },
    display: { showBox: false, setShowBox: () => {}, inertiaAt: 'centre', setInertiaAt: () => {} },
    changes: { commit: () => true, setSelection: () => {}, edgesToCurves: () => {}, loadBendTable: async () => {}, setFlatView: () => {}, setCutListView: () => {}, separate: () => {} },
    children: null,
  }));
  assert.match(inspHtml, /aria-label="Ghost pass-through"/);
  assert.match(inspHtml, /aria-label="Body opacity"/);
  assert.match(inspHtml, /30%/);

  const dispHtml = renderToStaticMarkup(createElement(ViewDisplayControls, {
    doc,
    viewport: { current: null },
    cornerRight: { current: null },
    display: {
      displayOpen: true,
      setDisplayOpen: () => {},
      displayMode: 'shaded-with-edges',
      setDisplayMode: () => {},
      effectiveDisplayMode: 'shaded-with-edges',
      clearDisplayModeFailure: () => {},
      isolatedInstances: undefined,
      setIsolatedInstances: () => {},
      isolationSelection: undefined,
      isolatedBodyKeys: ['b1'],
      setIsolatedBodyKeys: () => {},
      isolationBodySelection: ['b1'],
      isolationContextMode: 'wireframe',
      setIsolationContextMode: () => {},
      peekHiddenActive: true,
      onTogglePeekHidden: () => {},
    },
    view: { ortho: false, sketching: false, ao: true, setAo: () => {}, theme: 'dark', setTheme: () => {}, rendering: false, printing: false, viewBackend: 'webgpu' },
    section: { section: null, documentSession: 0, setSection: () => {}, sectionHatchOn: false, setSectionHatchOn: () => {}, sectionBox: { min: [0, 0, 0], max: [10, 10, 10] }, sectionFacePick: null, setSectionFacePick: () => {}, sketchSection: () => {}, cameraEye: () => null },
    analysis: { analysis: null, setAnalysis: () => {}, mapKind: null, setMapKind: () => {}, mapLegend: null, mapScope: 'Body mesh', mapHover: null, setMapHover: () => {}, mouldResult: null, mouldSpread: 0, setMouldSpread: () => {} },
    picking: { pickFilter: 'all', cyclePickFilter: () => {}, snapStep: 1, cycleSnapStep: () => {}, setSelection: () => {} },
    explodeStore: createValueStore(0),
  }));
  assert.match(dispHtml, /aria-label="Isolate context"/);
  assert.match(dispHtml, /Context: Wireframe/);
  assert.match(dispHtml, /aria-label="Peek hidden under cursor"/);

  const instOutHtml = renderToStaticMarkup(createElement(OutlinerInstances, {
    instances: [{ id: 'p1', name: 'Cover', doc, position: [0, 0, 0], rotation: [0, 0, 0], ghost: true, opacity: 0.3 }],
    open: new Set<string>(),
    onToggle: () => {},
    selection: [],
    edit: null,
    locked: false,
    onPick: () => {},
    onEdit: () => {},
    onToggleHidden: () => {},
    onToggleGhost: () => {},
    iconFor: () => 'widgets',
  }));
  assert.match(instOutHtml, /Disable ghost on Cover/);
  assert.match(instOutHtml, /30%/);
});
