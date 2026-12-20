import { curveDomain, curveEvaluator, surfaceDomain, surfaceEvaluator } from '../core/math.js';
import { add, cross, dist, dot, scale, sub, unit } from '../core/vec3.js';
import type { Point, XY } from '../types.js';
import type { Brep, BrepCoedge, BrepFace, BrepVertex } from './brep-core.js';
import type { Maps } from './brep-check-geometry.js';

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

type CurvedCarrier =
  | { readonly kind: 'sphere'; readonly center: Point; readonly radius: number; readonly outward: 1 | -1 }
  | { readonly kind: 'cylinder'; readonly origin: Point; readonly axis: Point; readonly radius: number; readonly outward: 1 | -1 };

function orientedFaceNormalAt(face: BrepFace, pt: Point): Point | null {
  const a = face.analytic;
  if (a) {
    if (a.kind === 'plane') return unit(a.normal);
    if (a.kind === 'cylinder') {
      const rel = sub(pt, a.origin);
      const perp = sub(rel, scale(a.axis, dot(rel, a.axis)));
      const pl = Math.hypot(perp[0], perp[1], perp[2]);
      return pl > 1e-12 ? scale(perp, a.outward / pl) : null;
    }
    if (a.kind === 'sphere') {
      const rel = sub(pt, a.center);
      const rl = Math.hypot(rel[0], rel[1], rel[2]);
      return rl > 1e-12 ? scale(rel, a.outward / rl) : null;
    }
    if (a.kind === 'cone') {
      const rel = sub(pt, a.origin);
      const perp = sub(rel, scale(a.axis, dot(rel, a.axis)));
      const pl = Math.hypot(perp[0], perp[1], perp[2]);
      if (!(pl > 1e-12)) return null;
      const er = scale(perp, 1 / pl);
      const raw = sub(scale(er, Math.cos(a.halfAngle)), scale(a.axis, Math.sin(a.halfAngle)));
      return scale(unit(raw), a.outward);
    }
    if (a.kind === 'torus') {
      const rel = sub(pt, a.center);
      const perp = sub(rel, scale(a.axis, dot(rel, a.axis)));
      const pl = Math.hypot(perp[0], perp[1], perp[2]);
      if (!(pl > 1e-12)) return null;
      const tc = add(a.center, scale(perp, a.majorRadius / pl));
      const raw = sub(pt, tc);
      const rl = Math.hypot(raw[0], raw[1], raw[2]);
      return rl > 1e-12 ? scale(raw, a.outward / rl) : null;
    }
  }
  if (face.surface.kind !== 'surface') return null;
  const n = _pinchDeps.normalAt(face, pt);
  if (!n) return null;
  return face.sense === 'forward' ? n : [-n[0], -n[1], -n[2]];
}

function solve3x3(
  a00: number, a01: number, a02: number, b0: number,
  a10: number, a11: number, a12: number, b1: number,
  a20: number, a21: number, a22: number, b2: number,
): Point | null {
  const det =
    a00 * (a11 * a22 - a12 * a21)
    - a01 * (a10 * a22 - a12 * a20)
    + a02 * (a10 * a21 - a11 * a20);
  if (!(Math.abs(det) > 1e-18)) return null;
  const x = (b0 * (a11 * a22 - a12 * a21) - a01 * (b1 * a22 - a12 * b2) + a02 * (b1 * a21 - a11 * b2)) / det;
  const y = (a00 * (b1 * a22 - a12 * b2) - b0 * (a10 * a22 - a12 * a20) + a02 * (a10 * b2 - b1 * a20)) / det;
  const z = (a00 * (a11 * b2 - b1 * a21) - a01 * (a10 * b2 - b1 * a20) + b0 * (a10 * a21 - a11 * a20)) / det;
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? [x, y, z] : null;
}

