import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BarocssError,
  checkFlexibleCableClearance,
  createCableObstacleFromBody,
  evaluateFlexibleCableRoute,
  part,
  solveFlexibleCableChain,
  type FlexibleCableObstacleProxy,
} from '../src/api';
import { evaluateDoc } from '../src/engine/evaluate';

/** Solves exact catenary parameter `a > 0` for horizontal span `S` and cable length `L > S` via bisection on 2a*sinh(S/(2a)) = L. */
function solveExactCatenaryParam(spanMm: number, lengthMm: number): number {
  let lo = 1e-6;
  let hi = spanMm * 1000;
  // Expand upper bound if needed for very small slack.
  while (2 * hi * Math.sinh(spanMm / (2 * hi)) > lengthMm) hi *= 2;
  // Note: f(a) = 2a*sinh(S/(2a)) is strictly decreasing in a.
  for (let i = 0; i < 100; i++) {
    const mid = 0.5 * (lo + hi);
    const val = 2 * mid * Math.sinh(spanMm / (2 * mid));
    if (val > lengthMm) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

/** Builds a closed triangulated box mesh [minX..maxX, minY..maxY, minZ..maxZ] with outward CCW winding. */
function makeBoxMeshObstacle(
  id: string,
  min: readonly [number, number, number],
  max: readonly [number, number, number],
): FlexibleCableObstacleProxy {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const positionsMm = [
    x0, y0, z0, // 0
    x1, y0, z0, // 1
    x1, y1, z0, // 2
    x0, y1, z0, // 3
    x0, y0, z1, // 4
    x1, y0, z1, // 5
    x1, y1, z1, // 6
    x0, y1, z1, // 7
  ];
  const indices = [
    0, 2, 1, 0, 3, 2, // -Z
    4, 5, 6, 4, 6, 7, // +Z
    0, 1, 5, 0, 5, 4, // -Y
    2, 3, 7, 2, 7, 6, // +Y
    0, 4, 7, 0, 7, 3, // -X
    1, 2, 6, 1, 6, 5, // +X
  ];
  return { kind: 'mesh', id, partId: id, positionsMm, indices };
}

test('flexible cable chain matches exact analytical catenary across moderate/deep slack, symmetry, and bit-exact determinism', () => {
  for (const [spanMm, lengthMm, segs] of [
    [200, 240, 40],
    [200, 320, 48],
  ] as const) {
    const input = {
      id: `catenary-${spanMm}-${lengthMm}`,
      start: { positionMm: [0, 0, 0] as const },
      end: { positionMm: [spanMm, 0, 0] as const },
      lengthMm,
      linearDensityKgPerM: 0.15,
      bendingStiffness: 0,
      minBendRadiusMm: 10,
      radiusMm: 2,
      segmentCount: segs,
    };

    const res = solveFlexibleCableChain(input);
    const repeat = solveFlexibleCableChain(input);
    assert.deepStrictEqual(res, repeat, 'solver must be strictly bit-exact deterministic');

    const a = solveExactCatenaryParam(spanMm, lengthMm);
    const exactSag = a * (Math.cosh(spanMm / (2 * a)) - 1);
    const relSagErr = Math.abs(res.metrics.maxSagMm - exactSag) / exactSag;
    assert.ok(
      relSagErr < 0.015,
      `span=${spanMm}, L=${lengthMm}: expected sag ${exactSag.toFixed(3)} mm, got ${res.metrics.maxSagMm.toFixed(3)} mm (relErr=${(relSagErr * 100).toFixed(2)}%)`,
    );

    // Every node should lie close to exact analytical catenary z(x) and remain planar (y ~= 0).
    let maxCurveErr = 0;
    for (let i = 0; i <= segs; i++) {
      const [x, y, z] = res.nodesMm[i];
      assert.ok(Math.abs(y) < 1e-4, `expected planar y ~= 0, got ${y}`);
      const zExact = a * (Math.cosh((x - spanMm / 2) / a) - Math.cosh(spanMm / (2 * a)));
      maxCurveErr = Math.max(maxCurveErr, Math.abs(z - zExact));
    }
    assert.ok(
      maxCurveErr < spanMm * 0.015,
      `span=${spanMm}, L=${lengthMm}: max pointwise catenary error ${maxCurveErr.toFixed(3)} mm exceeds 1.5% of span`,
    );

    // Exact left-right symmetry (alternating sweeps prevent Gauss-Seidel directional skew).
    for (let i = 0; i <= segs / 2; i++) {
      const left = res.nodesMm[i];
      const right = res.nodesMm[segs - i];
      assert.ok(Math.abs(left[2] - right[2]) < 0.05, `asymmetry at node ${i}: zL=${left[2]} vs zR=${right[2]}`);
      assert.ok(Math.abs(left[0] + right[0] - spanMm) < 0.05, `x asymmetry at node ${i}`);
    }

    // Arc length conserved tightly.
    assert.ok(res.convergence.totalLengthErrorMm < 0.15, `length error ${res.convergence.totalLengthErrorMm} mm too large`);
    // Minimum curvature radius at catenary trough approaches analytical `a`.
    assert.ok(
      Math.abs(res.metrics.minObservedBendRadiusMm - a) / a < 0.15,
      `expected min bend radius near ${a.toFixed(2)} mm, got ${res.metrics.minObservedBendRadiusMm.toFixed(2)} mm`,
    );
  }
});

test('flexible cable chain handles tilted off-origin 3D frames, unequal anchor heights, vertical chords, coincident loops, and g/m density alias', () => {
  // 1. Off-origin tilted anchors + tilted non-Z gravity (Pillar 2: no z=0 shortcut).
  const gTilted: readonly [number, number, number] = [-2.94, 1.96, -9.15];
  const gMag = Math.hypot(gTilted[0], gTilted[1], gTilted[2]);
  const gHat = [gTilted[0] / gMag, gTilted[1] / gMag, gTilted[2] / gMag] as const;
  const tilted = solveFlexibleCableChain({
    start: { positionMm: [120, -85, 45] },
    end: { positionMm: [260, 75, 115] },
    lengthMm: 270,
    linearDensityGPerM: 120, // convenience g/m alias -> 0.12 kg/m
    bendingStiffness: 0,
    minBendRadiusMm: 8,
    gravityMps2: gTilted,
    segmentCount: 32,
  });
  assert.equal(tilted.linearDensityKgPerM, 0.12);
  assert.ok(tilted.metrics.maxSagMm > 25, `expected substantial sag in tilted frame, got ${tilted.metrics.maxSagMm}`);
  // Midpoint must sag along gHat (signed projection > 0).
  const mid = tilted.nodesMm[16];
  const chordMid = [190, -5, 80];
  const signedSag = (mid[0] - chordMid[0]) * gHat[0] + (mid[1] - chordMid[1]) * gHat[1] + (mid[2] - chordMid[2]) * gHat[2];
  assert.ok(signedSag > 25, `expected positive signed sag along tilted gravity, got ${signedSag}`);

  // 2. Vertical chord collinear with gravity.
  const vertical = solveFlexibleCableChain({
    start: { positionMm: [10, 20, 120] },
    end: { positionMm: [10, 20, 0] },
    lengthMm: 150,
    linearDensityKgPerM: 0.1,
    minBendRadiusMm: 5,
    segmentCount: 24,
  });
  assert.ok(vertical.convergence.converged);
  assert.ok(vertical.metrics.lowestPointMm[2] < 0, 'slack vertical cable must droop below lower anchor');

  // 3. Coincident anchor loop.
  const loop = solveFlexibleCableChain({
    start: { positionMm: [0, 0, 50] },
    end: { positionMm: [0, 0, 50] },
    lengthMm: 100,
    linearDensityKgPerM: 0.1,
    minBendRadiusMm: 5,
    segmentCount: 20,
  });
  assert.ok(loop.convergence.converged);
  assert.ok(loop.metrics.lowestPointMm[2] < 5, `coincident hanging loop must sag ~50 mm down, got z=${loop.metrics.lowestPointMm[2]}`);

  // 4. Exact zero-slack taut cable (unobstructed straight equilibrium).
  const taut = solveFlexibleCableChain({
    start: { positionMm: [0, 0, 0] },
    end: { positionMm: [100, 0, 0] },
    lengthMm: 100,
    linearDensityKgPerM: 0.1,
    minBendRadiusMm: 10,
    segmentCount: 20,
  });
  assert.ok(taut.convergence.converged);
  assert.equal(taut.metrics.maxSagMm, 0);
  assert.equal(taut.bendRadiusViolations.length, 0);
});

test('bending stiffness EI and anchor entry tangents stiffen curvature and preserve connector exit direction', () => {
  const base = {
    start: { positionMm: [0, 0, 0] as const, entryDirection: [0, 0, 1] as const, clampLengthMm: 15 },
    end: { positionMm: [180, 0, 0] as const, entryDirection: [0, 0, 1] as const, clampLengthMm: 15 },
    lengthMm: 240,
    linearDensityKgPerM: 0.1,
    minBendRadiusMm: 10,
    segmentCount: 32,
  };

  const limp = solveFlexibleCableChain({ ...base, bendingStiffness: 0 });
  const medium = solveFlexibleCableChain({ ...base, bendingStiffness: 0.004 });
  const stiff = solveFlexibleCableChain({ ...base, bendingStiffness: 0.04 });

  // Clamped connector boot enforces upward +Z exit tangent at both ends.
  const exitVecStart = [
    medium.nodesMm[1][0] - medium.nodesMm[0][0],
    medium.nodesMm[1][1] - medium.nodesMm[0][1],
    medium.nodesMm[1][2] - medium.nodesMm[0][2],
  ];
  const exitLen = Math.hypot(exitVecStart[0], exitVecStart[1], exitVecStart[2]);
  assert.ok(exitVecStart[2] / exitLen > 0.999, `expected +Z clamped entry tangent, got z/len=${exitVecStart[2] / exitLen}`);

  // Higher EI resists gravitational droop and increases minimum bend radius.
  assert.ok(
    stiff.metrics.maxSagMm < limp.metrics.maxSagMm,
    `stiff cable sag (${stiff.metrics.maxSagMm}) must be less than limp (${limp.metrics.maxSagMm})`,
  );
  assert.ok(
    stiff.metrics.minObservedBendRadiusMm > limp.metrics.minObservedBendRadiusMm,
    `stiff cable min bend radius (${stiff.metrics.minObservedBendRadiusMm}) must exceed limp (${limp.metrics.minObservedBendRadiusMm})`,
  );

  // Zero-gravity pure elastica arch between upward-pointing connector tangents.
  const zeroG = solveFlexibleCableChain({
    start: { positionMm: [0, 0, 0], entryDirection: [0.3, 0, 1], clampLengthMm: 10 },
    end: { positionMm: [140, 0, 0], entryDirection: [-0.3, 0, 1], clampLengthMm: 10 },
    lengthMm: 170,
    linearDensityKgPerM: 0.1,
    bendingStiffness: 0.01,
    minBendRadiusMm: 10,
    gravityMps2: [0, 0, 0],
    segmentCount: 24,
  });
  assert.ok(zeroG.convergence.converged);
  assert.ok(zeroG.nodesMm[12][2] > 15, `zero-G upward-clamped elastica must arch upward (+Z), got z=${zeroG.nodesMm[12][2]}`);
});

test('obstacle contact push-out deflects sagging cable over AABB, sphere, tilted cylinder, and triangle mesh proxies', () => {
  const cableRadiusMm = 3;
  const free = solveFlexibleCableChain({
    start: { positionMm: [0, 0, 0] },
    end: { positionMm: [200, 0, 0] },
    lengthMm: 260,
    linearDensityKgPerM: 0.15,
    bendingStiffness: 0.001,
    minBendRadiusMm: 8,
    radiusMm: cableRadiusMm,
    segmentCount: 36,
  });
  assert.ok(free.metrics.lowestPointMm[2] < -60, `free cable should sag below -60 mm, got ${free.metrics.lowestPointMm[2]}`);

  // 1. AABB shelf at z = [-40, -25] blocks the sag path.
  const aabbShelf: FlexibleCableObstacleProxy = {
    kind: 'aabb',
    id: 'shelf-aabb',
    partId: 'bracket-shelf',
    minMm: [60, -30, -40],
    maxMm: [140, 30, -25],
  };
  const onAabb = solveFlexibleCableChain({
    start: { positionMm: [0, 0, 0] },
    end: { positionMm: [200, 0, 0] },
    lengthMm: 260,
    linearDensityKgPerM: 0.15,
    bendingStiffness: 0.001,
    minBendRadiusMm: 8,
    radiusMm: cableRadiusMm,
    segmentCount: 36,
    obstacles: [aabbShelf],
  });
  assert.ok(onAabb.obstacleContacts.length > 0, 'cable resting on AABB shelf must report obstacle contacts');
  assert.ok(
    onAabb.metrics.lowestPointMm[2] > free.metrics.lowestPointMm[2] + 20,
    'AABB shelf must lift sagging cable upward',
  );
  const aabbClear = checkFlexibleCableClearance(onAabb, [aabbShelf]);
  assert.ok(
    (aabbClear.minClearanceMm ?? -Infinity) >= -0.1,
    `pushed-out cable should not deeply penetrate AABB shelf, got minClearance=${aabbClear.minClearanceMm}`,
  );

  // 2. Sphere obstacle in center of sag.
  const sphereObs: FlexibleCableObstacleProxy = {
    kind: 'sphere',
    id: 'boss-sphere',
    centerMm: [100, 0, -45],
    radiusMm: 25,
  };
  const onSphere = solveFlexibleCableChain({
    start: { positionMm: [0, 0, 0] },
    end: { positionMm: [200, 0, 0] },
    lengthMm: 260,
    linearDensityKgPerM: 0.15,
    minBendRadiusMm: 8,
    radiusMm: cableRadiusMm,
    segmentCount: 36,
    obstacles: [sphereObs],
  });
  assert.ok(onSphere.obstacleContacts.length > 0, 'cable must contact sphere obstacle');
  for (const node of onSphere.nodesMm) {
    const dCenter = Math.hypot(node[0] - 100, node[1], node[2] + 45);
    assert.ok(dCenter >= 25 + cableRadiusMm - 0.1, `node penetrated sphere: dist=${dCenter}`);
  }

  // 3. Tilted cylinder obstacle across cable path.
  const cylObs: FlexibleCableObstacleProxy = {
    kind: 'cylinder',
    id: 'cross-bar-cyl',
    startMm: [95, -50, -38],
    endMm: [105, 50, -32],
    radiusMm: 12,
  };
  const onCyl = solveFlexibleCableChain({
    start: { positionMm: [0, 0, 0] },
    end: { positionMm: [200, 0, 0] },
    lengthMm: 260,
    linearDensityKgPerM: 0.15,
    minBendRadiusMm: 8,
    radiusMm: cableRadiusMm,
    segmentCount: 36,
    obstacles: [cylObs],
  });
  assert.ok(onCyl.obstacleContacts.length > 0, 'cable must contact tilted cylinder obstacle');
  const cylClear = checkFlexibleCableClearance(onCyl, [cylObs]);
  assert.ok((cylClear.minClearanceMm ?? -Infinity) >= -0.1, `cylinder clearance=${cylClear.minClearanceMm}`);

  // 4. Triangle mesh obstacle (12-triangle box).
  const meshObs = makeBoxMeshObstacle('shelf-mesh', [65, -25, -42], [135, 25, -26]);
  const onMesh = solveFlexibleCableChain({
    start: { positionMm: [0, 0, 0] },
    end: { positionMm: [200, 0, 0] },
    lengthMm: 260,
    linearDensityKgPerM: 0.15,
    minBendRadiusMm: 8,
    radiusMm: cableRadiusMm,
    segmentCount: 36,
    obstacles: [meshObs],
  });
  assert.ok(onMesh.obstacleContacts.length > 0, 'cable must contact triangle mesh obstacle');
  const meshClear = checkFlexibleCableClearance(onMesh, [meshObs]);
  assert.ok((meshClear.minClearanceMm ?? -Infinity) >= -0.15, `mesh clearance=${meshClear.minClearanceMm}`);

  // 5. Multi-obstacle double-bar drape (contacts on both bars simultaneously).
  const doubleBars: FlexibleCableObstacleProxy[] = [
    { kind: 'cylinder', id: 'bar-left', startMm: [70, -40, -30], endMm: [70, 40, -30], radiusMm: 8 },
    { kind: 'cylinder', id: 'bar-right', startMm: [170, -40, -30], endMm: [170, 40, -30], radiusMm: 8 },
  ];
  const onDoubleBars = solveFlexibleCableChain({
    start: { positionMm: [0, 0, 0] },
    end: { positionMm: [240, 0, 0] },
    lengthMm: 320,
    linearDensityKgPerM: 0.15,
    bendingStiffness: 0.0005,
    minBendRadiusMm: 8,
    radiusMm: cableRadiusMm,
    segmentCount: 40,
    obstacles: doubleBars,
  });
  const touchedBarIds = new Set(onDoubleBars.obstacleContacts.map(c => c.obstacleId));
  assert.ok(touchedBarIds.has('bar-left') && touchedBarIds.has('bar-right'), 'cable must contact both bars');
  const doubleClear = checkFlexibleCableClearance(onDoubleBars, doubleBars);
  assert.ok((doubleClear.minClearanceMm ?? -Infinity) >= -0.1, `double-bar clearance=${doubleClear.minClearanceMm}`);
});

test('minimum bend radius violation reports exact error code, node index, 3D position, actual radius, and deficit', () => {
  // Tight hanging U-loop: span 30 mm, length 180 mm => catenary trough radius a << 35 mm.
  const tight = solveFlexibleCableChain({
    id: 'tight-harness',
    start: { positionMm: [0, 0, 0] },
    end: { positionMm: [30, 0, 0] },
    lengthMm: 180,
    linearDensityKgPerM: 0.12,
    bendingStiffness: 0,
    minBendRadiusMm: 35,
    radiusMm: 3,
    segmentCount: 36,
  });

  assert.ok(tight.bendRadiusViolations.length > 0, 'tight loop must trigger bend-radius violations');
  for (const v of tight.bendRadiusViolations) {
    assert.equal(v.code, 'CABLE_MIN_BEND_RADIUS_VIOLATION');
    assert.ok(v.nodeIndex >= 1 && v.nodeIndex < tight.segmentCount);
    assert.ok(v.actualRadiusMm < v.minBendRadiusMm);
    assert.ok(Math.abs(v.deficitMm - (v.minBendRadiusMm - v.actualRadiusMm)) < 1e-9);
    assert.ok(v.bendAngleDeg > 0 && v.bendAngleDeg <= 180);
    assert.deepEqual(v.positionMm, tight.nodesMm[v.nodeIndex]);
  }
  assert.equal(tight.metrics.bendViolationCount, tight.bendRadiusViolations.length);

  // Relaxing minBendRadiusMm below observed minimum clears all violations.
  const relaxed = solveFlexibleCableChain({
    start: { positionMm: [0, 0, 0] },
    end: { positionMm: [30, 0, 0] },
    lengthMm: 180,
    linearDensityKgPerM: 0.12,
    bendingStiffness: 0,
    minBendRadiusMm: 1,
    radiusMm: 3,
    segmentCount: 36,
  });
  assert.equal(relaxed.bendRadiusViolations.length, 0);
});

test('swept-tube clearance integration detects interference, below-minimum gap, passing clearance, explicit exclusions, and real CAD bodies', () => {
  // Solve free cable (no push-out) so we can verify exact interference vs clearance vs CAD BodyResult.
  const cable = solveFlexibleCableChain({
    id: 'harness-main',
    start: { positionMm: [0, 0, 0] },
    end: { positionMm: [200, 0, 0] },
    lengthMm: 240,
    linearDensityKgPerM: 0.15,
    minBendRadiusMm: 10,
    radiusMm: 4,
    segmentCount: 40,
  });
  const lowZ = cable.metrics.lowestPointMm[2]; // ~ -52 mm

  // Obstacle 1: strictly penetrating the sagging trough.
  const hittingBox: FlexibleCableObstacleProxy = {
    kind: 'aabb',
    id: 'interfering-pcb',
    partId: 'pcb-main',
    minMm: [80, -20, lowZ - 15],
    maxMm: [120, 20, lowZ + 5],
  };
  // Obstacle 2: below minClearanceMm=5 (surface 2.5 mm below cable outer surface).
  const nearBox: FlexibleCableObstacleProxy = {
    kind: 'aabb',
    id: 'near-heatsink',
    partId: 'heatsink',
    minMm: [80, -20, lowZ - 4 - 2.5 - 10],
    maxMm: [120, 20, lowZ - 4 - 2.5],
  };
  // Obstacle 3: well clear (12 mm below cable outer surface).
  const farBox: FlexibleCableObstacleProxy = {
    kind: 'aabb',
    id: 'chassis-floor',
    partId: 'chassis',
    minMm: [0, -50, lowZ - 4 - 12 - 10],
    maxMm: [200, 50, lowZ - 4 - 12],
  };
  // Obstacle 4: connector housing explicitly excluded by ID.
  const connectorHousing: FlexibleCableObstacleProxy = {
    kind: 'aabb',
    id: 'connector-j1',
    minMm: [-10, -10, -10],
    maxMm: [10, 10, 10],
  };

  const report = checkFlexibleCableClearance(
    cable,
    [hittingBox, nearBox, farBox, connectorHousing],
    {
      minClearanceMm: 5,
      excludeAnchorZoneMm: 18,
      excludedSegmentIndices: [20],
      excludeObstacleIds: ['connector-j1'],
    },
  );

  assert.equal(report.passed, false);
  assert.equal(report.interferingPairs.length, 1);
  assert.equal(report.interferingPairs[0].obstacleId, 'interfering-pcb');
  assert.equal(report.interferingPairs[0].code, 'CABLE_CLEARANCE_INTERFERENCE');
  assert.ok(report.interferingPairs[0].clearanceMm < 0);
  assert.ok(report.interferingPairs[0].penetrationMm > 0);

  assert.equal(report.belowMinimumPairs.length, 1);
  assert.equal(report.belowMinimumPairs[0].obstacleId, 'near-heatsink');
  assert.equal(report.belowMinimumPairs[0].code, 'CABLE_CLEARANCE_BELOW_MINIMUM');
  assert.ok(
    Math.abs(report.belowMinimumPairs[0].clearanceMm - 2.5) < 0.15,
    `expected ~2.5 mm clearance to near-heatsink, got ${report.belowMinimumPairs[0].clearanceMm}`,
  );

  const farRes = report.obstacleResults.find(o => o.obstacleId === 'chassis-floor');
  assert.ok(farRes && farRes.status === 'pass');
  assert.ok(Math.abs(farRes.clearanceMm - 12) < 0.15, `expected ~12 mm clearance to floor, got ${farRes.clearanceMm}`);

  // Explicit exclusion transparency: zero silently dropped segments or obstacles.
  assert.equal(report.checkedSegmentCount + report.excludedSegments.length, report.totalSegmentCount);
  assert.ok(report.excludedSegments.some(s => s.reason === 'anchor_zone'));
  assert.ok(report.excludedSegments.some(s => s.segmentIndex === 20 && s.reason === 'explicit_segment_exclusion'));
  assert.deepEqual(report.excludedObstacles, [
    { obstacleId: 'connector-j1', reason: 'explicit_obstacle_exclusion' },
  ]);

  // Real evaluated CAD BodyResult -> createCableObstacleFromBody -> evaluateFlexibleCableRoute.
  const floorPart = part('chassis-plate').box({ w: 220, d: 80, h: 10, x: -10, y: -40, z: lowZ - 30 });
  const evalRes = evaluateDoc(floorPart.doc, 1);
  assert.ok(evalRes.ok && evalRes.bodies.length > 0);
  const bodyMeshObs = createCableObstacleFromBody(evalRes.bodies[0], { id: 'cad-plate', mode: 'mesh' });
  const bodyAabbObs = createCableObstacleFromBody(evalRes.bodies[0], { id: 'cad-plate-box', mode: 'aabb' });
  assert.equal(bodyMeshObs.kind, 'mesh');
  assert.equal(bodyAabbObs.kind, 'aabb');

  const routeEval = evaluateFlexibleCableRoute(
    {
      id: 'agent-route',
      start: { positionMm: [0, 0, 0] },
      end: { positionMm: [200, 0, 0] },
      lengthMm: 240,
      linearDensityKgPerM: 0.15,
      minBendRadiusMm: 10,
      radiusMm: 4,
      segmentCount: 36,
      obstacles: [bodyMeshObs],
    },
    { minClearanceMm: 5 },
  );
  assert.equal(routeEval.ok, true);
  assert.deepEqual(routeEval.violationCodes, []);
  assert.ok((routeEval.clearance.minClearanceMm ?? 0) > 10);

  // Full-exclusion audit: when anchor zone covers entire cable with active obstacles, fail closed
  // (`passed: false`) and explicitly report every excluded segment.
  const allExcluded = checkFlexibleCableClearance(cable, [hittingBox], { excludeAnchorZoneMm: 200 });
  assert.equal(allExcluded.checkedSegmentCount, 0);
  assert.equal(allExcluded.excludedSegments.length, cable.segmentCount);
  assert.equal(allExcluded.minClearanceMm, null);
  assert.equal(allExcluded.passed, false);

  const allExcludedRoute = evaluateFlexibleCableRoute(
    {
      start: { positionMm: [0, 0, 0] },
      end: { positionMm: [200, 0, 0] },
      lengthMm: 240,
      linearDensityKgPerM: 0.15,
      minBendRadiusMm: 10,
      radiusMm: 4,
      segmentCount: 24,
      obstacles: [bodyMeshObs],
    },
    { excludeAnchorZoneMm: 200 },
  );
  assert.equal(allExcludedRoute.ok, false);
  assert.ok(allExcludedRoute.violationCodes.includes('CABLE_CLEARANCE_NO_SEGMENTS_CHECKED'));

  // Zero active obstacles with all segments excluded has nothing to collide with -> passed: true.
  const noObsExcluded = checkFlexibleCableClearance(cable, [], { excludeAnchorZoneMm: 200 });
  assert.equal(noObsExcluded.passed, true);
});

test('strict input guards refuse taut-impossible lengths, NaN/Infinity, negative parameters, bad obstacles, and non-convergence without degrading to a straight line', () => {
  const validBase = {
    start: { positionMm: [0, 0, 0] as const },
    end: { positionMm: [100, 0, 0] as const },
    lengthMm: 120,
    linearDensityKgPerM: 0.1,
    bendingStiffness: 0.001,
    minBendRadiusMm: 10,
    radiusMm: 2,
  };

  const expectCode = (fn: () => unknown, code: string) => {
    assert.throws(fn, (err: unknown) => {
      assert.ok(err instanceof BarocssError, `expected BarocssError(${code}), got ${String(err)}`);
      assert.equal(err.code, code, `expected code ${code}, got ${err.code}: ${err.message}`);
      return true;
    });
  };

  // 1. Taut-impossible length < anchorDistance.
  expectCode(() => solveFlexibleCableChain({ ...validBase, lengthMm: 95 }), 'CABLE_LENGTH_TOO_SHORT');

  // 2. Non-finite / negative / zero parameters.
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    expectCode(() => solveFlexibleCableChain({ ...validBase, lengthMm: bad }), 'CABLE_INVALID_PARAMETER');
    expectCode(() => solveFlexibleCableChain({ ...validBase, linearDensityKgPerM: bad }), 'CABLE_INVALID_PARAMETER');
    expectCode(() => solveFlexibleCableChain({ ...validBase, bendingStiffness: bad }), 'CABLE_INVALID_PARAMETER');
    expectCode(() => solveFlexibleCableChain({ ...validBase, minBendRadiusMm: bad }), 'CABLE_INVALID_PARAMETER');
    expectCode(() => solveFlexibleCableChain({ ...validBase, radiusMm: bad }), 'CABLE_INVALID_PARAMETER');
    expectCode(() => solveFlexibleCableChain({ ...validBase, start: { positionMm: [bad, 0, 0] } }), 'CABLE_INVALID_ANCHOR');
    expectCode(() => solveFlexibleCableChain({ ...validBase, gravityMps2: [0, 0, bad] }), 'CABLE_INVALID_PARAMETER');
  }
  expectCode(() => solveFlexibleCableChain({ ...validBase, linearDensityKgPerM: 0 }), 'CABLE_INVALID_PARAMETER');
  expectCode(() => solveFlexibleCableChain({ ...validBase, linearDensityKgPerM: -0.2 }), 'CABLE_INVALID_PARAMETER');
  expectCode(() => solveFlexibleCableChain({ ...validBase, bendingStiffness: -1e-4 }), 'CABLE_INVALID_PARAMETER');
  expectCode(() => solveFlexibleCableChain({ ...validBase, minBendRadiusMm: 0 }), 'CABLE_INVALID_PARAMETER');
  expectCode(() => solveFlexibleCableChain({ ...validBase, radiusMm: -1 }), 'CABLE_INVALID_PARAMETER');
  expectCode(() => solveFlexibleCableChain({ ...validBase, segmentCount: 1 }), 'CABLE_INVALID_PARAMETER');
  expectCode(() => solveFlexibleCableChain({ ...validBase, start: { positionMm: [0, 0, 0], entryDirection: [0, 0, 0] } }), 'CABLE_INVALID_ANCHOR');
  expectCode(() => solveFlexibleCableChain({ ...validBase, start: { positionMm: [0, 0, 0], clampLengthMm: 10 } }), 'CABLE_INVALID_ANCHOR');
  expectCode(() => solveFlexibleCableChain({ ...validBase, end: { positionMm: [100, 0, 0], clampLengthMm: 10 } }), 'CABLE_INVALID_ANCHOR');
  expectCode(() => solveFlexibleCableChain({ ...validBase, linearDensityKgPerM: 0.1, linearDensityGPerM: 250 }), 'CABLE_INVALID_PARAMETER');
  expectCode(() => createCableObstacleFromBody(null as unknown as Parameters<typeof createCableObstacleFromBody>[0]), 'CABLE_INVALID_OBSTACLE');
  expectCode(() => createCableObstacleFromBody({} as unknown as Parameters<typeof createCableObstacleFromBody>[0]), 'CABLE_INVALID_OBSTACLE');

  // 3. Invalid obstacle proxies.
  expectCode(() => solveFlexibleCableChain({
    ...validBase,
    obstacles: [{ kind: 'aabb', id: 'bad-box', minMm: [10, 0, 0], maxMm: [5, 10, 10] }],
  }), 'CABLE_INVALID_OBSTACLE');
  expectCode(() => solveFlexibleCableChain({
    ...validBase,
    obstacles: [{ kind: 'sphere', id: 'bad-sph', centerMm: [50, 0, 0], radiusMm: -5 }],
  }), 'CABLE_INVALID_OBSTACLE');
  expectCode(() => solveFlexibleCableChain({
    ...validBase,
    obstacles: [{ kind: 'cylinder', id: 'bad-cyl', startMm: [0, 0, 0], endMm: [0, 0, 0], radiusMm: 5 }],
  }), 'CABLE_INVALID_OBSTACLE');
  expectCode(() => solveFlexibleCableChain({
    ...validBase,
    obstacles: [{ kind: 'mesh', id: 'bad-mesh', positionsMm: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 9] }],
  }), 'CABLE_INVALID_OBSTACLE');
  expectCode(() => solveFlexibleCableChain({
    ...validBase,
    obstacles: [
      { kind: 'sphere', id: 'dup', centerMm: [50, 0, -50], radiusMm: 5 },
      { kind: 'sphere', id: 'dup', centerMm: [60, 0, -50], radiusMm: 5 },
    ],
  }), 'CABLE_INVALID_OBSTACLE');

  // 4. Non-convergence MUST refuse with CABLE_SOLVER_NON_CONVERGENT (never degrade to straight line!).
  expectCode(() => solveFlexibleCableChain({
    ...validBase,
    lengthMm: 160,
    maxIterations: 1,
    positionToleranceMm: 1e-6,
  }), 'CABLE_SOLVER_NON_CONVERGENT');

  // Taut cable (length === span) blocked by a huge obstacle: physically impossible without stretching -> refuses!
  expectCode(() => solveFlexibleCableChain({
    ...validBase,
    lengthMm: 100,
    radiusMm: 2,
    segmentCount: 20,
    maxIterations: 200,
    obstacles: [{ kind: 'sphere', id: 'blocker', centerMm: [50, 0, 0], radiusMm: 20 }],
  }), 'CABLE_SOLVER_NON_CONVERGENT');
});

