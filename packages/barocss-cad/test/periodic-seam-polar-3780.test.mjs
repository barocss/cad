import test from 'node:test';
import assert from 'node:assert/strict';

import {
  checkBrep,
  curveDomain,
  evaluateCurve,
  evaluateSurface,
  inspectSurfacePeriodicity,
  normalizeBrepPeriodicSeams,
  surfaceDomain,
} from '../dist/index.js';

function makeFull360CylinderSurface(radius = 12, height = 24) {
  const w = Math.SQRT1_2;
  const uW = [1, w, 1, w, 1, w, 1, w, 1];
  const ring = (z) => [
    [radius, 0, z], [radius, radius, z], [0, radius, z],
    [-radius, radius, z], [-radius, 0, z], [-radius, -radius, z],
    [0, -radius, z], [radius, -radius, z], [radius, 0, z],
  ];
  const r0 = ring(0);
  const r1 = ring(height);
  return {
    kind: 'surface',
    id: 'cyl_3780',
    degreeU: 2,
    degreeV: 1,
    knotsU: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: r0.map((p, i) => [p, r1[i]]),
    weights: uW.map((wu) => [wu, wu]),
  };
}

function makeFull360TorusSurface(R = 20, r = 5) {
  const w = Math.SQRT1_2;
  const uW = [1, w, 1, w, 1, w, 1, w, 1];
  const vW = [1, w, 1, w, 1, w, 1, w, 1];
  const dir = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]];
  const prof = [[R + r, 0], [R + r, r], [R, r], [R - r, r], [R - r, 0], [R - r, -r], [R, -r], [R + r, -r], [R + r, 0]];
  const controlPoints = [];
  const weights = [];
  for (let i = 0; i < 9; i++) {
    const [dx, dy] = dir[i];
    controlPoints.push(prof.map(([rho, z]) => [dx * rho, dy * rho, z]));
    weights.push(vW.map((wv) => uW[i] * wv));
  }
  return {
    kind: 'surface',
    id: 'torus_3780',
    degreeU: 2,
    degreeV: 2,
    knotsU: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
    knotsV: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
    controlPoints,
    weights,
  };
}

function lineCurve(id, p0, p1) {
  return {
    kind: 'curve',
    id,
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [p0, p1],
    weights: [1, 1],
  };
}

/**
 * Fits a tight clamped cubic B-spline 3D curve interpolating `S(wrap(pcurve(t)))` on `[0, 1]`.
 */
function fit3DCurveFromUnwrappedPcurve(id, surface, unwrappedPcurve, samples = 49) {
  const n = samples;
  const p = 3;
  const [t0, t1] = curveDomain(unwrappedPcurve);
  const params = Array.from({ length: n }, (_, i) => t0 + ((t1 - t0) * i) / (n - 1));
  const pts = params.map((t) => {
    const uv = evaluateCurve(unwrappedPcurve, t);
    const uWrap = ((uv[0] % 1) + 1) % 1;
    const vWrap = ((uv[1] % 1) + 1) % 1;
    return evaluateSurface(surface, uWrap, vWrap);
  });

  const knots = [t0, t0, t0, t0];
  for (let j = 1; j <= n - p - 1; j++) {
    let sum = 0;
    for (let i = j; i < j + p; i++) sum += params[i];
    knots.push(sum / p);
  }
  knots.push(t1, t1, t1, t1);

  const evalBasis = (t) => {
    const N = new Array(n).fill(0);
    if (t <= t0) { N[0] = 1; return N; }
    if (t >= t1) { N[n - 1] = 1; return N; }
    let span = p;
    for (let i = p; i < n; i++) {
      if (t >= knots[i] && t < knots[i + 1]) { span = i; break; }
    }
    const B = new Array(p + 1).fill(0);
    B[0] = 1;
    for (let d = 1; d <= p; d++) {
      const next = new Array(d + 1).fill(0);
      for (let r = 0; r < d; r++) {
        const left = knots[span - d + 1 + r];
        const right = knots[span + 1 + r];
        const saved = right > left ? B[r] / (right - left) : 0;
        next[r] += (right - t) * saved;
        next[r + 1] += (t - left) * saved;
      }
      for (let r = 0; r <= d; r++) B[r] = next[r];
    }
    for (let r = 0; r <= p; r++) N[span - p + r] = B[r];
    return N;
  };

  const A = params.map((t) => evalBasis(t));
  const rhs = pts.map((q) => [q[0], q[1], q[2]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    [A[col], A[piv]] = [A[piv], A[col]];
    [rhs[col], rhs[piv]] = [rhs[piv], rhs[col]];
    const diag = A[col][col];
    for (let c = col; c < n; c++) A[col][c] /= diag;
    for (let k = 0; k < 3; k++) rhs[col][k] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = A[r][col];
      if (factor === 0) continue;
      for (let c = col; c < n; c++) A[r][c] -= factor * A[col][c];
      for (let k = 0; k < 3; k++) rhs[r][k] -= factor * rhs[col][k];
    }
  }
  return {
    kind: 'curve',
    id,
    degree: 3,
    knots,
    controlPoints: rhs,
    weights: new Array(n).fill(1),
  };
}

