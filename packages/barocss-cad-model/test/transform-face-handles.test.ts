import test from 'node:test';
import assert from 'node:assert/strict';
import { transformFaceCommand } from '../src/app/transformFaceCommand';
import type { Ctx } from '../src/app/commands';
import { rectanglePart } from '../src/doc';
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
