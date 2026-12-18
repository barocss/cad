import { curveDomain, curveEvaluator, surfaceEvaluator } from '../core/math.js';
import { add, cross, dist, dot, len, scale, sub, unit } from '../core/vec3.js';
import { normalOut, to2, to3, type GFace, type P3, type Surf } from '../brep/analytic-surface.js';
import { regionRings } from '../brep/analytic-boolean.js';
import type { Brep } from '../brep/brep-core.js';
import { locateInRegion, regionBox, regionInteriorPoint, segAt as segAt2, type CurveRegion2, type CurveSegment2, type XY } from '../brep/curved-arrangement.js';
import type { Curve, Point } from '../types.js';
import { orthonormalBasis, projectPointOntoFaces, rayIntersectionsInRange, type TargetFace } from './project-curve.js';
import { type SurfaceEmbossProjection, SurfaceEmbossError, point3DistSq, segmentDistanceSq3, safeSurfaceNormalOutward } from './surface-emboss-projection.js';

function aabbOverlaps3(
  aMin: readonly [number, number, number],
  aMax: readonly [number, number, number],
  bMinX: number, bMinY: number, bMinZ: number,
  bMaxX: number, bMaxY: number, bMaxZ: number,
  pad: number,
): boolean {
  return aMin[0] - pad <= bMaxX && aMax[0] + pad >= bMinX
    && aMin[1] - pad <= bMaxY && aMax[1] + pad >= bMinY
    && aMin[2] - pad <= bMaxZ && aMax[2] + pad >= bMinZ;
}

/** Collect dense boundary + interior 2D sample coordinates covering the entire trimmed footprint. */
function collectClearanceSamples2D(region: CurveRegion2, baseTol: number): XY[] {
  const samples: XY[] = [];
  for (const ring of regionRings(region)) {
    for (const seg of ring) {
      const steps = seg.kind === 'line' ? 8 : 16;
      for (let k = 0; k <= steps; k++) {
        const pt = segAt2(seg, k / steps);
        const prev = samples.length ? samples[samples.length - 1] : null;
        if (prev && Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) <= 1e-9) continue;
        samples.push(pt);
      }
    }
  }
  const [x0, y0, x1, y1] = regionBox(region);
  const gridM = 12;
  for (let i = 1; i < gridM; i++) {
    const x = x0 + ((x1 - x0) * i) / gridM;
    for (let j = 1; j < gridM; j++) {
      const y = y0 + ((y1 - y0) * j) / gridM;
      if (locateInRegion([x, y], region, baseTol) === 'in') samples.push([x, y]);
    }
  }
  const pin = regionInteriorPoint(region);
  if (pin) samples.push(pin);
  return samples;
}

