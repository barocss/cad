// Rotation-Minimizing Frame (RMF) construction plane along an arbitrary 3D NURBS curve.
// Supports normalized arc-length ratio t in [0, 1] or exact arc-length distanceMm (with fromEnd, flip, & periodic seam closure).
import { KernelError } from '../../core/barocss-error.js';
import { curveD1Evaluator } from '../../core/derivatives.js';
import { curveDomain, curveEvaluator, evaluateCurve, validateCurve } from '../../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../../core/vec3.js';
import type { Curve, Point } from '../../types.js';

export const PlaneAlongPathDiagnosticCode = Object.freeze({
  INPUT: 'INPUT',
  RANGE: 'RANGE',
  DEGENERATE: 'DEGENERATE',
  BUDGET: 'BUDGET',
} as const);
export type PlaneAlongPathDiagnosticCode =
  typeof PlaneAlongPathDiagnosticCode[keyof typeof PlaneAlongPathDiagnosticCode];

export class PlaneAlongPathError extends KernelError {
  readonly code: PlaneAlongPathDiagnosticCode;
  constructor(code: PlaneAlongPathDiagnosticCode, detail: string, cause?: unknown) {
    super(('Plane along path: ' + detail).slice(0, 1024), cause === undefined ? undefined : { cause });
    this.name = 'PlaneAlongPathError';
    this.code = code;
  }
}

export interface PlaneAlongPathOptions {
  /** Normalized arc-length ratio in [0, 1]. Mutually exclusive with distanceMm. */
  readonly t?: number;
  /** Exact arc-length distance in mm from path start (or end when fromEnd is true). Mutually exclusive with t. */
  readonly distanceMm?: number;
  /** Measure t or distanceMm from the end of the path instead of the start (default false). */
  readonly fromEnd?: boolean;
  /** Flip the plane normal (normal = -T(s), xAxis = -X_rmf(s), preserving right-handed Y). */
  readonly flip?: boolean;
  /** Optional non-zero hint direction for initial RMF X/Y orientation (ignored if collinear with start tangent). */
  readonly referenceDirection?: Point;
  /** Arc-length quadrature and inversion tolerance in mm (default 1e-8, must be positive finite, clamped to [1e-11, 1e-4]). */
  readonly toleranceMm?: number;
  /** Distribute spherical holonomy twist uniformly over s/L on closed G1 3D loops so t=0 and t=1 frames match (default true). */
  readonly closePeriodicLoop?: boolean;
}

export interface PlaneAlongPathResult {
  readonly origin: Point;
  readonly normal: Point;
  readonly xAxis: Point;
  readonly yAxis: Point;
  /** Curve knot parameter u at the evaluated station. */
  readonly parameter: number;
  /** Arc length in mm from curve start to the evaluated station. */
  readonly arcLength: number;
  /** Total arc length of the curve in mm. */
  readonly totalLength: number;
  /** Normalized arc-length ratio arcLength / totalLength in [0, 1]. */
  readonly ratio: number;
}

export interface CurveArcLengthPanel {
  readonly u0: number;
  readonly u1: number;
  readonly s0: number;
  readonly s1: number;
  readonly length: number;
  readonly spanIndex: number;
}

export interface CurveArcLengthTable {
  readonly totalLength: number;
  readonly breaks: readonly number[];
  readonly panels: readonly CurveArcLengthPanel[];
}

const G3_NODE = Math.sqrt(3 / 5);
const G5_OUTER = Math.sqrt(5 + 2 * Math.sqrt(10 / 7)) / 3;
const G5_INNER = Math.sqrt(5 - 2 * Math.sqrt(10 / 7)) / 3;
const GL7_NODES = [-G5_OUTER, -G3_NODE, -G5_INNER, 0, G5_INNER, G3_NODE, G5_OUTER] as const;
const G3_WEIGHTS = [5 / 9, 8 / 9, 5 / 9] as const;
const G5_OUTER_W = (322 - 13 * Math.sqrt(70)) / 900;
const G5_INNER_W = (322 + 13 * Math.sqrt(70)) / 900;
const G5_WEIGHTS = [G5_OUTER_W, G5_INNER_W, 128 / 225, G5_INNER_W, G5_OUTER_W] as const;
const G5_NODES = [-G5_OUTER, -G5_INNER, 0, G5_INNER, G5_OUTER] as const;

const MAX_PANELS = 8192;
const MAX_DEPTH = 48;
const MAX_TURN_RAD = 0.05;
const MIN_RMF_STEPS_PER_SPAN = 16;
const MAX_RMF_STEPS = 4096;

