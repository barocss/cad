import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeRobotSelfCollisionAndTorque,
  parseUrdfXml,
  solveForwardKinematics,
} from '../src/index.ts';

test('#4515: cyclic URDF joint graphs are rejected cleanly without BFS infinite loop or OOM', () => {
  const selfLoop = parseUrdfXml(
    '<robot name="r"><link name="a"/><joint name="j" type="revolute"><parent link="a"/><child link="a"/><axis xyz="0 0 1"/></joint></robot>',
  );
  const t0 = performance.now();
  assert.throws(() => solveForwardKinematics(selfLoop, { j: 0.5 }), /Kinematic cycle/i);
  assert.throws(() => analyzeRobotSelfCollisionAndTorque(selfLoop, { j: 0.5 }), /Kinematic cycle/i);
  assert.ok(performance.now() - t0 < 500);

  const twoCycle = parseUrdfXml(
    '<robot name="r2"><link name="a"/><link name="b"/><joint name="j1" type="revolute"><parent link="a"/><child link="b"/><axis xyz="0 0 1"/></joint><joint name="j2" type="revolute"><parent link="b"/><child link="a"/><axis xyz="0 0 1"/></joint></robot>',
  );
  assert.throws(() => solveForwardKinematics(twoCycle, { j1: 0.1, j2: 0.2 }), /Kinematic cycle/i);
  assert.throws(() => analyzeRobotSelfCollisionAndTorque(twoCycle, { j1: 0.1, j2: 0.2 }), /Kinematic cycle/i);
});
