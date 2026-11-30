import test from 'node:test';
import assert from 'node:assert/strict';
import {
  prepareInstancedBatches,
  prepareEngineScene,
  EngineInstancingError,
} from '../dist/index.js';

const translationMatrix = (x, y, z) => [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  x, y, z, 1,
];

const scaleTranslateMatrix = (sx, sy, sz, tx, ty, tz) => [
  sx, 0, 0, 0,
  0, sy, 0, 0,
  0, 0, sz, 0,
  tx, ty, tz, 1,
];

test('groups non-adjacent repeated fasteners and parts into instanced batches with transform buffers and draw-call stats', () => {
  const inputs = [];
  // Interleave 500 M6 bolts, 50 washers, and 10 brackets (plus 12 hidden bolts) to test non-adjacent coalescing.
  for (let i = 0; i < 500; i++) {
    inputs.push({
      id: `bolt_${i}`,
      geometryId: 'mesh_m6_bolt',
      materialId: 'steel_zinc',
      worldMatrix: translationMatrix(i * 10, (i % 10) * 5, 0),
      triangleCount: 120,
    });
    if (i < 50) {
      inputs.push({
        id: `washer_${i}`,
        geometryId: 'mesh_m6_washer',
        materialId: 'steel_zinc',
        worldMatrix: translationMatrix(i * 10, (i % 10) * 5, 1.5),
        triangleCount: 48,
      });
    }
    if (i < 10) {
      inputs.push({
        id: `bracket_${i}`,
        geometryId: 'mesh_bracket',
        materialId: 'al_6061',
        worldMatrix: scaleTranslateMatrix(2, 4, 0.5, i * 50, 0, 0),
        triangleCount: 300,
      });
    }
  }
  for (let i = 0; i < 12; i++) {
    inputs.push({
      id: `hidden_bolt_${i}`,
      geometryId: 'mesh_m6_bolt',
      materialId: 'steel_zinc',
      worldMatrix: translationMatrix(0, 0, -100 - i),
      triangleCount: 120,
      visible: false,
    });
  }

  const plan = prepareInstancedBatches(inputs);

  assert.equal(plan.stats.totalInstances, 560);
  assert.equal(plan.stats.hiddenInstances, 12);
  assert.equal(plan.stats.drawCallCount, 3);
  assert.equal(plan.stats.drawCallsSaved, 557);
  assert.ok(Math.abs(plan.stats.drawCallReductionRatio - 557 / 560) < 1e-12);
  assert.equal(plan.stats.instancedBatchCount, 3);
  assert.equal(plan.stats.uniqueGeometryCount, 3);
  assert.equal(plan.stats.uniqueMaterialCount, 2);
  assert.equal(plan.stats.totalTriangles, 500 * 120 + 50 * 48 + 10 * 300);
  assert.equal(plan.stats.instanceBufferBytes, 560 * 104);

  // Deterministic first-seen batch order: bolt -> washer -> bracket.
  assert.deepEqual(
    plan.batches.map(b => [b.geometryId, b.materialId, b.instanceCount]),
    [
      ['mesh_m6_bolt', 'steel_zinc', 500],
      ['mesh_m6_washer', 'steel_zinc', 50],
      ['mesh_bracket', 'al_6061', 10],
    ],
  );

  // Verify packed world transform buffer and inverse-transpose normal matrix for non-uniformly scaled bracket.
  const bracketBatch = plan.batches[2];
  assert.equal(bracketBatch.worldMatrices.length, 10 * 16);
  assert.equal(bracketBatch.normalMatrices.length, 10 * 9);
  assert.equal(bracketBatch.pickIds.length, 10);
  // Bracket #3 translation = (150, 0, 0), scale = (2, 4, 0.5) => inverse-transpose diag = (0.5, 0.25, 2).
  assert.equal(bracketBatch.worldMatrices[3 * 16 + 12], 150);
  assert.ok(Math.abs(bracketBatch.normalMatrices[3 * 9 + 0] - 0.5) < 1e-6);
  assert.ok(Math.abs(bracketBatch.normalMatrices[3 * 9 + 4] - 0.25) < 1e-6);
  assert.ok(Math.abs(bracketBatch.normalMatrices[3 * 9 + 8] - 2.0) < 1e-6);

  // Bidirectional ID mapping checks.
  const ref = plan.instanceLookup.get('bolt_42');
  assert.ok(ref);
  assert.equal(ref.batchIndex, 0);
  assert.equal(ref.instanceIndex, 42);
  assert.equal(plan.batches[0].pickIds[42], ref.pickId);
  const reverse = plan.pickIdLookup.get(ref.pickId);
  assert.ok(reverse);
  assert.equal(reverse.instanceId, 'bolt_42');
  assert.equal(reverse.batchIndex, 0);
  assert.equal(reverse.instanceIndex, 42);
  assert.equal(plan.instanceLookup.has('hidden_bolt_0'), false);
});

