// Trim-safe native NURBS surface contour refinement for HLR silhouettes (#820).
// Every refined contour sample is strictly constrained to the barycentric interior
// of its already-trimmed parent mesh triangle in (u, v) parameter space, so refined
// silhouettes can never cross trim loops or leak into holes.
import { surfaceD1Evaluator } from '../core/derivatives.js';
import { cross, dot, len } from '../core/vec3.js';
import type { Point, Surface } from '../types.js';
import type { BrepFace } from './brep-core.js';
import type { FaceParameters } from './brep-tessellate.js';

type XY = readonly [number, number];

export interface NurbsContourRefiner {
  /**
   * Refine a mesh-marched silhouette segment across a single trimmed triangle of `face`.
   * Returns an ordered list of 3D segments `[a, b]` connecting the exact (or bracketed)
   * edge crossings through refined native surface contour points inside the triangle.
   */
  refineTriangleSegment(
    i0: number,
    i1: number,
    i2: number,
    odd: number,
    o1: number,
    o2: number,
    pA: Point,
    pB: Point,
    hasNativeA: boolean,
    hasNativeB: boolean,
  ): [Point, Point][];
}

export interface NurbsContourContext {
  readonly face: BrepFace;
  readonly params: FaceParameters;
  readonly vertexOffset: number;
  readonly toward: Point;
  readonly project2D: (p: Point) => XY;
  readonly chordTol2D: number;
  readonly charge: (units: number) => boolean;
}

function pointToSegDist2D(p: XY, a: XY, b: XY): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], dd = dx * dx + dy * dy;
  if (dd <= 1e-24) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / dd));
  return Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t));
}

