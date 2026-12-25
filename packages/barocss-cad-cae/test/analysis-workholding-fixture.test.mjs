import test from 'node:test';
import assert from 'node:assert/strict';
import {
  synthesize321FixturePlan,
  analyzeFixtureFormClosure6Dof,
  planKeepOutSafeClamps,
  synthesizeSoftJawPocket,
  evaluateWorkholdingElasticDeflection,
  runAerospaceHousingFixtureBenchmark,
} from '../src/index.ts';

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

test('#5186 rejects inverted unilateral locator normals, avoids Infinity/NaN on empty keep-outs, clips soft-jaw profiles accurately, and gives zero bending over rigid pins', () => {
  // 1) Inverted unilateral locator normals must fail form closure (even though J^T J is identical)
  const bounds = { minMM: [0, 0, 0], maxMM: [120, 80, 40] };
  const base321 = synthesize321FixturePlan(bounds);
  assert.equal(analyzeFixtureFormClosure6Dof(base321.locators, bounds).deterministic6Dof, true);

  const invertedAll = base321.locators.map((l) => ({
    ...l,
    normal: [-l.normal[0], -l.normal[1], -l.normal[2]],
  }));
  const fcInvertedAll = analyzeFixtureFormClosure6Dof(invertedAll, bounds);
  assert.equal(fcInvertedAll.deterministic6Dof, false, 'all-inverted unilateral locator normals must fail form closure');

  const invertedOne = base321.locators.map((l, i) => (
    i === 5 ? { ...l, normal: [-l.normal[0], -l.normal[1], -l.normal[2]] } : l
  ));
  assert.equal(analyzeFixtureFormClosure6Dof(invertedOne, bounds).deterministic6Dof, false, 'single outward locator normal must fail form closure');

  // 2) Empty keepOutZones returns finite clearance (never Infinity or 0)
  const emptyClamps = planKeepOutSafeClamps(bounds, []);
  assert.equal(emptyClamps.collisionCount, 0);
  assert.equal(emptyClamps.equilibriumSafe, true);
  assert.ok(Number.isFinite(emptyClamps.minToolClearanceMM) && emptyClamps.minToolClearanceMM > 5, `expected finite >5 mm clearance, got ${emptyClamps.minToolClearanceMM}`);
  for (const c of emptyClamps.clamps) {
    assert.ok(Number.isFinite(c.minKeepOutClearanceMM), `clamp ${c.id} leaked non-finite clearance ${c.minKeepOutClearanceMM}`);
  }

  // 3) 4-vertex rectangle soft jaw produces exact vertical pocket side walls (no diagonal ramp) for both CCW & CW inputs
  const rectCCW = [[-50, -30], [50, -30], [50, 30], [-50, 30]];
  const rectCW = [...rectCCW].reverse();
  for (const contour of [rectCCW, rectCW]) {
    const jaw = synthesizeSoftJawPocket(contour, {
      jawWidthMM: 200,
      jawThicknessMM: 45,
      radialClearanceMM: 0.05,
    });
    const topPts = jaw.stationaryJaw.pocketContourMM;
    // Must contain exact split-line corner intersections at (-50.05, 4) and (50.05, 4) and top corners at y=30.05
    assert.ok(topPts.some(([x, y]) => Math.abs(x - (-50.05)) < 1e-2 && Math.abs(y - 4) < 1e-2), `missing left vertical wall start on y=4 in ${JSON.stringify(topPts)}`);
    assert.ok(topPts.some(([x, y]) => Math.abs(x - (-50.05)) < 1e-2 && Math.abs(y - 30.05) < 1e-2), `missing left top corner (-50.05, 30.05)`);
    assert.ok(topPts.some(([x, y]) => Math.abs(x - 50.05) < 1e-2 && Math.abs(y - 30.05) < 1e-2), `missing right top corner (50.05, 30.05)`);
    assert.ok(topPts.some(([x, y]) => Math.abs(x - 50.05) < 1e-2 && Math.abs(y - 4) < 1e-2), `missing right vertical wall end on y=4`);
    // Exact contact arc length: 2 * (30.05 - 4) + 100.1 = 152.2 mm
    assert.ok(Math.abs(jaw.stationaryJaw.contactArcLengthMM - 152.2) < 0.2, `expected 152.2 mm contact arc, got ${jaw.stationaryJaw.contactArcLengthMM}`);
  }

  // 3b) Concave U-channel soft jaw preserves contour order and offsets inner slot walls outward (+0.05 into slot)
  const uChannel = [
    [-50, -30], [50, -30], [50, 30], [20, 30], [20, 10], [-20, 10], [-20, 30], [-50, 30],
  ];
  const uJaw = synthesizeSoftJawPocket(uChannel, { jawWidthMM: 200, radialClearanceMM: 0.05 });
  const uTop = uJaw.stationaryJaw.pocketContourMM;
  assert.ok(uTop.some(([x, y]) => Math.abs(x - (-19.95)) < 1e-2 && Math.abs(y - 10.05) < 1e-2), `inner U-slot left corner must offset outward into slot (-19.95, 10.05), got ${JSON.stringify(uTop)}`);
  assert.ok(uTop.some(([x, y]) => Math.abs(x - 19.95) < 1e-2 && Math.abs(y - 10.05) < 1e-2), `inner U-slot right corner must offset outward into slot (19.95, 10.05)`);

  // 3c) Deep U-channel whose inner slot crosses the movable-jaw split line y=21 must not backtrack/self-overlap
  const deepU = [
    [0, 0], [60, 0], [60, 50], [50, 50], [50, 10], [10, 10], [10, 50], [0, 50],
  ];
  const deepUJaw = synthesizeSoftJawPocket(deepU, { jawWidthMM: 250, radialClearanceMM: 0.05 });
  const movPts = deepUJaw.movableJaw.pocketContourMM;
  // Movable jaw pocket points on y=21 must traverse monotonically from right to left (jx1 -> 60.05 -> -0.05 -> jx0), dropping nested cavity (10.05 -> 49.95)
  const movSplitXs = movPts.filter(([, y]) => Math.abs(y - 21) < 1e-2).map(([x]) => x);
  for (let i = 1; i < movSplitXs.length; i++) {
    assert.ok(movSplitXs[i] <= movSplitXs[i - 1] + 1e-6, `movable jaw split-line X must be non-increasing (no backtrack), got ${JSON.stringify(movSplitXs)}`);
  }
  assert.ok(!movPts.some(([x, y]) => Math.abs(x - 10.05) < 0.2 && Math.abs(y - 10.05) < 0.2), `inner cavity must not be stitched into movable jaw exterior contour`);

  // Stationary jaw split-line X must be non-decreasing (left-to-right across both prongs)
  const statSplitXs = deepUJaw.stationaryJaw.pocketContourMM.filter(([, y]) => Math.abs(y - 29) < 1e-2).map(([x]) => x);
  for (let i = 1; i < statSplitXs.length; i++) {
    assert.ok(statSplitXs[i] >= statSplitXs[i - 1] - 1e-6, `stationary jaw split-line X must be non-decreasing (no backtrack), got ${JSON.stringify(statSplitXs)}`);
  }

  // 4) 8,000 N clamp directly over rigid support pin at [0, 0] produces 0.0000 mm bending deflection
  const defl = evaluateWorkholdingElasticDeflection(
    { minX: -10, maxX: 90, minY: -10, maxY: 70 },
    4,
    [[0, 0], [80, 0], [0, 60]],
    [{ posXY: [0, 0], forceN: 8000 }],
    { youngsModulusMPa: 70_000, drawingToleranceMM: 0.025 },
  );
  assert.equal(defl.maxDeflectionMM, 0);
  assert.equal(defl.maxBendingStressMPa, 0);
  assert.equal(defl.withinTolerance, true);
});
