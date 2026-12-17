import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep, brepMassProperties, tessellateBrep } from '../dist/index.js';
import { weldPositions27 } from '../dist/core/spatial-vertex-welder.js';

function analyzeMeshWatertight(mesh, tol = 1e-4) {
  const pos = mesh.positions;
  const idx = mesh.indices;
  const welded = weldPositions27(pos, tol);
  const edgeCounts = new Map();
  let degenerate = 0;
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
  return { nTris, boundary, nonManifold, degenerate, signedVolume: signedVolume6 / 6 };
}

const slotLoop = [
  { kind: 'line', start: [6, 0] },
  { kind: 'arc', start: [24, 0], center: [24, 6], direction: 'ccw' },
  { kind: 'line', start: [24, 12] },
  { kind: 'arc', start: [6, 12], center: [6, 6], direction: 'ccw' },
];
const expectedSingleSlotVolume = (18 * 12 + Math.PI * 6 * 6) * 10;

test('#4243: extruded slot mirrored across yz at offset -5 produces strict-valid watertight meshes (0 non-manifold edges)', () => {
  const doc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's0', kind: 'sketch', profile: 'loop', segments: slotLoop },
      { id: 'e0', kind: 'extrude', sketch: 's0', height: 10 },
      { id: 't1', kind: 'translate', target: 'e0', offset: [5, 0, 0] },
      { id: 'm0', kind: 'mirror', target: 't1', plane: 'yz', keep: true },
      { id: 't2', kind: 'translate', target: 'm0', offset: [-5, 0, 0] },
    ],
  };

  const res = evaluateCadPart(doc);
  assert.ok(res.outputs.length >= 1);
  let totalVol = 0;
  for (const out of res.outputs) {
    const chk = checkBrep(out.brep, { strict: true });
    assert.equal(chk.valid, true, `strict B-rep invalid: ${chk.issues.join('; ')}`);
    totalVol += brepMassProperties(out.brep, 1).volume;

    for (const spq of [8, 16]) {
      const stats = analyzeMeshWatertight(tessellateBrep(out.brep, { segmentsPerQuarter: spq }), 1e-4);
      assert.equal(stats.boundary, 0, `spq=${spq}: boundary=${stats.boundary}`);
      assert.equal(stats.nonManifold, 0, `spq=${spq}: nonManifold=${stats.nonManifold}`);
      assert.equal(stats.degenerate, 0, `spq=${spq}: degenerate=${stats.degenerate}`);
    }
  }
  assert.ok(
    Math.abs(totalVol - 2 * expectedSingleSlotVolume) < 1e-3,
    `expected volume ${(2 * expectedSingleSlotVolume).toFixed(3)}, got ${totalVol.toFixed(3)}`,
  );
});

test('#4243 tangent variant: extruded slot mirrored across yz at x=0 (keep=true) yields two strict-valid watertight bodies', () => {
  const doc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's0', kind: 'sketch', profile: 'loop', segments: slotLoop },
      { id: 'e0', kind: 'extrude', sketch: 's0', height: 10 },
      { id: 'm0', kind: 'mirror', target: 'e0', plane: 'yz', keep: true },
    ],
  };

  const res = evaluateCadPart(doc);
  assert.equal(res.outputs.length, 2);
  for (const out of res.outputs) {
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    const vol = brepMassProperties(out.brep, 1).volume;
    assert.ok(Math.abs(vol - expectedSingleSlotVolume) < 1e-3);
    const stats = analyzeMeshWatertight(tessellateBrep(out.brep, { segmentsPerQuarter: 8 }), 1e-4);
    assert.equal(stats.boundary, 0);
    assert.equal(stats.nonManifold, 0);
    assert.equal(stats.degenerate, 0);
  }
});