/** Minimum eigenvalue of surface offset Jacobian (I + sigma * depth * dN) at interior UV samples + full-footprint solid clearance screen. */
export function checkOffsetCurvatureAndClearance(
  tf: TargetFace,
  gf: GFace,
  region: CurveRegion2,
  origSurf: Surf,
  signedDepth: number,
  allSolidTargets: readonly TargetFace[],
  targetFaceIdSet: ReadonlySet<string>,
  brepVertices: Brep['vertices'],
  targetVertexIdSet: ReadonlySet<string>,
  scaleMM: number,
  baseTol: number,
): number {
  const nrm = (u: number, v: number) => safeSurfaceNormalOutward(tf, u, v);
  const ev = surfaceEvaluator(tf.surface);
  const domU = tf.domain.u, domV = tf.domain.v;
  const ku = origSurf.kind === 'nurbs' ? origSurf.ku : 1;
  const kv = origSurf.kind === 'nurbs' ? origSurf.kv : 1;

  // Sample interior region grid in UV for NURBS offset curvature check
  const sampleUVs: [number, number][] = [];
  if (origSurf.kind === 'nurbs') {
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const ring of regionRings(region)) for (const s of ring) for (let k = 0; k <= 8; k++) {
      const q = segAt2(s, k / 8);
      const u = q[0] / ku, v = q[1] / kv;
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    const M = 6;
    for (let i = 1; i < M; i++) {
      const u = u0 + ((u1 - u0) * i) / M;
      for (let j = 1; j < M; j++) {
        const v = v0 + ((v1 - v0) * j) / M;
        if (locateInRegion([u * ku, v * kv], region, baseTol) === 'in') sampleUVs.push([u, v]);
      }
    }
    const pin = regionInteriorPoint(region);
    if (pin) sampleUVs.push([pin[0] / ku, pin[1] / kv]);
  }

  let minRatio = Infinity;
  const hU = Math.max(1e-5, 1e-4 * (domU[1] - domU[0]));
  const hV = Math.max(1e-5, 1e-4 * (domV[1] - domV[0]));

  for (const [uRaw, vRaw] of sampleUVs) {
    const u = Math.min(domU[1] - 2 * hU, Math.max(domU[0] + 2 * hU, uRaw));
    const v = Math.min(domV[1] - 2 * hV, Math.max(domV[0] + 2 * hV, vRaw));
    const n0 = nrm(u, v);
    const pPu = ev(u + hU, v), pMu = ev(u - hU, v);
    const pPv = ev(u, v + hV), pMv = ev(u, v - hV);
    const Su = scale(sub(pPu, pMu), 0.5 / hU);
    const Sv = scale(sub(pPv, pMv), 0.5 / hV);
    if (len(cross(Su, Sv)) <= 1e-12) continue;

    const oPu = add(pPu, scale(nrm(u + hU, v), signedDepth));
    const oMu = add(pMu, scale(nrm(u - hU, v), signedDepth));
    const oPv = add(pPv, scale(nrm(u, v + hV), signedDepth));
    const oMv = add(pMv, scale(nrm(u, v - hV), signedDepth));
    const Ou = scale(sub(oPu, oMu), 0.5 / hU);
    const Ov = scale(sub(oPv, oMv), 0.5 / hV);

    // Express in orthonormal tangent frame (E1, E2) and compute 2x2 operator A: T -> O_T
    const E1 = unit(Su);
    const E2 = unit(cross(n0, E1));
    const t11 = dot(Su, E1), t12 = dot(Sv, E1);
    const t21 = dot(Su, E2), t22 = dot(Sv, E2);
    const detT = t11 * t22 - t12 * t21;
    if (Math.abs(detT) <= 1e-14) continue;

    const o11 = dot(Ou, E1), o12 = dot(Ov, E1);
    const o21 = dot(Ou, E2), o22 = dot(Ov, E2);
    // W = O * T^{-1}
    const w11 = (o11 * t22 - o12 * t21) / detT;
    const w12 = (-o11 * t12 + o12 * t11) / detT;
    const w21 = (o21 * t22 - o22 * t21) / detT;
    const w22 = (-o21 * t12 + o22 * t11) / detT;
    const sym12 = 0.5 * (w12 + w21);
    const tr = w11 + w22;
    const disc = Math.sqrt(Math.max(0, (w11 - w22) * (w11 - w22) + 4 * sym12 * sym12));
    const l1 = 0.5 * (tr - disc), l2 = 0.5 * (tr + disc);
    minRatio = Math.min(minRatio, l1, l2);
    if (l1 <= 1e-3 || l2 <= 1e-3) {
      throw new SurfaceEmbossError(
        'GEOMETRY',
        'SURFACE_EMBOSS_SELF_INTERSECT',
        'offset surface folds or self-intersects at extreme curvature (depth exceeds minimum principal curvature radius).',
      );
    }
  }

  // Check 3D solid clearance along signed normal across the entire footprint (boundary + interior)
  const clearance2Ds = collectClearanceSamples2D(region, baseTol);
  if (clearance2Ds.length && allSolidTargets.length) {
    const absDepth = Math.abs(signedDepth);
    const aabbPad = Math.max(1e-2, 10 * baseTol);
    const minS = Math.max(1e-4, 4 * baseTol);
    const maxS = absDepth + baseTol;
    const seamTol = Math.max(5e-4, 15 * baseTol);
    const rays: { readonly p3: Point; readonly nVec: Point; readonly rayDir: Point; readonly pEnd: Point }[] = [];
    let rMinX = Infinity, rMinY = Infinity, rMinZ = Infinity;
    let rMaxX = -Infinity, rMaxY = -Infinity, rMaxZ = -Infinity;

    for (const xy of clearance2Ds) {
      const p3 = to3({ surf: origSurf }, xy);
      const nVec = origSurf.kind === 'nurbs'
        ? safeSurfaceNormalOutward(tf, xy[0] / ku, xy[1] / kv)
        : normalOut(gf, p3);
      const rayDir = signedDepth >= 0 ? nVec : scale(nVec, -1);
      const pEnd = add(p3, scale(rayDir, absDepth));
      rays.push({ p3, nVec, rayDir, pEnd });
      rMinX = Math.min(rMinX, p3[0], pEnd[0]); rMinY = Math.min(rMinY, p3[1], pEnd[1]); rMinZ = Math.min(rMinZ, p3[2], pEnd[2]);
      rMaxX = Math.max(rMaxX, p3[0], pEnd[0]); rMaxY = Math.max(rMaxY, p3[1], pEnd[1]); rMaxZ = Math.max(rMaxZ, p3[2], pEnd[2]);
    }

    const regionTargets: TargetFace[] = [];
    for (const o of allSolidTargets) {
      if (aabbOverlaps3(o.gface.min, o.gface.max, rMinX, rMinY, rMinZ, rMaxX, rMaxY, rMaxZ, aabbPad)) {
        regionTargets.push(o);
      }
    }

    if (regionTargets.length) {
      const throwCollision = (): never => {
        throw new SurfaceEmbossError(
          'GEOMETRY',
          'SURFACE_EMBOSS_SELF_INTERSECT',
          signedDepth < 0
            ? 'deboss depth penetrates through or collides with another face of the solid.'
            : 'emboss height collides with another face of the solid.',
        );
      };

      for (const ray of rays) {
        const { p3, nVec, rayDir, pEnd } = ray;
        const sMinX = Math.min(p3[0], pEnd[0]), sMinY = Math.min(p3[1], pEnd[1]), sMinZ = Math.min(p3[2], pEnd[2]);
        const sMaxX = Math.max(p3[0], pEnd[0]), sMaxY = Math.max(p3[1], pEnd[1]), sMaxZ = Math.max(p3[2], pEnd[2]);
        const rayTargets: TargetFace[] = [];
        for (const o of regionTargets) {
          if (aabbOverlaps3(o.gface.min, o.gface.max, sMinX, sMinY, sMinZ, sMaxX, sMaxY, sMaxZ, aabbPad)) {
            rayTargets.push(o);
          }
        }
        if (!rayTargets.length) continue;
        const clearBasis = orthonormalBasis(rayDir);
        const hits = rayIntersectionsInRange(rayTargets, p3, rayDir, clearBasis, minS, maxS);
        for (const hit of hits) {
          const hitTarget = allSolidTargets[hit.faceIndex];
          const isSameSurfaceSeam = (hitTarget.face.id === tf.face.id || targetFaceIdSet.has(hitTarget.face.id))
            && hit.paramS <= seamTol && dist(hit.point, p3) <= seamTol && dot(hit.normal, nVec) > 0.9;
          if (!isSameSurfaceSeam) throwCollision();
        }
      }

      // Check for pre-existing non-target vertices engulfed strictly inside the swept offset volume
      for (const v of brepVertices) {
        if (targetVertexIdSet.has(v.id)) continue;
        const [vx, vy, vz] = v.point;
        if (vx < rMinX - aabbPad || vx > rMaxX + aabbPad
          || vy < rMinY - aabbPad || vy > rMaxY + aabbPad
          || vz < rMinZ - aabbPad || vz > rMaxZ + aabbPad) continue;
        const h = projectPointOntoFaces([tf], v.point, 'closest-point', null, null, null);
        if (!h) continue;
        const diff = sub(v.point, h.point);
        const d = len(diff);
        if (d < minS || d > maxS) continue;
        const expectedDir = signedDepth >= 0 ? h.normal : scale(h.normal, -1);
        if (dot(diff, expectedDir) / d <= 0.999) continue;
        if (locateInRegion(to2(gf, h.point), region, baseTol) === 'out') continue;
        throwCollision();
      }
    }
  }

  return Number.isFinite(minRatio) ? minRatio : 1;
}

