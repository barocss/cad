import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, emptyCadPart, evaluateCadPart, evaluateSurface } from '../dist/index.js';
import {
  onPatch,
  patchMargin,
  patchMarginXYZ,
  profileCrossings,
  revolutionCoords,
  revolutionOf,
} from '../dist/nurbs/surfaces/surface-revolution.js';
import { makeHalfCellShift } from './helpers/adversarial-fixtures.mjs';

function evalPart(features) {
  return evaluateCadPart({ ...emptyCadPart(), features }).outputs;
}

test('surface-revolve builds strict open & closed revolved sheet B-reps for vases, scoops, symmetric, two-sided, poles, torus, and thicken (#2363)', () => {
  // 1. Open polyline funnel/vase revolved 360° around Sketch Y
  const [vaseOut] = evalPart([
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'polygon',
      closed: false,
      points: [[8, 0], [16, 15], [12, 30]],
    },
    { id: 'vase', kind: 'surface-revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ]);
  assert.equal(checkBrep(vaseOut.brep, { strict: true }).valid, true);
  assert.equal(vaseOut.brep.bodies[0].kind, 'sheet');
  assert.equal(vaseOut.surfaceRevolve?.fullRevolution, true);
  assert.equal(vaseOut.brep.faces.length, 4); // 2 segments * 2 180° sectors

  // 2. Partial 180° open scoop (arc + line)
  const [scoopOut] = evalPart([
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'loop',
      closed: false,
      segments: [
        { kind: 'line', start: [10, 0], end: [10, 10] },
        { kind: 'arc', start: [10, 10], end: [20, 20], center: [20, 10], direction: 'cw' },
      ],
    },
    { id: 'scoop', kind: 'surface-revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 180 },
  ]);
  assert.equal(checkBrep(scoopOut.brep, { strict: true }).valid, true);
  assert.equal(scoopOut.surfaceRevolve?.fullRevolution, false);
  assert.equal(scoopOut.brep.faces.length, 2);

  // 3. Symmetric 120° and Two-sided 90° + 60°
  const [symOut] = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'polygon', closed: false, points: [[12, 0], [12, 20]] },
    { id: 'sr', kind: 'surface-revolve', sketch: 'sk', angle: 120, direction: 'symmetric' },
  ]);
  assert.equal(checkBrep(symOut.brep, { strict: true }).valid, true);

  const [twoOut] = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'polygon', closed: false, points: [[12, 0], [12, 20]] },
    { id: 'sr', kind: 'surface-revolve', sketch: 'sk', angle: 90, direction: 'two', angle2: 60 },
  ]);
  assert.equal(checkBrep(twoOut.brep, { strict: true }).valid, true);

  // 4. Cone/dome with apex pole directly on the revolve axis (r = 0 at top vertex)
  const [coneOut] = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'polygon', closed: false, points: [[15, 0], [0, 25]] },
    { id: 'cone', kind: 'surface-revolve', sketch: 'sk', angle: 360 },
  ]);
  assert.equal(checkBrep(coneOut.brep, { strict: true }).valid, true);

  // 5. Closed circle sketch revolved 360° around Sketch Y -> closed hollow torus sheet
  const [torusOut] = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'circle', center: [25, 0], radius: 8 },
    { id: 'torus', kind: 'surface-revolve', sketch: 'sk', angle: 360 },
  ]);
  assert.equal(checkBrep(torusOut.brep, { strict: true }).valid, true);
  assert.equal(torusOut.surfaceRevolve?.closedProfile, true);

  // 6. Composes with Thicken into a watertight solid
  const [thickOut] = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'polygon', closed: false, points: [[10, 0], [15, 20]] },
    { id: 'sr', kind: 'surface-revolve', sketch: 'sk', angle: 180 },
    { id: 'th', kind: 'thicken', target: 'sr', thickness: 2 },
  ]);
  assert.equal(checkBrep(thickOut.brep, { strict: true }).valid, true);
  assert.equal(thickOut.brep.bodies[0].kind, 'solid');
});

