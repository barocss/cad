import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeIndexedMeshTopology } from '../src/mesh-topology.ts';

test('closed tetrahedron is watertight manifold with Euler characteristic 2', () => {
  const summary = analyzeIndexedMeshTopology([
    0, 1, 2,
    0, 2, 3,
    0, 3, 1,
    1, 3, 2,
  ]);
  assert.deepEqual(summary, {
    vertexCount: 4,
    edgeCount: 6,
    faceCount: 4,
    boundaryEdgeCount: 0,
    nonManifoldEdgeCount: 0,
    eulerCharacteristic: 2,
    isWatertight: true,
    isManifold: true,
  });
});

test('open single triangle has 3 boundary edges and is not watertight', () => {
  const summary = analyzeIndexedMeshTopology([0, 1, 2]);
  assert.equal(summary.boundaryEdgeCount, 3);
  assert.equal(summary.nonManifoldEdgeCount, 0);
  assert.equal(summary.eulerCharacteristic, 1);
  assert.equal(summary.isWatertight, false);
  assert.equal(summary.isManifold, true);
});

test('detects non-manifold edge shared by 3 triangles', () => {
  const summary = analyzeIndexedMeshTopology([
    0, 1, 2,
    0, 1, 3,
    0, 1, 4,
  ]);
  assert.equal(summary.nonManifoldEdgeCount, 1);
  assert.equal(summary.boundaryEdgeCount, 6);
  assert.equal(summary.isManifold, false);
  assert.equal(summary.isWatertight, false);
});

test('rejects invalid index lengths, negative indices, and repeated vertices', () => {
  assert.throws(() => analyzeIndexedMeshTopology([0, 1]), RangeError);
  assert.throws(() => analyzeIndexedMeshTopology([0, -1, 2]), RangeError);
  assert.throws(() => analyzeIndexedMeshTopology([0, 0, 2]), RangeError);
});
