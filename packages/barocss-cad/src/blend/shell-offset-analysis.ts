// Shell offset feasibility analyzer & freeform NURBS offset surface approximation (#1545).
//
// Provides pre-flight curvature-fold & reentrant-edge diagnostics across both analytic and freeform
// NURBS B-rep faces, plus bounded-pole G1 NURBS offset surface fitting within CadNurbsLimits.
import type { Brep, BrepFace } from '../brep/brep-core.js';
import { BrepError } from '../brep/brep-core.js';
import { faceGeometry } from '../brep/analytic-boolean.js';
import { bsplineBasisDers, clampedUniformKnots, solveSpdSystem } from '../brep/freeform-surface-utils.js';
import { curveDomain, evaluateCurve, evaluateSurface, surfaceD1Into, surfaceDomain, surfaceEvaluatorInto, validateSurface } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { evaluateSurfaceCurvature } from '../nurbs/surfaces/local-curvature.js';
import { unitSurfaceNormal } from '../brep/setback-audit.js';
import {
  fitSynchronizedIntersectionCurve,
  intersectPatches,
  type Patch,
  type SynchronizedIntersectionCurve,
} from '../intersect/surface-intersection.js';
import type { Curve, Point, Surface, XY } from '../types.js';

const NEAR_RADIUS_MM = 0.01;
const MAX_OFFSET_POLES = 16;

export interface ShellFaceOffsetReport {
  readonly faceId: string;
  readonly faceName: string;
  readonly surfaceKind: 'plane' | 'cylinder' | 'cone' | 'sphere' | 'torus' | 'nurbs' | 'facet';
  readonly wallThicknessMM: number;
  readonly minInwardCurvatureRadiusMM: number;
  readonly folds: boolean;
  readonly nearFold: boolean;
}

export interface ShellReentrantEdgeReport {
  readonly edgeId: string;
  readonly edgeName: string;
  readonly faceA: string;
  readonly faceB: string;
  readonly dihedralAngleDeg: number;
}

export interface ShellFeasibilityIssue {
  readonly code: 'OFFSET_FOLDS' | 'WALL_NEAR_RADIUS' | 'REENTRANT_EDGE' | 'UNSUPPORTED_FACET';
  readonly entityId: string;
  readonly message: string;
  readonly measured?: number;
  readonly limit?: number;
}

export interface ShellFeasibilityReport {
  readonly feasible: boolean;
  readonly maxUniformThicknessMM: number;
  readonly faces: readonly ShellFaceOffsetReport[];
  readonly reentrantEdges: readonly ShellReentrantEdgeReport[];
  readonly issues: readonly ShellFeasibilityIssue[];
}

export interface ApproximateOffsetOptions {
  /** Number of control points per direction (clamped to `[4, 16]`, default: 10). */
  readonly poleCount?: number;
  /** Surface sense (`'forward'` uses `Su x Sv`, `'reversed'` flips normal; default `'forward'`). */
  readonly sense?: 'forward' | 'reversed';
  /** Output surface identifier. */
  readonly id?: string;
}

export interface ApproximateOffsetResult {
  readonly surface: Surface;
  readonly offsetMM: number;
  readonly maxErrorMM: number;
  readonly maxNormalDevDeg: number;
  readonly minCurvatureRadiusMM: number;
  readonly folded: boolean;
}

function isPolynomialUnitWeightSurface(S: Surface): boolean {
  for (let i = 0; i < S.weights.length; i++) {
    const row = S.weights[i];
    for (let j = 0; j < row.length; j++) {
      if (row[j] !== 1) return false;
    }
  }
  return true;
}

function fastPolynomialPrincipalCurvatures(S: Surface, uIn: number, vIn: number): [number, number] | null {
  const p = S.degreeU;
  const q = S.degreeV;
  const nU = S.controlPoints.length;
  const nV = nU > 0 ? S.controlPoints[0].length : 0;
  if (nU === 0 || nV === 0) return null;
  const u0 = S.knotsU[p], u1 = S.knotsU[nU];
  const v0 = S.knotsV[q], v1 = S.knotsV[nV];
  const epsU = 1e-12 * Math.max(1, u1 - u0);
  const epsV = 1e-12 * Math.max(1, v1 - v0);
  const u = Math.min(u1 - epsU, Math.max(u0, uIn));
  const v = Math.min(v1 - epsV, Math.max(v0, vIn));

  const bu = bsplineBasisDers(S.knotsU, p, nU, u, 2);
  const bv = bsplineBasisDers(S.knotsV, q, nV, v, 2);
  const nu0Arr = bu.ders[0], nu1Arr = bu.ders[1], nu2Arr = bu.ders[2];
  const nv0Arr = bv.ders[0], nv1Arr = bv.ders[1], nv2Arr = bv.ders[2];

  let Sux = 0, Suy = 0, Suz = 0;
  let Svx = 0, Svy = 0, Svz = 0;
  let Suux = 0, Suuy = 0, Suuz = 0;
  let Suvx = 0, Suvy = 0, Suvz = 0;
  let Svvx = 0, Svvy = 0, Svvz = 0;

  for (let a = 0; a <= p; a++) {
    const row = S.controlPoints[bu.span - p + a];
    const nu0 = nu0Arr[a];
    const nu1 = nu1Arr ? nu1Arr[a] : 0;
    const nu2 = nu2Arr ? nu2Arr[a] : 0;
    for (let b = 0; b <= q; b++) {
      const pt = row[bv.span - q + b];
      const nv0 = nv0Arr[b];
      const nv1 = nv1Arr ? nv1Arr[b] : 0;
      const nv2 = nv2Arr ? nv2Arr[b] : 0;
      const px = pt[0], py = pt[1], pz = pt[2];

      const w10 = nu1 * nv0, w01 = nu0 * nv1;
      const w20 = nu2 * nv0, w11 = nu1 * nv1, w02 = nu0 * nv2;
      Sux += w10 * px; Suy += w10 * py; Suz += w10 * pz;
      Svx += w01 * px; Svy += w01 * py; Svz += w01 * pz;
      Suux += w20 * px; Suuy += w20 * py; Suuz += w20 * pz;
      Suvx += w11 * px; Suvy += w11 * py; Suvz += w11 * pz;
      Svvx += w02 * px; Svvy += w02 * py; Svvz += w02 * pz;
    }
  }

  const nx = Suy * Svz - Suz * Svy;
  const ny = Suz * Svx - Sux * Svz;
  const nz = Sux * Svy - Suy * Svx;
  const nl = Math.hypot(nx, ny, nz);
  if (!(nl > 1e-15)) return null;
  const invN = 1 / nl;
  const ux = nx * invN, uy = ny * invN, uz = nz * invN;

  const E = Sux * Sux + Suy * Suy + Suz * Suz;
  const F = Sux * Svx + Suy * Svy + Suz * Svz;
  const G = Svx * Svx + Svy * Svy + Svz * Svz;
  const denom = E * G - F * F;
  if (!(denom > 1e-18)) return null;
  const L = Suux * ux + Suuy * uy + Suuz * uz;
  const M = Suvx * ux + Suvy * uy + Suvz * uz;
  const N = Svvx * ux + Svvy * uy + Svvz * uz;

  const K = (L * N - M * M) / denom;
  const H = (E * N - 2 * F * M + G * L) / (2 * denom);
  const disc = Math.sqrt(Math.max(0, H * H - K));
  return [H + disc, H - disc];
}

