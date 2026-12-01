import test from 'node:test';
import assert from 'node:assert/strict';
import { cylinderPart, emptyDoc, placedBase, placedDoc, rectanglePart, type PartInstance, type StudioDoc } from '../src/engine/doc';
import { evaluatePlaced, exportStudioStep, forgetPlacedOutputs, forgetSnapshots } from '../src/engine/evaluate';
import { placementOf } from '../src/engine/placement';

const inst = (id: string, doc: StudioDoc, position: [number, number, number], rotation: [number, number, number] = [0, 0, 0]): PartInstance =>
  ({ id, name: id, doc, position, rotation });

test('#1081: interleaved repeated instances reuse LRU origin snapshots and match cold evaluation', () => {
  const partA = rectanglePart(24, 14, 6);
  const partB = cylinderPart(8, 30);
  const instances: PartInstance[] = [
    inst('a1', partA, [0, 0, 0], [0, 0, 0]),
    inst('b1', partB, [20, 0, 0], [90, 0, 0]),
    inst('a2', partA, [40, 10, 5], [0, 30, 0]),
    inst('b2', partB, [60, -10, 5], [0, -30, 45]),
    inst('a3', partA, [80, 0, 10], [0, 0, 90]),
    inst('b3', partB, [100, 0, 10], [90, 0, 90]),
  ];
  const root: StudioDoc = { ...emptyDoc(), instances };

  // Warm interleaved evaluation (single-slot cache used to thrash 100% here).
  forgetSnapshots();
  const warm = instances.map((i, idx) => {
    const r = evaluatePlaced(placedDoc(i, root), placedBase(i, root), placementOf(i), idx + 1);
    assert.ok(r.ok);
    return r.bodies;
  });

  // Independent cold evaluation per instance must match bounds, volume, centroid, and inertia.
  for (let idx = 0; idx < instances.length; idx++) {
    forgetSnapshots();
    const i = instances[idx];
    const cold = evaluatePlaced(placedDoc(i, root), placedBase(i, root), placementOf(i), idx + 100);
    assert.ok(cold.ok);
    assert.equal(warm[idx].length, cold.bodies.length);
    for (let b = 0; b < cold.bodies.length; b++) {
      assert.equal(warm[idx][b].key, cold.bodies[b].key);
      assert.equal(warm[idx][b].volume, cold.bodies[b].volume);
      assert.deepEqual(warm[idx][b].centroid, cold.bodies[b].centroid);
      assert.deepEqual(warm[idx][b].inertia, cold.bodies[b].inertia);
      assert.deepEqual(warm[idx][b].mesh.bounds, cold.bodies[b].mesh.bounds);
    }
  }

  // Warm vs cold STEP export stays byte-identical with fixed timestamp.
  const ts = '2026-12-01T00:00:00';
  const warmStep = exportStudioStep(root, { name: 'lru-step', timestamp: ts });
  forgetPlacedOutputs();
  const coldStep = exportStudioStep(root, { name: 'lru-step', timestamp: ts });
  assert.equal(warmStep.text, coldStep.text);
});

test('#1081: non-rigid placed docs bypass fast path and evaluate accurately', () => {
  const base = rectanglePart(10, 20, 5);
  const different = rectanglePart(30, 40, 10);
  forgetSnapshots();
  const r = evaluatePlaced(different, base, { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] }, 1);
  assert.ok(r.ok);
  assert.equal(r.bodies[0].volume, 30 * 40 * 10);
});
