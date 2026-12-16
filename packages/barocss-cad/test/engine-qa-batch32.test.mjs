import test from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyCadPart,
  evaluateCadPart,
  outputOf,
  transformBrep,
  booleanAnalytic,
  checkBrep,
  coTessellateBrepWatertight,
  decimateMesh,
  diagnoseMesh,
} from '../dist/index.js';
import { part } from '../dist/api/index.js';

test('#4527 decimateMesh preserves closed 2-manifold tangent multi-body meshes without cross-welding', () => {
  const p = part('tan').cylinder({ r: 5, h: 10 }).linearPattern({ axis: 'x', spacing: 10, count: 3 });
  const brep = outputOf(evaluateCadPart(p.doc), p.doc.features.at(-1).id).brep;
  const wt = coTessellateBrepWatertight(brep);

  const inDiag = diagnoseMesh(wt.mesh.positions, wt.mesh.indices);
  assert.equal(inDiag.closed, true);
  assert.equal(inDiag.nonManifoldEdges, 0);

  const dec = decimateMesh(wt.mesh.positions, wt.mesh.indices, { ratio: 0.6 });
  const outDiag = diagnoseMesh(dec.positions, dec.indices);
  assert.equal(outDiag.closed, true, `expected closed=true after decimation, got ${JSON.stringify(outDiag)}`);
  assert.equal(outDiag.nonManifoldEdges, 0, `expected nonManifoldEdges=0, got ${outDiag.nonManifoldEdges}`);
});

test('#4526 coTessellateBrepWatertight reports isWatertight=true and tJunctionCount=0 on eccentric oblique cylinder Booleans (45..90 deg)', () => {
  const rotX = (deg) => {
    const r = (deg * Math.PI) / 180;
    const c = Math.cos(r);
    const s = Math.sin(r);
    return [1, 0, 0, 0, c, -s, 0, s, c];
  };
  const makeCyl = (radius, height, offset, matrix = [1, 0, 0, 0, 1, 0, 0, 0, 1]) => {
    const res = evaluateCadPart({
      ...emptyCadPart(),
      features: [
        {
          id: 's',
          kind: 'sketch',
          plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
          profile: 'circle',
          center: [0, 0],
          radius,
        },
        { id: 'e', kind: 'extrude', sketch: 's', height },
      ],
    });
    const brep = Object.values(res.outputs).find((o) => o?.brep)?.brep;
    return transformBrep(brep, { matrix, offset });
  };

  const A = makeCyl(6, 20, [0, 0, -10]);
  for (const deg of [45, 60, 90]) {
    const B = makeCyl(5, 24, [3, 10, -5], rotX(deg));
    for (const op of ['intersection', 'difference']) {
      const r = booleanAnalytic(A, B, op);
      assert.equal(checkBrep(r, { strict: true }).valid, true, `${deg} ${op} strict B-rep`);
      const v = coTessellateBrepWatertight(r).verification;
      assert.equal(v.isWatertight, true, `${deg} ${op} watertight (tj=${v.tJunctionCount}, ob=${v.openBoundaryEdgeCount}, nm=${v.nonManifoldEdgeCount})`);
      assert.equal(v.tJunctionCount, 0, `${deg} ${op} tJunctionCount`);
      assert.equal(v.openBoundaryEdgeCount, 0, `${deg} ${op} openBoundaryEdgeCount`);
      assert.equal(v.nonManifoldEdgeCount, 0, `${deg} ${op} nonManifoldEdgeCount`);
    }
  }
});
