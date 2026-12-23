import test from 'node:test';
import assert from 'node:assert/strict';
import { forwardKinematics, type Motion } from '../src/robot/fk';
import { IK_ANGLE_TOL_RAD, IK_POSITION_TOL_M, jacobianConditioning, solveIk } from '../src/robot/ik';
import { scaleSegmentForTorque, scaleSegmentsForTorque, timeSegments } from '../src/robot/ccd';
import { at, onSegment } from '../src/robot/profile';
import type { Joint, JointTree } from '../src/robot/joints';

function makeSixDofArm(): JointTree {
  const joints: Joint[] = [
    { key: 'j1', type: 'revolute', parent: 'base', child: 'l1', origin: [0, 0, 100], axis: [0, 0, 1], limit: { lower: -Math.PI, upper: Math.PI }, mates: [] },
    { key: 'j2', type: 'revolute', parent: 'l1', child: 'l2', origin: [0, 0, 100], axis: [0, 1, 0], limit: { lower: -Math.PI, upper: Math.PI }, mates: [] },
    { key: 'j3', type: 'revolute', parent: 'l2', child: 'l3', origin: [400, 0, 100], axis: [0, 1, 0], limit: { lower: -Math.PI, upper: Math.PI }, mates: [] },
    { key: 'j4', type: 'revolute', parent: 'l3', child: 'l4', origin: [750, 0, 100], axis: [1, 0, 0], limit: { lower: -2 * Math.PI, upper: 2 * Math.PI }, mates: [] },
    { key: 'j5', type: 'revolute', parent: 'l4', child: 'l5', origin: [750, 0, 100], axis: [0, 1, 0], limit: { lower: -2 * Math.PI, upper: 2 * Math.PI }, mates: [] },
    { key: 'j6', type: 'revolute', parent: 'l5', child: 'ee', origin: [750, 0, 100], axis: [1, 0, 0], limit: { lower: -2 * Math.PI, upper: 2 * Math.PI }, mates: [] },
  ];
  return {
    version: 1,
    base: 'base',
    links: [
      { id: 'base', part: 'base', name: 'base' },
      { id: 'l1', part: 'l1', name: 'l1' },
      { id: 'l2', part: 'l2', name: 'l2' },
      { id: 'l3', part: 'l3', name: 'l3' },
      { id: 'l4', part: 'l4', name: 'l4' },
      { id: 'l5', part: 'l5', name: 'l5' },
      { id: 'ee', part: 'ee', name: 'ee' },
    ],
    joints,
    loops: [],
    couplings: [],
  };
}

function makeMimicLimitedArm(mimicMult: number, mimicOffset: number, followerLower: number, followerUpper: number): JointTree {
  const joints: Joint[] = [
    { key: 'j1', type: 'revolute', parent: 'base', child: 'l1', origin: [0, 0, 0], axis: [0, 0, 1], limit: { lower: -2.0, upper: 2.0 }, mates: [] },
    {
      key: 'j2',
      type: 'revolute',
      parent: 'l1',
      child: 'l2',
      origin: [300, 0, 0],
      axis: [0, 0, 1],
      limit: { lower: followerLower, upper: followerUpper },
      mimic: { joint: 'j1', multiplier: mimicMult, offset: mimicOffset },
      mates: [],
    },
    { key: 'j3', type: 'revolute', parent: 'l2', child: 'ee', origin: [600, 0, 0], axis: [0, 0, 1], limit: { lower: -2.5, upper: 2.5 }, mates: [] },
  ];
  return {
    version: 1,
    base: 'base',
    links: [
      { id: 'base', part: 'base', name: 'base' },
      { id: 'l1', part: 'l1', name: 'l1' },
      { id: 'l2', part: 'l2', name: 'l2' },
      { id: 'ee', part: 'ee', name: 'ee' },
    ],
    joints,
    loops: [],
    couplings: [],
  };
}

function rotAxisAngle(axis: readonly [number, number, number], theta: number): Float64Array {
  const n = Math.hypot(axis[0], axis[1], axis[2]);
  const ax = axis[0] / n;
  const ay = axis[1] / n;
  const az = axis[2] / n;
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const t = 1 - c;
  return Float64Array.from([
    t * ax * ax + c, t * ax * ay - s * az, t * ax * az + s * ay,
    t * ax * ay + s * az, t * ay * ay + c, t * ay * az - s * ax,
    t * ax * az - s * ay, t * ay * az + s * ax, t * az * az + c,
  ]);
}

function rotMul(a: Float64Array, b: Float64Array): Float64Array {
  const out = new Float64Array(9);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      out[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
    }
  }
  return out;
}

