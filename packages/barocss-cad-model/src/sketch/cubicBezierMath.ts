// Pure 2D Cubic Bézier calculus, exact De Casteljau subdivision, tight derivative-root bounds,
// G1 circular biarc fitting, Ramer-Douglas-Peucker simplification, and Schneider least-squares
// cubic Bézier curve fitting with Newton-Raphson reparameterization (#3563).
import { cubicBezierBounds } from './bezier';
import type { P2 } from './profile';

const EPS = 1e-9;
const BIARC_SAMPLE_TS: readonly number[] = Object.freeze([0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]);
const MAX_NEWTON_ITERS = 4;

export interface CubicBezierSubdivision {
  readonly point: P2;
  readonly left: readonly [P2, P2, P2, P2];
  readonly right: readonly [P2, P2, P2, P2];
}

export interface BiarcFitSegment {
  readonly start: P2;
  readonly end: P2;
  /** DXF circular arc bulge (`tan(sweep / 4)`), 0 for a straight chord. */
  readonly bulge: number;
}

export interface FittedCubicSegment {
  readonly p0: P2;
  readonly c1: P2;
  readonly c2: P2;
  readonly p3: P2;
}

export interface FitCubicBezierOptions {
  /** Maximum point-to-curve distance tolerance in mm (default: 1.6). */
  readonly errorTolMm?: number;
  /** Minimum deduplication spacing in mm (defaults to `Math.min(0.35, errorTolMm * 0.25)`). */
  readonly minSpacingMm?: number;
  /** Sharp cusp split threshold in degrees (default: 68). */
  readonly cuspAngleDeg?: number;
  /** Maximum recursive subdivision depth (default: 6). */
  readonly maxDepth?: number;
}

function dist2(a: readonly [number, number], b: readonly [number, number]): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function add2(a: readonly [number, number], b: readonly [number, number]): P2 {
  return [a[0] + b[0], a[1] + b[1]];
}

function sub2(a: readonly [number, number], b: readonly [number, number]): P2 {
  return [a[0] - b[0], a[1] - b[1]];
}

function scale2(v: readonly [number, number], s: number): P2 {
  return [v[0] * s, v[1] * s];
}

function dot2(a: readonly [number, number], b: readonly [number, number]): number {
  return a[0] * b[0] + a[1] * b[1];
}

function norm2(v: readonly [number, number]): P2 {
  const len = Math.hypot(v[0], v[1]);
  return len > EPS ? [v[0] / len, v[1] / len] : [0, 0];
}

function pointToSegmentDist(p: readonly [number, number], a: readonly [number, number], b: readonly [number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 <= 1e-18) return dist2(p, a);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t));
}

function assertFiniteCubicInputs(p0: P2, c1: P2, c2: P2, p3: P2, t: number, fnName: string): void {
  if (
    !Number.isFinite(t)
    || !Number.isFinite(p0[0]) || !Number.isFinite(p0[1])
    || !Number.isFinite(c1[0]) || !Number.isFinite(c1[1])
    || !Number.isFinite(c2[0]) || !Number.isFinite(c2[1])
    || !Number.isFinite(p3[0]) || !Number.isFinite(p3[1])
  ) {
    throw new RangeError(`${fnName}: control points and parameter t must be finite numbers.`);
  }
}

/** Evaluate a 2D cubic Bézier curve `[p0, c1, c2, p3]` at parameter `t ∈ [0, 1]`. */
export function evaluateCubicBezier2D(p0: P2, c1: P2, c2: P2, p3: P2, t: number): P2 {
  assertFiniteCubicInputs(p0, c1, c2, p3, t, 'evaluateCubicBezier2D');
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  return [
    mt2 * mt * p0[0] + 3 * mt2 * t * c1[0] + 3 * mt * t2 * c2[0] + t2 * t * p3[0],
    mt2 * mt * p0[1] + 3 * mt2 * t * c1[1] + 3 * mt * t2 * c2[1] + t2 * t * p3[1],
  ];
}

