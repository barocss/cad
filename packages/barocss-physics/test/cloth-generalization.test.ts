import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLOTH_LIMITS,
  PhysicsError,
  compileClothColliders,
  createGeneralClothSimulation,
  createPinnedSheetSphereInput,
  createRectClothMesh,
  measureClothColliderDiagnostic,
  projectClothCollider,
  recordGeneralClothReplay,
  simulateGeneralCloth,
  verifyGeneralClothReplay,
  type ClothColliderInput,
  type GeneralClothInput,
} from '../src/index.ts';
import {
  recordGeneralClothReplay as recordFromReplaySubpath,
  verifyGeneralClothReplay as verifyFromReplaySubpath,
} from '../src/replay.ts';
import { ClothSolver } from '../src/cloth/solver.ts';
import { createSheet } from '../src/cloth/topology.ts';
import { clothDiagnostics } from '../src/cloth/metrics.ts';

function makeClosedBoxMesh(
  cx: number, cy: number, cz: number,
  hx: number, hy: number, hz: number,
): { positionsM: Float64Array; indices: Uint32Array } {
  const x0 = cx - hx, x1 = cx + hx;
  const y0 = cy - hy, y1 = cy + hy;
  const z0 = cz - hz, z1 = cz + hz;
  const positionsM = new Float64Array([
    x0, y0, z0, // 0
    x1, y0, z0, // 1
    x1, y1, z0, // 2
    x0, y1, z0, // 3
    x0, y0, z1, // 4
    x1, y0, z1, // 5
    x1, y1, z1, // 6
    x0, y1, z1, // 7
  ]);
  // Outward CCW winding
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, // -Z
    4, 5, 6, 4, 6, 7, // +Z
    0, 1, 5, 0, 5, 4, // -Y
    3, 7, 6, 3, 6, 2, // +Y
    0, 4, 7, 0, 7, 3, // -X
    1, 2, 6, 1, 6, 5, // +X
  ]);
  return { positionsM, indices };
}

function analyticObbSignedDistance(
  px: number, py: number, pz: number,
  cx: number, cy: number, cz: number,
  hx: number, hy: number, hz: number,
  angleYRad: number,
): number {
  // Inverse rotation around Y by -angleYRad
  const c = Math.cos(angleYRad), s = Math.sin(angleYRad);
  const rx = px - cx, ry = py - cy, rz = pz - cz;
  const lx = c * rx - s * rz;
  const ly = ry;
  const lz = s * rx + c * rz;
  const dx = Math.abs(lx) - hx;
  const dy = Math.abs(ly) - hy;
  const dz = Math.abs(lz) - hz;
  const outDist = Math.hypot(Math.max(dx, 0), Math.max(dy, 0), Math.max(dz, 0));
  const inDist = Math.min(Math.max(dx, dy, dz), 0);
  return outDist + inDist;
}

function analyticCapsuleSignedDistance(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  radius: number,
): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const abLenSq = abx * abx + aby * aby + abz * abz;
  const t = abLenSq > 0
    ? Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / abLenSq))
    : 0;
  return Math.hypot(px - (ax + t * abx), py - (ay + t * aby), pz - (az + t * abz)) - radius;
}

function assertInvalidClothConfig(fn: () => unknown, pattern?: RegExp): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof PhysicsError, `Expected PhysicsError, got ${String(err)}`);
    assert.equal(err.code, 'INVALID_CONFIG');
    assert.equal(err.details.domain, 'cloth');
    if (pattern) assert.match(err.message, pattern);
    return true;
  });
}

test('pinned-sheet-sphere-v1 regression fixture matches legacy ClothSolver bit-identically over 160 steps', () => {
  const steps = 160;
  const legacySheet = createSheet();
  const legacyPositions = legacySheet.positions.slice();
  const legacyVelocities = new Float64Array(legacyPositions.length);
  const legacySolver = new ClothSolver();
  for (let i = 0; i < steps; i++) {
    legacySolver.step(legacySheet, legacyPositions, legacyVelocities);
  }
  const legacyDiag = clothDiagnostics(legacySheet);

  const generalState = simulateGeneralCloth(createPinnedSheetSphereInput(), steps);
  assert.equal(generalState.stepIndex, steps);
  assert.equal(generalState.positionsM.length, legacyPositions.length);
  assert.equal(generalState.velocitiesMps.length, legacyVelocities.length);

  for (let i = 0; i < legacyPositions.length; i++) {
    assert.ok(
      Object.is(generalState.positionsM[i], legacyPositions[i]),
      `position[${i}] diverged: general=${generalState.positionsM[i]} legacy=${legacyPositions[i]}`,
    );
    assert.ok(
      Object.is(generalState.velocitiesMps[i], legacyVelocities[i]),
      `velocity[${i}] diverged: general=${generalState.velocitiesMps[i]} legacy=${legacyVelocities[i]}`,
    );
  }

  const d = generalState.diagnostics;
  assert.equal(d.vertexCount, 289);
  assert.equal(d.triangleCount, 512);
  assert.equal(d.constraintCount, 1566);
  assert.ok(Math.abs(d.totalMassKg - legacyDiag.totalMassKg) < 1e-15);
  assert.ok(Math.abs(d.maxStructuralExtension - legacyDiag.maxStructuralExtension) < 1e-15);
  assert.ok(Math.abs(d.maxStructuralCompression - legacyDiag.maxStructuralCompression) < 1e-15);
  assert.ok(Math.abs(d.maxShearStrain - legacyDiag.maxShearStrain) < 1e-15);
  assert.ok(Math.abs(d.minTriangleAreaRatio - legacyDiag.minTriangleAreaRatio) < 1e-15);
  assert.equal(d.checkedColliderCount, 1);
  assert.equal(d.uncheckedColliderCount, 0);
  assert.deepEqual(d.uncheckedColliderIds, []);
  assert.ok(d.maxVertexPenetrationM !== null && d.maxVertexPenetrationM <= 1e-6);
  assert.ok(d.maxTrianglePenetrationM !== null && d.maxTrianglePenetrationM <= 1e-4);
  assert.equal(d.maxFixedPinDriftM, 0);
});