function collectAdaptiveSeedParams(minP: number, maxP: number, knots: readonly number[], degree: number, baseGrid: number): number[] {
  const span = maxP - minP;
  if (!(span > 0)) return [minP];
  const samples: number[] = [];
  for (let i = 0; i < baseGrid; i++) {
    samples.push(minP + span * ((i + 0.5) / baseGrid));
  }
  // Include interior knot-span midpoints so localized narrow B-spline ridges never hide between uniform samples
  const endIdx = knots.length - degree - 1;
  for (let k = degree; k < endIdx; k++) {
    const ka = knots[k], kb = knots[k + 1];
    if (kb - ka > 1e-9 * span) {
      samples.push(0.5 * (ka + kb));
    }
  }
  samples.sort((a, b) => a - b);
  const deduped: number[] = [];
  const minGap = 1e-4 * span;
  for (let i = 0; i < samples.length; i++) {
    if (deduped.length === 0 || samples[i] - deduped[deduped.length - 1] > minGap) {
      deduped.push(samples[i]);
    }
  }
  return deduped;
}

/**
 * Multi-start Adaptive Focal-Sheet Principal-Curvature Search:
 * Combines a knot-span-aware UV lattice with top-K multi-start pattern-search hill climbing
 * to isolate the true global maximum directional principal curvature `max_{u,v} (dirSign * k_i(u,v))`.
 * Prevents off-grid freeform NURBS curvature ridges from slipping past `analyzeShellFeasibility`.
 */
function maxDirectionalSurfaceCurvature(S: Surface, dirSign: number): number {
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(S);
  const spanU = u1 - u0;
  const spanV = v1 - v0;
  if (!(spanU > 0) || !(spanV > 0) || dirSign === 0) return 0;

  const isPoly = isPolynomialUnitWeightSurface(S);
  const baseGrid = isPoly ? 23 : 15;
  const topK = isPoly ? 6 : 4;
  const refineSteps = isPoly ? 12 : 9;
  const padU = 5e-4 * spanU;
  const padV = 5e-4 * spanV;
  const loU = u0 + padU, hiU = u1 - padU;
  const loV = v0 + padV, hiV = v1 - padV;

  const evalDirK = (u: number, v: number): number => {
    const uc = Math.min(hiU, Math.max(loU, u));
    const vc = Math.min(hiV, Math.max(loV, v));
    if (isPoly) {
      const ks = fastPolynomialPrincipalCurvatures(S, uc, vc);
      if (!ks) return 0;
      return Math.max(0, dirSign * ks[0], dirSign * ks[1]);
    }
    try {
      const curv = evaluateSurfaceCurvature(S, uc, vc);
      return Math.max(
        0,
        dirSign * curv.principalCurvaturesPer[0],
        dirSign * curv.principalCurvaturesPer[1],
      );
    } catch {
      return 0;
    }
  };

  const uSeeds = collectAdaptiveSeedParams(u0, u1, S.knotsU, S.degreeU, baseGrid);
  const vSeeds = collectAdaptiveSeedParams(v0, v1, S.knotsV, S.degreeV, baseGrid);
  const candidates: { u: number; v: number; k: number }[] = [];
  for (let i = 0; i < uSeeds.length; i++) {
    const u = uSeeds[i];
    for (let j = 0; j < vSeeds.length; j++) {
      const v = vSeeds[j];
      const k = evalDirK(u, v);
      if (k > 0) candidates.push({ u, v, k });
    }
  }
  if (candidates.length === 0) return 0;
  candidates.sort((a, b) => b.k - a.k);

  let maxK = candidates[0].k;
  const dirs: readonly (readonly [number, number])[] = [
    [1, 0], [-1, 0], [0, 1], [0, -1],
    [1, 1], [-1, -1], [1, -1], [-1, 1],
  ];
  const starts = Math.min(topK, candidates.length);
  for (let s = 0; s < starts; s++) {
    let { u, v, k } = candidates[s];
    let stepU = (0.5 * spanU) / baseGrid;
    let stepV = (0.5 * spanV) / baseGrid;
    for (let it = 0; it < refineSteps; it++) {
      let improved = false;
      for (let d = 0; d < dirs.length; d++) {
        const nu = Math.min(hiU, Math.max(loU, u + dirs[d][0] * stepU));
        const nv = Math.min(hiV, Math.max(loV, v + dirs[d][1] * stepV));
        const nk = evalDirK(nu, nv);
        if (nk > k) {
          u = nu;
          v = nv;
          k = nk;
          improved = true;
        }
      }
      if (!improved) {
        stepU *= 0.5;
        stepV *= 0.5;
      }
    }
    if (k > maxK) maxK = k;
  }
  return maxK;
}

