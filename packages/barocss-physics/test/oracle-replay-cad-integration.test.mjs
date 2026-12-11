import test from 'node:test';
import assert from 'node:assert/strict';
import { extrudeProfileWithHoles } from '@barocss/cad';
import {
  buildContactStopBvh,
  createPhysicsWorld,
  createUprightCapsuleController,
  createUprightCapsuleQuery,
  evaluateCamMotionLaw,
  minDistanceBetweenBvhs,
  PhysicsError,
  simulateCamFollowerMbd,
  simulateHarmonicOscillatorRk4,
} from '../src/index.ts';
import { admitCadSurfaceProxy, assertCadProxyCurrent, cadProxyPose } from '../src/cad-proxy.ts';
import { checkAssemblyStability, checkMotionClearance, simulateDropSettle } from '../src/engineering.ts';
import {
  createPhysicsRecorder,
  deserializePhysicsRecording,
  restorePhysicsRecording,
  serializePhysicsRecording,
} from '../src/replay.ts';

const DT = 1 / 120;
const BASE_OPTIONS = { profile: 'rigid-discrete-v1', fixedStepSeconds: DT, broadPhase: 'direct' };
const IDENTITY_QUAT = [0, 0, 0, 1];
const DEFAULT_FILTER = { categoryBits: 1, maskBits: 65535 };

function near(actual, expected, tol = 1e-9, label = '') {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= tol,
    `${label ? `${label}: ` : ''}expected ${actual} within ${tol} of ${expected} (diff=${Math.abs(actual - expected)})`,
  );
}

const hasCode = code => err => err instanceof PhysicsError && err.code === code;

function quatFromAxisAngle(axis, angleRad) {
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  const s = Math.sin(angleRad / 2) / len;
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angleRad / 2)];
}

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

function makeBoxMesh(cx, cy, cz, hx, hy, hz) {
  const verts = [
    [cx - hx, cy - hy, cz - hz], [cx + hx, cy - hy, cz - hz], [cx + hx, cy + hy, cz - hz], [cx - hx, cy + hy, cz - hz],
    [cx - hx, cy - hy, cz + hz], [cx + hx, cy - hy, cz + hz], [cx + hx, cy + hy, cz + hz], [cx - hx, cy + hy, cz + hz],
  ];
  const positions = new Float32Array(verts.flat());
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    2, 3, 7, 2, 7, 6,
    1, 2, 6, 1, 6, 5,
    0, 4, 7, 0, 7, 3,
  ]);
  return { positions, indices };
}

function makeReplayModel() {
  return {
    format: 'barocss-physics-model',
    version: 1,
    revision: 'replayOracle1',
    frame: { id: 'world', basis: 'right-handed-xyz', rotation: 'local-to-world-xyzw' },
    units: { length: 'm', mass: 'kg', time: 's', angle: 'rad' },
    gravityMps2: [0, -9.81, 0],
    bodies: [
      { id: 'fixture:floor', kind: 'static', initial: { positionM: [0, -0.5, 0], orientationXYZW: IDENTITY_QUAT } },
      {
        id: 'part:orb',
        kind: 'dynamic',
        massKg: 1.25,
        inertia: { kind: 'primitive-com', about: 'com', frame: 'body-local' },
        initial: { positionM: [0, 0.8, 0], orientationXYZW: IDENTITY_QUAT, velocityMps: [0.5, 0, -0.25], angularVelocityRadps: [0, 0, 0] },
      },
    ],
    colliders: [
      {
        id: 'col:floor',
        bodyId: 'fixture:floor',
        geometry: { kind: 'box', halfExtentsM: [5, 0.5, 5] },
        local: { positionM: [0, 0, 0], orientationXYZW: IDENTITY_QUAT },
        material: { restitution: 0.6, friction: { static: 0.3, dynamic: 0.25 } },
        sensor: false,
        ccd: false,
        filter: DEFAULT_FILTER,
      },
      {
        id: 'col:orb',
        bodyId: 'part:orb',
        geometry: { kind: 'sphere', radiusM: 0.12 },
        local: { positionM: [0, 0, 0], orientationXYZW: IDENTITY_QUAT },
        material: { restitution: 0.6, friction: { static: 0.3, dynamic: 0.25 } },
        sensor: false,
        ccd: false,
        filter: DEFAULT_FILTER,
      },
    ],
    joints: [],
    cloths: [],
    fluids: [],
    sourceBindings: [],
  };
}