function assertExactBoehmSplitIdentity(subs, surface, unwrappedCurve, maxErrMM = 1e-9) {
  for (const sub of subs) {
    const [st0, st1] = curveDomain(sub.pcurve);
    for (let k = 0; k <= 8; k++) {
      const t = st0 + ((st1 - st0) * k) / 8;
      const uvSub = evaluateCurve(sub.pcurve, t);
      const uvOrig = evaluateCurve(unwrappedCurve, t);
      const pSub = evaluateSurface(surface, uvSub[0], uvSub[1]);
      const pOrig = evaluateSurface(surface, ((uvOrig[0] % 1) + 1) % 1, ((uvOrig[1] % 1) + 1) % 1);
      const err = Math.hypot(pSub[0] - pOrig[0], pSub[1] - pOrig[1], pSub[2] - pOrig[2]);
      assert.ok(err < maxErrMM, `exact Boehm split surface deviation ${err} mm >= ${maxErrMM} mm on ${sub.id}`);
    }
  }
}

function assertAllPcurvesInDomainAndSynced(brep, surface, maxGapMM) {
  const dom = surfaceDomain(surface);
  const edgeById = new Map(brep.edges.map((e) => [e.id, e]));
  for (const co of brep.coedges) {
    if (!co.pcurve) continue;
    const edge = edgeById.get(co.edge);
    assert.ok(edge, `missing edge ${co.edge}`);
    const tol = maxGapMM ?? edge.tolerance;
    const [pt0, pt1] = curveDomain(co.pcurve);
    const [et0, et1] = curveDomain(edge.curve);
    assert.equal(pt0, et0, `pcurve ${co.id} start domain ${pt0} !== edge ${et0}`);
    assert.equal(pt1, et1, `pcurve ${co.id} end domain ${pt1} !== edge ${et1}`);
    for (const pt of co.pcurve.controlPoints) {
      assert.ok(pt[0] >= dom.u[0] - 1e-9 && pt[0] <= dom.u[1] + 1e-9, `U=${pt[0]} escaped [${dom.u[0]}, ${dom.u[1]}]`);
      assert.ok(pt[1] >= dom.v[0] - 1e-9 && pt[1] <= dom.v[1] + 1e-9, `V=${pt[1]} escaped [${dom.v[0]}, ${dom.v[1]}]`);
      assert.equal(pt[2], 0, 'pcurve z coordinate must be strictly 0');
    }
    for (let k = 0; k <= 8; k++) {
      const t = pt0 + ((pt1 - pt0) * k) / 8;
      const uv = evaluateCurve(co.pcurve, t);
      const sp = evaluateSurface(surface, uv[0], uv[1]);
      const ep = evaluateCurve(edge.curve, t);
      const gap = Math.hypot(sp[0] - ep[0], sp[1] - ep[1], sp[2] - ep[2]);
      assert.ok(gap <= tol, `3D-UV sync gap ${gap} mm > ${tol} mm on ${co.id} at t=${t}`);
    }
  }
}

