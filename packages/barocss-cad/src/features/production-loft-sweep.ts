/**
 * Production Loft & Sweep Controls (#3492):
 *  1. Start/End Continuity & Weighting: `normal-to-profile`, `direction-vector`,
 *     `tangent-to-face` (G1), and `curvature-to-face` (G2) with adjustable magnitude weights.
 *  2. Point-to-Profile (singular apex domes / nose cones), Multi-Guide Rails, and
 *     Centerline-Normal RMF stationing (`productionLoftSolid`, `productionSweepSolid`).
 *  3. Automatic Twist Minimization, Mixed-Edge-Count Vertex Sync Connectors (`syncPins`),
 *     and Self-Intersection Diagnostics (`computeTwistFreeSync`).
 */
import {
  BrepError,
  checkBrep,
  lineCurve,
  loopVectorArea,
  type Brep,
  type BrepCheckReport,
  type BrepFace,
} from '../brep/brep-core.js';
import { faceGeometry } from '../brep/analytic-boolean.js';
import { attachOperationLineage } from '../brep/brep-lineage.js';
import {
  assertNoCrossingGuideRails,
  assertNoSelfIntersectingRailPoints,
} from '../brep/rail-validation-internal.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import { evaluateCurveD1, evaluateSurfaceD1 } from '../core/derivatives.js';
import { curveDomain, evaluateCurve, surfaceDomain, validateCurve } from '../core/math.js';
import { evaluateSurfaceD2 } from '../core/second-derivatives.js';
import { add, cross, dist, dot, len, scale, sub, unit } from '../core/vec3.js';
import { brepFromTriangles } from '../mesh/mesh-brep.js';
import { triangulatePolygonWithHoles } from '../brep/brep-tessellate.js';
import { geometryScaleMM } from '../numeric-policy.js';
import type { Curve, Point, XY } from '../types.js';
import { buildProfileLoop, type ProfileSegmentInput } from './extruded-profile-solid.js';
import type { LoftSectionFrame } from './loft.js';

// ---- Public Types ----

export type LoftEndContinuityKind =
  | 'free'
  | 'normal-to-profile'
  | 'direction-vector'
  | 'tangent-to-face'
  | 'curvature-to-face';

export type ProductionLoftEndCondition =
  | { readonly kind: 'free' }
  | { readonly kind: 'normal-to-profile'; readonly weight?: number }
  | { readonly kind: 'direction-vector'; readonly direction: Point; readonly weight?: number }
  | {
      readonly kind: 'tangent-to-face';
      readonly brep: Brep;
      readonly faceName: string;
      readonly weight?: number;
      readonly flip?: boolean;
    }
  | {
      readonly kind: 'curvature-to-face';
      readonly brep: Brep;
      readonly faceName: string;
      readonly weight?: number;
      readonly curvatureScale?: number;
      readonly flip?: boolean;
    };

export type ProductionLoftSectionInput =
  | {
      readonly kind?: 'profile';
      readonly profile: readonly ProfileSegmentInput[];
      readonly z?: number;
      readonly frame?: LoftSectionFrame;
    }
  | {
      readonly kind: 'point';
      readonly point: Point;
    };

export interface LoftVertexSyncPin {
  /** Normalized arc-length parameter u in [0, 1) on each profile section (length must equal profile section count). */
  readonly sectionParameters: readonly number[];
  readonly label?: string;
}

export interface TwistSyncOptions {
  /** Number of synchronized samples per closed profile ring (default 24, range 8..128). */
  readonly sampleCount?: number;
  /** Optional editable vertex sync connectors pinning corresponding u parameters across profile sections. */
  readonly syncPins?: readonly LoftVertexSyncPin[];
  /** Disable automatic minimum-twist phase search (default true). */
  readonly minimizeTwist?: boolean;
}

export interface TwistSyncSectionSummary {
  readonly sectionIndex: number;
  readonly originalSegmentCount: number;
  readonly phaseOffsetU: number;
  readonly perimeterMM: number;
  readonly centroid: Point;
  readonly normal: Point;
}

export interface LoftSelfIntersectionDiagnostic {
  readonly stationV: number;
  readonly reason: 'loop-self-intersection' | 'ruling-fold-over' | 'degenerate-ring';
  readonly detail: string;
}

export interface TwistAndSelfIntersectionReport {
  readonly synchronizedSampleCount: number;
  readonly edgeCountsBefore: readonly number[];
  readonly sectionSummaries: readonly TwistSyncSectionSummary[];
  readonly resolvedSyncPins: readonly (readonly number[])[];
  readonly totalTwistDeg: number;
  readonly maxLocalTwistDeg: number;
  readonly hasSelfIntersection: boolean;
  readonly selfIntersectionDiagnostics: readonly LoftSelfIntersectionDiagnostic[];
}

export interface ProductionLoftOptions {
  readonly id?: string;
  readonly name?: string;
  readonly sections: readonly ProductionLoftSectionInput[];
  readonly startCondition?: ProductionLoftEndCondition;
  readonly endCondition?: ProductionLoftEndCondition;
  readonly guides?: readonly Curve[];
  readonly centerline?: Curve;
  readonly syncPins?: readonly LoftVertexSyncPin[];
  readonly minimizeTwist?: boolean;
  readonly profileSamples?: number;
  readonly spanSamples?: number;
  readonly rejectSelfIntersection?: boolean;
}

export interface ProductionLoftResult {
  readonly brep: Brep;
  readonly operation: 'production-loft';
  readonly sectionCount: number;
  readonly hasApexStart: boolean;
  readonly hasApexEnd: boolean;
  readonly startContinuity: LoftEndContinuityKind;
  readonly endContinuity: LoftEndContinuityKind;
  readonly startWeight: number;
  readonly endWeight: number;
  readonly maxStartG1ErrorDeg: number;
  readonly maxEndG1ErrorDeg: number;
  readonly maxStartG2Error: number;
  readonly maxEndG2Error: number;
  readonly guideRailCount: number;
  readonly maxGuideDeviationMM: number;
  readonly usedCenterline: boolean;
  readonly syncReport: TwistAndSelfIntersectionReport;
  readonly volumeMM3: number;
  readonly check: BrepCheckReport;
}

export interface ProductionSweepOptions {
  readonly id?: string;
  readonly outer: readonly XY[];
  readonly holes?: readonly (readonly XY[])[];
  readonly xAxis: Point;
  readonly yAxis: Point;
  readonly path: Curve;
  readonly guides?: readonly Curve[];
  readonly samples?: number;
  readonly twistDeg?: number;
  readonly endScale?: number;
  readonly rejectSelfIntersection?: boolean;
}

export interface ProductionSweepResult {
  readonly brep: Brep;
  readonly operation: 'production-sweep';
  readonly pathLengthMM: number;
  readonly stationCount: number;
  readonly guideRailCount: number;
  readonly maxTwistStepDeg: number;
  readonly minFoldOverMargin: number;
  readonly hasSelfIntersection: boolean;
  readonly volumeMM3: number;
  readonly check: BrepCheckReport;
}

// ---- Internal Data Structures ----

interface ResolvedProfileSection {
  readonly originalIndex: number;
  readonly segmentCount: number;
  readonly frame: {
    readonly origin: Point;
    readonly xAxis: Point;
    readonly yAxis: Point;
    readonly normal: Point;
  };
  readonly dense2D: readonly XY[];
  readonly cumArc: readonly number[];
  readonly perimeter: number;
  readonly centroid2D: XY;
  readonly centroid3D: Point;
}

interface HermiteSampleRing {
  readonly points: readonly Point[];
  readonly v: number;
}

interface RmfFrame {
  readonly point: Point;
  readonly tangent: Point;
  readonly xAxis: Point;
  readonly yAxis: Point;
}

// ---- Top-Level Helpers (No Nested Closures) ----

function prodLoftSafeId(raw: string): string {
  const s = raw.replace(/[^A-Za-z0-9_-]/g, '_');
  return /^[A-Za-z_]/.test(s) ? s : `_${s}`;
}

function prodLoftSafeUnit(v: Point, label: string): Point {
  const l = len(v);
  if (!(l > 1e-12) || v.some((c: number) => !Number.isFinite(c))) {
    throw new BrepError('INPUT', `[INVALID_INPUT] ${label} must be a finite non-zero 3D vector.`);
  }
  return scale(v, 1 / l);
}

