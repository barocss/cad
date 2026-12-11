import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhysicsWorld, PhysicsError } from '../src/index.ts';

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

function makeModel({ gravityMps2 = [0, 0, 0], bodies, colliders, joints = [], revision = 'jointOracle1' }) {
  return {
    format: 'barocss-physics-model',
    version: 1,
    revision,
    frame: { id: 'world', basis: 'right-handed-xyz', rotation: 'local-to-world-xyzw' },
    units: { length: 'm', mass: 'kg', time: 's', angle: 'rad' },
    gravityMps2,
    bodies,
    colliders,
    joints,
    cloths: [],
    fluids: [],
    sourceBindings: [],
  };
}

function dynamicBody(id, {
  massKg = 1,
  positionM = [0, 0, 0],
  orientationXYZW = IDENTITY_QUAT,
  velocityMps = [0, 0, 0],
  angularVelocityRadps = [0, 0, 0],
  inertia = { kind: 'primitive-com', about: 'com', frame: 'body-local' },
} = {}) {
  return {
    id,
    kind: 'dynamic',
    massKg,
    inertia,
    initial: { positionM, orientationXYZW, velocityMps, angularVelocityRadps },
  };
}

function staticBody(id, { positionM = [0, 0, 0], orientationXYZW = IDENTITY_QUAT } = {}) {
  return { id, kind: 'static', initial: { positionM, orientationXYZW } };
}

function kinematicBody(id, { positionM = [0, 0, 0], orientationXYZW = IDENTITY_QUAT } = {}) {
  return { id, kind: 'kinematic', initial: { positionM, orientationXYZW } };
}

function makeCollider(id, bodyId, geometry, {
  restitution = 0,
  staticFriction = 0,
  dynamicFriction = 0,
} = {}) {
  return {
    id,
    bodyId,
    geometry,
    local: { positionM: [0, 0, 0], orientationXYZW: IDENTITY_QUAT },
    material: { restitution, friction: { static: staticFriction, dynamic: dynamicFriction } },
    sensor: false,
    ccd: false,
    filter: DEFAULT_FILTER,
  };
}

function bodyById(state, id) {
  const b = state.bodies.find(entry => entry.id === id);
  assert.ok(b, `missing body ${id}`);
  return b;
}

function rotateByQuat(q, v) {
  const [qx, qy, qz, qw] = q;
  const tx = 2 * (qy * v[2] - qz * v[1]);
  const ty = 2 * (qz * v[0] - qx * v[2]);
  const tz = 2 * (qx * v[1] - qy * v[0]);
  return [
    v[0] + qw * tx + (qy * tz - qz * ty),
    v[1] + qw * ty + (qz * tx - qx * tz),
    v[2] + qw * tz + (qx * ty - qy * tx),
  ];
}

test('oracle: solid sphere primitive-com inertia (I = 2/5 m r^2) matches exact torque and angular impulse', () => {
  const m = 5.0;
  const r = 0.2;
  const I = 0.4 * m * r * r; // 0.08 kg*m^2
  const world = createPhysicsWorld(
    makeModel({
      bodies: [dynamicBody('part:sphere', { massKg: m })],
      colliders: [makeCollider('col:sphere', 'part:sphere', { kind: 'sphere', radiusM: r })],
    }),
    BASE_OPTIONS,
  );
  try {
    // Torque tau = [0, 0, 0.16] N*m -> alpha = tau / I = 2 rad/s^2 for 15 steps
    for (let i = 0; i < 15; i++) {
      world.step([{ kind: 'torque', bodyId: 'part:sphere', torqueNm: [0, 0, 0.16] }]);
    }
    let b = bodyById(world.getState(), 'part:sphere');
    near(b.angularVelocityRadps[2], (0.16 / I) * 15 * DT, 1e-11, 'wz after constant torque');

    // Angular impulse L = [0.04, 0, 0] N*m*s -> dwx = 0.04 / 0.08 = 0.5 rad/s
    world.step([{ kind: 'angularImpulse', bodyId: 'part:sphere', angularImpulseNms: [0.04, 0, 0] }]);
    b = bodyById(world.getState(), 'part:sphere');
    near(b.angularVelocityRadps[0], 0.04 / I, 1e-11, 'wx after angular impulse');
  } finally {
    world.dispose();
  }
});

