import type { DocPlane, SweepCurvePath } from '@barocss/cad-model/doc';
import {
  cross3,
  dot3,
  normalize3,
  projectSketchPointTo3D,
} from './parseHelpers.js';
import type { BuiltSplineSpec, SketchRecord } from './types.js';
import { buildSplineFromPoints2D } from './sketchBuilders.js';

export function resolveImplicitOpenSpline(sk: SketchRecord): BuiltSplineSpec | null {
  if (sk.isPath || sk.splineClosedExplicit || sk.splineEndpointsCoincident) return null;
  if (!sk.splinePoints || sk.splinePoints.length < 2) return null;
  const prof = sk.profileNode;
  if (
    prof.profile !== 'loop' ||
    prof.holes?.length ||
    prof.regions?.length ||
    prof.segments.length !== sk.splinePoints.length ||
    !prof.segments.every((s) => s.kind === 'nurbs')
  ) {
    return null;
  }
  return buildSplineFromPoints2D(sk.splinePoints, false, sk.plane, false, false);
}

/**
 * Solves a periodic C2 uniform cubic B-spline through `m` closed 3D stations (`3 <= m <= 8`)
 * and clamps its endpoints to `[0, 0, 0, 0, 1, 2, ..., m - 1, m, m, m, m]` via exact Boehm knot
 * insertion so position, velocity, and acceleration match across all interior joins and the seam.
 */
export function insertUniformCubicKnotOnce(
  U: readonly number[],
  P: readonly [number, number, number][],
  uIns: number,
  p: number,
): { U: number[]; P: [number, number, number][] } {
  let k = -1;
  for (let j = 0; j < U.length - 1; j++) {
    if (U[j] <= uIns && uIns < U[j + 1]) {
      k = j;
      break;
    }
  }
  const nextP: [number, number, number][] = [];
  for (let i = 0; i <= P.length; i++) {
    if (i <= k - p) {
      nextP.push([...P[i]]);
    } else if (i <= k) {
      const alpha = (uIns - U[i]) / (U[i + p] - U[i]);
      const a = P[i - 1];
      const b = P[i];
      nextP.push([
        (1 - alpha) * a[0] + alpha * b[0],
        (1 - alpha) * a[1] + alpha * b[1],
        (1 - alpha) * a[2] + alpha * b[2],
      ]);
    } else {
      nextP.push([...P[i - 1]]);
    }
  }
  return { U: [...U.slice(0, k + 1), uIns, ...U.slice(k + 1)], P: nextP };
}

function projectToCircleOrEllipseAngleFrame(
  pt: readonly [number, number, number],
  center3D: readonly [number, number, number],
  xUnit: readonly [number, number, number],
  yUnit: readonly [number, number, number],
  src: Extract<ClosedSmoothSketchSource, { kind: 'circle' | 'ellipse' }>,
): [number, number] {
  const rel: [number, number, number] = [pt[0] - center3D[0], pt[1] - center3D[1], pt[2] - center3D[2]];
  const lx = dot3(rel, xUnit);
  const ly = dot3(rel, yUnit);
  if (src.kind === 'circle') return [lx, ly];
  const det = src.ux * src.vy - src.uy * src.vx;
  if (Math.abs(det) <= 1e-9) return [lx, ly];
  return [(lx * src.vy - ly * src.vx) / det, (src.ux * ly - src.uy * lx) / det];
}

export function buildPeriodicC2CubicSweepPath(
  points3D: readonly (readonly [number, number, number])[],
): SweepCurvePath {
  const m = points3D.length;
  if (m < 3 || m > 8) {
    throw new Error(`Periodic C2 cubic sweep path requires 3..8 stations, got ${m}`);
  }
  const A: number[][] = Array.from({ length: m }, () => new Array(m).fill(0));
  const B: [number, number, number][] = points3D.map((p) => [p[0], p[1], p[2]]);
  for (let i = 0; i < m; i++) {
    A[i][(i - 1 + m) % m] += 1 / 6;
    A[i][i] += 4 / 6;
    A[i][(i + 1) % m] += 1 / 6;
  }
  for (let col = 0; col < m; col++) {
    let piv = col;
    for (let r = col + 1; r < m; r++) {
      if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    }
    if (piv !== col) {
      [A[col], A[piv]] = [A[piv], A[col]];
      [B[col], B[piv]] = [B[piv], B[col]];
    }
    const diag = A[col][col];
    for (let j = col; j < m; j++) A[col][j] /= diag;
    B[col][0] /= diag;
    B[col][1] /= diag;
    B[col][2] /= diag;
    for (let r = 0; r < m; r++) {
      if (r === col) continue;
      const f = A[r][col];
      if (f === 0) continue;
      for (let j = col; j < m; j++) A[r][j] -= f * A[col][j];
      B[r][0] -= f * B[col][0];
      B[r][1] -= f * B[col][1];
      B[r][2] -= f * B[col][2];
    }
  }

  const p = 3;
  let U: number[] = [];
  for (let k = -3; k <= m + 4; k++) U.push(k);
  let P: [number, number, number][] = [];
  for (let k = 0; k < m + 4; k++) {
    const d = B[(k - 1 + m) % m];
    P.push([d[0], d[1], d[2]]);
  }
  for (const uIns of [0, 0, 0, m, m, m]) {
    const step = insertUniformCubicKnotOnce(U, P, uIns, p);
    U = step.U;
    P = step.P;
  }

  const i0 = U.indexOf(0);
  const im = U.lastIndexOf(m);
  const knots = U.slice(i0, im + 1);
  const controlPoints = P.slice(i0, im - p).map((c) => [c[0], c[1], c[2]] as [number, number, number]);
  controlPoints[controlPoints.length - 1] = [controlPoints[0][0], controlPoints[0][1], controlPoints[0][2]];
  return {
    degree: 3,
    knots,
    controlPoints,
    weights: controlPoints.map(() => 1),
  };
}

