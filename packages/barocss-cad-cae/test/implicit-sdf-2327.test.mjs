import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { sdfSphere, sdfBox, sdfRoundedBox, sdfCylinder, sdfCapsule, sdfTorus, sdfCone, sdfUnion, sdfIntersect, sdfSubtract, sdfSmoothUnion, sdfSmoothSubtract, sdfSmoothIntersect, sdfOffset, sdfShell, sdfTranslate, sdfRotateX, sdfRotateY, sdfRotateZ, sdfScale, sdfMirror, sdfRadialArray, evaluateSdfNormal, extractImplicitSdfMesh } from '../src/index.ts';

describe('Wave 13 Item 3 (#2327) — 3D Implicit CSG & Smooth-Blend SDF Field Engine', () => {
  it('evaluates exact Euclidean primitive SDFs, metric-preserving transforms, polar arrays, and analytical normals', () => {
    const sph = sdfSphere(10, [1, 2, 3]);
    assert.ok(Math.abs(sph(1, 2, 3) + 10) < 1e-12);
    assert.ok(Math.abs(sph(11, 2, 3)) < 1e-12);
    assert.ok(Math.abs(sph(16, 2, 3) - 5) < 1e-12);

    const n = evaluateSdfNormal(sph, [11, 2, 3]);
    assert.ok(Math.abs(n[0] - 1) < 1e-6 && Math.abs(n[1]) < 1e-6 && Math.abs(n[2]) < 1e-6);

    // Exact box corner Euclidean distance sqrt(3^2 + 4^2) = 5
    const box = sdfBox([5, 5, 5]);
    assert.ok(Math.abs(box(0, 0, 0) + 5) < 1e-12);
    assert.ok(Math.abs(box(8, 9, 0) - 5) < 1e-12);

    // Rounded box reduces corner distance smoothly
    const rbox = sdfRoundedBox([5, 5, 5], 2);
    assert.ok(Math.abs(rbox(5, 0, 0)) < 1e-12);
    assert.ok(rbox(5, 5, 5) > 0, 'rounded box corner [5,5,5] is strictly outside');

    // Cylinder, capsule, torus, cone exact boundary checks
    const cyl = sdfCylinder(4, 10);
    assert.ok(Math.abs(cyl(4, 0, 0)) < 1e-12);
    assert.ok(Math.abs(cyl(0, 0, 5)) < 1e-12);
    assert.ok(Math.abs(cyl(7, 0, 9) - 5) < 1e-12); // sqrt(3^2 + 4^2) = 5

    const cap = sdfCapsule([0, 0, -5], [0, 0, 5], 2);
    assert.ok(Math.abs(cap(0, 0, 7)) < 1e-12);
    assert.ok(Math.abs(cap(2, 0, 0)) < 1e-12);

    const tor = sdfTorus(10, 2);
    assert.ok(Math.abs(tor(12, 0, 0)) < 1e-12);
    assert.ok(Math.abs(tor(10, 0, 0) + 2) < 1e-12);

    const cone = sdfCone(6, 12, 0);
    assert.ok(Math.abs(cone(0, 0, -6)) < 1e-12);
    assert.ok(Math.abs(cone(0, 0, 6)) < 1e-12);
    assert.ok(cone(0, 0, 0) < 0);

    // Metric-preserving transforms & arrays
    const scaled = sdfScale(sdfSphere(5), 2);
    assert.ok(Math.abs(scaled(15, 0, 0) - 5) < 1e-12);

    const rotZ = sdfRotateZ(sdfTranslate(sdfSphere(2), [10, 0, 0]), Math.PI / 2);
    assert.ok(Math.abs(rotZ(0, 10, 0) + 2) < 1e-10);

    const rotX = sdfRotateX(sdfTranslate(sdfSphere(2), [0, 10, 0]), Math.PI / 2);
    assert.ok(Math.abs(rotX(0, 0, 10) + 2) < 1e-10);

    const rotY = sdfRotateY(sdfTranslate(sdfSphere(2), [0, 0, 10]), Math.PI / 2);
    assert.ok(Math.abs(rotY(10, 0, 0) + 2) < 1e-10);

    const mirrored = sdfMirror(sdfTranslate(sdfSphere(2), [6, 0, 0]), 'x');
    assert.ok(Math.abs(mirrored(-6, 0, 0) + 2) < 1e-12);

    const radial6 = sdfRadialArray(sdfTranslate(sdfSphere(2), [10, 0, 0]), 6);
    for (let k = 0; k < 6; k++) {
      const ang = (k * 2 * Math.PI) / 6;
      assert.ok(Math.abs(radial6(10 * Math.cos(ang), 10 * Math.sin(ang), 0) + 2) < 1e-9);
    }

    // Smooth union adds fillet neck material (strictly <= sharp union)
    const s1 = sdfSphere(6, [-5, 0, 0]);
    const s2 = sdfSphere(6, [5, 0, 0]);
    const sharpU = sdfUnion(s1, s2);
    const smoothU = sdfSmoothUnion(s1, s2, 3);
    assert.ok(smoothU(0, 4, 0) < sharpU(0, 4, 0));

    // Smooth subtract removes fillet material (strictly >= sharp subtract)
    const sharpSub = sdfSubtract(sdfBox([8, 8, 8]), sdfSphere(5));
    const smoothSub = sdfSmoothSubtract(sdfBox([8, 8, 8]), sdfSphere(5), 2);
    assert.ok(smoothSub(4.5, 4.5, 0) >= sharpSub(4.5, 4.5, 0) - 1e-12);

    const smoothInt = sdfSmoothIntersect(sdfSphere(8, [-3, 0, 0]), sdfSphere(8, [3, 0, 0]), 2);
    const sharpInt = sdfIntersect(sdfSphere(8, [-3, 0, 0]), sdfSphere(8, [3, 0, 0]));
    assert.ok(smoothInt(0, 7, 0) > sharpInt(0, 7, 0));

    const dilated = sdfOffset(sdfSphere(5), 1.5);
    assert.ok(Math.abs(dilated(6.5, 0, 0)) < 1e-12);
  });

  it('extracts watertight Marching-Tetrahedra meshes with accurate signed volume, surface area, and smooth fillet blending', () => {
    // 1. Solid sphere R = 10 -> analytic volume = 4/3 * pi * 1000 ~= 4188.79, area = 4*pi*100 ~= 1256.64
    const R = 10;
    const sphereMesh = extractImplicitSdfMesh(sdfSphere(R), {
      bounds: { min: [-10, -10, -10], max: [10, 10, 10] },
      cellSize: 1.25,
    });
    const analyticVol = (4 / 3) * Math.PI * R ** 3;
    const analyticArea = 4 * Math.PI * R ** 2;
    assert.equal(sphereMesh.isWatertight, true);
    assert.ok(sphereMesh.triangleCount > 500);
    assert.ok(
      Math.abs(sphereMesh.signedVolume - analyticVol) / analyticVol < 0.03,
      `sphere vol=${sphereMesh.signedVolume} vs ${analyticVol}`,
    );
    assert.ok(
      Math.abs(sphereMesh.surfaceArea - analyticArea) / analyticArea < 0.03,
      `sphere area=${sphereMesh.surfaceArea} vs ${analyticArea}`,
    );

    // Every normal should be unit-length and point outward (dot(p, n) > 0 for centered sphere)
    for (let v = 0; v < sphereMesh.vertexCount; v++) {
      const b = v * 3;
      const nx = sphereMesh.normals[b], ny = sphereMesh.normals[b + 1], nz = sphereMesh.normals[b + 2];
      assert.ok(Math.abs(Math.hypot(nx, ny, nz) - 1) < 1e-6);
      const dot = sphereMesh.positions[b] * nx + sphereMesh.positions[b + 1] * ny + sphereMesh.positions[b + 2] * nz;
      assert.ok(dot > 0);
    }

    // 2. Smooth-blended CSG bracket (union + blend fillet) has strictly greater volume than sharp union
    const a = sdfSphere(7, [-5.5, 0, 0]);
    const b = sdfSphere(7, [5.5, 0, 0]);
    const bounds = { min: [-13, -8, -8], max: [13, 8, 8] };
    const sharpMesh = extractImplicitSdfMesh(sdfUnion(a, b), { bounds, cellSize: 1.5 });
    const smoothMesh = extractImplicitSdfMesh(sdfSmoothUnion(a, b, 5.0), { bounds, cellSize: 1.5 });
    assert.equal(sharpMesh.isWatertight, true);
    assert.equal(smoothMesh.isWatertight, true);
    assert.ok(
      smoothMesh.signedVolume > sharpMesh.signedVolume * 1.03,
      `smooth vol=${smoothMesh.signedVolume} vs sharp vol=${sharpMesh.signedVolume}`,
    );

    // 3. Hollow thin-walled shell sphere: R_out = 11, R_in = 9 -> V = 4/3*pi*(11^3 - 9^3) ~= 2521.65
    const shellMesh = extractImplicitSdfMesh(sdfShell(sdfSphere(10), 2), {
      bounds: { min: [-12, -12, -12], max: [12, 12, 12] },
      cellSize: 1.0,
    });
    const analyticShellVol = (4 / 3) * Math.PI * (11 ** 3 - 9 ** 3);
    assert.equal(shellMesh.isWatertight, true);
    assert.ok(
      Math.abs(shellMesh.signedVolume - analyticShellVol) / analyticShellVol < 0.06,
      `shell vol=${shellMesh.signedVolume} vs ${analyticShellVol}`,
    );
  });

  it('evaluates full cyclic union in sdfRadialArray for off-+X and sector-straddling features (#5232)', () => {
    // Sphere placed on +Y (theta = pi/2, completely outside [-pi/3, +pi/3]) with count = 3
    const radial3 = sdfRadialArray(sdfSphere(8, [0, 24, 0]), 3);
    const centers = [
      [0, 24, 0],
      [-12 * Math.sqrt(3), -12, 0],
      [12 * Math.sqrt(3), -12, 0],
    ];
    for (const [cx, cy, cz] of centers) {
      assert.ok(Math.abs(radial3(cx, cy, cz) + 8) < 1e-10, `expected -8 at center [${cx}, ${cy}, ${cz}]`);
    }
    // Origin is distance 24 - 8 = 16 outside all 3 spheres
    assert.ok(Math.abs(radial3(0, 0, 0) - 16) < 1e-10);

    // Extracted mesh must recover all 3 spheres with analytical volume 3 * (4/3)*pi*8^3 = 6433.98 mm^3
    const mesh = extractImplicitSdfMesh(radial3, {
      bounds: { min: [-34, -34, -10], max: [34, 34, 10] },
      cellSize: 2.0,
    });
    const analyticVol = 3 * (4 / 3) * Math.PI * 8 ** 3;
    assert.equal(mesh.isWatertight, true);
    assert.ok(mesh.triangleCount > 500);
    assert.ok(
      Math.abs(mesh.signedVolume - analyticVol) / analyticVol < 0.05,
      `radial3 vol=${mesh.signedVolume.toFixed(2)} vs ${analyticVol.toFixed(2)}`,
    );

    // Feature straddling the sector boundary theta = pi/3 with count = 3 must not be sliced
    const ang = Math.PI / 3;
    const straddle = sdfRadialArray(sdfSphere(6, [15 * Math.cos(ang), 15 * Math.sin(ang), 0]), 3);
    assert.ok(Math.abs(straddle(15 * Math.cos(ang), 15 * Math.sin(ang), 0) + 6) < 1e-10);
    assert.ok(Math.abs(straddle(-15, 0, 0) + 6) < 1e-10); // rotated by +2*pi/3 -> pi
  });
});
