import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, outputOf, reevaluate, saveCadPart, loadCadPart, brepMassProperties, faceGeometry, checkBrep,
  splitTopologyEvolutionOf, resolveSplitTopologySource, splitSolidWithCurve, splitSolidWithSheet,
  extrudeSurfaceSheet, revolveSurfaceSheet, lineCurve, sketchToWorldCurves } from '../dist/index.js';
import { createBoxBrep } from '../dist/api/index.js';
import { makeNonFiniteValues } from './helpers/adversarial-fixtures.mjs';

function document(options = {}) {
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: { Cut: 9 }, features: [
    { id: 'sketch', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [24, 16] },
    { id: 'stock', kind: 'extrude', sketch: 'sketch', height: 10 },
    { id: 'split', kind: 'split', target: 'stock', axis: 'x', at: { parameter: 'Cut' }, ...options },
  ] };
}
const close = (actual, expected, label, tolerance = 1e-9) => assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
  `${label}: ${actual} vs ${expected}`);
const sourceOf = (receipt, kind, name) => { const source = receipt.sources.find(entity => entity.kind === kind && entity.name === name); assert.ok(source, name); return source; };

test('ordinary native axis Split exposes actual face/edge evolution without changing geometry or the document', () => {
  const doc = document(), snapshot = evaluateCadPart(doc), saved = saveCadPart(snapshot), before = JSON.stringify(snapshot);
  const receipt = splitTopologyEvolutionOf(snapshot, 'split');
  assert.equal(JSON.stringify(snapshot), before); assert.equal(saveCadPart(snapshot), saved); assert.deepEqual(snapshot.document, doc);
  assert.deepEqual([receipt.schema, receipt.version, receipt.featureId, receipt.parent.outputId, receipt.plane, receipt.persistentNamingCertified],
    ['barocss-split-topology-evolution', 0, 'split', 'stock', { axis: 'x', at: 9 }, false]);
  const original = evaluateCadPart({ ...doc, features: doc.features.slice(0, 2) }).outputs[0].brep;
  assert.equal(receipt.parent.bodyId, original.bodies[0].id);
  assert.deepEqual(receipt.sources.filter(entity => entity.kind === 'face').map(entity => entity.id), original.faces.map(face => face.id));
  assert.deepEqual(receipt.sources.filter(entity => entity.kind === 'edge').map(entity => entity.id), original.edges.map(edge => edge.id));
  for (const [index, side] of receipt.sides.entries()) {
    const output = outputOf(snapshot, `split/${index}`), brep = output.brep, report = checkBrep(brep, { strict: true });
    assert.equal(side.side, index === 0 ? 'negative' : 'positive');
    assert.deepEqual(side.output, { outputId: output.id, bodyId: brep.bodies[0].id });
    assert.equal(report.valid, true, JSON.stringify(report.issues));
    assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 6, loops: 6, coedges: 24, edges: 12, vertices: 8 });
    const mass = brepMassProperties(brep, 1);
    close(mass.volume, index === 0 ? 1440 : 2400, 'independent Split volume', 1e-7);
    const center = [index === 0 ? 4.5 : 16.5, 8, 5];
    mass.centroid.forEach((value, axis) => close(value, center[axis], 'independent centroid'));
    const xs = index === 0 ? [0, 9] : [9, 24];
    for (const x of xs) for (const y of [0, 16]) for (const z of [0, 10])
      assert.equal(brep.vertices.filter(vertex => vertex.point.every((value, axis) => value === [x, y, z][axis])).length, 1);
    assert.equal(side.mappings.length, 18);
    assert.deepEqual(['retained', 'modified', 'deleted'].map(relation => side.mappings.filter(row => row.relation === relation).length), [5, 8, 5]);
    assert.deepEqual(['face', 'edge'].map(kind => side.generated.filter(entity => entity.kind === kind).length), [1, 4]);
    const allImages = [...side.mappings.flatMap(row => row.images), ...side.generated];
    assert.equal(new Set(allImages.map(image => `${image.kind}:${image.id}`)).size, 18);
    for (const image of allImages) {
      assert.equal(image.side, side.side); assert.equal(image.outputId, output.id); assert.equal(image.bodyId, brep.bodies[0].id);
      const native = (image.kind === 'face' ? brep.faces : brep.edges).filter(entity => entity.id === image.id);
      assert.equal(native.length, 1); assert.equal(image.name, native[0].name);
    }
    const cap = side.generated.find(entity => entity.kind === 'face'), nativeCap = brep.faces.find(face => face.id === cap.id), geometry = faceGeometry(nativeCap);
    assert.equal(geometry.kind, 'plane'); geometry.n.forEach((value, axis) => close(value, axis === 0 ? index === 0 ? 1 : -1 : 0, 'independent cap normal')); assert.equal(geometry.o[0], 9);
    for (const image of side.generated.filter(entity => entity.kind === 'edge')) {
      const edge = brep.edges.find(edge => edge.id === image.id);
      assert.ok(edge.curve.controlPoints.every(point => point[0] === 9));
      const incident = brep.coedges.filter(use => use.edge === edge.id).map(use => brep.loops.find(loop => loop.id === use.loop).face);
      assert.equal(incident.length, 2); assert.ok(incident.includes(cap.id));
    }
  }
});