function matVec(r: Float64Array, v: readonly number[]): [number, number, number] {
  return [
    r[0] * v[0] + r[1] * v[1] + r[2] * v[2],
    r[3] * v[0] + r[4] * v[1] + r[5] * v[2],
    r[6] * v[0] + r[7] * v[1] + r[8] * v[2],
  ];
}

test('half-turn (theta -> pi) rotation error converges smoothly with zero 2*pi flip', () => {
  const tree = makeSixDofArm();
  const tool: readonly [number, number, number] = [750, 0, 100];
  const baseQ = { j1: 0.2, j2: 0.4, j3: -0.6, j4: 0.1, j5: 0.5, j6: -0.2 };
  const basePose = forwardKinematics(tree, baseQ).motions.get('ee')!;
  const bRotTool = matVec(basePose.R, tool);
  const xWorld: readonly [number, number, number] = [
    bRotTool[0] + basePose.t[0],
    bRotTool[1] + basePose.t[1],
    bRotTool[2] + basePose.t[2],
  ];
  const axes: readonly [number, number, number][] = [
    [-1, 0, 0],
    [-1, 1, 0],
    [0, -1, 1],
  ];
  const epsilons = [1.2e-4, 0.8e-4, 1.1e-6, 0.9e-6, 0];

  for (const axis of axes) {
    let prevQ: Record<string, number> | null = null;
    for (const eps of epsilons) {
      const targetR = rotMul(rotAxisAngle(axis, Math.PI - eps), basePose.R);
      const tRotTool = matVec(targetR, tool);
      const targetT = Float64Array.from([
        xWorld[0] - tRotTool[0],
        xWorld[1] - tRotTool[1],
        xWorld[2] - tRotTool[2],
      ]);
      const motion: Motion = { R: targetR, t: targetT };

      // Cold start from baseQ (initial orientation error is pi - eps).
      const coldRes = solveIk(tree, { link: 'ee', motion, tool, mode: 'pose' }, baseQ);
      assert.equal(coldRes.reached, true, `cold start axis=${axis.join(',')} eps=${eps} did not reach target`);
      assert.ok(coldRes.errorM <= IK_POSITION_TOL_M, `cold position error ${coldRes.errorM} exceeded tolerance`);
      assert.ok(coldRes.errorRad <= IK_ANGLE_TOL_RAD, `cold angle error ${coldRes.errorRad} exceeded tolerance`);

      // Warm-start continuation crossing s = 1e-4 and s = 1e-6 thresholds.
      const res = solveIk(tree, { link: 'ee', motion, tool, mode: 'pose' }, prevQ ?? baseQ);
      assert.equal(res.reached, true, `warm start axis=${axis.join(',')} eps=${eps} did not reach target`);
      assert.ok(res.errorM <= IK_POSITION_TOL_M, `position error ${res.errorM} exceeded tolerance`);
      assert.ok(res.errorRad <= IK_ANGLE_TOL_RAD, `angle error ${res.errorRad} exceeded tolerance`);
      if (prevQ) {
        for (const key of Object.keys(res.q)) {
          assert.ok(Number.isFinite(res.q[key]), `non-finite joint value for ${key}`);
          assert.ok(Math.abs(res.q[key] - prevQ[key]) < 0.05, `discontinuous jump on ${key} for axis=${axis.join(',')} eps=${eps}`);
        }
      }
      prevQ = res.q;
    }
  }
});

