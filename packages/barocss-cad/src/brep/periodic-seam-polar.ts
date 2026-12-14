// Canonical Periodic Seam Splitting & Polar Singularity Normalization (#3502).
// Unifies periodic UV seam crossing detection, continuous UV unwrapping, split-pcurve
// canonicalization, and singularity-safe pole normal/curvature evaluation (L'Hôpital /
// second-fundamental-form limits) across analytic and NURBS B-Rep surfaces.
import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain, validateSurface } from '../core/math.js';
import { evaluateSurfaceD1 } from '../core/derivatives.js';
import { add, cross, dot, len, scale, sub } from '../core/vec3.js';
import { linearToleranceMM } from '../numeric-policy.js';
import {
  BrepError,
  checkBrep,
  isFacetFace,
  type Brep,
  type BrepCheckReport,
  type BrepCoedge,
  type BrepEdge,
  type BrepFace,
} from './brep-core.js';
import { analyticOfFace, type AnalyticSurfaceDescriptor } from './analytic-descriptor.js';
import type { Curve, Point, Surface, XY } from '../types.js';

export type PeriodicSeamAxis = 'u' | 'v';

export type PolarSingularityBoundary = 'u0' | 'u1' | 'v0' | 'v1';

export type SingularityEvalStrategy = 'regular' | 'analytic-pole' | 'lhopital-limit' | 'interior-ring-limit';

export interface PolarSingularityInfo {
  readonly boundary: PolarSingularityBoundary;
  readonly paramValue: number;
  readonly point: Point;
  readonly maxCollapseDeviationMM: number;
}

export interface SurfacePeriodicityInfo {
  readonly periodicU: boolean;
  readonly periodicV: boolean;
  readonly periodU: number;
  readonly periodV: number;
  readonly uRange: readonly [number, number];
  readonly vRange: readonly [number, number];
  readonly singularU0: boolean;
  readonly singularU1: boolean;
  readonly singularV0: boolean;
  readonly singularV1: boolean;
  readonly singularities: readonly PolarSingularityInfo[];
}

export interface SeamCrossingEvent {
  readonly segmentIndex: number;
  readonly axis: PeriodicSeamAxis;
  readonly direction: 1 | -1;
  readonly fraction: number;
  readonly exitUV: XY;
  readonly entryUV: XY;
}

export interface UnwrappedUVPathResult {
  readonly points: readonly XY[];
  readonly crossings: readonly SeamCrossingEvent[];
  readonly wrapCountU: number;
  readonly wrapCountV: number;
}

export interface SplitPeriodicPcurveResult {
  readonly branches: readonly (readonly XY[])[];
  readonly crossings: readonly SeamCrossingEvent[];
  readonly hadSeamJump: boolean;
}

export interface SingularitySafeEvalResult {
  readonly u: number;
  readonly v: number;
  readonly point: Point;
  readonly du: Point;
  readonly dv: Point;
  readonly normal: Point;
  readonly meanCurvature: number;
  readonly gaussianCurvature: number;
  readonly principalCurvatures: readonly [number, number];
  readonly isSingular: boolean;
  readonly strategy: SingularityEvalStrategy;
}

export interface PeriodicFaceReport {
  readonly faceId: string;
  readonly periodicU: boolean;
  readonly periodicV: boolean;
  readonly singularityCount: number;
  readonly seamCrossingCount: number;
  readonly normalizedPcurveCount: number;
  readonly poleNormalsFinite: boolean;
}

export interface NormalizePeriodicSeamsOptions {
  /** Geometric tolerance in mm for periodicity and pole collapse detection (default: 1e-3 mm). */
  readonly tolerance?: number;
  /** Verify resulting B-Rep with `checkBrep({ strict: true })` (default: true). */
  readonly strictCheck?: boolean;
}

export interface NormalizePeriodicSeamsResult {
  readonly brep: Brep;
  readonly periodicFaceCount: number;
  readonly singularFaceCount: number;
  readonly seamCrossingCount: number;
  readonly normalizedPcurveCount: number;
  readonly faces: readonly PeriodicFaceReport[];
  readonly strictCheck: BrepCheckReport;
}

function seamNormInputError(detail: string): BrepError {
  return new BrepError('INPUT', `[INVALID_INPUT] periodic seam normalization: ${detail}`);
}

function seamNormUnit3(v: Point): Point | null {
  const m = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(m) || m <= 1e-14) return null;
  return [v[0] / m, v[1] / m, v[2] / m];
}

function seamNormClamp(value: number, lo: number, hi: number): number {
  if (value < lo) return lo;
  if (value > hi) return hi;
  return value;
}

function seamNormSafeSurfaceD1(
  surface: Surface,
  u: number,
  v: number,
  u0: number,
  u1: number,
  v0: number,
  v1: number,
): { readonly point: Point; readonly du: Point; readonly dv: Point } {
  try {
    return evaluateSurfaceD1(surface, u, v);
  } catch {
    const point = evaluateSurface(surface, u, v);
    const hu = Math.max(1e-7, 1e-6 * (u1 - u0));
    const hv = Math.max(1e-7, 1e-6 * (v1 - v0));
    const uLo = seamNormClamp(u - hu, u0, u1);
    const uHi = seamNormClamp(u + hu, u0, u1);
    const vLo = seamNormClamp(v - hv, v0, v1);
    const vHi = seamNormClamp(v + hv, v0, v1);
    const du = scale(sub(evaluateSurface(surface, uHi, v), evaluateSurface(surface, uLo, v)), 1 / Math.max(1e-12, uHi - uLo));
    const dv = scale(sub(evaluateSurface(surface, u, vHi), evaluateSurface(surface, u, vLo)), 1 / Math.max(1e-12, vHi - vLo));
    return { point, du, dv };
  }
}

