import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeAmManifoldAndSupports,
  build3mfModelXml,
  generateTpmsLatticeMesh,
} from '../src/index.ts';

function makeBoxMesh(ox, oy, oz, dx, dy, dz) {
  const positions = new Float32Array([
    ox, oy, oz, ox + dx, oy, oz, ox + dx, oy + dy, oz, ox, oy + dy, oz,
    ox, oy, oz + dz, ox + dx, oy, oz + dz, ox + dx, oy + dy, oz + dz, ox, oy + dy, oz + dz,
  ]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, // -Z bottom
    4, 5, 6, 4, 6, 7, // +Z top
    0, 1, 5, 0, 5, 4, // -Y front
    2, 3, 7, 2, 7, 6, // +Y back
    0, 4, 7, 0, 7, 3, // -X left
    1, 2, 6, 1, 6, 5, // +X right
  ]);
  return {
    positions,
    indices,
    vertexCount: 8,
    triangleCount: 12,
  };
}

test('#3810 [1]: analyzeAmManifoldAndSupports honors arbitrary non-+Z buildDirection for tree supports', () => {
  // Elevated box floating in +Y: [0..10] x [10..20] x [0..10] + base plate at y=[0..2]
  // Under buildDirection = [0, 1, 0], the -Y face at y = 10 is an overhang (heightAboveBed = 10 mm along +Y)!
  const b1 = makeBoxMesh(0, 0, 0, 20, 2, 20);
  const b2 = makeBoxMesh(4, 10, 4, 12, 10, 12);
  const positions = new Float32Array(b1.positions.length + b2.positions.length);
  positions.set(b1.positions, 0);
  positions.set(b2.positions, b1.positions.length);
  const indices = new Uint32Array(b1.indices.length + b2.indices.length);
  indices.set(b1.indices, 0);
  for (let i = 0; i < b2.indices.length; i++) {
    indices[b1.indices.length + i] = b2.indices[i] + 8;
  }
  const mesh = { positions, indices, vertexCount: 16, triangleCount: 24 };

  const repY = analyzeAmManifoldAndSupports(mesh, { buildDirection: [0, 1, 0], supportSpacingMM: 4 });
  assert.ok(repY.printability.overhangTriangleCount > 0, 'expected -Y overhang faces along +Y buildDirection');
  assert.ok(repY.treeSupports.length > 0, 'must synthesize tree supports for non-+Z buildDirection');
  for (const sup of repY.treeSupports) {
    assert.ok(Math.abs(sup.tip[1] - 10) < 0.05, `tip.y=${sup.tip[1]} expected 10`);
    assert.ok(Math.abs(sup.base[1] - 0) < 0.05, `base.y=${sup.base[1]} expected 0 (projected onto y=0 build plane)`);
    assert.ok(Math.abs(sup.tip[0] - sup.base[0]) < 0.05, 'support shaft must be parallel to +Y');
    assert.ok(Math.abs(sup.tip[2] - sup.base[2]) < 0.05, 'support shaft must be parallel to +Y');
    assert.ok(Math.abs(sup.heightMM - 10) < 0.05, `heightMM=${sup.heightMM} expected 10`);
  }

  // Also test tilted buildDirection = [1, 2, 0] (normalized [1/sqrt(5), 2/sqrt(5), 0], -Y face at ~26.6 deg < 45 deg)
  const repDiag = analyzeAmManifoldAndSupports(mesh, { buildDirection: [1, 2, 0], supportSpacingMM: 4 });
  assert.ok(repDiag.treeSupports.length > 0);
  const invSqrt5 = 1 / Math.sqrt(5);
  for (const sup of repDiag.treeSupports) {
    const dx = sup.tip[0] - sup.base[0];
    const dy = sup.tip[1] - sup.base[1];
    const dz = sup.tip[2] - sup.base[2];
    const h = Math.hypot(dx, dy, dz);
    assert.ok(Math.abs(h - sup.heightMM) < 0.05);
    assert.ok(Math.abs(dx / h - invSqrt5) < 0.02);
    assert.ok(Math.abs(dy / h - 2 * invSqrt5) < 0.02);
    assert.ok(Math.abs(dz / h) < 0.02);
  }
});