function segMinDistSq2(seg: CurveSegment2, pt: XY): number {
  let best = Infinity;
  const N = seg.kind === 'line' ? 1 : 8;
  let prev = segAt2(seg, 0);
  for (let i = 1; i <= N; i++) {
    const cur = segAt2(seg, i / N);
    const vx = cur[0] - prev[0], vy = cur[1] - prev[1];
    const vv = vx * vx + vy * vy;
    const t = vv > 1e-24 ? Math.max(0, Math.min(1, ((pt[0] - prev[0]) * vx + (pt[1] - prev[1]) * vy) / vv)) : 0;
    const dx = pt[0] - (prev[0] + vx * t), dy = pt[1] - (prev[1] + vy * t);
    const d2 = dx * dx + dy * dy;
    if (d2 < best) best = d2;
    prev = cur;
  }
  return best;
}

/** Tolerance-free signed 2D region clearance (+ inside, 0 on boundary, - outside). */
export function signed2dClearance(region: CurveRegion2, pt: XY): number {
  let bestSq = Infinity;
  for (const ring of regionRings(region)) {
    for (const seg of ring) {
      const d2 = segMinDistSq2(seg, pt);
      if (d2 < bestSq) bestSq = d2;
    }
  }
  const d = Math.sqrt(bestSq);
  const loc = locateInRegion(pt, region, 1e-12);
  if (loc === 'boundary') return 0;
  return loc === 'in' ? d : -d;
}

export function rayMissDist(q: Point, pHit: Point, projection: SurfaceEmbossProjection, dir: Point | null): number {
  if (projection === 'along-direction' && dir) {
    const v = sub(pHit, q);
    const perp = sub(v, scale(dir, dot(v, dir)));
    return len(perp);
  }
  return dist(q, pHit);
}

/** Snap a face-transition seam point onto the exact shared B-rep edge curve between two adjacent faces. */
export function findSeamEdgePoint(
  brep: Brep,
  faceIdA: string,
  faceIdB: string,
  targetPt: Point,
  maxDist: number,
): Point | null {
  const edgeIdsA = new Set<string>();
  const edgeById = new Map<string, (typeof brep.edges)[number]>();
  for (const e of brep.edges) edgeById.set(e.id, e);
  const loopFace = new Map<string, string>();
  for (const l of brep.loops) loopFace.set(l.id, l.face);
  for (const ce of brep.coedges) {
    const fid = loopFace.get(ce.loop);
    if (fid === faceIdA) edgeIdsA.add(ce.edge);
  }
  const shared: (typeof brep.edges)[number][] = [];
  const seen = new Set<string>();
  for (const ce of brep.coedges) {
    const fid = loopFace.get(ce.loop);
    if (fid === faceIdB && edgeIdsA.has(ce.edge) && !seen.has(ce.edge)) {
      seen.add(ce.edge);
      const e = edgeById.get(ce.edge);
      if (e) shared.push(e);
    }
  }
  let bestPt: Point | null = null;
  let bestD = maxDist;
  for (const e of shared) {
    const evC = curveEvaluator(e.curve);
    const [d0, d1] = curveDomain(e.curve);
    const N = 48;
    let bestU = d0, bestSq = Infinity;
    for (let i = 0; i <= N; i++) {
      const u = d0 + ((d1 - d0) * i) / N;
      const d2 = point3DistSq(evC(u), targetPt);
      if (d2 < bestSq) { bestSq = d2; bestU = u; }
    }
    let step = (d1 - d0) / N;
    for (let it = 0; it < 20; it++) {
      const uL = Math.max(d0, bestU - step);
      const uR = Math.min(d1, bestU + step);
      const dL = point3DistSq(evC(uL), targetPt);
      const dR = point3DistSq(evC(uR), targetPt);
      if (dL < bestSq) { bestSq = dL; bestU = uL; }
      else if (dR < bestSq) { bestSq = dR; bestU = uR; }
      step *= 0.5;
    }
    const d = Math.sqrt(bestSq);
    if (d <= bestD) { bestD = d; bestPt = evC(bestU); }
  }
  return bestPt;
}

function sliceSeg2(seg: CurveSegment2, u0: number, u1: number): CurveSegment2 {
  const tag = seg.tag;
  if (seg.kind === 'line') {
    return { kind: 'line', a: segAt2(seg, u0), b: segAt2(seg, u1), ...(tag ? { tag } : {}) };
  }
  if (seg.kind === 'arc') {
    return { ...seg, t0: seg.t0 + seg.sweep * u0, sweep: seg.sweep * (u1 - u0) };
  }
  const dt = seg.t1 - seg.t0;
  return { kind: 'curve', f: seg.f, t0: seg.t0 + dt * u0, t1: seg.t0 + dt * u1, ...(tag ? { tag } : {}) };
}

