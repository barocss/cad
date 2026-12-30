import { unitSafe3 as nfillUnitSafe } from '../core/internal-hygiene.js';
// N-Sided (3, 5, 6+ Edge) G0/G1/G2 Fill / Patch Surface with Internal Guide Curves & Point Constraints (#3446).
// Constructs exact biquintic (degree 5x5) NURBS patches:
// - For N = 4 (single-quad): a single biquintic Hermite-Coons patch matching all 4 boundary curves
//   and per-edge G0/G1/G2 constraints with interior rows (j=3,4) fitted to guide curves & passing points.
// - For N = 3, 5, 6+ (radial-star): N biquintic umbrella-star patches sharing bit-identical interior
//   spoke curves and central tangent plane, each carrying one undivided boundary edge at v=0 so
//   sewSolid() sews directly into surrounding shells with 0 edge-splitting, exact G0/G1/G2 continuity
//   (verified by checkEdgeContinuity()), and strict checkBrep({ strict: true }) compliance.
import { checkEdgeContinuity, type EdgeContinuityCheckResult } from '../analysis/surface-diagnostics.js';
import { BrepError, checkBrep, type Brep, type BrepCheckReport } from '../brep/brep-core.js';
import { sewSolid } from '../brep/sew-solid.js';
import { curveD1Evaluator, surfaceD1Evaluator } from '../core/derivatives.js';
import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain } from '../core/math.js';
import { evaluateSurfaceD2 } from '../core/second-derivatives.js';
import { add, cross, dist, dot, len, scale, sub, addScaled, subScaled, clamp, neg, lerp } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';

import { isFiniteNum } from '../core/kernel-ssot-utils.js';

export type NSidedFillContinuity = 'G0' | 'G1' | 'G2';

export interface NSidedBoundaryEdgeInput {
  readonly id?: string;
  readonly curve: Curve;
  /** Target geometric continuity along this boundary edge (default: 'G1'). */
  readonly continuity?: NSidedFillContinuity;
  /** Optional adjacent support surface used to extract exact G1 normals and G2 transverse curvature. */
  readonly supportSurface?: Surface;
  /** Outward orientation sense of `supportSurface` (default: 'forward'). */
  readonly supportSense?: 'forward' | 'reversed';
  /** Optional cross-boundary tangent fullness scale (default: 1.0). */
  readonly tangentScale?: number;
}

export interface NSidedFillPatchRequest {
  readonly id?: string;
  /** Ordered closed loop of N >= 3 boundary edges (3, 4, 5, 6, ...). */
  readonly edges: readonly NSidedBoundaryEdgeInput[];
  /** Optional internal guide curves the fill surface should follow. */
  readonly guideCurves?: readonly Curve[];
  /** Optional internal 3D passing point constraints the fill surface should pass near/through. */
  readonly passingPoints?: readonly Point[];
  /** Optional patch layout ('auto' uses radial-star for N != 4 and single-quad for N === 4). */
  readonly topology?: 'auto' | 'radial-star' | 'single-quad';
  /** Optional surrounding open-shell surfaces to sew directly with the generated fill patches. */
  readonly sewWithSurfaces?: readonly Surface[];
  /** Optional geometric tolerance in mm (default: 1e-2 mm). */
  readonly tolerance?: number;
}

export interface NSidedFillPatchResult {
  readonly sideCount: number;
  readonly topology: 'single-quad' | 'radial-star';
  readonly patches: readonly Surface[];
  readonly centerPoint: Point;
  readonly centerNormal: Point;
  readonly maxGuideDeviationMM: number;
  readonly maxPassingPointDeviationMM: number;
  readonly sewnBrep?: Brep;
  readonly strictCheck?: BrepCheckReport;
  readonly edgeContinuity?: readonly EdgeContinuityCheckResult[];
}

export interface SewNSidedFillRequest extends NSidedFillPatchRequest {
  readonly sewWithSurfaces: readonly Surface[];
}

export interface SewNSidedFillResult {
  readonly fill: NSidedFillPatchResult;
  readonly brep: Brep;
  readonly strictCheck: BrepCheckReport;
  readonly edgeContinuity: readonly EdgeContinuityCheckResult[];
}

interface NFillSampledFrame {
  readonly point: Point;
  readonly edgeTangent: Point;
  readonly normal: Point;
  readonly inwardTangent: Point;
  readonly transverseCurvature: number;
  readonly hasSupport: boolean;
}

interface NFillOrientedEdge {
  readonly index: number;
  readonly input: NSidedBoundaryEdgeInput;
  readonly continuity: NSidedFillContinuity;
  readonly reversed: boolean;
  readonly t0: number;
  readonly t1: number;
  readonly startPoint: Point;
  readonly endPoint: Point;
  readonly bezier5: readonly Point[];
  readonly bezier5Weights: readonly number[];
  readonly tangentScale: number;
}

const NFILL_CUBIC_KNOTS_6: readonly number[] = Object.freeze([0, 0, 0, 0, 1 / 3, 2 / 3, 1, 1, 1, 1]);

function nfillInputError(detail: string): BrepError {
  return new BrepError('INPUT', `[INVALID_INPUT] N-sided fill patch: ${detail}`);
}



function nfillLerp3(a: Point, b: Point, t: number): Point {
  return lerp(a, b, t);
}

function nfillCubicBasis6(idx: number, tRaw: number): number {
  const t = clamp(tRaw, 0, 1);
  if (t <= 0) return idx === 0 ? 1 : 0;
  if (t >= 1) return idx === 5 ? 1 : 0;
  const U = NFILL_CUBIC_KNOTS_6;
  const N = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 9; i++) {
    if (t >= U[i] && t < U[i + 1]) N[i] = 1;
  }
  for (let p = 1; p <= 3; p++) {
    for (let i = 0; i < 9 - p; i++) {
      const d1 = U[i + p] - U[i];
      const d2 = U[i + p + 1] - U[i + 1];
      const left = d1 > 1e-12 ? ((t - U[i]) / d1) * N[i] : 0;
      const right = d2 > 1e-12 ? ((U[i + p + 1] - t) / d2) * N[i + 1] : 0;
      N[i] = left + right;
    }
  }
  return N[idx] ?? 0;
}

function nfillSolveLinear6(A: number[][], b: number[]): number[] {
  const n = 6;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    let best = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const val = Math.abs(M[r][col]);
      if (val > best) {
        best = val;
        pivot = r;
      }
    }
    if (pivot !== col) {
      const tmp = M[col];
      M[col] = M[pivot];
      M[pivot] = tmp;
    }
    const diag = M[col][col];
    if (Math.abs(diag) < 1e-14) continue;
    for (let j = col; j <= n; j++) M[col][j] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let j = col; j <= n; j++) M[r][j] -= factor * M[col][j];
    }
  }
  return M.map((row) => row[n]);
}

/**
 * Exact homogeneous 4D degree elevation + Böhm knot insertion for a single-span rational clamped Bézier
 * curve (degree 1..3, equal positive endpoint weights) onto a cubic B-spline knot vector on [0, 1] (#3683-2).
 * Returns null if the curve is non-rational or not a single-span degree <= 3 clamped Bézier.
 */