test('general sheet mesh with custom material & 4 pins (hard + partial) drapes over rotated box + capsule colliders', () => {
  const rect = createRectClothMesh({
    nx: 13,
    nz: 9,
    widthM: 0.9,
    depthM: 0.6,
    originM: [0, 0.44, 0],
  });
  const [c0, c1, c2, c3] = rect.cornerIndices;
  const yawRad = (25 * Math.PI) / 180;
  const obbQuat = [0, Math.sin(yawRad / 2), 0, Math.cos(yawRad / 2)] as const;
  const clearanceM = 0.002;

  const colliders: ClothColliderInput[] = [
    {
      id: 'pedestal-box',
      kind: 'box',
      centerM: [-0.14, 0.285, -0.04],
      halfExtentsM: [0.16, 0.12, 0.15],
      orientationXYZW: obbQuat,
      clearanceM,
    },
    {
      id: 'support-capsule',
      kind: 'capsule',
      startM: [0.15, 0.335, -0.22],
      endM: [0.15, 0.335, 0.22],
      radiusM: 0.08,
      clearanceM,
    },
  ];

  const baseInput = (partialWeight: number): GeneralClothInput => ({
    id: 'drape-box-capsule',
    mesh: {
      restPositionsM: rect.restPositionsM,
      triangles: rect.triangles,
      constraints: rect.constraints,
    },
    material: {
      arealDensityKgM2: 0.35,
      stretchComplianceMPerN: 0.0005,
      shearComplianceMPerN: 0.002,
      bendComplianceMPerN: 0.08,
      velocityDecayPerSecond: 1.8,
      frictionCoefficient: 0.15,
    },
    pins: [
      { vertexIndex: c0, weight: 1 },
      { vertexIndex: c1, weight: 1 },
      { vertexIndex: c2, weight: partialWeight },
      { vertexIndex: c3, weight: partialWeight },
    ],
    colliders,
    simulation: {
      fixedStepSeconds: 1 / 120,
      substeps: 8,
      iterations: 3,
      gravityMps2: [0, -9.81, 0],
      settleMaxSpeedMps: 0.15,
      settleRmsSpeedMps: 0.05,
    },
  });

  const hardPinned = simulateGeneralCloth(baseInput(1.0), 180);
  const softPinned = simulateGeneralCloth(baseInput(0.5), 180);
  const halfFree = simulateGeneralCloth(baseInput(0.0), 180);

  // Hard fixed pins have 0 drift; partial-weight pins deflect strictly between fixed (0) and free
  assert.equal(hardPinned.diagnostics.maxFixedPinDriftM, 0);
  assert.equal(hardPinned.diagnostics.maxPinDriftM, 0);
  assert.equal(softPinned.diagnostics.maxFixedPinDriftM, 0);

  const driftOf = (positions: Float64Array, v: number): number =>
    Math.hypot(
      positions[3 * v] - rect.restPositionsM[3 * v],
      positions[3 * v + 1] - rect.restPositionsM[3 * v + 1],
      positions[3 * v + 2] - rect.restPositionsM[3 * v + 2],
    );
  const softDriftC2 = driftOf(softPinned.positionsM, c2);
  const freeDriftC2 = driftOf(halfFree.positionsM, c2);
  assert.ok(
    softDriftC2 > 1e-4 && softDriftC2 < freeDriftC2,
    `expected partial pin drift (${softDriftC2}) strictly between 0 and free (${freeDriftC2})`,
  );

  // Verify cloth actually contacts BOTH colliders and matches independent analytical signed distance!
  const boxDiag = softPinned.diagnostics.colliders.find(c => c.id === 'pedestal-box')!;
  const capDiag = softPinned.diagnostics.colliders.find(c => c.id === 'support-capsule')!;
  assert.equal(boxDiag.checked, true);
  assert.equal(capDiag.checked, true);
  assert.ok((boxDiag.contactingVertexCount ?? 0) >= 4, `expected box contact, got ${boxDiag.contactingVertexCount}`);
  assert.ok((capDiag.contactingVertexCount ?? 0) >= 4, `expected capsule contact, got ${capDiag.contactingVertexCount}`);

  let analyticMaxBoxPen = 0;
  let analyticMaxCapPen = 0;
  for (let i = 0; i < softPinned.diagnostics.vertexCount; i++) {
    const px = softPinned.positionsM[3 * i];
    const py = softPinned.positionsM[3 * i + 1];
    const pz = softPinned.positionsM[3 * i + 2];
    const boxPen = clearanceM - analyticObbSignedDistance(px, py, pz, -0.14, 0.285, -0.04, 0.16, 0.12, 0.15, yawRad);
    const capPen = clearanceM - analyticCapsuleSignedDistance(px, py, pz, 0.15, 0.335, -0.22, 0.15, 0.335, 0.22, 0.08);
    if (boxPen > analyticMaxBoxPen) analyticMaxBoxPen = boxPen;
    if (capPen > analyticMaxCapPen) analyticMaxCapPen = capPen;
  }
  assert.ok(Math.abs(analyticMaxBoxPen - (boxDiag.maxVertexPenetrationM ?? 0)) < 1e-9);
  assert.ok(Math.abs(analyticMaxCapPen - (capDiag.maxVertexPenetrationM ?? 0)) < 1e-9);
  assert.ok(analyticMaxBoxPen <= 5e-4, `box vertex penetration too high: ${analyticMaxBoxPen}`);
  assert.ok(analyticMaxCapPen <= 5e-4, `capsule vertex penetration too high: ${analyticMaxCapPen}`);

  // Strain & area health + settle state
  assert.ok(softPinned.diagnostics.minTriangleAreaRatio > 0.05);
  assert.ok(softPinned.diagnostics.maxStructuralExtension < 0.15);
  assert.ok(Math.abs(softPinned.diagnostics.totalMassKg - 0.35 * 0.9 * 0.6) < 1e-12);
  assert.equal(softPinned.diagnostics.settled, true, `expected cloth to settle, maxSpeed=${softPinned.diagnostics.maxSpeedMps}, rms=${softPinned.diagnostics.rmsSpeedMps}`);
});

