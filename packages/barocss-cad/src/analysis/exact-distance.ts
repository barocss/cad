// Read-only exact point-to-trimmed-B-Rep edge & face distance query (#6081).
// Respects trimmed outer/inner hole boundaries, analytic & NURBS surfaces/curves,
// detects nearest ties within 1e-9 mm, and reports `indeterminate` on degenerate geometry.
import {
  brepInput,
  isForward,
  isLineCurve,
  type Brep,
  type BrepCoedge,
  type BrepEdge,
  type BrepFace,
  type BrepLoop,
  type BrepVertex,
} from '../brep/brep-core.js';
import { faceGeometry } from '../brep/analytic-boolean.js';
import { curveDomain, curveEvaluator, evaluateSurface, surfaceDomain } from '../core/math.js';
import { curveD1Evaluator } from '../core/derivatives.js';
import { closestPointOnSurface } from '../nurbs/surfaces/surface-closest.js';
import {
  add,
  clamp,
  cross,
  dist,
  dot,
  isFinitePoint3,
  len,
  orthonormalBasis3,
  scale,
  sub,
  unit,
  type Vec3,
} from '../core/vec3.js';
import type { Curve, FacetPatch, Point, Surface } from '../types.js';

export type ExactDistanceTargets = 'edges' | 'faces' | 'both';

export interface ExactDistanceOptions {
  /** Optional search radius cutoff in mm (finite >= 0). Omit to return globally nearest candidates. */
  readonly radius?: number;
  /** Which entity kinds to query (default: `'both'`). */
  readonly targets?: ExactDistanceTargets;
  /** Maximum number of candidates returned (default: 32). */
  readonly maxCandidates?: number;
  /** Nearest-distance tie tolerance in mm (default: `1e-9`). */
  readonly tieTolerance?: number;
}

export interface ExactDistanceCandidate {
  readonly kind: 'edge' | 'face';
  readonly id: string;
  readonly name?: string;
  readonly distance: number;
  readonly closestPoint: Vec3;
  readonly selector: string;
}

export interface ExactDistanceResult {
  readonly status: 'complete' | 'indeterminate';
  readonly nearestDistance: number | null;
  readonly tieDetected: boolean;
  readonly tiedCandidateIds: readonly string[];
  readonly candidates: readonly ExactDistanceCandidate[];
  readonly indeterminateReasons: readonly string[];
}

const DEFAULT_MAX_CANDIDATES = 32;
const DEFAULT_TIE_TOLERANCE_MM = 1e-9;
const TWO_PI = 2 * Math.PI;
const PHI_INV = (Math.sqrt(5) - 1) * 0.5;

function isFiniteCurve(c: Curve): boolean {
  if (!c || !Array.isArray(c.controlPoints) || c.controlPoints.length < 2) return false;
  if (!Array.isArray(c.weights) || c.weights.length !== c.controlPoints.length) return false;
  for (let i = 0; i < c.controlPoints.length; i++) {
    if (!isFinitePoint3(c.controlPoints[i])) return false;
    if (!Number.isFinite(c.weights[i]) || c.weights[i] <= 0) return false;
  }
  for (let i = 0; i < c.knots.length; i++) if (!Number.isFinite(c.knots[i])) return false;
  return true;
}

function isFiniteSurface(s: Surface): boolean {
  if (!s || !Array.isArray(s.controlPoints) || s.controlPoints.length < 2) return false;
  const cols = s.controlPoints[0]?.length ?? 0;
  if (cols < 2) return false;
  for (let i = 0; i < s.controlPoints.length; i++) {
    const row = s.controlPoints[i], wRow = s.weights[i];
    if (!row || !wRow || row.length !== cols || wRow.length !== cols) return false;
    for (let j = 0; j < cols; j++) {
      if (!isFinitePoint3(row[j]) || !Number.isFinite(wRow[j]) || wRow[j] <= 0) return false;
    }
  }
  for (let i = 0; i < s.knotsU.length; i++) if (!Number.isFinite(s.knotsU[i])) return false;
  for (let i = 0; i < s.knotsV.length; i++) if (!Number.isFinite(s.knotsV[i])) return false;
  return true;
}