/**
 * Helper: builds an exact rational biquadratic/bilinear NURBS revolution wedge over [th0, th1]
 * around an arbitrary axis (origin `c`, unit axis `a`, orthonormal frame `e1, e2`).
 */
function makeRevolvedWedgeSurface(id, { c, a, e1, e2, th0, th1, degreeV, knotsV, meridianRhoH, meridianWeights }) {
  const dth = th1 - th0;
  const wAz = Math.cos(dth / 2);
  const thMid = 0.5 * (th0 + th1);
  const secScale = 1 / wAz;
  const azDirs = [
    [Math.cos(th0), Math.sin(th0)],
    [secScale * Math.cos(thMid), secScale * Math.sin(thMid)],
    [Math.cos(th1), Math.sin(th1)],
  ];
  const worldPt = (rho, h, cCos, cSin) => [
    c[0] + a[0] * h + (e1[0] * cCos + e2[0] * cSin) * rho,
    c[1] + a[1] * h + (e1[1] * cCos + e2[1] * cSin) * rho,
    c[2] + a[2] * h + (e1[2] * cCos + e2[2] * cSin) * rho,
  ];
  // controlPoints[i (azimuth U)][j (meridian V)]
  const controlPoints = azDirs.map(([cc, cs]) =>
    meridianRhoH.map(([rho, h]) => worldPt(rho, h, cc, cs)),
  );
  const weights = [1, wAz, 1].map(wa => meridianWeights.map(wm => wa * wm));
  return {
    kind: 'surface',
    id,
    degreeU: 2,
    degreeV,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV,
    controlPoints,
    weights,
  };
}

test('#5233: patchMarginXYZ and onPatch accept cone apexes and sphere poles on partial revolution wedges excluding th = 0', () => {
  // Test both global Z frame and a far-off-origin tilted affine frame (Pillar 2.5 & Pillar 3)
  const frames = [
    { c: [0, 0, 0], a: [0, 0, 1], e1: [1, 0, 0], e2: [0, 1, 0] },
    { c: [5000, -3000, 2000], a: [-0.8, 0, 0.6], e1: [0, 1, 0], e2: [0.6, 0, 0.8] },
  ];
  const addScaled = (p, d, s) => [p[0] + d[0] * s, p[1] + d[1] * s, p[2] + d[2] * s];

  for (const frame of frames) {
    // 1. Partial cone wedge [pi/2, pi] (excludes th = 0!) with base R = 18 at h = 0 and apex rho = 0 at h = 30
    const coneWedge = makeRevolvedWedgeSurface('cone_wedge', {
      ...frame,
      th0: Math.PI / 2,
      th1: Math.PI,
      degreeV: 1,
      knotsV: [0, 0, 1, 1],
      meridianRhoH: [[18, 0], [0, 30]],
      meridianWeights: [1, 1],
    });
    const revCone = revolutionOf(coneWedge, 40);
    assert.ok(revCone && revCone.patch, 'cone wedge recognized by revolutionOf');
    const apex = addScaled(frame.c, frame.a, 30);
    assert.equal(onPatch(revCone, apex), true, 'cone apex must lie on partial revolution wedge [pi/2, pi]');
    assert.ok(patchMargin(revCone, apex) >= -1e-12, `expected non-negative apex margin, got ${patchMargin(revCone, apex)}`);

    // Sub-axial half-cell numerical jitter around the apex stays accepted
    const jitter = makeHalfCellShift(1e-13, { cellIndex: 0, eps: 1e-15 });
    const jitterApex = [
      apex[0] + jitter.pointPlus[0],
      apex[1] + jitter.pointPlus[1],
      apex[2] + jitter.pointPlus[2],
    ];
    assert.equal(onPatch(revCone, jitterApex), true);

    // Axial point strictly above the apex (s > 1) must still be rejected by meridian profile bounds
    const aboveApex = addScaled(frame.c, frame.a, 35);
    assert.equal(onPatch(revCone, aboveApex), false, 'axial point beyond cone apex must be rejected');
    assert.ok(patchMargin(revCone, aboveApex) < -0.1);

    // Empty angular span refuses even at the apex
    const emptyPatchRev = { ...revCone, patch: { ...revCone.patch, span: 0 } };
    assert.equal(patchMarginXYZ(emptyPatchRev, apex[0], apex[1], apex[2]), -Infinity);
    assert.equal(onPatch(emptyPatchRev, apex), false);

    // 2. Partial sphere wedge [2*pi/3, 4*pi/3] (excludes th = 0!) from south pole (0, -20) to north pole (0, 20)
    const R = 20;
    const w90 = Math.SQRT1_2;
    const sphereWedge = makeRevolvedWedgeSurface('sphere_wedge', {
      ...frame,
      th0: (2 * Math.PI) / 3,
      th1: (4 * Math.PI) / 3,
      degreeV: 2,
      knotsV: [0, 0, 0, 0.5, 0.5, 1, 1, 1],
      meridianRhoH: [[0, -R], [R, -R], [R, 0], [R, R], [0, R]],
      meridianWeights: [1, w90, 1, w90, 1],
    });
    const revSphere = revolutionOf(sphereWedge, 50);
    assert.ok(revSphere && revSphere.profile.kind === 'arc');
    const northPole = addScaled(frame.c, frame.a, R);
    const southPole = addScaled(frame.c, frame.a, -R);
    assert.equal(onPatch(revSphere, northPole), true, 'north pole accepted on [2pi/3, 4pi/3] sphere wedge');
    assert.equal(onPatch(revSphere, southPole), true, 'south pole accepted on [2pi/3, 4pi/3] sphere wedge');
    const [thPole, sPole] = revolutionCoords(revSphere, northPole);
    const axisSign = revSphere.a[0] * frame.a[0] + revSphere.a[1] * frame.a[1] + revSphere.a[2] * frame.a[2];
    assert.ok(Math.abs(sPole - Math.sign(axisSign) * (Math.PI / 2)) < 1e-9);
    assert.ok(Number.isFinite(thPole));
  }
});

