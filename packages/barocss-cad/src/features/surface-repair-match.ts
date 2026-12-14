// Class-A Surface Repair & Continuity Matching (#3452):
// - `untrimFace`: restores underlying analytic/NURBS surface patch and selectively keeps/removes
//   interior hole trim loops, verified via strict `checkBrep` and `analyzeSurfaceCurvature`.
// - `extendSurfaceG2OrLawAngle`: curvature-continuous (G2) and law-angle (theta(s)) ruled/ribbon
//   surface extension, sewn cleanly to the source surface with `checkEdgeContinuity` verification.
// - `matchSurfaceContinuity`: G1 / G2 / G3 NURBS control-point row alignment against a target
//   surface edge while optionally preserving opposite-end continuity.

import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain } from '../core/math.js';
import { add, cross, dist, dot, len, scale, sub } from '../core/vec3.js';
import { extractSurfaceIsoCurve } from '../nurbs/surfaces/surface-isocurve.js';
import {
  BrepError, buildBrep, checkBrep,
  type AnalyticSurfaceKind, type Brep, type BrepCheckReport, type BrepFace,
  type BrepFaceInput, type BrepLoopInput,
} from '../brep/brep-core.js';
import {
  normalizeBrepEdgeNames,
  type BrepEdgeInput, type BrepVertexInput,
} from '../brep/freeform-surface-utils.js';
import {
  analyzeSurfaceCurvature, checkEdgeContinuity,
  type EdgeContinuityCheckResult, type SurfaceCurvatureAnalysisResult,
} from '../analysis/surface-diagnostics.js';
import type { Curve, Point, Surface } from '../types.js';

export type SurfaceRepairBoundaryEdge = 'uMin' | 'uMax' | 'vMin' | 'vMax';
export type UntrimFaceMode = 'all' | 'outer-only' | 'holes-only' | 'selected-holes';
export type SurfaceMatchContinuityOrder = 'G1' | 'G2' | 'G3';

export type SurfaceExtendAngleLaw =
  | { readonly kind: 'constant'; readonly angleDeg: number }
  | { readonly kind: 'linear'; readonly startAngleDeg: number; readonly endAngleDeg: number }
  | { readonly kind: 'smoothstep'; readonly startAngleDeg: number; readonly endAngleDeg: number }
  | { readonly kind: 'cubic'; readonly controlAnglesDeg: readonly [number, number, number, number] }
  | { readonly kind: 'custom'; readonly evaluateDeg: (s: number) => number };

export interface UntrimFaceOptions {
  readonly id?: string;
  readonly brep: Brep;
  /** Target face id or name inside `brep`. */
  readonly faceId: string;
  /**
   * Untrim strategy:
   * - `'all'` (default): restore full underlying parametric surface domain and remove all holes.
   * - `'outer-only'`: restore outer boundary to full domain while keeping interior holes (filtered by `keepHoleIndices`).
   * - `'holes-only'`: preserve outer trim boundary and remove all interior holes.
   * - `'selected-holes'`: preserve outer trim boundary and selectively keep/remove interior holes.
   */
  readonly mode?: UntrimFaceMode;
  /** 0-based interior hole indices to keep (used with `'selected-holes'` or `'outer-only'`). */
  readonly keepHoleIndices?: readonly number[];
  /** 0-based interior hole indices to remove (used with `'selected-holes'` when `keepHoleIndices` is omitted). */
  readonly removeHoleIndices?: readonly number[];
  readonly tolerance?: number;
}

export interface UntrimFaceResult {
  readonly brep: Brep;
  readonly faceId: string;
  readonly mode: UntrimFaceMode;
  readonly surface: Surface;
  readonly analyticKind?: AnalyticSurfaceKind;
  readonly restoredOuterDomain: boolean;
  readonly removedHoleCount: number;
  readonly keptHoleCount: number;
  readonly strictCheck: BrepCheckReport;
  readonly curvature: SurfaceCurvatureAnalysisResult;
}

export interface ExtendSurfaceG2OrLawAngleOptions {
  readonly id?: string;
  readonly surface: Surface;
  readonly edge: SurfaceRepairBoundaryEdge;
  /** Extension length in mm (> 0). */
  readonly distance: number;
  /** `'g2'` for curvature-continuous extension; `'law-angle'` for ruled/ribbon extension at angle theta(s). */
  readonly mode: 'g2' | 'law-angle';
  /** Angle law (required when `mode === 'law-angle'`, defaults to 0 deg). */
  readonly angleLaw?: SurfaceExtendAngleLaw;
  /** Sew extension surface with source surface into a single B-Rep sheet (default: true). */
  readonly sewWithSource?: boolean;
  readonly tolerance?: number;
}

export interface ExtendSurfaceG2OrLawAngleResult {
  readonly mode: 'g2' | 'law-angle';
  readonly edge: SurfaceRepairBoundaryEdge;
  readonly distanceMM: number;
  readonly extensionSurface: Surface;
  readonly brep: Brep;
  readonly strictCheck: BrepCheckReport;
  readonly seamContinuity: EdgeContinuityCheckResult | null;
  readonly extensionCurvature: SurfaceCurvatureAnalysisResult;
  /** Sampled departure angles (deg) at s = 0, 0.25, 0.5, 0.75, 1 relative to source tangent plane. */
  readonly sampledAnglesDeg: readonly number[];
}

export interface MatchSurfaceContinuityOptions {
  readonly id?: string;
  readonly sourceSurface: Surface;
  readonly sourceEdge: SurfaceRepairBoundaryEdge;
  readonly targetSurface: Surface;
  readonly targetEdge: SurfaceRepairBoundaryEdge;
  readonly continuity: SurfaceMatchContinuityOrder;
  /** Preserve opposite boundary position/tangent/curvature (default: true). */
  readonly preserveOppositeEnd?: boolean;
  /** Automatically orient target edge parameter direction to match source edge endpoints (default: true). */
  readonly autoOrient?: boolean;
  /** Sew matched surface with target surface into a strict B-Rep sheet (default: true). */
  readonly sewResult?: boolean;
  readonly tolerance?: number;
}

