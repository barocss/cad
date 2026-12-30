import test from 'node:test';
import assert from 'node:assert/strict';
import { booleanAnalytic, brepMassProperties, extrudeProfileWithHoles } from '@barocss/cad';
import { PhysicsError } from '../src/index.ts';
import { admitCadSurfaceProxy } from '../src/cad-proxy.ts';
import {
  checkAssemblyStability,
  checkMotionClearance,
  simulateDropSettle,
} from '../src/engineering.ts';

const near = (actual, expected, tol = 1e-6) =>
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= tol,
    `expected ${actual} to be within ${tol} of ${expected}`,
  );

const hasCode = (code) => (err) => err instanceof PhysicsError && err.code === code;

function makeRectBrep(id, x0, y0, x1, y1, z0, height) {
  return extrudeProfileWithHoles({
    id,
    outer: [
      { kind: 'line', start: [x0, y0] },
      { kind: 'line', start: [x1, y0] },
      { kind: 'line', start: [x1, y1] },
      { kind: 'line', start: [x0, y1] },
    ],
    from: z0,
    height,
  });
}

function makeLBracketBrep(id) {
  // L-shaped profile in XY (100x80 outer, 20mm wall thickness), extruded 30mm in Z.
  // Area = 100*20 + 20*60 = 3200 mm^2, Volume = 96,000 mm^3.
  return extrudeProfileWithHoles({
    id,
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [100, 0] },
      { kind: 'line', start: [100, 20] },
      { kind: 'line', start: [20, 20] },
      { kind: 'line', start: [20, 80] },
      { kind: 'line', start: [0, 80] },
    ],
    from: 0,
    height: 30,
  });
}

function quatFromAxisAngle(axis, angleRad) {
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  const s = Math.sin(angleRad / 2) / len;
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angleRad / 2)];
}

test('checkAssemblyStability evaluates real @barocss/cad B-Rep L-bracket + payload assembly (stable)', () => {
  const bracket = makeLBracketBrep('l_bracket');
  const payload = makeRectBrep('payload', 30, 30, 70, 70, 30, 40); // 40x40x40 = 64,000 mm^3

  const bracketProps = brepMassProperties(bracket, 2.7);
  const payloadProps = brepMassProperties(payload, 7.85);
  const expectedTotalMassKg = (bracketProps.mass + payloadProps.mass) / 1000;

  const result = checkAssemblyStability({
    bodies: [
      { id: 'bracket', brep: bracket, densityGPerCm3: 2.7 },
      { id: 'payload', brep: payload, densityKgPerM3: 7850 },
    ],
    // Include interior redundant points to verify 2D convex hull extraction.
    supportPointsMM: [
      [0, 0, 0],
      [100, 0, 0],
      [50, 50, 0],
      [100, 80, 0],
      [25, 40, 0],
      [0, 80, 0],
    ],
  });

  assert.equal(result.stable, true);
  near(result.totalMassKg, expectedTotalMassKg, 1e-9);
  assert.equal(result.supportPolygonMM.length, 4);
  near(result.supportAreaMM2, 8000, 1e-6);
  assert.ok(result.marginMM > 20, `expected generous margin > 20mm, got ${result.marginMM}`);
  assert.equal(result.bodies.length, 2);
  assert.equal(result.bodies[0].source, 'brep');
  assert.equal(result.bodies[1].source, 'brep');
  assert.ok(result.tippingEdge !== null);
  near(Math.hypot(...result.tippingDirection), 1, 1e-9);
});

test('checkAssemblyStability detects overhang tipping direction, edge, and negative margin for offset B-Rep assembly', () => {
  const basePlate = makeRectBrep('base_plate', 0, 0, 100, 100, 0, 10); // Aluminum 2.7 g/cm^3 -> 0.27 kg, CoM X=50
  const heavyArm = makeRectBrep('heavy_arm', 0, 20, 100, 80, 10, 40); // Steel 7.85 g/cm^3 -> 1.884 kg, local CoM X=50

  // Shift heavyArm +100mm along +X so its CoM sits at X=150mm, pulling composite CoM outside X=100mm support edge.
  const result = checkAssemblyStability({
    bodies: [
      { id: 'base', brep: basePlate, densityGPerCm3: 2.7 },
      { id: 'arm', brep: heavyArm, densityGPerCm3: 7.85, pose: { positionMM: [100, 0, 0] } },
    ],
    supportPointsMM: [
      [0, 0, 0],
      [100, 0, 0],
      [100, 100, 0],
      [0, 100, 0],
    ],
  });

  const expectedComX = (0.27 * 50 + 1.884 * 150) / (0.27 + 1.884);
  assert.equal(result.stable, false);
  near(result.centerOfMassMM[0], expectedComX, 1e-6);
  near(result.marginMM, 100 - expectedComX, 1e-6);
  assert.ok(result.marginMM < -35, `expected overhang margin < -35mm, got ${result.marginMM}`);
  // Tipping direction must point along +X.
  near(result.tippingDirection[0], 1, 1e-6);
  near(result.tippingDirection[1], 0, 1e-6);
  near(result.tippingDirection[2], 0, 1e-6);
  assert.ok(result.tippingEdge !== null);
  near(result.tippingEdge.startMM[0], 100, 1e-6);
  near(result.tippingEdge.endMM[0], 100, 1e-6);
  near(result.tippingEdge.closestPointMM[0], 100, 1e-6);
});