test('closed triangle-mesh box proxy matches analytical box collider drape and plane collider enforces tilted ramp clearance', () => {
  const rect = createRectClothMesh({
    nx: 9,
    nz: 9,
    widthM: 0.4,
    depthM: 0.4,
    originM: [0, 0.26, 0],
  });
  const boxProxy = makeClosedBoxMesh(0, 0.1, 0, 0.15, 0.08, 0.15);
  const commonMaterial = {
    arealDensityKgM2: 0.25,
    stretchComplianceMPerN: 0.001,
    bendComplianceMPerN: 0.05,
    velocityDecayPerSecond: 2.0,
    frictionCoefficient: 0.1,
  };

  const analyticalState = simulateGeneralCloth({
    id: 'analytic-box-cloth',
    mesh: { restPositionsM: rect.restPositionsM, triangles: rect.triangles, constraints: rect.constraints },
    material: commonMaterial,
    colliders: [
      { id: 'box', kind: 'box', centerM: [0, 0.1, 0], halfExtentsM: [0.15, 0.08, 0.15], clearanceM: 0.002 },
    ],
  }, 90);

  const meshProxyState = simulateGeneralCloth({
    id: 'mesh-proxy-cloth',
    mesh: { restPositionsM: rect.restPositionsM, triangles: rect.triangles, constraints: rect.constraints },
    material: commonMaterial,
    colliders: [
      { id: 'box-mesh', kind: 'triangle-mesh', positionsM: boxProxy.positionsM, indices: boxProxy.indices, clearanceM: 0.002, closed: true },
    ],
  }, 90);

  // Center vertex (4, 4) -> index 40 rests directly on top face y = 0.1 + 0.08 + 0.002 = 0.182
  const centerIdx = 4 * 9 + 4;
  const yAnalytic = analyticalState.positionsM[3 * centerIdx + 1];
  const yMesh = meshProxyState.positionsM[3 * centerIdx + 1];
  assert.ok(Math.abs(yAnalytic - 0.182) < 5e-4, `analytic center y=${yAnalytic}`);
  assert.ok(Math.abs(yMesh - 0.182) < 5e-4, `mesh proxy center y=${yMesh}`);
  assert.ok(Math.abs(yAnalytic - yMesh) < 5e-4, `proxy vs analytic mismatch: ${Math.abs(yAnalytic - yMesh)}`);
  assert.ok((meshProxyState.diagnostics.maxVertexPenetrationM ?? 1) <= 1e-4);

  // Tilted 30-degree plane collider
  const nx = Math.sin(Math.PI / 6);
  const ny = Math.cos(Math.PI / 6);
  const rampState = simulateGeneralCloth({
    id: 'ramp-cloth',
    mesh: { restPositionsM: rect.restPositionsM, triangles: rect.triangles, constraints: rect.constraints },
    material: commonMaterial,
    colliders: [
      { id: 'ramp', kind: 'plane', originM: [0, 0.05, 0], normal: [nx, ny, 0], clearanceM: 0.003 },
    ],
  }, 100);
  for (let i = 0; i < rampState.diagnostics.vertexCount; i++) {
    const px = rampState.positionsM[3 * i];
    const py = rampState.positionsM[3 * i + 1];
    const signedDist = (px - 0) * nx + (py - 0.05) * ny;
    assert.ok(signedDist >= 0.003 - 1e-9, `vertex ${i} penetrated tilted plane: signedDist=${signedDist}`);
  }
  assert.ok((rampState.diagnostics.maxVertexPenetrationM ?? 1) <= 1e-9);

  // Open single-sheet triangle-mesh proxy (closed: false) acting as a tabletop + incremental step parity
  const openSheetInput: GeneralClothInput = {
    id: 'open-mesh-cloth',
    mesh: { restPositionsM: rect.restPositionsM, triangles: rect.triangles, constraints: rect.constraints },
    material: commonMaterial,
    pins: [{ vertexIndex: rect.cornerIndices[0], weight: 1, targetM: [-0.2, 0.28, -0.2] }],
    colliders: [
      {
        id: 'tabletop-open',
        kind: 'triangle-mesh',
        closed: false,
        clearanceM: 0.004,
        positionsM: [-0.5, 0.18, -0.5, 0.5, 0.18, -0.5, 0.5, 0.18, 0.5, -0.5, 0.18, 0.5],
        indices: [0, 2, 1, 0, 3, 2],
      },
    ],
  };
  const batchSim = createGeneralClothSimulation(openSheetInput);
  const incSim = createGeneralClothSimulation(openSheetInput);
  const batchState = batchSim.step(40);
  for (let s = 0; s < 40; s++) incSim.step(1);
  const incState = incSim.getState();
  for (let i = 0; i < batchState.positionsM.length; i++) {
    assert.ok(Object.is(batchState.positionsM[i], incState.positionsM[i]), `step associativity mismatch at pos[${i}]`);
    assert.ok(Object.is(batchState.velocitiesMps[i], incState.velocitiesMps[i]), `step associativity mismatch at vel[${i}]`);
  }
  // Custom targetM pinned vertex snapped cleanly with 0 drift and cloth rests on open sheet
  assert.equal(batchState.diagnostics.maxFixedPinDriftM, 0);
  assert.ok((batchState.diagnostics.maxVertexPenetrationM ?? 1) <= 1e-4);
});