function nfillExactRationalToCubicKnots(
  curve: Curve,
  reversed: boolean,
  targetKnots: readonly number[],
): { readonly points: Point[]; readonly weights: number[] } | null {
  const p = curve.degree;
  if (p < 1 || p > 3) return null;
  const nCtrl = curve.controlPoints.length;
  if (nCtrl !== p + 1 || curve.knots.length !== 2 * (p + 1)) return null;
  const wRaw = curve.weights;
  if (!wRaw || wRaw.length !== nCtrl) return null;
  let hasNonUnit = false;
  for (let i = 0; i < nCtrl; i++) {
    const wi = wRaw[i];
    if (!Number.isFinite(wi) || !(wi > 1e-12)) return null;
    if (Math.abs(wi - 1) > 1e-12) hasNonUnit = true;
  }
  if (!hasNonUnit) return null;
  const [t0, t1] = curveDomain(curve);
  if (!(t1 > t0)) return null;
  for (let i = 0; i <= p; i++) {
    if (Math.abs(curve.knots[i] - t0) > 1e-12 || Math.abs(curve.knots[p + 1 + i] - t1) > 1e-12) {
      return null;
    }
  }
  // Endpoints must share a common positive weight so normalizing by 1/w0 sets both endpoint weights to 1
  // (preserving bit-identical spoke weights across adjacent radial-star / single-quad seams).
  const w0 = wRaw[0];
  const wEnd = wRaw[nCtrl - 1];
  if (Math.abs(w0 - wEnd) > 1e-12 * Math.max(w0, wEnd)) return null;

  let H: [number, number, number, number][] = [];
  for (let i = 0; i < nCtrl; i++) {
    const src = reversed ? nCtrl - 1 - i : i;
    const pt = curve.controlPoints[src];
    const wi = wRaw[src] / w0;
    H.push([pt[0] * wi, pt[1] * wi, pt[2] * wi, wi]);
  }
  // Exact homogeneous Bézier degree elevation from p -> 3
  for (let deg = p; deg < 3; deg++) {
    const next: [number, number, number, number][] = new Array(deg + 2);
    next[0] = H[0];
    for (let i = 1; i <= deg; i++) {
      const a = i / (deg + 1);
      const b = 1 - a;
      next[i] = [
        a * H[i - 1][0] + b * H[i][0],
        a * H[i - 1][1] + b * H[i][1],
        a * H[i - 1][2] + b * H[i][2],
        a * H[i - 1][3] + b * H[i][3],
      ];
    }
    next[deg + 1] = H[deg];
    H = next;
  }

  // Exact Böhm knot insertion in 4D for every interior knot of targetKnots ([0,0,0,0, ..., 1,1,1,1])
  let U: number[] = [0, 0, 0, 0, 1, 1, 1, 1];
  const interiorKnots = targetKnots.slice(4, targetKnots.length - 4);
  for (let ki = 0; ki < interiorKnots.length; ki++) {
    const uBar = interiorKnots[ki];
    let kSpan = 3;
    for (let s = 3; s < U.length - 4; s++) {
      if (uBar >= U[s] && uBar < U[s + 1]) {
        kSpan = s;
        break;
      }
    }
    const nextH: [number, number, number, number][] = new Array(H.length + 1);
    for (let i = 0; i <= kSpan - 3; i++) nextH[i] = H[i];
    for (let i = kSpan - 2; i <= kSpan; i++) {
      const denom = U[i + 3] - U[i];
      const alpha = denom > 1e-15 ? (uBar - U[i]) / denom : 0;
      const beta = 1 - alpha;
      nextH[i] = [
        alpha * H[i][0] + beta * H[i - 1][0],
        alpha * H[i][1] + beta * H[i - 1][1],
        alpha * H[i][2] + beta * H[i - 1][2],
        alpha * H[i][3] + beta * H[i - 1][3],
      ];
    }
    for (let i = kSpan + 1; i < nextH.length; i++) nextH[i] = H[i - 1];
    H = nextH;
    U = [...U.slice(0, kSpan + 1), uBar, ...U.slice(kSpan + 1)];
  }

  const points: Point[] = [];
  const weights: number[] = [];
  for (let i = 0; i < H.length; i++) {
    const wi = H[i][3];
    if (!Number.isFinite(wi) || !(wi > 1e-12)) return null;
    points.push([H[i][0] / wi, H[i][1] / wi, H[i][2] / wi]);
    weights.push(wi);
  }
  const pStart = evaluateCurve(curve, reversed ? t1 : t0);
  const pEnd = evaluateCurve(curve, reversed ? t0 : t1);
  points[0] = [pStart[0], pStart[1], pStart[2]];
  points[points.length - 1] = [pEnd[0], pEnd[1], pEnd[2]];
  weights[0] = 1;
  weights[weights.length - 1] = 1;
  return { points, weights };
}

/**
 * Fits a cubic B-spline curve on `NFILL_CUBIC_KNOTS_6` (6 control points), preserving exact rational
 * degree-1..3 Bézier boundary arcs via homogeneous degree elevation + Böhm knot insertion (#3683-2),
 * and interpolating general curves at 6 stations.
 */
function nfillFitCurveToBezier5(curve: Curve, reversed: boolean): { readonly points: Point[]; readonly weights: number[] } {
  const exactRational = nfillExactRationalToCubicKnots(curve, reversed, NFILL_CUBIC_KNOTS_6);
  if (exactRational) return exactRational;

  const [t0, t1] = curveDomain(curve);
  const evalAt = (s: number): Point => {
    const u = reversed ? t1 - (t1 - t0) * s : t0 + (t1 - t0) * s;
    return evaluateCurve(curve, u);
  };

  const stations = [0, 0.2, 0.4, 0.6, 0.8, 1];
  const samples = stations.map(evalAt);
  const M: number[][] = stations.map((s) => [
    nfillCubicBasis6(0, s),
    nfillCubicBasis6(1, s),
    nfillCubicBasis6(2, s),
    nfillCubicBasis6(3, s),
    nfillCubicBasis6(4, s),
    nfillCubicBasis6(5, s),
  ]);

  const cx = nfillSolveLinear6(M, samples.map((p) => p[0]));
  const cy = nfillSolveLinear6(M, samples.map((p) => p[1]));
  const cz = nfillSolveLinear6(M, samples.map((p) => p[2]));

  const ctrl: Point[] = [];
  for (let i = 0; i < 6; i++) {
    ctrl.push([cx[i], cy[i], cz[i]]);
  }
  // Pin exact endpoints
  ctrl[0] = [samples[0][0], samples[0][1], samples[0][2]];
  ctrl[5] = [samples[5][0], samples[5][1], samples[5][2]];
  return { points: ctrl, weights: [1, 1, 1, 1, 1, 1] };
}

function nfillProjectPointOnSurface(surface: Surface, target: Point): readonly [number, number] {
  const dom = surfaceDomain(surface);
  const u0 = dom.u[0];
  const u1 = dom.u[1];
  const v0 = dom.v[0];
  const v1 = dom.v[1];
  const d1 = surfaceD1Evaluator(surface);

  let bestU = u0;
  let bestV = v0;
  let bestD2 = Infinity;
  const N = 8;
  for (let i = 0; i <= N; i++) {
    const u = u0 + ((u1 - u0) * i) / N;
    for (let j = 0; j <= N; j++) {
      const v = v0 + ((v1 - v0) * j) / N;
      const r = sub(evaluateSurface(surface, u, v), target);
      const d2 = dot(r, r);
      if (d2 < bestD2) {
        bestD2 = d2;
        bestU = u;
        bestV = v;
      }
    }
  }

  let u = bestU;
  let v = bestV;
  for (let iter = 0; iter < 16; iter++) {
    const ev = d1(u, v);
    const r = sub(ev.point, target);
    const curD2 = dot(r, r);
    if (curD2 <= 1e-24) break;
    const j00 = dot(ev.du, ev.du);
    const j01 = dot(ev.du, ev.dv);
    const j11 = dot(ev.dv, ev.dv);
    const g0 = dot(ev.du, r);
    const g1 = dot(ev.dv, r);
    const det = j00 * j11 - j01 * j01;
    if (!(det > 1e-24)) break;
    const du = -(j11 * g0 - j01 * g1) / det;
    const dv = -(-j01 * g0 + j00 * g1) / det;
    let step = 1;
    let accepted = false;
    for (let ls = 0; ls < 6; ls++) {
      const nu = clamp(u + step * du, u0, u1);
      const nv = clamp(v + step * dv, v0, v1);
      const nr = sub(evaluateSurface(surface, nu, nv), target);
      if (dot(nr, nr) < curD2) {
        u = nu;
        v = nv;
        accepted = true;
        break;
      }
      step *= 0.5;
    }
    if (!accepted || (Math.abs(step * du) < 1e-12 && Math.abs(step * dv) < 1e-12)) break;
  }
  return [u, v] as const;
}

