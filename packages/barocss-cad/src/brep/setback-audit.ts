import type { Brep } from './brep-core.js';
import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain } from '../core/math.js';
import { cross, dot, len, scale, sub } from '../core/vec3.js';
import { evaluateSurfaceD1 } from '../core/derivatives.js';
import type { Point, Surface } from '../types.js';

/** Default declared G1 angular bound (degrees) across setback corner patch boundaries. */
export const SETBACK_G1_ANGULAR_BOUND_DEG = 2.0;
/** Pole budget per surface direction (matches CadNurbsLimits / equal-radius rolling-ball budget). */
export const SETBACK_MAX_POLE_GRID = 16;

export interface SetbackCornerAuditEntry {
  readonly faceId: string;
  readonly poleGrid: readonly [number, number];
  readonly maxEdgeGapMM: number;
  readonly maxNormalDevDeg: number;
  readonly sharedVertexCount: number;
  readonly boundaryEdgeCount: number;
  readonly twinCoedgeCount: number;
  readonly withinBound: boolean;
}

export interface SetbackCornerAuditResult {
  readonly valid: boolean;
  readonly angularBoundDeg: number;
  readonly corners: readonly SetbackCornerAuditEntry[];
  readonly worstEdgeGapMM: number;
  readonly worstNormalDevDeg: number;
}

/** Compute outward surface normal on B-spline or general NURBS surface `S` at `(u, v)`. */
export function unitSurfaceNormal(surface: Surface, sense: 'forward' | 'reversed', u: number, v: number): Point | null {
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(surface);
  const cu = Math.min(u1, Math.max(u0, u));
  const cv = Math.min(v1, Math.max(v0, v));
  let du: Point | null = null;
  let dv: Point | null = null;
  try {
    const d1 = evaluateSurfaceD1(surface, cu, cv);
    du = d1.du;
    dv = d1.dv;
  } catch {
    // Exact C0 interior knot (e.g. drafted multi-span surface or rational arc seam):
    // try analytic one-sided interior offset first, then fall back to finite differences (#4467).
    const epsU = 1e-7 * Math.max(1, u1 - u0);
    const epsV = 1e-7 * Math.max(1, v1 - v0);
    const uAlt = cu + epsU <= u1 ? cu + epsU : Math.max(u0, cu - epsU);
    const vAlt = cv + epsV <= v1 ? cv + epsV : Math.max(v0, cv - epsV);
    for (const [pu, pv] of [[uAlt, cv], [cu, vAlt], [uAlt, vAlt]] as const) {
      try {
        const d1 = evaluateSurfaceD1(surface, pu, pv);
        du = d1.du;
        dv = d1.dv;
        break;
      } catch { /* try next offset */ }
    }
    if (!du || !dv) {
      const ua = Math.max(u0, cu - epsU), ub = Math.min(u1, cu + epsU);
      const va = Math.max(v0, cv - epsV), vb = Math.min(v1, cv + epsV);
      if (!(ub > ua && vb > va)) return null;
      du = scale(sub(evaluateSurface(surface, ub, cv), evaluateSurface(surface, ua, cv)), 1 / (ub - ua));
      dv = scale(sub(evaluateSurface(surface, cu, vb), evaluateSurface(surface, cu, va)), 1 / (vb - va));
    }
  }
  const n = cross(du, dv);
  const l = len(n);
  if (!(l > 16 * Number.EPSILON * len(du) * len(dv))) return null;
  const uN = scale(n, 1 / l);
  return sense === 'reversed' ? scale(uN, -1) : uN;
}

/** Find closest `(u, v)` on `surface` to `target` using coarse grid seed + damped Gauss-Newton. */
export function projectPointToSurface(surface: Surface, target: Point, seed?: readonly [number, number]): { readonly u: number; readonly v: number; readonly pt: Point; readonly gap: number } {
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(surface);
  const N = 16;
  let bestU = (u0 + u1) / 2, bestV = (v0 + v1) / 2, bestD2 = Infinity;
  if (seed && seed[0] >= u0 && seed[0] <= u1 && seed[1] >= v0 && seed[1] <= v1) {
    [bestU, bestV] = seed;
  } else {
    for (let i = 0; i <= N; i++) {
      const uu = u0 + (u1 - u0) * (i / N);
      for (let j = 0; j <= N; j++) {
        const vv = v0 + (v1 - v0) * (j / N);
        const q = evaluateSurface(surface, uu, vv);
        const d = sub(q, target);
        const d2 = dot(d, d);
        if (d2 < bestD2) { bestD2 = d2; bestU = uu; bestV = vv; }
      }
    }
  }
  const epsU = 1e-6 * (u1 - u0), epsV = 1e-6 * (v1 - v0);
  for (let iter = 0; iter < 14; iter++) {
    const p = evaluateSurface(surface, bestU, bestV);
    const res = sub(target, p);
    if (len(res) < 1e-11) break;
    const ua = Math.max(u0, bestU - epsU), ub = Math.min(u1, bestU + epsU);
    const va = Math.max(v0, bestV - epsV), vb = Math.min(v1, bestV + epsV);
    const su = scale(sub(evaluateSurface(surface, ub, bestV), evaluateSurface(surface, ua, bestV)), 1 / Math.max(1e-14, ub - ua));
    const sv = scale(sub(evaluateSurface(surface, bestU, vb), evaluateSurface(surface, bestU, va)), 1 / Math.max(1e-14, vb - va));
    const a00 = dot(su, su) + 1e-12, a01 = dot(su, sv), a11 = dot(sv, sv) + 1e-12;
    const b0 = dot(su, res), b1 = dot(sv, res);
    const det = a00 * a11 - a01 * a01;
    if (!(Math.abs(det) > 1e-18)) break;
    const stepU = (a11 * b0 - a01 * b1) / det;
    const stepV = (-a01 * b0 + a00 * b1) / det;
    const nextU = Math.max(u0, Math.min(u1, bestU + stepU));
    const nextV = Math.max(v0, Math.min(v1, bestV + stepV));
    const nextP = evaluateSurface(surface, nextU, nextV);
    if (dot(sub(target, nextP), sub(target, nextP)) < dot(res, res)) {
      bestU = nextU;
      bestV = nextV;
    } else {
      bestU = Math.max(u0, Math.min(u1, bestU + 0.5 * stepU));
      bestV = Math.max(v0, Math.min(u1, bestV + 0.5 * stepV));
    }
    if (Math.hypot(stepU, stepV) < 1e-10) break;
  }
  const pt = evaluateSurface(surface, bestU, bestV);
  return { u: bestU, v: bestV, pt, gap: len(sub(pt, target)) };
}