function goldenMin(f: (t: number) => number, a0: number, b0: number, iters = 48): number {
  let a = a0, b = b0;
  let c = b - PHI_INV * (b - a);
  let d = a + PHI_INV * (b - a);
  let fc = f(c), fd = f(d);
  for (let i = 0; i < iters && b - a > 1e-14 * (1 + Math.abs(a) + Math.abs(b)); i++) {
    if (fc < fd) {
      b = d; d = c; fd = fc;
      c = b - PHI_INV * (b - a);
      fc = f(c);
    } else {
      a = c; c = d; fc = fd;
      d = a + PHI_INV * (b - a);
      fd = f(d);
    }
  }
  return 0.5 * (a + b);
}

/** Exact distance from 3D point `p` to a B-rep edge curve (line or rational NURBS). */
function closestPointOnBrepEdge(
  edge: BrepEdge,
  p: Point,
  verts: ReadonlyMap<string, BrepVertex>,
): { dist: number; point: Point } | null {
  const v0 = verts.get(edge.vertices[0]), v1 = verts.get(edge.vertices[1]);
  if (!v0 || !v1 || !isFinitePoint3(v0.point) || !isFinitePoint3(v1.point)) return null;
  const c = edge.curve;
  if (!isFiniteCurve(c)) return null;

  if (isLineCurve(c)) {
    const a = c.controlPoints[0] as Point;
    const b = c.controlPoints[c.controlPoints.length - 1] as Point;
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    const t = d2 > 1e-24 ? clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy + (p[2] - a[2]) * dz) / d2, 0, 1) : 0;
    const q: Point = [a[0] + t * dx, a[1] + t * dy, a[2] + t * dz];
    return { dist: dist(p, q), point: q };
  }

  const [t0, t1] = curveDomain(c);
  if (!Number.isFinite(t0) || !Number.isFinite(t1) || !(t1 > t0)) return null;
  const ev = curveEvaluator(c);
  const d1 = curveD1Evaluator(c);

  // Collect distinct knot spans and multi-start sample every span so circular/periodic curves never miss global min.
  const spans: number[] = [t0];
  for (let i = 0; i < c.knots.length; i++) {
    const k = c.knots[i];
    if (k > spans[spans.length - 1] + 1e-12 && k < t1 - 1e-12) spans.push(k);
  }
  spans.push(t1);
  const samplesPerSpan = Math.max(8, Math.ceil(32 / Math.max(1, spans.length - 1)));
  const ts: number[] = [];
  const d2s: number[] = [];
  const evalD2 = (t: number): number => {
    const q = ev(t);
    const dx = q[0] - p[0], dy = q[1] - p[1], dz = q[2] - p[2];
    return dx * dx + dy * dy + dz * dz;
  };
  for (let s = 0; s < spans.length - 1; s++) {
    const sa = spans[s], sb = spans[s + 1];
    const n = s === spans.length - 2 ? samplesPerSpan : samplesPerSpan - 1;
    for (let j = 0; j <= n; j++) {
      const t = sa + ((sb - sa) * j) / samplesPerSpan;
      const val = evalD2(t);
      if (!Number.isFinite(val)) return null;
      ts.push(t);
      d2s.push(val);
    }
  }

  let bestT = ts[0], bestD2 = d2s[0];
  // Refine every local minimum (plus global minimum bracket).
  const refineBracket = (lo: number, hi: number) => {
    let t = goldenMin(evalD2, lo, hi, 44);
    // Polish with damped Gauss-Newton on F(t) = (C(t) - p) . C'(t) = 0.
    for (let it = 0; it < 6; it++) {
      const { point: q, derivative: dq } = d1(t);
      const rx = q[0] - p[0], ry = q[1] - p[1], rz = q[2] - p[2];
      const num = rx * dq[0] + ry * dq[1] + rz * dq[2];
      const den = dq[0] * dq[0] + dq[1] * dq[1] + dq[2] * dq[2];
      if (!(den > 1e-20)) break;
      const step = num / den;
      const cand = clamp(t - step, lo, hi);
      const candD2 = evalD2(cand);
      if (candD2 <= evalD2(t)) t = cand;
      else break;
      if (Math.abs(step) <= 1e-13 * (1 + Math.abs(t))) break;
    }
    const val = evalD2(t);
    if (val < bestD2) { bestD2 = val; bestT = t; }
  };

  for (let i = 0; i < ts.length; i++) {
    const isMin =
      (i === 0 && d2s[0] <= d2s[1]) ||
      (i === ts.length - 1 && d2s[i] <= d2s[i - 1]) ||
      (i > 0 && i < ts.length - 1 && d2s[i] <= d2s[i - 1] && d2s[i] <= d2s[i + 1]);
    if (isMin) {
      const lo = i > 0 ? ts[i - 1] : ts[0];
      const hi = i < ts.length - 1 ? ts[i + 1] : ts[ts.length - 1];
      refineBracket(lo, hi);
    }
  }
  const q = ev(bestT);
  if (!isFinitePoint3(q)) return null;
  return { dist: Math.sqrt(Math.max(0, bestD2)), point: q };
}