test('arbitrary non-grid L-shaped triangle mesh with auto-derived constraints and initial velocity simulates cleanly', () => {
  // 2D L-shaped cloth mesh in XZ plane at y = 0.45 (8 vertices, 6 triangles, non-rectangular!)
  const restPositionsM = new Float64Array([
    0.0, 0.45, 0.0, // 0
    0.2, 0.45, 0.0, // 1
    0.4, 0.45, 0.0, // 2
    0.0, 0.45, 0.2, // 3
    0.2, 0.45, 0.2, // 4
    0.4, 0.45, 0.2, // 5
    0.0, 0.45, 0.4, // 6
    0.2, 0.45, 0.4, // 7
  ]);
  const triangles = new Uint32Array([
    0, 3, 1, 1, 3, 4,
    1, 4, 2, 2, 4, 5,
    3, 6, 4, 4, 6, 7,
  ]);
  const initialVelocitiesMps = new Float64Array(restPositionsM.length);
  for (let i = 0; i < 8; i++) initialVelocitiesMps[3 * i] = 0.25;

  const state = simulateGeneralCloth({
    id: 'l-shape-cloth',
    mesh: { restPositionsM, triangles, initialVelocitiesMps },
    material: {
      arealDensityKgM2: 0.3,
      stretchComplianceMPerN: 0.001,
      bendComplianceMPerN: 0.05,
      velocityDecayPerSecond: 1.5,
    },
    pins: [{ vertexIndex: 0, weight: 1 }, { vertexIndex: 2, weight: 1 }],
    colliders: [
      { id: 'floor', kind: 'plane', originM: [0, 0.0, 0], normal: [0, 1, 0], clearanceM: 0.002 },
    ],
  }, 120);

  // 6 triangles -> 13 unique stretch edges + 5 interior shared edges => 18 auto-derived constraints
  assert.equal(state.diagnostics.constraintCount, 18);
  assert.ok(Math.abs(state.diagnostics.totalMassKg - 0.3 * 3 * (0.2 * 0.2)) < 1e-12);
  assert.equal(state.diagnostics.maxFixedPinDriftM, 0);
  assert.ok(state.diagnostics.minTriangleAreaRatio > 0.2);
  assert.ok((state.diagnostics.maxVertexPenetrationM ?? 1) <= 1e-9);
});