test('checkAssemblyStability handles inclined planes, degenerate supports, and invalid inputs', () => {
  // Tall tower mounted perpendicular to a 45° ramp: its CoM sits 100mm along the ramp normal,
  // so the vertical gravity plumb line hits downhill at x = +70.7mm, well outside [-10, +10].
  const normal = [Math.SQRT1_2, 0, Math.SQRT1_2];
  const rampResult = checkAssemblyStability({
    bodies: [{ id: 'tall_tower', massKg: 5, comMM: [100 * Math.SQRT1_2, 0, 100 * Math.SQRT1_2] }],
    supportPointsMM: [
      [-10, -20, 10],
      [10, -20, -10],
      [10, 20, -10],
      [-10, 20, 10],
    ],
    supportPlane: { originMM: [0, 0, 0], normal },
    gravityDirection: [0, 0, -1],
  });
  assert.equal(rampResult.stable, false);
  assert.ok(rampResult.marginMM < -50, `expected steep downhill overhang, got ${rampResult.marginMM}`);

  // Collinear 2-point knife-edge support has zero area and cannot be stable.
  const knifeEdge = checkAssemblyStability({
    bodies: [{ id: 'block', massKg: 1, comMM: [50, 0, 20] }],
    supportPointsMM: [[0, 0, 0], [100, 0, 0]],
  });
  assert.equal(knifeEdge.stable, false);
  near(knifeEdge.supportAreaMM2, 0, 1e-9);

  assert.throws(
    () => checkAssemblyStability({ bodies: [], supportPointsMM: [[0, 0, 0]] }),
    hasCode('INVALID_CONFIG'),
  );
});

test('checkMotionClearance verifies collision-free and colliding articulated box/sphere paths with AABB culling', () => {
  const parts = [
    { id: 'obstacle', geometry: { kind: 'box', halfExtentsMM: [20, 20, 20] }, initialPose: { positionMM: [100, 0, 0] } },
    { id: 'far_fixture', geometry: { kind: 'box', halfExtentsMM: [10, 10, 10] }, initialPose: { positionMM: [500, 500, 0] } },
    { id: 'tool', geometry: { kind: 'sphere', radiusMM: 10 } },
  ];

  // Clear pass: tool moves along Y from -60 to +60 at X=65 -> only t=0.5 (Y=0) faces obstacle Y in [-20,20],
  // achieving unique minimum clearance 80 - (65 + 10) = 5 mm at step 2.
  const clearSteps = [0, 0.25, 0.5, 0.75, 1].map((t) => ({
    t,
    poses: { tool: { positionMM: [65, -60 + 120 * t, 0] } },
  }));
  const clearResult = checkMotionClearance({ parts, steps: clearSteps });
  assert.equal(clearResult.collides, false);
  assert.equal(clearResult.firstCollision, null);
  near(clearResult.minClearanceMM, 5, 1e-6);
  assert.deepEqual(clearResult.minClearancePair, ['obstacle', 'tool']);
  assert.equal(clearResult.minClearanceStepIndex, 2);
  // Broad-phase AABB should prune far_fixture pairs in every step.
  assert.ok(
    clearResult.stats.narrowPhasePairsEvaluated < clearResult.stats.broadPhasePairsTested,
    `expected broad-phase pruning: narrow=${clearResult.stats.narrowPhasePairsEvaluated} broad=${clearResult.stats.broadPhasePairsTested}`,
  );

  // Colliding pass: tool drives from X=50 toward obstacle X=[80,120] in 10mm increments.
  // t=0 (X=50): clearance 20mm; t=1 (X=60): 10mm; t=2 (X=70): 0mm (touch/collide); t=3 (X=75): -5mm penetration.
  const collideSteps = [
    { t: 0.0, poses: { tool: { positionMM: [50, 0, 0] } } },
    { t: 0.1, poses: { tool: { positionMM: [60, 0, 0] } } },
    { t: 0.2, poses: { tool: { positionMM: [70, 0, 0] } } },
    { t: 0.3, poses: { tool: { positionMM: [75, 0, 0] } } },
  ];
  const collideResult = checkMotionClearance({ parts, steps: collideSteps });
  assert.equal(collideResult.collides, true);
  assert.ok(collideResult.firstCollision !== null);
  assert.equal(collideResult.firstCollision.stepIndex, 2);
  near(collideResult.firstCollision.t, 0.2, 1e-12);
  assert.deepEqual(collideResult.firstCollision.pair, ['obstacle', 'tool']);
  near(collideResult.firstCollision.contactPointMM[0], 80, 1e-6);
  near(collideResult.minClearanceMM, -5, 1e-6);
  assert.equal(collideResult.minClearanceStepIndex, 3);

  // Oriented box-vs-box exact clearance: 45° rotated 20x20x20 box (half-diagonal 10*sqrt(2)) near stationary box.
  const obbResult = checkMotionClearance({
    parts: [
      { id: 'boxA', geometry: { kind: 'box', halfExtentsMM: [10, 10, 10] }, initialPose: { positionMM: [0, 0, 0] } },
      { id: 'boxB', geometry: { kind: 'box', halfExtentsMM: [10, 10, 10] } },
    ],
    steps: [
      {
        t: 0,
        poses: {
          boxB: {
            positionMM: [30, 0, 0],
            orientationXYZW: quatFromAxisAngle([0, 0, 1], Math.PI / 4),
          },
        },
      },
    ],
  });
  assert.equal(obbResult.collides, false);
  near(obbResult.minClearanceMM, 30 - 10 - 10 * Math.SQRT2, 1e-6);
});

