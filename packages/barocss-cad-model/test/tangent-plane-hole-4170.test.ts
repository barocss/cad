import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildTangentPlaneHolePlan,
  resolveHoleSupportPlane,
} from '../src/app/tangentPlaneHole.ts';

function dot(a: readonly number[], b: readonly number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function len(a: readonly number[]): number {
  return Math.hypot(a[0], a[1], a[2]);
}

describe('tangentPlaneHole (#4170)', () => {
  it('keeps flat planar faces on the direct-flat hole path without a tangent plane', () => {
    const res = resolveHoleSupportPlane({
      kind: 'plane',
      origin: [0, 0, 10],
      normal: [0, 0, 1],
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.mode, 'direct-flat');
    assert.equal(res.requiresTangentPlane, false);
    assert.equal(res.suggestedPlaneNodeKind, 'face');
    assert.ok(Math.abs(dot(res.plane.uAxis, res.plane.normal)) < 1e-9);
    assert.ok(Math.abs(dot(res.plane.vAxis, res.plane.normal)) < 1e-9);
    assert.ok(Math.abs(len(res.plane.normal) - 1) < 1e-9);
  });

  it('auto-generates an orthonormal tangent plane for a cylindrical side face', () => {
    const res = buildTangentPlaneHolePlan(
      {
        kind: 'cylinder',
        axisOrigin: [0, 0, 0],
        axisDirection: [0, 0, 1],
        radiusMM: 20,
        pickPoint: [15, 0, 12],
      },
      { diameterMM: 6, depthMM: 8 },
    );
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.plan.mode, 'auto-tangent-plane');
    assert.equal(res.plan.requiresTangentPlane, true);
    assert.deepEqual(res.plan.plane.origin, [20, 0, 12]);
    assert.deepEqual(res.plan.plane.normal, [1, 0, 0]);
    assert.deepEqual(res.plan.drillDirection, [-1, 0, 0]);
    assert.equal(res.plan.throughAll, false);
    assert.ok(Math.abs(dot(res.plan.plane.uAxis, res.plan.plane.vAxis)) < 1e-9);
    assert.ok(Math.abs(dot(res.plan.plane.uAxis, res.plan.plane.normal)) < 1e-9);
  });

  it('supports spherical faces and rejects degenerate inputs cleanly', () => {
    const sphere = resolveHoleSupportPlane({
      kind: 'sphere',
      center: [0, 0, 0],
      radiusMM: 10,
      pickPoint: [0, 5, 0],
    });
    assert.equal(sphere.ok, true);
    if (!sphere.ok) return;
    assert.equal(sphere.mode, 'auto-tangent-plane');
    assert.deepEqual(sphere.plane.origin, [0, 10, 0]);
    assert.deepEqual(sphere.plane.normal, [0, 1, 0]);

    const onAxis = resolveHoleSupportPlane({
      kind: 'cylinder',
      axisOrigin: [0, 0, 0],
      axisDirection: [0, 0, 1],
      radiusMM: 10,
      pickPoint: [0, 0, 5],
    });
    assert.equal(onAxis.ok, false);
    if (onAxis.ok) return;
    assert.equal(onAxis.code, 'DEGENERATE_NORMAL');

    const badDia = buildTangentPlaneHolePlan(
      { kind: 'plane', origin: [0, 0, 0], normal: [0, 0, 1] },
      { diameterMM: Number.NaN },
    );
    assert.equal(badDia.ok, false);
    if (badDia.ok) return;
    assert.equal(badDia.code, 'INVALID_DIAMETER');
  });
});
