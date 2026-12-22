import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ancestorsOfEntity,
  buildCircularGeometryPattern,
  buildLinearGeometryPattern,
  CadPartError,
  checkBrep,
  checkOutput,
  evaluateCadPart,
  loadCadPart,
  massPropertiesOf,
  reevaluate,
  saveCadPart,
  traceEntityLineage,
  transformNativeGeometryAffine,
  validateAffineGeometryTransform,
  validateCircularGeometryPattern,
  validateLinearGeometryPattern,
  validateLineageTable,
} from '../dist/index.js';

const partDoc = (features, parameters = {}) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters,
  features,
});

function faceCentroids(brep, predicate = () => true) {
  const byName = new Map();
  for (const face of brep.faces) {
    const name = face.name ?? '';
    if (!predicate(name)) continue;
    const vIds = new Set(
      brep.coedges
        .filter(c => face.loops.includes(c.loop))
        .flatMap(c => brep.edges.find(e => e.id === c.edge).vertices),
    );
    const pts = [...vIds].map(id => brep.vertices.find(v => v.id === id).point);
    const centroid = [0, 1, 2].map(k => pts.reduce((sum, p) => sum + p[k], 0) / pts.length);
    assert.equal(byName.has(name), false, `duplicate face name ${name}`);
    byName.set(name, centroid);
  }
  return byName;
}

function assertStrictUnique(output, expectedBodies) {
  const strict = checkBrep(output.brep, { strict: true });
  assert.equal(strict.valid, true, `strict B-rep invalid: ${strict.issues.join('; ')}`);
  assert.equal(checkOutput(output).valid, true);
  if (expectedBodies !== undefined) assert.equal(output.bodyCount, expectedBodies);
  const faceNames = output.brep.faces.map(f => f.name);
  assert.ok(faceNames.every(n => typeof n === 'string' && n.length > 0), 'every face must have a persistent name');
  assert.equal(new Set(faceNames).size, faceNames.length, 'every face name must be unique');
  const edgeNames = output.brep.edges.map(e => e.name);
  assert.ok(edgeNames.every(n => typeof n === 'string' && n.length > 0), 'every edge must have a persistent name');
  assert.equal(new Set(edgeNames).size, edgeNames.length, 'every edge name must be unique');
  if (output.brep.lineage) {
    assert.equal(validateLineageTable(output.brep.lineage), null);
  }
}

test('multi-axis linear X -> linear Y keeps collision-free copy identities without swapping on spacing sign flip', () => {
  const doc = partDoc([
    { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'W' }, 8] },
    { id: 'n1', kind: 'extrude', sketch: 'n0', height: { parameter: 'H' } },
    { id: 'n2', kind: 'linear-pattern', target: 'n1', axis: 'x', spacing: { parameter: 'SX' }, count: 3 },
    { id: 'n3', kind: 'linear-pattern', target: 'n2', axis: 'y', spacing: 18, count: 2 },
  ], { W: 10, H: 5, SX: 20 });

  const s1 = evaluateCadPart(doc);
  const o1 = s1.outputs[0];
  assertStrictUnique(o1, 6);
  assert.ok(Math.abs(massPropertiesOf(o1).volume - 6 * 10 * 8 * 5) < 1e-7);

  const tops1 = faceCentroids(o1.brep, n => n.includes('.top'));
  assert.deepEqual([...tops1.keys()].sort(), [
    'n1.top',
    'n1.top@1',
    'n1.top@1@n3_1',
    'n1.top@2',
    'n1.top@2@n3_1',
    'n1.top@n3_1',
  ]);
  assert.deepEqual(tops1.get('n1.top@1').map(v => +v.toFixed(6)), [25, 4, 5]);
  assert.deepEqual(tops1.get('n1.top@n3_1').map(v => +v.toFixed(6)), [5, 22, 5]);

  // Flip SX from +20 to -20 and resize upstream W & H: stationary Y copy MUST keep n1.top@n3_1 (zero #1/#2 swap).
  const s2 = reevaluate(s1, { parameters: { W: 12, H: 7, SX: -20 } });
  const o2 = s2.outputs[0];
  assertStrictUnique(o2, 6);
  assert.ok(Math.abs(massPropertiesOf(o2).volume - 6 * 12 * 8 * 7) < 1e-7);
  const tops2 = faceCentroids(o2.brep, n => n.includes('.top'));
  assert.deepEqual([...tops2.keys()].sort(), [...tops1.keys()].sort());
  assert.deepEqual(tops2.get('n1.top@1').map(v => +v.toFixed(6)), [-14, 4, 7]);
  assert.deepEqual(tops2.get('n1.top@n3_1').map(v => +v.toFixed(6)), [6, 22, 7]);

  // Save & cold load round-trip exact parity.
  const reloaded = loadCadPart(saveCadPart(s2));
  assertStrictUnique(reloaded.outputs[0], 6);
  assert.deepEqual(reloaded.outputs[0].brep.faces.map(f => f.name).sort(), o2.brep.faces.map(f => f.name).sort());
  assert.ok(Math.abs(massPropertiesOf(reloaded.outputs[0]).volume - massPropertiesOf(o2).volume) < 1e-9);
});