test('checkMotionClearance evaluates real @barocss/cad B-Rep sweep clearance and reports offending face IDs', () => {
  const baseBrep = makeRectBrep('stator', 0, 0, 60, 60, 0, 40);
  const armBrep = makeRectBrep('rotor_arm', 0, -10, 80, 10, 10, 20);

  // 1. Clear pass above base along Z (arm translated +50mm in Z -> bottom at Z=60 vs base top Z=40 -> 20mm gap).
  const clearResult = checkMotionClearance({
    parts: [
      { id: 'stator', geometry: { kind: 'brep', brep: baseBrep } },
      { id: 'arm', geometry: { kind: 'brep', brep: armBrep } },
    ],
    steps: [
      { t: 0, poses: { arm: { positionMM: [0, 30, 50] } } },
      { t: 1, poses: { arm: { positionMM: [20, 30, 50], orientationXYZW: quatFromAxisAngle([0, 0, 1], Math.PI / 6) } } },
    ],
  });
  assert.equal(clearResult.collides, false);
  near(clearResult.minClearanceMM, 20, 1e-5);
  assert.equal(clearResult.firstCollision, null);

  // 2. Colliding swing: arm pivoted at (-20, 30, 0) swings in XY into stator X=[0,60].
  const anglesDeg = [-75, -60, -30, 0];
  const swingSteps = anglesDeg.map((deg, idx) => ({
    t: idx * 0.25,
    poses: {
      arm: {
        positionMM: [-20, 30, 0],
        orientationXYZW: quatFromAxisAngle([0, 0, 1], (deg * Math.PI) / 180),
      },
    },
  }));
  const swingResult = checkMotionClearance({
    parts: [
      { id: 'stator', geometry: { kind: 'brep', brep: baseBrep } },
      { id: 'arm', geometry: { kind: 'brep', brep: armBrep } },
    ],
    steps: swingSteps,
  });

  assert.equal(swingResult.collides, true);
  assert.ok(swingResult.firstCollision !== null);
  assert.deepEqual(swingResult.firstCollision.pair, ['stator', 'arm']);
  assert.ok(swingResult.firstCollision.stepIndex >= 1, 'arm should start clear and collide mid-swing');
  assert.ok(
    typeof swingResult.firstCollision.faceAId === 'string' && swingResult.firstCollision.faceAId.length > 0,
    `expected real B-Rep faceAId, got ${swingResult.firstCollision.faceAId}`,
  );
  assert.ok(
    typeof swingResult.firstCollision.faceBId === 'string' && swingResult.firstCollision.faceBId.length > 0,
    `expected real B-Rep faceBId, got ${swingResult.firstCollision.faceBId}`,
  );

  // 3. ignorePairs skips excluded joint-adjacent pairs.
  const ignoredResult = checkMotionClearance({
    parts: [
      { id: 'stator', geometry: { kind: 'brep', brep: baseBrep } },
      { id: 'arm', geometry: { kind: 'brep', brep: armBrep } },
    ],
    steps: swingSteps,
    ignorePairs: [['stator', 'arm']],
  });
  assert.equal(ignoredResult.collides, false);
  assert.equal(ignoredResult.minClearanceMM, Infinity);
});

test('simulateDropSettle settles flat and tilted CAD boxes onto datum planes via createPhysicsWorld', () => {
  // 1. Flat box drop onto Z=0 datum plane.
  const flatResult = simulateDropSettle({
    part: {
      kind: 'box',
      id: 'mounting_block',
      massKg: 1.2,
      halfExtentsMM: [40, 30, 15],
      initialPose: { positionMM: [0, 0, 80] },
    },
    datumPlane: { originMM: [0, 0, 0], normal: [0, 0, 1] },
  });

  assert.equal(flatResult.converged, true);
  assert.equal(flatResult.inContact, true);
  assert.equal(flatResult.profileUsed, 'rigid-persistent-box-v1');
  near(flatResult.contactHeightMM, 0, 1.0);
  near(flatResult.clearanceToDatumMM, 0, 1.0);
  near(flatResult.finalPose.positionMM[2], 15, 1.0);
  assert.ok(flatResult.tiltAngleDeg < 0.5, `expected flat tilt < 0.5 deg, got ${flatResult.tiltAngleDeg}`);

  // 2. Tilted box (15 deg about X) dropped onto an elevated datum plane at Z=25mm settles flat.
  const tiltedResult = simulateDropSettle({
    part: {
      kind: 'box',
      id: 'tilted_block',
      massKg: 2.0,
      halfExtentsMM: [60, 50, 20],
      initialPose: {
        positionMM: [10, 20, 90],
        orientationXYZW: quatFromAxisAngle([1, 0, 0], (15 * Math.PI) / 180),
      },
    },
    datumPlane: { originMM: [0, 0, 25], normal: [0, 0, 1] },
    maxSteps: 900,
  });

  assert.equal(tiltedResult.converged, true);
  assert.equal(tiltedResult.inContact, true);
  near(tiltedResult.contactHeightMM, 25, 1.5);
  near(tiltedResult.clearanceToDatumMM, 0, 1.5);
  assert.ok(tiltedResult.tiltAngleDeg < 2.0, `expected settled tilt < 2 deg, got ${tiltedResult.tiltAngleDeg}`);
  assert.ok(tiltedResult.rotationDeltaDeg > 10, `expected box to rotate flat (~15 deg), got ${tiltedResult.rotationDeltaDeg}`);
});

