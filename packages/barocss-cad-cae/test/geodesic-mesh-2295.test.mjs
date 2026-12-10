import test from 'node:test';
import assert from 'node:assert/strict';

import { computeMeshGeodesicField, traceSurfaceGeodesicPath, traceBrepGeodesicPath, extractGeodesicIsolines } from '../src/index.ts';
import { extrudeProfileWithHoles } from '@barocss/cad';

function buildUvSphereMesh(radius, latSegs = 24, lonSegs = 48) {
  const positions = [];
  const indices = [];
  // North pole = vertex 0
  positions.push(0, 0, radius);
  for (let i = 1; i < latSegs; i++) {
    const phi = (i * Math.PI) / latSegs;
    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);
    for (let j = 0; j < lonSegs; j++) {
      const theta = (j * 2 * Math.PI) / lonSegs;
      positions.push(radius * sinP * Math.cos(theta), radius * sinP * Math.sin(theta), radius * cosP);
    }
  }
  const southIdx = positions.length / 3;
  positions.push(0, 0, -radius);

  // Top cap
  for (let j = 0; j < lonSegs; j++) {
    const jNext = (j + 1) % lonSegs;
    indices.push(0, 1 + j, 1 + jNext);
  }
  // Middle bands
  for (let i = 0; i < latSegs - 2; i++) {
    const row0 = 1 + i * lonSegs;
    const row1 = 1 + (i + 1) * lonSegs;
    for (let j = 0; j < lonSegs; j++) {
      const jNext = (j + 1) % lonSegs;
      indices.push(row0 + j, row1 + j, row1 + jNext);
      indices.push(row0 + j, row1 + jNext, row0 + jNext);
    }
  }
  // Bottom cap
  const lastRow = 1 + (latSegs - 2) * lonSegs;
  for (let j = 0; j < lonSegs; j++) {
    const jNext = (j + 1) % lonSegs;
    indices.push(lastRow + j, southIdx, lastRow + jNext);
  }
  return { positions, indices };
}

function buildCylinderWallMesh(radius, height, radialSegs = 48, heightSegs = 24) {
  const positions = [];
  const indices = [];
  for (let iz = 0; iz <= heightSegs; iz++) {
    const z = (iz / heightSegs) * height;
    for (let ir = 0; ir < radialSegs; ir++) {
      const theta = (ir * 2 * Math.PI) / radialSegs;
      positions.push(radius * Math.cos(theta), radius * Math.sin(theta), z);
    }
  }
  for (let iz = 0; iz < heightSegs; iz++) {
    const r0 = iz * radialSegs;
    const r1 = (iz + 1) * radialSegs;
    for (let ir = 0; ir < radialSegs; ir++) {
      const irNext = (ir + 1) % radialSegs;
      indices.push(r0 + ir, r0 + irNext, r1 + irNext);
      indices.push(r0 + ir, r1 + irNext, r1 + ir);
    }
  }
  return { positions, indices };
}

test('Fast Marching Geodesic Field & Isolines on 3D Sphere: matches analytical great-circle & latitude circumference', () => {
  const R = 50;
  const sphere = buildUvSphereMesh(R, 28, 56);

  // Field from North Pole (vertex 0)
  const field = computeMeshGeodesicField(sphere, { sourceVertices: [0] });
  assert.equal(field.reachableVertexCount, field.mesh.vertexCount);

  // Antipodal South Pole exact geodesic distance = pi * R
  const southIdx = sphere.positions.length / 3 - 1;
  const exactAntipode = Math.PI * R;
  const relErrAntipode = Math.abs(field.distances[southIdx] - exactAntipode) / exactAntipode;
  assert.ok(relErrAntipode < 0.02, `expected ~${exactAntipode.toFixed(2)}, got ${field.distances[southIdx].toFixed(2)}`);

  // Trace quarter-meridian great circle from North Pole to Equator (R, 0, 0)
  const path = traceSurfaceGeodesicPath(sphere, [0, 0, R], [R, 0, 0]);
  const exactQuarter = (Math.PI / 2) * R;
  const relErrPath = Math.abs(path.geodesicLength - exactQuarter) / exactQuarter;
  assert.equal(path.reachedSource, true);
  assert.ok(relErrPath < 0.02, `expected quarter-meridian ~${exactQuarter.toFixed(2)}, got ${path.geodesicLength.toFixed(2)}`);
  // Tortuosity on a sphere quarter-arc = (pi/2) / sqrt(2) ~= 1.1107
  assert.ok(path.tortuosityRatio > 1.09 && path.tortuosityRatio < 1.14);

  // Geodesic isoline at 45 deg colatitude (d = pi/4 * R) -> closed circle of circumference 2*pi*R*sin(pi/4)
  const isoDist = (Math.PI / 4) * R;
  const isolines = extractGeodesicIsolines(field, [isoDist]);
  assert.equal(isolines.length, 1);
  assert.equal(isolines[0].closed, true);
  const exactCirc = 2 * Math.PI * R * Math.sin(Math.PI / 4);
  const relErrCirc = Math.abs(isolines[0].arcLength - exactCirc) / exactCirc;
  assert.ok(relErrCirc < 0.03, `expected isoline circ ~${exactCirc.toFixed(2)}, got ${isolines[0].arcLength.toFixed(2)}`);
});

test('Helical Geodesic on Cylinder & Multi-Face Seam-Welded Live B-rep Box Geodesic', () => {
  // 1. Cylinder wall helix: R=25, H=100; from (25, 0, 10) to (0, 25, 70) -> dTheta=pi/2, dz=60
  const R = 25;
  const cyl = buildCylinderWallMesh(R, 100, 48, 24);
  const helix = traceSurfaceGeodesicPath(cyl, [R, 0, 10], [0, R, 70]);
  const exactHelix = Math.hypot((Math.PI / 2) * R, 60);
  const relErrHelix = Math.abs(helix.geodesicLength - exactHelix) / exactHelix;
  assert.equal(helix.reachedSource, true);
  assert.ok(relErrHelix < 0.025, `expected helix ~${exactHelix.toFixed(2)}, got ${helix.geodesicLength.toFixed(2)}`);
  // Every point along the traced curve must lie on the cylinder radius R
  for (const [x, y] of helix.points) {
    assert.ok(Math.abs(Math.hypot(x, y) - R) < 0.35, `curve drifted off cylinder wall: r=${Math.hypot(x, y)}`);
  }

  // 2. Live multi-face B-rep box 40 x 40 x 20 mm: geodesic from center of top face to center of bottom face
  // Unfolding top (20) + side wall (20) + bottom (20) = exact shortest surface distance 60 mm!
  const rect = [[0, 0], [40, 0], [40, 40], [0, 40]].map(p => ({ kind: 'line', start: p }));
  const boxBrep = extrudeProfileWithHoles({ outer: rect, height: 20 });
  const brepPath = traceBrepGeodesicPath(boxBrep, [20, 20, 20], [20, 20, 0], { maxEdgeLength: 5 });
  assert.equal(brepPath.reachedSource, true);
  assert.ok(
    Math.abs(brepPath.geodesicLength - 60) < 3.0,
    `expected unfolded B-rep box geodesic ~60 mm, got ${brepPath.geodesicLength.toFixed(2)}`,
  );
  assert.ok(Math.abs(brepPath.euclideanLength - 20) < 1e-3);
  assert.ok(brepPath.tortuosityRatio > 2.8, 'top-to-bottom geodesic around box must have tortuosity ~3.0');
});