/** Eliminate T-junctions on shared non-cut internal seams between adjacent subdivided/multi-patch cap regions. */
export function splitInteriorTJunctions<T extends { readonly brepIdx: number; readonly region: CurveRegion2; readonly key: P3 }>(
  subs: readonly T[],
  allBaseFaces: readonly GFace[],
  snapTol: number,
): T[] {
  if (subs.length <= 1) return [...subs];
  const verts: Point[] = [];
  const snapSq = snapTol * snapTol;
  for (const sub of subs) {
    const gf = allBaseFaces[sub.brepIdx];
    for (const ring of regionRings(sub.region)) {
      for (const seg of ring) {
        for (const p of [to3(gf, segAt2(seg, 0)), to3(gf, segAt2(seg, 1))]) {
          if (!verts.some(v => point3DistSq(v, p) <= snapSq * 0.25)) verts.push(p);
        }
      }
    }
  }
  const splitRing = (gf: GFace, ring: readonly CurveSegment2[]): CurveSegment2[] => {
    const out: CurveSegment2[] = [];
    for (const seg of ring) {
      if (seg.tag?.startsWith('embcut:')) { out.push(seg); continue; }
      const p0 = to3(gf, segAt2(seg, 0)), p1 = to3(gf, segAt2(seg, 1));
      if (dist(p0, p1) <= snapTol) { out.push(seg); continue; }
      const splits: number[] = [];
      for (const v of verts) {
        if (point3DistSq(v, p0) <= snapSq || point3DistSq(v, p1) <= snapSq) continue;
        let bestSegK = -1, bestChordSq = Infinity;
        const pts32 = Array.from({ length: 33 }, (_, k) => to3(gf, segAt2(seg, k / 32)));
        for (let k = 0; k < 32; k++) {
          const a = pts32[k], b = pts32[k + 1];
          const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
          const vv = abx * abx + aby * aby + abz * abz;
          const s = vv > 1e-24 ? Math.max(0, Math.min(1, ((v[0] - a[0]) * abx + (v[1] - a[1]) * aby + (v[2] - a[2]) * abz) / vv)) : 0;
          const dx = v[0] - (a[0] + abx * s), dy = v[1] - (a[1] + aby * s), dz = v[2] - (a[2] + abz * s);
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < bestChordSq) { bestChordSq = d2; bestSegK = k; }
        }
        const segSpan = dist(p0, p1) / 32;
        if (bestSegK >= 0 && bestChordSq <= Math.max(snapSq * 64, segSpan * segSpan + snapSq * 16)) {
          let lo = Math.max(1e-6, (bestSegK - 0.5) / 32);
          let hi = Math.min(1 - 1e-6, (bestSegK + 1.5) / 32);
          for (let it = 0; it < 20; it++) {
            const m1 = (2 * lo + hi) / 3, m2 = (lo + 2 * hi) / 3;
            const d1 = point3DistSq(to3(gf, segAt2(seg, m1)), v);
            const d2 = point3DistSq(to3(gf, segAt2(seg, m2)), v);
            if (d1 < d2) hi = m2; else lo = m1;
          }
          const uFinal = 0.5 * (lo + hi);
          const pMin = to3(gf, segAt2(seg, uFinal));
          if (point3DistSq(pMin, v) <= snapSq && point3DistSq(pMin, p0) > snapSq && point3DistSq(pMin, p1) > snapSq) {
            splits.push(uFinal);
          }
        }
      }
      if (!splits.length) { out.push(seg); continue; }
      splits.sort((a, b) => a - b);
      const unique: number[] = [];
      for (const u of splits) {
        if (!unique.length || u - unique[unique.length - 1] > 1e-4) unique.push(u);
      }
      let prevU = 0;
      for (const u of unique) {
        out.push(sliceSeg2(seg, prevU, u));
        prevU = u;
      }
      out.push(sliceSeg2(seg, prevU, 1));
    }
    return out;
  };
  return subs.map(sub => {
    const gf = allBaseFaces[sub.brepIdx];
    const outer = splitRing(gf, sub.region.outer);
    const holes = sub.region.holes.map(h => splitRing(gf, h));
    return { ...sub, region: { outer, holes } };
  });
}

/** Check if 3D segments on non-adjacent offset edges come too close or intersect. */
export function checkOffsetBoundarySelfIntersection(curves: readonly Curve[], tol: number): void {
  const chains = curves.map((c) => {
    const [d0, d1] = curveDomain(c);
    const ev = curveEvaluator(c);
    return Array.from({ length: 17 }, (_, k) => ev(d0 + ((d1 - d0) * k) / 16));
  });
  const tolSq = tol * tol;
  for (let a = 0; a < chains.length; a++) {
    const ca = chains[a];
    for (let i = 0; i < ca.length - 1; i++) {
      for (let j = i + 2; j < ca.length - 1; j++) {
        if (segmentDistanceSq3(ca[i], ca[i + 1], ca[j], ca[j + 1]) <= tolSq) {
          throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_SELF_INTERSECT', 'offset boundary curve self-intersects on the curved surface.');
        }
      }
    }
    for (let b = a + 1; b < chains.length; b++) {
      const cb = chains[b];
      for (let i = 0; i < ca.length - 1; i++) {
        for (let j = 0; j < cb.length - 1; j++) {
          // Allow shared corner endpoints between adjacent chains
          const sharedStart = point3DistSq(ca[i], cb[j]) <= tolSq * 100 || point3DistSq(ca[i], cb[j + 1]) <= tolSq * 100;
          const sharedEnd = point3DistSq(ca[i + 1], cb[j]) <= tolSq * 100 || point3DistSq(ca[i + 1], cb[j + 1]) <= tolSq * 100;
          if (sharedStart || sharedEnd) continue;
          const d2 = segmentDistanceSq3(ca[i], ca[i + 1], cb[j], cb[j + 1]);
          if (d2 <= tolSq) {
            const fP = (p: Point) => `[${p.map(v => v.toFixed(3)).join(',')}]`;
            throw new SurfaceEmbossError(
              'GEOMETRY',
              'SURFACE_EMBOSS_SELF_INTERSECT',
              `offset boundary curves cross or collide at high curvature (a=${a},b=${b},i=${i},j=${j},d=${Math.sqrt(d2).toExponential(2)},ca=[${fP(ca[0])}->${fP(ca[16])}],cb=[${fP(cb[0])}->${fP(cb[16])}]).`,
            );
          }
        }
      }
    }
  }
}

