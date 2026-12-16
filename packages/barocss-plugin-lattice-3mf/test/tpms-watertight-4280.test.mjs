import test from 'node:test';
import assert from 'node:assert/strict';
import { generateTpmsLatticeMesh } from '../src/index.ts';

function countBoundaryAndZeroArea(mesh) {
  const pos = mesh.positions;
  const idx = mesh.indices;
  const edgeUse = new Map();
  let zeroArea = 0;

  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i], b = idx[i + 1], c = idx[i + 2];
    const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
    const bx = pos[b * 3], by = pos[b * 3 + 1], bz = pos[b * 3 + 2];
    const cx = pos[c * 3], cy = pos[c * 3 + 1], cz = pos[c * 3 + 2];
    const ex = bx - ax, ey = by - ay, ez = bz - az;
    const fx = cx - ax, fy = cy - ay, fz = cz - az;
    const nx = ey * fz - ez * fy;
    const ny = ez * fx - ex * fz;
    const nz = ex * fy - ey * fx;
    if (Math.hypot(nx, ny, nz) <= 1e-12) zeroArea++;

    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const lo = u < v ? u : v;
      const hi = u < v ? v : u;
      const key = `${lo}_${hi}`;
      edgeUse.set(key, (edgeUse.get(key) ?? 0) + 1);
    }
  }

  let boundaryEdges = 0;
  for (const cnt of edgeUse.values()) {
    if (cnt === 1) boundaryEdges++;
  }
  return { boundaryEdges, zeroArea };
}

test('#4280: isoThreshold=0 network TPMS meshes remain watertight with 0 boundary edges across resolutions 28, 42, 56', () => {
  const box = [0, 0, 0, 40, 40, 40];
  for (const kind of ['gyroid', 'schwarz-p', 'schwarz-d', 'lidinoid']) {
    for (const resolution of [28, 42, 56]) {
      const out = generateTpmsLatticeMesh({
        kind,
        mode: 'network',
        bounds: box,
        cellSizeMM: 20,
        isoThreshold: 0,
        resolution: [resolution, resolution, resolution],
      });
      const { boundaryEdges, zeroArea } = countBoundaryAndZeroArea(out);
      assert.equal(boundaryEdges, 0, `${kind} res=${resolution}: expected 0 boundary edges, got ${boundaryEdges}`);
      assert.equal(zeroArea, 0, `${kind} res=${resolution}: expected 0 degenerate triangles, got ${zeroArea}`);
      assert.ok(out.triangleCount > 100, `${kind} res=${resolution}: unexpected empty mesh`);
    }
  }
});
