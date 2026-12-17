import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMultiExplodedViews,
  projectExplodedViewSnapshot,
} from '../src/assembly/explode';
import type { BodyResult } from '../src/engine/evaluate';

function fakeBody(id: string, cx: number, cy: number, cz: number): BodyResult {
  const positions = new Float32Array([
    cx - 5, cy - 5, cz - 5,
    cx + 5, cy + 5, cz + 5,
  ]);
  return {
    id,
    name: id,
    mesh: {
      positions,
      normals: new Float32Array(6),
      indices: new Uint32Array([0, 1, 0]),
      edgeLines: new Float32Array([cx - 5, cy - 5, cz - 5, cx + 5, cy + 5, cz + 5]),
      faces: [{ id: `${id}-f0`, centroid: [cx, cy, cz], normal: [0, 0, 1], area: 100, triangleIndices: [0] }],
      edges: [{ id: `${id}-e0`, a: [cx - 5, cy - 5, cz - 5], b: [cx + 5, cy + 5, cz + 5] }],
      bounds: { min: [cx - 5, cy - 5, cz - 5], max: [cx + 5, cy + 5, cz + 5] },
    },
    centroid: [cx, cy, cz],
  } as unknown as BodyResult;
}

test('#4416: buildMultiExplodedViews & projectExplodedViewSnapshot project exploded views to 2D drawing coordinates', () => {
  const baseBody = fakeBody('base', 0, 0, 0);
  const instA = { id: 'cap', bodies: [fakeBody('cap', 0, 0, 20)] };
  const instB = { id: 'bolt', bodies: [fakeBody('bolt', 15, 0, 20)] };

  const views = buildMultiExplodedViews(
    [
      { id: 'v1', name: 'Service Explode', factor: 1.0 },
      {
        id: 'v2',
        name: 'Axial Explode',
        factor: 1.0,
        overrides: [{ instanceId: 'cap', axis: [0, 0, 1], distanceMM: 40 }],
      },
    ],
    [baseBody],
    [instA, instB],
  );

  assert.equal(views.length, 2);
  assert.equal(views[0].id, 'v1');
  assert.equal(views[1].id, 'v2');
  assert.ok(views[1].offsets.get('cap')![2] > 39.9);
  // Original assembled instance must not be mutated
  assert.equal(instA.bodies[0].centroid![2], 20);

  const proj = projectExplodedViewSnapshot(views[1], [1, 1, 1]);
  assert.equal(proj.viewId, 'v2');
  assert.equal(proj.trails.length, 2);
  assert.equal(proj.instanceCenters2D.size, 2);
  assert.ok(proj.bounds2D.maxX > proj.bounds2D.minX);
  assert.ok(proj.bounds2D.maxY > proj.bounds2D.minY);
});
