// Rail Revolve (Layer 3 feature, #3946):
// Revolves a 3D meridian profile curve (line, arc, rational NURBS/spline — open or closed)
// around an axis while modulating radial distance along a 3D base rail trajectory (ellipse,
// rectangle/polygon, rounded rectangle, asymmetric closed freeform spline, or open rail).
//
// Mathematical foundation:
// - In 'radial-proportional' mode:
//     S(u, v) = A0 + h(v) D + (rho(v) / R0) q(u)
//   where q(u) = proj_{perp D}(Q(u) - A0). Because both q(u) and (h(v), rho(v)) are rational
//   NURBS curves, S(u, v) is an EXACT tensor-product rational NURBS surface with control net
//     P_{i,j} = A0 + h_j D + (rho_j / R0) q_i,  W_{i,j} = w_i^r * w_j^p
//   with ZERO approximation error for ellipses, polygons, rounded rectangles, and freeform splines!
//   Every degree-1 rail x degree-1 profile wall is additionally an exact analytic plane.
// - In 'rigid-offset' mode:
//     S(u, v) = A0 + h(v) D + (q(u) - R0 e_r(u)) + rho(v) e_r(u),  e_r(u) = q(u) / |q(u)|
//   fitted with endpoint-exact Hermite cubic B-splines (exact edge coincidence, C1/G1 across smooth
//   rail joins, crisp G0 creases at corners) with upfront self-intersection refusal.
import { KernelError, type KernelDiagnostic } from '../core/barocss-error.js';
import { evaluateCurveD1 } from '../core/derivatives.js';
import { curveDomain, evaluateCurve, validateCurve, validateSurface, makeCurve, makeSurface } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, subScaled, dotSub, dir3, neg, unitCross, div3, reject3, clone3, isFinitePoint3 } from '../core/vec3.js';
import { buildBrep, lineCurve, loopVectorArea, surfaceNormalAtCentre, type AnalyticSurfaceDescriptor, type Brep, type BrepFaceInput, flipSense, checkBrepStrict, brepOuterLoop, brepUse } from '../brep/brep-core.js';
import {
  bsplineBasisDers,
  buildPlaneSurface,
  clampedUniformKnots,
  normalizeBrepEdgeNames,
  solveSpdSystem,
  type BrepBodyInput,
  type BrepEdgeInput,
  type BrepVertexInput,
} from '../brep/freeform-surface-utils.js';
import { curvePiece, curveReversed } from '../nurbs/curves/curve-segment.js';
import { linearToleranceMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';

export type RailRevolveScaleMode = 'radial-proportional' | 'rigid-offset';

export type RailRevolveRefusal =
  | 'RAIL_REVOLVE_INVALID_INPUT'
  | 'RAIL_REVOLVE_PROFILE_INVALID'
  | 'RAIL_REVOLVE_RAIL_INVALID'
  | 'RAIL_REVOLVE_RAIL_NOT_STAR_SHAPED'
  | 'RAIL_REVOLVE_SELF_INTERSECTION'
  | 'RAIL_REVOLVE_OPEN_SOLID';

export type RailRevolveRefusalCode = RailRevolveRefusal;

export interface RailRevolveAxis {
  readonly origin: Point;
  readonly direction: Point;
}

export interface RailRevolveOptions {
  readonly id?: string;
  readonly axis: RailRevolveAxis;
  /** Side profile curve or connected chain of 3D NURBS curves (line, arc, spline/NURBS). */
  readonly profileCurve: Curve | readonly Curve[];
  /** Base rail curve or connected chain of 3D NURBS curves (ellipse, polygon, rounded-rect, freeform spline, open/closed). */
  readonly railCurve: Curve | readonly Curve[];
  /** Radial modulation law: proportional R(theta)/R0 (default) or rigid radial translation R(theta) - R0. */
  readonly scaleMode?: RailRevolveScaleMode;
  /** Optional explicit profile baseline radius R0 (> 0). Defaults to rail radius along profile meridian. */
  readonly referenceRadius?: number;
  /** Optional partial revolve angle in degrees in (0, 360]. Defaults to full rail span. */
  readonly angleDeg?: number;
  /** Cap open ends when creating a closed solid (default: true). */
  readonly capEnds?: boolean;
  /** Return a closed manifold solid B-Rep when true (default), or an open surface body when false. */
  readonly solid?: boolean;
  readonly tolerance?: number;
}

export interface RailRevolveReport {
  readonly scaleMode: RailRevolveScaleMode;
  readonly solid: boolean;
  readonly capEnds: boolean;
  readonly closedRail: boolean;
  readonly closedProfile: boolean;
  readonly exactEllipticalRail: boolean;
  readonly referenceRadius: number;
  readonly railSweepRad: number;
  readonly railSegmentCount: number;
  readonly creaseCount: number;
  readonly poleCount: number;
  readonly faceCount: number;
  readonly edgeCount: number;
}

export interface RailRevolveResult {
  readonly brep: Brep;
  readonly report: RailRevolveReport;
}

export interface EllipticalRailCurveOptions {
  readonly id?: string;
  readonly center: Point;
  /** Major axis direction (will be projected perpendicular to normal and normalized). */
  readonly majorAxis: Point;
  /** Plane normal (typically the revolve axis direction). */
  readonly normal: Point;
  /** Semi-axis length along majorAxis (> 0). */
  readonly radiusMajor: number;
  /** Semi-axis length along normal x majorAxis (> 0). */
  readonly radiusMinor: number;
  /** Optional start angle in radians (default: 0). */
  readonly startAngle?: number;
  /** Optional sweep angle in radians in (0, 2*PI] (default: 2*PI). */
  readonly sweepAngle?: number;
}

export class RailRevolveError extends KernelError {
  readonly refusal: 'INPUT' | 'PARAMETER' | 'GEOMETRY';
  readonly diagnosticCode: RailRevolveRefusalCode;
  constructor(
    refusal: 'INPUT' | 'PARAMETER' | 'GEOMETRY',
    diagnosticCode: RailRevolveRefusalCode,
    detail: string,
    diagnostic?: Partial<KernelDiagnostic>,
  ) {
    const diag: KernelDiagnostic = {
      diagnosticCode,
      ...(diagnostic ?? {}),
    };
    super(`[${diagnosticCode}] rail revolve: ${detail}`, { code: refusal, details: { diagnostic: diag } });
    this.name = 'RailRevolveError';
    this.refusal = refusal;
    this.diagnosticCode = diagnosticCode;
  }
}

const TAU = Math.PI * 2;
const MAX_SURFACE_AXIS_POLES = 16;
const G0_TANGENT_DOT_THRESHOLD = 1 - 1e-4; // ~0.81 deg crease threshold
const RIGID_FIT_SAMPLES = 11;
const RIGID_FIT_POLES = 11;
const RIGID_FIT_DEGREE = 3;

const isFinitePoint = isFinitePoint3;

function refuse(
  refusal: 'INPUT' | 'PARAMETER' | 'GEOMETRY',
  code: RailRevolveRefusalCode,
  detail: string,
  extra?: Partial<KernelDiagnostic>,
): never {
  throw new RailRevolveError(refusal, code, detail, extra);
}

function requirePos(v: unknown, name: string, min = 0): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || !(v > min)) {
    refuse('PARAMETER', 'RAIL_REVOLVE_INVALID_INPUT', `${name} must be > ${min} (got ${String(v)})`);
  }
  return v;
}

/**
 * Construct an exact rational quadratic NURBS elliptical rail curve in 3D space.
 * Supports full closed 2*PI ellipses (4 rational quadratic spans, 9 poles) and partial elliptical arcs.
 */
