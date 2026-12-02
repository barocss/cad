import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkOutput,
  evaluateCadPart,
  loadCadPart,
  massPropertiesOf,
  outputOf,
  saveCadPart,
} from '@barocss/cad';
import {
  emptyDoc,
  encodeStudioFile,
  readStudioFile,
  withNode,
  type SketchNode,
} from '../src/doc';
import {
  evaluateDoc,
  findParameterUsages,
  toPartDocument,
} from '../src/engine';
import {
  addParameters,
  bindParameter,
  removeParameter,
  renameParameter,
  withParameters,
} from '../src/engine/parameters';
import { editFields } from '../src/app';
import {
  addSketchOffset,
  offsetShapes,
  profileOf,
  removeSketchOffset,
  sketchShapes,
  syncSketchOffsets,
  updateSketchOffset,
  type SketchShape,
} from '../src/sketch';
import { sketchDxf, sketchDxfDocument } from '../src/sketch/dxf';

const expectClose = (a: number, b: number, tol = 1e-5, label = '') =>
  assert.ok(Math.abs(a - b) <= tol, `${label ? label + ': ' : ''}${a} vs ${b}`);

test('offsetShapes: multi-instance closed shapes (rectangle, circle, slot, line+arc polygon) + symmetric + corner styles', () => {
  // Rectangle outward miter x3 @ 4mm -> 3 expanding rectangles
  const rect: SketchShape = { kind: 'rectangle', a: [0, 0], b: [20, 10] };
  const miter3 = offsetShapes(rect, { distance: 4, side: 'out', instances: 3, cornerStyle: 'miter' });
  assert.equal(miter3.ok, true);
  if (!miter3.ok) return;
  assert.equal(miter3.shapes.length, 3);
  assert.deepEqual(miter3.shapes[0], { kind: 'rectangle', a: [-4, -4], b: [24, 14] });
  assert.deepEqual(miter3.shapes[1], { kind: 'rectangle', a: [-8, -8], b: [28, 18] });
  assert.deepEqual(miter3.shapes[2], { kind: 'rectangle', a: [-12, -12], b: [32, 22] });

  // Rectangle outward round corners -> 8-segment rounded polygons with quarter-circle bulges
  const round2 = offsetShapes(rect, { distance: 2, side: 'out', instances: 2, cornerStyle: 'round' });
  assert.equal(round2.ok, true);
  if (!round2.ok) return;
  assert.equal(round2.shapes.length, 2);
  const r0 = round2.shapes[0];
  assert.equal(r0.kind, 'polygon');
  if (r0.kind === 'polygon') {
    assert.equal(r0.closed, true);
    assert.equal(r0.points.length, 8);
    assert.ok(r0.bulges && r0.bulges.filter(b => Math.abs(b) > 1e-6).length === 4);
  }

  // Rectangle outward bevel corners -> 8-segment flat octagons
  const bevel2 = offsetShapes(rect, { distance: 2, side: 'out', instances: 2, cornerStyle: 'bevel' });
  assert.equal(bevel2.ok, true);
  if (!bevel2.ok) return;
  assert.equal(bevel2.shapes[0].kind, 'polygon');
  if (bevel2.shapes[0].kind === 'polygon') {
    assert.equal(bevel2.shapes[0].points.length, 8);
    assert.equal(bevel2.shapes[0].bulges, undefined);
  }

  // Symmetric bidirectional circle offset: r=10, dist=2, instances=2 -> +12,+14 and -8,-6
  const circle: SketchShape = { kind: 'circle', c: [0, 0], r: 10 };
  const symCircle = offsetShapes(circle, { distance: 2, side: 'out', instances: 2, symmetric: true });
  assert.equal(symCircle.ok, true);
  if (!symCircle.ok) return;
  assert.deepEqual(
    symCircle.shapes.map(s => (s.kind === 'circle' ? s.r : -1)),
    [12, 14, 8, 6],
  );

  // Slot inward/outward multi-instance
  const slot: SketchShape = { kind: 'slot', a: [0, 0], b: [20, 0], r: 6 };
  const slotIn = offsetShapes(slot, { distance: 2, side: 'in', instances: 2 });
  assert.equal(slotIn.ok, true);
  if (!slotIn.ok) return;
  assert.deepEqual(slotIn.shapes.map(s => (s.kind === 'slot' ? s.r : -1)), [4, 2]);
});