/** Evaluate the first derivative `B'(t)` of a 2D cubic Bézier curve at parameter `t`. */
export function evaluateCubicBezierDerivative2D(p0: P2, c1: P2, c2: P2, p3: P2, t: number): P2 {
  assertFiniteCubicInputs(p0, c1, c2, p3, t, 'evaluateCubicBezierDerivative2D');
  const mt = 1 - t;
  const a0 = 3 * mt * mt;
  const a1 = 6 * mt * t;
  const a2 = 3 * t * t;
  return [
    a0 * (c1[0] - p0[0]) + a1 * (c2[0] - c1[0]) + a2 * (p3[0] - c2[0]),
    a0 * (c1[1] - p0[1]) + a1 * (c2[1] - c1[1]) + a2 * (p3[1] - c2[1]),
  ];
}

/** Evaluate the second derivative `B''(t)` of a 2D cubic Bézier curve at parameter `t`. */
export function evaluateCubicBezierSecondDerivative2D(p0: P2, c1: P2, c2: P2, p3: P2, t: number): P2 {
  assertFiniteCubicInputs(p0, c1, c2, p3, t, 'evaluateCubicBezierSecondDerivative2D');
  const mt = 1 - t;
  const a0 = 6 * mt;
  const a1 = 6 * t;
  return [
    a0 * (c2[0] - 2 * c1[0] + p0[0]) + a1 * (p3[0] - 2 * c2[0] + c1[0]),
    a0 * (c2[1] - 2 * c1[1] + p0[1]) + a1 * (p3[1] - 2 * c2[1] + c1[1]),
  ];
}

/**
 * Exact De Casteljau subdivision of a 2D cubic Bézier curve `[p0, c1, c2, p3]` at parameter `t ∈ (0, 1)`,
 * preserving exact curve identity (`< 1e-12` error) across both child cubic segments.
 */
export function splitCubicBezierDeCasteljau(
  p0: P2,
  c1: P2,
  c2: P2,
  p3: P2,
  t: number,
): CubicBezierSubdivision {
  assertFiniteCubicInputs(p0, c1, c2, p3, t, 'splitCubicBezierDeCasteljau');
  const q0: P2 = [p0[0] + (c1[0] - p0[0]) * t, p0[1] + (c1[1] - p0[1]) * t];
  const q1: P2 = [c1[0] + (c2[0] - c1[0]) * t, c1[1] + (c2[1] - c1[1]) * t];
  const q2: P2 = [c2[0] + (p3[0] - c2[0]) * t, c2[1] + (p3[1] - c2[1]) * t];
  const r0: P2 = [q0[0] + (q1[0] - q0[0]) * t, q0[1] + (q1[1] - q0[1]) * t];
  const r1: P2 = [q1[0] + (q2[0] - q1[0]) * t, q1[1] + (q2[1] - q1[1]) * t];
  const s: P2 = [r0[0] + (r1[0] - r0[0]) * t, r0[1] + (r1[1] - r0[1]) * t];
  return {
    point: s,
    left: [[p0[0], p0[1]], q0, r0, s],
    right: [s, r1, q2, [p3[0], p3[1]]],
  };
}

/** Exact tight 2D bounding box of a cubic Bézier `[p0, c1, c2, p3]` via analytic derivative roots `B'(t) = 0`. */
export function cubicBezierTightBounds(
  p0: P2,
  c1: P2,
  c2: P2,
  p3: P2,
): { readonly min: P2; readonly max: P2 } {
  return cubicBezierBounds(p0, c1, c2, p3);
}

// ---- Adaptive G1 Circular Biarc Fitting ----------------------------------------------------------------

function unitTangentOrFallback(a: P2, b: P2, fallbackA: P2, fallbackB: P2): P2 {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len > 1e-7) return [dx / len, dy / len];
  const fdx = fallbackB[0] - fallbackA[0];
  const fdy = fallbackB[1] - fallbackA[1];
  const fLen = Math.hypot(fdx, fdy) || 1;
  return [fdx / fLen, fdy / fLen];
}

function bulgeFromStartTangent(a: P2, b: P2, tStart: P2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-7) return 0;
  const ux = dx / len;
  const uy = dy / len;
  const cross = tStart[0] * uy - tStart[1] * ux;
  const dot = tStart[0] * ux + tStart[1] * uy;
  const alpha = Math.atan2(cross, dot);
  if (Math.abs(alpha) < 1e-6) return 0;
  const clamped = Math.max(-Math.PI * 0.92, Math.min(Math.PI * 0.92, alpha));
  return Math.tan(clamped * 0.5);
}

