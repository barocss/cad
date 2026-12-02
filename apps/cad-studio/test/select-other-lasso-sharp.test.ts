import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { commandById, commands, type Ctx } from '@barocss/cad-model/app/commands';
import { DEFAULT_SHARP_EDGE_ANGLE_DEG } from '@barocss/cad-model/app';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, type BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { Vec3 } from '@barocss/cad-model/engine/mesh';
import { launchStudioCommand } from '../src/app/studioCommandLaunch';
import { emptySel } from '../src/app/studioConstants';
import { SelectMenu } from '../src/ui/SelectMenu';
import { SelectOtherMenu } from '../src/ui/SelectOtherMenu';
import { commandIconName } from '../src/ui/commandIcons';
import { CAD_ICONS } from '../src/ui/cadIcons';
import {
  applyLassoSelectionUpdate,
  enclosedSelectedSubEntities,
  findLassoEnclosedEntities,
  pointInPolygon,
} from '../src/viewport/lassoSelection';
import {
  collectSelectOtherCandidates,
  projectSelectOtherPreview,
} from '../src/viewport/selectOther';

function makeBoxDoc(boxes: Array<{ x: number; y: number; z: number; w: number; d: number; h: number }>): StudioDoc {
  const blank: Ctx = { doc: emptyDoc(), bodies: [], selection: emptySel };
  const boxCmd = commandById('box')!;
  let doc = emptyDoc();
  for (const b of boxes) {
    const ctx: Ctx = { ...blank, doc };
    doc = boxCmd.build!(ctx, { ...boxCmd.defaults!(ctx), ...b });
  }
  return doc;
}

function bodiesOf(doc: StudioDoc): BodyResult[] {
  const r = evaluateDoc(doc, 1);
  assert.ok(r.ok, r.ok ? '' : r.error.title);
  return r.bodies;
}

function orthoProject(p: Vec3): readonly [number, number, number] {
  // Simple +Z ortho view centered around (0, 0) where screen X = 200 + p.x*5, screen Y = 200 - p.y*5
  return [200 + p[0] * 5, 200 - p[1] * 5, (50 - p[2]) / 100];
}

test('Select Other collects depth-ordered visible, occluded, and hidden faces/edges/vertices under cursor ray', () => {
  const doc = makeBoxDoc([
    { x: 0, y: 0, z: 10, w: 10, d: 10, h: 10 },  // Front visible body (z = 10..20)
    { x: 0, y: 0, z: -10, w: 10, d: 10, h: 10 }, // Occluded visible body behind (z = -10..0)
    { x: 0, y: 0, z: -25, w: 10, d: 10, h: 10 }, // Hidden body furthest behind (z = -25..-15)
  ]);
  const bodies = bodiesOf(doc);
  assert.equal(bodies.length, 3);
  const hiddenBodies = new Set([2]);

  // Ray through center (5, 5, 50) straight down -Z
  const candidates = collectSelectOtherCandidates({
    rayOrigin: [5, 5, 50],
    rayDir: [0, 0, -1],
    cursorX: 225,
    cursorY: 175,
    width: 400,
    height: 400,
    project: orthoProject,
    bodies,
    pickFilter: 'all',
    hiddenBodies,
    bodyNames: ['Front Box', 'Rear Box', 'Secret Box'],
  });

  const faceHits = candidates.filter(c => c.kind === 'face');
  assert.equal(faceHits.length, 6, 'expected 2 faces per stacked box');
  // Strictly ascending ray depth: 30 (z=20), 40 (z=10), 50 (z=0), 60 (z=-10), 65 (z=-15), 75 (z=-25)
  for (let i = 1; i < faceHits.length; i++) {
    assert.ok(faceHits[i].depth >= faceHits[i - 1].depth);
  }
  assert.equal(faceHits[0].bodyIndex, 0);
  assert.equal(faceHits[0].occluded, false);
  assert.equal(faceHits[0].hidden, false);

  assert.equal(faceHits[1].bodyIndex, 0);
  assert.equal(faceHits[1].occluded, true, 'rear face of front box is occluded');

  assert.equal(faceHits[2].bodyIndex, 1);
  assert.equal(faceHits[2].occluded, true, 'rear box front face is occluded by front box');

  assert.equal(faceHits[4].bodyIndex, 2);
  assert.equal(faceHits[4].hidden, true, 'hidden body hit preserves hidden flag');
  assert.match(faceHits[4].label, /Secret Box/);

  // Ray near shared vertical corner edge x=0, y=0 picks vertex & edge ahead of faces at coincident depth
  const cornerHits = collectSelectOtherCandidates({
    rayOrigin: [0.2, 0.2, 50],
    rayDir: [0, 0, -1],
    cursorX: orthoProject([0.2, 0.2, 20])[0],
    cursorY: orthoProject([0.2, 0.2, 20])[1],
    width: 400,
    height: 400,
    project: orthoProject,
    bodies,
    pickFilter: 'all',
    hiddenBodies,
  });
  assert.ok(cornerHits.some(c => c.kind === 'vertex'), 'vertex candidate detected near corner');
  assert.ok(cornerHits.some(c => c.kind === 'edge'), 'edge candidates detected near corner');
  assert.equal(cornerHits[0].kind, 'vertex', 'coincident nearest vertex ranks ahead of coplanar face');

  // Filter modes & preview geometry
  const bodyOnly = collectSelectOtherCandidates({
    rayOrigin: [5, 5, 50],
    rayDir: [0, 0, -1],
    cursorX: 225,
    cursorY: 175,
    width: 400,
    height: 400,
    project: orthoProject,
    bodies,
    pickFilter: 'body',
    hiddenBodies,
  });
  assert.deepEqual(bodyOnly.map(c => c.bodyIndex), [0, 1, 2]);
  assert.ok(bodyOnly.every(c => c.kind === 'body'));

  const occludedPreview = projectSelectOtherPreview({
    candidate: faceHits[2],
    bodies,
    project: orthoProject,
  });
  assert.ok(occludedPreview?.kind === 'face' && occludedPreview.edges.length >= 4 && !!occludedPreview.trianglePaths);
});