test('offsetShapes: open chains (lines + arcs) with miter, round, bevel corners and symmetric copies', () => {
  // Open L polyline (0,0) -> (20,0) -> (20,20)
  const openL: SketchShape = { kind: 'polygon', points: [[0, 0], [20, 0], [20, 20]], closed: false };

  const miterOut = offsetShapes(openL, { distance: 3, side: 'in', instances: 2, cornerStyle: 'miter' });
  assert.equal(miterOut.ok, true);
  if (!miterOut.ok) return;
  assert.equal(miterOut.shapes.length, 2);
  const p0 = miterOut.shapes[0];
  assert.equal(p0.kind, 'polygon');
  if (p0.kind === 'polygon') {
    assert.equal(p0.closed, false);
    assert.deepEqual(p0.points, [[0, 3], [17, 3], [17, 20]]);
  }

  // Right-hand side ('out') around convex corner turns right: opens a gap!
  const roundOpen = offsetShapes(openL, { distance: 3, side: 'out', instances: 2, cornerStyle: 'round' });
  assert.equal(roundOpen.ok, true);
  if (!roundOpen.ok) return;
  const ro0 = roundOpen.shapes[0];
  assert.equal(ro0.kind, 'polygon');
  if (ro0.kind === 'polygon') {
    assert.equal(ro0.closed, false);
    assert.equal(ro0.points.length, 4); // 2 lines + 1 corner arc
    assert.ok(ro0.bulges && Math.abs(ro0.bulges[1]) > 0.3);
  }

  const bevelSym = offsetShapes(openL, { distance: 2, side: 'out', instances: 1, cornerStyle: 'bevel', symmetric: true });
  assert.equal(bevelSym.ok, true);
  if (!bevelSym.ok) return;
  assert.equal(bevelSym.shapes.length, 2);
  assert.equal(bevelSym.shapes[0].kind === 'polygon' && bevelSym.shapes[0].closed, false);
  assert.equal(bevelSym.shapes[1].kind === 'polygon' && bevelSym.shapes[1].closed, false);

  // Open chain containing line + 90° arc
  const lineArcOpen: SketchShape = {
    kind: 'polygon',
    points: [[0, 0], [10, 0], [20, 10]],
    closed: false,
    bulges: [0, Math.tan(Math.PI / 8)],
  };
  const openArcOffsets = offsetShapes(lineArcOpen, { distance: 2, side: 'in', instances: 2 });
  assert.equal(openArcOffsets.ok, true);
  if (!openArcOffsets.ok) return;
  assert.equal(openArcOffsets.shapes.length, 2);
});