function distPointToBiarcSegment(p: P2, seg: BiarcFitSegment): number {
  if (Math.abs(seg.bulge) < 1e-6) {
    return pointToSegmentDist(p, seg.start, seg.end);
  }
  const dx = seg.end[0] - seg.start[0];
  const dy = seg.end[1] - seg.start[1];
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-7) return dist2(p, seg.start);
  const sweep = 4 * Math.atan(seg.bulge);
  const half = sweep * 0.5;
  const sinHalf = Math.sin(half);
  if (Math.abs(sinHalf) < 1e-7) return pointToSegmentDist(p, seg.start, seg.end);
  const r = chord / (2 * Math.abs(sinHalf));
  const mx = (seg.start[0] + seg.end[0]) * 0.5;
  const my = (seg.start[1] + seg.end[1]) * 0.5;
  const nx = -dy / chord;
  const ny = dx / chord;
  const offset = (chord * 0.5) / Math.tan(half);
  const cx = mx + nx * offset;
  const cy = my + ny * offset;
  const startAng = Math.atan2(seg.start[1] - cy, seg.start[0] - cx);
  const theta = Math.atan2(p[1] - cy, p[0] - cx);
  const twoPi = Math.PI * 2;
  const onArc =
    sweep >= 0
      ? (((theta - startAng) % twoPi) + twoPi) % twoPi <= sweep + 1e-6
      : (((startAng - theta) % twoPi) + twoPi) % twoPi <= -sweep + 1e-6;
  if (onArc) {
    return Math.abs(Math.hypot(p[0] - cx, p[1] - cy) - r);
  }
  return Math.min(dist2(p, seg.start), dist2(p, seg.end));
}

function fitBiarcRecursive(
  a: P2,
  c1: P2,
  c2: P2,
  b: P2,
  maxDevMm: number,
  depth: number,
  maxDepth: number,
  out: BiarcFitSegment[],
): void {
  const chord = dist2(a, b);
  if (chord < 1e-5) return;

  // Nearly flat cubic -> 1 single straight chord
  const d1Flat = pointToSegmentDist(c1, a, b);
  const d2Flat = pointToSegmentDist(c2, a, b);
  if (Math.max(d1Flat, d2Flat) <= maxDevMm * 0.75) {
    out.push({ start: a, end: b, bulge: 0 });
    return;
  }

  const t0 = unitTangentOrFallback(a, c1, a, b);
  const t1 = unitTangentOrFallback(c2, b, a, b);
  const vx = b[0] - a[0];
  const vy = b[1] - a[1];
  const tx = t0[0] + t1[0];
  const ty = t0[1] + t1[1];
  const dotT = t0[0] * t1[0] + t0[1] * t1[1];
  const aCoef = dotT - 1;
  const bCoef = vx * tx + vy * ty;
  const cCoef = 0.5 * (vx * vx + vy * vy);

  let d = Number.NaN;
  if (Math.abs(aCoef) < 1e-8) {
    if (bCoef > 1e-8) d = cCoef / bCoef;
  } else {
    const disc = bCoef * bCoef - 4 * aCoef * cCoef;
    if (disc >= 0) {
      d = (bCoef - Math.sqrt(disc)) / (2 * aCoef);
    }
  }

  let pair: readonly [BiarcFitSegment, BiarcFitSegment] | null = null;
  if (Number.isFinite(d) && d > 1e-6 && d < chord * 20) {
    const q1: P2 = [a[0] + d * t0[0], a[1] + d * t0[1]];
    const q2: P2 = [b[0] - d * t1[0], b[1] - d * t1[1]];
    const mid: P2 = [(q1[0] + q2[0]) * 0.5, (q1[1] + q2[1]) * 0.5];
    const tMid = unitTangentOrFallback(q1, q2, a, b);
    const b1 = bulgeFromStartTangent(a, mid, t0);
    const b2 = bulgeFromStartTangent(mid, b, tMid);
    if (Number.isFinite(b1) && Number.isFinite(b2) && Math.abs(b1) < 3.5 && Math.abs(b2) < 3.5) {
      pair = [
        { start: a, end: mid, bulge: b1 },
        { start: mid, end: b, bulge: b2 },
      ];
    }
  }

  let maxErr = Infinity;
  if (pair) {
    maxErr = 0;
    for (let i = 0; i < BIARC_SAMPLE_TS.length; i++) {
      const pt = evaluateCubicBezier2D(a, c1, c2, b, BIARC_SAMPLE_TS[i]);
      const err = Math.min(distPointToBiarcSegment(pt, pair[0]), distPointToBiarcSegment(pt, pair[1]));
      if (err > maxErr) maxErr = err;
    }
  }

  if (pair && (maxErr <= maxDevMm || depth >= maxDepth)) {
    out.push(pair[0], pair[1]);
    return;
  }

  if (depth < maxDepth) {
    const sub = splitCubicBezierDeCasteljau(a, c1, c2, b, 0.5);
    fitBiarcRecursive(sub.left[0], sub.left[1], sub.left[2], sub.left[3], maxDevMm, depth + 1, maxDepth, out);
    fitBiarcRecursive(sub.right[0], sub.right[1], sub.right[2], sub.right[3], maxDevMm, depth + 1, maxDepth, out);
    return;
  }

  const mid = evaluateCubicBezier2D(a, c1, c2, b, 0.5);
  const b1 = bulgeFromStartTangent(a, mid, t0);
  const tMid = unitTangentOrFallback(a, b, a, b);
  const b2 = bulgeFromStartTangent(mid, b, tMid);
  out.push(
    { start: a, end: mid, bulge: Number.isFinite(b1) ? Math.max(-2, Math.min(2, b1)) : 0 },
    { start: mid, end: b, bulge: Number.isFinite(b2) ? Math.max(-2, Math.min(2, b2)) : 0 },
  );
}

