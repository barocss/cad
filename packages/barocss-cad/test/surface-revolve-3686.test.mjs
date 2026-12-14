// #3686: revolveSurfaceSheet — Single Closed Smooth Spline (n === 1) & Cyclic Rotation Around Middle Axis Segment.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SurfaceRevolveError,
  checkBrep,
  lineCurve,
  revolveSurfaceSheet,
  tessellateBrep,
} from '../dist/index.js';

function closedMeshVolume(brep) {
  const mesh = tessellateBrep(brep);
  const p = mesh.positions;
  const idx = mesh.indices;
  let vol6 = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const i0 = idx[i] * 3, i1 = idx[i + 1] * 3, i2 = idx[i + 2] * 3;
    const x0 = p[i0], y0 = p[i0 + 1], z0 = p[i0 + 2];
    const x1 = p[i1], y1 = p[i1 + 1], z1 = p[i1 + 2];
    const x2 = p[i2], y2 = p[i2 + 1], z2 = p[i2 + 2];
    vol6 += x0 * (y1 * z2 - z1 * y2) + y0 * (z1 * x2 - x1 * z2) + z0 * (x1 * y2 - y1 * x2);
  }
  return Math.abs(vol6) / 6;
}

/**
 * Builds a single closed C2-continuous clamped cubic NURBS spline approximating an ellipse
 * centered at (majorR, 0, 0) in the XZ plane with semi-axes (rx, rz).
 * All interior knots have multiplicity 1 (< degree = 3), so splitC0Curve keeps it as n === 1!
 */
function makeSingleClosedC2Spline(id, majorR, rx, rz, nSegs = 8) {
  // Periodic cubic B-spline ring with nSegs control points, clamped smoothly at t=0/1 by repeating endpoints
  // via exact cubic B-spline interpolation on a closed uniform parameter grid.
  const pts = [];
  for (let i = 0; i <= nSegs; i++) {
    const theta = (2 * Math.PI * i) / nSegs;
    pts.push([majorR + rx * Math.cos(theta), 0, rz * Math.sin(theta)]);
  }
  // Pin exact closure
  pts[nSegs] = [...pts[0]];
  // Clamped uniform cubic knots for N = nSegs + 1 control points (interior multiplicity === 1 -> C2 smooth!)
  const N = pts.length;
  const p = 3;
  const numInterior = N - p - 1;
  const knots = [0, 0, 0, 0];
  for (let i = 1; i <= numInterior; i++) knots.push(i / (numInterior + 1));
  knots.push(1, 1, 1, 1);
  return {
    kind: 'curve',
    id,
    degree: p,
    knots,
    controlPoints: pts,
    weights: new Array(N).fill(1),
  };
}

test('#3686-1: single closed smooth C2 spline (n === 1) revolves into watertight torus with closedProfile === true', () => {
  const closedSpline = makeSingleClosedC2Spline('smooth_ring', 20, 5, 3, 12);

  // Full 360° revolution -> watertight closed torus shell!
  const full = revolveSurfaceSheet({
    id: 'torus_c2_single',
    curves: [closedSpline],
    axisOrigin: [0, 0, 0],
    axisDirection: [0, 0, 1],
    angle: 360,
  });
  assert.equal(full.report.closedProfile, true, 'single closed spline must report closedProfile === true');
  assert.equal(full.report.fullRevolution, true);
  assert.equal(full.brep.shells.length, 1);
  assert.equal(full.brep.shells[0].closed, true, '360° revolved closed spline must produce a watertight closed shell');
  const fullChk = checkBrep(full.brep, { strict: true });
  assert.equal(fullChk.valid, true, `revolved closed spline failed strictCheck: ${fullChk.issues.join('; ')}`);
  assert.equal(full.brep.faces.length, 4, 'split into 2 meridian arcs x 2 180-deg sectors = 4 smooth faces');

  // Verify positive enclosed volume consistent with Pappus's theorem (V ~ 2*pi*R * pi*rx*rz)
  const vol = closedMeshVolume(full.brep);
  const approxEllipseTorusVol = 2 * Math.PI * 20 * (Math.PI * 5 * 3);
  assert.ok(vol > approxEllipseTorusVol * 0.7 && vol < approxEllipseTorusVol * 1.15, `torus volume ${vol} out of expected range around ${approxEllipseTorusVol}`);

  // Partial 180° revolution of the same single closed spline -> open tube with closedProfile === true
  const half = revolveSurfaceSheet({
    id: 'half_torus_c2',
    curves: [closedSpline],
    axisOrigin: [0, 0, 0],
    axisDirection: [0, 0, 1],
    angle: 180,
  });
  assert.equal(half.report.closedProfile, true);
  assert.equal(half.report.fullRevolution, false);
  assert.equal(half.brep.shells[0].closed, false);
  assert.equal(checkBrep(half.brep, { strict: true }).valid, true);
});

