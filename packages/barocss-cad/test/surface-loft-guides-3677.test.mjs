// #3677: Surface Loft Guide Rail Hardening — Reversed Guide Auto-Flip, Contact/Crossing Validation,
// Non-Uniform Multi-Section Parameter Alignment, and Per-Section Rail Phase Matching.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SurfaceLoftError,
  checkBrep,
  evaluateSurface,
  loftSurfaceSheet,
  surfaceDomain,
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

function quadCurve(id, a, m, b) {
  return {
    kind: 'curve',
    id,
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [a, m, b],
    weights: [1, 1, 1],
  };
}

function cubicCurve(id, p0, p1, p2, p3) {
  return {
    kind: 'curve',
    id,
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [p0, p1, p2, p3],
    weights: [1, 1, 1, 1],
  };
}

function polylineCurve(id, pts) {
  const n = pts.length;
  const knots = [0, 0];
  for (let i = 1; i < n - 1; i++) knots.push(i / (n - 1));
  knots.push(1, 1);
  return {
    kind: 'curve',
    id,
    degree: 1,
    knots,
    controlPoints: pts,
    weights: new Array(n).fill(1),
  };
}

function circleLoopCurves(id, radius, z) {
  const w = Math.SQRT1_2;
  const r = radius;
  return [
    { kind: 'curve', id: `${id}_q0`, degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[r, 0, z], [r, r, z], [0, r, z]], weights: [1, w, 1] },
    { kind: 'curve', id: `${id}_q1`, degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[0, r, z], [-r, r, z], [-r, 0, z]], weights: [1, w, 1] },
    { kind: 'curve', id: `${id}_q2`, degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[-r, 0, z], [-r, -r, z], [0, -r, z]], weights: [1, w, 1] },
    { kind: 'curve', id: `${id}_q3`, degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[0, -r, z], [r, -r, z], [r, 0, z]], weights: [1, w, 1] },
  ];
}

test('#3677-1a: reversed guide curves auto-flip cleanly and match forward-guide surface without bowtie inversion', () => {
  const sections = [
    [lineCurve('s0', [0, 0, 0], [30, 0, 0])],
    [lineCurve('s1', [0, 0, 100], [30, 0, 100])],
  ];
  const g0Fwd = quadCurve('g0', [0, 0, 0], [0, 12, 50], [0, 0, 100]);
  const g1Fwd = quadCurve('g1', [30, 0, 0], [30, -10, 50], [30, 0, 100]);
  const g0Rev = quadCurve('g0_rev', [0, 0, 100], [0, 12, 50], [0, 0, 0]);
  const g1Rev = quadCurve('g1_rev', [30, 0, 100], [30, -10, 50], [30, 0, 0]);

  const fwdRes = loftSurfaceSheet({ id: 'fwd', sections, guides: [g0Fwd, g1Fwd] });
  const mixedRes = loftSurfaceSheet({ id: 'mixed', sections, guides: [g0Fwd, g1Rev] });
  const revRes = loftSurfaceSheet({ id: 'rev', sections, guides: [g0Rev, g1Rev] });

  for (const [label, res] of [['fwd', fwdRes], ['mixed', mixedRes], ['rev', revRes]]) {
    const chk = checkBrep(res.brep, { strict: true });
    assert.equal(chk.valid, true, `${label} strict check failed: ${chk.issues.join('; ')}`);
  }

  const sFwd = fwdRes.brep.faces[0].surface;
  const sMix = mixedRes.brep.faces[0].surface;
  const sRev = revRes.brep.faces[0].surface;
  const dFwd = surfaceDomain(sFwd);
  const dMix = surfaceDomain(sMix);
  const dRev = surfaceDomain(sRev);

  let maxDiffMix = 0;
  let maxDiffRev = 0;
  for (let iu = 0; iu <= 8; iu++) {
    for (let iv = 0; iv <= 8; iv++) {
      const fu = iu / 8, fv = iv / 8;
      const pF = evaluateSurface(sFwd, dFwd.u[0] + fu * (dFwd.u[1] - dFwd.u[0]), dFwd.v[0] + fv * (dFwd.v[1] - dFwd.v[0]));
      const pM = evaluateSurface(sMix, dMix.u[0] + fu * (dMix.u[1] - dMix.u[0]), dMix.v[0] + fv * (dMix.v[1] - dMix.v[0]));
      const pR = evaluateSurface(sRev, dRev.u[0] + fu * (dRev.u[1] - dRev.u[0]), dRev.v[0] + fv * (dRev.v[1] - dRev.v[0]));
      assert.ok(pM[2] >= -0.2 && pM[2] <= 100.2, `mixed guide z out of range: ${pM[2]}`);
      assert.ok(pR[2] >= -0.2 && pR[2] <= 100.2, `reversed guide z out of range: ${pR[2]}`);
      maxDiffMix = Math.max(maxDiffMix, Math.hypot(pF[0] - pM[0], pF[1] - pM[1], pF[2] - pM[2]));
      maxDiffRev = Math.max(maxDiffRev, Math.hypot(pF[0] - pR[0], pF[1] - pR[1], pF[2] - pR[2]));
    }
  }
  assert.ok(maxDiffMix < 1e-2, `mixed reversed guide deviated from forward by ${maxDiffMix} mm`);
  assert.ok(maxDiffRev < 1e-2, `all-reversed guide deviated from forward by ${maxDiffRev} mm`);
});

