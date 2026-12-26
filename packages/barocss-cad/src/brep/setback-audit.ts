import type { Brep } from './brep-core.js';
import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain, surfaceEvaluatorInto } from '../core/math.js';
import { cross, dot, len, scale, sub, clamp, neg, div3, lenSq } from '../core/vec3.js';
import { evaluateSurfaceD1, surfaceD1Evaluator, type SurfaceD1Result } from '../core/derivatives.js';
import type { Point, Surface } from '../types.js';
import { indexFieldById } from '../core/kernel-ssot-utils.js';

import { brepMaps, isNurbsFace } from './brep-core.js';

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
  const uN = div3(n, l);
  return sense === 'reversed' ? neg(uN) : uN;
}

function refineClosestPoint(
  evalInto: (u: number, v: number, out: Float64Array | number[]) => void,
  evalD1: (u: number, v: number) => SurfaceD1Result,
  target: Point,
  startU: number,
  startV: number,
  u0: number,
  u1: number,
  v0: number,
  v1: number,
): { readonly u: number; readonly v: number; readonly pt: Point; readonly d2: number } {
  let u = clamp(startU, u0, u1);
  let v = clamp(startV, v0, v1);
  const spanU = Math.max(1e-12, u1 - u0);
  const spanV = Math.max(1e-12, v1 - v0);
  const epsU = 1e-6 * spanU;
  const epsV = 1e-6 * spanV;
  const tmpA = [0, 0, 0];
  const tmpB = [0, 0, 0];
  const tmpC = [0, 0, 0];
  const tx = target[0];
  const ty = target[1];
  const tz = target[2];
  for (let iter = 0; iter < 16; iter++) {
    let p: Point;
    let su: Point;
    let sv: Point;
    try {
      const d1 = evalD1(u, v);
      p = d1.point;
      su = d1.du;
      sv = d1.dv;
    } catch {
      // Exact C0 interior knot: fall back to central finite differences.
      evalInto(u, v, tmpA);
      p = [tmpA[0], tmpA[1], tmpA[2]];
      const ua = Math.max(u0, u - epsU);
      const ub = Math.min(u1, u + epsU);
      const va = Math.max(v0, v - epsV);
      const vb = Math.min(v1, v + epsV);
      evalInto(ub, v, tmpB);
      evalInto(ua, v, tmpC);
      const invU = 1 / Math.max(1e-14, ub - ua);
      su = [(tmpB[0] - tmpC[0]) * invU, (tmpB[1] - tmpC[1]) * invU, (tmpB[2] - tmpC[2]) * invU];
      evalInto(u, vb, tmpB);
      evalInto(u, va, tmpC);
      const invV = 1 / Math.max(1e-14, vb - va);
      sv = [(tmpB[0] - tmpC[0]) * invV, (tmpB[1] - tmpC[1]) * invV, (tmpB[2] - tmpC[2]) * invV];
    }
    const rx = tx - p[0];
    const ry = ty - p[1];
    const rz = tz - p[2];
    const curD2 = rx * rx + ry * ry + rz * rz;
    if (curD2 <= 1e-22) break;
    const su2 = lenSq(su);
    const sv2 = lenSq(sv);
    const gScale = Math.max(1e-12, su2, sv2);
    const reg = 1e-12 * gScale;
    const a00 = su2 + reg;
    const a01 = dot(su, sv);
    const a11 = sv2 + reg;
    const b0 = su[0] * rx + su[1] * ry + su[2] * rz;
    const b1 = sv[0] * rx + sv[1] * ry + sv[2] * rz;
    const det = a00 * a11 - a01 * a01;
    if (!(Math.abs(det) > 1e-24 * gScale * gScale)) break;
    let stepU = (a11 * b0 - a01 * b1) / det;
    let stepV = (-a01 * b0 + a00 * b1) / det;
    const normStep = Math.hypot(stepU / spanU, stepV / spanV);
    if (normStep > 0.25) {
      const s = 0.25 / normStep;
      stepU *= s;
      stepV *= s;
    }
    let accepted = false;
    let nextU = u;
    let nextV = v;
    for (let ls = 0; ls < 7; ls++) {
      const alpha = 1 / (1 << ls);
      const cu = clamp(u + alpha * stepU, u0, u1);
      const cv = clamp(v + alpha * stepV, v0, v1);
      evalInto(cu, cv, tmpA);
      const dx = tx - tmpA[0];
      const dy = ty - tmpA[1];
      const dz = tz - tmpA[2];
      if (dx * dx + dy * dy + dz * dz < curD2) {
        nextU = cu;
        nextV = cv;
        accepted = true;
        break;
      }
    }
    if (!accepted) break;
    const moved = Math.hypot((nextU - u) / spanU, (nextV - v) / spanV);
    u = nextU;
    v = nextV;
    if (moved < 1e-10) break;
  }
  evalInto(u, v, tmpA);
  const dx = tmpA[0] - tx;
  const dy = tmpA[1] - ty;
  const dz = tmpA[2] - tz;
  return { u, v, pt: [tmpA[0], tmpA[1], tmpA[2]], d2: dx * dx + dy * dy + dz * dz };
}