function inferCurvedCarrier(face: BrepFace): CurvedCarrier | null {
  const a = face.analytic;
  if (a) {
    if (a.kind === 'sphere') return { kind: 'sphere', center: a.center, radius: a.radius, outward: a.outward };
    if (a.kind === 'cylinder') return { kind: 'cylinder', origin: a.origin, axis: unit(a.axis), radius: a.radius, outward: a.outward };
    return null;
  }
  if (face.surface.kind !== 'surface' || _pinchDeps.planeMapper(face) !== null) return null;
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
    const l1 = Math.hypot(r1[0], r1[1], r1[2]), l2 = Math.hypot(r2[0], r2[1], r2[2]);
    if (l1 > 1e-9 && l2 > 1e-9) {
      const ax: Point = [r1[0] / l1, r1[1] / l1, r1[2] / l1];
      const ax2: Point = [r2[0] / l2, r2[1] / l2, r2[2] / l2];
      const cx = cross(ax, ax2);
      if (Math.hypot(cx[0], cx[1], cx[2]) <= 1e-5) {
        const ref = Math.abs(ax[0]) < 0.9 ? BCG_X_AXIS : BCG_Y_AXIS;
        const e1 = unit(cross(ax, ref)), e2 = unit(cross(ax, e1));
        const q0 = alongV ? ptAt(0.15, 0.5) : ptAt(0.5, 0.15);
        const q1 = alongV ? ptAt(0.5, 0.5) : ptAt(0.5, 0.5);
        const q2 = alongV ? ptAt(0.85, 0.5) : ptAt(0.5, 0.85);
        const x1 = dot(sub(q1, q0), e1), y1 = dot(sub(q1, q0), e2);
        const x2 = dot(sub(q2, q0), e1), y2 = dot(sub(q2, q0), e2);
        const d2 = 2 * (x1 * y2 - y1 * x2);
        if (Math.abs(d2) > 1e-12) {
          const s1 = x1 * x1 + y1 * y1, s2 = x2 * x2 + y2 * y2;
          const ux = (s1 * y2 - y1 * s2) / d2, uy = (x1 * s2 - s1 * x2) / d2;
          const r = Math.hypot(ux, uy);
          const origin = add(q0, add(scale(e1, ux), scale(e2, uy)));
          let ok = r > 1e-9;
          const fitTol = 1e-5 * Math.max(1, r);
          for (let gi = 0; gi < BCG_GRID_3.length && ok; gi++) {
            for (let gj = 0; gj < BCG_GRID_3.length; gj++) {
              const gp = ptAt(BCG_GRID_3[gi], BCG_GRID_3[gj]);
              const d = sub(gp, origin);
              const perp = sub(d, scale(ax, dot(d, ax)));
              if (Math.abs(Math.hypot(perp[0], perp[1], perp[2]) - r) > fitTol) { ok = false; break; }
            }
          }
          if (ok) {
            const relMid = sub(pMid, origin);
            const perpMid = sub(relMid, scale(ax, dot(relMid, ax)));
            const outward: 1 | -1 = dot(nMid, perpMid) >= 0 ? 1 : -1;
            return { kind: 'cylinder', origin, axis: ax, radius: r, outward };
          }
        }
      }
    }
  }

  const p0 = ptAt(0.15, 0.2), p1 = ptAt(0.85, 0.2), p2 = ptAt(0.2, 0.85), p3 = ptAt(0.65, 0.6);
  const n0 = dot(p0, p0);
  const d1 = sub(p1, p0), d2 = sub(p2, p0), d3 = sub(p3, p0);
  const center = solve3x3(
    2 * d1[0], 2 * d1[1], 2 * d1[2], dot(p1, p1) - n0,
    2 * d2[0], 2 * d2[1], 2 * d2[2], dot(p2, p2) - n0,
    2 * d3[0], 2 * d3[1], 2 * d3[2], dot(p3, p3) - n0,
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
  if (face.surface.kind !== 'surface') return false;
  const mapper = _pinchDeps.surfaceMapper(face);
  const q = mapper.uv(pt, null);
  if (mapper.gap(pt, q) > Math.max(tol * 4, 1e-5)) return false;

  const n3 = unit(sub(pt, carrier.center));
  const ref = Math.abs(n3[0]) < 0.9 ? BCG_X_AXIS : BCG_Y_AXIS;
  const e1 = unit(cross(n3, ref));
  const e2 = unit(cross(n3, e1));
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
        const dir = unit(sub(p, carrier.center));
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
  const anti = sub(carrier.center, scale(n3, carrier.radius));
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
  const rVec = sub(rel, scale(carrier.axis, zP));
  const rl = Math.hypot(rVec[0], rVec[1], rVec[2]);
  if (Math.abs(rl - carrier.radius) > tol * 4 || !(rl > 1e-12)) return false;
  if (minDistToFaceBoundaryEdges(face, pt, maps) <= bndTol) return true;
  const e1 = scale(rVec, 1 / rl);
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
  const rVec0 = sub(rel0, scale(carrier.axis, dot(rel0, carrier.axis)));
  const rl0 = Math.hypot(rVec0[0], rVec0[1], rVec0[2]);
  if (!(rl0 > 1e-12)) return [];
  const e1 = scale(rVec0, 1 / rl0);
  const e2 = cross(axis, e1);
  const angTol = Math.max(bndTol / Math.max(carrier.radius, 1e-6), 1e-5);
  const stations: number[] = [];

  if (face.surface.kind === 'surface') {
    let tMin = Infinity, tMax = -Infinity;
    const cps = face.surface.controlPoints;
    for (let ri = 0; ri < cps.length; ri++) {
      const row = cps[ri];
      for (let ci = 0; ci < row.length; ci++) {
        const t = dot(sub(row[ci], p0), axis);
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
      let tPrev = dot(sub(prev, p0), axis);
      if (Math.abs(thPrev) <= angTol) stations.push(tPrev);
      for (let k = 1; k <= steps; k++) {
        const cur = ev(t0 + ((t1 - t0) * k) / steps);
        const dCur = sub(cur, carrier.origin);
        const thCur = Math.atan2(dot(dCur, e2), dot(dCur, e1));
        const tCur = dot(sub(cur, p0), axis);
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
    const mid = add(p0, scale(axis, 0.5 * (a + b)));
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
): void {
  _pinchDeps = deps;
  let vertices = vertexMap;
  if (!vertices) {
    const built = new Map<string, BrepVertex>();
    for (let vi = 0; vi < brep.vertices.length; vi++) built.set(brep.vertices[vi].id, brep.vertices[vi]);
    vertices = built;
  }
  const shellById = new Map<string, Brep['shells'][number]>();
  for (let si = 0; si < brep.shells.length; si++) shellById.set(brep.shells[si].id, brep.shells[si]);
  const faceById = new Map<string, BrepFace>();
  for (let fi = 0; fi < brep.faces.length; fi++) faceById.set(brep.faces[fi].id, brep.faces[fi]);

  for (let bi = 0; bi < brep.bodies.length; bi++) {
    const body = brep.bodies[bi];
    if (body.kind !== 'solid') continue;
    const bodyShells: Brep['shells'][number][] = [];
    let allClosed = body.shells.length > 0;
    for (let si = 0; si < body.shells.length; si++) {
      const sh = shellById.get(body.shells[si]);
      if (!sh || !sh.closed) { allClosed = false; break; }
      bodyShells.push(sh);
    }
    if (!allClosed) continue;

    // 1. Single-loop non-manifold pinch detection on each closed shell of the solid body.
    for (let si = 0; si < bodyShells.length; si++) {
      const sh = bodyShells[si];
      const loopToFace = new Map<string, BrepFace>();
      const endingAt = new Map<string, BrepCoedge[]>();
      for (let fi = 0; fi < sh.faces.length; fi++) {
        const f = faceById.get(sh.faces[fi]);
        if (!f) continue;
        for (let li = 0; li < f.loops.length; li++) {
          const lp = maps.loops.get(f.loops[li]);
          if (!lp) continue;
          loopToFace.set(lp.id, f);
          for (let ci = 0; ci < lp.coedges.length; ci++) {
            const ce = maps.coedges.get(lp.coedges[ci]);
            const e = ce ? maps.edges.get(ce.edge) : undefined;
            if (!ce || !e) continue;
            const endVid = ce.sense === 'forward' ? e.vertices[1] : e.vertices[0];
            const list = endingAt.get(endVid);
            if (list) list.push(ce);
            else endingAt.set(endVid, [ce]);
          }
        }
      }

      for (let fi = 0; fi < sh.faces.length; fi++) {
        const f = faceById.get(sh.faces[fi]);
        if (!f) continue;
        for (let li = 0; li < f.loops.length; li++) {
          const lp = maps.loops.get(f.loops[li]);
          if (!lp || lp.coedges.length < 4) continue;
          const edgeUses = new Map<string, number>();
          for (let ci = 0; ci < lp.coedges.length; ci++) {
            const ce = maps.coedges.get(lp.coedges[ci]);
            if (ce) edgeUses.set(ce.edge, (edgeUses.get(ce.edge) ?? 0) + 1);
          }
          const nonSeamEndCount = new Map<string, number>();
          let hasRepeat = false;
          for (let ci = 0; ci < lp.coedges.length; ci++) {
            const ce = maps.coedges.get(lp.coedges[ci]);
            if (!ce || (edgeUses.get(ce.edge) ?? 0) >= 2) continue;
            const e = maps.edges.get(ce.edge);
            if (!e) continue;
            const endVid = ce.sense === 'forward' ? e.vertices[1] : e.vertices[0];
            const nextCount = (nonSeamEndCount.get(endVid) ?? 0) + 1;
            nonSeamEndCount.set(endVid, nextCount);
            if (nextCount >= 2) hasRepeat = true;
          }
          if (!hasRepeat) continue;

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
            const fPlanar = f.analytic?.kind === 'plane' || (f.surface.kind === 'surface' && _pinchDeps.planeMapper(f) !== null);
            if (nf) {
              // Exclude multi-patch smooth carrier seams (e.g. a hole touching a sphere's meridian seam, #798).
              let nonSeamRuns = 0;
              for (let ri = 0; ri < runs.length; ri++) {
                const run = runs[ri];
                let allSameSmoothCarrier = run.length > 0;
                for (let gi = 0; gi < run.length; gi++) {
                  const g = run[gi];
                  const gPlanar = g.analytic?.kind === 'plane' || (g.surface.kind === 'surface' && _pinchDeps.planeMapper(g) !== null);
                  const ng = orientedFaceNormalAt(g, vPt);
                  if (g === f || gPlanar !== fPlanar || !ng || dot(nf, ng) <= 1 - 1e-3) {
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
                        const h = dot(sub(gv.point, vPt), nf);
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
    };
    const curvedFaces: CurvedFaceInfo[] = [];
    let maxCurvedTol = 1e-6;
    for (let si = 0; si < bodyShells.length; si++) {
      const sh = bodyShells[si];
      for (let fi = 0; fi < sh.faces.length; fi++) {
        const f = faceById.get(sh.faces[fi]);
        if (!f || f.surface.kind !== 'surface') continue;
        const carrier = inferCurvedCarrier(f);
        if (!carrier) continue;
        const edgeIds = new Set<string>();
        const vertIds = new Set<string>();
        let maxTol = 1e-6;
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
            if (typeof e.tolerance === 'number' && Number.isFinite(e.tolerance) && e.tolerance > maxTol) {
              maxTol = e.tolerance;
            }
          }
        }
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        const cps = f.surface.controlPoints;
        for (let ri = 0; ri < cps.length; ri++) {
          const row = cps[ri];
          for (let ci = 0; ci < row.length; ci++) {
            const p = row[ci];
            if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
            if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
            if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
          }
        }
        if (maxTol > maxCurvedTol) maxCurvedTol = maxTol;
        curvedFaces.push({ face: f, carrier, edgeIds, vertIds, tol: maxTol, minX, minY, minZ, maxX, maxY, maxZ });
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
            const d = Math.hypot(diff[0], diff[1], diff[2]);
            if (d <= pTol) continue;
            const extTan = Math.abs(d - (rA + rB)) <= pTol;
            const intTan = Math.abs(d - Math.abs(rA - rB)) <= pTol;
            if (!extTan && !intTan) continue;
            const dir: Point = [diff[0] / d, diff[1] / d, diff[2] / d];
            const sgn = extTan || rA >= rB ? 1 : -1;
            const P = add(cA, scale(dir, sgn * rA));
            const nA = scale(dir, sgn * A.carrier.outward);
            const nB = scale(dir, (extTan ? -1 : sgn) * B.carrier.outward);
            if (dot(nA, nB) >= -0.95) continue;
            let atSharedVertex = false;
            for (const vid of A.vertIds) {
              if (!B.vertIds.has(vid)) continue;
              const sv = vertices.get(vid);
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
            if (Math.hypot(axCross[0], axCross[1], axCross[2]) > 1e-4) continue;
            const diff = sub(B.carrier.origin, A.carrier.origin);
            const dPerp = sub(diff, scale(axA, dot(diff, axA)));
            const D = Math.hypot(dPerp[0], dPerp[1], dPerp[2]);
            if (D <= pTol) continue;
            const rA = A.carrier.radius, rB = B.carrier.radius;
            if (Math.abs(D - Math.abs(rA - rB)) > pTol) continue;
            const ux: Point = [dPerp[0] / D, dPerp[1] / D, dPerp[2] / D];
            const sgn = rA >= rB ? 1 : -1;
            const p0 = add(A.carrier.origin, scale(ux, sgn * rA));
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
                const P = add(p0, scale(axA, 0.5 * (lo + hi)));
                let atSharedVertex = false;
                for (const vid of A.vertIds) {
                  if (!B.vertIds.has(vid)) continue;
                  const sv = vertices.get(vid);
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