test('oracle: solid box primitive-com principal inertias match m*(b^2+c^2)/12 along all 3 axes', () => {
  const m = 6.0;
  const hx = 0.5, hy = 0.25, hz = 0.1; // full dims a=1.0, b=0.5, c=0.2
  const Ix = (m / 3) * (hy * hy + hz * hz);
  const Iy = (m / 3) * (hx * hx + hz * hz);
  const Iz = (m / 3) * (hx * hx + hy * hy);
  const expected = [Ix, Iy, Iz];

  for (let axis = 0; axis < 3; axis++) {
    const world = createPhysicsWorld(
      makeModel({
        bodies: [dynamicBody('part:box', { massKg: m })],
        colliders: [makeCollider('col:box', 'part:box', { kind: 'box', halfExtentsM: [hx, hy, hz] })],
      }),
      BASE_OPTIONS,
    );
    try {
      const imp = [0, 0, 0];
      imp[axis] = 0.1;
      const st = world.step([{ kind: 'angularImpulse', bodyId: 'part:box', angularImpulseNms: imp }]);
      const b = bodyById(st, 'part:box');
      near(b.angularVelocityRadps[axis], 0.1 / expected[axis], 1e-10, `box principal inertia axis ${axis}`);
    } finally {
      world.dispose();
    }
  }
});

test('oracle: explicit sphere-isotropic custom inertia kgM2 overrides primitive formula exactly', () => {
  const customI = 0.42;
  const world = createPhysicsWorld(
    makeModel({
      bodies: [
        dynamicBody('part:flywheel', {
          massKg: 2.0,
          inertia: { kind: 'sphere-isotropic', about: 'com', frame: 'body-local', kgM2: customI },
        }),
      ],
      colliders: [makeCollider('col:flywheel', 'part:flywheel', { kind: 'sphere', radiusM: 0.1 })],
    }),
    BASE_OPTIONS,
  );
  try {
    const st = world.step([{ kind: 'angularImpulse', bodyId: 'part:flywheel', angularImpulseNms: [0, 0.21, 0] }]);
    const b = bodyById(st, 'part:flywheel');
    near(b.angularVelocityRadps[1], 0.5, 1e-12, 'custom kgM2 angular velocity');
  } finally {
    world.dispose();
  }
});

test('oracle: torque-free rigid spin preserves quaternion unit norm and exact rotation angle over 240 steps', () => {
  const omegaZ = Math.PI; // 180 deg/s -> 2 full turns in 2s (240 steps)
  const world = createPhysicsWorld(
    makeModel({
      bodies: [dynamicBody('part:rotor', { massKg: 1, angularVelocityRadps: [0, 0, omegaZ] })],
      colliders: [makeCollider('col:rotor', 'part:rotor', { kind: 'sphere', radiusM: 0.2 })],
    }),
    BASE_OPTIONS,
  );
  try {
    for (let i = 0; i < 240; i++) {
      const st = world.step();
      const q = bodyById(st, 'part:rotor').orientationXYZW;
      near(Math.hypot(...q), 1.0, 1e-12, `step ${i} quaternion norm`);
    }
    const rotor = bodyById(world.getState(), 'part:rotor');
    near(rotor.angularVelocityRadps[2], omegaZ, 1e-12, 'angular velocity conserved');
    // After 2 seconds at pi rad/s (2*pi rad = 1 full revolution), rotated X axis returns to [1, 0, 0]:
    const xAxis = rotateByQuat(rotor.orientationXYZW, [1, 0, 0]);
    near(xAxis[0], 1.0, 1e-6, 'full turn X');
    near(xAxis[1], 0.0, 1e-6, 'full turn Y');
    near(xAxis[2], 0.0, 1e-6, 'full turn Z');
  } finally {
    world.dispose();
  }
});