export interface MatchSurfaceContinuityResult {
  readonly continuity: SurfaceMatchContinuityOrder;
  readonly matchedSurface: Surface;
  readonly brep: Brep;
  readonly strictCheck: BrepCheckReport;
  readonly seamContinuity: EdgeContinuityCheckResult | null;
  readonly matchedCurvature: SurfaceCurvatureAnalysisResult;
  /** Maximum transverse curvature-rate (dKappa/ds, 1/mm^2) jump across the matched seam. */
  readonly maxCurvatureRateJumpPerMM2: number;
}

interface SrmBoundaryFrame {
  readonly point: Point;
  readonly edgeTangent: Point;
  readonly outwardTangent: Point;
  readonly normal: Point;
  readonly transverseCurvature: number;
  readonly transverseCurvatureRate: number;
}

interface SrmSurfaceDerivs {
  readonly point: Point;
  readonly du: Point;
  readonly dv: Point;
}

const SRM_U_COUNT = 12;
const SRM_STATIONS_U_12: readonly number[] = Object.freeze(
  Array.from({ length: SRM_U_COUNT }, (_, i) => i / (SRM_U_COUNT - 1)),
);
const SRM_CUBIC_KNOTS_U_12: readonly number[] = Object.freeze([
  0, 0, 0, 0,
  1 / 9, 2 / 9, 3 / 9, 4 / 9, 5 / 9, 6 / 9, 7 / 9, 8 / 9,
  1, 1, 1, 1,
]);
const SRM_CUBIC_KNOTS_6: readonly number[] = Object.freeze([
  0, 0, 0, 0, 1 / 3, 2 / 3, 1, 1, 1, 1,
]);
const SRM_GREVILLE_6: readonly number[] = Object.freeze([0, 1 / 9, 1 / 3, 2 / 3, 8 / 9, 1]);
const SRM_UNIT_WEIGHTS_12X6: readonly (readonly number[])[] = Object.freeze(
  Array.from({ length: SRM_U_COUNT }, () => Object.freeze([1, 1, 1, 1, 1, 1])),
);

const SRM_CUBIC_KNOTS_7: readonly number[] = Object.freeze([
  0, 0, 0, 0, 0.25, 0.5, 0.75, 1, 1, 1, 1,
]);
const SRM_UNIT_WEIGHTS_12X7: readonly (readonly number[])[] = Object.freeze(
  Array.from({ length: SRM_U_COUNT }, () => Object.freeze([1, 1, 1, 1, 1, 1, 1])),
);

function srmInputError(detail: string): BrepError {
  return new BrepError('INPUT', `[INVALID_INPUT] Surface repair/match: ${detail}`);
}

function srmUnitSafe(v: Point, fallback: Point = [0, 0, 1]): Point {
  const m = len(v);
  if (!Number.isFinite(m) || m <= 1e-12) return fallback;
  return [v[0] / m, v[1] / m, v[2] / m];
}