test('simulateDropSettle supports real @barocss/cad B-Rep solids and CadSurfaceProxy on arbitrary datum planes', () => {
  // 1. Real @barocss/cad B-Rep plate starting 40mm above Z=0 datum plane.
  const plateBrep = makeRectBrep('plate', 0, 0, 100, 80, 40, 20);
  const expectedMassKg = brepMassProperties(plateBrep, 2.7).mass / 1000;
  const brepResult = simulateDropSettle({
    part: {
      kind: 'brep',
      id: 'alu_plate',
      brep: plateBrep,
      densityGPerCm3: 2.7,
    },
    datumPlane: { originMM: [0, 0, 0], normal: [0, 0, 1] },
  });

  assert.equal(brepResult.converged, true);
  near(brepResult.massKg, expectedMassKg, 1e-9);
  near(brepResult.contactHeightMM, 0, 1.0);
  near(brepResult.partTransformMM.translationMM[2], -40, 1.0);
  assert.ok(brepResult.tiltAngleDeg < 0.5);

  // 2. CadSurfaceProxy dropped onto a Y-up datum plane (Y=0).
  const cadSource = `@model drop_plate {
  version: 0;
  length-unit: mm;
  @surface #plate_top {
    type: nurbs;
    degree-u: 1;
    degree-v: 1;
    knots-u: [0,0,1,1];
    knots-v: [0,0,1,1];
    control-points: [[[0,60,0],[0,60,80]],[[100,80,0],[100,80,80]]];
    weights: [[1,1],[1,1]];
  }
}`;
  const proxy = admitCadSurfaceProxy(cadSource, {
    sourceVersion: 0,
    sourceRevision: 'rev1',
    modelId: 'drop_plate',
    surfaceId: 'plate_top',
    kind: 'dynamic',
    proxy: 'box',
    massKg: 1.5,
  });

  const proxyResult = simulateDropSettle({
    part: { kind: 'cad-proxy', proxy },
    datumPlane: { originMM: [0, 0, 0], normal: [0, 1, 0] },
  });
  assert.equal(proxyResult.converged, true);
  assert.equal(proxyResult.inContact, true);
  near(proxyResult.contactHeightMM, 0, 1.0);
  near(proxyResult.finalPose.positionMM[1], 10, 1.0);
  assert.ok(proxyResult.tiltAngleDeg < 0.5);

  // 3. Invalid drop configs are cleanly rejected.
  assert.throws(
    () => simulateDropSettle({
      part: { kind: 'box', massKg: 1, halfExtentsMM: [20, 20, 20], initialPose: { positionMM: [0, 0, -50] } },
      datumPlane: { originMM: [0, 0, 0], normal: [0, 0, 1] },
    }),
    hasCode('INITIAL_OVERLAP'),
  );
  assert.throws(
    () => simulateDropSettle({
      part: { kind: 'box', massKg: 1, halfExtentsMM: [20, 20, 20], initialPose: { positionMM: [0, 0, 50] } },
      datumPlane: { originMM: [0, 0, 0], normal: [0, 0, 1] },
      gravityMps2: [0, 0, 9.81],
    }),
    hasCode('INVALID_CONFIG'),
  );
});

test('#3969 checkMotionClearance handles prototype-key part IDs, non-object poses, and malicious mesh face ranges safely', () => {
  // 1. Prototype-key part IDs ('toString', 'constructor', 'valueOf') must NOT collide with Object.prototype when poses={}
  const protoResult = checkMotionClearance({
    parts: [
      { id: 'toString', geometry: { kind: 'sphere', radiusMM: 10 }, initialPose: { positionMM: [0, 0, 0] } },
      { id: 'constructor', geometry: { kind: 'sphere', radiusMM: 10 }, initialPose: { positionMM: [50, 0, 0] } },
      { id: 'valueOf', geometry: { kind: 'sphere', radiusMM: 10 }, initialPose: { positionMM: [120, 0, 0] } },
    ],
    steps: [{ t: 0, poses: {} }],
  });
  assert.equal(protoResult.collides, false, 'prototype-key parts must preserve initialPose instead of teleporting to origin');
  near(protoResult.minClearanceMM, 30, 1e-6);

  // 2. Non-object step.poses or non-object per-part pose must throw PhysicsError('INVALID_CONFIG')
  for (const badPoses of [null, [], 'bad', 42]) {
    assert.throws(
      () => checkMotionClearance({
        parts: [
          { id: 'a', geometry: { kind: 'sphere', radiusMM: 5 } },
          { id: 'b', geometry: { kind: 'sphere', radiusMM: 5 }, initialPose: { positionMM: [30, 0, 0] } },
        ],
        steps: [{ t: 0, poses: badPoses }],
      }),
      hasCode('INVALID_CONFIG'),
    );
  }
  for (const badPose of [null, [], 'bad', 42, () => ({})]) {
    assert.throws(
      () => checkMotionClearance({
        parts: [
          { id: 'a', geometry: { kind: 'sphere', radiusMM: 5 } },
          { id: 'b', geometry: { kind: 'sphere', radiusMM: 5 }, initialPose: { positionMM: [30, 0, 0] } },
        ],
        steps: [{ t: 0, poses: { a: badPose } }],
      }),
      hasCode('INVALID_CONFIG'),
    );
  }

  // 3. Malicious negative / non-finite / fractional face ranges must reject immediately (zero DoS)
  const triPositions = [0, 0, 0, 10, 0, 0, 0, 10, 0];
  const triIndices = [0, 1, 2];
  for (const badFace of [
    { faceId: 'f0', indexOffset: -1e9, indexCount: 1e9 },
    { faceId: 'f0', indexOffset: 0, indexCount: -3 },
    { faceId: 'f0', indexOffset: Number.NaN, indexCount: 3 },
    { faceId: 'f0', indexOffset: 0, indexCount: Infinity },
    { faceId: 'f0', indexOffset: 1.5, indexCount: 3 },
  ]) {
    assert.throws(
      () => checkMotionClearance({
        parts: [
          { id: 'm', geometry: { kind: 'mesh', positionsMM: triPositions, indices: triIndices, faces: [badFace] } },
          { id: 's', geometry: { kind: 'sphere', radiusMM: 2 }, initialPose: { positionMM: [50, 0, 0] } },
        ],
        steps: [{ t: 0, poses: {} }],
      }),
      hasCode('INVALID_CONFIG'),
    );
  }

  // 4. Oversized valid finite non-negative integer indexCount clamps in O(triCount)
  const t0 = performance.now();
  const clampedRes = checkMotionClearance({
    parts: [
      { id: 'm', geometry: { kind: 'mesh', positionsMM: triPositions, indices: triIndices, faces: [{ faceId: 'top', indexOffset: 0, indexCount: 1_000_000_000 }] } },
      { id: 's', geometry: { kind: 'sphere', radiusMM: 2 }, initialPose: { positionMM: [50, 0, 0] } },
    ],
    steps: [{ t: 0, poses: {} }],
  });
  assert.ok(performance.now() - t0 < 200, 'oversized face range must clamp in O(triCount)');
  assert.equal(clampedRes.collides, false);
  assert.equal(clampedRes.minClearanceFaces?.[0], 'top');
});