function fail(code: PlaneAlongPathDiagnosticCode, detail: string, cause?: unknown): never {
  throw new PlaneAlongPathError(code, detail, cause);
}

interface NormalizedCurveDomain {
  readonly origCurve: Curve;
  readonly normCurve: Curve;
  readonly uMin: number;
  readonly uMax: number;
  readonly isIdentity: boolean;
  readonly fromNorm: (tau: number) => number;
}

/** Affinely map an arbitrary validated NURBS knot domain [uMin, uMax] onto [0, 1] without losing span separation. */
function normalizeCurveDomain(curve: Curve): NormalizedCurveDomain {
  const p = curve.degree;
  const n = curve.controlPoints.length;
  const uMin = curve.knots[p];
  const uMax = curve.knots[n];
  if (uMin === 0 && uMax === 1) {
    return {
      origCurve: curve,
      normCurve: curve,
      uMin,
      uMax,
      isIdentity: true,
      fromNorm: tau => tau,
    };
  }

  const uSpan = uMax - uMin;
  let toNorm: (u: number) => number;
  let fromNorm: (tau: number) => number;
  if (Number.isFinite(uSpan) && uSpan > 0) {
    toNorm = u => (u <= uMin ? 0 : u >= uMax ? 1 : Math.min(1, Math.max(0, (u - uMin) / uSpan)));
    fromNorm = tau => {
      if (tau <= 0) return uMin;
      if (tau >= 1) return uMax;
      const raw = tau <= 0.5 ? uMin + tau * uSpan : uMax - (1 - tau) * uSpan;
      return Math.min(uMax, Math.max(uMin, raw));
    };
  } else {
    const scaleFactor = Math.max(Math.abs(uMin), Math.abs(uMax));
    const u0s = uMin / scaleFactor;
    const u1s = uMax / scaleFactor;
    const spanS = u1s - u0s;
    toNorm = u => (u <= uMin ? 0 : u >= uMax ? 1 : Math.min(1, Math.max(0, (u / scaleFactor - u0s) / spanS)));
    fromNorm = tau => {
      if (tau <= 0) return uMin;
      if (tau >= 1) return uMax;
      const s = tau <= 0.5 ? u0s + tau * spanS : u1s - (1 - tau) * spanS;
      return Math.min(uMax, Math.max(uMin, s * scaleFactor));
    };
  }

  const normKnots = new Array<number>(curve.knots.length);
  for (let i = 0; i < curve.knots.length; i++) {
    if (i <= p) {
      normKnots[i] = 0;
    } else if (i >= n) {
      normKnots[i] = 1;
    } else {
      const k = curve.knots[i];
      const prevK = curve.knots[i - 1];
      const nk = k === prevK ? normKnots[i - 1] : toNorm(k);
      if (!Number.isFinite(nk) || (k > prevK && !(nk > normKnots[i - 1])) || !(nk > 0 && nk < 1)) {
        fail('DEGENERATE', 'Curve knot domain lacks floating-point precision to preserve distinct knot spans.');
      }
      normKnots[i] = nk;
    }
  }
  if (curve.knots[n] > curve.knots[n - 1] && !(normKnots[n] > normKnots[n - 1])) {
    fail('DEGENERATE', 'Curve knot domain lacks floating-point precision to preserve distinct knot spans.');
  }

  return {
    origCurve: curve,
    normCurve: { ...curve, knots: normKnots },
    uMin,
    uMax,
    isIdentity: false,
    fromNorm,
  };
}

function distinctBreaks(curve: Curve): number[] {
  const [u0, u1] = curveDomain(curve);
  const breaks = [u0];
  for (const knot of curve.knots) {
    if (knot > u0 && knot < u1 && knot !== breaks[breaks.length - 1]) breaks.push(knot);
  }
  breaks.push(u1);
  return breaks;
}

function spanSpeed(
  evalD1: (u: number) => { point: Point; derivative: Point },
  u: number,
): number {
  const { derivative } = evalD1(u);
  const s = len(derivative);
  if (!Number.isFinite(s)) fail('DEGENERATE', 'Curve derivative speed is not finite.');
  return s;
}