test('oracle: kinematicTarget moves kinematic pusher deterministically and imparts velocity to dynamic sphere', () => {
  const world = createPhysicsWorld(
    makeModel({
      bodies: [
        kinematicBody('fixture:pusher', { positionM: [-0.5, 0, 0] }),
        dynamicBody('part:puck', { massKg: 1, positionM: [0, 0, 0] }),
      ],
      colliders: [
        makeCollider('col:pusher', 'fixture:pusher', { kind: 'box', halfExtentsM: [0.1, 0.5, 0.5] }, { restitution: 0.5 }),
        makeCollider('col:puck', 'part:puck', { kind: 'sphere', radiusM: 0.1 }, { restitution: 0.5 }),
      ],
    }),
    BASE_OPTIONS,
  );
  try {
    for (let i = 1; i <= 40; i++) {
      const targetX = -0.5 + i * 0.015;
      world.step([{ kind: 'kinematicTarget', bodyId: 'fixture:pusher', positionM: [targetX, 0, 0] }]);
    }
    const st = world.getState();
    const pusher = bodyById(st, 'fixture:pusher');
    const puck = bodyById(st, 'part:puck');
    near(pusher.positionM[0], -0.5 + 40 * 0.015, 1e-12, 'kinematic target reached');
    assert.ok(puck.positionM[0] > pusher.positionM[0] + 0.19, `puck pushed ahead (puck=${puck.positionM[0]}, pusher=${pusher.positionM[0]})`);
    assert.ok(puck.velocityMps[0] > 1.0, `puck acquired positive velocity (vx=${puck.velocityMps[0]})`);
  } finally {
    world.dispose();
  }
});

test('oracle: static-dynamic fixed joint locks position/orientation against gravity and emits balancing reaction impulse', () => {
  const mass = 2.0;
  const world = createPhysicsWorld(
    makeModel({
      gravityMps2: [0, -9.81, 0],
      bodies: [
        staticBody('fixture:mount', { positionM: [0, 2, 0] }),
        dynamicBody('part:arm', { massKg: mass, positionM: [0.5, 2, 0] }),
      ],
      colliders: [
        makeCollider('col:mount', 'fixture:mount', { kind: 'box', halfExtentsM: [0.1, 0.1, 0.1] }),
        makeCollider('col:arm', 'part:arm', { kind: 'box', halfExtentsM: [0.1, 0.1, 0.1] }),
      ],
      joints: [
        { id: 'joint:weld', kind: 'fixed', bodyAId: 'fixture:mount', bodyBId: 'part:arm', anchorALocalM: [0.25, 0, 0], anchorBLocalM: [-0.25, 0, 0] },
      ],
    }),
    BASE_OPTIONS,
  );
  try {
    let lastSt;
    for (let i = 0; i < 60; i++) {
      lastSt = world.step([{ kind: 'force', bodyId: 'part:arm', forceN: [5, 0, 0] }]);
    }
    const arm = bodyById(lastSt, 'part:arm');
    near(arm.positionM[0], 0.5, 1e-12, 'fixed joint X locked');
    near(arm.positionM[1], 2.0, 1e-12, 'fixed joint Y locked');
    near(arm.positionM[2], 0.0, 1e-12, 'fixed joint Z locked');
    assert.deepEqual(arm.orientationXYZW, [0, 0, 0, 1]);
    assert.equal(lastSt.joints.length, 1);
    near(lastSt.joints[0].linearImpulseOnBNs[1], mass * 9.81 * DT, 1e-6, 'vertical reaction impulse balances gravity');
    near(lastSt.joints[0].linearImpulseOnBNs[0], -5 * DT, 1e-6, 'horizontal reaction impulse balances applied force');
  } finally {
    world.dispose();
  }
});

