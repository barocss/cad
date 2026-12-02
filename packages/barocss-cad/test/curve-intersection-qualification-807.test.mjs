import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BarocssError,
  CubicCurveAffinePlaneIntersectionError,
  CurvePlanarFaceMaterialError,
  SurfaceIntersectionError,
  WideCubicCurveAffinePlaneIntersectionError,
  WideCurveAffinePlaneIntersectionError,
  buildConvexPlanarFaceWithHoles,
  clipCurvePlaneCoincidentIntervals,
  clipCurveWithConvexLineLoop,
  compileCadModel,
  intersectBezierCurveWithAffinePlaneSurface,
  intersectCoplanarCurveWithLineSegment,
  intersectCubicBezierCurveWithAffinePlaneSurface,
  intersectCubicCurveWideWithAffinePlaneSurface,
  intersectCurveWideWithAffinePlaneSurface,
  intersectCurveWithAffinePlaneSurface,
  intersectCurveWithPlanarFaceMaterial,
  intersectPatches,
  validateBezierCurveAffinePlaneIntersection,
  validateConvexLineLoopClip,
  validateCoplanarCurveLineIntersection,
  validateCubicBezierCurveAffinePlaneIntersection,
  validateCurveAffinePlaneIntersection,
  validateCurvePlanarFaceMaterialIntersection,
  validateCurvePlaneCoincidentClip,
  validateWideCubicCurveAffinePlaneIntersection,
  validateWideCurveAffinePlaneIntersection,
} from '../dist/index.js';
import { classifyExactSegmentCrossingV1 } from '../dist/exact-proof/exact-segment-crossing-v1.js';
import { intersectProperSegmentsExactBinary64V1 } from '../dist/exact-proof/exact-segment-intersection-point-v1.js';
import { classifyCollinearSegmentOverlapV1 } from '../dist/exact-proof/exact-collinear-segment-overlap-v1.js';
import { planExactStraightEdgeCrossingSplitV1 } from '../dist/exact-proof/exact-straight-edge-split-plan-v1.js';

// ---------------------------------------------------------------------------
// Zero-kernel-import independent mathematical & exact-binary64 oracles
// ---------------------------------------------------------------------------

/** Independent IEEE-754 binary64 float -> exact dyadic BigInt rational { num, shift } = num * 2^shift. */
const _f64Buf = new ArrayBuffer(8);
const _f64View = new DataView(_f64Buf);

function binary64ToExactDyadic(value) {
  assert.ok(Number.isFinite(value), `expected finite binary64, got ${value}`);
  if (value === 0) return { num: 0n, shift: 0 };
  _f64View.setFloat64(0, value, false);
  const bits = _f64View.getBigUint64(0, false);
  const sign = (bits >> 63n) === 1n ? -1n : 1n;
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & ((1n << 52n) - 1n);
  if (expBits === 0) {
    return { num: sign * frac, shift: 1 - 1023 - 52 };
  }
  return { num: sign * ((1n << 52n) | frac), shift: expBits - 1023 - 52 };
}

