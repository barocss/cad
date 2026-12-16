import test from 'node:test';
import assert from 'node:assert/strict';

import {
  booleanAnalytic,
  checkBrep,
  tessellateBrep,
  transformBrep,
} from '../dist/index.js';
import { createCylinderBrep } from '../dist/api/index.js';
import { validateExportMesh } from '../dist/io/index.js';

test('#4389: equal-radius orthogonal cylinders with near-tangent offset (dy=0, 1e-6..1e-3 mm) tessellate watertight with zero degenerate triangles', () => {
  const cylZ = transformBrep(createCylinderBrep(10, 40), {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    offset: [0, 0, -20],
  });
  const cylXBase = transformBrep(cylZ, {
    matrix: [0, 0, 1, 0, 1, 0, -1, 0, 0],
    offset: [0, 0, 0],
  });

  for (const dy of [0, 1e-6, 1e-5, 1e-4, 1e-3]) {
    const cylX = transformBrep(cylXBase, {
      matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      offset: [0, dy, 0],
    });
    for (const op of ['union', 'difference']) {
      const res = booleanAnalytic(cylZ, cylX, op);
      const strict = checkBrep(res, { strict: true });
      assert.equal(strict.valid, true, `dy=${dy} op=${op} strict check failed`);

      const mesh = tessellateBrep(res);
      const triCount = mesh.indices.length / 3;
      assert.ok(triCount > 0 && triCount < 10_000, `dy=${dy} op=${op} unexpected triangle count ${triCount}`);

      const report = validateExportMesh(mesh.positions, mesh.indices, { format: 'stl' });
      assert.equal(
        report.ok,
        true,
        `dy=${dy} op=${op} STL export validation failed: ${report.issues.map(i => `${i.code}:${i.message}`).join('; ')}`,
      );
      assert.equal(report.metrics.openBoundaryEdgeCount, 0, `dy=${dy} op=${op} open edges`);
      assert.equal(report.metrics.degenerateTriangleCount, 0, `dy=${dy} op=${op} degenerate triangles`);
      assert.equal(report.metrics.nonManifoldEdgeCount, 0, `dy=${dy} op=${op} non-manifold edges`);
    }
  }
});