test('#3677-1b: detached, missing-intermediate, crossing, and self-intersecting guides throw SurfaceLoftError(GEOMETRY)', () => {
  const sections2 = [
    [lineCurve('s0', [0, 0, 0], [30, 0, 0])],
    [lineCurve('s1', [0, 0, 60], [30, 0, 60])],
  ];

  // 1) Detached guide (100 mm away from sections)
  assert.throws(
    () => loftSurfaceSheet({
      id: 'detached',
      sections: sections2,
      guides: [lineCurve('far', [0, 100, 0], [0, 100, 60])],
    }),
    (err) => err instanceof SurfaceLoftError && err.refusal === 'GEOMETRY',
  );

  // 2) Guide contacts start & end sections but misses intermediate section by 15 mm
  const sections3 = [
    [lineCurve('m0', [0, 0, 0], [30, 0, 0])],
    [lineCurve('m1', [0, 15, 30], [30, 15, 30])],
    [lineCurve('m2', [0, 0, 60], [30, 0, 60])],
  ];
  assert.throws(
    () => loftSurfaceSheet({
      id: 'miss_mid',
      sections: sections3,
      guides: [lineCurve('straight_miss', [0, 0, 0], [0, 0, 60])],
    }),
    (err) => err instanceof SurfaceLoftError && err.refusal === 'GEOMETRY',
  );

  // 3) Two crossing X-shaped guide rails
  assert.throws(
    () => loftSurfaceSheet({
      id: 'crossing',
      sections: sections2,
      guides: [
        lineCurve('x0', [0, 0, 0], [30, 0, 60]),
        lineCurve('x1', [30, 0, 0], [0, 0, 60]),
      ],
    }),
    (err) => err instanceof SurfaceLoftError && err.refusal === 'GEOMETRY',
  );

  // 4) Self-intersecting loop guide curve (symmetric in y, reverses in z -> exact 3D loop crossing at z=30)
  assert.throws(
    () => loftSurfaceSheet({
      id: 'self_int',
      sections: sections2,
      guides: [
        cubicCurve('loop_g', [0, 0, 0], [0, 60, 120], [0, 60, -60], [0, 0, 60]),
      ],
    }),
    (err) => err instanceof SurfaceLoftError && err.refusal === 'GEOMETRY',
  );
});

test('#3677-2: non-uniform 3-section loft (z = 0, 10, 100) with bulged guides accurately interpolates intermediate z=10 section', () => {
  // Non-uniform spacing: baseNormV ~ [0, 0.1, 1.0]; intermediate section at z=10 is shifted to y=8!
  const sections = [
    [lineCurve('nu0', [0, 0, 0], [40, 0, 0])],
    [lineCurve('nu1', [0, 8, 10], [40, 8, 10])],
    [lineCurve('nu2', [0, 0, 100], [40, 0, 100])],
  ];
  // Piecewise guides passing through (x, 0, 0) -> (x, 8, 10) -> (x, 20, 55) -> (x, 0, 100)
  // Notice the strong bulge at z=55 stretches guide arc length relative to chord baseNormV!
  const gLeft = polylineCurve('gl', [[0, 0, 0], [0, 8, 10], [0, 22, 55], [0, 0, 100]]);
  const gRight = polylineCurve('gr', [[40, 0, 0], [40, 8, 10], [40, -14, 55], [40, 0, 100]]);

  const res = loftSurfaceSheet({ id: 'non_uniform_3sec', sections, guides: [gLeft, gRight] });
  const chk = checkBrep(res.brep, { strict: true });
  assert.equal(chk.valid, true, `non-uniform loft invalid: ${chk.issues.join('; ')}`);

  const surf = res.brep.faces[0].surface;
  const dom = surfaceDomain(surf);

  // For every u station along [0, 1], find the v where the surface crosses z = 10 and verify y === 8!
  let maxMidErr = 0;
  for (let iu = 0; iu <= 8; iu++) {
    const u = dom.u[0] + (iu / 8) * (dom.u[1] - dom.u[0]);
    let lo = dom.v[0], hi = dom.v[1];
    for (let it = 0; it < 40; it++) {
      const mid = 0.5 * (lo + hi);
      if (evaluateSurface(surf, u, mid)[2] < 10) lo = mid;
      else hi = mid;
    }
    const pMid = evaluateSurface(surf, u, 0.5 * (lo + hi));
    const errY = Math.abs(pMid[1] - 8);
    const errZ = Math.abs(pMid[2] - 10);
    maxMidErr = Math.max(maxMidErr, Math.hypot(errY, errZ));
  }
  assert.ok(maxMidErr < 0.05, `intermediate z=10 section drifted by ${maxMidErr.toFixed(4)} mm (expected < 0.05 mm)`);
});

