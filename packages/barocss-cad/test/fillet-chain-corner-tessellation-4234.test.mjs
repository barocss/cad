// #4234: top fillet followed by vertical edge fillet on a box produces near-tangent
// cylinder-cylinder intersection edges; cylinderTriangles must guard against sliver-fan
// bisection cascades so the resulting mesh stays watertight and manifold under diagnoseMesh.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, diagnoseMesh, evaluateCadPart, massPropertiesOf, tessellateBrep } from '../dist/index.js';
import { part } from '../dist/api/index.js';

function verifyFilletChain(name, build) {
  const out = evaluateCadPart(build().doc).outputs[0];
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true, `${name}: B-rep must be strictly valid`);

  const mesh = tessellateBrep(out.brep);
  const tris = mesh.indices.length / 3;
  assert.ok(tris < 1200, `${name}: expected compact mesh (<1200 tris), got ${tris}`);

  const diag = diagnoseMesh(mesh.positions, mesh.indices);
  assert.equal(diag.closed, true, `${name}: mesh must be closed`);
  assert.equal(diag.nonManifoldEdges, 0, `${name}: expected 0 non-manifold edges, got ${diag.nonManifoldEdges}`);
  assert.equal(diag.inconsistentEdges, 0, `${name}: expected 0 inconsistent edges, got ${diag.inconsistentEdges}`);
  assert.equal(diag.duplicates, 0, `${name}: expected 0 duplicate triangles, got ${diag.duplicates}`);
  assert.equal(diag.pieces, 1, `${name}: expected 1 connected piece, got ${diag.pieces}`);
  assert.equal(diag.floaters, 0, `${name}: expected 0 floaters, got ${diag.floaters}`);

  const vol = massPropertiesOf(out, 1).volume;
  const relErr = Math.abs(diag.pieceVolumes[0] - vol) / vol;
  assert.ok(relErr < 0.005, `${name}: mesh volume relErr=${relErr} exceeds 0.5%`);
}

test('#4234: top fillet r=2 followed by all 4 vertical fillets r=1.5 tessellates watertight and manifold', () => {
  verifyFilletChain('all 4 vertical', () =>
    part('b')
      .box({ w: 50, d: 36, h: 20 })
      .fillet(b => b.faces().facing('+z').edges().straight(), { radius: 2 })
      .fillet(b => b.edges().along('z'), { radius: 1.5 }),
  );
});

test('#4234: top fillet r=2 followed by 1 vertical fillet r=1.5 tessellates watertight and manifold', () => {
  verifyFilletChain('1 vertical', () =>
    part('b')
      .box({ w: 50, d: 36, h: 20 })
      .fillet(b => b.faces().facing('+z').edges().straight(), { radius: 2 })
      .fillet(b => b.edges().along('z').first(1), { radius: 1.5 }),
  );
});
