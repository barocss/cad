// Shell offset feasibility analyzer & freeform NURBS offset surface approximation (#1545).
//
// Provides pre-flight curvature-fold & reentrant-edge diagnostics across both analytic and freeform
// NURBS B-rep faces, plus bounded-pole G1 NURBS offset surface fitting within CadNurbsLimits.
import type { Brep, BrepFace } from '../brep/brep-core.js';
import { BrepError } from '../brep/brep-core.js';
import { faceGeometry } from '../brep/analytic-boolean.js';
import { bsplineBasisDers, clampedUniformKnots, solveSpdSystem } from '../brep/freeform-surface-utils.js';
import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain, validateSurface } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { evaluateSurfaceCurvature } from '../nurbs/surfaces/local-curvature.js';
import { unitSurfaceNormal } from '../brep/setback-audit.js';
import type { Point, Surface } from '../types.js';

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

  // Freeform NURBS: sample interior grid with exact native second-fundamental-form curvature.
  const S = face.surface as Surface;
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(S);
  const senseSign = face.sense === 'reversed' ? -1 : 1;
  let maxInwardK = 0;
  const G = 7;
  for (let i = 0; i < G; i++) {
    const u = u0 + (u1 - u0) * ((i + 0.5) / G);
    for (let j = 0; j < G; j++) {
      const v = v0 + (v1 - v0) * ((j + 0.5) / G);
      try {
        const curv = evaluateSurfaceCurvature(S, u, v);
        // Inward offset moves along `-n_out`. Curvature bending toward `-n_out` has `-senseSign * k > 0`.
        for (const k of curv.principalCurvaturesPer) {
          const inwardK = -senseSign * k;
          if (inwardK > maxInwardK) maxInwardK = inwardK;
        }
      } catch { /* skip singular pole sample */ }
    }
  }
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
  } catch { /* fall back to surface D1 */ }
  if (face.surface.kind !== 'surface') return null;
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(face.surface as Surface);
  return unitSurfaceNormal(face.surface as Surface, face.sense, 0.5 * (u0 + u1), 0.5 * (v0 + v1));
}

/**
 * Fit a cubic B-spline approximation to the exact offset surface `S(u,v) + offsetMM * n(u,v)`
 * within the kernel's `<= 16` pole budget, returning verified position error, G1 normal deviation,
 * and curvature-fold diagnostics.
 */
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

  let maxSameSideK = 0;
  for (let i = 0; i < M; i++) {
    const sU = i / (M - 1);
    const u = u0 + (u1 - u0) * sU;
    const bu = bsplineBasisDers(knotsU, deg, nPoles1D, sU, 0);
    for (let j = 0; j < M; j++) {
      const sV = j / (M - 1);
      const v = v0 + (v1 - v0) * sV;
      const bv = bsplineBasisDers(knotsV, deg, nPoles1D, sV, 0);

      const p = evaluateSurface(surface, u, v);
      const n = unitSurfaceNormal(surface, sense, u, v);
      if (!n) throw new BrepError('GEOMETRY', `approximateOffsetSurface: degenerate normal at (${u}, ${v})`);
      const target = add(p, scale(n, offsetMM));

      // Check curvature folding along the offset direction (`sign(offsetMM) * n`).
      if (offsetMM !== 0 && i > 0 && i < M - 1 && j > 0 && j < M - 1) {
        try {
          const curv = evaluateSurfaceCurvature(surface, u, v);
          const dirSign = Math.sign(offsetMM) * senseSign;
          for (const k of curv.principalCurvaturesPer) {
            const effK = dirSign * k;
            if (effK > maxSameSideK) maxSameSideK = effK;
          }
        } catch { /* ignore boundary singularity */ }
      }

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
      const nOrig = unitSurfaceNormal(surface, sense, u, v);
      if (!nOrig) continue;
      const exact = add(p, scale(nOrig, offsetMM));
      const approx = evaluateSurface(outSurface, sU, sV);
      const err = len(sub(approx, exact));
      if (err > maxErrorMM) maxErrorMM = err;
      const nApprox = unitSurfaceNormal(outSurface, sense, sU, sV);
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