function integrateG5(
  evalPt: (u: number) => Point,
  evalD1: (u: number) => { point: Point; derivative: Point },
  a: number,
  b: number,
): number {
  const width = b - a;
  if (!(width > 0)) return 0;
  const half = 0.5 * width;
  const mid = a + half;
  if (!(mid > a && mid < b)) {
    const chord = len(sub(evalPt(b), evalPt(a)));
    if (!Number.isFinite(chord)) fail('DEGENERATE', 'Curve segment length is not finite.');
    return chord;
  }
  let sum = 0;
  for (let i = 0; i < 5; i++) {
    const u = i === 2 ? mid : mid + half * G5_NODES[i];
    sum += G5_WEIGHTS[i] * spanSpeed(evalD1, u > a && u < b ? u : mid);
  }
  return half * sum;
}

function integratePair(
  evalPt: (u: number) => Point,
  evalD1: (u: number) => { point: Point; derivative: Point },
  a: number,
  b: number,
): { q3: number; q5: number; err: number } {
  const width = b - a;
  if (!(width > 0)) return { q3: 0, q5: 0, err: 0 };
  const half = 0.5 * width;
  const mid = a + half;
  if (!(mid > a && mid < b)) {
    const chord = len(sub(evalPt(b), evalPt(a)));
    if (!Number.isFinite(chord)) fail('DEGENERATE', 'Curve segment length is not finite.');
    return { q3: chord, q5: chord, err: 0 };
  }
  const speeds = GL7_NODES.map((node, idx) => {
    const u = idx === 3 ? mid : mid + half * node;
    return spanSpeed(evalD1, u > a && u < b ? u : mid);
  });
  const q3 = half * (G3_WEIGHTS[0] * speeds[1] + G3_WEIGHTS[1] * speeds[3] + G3_WEIGHTS[2] * speeds[5]);
  const q5 = half * (
    G5_WEIGHTS[0] * speeds[0]
    + G5_WEIGHTS[1] * speeds[2]
    + G5_WEIGHTS[2] * speeds[3]
    + G5_WEIGHTS[3] * speeds[4]
    + G5_WEIGHTS[4] * speeds[6]
  );
  // Two-chord midpoint polyline lower bound prevents missing high-weight rational boundary-layer spikes
  const pA = evalPt(a);
  const pMid = evalPt(mid);
  const pB = evalPt(b);
  const twoChord = len(sub(pMid, pA)) + len(sub(pB, pMid));
  if (!Number.isFinite(twoChord)) fail('DEGENERATE', 'Curve segment chord length is not finite.');
  const chordShortfall = Math.max(0, twoChord - q5);
  return { q3, q5, err: Math.max(Math.abs(q5 - q3), chordShortfall) };
}

function measureNormalizedArcLength(normCurve: Curve, tol: number): CurveArcLengthTable {
  const breaks = distinctBreaks(normCurve);
  const evalPt = curveEvaluator(normCurve);
  const evalD1 = curveD1Evaluator(normCurve);

  interface RawPanel {
    u0: number;
    u1: number;
    length: number;
    err: number;
    depth: number;
    spanIndex: number;
  }

  const stack: RawPanel[] = [];
  const initialCount = breaks.length - 1;
  const panelTol = tol / Math.max(1, initialCount);

  for (let s = 0; s < initialCount; s++) {
    const u0 = breaks[s];
    const u1 = breaks[s + 1];
    const { q5, err } = integratePair(evalPt, evalD1, u0, u1);
    stack.push({ u0, u1, length: q5, err, depth: 0, spanIndex: s });
  }

  // Adaptive refinement on panels exceeding error threshold.
  const refined: RawPanel[] = [];
  let totalPanels = stack.length;
  let hitBudgetLimit = false;
  // Process in span order using an explicit LIFO stack reversed per span.
  for (let i = 0; i < stack.length; i++) {
    const work: RawPanel[] = [stack[i]];
    while (work.length > 0) {
      const p = work.pop()!;
      const spanWidth = breaks[p.spanIndex + 1] - breaks[p.spanIndex];
      const localTol = Math.max(
        spanWidth > 0 ? panelTol * ((p.u1 - p.u0) / spanWidth) : 0,
        1e-12 * Math.max(1, p.length),
      );
      if (p.err <= localTol) {
        refined.push(p);
        continue;
      }
      if (p.depth >= MAX_DEPTH || totalPanels >= MAX_PANELS) {
        hitBudgetLimit = true;
        refined.push(p);
        continue;
      }
      const mid = 0.5 * (p.u0 + p.u1);
      if (!(mid > p.u0 && mid < p.u1)) {
        // Floating-point underflow of parameter interval: use geometric chord fallback
        const chord = len(sub(evalPt(p.u1), evalPt(p.u0)));
        refined.push({ ...p, length: Math.max(p.length, chord), err: 0 });
        continue;
      }
      const left = integratePair(evalPt, evalD1, p.u0, mid);
      const right = integratePair(evalPt, evalD1, mid, p.u1);
      totalPanels++;
      work.push(
        { u0: mid, u1: p.u1, length: right.q5, err: right.err, depth: p.depth + 1, spanIndex: p.spanIndex },
        { u0: p.u0, u1: mid, length: left.q5, err: left.err, depth: p.depth + 1, spanIndex: p.spanIndex },
      );
    }
  }

  let residualErr = 0;
  let acc = 0;
  const panels: CurveArcLengthPanel[] = refined.map(p => {
    residualErr += p.err;
    const s0 = acc;
    acc += p.length;
    return { u0: p.u0, u1: p.u1, s0, s1: acc, length: p.length, spanIndex: p.spanIndex };
  });

  if (hitBudgetLimit && residualErr > Math.max(tol * 16, 1e-4)) {
    fail(
      'BUDGET',
      `Arc-length quadrature budget exhausted before reaching tolerance (${tol} mm; residual error ${residualErr.toExponential(3)} mm).`,
    );
  }

  return { totalLength: acc, breaks, panels };
}

