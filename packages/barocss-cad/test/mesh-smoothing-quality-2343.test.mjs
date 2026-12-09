import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeTriangleMeshQuality,
  smoothMeshTaubin,
} from '../dist/index.js';

function buildSubdividedIcosphere(radius, subdivisions) {
  const t = (1 + Math.sqrt(5)) / 2;
  const verts = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ].map(([x, y, z]) => {
    const l = Math.hypot(x, y, z);
    return [(x / l) * radius, (y / l) * radius, (z / l) * radius];
  });
  let tris = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];

  for (let s = 0; s < subdivisions; s++) {
    const cache = new Map();
    const mid = (a, b) => {
      const k = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (cache.has(k)) return cache.get(k);
      const va = verts[a], vb = verts[b];
      const mx = 0.5 * (va[0] + vb[0]);
      const my = 0.5 * (va[1] + vb[1]);
      const mz = 0.5 * (va[2] + vb[2]);
      const l = Math.hypot(mx, my, mz);
      const idx = verts.length;
      verts.push([(mx / l) * radius, (my / l) * radius, (mz / l) * radius]);
      cache.set(k, idx);
      return idx;
    };
    const nextTris = [];
    for (const [a, b, c] of tris) {
      const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      nextTris.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    tris = nextTris;
  }

  const positions = new Float64Array(verts.length * 3);
  for (let i = 0; i < verts.length; i++) {
    positions[i * 3] = verts[i][0];
    positions[i * 3 + 1] = verts[i][1];
    positions[i * 3 + 2] = verts[i][2];
  }
  const indices = new Uint32Array(tris.length * 3);
  for (let i = 0; i < tris.length; i++) {
    indices[i * 3] = tris[i][0];
    indices[i * 3 + 1] = tris[i][1];
    indices[i * 3 + 2] = tris[i][2];
  }
  return { positions, indices };
}

function buildTorusMesh(R, r, nu, nv) {
  const positions = new Float64Array(nu * nv * 3);
  const indices = [];
  for (let i = 0; i < nu; i++) {
    const u = (i / nu) * 2 * Math.PI;
    const cu = Math.cos(u), su = Math.sin(u);
    for (let j = 0; j < nv; j++) {
      const v = (j / nv) * 2 * Math.PI;
      const cv = Math.cos(v), sv = Math.sin(v);
      const idx = (i * nv + j) * 3;
      positions[idx] = (R + r * cv) * cu;
      positions[idx + 1] = (R + r * cv) * su;
      positions[idx + 2] = r * sv;

      const iNext = (i + 1) % nu;
      const jNext = (j + 1) % nv;
      const a = i * nv + j;
      const b = iNext * nv + j;
      const c = iNext * nv + jNext;
      const d = i * nv + jNext;
      indices.push(a, b, c, a, c, d);
    }
  }
  return { positions, indices: Uint32Array.from(indices) };
}

