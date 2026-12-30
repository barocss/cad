import { type Brep, type BrepEdge, type BrepFace, orientSense } from '../../brep/brep-core.js';
import { computeUnwrappedArcSpan } from '../../core/kernel-ssot-utils.js';
import { curveDomain, evaluateCurve } from '../../core/math.js';
import { cross, dot, len, scale, sub, dist, subScaled, dotSub, div3 } from '../../core/vec3.js';
import type { Point } from '../../types.js';
import { isStraightCurve, normalOf, type Use } from '../edge-finish-reach.js';
import type { RolloverTopology } from './types.js';
import { canonicalFacePairKey } from './topology.js';
import { baseFaceNameOf } from './defeature-refillet.js';

export interface CurvedSeamFaceReach {
  readonly reachMM: number;
  readonly isClosedPlanarCap: boolean;
}

export function sampleEdgeMidPoints(edge: BrepEdge, count: number): { readonly p: Point; readonly t: Point }[] {
  const [t0, t1] = curveDomain(edge.curve);
  const dt = t1 - t0;
  const h = Math.max(1e-6 * dt, 1e-9);
  const out: { readonly p: Point; readonly t: Point }[] = [];
  for (let i = 0; i < count; i++) {
    const u = t0 + ((i + 0.5) / count) * dt;
    const p = evaluateCurve(edge.curve, u);
    const ua = Math.max(t0, u - h);
    const ub = Math.min(t1, u + h);
    const tangent = sub(evaluateCurve(edge.curve, ub), evaluateCurve(edge.curve, ua));
    const tLen = len(tangent);
    if (tLen > 1e-12) {
      out.push({ p, t: div3(tangent, tLen) });
    }
  }
  return out;
}

export function collectFaceBoundaryPoints(
  body: Brep,
  face: BrepFace,
  edgeById: ReadonlyMap<string, BrepEdge>,
  loopById: ReadonlyMap<string, Brep['loops'][number]>,
  coById: ReadonlyMap<string, Brep['coedges'][number]>,
): {
  readonly points: readonly Point[];
  readonly segments: readonly { readonly a: Point; readonly b: Point; readonly edgeId: string; readonly edgeName: string; readonly loopId: string }[];
  readonly diagMM: number;
} {
  const points: Point[] = [];
  const segments: { readonly a: Point; readonly b: Point; readonly edgeId: string; readonly edgeName: string; readonly loopId: string }[] = [];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const addPt = (p: Point): void => {
    points.push(p);
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[2] < minZ) minZ = p[2];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
    if (p[2] > maxZ) maxZ = p[2];
  };
  for (let li = 0; li < face.loops.length; li++) {
    const lp = loopById.get(face.loops[li]);
    if (!lp) continue;
    for (let ci = 0; ci < lp.coedges.length; ci++) {
      const co = coById.get(lp.coedges[ci]);
      if (!co) continue;
      const e = edgeById.get(co.edge);
      if (!e) continue;
      const ename = e.name ?? e.id;
      const [t0, t1] = curveDomain(e.curve);
      const nSeg = isStraightCurve(e.curve) ? 2 : 16;
      let prev = evaluateCurve(e.curve, t0);
      addPt(prev);
      for (let s = 1; s <= nSeg; s++) {
        const cur = evaluateCurve(e.curve, t0 + (s / nSeg) * (t1 - t0));
        addPt(cur);
        segments.push({ a: prev, b: cur, edgeId: e.id, edgeName: ename, loopId: lp.id });
        prev = cur;
      }
    }
  }
  const diagMM = Number.isFinite(minX)
    ? Math.max(1e-6, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ))
    : 1e-6;
  return { points, segments, diagMM };
}

/**
 * Compute the minimal covering circular angular span (in `[0, 2π]`) of a set of angles (radians)
 * using the Layer 0 SSOT `computeUnwrappedArcSpan` (`2π - maxGap`). Immune to `±π` and `0 / 2π` branch cuts.
 */
export function computeCircularArcSpanRad(angles: readonly number[]): number {
  return computeUnwrappedArcSpan(angles);
}