test('#3780 [1]: Degree-2 rational NURBS pcurve crossing cylinder seam preserves degree, rational weights, ALL branches, and strictCheck', () => {
  const surf = makeFull360CylinderSurface(12, 24);
  // Rational quadratic arch crossing u = 1.0 asymmetrically (u: 0.92 -> 0.97 -> 1.06, weight = 1.35 != 1)
  const unwrappedTop = {
    kind: 'curve',
    id: 'pc_top_unwrapped',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[0.92, 0.55, 0], [0.97, 0.78, 0], [1.06, 0.55, 0]],
    weights: [1, 1.35, 1],
  };
  // Wrapped/jumping version injected into coedge (pole 2 wraps to 0.06)
  const jumpingTop = {
    ...unwrappedTop,
    id: 'pc_top_jump',
    controlPoints: [[0.92, 0.55, 0], [0.97, 0.78, 0], [0.06, 0.55, 0]],
  };
  const unwrappedBot = {
    kind: 'curve',
    id: 'pc_bot_unwrapped',
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [[1.06, 0.2, 0], [0.92, 0.2, 0]],
    weights: [1, 1],
  };
  const jumpingBot = {
    ...unwrappedBot,
    id: 'pc_bot_jump',
    controlPoints: [[0.06, 0.2, 0], [0.92, 0.2, 0]],
  };

  const p01 = evaluateSurface(surf, 0.92, 0.55);
  const p11 = evaluateSurface(surf, 0.06, 0.55);
  const p10 = evaluateSurface(surf, 0.06, 0.2);
  const p00 = evaluateSurface(surf, 0.92, 0.2);

  const brep = {
    format: 'barocss-brep',
    version: 0,
    lengthUnit: 'mm',
    source: { family: 'test', id: 'cyl_deg2_rational' },
    bodies: [{ id: 'b0', kind: 'sheet', shells: ['s0'] }],
    shells: [{ id: 's0', body: 'b0', faces: ['f0'], closed: false }],
    faces: [{
      id: 'f0',
      shell: 's0',
      surface: surf,
      sense: 'forward',
      loops: ['l0'],
      analytic: { kind: 'cylinder', origin: [0, 0, 0], axis: [0, 0, 1], radius: 12, outward: 1 },
    }],
    loops: [{ id: 'l0', face: 'f0', kind: 'outer', coedges: ['c_top', 'c_right', 'c_bot', 'c_left'] }],
    coedges: [
      { id: 'c_top', edge: 'e_top', sense: 'forward', loop: 'l0', next: 'c_right', prev: 'c_left', twin: null, pcurve: jumpingTop },
      { id: 'c_right', edge: 'e_right', sense: 'forward', loop: 'l0', next: 'c_bot', prev: 'c_top', twin: null, pcurve: lineCurve('pc_r', [0.06, 0.55, 0], [0.06, 0.2, 0]) },
      { id: 'c_bot', edge: 'e_bot', sense: 'forward', loop: 'l0', next: 'c_left', prev: 'c_right', twin: null, pcurve: jumpingBot },
      { id: 'c_left', edge: 'e_left', sense: 'forward', loop: 'l0', next: 'c_top', prev: 'c_bot', twin: null, pcurve: lineCurve('pc_l', [0.92, 0.2, 0], [0.92, 0.55, 0]) },
    ],
    edges: [
      { id: 'e_top', curve: fit3DCurveFromUnwrappedPcurve('e_top_c', surf, unwrappedTop, 49), vertices: ['v01', 'v11'], tolerance: 1e-3 },
      { id: 'e_right', curve: lineCurve('e_r_c', p11, p10), vertices: ['v11', 'v10'], tolerance: 1e-3 },
      { id: 'e_bot', curve: fit3DCurveFromUnwrappedPcurve('e_bot_c', surf, unwrappedBot, 49), vertices: ['v10', 'v00'], tolerance: 1e-3 },
      { id: 'e_left', curve: lineCurve('e_l_c', p00, p01), vertices: ['v00', 'v01'], tolerance: 1e-3 },
    ],
    vertices: [
      { id: 'v00', point: p00, tolerance: 1e-3 },
      { id: 'v10', point: p10, tolerance: 1e-3 },
      { id: 'v11', point: p11, tolerance: 1e-3 },
      { id: 'v01', point: p01, tolerance: 1e-3 },
    ],
  };

  assert.equal(checkBrep(brep, { strict: true }).valid, false, 'pre-repair seam jump must fail strict check');

  const res = normalizeBrepPeriodicSeams(brep, { strictCheck: true });
  assert.equal(res.strictCheck.valid, true, `strictCheck failed: ${JSON.stringify(res.strictCheck.issues)}`);
  assert.equal(res.normalizedPcurveCount, 2);

  const topSubs = res.brep.coedges.filter((c) => c.id.startsWith('c_top__seam'));
  assert.equal(topSubs.length, 2, 'must preserve both branches of degree-2 rational pcurve');

  // Verify exact degree-2 AND non-unit rational weights preserved on BOTH split branches (no degree-1 downgrade!)
  for (const sub of topSubs) {
    assert.equal(sub.pcurve.degree, 2, `degree must remain 2, got ${sub.pcurve.degree}`);
    assert.ok(
      sub.pcurve.weights.some((w) => Math.abs(w - 1) > 1e-3),
      `rational weights must be preserved (got [${sub.pcurve.weights.join(', ')}])`,
    );
  }
  // Verify exact non-linear crossing parameter tSplit != 0.5 matches unwrappedTop(tSplit).u === 1.0
  const [, tSplit] = curveDomain(topSubs[0].pcurve);
  assert.ok(Math.abs(tSplit - 0.5) > 0.05, `asymmetric rational arch split t=${tSplit} must not be naive 0.5`);
  const uvAtSplit = evaluateCurve(unwrappedTop, tSplit);
  assert.ok(Math.abs(uvAtSplit[0] - 1.0) < 1e-9, `unwrapped u(tSplit)=${uvAtSplit[0]} must equal 1.0`);

  assertExactBoehmSplitIdentity(topSubs, surf, unwrappedTop, 1e-9);
  assertAllPcurvesInDomainAndSynced(res.brep, surf);

  // Idempotency: second call must perform 0 changes and return exact same B-Rep reference.
  const res2 = normalizeBrepPeriodicSeams(res.brep, { strictCheck: true });
  assert.equal(res2.strictCheck.valid, true);
  assert.equal(res2.seamCrossingCount, 0);
  assert.equal(res2.normalizedPcurveCount, 0);
  assert.equal(res2.brep, res.brep);
});

