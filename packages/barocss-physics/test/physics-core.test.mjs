import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhysicsWorld, PhysicsError } from '../src/index.ts';
import { admitCadSurfaceProxy, cadProxyPose } from '../src/cad-proxy.ts';
import {
  createPhysicsRecorder,
  deserializePhysicsRecording,
  restorePhysicsRecording,
  serializePhysicsRecording,
} from '../src/replay.ts';
import { sweepBox } from '../src/ccd-slab.ts';
import { PbfSolver } from '../src/fluid/pbf.ts';
import { gradientScale, initialRestDensity } from '../src/fluid/kernel.ts';
import { inflatedBoxBounds } from '../src/fluid/static-box.ts';
import { fluidDiagnostics } from '../src/fluid/diagnostics.ts';
import { NeighborGrid } from '../src/fluid/neighbors.ts';
import { ClothSolver } from '../src/cloth/solver.ts';
import { createSheet } from '../src/cloth/topology.ts';
import { clothDiagnostics, withinClothBounds } from '../src/cloth/metrics.ts';
import { CLOTH_PROFILE } from '../src/cloth/profile.ts';

const DT = 1 / 120;
const WORLD_OPTIONS = { profile: 'rigid-discrete-v1', fixedStepSeconds: DT, broadPhase: 'direct' };

const near = (actual, expected, tol = 1e-12) =>
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= tol, `${actual} vs ${expected} (tol ${tol})`);

const hasCode = code => err => err instanceof PhysicsError && err.code === code;

function makeBallModel(gravityMps2 = [0, -9.81, 0]) {
  return {
    format: 'barocss-physics-model',
    version: 1,
    revision: 'unitBall1',
    frame: { id: 'world', basis: 'right-handed-xyz', rotation: 'local-to-world-xyzw' },
    units: { length: 'm', mass: 'kg', time: 's', angle: 'rad' },
    gravityMps2,
    bodies: [
      {
        id: 'part:ball',
        kind: 'dynamic',
        massKg: 2,
        inertia: { kind: 'primitive-com', about: 'com', frame: 'body-local' },
        initial: {
          positionM: [0, 2, 0],
          orientationXYZW: [0, 0, 0, 1],
          velocityMps: [1, 0, 0],
          angularVelocityRadps: [0, 0, 0],
        },
      },
    ],
    colliders: [
      {
        id: 'collider:ball',
        bodyId: 'part:ball',
        geometry: { kind: 'sphere', radiusM: 0.1 },
        local: { positionM: [0, 0, 0], orientationXYZW: [0, 0, 0, 1] },
        material: { restitution: 0, friction: { static: 0, dynamic: 0 } },
        sensor: false,
        ccd: false,
        filter: { categoryBits: 1, maskBits: 65535 },
      },
    ],
    joints: [],
    cloths: [],
    fluids: [],
    sourceBindings: [],
  };
}

test('free-flight stepping matches discrete semi-implicit Euler kinematics and handles disposal', () => {
  const world = createPhysicsWorld(makeBallModel(), WORLD_OPTIONS);
  try {
    const steps = 12;
    for (let i = 0; i < steps; i++) world.step();
    const state = world.getState();
    assert.equal(state.stepIndex, steps);
    near(state.timeSeconds, steps * DT);
    near(state.bodies[0].positionM[0], steps * DT);
    // Semi-implicit Euler: v_k = k * g * dt, y_n = y0 + dt^2 * g * n*(n+1)/2
    const expectedY = 2 + DT * DT * -9.81 * (steps * (steps + 1)) / 2;
    near(state.bodies[0].positionM[1], expectedY, 1e-12);
    near(state.bodies[0].velocityMps[1], steps * DT * -9.81, 1e-12);

    // Invalid query refuses cleanly without corrupting world state
    assert.throws(
      () => world.query({ kind: 'overlap-sphere', centerM: [NaN, 0, 0], radiusM: 0.05, includeSensors: false }),
      hasCode('INVALID_QUERY'),
    );
    assert.deepEqual(world.getState(), state);
  } finally {
    world.dispose();
  }
  assert.throws(() => world.step(), hasCode('DISPOSED'));
});

