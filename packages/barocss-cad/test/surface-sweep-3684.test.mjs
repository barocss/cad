import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkBrep,
  evaluateCurve,
  evaluateSurface,
  evaluateSurfaceD1,
  nurbsOf,
  surfaceDomain,
  SurfaceSweepError,
  sweepSurfaceSheet,
} from '../dist/index.js';

function lineCurve(id, a, b) {
  return {
    kind: 'curve',
    id,
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [a, b],
    weights: [1, 1],
  };
}

function rational90Arc(id, p0, p1, p2) {
  return {
    kind: 'curve',
    id,
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [p0, p1, p2],
    weights: [1, Math.SQRT1_2, 1],
  };
}

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function sub3(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}
function len3(v) {
  return Math.hypot(v[0], v[1], v[2]);
}
function unit3(v) {
  const l = len3(v);
  return [v[0] / l, v[1] / l, v[2] / l];
}

test('#3684 (1): -Z (-N) perpendicular sweep preserves exact asymmetric profile orientation (< 1e-4 mm, zero mirror flip)', () => {
  // Smooth asymmetric XY cubic Bézier profile lying entirely in Y >= 0 with normal = +Z
  const asymBez = {
    kind: 'curve',
    id: 'prof_asym_bez',
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [
      [10, 0, 0],
      [8, 12, 0],
      [-2, 9, 0],
      [-6, 3, 0],
    ],
    weights: [1, 1, 1, 1],
  };
  const minusZPath = lineCurve('path_neg_z', [0, 0, 0], [0, 0, -30]);

  const res = sweepSurfaceSheet({
    id: 'sweep_neg_z_asym',
    profile: [asymBez],
    path: [minusZPath],
    orientation: 'perpendicular',
  });

  const chk = checkBrep(res.brep, { strict: true });
  assert.equal(chk.valid, true, `strict check failed: ${chk.issues.join('; ')}`);
  assert.equal(res.brep.faces.length, 1);

  const surf = nurbsOf(res.brep.faces[0]);
  const dom = surfaceDomain(surf);
  // Check exact endpoints & dense interior profile fidelity (< 1e-4 mm at s=0 and s=1, ZERO mirror flip!)
  const pStart0 = evaluateSurface(surf, dom.u[0], dom.v[0]);
  const pStart1 = evaluateSurface(surf, dom.u[1], dom.v[0]);
  assert.ok(len3(sub3(pStart0, [10, 0, 0])) < 1e-4, `start u0 mismatch: ${pStart0}`);
  assert.ok(len3(sub3(pStart1, [-6, 3, 0])) < 1e-4, `start u1 mismatch (mirror flip if y<0): ${pStart1}`);

  const pEnd0 = evaluateSurface(surf, dom.u[0], dom.v[1]);
  const pEnd1 = evaluateSurface(surf, dom.u[1], dom.v[1]);
  assert.ok(len3(sub3(pEnd0, [10, 0, -30])) < 1e-4, `end u0 mismatch: ${pEnd0}`);
  assert.ok(len3(sub3(pEnd1, [-6, 3, -30])) < 1e-4, `end u1 mismatch (mirror flip if y<0): ${pEnd1}`);

  const plusZRes = sweepSurfaceSheet({
    id: 'sweep_pos_z_asym',
    profile: [asymBez],
    path: [lineCurve('path_pos_z', [0, 0, 0], [0, 0, 30])],
    orientation: 'perpendicular',
  });
  const surfPos = nurbsOf(plusZRes.brep.faces[0]);
  const domPos = surfaceDomain(surfPos);

  const distToCurve = (pt, c, zShift = 0) => {
    let bestT = 0;
    let bestD = Infinity;
    for (let s = 0; s <= 128; s++) {
      const t = s / 128;
      const q = evaluateCurve(c, t);
      const d = len3(sub3(pt, [q[0], q[1], q[2] + zShift]));
      if (d < bestD) { bestD = d; bestT = t; }
    }
    let lo = Math.max(0, bestT - 1 / 128);
    let hi = Math.min(1, bestT + 1 / 128);
    const phi = (Math.sqrt(5) - 1) / 2;
    for (let it = 0; it < 40; it++) {
      const m1 = hi - phi * (hi - lo);
      const m2 = lo + phi * (hi - lo);
      const q1 = evaluateCurve(c, m1);
      const q2 = evaluateCurve(c, m2);
      const d1 = len3(sub3(pt, [q1[0], q1[1], q1[2] + zShift]));
      const d2 = len3(sub3(pt, [q2[0], q2[1], q2[2] + zShift]));
      if (d1 < d2) hi = m2;
      else lo = m1;
    }
    const q = evaluateCurve(c, 0.5 * (lo + hi));
    return len3(sub3(pt, [q[0], q[1], q[2] + zShift]));
  };
  for (let k = 0; k <= 16; k++) {
    const frac = k / 16;
    const u = dom.u[0] + (dom.u[1] - dom.u[0]) * frac;
    const uPos = domPos.u[0] + (domPos.u[1] - domPos.u[0]) * frac;
    const ps = evaluateSurface(surf, u, dom.v[0]);
    const psPos = evaluateSurface(surfPos, uPos, domPos.v[0]);
    const pe = evaluateSurface(surf, u, dom.v[1]);
    // Exact parity between -Z and +Z start sections (< 1e-6 mm, zero mirror flip!)
    assert.ok(len3(sub3(ps, psPos)) < 1e-6, `-Z vs +Z start parity mismatch at k=${k}: ${ps} vs ${psPos}`);
    assert.ok(ps[1] >= -1e-4, `unexpected negative Y at start (mirror flip!): ${ps}`);
    assert.ok(pe[1] >= -1e-4, `unexpected negative Y at end (mirror flip!): ${pe}`);
    assert.ok(distToCurve(ps, asymBez, 0) < 0.01, `start drift at k=${k}: ${distToCurve(ps, asymBez, 0)}`);
    assert.ok(distToCurve(pe, asymBez, -30) < 0.01, `end drift at k=${k}: ${distToCurve(pe, asymBez, -30)}`);
  }
});