test('oracle: multi-command recording (force, impulse, torque, angularImpulse) round-trips bit-identically over 60 steps', () => {
  const model = makeReplayModel();
  const world = createPhysicsWorld(model, BASE_OPTIONS);
  let bytes, expectedState, providerDigest;
  try {
    const recorder = createPhysicsRecorder(world);
    try {
      for (let i = 0; i < 60; i++) {
        const cmds = [];
        if (i === 5) cmds.push({ kind: 'impulse', bodyId: 'part:orb', impulseNs: [0.4, 0.6, 0] });
        if (i >= 10 && i < 20) cmds.push({ kind: 'force', bodyId: 'part:orb', forceN: [0, 0, 1.5] });
        if (i === 25) cmds.push({ kind: 'angularImpulse', bodyId: 'part:orb', angularImpulseNms: [0.02, -0.01, 0.03] });
        if (i >= 30 && i < 40) cmds.push({ kind: 'torque', bodyId: 'part:orb', torqueNm: [0, 0.05, 0] });
        recorder.step(cmds);
      }
      expectedState = recorder.getState();
      providerDigest = expectedState.identity.providerDigest;
      bytes = serializePhysicsRecording(recorder.saveRecording());
    } finally {
      recorder.dispose();
    }
  } finally {
    world.dispose();
  }

  const decoded = deserializePhysicsRecording(bytes);
  assert.equal(decoded.frames.length, 60);
  const restored = restorePhysicsRecording(decoded, { model, options: BASE_OPTIONS, providerDigest });
  try {
    assert.deepEqual(restored.world.getState(), expectedState);
  } finally {
    restored.recorder.dispose();
    restored.world.dispose();
  }
});

test('oracle: recording tamper, stale identity, and double-attach WORLD_OWNED refuse cleanly', () => {
  const model = makeReplayModel();
  const world = createPhysicsWorld(model, BASE_OPTIONS);
  let recording;
  let bytes;
  let providerDigest;
  try {
    const rec = createPhysicsRecorder(world);
    try {
      // Second recorder on same owned world must refuse WORLD_OWNED:
      assert.throws(() => createPhysicsRecorder(world), hasCode('WORLD_OWNED'));
      rec.step([{ kind: 'impulse', bodyId: 'part:orb', impulseNs: [0.2, 0, 0] }]);
      rec.step([]);
      providerDigest = rec.getState().identity.providerDigest;
      recording = rec.saveRecording();
      bytes = serializePhysicsRecording(recording);
    } finally {
      rec.dispose();
    }
  } finally {
    world.dispose();
  }

  // Tampering serialized bytes refuses INVALID_SNAPSHOT:
  const tamperedBytes = new Uint8Array(bytes);
  tamperedBytes[tamperedBytes.length - 1] ^= 0xff;
  assert.throws(() => deserializePhysicsRecording(tamperedBytes), hasCode('INVALID_SNAPSHOT'));

  // Wrong expected model revision refuses STALE_SNAPSHOT:
  const differentModel = { ...model, revision: 'differentRev' };
  assert.throws(
    () => restorePhysicsRecording(recording, { model: differentModel, options: BASE_OPTIONS, providerDigest }),
    hasCode('STALE_SNAPSHOT'),
  );

  // Tampered finalState refuses INVALID_SNAPSHOT:
  const tamperedRec = structuredClone(recording);
  tamperedRec.finalState.bodies[1].positionM[0] += 0.5;
  assert.throws(
    () => restorePhysicsRecording(tamperedRec, { model, options: BASE_OPTIONS, providerDigest }),
    hasCode('INVALID_SNAPSHOT'),
  );
});