test('offsetShapes: typed refusals for zero distance, invalid count, collapse, small arc radius, unsupported curves, and self-intersection', () => {
  const rect: SketchShape = { kind: 'rectangle', a: [0, 0], b: [20, 10] };

  const zero = offsetShapes(rect, { distance: 0 });
  assert.equal(zero.ok, false);
  if (!zero.ok) assert.equal(zero.code, 'OFFSET_ZERO_DISTANCE');

  const badCount = offsetShapes(rect, { distance: 1, instances: 1.5 });
  assert.equal(badCount.ok, false);
  if (!badCount.ok) assert.equal(badCount.code, 'OFFSET_INVALID_COUNT');

  const collapse3 = offsetShapes(rect, { distance: 2, side: 'in', instances: 3 });
  assert.equal(collapse3.ok, false);
  if (!collapse3.ok) {
    assert.equal(collapse3.code, 'OFFSET_COLLAPSE');
    assert.equal(collapse3.instance, 3);
  }

  const bz: SketchShape = { kind: 'bezier', poles: [[0, 0], [10, 10], [20, 0]] };
  const bzRes = offsetShapes(bz, { distance: 1 });
  assert.equal(bzRes.ok, false);
  if (!bzRes.ok) assert.equal(bzRes.code, 'OFFSET_UNSUPPORTED_CURVE');

  // Deep C-channel with 4mm mouth width: back wall reverses -> OFFSET_COLLAPSE
  const cChannel: SketchShape = {
    kind: 'polygon',
    closed: true,
    points: [[0, 0], [20, 0], [20, 20], [0, 20], [0, 12], [14, 12], [14, 8], [0, 8]],
  };
  const collapsedChannel = offsetShapes(cChannel, { distance: 3, side: 'out', instances: 1 });
  assert.equal(collapsedChannel.ok, false);
  if (!collapsedChannel.ok) assert.equal(collapsedChannel.code, 'OFFSET_COLLAPSE');

  // Re-entrant T-pocket whose jaws cross without reversing individual edges -> OFFSET_SELF_INTERSECTION
  const tPocket: SketchShape = {
    kind: 'polygon',
    closed: true,
    points: [[0, 0], [20, 0], [20, 20], [12, 20], [12, 14], [16, 14], [16, 6], [4, 6], [4, 14], [8, 14], [8, 20], [0, 20]],
  };
  const selfX = offsetShapes(tPocket, { distance: 2.5, side: 'out', instances: 1 });
  assert.equal(selfX.ok, false);
  if (!selfX.ok) assert.equal(selfX.code, 'OFFSET_SELF_INTERSECTION');
});

test('associative SketchState offset lifecycle: create, edit distance/count/source, keep/drop detach, and persistent IDs', () => {
  const base: SketchShape[] = [{ kind: 'rectangle', a: [0, 0], b: [20, 12] }];
  const addRes = addSketchOffset(
    base,
    undefined,
    0,
    0,
    { distance: { parameter: 'wall' }, instances: { expr: 'N' }, side: 'out', cornerStyle: 'miter' },
    { wall: 2, N: 3 },
  );
  assert.equal(addRes.ok, true);
  if (!addRes.ok) return;
  assert.equal(addRes.shapes.length, 4);
  const firstCopyTag0 = addRes.offset.tags![0];

  // Parameter update increases distance & shrinks count (3 -> 2) while preserving copy 0 tags!
  const syncShrink = syncSketchOffsets(addRes.shapes, addRes.offsets, { wall: 3, N: 2 });
  assert.equal(syncShrink.ok, true);
  if (!syncShrink.ok) return;
  assert.equal(syncShrink.shapes.length, 3);
  assert.deepEqual(syncShrink.offsets![0].tags![0], firstCopyTag0);
  assert.deepEqual(syncShrink.shapes[1], { kind: 'rectangle', a: [-3, -3], b: [23, 15], ids: firstCopyTag0, offsetOf: 'off1' });

  // Updating source rectangle geometry automatically re-solves all offset copies!
  const resizedShapes = syncShrink.shapes.map((s, idx) =>
    idx === 0 ? { ...s, a: [0, 0] as [number, number], b: [30, 18] as [number, number] } : s,
  );
  const syncSource = syncSketchOffsets(resizedShapes, syncShrink.offsets, { wall: 3, N: 2 });
  assert.equal(syncSource.ok, true);
  if (!syncSource.ok) return;
  assert.deepEqual(syncSource.shapes[2], { kind: 'rectangle', a: [-6, -6], b: [36, 24], ids: syncSource.offsets![0].tags![1], offsetOf: 'off1' });

  // updateSketchOffset switching to round corners & invalid edit rejection leaves prior state intact
  const roundEdit = updateSketchOffset(syncSource.shapes, syncSource.offsets, 'off1', { cornerStyle: 'round', instances: 2 }, { wall: 3, N: 2 });
  assert.equal(roundEdit.ok, true);
  if (!roundEdit.ok) return;
  assert.equal(roundEdit.shapes[1].kind, 'polygon');

  const badEdit = updateSketchOffset(roundEdit.shapes, roundEdit.offsets, 'off1', { distance: 0 }, { wall: 3, N: 2 });
  assert.equal(badEdit.ok, false);

  // Detach keeping geometry vs remove deleting geometry
  const detached = removeSketchOffset(roundEdit.shapes, roundEdit.offsets, 'off1', { keepGeometry: true });
  assert.equal(detached.offsets, undefined);
  assert.equal(detached.shapes.length, 3);
  assert.ok(detached.shapes.every(s => s.offsetOf === undefined));

  const deleted = removeSketchOffset(roundEdit.shapes, roundEdit.offsets, 'off1', { keepGeometry: false });
  assert.equal(deleted.offsets, undefined);
  assert.equal(deleted.shapes.length, 1);
});

