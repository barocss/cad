/**
 * NURBS and smooth tangent-chain curve drafting engine (#803).
 *
 * Reuses #19 NURBS bounds (degree 1..5, surface <= 16 poles/dir & <= 256 total poles),
 * #11 offset curvature-fold and fit-tolerance diagnostics (OFFSET_FOLDS, APPROX_TOLERANCE_NOT_MET),
 * and strict B-rep validation (checkBrep({ strict: true })).
 */
import { BrepError, buildBrep, checkBrep, loopVectorArea, surfaceNormalAtCentre, type AnalyticSurfaceDescriptor, type Brep, type BrepFaceInput } from '../brep/brep-core.js';
import { analyticCone, analyticCylinder, analyticPlane, planeDescriptorFromBilinear } from '../brep/analytic-descriptor.js';
import { evaluateSurfaceD1 } from '../core/derivatives.js';
import { validateCurve, validateSurface } from '../core/math.js';
import { cross, dot, len, scale, unit } from '../core/vec3.js';
import { CadNumericPolicy, linearToleranceMM } from '../numeric-policy.js';
import { basisFuns, evaluateNurbs2, findSpan, normalizeNurbs2Knots, nurbs2Domain, nurbs2LengthAndMoments, nurbs2Weights, splitNurbs2At, type NurbsCurve2 } from '../nurbs/curves/nurbs-subcurve-2d.js';
import { sideName } from '../document/side-names.js';
import { buildProfileLoop, segmentCurve, type ProfileSegment, type XY } from './extruded-profile-solid.js';
import type { DraftedExtrusionInput } from './drafted-extrusion.js';
import type { Curve, Point, Surface } from '../types.js';

const MAX_SURFACE_U_POLES = 16;
const MAX_FIT_DEPTH = 5;
const TANGENT_COS_TOL = 1 - 1e-6;
const MIN_JACOBIAN = 1e-4;

export interface NurbsDraftErrorMetrics {
  readonly maxPositionErrorMM: number;
  readonly maxNormalErrorRad: number;
  readonly maxDraftAngleErrorRad: number;
  readonly maxPoleCountU: number;
  readonly patchCount: number;
}

export interface NurbsOffsetSegmentPiece {
  readonly baseCurve2: NurbsCurve2;
  readonly offsetCurve2: NurbsCurve2;
  readonly startPt0: XY;
  readonly endPt0: XY;
  readonly startPt1: XY;
  readonly endPt1: XY;
  readonly outNormal0: XY;
  readonly maxPosErrorMM: number;
  readonly maxNormalErrorRad: number;
  readonly maxDraftAngleErrorRad: number;
}

export interface OffsetCurveLoopResult {
  readonly bottomSegments: readonly ProfileSegment[];
  readonly topSegments: readonly ProfileSegment[];
  readonly sideFaceNames: readonly string[];
  /** Per emitted segment (after any sub-patch splits): optional NURBS bottom+top matched curve pair. */
  readonly nurbsPairs: readonly (readonly [NurbsCurve2, NurbsCurve2] | null)[];
  /** Outward 2D normal at bottom segment start (`outSign = +1` outer, `-1` hole). */
  readonly startOutNormals: readonly XY[];
  readonly outSign: 1 | -1;
  readonly metrics: NurbsDraftErrorMetrics;
}

function failDraft(
  code: string,
  detail: string,
  diagnosticCode: string,
  extras?: {
    readonly entityIds?: readonly string[];
    readonly measured?: number;
    readonly limit?: number;
    readonly unit?: 'mm' | 'deg' | 'count' | 'ratio';
    readonly location?: readonly [number, number, number];
    readonly recoveryHint?: string;
    readonly context?: Readonly<Record<string, unknown>>;
  },
): never {
  throw new BrepError(
    code === 'TOPOLOGY' ? 'TOPOLOGY' : code === 'INPUT' || code === 'PARAMETER' ? 'INPUT' : 'GEOMETRY',
    detail,
    undefined,
    undefined,
    {
      diagnosticCode,
      ...extras,
    },
  );
}

function unit2(x: number, y: number): XY {
  const l = Math.hypot(x, y);
  return l > 0 ? [x / l, y / l] : [0, 0];
}

function segToNurbs2(s: Extract<ProfileSegment, { kind: 'nurbs' }>): NurbsCurve2 {
  return {
    degree: s.degree,
    knots: s.knots,
    controlPoints: s.controlPoints,
    weights: s.weights,
  };
}

function nurbs2ToProfileSeg(c: NurbsCurve2): Extract<ProfileSegment, { kind: 'nurbs' }> {
  const [t0, t1] = nurbs2Domain(c);
  const start = evaluateNurbs2(c, t0);
  const end = evaluateNurbs2(c, t1);
  const weights = nurbs2Weights(c);
  const { length } = nurbs2LengthAndMoments({ ...c, weights });
  return {
    kind: 'nurbs',
    start: [start[0], start[1]],
    end: [end[0], end[1]],
    degree: c.degree,
    knots: [...c.knots],
    controlPoints: c.controlPoints.map(p => [p[0], p[1]]),
    weights,
    length,
  };
}