test('oracle: admitCadSurfaceProxy sphere & static proxies compute exact enclosing radius and refuse invalid requests', () => {
  const cadSource = `@model housing_shell {
  version: 0;
  length-unit: mm;
  @surface #cap_face {
    type: nurbs;
    degree-u: 1;
    degree-v: 1;
    knots-u: [0,0,1,1];
    knots-v: [0,0,1,1];
    control-points: [[[0,0,0],[0,0,60]],[[80,0,0],[80,0,60]]];
    weights: [[1,1],[1,1]];
  }
}`;
  // Half spans: X=0.04m, Y=0m, Z=0.03m -> enclosing sphere radius = hypot(0.04, 0, 0.03) = 0.05 m!
  const sphereProxy = admitCadSurfaceProxy(cadSource, {
    sourceVersion: 0,
    sourceRevision: 'r1',
    modelId: 'housing_shell',
    surfaceId: 'cap_face',
    kind: 'dynamic',
    proxy: 'sphere',
    massKg: 0.75,
  });
  assert.equal(sphereProxy.collider.geometry.kind, 'sphere');
  near(sphereProxy.collider.geometry.radiusM, 0.05, 1e-12, '3-4-5 enclosing sphere radius');
  assert.equal(sphereProxy.binding.approximation.kind, 'control-net-sphere');

  const staticProxy = admitCadSurfaceProxy(cadSource, {
    sourceVersion: 0,
    sourceRevision: 'r1',
    modelId: 'housing_shell',
    surfaceId: 'cap_face',
    kind: 'static',
    proxy: 'box',
    minimumHalfExtentM: 0.005,
  });
  assert.equal(staticProxy.body.kind, 'static');
  near(staticProxy.collider.geometry.halfExtentsM[1], 0.005, 1e-12, 'minimumHalfExtentM applied to flat Y span');

  // Static proxy cannot declare massKg; sphere proxy cannot declare minimumHalfExtentM
  assert.throws(
    () => admitCadSurfaceProxy(cadSource, {
      sourceVersion: 0,
      sourceRevision: 'r1',
      modelId: 'housing_shell',
      surfaceId: 'cap_face',
      kind: 'static',
      proxy: 'box',
      massKg: 1,
    }),
    hasCode('INVALID_CONFIG'),
  );
  assert.throws(
    () => admitCadSurfaceProxy(cadSource, {
      sourceVersion: 0,
      sourceRevision: 'r1',
      modelId: 'housing_shell',
      surfaceId: 'cap_face',
      kind: 'dynamic',
      proxy: 'sphere',
      massKg: 1,
      minimumHalfExtentM: 0.01,
    }),
    hasCode('INVALID_CONFIG'),
  );
});

test('oracle: assertCadProxyCurrent and cadProxyPose recover exact 3D translation/rotation and reject mutated CAD source', () => {
  const cadSource = `@model bracket_v1 {
  version: 0;
  length-unit: mm;
  @surface #flange {
    type: nurbs;
    degree-u: 1;
    degree-v: 1;
    knots-u: [0,0,1,1];
    knots-v: [0,0,1,1];
    control-points: [[[10,20,30],[10,20,50]],[[30,40,30],[30,40,50]]];
    weights: [[1,1],[1,1]];
  }
}`;
  const proxy = admitCadSurfaceProxy(cadSource, {
    sourceVersion: 0,
    sourceRevision: 'revA',
    modelId: 'bracket_v1',
    surfaceId: 'flange',
    kind: 'dynamic',
    proxy: 'box',
    massKg: 1.0,
  });
  assertCadProxyCurrent(proxy, cadSource, 'revA');

  // Pure translation +0.2m in X, -0.1m in Z -> translation = [200, 0, -100] mm
  const translated = cadProxyPose(
    proxy,
    {
      id: proxy.bodyId,
      positionM: [proxy.body.initial.positionM[0] + 0.2, proxy.body.initial.positionM[1], proxy.body.initial.positionM[2] - 0.1],
      orientationXYZW: IDENTITY_QUAT,
    },
    cadSource,
    'revA',
  );
  near(translated.translation[0], 200, 1e-6, 'pure translation X mm');
  near(translated.translation[1], 0, 1e-6, 'pure translation Y mm');
  near(translated.translation[2], -100, 1e-6, 'pure translation Z mm');

  // Mutated source with same revision string must still refuse STALE_SOURCE:
  assert.throws(() => assertCadProxyCurrent(proxy, cadSource.replace('50', '51'), 'revA'), hasCode('STALE_SOURCE'));
});

