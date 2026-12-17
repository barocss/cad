import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { Robot } from '../src/api';
import type { StudioDoc } from '../src/engine/doc';
import { readMjcf } from '../src/robot/mjcfCheck';
import { readUrdf } from '../src/robot/urdfCheck';

const CASES = resolve(import.meta.dirname, '../../barocss-cad/conformance/rm');
const arm6r = (): StudioDoc => JSON.parse(readFileSync(join(CASES, 'arm-6r', 'robot.bcad'), 'utf8'));

test('Robot.mjcf keeps passive default and exports explicit damping/armature/frictionloss/actuators when requested (#3720)', () => {
  const r = new Robot(arm6r());
  const joints = r.joints().joints;
  assert.ok(joints.length >= 3);
  const [j0, j1, j2] = joints.map(j => j.key);

  // 1. Default export remains strictly passive
  const passive = r.mjcf('arm_passive');
  assert.deepEqual(passive.check, []);
  assert.match(passive.mjcf, /a passive model \(no damping, friction or actuators\)/);
  assert.doesNotMatch(passive.mjcf, /<actuator>/);
  assert.doesNotMatch(passive.mjcf, /\bdamping=/);
  assert.doesNotMatch(passive.mjcf, /\barmature=/);
  assert.doesNotMatch(passive.mjcf, /\bfrictionloss=/);
  const parsedPassive = readMjcf(passive.mjcf, new Set(passive.files.map(f => f.path)));
  assert.deepEqual(parsedPassive.issues, []);
  assert.equal(parsedPassive.model?.actuators, undefined);

  // 2. Actuated + damped export via Robot.mjcf(name, options)
  const actuated = r.mjcf('arm_ctrl', {
    defaultDamping: 0.4,
    defaultArmature: 0.02,
    defaultFrictionloss: 0.05,
    defaultActuatorKind: 'motor',
    jointControls: {
      [j0]: { damping: 1.2, armature: 0.08, frictionloss: 0.1, actuatorKind: 'position', kp: 120, gear: 1, ctrlRange: [-2.5, 2.5] },
      [j1]: { actuatorKind: 'velocity', kv: 15, gear: 2, ctrlRange: [-4, 4] },
      [j2]: { actuatorKind: 'motor', gear: 10, ctrlRange: [-50, 50] },
    },
  });
  assert.deepEqual(actuated.check, []);
  assert.match(actuated.mjcf, /explicit joint dynamics\/actuators exported from options/);
  assert.match(actuated.mjcf, /<actuator>/);

  const parsedAct = readMjcf(actuated.mjcf, new Set(actuated.files.map(f => f.path)));
  assert.deepEqual(parsedAct.issues, []);
  assert.ok(parsedAct.model);
  assert.equal(parsedAct.model.actuators?.length, joints.length);

  const actByKind = new Map(parsedAct.model.actuators!.map(a => [a.name, a]));
  const bodyByJoint = new Map(
    parsedAct.model.bodies.filter(b => b.joint).map(b => [b.joint!.name, b.joint!]),
  );
  // Every moving joint has damping, armature, frictionloss populated
  for (const j of bodyByJoint.values()) {
    assert.ok(j.damping !== undefined && j.damping > 0);
    assert.ok(j.armature !== undefined && j.armature > 0);
    assert.ok(j.frictionloss !== undefined && j.frictionloss > 0);
  }
  const hasPos = [...actByKind.values()].some(a => a.kind === 'position' && a.kp === 120 && a.ctrlRange?.[0] === -2.5 && a.ctrlRange?.[1] === 2.5);
  const hasVel = [...actByKind.values()].some(a => a.kind === 'velocity' && a.kv === 15 && a.gear === 2);
  const hasMot = [...actByKind.values()].some(a => a.kind === 'motor' && a.gear === 10 && a.ctrlRange?.[1] === 50);
  assert.ok(hasPos, 'Expected position actuator with kp=120 and ctrlRange=[-2.5, 2.5]');
  assert.ok(hasVel, 'Expected velocity actuator with kv=15 and gear=2');
  assert.ok(hasMot, 'Expected motor actuator with gear=10 and ctrlRange=[-50, 50]');
});