test('chained mirror YZ -> mirror XZ on filleted+holed B-rep preserves distinct quadrant identities and emits mirror lineage', () => {
  const doc = partDoc([
    { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [6, 6], max: [{ parameter: 'XMAX' }, 20] },
    { id: 'n1', kind: 'extrude', sketch: 'n0', height: { parameter: 'H' }, from: 2 },
    { id: 'n2', kind: 'hole', target: 'n1', center: [14, 13], radius: { parameter: 'R' } },
    { id: 'n3', kind: 'fillet', target: 'n2', edges: ['n1.side0|n1.side1'], radius: 2 },
    { id: 'n4', kind: 'mirror', target: 'n3', plane: 'yz', keep: true },
    { id: 'n5', kind: 'mirror', target: 'n4', plane: 'xz', keep: true },
  ], { XMAX: 24, H: 10, R: 3 });

  const s1 = evaluateCadPart(doc);
  const o1 = s1.outputs[0];
  assertStrictUnique(o1, 4);

  const tops1 = faceCentroids(o1.brep, n => n.startsWith('n1.top'));
  assert.deepEqual([...tops1.keys()].sort(), [
    'n1.top',
    'n1.top@m',
    'n1.top@m@n5_m',
    'n1.top@n5_m',
  ]);
  // Verify exact quadrant signs for each persistent copy identity.
  assert.ok(tops1.get('n1.top')[0] > 0 && tops1.get('n1.top')[1] > 0);
  assert.ok(tops1.get('n1.top@m')[0] < 0 && tops1.get('n1.top@m')[1] > 0);
  assert.ok(tops1.get('n1.top@n5_m')[0] > 0 && tops1.get('n1.top@n5_m')[1] < 0);
  assert.ok(tops1.get('n1.top@m@n5_m')[0] < 0 && tops1.get('n1.top@m@n5_m')[1] < 0);

  // Mirror lineage: seed n1.top stays untrampled by copies, while every quadrant copy traces back to n1.top.
  assert.ok(o1.brep.lineage);
  assert.ok(o1.brep.lineage.entries.some(e => e.opId === 'n4' && e.opKind === 'mirror' && e.relation === 'generated' && e.targetEntityIds.includes('n1.top@m')));
  assert.ok(o1.brep.lineage.entries.some(e => e.opId === 'n5' && e.opKind === 'mirror' && e.relation === 'generated' && e.targetEntityIds.includes('n1.top@n5_m')));
  assert.ok(o1.brep.lineage.entries.some(e => e.opId === 'n5' && e.opKind === 'mirror' && e.relation === 'generated' && e.targetEntityIds.includes('n1.top@m@n5_m')));
  assert.deepEqual(traceEntityLineage(o1.brep.lineage, 'n1.top', 'face').targets, ['n1.top']);
  for (const copyFace of ['n1.top@m', 'n1.top@n5_m', 'n1.top@m@n5_m']) {
    assert.deepEqual(ancestorsOfEntity(o1.brep.lineage, copyFace, 'face'), ['n1.top']);
  }

  // Exact volume = 4 * ((18 * 14 - pi * 9 - (4 - pi)) * 10)
  const expectedVol = (xmax, h, r) => 4 * (((xmax - 6) * 14 - Math.PI * r * r - (4 - Math.PI)) * h);
  assert.ok(Math.abs(massPropertiesOf(o1).volume - expectedVol(24, 10, 3)) < 1e-4);

  // Upstream edit propagates to all 4 mirrored quadrants with exact volume and unchanged identities.
  const s2 = reevaluate(s1, { parameters: { XMAX: 28, H: 12, R: 2.5 } });
  const o2 = s2.outputs[0];
  assertStrictUnique(o2, 4);
  assert.deepEqual(o2.brep.faces.map(f => f.name).sort(), o1.brep.faces.map(f => f.name).sort());
  assert.ok(Math.abs(massPropertiesOf(o2).volume - expectedVol(28, 12, 2.5)) < 1e-4);
});