test('oracle: checkAssemblyStability rotates B-Rep CoM accurately under pose.orientationXYZW', () => {
  // 20x20x100 tall bar from z=0..100 (local CoM = [10, 10, 50]).
  // Rotating +90° around Y maps local (x, y, z) -> (z, y, -x), shifting CoM X from 10 to 50!
  const bar = makeRectBrep('bar', 0, 0, 20, 20, 0, 100);
  const res = checkAssemblyStability({
    bodies: [
      {
        id: 'bar',
        brep: bar,
        densityGPerCm3: 2.7,
        pose: { positionMM: [0, 0, 30], orientationXYZW: quatFromAxisAngle([0, 1, 0], Math.PI / 2) },
      },
    ],
    supportPointsMM: [[0, 0, 0], [40, 0, 0], [40, 40, 0], [0, 40, 0]],
  });
  near(res.centerOfMassMM[0], 50, 1e-5, 'rotated B-Rep CoM X');
  near(res.centerOfMassMM[1], 10, 1e-5, 'rotated B-Rep CoM Y');
  near(res.centerOfMassMM[2], 20, 1e-5, 'rotated B-Rep CoM Z');
  assert.equal(res.stable, false, 'CoM at X=50 overhangs support edge X=40');
  near(res.marginMM, -10, 1e-5, 'exact -10mm overhang margin');
});

test('oracle: checkMotionClearance honors ignorePairs and identifies exact closest non-ignored pair', () => {
  const b1 = makeRectBrep('housing', 0, 0, 40, 40, 0, 40);
  const b2 = makeRectBrep('fastener', 10, 10, 30, 30, 0, 40); // overlaps housing intentionally (e.g., mating bolt)
  const b3 = makeRectBrep('probe', 0, 0, 10, 10, 0, 10);

  const res = checkMotionClearance({
    parts: [
      { id: 'housing', geometry: { kind: 'brep', brep: b1 } },
      { id: 'fastener', geometry: { kind: 'brep', brep: b2 } },
      { id: 'probe', geometry: { kind: 'brep', brep: b3 } },
    ],
    ignorePairs: [['housing', 'fastener']],
    steps: [
      { t: 0, poses: { probe: { positionMM: [55, 15, 15] } } },
      { t: 1, poses: { probe: { positionMM: [47.5, 15, 15] } } },
    ],
  });
  assert.equal(res.collides, false, 'ignored overlapping pair must not trigger collision');
  near(res.minClearanceMM, 7.5, 1e-5, 'exact clearance between housing (x=40) and probe (x=47.5)');
  assert.deepEqual(res.minClearancePair, ['housing', 'probe']);
  assert.equal(res.minClearanceStepIndex, 1);
});

test('oracle: simulateDropSettle settles B-Rep block onto elevated datum plane cleanly', () => {
  const block = makeRectBrep('block', 0, 0, 40, 40, 60, 20);
  const planeZ = 25;
  const result = simulateDropSettle({
    part: {
      kind: 'brep',
      id: 'block',
      brep: block,
      densityGPerCm3: 2.7,
    },
    datumPlane: { originMM: [0, 0, planeZ], normal: [0, 0, 1] },
    maxSteps: 600,
  });
  assert.equal(result.converged, true);
  assert.equal(result.inContact, true);
  near(result.contactHeightMM, planeZ, 1.0, 'settled contact height on datum plane Z=25');
  near(result.partTransformMM.translationMM[2], -(60 - planeZ), 1.0, 'exact vertical drop delta -35mm');
});

