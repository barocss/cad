import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  checkBrep,
  coTessellateBrepWatertight,
  transformBrep,
  validateExportMesh,
  verifyWatertightCoTessellation,
} from '../dist/index.js';
import { createCylinderBrep } from '../dist/api/index.js';

test('coTessellateBrepWatertight: near-tangent tilted cylinder difference (dy=1e-6) stays watertight and manifold (#4616)', () => {
  const c1 = createCylinderBrep(10, 40);

  for (const deg of [60, 75]) {
    const rad = (deg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const c2 = transformBrep(createCylinderBrep(10, 50), {
      matrix: [c, 0, s, 0, 1, 0, -s, 0, c],
      offset: [-17.5, 1e-6, 2],
    });

    const brep = booleanAnalytic(c1, c2, 'difference');
    assert.equal(checkBrep(brep, { strict: true }).valid, true, `deg=${deg}: B-Rep must be strict-valid`);

    const ct = coTessellateBrepWatertight(brep);
    assert.equal(ct.verification.isWatertight, true, `deg=${deg}: must be watertight`);
    assert.equal(ct.verification.isManifold, true, `deg=${deg}: must be manifold`);
    assert.equal(ct.verification.openBoundaryEdgeCount, 0, `deg=${deg}: 0 open boundary edges`);
    assert.equal(ct.verification.nonManifoldEdgeCount, 0, `deg=${deg}: 0 non-manifold edges`);
    assert.equal(ct.verification.degenerateTriangleCount, 0, `deg=${deg}: 0 degenerate triangles`);

    const reverify = verifyWatertightCoTessellation(ct.mesh);
    assert.equal(reverify.isWatertight, true, `deg=${deg}: standalone re-verification must stay watertight`);
    assert.equal(reverify.isManifold, true, `deg=${deg}: standalone re-verification must stay manifold`);
    assert.equal(reverify.nonManifoldEdgeCount, 0, `deg=${deg}: standalone re-verification 0 non-manifold edges`);

    const stl = validateExportMesh(ct.mesh.positions, ct.mesh.indices, { format: 'stl' });
    assert.equal(stl.ok, true, `deg=${deg}: STL export validation must pass (${JSON.stringify(stl.issues)})`);
  }
});
