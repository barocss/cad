import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhysicsWorld } from '../src/index.ts';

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

function makeModel({ gravityMps2 = [0, -9.81, 0], bodies, colliders, joints = [], revision = 'oracle1' }) {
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
  positionM = [0, 1, 0],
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

function makeCollider(id, bodyId, geometry, {
  restitution = 0,
  staticFriction = 0,
  dynamicFriction = 0,
  sensor = false,
  ccd = false,
  filter = DEFAULT_FILTER,
} = {}) {
  return {
    id,
    bodyId,
    geometry,
    local: { positionM: [0, 0, 0], orientationXYZW: IDENTITY_QUAT },
    material: { restitution, friction: { static: staticFriction, dynamic: dynamicFriction } },
    sensor,
    ccd,
    filter,
  };
}

function bodyById(state, id) {
  const b = state.bodies.find(entry => entry.id === id);
  assert.ok(b, `missing body ${id}`);
  return b;
}

test('oracle: 3D oblique gravity projectile matches exact discrete semi-implicit Euler closed form', () => {
  const g = [1.5, -9.81, -2.25];
  const p0 = [-0.5, 4.0, 1.25];
  const v0 = [3.2, 5.4, -1.8];
  const world = createPhysicsWorld(
    makeModel({
      gravityMps2: g,
      bodies: [dynamicBody('part:proj', { massKg: 1.75, positionM: p0, velocityMps: v0 })],
      colliders: [makeCollider('col:proj', 'part:proj', { kind: 'sphere', radiusM: 0.05 })],
    }),
    BASE_OPTIONS,
  );
  try {
    const N = 45;
    for (let i = 0; i < N; i++) world.step();
    const b = bodyById(world.getState(), 'part:proj');
    for (let axis = 0; axis < 3; axis++) {
      const expectedV = v0[axis] + N * DT * g[axis];
      const expectedP = p0[axis] + N * DT * v0[axis] + DT * DT * g[axis] * (N * (N + 1)) / 2;
      near(b.velocityMps[axis], expectedV, 1e-11, `v[${axis}]`);
      near(b.positionM[axis], expectedP, 1e-11, `p[${axis}]`);
    }
  } finally {
    world.dispose();
  }
});

test('oracle: constant force (F=ma) and linear impulse (dv=J/m) satisfy Newton second law to machine precision', () => {
  const m = 4.0;
  const world = createPhysicsWorld(
    makeModel({
      gravityMps2: [0, 0, 0],
      bodies: [dynamicBody('part:mass', { massKg: m, positionM: [0, 0, 0] })],
      colliders: [makeCollider('col:mass', 'part:mass', { kind: 'sphere', radiusM: 0.1 })],
    }),
    BASE_OPTIONS,
  );
  try {
    // 10 steps of F = [8, -4, 12] N -> a = [2, -1, 3] m/s^2
    for (let i = 0; i < 10; i++) {
      world.step([{ kind: 'force', bodyId: 'part:mass', forceN: [8, -4, 12] }]);
    }
    let b = bodyById(world.getState(), 'part:mass');
    near(b.velocityMps[0], 2 * 10 * DT, 1e-12, 'vx after force');
    near(b.velocityMps[1], -1 * 10 * DT, 1e-12, 'vy after force');
    near(b.velocityMps[2], 3 * 10 * DT, 1e-12, 'vz after force');
    near(b.positionM[0], 2 * DT * DT * (10 * 11) / 2, 1e-12, 'px after force');

    // Instantaneous impulse J = [-8, 16, 0] N*s -> dv = [-2, +4, 0] m/s
    const prevV = [...b.velocityMps];
    world.step([{ kind: 'impulse', bodyId: 'part:mass', impulseNs: [-8, 16, 0] }]);
    b = bodyById(world.getState(), 'part:mass');
    near(b.velocityMps[0], prevV[0] - 2, 1e-12, 'vx after impulse');
    near(b.velocityMps[1], prevV[1] + 4, 1e-12, 'vy after impulse');
    near(b.velocityMps[2], prevV[2], 1e-12, 'vz after impulse');
  } finally {
    world.dispose();
  }
});

test('oracle: sphere-floor restitution sweep (e = 0, 0.5, 0.8, 1.0) reproduces rebound velocity and bounce height', () => {
  const dropHeight = 1.0;
  const radius = 0.1;
  const reboundPeakHeights = [];

  for (const e of [0, 0.5, 0.8, 1.0]) {
    const world = createPhysicsWorld(
      makeModel({
        gravityMps2: [0, -9.81, 0],
        bodies: [
          staticBody('fixture:floor', { positionM: [0, -0.5, 0] }),
          dynamicBody('part:ball', { massKg: 1, positionM: [0, radius + dropHeight, 0] }),
        ],
        colliders: [
          makeCollider('col:floor', 'fixture:floor', { kind: 'box', halfExtentsM: [5, 0.5, 5] }, { restitution: e }),
          makeCollider('col:ball', 'part:ball', { kind: 'sphere', radiusM: radius }, { restitution: e }),
        ],
      }),
      BASE_OPTIONS,
    );
    try {
      let impacted = false;
      let peakAfterImpact = 0;
      let reboundVy = 0;
      for (let i = 0; i < 200; i++) {
        const st = world.step();
        const b = bodyById(st, 'part:ball');
        if (!impacted && st.contacts.length > 0) {
          impacted = true;
          reboundVy = b.velocityMps[1];
        } else if (impacted) {
          peakAfterImpact = Math.max(peakAfterImpact, b.positionM[1] - radius);
        }
      }
      assert.equal(impacted, true, `restitution ${e} must impact floor`);
      const vImpact = Math.sqrt(2 * 9.81 * dropHeight);
      if (e === 0) {
        assert.ok(reboundVy <= 0.05, `inelastic e=0 reboundVy=${reboundVy}`);
        assert.ok(peakAfterImpact < 0.02, `inelastic e=0 peak=${peakAfterImpact}`);
      } else {
        near(reboundVy / vImpact, e, 0.08, `e=${e} rebound speed ratio`);
        near(peakAfterImpact, e * e * dropHeight, 0.12, `e=${e} apex bounce height`);
      }
      reboundPeakHeights.push(peakAfterImpact);
    } finally {
      world.dispose();
    }
  }
  assert.ok(reboundPeakHeights[0] < reboundPeakHeights[1]);
  assert.ok(reboundPeakHeights[1] < reboundPeakHeights[2]);
  assert.ok(reboundPeakHeights[2] < reboundPeakHeights[3]);
});

test('oracle: head-on sphere-sphere collision conserves linear momentum and matches elastic vs inelastic kinetic energy', () => {
  for (const e of [1.0, 0.0]) {
    const m1 = 2.0, m2 = 3.0;
    const v1Init = 2.0, v2Init = -1.0;
    const pInit = m1 * v1Init + m2 * v2Init;
    const keInit = 0.5 * m1 * v1Init * v1Init + 0.5 * m2 * v2Init * v2Init;

    const world = createPhysicsWorld(
      makeModel({
        gravityMps2: [0, 0, 0],
        bodies: [
          dynamicBody('part:s1', { massKg: m1, positionM: [-0.3, 0, 0], velocityMps: [v1Init, 0, 0] }),
          dynamicBody('part:s2', { massKg: m2, positionM: [0.3, 0, 0], velocityMps: [v2Init, 0, 0] }),
        ],
        colliders: [
          makeCollider('col:s1', 'part:s1', { kind: 'sphere', radiusM: 0.1 }, { restitution: e }),
          makeCollider('col:s2', 'part:s2', { kind: 'sphere', radiusM: 0.1 }, { restitution: e }),
        ],
      }),
      BASE_OPTIONS,
    );
    try {
      let collided = false;
      for (let i = 0; i < 40; i++) {
        const st = world.step();
        if (st.contacts.length > 0) collided = true;
      }
      assert.equal(collided, true, `e=${e} spheres must collide`);
      const s1 = bodyById(world.getState(), 'part:s1');
      const s2 = bodyById(world.getState(), 'part:s2');
      const pFinal = m1 * s1.velocityMps[0] + m2 * s2.velocityMps[0];
      near(pFinal, pInit, 1e-6, `e=${e} linear momentum conservation`);

      // Analytical 1D collision formula:
      const expectedV1 = ((m1 - e * m2) * v1Init + (1 + e) * m2 * v2Init) / (m1 + m2);
      const expectedV2 = ((m2 - e * m1) * v2Init + (1 + e) * m1 * v1Init) / (m1 + m2);
      near(s1.velocityMps[0], expectedV1, 0.05, `e=${e} v1`);
      near(s2.velocityMps[0], expectedV2, 0.05, `e=${e} v2`);

      const keFinal = 0.5 * m1 * s1.velocityMps[0] ** 2 + 0.5 * m2 * s2.velocityMps[0] ** 2;
      if (e === 1.0) {
        near(keFinal, keInit, 0.05, 'elastic kinetic energy conservation');
      } else {
        assert.ok(keFinal < keInit * 0.15, `inelastic collision should dissipate KE (${keFinal} vs ${keInit})`);
      }
    } finally {
      world.dispose();
    }
  }
});

test('oracle: persistent box-on-floor contact settles stably with exact support normal impulse (m*g*dt)', () => {
  const mass = 3.5;
  const world = createPhysicsWorld(
    makeModel({
      gravityMps2: [0, -9.81, 0],
      bodies: [
        staticBody('fixture:floor', { positionM: [0, -0.5, 0] }),
        dynamicBody('part:crate', { massKg: mass, positionM: [0, 0.25, 0] }),
      ],
      colliders: [
        makeCollider('col:floor', 'fixture:floor', { kind: 'box', halfExtentsM: [4, 0.5, 4] }, { staticFriction: 0.6, dynamicFriction: 0.5 }),
        makeCollider('col:crate', 'part:crate', { kind: 'box', halfExtentsM: [0.25, 0.25, 0.25] }, { staticFriction: 0.6, dynamicFriction: 0.5 }),
      ],
    }),
    { profile: 'rigid-persistent-box-v1', fixedStepSeconds: DT, broadPhase: 'direct' },
  );
  try {
    let lastState = world.getState();
    for (let i = 0; i < 60; i++) lastState = world.step();
    const crate = bodyById(lastState, 'part:crate');
    near(crate.positionM[1], 0.25, 5e-3, 'resting crate height');
    near(crate.velocityMps[1], 0, 1e-2, 'resting crate vertical speed');
    // Check total normal impulse across manifold contacts balances weight (when awake)
    const activeWorld = createPhysicsWorld(
      makeModel({
        gravityMps2: [0, -9.81, 0],
        bodies: [
          staticBody('fixture:floor', { positionM: [0, -0.5, 0] }),
          dynamicBody('part:crate', { massKg: mass, positionM: [0, 0.25, 0] }),
        ],
        colliders: [
          makeCollider('col:floor', 'fixture:floor', { kind: 'box', halfExtentsM: [4, 0.5, 4] }, { staticFriction: 0.6, dynamicFriction: 0.5 }),
          makeCollider('col:crate', 'part:crate', { kind: 'box', halfExtentsM: [0.25, 0.25, 0.25] }, { staticFriction: 0.6, dynamicFriction: 0.5 }),
        ],
      }),
      { profile: 'rigid-persistent-box-v1', fixedStepSeconds: DT, broadPhase: 'direct' },
    );
    try {
      const st5 = (() => {
        let s;
        for (let i = 0; i < 5; i++) s = activeWorld.step();
        return s;
      })();
      const totalNormalImpulse = st5.contacts.reduce((sum, c) => sum + c.normalImpulseNs, 0);
      near(totalNormalImpulse, mass * 9.81 * DT, 0.05, 'support normal impulse balances weight');
    } finally {
      activeWorld.dispose();
    }
  } finally {
    world.dispose();
  }
});

test('oracle: Coulomb friction decelerates sliding box to rest while frictionless box glides at constant speed', () => {
  function runSlide(mu) {
    const world = createPhysicsWorld(
      makeModel({
        gravityMps2: [0, -9.81, 0],
        bodies: [
          staticBody('fixture:floor', { positionM: [0, -0.5, 0] }),
          dynamicBody('part:sled', { massKg: 2, positionM: [0, 0.2, 0], velocityMps: [2.0, 0, 0] }),
        ],
        colliders: [
          makeCollider('col:floor', 'fixture:floor', { kind: 'box', halfExtentsM: [20, 0.5, 5] }, { staticFriction: mu, dynamicFriction: mu }),
          makeCollider('col:sled', 'part:sled', { kind: 'box', halfExtentsM: [0.2, 0.2, 0.2] }, { staticFriction: mu, dynamicFriction: mu }),
        ],
      }),
      { profile: 'rigid-persistent-box-v1', fixedStepSeconds: DT, broadPhase: 'direct' },
    );
    try {
      for (let i = 0; i < 120; i++) world.step();
      return bodyById(world.getState(), 'part:sled');
    } finally {
      world.dispose();
    }
  }

  const frictionless = runSlide(0);
  const frictional = runSlide(0.5);
  near(frictionless.velocityMps[0], 2.0, 1e-4, 'frictionless keeps constant velocity');
  near(frictionless.positionM[0], 2.0, 0.05, 'frictionless distance = v0 * 1s');
  assert.ok(Math.abs(frictional.velocityMps[0]) < 1e-3, `frictional sled should stop (vx=${frictional.velocityMps[0]})`);
  // Analytical stopping distance d = v0^2 / (2 * mu * g) = 4 / (2 * 0.5 * 9.81) = 0.4077 m
  const expectedStopDist = (2.0 * 2.0) / (2 * 0.5 * 9.81);
  near(frictional.positionM[0], expectedStopDist, 0.08, 'Coulomb stopping distance');
});

test('oracle: capsule collider settles upright on static floor without penetrating floor plane', () => {
  const radius = 0.15;
  const halfLen = 0.35;
  const world = createPhysicsWorld(
    makeModel({
      gravityMps2: [0, -9.81, 0],
      bodies: [
        staticBody('fixture:floor', { positionM: [0, -0.5, 0] }),
        dynamicBody('part:cap', { massKg: 2, positionM: [0, radius + halfLen + 0.2, 0] }),
      ],
      colliders: [
        makeCollider('col:floor', 'fixture:floor', { kind: 'box', halfExtentsM: [5, 0.5, 5] }),
        makeCollider('col:cap', 'part:cap', { kind: 'capsule', radiusM: radius, halfLengthM: halfLen }),
      ],
    }),
    BASE_OPTIONS,
  );
  try {
    let sawContact = false;
    for (let i = 0; i < 100; i++) {
      const st = world.step();
      if (st.contacts.length > 0) sawContact = true;
    }
    assert.equal(sawContact, true);
    const cap = bodyById(world.getState(), 'part:cap');
    // Capsule bottom center is y - (radius + halfLen) >= -tol
    assert.ok(cap.positionM[1] >= radius + halfLen - 0.02, `capsule sank to y=${cap.positionM[1]}`);
    assert.ok(Math.abs(cap.velocityMps[1]) < 0.05, `capsule vertical velocity=${cap.velocityMps[1]}`);
  } finally {
    world.dispose();
  }
});

test('oracle: broadPhase direct vs aabb produce bit-identical trajectories across multi-body colliding scene', () => {
  const model = makeModel({
    gravityMps2: [0, -9.81, 0],
    bodies: [
      staticBody('fixture:floor', { positionM: [0, -0.5, 0] }),
      dynamicBody('part:a', { massKg: 1, positionM: [-0.4, 0.6, 0], velocityMps: [1.5, 0, 0] }),
      dynamicBody('part:b', { massKg: 1.5, positionM: [0.4, 0.6, 0], velocityMps: [-1.2, 0, 0] }),
      dynamicBody('part:c', { massKg: 2, positionM: [0, 1.4, 0.05], velocityMps: [0, -0.5, 0] }),
    ],
    colliders: [
      makeCollider('col:floor', 'fixture:floor', { kind: 'box', halfExtentsM: [5, 0.5, 5] }, { restitution: 0.4 }),
      makeCollider('col:a', 'part:a', { kind: 'sphere', radiusM: 0.15 }, { restitution: 0.6 }),
      makeCollider('col:b', 'part:b', { kind: 'sphere', radiusM: 0.15 }, { restitution: 0.6 }),
      makeCollider('col:c', 'part:c', { kind: 'sphere', radiusM: 0.18 }, { restitution: 0.5 }),
    ],
  });

  const wDirect = createPhysicsWorld(model, { profile: 'rigid-discrete-v1', fixedStepSeconds: DT, broadPhase: 'direct' });
  const wAabb = createPhysicsWorld(model, { profile: 'rigid-discrete-v1', fixedStepSeconds: DT, broadPhase: 'aabb' });
  try {
    for (let i = 0; i < 80; i++) {
      wDirect.step();
      wAabb.step();
    }
    const sDirect = wDirect.getState();
    const sAabb = wAabb.getState();
    assert.deepEqual(sDirect.bodies, sAabb.bodies);
    assert.deepEqual(sDirect.contacts, sAabb.contacts);
    assert.deepEqual(sDirect.events, sAabb.events);
  } finally {
    wDirect.dispose();
    wAabb.dispose();
  }
});

test('oracle: collision filter bitmasks isolate non-matching layers while colliding matching layers (rigid-large-v1)', () => {
  const model = makeModel({
    gravityMps2: [0, 0, 0],
    bodies: [
      // Layer 1 (cat=1, mask=1) passes straight through Layer 2 (cat=2, mask=2)
      dynamicBody('part:ghostA', { massKg: 1, positionM: [-0.3, 0, 0], velocityMps: [2, 0, 0] }),
      dynamicBody('part:ghostB', { massKg: 1, positionM: [0.3, 0, 0], velocityMps: [-2, 0, 0] }),
      // Layer 4 (cat=4, mask=4) collides head-on
      dynamicBody('part:solidA', { massKg: 1, positionM: [-0.3, 2, 0], velocityMps: [2, 0, 0] }),
      dynamicBody('part:solidB', { massKg: 1, positionM: [0.3, 2, 0], velocityMps: [-2, 0, 0] }),
    ],
    colliders: [
      makeCollider('col:ghostA', 'part:ghostA', { kind: 'sphere', radiusM: 0.1 }, { restitution: 1, filter: { categoryBits: 1, maskBits: 1 } }),
      makeCollider('col:ghostB', 'part:ghostB', { kind: 'sphere', radiusM: 0.1 }, { restitution: 1, filter: { categoryBits: 2, maskBits: 2 } }),
      makeCollider('col:solidA', 'part:solidA', { kind: 'sphere', radiusM: 0.1 }, { restitution: 1, filter: { categoryBits: 4, maskBits: 4 } }),
      makeCollider('col:solidB', 'part:solidB', { kind: 'sphere', radiusM: 0.1 }, { restitution: 1, filter: { categoryBits: 4, maskBits: 4 } }),
    ],
  });
  const world = createPhysicsWorld(model, { profile: 'rigid-large-v1', fixedStepSeconds: DT, broadPhase: 'aabb' });
  try {
    for (let i = 0; i < 40; i++) world.step();
    const st = world.getState();
    const ghostA = bodyById(st, 'part:ghostA');
    const ghostB = bodyById(st, 'part:ghostB');
    const solidA = bodyById(st, 'part:solidA');
    const solidB = bodyById(st, 'part:solidB');
    // Ghosts passed right through unchanged:
    near(ghostA.velocityMps[0], 2.0, 1e-12, 'ghostA velocity unchanged');
    near(ghostB.velocityMps[0], -2.0, 1e-12, 'ghostB velocity unchanged');
    assert.ok(ghostA.positionM[0] > 0.2 && ghostB.positionM[0] < -0.2);
    // Solids bounced back:
    assert.ok(solidA.velocityMps[0] < -1.5 && solidB.velocityMps[0] > 1.5);
  } finally {
    world.dispose();
  }
});

test('oracle: static sensor emits begin -> stay -> end events without imparting momentum', () => {
  const world = createPhysicsWorld(
    makeModel({
      gravityMps2: [0, 0, 0],
      bodies: [
        staticBody('fixture:gate', { positionM: [0, 0, 0] }),
        dynamicBody('part:probe', { massKg: 1, positionM: [-0.5, 0, 0], velocityMps: [2.0, 0, 0] }),
      ],
      colliders: [
        makeCollider('col:gate', 'fixture:gate', { kind: 'box', halfExtentsM: [0.1, 0.5, 0.5] }, { sensor: true }),
        makeCollider('col:probe', 'part:probe', { kind: 'sphere', radiusM: 0.1 }),
      ],
    }),
    BASE_OPTIONS,
  );
  try {
    const phases = [];
    for (let i = 0; i < 80; i++) {
      const st = world.step();
      for (const ev of st.events) {
        if (ev.kind === 'sensor') phases.push(ev.phase);
      }
      assert.equal(st.contacts.length, 0, 'sensor must produce zero physical contacts');
    }
    assert.equal(phases[0], 'begin');
    assert.ok(phases.includes('stay'));
    assert.equal(phases[phases.length - 1], 'end');
    const probe = bodyById(world.getState(), 'part:probe');
    near(probe.velocityMps[0], 2.0, 1e-12, 'sensor imparts zero impulse');
    near(probe.positionM[0], -0.5 + 80 * DT * 2.0, 1e-12, 'probe passes unperturbed');
  } finally {
    world.dispose();
  }
});

test('oracle: CCD prevents fast sphere tunneling through thin static wall and reports exact toiFraction', () => {
  // Wall spans X in [0.99, 1.01] (thickness 2cm). Sphere r=0.05 starts at X=0.7 with vx=40 m/s (0.333m/step >> wall thickness!).
  // Contact face is at X = 0.99 - 0.05 = 0.94, distance = 0.24 m; step displacement = 40/120 = 1/3 m -> toi = 0.24 / (1/3) = 0.72.
  const world = createPhysicsWorld(
    makeModel({
      gravityMps2: [0, 0, 0],
      bodies: [
        staticBody('fixture:thinwall', { positionM: [1.0, 0, 0] }),
        dynamicBody('part:bullet', { massKg: 0.5, positionM: [0.7, 0, 0], velocityMps: [40, 0, 0] }),
      ],
      colliders: [
        makeCollider('col:thinwall', 'fixture:thinwall', { kind: 'box', halfExtentsM: [0.01, 2, 2] }, { restitution: 0.5 }),
        makeCollider('col:bullet', 'part:bullet', { kind: 'sphere', radiusM: 0.05 }, { restitution: 0.5, ccd: true }),
      ],
    }),
    BASE_OPTIONS,
  );
  try {
    const st = world.step();
    assert.equal(st.ccdHits.length, 1, 'CCD must detect high-speed wall hit');
    assert.equal(st.ccdHits[0].bodyId, 'part:bullet');
    near(st.ccdHits[0].toiFraction, 0.72, 1e-3, 'exact analytical toiFraction');
    near(st.ccdHits[0].normalFixtureToBody[0], -1, 1e-6, 'wall normal points -X');
    const bullet = bodyById(st, 'part:bullet');
    assert.ok(bullet.positionM[0] <= 0.99, `CCD bullet must not tunnel past wall (x=${bullet.positionM[0]})`);
    assert.ok(bullet.velocityMps[0] < 0, `CCD bullet must rebound (vx=${bullet.velocityMps[0]})`);
  } finally {
    world.dispose();
  }
});

test('oracle: sleep/wake lifecycle puts resting body to sleep in rigid-large-v1 and wakes it cleanly on external impulse', () => {
  const world = createPhysicsWorld(
    makeModel({
      gravityMps2: [0, -9.81, 0],
      bodies: [
        staticBody('fixture:floor', { positionM: [0, -0.5, 0] }),
        dynamicBody('part:stone', { massKg: 1, positionM: [0, 0.1, 0] }),
      ],
      colliders: [
        makeCollider('col:floor', 'fixture:floor', { kind: 'box', halfExtentsM: [5, 0.5, 5] }, { staticFriction: 0.8, dynamicFriction: 0.8 }),
        makeCollider('col:stone', 'part:stone', { kind: 'sphere', radiusM: 0.1 }, { staticFriction: 0.8, dynamicFriction: 0.8 }),
      ],
    }),
    { profile: 'rigid-large-v1', fixedStepSeconds: DT, broadPhase: 'aabb' },
  );
  try {
    let slept = false;
    for (let i = 0; i < 120; i++) {
      const st = world.step();
      if (bodyById(st, 'part:stone').sleeping) {
        slept = true;
        break;
      }
    }
    assert.equal(slept, true, 'resting body must enter sleep state in rigid-large-v1');

    const woken = world.step([{ kind: 'impulse', bodyId: 'part:stone', impulseNs: [0, 3.0, 0] }]);
    const stone = bodyById(woken, 'part:stone');
    assert.equal(stone.sleeping, false, 'impulse must wake sleeping body');
    assert.ok(stone.velocityMps[1] > 2.0, `woken body should lift upward (vy=${stone.velocityMps[1]})`);
  } finally {
    world.dispose();
  }
});

test('oracle: raycast and overlap-sphere queries return exact closest hit distance and respect includeSensors flag', () => {
  const world = createPhysicsWorld(
    makeModel({
      gravityMps2: [0, 0, 0],
      bodies: [
        staticBody('fixture:sensorZone', { positionM: [1.0, 0, 0] }),
        staticBody('fixture:nearBox', { positionM: [2.0, 0, 0] }),
        dynamicBody('part:farBall', { massKg: 1, positionM: [4.0, 0, 0] }),
      ],
      colliders: [
        makeCollider('col:sensorZone', 'fixture:sensorZone', { kind: 'box', halfExtentsM: [0.2, 0.5, 0.5] }, { sensor: true }),
        makeCollider('col:nearBox', 'fixture:nearBox', { kind: 'box', halfExtentsM: [0.25, 0.5, 0.5] }),
        makeCollider('col:farBall', 'part:farBall', { kind: 'sphere', radiusM: 0.3 }),
      ],
    }),
    BASE_OPTIONS,
  );
  try {
    // Ray along +X from origin: hits sensor at x=0.8 (dist=0.8), nearBox at x=1.75 (dist=1.75)
    const rayNoSensor = world.query({ kind: 'raycast', originM: [0, 0, 0], direction: [1, 0, 0], maxDistanceM: 10, includeSensors: false });
    assert.equal(rayNoSensor.kind, 'raycast');
    assert.equal(rayNoSensor.hit?.colliderId, 'col:nearBox');
    near(rayNoSensor.hit.distanceM, 1.75, 1e-9, 'raycast skips sensor and hits nearBox front face');

    const rayWithSensor = world.query({ kind: 'raycast', originM: [0, 0, 0], direction: [1, 0, 0], maxDistanceM: 10, includeSensors: true });
    assert.equal(rayWithSensor.hit?.colliderId, 'col:sensorZone');
    near(rayWithSensor.hit.distanceM, 0.8, 1e-9, 'raycast includes sensor when enabled');

    const rayMiss = world.query({ kind: 'raycast', originM: [0, 5, 0], direction: [1, 0, 0], maxDistanceM: 10, includeSensors: true });
    assert.equal(rayMiss.hit, null);

    const overlapNoSensor = world.query({ kind: 'overlap-sphere', centerM: [1.5, 0, 0], radiusM: 0.5, includeSensors: false });
    assert.deepEqual(overlapNoSensor.colliderIds, ['col:nearBox']);

    const overlapWithSensor = world.query({ kind: 'overlap-sphere', centerM: [1.5, 0, 0], radiusM: 0.5, includeSensors: true });
    assert.deepEqual([...overlapWithSensor.colliderIds].sort(), ['col:nearBox', 'col:sensorZone']);
  } finally {
    world.dispose();
  }
});

test('oracle: 8-cube stationary tower (rigid-stationary-cube-stack-v1) remains upright and settled over 180 steps', () => {
  const bodies = [staticBody('fixture:floor', { positionM: [0, -0.1, 0] })];
  const colliders = [
    makeCollider('col:floor', 'fixture:floor', { kind: 'box', halfExtentsM: [2, 0.1, 2] }, { staticFriction: 1, dynamicFriction: 0.7 }),
  ];
  for (let i = 0; i < 8; i++) {
    const id = `part:cube${i}`;
    bodies.push(dynamicBody(id, { massKg: 1, positionM: [0, 0.25 + i * 0.5, 0] }));
    colliders.push(
      makeCollider(`col:cube${i}`, id, { kind: 'box', halfExtentsM: [0.25, 0.25, 0.25] }, { staticFriction: 1, dynamicFriction: 0.7 }),
    );
  }
  const world = createPhysicsWorld(
    makeModel({ gravityMps2: [0, -9.81, 0], bodies, colliders }),
    { profile: 'rigid-stationary-cube-stack-v1', fixedStepSeconds: DT, broadPhase: 'direct' },
  );
  try {
    for (let s = 0; s < 180; s++) world.step();
    const st = world.getState();
    for (let i = 0; i < 8; i++) {
      const cube = bodyById(st, `part:cube${i}`);
      near(cube.positionM[0], 0, 1e-3, `cube${i} lateral x drift`);
      near(cube.positionM[2], 0, 1e-3, `cube${i} lateral z drift`);
      near(cube.positionM[1], 0.25 + i * 0.5, 5e-3, `cube${i} vertical stack height`);
      assert.ok(Math.hypot(...cube.velocityMps) < 0.05, `cube${i} speed=${Math.hypot(...cube.velocityMps)}`);
    }
  } finally {
    world.dispose();
  }
});