test('face and edge resolution never chooses between two images, a deleted side or an unknown source', () => {
  const snapshot = evaluateCadPart(document()), receipt = splitTopologyEvolutionOf(snapshot, 'split');
  const top = sourceOf(receipt, 'face', 'stock.top'), left = sourceOf(receipt, 'face', 'stock.side3');
  const edge = sourceOf(receipt, 'edge', 'stock.side0|stock.top');
  for (const source of [top, edge]) {
    const all = resolveSplitTopologySource(receipt, source);
    assert.equal(all.status, 'ambiguous'); assert.equal(all.images.length, 2);
    assert.deepEqual(all.images.map(image => image.side), ['negative', 'positive']);
    for (const side of ['negative', 'positive']) {
      const resolved = resolveSplitTopologySource(receipt, source, side);
      assert.equal(resolved.status, 'unique'); assert.equal(resolved.image.side, side);
    }
  }
  assert.equal(resolveSplitTopologySource(receipt, left).status, 'unique');
  assert.deepEqual(resolveSplitTopologySource(receipt, left, 'positive'), { status: 'deleted' });
  assert.equal(resolveSplitTopologySource(receipt, left, 'negative').status, 'unique');
  assert.deepEqual(resolveSplitTopologySource(receipt, { kind: 'face', id: 'missing' }), { status: 'unmatched' });
  const retainedEdge = receipt.sides[0].mappings.find(row => row.source.kind === 'edge' && row.relation === 'retained').source;
  assert.deepEqual(resolveSplitTopologySource(receipt, retainedEdge, 'positive'), { status: 'deleted' });
  assert.deepEqual(resolveSplitTopologySource(receipt, { kind: 'edge', id: receipt.sides[0].generated.find(row => row.kind === 'edge').id }), { status: 'unmatched' });
});

test('both other coordinate axes and shifted original stock retain the same bounded mapping contract', () => {
  for (const [axis, at] of [['x', 3], ['y', 2], ['z', 7]]) {
    const doc = document({ axis, at });
    doc.features[0] = { ...doc.features[0], min: [-6, -4], max: [18, 12] }; doc.features[1].from = 3;
    const snapshot = evaluateCadPart(doc), receipt = splitTopologyEvolutionOf(snapshot, 'split');
    assert.deepEqual(receipt.plane, { axis, at });
    for (const side of receipt.sides) {
      assert.equal(side.mappings.filter(row => row.source.kind === 'face' && row.relation === 'modified').length, 4);
      assert.equal(side.mappings.filter(row => row.source.kind === 'edge' && row.relation === 'modified').length, 4);
      assert.equal(side.generated.length, 5);
    }
  }
});