test('oracle: kinematic-dynamic fixed joint carries attached dynamic payload rigidly in lockstep', () => {
  const world = createPhysicsWorld(
    makeModel({
      gravityMps2: [0, -9.81, 0],
      bodies: [
        kinematicBody('fixture:gantry', { positionM: [0, 1, 0] }),
        dynamicBody('part:toolhead', { massKg: 1.5, positionM: [0, 0.5, 0] }),
      ],
      colliders: [
        makeCollider('col:gantry', 'fixture:gantry', { kind: 'box', halfExtentsM: [0.1, 0.1, 0.1] }),
        makeCollider('col:toolhead', 'part:toolhead', { kind: 'sphere', radiusM: 0.1 }),
      ],
      joints: [
        { id: 'joint:mount', kind: 'fixed', bodyAId: 'fixture:gantry', bodyBId: 'part:toolhead', anchorALocalM: [0, -0.25, 0], anchorBLocalM: [0, 0.25, 0] },
      ],
    }),
    BASE_OPTIONS,
  );
  try {
    for (let i = 1; i <= 30; i++) {
      const target = [i * 0.01, 1 + i * 0.005, 0];
      const st = world.step([{ kind: 'kinematicTarget', bodyId: 'fixture:gantry', positionM: target }]);
      const head = bodyById(st, 'part:toolhead');
      near(head.positionM[0], target[0], 1e-12, `step ${i} head X`);
      near(head.positionM[1], target[1] - 0.5, 1e-12, `step ${i} head Y`);
      near(head.positionM[2], target[2], 1e-12, `step ${i} head Z`);
    }
  } finally {
    world.dispose();
  }
});

test('oracle: static-dynamic hinge joint constrains pendulum to 1-DOF axis and exact anchor coincidence', () => {
  const L = 0.5;
  const world = createPhysicsWorld(
    makeModel({
      gravityMps2: [0, -9.81, 0],
      bodies: [
        staticBody('fixture:pivot', { positionM: [0, 2, 0] }),
        dynamicBody('part:pendulum', { massKg: 1.0, positionM: [L, 2, 0] }),
      ],
      colliders: [
        makeCollider('col:pivot', 'fixture:pivot', { kind: 'sphere', radiusM: 0.05 }),
        makeCollider('col:pendulum', 'part:pendulum', { kind: 'sphere', radiusM: 0.1 }),
      ],
      joints: [
        {
          id: 'joint:hinge',
          kind: 'hinge',
          bodyAId: 'fixture:pivot',
          bodyBId: 'part:pendulum',
          anchorALocalM: [0, 0, 0],
          anchorBLocalM: [-L, 0, 0],
          axisWorld: [0, 0, 1],
          limitRad: [-Math.PI / 2, Math.PI / 2],
          motor: null,
        },
      ],
    }),
    BASE_OPTIONS,
  );
  try {
    let minAngle = 0;
    for (let i = 0; i < 60; i++) {
      // Apply small Z torque to swing pendulum about Z axis
      const st = world.step([{ kind: 'torque', bodyId: 'part:pendulum', torqueNm: [0, 0, -0.05] }]);
      const b = bodyById(st, 'part:pendulum');
      const anchorWorldB = [
        b.positionM[0] + rotateByQuat(b.orientationXYZW, [-L, 0, 0])[0],
        b.positionM[1] + rotateByQuat(b.orientationXYZW, [-L, 0, 0])[1],
        b.positionM[2] + rotateByQuat(b.orientationXYZW, [-L, 0, 0])[2],
      ];
      near(anchorWorldB[0], 0, 1e-9, `step ${i} anchor X`);
      near(anchorWorldB[1], 2, 1e-9, `step ${i} anchor Y`);
      near(anchorWorldB[2], 0, 1e-9, `step ${i} anchor Z`);
      near(b.angularVelocityRadps[0], 0, 1e-12, 'no off-axis wx');
      near(b.angularVelocityRadps[1], 0, 1e-12, 'no off-axis wy');
      minAngle = Math.min(minAngle, st.joints[0].angleRad);
    }
    assert.ok(minAngle < -0.1, `hinge should swing negatively under -Z torque (minAngle=${minAngle})`);
  } finally {
    world.dispose();
  }
});