test('singularity damping bounds steps and effective mimic follower limits are enforced', () => {
  const arm = makeSixDofArm();
  const singularQ = { j1: 0, j2: 0, j3: 1e-8, j4: 0, j5: 0, j6: 0 };
  const cond = jacobianConditioning(arm, 'ee', singularQ, [750, 0, 100], 'pose');
  assert.equal(cond.singular, true);

  const fkSing = forwardKinematics(arm, singularQ).motions.get('ee')!;
  const slightlyOut: Motion = { R: Float64Array.from(fkSing.R), t: Float64Array.from([fkSing.t[0] + 5, fkSing.t[1], fkSing.t[2]]) };
  const singRes = solveIk(arm, { link: 'ee', motion: slightlyOut, tool: [750, 0, 100], mode: 'pose' }, singularQ);
  for (const [k, v] of Object.entries(singRes.q)) {
    const lim = k === 'j4' || k === 'j5' || k === 'j6' ? 2 * Math.PI : Math.PI;
    assert.ok(Number.isFinite(v), 'near-singular solve produced non-finite joint value');
    assert.ok(Math.abs(v) <= lim + 1e-12, `near-singular solve violated limit on ${k}: ${v}`);
  }

  // Symmetric positive mimic: |q_f| <= 0.3 with mult = 2.0 => |q_r| <= 0.15.
  const posTree = makeMimicLimitedArm(2.0, 0.0, -0.3, 0.3);
  const posTarget = forwardKinematics(posTree, { j1: 0.15, j3: 0.4 }).motions.get('ee')!;
  const posRes = solveIk(posTree, { link: 'ee', motion: posTarget, tool: [600, 0, 0], mode: 'position' }, { j1: 1.5, j3: 0 });
  assert.ok(Math.abs(posRes.q.j1) <= 0.15 + 1e-12, `positive mimic root violated bound: ${posRes.q.j1}`);
  const posFollower = 2.0 * posRes.q.j1;
  assert.ok(Math.abs(posFollower) <= 0.3 + 1e-12, `positive mimic follower violated bound: ${posFollower}`);

  // Asymmetric negative mimic: q_f = -1.5 * q_r + 0.1 in [-0.2, 0.4] => q_r in [-0.2, 0.2].
  const negTree = makeMimicLimitedArm(-1.5, 0.1, -0.2, 0.4);
  const negTarget = forwardKinematics(negTree, { j1: -0.2, j3: 0.35 }).motions.get('ee')!;
  const negRes = solveIk(negTree, { link: 'ee', motion: negTarget, tool: [600, 0, 0], mode: 'position' }, { j1: -1.8, j3: 0 });
  assert.ok(negRes.q.j1 >= -0.2 - 1e-12 && negRes.q.j1 <= 0.2 + 1e-12, `negative mimic root violated bound: ${negRes.q.j1}`);
  const negFollower = -1.5 * negRes.q.j1 + 0.1;
  assert.ok(negFollower >= -0.2 - 1e-12 && negFollower <= 0.4 + 1e-12, `negative mimic follower violated bound: ${negFollower}`);
});

test('torque-ratio uniform time-scaling preserves boundaries and scales kinematics exactly', () => {
  const segs = timeSegments(['j1', 'j2'], {
    waypoints: [
      { j1: 0, j2: 0 },
      { j1: 1.2, j2: -0.8 },
      { j1: 0.4, j2: 0.5 },
    ],
    profile: 's-curve',
    limits: {
      j1: { v: 1.5, a: 3.0, j: 12.0 },
      j2: { v: 2.0, a: 4.0, j: 16.0 },
    },
  });

  // peakTorqueRatio = 4 => alpha = 2.
  const scaled0 = scaleSegmentForTorque(segs[0], 4);
  const origP = segs[0].profile!;
  const scaledP = scaled0.profile!;
  assert.ok(Math.abs(scaled0.duration - 2 * segs[0].duration) <= 1e-12);
  assert.ok(Math.abs(scaledP.vPeak - origP.vPeak / 2) <= 1e-12);
  assert.ok(Math.abs(scaledP.aPeak - origP.aPeak / 4) <= 1e-12);
  assert.ok(Math.abs(scaledP.jPeak - origP.jPeak / 8) <= 1e-12);

  // Boundary invariants: q(0)=0, q(T)=1, v(T)=0, a(T)=0.
  const startState = at(scaledP, 0);
  const endState = at(scaledP, scaledP.duration);
  assert.equal(startState.s, 0);
  assert.equal(endState.s, 1);
  assert.equal(endState.v, 0);
  assert.equal(endState.a, 0);

  // Dense interior oracle check against original profile at t / alpha.
  const samples = 200;
  for (let i = 0; i <= samples; i++) {
    const tOrig = (i / samples) * origP.duration;
    const tScaled = tOrig * 2;
    const o = at(origP, tOrig);
    const s = at(scaledP, tScaled);
    assert.ok(Math.abs(s.s - o.s) <= 1e-12);
    assert.ok(Math.abs(s.v - o.v / 2) <= 1e-12);
    assert.ok(Math.abs(s.a - o.a / 4) <= 1e-12);
  }
  for (let i = 0; i < scaledP.segments.length; i++) {
    assert.ok(Math.abs(scaledP.segments[i].j - origP.segments[i].j / 8) <= 1e-12);
    const gEnd = onSegment(scaledP.segments[i], scaledP.segments[i].t1);
    assert.ok(Number.isFinite(gEnd.s) && Number.isFinite(gEnd.v) && Number.isFinite(gEnd.a));
  }

  // Multi-segment cumulative start time propagation & ratio <= 1 passthrough.
  const scaledAll = scaleSegmentsForTorque(segs, [4, 0.5]);
  assert.equal(scaledAll[0].t0, 0);
  assert.ok(Math.abs(scaledAll[1].t0 - scaledAll[0].duration) <= 1e-12);
  assert.ok(Math.abs(scaledAll[1].duration - segs[1].duration) <= 1e-12);

  // Non-finite ratio throws refusal error.
  assert.throws(() => scaleSegmentForTorque(segs[0], Number.NaN), /\[BAD_VALUES\]/);
});