export function buildFaceAdjacency(brep: Brep): Map<string, Set<string>> {
  const adj = new Map<string, Set<string>>();
  const loopMap = new Map(brep.loops.map(l => [l.id, l]));
  const coedgeMap = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeMap = new Map(brep.edges.map(e => [e.id, e]));
  const facesByEdge = new Map<string, Set<string>>();
  const facesByVertex = new Map<string, Set<string>>();

  const addIncident = (map: Map<string, Set<string>>, key: string, faceId: string) => {
    let set = map.get(key);
    if (!set) { set = new Set(); map.set(key, set); }
    set.add(faceId);
  };

  for (const f of brep.faces) {
    adj.set(f.id, new Set());
    for (const lid of f.loops) {
      const lp = loopMap.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const ce = coedgeMap.get(cid);
        if (!ce) continue;
        addIncident(facesByEdge, ce.edge, f.id);
        const ed = edgeMap.get(ce.edge);
        if (ed) {
          addIncident(facesByVertex, ed.vertices[0], f.id);
          addIncident(facesByVertex, ed.vertices[1], f.id);
        }
      }
    }
  }

  const linkGroup = (group: Set<string>) => {
    if (group.size < 2) return;
    const arr = [...group];
    for (let i = 0; i < arr.length; i++) {
      const aSet = adj.get(arr[i])!;
      for (let j = i + 1; j < arr.length; j++) {
        aSet.add(arr[j]);
        adj.get(arr[j])!.add(arr[i]);
      }
    }
  };
  for (const g of facesByEdge.values()) linkGroup(g);
  for (const g of facesByVertex.values()) linkGroup(g);
  return adj;
}

function pointInTri2D(
  px: number, py: number,
  ax: number, ay: number, bx: number, by: number, cx: number, cy: number,
  signedMargin: number,
): boolean {
  const area2 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (Math.abs(area2) <= 1e-24) return false;
  const s = area2 > 0 ? 1 : -1;
  const c0 = s * ((bx - ax) * (py - ay) - (by - ay) * (px - ax));
  const c1 = s * ((cx - bx) * (py - by) - (cy - by) * (px - bx));
  const c2 = s * ((ax - cx) * (py - cy) - (ay - cy) * (px - cx));
  const l0 = Math.hypot(bx - ax, by - ay);
  const l1 = Math.hypot(cx - bx, cy - by);
  const l2 = Math.hypot(ax - cx, ay - cy);
  if (signedMargin > 0) {
    return c0 > signedMargin * l0 && c1 > signedMargin * l1 && c2 > signedMargin * l2;
  }
  return c0 >= signedMargin * l0 && c1 >= signedMargin * l1 && c2 >= signedMargin * l2;
}

function pointOnSeg2D(px: number, py: number, ax: number, ay: number, bx: number, by: number, eps: number): boolean {
  const minX = Math.min(ax, bx) - eps, maxX = Math.max(ax, bx) + eps;
  const minY = Math.min(ay, by) - eps, maxY = Math.max(ay, by) + eps;
  if (px < minX || px > maxX || py < minY || py > maxY) return false;
  const dx = bx - ax, dy = by - ay;
  const l = Math.hypot(dx, dy);
  if (l <= 1e-18) return Math.hypot(px - ax, py - ay) <= eps;
  return Math.abs(dx * (py - ay) - dy * (px - ax)) <= eps * l;
}

function seg2DIntersect(
  ax0: number, ay0: number, ax1: number, ay1: number,
  bx0: number, by0: number, bx1: number, by1: number,
  eps: number,
): boolean {
  if (Math.max(ax0, ax1) + eps < Math.min(bx0, bx1) || Math.max(bx0, bx1) + eps < Math.min(ax0, ax1)) return false;
  if (Math.max(ay0, ay1) + eps < Math.min(by0, by1) || Math.max(by0, by1) + eps < Math.min(ay0, ay1)) return false;
  const adx = ax1 - ax0, ady = ay1 - ay0, bdx = bx1 - bx0, bdy = by1 - by0;
  const la = Math.hypot(adx, ady), lb = Math.hypot(bdx, bdy);
  const o1 = adx * (by0 - ay0) - ady * (bx0 - ax0);
  const o2 = adx * (by1 - ay0) - ady * (bx1 - ax0);
  const o3 = bdx * (ay0 - by0) - bdy * (ax0 - bx0);
  const o4 = bdx * (ay1 - by0) - bdy * (ax1 - bx0);
  const e1 = eps * la, e2 = eps * lb;
  if (((o1 > e1 && o2 < -e1) || (o1 < -e1 && o2 > e1)) && ((o3 > e2 && o4 < -e2) || (o3 < -e2 && o4 > e2))) return true;
  if (Math.abs(o1) <= e1 && pointOnSeg2D(bx0, by0, ax0, ay0, ax1, ay1, eps)) return true;
  if (Math.abs(o2) <= e1 && pointOnSeg2D(bx1, by1, ax0, ay0, ax1, ay1, eps)) return true;
  if (Math.abs(o3) <= e2 && pointOnSeg2D(ax0, ay0, bx0, by0, bx1, by1, eps)) return true;
  if (Math.abs(o4) <= e2 && pointOnSeg2D(ax1, ay1, bx0, by0, bx1, by1, eps)) return true;
  return false;
}

