import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, outputOf, massPropertiesOf, checkBrep, reevaluate, saveCadPart, loadCadPart, CadPartError } from '../dist/index.js';

// Fixed K06 oracle: world mm, volume mm3, density 1 g/cm3. No observed output defines the expectations.
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 1e-9 * Math.max(1, Math.abs(expected)), `${actual} != ${expected}`);
const rect = (id, min, max) => ({ id, kind: 'sketch', profile: 'rectangle', min, max });
const base = () => [rect('s', [0, 0], [40, 30]), { id: 'base', kind: 'extrude', sketch: 's', height: 10 }];
const rib = () => ({ id: 'rib', kind: 'rib', target: 'base', min: [10, 14, 9], max: [30, 16, { parameter: 'top' }] });
const doc = (features = [...base(), rib()]) => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: { top: 15 }, features });
function shape(snapshot, volume = 12200, top = 15) {
  assert.equal(snapshot.outputs.length, 1);
  const out = outputOf(snapshot, 'rib');
  assert.equal(out.bodyCount, 1); assert.equal(out.brep.bodies[0].kind, 'solid');
  const report = checkBrep(out.brep); assert.equal(report.valid, true, report.issues.join('\n')); assert.equal(report.issues.length, 0);
  const mass = massPropertiesOf(out, 1); close(mass.volume, volume); close(mass.mass, volume / 1000);
  for (const [kind, expected] of [['min', [0, 0, 0]], ['max', [40, 30, top]]]) {
    for (let k = 0; k < 3; k++) close(Math[kind](...out.brep.vertices.map(v => v.point[k])), expected[k]);
  }
  return out;
}
const refused = (input, code, message) => assert.throws(() => evaluateCadPart(input), e => e instanceof CadPartError && e.code === code && e.feature === 'rib' && message.test(e.message));

test('rib: positive material overlap joins one rectangular rib, preserves Dim and codec, and reevaluates atomically', () => {
  const input = doc(), before = structuredClone(input), accepted = evaluateCadPart(input), saved = structuredClone(accepted.document);
  const out = shape(accepted); assert.deepEqual(input, before);
  // 240 mm3 rib minus 40 mm3 overlap adds 200 mm3 to the 12000 mm3 base.
  close(massPropertiesOf(out, 1).mass, 12.2);
  const text = saveCadPart(accepted), reopened = loadCadPart(text);
  assert.deepEqual(reopened.document, accepted.document); assert.deepEqual(outputOf(reopened, 'rib').brep, out.brep);
  assert.deepEqual(massPropertiesOf(outputOf(reopened, 'rib'), 1), massPropertiesOf(out, 1));
  shape(reevaluate(accepted, { parameters: { top: 16 } }), 12240, 16);
  assert.throws(() => reevaluate(accepted, { parameters: { top: 9 } }), e => e instanceof CadPartError && e.code === 'PARAMETER' && e.feature === 'rib');
  assert.deepEqual(accepted.document, saved); assert.equal(saveCadPart(accepted), text); shape(accepted);
});

test('rib: face, edge and point contact, separation, containment and empty hole space cannot masquerade as added rib material', () => {
  for (const [min, max] of [
    [[10, 14, 10], [30, 16, 15]], // Face contact only.
    [[40, 14, 10], [45, 16, 15]], // Edge contact only.
    [[40, 30, 10], [45, 35, 15]], // Point contact only.
    [[10, 14, 11], [30, 16, 15]], // Separated above the body.
  ]) refused(doc([...base(), { ...rib(), min, max }]), 'GEOMETRY', /positive volume overlap/);
  refused(doc([...base(), { ...rib(), min: [10, 14, 2], max: [30, 16, 8] }]), 'GEOMETRY', /add positive volume/);
  const hole = [[8, 12], [32, 12], [32, 18], [8, 18]].map(start => ({ kind: 'line', start }));
  const windowed = base(); windowed[0].holes = [hole];
  // Its AABB overlaps the base AABB, but the whole rib lies in a through window.
  refused(doc([...windowed, { ...rib(), min: [10, 14, 2], max: [30, 16, 8] }]), 'GEOMETRY', /positive volume overlap/);
});