test('#3684 (2): non-planar closed 3D path RMF holonomy closure joins G1 smoothly and refuses closed endScale !== 1', () => {
  // Smooth C1 closed non-planar 3D loop (4 cubic Bézier segments with substantial Z oscillation -> nonzero RMF holonomy)
  const R = 40;
  const ptAt = (th) => [
    R * Math.cos(th),
    R * Math.sin(th),
    12 * Math.sin(2 * th) + 6 * Math.cos(th),
  ];
  const tanAt = (th) => [
    -R * Math.sin(th),
    R * Math.cos(th),
    24 * Math.cos(2 * th) - 6 * Math.sin(th),
  ];
  const segCount = 4;
  const dt = (2 * Math.PI) / segCount;
  const closed3DPath = [];
  for (let i = 0; i < segCount; i++) {
    const t0 = i * dt;
    const t1 = (i + 1) * dt;
    const p0 = ptAt(t0);
    const p3 = ptAt(t1);
    const d0 = tanAt(t0);
    const d1 = tanAt(t1);
    const p1 = [p0[0] + (dt / 3) * d0[0], p0[1] + (dt / 3) * d0[1], p0[2] + (dt / 3) * d0[2]];
    const p2 = [p3[0] - (dt / 3) * d1[0], p3[1] - (dt / 3) * d1[1], p3[2] - (dt / 3) * d1[2]];
    closed3DPath.push({
      kind: 'curve',
      id: `loop_seg_${i}`,
      degree: 3,
      knots: [0, 0, 0, 0, 1, 1, 1, 1],
      controlPoints: [p0, p1, p2, p3],
      weights: [1, 1, 1, 1],
    });
  }

  // Asymmetric open ribbon profile placed at path start p0 = (40, 0, 6) perpendicular to start tangent (0, 40, 24)
  const p0 = ptAt(0);
  const t0 = unit3(tanAt(0));
  const x0 = unit3([1, 0, 0]); // perpendicular to t0 = (0, 40, 24)/|...|
  const y0 = unit3(cross3(t0, x0));
  const profPt = (u, v) => [
    p0[0] + u * x0[0] + v * y0[0],
    p0[1] + u * x0[1] + v * y0[1],
    p0[2] + u * x0[2] + v * y0[2],
  ];
  const asymProfile = [
    lineCurve('rib_a', profPt(-3, -1), profPt(5, 0)),
    lineCurve('rib_b', profPt(5, 0), profPt(2, 4)),
  ];

  // Closed path with endScale !== 1 MUST be refused with SurfaceSweepError('PARAMETER')
  assert.throws(
    () =>
      sweepSurfaceSheet({
        id: 'closed_bad_scale',
        profile: asymProfile,
        path: closed3DPath,
        orientation: 'perpendicular',
        endScale: 2.0,
      }),
    err => err instanceof SurfaceSweepError && err.refusal === 'PARAMETER',
  );

  // Closed non-planar 3D path with endScale = 1 succeeds with smooth G1 seam closure
  const res = sweepSurfaceSheet({
    id: 'closed_3d_holonomy',
    profile: asymProfile,
    path: closed3DPath,
    orientation: 'perpendicular',
  });
  const chk = checkBrep(res.brep, { strict: true });
  assert.equal(chk.valid, true, `closed 3D loop sweep failed strict check: ${chk.issues.join('; ')}`);
  assert.equal(res.report.closedPath, true);

  // Closed loft splits into periodic half-faces: verify closing seam between last face's v1 and first face's v0
  // has zero G0 gap (< 1e-3 mm) AND smooth G1 tangent continuity (< 3 deg) with ZERO holonomy twist!
  const firstSurf = nurbsOf(res.brep.faces[0]);
  const lastSurf = nurbsOf(res.brep.faces[res.brep.faces.length - 1]);
  const dFirst = surfaceDomain(firstSurf);
  const dLast = surfaceDomain(lastSurf);
  for (const frac of [0.1, 0.5, 0.9]) {
    const uF = dFirst.u[0] + (dFirst.u[1] - dFirst.u[0]) * frac;
    const uL = dLast.u[0] + (dLast.u[1] - dLast.u[0]) * frac;
    const dStart = evaluateSurfaceD1(firstSurf, uF, dFirst.v[0]);
    const dEnd = evaluateSurfaceD1(lastSurf, uL, dLast.v[1]);
    const gap = len3(sub3(dStart.point, dEnd.point));
    assert.ok(gap < 1e-3, `closed seam G0 gap=${gap.toFixed(5)} mm at frac=${frac}`);
    const cosAngle = Math.max(-1, Math.min(1, dot3(unit3(dStart.dv), unit3(dEnd.dv))));
    const angleDeg = (Math.acos(cosAngle) * 180) / Math.PI;
    assert.ok(angleDeg < 3.0, `closed seam G1 tangent kink=${angleDeg.toFixed(2)} deg at frac=${frac}`);
  }
});

