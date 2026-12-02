import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { resolveFaceSourceFeature, type Selection } from '@barocss/cad-model/app';
import { emptyDoc, encodeStudioFile, readStudioDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc, type BodyResult } from '@barocss/cad-model/engine';
import { profileOf, slotSegments, type Polygon } from '@barocss/cad-model/sketch';
import { InlineModelDimension } from '../src/ui/InlineModelDimension';
import {
  applyModelSketchDimensionEdit,
  dimSupportsParameters,
  extractModelSketchDimensions,
  parseCalloutDimensionInput,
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

function boundsSpan(body: BodyResult): [number, number, number] {
  const { min, max } = body.mesh.bounds;
  return [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
}

function roundTripNativeBcad(doc: StudioDoc): StudioDoc {
  const bytes = encodeStudioFile(doc);
  const decoded = readStudioDoc(new TextDecoder().decode(bytes));
  assert.equal('doc' in decoded, true, 'error' in decoded ? decoded.error : '');
  if (!('doc' in decoded)) throw new Error(decoded.error);
  return decoded.doc;
}

test('parseCalloutDimensionInput: refuses parameter formulas on slot/outline callouts while preserving literals, units, constants, and rect/circle formulas', () => {
  assert.equal(dimSupportsParameters('rect:width'), true);
  assert.equal(dimSupportsParameters('rect:depth'), true);
  assert.equal(dimSupportsParameters('circle:dia'), true);
  assert.equal(dimSupportsParameters('slot:width'), false);
  assert.equal(dimSupportsParameters('slot:length'), false);
  assert.equal(dimSupportsParameters('outline:len0'), false);

  // Shared parser itself remains unchanged for callers that resolve expressions directly.
  assert.deepEqual(parseModelDimensionInput('W * 2', 'linear', { W: 10 }), { ok: true, value: 20, expr: 'W * 2' });

  const slotWidthCallout = { key: 'slot:width', label: 'Slot width', kind: 'linear' as const, supportsParameters: false };
  const slotLengthCallout = { key: 'slot:length', label: 'Slot length', kind: 'linear' as const, supportsParameters: false };
  const outlineCallout = { key: 'outline:len0', label: 'Edge 1 length', kind: 'linear' as const, supportsParameters: false };
  const rectDepthCallout = { key: 'rect:depth', label: 'Depth', kind: 'linear' as const, supportsParameters: true };

  for (const raw of ['W * 2', '= W * 2', 'W', 'W * 2 mm', 'W in']) {
    const sw = parseCalloutDimensionInput(slotWidthCallout, raw, { W: 10 });
    assert.equal(sw.ok, false, `expected refusal for ${raw} on slot:width`);
    if (!sw.ok) assert.match(sw.error, /Slot width.*parameter.*W/);

    const sl = parseCalloutDimensionInput(slotLengthCallout, raw, { W: 10 });
    assert.equal(sl.ok, false, `expected refusal for ${raw} on slot:length`);
    if (!sl.ok) assert.match(sl.error, /Slot length.*parameter.*W/);

    const ol = parseCalloutDimensionInput(outlineCallout, raw, { W: 10 });
    assert.equal(ol.ok, false, `expected refusal for ${raw} on outline:len0`);
    if (!ol.ok) assert.match(ol.error, /Edge 1 length.*parameter.*W/);

    const rd = parseCalloutDimensionInput(rectDepthCallout, raw, { W: 10 });
    assert.equal(rd.ok, true, `expected acceptance for ${raw} on rect:depth`);
  }

  // Shadowed math constant parameter (`e`) is caught, while pure constants (`pi * 4`, `12 + 8`) and units work.
  const shadowed = parseCalloutDimensionInput(slotWidthCallout, 'e * 2', { e: 5 });
  assert.equal(shadowed.ok, false);
  if (!shadowed.ok) assert.match(shadowed.error, /parameter.*e/);

  assert.deepEqual(parseCalloutDimensionInput(slotWidthCallout, '20', { W: 10 }), { ok: true, value: 20 });
  assert.deepEqual(parseCalloutDimensionInput(slotWidthCallout, '2 cm', { W: 10 }), { ok: true, value: 20 });
  assert.deepEqual(parseCalloutDimensionInput(slotWidthCallout, '1 in', { W: 10 }), { ok: true, value: 25.4 });
  assert.deepEqual(parseCalloutDimensionInput(slotWidthCallout, '12 + 8', { W: 10 }), { ok: true, value: 20, expr: '12 + 8' });
  const piConst = parseCalloutDimensionInput(slotWidthCallout, 'pi * 4', { W: 10 });
  assert.equal(piConst.ok, true);
});

test('applyModelSketchDimensionEdit (#1409): refuses slot parameter formula without mutation and keeps slot literal/unit edits & rectangle formula round-trip working', () => {
  // Exact #1409 reproduction: centers (-15,0) and (15,0), radius 6 mm (width 12), extrude 8 mm, W=10
  let slotDoc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'loop',
    segments: slotSegments([-15, 0], [15, 0], 6),
    slot: { a: [-15, 0], b: [15, 0], r: 6 },
  });
  slotDoc = withNode(slotDoc, { kind: 'extrude', sketch: 0, height: 8 });
  slotDoc = { ...slotDoc, parameters: { W: 10 } };

  const slotBodies = evalBodies(slotDoc);
  const slotCallouts = extractModelSketchDimensions(slotDoc, slotBodies, emptySel, 1);
  assert.deepEqual(
    slotCallouts.map(d => [d.key, d.text, d.supportsParameters]),
    [['slot:length', '30', false], ['slot:width', '12', false]],
  );
  const [sx0, sy0, sz0] = boundsSpan(slotBodies[0]);
  assert.ok(Math.abs(sx0 - 42) < 1e-6 && Math.abs(sy0 - 12) < 1e-6 && Math.abs(sz0 - 8) < 1e-6);

  // Refusing `W * 2` on slot:width and slot:length before any history/document change
  for (const [dimKey, rawInput] of [
    ['slot:width', 'W * 2'],
    ['slot:width', '= W * 2'],
    ['slot:width', 'W'],
    ['slot:width', 'W in'],
    ['slot:length', 'W * 2'],
  ] as const) {
    const refused = applyModelSketchDimensionEdit({
      doc: slotDoc,
      bodies: slotBodies,
      sketchIndex: 0,
      dimKey,
      rawInput,
    });
    assert.equal(refused.ok, false, `expected refusal for ${dimKey}=${rawInput}`);
    if (!refused.ok) assert.match(refused.error, /parameter.*W/);
  }

  // Original doc & geometry remain completely intact
  const sk0 = slotDoc.nodes[0];
  assert.equal(sk0.kind === 'sketch' && sk0.profile === 'loop', true);
  if (sk0.kind === 'sketch' && sk0.profile === 'loop') {
    assert.deepEqual(sk0.slot, { a: [-15, 0], b: [15, 0], r: 6 });
  }
  assert.deepEqual(boundsSpan(evalBodies(slotDoc)[0]).map(v => Math.round(v)), [42, 12, 8]);

  // Literal & unit width edits keep working, preserve centers & extrusion height, and survive .bcad round-trip
  const slotWidthLiteral = applyModelSketchDimensionEdit({
    doc: slotDoc,
    bodies: slotBodies,
    sketchIndex: 0,
    dimKey: 'slot:width',
    rawInput: '20',
  });
  assert.equal(slotWidthLiteral.ok, true, slotWidthLiteral.ok ? '' : slotWidthLiteral.error);
  if (slotWidthLiteral.ok) {
    const reopenedSlot = roundTripNativeBcad(slotWidthLiteral.doc);
    const sk = reopenedSlot.nodes[0];
    assert.equal(sk.kind === 'sketch' && sk.profile === 'loop', true);
    if (sk.kind === 'sketch' && sk.profile === 'loop') {
      assert.deepEqual(sk.slot, { a: [-15, 0], b: [15, 0], r: 10 });
    }
    const ex = reopenedSlot.nodes[1];
    assert.equal(ex.kind === 'extrude' ? ex.height : 0, 8);
    const [x, y, z] = boundsSpan(evalBodies(reopenedSlot)[0]);
    assert.ok(Math.abs(x - 50) < 1e-6 && Math.abs(y - 20) < 1e-6 && Math.abs(z - 8) < 1e-6);
  }

  const slotWidthUnit = applyModelSketchDimensionEdit({
    doc: slotDoc,
    bodies: slotBodies,
    sketchIndex: 0,
    dimKey: 'slot:width',
    rawInput: '1 in',
  });
  assert.equal(slotWidthUnit.ok, true, slotWidthUnit.ok ? '' : slotWidthUnit.error);
  if (slotWidthUnit.ok) {
    const [, y, z] = boundsSpan(evalBodies(slotWidthUnit.doc)[0]);
    assert.ok(Math.abs(y - 25.4) < 1e-6 && Math.abs(z - 8) < 1e-6);
  }

  // Control: 30×12 rectangle with `W * 2` in Depth keeps expression & regenerates 20 -> 30 mm across native .bcad round-trip
  let rectDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-15, -6], max: [15, 6] });
  rectDoc = withNode(rectDoc, { kind: 'extrude', sketch: 0, height: 8 });
  rectDoc = { ...rectDoc, parameters: { W: 10 } };
  const rectBodies = evalBodies(rectDoc);
  const rectCallouts = extractModelSketchDimensions(rectDoc, rectBodies, emptySel, 1);
  assert.deepEqual(rectCallouts.map(d => [d.key, d.supportsParameters]), [['rect:width', true], ['rect:depth', true]]);

  const rectEdited = applyModelSketchDimensionEdit({
    doc: rectDoc,
    bodies: rectBodies,
    sketchIndex: 0,
    dimKey: 'rect:depth',
    rawInput: 'W * 2',
  });
  assert.equal(rectEdited.ok, true, rectEdited.ok ? '' : rectEdited.error);
  if (rectEdited.ok) {
    const reopenedRect = roundTripNativeBcad(rectEdited.doc);
    const bodies20 = evalBodies(reopenedRect);
    assert.deepEqual(boundsSpan(bodies20[0]).map(v => Math.round(v)), [30, 20, 8]);
    const depth20 = extractModelSketchDimensions(reopenedRect, bodies20, emptySel, 1).find(d => d.key === 'rect:depth');
    assert.equal(depth20?.editText, 'W * 2');

    const updatedW15: StudioDoc = { ...reopenedRect, parameters: { W: 15 } };
    const bodies30 = evalBodies(updatedW15);
    assert.deepEqual(boundsSpan(bodies30[0]).map(v => Math.round(v)), [30, 30, 8]);
    const depth30 = extractModelSketchDimensions(updatedW15, bodies30, emptySel, 1).find(d => d.key === 'rect:depth');
    assert.equal(depth30?.text, '30');
    assert.equal(depth30?.editText, 'W * 2');
  }

  // Constrained outline callout also refuses parameter formulas rather than baking a literal
  const poly: Polygon = {
    kind: 'polygon',
    closed: true,
    points: [[0, 0], [50, 0], [45, 25], [0, 25]],
    hv: { h: [0, 2], v: [3] },
    lengths: { 0: 50 },
  };
  const prof = profileOf([poly]);
  assert.equal('error' in prof, false);
  if (!('error' in prof)) {
    let loopDoc = withNode(emptyDoc(), prof.node);
    loopDoc = withNode(loopDoc, { kind: 'extrude', sketch: 0, height: 12 });
    loopDoc = { ...loopDoc, parameters: { W: 10 } };
    const refusedOutline = applyModelSketchDimensionEdit({
      doc: loopDoc,
      bodies: evalBodies(loopDoc),
      sketchIndex: 0,
      dimKey: 'outline:len0',
      rawInput: 'W * 2',
    });
    assert.equal(refusedOutline.ok, false);
    if (!refusedOutline.ok) assert.match(refusedOutline.error, /parameter.*W/);
  }
});

test('InlineModelDimension: renders alert and aria-invalid when slot width edit error is present', () => {
  const html = renderToStaticMarkup(
    createElement(InlineModelDimension, {
      callout: {
        id: 'n0:slot:width',
        sketchIndex: 0,
        key: 'slot:width',
        label: 'Slot width',
        text: '12',
        editText: '12',
        value: 12,
        kind: 'linear',
        supportsParameters: false,
        unit: 'mm',
        line: [[15, -6, 0], [15, 6, 0]],
        extensions: [],
        anchor: [24, 0, 0],
      },
      at: [320, 240],
      area: { x: 0, y: 0, width: 800, height: 600 },
      parameters: { W: 10 },
      error: 'Slot width uses a fixed numeric dimension and cannot bind parameter (W).',
      onCommit: () => false,
      onCancel: () => {},
    }),
  );
  assert.match(html, /data-model-dim-editor="slot:width"/);
  assert.match(html, /aria-invalid="true"/);
  assert.match(html, /role="alert"/);
  assert.match(html, /Slot width uses a fixed numeric dimension and cannot bind parameter \(W\)\./);
});