function faceMinInwardRadius(face: BrepFace): { readonly kind: ShellFaceOffsetReport['surfaceKind']; readonly minRadiusMM: number } {
  if (face.surface.kind === 'facets') return { kind: 'facet', minRadiusMM: Infinity };
  try {
    const g = faceGeometry(face);
    if (g.kind === 'plane') return { kind: 'plane', minRadiusMM: Infinity };
    if (g.kind === 'cylinder') return { kind: 'cylinder', minRadiusMM: g.out === 1 ? g.r : Infinity };
  } catch { /* inspect analytic or freeform NURBS */ }

  if (face.analytic) {
    const a = face.analytic;
    if (a.kind === 'plane') return { kind: 'plane', minRadiusMM: Infinity };
    if (a.kind === 'cylinder') return { kind: 'cylinder', minRadiusMM: a.outward === 1 ? a.radius : Infinity };
    if (a.kind === 'sphere') return { kind: 'sphere', minRadiusMM: a.outward === 1 ? a.radius : Infinity };
    if (a.kind === 'torus') return { kind: 'torus', minRadiusMM: a.outward === 1 ? a.minorRadius : Infinity };
    if (a.kind === 'cone') {
      return { kind: 'cone', minRadiusMM: a.outward === 1 && a.radius > 0 ? a.radius / Math.max(1e-6, Math.cos(a.halfAngle)) : Infinity };
    }
  }

  // Freeform NURBS: adaptive focal-sheet search (`-senseSign * k > 0` bends toward `-n_out`).
  const S = face.surface as Surface;
  const senseSign = face.sense === 'reversed' ? -1 : 1;
  const maxInwardK = maxDirectionalSurfaceCurvature(S, -senseSign);
  return { kind: 'nurbs', minRadiusMM: maxInwardK > 1e-9 ? 1 / maxInwardK : Infinity };
}

/**
 * Pre-flight shellability analyzer for uniform or per-face shell thicknesses.
 * Evaluates curvature-fold limits across analytic and freeform NURBS faces and flags reentrant concave edges.
 */