/** Exact point-to-triangle closest barycentric coordinates `(wb, wc)` on triangle `(A, B, C)` with squared distance. */
function closestPointOnTriangleUV(
  px: number, py: number, pz: number,
  pts: Float64Array, iA: number, iB: number, iC: number,
): { readonly wb: number; readonly wc: number; readonly d2: number } {
  const ax = pts[iA], ay = pts[iA + 1], az = pts[iA + 2];
  const abx = pts[iB] - ax, aby = pts[iB + 1] - ay, abz = pts[iB + 2] - az;
  const acx = pts[iC] - ax, acy = pts[iC + 1] - ay, acz = pts[iC + 2] - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  let wb = 0;
  let wc = 0;
  if (!(d1 <= 0 && d2 <= 0)) {
    const bpx = px - pts[iB], bpy = py - pts[iB + 1], bpz = pz - pts[iB + 2];
    const d3 = abx * bpx + aby * bpy + abz * bpz;
    const d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) {
      wb = 1;
    } else {
      const vc = d1 * d4 - d3 * d2;
      if (vc <= 0 && d1 >= 0 && d3 <= 0 && d1 - d3 > 0) {
        wb = d1 / (d1 - d3);
      } else {
        const cpx = px - pts[iC], cpy = py - pts[iC + 1], cpz = pz - pts[iC + 2];
        const d5 = abx * cpx + aby * cpy + abz * cpz;
        const d6 = acx * cpx + acy * cpy + acz * cpz;
        if (d6 >= 0 && d5 <= d6) {
          wc = 1;
        } else {
          const vb = d5 * d2 - d1 * d6;
          if (vb <= 0 && d2 >= 0 && d6 <= 0 && d2 - d6 > 0) {
            wc = d2 / (d2 - d6);
          } else {
            const va = d3 * d6 - d5 * d4;
            const eDen = (d4 - d3) + (d5 - d6);
            if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0 && eDen > 0) {
              const w = (d4 - d3) / eDen;
              wb = 1 - w;
              wc = w;
            } else {
              const sum = va + vb + vc;
              if (sum > 0) {
                const denom = 1 / sum;
                wb = vb * denom;
                wc = vc * denom;
              }
            }
          }
        }
      }
    }
  }
  const cx = ax + wb * abx + wc * acx - px;
  const cy = ay + wb * aby + wc * acy - py;
  const cz = az + wb * abz + wc * acz - pz;
  return { wb, wc, d2: cx * cx + cy * cy + cz * cz };
}