test('#3780 [2]: Degree-3 already-unwrapped rational pcurve with reversed coedge + adjacent twin face stays manifold & synced', () => {
  const surf = makeFull360CylinderSurface(12, 24);
  // Two adjacent patches on the same periodic cylinder sharing a curved degree-3 rational seam-crossing edge `e_mid`:
  // Face A (lower band) uses `e_mid` with sense 'forward'; Face B (upper band) uses `e_mid` with sense 'reversed' (twin!).
  const unwrappedMid = {
    kind: 'curve',
    id: 'pc_mid_deg3',
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [[0.90, 0.45, 0], [0.97, 0.56, 0], [1.05, 0.56, 0], [1.12, 0.45, 0]],
    weights: [1, 0.8, 1.25, 1],
  };
  const unwrappedBot = {
    kind: 'curve',
    id: 'pc_bot_u',
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [[1.12, 0.15, 0], [0.90, 0.15, 0]],
    weights: [1, 1],
  };
  const unwrappedTop = {
    kind: 'curve',
    id: 'pc_top_u',
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [[0.90, 0.85, 0], [1.12, 0.85, 0]],
    weights: [1, 1],
  };

  const p00 = evaluateSurface(surf, 0.90, 0.15);
  const p10 = evaluateSurface(surf, 0.12, 0.15);
  const p0m = evaluateSurface(surf, 0.90, 0.45);
  const p1m = evaluateSurface(surf, 0.12, 0.45);
  const p01 = evaluateSurface(surf, 0.90, 0.85);
  const p11 = evaluateSurface(surf, 0.12, 0.85);

  const eMidCurve = fit3DCurveFromUnwrappedPcurve('e_mid_c', surf, unwrappedMid, 55);
  const eBotCurve = fit3DCurveFromUnwrappedPcurve('e_bot_c', surf, unwrappedBot, 49);
  const eTopCurve = fit3DCurveFromUnwrappedPcurve('e_top_c', surf, unwrappedTop, 49);

  const brep = {
    format: 'barocss-brep',
    version: 0,
    lengthUnit: 'mm',
    source: { family: 'test', id: 'cyl_deg3_twin' },
    bodies: [{ id: 'b0', kind: 'sheet', shells: ['s0'] }],
    shells: [{ id: 's0', body: 'b0', faces: ['fA', 'fB'], closed: false }],
    faces: [
      {
        id: 'fA',
        shell: 's0',
        surface: surf,
        sense: 'forward',
        loops: ['lA'],
        analytic: { kind: 'cylinder', origin: [0, 0, 0], axis: [0, 0, 1], radius: 12, outward: 1 },
      },
      {
        id: 'fB',
        shell: 's0',
        surface: surf,
        sense: 'forward',
        loops: ['lB'],
        analytic: { kind: 'cylinder', origin: [0, 0, 0], axis: [0, 0, 1], radius: 12, outward: 1 },
      },
    ],
    loops: [
      { id: 'lA', face: 'fA', kind: 'outer', coedges: ['cA_mid', 'cA_r', 'cA_bot', 'cA_l'] },
      { id: 'lB', face: 'fB', kind: 'outer', coedges: ['cB_top', 'cB_r', 'cB_mid', 'cB_l'] },
    ],
    coedges: [
      // Face A uses ALREADY-UNWRAPPED out-of-domain pcurve on e_mid (forward) & wrapped jumping pcurve on e_bot
      { id: 'cA_mid', edge: 'e_mid', sense: 'forward', loop: 'lA', next: 'cA_r', prev: 'cA_l', twin: 'cB_mid', pcurve: unwrappedMid },
      { id: 'cA_r', edge: 'eA_r', sense: 'forward', loop: 'lA', next: 'cA_bot', prev: 'cA_mid', twin: null, pcurve: lineCurve('pcA_r', [0.12, 0.45, 0], [0.12, 0.15, 0]) },
      { id: 'cA_bot', edge: 'e_bot', sense: 'forward', loop: 'lA', next: 'cA_l', prev: 'cA_r', twin: null, pcurve: lineCurve('pcA_bot', [0.12, 0.15, 0], [0.90, 0.15, 0]) },
      { id: 'cA_l', edge: 'eA_l', sense: 'forward', loop: 'lA', next: 'cA_mid', prev: 'cA_bot', twin: null, pcurve: lineCurve('pcA_l', [0.90, 0.15, 0], [0.90, 0.45, 0]) },
      // Face B uses e_mid with sense 'reversed' (twin of cA_mid!) and pcurve: unwrappedMid (also out-of-domain)
      { id: 'cB_top', edge: 'e_top', sense: 'forward', loop: 'lB', next: 'cB_r', prev: 'cB_l', twin: null, pcurve: lineCurve('pcB_top', [0.90, 0.85, 0], [0.12, 0.85, 0]) },
      { id: 'cB_r', edge: 'eB_r', sense: 'forward', loop: 'lB', next: 'cB_mid', prev: 'cB_top', twin: null, pcurve: lineCurve('pcB_r', [0.12, 0.85, 0], [0.12, 0.45, 0]) },
      { id: 'cB_mid', edge: 'e_mid', sense: 'reversed', loop: 'lB', next: 'cB_l', prev: 'cB_r', twin: 'cA_mid', pcurve: { ...unwrappedMid, id: 'pcB_mid_deg3' } },
      { id: 'cB_l', edge: 'eB_l', sense: 'forward', loop: 'lB', next: 'cB_top', prev: 'cB_mid', twin: null, pcurve: lineCurve('pcB_l', [0.90, 0.45, 0], [0.90, 0.85, 0]) },
    ],
    edges: [
      { id: 'e_mid', curve: eMidCurve, vertices: ['v0m', 'v1m'], tolerance: 1e-3 },
      { id: 'eA_r', curve: lineCurve('eA_r_c', p1m, p10), vertices: ['v1m', 'v10'], tolerance: 1e-3 },
      { id: 'e_bot', curve: eBotCurve, vertices: ['v10', 'v00'], tolerance: 1e-3 },
      { id: 'eA_l', curve: lineCurve('eA_l_c', p00, p0m), vertices: ['v00', 'v0m'], tolerance: 1e-3 },
      { id: 'e_top', curve: eTopCurve, vertices: ['v01', 'v11'], tolerance: 1e-3 },
      { id: 'eB_r', curve: lineCurve('eB_r_c', p11, p1m), vertices: ['v11', 'v1m'], tolerance: 1e-3 },
      { id: 'eB_l', curve: lineCurve('eB_l_c', p0m, p01), vertices: ['v0m', 'v01'], tolerance: 1e-3 },
    ],
    vertices: [
      { id: 'v00', point: p00, tolerance: 1e-3 },
      { id: 'v10', point: p10, tolerance: 1e-3 },
      { id: 'v0m', point: p0m, tolerance: 1e-3 },
      { id: 'v1m', point: p1m, tolerance: 1e-3 },
      { id: 'v01', point: p01, tolerance: 1e-3 },
      { id: 'v11', point: p11, tolerance: 1e-3 },
    ],
  };

  assert.equal(checkBrep(brep, { strict: true }).valid, false);

  const res = normalizeBrepPeriodicSeams(brep, { strictCheck: true });
  assert.equal(res.strictCheck.valid, true, `twin strictCheck failed: ${JSON.stringify(res.strictCheck.issues)}`);

  const aMidSubs = res.brep.coedges.filter((c) => c.id.startsWith('cA_mid__seam'));
  const bMidSubs = res.brep.coedges.filter((c) => c.id.startsWith('cB_mid__seam'));
  assert.equal(aMidSubs.length, 2);
  assert.equal(bMidSubs.length, 2);

  // Verify degree-3 & rational weights preserved on all 4 twin sub-coedges
  for (const sub of [...aMidSubs, ...bMidSubs]) {
    assert.equal(sub.pcurve.degree, 3, `expected degree 3, got ${sub.pcurve.degree}`);
    assert.ok(sub.pcurve.weights.some((w) => Math.abs(w - 1) > 1e-3), 'rational weights must be preserved');
  }

  // Verify twin pairing matches identical sub-edges & reversed loop traversal order on Face B
  const coById = new Map(res.brep.coedges.map((c) => [c.id, c]));
  for (const aSub of aMidSubs) {
    assert.ok(aSub.twin, 'sub-coedge must preserve twin link');
    const bTwin = coById.get(aSub.twin);
    assert.ok(bTwin);
    assert.equal(bTwin.edge, aSub.edge, 'twin sub-coedges must share the exact same split sub-edge');
    assert.equal(bTwin.twin, aSub.id, 'twin link must be symmetric');
  }
  const loopB = res.brep.loops.find((l) => l.id === 'lB');
  const bMidInLoop = loopB.coedges.filter((cid) => cid.startsWith('cB_mid__seam'));
  // Reversed sense on Face B traverses sub-edge 1 ([tSplit, 1]) before sub-edge 0 ([0, tSplit])
  assert.equal(bMidInLoop.length, 2);
  assert.equal(coById.get(bMidInLoop[0]).edge, aMidSubs[1].edge);
  assert.equal(coById.get(bMidInLoop[1]).edge, aMidSubs[0].edge);

  assertExactBoehmSplitIdentity(aMidSubs, surf, unwrappedMid, 1e-9);
  assertExactBoehmSplitIdentity(bMidSubs, surf, unwrappedMid, 1e-9);
  assertAllPcurvesInDomainAndSynced(res.brep, surf);
});