export function createEllipticalRailCurve(options: EllipticalRailCurveOptions): Curve {
  if (!options || !isFinitePoint(options.center) || !isFinitePoint(options.majorAxis) || !isFinitePoint(options.normal)) {
    refuse('INPUT', 'RAIL_REVOLVE_INVALID_INPUT', 'elliptical rail requires finite center, majorAxis, normal');
  }
  const radiusMajor = requirePos(options.radiusMajor, 'radiusMajor', 1e-9);
  const radiusMinor = requirePos(options.radiusMinor, 'radiusMinor', 1e-9);
  const nLen = len(options.normal);
  if (!(nLen > 1e-12)) refuse('INPUT', 'RAIL_REVOLVE_INVALID_INPUT', 'elliptical rail normal must be non-zero');
  const N = scale(options.normal, 1 / nLen);
  const majProj = subScaled(options.majorAxis, N, dot(options.majorAxis, N));
  const majLen = len(majProj);
  if (!(majLen > 1e-12)) refuse('INPUT', 'RAIL_REVOLVE_INVALID_INPUT', 'elliptical rail majorAxis parallel to normal');
  const E1 = div3(majProj, majLen);
  const E2 = cross(N, E1);

  const startAngle = options.startAngle ?? 0;
  const sweepAngle = options.sweepAngle ?? TAU;
  if (!Number.isFinite(startAngle) || !Number.isFinite(sweepAngle) || sweepAngle <= 1e-6 || sweepAngle > TAU + 1e-9) {
    refuse('PARAMETER', 'RAIL_REVOLVE_INVALID_INPUT', `sweepAngle must be in (0, 2*PI] (got ${String(sweepAngle)})`);
  }
  const clampedSweep = Math.min(sweepAngle, TAU);
  const spans = Math.max(1, Math.ceil(clampedSweep / (Math.PI / 2) - 1e-12));
  const dTheta = clampedSweep / spans;
  const wMid = Math.cos(dTheta / 2);

  const ptAt = (theta: number, radialScale = 1): Point =>
    add(
      options.center,
      addScaled(scale(E1, radiusMajor * radialScale * Math.cos(theta)), E2, radiusMinor * radialScale * Math.sin(theta)),
    );

  const controlPoints: Point[] = [ptAt(startAngle)];
  const weights: number[] = [1];
  const knots: number[] = [0, 0, 0];

  for (let s = 0; s < spans; s++) {
    const tMid = startAngle + dTheta * (s + 0.5);
    const tEnd = startAngle + dTheta * (s + 1);
    const isFinalClosed = Math.abs(clampedSweep - TAU) <= 1e-9 && s === spans - 1;
    controlPoints.push(ptAt(tMid, 1 / wMid), isFinalClosed ? controlPoints[0] : ptAt(tEnd));
    weights.push(wMid, 1);
    if (s < spans - 1) {
      const k = (s + 1) / spans;
      knots.push(k, k);
    }
  }
  knots.push(1, 1, 1);

  const curve: Curve = makeCurve(options.id ?? 'elliptical_rail', 2, knots, controlPoints, weights);
  validateCurve(curve);
  return curve;
}

/**
 * Construct a chain of exact degree-1 NURBS line curves from 3D polygon vertices.
 */
export function createPolygonRailCurves(
  points: readonly Point[],
  options?: { readonly id?: string; readonly closed?: boolean },
): Curve[] {
  const closed = options?.closed ?? true;
  const prefix = options?.id ?? 'poly_rail';
  if (!Array.isArray(points) || points.length < (closed ? 3 : 2) || !points.every(isFinitePoint)) {
    refuse('INPUT', 'RAIL_REVOLVE_INVALID_INPUT', 'polygon rail requires finite 3D points');
  }
  const curves: Curve[] = [];
  const count = closed ? points.length : points.length - 1;
  for (let i = 0; i < count; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    if (dist(b, a) <= 1e-9) refuse('INPUT', 'RAIL_REVOLVE_RAIL_INVALID', `zero-length rail segment ${i}`);
    curves.push(lineCurve(`${prefix}_${i}`, a, b));
  }
  return curves;
}

function curveStartPoint(c: Curve): Point {
  return c.controlPoints[0];
}

function curveEndPoint(c: Curve): Point {
  return c.controlPoints[c.controlPoints.length - 1];
}

function curveUnitTangentAt(c: Curve, u: number, fromRight: boolean): Point | null {
  const [u0, u1] = curveDomain(c);
  const span = u1 - u0;
  if (!(span > 0)) return null;
  const eps = Math.min(span * 1e-5, 1e-7);
  const uEval = fromRight ? Math.min(u1, u + eps) : Math.max(u0, u - eps);
  try {
    const d1 = evaluateCurveD1(c, uEval).derivative;
    const l = len(d1);
    if (Number.isFinite(l) && l > 1e-12) return div3(d1, l);
  } catch {
    // Fallback to chord difference below
  }
  const a = evaluateCurve(c, Math.max(u0, uEval - eps));
  const b = evaluateCurve(c, Math.min(u1, uEval + eps));
  const d = sub(b, a);
  const l = len(d);
  return Number.isFinite(l) && l > 1e-12 ? div3(d, l) : null;
}

/** Find interior knot values with multiplicity >= degree (C0 breaks, including all polyline vertices). */
function c0InteriorBreaks(c: Curve): number[] {
  const p = c.degree;
  const [u0, u1] = curveDomain(c);
  const breaks: number[] = [];
  let i = p + 1;
  const limit = c.knots.length - p - 1;
  while (i < limit) {
    const u = c.knots[i];
    let mult = 1;
    while (i + mult < limit && Math.abs(c.knots[i + mult] - u) <= 1e-12) mult++;
    if (u > u0 + 1e-12 && u < u1 - 1e-12) {
      if (p === 1 || mult >= p) {
        if (p === 1) {
          breaks.push(u);
        } else {
          // For degree >= 2, split at C0 knot breaks only when tangents actually have a G0 crease.
          const tL = curveUnitTangentAt(c, u, false);
          const tR = curveUnitTangentAt(c, u, true);
          if (!tL || !tR || dot(tL, tR) < G0_TANGENT_DOT_THRESHOLD) {
            breaks.push(u);
          }
        }
      }
    }
    i += mult;
  }
  return breaks;
}

/** Split a NURBS curve into pieces each having <= maxPoles control points. */
function splitCurveToMaxPoles(c: Curve, maxPoles: number, idPrefix: string): Curve[] {
  if (c.controlPoints.length <= maxPoles) return [c];
  const [u0, u1] = curveDomain(c);
  // Prefer splitting at an interior knot nearest the midpoint.
  const interior = c.knots.filter(k => k > u0 + 1e-9 * (u1 - u0) && k < u1 - 1e-9 * (u1 - u0));
  const mid = 0.5 * (u0 + u1);
  let splitU = mid;
  if (interior.length > 0) {
    splitU = interior.reduce((best, k) => (Math.abs(k - mid) < Math.abs(best - mid) ? k : best), interior[0]);
  }
  const left = curvePiece(c, u0, splitU, `${idPrefix}_a`);
  const right = curvePiece(c, splitU, u1, `${idPrefix}_b`);
  return [
    ...splitCurveToMaxPoles(left, maxPoles, `${idPrefix}_a`),
    ...splitCurveToMaxPoles(right, maxPoles, `${idPrefix}_b`),
  ];
}

/** Normalize an input curve or curve array: validate, split at G0 kinks, verify continuity, and bound poles. */
function prepareCurveChain(
  input: Curve | readonly Curve[],
  role: 'profile' | 'rail',
  tol: number,
  idPrefix: string,
): { readonly curves: Curve[]; readonly closed: boolean } {
  const code: RailRevolveRefusalCode = role === 'profile' ? 'RAIL_REVOLVE_PROFILE_INVALID' : 'RAIL_REVOLVE_RAIL_INVALID';
  const rawList: readonly Curve[] = Array.isArray(input) ? input : [input as Curve];
  if (!rawList.length) {
    refuse('INPUT', 'RAIL_REVOLVE_INVALID_INPUT', `${role}Curve must contain at least one curve`);
  }
  const splitPieces: Curve[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const c = rawList[i];
    if (!c || c.kind !== 'curve' || !Array.isArray(c.controlPoints) || !Array.isArray(c.knots) || !Array.isArray(c.weights)) {
      refuse('INPUT', 'RAIL_REVOLVE_INVALID_INPUT', `${role}Curve[${i}] must be a valid NURBS Curve`);
    }
    try {
      validateCurve(c);
    } catch (err) {
      refuse('INPUT', 'RAIL_REVOLVE_INVALID_INPUT', `${role}Curve[${i}] invalid: ${err instanceof Error ? err.message : String(err)}`);
    }
    const [u0, u1] = curveDomain(c);
    const breaks = c0InteriorBreaks(c);
    if (breaks.length === 0) {
      splitPieces.push({ ...c, id: `${idPrefix}_${splitPieces.length}` });
    } else {
      const cuts = [u0, ...breaks, u1];
      for (let k = 0; k + 1 < cuts.length; k++) {
        if (cuts[k + 1] - cuts[k] <= 1e-12) continue;
        const piece = curvePiece(c, cuts[k], cuts[k + 1], `${idPrefix}_${splitPieces.length}`);
        if (dist(curveEndPoint(piece), curveStartPoint(piece)) <= 1e-10 && piece.degree === 1) continue;
        splitPieces.push(piece);
      }
    }
  }
  if (splitPieces.length === 0) {
    refuse('GEOMETRY', code, `${role}Curve has zero length`);
  }

  const ordered: Curve[] = [splitPieces[0]];
  const snapTol = tol * 10;
  for (let i = 1; i < splitPieces.length; i++) {
    const prevEnd = curveEndPoint(ordered[ordered.length - 1]);
    const next = splitPieces[i];
    const dStart = dist(prevEnd, curveStartPoint(next));
    const dEnd = dist(prevEnd, curveEndPoint(next));
    if (dStart <= snapTol) ordered.push(next);
    else if (dEnd <= snapTol) ordered.push(curveReversed(next));
    else if (i === 1 && dist(curveStartPoint(ordered[0]), curveStartPoint(next)) <= snapTol) {
      ordered[0] = curveReversed(ordered[0]); ordered.push(next);
    } else if (i === 1 && dist(curveStartPoint(ordered[0]), curveEndPoint(next)) <= snapTol) {
      ordered[0] = curveReversed(ordered[0]); ordered.push(curveReversed(next));
    } else {
      refuse('GEOMETRY', code, `${role}Curve gap at ${i - 1}-${i} (${Math.min(dStart, dEnd).toFixed(4)} mm)`);
    }
  }

  const closed = dist(curveEndPoint(ordered[ordered.length - 1]), curveStartPoint(ordered[0])) <= tol * 10;

  // Enforce <= MAX_SURFACE_AXIS_POLES per curve segment and avoid single-segment closed self-seams.
  const bounded: Curve[] = [];
  for (let i = 0; i < ordered.length; i++) {
    const c = ordered[i];
    if (closed && ordered.length === 1) {
      const [u0, u1] = curveDomain(c);
      const mid = 0.5 * (u0 + u1);
      const halfA = curvePiece(c, u0, mid, `${idPrefix}_h0`);
      const halfB = curvePiece(c, mid, u1, `${idPrefix}_h1`);
      bounded.push(...splitCurveToMaxPoles(halfA, MAX_SURFACE_AXIS_POLES, `${idPrefix}_h0`));
      bounded.push(...splitCurveToMaxPoles(halfB, MAX_SURFACE_AXIS_POLES, `${idPrefix}_h1`));
    } else {
      bounded.push(...splitCurveToMaxPoles(c, MAX_SURFACE_AXIS_POLES, `${idPrefix}_p${i}`));
    }
  }

  return { curves: bounded, closed };
}

