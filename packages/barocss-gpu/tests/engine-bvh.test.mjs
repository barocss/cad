import test from 'node:test';
import assert from 'node:assert/strict';
import {
  prepareEngineScene,
  raycastEngineScene,
  buildSceneBvh,
  raycastSceneBvh,
  raycastSceneBvhLinear,
} from '../dist/index.js';

/** Unit cube centered at origin with outward CCW triangles, 24 vertices, 12 triangles. */
function makeUnitBoxGeometry(id = 'unit_box') {
  const faces = [
    // +Z
    { n: [0, 0, 1], v: [[-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]] },
    // -Z
    { n: [0, 0, -1], v: [[0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5]] },
    // +X
    { n: [1, 0, 0], v: [[0.5, -0.5, 0.5], [0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5]] },
    // -X
    { n: [-1, 0, 0], v: [[-0.5, -0.5, -0.5], [-0.5, -0.5, 0.5], [-0.5, 0.5, 0.5], [-0.5, 0.5, -0.5]] },
    // +Y
    { n: [0, 1, 0], v: [[-0.5, 0.5, 0.5], [0.5, 0.5, 0.5], [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5]] },
    // -Y
    { n: [0, -1, 0], v: [[-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5]] },
  ];
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  let base = 0;
  for (const face of faces) {
    for (const p of face.v) {
      positions.push(p[0], p[1], p[2]);
      normals.push(face.n[0], face.n[1], face.n[2]);
    }
    uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    base += 4;
  }
  return {
    format: 'barocss-gpu-triangle-geometry',
    version: 0,
    id,
    coordinateSystem: 'right-handed-y-up',
    positionUnit: 'scene',
    winding: 'ccw',
    positions,
    normals,
    uvs,
    indices,
  };
}

function makeRay(origin, direction, near = 0, far = 1000) {
  const len = Math.hypot(direction[0], direction[1], direction[2]);
  return {
    format: 'barocss-gpu-engine-ray',
    version: 0,
    coordinateSystem: 'right-handed-y-up',
    positionUnit: 'scene',
    origin,
    direction: [direction[0] / len, direction[1] / len, direction[2] / len],
    near,
    far,
  };
}