test('honest unchecked-collider reporting never claims 0 penetration for disabled or absent colliders', () => {
  const rect = createRectClothMesh({ nx: 5, nz: 5, widthM: 0.3, depthM: 0.3, originM: [0, 0.3, 0] });
  const material = { arealDensityKgM2: 0.2, stretchComplianceMPerN: 0.001, bendComplianceMPerN: 0.1 };

  // Case 1: Mix of enabled + disabled colliders
  const mixed = simulateGeneralCloth({
    id: 'mixed-colliders',
    mesh: { restPositionsM: rect.restPositionsM, triangles: rect.triangles },
    material,
    pins: [{ vertexIndex: 0, weight: 1 }],
    colliders: [
      { id: 'active-floor', kind: 'plane', originM: [0, 0, 0], normal: [0, 1, 0], clearanceM: 0.002, enabled: true },
      { id: 'disabled-sphere', kind: 'sphere', centerM: [0, 0.2, 0], radiusM: 0.2, enabled: false },
    ],
  }, 30);

  assert.equal(mixed.diagnostics.checkedColliderCount, 1);
  assert.equal(mixed.diagnostics.uncheckedColliderCount, 1);
  assert.deepEqual(mixed.diagnostics.uncheckedColliderIds, ['disabled-sphere']);
  const disabledDiag = mixed.diagnostics.colliders.find(c => c.id === 'disabled-sphere')!;
  assert.equal(disabledDiag.checked, false);
  assert.equal(disabledDiag.status, 'unchecked');
  assert.equal(disabledDiag.uncheckedReason, 'collider disabled');
  assert.equal(disabledDiag.maxVertexPenetrationM, null);
  assert.equal(disabledDiag.maxTrianglePenetrationM, null);
  assert.equal(disabledDiag.contactingVertexCount, null);
  assert.equal(typeof mixed.diagnostics.maxVertexPenetrationM, 'number');

  // Case 2: All colliders disabled -> top-level penetration MUST be null (never 0!)
  const allDisabled = simulateGeneralCloth({
    id: 'all-disabled',
    mesh: { restPositionsM: rect.restPositionsM, triangles: rect.triangles },
    material,
    colliders: [
      { id: 'off-box', kind: 'box', centerM: [0, 0.2, 0], halfExtentsM: [0.5, 0.5, 0.5], enabled: false },
    ],
  }, 10);

  assert.equal(allDisabled.diagnostics.checkedColliderCount, 0);
  assert.equal(allDisabled.diagnostics.uncheckedColliderCount, 1);
  assert.deepEqual(allDisabled.diagnostics.uncheckedColliderIds, ['off-box']);
  assert.equal(allDisabled.diagnostics.maxVertexPenetrationM, null);
  assert.equal(allDisabled.diagnostics.maxTrianglePenetrationM, null);

  // Case 3: No colliders at all -> top-level penetration MUST be null (never 0!)
  const noColliders = simulateGeneralCloth({
    id: 'no-colliders',
    mesh: { restPositionsM: rect.restPositionsM, triangles: rect.triangles },
    material,
  }, 10);
  assert.equal(noColliders.diagnostics.checkedColliderCount, 0);
  assert.equal(noColliders.diagnostics.maxVertexPenetrationM, null);
  assert.equal(noColliders.diagnostics.maxTrianglePenetrationM, null);
});

