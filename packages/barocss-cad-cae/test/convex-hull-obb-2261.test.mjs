import test from 'node:test';
import assert from 'node:assert/strict';

import { computeConvexHull3D, buildConvexHullBrep, computeMinimumOrientedBoundingBox } from '../src/index.ts';
import { evaluateCadPart, outputOf, brepMassProperties } from '@barocss/cad';

function rotateXYZ(p, rxDeg, ryDeg, rzDeg) {
  const rx = (rxDeg * Math.PI) / 180;
  const ry = (ryDeg * Math.PI) / 180;
  const rz = (rzDeg * Math.PI) / 180;
  let [x, y, z] = p;
  // Rx
  [y, z] = [y * Math.cos(rx) - z * Math.sin(rx), y * Math.sin(rx) + z * Math.cos(rx)];
  // Ry
  [x, z] = [x * Math.cos(ry) + z * Math.sin(ry), -x * Math.sin(ry) + z * Math.cos(ry)];
  // Rz
  [x, y] = [x * Math.cos(rz) - y * Math.sin(rz), x * Math.sin(rz) + y * Math.cos(rz)];
  return [x, y, z];
}

test('3D Convex Hull (Quickhull) & OpenSCAD hull() multi-body B-rep: exact cube, octahedron & stadium hull volumes', () => {
  // 1. 10x10x10 cube + interior grid points => exact 8 hull vertices, Euler V-E+F=2, V=1000, A=600
  const cubePts = [];
  for (const x of [0, 10]) for (const y of [0, 10]) for (const z of [0, 10]) cubePts.push([x, y, z]);
  for (let i = 1; i <= 4; i++) {
    for (let j = 1; j <= 4; j++) {
      cubePts.push([i * 2, j * 2, ((i + j) % 4) * 2 + 1]);
    }
  }
  const cubeHull = computeConvexHull3D(cubePts);
  assert.equal(cubeHull.vertices.length, 8);
  assert.equal(cubeHull.eulerCharacteristic, 2);
  assert.ok(Math.abs(cubeHull.volumeMM3 - 1000) < 1e-6);
  assert.ok(Math.abs(cubeHull.surfaceAreaMM2 - 600) < 1e-6);
  assert.ok(Math.abs(cubeHull.centroid[0] - 5) < 1e-6);

  // 2. Regular octahedron (±10 on axes) => 6 vertices, 8 triangles, V = 4/3 * 10^3 = 1333.3333
  const octHull = computeConvexHull3D([
    [10, 0, 0], [-10, 0, 0], [0, 10, 0], [0, -10, 0], [0, 0, 10], [0, 0, -10], [0, 0, 0],
  ]);
  assert.equal(octHull.vertices.length, 6);
  assert.equal(octHull.triangles.length, 8);
  assert.equal(octHull.eulerCharacteristic, 2);
  assert.ok(Math.abs(octHull.volumeMM3 - (4000 / 3)) < 1e-6);

  // 3. OpenSCAD hull() over TWO separate parallel cylinders (R=8, H=15, centers 40 mm apart)
  //    Exact stadium prism volume: (pi * 8^2 + 2 * 8 * 40) * 15 = (64*pi + 640) * 15 ≈ 12615.93 mm^3
  const snapA = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 },
      { id: 'c', kind: 'extrude', sketch: 's', height: 15 },
    ],
  });
  const snapB = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'circle', center: [40, 0], radius: 8 },
      { id: 'c', kind: 'extrude', sketch: 's', height: 15 },
    ],
  });
  const hullBrep = buildConvexHullBrep([outputOf(snapA, 'c').brep, outputOf(snapB, 'c').brep], {
    id: 'stadium_hull',
  });
  const mass = brepMassProperties(hullBrep, 1.0);
  const expectedStadiumVol = (Math.PI * 64 + 2 * 8 * 40) * 15;
  assert.ok(
    Math.abs(mass.volume - expectedStadiumVol) / expectedStadiumVol < 0.03,
    `stadium hull volume ${mass.volume.toFixed(1)} vs exact ${expectedStadiumVol.toFixed(1)}`,
  );
});

test('Minimum-Volume OBB (Rotating Calipers): recovers exact [100, 20, 10] stock dimensions of an arbitrarily 3D-rotated bar with >70% savings over AABB', () => {
  // Build a 100 x 20 x 10 rectangular bar (V = 20,000 mm^3) and rotate it in 3D by (19°, 29°, 37°) + translate
  const rawCorners = [];
  for (const x of [-50, 50]) {
    for (const y of [-10, 10]) {
      for (const z of [-5, 5]) {
        const r = rotateXYZ([x, y, z], 19, 29, 37);
        rawCorners.push([r[0] + 123, r[1] - 45, r[2] + 67]);
      }
    }
  }
  // Add interior sample points to verify hull filtering
  for (let k = -3; k <= 3; k++) {
    const r = rotateXYZ([k * 12, k * 2, k], 19, 29, 37);
    rawCorners.push([r[0] + 123, r[1] - 45, r[2] + 67]);
  }

  const obb = computeMinimumOrientedBoundingBox(rawCorners);

  // Exact sorted extents [100, 20, 10] and volume 20,000 mm^3!
  assert.ok(Math.abs(obb.extents[0] - 100) < 1e-4, `expected L=100, got ${obb.extents[0]}`);
  assert.ok(Math.abs(obb.extents[1] - 20) < 1e-4, `expected W=20, got ${obb.extents[1]}`);
  assert.ok(Math.abs(obb.extents[2] - 10) < 1e-4, `expected H=10, got ${obb.extents[2]}`);
  assert.ok(Math.abs(obb.volumeMM3 - 20000) < 1e-2, `expected V=20000, got ${obb.volumeMM3}`);
  assert.ok(Math.abs(obb.center[0] - 123) < 1e-4);
  assert.ok(Math.abs(obb.center[1] + 45) < 1e-4);
  assert.ok(Math.abs(obb.center[2] - 67) < 1e-4);

  // Huge CNC billet stock savings over world AABB!
  assert.ok(obb.aabbVolumeMM3 > 80000, `expected inflated AABB > 80000, got ${obb.aabbVolumeMM3}`);
  assert.ok(obb.volumeSavingsPct > 70, `expected >70% volume savings, got ${obb.volumeSavingsPct.toFixed(1)}%`);

  // Verify axes form a right-handed orthonormal frame (det = +1)
  const [a0, a1, a2] = obb.axes;
  const det =
    a0[0] * (a1[1] * a2[2] - a1[2] * a2[1]) -
    a0[1] * (a1[0] * a2[2] - a1[2] * a2[0]) +
    a0[2] * (a1[0] * a2[1] - a1[1] * a2[0]);
  assert.ok(Math.abs(det - 1) < 1e-6, `expected right-handed det=+1, got ${det}`);

  // Verify every input point lies inside the OBB
  for (const p of rawCorners) {
    const rel = [p[0] - obb.center[0], p[1] - obb.center[1], p[2] - obb.center[2]];
    for (let k = 0; k < 3; k++) {
      const proj = Math.abs(rel[0] * obb.axes[k][0] + rel[1] * obb.axes[k][1] + rel[2] * obb.axes[k][2]);
      assert.ok(proj <= obb.extents[k] * 0.5 + 1e-4, `point escaped OBB along axis ${k}: ${proj} > ${obb.extents[k] * 0.5}`);
    }
  }
});