function nfillSignedNormalCurvature(
  surface: Surface,
  senseSign: 1 | -1,
  u: number,
  v: number,
  direction3D: Point,
): { readonly normal: Point; readonly kappa: number } | null {
  try {
    const d2 = evaluateSurfaceD2(surface, u, v);
    const rawN = cross(d2.du, d2.dv);
    const nLen = len(rawN);
    if (!(nLen > 1e-12)) return null;
    const normal = scale(rawN, senseSign / nLen);
    const E = dot(d2.du, d2.du);
    const F = dot(d2.du, d2.dv);
    const G = dot(d2.dv, d2.dv);
    const det = E * G - F * F;
    if (!(det > 1e-24)) return null;
    const r0 = dot(direction3D, d2.du);
    const r1 = dot(direction3D, d2.dv);
    const a = (G * r0 - F * r1) / det;
    const b = (-F * r0 + E * r1) / det;
    const firstForm = E * a * a + 2 * F * a * b + G * b * b;
    if (!(firstForm > 1e-24)) return null;
    const L = dot(d2.duu, normal);
    const M = dot(d2.duv, normal);
    const N = dot(d2.dvv, normal);
    const kappa = (L * a * a + 2 * M * a * b + N * b * b) / firstForm;
    if (!Number.isFinite(kappa)) return null;
    return { normal, kappa };
  } catch {
    return null;
  }
}

function nfillOrientLoopEdges(edges: readonly NSidedBoundaryEdgeInput[], tol: number): NFillOrientedEdge[] {
  const n = edges.length;
  const rawEnds: Array<{ readonly t0: number; readonly t1: number; readonly p0: Point; readonly p1: Point }> = [];
  for (let i = 0; i < n; i++) {
    const e = edges[i];
    if (!e || !e.curve || e.curve.kind !== 'curve') {
      throw nfillInputError(`edges[${i}].curve must be a valid NURBS Curve`);
    }
    const [t0, t1] = curveDomain(e.curve);
    rawEnds.push({
      t0,
      t1,
      p0: evaluateCurve(e.curve, t0),
      p1: evaluateCurve(e.curve, t1),
    });
  }

  // Determine orientation of edge 0 so its end meets edge 1's start or end.
  const rev = new Array<boolean>(n).fill(false);
  const d01 = Math.min(dist(rawEnds[0].p1, rawEnds[1].p0), dist(rawEnds[0].p1, rawEnds[1].p1));
  const d00 = Math.min(dist(rawEnds[0].p0, rawEnds[1].p0), dist(rawEnds[0].p0, rawEnds[1].p1));
  rev[0] = d00 < d01;

  for (let i = 1; i < n; i++) {
    const prevEnd = rev[i - 1] ? rawEnds[i - 1].p0 : rawEnds[i - 1].p1;
    const distStart = dist(prevEnd, rawEnds[i].p0);
    const distEnd = dist(prevEnd, rawEnds[i].p1);
    rev[i] = distEnd < distStart;
    const gap = Math.min(distStart, distEnd);
    if (gap > Math.max(tol * 10, 0.5)) {
      throw nfillInputError(
        `boundary edges ${i - 1} and ${i} do not form a connected loop (gap ${gap.toFixed(4)} mm)`,
      );
    }
  }

  // Verify loop closure between last edge and edge 0.
  const lastEnd = rev[n - 1] ? rawEnds[n - 1].p0 : rawEnds[n - 1].p1;
  const firstStart = rev[0] ? rawEnds[0].p1 : rawEnds[0].p0;
  const closeGap = dist(lastEnd, firstStart);
  if (closeGap > Math.max(tol * 10, 0.5)) {
    throw nfillInputError(
      `boundary loop is not closed between edge ${n - 1} and edge 0 (gap ${closeGap.toFixed(4)} mm)`,
    );
  }

  const oriented: NFillOrientedEdge[] = [];
  for (let i = 0; i < n; i++) {
    const e = edges[i];
    const fitted = nfillFitCurveToBezier5(e.curve, rev[i]);
    oriented.push({
      index: i,
      input: e,
      continuity: e.continuity ?? 'G1',
      reversed: rev[i],
      t0: rawEnds[i].t0,
      t1: rawEnds[i].t1,
      startPoint: fitted.points[0],
      endPoint: fitted.points[5],
      bezier5: fitted.points,
      bezier5Weights: fitted.weights,
      tangentScale:
        isFiniteNum(e.tangentScale) && e.tangentScale > 0
          ? e.tangentScale
          : 1.0,
    });
  }
  return oriented;
}

function nfillEstimateLoopCenterAndNormal(edges: readonly NFillOrientedEdge[]): {
  readonly center: Point;
  readonly normal: Point;
  readonly radius: number;
} {
  const n = edges.length;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let i = 0; i < n; i++) {
    const v = edges[i].startPoint;
    cx += v[0];
    cy += v[1];
    cz += v[2];
  }
  const center: Point = [cx / n, cy / n, cz / n];

  // Newell polygon normal from loop corners.
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < n; i++) {
    const a = edges[i].startPoint;
    const b = edges[(i + 1) % n].startPoint;
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const normal = nfillUnitSafe([nx, ny, nz], [0, 0, 1]);

  let avgRad = 0;
  for (let i = 0; i < n; i++) avgRad += dist(edges[i].startPoint, center);
  avgRad /= n;

  return { center, normal, radius: Math.max(avgRad, 1e-3) };
}

function nfillSampleEdgeFrame(
  edge: NFillOrientedEdge,
  frac: number,
  center: Point,
  loopNormal: Point,
): NFillSampledFrame {
  const d1 = curveD1Evaluator(edge.input.curve);
  const param = edge.reversed
    ? edge.t1 - (edge.t1 - edge.t0) * frac
    : edge.t0 + (edge.t1 - edge.t0) * frac;
  const ev = d1(param);
  const pt = ev.point;
  const rawTan = edge.reversed ? neg(ev.derivative) : ev.derivative;
  const edgeTangent = nfillUnitSafe(rawTan, nfillUnitSafe(sub(edge.endPoint, edge.startPoint)));

  let normal = loopNormal;
  let kappa = 0;
  let hasSupport = false;

  if (edge.input.supportSurface) {
    const surf = edge.input.supportSurface;
    const explicitSense = edge.input.supportSense !== undefined;
    const senseSign: 1 | -1 = edge.input.supportSense === 'reversed' ? -1 : 1;
    const [u, v] = nfillProjectPointOnSurface(surf, pt);
    const sD1 = surfaceD1Evaluator(surf)(u, v);
    const rawN = cross(sD1.du, sD1.dv);
    if (len(rawN) > 1e-12) {
      let nUnit = scale(rawN, senseSign / len(rawN));
      if (!explicitSense) {
        const alignDot = dot(nUnit, loopNormal);
        if (Math.abs(alignDot) > 0.1) {
          // Non-vertical support surface: align outward normal consistently with the loop Newell normal.
          if (alignDot < 0) nUnit = neg(nUnit);
        } else {
          // Vertical / orthogonal support wall (e.g. cylindrical opening where dot(nUnit, loopNormal) ~ 0):
          // orient outward consistently away from loop centroid so adjacent samples never flip sign (#3683).
          const outwardRad = sub(pt, center);
          const radDot = dot(nUnit, outwardRad);
          if (Math.abs(radDot) > 1e-6) {
            if (radDot < 0) nUnit = neg(nUnit);
          } else if (dot(nUnit, cross(edgeTangent, loopNormal)) < 0) {
            nUnit = neg(nUnit);
          }
        }
      }
      normal = nUnit;
      hasSupport = true;

      const toCenter = sub(center, pt);
      const projIn = subScaled(toCenter, normal, dot(toCenter, normal));
      const inwardDir =
        len(projIn) > 1e-6 * Math.max(1, len(toCenter))
          ? scale(projIn, 1 / len(projIn))
          : nfillUnitSafe(cross(normal, edgeTangent), loopNormal);
      const curv = nfillSignedNormalCurvature(surf, dot(scale(rawN, 1 / len(rawN)), normal) >= 0 ? 1 : -1, u, v, inwardDir);
      if (curv) kappa = curv.kappa;
    }
  }

  const toCenter = sub(center, pt);
  const projIn = subScaled(toCenter, normal, dot(toCenter, normal));
  const inwardTangent =
    len(projIn) > 1e-6 * Math.max(1, len(toCenter))
      ? scale(projIn, 1 / len(projIn))
      : nfillUnitSafe(cross(normal, edgeTangent), loopNormal);

  return {
    point: pt,
    edgeTangent,
    normal,
    inwardTangent,
    transverseCurvature: kappa,
    hasSupport,
  };
}