test('general cloth deterministic replay verifies bit-exact parity and detects state/input tampering', () => {
  const rect = createRectClothMesh({ nx: 7, nz: 7, widthM: 0.5, depthM: 0.5, originM: [0, 0.4, 0] });
  const input: GeneralClothInput = {
    id: 'replay-general-cloth',
    mesh: { restPositionsM: rect.restPositionsM, triangles: rect.triangles, constraints: rect.constraints },
    material: {
      arealDensityKgM2: 0.28,
      stretchComplianceMPerN: 0.0008,
      shearComplianceMPerN: 0.0016,
      bendComplianceMPerN: 0.06,
      velocityDecayPerSecond: 1.2,
      frictionCoefficient: 0.1,
    },
    pins: [
      { vertexIndex: rect.cornerIndices[0], weight: 1 },
      { vertexIndex: rect.cornerIndices[1], weight: 0.6 },
    ],
    colliders: [
      { id: 'box-1', kind: 'box', centerM: [0, 0.15, 0], halfExtentsM: [0.14, 0.10, 0.14], clearanceM: 0.002 },
      { id: 'cap-1', kind: 'capsule', startM: [-0.2, 0.18, 0.16], endM: [0.2, 0.18, 0.16], radiusM: 0.04, clearanceM: 0.002 },
    ],
  };

  const rec1 = recordGeneralClothReplay(input, 80);
  const rec2 = recordFromReplaySubpath(input, 80);
  assert.equal(rec1.inputDigest, rec2.inputDigest);
  assert.equal(rec1.stateDigest, rec2.stateDigest);

  // Round-trip through JSON serialization to confirm pure plain-data replay contract
  const parsed = JSON.parse(JSON.stringify(rec1));
  const check = verifyFromReplaySubpath(parsed);
  assert.equal(check.matched, true);
  assert.equal(check.inputDigestMatches, true);
  assert.equal(check.stateDigestMatches, true);
  assert.equal(check.maxPositionDiffM, 0);
  assert.equal(check.maxVelocityDiffMps, 0);
  assert.equal(check.firstMismatchIndex, null);

  // Tamper a single position coordinate -> detected immediately
  const tamperedPos = structuredClone(parsed);
  tamperedPos.finalPositionsM[15] += 1e-9;
  const tamperedCheck = verifyGeneralClothReplay(tamperedPos);
  assert.equal(tamperedCheck.matched, false);
  assert.equal(tamperedCheck.stateDigestMatches, false);
  assert.equal(tamperedCheck.firstMismatchIndex, 15);
  assert.ok(tamperedCheck.maxPositionDiffM > 0);

  // Tamper input -> inputDigest mismatch detected
  const tamperedInput = structuredClone(parsed);
  tamperedInput.input.material.arealDensityKgM2 = 0.5;
  const tamperedInputCheck = verifyGeneralClothReplay(tamperedInput);
  assert.equal(tamperedInputCheck.matched, false);
  assert.equal(tamperedInputCheck.inputDigestMatches, false);

  // Malformed recording -> PhysicsError(INVALID_SNAPSHOT)
  assert.throws(
    () => verifyGeneralClothReplay({ format: 'wrong' } as never),
    (err: unknown) => err instanceof PhysicsError && err.code === 'INVALID_SNAPSHOT',
  );
});

