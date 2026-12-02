import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveFaceSourceFeature, type Selection } from '@barocss/cad-model/app';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc, type BodyResult } from '@barocss/cad-model/engine';
import { profileOf, slotSegments, type Polygon } from '@barocss/cad-model/sketch';
import {
  applyModelSketchDimensionEdit,
  extractModelSketchDimensions,
  parseModelDimensionInput,
} from '../src/viewport/modelSketchDimensions';
import { printSelection, printViewportProps } from '../src/viewport/usePrintViewport';
import { sceneSelection } from '../src/viewport/sceneSelection';
import type { ViewportProps } from '../src/viewport/Viewport';

function evalBodies(doc: StudioDoc): BodyResult[] {
  const res = evaluateDoc(doc, 1);
  assert.equal(res.ok, true, res.ok ? '' : JSON.stringify(res.error));
  return res.bodies;
}

const emptySel: Selection = { faces: [], edges: [], bodies: [] };

test('parseModelDimensionInput: parses numbers, expressions, units, and rejects invalid inputs', () => {
  assert.deepEqual(parseModelDimensionInput('80', 'linear', {}), { ok: true, value: 80 });
  assert.deepEqual(parseModelDimensionInput('W * 2', 'linear', { W: 35 }), { ok: true, value: 70, expr: 'W * 2' });
  assert.deepEqual(parseModelDimensionInput('= H + 15 ', 'linear', { H: 25 }), { ok: true, value: 40, expr: 'H + 15' });
  assert.deepEqual(parseModelDimensionInput('2.5 cm', 'linear', {}), { ok: true, value: 25 });
  assert.deepEqual(parseModelDimensionInput('2 in', 'linear', {}), { ok: true, value: 50.8 });
  assert.deepEqual(parseModelDimensionInput('2"', 'linear', {}), { ok: true, value: 50.8 });
  assert.deepEqual(parseModelDimensionInput('0.04 m', 'linear', {}), { ok: true, value: 40 });
  assert.deepEqual(parseModelDimensionInput('45 deg', 'angle', {}), { ok: true, value: 45 });
  assert.deepEqual(parseModelDimensionInput('90°', 'angle', {}), { ok: true, value: 90 });
  const rad = parseModelDimensionInput('(pi / 2) rad', 'angle', {});
  assert.equal(rad.ok, true);
  if (rad.ok) assert.ok(Math.abs(rad.value - 90) < 1e-6);

  assert.equal(parseModelDimensionInput('', 'linear', {}).ok, false);
  assert.equal(parseModelDimensionInput('0', 'linear', {}).ok, false);
  assert.equal(parseModelDimensionInput('-10', 'linear', {}).ok, false);
  assert.deepEqual(parseModelDimensionInput('-10', 'linear', {}, true), { ok: true, value: -10 });
  assert.equal(parseModelDimensionInput('MISSING * 2', 'linear', { W: 10 }).ok, false);
});

