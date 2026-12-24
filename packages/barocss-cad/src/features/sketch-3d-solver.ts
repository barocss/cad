import type { Curve, Point, Surface } from '../types.js';
import { evaluateCurve, evaluateSurface } from '../core/math.js';
import { evaluateCurveD1, evaluateSurfaceD1, nudgeOffSingularInteriorKnot } from '../core/derivatives.js';
import { evaluateCurveD2, evaluateSurfaceD2 } from '../core/second-derivatives.js';
import { closestPointOnSurface } from '../nurbs/surfaces/surface-closest.js';
import {
  intersectPatches,
  fitSynchronizedIntersectionCurve,
  type Patch,
} from '../intersect/surface-intersection.js';
import { averagedKnots, interpolateCurvePlain } from './fit-plain.js';

export type Sketch3DEndpoint = 'start' | 'end';

export interface Sketch3DLineSpec {
  readonly id: string;
  readonly kind: 'line';
  readonly start: Point;
  readonly end: Point;
}

export interface Sketch3DArcSpec {
  readonly id: string;
  readonly kind: 'arc';
  readonly center?: Point;
  readonly normal?: Point;
  readonly startPoint: Point;
  readonly midPoint?: Point;
  readonly endPoint?: Point;
  readonly sweepAngleDeg?: number;
}

export interface Sketch3DConicSpec {
  readonly id: string;
  readonly kind: 'conic';
  readonly start: Point;
  readonly shoulder: Point;
  readonly end: Point;
  /** Rational shape parameter rho in (0.01, 0.99): 0.5 = parabola, <0.5 = ellipse, >0.5 = hyperbola. */
  readonly rho: number;
}

export interface Sketch3DSplineSpec {
  readonly id: string;
  readonly kind: 'spline';
  readonly points: readonly Point[];
  readonly startTangent?: Point;
  readonly endTangent?: Point;
  readonly closed?: boolean;
}

export interface Sketch3DCurveOnFaceSpec {
  readonly id: string;
  readonly kind: 'curve-on-face';
  readonly surface: Surface;
  readonly surfaceId?: string;
  readonly mode: 'uv' | 'geodesic';
  /** Required for mode='uv': UV control/interpolation points in the surface domain. */
  readonly uvPoints?: readonly (readonly [number, number])[];
  /** Required for mode='geodesic': start UV and initial tangent direction in UV space. */
  readonly startUv?: readonly [number, number];
  readonly initialDirUv?: readonly [number, number];
  readonly lengthMM?: number;
  readonly samples?: number;
}

export interface Sketch3DSsiCurveSpec {
  readonly id: string;
  readonly kind: 'ssi';
  readonly surfaceA: Surface;
  readonly surfaceB: Surface;
  readonly surfaceAId?: string;
  readonly surfaceBId?: string;
  readonly chainIndex?: number;
  readonly toleranceMM?: number;
}

export type Sketch3DEntitySpec =
  | Sketch3DLineSpec
  | Sketch3DArcSpec
  | Sketch3DConicSpec
  | Sketch3DSplineSpec
  | Sketch3DCurveOnFaceSpec
  | Sketch3DSsiCurveSpec;

export interface Sketch3DCoincidentConstraint {
  readonly id?: string;
  readonly kind: 'coincident';
  readonly entityA: string;
  readonly endA: Sketch3DEndpoint;
  readonly entityB: string;
  readonly endB: Sketch3DEndpoint;
}

export interface Sketch3DOnSurfaceConstraint {
  readonly id?: string;
  readonly kind: 'on-surface';
  readonly entityId: string;
  readonly surface: Surface;
  readonly target?: 'start' | 'end' | 'all-points';
}

export interface Sketch3DTangentConstraint {
  readonly id?: string;
  readonly kind: '3d-tangent';
  readonly entityA: string;
  readonly endA: Sketch3DEndpoint;
  readonly entityB?: string;
  readonly endB?: Sketch3DEndpoint;
  /** Optional target surface for curve-tangent-to-surface constraint. */
  readonly surface?: Surface;
}

export interface Sketch3DEqualCurvatureConstraint {
  readonly id?: string;
  readonly kind: 'equal-curvature';
  readonly entityA: string;
  readonly endA: Sketch3DEndpoint;
  readonly entityB: string;
  readonly endB: Sketch3DEndpoint;
}

export interface Sketch3DFixedConstraint {
  readonly id?: string;
  readonly kind: 'fixed';
  readonly entityId: string;
}

export type Sketch3DConstraintSpec =
  | Sketch3DCoincidentConstraint
  | Sketch3DOnSurfaceConstraint
  | Sketch3DTangentConstraint
  | Sketch3DEqualCurvatureConstraint
  | Sketch3DFixedConstraint;

export interface Sketch3DCurveOnFaceResult {
  readonly id: string;
  readonly mode: 'uv' | 'geodesic';
  readonly surfaceId: string;
  readonly curve: Curve;
  readonly pcurve: Curve;
  readonly arcLengthMM: number;
  readonly maxSurfaceDeviationMM: number;
  readonly maxGeodesicCurvature: number;
}

export interface Sketch3DSsiCurveResult {
  readonly id: string;
  readonly surfaceAId: string;
  readonly surfaceBId: string;
  readonly chainCount: number;
  readonly chainIndex: number;
  readonly closed: boolean;
  readonly curve: Curve;
  readonly pcurveA: Curve;
  readonly pcurveB: Curve;
  readonly arcLengthMM: number;
  readonly maxDeviationMM: number;
}

export interface Sketch3DResolvedEntity {
  readonly id: string;
  readonly kind: Sketch3DEntitySpec['kind'];
  readonly curve: Curve;
  readonly pcurve?: Curve;
  readonly pcurveB?: Curve;
  readonly arcLengthMM: number;
  readonly startPoint: Point;
  readonly endPoint: Point;
  readonly startTangent: Point;
  readonly endTangent: Point;
  readonly startCurvature: number;
  readonly endCurvature: number;
  readonly startCurvatureVec: Point;
  readonly endCurvatureVec: Point;
}

export interface Sketch3DConstraintDiagnostic {
  readonly id: string;
  readonly kind: Sketch3DConstraintSpec['kind'];
  readonly satisfied: boolean;
  readonly residualMM: number;
  readonly angleErrorDeg: number;
  readonly curvatureError: number;
}

export interface SolveSketch3DOptions {
  readonly entities: readonly Sketch3DEntitySpec[];
  readonly constraints?: readonly Sketch3DConstraintSpec[];
  readonly maxIterations?: number;
  readonly linearToleranceMM?: number;
  readonly angleToleranceDeg?: number;
  readonly curvatureTolerance?: number;
}

export interface Sketch3DSolveResult {
  readonly converged: boolean;
  readonly iterations: number;
  readonly maxResidualMM: number;
  readonly maxAngleErrorDeg: number;
  readonly maxCurvatureError: number;
  readonly entities: readonly Sketch3DResolvedEntity[];
  readonly constraints: readonly Sketch3DConstraintDiagnostic[];
}

interface MutableEntityState {
  id: string;
  kind: Sketch3DEntitySpec['kind'];
  spec: Sketch3DEntitySpec;
  fixed: boolean;
  points: Point[];
  startTangent?: Point;
  endTangent?: Point;
  startCurvatureTarget?: Point;
  endCurvatureTarget?: Point;
  onSurface?: Surface;
  arcIsFullCircle?: boolean;
  curve: Curve;
  pcurve?: Curve;
  pcurveB?: Curve;
}

function failInvalid(detail: string): never {
  throw new Error(`[INVALID_INPUT] ${detail}`);
}