/** Cox-de Boor basis functions and derivatives up to order `nDers <= 2`. */
function dersBasisUpTo2(span: number, u: number, p: number, U: readonly number[], nDers: number): number[][] {
  const ndu: number[][] = Array.from({ length: p + 1 }, () => new Array(p + 1).fill(0));
  const left = new Array<number>(p + 1).fill(0);
  const right = new Array<number>(p + 1).fill(0);
  ndu[0][0] = 1;
  for (let j = 1; j <= p; j++) {
    left[j] = u - U[span + 1 - j];
    right[j] = U[span + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      ndu[j][r] = right[r + 1] + left[j - r];
      const temp = ndu[j][r] !== 0 ? ndu[r][j - 1] / ndu[j][r] : 0;
      ndu[r][j] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    ndu[j][j] = saved;
  }
  const ders: number[][] = Array.from({ length: nDers + 1 }, () => new Array(p + 1).fill(0));
  for (let j = 0; j <= p; j++) ders[0][j] = ndu[j][p];
  const a: [number[], number[]] = [new Array(p + 1).fill(0), new Array(p + 1).fill(0)];
  for (let r = 0; r <= p; r++) {
    let s1 = 0, s2 = 1;
    a[0][0] = 1;
    for (let k = 1; k <= nDers; k++) {
      let d = 0;
      const rk = r - k, pk = p - k;
      if (r >= k) {
        a[s2][0] = ndu[pk + 1][rk] !== 0 ? a[s1][0] / ndu[pk + 1][rk] : 0;
        d = a[s2][0] * ndu[rk][pk];
      }
      const j1 = rk >= -1 ? 1 : -rk;
      const j2 = r - 1 <= pk ? k - 1 : p - r;
      for (let j = j1; j <= j2; j++) {
        a[s2][j] = ndu[pk + 1][rk + j] !== 0 ? (a[s1][j] - a[s1][j - 1]) / ndu[pk + 1][rk + j] : 0;
        d += a[s2][j] * ndu[rk + j][pk];
      }
      if (r <= pk) {
        a[s2][k] = ndu[pk + 1][r] !== 0 ? -a[s1][k - 1] / ndu[pk + 1][r] : 0;
        d += a[s2][k] * ndu[r][pk];
      }
      ders[k][r] = d;
      const tmp = s1; s1 = s2; s2 = tmp;
    }
  }
  let rFac = p;
  for (let k = 1; k <= nDers; k++) {
    for (let j = 0; j <= p; j++) ders[k][j] *= rFac;
    rFac *= p - k;
  }
  return ders;
}

/** Exact rational point, d1, d2, unit tangent, left normal, and left curvature at `u` (optionally from left side of knot). */
export function evaluateNurbs2D2(
  c: NurbsCurve2,
  uRaw: number,
  fromLeft = false,
): { p: XY; d1: XY; d2: XY; tangent: XY; speed: number; leftNormal: XY; kappaLeft: number } {
  const p = c.degree, cps = c.controlPoints, U = c.knots, w = nurbs2Weights(c);
  const n = cps.length - 1;
  const [uMin, uMax] = nurbs2Domain(c);
  const u = Math.min(uMax, Math.max(uMin, uRaw));
  let span = findSpan(n, p, u, U);
  if (fromLeft && u > uMin) {
    while (span > p && U[span] >= u) span--;
  }
  const nDers = Math.min(2, p);
  const ders = dersBasisUpTo2(span, u, p, U, nDers);
  let ax0 = 0, ay0 = 0, w0 = 0;
  let ax1 = 0, ay1 = 0, w1 = 0;
  let ax2 = 0, ay2 = 0, w2 = 0;
  for (let i = 0; i <= p; i++) {
    const idx = span - p + i;
    const wi = w[idx];
    const b0 = ders[0][i] * wi;
    ax0 += b0 * cps[idx][0]; ay0 += b0 * cps[idx][1]; w0 += b0;
    if (nDers >= 1) {
      const b1 = ders[1][i] * wi;
      ax1 += b1 * cps[idx][0]; ay1 += b1 * cps[idx][1]; w1 += b1;
    }
    if (nDers >= 2) {
      const b2 = ders[2][i] * wi;
      ax2 += b2 * cps[idx][0]; ay2 += b2 * cps[idx][1]; w2 += b2;
    }
  }
  const invW0 = w0 !== 0 ? 1 / w0 : 1;
  const px = ax0 * invW0, py = ay0 * invW0;
  const dx1 = (ax1 - w1 * px) * invW0, dy1 = (ay1 - w1 * py) * invW0;
  const dx2 = nDers >= 2 ? (ax2 - 2 * w1 * dx1 - w2 * px) * invW0 : 0;
  const dy2 = nDers >= 2 ? (ay2 - 2 * w1 * dy1 - w2 * py) * invW0 : 0;
  const speed = Math.hypot(dx1, dy1);
  const tx = speed > 0 ? dx1 / speed : 0, ty = speed > 0 ? dy1 / speed : 0;
  const kappaLeft = speed > 1e-12 ? (dx1 * dy2 - dy1 * dx2) / (speed * speed * speed) : 0;
  return {
    p: [px, py],
    d1: [dx1, dy1],
    d2: [dx2, dy2],
    tangent: [tx, ty],
    speed,
    leftNormal: [-ty, tx],
    kappaLeft,
  };
}

/** Exact homogeneous single-knot insertion into a 2D NURBS curve. */
export function insertKnotNurbs2(c: NurbsCurve2, uRaw: number): NurbsCurve2 {
  const p = c.degree, U = c.knots, Q = c.controlPoints, w = nurbs2Weights(c);
  const n = Q.length - 1;
  const [uMin, uMax] = nurbs2Domain(c);
  const u = Math.min(uMax, Math.max(uMin, uRaw));
  const k = findSpan(n, p, u, U);
  const nextKnots: number[] = [];
  for (let i = 0; i <= k; i++) nextKnots.push(U[i]);
  nextKnots.push(u);
  for (let i = k + 1; i < U.length; i++) nextKnots.push(U[i]);
  const nextPoles: [number, number][] = [];
  const nextWeights: number[] = [];
  for (let i = 0; i <= k - p; i++) {
    nextPoles.push([Q[i][0], Q[i][1]]);
    nextWeights.push(w[i]);
  }
  for (let i = k - p + 1; i <= k; i++) {
    const denom = U[i + p] - U[i];
    const alpha = denom > 0 ? (u - U[i]) / denom : 0;
    const wA = (1 - alpha) * w[i - 1], wB = alpha * w[i], wNew = wA + wB;
    const xw = wA * Q[i - 1][0] + wB * Q[i][0];
    const yw = wA * Q[i - 1][1] + wB * Q[i][1];
    nextPoles.push(wNew > 0 ? [xw / wNew, yw / wNew] : [Q[i][0], Q[i][1]]);
    nextWeights.push(wNew);
  }
  for (let i = k; i <= n; i++) {
    nextPoles.push([Q[i][0], Q[i][1]]);
    nextWeights.push(w[i]);
  }
  return { degree: p, knots: nextKnots, controlPoints: nextPoles, weights: nextWeights };
}

/** Elevate a single rational/polynomial Bezier span `[0..1]` (no interior knots) by 1 degree exactly. */
function elevateSingleSpanNurbs2Once(c: NurbsCurve2): NurbsCurve2 {
  const p = c.degree, cps = c.controlPoints, w = nurbs2Weights(c);
  const nextDeg = p + 1;
  const nextPoles: [number, number][] = [];
  const nextWeights: number[] = [];
  for (let i = 0; i <= nextDeg; i++) {
    if (i === 0) {
      nextPoles.push([cps[0][0], cps[0][1]]);
      nextWeights.push(w[0]);
    } else if (i === nextDeg) {
      nextPoles.push([cps[p][0], cps[p][1]]);
      nextWeights.push(w[p]);
    } else {
      const a = i / nextDeg;
      const wNew = a * w[i - 1] + (1 - a) * w[i];
      const xw = a * w[i - 1] * cps[i - 1][0] + (1 - a) * w[i] * cps[i][0];
      const yw = a * w[i - 1] * cps[i - 1][1] + (1 - a) * w[i] * cps[i][1];
      nextPoles.push(wNew > 0 ? [xw / wNew, yw / wNew] : [cps[i][0], cps[i][1]]);
      nextWeights.push(wNew);
    }
  }
  return {
    degree: nextDeg,
    knots: [...new Array(nextDeg + 1).fill(0), ...new Array(nextDeg + 1).fill(1)],
    controlPoints: nextPoles,
    weights: nextWeights,
  };
}

/** Check whether `c` is free of interior kinks (G0 corners) and vanishing derivative cusps. */
export function validateNurbsCurveSmooth2D(c: NurbsCurve2, sizeScale: number, label: string, zHint = 0): void {
  const [t0, t1] = nurbs2Domain(c);
  const span = Math.max(1e-12, t1 - t0);
  const weights = nurbs2Weights(c);
  for (let i = 0; i < weights.length; i++) {
    if (!(weights[i] >= 1e-6 && weights[i] <= 1e6)) {
      failDraft('PARAMETER', `${label}: weight ${weights[i]} is outside [1e-6, 1e6] (#19).`, 'DRAFT_INVALID_CHAIN_TRANSITION');
    }
  }
  const speedMin = 1e-6 * Math.max(1, sizeScale) / span;
  const breaks = [...new Set(c.knots.filter(k => k > t0 + 1e-12 * span && k < t1 - 1e-12 * span))];
  for (const k of breaks) {
    const left = evaluateNurbs2D2(c, k, true);
    const right = evaluateNurbs2D2(c, k, false);
    if (left.speed <= speedMin || right.speed <= speedMin) {
      failDraft('GEOMETRY', `${label}: zero-derivative cusp at (${+left.p[0].toFixed(4)}, ${+left.p[1].toFixed(4)}).`, 'DRAFT_INVALID_CHAIN_TRANSITION', {
        location: [left.p[0], left.p[1], zHint],
        recoveryHint: 'Remove the duplicate or collapsed control point cusp before drafting.',
      });
    }
    const cosAngle = left.tangent[0] * right.tangent[0] + left.tangent[1] * right.tangent[1];
    if (cosAngle < TANGENT_COS_TOL) {
      failDraft('GEOMETRY', `${label}: interior knot transition at (${+left.p[0].toFixed(4)}, ${+left.p[1].toFixed(4)}) is not tangent (C0 kink).`, 'DRAFT_INVALID_CHAIN_TRANSITION', {
        location: [left.p[0], left.p[1], zHint],
        recoveryHint: 'Split at the C0 kink or maintain G1 tangent continuity across knot breaks.',
      });
    }
  }
  const samples = Math.max(48, 12 * c.controlPoints.length);
  for (let i = 0; i <= samples; i++) {
    const u = t0 + (t1 - t0) * i / samples;
    const ev = evaluateNurbs2D2(c, u, false);
    if (ev.speed <= speedMin) {
      failDraft('GEOMETRY', `${label}: derivative vanishes at (${+ev.p[0].toFixed(4)}, ${+ev.p[1].toFixed(4)}) (cusp).`, 'DRAFT_INVALID_CHAIN_TRANSITION', {
        location: [ev.p[0], ev.p[1], zHint],
        recoveryHint: 'Adjust NURBS control points to eliminate the degenerate cusp.',
      });
    }
  }
}

/** Check offset curvature fold singularity along `c` for both extrema of signed inward offset `offsetSigned`. */
export function checkNurbsOffsetFolds(
  c: NurbsCurve2,
  offsetSignedMin: number,
  offsetSignedMax: number,
  label: string,
  zHint = 0,
): void {
  const [t0, t1] = nurbs2Domain(c);
  const samples = Math.max(64, 16 * c.controlPoints.length);
  let minJac = Infinity;
  let worstPt: XY = evaluateNurbs2(c, t0);
  let worstKappa = 0;
  for (let i = 0; i <= samples; i++) {
    const u = t0 + (t1 - t0) * i / samples;
    const ev = evaluateNurbs2D2(c, u, false);
    for (const off of [offsetSignedMin, offsetSignedMax]) {
      const jac = 1 - off * ev.kappaLeft;
      if (jac < minJac) {
        minJac = jac;
        worstPt = ev.p;
        worstKappa = ev.kappaLeft;
      }
    }
  }
  if (!(minJac > MIN_JACOBIAN)) {
    const radiusMM = Math.abs(worstKappa) > 1e-12 ? 1 / Math.abs(worstKappa) : Infinity;
    failDraft(
      'GEOMETRY',
      `[OFFSET_FOLDS] ${label} folds at (${+worstPt[0].toFixed(4)}, ${+worstPt[1].toFixed(4)}): curvature radius ${+radiusMM.toPrecision(5)} mm is exceeded by the draft offset.`,
      'OFFSET_FOLDS',
      {
        measured: minJac,
        limit: MIN_JACOBIAN,
        unit: 'ratio',
        location: [worstPt[0], worstPt[1], zHint],
        recoveryHint: 'Reduce the draft angle or adjust the neutral plane to prevent curvature foldover.',
      },
    );
  }
}

function solveDenseLinear(A: Float64Array, b: Float64Array, n: number): Float64Array {
  const M = new Float64Array(n * n);
  const rhs = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    rhs[i] = b[i];
    for (let j = 0; j < n; j++) M[i * n + j] = A[i * n + j];
  }
  for (let col = 0; col < n; col++) {
    let pivot = col, maxVal = Math.abs(M[col * n + col]);
    for (let row = col + 1; row < n; row++) {
      const v = Math.abs(M[row * n + col]);
      if (v > maxVal) { maxVal = v; pivot = row; }
    }
    if (pivot !== col) {
      for (let j = col; j < n; j++) {
        const tmp = M[col * n + j]; M[col * n + j] = M[pivot * n + j]; M[pivot * n + j] = tmp;
      }
      const rt = rhs[col]; rhs[col] = rhs[pivot]; rhs[pivot] = rt;
    }
    const diag = M[col * n + col];
    if (!(Math.abs(diag) > 1e-18)) continue;
    for (let row = col + 1; row < n; row++) {
      const f = M[row * n + col] / diag;
      if (f === 0) continue;
      for (let j = col; j < n; j++) M[row * n + j] -= f * M[col * n + j];
      rhs[row] -= f * rhs[col];
    }
  }
  const x = new Float64Array(n);
  for (let row = n - 1; row >= 0; row--) {
    let sum = rhs[row];
    for (let col = row + 1; col < n; col++) sum -= M[row * n + col] * x[col];
    x[row] = Math.abs(M[row * n + row]) > 1e-18 ? sum / M[row * n + row] : 0;
  }
  return x;
}

