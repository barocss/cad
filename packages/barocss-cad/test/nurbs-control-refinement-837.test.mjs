import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeCurveContinuity,
  curveDomain,
  editSourceCurveControlPolygon,
  editSourceSurfaceControlNetWide,
  elevateSourceCurveDegree,
  elevateSourceSurfaceAxisDegree,
  insertSourceCurveKnot,
  insertSourceSurfaceKnot,
  reduceSourceCurveDegree,
  reduceSourceSurfaceAxisDegree,
  removeSourceCurveKnot,
  removeSourceSurfaceKnot,
  SourceCurveControlPolygonError,
  SourceCurveDegreeElevationError,
  SourceCurveDegreeReductionError,
  SourceCurveKnotRemovalError,
  SourceSurfaceControlNetWideError,
  SourceSurfaceDegreeElevationError,
  SourceSurfaceDegreeReductionError,
  SourceSurfaceKnotRemovalError,
  surfaceDomain,
  validateSourceCurveControlPolygonEdit,
  validateSourceCurveDegreeElevation,
  validateSourceCurveDegreeReduction,
  validateSourceCurveKnotInsertion,
  validateSourceCurveKnotRemoval,
  validateSourceSurfaceAxisDegreeElevation,
  validateSourceSurfaceAxisDegreeReduction,
  validateSourceSurfaceControlNetWideEdit,
  validateSourceSurfaceKnotInsertion,
  validateSourceSurfaceKnotRemoval,
} from '../dist/index.js';

/** Independent rational de Boor oracle written purely from Cox-de Boor in R^4. */
function findSpanOracle(degree, knots, poleCount, u) {
  const domMin = knots[degree];
  const domMax = knots[poleCount];
  if (u <= domMin) {
    let k = degree;
    while (k + 1 < poleCount && knots[k + 1] === domMin) k++;
    return k;
  }
  if (u >= domMax) return poleCount - 1;
  let lo = degree;
  let hi = poleCount;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (knots[mid] <= u) lo = mid;
    else hi = mid;
  }
  return lo;
}