test('Select Other supports bodyOffsets and placed assembly instances', () => {
  const doc = makeBoxDoc([{ x: 0, y: 0, z: 0, w: 10, d: 10, h: 10 }]);
  const bodies = bodiesOf(doc);
  const offsetMap = new Map<number, Vec3>([[0, [50, 0, 0]]]);
  const hits = collectSelectOtherCandidates({
    rayOrigin: [55, 5, 40],
    rayDir: [0, 0, -1],
    cursorX: orthoProject([55, 5, 10])[0],
    cursorY: orthoProject([55, 5, 10])[1],
    width: 800,
    height: 800,
    project: orthoProject,
    bodies,
    bodyOffsets: offsetMap,
    instances: [{ id: 'inst-1', name: 'Bracket', hidden: true, bodies }],
  });
  assert.ok(hits.some(h => h.kind === 'face' && h.bodyIndex === 0));
});

test('Freehand Lasso encloses bodies, faces, and edges with concave loop precision + Shift-add / Alt-remove parity', () => {
  // Concave polygon wrapping around Body 0 at x=[0..10], y=[0..10] while carving out notch excluding Body 1 at x=[12..22], y=[0..10].
  const doc = makeBoxDoc([
    { x: 0, y: 0, z: 0, w: 10, d: 10, h: 10 },
    { x: 12, y: 0, z: 0, w: 10, d: 10, h: 10 },
    { x: 0, y: 20, z: 0, w: 10, d: 10, h: 10 },
  ]);
  const bodies = bodiesOf(doc);
  // Screen mapping: Body 0 spans x=[200..250], y=[150..200]; Body 1 spans x=[260..310], y=[150..200]; Body 2 spans x=[200..250], y=[50..100]
  const cShapedPolygon: [number, number][] = [
    [190, 140],
    [320, 140],
    [320, 145],
    [255, 145],
    [255, 205],
    [320, 205],
    [320, 215],
    [190, 215],
  ];
  assert.equal(pointInPolygon(225, 175, cShapedPolygon), true, 'point inside main arm');
  assert.equal(pointInPolygon(280, 175, cShapedPolygon), false, 'notch excludes Body 1');

  const hitBodies = findLassoEnclosedEntities({
    polygon: cShapedPolygon,
    bodies,
    pickFilter: 'all',
    project: orthoProject,
  });
  assert.deepEqual(hitBodies.bodies, [0]);

  // Face filter enclosing Body 2 (all 6 faces projected inside in pure top view if box includes it)
  const body2Loop: [number, number][] = [[195, 45], [255, 45], [255, 105], [195, 105]];
  const hitFaces = findLassoEnclosedEntities({
    polygon: body2Loop,
    bodies,
    pickFilter: 'face',
    project: orthoProject,
  });
  assert.equal(hitFaces.faces.length, 6);
  assert.ok(hitFaces.faces.every(f => f.body === 2));

  // Shift-add parity: add Body 2 to existing Body 0
  const hitBody2 = findLassoEnclosedEntities({
    polygon: body2Loop,
    bodies,
    pickFilter: 'all',
    project: orthoProject,
  });
  assert.deepEqual(hitBody2.bodies, [2]);
  const added = applyLassoSelectionUpdate({ faces: [], edges: [], bodies: [0] }, [], hitBody2, 'all', 'add');
  assert.deepEqual(added.selection.bodies, [0, 2]);

  // Alt-remove parity: remove Body 0 while keeping Body 2
  const removed = applyLassoSelectionUpdate(added.selection, [], hitBodies, 'all', 'remove');
  assert.deepEqual(removed.selection.bodies, [2]);

  // Alt-remove edges while pickFilter === 'all' using enclosedSelectedSubEntities
  const topEdgesOfBody0 = bodies[0].mesh.edges.map((_, idx) => ({ body: 0, edge: idx }));
  const selAllEdges = { faces: [], edges: topEdgesOfBody0, bodies: [] };
  const sub = enclosedSelectedSubEntities({
    polygon: cShapedPolygon,
    selection: selAllEdges,
    bodies,
    project: orthoProject,
  });
  const afterEdgeDrop = applyLassoSelectionUpdate(
    selAllEdges,
    [],
    { bodies: [0], faces: [], edges: [], instances: [] },
    'all',
    'remove',
    sub,
  );
  assert.deepEqual(afterEdgeDrop.selection.edges, []);
});

