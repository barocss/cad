// Class-A Surface Repair & Continuity Matching (#3452) — Cubic Basis, Boundary Frames & Resampling.
import { evaluateSurface, surfaceDomain } from '../../core/math.js';
import { clamp, cross, dist, div3, dot, dotSub, len, neg, scale, sub, subScaled } from '../../core/vec3.js';
import { BrepError } from '../../brep/brep-core.js';
import type { Point, Surface } from '../../types.js';
import type {
  SrmBoundaryFrame,
  SrmSurfaceDerivs,
  SurfaceExtendAngleLaw,
  SurfaceRepairBoundaryEdge,
} from './types.js';

export const SRM_U_COUNT = 12;
export const SRM_STATIONS_U_12: readonly number[] = Object.freeze(
  Array.from({ length: SRM_U_COUNT }, (_, i) => i / (SRM_U_COUNT - 1)),
);
export const SRM_CUBIC_KNOTS_U_12: readonly number[] = Object.freeze([
  0, 0, 0, 0,
  1 / 9, 2 / 9, 3 / 9, 4 / 9, 5 / 9, 6 / 9, 7 / 9, 8 / 9,
  1, 1, 1, 1,
]);
export const SRM_CUBIC_KNOTS_6: readonly number[] = Object.freeze([
  0, 0, 0, 0, 1 / 3, 2 / 3, 1, 1, 1, 1,
]);
export const SRM_GREVILLE_6: readonly number[] = Object.freeze([0, 1 / 9, 1 / 3, 2 / 3, 8 / 9, 1]);
export const SRM_UNIT_WEIGHTS_12X6: readonly (readonly number[])[] = Object.freeze(
  Array.from({ length: SRM_U_COUNT }, () => Object.freeze([1, 1, 1, 1, 1, 1])),
);
export const SRM_CUBIC_KNOTS_7: readonly number[] = Object.freeze([
  0, 0, 0, 0, 0.25, 0.5, 0.75, 1, 1, 1, 1,
]);
export const SRM_UNIT_WEIGHTS_12X7: readonly (readonly number[])[] = Object.freeze(
  Array.from({ length: SRM_U_COUNT }, () => Object.freeze([1, 1, 1, 1, 1, 1, 1])),
);

export function srmInputError(detail: string): BrepError {
  return new BrepError('INPUT', `[INVALID_INPUT] Surface repair/match: ${detail}`);
}

export function srmUnitSafe(v: Point, fallback: Point = [0, 0, 1]): Point {
  const m = len(v);
  if (!Number.isFinite(m) || m <= 1e-12) return fallback;
  return div3(v, m);
}

export function srmEvalSurfaceDerivs(surface: Surface, uRaw: number, vRaw: number): SrmSurfaceDerivs {
  const dom = surfaceDomain(surface);
  const uMin = dom.u[0];
  const uMax = dom.u[1];
  const vMin = dom.v[0];
  const vMax = dom.v[1];
  const u = clamp(uRaw, uMin, uMax);
  const v = clamp(vRaw, vMin, vMax);
  const hu = Math.max((uMax - uMin) * 1e-4, 1e-7);
  const hv = Math.max((vMax - vMin) * 1e-4, 1e-7);
  const point = evaluateSurface(surface, u, v);

  let du: Point;
  if (u - hu >= uMin && u + hu <= uMax) {
    du = scale(sub(evaluateSurface(surface, u + hu, v), evaluateSurface(surface, u - hu, v)), 1 / (2 * hu));
  } else if (u + hu <= uMax) {
    du = scale(sub(evaluateSurface(surface, u + hu, v), point), 1 / hu);
  } else {
    du = scale(sub(point, evaluateSurface(surface, u - hu, v)), 1 / hu);
  }

  let dv: Point;
  if (v - hv >= vMin && v + hv <= vMax) {
    dv = scale(sub(evaluateSurface(surface, u, v + hv), evaluateSurface(surface, u, v - hv)), 1 / (2 * hv));
  } else if (v + hv <= vMax) {
    dv = scale(sub(evaluateSurface(surface, u, v + hv), point), 1 / hv);
  } else {
    dv = scale(sub(point, evaluateSurface(surface, u, v - hv)), 1 / hv);
  }

  return { point, du, dv };
}

