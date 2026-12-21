import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCurveOnFace3D,
  buildTwistLawSweepSolid,
  checkBrep,
  evaluateSurface,
  revolveProfile,
  surfaceDomain,
} from '../dist/index.js';
import { createCylinderBrep } from '../dist/api/index.js';

function findCurvedFace(brep, label) {
  const face = brep.faces.find(
    (f) => f.surface.kind === 'surface' && (f.surface.degreeU >= 2 || f.surface.degreeV >= 2),
  );
  assert.ok(face, `Expected curved NURBS face for ${label}`);
  const s = face.surface;
  // Confirm this native surface actually carries an interior multi-knot (e.g. u = 0.5)
  const hasInteriorMultiKnot =
    s.knotsU.filter((k) => k > s.knotsU[s.degreeU] && k < s.knotsU[s.knotsU.length - 1 - s.degreeU]).length >= s.degreeU;
  assert.ok(hasInteriorMultiKnot, `Expected interior multi-knot in knotsU for ${label}, got ${JSON.stringify(s.knotsU)}`);
  return s;
}

function makeNativeConeSurface() {
  const brep = revolveProfile({
    profile: [
      { kind: 'line', start: [0, 0], end: [16, 0] },
      { kind: 'line', start: [16, 0], end: [6, 20] },
      { kind: 'line', start: [6, 20], end: [0, 20] },
      { kind: 'line', start: [0, 20], end: [0, 0] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  return findCurvedFace(brep, 'cone');
}

function makeNativeSphereSurface(radius = 15) {
  const brep = revolveProfile({
    profile: [
      { kind: 'line', start: [0, 0], end: [0, radius * 2] },
      { kind: 'arc', start: [0, radius * 2], end: [0, 0], center: [0, radius], direction: 'cw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  return findCurvedFace(brep, 'sphere');
}

function makeNativeTorusSurface(majorR = 20, minorR = 5) {
  const brep = revolveProfile({
    profile: [
      { kind: 'arc', start: [majorR - minorR, 0], end: [majorR + minorR, 0], center: [majorR, 0], direction: 'ccw' },
      { kind: 'arc', start: [majorR + minorR, 0], end: [majorR - minorR, 0], center: [majorR, 0], direction: 'ccw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  return findCurvedFace(brep, 'torus');
}

test('buildCurveOnFace3D (UV & geodesic) does not throw DERIVATIVE at interior multi-knots u=0.5 on native cylinder, cone, sphere, and torus (#4999)', () => {
  const cylHeight = 33.6;
  const cylBrep = createCylinderBrep(12, cylHeight);
  const cylSurf = findCurvedFace(cylBrep, 'cylinder');

  const cases = [
    { name: 'cylinder', surface: cylSurf, expectedUvLength: cylHeight, uvV0: 0, uvV1: 1, geoStart: [0.5, 0.1], geoDir: [0.2, 1], geoLen: 15 },
    { name: 'cone', surface: makeNativeConeSurface(), expectedUvLength: null, uvV0: 0.05, uvV1: 0.95, geoStart: [0.5, 0.2], geoDir: [0.3, 1], geoLen: 10 },
    { name: 'sphere', surface: makeNativeSphereSurface(15), expectedUvLength: null, uvV0: 0.1, uvV1: 0.9, geoStart: [0.5, 0.5], geoDir: [1, 0.2], geoLen: 12 },
    { name: 'torus', surface: makeNativeTorusSurface(20, 5), expectedUvLength: null, uvV0: 0.1, uvV1: 0.9, geoStart: [0.5, 0.5], geoDir: [1, 0.3], geoLen: 12 },
  ];

  for (const tc of cases) {
    const dom = surfaceDomain(tc.surface);
    const uMid = 0.5 * (dom.u[0] + dom.u[1]);
    const vStart = dom.v[0] + (dom.v[1] - dom.v[0]) * tc.uvV0;
    const vEnd = dom.v[0] + (dom.v[1] - dom.v[0]) * tc.uvV1;

    // 1. UV curve directly along interior multi-knot u = 0.5
    const uvRes = buildCurveOnFace3D({
      id: `${tc.name}_uv_u05`,
      kind: 'curve-on-face',
      surface: tc.surface,
      mode: 'uv',
      uvPoints: [
        [uMid, vStart],
        [uMid, 0.5 * (vStart + vEnd)],
        [uMid, vEnd],
      ],
      samples: 24,
    });
    assert.ok(Number.isFinite(uvRes.arcLengthMM) && uvRes.arcLengthMM > 5, `${tc.name} UV arcLengthMM invalid: ${uvRes.arcLengthMM}`);
    assert.ok(uvRes.maxSurfaceDeviationMM < 1e-2, `${tc.name} UV deviation too large: ${uvRes.maxSurfaceDeviationMM}`);
    assert.ok(Number.isFinite(uvRes.maxGeodesicCurvature), `${tc.name} UV geodesic curvature not finite`);
    if (tc.expectedUvLength !== null) {
      assert.ok(
        Math.abs(uvRes.arcLengthMM - tc.expectedUvLength) < 1e-2,
        `Expected ${tc.name} meridian length ~${tc.expectedUvLength} mm, got ${uvRes.arcLengthMM}`,
      );
    }

    // 2. Geodesic curve starting directly on interior multi-knot u = 0.5 (and v = 0.5 on sphere/torus)
    const gStartU = dom.u[0] + (dom.u[1] - dom.u[0]) * tc.geoStart[0];
    const gStartV = dom.v[0] + (dom.v[1] - dom.v[0]) * tc.geoStart[1];
    const geoRes = buildCurveOnFace3D({
      id: `${tc.name}_geo_u05`,
      kind: 'curve-on-face',
      surface: tc.surface,
      mode: 'geodesic',
      startUv: [gStartU, gStartV],
      initialDirUv: tc.geoDir,
      lengthMM: tc.geoLen,
      samples: 24,
    });
    assert.ok(Number.isFinite(geoRes.arcLengthMM) && geoRes.arcLengthMM > 2, `${tc.name} geodesic arcLengthMM invalid: ${geoRes.arcLengthMM}`);
    assert.ok(geoRes.maxSurfaceDeviationMM < 5e-2, `${tc.name} geodesic deviation too large: ${geoRes.maxSurfaceDeviationMM}`);
    assert.ok(Number.isFinite(geoRes.maxGeodesicCurvature), `${tc.name} geodesic curvature not finite`);
  }
});

test('buildTwistLawSweepSolid with guide-surface along u=0.5 meridian of native cylinder succeeds and passes strict checkBrep (#4999)', () => {
  const cylHeight = 33.6;
  const cylBrep = createCylinderBrep(12, cylHeight);
  const cylSurf = findCurvedFace(cylBrep, 'cylinder');
  const dom = surfaceDomain(cylSurf);
  const uMid = 0.5 * (dom.u[0] + dom.u[1]);

  const meridian = buildCurveOnFace3D({
    id: 'cyl_meridian_u05',
    kind: 'curve-on-face',
    surface: cylSurf,
    mode: 'uv',
    uvPoints: [
      [uMid, dom.v[0]],
      [uMid, 0.5 * (dom.v[0] + dom.v[1])],
      [uMid, dom.v[1]],
    ],
    samples: 24,
  });

  // Sanity check meridian sits on the cylinder at u=0.5
  const pMid = evaluateSurface(cylSurf, uMid, 0.5 * (dom.v[0] + dom.v[1]));
  assert.ok(Math.abs(Math.hypot(pMid[0], pMid[1]) - 12) < 1e-6);

  const sweep = buildTwistLawSweepSolid({
    id: 'guide_sweep_cyl_u05',
    spineCurve: meridian.curve,
    profile: { kind: 'rectangle', widthMM: 3, heightMM: 1.5 },
    twistLaw: { kind: 'linear', startAngleDeg: 0, endAngleDeg: 45 },
    frameMode: 'guide-surface',
    guideSurface: cylSurf,
    stationCount: 16,
    capped: true,
  });

  assert.equal(sweep.valid, true, `Expected strict valid guide-surface sweep: ${JSON.stringify(sweep.checkReport)}`);
  assert.equal(checkBrep(sweep.brep, { strict: true }).valid, true);
  assert.equal(sweep.frameMode, 'guide-surface');
  assert.ok(Math.abs(sweep.volumeEstimateMM3 - 3 * 1.5 * cylHeight) < 1.0);
});