export function analyzeShellFeasibility(
  body: Brep,
  walls: number | Readonly<Record<string, number>>,
  open: ReadonlySet<string> | readonly string[] = [],
): ShellFeasibilityReport {
  const openSet = new Set(Array.isArray(open) ? open : [...open]);
  const stripSeam = (n: string) => n.replace(/#\d+$/, '');
  const wallOf = (face: BrepFace): number | null => {
    const name = face.name ?? face.id;
    const base = stripSeam(name);
    if (openSet.has(name) || openSet.has(base)) return null;
    if (typeof walls === 'number') return walls;
    return walls[name] ?? walls[base] ?? null;
  };

  const faces: ShellFaceOffsetReport[] = [];
  const issues: ShellFeasibilityIssue[] = [];
  let maxUniformThicknessMM = Infinity;

  for (const face of body.faces) {
    const t = wallOf(face);
    if (t === null) continue;
    const name = face.name ?? face.id;
    const { kind, minRadiusMM } = faceMinInwardRadius(face);
    if (kind === 'facet') {
      issues.push({
        code: 'UNSUPPORTED_FACET',
        entityId: name,
        message: `Face '${name}' is faceted; analytic or NURBS shell offset is required.`,
      });
    }
    const folds = Number.isFinite(minRadiusMM) && t >= minRadiusMM;
    const nearFold = !folds && Number.isFinite(minRadiusMM) && minRadiusMM - t < NEAR_RADIUS_MM;
    if (Number.isFinite(minRadiusMM)) {
      maxUniformThicknessMM = Math.min(maxUniformThicknessMM, Math.max(0, minRadiusMM - NEAR_RADIUS_MM));
    }
    if (folds) {
      issues.push({
        code: 'OFFSET_FOLDS',
        entityId: name,
        message: `Wall thickness ${t} mm on '${name}' (${kind}) exceeds inward curvature radius ${+minRadiusMM.toFixed(4)} mm.`,
        measured: t,
        limit: minRadiusMM,
      });
    } else if (nearFold) {
      issues.push({
        code: 'WALL_NEAR_RADIUS',
        entityId: name,
        message: `Wall thickness ${t} mm on '${name}' leaves core radius ${(minRadiusMM - t).toExponential(2)} mm (< ${NEAR_RADIUS_MM} mm).`,
        measured: t,
        limit: minRadiusMM - NEAR_RADIUS_MM,
      });
    }
    faces.push({
      faceId: face.id,
      faceName: name,
      surfaceKind: kind,
      wallThicknessMM: t,
      minInwardCurvatureRadiusMM: minRadiusMM,
      folds,
      nearFold,
    });
  }

  // Detect reentrant (concave) edges between kept faces.
  const faceById = new Map(body.faces.map(f => [f.id, f]));
  const faceByLoop = new Map(body.loops.map(l => [l.id, l.face]));
  const usesByEdge = new Map<string, { readonly face: BrepFace; readonly sense: 'forward' | 'reversed' }[]>();
  for (const c of body.coedges) {
    const f = faceById.get(faceByLoop.get(c.loop)!);
    if (!f) continue;
    let list = usesByEdge.get(c.edge);
    if (!list) { list = []; usesByEdge.set(c.edge, list); }
    list.push({ face: f, sense: c.sense });
  }

  const reentrantEdges: ShellReentrantEdgeReport[] = [];
  for (const edge of body.edges) {
    const uses = usesByEdge.get(edge.id);
    if (!uses || uses.length !== 2) continue;
    const fA = uses[0].face, fB = uses[1].face;
    if (wallOf(fA) === null || wallOf(fB) === null) continue;
    if (fA.surface.kind !== 'surface' || fB.surface.kind !== 'surface') continue;
    const [t0, t1] = curveDomain(edge.curve);
    const tm = 0.5 * (t0 + t1), h = 1e-6 * Math.max(1e-9, t1 - t0);
    const pm = evaluateCurve(edge.curve, tm);
    const tan0 = unit(sub(evaluateCurve(edge.curve, tm + h), evaluateCurve(edge.curve, tm - h)));
    const tanA = uses[0].sense === 'forward' ? tan0 : scale(tan0, -1);

    const nA = faceNormalQuick(fA, pm);
    const nB = faceNormalQuick(fB, pm);
    if (!nA || !nB) continue;
    // Smooth edge check
    if (len(cross(nA, nB)) < 1e-5 && dot(nA, nB) > 0) continue;
    // Concave (reentrant) edge: dot(cross(nA, tanA), nB) > 0
    if (dot(cross(nA, tanA), nB) > 1e-5) {
      const cosPhi = Math.max(-1, Math.min(1, dot(nA, nB)));
      const dihedralAngleDeg = 180 + Math.acos(cosPhi) * (180 / Math.PI);
      const ename = edge.name ?? edge.id;
      reentrantEdges.push({
        edgeId: edge.id,
        edgeName: ename,
        faceA: fA.name ?? fA.id,
        faceB: fB.name ?? fB.id,
        dihedralAngleDeg,
      });
      issues.push({
        code: 'REENTRANT_EDGE',
        entityId: ename,
        message: `Concave reentrant edge '${ename}' (${dihedralAngleDeg.toFixed(1)}°) between '${fA.name ?? fA.id}' and '${fB.name ?? fB.id}' requires sharp-join extension or arc-join filleting.`,
        measured: dihedralAngleDeg,
      });
    }
  }

  const feasible = !issues.some(i => i.code === 'OFFSET_FOLDS' || i.code === 'WALL_NEAR_RADIUS' || i.code === 'UNSUPPORTED_FACET');
  return {
    feasible,
    maxUniformThicknessMM,
    faces,
    reentrantEdges,
    issues,
  };
}

function faceNormalQuick(face: BrepFace, pt: Point): Point | null {
  try {
    const g = faceGeometry(face);
    if (g.kind === 'plane') return g.n;
    if (g.kind === 'cylinder') {
      const d = sub(pt, g.c);
      return scale(unit(sub(d, scale(g.a, dot(d, g.a)))), g.out);
    }
  } catch { /* fall back to analytic / surface D1 */ }
  if (face.analytic?.kind === 'sphere') {
    const d = sub(pt, face.analytic.center);
    if (len(d) > 1e-12) return scale(unit(d), face.analytic.outward);
  }
  if (face.surface.kind !== 'surface') return null;
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(face.surface as Surface);
  return safeUnitSurfaceNormal(face.surface as Surface, face.sense, 0.5 * (u0 + u1), 0.5 * (v0 + v1));
}

/**
 * Fit a cubic B-spline approximation to the exact offset surface `S(u,v) + offsetMM * n(u,v)`
 * within the kernel's `<= 16` pole budget, returning verified position error, G1 normal deviation,
 * and curvature-fold diagnostics.
 */
function safeUnitSurfaceNormal(
  surface: Surface,
  sense: 'forward' | 'reversed',
  u: number,
  v: number,
): Point | null {
  try {
    const n = unitSurfaceNormal(surface, sense, u, v);
    if (n) return n;
  } catch { /* exact C0 interior knot (e.g., rational cylinder quadrant): fall back to finite-difference normal */ }
  const { su, sv } = surfaceD1(surface, u, v);
  const cr = cross(su, sv);
  const L = len(cr);
  if (!(L > 1e-12)) return null;
  const n = scale(cr, 1 / L);
  return sense === 'reversed' ? scale(n, -1) : n;
}

export function approximateOffsetSurface(
  surface: Surface,
  offsetMM: number,
  options: ApproximateOffsetOptions = {},
): ApproximateOffsetResult {
  if (!Number.isFinite(offsetMM)) {
    throw new BrepError('INPUT', `PARAMETER: offsetMM must be finite (got ${offsetMM})`);
  }
  const nPoles1D = Math.max(4, Math.min(MAX_OFFSET_POLES, Math.floor(options.poleCount ?? 10)));
  const deg = 3;
  const sense = options.sense ?? 'forward';
  const senseSign = sense === 'reversed' ? -1 : 1;
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(surface);

  const knotsU = clampedUniformKnots(nPoles1D, deg);
  const knotsV = clampedUniformKnots(nPoles1D, deg);
  const nTotal = nPoles1D * nPoles1D;

  // Sample exact offset points on a dense grid (2 * nPoles1D - 1) and fit via SPD least squares.
  const M = Math.max(nPoles1D + 4, 2 * nPoles1D - 1);
  const A = new Float64Array(nTotal * nTotal);
  const rhsX = new Float64Array(nTotal);
  const rhsY = new Float64Array(nTotal);
  const rhsZ = new Float64Array(nTotal);

  const maxSameSideK = offsetMM !== 0
    ? maxDirectionalSurfaceCurvature(surface, Math.sign(offsetMM) * senseSign)
    : 0;
  for (let i = 0; i < M; i++) {
    const sU = i / (M - 1);
    const u = u0 + (u1 - u0) * sU;
    const bu = bsplineBasisDers(knotsU, deg, nPoles1D, sU, 0);
    for (let j = 0; j < M; j++) {
      const sV = j / (M - 1);
      const v = v0 + (v1 - v0) * sV;
      const bv = bsplineBasisDers(knotsV, deg, nPoles1D, sV, 0);

      const p = evaluateSurface(surface, u, v);
      const n = safeUnitSurfaceNormal(surface, sense, u, v);
      if (!n) throw new BrepError('GEOMETRY', `approximateOffsetSurface: degenerate normal at (${u}, ${v})`);
      const target = add(p, scale(n, offsetMM));

      const w = (i === 0 || i === M - 1 || j === 0 || j === M - 1) ? 4 : 1;
      const entries: { idx: number; val: number }[] = [];
      for (let a = 0; a <= deg; a++) {
        const ui = bu.span - deg + a;
        for (let b = 0; b <= deg; b++) {
          const vj = bv.span - deg + b;
          const val = bu.ders[0][a] * bv.ders[0][b];
          if (val !== 0) entries.push({ idx: ui * nPoles1D + vj, val });
        }
      }
      for (let a = 0; a < entries.length; a++) {
        const ea = entries[a], wv = w * ea.val;
        rhsX[ea.idx] += wv * target[0];
        rhsY[ea.idx] += wv * target[1];
        rhsZ[ea.idx] += wv * target[2];
        const rowOff = ea.idx * nTotal;
        for (let b = 0; b < entries.length; b++) {
          A[rowOff + entries[b].idx] += wv * entries[b].val;
        }
      }
    }
  }

  // Tiny ridge regularization guarantees SPD conditioning even for degenerate boundary knots.
  for (let i = 0; i < nTotal; i++) A[i * nTotal + i] += 1e-12;

  const px = solveSpdSystem(A, rhsX, nTotal);
  const py = solveSpdSystem(A, rhsY, nTotal);
  const pz = solveSpdSystem(A, rhsZ, nTotal);

  const controlPoints: Point[][] = Array.from({ length: nPoles1D }, (_, ui) =>
    Array.from({ length: nPoles1D }, (_, vj) => {
      const k = ui * nPoles1D + vj;
      return [px[k], py[k], pz[k]] as Point;
    }),
  );
  const weights: number[][] = Array.from({ length: nPoles1D }, () => new Array<number>(nPoles1D).fill(1));
  const outSurface: Surface = {
    kind: 'surface',
    id: options.id ?? `${surface.id}_offset`,
    degreeU: deg,
    degreeV: deg,
    knotsU,
    knotsV,
    controlPoints,
    weights,
  };
  validateSurface(outSurface);

  // Measure independent midpoint position error and G1 normal deviation.
  let maxErrorMM = 0;
  let maxNormalDevDeg = 0;
  const V = 9;
  for (let i = 0; i < V; i++) {
    const sU = (i + 0.5) / V;
    const u = u0 + (u1 - u0) * sU;
    for (let j = 0; j < V; j++) {
      const sV = (j + 0.5) / V;
      const v = v0 + (v1 - v0) * sV;
      const p = evaluateSurface(surface, u, v);
      const nOrig = safeUnitSurfaceNormal(surface, sense, u, v);
      if (!nOrig) continue;
      const exact = add(p, scale(nOrig, offsetMM));
      const approx = evaluateSurface(outSurface, sU, sV);
      const err = len(sub(approx, exact));
      if (err > maxErrorMM) maxErrorMM = err;
      const nApprox = safeUnitSurfaceNormal(outSurface, sense, sU, sV);
      if (nApprox) {
        const ang = Math.acos(Math.max(-1, Math.min(1, dot(nOrig, nApprox)))) * (180 / Math.PI);
        if (ang > maxNormalDevDeg) maxNormalDevDeg = ang;
      }
    }
  }

  const minCurvatureRadiusMM = maxSameSideK > 1e-9 ? 1 / maxSameSideK : Infinity;
  const folded = Math.abs(offsetMM) > 0 && Number.isFinite(minCurvatureRadiusMM) && Math.abs(offsetMM) >= minCurvatureRadiusMM;

  return {
    surface: outSurface,
    offsetMM,
    maxErrorMM,
    maxNormalDevDeg,
    minCurvatureRadiusMM,
    folded,
  };
}

// --- Phase 2 (#1545): General curved-surface chamfer & trimmed NURBS shell offset integration ---

export interface CurvedSurfaceChamferOptions {
  readonly surfaceA: Surface;
  readonly surfaceB: Surface;
  readonly spine: Curve;
  readonly distanceA: number;
  readonly distanceB?: number;
  readonly senseA?: 'forward' | 'reversed';
  readonly senseB?: 'forward' | 'reversed';
  readonly samples?: number;
  readonly poleCount?: number;
  readonly id?: string;
}

export interface CurvedSurfaceChamferResult {
  readonly surface: Surface;
  readonly contactPointsA: readonly Point[];
  readonly contactPointsB: readonly Point[];
  readonly maxContactErrorAMM: number;
  readonly maxContactErrorBMM: number;
  readonly maxDistanceErrorAMM: number;
  readonly maxDistanceErrorBMM: number;
}

export interface TrimmedOffsetLoopSample {
  readonly loopId: string;
  readonly uvPoints: readonly (readonly [number, number])[];
  readonly points3d: readonly Point[];
  readonly maxBoundaryErrorMM: number;
}

export interface TrimmedOffsetSurfaceResult extends ApproximateOffsetResult {
  readonly faceId: string;
  readonly trimLoops: readonly TrimmedOffsetLoopSample[];
  readonly maxTrimBoundaryErrorMM: number;
}

export interface OffsetFaceIntersectionOptions {
  readonly tol?: number;
  /** Maximum marching steps per SSI pair (default 4000) to prevent runaway tangent overlaps (#4345). */
  readonly budget?: number;
}

export interface OffsetFaceIntersectionResult {
  readonly chains: readonly SynchronizedIntersectionCurve[];
  readonly allCertified: boolean;
  readonly maxDeviationMM: number;
}

function surfaceD1(surface: Surface, u: number, v: number): { p: Point; su: Point; sv: Point } {
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(surface);
  const hu = 1e-6 * Math.max(1e-6, u1 - u0);
  const hv = 1e-6 * Math.max(1e-6, v1 - v0);
  const ua = Math.max(u0, u - hu), ub = Math.min(u1, u + hu);
  const va = Math.max(v0, v - hv), vb = Math.min(v1, v + hv);
  const p = evaluateSurface(surface, u, v);
  const su = scale(sub(evaluateSurface(surface, ub, v), evaluateSurface(surface, ua, v)), 1 / Math.max(1e-12, ub - ua));
  const sv = scale(sub(evaluateSurface(surface, u, vb), evaluateSurface(surface, u, va)), 1 / Math.max(1e-12, vb - va));
  return { p, su, sv };
}

function projectPointOnSurface(surface: Surface, target: Point, hint?: readonly [number, number]): [number, number] {
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(surface);
  let u = hint ? Math.max(u0, Math.min(u1, hint[0])) : 0.5 * (u0 + u1);
  let v = hint ? Math.max(v0, Math.min(v1, hint[1])) : 0.5 * (v0 + v1);
  if (!hint) {
    let bestD2 = Infinity;
    const G = 9;
    for (let i = 0; i < G; i++) {
      const ui = u0 + (u1 - u0) * (i / (G - 1));
      for (let j = 0; j < G; j++) {
        const vj = v0 + (v1 - v0) * (j / (G - 1));
        const d = sub(evaluateSurface(surface, ui, vj), target);
        const d2 = dot(d, d);
        if (d2 < bestD2) { bestD2 = d2; u = ui; v = vj; }
      }
    }
  }
  for (let iter = 0; iter < 24; iter++) {
    const { p, su, sv } = surfaceD1(surface, u, v);
    const r = sub(p, target);
    const g0 = dot(r, su), g1 = dot(r, sv);
    const a00 = dot(su, su) + 1e-12, a01 = dot(su, sv), a11 = dot(sv, sv) + 1e-12;
    const det = a00 * a11 - a01 * a01;
    if (!(Math.abs(det) > 1e-24)) break;
    const du = -(a11 * g0 - a01 * g1) / det;
    const dv = -(-a01 * g0 + a00 * g1) / det;
    const nu = Math.max(u0, Math.min(u1, u + du));
    const nv = Math.max(v0, Math.min(v1, v + dv));
    if (Math.hypot(nu - u, nv - v) <= 1e-12 * Math.max(1, u1 - u0, v1 - v0)) { u = nu; v = nv; break; }
    u = nu; v = nv;
  }
  return [u, v];
}

function solveContactOnSurface(
  surface: Surface,
  spinePt: Point,
  spineTan: Point,
  dirHint: Point,
  distMM: number,
  seedUV?: readonly [number, number],
): { readonly uv: [number, number]; readonly point: Point } {
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(surface);
  const guess3d = add(spinePt, scale(dirHint, distMM));
  let [u, v] = projectPointOnSurface(surface, guess3d, seedUV);
  const d2Target = distMM * distMM;
  for (let iter = 0; iter < 28; iter++) {
    const { p, su, sv } = surfaceD1(surface, u, v);
    const diff = sub(p, spinePt);
    const f1 = dot(diff, spineTan);
    const f2 = dot(diff, diff) - d2Target;
    if (Math.abs(f1) <= 1e-9 && Math.abs(f2) <= 1e-9 * Math.max(1, d2Target)) {
      return { uv: [u, v], point: p };
    }
    const j00 = dot(su, spineTan), j01 = dot(sv, spineTan);
    const j10 = 2 * dot(diff, su), j11 = 2 * dot(diff, sv);
    const det = j00 * j11 - j01 * j10;
    if (!(Math.abs(det) > 1e-20)) break;
    let du = -(j11 * f1 - j01 * f2) / det;
    let dv = -(-j10 * f1 + j00 * f2) / det;
    // Clamp step to 25% of domain per iteration for robustness on strongly curved surfaces.
    const maxDu = 0.25 * (u1 - u0), maxDv = 0.25 * (v1 - v0);
    const scaleStep = Math.min(1, maxDu / Math.max(1e-15, Math.abs(du)), maxDv / Math.max(1e-15, Math.abs(dv)));
    du *= scaleStep; dv *= scaleStep;
    const nu = Math.max(u0, Math.min(u1, u + du));
    const nv = Math.max(v0, Math.min(v1, v + dv));
    if (Math.hypot(nu - u, nv - v) <= 1e-13 * Math.max(1, u1 - u0, v1 - v0)) { u = nu; v = nv; break; }
    u = nu; v = nv;
  }
  return { uv: [u, v], point: evaluateSurface(surface, u, v) };
}

function fitCubicCurvePoles(points: readonly Point[], nPoles: number): { readonly knots: number[]; readonly poles: Point[] } {
  const deg = 3;
  const knots = clampedUniformKnots(nPoles, deg);
  const M = points.length;
  const A = new Float64Array(nPoles * nPoles);
  const rx = new Float64Array(nPoles);
  const ry = new Float64Array(nPoles);
  const rz = new Float64Array(nPoles);
  for (let i = 0; i < M; i++) {
    const s = M > 1 ? i / (M - 1) : 0;
    const b = bsplineBasisDers(knots, deg, nPoles, s, 0);
    const w = (i === 0 || i === M - 1) ? 16 : 1;
    const pt = points[i];
    for (let a = 0; a <= deg; a++) {
      const ia = b.span - deg + a;
      const wa = w * b.ders[0][a];
      rx[ia] += wa * pt[0];
      ry[ia] += wa * pt[1];
      rz[ia] += wa * pt[2];
      const off = ia * nPoles;
      for (let c = 0; c <= deg; c++) {
        const ic = b.span - deg + c;
        A[off + ic] += wa * b.ders[0][c];
      }
    }
  }
  for (let i = 0; i < nPoles; i++) A[i * nPoles + i] += 1e-12;
  const px = solveSpdSystem(A, rx, nPoles);
  const py = solveSpdSystem(A, ry, nPoles);
  const pz = solveSpdSystem(A, rz, nPoles);
  const poles: Point[] = Array.from({ length: nPoles }, (_, i) => [px[i], py[i], pz[i]] as Point);
  // Pin endpoints exactly to the first and last solved contact points.
  poles[0] = points[0];
  poles[nPoles - 1] = points[M - 1];
  return { knots, poles };
}

/**
 * Construct a ruled NURBS chamfer surface between two general curved surfaces along a shared spine curve
 * with symmetric or asymmetric chamfer setbacks `(distanceA, distanceB)`.
 */
export function buildCurvedSurfaceChamfer(options: CurvedSurfaceChamferOptions): CurvedSurfaceChamferResult {
  const { surfaceA, surfaceB, spine, distanceA } = options;
  const distanceB = options.distanceB ?? distanceA;
  if (!(distanceA > 0) || !(distanceB > 0) || !Number.isFinite(distanceA) || !Number.isFinite(distanceB)) {
    throw new BrepError('INPUT', `PARAMETER: chamfer distances must be positive finite numbers (got ${distanceA}, ${distanceB})`);
  }
  const senseA = options.senseA ?? 'forward';
  const senseB = options.senseB ?? 'forward';
  const nPoles = Math.max(4, Math.min(MAX_OFFSET_POLES, Math.floor(options.poleCount ?? 10)));
  const M = Math.max(nPoles + 6, Math.floor(options.samples ?? 25));
  const [t0, t1] = curveDomain(spine);
  const h = 1e-6 * Math.max(1e-9, t1 - t0);

  const domA = surfaceDomain(surfaceA);
  const domB = surfaceDomain(surfaceB);
  const midA = evaluateSurface(surfaceA, 0.5 * (domA.u[0] + domA.u[1]), 0.5 * (domA.v[0] + domA.v[1]));
  const midB = evaluateSurface(surfaceB, 0.5 * (domB.u[0] + domB.u[1]), 0.5 * (domB.v[0] + domB.v[1]));

  const contactPointsA: Point[] = [];
  const contactPointsB: Point[] = [];
  let prevUVA: [number, number] | undefined;
  let prevUVB: [number, number] | undefined;
  let maxContactErrorAMM = 0;
  let maxContactErrorBMM = 0;
  let maxDistanceErrorAMM = 0;
  let maxDistanceErrorBMM = 0;

  for (let i = 0; i < M; i++) {
    const t = t0 + (t1 - t0) * (i / (M - 1));
    const ta = Math.max(t0, t - h), tb = Math.min(t1, t + h);
    const spinePt = evaluateCurve(spine, t);
    const spineTan = unit(sub(evaluateCurve(spine, tb), evaluateCurve(spine, ta)));

    const uvSpineA = projectPointOnSurface(surfaceA, spinePt);
    const uvSpineB = projectPointOnSurface(surfaceB, spinePt);
    const nA = safeUnitSurfaceNormal(surfaceA, senseA, uvSpineA[0], uvSpineA[1]);
    const nB = safeUnitSurfaceNormal(surfaceB, senseB, uvSpineB[0], uvSpineB[1]);
    if (!nA || !nB) throw new BrepError('GEOMETRY', `buildCurvedSurfaceChamfer: degenerate surface normal along spine at t=${t}`);

    let dirA = unit(cross(nA, spineTan));
    if (dot(dirA, sub(midA, spinePt)) < 0) dirA = scale(dirA, -1);
    let dirB = unit(cross(nB, spineTan));
    if (dot(dirB, sub(midB, spinePt)) < 0) dirB = scale(dirB, -1);

    const cA = solveContactOnSurface(surfaceA, spinePt, spineTan, dirA, distanceA, prevUVA);
    const cB = solveContactOnSurface(surfaceB, spinePt, spineTan, dirB, distanceB, prevUVB);
    prevUVA = cA.uv;
    prevUVB = cB.uv;
    contactPointsA.push(cA.point);
    contactPointsB.push(cB.point);

    maxDistanceErrorAMM = Math.max(maxDistanceErrorAMM, Math.abs(len(sub(cA.point, spinePt)) - distanceA));
    maxDistanceErrorBMM = Math.max(maxDistanceErrorBMM, Math.abs(len(sub(cB.point, spinePt)) - distanceB));
  }

  // Refuse out-of-domain chamfer setbacks when contact curves cannot achieve the requested distances (#4334).
  const distTolA = Math.max(0.05, distanceA * 0.02);
  const distTolB = Math.max(0.05, distanceB * 0.02);
  if (maxDistanceErrorAMM > distTolA || maxDistanceErrorBMM > distTolB) {
    throw new BrepError(
      'GEOMETRY',
      `buildCurvedSurfaceChamfer: chamfer setback (${distanceA}, ${distanceB} mm) exceeds surface domain limits (distance error ${maxDistanceErrorAMM.toFixed(4)}, ${maxDistanceErrorBMM.toFixed(4)} mm)`,
    );
  }

  const fitA = fitCubicCurvePoles(contactPointsA, nPoles);
  const fitB = fitCubicCurvePoles(contactPointsB, nPoles);
  const chamferSurface: Surface = {
    kind: 'surface',
    id: options.id ?? `${surfaceA.id}_${surfaceB.id}_chamfer`,
    degreeU: 1,
    degreeV: 3,
    knotsU: [0, 0, 1, 1],
    knotsV: fitA.knots,
    controlPoints: [fitA.poles, fitB.poles],
    weights: [new Array<number>(nPoles).fill(1), new Array<number>(nPoles).fill(1)],
  };
  validateSurface(chamferSurface);

  // Measure independent midpoint contact deviation against both parent surfaces.
  const V = 13;
  for (let i = 0; i < V; i++) {
    const s = (i + 0.5) / V;
    const pA = evaluateSurface(chamferSurface, 0, s);
    const pB = evaluateSurface(chamferSurface, 1, s);
    const uvA = projectPointOnSurface(surfaceA, pA);
    const uvB = projectPointOnSurface(surfaceB, pB);
    maxContactErrorAMM = Math.max(maxContactErrorAMM, len(sub(evaluateSurface(surfaceA, uvA[0], uvA[1]), pA)));
    maxContactErrorBMM = Math.max(maxContactErrorBMM, len(sub(evaluateSurface(surfaceB, uvB[0], uvB[1]), pB)));
  }

  return {
    surface: chamferSurface,
    contactPointsA,
    contactPointsB,
    maxContactErrorAMM,
    maxContactErrorBMM,
    maxDistanceErrorAMM,
    maxDistanceErrorBMM,
  };
}

/**
 * Approximate a trimmed B-rep NURBS face's offset surface while preserving and certifying
 * its UV trim loop boundaries on the resulting offset surface.
 */
export function approximateTrimmedOffsetSurface(
  body: Brep,
  face: BrepFace,
  offsetMM: number,
  options: ApproximateOffsetOptions = {},
): TrimmedOffsetSurfaceResult {
  if (face.surface.kind !== 'surface') {
    throw new BrepError('INPUT', `approximateTrimmedOffsetSurface: face '${face.name ?? face.id}' must carry a NURBS surface`);
  }
  const baseSurface = face.surface as Surface;
  const safeId = options.id ?? `${(face.name ?? face.id).replace(/[^a-zA-Z0-9_-]/g, '_')}_offset`;
  const base = approximateOffsetSurface(baseSurface, offsetMM, {
    ...options,
    sense: options.sense ?? face.sense,
    id: safeId,
  });
  const sense = options.sense ?? face.sense;
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(baseSurface);
  const duSpan = Math.max(1e-12, u1 - u0);
  const dvSpan = Math.max(1e-12, v1 - v0);

  const loopById = new Map(body.loops.map(l => [l.id, l]));
  const coedgeById = new Map(body.coedges.map(c => [c.id, c]));
  const edgeById = new Map(body.edges.map(e => [e.id, e]));

  const trimLoops: TrimmedOffsetLoopSample[] = [];
  let maxTrimBoundaryErrorMM = 0;

  for (const loopId of face.loops) {
    const loop = loopById.get(loopId);
    if (!loop) continue;
    const uvPoints: [number, number][] = [];
    const points3d: Point[] = [];
    let maxLoopErr = 0;
    for (const cid of loop.coedges) {
      const co = coedgeById.get(cid);
      const edge = co ? edgeById.get(co.edge) : undefined;
      if (!co || !edge) continue;
      const [t0, t1] = curveDomain(edge.curve);
      const segSamples = 8;
      for (let k = 0; k < segSamples; k++) {
        const frac = k / segSamples;
        const t = co.sense === 'forward' ? t0 + (t1 - t0) * frac : t1 - (t1 - t0) * frac;
        const pt = evaluateCurve(edge.curve, t);
        const uv = projectPointOnSurface(baseSurface, pt);
        const sU = Math.max(0, Math.min(1, (uv[0] - u0) / duSpan));
        const sV = Math.max(0, Math.min(1, (uv[1] - v0) / dvSpan));
        const n = safeUnitSurfaceNormal(baseSurface, sense, uv[0], uv[1]);
        const approxPt = evaluateSurface(base.surface, sU, sV);
        if (n) {
          const exactPt = add(evaluateSurface(baseSurface, uv[0], uv[1]), scale(n, offsetMM));
          const err = len(sub(approxPt, exactPt));
          if (err > maxLoopErr) maxLoopErr = err;
        }
        uvPoints.push([sU, sV]);
        points3d.push(approxPt);
      }
    }
    if (maxLoopErr > maxTrimBoundaryErrorMM) maxTrimBoundaryErrorMM = maxLoopErr;
    trimLoops.push({
      loopId,
      uvPoints,
      points3d,
      maxBoundaryErrorMM: maxLoopErr,
    });
  }

  return {
    ...base,
    faceId: face.id,
    trimLoops,
    maxTrimBoundaryErrorMM,
  };
}

function surfaceToPatch(surface: Surface): Patch {
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(surface);
  const evalInto = surfaceEvaluatorInto(surface);
  const d1Into = surfaceD1Into(surface);
  const ptBuf = new Float64Array(3);
  const patch: Patch & { readonly d1: (p: XY, out: Float64Array | number[]) => boolean } = {
    at: ([u, v]) => {
      const cu = u < u0 ? u0 : u > u1 ? u1 : u;
      const cv = v < v0 ? v0 : v > v1 ? v1 : v;
      evalInto(cu, cv, ptBuf);
      return [ptBuf[0], ptBuf[1], ptBuf[2]];
    },
    d1: ([u, v], out) => {
      const cu = u < u0 ? u0 : u > u1 ? u1 : u;
      const cv = v < v0 ? v0 : v > v1 ? v1 : v;
      return d1Into(cu, cv, out);
    },
    box: [[u0, v0], [u1, v1]],
  };
  return patch;
}

/**
 * Re-intersect two adjacent offset NURBS surfaces using the synchronized SSI pipeline (#1543),
 * returning certified 3D + UV pcurve intersection chains for trimmed shell face sewing.
 */
export function intersectOffsetFacePair(
  surfaceA: Surface,
  surfaceB: Surface,
  options: OffsetFaceIntersectionOptions = {},
): OffsetFaceIntersectionResult {
  const tol = options.tol ?? 1e-3;
  const patchA = surfaceToPatch(surfaceA);
  const patchB = surfaceToPatch(surfaceB);
  // Estimate characteristic surface span across both patches for marching step size (#4345).
  const pA00 = patchA.at([patchA.box[0][0], patchA.box[0][1]]);
  const pA11 = patchA.at([patchA.box[1][0], patchA.box[1][1]]);
  const pB00 = patchB.at([patchB.box[0][0], patchB.box[0][1]]);
  const pB11 = patchB.at([patchB.box[1][0], patchB.box[1][1]]);
  const diag = Math.max(1, len(sub(pA11, pA00)), len(sub(pB11, pB00)));
  const step = Math.max(tol * 20, diag / 40);
  const rawChains = intersectPatches(patchA, patchB, {
    step,
    tolerance: tol,
    budget: options.budget ?? 4_000,
    adaptiveSeeds: true,
    adaptiveStep: true,
  });
  const chains: SynchronizedIntersectionCurve[] = [];
  let maxDeviationMM = 0;
  let allCertified = rawChains.length > 0;
  for (const chain of rawChains) {
    if (chain.points.length < 2) continue;
    const synced = fitSynchronizedIntersectionCurve(chain, patchA, patchB, { tolerance: tol });
    chains.push(synced);
    maxDeviationMM = Math.max(maxDeviationMM, synced.certification.maxDeviation);
    if (!synced.certification.certified) allCertified = false;
  }
  return {
    chains,
    allCertified: chains.length > 0 && allCertified,
    maxDeviationMM,
  };
}