test('#3684 (3): 90-deg and 180-deg short-radius circular arc paths preserve exact analytic start/end tangents (< 0.5 deg)', () => {
  // Profile radius R_prof = 20 mm; 90-deg arc length L = 100 mm -> R_arc = 200 / pi ≈ 63.662 mm
  // Previously tanWindow = 0.2 caused ~18 deg tilt on 90-deg arc and ~36 deg tilt on 180-deg arc!
  const rArc = 200 / Math.PI;
  const rProf = 20;

  // Profile in XZ plane at (rArc, 0, 0), perpendicular to arc start tangent +Y = (0, 1, 0)
  const profCurves = [
    lineCurve('p_h', [rArc - rProf, 0, 0], [rArc + rProf, 0, 0]),
    lineCurve('p_v', [rArc + rProf, 0, 0], [rArc + rProf, 0, rProf]),
  ];

  // Helper: measure cross-section plane normal at v = vFrac from 3 non-collinear points on the swept profile section
  const sectionPlaneNormalAt = (brep, vFrac) => {
    const s0 = nurbsOf(brep.faces[0]);
    const d0 = surfaceDomain(s0);
    const v = d0.v[0] + (d0.v[1] - d0.v[0]) * vFrac;
    const u0 = d0.u[0];
    const uMid = d0.u[0] + (d0.u[1] - d0.u[0]) * 0.5;
    const u1 = d0.u[1];
    const pA = evaluateSurface(s0, u0, v);
    const pB = evaluateSurface(s0, uMid, v);
    const pC = evaluateSurface(s0, u1, v);
    return unit3(cross3(sub3(pB, pA), sub3(pC, pB)));
  };

  const angleBetweenAxesDeg = (a, b) => {
    const c = Math.max(-1, Math.min(1, Math.abs(dot3(unit3(a), unit3(b)))));
    return (Math.acos(c) * 180) / Math.PI;
  };

  // Case A: 90-deg rational circular arc (start tangent = +Y, end tangent = -X)
  const arc90 = rational90Arc('arc90', [rArc, 0, 0], [rArc, rArc, 0], [0, rArc, 0]);
  const res90 = sweepSurfaceSheet({
    id: 'sweep_arc90',
    profile: profCurves,
    path: [arc90],
    orientation: 'perpendicular',
  });
  assert.equal(checkBrep(res90.brep, { strict: true }).valid, true);
  const startErr90 = angleBetweenAxesDeg(sectionPlaneNormalAt(res90.brep, 0), [0, 1, 0]);
  const endErr90 = angleBetweenAxesDeg(sectionPlaneNormalAt(res90.brep, 1), [-1, 0, 0]);
  assert.ok(startErr90 < 0.5, `90-deg arc start section tangent error=${startErr90.toFixed(3)} deg (expected < 0.5 deg)`);
  assert.ok(endErr90 < 0.5, `90-deg arc end section tangent error=${endErr90.toFixed(3)} deg (expected < 0.5 deg)`);

  // Case B: 180-deg rational circular arc (two tangent 90-deg arcs: start tangent = +Y, end tangent = -Y)
  const arc90b = rational90Arc('arc90b', [0, rArc, 0], [-rArc, rArc, 0], [-rArc, 0, 0]);
  const res180 = sweepSurfaceSheet({
    id: 'sweep_arc180',
    profile: profCurves,
    path: [arc90, arc90b],
    orientation: 'perpendicular',
  });
  assert.equal(checkBrep(res180.brep, { strict: true }).valid, true);
  const startErr180 = angleBetweenAxesDeg(sectionPlaneNormalAt(res180.brep, 0), [0, 1, 0]);
  const endErr180 = angleBetweenAxesDeg(sectionPlaneNormalAt(res180.brep, 1), [0, -1, 0]);
  assert.ok(startErr180 < 0.5, `180-deg arc start section tangent error=${startErr180.toFixed(3)} deg (expected < 0.5 deg)`);
  assert.ok(endErr180 < 0.5, `180-deg arc end section tangent error=${endErr180.toFixed(3)} deg (expected < 0.5 deg)`);
});