function prodLoftWrap01(u: number): number {
  const r = u % 1;
  return r < 0 ? r + 1 : r;
}

function prodLoftSignedArea2D(pts: readonly XY[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * s;
}

function prodLoftLiftPoint(frame: ResolvedProfileSection['frame'], xy: XY): Point {
  return add(
    frame.origin,
    add(scale(frame.xAxis, xy[0]), scale(frame.yAxis, xy[1])),
  );
}

function resolveSectionFrame(sec: Extract<ProductionLoftSectionInput, { readonly profile: readonly ProfileSegmentInput[] }>): ResolvedProfileSection['frame'] {
  if (sec.frame) {
    const xAxis = prodLoftSafeUnit([sec.frame.xAxis[0], sec.frame.xAxis[1], sec.frame.xAxis[2]], 'section frame xAxis');
    const yRaw: Point = [sec.frame.yAxis[0], sec.frame.yAxis[1], sec.frame.yAxis[2]];
    const yProj = sub(yRaw, scale(xAxis, dot(yRaw, xAxis)));
    const yAxis = prodLoftSafeUnit(yProj, 'section frame yAxis');
    const normal = prodLoftSafeUnit(cross(xAxis, yAxis), 'section frame normal');
    const origin: Point = [sec.frame.origin[0], sec.frame.origin[1], sec.frame.origin[2]];
    if (origin.some((c: number) => !Number.isFinite(c))) {
      throw new BrepError('INPUT', '[INVALID_INPUT] section frame origin must be finite.');
    }
    return { origin, xAxis, yAxis, normal };
  }
  const zVal = sec.z ?? 0;
  if (!Number.isFinite(zVal)) {
    throw new BrepError('INPUT', '[INVALID_INPUT] section z height must be finite.');
  }
  return {
    origin: [0, 0, zVal],
    xAxis: [1, 0, 0],
    yAxis: [0, 1, 0],
    normal: [0, 0, 1],
  };
}

function sampleProfileLoopDense2D(profile: readonly ProfileSegmentInput[]): { readonly pts: XY[]; readonly segCount: number } {
  const loop = buildProfileLoop(profile);
  const pts: XY[] = [];
  for (const seg of loop.segments) {
    if (seg.kind === 'line') {
      const steps = 8;
      for (let i = 0; i < steps; i++) {
        const t = i / steps;
        pts.push([
          seg.start[0] + t * (seg.end[0] - seg.start[0]),
          seg.start[1] + t * (seg.end[1] - seg.start[1]),
        ]);
      }
    } else if (seg.kind === 'arc') {
      const steps = Math.max(12, Math.ceil((Math.abs(seg.sweep) / (Math.PI / 2)) * 12));
      for (let i = 0; i < steps; i++) {
        const ang = seg.startAngle + (seg.sweep * i) / steps;
        pts.push([
          seg.center[0] + seg.radius * Math.cos(ang),
          seg.center[1] + seg.radius * Math.sin(ang),
        ]);
      }
    } else {
      const steps = 16;
      const curve3: Curve = {
        kind: 'curve',
        id: '_prof_nurbs',
        degree: seg.degree,
        knots: [...seg.knots],
        controlPoints: seg.controlPoints.map(p => [p[0], p[1], 0] as Point),
        weights: [...seg.weights],
      };
      const [t0, t1] = curveDomain(curve3);
      for (let i = 0; i < steps; i++) {
        const p = evaluateCurve(curve3, t0 + ((t1 - t0) * i) / steps);
        pts.push([p[0], p[1]]);
      }
    }
  }
  if (prodLoftSignedArea2D(pts) < 0) {
    pts.reverse();
  }
  return { pts, segCount: loop.segments.length };
}

function buildResolvedProfileSection(
  sec: Extract<ProductionLoftSectionInput, { readonly profile: readonly ProfileSegmentInput[] }>,
  originalIndex: number,
): ResolvedProfileSection {
  const frame = resolveSectionFrame(sec);
  const { pts, segCount } = sampleProfileLoopDense2D(sec.profile);
  if (pts.length < 3) {
    throw new BrepError('INPUT', `[INVALID_INPUT] Loft section ${originalIndex} has fewer than 3 profile points.`);
  }
  const cumArc: number[] = [0];
  let total = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    total += Math.hypot(b[0] - a[0], b[1] - a[1]);
    cumArc.push(total);
  }
  if (!(total > 1e-9)) {
    throw new BrepError('INPUT', `[INVALID_INPUT] Loft section ${originalIndex} has degenerate zero perimeter.`);
  }
  let cx = 0;
  let cy = 0;
  for (const p of pts) {
    cx += p[0];
    cy += p[1];
  }
  const centroid2D: XY = [cx / pts.length, cy / pts.length];
  const centroid3D = prodLoftLiftPoint(frame, centroid2D);
  return {
    originalIndex,
    segmentCount: segCount,
    frame,
    dense2D: pts,
    cumArc,
    perimeter: total,
    centroid2D,
    centroid3D,
  };
}

function evalSectionAtU2D(sec: ResolvedProfileSection, uRaw: number): XY {
  const u = prodLoftWrap01(uRaw);
  const targetS = u * sec.perimeter;
  const n = sec.dense2D.length;
  let lo = 0;
  let hi = n;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (sec.cumArc[mid] <= targetS) lo = mid;
    else hi = mid;
  }
  const s0 = sec.cumArc[lo];
  const s1 = sec.cumArc[lo + 1];
  const frac = s1 > s0 + 1e-15 ? (targetS - s0) / (s1 - s0) : 0;
  const a = sec.dense2D[lo];
  const b = sec.dense2D[(lo + 1) % n];
  return [a[0] + frac * (b[0] - a[0]), a[1] + frac * (b[1] - a[1])];
}

function evalSectionAtU3D(sec: ResolvedProfileSection, uRaw: number): Point {
  return prodLoftLiftPoint(sec.frame, evalSectionAtU2D(sec, uRaw));
}

function sampleUniformRing3D(sec: ResolvedProfileSection, m: number, phaseU: number): Point[] {
  const out: Point[] = [];
  for (let i = 0; i < m; i++) {
    out.push(evalSectionAtU3D(sec, phaseU + i / m));
  }
  return out;
}

function findOptimalPhaseU(prevRing: readonly Point[], prevCentroid: Point, sec: ResolvedProfileSection, m: number): number {
  const prevDirs: Point[] = [];
  for (let i = 0; i < m; i++) {
    const d = sub(prevRing[i], prevCentroid);
    const l = len(d);
    prevDirs.push(l > 1e-12 ? scale(d, 1 / l) : [1, 0, 0]);
  }
  const coarseSteps = Math.max(36, m * 2);
  let bestPhase = 0;
  let bestCost = Infinity;
  for (let s = 0; s < coarseSteps; s++) {
    const phase = s / coarseSteps;
    let cost = 0;
    for (let i = 0; i < m; i++) {
      const p = evalSectionAtU3D(sec, phase + i / m);
      const d = sub(p, sec.centroid3D);
      const l = len(d);
      const dir = l > 1e-12 ? scale(d, 1 / l) : [1, 0, 0];
      const dx = dir[0] - prevDirs[i][0];
      const dy = dir[1] - prevDirs[i][1];
      const dz = dir[2] - prevDirs[i][2];
      cost += dx * dx + dy * dy + dz * dz;
    }
    if (cost < bestCost) {
      bestCost = cost;
      bestPhase = phase;
    }
  }
  let a = bestPhase - 1 / coarseSteps;
  let b = bestPhase + 1 / coarseSteps;
  const invPhi = 0.6180339887498949;
  for (let iter = 0; iter < 14; iter++) {
    const x1 = b - (b - a) * invPhi;
    const x2 = a + (b - a) * invPhi;
    let c1 = 0;
    let c2 = 0;
    for (let i = 0; i < m; i++) {
      const p1 = evalSectionAtU3D(sec, x1 + i / m);
      const d1 = sub(p1, sec.centroid3D);
      const l1 = len(d1) || 1;
      c1 += (d1[0] / l1 - prevDirs[i][0]) ** 2 + (d1[1] / l1 - prevDirs[i][1]) ** 2 + (d1[2] / l1 - prevDirs[i][2]) ** 2;

      const p2 = evalSectionAtU3D(sec, x2 + i / m);
      const d2 = sub(p2, sec.centroid3D);
      const l2 = len(d2) || 1;
      c2 += (d2[0] / l2 - prevDirs[i][0]) ** 2 + (d2[1] / l2 - prevDirs[i][1]) ** 2 + (d2[2] / l2 - prevDirs[i][2]) ** 2;
    }
    if (c1 < c2) b = x2;
    else a = x1;
  }
  return prodLoftWrap01(0.5 * (a + b));
}

