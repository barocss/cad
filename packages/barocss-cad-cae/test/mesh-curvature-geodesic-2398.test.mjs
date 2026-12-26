import test from 'node:test';
import assert from 'node:assert/strict';

import { computeMeshDiscreteCurvature, computeDijkstraGeodesicField } from '../src/index.ts';
import {
  computeMeshDiscreteCurvature as computeCurvatureFromMesh,
} from '../src/geometry-cam/mesh-curvature-geodesic.ts';

function buildIcosphere(radius, subdivisions) {
  const phi = (1 + Math.sqrt(5)) / 2;
  const raw = [
    [-1, phi, 0], [1, phi, 0], [-1, -phi, 0], [1, -phi, 0],
    [0, -1, phi], [0, 1, phi], [0, -1, -phi], [0, 1, -phi],
    [phi, 0, -1], [phi, 0, 1], [-phi, 0, -1], [-phi, 0, 1],
  ];
  const vertices = raw.map(([x, y, z]) => {
    const l = Math.hypot(x, y, z);
    return [(x / l) * radius, (y / l) * radius, (z / l) * radius];
  });
  let triangles = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  for (let s = 0; s < subdivisions; s++) {
    const midCache = new Map();
    const getMid = (a, b) => {
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      if (midCache.has(key)) return midCache.get(key);
      const va = vertices[a];
      const vb = vertices[b];
      const mx = 0.5 * (va[0] + vb[0]);
      const my = 0.5 * (va[1] + vb[1]);
      const mz = 0.5 * (va[2] + vb[2]);
      const l = Math.hypot(mx, my, mz);
      const idx = vertices.length;
      vertices.push([(mx / l) * radius, (my / l) * radius, (mz / l) * radius]);
      midCache.set(key, idx);
      return idx;
    };
    const next = [];
    for (const [a, b, c] of triangles) {
      const ab = getMid(a, b);
      const bc = getMid(b, c);
      const ca = getMid(c, a);
      next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    triangles = next;
  }
  return { vertices, triangles };
}

test('Wave 24 Item 4 (#2398) — Discrete Mesh Curvature (Meyer et al.) & Geodesic Field', async (t) => {
  await t.test('recovers analytical H=1/R, K=1/R^2, and Gauss-Bonnet 4*pi on subdivided sphere', () => {
    assert.equal(computeCurvatureFromMesh, computeMeshDiscreteCurvature);

    const R = 5.0;
    const sphere = buildIcosphere(R, 2); // 162 vertices, 320 triangles
    const curv = computeMeshDiscreteCurvature(sphere);

    // Exact Gauss-Bonnet theorem for closed genus-0 sphere: sum(angle deficits) = 4*pi
    assert.ok(Math.abs(curv.totalGaussianCurvature - 4 * Math.PI) < 1e-9);
    // Analytical mean curvature H = 1/R = 0.2, Gaussian curvature K = 1/R^2 = 0.04
    assert.ok(Math.abs(curv.meanAbsH - 1 / R) < 0.01);
    assert.ok(Math.abs(curv.meanK - 1 / (R * R)) < 0.004);
    // Convex spherical cap has shapeIndex near +1
    assert.ok(curv.vertices[0].shapeIndex > 0.85);
  });

  await t.test('computes shortest geodesic distance field and antipodal path on subdivided sphere', () => {
    const R = 10.0;
    const sphere = buildIcosphere(R, 2);
    // Vertex 0 is at (-1, phi, 0)/norm * R, vertex 3 is exact antipode (1, -phi, 0)/norm * R
    const geo = computeDijkstraGeodesicField(sphere, [0], 3);

    // True great-circle distance is pi * R = 31.4159; edge-graph Dijkstra is slightly above (~1.01..1.08x)
    assert.ok(geo.targetDistance !== null);
    assert.ok(geo.targetDistance > Math.PI * R * 0.99 && geo.targetDistance < Math.PI * R * 1.12);
    assert.ok(geo.targetPathIndices !== null);
    assert.equal(geo.targetPathIndices[0], 0);
    assert.equal(geo.targetPathIndices[geo.targetPathIndices.length - 1], 3);
  });

  await t.test('open planar patch and open cylinder strip avoid fake boundary Gaussian curvature and preserve k1*k2=K (#5300)', () => {
    // 10x10 mm flat square patch on Z=0 (all 4 vertices are boundary vertices)
    const flatPatch = {
      vertices: [
        [0, 0, 0],
        [10, 0, 0],
        [10, 10, 0],
        [0, 10, 0],
      ],
      triangles: [
        [0, 1, 2],
        [0, 2, 3],
      ],
    };
    const flatCurv = computeMeshDiscreteCurvature(flatPatch);
    assert.ok(Math.abs(flatCurv.totalGaussianCurvature) < 1e-12, `expected totalGaussianCurvature=0, got ${flatCurv.totalGaussianCurvature}`);
    for (const v of flatCurv.vertices) {
      assert.ok(Math.abs(v.gaussianCurvatureK) < 1e-12, `vertex ${v.index} expected K=0, got ${v.gaussianCurvatureK}`);
      assert.ok(Math.abs(v.meanCurvatureH) < 1e-12, `vertex ${v.index} expected H=0, got ${v.meanCurvatureH}`);
      assert.ok(Math.abs(v.principalK1 * v.principalK2 - v.gaussianCurvatureK) < 1e-12);
    }

    // Open cylinder (radius R=10 mm, 24 segments, 3 rings -> interior ring + 2 boundary rims)
    const R = 10;
    const nSeg = 24;
    const zLevels = [0, 5, 10];
    const cylVerts = [];
    const cylTris = [];
    for (const z of zLevels) {
      for (let s = 0; s < nSeg; s++) {
        const th = (2 * Math.PI * s) / nSeg;
        cylVerts.push([R * Math.cos(th), R * Math.sin(th), z]);
      }
    }
    for (let r = 0; r < zLevels.length - 1; r++) {
      for (let s = 0; s < nSeg; s++) {
        const sNext = (s + 1) % nSeg;
        const a = r * nSeg + s;
        const b = r * nSeg + sNext;
        const c = (r + 1) * nSeg + sNext;
        const d = (r + 1) * nSeg + s;
        cylTris.push([a, b, c], [a, c, d]);
      }
    }
    const cylCurv = computeMeshDiscreteCurvature({ vertices: cylVerts, triangles: cylTris });
    assert.ok(Math.abs(cylCurv.totalGaussianCurvature) < 1e-9, `open cylinder must have K=0, got totalK=${cylCurv.totalGaussianCurvature}`);
    assert.ok(Math.abs(cylCurv.meanAbsH - 1 / (2 * R)) < 0.005, `expected H~=1/(2R)=0.05, got ${cylCurv.meanAbsH}`);
    for (const v of cylCurv.vertices) {
      assert.ok(Math.abs(v.gaussianCurvatureK) < 1e-9);
      assert.ok(Math.abs(v.principalK1 * v.principalK2 - v.gaussianCurvatureK) < 1e-9);
    }

    assert.throws(
      () => computeMeshDiscreteCurvature({ vertices: [[Number.NaN, 0, 0]], triangles: [] }),
      RangeError,
    );
  });

  await t.test('subdivided 10x10 flat open sheet has exact K=0, H=0 and open hemisphere preserves interior curvature (#5232)', () => {
    // 10x10 mm flat planar sheet subdivided 6x6 (49 vertices: 25 interior + 24 boundary)
    const gridN = 6;
    const flatVerts = [];
    const flatTris = [];
    for (let iy = 0; iy <= gridN; iy++) {
      for (let ix = 0; ix <= gridN; ix++) {
        flatVerts.push([(ix * 10) / gridN, (iy * 10) / gridN, 0]);
      }
    }
    for (let iy = 0; iy < gridN; iy++) {
      for (let ix = 0; ix < gridN; ix++) {
        const a = iy * (gridN + 1) + ix;
        const b = a + 1;
        const c = a + (gridN + 1) + 1;
        const d = a + (gridN + 1);
        flatTris.push([a, b, c], [a, c, d]);
      }
    }
    const flatGrid = computeMeshDiscreteCurvature({ vertices: flatVerts, triangles: flatTris });
    assert.ok(Math.abs(flatGrid.totalGaussianCurvature) < 1e-12);
    for (const v of flatGrid.vertices) {
      assert.ok(Math.abs(v.gaussianCurvatureK) < 1e-12);
      assert.ok(Math.abs(v.meanCurvatureH) < 1e-12);
    }

    // Open upper hemisphere (R = 10 mm, z >= 0) extracted from subdivided icosphere
    const R = 10.0;
    const fullSphere = buildIcosphere(R, 2);
    const hemiTris = fullSphere.triangles.filter(([a, b, c]) => {
      const cz = (fullSphere.vertices[a][2] + fullSphere.vertices[b][2] + fullSphere.vertices[c][2]) / 3;
      return cz > 0;
    });
    const hemi = computeMeshDiscreteCurvature({ vertices: fullSphere.vertices, triangles: hemiTris });
    // Interior north-pole vertices must retain K ~= 1/R^2 = 0.01 and H ~= 1/R = 0.1 without boundary blow-up
    const northVerts = hemi.vertices.filter((v) => fullSphere.vertices[v.index][2] > 0.7 * R && v.mixedVoronoiArea > 0);
    assert.ok(northVerts.length >= 5);
    for (const v of northVerts) {
      assert.ok(Math.abs(v.gaussianCurvatureK - 1 / (R * R)) < 0.002, `expected K~=0.01, got ${v.gaussianCurvatureK}`);
      assert.ok(Math.abs(v.meanCurvatureH - 1 / R) < 0.01, `expected H~=0.1, got ${v.meanCurvatureH}`);
    }
  });
});