function projectPointPerp(p: Point, origin: Point, axisDir: Point): Point {
  const rel = sub(p, origin);
  return reject3(rel, axisDir);
}

function normalizeClosedOrOpenRail(
  railCurves: Curve[],
  closedRail: boolean,
  axisOrigin: Point,
  axisDir: Point,
  U: Point,
  V: Point,
  scaleMode: RailRevolveScaleMode,
  tol: number,
  angleDeg?: number,
): {
  readonly curves: Curve[];
  readonly closedRail: boolean;
  readonly totalSweepRad: number;
  readonly creaseAtStart: boolean[];
  readonly minRadius: number;
  readonly maxRadius: number;
  readonly exactEllipticalRail: boolean;
  readonly railRadiusAtMeridian: number | null;
} {
  // Project a 3D rail point into (x, y) in the (U, V) plane perpendicular to axisDir.
  const toXY = (p: Point): [number, number] => {
    const q = projectPointPerp(p, axisOrigin, axisDir);
    return [dot(q, U), dot(q, V)];
  };

  let totalSweep = 0;
  let globalSign = 0;
  let minR = Infinity;
  let maxR = 0;

  const inspectSegments = (segs: readonly Curve[]): { sweep: number; sign: number; minRadius: number; maxRadius: number } => {
    let sweep = 0;
    let sign = 0;
    let rMin = Infinity;
    let rMax = 0;
    for (let si = 0; si < segs.length; si++) {
      const c = segs[si];
      const [u0, u1] = curveDomain(c);
      const samples = Math.max(24, c.controlPoints.length * 6);
      let prevTheta = 0;
      for (let k = 0; k <= samples; k++) {
        const u = u0 + ((u1 - u0) * k) / samples;
        const pt = evaluateCurve(c, u);
        const [x, y] = toXY(pt);
        const r = Math.hypot(x, y);
        if (!Number.isFinite(r) || r <= Math.max(1e-6, tol * 10)) {
          refuse('GEOMETRY', 'RAIL_REVOLVE_RAIL_INVALID', `rail too close to axis (r=${r})`);
        }
        if (r < rMin) rMin = r;
        if (r > rMax) rMax = r;

        // Check derivative cross product x*y' - y*x' for strict star-shapedness (monotonic azimuth).
        const uD1 = k === 0 ? u0 + (u1 - u0) * 1e-5 : k === samples ? u1 - (u1 - u0) * 1e-5 : u;
        let dx = 0, dy = 0;
        try {
          const d3 = evaluateCurveD1(c, uD1).derivative;
          const dPerp = reject3(d3, axisDir);
          dx = dot(dPerp, U);
          dy = dot(dPerp, V);
        } catch {
          const ua = Math.max(u0, uD1 - (u1 - u0) * 1e-5);
          const ub = Math.min(u1, uD1 + (u1 - u0) * 1e-5);
          const [xa, ya] = toXY(evaluateCurve(c, ua));
          const [xb, yb] = toXY(evaluateCurve(c, ub));
          dx = (xb - xa) / (ub - ua);
          dy = (yb - ya) / (ub - ua);
        }
        const dLen = Math.hypot(dx, dy);
        if (dLen > 1e-12) {
          const cross2 = (x * dy - y * dx) / (r * dLen);
          const sgn = cross2 > 0 ? 1 : -1;
          if (Math.abs(cross2) <= 1e-5 || (sign !== 0 && sgn !== sign)) {
            refuse('GEOMETRY', 'RAIL_REVOLVE_RAIL_NOT_STAR_SHAPED', 'rail is not strictly star-shaped around axis');
          }
          if (sign === 0) sign = sgn;
        }

        const theta = Math.atan2(y, x);
        if (k > 0) {
          let dTheta = theta - prevTheta;
          if (dTheta > Math.PI) dTheta -= TAU;
          if (dTheta < -Math.PI) dTheta += TAU;
          if (sign !== 0 && dTheta * sign < -1e-6) {
            refuse('GEOMETRY', 'RAIL_REVOLVE_RAIL_NOT_STAR_SHAPED', 'rail azimuth is not monotonic');
          }
          sweep += dTheta;
        }
        prevTheta = theta;
      }
    }
    return { sweep, sign, minRadius: rMin, maxRadius: rMax };
  };

  let curves = railCurves;
  const stats = inspectSegments(curves);
  totalSweep = stats.sweep;
  globalSign = stats.sign;
  minR = stats.minRadius;
  maxR = stats.maxRadius;

  if (globalSign < 0) {
    // Normalize rail to strictly CCW (+D right-hand rule) by reversing segment order and each segment.
    curves = [...curves].reverse().map(c => curveReversed(c));
    totalSweep = -totalSweep;
  }

  if (closedRail) {
    if (Math.abs(totalSweep) < Math.PI) {
      refuse('GEOMETRY', 'RAIL_REVOLVE_RAIL_NOT_STAR_SHAPED', 'closed rail does not enclose axis');
    }
    if (Math.abs(totalSweep - TAU) > 1e-2) {
      refuse('GEOMETRY', 'RAIL_REVOLVE_SELF_INTERSECTION', 'closed rail winding != 360 deg');
    }
  } else {
    if (totalSweep <= 1e-4) refuse('GEOMETRY', 'RAIL_REVOLVE_RAIL_INVALID', 'open rail sweeps zero angle');
    if (totalSweep > TAU + 1e-3) refuse('GEOMETRY', 'RAIL_REVOLVE_SELF_INTERSECTION', 'open rail sweep > 360 deg');
  }

  const segSweepAt = (c: Curve, uA: number, uB: number): number => {
    const [px, py] = toXY(evaluateCurve(c, uA));
    let s = 0, prevT = Math.atan2(py, px);
    for (let i = 1; i <= 8; i++) {
      const [x, y] = toXY(evaluateCurve(c, uA + ((uB - uA) * i) / 8)), th = Math.atan2(y, x);
      let dt = th - prevT;
      if (dt < -Math.PI) dt += TAU; else if (dt > Math.PI) dt -= TAU;
      s += dt; prevT = th;
    }
    return s;
  };

  // In rigid-offset mode, keep each smooth span <= 90 deg so cubic Hermite basis stays < 1e-8 mm accurate.
  if (scaleMode === 'rigid-offset') {
    const refined: Curve[] = [];
    for (const c of curves) {
      const [u0, u1] = curveDomain(c);
      const parts = Math.max(1, Math.ceil(segSweepAt(c, u0, u1) / (Math.PI / 2 + 1e-6)));
      if (parts === 1) refined.push(c);
      else for (let p = 0; p < parts; p++) {
        refined.push(curvePiece(c, u0 + ((u1 - u0) * p) / parts, u0 + ((u1 - u0) * (p + 1)) / parts, `${c.id}_r${p}`));
      }
    }
    curves = refined;
  }

  // Classify G0 creases at junctions between consecutive rail segments.
  const creaseAtStart: boolean[] = new Array<boolean>(curves.length).fill(false);
  for (let i = 0; i < curves.length; i++) {
    if (i === 0 && !closedRail) continue;
    const prev = curves[(i - 1 + curves.length) % curves.length];
    const curr = curves[i];
    const [, prevU1] = curveDomain(prev);
    const [currU0] = curveDomain(curr);
    const tPrev3 = curveUnitTangentAt(prev, prevU1, false);
    const tCurr3 = curveUnitTangentAt(curr, currU0, true);
    if (!tPrev3 || !tCurr3) {
      creaseAtStart[i] = true;
      continue;
    }
    const pPrev = reject3(tPrev3, axisDir);
    const pCurr = reject3(tCurr3, axisDir);
    const lPrev = len(pPrev), lCurr = len(pCurr);
    if (lPrev <= 1e-12 || lCurr <= 1e-12) {
      creaseAtStart[i] = true;
    } else {
      const cosAng = dot(pPrev, pCurr) / (lPrev * lCurr);
      creaseAtStart[i] = cosAng < G0_TANGENT_DOT_THRESHOLD;
    }
  }

  // Detect exact axis-centered elliptical rail (all rational degree-2 segments lying on A x^2 + 2 B x y + C y^2 = 1).
  let exactEllipticalRail = false;
  if (scaleMode === 'radial-proportional' && closedRail && curves.every(c => c.degree === 2)) {
    const pts: Array<readonly [number, number]> = [];
    for (const c of curves) {
      const [u0, u1] = curveDomain(c);
      for (let k = 0; k < 16; k++) {
        pts.push(toXY(evaluateCurve(c, u0 + ((u1 - u0) * k) / 16)));
      }
    }
    // Solve least-squares A x^2 + 2 B x y + C y^2 = 1 via 3x3 normal equations.
    const M = new Float64Array(9);
    const rhs = new Float64Array(3);
    for (const [x, y] of pts) {
      const row = [x * x, 2 * x * y, y * y];
      for (let r = 0; r < 3; r++) {
        rhs[r] += row[r];
        for (let col = 0; col < 3; col++) M[r * 3 + col] += row[r] * row[col];
      }
    }
    try {
      const sol = solveSpdSystem(M, rhs, 3);
      const [A, B, C] = clone3(sol);
      const det = A * C - B * B;
      if (Number.isFinite(det) && A > 0 && C > 0 && det > 0) {
        let maxRelErr = 0;
        for (const [x, y] of pts) {
          const qVal = A * x * x + 2 * B * x * y + C * y * y;
          const relErr = Math.abs(Math.sqrt(Math.max(0, qVal)) - 1);
          if (relErr > maxRelErr) maxRelErr = relErr;
        }
        if (maxRelErr < 1e-6) exactEllipticalRail = true;
      }
    } catch {
      exactEllipticalRail = false;
    }
  }

  // Find the rail's intersection along the profile meridian ray (+U, y = 0, x > 0) via bisection.
  let meridianHit: { idx: number; u: number; r: number } | null = null;
  for (let i = 0; i < curves.length && !meridianHit; i++) {
    const c = curves[i];
    const [u0, u1] = curveDomain(c);
    let prevU = u0;
    let [prevX, prevY] = toXY(evaluateCurve(c, u0));
    if (prevX > 0 && Math.abs(prevY) <= tol * 10) {
      meridianHit = { idx: i, u: u0, r: prevX };
      break;
    }
    for (let k = 1; k <= 48; k++) {
      const curU = u0 + ((u1 - u0) * k) / 48;
      const [curX, curY] = toXY(evaluateCurve(c, curU));
      if (curX > 0 && Math.abs(curY) <= tol * 10) {
        meridianHit = { idx: i, u: curU, r: curX };
        break;
      }
      if ((prevY <= 0 && curY >= 0) || (prevY >= 0 && curY <= 0)) {
        let lo = prevU, hi = curU, yLo = prevY;
        for (let it = 0; it < 40; it++) {
          const mid = 0.5 * (lo + hi);
          const [, yMid] = toXY(evaluateCurve(c, mid));
          if ((yLo <= 0 && yMid <= 0) || (yLo >= 0 && yMid >= 0)) { lo = mid; yLo = yMid; } else hi = mid;
        }
        const um = 0.5 * (lo + hi);
        const [rx, ry] = toXY(evaluateCurve(c, um));
        if (rx > 0 && Math.abs(ry) <= 1e-6 * Math.max(1, rx)) {
          meridianHit = { idx: i, u: um, r: rx };
          break;
        }
      }
      prevU = curU; prevX = curX; prevY = curY;
    }
  }
  const railRadiusAtMeridian = meridianHit?.r ?? null;

  // Optional partial revolve angle trimming along the normalized CCW rail (#5465).
  let effectiveClosed = closedRail;
  if (angleDeg !== undefined) {
    const targetSweep = Math.min(TAU, (angleDeg * Math.PI) / 180);
    if (targetSweep > totalSweep + 1e-4) {
      refuse('PARAMETER', 'RAIL_REVOLVE_INVALID_INPUT', `angleDeg (${angleDeg}°) exceeds rail sweep (${(totalSweep * 180 / Math.PI).toFixed(2)}°)`);
    }
    if (targetSweep < totalSweep - 1e-6) {
      let ordered = curves;
      if (effectiveClosed && meridianHit) {
        const { idx, u } = meridianHit, c = ordered[idx], [u0, u1] = curveDomain(c), epsU = 1e-8 * (u1 - u0);
        if (u <= u0 + epsU) ordered = [...ordered.slice(idx), ...ordered.slice(0, idx)];
        else if (u >= u1 - epsU) ordered = [...ordered.slice(idx + 1), ...ordered.slice(0, idx + 1)];
        else ordered = [curvePiece(c, u, u1, `${c.id}_s1`), ...ordered.slice(idx + 1), ...ordered.slice(0, idx), curvePiece(c, u0, u, `${c.id}_s0`)];
      }
      const trimmed: Curve[] = [];
      let acc = 0;
      for (const c of ordered) {
        const [u0, u1] = curveDomain(c), sw = segSweepAt(c, u0, u1);
        if (acc + sw <= targetSweep + 1e-7) {
          trimmed.push(c); acc += sw;
          if (targetSweep - acc <= 1e-7) break;
        } else {
          const rem = targetSweep - acc;
          let lo = u0, hi = u1;
          for (let it = 0; it < 40; it++) {
            const m = 0.5 * (lo + hi);
            if (segSweepAt(c, u0, m) < rem) lo = m; else hi = m;
          }
          const uCut = 0.5 * (lo + hi);
          if (uCut > u0 + 1e-9 * (u1 - u0)) trimmed.push(curvePiece(c, u0, uCut, `${c.id}_trim`));
          break;
        }
      }
      curves = trimmed;
      effectiveClosed = false;
      totalSweep = targetSweep;
      creaseAtStart.length = 0;
    }
  }

  return {
    curves,
    closedRail: effectiveClosed,
    totalSweepRad: totalSweep,
    creaseAtStart,
    minRadius: minR,
    maxRadius: maxR,
    exactEllipticalRail,
    railRadiusAtMeridian,
  };
}