test('#5233: revolutionOf preserves negative signed meridian arc center on barrel/spindle patches and positive center on deep grooves', () => {
  const frame = { c: [0, 0, 0], a: [0, 0, 1], e1: [1, 0, 0], e2: [0, 1, 0] };
  // 1. Convex barrel patch: meridian circle center at (rho_c = -10, h_c = 10) across the axis, radius r = 25,
  //    sweeping phi in [-alpha, +alpha] where sin(alpha) = 15/25 = 0.6, cos(alpha) = 20/25 = 0.8 (rho_end = 10, rho_mid = 15).
  const alpha = Math.atan2(15, 20);
  const wMer = Math.cos(alpha);
  // Tangent intersection of [-alpha, +alpha] on circle ((-10, 10), 25) lies at rho = -10 + 25 / cos(alpha) = -10 + 31.25 = 21.25, h = 10.
  const barrel = makeRevolvedWedgeSurface('barrel_wedge', {
    ...frame,
    th0: Math.PI / 3,
    th1: Math.PI,
    degreeV: 2,
    knotsV: [0, 0, 0, 1, 1, 1],
    meridianRhoH: [[10, -5], [21.25, 10], [10, 25]],
    meridianWeights: [1, wMer, 1],
  });

  const revBarrel = revolutionOf(barrel, 60);
  assert.ok(revBarrel && revBarrel.profile.kind === 'arc', 'convex barrel recognized as arc revolution');
  // Meridian circle center lies across the axis relative to the profile -> C[0] MUST be -10, NOT +10!
  assert.ok(Math.abs(revBarrel.profile.c[0] - (-10)) < 1e-9, `expected signed C[0] = -10, got ${revBarrel.profile.c[0]}`);
  // World axial position of meridian circle center revBarrel.c + revBarrel.a * C[1] must equal [0, 0, 10]
  const worldCenterZ = revBarrel.c[2] + revBarrel.a[2] * revBarrel.profile.c[1];
  assert.ok(Math.abs(worldCenterZ - 10) < 1e-9, `expected world center z = 10, got ${worldCenterZ}`);
  assert.ok(Math.abs(revBarrel.profile.r - 25) < 1e-9, `expected r = 25, got ${revBarrel.profile.r}`);

  const midBarrel = evaluateSurface(barrel, 0.5, 0.5);
  assert.equal(onPatch(revBarrel, midBarrel), true, 'exact geometric center of barrel patch must satisfy onPatch');
  assert.ok(patchMargin(revBarrel, midBarrel) > 0.5, `expected positive interior margin, got ${patchMargin(revBarrel, midBarrel)}`);
  // Opposite azimuth (-2*pi/3) off the [pi/3, pi] wedge must be rejected
  assert.equal(onPatch(revBarrel, [-midBarrel[0], -midBarrel[1], midBarrel[2]]), false);

  // Verify profileCrossings uses signed C[0] = -10 accurately: horizontal plane at meridian center h = C[1] crosses barrel at rho = 15 (not 35)
  const hc = revBarrel.profile.c[1];
  const lineHits = profileCrossings(revBarrel.profile, { kind: 'line', p: [0, hc], q: [40, hc] }, 1e-7);
  assert.equal(lineHits.length, 1);
  assert.ok(Math.abs(lineHits[0][0] - 15) < 1e-9 && Math.abs(lineHits[0][1] - hc) < 1e-9);

  // Coaxial sphere centered at (0, hc) of radius 18 crosses barrel ((-10, hc), 25) at 20*rho + 100 = 625 - 324 => rho = 10.05
  const arcHits = profileCrossings(revBarrel.profile, { kind: 'arc', c: [0, hc], r: 18 }, 1e-7);
  assert.equal(arcHits.length, 2);
  const expectedHDelta = Math.sqrt(324 - 10.05 * 10.05);
  for (const [rhoHit, hHit] of arcHits) {
    assert.ok(Math.abs(rhoHit - 10.05) < 1e-9, `expected rho = 10.05, got ${rhoHit}`);
    assert.ok(Math.abs(Math.abs(hHit - hc) - expectedHDelta) < 1e-9);
  }

  // 2. Adversarial counterexample: deep concave pulley groove (C = [+15, 0], r = 14, sweep = 150 deg around pi)
  //    whose off-curve middle Bezier control point crosses to rho = 15 - 14 / cos(75 deg) = -39.09 < 0 while all
  //    actual surface points stay strictly in rho >= 1 > 0!
  const halfSweep = (75 * Math.PI) / 180;
  const wGroove = Math.cos(halfSweep);
  const rhoEnd = 15 - 14 * Math.cos(halfSweep);
  const hEnd = 14 * Math.sin(halfSweep);
  const rhoCtrl = 15 - 14 / wGroove; // ~ -39.0918 < 0!
  const groove = makeRevolvedWedgeSurface('deep_groove', {
    ...frame,
    th0: 0,
    th1: Math.PI / 2,
    degreeV: 2,
    knotsV: [0, 0, 0, 1, 1, 1],
    meridianRhoH: [[rhoEnd, -hEnd], [rhoCtrl, 0], [rhoEnd, hEnd]],
    meridianWeights: [1, wGroove, 1],
  });
  const revGroove = revolutionOf(groove, 60);
  assert.ok(revGroove && revGroove.profile.kind === 'arc');
  assert.ok(Math.abs(revGroove.profile.c[0] - 15) < 1e-9, `expected C[0] = +15 on concave groove, got ${revGroove.profile.c[0]}`);
  assert.ok(Math.abs(revGroove.profile.r - 14) < 1e-9);
  const midGroove = evaluateSurface(groove, 0.5, 0.5);
  assert.ok(Math.hypot(midGroove[0], midGroove[1]) - 1 < 1e-9, 'throat radius of groove is 1 mm');
  assert.equal(onPatch(revGroove, midGroove), true);
});