type ClosedSmoothSketchSource =
  | { readonly kind: 'exact-c2'; readonly path: SweepCurvePath; readonly spanCount: number }
  | { readonly kind: 'circle'; readonly cx: number; readonly cy: number; readonly r: number; readonly plane: DocPlane }
  | {
      readonly kind: 'ellipse';
      readonly cx: number;
      readonly cy: number;
      readonly ux: number;
      readonly uy: number;
      readonly vx: number;
      readonly vy: number;
      readonly plane: DocPlane;
    }
  | {
      readonly kind: 'points';
      readonly points3D: readonly [number, number, number][];
      readonly cubicLoop?: {
        readonly plane: DocPlane;
        readonly spans: readonly (readonly [readonly [number, number], readonly [number, number], readonly [number, number], readonly [number, number]])[];
      };
    };

export function detectClosedSmoothSketchSource(sk: SketchRecord, pathId: string): ClosedSmoothSketchSource | null {
  if (sk.splineSweepPath) {
    const p = sk.splineSweepPath;
    const first = p.controlPoints[0];
    const last = p.controlPoints[p.controlPoints.length - 1];
    const uniqueKnots = [...new Set(p.knots)];
    const spanCount = uniqueKnots.length - 1;
    if (
      p.degree === 3 &&
      spanCount >= 2 &&
      spanCount <= 8 &&
      p.weights.length === p.controlPoints.length &&
      p.weights.every((w) => Math.abs(w - p.weights[0]) <= 1e-12) &&
      first &&
      last &&
      Math.hypot(last[0] - first[0], last[1] - first[1], last[2] - first[2]) <= 1e-7
    ) {
      const cp = p.controlPoints.map((c) => [c[0], c[1], c[2]] as [number, number, number]);
      cp[cp.length - 1] = [cp[0][0], cp[0][1], cp[0][2]];
      return {
        kind: 'exact-c2',
        path: { degree: 3, knots: [...p.knots], controlPoints: cp, weights: cp.map(() => 1) },
        spanCount,
      };
    }
    return null;
  }

  const prof = sk.profileNode;
  if (prof.holes?.length) {
    throw new Error(`sweep path "${pathId}" cannot contain inner holes; use a single closed or open path loop`);
  }
  if (prof.profile === 'circle') {
    const cx = Number(prof.center[0]);
    const cy = Number(prof.center[1]);
    const r = Number(prof.radius);
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(r) || r <= 1e-6) {
      throw new Error(`sweep path "${pathId}" circle must have finite center and positive radius`);
    }
    return { kind: 'circle', cx, cy, r, plane: sk.plane };
  }

  if (!sk.isPath && resolveImplicitOpenSpline(sk) === null && sk.splinePoints && sk.splinePoints.length >= 3) {
    const pts3 = sk.splinePoints.map((p) => projectSketchPointTo3D(p, sk.plane));
    const cubicSpans =
      prof.profile === 'loop' &&
      prof.segments.length >= 3 &&
      prof.segments.every((s) => s.kind === 'nurbs' && s.degree === 3 && s.controlPoints.length === 4)
        ? prof.segments.map((s) => {
            const ns = s as Extract<typeof s, { kind: 'nurbs' }>;
            return [
              [Number(ns.controlPoints[0][0]), Number(ns.controlPoints[0][1])],
              [Number(ns.controlPoints[1][0]), Number(ns.controlPoints[1][1])],
              [Number(ns.controlPoints[2][0]), Number(ns.controlPoints[2][1])],
              [Number(ns.controlPoints[3][0]), Number(ns.controlPoints[3][1])],
            ] as const;
          })
        : undefined;
    return {
      kind: 'points',
      points3D: pts3,
      ...(cubicSpans ? { cubicLoop: { plane: sk.plane, spans: cubicSpans } } : {}),
    };
  }

  if (
    prof.profile === 'loop' &&
    prof.closed !== false &&
    prof.segments.length === 4 &&
    prof.segments.every(
      (s) =>
        s.kind === 'nurbs' &&
        s.degree === 2 &&
        s.controlPoints.length === 3 &&
        s.weights !== undefined &&
        Math.abs(s.weights[1] - Math.SQRT1_2) < 1e-3,
    )
  ) {
    const segs = prof.segments as readonly Extract<(typeof prof.segments)[number], { kind: 'nurbs' }>[];
    const p0: [number, number] = [Number(segs[0].controlPoints[0][0]), Number(segs[0].controlPoints[0][1])];
    const p1: [number, number] = [Number(segs[1].controlPoints[0][0]), Number(segs[1].controlPoints[0][1])];
    const p2: [number, number] = [Number(segs[2].controlPoints[0][0]), Number(segs[2].controlPoints[0][1])];
    const cx = (p0[0] + p2[0]) / 2;
    const cy = (p0[1] + p2[1]) / 2;
    return {
      kind: 'ellipse',
      cx,
      cy,
      ux: p0[0] - cx,
      uy: p0[1] - cy,
      vx: p1[0] - cx,
      vy: p1[1] - cy,
      plane: sk.plane,
    };
  }

  if (sk.isPath && sk.pathSmooth && sk.pathPoints3D && sk.pathPoints3D.length >= 4) {
    const first = sk.pathPoints3D[0];
    const last = sk.pathPoints3D[sk.pathPoints3D.length - 1];
    if (Math.hypot(last[0] - first[0], last[1] - first[1], last[2] - first[2]) <= 1e-6) {
      return {
        kind: 'points',
        points3D: sk.pathPoints3D.slice(0, -1).map((p) => [p[0], p[1], p[2]] as [number, number, number]),
      };
    }
  }

  return null;
}