/** Measure exact arc length of any valid degree 1..5 NURBS curve via adaptive Gauss-Legendre quadrature. */
export function measureCurveArcLength(curve: Curve, toleranceMm = 1e-8): CurveArcLengthTable {
  if (typeof toleranceMm !== 'number' || !Number.isFinite(toleranceMm) || toleranceMm <= 0) {
    fail('RANGE', 'toleranceMm must be a positive finite number.');
  }
  try {
    validateCurve(curve);
  } catch (cause) {
    fail('INPUT', cause instanceof Error ? cause.message : 'Invalid NURBS curve.', cause);
  }
  const tol = Math.min(1e-4, Math.max(1e-11, toleranceMm));
  const norm = normalizeCurveDomain(curve);
  const normTable = measureNormalizedArcLength(norm.normCurve, tol);
  if (norm.isIdentity) return normTable;

  const breaks = distinctBreaks(curve);
  const panels: CurveArcLengthPanel[] = [];
  let carryLength = 0;
  for (const np of normTable.panels) {
    const u0 = norm.fromNorm(np.u0);
    const u1 = norm.fromNorm(np.u1);
    const lenWithCarry = carryLength + np.length;
    if (u1 > u0) {
      const s0 = panels.length > 0 ? panels[panels.length - 1].s1 : 0;
      const s1 = s0 + lenWithCarry;
      panels.push({ u0, u1, s0, s1, length: lenWithCarry, spanIndex: np.spanIndex });
      carryLength = 0;
    } else if (panels.length > 0) {
      const prev = panels[panels.length - 1];
      const length = prev.length + lenWithCarry;
      panels[panels.length - 1] = { ...prev, s1: prev.s0 + length, length };
      carryLength = 0;
    } else {
      carryLength = lenWithCarry;
    }
  }
  if (panels.length === 0) {
    panels.push({
      u0: norm.uMin,
      u1: norm.uMax,
      s0: 0,
      s1: normTable.totalLength,
      length: normTable.totalLength,
      spanIndex: 0,
    });
  }
  return { totalLength: normTable.totalLength, breaks, panels };
}

