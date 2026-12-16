import test from 'node:test';
import assert from 'node:assert/strict';
import {
  solveForwardKinematics,
  generateFiveAxisSwarfToolpath,
  analyzeToleranceStackUp1D,
} from '../src/index.ts';

test('#4275: solveForwardKinematics, generateFiveAxisSwarfToolpath, and analyzeToleranceStackUp1D reject invalid inputs', () => {
  const zeroAxisRobot = {
    name: 'arm',
    links: [{ name: 'base' }, { name: 'ee' }],
    joints: [{
      name: 'j1',
      type: 'revolute',
      parent: 'base',
      child: 'ee',
      origin: { xyz: [100, 0, 0], rpy: [0, 0, 0] },
      axis: [0, 0, 0],
      limit: { lower: -Math.PI, upper: Math.PI },
    }],
  };
  assert.throws(() => solveForwardKinematics(zeroAxisRobot, { j1: 1.0 }), RangeError);

  const validRobot = {
    ...zeroAxisRobot,
    joints: [{ ...zeroAxisRobot.joints[0], axis: [0, 0, 1] }],
  };
  assert.throws(() => solveForwardKinematics(validRobot, { j1: NaN }), RangeError);
  assert.throws(() => solveForwardKinematics(validRobot, { j1: Infinity }), RangeError);

  const curve = [[0, 0, 0], [50, 0, 0]];
  assert.throws(() => generateFiveAxisSwarfToolpath(curve, curve, { toolLengthMM: 60 }), RangeError);
  assert.throws(() => generateFiveAxisSwarfToolpath(curve, [[0, 0, 30], [50, 0, 30]], { toolLengthMM: -60 }), RangeError);
  assert.throws(() => generateFiveAxisSwarfToolpath(curve, [[0, 0, 30], [50, 0, 30]], { feedMMPerMin: 0 }), RangeError);

  assert.throws(
    () =>
      analyzeToleranceStackUp1D(
        [{ id: 'A', nominal: 10, plusTol: 0.1, minusTol: 0.1, sensitivity: 1 }],
        { spec: { lsl: 12, usl: 8 } },
      ),
    RangeError,
  );
});