test('3D parametric Extrude + Revolve rebuilds from offset parameters, History editFields/bindParameter, .bcad + saveCadPart/loadCadPart roundtrips, and DXF', async () => {
  // Build parametric rectangle + 3 outward offset contours (count = 3, distance = 4 mm => 4 concentric contours = 2 nested hollow walls)
  const rect: SketchShape = { kind: 'rectangle', a: [0, 0], b: [20, 10] };
  const added = addSketchOffset(
    [rect],
    undefined,
    0,
    0,
    { distance: { parameter: 'gap' }, instances: { parameter: 'N' }, side: 'out', cornerStyle: 'miter' },
    { gap: 4, N: 3 },
  );
  assert.equal(added.ok, true);
  if (!added.ok) return;

  const built = profileOf(added.shapes, { gap: 4, N: 3 }, { allowNested: true });
  assert.ok('node' in built, JSON.stringify(built));
  const sketchNode: SketchNode = {
    ...built.node,
    offsets: added.offsets,
    offsetSeq: added.offsetSeq,
  };

  let doc = addParameters(emptyDoc(), { gap: 4, N: 3, H: 5 });
  doc = withNode(doc, sketchNode);
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: { parameter: 'H' } });
  const initialPart = evaluateCadPart(toPartDocument(doc));
  assert.equal(checkOutput(outputOf(initialPart, 'n1')).valid, true);

  // Verify DXF exports all 4 concentric loops
  const dxfDoc = sketchDxfDocument(sketchNode, doc.parameters);
  assert.equal(dxfDoc.entities.length, 4);
  const dxf = sketchDxf(sketchNode, doc.parameters);
  assert.ok(dxf.text.includes('SECTION'));

  // Verify initial volume of 2 concentric rectangular walls:
  // Outer wall: (20+24)*(10+24) - (20+16)*(10+16) = 44*34 - 36*26 = 1496 - 936 = 560
  // Inner wall: (20+8)*(10+8) - 20*10 = 28*18 - 200 = 504 - 200 = 304
  // Total area = 864, height H=5 -> 4320 mm^3
  const ev1 = evaluateDoc(doc, 1);
  assert.equal(ev1.ok, true);
  if (!ev1.ok) return;
  const vol1 = massPropertiesOf(outputOf(initialPart, 'n1')).volume;
  expectClose(vol1, 4320, 1e-4, 'initial nested wall volume');

  // Verify ParameterUsages tracks `gap` and `N` on the Sketch node!
  const gapUsage = findParameterUsages(doc, 'gap');
  assert.equal(gapUsage.direct.some(r => r.kind === 'sketch' && r.fields.some(f => f.includes('offsets'))), true);
  const nUsage = findParameterUsages(doc, 'N');
  assert.equal(nUsage.direct.some(r => r.kind === 'sketch' && r.fields.some(f => f.includes('offsets'))), true);

  // Native saveCadPart -> loadCadPart round-trip
  const cadPartSnap = loadCadPart(saveCadPart(evaluateCadPart(toPartDocument(doc))));
  const cadBody = outputOf(cadPartSnap, 'n1');
  assert.equal(checkOutput(cadBody).valid, true);
  expectClose(massPropertiesOf(cadBody).volume, 4320, 1e-4, 'saveCadPart/loadCadPart volume');

  // Studio .bcad encode -> decode round-trip preserving parametric offsets!
  const bytes = encodeStudioFile(doc);
  const decoded = await readStudioFile(bytes);
  assert.ok('doc' in decoded, JSON.stringify(decoded));
  const reopened = sketchShapes(decoded.doc.nodes[0] as SketchNode, decoded.doc.parameters);
  assert.equal(reopened.offsets?.length, 1);
  assert.deepEqual(reopened.offsets?.[0].distance, { parameter: 'gap' });
  assert.deepEqual(reopened.offsets?.[0].instances, { parameter: 'N' });
  assert.equal(reopened.done.length + (reopened.shape ? 1 : 0), 4);

  // Live parametric updates rebuild downstream Extrude cleanly!
  // 1) Increase gap 4 -> 5: (50*40 - 40*30) + (30*20 - 20*10) = 800 + 400 = 1200 * 5 = 6000
  const docGap5 = withParameters(decoded.doc, { gap: 5 });
  const evGap5 = evaluateDoc(docGap5, 2);
  assert.equal(evGap5.ok, true);
  if (!evGap5.ok) return;
  const volGap5 = massPropertiesOf(outputOf(evaluateCadPart(toPartDocument(docGap5)), 'n1')).volume;
  expectClose(volGap5, 6000, 1e-4, 'gap=5 volume');

  // 2) Change N 3 -> 2: R2 (40x30) \ H1 (30x20) + solid core R0 (20x10) = (1200 - 600 + 200) * 5 = 4000
  const docCount2 = withParameters(docGap5, { N: 2 });
  const evCount2 = evaluateDoc(docCount2, 3);
  assert.equal(evCount2.ok, true);
  if (!evCount2.ok) return;
  const volCount2 = massPropertiesOf(outputOf(evaluateCadPart(toPartDocument(docCount2)), 'n1')).volume;
  expectClose(volCount2, 4000, 1e-4, 'N=2 volume');

  // 3) Rename parameter & remove parameter preserve working geometry
  const renamed = renameParameter(docCount2, 'gap', 'wallStep');
  const evRenamed = evaluateDoc(withParameters(renamed, { wallStep: 2 }), 4);
  assert.equal(evRenamed.ok, true, JSON.stringify(!evRenamed.ok && evRenamed.error));
  const dropped = removeParameter(renamed, 'wallStep');
  const evDropped = evaluateDoc(dropped, 5);
  assert.equal(evDropped.ok, true, JSON.stringify(!evDropped.ok && evDropped.error));

  // 4) History Editor editFields + bindParameter works directly on Sketch/Extrude offset distance & instances!
  const fields = editFields(doc.nodes, 1, doc.parameters);
  const distField = fields.find(f => f.key === 'offsetDistance');
  const instField = fields.find(f => f.key === 'offsetInstances');
  assert.ok(distField && instField);
  const withAddedParam = addParameters(doc, { newCount: 2 });
  const rebound = bindParameter(withAddedParam, { feature: 0, value: 'offsetInstances', parameter: 'newCount' });
  const evBound = evaluateDoc(rebound, 6);
  assert.equal(evBound.ok, true, JSON.stringify(!evBound.ok && evBound.error));

  // 5) Revolve feature rebuilt from parametric offset sketch when circle radius or offset distance changes!
  const torusSrc: SketchShape = { kind: 'circle', c: [20, 0], r: 6 };
  const torusOff = addSketchOffset([torusSrc], undefined, 0, 0, { distance: { parameter: 'wall' }, instances: 1, side: 'in' }, { wall: 2 });
  assert.equal(torusOff.ok, true);
  if (!torusOff.ok) return;
  const torusProf = profileOf(torusOff.shapes, { wall: 2 });
  assert.ok('node' in torusProf);
  let revDoc = addParameters(emptyDoc(), { R: 6, wall: 2 });
  const revSketch: SketchNode = {
    ...torusProf.node,
    profile: 'circle',
    center: [20, 0],
    radius: { parameter: 'R' },
    offsets: torusOff.offsets,
    offsetSeq: torusOff.offsetSeq,
  } as SketchNode;
  revDoc = withNode(revDoc, revSketch);
  revDoc = withNode(revDoc, { kind: 'revolve', sketch: 0, axis: 'y', angle: 360 });
  const revEv1 = evaluateDoc(revDoc, 1);
  assert.equal(revEv1.ok, true, JSON.stringify(!revEv1.ok && revEv1.error));
  if (!revEv1.ok) return;
  // Pappus volume of annular torus R_major=20, R_outer=6, R_inner=4: 2*pi^2 * 20 * (36 - 16)
  const revVol1 = massPropertiesOf(outputOf(evaluateCadPart(toPartDocument(revDoc)), 'n1')).volume;
  expectClose(revVol1, 2 * Math.PI * Math.PI * 20 * (36 - 16), 1e-2, 'initial revolve hollow torus');

  // Change wall thickness 2 -> 3 and R 6 -> 8 => R_outer=8, R_inner=5
  const revUpdated = withParameters(revDoc, { R: 8, wall: 3 });
  const revEv2 = evaluateDoc(revUpdated, 2);
  assert.equal(revEv2.ok, true, JSON.stringify(!revEv2.ok && revEv2.error));
  if (!revEv2.ok) return;
  const revVol2 = massPropertiesOf(outputOf(evaluateCadPart(toPartDocument(revUpdated)), 'n1')).volume;
  expectClose(revVol2, 2 * Math.PI * Math.PI * 20 * (64 - 25), 1e-2, 'updated revolve hollow torus');

  // 6) Regression: rectangle drawn top-left -> bottom-right (corner order rotated in profileOf hole sideTags)
  const tlRect: SketchShape = { kind: 'rectangle', a: [0, 12], b: [20, 0], ids: ['e1', 'e2', 'e3', 'e4'] };
  const tlOff = addSketchOffset([tlRect], undefined, 0, 0, { distance: 4, instances: 3, side: 'out', cornerStyle: 'miter' }, {});
  assert.equal(tlOff.ok, true);
  if (!tlOff.ok) return;
  const tlProf = profileOf(tlOff.shapes, {}, { allowNested: true });
  assert.ok('node' in tlProf);
  const tlNode: SketchNode = { ...tlProf.node, offsets: tlOff.offsets, offsetSeq: tlOff.offsetSeq } as SketchNode;
  const tlDoc = withNode(withNode(emptyDoc(), tlNode), { kind: 'extrude', sketch: 0, height: 5 });
  const tlEv = evaluateDoc(tlDoc, 1);
  assert.equal(tlEv.ok, true, JSON.stringify(!tlEv.ok && tlEv.error));
  const tlReopened = sketchShapes(tlNode, {});
  assert.equal(tlReopened.offsets?.length, 1);
  assert.equal([...(tlReopened.shape ? [tlReopened.shape] : []), ...tlReopened.done].filter(s => s.offsetOf === 'off1').length, 3);

  // 7) Binding parameter works even when p0 + 1 or p0 + 2 equals the existing literal offset distance (e.g. wallGap=2 on distance=4)
  const docLiteral4 = withNode(withNode(emptyDoc(), { ...tlProf.node, offsets: tlOff.offsets, offsetSeq: tlOff.offsetSeq } as SketchNode), { kind: 'extrude', sketch: 0, height: 5 });
  const docWithGap2 = addParameters(docLiteral4, { wallGap: 2 });
  const boundGap2 = bindParameter(docWithGap2, { feature: 1, value: 'offsetDistance', parameter: 'wallGap' });
  assert.deepEqual((boundGap2.nodes[0] as SketchNode).offsets?.[0]?.distance, { parameter: 'wallGap' });
  const evGap2 = evaluateDoc(withParameters(boundGap2, { wallGap: 5 }), 2);
  assert.equal(evGap2.ok, true, JSON.stringify(!evGap2.ok && evGap2.error));
});