/**
 * Independently audit every G1 setback corner patch in `brep`:
 * checks pole grid budget (`<= 16`), shared vertices/edges/twin coedges, and boundary position + normal
 * continuity against adjacent faces at independent non-knot interior sample points.
 */
export function auditSetbackCornerTopology(
  brep: Brep,
  angularBoundDeg = SETBACK_G1_ANGULAR_BOUND_DEG,
): SetbackCornerAuditResult {
  const faceByLoop = new Map(brep.loops.map(l => [l.id, l.face]));
  const faceById = new Map(brep.faces.map(f => [f.id, f]));
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const coedgesByEdge = new Map<string, typeof brep.coedges[number][]>();
  for (const c of brep.coedges) {
    const list = coedgesByEdge.get(c.edge) ?? [];
    list.push(c);
    coedgesByEdge.set(c.edge, list);
  }

  const corners: SetbackCornerAuditEntry[] = [];
  let worstEdgeGapMM = 0;
  let worstNormalDevDeg = 0;
  let allValid = true;

  for (const face of brep.faces) {
    if (!face.id.includes('.corner') && !(face.name?.includes('.corner'))) continue;
    if (face.surface.kind !== 'surface') continue;
    const S = face.surface;
    const poleGrid: readonly [number, number] = [S.controlPoints.length, S.controlPoints[0]?.length ?? 0];
    const loop = loopById.get(face.loops[0]);
    if (!loop) { allValid = false; continue; }

    const vertexIds = new Set<string>();
    const edgeIds = new Set<string>();
    let twinCoedgeCount = 0;
    let samplesWithinBound = true;
    let maxEdgeGapMM = 0;
    let maxNormalDevDeg = 0;

    for (const cid of loop.coedges) {
      const c = coedgeById.get(cid);
      const e = c && edgeById.get(c.edge);
      if (!c || !e) { samplesWithinBound = false; continue; }
      edgeIds.add(e.id);
      vertexIds.add(e.vertices[0]);
      vertexIds.add(e.vertices[1]);
      const twins = coedgesByEdge.get(e.id) ?? [];
      if (twins.length === 2 && twins[0].sense !== twins[1].sense && twins[0].loop !== twins[1].loop) {
        twinCoedgeCount++;
      } else {
        samplesWithinBound = false;
      }

      const adjCoedge = twins.find(t => t.id !== c.id);
      const adjFace = adjCoedge ? faceById.get(faceByLoop.get(adjCoedge.loop)!) : undefined;
      if (!adjFace || adjFace.surface.kind !== 'surface') {
        samplesWithinBound = false;
        continue;
      }

      const [t0, t1] = curveDomain(e.curve);
      const K = 15;
      for (let i = 0; i < K; i++) {
        const t = t0 + (t1 - t0) * ((i + 0.5) / K);
        const pt = evaluateCurve(e.curve, t);
        const pCorner = projectPointToSurface(S, pt);
        const pAdj = projectPointToSurface(adjFace.surface, pt);
        const gap = Math.max(pCorner.gap, pAdj.gap);
        maxEdgeGapMM = Math.max(maxEdgeGapMM, gap);
        if (!(gap <= e.tolerance)) samplesWithinBound = false;
        const nCorner = unitSurfaceNormal(S, face.sense, pCorner.u, pCorner.v);
        const nAdj = unitSurfaceNormal(adjFace.surface, adjFace.sense, pAdj.u, pAdj.v);
        if (nCorner && nAdj) {
          const ang = Math.acos(Math.max(-1, Math.min(1, dot(nCorner, nAdj)))) * (180 / Math.PI);
          maxNormalDevDeg = Math.max(maxNormalDevDeg, ang);
        } else {
          samplesWithinBound = false;
        }
      }
    }

    const withinBound = samplesWithinBound && edgeIds.size > 0 && poleGrid[0] <= SETBACK_MAX_POLE_GRID && poleGrid[1] <= SETBACK_MAX_POLE_GRID
      && maxNormalDevDeg <= angularBoundDeg + 1e-9
      && twinCoedgeCount === edgeIds.size
      && vertexIds.size === edgeIds.size;
    if (!withinBound) allValid = false;

    worstEdgeGapMM = Math.max(worstEdgeGapMM, maxEdgeGapMM);
    worstNormalDevDeg = Math.max(worstNormalDevDeg, maxNormalDevDeg);
    corners.push({
      faceId: face.id,
      poleGrid,
      maxEdgeGapMM,
      maxNormalDevDeg,
      sharedVertexCount: vertexIds.size,
      boundaryEdgeCount: edgeIds.size,
      twinCoedgeCount,
      withinBound,
    });
  }

  return {
    valid: allValid && corners.length > 0,
    angularBoundDeg,
    corners,
    worstEdgeGapMM,
    worstNormalDevDeg,
  };
}
