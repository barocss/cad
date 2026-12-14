import test from 'node:test';
import assert from 'node:assert/strict';

import {
  booleanAnalytic,
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  curveDomain,
  evaluateCurve,
  prismaticFromProfile,
  transformBrep,
} from '../dist/index.js';

function makeHalfSpaceBox(origin, normal, size, tag) {
  const nl = Math.hypot(normal[0], normal[1], normal[2]);
  const n = [normal[0] / nl, normal[1] / nl, normal[2] / nl];
  const ref = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const uRaw = [
    ref[1] * n[2] - ref[2] * n[1],
    ref[2] * n[0] - ref[0] * n[2],
    ref[0] * n[1] - ref[1] * n[0],
  ];
  const ul = Math.hypot(uRaw[0], uRaw[1], uRaw[2]);
  const u = [uRaw[0] / ul, uRaw[1] / ul, uRaw[2] / ul];
  const v = [
    n[1] * u[2] - n[2] * u[1],
    n[2] * u[0] - n[0] * u[2],
    n[0] * u[1] - n[1] * u[0],
  ];
  const raw = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [-size, -size] },
        { kind: 'line', start: [size, -size] },
        { kind: 'line', start: [size, size] },
        { kind: 'line', start: [-size, size] },
      ],
      from: 0,
      height: size,
      tag,
    }),
    { id: tag },
  );
  return transformBrep(raw, {
    matrix: [u[0], v[0], n[0], u[1], v[1], n[1], u[2], v[2], n[2]],
    offset: origin,
  });
}

function assertAllEdgeEndpointsTight(brep, maxGapMM) {
  const vMap = new Map(brep.vertices.map(v => [v.id, v.point]));
  for (const e of brep.edges) {
    const [t0, t1] = curveDomain(e.curve);
    const p0 = evaluateCurve(e.curve, t0);
    const p1 = evaluateCurve(e.curve, t1);
    const v0 = vMap.get(e.vertices[0]);
    const v1 = vMap.get(e.vertices[1]);
    const g0 = Math.hypot(p0[0] - v0[0], p0[1] - v0[1], p0[2] - v0[2]);
    const g1 = Math.hypot(p1[0] - v1[0], p1[1] - v1[1], p1[2] - v1[2]);
    assert.ok(g0 <= maxGapMM && g1 <= maxGapMM, `edge ${e.name ?? e.id} endpoint gap (${g0}, ${g1}) > ${maxGapMM}`);
  }
}

test('analytic-boolean (#3773): gentle-pitch oblique cut on normal cylinder (r=10, dv=0.05) stays exact parametric curve without constant-Z arc collapse', () => {
  // Cylinder R = 10, z in [-10, 10] cut by a plane through origin with slope 0.0025 (dv = 0.05 mm across diameter 20 mm)
  const cyl = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'arc', start: [10, 0], center: [0, 0], direction: 'ccw' },
        { kind: 'arc', start: [-10, 0], center: [0, 0], direction: 'ccw' },
      ],
      from: -10,
      height: 20,
      tag: 'cyl10',
    }),
    { id: 'cyl10' },
  );
  // Tilted plane z = -0.0025 * x -> at x = -10, z = +0.025; at x = +10, z = -0.025 (dv = 0.05 mm over half-arc ~31.4 mm)
  const cut = makeHalfSpaceBox([0, 0, 0], [0.0025, 0, 1], 40, 'cut_gentle');
  const res = booleanAnalytic(cyl, cut, 'difference', { id: 'gentle_cut' });

  const report = checkBrep(res, { strict: true });
  assert.equal(report.valid, true, `strict B-rep failed: ${report.issues.join('; ')}`);
  assertAllEdgeEndpointsTight(res, 1e-4);

  // Expected volume is exact half cylinder (tilted plane passes through center of symmetry [0,0,0])
  const expectedVol = Math.PI * 10 * 10 * 10;
  const vol = brepMassProperties(res, 1).volume;
  assert.ok(Math.abs(vol - expectedVol) / expectedVol < 1e-5, `volume ${vol} vs expected ${expectedVol}`);

  // Verify the tilted rim vertices span Z in [-0.025, +0.025] (non-zero 0.05 mm pitch preserved!)
  const rimZs = res.vertices.filter(v => Math.abs(v.point[2]) < 1).map(v => v.point[2]);
  const zSpan = Math.max(...rimZs) - Math.min(...rimZs);
  assert.ok(Math.abs(zSpan - 0.05) < 1e-4, `expected gentle pitch Z span 0.05 mm, got ${zSpan}`);
});

test('analytic-boolean (#3773): large-radius cylinder (r=5000 mm, dv=0.4 mm over du~100 mm) stays strict B-rep valid with zero 0.2 mm constant-Z collapse', () => {
  // Large-radius cylindrical arc sector (R = 5000 mm, ~1.2 deg arc length ~105 mm, radial thickness 20 mm, z in [-50, 50])
  const R = 5000;
  const halfAng = 0.0105; // arc length = 2 * 5000 * 0.0105 = 105 mm
  const pOut0 = [R * Math.cos(-halfAng), R * Math.sin(-halfAng)];
  const pOut1 = [R * Math.cos(halfAng), R * Math.sin(halfAng)];
  const RIn = R - 20;
  const pIn1 = [RIn * Math.cos(halfAng), RIn * Math.sin(halfAng)];
  const pIn0 = [RIn * Math.cos(-halfAng), RIn * Math.sin(-halfAng)];

  const sector = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'arc', start: pOut0, center: [0, 0], direction: 'ccw' },
        { kind: 'line', start: pOut1 },
        { kind: 'arc', start: pIn1, center: [0, 0], direction: 'cw' },
        { kind: 'line', start: pIn0 },
      ],
      from: -50,
      height: 100,
      tag: 'bigcyl',
    }),
    { id: 'bigcyl' },
  );

  // Cut by gently tilted plane z = -0.0038 * y -> dv ≈ 0.40 mm across y in [-52.5, +52.5] (1e-4 * R = 0.5 mm > dv!)
  const cut = makeHalfSpaceBox([R, 0, 0], [0, 0.0038, 1], 400, 'cut_big');
  const res = booleanAnalytic(sector, cut, 'difference', { id: 'big_cut' });

  const report = checkBrep(res, { strict: true });
  assert.equal(report.valid, true, `strict B-rep failed on r=5000 cylinder: ${report.issues.join('; ')}`);
  assertAllEdgeEndpointsTight(res, 1e-2);

  // Confirm tilted top rim on outer R=5000 wall spans ~0.40 mm in Z (not collapsed to constant Z!)
  const outerRimZs = res.vertices
    .filter(v => Math.abs(Math.hypot(v.point[0], v.point[1]) - R) < 1 && Math.abs(v.point[2]) < 5)
    .map(v => v.point[2]);
  assert.ok(outerRimZs.length >= 2, 'expected outer R=5000 rim vertices');
  const zSpan = Math.max(...outerRimZs) - Math.min(...outerRimZs);
  assert.ok(zSpan > 0.35 && zSpan < 0.45, `expected outer rim Z span ~0.40 mm, got ${zSpan}`);
});