test('raycastSceneBvh matches linear raycastEngineScene 100% including rotations, hidden nodes, and exact ties', () => {
  const box = makeUnitBoxGeometry('box');
  const angle = Math.PI / 5;
  const qy = [0, Math.sin(angle / 2), 0, Math.cos(angle / 2)];
  const nodes = [];

  // 24 visible boxes in a 3x2x4 layout + 2 exact overlapping tie boxes + 2 hidden boxes = 28 meshes (<= 32 cap).
  let id = 0;
  for (let ix = 0; ix < 3; ix++) {
    for (let iy = 0; iy < 2; iy++) {
      for (let iz = 0; iz < 4; iz++) {
        nodes.push({
          id: `box_${id++}`,
          type: 'mesh',
          parentId: null,
          translation: [ix * 3 - 3, iy * 3 - 1.5, -iz * 3],
          rotationXYZW: id % 3 === 0 ? qy : [0, 0, 0, 1],
          scale: id % 2 === 0 ? [1.2, 0.8, 1.1] : [1, 1, 1],
          visible: true,
          geometryId: 'box',
          materialId: id % 2 === 0 ? 'm0' : 'm1',
        });
      }
    }
  }
  // Two identical co-located boxes to verify authored draw-order tie breaking.
  nodes.push({
    id: 'tie_first', type: 'mesh', parentId: null, translation: [10, 0, 0],
    rotationXYZW: [0, 0, 0, 1], scale: [1, 1, 1], visible: true, geometryId: 'box', materialId: 'm0',
  });
  nodes.push({
    id: 'tie_second', type: 'mesh', parentId: null, translation: [10, 0, 0],
    rotationXYZW: [0, 0, 0, 1], scale: [1, 1, 1], visible: true, geometryId: 'box', materialId: 'm1',
  });
  // Hidden occluder in front of origin.
  nodes.push({
    id: 'hidden_front', type: 'mesh', parentId: null, translation: [0, 0, 5],
    rotationXYZW: [0, 0, 0, 1], scale: [10, 10, 1], visible: false, geometryId: 'box', materialId: 'm0',
  });

  const scene = {
    format: 'barocss-gpu-engine-scene',
    version: 0,
    id: 'bvh_parity',
    coordinateSystem: 'right-handed-y-up',
    positionUnit: 'scene',
    background: [0, 0, 0],
    camera: { eye: [0, 0, 20], target: [0, 0, 0], up: [0, 1, 0], fovY: 45, near: 0.1, far: 100 },
    geometries: [box],
    materials: [
      { id: 'm0', type: 'unlit', colorSpace: 'linear', color: [0.8, 0.2, 0.2] },
      { id: 'm1', type: 'unlit', colorSpace: 'linear', color: [0.2, 0.5, 0.8] },
    ],
    nodes,
  };

  const bvhFromRaw = buildSceneBvh(scene, { maxLeafSize: 2 });
  const bvhFromPrepared = buildSceneBvh(prepareEngineScene(scene), { maxLeafSize: 2 });
  assert.equal(bvhFromRaw.stats.entryCount, 26);
  assert.equal(bvhFromPrepared.stats.entryCount, 26);

  // Build 120+ diverse rays: targeted box hits, grid axis-aligned rays, angled rays, misses, tie-box rays, and clipped near/far rays.
  const rays = [];
  for (let ix = 0; ix < 3; ix++) {
    for (let iy = 0; iy < 2; iy++) {
      for (const offset of [[0, 0], [0.2, -0.15], [-0.25, 0.2], [0.1, 0.1]]) {
        rays.push(makeRay([ix * 3 - 3 + offset[0], iy * 3 - 1.5 + offset[1], 12], [0, 0, -1], 0, 100));
      }
    }
  }
  for (let gx = -4; gx <= 4; gx += 1) {
    for (let gy = -2; gy <= 2; gy += 1) {
      rays.push(makeRay([gx * 0.9, gy * 0.9, 12], [0, 0, -1], 0, 100));
    }
  }
  for (let i = 0; i < 40; i++) {
    const ox = ((i * 7) % 11) - 5;
    const oy = ((i * 5) % 7) - 3;
    rays.push(makeRay([ox, oy, 15], [((i % 5) - 2) * 0.15, (((i * 3) % 5) - 2) * 0.12, -1], 0.5, 50));
  }
  // Exact tie test ray + near/far clip rays + clear miss rays.
  rays.push(makeRay([10, 0, 5], [0, 0, -1], 0, 100));
  rays.push(makeRay([10, 0, 5], [0, 0, -1], 5.0, 100)); // starts inside/behind front face
  rays.push(makeRay([10, 0, 5], [0, 0, -1], 0, 4.0));   // ends before front face at z=0.5 (dist 4.5)
  rays.push(makeRay([50, 50, 50], [0, 0, -1], 0, 100)); // clear miss

  let hitCount = 0;
  for (const ray of rays) {
    const expected = raycastEngineScene(scene, ray);
    const actualRaw = raycastSceneBvh(bvhFromRaw, ray);
    const actualPrepared = raycastSceneBvh(bvhFromPrepared, ray);
    assert.deepEqual(actualRaw, expected);
    assert.deepEqual(actualPrepared, expected);
    if (expected) hitCount++;
  }
  assert.ok(hitCount >= 30, `expected substantial hit coverage, got ${hitCount}`);

  // Verify tie winner explicitly.
  const tieHit = raycastSceneBvh(bvhFromRaw, makeRay([10, 0, 5], [0, 0, -1], 0, 100));
  assert.equal(tieHit?.nodeId, 'tie_first');
});