test('CAD surface proxy admission maps mm bounds to meters, computes rigid pose, and rejects stale sources', () => {
  const cadSource = `@model proxy_plate {
  version: 0;
  length-unit: mm;
  @surface #top_face {
    type: nurbs;
    degree-u: 1;
    degree-v: 1;
    knots-u: [0,0,1,1];
    knots-v: [0,0,1,1];
    control-points: [[[20,-30,40],[20,-30,100]],[[120,10,40],[120,10,100]]];
    weights: [[1,1],[1,1]];
  }
}`;
  const proxy = admitCadSurfaceProxy(cadSource, {
    sourceVersion: 0,
    sourceRevision: 'rev1',
    modelId: 'proxy_plate',
    surfaceId: 'top_face',
    kind: 'dynamic',
    proxy: 'box',
    massKg: 1.5,
    initialOffsetM: [0.1, 0, 0],
  });

  near(proxy.sourceCenterMM[0], 70, 1e-6);
  near(proxy.sourceCenterMM[1], -10, 1e-6);
  near(proxy.sourceCenterMM[2], 70, 1e-6);
  near(proxy.collider.geometry.halfExtentsM[0], 0.05, 1e-9);
  near(proxy.collider.geometry.halfExtentsM[1], 0.02, 1e-9);
  near(proxy.collider.geometry.halfExtentsM[2], 0.03, 1e-9);

  const pose = cadProxyPose(
    proxy,
    {
      id: proxy.bodyId,
      positionM: [...proxy.body.initial.positionM],
      orientationXYZW: [0, 0, Math.SQRT1_2, Math.SQRT1_2],
    },
    cadSource,
    'rev1',
  );
  near(pose.translation[0], 160, 1e-6);
  near(pose.translation[1], -80, 1e-6);
  near(pose.translation[2], 0, 1e-6);

  assert.throws(
    () => cadProxyPose(proxy, { id: proxy.bodyId, positionM: [...proxy.body.initial.positionM], orientationXYZW: [0, 0, 0, 1] }, cadSource, 'rev2'),
    hasCode('STALE_SOURCE'),
  );
});

test('recorder serialization and restore reconstruct bit-identical world state', () => {
  const model = makeBallModel();
  const world = createPhysicsWorld(model, WORLD_OPTIONS);
  let bytes;
  let expectedState;
  let providerDigest;
  try {
    const recorder = createPhysicsRecorder(world);
    try {
      recorder.step([{ kind: 'impulse', bodyId: 'part:ball', impulseNs: [0.5, 0, 0] }]);
      recorder.step([]);
      recorder.step([]);
      expectedState = recorder.getState();
      providerDigest = expectedState.identity.providerDigest;
      const recording = recorder.saveRecording();
      bytes = serializePhysicsRecording(recording);
      assert.ok(bytes instanceof Uint8Array && bytes.byteLength > 0);
    } finally {
      recorder.dispose();
    }
  } finally {
    world.dispose();
  }

  const decoded = deserializePhysicsRecording(bytes);
  const restored = restorePhysicsRecording(decoded, { model, options: WORLD_OPTIONS, providerDigest });
  try {
    assert.deepEqual(restored.world.getState(), expectedState);
  } finally {
    restored.recorder.dispose();
    restored.world.dispose();
  }
});

test('#5194: sweepBox detects flush boundary inward contact without tunneling while allowing slide and pull-away', () => {
  const half = [0.5, 0.5, 0.5];

  // Flush on +X face moving inward through wall -> immediate fraction = 0, normal [+1, 0, 0]
  const hitPosX = sweepBox([0.5, 0, 0], [-5.0, 0, 0], half);
  assert.ok(hitPosX !== null, 'flush +X inward sweep must not return null');
  assert.equal(hitPosX.fraction, 0);
  assert.deepEqual(hitPosX.normalLocal, [1, 0, 0]);

  // Flush on -X face moving inward -> immediate fraction = 0, normal [-1, 0, 0]
  const hitNegX = sweepBox([-0.5, 0, 0], [5.0, 0, 0], half);
  assert.ok(hitNegX !== null, 'flush -X inward sweep must not return null');
  assert.equal(hitNegX.fraction, 0);
  assert.deepEqual(hitNegX.normalLocal, [-1, 0, 0]);

  // Sliding parallel along flush +X face -> null (free to slide)
  assert.equal(sweepBox([0.5, 0, 0], [0.5, 2.0, 0], half), null);

  // Pulling outward away from flush +X face -> null
  assert.equal(sweepBox([0.5, 0, 0], [2.0, 0, 0], half), null);

  // Corner flush moving inward on X but strictly outward on Y -> leaves box immediately -> null
  assert.equal(sweepBox([0.5, 0.5, 0], [-1.0, 1.5, 0], half), null);

  // Strictly interior start -> null (handled by discrete penetration solver)
  assert.equal(sweepBox([0, 0, 0], [1, 0, 0], half), null);

  // Non-finite guard -> null
  assert.equal(sweepBox([Number.NaN, 0, 0], [1, 0, 0], half), null);
});