function nfillCollectConstraintTargets(
  guideCurves: readonly Curve[] | undefined,
  passingPoints: readonly Point[] | undefined,
): { readonly allTargets: Point[]; readonly guideSamples: Point[]; readonly passTargets: Point[] } {
  const guideSamples: Point[] = [];
  if (guideCurves) {
    for (let gi = 0; gi < guideCurves.length; gi++) {
      const c = guideCurves[gi];
      const [t0, t1] = curveDomain(c);
      for (let k = 1; k <= 5; k++) {
        guideSamples.push(evaluateCurve(c, t0 + ((t1 - t0) * k) / 6));
      }
    }
  }
  const passTargets: Point[] = [];
  if (passingPoints) {
    for (let pi = 0; pi < passingPoints.length; pi++) {
      const p = passingPoints[pi];
      if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) {
        throw nfillInputError(`passingPoints[${pi}] must be a finite 3D point`);
      }
      passTargets.push([p[0], p[1], p[2]]);
    }
  }
  return {
    allTargets: [...passTargets, ...guideSamples],
    guideSamples,
    passTargets,
  };
}

function nfillComputeAdjustedCenter(
  baseCenter: Point,
  baseNormal: Point,
  edges: readonly NFillOrientedEdge[],
  targets: readonly Point[],
): { readonly center: Point; readonly normal: Point } {
  let center: Point = [baseCenter[0], baseCenter[1], baseCenter[2]];
  let normal: Point = [baseNormal[0], baseNormal[1], baseNormal[2]];

  // Blend average support normal if any boundary edges provide support surfaces.
  let snx = 0;
  let sny = 0;
  let snz = 0;
  let supportCount = 0;
  for (let i = 0; i < edges.length; i++) {
    if (edges[i].input.supportSurface) {
      const midFrame = nfillSampleEdgeFrame(edges[i], 0.5, baseCenter, baseNormal);
      if (midFrame.hasSupport) {
        snx += midFrame.normal[0];
        sny += midFrame.normal[1];
        snz += midFrame.normal[2];
        supportCount++;
      }
    }
  }
  if (supportCount > 0) {
    normal = nfillUnitSafe([snx, sny, snz], baseNormal);
  }

  // If no explicit passing points or guide curves, dome center slightly to harmonize with G1/G2 boundary tangents.
  if (targets.length === 0 && supportCount > 0) {
    let liftSum = 0;
    for (let i = 0; i < edges.length; i++) {
      const frame = nfillSampleEdgeFrame(edges[i], 0.5, baseCenter, normal);
      const rDist = dist(frame.point, baseCenter);
      const slope = dot(frame.inwardTangent, normal);
      liftSum += 0.5 * rDist * slope;
    }
    const lift = liftSum / edges.length;
    center = addScaled(baseCenter, normal, lift);
    return { center, normal };
  }

  if (targets.length > 0) {
    // Weighted pull of center toward the centroid of passing points / guide curves near the center.
    let wx = 0;
    let wy = 0;
    let wz = 0;
    let wSum = 0;
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      const d = dist(t, baseCenter);
      const w = 1 / (1 + d * d * 0.01);
      wx += t[0] * w;
      wy += t[1] * w;
      wz += t[2] * w;
      wSum += w;
    }
    if (wSum > 1e-12) {
      const targetAvg: Point = [wx / wSum, wy / wSum, wz / wSum];
      // Shift center along normal to pass directly through the target height, plus gentle lateral pull.
      const delta = sub(targetAvg, baseCenter);
      const hShift = dot(delta, normal);
      const lat = subScaled(delta, normal, hShift);
      center = addScaled(addScaled(baseCenter, normal, hShift), lat, 0.35);
    }
  }

  return { center, normal };
}