test('oracle: hinge lower and upper limitRad hard-stops prevent overshoot in both directions', () => {
  const low = -0.4;
  const high = 0.6;
  function driveToStop(torqueZ) {
    const world = createPhysicsWorld(
      makeModel({
        bodies: [
          staticBody('fixture:pivot', { positionM: [0, 1, 0] }),
          dynamicBody('part:door', { massKg: 1.0, positionM: [0.3, 1, 0] }),
        ],
        colliders: [
          makeCollider('col:pivot', 'fixture:pivot', { kind: 'sphere', radiusM: 0.04 }),
          makeCollider('col:door', 'part:door', { kind: 'box', halfExtentsM: [0.1, 0.05, 0.05] }),
        ],
        joints: [
          {
            id: 'joint:doorHinge',
            kind: 'hinge',
            bodyAId: 'fixture:pivot',
            bodyBId: 'part:door',
            anchorALocalM: [0, 0, 0],
            anchorBLocalM: [-0.3, 0, 0],
            axisWorld: [0, 0, 1],
            limitRad: [low, high],
            motor: null,
          },
        ],
      }),
      BASE_OPTIONS,
    );
    try {
      let st;
      for (let i = 0; i < 120; i++) {
        st = world.step([{ kind: 'torque', bodyId: 'part:door', torqueNm: [0, 0, torqueZ] }]);
      }
      return st;
    } finally {
      world.dispose();
    }
  }

  const stPos = driveToStop(0.2);
  const stNeg = driveToStop(-0.2);
  near(stPos.joints[0].angleRad, high, 1e-9, 'upper limit clamp');
  near(bodyById(stPos, 'part:door').angularVelocityRadps[2], 0, 1e-9, 'upper stop zeroes outward speed');
  near(stNeg.joints[0].angleRad, low, 1e-9, 'lower limit clamp');
  near(bodyById(stNeg, 'part:door').angularVelocityRadps[2], 0, 1e-9, 'lower stop zeroes outward speed');
});

test('oracle: motorized hinge accelerates to targetSpeedRadps and saturates impulse at maxImpulseNms', () => {
  const maxImp = 0.01;
  const targetSpeed = 1.2;
  const world = createPhysicsWorld(
    makeModel({
      bodies: [
        staticBody('fixture:stator', { positionM: [0, 1, 0] }),
        dynamicBody('part:rotor', {
          massKg: 2.0,
          positionM: [0, 1, 0],
          inertia: { kind: 'sphere-isotropic', about: 'com', frame: 'body-local', kgM2: 0.05 },
        }),
      ],
      colliders: [
        makeCollider('col:stator', 'fixture:stator', { kind: 'sphere', radiusM: 0.05 }),
        makeCollider('col:rotor', 'part:rotor', { kind: 'sphere', radiusM: 0.1 }),
      ],
      joints: [
        {
          id: 'joint:motor',
          kind: 'hinge',
          bodyAId: 'fixture:stator',
          bodyBId: 'part:rotor',
          anchorALocalM: [0, 0, 0],
          anchorBLocalM: [0, 0, 0],
          axisWorld: [0, 0, 1],
          limitRad: [-Math.PI / 2, Math.PI / 2],
          motor: { targetSpeedRadps: targetSpeed, maxImpulseNms: maxImp, maxReactionNms: 0.5 },
        },
      ],
    }),
    BASE_OPTIONS,
  );
  try {
    // First step needs I * targetSpeed = 0.05 * 1.2 = 0.06 N*m*s > maxImp (0.01) -> saturates!
    const st1 = world.step();
    near(st1.joints[0].motorImpulseNms, maxImp, 1e-12, 'step 1 motor saturates at maxImpulseNms');
    near(bodyById(st1, 'part:rotor').angularVelocityRadps[2], maxImp / 0.05, 1e-10, 'step 1 speed = maxImp / I');

    let st;
    for (let i = 0; i < 12; i++) st = world.step();
    near(bodyById(st, 'part:rotor').angularVelocityRadps[2], targetSpeed, 1e-6, 'motor reaches exact targetSpeedRadps');
  } finally {
    world.dispose();
  }
});