test('#5195: PBF Spiky gradient separates coincident pairs, swept static-box avoids lateral teleport, dynamic counts & NaN guard work', () => {
  // 1. Spiky gradient is non-vanishing as r -> 0 (grad W magnitude = 3/h)
  const rSmall = 1e-6;
  const gradMag = Math.abs(gradientScale(rSmall * rSmall) * rSmall);
  assert.ok(gradMag > 30, `expected non-vanishing Spiky gradient magnitude > 30, got ${gradMag}`);

  // 2. 128 coincident pairs (256 particles) separate cleanly over 20 steps
  const pairPos = new Float64Array(256 * 3);
  for (let p = 0; p < 128; p++) {
    const x = 0.1 + (p % 8) * 0.06;
    const y = 0.3 + Math.floor(p / 32) * 0.06;
    const z = 0.1 + (Math.floor(p / 8) % 4) * 0.06;
    pairPos.set([x, y, z], (p * 2) * 3);
    pairPos.set([x, y, z], (p * 2 + 1) * 3);
  }
  const pairVel = new Float64Array(256 * 3);
  const pairRho0 = initialRestDensity(pairPos) * 0.5;
  const pairSolver = new PbfSolver(pairRho0, 0, null);
  for (let s = 0; s < 20; s++) pairSolver.step(pairPos, pairVel);
  let maxSep = 0;
  for (let p = 0; p < 128; p++) {
    const i0 = (p * 2) * 3;
    const i1 = (p * 2 + 1) * 3;
    const sep = Math.hypot(
      pairPos[i0] - pairPos[i1],
      pairPos[i0 + 1] - pairPos[i1 + 1],
      pairPos[i0 + 2] - pairPos[i1 + 2],
    );
    if (sep > maxSep) maxSep = sep;
  }
  assert.ok(maxSep > 0.005, `coincident PBF pairs must separate (>5 mm), got ${(maxSep * 1000).toFixed(3)} mm`);

  // 3. Pure vertical drop onto static box must NOT produce +11.10 m/s sideways teleport
  const dropPos = new Float64Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    dropPos[i * 3] = 0.05 + (i % 12) * 0.05;
    dropPos[i * 3 + 1] = 0.8 + Math.floor(i / 48) * 0.05;
    dropPos[i * 3 + 2] = 0.05 + (Math.floor(i / 12) % 4) * 0.05;
  }
  const rho0 = initialRestDensity(dropPos);
  dropPos[0] = 0.37; dropPos[1] = 0.363; dropPos[2] = 0.25;
  const dropVel = new Float64Array(256 * 3);
  dropVel[1] = -14.0;
  const box = inflatedBoxBounds([0.35, 0.25, 0.25], [0.1, 0.1, 0.1]);
  new PbfSolver(rho0, 0, box).step(dropPos, dropVel);
  assert.ok(
    Math.abs(dropVel[0]) < 1e-6,
    `pure vertical drop onto static box must not teleport laterally, got vx=${dropVel[0]}`,
  );
  near(dropPos[1], box.high[1], 1e-9);

  // 4. Dynamic particle counts: 300 particles all integrate (no frozen tail at index 299) and 64 particles diagnose accurately
  const pos300 = new Float64Array(300 * 3);
  for (let i = 0; i < 300; i++) {
    pos300[i * 3] = 0.05 + (i % 12) * 0.05;
    pos300[i * 3 + 1] = 0.5 + Math.floor(i / 60) * 0.05;
    pos300[i * 3 + 2] = 0.05 + (Math.floor(i / 12) % 5) * 0.05;
  }
  const y299Before = pos300[299 * 3 + 1];
  const vel300 = new Float64Array(300 * 3);
  new PbfSolver(initialRestDensity(pos300), 0.15, null).step(pos300, vel300);
  assert.ok(pos300[299 * 3 + 1] < y299Before, 'particle 299 (>256) must integrate under gravity');

  const pos64 = pos300.slice(0, 64 * 3);
  const diag64 = fluidDiagnostics(pos64, initialRestDensity(pos64), 0);
  assert.ok(Number.isFinite(diag64.p95Compression) && diag64.p95Compression < 0.5);

  // 5. NeighborGrid rejects NaN coordinates instead of bypassing cell < 0
  const nanPos = new Float64Array([Number.NaN, 0.2, 0.2]);
  assert.throws(() => new NeighborGrid().rebuild(nanPos), /non-finite|outside/i);
});