test('rib: malformed sizes, references and multiple physical bodies are typed refusals without input mutation', () => {
  for (const [min, max] of [
    [[10, 14, 9], [10, 16, 15]], [[30, 14, 9], [10, 16, 15]],
    [[10, 14, 9], [30, 16, Infinity]], [[10, 14, 9], [30, 16, 10001]],
  ]) {
    const input = doc([...base(), { ...rib(), min, max }]), before = structuredClone(input);
    refused(input, 'PARAMETER', /rib min|finite|10000/); assert.deepEqual(input, before);
  }
  for (const target of ['missing', 'rib']) refused(doc([...base(), { ...rib(), target }]), 'REFERENCE', /earlier feature/);
  // A Boolean union can have one Part while still containing two disjoint physical bodies.
  const two = [...base(), rect('otherSketch', [50, 0], [60, 10]), { id: 'other', kind: 'extrude', sketch: 'otherSketch', height: 10 },
    { id: 'both', kind: 'union', target: 'base', tool: 'other' }, { ...rib(), target: 'both' }];
  refused(doc(two), 'REFERENCE', /one nonempty solid/);
});

const circleLoop = (cx, cy, r) => [{ kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' }];
const roundedRectLoop = (x0, y0, x1, y1, r) => [
  { kind: 'line', start: [x0 + r, y0] },
  { kind: 'arc', start: [x1 - r, y0], center: [x1 - r, y0 + r], direction: 'ccw' },
  { kind: 'line', start: [x1, y0 + r] },
  { kind: 'arc', start: [x1, y1 - r], center: [x1 - r, y1 - r], direction: 'ccw' },
  { kind: 'line', start: [x1 - r, y1] },
  { kind: 'arc', start: [x0 + r, y1], center: [x0 + r, y1 - r], direction: 'ccw' },
  { kind: 'line', start: [x0, y1 - r] },
  { kind: 'arc', start: [x0, y0 + r], center: [x0 + r, y0 + r], direction: 'ccw' },
];

function checkStrictSolid(snapshot, id, expectedVolume, { genus, tol = 1e-9 } = {}) {
  assert.equal(snapshot.outputs.length, 1);
  const out = outputOf(snapshot, id);
  assert.equal(out.bodyCount, 1);
  assert.equal(out.brep.bodies.length, 1);
  assert.equal(out.brep.bodies[0].kind, 'solid');
  assert.equal(out.brep.shells.length, 1);
  assert.equal(out.brep.shells[0].closed, true);
  const report = checkBrep(out.brep, { strict: true });
  assert.equal(report.valid, true, report.issues.join('\n'));
  assert.equal(report.issues.length, 0);
  if (genus !== undefined) assert.equal(report.topology[0].genus, genus);
  const mass = massPropertiesOf(out, 1);
  assert.ok(Math.abs(mass.volume - expectedVolume) <= tol * Math.max(1, Math.abs(expectedVolume)),
    `${mass.volume} != ${expectedVolume}`);
  return out;
}

test('rib (#1169): upright plate with circular hole (hole feature or multi-loop sketch) succeeds with strict B-rep and round-trips', () => {
  const plateVol = 60 * 40 * 10;
  const holeVol = Math.PI * 9 * 10;
  const ribAdd = (top) => 50 * 4 * (top - 10);

  // Via hole feature
  const holeFeatureDoc = {
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: { top: 24 },
    features: [
      rect('s', [0, 0], [60, 40]),
      { id: 'base', kind: 'extrude', sketch: 's', height: 10 },
      { id: 'h', kind: 'hole', target: 'base', center: [10, 10], radius: 3 },
      { id: 'rib', kind: 'rib', target: 'h', min: [5, 28, 5], max: [55, 32, { parameter: 'top' }] },
    ],
  };
  const snap1 = evaluateCadPart(holeFeatureDoc);
  const out1 = checkStrictSolid(snap1, 'rib', plateVol - holeVol + ribAdd(24), { genus: 1 });
  assert.equal(out1.representation, 'upright');
  const reopened1 = loadCadPart(saveCadPart(snap1));
  checkStrictSolid(reopened1, 'rib', plateVol - holeVol + ribAdd(24), { genus: 1 });
  assert.deepEqual(outputOf(reopened1, 'rib').brep, out1.brep);
  // Parameter edit reevaluation preserves hole and updates rib height cleanly
  checkStrictSolid(reevaluate(snap1, { parameters: { top: 28 } }), 'rib', plateVol - holeVol + ribAdd(28), { genus: 1 });

  // Via multi-loop holed sketch
  const holedSketchDoc = {
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { ...rect('s', [0, 0], [60, 40]), holes: [circleLoop(10, 10, 3)] },
      { id: 'base', kind: 'extrude', sketch: 's', height: 10 },
      { id: 'rib', kind: 'rib', target: 'base', min: [5, 28, 5], max: [55, 32, 24] },
    ],
  };
  const snap2 = evaluateCadPart(holedSketchDoc);
  const out2 = checkStrictSolid(snap2, 'rib', plateVol - holeVol + ribAdd(24), { genus: 1 });
  const reopened2 = loadCadPart(saveCadPart(snap2));
  assert.deepEqual(outputOf(reopened2, 'rib').brep, out2.brep);
});

test('rib (#1169): curved outer walls (rounded-rectangle plate, cylinder) and rib intersecting a circular hole', () => {
  // Rounded-rectangle plate with R=5 corner arcs + R=3 circular hole + rib
  const rrVol = (60 * 40 - (4 - Math.PI) * 25) * 10 - Math.PI * 9 * 10 + 40 * 4 * 12;
  const rrSnap = evaluateCadPart(doc([
    { id: 's', kind: 'sketch', profile: 'loop', segments: roundedRectLoop(0, 0, 60, 40, 5), holes: [circleLoop(10, 10, 3)] },
    { id: 'base', kind: 'extrude', sketch: 's', height: 10 },
    { id: 'rib', kind: 'rib', target: 'base', min: [10, 26, 5], max: [50, 30, 22] },
  ]));
  checkStrictSolid(rrSnap, 'rib', rrVol, { genus: 1 });

  // Cylinder (curved outer wall) + rib
  const cylSnap = evaluateCadPart(doc([
    { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
    { id: 'base', kind: 'extrude', sketch: 's', height: 10 },
    { id: 'rib', kind: 'rib', target: 'base', min: [0, -1, 9], max: [2, 1, 15] },
  ]));
  checkStrictSolid(cylSnap, 'rib', Math.PI * 100 * 10 + 2 * 2 * 5, { genus: 0 });

  // Rib directly crossing through a circular hole (R=4 at (30,20), rib y in [18,22])
  const twoCaps = 2 * 16 * (Math.PI / 3 - Math.sqrt(3) / 4);
  const crossingVol = 5 * (2400 - 16 * Math.PI) + 5 * (2400 - twoCaps) + 10 * (20 * 4);
  const crossingSnap = evaluateCadPart(doc([
    rect('s', [0, 0], [60, 40]),
    { id: 'base', kind: 'extrude', sketch: 's', height: 10 },
    { id: 'h', kind: 'hole', target: 'base', center: [30, 20], radius: 4 },
    { id: 'rib', kind: 'rib', target: 'h', min: [20, 18, 5], max: [40, 22, 20] },
  ]));
  checkStrictSolid(crossingSnap, 'rib', crossingVol, { genus: 2 });
});

test('rib (#1169): practical mounting plates, filleted plates, L-brackets, and blind-drill-hole targets', () => {
  // Multi-hole mounting plate (4 corner holes + central bore + 2 cross ribs)
  const mountVol = 60 * 40 * 10 - 4 * Math.PI * 6.25 * 10 - Math.PI * 36 * 10 + 32 * 3 * 12 + 32 * 3 * 12;
  const mountSnap = evaluateCadPart(doc([
    { ...rect('s', [0, 0], [60, 40]), holes: [
      circleLoop(8, 8, 2.5), circleLoop(52, 8, 2.5), circleLoop(52, 32, 2.5), circleLoop(8, 32, 2.5), circleLoop(30, 20, 6),
    ] },
    { id: 'base', kind: 'extrude', sketch: 's', height: 10 },
    { id: 'r1', kind: 'rib', target: 'base', min: [14, 8, 5], max: [46, 11, 22] },
    { id: 'rib', kind: 'rib', target: 'r1', min: [14, 29, 5], max: [46, 32, 22] },
  ]));
  checkStrictSolid(mountSnap, 'rib', mountVol, { genus: 5 });

  // Plate with top-edge fillet + circular hole + rib (general curved B-rep union path)
  const topFilletVol = 60 * 40 * 10 - (1 - Math.PI / 4) * 4 * 60 - Math.PI * 9 * 10 + 50 * 4 * 14;
  const filletedSnap = evaluateCadPart(doc([
    rect('s', [0, 0], [60, 40]),
    { id: 'base', kind: 'extrude', sketch: 's', height: 10 },
    { id: 'h', kind: 'hole', target: 'base', center: [10, 10], radius: 3 },
    { id: 'f', kind: 'fillet', target: 'h', edges: ['base.side0|base.top'], radius: 2 },
    { id: 'rib', kind: 'rib', target: 'f', min: [5, 28, 5], max: [55, 32, 24] },
  ]));
  checkStrictSolid(filletedSnap, 'rib', topFilletVol, { genus: 1, tol: 1e-6 });

  // L-bracket with concave fillet + 2 mounting holes + reinforcing rib crossing the fillet
  const bracketVol = 60 * 40 * 8 + 8 * 40 * 32 + (1 - Math.PI / 4) * 9 * (40 - 4) - 2 * Math.PI * 9 * 8 + 3072;
  const bracketSnap = evaluateCadPart(doc([
    rect('s1', [0, 0], [60, 40]),
    { id: 'base', kind: 'extrude', sketch: 's1', height: 8 },
    rect('s2', [0, 0], [8, 40]),
    { id: 'wall', kind: 'extrude', sketch: 's2', from: 8, height: 32 },
    { id: 'bracket', kind: 'union', target: 'base', tool: 'wall' },
    { id: 'fil', kind: 'fillet', target: 'bracket', edges: ['base.top|wall.side1'], radius: 3 },
    { id: 'h1', kind: 'hole', target: 'fil', center: [45, 10], radius: 3 },
    { id: 'h2', kind: 'hole', target: 'h1', center: [45, 30], radius: 3 },
    { id: 'rib', kind: 'rib', target: 'h2', min: [4, 18, 4], max: [40, 22, 32] },
  ]));
  const bracketOut = checkStrictSolid(bracketSnap, 'rib', bracketVol, { genus: 2, tol: 1e-6 });
  const bracketReopened = loadCadPart(saveCadPart(bracketSnap));
  assert.deepEqual(outputOf(bracketReopened, 'rib').brep, bracketOut.brep);

  // Plate with blind-drill-hole (118-deg cone tip) + rib
  const tipH = 3 / Math.tan(59 * Math.PI / 180);
  const bdVol = 60 * 40 * 20 - Math.PI * 9 * (8 + tipH / 3) + 50 * 4 * 10;
  const bdSnap = evaluateCadPart(doc([
    rect('s', [0, 0], [60, 40]),
    { id: 'base', kind: 'extrude', sketch: 's', height: 20 },
    { id: 'bd', kind: 'blind-drill-hole', target: 'base', face: 'base.top', center: [12, 12], radius: 3, depth: 8 },
    { id: 'rib', kind: 'rib', target: 'bd', min: [5, 28, 15], max: [55, 32, 30] },
  ]));
  checkStrictSolid(bdSnap, 'rib', bdVol, { genus: 0, tol: 1e-6 });
});

test('rib (#1169): zero-overlap, containment, tangent, and hole-interior refusals hold on holed and curved targets', () => {
  const holed = [
    rect('s', [0, 0], [60, 40]),
    { id: 'base', kind: 'extrude', sketch: 's', height: 10 },
    { id: 'h', kind: 'hole', target: 'base', center: [30, 20], radius: 8 },
  ];
  // Rib lying entirely inside circular hole space
  refused(doc([...holed, { id: 'rib', kind: 'rib', target: 'h', min: [28, 18, 2], max: [32, 22, 15] }]), 'GEOMETRY', /positive volume overlap/);
  // Face contact only on holed plate
  refused(doc([...holed, { id: 'rib', kind: 'rib', target: 'h', min: [5, 32, 10], max: [55, 36, 20] }]), 'GEOMETRY', /positive volume overlap/);

  // Curved general B-rep target (top-edge fillet)
  const filleted = [
    rect('s', [0, 0], [60, 40]),
    { id: 'base', kind: 'extrude', sketch: 's', height: 10 },
    { id: 'f', kind: 'fillet', target: 'base', edges: ['base.side0|base.top'], radius: 2 },
  ];
  for (const [min, max] of [
    [[5, 28, 10], [55, 32, 24]],  // Face contact only
    [[5, 28, 12], [55, 32, 24]],  // Separated above
    [[60, 28, 10], [65, 32, 24]], // Edge contact only
    [[60, 40, 10], [65, 45, 24]], // Point contact only
  ]) refused(doc([...filleted, { id: 'rib', kind: 'rib', target: 'f', min, max }]), 'GEOMETRY', /positive volume overlap/);
  refused(doc([...filleted, { id: 'rib', kind: 'rib', target: 'f', min: [10, 20, 2], max: [50, 24, 8] }]), 'GEOMETRY', /add positive volume/);

  // Tangent-only contact against a cylinder outer wall
  const cyl = [
    { id: 'c', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
    { id: 'base', kind: 'extrude', sketch: 'c', height: 10 },
  ];
  refused(doc([...cyl, { id: 'rib', kind: 'rib', target: 'base', min: [10, -2, 2], max: [20, 2, 8] }]), 'GEOMETRY', /positive volume overlap/);
});