/** Invert arc length s in [0, totalLength] to curve parameter u via safeguarded Newton-Raphson. */
function invertArcLength(
  curve: Curve,
  table: CurveArcLengthTable,
  evalPt: (u: number) => Point,
  evalD1: (u: number) => { point: Point; derivative: Point },
  sTarget: number,
  tolMm: number,
): number {
  const [uMin, uMax] = curveDomain(curve);
  if (sTarget <= 0) return uMin;
  if (sTarget >= table.totalLength) return uMax;

  // Binary search panel containing sTarget.
  let loIdx = 0;
  let hiIdx = table.panels.length - 1;
  while (loIdx < hiIdx) {
    const midIdx = (loIdx + hiIdx) >> 1;
    if (table.panels[midIdx].s1 < sTarget) loIdx = midIdx + 1;
    else hiIdx = midIdx;
  }
  const panel = table.panels[loIdx];
  const localTarget = sTarget - panel.s0;
  if (localTarget <= 0) return panel.u0;
  if (localTarget >= panel.length) return panel.u1;

  const invTol = Math.min(1e-10, tolMm * 0.01);

  let lo = panel.u0;
  let hi = panel.u1;
  let u = lo + (hi - lo) * (localTarget / panel.length);
  if (!(u > lo && u < hi)) u = 0.5 * (lo + hi);

  let bestU = localTarget <= 0.5 * panel.length ? lo : hi;
  let bestAbsErr = Math.min(localTarget, panel.length - localTarget);

  if (u > lo && u < hi) {
    for (let iter = 0; iter < 64; iter++) {
      const sCur = integrateG5(evalPt, evalD1, panel.u0, u);
      const res = sCur - localTarget;
      const absRes = Math.abs(res);
      if (absRes < bestAbsErr) {
        bestAbsErr = absRes;
        bestU = u;
      }
      if (absRes <= invTol) break;

      if (res < 0) lo = u;
      else hi = u;

      const mid = 0.5 * (lo + hi);
      if (!(mid > lo && mid < hi)) break;

      // Safeguarded Newton step using analytic curve speed at interior parameter u.
      let next = mid;
      if (u > panel.u0 && u < panel.u1) {
        const speed = spanSpeed(evalD1, u);
        if (speed > 1e-12) {
          const candidate = u - res / speed;
          if (candidate > lo && candidate < hi && candidate !== u) next = candidate;
        }
      }
      u = next;
    }
  }

  if (bestAbsErr > tolMm) {
    fail(
      'BUDGET',
      `Arc-length inversion could not meet tolerance (${tolMm} mm; remaining error ${bestAbsErr.toExponential(3)} mm).`,
    );
  }
  return bestU;
}

/** Evaluate point and unit tangent safely inside a smooth span [spanLo, spanHi], handling C0 knots and degenerate endpoints. */
function evalSpanState(
  evalPt: (u: number) => Point,
  evalD1: (u: number) => { point: Point; derivative: Point },
  u: number,
  spanLo: number,
  spanHi: number,
  side: 'right' | 'left',
): { point: Point; tangent: Point } {
  const width = spanHi - spanLo;
  const point = evalPt(u);

  const tryTangent = (param: number): Point | null => {
    try {
      const d = evalD1(param).derivative;
      const l = len(d);
      return Number.isFinite(l) && l > 1e-12 ? [d[0] / l, d[1] / l, d[2] / l] : null;
    } catch {
      return null;
    }
  };

  // Strictly interior of the span: direct D1 is exact.
  if (u > spanLo && u < spanHi) {
    const t = tryTangent(u);
    if (t) return { point, tangent: t };
  }

  // At span boundary (possibly C0 knot or endpoint): try direct first if endpoint, else step strictly inward.
  const epsSteps = [1e-12, 1e-11, 1e-10, 1e-9, 1e-8, 1e-7, 1e-6, 1e-5, 1e-4, 1e-3, 0.1, 0.5];
  const dir = side === 'right' ? 1 : -1;
  // Direct evaluation works at curve endpoints and C1+ interior knots, but for C0 interior knots it throws.
  const direct = tryTangent(u);
  if (direct) return { point, tangent: direct };

  for (const frac of epsSteps) {
    const shifted = Math.min(spanHi, Math.max(spanLo, u + dir * frac * width));
    if (shifted > spanLo && shifted < spanHi) {
      const t = tryTangent(shifted);
      if (t) return { point, tangent: t };
    }
  }

  // Final chord fallback inside the span.
  const probe = side === 'right' ? Math.min(spanHi, u + 1e-4 * width) : Math.max(spanLo, u - 1e-4 * width);
  const chord = side === 'right' ? sub(evalPt(probe), point) : sub(point, evalPt(probe));
  const cl = len(chord);
  if (cl > 1e-12) return { point, tangent: [chord[0] / cl, chord[1] / cl, chord[2] / cl] };
  fail('DEGENERATE', 'Curve has zero tangent vector at the requested location.');
}

/** Rotate vector v by the minimal rotation that maps unit vector tFrom onto unit vector tTo. */
function transportAcrossCorner(r: Point, tFrom: Point, tTo: Point): Point {
  const axis = cross(tFrom, tTo);
  const sinA = len(axis);
  const cosA = Math.max(-1, Math.min(1, dot(tFrom, tTo)));
  let next = r;
  if (sinA > 1e-12) {
    const k = scale(axis, 1 / sinA);
    // Rodrigues rotation formula: r*cosA + (k x r)*sinA + k*(k.r)*(1 - cosA)
    next = add(add(scale(r, cosA), scale(cross(k, r), sinA)), scale(k, dot(k, r) * (1 - cosA)));
  } else if (cosA < 0) {
    // 180-degree reversal: reflect across r's orthogonal plane (keep r unchanged, since r is already perpendicular to tFrom = -tTo).
    next = r;
  }
  const orth = sub(next, scale(tTo, dot(next, tTo)));
  const ol = len(orth);
  return ol > 1e-12 ? [orth[0] / ol, orth[1] / ol, orth[2] / ol] : r;
}

