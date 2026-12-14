import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildRadialEdgeComplex,
  getEdgeRadialRing,
  stepRadialEdgeUse,
  verifyRadialEdgeComplex,
} from '../dist/index.js';

function makeCubePolygonFaces(prefix, x0, y0, z0, s) {
  const x1 = x0 + s;
  const y1 = y0 + s;
  const z1 = z0 + s;
  return [
    { id: `${prefix}_z0`, vertices: [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]] },
    { id: `${prefix}_z1`, vertices: [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]] },
    { id: `${prefix}_y0`, vertices: [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]] },
    { id: `${prefix}_y1`, vertices: [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]] },
    { id: `${prefix}_x0`, vertices: [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]] },
    { id: `${prefix}_x1`, vertices: [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]] },
  ];
}

test('#3660 [1]: O(V+E+F) buildRadialEdgeComplex & O(1)/O(deg) cached queries on 12x12 cellular grid (864 raw faces)', () => {
  const N = 12;
  const s = 10;
  const polygonFaces = [];
  for (let ix = 0; ix < N; ix++) {
    for (let iy = 0; iy < N; iy++) {
      polygonFaces.push(...makeCubePolygonFaces(`c_${ix}_${iy}`, ix * s, iy * s, 0, s));
    }
  }
  assert.equal(polygonFaces.length, N * N * 6);

  const t0 = performance.now();
  const complex = buildRadialEdgeComplex({
    id: 'grid_12x12',
    polygonFaces,
    tolerance: 1e-4,
  });
  const buildMs = performance.now() - t0;

  const rep = verifyRadialEdgeComplex(complex);
  assert.equal(rep.valid, true, `verification failed: ${rep.issues.join('; ')}`);

  // Exact cellular topology counts for an N x N x 1 touching cube grid:
  const interiorCells = complex.cells.filter((c) => c.kind === 'interior');
  assert.equal(interiorCells.length, N * N, `expected ${N * N} interior cells`);
  assert.equal(complex.sharedInternalFaceIds.length, 2 * N * (N - 1), 'exact shared internal wall count');
  // Unique faces = 6*N^2 - 2*N*(N-1) = 4*N^2 + 2*N
  assert.equal(complex.faces.length, 4 * N * N + 2 * N, 'exact deduplicated face count');
  // Non-manifold edges: interior vertical pillars ((N-1)^2 deg 4) + perimeter vertical T-seams (4*(N-1) deg 3) + top/bottom interior seams (4*N*(N-1) deg 3)
  assert.equal(
    complex.nonManifoldEdgeIds.length,
    (N - 1) * (N - 1) + 4 * (N - 1) + 4 * N * (N - 1),
    'exact non-manifold radial edge count',
  );
  assert.ok(buildMs < 2000, `12x12 cellular build took ${buildMs.toFixed(1)} ms (expected fast linear scaling)`);

  // Exercise cached O(deg(e)) getEdgeRadialRing & O(1) stepRadialEdgeUse across EVERY edge & edge-use!
  const q0 = performance.now();
  for (const edge of complex.edges) {
    const ring = getEdgeRadialRing(complex, edge.id);
    assert.equal(ring.length, edge.radialUseIds.length);
    for (let k = 0; k < ring.length; k++) {
      const nxt = stepRadialEdgeUse(complex, ring[k].id, 'next');
      const prv = stepRadialEdgeUse(complex, ring[k].id, 'prev');
      assert.equal(nxt.id, ring[(k + 1) % ring.length].id);
      assert.equal(prv.id, ring[(k - 1 + ring.length) % ring.length].id);
      if (edge.isManifold) {
        // O(1) manifold mate fast-path: next === prev === other mate!
        assert.equal(nxt.id, prv.id);
        assert.notEqual(nxt.id, ring[k].id);
      }
    }
  }
  const queryMs = performance.now() - q0;
  assert.ok(queryMs < 250, `all-edge ring & step queries took ${queryMs.toFixed(1)} ms (expected cached O(1)/O(deg))`);
});

test('#3660 [2]: 27-neighbor spatial welding & face-centroid deduplication survive half-cell boundary straddling', () => {
  // Shift two touching cubes right onto (k + 0.5) * tol so adjacent faces differ by 0.25 * tol across a cell boundary.
  const tol = 1e-4;
  const shift = 0.5 * tol;
  const left = makeCubePolygonFaces('left', shift, shift, shift, 10);
  // Nudge right cube by 0.4 * tol in X (within tol for vertex welding and 10*tol for face dedup, straddling the cell boundary!)
  const right = makeCubePolygonFaces('right', 10 + shift + 0.4 * tol, shift - 0.3 * tol, shift + 0.2 * tol, 10);

  const complex = buildRadialEdgeComplex({
    id: 'straddle_27',
    polygonFaces: [...left, ...right],
    tolerance: tol,
  });
  const rep = verifyRadialEdgeComplex(complex);
  assert.equal(rep.valid, true, `verification failed: ${rep.issues.join('; ')}`);
  assert.equal(complex.faces.length, 11, 'touching shared wall must weld into 11 unique faces (not 12)');
  assert.equal(complex.sharedInternalFaceIds.length, 1, 'shared wall must classify as 1 internal shared face');
  assert.equal(complex.cells.filter((c) => c.kind === 'interior').length, 2, 'must classify 2 interior cells');
  assert.equal(complex.nonManifoldEdgeIds.length, 4, '4 shared perimeter edges must have radial degree 3');
});

test('#3660 [3]: 27-neighbor edge-midpoint bucketing welds edges within 4*tol even when endpoints exceed 1*tol', () => {
  // Shift right cube by 2*tol (exceeds 1*tol vertex tolerance, but lies inside 4*tol edge & 10*tol wall tolerance).
  const tol = 1e-4;
  const left = makeCubePolygonFaces('left2', 0, 0, 0, 10);
  const right = makeCubePolygonFaces('right2', 10 + 2 * tol, 0, 0, 10);

  const complex = buildRadialEdgeComplex({
    id: 'seam_2tol',
    polygonFaces: [...left, ...right],
    tolerance: tol,
  });
  const rep = verifyRadialEdgeComplex(complex);
  assert.equal(rep.valid, true, `verification failed: ${rep.issues.join('; ')}`);
  assert.equal(complex.faces.length, 11, 'shared wall within 10*tol must deduplicate to 11 faces');
  assert.equal(complex.edges.length, 20, '4 perimeter edges within 4*tol must weld into 20 edges (not 24)');
  assert.equal(complex.sharedInternalFaceIds.length, 1, 'shared wall must classify as 1 internal shared face');
  assert.equal(complex.nonManifoldEdgeIds.length, 4, '4 shared perimeter edges must have radial degree 3');
  assert.equal(complex.cells.filter((c) => c.kind === 'interior').length, 2, 'both cells must remain closed interior regions');
  assert.equal(
    complex.vertices.filter((v) => v.incidentEdgeIds.length === 0).length,
    0,
    'must not leave orphan vertices when edges match an existing edge',
  );
});