function projectDropAxis(
  p0: number, p1: number, p2: number, dropAxis: 0 | 1 | 2,
): readonly [number, number] {
  return dropAxis === 0 ? [p1, p2] : dropAxis === 1 ? [p0, p2] : [p0, p1];
}

function seg2DIntersectsTri2D(
  px: number, py: number, qx: number, qy: number,
  b0x: number, b0y: number, b1x: number, b1y: number, b2x: number, b2y: number,
  eps: number,
): boolean {
  if (seg2DIntersect(px, py, qx, qy, b0x, b0y, b1x, b1y, eps)) return true;
  if (seg2DIntersect(px, py, qx, qy, b1x, b1y, b2x, b2y, eps)) return true;
  if (seg2DIntersect(px, py, qx, qy, b2x, b2y, b0x, b0y, eps)) return true;
  if (pointInTri2D(px, py, b0x, b0y, b1x, b1y, b2x, b2y, -eps)) return true;
  if (pointInTri2D(qx, qy, b0x, b0y, b1x, b1y, b2x, b2y, -eps)) return true;
  return false;
}

function edgeCrossesTri3(
  px: number, py: number, pz: number,
  qx: number, qy: number, qz: number,
  dp: number, dq: number,
  b0x: number, b0y: number, b0z: number,
  b1x: number, b1y: number, b1z: number,
  b2x: number, b2y: number, b2z: number,
  ux: number, uy: number, uz: number,
  dropAxis: 0 | 1 | 2,
  planeEps: number,
  minT: number,
  sharedBIdx: number,
): boolean {
  if ((dp > planeEps && dq > planeEps) || (dp < -planeEps && dq < -planeEps)) return false;
  if (Math.abs(dp) <= planeEps && Math.abs(dq) <= planeEps) {
    const [p2x, p2y] = projectDropAxis(px, py, pz, dropAxis);
    const [q2x, q2y] = projectDropAxis(qx, qy, qz, dropAxis);
    const [t0x, t0y] = projectDropAxis(b0x, b0y, b0z, dropAxis);
    const [t1x, t1y] = projectDropAxis(b1x, b1y, b1z, dropAxis);
    const [t2x, t2y] = projectDropAxis(b2x, b2y, b2z, dropAxis);
    if (minT <= 0) return seg2DIntersectsTri2D(p2x, p2y, q2x, q2y, t0x, t0y, t1x, t1y, t2x, t2y, planeEps);
    const sx = p2x + minT * (q2x - p2x), sy = p2y + minT * (q2y - p2y);
    const mx = 0.5 * (sx + q2x), my = 0.5 * (sy + q2y);
    if (pointInTri2D(mx, my, t0x, t0y, t1x, t1y, t2x, t2y, planeEps)) return true;
    const oA = sharedBIdx === 0 ? 1 : 0;
    const oB = sharedBIdx === 2 ? 1 : 2;
    const ox0 = oA === 0 ? t0x : t1x;
    const oy0 = oA === 0 ? t0y : t1y;
    const ox1 = oB === 1 ? t1x : t2x;
    const oy1 = oB === 1 ? t1y : t2y;
    return seg2DIntersect(sx, sy, q2x, q2y, ox0, oy0, ox1, oy1, planeEps);
  }
  const denom = dp - dq;
  if (Math.abs(denom) <= 1e-24) return false;
  const t = Math.min(1, Math.max(0, dp / denom));
  if (t < minT) return false;
  const x = px + t * (qx - px), y = py + t * (qy - py), z = pz + t * (qz - pz);
  const bx = [b0x, b1x, b2x], by = [b0y, b1y, b2y], bz = [b0z, b1z, b2z];
  for (let k = 0; k < 3; k++) {
    const k1 = (k + 1) % 3;
    const ex = bx[k1] - bx[k], ey = by[k1] - by[k], ez = bz[k1] - bz[k];
    const wx = x - bx[k], wy = y - by[k], wz = z - bz[k];
    const side = (ey * wz - ez * wy) * ux + (ez * wx - ex * wz) * uy + (ex * wy - ey * wx) * uz;
    if (side < -planeEps * Math.hypot(ex, ey, ez)) return false;
  }
  return true;
}

function shareOneCoplanarOverlap2D(
  apx: readonly number[], apy: readonly number[], sa: number,
  bpx: readonly number[], bpy: readonly number[], eps: number,
): boolean {
  const sa1 = (sa + 1) % 3, sa2 = (sa + 2) % 3;
  const q0x = bpx[0], q0y = bpy[0], q1x = bpx[1], q1y = bpy[1], q2x = bpx[2], q2y = bpy[2];
  return seg2DIntersectsTri2D(apx[sa1], apy[sa1], apx[sa2], apy[sa2], q0x, q0y, q1x, q1y, q2x, q2y, eps)
    || pointInTri2D(0.5 * (apx[sa] + apx[sa1]), 0.5 * (apy[sa] + apy[sa1]), q0x, q0y, q1x, q1y, q2x, q2y, eps)
    || pointInTri2D(0.5 * (apx[sa] + apx[sa2]), 0.5 * (apy[sa] + apy[sa2]), q0x, q0y, q1x, q1y, q2x, q2y, eps)
    || pointInTri2D((apx[0] + apx[1] + apx[2]) / 3, (apy[0] + apy[1] + apy[2]) / 3, q0x, q0y, q1x, q1y, q2x, q2y, eps);
}