test('adversarial regressions: industrial spans 50..2000 mm, solid mesh piercing parity, solver-clearance zero-contradiction, and narrow sub-chord anti-tunneling', () => {
  // 1. Wide industrial span & slack matrix (50..2000 mm, shallow 3%..deep 100% slack, N=8..64).
  for (const [spanMm, lengthMm, segmentCount] of [
    [50, 60, undefined],
    [150, 155, 36],
    [200, 202, 32],
    [200, 400, 48],
    [350, 420, 44],
    [500, 600, undefined],
    [800, 960, undefined],
    [1000, 1200, undefined],
    [2000, 2400, undefined],
    [300, 360, 8],
    [300, 360, 64],
  ] as const) {
    const res = solveFlexibleCableChain({
      start: { positionMm: [0, 0, 0] },
      end: { positionMm: [spanMm, 0, 0] },
      lengthMm,
      linearDensityKgPerM: 0.12,
      bendingStiffness: 0,
      minBendRadiusMm: 5,
      ...(segmentCount !== undefined ? { segmentCount } : {}),
    });
    assert.ok(res.convergence.converged);
    const a = solveExactCatenaryParam(spanMm, lengthMm);
    const exactSag = a * (Math.cosh(spanMm / (2 * a)) - 1);
    const relErr = Math.abs(res.metrics.maxSagMm - exactSag) / exactSag;
    assert.ok(
      relErr < 0.015,
      `S=${spanMm} L=${lengthMm} N=${res.segmentCount}: exactSag=${exactSag.toFixed(3)}, got=${res.metrics.maxSagMm.toFixed(3)} (relErr=${(relErr * 100).toFixed(2)}%)`,
    );
  }

  // 2. Segment piercing a closed 12-triangle solid box mesh matches exact AABB negative penetration depth (-1 mm).
  const piercingCable = solveFlexibleCableChain({
    start: { positionMm: [0, 0, 0] },
    end: { positionMm: [50, 0, 0] },
    lengthMm: 50,
    linearDensityKgPerM: 0.1,
    minBendRadiusMm: 5,
    radiusMm: 0,
    segmentCount: 2,
  });
  const aabbBox: FlexibleCableObstacleProxy = { kind: 'aabb', id: 'box-aabb', minMm: [12, -10, -10], maxMm: [14, 10, 10] };
  const meshBox = makeBoxMeshObstacle('box-mesh', [12, -10, -10], [14, 10, 10]);
  const clearAabb = checkFlexibleCableClearance(piercingCable, [aabbBox]);
  const clearMesh = checkFlexibleCableClearance(piercingCable, [meshBox]);
  assert.equal(clearAabb.passed, false);
  assert.equal(clearMesh.passed, false);
  assert.equal(clearMesh.obstacleResults[0].status, 'interference');
  assert.equal(clearMesh.obstacleResults[0].code, 'CABLE_CLEARANCE_INTERFERENCE');
  assert.ok(Math.abs((clearMesh.minClearanceMm ?? 0) - -1) < 1e-6, `expected -1 mm mesh penetration, got ${clearMesh.minClearanceMm}`);
  assert.ok(Math.abs(clearMesh.obstacleResults[0].penetrationMm - clearAabb.obstacleResults[0].penetrationMm) < 1e-6);

  // 3a. Solver-vs-clearance zero-contradiction on curved sphere+tilted cylinder AND thin 2 mm mesh shelf.
  const sphereCylRoute = evaluateFlexibleCableRoute(
    {
      start: { positionMm: [0, 0, 0] },
      end: { positionMm: [200, 0, 0] },
      lengthMm: 260,
      linearDensityKgPerM: 0.15,
      minBendRadiusMm: 5,
      radiusMm: 3,
      segmentCount: 36,
      obstacles: [
        { kind: 'sphere', id: 'sph', centerMm: [70, 0, -25], radiusMm: 12 },
        { kind: 'cylinder', id: 'cyl', startMm: [130, -30, -35], endMm: [130, 30, -15], radiusMm: 8 },
      ],
    },
    { minClearanceMm: 0 },
  );
  assert.equal(sphereCylRoute.ok, true);
  assert.deepEqual(sphereCylRoute.violationCodes, []);
  assert.ok((sphereCylRoute.clearance.minClearanceMm ?? -1) >= 0);
  assert.ok(sphereCylRoute.cable.obstacleContacts.length > 0);

  const thinMeshRoute = evaluateFlexibleCableRoute(
    {
      start: { positionMm: [0, 0, 0] },
      end: { positionMm: [200, 0, 0] },
      lengthMm: 260,
      linearDensityKgPerM: 0.15,
      minBendRadiusMm: 5,
      radiusMm: 0,
      segmentCount: 36,
      obstacles: [makeBoxMeshObstacle('thin-shelf', [95, -25, -30], [105, 25, -28])],
    },
    { minClearanceMm: 0 },
  );
  assert.equal(thinMeshRoute.ok, true);
  assert.deepEqual(thinMeshRoute.violationCodes, []);
  assert.ok((thinMeshRoute.clearance.minClearanceMm ?? -1) >= 0);
  assert.ok(thinMeshRoute.cable.obstacleContacts.length > 0);

  // 3b. Narrow sub-chord AABB fin strictly below chord catches cable cleanly from above (zero warm-start tunneling).
  const narrowFinRoute = evaluateFlexibleCableRoute(
    {
      start: { positionMm: [0, 0, 0] },
      end: { positionMm: [200, 0, 0] },
      lengthMm: 280,
      linearDensityKgPerM: 0.15,
      minBendRadiusMm: 5,
      radiusMm: 2,
      segmentCount: 40,
      obstacles: [{ kind: 'aabb', id: 'narrow-fin', minMm: [99, -20, -20], maxMm: [101, 20, -5] }],
    },
    { minClearanceMm: 0 },
  );
  assert.equal(narrowFinRoute.ok, true);
  assert.deepEqual(narrowFinRoute.violationCodes, []);
  assert.ok(narrowFinRoute.cable.obstacleContacts.length > 0, 'cable must catch narrow fin from above');
  assert.ok(narrowFinRoute.cable.nodesMm[20][2] >= -5 + 2 - 1e-3, `midpoint must rest above fin top, got z=${narrowFinRoute.cable.nodesMm[20][2]}`);
  assert.ok((narrowFinRoute.clearance.minClearanceMm ?? -1) >= 0);
});