/**
 * Fit an endpoint-exact clamped cubic B-spline basis representation of a(u) = q(u) - R0 * e_r(u)
 * and e_r(u) = q(u) / |q(u)| over a smooth rail segment for rigid-offset mode.
 */
function fitRigidOffsetRailBasis(
  railSeg: Curve,
  axisOrigin: Point,
  axisDir: Point,
  R0: number,
): {
  readonly knots: number[];
  readonly degree: number;
  readonly aPoles: Point[];
  readonly erPoles: Point[];
} {
  const [u0, u1] = curveDomain(railSeg);
  const nSamples = RIGID_FIT_SAMPLES;
  const nPoles = RIGID_FIT_POLES;
  const deg = RIGID_FIT_DEGREE;
  const knots = clampedUniformKnots(nPoles, deg, 0, 1);

  const sampleAE = (tNorm: number): { a: Point; er: Point } => {
    const u = u0 + (u1 - u0) * tNorm;
    const q = projectPointPerp(evaluateCurve(railSeg, u), axisOrigin, axisDir);
    const r = len(q);
    const er = div3(q, r);
    const a = subScaled(q, er, R0);
    return { a, er };
  };

  const ts: number[] = Array.from({ length: nSamples }, (_, i) => i / (nSamples - 1));
  const samples = ts.map(sampleAE);

  // Exact interpolation matrix N_{k, i} = B_i(t_k) for interior poles (pinning endpoints i = 0 and i = nPoles - 1).
  const nInner = nPoles - 2;
  const A = new Float64Array(nInner * nInner);
  const rhsA: Float64Array[] = [new Float64Array(nInner), new Float64Array(nInner), new Float64Array(nInner)];
  const rhsE: Float64Array[] = [new Float64Array(nInner), new Float64Array(nInner), new Float64Array(nInner)];

  const a0 = samples[0].a, aLast = samples[nSamples - 1].a;
  const e0 = samples[0].er, eLast = samples[nSamples - 1].er;

  for (let k = 1; k < nSamples - 1; k++) {
    const t = ts[k];
    const { span, ders } = bsplineBasisDers(knots, deg, nPoles, t, 0);
    const basis = new Float64Array(nPoles);
    for (let j = 0; j <= deg; j++) {
      const idx = span - deg + j;
      if (idx >= 0 && idx < nPoles) basis[idx] = ders[0][j];
    }
    const b0 = basis[0], bLast = basis[nPoles - 1];
    for (let r = 0; r < nInner; r++) {
      const br = basis[r + 1];
      if (br === 0) continue;
      for (let c = 0; c < nInner; c++) {
        A[r * nInner + c] += br * basis[c + 1];
      }
      for (let ax = 0; ax < 3; ax++) {
        rhsA[ax][r] += br * (samples[k].a[ax] - b0 * a0[ax] - bLast * aLast[ax]);
        rhsE[ax][r] += br * (samples[k].er[ax] - b0 * e0[ax] - bLast * eLast[ax]);
      }
    }
  }
  for (let r = 0; r < nInner; r++) A[r * nInner + r] += 1e-12;

  const solA = rhsA.map(b => solveSpdSystem(A, b, nInner));
  const solE = rhsE.map(b => solveSpdSystem(A, b, nInner));

  const aPoles: Point[] = [a0];
  const erPoles: Point[] = [e0];
  for (let r = 0; r < nInner; r++) {
    aPoles.push([solA[0][r], solA[1][r], solA[2][r]]);
    erPoles.push([solE[0][r], solE[1][r], solE[2][r]]);
  }
  aPoles.push(aLast);
  erPoles.push(eLast);

  return { knots, degree: deg, aPoles, erPoles };
}