test('fail-closed input guards reject NaN, negative compliance, degenerate triangles, loose vertices, bad pins, and invalid colliders', () => {
  const validTriPos = [0, 1, 0, 1, 1, 0, 0, 1, 1];
  const validTris = [0, 1, 2];
  const validMat = { arealDensityKgM2: 0.2, stretchComplianceMPerN: 0.001, bendComplianceMPerN: 0.1 };

  // Non-finite / non-positive density & negative compliance
  assertInvalidClothConfig(() => createGeneralClothSimulation({
    mesh: { restPositionsM: validTriPos, triangles: validTris },
    material: { ...validMat, arealDensityKgM2: Number.NaN },
  }), /arealDensityKgM2/);
  assertInvalidClothConfig(() => createGeneralClothSimulation({
    mesh: { restPositionsM: validTriPos, triangles: validTris },
    material: { ...validMat, arealDensityKgM2: 0 },
  }), /arealDensityKgM2/);
  assertInvalidClothConfig(() => createGeneralClothSimulation({
    mesh: { restPositionsM: validTriPos, triangles: validTris },
    material: { ...validMat, stretchComplianceMPerN: -1e-4 },
  }), /stretchComplianceMPerN/);
  assertInvalidClothConfig(() => createGeneralClothSimulation({
    mesh: { restPositionsM: validTriPos, triangles: validTris },
    material: { ...validMat, shearComplianceMPerN: Number.POSITIVE_INFINITY },
  }), /shearComplianceMPerN/);
  assertInvalidClothConfig(() => createGeneralClothSimulation({
    mesh: { restPositionsM: validTriPos, triangles: validTris },
    material: { ...validMat, bendComplianceMPerN: -0.01 },
  }), /bendComplianceMPerN/);
  assertInvalidClothConfig(() => createGeneralClothSimulation({
    mesh: { restPositionsM: validTriPos, triangles: validTris },
    material: { ...validMat, velocityDecayPerSecond: null as unknown as number },
  }), /velocityDecayPerSecond/);

  // Degenerate zero-area triangle (collinear points)
  assertInvalidClothConfig(() => createGeneralClothSimulation({
    mesh: { restPositionsM: [0, 0, 0, 1, 0, 0, 2, 0, 0], triangles: [0, 1, 2] },
    material: validMat,
  }), /degenerate/);

  // Repeated vertex index in triangle
  assertInvalidClothConfig(() => createGeneralClothSimulation({
    mesh: { restPositionsM: validTriPos, triangles: [0, 1, 1] },
    material: validMat,
  }), /repeated/);

  // Loose unreferenced vertex
  assertInvalidClothConfig(() => createGeneralClothSimulation({
    mesh: { restPositionsM: [...validTriPos, 5, 5, 5], triangles: validTris },
    material: validMat,
  }), /loose/);

  // NaN coordinate in restPositionsM
  assertInvalidClothConfig(() => createGeneralClothSimulation({
    mesh: { restPositionsM: [0, Number.NaN, 0, 1, 1, 0, 0, 1, 1], triangles: validTris },
    material: validMat,
  }), /non-finite/);

  // Pin index out-of-range, duplicate, weight out of [0, 1], null weight
  assertInvalidClothConfig(() => createGeneralClothSimulation({
    mesh: { restPositionsM: validTriPos, triangles: validTris },
    material: validMat,
    pins: [{ vertexIndex: 99, weight: 1 }],
  }), /out of range/);
  assertInvalidClothConfig(() => createGeneralClothSimulation({
    mesh: { restPositionsM: validTriPos, triangles: validTris },
    material: validMat,
    pins: [{ vertexIndex: 0, weight: 1 }, { vertexIndex: 0, weight: 0.5 }],
  }), /duplicate pin/);
  assertInvalidClothConfig(() => createGeneralClothSimulation({
    mesh: { restPositionsM: validTriPos, triangles: validTris },
    material: validMat,
    pins: [{ vertexIndex: 0, weight: 1.5 }],
  }), /weight/);
  assertInvalidClothConfig(() => createGeneralClothSimulation({
    mesh: { restPositionsM: validTriPos, triangles: validTris },
    material: validMat,
    pins: [{ vertexIndex: 0, weight: null as unknown as number }],
  }), /weight/);

  // Invalid colliders: bad sphere radius, non-unit OBB quat, zero plane normal, degenerate proxy mesh, null clearance, duplicate IDs
  assertInvalidClothConfig(() => createGeneralClothSimulation({
    mesh: { restPositionsM: validTriPos, triangles: validTris },
    material: validMat,
    colliders: [{ id: 's', kind: 'sphere', centerM: [0, 0, 0], radiusM: -0.1 }],
  }), /radiusM/);
  assertInvalidClothConfig(() => createGeneralClothSimulation({
    mesh: { restPositionsM: validTriPos, triangles: validTris },
    material: validMat,
    colliders: [{ id: 'b', kind: 'box', centerM: [0, 0, 0], halfExtentsM: [1, 1, 1], orientationXYZW: [0, 0, 0, 2] }],
  }), /unit quaternion/);
  assertInvalidClothConfig(() => createGeneralClothSimulation({
    mesh: { restPositionsM: validTriPos, triangles: validTris },
    material: validMat,
    colliders: [{ id: 'p', kind: 'plane', originM: [0, 0, 0], normal: [0, 0, 0] }],
  }), /normal/);
  assertInvalidClothConfig(() => createGeneralClothSimulation({
    mesh: { restPositionsM: validTriPos, triangles: validTris },
    material: validMat,
    colliders: [{ id: 'm', kind: 'triangle-mesh', positionsM: [0, 0, 0, 1, 0, 0, 2, 0, 0], indices: [0, 1, 2] }],
  }), /degenerate/);
  assertInvalidClothConfig(() => createGeneralClothSimulation({
    mesh: { restPositionsM: validTriPos, triangles: validTris },
    material: validMat,
    colliders: [{ id: 'c', kind: 'sphere', centerM: [0, 0, 0], radiusM: 1, clearanceM: null as unknown as number }],
  }), /clearanceM/);
  assertInvalidClothConfig(() => createGeneralClothSimulation({
    mesh: { restPositionsM: validTriPos, triangles: validTris },
    material: validMat,
    colliders: [
      { id: 'dup', kind: 'sphere', centerM: [0, 0, 0], radiusM: 1 },
      { id: 'dup', kind: 'plane', originM: [0, 0, 0], normal: [0, 1, 0] },
    ],
  }), /duplicate collider/);

  // Explicit step limit enforcement
  assertInvalidClothConfig(
    () => simulateGeneralCloth({ mesh: { restPositionsM: validTriPos, triangles: validTris }, material: validMat }, CLOTH_LIMITS.maxSteps + 1),
    /steps/,
  );

  // Explicit vertex count limit enforcement
  assertInvalidClothConfig(
    () => createRectClothMesh({ nx: 200, nz: 200, widthM: 1, depthM: 1 }),
    /exceeds limit/,
  );

  // pin.complianceMPerN MUST be validated unconditionally even when weight === 1 or weight === 0
  assertInvalidClothConfig(() => createGeneralClothSimulation({
    mesh: { restPositionsM: validTriPos, triangles: validTris },
    material: validMat,
    pins: [{ vertexIndex: 0, weight: 1, complianceMPerN: Number.NaN }],
  }), /complianceMPerN/);
  assertInvalidClothConfig(() => createGeneralClothSimulation({
    mesh: { restPositionsM: validTriPos, triangles: validTris },
    material: validMat,
    pins: [{ vertexIndex: 0, weight: 1, complianceMPerN: null as unknown as number }],
  }), /complianceMPerN/);
  assertInvalidClothConfig(() => createGeneralClothSimulation({
    mesh: { restPositionsM: validTriPos, triangles: validTris },
    material: validMat,
    pins: [{ vertexIndex: 0, weight: 0, complianceMPerN: -0.01 }],
  }), /complianceMPerN/);
});