test('chained linear X -> circular Z and cut-feature-pattern -> body linear-pattern keep stable non-colliding identities', () => {
  // 1. linear X -> circular Z
  const polarDoc = partDoc([
    { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [25, -3], max: [31, 3] },
    { id: 'n1', kind: 'extrude', sketch: 'n0', height: { parameter: 'H' } },
    { id: 'n2', kind: 'linear-pattern', target: 'n1', axis: 'x', spacing: { parameter: 'SX' }, count: 2 },
    { id: 'n3', kind: 'circular-pattern', target: 'n2', axis: 'z', angle: 90, count: 4 },
  ], { H: 5, SX: 12 });

  const p1 = evaluateCadPart(polarDoc);
  assertStrictUnique(p1.outputs[0], 8);
  const pNames1 = [...faceCentroids(p1.outputs[0].brep, n => n.includes('.top')).keys()].sort();
  assert.deepEqual(pNames1, [
    'n1.top', 'n1.top@1',
    'n1.top@1@n3_1', 'n1.top@1@n3_2', 'n1.top@1@n3_3',
    'n1.top@n3_1', 'n1.top@n3_2', 'n1.top@n3_3',
  ]);
  const p2 = reevaluate(p1, { parameters: { H: 8, SX: -12 } });
  assertStrictUnique(p2.outputs[0], 8);
  assert.deepEqual([...faceCentroids(p2.outputs[0].brep, n => n.includes('.top')).keys()].sort(), pNames1);
  assert.ok(Math.abs(massPropertiesOf(p2.outputs[0]).volume - 8 * 6 * 6 * 8) < 1e-7);

  // 2. linear-feature-pattern (3 cuts) -> linear-pattern (2 plates)
  const cutBodyDoc = partDoc([
    { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 20] },
    { id: 'n1', kind: 'extrude', sketch: 'n0', height: { parameter: 'H' } },
    { id: 'n2', kind: 'sketch', profile: 'rectangle', min: [5, 5], max: [{ parameter: 'CX' }, 15] },
    { id: 'n3', kind: 'extrude', sketch: 'n2', height: { parameter: 'H' } },
    { id: 'n4', kind: 'difference', target: 'n1', tool: 'n3' },
    { id: 'n5', kind: 'linear-feature-pattern', target: 'n4', axis: 'x', spacing: 14, count: 3 },
    { id: 'n6', kind: 'linear-pattern', target: 'n5', axis: 'y', spacing: 30, count: 2 },
  ], { H: 6, CX: 11 });

  const c1 = evaluateCadPart(cutBodyDoc);
  assertStrictUnique(c1.outputs[0], 2);
  const cutSides1 = [...faceCentroids(c1.outputs[0].brep, n => n.startsWith('n3.side0')).keys()].sort();
  assert.deepEqual(cutSides1, [
    'n3.side0', 'n3.side0@1', 'n3.side0@1@n6_1', 'n3.side0@2', 'n3.side0@2@n6_1', 'n3.side0@n6_1',
  ]);
  assert.ok(Math.abs(massPropertiesOf(c1.outputs[0]).volume - 2 * (50 * 20 - 3 * 6 * 10) * 6) < 1e-6);

  // Upstream cut width + height edit propagates to all 6 cuts across both plates.
  const c2 = reevaluate(c1, { parameters: { H: 9, CX: 13 } });
  assertStrictUnique(c2.outputs[0], 2);
  assert.deepEqual([...faceCentroids(c2.outputs[0].brep, n => n.startsWith('n3.side0')).keys()].sort(), cutSides1);
  assert.ok(Math.abs(massPropertiesOf(c2.outputs[0]).volume - 2 * (50 * 20 - 3 * 8 * 10) * 9) < 1e-6);
});

