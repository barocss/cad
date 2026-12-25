import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep, CadPartError, massPropertiesOf, brepMassProperties } from '../dist/index.js';

const D = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const w = Math.SQRT1_2;
// A flat 20 × 10 patch, and a quarter of a cylinder of radius 10 (axis Y, 10 long) facing out.
const FLAT = { degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1], controlPoints: [[[0, 0, 0], [0, 10, 0]], [[20, 0, 0], [20, 10, 0]]], weights: [[1, 1], [1, 1]] };
const QUARTER = { degreeU: 2, degreeV: 1, knotsU: [0, 0, 0, 1, 1, 1], knotsV: [0, 0, 1, 1], controlPoints: [[[10, 0, 0], [10, 10, 0]], [[10, 0, 10], [10, 10, 10]], [[0, 0, 10], [0, 10, 10]]], weights: [[1, 1], [w, w], [1, 1]] };

test('thicken: a flat patch is a plate; a cylinder patch a curved wall of the annulus area times its length', () => {
  const plate = evaluateCadPart(D([{ id: 't', kind: 'thicken', surface: FLAT, thickness: 2 }])).outputs[0];
  assert.deepEqual(checkBrep(plate.brep).issues, []);
  assert.ok(Math.abs(massPropertiesOf(plate).volume - 400) < 1e-6);
  const both = evaluateCadPart(D([{ id: 't', kind: 'thicken', surface: FLAT, thickness: 2, side: 'both' }])).outputs[0];
  const zs = both.brep.vertices.map(v => v.point[2]); assert.deepEqual([Math.min(...zs), Math.max(...zs)], [-1, 1]);
  // Which way is out on the cylinder patch depends on its parameterisation; the wall is ¼ of the annulus 10–12 (or 8–10) by 10 long.
  for (const side of ['normal', 'reverse']) {
    const wall = evaluateCadPart(D([{ id: 't', kind: 'thicken', surface: QUARTER, thickness: 2, side }])).outputs[0], v = massPropertiesOf(wall).volume;
    const outer = Math.PI * (144 - 100) / 4 * 10, inner = Math.PI * (100 - 64) / 4 * 10;
    assert.ok(Math.abs(v - outer) / outer < 0.01 || Math.abs(v - inner) / inner < 0.01, `${side}: ${v}`);
  }
  assert.throws(() => evaluateCadPart(D([{ id: 't', kind: 'thicken', surface: FLAT, thickness: 0 }])), e => e instanceof CadPartError);
});