test('Studio Select menu, Select Other menu, and Select Sharp Edges command launch render and dispatch cleanly', () => {
  // Icon & command registry integrity for Select Sharp Edges
  const sharpCmd = commandById('select-sharp-edges')!;
  assert.ok(sharpCmd);
  const resolvedIcon = commandIconName(sharpCmd.id, sharpCmd.icon);
  assert.equal(resolvedIcon, 'cad-sharp-edges');
  assert.ok(Object.hasOwn(CAD_ICONS, resolvedIcon));

  const doc = makeBoxDoc([{ x: 0, y: 0, z: 0, w: 12, d: 12, h: 12 }]);
  const bodies = bodiesOf(doc);
  const ctx: Ctx = { doc, bodies, selection: emptySel };

  // launchStudioCommand routes thresholdDeg via view.sharpEdgeAngle or explicit initial.thresholdDeg
  let capturedSelection = emptySel;
  const launched30 = launchStudioCommand(sharpCmd, undefined, {
    model: { doc, evaluated: doc, ctx, selection: emptySel, bodies, fresh: true, busy: false, unavailable: false, nativeVertexReady: false, hasPlacedSelection: false },
    owner: { begin: () => 1, canChangeDocument: () => true, cutIntent: () => null, canUseEarlierCut: () => true, canStartLinkedInset: () => true },
    view: { closePalette: () => {}, closeWorkspaceDrafts: () => {}, notice: () => {}, clearInputNotice: () => {}, sharpEdgeAngle: DEFAULT_SHARP_EDGE_ANGLE_DEG },
    entry: {
      derived: () => { throw new Error('unused'); },
      switchHeldCage: () => false,
      sketch: () => {}, sketch3D: () => {}, steps: () => {}, cut: () => {}, interference: () => {}, cage: () => {},
      measureReady: () => false, measure: () => {}, immediate: () => {},
      feature: () => { throw new Error('unused'); },
      select: sel => { capturedSelection = sel; },
      activate: () => {},
    },
  });
  assert.equal(launched30, true);
  assert.equal(capturedSelection.edges.length, 12);

  // SelectMenu SSR markup contains Box/Lasso mode, Pick filters, threshold input, and Select Sharp Edges
  const selectMenuHtml = renderToStaticMarkup(createElement(SelectMenu, {
    open: true,
    onClose: () => {},
    dragSelectMode: 'lasso',
    onChangeDragSelectMode: () => {},
    pickFilter: 'all',
    onChangePickFilter: () => {},
    sharpEdgeAngle: 30,
    onChangeSharpEdgeAngle: () => {},
    onSelectSharpEdges: () => {},
    sharpEdgesAvailable: true,
    selectionCommands: commands.filter(c => ['select-edge-loop', 'select-boundary-edges', 'invert-selection'].includes(c.id)),
    ctx,
    onRunSelectCommand: () => {},
    hasSelection: true,
    onClearSelection: () => {},
  }));
  assert.match(selectMenuHtml, /Freehand Lasso/);
  assert.match(selectMenuHtml, /Sharp edge dihedral angle threshold/);
  assert.match(selectMenuHtml, /Select Sharp Edges/);
  assert.match(selectMenuHtml, /Invert Selection/);

  // SelectOtherMenu SSR markup displays depth entries with occluded & hidden badges
  const selectOtherHtml = renderToStaticMarkup(createElement(SelectOtherMenu, {
    menu: {
      at: { x: 100, y: 120 },
      additive: false,
      candidates: [
        { id: 'f0', kind: 'face', depth: 20, label: 'Top face · Plate', detail: 'Face 6 · 20.0 mm', hidden: false, ghost: false, occluded: false, bodyIndex: 0, faceIndex: 5, worldPoint: [0, 0, 10] },
        { id: 'f1', kind: 'face', depth: 30, label: 'Bottom face · Plate', detail: 'Face 5 · occluded · 30.0 mm', hidden: false, ghost: false, occluded: true, bodyIndex: 0, faceIndex: 4, worldPoint: [0, 0, 0] },
        { id: 'f2', kind: 'face', depth: 45, label: 'Core face · Insert', detail: 'Face 1 · hidden · 45.0 mm', hidden: true, ghost: false, occluded: false, bodyIndex: 1, faceIndex: 0, worldPoint: [0, 0, -15] },
      ],
    },
    onPick: () => {},
    onHover: () => {},
    onClose: () => {},
  }));
  assert.match(selectOtherHtml, /Select Other/);
  assert.match(selectOtherHtml, /occluded/);
  assert.match(selectOtherHtml, /hidden/);
});