test('oracle: evaluateCamMotionLaw matches analytical velocity/acceleration peak ratios across all 4 laws', () => {
  // Cycloidal: s(u) = u - sin(2*pi*u)/(2*pi), s'(0)=s'(1)=0, s''(0)=s''(1)=0, peak s'(0.5) = 2.0
  const [cycS0, cycV0, cycA0] = evaluateCamMotionLaw(0, 'cycloidal');
  const [cycSHalf, cycVHalf, cycAHalf] = evaluateCamMotionLaw(0.5, 'cycloidal');
  const [cycS1, cycV1, cycA1] = evaluateCamMotionLaw(1, 'cycloidal');
  near(cycS0, 0, 1e-12);
  near(cycV0, 0, 1e-12);
  near(cycA0, 0, 1e-12);
  near(cycSHalf, 0.5, 1e-12);
  near(cycVHalf, 2.0, 1e-12, 'cycloidal peak dimensionless velocity = 2');
  near(cycAHalf, 0, 1e-12);
  near(cycS1, 1, 1e-12);
  near(cycV1, 0, 1e-12);
  near(cycA1, 0, 1e-12);

  // Harmonic: s(u) = 0.5*(1 - cos(pi*u)), peak v(0.5) = pi/2, a(0) = +pi^2/2, a(1) = -pi^2/2
  const [, , harmA0] = evaluateCamMotionLaw(0, 'harmonic');
  const [, harmVHalf] = evaluateCamMotionLaw(0.5, 'harmonic');
  near(harmVHalf, Math.PI / 2, 1e-12, 'harmonic peak velocity = pi/2');
  near(harmA0, (Math.PI * Math.PI) / 2, 1e-12, 'harmonic initial acceleration = pi^2/2');

  // Polynomial 3-4-5: s(u) = 10u^3 - 15u^4 + 6u^5, peak v(0.5) = 15/8 = 1.875, a(0)=a(1)=0
  const [, , polyA0] = evaluateCamMotionLaw(0, 'polynomial-345');
  const [, polyVHalf] = evaluateCamMotionLaw(0.5, 'polynomial-345');
  const [, , polyA1] = evaluateCamMotionLaw(1, 'polynomial-345');
  near(polyA0, 0, 1e-12);
  near(polyA1, 0, 1e-12);
  near(polyVHalf, 1.875, 1e-12, '3-4-5 polynomial peak velocity = 1.875');
});

test('oracle: RK4 harmonic oscillator matches analytical undamped period and damped exponential decay envelope', () => {
  const m = 2.0, k = 32.0; // omega_n = sqrt(16) = 4 rad/s, period T = pi / 2
  const T = (2 * Math.PI) / Math.sqrt(k / m);
  const undamped = simulateHarmonicOscillatorRk4({
    massKg: m,
    stiffnessNPerM: k,
    dampingNsPerM: 0,
    initialDisplacementM: 0.1,
    initialVelocityMPerS: 0,
    durationS: T,
    dtS: T / 400,
  });
  near(undamped.finalDisplacementM, 0.1, 1e-5, 'returns to exact x0 after one full period T');
  near(undamped.finalVelocityMPerS, 0, 1e-4, 'returns to exact v=0 after one full period T');

  // Underdamped: zeta = 0.25 -> c = 2*zeta*sqrt(k*m) = 4 Ns/m, omega_d = omega_n*sqrt(1 - zeta^2)
  const zeta = 0.25;
  const omegaN = Math.sqrt(k / m);
  const c = 2 * zeta * Math.sqrt(k * m);
  const omegaD = omegaN * Math.sqrt(1 - zeta * zeta);
  const Td = (2 * Math.PI) / omegaD;
  const damped = simulateHarmonicOscillatorRk4({
    massKg: m,
    stiffnessNPerM: k,
    dampingNsPerM: c,
    initialDisplacementM: 0.1,
    initialVelocityMPerS: 0,
    durationS: Td,
    dtS: Td / 400,
  });
  const expectedDecayX = 0.1 * Math.exp(-zeta * omegaN * Td);
  near(damped.finalDisplacementM, expectedDecayX, 1e-5, 'underdamped RK4 matches exact e^(-zeta*wn*Td) amplitude');
});