test('500-box large assembly: 100% parity and BVH vs linear raycast benchmark', () => {
  const box = makeUnitBoxGeometry('fastener_box');
  const entries = [];
  // 10 x 10 x 5 = 500 boxes (6,000 triangles) arranged in a 3D assembly grid.
  let idx = 0;
  for (let ix = 0; ix < 10; ix++) {
    for (let iy = 0; iy < 10; iy++) {
      for (let iz = 0; iz < 5; iz++) {
        const tx = ix * 3.0;
        const ty = iy * 3.0;
        const tz = -iz * 3.0;
        entries.push({
          nodeId: `part_${idx++}`,
          geometryId: box.id,
          materialId: 'steel',
          geometry: box,
          worldMatrix: [
            1, 0, 0, 0,
            0, 1, 0, 0,
            0, 0, 1, 0,
            tx, ty, tz, 1,
          ],
          normalMatrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        });
      }
    }
  }
  assert.equal(entries.length, 500);

  const buildStart = performance.now();
  const bvh = buildSceneBvh(entries, { maxLeafSize: 4 });
  const buildMs = performance.now() - buildStart;

  assert.equal(bvh.stats.entryCount, 500);
  assert.equal(bvh.stats.totalTriangles, 6000);
  assert.ok(bvh.stats.nodeCount > 1);

  // 200 deterministic hover rays spanning all 10x10 columns + angled diagonal sweeps + misses.
  const rays = [];
  for (let ix = 0; ix < 10; ix++) {
    for (let iy = 0; iy < 10; iy++) {
      rays.push(makeRay([ix * 3.0 + 0.1, iy * 3.0 - 0.1, 10], [0, 0, -1], 0, 200));
    }
  }
  for (let i = 0; i < 80; i++) {
    const ox = ((i * 13) % 30) - 1;
    const oy = ((i * 7) % 30) - 1;
    rays.push(makeRay([ox, oy, 15], [((i % 7) - 3) * 0.08, (((i * 3) % 7) - 3) * 0.08, -1], 0, 200));
  }
  for (let i = 0; i < 20; i++) {
    // Miss rays outside or through gaps between boxes.
    rays.push(makeRay([1.5 + (i % 9) * 3.0, 1.5, 10], [0, 0, -1], 0, 200));
  }

  // Verify 100% parity across all 200 rays + collect BVH pruning stats.
  let totalBvhTrianglesTested = 0;
  let totalBvhEntriesTested = 0;
  const stats = { nodesVisited: 0, aabbsTested: 0, entriesTested: 0, trianglesTested: 0 };
  for (const ray of rays) {
    const linearHit = raycastSceneBvhLinear(bvh, ray);
    const bvhHit = raycastSceneBvh(bvh, ray, stats);
    assert.deepEqual(bvhHit, linearHit);
    totalBvhTrianglesTested += stats.trianglesTested;
    totalBvhEntriesTested += stats.entriesTested;
  }

  const linearTotalTriangles = rays.length * bvh.stats.totalTriangles;
  const avgBvhEntriesPerRay = totalBvhEntriesTested / rays.length;
  const triReduction = 1 - totalBvhTrianglesTested / linearTotalTriangles;
  assert.ok(avgBvhEntriesPerRay < 15, `expected BVH to test <15 boxes/ray on average, got ${avgBvhEntriesPerRay.toFixed(2)}`);
  assert.ok(triReduction > 0.95, `expected >95% triangle test reduction, got ${(triReduction * 100).toFixed(2)}%`);

  // Warmup & benchmark (200 rays x 5 rounds = 1,000 raycasts).
  for (let r = 0; r < 10; r++) {
    raycastSceneBvhLinear(bvh, rays[r]);
    raycastSceneBvh(bvh, rays[r]);
  }
  const rounds = 5;
  const tLinear0 = performance.now();
  for (let round = 0; round < rounds; round++) {
    for (const ray of rays) raycastSceneBvhLinear(bvh, ray);
  }
  const linearMs = performance.now() - tLinear0;

  const tBvh0 = performance.now();
  for (let round = 0; round < rounds; round++) {
    for (const ray of rays) raycastSceneBvh(bvh, ray);
  }
  const bvhMs = performance.now() - tBvh0;

  const speedup = linearMs / Math.max(bvhMs, 1e-6);
  console.log(
    `[BVH 500-box benchmark] build=${buildMs.toFixed(2)}ms | ` +
    `linear(${rounds * rays.length} rays)=${linearMs.toFixed(2)}ms | ` +
    `bvh=${bvhMs.toFixed(2)}ms | speedup=${speedup.toFixed(1)}x | ` +
    `avgEntries/ray=${avgBvhEntriesPerRay.toFixed(2)}/500 | ` +
    `triReduction=${(triReduction * 100).toFixed(1)}%`,
  );
  assert.ok(bvhMs < linearMs, `expected BVH (${bvhMs.toFixed(2)}ms) to be faster than linear (${linearMs.toFixed(2)}ms)`);
});