/** One Wang et al. (2008) double-reflection RMF transport step from (p0, t0, r0) to (p1, t1). */
function doubleReflectionStep(p0: Point, t0: Point, r0: Point, p1: Point, t1: Point): Point {
  const v1 = sub(p1, p0);
  const c1 = dot(v1, v1);
  if (c1 <= 1e-24) return transportAcrossCorner(r0, t0, t1);
  const rL = sub(r0, scale(v1, (2 / c1) * dot(v1, r0)));
  const tL = sub(t0, scale(v1, (2 / c1) * dot(v1, t0)));
  const v2 = sub(t1, tL);
  const c2 = dot(v2, v2);
  const rNext = c2 > 1e-24 ? sub(rL, scale(v2, (2 / c2) * dot(v2, rL))) : rL;
  const orth = sub(rNext, scale(t1, dot(rNext, t1)));
  const ol = len(orth);
  if (ol <= 1e-12) return transportAcrossCorner(r0, t0, t1);
  return [orth[0] / ol, orth[1] / ol, orth[2] / ol];
}

/** Canonical initial local X axis perpendicular to t0, matching XY/XZ/YZ standard plane conventions. */
function initialRmfX(t0: Point, referenceDirection?: Point): Point {
  if (referenceDirection !== undefined) {
    if (
      !Array.isArray(referenceDirection) ||
      referenceDirection.length !== 3 ||
      !referenceDirection.every(Number.isFinite) ||
      len(referenceDirection) <= 1e-12
    ) {
      fail('INPUT', 'referenceDirection must be a non-zero finite [x, y, z] vector.');
    }
    const refUnit = unit(referenceDirection);
    const proj = sub(refUnit, scale(t0, dot(refUnit, t0)));
    const pl = len(proj);
    if (pl > 1e-6) return [proj[0] / pl, proj[1] / pl, proj[2] / pl];
  }
  const up: Point = Math.abs(t0[2]) < 1 - 1e-6 ? [0, 0, 1] : [0, 1, 0];
  return unit(cross(up, t0));
}

/** Transport initial frame (startState, startX) along normalized domain breaks up to tauEnd. */
function transportRmfToParameter(
  evalPt: (u: number) => Point,
  evalD1: (u: number) => { point: Point; derivative: Point },
  breaks: readonly number[],
  startState: { point: Point; tangent: Point },
  startX: Point,
  tauEnd: number,
): { state: { point: Point; tangent: Point }; x: Point } {
  let curState = startState;
  let curX = startX;
  let stepCount = 0;
  const spanCount = breaks.length - 1;

  if (tauEnd > breaks[0]) {
    const totalDomainSpan = breaks[spanCount] - breaks[0];
    for (let s = 0; s < spanCount; s++) {
      const a = breaks[s];
      const b = breaks[s + 1];
      if (tauEnd <= a) break;
      const segEnd = Math.min(b, tauEnd);
      if (!(segEnd > a)) break;

      if (s > 0) {
        const entry = evalSpanState(evalPt, evalD1, a, a, b, 'right');
        curX = transportAcrossCorner(curX, curState.tangent, entry.tangent);
        curState = entry;
      }

      const spanSteps = Math.max(MIN_RMF_STEPS_PER_SPAN, Math.ceil((64 * (segEnd - a)) / totalDomainSpan));
      const uStack: number[] = [];
      for (let k = spanSteps; k >= 1; k--) {
        uStack.push(k === spanSteps ? segEnd : a + ((segEnd - a) * k) / spanSteps);
      }

      let curU = a;
      while (uStack.length > 0) {
        const nextU = uStack.pop()!;
        if (nextU <= curU) continue;
        const isSpanEnd = nextU === segEnd;
        const nextState = evalSpanState(evalPt, evalD1, nextU, a, b, isSpanEnd ? 'left' : 'right');
        const cosAngle = Math.max(-1, Math.min(1, dot(curState.tangent, nextState.tangent)));
        const turnRad = Math.acos(cosAngle);
        if (turnRad > MAX_TURN_RAD && stepCount < MAX_RMF_STEPS && nextU - curU > 1e-10 * (b - a)) {
          const midU = 0.5 * (curU + nextU);
          if (midU > curU && midU < nextU) {
            uStack.push(nextU, midU);
            continue;
          }
        }
        curX = doubleReflectionStep(curState.point, curState.tangent, curX, nextState.point, nextState.tangent);
        curState = nextState;
        curU = nextU;
        stepCount++;
      }

      if (tauEnd <= b) break;
    }
  }

  return { state: curState, x: curX };
}