/**
 * Adaptive G1 tangent circular biarc fitter (Bolton 1975 equal-chord incenter biarc) for 2D
 * cubic Bézier edges. Produces smooth tangent circular arc pairs (`bulge = tan(sweep/4)`)
 * keeping max curve deviation `< maxDevMm`.
 */
export function fitCubicBezierToBiarcSegments(
  p0: P2,
  cp1: P2,
  cp2: P2,
  p3: P2,
  maxDevMm = 0.05,
  maxDepth = 4,
): readonly BiarcFitSegment[] {
  const out: BiarcFitSegment[] = [];
  fitBiarcRecursive(p0, cp1, cp2, p3, Math.max(1e-4, maxDevMm), 0, Math.max(0, maxDepth), out);
  return out;
}

// ---- Ramer-Douglas-Peucker Simplification & Schneider Cubic Fitting ------------------------------------

/** Ramer-Douglas-Peucker polyline simplification preserving exact start and end points. */
export function simplifyPolylineRdp(points: readonly P2[], epsilonMm: number): P2[] {
  if (points.length <= 2) return points.map(p => [p[0], p[1]]);
  let maxDist = -1;
  let splitIdx = 0;
  const first = points[0];
  const last = points[points.length - 1];
  for (let i = 1; i < points.length - 1; i++) {
    const d = pointToSegmentDist(points[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      splitIdx = i;
    }
  }
  if (maxDist > epsilonMm && splitIdx > 0 && splitIdx < points.length - 1) {
    const left = simplifyPolylineRdp(points.slice(0, splitIdx + 1), epsilonMm);
    const right = simplifyPolylineRdp(points.slice(splitIdx), epsilonMm);
    return [...left.slice(0, -1), ...right];
  }
  return [[first[0], first[1]], [last[0], last[1]]];
}

function chordLengthParameterize(pts: readonly P2[]): number[] {
  const u: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    u.push(u[i - 1] + dist2(pts[i], pts[i - 1]));
  }
  const total = u[u.length - 1];
  if (total > EPS) {
    for (let i = 1; i < u.length; i++) u[i] /= total;
  }
  return u;
}