/** 2D point-in-polygon parity (ray-casting + strict boundary check, winding-invariant for CCW/CW loops). */
function pointInPolygon2D(u: number, v: number, poly: readonly (readonly [number, number])[], eps = 1e-7): 'in' | 'out' | 'on' {
  const n = poly.length;
  if (n < 3) return 'out';
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = poly[j][0], ay = poly[j][1];
    const bx = poly[i][0], by = poly[i][1];
    const dx = bx - ax, dy = by - ay;
    const d2 = dx * dx + dy * dy;
    if (d2 > 1e-24) {
      const t = clamp(((u - ax) * dx + (v - ay) * dy) / d2, 0, 1);
      const px = ax + t * dx - u, py = ay + t * dy - v;
      if (px * px + py * py <= eps * eps) return 'on';
    }
    if ((ay > v) !== (by > v)) {
      const xInt = ax + ((v - ay) * dx) / (by - ay);
      if (u < xInt) inside = !inside;
    }
  }
  return inside ? 'in' : 'out';
}

function sampleEdge3D(edge: BrepEdge, forward: boolean): Point[] {
  const c = edge.curve;
  if (isLineCurve(c)) {
    const a = c.controlPoints[0] as Point;
    const b = c.controlPoints[c.controlPoints.length - 1] as Point;
    return forward ? [a, b] : [b, a];
  }
  const [t0, t1] = curveDomain(c);
  const ev = curveEvaluator(c);
  const spans = Math.max(1, c.knots.length - 2 * c.degree - 1);
  const steps = Math.max(24, Math.min(96, spans * 16));
  const out: Point[] = [];
  for (let k = 0; k <= steps; k++) {
    const frac = forward ? k / steps : 1 - k / steps;
    out.push(ev(t0 + (t1 - t0) * frac));
  }
  return out;
}

function sampleLoop3D(
  loop: BrepLoop,
  coedges: ReadonlyMap<string, BrepCoedge>,
  edges: ReadonlyMap<string, BrepEdge>,
): Point[] | null {
  const pts: Point[] = [];
  for (const cid of loop.coedges) {
    const ce = coedges.get(cid);
    if (!ce) return null;
    const e = edges.get(ce.edge);
    if (!e || !isFiniteCurve(e.curve)) return null;
    const seg = sampleEdge3D(e, isForward(ce));
    for (let k = 0; k < seg.length; k++) {
      const pt = seg[k];
      const prev = pts[pts.length - 1];
      if (!prev || dist(prev, pt) > 1e-9) pts.push(pt);
    }
  }
  if (pts.length > 1 && dist(pts[0], pts[pts.length - 1]) <= 1e-9) pts.pop();
  return pts;
}

