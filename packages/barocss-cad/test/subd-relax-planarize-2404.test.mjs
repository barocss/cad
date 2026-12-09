import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { planarizeVertices, relaxVertices, validateCage } from '../dist/index.js';

function makeBoxCage(w = 20, d = 20, h = 20) {
  const hw = w / 2, hd = d / 2, hh = h / 2;
  // 2x2 subdivided cube-like open/closed test: use a 3D grid cube (8 corners + 6 face centers? simpler: 2x2x2 subdivided box = 26 verts, 24 quads)
  const positions = [];
  const idx = new Map();
  const key = (ix, iy, iz) => `${ix},${iy},${iz}`;
  for (let ix = -1; ix <= 1; ix++) {
    for (let iy = -1; iy <= 1; iy++) {
      for (let iz = -1; iz <= 1; iz++) {
        if (ix === 0 && iy === 0 && iz === 0) continue;
        idx.set(key(ix, iy, iz), positions.length / 3);
        positions.push(ix * hw, iy * hd, iz * hh);
      }
    }
  }
  const faces = [];
  const addQuad = (a, b, c, d_) => faces.push([idx.get(a), idx.get(b), idx.get(c), idx.get(d_)]);
  // +Z and -Z faces
  for (let ix = -1; ix <= 0; ix++) {
    for (let iy = -1; iy <= 0; iy++) {
      addQuad(key(ix, iy, 1), key(ix + 1, iy, 1), key(ix + 1, iy + 1, 1), key(ix, iy + 1, 1));
      addQuad(key(ix, iy, -1), key(ix, iy + 1, -1), key(ix + 1, iy + 1, -1), key(ix + 1, iy, -1));
    }
  }
  // +X and -X
  for (let iy = -1; iy <= 0; iy++) {
    for (let iz = -1; iz <= 0; iz++) {
      addQuad(key(1, iy, iz), key(1, iy + 1, iz), key(1, iy + 1, iz + 1), key(1, iy, iz + 1));
      addQuad(key(-1, iy, iz), key(-1, iy, iz + 1), key(-1, iy + 1, iz + 1), key(-1, iy + 1, iz));
    }
  }
  // +Y and -Y
  for (let ix = -1; ix <= 0; ix++) {
    for (let iz = -1; iz <= 0; iz++) {
      addQuad(key(ix, 1, iz), key(ix, 1, iz + 1), key(ix + 1, 1, iz + 1), key(ix + 1, 1, iz));
      addQuad(key(ix, -1, iz), key(ix + 1, -1, iz), key(ix + 1, -1, iz + 1), key(ix, -1, iz + 1));
    }
  }
  return { cage: { positions, faces }, idx };
}

describe('SubD relaxVertices & planarizeVertices (#2404)', () => {
  it('relaxVertices fairs a spiked center vertex back toward its neighbors while preserving manifoldness', () => {
    const { cage, idx } = makeBoxCage(20, 20, 20);
    const topCenter = idx.get('0,0,1');
    const spiked = { ...cage, positions: [...cage.positions] };
    spiked.positions[3 * topCenter + 2] += 10; // spike to z = 20

    const relaxed = relaxVertices(spiked, [topCenter], { strength: 0.8, iterations: 3 });
    assert.equal(validateCage(relaxed).valid, true);
    assert.ok(
      relaxed.positions[3 * topCenter + 2] < 16,
      `spiked vertex Z should relax significantly toward 10 (got ${relaxed.positions[3 * topCenter + 2]})`,
    );
    // Unselected corner remains untouched
    const corner = idx.get('1,1,1');
    assert.equal(relaxed.positions[3 * corner + 2], spiked.positions[3 * corner + 2]);
  });

  it('relaxVertices whole-cage Taubin fairing preserves volume much better than shrinkage and stays valid', () => {
    const { cage } = makeBoxCage(20, 20, 20);
    const avgRadius = (c) => {
      let s = 0;
      const n = c.positions.length / 3;
      for (let i = 0; i < n; i++) s += Math.hypot(c.positions[3 * i], c.positions[3 * i + 1], c.positions[3 * i + 2]);
      return s / n;
    };
    const r0 = avgRadius(cage);
    const relaxed = relaxVertices(cage, undefined, { strength: 0.65, iterations: 2 });
    const r1 = avgRadius(relaxed);
    assert.equal(validateCage(relaxed).valid, true);
    assert.ok(r1 / r0 > 0.9, `Taubin fairing should preserve silhouette/volume (ratio ${(r1 / r0).toFixed(3)})`);
  });

  it('planarizeVertices projects a warped 9-vertex top cap onto its exact PCA best-fit plane', () => {
    const { cage, idx } = makeBoxCage(20, 20, 20);
    const warped = { ...cage, positions: [...cage.positions] };
    const topVerts = [];
    for (let ix = -1; ix <= 1; ix++) {
      for (let iy = -1; iy <= 1; iy++) {
        const v = idx.get(`${ix},${iy},1`);
        topVerts.push(v);
        // Add non-coplanar z ripple
        warped.positions[3 * v + 2] += ((ix + iy) % 2 === 0 ? 3 : -2);
      }
    }
    const res = planarizeVertices(warped, topVerts);
    assert.equal(validateCage(res.cage).valid, true);
    assert.ok(res.maxDeviation > 1.5, 'warped cap should have nonzero initial deviation');
    // After planarize, every target vertex lies on the fitted plane to machine precision
    for (const v of topVerts) {
      const dx = res.cage.positions[3 * v] - res.planeOrigin[0];
      const dy = res.cage.positions[3 * v + 1] - res.planeOrigin[1];
      const dz = res.cage.positions[3 * v + 2] - res.planeOrigin[2];
      const d = Math.abs(dx * res.planeNormal[0] + dy * res.planeNormal[1] + dz * res.planeNormal[2]);
      assert.ok(d < 1e-9, `vertex ${v} must lie on best-fit plane (residual ${d})`);
    }
  });

  it('planarizeVertices refuses fewer than 4 vertices', () => {
    const { cage } = makeBoxCage(20, 20, 20);
    assert.throws(() => planarizeVertices(cage, [0, 1, 2]), /at least 4 vertices/i);
  });
});
