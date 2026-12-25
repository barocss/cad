import test from 'node:test';
import assert from 'node:assert/strict';
import { transformFaceCommand } from '../src/app/transformFaceCommand';
import type { Ctx } from '../src/app/commands';
import { rectanglePart, withNode } from '../src/doc';
import { evaluateDoc } from '../src/engine/evaluate';

function topFaceCtx(): Ctx {
  const doc = rectanglePart(40, 20, 10);
  const res = evaluateDoc(doc, 1);
  const body = res.bodies[0];
  const topIndex = body.mesh.faces.findIndex(f => f.normal[2] > 0.99);
  assert.ok(topIndex >= 0, 'expected top face');
  return {
    doc,
    bodies: res.bodies,
    selection: { bodies: [], faces: [{ body: 0, face: topIndex }], edges: [] },
    direct: [],
  };
}

const nearVec = (a: readonly number[], b: readonly number[]) => a.every((v, i) => Math.abs(v - b[i]) < 1e-6);

test('transformFaceCommand provides 3D viewport handles for translate, rotate, and normal-offset modes', () => {
  const ctx = topFaceCtx();
  const defaults = transformFaceCommand.defaults!(ctx);

  const translateHandles = transformFaceCommand.handles!(ctx, { ...defaults, mode: 'translate', dx: 2, dy: -3, dz: 5 });
  assert.deepEqual(translateHandles.map(h => h.key), ['dx', 'dy', 'dz']);
  assert.deepEqual(translateHandles.map(h => h.dir), [[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
  // Top face centroid is (20, 10, 10); shifted by (+2, -3, +5) => (22, 7, 15).
  assert.ok(nearVec(translateHandles[0].at, [22, 7, 15]), JSON.stringify(translateHandles[0].at));

  const rotateHandles = transformFaceCommand.handles!(ctx, { ...defaults, mode: 'rotate', ax: 0, ay: 1, az: 0, angle: 15 });
  assert.equal(rotateHandles.length, 1);
  assert.equal(rotateHandles[0].key, 'angle');
  assert.ok(rotateHandles[0].arc, 'expected arc handle in rotate mode');
  assert.deepEqual(rotateHandles[0].arc!.axis, [0, 1, 0]);

  const offsetHandles = transformFaceCommand.handles!(ctx, { ...defaults, mode: 'normal-offset', distance: 6 });
  assert.equal(offsetHandles.length, 1);
  assert.equal(offsetHandles[0].key, 'distance');
  assert.ok(nearVec(offsetHandles[0].dir, [0, 0, 1]), JSON.stringify(offsetHandles[0].dir));
  assert.ok(nearVec(offsetHandles[0].at, [20, 10, 16]), JSON.stringify(offsetHandles[0].at));
});

test('transformFaceCommand hides Rotate mode/gizmo and refuses rotate build on cylindrical hole bore faces (#5337)', () => {
  const baseDoc = rectanglePart(40, 30, 20);
  const holedDoc = withNode(baseDoc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [20, 15], radius: 4, face: 'n1.top' });
  const res = evaluateDoc(holedDoc, 1);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  const body = res.bodies[0];
  const boreIdx = body.mesh.faces.findIndex(f => f.exact?.kind === 'cylinder');
  assert.ok(boreIdx >= 0, 'expected cylindrical hole bore face');
  const ctx: Ctx = {
    doc: holedDoc,
    bodies: res.bodies,
    selection: { bodies: [], faces: [{ body: 0, face: boreIdx }], edges: [] },
    direct: [],
  };
  const modeField = transformFaceCommand.fields(ctx, {}).find(f => f.key === 'mode');
  assert.ok(modeField && modeField.kind === 'choice');
  assert.deepEqual(modeField.options.map(o => o.value), ['translate', 'resize-cylinder']);
  const defaults = transformFaceCommand.defaults!(ctx);
  assert.equal(defaults.mode, 'resize-cylinder');
  assert.deepEqual(transformFaceCommand.handles!(ctx, { ...defaults, mode: 'rotate', angle: 15 }), []);
  assert.throws(
    () => transformFaceCommand.build(ctx, { ...defaults, mode: 'rotate', angle: 15 }),
    /Rotating an individual cylindrical face/,
  );
  // Resize-cylinder on the same hole bore still builds and evaluates cleanly.
  const resized = transformFaceCommand.build(ctx, { ...defaults, mode: 'resize-cylinder', radius: 5 });
  const rResized = evaluateDoc(resized, 1);
  assert.equal(rResized.ok, true, rResized.ok ? '' : rResized.error.detail);
  if (rResized.ok) {
    const expectedVol = (40 * 30 - Math.PI * 25) * 20;
    assert.ok(Math.abs(rResized.bodies[0].volume! - expectedVol) < 1e-2, `vol=${rResized.bodies[0].volume} vs ${expectedVol}`);
  }
});
