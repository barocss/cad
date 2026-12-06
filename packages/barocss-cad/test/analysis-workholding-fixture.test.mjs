import test from 'node:test';
import assert from 'node:assert/strict';
import {
  synthesize321FixturePlan,
  analyzeFixtureFormClosure6Dof,
  planKeepOutSafeClamps,
  synthesizeSoftJawPocket,
  evaluateWorkholdingElasticDeflection,
  runAerospaceHousingFixtureBenchmark,
} from '../dist/index.js';

test('#1590 6-DOF wrench-matrix Form Closure verifies deterministic 3-2-1 constraint and rejects under-constrained pins', () => {
  const bounds = { minMM: [-100, -70, 0], maxMM: [100, 70, 40] };
  const valid321 = [
    { id: 'P1', plane: 'primary-z', positionMM: [-75, -50, 0], normal: [0, 0, 1] },
    { id: 'P2', plane: 'primary-z', positionMM: [75, -50, 0], normal: [0, 0, 1] },
    { id: 'P3', plane: 'primary-z', positionMM: [0, 50, 0], normal: [0, 0, 1] },
    { id: 'S1', plane: 'secondary-y', positionMM: [-50, -70, 20], normal: [0, 1, 0] },
    { id: 'S2', plane: 'secondary-y', positionMM: [50, -70, 20], normal: [0, 1, 0] },
    { id: 'T1', plane: 'tertiary-x', positionMM: [-100, 0, 20], normal: [1, 0, 0] },
  ];
  const fcOk = analyzeFixtureFormClosure6Dof(valid321, bounds);
  assert.equal(fcOk.deterministic6Dof, true);
  assert.equal(fcOk.matrixRank, 6);
  assert.ok(fcOk.determinantAbs > 0.01);
  assert.ok(fcOk.primaryTriangleAreaMM2 > 5000);

  // Removing tertiary pin T1 drops rank to 5 -> under-constrained
  const fcBad = analyzeFixtureFormClosure6Dof(valid321.slice(0, 5), bounds);
  assert.equal(fcBad.deterministic6Dof, false);
  assert.equal(fcBad.matrixRank, 5);
});

test('#1590 CAM Keep-Out clamp planner & Soft Jaw pocket synthesizer avoid toolpaths and reduce thin-wall deflection', () => {
  const bounds = { minMM: [-110, -75, 0], maxMM: [110, 75, 48] };
  const keepOuts = [
    { id: 'POCKET', minMM: [-85, -50, 4], maxMM: [85, 50, 80] },
    { id: 'NORTH_MILL', minMM: [-40, 48, 20], maxMM: [40, 80, 80] },
  ];
  const plan = planKeepOutSafeClamps(bounds, keepOuts, { cuttingForceN: 600, safetyMarginMM: 5 });
  assert.equal(plan.collisionCount, 0);
  assert.equal(plan.equilibriumSafe, true);
  assert.ok(plan.minToolClearanceMM >= 5);
  assert.ok(plan.frictionSafetyFactor >= 2.0);
  assert.ok(plan.clamps.every((c) => c.gridHole !== undefined));

  // Irregular 12-point contour soft jaws
  const contour = Array.from({ length: 12 }, (_, i) => {
    const a = (i / 12) * Math.PI * 2;
    const r = 80 + 10 * Math.cos(3 * a);
    return [r * Math.cos(a), r * Math.sin(a)];
  });
  const jaws = synthesizeSoftJawPocket(contour);
  assert.ok(jaws.stationaryJaw.contactArcLengthMM > 100);
  assert.ok(jaws.movableJaw.contactArcLengthMM > 100);
  assert.ok(jaws.jawContactPressureMPa > 0 && jaws.jawContactPressureMPa < 150);

  // Elastic deflection decreases significantly when adding central rest jack support
  const dNoJack = evaluateWorkholdingElasticDeflection(
    { minX: -110, maxX: 110, minY: -75, maxY: 75 },
    3.5,
    [[-75, -50], [75, -50], [0, 50]],
    [{ posXY: [0, -10], forceN: 650 }],
  );
  const dWithJack = evaluateWorkholdingElasticDeflection(
    { minX: -110, maxX: 110, minY: -75, maxY: 75 },
    3.5,
    [[-75, -50], [75, -50], [0, 50], [0, -10]],
    [{ posXY: [0, -10], forceN: 650 }],
  );
  assert.ok(dWithJack.maxDeflectionMM < dNoJack.maxDeflectionMM * 0.4, 'center jack must cut thin-wall deflection by >60%');
});

test('#1590 Aerospace Avionics Housing benchmark meets 100% 3-2-1 constraint, 0 CAM collisions & < 3s pipeline target', () => {
  const bench = runAerospaceHousingFixtureBenchmark();
  assert.equal(bench.formClosure.deterministic6Dof, true);
  assert.equal(bench.formClosure.matrixRank, 6);
  assert.equal(bench.clampPlan.collisionCount, 0);
  assert.equal(bench.clampPlan.equilibriumSafe, true);
  assert.equal(bench.deflectionSupported.withinTolerance, true);
  assert.ok(bench.deflectionSupported.maxDeflectionMM < bench.deflectionBase.maxDeflectionMM);
  assert.ok(bench.totalPipelineMs < 3000, `expected < 3000 ms pipeline, got ${bench.totalPipelineMs} ms`);
  assert.equal(bench.meetsAllCriteria, true);

  // Backward-compatible quick API remains intact
  const legacy = synthesize321FixturePlan({ minMM: [0, 0, 0], maxMM: [100, 60, 20] });
  assert.equal(legacy.deterministic321, true);
  assert.equal(legacy.withinTolerance, true);
});