test('#3677-3: per-section rail phase matching eliminates top-boundary distortion on twisted closed and open guide lofts', () => {
  // 3a) Closed circular sections R=20 at z=0 and z=60 with 2 rails twisting +45 deg (PI/4) and bulging radially at z=30
  const R = 20;
  const H = 60;
  const twist = Math.PI / 4;
  const sec0 = circleLoopCurves('c0', R, 0);
  const sec1 = circleLoopCurves('c1', R, H);

  const makeHelicalGuide = (id, theta0, rMid) => {
    const p0 = [R * Math.cos(theta0), R * Math.sin(theta0), 0];
    const pMid = [rMid * Math.cos(theta0 + 0.5 * twist), rMid * Math.sin(theta0 + 0.5 * twist), 0.5 * H];
    const p1 = [R * Math.cos(theta0 + twist), R * Math.sin(theta0 + twist), H];
    // Quadratic Bezier control point so curve passes through pMid at t=0.5: M = 2*pMid - 0.5*(p0 + p1)
    const ctrl = [
      2 * pMid[0] - 0.5 * (p0[0] + p1[0]),
      2 * pMid[1] - 0.5 * (p0[1] + p1[1]),
      2 * pMid[2] - 0.5 * (p0[2] + p1[2]),
    ];
    return quadCurve(id, p0, ctrl, p1);
  };

  const gA = makeHelicalGuide('hel_a', 0, 26);
  const gB = makeHelicalGuide('hel_b', Math.PI, 26);
  const closedRes = loftSurfaceSheet({ id: 'twisted_cyl', sections: [sec0, sec1], guides: [gA, gB] });
  const closedChk = checkBrep(closedRes.brep, { strict: true });
  assert.equal(closedChk.valid, true, `twisted closed loft invalid: ${closedChk.issues.join('; ')}`);

  // Verify bottom (v=v0) and top (v=v1) boundaries sit strictly on the exact radius-20 circles (zero phase-drift distortion!)
  let maxTopRadErr = 0;
  let maxBotRadErr = 0;
  let maxMidR = 0;
  for (const face of closedRes.brep.faces) {
    const dom = surfaceDomain(face.surface);
    for (let k = 0; k <= 8; k++) {
      const u = dom.u[0] + (k / 8) * (dom.u[1] - dom.u[0]);
      const pBot = evaluateSurface(face.surface, u, dom.v[0]);
      const pTop = evaluateSurface(face.surface, u, dom.v[1]);
      const pMid = evaluateSurface(face.surface, u, 0.5 * (dom.v[0] + dom.v[1]));
      maxBotRadErr = Math.max(maxBotRadErr, Math.abs(Math.hypot(pBot[0], pBot[1]) - R), Math.abs(pBot[2]));
      maxTopRadErr = Math.max(maxTopRadErr, Math.abs(Math.hypot(pTop[0], pTop[1]) - R), Math.abs(pTop[2] - H));
      maxMidR = Math.max(maxMidR, Math.hypot(pMid[0], pMid[1]));
    }
  }
  assert.ok(maxBotRadErr < 0.05, `bottom boundary distorted by ${maxBotRadErr.toFixed(4)} mm`);
  assert.ok(maxTopRadErr < 0.05, `top boundary distorted by ${maxTopRadErr.toFixed(4)} mm (phase drift leaked!)`);
  assert.ok(maxMidR > 25.5 && maxMidR < 26.5, `expected mid-height radial bulge ~26 mm, got ${maxMidR.toFixed(3)} mm`);

  // 3b) Open sections with an interior guide drifting from u=1/3 (x=10) at z=0 to u=2/3 (x=20) at z=40
  const openSec0 = [lineCurve('os0', [0, 0, 0], [30, 0, 0])];
  const openSec1 = [lineCurve('os1', [0, 0, 40], [30, 0, 40])];
  const driftGuide = quadCurve('drift', [10, 0, 0], [15, 10, 20], [20, 0, 40]);
  const openRes = loftSurfaceSheet({ id: 'open_drift', sections: [openSec0, openSec1], guides: [driftGuide] });
  const openChk = checkBrep(openRes.brep, { strict: true });
  assert.equal(openChk.valid, true, `open drifting-rail loft invalid: ${openChk.issues.join('; ')}`);

  const openSurf = openRes.brep.faces[0].surface;
  const openDom = surfaceDomain(openSurf);
  for (let k = 0; k <= 12; k++) {
    const u = openDom.u[0] + (k / 12) * (openDom.u[1] - openDom.u[0]);
    const pBot = evaluateSurface(openSurf, u, openDom.v[0]);
    const pTop = evaluateSurface(openSurf, u, openDom.v[1]);
    assert.ok(Math.abs(pBot[1]) < 1e-3 && Math.abs(pBot[2]) < 1e-3, `open bottom drifted: ${JSON.stringify(pBot)}`);
    assert.ok(Math.abs(pTop[1]) < 1e-3 && Math.abs(pTop[2] - 40) < 1e-3, `open top drifted: ${JSON.stringify(pTop)}`);
  }
});