test('#5195: ClothSolver handles 324-vertex sheets, syncs separate buffers, prevents sphere face-tunneling, and rejects accordion collapse', () => {
  // 1. 18x18 (324-vertex) sheet must not throw RangeError on hardcoded 289*3 buffer
  const size = 18;
  const pos324 = new Float64Array(size * size * 3);
  const triangles = [];
  const constraints = [];
  const spacing = 1 / (size - 1);
  for (let z = 0; z < size; z++) for (let x = 0; x < size; x++) {
    pos324.set([-0.5 + x * spacing, 0.55, -0.5 + z * spacing], 3 * (z * size + x));
    if (x < size - 1 && z < size - 1) {
      const a = z * size + x;
      triangles.push(a, a + size, a + 1, a + 1, a + size, a + size + 1);
    }
  }
  const invMass = new Float64Array(size * size).fill(1 / 0.001);
  invMass[0] = 0;
  invMass[size - 1] = 0;
  for (let z = 0; z < size; z++) for (let x = 0; x < size; x++) {
    const a = z * size + x;
    if (x + 1 < size) constraints.push({ a, b: a + 1, rest: spacing, kind: 'stretch', lambda: 0 });
    if (z + 1 < size) constraints.push({ a, b: a + size, rest: spacing, kind: 'stretch', lambda: 0 });
  }
  const sheet324 = {
    positions: pos324,
    restPositions: pos324.slice(),
    inverseMasses: invMass,
    pins: [0, size - 1],
    triangles: Uint16Array.from(triangles),
    constraints,
    totalMassKg: size * size * 0.001,
  };
  const vel324 = new Float64Array(pos324.length);
  const solver = new ClothSolver();
  assert.doesNotThrow(() => solver.step(sheet324, sheet324.positions, vel324));

  // 2. Distinct positions buffer stays synchronized with sheet.positions and matches in-place trajectory
  const sheetInPlace = createSheet();
  const velInPlace = new Float64Array(sheetInPlace.positions.length);
  const sheetSep = createSheet();
  const sepPos = sheetSep.positions.slice();
  const velSep = new Float64Array(sepPos.length);
  const s1 = new ClothSolver();
  const s2 = new ClothSolver();
  for (let step = 0; step < 20; step++) {
    s1.step(sheetInPlace, sheetInPlace.positions, velInPlace);
    s2.step(sheetSep, sepPos, velSep);
  }
  near(sepPos[100 * 3 + 1], sheetInPlace.positions[100 * 3 + 1], 1e-12);
  near(sheetSep.positions[100 * 3 + 1], sepPos[100 * 3 + 1], 1e-12);

  // 3. 160-step live drape keeps both vertex and triangle-face sphere penetration <= 1e-4 m (0.1 mm, down from 3.384 mm)
  const drapeSheet = createSheet();
  const drapeVel = new Float64Array(drapeSheet.positions.length);
  const drapeSolver = new ClothSolver();
  for (let step = 0; step < 160; step++) {
    drapeSolver.step(drapeSheet, drapeSheet.positions, drapeVel);
  }
  const drapeDiag = clothDiagnostics(drapeSheet);
  assert.ok(
    drapeDiag.maxVertexPenetrationM <= 1e-6,
    `expected vertex pen <= 1e-6 m, got ${drapeDiag.maxVertexPenetrationM}`,
  );
  assert.ok(
    drapeDiag.maxTrianglePenetrationM <= 1e-4,
    `expected triangle face pen <= 1e-4 m, got ${drapeDiag.maxTrianglePenetrationM}`,
  );
  assert.equal(withinClothBounds(drapeSheet.positions, drapeVel, drapeDiag), true);

  // 4. 100% zero-area accordion-folded sheet is rejected by withinClothBounds
  const foldedSheet = createSheet();
  const n = CLOTH_PROFILE.size;
  const sp = CLOTH_PROFILE.sideM / (n - 1);
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      // Collapse all rows onto the same X-Y line (z=0), preserving stretch X edges while crushing all triangle areas to 0
      foldedSheet.positions.set([-0.5 + x * sp, CLOTH_PROFILE.heightM, -0.5], 3 * (z * n + x));
    }
  }
  const foldedDiag = clothDiagnostics(foldedSheet);
  assert.equal(foldedDiag.minTriangleAreaRatio, 0);
  assert.equal(
    withinClothBounds(foldedSheet.positions, new Float64Array(foldedSheet.positions.length), foldedDiag),
    false,
    'zero-area accordion-folded sheet must fail withinClothBounds',
  );
});
