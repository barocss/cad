import test from 'node:test';
import assert from 'node:assert/strict';

import { unwrapMeshConformalLscm, unwrapBrepFaceConformalLscm } from '../src/index.ts';
import { extrudeProfileWithHoles } from '@barocss/cad';

function buildHalfCylinderPatch(radius, height, nu = 24, nv = 12) {
  const positions = [];
  const indices = [];
  for (let iv = 0; iv <= nv; iv++) {
    const z = (iv / nv) * height;
    for (let iu = 0; iu <= nu; iu++) {
      const theta = (iu / nu) * Math.PI;
      positions.push(radius * Math.cos(theta), radius * Math.sin(theta), z);
    }
  }
  const stride = nu + 1;
  for (let iv = 0; iv < nv; iv++) {
    for (let iu = 0; iu < nu; iu++) {
      const a = iv * stride + iu;
      const b = a + 1;
      const c = a + stride + 1;
      const d = a + stride;
      indices.push(a, b, c, a, c, d);
    }
  }
  return { positions, indices };
}

function buildSphericalDomeMesh(radius, maxColatRad, rings = 12, sectors = 24) {
  const positions = [0, 0, radius];
  const indices = [];
  for (let ir = 1; ir <= rings; ir++) {
    const phi = (ir / rings) * maxColatRad;
    for (let is = 0; is < sectors; is++) {
      const theta = (is / sectors) * 2 * Math.PI;
      positions.push(
        radius * Math.sin(phi) * Math.cos(theta),
        radius * Math.sin(phi) * Math.sin(theta),
        radius * Math.cos(phi),
      );
    }
  }
  for (let is = 0; is < sectors; is++) {
    const isNext = (is + 1) % sectors;
    indices.push(0, 1 + is, 1 + isNext);
  }
  for (let ir = 0; ir < rings - 1; ir++) {
    const r0 = 1 + ir * sectors;
    const r1 = 1 + (ir + 1) * sectors;
    for (let is = 0; is < sectors; is++) {
      const isNext = (is + 1) % sectors;
      indices.push(r0 + is, r1 + is, r1 + isNext);
      indices.push(r0 + is, r1 + isNext, r0 + isNext);
    }
  }
  return { positions, indices };
}

test('LSCM Conformal Unwrap: exact isometric unrolling of developable cylinder & conformal flattening of doubly-curved spherical dome', () => {
  // 1. Developable half-cylinder (R=40, H=60): Gaussian curvature K=0 -> exact isometric flat rectangle!
  const cyl = buildHalfCylinderPatch(40, 60, 24, 12);
  const cylFlat = unwrapMeshConformalLscm(cyl);

  assert.equal(cylFlat.flippedTriangleCount, 0);
  assert.ok(
    cylFlat.meanConformalDistortion < 1.002,
    `developable cylinder must unwrap conformally, got ${cylFlat.meanConformalDistortion}`,
  );
  assert.ok(
    cylFlat.rmsAreaStretchError < 0.005,
    `developable cylinder must unwrap isometrically, got area stretch ${cylFlat.rmsAreaStretchError}`,
  );
  assert.ok(Math.abs(cylFlat.flatArea2D - cylFlat.surfaceArea3D) / cylFlat.surfaceArea3D < 1e-6);
  assert.equal(cylFlat.boundaryLoops2D.length, 1);

  // 2. Doubly-curved 60-deg spherical dome (R=50): K > 0 -> stays conformal & fold-free, with physical Gauss area stretch
  const dome = buildSphericalDomeMesh(50, Math.PI / 3, 12, 24);
  const domeFlat = unwrapMeshConformalLscm(dome);

  assert.equal(domeFlat.flippedTriangleCount, 0);
  assert.ok(
    domeFlat.meanConformalDistortion < 1.05,
    `spherical dome LSCM must preserve angles, got ${domeFlat.meanConformalDistortion}`,
  );
  assert.ok(
    domeFlat.rmsAreaStretchError > 0.03,
    'non-developable spherical dome must show measurable Gauss area distortion',
  );
  assert.ok(Math.abs(domeFlat.flatArea2D - domeFlat.surfaceArea3D) / domeFlat.surfaceArea3D < 1e-6);
  assert.equal(domeFlat.boundaryLoops2D.length, 1);
});

test('LSCM Live B-rep Face Unwrap: flattens curved cylindrical B-rep face with zero flips & exact area preservation', () => {
  // D-shaped extruded profile (straight edge + 180-deg circular arc R=30, H=50)
  const dProfile = [
    { kind: 'line', start: [0, -30] },
    { kind: 'arc', start: [0, -30], center: [0, 0], direction: 'ccw' },
  ];
  // Construct clean 180-deg D-profile: line from (0,30) to (0,-30), then CCW arc from (0,-30) to (0,30)
  const cleanD = [
    { kind: 'line', start: [0, 30] },
    { kind: 'arc', start: [0, -30], center: [0, 0], direction: 'ccw' },
  ];
  assert.ok(dProfile.length === 2);
  const brep = extrudeProfileWithHoles({ outer: cleanD, height: 50 });

  // Find the curved rational NURBS cylindrical side face (degree > 1) in the live B-rep
  const cylFace = brep.faces.find(f => f.surface.degreeU > 1 || f.surface.degreeV > 1);
  assert.ok(cylFace, 'D-extrusion should have a curved cylindrical NURBS side face');

  const flat = unwrapBrepFaceConformalLscm(brep, cylFace.id);
  const exactCylArea = Math.PI * 30 * 50; // ~4712.39 mm^2
  assert.equal(flat.flippedTriangleCount, 0);
  assert.ok(flat.meanConformalDistortion < 1.01);
  assert.ok(flat.rmsAreaStretchError < 0.01);
  assert.ok(
    Math.abs(flat.flatArea2D - exactCylArea) / exactCylArea < 0.01,
    `expected flattened B-rep cylinder area ~${exactCylArea.toFixed(1)}, got ${flat.flatArea2D.toFixed(1)}`,
  );
  assert.equal(flat.boundaryLoops2D.length, 1);
});