test('#5194: simulateDropSettle tips unstable cantilevered B-Rep using true CoM and measures zero tilt on tilted datum planes', () => {
  // 1. Cantilevered steel L-structure: narrow foot x in [0, 20] mm, wide upper overhang x in [0, 100] mm
  const foot = makeRectBrep('foot', 0, -20, 20, 20, 0, 20);
  const overhang = makeRectBrep('overhang', 0, -20, 100, 20, 20, 50);
  const lBrep = booleanAnalytic(foot, overhang, 'union');

  const stability = checkAssemblyStability({
    bodies: [{ id: 'L', brep: lBrep, densityGPerCm3: 7.85 }],
    supportPointsMM: [[0, -20, 0], [20, -20, 0], [20, 20, 0], [0, 20, 0]],
  });
  assert.equal(stability.stable, false);
  assert.ok(stability.marginMM < -25, `expected marginMM < -25 mm, got ${stability.marginMM}`);

  const dropRes = simulateDropSettle({
    part: {
      kind: 'brep',
      id: 'cantilever_L',
      brep: lBrep,
      densityGPerCm3: 7.85,
      initialPose: { positionMM: [0, 0, 2], orientationXYZW: [0, 0, 0, 1] },
    },
    datumPlane: { originMM: [0, 0, 0], normal: [0, 0, 1] },
    maxSteps: 900,
  });
  const expectedTipDeg = (Math.atan2(20, 80) * 180) / Math.PI; // 14.036 deg: foot (20,0) & overhang (100,20) rest on datum
  assert.equal(dropRes.converged, true);
  assert.equal(dropRes.inContact, true);
  near(dropRes.tiltAngleDeg, expectedTipDeg, 0.5);
  assert.ok(
    dropRes.clearanceToDatumMM >= -0.5,
    `settled B-Rep must not sink below datum plane, got clearance ${dropRes.clearanceToDatumMM.toFixed(3)} mm`,
  );

  // 2. Flat box resting flush on a 30-degree tilted datum plane must report ~0 deg tilt (not 30 deg).
  const q30 = [0, Math.sin((15 * Math.PI) / 180), 0, Math.cos((15 * Math.PI) / 180)];
  const n30 = [0.5, 0, Math.cos((30 * Math.PI) / 180)];
  const rampRes = simulateDropSettle({
    part: {
      kind: 'box',
      id: 'ramp_box',
      massKg: 2,
      halfExtentsMM: [40, 40, 10],
      initialPose: { positionMM: [6, 0, 10.3923], orientationXYZW: q30 },
    },
    datumPlane: { originMM: [0, 0, 0], normal: n30 },
  });
  assert.equal(rampRes.converged, true);
  assert.equal(rampRes.inContact, true);
  assert.ok(
    rampRes.tiltAngleDeg < 0.5,
    `flat box aligned with 30-deg ramp must report ~0 deg tilt, got ${rampRes.tiltAngleDeg.toFixed(3)} deg`,
  );

  // 3. Accumulated Coulomb friction on a 45-deg ramp under vertical gravity [0, 0, -9.81]:
  //    low-friction (mu = 0.2 < tan(45 deg) = 1.0) B-Rep block must slide, while high-friction (mu = 1.5 > 1.0) must settle.
  const slideBlock = makeRectBrep('slide_block', -20, -20, 20, 20, 0, 10);
  const q45 = [0, Math.sin((22.5 * Math.PI) / 180), 0, Math.cos((22.5 * Math.PI) / 180)];
  const n45 = [Math.SQRT1_2, 0, Math.SQRT1_2];
  const lowFrictionRes = simulateDropSettle({
    part: {
      kind: 'brep',
      id: 'low_mu_block',
      brep: slideBlock,
      densityGPerCm3: 2.7,
      initialPose: { positionMM: [1, 0, 1], orientationXYZW: q45 },
    },
    datumPlane: { originMM: [0, 0, 0], normal: n45 },
    gravityMps2: [0, 0, -9.81],
    material: { restitution: 0, staticFriction: 0.2, dynamicFriction: 0.2 },
    linearDamping: 0,
    maxSteps: 180,
  });
  assert.equal(lowFrictionRes.converged, false, 'mu=0.2 B-Rep block on 45-deg ramp must slide instead of sticking');
  assert.ok(
    lowFrictionRes.linearSpeedMps > 0.5,
    `mu=0.2 B-Rep block on 45-deg ramp must accelerate > 0.5 m/s, got ${lowFrictionRes.linearSpeedMps.toFixed(3)} m/s`,
  );

  const highFrictionRes = simulateDropSettle({
    part: {
      kind: 'brep',
      id: 'high_mu_block',
      brep: slideBlock,
      densityGPerCm3: 2.7,
      initialPose: { positionMM: [1, 0, 1], orientationXYZW: q45 },
    },
    datumPlane: { originMM: [0, 0, 0], normal: n45 },
    gravityMps2: [0, 0, -9.81],
    material: { restitution: 0, staticFriction: 1.5, dynamicFriction: 1.2 },
    maxSteps: 300,
  });
  assert.equal(highFrictionRes.converged, true, 'mu=1.5 B-Rep block on 45-deg ramp must settle stably');
  assert.ok(highFrictionRes.tiltAngleDeg < 0.5);
});