function vSub(a: Point, b: Point): Point {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function vAdd(a: Point, b: Point): Point {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function vScale(a: Point, s: number): Point {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function vDot(a: Point, b: Point): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function vCross(a: Point, b: Point): Point {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function vLen(a: Point): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function vNorm(a: Point): Point {
  const len = vLen(a);
  if (len <= 1e-15) return [0, 0, 0];
  return [a[0] / len, a[1] / len, a[2] / len];
}

function vDist(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function checkPoint(p: unknown, label: string): Point {
  if (!Array.isArray(p) || p.length !== 3) {
    failInvalid(`${label} must be a 3D point [x, y, z]`);
  }
  const x = Number(p[0]);
  const y = Number(p[1]);
  const z = Number(p[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    failInvalid(`${label} must contain finite coordinates`);
  }
  return [x, y, z];
}

function surfaceDomain(surface: Surface): { u0: number; u1: number; v0: number; v1: number } {
  const u0 = surface.knotsU[surface.degreeU];
  const u1 = surface.knotsU[surface.controlPoints.length];
  const v0 = surface.knotsV[surface.degreeV];
  const v1 = surface.knotsV[surface.controlPoints[0].length];
  return { u0, u1, v0, v1 };
}

function clampVal(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function curveDomain(curve: Curve): [number, number] {
  return [curve.knots[curve.degree], curve.knots[curve.controlPoints.length]];
}

function estimateCurveLength(curve: Curve, samples = 48): number {
  const [u0, u1] = curveDomain(curve);
  let total = 0;
  let prev = evaluateCurve(curve, u0);
  for (let i = 1; i <= samples; i++) {
    const t = u0 + ((u1 - u0) * i) / samples;
    const curr = evaluateCurve(curve, t);
    total += vDist(prev, curr);
    prev = curr;
  }
  return total;
}

function curveEndpointKinematics(
  curve: Curve,
  end: Sketch3DEndpoint,
): { point: Point; tangent: Point; curvature: number; curvatureVec: Point } {
  const [u0, u1] = curveDomain(curve);
  const t = end === 'start' ? u0 : u1;
  const d1 = evaluateCurveD1(curve, t);
  const speed = vLen(d1.derivative);
  const tangent = speed > 1e-14 ? vScale(d1.derivative, 1 / speed) : [1, 0, 0] as Point;
  if (curve.degree < 2 || speed <= 1e-14) {
    return {
      point: d1.point,
      tangent,
      curvature: 0,
      curvatureVec: [0, 0, 0],
    };
  }
  const d2 = evaluateCurveD2(curve, t);
  const cross = vCross(d1.derivative, d2.secondDerivative);
  const denom = speed * speed * speed;
  const curvature = vLen(cross) / denom;
  const invSpeed2 = 1 / (speed * speed);
  const proj = vDot(d2.secondDerivative, tangent);
  const normalAccel = vSub(d2.secondDerivative, vScale(tangent, proj));
  const curvatureVec = vScale(normalAccel, invSpeed2);
  return { point: d1.point, tangent, curvature, curvatureVec };
}

function buildLineCurve3D(id: string, start: Point, end: Point): Curve {
  if (vDist(start, end) <= 1e-12) {
    failInvalid(`Line '${id}' must have distinct start and end points`);
  }
  return {
    kind: 'curve',
    id,
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [[start[0], start[1], start[2]], [end[0], end[1], end[2]]],
    weights: [1, 1],
  };
}

function circumcircleFrom3Points(
  p0: Point,
  p1: Point,
  p2: Point,
): { center: Point; normal: Point; radius: number; sweepAngleRad: number } {
  const a = vSub(p1, p0);
  const b = vSub(p2, p0);
  const cross = vCross(a, b);
  const crossLen2 = vDot(cross, cross);
  if (crossLen2 <= 1e-20) {
    failInvalid('3-point 3D arc points must not be collinear');
  }
  const aLen2 = vDot(a, a);
  const bLen2 = vDot(b, b);
  const term1 = vCross(cross, a);
  const term2 = vCross(b, cross);
  const offset = vScale(vAdd(vScale(term1, bLen2), vScale(term2, aLen2)), 1 / (2 * crossLen2));
  const center = vAdd(p0, offset);
  const radius = vLen(offset);
  const normal = vNorm(cross);

  const e1 = vNorm(vSub(p0, center));
  const e2 = vCross(normal, e1);
  const rMid = vSub(p1, center);
  const rEnd = vSub(p2, center);
  let angMid = Math.atan2(vDot(rMid, e2), vDot(rMid, e1));
  let angEnd = Math.atan2(vDot(rEnd, e2), vDot(rEnd, e1));
  if (angMid < 0) angMid += 2 * Math.PI;
  if (angEnd < 0) angEnd += 2 * Math.PI;
  if (angEnd < angMid) {
    const flippedNormal = vScale(normal, -1);
    const e2f = vCross(flippedNormal, e1);
    let angEndF = Math.atan2(vDot(rEnd, e2f), vDot(rEnd, e1));
    if (angEndF <= 0) angEndF += 2 * Math.PI;
    return { center, normal: flippedNormal, radius, sweepAngleRad: angEndF };
  }
  return { center, normal, radius, sweepAngleRad: angEnd };
}

/**
 * Builds an exact rational quadratic NURBS 3D circular arc from either
 * (center, normal, startPoint, sweepAngleDeg) or 3 points (startPoint, midPoint, endPoint).
 */
export function buildSketch3DArcCurve(spec: Sketch3DArcSpec): Curve {
  const p0 = checkPoint(spec.startPoint, `arc '${spec.id}' startPoint`);
  let center: Point;
  let normal: Point;
  let radius: number;
  let sweepRad: number;

  if (spec.midPoint !== undefined && spec.endPoint !== undefined) {
    const pMid = checkPoint(spec.midPoint, `arc '${spec.id}' midPoint`);
    const pEnd = checkPoint(spec.endPoint, `arc '${spec.id}' endPoint`);
    const circle = circumcircleFrom3Points(p0, pMid, pEnd);
    center = circle.center;
    normal = circle.normal;
    radius = circle.radius;
    sweepRad = circle.sweepAngleRad;
  } else if (spec.center !== undefined && spec.normal !== undefined && spec.sweepAngleDeg !== undefined) {
    center = checkPoint(spec.center, `arc '${spec.id}' center`);
    const rawN = checkPoint(spec.normal, `arc '${spec.id}' normal`);
    if (vLen(rawN) <= 1e-12) failInvalid(`arc '${spec.id}' normal must be non-zero`);
    normal = vNorm(rawN);
    const radial = vSub(p0, center);
    const axial = vDot(radial, normal);
    if (Math.abs(axial) > 1e-4) {
      failInvalid(`arc '${spec.id}' startPoint must lie in the arc plane orthogonal to normal`);
    }
    radius = vLen(radial);
    if (radius <= 1e-9) failInvalid(`arc '${spec.id}' radius must be positive`);
    if (!Number.isFinite(spec.sweepAngleDeg) || Math.abs(spec.sweepAngleDeg) <= 1e-6 || Math.abs(spec.sweepAngleDeg) > 360) {
      failInvalid(`arc '${spec.id}' sweepAngleDeg must be in (-360, 360] and non-zero`);
    }
    sweepRad = (spec.sweepAngleDeg * Math.PI) / 180;
    if (sweepRad < 0) {
      normal = vScale(normal, -1);
      sweepRad = -sweepRad;
    }
  } else {
    failInvalid(`arc '${spec.id}' requires either (midPoint, endPoint) or (center, normal, sweepAngleDeg)`);
  }

  const e1 = vNorm(vSub(p0, center));
  const e2 = vCross(normal, e1);
  const segCount = Math.max(1, Math.ceil(sweepRad / (Math.PI / 2)));
  const dTheta = sweepRad / segCount;
  const wMid = Math.cos(dTheta / 2);

  const controlPoints: Point[] = [];
  const weights: number[] = [];
  for (let i = 0; i < segCount; i++) {
    const a0 = i * dTheta;
    const a1 = (i + 1) * dTheta;
    const aMid = (a0 + a1) * 0.5;
    const pt0 = vAdd(center, vAdd(vScale(e1, radius * Math.cos(a0)), vScale(e2, radius * Math.sin(a0))));
    const rMid = radius / wMid;
    const ptMid = vAdd(center, vAdd(vScale(e1, rMid * Math.cos(aMid)), vScale(e2, rMid * Math.sin(aMid))));
    if (i === 0) {
      controlPoints.push(pt0);
      weights.push(1);
    }
    controlPoints.push(ptMid);
    weights.push(wMid);
    const pt1 = vAdd(center, vAdd(vScale(e1, radius * Math.cos(a1)), vScale(e2, radius * Math.sin(a1))));
    controlPoints.push(pt1);
    weights.push(1);
  }

  const knots: number[] = [0, 0, 0];
  for (let i = 1; i < segCount; i++) {
    const u = i / segCount;
    knots.push(u, u);
  }
  knots.push(1, 1, 1);

  return {
    kind: 'curve',
    id: spec.id,
    degree: 2,
    knots,
    controlPoints,
    weights,
  };
}

/**
 * Builds an exact rational quadratic 3D conic arc (ellipse, parabola, or hyperbola)
 * controlled by start, shoulder intersection point, end, and shape factor rho in (0.01, 0.99).
 */
export function buildSketch3DConicCurve(spec: Sketch3DConicSpec): Curve {
  const p0 = checkPoint(spec.start, `conic '${spec.id}' start`);
  const p1 = checkPoint(spec.shoulder, `conic '${spec.id}' shoulder`);
  const p2 = checkPoint(spec.end, `conic '${spec.id}' end`);
  if (!Number.isFinite(spec.rho) || spec.rho <= 0.01 || spec.rho >= 0.99) {
    failInvalid(`conic '${spec.id}' rho must be in (0.01, 0.99)`);
  }
  if (vDist(p0, p2) <= 1e-12) {
    failInvalid(`conic '${spec.id}' start and end points must be distinct`);
  }
  const w1 = spec.rho / (1 - spec.rho);
  return {
    kind: 'curve',
    id: spec.id,
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [p0, p1, p2],
    weights: [1, w1, 1],
  };
}

function solveLinearSystem(A: Float64Array[], rhs: Float64Array[]): Float64Array[] {
  const n = A.length;
  const cols = rhs[0].length;
  const M = A.map((row) => Float64Array.from(row));
  const B = rhs.map((row) => Float64Array.from(row));

  for (let k = 0; k < n; k++) {
    let pivotRow = k;
    let maxAbs = Math.abs(M[k][k]);
    for (let i = k + 1; i < n; i++) {
      const v = Math.abs(M[i][k]);
      if (v > maxAbs) {
        maxAbs = v;
        pivotRow = i;
      }
    }
    if (maxAbs <= 1e-15) {
      failInvalid('Singular linear system while solving 3D G2 spline');
    }
    if (pivotRow !== k) {
      const tmpM = M[k];
      M[k] = M[pivotRow];
      M[pivotRow] = tmpM;
      const tmpB = B[k];
      B[k] = B[pivotRow];
      B[pivotRow] = tmpB;
    }
    const piv = M[k][k];
    for (let i = k + 1; i < n; i++) {
      const factor = M[i][k] / piv;
      if (factor === 0) continue;
      for (let j = k; j < n; j++) M[i][j] -= factor * M[k][j];
      for (let c = 0; c < cols; c++) B[i][c] -= factor * B[k][c];
    }
  }

  const X: Float64Array[] = Array.from({ length: n }, () => new Float64Array(cols));
  for (let i = n - 1; i >= 0; i--) {
    for (let c = 0; c < cols; c++) {
      let sum = B[i][c];
      for (let j = i + 1; j < n; j++) sum -= M[i][j] * X[j][c];
      X[i][c] = sum / M[i][i];
    }
  }
  return X;
}

function evalBasisAt(knots: readonly number[], degree: number, nCtrl: number, u: number): Float64Array {
  const N = new Float64Array(nCtrl);
  if (u <= knots[degree]) {
    N[0] = 1;
    return N;
  }
  if (u >= knots[nCtrl]) {
    N[nCtrl - 1] = 1;
    return N;
  }
  let span = degree;
  for (let i = degree; i < nCtrl; i++) {
    if (u >= knots[i] && u < knots[i + 1]) {
      span = i;
      break;
    }
  }
  const left = new Float64Array(degree + 1);
  const right = new Float64Array(degree + 1);
  const local = new Float64Array(degree + 1);
  local[0] = 1;
  for (let j = 1; j <= degree; j++) {
    left[j] = u - knots[span + 1 - j];
    right[j] = knots[span + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const denom = right[r + 1] + left[j - r];
      const temp = denom > 1e-15 ? local[r] / denom : 0;
      local[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    local[j] = saved;
  }
  for (let r = 0; r <= degree; r++) {
    N[span - degree + r] = local[r];
  }
  return N;
}

function chordLengthParams(points: readonly Point[]): number[] {
  const n = points.length;
  const params = new Array<number>(n);
  params[0] = 0;
  let total = 0;
  for (let i = 1; i < n; i++) {
    const d = vDist(points[i - 1], points[i]);
    total += Math.max(d, 1e-9);
    params[i] = total;
  }
  if (total <= 1e-12) failInvalid('3D spline points must span non-zero length');
  for (let i = 0; i < n; i++) params[i] /= total;
  params[n - 1] = 1;
  return params;
}

function elevateBezierToCubic(curve: Curve): Curve {
  if (curve.degree === 3) return curve;
  const pts = curve.controlPoints;
  const [u0, u1] = curveDomain(curve);
  if (curve.degree === 2 && pts.length === 3) {
    const [q0, q1, q2] = pts;
    return {
      ...curve,
      degree: 3,
      knots: [u0, u0, u0, u0, u1, u1, u1, u1],
      controlPoints: [
        [q0[0], q0[1], q0[2]],
        [(q0[0] + 2 * q1[0]) / 3, (q0[1] + 2 * q1[1]) / 3, (q0[2] + 2 * q1[2]) / 3],
        [(2 * q1[0] + q2[0]) / 3, (2 * q1[1] + q2[1]) / 3, (2 * q1[2] + q2[2]) / 3],
        [q2[0], q2[1], q2[2]],
      ],
      weights: [1, 1, 1, 1],
    };
  }
  if (curve.degree === 1 && pts.length === 2) {
    const [q0, q1] = pts;
    return {
      ...curve,
      degree: 3,
      knots: [u0, u0, u0, u0, u1, u1, u1, u1],
      controlPoints: [
        [q0[0], q0[1], q0[2]],
        [(2 * q0[0] + q1[0]) / 3, (2 * q0[1] + q1[1]) / 3, (2 * q0[2] + q1[2]) / 3],
        [(q0[0] + 2 * q1[0]) / 3, (q0[1] + 2 * q1[1]) / 3, (q0[2] + 2 * q1[2]) / 3],
        [q1[0], q1[1], q1[2]],
      ],
      weights: [1, 1, 1, 1],
    };
  }
  return curve;
}

function insertKnotNonRational(curve: Curve, uBar: number): Curve {
  const p = curve.degree;
  const knots = curve.knots;
  const cps = curve.controlPoints;
  const n = cps.length;
  let k = -1;
  for (let i = p; i < n; i++) {
    if (uBar >= knots[i] && uBar < knots[i + 1]) {
      k = i;
      break;
    }
  }
  if (k < 0) return curve;

  const newKnots: number[] = new Array(knots.length + 1);
  for (let i = 0; i <= k; i++) newKnots[i] = knots[i];
  newKnots[k + 1] = uBar;
  for (let i = k + 1; i < knots.length; i++) newKnots[i + 1] = knots[i];

  const newCps: Point[] = new Array(n + 1);
  for (let i = 0; i <= k - p; i++) {
    const pt = cps[i];
    newCps[i] = [pt[0], pt[1], pt[2]];
  }
  for (let i = k - p + 1; i <= k; i++) {
    const denom = knots[i + p] - knots[i];
    const alpha = denom > 1e-15 ? (uBar - knots[i]) / denom : 0;
    const prev = cps[i - 1];
    const curr = cps[i];
    newCps[i] = [
      (1 - alpha) * prev[0] + alpha * curr[0],
      (1 - alpha) * prev[1] + alpha * curr[1],
      (1 - alpha) * prev[2] + alpha * curr[2],
    ];
  }
  for (let i = k + 1; i <= n; i++) {
    const pt = cps[i - 1];
    newCps[i] = [pt[0], pt[1], pt[2]];
  }

  return {
    ...curve,
    knots: newKnots,
    controlPoints: newCps,
    weights: new Array(newCps.length).fill(1),
  };
}

function ensureMinCubicSplineControlPoints(curve: Curve, minCtrl = 6): Curve {
  let cur = elevateBezierToCubic(curve);
  if (cur.degree !== 3) return cur;
  if (cur.controlPoints.length === 4 && minCtrl >= 6) {
    const [u0, u1] = curveDomain(cur);
    cur = insertKnotNonRational(cur, u0 + (u1 - u0) / 3);
    cur = insertKnotNonRational(cur, u0 + (2 * (u1 - u0)) / 3);
  }
  while (cur.controlPoints.length < minCtrl) {
    const p = cur.degree;
    const n = cur.controlPoints.length;
    let bestIdx = p;
    let bestSpan = -1;
    for (let i = p; i < n; i++) {
      const span = cur.knots[i + 1] - cur.knots[i];
      if (span > bestSpan) {
        bestSpan = span;
        bestIdx = i;
      }
    }
    if (bestSpan <= 1e-12) break;
    const uMid = 0.5 * (cur.knots[bestIdx] + cur.knots[bestIdx + 1]);
    cur = insertKnotNonRational(cur, uMid);
  }
  return cur;
}

/**
 * Builds a C²/G² 3D cubic NURBS spline interpolating `points` with optional
 * clamped start/end tangent handles.
 */
export function buildSketch3DSplineCurve(spec: Sketch3DSplineSpec): Curve {
  if (!Array.isArray(spec.points) || spec.points.length < 2) {
    failInvalid(`spline '${spec.id}' requires at least 2 points`);
  }
  const pts: Point[] = spec.points.map((p, idx) => checkPoint(p, `spline '${spec.id}' point[${idx}]`));
  if (spec.closed && vDist(pts[0], pts[pts.length - 1]) > 1e-9) {
    pts.push([pts[0][0], pts[0][1], pts[0][2]]);
  }
  const hasT0 = spec.startTangent !== undefined;
  const hasT1 = spec.endTangent !== undefined;

  if (!hasT0 && !hasT1) {
    // Closed 3D spline with >= 3 distinct points: enforce exact C² periodic continuity
    // across the closing seam (C'(0) = C'(1) and C''(0) = C''(1)) so there is zero G0 kink (#5275).
    if (spec.closed && pts.length >= 4) {
      const m = pts.length;
      const params = chordLengthParams(pts);
      const nCtrl = m + 2;
      const deg = 3;
      const knots: number[] = [];
      for (let i = 0; i <= deg; i++) knots.push(0);
      const interiorCount = nCtrl - deg - 1;
      for (let i = 1; i <= interiorCount; i++) {
        const idx = (i * (m - 1)) / (interiorCount + 1);
        const lo = Math.floor(idx);
        const hi = Math.min(m - 1, lo + 1);
        const frac = idx - lo;
        knots.push(params[lo] * (1 - frac) + params[hi] * frac);
      }
      for (let i = 0; i <= deg; i++) knots.push(1);

      const A: Float64Array[] = Array.from({ length: nCtrl }, () => new Float64Array(nCtrl));
      const B: Float64Array[] = Array.from({ length: nCtrl }, () => new Float64Array(3));
      for (let i = 0; i < m; i++) {
        A[i] = evalBasisAt(knots, deg, nCtrl, params[i]);
        B[i][0] = pts[i][0];
        B[i][1] = pts[i][1];
        B[i][2] = pts[i][2];
      }
      // C'(0) - C'(1) = 0
      const h1 = Math.max(knots[4], 1e-9);
      const h2 = Math.max(knots[5], 1e-9);
      const g1 = Math.max(1 - knots[nCtrl - 1], 1e-9);
      const g2 = Math.max(1 - knots[nCtrl - 2], 1e-9);
      const s0 = deg / h1;
      const s1 = deg / g1;
      A[m][0] = -s0;
      A[m][1] = s0;
      A[m][nCtrl - 2] = s1;
      A[m][nCtrl - 1] = -s1;
      // C''(0) - C''(1) = 0
      const c00 = 6 / (h1 * h1);
      const c01 = -(6 / h1) * (1 / h1 + 1 / h2);
      const c02 = 6 / (h1 * h2);
      const c12 = 6 / (g1 * g2);
      const c11 = -(6 / g1) * (1 / g1 + 1 / g2);
      const c10 = 6 / (g1 * g1);
      A[m + 1][0] += c00;
      A[m + 1][1] += c01;
      A[m + 1][2] += c02;
      A[m + 1][nCtrl - 3] -= c12;
      A[m + 1][nCtrl - 2] -= c11;
      A[m + 1][nCtrl - 1] -= c10;

      const sol = solveLinearSystem(A, B);
      const controlPoints: Point[] = sol.map((r) => [r[0], r[1], r[2]]);
      return {
        kind: 'curve',
        id: spec.id,
        degree: deg,
        knots,
        controlPoints,
        weights: new Array(controlPoints.length).fill(1),
      };
    }

    const deg = Math.min(3, pts.length - 1);
    const params = chordLengthParams(pts);
    const knots = averagedKnots(params, deg);
    const fit = interpolateCurvePlain(pts, deg, params, knots);
    return {
      kind: 'curve',
      id: spec.id,
      degree: fit.degree,
      knots: fit.knots,
      controlPoints: fit.points,
      weights: new Array(fit.points.length).fill(1),
    };
  }

  const m = pts.length;
  const params = chordLengthParams(pts);
  const totalChord = pts.reduce((acc, p, i) => (i === 0 ? 0 : acc + vDist(pts[i - 1], p)), 0);
  const extra = (hasT0 ? 1 : 0) + (hasT1 ? 1 : 0);
  const nCtrl = m + extra;
  const deg = Math.min(3, nCtrl - 1);

  const knots: number[] = [];
  for (let i = 0; i <= deg; i++) knots.push(0);
  const interiorCount = nCtrl - deg - 1;
  if (interiorCount > 0) {
    const sampleKnots: number[] = [];
    if (m === 2) {
      for (let i = 1; i <= interiorCount; i++) sampleKnots.push(i / (interiorCount + 1));
    } else {
      for (let i = 1; i <= interiorCount; i++) {
        const idx = (i * (m - 1)) / (interiorCount + 1);
        const lo = Math.floor(idx);
        const hi = Math.min(m - 1, lo + 1);
        const frac = idx - lo;
        sampleKnots.push(params[lo] * (1 - frac) + params[hi] * frac);
      }
    }
    for (const k of sampleKnots) knots.push(k);
  }
  for (let i = 0; i <= deg; i++) knots.push(1);

  const A: Float64Array[] = Array.from({ length: nCtrl }, () => new Float64Array(nCtrl));
  const B: Float64Array[] = Array.from({ length: nCtrl }, () => new Float64Array(3));

  let row = 0;
  for (let i = 0; i < m; i++) {
    const basis = evalBasisAt(knots, deg, nCtrl, params[i]);
    A[row] = basis;
    B[row][0] = pts[i][0];
    B[row][1] = pts[i][1];
    B[row][2] = pts[i][2];
    row++;
  }

  if (hasT0) {
    const t0Raw = checkPoint(spec.startTangent, `spline '${spec.id}' startTangent`);
    const t0Len = vLen(t0Raw);
    if (t0Len <= 1e-12) failInvalid(`spline '${spec.id}' startTangent must be non-zero`);
    const t0Vec = t0Len <= 1.0001 && t0Len >= 0.9999 ? vScale(t0Raw, totalChord) : t0Raw;
    const scale = deg / Math.max(knots[deg + 1], 1e-9);
    A[row][0] = -scale;
    A[row][1] = scale;
    B[row][0] = t0Vec[0];
    B[row][1] = t0Vec[1];
    B[row][2] = t0Vec[2];
    row++;
  }

  if (hasT1) {
    const t1Raw = checkPoint(spec.endTangent, `spline '${spec.id}' endTangent`);
    const t1Len = vLen(t1Raw);
    if (t1Len <= 1e-12) failInvalid(`spline '${spec.id}' endTangent must be non-zero`);
    const t1Vec = t1Len <= 1.0001 && t1Len >= 0.9999 ? vScale(t1Raw, totalChord) : t1Raw;
    const scale = deg / Math.max(1 - knots[nCtrl - 1], 1e-9);
    A[row][nCtrl - 2] = -scale;
    A[row][nCtrl - 1] = scale;
    B[row][0] = t1Vec[0];
    B[row][1] = t1Vec[1];
    B[row][2] = t1Vec[2];
    row++;
  }

  const sol = solveLinearSystem(A, B);
  const controlPoints: Point[] = sol.map((r) => [r[0], r[1], r[2]]);

  const solved: Curve = {
    kind: 'curve',
    id: spec.id,
    degree: deg,
    knots,
    controlPoints,
    weights: new Array(controlPoints.length).fill(1),
  };

  // For m = 2 with a single clamped tangent (nCtrl = 3, deg = 2), exact degree
  // elevation to cubic Bézier preserves C(u) and C'(u) identically while maintaining
  // a valid cubic spline (nCtrl = 4, knots.length = 8 = nCtrl + deg + 1).
  return deg === 2 && controlPoints.length === 3 ? elevateBezierToCubic(solved) : solved;
}

function safeEvaluateSurfaceD1(surface: Surface, u: number, v: number) {
  const su = nudgeOffSingularInteriorKnot(surface.knotsU, surface.degreeU, u, surface.degreeU);
  const sv = nudgeOffSingularInteriorKnot(surface.knotsV, surface.degreeV, v, surface.degreeV);
  return evaluateSurfaceD1(surface, su, sv);
}

function safeEvaluateSurfaceD2(surface: Surface, u: number, v: number) {
  const su = nudgeOffSingularInteriorKnot(surface.knotsU, surface.degreeU, u, Math.max(1, surface.degreeU - 1));
  const sv = nudgeOffSingularInteriorKnot(surface.knotsV, surface.degreeV, v, Math.max(1, surface.degreeV - 1));
  return evaluateSurfaceD2(surface, su, sv);
}

function geodesicAccelerationUv(
  surface: Surface,
  u: number,
  v: number,
  du: number,
  dv: number,
): [number, number] {
  const d2 = safeEvaluateSurfaceD2(surface, u, v);
  const Su = d2.du;
  const Sv = d2.dv;
  const E = vDot(Su, Su);
  const F = vDot(Su, Sv);
  const G = vDot(Sv, Sv);
  const det = E * G - F * F;
  if (det <= 1e-18) return [0, 0];

  const acc3 = vAdd(
    vAdd(vScale(d2.duu, du * du), vScale(d2.duv, 2 * du * dv)),
    vScale(d2.dvv, dv * dv),
  );
  const rhsU = -vDot(acc3, Su);
  const rhsV = -vDot(acc3, Sv);
  const ddu = (G * rhsU - F * rhsV) / det;
  const ddv = (-F * rhsU + E * rhsV) / det;
  return [ddu, ddv];
}

function traceGeodesicUv(
  surface: Surface,
  startUv: readonly [number, number],
  initialDirUv: readonly [number, number],
  lengthMM: number,
  samples: number,
): Point[] {
  const { u0, u1, v0, v1 } = surfaceDomain(surface);
  let u = clampVal(startUv[0], u0, u1);
  let v = clampVal(startUv[1], v0, v1);

  const d1Init = safeEvaluateSurfaceD1(surface, u, v);
  const v3Init = vAdd(vScale(d1Init.du, initialDirUv[0]), vScale(d1Init.dv, initialDirUv[1]));
  const speed0 = vLen(v3Init);
  if (speed0 <= 1e-12) {
    failInvalid('Geodesic initialDirUv produces zero 3D velocity on surface');
  }
  let du = initialDirUv[0] / speed0;
  let dv = initialDirUv[1] / speed0;

  const ds = lengthMM / samples;
  const uvPts: Point[] = [[u, v, 0]];

  for (let step = 0; step < samples; step++) {
    const [a1u, a1v] = geodesicAccelerationUv(surface, u, v, du, dv);
    const k1u = du;
    const k1v = dv;

    const u2 = clampVal(u + 0.5 * ds * k1u, u0, u1);
    const v2 = clampVal(v + 0.5 * ds * k1v, v0, v1);
    const du2 = du + 0.5 * ds * a1u;
    const dv2 = dv + 0.5 * ds * a1v;
    const [a2u, a2v] = geodesicAccelerationUv(surface, u2, v2, du2, dv2);

    const u3 = clampVal(u + 0.5 * ds * du2, u0, u1);
    const v3 = clampVal(v + 0.5 * ds * dv2, v0, v1);
    const du3 = du + 0.5 * ds * a2u;
    const dv3 = dv + 0.5 * ds * a2v;
    const [a3u, a3v] = geodesicAccelerationUv(surface, u3, v3, du3, dv3);

    const u4 = clampVal(u + ds * du3, u0, u1);
    const v4 = clampVal(v + ds * dv3, v0, v1);
    const du4 = du + ds * a3u;
    const dv4 = dv + ds * a3v;
    const [a4u, a4v] = geodesicAccelerationUv(surface, u4, v4, du4, dv4);

    const uNext = u + (ds / 6) * (k1u + 2 * du2 + 2 * du3 + du4);
    const vNext = v + (ds / 6) * (k1v + 2 * dv2 + 2 * dv3 + dv4);
    const domainEps = 1e-12;
    const outOfBounds =
      uNext < u0 - domainEps || uNext > u1 + domainEps || vNext < v0 - domainEps || vNext > v1 + domainEps;

    if (outOfBounds) {
      let tExit = 1;
      const stepU = uNext - u;
      const stepV = vNext - v;
      if (uNext < u0 && stepU < -1e-15) tExit = Math.min(tExit, (u0 - u) / stepU);
      if (uNext > u1 && stepU > 1e-15) tExit = Math.min(tExit, (u1 - u) / stepU);
      if (vNext < v0 && stepV < -1e-15) tExit = Math.min(tExit, (v0 - v) / stepV);
      if (vNext > v1 && stepV > 1e-15) tExit = Math.min(tExit, (v1 - v) / stepV);
      tExit = clampVal(tExit, 0, 1);
      const uExit = clampVal(u + tExit * stepU, u0, u1);
      const vExit = clampVal(v + tExit * stepV, v0, v1);
      if (Math.hypot(uExit - u, vExit - v) > 1e-9) {
        const prev3 = evaluateSurface(surface, u, v);
        const exit3 = evaluateSurface(surface, uExit, vExit);
        if (vDist(prev3, exit3) > 1e-9) {
          uvPts.push([uExit, vExit, 0]);
        }
      }
      break;
    }

    u = clampVal(uNext, u0, u1);
    v = clampVal(vNext, v0, v1);
    du += (ds / 6) * (a1u + 2 * a2u + 2 * a3u + a4u);
    dv += (ds / 6) * (a1v + 2 * a2v + 2 * a3v + a4v);

    const d1Now = safeEvaluateSurfaceD1(surface, u, v);
    const vel3 = vAdd(vScale(d1Now.du, du), vScale(d1Now.dv, dv));
    const spd = vLen(vel3);
    if (spd > 1e-12) {
      du /= spd;
      dv /= spd;
    }
    const prevUv = uvPts[uvPts.length - 1];
    if (Math.hypot(u - prevUv[0], v - prevUv[1]) > 1e-9) {
      uvPts.push([u, v, 0]);
    }
  }
  if (uvPts.length < 2) {
    failInvalid('Geodesic starts on surface boundary pointing outside the surface domain');
  }
  return uvPts;
}

/**
 * Builds a UV or Geodesic Curve-on-Face 3D NURBS curve together with its synchronized
 * 2D p-curve in the surface's `(u, v)` parameter space.
 */
export function buildCurveOnFace3D(spec: Sketch3DCurveOnFaceSpec): Sketch3DCurveOnFaceResult {
  const surface = spec.surface;
  if (!surface || surface.kind !== 'surface') {
    failInvalid(`curve-on-face '${spec.id}' requires a valid NURBS surface`);
  }
  const { u0, u1, v0, v1 } = surfaceDomain(surface);
  const samples = Math.max(8, Math.min(256, Math.round(spec.samples ?? 32)));
  let uvTrack: Point[];

  if (spec.mode === 'uv') {
    if (!Array.isArray(spec.uvPoints) || spec.uvPoints.length < 2) {
      failInvalid(`curve-on-face '${spec.id}' in uv mode requires at least 2 uvPoints`);
    }
    const rawUv: Point[] = spec.uvPoints.map((pt, idx) => {
      const uu = Number(pt[0]);
      const vv = Number(pt[1]);
      if (!Number.isFinite(uu) || !Number.isFinite(vv)) {
        failInvalid(`curve-on-face '${spec.id}' uvPoints[${idx}] must be finite`);
      }
      return [clampVal(uu, u0, u1), clampVal(vv, v0, v1), 0];
    });
    const degUv = Math.min(3, rawUv.length - 1);
    const paramsUv = chordLengthParams(rawUv);
    const knotsUv = averagedKnots(paramsUv, degUv);
    const fitUv = interpolateCurvePlain(rawUv, degUv, paramsUv, knotsUv);
    const pcurvePre: Curve = {
      kind: 'curve',
      id: `${spec.id}_pcurve_pre`,
      degree: fitUv.degree,
      knots: fitUv.knots,
      controlPoints: fitUv.points,
      weights: new Array(fitUv.points.length).fill(1),
    };
    uvTrack = [];
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const p = evaluateCurve(pcurvePre, t);
      uvTrack.push([clampVal(p[0], u0, u1), clampVal(p[1], v0, v1), 0]);
    }
  } else if (spec.mode === 'geodesic') {
    if (!spec.startUv || !spec.initialDirUv || !Number.isFinite(spec.lengthMM) || (spec.lengthMM ?? 0) <= 1e-6) {
      failInvalid(`curve-on-face '${spec.id}' in geodesic mode requires startUv, initialDirUv, and positive lengthMM`);
    }
    uvTrack = traceGeodesicUv(surface, spec.startUv, spec.initialDirUv, spec.lengthMM!, samples);
  } else {
    failInvalid(`curve-on-face '${spec.id}' unsupported mode '${String(spec.mode)}'`);
  }

  const pts3D: Point[] = uvTrack.map((uv) => evaluateSurface(surface, uv[0], uv[1]));
  const params = chordLengthParams(pts3D);
  const deg = Math.min(3, pts3D.length - 1);
  const knots = averagedKnots(params, deg);
  const fit3D = interpolateCurvePlain(pts3D, deg, params, knots);
  const fitPcurve = interpolateCurvePlain(uvTrack, deg, params, knots);

  const curve: Curve = {
    kind: 'curve',
    id: spec.id,
    degree: fit3D.degree,
    knots: fit3D.knots,
    controlPoints: fit3D.points,
    weights: new Array(fit3D.points.length).fill(1),
  };
  const pcurve: Curve = {
    kind: 'curve',
    id: `${spec.id}_pcurve`,
    degree: fitPcurve.degree,
    knots: fitPcurve.knots,
    controlPoints: fitPcurve.points,
    weights: new Array(fitPcurve.points.length).fill(1),
  };

  let maxSurfaceDeviationMM = 0;
  let maxGeodesicCurvature = 0;
  const auditCount = 24;
  for (let i = 1; i < auditCount; i++) {
    const t = i / auditCount;
    const p3 = evaluateCurve(curve, t);
    const pUv = evaluateCurve(pcurve, t);
    const u = clampVal(pUv[0], u0, u1);
    const v = clampVal(pUv[1], v0, v1);
    const onSurf = evaluateSurface(surface, u, v);
    const dev = vDist(p3, onSurf);
    if (dev > maxSurfaceDeviationMM) maxSurfaceDeviationMM = dev;

    if (curve.degree >= 2) {
      const d1s = safeEvaluateSurfaceD1(surface, u, v);
      const surfNormal = vNorm(vCross(d1s.du, d1s.dv));
      const d1c = evaluateCurveD1(curve, t);
      const d2c = evaluateCurveD2(curve, t);
      const spd = vLen(d1c.derivative);
      if (spd > 1e-9 && vLen(surfNormal) > 0.5) {
        const tang = vScale(d1c.derivative, 1 / spd);
        const side = vCross(surfNormal, tang);
        const kg = Math.abs(vDot(d2c.secondDerivative, side)) / (spd * spd);
        if (kg > maxGeodesicCurvature) maxGeodesicCurvature = kg;
      }
    }
  }

  return {
    id: spec.id,
    mode: spec.mode,
    surfaceId: spec.surfaceId ?? surface.id,
    curve,
    pcurve,
    arcLengthMM: estimateCurveLength(curve),
    maxSurfaceDeviationMM,
    maxGeodesicCurvature,
  };
}

function surfaceToPatch(surface: Surface): Patch {
  const { u0, u1, v0, v1 } = surfaceDomain(surface);
  return {
    at: (uv) => evaluateSurface(surface, clampVal(uv[0], u0, u1), clampVal(uv[1], v0, v1)),
    box: [[u0, v0], [u1, v1]],
  };
}

/**
 * Computes an associative Surface-Surface Intersection (SSI) 3D curve and synchronized
 * p-curves on both surfaces.
 */
export function buildAssociativeSsiCurve3D(spec: Sketch3DSsiCurveSpec): Sketch3DSsiCurveResult {
  if (!spec.surfaceA || spec.surfaceA.kind !== 'surface' || !spec.surfaceB || spec.surfaceB.kind !== 'surface') {
    failInvalid(`ssi '${spec.id}' requires two valid NURBS surfaces`);
  }
  const patchA = surfaceToPatch(spec.surfaceA);
  const patchB = surfaceToPatch(spec.surfaceB);
  const chains = intersectPatches(patchA, patchB, { step: 0.5, tolerance: spec.toleranceMM ?? 1e-3 });
  if (!chains || chains.length === 0) {
    failInvalid(`ssi '${spec.id}' found no intersection curve between surfaces`);
  }
  const idx = spec.chainIndex ?? 0;
  if (!Number.isInteger(idx) || idx < 0 || idx >= chains.length) {
    failInvalid(`ssi '${spec.id}' chainIndex ${idx} out of range [0, ${chains.length - 1}]`);
  }
  const chain = chains[idx];
  const sync = fitSynchronizedIntersectionCurve(chain, patchA, patchB, {
    tolerance: spec.toleranceMM ?? 1e-3,
  });

  const curve: Curve = {
    kind: 'curve',
    id: spec.id,
    degree: sync.curve3d.degree,
    knots: Array.from(sync.curve3d.knots),
    controlPoints: sync.curve3d.controlPoints.map((p) => [p[0], p[1], p[2]] as Point),
    weights: new Array(sync.curve3d.controlPoints.length).fill(1),
  };

  const uvAPts: Point[] = chain.uvA.map((uv) => [uv[0], uv[1], 0]);
  const uvBPts: Point[] = chain.uvB.map((uv) => [uv[0], uv[1], 0]);
  const params = chordLengthParams(chain.points);
  const deg = Math.min(3, chain.points.length - 1);
  const knots = averagedKnots(params, deg);
  const fitA = interpolateCurvePlain(uvAPts, deg, params, knots);
  const fitB = interpolateCurvePlain(uvBPts, deg, params, knots);

  const pcurveA: Curve = {
    kind: 'curve',
    id: `${spec.id}_pcurveA`,
    degree: fitA.degree,
    knots: fitA.knots,
    controlPoints: fitA.points,
    weights: new Array(fitA.points.length).fill(1),
  };
  const pcurveB: Curve = {
    kind: 'curve',
    id: `${spec.id}_pcurveB`,
    degree: fitB.degree,
    knots: fitB.knots,
    controlPoints: fitB.points,
    weights: new Array(fitB.points.length).fill(1),
  };

  return {
    id: spec.id,
    surfaceAId: spec.surfaceAId ?? spec.surfaceA.id,
    surfaceBId: spec.surfaceBId ?? spec.surfaceB.id,
    chainCount: chains.length,
    chainIndex: idx,
    closed: chain.closed,
    curve,
    pcurveA,
    pcurveB,
    arcLengthMM: estimateCurveLength(curve),
    maxDeviationMM: sync.certification.maxDeviation,
  };
}

function buildInitialEntityState(spec: Sketch3DEntitySpec): MutableEntityState {
  if (!spec || typeof spec.id !== 'string' || spec.id.trim().length === 0) {
    failInvalid('Every 3D sketch entity must have a non-empty string id');
  }
  switch (spec.kind) {
    case 'line': {
      const p0 = checkPoint(spec.start, `line '${spec.id}' start`);
      const p1 = checkPoint(spec.end, `line '${spec.id}' end`);
      return {
        id: spec.id,
        kind: 'line',
        spec,
        fixed: false,
        points: [p0, p1],
        curve: buildLineCurve3D(spec.id, p0, p1),
      };
    }
    case 'arc': {
      const curve = buildSketch3DArcCurve(spec);
      const [u0, u1] = curveDomain(curve);
      const p0 = evaluateCurve(curve, u0);
      const pEnd = evaluateCurve(curve, u1);
      const isFullCircle =
        (spec.sweepAngleDeg !== undefined && Math.abs(spec.sweepAngleDeg) >= 360 - 1e-6) ||
        vDist(p0, pEnd) <= 1e-7;
      if (isFullCircle) {
        const p120 = evaluateCurve(curve, u0 + (u1 - u0) / 3);
        const p240 = evaluateCurve(curve, u0 + (2 * (u1 - u0)) / 3);
        return {
          id: spec.id,
          kind: 'arc',
          spec,
          fixed: false,
          points: [p0, p120, p240],
          arcIsFullCircle: true,
          curve,
        };
      }
      const pMid = evaluateCurve(curve, 0.5 * (u0 + u1));
      return {
        id: spec.id,
        kind: 'arc',
        spec,
        fixed: false,
        points: [p0, pMid, pEnd],
        arcIsFullCircle: false,
        curve,
      };
    }
    case 'conic': {
      const curve = buildSketch3DConicCurve(spec);
      return {
        id: spec.id,
        kind: 'conic',
        spec,
        fixed: false,
        points: [
          checkPoint(spec.start, `conic '${spec.id}' start`),
          checkPoint(spec.shoulder, `conic '${spec.id}' shoulder`),
          checkPoint(spec.end, `conic '${spec.id}' end`),
        ],
        curve,
      };
    }
    case 'spline': {
      const curve = buildSketch3DSplineCurve(spec);
      return {
        id: spec.id,
        kind: 'spline',
        spec,
        fixed: false,
        points: spec.points.map((p, i) => checkPoint(p, `spline '${spec.id}' point[${i}]`)),
        startTangent: spec.startTangent ? checkPoint(spec.startTangent, `spline '${spec.id}' startTangent`) : undefined,
        endTangent: spec.endTangent ? checkPoint(spec.endTangent, `spline '${spec.id}' endTangent`) : undefined,
        curve,
      };
    }
    case 'curve-on-face': {
      const res = buildCurveOnFace3D(spec);
      const [u0, u1] = curveDomain(res.curve);
      return {
        id: spec.id,
        kind: 'curve-on-face',
        spec,
        fixed: true,
        points: [evaluateCurve(res.curve, u0), evaluateCurve(res.curve, u1)],
        curve: res.curve,
        pcurve: res.pcurve,
      };
    }
    case 'ssi': {
      const res = buildAssociativeSsiCurve3D(spec);
      const [u0, u1] = curveDomain(res.curve);
      return {
        id: spec.id,
        kind: 'ssi',
        spec,
        fixed: true,
        points: [evaluateCurve(res.curve, u0), evaluateCurve(res.curve, u1)],
        curve: res.curve,
        pcurve: res.pcurveA,
        pcurveB: res.pcurveB,
      };
    }
    default:
      failInvalid(`Unsupported 3D sketch entity kind`);
  }
}

function rebuildEntityCurve(st: MutableEntityState): void {
  if (st.kind === 'line') {
    st.curve = buildLineCurve3D(st.id, st.points[0], st.points[1]);
  } else if (st.kind === 'arc') {
    if (st.arcIsFullCircle) {
      const circle = circumcircleFrom3Points(st.points[0], st.points[1], st.points[2]);
      st.curve = buildSketch3DArcCurve({
        id: st.id,
        kind: 'arc',
        center: circle.center,
        normal: circle.normal,
        startPoint: st.points[0],
        sweepAngleDeg: 360,
      });
    } else {
      st.curve = buildSketch3DArcCurve({
        id: st.id,
        kind: 'arc',
        startPoint: st.points[0],
        midPoint: st.points[1],
        endPoint: st.points[2],
      });
    }
  } else if (st.kind === 'conic') {
    const cSpec = st.spec as Sketch3DConicSpec;
    st.curve = buildSketch3DConicCurve({
      id: st.id,
      kind: 'conic',
      start: st.points[0],
      shoulder: st.points[1],
      end: st.points[2],
      rho: cSpec.rho,
    });
  } else if (st.kind === 'spline') {
    const sSpec = st.spec as Sketch3DSplineSpec;
    st.curve = buildSketch3DSplineCurve({
      id: st.id,
      kind: 'spline',
      points: st.points,
      startTangent: st.startTangent,
      endTangent: st.endTangent,
      closed: sSpec.closed,
    });
    if (st.onSurface !== undefined && !sSpec.closed) {
      // Densify and project interior spline samples onto the target surface so the
      // cubic curve stays within linear tolerance everywhere on curved surfaces (#5275).
      const surf = st.onSurface;
      const [u0, u1] = curveDomain(st.curve);
      const denseN = 20;
      let maxDrift = 0;
      const projected: Point[] = [];
      for (let k = 0; k <= denseN; k++) {
        const u = u0 + ((u1 - u0) * k) / denseN;
        const p = evaluateCurve(st.curve, u);
        const cp = closestPointOnSurface(surf, p);
        const d = vDist(p, cp.point);
        if (d > maxDrift) maxDrift = d;
        projected.push(k === 0 ? st.points[0] : k === denseN ? st.points[st.points.length - 1] : cp.point);
      }
      if (maxDrift > 1e-5) {
        // Provide both endpoint tangents projected onto the surface tangent plane so the
        // clamped cubic B-spline uses exact Piegl-Tiller interior knots params[1..m-2]
        // with zero endpoint oscillation (< 1e-5 mm surface residual).
        const projectTanToSurface = (pt: Point, rawTan: Point): Point => {
          const cp = closestPointOnSurface(surf, pt);
          const d1s = safeEvaluateSurfaceD1(surf, cp.u, cp.v);
          const n = vNorm(vCross(d1s.du, d1s.dv));
          if (vLen(n) <= 0.5) return vNorm(rawTan);
          const proj = vNorm(vSub(rawTan, vScale(n, vDot(rawTan, n))));
          return vLen(proj) > 0.5 ? proj : vNorm(rawTan);
        };
        const rawEndTan = vSub(
          vAdd(vScale(projected[denseN], 3), projected[denseN - 2]),
          vScale(projected[denseN - 1], 4),
        );
        const rawStartTan = vSub(
          vScale(projected[1], 4),
          vAdd(vScale(projected[0], 3), projected[2]),
        );
        const tStart = st.startTangent ?? projectTanToSurface(projected[0], rawStartTan);
        const tEnd = st.endTangent ?? projectTanToSurface(projected[denseN], rawEndTan);
        st.curve = buildSketch3DSplineCurve({
          id: st.id,
          kind: 'spline',
          points: projected,
          startTangent: vLen(tStart) > 0.5 ? tStart : undefined,
          endTangent: vLen(tEnd) > 0.5 ? tEnd : undefined,
          closed: false,
        });
      }
    }
    if (st.startCurvatureTarget !== undefined) {
      adjustCubicSplineCurvatureAtEnd(st, 'start', st.startCurvatureTarget);
    }
    if (st.endCurvatureTarget !== undefined) {
      adjustCubicSplineCurvatureAtEnd(st, 'end', st.endCurvatureTarget);
    }
  }
}

function getEndpointIndex(st: MutableEntityState, end: Sketch3DEndpoint): number {
  if (st.kind === 'arc' && st.arcIsFullCircle) return 0;
  return end === 'start' ? 0 : st.points.length - 1;
}

function moveEntityEndpoint(st: MutableEntityState, end: Sketch3DEndpoint, target: Point): void {
  const idx = getEndpointIndex(st, end);
  if (st.kind === 'arc' && st.arcIsFullCircle) {
    const delta = vSub(target, st.points[0]);
    for (let i = 0; i < st.points.length; i++) {
      st.points[i] = vAdd(st.points[i], delta);
    }
  } else {
    st.points[idx] = [target[0], target[1], target[2]];
  }
}

function maxCurveSurfaceDistance(curve: Curve, surface: Surface, nSamples = 24): number {
  const [u0, u1] = curveDomain(curve);
  let maxDist = 0;
  for (let k = 0; k <= nSamples; k++) {
    const p = evaluateCurve(curve, u0 + ((u1 - u0) * k) / nSamples);
    const cp = closestPointOnSurface(surface, p);
    const d = vDist(p, cp.point);
    if (d > maxDist) maxDist = d;
  }
  return maxDist;
}

function adjustCubicSplineCurvatureAtEnd(
  st: MutableEntityState,
  end: Sketch3DEndpoint,
  targetCurvVec: Point,
): void {
  if (st.kind !== 'spline') return;
  let baseCurve = ensureMinCubicSplineControlPoints(st.curve, 6);
  if (baseCurve.degree !== 3 || baseCurve.controlPoints.length < 6) return;

  const applyOnce = (curve: Curve): Curve => {
    const cps = curve.controlPoints.map((p) => [p[0], p[1], p[2]] as Point);
    const knots = curve.knots;
    const n = cps.length;
    const kin = curveEndpointKinematics(curve, end);
    const d1 = evaluateCurveD1(curve, end === 'start' ? knots[3] : knots[n]);
    const speed = vLen(d1.derivative);
    if (speed <= 1e-9) return curve;
    const speed2 = speed * speed;

    const deltaKappa = vSub(targetCurvVec, kin.curvatureVec);
    const orthDeltaKappa = vSub(deltaKappa, vScale(kin.tangent, vDot(deltaKappa, kin.tangent)));
    const desiredDeltaC2 = vScale(orthDeltaKappa, speed2);

    if (end === 'start') {
      const h1 = Math.max(knots[4] - knots[3], 1e-6);
      const h2 = Math.max(knots[5] - knots[3], 1e-6);
      const coeff = 6 / (h1 * h2);
      const dP2 = vScale(desiredDeltaC2, 1 / coeff);
      cps[2] = vAdd(cps[2], dP2);
    } else {
      const h1 = Math.max(knots[n] - knots[n - 1], 1e-6);
      const h2 = Math.max(knots[n] - knots[n - 2], 1e-6);
      const coeff = 6 / (h1 * h2);
      const dPm3 = vScale(desiredDeltaC2, 1 / coeff);
      cps[n - 3] = vAdd(cps[n - 3], dPm3);
    }

    return {
      ...curve,
      controlPoints: cps,
    };
  };

  let candidate = applyOnce(baseCurve);
  // If constrained to a surface, localize the curvature adjustment via endpoint knot insertion
  // so cps[2]/cps[n-3] does not pull the spline off the surface (#5275).
  if (st.onSurface !== undefined) {
    for (let refine = 0; refine < 6; refine++) {
      if (maxCurveSurfaceDistance(candidate, st.onSurface, 24) <= 5e-5) break;
      const knots = baseCurve.knots;
      const n = baseCurve.controlPoints.length;
      const uInsert = end === 'start'
        ? 0.5 * (knots[3] + knots[4])
        : 0.5 * (knots[n - 1] + knots[n]);
      if (end === 'start' && uInsert - knots[3] <= 1e-7) break;
      if (end === 'end' && knots[n] - uInsert <= 1e-7) break;
      baseCurve = insertKnotNonRational(baseCurve, uInsert);
      candidate = applyOnce(baseCurve);
    }
  }
  st.curve = candidate;
}

function setSplineCurvatureTarget(
  st: MutableEntityState,
  end: Sketch3DEndpoint,
  targetCurvVec: Point,
): void {
  const copy: Point = [targetCurvVec[0], targetCurvVec[1], targetCurvVec[2]];
  if (end === 'start') st.startCurvatureTarget = copy;
  else st.endCurvatureTarget = copy;
  adjustCubicSplineCurvatureAtEnd(st, end, copy);
}

function applyConstraintStep(
  c: Sketch3DConstraintSpec,
  byId: Map<string, MutableEntityState>,
): void {
  if (c.kind === 'fixed') return;

  if (c.kind === 'coincident') {
    const a = byId.get(c.entityA);
    const b = byId.get(c.entityB);
    if (!a || !b) failInvalid(`coincident constraint references unknown entity`);
    const ia = getEndpointIndex(a, c.endA);
    const ib = getEndpointIndex(b, c.endB);
    const pa = a.points[ia];
    const pb = b.points[ib];
    if (a.fixed && b.fixed) return;
    if (a.fixed) {
      moveEntityEndpoint(b, c.endB, pa);
      rebuildEntityCurve(b);
    } else if (b.fixed) {
      moveEntityEndpoint(a, c.endA, pb);
      rebuildEntityCurve(a);
    } else {
      const mid: Point = [0.5 * (pa[0] + pb[0]), 0.5 * (pa[1] + pb[1]), 0.5 * (pa[2] + pb[2])];
      moveEntityEndpoint(a, c.endA, mid);
      moveEntityEndpoint(b, c.endB, mid);
      rebuildEntityCurve(a);
      rebuildEntityCurve(b);
    }
    return;
  }

  if (c.kind === 'on-surface') {
    const st = byId.get(c.entityId);
    if (!st) failInvalid(`on-surface constraint references unknown entity '${c.entityId}'`);
    if (st.fixed) return;
    const target = c.target ?? 'all-points';
    if (target === 'start') {
      const idx = getEndpointIndex(st, 'start');
      const cp = closestPointOnSurface(c.surface, st.points[idx]);
      moveEntityEndpoint(st, 'start', cp.point);
    } else if (target === 'end') {
      const idx = getEndpointIndex(st, 'end');
      const cp = closestPointOnSurface(c.surface, st.points[idx]);
      moveEntityEndpoint(st, 'end', cp.point);
    } else {
      for (let i = 0; i < st.points.length; i++) {
        const cp = closestPointOnSurface(c.surface, st.points[i]);
        st.points[i] = [cp.point[0], cp.point[1], cp.point[2]];
      }
    }
    rebuildEntityCurve(st);
    return;
  }

  if (c.kind === '3d-tangent') {
    const a = byId.get(c.entityA);
    if (!a) failInvalid(`3d-tangent constraint references unknown entity '${c.entityA}'`);

    if (c.surface !== undefined && c.entityB === undefined) {
      if (a.fixed) return;
      const kinA = curveEndpointKinematics(a.curve, c.endA);
      const cp = closestPointOnSurface(c.surface, kinA.point);
      const d1s = safeEvaluateSurfaceD1(c.surface, cp.u, cp.v);
      const surfN = vNorm(vCross(d1s.du, d1s.dv));
      if (vLen(surfN) <= 0.5) return;
      const projT = vNorm(vSub(kinA.tangent, vScale(surfN, vDot(kinA.tangent, surfN))));
      if (vLen(projT) <= 0.5) return;
      if (a.kind === 'spline') {
        if (c.endA === 'start') a.startTangent = projT;
        else a.endTangent = projT;
        rebuildEntityCurve(a);
      } else if (a.kind === 'line') {
        const len = vDist(a.points[0], a.points[1]);
        if (c.endA === 'start') a.points[1] = vAdd(a.points[0], vScale(projT, len));
        else a.points[0] = vSub(a.points[1], vScale(projT, len));
        rebuildEntityCurve(a);
      }
      return;
    }

    if (!c.entityB || !c.endB) {
      failInvalid(`3d-tangent constraint requires either (entityB, endB) or surface`);
    }
    const b = byId.get(c.entityB);
    if (!b) failInvalid(`3d-tangent constraint references unknown entity '${c.entityB}'`);

    const kinA = curveEndpointKinematics(a.curve, c.endA);
    const kinB = curveEndpointKinematics(b.curve, c.endB);
    // Topological G1 polarity (#5275): end->start / start->end require matching travel direction
    // (T_A = +T_B), whereas end->end / start->start require opposing travel direction (T_A = -T_B).
    const sameSense = c.endA !== c.endB;
    const tA = kinA.tangent;
    const tBAligned = sameSense ? kinB.tangent : vScale(kinB.tangent, -1);

    let targetDir: Point;
    if (a.fixed && !b.fixed) targetDir = tA;
    else if (b.fixed && !a.fixed) targetDir = tBAligned;
    else targetDir = vNorm(vAdd(tA, tBAligned));
    if (vLen(targetDir) <= 0.5) targetDir = tA;

    if (!a.fixed && a.kind === 'spline') {
      if (c.endA === 'start') a.startTangent = targetDir;
      else a.endTangent = targetDir;
      rebuildEntityCurve(a);
    } else if (!a.fixed && a.kind === 'line') {
      const len = vDist(a.points[0], a.points[1]);
      if (c.endA === 'start') a.points[1] = vAdd(a.points[0], vScale(targetDir, len));
      else a.points[0] = vSub(a.points[1], vScale(targetDir, len));
      rebuildEntityCurve(a);
    }

    const targetDirB = sameSense ? targetDir : vScale(targetDir, -1);
    if (!b.fixed && b.kind === 'spline') {
      if (c.endB === 'start') b.startTangent = targetDirB;
      else b.endTangent = targetDirB;
      rebuildEntityCurve(b);
    } else if (!b.fixed && b.kind === 'line') {
      const len = vDist(b.points[0], b.points[1]);
      if (c.endB === 'start') b.points[1] = vAdd(b.points[0], vScale(targetDirB, len));
      else b.points[0] = vSub(b.points[1], vScale(targetDirB, len));
      rebuildEntityCurve(b);
    }
    return;
  }

  if (c.kind === 'equal-curvature') {
    const a = byId.get(c.entityA);
    const b = byId.get(c.entityB);
    if (!a || !b) failInvalid(`equal-curvature constraint references unknown entity`);
    const kinA = curveEndpointKinematics(a.curve, c.endA);
    const kinB = curveEndpointKinematics(b.curve, c.endB);
    if (a.fixed && !b.fixed && b.kind === 'spline') {
      setSplineCurvatureTarget(b, c.endB, kinA.curvatureVec);
    } else if (b.fixed && !a.fixed && a.kind === 'spline') {
      setSplineCurvatureTarget(a, c.endA, kinB.curvatureVec);
    } else if (!b.fixed && b.kind === 'spline') {
      setSplineCurvatureTarget(b, c.endB, kinA.curvatureVec);
    } else if (!a.fixed && a.kind === 'spline') {
      setSplineCurvatureTarget(a, c.endA, kinB.curvatureVec);
    }
  }
}

function evaluateConstraintDiagnostic(
  c: Sketch3DConstraintSpec,
  index: number,
  byId: Map<string, MutableEntityState>,
  linTol: number,
  angTolDeg: number,
  curvTol: number,
): Sketch3DConstraintDiagnostic {
  const cid = c.id ?? `constraint_${index}`;
  if (c.kind === 'fixed') {
    return { id: cid, kind: 'fixed', satisfied: true, residualMM: 0, angleErrorDeg: 0, curvatureError: 0 };
  }
  if (c.kind === 'coincident') {
    const a = byId.get(c.entityA)!;
    const b = byId.get(c.entityB)!;
    const kinA = curveEndpointKinematics(a.curve, c.endA);
    const kinB = curveEndpointKinematics(b.curve, c.endB);
    const residualMM = vDist(kinA.point, kinB.point);
    return { id: cid, kind: 'coincident', satisfied: residualMM <= linTol, residualMM, angleErrorDeg: 0, curvatureError: 0 };
  }
  if (c.kind === 'on-surface') {
    const st = byId.get(c.entityId)!;
    const target = c.target ?? 'all-points';
    let maxDist = 0;
    if (target === 'start') {
      const p = curveEndpointKinematics(st.curve, 'start').point;
      maxDist = vDist(p, closestPointOnSurface(c.surface, p).point);
    } else if (target === 'end') {
      const p = curveEndpointKinematics(st.curve, 'end').point;
      maxDist = vDist(p, closestPointOnSurface(c.surface, p).point);
    } else {
      for (const p of st.points) {
        const d = vDist(p, closestPointOnSurface(c.surface, p).point);
        if (d > maxDist) maxDist = d;
      }
      // For splines (and curves-on-face / SSI), measure the actual curve along its domain so
      // control-point edits like equal-curvature cannot hide off-surface curve drift (#5275).
      if (st.kind === 'spline' || st.kind === 'curve-on-face' || st.kind === 'ssi') {
        maxDist = Math.max(maxDist, maxCurveSurfaceDistance(st.curve, c.surface, 24));
      }
    }
    return { id: cid, kind: 'on-surface', satisfied: maxDist <= linTol, residualMM: maxDist, angleErrorDeg: 0, curvatureError: 0 };
  }
  if (c.kind === '3d-tangent') {
    const a = byId.get(c.entityA)!;
    const kinA = curveEndpointKinematics(a.curve, c.endA);
    if (c.surface !== undefined && c.entityB === undefined) {
      const cp = closestPointOnSurface(c.surface, kinA.point);
      const d1s = safeEvaluateSurfaceD1(c.surface, cp.u, cp.v);
      const surfN = vNorm(vCross(d1s.du, d1s.dv));
      const sinAng = clampVal(Math.abs(vDot(kinA.tangent, surfN)), 0, 1);
      const angleErrorDeg = (Math.asin(sinAng) * 180) / Math.PI;
      return { id: cid, kind: '3d-tangent', satisfied: angleErrorDeg <= angTolDeg, residualMM: 0, angleErrorDeg, curvatureError: 0 };
    }
    const b = byId.get(c.entityB!)!;
    const kinB = curveEndpointKinematics(b.curve, c.endB!);
    const sameSense = c.endA !== c.endB!;
    const signedDot = sameSense ? vDot(kinA.tangent, kinB.tangent) : -vDot(kinA.tangent, kinB.tangent);
    const cosAng = clampVal(signedDot, -1, 1);
    const angleErrorDeg = (Math.acos(cosAng) * 180) / Math.PI;
    return { id: cid, kind: '3d-tangent', satisfied: angleErrorDeg <= angTolDeg, residualMM: 0, angleErrorDeg, curvatureError: 0 };
  }
  const a = byId.get(c.entityA)!;
  const b = byId.get(c.entityB)!;
  const kinA = curveEndpointKinematics(a.curve, c.endA);
  const kinB = curveEndpointKinematics(b.curve, c.endB);
  const curvatureError = vDist(kinA.curvatureVec, kinB.curvatureVec);
  return {
    id: cid,
    kind: 'equal-curvature',
    satisfied: curvatureError <= curvTol,
    residualMM: 0,
    angleErrorDeg: 0,
    curvatureError,
  };
}

/**
 * Solves a full 3D curve sketch containing 3D lines, arcs, conics, G² splines,
 * UV/Geodesic curves-on-face, and associative SSI curves under 3D geometric constraints
 * (`coincident`, `on-surface`, `3d-tangent`, `equal-curvature`, `fixed`).
 */
export function solveSketch3D(options: SolveSketch3DOptions): Sketch3DSolveResult {
  if (!options || !Array.isArray(options.entities) || options.entities.length === 0) {
    failInvalid('solveSketch3D requires at least one 3D sketch entity');
  }
  const maxIterations = Math.max(1, Math.min(200, Math.round(options.maxIterations ?? 24)));
  const linTol = options.linearToleranceMM ?? 1e-4;
  const angTolDeg = options.angleToleranceDeg ?? 0.05;
  const curvTol = options.curvatureTolerance ?? 1e-3;
  const constraints = options.constraints ?? [];

  const states: MutableEntityState[] = [];
  const byId = new Map<string, MutableEntityState>();
  for (const spec of options.entities) {
    if (byId.has(spec.id)) {
      failInvalid(`Duplicate 3D sketch entity id '${spec.id}'`);
    }
    const st = buildInitialEntityState(spec);
    states.push(st);
    byId.set(st.id, st);
  }

  for (const c of constraints) {
    if (c.kind === 'fixed') {
      const st = byId.get(c.entityId);
      if (!st) failInvalid(`fixed constraint references unknown entity '${c.entityId}'`);
      st.fixed = true;
    } else if (c.kind === 'on-surface' && (c.target ?? 'all-points') === 'all-points') {
      const st = byId.get(c.entityId);
      if (st) st.onSurface = c.surface;
    }
  }

  const orderedConstraints = [
    ...constraints.filter((c) => c.kind === 'on-surface' || c.kind === 'coincident'),
    ...constraints.filter((c) => c.kind === '3d-tangent'),
    ...constraints.filter((c) => c.kind === 'equal-curvature'),
  ];

  let iterations = 0;
  let converged = false;
  let diagnostics: Sketch3DConstraintDiagnostic[] = [];

  for (let iter = 1; iter <= maxIterations; iter++) {
    iterations = iter;
    for (const c of orderedConstraints) {
      applyConstraintStep(c, byId);
    }
    diagnostics = constraints.map((c, idx) =>
      evaluateConstraintDiagnostic(c, idx, byId, linTol, angTolDeg, curvTol),
    );
    if (diagnostics.every((d) => d.satisfied)) {
      converged = true;
      break;
    }
  }

  if (diagnostics.length === 0) {
    converged = true;
  }

  let maxResidualMM = 0;
  let maxAngleErrorDeg = 0;
  let maxCurvatureError = 0;
  for (const d of diagnostics) {
    if (d.residualMM > maxResidualMM) maxResidualMM = d.residualMM;
    if (d.angleErrorDeg > maxAngleErrorDeg) maxAngleErrorDeg = d.angleErrorDeg;
    if (d.curvatureError > maxCurvatureError) maxCurvatureError = d.curvatureError;
  }

  const resolvedEntities: Sketch3DResolvedEntity[] = states.map((st) => {
    const startKin = curveEndpointKinematics(st.curve, 'start');
    const endKin = curveEndpointKinematics(st.curve, 'end');
    return {
      id: st.id,
      kind: st.kind,
      curve: st.curve,
      pcurve: st.pcurve,
      pcurveB: st.pcurveB,
      arcLengthMM: estimateCurveLength(st.curve),
      startPoint: startKin.point,
      endPoint: endKin.point,
      startTangent: startKin.tangent,
      endTangent: endKin.tangent,
      startCurvature: startKin.curvature,
      endCurvature: endKin.curvature,
      startCurvatureVec: startKin.curvatureVec,
      endCurvatureVec: endKin.curvatureVec,
    };
  });

  return {
    converged,
    iterations,
    maxResidualMM,
    maxAngleErrorDeg,
    maxCurvatureError,
    entities: resolvedEntities,
    constraints: diagnostics,
  };
}