test('beyond-rectangular profiles (slot arc-loop, cylinder, revolve, non-XY plane) qualify across pattern, mirror, rotate, scale, translate', () => {
  // 1. Arc-line slot loop -> circular Z 72° × 5
  const slotDoc = partDoc([
    {
      id: 'n0', kind: 'sketch', profile: 'loop', segments: [
        { kind: 'line', start: [20, -4] },
        { kind: 'arc', start: [30, -4], center: [30, 0], direction: 'ccw' },
        { kind: 'line', start: [30, 4] },
        { kind: 'arc', start: [20, 4], center: [20, 0], direction: 'ccw' },
      ],
    },
    { id: 'n1', kind: 'extrude', sketch: 'n0', height: { parameter: 'H' } },
    { id: 'n2', kind: 'circular-pattern', target: 'n1', axis: 'z', angle: 72, count: 5 },
  ], { H: 6 });
  const slot1 = evaluateCadPart(slotDoc);
  assertStrictUnique(slot1.outputs[0], 5);
  const slotArea = 10 * 8 + Math.PI * 16;
  assert.ok(Math.abs(massPropertiesOf(slot1.outputs[0]).volume - 5 * slotArea * 6) < 1e-4);
  const slot2 = reevaluate(slot1, { parameters: { H: 10 } });
  assertStrictUnique(slot2.outputs[0], 5);
  assert.ok(Math.abs(massPropertiesOf(slot2.outputs[0]).volume - 5 * slotArea * 10) < 1e-4);

  // 2. Cylinder -> rotate X 45° -> mirror YZ (keep: false) -> scale 1.5 -> translate
  const cylTransformDoc = partDoc([
    { id: 'n0', kind: 'sketch', profile: 'circle', center: [12, 0], radius: { parameter: 'R' } },
    { id: 'n1', kind: 'extrude', sketch: 'n0', height: 8 },
    { id: 'n2', kind: 'rotate', target: 'n1', axis: 'x', angle: 45, pivot: [12, 0, 4] },
    { id: 'n3', kind: 'mirror', target: 'n2', plane: 'yz', keep: false },
    { id: 'n4', kind: 'scale', target: 'n3', factor: 1.5, pivot: [-12, 0, 4] },
    { id: 'n5', kind: 'translate', target: 'n4', offset: [5, -10, 3] },
  ], { R: 4 });
  const cyl1 = evaluateCadPart(cylTransformDoc);
  assertStrictUnique(cyl1.outputs[0], 1);
  assert.ok(Math.abs(massPropertiesOf(cyl1.outputs[0]).volume - Math.PI * 16 * 8 * 1.5 ** 3) < 1e-4);
  const cyl2 = reevaluate(cyl1, { parameters: { R: 5 } });
  assertStrictUnique(cyl2.outputs[0], 1);
  assert.ok(Math.abs(massPropertiesOf(cyl2.outputs[0]).volume - Math.PI * 25 * 8 * 1.5 ** 3) < 1e-4);
  assert.deepEqual(cyl2.outputs[0].brep.faces.map(f => f.name).sort(), cyl1.outputs[0].brep.faces.map(f => f.name).sort());

  // 3. Revolve -> linear-pattern X & mirror XZ
  const revDoc = partDoc([
    { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [10, 4], max: [{ parameter: 'RMAX' }, 12] },
    { id: 'n1', kind: 'revolve', sketch: 'n0', axis: { origin: [0, 0], direction: 'y' }, angle: 180 },
    { id: 'n2', kind: 'mirror', target: 'n1', plane: 'xz', keep: true },
  ], { RMAX: 16 });
  const rev1 = evaluateCadPart(revDoc);
  assertStrictUnique(rev1.outputs[0], 2);
  // Half-torus-like washer volume: 0.5 * pi * (Rmax^2 - Rmin^2) * height, doubled by mirror
  const revVol = rmax => Math.PI * (rmax * rmax - 100) * 8;
  assert.ok(Math.abs(massPropertiesOf(rev1.outputs[0]).volume - revVol(16)) < 1e-3);
  const rev2 = reevaluate(rev1, { parameters: { RMAX: 20 } });
  assertStrictUnique(rev2.outputs[0], 2);
  assert.ok(Math.abs(massPropertiesOf(rev2.outputs[0]).volume - revVol(20)) < 1e-3);

  // 4. Non-XY plane sketch (YZ plane) -> linear-pattern Y -> mirror YZ (keep: true)
  const yzDoc = partDoc([
    { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'W' }, 8], plane: { origin: [10, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] } },
    { id: 'n1', kind: 'extrude', sketch: 'n0', height: 6 },
    { id: 'n2', kind: 'linear-pattern', target: 'n1', axis: 'y', spacing: 20, count: 3 },
    { id: 'n3', kind: 'mirror', target: 'n2', plane: 'yz', keep: true },
  ], { W: 12 });
  const yz1 = evaluateCadPart(yzDoc);
  assertStrictUnique(yz1.outputs[0], 6);
  assert.ok(Math.abs(massPropertiesOf(yz1.outputs[0]).volume - 6 * 12 * 8 * 6) < 1e-6);
  const yz2 = reevaluate(yz1, { parameters: { W: 15 } });
  assertStrictUnique(yz2.outputs[0], 6);
  assert.ok(Math.abs(massPropertiesOf(yz2.outputs[0]).volume - 6 * 15 * 8 * 6) < 1e-6);
  assert.deepEqual(yz2.outputs[0].brep.faces.map(f => f.name).sort(), yz1.outputs[0].brep.faces.map(f => f.name).sort());
});