test('Save and fresh Open reproduce the receipt, and parameter changes and downstream consumers use actual prefixes', () => {
  const snapshot = evaluateCadPart(document()), receipt = splitTopologyEvolutionOf(snapshot, 'split'), text = saveCadPart(snapshot);
  assert.ok(!text.includes('topology-evolution'));
  const opened = loadCadPart(text), reopenedReceipt = splitTopologyEvolutionOf(opened, 'split');
  assert.deepEqual(reopenedReceipt, receipt);
  assert.equal(resolveSplitTopologySource(reopenedReceipt, sourceOf(reopenedReceipt, 'face', 'stock.top')).status, 'ambiguous');
  const changed = reevaluate(snapshot, { parameters: { Cut: 12 } }), next = splitTopologyEvolutionOf(changed, 'split');
  assert.equal(next.plane.at, 12); assert.equal(receipt.plane.at, 9);
  for (const output of changed.outputs) close(brepMassProperties(output.brep, 1).volume, 1920, 'edited equal half', 1e-7);
  const downstreamDoc = document(); downstreamDoc.features.push({ id: 'moved', kind: 'translate', target: 'split/0', offset: [100, 0, 0] });
  const downstream = evaluateCadPart(downstreamDoc);
  assert.ok(!downstream.outputs.some(output => output.id === 'split/0'));
  assert.deepEqual(splitTopologyEvolutionOf(downstream, 'split'), receipt);
});

test('unsupported current Split inputs remain usable but have no bounded evolution receipt', () => {
  const reject = doc => {
    const snapshot = evaluateCadPart(doc), before = JSON.stringify(snapshot);
    assert.throws(() => splitTopologyEvolutionOf(snapshot, 'split'), error => error.code === 'CAPABILITY');
    assert.equal(JSON.stringify(snapshot), before);
  };
  reject(document({ normal: [1, 1, 0], at: 20 }));
  reject(document({ normal: [1, 0, 0], at: 9 }));
  const circle = document({ at: 1 }); circle.features[0] = { id: 'sketch', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 }; reject(circle);
  const drafted = document(); drafted.features[1].draft = 5; reject(drafted);
  const polygon = document(); polygon.features[0] = { id: 'sketch', kind: 'sketch', profile: 'polygon', points: [[0, 0], [24, 0], [24, 16], [0, 16]] }; reject(polygon);
  const moved = document(); moved.features.splice(2, 0, { id: 'moved', kind: 'translate', target: 'stock', offset: [1, 0, 0] }); moved.features.at(-1).target = 'moved'; reject(moved);
  const snapshot = evaluateCadPart(document());
  for (const feature of ['missing', 'stock']) assert.throws(() => splitTopologyEvolutionOf(snapshot, feature), error => error.code === 'REFERENCE');
});

test('actual native name and topology mismatch cannot be projected as valid source lineage', () => {
  const snapshot = evaluateCadPart(document()), native = snapshot.outputs[0].brep.faces[0], name = native.name;
  try {
    native.name = 'another-face';
    assert.throws(() => splitTopologyEvolutionOf(snapshot, 'split'), error => error.code === 'GEOMETRY');
  } finally { native.name = name; }
  const vertex = snapshot.outputs[0].brep.vertices[0], old = vertex.point[0];
  try {
    vertex.point[0] += 0.25;
    assert.throws(() => splitTopologyEvolutionOf(snapshot, 'split'), error => error.code === 'CAPABILITY');
  } finally { vertex.point[0] = old; }
  assert.equal(splitTopologyEvolutionOf(snapshot, 'split').sources.length, 18);
});

test('copied snapshots and synthetic or altered evolution claims are refused', () => {
  const snapshot = evaluateCadPart(document()), receipt = splitTopologyEvolutionOf(snapshot, 'split');
  assert.ok(Object.isFrozen(receipt) && Object.isFrozen(receipt.sides) && Object.isFrozen(receipt.sources[0]));
  assert.throws(() => splitTopologyEvolutionOf(structuredClone(snapshot), 'split'), error => error.code === 'INPUT');
  assert.throws(() => { receipt.sides[0].mappings[0].relation = 'deleted'; }, TypeError);
  const claimed = structuredClone(receipt); claimed.sides[0].mappings[0].relation = 'deleted';
  assert.throws(() => resolveSplitTopologySource(claimed, receipt.sources[0]), error => error.code === 'INPUT');
  assert.throws(() => resolveSplitTopologySource(receipt, { kind: 'vertex', id: 'missing' }), error => error.code === 'INPUT');
  assert.throws(() => resolveSplitTopologySource(receipt, receipt.sources[0], 'nearest'), error => error.code === 'INPUT');
});