test('#5273: closed sweep path rejects non-periodic twistAngle (e.g. 180 deg) and preserves full ribbon width for 360 deg multiples', () => {
  const R = 30;
  const closedCircle = [
    rational90Arc('c0', [R, 0, 0], [R, R, 0], [0, R, 0]),
    rational90Arc('c1', [0, R, 0], [-R, R, 0], [-R, 0, 0]),
    rational90Arc('c2', [-R, 0, 0], [-R, -R, 0], [0, -R, 0]),
    rational90Arc('c3', [0, -R, 0], [R, -R, 0], [R, 0, 0]),
  ];
  const ribbonProfile = [lineCurve('rib', [22, 0, 0], [38, 0, 0])];

  // Non-periodic twist angles (180, 135, 225, -90, 540) must be rejected with PARAMETER refusal
  for (const badTwist of [180, 135, 225, -90, 540]) {
    assert.throws(
      () =>
        sweepSurfaceSheet({
          id: `closed_bad_twist_${badTwist}`,
          profile: ribbonProfile,
          path: closedCircle,
          twistAngle: badTwist,
        }),
      err => err instanceof SurfaceSweepError && err.refusal === 'PARAMETER',
      `expected PARAMETER refusal for closed path with twistAngle=${badTwist}`,
    );
  }

  // Periodic twistAngle = 360 deg succeeds and maintains ~16 mm ribbon width with zero pinch collapse
  const periodic = sweepSurfaceSheet({
    id: 'closed_twist_360',
    profile: ribbonProfile,
    path: closedCircle,
    twistAngle: 360,
  });
  const chk = checkBrep(periodic.brep, { strict: true });
  assert.equal(chk.valid, true, `closed 360 deg twist sweep failed strict check: ${chk.issues.join('; ')}`);
  let minWidth = Infinity;
  for (const face of periodic.brep.faces) {
    const s = nurbsOf(face);
    const d = surfaceDomain(s);
    for (let k = 0; k <= 40; k++) {
      const v = d.v[0] + ((d.v[1] - d.v[0]) * k) / 40;
      const p0 = evaluateSurface(s, d.u[0], v);
      const p1 = evaluateSurface(s, d.u[1], v);
      const w = len3(sub3(p1, p0));
      if (w < minWidth) minWidth = w;
    }
  }
  assert.ok(minWidth > 15.0, `expected uniform ~16 mm ribbon width across closing span, got minWidth=${minWidth.toFixed(4)} mm`);
});