test('refused pattern, mirror, and transform replacements throw typed errors and preserve accepted snapshot', () => {
  const acceptedDoc = partDoc([
    { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [5, 5], max: [15, 13] },
    { id: 'n1', kind: 'extrude', sketch: 'n0', height: 8 },
    { id: 'n2', kind: 'linear-pattern', target: 'n1', axis: 'x', spacing: 20, count: 3 },
  ]);
  const accepted = evaluateCadPart(acceptedDoc);
  const beforeVol = massPropertiesOf(accepted.outputs[0]).volume;
  const beforeNames = accepted.outputs[0].brep.faces.map(f => f.name).sort();

  const invalidCases = [
    [partDoc([...acceptedDoc.features.slice(0, 2), { id: 'n2', kind: 'linear-pattern', target: 'n1', axis: 'x', spacing: 0, count: 3 }]), 'PARAMETER'],
    [partDoc([...acceptedDoc.features.slice(0, 2), { id: 'n2', kind: 'linear-pattern', target: 'n1', axis: 'x', spacing: 20, count: 65 }]), 'INPUT'],
    [partDoc([...acceptedDoc.features.slice(0, 2), { id: 'n2', kind: 'circular-pattern', target: 'n1', axis: 'x', angle: 400, count: 4 }]), 'INPUT'],
    [partDoc([...acceptedDoc.features.slice(0, 2), { id: 'n2', kind: 'circular-pattern', target: 'n1', axis: 'z', angle: 0, count: 4 }]), 'INPUT'],
    [partDoc([...acceptedDoc.features.slice(0, 2), { id: 'n2', kind: 'mirror', target: 'n1', plane: 'diagonal', keep: true }]), 'INPUT'],
    [partDoc([...acceptedDoc.features.slice(0, 2), { id: 'n2', kind: 'scale', target: 'n1', factor: 0 }]), 'INPUT'],
    [partDoc([...acceptedDoc.features.slice(0, 2), { id: 'n2', kind: 'scale', target: 'n1', factor: -2 }]), 'INPUT'],
    [partDoc([...acceptedDoc.features.slice(0, 2), { id: 'n2', kind: 'rotate', target: 'n1', axis: 'z', angle: Infinity }]), 'INPUT'],
  ];

  for (const [badDoc, expectedCode] of invalidCases) {
    assert.throws(
      () => reevaluate(accepted, { document: badDoc }),
      err => err instanceof CadPartError && err.code === expectedCode,
    );
  }

  // Accepted snapshot remains completely intact and unchanged.
  assert.equal(massPropertiesOf(accepted.outputs[0]).volume, beforeVol);
  assert.deepEqual(accepted.outputs[0].brep.faces.map(f => f.name).sort(), beforeNames);
  assertStrictUnique(accepted.outputs[0], 3);
});