test('oracle: cam-follower MBD inertial peak contact force scales monotonically with RPM and stays positive below float', () => {
  const makeCamInput = rpm => ({
    rpm,
    baseRadiusMM: 22,
    rollerRadiusMM: 8,
    followerMassKg: 0.18,
    springPreloadN: 160,
    springStiffnessNPerM: 28000,
    dampingNsPerM: 5,
    outputSamples: 180,
    substepsPerSample: 24,
    revolutions: 2,
    segments: [
      { angleDeg: 90, toLiftMM: 8, law: 'cycloidal' },
      { angleDeg: 90, toLiftMM: 8 },
      { angleDeg: 90, toLiftMM: 0, law: 'cycloidal' },
      { angleDeg: 90, toLiftMM: 0 },
    ],
  });

  const lowRpm = simulateCamFollowerMbd(makeCamInput(600));
  const midRpm = simulateCamFollowerMbd(makeCamInput(1800));
  assert.equal(lowRpm.jumpOccurred, false);
  assert.equal(midRpm.jumpOccurred, false);
  assert.ok(midRpm.maxContactForceN > lowRpm.maxContactForceN, `higher RPM increases inertial peak force (${midRpm.maxContactForceN} vs ${lowRpm.maxContactForceN})`);
  assert.ok(midRpm.minContactForceN < lowRpm.minContactForceN, 'higher RPM reduces nose contact margin');
});

test('oracle: buildContactStopBvh and minDistanceBetweenBvhs match exact analytical gap between disjoint meshes', () => {
  const bvhA = buildContactStopBvh(makeBoxMesh(0, 0, 0, 10, 10, 10));
  const bvhB = buildContactStopBvh(makeBoxMesh(25, 0, 0, 10, 10, 10)); // gap along X = 25 - 10 - 10 = 5 mm
  const distX = minDistanceBetweenBvhs(bvhA, [0, 0, 0], bvhB);
  near(distX.distance, 5.0, 1e-5, 'exact X separation = 5mm');

  // Diagonal 3-4-5 separation: box C at (23, 24, 0) with half-extents 10 -> closest corners (10,10,z) and (13,14,z) -> dist = hypot(3, 4) = 5 mm!
  const bvhC = buildContactStopBvh(makeBoxMesh(23, 24, 0, 10, 10, 10));
  const distDiag = minDistanceBetweenBvhs(bvhA, [0, 0, 0], bvhC);
  near(distDiag.distance, 5.0, 1e-5, 'exact diagonal 3-4-5 corner separation = 5mm');
});

test('oracle: createUprightCapsuleQuery computes exact sweep toiFraction, normal, excludeId, and INITIAL_OVERLAP refusal', () => {
  // Capsule radius = 0.15 m, halfLength = 0.35 m. Max displacement magnitude = 2.0 m.
  // Near wall X in [0.8, 1.0], far wall X in [1.5, 1.7].
  // Sweeping from center X=0 with displacement [+1.9, 0, 0]:
  // - Hits near wall at X = 0.8 - 0.15 = 0.65 -> toiFraction = 0.65 / 1.9
  // - Excluding near wall hits far wall at X = 1.5 - 0.15 = 1.35 -> toiFraction = 1.35 / 1.9
  const query = createUprightCapsuleQuery({
    version: 1,
    profile: 'upright-capsule-box-v1',
    revision: 'scene1',
    boxes: [
      { id: 'wall:near', centerM: [0.9, 0.5, 0], halfExtentsM: [0.1, 1.0, 1.0], orientationXYZW: IDENTITY_QUAT },
      { id: 'wall:far', centerM: [1.6, 0.5, 0], halfExtentsM: [0.1, 1.0, 1.0], orientationXYZW: IDENTITY_QUAT },
    ],
  });
  try {
    const hitNear = query.sweep({ revision: 'scene1', centerM: [0, 0.5, 0], displacementM: [1.9, 0, 0], excludeId: null });
    assert.ok(hitNear);
    assert.equal(hitNear.bodyId, 'wall:near');
    near(hitNear.toiFraction, 0.65 / 1.9, 1e-6, 'exact near wall toiFraction');
    near(hitNear.normalFixtureToCapsule[0], -1, 1e-6, 'wall normal points -X');

    const hitFar = query.sweep({ revision: 'scene1', centerM: [0, 0.5, 0], displacementM: [1.9, 0, 0], excludeId: 'wall:near' });
    assert.ok(hitFar);
    assert.equal(hitFar.bodyId, 'wall:far');
    near(hitFar.toiFraction, 1.35 / 1.9, 1e-6, 'exact far wall toiFraction when near wall excluded');

    const miss = query.sweep({ revision: 'scene1', centerM: [0, 0.5, 0], displacementM: [-1.5, 0, 0], excludeId: null });
    assert.equal(miss, null);

    // Starting inside wall:near refuses with INITIAL_OVERLAP:
    assert.throws(
      () => query.sweep({ revision: 'scene1', centerM: [0.9, 0.5, 0], displacementM: [0.1, 0, 0], excludeId: null }),
      hasCode('INITIAL_OVERLAP'),
    );
  } finally {
    query.dispose();
  }
  assert.throws(() => query.getSnapshot(), hasCode('DISPOSED'));
});