function seamNormCheckIsoCollapse(
  surface: Surface,
  boundary: PolarSingularityBoundary,
  u0: number,
  u1: number,
  v0: number,
  v1: number,
  tol: number,
): PolarSingularityInfo | null {
  const samples = 9;
  const pts: Point[] = [];
  for (let i = 0; i < samples; i++) {
    const t = i / (samples - 1);
    if (boundary === 'u0') pts.push(evaluateSurface(surface, u0, v0 + (v1 - v0) * t));
    else if (boundary === 'u1') pts.push(evaluateSurface(surface, u1, v0 + (v1 - v0) * t));
    else if (boundary === 'v0') pts.push(evaluateSurface(surface, u0 + (u1 - u0) * t, v0));
    else pts.push(evaluateSurface(surface, u0 + (u1 - u0) * t, v1));
  }
  const ref = pts[0];
  let maxDev = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = len(sub(pts[i], ref));
    if (d > maxDev) maxDev = d;
  }
  if (maxDev > tol) return null;
  const paramValue = boundary === 'u0' ? u0 : boundary === 'u1' ? u1 : boundary === 'v0' ? v0 : v1;
  return {
    boundary,
    paramValue,
    point: ref,
    maxCollapseDeviationMM: maxDev,
  };
}

function seamNormCheckPeriodicAxis(
  surface: Surface,
  axis: PeriodicSeamAxis,
  u0: number,
  u1: number,
  v0: number,
  v1: number,
  tol: number,
): boolean {
  const samples = 7;
  let maxGap = 0;
  let maxChord = 0;
  for (let i = 1; i <= samples; i++) {
    const frac = i / (samples + 1);
    if (axis === 'u') {
      const v = v0 + (v1 - v0) * frac;
      const pStart = evaluateSurface(surface, u0, v);
      const pEnd = evaluateSurface(surface, u1, v);
      const pMid = evaluateSurface(surface, 0.5 * (u0 + u1), v);
      const gap = len(sub(pEnd, pStart));
      const chord = len(sub(pMid, pStart));
      if (gap > maxGap) maxGap = gap;
      if (chord > maxChord) maxChord = chord;
    } else {
      const u = u0 + (u1 - u0) * frac;
      const pStart = evaluateSurface(surface, u, v0);
      const pEnd = evaluateSurface(surface, u, v1);
      const pMid = evaluateSurface(surface, u, 0.5 * (v0 + v1));
      const gap = len(sub(pEnd, pStart));
      const chord = len(sub(pMid, pStart));
      if (gap > maxGap) maxGap = gap;
      if (chord > maxChord) maxChord = chord;
    }
  }
  return maxGap <= tol && maxChord > tol * 2;
}

/**
 * Inspects any analytic or NURBS surface for U/V periodicity and polar/apex singularities.
 */
