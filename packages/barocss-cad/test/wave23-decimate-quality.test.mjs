import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decimateMesh,
  diagnoseMesh,
  evaluateCadPart,
  outputOf,
  tessellateBrep,
} from '../dist/index.js';
import { part } from '../dist/api/index.js';

const TWO_SQRT3 = 2 * Math.sqrt(3);

function meshMetrics(positions, indices) {
  const nt = indices.length / 3;
  const directedEdges = new Map();
  let volume = 0;
  let allMinQ = Infinity;
  let allSumQ = 0;
  let topCount = 0;
  let topMinQ = Infinity;
  let topSumQ = 0;

  for (let t = 0; t < nt; t++) {
    const ia = indices[3 * t];
    const ib = indices[3 * t + 1];
    const ic = indices[3 * t + 2];

    for (let k = 0; k < 3; k++) {
      const u = indices[3 * t + k];
      const v = indices[3 * t + ((k + 1) % 3)];
      const key = `${u}>${v}`;
      directedEdges.set(key, (directedEdges.get(key) ?? 0) + 1);
    }

    const ax = positions[3 * ia], ay = positions[3 * ia + 1], az = positions[3 * ia + 2];
    const bx = positions[3 * ib], by = positions[3 * ib + 1], bz = positions[3 * ib + 2];
    const cx = positions[3 * ic], cy = positions[3 * ic + 1], cz = positions[3 * ic + 2];

    volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;

    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const bcx = cx - bx, bcy = cy - by, bcz = cz - bz;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const area2 = Math.hypot(nx, ny, nz);
    const e2 = (abx * abx + aby * aby + abz * abz) + (acx * acx + acy * acy + acz * acz) + (bcx * bcx + bcy * bcy + bcz * bcz);
    const q = e2 > 0 ? (TWO_SQRT3 * area2) / e2 : 0;

    if (q < allMinQ) allMinQ = q;
    allSumQ += q;

    if (Math.abs(az - 5) < 1e-4 && Math.abs(bz - 5) < 1e-4 && Math.abs(cz - 5) < 1e-4) {
      topCount++;
      if (q < topMinQ) topMinQ = q;
      topSumQ += q;
    }
  }

  let openBoundaryEdges = 0;
  let nonManifoldEdges = 0;
  for (const [key, count] of directedEdges) {
    if (count > 1) nonManifoldEdges++;
    const [u, v] = key.split('>');
    if (!directedEdges.has(`${v}>${u}`)) openBoundaryEdges++;
  }

  return {
    triangles: nt,
    volume,
    openBoundaryEdges,
    nonManifoldEdges,
    allMinQ,
    allMeanQ: allSumQ / Math.max(1, nt),
    topCount,
    topMinQ,
    topMeanQ: topSumQ / Math.max(1, topCount),
  };
}

function countHoleRimVertices(positions, cx, cy, radius, zPlane) {
  const nv = positions.length / 3;
  let count = 0;
  let maxRadialError = 0;
  for (let v = 0; v < nv; v++) {
    const x = positions[3 * v];
    const y = positions[3 * v + 1];
    const z = positions[3 * v + 2];
    if (Math.abs(z - zPlane) > 0.1) continue;
    const r = Math.hypot(x - cx, y - cy);
    if (Math.abs(r - radius) < 0.35) {
      count++;
      maxRadialError = Math.max(maxRadialError, Math.abs(r - radius));
    }
  }
  return { count, maxRadialError };
}