export function estimateCurvedSeamFaceReachMM(
  body: Brep,
  topo: RolloverTopology,
  edge: BrepEdge,
  use: Use,
  loopById: ReadonlyMap<string, Brep['loops'][number]>,
  coById: ReadonlyMap<string, Brep['coedges'][number]>,
): CurvedSeamFaceReach {
  const face = use.face;
  const g = use.geometry;
  const { points, segments, diagMM } = collectFaceBoundaryPoints(body, face, topo.edgeById, loopById, coById);
  const edgeSamples = sampleEdgeMidPoints(edge, 8);
  const edgeKey = canonicalFacePairKey(edge.name ?? edge.id);
  const tol = Math.max(1e-5, 10 * topo.tol);

  // Determine whether `edge` (plus its same-pair split siblings and coplanar self-seams) forms the sole outer loop of a planar disk cap.
  let isClosedPlanarCap = false;
  if (g.kind === 'plane' && face.loops.length === 1) {
    const outerLp = loopById.get(face.loops[0]);
    const faceBase = baseFaceNameOf(face.name ?? face.id);
    if (outerLp && outerLp.coedges.length > 0) {
      let allSameRimOrSeam = true;
      for (let ci = 0; ci < outerLp.coedges.length; ci++) {
        const co = coById.get(outerLp.coedges[ci]);
        const e = co ? topo.edgeById.get(co.edge) : undefined;
        if (!e) { allSameRimOrSeam = false; break; }
        if (e.id === edge.id || canonicalFacePairKey(e.name ?? e.id) === edgeKey) continue;
        // Allow coplanar split seams (e.g. revolve 180-deg half-cap diameter edge where both adjacent faces share the same plane).
        const eUses = topo.usesOf.get(e.id) ?? [];
        const isCoplanarSeam =
          eUses.length === 2
          && eUses[0].geometry.kind === 'plane'
          && eUses[1].geometry.kind === 'plane'
          && dot(eUses[0].geometry.n, eUses[1].geometry.n) > 1 - 1e-6
          && (
            baseFaceNameOf(eUses[0].face.name ?? eUses[0].face.id) === faceBase
            && baseFaceNameOf(eUses[1].face.name ?? eUses[1].face.id) === faceBase
          );
        if (!isCoplanarSeam) {
          allSameRimOrSeam = false;
          break;
        }
      }
      isClosedPlanarCap = allSameRimOrSeam;
    }
  }

  // Case 1: Planar face meeting a curved seam — cast 2D rays in plane along inward face direction `w`.
  if (g.kind === 'plane') {
    const n = g.n;
    let minHit = Infinity;
    for (let si = 0; si < edgeSamples.length; si++) {
      const { p, t } = edgeSamples[si];
      const tCo = orientSense(t, use.sense);
      const wRaw = cross(n, tCo);
      const wLen = len(wRaw);
      if (wLen <= 1e-12) continue;
      const w = div3(wRaw, wLen);
      const vAxis = cross(n, w);
      let sampleHit = Infinity;
      for (let k = 0; k < segments.length; k++) {
        const seg = segments[k];
        const da = sub(seg.a, p);
        const db = sub(seg.b, p);
        const ua = dot(da, w), va = dot(da, vAxis);
        const ub = dot(db, w), vb = dot(db, vAxis);
        // Check if segment straddles the positive u-ray (v = 0, u > tol).
        if ((va > tol && vb > tol) || (va < -tol && vb < -tol)) continue;
        const dv = vb - va;
        let uHit: number;
        if (Math.abs(dv) <= 1e-12) {
          uHit = Math.min(ua, ub);
        } else {
          const alpha = -va / dv;
          if (alpha < -1e-6 || alpha > 1 + 1e-6) continue;
          uHit = ua + alpha * (ub - ua);
        }
        if (uHit <= tol) continue;
        const sameRim = seg.edgeId === edge.id || canonicalFacePairKey(seg.edgeName) === edgeKey;
        const effHit = sameRim ? 0.5 * uHit : uHit;
        if (effHit < sampleHit) sampleHit = effHit;
      }
      if (Number.isFinite(sampleHit) && sampleHit < minHit) minHit = sampleHit;
    }
    const reachMM = Number.isFinite(minHit) ? minHit : 0.5 * diagMM;
    return { reachMM: Math.max(1e-6, reachMM), isClosedPlanarCap };
  }

  // Case 2: Cylindrical face — finite analytic upper bound from axial span + cylinder radius/circumference.
  if (g.kind === 'cylinder') {
    const axis = g.a;
    let hMin = Infinity, hMax = -Infinity;
    for (let i = 0; i < points.length; i++) {
      const h = dotSub(points[i], g.c, axis);
      if (h < hMin) hMin = h;
      if (h > hMax) hMax = h;
    }
    const axialSpan = Number.isFinite(hMin) ? Math.max(1e-6, hMax - hMin) : diagMM;
    const circBound = Math.max(1e-6, Math.PI * g.r);
    let minReach = Infinity;
    for (let si = 0; si < edgeSamples.length; si++) {
      const { p, t } = edgeSamples[si];
      const n = normalOf(g, p);
      if (!n) continue;
      const tCo = orientSense(t, use.sense);
      const wRaw = cross(n, tCo);
      const wLen = len(wRaw);
      if (wLen <= 1e-12) continue;
      const w = div3(wRaw, wLen);
      const wa = dot(w, axis);
      const wc = Math.sqrt(Math.max(0, 1 - wa * wa));
      let sampleBound = Infinity;
      if (Math.abs(wa) > 0.15 && Number.isFinite(hMin)) {
        const hP = dotSub(p, g.c, axis);
        const dAx = (wa > 0 ? Math.max(0, hMax - hP) : Math.max(0, hP - hMin)) / Math.abs(wa);
        if (dAx > tol && dAx < sampleBound) sampleBound = dAx;
      }
      if (wc > 0.15) {
        const dCirc = circBound / wc;
        if (dCirc < sampleBound) sampleBound = dCirc;
      }
      if (Number.isFinite(sampleBound) && sampleBound < minReach) minReach = sampleBound;
    }
    const fallback = Math.min(Math.max(axialSpan, g.r), Math.max(diagMM, g.r));
    const reachMM = Number.isFinite(minReach) ? Math.min(minReach, Math.max(axialSpan, circBound)) : fallback;
    return { reachMM: Math.max(1e-6, reachMM), isClosedPlanarCap: false };
  }

  // Case 3: Surface of revolution (cone, torus, sphere, revolved fillet) — analytic meridian + arc-radius bound.
  if (g.kind === 'revolution') {
    const rev = g.R;
    const pr = rev.profile;
    if (pr.kind === 'line') {
      const dRho = pr.q[0] - pr.p[0];
      const dH = pr.q[1] - pr.p[1];
      const mLen = Math.hypot(dRho, dH);
      if (mLen > 1e-12) {
        const ur = dRho / mLen, uh = dH / mLen;
        let sMin = Infinity, sMax = -Infinity;
        for (let i = 0; i < points.length; i++) {
          const d = sub(points[i], rev.c);
          const h = dot(d, rev.a);
          const rho = dist(d, scale(rev.a, h));
          const s = (rho - pr.p[0]) * ur + (h - pr.p[1]) * uh;
          if (s < sMin) sMin = s;
          if (s > sMax) sMax = s;
        }
        const meridianSpan = Number.isFinite(sMin) ? Math.max(1e-6, sMax - sMin) : mLen;
        let minReach = Infinity;
        for (let si = 0; si < edgeSamples.length; si++) {
          const { p, t } = edgeSamples[si];
          const n = normalOf(g, p);
          if (!n) continue;
          const tCo = orientSense(t, use.sense);
          const wRaw = cross(n, tCo);
          const wLen = len(wRaw);
          if (wLen <= 1e-12) continue;
          const w = div3(wRaw, wLen);
          const d = sub(p, rev.c);
          const h = dot(d, rev.a);
          const off = subScaled(d, rev.a, h);
          const rho = len(off);
          const er = rho > 1e-12 ? div3(off, rho) : rev.e1;
          const m3 = [er[0] * ur + rev.a[0] * uh, er[1] * ur + rev.a[1] * uh, er[2] * ur + rev.a[2] * uh] as Point;
          const wm = dot(w, m3);
          if (Math.abs(wm) > 0.15 && Number.isFinite(sMin)) {
            const sP = (rho - pr.p[0]) * ur + (h - pr.p[1]) * uh;
            const dM = (wm > 0 ? Math.max(0, sMax - sP) : Math.max(0, sP - sMin)) / Math.abs(wm);
            if (dM > tol && dM < minReach) minReach = dM;
          }
        }
        const reachMM = Number.isFinite(minReach) ? Math.min(minReach, meridianSpan) : meridianSpan;
        return { reachMM: Math.max(1e-6, reachMM), isClosedPlanarCap: false };
      }
    } else {
      // Spherical / toroidal / revolved-fillet arc profile: bounded by arc radius * ±π-safe circular meridian angular span.
      const rArc = Math.max(1e-6, pr.r);
      const angles: number[] = [];
      for (let i = 0; i < points.length; i++) {
        const d = sub(points[i], rev.c);
        const h = dot(d, rev.a);
        const rho = dist(d, scale(rev.a, h));
        const dr = rho - pr.c[0];
        const dh = h - pr.c[1];
        if (Math.hypot(dr, dh) <= 1e-9) continue;
        angles.push(Math.atan2(dh, dr));
      }
      const rawSweep = computeCircularArcSpanRad(angles);
      const sweep = angles.length >= 2 ? Math.min(Math.max(rawSweep, 1e-3), 2 * Math.PI) : Math.PI;
      const reachMM = Math.min(rArc * sweep, diagMM);
      return { reachMM: Math.max(1e-6, reachMM), isClosedPlanarCap: false };
    }
  }

  // Case 4: General NURBS / freeform face — bounded by face boundary projection along inward tangent & bbox diagonal.
  return { reachMM: Math.max(1e-6, diagMM), isClosedPlanarCap: false };
}
