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
} from '../src/index.ts';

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

test('#5189 #5169 Datum A-B-C alignment handles vertical, bottom & tilted planes, rejects degenerates, and exports full QIF 3.0 & consistent whiskers', () => {
  // 1) Vertical Datum A wall (x = 50 mm) -> exact [1, 0, 0] normal & 0.0000 mm planarity
  const vert = alignMeasuredCloudToDatumAbc(
    [[50, -40, 10], [50, 0, 10], [50, 40, 10], [50, -40, 90], [50, 0, 90], [50, 40, 90]],
    [[50, -40, 10], [50, 40, 10]],
    [50, 0, 50],
  );
  assert.ok(vert.axisZ[0] > 1 - 1e-9 && Math.abs(vert.axisZ[1]) < 1e-9 && Math.abs(vert.axisZ[2]) < 1e-9, `expected axisZ=[1,0,0], got ${vert.axisZ}`);
  assert.equal(vert.residualPlanarityMM, 0);
  // Right-handed orthonormal basis
  const detVert =
    vert.axisX[0] * (vert.axisY[1] * vert.axisZ[2] - vert.axisY[2] * vert.axisZ[1]) -
    vert.axisX[1] * (vert.axisY[0] * vert.axisZ[2] - vert.axisY[2] * vert.axisZ[0]) +
    vert.axisX[2] * (vert.axisY[0] * vert.axisZ[1] - vert.axisY[1] * vert.axisZ[0]);
  assert.ok(Math.abs(detVert - 1) < 1e-9, `expected det=+1, got ${detVert}`);

  // 2) Downward-facing bottom Datum A plane with nominalDatumANormal = [0, 0, -1]
  const bottom = alignMeasuredCloudToDatumAbc(
    [[-30, -20, 0], [30, -20, 0], [30, 20, 0], [-30, 20, 0]],
    [[0, 0, 0], [20, 0, 0]],
    [0, 0, 0],
    [0, 0, -1],
  );
  assert.ok(bottom.axisZ[2] < -1 + 1e-9, `expected signed downward normal [0,0,-1], got ${bottom.axisZ}`);
  assert.equal(bottom.residualPlanarityMM, 0);
  assert.equal(bottom.appliedTiltDeg, 0);

  // 3) Tilted off-origin plane (normal = [-0.8, 0, 0.6], passing through [25, -15, 40])
  const nExp = [-0.8, 0, 0.6];
  const uTilt = [0.6, 0, 0.8];
  const vTilt = [0, 1, 0];
  const orig = [25, -15, 40];
  const mkPt = (s, t) => [orig[0] + s * uTilt[0] + t * vTilt[0], orig[1] + s * uTilt[1] + t * vTilt[1], orig[2] + s * uTilt[2] + t * vTilt[2]];
  const tilted = alignMeasuredCloudToDatumAbc(
    [mkPt(-20, -20), mkPt(20, -20), mkPt(20, 20), mkPt(-20, 20)],
    [mkPt(0, 0), mkPt(10, 0)],
    orig,
    nExp,
  );
  const signedDot = tilted.axisZ[0] * nExp[0] + tilted.axisZ[1] * nExp[1] + tilted.axisZ[2] * nExp[2];
  assert.ok(signedDot > 1 - 1e-9, `expected signed dot ~ 1, got ${signedDot}`);
  assert.equal(tilted.residualPlanarityMM, 0);

  // 4) Degenerate inputs throw RangeError
  assert.throws(() => alignMeasuredCloudToDatumAbc([], [[0, 0, 0], [1, 0, 0]], [0, 0, 0]), RangeError);
  assert.throws(() => alignMeasuredCloudToDatumAbc([[0, 0, 0], [10, 0, 0], [20, 0, 0]], [[0, 0, 0], [1, 0, 0]], [0, 0, 0]), RangeError);
  assert.throws(() => alignMeasuredCloudToDatumAbc([[0, 0, 0], [10, 0, 0], [0, 10, 0]], [[0, 0, 0], [0, 0, 0]], [0, 0, 0]), RangeError);
  assert.throws(() => alignMeasuredCloudToDatumAbc([[0, 0, 0], [10, 0, 0], [0, 10, 0]], [[0, 0, 0], [0, 0, 10]], [0, 0, 0]), RangeError);
  assert.throws(() => alignMeasuredCloudToDatumAbc([[NaN, 0, 0], [10, 0, 0], [0, 10, 0]], [[0, 0, 0], [1, 0, 0]], [0, 0, 0]), RangeError);

  // 5) QIF 3.0 XML exports all 22 features & whiskers share consistent Datum A-B-C frame
  const bench = runGearboxCmmInspectionBenchmark();
  const qifFeatureCount = (bench.pathPlan.qifXml.match(/<FeatureInspection /g) ?? []).length;
  assert.equal(qifFeatureCount, bench.features.length, `expected ${bench.features.length} QIF features, got ${qifFeatureCount}`);
  for (const w of bench.whiskers) {
    const dx = w.measuredMM[0] - w.nominalMM[0];
    const dy = w.measuredMM[1] - w.nominalMM[1];
    const dz = w.measuredMM[2] - w.nominalMM[2];
    const dist = Math.hypot(dx, dy, dz);
    assert.ok(dist < 1.0, `whisker ${w.featureId}[${w.pointIndex}] frame mismatch: dist=${dist} mm`);
    const proj = dx * w.normal[0] + dy * w.normal[1] + dz * w.normal[2];
    assert.ok(Math.abs(proj - w.signedDeviationMM) < 1e-3, `whisker signedDeviationMM must match dot(measured-nominal, normal)`);
  }

  // 6) Overhanging thin bridge obstacle above feature triggers lateral detour with 0 collisions
  const overhangPlan = planCmmCollisionFreePath(
    [
      { id: 'P_UNDER', charNo: 1, label: 'Under Bridge', kind: 'plane', gdtType: 'flatness', datumRef: '—', centerMM: [0, 0, 30], axisDir: [0, 0, 1], nominalMM: 30, toleranceMM: 0.03, depthOrSpanMM: 10, widthMM: 10, minPointCount: 4 },
      { id: 'P_CLEAR', charNo: 2, label: 'Clear Pad', kind: 'plane', gdtType: 'flatness', datumRef: '—', centerMM: [90, 0, 30], axisDir: [0, 0, 1], nominalMM: 30, toleranceMM: 0.03, depthOrSpanMM: 10, widthMM: 10, minPointCount: 4 },
    ],
    // Thin horizontal bridge at z in [95, 103] directly over P_UNDER (above probe head at z=74.5+7.7=82.2, blocking vertical plunge from z=160)
    [{ id: 'OVERHANG_BRIDGE', minMM: [-18, -18, 95], maxMM: [18, 18, 103] }],
    { clearanceZMM: 160, stylusLengthMM: 40 },
  );
  assert.equal(overhangPlan.collisionCount, 0, `expected 0 collisions with lateral detour, got ${overhangPlan.collidingSegments.join(', ')}`);
  assert.ok(overhangPlan.clearanceHopsInserted >= 1);

  // 7) Continuous capsule check catches thin shaft obstacle between tip (z=30) and 0.55*L (z=52)
  const thinShaftBlock = planCmmCollisionFreePath(
    [
      { id: 'P_L', charNo: 1, label: 'Left', kind: 'plane', gdtType: 'flatness', datumRef: '—', centerMM: [-60, 0, 30], axisDir: [0, 0, 1], nominalMM: 30, toleranceMM: 0.03, depthOrSpanMM: 10, widthMM: 10, minPointCount: 4 },
      { id: 'P_R', charNo: 2, label: 'Right', kind: 'plane', gdtType: 'flatness', datumRef: '—', centerMM: [60, 0, 30], axisDir: [0, 0, 1], nominalMM: 30, toleranceMM: 0.03, depthOrSpanMM: 10, widthMM: 10, minPointCount: 4 },
    ],
    // Thin 4 mm bar at z in [42, 46] — sits in the old 3-point gap (tip=34.5, mid=56.5)
    [{ id: 'THIN_BAR', minMM: [-10, -40, 42], maxMM: [10, 40, 46] }],
    { clearanceZMM: 120, stylusLengthMM: 40 },
  );
  assert.equal(thinShaftBlock.collisionCount, 0);
  assert.ok(thinShaftBlock.clearanceHopsInserted >= 1, 'continuous capsule check must detect thin bar at 0.25*L and insert hop');

  // 8) QIF 3.0 XML escapes special characters (&, <, >, ", ') in probeId and feature attributes
  const escapedPlan = planCmmCollisionFreePath(
    [
      {
        id: 'BORE_<1>&"A"\'',
        charNo: 1,
        label: 'Special XML Id',
        kind: 'plane',
        gdtType: 'flatness',
        datumRef: 'A',
        centerMM: [0, 0, 20],
        axisDir: [0, 0, 1],
        nominalMM: 20,
        toleranceMM: 0.03,
        depthOrSpanMM: 10,
        widthMM: 10,
        minPointCount: 4,
      },
    ],
    [],
    { probeId: 'PH10M&<"TP20\'>' },
  );
  assert.ok(escapedPlan.qifXml.includes('Probe="PH10M&amp;&lt;&quot;TP20&apos;&gt;"'), `expected escaped Probe attr in ${escapedPlan.qifXml}`);
  assert.ok(escapedPlan.qifXml.includes('Id="BORE_&lt;1&gt;&amp;&quot;A&quot;&apos;"'), `expected escaped Id attr in ${escapedPlan.qifXml}`);
});
