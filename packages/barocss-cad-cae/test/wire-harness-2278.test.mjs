import test from 'node:test';
import assert from 'node:assert/strict';

import { computeHarnessBundleDiameter, routeObstacleAvoidingHarness } from '../src/index.ts';
import { evaluateCadPart, outputOf, brepMassProperties, validateCurve } from '@barocss/cad';

test('IPC/WHMA-A-620 Wire Harness Bundle Diameter Calculator: single wire and multi-conductor packed loom', () => {
  const single = computeHarnessBundleDiameter([{ outerDiameterMM: 2.0 }], { sleeveWallMM: 0.5 });
  assert.equal(single.conductorCount, 1);
  assert.ok(Math.abs(single.bundleDiameterMM - 3.0) < 1e-9);
  assert.ok(Math.abs(single.recommendedMinBendRadiusMM - 15.0) < 1e-9);

  const loom = computeHarnessBundleDiameter(
    [
      { name: '24V_PWR', outerDiameterMM: 3.0, count: 2 },
      { name: 'CAN_SIG', outerDiameterMM: 1.5, count: 4 },
    ],
    { packingFactor: 1.22, sleeveWallMM: 0.5 },
  );
  assert.equal(loom.conductorCount, 6);
  const expectedOD = Math.sqrt(1.22 * (2 * 9 + 4 * 2.25)) + 1.0;
  assert.ok(Math.abs(loom.bundleDiameterMM - expectedOD) < 1e-6);
});

test('3D Obstacle-Avoiding Wire Harness Router: detours around blocking bulkhead B-rep with clearance & builds swept harness B-rep', () => {
  // Bulkhead wall at x in [35, 45], y in [0, 60], z in [0, 40] directly blocking [0,30,20] -> [80,30,20]!
  const wallSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [35, 0], max: [45, 60] },
      { id: 'w', kind: 'extrude', sketch: 's', height: 40 },
    ],
  });
  const wallBrep = outputOf(wallSnap, 'w').brep;

  const route = routeObstacleAvoidingHarness({
    id: 'main_loom',
    start: { position: [0, 30, 20], tangent: [1, 0, 0], stubLengthMM: 8 },
    end: { position: [80, 30, 20], tangent: [-1, 0, 0], stubLengthMM: 8 },
    obstacles: [wallBrep],
    conductors: [
      { outerDiameterMM: 2.5, count: 2 },
      { outerDiameterMM: 1.5, count: 4 },
    ],
    sleeveWallMM: 0.5,
    clearanceMM: 3.0,
    gridStepMM: 6.0,
    buildBrep: true,
  });

  assert.equal(route.routed, true, `expected harness to route around bulkhead: ${route.reason ?? ''}`);
  assert.ok(route.centerline !== null);
  assert.doesNotThrow(() => validateCurve(route.centerline));
  // Must detour around/over the bulkhead, so developed length > straight-line 80 mm!
  assert.ok(route.lengthMM > 90, `routed harness must detour around bulkhead (length=${route.lengthMM})`);
  // Must maintain positive clearance to the bulkhead wall!
  assert.equal(route.clearanceSatisfied, true, `clearance violated: min=${route.minObstacleClearanceMM}`);
  assert.ok(route.minObstacleClearanceMM >= 2.0, `expected >= 2 mm clearance, got ${route.minObstacleClearanceMM}`);

  // Swept watertight harness B-rep volume matches circular cross-section * developed length
  assert.ok(route.brep !== undefined);
  const mass = brepMassProperties(route.brep, 1.0);
  const expectedVol = Math.PI * (route.bundleDiameterMM * 0.5) ** 2 * route.lengthMM;
  assert.ok(
    Math.abs(mass.volume - expectedVol) / expectedVol < 0.08,
    `harness B-rep volume ${mass.volume.toFixed(1)} vs expected ${expectedVol.toFixed(1)}`,
  );
});