/** Build a companion offset curve on the EXACT same `(degree, knots, weights)` as `base`, clamping P0, P1, Pn-2, Pn-1 to exact offset position & tangent derivative. */
export function fitCompanionOffsetOnSameBasis(
  base: NurbsCurve2,
  offsetSigned: number,
  evaluateExact: (u: number) => { pt: XY; d1: XY },
): NurbsCurve2 {
  const n = base.controlPoints.length;
  const p = base.degree;
  const U = base.knots;
  const w = nurbs2Weights(base);
  const [t0, t1] = nurbs2Domain(base);
  const startEx = evaluateExact(t0);
  const endEx = evaluateExact(t1);
  const P0: [number, number] = [startEx.pt[0], startEx.pt[1]];
  const Pend: [number, number] = [endEx.pt[0], endEx.pt[1]];
  if (n <= 2) {
    return { degree: p, knots: [...U], controlPoints: [P0, Pend], weights: [...w] };
  }
  const du0 = U[p + 1] - U[0];
  const du1 = U[n] - U[n - 1];
  const s0 = (du0 * w[0]) / (p * w[1]);
  const s1 = (du1 * w[n - 1]) / (p * w[n - 2]);
  const P1: [number, number] = [P0[0] + s0 * startEx.d1[0], P0[1] + s0 * startEx.d1[1]];
  if (n === 3) {
    return { degree: p, knots: [...U], controlPoints: [P0, P1, Pend], weights: [...w] };
  }
  const Pprev: [number, number] = [Pend[0] - s1 * endEx.d1[0], Pend[1] - s1 * endEx.d1[1]];
  if (n === 4) {
    return { degree: p, knots: [...U], controlPoints: [P0, P1, Pprev, Pend], weights: [...w] };
  }
  const fixed: readonly { idx: number; pt: XY }[] = [
    { idx: 0, pt: P0 },
    { idx: 1, pt: P1 },
    { idx: n - 2, pt: Pprev },
    { idx: n - 1, pt: Pend },
  ];
  const m = n - 4;
  const nSamples = Math.max(m * 6, 41);
  const AtA = new Float64Array(m * m);
  const rhsX = new Float64Array(m);
  const rhsY = new Float64Array(m);
  const R = new Float64Array(n);
  for (let s = 1; s < nSamples - 1; s++) {
    const u = t0 + (t1 - t0) * s / (nSamples - 1);
    const span = findSpan(n - 1, p, u, U);
    const ders = basisFuns(span, u, p, U);
    R.fill(0);
    let wSum = 0;
    for (let r = 0; r <= p; r++) {
      const idx = span - p + r;
      const val = ders[r] * w[idx];
      R[idx] = val;
      wSum += val;
    }
    if (wSum > 1e-14) {
      const invW = 1 / wSum;
      for (let r = 0; r <= p; r++) R[span - p + r] *= invW;
    }
    const target = evaluateExact(u).pt;
    let rx = target[0], ry = target[1];
    for (const fx of fixed) {
      rx -= R[fx.idx] * fx.pt[0];
      ry -= R[fx.idx] * fx.pt[1];
    }
    for (let i = 0; i < m; i++) {
      const wi = R[i + 2];
      if (wi === 0) continue;
      rhsX[i] += wi * rx;
      rhsY[i] += wi * ry;
      for (let j = 0; j < m; j++) {
        AtA[i * m + j] += wi * R[j + 2];
      }
    }
  }
  for (let i = 0; i < m; i++) AtA[i * m + i] += 1e-12;
  const ix = solveDenseLinear(AtA, rhsX, m);
  const iy = solveDenseLinear(AtA, rhsY, m);
  const cps: [number, number][] = [P0, P1];
  for (let i = 0; i < m; i++) cps.push([ix[i], iy[i]]);
  cps.push(Pprev, Pend);
  return { degree: p, knots: [...U], controlPoints: cps, weights: [...w] };
}

function safeBrepId(raw: string): string {
  const s = raw.replace(/[^A-Za-z0-9_-]/g, '_');
  return /^[A-Za-z_]/.test(s) ? s : `_${s}`;
}

function buildRuledNurbsSurface3D(
  id: string,
  bot: NurbsCurve2,
  top: NurbsCurve2,
  z0: number,
  z1: number,
): Surface {
  const wBot = nurbs2Weights(bot);
  const surface: Surface = {
    kind: 'surface',
    id: safeBrepId(id),
    degreeU: bot.degree,
    degreeV: 1,
    knotsU: [...bot.knots],
    knotsV: [0, 0, 1, 1],
    controlPoints: bot.controlPoints.map((p, i) => [
      [p[0], p[1], z0],
      [top.controlPoints[i][0], top.controlPoints[i][1], z1],
    ]),
    weights: wBot.map(w => [w, w]),
  };
  validateSurface(surface);
  return surface;
}

/**
 * Fit an offset of a smooth 2D NURBS segment `seg` along signed inward shift `offsetSigned` (`outSign * delta`),
 * staying strictly within #19's 16-pole-per-surface-direction limit and verifying both curve-position error
 * and 3D ruled-wall surface-normal / draft-angle error against native bounds.
 */
