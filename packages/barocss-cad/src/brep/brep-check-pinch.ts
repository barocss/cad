import { curveDomain, curveEvaluator, surfaceDomain, surfaceEvaluator } from '../core/math.js';
import { add, cross, dist, dot, scale, solve3, sub, unit, addScaled, subScaled, dotSub, dir3, len, unitCross, div3, lenSq, reject3 } from '../core/vec3.js';
import type { Point, XY } from '../types.js';
import type { Brep, BrepCoedge, BrepFace, BrepVertex } from './brep-core.js';
import type { Maps } from './brep-check-geometry.js';

import { appendToMapArray, isFiniteNum, incMapCount } from '../core/kernel-ssot-utils.js';

import {
  cachedBrepEntityMaps,
  getPreindexedBrepTopology,
  orientSense,
  coedgeEndVertex,
  isNurbsFace,
  type BooleanCertifiedFrozenScope,
} from './brep-types-internal.js';

let _pinchDeps!: PinchCheckDeps;
export interface PinchCheckDeps {
  normalAt: (face: Brep['faces'][number], x: Point) => Point | null;
  planeMapper: (face: BrepFace) => { uv(p: Point, hint: XY | null): XY; gap(p: Point, q: XY): number; closed: boolean; planar: boolean; ku: number; kv: number } | null;
  surfaceMapper: (face: BrepFace) => { uv(p: Point, hint: XY | null): XY; gap(p: Point, q: XY): number; closed: boolean; planar: boolean; ku: number; kv: number };
  segmentDistance: (x: Point, a: Point, b: Point) => number;
}

const BCG_X_AXIS: Point = [1, 0, 0];
const BCG_Y_AXIS: Point = [0, 1, 0];
const BCG_GRID_3 = [0.2, 0.5, 0.8] as const;
const _curvedCpBoxCache = new WeakMap<readonly (readonly Point[])[], Float64Array>();

function surfaceControlNetBox(cps: readonly (readonly Point[])[], cacheable: boolean): Float64Array {
  if (cacheable) {
    const hit = _curvedCpBoxCache.get(cps);
    if (hit) return hit;
  }
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let ri = 0; ri < cps.length; ri++) {
    const row = cps[ri];
    for (let ci = 0; ci < row.length; ci++) {
      const p = row[ci];
      if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
      if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
    }
  }
  const box = new Float64Array([minX, minY, minZ, maxX, maxY, maxZ]);
  if (cacheable) _curvedCpBoxCache.set(cps, box);
  return box;
}

type CurvedCarrier =
  | { readonly kind: 'sphere'; readonly center: Point; readonly radius: number; readonly outward: 1 | -1 }
  | { readonly kind: 'cylinder'; readonly origin: Point; readonly axis: Point; readonly radius: number; readonly outward: 1 | -1 };

function orientedFaceNormalAt(face: BrepFace, pt: Point): Point | null {
  const a = face.analytic;
  if (a) {
    if (a.kind === 'plane') return unit(a.normal);
    if (a.kind === 'cylinder') {
      const rel = sub(pt, a.origin);
      const perp = subScaled(rel, a.axis, dot(rel, a.axis));
      const pl = len(perp);
      return pl > 1e-12 ? scale(perp, a.outward / pl) : null;
    }
    if (a.kind === 'sphere') {
      const rel = sub(pt, a.center);
      const rl = len(rel);
      return rl > 1e-12 ? scale(rel, a.outward / rl) : null;
    }
    if (a.kind === 'cone') {
      const rel = sub(pt, a.origin);
      const perp = subScaled(rel, a.axis, dot(rel, a.axis));
      const pl = len(perp);
      if (!(pl > 1e-12)) return null;
      const er = div3(perp, pl);
      const raw = subScaled(scale(er, Math.cos(a.halfAngle)), a.axis, Math.sin(a.halfAngle));
      return scale(unit(raw), a.outward);
    }
    if (a.kind === 'torus') {
      const rel = sub(pt, a.center);
      const perp = subScaled(rel, a.axis, dot(rel, a.axis));
      const pl = len(perp);
      if (!(pl > 1e-12)) return null;
      const tc = addScaled(a.center, perp, a.majorRadius / pl);
      const raw = sub(pt, tc);
      const rl = len(raw);
      return rl > 1e-12 ? scale(raw, a.outward / rl) : null;
    }
  }
  if (!isNurbsFace(face)) return null;
  const n = _pinchDeps.normalAt(face, pt);
  if (!n) return null;
  return orientSense(n, face.sense);
}

function solve3x3(
  a00: number, a01: number, a02: number, b0: number,
  a10: number, a11: number, a12: number, b1: number,
  a20: number, a21: number, a22: number, b2: number,
): Point | null {
  return solve3([[a00, a01, a02], [a10, a11, a12], [a20, a21, a22]], [b0, b1, b2], 1e-18);
}