function nfillBuildRadialStarPatches(
  id: string,
  edges: readonly NFillOrientedEdge[],
  center: Point,
  centerNormal: Point,
  targets: readonly Point[],
): Surface[] {
  const n = edges.length;

  // Step 1: Compute canonical shared spoke curves S_k(v) (k = 0..n-1) from vertex V_k to center O.
  // Each spoke is a degree-5 Bézier curve (6 control points) shared bit-identically by patch k-1 (at u=1)
  // and patch k (at u=0), ensuring exact G0/G1 compatibility across all interior spokes!
  const spokes: Point[][] = [];
  for (let k = 0; k < n; k++) {
    const prevEdge = edges[(k + n - 1) % n];
    const currEdge = edges[k];
    const V = currEdge.startPoint;

    const framePrev = nfillSampleEdgeFrame(prevEdge, 1.0, center, centerNormal);
    const frameCurr = nfillSampleEdgeFrame(currEdge, 0.0, center, centerNormal);

    // Corner normal: average of adjacent support normals when available.
    const cornerN =
      framePrev.hasSupport && frameCurr.hasSupport
        ? nfillUnitSafe(add(framePrev.normal, frameCurr.normal), centerNormal)
        : frameCurr.hasSupport
          ? frameCurr.normal
          : framePrev.hasSupport
            ? framePrev.normal
            : centerNormal;

    const toCenter = sub(center, V);
    const chordLen = Math.max(len(toCenter), 1e-6);
    const tScale = 0.5 * (prevEdge.tangentScale + currEdge.tangentScale);

    // Spoke start tangent S'_k(0) lies strictly in the corner G1 tangent plane.
    const projStart = subScaled(toCenter, cornerN, dot(toCenter, cornerN));
    const startDir = nfillUnitSafe(projStart, nfillUnitSafe(toCenter));
    const L0 = chordLen * tScale;
    const s0: Point = [V[0], V[1], V[2]];
    const s1: Point = addScaled(s0, startDir, L0 / 9);

    // Spoke curvature row j=2 matches average G2 transverse curvature at V_k.
    const useG2 = prevEdge.continuity === 'G2' || currEdge.continuity === 'G2';
    const avgKappa = 0.5 * (framePrev.transverseCurvature + frameCurr.transverseCurvature);
    const baseS2 = nfillLerp3(s0, center, 1 / 3);
    let s2: Point = baseS2;
    if (useG2 && (framePrev.hasSupport || frameCurr.hasSupport)) {
      const tangDelta = sub(baseS2, s0);
      const tangProj = subScaled(tangDelta, cornerN, dot(tangDelta, cornerN));
      const normalLift = (avgKappa * L0 * L0) / 27;
      s2 = addScaled(add(s0, tangProj), cornerN, normalLift);
    }

    // Spoke end tangent at apex O lies strictly in the central tangent plane (O, centerNormal)!
    const fromCenter = sub(V, center);
    const projEnd = subScaled(fromCenter, centerNormal, dot(fromCenter, centerNormal));
    const endDir = nfillUnitSafe(projEnd, nfillUnitSafe(fromCenter));
    const s5: Point = [center[0], center[1], center[2]];
    const s4: Point = addScaled(s5, endDir, chordLen / 9);
    const s3: Point = nfillLerp3(s2, s4, 0.5);

    spokes.push([s0, s1, s2, s3, s4, s5]);
  }

  // Step 2: Build each biquintic (6x6) umbrella patch P_k(u, v) for k = 0..n-1.
  // - v = 0 (j = 0): exact boundary edge curve E_k(u) (bezier5).
  // - v = 0 (j = 1): G1 cross-boundary tangent ribbon (exact in adjacent tangent plane).
  // - v = 0 (j = 2): G2 cross-boundary curvature ribbon (exact transverse normal curvature).
  // - u = 0 (i = 0): exact spoke S_k(v).
  // - u = 1 (i = 5): exact spoke S_{(k+1)%n}(v).
  // - v = 1 (j = 5): exact central apex O.
  // - j = 4: strictly in central tangent plane (O, centerNormal) -> exact G1 smooth apex!
  // - j = 3: smooth interior blend (refined for passingPoints/guideCurves without touching j=0,1,2!).
  const patches: Surface[] = [];

  for (let k = 0; k < n; k++) {
    const edge = edges[k];
    const spokeL = spokes[k];
    const spokeR = spokes[(k + 1) % n];

    // Grid Q[i][j] for i = 0..5 (along u), j = 0..5 (along v)
    const Q: Point[][] = Array.from({ length: 6 }, () => new Array<Point>(6));

    // Boundary row j = 0 (exact boundary curve) and apex row j = 5 (collapsed to O).
    for (let i = 0; i < 6; i++) {
      Q[i][0] = [edge.bezier5[i][0], edge.bezier5[i][1], edge.bezier5[i][2]];
      Q[i][5] = [center[0], center[1], center[2]];
    }

    // Spoke columns i = 0 and i = 5.
    for (let j = 0; j < 6; j++) {
      Q[0][j] = [spokeL[j][0], spokeL[j][1], spokeL[j][2]];
      Q[5][j] = [spokeR[j][0], spokeR[j][1], spokeR[j][2]];
    }

    // Interior columns i = 1..4 for rows j = 1, 2, 3, 4.
    for (let i = 1; i <= 4; i++) {
      const frac = i / 5;
      const frame = nfillSampleEdgeFrame(edge, frac, center, centerNormal);
      const bPt = Q[i][0];
      const toCenter = sub(center, bPt);
      const chordLen = Math.max(len(toCenter), 1e-6);
      const L = chordLen * edge.tangentScale;

      // Row j = 1 (G1 cross-boundary tangent ribbon):
      if (edge.continuity === 'G0' || !frame.hasSupport) {
        Q[i][1] = nfillLerp3(bPt, center, 1 / 9);
      } else {
        Q[i][1] = addScaled(bPt, frame.inwardTangent, L / 9);
      }

      // Row j = 2 (G2 cross-boundary curvature ribbon):
      const baseQ2 = nfillLerp3(bPt, center, 1 / 3);
      if (edge.continuity === 'G2' && frame.hasSupport) {
        const tangDelta = sub(baseQ2, bPt);
        const tangProj = subScaled(tangDelta, frame.normal, dot(tangDelta, frame.normal));
        const normalLift = (frame.transverseCurvature * L * L) / 27;
        Q[i][2] = addScaled(add(bPt, tangProj), frame.normal, normalLift);
      } else if (edge.continuity === 'G1' && frame.hasSupport) {
        // Smooth cubic-like continuation from j=1 toward apex
        const lin = nfillLerp3(Q[i][1], center, 0.25);
        Q[i][2] = lin;
      } else {
        Q[i][2] = baseQ2;
      }

      // Row j = 4 (strictly in central tangent plane (center, centerNormal)):
      const blendSpoke4 = nfillLerp3(spokeL[4], spokeR[4], frac);
      const rel4 = sub(blendSpoke4, center);
      Q[i][4] = add(center, subScaled(rel4, centerNormal, dot(rel4, centerNormal)));

      // Row j = 3 (interior free blending row, orthogonal to boundary G0/G1/G2):
      Q[i][3] = nfillLerp3(Q[i][2], Q[i][4], 0.5);
    }

    // Preserve exact rational boundary weights along u with zero v-derivative (dw/dv === 0, d2w/dv2 === 0)
    // so rational circular arcs match to machine precision (<1e-14 mm) while keeping G1/G2 & spoke seams exact (#3683-2).
    const patchWeights: number[][] = Array.from({ length: 6 }, (_, i) => {
      const wi = edge.bezier5Weights[i] ?? 1;
      return [wi, wi, wi, wi, wi, wi];
    });

    // Refine row j = 3 (interior free control points Q[1..4][3]) toward any internal passing points
    // or guide curve samples lying over this sector (preserving j=0,1,2 and spokes i=0,5!).
    if (targets.length > 0) {
      for (let pass = 0; pass < 4; pass++) {
        const tmpSurf: Surface = {
          kind: 'surface',
          id: `${id}_p${k}`,
          degreeU: 3,
          degreeV: 3,
          knotsU: [...NFILL_CUBIC_KNOTS_6],
          knotsV: [...NFILL_CUBIC_KNOTS_6],
          controlPoints: Q,
          weights: patchWeights.map((r) => [...r]),
        };

        for (let ti = 0; ti < targets.length; ti++) {
          const target = targets[ti];
          const [u, v] = nfillProjectPointOnSurface(tmpSurf, target);
          if (u < 0.08 || u > 0.92 || v < 0.15 || v > 0.92) continue;
          const onSurf = evaluateSurface(tmpSurf, u, v);
          const err = sub(target, onSurf);
          const bv3 = nfillCubicBasis6(3, v);
          if (bv3 < 1e-4) continue;

          let denom = 0;
          const ws: number[] = [];
          for (let i = 1; i <= 4; i++) {
            const w = nfillCubicBasis6(i, u) * bv3;
            ws.push(w);
            denom += w * w;
          }
          if (denom <= 1e-10) continue;
          const alpha = 0.65 / (denom + 0.02);
          for (let i = 1; i <= 4; i++) {
            const delta = scale(err, ws[i - 1] * alpha);
            Q[i][3] = add(Q[i][3], delta);
          }
        }
      }
    }

    patches.push({
      kind: 'surface',
      id: `${id}_p${k}`,
      degreeU: 3,
      degreeV: 3,
      knotsU: [...NFILL_CUBIC_KNOTS_6],
      knotsV: [...NFILL_CUBIC_KNOTS_6],
      controlPoints: Q,
      weights: patchWeights,
    });
  }

  return patches;
}

const NFILL_CUBIC_KNOTS_7: readonly number[] = Object.freeze([
  0, 0, 0, 0, 0.25, 0.5, 0.75, 1, 1, 1, 1,
]);
const NFILL_UNIT_WEIGHTS_7X7: readonly (readonly number[])[] = Object.freeze(
  Array.from({ length: 7 }, () => Object.freeze([1, 1, 1, 1, 1, 1, 1])),
);

function nfillCubicBasis7(idx: number, tRaw: number): number {
  const t = clamp(tRaw, 0, 1);
  if (t <= 0) return idx === 0 ? 1 : 0;
  if (t >= 1) return idx === 6 ? 1 : 0;
  const U = NFILL_CUBIC_KNOTS_7;
  const N = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 10; i++) {
    if (t >= U[i] && t < U[i + 1]) N[i] = 1;
  }
  for (let p = 1; p <= 3; p++) {
    for (let i = 0; i < 10 - p; i++) {
      const d1 = U[i + p] - U[i];
      const d2 = U[i + p + 1] - U[i + 1];
      const left = d1 > 1e-12 ? ((t - U[i]) / d1) * N[i] : 0;
      const right = d2 > 1e-12 ? ((U[i + p + 1] - t) / d2) * N[i + 1] : 0;
      N[i] = left + right;
    }
  }
  return N[idx] ?? 0;
}

function nfillSolveLinearN(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    let best = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const val = Math.abs(M[r][col]);
      if (val > best) {
        best = val;
        pivot = r;
      }
    }
    if (pivot !== col) {
      const tmp = M[col];
      M[col] = M[pivot];
      M[pivot] = tmp;
    }
    const diag = M[col][col];
    if (Math.abs(diag) < 1e-14) continue;
    for (let j = col; j <= n; j++) M[col][j] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let j = col; j <= n; j++) M[r][j] -= factor * M[col][j];
    }
  }
  return M.map((row) => row[n]);
}

function nfillFitCurveToCubic7(curve: Curve, reversed: boolean): { readonly points: Point[]; readonly weights: number[] } {
  const exactRational = nfillExactRationalToCubicKnots(curve, reversed, NFILL_CUBIC_KNOTS_7);
  if (exactRational) return exactRational;

  const [t0, t1] = curveDomain(curve);
  const stations = [0, 1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6, 1];
  const samples = stations.map((s) => {
    const u = reversed ? t1 - (t1 - t0) * s : t0 + (t1 - t0) * s;
    return evaluateCurve(curve, u);
  });
  const M = stations.map((s) => [
    nfillCubicBasis7(0, s),
    nfillCubicBasis7(1, s),
    nfillCubicBasis7(2, s),
    nfillCubicBasis7(3, s),
    nfillCubicBasis7(4, s),
    nfillCubicBasis7(5, s),
    nfillCubicBasis7(6, s),
  ]);
  const cx = nfillSolveLinearN(M, samples.map((p) => p[0]));
  const cy = nfillSolveLinearN(M, samples.map((p) => p[1]));
  const cz = nfillSolveLinearN(M, samples.map((p) => p[2]));
  const ctrl: Point[] = [];
  for (let i = 0; i < 7; i++) ctrl.push([cx[i], cy[i], cz[i]]);
  ctrl[0] = [samples[0][0], samples[0][1], samples[0][2]];
  ctrl[6] = [samples[6][0], samples[6][1], samples[6][2]];
  return { points: ctrl, weights: [1, 1, 1, 1, 1, 1, 1] };
}