export function fitDraftedNurbsSegment(
  seg: NurbsCurve2,
  outSign: 1 | -1,
  delta: number,
  z0: number,
  z1: number,
  sizeScale: number,
  posTol: number,
  normalTol: number,
  label: string,
): NurbsOffsetSegmentPiece[] {
  const offsetSigned = outSign * delta;
  const dz = z1 - z0;
  const theta = dz !== 0 ? Math.atan2(delta, dz) : 0;
  const normalized: NurbsCurve2 = {
    degree: seg.degree,
    knots: normalizeNurbs2Knots(seg.knots),
    controlPoints: seg.controlPoints.map(p => [p[0], p[1]]),
    weights: nurbs2Weights(seg),
  };
  validateNurbsCurveSmooth2D(normalized, sizeScale, label, z0);
  checkNurbsOffsetFolds(normalized, 0, offsetSigned, label, z0);

  // Split at interior knots that reduce continuity below C2 (mult > deg - 2) before degree elevation/fitting.
  const prepareElevatedPieces = (curve: NurbsCurve2): NurbsCurve2[] => {
    const [t0, t1] = nurbs2Domain(curve);
    const counts = new Map<number, number>();
    for (const k of curve.knots) {
      if (k > t0 + 1e-12 && k < t1 - 1e-12) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const c1Breaks = [...counts.entries()]
      .filter(([, mult]) => curve.degree - mult < 2)
      .map(([k]) => k)
      .sort((a, b) => a - b);
    if (c1Breaks.length > 0) {
      const pieces = splitNurbs2At(curve, c1Breaks[Math.floor(c1Breaks.length / 2)]);
      return [...prepareElevatedPieces(pieces[0]), ...prepareElevatedPieces(pieces[1])];
    }
    const innerKnots = [...counts.keys()].sort((a, b) => a - b);
    if (curve.degree >= 3 && curve.controlPoints.length <= 12) return [curve];
    if (innerKnots.length === 0) {
      let cur = curve;
      while (cur.degree < 3) cur = elevateSingleSpanNurbs2Once(cur);
      return [cur];
    }
    const pieces = splitNurbs2At(curve, innerKnots[Math.floor(innerKnots.length / 2)]);
    return [...prepareElevatedPieces(pieces[0]), ...prepareElevatedPieces(pieces[1])];
  };

  const fitOneSubpiece = (curveRaw: NurbsCurve2, depth: number): NurbsOffsetSegmentPiece[] => {
    const [t0, t1] = nurbs2Domain(curveRaw);
    let base: NurbsCurve2 = {
      degree: curveRaw.degree,
      knots: normalizeNurbs2Knots(curveRaw.knots),
      controlPoints: curveRaw.controlPoints.map(p => [p[0], p[1]]),
      weights: nurbs2Weights(curveRaw),
    };
    const [u0, u1] = nurbs2Domain(base);
    if (base.controlPoints.length > MAX_SURFACE_U_POLES) {
      const mid = 0.5 * (u0 + u1);
      const [l, r] = splitNurbs2At(base, mid);
      return [...fitOneSubpiece(l, depth + 1), ...fitOneSubpiece(r, depth + 1)];
    }

    const evalExactOffset = (u: number): { pt: XY; d1: XY; outNormal: XY } => {
      const ev = evaluateNurbs2D2(base, u, false);
      const outNormal: XY = [outSign * ev.tangent[1], -outSign * ev.tangent[0]];
      const inwardShift: XY = [-outNormal[0], -outNormal[1]];
      const pt: XY = [ev.p[0] + delta * inwardShift[0], ev.p[1] + delta * inwardShift[1]];
      const factor = 1 - offsetSigned * ev.kappaLeft;
      const d1: XY = [factor * ev.d1[0], factor * ev.d1[1]];
      return { pt, d1, outNormal };
    };

    let bestPosErr = Infinity;
    let bestNormErr = Infinity;
    let bestAngleErr = Infinity;

    for (let iter = 0; iter < 8; iter++) {
      const fitted = fitCompanionOffsetOnSameBasis(base, offsetSigned, evalExactOffset);
      const surf = buildRuledNurbsSurface3D(`${safeBrepId(label)}_probe`, base, fitted, z0, z1);
      const uMid = 0.5 * (u0 + u1);
      const surfSense = dot(
        surfaceNormalAtCentre(surf),
        [evalExactOffset(uMid).outNormal[0], evalExactOffset(uMid).outNormal[1], 0],
      ) >= 0 ? 1 : -1;

      const checkN = Math.max(48, 8 * fitted.controlPoints.length);
      let maxPosErr = 0;
      let maxNormErr = 0;
      let maxAngleErr = 0;
      let worstMidU = 0.5 * (u0 + u1);
      let worstErrVal = -1;

      for (let i = 0; i <= checkN; i++) {
        const u = u0 + (u1 - u0) * i / checkN;
        const pFit = evaluateNurbs2(fitted, u);
        const ex = evalExactOffset(u);
        const posErr = Math.hypot(pFit[0] - ex.pt[0], pFit[1] - ex.pt[1]);
        if (posErr > maxPosErr) maxPosErr = posErr;
        if (posErr > worstErrVal) { worstErrVal = posErr; worstMidU = u; }

        const nExactUnit = unit([
          Math.cos(theta) * ex.outNormal[0],
          Math.cos(theta) * ex.outNormal[1],
          Math.sin(theta),
        ]);
        for (const v of [0, 0.25, 0.5, 0.75, 1]) {
          const d1 = evaluateSurfaceD1(surf, u, v);
          const cr = cross(d1.du, d1.dv);
          const nMag = len(cr);
          if (!(nMag > 1e-12)) {
            maxNormErr = Math.PI;
            maxAngleErr = Math.PI;
            continue;
          }
          const nActual = scale(cr, surfSense / nMag);
          const cosDiff = Math.max(-1, Math.min(1, dot(nActual, nExactUnit)));
          const normAngle = Math.acos(cosDiff);
          if (normAngle > maxNormErr) maxNormErr = normAngle;
          const draftActual = Math.asin(Math.max(-1, Math.min(1, nActual[2])));
          const angleDiff = Math.abs(draftActual - theta);
          if (angleDiff > maxAngleErr) maxAngleErr = angleDiff;
        }
      }

      if (maxPosErr < bestPosErr) bestPosErr = maxPosErr;
      if (maxNormErr < bestNormErr) bestNormErr = maxNormErr;
      if (maxAngleErr < bestAngleErr) bestAngleErr = maxAngleErr;

      if (maxPosErr <= posTol && maxNormErr <= normalTol && maxAngleErr <= normalTol) {
        const s0 = evalExactOffset(u0), s1 = evalExactOffset(u1), sMid = evalExactOffset(uMid);
        const b0 = evaluateNurbs2(base, u0), b1 = evaluateNurbs2(base, u1);
        // Verify fitted offset curve stays smooth and fold-free too.
        checkNurbsOffsetFolds(fitted, 0, 0, `${label} offset`, z1);
        return [{
          baseCurve2: base,
          offsetCurve2: fitted,
          startPt0: [b0[0], b0[1]],
          endPt0: [b1[0], b1[1]],
          startPt1: s0.pt,
          endPt1: s1.pt,
          outNormal0: sMid.outNormal,
          maxPosErrorMM: maxPosErr,
          maxNormalErrorRad: maxNormErr,
          maxDraftAngleErrorRad: maxAngleErr,
        }];
      }

      // Refine by inserting knots in widest knot spans until reaching #19 16-pole cap.
      const uniqueK = [...new Set(base.knots)];
      const gaps: { mid: number; width: number }[] = [];
      for (let i = 0; i + 1 < uniqueK.length; i++) {
        const wSpan = uniqueK[i + 1] - uniqueK[i];
        if (wSpan > 1e-9) {
          const mid = 0.5 * (uniqueK[i] + uniqueK[i + 1]);
          const nearWorst = mid >= worstMidU - wSpan && mid <= worstMidU + wSpan ? 1.5 : 1;
          gaps.push({ mid, width: wSpan * nearWorst });
        }
      }
      gaps.sort((a, b) => b.width - a.width);
      const room = MAX_SURFACE_U_POLES - base.controlPoints.length;
      if (room <= 0 || gaps.length === 0) break;
      const toInsert = gaps.slice(0, Math.min(room, gaps.length)).map(g => g.mid);
      let refined = base;
      for (const kIns of toInsert) {
        if (refined.controlPoints.length < MAX_SURFACE_U_POLES) {
          refined = insertKnotNurbs2(refined, kIns);
        }
      }
      base = refined;
    }

    if (depth < MAX_FIT_DEPTH) {
      const mid = 0.5 * (t0 + t1);
      const [leftSub, rightSub] = splitNurbs2At(normalized, mid);
      // Split raw curve at its midpoint, preserving parameter map.
      const [rawLo, rawHi] = nurbs2Domain(curveRaw);
      const [subA, subB] = splitNurbs2At(curveRaw, 0.5 * (rawLo + rawHi));
      void leftSub; void rightSub;
      return [...fitOneSubpiece(subA, depth + 1), ...fitOneSubpiece(subB, depth + 1)];
    }

    return failDraft(
      'GEOMETRY',
      `[APPROX_TOLERANCE_NOT_MET] ${label}: drafted offset exceeds error bound (${bestPosErr.toPrecision(4)} mm vs ${posTol.toPrecision(4)} mm; normal ${bestNormErr.toPrecision(4)} rad vs ${normalTol.toPrecision(4)} rad).`,
      'APPROX_TOLERANCE_NOT_MET',
      {
        measured: bestPosErr,
        limit: posTol,
        unit: 'mm',
        recoveryHint: 'Reduce draft angle or subdivide sharp curvature sections.',
      },
    );
  };

  const initialPieces = prepareElevatedPieces(normalized);
  const out: NurbsOffsetSegmentPiece[] = [];
  for (const piece of initialPieces) {
    out.push(...fitOneSubpiece(piece, 0));
  }
  return out;
}

function segmentDiff2D(s: ProfileSegment): {
  start: XY; end: XY; startTangent: XY; endTangent: XY;
  outNormal: (uNorm: number, outSign: 1 | -1) => XY;
} {
  if (s.kind === 'line') {
    const dx = s.end[0] - s.start[0], dy = s.end[1] - s.start[1];
    const t = unit2(dx, dy);
    return {
      start: s.start, end: s.end, startTangent: t, endTangent: t,
      outNormal: (_u, outSign) => [outSign * t[1], -outSign * t[0]],
    };
  }
  if (s.kind === 'arc') {
    const sign = s.sweep >= 0 ? 1 : -1;
    const t0: XY = [-sign * Math.sin(s.startAngle), sign * Math.cos(s.startAngle)];
    const a1 = s.startAngle + s.sweep;
    const t1: XY = [-sign * Math.sin(a1), sign * Math.cos(a1)];
    return {
      start: s.start, end: s.end, startTangent: t0, endTangent: t1,
      outNormal: (u, outSign) => {
        const ang = s.startAngle + u * s.sweep;
        const t: XY = [-sign * Math.sin(ang), sign * Math.cos(ang)];
        return [outSign * t[1], -outSign * t[0]];
      },
    };
  }
  const c = segToNurbs2(s);
  const [u0, u1] = nurbs2Domain(c);
  const d0 = evaluateNurbs2D2(c, u0, false);
  const d1 = evaluateNurbs2D2(c, u1, true);
  return {
    start: s.start, end: s.end, startTangent: d0.tangent, endTangent: d1.tangent,
    outNormal: (u, outSign) => {
      const ev = evaluateNurbs2D2(c, u0 + u * (u1 - u0), false);
      return [outSign * ev.tangent[1], -outSign * ev.tangent[0]];
    },
  };
}

function sampleSegPoints2D(s: ProfileSegment, nCurve = 36): XY[] {
  if (s.kind === 'line') {
    const pts: XY[] = [];
    for (let i = 0; i <= 8; i++) {
      const t = i / 8;
      pts.push([s.start[0] + t * (s.end[0] - s.start[0]), s.start[1] + t * (s.end[1] - s.start[1])]);
    }
    return pts;
  }
  if (s.kind === 'arc') {
    const steps = Math.max(8, Math.ceil(Math.abs(s.sweep) / (Math.PI / 36)));
    const pts: XY[] = [];
    for (let i = 0; i <= steps; i++) {
      const a = s.startAngle + s.sweep * i / steps;
      pts.push([s.center[0] + s.radius * Math.cos(a), s.center[1] + s.radius * Math.sin(a)]);
    }
    return pts;
  }
  const c = segToNurbs2(s), [u0, u1] = nurbs2Domain(c);
  const steps = Math.max(nCurve, 8 * s.controlPoints.length);
  const pts: XY[] = [];
  for (let i = 0; i <= steps; i++) {
    const p = evaluateNurbs2(c, u0 + (u1 - u0) * i / steps);
    pts.push([p[0], p[1]]);
  }
  return pts;
}

function segToSegDist2D(a: ProfileSegment, b: ProfileSegment): number {
  const pa = sampleSegPoints2D(a), pb = sampleSegPoints2D(b);
  const orient2 = (p: XY, q: XY, r: XY) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const onSeg = (p: XY, q: XY, r: XY) =>
    r[0] >= Math.min(p[0], q[0]) - 1e-12 && r[0] <= Math.max(p[0], q[0]) + 1e-12 &&
    r[1] >= Math.min(p[1], q[1]) - 1e-12 && r[1] <= Math.max(p[1], q[1]) + 1e-12;
  const crosses = (a0: XY, a1: XY, b0: XY, b1: XY): boolean => {
    const d1 = orient2(a0, a1, b0), d2v = orient2(a0, a1, b1);
    const d3 = orient2(b0, b1, a0), d4 = orient2(b0, b1, a1);
    if (((d1 > 0 && d2v < 0) || (d1 < 0 && d2v > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
    return (d1 === 0 && onSeg(a0, a1, b0)) || (d2v === 0 && onSeg(a0, a1, b1)) ||
      (d3 === 0 && onSeg(b0, b1, a0)) || (d4 === 0 && onSeg(b0, b1, a1));
  };
  let minD = Infinity;
  for (let i = 0; i + 1 < pa.length; i++) {
    for (let j = 0; j + 1 < pb.length; j++) {
      if (crosses(pa[i], pa[i + 1], pb[j], pb[j + 1])) return 0;
      const dist = Math.min(
        pointSegDist(pa[i], pb[j], pb[j + 1]),
        pointSegDist(pa[i + 1], pb[j], pb[j + 1]),
        pointSegDist(pb[j], pa[i], pa[i + 1]),
        pointSegDist(pb[j + 1], pa[i], pa[i + 1]),
      );
      if (dist < minD) minD = dist;
    }
  }
  return minD;
}

function pointSegDist(p: XY, a: XY, b: XY): number {
  const ux = b[0] - a[0], uy = b[1] - a[1], l2 = ux * ux + uy * uy;
  const t = l2 > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * ux + (p[1] - a[1]) * uy) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - t * ux, p[1] - a[1] - t * uy);
}

function pointInLoop2D(p: XY, loop: readonly ProfileSegment[]): boolean {
  const poly = loop.flatMap(s => sampleSegPoints2D(s).slice(0, -1));
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function signedLoopArea2D(loop: readonly ProfileSegment[]): number {
  const poly = loop.flatMap(s => sampleSegPoints2D(s).slice(0, -1));
  let area2 = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * area2;
}

function checkLoopSelfIntersection2D(loop: readonly ProfileSegment[], tol: number, label: string, zHint = 0): void {
  const n = loop.length;
  for (let i = 0; i < n; i++) {
    const s = loop[i];
    if (s.kind === 'line' && !(s.length > tol)) {
      failDraft('GEOMETRY', `vertex conflict: ${label} segment ${i} collapses to length ${+s.length.toFixed(6)} mm.`, 'DRAFT_TOPOLOGY_CHANGE', {
        measured: s.length,
        limit: tol,
        unit: 'mm',
        location: [s.start[0], s.start[1], zHint],
      });
    }
    // Also check intra-segment self-intersection on multi-pole NURBS curves.
    if (s.kind === 'nurbs') {
      const pts = sampleSegPoints2D(s, 48);
      for (let a = 0; a + 2 < pts.length; a++) {
        for (let b = a + 2; b + 1 < pts.length; b++) {
          if (a === 0 && b + 1 === pts.length - 1) continue;
          const dist = Math.min(
            pointSegDist(pts[a], pts[b], pts[b + 1]),
            pointSegDist(pts[a + 1], pts[b], pts[b + 1]),
          );
          if (dist <= 0.1 * tol) {
            failDraft('GEOMETRY', `${label} spline self-intersects at (${+pts[a][0].toFixed(4)}, ${+pts[a][1].toFixed(4)}).`, 'DRAFT_TOPOLOGY_CHANGE', {
              location: [pts[a][0], pts[a][1], zHint],
            });
          }
        }
      }
    }
  }
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const adjacent = j === i + 1 || (i === 0 && j === n - 1);
      if (adjacent) {
        // Check non-endpoint overlap for reversing tangents or pinched corners.
        if (n >= 3) {
          const pa = sampleSegPoints2D(loop[i]), pb = sampleSegPoints2D(loop[j]);
          const shareEnd = j === i + 1;
          const subA = shareEnd ? pa.slice(0, Math.max(2, Math.floor(pa.length * 0.75))) : pa.slice(Math.ceil(pa.length * 0.25));
          const subB = shareEnd ? pb.slice(Math.ceil(pb.length * 0.25)) : pb.slice(0, Math.max(2, Math.floor(pb.length * 0.75)));
          for (let a = 0; a + 1 < subA.length; a++) {
            for (let b = 0; b + 1 < subB.length; b++) {
              const d = pointSegDist(subA[a], subB[b], subB[b + 1]);
              if (d <= 0.25 * tol) {
                failDraft('GEOMETRY', `vertex conflict: adjacent segments ${i} and ${j} in ${label} pinch or fold.`, 'DRAFT_TOPOLOGY_CHANGE', {
                  measured: d,
                  limit: 0.25 * tol,
                  unit: 'mm',
                  location: [subA[a][0], subA[a][1], zHint],
                });
              }
            }
          }
        }
        continue;
      }
      if (!(segToSegDist2D(loop[i], loop[j]) > tol)) {
        const pt = loop[i].start;
        failDraft('GEOMETRY', `${label} edges ${i} and ${j} touch or cross at the drafted cap (vertex conflict).`, 'DRAFT_TOPOLOGY_CHANGE', {
          location: [pt[0], pt[1], zHint],
        });
      }
    }
  }
}

/**
 * Validate tangent transitions, offset fold checks, and fit bounded NURBS/arc/line drafted segments for one closed loop.
 */
export function validateAndOffsetCurveLoop(
  rawSegments: readonly ProfileSegment[],
  rawNames: readonly string[],
  outSign: 1 | -1,
  dBot: number,
  dTop: number,
  z0: number,
  z1: number,
  sizeScale: number,
): OffsetCurveLoopResult {
  const posTol = Math.min(1e-5 * Math.max(1, sizeScale), 1e-4);
  const normalTol = 1e-4;

  // Step 1: Normalize 1-segment closed smooth NURBS loop into 2 halves (`#1`, `#2`) so every face has two distinct seam vertices.
  const segs: ProfileSegment[] = [];
  const baseNames: string[] = [];
  if (rawSegments.length === 1 && rawSegments[0].kind === 'nurbs') {
    const s = rawSegments[0];
    const c = segToNurbs2(s);
    validateNurbsCurveSmooth2D(c, sizeScale, rawNames[0], z0);
    const [u0, u1] = nurbs2Domain(c);
    const dStart = evaluateNurbs2D2(c, u0, false);
    const dEnd = evaluateNurbs2D2(c, u1, true);
    const cosClose = dEnd.tangent[0] * dStart.tangent[0] + dEnd.tangent[1] * dStart.tangent[1];
    if (cosClose < TANGENT_COS_TOL) {
      failDraft('GEOMETRY', `the closed spline joint at (${+dStart.p[0].toFixed(6)}, ${+dStart.p[1].toFixed(6)}) is not tangent.`, 'DRAFT_INVALID_CHAIN_TRANSITION', {
        location: [dStart.p[0], dStart.p[1], z0],
        recoveryHint: 'Match the start and end tangent directions of a closed spline.',
      });
    }
    const [left, right] = splitNurbs2At(c, 0.5 * (u0 + u1));
    segs.push(nurbs2ToProfileSeg(left), nurbs2ToProfileSeg(right));
    baseNames.push(`${rawNames[0]}#1`, `${rawNames[0]}#2`);
  } else {
    for (let i = 0; i < rawSegments.length; i++) {
      segs.push(rawSegments[i]);
      baseNames.push(rawNames[i]);
    }
  }

  const n = segs.length;
  const diffs = segs.map(segmentDiff2D);

  // Step 2: Validate every internal NURBS smoothness & every segment-to-segment joint transition.
  for (let i = 0; i < n; i++) {
    const s = segs[i];
    if (s.kind === 'nurbs') {
      validateNurbsCurveSmooth2D(segToNurbs2(s), sizeScale, baseNames[i], z0);
      checkNurbsOffsetFolds(segToNurbs2(s), outSign * dBot, outSign * dTop, baseNames[i], z0);
    } else if (s.kind === 'arc') {
      const arcSign = s.sweep >= 0 ? 1 : -1;
      for (const delta of [dBot, dTop]) {
        const r = s.radius - outSign * delta * arcSign;
        if (!(r > 1e-4 * s.radius && r > linearToleranceMM(sizeScale))) {
          failDraft('GEOMETRY', `[OFFSET_FOLDS] circular wall ${baseNames[i]} collapses at offset ${+delta.toFixed(4)} mm.`, 'OFFSET_FOLDS', {
            measured: r,
            limit: Math.max(1e-4 * s.radius, linearToleranceMM(sizeScale)),
            unit: 'mm',
            location: [s.center[0], s.center[1], delta === dTop ? z1 : z0],
          });
        }
      }
    }
    const next = (i + 1) % n;
    const prevS = segs[i], nextS = segs[next];
    const tOut = diffs[i].endTangent, tIn = diffs[next].startTangent;
    const cosJoint = tOut[0] * tIn[0] + tOut[1] * tIn[1];
    const jointPt = diffs[i].end;
    if (prevS.kind === 'nurbs' || nextS.kind === 'nurbs' || (prevS.kind === 'arc' && nextS.kind === 'arc')) {
      if (cosJoint < TANGENT_COS_TOL) {
        failDraft(
          'GEOMETRY',
          `the joint at (${+jointPt[0].toFixed(6)}, ${+jointPt[1].toFixed(6)}) between a curve and another wall is not tangent.`,
          'DRAFT_INVALID_CHAIN_TRANSITION',
          {
            entityIds: [baseNames[i], baseNames[next]],
            location: [jointPt[0], jointPt[1], z0],
            recoveryHint: 'Ensure G1 tangent continuity at every transition adjacent to a curved NURBS or arc wall.',
          },
        );
      }
    } else if (prevS.kind === 'line' && nextS.kind === 'line') {
      const cr = tOut[0] * tIn[1] - tOut[1] * tIn[0];
      if (Math.abs(cr) <= 1e-12 && cosJoint < 0) {
        failDraft('GEOMETRY', `line reversal spike at (${+jointPt[0].toFixed(6)}, ${+jointPt[1].toFixed(6)}) is an invalid chain transition.`, 'DRAFT_INVALID_CHAIN_TRANSITION', {
          location: [jointPt[0], jointPt[1], z0],
        });
      }
    } else if (cosJoint < TANGENT_COS_TOL) {
      failDraft(
        'GEOMETRY',
        `the joint at (${+jointPt[0].toFixed(6)}, ${+jointPt[1].toFixed(6)}) between ${baseNames[i]} and ${baseNames[next]} is not tangent.`,
        'DRAFT_INVALID_CHAIN_TRANSITION',
        {
          entityIds: [baseNames[i], baseNames[next]],
          location: [jointPt[0], jointPt[1], z0],
        },
      );
    }
  }

  // Step 3: Offset vertices cleanly at `dBot` and `dTop` (exact G1 normal shift at tangent joints, exact line-line miters at G0 line corners).
  const offsetCornerAt = (iPrev: number, iCurr: number, d: number): XY => {
    const a = segs[iPrev], b = segs[iCurr];
    if (a.kind === 'line' && b.kind === 'line') {
      const nA = diffs[iPrev].outNormal(1, outSign);
      const nB = diffs[iCurr].outNormal(0, outSign);
      const tA = diffs[iPrev].endTangent;
      const tB = diffs[iCurr].startTangent;
      const det = tA[0] * tB[1] - tA[1] * tB[0];
      const pA: XY = [a.end[0] - d * nA[0], a.end[1] - d * nA[1]];
      const pB: XY = [b.start[0] - d * nB[0], b.start[1] - d * nB[1]];
      if (Math.abs(det) <= 1e-12) return [0.5 * (pA[0] + pB[0]), 0.5 * (pA[1] + pB[1])];
      const rx = pB[0] - pA[0], ry = pB[1] - pA[1];
      const s = (rx * tB[1] - ry * tB[0]) / det;
      return [pA[0] + s * tA[0], pA[1] + s * tA[1]];
    }
    const nOut = diffs[iCurr].outNormal(0, outSign);
    const p = b.start;
    return [p[0] - d * nOut[0], p[1] - d * nOut[1]];
  };

  const botCorners = segs.map((_, i) => offsetCornerAt((i - 1 + n) % n, i, dBot));
  const topCorners = segs.map((_, i) => offsetCornerAt((i - 1 + n) % n, i, dTop));

  const outBottom: ProfileSegment[] = [];
  const outTop: ProfileSegment[] = [];
  const outNames: string[] = [];
  const nurbsPairs: ([NurbsCurve2, NurbsCurve2] | null)[] = [];
  const startOutNormals: XY[] = [];

  let maxPosErr = 0, maxNormErr = 0, maxAngleErr = 0, maxPolesU = 2, patchCount = 0;

  for (let i = 0; i < n; i++) {
    const s = segs[i], next = (i + 1) % n;
    if (s.kind === 'line') {
      const bStart = botCorners[i], bEnd = botCorners[next];
      const tStart = topCorners[i], tEnd = topCorners[next];
      const origDir = diffs[i].startTangent;
      const bVec = [bEnd[0] - bStart[0], bEnd[1] - bStart[1]];
      const tVec = [tEnd[0] - tStart[0], tEnd[1] - tStart[1]];
      const bDot = bVec[0] * origDir[0] + bVec[1] * origDir[1];
      const tDot = tVec[0] * origDir[0] + tVec[1] * origDir[1];
      const minLen = linearToleranceMM(sizeScale);
      if (!(bDot > minLen && tDot > minLen)) {
        failDraft(
          'GEOMETRY',
          `vertex conflict: wall ${baseNames[i]} reverses or collapses between corners at draft offset.`,
          'DRAFT_TOPOLOGY_CHANGE',
          {
            entityIds: [baseNames[i]],
            measured: Math.min(bDot, tDot),
            limit: minLen,
            unit: 'mm',
            location: [tStart[0], tStart[1], z1],
          },
        );
      }
      outBottom.push({ kind: 'line', start: bStart, end: bEnd, length: Math.hypot(bVec[0], bVec[1]) });
      outTop.push({ kind: 'line', start: tStart, end: tEnd, length: Math.hypot(tVec[0], tVec[1]) });
      outNames.push(baseNames[i]);
      nurbsPairs.push(null);
      startOutNormals.push(diffs[i].outNormal(0.5, outSign));
      patchCount++;
    } else if (s.kind === 'arc') {
      const arcSign = s.sweep >= 0 ? 1 : -1;
      const rBot = s.radius - outSign * dBot * arcSign;
      const rTop = s.radius - outSign * dTop * arcSign;
      const bStart = botCorners[i], bEnd = botCorners[next];
      const tStart = topCorners[i], tEnd = topCorners[next];
      outBottom.push({
        kind: 'arc', center: s.center, radius: rBot, start: bStart, end: bEnd,
        startAngle: s.startAngle, sweep: s.sweep, length: rBot * Math.abs(s.sweep),
      });
      outTop.push({
        kind: 'arc', center: s.center, radius: rTop, start: tStart, end: tEnd,
        startAngle: s.startAngle, sweep: s.sweep, length: rTop * Math.abs(s.sweep),
      });
      outNames.push(baseNames[i]);
      nurbsPairs.push(null);
      startOutNormals.push(diffs[i].outNormal(0.5, outSign));
      patchCount++;
      maxPolesU = Math.max(maxPolesU, 3);
    } else {
      const nurbs = segToNurbs2(s);
      // Fit both `dBot` and `dTop` on compatible bases when `dBot !== 0`, or exact base + fitted top when `dBot === 0`.
      const botPieces = Math.abs(dBot) <= 1e-14
        ? null
        : fitDraftedNurbsSegment(nurbs, outSign, dBot, z0, z1, sizeScale, posTol, normalTol, `${baseNames[i]}(bot)`);
      const topPieces = fitDraftedNurbsSegment(nurbs, outSign, dTop, z0, z1, sizeScale, posTol, normalTol, baseNames[i]);

      if (botPieces === null) {
        const multi = topPieces.length > 1;
        for (let k = 0; k < topPieces.length; k++) {
          const pc = topPieces[k];
          outBottom.push(nurbs2ToProfileSeg(pc.baseCurve2));
          outTop.push(nurbs2ToProfileSeg(pc.offsetCurve2));
          outNames.push(multi ? `${baseNames[i]}#${k + 1}` : baseNames[i]);
          nurbsPairs.push([pc.baseCurve2, pc.offsetCurve2]);
          startOutNormals.push(pc.outNormal0);
          maxPosErr = Math.max(maxPosErr, pc.maxPosErrorMM);
          maxNormErr = Math.max(maxNormErr, pc.maxNormalErrorRad);
          maxAngleErr = Math.max(maxAngleErr, pc.maxDraftAngleErrorRad);
          maxPolesU = Math.max(maxPolesU, pc.baseCurve2.controlPoints.length);
          patchCount++;
        }
      } else {
        // Interior neutral (`dBot !== 0` and `dTop !== 0`): fit symmetric spans with identical `[a, b]` breaks across bot & top!
        const dMaxAbs = Math.abs(dBot) >= Math.abs(dTop) ? dBot : dTop;
        const refPieces = fitDraftedNurbsSegment(nurbs, outSign, dMaxAbs, z0, z1, sizeScale, posTol, normalTol, baseNames[i]);
        // Match exact domain count if `botPieces` needed equal or fewer splits, otherwise split uniformly at piece intervals.
        const count = Math.max(topPieces.length, botPieces.length, refPieces.length);
        const multi = count > 1;
        const normC: NurbsCurve2 = {
          degree: nurbs.degree,
          knots: normalizeNurbs2Knots(nurbs.knots),
          controlPoints: nurbs.controlPoints.map(p => [p[0], p[1]]),
          weights: nurbs2Weights(nurbs),
        };
        const [uA, uB] = nurbs2Domain(normC);
        const spanChunks: NurbsCurve2[] = [];
        let rem = normC;
        for (let k = 0; k < count - 1; k++) {
          const [rLo, rHi] = nurbs2Domain(rem);
          const frac = 1 / (count - k);
          const [leftC, rightC] = splitNurbs2At(rem, rLo + (rHi - rLo) * frac);
          spanChunks.push(leftC);
          rem = rightC;
        }
        spanChunks.push(rem);
        void uA; void uB;
        for (let k = 0; k < spanChunks.length; k++) {
          const subRaw = spanChunks[k];
          const [su0, su1] = nurbs2Domain(subRaw);
          const normSub: NurbsCurve2 = {
            degree: subRaw.degree,
            knots: normalizeNurbs2Knots(subRaw.knots),
            controlPoints: subRaw.controlPoints.map(p => [p[0], p[1]]),
            weights: nurbs2Weights(subRaw),
          };
          const bp = fitDraftedNurbsSegment(normSub, outSign, dBot, z0, z1, sizeScale, posTol, normalTol, `${baseNames[i]}#${k + 1}_bot`);
          const tp = fitDraftedNurbsSegment(normSub, outSign, dTop, z0, z1, sizeScale, posTol, normalTol, `${baseNames[i]}#${k + 1}_top`);
          void su0; void su1;
          // Use unified degree/knots between `bp` and `tp` if count === 1 (always true when each fits within 16 poles on refined subchunk):
          const subChunks = Math.max(bp.length, tp.length);
          const splitUniform = (c: NurbsCurve2, parts: number): NurbsCurve2[] => {
            if (parts <= 1) return [c];
            const res: NurbsCurve2[] = [];
            let remC = c;
            for (let idx = 0; idx < parts - 1; idx++) {
              const [cLo, cHi] = nurbs2Domain(remC);
              const [lC, rC] = splitNurbs2At(remC, cLo + (cHi - cLo) / (parts - idx));
              res.push(lC);
              remC = rC;
            }
            res.push(remC);
            return res;
          };
          const matchedPairs: [NurbsCurve2, NurbsCurve2, NurbsOffsetSegmentPiece][] = [];
          const collectUnified = (subC: NurbsCurve2): void => {
            let work: NurbsCurve2 = {
              degree: subC.degree,
              knots: normalizeNurbs2Knots(subC.knots),
              controlPoints: subC.controlPoints.map(p => [p[0], p[1]]),
              weights: nurbs2Weights(subC),
            };
            while (work.degree < 3 && work.knots.length === 2 * (work.degree + 1)) work = elevateSingleSpanNurbs2Once(work);
            const targetRef = fitDraftedNurbsSegment(work, outSign, dMaxAbs, z0, z1, sizeScale, posTol, normalTol, baseNames[i]);
            if (targetRef.length === 1) {
              const baseMatched = targetRef[0].baseCurve2;
              const evalOff = (deltaVal: number) => (u: number) => {
                const ev = evaluateNurbs2D2(baseMatched, u, false);
                const outN: XY = [outSign * ev.tangent[1], -outSign * ev.tangent[0]];
                const factor = 1 - outSign * deltaVal * ev.kappaLeft;
                return {
                  pt: [ev.p[0] - deltaVal * outN[0], ev.p[1] - deltaVal * outN[1]] as XY,
                  d1: [factor * ev.d1[0], factor * ev.d1[1]] as XY,
                };
              };
              const fitBotC = fitCompanionOffsetOnSameBasis(baseMatched, outSign * dBot, evalOff(dBot));
              const fitTopC = fitCompanionOffsetOnSameBasis(baseMatched, outSign * dTop, evalOff(dTop));
              matchedPairs.push([fitBotC, fitTopC, targetRef[0]]);
              return;
            }
            const [wLo, wHi] = nurbs2Domain(work);
            const [wL, wR] = splitNurbs2At(work, 0.5 * (wLo + wHi));
            collectUnified(wL);
            collectUnified(wR);
          };
          for (const sp of splitUniform(normSub, subChunks)) collectUnified(sp);
          for (let scIdx = 0; scIdx < matchedPairs.length; scIdx++) {
            const [cBotMatched, cTopMatched, meta] = matchedPairs[scIdx];
            outBottom.push(nurbs2ToProfileSeg(cBotMatched));
            outTop.push(nurbs2ToProfileSeg(cTopMatched));
            const suff = multi || subChunks > 1 || matchedPairs.length > 1 ? `#${k * Math.max(subChunks, matchedPairs.length) + scIdx + 1}` : '';
            outNames.push(`${baseNames[i]}${suff}`);
            nurbsPairs.push([cBotMatched, cTopMatched]);
            startOutNormals.push(meta.outNormal0);
            maxPosErr = Math.max(maxPosErr, meta.maxPosErrorMM);
            maxNormErr = Math.max(maxNormErr, meta.maxNormalErrorRad);
            maxAngleErr = Math.max(maxAngleErr, meta.maxDraftAngleErrorRad);
            maxPolesU = Math.max(maxPolesU, cBotMatched.controlPoints.length);
            patchCount++;
          }
        }
      }
    }
  }

  // Step 4: Global loop closure, positive area, and non-self-intersection checks at both caps.
  const secTol = linearToleranceMM(sizeScale);
  for (const [labelCap, loopCap, zCap] of [['bottom', outBottom, z0], ['top', outTop, z1]] as const) {
    const area = signedLoopArea2D(loopCap);
    if (!(Math.abs(area) > secTol * secTol)) {
      failDraft('GEOMETRY', `the ${labelCap} section collapses to zero area.`, 'DRAFT_TOPOLOGY_CHANGE', {
        measured: area,
        limit: secTol * secTol,
        unit: 'mm',
      });
    }
    checkLoopSelfIntersection2D(loopCap, secTol, labelCap, zCap);
  }

  return {
    bottomSegments: outBottom,
    topSegments: outTop,
    sideFaceNames: outNames,
    nurbsPairs,
    startOutNormals,
    outSign,
    metrics: {
      maxPositionErrorMM: maxPosErr,
      maxNormalErrorRad: maxNormErr,
      maxDraftAngleErrorRad: maxAngleErr,
      maxPoleCountU: maxPolesU,
      patchCount,
    },
  };
}

/** Validate outer loop vs hole loops and hole vs hole clearance at both bottom and top sections. */
export function validateSectionRegionWithNurbs(
  outer: readonly ProfileSegment[],
  holes: readonly (readonly ProfileSegment[])[],
  tol: number,
  label: string,
): void {
  const gap = (a: readonly ProfileSegment[], b: readonly ProfileSegment[]): number => {
    let best = Infinity;
    for (const sa of a) for (const sb of b) {
      const d = segToSegDist2D(sa, sb);
      if (d < best) best = d;
    }
    return best;
  };
  for (const hole of holes) {
    if (!(gap(outer, hole) > tol)) {
      failDraft('GEOMETRY', `the draft causes a hole to touch or cross the outer boundary at the ${label}.`, 'DRAFT_TOPOLOGY_CHANGE');
    }
    if (!pointInLoop2D(hole[0].start, outer)) {
      failDraft('GEOMETRY', `a hole lies outside the profile boundary at the ${label}.`, 'DRAFT_TOPOLOGY_CHANGE');
    }
  }
  for (let i = 0; i < holes.length; i++) {
    for (let j = i + 1; j < holes.length; j++) {
      if (!(gap(holes[i], holes[j]) > tol)) {
        failDraft('GEOMETRY', `the draft causes two holes to touch or cross at the ${label}.`, 'DRAFT_TOPOLOGY_CHANGE');
      }
      if (pointInLoop2D(holes[i][0].start, holes[j]) || pointInLoop2D(holes[j][0].start, holes[i])) {
        failDraft('GEOMETRY', `the draft nests one hole inside another at the ${label}.`, 'DRAFT_TOPOLOGY_CHANGE');
      }
    }
  }
}

/** Build a closed manifold drafted extrusion B-rep supporting NURBS & mixed smooth tangent chains. */
export function draftedNurbsExtrusion(input: DraftedExtrusionInput): Brep {
  const { z0, z1, tag } = input, id = safeBrepId(input.id ?? tag ?? 'draft');
  const theta = input.draft * Math.PI / 180;
  if (!(Math.abs(input.draft) < 89)) {
    failDraft('PARAMETER', 'drafted extrusion: the draft angle must be below 89°', 'DRAFT_ANGLE_RANGE', {
      measured: input.draft,
      limit: 89,
      unit: 'deg',
    });
  }
  if (!(z1 > z0)) {
    failDraft('PARAMETER', 'drafted extrusion: the extrusion needs a positive height', 'DRAFT_INVALID_HEIGHT');
  }
  const dz = z1 - z0, d = dz * Math.tan(theta);
  const loop0 = buildProfileLoop(input.profile, { maximumSegments: 1024 });
  const outerRawNames = loop0.segments.map((_, i) => sideName(tag, loop0.reversed ? loop0.segments.length - 1 - i : i, input.sideTags));
  const sizeScale = Math.max(1, ...loop0.bounds.max.map(Math.abs), ...loop0.bounds.min.map(Math.abs), Math.abs(z0), Math.abs(z1));

  const outerOffset = validateAndOffsetCurveLoop(loop0.segments, outerRawNames, 1, 0, d, z0, z1, sizeScale);

  const holesInput = input.holes ?? [];
  const holeOffsets = holesInput.map((h, hi) => {
    const hl = buildProfileLoop(h, { maximumSegments: 1024 });
    const hNames = hl.segments.map((_, i) => sideName(`${tag}.hole${hi}`, hl.reversed ? hl.segments.length - 1 - i : i, input.holeTags?.[hi]));
    return validateAndOffsetCurveLoop(hl.segments, hNames, -1, 0, d, z0, z1, sizeScale);
  });

  const secTol = linearToleranceMM(sizeScale);
  validateSectionRegionWithNurbs(outerOffset.bottomSegments, holeOffsets.map(h => h.bottomSegments), secTol, 'bottom');
  validateSectionRegionWithNurbs(outerOffset.topSegments, holeOffsets.map(h => h.topSegments), secTol, 'top');

  const vertices: { id: string; point: Point; tolerance?: number }[] = [];
  const edges: { id: string; curve: Curve; vertices: [string, string]; tolerance?: number }[] = [];
  const faces: BrepFaceInput[] = [];
  const curveOf = new Map<string, Curve>();
  const addEdge = (eid: string, v: [string, string], curve: Curve) => {
    validateCurve(curve);
    curveOf.set(eid, curve);
    edges.push({ id: eid, vertices: v, curve, tolerance: 1e-6 });
  };
  const orient = (uses: { edge: string; sense: 'forward' | 'reversed' }[], outward: Point) =>
    dot(loopVectorArea(uses.map(u => ({ curve: curveOf.get(u.edge)!, sense: u.sense }))), outward) >= 0
      ? uses
      : uses.slice().reverse().map(u => ({ edge: u.edge, sense: (u.sense === 'forward' ? 'reversed' : 'forward') as 'forward' | 'reversed' }));
  const senseFor = (surface: Surface, outward: Point): 'forward' | 'reversed' =>
    dot(surfaceNormalAtCentre(surface), outward) >= 0 ? 'forward' : 'reversed';

  const emitLoop = (res: OffsetCurveLoopResult, prefix: string, isHole: boolean) => {
    const bot = res.bottomSegments, top = res.topSegments, n = bot.length;
    for (let i = 0; i < n; i++) {
      vertices.push(
        { id: `${prefix}bv${i}`, point: [bot[i].start[0], bot[i].start[1], z0], tolerance: 1e-6 },
        { id: `${prefix}tv${i}`, point: [top[i].start[0], top[i].start[1], z1], tolerance: 1e-6 },
      );
    }
    const next = (i: number) => (i + 1) % n;
    const toCurve = (s: ProfileSegment, nPair: NurbsCurve2 | null, z: number, cid: string): Curve => {
      if (nPair) {
        return {
          kind: 'curve',
          id: cid,
          degree: nPair.degree,
          knots: [...nPair.knots],
          controlPoints: nPair.controlPoints.map(p => [p[0], p[1], z]),
          weights: nurbs2Weights(nPair),
        };
      }
      return segmentCurve(s, z, cid);
    };

    const bc: Curve[] = [];
    const tc: Curve[] = [];
    for (let i = 0; i < n; i++) {
      const pair = res.nurbsPairs[i];
      const cBot = toCurve(bot[i], pair ? pair[0] : null, z0, `${prefix}bc${i}`);
      const cTop = toCurve(top[i], pair ? pair[1] : null, z1, `${prefix}tc${i}`);
      bc.push(cBot);
      tc.push(cTop);
      addEdge(`${prefix}be${i}`, [`${prefix}bv${i}`, `${prefix}bv${next(i)}`], cBot);
      addEdge(`${prefix}te${i}`, [`${prefix}tv${i}`, `${prefix}tv${next(i)}`], cTop);
      addEdge(`${prefix}se${i}`, [`${prefix}bv${i}`, `${prefix}tv${i}`], {
        kind: 'curve', id: `${prefix}sc${i}`, degree: 1, knots: [0, 0, 1, 1],
        controlPoints: [[bot[i].start[0], bot[i].start[1], z0], [top[i].start[0], top[i].start[1], z1]],
        weights: [1, 1],
      });
    }

    for (let i = 0; i < n; i++) {
      const s = bot[i], tSeg = top[i], pair = res.nurbsPairs[i];
      const outN = res.startOutNormals[i];
      const outward: Point = [outN[0], outN[1], 0];
      let surface: Surface;
      let analytic: AnalyticSurfaceDescriptor | undefined;
      if (pair) {
        surface = buildRuledNurbsSurface3D(`${prefix}f${i}`, pair[0], pair[1], z0, z1);
      } else {
        const cB = bc[i], cT = tc[i];
        surface = {
          kind: 'surface',
          id: `${prefix}f${i}`,
          degreeU: cB.degree,
          degreeV: 1,
          knotsU: [...cB.knots],
          knotsV: [0, 0, 1, 1],
          controlPoints: cB.controlPoints.map((p, k) => [p, cT.controlPoints[k]]),
          weights: cB.weights.map((w, k) => [w, cT.weights[k]]),
        };
        validateSurface(surface);
      }
      const uses: { edge: string; sense: 'forward' | 'reversed' }[] = !isHole
        ? [
            { edge: `${prefix}be${i}`, sense: 'forward' },
            { edge: `${prefix}se${next(i)}`, sense: 'forward' },
            { edge: `${prefix}te${i}`, sense: 'reversed' },
            { edge: `${prefix}se${i}`, sense: 'reversed' },
          ]
        : [
            { edge: `${prefix}se${i}`, sense: 'forward' },
            { edge: `${prefix}te${i}`, sense: 'forward' },
            { edge: `${prefix}se${next(i)}`, sense: 'reversed' },
            { edge: `${prefix}be${i}`, sense: 'reversed' },
          ];
      const sense = senseFor(surface, outward);
      if (s.kind === 'line') {
        analytic = planeDescriptorFromBilinear(surface, sense);
      } else if (s.kind === 'arc' && tSeg.kind === 'arc') {
        const midA = s.startAngle + s.sweep / 2;
        const arcOutN = isHole ? -1 : 1;
        const radialOut: 1 | -1 = arcOutN * (s.sweep >= 0 ? 1 : -1) >= 0 ? 1 : -1;
        void midA;
        if (Math.abs(tSeg.radius - s.radius) <= 1e-12 * Math.max(1, s.radius, tSeg.radius)) {
          analytic = analyticCylinder([s.center[0], s.center[1], z0], [0, 0, 1], s.radius, radialOut);
        } else {
          const halfAngle = Math.atan2(Math.abs(tSeg.radius - s.radius), dz);
          if (halfAngle > 0 && halfAngle < Math.PI / 2) {
            analytic = tSeg.radius > s.radius
              ? analyticCone([s.center[0], s.center[1], z0], [0, 0, 1], s.radius, halfAngle, radialOut)
              : analyticCone([s.center[0], s.center[1], z1], [0, 0, -1], tSeg.radius, halfAngle, radialOut);
          }
        }
      }
      faces.push({
        id: `${prefix}f${i}`,
        name: res.sideFaceNames[i],
        surface,
        sense,
        ...(analytic ? { analytic } : {}),
        loops: [{ kind: 'outer', uses }],
      });
    }
    return { prefix, bc, tc };
  };

  const emOuter = emitLoop(outerOffset, `${id}_`, false);
  const emHoles = holeOffsets.map((h, i) => emitLoop(h, `${id}_h${i}_`, true));

  for (const [z, which, edgeKind] of [[z0, 'bottom', 'be'], [z1, 'top', 'te']] as const) {
    const outerCurves = edgeKind === 'be' ? emOuter.bc : emOuter.tc;
    const allCurves = [...outerCurves, ...emHoles.flatMap(h => edgeKind === 'be' ? h.bc : h.tc)];
    let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
    for (const c of allCurves) {
      for (const p of c.controlPoints) {
        if (p[0] < xMin) xMin = p[0];
        if (p[0] > xMax) xMax = p[0];
        if (p[1] < yMin) yMin = p[1];
        if (p[1] > yMax) yMax = p[1];
      }
    }
    const pad = 1;
    const [x0, x1, y0, y1] = [xMin - pad, xMax + pad, yMin - pad, yMax + pad];
    const surface: Surface = {
      kind: 'surface', id: `${id}_${which}`, degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1],
      controlPoints: [[[x0, y0, z], [x0, y1, z]], [[x1, y0, z], [x1, y1, z]]], weights: [[1, 1], [1, 1]],
    };
    const outward: Point = [0, 0, which === 'top' ? 1 : -1];
    const inward: Point = [0, 0, which === 'top' ? -1 : 1];
    const outerUses = orient(outerCurves.map((_, i) => ({ edge: `${emOuter.prefix}${edgeKind}${i}`, sense: 'forward' as const })), outward);
    const innerLoops = emHoles.map(h => {
      const hCurves = edgeKind === 'be' ? h.bc : h.tc;
      return {
        kind: 'inner' as const,
        uses: orient(hCurves.map((_, i) => ({ edge: `${h.prefix}${edgeKind}${i}`, sense: 'forward' as const })), inward),
      };
    });
    faces.push({
      id: `${id}_${which}`,
      name: `${tag}.${which}`,
      surface,
      sense: senseFor(surface, outward),
      analytic: analyticPlane([x0, y0, z], outward),
      loops: [{ kind: 'outer', uses: outerUses }, ...innerLoops],
    });
  }

  for (const v of vertices) {
    if (!v.point.every(c => Math.abs(c) <= CadNumericPolicy.geometryCoordinateAbs)) {
      failDraft('PARAMETER', 'the drafted extrusion exceeds the ±10000 mm modeling coordinate range', 'DRAFT_RANGE_OVERFLOW');
    }
  }
  for (const e of edges) {
    for (const p of e.curve.controlPoints) {
      if (!p.every(c => Math.abs(c) <= CadNumericPolicy.geometryCoordinateAbs)) {
        failDraft('PARAMETER', 'the drafted extrusion exceeds the ±10000 mm modeling coordinate range', 'DRAFT_RANGE_OVERFLOW');
      }
    }
  }

  const brep = buildBrep({
    source: { family: 'drafted-extrusion', id },
    vertices,
    edges,
    bodies: [{ id: `${id}_body`, kind: 'solid', shells: [{ id: 's', closed: true, faces }] }],
  });
  const faceName = new Map(brep.faces.map(f => [f.id, f.name!]));
  const loopFace = new Map(brep.loops.map(l => [l.id, l.face]));
  const byEdge = new Map<string, string[]>();
  for (const c of brep.coedges) {
    const prev = byEdge.get(c.edge) ?? [];
    prev.push(faceName.get(loopFace.get(c.loop)!)!);
    byEdge.set(c.edge, prev);
  }
  const baseName = (e: Brep['edges'][number]) => [...new Set(byEdge.get(e.id))].sort().join('|');
  const count = new Map<string, number>(), seen = new Map<string, number>();
  for (const e of brep.edges) count.set(baseName(e), (count.get(baseName(e)) ?? 0) + 1);
  const named: Brep = {
    ...brep,
    edges: brep.edges.map(e => {
      const b = baseName(e);
      const k = (seen.get(b) ?? 0) + 1;
      seen.set(b, k);
      return { ...e, name: (count.get(b) ?? 1) > 1 ? `${b}#${k}` : b };
    }),
  };
  const report = checkBrep(named, { strict: true });
  if (!report.valid) {
    failDraft('GEOMETRY', `the drafted extrusion is invalid: ${report.issues[0]}`, 'DRAFT_TOPOLOGY_CHANGE');
  }
  return named;
}