// ---- Split by Sketch Curve & Split by Surface (exact analytic kernel + CadPart) ------------------------

test('splitSolidWithCurve: open V-bend polyline splits box with exact volume conservation', () => {
  const box = createBoxBrep(20, 20, 10, { origin: [0, 0, 0] });
  const boxVol = brepMassProperties(box, 1).volume;
  close(boxVol, 4000, 'box volume', 1e-6);

  // V-bend from (0, 8) -> (10, 12) -> (20, 8): area below curve in [0,20]x[0,20] is 20*8 + 0.5*20*4 = 200 mm^2 -> vol = 2000 mm^3
  const res = splitSolidWithCurve(
    box,
    {
      segments: [
        { kind: 'line', start: [0, 8], end: [10, 12] },
        { kind: 'line', start: [10, 12], end: [20, 8] },
      ],
      closed: false,
    },
    { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], normal: [0, 0, 1] },
    { id: 'v_bend_split', outputSide: 'both' },
  );

  assert.equal(res.method, 'sketch-open');
  assert.equal(res.pieces.length, 2);
  for (const p of res.pieces) {
    const chk = checkBrep(p, { strict: true });
    assert.equal(chk.valid, true, JSON.stringify(chk.issues));
  }
  const vNeg = brepMassProperties(res.negative, 1).volume;
  const vPos = brepMassProperties(res.positive, 1).volume;
  close(vNeg + vPos, boxVol, 'V-bend volume conservation', 1e-3);
  close(vNeg, 2000, 'V-bend negative half volume', 1e-2);
  close(vPos, 2000, 'V-bend positive half volume', 1e-2);
});

test('splitSolidWithCurve: open circular arc preserves exact analytic cylindrical split faces and conserves volume', () => {
  const box = createBoxBrep(20, 20, 10, { origin: [-10, -10, 0] });
  const boxVol = brepMassProperties(box, 1).volume;

  // Semicircle/arc crossing box from (-10, 0) to (10, 0) curving upward with center (0, -10), R = sqrt(200)
  const r = Math.hypot(10, 10);
  const res = splitSolidWithCurve(
    box,
    {
      segments: [
        { kind: 'arc', start: [-10, 0], end: [10, 0], center: [0, -10], direction: 'cw' },
      ],
      closed: false,
    },
    { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], normal: [0, 0, 1] },
    { id: 'arc_split', outputSide: 'both' },
  );

  assert.equal(res.method, 'sketch-open');
  assert.equal(res.pieces.length, 2);
  for (const p of res.pieces) {
    const chk = checkBrep(p, { strict: true });
    assert.equal(chk.valid, true, JSON.stringify(chk.issues));
    const hasCyl = p.faces.some(f => {
      try {
        const g = faceGeometry(f);
        return g.kind === 'cylinder' && Math.abs(g.r - r) < 1e-4;
      } catch {
        return false;
      }
    });
    assert.equal(hasCyl, true, 'expected exact analytic cylindrical split face');
  }
  const vNeg = brepMassProperties(res.negative, 1).volume;
  const vPos = brepMassProperties(res.positive, 1).volume;
  close(vNeg + vPos, boxVol, 'open arc volume conservation', 1e-3);
});