test('oracle: dynamic-dynamic sphere pair fixed joint preserves exact link separation under off-center impulse', () => {
  const dist = 0.6;
  const world = createPhysicsWorld(
    makeModel({
      gravityMps2: [0, -9.81, 0],
      bodies: [
        dynamicBody('part:sA', { massKg: 1.0, positionM: [-dist / 2, 2, 0] }),
        dynamicBody('part:sB', { massKg: 2.0, positionM: [dist / 2, 2, 0] }),
      ],
      colliders: [
        makeCollider('col:sA', 'part:sA', { kind: 'sphere', radiusM: 0.1 }),
        makeCollider('col:sB', 'part:sB', { kind: 'sphere', radiusM: 0.1 }),
      ],
      joints: [
        { id: 'joint:bar', kind: 'fixed', bodyAId: 'part:sA', bodyBId: 'part:sB', anchorALocalM: [dist / 2, 0, 0], anchorBLocalM: [-dist / 2, 0, 0] },
      ],
    }),
    BASE_OPTIONS,
  );
  try {
    world.step([{ kind: 'impulse', bodyId: 'part:sA', impulseNs: [0, 1.2, 0] }]);
    for (let i = 0; i < 40; i++) {
      const st = world.step();
      const a = bodyById(st, 'part:sA');
      const b = bodyById(st, 'part:sB');
      const sep = Math.hypot(b.positionM[0] - a.positionM[0], b.positionM[1] - a.positionM[1], b.positionM[2] - a.positionM[2]);
      near(sep, dist, 1e-6, `step ${i} rigid separation`);
    }
  } finally {
    world.dispose();
  }
});

test('oracle: dynamic-dynamic sphere pair hinge joint preserves coincident world anchor and axis constraint under torque', () => {
  const world = createPhysicsWorld(
    makeModel({
      gravityMps2: [0, 0, 0],
      bodies: [
        dynamicBody('part:sA', { massKg: 1.0, positionM: [-0.1, 0, 0] }),
        dynamicBody('part:sB', { massKg: 1.0, positionM: [0.1, 0, 0] }),
      ],
      colliders: [
        makeCollider('col:sA', 'part:sA', { kind: 'sphere', radiusM: 0.1 }),
        makeCollider('col:sB', 'part:sB', { kind: 'sphere', radiusM: 0.1 }),
      ],
      joints: [
        {
          id: 'joint:dynHinge',
          kind: 'hinge',
          bodyAId: 'part:sA',
          bodyBId: 'part:sB',
          anchorALocalM: [0.1, 0, 0],
          anchorBLocalM: [-0.1, 0, 0],
          axisWorld: [0, 0, 1],
          limitRad: [-0.8, 0.8],
          motor: { targetSpeedRadps: 0.5, maxImpulseNms: 0.0001, maxReactionNms: 0.01 },
        },
      ],
    }),
    BASE_OPTIONS,
  );
  try {
    let lastAngle = 0;
    for (let i = 0; i < 30; i++) {
      const st = world.step([{ kind: 'torque', bodyId: 'part:sB', torqueNm: [0, 0, 0.002] }]);
      const a = bodyById(st, 'part:sA');
      const b = bodyById(st, 'part:sB');
      const pA = rotateByQuat(a.orientationXYZW, [0.1, 0, 0]).map((v, k) => v + a.positionM[k]);
      const pB = rotateByQuat(b.orientationXYZW, [-0.1, 0, 0]).map((v, k) => v + b.positionM[k]);
      const anchorErr = Math.hypot(pA[0] - pB[0], pA[1] - pB[1], pA[2] - pB[2]);
      near(anchorErr, 0, 1e-6, `step ${i} dynamic hinge anchor coincidence`);
      lastAngle = st.joints[0].angleRad;
    }
    assert.ok(lastAngle > 0 && lastAngle <= 0.8, `dynamic hinge rotated within limits (angle=${lastAngle})`);
  } finally {
    world.dispose();
  }
});