function insideUvTriangle(uv: XY, a: XY, b: XY, c: XY): boolean {
  const det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
  if (Math.abs(det) <= 1e-24) return false;
  const inv = 1 / det;
  const l1 = ((uv[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (uv[1] - a[1])) * inv;
  const l2 = ((b[0] - a[0]) * (uv[1] - a[1]) - (uv[0] - a[0]) * (b[1] - a[1])) * inv;
  const l0 = 1 - l1 - l2;
  const tol = -1e-7;
  return l0 >= tol && l1 >= tol && l2 >= tol;
}

/**
 * Create a trim-safe native contour refiner for a smooth curved NURBS face (`own === true`).
 * Returns `null` for planar/facet/linear faces or faces without own-domain UV parameters.
 */
export function createNurbsContourRefiner(ctx: NurbsContourContext): NurbsContourRefiner | null {
  const S = ctx.face.surface;
  if (S.kind !== 'surface' || !ctx.params.own) return null;
  if (S.degreeU < 2 && S.degreeV < 2) return null;
  const uMin = S.knotsU[S.degreeU], uMax = S.knotsU[S.knotsU.length - S.degreeU - 1];
  const vMin = S.knotsV[S.degreeV], vMax = S.knotsV[S.knotsV.length - S.degreeV - 1];
  const uSpan = uMax - uMin, vSpan = vMax - vMin;
  if (!(uSpan > 0 && vSpan > 0)) return null;

  const sign = ctx.face.sense === 'forward' ? 1 : -1;
  const d1 = surfaceD1Evaluator(S as Surface);
  const { uv: faceUv, at } = ctx.params;
  const { vertexOffset, toward, project2D, chordTol2D, charge } = ctx;

  // Evaluate signed view-normal dot product f(u, v) = (n_outward · toward) / |n|.
  // If an evaluation lands on an exact C0 interior knot where D1 is one-sided,
  // nudge infinitesimally inward toward the optional triangle centroid so rational
  // multi-span surfaces (such as revolved B-spline vases) remain smooth without throwing.
  const evalF = (u: number, v: number, towardUv?: XY): { f: number; p: Point } | null => {
    if (!charge(1)) return null;
    let cu = Math.max(uMin, Math.min(uMax, u));
    let cv = Math.max(vMin, Math.min(vMax, v));
    let res: ReturnType<typeof d1>;
    try {
      res = d1(cu, cv);
    } catch {
      if (!towardUv) return null;
      const eps = 1e-9;
      cu = Math.max(uMin, Math.min(uMax, cu + (towardUv[0] - cu) * eps));
      cv = Math.max(vMin, Math.min(vMax, cv + (towardUv[1] - cv) * eps));
      try { res = d1(cu, cv); } catch { return null; }
    }
    const n = cross(res.du, res.dv);
    const nl = len(n);
    if (!(nl > 1e-12)) return null;
    return { f: sign * dot(n, toward) / nl, p: res.point };
  };

  // Cache canonical triangle-edge contour roots so adjacent triangles share bit-identical endpoints.
  const edgeRootCache = new Map<string, { uv: XY; p: Point } | null>();
  const solveEdgeRoot = (va: number, vb: number, uvA: XY, uvB: XY, fallbackP: Point, hasNative: boolean): { uv: XY; p: Point } | null => {
    if (hasNative) return null;
    const lo = va < vb ? va : vb, hi = va < vb ? vb : va;
    const key = `${lo},${hi}`;
    if (edgeRootCache.has(key)) return edgeRootCache.get(key)!;
    const u0 = va < vb ? uvA : uvB, u1 = va < vb ? uvB : uvA;
    const edgeMid: XY = [0.5 * (u0[0] + u1[0]), 0.5 * (u0[1] + u1[1])];
    const e0 = evalF(u0[0], u0[1], edgeMid), e1 = evalF(u1[0], u1[1], edgeMid);
    if (!e0 || !e1 || e0.f * e1.f > 0) {
      edgeRootCache.set(key, null);
      return null;
    }
    let a = 0, b = 1, fa = e0.f, fb = e1.f;
    let bestT = fa === fb ? 0.5 : a - fa * (b - a) / (fb - fa);
    bestT = Math.max(0, Math.min(1, bestT));
    let bestP: Point = e0.p, bestAbs = Math.abs(fa);
    if (Math.abs(fb) < bestAbs) { bestAbs = Math.abs(fb); bestP = e1.p; }
    for (let it = 0; it < 12; it++) {
      // Safeguarded secant / bisection
      const sec = fb !== fa ? a - fa * (b - a) / (fb - fa) : 0.5 * (a + b);
      const t = (sec > a + 0.05 * (b - a) && sec < b - 0.05 * (b - a)) ? sec : 0.5 * (a + b);
      const u = u0[0] + (u1[0] - u0[0]) * t, v = u0[1] + (u1[1] - u0[1]) * t;
      const ev = evalF(u, v);
      if (!ev) { edgeRootCache.set(key, null); return null; }
      if (Math.abs(ev.f) < bestAbs) { bestAbs = Math.abs(ev.f); bestT = t; bestP = ev.p; }
      if (Math.abs(ev.f) < 1e-8 || b - a < 1e-10) break;
      if (fa * ev.f <= 0) { b = t; fb = ev.f; } else { a = t; fa = ev.f; }
    }
    const edgeLen = Math.hypot(e1.p[0] - e0.p[0], e1.p[1] - e0.p[1], e1.p[2] - e0.p[2]);
    const drift = Math.hypot(bestP[0] - fallbackP[0], bestP[1] - fallbackP[1], bestP[2] - fallbackP[2]);
    if (!(bestAbs < 1e-5) || drift > 0.45 * edgeLen + 1e-6) {
      edgeRootCache.set(key, null);
      return null;
    }
    const uvRoot: XY = [u0[0] + (u1[0] - u0[0]) * bestT, u0[1] + (u1[1] - u0[1]) * bestT];
    const resolved = { uv: uvRoot, p: at(uvRoot[0], uvRoot[1]) };
    edgeRootCache.set(key, resolved);
    return resolved;
  };

  // Newton-project an interior UV guess onto f(u, v) = 0 strictly inside triangle (t0, t1, t2).
  const projectOntoContour = (guess: XY, t0: XY, t1: XY, t2: XY): { uv: XY; p: Point } | null => {
    const center: XY = [(t0[0] + t1[0] + t2[0]) / 3, (t0[1] + t1[1] + t2[1]) / 3];
    const duStep = 1e-5 * Math.max(Math.abs(t1[0] - t0[0]), Math.abs(t2[0] - t0[0]), uSpan * 1e-4);
    const dvStep = 1e-5 * Math.max(Math.abs(t1[1] - t0[1]), Math.abs(t2[1] - t0[1]), vSpan * 1e-4);
    let u = guess[0], v = guess[1];
    let cur = evalF(u, v, center);
    if (!cur) return null;
    for (let it = 0; it < 6; it++) {
      if (Math.abs(cur.f) < 1e-8) return { uv: [u, v], p: cur.p };
      const uPlus = Math.min(uMax, u + duStep), uMinus = Math.max(uMin, u - duStep);
      const vPlus = Math.min(vMax, v + dvStep), vMinus = Math.max(vMin, v - dvStep);
      const eu1 = evalF(uPlus, v), eu0 = evalF(uMinus, v);
      const ev1 = evalF(u, vPlus), ev0 = evalF(u, vMinus);
      if (!eu1 || !eu0 || !ev1 || !ev0 || !(uPlus > uMinus) || !(vPlus > vMinus)) return null;
      const dfdu = (eu1.f - eu0.f) / (uPlus - uMinus);
      const dfdv = (ev1.f - ev0.f) / (vPlus - vMinus);
      const g2 = dfdu * dfdu + dfdv * dfdv;
      if (!(g2 > 1e-18)) return null;
      const nu = u - cur.f * dfdu / g2;
      const nv = v - cur.f * dfdv / g2;
      if (!insideUvTriangle([nu, nv], t0, t1, t2)) return null;
      const next = evalF(nu, nv);
      if (!next || Math.abs(next.f) >= Math.abs(cur.f) * 0.99 + 1e-12) return null;
      u = nu; v = nv; cur = next;
    }
    return Math.abs(cur.f) < 1e-6 ? { uv: [u, v], p: cur.p } : null;
  };

  return {
    refineTriangleSegment(i0, i1, i2, odd, o1, o2, pA, pB, hasNativeA, hasNativeB) {
      const lv0 = i0 - vertexOffset, lv1 = i1 - vertexOffset, lv2 = i2 - vertexOffset;
      if (lv0 < 0 || lv1 < 0 || lv2 < 0 || lv0 >= faceUv.length || lv1 >= faceUv.length || lv2 >= faceUv.length) {
        return [[pA, pB]];
      }
      const verts = [i0, i1, i2];
      const tUv: [XY, XY, XY] = [faceUv[lv0], faceUv[lv1], faceUv[lv2]];
      const rootA = solveEdgeRoot(verts[odd], verts[o1], tUv[odd], tUv[o1], pA, hasNativeA);
      const rootB = solveEdgeRoot(verts[odd], verts[o2], tUv[odd], tUv[o2], pB, hasNativeB);
      if (!rootA || !rootB) return [[rootA?.p ?? pA, rootB?.p ?? pB]];
      // Do not perturb a silhouette running along a parametric surface boundary seam
      // (handled by B-rep edge / native-seam visibility contracts).
      const uTol = 1e-6 * uSpan, vTol = 1e-6 * vSpan;
      const onBoundarySeam =
        (Math.abs(rootA.uv[0] - uMin) <= uTol && Math.abs(rootB.uv[0] - uMin) <= uTol) ||
        (Math.abs(rootA.uv[0] - uMax) <= uTol && Math.abs(rootB.uv[0] - uMax) <= uTol) ||
        (Math.abs(rootA.uv[1] - vMin) <= vTol && Math.abs(rootB.uv[1] - vMin) <= vTol) ||
        (Math.abs(rootA.uv[1] - vMax) <= vTol && Math.abs(rootB.uv[1] - vMax) <= vTol);
      if (onBoundarySeam) return [[pA, pB]];

      const out: [Point, Point][] = [];
      const subdivide = (uv0: XY, pt0: Point, q0: XY, uv1: XY, pt1: Point, q1: XY, depth: number) => {
        if (depth >= 4 || Math.hypot(q1[0] - q0[0], q1[1] - q0[1]) <= 2 * chordTol2D) {
          out.push([pt0, pt1]);
          return;
        }
        const midGuess: XY = [0.5 * (uv0[0] + uv1[0]), 0.5 * (uv0[1] + uv1[1])];
        const mid = projectOntoContour(midGuess, tUv[0], tUv[1], tUv[2]);
        if (!mid) { out.push([pt0, pt1]); return; }
        const qm = project2D(mid.p);
        if (pointToSegDist2D(qm, q0, q1) <= chordTol2D) {
          out.push([pt0, mid.p], [mid.p, pt1]);
          return;
        }
        subdivide(uv0, pt0, q0, mid.uv, mid.p, qm, depth + 1);
        subdivide(mid.uv, mid.p, qm, uv1, pt1, q1, depth + 1);
      };
      subdivide(rootA.uv, rootA.p, project2D(rootA.p), rootB.uv, rootB.p, project2D(rootB.p), 0);
      return out;
    },
  };
}