test('splitSolidWithCurve: closed circle profile splits plate into inner cylindrical plug and holed outer plate', () => {
  const plate = createBoxBrep(30, 30, 8, { origin: [-15, -15, 0] });
  const plateVol = brepMassProperties(plate, 1).volume;
  const radius = 6;
  const expectedPlugVol = Math.PI * radius * radius * 8;
  const expectedOuterVol = plateVol - expectedPlugVol;

  const res = splitSolidWithCurve(
    plate,
    {
      segments: [{ kind: 'arc', start: [radius, 0], center: [0, 0], direction: 'ccw' }],
      closed: true,
    },
    { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], normal: [0, 0, 1] },
    { id: 'circle_split', outputSide: 'both' },
  );

  assert.equal(res.method, 'sketch-closed');
  assert.equal(res.pieces.length, 2);
  for (const p of res.pieces) {
    const chk = checkBrep(p, { strict: true });
    assert.equal(chk.valid, true, JSON.stringify(chk.issues));
  }
  const vPlug = brepMassProperties(res.negative, 1).volume;
  const vOuter = brepMassProperties(res.positive, 1).volume;
  close(vPlug, expectedPlugVol, 'inner cylindrical plug volume', 1e-2);
  close(vOuter, expectedOuterVol, 'outer holed plate volume', 1e-2);
  close(vPlug + vOuter, plateVol, 'closed circle split volume conservation', 1e-3);
});

test('splitSolidWithSheet: curved extruded surface sheet and planar sheet split box with exact volume conservation', () => {
  const box = createBoxBrep(20, 20, 10, { origin: [-10, -10, 0] });
  const boxVol = brepMassProperties(box, 1).volume;

  // Build an open curved sheet via extrudeSurfaceSheet of an open circular arc spanning beyond the box
  const arcCurves = sketchToWorldCurves(
    'sheet_arc',
    {
      outer: [],
      openChain: [
        { kind: 'arc', start: [-15, 0], end: [15, 0], center: [0, -20], direction: 'cw' },
      ],
    },
  );
  const sheet = extrudeSurfaceSheet({
    id: 'curved_sheet',
    curves: arcCurves,
    axis: [0, 0, 1],
    distance: 20,
    direction: 'symmetric',
  });
  const res = splitSolidWithSheet(box, sheet.brep, { id: 'sheet_split', outputSide: 'both' });

  assert.equal(res.method, 'surface-sheet-exact');
  assert.equal(res.pieces.length, 2);
  for (const p of res.pieces) {
    const chk = checkBrep(p, { strict: true });
    assert.equal(chk.valid, true, JSON.stringify(chk.issues));
  }
  const vNeg = brepMassProperties(res.negative, 1).volume;
  const vPos = brepMassProperties(res.positive, 1).volume;
  close(vNeg + vPos, boxVol, 'curved sheet split volume conservation', 1e-2);

  // Planar sheet fast path
  const lineCurves = sketchToWorldCurves(
    'sheet_line',
    { outer: [], openChain: [{ kind: 'line', start: [-15, 2], end: [15, 2] }] },
  );
  const flatSheet = extrudeSurfaceSheet({
    id: 'flat_sheet',
    curves: lineCurves,
    axis: [0, 0, 1],
    distance: 20,
    direction: 'symmetric',
  });
  const flatRes = splitSolidWithSheet(box, flatSheet.brep, { id: 'flat_sheet_split', outputSide: 'both' });
  assert.equal(flatRes.method, 'surface-plane');
  assert.equal(flatRes.pieces.length, 2);
  close(
    brepMassProperties(flatRes.negative, 1).volume + brepMassProperties(flatRes.positive, 1).volume,
    boxVol,
    'planar sheet split volume conservation',
    1e-3,
  );
});