export function resampleClosedPointsToStations(
  src: Extract<ClosedSmoothSketchSource, { kind: 'points' }>,
  m: number,
): [number, number, number][] {
  if (src.points3D.length === m) {
    return src.points3D.map((p) => [p[0], p[1], p[2]]);
  }
  const dense: [number, number, number][] = [];
  if (src.cubicLoop && src.cubicLoop.spans.length >= 3) {
    const stepsPerSpan = 16;
    for (const [b0, b1, b2, b3] of src.cubicLoop.spans) {
      for (let s = 0; s < stepsPerSpan; s++) {
        const u = s / stepsPerSpan;
        const v = 1 - u;
        const x = v * v * v * b0[0] + 3 * v * v * u * b1[0] + 3 * v * u * u * b2[0] + u * u * u * b3[0];
        const y = v * v * v * b0[1] + 3 * v * v * u * b1[1] + 3 * v * u * u * b2[1] + u * u * u * b3[1];
        dense.push(projectSketchPointTo3D([x, y], src.cubicLoop.plane));
      }
    }
  } else {
    for (const p of src.points3D) dense.push([p[0], p[1], p[2]]);
  }
  dense.push([dense[0][0], dense[0][1], dense[0][2]]);
  const cum: number[] = [0];
  for (let i = 1; i < dense.length; i++) {
    const d = Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1], dense[i][2] - dense[i - 1][2]);
    cum.push(cum[i - 1] + d);
  }
  const total = cum[cum.length - 1];
  const out: [number, number, number][] = [[dense[0][0], dense[0][1], dense[0][2]]];
  let cursor = 0;
  for (let k = 1; k < m; k++) {
    const target = (total * k) / m;
    while (cursor + 1 < cum.length - 1 && cum[cursor + 1] < target) cursor++;
    const segLen = cum[cursor + 1] - cum[cursor];
    const t = segLen > 1e-12 ? (target - cum[cursor]) / segLen : 0;
    const a = dense[cursor];
    const b = dense[cursor + 1];
    out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])]);
  }
  return out;
}

export function sampleCircleOrEllipseStations(
  src: Extract<ClosedSmoothSketchSource, { kind: 'circle' | 'ellipse' }>,
  m: number,
  companionStations?: readonly [number, number, number][],
): [number, number, number][] {
  let theta0 = 0;
  let dirSign = 1;
  if (companionStations && companionStations.length >= 2) {
    const nUnit = normalize3(src.plane.normal);
    const xUnit = normalize3(src.plane.xAxis);
    const yUnit = cross3(nUnit, xUnit);
    const center3D = projectSketchPointTo3D([src.cx, src.cy], src.plane);
    const [ax0, ay0] = projectToCircleOrEllipseAngleFrame(companionStations[0], center3D, xUnit, yUnit, src);
    const [ax1, ay1] = projectToCircleOrEllipseAngleFrame(companionStations[1], center3D, xUnit, yUnit, src);
    if (Math.hypot(ax0, ay0) > 1e-6 && Math.hypot(ax1, ay1) > 1e-6) {
      theta0 = Math.atan2(ay0, ax0);
      const dTheta = Math.atan2(ax0 * ay1 - ay0 * ax1, ax0 * ax1 + ay0 * ay1);
      if (dTheta < -1e-6) dirSign = -1;
    }
  }
  const out: [number, number, number][] = [];
  for (let k = 0; k < m; k++) {
    const ang = theta0 + dirSign * ((2 * Math.PI * k) / m);
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const pt2: [number, number] =
      src.kind === 'circle'
        ? [src.cx + src.r * c, src.cy + src.r * s]
        : [src.cx + src.ux * c + src.vx * s, src.cy + src.uy * c + src.vy * s];
    out.push(projectSketchPointTo3D(pt2, src.plane));
  }
  return out;
}