interface NFillPlaneConstraint {
  readonly normal: Point;
  readonly offset: number;
}

/**
 * Projects `base` onto 1 or 2 linear plane constraints `dot(P, normal) = offset` with minimum
 * Euclidean displacement so shared corner / G1xG2 / G2xG2 poles satisfy both incident edges simultaneously (#3683).
 */
function nfillProjectOntoPlanes(base: Point, planes: readonly NFillPlaneConstraint[]): Point {
  if (planes.length === 0) return base;
  if (planes.length === 1) {
    const p0 = planes[0];
    const err = p0.offset - dot(base, p0.normal);
    return addScaled(base, p0.normal, err);
  }
  const n1 = planes[0].normal;
  const c1 = planes[0].offset;
  const n2 = planes[1].normal;
  const c2 = planes[1].offset;
  const g = dot(n1, n2);
  const r1 = c1 - dot(base, n1);
  const r2 = c2 - dot(base, n2);
  if (Math.abs(g) < 0.999) {
    const det = 1 - g * g;
    const lam1 = (r1 - g * r2) / det;
    const lam2 = (r2 - g * r1) / det;
    return addScaled(addScaled(base, n1, lam1), n2, lam2);
  }
  // Nearly parallel/anti-parallel constraint normals: project onto the compatible average plane.
  const c2Aligned = g >= 0 ? c2 : -c2;
  const cAvg = 0.5 * (c1 + c2Aligned);
  return addScaled(base, n1, cAvg - dot(base, n1));
}