test('oracle: createUprightCapsuleController lands on floor, walks forward, and stops cleanly against a vertical wall', () => {
  const controller = createUprightCapsuleController({
    version: 1,
    profile: 'upright-capsule-controller-v1',
    scene: {
      version: 1,
      profile: 'upright-capsule-box-v1',
      revision: 'ctrlRev1',
      boxes: [
        { id: 'floor', centerM: [0, -0.1, 0], halfExtentsM: [4, 0.1, 4], orientationXYZW: IDENTITY_QUAT },
        { id: 'wall', centerM: [1.0, 0.5, 0], halfExtentsM: [0.1, 1.0, 2.0], orientationXYZW: IDENTITY_QUAT },
      ],
    },
    // Capsule total bottom offset = 0.50m (+ 2mm skin width = 0.502m); start at y = 0.70m
    positionM: [0, 0.7, 0],
  });
  try {
    // 1. Fall onto floor
    let state = controller.getSnapshot();
    for (let i = 0; i < 60; i++) {
      state = controller.step({ dtSeconds: DT, sceneRevision: 'ctrlRev1', desiredVelocityMps: [0, 0, 0] });
    }
    assert.equal(state.grounded, true, 'controller must land grounded on floor');
    assert.equal(state.support?.bodyId, 'floor');
    near(state.positionM[1], 0.502, 1e-4, 'grounded capsule center at radius+halfLen+skin=0.502m');

    // 2. Walk +X toward wall (wall front face at X = 0.90, capsule stops at X <= 0.90 - 0.15 = 0.75)
    let hitWall = false;
    for (let i = 0; i < 160; i++) {
      state = controller.step({ dtSeconds: DT, sceneRevision: 'ctrlRev1', desiredVelocityMps: [1.0, 0, 0] });
      if (state.blocked) hitWall = true;
    }
    assert.equal(hitWall, true, 'controller must detect wall block');
    assert.ok(state.positionM[0] <= 0.751 && state.positionM[0] >= 0.70, `stopped flush at wall (x=${state.positionM[0]})`);
  } finally {
    controller.dispose();
  }
  assert.throws(() => controller.getSnapshot(), hasCode('DISPOSED'));
});

test('oracle: cross-instance determinism produces bit-identical snapshots across discrete, persistent-box, and large profiles', () => {
  const configs = [
    { profile: 'rigid-discrete-v1', fixedStepSeconds: DT, broadPhase: 'direct' },
    { profile: 'rigid-persistent-box-v1', fixedStepSeconds: DT, broadPhase: 'aabb' },
    { profile: 'rigid-large-v1', fixedStepSeconds: DT, broadPhase: 'aabb' },
  ];

  for (const opts of configs) {
    const model = makeReplayModel();
    const w1 = createPhysicsWorld(model, opts);
    const w2 = createPhysicsWorld(model, opts);
    try {
      for (let i = 0; i < 40; i++) {
        const cmds = i === 10 ? [{ kind: 'impulse', bodyId: 'part:orb', impulseNs: [0.3, 0.2, -0.1] }] : [];
        w1.step(cmds);
        w2.step(cmds);
      }
      assert.deepEqual(w1.getState(), w2.getState(), `profile ${opts.profile} must be bit-identical across runs`);
    } finally {
      w1.dispose();
      w2.dispose();
    }
  }
});