/**
 * Build a planar surface covering a set of 3D boundary points lying on the plane (origin, normal).
 */
function buildBoundingPlaneFaceSurface(
  id: string,
  origin: Point,
  outwardNormal: Point,
  boundaryPoints: readonly Point[],
): { surface: Surface; analytic: AnalyticSurfaceDescriptor } {
  const N = unit(outwardNormal);
  const ref = Math.abs(N[2]) < 0.9 ? ([0, 0, 1] as Point) : ([1, 0, 0] as Point);
  const e1 = unitCross(ref, N);
  const e2 = cross(N, e1);
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const p of boundaryPoints) {
    const rel = sub(p, origin);
    const u = dot(rel, e1);
    const v = dot(rel, e2);
    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
  }
  const span = Math.max(1, uMax - uMin, vMax - vMin);
  const pad = span * 0.25 + 1;
  return buildPlaneSurface(id, origin, e1, e2, uMin - pad, uMax + pad, vMin - pad, vMax + pad);
}

/**
 * Revolve a side profile curve around an axis while modulating its radius along a base rail trajectory.
 */
export function railRevolve(options: RailRevolveOptions): RailRevolveResult {
  if (!options || typeof options !== 'object') {
    refuse('INPUT', 'RAIL_REVOLVE_INVALID_INPUT', 'options object is required');
  }
  const id = options.id ?? 'rail_revolve';
  if (!options.axis || !isFinitePoint(options.axis.origin) || !isFinitePoint(options.axis.direction)) {
    refuse('INPUT', 'RAIL_REVOLVE_INVALID_INPUT', 'axis must have finite 3D origin and direction');
  }
  const dirLen = len(options.axis.direction);
  if (!(dirLen > 1e-12)) {
    refuse('INPUT', 'RAIL_REVOLVE_INVALID_INPUT', 'axis.direction must be non-zero');
  }
  const A0: Point = [options.axis.origin[0], options.axis.origin[1], options.axis.origin[2]];
  const D: Point = scale(options.axis.direction, 1 / dirLen);

  const scaleMode: RailRevolveScaleMode = options.scaleMode ?? 'radial-proportional';
  if (scaleMode !== 'radial-proportional' && scaleMode !== 'rigid-offset') {
    refuse('INPUT', 'RAIL_REVOLVE_INVALID_INPUT', `scaleMode must be 'radial-proportional' or 'rigid-offset' (got ${String(scaleMode)})`);
  }
  const capEnds = options.capEnds ?? true;
  const solid = options.solid ?? true;
  if (typeof capEnds !== 'boolean' || typeof solid !== 'boolean') {
    refuse('INPUT', 'RAIL_REVOLVE_INVALID_INPUT', 'capEnds and solid must be booleans');
  }
  const tol = requirePos(options.tolerance ?? linearToleranceMM(1), 'tolerance', 0);
  const angleDeg = options.angleDeg;
  if (angleDeg !== undefined && (typeof angleDeg !== 'number' || !Number.isFinite(angleDeg) || angleDeg <= 1e-3 || angleDeg > 360 + 1e-6)) {
    refuse('PARAMETER', 'RAIL_REVOLVE_INVALID_INPUT', `angleDeg must be in (0, 360] (got ${String(angleDeg)})`);
  }
  if (options.referenceRadius !== undefined) requirePos(options.referenceRadius, 'referenceRadius', 1e-9);

  // 1. Prepare and validate profile chain.
  const preparedProfile = prepareCurveChain(options.profileCurve, 'profile', tol, `${id}_prof`);
  let profileCurves = preparedProfile.curves;
  const closedProfile = preparedProfile.closed;

  // Determine the profile meridian plane (D, U_prof) from the profile point furthest from the axis.
  let maxProfR = 0;
  let maxRadialVec: Point = [1, 0, 0];
  let profileSpanScale = 1;
  for (const c of profileCurves) {
    const [u0, u1] = curveDomain(c);
    for (let k = 0; k <= 16; k++) {
      const p = evaluateCurve(c, u0 + ((u1 - u0) * k) / 16);
      const rel = sub(p, A0);
      profileSpanScale = Math.max(profileSpanScale, len(rel));
      const rVec = reject3(rel, D);
      const r = len(rVec);
      if (r > maxProfR) {
        maxProfR = r;
        maxRadialVec = rVec;
      }
    }
  }
  const axisTol = Math.max(1e-7, tol * 2, 1e-9 * profileSpanScale);
  if (maxProfR <= axisTol) refuse('GEOMETRY', 'RAIL_REVOLVE_PROFILE_INVALID', 'profile lies on axis');
  const U: Point = div3(maxRadialVec, maxProfR);
  const V: Point = cross(D, U);

  const toHR = (p: Point): [number, number] => {
    const rel = sub(p, A0);
    return [dot(rel, D), dot(rel, U)];
  };
  const onAxis = (p: Point): boolean => {
    const rVec = projectPointPerp(p, A0, D);
    return len(rVec) <= axisTol;
  };

  // Validate that the profile stays coplanar with the meridian half-plane and does not cross the axis.
  const planeTol = Math.max(1e-4, tol * 20, 1e-5 * profileSpanScale);
  for (let pi = 0; pi < profileCurves.length; pi++) {
    const c = profileCurves[pi];
    for (const cp of c.controlPoints) {
      const outOfPlane = Math.abs(dotSub(cp, A0, V));
      if (outOfPlane > planeTol) {
        refuse('GEOMETRY', 'RAIL_REVOLVE_PROFILE_INVALID', `profile[${pi}] not coplanar with axis`);
      }
    }
    const [u0, u1] = curveDomain(c);
    if (c.degree === 1 && onAxis(curveStartPoint(c)) && onAxis(curveEndPoint(c))) continue;
    for (let k = 0; k <= 32; k++) {
      const [, rho] = toHR(evaluateCurve(c, u0 + ((u1 - u0) * k) / 32));
      if (rho < -axisTol || (k > 0 && k < 32 && Math.abs(rho) <= axisTol)) {
        refuse('GEOMETRY', 'RAIL_REVOLVE_PROFILE_INVALID', `profile[${pi}] crosses/touches axis`);
      }
    }
  }

  // Orient profile curves consistently in (h, rho) so (-drho, +dh) points OUTWARD!
  // Compute signed area of profile (or virtual axis-closed profile for open curves) in (h, rho):
  //   A = 0.5 * sum(h_i * rho_{i+1} - rho_i * h_{i+1})
  // Moving (h=0,r=0)->(0,R)->(H,R)->(H,0) has A < 0 (CW in (h,rho)) and outward normal (-drho, +dh).
  const computeProfileSignedAreaHR = (segs: readonly Curve[]): number => {
    const poly: Array<[number, number]> = [];
    for (const c of segs) {
      const [u0, u1] = curveDomain(c);
      const steps = c.degree === 1 ? 1 : 16;
      for (let k = 0; k < steps; k++) {
        poly.push(toHR(evaluateCurve(c, u0 + ((u1 - u0) * k) / steps)));
      }
    }
    if (!closedProfile) {
      const last = toHR(curveEndPoint(segs[segs.length - 1]));
      const first = toHR(curveStartPoint(segs[0]));
      poly.push(last);
      if (Math.abs(last[1]) > axisTol) poly.push([last[0], 0]);
      if (Math.abs(first[1]) > axisTol) poly.push([first[0], 0]);
    }
    let area2 = 0;
    for (let i = 0; i < poly.length; i++) {
      const [h0, r0] = poly[i];
      const [h1, r1] = poly[(i + 1) % poly.length];
      area2 += h0 * r1 - r0 * h1;
    }
    return 0.5 * area2;
  };

  let signedAreaHR = computeProfileSignedAreaHR(profileCurves);
  if (solid && Math.abs(signedAreaHR) <= 1e-8) refuse('GEOMETRY', 'RAIL_REVOLVE_PROFILE_INVALID', 'zero profile area');
  if (signedAreaHR > 0) {
    profileCurves = [...profileCurves].reverse().map(c => curveReversed(c));
    signedAreaHR = -signedAreaHR;
  }

  const nProf = profileCurves.length;
  const axial = profileCurves.map(c => c.degree === 1 && onAxis(curveStartPoint(c)) && onAxis(curveEndPoint(c)));
  if (axial.every(Boolean)) refuse('GEOMETRY', 'RAIL_REVOLVE_PROFILE_INVALID', 'profile is purely axial');

  // Vertex pole flags (nProf vertices for closed profile, nProf + 1 for open profile).
  const nProfVerts = closedProfile ? nProf : nProf + 1;
  const profVertPoints: Point[] = [];
  for (let j = 0; j < nProf; j++) profVertPoints.push(curveStartPoint(profileCurves[j]));
  if (!closedProfile) profVertPoints.push(curveEndPoint(profileCurves[nProf - 1]));
  const profVertHR: Array<[number, number]> = profVertPoints.map(toHR);
  const pole: boolean[] = profVertPoints.map(onAxis);

  // Guard against pinching two walls to an isolated pole on a full closed rail.
  const preparedRail = prepareCurveChain(options.railCurve, 'rail', tol, `${id}_rail`);
  const closedRail = preparedRail.closed;

  if (closedRail && closedProfile) {
    for (let v = 0; v < nProf; v++) {
      if (pole[v] && !axial[v] && !axial[(v + nProf - 1) % nProf]) {
        refuse('GEOMETRY', 'RAIL_REVOLVE_PROFILE_INVALID', 'closed profile pinches axis at isolated vertex');
      }
    }
  }

  // 2. Validate & normalize rail curve (monotonic CCW azimuth, star-shaped, G0 creases, exact ellipse detection).
  const railInfo = normalizeClosedOrOpenRail(
    preparedRail.curves,
    closedRail,
    A0,
    D,
    U,
    V,
    scaleMode,
    tol,
    angleDeg,
  );
  const railCurves = railInfo.curves;
  const effectiveClosedRail = railInfo.closedRail;
  const railSweepRad = railInfo.totalSweepRad;
  const creaseCount = railInfo.creaseAtStart.filter(Boolean).length;
  const nRail = railCurves.length;

  // Determine baseline radius R0.
  const railStartPerp = projectPointPerp(curveStartPoint(railCurves[0]), A0, D);
  const defaultR0 = railInfo.railRadiusAtMeridian ?? len(railStartPerp);
  const R0 = options.referenceRadius ?? defaultR0;
  if (!(R0 > 1e-9)) {
    refuse('PARAMETER', 'RAIL_REVOLVE_INVALID_INPUT', 'resolved referenceRadius must be positive');
  }

  // Validate solid / capEnds feasibility and rigid-offset non-self-intersection.
  const effectivePole: boolean[] = pole.map(
    isP =>
      isP
      && (
        scaleMode === 'radial-proportional'
        || (Math.abs(railInfo.maxRadius - R0) <= axisTol && Math.abs(railInfo.minRadius - R0) <= axisTol)
      ),
  );
  const effectiveAxial: boolean[] = axial.map(
    (isA, p) => isA && effectivePole[p] && effectivePole[closedProfile ? (p + 1) % nProf : p + 1],
  );

  if (scaleMode === 'rigid-offset') {
    for (let pi = 0; pi < nProf; pi++) {
      if (effectiveAxial[pi]) continue;
      const c = profileCurves[pi];
      const [u0, u1] = curveDomain(c);
      for (let k = 0; k <= 24; k++) {
        const [, r] = toHR(evaluateCurve(c, u0 + ((u1 - u0) * k) / 24));
        const minOffsetR = r + railInfo.minRadius - R0;
        const maxOffsetR = r + railInfo.maxRadius - R0;
        if (minOffsetR < -axisTol || (minOffsetR <= axisTol && maxOffsetR > axisTol)) {
          refuse('GEOMETRY', 'RAIL_REVOLVE_SELF_INTERSECTION', `rigid-offset crosses/pinches axis (minR=${minOffsetR.toFixed(4)})`);
        }
      }
    }
  }

  const openStartNeedsCap = !closedProfile && !effectivePole[0];
  const openEndNeedsCap = !closedProfile && !effectivePole[nProfVerts - 1];
  const needsAnyCap = !effectiveClosedRail || openStartNeedsCap || openEndNeedsCap;
  if (solid && !capEnds && needsAnyCap) {
    refuse('GEOMETRY', 'RAIL_REVOLVE_OPEN_SOLID', 'solid requires capEnds: true for open boundaries');
  }

  // Precompute rigid-offset rail basis if needed.
  const rigidBases = scaleMode === 'rigid-offset'
    ? railCurves.map(rc => fitRigidOffsetRailBasis(rc, A0, D, R0))
    : null;

  // Map a meridian (h, rho) at a given rail point Q (projected perp to D).
  const mapPointAtRailPoint = (h: number, rho: number, qPerp: Point): Point => {
    if (scaleMode === 'radial-proportional') {
      return addScaled(addScaled(A0, D, h), qPerp, rho / R0);
    }
    const rRail = len(qPerp);
    const er = div3(qPerp, rRail);
    const rEff = Math.max(0, rho + rRail - R0);
    return addScaled(addScaled(A0, D, h), er, rEff);
  };

  // Station count: closed rail has nRail unique stations (station nRail wraps to 0); open rail has nRail + 1.
  const nStations = effectiveClosedRail ? nRail : nRail + 1;
  const stationIdx = (k: number) => (effectiveClosedRail ? k % nRail : k);
  const stationRailPerp: Point[] = [];
  for (let k = 0; k < nStations; k++) {
    const pt = k < nRail ? curveStartPoint(railCurves[k]) : curveEndPoint(railCurves[nRail - 1]);
    stationRailPerp.push(projectPointPerp(pt, A0, D));
  }

  // For open rail + open profile + solid + capEnds, we also need axis vertices at hStart/hEnd for pie caps + meridian caps.
  const needOpenRailPieClosure = solid && capEnds && !effectiveClosedRail && !closedProfile;

  // 3. Build Vertices.
  const vertices: BrepVertexInput[] = [];
  const vertexPointById = new Map<string, Point>();
  const addVertex = (vid: string, pt: Point): void => {
    if (vertexPointById.has(vid)) return;
    vertexPointById.set(vid, pt);
    vertices.push({ id: vid, point: pt });
  };

  const vid = (k: number, v: number): string => {
    const vi = closedProfile ? v % nProf : v;
    return effectivePole[vi] ? `${id}_pole${vi}` : `${id}_v${stationIdx(k)}_${vi}`;
  };

  let poleCount = 0;
  for (let v = 0; v < nProfVerts; v++) {
    if (effectivePole[v]) {
      poleCount++;
      const [h] = profVertHR[v];
      addVertex(vid(0, v), addScaled(A0, D, h));
    }
  }

  for (let k = 0; k < nStations; k++) {
    const qPerp = stationRailPerp[k];
    for (let v = 0; v < nProfVerts; v++) {
      if (effectivePole[v]) continue;
      const [h, r] = profVertHR[v];
      addVertex(vid(k, v), mapPointAtRailPoint(h, r, qPerp));
    }
  }

  const axisStartVid = `${id}_axis_start`;
  const axisEndVid = `${id}_axis_end`;
  if (needOpenRailPieClosure) {
    if (!effectivePole[0]) addVertex(axisStartVid, addScaled(A0, D, profVertHR[0][0]));
    if (!effectivePole[nProfVerts - 1]) addVertex(axisEndVid, addScaled(A0, D, profVertHR[nProfVerts - 1][0]));
  }

  // 4. Build Edges.
  const edges: BrepEdgeInput[] = [];
  const edgeCurveById = new Map<string, Curve>();
  const addEdge = (eid: string, curve: Curve, v0: string, v1: string): void => {
    const p0 = vertexPointById.get(v0)!;
    const p1 = vertexPointById.get(v1)!;
    const cps = curve.controlPoints.map((pt, idx) =>
      idx === 0 ? p0 : idx === curve.controlPoints.length - 1 ? p1 : pt,
    );
    const snapped: Curve = { ...curve, id: eid, controlPoints: cps };
    validateCurve(snapped);
    edgeCurveById.set(eid, snapped);
    edges.push({ id: eid, name: eid, curve: snapped, vertices: [v0, v1] });
  };

  const meridEdgeId = (k: number, p: number) =>
    effectiveAxial[p] ? `${id}_axis${p}` : `${id}_me${stationIdx(k)}_${p}`;
  const railEdgeId = (k: number, v: number) => `${id}_re${k}_${closedProfile ? v % nProf : v}`;

  // Meridian edges along each profile segment at each rail station.
  for (let k = 0; k < nStations; k++) {
    const qPerp = stationRailPerp[k];
    for (let p = 0; p < nProf; p++) {
      if (effectiveAxial[p] && (effectiveClosedRail || !solid || k > 0)) continue;
      const c = profileCurves[p];
      const mappedCps = c.controlPoints.map(pt => {
        const [h, r] = toHR(pt);
        return effectiveAxial[p] ? addScaled(A0, D, h) : mapPointAtRailPoint(h, r, qPerp);
      });
      const v0 = vid(k, p);
      const v1 = vid(k, p + 1);
      addEdge(
        meridEdgeId(k, p),
        { ...c, id: meridEdgeId(k, p), controlPoints: mappedCps },
        v0,
        v1,
      );
    }
  }

  // Parallel rail edges along each rail segment at each non-pole profile vertex.
  for (let k = 0; k < nRail; k++) {
    const rc = railCurves[k];
    const rcPerpCps = rc.controlPoints.map(pt => projectPointPerp(pt, A0, D));
    for (let v = 0; v < nProfVerts; v++) {
      if (effectivePole[v]) continue;
      const [h, r] = profVertHR[v];
      let edgeCurve: Curve;
      if (scaleMode === 'radial-proportional') {
        const cps = rcPerpCps.map(q => addScaled(addScaled(A0, D, h), q, r / R0));
        edgeCurve = makeCurve(railEdgeId(k, v), rc.degree, [...rc.knots], cps, [...rc.weights]);
      } else {
        const rb = rigidBases![k];
        const cps = rb.aPoles.map((aPole, i) => add(addScaled(A0, D, h), addScaled(aPole, rb.erPoles[i], r)));
        edgeCurve = makeCurve(railEdgeId(k, v), rb.degree, [...rb.knots], cps, cps.map(() => 1));
      }
      addEdge(railEdgeId(k, v), edgeCurve, vid(k, v), vid(k + 1, v));
    }
  }

  // Extra radial/axial edges for open-rail + open-profile watertight closure.
  const openAxisEdgeId = `${id}_open_axis`;
  const pieStartEdge0 = `${id}_pie_bot_s`;
  const pieStartEdge1 = `${id}_pie_bot_e`;
  const pieEndEdge0 = `${id}_pie_top_s`;
  const pieEndEdge1 = `${id}_pie_top_e`;
  if (needOpenRailPieClosure) {
    const botAxisV = effectivePole[0] ? vid(0, 0) : axisStartVid;
    const topAxisV = effectivePole[nProfVerts - 1] ? vid(0, nProfVerts - 1) : axisEndVid;
    if (botAxisV !== topAxisV) {
      addEdge(openAxisEdgeId, lineCurve(openAxisEdgeId, vertexPointById.get(topAxisV)!, vertexPointById.get(botAxisV)!), topAxisV, botAxisV);
    }
    if (!effectivePole[0]) {
      addEdge(pieStartEdge0, lineCurve(pieStartEdge0, vertexPointById.get(botAxisV)!, vertexPointById.get(vid(0, 0))!), botAxisV, vid(0, 0));
      addEdge(pieStartEdge1, lineCurve(pieStartEdge1, vertexPointById.get(vid(nRail, 0))!, vertexPointById.get(botAxisV)!), vid(nRail, 0), botAxisV);
    }
    if (!effectivePole[nProfVerts - 1]) {
      addEdge(pieEndEdge0, lineCurve(pieEndEdge0, vertexPointById.get(vid(0, nProfVerts - 1))!, vertexPointById.get(topAxisV)!), vid(0, nProfVerts - 1), topAxisV);
      addEdge(pieEndEdge1, lineCurve(pieEndEdge1, vertexPointById.get(topAxisV)!, vertexPointById.get(vid(nRail, nProfVerts - 1))!), topAxisV, vid(nRail, nProfVerts - 1));
    }
  }

  // 5. Build Faces.
  const faces: BrepFaceInput[] = [];
  const orientLoop = (
    uses: Array<{ edge: string; sense: 'forward' | 'reversed' }>,
    outward: Point,
  ): Array<{ edge: string; sense: 'forward' | 'reversed' }> => {
    const area = loopVectorArea(uses.map(u => ({ curve: edgeCurveById.get(u.edge)!, sense: u.sense })));
    return dot(area, outward) >= 0
      ? uses
      : [...uses].reverse().map(u => ({ edge: u.edge, sense: (flipSense(u.sense)) as 'forward' | 'reversed' }));
  };
  const senseFor = (surface: Surface, outward: Point): 'forward' | 'reversed' =>
    dot(surfaceNormalAtCentre(surface), outward) >= 0 ? 'forward' : 'reversed';

  for (let p = 0; p < nProf; p++) {
    if (effectiveAxial[p]) continue;
    const pc = profileCurves[p];
    const [pu0, pu1] = curveDomain(pc);
    const pMid = evaluateCurve(pc, 0.5 * (pu0 + pu1));
    const pAhead = evaluateCurve(pc, 0.5 * (pu0 + pu1) + (pu1 - pu0) * 1e-4);
    const [hm, rm] = toHR(pMid);
    const [ha, ra] = toHR(pAhead);
    const dhMid = ha - hm;
    const drMid = ra - rm;
    // With CW orientation in (h, rho), outward normal in (h, rho) is (-dr, +dh).
    const nhRaw = -drMid;
    const nrRaw = dhMid;
    const nNorm = Math.hypot(nhRaw, nrRaw) || 1;
    const nh = nhRaw / nNorm;
    const nr = nrRaw / nNorm;

    const pCtrlHR = pc.controlPoints.map(toHR);
    const [h0, r0] = profVertHR[p];
    const [h1, r1] = profVertHR[closedProfile ? (p + 1) % nProf : p + 1];
    const isHorizontalFlat = pc.degree === 1 && Math.abs(h1 - h0) <= 1e-9 * Math.max(1, Math.abs(h0), Math.abs(h1));

    for (let k = 0; k < nRail; k++) {
      const rc = railCurves[k];
      const [ru0, ru1] = curveDomain(rc);
      const qMid = projectPointPerp(evaluateCurve(rc, 0.5 * (ru0 + ru1)), A0, D);
      const qAhead = projectPointPerp(evaluateCurve(rc, 0.5 * (ru0 + ru1) + (ru1 - ru0) * 1e-4), A0, D);
      const tRail = dir3(qAhead, qMid);
      const nRailOut = unitCross(tRail, D); // outward normal to rail tangent in (U, V) plane
      const qUnit = unit(qMid);

      // Estimate outward surface normal at patch center.
      const dSdu = scale(tRail, 1);
      const dSdv = addScaled(scale(D, dhMid), scaleMode === 'radial-proportional' ? qMid : qUnit, scaleMode === 'radial-proportional' ? drMid / R0 : drMid);
      const rawOut = cross(dSdu, dSdv);
      const outward = len(rawOut) > 1e-12
        ? unit(rawOut)
        : unit(addScaled(scale(D, nh), nRailOut, nr));

      const faceId = `${id}_f${p}_${k}`;
      const faceName = nRail > 1 ? `${id}.side${p}#${k + 1}` : `${id}.side${p}`;

      let surface: Surface;
      let analytic: AnalyticSurfaceDescriptor | undefined;

      if (isHorizontalFlat) {
        // Horizontal planar ring face (constant h0).
        const ringPts = rc.controlPoints.flatMap(pt => {
          const q = projectPointPerp(pt, A0, D);
          return [mapPointAtRailPoint(h0, r0, q), mapPointAtRailPoint(h1, r1, q)];
        });
        const built = buildBoundingPlaneFaceSurface(faceId, addScaled(A0, D, h0), scale(D, nh >= 0 ? 1 : -1), ringPts);
        surface = built.surface;
        analytic = built.analytic;
      } else if (scaleMode === 'radial-proportional' && rc.degree === 1 && pc.degree === 1) {
        // Exact analytic planar side wall (straight rail segment x straight profile segment!).
        const q0 = projectPointPerp(curveStartPoint(rc), A0, D);
        const q1 = projectPointPerp(curveEndPoint(rc), A0, D);
        const wallPts = [
          mapPointAtRailPoint(h0, r0, q0),
          mapPointAtRailPoint(h0, r0, q1),
          mapPointAtRailPoint(h1, r1, q0),
          mapPointAtRailPoint(h1, r1, q1),
        ];
        const segDir = dir3(q1, q0);
        let nSeg = cross(segDir, D);
        if (dot(q0, nSeg) < 0) nSeg = neg(nSeg);
        const dSeg = dot(q0, nSeg);
        const dh = h1 - h0;
        const dr = r1 - r0;
        let wallN = subScaled(scale(nSeg, dh * (R0 / dSeg)), D, dr);
        wallN = unit(wallN);
        if (dot(wallN, outward) < 0) wallN = neg(wallN);
        const built = buildBoundingPlaneFaceSurface(faceId, wallPts[0], wallN, wallPts);
        surface = built.surface;
        analytic = built.analytic;
      } else if (scaleMode === 'radial-proportional') {
        // Exact tensor-product rational NURBS surface: P_{i,j} = A0 + h_j D + (rho_j / R0) q_i, W_{i,j} = w_i^r * w_j^p.
        const rcPerpCps = rc.controlPoints.map(pt => projectPointPerp(pt, A0, D));
        const controlPoints: Point[][] = rcPerpCps.map(q =>
          pCtrlHR.map(([hj, rj]) => addScaled(addScaled(A0, D, hj), q, rj / R0)),
        );
        const weights: number[][] = rc.weights.map(wi => pc.weights.map(wj => wi * wj));
        surface = makeSurface(faceId, rc.degree, pc.degree, [...rc.knots], [...pc.knots], controlPoints, weights);
      } else {
        // Rigid-offset smooth cubic-U x profile-V tensor-product NURBS surface.
        const rb = rigidBases![k];
        const controlPoints: Point[][] = rb.aPoles.map((aPole, i) =>
          pCtrlHR.map(([hj, rj]) => add(addScaled(A0, D, hj), addScaled(aPole, rb.erPoles[i], rj))),
        );
        const weights: number[][] = rb.aPoles.map(() => [...pc.weights]);
        surface = makeSurface(faceId, rb.degree, pc.degree, [...rb.knots], [...pc.knots], controlPoints, weights);
      }

      validateSurface(surface);

      const vNext = closedProfile ? (p + 1) % nProf : p + 1;
      const rawUses: Array<{ edge: string; sense: 'forward' | 'reversed' }> = [
        brepUse(meridEdgeId(k, p), 'forward'),
      ];
      if (!effectivePole[vNext]) rawUses.push(brepUse(railEdgeId(k, vNext), 'forward'));
      rawUses.push(brepUse(meridEdgeId(k + 1, p), 'reversed'));
      if (!effectivePole[p]) rawUses.push(brepUse(railEdgeId(k, p), 'reversed'));

      const uses = orientLoop(rawUses, outward);
      faces.push({
        id: faceId,
        name: faceName,
        surface,
        sense: senseFor(surface, outward),
        ...(analytic ? { analytic } : {}),
        loops: [brepOuterLoop(uses)],
      });
    }
  }

  // 6. Planar Top/Bottom End Caps for open profiles when solid && capEnds.
  if (solid && capEnds && !closedProfile) {
    const hStart = profVertHR[0][0];
    const hEnd = profVertHR[nProfVerts - 1][0];
    const startIsLower = hStart <= hEnd;

    const addEndRingCap = (
      vIdx: number,
      hVal: number,
      capName: string,
      outwardDir: Point,
      pieEdgeStart: string,
      pieEdgeEnd: string,
    ): void => {
      if (effectivePole[vIdx]) return;
      const capId = `${id}_${capName}`;
      const rawUses: Array<{ edge: string; sense: 'forward' | 'reversed' }> = [];
      for (let k = 0; k < nRail; k++) rawUses.push(brepUse(railEdgeId(k, vIdx), 'forward'));
      if (!effectiveClosedRail) {
        if (vIdx === 0) {
          rawUses.push(brepUse(pieEdgeEnd, 'forward'));
          rawUses.push(brepUse(pieEdgeStart, 'forward'));
        } else {
          rawUses.push(brepUse(pieEdgeEnd, 'reversed'));
          rawUses.push(brepUse(pieEdgeStart, 'reversed'));
        }
      }
      const bPts: Point[] = [addScaled(A0, D, hVal)];
      for (const u of rawUses) bPts.push(...edgeCurveById.get(u.edge)!.controlPoints);
      const { surface, analytic } = buildBoundingPlaneFaceSurface(capId, addScaled(A0, D, hVal), outwardDir, bPts);
      const uses = orientLoop(rawUses, outwardDir);
      faces.push({
        id: capId,
        name: `${id}.${capName}`,
        surface,
        sense: senseFor(surface, outwardDir),
        analytic,
        loops: [brepOuterLoop(uses)],
      });
    };

    // With CW orientation in (h, rho) (moving bottom->top along outer wall), start cap points -D and end cap points +D.
    addEndRingCap(
      0,
      hStart,
      startIsLower ? 'bottom' : 'top',
      scale(D, startIsLower ? -1 : 1),
      pieStartEdge0,
      pieStartEdge1,
    );
    addEndRingCap(
      nProfVerts - 1,
      hEnd,
      startIsLower ? 'top' : 'bottom',
      scale(D, startIsLower ? 1 : -1),
      pieEndEdge0,
      pieEndEdge1,
    );
  }

  // 7. Planar Meridian Start/End Caps for open rails when solid && capEnds.
  if (solid && capEnds && !effectiveClosedRail) {
    for (const [k, capName] of [[0, 'start'], [nRail, 'end']] as const) {
      const qPerp = stationRailPerp[k];
      const er = unit(qPerp);
      const eTheta = cross(D, er);
      const outward = k === 0 ? neg(eTheta) : eTheta;
      const capId = `${id}_${capName}`;

      const rawUses: Array<{ edge: string; sense: 'forward' | 'reversed' }> = [];
      for (let p = 0; p < nProf; p++) {
        rawUses.push(brepUse(meridEdgeId(k, p), 'forward'));
      }
      if (!closedProfile) {
        if (!effectivePole[nProfVerts - 1]) {
          rawUses.push({ edge: k === 0 ? pieEndEdge0 : pieEndEdge1, sense: k === 0 ? 'forward' : 'reversed' });
        }
        if (edgeCurveById.has(openAxisEdgeId)) {
          rawUses.push(brepUse(openAxisEdgeId, 'forward'));
        }
        if (!effectivePole[0]) {
          rawUses.push({ edge: k === 0 ? pieStartEdge0 : pieStartEdge1, sense: k === 0 ? 'forward' : 'reversed' });
        }
      }

      const bPts: Point[] = [];
      for (const u of rawUses) bPts.push(...edgeCurveById.get(u.edge)!.controlPoints);
      const { surface, analytic } = buildBoundingPlaneFaceSurface(capId, A0, outward, bPts);
      const uses = orientLoop(rawUses, outward);
      faces.push({
        id: capId,
        name: `${id}.${capName}`,
        surface,
        sense: senseFor(surface, outward),
        analytic,
        loops: [brepOuterLoop(uses)],
      });
    }
  }

  // 8. Assemble B-Rep and strictly verify!
  const bodies: BrepBodyInput[] = [{
    id: `${id}_body`,
    kind: solid ? 'solid' : 'sheet',
    shells: [{ id: `${id}_shell`, closed: solid, faces }],
  }];

  const brep = buildBrep({
    source: { family: 'rail-revolve', id },
    vertices,
    edges,
    bodies,
  });
  normalizeBrepEdgeNames(brep);

  const strictCheck = checkBrepStrict(brep);
  if (!strictCheck.valid) {
    refuse(
      'GEOMETRY',
      'RAIL_REVOLVE_SELF_INTERSECTION',
      `constructed rail-revolve B-Rep failed strict validation: ${strictCheck.issues.join('; ')}`,
    );
  }

  return {
    brep,
    report: {
      scaleMode,
      solid,
      capEnds,
      closedRail: effectiveClosedRail,
      closedProfile,
      exactEllipticalRail: railInfo.exactEllipticalRail,
      referenceRadius: R0,
      railSweepRad,
      railSegmentCount: nRail,
      creaseCount,
      poleCount,
      faceCount: brep.faces.length,
      edgeCount: brep.edges.length,
    },
  };
}