function pointInPeriodicTrimmedLoops(
  u: number,
  v: number,
  outerLoops: readonly (readonly (readonly [number, number])[])[],
  innerLoops: readonly (readonly (readonly [number, number])[])[],
  uPeriod: number,
  vPeriod: number,
  eps = 1e-6,
): boolean {
  if (outerLoops.length === 0) return false;
  const uShifts = uPeriod > 0 ? [-uPeriod, 0, uPeriod] : [0];
  const vShifts = vPeriod > 0 ? [-vPeriod, 0, vPeriod] : [0];
  let inOuter = false;
  for (const du of uShifts) {
    for (const dv of vShifts) {
      for (const ol of outerLoops) {
        const cls = pointInPolygon2D(u + du, v + dv, ol, eps);
        if (cls === 'in' || cls === 'on') { inOuter = true; break; }
      }
      if (inOuter) break;
    }
    if (inOuter) break;
  }
  if (!inOuter) return false;
  for (const du of uShifts) {
    for (const dv of vShifts) {
      for (const il of innerLoops) {
        if (pointInPolygon2D(u + du, v + dv, il, eps) === 'in') return false;
      }
    }
  }
  return true;
}

function closestPointOnTriangle3D(p: Point, a: Point, b: Point, c: Point): { d2: number; point: Point } {
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return { d2: dot(ap, ap), point: a };
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return { d2: dot(bp, bp), point: b };
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const q = add(a, scale(ab, v));
    const r = sub(p, q);
    return { d2: dot(r, r), point: q };
  }
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return { d2: dot(cp, cp), point: c };
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const q = add(a, scale(ac, w));
    const r = sub(p, q);
    return { d2: dot(r, r), point: q };
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    const q = add(b, scale(sub(c, b), w));
    const r = sub(p, q);
    return { d2: dot(r, r), point: q };
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom, w = vc * denom;
  const q = add(a, add(scale(ab, v), scale(ac, w)));
  const r = sub(p, q);
  return { d2: dot(r, r), point: q };
}

