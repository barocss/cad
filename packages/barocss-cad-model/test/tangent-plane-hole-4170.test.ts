import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildTangentPlaneHolePlan,
  resolveHoleSupportPlane,
} from '../src/app/tangentPlaneHole.ts';
import { commandById } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { evaluateDoc } from '../src/engine/evaluate';
import { emptyDoc, withNode } from '../src/engine/doc';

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

  it('exposes circumferential angle editField for radial cylinder holes and rotates plane + fromObject (#5337)', () => {
    let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 });
    doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 30 });
    const rCyl = evaluateDoc(doc, 0);
    assert.equal(rCyl.ok, true);
    if (!rCyl.ok) return;
    const cylFace = rCyl.bodies[0].mesh.faces.findIndex(f => f.exact?.kind === 'cylinder');
    assert.ok(cylFace >= 0);
    const holeCmd = commandById('hole')!;
    const ctx = { doc, bodies: rCyl.bodies, selection: { bodies: [], faces: [{ body: 0, face: cylFace }], edges: [] } };
    const holeDoc = holeCmd.build(ctx, { ...holeCmd.defaults!(ctx), type: 'blind', d: 6, depth: 8, angleDeg: 30 });
    const holeIdx = holeDoc.nodes.length - 1;
    const fields = editFields(holeDoc.nodes, holeIdx, undefined, {});
    const angleField = fields.find(f => f.key === 'angle');
    assert.ok(angleField && angleField.kind === 'number', 'expected angle editField on radial cylinder hole');
    assert.equal(angleField.unit, '°');
    assert.ok(Math.abs(angleField.get(holeDoc.nodes) - 30) < 1e-4);

    const rotatedNodes = angleField.set(holeDoc.nodes, 90);
    assert.ok(Math.abs(angleField.get(rotatedNodes) - 90) < 1e-4);
    const rotatedHole = rotatedNodes[holeIdx];
    assert.equal(rotatedHole.kind, 'hole');
    if (rotatedHole.kind === 'hole' && rotatedHole.plane) {
      assert.ok(Math.abs(rotatedHole.plane.normal[0]) < 1e-6 && Math.abs(rotatedHole.plane.normal[1] - 1) < 1e-6);
      assert.ok(Math.abs(rotatedHole.plane.origin[0]) < 1e-6 && Math.abs(rotatedHole.plane.origin[1] - 8) < 1e-6);
      assert.ok(rotatedHole.fromObject && typeof rotatedHole.fromObject === 'object' && 'plane' in rotatedHole.fromObject);
      assert.deepEqual(rotatedHole.fromObject.plane, rotatedHole.plane);
    }
    const rEdited = evaluateDoc({ ...holeDoc, nodes: rotatedNodes }, 0);
    assert.equal(rEdited.ok, true, rEdited.ok ? '' : rEdited.error.detail);
  });
});