test('low-level native geometry linear/circular patterns and affine transform validate cold rebuild and refuse singular/invalid inputs', () => {
  const curve = {
    kind: 'curve',
    id: 'seed_arc',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[10, 0, 0], [10, 10, 0], [0, 10, 0]],
    weights: [1, Math.SQRT1_2, 1],
  };

  const lin = buildLinearGeometryPattern(curve, {
    patternId: 'lin_pat',
    idPrefix: 'lin_copy',
    count: 4,
    spacingMM: [0, 0, 12],
    maximumCopyObservations: 32,
  });
  assert.equal(lin.instances.length, 4);
  assert.deepEqual(lin.report.activeGeometryIds, ['seed_arc', 'lin_copy_1', 'lin_copy_2', 'lin_copy_3']);
  assert.equal(validateLinearGeometryPattern(lin).maximumPointDifferenceMM, 0);

  const circ = buildCircularGeometryPattern(curve, {
    patternId: 'circ_pat',
    idPrefix: 'circ_copy',
    count: 4,
    axisOriginMM: [0, 0, 0],
    axisDirection: [0, 0, 1],
    angleStepDegrees: 90,
    maximumCopyObservations: 32,
  });
  assert.equal(circ.instances.length, 4);
  assert.deepEqual(circ.report.activeGeometryIds, ['seed_arc', 'circ_copy_1', 'circ_copy_2', 'circ_copy_3']);
  assert.ok(validateCircularGeometryPattern(circ).maximumPointDifferenceMM < 1e-12);

  // Mirror across YZ plane (det = -1 -> reversed handedness).
  const mirrored = transformNativeGeometryAffine(
    curve,
    [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
    { geometryId: 'seed_arc_m', maximumObservations: 16 },
  );
  assert.equal(mirrored.report.handedness, 'reversed');
  assert.equal(validateAffineGeometryTransform(mirrored).maximumPointDifference, 0);

  // Refusals: zero spacing, duplicate ID, singular matrix.
  assert.throws(() => buildLinearGeometryPattern(curve, { patternId: 'bad', idPrefix: 'c', count: 2, spacingMM: [0, 0, 0], maximumCopyObservations: 16 }));
  assert.throws(() => buildCircularGeometryPattern(curve, { patternId: 'seed_arc', idPrefix: 'c', count: 2, axisOriginMM: [0, 0, 0], axisDirection: [0, 0, 1], angleStepDegrees: 90, maximumCopyObservations: 16 }));
  assert.throws(() => transformNativeGeometryAffine(curve, [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], { geometryId: 'singular_copy', maximumObservations: 16 }));
});

test('native linear-pattern result: "separate" emits independent valid bodies, chains 2D grids without face-name collisions, and refuses invalid result values (#4180)', () => {
  const baseFeatures = [
    { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 12] },
    { id: 'n1', kind: 'extrude', sketch: 'n0', height: 8 },
  ];

  // 1. 1D separate linear pattern (negative spacing)
  const sep1d = evaluateCadPart(partDoc([
    ...baseFeatures,
    { id: 'n2', kind: 'linear-pattern', target: 'n1', axis: 'x', spacing: -20, count: 3, result: 'separate' },
  ]));
  assert.equal(sep1d.outputs.length, 3);
  assert.deepEqual(sep1d.outputs.map(o => o.id), ['n2/0', 'n2/1', 'n2/2']);
  const xs = sep1d.outputs.map(o => {
    assertStrictUnique(o, 1);
    assert.ok(Math.abs(massPropertiesOf(o).volume - 960) < 1e-6);
    return Math.round(massPropertiesOf(o).centroid[0]);
  });
  assert.deepEqual(xs, [5, -15, -35]);

  // 2. Chained 2D separate grid (3x2 = 6 independent solids)
  const sep2d = evaluateCadPart(partDoc([
    ...baseFeatures,
    { id: 'n2', kind: 'linear-pattern', target: 'n1', axis: 'x', spacing: 20, count: 3, result: 'separate' },
    { id: 'n3', kind: 'linear-pattern', target: 'n2', axis: 'y', spacing: 25, count: 2, result: 'separate' },
  ]));
  assert.equal(sep2d.outputs.length, 6);
  const allFaceNames = new Set();
  for (const out of sep2d.outputs) {
    assertStrictUnique(out, 1);
    assert.ok(Math.abs(massPropertiesOf(out).volume - 960) < 1e-6);
    for (const face of out.brep.faces) {
      assert.equal(allFaceNames.has(face.name), false, `duplicate face name across 2D separate grid: ${face.name}`);
      allFaceNames.add(face.name);
    }
  }

  // 3. Switching stage 2 from separate -> one unions all 6 copies into 1 body with zero face-name collisions
  const joined2d = evaluateCadPart(partDoc([
    ...baseFeatures,
    { id: 'n2', kind: 'linear-pattern', target: 'n1', axis: 'x', spacing: 20, count: 3, result: 'separate' },
    { id: 'n3', kind: 'linear-pattern', target: 'n2', axis: 'y', spacing: 25, count: 2, result: 'one' },
  ]));
  assert.equal(joined2d.outputs.length, 1);
  assertStrictUnique(joined2d.outputs[0], 6);
  assert.ok(Math.abs(massPropertiesOf(joined2d.outputs[0]).volume - 6 * 960) < 1e-5);

  // 4. Invalid result value throws typed INPUT error
  assert.throws(
    () => evaluateCadPart(partDoc([
      ...baseFeatures,
      { id: 'n2', kind: 'linear-pattern', target: 'n1', axis: 'x', spacing: 20, count: 2, result: 'bogus' },
    ])),
    err => err instanceof CadPartError && err.code === 'INPUT',
  );
});