/** Exact distance from point `p` to a trimmed `BrepFace` (analytic plane/cylinder/general NURBS or facet patch). */
function closestPointOnTrimmedFace(
  face: BrepFace,
  p: Point,
  loops: ReadonlyMap<string, BrepLoop>,
  coedges: ReadonlyMap<string, BrepCoedge>,
  edges: ReadonlyMap<string, BrepEdge>,
  edgeDistCache: ReadonlyMap<string, { dist: number; point: Point } | null>,
): { dist: number; point: Point } | null {
  if (face.surface.kind === 'facets') {
    const F: FacetPatch = face.surface;
    if (!F.positions.length || !F.indices.length) return null;
    let bestD2 = Infinity;
    let bestPt: Point = [0, 0, 0];
    const P = F.positions, I = F.indices;
    for (let t = 0; t < I.length; t += 3) {
      const i0 = I[t] * 3, i1 = I[t + 1] * 3, i2 = I[t + 2] * 3;
      const a: Point = [P[i0], P[i0 + 1], P[i0 + 2]];
      const b: Point = [P[i1], P[i1 + 1], P[i1 + 2]];
      const c: Point = [P[i2], P[i2 + 1], P[i2 + 2]];
      if (!isFinitePoint3(a) || !isFinitePoint3(b) || !isFinitePoint3(c)) return null;
      const res = closestPointOnTriangle3D(p, a, b, c);
      if (res.d2 < bestD2) {
        bestD2 = res.d2;
        bestPt = res.point;
      }
    }
    return Number.isFinite(bestD2) ? { dist: Math.sqrt(Math.max(0, bestD2)), point: bestPt } : null;
  }

  const surf = face.surface;
  if (!isFiniteSurface(surf)) return null;

  // 1. Always compute exact boundary minimum across ALL outer & inner loop edges.
  let bestDist = Infinity;
  let bestPt: Point | null = null;
  const faceLoops: BrepLoop[] = [];
  for (const lid of face.loops) {
    const lp = loops.get(lid);
    if (!lp) return null;
    faceLoops.push(lp);
    for (const cid of lp.coedges) {
      const ce = coedges.get(cid);
      if (!ce) return null;
      const ed = edgeDistCache.get(ce.edge);
      if (ed === null || ed === undefined) return null;
      if (ed.dist < bestDist) {
        bestDist = ed.dist;
        bestPt = ed.point;
      }
    }
  }
  if (bestPt === null) return null;

  const g = faceGeometry(face);

  // 2a. Analytic Plane: exact orthogonal projection + exact 2D trimmed outer/inner loop parity.
  if (g.kind === 'plane') {
    const { u: e1, v: e2 } = orthonormalBasis3(g.n);
    const signedH = dot(sub(p, g.o), g.n);
    const foot = sub(p, scale(g.n, signedH));
    const footDist = Math.abs(signedH);
    if (footDist < bestDist) {
      const df = sub(foot, g.o);
      const fu = dot(df, e1), fv = dot(df, e2);
      const outerPolys: [number, number][][] = [];
      const innerPolys: [number, number][][] = [];
      for (const lp of faceLoops) {
        const pts3 = sampleLoop3D(lp, coedges, edges);
        if (!pts3) return null;
        const poly = pts3.map(q => {
          const dq = sub(q, g.o);
          return [dot(dq, e1), dot(dq, e2)] as [number, number];
        });
        if (lp.kind === 'outer') outerPolys.push(poly);
        else innerPolys.push(poly);
      }
      if (pointInPeriodicTrimmedLoops(fu, fv, outerPolys, innerPolys, 0, 0, 1e-6)) {
        bestDist = footDist;
        bestPt = foot;
      }
    }
    return { dist: bestDist, point: bestPt };
  }

  // 2b. Analytic Cylinder: exact radial projection (including on-axis points!) + periodic (theta, v) trim parity.
  if (g.kind === 'cylinder') {
    const a = unit(g.a);
    const { u: e1, v: e2 } = orthonormalBasis3(a);
    const dp = sub(p, g.c);
    const pv = dot(dp, a);
    const radial = sub(dp, scale(a, pv));
    const rho = len(radial);

    // Build unwrapped 2D loop polygons in (theta, v) chart.
    let vMin = Infinity, vMax = -Infinity;
    const outerPolys: [number, number][][] = [];
    const innerPolys: [number, number][][] = [];
    for (const lp of faceLoops) {
      const pts3 = sampleLoop3D(lp, coedges, edges);
      if (!pts3 || pts3.length < 3) return null;
      const poly: [number, number][] = [];
      let prevTh: number | null = null;
      for (const q of pts3) {
        const dq = sub(q, g.c);
        const qv = dot(dq, a);
        if (qv < vMin) vMin = qv;
        if (qv > vMax) vMax = qv;
        let th = Math.atan2(dot(dq, e2), dot(dq, e1));
        if (prevTh !== null) {
          while (th - prevTh > Math.PI) th -= TWO_PI;
          while (th - prevTh < -Math.PI) th += TWO_PI;
        }
        prevTh = th;
        poly.push([th, qv]);
      }
      if (lp.kind === 'outer') outerPolys.push(poly);
      else innerPolys.push(poly);
    }

    const inCylTrim = (thRaw: number, qv: number): boolean => {
      if (qv < vMin - 1e-6 || qv > vMax + 1e-6) return false;
      return pointInPeriodicTrimmedLoops(thRaw, qv, outerPolys, innerPolys, TWO_PI, 0, 1e-6);
    };

    const candidateAngles: number[] = [];
    if (rho > 1e-12) {
      const th0 = Math.atan2(dot(radial, e2), dot(radial, e1));
      candidateAngles.push(th0, th0 + Math.PI);
    } else {
      // Point lies on the cylinder axis: every point on the ring at height pv has identical distance g.r.
      for (let k = 0; k < 16; k++) candidateAngles.push(-Math.PI + (TWO_PI * k) / 16);
    }
    for (const th of candidateAngles) {
      const q = add(g.c, add(scale(a, pv), add(scale(e1, g.r * Math.cos(th)), scale(e2, g.r * Math.sin(th)))));
      const d = dist(p, q);
      if (d < bestDist && inCylTrim(th, pv)) {
        bestDist = d;
        bestPt = q;
      }
    }
    return { dist: bestDist, point: bestPt };
  }

  // 2c. General NURBS / Cone / Sphere / Torus: Gauss-Newton closest point + (u, v) trim parity.
  const dom = surfaceDomain(surf);
  const cp = closestPointOnSurface(surf, p);
  if (cp && isFinitePoint3(cp.point) && Number.isFinite(cp.distance) && cp.distance < bestDist) {
    // Check if (cp.u, cp.v) lies inside the face's trimmed UV domain.
    const uSpan = dom.u[1] - dom.u[0], vSpan = dom.v[1] - dom.v[0];
    const outerUV: [number, number][][] = [];
    const innerUV: [number, number][][] = [];
    let trimOk = true;
    for (const lp of faceLoops) {
      const poly: [number, number][] = [];
      for (const cid of lp.coedges) {
        const ce = coedges.get(cid);
        if (!ce) { trimOk = false; break; }
        if (ce.pcurve && isFiniteCurve(ce.pcurve)) {
          const [t0, t1] = curveDomain(ce.pcurve);
          const pev = curveEvaluator(ce.pcurve);
          const steps = isLineCurve(ce.pcurve) ? 1 : 24;
          for (let k = 0; k <= steps; k++) {
            const frac = isForward(ce) ? k / steps : 1 - k / steps;
            const uv = pev(t0 + (t1 - t0) * frac);
            poly.push([uv[0], uv[1]]);
          }
        } else {
          const e = edges.get(ce.edge);
          if (!e) { trimOk = false; break; }
          const pts3 = sampleEdge3D(e, isForward(ce));
          for (const pt of pts3) {
            const proj = closestPointOnSurface(surf, pt);
            if (!proj || !Number.isFinite(proj.u) || !Number.isFinite(proj.v)) { trimOk = false; break; }
            poly.push([proj.u, proj.v]);
          }
        }
        if (!trimOk) break;
      }
      if (!trimOk) break;
      if (lp.kind === 'outer') outerUV.push(poly);
      else innerUV.push(poly);
    }
    if (trimOk && outerUV.length > 0) {
      const epsUV = Math.max(1e-6, 1e-6 * Math.max(uSpan, vSpan));
      const isPeriodicU = uSpan > 0 && [0.1, 0.5, 0.9].every(frac => {
        const vv = dom.v[0] + vSpan * frac;
        return dist(evaluateSurface(surf, dom.u[0], vv), evaluateSurface(surf, dom.u[1], vv)) <= 1e-6;
      });
      const isPeriodicV = vSpan > 0 && [0.1, 0.5, 0.9].every(frac => {
        const uu = dom.u[0] + uSpan * frac;
        return dist(evaluateSurface(surf, uu, dom.v[0]), evaluateSurface(surf, uu, dom.v[1])) <= 1e-6;
      });
      const inUV = pointInPeriodicTrimmedLoops(
        cp.u,
        cp.v,
        outerUV,
        innerUV,
        isPeriodicU ? uSpan : 0,
        isPeriodicV ? vSpan : 0,
        epsUV,
      );
      if (inUV) {
        bestDist = cp.distance;
        bestPt = [cp.point[0], cp.point[1], cp.point[2]];
      }
    }
  }

  void cross;
  return { dist: bestDist, point: bestPt };
}