test('evaluateCadPart round-trip with split toolKind sketch and surface across outputSide modes', () => {
  // 1. Open sketch curve split (both, negative, positive)
  for (const outputSide of ['both', 'negative', 'positive']) {
    const snap = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'base_sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
        { id: 'stock', kind: 'extrude', sketch: 'base_sk', height: 10 },
        { id: 'cut_sk', kind: 'sketch', profile: 'polygon', points: [[0, 6], [10, 14], [20, 6]], closed: false },
        { id: 'sp', kind: 'split', target: 'stock', toolKind: 'sketch', toolSketch: 'cut_sk', outputSide },
      ],
    });
    if (outputSide === 'both') {
      assert.equal(snap.outputs.length, 2);
      const v0 = brepMassProperties(outputOf(snap, 'sp/0').brep, 1).volume;
      const v1 = brepMassProperties(outputOf(snap, 'sp/1').brep, 1).volume;
      close(v0 + v1, 4000, 'CadPart sketch split volume conservation', 1e-3);
    } else {
      assert.equal(snap.outputs.length, 1);
      const v = brepMassProperties(snap.outputs[0].brep, 1).volume;
      assert.ok(v > 100 && v < 3900, `expected single split piece volume in (100, 3900), got ${v}`);
    }
  }

  // 2. Curved surface split via surface-extrude + split toolKind: 'surface'
  const surfSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'base_sk', kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10] },
      { id: 'stock', kind: 'extrude', sketch: 'base_sk', height: 10 },
      {
        id: 'arc_sk',
        kind: 'sketch',
        profile: 'loop',
        closed: false,
        segments: [{ kind: 'arc', start: [-15, 0], center: [0, -20], direction: 'cw' }],
        end: [15, 0],
      },
      { id: 'cutter_surf', kind: 'surface-extrude', sketch: 'arc_sk', distance: 20, direction: 'symmetric' },
      { id: 'sp', kind: 'split', target: 'stock', toolKind: 'surface', toolSurface: 'cutter_surf', outputSide: 'both' },
    ],
  });
  const s0 = outputOf(surfSnap, 'sp/0');
  const s1 = outputOf(surfSnap, 'sp/1');
  assert.equal(checkBrep(s0.brep, { strict: true }).valid, true);
  assert.equal(checkBrep(s1.brep, { strict: true }).valid, true);
  close(
    brepMassProperties(s0.brep, 1).volume + brepMassProperties(s1.brep, 1).volume,
    4000,
    'CadPart surface split volume conservation',
    1e-2,
  );
});

test('splitSolidWithCurve & splitSolidWithSheet refuse non-crossing tools and non-finite inputs', () => {
  const box = createBoxBrep(10, 10, 10, { origin: [0, 0, 0] });

  // Non-crossing open curve (completely misses the box)
  assert.throws(
    () => splitSolidWithCurve(
      box,
      { segments: [{ kind: 'line', start: [0, 50], end: [10, 50] }], closed: false },
      { origin: [0, 0, 0], normal: [0, 0, 1] },
    ),
    err => /SELECTION/.test(err.message),
  );

  // Non-crossing sheet (completely misses the box)
  const farLine = sketchToWorldCurves(
    'far_line',
    { outer: [], openChain: [{ kind: 'line', start: [-5, 50], end: [15, 50] }] },
  );
  const farSheet = extrudeSurfaceSheet({
    id: 'far_sheet',
    curves: farLine,
    axis: [0, 0, 1],
    distance: 20,
    direction: 'symmetric',
  });
  assert.throws(
    () => splitSolidWithSheet(box, farSheet.brep),
    err => /SELECTION/.test(err.message),
  );

  // Non-finite inputs (NaN, Infinity, -Infinity) + zero normal
  for (const bad of makeNonFiniteValues().filter(v => !Number.isFinite(v))) {
    assert.throws(
      () => splitSolidWithCurve(
        box,
        { segments: [{ kind: 'line', start: [bad, 5], end: [10, 5] }], closed: false },
        { origin: [0, 0, 0], normal: [0, 0, 1] },
      ),
      err => err.code === 'INPUT',
    );
    assert.throws(
      () => splitSolidWithCurve(
        box,
        { segments: [{ kind: 'line', start: [0, 5], end: [10, 5] }], closed: false },
        { origin: [0, 0, 0], normal: [0, 0, bad] },
      ),
      err => err.code === 'INPUT',
    );
  }
  assert.throws(
    () => splitSolidWithCurve(
      box,
      { segments: [{ kind: 'line', start: [0, 5], end: [10, 5] }], closed: false },
      { origin: [0, 0, 0], normal: [0, 0, 0] },
    ),
    err => err.code === 'INPUT',
  );
});