test('Robot.urdf keeps passive default and exports explicit dynamics and transmissions when requested (#3720)', () => {
  const r = new Robot(arm6r());
  const joints = r.joints().joints;
  const [j0, j1] = joints.map(j => j.key);

  const passive = r.urdf('arm_passive');
  assert.deepEqual(passive.check, []);
  assert.doesNotMatch(passive.urdf, /<dynamics\b/);
  assert.doesNotMatch(passive.urdf, /<transmission\b/);

  const actuated = r.urdf('arm_ctrl', {
    defaultDamping: 0.3,
    defaultFriction: 0.05,
    defaultActuatorKind: 'motor',
    defaultMechanicalReduction: 50,
    jointControls: {
      [j0]: { damping: 0.9, friction: 0.12, actuatorKind: 'position', mechanicalReduction: 100 },
      [j1]: { actuatorKind: 'velocity', mechanicalReduction: 80 },
    },
  });
  assert.deepEqual(actuated.check, []);
  const parsed = readUrdf(actuated.urdf, new Set(actuated.files.map(f => f.path)));
  assert.deepEqual(parsed.issues, []);
  assert.ok(parsed.model);
  assert.equal(parsed.model.transmissions?.length, joints.length);
  assert.ok(parsed.model.transmissions!.some(t => t.actuatorKind === 'position' && t.mechanicalReduction === 100));
  assert.ok(parsed.model.transmissions!.some(t => t.actuatorKind === 'velocity' && t.mechanicalReduction === 80));
  assert.ok(parsed.model.transmissions!.some(t => t.actuatorKind === 'motor' && t.mechanicalReduction === 50));
  assert.ok(parsed.model.joints.some(j => j.dynamics?.damping === 0.9 && j.dynamics?.friction === 0.12));
});

test('Robot.mjcf and Robot.urdf refuse invalid negative, zero, non-finite, or inverted control options (#3720)', () => {
  const r = new Robot(arm6r());
  const j0 = r.joints().joints[0].key;

  assert.throws(() => r.mjcf('bad', { defaultDamping: -0.1 }), /CONTROL_OPTION_INVALID/);
  assert.throws(() => r.mjcf('bad', { defaultArmature: Number.NaN }), /CONTROL_OPTION_INVALID/);
  assert.throws(() => r.mjcf('bad', { defaultFrictionloss: Number.POSITIVE_INFINITY }), /CONTROL_OPTION_INVALID/);
  assert.throws(() => r.mjcf('bad', { jointControls: { [j0]: { actuatorKind: 'position', kp: -5 } } }), /CONTROL_OPTION_INVALID/);
  assert.throws(() => r.mjcf('bad', { jointControls: { [j0]: { actuatorKind: 'motor', gear: 0 } } }), /CONTROL_OPTION_INVALID/);
  assert.throws(() => r.mjcf('bad', { jointControls: { [j0]: { actuatorKind: 'motor', ctrlRange: [5, -5] } } }), /CONTROL_OPTION_INVALID/);

  assert.throws(() => r.urdf('bad', { defaultDamping: -1 }), /CONTROL_OPTION_INVALID/);
  assert.throws(() => r.urdf('bad', { defaultFriction: Number.NaN }), /CONTROL_OPTION_INVALID/);
  assert.throws(() => r.urdf('bad', { defaultMechanicalReduction: 0 }), /CONTROL_OPTION_INVALID/);
  assert.throws(() => r.urdf('bad', { jointControls: { [j0]: { mechanicalReduction: Number.POSITIVE_INFINITY } } }), /CONTROL_OPTION_INVALID/);
});