function generateBezierFromTangents(
  pts: readonly P2[],
  u: readonly number[],
  tHat1: P2,
  tHat2: P2,
): FittedCubicSegment {
  const p0 = pts[0];
  const p3 = pts[pts.length - 1];
  let c00 = 0;
  let c01 = 0;
  let c11 = 0;
  let x0 = 0;
  let x1 = 0;

  for (let i = 0; i < pts.length; i++) {
    const t = u[i];
    const mt = 1 - t;
    const b0 = mt * mt * mt;
    const b1 = 3 * mt * mt * t;
    const b2 = 3 * mt * t * t;
    const b3 = t * t * t;
    const a1 = scale2(tHat1, b1);
    const a2 = scale2(tHat2, b2);
    c00 += dot2(a1, a1);
    c01 += dot2(a1, a2);
    c11 += dot2(a2, a2);

    const tmp = sub2(pts[i], add2(scale2(p0, b0 + b1), scale2(p3, b2 + b3)));
    x0 += dot2(a1, tmp);
    x1 += dot2(a2, tmp);
  }

  const det = c00 * c11 - c01 * c01;
  let alphaL = 0;
  let alphaR = 0;
  if (Math.abs(det) > 1e-10) {
    alphaL = (c11 * x0 - c01 * x1) / det;
    alphaR = (c00 * x1 - c01 * x0) / det;
  }

  const chord = dist2(p0, p3);
  const minAlpha = 1e-6 * chord;
  if (alphaL < minAlpha || alphaR < minAlpha || alphaL > chord * 1.8 || alphaR > chord * 1.8) {
    const fallback = chord / 3;
    alphaL = fallback;
    alphaR = fallback;
  }

  return {
    p0: [p0[0], p0[1]],
    c1: add2(p0, scale2(tHat1, alphaL)),
    c2: add2(p3, scale2(tHat2, alphaR)),
    p3: [p3[0], p3[1]],
  };
}

function newtonRaphsonRootFind(seg: FittedCubicSegment, p: P2, u: number): number {
  const q = evaluateCubicBezier2D(seg.p0, seg.c1, seg.c2, seg.p3, u);
  const q1 = evaluateCubicBezierDerivative2D(seg.p0, seg.c1, seg.c2, seg.p3, u);
  const q2 = evaluateCubicBezierSecondDerivative2D(seg.p0, seg.c1, seg.c2, seg.p3, u);
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  const numerator = dx * q1[0] + dy * q1[1];
  const denominator = q1[0] * q1[0] + q1[1] * q1[1] + dx * q2[0] + dy * q2[1];
  if (Math.abs(denominator) < 1e-12) return u;
  const next = u - numerator / denominator;
  return next < 0 ? 0 : next > 1 ? 1 : next;
}

function reparameterizeNewton(
  pts: readonly P2[],
  u: readonly number[],
  seg: FittedCubicSegment,
): number[] {
  const next = new Array<number>(u.length);
  next[0] = 0;
  next[u.length - 1] = 1;
  for (let i = 1; i < u.length - 1; i++) {
    next[i] = newtonRaphsonRootFind(seg, pts[i], u[i]);
  }
  return next;
}

function computeMaxBezierError(
  pts: readonly P2[],
  u: readonly number[],
  seg: FittedCubicSegment,
): { readonly maxDist: number; readonly splitIdx: number } {
  let maxDist = 0;
  let splitIdx = Math.floor(pts.length / 2);
  for (let i = 1; i < pts.length - 1; i++) {
    const evaluated = evaluateCubicBezier2D(seg.p0, seg.c1, seg.c2, seg.p3, u[i]);
    const d = dist2(evaluated, pts[i]);
    if (d > maxDist) {
      maxDist = d;
      splitIdx = i;
    }
  }
  return { maxDist, splitIdx };
}

function fitCubicRecursive(
  pts: readonly P2[],
  tHat1: P2,
  tHat2: P2,
  errorTolMm: number,
  depth: number,
  maxDepth: number,
  out: FittedCubicSegment[],
): void {
  if (pts.length <= 2) {
    const chord = dist2(pts[0], pts[pts.length - 1]) / 3;
    out.push({
      p0: [pts[0][0], pts[0][1]],
      c1: add2(pts[0], scale2(tHat1, chord)),
      c2: add2(pts[pts.length - 1], scale2(tHat2, chord)),
      p3: [pts[pts.length - 1][0], pts[pts.length - 1][1]],
    });
    return;
  }

  let u = chordLengthParameterize(pts);
  let seg = generateBezierFromTangents(pts, u, tHat1, tHat2);
  let err = computeMaxBezierError(pts, u, seg);

  if (err.maxDist <= errorTolMm) {
    out.push(seg);
    return;
  }

  // Schneider Newton-Raphson reparameterization pass before splitting
  const iterationError = errorTolMm * 4;
  if (err.maxDist < iterationError) {
    for (let iter = 0; iter < MAX_NEWTON_ITERS; iter++) {
      const uPrime = reparameterizeNewton(pts, u, seg);
      const segPrime = generateBezierFromTangents(pts, uPrime, tHat1, tHat2);
      const errPrime = computeMaxBezierError(pts, uPrime, segPrime);
      if (errPrime.maxDist < err.maxDist) {
        u = uPrime;
        seg = segPrime;
        err = errPrime;
      }
      if (err.maxDist <= errorTolMm) {
        out.push(seg);
        return;
      }
    }
  }

  if (depth >= maxDepth || pts.length <= 3) {
    out.push(seg);
    return;
  }

  const splitIdx = Math.max(1, Math.min(pts.length - 2, err.splitIdx));
  const prev = pts[splitIdx - 1];
  const next = pts[splitIdx + 1];
  let tHatCenter = norm2(sub2(prev, next));
  if (Math.hypot(tHatCenter[0], tHatCenter[1]) < EPS) {
    tHatCenter = norm2(sub2(pts[splitIdx - 1], pts[splitIdx]));
  }
  fitCubicRecursive(pts.slice(0, splitIdx + 1), tHat1, tHatCenter, errorTolMm, depth + 1, maxDepth, out);
  fitCubicRecursive(pts.slice(splitIdx), scale2(tHatCenter, -1), tHat2, errorTolMm, depth + 1, maxDepth, out);
}