test('#3780 [3]: Dual U+V torus seam crossing splits into all 3 synchronized branches with strictCheck: true', () => {
  const torus = makeFull360TorusSurface(20, 5);
  const info = inspectSurfacePeriodicity(torus);
  assert.equal(info.periodicU, true);
  assert.equal(info.periodicV, true);

  // Parallelogram patch in unwrapped torus UV:
  // (0.96, 0.85) -> (1.06, 1.05) [crosses U=1 at t=0.40 and V=1 at t=0.75 -> 3 branches!]
  // -> (1.06, 1.15) -> (0.96, 0.95) [crosses V=1 at t=0.75? No: (1.06, 1.15)->(0.96, 0.95) crosses U=1 at t=0.60, V=1 at t=0.75!]
  // -> (0.96, 0.85)
  const uw0 = lineCurve('uw0', [0.96, 0.85, 0], [1.06, 1.05, 0]);
  const uw1 = lineCurve('uw1', [0.06, 0.05, 0], [0.06, 0.15, 0]);
  const uw2 = lineCurve('uw2', [1.06, 1.15, 0], [0.96, 0.95, 0]);
  const uw3 = lineCurve('uw3', [0.96, 0.95, 0], [0.96, 0.85, 0]);

  const p0 = evaluateSurface(torus, 0.96, 0.85);
  const p1 = evaluateSurface(torus, 0.06, 0.05);
  const p2 = evaluateSurface(torus, 0.06, 0.15);
  const p3 = evaluateSurface(torus, 0.96, 0.95);

  const brep = {
    format: 'barocss-brep',
    version: 0,
    lengthUnit: 'mm',
    source: { family: 'test', id: 'torus_dual_uv' },
    bodies: [{ id: 'b0', kind: 'sheet', shells: ['s0'] }],
    shells: [{ id: 's0', body: 'b0', faces: ['f0'], closed: false }],
    faces: [{
      id: 'f0',
      shell: 's0',
      surface: torus,
      sense: 'forward',
      loops: ['l0'],
      analytic: { kind: 'torus', center: [0, 0, 0], axis: [0, 0, 1], majorRadius: 20, minorRadius: 5, outward: 1 },
    }],
    loops: [{ id: 'l0', face: 'f0', kind: 'outer', coedges: ['c0', 'c1', 'c2', 'c3'] }],
    coedges: [
      // c0 jumps across BOTH U and V seams: [0.96, 0.85] -> [0.06, 0.05]
      { id: 'c0', edge: 'e0', sense: 'forward', loop: 'l0', next: 'c1', prev: 'c3', twin: null, pcurve: lineCurve('pc0', [0.96, 0.85, 0], [0.06, 0.05, 0]) },
      { id: 'c1', edge: 'e1', sense: 'forward', loop: 'l0', next: 'c2', prev: 'c0', twin: null, pcurve: uw1 },
      // c2 jumps back across BOTH U and V seams: [0.06, 0.15] -> [0.96, 0.95]
      { id: 'c2', edge: 'e2', sense: 'forward', loop: 'l0', next: 'c3', prev: 'c1', twin: null, pcurve: lineCurve('pc2', [0.06, 0.15, 0], [0.96, 0.95, 0]) },
      { id: 'c3', edge: 'e3', sense: 'forward', loop: 'l0', next: 'c0', prev: 'c2', twin: null, pcurve: uw3 },
    ],
    edges: [
      { id: 'e0', curve: fit3DCurveFromUnwrappedPcurve('e0_c', torus, uw0, 29), vertices: ['v0', 'v1'], tolerance: 2e-3 },
      { id: 'e1', curve: fit3DCurveFromUnwrappedPcurve('e1_c', torus, uw1, 15), vertices: ['v1', 'v2'], tolerance: 2e-3 },
      { id: 'e2', curve: fit3DCurveFromUnwrappedPcurve('e2_c', torus, uw2, 29), vertices: ['v2', 'v3'], tolerance: 2e-3 },
      { id: 'e3', curve: fit3DCurveFromUnwrappedPcurve('e3_c', torus, uw3, 15), vertices: ['v3', 'v0'], tolerance: 2e-3 },
    ],
    vertices: [
      { id: 'v0', point: p0, tolerance: 2e-3 },
      { id: 'v1', point: p1, tolerance: 2e-3 },
      { id: 'v2', point: p2, tolerance: 2e-3 },
      { id: 'v3', point: p3, tolerance: 2e-3 },
    ],
  };

  assert.equal(checkBrep(brep, { strict: true }).valid, false);

  const res = normalizeBrepPeriodicSeams(brep, { strictCheck: true });
  assert.equal(res.strictCheck.valid, true, `torus dual-UV strictCheck failed: ${JSON.stringify(res.strictCheck.issues)}`);

  const c0Subs = res.brep.coedges.filter((c) => c.id.startsWith('c0__seam'));
  assert.equal(c0Subs.length, 3, 'dual U+V crossing must split c0 into 3 branches');
  const [, t0End] = curveDomain(c0Subs[0].pcurve);
  const [t1Start, t1End] = curveDomain(c0Subs[1].pcurve);
  const [t2Start] = curveDomain(c0Subs[2].pcurve);
  assert.ok(Math.abs(t0End - 0.40) < 1e-6, `first U-seam crossing at t=0.40, got ${t0End}`);
  assert.equal(t1Start, t0End);
  assert.ok(Math.abs(t1End - 0.75) < 1e-6, `second V-seam crossing at t=0.75, got ${t1End}`);
  assert.equal(t2Start, t1End);

  // Verify total unwrapped dU = 0.10 and dV = 0.20 across all 3 preserved branches of c0
  let sumDu = 0;
  let sumDv = 0;
  for (const sub of c0Subs) {
    const pts = sub.pcurve.controlPoints;
    sumDu += pts[pts.length - 1][0] - pts[0][0];
    sumDv += pts[pts.length - 1][1] - pts[0][1];
  }
  assert.ok(Math.abs(sumDu - 0.10) < 1e-9, `expected preserved dU=0.10, got ${sumDu}`);
  assert.ok(Math.abs(sumDv - 0.20) < 1e-9, `expected preserved dV=0.20, got ${sumDv}`);

  assertExactBoehmSplitIdentity(c0Subs, torus, uw0, 1e-9);
  assertAllPcurvesInDomainAndSynced(res.brep, torus);
});

