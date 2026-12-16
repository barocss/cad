import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhysicsWorld } from '../src/index.js';

test('#4532 sliding box on flat floor with Coulomb friction dissipates energy monotonically and settles without levitation', () => {
  const m = 2;
  const g = 9.81;
  const v0 = 4.0;
  const mu = 0.25;
  const inertia = m / 6;

  for (const profile of ['rigid-discrete-v1', 'rigid-persistent-box-v1'] as const) {
    const world = createPhysicsWorld(
      {
        format: 'barocss-physics-model',
        version: 1,
        revision: `fric_energy_${profile}`,
        frame: { id: 'world', basis: 'right-handed-xyz', rotation: 'local-to-world-xyzw' },
        units: { length: 'm', mass: 'kg', time: 's', angle: 'rad' },
        gravityMps2: [0, -g, 0],
        bodies: [
          { id: 'floor', kind: 'static', initial: { positionM: [0, -0.5, 0], orientationXYZW: [0, 0, 0, 1] } },
          {
            id: 'slider',
            kind: 'dynamic',
            massKg: m,
            inertia: { kind: 'primitive-com', about: 'com', frame: 'body-local' },
            initial: {
              positionM: [0, 0.5, 0],
              orientationXYZW: [0, 0, 0, 1],
              velocityMps: [v0, 0, 0],
              angularVelocityRadps: [0, 0, 0],
            },
          },
        ],
        colliders: [
          {
            id: 'cf',
            bodyId: 'floor',
            geometry: { kind: 'box', halfExtentsM: [50, 0.5, 50] },
            local: { positionM: [0, 0, 0], orientationXYZW: [0, 0, 0, 1] },
            material: { restitution: 0, friction: { static: mu, dynamic: mu } },
            sensor: false,
            ccd: false,
            filter: { categoryBits: 1, maskBits: 65535 },
          },
          {
            id: 'cs',
            bodyId: 'slider',
            geometry: { kind: 'box', halfExtentsM: [0.5, 0.5, 0.5] },
            local: { positionM: [0, 0, 0], orientationXYZW: [0, 0, 0, 1] },
            material: { restitution: 0, friction: { static: mu, dynamic: mu } },
            sensor: false,
            ccd: false,
            filter: { categoryBits: 1, maskBits: 65535 },
          },
        ],
        joints: [],
        cloths: [],
        fluids: [],
        sourceBindings: [],
      },
      { profile, fixedStepSeconds: 1 / 240, broadPhase: 'direct' },
    );

    const E0 = 0.5 * m * v0 * v0 + m * g * 0.5;
    let maxE = E0;
    for (let i = 0; i < 480; i++) {
      world.step();
      const b = world.getState().bodies[1];
      const v2 = b.velocityMps[0] ** 2 + b.velocityMps[1] ** 2 + b.velocityMps[2] ** 2;
      const w2 = b.angularVelocityRadps[0] ** 2 + b.angularVelocityRadps[1] ** 2 + b.angularVelocityRadps[2] ** 2;
      const E = 0.5 * m * v2 + 0.5 * inertia * w2 + m * g * b.positionM[1];
      if (E > maxE) maxE = E;
      if (i === 239) {
        assert.ok(E < E0 * 0.6, `${profile} t=1s energy must decrease (got ${E.toFixed(2)} vs E0=${E0.toFixed(2)})`);
        assert.ok(Math.abs(b.positionM[1] - 0.5) < 0.02, `${profile} t=1s must stay on floor (y=${b.positionM[1]})`);
      }
    }
    const finalBody = world.getState().bodies[1];
    assert.ok(maxE <= E0 + 0.05, `${profile} peak mechanical energy ${maxE.toFixed(3)} exceeded initial ${E0.toFixed(3)}`);
    assert.ok(Math.abs(finalBody.positionM[0] - 3.262) < 0.15, `${profile} stopping x=${finalBody.positionM[0]} near 3.262 m`);
    assert.ok(Math.abs(finalBody.positionM[1] - 0.5) < 0.02, `${profile} resting y=${finalBody.positionM[1]} near 0.5 m`);
    assert.ok(Math.abs(finalBody.velocityMps[0]) < 0.05, `${profile} resting vx=${finalBody.velocityMps[0]} near 0`);
    assert.ok(Math.abs(finalBody.velocityMps[1]) < 0.05, `${profile} resting vy=${finalBody.velocityMps[1]} near 0`);
    world.dispose();
  }
});