test('#3686-2: closed profile with on-axis segment in middle rotates cyclically into contiguous meridian chain', () => {
  // Closed rectangle touching Z-axis: R = 12, H = 20 -> exact cylinder volume pi * 12^2 * 20!
  const R = 12;
  const H = 20;
  const bottomSeg = lineCurve('bot', [0, 0, 0], [R, 0, 0]);
  const outerSeg = lineCurve('out', [R, 0, 0], [R, 0, H]);
  const topSeg = lineCurve('top', [R, 0, H], [0, 0, H]);
  const axisSeg = lineCurve('axis', [0, 0, H], [0, 0, 0]);

  const baseLoop = [bottomSeg, outerSeg, topSeg, axisSeg];
  const expectedVol = Math.PI * R * R * H;

  // Test ALL 4 cyclic starting rotations — specifically rotations 1 ([topSeg, axisSeg, bottomSeg, outerSeg])
  // and 2 ([outerSeg, topSeg, axisSeg, bottomSeg]) where axisSeg sits in the MIDDLE of the array!
  for (let shift = 0; shift < 4; shift++) {
    const rotatedLoop = [
      baseLoop[shift],
      baseLoop[(shift + 1) % 4],
      baseLoop[(shift + 2) % 4],
      baseLoop[(shift + 3) % 4],
    ];
    const res = revolveSurfaceSheet({
      id: `cyl_rot_${shift}`,
      curves: rotatedLoop,
      axisOrigin: [0, 0, 0],
      axisDirection: [0, 0, 1],
      angle: 360,
    });
    const chk = checkBrep(res.brep, { strict: true });
    assert.equal(chk.valid, true, `rotation ${shift} failed strictCheck: ${chk.issues.join('; ')}`);
    assert.equal(res.brep.shells[0].closed, true, `rotation ${shift} must produce closed shell`);
    const vol = closedMeshVolume(res.brep);
    assert.ok(Math.abs(vol - expectedVol) / expectedVol < 0.02, `rotation ${shift} vol ${vol} != ${expectedVol}`);
  }

  // Also test D-shaped dome where axisSeg is at index 1: [topArc, axisSeg, bottomSeg]
  const w = Math.SQRT1_2;
  const domeArc = {
    kind: 'curve',
    id: 'dome_arc',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[R, 0, 0], [R, 0, R], [0, 0, R]],
    weights: [1, w, 1],
  };
  const dAxis = lineCurve('d_axis', [0, 0, R], [0, 0, 0]);
  const dBot = lineCurve('d_bot', [0, 0, 0], [R, 0, 0]);
  const dome = revolveSurfaceSheet({
    id: 'd_dome_mid_axis',
    curves: [domeArc, dAxis, dBot],
    axisOrigin: [0, 0, 0],
    axisDirection: [0, 0, 1],
    angle: 360,
  });
  assert.equal(checkBrep(dome.brep, { strict: true }).valid, true);
  assert.equal(dome.brep.shells[0].closed, true);
  const expectedDomeVol = (2 / 3) * Math.PI * R * R * R;
  const domeVol = closedMeshVolume(dome.brep);
  assert.ok(Math.abs(domeVol - expectedDomeVol) / expectedDomeVol < 0.02, `dome vol ${domeVol} != ${expectedDomeVol}`);

  // Genuinely disconnected open curves MUST still throw SurfaceRevolveError('GEOMETRY', /does not meet/)!
  assert.throws(
    () => revolveSurfaceSheet({
      id: 'disconnected',
      curves: [
        lineCurve('g0', [5, 0, 0], [10, 0, 0]),
        lineCurve('g1', [10, 0, 15], [5, 0, 15]),
      ],
      axisOrigin: [0, 0, 0],
      axisDirection: [0, 0, 1],
      angle: 360,
    }),
    (err) => err instanceof SurfaceRevolveError && err.refusal === 'GEOMETRY' && /does not meet/.test(err.message),
  );
});