test('#3810 [2]: analyzeAmManifoldAndSupports rejects non-orientable flipped faces & degenerate triangles from watertight', () => {
  const goodBox = makeBoxMesh(0, 0, 0, 10, 10, 10);
  const repGood = analyzeAmManifoldAndSupports(goodBox);
  assert.equal(repGood.watertight, true);
  assert.equal(repGood.boundaryEdgeCount, 0);
  assert.equal(repGood.nonManifoldEdgeCount, 0);

  // Flip winding of the top face (+Z, triangles 2 & 3 -> indices 6..11) so edges have 2 identical half-edges!
  const flippedIndices = new Uint32Array(goodBox.indices);
  [flippedIndices[7], flippedIndices[8]] = [flippedIndices[8], flippedIndices[7]];
  [flippedIndices[10], flippedIndices[11]] = [flippedIndices[11], flippedIndices[10]];
  const repFlipped = analyzeAmManifoldAndSupports({ ...goodBox, indices: flippedIndices });
  assert.equal(repFlipped.watertight, false, 'flipped face creates non-orientable seam -> MUST NOT be watertight');
});

test('#3810 [3]: generateTpmsLatticeMesh with isoThreshold=0 network gyroid emits zero degenerate zero-area triangles', () => {
  const lattice = generateTpmsLatticeMesh({
    kind: 'gyroid',
    mode: 'network',
    bounds: [0, 0, 0, 10, 10, 10],
    cellSizeMM: 10,
    isoThreshold: 0,
    resolution: [6, 6, 6],
  });
  assert.ok(lattice.triangleCount > 0);
  const pos = lattice.positions;
  const idx = lattice.indices;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i], b = idx[i + 1], c = idx[i + 2];
    assert.ok(a !== b && b !== c && a !== c, 'triangle must have distinct vertices');
    const ax = pos[b * 3] - pos[a * 3], ay = pos[b * 3 + 1] - pos[a * 3 + 1], az = pos[b * 3 + 2] - pos[a * 3 + 2];
    const bx = pos[c * 3] - pos[a * 3], by = pos[c * 3 + 1] - pos[a * 3 + 1], bz = pos[c * 3 + 2] - pos[a * 3 + 2];
    const area2 = Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
    assert.ok(area2 > 1e-12, `found degenerate zero-area triangle at ${i / 3} (2*area=${area2})`);
  }
});

test('#3810 [4]: build3mfModelXml avoids materialResourceId collision with obj.id===1000 and rejects NaN/Infinity coordinates', () => {
  const box = makeBoxMesh(0, 0, 0, 10, 10, 10);
  const xml = build3mfModelXml(
    [{ id: 1000, name: 'part_1000', mesh: box, materialIndex: 0 }],
    { materials: [{ name: 'PA12', displayColor: '#CCCCCCFF' }] },
  );
  assert.ok(xml.includes('<basematerials id="1001">'), 'basematerials id must dynamically avoid collision with obj.id=1000');
  assert.ok(xml.includes('<object id="1000" type="model" name="part_1000" pid="1001" pindex="0">'));

  // Non-finite vertex coordinates must throw instead of emitting NaN/Infinity into XML
  const badPos = new Float32Array(box.positions);
  badPos[3] = Number.NaN;
  assert.throws(
    () => build3mfModelXml([{ id: 1, mesh: { ...box, positions: badPos } }]),
    /non-finite/i,
  );
  const infPos = new Float32Array(box.positions);
  infPos[4] = Number.POSITIVE_INFINITY;
  assert.throws(
    () => build3mfModelXml([{ id: 1, mesh: { ...box, positions: infPos } }]),
    /non-finite/i,
  );
});