test('thicken sheet target (#5445, #5458): exact analytic/NURBS B-rep on arc, band, L-shape, tube & filletability without mesh downgrade', () => {
  // 1. Open arc surface-extrude (R=19.4, H=50) -> thicken 3 mm: exact B-rep, parent consumed, closed-form volume, filletable.
  const arcFeatures = [
    { id: 'sk', kind: 'sketch', profile: 'loop', closed: false, segments: [{ kind: 'arc', start: [19.4, 0], end: [0, 19.4], center: [0, 0], direction: 'ccw' }] },
    { id: 'se', kind: 'surface-extrude', sketch: 'sk', distance: 50 },
    { id: 'th', kind: 'thicken', target: 'se', thickness: 3 },
  ];
  const arcSnap = evaluateCadPart(D(arcFeatures));
  assert.equal(arcSnap.outputs.length, 1, 'thicken must consume parent sheet');
  const arcBrep = arcSnap.outputs[0].brep;
  assert.equal(arcBrep.source?.family, 'thicken');
  assert.equal(arcBrep.bodies[0].kind, 'solid');
  assert.equal(arcBrep.faces.length, 6);
  assert.equal(arcBrep.edges.length, 12);
  assert.equal(checkBrep(arcBrep, { strict: true }).valid, true);
  const expectedArcVol = (Math.PI / 4) * ((19.4 + 3) ** 2 - 19.4 ** 2) * 50;
  assert.ok(Math.abs(brepMassProperties(arcBrep, 1).volume - expectedArcVol) / expectedArcVol < 1e-6);

  // Downstream fillet R1 mm succeeds on the thickened arc solid.
  const filSnap = evaluateCadPart(D([...arcFeatures, { id: 'fil', kind: 'fillet', target: 'th', edges: ['th.normal|th.side0'], radius: 1 }]));
  assert.equal(checkBrep(filSnap.outputs[0].brep, { strict: true }).valid, true);
  assert.equal(filSnap.outputs[0].brep.faces.length, 7);

  // Inward OFFSET_FOLDS refusal propagates cleanly (never falls back to mesh).
  assert.throws(
    () => evaluateCadPart(D([
      { id: 'sk', kind: 'sketch', profile: 'loop', closed: false, segments: [{ kind: 'arc', start: [10, 0], end: [0, 10], center: [0, 0], direction: 'ccw' }] },
      { id: 'se', kind: 'surface-extrude', sketch: 'sk', distance: 20 },
      { id: 'th', kind: 'thicken', target: 'se', thickness: 12, side: 'reverse' },
    ])),
    /OFFSET_FOLDS/i,
  );

  // 2. Non-convex L-shape planar patch -> thicken 5 mm: exact 8-face B-rep solid with exact volume.
  const lSnap = evaluateCadPart(D([
    { id: 'sk', kind: 'sketch', profile: 'polygon', points: [[0, 0], [40, 0], [40, 10], [10, 10], [10, 30], [0, 30]] },
    { id: 'sp', kind: 'surface-patch', sketch: 'sk' },
    { id: 'th', kind: 'thicken', target: 'sp', thickness: 5 },
  ]));
  const lBrep = lSnap.outputs[0].brep;
  assert.equal(lBrep.source?.family, 'thicken');
  assert.equal(lBrep.faces.length, 8);
  assert.equal(checkBrep(lBrep, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(lBrep, 1).volume - 3000) < 1e-6);

  // 3. Closed circle tube (R=20, H=30) -> thicken 3 mm: exact hollow tube volume.
  const tubeSnap = evaluateCadPart(D([
    { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
    { id: 'se', kind: 'surface-extrude', sketch: 'sk', distance: 30 },
    { id: 'th', kind: 'thicken', target: 'se', thickness: 3 },
  ]));
  const tubeBrep = tubeSnap.outputs[0].brep;
  assert.equal(tubeBrep.source?.family, 'thicken');
  assert.equal(checkBrep(tubeBrep, { strict: true }).valid, true);
  const expectedTubeVol = Math.PI * (23 ** 2 - 20 ** 2) * 30;
  assert.ok(Math.abs(brepMassProperties(tubeBrep, 1).volume - expectedTubeVol) / expectedTubeVol < 1e-6);

  // 4. Band surface (ΔZ=25 mm) + thicken 2 mm keeps clean non-mesh B-rep & supports fillet on outer edges (#5458).
  const bandBase = [
    { id: 'sk1', kind: 'sketch', profile: 'loop', closed: false, segments: [{ kind: 'arc', start: [20, 0], end: [0, 20], center: [0, 0], direction: 'ccw' }] },
    { id: 'se1', kind: 'surface-extrude', sketch: 'sk1', distance: 15 },
    { id: 'sk2', kind: 'sketch', plane: { origin: [0, 0, 25], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'loop', closed: false, segments: [{ kind: 'arc', start: [20, 0], end: [0, 20], center: [0, 0], direction: 'ccw' }] },
    { id: 'se2', kind: 'surface-extrude', sketch: 'sk2', distance: 15 },
  ];
  const probe = evaluateCadPart(D(bandBase));
  const topE1 = probe.outputs[0].brep.edges.filter(e => e.curve.controlPoints.every(p => Math.abs(p[2] - 15) < 1e-3)).map(e => e.name);
  const botE2 = probe.outputs[1].brep.edges.filter(e => e.curve.controlPoints.every(p => Math.abs(p[2] - 25) < 1e-3)).map(e => e.name);
  const bandThFeatures = [
    ...bandBase,
    { id: 'band', kind: 'band-surface', a: { target: 'se1', edges: topE1 }, b: { target: 'se2', edges: botE2 } },
    { id: 'th', kind: 'thicken', target: 'band', thickness: 2 },
  ];
  const bandTh = evaluateCadPart(D(bandThFeatures)).outputs.find(o => o.id === 'th').brep;
  assert.equal(bandTh.source?.family, 'thicken');
  assert.equal(bandTh.faces.length, 6);
  assert.equal(bandTh.edges.length, 12);
  assert.equal(checkBrep(bandTh, { strict: true }).valid, true);

  const bandFil = evaluateCadPart(D([...bandThFeatures, { id: 'fil', kind: 'fillet', target: 'th', edges: ['th.normal|th.side0'], radius: 0.8 }])).outputs.find(o => o.id === 'fil').brep;
  assert.equal(checkBrep(bandFil, { strict: true }).valid, true);

  // 5. Sharp C0 crease open box shroud cleanly falls back to crease-mitered mesh with valid positive volume.
  const boxTh = evaluateCadPart(D([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'se', kind: 'surface-extrude', sketch: 'sk', distance: 20 },
    { id: 'th', kind: 'thicken', target: 'se', thickness: 2 },
  ])).outputs[0].brep;
  assert.equal(boxTh.source?.family, 'mesh');
  assert.equal(checkBrep(boxTh, { strict: true }).valid, true);
  assert.ok(brepMassProperties(boxTh, 1).volume > 5000);
});