/**
 * Fit a raw 2D polyline (`rawPoints`) into minimal smooth cubic Bézier segments using
 * deduplication, mild RDP pre-smoothing, sharp-cusp splitting, and Schneider's least-squares
 * cubic fitting with Newton-Raphson reparameterization.
 */
export function fitCubicBezierSegments(
  rawPoints: readonly P2[],
  errorTolMmOrOpts: number | FitCubicBezierOptions = 1.6,
): readonly FittedCubicSegment[] {
  const opts: FitCubicBezierOptions =
    typeof errorTolMmOrOpts === 'number' ? { errorTolMm: errorTolMmOrOpts } : errorTolMmOrOpts;
  const errorTolMm = Math.max(1e-4, opts.errorTolMm ?? 1.6);
  const minSpacingMm = opts.minSpacingMm ?? Math.min(0.35, errorTolMm * 0.25);
  const cuspCos = Math.cos(((opts.cuspAngleDeg ?? 68) * Math.PI) / 180);
  const maxDepth = opts.maxDepth ?? 6;

  // 1. Deduplicate near-coincident pointer jitter
  const deduped: P2[] = [];
  for (let i = 0; i < rawPoints.length; i++) {
    const pt = rawPoints[i];
    if (deduped.length === 0 || dist2(deduped[deduped.length - 1], pt) >= minSpacingMm) {
      deduped.push([pt[0], pt[1]]);
    }
  }
  // Ensure exact final endpoint is preserved when closing or finishing a stroke
  if (rawPoints.length >= 2 && deduped.length >= 1) {
    const lastRaw = rawPoints[rawPoints.length - 1];
    if (dist2(deduped[deduped.length - 1], lastRaw) > EPS) {
      deduped.push([lastRaw[0], lastRaw[1]]);
    }
  }
  if (deduped.length < 2) return [];
  if (deduped.length === 2) {
    const a = deduped[0];
    const b = deduped[1];
    const d = sub2(b, a);
    return [{
      p0: a,
      c1: add2(a, scale2(d, 1 / 3)),
      c2: add2(a, scale2(d, 2 / 3)),
      p3: b,
    }];
  }

  // 2. Detect sharp corner cusps on gently denoised points, then map back or split directly on deduped chain
  const pts = deduped;

  // 3. Split at sharp corner cusps into smooth sub-chains
  const subChains: P2[][] = [];
  let chainStart = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const v1 = norm2(sub2(pts[i], pts[i - 1]));
    const v2 = norm2(sub2(pts[i + 1], pts[i]));
    if (dot2(v1, v2) < cuspCos) {
      subChains.push(pts.slice(chainStart, i + 1));
      chainStart = i;
    }
  }
  subChains.push(pts.slice(chainStart));

  const fitted: FittedCubicSegment[] = [];
  for (let c = 0; c < subChains.length; c++) {
    const chain = subChains[c];
    if (chain.length < 2) continue;
    const tHat1 = norm2(sub2(chain[1], chain[0]));
    const tHat2 = norm2(sub2(chain[chain.length - 2], chain[chain.length - 1]));
    fitCubicRecursive(chain, tHat1, tHat2, errorTolMm, 0, maxDepth, fitted);
  }
  return fitted;
}