function inferCurvedCarrier(face: BrepFace): CurvedCarrier | null {
  const a = face.analytic;
  if (a) {
    if (a.kind === 'sphere') return { kind: 'sphere', center: a.center, radius: a.radius, outward: a.outward };
    if (a.kind === 'cylinder') return { kind: 'cylinder', origin: a.origin, axis: unit(a.axis), radius: a.radius, outward: a.outward };
    return null;
  }
  if (!isNurbsFace(face) || _pinchDeps.planeMapper(face) !== null) return null;
  const S = face.surface;
  const at = surfaceEvaluator(S);
  const { u: U, v: V } = surfaceDomain(S);
  const ptAt = (fu: number, fv: number): Point => at(U[0] + (U[1] - U[0]) * fu, V[0] + (V[1] - V[0]) * fv);
  const pMid = ptAt(0.5, 0.5);
  const nMid = orientedFaceNormalAt(face, pMid);
  if (!nMid) return null;

  if (S.degreeU === 1 || S.degreeV === 1) {
    const alongV = S.degreeV === 1;
    const r1 = alongV ? sub(ptAt(0.25, 0.8), ptAt(0.25, 0.2)) : sub(ptAt(0.8, 0.25), ptAt(0.2, 0.25));
    const r2 = alongV ? sub(ptAt(0.75, 0.8), ptAt(0.75, 0.2)) : sub(ptAt(0.8, 0.75), ptAt(0.2, 0.75));
    const l1 = len(r1), l2 = len(r2);
    if (l1 > 1e-9 && l2 > 1e-9) {
      const ax: Point = div3(r1, l1);
      const ax2: Point = div3(r2, l2);
      const cx = cross(ax, ax2);
      if (len(cx) <= 1e-5) {
        const ref = Math.abs(ax[0]) < 0.9 ? BCG_X_AXIS : BCG_Y_AXIS;
        const e1 = unitCross(ax, ref), e2 = unitCross(ax, e1);
        const q0 = alongV ? ptAt(0.15, 0.5) : ptAt(0.5, 0.15);
        const q1 = alongV ? ptAt(0.5, 0.5) : ptAt(0.5, 0.5);
        const q2 = alongV ? ptAt(0.85, 0.5) : ptAt(0.5, 0.85);
        const x1 = dotSub(q1, q0, e1), y1 = dotSub(q1, q0, e2);
        const x2 = dotSub(q2, q0, e1), y2 = dotSub(q2, q0, e2);
        const d2 = 2 * (x1 * y2 - y1 * x2);
        if (Math.abs(d2) > 1e-12) {
          const s1 = x1 * x1 + y1 * y1, s2 = x2 * x2 + y2 * y2;
          const ux = (s1 * y2 - y1 * s2) / d2, uy = (x1 * s2 - s1 * x2) / d2;
          const r = Math.hypot(ux, uy);
          const origin = add(q0, addScaled(scale(e1, ux), e2, uy));
          let ok = r > 1e-9;
          const fitTol = 1e-5 * Math.max(1, r);
          for (let gi = 0; gi < BCG_GRID_3.length && ok; gi++) {
            for (let gj = 0; gj < BCG_GRID_3.length; gj++) {
              const gp = ptAt(BCG_GRID_3[gi], BCG_GRID_3[gj]);
              const d = sub(gp, origin);
              const perp = reject3(d, ax);
              if (Math.abs(len(perp) - r) > fitTol) { ok = false; break; }
            }
          }
          if (ok) {
            const relMid = sub(pMid, origin);
            const perpMid = reject3(relMid, ax);
            const outward: 1 | -1 = dot(nMid, perpMid) >= 0 ? 1 : -1;
            return { kind: 'cylinder', origin, axis: ax, radius: r, outward };
          }
        }
      }
    }
  }

  const p0 = ptAt(0.15, 0.2), p1 = ptAt(0.85, 0.2), p2 = ptAt(0.2, 0.85), p3 = ptAt(0.65, 0.6);
  const n0 = lenSq(p0);
  const d1 = sub(p1, p0), d2 = sub(p2, p0), d3 = sub(p3, p0);
  const center = solve3x3(
    2 * d1[0], 2 * d1[1], 2 * d1[2], lenSq(p1) - n0,
    2 * d2[0], 2 * d2[1], 2 * d2[2], lenSq(p2) - n0,
    2 * d3[0], 2 * d3[1], 2 * d3[2], lenSq(p3) - n0,
  );
  if (center) {
    const r = dist(p0, center);
    let ok = r > 1e-9;
    const fitTol = 1e-5 * Math.max(1, r);
    for (let gi = 0; gi < BCG_GRID_3.length && ok; gi++) {
      for (let gj = 0; gj < BCG_GRID_3.length; gj++) {
        if (Math.abs(dist(ptAt(BCG_GRID_3[gi], BCG_GRID_3[gj]), center) - r) > fitTol) { ok = false; break; }
      }
    }
    if (ok) {
      const outward: 1 | -1 = dot(nMid, sub(pMid, center)) >= 0 ? 1 : -1;
      return { kind: 'sphere', center, radius: r, outward };
    }
  }
  return null;
}

function minDistToFaceBoundaryEdges(face: BrepFace, pt: Point, maps: Maps): number {
  let best = Infinity;
  for (let li = 0; li < face.loops.length; li++) {
    const lp = maps.loops.get(face.loops[li]);
    if (!lp) continue;
    for (let ci = 0; ci < lp.coedges.length; ci++) {
      const ce = maps.coedges.get(lp.coedges[ci]);
      const e = ce ? maps.edges.get(ce.edge) : undefined;
      if (!e) continue;
      const [t0, t1] = curveDomain(e.curve);
      const ev = curveEvaluator(e.curve);
      const steps = e.curve.degree <= 1 && e.curve.controlPoints.length <= 2 ? 1 : 16;
      let prev = ev(t0);
      for (let k = 1; k <= steps; k++) {
        const cur = ev(t0 + ((t1 - t0) * k) / steps);
        const d = _pinchDeps.segmentDistance(pt, prev, cur);
        if (d < best) best = d;
        prev = cur;
      }
    }
  }
  return best;
}