export function srmCubicBasis(knots: readonly number[], count: number, idx: number, tRaw: number): number {
  const t = clamp(tRaw, 0, 1);
  if (t <= 0) return idx === 0 ? 1 : 0;
  if (t >= 1) return idx === count - 1 ? 1 : 0;
  const spans = knots.length - 1;
  const N = new Array<number>(spans).fill(0);
  for (let i = 0; i < spans; i++) {
    if (t >= knots[i] && t < knots[i + 1]) N[i] = 1;
  }
  for (let p = 1; p <= 3; p++) {
    for (let i = 0; i < spans - p; i++) {
      const d1 = knots[i + p] - knots[i];
      const d2 = knots[i + p + 1] - knots[i + 1];
      const left = d1 > 1e-12 ? ((t - knots[i]) / d1) * N[i] : 0;
      const right = d2 > 1e-12 ? ((knots[i + p + 1] - t) / d2) * N[i + 1] : 0;
      N[i] = left + right;
    }
  }
  return N[idx] ?? 0;
}

export function srmSolveLinear(A: readonly (readonly number[])[], b: readonly number[]): number[] {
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

export function srmFitPointsToCubic(
  samples: readonly Point[],
  stations: readonly number[],
  knots: readonly number[],
): Point[] {
  const count = samples.length;
  const M: number[][] = stations.map((s) => {
    const row: number[] = [];
    for (let i = 0; i < count; i++) row.push(srmCubicBasis(knots, count, i, s));
    return row;
  });
  const cx = srmSolveLinear(M, samples.map((p) => p[0]));
  const cy = srmSolveLinear(M, samples.map((p) => p[1]));
  const cz = srmSolveLinear(M, samples.map((p) => p[2]));
  const ctrl: Point[] = [];
  for (let i = 0; i < count; i++) ctrl.push([cx[i], cy[i], cz[i]]);
  ctrl[0] = [samples[0][0], samples[0][1], samples[0][2]];
  ctrl[count - 1] = [samples[count - 1][0], samples[count - 1][1], samples[count - 1][2]];
  return ctrl;
}

export function srmEdgeToUV(
  surface: Surface,
  edge: SurfaceRepairBoundaryEdge,
  s: number,
  inwardOffset: number,
): readonly [number, number] {
  const dom = surfaceDomain(surface);
  const du = dom.u[1] - dom.u[0];
  const dv = dom.v[1] - dom.v[0];
  const sc = clamp(s, 0, 1);
  const off = clamp(inwardOffset, 0, 1);
  if (edge === 'vMin') return [dom.u[0] + sc * du, dom.v[0] + off * dv];
  if (edge === 'vMax') return [dom.u[0] + sc * du, dom.v[1] - off * dv];
  if (edge === 'uMin') return [dom.u[0] + off * du, dom.v[0] + sc * dv];
  return [dom.u[1] - off * du, dom.v[0] + sc * dv];
}

export function srmEvaluateBoundaryFrame(
  surface: Surface,
  edge: SurfaceRepairBoundaryEdge,
  s: number,
  reversedAlongEdge = false,
): SrmBoundaryFrame {
  const sEval = reversedAlongEdge ? 1 - s : s;
  const [u0, v0] = srmEdgeToUV(surface, edge, sEval, 0);
  const d0 = srmEvalSurfaceDerivs(surface, u0, v0);
  const normal = srmUnitSafe(cross(d0.du, d0.dv), [0, 0, 1]);

  let edgeTanRaw: Point;
  let outTanRaw: Point;
  if (edge === 'vMin') {
    edgeTanRaw = d0.du;
    outTanRaw = neg(d0.dv);
  } else if (edge === 'vMax') {
    edgeTanRaw = d0.du;
    outTanRaw = d0.dv;
  } else if (edge === 'uMin') {
    edgeTanRaw = d0.dv;
    outTanRaw = neg(d0.du);
  } else {
    edgeTanRaw = d0.dv;
    outTanRaw = d0.du;
  }
  if (reversedAlongEdge) edgeTanRaw = neg(edgeTanRaw);

  const edgeTangent = srmUnitSafe(edgeTanRaw, [1, 0, 0]);
  const outProj = subScaled(outTanRaw, normal, dot(outTanRaw, normal));
  const outwardTangent = srmUnitSafe(outProj, srmUnitSafe(cross(normal, edgeTangent), [0, 1, 0]));

  const h = 0.015;
  const [u1, v1] = srmEdgeToUV(surface, edge, sEval, h);
  const [u2, v2] = srmEdgeToUV(surface, edge, sEval, 2 * h);
  const [u3, v3] = srmEdgeToUV(surface, edge, sEval, 3 * h);
  const p0 = d0.point;
  const p1 = evaluateSurface(surface, u1, v1);
  const p2 = evaluateSurface(surface, u2, v2);
  const p3 = evaluateSurface(surface, u3, v3);

  const d1 = dist(p0, p1);
  const d2 = dist(p1, p2);
  const d3 = dist(p2, p3);
  let kappa0 = 0;
  let dKappaOut = 0;
  if (d1 > 1e-7 && d2 > 1e-7) {
    const s1 = d1;
    const s2 = d1 + d2;
    const s3 = d1 + d2 + d3;
    const z1 = dotSub(p1, p0, normal);
    const z2 = dotSub(p2, p0, normal);
    const denom = s1 * s1 * s2 * s2 * (s2 - s1);
    if (Math.abs(denom) > 1e-18) {
      const a = (z1 * s2 * s2 * s2 - z2 * s1 * s1 * s1) / denom;
      const b = (z2 * s1 * s1 - z1 * s2 * s2) / denom;
      kappa0 = 2 * a;
      dKappaOut = -6 * b;
      if (d3 > 1e-7 && s3 > s2) {
        const z3 = dotSub(p3, p0, normal);
        const z3Pred = a * s3 * s3 + b * s3 * s3 * s3;
        if (Math.abs(z3 - z3Pred) > 0.05 * (Math.abs(z3) + 1e-4)) {
          const y1 = z1 / (s1 * s1);
          const y2 = z2 / (s2 * s2);
          const y3 = z3 / (s3 * s3);
          const d12 = (y2 - y1) / (s2 - s1);
          const d23 = (y3 - y2) / (s3 - s2);
          if (Math.abs(s3 - s1) > 1e-12) {
            const c4 = (d23 - d12) / (s3 - s1);
            const aFit = y1 - d12 * s1 + c4 * s1 * s2;
            const bFit = d12 - c4 * (s1 + s2);
            kappa0 = 2 * aFit;
            dKappaOut = -6 * bFit;
          } else {
            const kA = 2 * y1;
            const kB = 2 * y2;
            kappa0 = kA;
            dKappaOut = -3 * ((kB - kA) / (s2 - s1));
          }
        }
      }
    }
  }

  return {
    point: p0,
    edgeTangent,
    outwardTangent,
    normal,
    transverseCurvature: Number.isFinite(kappa0) ? kappa0 : 0,
    transverseCurvatureRate: Number.isFinite(dKappaOut) ? dKappaOut : 0,
  };
}

export function srmEvaluateAngleLawDeg(law: SurfaceExtendAngleLaw | undefined, sRaw: number): number {
  const s = clamp(sRaw, 0, 1);
  if (!law) return 0;
  if (law.kind === 'constant') return law.angleDeg;
  if (law.kind === 'linear') {
    return law.startAngleDeg + (law.endAngleDeg - law.startAngleDeg) * s;
  }
  if (law.kind === 'smoothstep') {
    const t = s * s * (3 - 2 * s);
    return law.startAngleDeg + (law.endAngleDeg - law.startAngleDeg) * t;
  }
  if (law.kind === 'cubic') {
    const [a0, a1, a2, a3] = law.controlAnglesDeg;
    const u = 1 - s;
    return u * u * u * a0 + 3 * s * u * u * a1 + 3 * s * s * u * a2 + s * s * s * a3;
  }
  const val = law.evaluateDeg(s);
  if (!Number.isFinite(val)) {
    throw srmInputError('custom angleLaw.evaluateDeg returned a non-finite angle');
  }
  return val;
}

export function srmResampleSurfaceToCanonical12x7(
  surface: Surface,
  edge: SurfaceRepairBoundaryEdge,
): Point[][] {
  const stationsU = SRM_STATIONS_U_12;
  const stationsV = [0, 1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6, 1];
  const gridPts: Point[][] = Array.from({ length: SRM_U_COUNT }, () => new Array<Point>(7));

  for (let i = 0; i < SRM_U_COUNT; i++) {
    for (let j = 0; j < 7; j++) {
      const [u, v] = srmEdgeToUV(surface, edge, stationsU[i], stationsV[j]);
      gridPts[i][j] = evaluateSurface(surface, u, v);
    }
  }

  const midCols: Point[][] = [];
  for (let i = 0; i < SRM_U_COUNT; i++) {
    midCols.push(srmFitPointsToCubic(gridPts[i], stationsV, SRM_CUBIC_KNOTS_7));
  }

  const Q: Point[][] = Array.from({ length: SRM_U_COUNT }, () => new Array<Point>(7));
  for (let j = 0; j < 7; j++) {
    const rowSamples = midCols.map((col) => col[j]);
    const rowCtrl = srmFitPointsToCubic(rowSamples, stationsU, SRM_CUBIC_KNOTS_U_12);
    for (let i = 0; i < SRM_U_COUNT; i++) Q[i][j] = rowCtrl[i];
  }
  return Q;
}
