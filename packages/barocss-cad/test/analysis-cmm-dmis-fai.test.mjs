import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeProbeHeadIndexAB,
  sampleCmmGdtFeaturePoints,
  planCmmCollisionFreePath,
  alignMeasuredCloudToDatumAbc,
  transformPointToDatumFrame,
  runGearboxCmmInspectionBenchmark,
  generateCmmDmisAndFai,
} from '../dist/index.js';

test('#1591 PH10M 7.5-deg probe head indexing & ISO 14405 feature sampling generate valid points & normals', () => {
  const vertical = computeProbeHeadIndexAB([0, 0, 1]);
  assert.equal(vertical.aDeg, 0);
  assert.equal(vertical.bDeg, 0);
  assert.equal(vertical.label, 'A0_B0');

  const angled = computeProbeHeadIndexAB([0.7071, 0, 0.7071]);
  assert.equal(angled.aDeg, 45);
  assert.equal(angled.bDeg, 0);
  assert.equal(angled.aDeg % 7.5, 0);

  const boreSample = sampleCmmGdtFeaturePoints({
    id: 'MAIN_BORE',
    charNo: 1,
    label: 'Main Bore',
    kind: 'bore',
    gdtType: 'cylindricity',
    datumRef: 'A',
    centerMM: [0, 0, 100],
    axisDir: [0, 0, 1],
    nominalMM: 50,
    toleranceMM: 0.015,
    depthOrSpanMM: 30,
  });
  assert.ok(boreSample.points.length >= 12, 'cylindricity bore must sample >= 12 points across 3 rings');
  for (const pt of boreSample.points) {
    const r = Math.hypot(pt.pointMM[0], pt.pointMM[1]);
    assert.ok(Math.abs(r - 25) < 1e-6, 'bore sample point must lie on nominal radius');
  }

  const freeformSample = sampleCmmGdtFeaturePoints({
    id: 'COVER_SURF',
    charNo: 2,
    label: 'Freeform Cover',
    kind: 'freeform',
    gdtType: 'profile',
    datumRef: 'A|B|C',
    centerMM: [0, 0, 100],
    axisDir: [0, 0, 1],
    nominalMM: 0,
    toleranceMM: 0.05,
    depthOrSpanMM: 40,
    widthMM: 40,
  });
  assert.ok(freeformSample.points.length >= 16);
});

test('#1591 Datum A-B-C 3-2-1 rigid best-fit alignment recovers machine offset & angular tilt to sub-micron accuracy', () => {
  const yaw = (1.25 * Math.PI) / 180;
  const tilt = (0.45 * Math.PI) / 180;
  const misalign = ([x, y, z]) => {
    const x1 = x * Math.cos(yaw) - y * Math.sin(yaw);
    const y1 = x * Math.sin(yaw) + y * Math.cos(yaw);
    const y2 = y1 * Math.cos(tilt) - z * Math.sin(tilt);
    const z2 = y1 * Math.sin(tilt) + z * Math.cos(tilt);
    return [x1 + 3.2, y2 - 2.1, z2 + 1.4];
  };

  const planePts = [
    [-50, -40, 0],
    [50, -40, 0],
    [50, 40, 0],
    [-50, 40, 0],
    [0, 0, 0],
  ].map(misalign);

  const datum = alignMeasuredCloudToDatumAbc(
    planePts,
    [misalign([-40, 0, 0]), misalign([40, 0, 0])],
    misalign([0, 0, 0]),
  );

  assert.ok(datum.residualPlanarityMM < 1e-3, `expected <0.001 mm planarity, got ${datum.residualPlanarityMM}`);
  assert.ok(Math.abs(datum.appliedTiltDeg - 0.45) < 0.05);

  const testPt = [37.5, -22.25, 14.8];
  const recovered = transformPointToDatumFrame(misalign(testPt), datum);
  assert.ok(Math.abs(recovered[0] - testPt[0]) < 1e-3);
  assert.ok(Math.abs(recovered[1] - testPt[1]) < 1e-3);
  assert.ok(Math.abs(recovered[2] - testPt[2]) < 1e-3);
});