function sampleRingWithSyncPins(
  sec: ResolvedProfileSection,
  pinUs: readonly number[],
  m: number,
): Point[] {
  const k = pinUs.length;
  if (k === 1) {
    return sampleUniformRing3D(sec, m, pinUs[0]);
  }
  const intervals: number[] = [];
  let sumSpan = 0;
  for (let i = 0; i < k; i++) {
    const u0 = prodLoftWrap01(pinUs[i]);
    const u1 = prodLoftWrap01(pinUs[(i + 1) % k]);
    const span = u1 > u0 ? u1 - u0 : 1 - u0 + u1;
    intervals.push(span > 1e-9 ? span : 1 / k);
    sumSpan += intervals[i];
  }
  const counts: number[] = intervals.map(sp => Math.max(1, Math.round((sp / sumSpan) * m)));
  let totalC = counts.reduce((a, b) => a + b, 0);
  while (totalC > m) {
    let maxIdx = 0;
    for (let i = 1; i < counts.length; i++) if (counts[i] > counts[maxIdx]) maxIdx = i;
    if (counts[maxIdx] <= 1) break;
    counts[maxIdx]--;
    totalC--;
  }
  while (totalC < m) {
    let maxIdx = 0;
    for (let i = 1; i < intervals.length; i++) if (intervals[i] > intervals[maxIdx]) maxIdx = i;
    counts[maxIdx]++;
    totalC++;
  }
  const out: Point[] = [];
  for (let i = 0; i < k; i++) {
    const uStart = prodLoftWrap01(pinUs[i]);
    const span = intervals[i];
    const c = counts[i];
    for (let j = 0; j < c; j++) {
      out.push(evalSectionAtU3D(sec, uStart + (span * j) / c));
    }
  }
  return out;
}

function prodLoftCross2D(p: XY, q: XY, r: XY): number {
  return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
}

function prodLoftSegmentsIntersect2D(a: XY, b: XY, c: XY, d: XY, eps = 1e-9): boolean {
  const d1 = prodLoftCross2D(a, b, c);
  const d2 = prodLoftCross2D(a, b, d);
  const d3 = prodLoftCross2D(c, d, a);
  const d4 = prodLoftCross2D(c, d, b);
  return ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps))
    && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps));
}