test('extractModelSketchDimensions: surfaces rectangle, circle, slot, and outline driving dims in 3D view', () => {
  // Rectangle + extrude with `from` offset
  let rectDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-30, -20], max: [30, 20] });
  rectDoc = withNode(rectDoc, { kind: 'extrude', sketch: 0, height: 15, from: 5 });
  const rectBodies = evalBodies(rectDoc);

  // Via editNode = 1 (extrude), single clicked face, single selected body, or sketch selection
  const cases: Array<[Selection, number | null]> = [
    [emptySel, 1],
    [{ faces: [], edges: [], bodies: [], sketches: [0] }, null],
    [{ faces: [{ body: 0, face: 0 }], edges: [], bodies: [] }, null],
    [{ faces: [], edges: [], bodies: [0] }, null],
  ];
  for (const [sel, editNode] of cases) {
    const dims = extractModelSketchDimensions(rectDoc, rectBodies, sel, editNode);
    assert.equal(dims.length, 2);
    assert.deepEqual(dims.map(d => [d.key, d.text]), [['rect:width', '60'], ['rect:depth', '40']]);
    assert.ok(dims.every(d => Math.abs(d.anchor[2] - 5) < 1e-6));
  }

  // Circle + extrude
  let circleDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 });
  circleDoc = withNode(circleDoc, { kind: 'extrude', sketch: 0, height: 10 });
  const circleDims = extractModelSketchDimensions(circleDoc, evalBodies(circleDoc), emptySel, 1);
  assert.equal(circleDims.length, 1);
  assert.equal(circleDims[0].key, 'circle:dia');
  assert.equal(circleDims[0].text, 'Ø 30');
  assert.equal(circleDims[0].editText, '30');

  // Slot + extrude
  let slotDoc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'loop',
    segments: slotSegments([-15, 0], [15, 0], 6),
    slot: { a: [-15, 0], b: [15, 0], r: 6 },
  });
  slotDoc = withNode(slotDoc, { kind: 'extrude', sketch: 0, height: 8 });
  const slotDims = extractModelSketchDimensions(slotDoc, evalBodies(slotDoc), emptySel, 1);
  assert.deepEqual(slotDims.map(d => [d.key, d.text]), [['slot:length', '30'], ['slot:width', '12']]);

  // Constrained loop outline (closed quad with driving bottom edge length)
  const poly: Polygon = {
    kind: 'polygon',
    closed: true,
    points: [[0, 0], [50, 0], [45, 25], [0, 25]],
    hv: { h: [0, 2], v: [3] },
    lengths: { 0: 50 },
  };
  const rectOutline = profileOf([poly]);
  assert.equal('error' in rectOutline, false, 'error' in rectOutline ? rectOutline.error : '');
  if (!('error' in rectOutline)) {
    let loopDoc = withNode(emptyDoc(), rectOutline.node);
    loopDoc = withNode(loopDoc, { kind: 'extrude', sketch: 0, height: 12 });
    const loopDims = extractModelSketchDimensions(loopDoc, evalBodies(loopDoc), emptySel, 1);
    const lenDim = loopDims.find(d => d.key.startsWith('outline:len') && d.value === 50);
    assert.ok(lenDim, `expected len50 dim in ${JSON.stringify(loopDims.map(d => [d.key, d.value]))}`);

    // Editing constrained outline dimension commits & updates the 3D solid cleanly
    const updatedOutline = applyModelSketchDimensionEdit({
      doc: loopDoc,
      bodies: evalBodies(loopDoc),
      sketchIndex: 0,
      dimKey: lenDim.key,
      rawInput: '75',
    });
    assert.equal(updatedOutline.ok, true, updatedOutline.ok ? '' : updatedOutline.error);
    if (updatedOutline.ok) {
      const bounds = evalBodies(updatedOutline.doc)[0].mesh.bounds;
      assert.equal(Math.round(bounds.max[0] - bounds.min[0]), 75);
    }
    // Constrained outline with circle (tests outline circles[].c + cdia extraction)
    const holedPoly: Polygon = {
      kind: 'polygon',
      closed: true,
      points: [[-25, -15], [25, -15], [25, 15], [-25, 15]],
      hv: { h: [0, 2], v: [1, 3] },
      circles: [{ c: [0, 0], r: 5 }],
    };
    const holedProf = profileOf([holedPoly]);
    assert.equal('error' in holedProf, false);
    if (!('error' in holedProf)) {
      let holedDoc = withNode(emptyDoc(), holedProf.node);
      holedDoc = withNode(holedDoc, { kind: 'extrude', sketch: 0, height: 10 });
      const holedDims = extractModelSketchDimensions(holedDoc, evalBodies(holedDoc), emptySel, 1);
      const cdia = holedDims.find(d => d.key === 'outline:cdia0');
      assert.ok(cdia && cdia.value === 10 && cdia.text === 'Ø 10');
    }
  }
});

