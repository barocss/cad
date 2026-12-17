import test from 'node:test';
import assert from 'node:assert/strict';
import { part } from '../dist/api/index.js';
import { evaluateCadPart, checkBrep, brepMassProperties, tessellateBrep } from '../dist/index.js';
import { weldPositions27 } from '../dist/core/spatial-vertex-welder.js';

function analyzeMeshWatertight(mesh, tol = 1e-4) {
  const pos = mesh.positions;
  const idx = mesh.indices;
  const welded = weldPositions27(pos, tol);
  const edgeCounts = new Map();
  const triSet = new Set();
  let degenerate = 0;
  let duplicate = 0;
  let signedVolume6 = 0;

  const nTris = idx.length / 3;
  for (let t = 0; t < nTris; t++) {
    const i0 = idx[t * 3];
    const i1 = idx[t * 3 + 1];
    const i2 = idx[t * 3 + 2];
    const w0 = welded.remap[i0];
    const w1 = welded.remap[i1];
    const w2 = welded.remap[i2];
    if (w0 === w1 || w1 === w2 || w2 === w0) {
      degenerate++;
      continue;
    }
    const triKey = [w0, w1, w2].sort((a, b) => a - b).join(':');
    if (triSet.has(triKey)) duplicate++;
    triSet.add(triKey);

    const ax = pos[i0 * 3], ay = pos[i0 * 3 + 1], az = pos[i0 * 3 + 2];
    const bx = pos[i1 * 3], by = pos[i1 * 3 + 1], bz = pos[i1 * 3 + 2];
    const cx = pos[i2 * 3], cy = pos[i2 * 3 + 1], cz = pos[i2 * 3 + 2];
    signedVolume6 +=
      ax * (by * cz - bz * cy) -
      ay * (bx * cz - bz * cx) +
      az * (bx * cy - by * cx);

    for (const [u, v] of [[w0, w1], [w1, w2], [w2, w0]]) {
      const ek = u < v ? `${u}:${v}` : `${v}:${u}`;
      edgeCounts.set(ek, (edgeCounts.get(ek) ?? 0) + 1);
    }
  }
  let boundary = 0;
  let nonManifold = 0;
  for (const count of edgeCounts.values()) {
    if (count === 1) boundary++;
    else if (count > 2) nonManifold++;
  }
  return { nTris, boundary, nonManifold, degenerate, duplicate, signedVolume: signedVolume6 / 6 };
}

test('#4297: top fillet band overlapping through-hole opening tessellates watertight without triangle explosion', () => {
  const p = part('fillet-hole-overlap-4297')
    .box({ w: 77.8429, d: 25.8348, h: 30.7885 })
    .hole(b => b.faces().facing('+z'), { d: 3.7434 * 2, x: 16.2055, y: 6.4562 })
    .fillet(b => b.edges().atZ(30.7885).straight(), { radius: 2.9048 });

  const [out] = evaluateCadPart(p.doc).outputs;
  const chk = checkBrep(out.brep, { strict: true });
  assert.equal(chk.valid, true, `strict B-rep invalid: ${chk.issues.join('; ')}`);

  const brepVol = brepMassProperties(out.brep, 1).volume;
  assert.ok(brepVol > 60000 && brepVol < 60500, `unexpected B-rep volume: ${brepVol}`);

  for (const [spq, maxTris] of [[8, 900], [16, 2500], [32, 8000]]) {
    const mesh = tessellateBrep(out.brep, { segmentsPerQuarter: spq });
    const stats4 = analyzeMeshWatertight(mesh, 1e-4);
    const stats6 = analyzeMeshWatertight(mesh, 1e-6);
    assert.equal(stats4.boundary, 0, `spq=${spq} tol=1e-4: expected 0 boundary edges, got ${stats4.boundary}`);
    assert.equal(stats4.nonManifold, 0, `spq=${spq} tol=1e-4: expected 0 non-manifold edges, got ${stats4.nonManifold}`);
    assert.equal(stats4.duplicate, 0, `spq=${spq} tol=1e-4: expected 0 duplicate triangles, got ${stats4.duplicate}`);
    assert.ok(stats4.degenerate <= 2, `spq=${spq} tol=1e-4: expected <=2 B-rep boundary micro-edge tris, got ${stats4.degenerate}`);
    assert.equal(stats6.boundary, 0, `spq=${spq} tol=1e-6: expected 0 boundary edges, got ${stats6.boundary}`);
    assert.equal(stats6.nonManifold, 0, `spq=${spq} tol=1e-6: expected 0 non-manifold edges, got ${stats6.nonManifold}`);
    assert.equal(stats6.degenerate, 0, `spq=${spq} tol=1e-6: expected 0 degenerate triangles, got ${stats6.degenerate}`);
    assert.equal(stats6.duplicate, 0, `spq=${spq} tol=1e-6: expected 0 duplicate triangles, got ${stats6.duplicate}`);
    assert.ok(stats4.nTris <= maxTris, `spq=${spq}: triangle explosion (${stats4.nTris} > ${maxTris})`);
    const relErr = Math.abs(stats6.signedVolume - brepVol) / brepVol;
    assert.ok(relErr < 1e-3, `spq=${spq}: mesh volume relErr ${(relErr * 100).toFixed(4)}% >= 0.1%`);
  }
});

test('#4297 control: non-overlapping hole clearance stays watertight and compact', () => {
  const p = part('fillet-hole-clear-4297')
    .box({ w: 77.8429, d: 25.8348, h: 30.7885 })
    .hole(b => b.faces().facing('+z'), { d: 3.7434 * 2, x: 16.2055, y: 7.0 })
    .fillet(b => b.edges().atZ(30.7885).straight(), { radius: 2.9048 });

  const [out] = evaluateCadPart(p.doc).outputs;
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  const stats = analyzeMeshWatertight(tessellateBrep(out.brep, { segmentsPerQuarter: 8 }), 1e-4);
  assert.equal(stats.boundary, 0);
  assert.equal(stats.nonManifold, 0);
  assert.equal(stats.degenerate, 0);
  assert.ok(stats.nTris <= 600, `expected compact mesh, got ${stats.nTris} tris`);
});