test('#5205: checkMotionClearance reports negative mesh penetration & swept inter-step tunneling, and checkAssemblyStability projects ramp lever arm', () => {
  // 1. Two 40 mm B-Rep cubes overlapping by 20 mm along X must report negative penetration depth -20 mm (matching box-box)
  const cubeA = makeRectBrep('cube_a', -20, -20, 20, 20, -20, 40);
  const cubeB = makeRectBrep('cube_b', -20, -20, 20, 20, -20, 40);
  const meshPen = checkMotionClearance({
    parts: [
      { id: 'a', geometry: { kind: 'brep', brep: cubeA } },
      { id: 'b', geometry: { kind: 'brep', brep: cubeB }, initialPose: { positionMM: [20, 0, 0] } },
    ],
    steps: [{ t: 0, poses: {} }],
  });
  assert.equal(meshPen.collides, true);
  assert.ok(
    Math.abs(meshPen.minClearanceMM - (-20)) < 1e-3,
    `expected -20 mm mesh penetration depth, got ${meshPen.minClearanceMM}`,
  );

  // 2. Discrete keyframe tunneling: 20 mm carriage translating from x=-40 (t=0) to x=+40 (t=1) through 10 mm pillar at x=0
  const swept = checkMotionClearance({
    parts: [
      { id: 'carriage', geometry: { kind: 'box', halfExtentsMM: [10, 10, 10] } },
      { id: 'pillar', geometry: { kind: 'box', halfExtentsMM: [5, 10, 10] }, initialPose: { positionMM: [0, 0, 0] } },
    ],
    steps: [
      { t: 0, poses: { carriage: { positionMM: [-40, 0, 0] } } },
      { t: 1, poses: { carriage: { positionMM: [40, 0, 0] } } },
    ],
  });
  assert.equal(swept.collides, true, 'swept inter-step check must catch carriage tunneling through pillar');
  assert.ok(swept.minClearanceMM <= -9.5, `expected deep negative inter-step penetration, got ${swept.minClearanceMM}`);
  assert.ok(swept.firstCollision !== null && swept.firstCollision.t > 0 && swept.firstCollision.t < 1);

  // 3. 60-deg inclined ramp: 10 mm in-plane margin -> 10 * cos(60 deg) = 5.000 mm perpendicular gravity restoring lever arm
  const tiltRad = (60 * Math.PI) / 180;
  const n60 = [Math.sin(tiltRad), 0, Math.cos(tiltRad)];
  const u60 = [Math.cos(tiltRad), 0, -Math.sin(tiltRad)];
  // Support square [-20, 20] x [-20, 20] on the tilted plane; CoM projected 10 mm inside down-slope edge (+20 -> +10 along u60)
  const ptOnPlane = (u, v) => [u * u60[0], v, u * u60[2]];
  const ramp = checkAssemblyStability({
    bodies: [{ id: 'block', massKg: 5, comMM: ptOnPlane(10, 0) }],
    supportPointsMM: [
      ptOnPlane(-20, -20),
      ptOnPlane(20, -20),
      ptOnPlane(20, 20),
      ptOnPlane(-20, 20),
    ],
    supportPlane: { originMM: [0, 0, 0], normal: n60 },
    gravityDirection: [0, 0, -1],
  });
  assert.equal(ramp.stable, true);
  assert.ok(Math.abs(ramp.inPlaneMarginMM - 10) < 1e-6, `expected inPlaneMarginMM=10, got ${ramp.inPlaneMarginMM}`);
  assert.ok(Math.abs(ramp.marginMM - 5) < 1e-6, `expected perpendicular gravity marginMM=5, got ${ramp.marginMM}`);
});