function checkRingLoopSelfIntersection(ring: readonly Point[], stationV: number): LoftSelfIntersectionDiagnostic | null {
  const m = ring.length;
  if (m < 4) return null;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const p of ring) {
    cx += p[0];
    cy += p[1];
    cz += p[2];
  }
  const center: Point = [cx / m, cy / m, cz / m];
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < m; i++) {
    const a = sub(ring[i], center);
    const b = sub(ring[(i + 1) % m], center);
    const cr = cross(a, b);
    nx += cr[0];
    ny += cr[1];
    nz += cr[2];
  }
  const nl = Math.hypot(nx, ny, nz);
  if (!(nl > 1e-9)) {
    return {
      stationV,
      reason: 'degenerate-ring',
      detail: `Section ring at v=${stationV.toFixed(3)} collapsed to zero area.`,
    };
  }
  const nVec: Point = [nx / nl, ny / nl, nz / nl];
  const ref: Point = Math.abs(nVec[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const e1 = unit(cross(ref, nVec));
  const e2 = cross(nVec, e1);
  const pts2: XY[] = ring.map(p => {
    const r = sub(p, center);
    return [dot(r, e1), dot(r, e2)];
  });
  for (let i = 0; i < m; i++) {
    const i1 = (i + 1) % m;
    for (let j = i + 2; j < m; j++) {
      if (i === 0 && j === m - 1) continue;
      const j1 = (j + 1) % m;
      if (prodLoftSegmentsIntersect2D(pts2[i], pts2[i1], pts2[j], pts2[j1])) {
        return {
          stationV,
          reason: 'loop-self-intersection',
          detail: `Cross-section at v=${stationV.toFixed(3)} self-intersects between edges ${i} and ${j}.`,
        };
      }
    }
  }
  return null;
}

function measureRingPairTwistDeg(ringA: readonly Point[], cA: Point, ringB: readonly Point[], cB: Point): number {
  const m = ringA.length;
  const spine = sub(cB, cA);
  const spineLen = len(spine);
  if (!(spineLen > 1e-12)) return 0;
  const axis = scale(spine, 1 / spineLen);
  let sumSin = 0;
  let sumCos = 0;
  for (let i = 0; i < m; i++) {
    const rA = sub(ringA[i], cA);
    const pA = sub(rA, scale(axis, dot(rA, axis)));
    const rB = sub(ringB[i], cB);
    const pB = sub(rB, scale(axis, dot(rB, axis)));
    const lA = len(pA);
    const lB = len(pB);
    if (lA <= 1e-12 || lB <= 1e-12) continue;
    const uA = scale(pA, 1 / lA);
    const uB = scale(pB, 1 / lB);
    sumCos += dot(uA, uB);
    sumSin += dot(cross(uA, uB), axis);
  }
  return (Math.atan2(sumSin, sumCos) * 180) / Math.PI;
}

function computeRmfFramesAlongCurve(curve: Curve, sampleCount: number, initialX?: Point): RmfFrame[] {
  const [t0, t1] = curveDomain(curve);
  const P: Point[] = [];
  const T: Point[] = [];
  for (let k = 0; k <= sampleCount; k++) {
    const u = t0 + ((t1 - t0) * k) / sampleCount;
    P.push(evaluateCurve(curve, u));
    try {
      T.push(unit(evaluateCurveD1(curve, u).derivative));
    } catch {
      const uPrev = Math.max(t0, u - 1e-5 * (t1 - t0));
      const uNext = Math.min(t1, u + 1e-5 * (t1 - t0));
      T.push(unit(sub(evaluateCurve(curve, uNext), evaluateCurve(curve, uPrev))));
    }
  }
  const ref0: Point = initialX ?? (Math.abs(T[0][2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]);
  let xProj = sub(ref0, scale(T[0], dot(ref0, T[0])));
  if (len(xProj) < 1e-6) {
    const alt: Point = Math.abs(T[0][0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    xProj = sub(alt, scale(T[0], dot(alt, T[0])));
  }
  const X: Point[] = [unit(xProj)];
  for (let k = 0; k < sampleCount; k++) {
    const v1 = sub(P[k + 1], P[k]);
    const c1 = dot(v1, v1);
    if (!(c1 > 1e-24)) {
      X.push(X[k]);
      continue;
    }
    const rL = add(X[k], scale(v1, (-2 / c1) * dot(v1, X[k])));
    const tL = add(T[k], scale(v1, (-2 / c1) * dot(v1, T[k])));
    const v2 = sub(T[k + 1], tL);
    const c2 = dot(v2, v2);
    const xNext = c2 > 1e-24 ? add(rL, scale(v2, (-2 / c2) * dot(v2, rL))) : rL;
    X.push(unit(sub(xNext, scale(T[k + 1], dot(xNext, T[k + 1])))));
  }
  const frames: RmfFrame[] = [];
  for (let k = 0; k <= sampleCount; k++) {
    frames.push({
      point: P[k],
      tangent: T[k],
      xAxis: X[k],
      yAxis: unit(cross(T[k], X[k])),
    });
  }
  return frames;
}

function prodLoftFindTargetFace(brep: Brep, faceName: string): BrepFace {
  const found = brep.faces.find(f => f.name === faceName || f.id === faceName || f.id.split('/').pop() === faceName);
  if (!found) {
    throw new BrepError('INPUT', `[INVALID_INPUT] No adjacent face named '${faceName}' found for loft continuity.`);
  }
  return found;
}

function sampleFaceTangentAndCurvatureAtPoint(
  face: BrepFace,
  pt: Point,
  preferredDir: Point,
  scaleMM: number,
  flip: boolean,
): { readonly tangent: Point; readonly curvatureVec: Point } {
  const sign = flip ? -1 : 1;
  try {
    const g = faceGeometry(face, scaleMM);
    if (g.kind === 'plane') {
      const tRaw = sub(preferredDir, scale(g.n, dot(preferredDir, g.n)));
      const t = len(tRaw) > 1e-9 ? scale(unit(tRaw), sign) : scale(unit(preferredDir), sign);
      return { tangent: t, curvatureVec: [0, 0, 0] };
    }
    if (g.kind === 'cylinder') {
      const d = sub(pt, g.c);
      const rad = sub(d, scale(g.a, dot(d, g.a)));
      const rl = len(rad);
      const n = rl > 1e-12 ? scale(rad, g.out / rl) : g.a;
      const tRaw = sub(preferredDir, scale(n, dot(preferredDir, n)));
      const t = len(tRaw) > 1e-9 ? scale(unit(tRaw), sign) : scale(g.a, sign);
      const sinTheta = len(cross(t, g.a));
      const kappa = g.r > 1e-9 ? -(sinTheta * sinTheta) / g.r : 0;
      return { tangent: t, curvatureVec: scale(n, kappa * g.out) };
    }
  } catch {
    // fall through to NURBS evaluation
  }
  if (face.surface.kind === 'surface') {
    const surf = face.surface;
    const dom = surfaceDomain(surf);
    let bestU = 0.5 * (dom.u[0] + dom.u[1]);
    let bestV = 0.5 * (dom.v[0] + dom.v[1]);
    let bestD = Infinity;
    for (let iu = 0; iu <= 8; iu++) {
      const u = dom.u[0] + ((dom.u[1] - dom.u[0]) * iu) / 8;
      for (let iv = 0; iv <= 8; iv++) {
        const v = dom.v[0] + ((dom.v[1] - dom.v[0]) * iv) / 8;
        const uc = Math.min(dom.u[1] - 1e-4, Math.max(dom.u[0] + 1e-4, u));
        const vc = Math.min(dom.v[1] - 1e-4, Math.max(dom.v[0] + 1e-4, v));
        try {
          const ev = evaluateSurfaceD1(surf, uc, vc);
          const d2 = dist(ev.point, pt);
          if (d2 < bestD) {
            bestD = d2;
            bestU = uc;
            bestV = vc;
          }
        } catch {
          // skip
        }
      }
    }
    try {
      const d1 = evaluateSurfaceD1(surf, bestU, bestV);
      const cr = cross(d1.du, d1.dv);
      const n = len(cr) > 1e-12 ? scale(cr, (face.sense === 'reversed' ? -1 : 1) / len(cr)) : [0, 0, 1] as Point;
      const tRaw = sub(preferredDir, scale(n, dot(preferredDir, n)));
      const t = len(tRaw) > 1e-9 ? scale(unit(tRaw), sign) : scale(unit(preferredDir), sign);
      let curvVec: Point = [0, 0, 0];
      try {
        const d2 = evaluateSurfaceD2(surf, bestU, bestV);
        const E = dot(d1.du, d1.du);
        const F = dot(d1.du, d1.dv);
        const G = dot(d1.dv, d1.dv);
        const det = E * G - F * F;
        if (det > 1e-12) {
          const duC = (G * dot(t, d1.du) - F * dot(t, d1.dv)) / det;
          const dvC = (-F * dot(t, d1.du) + E * dot(t, d1.dv)) / det;
          const L = dot(d2.duu, n);
          const M = dot(d2.duv, n);
          const N = dot(d2.dvv, n);
          const kappaN = L * duC * duC + 2 * M * duC * dvC + N * dvC * dvC;
          curvVec = scale(n, kappaN);
        }
      } catch {
        // curvature fallback 0
      }
      return { tangent: t, curvatureVec: curvVec };
    } catch {
      // fall through
    }
  }
  return { tangent: scale(unit(preferredDir), sign), curvatureVec: [0, 0, 0] };
}

function evalCubicHermite(p0: Point, p1: Point, m0: Point, m1: Point, t: number): Point {
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  return [
    h00 * p0[0] + h10 * m0[0] + h01 * p1[0] + h11 * m1[0],
    h00 * p0[1] + h10 * m0[1] + h01 * p1[1] + h11 * m1[1],
    h00 * p0[2] + h10 * m0[2] + h01 * p1[2] + h11 * m1[2],
  ];
}

function evalQuinticHermite(p0: Point, p1: Point, m0: Point, m1: Point, a0: Point, a1: Point, t: number): Point {
  const t2 = t * t;
  const t3 = t2 * t;
  const t4 = t3 * t;
  const t5 = t4 * t;
  const h0 = 1 - 10 * t3 + 15 * t4 - 6 * t5;
  const h1 = t - 6 * t3 + 8 * t4 - 3 * t5;
  const h2 = 0.5 * t2 - 1.5 * t3 + 1.5 * t4 - 0.5 * t5;
  const h3 = 10 * t3 - 15 * t4 + 6 * t5;
  const h4 = -4 * t3 + 7 * t4 - 3 * t5;
  const h5 = 0.5 * t3 - t4 + 0.5 * t5;
  return [
    h0 * p0[0] + h1 * m0[0] + h2 * a0[0] + h3 * p1[0] + h4 * m1[0] + h5 * a1[0],
    h0 * p0[1] + h1 * m0[1] + h2 * a0[1] + h3 * p1[1] + h4 * m1[1] + h5 * a1[1],
    h0 * p0[2] + h1 * m0[2] + h2 * a0[2] + h3 * p1[2] + h4 * m1[2] + h5 * a1[2],
  ];
}

function computeEndBoundaryDerivatives(
  condition: ProductionLoftEndCondition | undefined,
  ring: readonly Point[],
  neighborRing: readonly Point[],
  sectionFrameNormal: Point,
  isStart: boolean,
): {
  readonly kind: LoftEndContinuityKind;
  readonly weight: number;
  readonly tangents: readonly Point[];
  readonly secondDerivs: readonly Point[];
  readonly targetUnitDirs: readonly Point[];
  readonly targetCurvatures: readonly Point[];
} {
  const m = ring.length;
  const cond: ProductionLoftEndCondition = condition ?? { kind: 'free' };
  const weight = 'weight' in cond && cond.weight !== undefined ? cond.weight : 1.0;
  if (!Number.isFinite(weight) || weight <= 0 || weight > 10) {
    throw new BrepError('INPUT', `[INVALID_INPUT] Loft end condition weight must be in (0, 10] (got ${weight}).`);
  }
  const tangents: Point[] = [];
  const secondDerivs: Point[] = [];
  const targetUnitDirs: Point[] = [];
  const targetCurvatures: Point[] = [];

  let adjFace: BrepFace | null = null;
  let adjScale = 100;
  if (cond.kind === 'tangent-to-face' || cond.kind === 'curvature-to-face') {
    adjFace = prodLoftFindTargetFace(cond.brep, cond.faceName);
    adjScale = geometryScaleMM(cond.brep.vertices.map(v => v.point));
  }

  for (let i = 0; i < m; i++) {
    const chord = isStart ? sub(neighborRing[i], ring[i]) : sub(ring[i], neighborRing[i]);
    const chordLen = Math.max(1e-6, len(chord));
    const chordDir = scale(chord, 1 / chordLen);

    if (cond.kind === 'free') {
      tangents.push(chord);
      secondDerivs.push([0, 0, 0]);
      targetUnitDirs.push(chordDir);
      targetCurvatures.push([0, 0, 0]);
      continue;
    }

    if (cond.kind === 'normal-to-profile') {
      const dir = dot(sectionFrameNormal, chordDir) >= 0 ? sectionFrameNormal : scale(sectionFrameNormal, -1);
      tangents.push(scale(dir, chordLen * weight));
      secondDerivs.push([0, 0, 0]);
      targetUnitDirs.push(dir);
      targetCurvatures.push([0, 0, 0]);
      continue;
    }

    if (cond.kind === 'direction-vector') {
      const dir = prodLoftSafeUnit(cond.direction, isStart ? 'startCondition.direction' : 'endCondition.direction');
      tangents.push(scale(dir, chordLen * weight));
      secondDerivs.push([0, 0, 0]);
      targetUnitDirs.push(dir);
      targetCurvatures.push([0, 0, 0]);
      continue;
    }

    const flip = cond.flip ?? false;
    const sampled = sampleFaceTangentAndCurvatureAtPoint(adjFace!, ring[i], chordDir, adjScale, flip);
    const speed = chordLen * weight;
    const tVec = scale(sampled.tangent, speed);
    tangents.push(tVec);
    targetUnitDirs.push(sampled.tangent);
    if (cond.kind === 'curvature-to-face') {
      const cScale = cond.curvatureScale ?? 1.0;
      const aVec = scale(sampled.curvatureVec, speed * speed * cScale);
      secondDerivs.push(aVec);
      targetCurvatures.push(scale(sampled.curvatureVec, cScale));
    } else {
      secondDerivs.push([0, 0, 0]);
      targetCurvatures.push([0, 0, 0]);
    }
  }

  return {
    kind: cond.kind,
    weight,
    tangents,
    secondDerivs,
    targetUnitDirs,
    targetCurvatures,
  };
}

function buildWatertightLoftBrepFromRings(
  id: string,
  rings: readonly (readonly Point[])[],
  apexStart: Point | null,
  apexEnd: Point | null,
): Brep {
  const pos: number[] = [];
  const idx: number[] = [];
  const m = rings[0].length;
  const ringIndices: number[][] = [];
  for (const r of rings) {
    const row: number[] = [];
    for (const p of r) {
      pos.push(p[0], p[1], p[2]);
      row.push(pos.length / 3 - 1);
    }
    ringIndices.push(row);
  }
  for (let k = 0; k < ringIndices.length - 1; k++) {
    const a = ringIndices[k];
    const b = ringIndices[k + 1];
    for (let i = 0; i < m; i++) {
      const i1 = (i + 1) % m;
      idx.push(a[i], a[i1], b[i1], a[i], b[i1], b[i]);
    }
  }

  if (apexStart) {
    pos.push(apexStart[0], apexStart[1], apexStart[2]);
    const aIdx = pos.length / 3 - 1;
    const first = ringIndices[0];
    for (let i = 0; i < m; i++) {
      const i1 = (i + 1) % m;
      idx.push(aIdx, first[i1], first[i]);
    }
  } else {
    const firstPts = rings[0];
    const firstIdx = ringIndices[0];
    const c = firstPts.reduce<Point>((acc, p) => [acc[0] + p[0] / m, acc[1] + p[1] / m, acc[2] + p[2] / m], [0, 0, 0]);
    const nVec = unit(loopVectorArea(firstPts.map((p, i) => ({
      curve: lineCurve(`_cap0_${i}`, p, firstPts[(i + 1) % m]),
      sense: 'forward' as const,
    }))));
    const ref: Point = Math.abs(nVec[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const e1 = unit(cross(ref, nVec));
    const e2 = cross(nVec, e1);
    const poly2: XY[] = firstPts.map(p => [dot(sub(p, c), e1), dot(sub(p, c), e2)]);
    const tris = triangulatePolygonWithHoles(poly2, []);
    for (const [ta, tb, tc] of tris) {
      idx.push(firstIdx[ta], firstIdx[tc], firstIdx[tb]);
    }
  }

  if (apexEnd) {
    pos.push(apexEnd[0], apexEnd[1], apexEnd[2]);
    const aIdx = pos.length / 3 - 1;
    const last = ringIndices[ringIndices.length - 1];
    for (let i = 0; i < m; i++) {
      const i1 = (i + 1) % m;
      idx.push(last[i], last[i1], aIdx);
    }
  } else {
    const lastPts = rings[rings.length - 1];
    const lastIdx = ringIndices[ringIndices.length - 1];
    const c = lastPts.reduce<Point>((acc, p) => [acc[0] + p[0] / m, acc[1] + p[1] / m, acc[2] + p[2] / m], [0, 0, 0]);
    const nVec = unit(loopVectorArea(lastPts.map((p, i) => ({
      curve: lineCurve(`_cap1_${i}`, p, lastPts[(i + 1) % m]),
      sense: 'forward' as const,
    }))));
    const ref: Point = Math.abs(nVec[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const e1 = unit(cross(ref, nVec));
    const e2 = cross(nVec, e1);
    const poly2: XY[] = lastPts.map(p => [dot(sub(p, c), e1), dot(sub(p, c), e2)]);
    const tris = triangulatePolygonWithHoles(poly2, []);
    for (const [ta, tb, tc] of tris) {
      idx.push(lastIdx[ta], lastIdx[tb], lastIdx[tc]);
    }
  }

  return brepFromTriangles(pos, idx, { id: prodLoftSafeId(id), maximumTriangles: 400_000 });
}

function buildSectionSynchronization(
  profileSections: readonly ResolvedProfileSection[],
  options: TwistSyncOptions,
): {
  readonly synchronizedRings: Point[][];
  readonly report: TwistAndSelfIntersectionReport;
} {
  const m = Math.max(8, Math.min(128, Math.round(options.sampleCount ?? 24)));
  const minimizeTwist = options.minimizeTwist ?? true;
  const kCount = profileSections.length;

  let resolvedSyncPins: number[][] = [];
  if (options.syncPins && options.syncPins.length > 0) {
    for (let pIdx = 0; pIdx < options.syncPins.length; pIdx++) {
      const pin = options.syncPins[pIdx];
      if (pin.sectionParameters.length !== kCount) {
        throw new BrepError(
          'INPUT',
          `[INVALID_INPUT] syncPins[${pIdx}] must have ${kCount} sectionParameters (got ${pin.sectionParameters.length}).`,
        );
      }
      for (const u of pin.sectionParameters) {
        if (!Number.isFinite(u)) {
          throw new BrepError('INPUT', `[INVALID_INPUT] syncPins[${pIdx}] contains non-finite parameter.`);
        }
      }
      resolvedSyncPins.push(pin.sectionParameters.map(prodLoftWrap01));
    }
    resolvedSyncPins.sort((a, b) => a[0] - b[0]);
  }

  const synchronizedRings: Point[][] = [];
  const phaseOffsets: number[] = [];

  if (resolvedSyncPins.length > 0) {
    for (let s = 0; s < kCount; s++) {
      const pinUsForS = resolvedSyncPins.map(p => p[s]);
      phaseOffsets.push(pinUsForS[0]);
      synchronizedRings.push(sampleRingWithSyncPins(profileSections[s], pinUsForS, m));
    }
  } else {
    phaseOffsets.push(0);
    synchronizedRings.push(sampleUniformRing3D(profileSections[0], m, 0));
    for (let s = 1; s < kCount; s++) {
      const phase = minimizeTwist
        ? findOptimalPhaseU(synchronizedRings[s - 1], profileSections[s - 1].centroid3D, profileSections[s], m)
        : 0;
      phaseOffsets.push(phase);
      synchronizedRings.push(sampleUniformRing3D(profileSections[s], m, phase));
    }
    resolvedSyncPins = [phaseOffsets];
  }

  let totalTwistDeg = 0;
  let maxLocalTwistDeg = 0;
  const diagnostics: LoftSelfIntersectionDiagnostic[] = [];

  for (let s = 0; s < kCount; s++) {
    const v = kCount > 1 ? s / (kCount - 1) : 0;
    const diag = checkRingLoopSelfIntersection(synchronizedRings[s], v);
    if (diag) diagnostics.push(diag);
    if (s > 0) {
      const tw = measureRingPairTwistDeg(
        synchronizedRings[s - 1],
        profileSections[s - 1].centroid3D,
        synchronizedRings[s],
        profileSections[s].centroid3D,
      );
      totalTwistDeg += tw;
      if (Math.abs(tw) > maxLocalTwistDeg) maxLocalTwistDeg = Math.abs(tw);
    }
  }

  const sectionSummaries: TwistSyncSectionSummary[] = profileSections.map((ps, s) => ({
    sectionIndex: ps.originalIndex,
    originalSegmentCount: ps.segmentCount,
    phaseOffsetU: phaseOffsets[s],
    perimeterMM: ps.perimeter,
    centroid: ps.centroid3D,
    normal: ps.frame.normal,
  }));

  return {
    synchronizedRings,
    report: {
      synchronizedSampleCount: m,
      edgeCountsBefore: profileSections.map(ps => ps.segmentCount),
      sectionSummaries,
      resolvedSyncPins,
      totalTwistDeg,
      maxLocalTwistDeg,
      hasSelfIntersection: diagnostics.length > 0,
      selfIntersectionDiagnostics: diagnostics,
    },
  };
}

// ---- Pillar 3 Public API: Automatic Twist Minimization & Vertex Sync ----

export function computeTwistFreeSync(
  sections: readonly ProductionLoftSectionInput[],
  options: TwistSyncOptions = {},
): TwistAndSelfIntersectionReport {
  if (!Array.isArray(sections) || sections.length < 2) {
    throw new BrepError('INPUT', '[INVALID_INPUT] computeTwistFreeSync requires at least 2 sections.');
  }
  const profileSections: ResolvedProfileSection[] = [];
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i];
    if (s.kind === 'point') continue;
    profileSections.push(buildResolvedProfileSection(s, i));
  }
  if (profileSections.length < 1) {
    throw new BrepError('INPUT', '[INVALID_INPUT] computeTwistFreeSync requires at least 1 closed profile section.');
  }
  return buildSectionSynchronization(profileSections, options).report;
}

// ---- Pillars 1, 2 & 3 Public API: Production Loft ----

export function productionLoftSolid(options: ProductionLoftOptions): ProductionLoftResult {
  if (!Array.isArray(options.sections) || options.sections.length < 2) {
    throw new BrepError('INPUT', '[INVALID_INPUT] productionLoftSolid requires at least 2 sections.');
  }
  const opId = prodLoftSafeId(options.id ?? options.name ?? 'production_loft');
  const rejectSI = options.rejectSelfIntersection ?? true;

  let apexStart: Point | null = null;
  let apexEnd: Point | null = null;
  const profileSections: ResolvedProfileSection[] = [];

  for (let i = 0; i < options.sections.length; i++) {
    const sec = options.sections[i];
    if (sec.kind === 'point') {
      if (sec.point.some((c: number) => !Number.isFinite(c))) {
        throw new BrepError('INPUT', `[INVALID_INPUT] Apex point at section ${i} must be finite.`);
      }
      if (i === 0) {
        apexStart = [sec.point[0], sec.point[1], sec.point[2]];
      } else if (i === options.sections.length - 1) {
        apexEnd = [sec.point[0], sec.point[1], sec.point[2]];
      } else {
        throw new BrepError('INPUT', `[INVALID_INPUT] Singular apex point sections are only supported at start or end (section ${i}).`);
      }
    } else {
      profileSections.push(buildResolvedProfileSection(sec, i));
    }
  }
  if (profileSections.length < 1) {
    throw new BrepError('INPUT', '[INVALID_INPUT] productionLoftSolid requires at least 1 closed profile section.');
  }

  const guides = options.guides ?? [];
  const sampledGuides: Point[][] = [];
  for (let g = 0; g < guides.length; g++) {
    const gc = guides[g];
    validateCurve(gc);
    const [gt0, gt1] = curveDomain(gc);
    const pts: Point[] = [];
    for (let k = 0; k <= 48; k++) {
      pts.push(evaluateCurve(gc, gt0 + ((gt1 - gt0) * k) / 48));
    }
    assertNoSelfIntersectingRailPoints(pts, `loft guide rail #${g + 1}`, false);
    sampledGuides.push(pts);
  }
  if (sampledGuides.length >= 2) {
    assertNoCrossingGuideRails(sampledGuides, 'loft guide rails');
  }

  const sampleCount = Math.max(8, Math.min(128, Math.round(options.profileSamples ?? 24)));
  const sync = buildSectionSynchronization(profileSections, {
    sampleCount,
    syncPins: options.syncPins,
    minimizeTwist: options.minimizeTwist ?? true,
  });

  const controlRings: Point[][] = [];
  if (apexStart) {
    controlRings.push(Array.from({ length: sampleCount }, () => apexStart!));
  }
  for (const r of sync.synchronizedRings) {
    controlRings.push(r);
  }
  if (apexEnd) {
    controlRings.push(Array.from({ length: sampleCount }, () => apexEnd!));
  }

  const totalSec = controlRings.length;
  const spanCount = totalSec - 1;
  const stepsPerSpan = Math.max(4, Math.min(48, Math.round(options.spanSamples ?? 12)));

  const startNormal = profileSections[0].frame.normal;
  const endNormal = profileSections[profileSections.length - 1].frame.normal;
  const startDerivs = computeEndBoundaryDerivatives(
    options.startCondition,
    controlRings[0],
    controlRings[1],
    startNormal,
    true,
  );
  const endDerivs = computeEndBoundaryDerivatives(
    options.endCondition,
    controlRings[totalSec - 1],
    controlRings[totalSec - 2],
    endNormal,
    false,
  );

  const usedCenterline = Boolean(options.centerline);
  let centerlineFrames: RmfFrame[] | null = null;
  if (options.centerline) {
    validateCurve(options.centerline);
    centerlineFrames = computeRmfFramesAlongCurve(
      options.centerline,
      spanCount * stepsPerSpan,
      profileSections[0].frame.xAxis,
    );
  }

  const tangentsBySec: Point[][] = [];
  for (let s = 0; s < totalSec; s++) {
    if (s === 0) {
      tangentsBySec.push([...startDerivs.tangents]);
    } else if (s === totalSec - 1) {
      tangentsBySec.push([...endDerivs.tangents]);
    } else {
      const row: Point[] = [];
      for (let i = 0; i < sampleCount; i++) {
        row.push(scale(sub(controlRings[s + 1][i], controlRings[s - 1][i]), 0.5));
      }
      tangentsBySec.push(row);
    }
  }

  const useQuinticStart = startDerivs.kind === 'curvature-to-face';
  const useQuinticEnd = endDerivs.kind === 'curvature-to-face';
  const totalStations = spanCount * stepsPerSpan;
  const allRings: HermiteSampleRing[] = [];

  for (let sp = 0; sp < spanCount; sp++) {
    const pA = controlRings[sp];
    const pB = controlRings[sp + 1];
    const tA = tangentsBySec[sp];
    const tB = tangentsBySec[sp + 1];
    const kStart = sp === 0 ? 0 : 1;
    for (let k = kStart; k <= stepsPerSpan; k++) {
      const localT = k / stepsPerSpan;
      const globalV = (sp * stepsPerSpan + k) / totalStations;
      const ringPts: Point[] = [];

      if (usedCenterline && centerlineFrames) {
        const frameIdx = sp * stepsPerSpan + k;
        const cf = centerlineFrames[frameIdx];
        const secA = profileSections[Math.min(sp, profileSections.length - 1)];
        const secB = profileSections[Math.min(sp + (apexStart ? 0 : 1), profileSections.length - 1)];
        const startIsApex = sp === 0 && apexStart !== null;
        const endIsApex = sp === spanCount - 1 && apexEnd !== null;
        for (let i = 0; i < sampleCount; i++) {
          const locA = startIsApex
            ? [0, 0] as XY
            : [dot(sub(pA[i], secA.centroid3D), secA.frame.xAxis), dot(sub(pA[i], secA.centroid3D), secA.frame.yAxis)] as XY;
          const locB = endIsApex
            ? [0, 0] as XY
            : [dot(sub(pB[i], secB.centroid3D), secB.frame.xAxis), dot(sub(pB[i], secB.centroid3D), secB.frame.yAxis)] as XY;
          const lx = (1 - localT) * locA[0] + localT * locB[0];
          const ly = (1 - localT) * locA[1] + localT * locB[1];
          ringPts.push(add(cf.point, add(scale(cf.xAxis, lx), scale(cf.yAxis, ly))));
        }
      } else {
        const doQuintic = (sp === 0 && useQuinticStart) || (sp === spanCount - 1 && useQuinticEnd);
        for (let i = 0; i < sampleCount; i++) {
          if (doQuintic) {
            const a0 = sp === 0 && useQuinticStart ? startDerivs.secondDerivs[i] : [0, 0, 0] as Point;
            const a1 = sp === spanCount - 1 && useQuinticEnd ? endDerivs.secondDerivs[i] : [0, 0, 0] as Point;
            ringPts.push(evalQuinticHermite(pA[i], pB[i], tA[i], tB[i], a0, a1, localT));
          } else {
            ringPts.push(evalCubicHermite(pA[i], pB[i], tA[i], tB[i], localT));
          }
        }
      }
      allRings.push({ points: ringPts, v: globalV });
    }
  }

  let maxGuideDeviationMM = 0;
  if (guides.length > 0) {
    const refRingIdx = apexStart ? 1 : 0;
    const refRing = allRings[refRingIdx].points;
    const guideAnchorIdx: number[] = [];
    for (const gc of guides) {
      const [gt0] = curveDomain(gc);
      const gp0 = evaluateCurve(gc, gt0);
      let bestI = 0;
      let bestD = Infinity;
      for (let i = 0; i < sampleCount; i++) {
        const d = dist(refRing[i], gp0);
        if (d < bestD) {
          bestD = d;
          bestI = i;
        }
      }
      guideAnchorIdx.push(bestI);
    }

    for (let rIdx = 0; rIdx < allRings.length; rIdx++) {
      const v = allRings[rIdx].v;
      if ((apexStart && rIdx === 0) || (apexEnd && rIdx === allRings.length - 1)) continue;
      const basePts = allRings[rIdx].points;
      const deltas: { readonly anchorIdx: number; readonly disp: Point }[] = [];
      for (let g = 0; g < guides.length; g++) {
        const gc = guides[g];
        const [gt0, gt1] = curveDomain(gc);
        const gp = evaluateCurve(gc, gt0 + (gt1 - gt0) * v);
        const aIdx = guideAnchorIdx[g];
        deltas.push({ anchorIdx: aIdx, disp: sub(gp, basePts[aIdx]) });
      }
      const adjusted: Point[] = [];
      for (let i = 0; i < sampleCount; i++) {
        if (deltas.length === 1) {
          adjusted.push(add(basePts[i], deltas[0].disp));
          continue;
        }
        let wSum = 0;
        let dx = 0;
        let dy = 0;
        let dz = 0;
        let exactHit = -1;
        for (let g = 0; g < deltas.length; g++) {
          const rawStep = Math.abs(i - deltas[g].anchorIdx);
          const cycDist = Math.min(rawStep, sampleCount - rawStep);
          if (cycDist === 0) {
            exactHit = g;
            break;
          }
          const w = 1 / (cycDist * cycDist);
          wSum += w;
          dx += w * deltas[g].disp[0];
          dy += w * deltas[g].disp[1];
          dz += w * deltas[g].disp[2];
        }
        if (exactHit >= 0) {
          adjusted.push(add(basePts[i], deltas[exactHit].disp));
        } else {
          adjusted.push(add(basePts[i], [dx / wSum, dy / wSum, dz / wSum]));
        }
      }
      allRings[rIdx] = { points: adjusted, v };
      for (let g = 0; g < guides.length; g++) {
        const gc = guides[g];
        const [gt0, gt1] = curveDomain(gc);
        const gp = evaluateCurve(gc, gt0 + (gt1 - gt0) * v);
        const err = dist(adjusted[guideAnchorIdx[g]], gp);
        if (err > maxGuideDeviationMM) maxGuideDeviationMM = err;
      }
    }
  }

  const extraDiagnostics: LoftSelfIntersectionDiagnostic[] = [...sync.report.selfIntersectionDiagnostics];
  const interiorRings: Point[][] = [];
  for (let rIdx = 0; rIdx < allRings.length; rIdx++) {
    if (apexStart && rIdx === 0) continue;
    if (apexEnd && rIdx === allRings.length - 1) continue;
    interiorRings.push([...allRings[rIdx].points]);
    if (rIdx > 0 && rIdx < allRings.length - 1 && rIdx % 2 === 0) {
      const diag = checkRingLoopSelfIntersection(allRings[rIdx].points, allRings[rIdx].v);
      if (diag) extraDiagnostics.push(diag);
    }
  }

  const finalSyncReport: TwistAndSelfIntersectionReport = {
    ...sync.report,
    hasSelfIntersection: extraDiagnostics.length > 0,
    selfIntersectionDiagnostics: extraDiagnostics,
  };
  if (rejectSI && finalSyncReport.hasSelfIntersection) {
    throw new BrepError(
      'GEOMETRY',
      `Production loft detected self-intersection: ${extraDiagnostics[0].detail}`,
    );
  }

  let maxStartG1ErrorDeg = 0;
  let maxEndG1ErrorDeg = 0;
  let maxStartG2Error = 0;
  let maxEndG2Error = 0;
  const dv = 1 / stepsPerSpan;

  if (!apexStart && allRings.length >= 3 && startDerivs.kind !== 'free') {
    for (let i = 0; i < sampleCount; i++) {
      const d1 = scale(sub(sub(scale(allRings[1].points[i], 4), scale(allRings[0].points[i], 3)), allRings[2].points[i]), 1 / (2 * dv));
      const l1 = len(d1);
      if (l1 > 1e-9) {
        const c = Math.max(-1, Math.min(1, dot(scale(d1, 1 / l1), startDerivs.targetUnitDirs[i])));
        const ang = (Math.acos(c) * 180) / Math.PI;
        if (ang > maxStartG1ErrorDeg) maxStartG1ErrorDeg = ang;
      }
      if (startDerivs.kind === 'curvature-to-face') {
        const d2 = scale(
          add(sub(allRings[2].points[i], scale(allRings[1].points[i], 2)), allRings[0].points[i]),
          1 / (dv * dv),
        );
        const speed2 = Math.max(1e-9, dot(d1, d1));
        const curvActual = scale(d2, 1 / speed2);
        const err = dist(curvActual, startDerivs.targetCurvatures[i]);
        if (err > maxStartG2Error) maxStartG2Error = err;
      }
    }
  }
  if (!apexEnd && allRings.length >= 3 && endDerivs.kind !== 'free') {
    const last = allRings.length - 1;
    for (let i = 0; i < sampleCount; i++) {
      const d1 = scale(add(sub(scale(allRings[last].points[i], 3), scale(allRings[last - 1].points[i], 4)), allRings[last - 2].points[i]), 1 / (2 * dv));
      const l1 = len(d1);
      if (l1 > 1e-9) {
        const c = Math.max(-1, Math.min(1, dot(scale(d1, 1 / l1), endDerivs.targetUnitDirs[i])));
        const ang = (Math.acos(c) * 180) / Math.PI;
        if (ang > maxEndG1ErrorDeg) maxEndG1ErrorDeg = ang;
      }
      if (endDerivs.kind === 'curvature-to-face') {
        const d2 = scale(
          add(sub(allRings[last].points[i], scale(allRings[last - 1].points[i], 2)), allRings[last - 2].points[i]),
          1 / (dv * dv),
        );
        const speed2 = Math.max(1e-9, dot(d1, d1));
        const curvActual = scale(d2, 1 / speed2);
        const err = dist(curvActual, endDerivs.targetCurvatures[i]);
        if (err > maxEndG2Error) maxEndG2Error = err;
      }
    }
  }

  const built = buildWatertightLoftBrepFromRings(opId, interiorRings, apexStart, apexEnd);
  const check = checkBrep(built, { strict: true });
  if (!check.valid) {
    throw new BrepError('GEOMETRY', `Production loft produced invalid B-rep: ${check.issues[0] ?? 'unknown issue'}`);
  }
  const sources: Brep[] = [];
  if (options.startCondition && ('brep' in options.startCondition)) sources.push(options.startCondition.brep);
  if (options.endCondition && ('brep' in options.endCondition)) sources.push(options.endCondition.brep);
  const finalBrep = sources.length > 0 ? attachOperationLineage(built, sources, opId, 'loft') : built;
  const volumeMM3 = brepMassProperties(finalBrep, 1).volume;

  return {
    brep: finalBrep,
    operation: 'production-loft',
    sectionCount: options.sections.length,
    hasApexStart: apexStart !== null,
    hasApexEnd: apexEnd !== null,
    startContinuity: startDerivs.kind,
    endContinuity: endDerivs.kind,
    startWeight: startDerivs.weight,
    endWeight: endDerivs.weight,
    maxStartG1ErrorDeg,
    maxEndG1ErrorDeg,
    maxStartG2Error,
    maxEndG2Error,
    guideRailCount: guides.length,
    maxGuideDeviationMM,
    usedCenterline,
    syncReport: finalSyncReport,
    volumeMM3,
    check,
  };
}

// ---- Pillar 2 Public API: Production Sweep with Twist-Free RMF & Guide Rails ----

export function productionSweepSolid(options: ProductionSweepOptions): ProductionSweepResult {
  if (!Array.isArray(options.outer) || options.outer.length < 3) {
    throw new BrepError('INPUT', '[INVALID_INPUT] productionSweepSolid requires an outer profile with at least 3 points.');
  }
  validateCurve(options.path);
  const opId = prodLoftSafeId(options.id ?? 'production_sweep');
  const twistRad = ((options.twistDeg ?? 0) * Math.PI) / 180;
  const endScale = options.endScale ?? 1.0;
  const rejectSI = options.rejectSelfIntersection ?? true;
  if (!Number.isFinite(twistRad)) {
    throw new BrepError('INPUT', '[INVALID_INPUT] twistDeg must be finite.');
  }
  if (!Number.isFinite(endScale) || endScale <= 0.01) {
    throw new BrepError('INPUT', `[INVALID_INPUT] endScale must be > 0.01 (got ${endScale}).`);
  }

  const outer0 = prodLoftSignedArea2D(options.outer) > 0 ? [...options.outer] : [...options.outer].reverse();
  let cx = 0;
  let cy = 0;
  for (const p of outer0) {
    cx += p[0];
    cy += p[1];
  }
  cx /= outer0.length;
  cy /= outer0.length;
  const loops: XY[][] = [
    outer0.map(p => [p[0] - cx, p[1] - cy] as XY),
    ...(options.holes ?? []).map(h => {
      const cw = prodLoftSignedArea2D(h) < 0 ? [...h] : [...h].reverse();
      return cw.map(p => [p[0] - cx, p[1] - cy] as XY);
    }),
  ];

  const [t0, t1] = curveDomain(options.path);
  const probe: Point[] = [];
  for (let k = 0; k <= 64; k++) {
    probe.push(evaluateCurve(options.path, t0 + ((t1 - t0) * k) / 64));
  }
  let pathLengthMM = 0;
  for (let k = 1; k < probe.length; k++) pathLengthMM += dist(probe[k], probe[k - 1]);
  if (!(pathLengthMM > 1e-6)) {
    throw new BrepError('INPUT', '[INVALID_INPUT] Sweep path has degenerate zero length.');
  }
  const isClosed = dist(probe[0], probe[probe.length - 1]) <= 1e-6 * Math.max(1, pathLengthMM);
  assertNoSelfIntersectingRailPoints(probe, 'production sweep path', isClosed);

  const guides = options.guides ?? [];
  for (let g = 0; g < guides.length; g++) {
    validateCurve(guides[g]);
  }

  const N = Math.max(12, Math.min(256, Math.round(options.samples ?? 48)));
  const xInit = prodLoftSafeUnit(options.xAxis, 'xAxis');
  const frames = computeRmfFramesAlongCurve(options.path, N, xInit);

  let guideBaseRadius = 0;
  if (guides.length > 0) {
    const [gt0] = curveDomain(guides[0]);
    guideBaseRadius = dist(evaluateCurve(guides[0], gt0), frames[0].point);
  }

  let maxTwistStepDeg = 0;
  let minFoldOverMargin = Infinity;
  let hasSelfIntersection = false;

  const adjustedX: Point[] = [];
  const adjustedY: Point[] = [];
  const scaleFactors: number[] = [];

  for (let k = 0; k <= N; k++) {
    const frac = k / N;
    let xk = frames[k].xAxis;
    let yk = frames[k].yAxis;
    if (Math.abs(twistRad) > 1e-12) {
      const ang = twistRad * frac;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      xk = unit(add(scale(frames[k].xAxis, ca), scale(frames[k].yAxis, sa)));
      yk = unit(cross(frames[k].tangent, xk));
    }
    if (k > 0) {
      const stepDeg = (Math.acos(Math.max(-1, Math.min(1, dot(adjustedX[k - 1], xk)))) * 180) / Math.PI;
      if (stepDeg > maxTwistStepDeg) maxTwistStepDeg = stepDeg;
    }
    adjustedX.push(xk);
    adjustedY.push(yk);

    let sc = 1 + (endScale - 1) * frac;
    if (guides.length > 0 && guideBaseRadius > 1e-6) {
      const [gt0, gt1] = curveDomain(guides[0]);
      const gp = evaluateCurve(guides[0], gt0 + (gt1 - gt0) * frac);
      const rNow = dist(gp, frames[k].point);
      if (rNow > 1e-6) sc = (rNow / guideBaseRadius) * (1 + (endScale - 1) * frac);
    }
    scaleFactors.push(sc);
  }

  for (let k = 0; k < N; k++) {
    const dp = sub(frames[k + 1].point, frames[k].point);
    const ds = len(dp);
    if (!(ds > 1e-12)) continue;
    const tMid = unit(add(frames[k].tangent, frames[k + 1].tangent));
    for (const [u, v] of loops[0]) {
      const p0 = add(frames[k].point, add(scale(adjustedX[k], u * scaleFactors[k]), scale(adjustedY[k], v * scaleFactors[k])));
      const p1 = add(frames[k + 1].point, add(scale(adjustedX[k + 1], u * scaleFactors[k + 1]), scale(adjustedY[k + 1], v * scaleFactors[k + 1])));
      const margin = dot(sub(p1, p0), tMid) / ds;
      if (margin < minFoldOverMargin) minFoldOverMargin = margin;
      if (margin <= 1e-6) {
        hasSelfIntersection = true;
      }
    }
  }
  if (rejectSI && hasSelfIntersection) {
    throw new BrepError(
      'GEOMETRY',
      `Production sweep folds over itself on a tight bend (minFoldOverMargin=${minFoldOverMargin.toFixed(4)}).`,
    );
  }

  const pos: number[] = [];
  const idx: number[] = [];
  const ringCount = isClosed ? N : N + 1;
  const rings: number[][][] = [];
  for (let k = 0; k < ringCount; k++) {
    const p = frames[k].point;
    const xk = adjustedX[k];
    const yk = adjustedY[k];
    const sc = scaleFactors[k];
    const loopIds: number[][] = [];
    for (const l of loops) {
      const ids: number[] = [];
      for (const [u, v] of l) {
        const q = add(p, add(scale(xk, u * sc), scale(yk, v * sc)));
        pos.push(q[0], q[1], q[2]);
        ids.push(pos.length / 3 - 1);
      }
      loopIds.push(ids);
    }
    rings.push(loopIds);
  }

  for (let k = 0; k < N; k++) {
    const nextK = isClosed ? (k + 1) % N : k + 1;
    for (let li = 0; li < loops.length; li++) {
      const a = rings[k][li];
      const b = rings[nextK][li];
      const lenL = loops[li].length;
      for (let j = 0; j < lenL; j++) {
        const j1 = (j + 1) % lenL;
        idx.push(a[j], a[j1], b[j1], a[j], b[j1], b[j]);
      }
    }
  }

  if (!isClosed) {
    const tris = triangulatePolygonWithHoles(loops[0], loops.slice(1));
    const flat = loops.flat();
    const sRing = rings[0].flat();
    const eRing = rings[ringCount - 1].flat();
    for (const [ta, tb, tc] of tris) {
      const crossZ = (flat[tb][0] - flat[ta][0]) * (flat[tc][1] - flat[ta][1])
        - (flat[tc][0] - flat[ta][0]) * (flat[tb][1] - flat[ta][1]);
      const [a, b, c] = crossZ > 0 ? [ta, tb, tc] : [ta, tc, tb];
      idx.push(eRing[a], eRing[b], eRing[c], sRing[a], sRing[c], sRing[b]);
    }
  }

  const built = brepFromTriangles(pos, idx, { id: opId, maximumTriangles: 400_000 });
  const check = checkBrep(built, { strict: true });
  if (!check.valid) {
    throw new BrepError('GEOMETRY', `Production sweep produced invalid B-rep: ${check.issues[0] ?? 'unknown issue'}`);
  }
  const volumeMM3 = brepMassProperties(built, 1).volume;

  return {
    brep: built,
    operation: 'production-sweep',
    pathLengthMM,
    stationCount: ringCount,
    guideRailCount: guides.length,
    maxTwistStepDeg,
    minFoldOverMargin: Number.isFinite(minFoldOverMargin) ? minFoldOverMargin : 1,
    hasSelfIntersection,
    volumeMM3,
    check,
  };
}
