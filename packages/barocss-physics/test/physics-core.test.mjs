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