export function inspectSurfacePeriodicity(
  surface: Surface,
  analytic?: AnalyticSurfaceDescriptor,
  tolerance?: number,
): SurfacePeriodicityInfo {
  try {
    validateSurface(surface);
  } catch (cause) {
    throw seamNormInputError(`invalid surface: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
  const tol =
    typeof tolerance === 'number' && Number.isFinite(tolerance) && tolerance > 0
      ? tolerance
      : Math.max(1e-3, 10 * linearToleranceMM(100));

  const dom = surfaceDomain(surface);
  const u0 = dom.u[0];
  const u1 = dom.u[1];
  const v0 = dom.v[0];
  const v1 = dom.v[1];
  const periodU = u1 - u0;
  const periodV = v1 - v0;

  let periodicU = seamNormCheckPeriodicAxis(surface, 'u', u0, u1, v0, v1, tol);
  let periodicV = seamNormCheckPeriodicAxis(surface, 'v', u0, u1, v0, v1, tol);

  if (analytic && analytic.kind === 'plane') {
    periodicU = false;
    periodicV = false;
  }

  const singularities: PolarSingularityInfo[] = [];
  const sU0 = seamNormCheckIsoCollapse(surface, 'u0', u0, u1, v0, v1, tol);
  if (sU0) singularities.push(sU0);
  const sU1 = seamNormCheckIsoCollapse(surface, 'u1', u0, u1, v0, v1, tol);
  if (sU1) singularities.push(sU1);
  const sV0 = seamNormCheckIsoCollapse(surface, 'v0', u0, u1, v0, v1, tol);
  if (sV0) singularities.push(sV0);
  const sV1 = seamNormCheckIsoCollapse(surface, 'v1', u0, u1, v0, v1, tol);
  if (sV1) singularities.push(sV1);

  return {
    periodicU,
    periodicV,
    periodU,
    periodV,
    uRange: [u0, u1],
    vRange: [v0, v1],
    singularU0: Boolean(sU0),
    singularU1: Boolean(sU1),
    singularV0: Boolean(sV0),
    singularV1: Boolean(sV1),
    singularities,
  };
}

/**
 * Detects periodic seam jumps (|Δu| > periodU/2 or |Δv| > periodV/2) along a UV polyline,
 * computing exact crossing fractions and exit/entry boundary UV coordinates.
 */
export function detectSeamCrossings(
  uvPoints: readonly XY[],
  periodicity: SurfacePeriodicityInfo,
): readonly SeamCrossingEvent[] {
  if (!Array.isArray(uvPoints)) {
    throw seamNormInputError('uvPoints must be an array of [u, v] coordinates');
  }
  const events: SeamCrossingEvent[] = [];
  if (uvPoints.length < 2) return events;

  const [u0, u1] = periodicity.uRange;
  const [v0, v1] = periodicity.vRange;
  const halfU = 0.5 * periodicity.periodU;
  const halfV = 0.5 * periodicity.periodV;

  for (let i = 0; i < uvPoints.length - 1; i++) {
    const a = uvPoints[i];
    const b = uvPoints[i + 1];
    const rawDu = b[0] - a[0];
    const rawDv = b[1] - a[1];

    // Compute true unwrapped displacement first so dual U+V torus seam crossings evaluate
    // in-domain exitUV/entryUV coordinates sequentially in ascending fraction order (#3668).
    const dirU: 1 | -1 | 0 =
      periodicity.periodicU && halfU > 0 && Math.abs(rawDu) > halfU
        ? (rawDu < 0 ? 1 : -1)
        : 0;
    const dirV: 1 | -1 | 0 =
      periodicity.periodicV && halfV > 0 && Math.abs(rawDv) > halfV
        ? (rawDv < 0 ? 1 : -1)
        : 0;

    if (dirU === 0 && dirV === 0) continue;

    const unwrappedDu = rawDu + dirU * periodicity.periodU;
    const unwrappedDv = rawDv + dirV * periodicity.periodV;

    const pending: { readonly axis: 'u' | 'v'; readonly direction: 1 | -1; readonly fraction: number }[] = [];
    if (dirU !== 0) {
      const seamU = dirU === 1 ? u1 : u0;
      const fracU = Math.abs(unwrappedDu) > 1e-14 ? seamNormClamp((seamU - a[0]) / unwrappedDu, 0, 1) : 0.5;
      pending.push({ axis: 'u', direction: dirU, fraction: fracU });
    }
    if (dirV !== 0) {
      const seamV = dirV === 1 ? v1 : v0;
      const fracV = Math.abs(unwrappedDv) > 1e-14 ? seamNormClamp((seamV - a[1]) / unwrappedDv, 0, 1) : 0.5;
      pending.push({ axis: 'v', direction: dirV, fraction: fracV });
    }
    pending.sort((p, q) => p.fraction - q.fraction);

    let shiftU = 0;
    let shiftV = 0;
    for (let k = 0; k < pending.length; k++) {
      const item = pending[k];
      if (item.axis === 'u') {
        const seamTarget = item.direction === 1 ? u1 : u0;
        const seamEntry = item.direction === 1 ? u0 : u1;
        const rawVAtCross = a[1] + unwrappedDv * item.fraction + shiftV;
        const crossV =
          periodicity.periodicV && periodicity.periodV > 0
            ? seamNormClamp(rawVAtCross, v0, v1)
            : rawVAtCross;
        events.push({
          segmentIndex: i,
          axis: 'u',
          direction: item.direction,
          fraction: item.fraction,
          exitUV: [seamTarget, crossV],
          entryUV: [seamEntry, crossV],
        });
        shiftU -= item.direction * periodicity.periodU;
      } else {
        const seamTarget = item.direction === 1 ? v1 : v0;
        const seamEntry = item.direction === 1 ? v0 : v1;
        const rawUAtCross = a[0] + unwrappedDu * item.fraction + shiftU;
        const crossU =
          periodicity.periodicU && periodicity.periodU > 0
            ? seamNormClamp(rawUAtCross, u0, u1)
            : rawUAtCross;
        events.push({
          segmentIndex: i,
          axis: 'v',
          direction: item.direction,
          fraction: item.fraction,
          exitUV: [crossU, seamTarget],
          entryUV: [crossU, seamEntry],
        });
        shiftV -= item.direction * periodicity.periodV;
      }
    }
  }

  return events;
}

/**
 * Unwraps a periodic UV polyline into a continuous, jump-free UV sequence and tracks total
 * winding wrap counts across U and V seams.
 */
export function unwrapPeriodicUVPath(
  uvPoints: readonly XY[],
  periodicity: SurfacePeriodicityInfo,
): UnwrappedUVPathResult {
  if (!Array.isArray(uvPoints)) {
    throw seamNormInputError('uvPoints must be an array of [u, v] coordinates');
  }
  if (uvPoints.length === 0) {
    return { points: [], crossings: [], wrapCountU: 0, wrapCountV: 0 };
  }
  const crossings = detectSeamCrossings(uvPoints, periodicity);
  const out: XY[] = [[uvPoints[0][0], uvPoints[0][1]]];
  let shiftU = 0;
  let shiftV = 0;
  let wrapCountU = 0;
  let wrapCountV = 0;
  const halfU = 0.5 * periodicity.periodU;
  const halfV = 0.5 * periodicity.periodV;

  for (let i = 1; i < uvPoints.length; i++) {
    const prev = uvPoints[i - 1];
    const curr = uvPoints[i];
    if (periodicity.periodicU && halfU > 0) {
      const du = curr[0] - prev[0];
      if (Math.abs(du) > halfU) {
        const steps = -Math.round(du / periodicity.periodU);
        shiftU += steps * periodicity.periodU;
        wrapCountU += steps;
      }
    }
    if (periodicity.periodicV && halfV > 0) {
      const dv = curr[1] - prev[1];
      if (Math.abs(dv) > halfV) {
        const steps = -Math.round(dv / periodicity.periodV);
        shiftV += steps * periodicity.periodV;
        wrapCountV += steps;
      }
    }
    out.push([curr[0] + shiftU, curr[1] + shiftV]);
  }

  return {
    points: out,
    crossings,
    wrapCountU,
    wrapCountV,
  };
}

/**
 * Splits a periodic UV polyline at every seam crossing into canonical, non-jumping branches
 * lying strictly inside the fundamental domain `[u0, u1] x [v0, v1]`.
 */
export function splitAndNormalizePeriodicPcurve(
  uvPoints: readonly XY[],
  periodicity: SurfacePeriodicityInfo,
): SplitPeriodicPcurveResult {
  if (!Array.isArray(uvPoints)) {
    throw seamNormInputError('uvPoints must be an array of [u, v] coordinates');
  }
  if (uvPoints.length === 0) {
    return { branches: [], crossings: [], hadSeamJump: false };
  }
  const [u0, u1] = periodicity.uRange;
  const [v0, v1] = periodicity.vRange;
  const crossings = detectSeamCrossings(uvPoints, periodicity);

  if (crossings.length === 0) {
    const canonical: XY[] = uvPoints.map((p) => [
      periodicity.periodicU ? seamNormClamp(p[0], u0, u1) : p[0],
      periodicity.periodicV ? seamNormClamp(p[1], v0, v1) : p[1],
    ]);
    return { branches: [canonical], crossings: [], hadSeamJump: false };
  }

  const bySegment = new Map<number, SeamCrossingEvent[]>();
  for (let i = 0; i < crossings.length; i++) {
    const ev = crossings[i];
    const list = bySegment.get(ev.segmentIndex);
    if (list) list.push(ev);
    else bySegment.set(ev.segmentIndex, [ev]);
  }

  const branches: XY[][] = [];
  let current: XY[] = [
    [
      periodicity.periodicU ? seamNormClamp(uvPoints[0][0], u0, u1) : uvPoints[0][0],
      periodicity.periodicV ? seamNormClamp(uvPoints[0][1], v0, v1) : uvPoints[0][1],
    ],
  ];

  for (let i = 0; i < uvPoints.length - 1; i++) {
    const segEvents = bySegment.get(i);
    if (segEvents && segEvents.length > 0) {
      segEvents.sort((a, b) => a.fraction - b.fraction);
      for (let ei = 0; ei < segEvents.length; ei++) {
        const ev = segEvents[ei];
        current.push([ev.exitUV[0], ev.exitUV[1]]);
        branches.push(current);
        current = [[ev.entryUV[0], ev.entryUV[1]]];
      }
    }
    const nextPt = uvPoints[i + 1];
    current.push([
      periodicity.periodicU ? seamNormClamp(nextPt[0], u0, u1) : nextPt[0],
      periodicity.periodicV ? seamNormClamp(nextPt[1], v0, v1) : nextPt[1],
    ]);
  }

  if (current.length > 0) branches.push(current);

  return {
    branches,
    crossings,
    hadSeamJump: true,
  };
}

function seamNormComputeSecondFormCurvatures(
  surface: Surface,
  u: number,
  v: number,
  u0: number,
  u1: number,
  v0: number,
  v1: number,
  du: Point,
  dv: Point,
  normal: Point,
): { readonly mean: number; readonly gaussian: number; readonly k1: number; readonly k2: number } {
  const hu = Math.max(1e-6, 1e-4 * (u1 - u0));
  const hv = Math.max(1e-6, 1e-4 * (v1 - v0));
  const uLo = seamNormClamp(u - hu, u0, u1);
  const uHi = seamNormClamp(u + hu, u0, u1);
  const vLo = seamNormClamp(v - hv, v0, v1);
  const vHi = seamNormClamp(v + hv, v0, v1);

  const d1uLo = seamNormSafeSurfaceD1(surface, uLo, v, u0, u1, v0, v1);
  const d1uHi = seamNormSafeSurfaceD1(surface, uHi, v, u0, u1, v0, v1);
  const d1vLo = seamNormSafeSurfaceD1(surface, u, vLo, u0, u1, v0, v1);
  const d1vHi = seamNormSafeSurfaceD1(surface, u, vHi, u0, u1, v0, v1);

  const duSpan = Math.max(1e-12, uHi - uLo);
  const dvSpan = Math.max(1e-12, vHi - vLo);

  const suu = scale(sub(d1uHi.du, d1uLo.du), 1 / duSpan);
  const svv = scale(sub(d1vHi.dv, d1vLo.dv), 1 / dvSpan);
  const suv = scale(sub(d1vHi.du, d1vLo.du), 1 / dvSpan);

  const E = dot(du, du);
  const F = dot(du, dv);
  const G = dot(dv, dv);
  const denom = E * G - F * F;
  if (!Number.isFinite(denom) || denom <= 1e-18) {
    return { mean: 0, gaussian: 0, k1: 0, k2: 0 };
  }

  const L = dot(suu, normal);
  const M = dot(suv, normal);
  const N = dot(svv, normal);

  const K = (L * N - M * M) / denom;
  const H = (E * N - 2 * F * M + G * L) / (2 * denom);
  const disc = Math.max(0, H * H - K);
  const root = Math.sqrt(disc);
  const k1 = Number.isFinite(H + root) ? H + root : 0;
  const k2 = Number.isFinite(H - root) ? H - root : 0;
  return {
    mean: Number.isFinite(H) ? H : 0,
    gaussian: Number.isFinite(K) ? K : 0,
    k1,
    k2,
  };
}

function seamNormAnalyticPoleEval(
  point: Point,
  analytic: AnalyticSurfaceDescriptor,
): { readonly normal: Point; readonly mean: number; readonly gaussian: number; readonly k1: number; readonly k2: number } | null {
  // Align curvature sign with seamNormComputeSecondFormCurvatures (L = S_uu . n, so outward convex
  // surfaces have negative principal/mean curvature k = -outward / R, #3668).
  if (analytic.kind === 'sphere') {
    const radial = sub(point, analytic.center);
    const unitRad = seamNormUnit3(radial);
    if (!unitRad) return null;
    const normal = scale(unitRad, analytic.outward);
    const k = analytic.radius > 1e-12 ? -analytic.outward / analytic.radius : 0;
    return { normal, mean: k, gaussian: k * k, k1: k, k2: k };
  }
  if (analytic.kind === 'cone') {
    const axisUnit = seamNormUnit3(analytic.axis);
    if (!axisUnit) return null;
    const rel = sub(point, analytic.origin);
    const along = dot(rel, axisUnit);
    const radial = sub(rel, scale(axisUnit, along));
    const radUnit = seamNormUnit3(radial);
    if (radUnit) {
      const ca = Math.cos(analytic.halfAngle);
      const sa = Math.sin(analytic.halfAngle);
      const rawN = add(scale(radUnit, ca), scale(axisUnit, -sa));
      const nUnit = seamNormUnit3(rawN);
      if (nUnit) {
        const normal = scale(nUnit, analytic.outward);
        const rLocal = len(radial);
        const kCirc = rLocal > 1e-9 ? (-analytic.outward * ca) / rLocal : 0;
        return {
          normal,
          mean: 0.5 * kCirc,
          gaussian: 0,
          k1: Math.max(kCirc, 0),
          k2: Math.min(kCirc, 0),
        };
      }
    }
    // Exact cone apex: well-conditioned outward axial limit normal.
    const normal = scale(axisUnit, -analytic.outward);
    return { normal, mean: 0, gaussian: 0, k1: 0, k2: 0 };
  }
  if (analytic.kind === 'plane') {
    const nUnit = seamNormUnit3(analytic.normal);
    if (!nUnit) return null;
    return { normal: nUnit, mean: 0, gaussian: 0, k1: 0, k2: 0 };
  }
  if (analytic.kind === 'cylinder') {
    const axisUnit = seamNormUnit3(analytic.axis);
    if (!axisUnit) return null;
    const rel = sub(point, analytic.origin);
    const radial = sub(rel, scale(axisUnit, dot(rel, axisUnit)));
    const radUnit = seamNormUnit3(radial);
    if (!radUnit) return null;
    const normal = scale(radUnit, analytic.outward);
    const kCirc = analytic.radius > 1e-12 ? -analytic.outward / analytic.radius : 0;
    return {
      normal,
      mean: 0.5 * kCirc,
      gaussian: 0,
      k1: Math.max(kCirc, 0),
      k2: Math.min(kCirc, 0),
    };
  }
  if (analytic.kind === 'torus') {
    const axisUnit = seamNormUnit3(analytic.axis);
    if (!axisUnit) return null;
    const rel = sub(point, analytic.center);
    const radial = sub(rel, scale(axisUnit, dot(rel, axisUnit)));
    const radUnit = seamNormUnit3(radial);
    if (!radUnit) return null;
    const tubeCenter = add(analytic.center, scale(radUnit, analytic.majorRadius));
    const tubeVec = sub(point, tubeCenter);
    const tubeUnit = seamNormUnit3(tubeVec);
    if (!tubeUnit) return null;
    const normal = scale(tubeUnit, analytic.outward);
    const kMinor = analytic.minorRadius > 1e-12 ? -analytic.outward / analytic.minorRadius : 0;
    const rho = len(radial);
    const cosPhi = dot(tubeUnit, radUnit);
    const kMajor = rho > 1e-9 ? (-analytic.outward * cosPhi) / rho : 0;
    return {
      normal,
      mean: 0.5 * (kMinor + kMajor),
      gaussian: kMinor * kMajor,
      k1: Math.max(kMinor, kMajor),
      k2: Math.min(kMinor, kMajor),
    };
  }
  return null;
}

function seamNormInteriorRingNormal(
  surface: Surface,
  u: number,
  v: number,
  u0: number,
  u1: number,
  v0: number,
  v1: number,
  duLen: number,
  dvLen: number,
): Point | null {
  const duSpan = u1 - u0;
  const dvSpan = v1 - v0;
  const epsU = Math.max(1e-5, 1e-3 * duSpan);
  const epsV = Math.max(1e-5, 1e-3 * dvSpan);
  const targetV = Math.abs(v - v0) < epsV ? v0 + epsV : Math.abs(v - v1) < epsV ? v1 - epsV : v;
  const targetU = Math.abs(u - u0) < epsU ? u0 + epsU : Math.abs(u - u1) < epsU ? u1 - epsU : u;

  // Pick strictly one iso-ring around the collapsed axis (never diagonal across corners (u0,v0), #3668):
  // when duLen <= dvLen, ∂S/∂u collapses along a V-boundary pole so sweep u at fixed v = targetV;
  // otherwise ∂S/∂v collapses along a U-boundary pole so sweep v at fixed u = targetU.
  const sweepU = duLen <= dvLen;

  let sx = 0;
  let sy = 0;
  let sz = 0;
  let count = 0;

  for (let i = 0; i < 8; i++) {
    const frac = (i + 0.5) / 8;
    const su = sweepU ? u0 + duSpan * frac : targetU;
    const sv = sweepU ? targetV : v0 + dvSpan * frac;
    const d1 = seamNormSafeSurfaceD1(surface, su, sv, u0, u1, v0, v1);
    const n = seamNormUnit3(cross(d1.du, d1.dv));
    if (n) {
      sx += n[0];
      sy += n[1];
      sz += n[2];
      count++;
    }
  }
  if (count === 0) return null;
  return seamNormUnit3([sx / count, sy / count, sz / count]);
}

/**
 * Evaluates surface position, derivatives, unit normal, and curvatures at any `(u, v)`,
 * including polar singularities (sphere poles, cone apices, dome centers) where `∂S/∂u × ∂S/∂v = 0`,
 * guaranteeing finite, well-conditioned results with zero `NaN` values.
 */
export function evaluateSurfaceSingularitySafe(
  surface: Surface,
  u: number,
  v: number,
  options: { readonly analytic?: AnalyticSurfaceDescriptor; readonly sense?: 'forward' | 'reversed' } = {},
): SingularitySafeEvalResult {
  try {
    validateSurface(surface);
  } catch (cause) {
    throw seamNormInputError(`invalid surface: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
  if (!Number.isFinite(u) || !Number.isFinite(v)) {
    throw seamNormInputError('parameters u and v must be finite numbers');
  }

  const dom = surfaceDomain(surface);
  const u0 = dom.u[0];
  const u1 = dom.u[1];
  const v0 = dom.v[0];
  const v1 = dom.v[1];
  const uc = seamNormClamp(u, u0, u1);
  const vc = seamNormClamp(v, v0, v1);
  const senseSign = options.sense === 'reversed' ? -1 : 1;

  const d1 = seamNormSafeSurfaceD1(surface, uc, vc, u0, u1, v0, v1);
  const rawCross = cross(d1.du, d1.dv);
  const crossLen = len(rawCross);
  const duLen = len(d1.du);
  const dvLen = len(d1.dv);
  const derivScale = Math.max(1e-12, duLen * dvLen);

  if (duLen > 1e-6 && dvLen > 1e-6 && crossLen > 1e-6 && crossLen > 1e-6 * derivScale) {
    const unitN = scale(rawCross, senseSign / crossLen);
    const curv = seamNormComputeSecondFormCurvatures(surface, uc, vc, u0, u1, v0, v1, d1.du, d1.dv, unitN);
    return {
      u: uc,
      v: vc,
      point: d1.point,
      du: d1.du,
      dv: d1.dv,
      normal: unitN,
      meanCurvature: curv.mean,
      gaussianCurvature: curv.gaussian,
      principalCurvatures: [curv.k1, curv.k2],
      isSingular: false,
      strategy: 'regular',
    };
  }

  // Singular point (‖∂S/∂u × ∂S/∂v‖ ≈ 0): try exact analytic pole limit first.
  if (options.analytic) {
    const analyticPole = seamNormAnalyticPoleEval(d1.point, options.analytic);
    if (analyticPole) {
      return {
        u: uc,
        v: vc,
        point: d1.point,
        du: d1.du,
        dv: d1.dv,
        normal: analyticPole.normal,
        meanCurvature: analyticPole.mean,
        gaussianCurvature: analyticPole.gaussian,
        principalCurvatures: [analyticPole.k1, analyticPole.k2],
        isSingular: true,
        strategy: 'analytic-pole',
      };
    }
  }

  // General NURBS pole: L'Hôpital limit using mixed derivative ∂²S/(∂u∂v) × non-zero tangent.
  const duSpan = u1 - u0;
  const dvSpan = v1 - v0;
  const epsU = Math.max(1e-6, 1e-4 * duSpan);
  const epsV = Math.max(1e-6, 1e-4 * dvSpan);
  const uNext = uc + epsU <= u1 ? uc + epsU : uc - epsU;
  const vNext = vc + epsV <= v1 ? vc + epsV : vc - epsV;
  const stepU = uNext - uc;
  const stepV = vNext - vc;

  const refRingNormal = seamNormInteriorRingNormal(surface, uc, vc, u0, u1, v0, v1, duLen, dvLen);
  const orientedRef = refRingNormal ? scale(refRingNormal, senseSign) : null;

  let limitNormal: Point | null = null;
  let strategy: SingularityEvalStrategy = 'lhopital-limit';

  // Use the same 1e-6 singularity entry threshold for L'Hôpital differentiation (zero 1e-9..1e-6 dead-zone, #3668).
  const SINGULAR_DERIV_TOL = 1e-6;
  if (duLen <= SINGULAR_DERIV_TOL && dvLen > SINGULAR_DERIV_TOL && Math.abs(stepV) > 1e-12) {
    const d1StepV = seamNormSafeSurfaceD1(surface, uc, vNext, u0, u1, v0, v1);
    const suv = scale(sub(d1StepV.du, d1.du), 1 / stepV);
    limitNormal = seamNormUnit3(cross(suv, d1.dv));
  } else if (dvLen <= SINGULAR_DERIV_TOL && duLen > SINGULAR_DERIV_TOL && Math.abs(stepU) > 1e-12) {
    const d1StepU = seamNormSafeSurfaceD1(surface, uNext, vc, u0, u1, v0, v1);
    const svu = scale(sub(d1StepU.dv, d1.dv), 1 / stepU);
    limitNormal = seamNormUnit3(cross(d1.du, svu));
  }

  if (limitNormal && orientedRef && dot(limitNormal, orientedRef) < 0) {
    limitNormal = scale(limitNormal, -1);
  }

  if (!limitNormal && orientedRef) {
    limitNormal = orientedRef;
    strategy = 'interior-ring-limit';
  }

  if (!limitNormal) {
    limitNormal = [0, 0, senseSign];
    strategy = 'interior-ring-limit';
  }

  // Evaluate finite limit curvature from a slightly interior ring point to avoid 0/0 in E*G - F^2.
  const innerU = Math.abs(uc - u0) < epsU ? u0 + 5 * epsU : Math.abs(uc - u1) < epsU ? u1 - 5 * epsU : uc;
  const innerV = Math.abs(vc - v0) < epsV ? v0 + 5 * epsV : Math.abs(vc - v1) < epsV ? v1 - 5 * epsV : vc;
  const d1Inner = seamNormSafeSurfaceD1(surface, innerU, innerV, u0, u1, v0, v1);
  const curv = seamNormComputeSecondFormCurvatures(
    surface,
    innerU,
    innerV,
    u0,
    u1,
    v0,
    v1,
    d1Inner.du,
    d1Inner.dv,
    limitNormal,
  );

  return {
    u: uc,
    v: vc,
    point: d1.point,
    du: d1.du,
    dv: d1.dv,
    normal: limitNormal,
    meanCurvature: curv.mean,
    gaussianCurvature: curv.gaussian,
    principalCurvatures: [curv.k1, curv.k2],
    isSingular: true,
    strategy,
  };
}

/**
 * Convenience wrapper for singularity-safe evaluation directly on a `BrepFace`
 * (automatically resolving its analytic descriptor and face orientation sense).
 */
export function evaluateFaceSingularitySafe(
  face: BrepFace,
  u: number,
  v: number,
): SingularitySafeEvalResult {
  if (!face || isFacetFace(face)) {
    throw seamNormInputError('evaluateFaceSingularitySafe requires a smooth analytic or NURBS BrepFace');
  }
  const surf = face.surface as Surface;
  const analytic = analyticOfFace(face) ?? undefined;
  return evaluateSurfaceSingularitySafe(surf, u, v, {
    analytic,
    sense: face.sense,
  });
}

function seamNormPcurveMatchesEdgeInDomain(
  surface: Surface,
  pcurve: Curve,
  edge: BrepEdge | undefined,
  periodicity: SurfacePeriodicityInfo,
): boolean {
  if (!edge) return false;
  const [u0, u1] = periodicity.uRange;
  const [v0, v1] = periodicity.vRange;
  const domEps = 1e-9;
  for (let i = 0; i < pcurve.controlPoints.length; i++) {
    const pt = pcurve.controlPoints[i];
    if (pt[0] < u0 - domEps || pt[0] > u1 + domEps || pt[1] < v0 - domEps || pt[1] > v1 + domEps) {
      return false;
    }
  }
  const [pt0, pt1] = curveDomain(pcurve);
  const [et0, et1] = curveDomain(edge.curve);
  if (Math.abs(pt0 - et0) > 1e-9 || Math.abs(pt1 - et1) > 1e-9) return false;
  const tol = Math.max(edge.tolerance, 1e-4);
  for (let k = 0; k <= 4; k++) {
    const t = pt0 + ((pt1 - pt0) * k) / 4;
    const uv = evaluateCurve(pcurve, t);
    if (uv[0] < u0 - domEps || uv[0] > u1 + domEps || uv[1] < v0 - domEps || uv[1] > v1 + domEps) {
      return false;
    }
    const sp = evaluateSurface(surface, seamNormClamp(uv[0], u0, u1), seamNormClamp(uv[1], v0, v1));
    const ep = evaluateCurve(edge.curve, t);
    if (len(sub(sp, ep)) > tol) return false;
  }
  return true;
}

function seamNormNormalizePcurveCurve(
  pcurve: Curve,
  periodicity: SurfacePeriodicityInfo,
  surface?: Surface,
  edge?: BrepEdge,
): { readonly curve: Curve; readonly crossingCount: number; readonly changed: boolean } {
  // Preserve valid full-period / >180-deg in-domain pcurves (such as a 360-deg circle [0,0]->[1,0]
  // on a periodic cylinder) whose 3D image already matches their edge curve within tolerance (#3668).
  if (surface && edge && seamNormPcurveMatchesEdgeInDomain(surface, pcurve, edge, periodicity)) {
    return { curve: pcurve, crossingCount: 0, changed: false };
  }
  const uvPts: XY[] = pcurve.controlPoints.map((p) => [p[0], p[1]]);
  const unwrapped = unwrapPeriodicUVPath(uvPts, periodicity);
  if (unwrapped.crossings.length === 0) {
    return { curve: pcurve, crossingCount: 0, changed: false };
  }

  // Only accept an integer-period shift when ALL unwrapped control points stay strictly inside
  // the clamped NURBS surface domain [u0, u1] x [v0, v1]; otherwise split at the seam boundary
  // so no control point ever escapes the surface domain (#3668).
  const [u0, u1] = periodicity.uRange;
  const [v0, v1] = periodicity.vRange;
  const domEps = 1e-9;

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < unwrapped.points.length; i++) {
    const [pu, pv] = unwrapped.points[i];
    if (pu < minU) minU = pu;
    if (pu > maxU) maxU = pu;
    if (pv < minV) minV = pv;
    if (pv > maxV) maxV = pv;
  }

  let offsetU = 0;
  let fitsU = true;
  if (periodicity.periodicU && periodicity.periodU > 0) {
    const kU = Math.ceil((u0 - domEps - minU) / periodicity.periodU);
    if (maxU + kU * periodicity.periodU <= u1 + domEps) {
      offsetU = kU * periodicity.periodU;
    } else {
      fitsU = false;
    }
  }

  let offsetV = 0;
  let fitsV = true;
  if (periodicity.periodicV && periodicity.periodV > 0) {
    const kV = Math.ceil((v0 - domEps - minV) / periodicity.periodV);
    if (maxV + kV * periodicity.periodV <= v1 + domEps) {
      offsetV = kV * periodicity.periodV;
    } else {
      fitsV = false;
    }
  }

  if (fitsU && fitsV) {
    const normalizedPts: Point[] = unwrapped.points.map((pt) => [
      periodicity.periodicU ? seamNormClamp(pt[0] + offsetU, u0, u1) : pt[0] + offsetU,
      periodicity.periodicV ? seamNormClamp(pt[1] + offsetV, v0, v1) : pt[1] + offsetV,
      0,
    ]);
    return {
      curve: {
        ...pcurve,
        controlPoints: normalizedPts,
      },
      crossingCount: unwrapped.crossings.length,
      changed: true,
    };
  }

  // Genuine seam-crossing span: split into strictly in-domain canonical branches and emit the
  // longest in-domain branch over the pcurve's original [t0, t1] domain so no pole escapes [u0, u1] x [v0, v1].
  const split = splitAndNormalizePeriodicPcurve(uvPts, periodicity);
  let bestBranch: readonly XY[] = split.branches[0] ?? uvPts;
  let bestLen = -1;
  for (let bi = 0; bi < split.branches.length; bi++) {
    const br = split.branches[bi];
    if (br.length < 2) continue;
    let brLen = 0;
    for (let k = 0; k < br.length - 1; k++) {
      brLen += Math.hypot(br[k + 1][0] - br[k][0], br[k + 1][1] - br[k][1]);
    }
    if (brLen > bestLen) {
      bestLen = brLen;
      bestBranch = br;
    }
  }
  const t0 = pcurve.knots[pcurve.degree];
  const t1 = pcurve.knots[pcurve.controlPoints.length];
  const nPts = bestBranch.length;
  const knots: number[] = [t0, t0];
  for (let i = 1; i < nPts - 1; i++) {
    knots.push(t0 + ((t1 - t0) * i) / (nPts - 1));
  }
  knots.push(t1, t1);
  const clampedPts: Point[] = bestBranch.map((pt) => [
    periodicity.periodicU ? seamNormClamp(pt[0], u0, u1) : pt[0],
    periodicity.periodicV ? seamNormClamp(pt[1], v0, v1) : pt[1],
    0,
  ]);
  const updated: Curve = {
    ...pcurve,
    degree: 1,
    knots,
    controlPoints: clampedPts,
    weights: new Array<number>(nPts).fill(1),
  };
  return {
    curve: updated,
    crossingCount: unwrapped.crossings.length,
    changed: true,
  };
}

/**
 * Audits and normalizes periodic seams and polar singularities across all faces of a B-Rep:
 * - Detects periodic U/V faces and polar singularities.
 * - Unwraps and canonicalizes any seam-jumping coedge pcurves without breaking topology.
 * - Verifies finite, unit-length singularity-safe normals at all detected poles.
 * - Runs `checkBrep({ strict: true })` to certify manifold validity.
 */
export function normalizeBrepPeriodicSeams(
  brep: Brep,
  options: NormalizePeriodicSeamsOptions = {},
): NormalizePeriodicSeamsResult {
  if (!brep || brep.format !== 'barocss-brep' || !Array.isArray(brep.faces)) {
    throw seamNormInputError('brep must be a valid barocss-brep');
  }

  const loopById = new Map<string, (typeof brep.loops)[number]>();
  for (let i = 0; i < brep.loops.length; i++) loopById.set(brep.loops[i].id, brep.loops[i]);
  const coedgeIndexById = new Map<string, number>();
  for (let i = 0; i < brep.coedges.length; i++) coedgeIndexById.set(brep.coedges[i].id, i);
  const edgeById = new Map<string, BrepEdge>();
  for (let i = 0; i < brep.edges.length; i++) edgeById.set(brep.edges[i].id, brep.edges[i]);

  const updatedCoedges: BrepCoedge[] = [...brep.coedges];
  const faceReports: PeriodicFaceReport[] = [];

  let periodicFaceCount = 0;
  let singularFaceCount = 0;
  let totalSeamCrossings = 0;
  let totalNormalizedPcurves = 0;

  for (let fi = 0; fi < brep.faces.length; fi++) {
    const face = brep.faces[fi];
    if (isFacetFace(face)) continue;
    const surf = face.surface as Surface;
    const analytic = analyticOfFace(face) ?? undefined;
    const info = inspectSurfacePeriodicity(surf, analytic, options.tolerance);

    if (info.periodicU || info.periodicV) periodicFaceCount++;
    if (info.singularities.length > 0) singularFaceCount++;

    let faceCrossings = 0;
    let faceNormalized = 0;

    if (info.periodicU || info.periodicV) {
      for (let li = 0; li < face.loops.length; li++) {
        const loop = loopById.get(face.loops[li]);
        if (!loop) continue;
        for (let ci = 0; ci < loop.coedges.length; ci++) {
          const idx = coedgeIndexById.get(loop.coedges[ci]);
          if (idx === undefined) continue;
          const co = updatedCoedges[idx];
          if (!co.pcurve) continue;
          const norm = seamNormNormalizePcurveCurve(co.pcurve, info, surf, edgeById.get(co.edge));
          faceCrossings += norm.crossingCount;
          if (norm.changed) {
            updatedCoedges[idx] = { ...co, pcurve: norm.curve };
            faceNormalized++;
          }
        }
      }
    }

    let poleNormalsFinite = true;
    for (let si = 0; si < info.singularities.length; si++) {
      const sing = info.singularities[si];
      const uEval =
        sing.boundary === 'u0'
          ? info.uRange[0]
          : sing.boundary === 'u1'
            ? info.uRange[1]
            : 0.5 * (info.uRange[0] + info.uRange[1]);
      const vEval =
        sing.boundary === 'v0'
          ? info.vRange[0]
          : sing.boundary === 'v1'
            ? info.vRange[1]
            : 0.5 * (info.vRange[0] + info.vRange[1]);
      const ev = evaluateFaceSingularitySafe(face, uEval, vEval);
      const nLen = len(ev.normal);
      if (
        !Number.isFinite(ev.normal[0]) ||
        !Number.isFinite(ev.normal[1]) ||
        !Number.isFinite(ev.normal[2]) ||
        Math.abs(nLen - 1) > 1e-4 ||
        !Number.isFinite(ev.meanCurvature) ||
        !Number.isFinite(ev.gaussianCurvature)
      ) {
        poleNormalsFinite = false;
      }
    }

    totalSeamCrossings += faceCrossings;
    totalNormalizedPcurves += faceNormalized;

    faceReports.push({
      faceId: face.id,
      periodicU: info.periodicU,
      periodicV: info.periodicV,
      singularityCount: info.singularities.length,
      seamCrossingCount: faceCrossings,
      normalizedPcurveCount: faceNormalized,
      poleNormalsFinite,
    });
  }

  const outBrep: Brep =
    totalNormalizedPcurves > 0 ? { ...brep, coedges: updatedCoedges } : brep;

  const strictCheck = checkBrep(outBrep, { strict: options.strictCheck ?? true });

  return {
    brep: outBrep,
    periodicFaceCount,
    singularFaceCount,
    seamCrossingCount: totalSeamCrossings,
    normalizedPcurveCount: totalNormalizedPcurves,
    faces: faceReports,
    strictCheck,
  };
}