export function trianglesImproperlyIntersect(
  P: Float64Array,
  I: Uint32Array,
  ta: number,
  tb: number,
  isAdj: boolean,
  scaleMM: number,
): boolean {
  const ia0 = 3 * I[3 * ta], ia1 = 3 * I[3 * ta + 1], ia2 = 3 * I[3 * ta + 2];
  const ib0 = 3 * I[3 * tb], ib1 = 3 * I[3 * tb + 1], ib2 = 3 * I[3 * tb + 2];
  const a0x = P[ia0], a0y = P[ia0 + 1], a0z = P[ia0 + 2];
  const a1x = P[ia1], a1y = P[ia1 + 1], a1z = P[ia1 + 2];
  const a2x = P[ia2], a2y = P[ia2 + 1], a2z = P[ia2 + 2];
  const b0x = P[ib0], b0y = P[ib0 + 1], b0z = P[ib0 + 2];
  const b1x = P[ib1], b1y = P[ib1 + 1], b1z = P[ib1 + 2];
  const b2x = P[ib2], b2y = P[ib2 + 1], b2z = P[ib2 + 2];

  const ae1x = a1x - a0x, ae1y = a1y - a0y, ae1z = a1z - a0z;
  const ae2x = a2x - a0x, ae2y = a2y - a0y, ae2z = a2z - a0z;
  const nAx = ae1y * ae2z - ae1z * ae2y, nAy = ae1z * ae2x - ae1x * ae2z, nAz = ae1x * ae2y - ae1y * ae2x;
  const nALen = Math.hypot(nAx, nAy, nAz);

  const be1x = b1x - b0x, be1y = b1y - b0y, be1z = b1z - b0z;
  const be2x = b2x - b0x, be2y = b2y - b0y, be2z = b2z - b0z;
  const nBx = be1y * be2z - be1z * be2y, nBy = be1z * be2x - be1x * be2z, nBz = be1x * be2y - be1y * be2x;
  const nBLen = Math.hypot(nBx, nBy, nBz);

  const minArea = 1e-11 * scaleMM * scaleMM;
  if (nALen <= minArea || nBLen <= minArea) return false;

  const uAx = nAx / nALen, uAy = nAy / nALen, uAz = nAz / nALen;
  const uBx = nBx / nBLen, uBy = nBy / nBLen, uBz = nBz / nBLen;

  let sharedCount = 0;
  let matchA0 = -1, matchA1 = -1, matchA2 = -1;
  let matchB0 = -1, matchB1 = -1, matchB2 = -1;
  if (isAdj) {
    const matchTolSq = Math.max(1e-22, 1e-18 * scaleMM * scaleMM);
    const ax = [a0x, a1x, a2x], ay = [a0y, a1y, a2y], az = [a0z, a1z, a2z];
    const bx = [b0x, b1x, b2x], by = [b0y, b1y, b2y], bz = [b0z, b1z, b2z];
    const mA = [-1, -1, -1], mB = [-1, -1, -1];
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        if (mB[j] >= 0) continue;
        const dx = ax[i] - bx[j], dy = ay[i] - by[j], dz = az[i] - bz[j];
        if (dx * dx + dy * dy + dz * dz <= matchTolSq) {
          mA[i] = j; mB[j] = i; sharedCount++;
          break;
        }
      }
    }
    if (sharedCount === 3) return true;
    matchA0 = mA[0]; matchA1 = mA[1]; matchA2 = mA[2];
    matchB0 = mB[0]; matchB1 = mB[1]; matchB2 = mB[2];
  }

  const planeEps = Math.max(1e-8, 1e-8 * scaleMM);
  const da0 = (a0x - b0x) * uBx + (a0y - b0y) * uBy + (a0z - b0z) * uBz;
  const da1 = (a1x - b0x) * uBx + (a1y - b0y) * uBy + (a1z - b0z) * uBz;
  const da2 = (a2x - b0x) * uBx + (a2y - b0y) * uBy + (a2z - b0z) * uBz;
  if ((da0 > planeEps && da1 > planeEps && da2 > planeEps) || (da0 < -planeEps && da1 < -planeEps && da2 < -planeEps)) {
    return false;
  }

  const db0 = (b0x - a0x) * uAx + (b0y - a0y) * uAy + (b0z - a0z) * uAz;
  const db1 = (b1x - a0x) * uAx + (b1y - a0y) * uAy + (b1z - a0z) * uAz;
  const db2 = (b2x - a0x) * uAx + (b2y - a0y) * uAy + (b2z - a0z) * uAz;
  if ((db0 > planeEps && db1 > planeEps && db2 > planeEps) || (db0 < -planeEps && db1 < -planeEps && db2 < -planeEps)) {
    return false;
  }

  const absUx = Math.abs(uBx), absUy = Math.abs(uBy), absUz = Math.abs(uBz);
  const dropB: 0 | 1 | 2 = absUx >= absUy && absUx >= absUz ? 0 : absUy >= absUz ? 1 : 2;
  const absAx = Math.abs(uAx), absAy = Math.abs(uAy), absAz = Math.abs(uAz);
  const dropA: 0 | 1 | 2 = absAx >= absAy && absAx >= absAz ? 0 : absAy >= absAz ? 1 : 2;

  const isCoplanar = Math.abs(da0) <= planeEps && Math.abs(da1) <= planeEps && Math.abs(da2) <= planeEps;
  if (isCoplanar) {
    const [p0x, p0y] = projectDropAxis(a0x, a0y, a0z, dropB);
    const [p1x, p1y] = projectDropAxis(a1x, a1y, a1z, dropB);
    const [p2x, p2y] = projectDropAxis(a2x, a2y, a2z, dropB);
    const [q0x, q0y] = projectDropAxis(b0x, b0y, b0z, dropB);
    const [q1x, q1y] = projectDropAxis(b1x, b1y, b1z, dropB);
    const [q2x, q2y] = projectDropAxis(b2x, b2y, b2z, dropB);
    if (sharedCount === 0) {
      return seg2DIntersectsTri2D(p0x, p0y, p1x, p1y, q0x, q0y, q1x, q1y, q2x, q2y, planeEps)
        || seg2DIntersectsTri2D(p1x, p1y, p2x, p2y, q0x, q0y, q1x, q1y, q2x, q2y, planeEps)
        || seg2DIntersectsTri2D(p2x, p2y, p0x, p0y, q0x, q0y, q1x, q1y, q2x, q2y, planeEps)
        || pointInTri2D(q0x, q0y, p0x, p0y, p1x, p1y, p2x, p2y, -planeEps);
    }
    const apx = [p0x, p1x, p2x], apy = [p0y, p1y, p2y];
    const bpx = [q0x, q1x, q2x], bpy = [q0y, q1y, q2y];
    const mA = [matchA0, matchA1, matchA2];
    const mB = [matchB0, matchB1, matchB2];
    if (sharedCount === 2) {
      const aOpp = mA.indexOf(-1), bOpp = mB.indexOf(-1);
      const s0 = aOpp === 0 ? 1 : 0, s1 = aOpp === 2 ? 1 : 2;
      const vx = apx[s1] - apx[s0], vy = apy[s1] - apy[s0];
      const eLen = Math.hypot(vx, vy);
      const ca = vx * (apy[aOpp] - apy[s0]) - vy * (apx[aOpp] - apx[s0]);
      const cb = vx * (bpy[bOpp] - apy[s0]) - vy * (bpx[bOpp] - apx[s0]);
      return ca * cb > planeEps * planeEps * eLen * eLen;
    }
    const sa = mA[0] >= 0 ? 0 : mA[1] >= 0 ? 1 : 2;
    const sb = mB[0] >= 0 ? 0 : mB[1] >= 0 ? 1 : 2;
    return shareOneCoplanarOverlap2D(apx, apy, sa, bpx, bpy, planeEps)
      || shareOneCoplanarOverlap2D(bpx, bpy, sb, apx, apy, planeEps);
  }

  if (sharedCount === 2) return false;

  const ax = [a0x, a1x, a2x], ay = [a0y, a1y, a2y], az = [a0z, a1z, a2z], da = [da0, da1, da2];
  const bx = [b0x, b1x, b2x], by = [b0y, b1y, b2y], bz = [b0z, b1z, b2z], db = [db0, db1, db2];

  if (sharedCount === 0) {
    for (let e = 0; e < 3; e++) {
      const e1 = (e + 1) % 3;
      if (edgeCrossesTri3(ax[e], ay[e], az[e], ax[e1], ay[e1], az[e1], da[e], da[e1], b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z, uBx, uBy, uBz, dropB, planeEps, 0, -1)) return true;
      if (edgeCrossesTri3(bx[e], by[e], bz[e], bx[e1], by[e1], bz[e1], db[e], db[e1], a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z, uAx, uAy, uAz, dropA, planeEps, 0, -1)) return true;
    }
    return false;
  }

  const mA = [matchA0, matchA1, matchA2];
  const mB = [matchB0, matchB1, matchB2];
  const sa = mA[0] >= 0 ? 0 : mA[1] >= 0 ? 1 : 2;
  const sb = mB[0] >= 0 ? 0 : mB[1] >= 0 ? 1 : 2;
  const sa1 = (sa + 1) % 3, sa2 = (sa + 2) % 3;
  const sb1 = (sb + 1) % 3, sb2 = (sb + 2) % 3;

  if (edgeCrossesTri3(ax[sa1], ay[sa1], az[sa1], ax[sa2], ay[sa2], az[sa2], da[sa1], da[sa2], b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z, uBx, uBy, uBz, dropB, planeEps, 0, sb)) return true;
  if (edgeCrossesTri3(bx[sb1], by[sb1], bz[sb1], bx[sb2], by[sb2], bz[sb2], db[sb1], db[sb2], a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z, uAx, uAy, uAz, dropA, planeEps, 0, sa)) return true;

  const minIncT = 1e-5;
  if (edgeCrossesTri3(ax[sa], ay[sa], az[sa], ax[sa1], ay[sa1], az[sa1], da[sa], da[sa1], b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z, uBx, uBy, uBz, dropB, planeEps, minIncT, sb)) return true;
  if (edgeCrossesTri3(ax[sa], ay[sa], az[sa], ax[sa2], ay[sa2], az[sa2], da[sa], da[sa2], b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z, uBx, uBy, uBz, dropB, planeEps, minIncT, sb)) return true;
  if (edgeCrossesTri3(bx[sb], by[sb], bz[sb], bx[sb1], by[sb1], bz[sb1], db[sb], db[sb1], a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z, uAx, uAy, uAz, dropA, planeEps, minIncT, sa)) return true;
  if (edgeCrossesTri3(bx[sb], by[sb], bz[sb], bx[sb2], by[sb2], bz[sb2], db[sb], db[sb2], a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z, uAx, uAy, uAz, dropA, planeEps, minIncT, sa)) return true;
  return false;
}