test('X/Y non-90° circular pattern, custom 3D axisVector circular pattern, oblique linear pattern, and associative planeFace mirror evaluate strictly', () => {
  // 1. X-axis 60° circular pattern (6 disjoint copies around pivot [0, 0, 0])
  const xCirc = evaluateCadPart(partDoc([
    { id: 's0', kind: 'sketch', profile: 'rectangle', min: [0, 18], max: [8, 24] },
    { id: 'b0', kind: 'extrude', sketch: 's0', height: 4 },
    { id: 'cp', kind: 'circular-pattern', target: 'b0', axis: 'x', angle: 60, count: 6, pivot: [0, 0, 0] },
  ]));
  assert.ok(Math.abs(massPropertiesOf(xCirc.outputs[0]).volume - 6 * (8 * 6 * 4)) < 1e-4);

  // 2. Oblique 3D direction linear pattern ([3, 4, 0] unit step * 20 mm -> [12, 16, 0] per step)
  const obLin = evaluateCadPart(partDoc([
    { id: 's0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [6, 6] },
    { id: 'b0', kind: 'extrude', sketch: 's0', height: 5 },
    { id: 'lp', kind: 'linear-pattern', target: 'b0', direction: [3, 4, 0], spacing: 20, count: 3, result: 'separate' },
  ]));
  assert.equal(obLin.outputs.length, 3);
  for (let k = 0; k < 3; k++) {
    const c = massPropertiesOf(obLin.outputs[k]).centroid;
    assert.ok(Math.hypot(c[0] - (3 + 12 * k), c[1] - (3 + 16 * k), c[2] - 2.5) < 1e-6);
  }

  // 2b. Custom 3D axisVector ([1, 1, 0]) circular pattern
  const obCirc = evaluateCadPart(partDoc([
    { id: 's0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [6, 6] },
    { id: 'b0', kind: 'extrude', sketch: 's0', height: 4, from: 14 },
    { id: 'cp', kind: 'circular-pattern', target: 'b0', axisVector: [1, 1, 0], angle: 120, count: 3, pivot: [0, 0, 0] },
  ]));
  assert.ok(Math.abs(massPropertiesOf(obCirc.outputs[0]).volume - 3 * (6 * 6 * 4)) < 1e-4);

  // 3. Associative planeFace mirror across a tilted/drafted planar face that updates on upstream dimension change
  const mirDoc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: { w: 15 },
    features: [
      { id: 's0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'w' }, 10] },
      { id: 'b0', kind: 'extrude', sketch: 's0', height: 8 },
      { id: 'm0', kind: 'mirror', target: 'b0', planeFace: 'b0.side1', keep: true },
    ],
  };
  const mir1 = evaluateCadPart(mirDoc);
  assert.ok(Math.abs(massPropertiesOf(mir1.outputs[0]).volume - 2 * (15 * 10 * 8)) < 1e-4);
  const mir2 = reevaluate(mir1, { parameters: { w: 22 } });
  assert.ok(Math.abs(massPropertiesOf(mir2.outputs[0]).volume - 2 * (22 * 10 * 8)) < 1e-4);
});