test('Wave23: NEMA-17 bracket decimation (ratio 0.5) preserves watertight manifold, volume, M3 bolt hole circularity, and planar triangulation quality', () => {
  const bracket = part('nema17')
    .box({ w: 42, d: 42, h: 5, x: -21, y: -21, z: 0 })
    .subtract(t => t.cylinder({ r: 11, h: 7, x: 0, y: 0, z: -1 }))
    .subtract(t => t.cylinder({ r: 1.6, h: 7, x: -15.5, y: -15.5, z: -1 }))
    .subtract(t => t.cylinder({ r: 1.6, h: 7, x: 15.5, y: -15.5, z: -1 }))
    .subtract(t => t.cylinder({ r: 1.6, h: 7, x: 15.5, y: 15.5, z: -1 }))
    .subtract(t => t.cylinder({ r: 1.6, h: 7, x: -15.5, y: 15.5, z: -1 }));

  const snap = evaluateCadPart(bracket.doc);
  const brep = outputOf(snap, bracket.doc.features.at(-1).id).brep;
  const raw = tessellateBrep(brep);

  const before = meshMetrics(raw.positions, raw.indices);
  const dec = decimateMesh(raw.positions, raw.indices, { ratio: 0.5 });
  const after = meshMetrics(dec.positions, dec.indices);
  const diag = diagnoseMesh(dec.positions, dec.indices);

  // 1. Target triangle count reached and watertight closed 2-manifold preserved.
  assert.ok(dec.report.trianglesAfter <= Math.floor(0.5 * before.triangles), `expected <= 50% triangles, got ${dec.report.trianglesAfter}/${before.triangles}`);
  assert.equal(after.openBoundaryEdges, 0, `expected 0 open boundary edges, got ${after.openBoundaryEdges}`);
  assert.equal(after.nonManifoldEdges, 0, `expected 0 non-manifold edges, got ${after.nonManifoldEdges}`);
  assert.equal(diag.closed, true, `expected closed watertight mesh, got ${JSON.stringify(diag)}`);
  assert.equal(diag.nonManifoldEdges, 0, `expected diagnoseMesh nonManifoldEdges=0, got ${diag.nonManifoldEdges}`);
  assert.equal(diag.holes.length, 0, `expected 0 holes, got ${diag.holes.length}`);

  // 2. Volume conservation (< 2%).
  const relVolErr = Math.abs(after.volume - before.volume) / Math.abs(before.volume);
  assert.ok(relVolErr < 0.02, `volume error ${(relVolErr * 100).toFixed(3)}% exceeds 2% (${after.volume.toFixed(2)} vs ${before.volume.toFixed(2)})`);

  // 3. Planar top face triangle quality cleanly improved over raw unflipped tessellation.
  assert.ok(after.topMinQ > before.topMinQ * 5, `expected topMinQ to improve cleanly: ${after.topMinQ} vs ${before.topMinQ}`);
  assert.ok(after.topMeanQ > before.topMeanQ * 1.5, `expected topMeanQ to improve cleanly: ${after.topMeanQ} vs ${before.topMeanQ}`);
  assert.ok(after.allMinQ > before.allMinQ * 5, `expected overall allMinQ to improve cleanly: ${after.allMinQ} vs ${before.allMinQ}`);

  // 4. All 4 small Ø3.2 mm M3 corner bolt holes preserve circularity (no collapse to < 6 sides).
  const m3Centers = [
    [-15.5, -15.5],
    [15.5, -15.5],
    [15.5, 15.5],
    [-15.5, 15.5],
  ];
  for (const [cx, cy] of m3Centers) {
    for (const zPlane of [0, 5]) {
      const rim = countHoleRimVertices(dec.positions, cx, cy, 1.6, zPlane);
      assert.ok(rim.count >= 6, `M3 hole at (${cx}, ${cy}, z=${zPlane}) collapsed to ${rim.count} sides (< 6)`);
      assert.ok(rim.maxRadialError < 0.2, `M3 hole at (${cx}, ${cy}, z=${zPlane}) radial error ${rim.maxRadialError} too large`);
    }
  }

  // 5. Center Ø22 mm bore also preserves clean circularity.
  const boreTop = countHoleRimVertices(dec.positions, 0, 0, 11, 5);
  assert.ok(boreTop.count >= 12, `center bore collapsed to ${boreTop.count} sides`);

  // 6. Deterministic output.
  const dec2 = decimateMesh(raw.positions, raw.indices, { ratio: 0.5, measure: false });
  assert.deepEqual(Array.from(dec2.positions), Array.from(dec.positions));
  assert.deepEqual(Array.from(dec2.indices), Array.from(dec.indices));
});