function gcdBigInt(a, b) {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

function reduceRational(num, den) {
  if (den < 0n) {
    num = -num;
    den = -den;
  }
  if (num === 0n) return { numerator: '0', denominator: '1', num: 0n, den: 1n };
  const g = gcdBigInt(num, den);
  const rn = num / g;
  const rd = den / g;
  return { numerator: rn.toString(), denominator: rd.toString(), num: rn, den: rd };
}

/** Exact rational subtraction a - b for finite IEEE-754 binary64 floats. */
function exactDiff(a, b) {
  const da = binary64ToExactDyadic(a);
  const db = binary64ToExactDyadic(b);
  const minShift = Math.min(da.shift, db.shift);
  const na = da.num << BigInt(da.shift - minShift);
  const nb = db.num << BigInt(db.shift - minShift);
  return { num: na - nb, shift: minShift };
}

function exactMul(u, v) {
  return { num: u.num * v.num, shift: u.shift + v.shift };
}

function exactCross(ux, uy, vx, vy) {
  const p1 = exactMul(ux, vy);
  const p2 = exactMul(uy, vx);
  const minShift = Math.min(p1.shift, p2.shift);
  return {
    num: (p1.num << BigInt(p1.shift - minShift)) - (p2.num << BigInt(p2.shift - minShift)),
    shift: minShift,
  };
}

function exactAddScaled(a, b) {
  const minShift = Math.min(a.shift, b.shift);
  return {
    num: (a.num << BigInt(a.shift - minShift)) + (b.num << BigInt(b.shift - minShift)),
    shift: minShift,
  };
}

function toExactRational(val, denVal = { num: 1n, shift: 0 }) {
  const ds = val.shift - denVal.shift;
  if (ds >= 0) return reduceRational(val.num << BigInt(ds), denVal.num);
  return reduceRational(val.num, denVal.num << BigInt(-ds));
}

function exactProperCrossOracle(a, b, c, d) {
  const abx = exactDiff(b.x, a.x);
  const aby = exactDiff(b.y, a.y);
  const cdx = exactDiff(d.x, c.x);
  const cdy = exactDiff(d.y, c.y);
  const acx = exactDiff(c.x, a.x);
  const acy = exactDiff(c.y, a.y);

  const denom = exactCross(abx, aby, cdx, cdy);
  assert.ok(denom.num !== 0n, 'oracle requires non-parallel segments');
  const numT = exactCross(acx, acy, cdx, cdy);
  const numU = exactCross(acx, acy, abx, aby);

  const paramAB = toExactRational(numT, denom);
  const paramCD = toExactRational(numU, denom);
  assert.ok(paramAB.num > 0n && paramAB.num < paramAB.den, 'oracle requires strict interior t');
  assert.ok(paramCD.num > 0n && paramCD.num < paramCD.den, 'oracle requires strict interior u');

  // Point x = ax + (numT / denom) * abx = (ax * denom + numT * abx) / denom
  const ax = binary64ToExactDyadic(a.x);
  const ay = binary64ToExactDyadic(a.y);
  const px = toExactRational(exactAddScaled(exactMul(ax, denom), exactMul(numT, abx)), denom);
  const py = toExactRational(exactAddScaled(exactMul(ay, denom), exactMul(numT, aby)), denom);
  return { pointMM: { x: px, y: py }, parameterAB: paramAB, parameterCD: paramCD };
}

/** Independent Cox-de Boor rational NURBS evaluator (zero shared kernel imports). */
function findKnotSpanIndependent(n, degree, u, knots) {
  const uMin = knots[degree];
  const uMax = knots[n + 1];
  if (u <= uMin) return degree;
  if (u >= uMax) return n;
  let low = degree;
  let high = n + 1;
  let mid = Math.floor((low + high) / 2);
  while (u < knots[mid] || u >= knots[mid + 1]) {
    if (u < knots[mid]) high = mid;
    else low = mid;
    mid = Math.floor((low + high) / 2);
  }
  return mid;
}

function bsplineBasisIndependent(span, u, degree, knots) {
  const N = new Array(degree + 1).fill(0);
  const left = new Array(degree + 1).fill(0);
  const right = new Array(degree + 1).fill(0);
  N[0] = 1;
  for (let j = 1; j <= degree; j++) {
    left[j] = u - knots[span + 1 - j];
    right[j] = knots[span + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const temp = N[r] / (right[r + 1] + left[j - r]);
      N[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    N[j] = saved;
  }
  return N;
}

function evalNurbsCurveIndependent(curve, u) {
  const n = curve.controlPoints.length - 1;
  const p = curve.degree;
  const span = findKnotSpanIndependent(n, p, u, curve.knots);
  const N = bsplineBasisIndependent(span, u, p, curve.knots);
  let x = 0, y = 0, z = 0, wSum = 0;
  for (let i = 0; i <= p; i++) {
    const idx = span - p + i;
    const wi = curve.weights[idx] * N[i];
    const pt = curve.controlPoints[idx];
    x += wi * pt[0];
    y += wi * pt[1];
    z += wi * pt[2];
    wSum += wi;
  }
  return [x / wSum, y / wSum, z / wSum];
}

function evalNurbsCurveD1Independent(curve, u) {
  const n = curve.controlPoints.length - 1;
  const p = curve.degree;
  const span = findKnotSpanIndependent(n, p, u, curve.knots);
  // Compute order 0..p triangular table ndu (Piegl & Tiller A2.3)
  const ndu = Array.from({ length: p + 1 }, () => new Array(p + 1).fill(0));
  const left = new Array(p + 1).fill(0);
  const right = new Array(p + 1).fill(0);
  ndu[0][0] = 1;
  for (let j = 1; j <= p; j++) {
    left[j] = u - curve.knots[span + 1 - j];
    right[j] = curve.knots[span + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      ndu[j][r] = right[r + 1] + left[j - r];
      const temp = ndu[r][j - 1] / ndu[j][r];
      ndu[r][j] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    ndu[j][j] = saved;
  }
  // Direct Piegl & Tiller A2.3 for k <= 1:
  const ders = [new Array(p + 1).fill(0), new Array(p + 1).fill(0)];
  for (let r = 0; r <= p; r++) ders[0][r] = ndu[r][p];
  const a = [new Array(p + 1).fill(0), new Array(p + 1).fill(0)];
  for (let r = 0; r <= p; r++) {
    const s1 = 0, s2 = 1;
    a[0][0] = 1;
    let d = 0;
    const rk = r - 1;
    const pk = p - 1;
    if (r >= 1) {
      a[s2][0] = a[s1][0] / ndu[pk + 1][rk];
      d = a[s2][0] * ndu[rk][pk];
    }
    const j1 = rk >= -1 ? 1 : -rk;
    const j2 = (r - 1 <= pk) ? 0 : p - r;
    for (let j = j1; j <= j2; j++) {
      a[s2][j] = (a[s1][j] - a[s1][j - 1]) / ndu[pk + 1][rk + j];
      d += a[s2][j] * ndu[rk + j][pk];
    }
    if (r <= pk) {
      a[s2][1] = -a[s1][0] / ndu[pk + 1][r];
      d += a[s2][1] * ndu[r][pk];
    }
    ders[1][r] = d * p;
  }
  const A0 = [0, 0, 0], A1 = [0, 0, 0];
  let W0 = 0, W1 = 0;
  for (let i = 0; i <= p; i++) {
    const idx = span - p + i;
    const w = curve.weights[idx];
    const pt = curve.controlPoints[idx];
    const b0 = ders[0][i] * w;
    const b1 = ders[1][i] * w;
    W0 += b0; W1 += b1;
    for (let k = 0; k < 3; k++) {
      A0[k] += b0 * pt[k];
      A1[k] += b1 * pt[k];
    }
  }
  const point = A0.map(v => v / W0);
  const derivative = A1.map((v, k) => (v - W1 * point[k]) / W0);
  return { point, derivative };
}

/** Independent bilinear affine surface evaluator. */
function evalPlaneSurfaceIndependent(surface, u, v) {
  const [u0, u1] = [surface.knotsU[1], surface.knotsU[surface.knotsU.length - 2]];
  const [v0, v1] = [surface.knotsV[1], surface.knotsV[surface.knotsV.length - 2]];
  const su = (u - u0) / (u1 - u0);
  const sv = (v - v0) / (v1 - v0);
  const cp = surface.controlPoints;
  const w = surface.weights;
  const b00 = (1 - su) * (1 - sv) * w[0][0];
  const b01 = (1 - su) * sv * w[0][1];
  const b10 = su * (1 - sv) * w[1][0];
  const b11 = su * sv * w[1][1];
  const wSum = b00 + b01 + b10 + b11;
  return [0, 1, 2].map(k =>
    (b00 * cp[0][0][k] + b01 * cp[0][1][k] + b10 * cp[1][0][k] + b11 * cp[1][1][k]) / wSum,
  );
}

/** Independent Gram recovery of (u, v) and signed distance from bilinear surface corners. */
function planeMetricsIndependent(surface, pt) {
  const p00 = surface.controlPoints[0][0];
  const p10 = surface.controlPoints[1][0];
  const p01 = surface.controlPoints[0][1];
  const du = p10.map((x, i) => x - p00[i]);
  const dv = p01.map((x, i) => x - p00[i]);
  const nx = du[1] * dv[2] - du[2] * dv[1];
  const ny = du[2] * dv[0] - du[0] * dv[2];
  const nz = du[0] * dv[1] - du[1] * dv[0];
  const nNorm = Math.hypot(nx, ny, nz);
  const unitN = [nx / nNorm, ny / nNorm, nz / nNorm];
  const d = pt.map((x, i) => x - p00[i]);
  const signedDistanceMM = d[0] * unitN[0] + d[1] * unitN[1] + d[2] * unitN[2];
  const guu = du[0] * du[0] + du[1] * du[1] + du[2] * du[2];
  const guv = du[0] * dv[0] + du[1] * dv[1] + du[2] * dv[2];
  const gvv = dv[0] * dv[0] + dv[1] * dv[1] + dv[2] * dv[2];
  const det = guu * gvv - guv * guv;
  const rdu = d[0] * du[0] + d[1] * du[1] + d[2] * du[2];
  const rdv = d[0] * dv[0] + d[1] * dv[1] + d[2] * dv[2];
  const su = (rdu * gvv - rdv * guv) / det;
  const sv = (rdv * guu - rdu * guv) / det;
  const uDom = [surface.knotsU[1], surface.knotsU[surface.knotsU.length - 2]];
  const vDom = [surface.knotsV[1], surface.knotsV[surface.knotsV.length - 2]];
  return {
    signedDistanceMM,
    uv: [uDom[0] + su * (uDom[1] - uDom[0]), vDom[0] + sv * (vDom[1] - vDom[0])],
    unitNormal: unitN,
  };
}

function expectedLinearTolMM(...pointGroups) {
  let maxAbs = 0;
  for (const grp of pointGroups) {
    for (const pt of grp) {
      for (const c of pt) maxAbs = Math.max(maxAbs, Math.abs(c));
    }
  }
  return maxAbs <= 1e4 ? 1e-7 : Math.max(1e-7, 1e-11 * maxAbs);
}

function dist3(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function mkCurve(id, degree, controlPoints, weights, knots) {
  return { kind: 'curve', id, degree, controlPoints, weights, knots };
}

function mkPlane(id, origin, uAxis, vAxis, uHalf, vHalf, uDom = [0, 1], vDom = [0, 1]) {
  const pt = (su, sv) => [
    origin[0] + su * uHalf * uAxis[0] + sv * vHalf * vAxis[0],
    origin[1] + su * uHalf * uAxis[1] + sv * vHalf * vAxis[1],
    origin[2] + su * uHalf * uAxis[2] + sv * vHalf * vAxis[2],
  ];
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [uDom[0], uDom[0], uDom[1], uDom[1]],
    knotsV: [vDom[0], vDom[0], vDom[1], vDom[1]],
    controlPoints: [[pt(-1, -1), pt(-1, 1)], [pt(1, -1), pt(1, 1)]],
    weights: [[1, 1], [1, 1]],
  };
}

// ---------------------------------------------------------------------------
// Suite 1: Curve-Curve (Exact Binary64 Segments & Split Plans)
// ---------------------------------------------------------------------------

test('BREP02 curve-curve exact-proof: proper cross, both rational parameters, 4-subedge split plan, collinear overlaps and refusals', () => {
  // Non-axis binary64 crossing segments
  const a = { x: 0.1, y: 0.2 }, b = { x: 17.3, y: -4.9 };
  const c = { x: 1.5, y: -10.25 }, d = { x: 12.75, y: 14.5 };
  const cls = classifyExactSegmentCrossingV1(a, b, c, d);
  assert.equal(cls.status, 'classified');
  assert.equal(cls.relation, 'proper-interior-crossing');

  const ptRes = intersectProperSegmentsExactBinary64V1(a, b, c, d);
  assert.equal(ptRes.status, 'exact');
  const oracle = exactProperCrossOracle(a, b, c, d);
  assert.deepEqual(ptRes.pointMM.x, { numerator: oracle.pointMM.x.numerator, denominator: oracle.pointMM.x.denominator });
  assert.deepEqual(ptRes.pointMM.y, { numerator: oracle.pointMM.y.numerator, denominator: oracle.pointMM.y.denominator });
  assert.deepEqual(ptRes.parameterAB, { numerator: oracle.parameterAB.numerator, denominator: oracle.parameterAB.denominator });
  assert.deepEqual(ptRes.parameterCD, { numerator: oracle.parameterCD.numerator, denominator: oracle.parameterCD.denominator });

  const plan = planExactStraightEdgeCrossingSplitV1('edge_ab', a, b, 'edge_cd', c, d);
  assert.equal(plan.status, 'exact');
  assert.equal(plan.subedges.length, 4);
  assert.deepEqual(plan.intersectionMM, ptRes.pointMM);
  // Subedges share exact intersection point and both rational parameters
  assert.deepEqual(plan.subedges[0].endParameter, ptRes.parameterAB);
  assert.deepEqual(plan.subedges[1].startParameter, ptRes.parameterAB);
  assert.deepEqual(plan.subedges[2].endParameter, ptRes.parameterCD);
  assert.deepEqual(plan.subedges[3].startParameter, ptRes.parameterCD);

  // Collinear overlaps: partial reverse, single-point touch, disjoint, and non-collinear refusal
  const ovRev = classifyCollinearSegmentOverlapV1({ x: 0, y: 0 }, { x: 10, y: 5 }, { x: 14, y: 7 }, { x: 4, y: 2 });
  assert.deepEqual(ovRev, { status: 'exact', relation: 'positive-length-overlap', overlapMM: [{ x: 4, y: 2 }, { x: 10, y: 5 }] });
  const ovTouch = classifyCollinearSegmentOverlapV1({ x: 0, y: 0 }, { x: 10, y: 5 }, { x: 10, y: 5 }, { x: 20, y: 10 });
  assert.deepEqual(ovTouch, { status: 'exact', relation: 'single-point-touch', overlapMM: [{ x: 10, y: 5 }, { x: 10, y: 5 }] });
  const ovDisjoint = classifyCollinearSegmentOverlapV1({ x: 0, y: 0 }, { x: 4, y: 2 }, { x: 6, y: 3 }, { x: 10, y: 5 });
  assert.deepEqual(ovDisjoint, { status: 'exact', relation: 'disjoint', overlapMM: null });
  assert.deepEqual(classifyCollinearSegmentOverlapV1({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 1 }, { x: 10, y: 1 }), { status: 'refused', reason: 'not-collinear' });

  // Boundary/endpoint cross refused cleanly by proper-crossing point solver
  assert.deepEqual(intersectProperSegmentsExactBinary64V1({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }), {
    status: 'refused',
    reason: 'not-proper-interior-crossing',
  });
  // Degenerate / non-finite / proxy-getter hostile input refusal
  assert.deepEqual(classifyExactSegmentCrossingV1({ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }), {
    status: 'unsupported',
    reason: 'degenerate-segment',
  });
  const getterPt = { y: 0 };
  Object.defineProperty(getterPt, 'x', { enumerable: true, get() { throw new Error('boom'); } });
  assert.equal(classifyExactSegmentCrossingV1(getterPt, { x: 1, y: 1 }, { x: 0, y: 1 }, { x: 1, y: 0 }).status, 'unsupported');
});

// ---------------------------------------------------------------------------
// Suite 2: Curve-Curve (Coplanar Curve x Finite Line & Convex Loop Clip)
// ---------------------------------------------------------------------------

test('BREP02 curve-line: crossings with both parameters, endpoint/knot tangency, rational/reverse overlaps, mixed, isolated contacts and loop clip', () => {
  const plane = mkPlane('pl_base', [10, -5, 2], [1, 0, 0], [0, 1, 0], 60, 60, [-2, 4], [10, 20]);
  const ptOnPlane = (x, y) => [10 + x, -5 + y, 2];

  // 1. Weighted rational quadratic crossing finite line segment (verify both parameters & D1 + -0 source preservation)
  const curveRat = mkCurve('c_rat_cross', 2, [ptOnPlane(-10, -8), ptOnPlane(0, 16), ptOnPlane(12, -6)], [1, 2.25, 1], [-0, -0, -0, 3, 3, 3]);
  const lineHoriz = mkCurve('l_x_axis', 1, [ptOnPlane(-15, 0), ptOnPlane(15, 0)], [1, 1], [2, 2, 5, 5]);
  const optsBase = {
    evaluationId: 'ev_cl_rat',
    derivedSpanIds: ['s0'],
    spanBindingIds: ['sb0'],
    pointEventIds: ['pe0', 'pe1', 'pe2', 'pe3'],
    overlapIds: ['ov0'],
    overlapBindingIds: ['ob0'],
    boundaryContactIds: ['bc0', 'bc1'],
  };
  const before = structuredClone({ curveRat, lineHoriz, plane, optsBase });
  const rCross = intersectCoplanarCurveWithLineSegment(curveRat, lineHoriz, plane, optsBase);
  assert.deepEqual({ curveRat, lineHoriz, plane, optsBase }, before);
  assert.equal(rCross.kind, 'points');
  assert.equal(rCross.events.length, 2);
  assert.equal(rCross.sourceVersion, 0);
  assert.match(rCross.source, /knots:\[-0,-0,-0,3,3,3\]/);
  const recompiled = compileCadModel(rCross.source, { sourceVersion: 0 });
  assert.equal(recompiled.ok, true);
  assert.deepEqual(recompiled.model.objects, [curveRat, lineHoriz, plane]);

  const tol = expectedLinearTolMM(curveRat.controlPoints, lineHoriz.controlPoints, plane.controlPoints.flat());
  assert.equal(rCross.report.numericPolicy.pointBindingComparisonMM, tol);
  for (const ev of rCross.events) {
    const pCurve = evalNurbsCurveIndependent(curveRat, ev.parameter);
    const pLine = evalNurbsCurveIndependent(lineHoriz, ev.lineParameter);
    const surfPt = evalPlaneSurfaceIndependent(plane, ev.planeUV[0], ev.planeUV[1]);
    assert.ok(dist3(ev.pointMM, pCurve) <= tol);
    assert.ok(dist3(ev.pointMM, pLine) <= tol);
    assert.ok(dist3(ev.pointMM, surfPt) <= tol);
    assert.ok(ev.lineCoordinate > 0 && ev.lineCoordinate < 1);
    assert.ok(ev.lineParameter > 2 && ev.lineParameter < 5);
    const d1Oracle = evalNurbsCurveD1Independent(curveRat, ev.parameter);
    assert.equal(ev.originalCurveD1.status, 'evaluated');
    assert.ok(dist3(ev.originalCurveD1.value.derivative, d1Oracle.derivative) <= 1e-6);
  }
  validateCoplanarCurveLineIntersection(rCross);

  // 2. Endpoint tangency (admitted with touch=true & one-sided sideObservations) + Knot tangency across shared knot
  const curveEndTouch = mkCurve('c_end_tan', 2, [ptOnPlane(0, 0), ptOnPlane(5, 0), ptOnPlane(10, 8)], [1, 1, 1], [0, 0, 0, 1, 1, 1]);
  const rEndTan = intersectCoplanarCurveWithLineSegment(curveEndTouch, lineHoriz, plane, {
    ...optsBase,
    evaluationId: 'ev_cl_etan',
  });
  assert.equal(rEndTan.kind, 'points');
  assert.equal(rEndTan.events.length, 1);
  assert.equal(rEndTan.events[0].kind, 'endpoint');
  assert.equal(rEndTan.events[0].parameter, 0);
  assert.equal(rEndTan.events[0].contributions[0].touch, true);
  assert.equal(rEndTan.events[0].sideObservations.length, 1);
  validateCoplanarCurveLineIntersection(rEndTan);

  // Two-span curve touching line tangent at internal knot t = 0.5 (stays y >= 0 on both sides)
  const curveKnotTouch = mkCurve(
    'c_knot_tan',
    2,
    [ptOnPlane(-8, 6), ptOnPlane(-4, 0), ptOnPlane(0, 0), ptOnPlane(4, 0), ptOnPlane(8, 6)],
    [1, 1, 1, 1, 1],
    [0, 0, 0, 0.5, 0.5, 1, 1, 1],
  );
  // Wait: double knot 0.5 produces 2 spans [0,0.5] and [0.5,1] with P2=(0,0) shared! Let's check single multiplicity knot [0,0,0,0.5,1,1,1] has only 4 poles.
  const rKnotTan = intersectCoplanarCurveWithLineSegment(curveKnotTouch, lineHoriz, plane, {
    ...optsBase,
    evaluationId: 'ev_cl_ktan',
    derivedSpanIds: ['ks0', 'ks1'],
    spanBindingIds: ['ksb0', 'ksb1'],
  });
  assert.equal(rKnotTan.kind, 'points');
  assert.equal(rKnotTan.events.length, 1);
  assert.equal(rKnotTan.events[0].kind, 'knot-event');
  assert.equal(rKnotTan.events[0].parameter, 0.5);
  assert.equal(rKnotTan.events[0].sideObservations.length, 2);
  const kSigns = rKnotTan.events[0].sideObservations.map(s => Math.sign(s.signedLineValue));
  assert.ok(kSigns[0] !== 0 && kSigns[0] === kSigns[1]);
  validateCoplanarCurveLineIntersection(rKnotTan);

  // 3. Weighted rational quadratic reverse overlap + isolated contact + mixed multi-span crossing+overlap
  const curveRatCol = mkCurve('c_rat_col', 2, [ptOnPlane(-20, 0), ptOnPlane(-2, 0), ptOnPlane(20, 0)], [1, 2.5, 1], [0, 0, 0, 1, 1, 1]);
  const rRevOv = intersectCoplanarCurveWithLineSegment(curveRatCol, mkCurve('l_rev', 1, [ptOnPlane(10, 0), ptOnPlane(-10, 0)], [1, 1], [4, 4, 10, 10]), plane, {
    ...optsBase,
    evaluationId: 'ev_cl_revov',
  });
  assert.equal(rRevOv.kind, 'overlaps');
  assert.equal(rRevOv.overlaps.length, 1);
  assert.equal(rRevOv.overlaps[0].orientation, 'reverse');
  assert.ok(rRevOv.overlaps[0].lineRange[0] > rRevOv.overlaps[0].lineRange[1]);
  // Verify endpoints map to same 3D points via BOTH independent curve and line evaluators
  for (const obs of rRevOv.overlaps[0].bindings) {
    assert.ok(dist3(evalNurbsCurveIndependent(curveRatCol, obs.parameter), evalNurbsCurveIndependent(rRevOv.line, obs.lineParameter)) <= tol);
  }
  validateCoplanarCurveLineIntersection(rRevOv);

  // Isolated contact (collinear curve ends exactly at line endpoint [-15, 0])
  const cIsoContact = mkCurve('c_iso_touch', 1, [ptOnPlane(-30, 0), ptOnPlane(-15, 0)], [1, 1], [0, 0, 1, 1]);
  const rIsoContact = intersectCoplanarCurveWithLineSegment(cIsoContact, lineHoriz, plane, {
    ...optsBase,
    evaluationId: 'ev_cl_iso',
  });
  assert.equal(rIsoContact.kind, 'isolated-contacts');
  assert.equal(rIsoContact.overlaps.length, 0);
  assert.equal(rIsoContact.report.isolatedOverlapContactIds.length, 1);
  validateCoplanarCurveLineIntersection(rIsoContact);

  // Mixed: span 0 & 1 cross line at knot 0.25 and 0.75 while span 3 runs collinear along y=0
  const cMix = mkCurve('c_mix', 1, [ptOnPlane(-12, -5), ptOnPlane(-5, 0), ptOnPlane(0, 5), ptOnPlane(5, 0), ptOnPlane(15, 0)], [1, 1, 1, 1, 1], [0, 0, 0.25, 0.5, 0.75, 1, 1]);
  const rMix = intersectCoplanarCurveWithLineSegment(cMix, lineHoriz, plane, {
    evaluationId: 'ev_cl_mix',
    derivedSpanIds: ['m0', 'm1', 'm2', 'm3'],
    spanBindingIds: ['mb0', 'mb1', 'mb2', 'mb3'],
    pointEventIds: ['mp0', 'mp1', 'mp2', 'mp3'],
    overlapIds: ['mo0', 'mo1'],
    overlapBindingIds: ['mob0', 'mob1'],
    boundaryContactIds: ['mbc0', 'mbc1', 'mbc2', 'mbc3'],
  });
  assert.equal(rMix.kind, 'mixed');
  assert.equal(rMix.events.length, 2);
  assert.equal(rMix.overlaps.length, 1);
  assert.equal(rMix.overlaps[0].orientation, 'forward');
  validateCoplanarCurveLineIntersection(rMix);

  // Outside-segment vs finite-disjoint
  const cOutSeg = mkCurve('c_out_seg', 1, [ptOnPlane(25, -5), ptOnPlane(25, 5)], [1, 1], [0, 0, 1, 1]);
  assert.equal(intersectCoplanarCurveWithLineSegment(cOutSeg, lineHoriz, plane, { ...optsBase, evaluationId: 'ev_cl_out' }).kind, 'outside-segment');
  const cDisjoint = mkCurve('c_disjoint', 1, [ptOnPlane(-5, 3), ptOnPlane(5, 8)], [1, 1], [0, 0, 1, 1]);
  assert.equal(intersectCoplanarCurveWithLineSegment(cDisjoint, lineHoriz, plane, { ...optsBase, evaluationId: 'ev_cl_disj' }).kind, 'finite-disjoint');

  // 4. Convex Loop Clip: interior piece + boundary overlap piece + validation
  const loopVerts = [ptOnPlane(-10, -10), ptOnPlane(10, -10), ptOnPlane(10, 10), ptOnPlane(-10, 10)];
  const rectLoop = {
    id: 'loop_rect',
    edges: loopVerts.map((v, i) => mkCurve(`edge_${i}`, 1, [v, loopVerts[(i + 1) % 4]], [1, 1], [0, 0, 1, 1])),
  };
  const cClipMixed = mkCurve('c_clip_lp', 1, [ptOnPlane(-15, -10), ptOnPlane(5, -10), ptOnPlane(5, 15)], [1, 1, 1], [0, 0, 0.5, 1, 1]);
  const loopRes = clipCurveWithConvexLineLoop(cClipMixed, rectLoop, plane, { evaluationId: 'ev_lp_mix', resultIdPrefix: 'lp0' });
  assert.ok(loopRes.pieces.some(p => p.classification === 'boundary'));
  assert.ok(loopRes.pieces.some(p => p.classification === 'interior'));
  for (const piece of loopRes.pieces) {
    for (const obs of piece.bindings) {
      assert.ok(dist3(evalNurbsCurveIndependent(cClipMixed, obs.parameter), evalNurbsCurveIndependent(piece.curve, obs.parameter)) <= tol);
      assert.ok(obs.halfspaces.every(h => h >= -1e-10));
    }
  }
  validateConvexLineLoopClip(loopRes);

  // Validator must refuse tampered parameter or lineParameter
  const tampered = structuredClone(rCross);
  tampered.events[0].lineParameter += 1e-3;
  assert.throws(() => validateCoplanarCurveLineIntersection(tampered), /mismatch/);

  // 5. Refusals: smooth quadratic interior tangent, non-coplanar pole, unequal line weights, turning collinear, getter trap
  const cIntTan = mkCurve('c_int_tan', 2, [ptOnPlane(-5, 4), ptOnPlane(0, -4), ptOnPlane(5, 4)], [1, 1, 1], [0, 0, 0, 1, 1, 1]);
  assert.throws(() => intersectCoplanarCurveWithLineSegment(cIntTan, lineHoriz, plane, { ...optsBase, evaluationId: 'ev_ref1' }), /unresolved interior tangent\/discriminant ambiguity/);

  const cNonCop = mkCurve('c_non_cop', 1, [[0, 0, 2], [10, 0, 3]], [1, 1], [0, 0, 1, 1]);
  assert.throws(() => intersectCoplanarCurveWithLineSegment(cNonCop, lineHoriz, plane, { ...optsBase, evaluationId: 'ev_ref2' }), /plane|coplanarity/);

  const lBadW = mkCurve('l_bad_w', 1, [ptOnPlane(-5, 0), ptOnPlane(5, 0)], [1, 2], [0, 0, 1, 1]);
  assert.throws(() => intersectCoplanarCurveWithLineSegment(curveRat, lBadW, plane, { ...optsBase, evaluationId: 'ev_ref3' }), /equal-weight/);

  const cTurning = mkCurve('c_turn', 2, [ptOnPlane(0, 0), ptOnPlane(10, 0), ptOnPlane(0, 0)], [1, 1, 1], [0, 0, 0, 1, 1, 1]);
  assert.throws(() => intersectCoplanarCurveWithLineSegment(cTurning, lineHoriz, plane, { ...optsBase, evaluationId: 'ev_ref4' }), /monotonicity/);

  const trapOpt = { ...optsBase, evaluationId: 'ev_trap' };
  Object.defineProperty(trapOpt, 'extra', { enumerable: true, get() { throw new Error('getter'); } });
  assert.throws(() => intersectCoplanarCurveWithLineSegment(curveRat, lineHoriz, plane, trapOpt), /getter/);
});

// ---------------------------------------------------------------------------
// Suite 3: Curve-Surface (Single-span deg 1/2/3, Multi-span, Coincident Clip, Wide, Planar Face w/ Holes, Bug 1 Scale Fix)
// ---------------------------------------------------------------------------

test('BREP02 curve-surface: single-span deg 1/2/3, endpoint & knot tangency, typed cubic/wide/face refusals, and both parameters independently', () => {
  // Tilted, shifted affine plane
  const origin = [25, -12, 8];
  const uAxis = [3 / 5, 4 / 5, 0];
  const vAxis = [-4 / 5, 3 / 5, 1]; // non-orthogonal valid affine basis
  const plane = mkPlane('pl_tilt', origin, uAxis, vAxis, 40, 40, [-1, 3], [0, 4]);
  const metric = planeMetricsIndependent(plane, origin);
  const ptAt = (su, sv, dist = 0) => [
    origin[0] + su * 40 * uAxis[0] + sv * 40 * vAxis[0] + dist * metric.unitNormal[0],
    origin[1] + su * 40 * uAxis[1] + sv * 40 * vAxis[1] + dist * metric.unitNormal[1],
    origin[2] + su * 40 * uAxis[2] + sv * 40 * vAxis[2] + dist * metric.unitNormal[2],
  ];

  // Degree 2 rational curve crossing tilted plane twice inside finite domain
  const c2 = mkCurve('c2_tilt', 2, [ptAt(-0.4, 0.2, -10), ptAt(0.0, 0.1, 18), ptAt(0.5, -0.3, -8)], [1, 1.8, 1], [0, 0, 0, 1, 1, 1]);
  const r2 = intersectBezierCurveWithAffinePlaneSurface(c2, plane, { evaluationId: 'ev_b2', pointEventIds: ['e0', 'e1'] });
  assert.equal(r2.kind, 'isolated');
  assert.equal(r2.events.length, 2);
  const tol2 = expectedLinearTolMM(c2.controlPoints, plane.controlPoints.flat());
  assert.equal(r2.report.numericPolicy.pointBindingComparisonMM, tol2);
  for (const ev of r2.events) {
    const cPt = evalNurbsCurveIndependent(c2, ev.parameter);
    const sPt = evalPlaneSurfaceIndependent(plane, ev.planeUV[0], ev.planeUV[1]);
    const indep = planeMetricsIndependent(plane, cPt);
    assert.ok(dist3(ev.pointMM, cPt) <= tol2);
    assert.ok(dist3(ev.pointMM, sPt) <= tol2);
    assert.ok(Math.hypot(ev.planeUV[0] - indep.uv[0], ev.planeUV[1] - indep.uv[1]) <= 1e-7);
    assert.ok(Math.abs(indep.signedDistanceMM) <= tol2);
  }
  validateBezierCurveAffinePlaneIntersection(r2);

  // Degree 3 cubic crossing + endpoint tangency (`rootTouch: true`) + typed refusals (`CubicCurveAffinePlaneIntersectionError`)
  const c3 = mkCurve('c3_s', 3, [ptAt(-0.4, 0.2, -6.375), ptAt(-0.1, 0.1, 16.25), ptAt(0.1, 0.0, -16.25), ptAt(0.4, -0.1, 6.375)], [1, 1, 1, 1], [0, 0, 0, 0, 1, 1, 1, 1]);
  const r3 = intersectCubicBezierCurveWithAffinePlaneSurface(c3, plane, { evaluationId: 'ev_c3', pointEventIds: ['c0', 'c1', 'c2'] });
  assert.equal(r3.kind, 'isolated');
  assert.equal(r3.events.length, 3);
  for (const ev of r3.events) {
    const cPt = evalNurbsCurveIndependent(c3, ev.parameter);
    const sPt = evalPlaneSurfaceIndependent(plane, ev.planeUV[0], ev.planeUV[1]);
    assert.ok(dist3(ev.pointMM, cPt) <= tol2);
    assert.ok(dist3(ev.pointMM, sPt) <= tol2);
  }
  validateCubicBezierCurveAffinePlaneIntersection(r3);

  // Cubic endpoint touch & typed refusal (`REPRESENTABILITY` on interior tangent/near-zero guard, `BUDGET` on tight cap)
  const pAxis = mkPlane('pl_z0', [0, 0, 0], [1, 0, 0], [0, 1, 0], 50, 50);
  const c3EndTouch = mkCurve('c3_etan', 3, [[0, 0, 0], [5, 0, 0], [10, 0, 5], [15, 0, 12]], [1, 1, 1, 1], [0, 0, 0, 0, 1, 1, 1, 1]);
  const r3End = intersectCubicBezierCurveWithAffinePlaneSurface(c3EndTouch, pAxis, { evaluationId: 'ev_c3_et', pointEventIds: ['e0', 'e1', 'e2'] });
  assert.equal(r3End.kind, 'isolated');
  assert.equal(r3End.events[0].kind, 'endpoint');
  assert.equal(r3End.events[0].rootTouch, true);

  // Cubic interior tangency typed refusal (`REPRESENTABILITY`) & tight event budget (`BUDGET`)
  const c3IntTan = mkCurve('c3_itan', 3, [[0, 0, -0.2], [3, 0, 0.15], [6, 0, -0.1], [9, 0, 0.05]], [1, 1, 1, 1], [0, 0, 0, 0, 1, 1, 1, 1]);
  assert.throws(
    () => intersectCubicBezierCurveWithAffinePlaneSurface(c3IntTan, pAxis, { evaluationId: 'ev_ref_c3', pointEventIds: ['e0', 'e1', 'e2'] }),
    err => err instanceof CubicCurveAffinePlaneIntersectionError && err instanceof BarocssError && err.code === 'REPRESENTABILITY',
  );
  assert.throws(
    () => intersectCubicBezierCurveWithAffinePlaneSurface(c3, plane, { evaluationId: 'ev_bud_c3', pointEventIds: ['e0'] }),
    err => err instanceof CubicCurveAffinePlaneIntersectionError && err instanceof BarocssError && err.code === 'BUDGET',
  );

  // Support-disjoint & coincident-support (contained vs not-proven)
  const cDisj = mkCurve('c_sdisj', 2, [ptAt(0, 0, 5), ptAt(0.1, 0, 10), ptAt(0.2, 0, 2)], [1, 1, 1], [0, 0, 0, 1, 1, 1]);
  assert.equal(intersectBezierCurveWithAffinePlaneSurface(cDisj, plane, { evaluationId: 'ev_sd', pointEventIds: ['e0', 'e1'] }).kind, 'support-disjoint');
  const pShift = mkPlane('pl_shz', [25, -12, 8], [1, 0, 0], [0, 1, 0], 40, 40, [-1, 3], [0, 4]);
  const cCoincIn = mkCurve('c_coin_in', 2, [[5, -32, 8], [25, 4, 8], [45, -20, 8]], [1, 1.5, 1], [0, 0, 0, 1, 1, 1]);
  const rCoincIn = intersectBezierCurveWithAffinePlaneSurface(cCoincIn, pShift, { evaluationId: 'ev_ci', pointEventIds: ['e0', 'e1'] });
  assert.equal(rCoincIn.kind, 'coincident-support');
  assert.equal(rCoincIn.report.coincident.finiteContainment, 'control-hull-contained');

  // Wide degree-2 (14 poles strictly within rectangle) & wide cubic (with endpoint touch) + typed refusal beyond 10000mm & boundary straddle
  const widePts = Array.from({ length: 14 }, (_, i) => [i * 5 - 30, 0, i % 2 === 0 ? -5 : 5]);
  const wideKnots = [0, 0, 0, ...Array.from({ length: 11 }, (_, i) => (i + 1) / 12), 1, 1, 1];
  const cWide2 = mkCurve('c_wide2', 2, widePts, Array(14).fill(1), wideKnots);
  const rWide2 = intersectCurveWideWithAffinePlaneSurface(cWide2, pAxis, {
    evaluationId: 'ev_w2',
    resultIdPrefix: 'w2',
    pointEventIds: Array.from({ length: 20 }, (_, i) => `we_${i}`),
  });
  assert.equal(rWide2.kind, 'isolated');
  assert.equal(rWide2.events.length, 13);
  validateWideCurveAffinePlaneIntersection(rWide2);

  // Crossing directly on UV rectangle boundary where root bracket straddles boundary is refused with REPRESENTABILITY
  const wideStraddlePts = Array.from({ length: 14 }, (_, i) => [i * 10 - 65, 0, i % 2 === 0 ? -5 : 5]);
  const cWideStraddle = mkCurve('c_wstrad', 2, wideStraddlePts, Array(14).fill(1), wideKnots);
  assert.throws(
    () => intersectCurveWideWithAffinePlaneSurface(cWideStraddle, pAxis, {
      evaluationId: 'ev_ws',
      resultIdPrefix: 'ws',
      pointEventIds: Array.from({ length: 20 }, (_, i) => `ws_${i}`),
    }),
    err => err instanceof WideCurveAffinePlaneIntersectionError && err instanceof BarocssError && err.code === 'REPRESENTABILITY',
  );

  const cWide3 = mkCurve('c_wide3', 3, [[0, 0, 0], [5, 0, 0], [10, 0, 5], [15, 0, 10], [20, 0, -5]], [1, 1, 1, 1, 1], [0, 0, 0, 0, 0.5, 1, 1, 1, 1]);
  const rWide3 = intersectCubicCurveWideWithAffinePlaneSurface(cWide3, pAxis, {
    evaluationId: 'ev_w3',
    resultIdPrefix: 'w3',
    pointEventIds: ['wc0', 'wc1', 'wc2', 'wc3'],
  });
  assert.equal(rWide3.kind, 'isolated');
  assert.equal(rWide3.events.some(ev => ev.kind === 'endpoint'), true);
  validateWideCubicCurveAffinePlaneIntersection(rWide3);

  const cTooBigWide = mkCurve('c_wbig', 2, [[12000, 0, -1], [12000, 0, 1], [12001, 0, 2]], [1, 1, 1], [0, 0, 0, 1, 1, 1]);
  assert.throws(
    () => intersectCurveWideWithAffinePlaneSurface(cTooBigWide, pAxis, { evaluationId: 'ev_wb', resultIdPrefix: 'wb', pointEventIds: ['e0', 'e1'] }),
    err => err instanceof WideCurveAffinePlaneIntersectionError && err instanceof BarocssError && err.code === 'INPUT',
  );
  const cTooBigWide3 = mkCurve('c_wbig3', 3, [[12000, 0, -1], [12000, 0, 0], [12001, 0, 1], [12002, 0, 2]], [1, 1, 1, 1], [0, 0, 0, 0, 1, 1, 1, 1]);
  assert.throws(
    () => intersectCubicCurveWideWithAffinePlaneSurface(cTooBigWide3, pAxis, { evaluationId: 'ev_wb3', resultIdPrefix: 'wb3', pointEventIds: ['e0', 'e1'] }),
    err => err instanceof WideCubicCurveAffinePlaneIntersectionError && err instanceof BarocssError && err.code === 'INPUT',
  );
});

test('BREP02 curve-surface: multi-span mixed/knot-tangency, coincident-plane clip, planar-face-with-holes classification & 4e5mm Bug-1 scale fix', () => {
  // 1. Planar face with 2 holes: inside, inside-hole, boundary (outer + hole), outside, outside-domain & typed non-transverse refusal
  const pFace = mkPlane('pf_s', [0, 0, 0], [1, 0, 0], [0, 1, 0], 50, 50, [-50, 50], [-50, 50]);
  const mkLoop = (id, pts) => ({
    id,
    edges: pts.map((p, i) => {
      const q = pts[(i + 1) % pts.length];
      return mkCurve(`${id}_e${i}`, 1, [[p[0], p[1], 0], [q[0], q[1], 0]], [1, 1], [0, 0, 1, 1]);
    }),
  });
  const face = buildConvexPlanarFaceWithHoles(
    pFace,
    mkLoop('outer', [[-30, -30], [30, -30], [30, 30], [-30, 30]]),
    [
      mkLoop('holeA', [[-20, -10], [-20, 10], [-5, 10], [-5, -10]]),
      mkLoop('holeB', [[5, -10], [5, 10], [20, 10], [20, -10]]),
    ],
    { faceId: 'face_h2', evaluationId: 'ev_fh2', resultIdPrefix: 'fh2', orientation: 'forward' },
  );
  const fOpts = (p) => ({
    evaluationId: `ev_${p}`,
    resultIdPrefix: p,
    pointEventIds: ['fe0', 'fe1', 'fe2', 'fe3'],
    maximumBracketRestrictions: 64,
    maximumClassifications: 64,
  });

  // Single 5-hit linear curve across inside(-25), inside-holeA(-12), inner-hole-boundary(-5), inside-holeB(12), outside(35), outside-domain(60)?
  // Use separate clean curves for each exact classification + validateCurvePlanarFaceMaterialIntersection
  const cases = [
    ['f_in', [0, 0, -5], [0, 0, 5], 'inside', true, null, 0],
    ['f_ha', [-12, 0, -5], [-12, 0, 5], 'inside-hole', false, 'holeA', 0],
    ['f_hb', [12, 0, -5], [12, 0, 5], 'inside-hole', false, 'holeB', 0],
    ['f_bo', [30, 5, -5], [30, 5, 5], 'boundary', true, null, 1],
    ['f_bh', [-5, 2, -5], [-5, 2, 5], 'boundary', true, 'holeA', 1],
    ['f_ou', [40, 0, -5], [40, 0, 5], 'outside', false, null, 0],
    ['f_od', [70, 0, -5], [70, 0, 5], 'outside-domain', false, null, 0],
  ];
  for (const [pfx, a, b, expectedCls, expectedMat, expectedHole, expectedBnds] of cases) {
    const c = mkCurve(`c_${pfx}`, 1, [a, b], [1, 1], [0, 0, 1, 1]);
    const res = intersectCurveWithPlanarFaceMaterial(c, face, fOpts(pfx));
    assert.equal(res.events.length, 1);
    const ev = res.events[0];
    assert.equal(ev.classification, expectedCls);
    assert.equal(ev.material, expectedMat);
    assert.equal(ev.faceClassification.holeId, expectedHole);
    assert.equal(ev.faceClassification.boundaries.length, expectedBnds);
    if (expectedBnds > 0) {
      const bnd = ev.faceClassification.boundaries[0];
      const loop = [face.outerLoop, ...face.holeLoops].find(l => l.id === bnd.loopId);
      const line = loop.edges.find(e => e.id === bnd.curveId);
      assert.ok(dist3(evalNurbsCurveIndependent(line, bnd.lineParameter), res.intersection.events[0].pointMM) <= 1e-7);
    }
    validateCurvePlanarFaceMaterialIntersection(res);
  }
  // Typed refusal on coincident & tangent endpoint curve in planar-face-material
  assert.throws(
    () => intersectCurveWithPlanarFaceMaterial(mkCurve('c_fco', 1, [[0, 0, 0], [10, 0, 0]], [1, 1], [0, 0, 1, 1]), face, fOpts('fco')),
    err => err instanceof CurvePlanarFaceMaterialError && err instanceof BarocssError,
  );
  assert.throws(
    () => intersectCurveWithPlanarFaceMaterial(mkCurve('c_fet', 2, [[0, 0, 0], [2, 0, 0], [5, 0, 5]], [1, 1, 1], [0, 0, 0, 1, 1, 1]), face, fOpts('fet')),
    err => err instanceof CurvePlanarFaceMaterialError && err instanceof BarocssError,
  );

  // 2. Multi-span mixed crossing + coincident span, plus coincident-plane-clip (boundary overlap + isolated contact)
  const cMixMs = mkCurve('c_ms_mix', 1, [[0, 0, -10], [0, 0, 0], [60, 0, 0]], [1, 1, 1], [0, 0, 0.5, 1, 1]);
  const rMsMix = intersectCurveWithAffinePlaneSurface(cMixMs, pFace, {
    evaluationId: 'ev_ms_mix',
    derivedSpanIds: ['ms0', 'ms1'],
    pointEventIds: ['me0', 'me1', 'me2'],
  });
  assert.equal(rMsMix.kind, 'mixed');
  assert.equal(rMsMix.report.coincidentSpans.length, 1);
  assert.equal(rMsMix.report.coincidentSpans[0].spanId, 'ms1');
  validateCurveAffinePlaneIntersection(rMsMix);

  const rClipMix = clipCurvePlaneCoincidentIntervals(rMsMix, {
    evaluationId: 'ev_clip_mix',
    spanBindingIds: ['csb0'],
    pieceIds: ['cpc0', 'cpc1'],
    pieceBindingIds: ['cpb0', 'cpb1'],
    contactIds: ['cct0', 'cct1', 'cct2', 'cct3'],
  });
  assert.equal(rClipMix.kind, 'mixed');
  assert.equal(rClipMix.pieces.length, 1);
  assert.ok(dist3(rClipMix.pieces[0].curve.controlPoints[1], [50, 0, 0]) <= 1e-7);
  assert.ok(rClipMix.pieces[0].curve.controlPoints[1][0] <= 50);
  assert.ok(rClipMix.pieces[0].endpointApproximations[1] !== null);
  validateCurvePlaneCoincidentClip(rClipMix);

  // Pure inside coincident-spans clip -> kind: 'pieces', boundary overlap -> 'overlap-boundary'
  const cCoincPure = mkCurve('c_ms_coinc_p', 1, [[-40, 0, 0], [0, 0, 0], [40, 0, 0]], [1, 1, 1], [0, 0, 0.5, 1, 1]);
  const rMsPure = intersectCurveWithAffinePlaneSurface(cCoincPure, pFace, {
    evaluationId: 'ev_ms_pure',
    derivedSpanIds: ['pms0', 'pms1'],
    pointEventIds: ['pme0', 'pme1'],
  });
  const rClipPure = clipCurvePlaneCoincidentIntervals(rMsPure, {
    evaluationId: 'ev_clip_pure',
    spanBindingIds: ['psb0', 'psb1'],
    pieceIds: ['ppc0', 'ppc1', 'ppc2'],
    pieceBindingIds: ['ppb0', 'ppb1', 'ppb2'],
    contactIds: ['pct0', 'pct1', 'pct2', 'pct3'],
  });
  assert.equal(rClipPure.kind, 'pieces');
  assert.equal(rClipPure.pieces.length, 2);
  validateCurvePlaneCoincidentClip(rClipPure);

  const cCoincBnd = mkCurve('c_ms_coinc_b', 1, [[-40, -50, 0], [0, -50, 0], [40, -50, 0]], [1, 1, 1], [0, 0, 0.5, 1, 1]);
  const rMsBnd = intersectCurveWithAffinePlaneSurface(cCoincBnd, pFace, {
    evaluationId: 'ev_ms_bnd',
    derivedSpanIds: ['bms0', 'bms1'],
    pointEventIds: ['bme0', 'bme1'],
  });
  const rClipBnd = clipCurvePlaneCoincidentIntervals(rMsBnd, {
    evaluationId: 'ev_clip_bnd',
    spanBindingIds: ['bsb0', 'bsb1'],
    pieceIds: ['bpc0', 'bpc1'],
    pieceBindingIds: ['bpb0', 'bpb1'],
    contactIds: ['bct0', 'bct1', 'bct2', 'bct3'],
  });
  assert.equal(rClipBnd.kind, 'overlap-boundary');
  assert.equal(rClipBnd.pieces.length, 2);
  validateCurvePlaneCoincidentClip(rClipBnd);

  // Knot tangency in multi-span curve-plane
  const cMsKtan = mkCurve('c_ms_ktan', 2, [[-10, 0, 8], [-5, 0, 0], [0, 0, 0], [5, 0, 0], [10, 0, 8]], [1, 1, 1, 1, 1], [0, 0, 0, 0.5, 0.5, 1, 1, 1]);
  const rMsKtan = intersectCurveWithAffinePlaneSurface(cMsKtan, pFace, {
    evaluationId: 'ev_ms_ktan',
    derivedSpanIds: ['kts0', 'kts1'],
    pointEventIds: ['kte0', 'kte1'],
  });
  assert.equal(rMsKtan.kind, 'isolated');
  assert.equal(rMsKtan.events[0].kind, 'knot-event');
  assert.equal(rMsKtan.events[0].parameter, 0.5);
  assert.equal(rMsKtan.events[0].sideObservations.length, 2);
  assert.ok(rMsKtan.events[0].sideObservations.every(s => s.signedDistanceMM > 0));
  validateCurveAffinePlaneIntersection(rMsKtan);

  // 3. Bug 1 Scale Regression (fixed in #807):
  // Multi-span curve-plane, coincident-plane-clip, and convex-loop-clip MUST scale linear tolerance at 4e5 mm
  // just like single-span and curve-line solvers, while preserving 1e-7 mm floor inside <= 1e4 mm.
  assert.equal(rMsMix.report.numericPolicy.pointBindingComparisonMM, 1e-7);
  assert.equal(rClipMix.report.numericPolicy.pointBindingComparisonMM, 1e-7);

  const S = 4e5;
  const pLargeTilt = {
    kind: 'surface',
    id: 'p_4e5_tilt',
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [[[-S, -S, -0.3 * S], [-S, S, 0.4 * S]], [[S, -S, 0.2 * S], [S, S, 0.9 * S]]],
    weights: [[1, 1], [1, 1]],
  };
  const cLarge3Span = mkCurve(
    'c_4e5_3span',
    2,
    [[-3.9e5, -1e5, -2e5], [-1e5, 1.5e5, 3e5], [0, 0, 5e4], [2e5, -1e5, -1.5e5], [3.8e5, 1e5, 3.5e5]],
    [1, 3, 1, 2.5, 1],
    [0, 0, 0, 0.35, 0.7, 1, 1, 1],
  );
  const rLargeMs = intersectCurveWithAffinePlaneSurface(cLarge3Span, pLargeTilt, {
    evaluationId: 'ev_4e5_ms',
    derivedSpanIds: ['ls0', 'ls1', 'ls2'],
    pointEventIds: ['le0', 'le1', 'le2', 'le3', 'le4', 'le5'],
  });
  const expLargeMsTol = expectedLinearTolMM(cLarge3Span.controlPoints, pLargeTilt.controlPoints.flat());
  assert.equal(expLargeMsTol, 4e-6);
  assert.equal(rLargeMs.report.numericPolicy.pointBindingComparisonMM, expLargeMsTol);
  assert.ok(rLargeMs.events.length >= 2);
  for (const ev of rLargeMs.events) {
    assert.ok(dist3(ev.pointMM, evalNurbsCurveIndependent(cLarge3Span, ev.parameter)) <= expLargeMsTol);
    assert.ok(dist3(ev.pointMM, evalPlaneSurfaceIndependent(pLargeTilt, ev.planeUV[0], ev.planeUV[1])) <= expLargeMsTol);
  }
  validateCurveAffinePlaneIntersection(rLargeMs);

  // 4.8e5 mm coincident clip + convex loop clip scale check
  const pLargeFlat = mkPlane('p_4e5_flat', [0.5 * S, 0, S], [1, 0, 0], [0, 1, 0], 0.5 * S, 0.5 * S, [0, 1], [0, 1]);
  const cLargeCoinc = mkCurve(
    'c_4e5_coinc',
    2,
    [[-0.2 * S, 0, S], [0.5 * S, 0.9 * S, S], [0.7 * S, 0.1 * S, S], [1.2 * S, 0.2 * S, S]],
    [1, 3, 1, 1],
    [0, 0, 0, 0.5, 1, 1, 1],
  );
  const rLargeMsCoinc = intersectCurveWithAffinePlaneSurface(cLargeCoinc, pLargeFlat, {
    evaluationId: 'ev_4e5_co',
    derivedSpanIds: ['cs0', 'cs1'],
    pointEventIds: ['ce0', 'ce1', 'ce2', 'ce3'],
  });
  const rLargeClip = clipCurvePlaneCoincidentIntervals(rLargeMsCoinc, {
    evaluationId: 'ev_4e5_clip',
    spanBindingIds: ['csb0', 'csb1'],
    pieceIds: ['cp0', 'cp1'],
    pieceBindingIds: ['cpb0', 'cpb1'],
    contactIds: ['ct0', 'ct1', 'ct2', 'ct3'],
  });
  const expLargeClipTol = expectedLinearTolMM(cLargeCoinc.controlPoints, pLargeFlat.controlPoints.flat());
  assert.ok(Math.abs(expLargeClipTol - 4.8e-6) < 1e-18);
  assert.equal(rLargeClip.report.numericPolicy.pointBindingComparisonMM, expLargeClipTol);
  validateCurvePlaneCoincidentClip(rLargeClip);

  const vertsLarge = [[0.1 * S, -0.4 * S, S], [0.9 * S, -0.4 * S, S], [0.9 * S, 0.4 * S, S], [0.1 * S, 0.4 * S, S]];
  const loopLarge = {
    id: 'lp_4e5',
    edges: vertsLarge.map((v, i) => mkCurve(`ll_e${i}`, 1, [v, vertsLarge[(i + 1) % 4]], [1, 1], [0, 0, 1, 1])),
  };
  const rLargeLoop = clipCurveWithConvexLineLoop(cLargeCoinc, loopLarge, pLargeFlat, {
    evaluationId: 'ev_4e5_lp',
    resultIdPrefix: 'lp4e5',
  });
  assert.equal(rLargeLoop.report.numericPolicy.pointBindingComparisonMM, expLargeClipTol);
  validateConvexLineLoopClip(rLargeLoop);

  // Beyond 1e6 mm geometryCoordinateAbs cleanly refused
  const cOutRange = mkCurve('c_1e6_plus', 1, [[1.1e6, 0, -1], [1.1e6, 0, 1]], [1, 1], [0, 0, 1, 1]);
  assert.throws(() => intersectBezierCurveWithAffinePlaneSurface(cOutRange, pFace, { evaluationId: 'ev_oor', pointEventIds: ['e0'] }));
});

// ---------------------------------------------------------------------------
// Suite 4: Surface-Surface (#6) Linkage & Conserved Profile Holds
// ---------------------------------------------------------------------------

test('BREP02 boundary: curved surfaces, degree>=4, non-planar curve-curve held out; #6 SSI linked via SurfaceIntersectionError', () => {
  const plane = mkPlane('pl_b', [0, 0, 0], [1, 0, 0], [0, 1, 0], 50, 50);

  // 1. Curved non-affine surface refused by all curve-affine-plane solvers (general CSI hold)
  const curvedSurf = {
    kind: 'surface',
    id: 'surf_curved',
    degreeU: 2,
    degreeV: 1,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[-10, -10, 0], [-10, 10, 0]],
      [[0, -10, 5], [0, 10, 5]],
      [[10, -10, 0], [10, 10, 0]],
    ],
    weights: [[1, 1], [1, 1], [1, 1]],
  };
  const lineCross = mkCurve('c_l', 1, [[0, 0, -5], [0, 0, 10]], [1, 1], [0, 0, 1, 1]);
  assert.throws(() => intersectBezierCurveWithAffinePlaneSurface(lineCross, curvedSurf, { evaluationId: 'ev_cs1', pointEventIds: ['e0'] }), /degree|affine/i);
  assert.throws(
    () => intersectCubicBezierCurveWithAffinePlaneSurface(mkCurve('c_3l', 3, [[0, 0, -5], [0, 0, 0], [0, 0, 5], [0, 0, 10]], [1, 1, 1, 1], [0, 0, 0, 0, 1, 1, 1, 1]), curvedSurf, { evaluationId: 'ev_cs2', pointEventIds: ['e0'] }),
    err => err instanceof CubicCurveAffinePlaneIntersectionError,
  );
  assert.throws(() => intersectCurveWithAffinePlaneSurface(lineCross, curvedSurf, { evaluationId: 'ev_cs3', derivedSpanIds: ['s0'], pointEventIds: ['e0'] }), /degree|affine/i);

  // 2. Degree >= 4 curve held out of bounded degree 1..3 profile
  const deg4 = mkCurve('c_d4', 4, [[0, 0, -5], [1, 0, -1], [2, 0, 0], [3, 0, 2], [4, 0, 5]], [1, 1, 1, 1, 1], [0, 0, 0, 0, 0, 1, 1, 1, 1, 1]);
  assert.throws(() => intersectCurveWithAffinePlaneSurface(deg4, plane, { evaluationId: 'ev_d4', derivedSpanIds: ['s0'], pointEventIds: ['e0'] }));
  assert.throws(() => intersectCurveWideWithAffinePlaneSurface(deg4, plane, { evaluationId: 'ev_wd4', resultIdPrefix: 'd4', pointEventIds: ['e0'] }), err => err instanceof WideCurveAffinePlaneIntersectionError);

  // 3. Surface-surface intersection dependency linked to #6:
  // General curved SSI where marching/loop bounds are outside BREP02 raises typed SurfaceIntersectionError
  const patchA = {
    box: [[-5, -5], [5, 5]],
    at: ([u, v]) => [u, v, 0],
  };
  const patchB = {
    box: [[-5, -5], [5, 5]],
    at: ([u, v]) => [u, 0, v],
  };
  assert.throws(
    () => intersectPatches(patchA, patchB, { step: 0.25, tolerance: 1e-7, grid: 8, budget: 1 }),
    err => err instanceof SurfaceIntersectionError && err instanceof BarocssError && err.code === 'SURFACE_INTERSECTION',
  );
});