test('splitSolidWithSheet: 180° and 360° revolved sheets with C0 interior knots split box without derivative crash (#5272)', () => {
  const box = createBoxBrep(40, 40, 40, { origin: [-20, -20, -20] });
  const meridian = lineCurve('meridian', [28, 0, -30], [34, 0, 30]);

  for (const angle of [180, 360]) {
    const sheet = revolveSurfaceSheet({
      id: `rev_${angle}`,
      curves: [meridian],
      axisOrigin: [25, 0, 0],
      axisDirection: [0, 0, 1],
      angle,
    });
    const res = splitSolidWithSheet(box, sheet.brep, { id: `split_rev_${angle}`, outputSide: 'both' });
    assert.equal(res.pieces.length, 2, `revolve ${angle}° must produce 2 pieces`);
    for (const piece of res.pieces) {
      assert.equal(checkBrep(piece, { strict: true }).valid, true);
    }
    const vols = res.pieces.map(p => brepMassProperties(p, 1).volume).sort((a, b) => a - b);
    assert.ok(vols[0] > 100 && vols[1] > 60000, `unexpected piece volumes for ${angle}°: ${vols}`);
    close(vols[0] + vols[1], 64000, `volume conservation (${angle}°)`, 1e-2);
    if (angle === 360) {
      // Closed-form numerical integral of circular cap area inside x <= 20 for r(z) = 3 + (z + 30) / 10, z in [-10, 20]:
      // int_{-10}^{20} [r^2 * acos(5/r) - 5 * sqrt(r^2 - 25)] dz = 299.505... mm^3.
      close(vols[0], 299.505, '360° revolved cone-box cap volume', 0.5);
    }
  }
});

test('splitSolidWithCurve: 3D splines on XZ, YZ, and tilted planes project onto sketch frame accurately (#5272)', () => {
  const box = createBoxBrep(40, 40, 40, { origin: [-20, -20, -20] });

  // XZ plane (normal +Y), horizontal 3D spline at z = +16 mm -> 40*40*4 = 6400 and 40*40*36 = 57600 mm^3
  const xzSpline = {
    kind: 'curve',
    id: 'xz_spl',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[-35, 0, 16], [0, 0, 16], [35, 0, 16]],
    weights: [1, 1, 1],
  };
  const resXZ = splitSolidWithCurve(
    box,
    { segments: [{ kind: 'spline', curve: xzSpline }], closed: false },
    { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], normal: [0, 1, 0] },
    { id: 'split_xz', outputSide: 'both' },
  );
  assert.equal(resXZ.pieces.length, 2);
  for (const p of resXZ.pieces) assert.equal(checkBrep(p, { strict: true }).valid, true);
  const volsXZ = resXZ.pieces.map(p => brepMassProperties(p, 1).volume).sort((a, b) => a - b);
  close(volsXZ[0], 6400, 'XZ small piece volume', 1e-2);
  close(volsXZ[1], 57600, 'XZ large piece volume', 1e-2);

  // YZ plane (normal +X), vertical 3D spline at y = +8 mm -> 40*12*40 = 19200 and 40*28*40 = 44800 mm^3
  const yzSpline = {
    kind: 'curve',
    id: 'yz_spl',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[0, 8, -35], [0, 8, 0], [0, 8, 35]],
    weights: [1, 1, 1],
  };
  const resYZ = splitSolidWithCurve(
    box,
    { segments: [{ kind: 'spline', curve: yzSpline }], closed: false },
    { origin: [0, 0, 0], u: [0, 1, 0], v: [0, 0, 1], normal: [1, 0, 0] },
    { id: 'split_yz', outputSide: 'both' },
  );
  assert.equal(resYZ.pieces.length, 2);
  for (const p of resYZ.pieces) assert.equal(checkBrep(p, { strict: true }).valid, true);
  const volsYZ = resYZ.pieces.map(p => brepMassProperties(p, 1).volume).sort((a, b) => a - b);
  close(volsYZ[0], 19200, 'YZ small piece volume', 1e-2);
  close(volsYZ[1], 44800, 'YZ large piece volume', 1e-2);

  // Translated & tilted plane (origin [5, -3, 2], normal [-0.8, 0, 0.6]) with 3D spline through origin
  const tiltedSpline = {
    kind: 'curve',
    id: 'tilted_spl',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[-25, -35, -38], [5, -3, 2], [35, 29, 42]],
    weights: [1, 1, 1],
  };
  const resTilted = splitSolidWithCurve(
    box,
    { segments: [{ kind: 'spline', curve: tiltedSpline }], closed: false },
    { origin: [5, -3, 2], normal: [-0.8, 0, 0.6] },
    { id: 'split_tilted', outputSide: 'both' },
  );
  assert.equal(resTilted.pieces.length, 2);
  for (const p of resTilted.pieces) assert.equal(checkBrep(p, { strict: true }).valid, true);
  const volsTilted = resTilted.pieces.map(p => brepMassProperties(p, 1).volume);
  close(volsTilted[0] + volsTilted[1], 64000, 'tilted plane spline volume conservation', 1e-2);
});

