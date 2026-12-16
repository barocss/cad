import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhysicsWorld } from '../src/index.js';

function runHingeCase(vy0: number, steps: number) {
  const world = createPhysicsWorld(
    {
      format: 'barocss-physics-model',
      version: 1,
      revision: `hinge_${vy0}`,
      frame: { id: 'world', basis: 'right-handed-xyz', rotation: 'local-to-world-xyzw' },
      units: { length: 'm', mass: 'kg', time: 's', angle: 'rad' },
      gravityMps2: [0, -9.81, 0],
      bodies: [
        { id: 'anchor', kind: 'static', initial: { positionM: [0, 2, 0], orientationXYZW: [0, 0, 0, 1] } },
        {
          id: 'arm',
          kind: 'dynamic',
          massKg: 2,
          inertia: { kind: 'primitive-com', about: 'com', frame: 'body-local' },
          initial: {
            positionM: [1, 2, 0],
            orientationXYZW: [0, 0, 0, 1],
            velocityMps: [0, vy0, 0],
            angularVelocityRadps: [0, 0, 0],
          },
        },
      ],
      colliders: [
        {
          id: 'ca',
          bodyId: 'anchor',
          geometry: { kind: 'sphere', radiusM: 0.05 },
          local: { positionM: [0, 0, 0], orientationXYZW: [0, 0, 0, 1] },
          material: { restitution: 0, friction: { static: 0, dynamic: 0 } },
          sensor: true,
          ccd: false,
          filter: { categoryBits: 1, maskBits: 65535 },
        },
        {
          id: 'carm',
          bodyId: 'arm',
          geometry: { kind: 'box', halfExtentsM: [0.8, 0.05, 0.05] },
          local: { positionM: [0, 0, 0], orientationXYZW: [0, 0, 0, 1] },
          material: { restitution: 0, friction: { static: 0, dynamic: 0 } },
          sensor: false,
          ccd: false,
          filter: { categoryBits: 1, maskBits: 65535 },
        },
      ],
      joints: [
        {
          id: 'j1',
          kind: 'hinge',
          bodyAId: 'anchor',
          bodyBId: 'arm',
          anchorALocalM: [0, 0, 0],
          anchorBLocalM: [-1, 0, 0],
          axisWorld: [0, 0, 1],
          limitRad: [-Math.PI / 2, Math.PI / 2],
          motor: null,
        },
      ],
      cloths: [],
      fluids: [],
      sourceBindings: [],
    },
    { profile: 'rigid-discrete-v1', fixedStepSeconds: 1 / 240, broadPhase: 'direct' },
  );
  try {
    let st = world.getState();
    for (let i = 0; i < steps; i++) st = world.step();
    return st;
  } finally {
    world.dispose();
  }
}

test('#4537 static-dynamic hinge couples pivot reaction torque so pendulum swings under gravity and downward impact', () => {
  // 1) Gravity from horizontal rest: swings down to lower stop (-pi/2) within 1.0s
  const stGrav = runHingeCase(0, 240);
  assert.ok(stGrav.joints[0].angleRad! < -1.0, `expected pendulum to swing down under gravity (angle=${stGrav.joints[0].angleRad})`);
  assert.ok(stGrav.bodies[1].positionM[1] < 1.2, `expected arm COM to drop below y=1.2 (y=${stGrav.bodies[1].positionM[1]})`);

  // 2) Downward initial impulse vy0 = -5 m/s: immediate angular speed matches -m*v0*L / (I_zz + m*L^2) ≈ -4.12 rad/s
  const stImp1 = runHingeCase(-5, 1);
  const w0 = stImp1.bodies[1].angularVelocityRadps[2];
  const m = 2;
  const iCom = (m / 12) * (1.6 * 1.6 + 0.1 * 0.1);
  const expectedW0 = (m * (-5 - 9.81 / 240) * 1.0) / (iCom + m * 1.0 * 1.0);
  assert.ok(Math.abs(w0 - expectedW0) < 0.05, `expected step-1 wz ≈ ${expectedW0.toFixed(3)}, got ${w0.toFixed(3)}`);
});