/**
 * Read-only exact distance query from a 3D point to a trimmed B-rep's edges and/or faces.
 * Respects trimmed outer & inner hole loops, curved analytic/NURBS geometry, and detects
 * nearest-distance ties within `tieTolerance` (default `1e-9 mm`).
 */
export function exactDistance(
  brep: Brep,
  point: readonly [number, number, number],
  options: ExactDistanceOptions = {},
): ExactDistanceResult {
  if (!brep || typeof brep !== 'object' || !Array.isArray(brep.faces) || !Array.isArray(brep.edges)) {
    brepInput('exactDistance: expected a valid B-rep');
  }
  if (!Array.isArray(point) || point.length !== 3 || !isFinitePoint3(point)) {
    brepInput('exactDistance: point must be a finite [x, y, z] triple');
  }
  const targets: ExactDistanceTargets = options.targets ?? 'both';
  if (targets !== 'edges' && targets !== 'faces' && targets !== 'both') {
    brepInput(`exactDistance: invalid targets "${String(targets)}" (expected edges | faces | both)`);
  }
  const radius = options.radius;
  if (radius !== undefined && (!Number.isFinite(radius) || radius < 0)) {
    brepInput(`exactDistance: radius must be a finite non-negative number (got ${radius})`);
  }
  const maxCandidates = options.maxCandidates ?? DEFAULT_MAX_CANDIDATES;
  if (!Number.isInteger(maxCandidates) || maxCandidates < 1) {
    brepInput(`exactDistance: maxCandidates must be a positive integer (got ${maxCandidates})`);
  }
  const tieTolerance = options.tieTolerance ?? DEFAULT_TIE_TOLERANCE_MM;
  if (!Number.isFinite(tieTolerance) || tieTolerance < 0) {
    brepInput(`exactDistance: tieTolerance must be a finite non-negative number (got ${tieTolerance})`);
  }

  const p: Point = [point[0], point[1], point[2]];
  const verts = new Map<string, BrepVertex>(brep.vertices.map(v => [v.id, v]));
  const edges = new Map<string, BrepEdge>(brep.edges.map(e => [e.id, e]));
  const loops = new Map<string, BrepLoop>(brep.loops.map(l => [l.id, l]));
  const coedges = new Map<string, BrepCoedge>(brep.coedges.map(c => [c.id, c]));

  const indeterminateReasons: string[] = [];
  const edgeDistCache = new Map<string, { dist: number; point: Point } | null>();
  const allCandidates: ExactDistanceCandidate[] = [];

  for (const edge of brep.edges) {
    const res = closestPointOnBrepEdge(edge, p, verts);
    edgeDistCache.set(edge.id, res);
    if (!res) {
      indeterminateReasons.push(`edge "${edge.id}" has degenerate or non-finite geometry`);
      continue;
    }
    if (targets === 'edges' || targets === 'both') {
      if (radius === undefined || res.dist <= radius + 1e-12) {
        allCandidates.push({
          kind: 'edge',
          id: edge.id,
          ...(edge.name ? { name: edge.name } : {}),
          distance: res.dist,
          closestPoint: res.point,
          selector: `edge:${edge.name || edge.id}`,
        });
      }
    }
  }

  if (targets === 'faces' || targets === 'both') {
    for (const face of brep.faces) {
      const res = closestPointOnTrimmedFace(face, p, loops, coedges, edges, edgeDistCache);
      if (!res) {
        indeterminateReasons.push(`face "${face.id}" has degenerate, non-finite, or broken boundary topology`);
        continue;
      }
      if (radius === undefined || res.dist <= radius + 1e-12) {
        allCandidates.push({
          kind: 'face',
          id: face.id,
          ...(face.name ? { name: face.name } : {}),
          distance: res.dist,
          closestPoint: res.point,
          selector: `face:${face.name || face.id}`,
        });
      }
    }
  }

  allCandidates.sort((a, b) =>
    (a.distance - b.distance)
    || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0)
    || (a.selector < b.selector ? -1 : a.selector > b.selector ? 1 : 0)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

  const nearestDistance = allCandidates.length > 0 ? allCandidates[0].distance : null;
  const tiedCandidateIds = nearestDistance !== null
    ? allCandidates.filter(c => Math.abs(c.distance - nearestDistance) <= tieTolerance).map(c => c.id)
    : [];
  const tieDetected = tiedCandidateIds.length > 1;
  const status: 'complete' | 'indeterminate' = indeterminateReasons.length > 0 ? 'indeterminate' : 'complete';

  return {
    status,
    nearestDistance,
    tieDetected,
    tiedCandidateIds,
    candidates: allCandidates.slice(0, maxCandidates),
    indeterminateReasons,
  };
}