/**
 * Find closest `(u, v)` on `surface` to `target`.
 * - Seeded calls refine from `seed` via clamped, strictly backtracking Gauss-Newton.
 * - Unseeded calls scan an adaptive grid (`24×24` on general cubic surfaces, smaller on linear/quadratic
 *   analytic patches), refine up to 6 distinct 8-neighbor local-minimum basins, and if a narrow ravine
 *   leaves `gap > 1e-6`, also seed from the closest grid triangles' barycentric UV coordinates.
 */
export function projectPointToSurface(surface: Surface, target: Point, seed?: readonly [number, number]): { readonly u: number; readonly v: number; readonly pt: Point; readonly gap: number } {
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(surface);
  const evalInto = surfaceEvaluatorInto(surface);
  const evalD1 = surfaceD1Evaluator(surface);
  if (
    seed
    && Number.isFinite(seed[0]) && Number.isFinite(seed[1])
    && seed[0] >= u0 && seed[0] <= u1
    && seed[1] >= v0 && seed[1] <= v1
  ) {
    const refined = refineClosestPoint(evalInto, evalD1, target, seed[0], seed[1], u0, u1, v0, v1);
    return { u: refined.u, v: refined.v, pt: refined.pt, gap: Math.sqrt(refined.d2) };
  }

  const cu = surface.controlPoints.length;
  const cv = surface.controlPoints[0]?.length ?? 0;
  const nu = cu <= 2 && surface.degreeU <= 1 ? 4 : cu <= 3 && surface.degreeU <= 2 ? 8 : 24;
  const nv = cv <= 2 && surface.degreeV <= 1 ? 4 : cv <= 3 && surface.degreeV <= 2 ? 8 : 24;
  const spanU = Math.max(1e-12, u1 - u0);
  const spanV = Math.max(1e-12, v1 - v0);
  const stride = nv + 1;
  const count = (nu + 1) * stride;
  const gridD2 = new Float64Array(count);
  const gridPts = new Float64Array(count * 3);
  const uVals = new Float64Array(nu + 1);
  const vVals = new Float64Array(stride);
  for (let i = 0; i <= nu; i++) uVals[i] = u0 + (spanU * i) / nu;
  for (let j = 0; j <= nv; j++) vVals[j] = v0 + (spanV * j) / nv;

  const tx = target[0];
  const ty = target[1];
  const tz = target[2];
  const q = [0, 0, 0];
  let bestI = 0;
  let bestJ = 0;
  let bestD2 = Infinity;
  for (let i = 0; i <= nu; i++) {
    const uu = uVals[i];
    const rowOff = i * stride;
    for (let j = 0; j <= nv; j++) {
      const idx = rowOff + j;
      const pOff = idx * 3;
      evalInto(uu, vVals[j], q);
      gridPts[pOff] = q[0];
      gridPts[pOff + 1] = q[1];
      gridPts[pOff + 2] = q[2];
      const dx = q[0] - tx;
      const dy = q[1] - ty;
      const dz = q[2] - tz;
      const d2 = dx * dx + dy * dy + dz * dz;
      gridD2[idx] = d2;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestI = i;
        bestJ = j;
      }
    }
  }

  const localMins: { readonly i: number; readonly j: number; readonly d2: number }[] = [];
  for (let i = 0; i <= nu; i++) {
    const rowOff = i * stride;
    for (let j = 0; j <= nv; j++) {
      const c = gridD2[rowOff + j];
      let isMin = true;
      for (let di = -1; di <= 1 && isMin; di++) {
        const ni = i + di;
        if (ni < 0 || ni > nu) continue;
        const nRowOff = ni * stride;
        for (let dj = -1; dj <= 1; dj++) {
          if (!di && !dj) continue;
          const nj = j + dj;
          if (nj < 0 || nj > nv) continue;
          if (gridD2[nRowOff + nj] < c) {
            isMin = false;
            break;
          }
        }
      }
      if (isMin) localMins.push({ i, j, d2: c });
    }
  }
  localMins.sort((a, b) => a.d2 - b.d2);

  const MAX_SEEDS = 6;
  const minSep = 0.75 / Math.max(nu, nv);
  const seeds: { readonly u: number; readonly v: number }[] = [{ u: uVals[bestI], v: vVals[bestJ] }];
  for (const m of localMins) {
    if (seeds.length >= MAX_SEEDS) break;
    const su = uVals[m.i];
    const sv = vVals[m.j];
    if (seeds.every(s => Math.hypot((su - s.u) / spanU, (sv - s.v) / spanV) >= minSep)) {
      seeds.push({ u: su, v: sv });
    }
  }

  let best = refineClosestPoint(evalInto, evalD1, target, seeds[0].u, seeds[0].v, u0, u1, v0, v1);
  for (let k = 1; k < seeds.length; k++) {
    const cand = refineClosestPoint(evalInto, evalD1, target, seeds[k].u, seeds[k].v, u0, u1, v0, v1);
    if (cand.d2 < best.d2) best = cand;
  }

  // If a narrow ravine slipped between coarse grid vertices, also seed from the closest grid
  // triangles using the already-evaluated grid positions (zero extra surface evaluations).
  if (best.d2 > 1e-12) {
    const triCandidates: { readonly u: number; readonly v: number; readonly d2: number }[] = [];
    for (let i = 0; i < nu; i++) {
      const r0 = i * stride;
      const r1 = (i + 1) * stride;
      const ua = uVals[i];
      const ub = uVals[i + 1];
      for (let j = 0; j < nv; j++) {
        const va = vVals[j];
        const vb = vVals[j + 1];
        const p00 = (r0 + j) * 3;
        const p10 = (r1 + j) * 3;
        const p11 = (r1 + j + 1) * 3;
        const p01 = (r0 + j + 1) * 3;
        const t1 = closestPointOnTriangleUV(tx, ty, tz, gridPts, p00, p10, p11);
        triCandidates.push({
          u: ua + (t1.wb + t1.wc) * (ub - ua),
          v: va + t1.wc * (vb - va),
          d2: t1.d2,
        });
        const t2 = closestPointOnTriangleUV(tx, ty, tz, gridPts, p00, p11, p01);
        triCandidates.push({
          u: ua + t2.wb * (ub - ua),
          v: va + (t2.wb + t2.wc) * (vb - va),
          d2: t2.d2,
        });
      }
    }
    triCandidates.sort((a, b) => a.d2 - b.d2);
    const triSep = 0.5 / Math.max(nu, nv);
    const triSeeds: { readonly u: number; readonly v: number }[] = [];
    for (const tc of triCandidates) {
      if (triSeeds.length >= MAX_SEEDS) break;
      if (
        seeds.every(s => Math.hypot((tc.u - s.u) / spanU, (tc.v - s.v) / spanV) >= triSep)
        && triSeeds.every(s => Math.hypot((tc.u - s.u) / spanU, (tc.v - s.v) / spanV) >= triSep)
      ) {
        triSeeds.push({ u: tc.u, v: tc.v });
      }
    }
    for (const ts of triSeeds) {
      const cand = refineClosestPoint(evalInto, evalD1, target, ts.u, ts.v, u0, u1, v0, v1);
      if (cand.d2 < best.d2) best = cand;
    }
  }
  return { u: best.u, v: best.v, pt: best.pt, gap: Math.sqrt(best.d2) };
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
  const faceByLoop = indexFieldById(brep.loops, 'face');
  const { faces: faceById, loops: loopById, coedges: coedgeById, edges: edgeById } = brepMaps(brep);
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
    if (!isNurbsFace(face)) continue;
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
      if (!adjFace || !isNurbsFace(adjFace)) {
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
          const ang = Math.acos(clamp(dot(nCorner, nAdj), -1, 1)) * (180 / Math.PI);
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
