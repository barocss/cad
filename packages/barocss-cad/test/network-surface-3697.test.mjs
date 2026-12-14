import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBrep,
  evaluateCurve,
  evaluateSurface,
  networkSurfaceSheet,
  NetworkSurfaceError,
} from '../dist/index.js';

function makeLineCurve(id, p0, p1) {
  return {
    kind: 'curve',
    id,
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [p0, p1],
    weights: [1, 1],
  };
}

function makeQuadCurve(id, p0, p1, p2, weights = [1, 1, 1]) {
  return {
    kind: 'curve',
    id,
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [p0, p1, p2],
    weights,
  };
}

function makePolylineCurve(id, pts, interiorKnots) {
  const n = pts.length;
  const knots = [0, 0];
  if (interiorKnots) {
    for (const k of interiorKnots) knots.push(k);
  } else {
    for (let i = 1; i < n - 1; i++) knots.push(i / (n - 1));
  }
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

function dist3(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function makeAcuteParallelogramPoint(u, v, spanU, spanV, angleDeg, domeZ = 0) {
  const rad = (angleDeg * Math.PI) / 180;
  const x = u * spanU + v * spanV * Math.cos(rad);
  const y = v * spanV * Math.sin(rad);
  const z = domeZ * (4 * u * (1 - u)) * (4 * v * (1 - v));
  return [x, y, z];
}

test('#3697 closestApproach converges on long-span (500-1000 mm) acute-angle (15-25 deg) intersecting curve networks', () => {
  for (const [spanU, spanV, angleDeg, domeZ] of [
    [1000, 900, 20, 0],
    [800, 750, 15, 40],
    [600, 500, 25, 25],
  ]) {
    // Non-uniform interior station (off the 1/24 coarse grid!) so refinement must travel along the acute valley.
    const uStations = [0, 0.37123, 0.71389, 1];
    const vStations = [0, 0.28941, 0.64173, 1];

    const uCurves = vStations.map((v, i) => {
      const p0 = makeAcuteParallelogramPoint(0, v, spanU, spanV, angleDeg, domeZ);
      const pm = makeAcuteParallelogramPoint(0.5, v, spanU, spanV, angleDeg, domeZ);
      const p1 = makeAcuteParallelogramPoint(1, v, spanU, spanV, angleDeg, domeZ);
      // Quadratic Bezier passing through pm at t=0.5 has control point 2*pm - 0.5*(p0+p1).
      const ctrl = [
        2 * pm[0] - 0.5 * (p0[0] + p1[0]),
        2 * pm[1] - 0.5 * (p0[1] + p1[1]),
        2 * pm[2] - 0.5 * (p0[2] + p1[2]),
      ];
      return makeQuadCurve(`u_${angleDeg}_${i}`, p0, ctrl, p1);
    });

    const vCurves = uStations.map((u, j) => {
      const p0 = makeAcuteParallelogramPoint(u, 0, spanU, spanV, angleDeg, domeZ);
      const pm = makeAcuteParallelogramPoint(u, 0.5, spanU, spanV, angleDeg, domeZ);
      const p1 = makeAcuteParallelogramPoint(u, 1, spanU, spanV, angleDeg, domeZ);
      const ctrl = [
        2 * pm[0] - 0.5 * (p0[0] + p1[0]),
        2 * pm[1] - 0.5 * (p0[1] + p1[1]),
        2 * pm[2] - 0.5 * (p0[2] + p1[2]),
      ];
      return makeQuadCurve(`v_${angleDeg}_${j}`, p0, ctrl, p1);
    });

    // Tight intersection tolerance (0.01 mm on 1000 mm acute curves) — old 24-iter cap failed with multi-mm false gaps!
    const res = networkSurfaceSheet({
      id: `acute_${angleDeg}`,
      uCurves,
      vCurves,
      intersectionTolerance: 0.01,
      mode: 'smooth',
    });

    assert.equal(checkBrep(res.brep, { strict: true }).valid, true, `strict B-rep failed for ${angleDeg} deg`);
    assert.ok(
      res.report.maxIntersectionGap < 1e-5,
      `expected sub-0.01um intersection gap at ${angleDeg} deg, got ${res.report.maxIntersectionGap}`,
    );
    assert.ok(
      res.report.maxCurveError < 1e-2,
      `expected accurate curve fit at ${angleDeg} deg, got ${res.report.maxCurveError}`,
    );

    // Check exact interior crossing point at (uStations[1], vStations[2])
    const expected = makeAcuteParallelogramPoint(uStations[1], vStations[2], spanU, spanV, angleDeg, domeZ);
    const actual = evaluateSurface(res.surface, uStations[1], vStations[2]);
    assert.ok(
      dist3(actual, expected) < 1e-2,
      `crossing mismatch at ${angleDeg} deg: actual=${actual}, expected=${expected}`,
    );
  }
});

test('#3697 buildSampleGrid locks exact intersection stations even when (0, 1e-4] after or before uniform grid samples', () => {
  // With uSamples=13, vSamples=13, uniform grid has k=6 -> 0.50000.
  // Place internal V-rib at u = 0.50005 (+5e-5 after uniform 0.50000) and U-rib at v = 0.50004 (+4e-5),
  // with a sharp ridge peak on the interior rib so dropping the exact station causes huge interpolation error!
  for (const [uMid, vMid, mode] of [
    [0.50005, 0.50004, 'ruled'],
    [0.50005, 0.50004, 'smooth'],
    [0.49995, 0.49996, 'ruled'],
    [0.49995, 0.49996, 'smooth'],
  ]) {
    const W = 200;
    const D = 160;
    const ridgeHeight = 35;

    const zAt = (u, v) => {
      // Sharp piecewise tent peaking right at (uMid, vMid)
      const fu = u <= uMid ? u / uMid : (1 - u) / (1 - uMid);
      const fv = v <= vMid ? v / vMid : (1 - v) / (1 - vMid);
      return ridgeHeight * fu * fv;
    };

    // Build exact intersecting polylines/curves whose internal knot sits at EXACTLY uMid / vMid
    // so uBar[1] === uMid (e.g. 0.50005, +5e-5 after uniform 0.50000) and vBar[1] === vMid (0.50004).
    const uCurves = [0, vMid, 1].map((v, i) =>
      makePolylineCurve(
        `u_ridge_${i}`,
        [
          [0, v * D, zAt(0, v)],
          [uMid * W, v * D, zAt(uMid, v)],
          [W, v * D, zAt(1, v)],
        ],
        [uMid],
      ),
    );
    const vCurves = [0, uMid, 1].map((u, j) =>
      makePolylineCurve(
        `v_ridge_${j}`,
        [
          [u * W, 0, zAt(u, 0)],
          [u * W, vMid * D, zAt(u, vMid)],
          [u * W, D, zAt(u, 1)],
        ],
        [vMid],
      ),
    );

    const res = networkSurfaceSheet({
      id: `station_lock_${mode}_${String(uMid).replace('.', '_')}`,
      uCurves,
      vCurves,
      uSamples: 13,
      vSamples: 13,
      mode,
      intersectionTolerance: 1e-4,
    });

    assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
    assert.ok(res.report.maxIntersectionGap < 1e-6, `gap=${res.report.maxIntersectionGap}`);

    // In ruled mode (degree 1), knotsU === [0, ...uParams, 1] and knotsV === [0, ...vParams, 1],
    // directly proving exact stations uMid/vMid were locked and the colliding 0.5 uniform sample was dropped!
    if (mode === 'ruled') {
      assert.ok(
        res.surface.knotsU.some(k => Math.abs(k - uMid) < 1e-9),
        `expected exact station uMid=${uMid} locked in knotsU=${JSON.stringify(res.surface.knotsU)}`,
      );
      assert.ok(
        res.surface.knotsV.some(k => Math.abs(k - vMid) < 1e-9),
        `expected exact station vMid=${vMid} locked in knotsV=${JSON.stringify(res.surface.knotsV)}`,
      );
      assert.equal(
        res.surface.knotsU.some(k => Math.abs(k - 0.5) < 1e-9),
        false,
        `uniform sample 0.5 within 1e-4 of uMid=${uMid} must be skipped`,
      );
    }

    // The surface MUST hit the exact ridge apex at (uMid, vMid) — dropping uMid=0.50005 in ruled mode
    // previously clipped the ridge peak by ~0.5+ mm!
    const apex = evaluateSurface(res.surface, uMid, vMid);
    assert.ok(
      Math.abs(apex[0] - uMid * W) < 1e-3
      && Math.abs(apex[1] - vMid * D) < 1e-3
      && Math.abs(apex[2] - ridgeHeight) < 1e-3,
      `mode=${mode} uMid=${uMid} vMid=${vMid}: apex=${apex} vs expected=[${uMid * W}, ${vMid * D}, ${ridgeHeight}]`,
    );

    // Also verify surface follows the interior V-rib at u=uMid across sample v values
    for (const vTest of [0, 0.25, vMid, 0.75, 1]) {
      const pSurf = evaluateSurface(res.surface, uMid, vTest);
      assert.ok(
        Math.abs(pSurf[0] - uMid * W) < 1e-2 && Math.abs(pSurf[2] - zAt(uMid, vTest)) < 5e-2,
        `mode=${mode} uMid=${uMid} vTest=${vTest}: surf=${pSurf} vs zExpected=${zAt(uMid, vTest)}`,
      );
    }
  }
});

test('#3697 handles rational circular arcs, tilted 3D acute frames, C0 kinks, and still rejects true gaps', () => {
  // 1. Rational quadratic NURBS (circular arc ribs) intersecting on a tilted 3D frame
  const wMid = Math.SQRT1_2;
  const R = 300;
  // Two U-arcs in XZ tilted planes, two V-lines connecting them at 20 deg skew
  const rot = ([x, y, z]) => {
    // 30 deg rotation around X then 25 deg around Z + translation [120, -45, 30]
    const cx = Math.cos(0.5); const sx = Math.sin(0.5);
    const y1 = cx * y - sx * z;
    const z1 = sx * y + cx * z;
    const cz = Math.cos(0.4); const sz = Math.sin(0.4);
    return [cz * x - sz * y1 + 120, sz * x + cz * y1 - 45, z1 + 30];
  };
  const arcU0 = makeQuadCurve('arc_u0', rot([R, 0, 0]), rot([R, 0, R]), rot([0, 0, R]), [1, wMid, 1]);
  const arcU1 = makeQuadCurve('arc_u1', rot([R + 250, 120, 0]), rot([R + 250, 120, R]), rot([250, 120, R]), [1, wMid, 1]);
  const v0 = makeLineCurve('v_arc_0', evaluateCurve(arcU0, 0), evaluateCurve(arcU1, 0));
  const v1 = makeLineCurve('v_arc_1', evaluateCurve(arcU0, 0.5), evaluateCurve(arcU1, 0.5));
  const v2 = makeLineCurve('v_arc_2', evaluateCurve(arcU0, 1), evaluateCurve(arcU1, 1));

  // Reverse one U and shuffle V to exercise auto-order + auto-orient with rational curves
  const revArcU1 = { ...arcU1, controlPoints: [...arcU1.controlPoints].reverse(), weights: [...arcU1.weights].reverse() };
  const rationalRes = networkSurfaceSheet({
    id: 'rational_tilted',
    uCurves: [revArcU1, arcU0],
    vCurves: [v2, v0, v1],
    intersectionTolerance: 1e-4,
  });
  assert.equal(checkBrep(rationalRes.brep, { strict: true }).valid, true);
  assert.ok(rationalRes.report.maxIntersectionGap < 1e-6, `rational gap=${rationalRes.report.maxIntersectionGap}`);

  // 2. True small gap (0.05 mm > intersectionTolerance 0.01 mm) must still be refused accurately
  const uGap0 = makeLineCurve('ug0', [0, 0, 0], [1000, 0, 0]);
  const uGap1 = makeLineCurve('ug1', [200, 100, 0], [1200, 100, 0]);
  const vGap0 = makeLineCurve('vg0', [0, 0, 0.05], [200, 100, 0.05]);
  const vGap1 = makeLineCurve('vg1', [1000, 0, 0.05], [1200, 100, 0.05]);
  assert.throws(
    () => networkSurfaceSheet({
      uCurves: [uGap0, uGap1],
      vCurves: [vGap0, vGap1],
      intersectionTolerance: 0.01,
    }),
    err => err instanceof NetworkSurfaceError && err.refusal === 'GEOMETRY' && /0\.050 mm/.test(err.message),
  );
});
