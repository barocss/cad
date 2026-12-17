import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  booleanTolerant,
  checkBrep,
  coTessellateBrepWatertight,
  tessellateBrep,
  transformBrep,
  validateExportMesh,
  verifyWatertightCoTessellation,
} from '../dist/index.js';
import { createCylinderBrep } from '../dist/api/index.js';

describe('#4594 & #4595: 45-deg tilted near-tangent equal-radius cylinders', () => {
  it('passes strict booleanAnalytic/booleanTolerant and watertight STL tessellation across dy in [0..1e-3]', () => {
    const s = Math.SQRT1_2;
    const c1 = createCylinderBrep(10, 40);

    for (const dy of [0, 1e-6, 1e-5, 1e-4, 1e-3]) {
      const c3 = transformBrep(createCylinderBrep(10, 50), {
        matrix: [s, 0, s, 0, 1, 0, -s, 0, s],
        offset: [-17.5, dy, 2],
      });

      for (const op of ['union', 'difference', 'intersection']) {
        const brep = booleanAnalytic(c1, c3, op);
        const strict = checkBrep(brep, { strict: true });
        assert.equal(strict.valid, true, `analytic dy=${dy} ${op} strict failed: ${strict.issues.join('; ')}`);

        const tolRes = booleanTolerant(c1, c3, op);
        const tolStrict = checkBrep(tolRes.brep, { strict: true });
        assert.equal(tolStrict.valid, true, `tolerant dy=${dy} ${op} strict failed: ${tolStrict.issues.join('; ')}`);

        const m = tessellateBrep(brep);
        const stl1 = validateExportMesh(m.positions, m.indices, { format: 'stl' });
        assert.equal(stl1.ok, true, `tessellateBrep dy=${dy} ${op} STL failed: open=${stl1.metrics.openBoundaryEdgeCount}, deg=${stl1.metrics.degenerateTriangleCount}`);
        assert.equal(stl1.metrics.openBoundaryEdgeCount, 0);
        assert.equal(stl1.metrics.degenerateTriangleCount, 0);

        if (dy === 1e-6) {
          const ct = coTessellateBrepWatertight(brep);
          assert.equal(ct.verification.isWatertight, true, `cotess dy=${dy} ${op} verification failed`);
          assert.equal(ct.verification.openBoundaryEdgeCount, 0);
          assert.equal(ct.verification.degenerateTriangleCount, 0);

          const stl2 = validateExportMesh(ct.mesh.positions, ct.mesh.indices, { format: 'stl' });
          assert.equal(stl2.ok, true, `cotess dy=${dy} ${op} STL failed: open=${stl2.metrics.openBoundaryEdgeCount}, deg=${stl2.metrics.degenerateTriangleCount}`);
          assert.equal(stl2.metrics.openBoundaryEdgeCount, 0);
          assert.equal(stl2.metrics.degenerateTriangleCount, 0);
        }
      }
    }
  });

  it('verifyWatertightCoTessellation reports sub-1e-12 area degenerate triangles as non-watertight', () => {
    // Closed tetrahedron with one face replaced by a collinear sub-1e-12 degenerate triangle
    // plus its adjacent non-degenerate triangles, verifying degenerate detection and open edges.
    const positions = new Float64Array([
      0, 0, 0,
      10, 0, 0,
      0, 10, 0,
      0, 0, 10,
      5, 1e-15, 0, // nearly collinear on edge (0, 1)
    ]);
    const indices = new Uint32Array([
      0, 2, 1,
      0, 1, 3,
      1, 2, 3,
      2, 0, 3,
      0, 4, 1, // area = 0.5 * 10 * 1e-15 = 5e-15 <= 1e-12
    ]);
    const report = verifyWatertightCoTessellation({ positions, indices });
    assert.equal(report.degenerateTriangleCount, 1);
    assert.equal(report.isWatertight, false);
  });
});