function pointInPolyEvenOdd2D(px: number, py: number, poly: readonly XY[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function pointOnTrimmedSphereFace(
  face: BrepFace,
  carrier: Extract<CurvedCarrier, { kind: 'sphere' }>,
  pt: Point,
  maps: Maps,
  tol: number,
  bndTol: number,
): boolean {
  if (Math.abs(dist(pt, carrier.center) - carrier.radius) > tol * 4) return false;
  if (face.loops.length === 0) return true;
  if (minDistToFaceBoundaryEdges(face, pt, maps) <= bndTol) return true;
  if (!isNurbsFace(face)) return false;
  const mapper = _pinchDeps.surfaceMapper(face);
  const q = mapper.uv(pt, null);
  if (mapper.gap(pt, q) > Math.max(tol * 4, 1e-5)) return false;

  const n3 = dir3(pt, carrier.center);
  const ref = Math.abs(n3[0]) < 0.9 ? BCG_X_AXIS : BCG_Y_AXIS;
  const e1 = unitCross(n3, ref);
  const e2 = unitCross(n3, e1);
  let outer: XY[] = [];
  const inners: XY[][] = [];
  for (let li = 0; li < face.loops.length; li++) {
    const lp = maps.loops.get(face.loops[li]);
    if (!lp) continue;
    const poly: XY[] = [];
    for (let ci = 0; ci < lp.coedges.length; ci++) {
      const ce = maps.coedges.get(lp.coedges[ci]);
      const e = ce ? maps.edges.get(ce.edge) : undefined;
      if (!e) continue;
      const [t0, t1] = curveDomain(e.curve);
      const ev = curveEvaluator(e.curve);
      const steps = 16;
      for (let k = 0; k < steps; k++) {
        const frac = ce!.sense === 'forward' ? k / steps : 1 - k / steps;
        const p = ev(t0 + (t1 - t0) * frac);
        const dir = dir3(p, carrier.center);
        const denom = Math.max(1e-9, 1 + dot(dir, n3));
        poly.push([dot(dir, e1) / denom, dot(dir, e2) / denom]);
      }
    }
    if (poly.length >= 3) {
      if (lp.kind === 'outer') outer = poly;
      else inners.push(poly);
    }
  }
  if (outer.length < 3) return false;
  const anti = subScaled(carrier.center, n3, carrier.radius);
  const antiOnPatch = mapper.gap(anti, mapper.uv(anti, null)) <= Math.max(tol * 16, 1e-4 * carrier.radius);
  if (!antiOnPatch) {
    if (!pointInPolyEvenOdd2D(0, 0, outer)) return false;
    for (let hi = 0; hi < inners.length; hi++) {
      if (pointInPolyEvenOdd2D(0, 0, inners[hi])) return false;
    }
    return true;
  }
  // When the antipode lies on the same single-patch sphere, outside the outer loop in stereographic coordinates
  // corresponds to containing the antipode; test even-odd parity relative to the antipode's exterior.
  let parity = !pointInPolyEvenOdd2D(0, 0, outer);
  for (let hi = 0; hi < inners.length; hi++) {
    if (pointInPolyEvenOdd2D(0, 0, inners[hi])) parity = !parity;
  }
  return parity;
}

function pointOnTrimmedCylinderFace(
  face: BrepFace,
  carrier: Extract<CurvedCarrier, { kind: 'cylinder' }>,
  pt: Point,
  maps: Maps,
  tol: number,
  bndTol: number,
): boolean {
  const rel = sub(pt, carrier.origin);
  const zP = dot(rel, carrier.axis);
  const rVec = subScaled(rel, carrier.axis, zP);
  const rl = len(rVec);
  if (Math.abs(rl - carrier.radius) > tol * 4 || !(rl > 1e-12)) return false;
  if (minDistToFaceBoundaryEdges(face, pt, maps) <= bndTol) return true;
  const e1 = div3(rVec, rl);
  const e2 = cross(carrier.axis, e1);
  let inside = false;
  for (let li = 0; li < face.loops.length; li++) {
    const lp = maps.loops.get(face.loops[li]);
    if (!lp) continue;
    for (let ci = 0; ci < lp.coedges.length; ci++) {
      const ce = maps.coedges.get(lp.coedges[ci]);
      const e = ce ? maps.edges.get(ce.edge) : undefined;
      if (!e) continue;
      const [t0, t1] = curveDomain(e.curve);
      const ev = curveEvaluator(e.curve);
      const steps = e.curve.degree <= 1 && e.curve.controlPoints.length <= 2 ? 1 : 16;
      let prev = ev(t0);
      let dPrev = sub(prev, carrier.origin);
      let zPrev = dot(dPrev, carrier.axis);
      let thPrev = Math.atan2(dot(dPrev, e2), dot(dPrev, e1));
      for (let k = 1; k <= steps; k++) {
        const cur = ev(t0 + ((t1 - t0) * k) / steps);
        const dCur = sub(cur, carrier.origin);
        const zCur = dot(dCur, carrier.axis);
        const thCur = Math.atan2(dot(dCur, e2), dot(dCur, e1));
        if (Math.abs(thPrev) < 1.5 && Math.abs(thCur) < 1.5 && (thPrev > 0) !== (thCur > 0)) {
          const zCross = zPrev + ((zCur - zPrev) * -thPrev) / (thCur - thPrev);
          if (zCross > zP) inside = !inside;
        }
        prev = cur;
        dPrev = dCur;
        zPrev = zCur;
        thPrev = thCur;
      }
    }
  }
  return inside;
}

function cylinderGeneratorIntervals(
  face: BrepFace,
  carrier: Extract<CurvedCarrier, { kind: 'cylinder' }>,
  p0: Point,
  axis: Point,
  maps: Maps,
  tol: number,
  bndTol: number,
): [number, number][] {
  const rel0 = sub(p0, carrier.origin);
  const rVec0 = subScaled(rel0, carrier.axis, dot(rel0, carrier.axis));
  const rl0 = len(rVec0);
  if (!(rl0 > 1e-12)) return [];
  const e1 = div3(rVec0, rl0);
  const e2 = cross(axis, e1);
  const angTol = Math.max(bndTol / Math.max(carrier.radius, 1e-6), 1e-5);
  const stations: number[] = [];

  if (isNurbsFace(face)) {
    let tMin = Infinity, tMax = -Infinity;
    const cps = face.surface.controlPoints;
    for (let ri = 0; ri < cps.length; ri++) {
      const row = cps[ri];
      for (let ci = 0; ci < row.length; ci++) {
        const t = dotSub(row[ci], p0, axis);
        if (t < tMin) tMin = t;
        if (t > tMax) tMax = t;
      }
    }
    if (tMin < tMax) {
      stations.push(tMin);
      stations.push(tMax);
    }
  }

  for (let li = 0; li < face.loops.length; li++) {
    const lp = maps.loops.get(face.loops[li]);
    if (!lp) continue;
    for (let ci = 0; ci < lp.coedges.length; ci++) {
      const ce = maps.coedges.get(lp.coedges[ci]);
      const e = ce ? maps.edges.get(ce.edge) : undefined;
      if (!e) continue;
      const [t0, t1] = curveDomain(e.curve);
      const ev = curveEvaluator(e.curve);
      const steps = e.curve.degree <= 1 && e.curve.controlPoints.length <= 2 ? 1 : 16;
      let prev = ev(t0);
      let dPrev = sub(prev, carrier.origin);
      let thPrev = Math.atan2(dot(dPrev, e2), dot(dPrev, e1));
      let tPrev = dotSub(prev, p0, axis);
      if (Math.abs(thPrev) <= angTol) stations.push(tPrev);
      for (let k = 1; k <= steps; k++) {
        const cur = ev(t0 + ((t1 - t0) * k) / steps);
        const dCur = sub(cur, carrier.origin);
        const thCur = Math.atan2(dot(dCur, e2), dot(dCur, e1));
        const tCur = dotSub(cur, p0, axis);
        if (Math.abs(thCur) <= angTol) stations.push(tCur);
        if (Math.abs(thPrev) < 1.5 && Math.abs(thCur) < 1.5 && (thPrev > 0) !== (thCur > 0)) {
          stations.push(tPrev + ((tCur - tPrev) * -thPrev) / (thCur - thPrev));
        }
        prev = cur;
        dPrev = dCur;
        thPrev = thCur;
        tPrev = tCur;
      }
    }
  }
  if (stations.length < 2) return [];
  stations.sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < stations.length; i++) {
    const a = stations[i], b = stations[i + 1];
    if (b - a <= bndTol) continue;
    const mid = addScaled(p0, axis, 0.5 * (a + b));
    if (!pointOnTrimmedCylinderFace(face, carrier, mid, maps, tol, bndTol)) continue;
    if (out.length > 0 && Math.abs(out[out.length - 1][1] - a) <= bndTol) {
      out[out.length - 1][1] = b;
    } else {
      out.push([a, b]);
    }
  }
  return out;
}

/**
 * Rejects closed solid bodies that contain:
 *  (1) a single-loop non-manifold pinch vertex (4+ non-seam coedge incidences in one loop separating
 *      anti-normal walls or same-side pinched sectors, #4689), or
 *  (2) an interior line/point self-contact between non-adjacent curved surfaces of the same solid body
 *      (e.g. off-seam internally tangent cylinders or internally tangent outer/cavity spheres, #4689).
 * Open sheet bodies (D194) and general bodies (#9) are intentionally excluded.
 */
export function checkClosedSolidPinchAndCurvedSelfTouch(
  deps: PinchCheckDeps,
  brep: Brep,
  maps: Maps,
  report: (kind: string, detail: string) => void,
  vertexMap?: ReadonlyMap<string, BrepVertex>,
  frozenScope?: BooleanCertifiedFrozenScope,
): void {
  _pinchDeps = deps;
  const cm = cachedBrepEntityMaps(brep);
  const singleShellAligned =
    brep.bodies.length === 1 &&
    brep.shells.length === 1 &&
    brep.bodies[0].shells.length === 1 &&
    brep.bodies[0].shells[0] === brep.shells[0].id &&
    brep.shells[0].faces.length === brep.faces.length;
  const preRaw = singleShellAligned ? getPreindexedBrepTopology(brep) : undefined;
  const pre = preRaw?.allBackpointersAndLoopsValid ? preRaw : undefined;
  let _vertices: ReadonlyMap<string, BrepVertex> | undefined = vertexMap;
  const getVertices = (): ReadonlyMap<string, BrepVertex> => (_vertices ??= cm.vertices);

  const edgeUses = new Map<string, number>();
  const nonSeamEndCount = new Map<string, number>();
  const shortEdges: string[] = new Array(8);
  const shortEnds: string[] = new Array(8);
  const shortEdgeIdx = new Int32Array(8);
  const shortEndIdx = new Int32Array(8);

  for (let bi = 0; bi < brep.bodies.length; bi++) {
    const body = brep.bodies[bi];
    if (body.kind !== 'solid') continue;
    const bodyShells: Brep['shells'][number][] = [];
    let allClosed = body.shells.length > 0;
    if (singleShellAligned) {
      if (!brep.shells[0].closed) continue;
      bodyShells.push(brep.shells[0]);
    } else {
      const shellById = cm.shells;
      for (let si = 0; si < body.shells.length; si++) {
        const sh = shellById.get(body.shells[si]);
        if (!sh || !sh.closed) { allClosed = false; break; }
        bodyShells.push(sh);
      }
      if (!allClosed) continue;
    }

    // 1. Single-loop non-manifold pinch detection on each closed shell of the solid body.
    // Lazily build shell-wide `loopToFace` and `endingAt` only when at least one loop repeats a non-seam vertex (#5148).
    for (let si = 0; si < bodyShells.length; si++) {
      const sh = bodyShells[si];
      let loopToFace: Map<string, BrepFace> | null = null;
      let endingAt: Map<string, BrepCoedge[]> | null = null;

      for (let fi = 0; fi < sh.faces.length; fi++) {
        const f = pre ? brep.faces[fi] : cm.faces.get(sh.faces[fi]);
        if (!f) continue;
        const pLs = pre ? pre.fLoopStart[fi] : 0;
        const nLoops = pre ? pre.fLoopLen[fi] : f.loops.length;
        for (let li = 0; li < nLoops; li++) {
          const lp = pre ? brep.loops[pLs + li] : maps.loops.get(f.loops[li]);
          if (!lp) continue;
          const nCe = pre ? pre.lCoedgeLen[pLs + li] : lp.coedges.length;
          if (nCe < 4) continue;
          if (pre && nCe <= 8) {
            const cs = pre.lCoedgeStart[pLs + li];
            for (let ci = 0; ci < nCe; ci++) {
              const ei = pre.cEdgeIdx[cs + ci];
              shortEdgeIdx[ci] = ei;
              shortEndIdx[ci] = brep.coedges[cs + ci].sense === 'forward' ? pre.eV1Idx[ei] : pre.eV0Idx[ei];
            }
            let shortRepeat = false;
            for (let i = 0; i < nCe && !shortRepeat; i++) {
              const ei = shortEdgeIdx[i];
              let isSeam = false;
              for (let j = 0; j < nCe; j++) {
                if (j !== i && shortEdgeIdx[j] === ei) { isSeam = true; break; }
              }
              if (isSeam) continue;
              const vi = shortEndIdx[i];
              for (let j = 0; j < i; j++) {
                if (shortEndIdx[j] !== vi) continue;
                const ej = shortEdgeIdx[j];
                let jSeam = false;
                for (let k = 0; k < nCe; k++) {
                  if (k !== j && shortEdgeIdx[k] === ej) { jSeam = true; break; }
                }
                if (!jSeam) { shortRepeat = true; break; }
              }
            }
            if (!shortRepeat) continue;
          } else if (nCe <= 8) {
            let shortLen = 0;
            for (let ci = 0; ci < nCe; ci++) {
              const ce = maps.coedges.get(lp.coedges[ci]);
              const e = ce ? maps.edges.get(ce.edge) : undefined;
              if (!ce || !e) continue;
              shortEdges[shortLen] = ce.edge;
              shortEnds[shortLen] = coedgeEndVertex(ce, e);
              shortLen++;
            }
            let shortRepeat = false;
            for (let i = 0; i < shortLen && !shortRepeat; i++) {
              const ei = shortEdges[i];
              let isSeam = false;
              for (let j = 0; j < shortLen; j++) {
                if (j !== i && shortEdges[j] === ei) { isSeam = true; break; }
              }
              if (isSeam) continue;
              const vi = shortEnds[i];
              for (let j = 0; j < i; j++) {
                if (shortEnds[j] !== vi) continue;
                const ej = shortEdges[j];
                let jSeam = false;
                for (let k = 0; k < shortLen; k++) {
                  if (k !== j && shortEdges[k] === ej) { jSeam = true; break; }
                }
                if (!jSeam) { shortRepeat = true; break; }
              }
            }
            if (!shortRepeat) continue;
          }
          if (pre) {
            // Even on >8-coedge loops (such as holed planar outer loops or multi-arc loops), integer index scan
            // quickly skips pinch-free loops without building `cm.coedges` / `cm.edges` string maps (#5148).
            const cs = pre.lCoedgeStart[pLs + li];
            let hasPreRepeat = false;
            const seenV = new Map<number, number>();
            const eCnt = new Map<number, number>();
            for (let ci = 0; ci < nCe; ci++) {
              const ei = pre.cEdgeIdx[cs + ci];
              eCnt.set(ei, (eCnt.get(ei) ?? 0) + 1);
            }
            for (let ci = 0; ci < nCe; ci++) {
              const ei = pre.cEdgeIdx[cs + ci];
              if ((eCnt.get(ei) ?? 0) >= 2) continue;
              const endVi = brep.coedges[cs + ci].sense === 'forward' ? pre.eV1Idx[ei] : pre.eV0Idx[ei];
              const next = (seenV.get(endVi) ?? 0) + 1;
              if (next >= 2) { hasPreRepeat = true; break; }
              seenV.set(endVi, next);
            }
            if (!hasPreRepeat) continue;
          }
          edgeUses.clear();
          for (let ci = 0; ci < lp.coedges.length; ci++) {
            const ce = maps.coedges.get(lp.coedges[ci]);
            if (ce) incMapCount(edgeUses, ce.edge);
          }
          nonSeamEndCount.clear();
          let hasRepeat = false;
          for (let ci = 0; ci < lp.coedges.length; ci++) {
            const ce = maps.coedges.get(lp.coedges[ci]);
            if (!ce || (edgeUses.get(ce.edge) ?? 0) >= 2) continue;
            const e = maps.edges.get(ce.edge);
            if (!e) continue;
            const endVid = coedgeEndVertex(ce, e);
            const nextCount = (nonSeamEndCount.get(endVid) ?? 0) + 1;
            nonSeamEndCount.set(endVid, nextCount);
            if (nextCount >= 2) hasRepeat = true;
          }
          if (!hasRepeat) continue;

          if (!loopToFace || !endingAt) {
            loopToFace = new Map<string, BrepFace>();
            endingAt = new Map<string, BrepCoedge[]>();
            for (let sfi = 0; sfi < sh.faces.length; sfi++) {
              const sf = cm.faces.get(sh.faces[sfi]);
              if (!sf) continue;
              for (let sli = 0; sli < sf.loops.length; sli++) {
                const slp = maps.loops.get(sf.loops[sli]);
                if (!slp) continue;
                loopToFace.set(slp.id, sf);
                for (let sci = 0; sci < slp.coedges.length; sci++) {
                  const sce = maps.coedges.get(slp.coedges[sci]);
                  const se = sce ? maps.edges.get(sce.edge) : undefined;
                  if (!sce || !se) continue;
                  appendToMapArray(endingAt, coedgeEndVertex(sce, se), sce);
                }
              }
            }
          }

          const vertices = getVertices();
          for (const [vid, passes] of nonSeamEndCount) {
            if (passes < 2) continue;
            if (passes >= 3) {
              report('geometry', `face ${f.id}: single loop ${lp.id} pinches non-manifold solid at vertex ${vid} (${passes * 2} coedge incidences)`);
              return;
            }
            const incoming = endingAt.get(vid);
            const vObj = vertices.get(vid);
            if (!incoming || !vObj) continue;
            let startCe: BrepCoedge | undefined;
            for (let ii = 0; ii < incoming.length; ii++) {
              const cand = incoming[ii];
              if (cand.loop === lp.id && (edgeUses.get(cand.edge) ?? 0) < 2) {
                startCe = cand;
                break;
              }
            }
            if (!startCe) continue;

            const fan: { readonly coedge: BrepCoedge; readonly face: BrepFace }[] = [];
            let cur: BrepCoedge | undefined = startCe;
            let guard = 0;
            while (cur && guard <= incoming.length) {
              const owner = loopToFace.get(cur.loop);
              if (!owner) { fan.length = 0; break; }
              fan.push({ coedge: cur, face: owner });
              guard++;
              const out = maps.coedges.get(cur.next);
              cur = out?.twin ? maps.coedges.get(out.twin) : undefined;
              if (cur === startCe) break;
            }
            if (cur !== startCe || fan.length < 3) continue;

            const runs: BrepFace[][] = [];
            let currentRun: BrepFace[] | null = null;
            for (let k = 0; k < fan.length; k++) {
              const entry = fan[k];
              if (entry.coedge.loop === lp.id && (edgeUses.get(entry.coedge.edge) ?? 0) < 2) {
                if (currentRun && currentRun.length > 0) runs.push(currentRun);
                currentRun = [];
              } else if (currentRun) {
                if (currentRun.length === 0 || currentRun[currentRun.length - 1] !== entry.face) {
                  currentRun.push(entry.face);
                }
              }
            }
            if (currentRun && currentRun.length > 0) runs.push(currentRun);
            if (runs.length < 2) continue;

            const vPt = vObj.point;
            const nf = orientedFaceNormalAt(f, vPt);
            const fPlanar = f.analytic?.kind === 'plane' || (isNurbsFace(f) && _pinchDeps.planeMapper(f) !== null);
            if (nf) {
              // Exclude multi-patch smooth carrier seams and co-oriented G1 tangent blends (e.g. a hole touching a sphere's
              // meridian seam #798, or a planar cap's G1-tangent convex fillet seam grazing a transverse hole rim).
              let nonSeamRuns = 0;
              for (let ri = 0; ri < runs.length; ri++) {
                const run = runs[ri];
                let allSameSmoothCarrier = run.length > 0;
                for (let gi = 0; gi < run.length; gi++) {
                  const g = run[gi];
                  const ng = orientedFaceNormalAt(g, vPt);
                  if (g === f || !ng || dot(nf, ng) <= 1 - 1e-3) {
                    allSameSmoothCarrier = false;
                    break;
                  }
                }
                if (!allSameSmoothCarrier) nonSeamRuns++;
              }
              if (nonSeamRuns < 2) continue;
            }

            // Anti-normal wall sectors across the pinch (0-thickness internal tangency or joined external tangency).
            let antiNormal = false;
            for (let g0i = 0; g0i < runs[0].length && !antiNormal; g0i++) {
              const n0 = orientedFaceNormalAt(runs[0][g0i], vPt);
              if (!n0) continue;
              for (let g1i = 0; g1i < runs[1].length; g1i++) {
                const n1 = orientedFaceNormalAt(runs[1][g1i], vPt);
                if (n1 && dot(n0, n1) < -0.95) {
                  antiNormal = true;
                  break;
                }
              }
            }
            if (antiNormal) {
              report('geometry', `face ${f.id}: single loop ${lp.id} pinches non-manifold solid at vertex ${vid} (${passes * 2} coedge incidences)`);
              return;
            }

            // On a planar face with no transverse edge leaving f at vid (fan.length === 4, non-facet sectors),
            // only a two-sided stepped G1 boss (one wall sector strictly above f and the other strictly below f)
            // is a 2-manifold solid; same-side pinches are non-manifold.
            let hasFacetSector = false;
            for (let ri = 0; ri < 2 && !hasFacetSector; ri++) {
              for (let gi = 0; gi < runs[ri].length; gi++) {
                if (runs[ri][gi].surface.kind === 'facets') { hasFacetSector = true; break; }
              }
            }
            if (fPlanar && nf && fan.length === 4 && !hasFacetSector) {
              const vTol = Math.max(vObj.tolerance * 4, 1e-5);
              let run0Pos = false, run0Neg = false, run1Pos = false, run1Neg = false;
              for (let ri = 0; ri < 2; ri++) {
                const run = runs[ri];
                for (let gi = 0; gi < run.length; gi++) {
                  const g = run[gi];
                  for (let gli = 0; gli < g.loops.length; gli++) {
                    const glp = maps.loops.get(g.loops[gli]);
                    if (!glp) continue;
                    for (let gci = 0; gci < glp.coedges.length; gci++) {
                      const gce = maps.coedges.get(glp.coedges[gci]);
                      const ge = gce ? maps.edges.get(gce.edge) : undefined;
                      if (!ge) continue;
                      for (let evi = 0; evi < 2; evi++) {
                        const gv = vertices.get(ge.vertices[evi]);
                        if (!gv || gv.id === vid) continue;
                        const h = dotSub(gv.point, vPt, nf);
                        if (h > vTol) { if (ri === 0) run0Pos = true; else run1Pos = true; }
                        else if (h < -vTol) { if (ri === 0) run0Neg = true; else run1Neg = true; }
                      }
                    }
                  }
                }
              }
              const oppositeHalfSpaces =
                (run0Pos && !run0Neg && run1Neg && !run1Pos)
                || (run0Neg && !run0Pos && run1Pos && !run1Neg);
              if (!oppositeHalfSpaces) {
                report('geometry', `face ${f.id}: single loop ${lp.id} pinches non-manifold solid at vertex ${vid} (${passes * 2} coedge incidences)`);
                return;
              }
            }
          }
        }
      }
    }

    // 2. Non-adjacent curved surface interior line/point self-contact across all shells of the solid body.
    type CurvedFaceInfo = {
      readonly face: BrepFace;
      readonly carrier: CurvedCarrier;
      readonly edgeIds: Set<string>;
      readonly vertIds: Set<string>;
      readonly tol: number;
      readonly minX: number; readonly minY: number; readonly minZ: number;
      readonly maxX: number; readonly maxY: number; readonly maxZ: number;
      readonly frozenOrigin: 0 | 1 | -1;
    };

    const hasScopedFrozenA = Boolean(frozenScope?.hasFrozenA);

    // When `frozenScope` is provided, precompute the 3D AABB of curved faces NOT frozen from operand A
    // (newly created/cut faces + any faces from operand B) so distant frozen faces from operand A
    // can be culled by their control-point AABB before calling `inferCurvedCarrier` (#5148).
    let activeMinX = Infinity, activeMinY = Infinity, activeMinZ = Infinity;
    let activeMaxX = -Infinity, activeMaxY = -Infinity, activeMaxZ = -Infinity;
    let hasActiveCurvedCandidate = !hasScopedFrozenA;
    if (hasScopedFrozenA && frozenScope) {
      if (singleShellAligned && !frozenScope.hasFrozenB) {
        for (let di = 0; di < frozenScope.dirtyFaceIndices.length; di++) {
          const f = brep.faces[frozenScope.dirtyFaceIndices[di]];
          if (!f || !isNurbsFace(f) || f.analytic?.kind === 'plane') continue;
          const s = f.surface;
          if (s.degreeU === 1 && s.degreeV === 1) continue;
          hasActiveCurvedCandidate = true;
          const cps = s.controlPoints;
          for (let ri = 0; ri < cps.length; ri++) {
            const row = cps[ri];
            for (let ci = 0; ci < row.length; ci++) {
              const p = row[ci];
              if (p[0] < activeMinX) activeMinX = p[0]; if (p[0] > activeMaxX) activeMaxX = p[0];
              if (p[1] < activeMinY) activeMinY = p[1]; if (p[1] > activeMaxY) activeMaxY = p[1];
              if (p[2] < activeMinZ) activeMinZ = p[2]; if (p[2] > activeMaxZ) activeMaxZ = p[2];
            }
          }
        }
      } else {
        for (let si = 0; si < bodyShells.length; si++) {
          const sh = bodyShells[si];
          for (let fi = 0; fi < sh.faces.length; fi++) {
            const f = singleShellAligned ? brep.faces[fi] : cm.faces.get(sh.faces[fi]);
            if (!f || !isNurbsFace(f) || f.analytic?.kind === 'plane') continue;
            const s = f.surface;
            if (s.degreeU === 1 && s.degreeV === 1) continue;
            const gfi = singleShellAligned && sh.faces[fi] === f.id ? fi : (cm.faceIdx.get(f.id) ?? -1);
            if (gfi >= 0 && frozenScope.frozenFaceOrigin[gfi] === 0) continue;
            hasActiveCurvedCandidate = true;
            const cps = s.controlPoints;
            for (let ri = 0; ri < cps.length; ri++) {
              const row = cps[ri];
              for (let ci = 0; ci < row.length; ci++) {
                const p = row[ci];
                if (p[0] < activeMinX) activeMinX = p[0]; if (p[0] > activeMaxX) activeMaxX = p[0];
                if (p[1] < activeMinY) activeMinY = p[1]; if (p[1] > activeMaxY) activeMaxY = p[1];
                if (p[2] < activeMinZ) activeMinZ = p[2]; if (p[2] > activeMaxZ) activeMaxZ = p[2];
              }
            }
          }
        }
      }
      if (!hasActiveCurvedCandidate) continue;
    }

    const curvedFaces: CurvedFaceInfo[] = [];
    let maxCurvedTol = 1e-6;
    const activePad = 1e-2;
    for (let si = 0; si < bodyShells.length; si++) {
      const sh = bodyShells[si];
      for (let fi = 0; fi < sh.faces.length; fi++) {
        const f = singleShellAligned ? brep.faces[fi] : cm.faces.get(sh.faces[fi]);
        if (!f || !isNurbsFace(f) || f.analytic?.kind === 'plane') continue;
        const s = f.surface;
        if (s.degreeU === 1 && s.degreeV === 1) continue;
        const gfi = singleShellAligned && sh.faces[fi] === f.id ? fi : (cm.faceIdx.get(f.id) ?? -1);
        const frozenOrigin: 0 | 1 | -1 = frozenScope && gfi >= 0
          ? (frozenScope.frozenFaceOrigin[gfi] as 0 | 1 | -1)
          : -1;
        const cpBox = surfaceControlNetBox(s.controlPoints, frozenScope !== undefined);
        const minX = cpBox[0], minY = cpBox[1], minZ = cpBox[2];
        const maxX = cpBox[3], maxY = cpBox[4], maxZ = cpBox[5];
        if (
          hasScopedFrozenA &&
          frozenOrigin === 0 &&
          (maxX + activePad < activeMinX || minX - activePad > activeMaxX ||
            maxY + activePad < activeMinY || minY - activePad > activeMaxY ||
            maxZ + activePad < activeMinZ || minZ - activePad > activeMaxZ)
        ) {
          continue;
        }
        const carrier = inferCurvedCarrier(f);
        if (!carrier) continue;
        const edgeIds = new Set<string>();
        const vertIds = new Set<string>();
        let maxTol = 1e-6;
        if (pre) {
          const ls = pre.fLoopStart[fi], ll = pre.fLoopLen[fi];
          for (let k = 0; k < ll; k++) {
            const lIdx = ls + k, cs = pre.lCoedgeStart[lIdx], cl = pre.lCoedgeLen[lIdx];
            for (let ci = 0; ci < cl; ci++) {
              const e = brep.edges[pre.cEdgeIdx[cs + ci]];
              edgeIds.add(e.id);
              vertIds.add(e.vertices[0]);
              vertIds.add(e.vertices[1]);
              if (isFiniteNum(e.tolerance) && e.tolerance > maxTol) maxTol = e.tolerance;
            }
          }
        } else {
          for (let li = 0; li < f.loops.length; li++) {
            const lp = maps.loops.get(f.loops[li]);
            if (!lp) continue;
            for (let ci = 0; ci < lp.coedges.length; ci++) {
              const ce = maps.coedges.get(lp.coedges[ci]);
              const e = ce ? maps.edges.get(ce.edge) : undefined;
              if (!e) continue;
              edgeIds.add(e.id);
              vertIds.add(e.vertices[0]);
              vertIds.add(e.vertices[1]);
              if (isFiniteNum(e.tolerance) && e.tolerance > maxTol) {
                maxTol = e.tolerance;
              }
            }
          }
        }
        if (maxTol > maxCurvedTol) maxCurvedTol = maxTol;
        curvedFaces.push({ face: f, carrier, edgeIds, vertIds, tol: maxTol, minX, minY, minZ, maxX, maxY, maxZ, frozenOrigin });
      }
    }

    if (curvedFaces.length >= 2) {
      const nCurved = curvedFaces.length;
      const order = new Array<number>(nCurved);
      for (let i = 0; i < nCurved; i++) order[i] = i;
      order.sort((ia, ib) => curvedFaces[ia].minX - curvedFaces[ib].minX);
      let bestI = nCurved, bestJ = nCurved, bestDetail: string | null = null;
      for (let oi = 0; oi < nCurved; oi++) {
        const idx0 = order[oi], F0 = curvedFaces[idx0];
        const xLimit = F0.maxX + maxCurvedTol;
        for (let oj = oi + 1; oj < nCurved; oj++) {
          const idx1 = order[oj], F1 = curvedFaces[idx1];
          if (F1.minX > xLimit) break;
          if (F0.carrier.kind !== F1.carrier.kind) continue;
          if (F0.frozenOrigin >= 0 && F0.frozenOrigin === F1.frozenOrigin) continue;
          const origI = idx0 < idx1 ? idx0 : idx1, origJ = idx0 < idx1 ? idx1 : idx0;
          if (origI > bestI || (origI === bestI && origJ >= bestJ)) continue;
          const A = curvedFaces[origI], B = curvedFaces[origJ];
          const pTol = Math.max(A.tol, B.tol, 1e-6);
          if (
            A.maxX + pTol < B.minX || B.maxX + pTol < A.minX
            || A.maxY + pTol < B.minY || B.maxY + pTol < A.minY
            || A.maxZ + pTol < B.minZ || B.maxZ + pTol < A.minZ
          ) continue;
          let sharesEdge = false;
          for (const eid of A.edgeIds) {
            if (B.edgeIds.has(eid)) { sharesEdge = true; break; }
          }
          if (sharesEdge) continue;
          const bndTol = Math.max(pTol * 4, 1e-5);

          if (A.carrier.kind === 'sphere' && B.carrier.kind === 'sphere') {
            const cA = A.carrier.center, cB = B.carrier.center;
            const rA = A.carrier.radius, rB = B.carrier.radius;
            const diff = sub(cB, cA);
            const d = len(diff);
            if (d <= pTol) continue;
            const extTan = Math.abs(d - (rA + rB)) <= pTol;
            const intTan = Math.abs(d - Math.abs(rA - rB)) <= pTol;
            if (!extTan && !intTan) continue;
            const dir: Point = div3(diff, d);
            const sgn = extTan || rA >= rB ? 1 : -1;
            const P = addScaled(cA, dir, sgn * rA);
            const nA = scale(dir, sgn * A.carrier.outward);
            const nB = scale(dir, (extTan ? -1 : sgn) * B.carrier.outward);
            if (dot(nA, nB) >= -0.95) continue;
            let atSharedVertex = false;
            for (const vid of A.vertIds) {
              if (!B.vertIds.has(vid)) continue;
              const sv = getVertices().get(vid);
              if (sv && dist(sv.point, P) <= bndTol) { atSharedVertex = true; break; }
            }
            if (atSharedVertex) continue;
            if (
              pointOnTrimmedSphereFace(A.face, A.carrier, P, maps, pTol, bndTol)
              && pointOnTrimmedSphereFace(B.face, B.carrier, P, maps, pTol, bndTol)
            ) {
              bestI = origI;
              bestJ = origJ;
              bestDetail = `body ${body.id} self-touches at (${+P[0].toFixed(4)}, ${+P[1].toFixed(4)}, ${+P[2].toFixed(4)}) between non-adjacent spherical faces ${A.face.id} and ${B.face.id}`;
            }
          } else if (A.carrier.kind === 'cylinder' && B.carrier.kind === 'cylinder') {
            const axA = A.carrier.axis, axB = B.carrier.axis;
            const axCross = cross(axA, axB);
            if (len(axCross) > 1e-4) continue;
            const diff = sub(B.carrier.origin, A.carrier.origin);
            const dPerp = reject3(diff, axA);
            const D = len(dPerp);
            if (D <= pTol) continue;
            const rA = A.carrier.radius, rB = B.carrier.radius;
            if (Math.abs(D - Math.abs(rA - rB)) > pTol) continue;
            const ux: Point = div3(dPerp, D);
            const sgn = rA >= rB ? 1 : -1;
            const p0 = addScaled(A.carrier.origin, ux, sgn * rA);
            const nA = scale(ux, sgn * A.carrier.outward);
            const nB = scale(ux, sgn * B.carrier.outward);
            if (dot(nA, nB) >= -0.95) continue;
            const ia = cylinderGeneratorIntervals(A.face, A.carrier, p0, axA, maps, pTol, bndTol);
            if (!ia.length) continue;
            const ib = cylinderGeneratorIntervals(B.face, B.carrier, p0, axA, maps, pTol, bndTol);
            if (!ib.length) continue;
            outerGen: for (let ai = 0; ai < ia.length; ai++) {
              for (let bi2 = 0; bi2 < ib.length; bi2++) {
                const lo = ia[ai][0] > ib[bi2][0] ? ia[ai][0] : ib[bi2][0];
                const hi = ia[ai][1] < ib[bi2][1] ? ia[ai][1] : ib[bi2][1];
                if (hi - lo <= bndTol) continue;
                const P = addScaled(p0, axA, 0.5 * (lo + hi));
                let atSharedVertex = false;
                for (const vid of A.vertIds) {
                  if (!B.vertIds.has(vid)) continue;
                  const sv = getVertices().get(vid);
                  if (sv && dist(sv.point, P) <= bndTol) { atSharedVertex = true; break; }
                }
                if (atSharedVertex) continue;
                bestI = origI;
                bestJ = origJ;
                bestDetail = `body ${body.id} self-touches along tangent generator through (${+P[0].toFixed(4)}, ${+P[1].toFixed(4)}, ${+P[2].toFixed(4)}) between non-adjacent cylindrical faces ${A.face.id} and ${B.face.id}`;
                break outerGen;
              }
            }
          }
        }
      }
      if (bestDetail !== null) {
        report('geometry', bestDetail);
        return;
      }
    }
  }
}