test('#6028: splitting multi-station smooth loft at exact C0 interior knot stations (z=14 and z=30) succeeds with exact volume conservation', () => {
  const roundedRect = (w, h, r, cy = 0) => {
    const x = w / 2, y0 = cy - h / 2, y1 = cy + h / 2;
    return [
      { kind: 'line', start: [-x + r, y0] },
      { kind: 'arc', start: [x - r, y0], center: [x - r, y0 + r], direction: 'ccw' },
      { kind: 'line', start: [x, y0 + r] },
      { kind: 'arc', start: [x, y1 - r], center: [x - r, y1 - r], direction: 'ccw' },
      { kind: 'line', start: [x - r, y1] },
      { kind: 'arc', start: [-x + r, y1], center: [-x + r, y1 - r], direction: 'ccw' },
      { kind: 'line', start: [-x, y1 - r] },
      { kind: 'arc', start: [-x, y0 + r], center: [-x + r, y0 + r], direction: 'ccw' },
    ];
  };
  const baseFeatures = [
    { id: 's0', kind: 'sketch', profile: 'loop', segments: roundedRect(66, 116, 28, 0) },
    { id: 's1', kind: 'sketch', profile: 'loop', segments: roundedRect(70, 120, 30, 0) },
    { id: 's2', kind: 'sketch', profile: 'loop', segments: roundedRect(56, 96, 24, 6) },
    { id: 's3', kind: 'sketch', profile: 'loop', segments: roundedRect(34, 58, 15, 10) },
    {
      id: 'hull',
      kind: 'loft',
      sections: [
        { sketch: 's0', z: 0 },
        { sketch: 's1', z: 14 },
        { sketch: 's2', z: 30 },
        { sketch: 's3', z: 40 },
      ],
      smooth: true,
    },
  ];
  const fullBrep = outputOf(evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: baseFeatures }), 'hull').brep;
  assert.equal(checkBrep(fullBrep, { strict: true }).valid, true);
  const fullVol = brepMassProperties(fullBrep, 1).volume;

  for (const stationZ of [14, 30]) {
    const splitSnap = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        ...baseFeatures,
        { id: `sp_${stationZ}`, kind: 'split', target: 'hull', axis: 'z', at: stationZ },
      ],
    });
    const b0 = outputOf(splitSnap, `sp_${stationZ}/0`).brep;
    const b1 = outputOf(splitSnap, `sp_${stationZ}/1`).brep;
    assert.equal(checkBrep(b0, { strict: true }).valid, true, `z=${stationZ} lower half strict`);
    assert.equal(checkBrep(b1, { strict: true }).valid, true, `z=${stationZ} upper half strict`);
    const v0 = brepMassProperties(b0, 1).volume;
    const v1 = brepMassProperties(b1, 1).volume;
    assert.ok(v0 > 1000 && v1 > 1000, `both halves must have positive volume at z=${stationZ}`);
    assert.ok(Math.abs((v0 + v1) - fullVol) / fullVol < 1e-7, `z=${stationZ} volume conservation: ${v0}+${v1} vs ${fullVol}`);
  }
});
