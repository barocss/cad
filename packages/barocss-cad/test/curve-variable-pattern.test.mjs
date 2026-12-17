import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildCurveVariablePattern,
  evaluateVariablePatternParams,
  sampleCurvePatternFrames,
} from '../src/curve-variable-pattern.ts';

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function len(v) {
  return Math.hypot(v[0], v[1], v[2]);
}

test('sampleCurvePatternFrames emits orthonormal frames along a 3D curved polyline', () => {
  const points = [];
  for (let k = 0; k <= 16; k++) {
    const a = (Math.PI * k) / 16;
    points.push([Math.cos(a) * 50, Math.sin(a) * 50, k * 2]);
  }
  const frames = sampleCurvePatternFrames({ points, count: 5, mode: 'frenet' });
  assert.equal(frames.length, 5);
  assert.equal(frames[0].t, 0);
  assert.equal(frames[4].t, 1);

  for (const frame of frames) {
    assert.ok(Math.abs(len(frame.tangent) - 1) < 1e-6);
    assert.ok(Math.abs(len(frame.normal) - 1) < 1e-6);
    assert.ok(Math.abs(len(frame.binormal) - 1) < 1e-6);
    assert.ok(Math.abs(dot(frame.tangent, frame.normal)) < 1e-6);
    assert.ok(Math.abs(dot(frame.tangent, frame.binormal)) < 1e-6);
    assert.ok(Math.abs(dot(frame.normal, frame.binormal)) < 1e-6);
    assert.equal(frame.matrix4.length, 16);
    assert.equal(frame.matrix4[15], 1);
  }
});

test('sampleCurvePatternFrames aligns normals in surface-normal mode', () => {
  const frames = sampleCurvePatternFrames({
    points: [
      [0, 0, 0],
      [100, 0, 0],
    ],
    count: 3,
    mode: 'surface-normal',
    surfaceNormals: [
      [0, 1, 0],
      [0, 0, 1],
    ],
  });
  assert.equal(frames.length, 3);
  assert.ok(Math.abs(frames[0].normal[1] - 1) < 1e-6);
  assert.ok(Math.abs(frames[2].normal[2] - 1) < 1e-6);
});

test('evaluateVariablePatternParams evaluates safe parametric expressions per instance', () => {
  const params = evaluateVariablePatternParams({
    count: 4,
    baseParams: { baseRadius: 5 },
    expressions: {
      radius: 'baseRadius + i * 2',
      depth: '10 + 4 * sin(t * pi)',
      area: 'pi * pow(radius, 2)',
    },
  });
  assert.equal(params.length, 4);
  assert.equal(params[0].radius, 5);
  assert.equal(params[3].radius, 11);
  assert.ok(Math.abs(params[0].depth - 10) < 1e-6);
  assert.ok(params[1].depth > 13);
  assert.ok(Math.abs(params[3].area - Math.PI * 121) < 1e-6);
});

test('buildCurveVariablePattern combines frames and per-instance parameters and rejects bad inputs', () => {
  const instances = buildCurveVariablePattern(
    {
      points: [
        [0, 0, 0],
        [60, 0, 0],
        [60, 60, 0],
      ],
      count: 3,
      mode: 'world-up',
    },
    {
      expressions: { holeDia: '4 + i' },
    },
  );
  assert.equal(instances.length, 3);
  assert.equal(instances[0].params.holeDia, 4);
  assert.equal(instances[2].params.holeDia, 6);

  assert.throws(
    () => sampleCurvePatternFrames({ points: [[0, 0, 0]], count: 2 }),
    RangeError,
  );
  assert.throws(
    () => evaluateVariablePatternParams({ count: 2, expressions: { x: 'unknownFunc(1)' } }),
    RangeError,
  );
  assert.throws(
    () => evaluateVariablePatternParams({ count: 2, expressions: { x: '1 / 0' } }),
    RangeError,
  );
});