test('accepts EngineSceneV0 and PreparedEngineScene sources directly', () => {
  const tri = {
    format: 'barocss-gpu-triangle-geometry', version: 0, id: 'tri',
    coordinateSystem: 'right-handed-y-up', positionUnit: 'scene', winding: 'ccw',
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
    uvs: [0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2],
  };
  const mesh = (id, materialId, x, visible = true) => ({
    id, type: 'mesh', parentId: null, translation: [x, 0, 0],
    rotationXYZW: [0, 0, 0, 1], scale: [1, 1, 1], visible, geometryId: 'tri', materialId,
  });
  const scene = {
    format: 'barocss-gpu-engine-scene', version: 0, id: 'instanced_scene',
    coordinateSystem: 'right-handed-y-up', positionUnit: 'scene',
    background: [0, 0, 0],
    camera: { eye: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0], fovY: 45, near: 0.1, far: 100 },
    geometries: [tri],
    materials: [
      { id: 'red', type: 'unlit', colorSpace: 'linear', color: [1, 0, 0] },
      { id: 'blue', type: 'unlit', colorSpace: 'linear', color: [0, 0, 1] },
    ],
    // Non-adjacent red nodes 'a' and 'c' coalesce into one instanced batch!
    nodes: [mesh('a', 'red', 0), mesh('b', 'blue', 2), mesh('c', 'red', 4), mesh('d', 'red', 6, false)],
  };

  const fromRaw = prepareInstancedBatches(scene);
  const fromPrepared = prepareInstancedBatches(prepareEngineScene(scene));

  for (const plan of [fromRaw, fromPrepared]) {
    assert.equal(plan.stats.totalInstances, 3);
    assert.equal(plan.stats.hiddenInstances, 1);
    assert.equal(plan.stats.drawCallCount, 2);
    assert.equal(plan.stats.drawCallsSaved, 1);
    assert.deepEqual(plan.batches.map(b => b.instanceIds), [['a', 'c'], ['b']]);
    assert.equal(plan.batches[0].worldMatrices[1 * 16 + 12], 4);
  }
});

test('preserves explicit pickIds and rejects duplicate IDs or singular matrices', () => {
  const plan = prepareInstancedBatches([
    { id: 'n1', geometryId: 'g', materialId: 'm', worldMatrix: translationMatrix(0, 0, 0), pickId: 100 },
    { id: 'n2', geometryId: 'g', materialId: 'm', worldMatrix: translationMatrix(1, 0, 0) },
  ]);
  assert.equal(plan.instanceLookup.get('n1')?.pickId, 100);
  assert.equal(plan.pickIdLookup.get(100)?.instanceId, 'n1');
  assert.equal(plan.instanceLookup.get('n2')?.pickId, 1);

  assert.throws(
    () => prepareInstancedBatches([
      { id: 'dup', geometryId: 'g', materialId: 'm', worldMatrix: translationMatrix(0, 0, 0) },
      { id: 'dup', geometryId: 'g', materialId: 'm', worldMatrix: translationMatrix(1, 0, 0) },
    ]),
    err => err instanceof EngineInstancingError && err.code === 'DUPLICATE',
  );

  assert.throws(
    () => prepareInstancedBatches([
      { id: 'bad', geometryId: 'g', materialId: 'm', worldMatrix: new Array(16).fill(0) },
    ]),
    err => err instanceof EngineInstancingError && err.code === 'TRANSFORM',
  );
});