test('oracle: typed PhysicsError refusals (INVALID_CONFIG, INVALID_COMMAND, INVALID_QUERY, DISPOSED) preserve atomic state', () => {
  // 1. No dynamic bodies -> INVALID_CONFIG
  assert.throws(
    () => createPhysicsWorld(
      makeModel({
        bodies: [staticBody('fixture:onlyStatic')],
        colliders: [makeCollider('col:onlyStatic', 'fixture:onlyStatic', { kind: 'sphere', radiusM: 0.1 })],
      }),
      BASE_OPTIONS,
    ),
    hasCode('INVALID_CONFIG'),
  );

  // 2. Non-coincident initial joint anchors -> INVALID_CONFIG
  assert.throws(
    () => createPhysicsWorld(
      makeModel({
        bodies: [staticBody('fixture:a', { positionM: [0, 0, 0] }), dynamicBody('part:b', { positionM: [1, 0, 0] })],
        colliders: [
          makeCollider('col:a', 'fixture:a', { kind: 'sphere', radiusM: 0.1 }),
          makeCollider('col:b', 'part:b', { kind: 'sphere', radiusM: 0.1 }),
        ],
        joints: [{ id: 'joint:bad', kind: 'fixed', bodyAId: 'fixture:a', bodyBId: 'part:b', anchorALocalM: [0, 0, 0], anchorBLocalM: [0, 0, 0] }],
      }),
      BASE_OPTIONS,
    ),
    hasCode('INVALID_CONFIG'),
  );

  // 3. Out-of-bounds fixedStepSeconds -> INVALID_CONFIG
  assert.throws(
    () => createPhysicsWorld(
      makeModel({
        bodies: [dynamicBody('part:badDt', { positionM: [0, 1, 0] })],
        colliders: [makeCollider('col:badDt', 'part:badDt', { kind: 'sphere', radiusM: 0.1 })],
      }),
      { profile: 'rigid-discrete-v1', fixedStepSeconds: 1 / 10, broadPhase: 'direct' },
    ),
    hasCode('INVALID_CONFIG'),
  );

  // 4. Invalid command & query leave accepted world state completely untouched
  const world = createPhysicsWorld(
    makeModel({
      bodies: [dynamicBody('part:ok', { positionM: [0, 1, 0] })],
      colliders: [makeCollider('col:ok', 'part:ok', { kind: 'sphere', radiusM: 0.1 })],
    }),
    BASE_OPTIONS,
  );
  try {
    world.step();
    const before = world.getState();
    assert.throws(() => world.step([{ kind: 'force', bodyId: 'part:missing', forceN: [1, 0, 0] }]), hasCode('INVALID_COMMAND'));
    assert.throws(() => world.step([{ kind: 'impulse', bodyId: 'part:ok', impulseNs: [Infinity, 0, 0] }]), hasCode('INVALID_COMMAND'));
    assert.throws(
      () => world.query({ kind: 'raycast', originM: [0, 0, 0], direction: [0, 0, 0], maxDistanceM: 1, includeSensors: false }),
      hasCode('INVALID_QUERY'),
    );
    assert.deepEqual(world.getState(), before);
  } finally {
    world.dispose();
  }
  assert.throws(() => world.getState(), hasCode('DISPOSED'));
});