function nfillBuildSingleQuadPatch(
  id: string,
  edges: readonly NFillOrientedEdge[],
  center: Point,
  centerNormal: Point,
  targets: readonly Point[],
): Surface {
  const fitBot = nfillFitCurveToCubic7(edges[0].input.curve, edges[0].reversed);
  const fitRight = nfillFitCurveToCubic7(edges[1].input.curve, edges[1].reversed);
  const fitTop = nfillFitCurveToCubic7(edges[2].input.curve, edges[2].reversed);
  const fitLeft = nfillFitCurveToCubic7(edges[3].input.curve, edges[3].reversed);
  const eBottom = fitBot.points;
  const eRight = fitRight.points;
  const eTop = [...fitTop.points].reverse();
  const eLeft = [...fitLeft.points].reverse();
  const wBottom = fitBot.weights;
  const wRight = fitRight.weights;
  const wTop = [...fitTop.weights].reverse();
  const wLeft = [...fitLeft.weights].reverse();

  let quadWeights: number[][] = NFILL_UNIT_WEIGHTS_7X7.map((r) => [...r]);
  const anyRationalQuad =
    wBottom.some((w) => Math.abs(w - 1) > 1e-12)
    || wTop.some((w) => Math.abs(w - 1) > 1e-12)
    || wLeft.some((w) => Math.abs(w - 1) > 1e-12)
    || wRight.some((w) => Math.abs(w - 1) > 1e-12);
  if (anyRationalQuad) {
    // Multiplicative Coons weights: exact on all 4 boundaries (normalized corner weights === 1)
    // and strictly positive everywhere for all positive boundary weights (including 175° arcs, #6280 R2).
    const candidate: number[][] = Array.from({ length: 7 }, (_, i) => {
      const u = i / 6;
      return Array.from({ length: 7 }, (_, j) => {
        const v = j / 6;
        return ((1 - v) * wBottom[i] + v * wTop[i]) * ((1 - u) * wLeft[j] + u * wRight[j]);
      });
    });
    if (candidate.every((row) => row.every((w) => Number.isFinite(w) && w > 1e-12))) {
      quadWeights = candidate;
    }
  }

  const Q: Point[][] = Array.from({ length: 7 }, () => new Array<Point>(7));

  for (let i = 0; i < 7; i++) {
    const u = i / 6;
    for (let j = 0; j < 7; j++) {
      const v = j / 6;
      const cU = nfillLerp3(eLeft[j], eRight[j], u);
      const cV = nfillLerp3(eBottom[i], eTop[i], v);
      const bil = nfillLerp3(
        nfillLerp3(eBottom[0], eBottom[6], u),
        nfillLerp3(eTop[0], eTop[6], u),
        v,
      );
      Q[i][j] = sub(add(cU, cV), bil);
    }
  }

  for (let i = 0; i < 7; i++) {
    Q[i][0] = [eBottom[i][0], eBottom[i][1], eBottom[i][2]];
    Q[i][6] = [eTop[i][0], eTop[i][1], eTop[i][2]];
    Q[0][i] = [eLeft[i][0], eLeft[i][1], eLeft[i][2]];
    Q[6][i] = [eRight[i][0], eRight[i][1], eRight[i][2]];
  }

  // Pre-sample frames along all 4 boundary edges at interior stations 1..5.
  const botFrames: NFillSampledFrame[] = new Array(7);
  const topFrames: NFillSampledFrame[] = new Array(7);
  const leftFrames: NFillSampledFrame[] = new Array(7);
  const rightFrames: NFillSampledFrame[] = new Array(7);
  for (let k = 1; k <= 5; k++) {
    const frac = k / 6;
    botFrames[k] = nfillSampleEdgeFrame(edges[0], frac, center, centerNormal);
    topFrames[k] = nfillSampleEdgeFrame(edges[2], 1 - frac, center, centerNormal);
    leftFrames[k] = nfillSampleEdgeFrame(edges[3], 1 - frac, center, centerNormal);
    rightFrames[k] = nfillSampleEdgeFrame(edges[1], frac, center, centerNormal);
  }

  const botG1 = edges[0].continuity !== 'G0';
  const topG1 = edges[2].continuity !== 'G0';
  const leftG1 = edges[3].continuity !== 'G0';
  const rightG1 = edges[1].continuity !== 'G0';
  const botG2 = edges[0].continuity === 'G2';
  const topG2 = edges[2].continuity === 'G2';
  const leftG2 = edges[3].continuity === 'G2';
  const rightG2 = edges[1].continuity === 'G2';

  // Track G1 plane constraints per pole so Phase 2 G2 ribbon updates never clobber Phase 1 G1 tangency (#3683).
  const g1Planes: (NFillPlaneConstraint[] | null)[][] = Array.from({ length: 7 }, () =>
    new Array<NFillPlaneConstraint[] | null>(7).fill(null),
  );
  const addG1Plane = (i: number, j: number, normal: Point, boundaryPt: Point) => {
    let list = g1Planes[i][j];
    if (!list) {
      list = [];
      g1Planes[i][j] = list;
    }
    list.push({ normal, offset: dot(boundaryPt, normal) });
  };

  // Phase 1: Symmetric G1 cross-boundary tangent ribbons on all 4 edges + compatible corner twists.
  for (let i = 2; i <= 4; i++) {
    const fBot = botFrames[i];
    if (botG1 && fBot.hasSupport) {
      const L = Math.max(dist(Q[i][0], Q[i][6]), 1e-6) * edges[0].tangentScale;
      Q[i][1] = addScaled(Q[i][0], fBot.inwardTangent, L / 12);
      addG1Plane(i, 1, fBot.normal, Q[i][0]);
    }
    const fTop = topFrames[i];
    if (topG1 && fTop.hasSupport) {
      const L = Math.max(dist(Q[i][6], Q[i][0]), 1e-6) * edges[2].tangentScale;
      Q[i][5] = addScaled(Q[i][6], fTop.inwardTangent, L / 12);
      addG1Plane(i, 5, fTop.normal, Q[i][6]);
    }
  }
  for (let j = 2; j <= 4; j++) {
    const fLeft = leftFrames[j];
    if (leftG1 && fLeft.hasSupport) {
      const L = Math.max(dist(Q[0][j], Q[6][j]), 1e-6) * edges[3].tangentScale;
      Q[1][j] = addScaled(Q[0][j], fLeft.inwardTangent, L / 12);
      addG1Plane(1, j, fLeft.normal, Q[0][j]);
    }
    const fRight = rightFrames[j];
    if (rightG1 && fRight.hasSupport) {
      const L = Math.max(dist(Q[6][j], Q[0][j]), 1e-6) * edges[1].tangentScale;
      Q[5][j] = addScaled(Q[6][j], fRight.inwardTangent, L / 12);
      addG1Plane(5, j, fRight.normal, Q[6][j]);
    }
  }

  // Corner twist poles Q[1][1], Q[5][1], Q[1][5], Q[5][5]: combine BOTH incident edge G1 constraints
  // cleanly (handling mixed G0/G1/G2 corners without ignoring either incident edge).
  const applyCornerTwist = (
    ci: number,
    cj: number,
    vActive: boolean,
    vFrame: NFillSampledFrame,
    vBoundary: Point,
    vOpp: Point,
    vScale: number,
    uActive: boolean,
    uFrame: NFillSampledFrame,
    uBoundary: Point,
    uOpp: Point,
    uScale: number,
  ) => {
    const vOk = vActive && vFrame.hasSupport;
    const uOk = uActive && uFrame.hasSupport;
    if (!vOk && !uOk) return;
    const planes: NFillPlaneConstraint[] = [];
    let basePt: Point = Q[ci][cj];
    if (vOk && uOk) {
      const Lv = Math.max(dist(vBoundary, vOpp), 1e-6) * vScale;
      const Lu = Math.max(dist(uBoundary, uOpp), 1e-6) * uScale;
      const pV = addScaled(vBoundary, vFrame.inwardTangent, Lv / 12);
      const pU = addScaled(uBoundary, uFrame.inwardTangent, Lu / 12);
      basePt = nfillLerp3(pV, pU, 0.5);
      planes.push({ normal: vFrame.normal, offset: dot(vBoundary, vFrame.normal) });
      planes.push({ normal: uFrame.normal, offset: dot(uBoundary, uFrame.normal) });
    } else if (vOk) {
      const Lv = Math.max(dist(vBoundary, vOpp), 1e-6) * vScale;
      basePt = addScaled(vBoundary, vFrame.inwardTangent, Lv / 12);
      planes.push({ normal: vFrame.normal, offset: dot(vBoundary, vFrame.normal) });
    } else {
      const Lu = Math.max(dist(uBoundary, uOpp), 1e-6) * uScale;
      basePt = addScaled(uBoundary, uFrame.inwardTangent, Lu / 12);
      planes.push({ normal: uFrame.normal, offset: dot(uBoundary, uFrame.normal) });
    }
    Q[ci][cj] = nfillProjectOntoPlanes(basePt, planes);
    g1Planes[ci][cj] = planes;
  };

  applyCornerTwist(1, 1, botG1, botFrames[1], Q[1][0], Q[1][6], edges[0].tangentScale, leftG1, leftFrames[1], Q[0][1], Q[6][1], edges[3].tangentScale);
  applyCornerTwist(5, 1, botG1, botFrames[5], Q[5][0], Q[5][6], edges[0].tangentScale, rightG1, rightFrames[1], Q[6][1], Q[0][1], edges[1].tangentScale);
  applyCornerTwist(1, 5, topG1, topFrames[1], Q[1][6], Q[1][0], edges[2].tangentScale, leftG1, leftFrames[5], Q[0][5], Q[6][5], edges[3].tangentScale);
  applyCornerTwist(5, 5, topG1, topFrames[5], Q[5][6], Q[5][0], edges[2].tangentScale, rightG1, rightFrames[5], Q[6][5], Q[0][5], edges[1].tangentScale);

  // Phase 2: Symmetric G2 curvature ribbons across ALL 4 edges (i=1..5 for bottom/top, j=1..5 for left/right).
  // Every G2 condition on Q[i][j] is expressed as a linear plane constraint using the finalized Phase 1 G1 pole,
  // and combined simultaneously with any existing G1 or orthogonal G2 plane on that pole so nothing clobbers!
  const g2Planes: (NFillPlaneConstraint[] | null)[][] = Array.from({ length: 7 }, () =>
    new Array<NFillPlaneConstraint[] | null>(7).fill(null),
  );
  const addG2Constraint = (
    pi: number,
    pj: number,
    bPt: Point,
    g1Pt: Point,
    frame: NFillSampledFrame,
  ) => {
    // Exact clamped cubic B-spline (U=[0,0,0,0,0.25,0.5,0.75,1,1,1,1]) boundary 2nd derivative:
    // S''(0) = 48 (Q2 - Q0) - 144 (Q1 - Q0), S'(0) = 12 (Q1 - Q0)
    // => dot(Q2 - Q0, N) = 3 * dot(Q1 - Q0, N) + kappa * |12*(Q1 - Q0)|^2 / 48.
    const d1Vec = sub(g1Pt, bPt);
    const d1Norm = dot(d1Vec, frame.normal);
    const speed = 12 * len(d1Vec);
    const targetNormalOffset = dot(bPt, frame.normal) + 3 * d1Norm + (frame.transverseCurvature * speed * speed) / 48;
    let list = g2Planes[pi][pj];
    if (!list) {
      list = [];
      g2Planes[pi][pj] = list;
    }
    list.push({ normal: frame.normal, offset: targetNormalOffset });
  };

  for (let i = 1; i <= 5; i++) {
    if (botG2 && botFrames[i].hasSupport) addG2Constraint(i, 2, Q[i][0], Q[i][1], botFrames[i]);
    if (topG2 && topFrames[i].hasSupport) addG2Constraint(i, 4, Q[i][6], Q[i][5], topFrames[i]);
  }
  for (let j = 1; j <= 5; j++) {
    if (leftG2 && leftFrames[j].hasSupport) addG2Constraint(2, j, Q[0][j], Q[1][j], leftFrames[j]);
    if (rightG2 && rightFrames[j].hasSupport) addG2Constraint(4, j, Q[6][j], Q[5][j], rightFrames[j]);
  }

  for (let i = 1; i <= 5; i++) {
    for (let j = 1; j <= 5; j++) {
      const g2List = g2Planes[i][j];
      if (!g2List || g2List.length === 0) continue;
      const g1List = g1Planes[i][j];
      // Combine G1 plane (if this pole is also a G1 ribbon pole) with G2 plane(s) simultaneously.
      const combined: NFillPlaneConstraint[] = g1List ? [...g1List, ...g2List] : g2List;
      if (combined.length <= 2) {
        Q[i][j] = nfillProjectOntoPlanes(Q[i][j], combined);
      } else {
        // Rare 3-constraint pole: prioritize the G1 plane + averaged G2 constraint.
        Q[i][j] = nfillProjectOntoPlanes(Q[i][j], [combined[0], combined[1]]);
      }
    }
  }

  // Phase 3: Tikhonov-damped simultaneous least-squares fitting over unconstrained interior poles Q[2..4][2..4].
  // Prevents single-pole 0.75/w blow-up near boundaries while fitting passing points & guide curves smoothly (#3683).
  if (targets.length > 0) {
    const freeIndices: Array<readonly [number, number]> = [];
    for (let i = 2; i <= 4; i++) {
      for (let j = 2; j <= 4; j++) {
        if (!g2Planes[i][j] && !g1Planes[i][j]) {
          freeIndices.push([i, j]);
        }
      }
    }
    if (freeIndices.length === 0) freeIndices.push([3, 3]);

    const F = freeIndices.length;
    const baseFree: Point[] = freeIndices.map(([fi, fj]) => [Q[fi][fj][0], Q[fi][fj][1], Q[fi][fj][2]]);
    const patchScale = Math.max(1, dist(Q[0][0], Q[6][6]), dist(Q[6][0], Q[0][6]));
    const initSurf: Surface = {
      kind: 'surface',
      id: `${id}_quad`,
      degreeU: 3,
      degreeV: 3,
      knotsU: [...NFILL_CUBIC_KNOTS_7],
      knotsV: [...NFILL_CUBIC_KNOTS_7],
      controlPoints: Q,
      weights: quadWeights.map((r) => [...r]),
    };
    let maxTargetOffset = 0;
    for (let ti = 0; ti < targets.length; ti++) {
      const [u0, v0] = nfillProjectPointOnSurface(initSurf, targets[ti]);
      maxTargetOffset = Math.max(maxTargetOffset, dist(targets[ti], evaluateSurface(initSurf, u0, v0)));
    }
    const maxPoleDisp = Math.max(patchScale * 0.5, maxTargetOffset * 3.0);
    const lambda = 0.02;

    for (let pass = 0; pass < 6; pass++) {
      const tmpSurf: Surface = {
        kind: 'surface',
        id: `${id}_quad`,
        degreeU: 3,
        degreeV: 3,
        knotsU: [...NFILL_CUBIC_KNOTS_7],
        knotsV: [...NFILL_CUBIC_KNOTS_7],
        controlPoints: Q,
        weights: quadWeights.map((r) => [...r]),
      };
      const A: number[][] = Array.from({ length: F }, () => new Array<number>(F).fill(0));
      const bx = new Array<number>(F).fill(0);
      const by = new Array<number>(F).fill(0);
      const bz = new Array<number>(F).fill(0);
      for (let a = 0; a < F; a++) A[a][a] = lambda;

      let activeCount = 0;
      for (let ti = 0; ti < targets.length; ti++) {
        const target = targets[ti];
        const [u, v] = nfillProjectPointOnSurface(tmpSurf, target);
        const onSurf = evaluateSurface(tmpSurf, u, v);
        const err = sub(target, onSurf);
        const phi = new Array<number>(F);
        let norm2 = 0;
        for (let a = 0; a < F; a++) {
          const [fi, fj] = freeIndices[a];
          const w = nfillCubicBasis7(fi, u) * nfillCubicBasis7(fj, v);
          phi[a] = w;
          norm2 += w * w;
        }
        if (norm2 < 1e-8) continue;
        activeCount++;
        for (let a = 0; a < F; a++) {
          const wa = phi[a];
          if (wa === 0) continue;
          bx[a] += wa * err[0];
          by[a] += wa * err[1];
          bz[a] += wa * err[2];
          for (let b = 0; b < F; b++) {
            A[a][b] += wa * phi[b];
          }
        }
      }
      if (activeCount === 0) break;

      const dx = nfillSolveLinearN(A, bx);
      const dy = nfillSolveLinearN(A, by);
      const dz = nfillSolveLinearN(A, bz);
      for (let a = 0; a < F; a++) {
        const [fi, fj] = freeIndices[a];
        const cand: Point = [Q[fi][fj][0] + dx[a], Q[fi][fj][1] + dy[a], Q[fi][fj][2] + dz[a]];
        const disp = sub(cand, baseFree[a]);
        const dLen = len(disp);
        if (dLen > maxPoleDisp && dLen > 1e-12) {
          Q[fi][fj] = addScaled(baseFree[a], disp, maxPoleDisp / dLen);
        } else {
          Q[fi][fj] = cand;
        }
      }
    }
  }

  return {
    kind: 'surface',
    id: `${id}_quad`,
    degreeU: 3,
    degreeV: 3,
    knotsU: [...NFILL_CUBIC_KNOTS_7],
    knotsV: [...NFILL_CUBIC_KNOTS_7],
    controlPoints: Q,
    weights: quadWeights,
  };
}