function cleanVector(v: Point): Point {
  return v.map(c => (Math.abs(c) < 1e-12 ? 0 : Math.abs(Math.abs(c) - 1) < 1e-12 ? Math.sign(c) : c)) as Point;
}

/**
 * Evaluate a stable Rotation-Minimizing Frame (RMF) construction plane perpendicular to a 3D NURBS curve
 * at either normalized arc-length ratio `t in [0, 1]` or exact arc-length `distanceMm`.
 */
export function evaluatePlaneAlongPath(curve: Curve, options: PlaneAlongPathOptions): PlaneAlongPathResult {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    fail('INPUT', 'Options object is required.');
  }
  const hasT = options.t !== undefined;
  const hasDist = options.distanceMm !== undefined;
  if (hasT === hasDist) {
    fail('INPUT', 'Specify exactly one of t (in [0, 1]) or distanceMm.');
  }
  if (hasT) {
    if (typeof options.t !== 'number' || !Number.isFinite(options.t) || options.t < 0 || options.t > 1) {
      fail('RANGE', 't must be a finite number in [0, 1].');
    }
  }
  if (hasDist) {
    if (typeof options.distanceMm !== 'number' || !Number.isFinite(options.distanceMm) || options.distanceMm < 0) {
      fail('RANGE', 'distanceMm must be a finite non-negative number.');
    }
  }
  if (options.fromEnd !== undefined && typeof options.fromEnd !== 'boolean') {
    fail('INPUT', 'fromEnd must be a boolean.');
  }
  if (options.flip !== undefined && typeof options.flip !== 'boolean') {
    fail('INPUT', 'flip must be a boolean.');
  }
  if (options.closePeriodicLoop !== undefined && typeof options.closePeriodicLoop !== 'boolean') {
    fail('INPUT', 'closePeriodicLoop must be a boolean.');
  }
  if (options.toleranceMm !== undefined) {
    if (typeof options.toleranceMm !== 'number' || !Number.isFinite(options.toleranceMm) || options.toleranceMm <= 0) {
      fail('RANGE', 'toleranceMm must be a positive finite number.');
    }
  }

  try {
    validateCurve(curve);
  } catch (cause) {
    fail('INPUT', cause instanceof Error ? cause.message : 'Invalid NURBS curve.', cause);
  }
  const tolMm = options.toleranceMm !== undefined
    ? Math.min(1e-4, Math.max(1e-11, options.toleranceMm))
    : 1e-8;
  const norm = normalizeCurveDomain(curve);
  const table = measureNormalizedArcLength(norm.normCurve, tolMm);
  if (!(table.totalLength > 1e-12)) {
    fail('DEGENERATE', 'Path curve has zero arc length.');
  }

  const fromEnd = options.fromEnd === true;
  const flip = options.flip === true;
  let sTarget: number;
  if (hasDist) {
    const d = options.distanceMm!;
    if (d > table.totalLength + 1e-6) {
      fail('RANGE', `distanceMm (${d} mm) exceeds path arc length (${table.totalLength.toFixed(6)} mm).`);
    }
    const clampedD = Math.min(table.totalLength, Math.max(0, d));
    sTarget = fromEnd ? table.totalLength - clampedD : clampedD;
  } else {
    const ratio = fromEnd ? 1 - options.t! : options.t!;
    sTarget = ratio * table.totalLength;
  }
  sTarget = Math.min(table.totalLength, Math.max(0, sTarget));

  const evalPt = curveEvaluator(norm.normCurve);
  const evalD1 = curveD1Evaluator(norm.normCurve);
  const tauTarget = invertArcLength(norm.normCurve, table, evalPt, evalD1, sTarget, tolMm);
  const uTarget = sTarget <= 0
    ? norm.uMin
    : sTarget >= table.totalLength
      ? norm.uMax
      : norm.fromNorm(tauTarget);

  const breaks = table.breaks;
  const spanCount = breaks.length - 1;

  // Start state at u0 in span 0 (validates referenceDirection immediately even when tauTarget === 0).
  const startState = evalSpanState(evalPt, evalD1, breaks[0], breaks[0], breaks[1], 'right');
  const startX = initialRmfX(startState.tangent, options.referenceDirection);

  const transported = transportRmfToParameter(evalPt, evalD1, breaks, startState, startX, tauTarget);
  let curState = transported.state;
  let curX = transported.x;

  const ratio = table.totalLength > 0 ? sTarget / table.totalLength : 0;

  // Periodic holonomy twist compensation on closed G1 3D loops (default enabled; zero effect on planar circles)
  if (options.closePeriodicLoop !== false && ratio > 0) {
    const endState = evalSpanState(
      evalPt,
      evalD1,
      breaks[spanCount],
      breaks[spanCount - 1],
      breaks[spanCount],
      'left',
    );
    const seamGap = len(sub(endState.point, startState.point));
    const seamCos = dot(startState.tangent, endState.tangent);
    if (seamGap <= Math.max(1e-6, 1e-6 * table.totalLength) && seamCos >= 1 - 1e-6) {
      const fullLoop =
        tauTarget >= breaks[spanCount]
          ? transported
          : transportRmfToParameter(evalPt, evalD1, breaks, startState, startX, breaks[spanCount]);
      const xEndAligned = transportAcrossCorner(fullLoop.x, fullLoop.state.tangent, startState.tangent);
      const y0 = unit(cross(startState.tangent, startX));
      const holonomyRad = Math.atan2(dot(xEndAligned, y0), dot(xEndAligned, startX));
      if (Math.abs(holonomyRad) > 1e-12) {
        if (sTarget >= table.totalLength) {
          curState = startState;
          curX = startX;
        } else {
          const thetaCorr = -ratio * holonomyRad;
          const curY = unit(cross(curState.tangent, curX));
          curX = add(scale(curX, Math.cos(thetaCorr)), scale(curY, Math.sin(thetaCorr)));
        }
      }
    }
  }

  const origin: Point = [curState.point[0], curState.point[1], curState.point[2]];
  if (sTarget > 0 && sTarget < table.totalLength && !norm.isIdentity) {
    if ((uTarget <= norm.uMin || uTarget >= norm.uMax) && Math.min(sTarget, table.totalLength - sTarget) > tolMm) {
      fail(
        'DEGENERATE',
        'Path knot parameterization lacks floating-point precision to distinguish interior station from endpoint.',
      );
    }
    let origPoint: Point;
    try {
      origPoint = evaluateCurve(curve, uTarget);
    } catch (cause) {
      fail(
        'DEGENERATE',
        cause instanceof Error ? cause.message : 'Curve evaluation failed at mapped knot parameter.',
        cause,
      );
    }
    const paramErrMm = len(sub(origin, origPoint));
    const paramTolMm = Math.min(1e-3, Math.max(1e-6, 0.25 * Math.min(sTarget, table.totalLength - sTarget)));
    if (!Number.isFinite(paramErrMm) || paramErrMm > paramTolMm) {
      fail(
        'DEGENERATE',
        `Path knot parameterization cannot resolve station within tolerance (parameter quantization error ${paramErrMm.toExponential(3)} mm).`,
      );
    }
  }

  let normal: Point = flip ? scale(curState.tangent, -1) : curState.tangent;
  let xAxis: Point = flip ? scale(curX, -1) : curX;
  // Final Gram-Schmidt orthogonalization & right-handed Y.
  normal = unit(normal);
  xAxis = unit(sub(xAxis, scale(normal, dot(xAxis, normal))));
  let yAxis = unit(cross(normal, xAxis));

  const cleanedN = cleanVector(normal);
  const cleanedX = cleanVector(xAxis);
  const cleanedY = cleanVector(yAxis);
  if (
    Math.abs(len(cleanedN) - 1) <= 1e-12
    && Math.abs(len(cleanedX) - 1) <= 1e-12
    && Math.abs(len(cleanedY) - 1) <= 1e-12
    && Math.abs(dot(cleanedN, cleanedX)) <= 1e-12
    && Math.abs(dot(cleanedN, cleanedY)) <= 1e-12
    && Math.abs(dot(cleanedX, cleanedY)) <= 1e-12
    && dot(cross(cleanedX, cleanedY), cleanedN) > 1 - 1e-12
  ) {
    normal = cleanedN;
    xAxis = cleanedX;
    yAxis = cleanedY;
  }

  return {
    origin,
    normal,
    xAxis,
    yAxis,
    parameter: uTarget,
    arcLength: sTarget,
    totalLength: table.totalLength,
    ratio,
  };
}