test('adversarial engineering hardening: stability slivers, eccentric swept clearance, far-origin & elastic B-Rep drop-settle', () => {
  // 1. Stability: razor-thin near-collinear sliver (1000 x 1e-7 mm) & tilted collinear line must NOT pass as stable
  const sliver = checkAssemblyStability({
    bodies: [{ id: 'b', massKg: 5, comMM: [500, 0, 50] }],
    supportPointsMM: [[0, 0, 0], [500, 1e-7, 0], [1000, 0, 0]],
  });
  assert.equal(sliver.stable, false, 'degenerate 1000 x 1e-7 mm sliver must not report stable=true');

  // Hollow plate B-Rep CoM parity against closed-form analytical centroid
  const hollowPlate = extrudeProfileWithHoles({
    id: 'hollow_plate',
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [100, 0] },
      { kind: 'line', start: [100, 100] },
      { kind: 'line', start: [0, 100] },
    ],
    holes: [[
      { kind: 'line', start: [60, 20] },
      { kind: 'line', start: [60, 80] },
      { kind: 'line', start: [80, 80] },
      { kind: 'line', start: [80, 20] },
    ]],
    from: 0,
    height: 10,
  });
  // Outer: 10000 mm^2 @ (50, 50); Hole: 1200 mm^2 @ (70, 50) -> net area = 8800 mm^2, CoM_x = (10000*50 - 1200*70)/8800
  const expectedHollowComX = (10000 * 50 - 1200 * 70) / 8800;
  const expectedHollowMassKg = (8800 * 10 * 2.7) / 1e6; // 2.7 g/cm^3 -> kg
  const hollowStab = checkAssemblyStability({
    bodies: [{ id: 'plate', brep: hollowPlate, densityGPerCm3: 2.7 }],
    supportPointsMM: [[0, 0, 0], [100, 0, 0], [100, 100, 0], [0, 100, 0]],
  });
  assert.equal(hollowStab.stable, true);
  near(hollowStab.totalMassKg, expectedHollowMassKg, 1e-6);
  near(hollowStab.centerOfMassMM[0], expectedHollowComX, 1e-5);
  near(hollowStab.centerOfMassMM[1], 50, 1e-5);

  // Non-finite & negative mass/density refusal + overflow NUMERIC_LIMIT guard
  assert.throws(
    () => checkAssemblyStability({
      bodies: [{ id: 'neg', massKg: -1, comMM: [0, 0, 10] }],
      supportPointsMM: [[0, 0, 0], [10, 0, 0], [0, 10, 0]],
    }),
    hasCode('INVALID_CONFIG'),
  );
  assert.throws(
    () => checkAssemblyStability({
      bodies: [{ id: 'huge', massKg: 1e12, comMM: [1e300, 0, 0] }],
      supportPointsMM: [[0, 0, 0], [10, 0, 0], [0, 10, 0]],
    }),
    hasCode('NUMERIC_LIMIT'),
  );

  // 2. Clearance: eccentric 200mm rotating arm (-85..+85 deg) must catch dead-center collision at x=180
  const qNeg85 = quatFromAxisAngle([0, 0, 1], (-85 * Math.PI) / 180);
  const qPos85 = quatFromAxisAngle([0, 0, 1], (85 * Math.PI) / 180);
  const eccentricSweep = checkMotionClearance({
    parts: [
      { id: 'arm', geometry: { kind: 'box', halfExtentsMM: [100, 2, 2], localOffsetMM: [100, 0, 0] } },
      { id: 'stop', geometry: { kind: 'box', halfExtentsMM: [10, 10, 10] }, initialPose: { positionMM: [180, 0, 0] } },
      { id: 'near', geometry: { kind: 'sphere', radiusMM: 1 }, initialPose: { positionMM: [0, 0, 20] } },
    ],
    steps: [
      { t: 0, poses: { arm: { positionMM: [0, 0, 0], orientationXYZW: qNeg85 } } },
      { t: 1, poses: { arm: { positionMM: [0, 0, 0], orientationXYZW: qPos85 } } },
    ],
  });
  assert.equal(eccentricSweep.collides, true, 'eccentric rotating arm must not be falsely pruned by swept AABB');
  assert.deepEqual(eccentricSweep.minClearancePair, ['arm', 'stop']);
  assert.ok(eccentricSweep.minClearanceMM < -10, `expected deep penetration < -10mm, got ${eccentricSweep.minClearanceMM}`);
  near(eccentricSweep.minClearanceTime, 0.5, 0.02);

  // High-speed thin-wall tunneling: 2mm pin moving 500mm across off-center 2mm wall at x=3.5mm
  const fastWallSweep = checkMotionClearance({
    parts: [
      { id: 'pin', geometry: { kind: 'box', halfExtentsMM: [1, 5, 5] } },
      { id: 'wall', geometry: { kind: 'box', halfExtentsMM: [1, 50, 50] }, initialPose: { positionMM: [3.5, 0, 0] } },
    ],
    steps: [
      { t: 0, poses: { pin: { positionMM: [-250, 0, 0] } } },
      { t: 1, poses: { pin: { positionMM: [250, 0, 0] } } },
    ],
  });
  assert.equal(fastWallSweep.collides, true, 'fast thin pin must not tunnel through off-center thin wall');
  near(fastWallSweep.minClearanceMM, -2.0, 0.05);
  near(fastWallSweep.minClearanceTime, (3.5 + 250) / 500, 0.01);

  // Exact analytical grazing clearance for rotating arm sweeping past off-midpoint sphere (+7 deg)
  const ang7 = (7 * Math.PI) / 180;
  const grazing = checkMotionClearance({
    parts: [
      { id: 'arm', geometry: { kind: 'box', halfExtentsMM: [50, 5, 5], localOffsetMM: [50, 0, 0] } },
      { id: 'pin', geometry: { kind: 'sphere', radiusMM: 5 }, initialPose: { positionMM: [110 * Math.cos(ang7), 110 * Math.sin(ang7), 0] } },
    ],
    steps: [
      { t: 0, poses: { arm: { positionMM: [0, 0, 0], orientationXYZW: quatFromAxisAngle([0, 0, 1], (-40 * Math.PI) / 180) } } },
      { t: 1, poses: { arm: { positionMM: [0, 0, 0], orientationXYZW: quatFromAxisAngle([0, 0, 1], (40 * Math.PI) / 180) } } },
    ],
  });
  const expectedGrazingGap = 110 - Math.hypot(100, 5) - 5;
  assert.equal(grazing.collides, false);
  near(grazing.minClearanceMM, expectedGrazingGap, 1e-4);
  assert.ok(grazing.minClearanceTime > 0.5 && grazing.minClearanceTime < 0.7, `expected mid-step minClearanceTime, got ${grazing.minClearanceTime}`);

  // Identical coincident boxes & non-finite pose refusal
  const coincident = checkMotionClearance({
    parts: [
      { id: 'a', geometry: { kind: 'box', halfExtentsMM: [10, 10, 10] } },
      { id: 'b', geometry: { kind: 'box', halfExtentsMM: [10, 10, 10] } },
    ],
    steps: [{ t: 0, poses: {} }],
  });
  assert.equal(coincident.collides, true);
  near(coincident.minClearanceMM, -20, 1e-6);
  assert.throws(
    () => checkMotionClearance({
      parts: [
        { id: 'a', geometry: { kind: 'sphere', radiusMM: 5 } },
        { id: 'b', geometry: { kind: 'sphere', radiusMM: 5 } },
      ],
      steps: [{ t: 0, poses: { a: { positionMM: [Number.NaN, 0, 0] } } }],
    }),
    hasCode('INVALID_CONFIG'),
  );

  // 3. Drop-settle: far-origin CAD coordinates [100_000, 0, 80] mm must settle onto datum plane cleanly
  const farSettle = simulateDropSettle({
    part: { kind: 'box', massKg: 1.0, halfExtentsMM: [20, 20, 20], initialPose: { positionMM: [100_000, -75_000, 80] } },
    datumPlane: { originMM: [0, 0, 0], normal: [0, 0, 1] },
  });
  assert.equal(farSettle.converged, true, 'part at far world coordinates must settle onto infinite datum plane');
  near(farSettle.clearanceToDatumMM, 0, 0.5);
  near(farSettle.finalPose.positionMM[2], 20, 0.5);

  // B-Rep restitution sweep (e=0, 0.5, 1.0): monotonic e^2 rebound height with strict energy non-increase
  const cubeBrep = makeRectBrep('bounce_cube', -20, -20, 20, 20, 0, 40);
  const eDrop = 0.04 * 0.04 * 0.04 * 2700 * 9.81 * 0.1;
  const reboundHeights = [];
  for (const eVal of [0, 0.5, 1.0]) {
    let maxH = 0;
    for (let steps = 20; steps <= 60; steps += 2) {
      const r = simulateDropSettle({
        part: { kind: 'brep', brep: cubeBrep, densityKgPerM3: 2700, initialPose: { positionMM: [0, 0, 100] } },
        datumPlane: { originMM: [0, 0, 0], normal: [0, 0, 1] },
        material: { restitution: eVal, staticFriction: 0.01, dynamicFriction: 0 },
        linearDamping: 0,
        angularDamping: 0,
        maxSteps: steps,
      });
      const hBounceM = (r.finalPose.positionMM[2] - 20) / 1000;
      const eNow = 0.5 * r.massKg * r.linearSpeedMps ** 2 + r.massKg * 9.81 * hBounceM;
      assert.ok(eNow <= eDrop * 1.005, `B-Rep bounce e=${eVal} must not create energy: eNow=${eNow} > eDrop=${eDrop}`);
      if (steps >= 24 && hBounceM * 1000 > maxH) maxH = hBounceM * 1000;
    }
    reboundHeights.push(maxH);
  }
  assert.ok(reboundHeights[0] < 1.0, `e=0 should not bounce, got ${reboundHeights[0]} mm`);
  assert.ok(reboundHeights[1] > 18 && reboundHeights[1] <= 26, `e=0.5 should rebound ~25mm, got ${reboundHeights[1]} mm`);
  assert.ok(reboundHeights[2] > 85 && reboundHeights[2] <= 101, `e=1.0 should rebound ~100mm, got ${reboundHeights[2]} mm`);

  // Null B-Rep & invalid drop-settle parameters must throw PhysicsError('INVALID_CONFIG')
  assert.throws(
    () => simulateDropSettle({ part: { kind: 'brep', brep: null, densityGPerCm3: 2.7 } }),
    hasCode('INVALID_CONFIG'),
  );
  assert.throws(
    () => simulateDropSettle({
      part: { kind: 'box', massKg: 1, halfExtentsMM: [10, 10, 10], initialPose: { positionMM: [0, 0, 50] } },
      material: { restitution: 1.5 },
    }),
    hasCode('INVALID_CONFIG'),
  );
});