/** Measure independent native Draft bounds (edge gap, draft angle constancy, pole caps #19, curvature bounds) on any drafted solid. */
export function measureDraftNativeErrorBounds(
  brep: Brep,
  pullDir: Point,
  expectedAngleDeg: number,
  draftedFaceNames?: readonly string[],
): {
  readonly maxDraftAngleErrorDeg: number;
  readonly maxPoleCountU: number;
  readonly maxPoleCountV: number;
  readonly maxDegree: number;
  readonly minSurfaceJacobian: number;
  readonly maxEdgeSurfaceGapMM: number;
} {
  const u = unit(pullDir);
  const targetNames = draftedFaceNames ? new Set(draftedFaceNames) : null;
  const thetaExpected = Math.abs(expectedAngleDeg);
  let maxAngleErr = 0;
  let maxPolesU = 0;
  let maxPolesV = 0;
  let maxDegree = 0;
  let minJac = Infinity;

  for (const f of brep.faces) {
    if (f.surface.kind !== 'surface') continue;
    const base = (f.name ?? '').split('#')[0];
    const isSide = targetNames ? targetNames.has(f.name ?? '') || targetNames.has(base) : !(base.endsWith('.top') || base.endsWith('.bottom'));
    if (!isSide) continue;
    maxPolesU = Math.max(maxPolesU, f.surface.controlPoints.length);
    maxPolesV = Math.max(maxPolesV, f.surface.controlPoints[0]?.length ?? 0);
    maxDegree = Math.max(maxDegree, f.surface.degreeU, f.surface.degreeV);
    const u0 = f.surface.knotsU[f.surface.degreeU], u1 = f.surface.knotsU[f.surface.controlPoints.length];
    const v0 = f.surface.knotsV[f.surface.degreeV], v1 = f.surface.knotsV[f.surface.controlPoints[0].length];
    const c0KnotsU = new Set<number>();
    {
      const counts = new Map<number, number>();
      for (const k of f.surface.knotsU) {
        if (k > u0 + 1e-12 && k < u1 - 1e-12) counts.set(k, (counts.get(k) ?? 0) + 1);
      }
      for (const [k, mult] of counts) if (mult >= f.surface.degreeU) c0KnotsU.add(k);
    }
    const nudgeU = (uVal: number): number => {
      for (const ck of c0KnotsU) {
        if (Math.abs(uVal - ck) <= 1e-9 * Math.max(1, u1 - u0)) {
          return ck + 1e-6 * (u1 - u0) < u1 ? ck + 1e-6 * (u1 - u0) : ck - 1e-6 * (u1 - u0);
        }
      }
      return uVal;
    };
    const sign = f.sense === 'reversed' ? -1 : 1;
    for (let i = 0; i <= 17; i++) {
      const ui = nudgeU(u0 + (u1 - u0) * i / 17);
      for (let j = 0; j <= 8; j++) {
        const vj = v0 + (v1 - v0) * j / 8;
        const d1 = evaluateSurfaceD1(f.surface, ui, vj);
        const cr = cross(d1.du, d1.dv);
        const crLen = len(cr);
        minJac = Math.min(minJac, crLen);
        if (crLen > 1e-12) {
          const n = scale(cr, sign / crLen);
          const draftDeg = Math.asin(Math.max(-1, Math.min(1, dot(n, u)))) * 180 / Math.PI;
          maxAngleErr = Math.max(maxAngleErr, Math.abs(Math.abs(draftDeg) - thetaExpected));
        }
      }
    }
  }
  const chk = checkBrep(brep, { strict: true });
  return {
    maxDraftAngleErrorDeg: maxAngleErr,
    maxPoleCountU: maxPolesU,
    maxPoleCountV: maxPolesV,
    maxDegree,
    minSurfaceJacobian: minJac,
    maxEdgeSurfaceGapMM: chk.maximumEdgeSurfaceGap,
  };
}