function srmEvalSurfaceDerivs(surface: Surface, uRaw: number, vRaw: number): SrmSurfaceDerivs {
  const dom = surfaceDomain(surface);
  const uMin = dom.u[0];
  const uMax = dom.u[1];
  const vMin = dom.v[0];
  const vMax = dom.v[1];
  const u = Math.max(uMin, Math.min(uMax, uRaw));
  const v = Math.max(vMin, Math.min(vMax, vRaw));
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

function srmCubicBasis(knots: readonly number[], count: number, idx: number, tRaw: number): number {
  const t = Math.max(0, Math.min(1, tRaw));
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

function srmSolveLinear(A: readonly (readonly number[])[], b: readonly number[]): number[] {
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

function srmFitPointsToCubic(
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

function srmEdgeToUV(
  surface: Surface,
  edge: SurfaceRepairBoundaryEdge,
  s: number,
  inwardOffset: number,
): readonly [number, number] {
  const dom = surfaceDomain(surface);
  const du = dom.u[1] - dom.u[0];
  const dv = dom.v[1] - dom.v[0];
  const sc = Math.max(0, Math.min(1, s));
  const off = Math.max(0, Math.min(1, inwardOffset));
  if (edge === 'vMin') return [dom.u[0] + sc * du, dom.v[0] + off * dv];
  if (edge === 'vMax') return [dom.u[0] + sc * du, dom.v[1] - off * dv];
  if (edge === 'uMin') return [dom.u[0] + off * du, dom.v[0] + sc * dv];
  return [dom.u[1] - off * du, dom.v[0] + sc * dv];
}

function srmEvaluateBoundaryFrame(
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
    outTanRaw = scale(d0.dv, -1);
  } else if (edge === 'vMax') {
    edgeTanRaw = d0.du;
    outTanRaw = d0.dv;
  } else if (edge === 'uMin') {
    edgeTanRaw = d0.dv;
    outTanRaw = scale(d0.du, -1);
  } else {
    edgeTanRaw = d0.dv;
    outTanRaw = d0.du;
  }
  if (reversedAlongEdge) edgeTanRaw = scale(edgeTanRaw, -1);

  const edgeTangent = srmUnitSafe(edgeTanRaw, [1, 0, 0]);
  const outProj = sub(outTanRaw, scale(normal, dot(outTanRaw, normal)));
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
    const z1 = dot(sub(p1, p0), normal);
    const z2 = dot(sub(p2, p0), normal);
    const denom = s1 * s1 * s2 * s2 * (s2 - s1);
    if (Math.abs(denom) > 1e-18) {
      const a = (z1 * s2 * s2 * s2 - z2 * s1 * s1 * s1) / denom;
      const b = (z2 * s1 * s1 - z1 * s2 * s2) / denom;
      kappa0 = 2 * a;
      dKappaOut = -6 * b;
      if (d3 > 1e-7 && s3 > s2) {
        const z3 = dot(sub(p3, p0), normal);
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

function srmEvaluateAngleLawDeg(law: SurfaceExtendAngleLaw | undefined, sRaw: number): number {
  const s = Math.max(0, Math.min(1, sRaw));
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

function srmCurvesMatch(a: Curve, b: Curve, tol: number): 'forward' | 'reversed' | null {
  const [a0, a1] = curveDomain(a);
  const [b0, b1] = curveDomain(b);
  const pa0 = evaluateCurve(a, a0);
  const pa1 = evaluateCurve(a, a1);
  const pb0 = evaluateCurve(b, b0);
  const pb1 = evaluateCurve(b, b1);
  const fwd = dist(pa0, pb0) <= tol && dist(pa1, pb1) <= tol;
  const rev = dist(pa0, pb1) <= tol && dist(pa1, pb0) <= tol;
  if (!fwd && !rev) return null;
  if (fwd) {
    let ok = true;
    for (let k = 1; k < 5; k++) {
      const f = k / 5;
      if (dist(evaluateCurve(a, a0 + (a1 - a0) * f), evaluateCurve(b, b0 + (b1 - b0) * f)) > tol * 6) {
        ok = false;
        break;
      }
    }
    if (ok) return 'forward';
  }
  if (rev) {
    let ok = true;
    for (let k = 1; k < 5; k++) {
      const f = k / 5;
      if (dist(evaluateCurve(a, a0 + (a1 - a0) * f), evaluateCurve(b, b1 - (b1 - b0) * f)) > tol * 6) {
        ok = false;
        break;
      }
    }
    if (ok) return 'reversed';
  }
  return null;
}

function srmSewOpenSheet(id: string, surfaces: readonly Surface[], tolerance: number): Brep {
  const vertices: BrepVertexInput[] = [];
  const edges: BrepEdgeInput[] = [];
  const faces: BrepFaceInput[] = [];

  const getOrAddVertex = (pt: Point): string => {
    for (let i = 0; i < vertices.length; i++) {
      if (dist(vertices[i].point, pt) <= tolerance) return vertices[i].id;
    }
    const vid = `${id}_v${vertices.length}`;
    vertices.push({ id: vid, point: [pt[0], pt[1], pt[2]], tolerance });
    return vid;
  };

  for (let fi = 0; fi < surfaces.length; fi++) {
    const surf = surfaces[fi];
    const dom = surfaceDomain(surf);
    const isoSpecs: readonly { readonly axis: 'u' | 'v'; readonly param: number; readonly rev: boolean }[] = [
      { axis: 'v', param: dom.v[0], rev: false },
      { axis: 'u', param: dom.u[1], rev: false },
      { axis: 'v', param: dom.v[1], rev: true },
      { axis: 'u', param: dom.u[0], rev: true },
    ];
    const uses: Array<{ readonly edge: string; readonly sense: 'forward' | 'reversed' }> = [];

    for (let si = 0; si < isoSpecs.length; si++) {
      const spec = isoSpecs[si];
      const iso = extractSurfaceIsoCurve(surf, {
        fixedAxis: spec.axis,
        parameter: spec.param,
        curveId: `${id}_f${fi}_iso${si}`,
      }).curve;
      const [t0, t1] = curveDomain(iso);
      const pStart = evaluateCurve(iso, t0);
      const pEnd = evaluateCurve(iso, t1);
      const pMid = evaluateCurve(iso, 0.5 * (t0 + t1));
      if (dist(pStart, pEnd) <= tolerance && dist(pStart, pMid) <= tolerance) continue;

      let matchedEdgeId: string | null = null;
      let matchedSense: 'forward' | 'reversed' = spec.rev ? 'reversed' : 'forward';
      for (let ei = 0; ei < edges.length; ei++) {
        const rel = srmCurvesMatch(iso, edges[ei].curve, tolerance * 4);
        if (rel) {
          matchedEdgeId = edges[ei].id;
          const sameDir = rel === 'forward';
          matchedSense = (spec.rev ? !sameDir : sameDir) ? 'forward' : 'reversed';
          break;
        }
      }

      if (matchedEdgeId) {
        uses.push({ edge: matchedEdgeId, sense: matchedSense });
      } else {
        const sv = getOrAddVertex(pStart);
        const ev = getOrAddVertex(pEnd);
        const eid = `${id}_e${edges.length}`;
        edges.push({ id: eid, curve: iso, vertices: [sv, ev], tolerance });
        uses.push({ edge: eid, sense: spec.rev ? 'reversed' : 'forward' });
      }
    }

    faces.push({
      id: `${id}_f${fi}`,
      surface: surf,
      sense: 'forward',
      loops: [{ kind: 'outer', uses }],
    });
  }

  const built = buildBrep({
    source: { family: 'surface-repair-match', id },
    vertices,
    edges,
    bodies: [{
      id: `${id}_sheet`,
      kind: 'sheet',
      shells: [{ id: `${id}_shell`, closed: false, faces }],
    }],
    tolerance,
  });
  normalizeBrepEdgeNames(built);
  return built;
}

function srmFindSharedSeamEdge(brep: Brep, faceIdA: string, faceIdB: string): string | null {
  const loopById = new Map(brep.loops.map((l) => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map((c) => [c.id, c]));
  const edgesForFace = (faceId: string): Set<string> => {
    const set = new Set<string>();
    const face = brep.faces.find((f) => f.id === faceId);
    if (!face) return set;
    for (let li = 0; li < face.loops.length; li++) {
      const loop = loopById.get(face.loops[li]);
      if (!loop) continue;
      for (let ci = 0; ci < loop.coedges.length; ci++) {
        const ce = coedgeById.get(loop.coedges[ci]);
        if (ce) set.add(ce.edge);
      }
    }
    return set;
  };
  const setA = edgesForFace(faceIdA);
  const setB = edgesForFace(faceIdB);
  for (const eid of setA) {
    if (setB.has(eid)) return eid;
  }
  return null;
}

function srmBuildFullDomainFaceBrep(
  id: string,
  face: BrepFace,
  keepInnerLoops: readonly (readonly { readonly curve: Curve; readonly sense: 'forward' | 'reversed' }[])[],
  tolerance: number,
): Brep {
  if (face.surface.kind !== 'surface') {
    throw srmInputError(`face "${face.id}" does not have a NURBS surface`);
  }
  const surf = face.surface;
  const dom = surfaceDomain(surf);
  const isoSpecs: readonly { readonly axis: 'u' | 'v'; readonly param: number; readonly rev: boolean }[] = [
    { axis: 'v', param: dom.v[0], rev: false },
    { axis: 'u', param: dom.u[1], rev: false },
    { axis: 'v', param: dom.v[1], rev: true },
    { axis: 'u', param: dom.u[0], rev: true },
  ];

  const vertices: BrepVertexInput[] = [];
  const edges: BrepEdgeInput[] = [];
  const outerUses: Array<{ readonly edge: string; readonly sense: 'forward' | 'reversed' }> = [];

  const getOrAddVertex = (pt: Point): string => {
    for (let i = 0; i < vertices.length; i++) {
      if (dist(vertices[i].point, pt) <= tolerance) return vertices[i].id;
    }
    const vid = `${id}_v${vertices.length}`;
    vertices.push({ id: vid, point: [pt[0], pt[1], pt[2]] });
    return vid;
  };

  for (let i = 0; i < isoSpecs.length; i++) {
    const spec = isoSpecs[i];
    const iso = extractSurfaceIsoCurve(surf, {
      fixedAxis: spec.axis,
      parameter: spec.param,
      curveId: `${id}_iso_${i}`,
    }).curve;
    const [t0, t1] = curveDomain(iso);
    const pStart = evaluateCurve(iso, t0);
    const pEnd = evaluateCurve(iso, t1);
    const pMid = evaluateCurve(iso, 0.5 * (t0 + t1));
    if (dist(pStart, pEnd) <= tolerance && dist(pStart, pMid) <= tolerance) {
      continue;
    }

    let matchedEdgeId: string | null = null;
    let matchedSense: 'forward' | 'reversed' = spec.rev ? 'reversed' : 'forward';
    for (let ei = 0; ei < edges.length; ei++) {
      const rel = srmCurvesMatch(iso, edges[ei].curve, tolerance * 4);
      if (rel) {
        matchedEdgeId = edges[ei].id;
        const sameDir = rel === 'forward';
        matchedSense = (spec.rev ? !sameDir : sameDir) ? 'forward' : 'reversed';
        break;
      }
    }

    if (matchedEdgeId) {
      outerUses.push({ edge: matchedEdgeId, sense: matchedSense });
    } else {
      const startV = getOrAddVertex(pStart);
      const endV = getOrAddVertex(pEnd);
      const eid = `${id}_outer_e${edges.length}`;
      edges.push({
        id: eid,
        curve: iso,
        vertices: [startV, endV],
        tolerance,
      });
      outerUses.push({ edge: eid, sense: spec.rev ? 'reversed' : 'forward' });
    }
  }

  const loops: BrepLoopInput[] = [{ kind: 'outer', uses: outerUses }];
  for (let li = 0; li < keepInnerLoops.length; li++) {
    const loopItems = keepInnerLoops[li];
    const uses: Array<{ readonly edge: string; readonly sense: 'forward' | 'reversed' }> = [];
    for (let ci = 0; ci < loopItems.length; ci++) {
      const item = loopItems[ci];
      const [t0, t1] = curveDomain(item.curve);
      const startV = getOrAddVertex(evaluateCurve(item.curve, t0));
      const endV = getOrAddVertex(evaluateCurve(item.curve, t1));
      const eid = `${id}_hole${li}_e${ci}`;
      edges.push({
        id: eid,
        curve: item.curve,
        vertices: [startV, endV],
        tolerance,
      });
      uses.push({ edge: eid, sense: item.sense });
    }
    if (uses.length > 0) {
      loops.push({ kind: 'inner', uses });
    }
  }

  const faceInput: BrepFaceInput = {
    id: face.id,
    ...(face.name ? { name: face.name } : {}),
    surface: surf,
    ...(face.analytic ? { analytic: face.analytic } : {}),
    sense: face.sense,
    loops,
  };

  const built = buildBrep({
    source: { family: "untrim-face", id },
    vertices,
    edges,
    bodies: [{
      id: `${id}_sheet`,
      kind: "sheet",
      shells: [{ id: `${id}_shell`, closed: false, faces: [faceInput] }],
    }],
    tolerance,
  });
  normalizeBrepEdgeNames(built);
  return built;
}

function srmBuildTrimmedFaceWithFilteredHoles(
  id: string,
  brep: Brep,
  face: BrepFace,
  keepHoleSet: ReadonlySet<number>,
  tolerance: number,
): Brep {
  const loopById = new Map(brep.loops.map((l) => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map((c) => [c.id, c]));
  const edgeById = new Map(brep.edges.map((e) => [e.id, e]));
  const vertexById = new Map(brep.vertices.map((v) => [v.id, v]));

  const usedVertexIds = new Set<string>();
  const usedEdgeIds = new Set<string>();
  const loops: BrepLoopInput[] = [];

  let innerIndex = 0;
  for (let li = 0; li < face.loops.length; li++) {
    const loop = loopById.get(face.loops[li]);
    if (!loop) continue;
    if (loop.kind === 'inner') {
      const keep = keepHoleSet.has(innerIndex);
      innerIndex++;
      if (!keep) continue;
    }
    const uses: Array<{ readonly edge: string; readonly sense: 'forward' | 'reversed' }> = [];
    for (let ci = 0; ci < loop.coedges.length; ci++) {
      const ce = coedgeById.get(loop.coedges[ci]);
      if (!ce) continue;
      usedEdgeIds.add(ce.edge);
      const e = edgeById.get(ce.edge);
      if (e) {
        usedVertexIds.add(e.vertices[0]);
        usedVertexIds.add(e.vertices[1]);
      }
      uses.push({ edge: ce.edge, sense: ce.sense });
    }
    if (uses.length > 0) {
      loops.push({ kind: loop.kind, uses });
    }
  }

  const vertices: BrepVertexInput[] = [];
  for (const vid of usedVertexIds) {
    const v = vertexById.get(vid);
    if (v) vertices.push({ id: v.id, point: [v.point[0], v.point[1], v.point[2]] });
  }

  const edges: BrepEdgeInput[] = [];
  for (const eid of usedEdgeIds) {
    const e = edgeById.get(eid);
    if (e) {
      edges.push({
        id: e.id,
        ...(e.name ? { name: e.name } : {}),
        curve: e.curve,
        vertices: [e.vertices[0], e.vertices[1]],
        ...(e.tolerance !== undefined ? { tolerance: e.tolerance } : {}),
      });
    }
  }

  const faceInput: BrepFaceInput = {
    id: face.id,
    ...(face.name ? { name: face.name } : {}),
    surface: face.surface,
    ...(face.analytic ? { analytic: face.analytic } : {}),
    sense: face.sense,
    loops,
  };

  const built = buildBrep({
    source: { family: "untrim-face", id },
    vertices,
    edges,
    bodies: [{
      id: `${id}_sheet`,
      kind: "sheet",
      shells: [{ id: `${id}_shell`, closed: false, faces: [faceInput] }],
    }],
    tolerance,
  });
  normalizeBrepEdgeNames(built);
  return built;
}

/**
 * Restores the underlying analytic/NURBS surface patch of a trimmed B-Rep face and selectively
 * keeps or removes interior hole trim loops.
 */
export function untrimFace(options: UntrimFaceOptions): UntrimFaceResult {
  if (!options || !options.brep) {
    throw srmInputError('brep is required');
  }
  const face =
    options.brep.faces.find((f) => f.id === options.faceId) ??
    options.brep.faces.find((f) => f.name === options.faceId);
  if (!face) {
    throw srmInputError(`face "${options.faceId}" not found in B-Rep`);
  }
  if (face.surface.kind !== 'surface') {
    throw srmInputError(`face "${face.id}" is faceted and has no underlying NURBS surface`);
  }

  const loopById = new Map(options.brep.loops.map((l) => [l.id, l]));
  const coedgeById = new Map(options.brep.coedges.map((c) => [c.id, c]));
  const edgeById = new Map(options.brep.edges.map((e) => [e.id, e]));
  const innerLoopObjs = face.loops
    .map((lid) => loopById.get(lid))
    .filter((l): l is NonNullable<typeof l> => l !== undefined && l.kind === 'inner');

  const mode: UntrimFaceMode = options.mode ?? 'all';
  const tolerance = options.tolerance ?? 1e-4;
  const id = options.id ?? `untrim_${face.id}`;
  const totalHoles = innerLoopObjs.length;

  const keepSet = new Set<number>();
  if (mode === 'all' || mode === 'holes-only') {
    // remove all holes
  } else if (mode === 'outer-only') {
    if (options.keepHoleIndices) {
      for (const idx of options.keepHoleIndices) {
        if (idx >= 0 && idx < totalHoles) keepSet.add(idx);
      }
    } else {
      for (let i = 0; i < totalHoles; i++) keepSet.add(i);
    }
  } else {
    if (options.keepHoleIndices) {
      for (const idx of options.keepHoleIndices) {
        if (idx >= 0 && idx < totalHoles) keepSet.add(idx);
      }
    } else if (options.removeHoleIndices) {
      const rem = new Set(options.removeHoleIndices);
      for (let i = 0; i < totalHoles; i++) {
        if (!rem.has(i)) keepSet.add(i);
      }
    } else {
      for (let i = 0; i < totalHoles; i++) keepSet.add(i);
    }
  }

  const restoreOuter = mode === 'all' || mode === 'outer-only';
  let resultBrep: Brep;
  if (restoreOuter) {
    const keepInnerItems: Array<Array<{ readonly curve: Curve; readonly sense: 'forward' | 'reversed' }>> = [];
    for (let i = 0; i < totalHoles; i++) {
      if (!keepSet.has(i)) continue;
      const loop = innerLoopObjs[i];
      const items: Array<{ readonly curve: Curve; readonly sense: 'forward' | 'reversed' }> = [];
      for (let ci = 0; ci < loop.coedges.length; ci++) {
        const ce = coedgeById.get(loop.coedges[ci]);
        if (!ce) continue;
        const e = edgeById.get(ce.edge);
        if (e) items.push({ curve: e.curve, sense: ce.sense });
      }
      keepInnerItems.push(items);
    }
    resultBrep = srmBuildFullDomainFaceBrep(id, face, keepInnerItems, tolerance);
  } else {
    resultBrep = srmBuildTrimmedFaceWithFilteredHoles(id, options.brep, face, keepSet, tolerance);
  }

  const strictCheck = checkBrep(resultBrep, { strict: true });
  const builtFaceId = resultBrep.faces[0].id;
  const curvature = analyzeSurfaceCurvature(resultBrep, builtFaceId, { samplesU: 8, samplesV: 8 });

  return {
    brep: resultBrep,
    faceId: builtFaceId,
    mode,
    surface: face.surface,
    analyticKind: face.analytic?.kind,
    restoredOuterDomain: restoreOuter,
    removedHoleCount: totalHoles - keepSet.size,
    keptHoleCount: keepSet.size,
    strictCheck,
    curvature,
  };
}

/**
 * Extends a NURBS surface along a chosen boundary edge using either:
 * - `mode: 'g2'`: curvature-continuous (G2) extension preserving boundary position, tangent, and
 *   transverse normal curvature (and continuing along the osculating circular arc when curved).
 * - `mode: 'law-angle'`: ruled/ribbon extension departing from the source surface tangent plane
 *   at a smoothly varying law angle theta(s) along the boundary edge.
 */
export function extendSurfaceG2OrLawAngle(
  options: ExtendSurfaceG2OrLawAngleOptions,
): ExtendSurfaceG2OrLawAngleResult {
  if (!options || !options.surface || options.surface.kind !== 'surface') {
    throw srmInputError('a valid NURBS surface is required');
  }
  if (!Number.isFinite(options.distance) || options.distance <= 1e-6) {
    throw srmInputError(`distance must be a positive finite number, got ${options.distance}`);
  }

  const id = options.id ?? `extend_${options.mode}`;
  const tolerance = options.tolerance ?? 1e-3;
  const L = options.distance;
  const stationsU = SRM_STATIONS_U_12;

  const frames: SrmBoundaryFrame[] = stationsU.map((s) =>
    srmEvaluateBoundaryFrame(options.surface, options.edge, s, false),
  );
  const boundaryCtrl = srmFitPointsToCubic(
    frames.map((f) => f.point),
    stationsU,
    SRM_CUBIC_KNOTS_U_12,
  );

  const Q: Point[][] = Array.from({ length: SRM_U_COUNT }, () => new Array<Point>(6));
  if (options.mode === 'law-angle') {
    const dirSamples: Point[] = stationsU.map((s, i) => {
      const f = frames[i];
      const angleDeg = srmEvaluateAngleLawDeg(options.angleLaw, s);
      const rad = (angleDeg * Math.PI) / 180;
      return add(scale(f.outwardTangent, Math.cos(rad)), scale(f.normal, Math.sin(rad)));
    });
    const dirCtrl = srmFitPointsToCubic(dirSamples, stationsU, SRM_CUBIC_KNOTS_U_12);
    for (let i = 0; i < SRM_U_COUNT; i++) {
      const p0 = boundaryCtrl[i];
      Q[i][0] = [p0[0], p0[1], p0[2]];
      for (let j = 1; j < 6; j++) {
        Q[i][j] = add(p0, scale(dirCtrl[i], SRM_GREVILLE_6[j] * L));
      }
    }
  } else {
    const rowSamples: Point[][] = Array.from({ length: 6 }, () => new Array<Point>(SRM_U_COUNT));
    const grevTail = [2 / 3, 8 / 9, 1];
    for (let i = 0; i < SRM_U_COUNT; i++) {
      const f = frames[i];
      const p0 = f.point;
      rowSamples[0][i] = [p0[0], p0[1], p0[2]];
      const kappa = f.transverseCurvature;
      rowSamples[1][i] = add(p0, scale(f.outwardTangent, L / 9));
      rowSamples[2][i] = add(
        add(p0, scale(f.outwardTangent, L / 3)),
        scale(f.normal, (kappa * L * L) / 27),
      );
      const absK = Math.abs(kappa);
      const useArc = absK > 1e-6 && absK * L < 1.2;
      for (let tIdx = 0; tIdx < 3; tIdx++) {
        const sLen = grevTail[tIdx] * L;
        if (useArc) {
          const R = 1 / absK;
          const sign = kappa >= 0 ? 1 : -1;
          const ang = sLen / R;
          const tComp = R * Math.sin(ang);
          const nComp = sign * R * (1 - Math.cos(ang));
          rowSamples[3 + tIdx][i] = add(add(p0, scale(f.outwardTangent, tComp)), scale(f.normal, nComp));
        } else {
          const nComp = 0.5 * kappa * sLen * sLen;
          rowSamples[3 + tIdx][i] = add(add(p0, scale(f.outwardTangent, sLen)), scale(f.normal, nComp));
        }
      }
    }
    for (let i = 0; i < SRM_U_COUNT; i++) {
      const p0 = boundaryCtrl[i];
      Q[i][0] = [p0[0], p0[1], p0[2]];
    }
    for (let j = 1; j < 6; j++) {
      const rowCtrl = srmFitPointsToCubic(rowSamples[j], stationsU, SRM_CUBIC_KNOTS_U_12);
      for (let i = 0; i < SRM_U_COUNT; i++) {
        Q[i][j] = rowCtrl[i];
      }
    }
  }

  const probeSurf: Surface = {
    kind: 'surface',
    id: `${id}_ext`,
    degreeU: 3,
    degreeV: 3,
    knotsU: [...SRM_CUBIC_KNOTS_U_12],
    knotsV: [...SRM_CUBIC_KNOTS_6],
    controlPoints: Q,
    weights: SRM_UNIT_WEIGHTS_12X6.map((r) => [...r]),
  };
  const midFrame = srmEvaluateBoundaryFrame(options.surface, options.edge, 0.5, false);
  let expectedN = midFrame.normal;
  if (options.mode === 'law-angle') {
    const midAngleRad = (srmEvaluateAngleLawDeg(options.angleLaw, 0.5) * Math.PI) / 180;
    expectedN = srmUnitSafe(
      add(
        scale(midFrame.normal, Math.cos(midAngleRad)),
        scale(midFrame.outwardTangent, -Math.sin(midAngleRad)),
      ),
      midFrame.normal,
    );
  }
  const testDeriv = srmEvalSurfaceDerivs(probeSurf, 0.5, 0.05);
  const extN = srmUnitSafe(cross(testDeriv.du, testDeriv.dv), expectedN);
  const flippedU = dot(extN, expectedN) < 0;
  const finalQ = flippedU ? [...Q].reverse() : Q;

  const extensionSurface: Surface = {
    kind: 'surface',
    id: `${id}_ext`,
    degreeU: 3,
    degreeV: 3,
    knotsU: [...SRM_CUBIC_KNOTS_U_12],
    knotsV: [...SRM_CUBIC_KNOTS_6],
    controlPoints: finalQ,
    weights: SRM_UNIT_WEIGHTS_12X6.map((r) => [...r]),
  };

  const sewWithSource = options.sewWithSource !== false;
  const surfacesToSew = sewWithSource ? [options.surface, extensionSurface] : [extensionSurface];
  const brep = srmSewOpenSheet(id, surfacesToSew, tolerance);

  const strictCheck = checkBrep(brep, { strict: true });
  let seamContinuity: EdgeContinuityCheckResult | null = null;
  if (sewWithSource && brep.faces.length >= 2) {
    const seamEdgeId = srmFindSharedSeamEdge(brep, brep.faces[0].id, brep.faces[1].id);
    if (seamEdgeId) {
      seamContinuity = checkEdgeContinuity(brep, seamEdgeId, {
        samples: 9,
        g0ToleranceMM: Math.max(tolerance, 1e-3),
        g1ToleranceDeg: 0.5,
        g2TolerancePerMM: 1e-2,
      });
    }
  }

  const extFaceId = sewWithSource && brep.faces.length >= 2 ? brep.faces[1].id : brep.faces[0].id;
  const extensionCurvature = analyzeSurfaceCurvature(brep, extFaceId, { samplesU: 8, samplesV: 8 });

  const angleStations = [0, 0.25, 0.5, 0.75, 1];
  const sampledAnglesDeg: number[] = [];
  for (let i = 0; i < angleStations.length; i++) {
    const s = angleStations[i];
    const srcFrame = srmEvaluateBoundaryFrame(options.surface, options.edge, s, false);
    const uExt = flippedU ? 1 - s : s;
    const dExt = srmEvalSurfaceDerivs(extensionSurface, uExt, 0);
    const dir = srmUnitSafe(dExt.dv, srcFrame.outwardTangent);
    const cosA = dot(dir, srcFrame.outwardTangent);
    const sinA = dot(dir, srcFrame.normal);
    sampledAnglesDeg.push((Math.atan2(sinA, cosA) * 180) / Math.PI);
  }

  return {
    mode: options.mode,
    edge: options.edge,
    distanceMM: L,
    extensionSurface,
    brep,
    strictCheck,
    seamContinuity,
    extensionCurvature,
    sampledAnglesDeg,
  };
}

function srmResampleSurfaceToCanonical12x7(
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

/**
 * Adjusts untrimmed NURBS control-point rows of `sourceSurface` along `sourceEdge` to achieve
 * G1 (tangent), G2 (curvature), or G3 (curvature-rate) continuity with `targetSurface` along
 * `targetEdge`, returning the matched surface, sewn B-Rep, and full diagnostic reports.
 */
export function matchSurfaceContinuity(
  options: MatchSurfaceContinuityOptions,
): MatchSurfaceContinuityResult {
  if (!options || !options.sourceSurface || options.sourceSurface.kind !== 'surface') {
    throw srmInputError('sourceSurface must be a valid NURBS surface');
  }
  if (!options.targetSurface || options.targetSurface.kind !== 'surface') {
    throw srmInputError('targetSurface must be a valid NURBS surface');
  }

  const id = options.id ?? `match_${options.continuity.toLowerCase()}`;
  const tolerance = options.tolerance ?? 1e-3;
  const preserveOpposite = options.preserveOppositeEnd !== false;
  const autoOrient = options.autoOrient !== false;

  const [su0, sv0] = srmEdgeToUV(options.sourceSurface, options.sourceEdge, 0, 0);
  const [su1, sv1] = srmEdgeToUV(options.sourceSurface, options.sourceEdge, 1, 0);
  const sP0 = evaluateSurface(options.sourceSurface, su0, sv0);
  const sP1 = evaluateSurface(options.sourceSurface, su1, sv1);

  const [tu0, tv0] = srmEdgeToUV(options.targetSurface, options.targetEdge, 0, 0);
  const [tu1, tv1] = srmEdgeToUV(options.targetSurface, options.targetEdge, 1, 0);
  const tP0 = evaluateSurface(options.targetSurface, tu0, tv0);
  const tP1 = evaluateSurface(options.targetSurface, tu1, tv1);

  const directDist = dist(sP0, tP0) + dist(sP1, tP1);
  const revDist = dist(sP0, tP1) + dist(sP1, tP0);
  const reverseTarget = autoOrient && revDist < directDist;

  const Q = srmResampleSurfaceToCanonical12x7(options.sourceSurface, options.sourceEdge);
  const stationsU = SRM_STATIONS_U_12;
  const targetFrames = stationsU.map((s) =>
    srmEvaluateBoundaryFrame(options.targetSurface, options.targetEdge, s, reverseTarget),
  );

  const targetBoundaryCtrl = srmFitPointsToCubic(
    targetFrames.map((f) => f.point),
    stationsU,
    SRM_CUBIC_KNOTS_U_12,
  );
  for (let i = 0; i < SRM_U_COUNT; i++) {
    Q[i][0] = [targetBoundaryCtrl[i][0], targetBoundaryCtrl[i][1], targetBoundaryCtrl[i][2]];
  }

  const row1Samples: Point[] = new Array<Point>(SRM_U_COUNT);
  const row2Samples: Point[] = new Array<Point>(SRM_U_COUNT);
  const row3Samples: Point[] = new Array<Point>(SRM_U_COUNT);
  const wantG2 = options.continuity === 'G2' || options.continuity === 'G3';
  const wantG3 = options.continuity === 'G3';

  for (let k = 0; k < SRM_U_COUNT; k++) {
    const s = stationsU[k];
    const tf = targetFrames[k];
    const p0 = tf.point;
    let oppX = 0;
    let oppY = 0;
    let oppZ = 0;
    for (let i = 0; i < SRM_U_COUNT; i++) {
      const b = srmCubicBasis(SRM_CUBIC_KNOTS_U_12, SRM_U_COUNT, i, s);
      oppX += b * Q[i][6][0];
      oppY += b * Q[i][6][1];
      oppZ += b * Q[i][6][2];
    }
    const chordVec = sub([oppX, oppY, oppZ], p0);
    const L = Math.max(len(chordVec), 1e-6);

    const dir = dot(tf.outwardTangent, chordVec) >= 0 ? tf.outwardTangent : scale(tf.outwardTangent, -1);
    const signDir = dot(dir, tf.outwardTangent) >= 0 ? 1 : -1;
    const N = tf.normal;

    row1Samples[k] = add(p0, scale(dir, L / 12));

    if (wantG2) {
      const kappa = tf.transverseCurvature;
      const base2 = add(p0, scale(dir, L / 4));
      const tangDelta = sub(base2, p0);
      const tangProj = sub(tangDelta, scale(N, dot(tangDelta, N)));
      const normalLift2 = (kappa * L * L) / 48;
      row2Samples[k] = add(add(p0, tangProj), scale(N, normalLift2));

      if (wantG3) {
        const dKappa = signDir * tf.transverseCurvatureRate;
        const base3 = add(p0, scale(dir, L * 0.5));
        const tangDelta3 = sub(base3, p0);
        const tangProj3 = sub(tangDelta3, scale(N, dot(tangDelta3, N)));
        const normalLift3 = 5.5 * normalLift2 + (dKappa * L * L * L) / 64;
        row3Samples[k] = add(add(p0, tangProj3), scale(N, normalLift3));
      }
    }
  }

  const row1Ctrl = srmFitPointsToCubic(row1Samples, stationsU, SRM_CUBIC_KNOTS_U_12);
  for (let i = 0; i < SRM_U_COUNT; i++) Q[i][1] = row1Ctrl[i];
  if (wantG2) {
    const row2Ctrl = srmFitPointsToCubic(row2Samples, stationsU, SRM_CUBIC_KNOTS_U_12);
    for (let i = 0; i < SRM_U_COUNT; i++) Q[i][2] = row2Ctrl[i];
    if (wantG3) {
      const row3Ctrl = srmFitPointsToCubic(row3Samples, stationsU, SRM_CUBIC_KNOTS_U_12);
      for (let i = 0; i < SRM_U_COUNT; i++) Q[i][3] = row3Ctrl[i];
    } else if (!preserveOpposite) {
      for (let i = 0; i < SRM_U_COUNT; i++) {
        Q[i][3] = scale(add(Q[i][2], Q[i][4]), 0.5);
      }
    }
  }

  const probeSurf: Surface = {
    kind: 'surface',
    id: `${id}_matched`,
    degreeU: 3,
    degreeV: 3,
    knotsU: [...SRM_CUBIC_KNOTS_U_12],
    knotsV: [...SRM_CUBIC_KNOTS_7],
    controlPoints: Q,
    weights: SRM_UNIT_WEIGHTS_12X7.map((r) => [...r]),
  };
  const midTargetFrame = srmEvaluateBoundaryFrame(options.targetSurface, options.targetEdge, 0.5, reverseTarget);
  const dProbe = srmEvalSurfaceDerivs(probeSurf, 0.5, 0.05);
  const nProbe = srmUnitSafe(cross(dProbe.du, dProbe.dv), midTargetFrame.normal);
  const flippedU = dot(nProbe, midTargetFrame.normal) < 0;
  const finalQ = flippedU ? [...Q].reverse() : Q;

  const matchedSurface: Surface = {
    kind: 'surface',
    id: `${id}_matched`,
    degreeU: 3,
    degreeV: 3,
    knotsU: [...SRM_CUBIC_KNOTS_U_12],
    knotsV: [...SRM_CUBIC_KNOTS_7],
    controlPoints: finalQ,
    weights: SRM_UNIT_WEIGHTS_12X7.map((r) => [...r]),
  };

  const sewResult = options.sewResult !== false;
  const brep = srmSewOpenSheet(id, sewResult ? [options.targetSurface, matchedSurface] : [matchedSurface], tolerance);

  const strictCheck = checkBrep(brep, { strict: true });
  let seamContinuity: EdgeContinuityCheckResult | null = null;
  if (sewResult && brep.faces.length >= 2) {
    const seamEdgeId = srmFindSharedSeamEdge(brep, brep.faces[0].id, brep.faces[1].id);
    if (seamEdgeId) {
      seamContinuity = checkEdgeContinuity(brep, seamEdgeId, {
        samples: 9,
        g0ToleranceMM: Math.max(tolerance, 1e-3),
        g1ToleranceDeg: 0.5,
        g2TolerancePerMM: 1e-2,
      });
    }
  }

  const matchedFaceId = sewResult && brep.faces.length >= 2 ? brep.faces[1].id : brep.faces[0].id;
  const matchedCurvature = analyzeSurfaceCurvature(brep, matchedFaceId, { samplesU: 8, samplesV: 8 });

  let maxCurvatureRateJumpPerMM2 = 0;
  const rateStations = [0.15, 0.35, 0.5, 0.65, 0.85];
  for (let i = 0; i < rateStations.length; i++) {
    const s = rateStations[i];
    const tf = srmEvaluateBoundaryFrame(options.targetSurface, options.targetEdge, s, reverseTarget);
    const sMatched = flippedU ? 1 - s : s;
    const mf = srmEvaluateBoundaryFrame(matchedSurface, 'vMin', sMatched, false);
    const signDir = dot(mf.outwardTangent, tf.outwardTangent) >= 0 ? -1 : 1;
    const normalSign = dot(mf.normal, tf.normal) >= 0 ? 1 : -1;
    const matchedRateInSameDir = -signDir * normalSign * mf.transverseCurvatureRate;
    const jump = Math.abs(tf.transverseCurvatureRate - matchedRateInSameDir);
    if (Number.isFinite(jump) && jump > maxCurvatureRateJumpPerMM2) {
      maxCurvatureRateJumpPerMM2 = jump;
    }
  }

  return {
    continuity: options.continuity,
    matchedSurface,
    brep,
    strictCheck,
    seamContinuity,
    matchedCurvature,
    maxCurvatureRateJumpPerMM2,
  };
}
