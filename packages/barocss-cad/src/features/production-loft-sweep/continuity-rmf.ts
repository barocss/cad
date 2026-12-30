/**
 * Production Loft & Sweep Controls (#3492) — RMF frames, face G1/G2 boundary derivatives, Hermite eval, and ring meshing.
 */
import {
  BrepError,
  lineCurve,
  loopVectorArea,
  type Brep,
  type BrepFace,
} from '../../brep/brep-core.js';
import { faceGeometry } from '../../brep/analytic-boolean.js';
import { evaluateCurveD1, evaluateSurfaceD1 } from '../../core/derivatives.js';
import { curveDomain, evaluateCurve, surfaceDomain } from '../../core/math.js';
import { evaluateSurfaceD2 } from '../../core/second-derivatives.js';
import { addScaled, cross, dir3, dist, dot, dotSub, len, neg, scale, sub, subScaled, unit, unitCross } from '../../core/vec3.js';
import { brepFromTriangles } from '../../mesh/mesh-brep.js';
import { triangulatePolygonWithHoles } from '../../brep/brep-tessellate.js';
import { geometryScaleMM } from '../../numeric-policy.js';
import type { Curve, Point, XY } from '../../types.js';
import type {
  LoftEndContinuityKind,
  ProductionLoftEndCondition,
  RmfFrame,
} from './types.js';
import { prodLoftSafeId, prodLoftSafeUnit } from './profile-sampling.js';

export function computeRmfFramesAlongCurve(curve: Curve, sampleCount: number, initialX?: Point): RmfFrame[] {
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
      T.push(dir3(evaluateCurve(curve, uNext), evaluateCurve(curve, uPrev)));
    }
  }
  const ref0: Point = initialX ?? (Math.abs(T[0][2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]);
  let xProj = subScaled(ref0, T[0], dot(ref0, T[0]));
  if (len(xProj) < 1e-6) {
    const alt: Point = Math.abs(T[0][0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    xProj = subScaled(alt, T[0], dot(alt, T[0]));
  }
  const X: Point[] = [unit(xProj)];
  for (let k = 0; k < sampleCount; k++) {
    const v1 = sub(P[k + 1], P[k]);
    const c1 = dot(v1, v1);
    if (!(c1 > 1e-24)) {
      X.push(X[k]);
      continue;
    }
    const rL = addScaled(X[k], v1, (-2 / c1) * dot(v1, X[k]));
    const tL = addScaled(T[k], v1, (-2 / c1) * dot(v1, T[k]));
    const v2 = sub(T[k + 1], tL);
    const c2 = dot(v2, v2);
    const xNext = c2 > 1e-24 ? addScaled(rL, v2, (-2 / c2) * dot(v2, rL)) : rL;
    X.push(unit(subScaled(xNext, T[k + 1], dot(xNext, T[k + 1]))));
  }
  const frames: RmfFrame[] = [];
  for (let k = 0; k <= sampleCount; k++) {
    frames.push({
      point: P[k],
      tangent: T[k],
      xAxis: X[k],
      yAxis: unitCross(T[k], X[k]),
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
      const tRaw = subScaled(preferredDir, g.n, dot(preferredDir, g.n));
      const t = len(tRaw) > 1e-9 ? scale(unit(tRaw), sign) : scale(unit(preferredDir), sign);
      return { tangent: t, curvatureVec: [0, 0, 0] };
    }
    if (g.kind === 'cylinder') {
      const d = sub(pt, g.c);
      const rad = subScaled(d, g.a, dot(d, g.a));
      const rl = len(rad);
      const n = rl > 1e-12 ? scale(rad, g.out / rl) : g.a;
      const tRaw = subScaled(preferredDir, n, dot(preferredDir, n));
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
      const tRaw = subScaled(preferredDir, n, dot(preferredDir, n));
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

export function evalCubicHermite(p0: Point, p1: Point, m0: Point, m1: Point, t: number): Point {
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

export function evalQuinticHermite(
  p0: Point,
  p1: Point,
  m0: Point,
  m1: Point,
  a0: Point,
  a1: Point,
  t: number,
): Point {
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

export function computeEndBoundaryDerivatives(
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
      const dir = dot(sectionFrameNormal, chordDir) >= 0 ? sectionFrameNormal : neg(sectionFrameNormal);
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

export function buildWatertightLoftBrepFromRings(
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
    const e1 = unitCross(ref, nVec);
    const e2 = cross(nVec, e1);
    const poly2: XY[] = firstPts.map(p => [dotSub(p, c, e1), dotSub(p, c, e2)]);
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
    const e1 = unitCross(ref, nVec);
    const e2 = cross(nVec, e1);
    const poly2: XY[] = lastPts.map(p => [dotSub(p, c, e1), dotSub(p, c, e2)]);
    const tris = triangulatePolygonWithHoles(poly2, []);
    for (const [ta, tb, tc] of tris) {
      idx.push(lastIdx[ta], lastIdx[tb], lastIdx[tc]);
    }
  }

  return brepFromTriangles(pos, idx, { id: prodLoftSafeId(id), maximumTriangles: 400_000 });
}