test('applyModelSketchDimensionEdit: commits value/expression/units cleanly, preserves undo snapshot, and refuses bad edits', () => {
  const base: StudioDoc = {
    ...withNode(
      withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-30, -20], max: [30, 20] }),
      { kind: 'extrude', sketch: 0, height: 15 },
    ),
    parameters: { W: 45 },
  };
  const baseBodies = evalBodies(base);
  const beforeSpanX = baseBodies[0].mesh.bounds.max[0] - baseBodies[0].mesh.bounds.min[0];
  assert.equal(Math.round(beforeSpanX), 60);

  // 1. Numeric edit updates solid bounds and leaves original doc untouched (single undo snapshot ready)
  const editedNum = applyModelSketchDimensionEdit({
    doc: base,
    bodies: baseBodies,
    sketchIndex: 0,
    dimKey: 'rect:width',
    rawInput: '84',
  });
  assert.equal(editedNum.ok, true);
  if (editedNum.ok) {
    const afterBodies = evalBodies(editedNum.doc);
    assert.equal(Math.round(afterBodies[0].mesh.bounds.max[0] - afterBodies[0].mesh.bounds.min[0]), 84);
    assert.equal(Math.round(afterBodies[0].mesh.bounds.max[1] - afterBodies[0].mesh.bounds.min[1]), 40);
    // Original doc (what Undo restores) remains completely immutable at width 60
    const restoredBodies = evalBodies(base);
    assert.equal(Math.round(restoredBodies[0].mesh.bounds.max[0] - restoredBodies[0].mesh.bounds.min[0]), 60);
  }

  // 2. Expression edit binds to W * 2 and responds to parameter updates
  const editedExpr = applyModelSketchDimensionEdit({
    doc: base,
    bodies: baseBodies,
    sketchIndex: 0,
    dimKey: 'rect:width',
    rawInput: 'W * 2',
  });
  assert.equal(editedExpr.ok, true);
  if (editedExpr.ok) {
    assert.equal(Math.round(evalBodies(editedExpr.doc)[0].mesh.bounds.max[0] - evalBodies(editedExpr.doc)[0].mesh.bounds.min[0]), 90);
    const paramChanged: StudioDoc = { ...editedExpr.doc, parameters: { W: 55 } };
    assert.equal(Math.round(evalBodies(paramChanged)[0].mesh.bounds.max[0] - evalBodies(paramChanged)[0].mesh.bounds.min[0]), 110);
  }

  // 3. Invalid edit returns error without mutating doc
  const bad = applyModelSketchDimensionEdit({
    doc: base,
    bodies: baseBodies,
    sketchIndex: 0,
    dimKey: 'rect:width',
    rawInput: '-10',
  });
  assert.equal(bad.ok, false);

  // 4. Unit edit on circle
  let circleDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 });
  circleDoc = withNode(circleDoc, { kind: 'extrude', sketch: 0, height: 10 });
  const circleRes = applyModelSketchDimensionEdit({
    doc: circleDoc,
    bodies: evalBodies(circleDoc),
    sketchIndex: 0,
    dimKey: 'circle:dia',
    rawInput: '2 in',
  });
  assert.equal(circleRes.ok, true);
  if (circleRes.ok) {
    assert.ok(Math.abs(circleRes.value - 50.8) < 1e-6);
    const sk = circleRes.doc.nodes[0];
    assert.equal(sk.kind === 'sketch' && sk.profile === 'circle' ? sk.radius : 0, 25.4);
  }
});

test('double-click face routing respects sceneSelection gating and maps fillet faces to fillet feature', () => {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-25, -15], max: [25, 15] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 20 });
  doc = withNode(doc, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.top'], radius: 3 });
  const bodies = evalBodies(doc);
  const roundIdx = bodies[0].mesh.faces.findIndex(f => f.name.includes('n2.') || f.kind === 'curved');
  assert.ok(roundIdx >= 0);

  const resolved = resolveFaceSourceFeature({ body: 0, face: roundIdx }, bodies, doc);
  assert.equal(resolved?.nodeIndex, 2);
  assert.equal(resolved?.nodeKind, 'fillet');

  const calls: string[] = [];
  const actions = {
    onPick: () => calls.push('pick'),
    onPickBody: () => calls.push('body'),
    onDoubleClickFace: () => calls.push('dblclick-face'),
    onPickChain: () => calls.push('chain'),
    onBoxSelect: () => calls.push('box'),
    onContextMenu: () => calls.push('menu'),
    onPickProfile: () => calls.push('profile'),
  };
  const blocked = sceneSelection({
    display: { selection: emptySel, instanceSelection: [] },
    actions,
    historyPreview: true,
    draftFace: null,
    finishEdge: undefined,
    proposedInstances: undefined,
    filter: 'all',
    command: { active: false, edgeFillet: false },
    bandRailsAvailable: true,
    meshBoxCrossing: true,
  });
  blocked.actions.onDoubleClickFace?.({ body: 0, face: roundIdx });
  assert.deepEqual(calls, []);

  // Print viewport forwards double-click face to body pick (no authoring modal on print bed).
  const printEvents: unknown[][] = [];
  const source = {
    bodies: [],
    selection: emptySel,
    onPick: () => {},
    onPickBody: (b: number) => printEvents.push(['body', b]),
    onPickChain: () => {},
    onBoxSelect: () => {},
    onContextMenu: () => {},
    onPickProfile: () => {},
    onDoubleClickFace: () => printEvents.push(['authoring-edit-should-not-fire']),
  } as unknown as ViewportProps;
  const projection = {
    bodies: [],
    faceSources: [[2, 0]],
    edgeSources: [[]],
  } as unknown as Parameters<typeof printViewportProps>[1];
  const printPicking = printViewportProps(source, projection, printSelection(emptySel, projection), undefined);
  printPicking.onDoubleClickFace?.({ body: 0, face: 0 });
  assert.deepEqual(printEvents, [['body', 0]]);
});