describe('Wave 15 Item 4 (#2343) — 3D Mesh Taubin Non-Shrinking Smoothing & Gauss-Bonnet Diagnostics', () => {
  it('verifies exact Euler characteristic, genus, equilateral aspect ratio, and discrete Gauss-Bonnet theorem on sphere and torus', () => {
    // 1. Regular icosahedron (subdivisions = 0): exact equilateral triangles (aspect ratio = 1.0, angles = 60 deg),
    // chi = 2, genus = 0, total Gaussian curvature = 4*pi!
    const ico = buildSubdividedIcosphere(10, 0);
    const qIco = analyzeTriangleMeshQuality(ico.positions, ico.indices);
    assert.equal(qIco.vertexCount, 12);
    assert.equal(qIco.edgeCount, 30);
    assert.equal(qIco.triangleCount, 20);
    assert.equal(qIco.boundaryEdgeCount, 0);
    assert.equal(qIco.eulerCharacteristic, 2);
    assert.equal(qIco.genus, 0);
    assert.ok(Math.abs(qIco.meanAspectRatio - 1.0) < 1e-9);
    assert.ok(Math.abs(qIco.minAngleDeg - 60) < 1e-9);
    assert.ok(Math.abs(qIco.totalGaussianCurvatureRad - 4 * Math.PI) < 1e-10);
    assert.ok(qIco.signedVolume > 0);

    // 2. Closed torus mesh: chi = 0, genus = 1, total Gaussian curvature === 0.0 (Gauss-Bonnet!)
    const torus = buildTorusMesh(20, 6, 20, 12);
    const qTorus = analyzeTriangleMeshQuality(torus.positions, torus.indices);
    assert.equal(qTorus.boundaryEdgeCount, 0);
    assert.equal(qTorus.eulerCharacteristic, 0);
    assert.equal(qTorus.genus, 1);
    assert.ok(Math.abs(qTorus.totalGaussianCurvatureRad) < 1e-10);
  });

  it('denoises a bumpy 3D sphere via Taubin (lambda, mu) smoothing while strictly preserving enclosed volume and pinning open boundaries', () => {
    const R = 20;
    const sphere = buildSubdividedIcosphere(R, 2); // 162 verts, 320 tris
    const noisy = Float64Array.from(sphere.positions);
    const nv = noisy.length / 3;

    // Deterministic high-frequency radial surface noise (+/- 0.8 mm)
    let initRmsErr = 0;
    for (let v = 0; v < nv; v++) {
      const b = v * 3;
      const noise = 0.8 * Math.sin(v * 12.9898 + 1.23) * Math.cos(v * 78.233);
      const scale = (R + noise) / R;
      noisy[b] *= scale;
      noisy[b + 1] *= scale;
      noisy[b + 2] *= scale;
      initRmsErr += noise * noise;
    }
    initRmsErr = Math.sqrt(initRmsErr / nv);

    const smoothed = smoothMeshTaubin(noisy, sphere.indices, {
      iterations: 25,
      lambda: 0.33,
      mu: -0.34,
      weighting: 'cotangent',
    });

    let finalRmsErr = 0;
    for (let v = 0; v < nv; v++) {
      const b = v * 3;
      const rNow = Math.hypot(smoothed.positions[b], smoothed.positions[b + 1], smoothed.positions[b + 2]);
      const err = rNow - R;
      finalRmsErr += err * err;
    }
    finalRmsErr = Math.sqrt(finalRmsErr / nv);

    assert.ok(finalRmsErr < initRmsErr * 0.45, `radial noise RMS dropped from ${initRmsErr} to ${finalRmsErr}`);
    assert.ok(Math.abs(smoothed.volumeDriftPercent) < 2.0, `Taubin volume drift=${smoothed.volumeDriftPercent}% should stay < 2%`);

    // Open mesh boundary pinning test: 3x3 flat grid with spiked center vertex
    const gridPos = [];
    for (let j = 0; j < 3; j++) {
      for (let i = 0; i < 3; i++) {
        gridPos.push(i * 10, j * 10, i === 1 && j === 1 ? 5.0 : 0.0);
      }
    }
    const gridIdx = [
      0, 1, 4, 0, 4, 3, 1, 2, 5, 1, 5, 4,
      3, 4, 7, 3, 7, 6, 4, 5, 8, 4, 8, 7,
    ];
    const openSmoothed = smoothMeshTaubin(gridPos, gridIdx, {
      iterations: 20,
      weighting: 'uniform',
      pinBoundary: true,
    });
    // Boundary vertex 0 remains strictly fixed while interior center vertex 4 moves down toward 0
    assert.equal(openSmoothed.positions[0], 0);
    assert.equal(openSmoothed.positions[1], 0);
    assert.equal(openSmoothed.positions[2], 0);
    assert.ok(openSmoothed.positions[4 * 3 + 2] < 1.0);
  });
});