function basisOracle(degree, knots, span, u) {
  const n = new Array(degree + 1).fill(0);
  const left = new Array(degree + 1).fill(0);
  const right = new Array(degree + 1).fill(0);
  n[0] = 1;
  for (let j = 1; j <= degree; j++) {
    left[j] = u - knots[span + 1 - j];
    right[j] = knots[span + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const denom = right[r + 1] + left[j - r];
      const temp = denom === 0 ? 0 : n[r] / denom;
      n[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    n[j] = saved;
  }
  return n;
}

function exactDeBoorCurve(curve, u) {
  const p = curve.degree;
  const span = findSpanOracle(p, curve.knots, curve.controlPoints.length, u);
  const N = basisOracle(p, curve.knots, span, u);
  let wx = 0;
  let wy = 0;
  let wz = 0;
  let w = 0;
  for (let i = 0; i <= p; i++) {
    const idx = span - p + i;
    const wi = curve.weights[idx];
    const b = N[i] * wi;
    wx += b * curve.controlPoints[idx][0];
    wy += b * curve.controlPoints[idx][1];
    wz += b * curve.controlPoints[idx][2];
    w += b;
  }
  return [wx / w, wy / w, wz / w];
}

function exactDeBoorSurface(surface, u, v) {
  const pU = surface.degreeU;
  const pV = surface.degreeV;
  const su = findSpanOracle(pU, surface.knotsU, surface.controlPoints.length, u);
  const sv = findSpanOracle(pV, surface.knotsV, surface.controlPoints[0].length, v);
  const Nu = basisOracle(pU, surface.knotsU, su, u);
  const Nv = basisOracle(pV, surface.knotsV, sv, v);
  let wx = 0;
  let wy = 0;
  let wz = 0;
  let w = 0;
  for (let i = 0; i <= pU; i++) {
    for (let j = 0; j <= pV; j++) {
      const ui = su - pU + i;
      const vj = sv - pV + j;
      const bij = Nu[i] * Nv[j] * surface.weights[ui][vj];
      wx += bij * surface.controlPoints[ui][vj][0];
      wy += bij * surface.controlPoints[ui][vj][1];
      wz += bij * surface.controlPoints[ui][vj][2];
      w += bij;
    }
  }
  return [wx / w, wy / w, wz / w];
}

function dist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function maxCurveDeviation(curveA, curveB, samples = 81) {
  const [a0, a1] = curveDomain(curveA);
  let maxErr = 0;
  for (let i = 0; i < samples; i++) {
    const t = a0 + ((a1 - a0) * i) / (samples - 1);
    maxErr = Math.max(maxErr, dist(exactDeBoorCurve(curveA, t), exactDeBoorCurve(curveB, t)));
  }
  return maxErr;
}

function maxSurfaceDeviation(surfA, surfB, grid = 15) {
  const dom = surfaceDomain(surfA);
  let maxErr = 0;
  for (let iu = 0; iu < grid; iu++) {
    const u = dom.u[0] + ((dom.u[1] - dom.u[0]) * iu) / (grid - 1);
    for (let iv = 0; iv < grid; iv++) {
      const v = dom.v[0] + ((dom.v[1] - dom.v[0]) * iv) / (grid - 1);
      maxErr = Math.max(maxErr, dist(exactDeBoorSurface(surfA, u, v), exactDeBoorSurface(surfB, u, v)));
    }
  }
  return maxErr;
}

test('SURF-01 complete-source curve control-polygon & weight edits preserve siblings, domain, IDs, and reject invalid bounds', () => {
  const src = `@model bracket {
  version: 0;
  length-unit: mm;
  /* leading comment */
  @curve #sibling_rail { type: nurbs; degree: 1; knots: [2, 2, 7, 7]; control-points: [[0, 0, 0], [50, 0, 0]]; weights: [1, 1]; }
  @curve #arch_beam { type: nurbs; degree: 2; knots: [0, 0, 0, 1, 1, 1]; control-points: [[10, 0, 0], [10, 10, 0], [0, 10, 0]]; weights: [1, 0.7071067811865476, 1]; }
  @surface #sibling_skin { type: nurbs; degree-u: 1; degree-v: 1; knots-u: [0, 0, 1, 1]; knots-v: [0, 0, 1, 1]; control-points: [[[0, 0, 0], [0, 5, 0]], [[5, 0, 0], [5, 5, 0]]]; weights: [[1, 1], [1, 1]]; }
}`;
  const res = editSourceCurveControlPolygon({
    source: src,
    sourceVersion: 0,
    curveId: 'arch_beam',
    edits: {
      poleEdits: [
        { index: 1, zMM: 4.5, weight: 2.5 },
        { index: 2, yMM: 12, weight: 1e-6 },
      ],
    },
  });
  validateSourceCurveControlPolygonEdit(res);
  assert.equal(res.model.name, 'bracket');
  assert.equal(res.model.lengthUnit, 'mm');
  assert.deepEqual(res.model.objects.map(o => o.id), ['sibling_rail', 'arch_beam', 'sibling_skin']);
  assert.deepEqual(res.model.objects[0], res.originalModel.objects[0]);
  assert.deepEqual(res.model.objects[2], res.originalModel.objects[2]);
  assert.deepEqual(res.curve.controlPoints[1], [10, 10, 4.5]);
  assert.equal(res.curve.weights[1], 2.5);
  assert.deepEqual(res.curve.controlPoints[2], [0, 12, 0]);
  assert.equal(res.curve.weights[2], 1e-6);
  assert.ok(res.source.includes('/* leading comment */'));
  assert.deepEqual(curveDomain(res.curve), [0, 1]);

  // High boundary weight 1e6 succeeds; below 1e-6 or above 1e6 or bad index refuses typed error.
  const maxW = editSourceCurveControlPolygon({
    source: src,
    sourceVersion: 0,
    curveId: 'arch_beam',
    edits: { poleEdits: [{ index: 1, weight: 1e6 }] },
  });
  assert.equal(maxW.curve.weights[1], 1e6);

  assert.throws(
    () => editSourceCurveControlPolygon({ source: src, sourceVersion: 0, curveId: 'arch_beam', edits: { poleEdits: [{ index: 1, weight: 9e-7 }] } }),
    err => err instanceof SourceCurveControlPolygonError,
  );
  assert.throws(
    () => editSourceCurveControlPolygon({ source: src, sourceVersion: 0, curveId: 'arch_beam', edits: { poleEdits: [{ index: 1, weight: 1e6 + 1 }] } }),
    err => err instanceof SourceCurveControlPolygonError,
  );
  assert.throws(
    () => editSourceCurveControlPolygon({ source: src, sourceVersion: 0, curveId: 'missing', edits: { poleEdits: [{ index: 0, xMM: 1 }] } }),
    err => err instanceof SourceCurveControlPolygonError,
  );
});

test('SURF-01/SURF-05 complete-source surface control-net wide edits support U-row, V-col, single pole, weights & negative bounds', () => {
  const src = `@model skin_cell {
  version: 0;
  length-unit: mm;
  @curve #guide_ref { type: nurbs; degree: 1; knots: [0, 0, 1, 1]; control-points: [[0, 0, 0], [30, 0, 0]]; weights: [1, 1]; }
  @surface #patch_a {
    type: nurbs;
    degree-u: 2;
    degree-v: 2;
    knots-u: [1, 1, 1, 4, 4, 4];
    knots-v: [2, 2, 2, 6, 6, 6];
    control-points: [
      [[0, 0, 0], [0, 10, 0], [0, 20, 0]],
      [[10, 0, 0], [10, 10, 2], [10, 20, 0]],
      [[20, 0, 0], [20, 10, 0], [20, 20, 0]]
    ];
    weights: [[1, 1, 1], [1, 1, 1], [1, 1, 1]];
  }
}`;
  // Edit middle U row (uIndex = 1, all v = 0,1,2) in one atomic call.
  const rowEdited = editSourceSurfaceControlNetWide({
    source: src,
    sourceVersion: 0,
    surfaceId: 'patch_a',
    edits: {
      poleEdits: [
        { uIndex: 1, vIndex: 0, zMM: 5, weight: 2 },
        { uIndex: 1, vIndex: 1, zMM: 8, weight: 3 },
        { uIndex: 1, vIndex: 2, zMM: 5, weight: 2 },
      ],
    },
  });
  validateSourceSurfaceControlNetWideEdit(rowEdited);
  const origPatch = rowEdited.originalModel.objects[1];
  assert.deepEqual(rowEdited.model.objects[0], rowEdited.originalModel.objects[0]);
  assert.deepEqual(surfaceDomain(rowEdited.surface), { u: [1, 4], v: [2, 6] });
  assert.deepEqual(rowEdited.surface.controlPoints[0], origPatch.controlPoints[0]);
  assert.deepEqual(rowEdited.surface.controlPoints[2], origPatch.controlPoints[2]);
  assert.deepEqual(rowEdited.surface.weights[1], [2, 3, 2]);
  // Check exact midpoint at rational weight (u=2.5 -> t=0.5 Bernstein [0.25, 0.5, 0.25]; v=4 -> [0.25, 0.5, 0.25]):
  // numerator z = 0.5*(0.25*2*5 + 0.5*3*8 + 0.25*2*5) = 0.5*(2.5 + 12 + 2.5) = 8.5
  // denom = 0.25*1 + 0.5*(0.25*2 + 0.5*3 + 0.25*2) + 0.25*1 = 0.5 + 0.5*(2.5) = 1.75 => z = 8.5 / 1.75
  const midPt = exactDeBoorSurface(rowEdited.surface, 2.5, 4);
  assert.ok(dist(midPt, [10, 10, 8.5 / 1.75]) < 1e-12, `Expected rational midpoint ${8.5 / 1.75}, got ${midPt[2]}`);

  assert.throws(
    () => editSourceSurfaceControlNetWide({ source: src, sourceVersion: 0, surfaceId: 'patch_a', edits: { poleEdits: [{ uIndex: 3, vIndex: 0, zMM: 1 }] } }),
    err => err instanceof SourceSurfaceControlNetWideError,
  );
  assert.throws(
    () => editSourceSurfaceControlNetWide({ source: src, sourceVersion: 0, surfaceId: 'patch_a', edits: { poleEdits: [{ uIndex: 1, vIndex: 1, weight: 0 }] } }),
    err => err instanceof SourceSurfaceControlNetWideError,
  );
});

test('SURF-02 knot insertion + knot removal round-trip on degrees 1..5 rational curves and surfaces + shape bounds', () => {
  const src = `@model refine_unit {
  version: 0;
  length-unit: mm;
  @curve #stay { type: nurbs; degree: 1; knots: [0, 0, 1, 1]; control-points: [[-5, 0, 0], [-5, 10, 0]]; weights: [1, 1]; }
  @curve #arc3 { type: nurbs; degree: 2; knots: [10, 10, 10, 20, 20, 20]; control-points: [[20, 0, 0], [20, 20, 0], [0, 20, 0]]; weights: [1, 0.7071067811865476, 1]; }
  @curve #deg5 { type: nurbs; degree: 5; knots: [0, 0, 0, 0, 0, 0, 4, 4, 4, 4, 4, 4]; control-points: [[0, 0, 0], [2, 6, 1], [5, -4, 2], [8, 9, -1], [11, 2, 3], [14, 0, 0]]; weights: [1, 1.4, 0.8, 2.2, 0.9, 1]; }
  @surface #surf {
    type: nurbs;
    degree-u: 3;
    degree-v: 2;
    knots-u: [0, 0, 0, 0, 1, 1, 1, 1];
    knots-v: [2, 2, 2, 6, 6, 6];
    control-points: [
      [[0, 0, 0], [0, 5, 1], [0, 10, 0]],
      [[5, 0, 2], [5, 5, 4], [5, 10, 2]],
      [[10, 0, -1], [10, 5, 3], [10, 10, 1]],
      [[15, 0, 0], [15, 5, 2], [15, 10, 0]]
    ];
    weights: [[1, 1.5, 1], [1.2, 2, 1.1], [0.9, 1.4, 1], [1, 1.2, 1]];
  }
}`;
  // 1) Rational quarter-circle degree 2 -> elevate -> insert 2 knots -> remove 2 knots within 1e-9.
  const arcIns1 = insertSourceCurveKnot({ source: src, sourceVersion: 0, curveId: 'arc3', knot: 13.5, maximumObservations: 128 });
  validateSourceCurveKnotInsertion(arcIns1);
  const arcIns2 = insertSourceCurveKnot({ source: arcIns1.source, sourceVersion: 0, curveId: 'arc3', knot: 13.5, maximumObservations: 128 });
  assert.equal(arcIns2.curve.controlPoints.length, 5);
  assert.ok(maxCurveDeviation(arcIns1.originalCurve, arcIns2.curve) < 1e-11);
  // Nearest knot selection check (ask 13.6 when interior knot is 13.5).
  const arcRem1 = removeSourceCurveKnot({ source: arcIns2.source, sourceVersion: 0, curveId: 'arc3', knot: 13.6, toleranceMM: 1e-9, maximumObservations: 128 });
  validateSourceCurveKnotRemoval(arcRem1);
  assert.equal(arcRem1.removedKnot, 13.5);
  assert.equal(arcRem1.multiplicityBefore, 2);
  assert.equal(arcRem1.multiplicityAfter, 1);
  assert.ok(arcRem1.report.bound.maxUpperBoundMM <= 1e-9);
  const arcRem2 = removeSourceCurveKnot({ source: arcRem1.source, sourceVersion: 0, curveId: 'arc3', knot: 13.5, toleranceMM: 1e-9, maximumObservations: 128 });
  assert.equal(arcRem2.curve.controlPoints.length, 3);
  assert.deepEqual(curveDomain(arcRem2.curve), [10, 20]);
  assert.deepEqual(arcRem2.model.objects[0], arcRem2.originalModel.objects[0]);
  assert.ok(maxCurveDeviation(arcIns1.originalCurve, arcRem2.curve) < 1e-10);

  // 2) Degree-5 curve insert knot -> remove knot round-trip.
  const deg5Ins = insertSourceCurveKnot({ source: src, sourceVersion: 0, curveId: 'deg5', knot: 1.75, maximumObservations: 128 });
  assert.equal(deg5Ins.curve.controlPoints.length, 7);
  const deg5Rem = removeSourceCurveKnot({ source: deg5Ins.source, sourceVersion: 0, curveId: 'deg5', knot: 1.75, toleranceMM: 1e-9, maximumObservations: 128 });
  assert.equal(deg5Rem.curve.controlPoints.length, 6);
  assert.ok(maxCurveDeviation(deg5Ins.originalCurve, deg5Rem.curve) < 1e-10);

  // 3) Surface U and V knot insertion -> removal round-trip.
  const sInsU = insertSourceSurfaceKnot({ source: src, sourceVersion: 0, surfaceId: 'surf', axis: 'u', knot: 0.375, maximumObservations: 1024 });
  validateSourceSurfaceKnotInsertion(sInsU);
  const sInsUV = insertSourceSurfaceKnot({ source: sInsU.source, sourceVersion: 0, surfaceId: 'surf', axis: 'v', knot: 4.5, maximumObservations: 1024 });
  assert.equal(sInsUV.surface.controlPoints.length, 5);
  assert.equal(sInsUV.surface.controlPoints[0].length, 4);
  assert.ok(maxSurfaceDeviation(sInsU.originalSurface, sInsUV.surface) < 1e-11);

  const sRemV = removeSourceSurfaceKnot({ source: sInsUV.source, sourceVersion: 0, surfaceId: 'surf', axis: 'v', knot: 4.5, toleranceMM: 1e-9, maximumObservations: 1024 });
  validateSourceSurfaceKnotRemoval(sRemV);
  const sRemU = removeSourceSurfaceKnot({ source: sRemV.source, sourceVersion: 0, surfaceId: 'surf', axis: 'u', knot: 0.375, toleranceMM: 1e-9, maximumObservations: 1024 });
  assert.equal(sRemU.surface.controlPoints.length, 4);
  assert.equal(sRemU.surface.controlPoints[0].length, 3);
  assert.ok(maxSurfaceDeviation(sInsU.originalSurface, sRemU.surface) < 1e-10);
  assert.ok(sRemU.report.bound.maxUpperBoundMM <= 1e-9);

  // 4) Approximate removal & strict negative refusals.
  const cornerSrc = `@model corner { version: 0; length-unit: mm;
  @curve #c { type: nurbs; degree: 1; knots: [0, 0, 0.5, 1, 1]; control-points: [[0, 0, 0], [5, 0.25, 0], [10, 0, 0]]; weights: [1, 1, 1]; } }`;
  // Removing 0.5 moves midpoint by exact 0.25 mm: fails at 0.24, succeeds at 0.26 with bound === 0.25.
  assert.throws(
    () => removeSourceCurveKnot({ source: cornerSrc, sourceVersion: 0, curveId: 'c', knot: 0.5, toleranceMM: 0.24 }),
    err => err instanceof SourceCurveKnotRemovalError && err.code === 'BOUND',
  );
  const removedCorner = removeSourceCurveKnot({ source: cornerSrc, sourceVersion: 0, curveId: 'c', knot: 0.5, toleranceMM: 0.26 });
  assert.ok(Math.abs(removedCorner.report.bound.maxUpperBoundMM - 0.25) < 1e-12);
  assert.ok(maxCurveDeviation(removedCorner.originalCurve, removedCorner.curve) <= removedCorner.report.bound.maxUpperBoundMM + 1e-12);

  // Refusals: zero interior knots, boundary knot, negative tol, NaN.
  assert.throws(
    () => removeSourceCurveKnot({ source: src, sourceVersion: 0, curveId: 'arc3', knot: 15, toleranceMM: 1 }),
    err => err instanceof SourceCurveKnotRemovalError && err.code === 'REMOVAL',
  );
  assert.throws(
    () => removeSourceCurveKnot({ source: arcIns1.source, sourceVersion: 0, curveId: 'arc3', knot: 10, toleranceMM: 1 }),
    err => err instanceof SourceCurveKnotRemovalError && err.code === 'RANGE',
  );
  assert.throws(
    () => removeSourceCurveKnot({ source: arcIns1.source, sourceVersion: 0, curveId: 'arc3', knot: 13.5, toleranceMM: -0.01 }),
    err => err instanceof SourceCurveKnotRemovalError && err.code === 'TOLERANCE',
  );
  assert.throws(
    () => removeSourceSurfaceKnot({ source: src, sourceVersion: 0, surfaceId: 'surf', axis: 'u', knot: 0.5, toleranceMM: 1 }),
    err => err instanceof SourceSurfaceKnotRemovalError && err.code === 'REMOVAL',
  );
});

test('SURF-02 degree elevation <-> degree reduction 1..5..1 on multi-span C0 rational curves & surfaces + shape bounds', () => {
  // Two-span C0 cubic Hermite-like rational chain + surface + sibling.
  const src = `@model deg_ops {
  version: 0;
  length-unit: mm;
  @curve #sibling_line { type: nurbs; degree: 1; knots: [0, 0, 1, 1]; control-points: [[0, -10, 0], [20, -10, 0]]; weights: [1, 1]; }
  @curve #semi {
    type: nurbs;
    degree: 2;
    knots: [0, 0, 0, 0.5, 0.5, 1, 1, 1];
    control-points: [[10, 0, 0], [10, 10, 0], [0, 10, 0], [-10, 10, 0], [-10, 0, 0]];
    weights: [1, 0.7071067811865476, 1, 0.7071067811865476, 1];
  }
  @curve #smooth3 {
    type: nurbs;
    degree: 3;
    knots: [0, 0, 0, 0, 0.5, 1, 1, 1, 1];
    control-points: [[0, 0, 0], [2, 5, 0], [5, -3, 0], [8, 4, 0], [10, 0, 0]];
    weights: [1, 1, 1, 1, 1];
  }
  @surface #panel {
    type: nurbs;
    degree-u: 1;
    degree-v: 2;
    knots-u: [0, 0, 2, 2];
    knots-v: [0, 0, 0, 1, 1, 1];
    control-points: [
      [[0, 0, 0], [0, 5, 3], [0, 10, 0]],
      [[10, 0, 0], [10, 5, 3], [10, 10, 0]]
    ];
    weights: [[1, 0.8, 1], [1, 0.8, 1]];
  }
}`;
  // Elevate semi 2 -> 3 -> 4 -> 5, then reduce 5 -> 4 -> 3 -> 2 step-by-step and directly!
  const up3 = elevateSourceCurveDegree({ source: src, sourceVersion: 0, curveId: 'semi', targetDegree: 3, maximumObservations: 128 });
  validateSourceCurveDegreeElevation(up3);
  const up4 = elevateSourceCurveDegree({ source: up3.source, sourceVersion: 0, curveId: 'semi', targetDegree: 4, maximumObservations: 128 });
  const up5 = elevateSourceCurveDegree({ source: up4.source, sourceVersion: 0, curveId: 'semi', targetDegree: 5, maximumObservations: 128 });
  assert.equal(up5.curve.degree, 5);
  assert.ok(maxCurveDeviation(up3.originalCurve, up5.curve) < 1e-11);

  const dn4 = reduceSourceCurveDegree({ source: up5.source, sourceVersion: 0, curveId: 'semi', toleranceMM: 1e-9, maximumObservations: 128 });
  validateSourceCurveDegreeReduction(dn4);
  const dn3 = reduceSourceCurveDegree({ source: dn4.source, sourceVersion: 0, curveId: 'semi', toleranceMM: 1e-9, maximumObservations: 128 });
  const dn2 = reduceSourceCurveDegree({ source: dn3.source, sourceVersion: 0, curveId: 'semi', toleranceMM: 1e-9, maximumObservations: 128 });
  assert.equal(dn2.curve.degree, 2);
  assert.equal(dn2.curve.controlPoints.length, 5);
  assert.ok(dn2.report.bound.maxUpperBoundMM <= 1e-9);
  assert.ok(maxCurveDeviation(up3.originalCurve, dn2.curve) < 1e-10);
  // Endpoints and C0 join pole preserved accurately.
  assert.ok(dist(dn2.curve.controlPoints[0], [10, 0, 0]) < 1e-13);
  assert.ok(dist(dn2.curve.controlPoints[2], [0, 10, 0]) < 1e-13);
  assert.ok(dist(dn2.curve.controlPoints[4], [-10, 0, 0]) < 1e-13);
  assert.deepEqual(dn2.model.objects[0], dn2.originalModel.objects[0]);

  // Direct multi-step reduction 5 -> 2.
  const directDown = reduceSourceCurveDegree({ source: up5.source, sourceVersion: 0, curveId: 'semi', targetDegree: 2, toleranceMM: 1e-9 });
  assert.equal(directDown.curve.degree, 2);
  assert.ok(maxCurveDeviation(up3.originalCurve, directDown.curve) < 1e-10);

  // Surface elevation U: 1 -> 2 -> 3, V: 2 -> 3 -> 4, then reduction back to 1 x 2!
  const sUpU2 = elevateSourceSurfaceAxisDegree({ source: src, sourceVersion: 0, surfaceId: 'panel', axis: 'u', targetDegree: 2, maximumObservations: 1024 });
  validateSourceSurfaceAxisDegreeElevation(sUpU2);
  const sUpU = elevateSourceSurfaceAxisDegree({ source: sUpU2.source, sourceVersion: 0, surfaceId: 'panel', axis: 'u', targetDegree: 3, maximumObservations: 1024 });
  const sUpV3 = elevateSourceSurfaceAxisDegree({ source: sUpU.source, sourceVersion: 0, surfaceId: 'panel', axis: 'v', targetDegree: 3, maximumObservations: 1024 });
  const sUpV = elevateSourceSurfaceAxisDegree({ source: sUpV3.source, sourceVersion: 0, surfaceId: 'panel', axis: 'v', targetDegree: 4, maximumObservations: 1024 });
  assert.equal(sUpV.surface.degreeU, 3);
  assert.equal(sUpV.surface.degreeV, 4);
  assert.ok(maxSurfaceDeviation(sUpU2.originalSurface, sUpV.surface) < 1e-11);

  const sDnU = reduceSourceSurfaceAxisDegree({ source: sUpV.source, sourceVersion: 0, surfaceId: 'panel', axis: 'u', targetDegree: 1, toleranceMM: 1e-9, maximumObservations: 128 });
  validateSourceSurfaceAxisDegreeReduction(sDnU);
  const sDnV = reduceSourceSurfaceAxisDegree({ source: sDnU.source, sourceVersion: 0, surfaceId: 'panel', axis: 'v', targetDegree: 2, toleranceMM: 1e-9, maximumObservations: 128 });
  assert.equal(sDnV.surface.degreeU, 1);
  assert.equal(sDnV.surface.degreeV, 2);
  assert.ok(maxSurfaceDeviation(sUpU2.originalSurface, sDnV.surface) < 1e-10);
  assert.ok(sDnV.report.bound.maxUpperBoundMM <= 1e-9);

  // Lossy degree reduction bound verification: reducing semicircular rational arc from 2 -> 1 refuses tight tolerance (9.9 mm), passes certified convex-hull bound (10.1 mm).
  assert.throws(
    () => reduceSourceCurveDegree({ source: src, sourceVersion: 0, curveId: 'semi', toleranceMM: 9.9 }),
    err => err instanceof SourceCurveDegreeReductionError && err.code === 'BOUND',
  );
  const polyApprox = reduceSourceCurveDegree({ source: src, sourceVersion: 0, curveId: 'semi', toleranceMM: 10.1 });
  assert.equal(polyApprox.curve.degree, 1);
  assert.ok(polyApprox.report.bound.maxUpperBoundMM <= 10.1);
  assert.ok(maxCurveDeviation(polyApprox.originalCurve, polyApprox.curve) <= polyApprox.report.bound.maxUpperBoundMM + 1e-12);

  // Refusals: degree 1 cannot reduce; smooth non-C0 interior knot refuses cleanly just like elevateSourceCurveDegree.
  assert.throws(
    () => reduceSourceCurveDegree({ source: src, sourceVersion: 0, curveId: 'sibling_line', toleranceMM: 1 }),
    err => err instanceof SourceCurveDegreeReductionError && err.code === 'DEGREE',
  );
  // Smooth multi-span B-spline degree reduction now succeeds cleanly via Bezier decomposition + smooth knot restoration (#5199).
  const smoothRed = reduceSourceCurveDegree({ source: src, sourceVersion: 0, curveId: 'smooth3', toleranceMM: 100 });
  validateSourceCurveDegreeReduction(smoothRed);
  assert.equal(smoothRed.curve.degree, 2);
  assert.deepEqual(smoothRed.curve.knots, [0, 0, 0, 0.5, 1, 1, 1]);
  assert.ok(maxCurveDeviation(smoothRed.originalCurve, smoothRed.curve) <= smoothRed.report.bound.maxUpperBoundMM + 1e-12);
  assert.throws(
    () => elevateSourceCurveDegree({ source: src, sourceVersion: 0, curveId: 'smooth3', targetDegree: 4 }),
    err => err instanceof SourceCurveDegreeElevationError,
  );
  assert.throws(
    () => reduceSourceSurfaceAxisDegree({ source: src, sourceVersion: 0, surfaceId: 'panel', axis: 'u', toleranceMM: 1 }),
    err => err instanceof SourceSurfaceDegreeReductionError && err.code === 'DEGREE',
  );
  assert.throws(
    () => elevateSourceSurfaceAxisDegree({ source: sUpV.source, sourceVersion: 0, surfaceId: 'panel', axis: 'u', targetDegree: 6 }),
    err => err instanceof SourceSurfaceDegreeElevationError,
  );
});

test('SURF-02 knot-removal strict interior matching, G1-coupled degree reduction, and tight rational bounds (#5199)', () => {
  // 1) Cross-domain knot removal refuses instead of silently deleting distant interior knot.
  const srcFar = `@model m { version:0; length-unit:mm; @curve #c1 { type:nurbs; degree:2; knots:[0,0,0,0.15,1,1,1]; control-points:[[0,0,0],[15,30,0],[60,30,0],[100,0,0]]; weights:[1,1,1,1]; } }\n`;
  assert.throws(
    () => removeSourceCurveKnot({ source: srcFar, sourceVersion: 0, curveId: 'c1', knot: 0.95, toleranceMM: 50 }),
    err => err instanceof SourceCurveKnotRemovalError && err.code === 'REMOVAL',
  );

  // 2) Exact G1/C1 smooth 2-span cubic Bezier chain preserves G1 continuity (no 49-deg kink).
  const srcG1 = `@model m { version:0; length-unit:mm; @curve #ca { type:nurbs; degree:3; knots:[0,0,0,0,0.5,0.5,0.5,1,1,1,1]; control-points:[[0,0,0],[10,35,0],[35,20,0],[50,20,0],[65,20,0],[70,20,0],[100,0,0]]; weights:[1,1,1,1,1,1,1]; } }\n`;
  const redG1 = reduceSourceCurveDegree({ source: srcG1, sourceVersion: 0, curveId: 'ca', toleranceMM: 20 });
  validateSourceCurveDegreeReduction(redG1);
  const cp = redG1.curve.controlPoints;
  const s1 = { kind: 'curve', id: 'a1', degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: cp.slice(0, 3), weights: [1, 1, 1] };
  const s2 = { kind: 'curve', id: 'a2', degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: cp.slice(2, 5), weights: [1, 1, 1] };
  const cont = analyzeCurveContinuity(s1, s2);
  assert.ok(cont.tangentAngleDeg < 1e-4, `expected G1 continuity (<1e-4 deg), got ${cont.tangentAngleDeg} deg`);

  // 3) Smooth multi-span rational surface axis degree reduction succeeds cleanly.
  const srcSmoothSurf = `@model ms { version:0; length-unit:mm; @surface #s1 { type:nurbs; degree-u:3; degree-v:1; knots-u:[0,0,0,0,0.5,1,1,1,1]; knots-v:[0,0,1,1]; control-points:[[[0,0,0],[0,10,0]],[[15,30,0],[15,40,0]],[[50,40,0],[50,50,0]],[[85,30,0],[85,40,0]],[[100,0,0],[100,10,0]]]; weights:[[1,1],[1,1],[1,1],[1,1],[1,1]]; } }\n`;
  const redSurf = reduceSourceSurfaceAxisDegree({ source: srcSmoothSurf, sourceVersion: 0, surfaceId: 's1', axis: 'u', toleranceMM: 20 });
  validateSourceSurfaceAxisDegreeReduction(redSurf);
  assert.equal(redSurf.surface.degreeU, 2);
  assert.deepEqual(redSurf.surface.knotsU, [0, 0, 0, 0.5, 1, 1, 1]);

  // 4) High-weight rational cubic [1, 10, 10, 1] bound is tight (< 25 mm, not 183.33 mm).
  const srcRat = `@model mr { version:0; length-unit:mm; @curve #cr { type:nurbs; degree:3; knots:[0,0,0,0,1,1,1,1]; control-points:[[0,0,0],[30,60,0],[70,60,0],[100,0,0]]; weights:[1,10,10,1]; } }\n`;
  const redRat = reduceSourceCurveDegree({ source: srcRat, sourceVersion: 0, curveId: 'cr', toleranceMM: 25 });
  validateSourceCurveDegreeReduction(redRat);
  assert.ok(redRat.report.bound.maxUpperBoundMM <= 20, `bound=${redRat.report.bound.maxUpperBoundMM} mm`);
  assert.ok(maxCurveDeviation(redRat.originalCurve, redRat.curve) <= redRat.report.bound.maxUpperBoundMM + 1e-12);
});