test('#3780 [4]: Double-crossing degree-3 curve dipping across U=1 and back preserves all 3 branches & degree 3', () => {
  const surf = makeFull360CylinderSurface(12, 24);
  // Cubic curve starting at (0.92, 0.80), bulging out past u=1.08 in the middle, and returning to (0.92, 0.20) -> 2 U=1 crossings -> 3 branches!
  const uwArch = {
    kind: 'curve',
    id: 'pc_double_cross',
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [[0.92, 0.80, 0], [1.14, 0.60, 0], [1.14, 0.40, 0], [0.92, 0.20, 0]],
    weights: [1, 1.15, 1.15, 1],
  };
  const uwBack = lineCurve('pc_back', [0.92, 0.20, 0], [0.92, 0.80, 0]);
  const pStart = evaluateSurface(surf, 0.92, 0.80);
  const pEnd = evaluateSurface(surf, 0.92, 0.20);

  const brep = {
    format: 'barocss-brep',
    version: 0,
    lengthUnit: 'mm',
    source: { family: 'test', id: 'cyl_double_cross' },
    bodies: [{ id: 'b0', kind: 'sheet', shells: ['s0'] }],
    shells: [{ id: 's0', body: 'b0', faces: ['f0'], closed: false }],
    faces: [{
      id: 'f0',
      shell: 's0',
      surface: surf,
      sense: 'forward',
      loops: ['l0'],
      analytic: { kind: 'cylinder', origin: [0, 0, 0], axis: [0, 0, 1], radius: 12, outward: 1 },
    }],
    loops: [{ id: 'l0', face: 'f0', kind: 'outer', coedges: ['c_arch', 'c_back'] }],
    coedges: [
      { id: 'c_arch', edge: 'e_arch', sense: 'forward', loop: 'l0', next: 'c_back', prev: 'c_back', twin: null, pcurve: uwArch },
      { id: 'c_back', edge: 'e_back', sense: 'forward', loop: 'l0', next: 'c_arch', prev: 'c_arch', twin: null, pcurve: uwBack },
    ],
    edges: [
      { id: 'e_arch', curve: fit3DCurveFromUnwrappedPcurve('e_arch_c', surf, uwArch, 55), vertices: ['v0', 'v1'], tolerance: 1e-3 },
      { id: 'e_back', curve: lineCurve('e_back_c', pEnd, pStart), vertices: ['v1', 'v0'], tolerance: 1e-3 },
    ],
    vertices: [
      { id: 'v0', point: pStart, tolerance: 1e-3 },
      { id: 'v1', point: pEnd, tolerance: 1e-3 },
    ],
  };

  const res = normalizeBrepPeriodicSeams(brep, { strictCheck: true });
  assert.equal(res.strictCheck.valid, true, `double-crossing strictCheck failed: ${JSON.stringify(res.strictCheck.issues)}`);

  const archSubs = res.brep.coedges.filter((c) => c.id.startsWith('c_arch__seam'));
  assert.equal(archSubs.length, 3, 'double crossing must yield 3 branches');
  for (const sub of archSubs) {
    assert.equal(sub.pcurve.degree, 3);
    assert.ok(sub.pcurve.weights.some((w) => Math.abs(w - 1) > 1e-3), 'rational weights preserved');
  }
  // Middle branch lies in [0.0, ~0.08] tile, outer branches lie in [0.92, 1.0] tile!
  const midU = evaluateCurve(archSubs[1].pcurve, 0.5 * (curveDomain(archSubs[1].pcurve)[0] + curveDomain(archSubs[1].pcurve)[1]))[0];
  assert.ok(midU > 0.01 && midU < 0.2, `middle branch must shift into [0, 1] near 0+, got u=${midU}`);
  assertExactBoehmSplitIdentity(archSubs, surf, uwArch, 1e-9);
  assertAllPcurvesInDomainAndSynced(res.brep, surf);

  // Strict idempotency
  const res2 = normalizeBrepPeriodicSeams(res.brep, { strictCheck: true });
  assert.equal(res2.seamCrossingCount, 0);
  assert.equal(res2.normalizedPcurveCount, 0);
  assert.equal(res2.brep, res.brep);
});