test('#1591 Gearbox Casing (22 GD&T items) plans zero-collision DMIS/QIF path in < 2s & achieves 100% FAI Pass/Fail accuracy', () => {
  const bench = runGearboxCmmInspectionBenchmark();
  assert.ok(bench.features.length >= 20, `expected >= 20 GD&T features, got ${bench.features.length}`);
  assert.equal(bench.pathPlan.collisionCount, 0, `expected 0 probe collisions, got ${bench.pathPlan.collisionCount}: ${bench.pathPlan.collidingSegments.join(', ')}`);
  assert.ok(bench.pathPlan.planningTimeMs < 2000, `expected DMIS planning < 2000 ms, got ${bench.pathPlan.planningTimeMs} ms`);
  assert.equal(bench.classificationAccuracyPct, 100, `expected 100% Pass/Fail accuracy, got ${bench.classificationAccuracyPct}%`);
  assert.deepEqual(bench.detectedFailedIds, ['BORE_OUTPUT_POS', 'FLANGE_OILPAN_FLAT']);
  assert.equal(bench.passCount, 20);
  assert.equal(bench.failCount, 2);

  // Verify ISO 22093 DMIS & QIF 3.0 outputs
  assert.match(bench.pathPlan.dmisProgram, /DMISMN\/'BAROCSS_GEARBOX_FAI'/);
  assert.match(bench.pathPlan.dmisProgram, /SNSLCT\/S\(/);
  assert.match(bench.pathPlan.dmisProgram, /PTMEAS\/CART/);
  assert.match(bench.pathPlan.dmisProgram, /OUTPUT\/FA\(/);
  assert.match(bench.pathPlan.dmisProgram, /ENDFIL/);
  assert.match(bench.pathPlan.qifXml, /<QIFDocument/);
  assert.match(bench.pathPlan.qifXml, /Collisions="0"/);

  // Verify deviation whiskers include both pass (green) and out-of-tolerance (fail) points
  assert.ok(bench.whiskers.some((w) => w.status === 'pass'));
  assert.ok(bench.whiskers.some((w) => w.status === 'fail'));

  // Backward-compatible quick generator remains intact
  const legacy = generateCmmDmisAndFai(
    [
      {
        id: 'FACE_1',
        kind: 'plane',
        nominalMM: 10,
        upperTolMM: 0.05,
        lowerTolMM: -0.05,
        targetPoints: [{ pointMM: [0, 0, 10], normal: [0, 0, 1] }],
      },
    ],
    { FACE_1: 10.01 },
  );
  assert.equal(legacy.allPassed, true);

  // Verify explicit clearance hop insertion when obstacle sits between two features
  const hopped = planCmmCollisionFreePath(
    [
      { id: 'P_LEFT', charNo: 1, label: 'Left', kind: 'plane', gdtType: 'flatness', datumRef: '—', centerMM: [-80, 0, 30], axisDir: [0, 0, 1], nominalMM: 30, toleranceMM: 0.03, depthOrSpanMM: 20, widthMM: 20 },
      { id: 'P_RIGHT', charNo: 2, label: 'Right', kind: 'plane', gdtType: 'flatness', datumRef: '—', centerMM: [80, 0, 30], axisDir: [0, 0, 1], nominalMM: 30, toleranceMM: 0.03, depthOrSpanMM: 20, widthMM: 20 },
    ],
    [{ id: 'CENTER_WALL', minMM: [-20, -60, 0], maxMM: [20, 60, 120] }],
  );
  assert.equal(hopped.collisionCount, 0);
  assert.ok(hopped.clearanceHopsInserted >= 1, 'must insert safe Z clearance hop over center wall');
});
