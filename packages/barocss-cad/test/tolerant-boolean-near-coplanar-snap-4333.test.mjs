import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  checkBrep,
  brepMassProperties,
  coTessellateBrepWatertight,
  booleanTolerant,
} from '../dist/index.js';

const doc = (features) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters: {},
  features,
});

const makeBox = (x0, y0, z0, x1, y1, z1) =>
  evaluateCadPart(
    doc([
      {
        id: 'sk',
        kind: 'sketch',
        plane: { origin: [0, 0, z0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        profile: 'rectangle',
        min: [x0, y0],
        max: [x1, y1],
      },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: z1 - z0 },
    ]),
  ).outputs[0].brep;

test('#4333: booleanTolerant proactively snaps near-coplanar drift within nearCoplanarSnapMM to eliminate slivers & T-junctions', () => {
  const bA = makeBox(0, 0, 0, 20, 20, 20);
  const bB = makeBox(10, 0, 1e-5, 30, 20, 20 + 1e-5);

  const res = booleanTolerant(bA, bB, 'difference', { nearCoplanarSnapMM: 1e-3 });
  assert.equal(res.strategy, 'coplanar-snapped');
  assert.ok(res.degeneraciesDetected.includes('near-coplanar-drift'));
  assert.equal(res.brep.faces.length, 6, `expected clean 6-face box without slivers, got ${res.brep.faces.length}`);
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(res.brep, 1).volume - 4000) < 1e-6);

  const wt = coTessellateBrepWatertight(res.brep).verification;
  assert.equal(wt.isWatertight, true, `expected watertight mesh (tj=${wt.tJunctionCount})`);
  assert.equal(wt.tJunctionCount, 0);
  assert.equal(wt.openBoundaryEdgeCount, 0);
  assert.equal(wt.nonManifoldEdgeCount, 0);

  // Explicit nearCoplanarSnapMM: 0 disables snapping cleanly
  const unsnapped = booleanTolerant(bA, bB, 'difference', { nearCoplanarSnapMM: 0 });
  assert.equal(unsnapped.strategy, 'direct');
  assert.ok(!unsnapped.degeneraciesDetected.includes('near-coplanar-drift'));
});