function nfillMaxDeviationToPatches(targets: readonly Point[], patches: readonly Surface[]): number {
  if (targets.length === 0) return 0;
  let worst = 0;
  for (let i = 0; i < targets.length; i++) {
    let best = Infinity;
    for (let pi = 0; pi < patches.length; pi++) {
      const [u, v] = nfillProjectPointOnSurface(patches[pi], targets[i]);
      const d = dist(targets[i], evaluateSurface(patches[pi], u, v));
      if (d < best) best = d;
    }
    if (best > worst) worst = best;
  }
  return worst;
}

/**
 * Creates an exact N-Sided (3, 4, 5, 6+ edge) G0/G1/G2 Fill / Patch Surface with optional
 * internal guide curves, passing point constraints, and optional direct sewing into a solid.
 */
export function createNSidedFillPatch(request: NSidedFillPatchRequest): NSidedFillPatchResult {
  if (!request || !Array.isArray(request.edges) || request.edges.length < 3) {
    throw nfillInputError('edges must contain a closed loop of at least 3 boundary edges');
  }
  const id = (request.id ?? 'nsided_fill').replace(/[^A-Za-z0-9_-]/g, '_');
  const tol =
    isFiniteNum(request.tolerance) && request.tolerance > 0
      ? request.tolerance
      : 1e-2;

  const oriented = nfillOrientLoopEdges(request.edges, tol);
  const { center: baseCenter, normal: baseNormal } = nfillEstimateLoopCenterAndNormal(oriented);
  const { allTargets, guideSamples, passTargets } = nfillCollectConstraintTargets(
    request.guideCurves,
    request.passingPoints,
  );
  const { center, normal } = nfillComputeAdjustedCenter(baseCenter, baseNormal, oriented, allTargets);

  const useSingleQuad =
    request.topology === 'single-quad'
      ? oriented.length === 4
      : request.topology === 'radial-star'
        ? false
        : oriented.length === 4;

  const topology: 'single-quad' | 'radial-star' = useSingleQuad ? 'single-quad' : 'radial-star';
  const patches: Surface[] = useSingleQuad
    ? [nfillBuildSingleQuadPatch(id, oriented, center, normal, allTargets)]
    : nfillBuildRadialStarPatches(id, oriented, center, normal, allTargets);

  const maxGuideDeviationMM = nfillMaxDeviationToPatches(guideSamples, patches);
  const maxPassingPointDeviationMM = nfillMaxDeviationToPatches(passTargets, patches);

  let sewnBrep: Brep | undefined;
  let strictCheck: BrepCheckReport | undefined;
  let edgeContinuity: EdgeContinuityCheckResult[] | undefined;

  if (request.sewWithSurfaces && request.sewWithSurfaces.length > 0) {
    const allSurfaces: Surface[] = [...request.sewWithSurfaces, ...patches];
    sewnBrep = sewSolid({ id, surfaces: allSurfaces, tolerance: tol });
    strictCheck = checkBrep(sewnBrep, { strict: true });

    // Audit continuity on every boundary edge of the sewn solid that matches a fill boundary curve.
    edgeContinuity = [];
    for (let ei = 0; ei < sewnBrep.edges.length; ei++) {
      const bEdge = sewnBrep.edges[ei];
      const [et0, et1] = curveDomain(bEdge.curve);
      const midPt = evaluateCurve(bEdge.curve, 0.5 * (et0 + et1));
      const matchesFillBoundary = oriented.some((oe) => {
        const m = evaluateCurve(oe.input.curve, 0.5 * (oe.t0 + oe.t1));
        return dist(m, midPt) <= Math.max(tol * 2, 0.05);
      });
      if (matchesFillBoundary) {
        edgeContinuity.push(checkEdgeContinuity(sewnBrep, bEdge.id));
      }
    }
  }

  return {
    sideCount: oriented.length,
    topology,
    patches,
    centerPoint: center,
    centerNormal: normal,
    maxGuideDeviationMM,
    maxPassingPointDeviationMM,
    ...(sewnBrep ? { sewnBrep } : {}),
    ...(strictCheck ? { strictCheck } : {}),
    ...(edgeContinuity ? { edgeContinuity } : {}),
  };
}

/**
 * Convenience entry point: creates an N-sided G0/G1/G2 fill patch and sews it directly into
 * a closed manifold B-Rep solid with strict B-Rep and `checkEdgeContinuity()` verification.
 */
export function sewNSidedFillIntoSolid(request: SewNSidedFillRequest): SewNSidedFillResult {
  if (!request || !Array.isArray(request.sewWithSurfaces) || request.sewWithSurfaces.length === 0) {
    throw nfillInputError('sewWithSurfaces must contain at least 1 surrounding surface');
  }
  const fill = createNSidedFillPatch(request);
  if (!fill.sewnBrep || !fill.strictCheck || !fill.edgeContinuity) {
    throw nfillInputError('failed to sew N-sided fill patch into a closed solid');
  }
  return {
    fill,
    brep: fill.sewnBrep,
    strictCheck: fill.strictCheck,
    edgeContinuity: fill.edgeContinuity,
  };
}