test('exact segment-to-triangle capsule detection/projection and zero-velocity hard-pin targetM offset', () => {
  // Blocker #1a: Skewed corner-crossing capsule over triangle (0,0,0),(1,0,0),(0,0,1)
  const triPos = new Float64Array([0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const triIdx = new Uint32Array([0, 1, 2]);
  const invMass = new Float64Array([1, 1, 1]);
  const [skewCapsule] = compileClothColliders([
    { id: 'skew-cap', kind: 'capsule', startM: [0.9, 0.02, -0.5], endM: [0.9, 0.02, 0.5], radiusM: 0.05, clearanceM: 0.002 },
  ]);
  const beforeDiag = measureClothColliderDiagnostic(triPos, triIdx, skewCapsule);
  assert.ok(
    beforeDiag.maxTrianglePenetrationM !== null && Math.abs(beforeDiag.maxTrianglePenetrationM - 0.032) < 1e-12,
    `expected exact 0.032 m penetration, got ${beforeDiag.maxTrianglePenetrationM}`,
  );
  // Project out repeatedly -> penetration driven to ~0
  const pushed = triPos.slice();
  for (let iter = 0; iter < 8; iter++) {
    projectClothCollider(pushed, invMass, triIdx, skewCapsule);
  }
  const afterDiag = measureClothColliderDiagnostic(pushed, triIdx, skewCapsule);
  assert.ok(
    afterDiag.maxTrianglePenetrationM !== null && afterDiag.maxTrianglePenetrationM <= 1e-9,
    `expected pushed penetration <= 1e-9, got ${afterDiag.maxTrianglePenetrationM}`,
  );

  // Blocker #1b: Capsule piercing straight through triangle interior -> exact distance = 0, pen = r + clearance = 0.052 m
  const [pierceCapsule] = compileClothColliders([
    { id: 'pierce-cap', kind: 'capsule', startM: [0.25, -0.5, 0.25], endM: [0.25, 0.5, 0.25], radiusM: 0.05, clearanceM: 0.002 },
  ]);
  const pierceDiag = measureClothColliderDiagnostic(triPos, triIdx, pierceCapsule);
  assert.ok(
    pierceDiag.maxTrianglePenetrationM !== null && Math.abs(pierceDiag.maxTrianglePenetrationM - 0.052) < 1e-12,
    `expected exact 0.052 m piercing penetration, got ${pierceDiag.maxTrianglePenetrationM}`,
  );

  // Blocker #2: Hard fixed pins (weight: 1) with offset targetM maintain strictly 0 velocity & never trip NUMERIC_LIMIT
  const smallMat = { arealDensityKgM2: 0.2, stretchComplianceMPerN: 0.001, bendComplianceMPerN: 0.1 };
  const offsetState = simulateGeneralCloth({
    id: 'offset-hard-pin-small',
    mesh: { restPositionsM: [0, 0.5, 0, 1, 0.5, 0, 0, 0.5, 1], triangles: [0, 1, 2] },
    material: smallMat,
    pins: [{ vertexIndex: 0, weight: 1, targetM: [0.5, 0.5, 0] }],
    simulation: { substeps: 1, iterations: 2 },
  }, 1);
  assert.equal(offsetState.positionsM[0], 0.5);
  assert.equal(offsetState.positionsM[1], 0.5);
  assert.equal(offsetState.positionsM[2], 0);
  assert.equal(offsetState.velocitiesMps[0], 0);
  assert.equal(offsetState.velocitiesMps[1], 0);
  assert.equal(offsetState.velocitiesMps[2], 0);
  assert.equal(offsetState.diagnostics.maxFixedPinDriftM, 0);

  // Large offset targetM ([20, 0.5, 0]) on stationary pinned vertex must NOT throw NUMERIC_LIMIT
  const largeOffsetState = simulateGeneralCloth({
    id: 'offset-hard-pin-large',
    mesh: { restPositionsM: [0, 0.5, 0, 1, 0.5, 0, 0, 0.5, 1], triangles: [0, 1, 2] },
    material: { arealDensityKgM2: 0.2, stretchComplianceMPerN: 1.0, bendComplianceMPerN: 1.0 },
    pins: [{ vertexIndex: 0, weight: 1, targetM: [20.0, 0.5, 0] }],
    simulation: { substeps: 1, iterations: 2 },
  }, 1);
  assert.equal(largeOffsetState.positionsM[0], 20.0);
  assert.equal(largeOffsetState.velocitiesMps[0], 0);
  assert.equal(largeOffsetState.velocitiesMps[1], 0);
  assert.equal(largeOffsetState.velocitiesMps[2], 0);
  assert.equal(largeOffsetState.diagnostics.maxFixedPinDriftM, 0);
});
