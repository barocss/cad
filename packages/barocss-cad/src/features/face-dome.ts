// Solid -> Modify -> Dome (#2815):
// Builds an exact closed watertight 2-manifold convex (raised) or concave (dished)
// spherical or elliptical dome solid fitted to any planar circular, rectangular, or
// polygonal face loop, ready for clean non-tangent Boolean union or difference.
import { KernelError } from '../core/barocss-error.js';
import { curveDomain, evaluateCurve, makeCurve, makeSurface, surfaceDomain } from '../core/math.js';
import { evaluateCurveD1, evaluateSurfaceD1 } from '../core/derivatives.js';
import { splitCurveAtParameterGeometry } from '../nurbs/curves/curve-parameter-split.js';
import { insertCurveKnotCoefficientsTrusted } from '../nurbs/curves/curve-knot-insertion.js';
import { alignG1DerivativePair, interpolateRationalCurve } from '../blend/offset-cavity.js';
import { cross, cross2, dot, len, scale, sub, unit, dist, dist2, clamp, dot2, lerp2, lineSeg2, pointInPolygon2D, aabb3OfPoints } from '../core/vec3.js';
import { linearToleranceMM } from '../numeric-policy.js';
import {
  buildBrep, bilinearSurface, brepOuterLoop, brepSolidBody, brepUse, checkBrepStrict,
  isLineCurve, brepEdgeMaps, coedgeStartVertex, coedgeEndVertex, isForward,
  type Brep, type BrepBuildInput, type BrepFaceInput,
} from '../brep/brep-core.js';
import { analyticCylinder, analyticPlane } from '../brep/analytic-descriptor.js';
import { circleOf } from '../brep/brep-tessellate.js';
import { revolveProfile } from '../brep/revolve.js';
import { transformBrep } from '../brep/brep-transform.js';
import { closestSurfacePointUV, createPolyhedralSolidBuilder, normalizeBrepEdgeNames } from '../brep/freeform-surface-utils.js';
import { segEnd, segStart } from '../brep/curved-arrangement.js';
import { offsetMixedLoopInward1to1, sampleMixedLoop2D, type LineOrArcSeg2 } from './cell-grid-custom.js';
import type { ProfileSegmentInput } from '../brep/profile-loop-core.js';
import type { Point } from '../types.js';

export type FaceDomeShape = 'elliptical' | 'spherical';
export type FaceDomeDirection = 'convex' | 'concave';

export interface FaceDomeNurbsSeg2 {
  readonly kind: 'nurbs';
  readonly degree: number;
  readonly knots: readonly number[];
  readonly pts2: readonly (readonly [number, number])[];
  readonly weights: readonly number[];
}

export type FaceDomeRimSeg2 = LineOrArcSeg2 | FaceDomeNurbsSeg2;

export interface FaceDomeOptions {
  readonly id?: string;
  /** Ordered 2D CCW boundary polygon points [u, v] in the face plane frame (mm). */
  readonly boundary2D: readonly (readonly [number, number])[];
  /** Optional exact 2D CCW Line+Arc outer boundary segments in the face plane frame (mm). */
  readonly boundarySegments2D?: readonly LineOrArcSeg2[];
  /** Optional exact 2D CCW rational NURBS/Line/Arc outer boundary curves in the face plane frame (mm). */
  readonly boundaryCurves2D?: readonly FaceDomeRimSeg2[];
  /** Dome rise (convex) or dish depth (concave) in mm. */
  readonly height: number;
  /** Dome meridian curvature law. */
  readonly shape: FaceDomeShape;
  /** Convex (raised outward) or concave (dished inward). */
  readonly direction: FaceDomeDirection;
  /** Smooth multi-ring pillow dome (true) vs faceted architectural dome (false). */
  readonly continuous?: boolean;
  /** Perimeter flat seating flange inset in mm (default 0). */
  readonly inset?: number;
  /** Radial/axial embed skirt depth for clean non-tangent Boolean integration (mm). */
  readonly embed?: number;
}

export interface FaceDomeReport {
  readonly shape: FaceDomeShape;
  readonly direction: FaceDomeDirection;
  readonly height: number;
  readonly inset: number;
  readonly continuous: boolean;
  readonly faceArea: number;
}

export class FaceDomeError extends KernelError {
  constructor(readonly refusal: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'GEOMETRY' | 'CAPABILITY', detail: string) {
    super(`dome: ${detail}`, { code: refusal });
    this.name = 'FaceDomeError';
  }
}

const K2 = [0, 0, 0, 1, 1, 1];
function domeErr(r: FaceDomeError['refusal'], m: string): never { throw new FaceDomeError(r, m); }

export function collectCoplanarSiblingFaces(brep: Brep, seed: Brep['faces'][number], coplanar: readonly Brep['faces'][number][]): Brep['faces'][number][] {
  if (coplanar.length <= 1) return [seed];
  const { loops: loopMap, coedges: coMap } = brepEdgeMaps(brep);
  const edgeSets = new Map(coplanar.map(fc => [fc.id, new Set(fc.loops.flatMap(lid => (loopMap.get(lid)?.coedges ?? []).map(cid => coMap.get(cid)?.edge).filter((e): e is string => Boolean(e))))]));
  const group = [seed], visited = new Set([seed.id]), q = [seed];
  while (q.length) {
    const curE = edgeSets.get(q.shift()!.id);
    if (!curE) continue;
    for (const c of coplanar) {
      if (!visited.has(c.id) && [...curE].some(e => edgeSets.get(c.id)?.has(e))) { visited.add(c.id); group.push(c); q.push(c); }
    }
  }
  return group;
}

export function extractChainedBoundaryCoedges(brep: Brep, faceIds: readonly string[], allowInner = false) {
  if (!faceIds.length) domeErr('REFERENCE', 'no face');
  const maps = brepEdgeMaps(brep), { loops: loopsById, coedges: coedgesById, edges: edgesById } = maps;
  const outerCoedges: Brep['coedges'][number][] = [];
  for (const faceId of faceIds) {
    const face = brep.faces.find(f => f.id === faceId);
    if (!face) domeErr('REFERENCE', `face ${faceId} missing`);
    let hasOuter = false;
    for (const lid of face.loops) {
      const lp = loopsById.get(lid);
      if (!lp?.coedges.length) continue;
      if (lp.kind === 'inner') { if (allowInner) continue; domeErr('CAPABILITY', 'inner hole loop not supported'); }
      hasOuter = true;
      for (const cid of lp.coedges) { const ce = coedgesById.get(cid); if (ce) outerCoedges.push(ce); }
    }
    if (!hasOuter) domeErr('GEOMETRY', 'missing outer loop');
  }
  const counts = new Map<string, number>();
  for (const ce of outerCoedges) counts.set(ce.edge, (counts.get(ce.edge) ?? 0) + (isForward(ce) ? 1 : -1));
  const bnd = outerCoedges.filter(ce => {
    if (!counts.get(ce.edge)) return false;
    const cps = edgesById.get(ce.edge)?.curve.controlPoints;
    return !!cps && !(cps.length >= 2 && cps.every(cp => dist(cp, cps[0]) <= 1e-9));
  });
  if (!bnd.length) domeErr('GEOMETRY', 'degenerate boundary');
  let orderedCoedges = bnd;
  if (faceIds.length > 1 || bnd.length !== outerCoedges.length) {
    const eps = bnd.map(ce => {
      const ed = edgesById.get(ce.edge)!, [t0, t1] = curveDomain(ed.curve);
      return { ce, pS: evaluateCurve(ed.curve, isForward(ce) ? t0 : t1), pE: evaluateCurve(ed.curve, isForward(ce) ? t1 : t0), vS: coedgeStartVertex(ce, ed), vE: coedgeEndVertex(ce, ed) };
    });
    const used = new Uint8Array(eps.length), chained = [eps[0].ce];
    used[0] = 1;
    let cur = eps[0];
    for (let step = 1; step < eps.length; step++) {
      let ni = -1, best = 1e-4;
      for (let j = 0; j < eps.length; j++) {
        if (used[j]) continue;
        if (eps[j].vS === cur.vE) { ni = j; break; }
        const d = dist(eps[j].pS, cur.pE);
        if (d < best) { best = d; ni = j; }
      }
      if (ni < 0) domeErr('CAPABILITY', 'disconnected outer loops');
      used[ni] = 1; cur = eps[ni]; chained.push(cur.ce);
    }
    orderedCoedges = chained;
  }
  return { orderedCoedges, maps };
}

function sampleCoedges2D(
  orderedCoedges: readonly Brep['coedges'][number][],
  edgesById: ReadonlyMap<string, Brep['edges'][number]>,
  project2: (p: Point) => Vec2,
): Vec2[] {
  const pts: Vec2[] = [];
  for (const ce of orderedCoedges) {
    const edge = edgesById.get(ce.edge);
    if (!edge) continue;
    const [t0, t1] = curveDomain(edge.curve), segs = isLineCurve(edge.curve) ? 4 : 12;
    for (let k = 0; k < segs; k++) {
      const f = k / segs;
      const p2 = project2(evaluateCurve(edge.curve, isForward(ce) ? t0 + f * (t1 - t0) : t1 - f * (t1 - t0)));
      if (!pts.length || dist2(p2, pts[pts.length - 1]) > 1e-4) pts.push(p2);
    }
  }
  if (pts.length > 2 && dist2(pts[pts.length - 1], pts[0]) < 1e-4) pts.pop();
  return pts;
}

function curveToNurbs2D(c: Brep['edges'][number]['curve'], fwd: boolean, project2: (p: Point) => Vec2): FaceDomeNurbsSeg2 {
  const [t0, t1] = curveDomain(c), span = t1 - t0 || 1;
  const rk = c.knots.map(k => (k - t0) / span);
  const rp = c.controlPoints.map(project2);
  const rw = c.weights ? [...c.weights] : rp.map(() => 1);
  return {
    kind: 'nurbs',
    degree: c.degree,
    knots: fwd ? rk : [...rk].reverse().map(k => 1 - k),
    pts2: fwd ? rp : [...rp].reverse(),
    weights: fwd ? rw : [...rw].reverse(),
  };
}

/** Extract a clean ordered 2D CCW boundary polygon from one or more coplanar planar B-rep faces,
 *  cancelling internal/shared seam edges (e.g. 360° Revolve radial seam/pole caps) and skipping degenerate pole edges. */
export function extractPlanarFacesLoop2D(
  brep: Brep,
  faceIds: readonly string[],
  origin: Point,
  e1: Point,
  e2: Point,
): [number, number][] {
  const { orderedCoedges, maps: { edges: edgesById } } = extractChainedBoundaryCoedges(brep, faceIds);
  const pts = sampleCoedges2D(orderedCoedges, edgesById, p => { const d = sub(p, origin); return [dot(d, e1), dot(d, e2)]; });
  if (pts.length < 3) throw new FaceDomeError('GEOMETRY', 'picked face boundary is degenerate');
  if (signedPolygonAreaAndCentroid2D(pts).area2 < 0) pts.reverse();
  return pts;
}

/** Extract a clean ordered 2D CCW boundary polygon from a planar B-rep face's outer loop. */
export function extractPlanarFaceLoop2D(
  brep: Brep,
  faceId: string,
  origin: Point,
  e1: Point,
  e2: Point,
): [number, number][] {
  return extractPlanarFacesLoop2D(brep, [faceId], origin, e1, e2);
}

/**
 * Extract exact 2D CCW rational NURBS boundary segments for a single planar B-rep face with no inner holes
 * whenever its outer loop contains freeform/spline curves (#6129).
 */
export function extractPlanarFaceNurbsRim2D(
  brep: Brep, faceId: string, origin: Point, e1: Point, e2: Point,
): FaceDomeNurbsSeg2[] | null {
  let orderedCoedges: Brep['coedges'][number][], edgesById: ReadonlyMap<string, Brep['edges'][number]>;
  try { ({ orderedCoedges, maps: { edges: edgesById } } = extractChainedBoundaryCoedges(brep, [faceId])); } catch { return null; }
  const project2 = (p: Point): Vec2 => { const d = sub(p, origin); return [dot(d, e1), dot(d, e2)]; };
  let hasFreeform = false;
  const raw: { c: Brep['edges'][number]['curve']; fwd: boolean }[] = [];
  for (const ce of orderedCoedges) {
    const ed = edgesById.get(ce.edge);
    if (!ed) return null;
    const c = ed.curve, [t0, t1] = curveDomain(c), fwd = isForward(ce);
    if (!isLineCurve(c) && !circleOf(c)) hasFreeform = true;
    if (orderedCoedges.length === 1 || dist(evaluateCurve(c, t0), evaluateCurve(c, t1)) <= 1e-6) {
      const { lower: cA, upper: cB } = splitCurveAtParameterGeometry(c, { parameter: 0.5 * (t0 + t1), lowerCurveId: `${ed.id}_a`, upperCurveId: `${ed.id}_b` });
      raw.push(...(fwd ? [{ c: cA, fwd: true }, { c: cB, fwd: true }] : [{ c: cB, fwd: false }, { c: cA, fwd: false }]));
    } else raw.push({ c, fwd });
  }
  if (!hasFreeform || raw.length < 2) return null;
  const { area2 } = signedPolygonAreaAndCentroid2D(sampleCoedges2D(orderedCoedges, edgesById, project2));
  if (Math.abs(area2) <= 1e-6) return null;
  const items = area2 < 0 ? raw.reverse().map(r => ({ c: r.c, fwd: !r.fwd })) : raw;
  return mergeSmoothNurbsRimRuns(items.map(r => curveToNurbs2D(r.c, r.fwd, project2)));
}

interface MergeableNurbsRun {
  readonly degree: number;
  readonly knots: readonly number[];
  readonly pts2: readonly (readonly [number, number])[];
  readonly weights: readonly number[];
  readonly slopes2?: readonly Vec2[];
  readonly edgeUses?: readonly { readonly edge: string; readonly sense: 'forward' | 'reversed' }[];
  readonly spanMeta?: readonly { readonly k: number; readonly u0: number; readonly u1: number }[];
  readonly startVertex?: string;
}

/**
 * Merge consecutive same-degree G1-continuous 2D NURBS rim segments into at most 2 half-loop
 * multi-span NURBS curves (respecting the 64-pole kernel cap) so closed smooth spline domes
 * emit 2 clean Class-A dome faces instead of N narrow radial wedges (#6129, #6177).
 */
function mergeSmoothNurbsRimRuns<T extends MergeableNurbsRun>(segs: readonly T[]): T[] {
  const n = segs.length;
  if (n <= 2) return [...segs];
  const tang = (s: MergeableNurbsRun, end: boolean): Vec2 | null => {
    const p = s.pts2, i = end ? p.length - 2 : 0, dx = p[i + 1][0] - p[i][0], dy = p[i + 1][1] - p[i][1], l = Math.hypot(dx, dy);
    return l > 1e-9 ? [dx / l, dy / l] : null;
  };
  const canJoin = (a: MergeableNurbsRun, b: MergeableNurbsRun): boolean => {
    if (a.degree !== b.degree || a.degree < 2 || dist2(a.pts2[a.pts2.length - 1], b.pts2[0]) > 1e-5) return false;
    const tA = tang(a, true), tB = tang(b, false);
    return !!tA && !!tB && dot2(tA, tB) >= 1 - 1e-3;
  };
  const joinRun = (run: readonly T[]): T => {
    if (run.length === 1) return run[0];
    const deg = run[0].degree, m = run.length;
    const pts2: Vec2[] = [[run[0].pts2[0][0], run[0].pts2[0][1]]];
    const slopes2: Vec2[] | undefined = run[0].slopes2 ? [[run[0].slopes2[0][0], run[0].slopes2[0][1]]] : undefined;
    const edgeUses: { readonly edge: string; readonly sense: 'forward' | 'reversed' }[] | undefined = run[0].edgeUses ? [] : undefined;
    const spanMeta: { readonly k: number; readonly u0: number; readonly u1: number }[] | undefined = run[0].spanMeta ? [] : undefined;
    const weights = [run[0].weights[0]], knots = new Array<number>(deg + 1).fill(0);
    for (let i = 0; i < m; i++) {
      const s = run[i], wScale = weights[weights.length - 1] / (s.weights[0] || 1);
      if (edgeUses && s.edgeUses) edgeUses.push(...s.edgeUses);
      if (spanMeta && s.spanMeta) spanMeta.push(...s.spanMeta);
      for (let j = 1; j < s.pts2.length; j++) {
        pts2.push([s.pts2[j][0], s.pts2[j][1]]);
        if (slopes2 && s.slopes2) slopes2.push([s.slopes2[j][0], s.slopes2[j][1]]);
        weights.push(s.weights[j] * wScale);
      }
      const k0 = s.knots[0], kSpan = (s.knots[s.knots.length - 1] - k0) || 1;
      for (let j = deg + 1; j < s.knots.length - deg - 1; j++) knots.push((i + (s.knots[j] - k0) / kSpan) / m);
      if (i < m - 1) for (let r = 0; r < deg; r++) knots.push((i + 1) / m);
    }
    for (let r = 0; r <= deg; r++) knots.push(1);
    return { ...run[0], degree: deg, knots, pts2, weights, ...(slopes2 ? { slopes2 } : {}), ...(edgeUses ? { edgeUses } : {}), ...(spanMeta ? { spanMeta } : {}) };
  };

  const allSmooth = segs.every((s, i) => canJoin(s, segs[(i + 1) % n]));
  const totalPoles = segs.reduce((acc, s) => acc + s.pts2.length - 1, 0);
  const cap = allSmooth ? Math.ceil(totalPoles / Math.max(2, Math.ceil(totalPoles / 40))) : 48;
  const runs: T[][] = [[segs[0]]];
  for (let i = 1; i < n; i++) {
    const cur = runs[runs.length - 1];
    if (canJoin(cur[cur.length - 1], segs[i]) && cur.reduce((acc, s) => acc + s.pts2.length - 1, 0) + segs[i].pts2.length - 1 <= cap) cur.push(segs[i]);
    else runs.push([segs[i]]);
  }
  if (runs.length === 1 && runs[0].length >= 2) {
    const mid = Math.floor(runs[0].length / 2);
    return [joinRun(runs[0].slice(0, mid)), joinRun(runs[0].slice(mid))];
  }
  return runs.map(joinRun);
}

type Vec2 = [number, number];

function signedPolygonAreaAndCentroid2D(pts: readonly Vec2[]): { area2: number; centroid: Vec2 } {
  let area2 = 0, cx = 0, cy = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n], cr = cross2(a, b);
    area2 += cr; cx += (a[0] + b[0]) * cr; cy += (a[1] + b[1]) * cr;
  }
  return { area2, centroid: Math.abs(area2) > 1e-12 ? [cx / (3 * area2), cy / (3 * area2)] : [0, 0] };
}

function minEdgeDistance2D(p: Vec2, poly: readonly Vec2[]): number {
  let rMin = Infinity;
  for (let i = 0, n = poly.length; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n], dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
    const t = l2 > 1e-18 ? clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2, 0, 1) : 0;
    const d = dist2(p, [a[0] + t * dx, a[1] + t * dy]);
    if (d < rMin) rMin = d;
  }
  return rMin;
}

function isStrictlyStarCenter2D(poly: readonly Vec2[], c: Vec2, minC = 1e-4): boolean {
  const n = poly.length;
  if (n < 3) return false;
  let w = 0;
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n], el = dist2(b, a);
    if (el <= 1e-9) return false;
    const u: Vec2 = [a[0] - c[0], a[1] - c[1]], v: Vec2 = [b[0] - c[0], b[1] - c[1]], cr = cross2(u, v);
    if (cr / el <= minC) return false;
    w += Math.atan2(cr, dot2(u, v));
  }
  return Math.abs(w - 2 * Math.PI) < 1e-2;
}

function bbox2D(pts: readonly (readonly [number, number])[]): [number, number, number, number] {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return [x0, x1, y0, y1];
}

function meridianShapeParams(h: number, rRef: number, shape: FaceDomeShape): { a1: number; w1: number } {
  if (shape !== 'spherical') return { a1: 1, w1: Math.SQRT1_2 };
  const q = Math.min(h, rRef * 0.995) / rRef;
  return { a1: 0.5 * (1 + q * q), w1: 1 / Math.sqrt(1 + q * q) };
}

function computeStarKernelCenter2D(poly: readonly Vec2[]): Vec2 | null {
  const [x0, x1, y0, y1] = bbox2D(poly);
  if (!(x1 > x0 && y1 > y0)) return null;
  let ker: Vec2[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  for (let i = 0, n = poly.length; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n], ex = b[0] - a[0], ey = b[1] - a[1], el = Math.hypot(ex, ey);
    if (el <= 1e-9) continue;
    const sd = (q: Vec2) => (ex * (q[1] - a[1]) - ey * (q[0] - a[0])) / el;
    const next: Vec2[] = [];
    for (let j = 0, m = ker.length; j < m; j++) {
      const s = ker[j], p = ker[(j + 1) % m], fs = sd(s), fp = sd(p), sIn = fs >= -1e-12, pIn = fp >= -1e-12;
      if (sIn !== pIn) next.push(lerp2(s, p, fs / (fs - fp)));
      if (pIn) next.push(p);
    }
    ker = next;
    if (ker.length < 3) return null;
  }
  const { area2, centroid } = signedPolygonAreaAndCentroid2D(ker);
  return area2 * 0.5 > 1e-6 ? centroid : null;
}

function resolveStarCenter2D(poly: readonly Vec2[], seed: Vec2, minC = 1e-4): Vec2 | null {
  if (isStrictlyStarCenter2D(poly, seed, minC)) return seed;
  const kc = computeStarKernelCenter2D(poly);
  return kc && isStrictlyStarCenter2D(poly, kc, minC) ? kc : null;
}

function collapseCollinearCorners2D(pts: readonly Vec2[]): { corners: Vec2[]; subdivCounts: number[] } {
  const n = pts.length, idxs: number[] = [];
  for (let i = 0; i < n; i++) {
    const pr = pts[(i - 1 + n) % n], cu = pts[i], nx = pts[(i + 1) % n];
    const x1 = cu[0] - pr[0], y1 = cu[1] - pr[1], x2 = nx[0] - cu[0], y2 = nx[1] - cu[1];
    const l1 = Math.hypot(x1, y1), l2 = Math.hypot(x2, y2);
    if (!(l1 > 1e-9 && l2 > 1e-9 && Math.abs((x1 * y2 - y1 * x2) / (l1 * l2)) < 1e-6 && x1 * x2 + y1 * y2 > 0)) idxs.push(i);
  }
  if (idxs.length < 3) return { corners: pts.map(p => [p[0], p[1]]), subdivCounts: new Array<number>(n).fill(1) };
  return {
    corners: idxs.map(i => [pts[i][0], pts[i][1]]),
    subdivCounts: idxs.map((idx, k) => { const nx = idxs[(k + 1) % idxs.length]; return nx > idx ? nx - idx : n - idx + nx; }),
  };
}

function offsetPolygonInward2D(corners: readonly Vec2[], distance: number): Vec2[] | null {
  const n = corners.length;
  if (n < 3) return null;
  const tang: Vec2[] = [], norm: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const a = corners[i], b = corners[(i + 1) % n], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy);
    if (l <= 1e-9) return null;
    tang.push([dx / l, dy / l]); norm.push([-dy / l, dx / l]);
  }
  const offset: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const nP = norm[(i - 1 + n) % n], nN = norm[i], d = 1 + dot2(nP, nN);
    if (!(d > 1e-4)) return null;
    const s = distance / d, q: Vec2 = [corners[i][0] + (nP[0] + nN[0]) * s, corners[i][1] + (nP[1] + nN[1]) * s];
    if (!Number.isFinite(q[0]) || !Number.isFinite(q[1])) return null;
    offset.push(q);
  }
  for (let i = 0; i < n; i++) {
    const a = offset[i], b = offset[(i + 1) % n];
    if (!((b[0] - a[0]) * tang[i][0] + (b[1] - a[1]) * tang[i][1] > 1e-4) || !pointInPolygon2D(a, corners) || minEdgeDistance2D(a, corners) <= 1e-6) return null;
  }
  return signedPolygonAreaAndCentroid2D(offset).area2 * 0.5 > 0.05 ? offset : null;
}

function finalizeDomeBrep(brep: Brep): Brep {
  normalizeBrepEdgeNames(brep);
  const check = checkBrepStrict(brep);
  if (!check.valid) domeErr('GEOMETRY', `invalid B-rep (${check.issues[0]})`);
  return brep;
}

/** Build a closed watertight 2-manifold dome solid in local face coordinates (z=0 on face, +z along face normal). */
export function buildFaceDomeSolid(opts: FaceDomeOptions): { brep: Brep; faceArea: number } {
  const id = opts.id ?? 'dome', { boundary2D, height: h, shape, direction } = opts;
  const continuous = opts.continuous !== false, inset = opts.inset ?? 0;
  if ((shape !== 'elliptical' && shape !== 'spherical') || (direction !== 'convex' && direction !== 'concave')
    || !(Number.isFinite(h) && h >= 0.3 && h <= 500) || !(Number.isFinite(inset) && inset >= 0)) domeErr('PARAMETER', 'invalid dome parameter');
  const embed = opts.embed ?? clamp(h * 0.15, 0.2, 0.45);
  if (!(Number.isFinite(embed) && embed > 0)) domeErr('PARAMETER', 'invalid embed');
  if (boundary2D.length < 3) domeErr('GEOMETRY', 'degenerate boundary');

  const cleanBoundary: Vec2[] = [];
  for (const pt of boundary2D) {
    if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) domeErr('PARAMETER', 'non-finite boundary');
    if (!cleanBoundary.length || dist2(pt, cleanBoundary[cleanBoundary.length - 1]) > 1e-6) cleanBoundary.push([pt[0], pt[1]]);
  }
  if (cleanBoundary.length > 2 && dist2(cleanBoundary[cleanBoundary.length - 1], cleanBoundary[0]) <= 1e-6) cleanBoundary.pop();
  if (cleanBoundary.length < 3) domeErr('GEOMETRY', 'degenerate boundary');

  let { area2, centroid } = signedPolygonAreaAndCentroid2D(cleanBoundary);
  if (area2 < 0) { cleanBoundary.reverse(); ({ area2, centroid } = signedPolygonAreaAndCentroid2D(cleanBoundary)); }
  const faceArea = area2 * 0.5;
  if (!(faceArea > 0.25)) domeErr('GEOMETRY', 'face too small');

  const { corners, subdivCounts } = collapseCollinearCorners2D(cleanBoundary);
  let c2 = resolveStarCenter2D(corners, centroid);
  if (!c2) domeErr('GEOMETRY', 'not star-shaped');

  const rMin = minEdgeDistance2D(c2, corners);
  if (!(rMin > 0.25)) domeErr('GEOMETRY', 'face too small');

  const effInset = Math.max(inset, clamp(rMin * 0.025, 0.25, 0.4));
  if (effInset >= rMin * 0.85) domeErr('PARAMETER', 'inset too large');

  const offsetCorners = offsetPolygonInward2D(corners, effInset);
  if (!offsetCorners || !(c2 = resolveStarCenter2D(offsetCorners, c2))) domeErr(inset > 0 ? 'PARAMETER' : 'GEOMETRY', 'invalid offset');

  const rimPts: Vec2[] = [];
  for (let i = 0; i < offsetCorners.length; i++) {
    const a = offsetCorners[i], b = offsetCorners[(i + 1) % offsetCorners.length], segs = subdivCounts[i];
    for (let s = 0; s < segs; s++) rimPts.push(lerp2(a, b, s / segs));
  }
  const K = rimPts.length, rRef = rimPts.reduce((acc, p) => acc + dist2(p, c2!), 0) / K, sgn = direction === 'convex' ? 1 : -1;

  if (continuous && K >= 12 && rimPts.every(p => Math.abs(dist2(p, c2!) - rRef) <= Math.max(1e-2, 5e-3 * rRef))) {
    const useSph = shape === 'spherical' && h <= rRef * 0.995, Rs = (rRef * rRef + h * h) / (2 * h);
    const meridianSeg: ProfileSegmentInput = useSph
      ? { kind: 'arc', start: [rRef, 0], center: [0, h - Rs], direction: 'ccw' }
      : { kind: 'nurbs', start: [rRef, 0], degree: 2, knots: K2, controlPoints: [[rRef, 0], [rRef, h], [0, h]], weights: [1, Math.SQRT1_2, 1] };
    const placed = transformBrep(revolveProfile({
      id,
      profile: [{ kind: 'line', start: [0, -embed] }, { kind: 'line', start: [rRef, -embed] }, meridianSeg, { kind: 'line', start: [0, h] }],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 360,
    }), {
      matrix: sgn > 0 ? [1, 0, 0, 0, 0, -1, 0, 1, 0] : [1, 0, 0, 0, 0, 1, 0, -1, 0],
      offset: [c2[0], c2[1], 0],
    });
    return { brep: finalizeDomeBrep({ ...placed, source: { family: 'face-dome', id } }), faceArea };
  }

  if (continuous) {
    let smoothRim: FaceDomeRimSeg2[] | null = null, smoothCenter: Vec2 = c2;
    if (opts.boundarySegments2D && opts.boundarySegments2D.length >= 2) {
      const offsetSegs = offsetMixedLoopInward1to1(opts.boundarySegments2D, effInset, 0.05);
      if (offsetSegs && offsetSegs.length >= 2) {
        const sc = resolveStarCenter2D(sampleMixedLoop2D(offsetSegs, 6), smoothCenter);
        if (sc) {
          smoothCenter = sc;
          smoothRim = offsetSegs.flatMap(s => s.kind === 'arc' && Math.abs(s.sweep) > Math.PI * 0.75
            ? [{ ...s, sweep: s.sweep * 0.5 }, { ...s, t0: s.t0 + s.sweep * 0.5, sweep: s.sweep * 0.5 }] : [s]);
        }
      }
    } else if (opts.boundaryCurves2D && opts.boundaryCurves2D.length >= 2) {
      for (const seg of opts.boundaryCurves2D) {
        if (seg.kind === 'nurbs' && (
          !Number.isInteger(seg.degree) || seg.degree < 1 || seg.pts2.length < seg.degree + 1
          || seg.weights.length !== seg.pts2.length || seg.knots.length !== seg.pts2.length + seg.degree + 1
          || seg.pts2.some(p => !Number.isFinite(p[0]) || !Number.isFinite(p[1]))
          || seg.weights.some(w => !Number.isFinite(w) || !(w > 0)) || seg.knots.some(k => !Number.isFinite(k))
        )) domeErr('PARAMETER', 'invalid boundaryCurves2D');
      }
      const sScale = (rMin - effInset) / rMin;
      if (sScale > 0.1 && sScale < 1) {
        const sp = (p: readonly [number, number]): Vec2 => [c2![0] + sScale * (p[0] - c2![0]), c2![1] + sScale * (p[1] - c2![1])];
        smoothRim = opts.boundaryCurves2D.map((seg): FaceDomeRimSeg2 => seg.kind === 'line'
          ? lineSeg2(sp(seg.a), sp(seg.b))
          : seg.kind === 'arc'
            ? { kind: 'arc', c: sp(seg.c), r: seg.r * sScale, t0: seg.t0, sweep: seg.sweep }
            : { kind: 'nurbs', degree: seg.degree, knots: [...seg.knots], pts2: seg.pts2.map(sp), weights: [...seg.weights] });
      }
    }
    smoothRim ??= offsetCorners.map((a, i) => lineSeg2(a, offsetCorners[(i + 1) % offsetCorners.length]));
    return { brep: buildSmoothNurbsDomeSolid(id, smoothRim, smoothCenter, h, shape, sgn, embed, rRef, linearToleranceMM(Math.max(rRef * 2, h, 20))), faceArea };
  }

  const hEff = Math.min(h, rRef * 0.995), Rs = (rRef * rRef + hEff * hEff) / (2 * hEff);
  const z1 = sgn * (shape === 'elliptical' ? h * Math.SQRT1_2 : (Math.sqrt(Math.max(0, Rs * Rs - 0.5 * rRef * rRef)) - (Rs - hEff)) * (h / hEff));
  const tol = linearToleranceMM(Math.max(rRef * 2, h, 20));
  const { vertices, edges, faces, addVertex, addPolyFace } = createPolyhedralSolidBuilder(id, tol, 0.2);
  const skirt = rimPts.map(p => addVertex([p[0], p[1], -sgn * embed]));
  const r0 = rimPts.map(p => addVertex([p[0], p[1], 0]));
  const r1 = rimPts.map(p => addVertex([c2![0] + (p[0] - c2![0]) * Math.SQRT1_2, c2![1] + (p[1] - c2![1]) * Math.SQRT1_2, z1]));
  const apex = addVertex([c2[0], c2[1], sgn * h]);
  const addO = (name: string, idxs: readonly number[]) => addPolyFace(name, sgn > 0 ? idxs : [...idxs].reverse());
  addO(`${id}.base`, [...skirt].reverse());
  for (let k = 0; k < K; k++) {
    const kn = (k + 1) % K;
    addO(`${id}.skirt_${k}`, [skirt[k], skirt[kn], r0[kn], r0[k]]);
    addO(`${id}.bandA_0_${k}`, [r0[k], r0[kn], r1[kn]]);
    addO(`${id}.bandB_0_${k}`, [r0[k], r1[kn], r1[k]]);
    addO(`${id}.crown_${k}`, [r1[k], r1[kn], apex]);
  }
  return { brep: finalizeDomeBrep(buildBrep({ source: { family: 'face-dome', id }, vertices, edges, bodies: [brepSolidBody(`${id}_body`, [{ id: `${id}_shell`, closed: true, faces }])], tolerance: tol })), faceArea };
}

interface MeridianQuadratic {
  readonly a: readonly [number, number, number];
  readonly z: readonly [number, number, number];
  readonly w: readonly [number, number, number];
}

function buildSmoothNurbsDomeSolid(
  id: string, rimSegs: readonly FaceDomeRimSeg2[], c2: Vec2, h: number,
  shape: FaceDomeShape, sgn: 1 | -1, embed: number, rRef: number, tol: number,
): Brep {
  const N = rimSegs.length, zBase = -sgn * embed, { a1, w1 } = meridianShapeParams(h, rRef, shape);
  const fullMerid: MeridianQuadratic = { a: [1, a1, 0], z: [0, h, h], w: [1, w1, 1] };
  const twoTier = rimSegs.every(s => s.kind === 'line');
  const [lowM, highM] = twoTier ? (() => {
    const hw = [1, w1 * a1, 0], hz = [0, w1 * h, h], ww = [1, w1, 1];
    const q0 = [0.8 * hw[0] + 0.2 * hw[1], 0.2 * hz[1], 0.8 + 0.2 * ww[1]];
    const q1 = [0.8 * hw[1], 0.8 * hz[1] + 0.2 * hz[2], 0.8 * ww[1] + 0.2];
    const r0 = [0.8 * q0[0] + 0.2 * q1[0], 0.8 * q0[1] + 0.2 * q1[1], 0.8 * q0[2] + 0.2 * q1[2]];
    return [
      { a: [1, q0[0] / q0[2], r0[0] / r0[2]], z: [0, q0[1] / q0[2], r0[1] / r0[2]], w: [1, q0[2], r0[2]] },
      { a: [r0[0] / r0[2], q1[0] / q1[2], 0], z: [r0[1] / r0[2], q1[1] / q1[2], h], w: [r0[2], q1[2], 1] },
    ] as const;
  })() : [fullMerid, fullMerid];
  const aSplit = lowM.a[2], zSplit = sgn * lowM.z[2];
  const vertices: BrepBuildInput['vertices'][number][] = [], edges: BrepBuildInput['edges'][number][] = [], faces: BrepFaceInput[] = [];
  const scalePt = (p: Vec2, a: number, z: number): Point => [c2[0] + a * (p[0] - c2[0]), c2[1] + a * (p[1] - c2[1]), z];
  const K1 = [0, 0, 1, 1], rimData = rimSegs.map(s => {
    if (s.kind === 'nurbs') return { degU: s.degree, knotsU: [...s.knots], pts2: s.pts2.map(p => [p[0], p[1]] as Vec2), wU: [...s.weights] };
    if (s.kind === 'line') return { degU: 1, knotsU: K1, pts2: [[s.a[0], s.a[1]], [s.b[0], s.b[1]]] as Vec2[], wU: [1, 1] };
    const p0 = segStart(s), p2 = segEnd(s), half = s.sweep * 0.5, cosH = Math.cos(half), midA = s.t0 + half;
    return { degU: 2, knotsU: K2, pts2: [[p0[0], p0[1]], [s.c[0] + (s.r / cosH) * Math.cos(midA), s.c[1] + (s.r / cosH) * Math.sin(midA)], [p2[0], p2[1]]] as Vec2[], wU: [1, cosH, 1] };
  });
  for (let k = 0; k < N; k++) {
    const p = rimData[k].pts2[0];
    vertices.push({ id: `${id}_vb${k}`, point: [p[0], p[1], zBase] }, { id: `${id}_vr${k}`, point: [p[0], p[1], 0] });
    if (twoTier) vertices.push({ id: `${id}_vm${k}`, point: scalePt(p, aSplit, zSplit) });
  }
  const vApex = `${id}_vapex`;
  vertices.push({ id: vApex, point: [c2[0], c2[1], sgn * h] });
  const ringC = (eid: string, k: number, a: number, z: number) => makeCurve(eid, rimData[k].degU, rimData[k].knotsU, rimData[k].pts2.map(p => scalePt(p, a, z)), rimData[k].wU);
  const meridC = (eid: string, p: Vec2, m: MeridianQuadratic) => makeCurve(eid, 2, K2, [0, 1, 2].map(j => scalePt(p, m.a[j], sgn * m.z[j])), [...m.w]);
  for (let k = 0; k < N; k++) {
    const kn = (k + 1) % N, p = rimData[k].pts2[0];
    edges.push(
      { id: `${id}_eb${k}`, curve: ringC(`${id}_eb${k}`, k, 1, zBase), vertices: [`${id}_vb${k}`, `${id}_vb${kn}`] },
      { id: `${id}_er${k}`, curve: ringC(`${id}_er${k}`, k, 1, 0), vertices: [`${id}_vr${k}`, `${id}_vr${kn}`] },
      { id: `${id}_ev${k}`, curve: makeCurve(`${id}_ev${k}`, 1, K1, [[p[0], p[1], zBase], [p[0], p[1], 0]], [1, 1]), vertices: [`${id}_vb${k}`, `${id}_vr${k}`] },
    );
    if (twoTier) {
      edges.push(
        { id: `${id}_emr${k}`, curve: ringC(`${id}_emr${k}`, k, aSplit, zSplit), vertices: [`${id}_vm${k}`, `${id}_vm${kn}`] },
        { id: `${id}_eml${k}`, curve: meridC(`${id}_eml${k}`, p, lowM), vertices: [`${id}_vr${k}`, `${id}_vm${k}`] },
        { id: `${id}_emh${k}`, curve: meridC(`${id}_emh${k}`, p, highM), vertices: [`${id}_vm${k}`, vApex] },
      );
    } else edges.push({ id: `${id}_em${k}`, curve: meridC(`${id}_em${k}`, p, fullMerid), vertices: [`${id}_vr${k}`, vApex] });
  }
  const [minX, maxX, minY, maxY] = bbox2D(rimData.flatMap(rd => rd.pts2));
  const p00: Point = [minX - 1, minY - 1, zBase], p01: Point = [minX - 1, maxY + 1, zBase], p10: Point = [maxX + 1, minY - 1, zBase], p11: Point = [maxX + 1, maxY + 1, zBase];
  faces.push({
    id: `${id}.base`, name: `${id}.base`,
    surface: sgn > 0 ? bilinearSurface(`${id}_sbase`, p01, p00, p11, p10) : bilinearSurface(`${id}_sbase`, p00, p01, p10, p11),
    sense: 'forward', analytic: analyticPlane([c2[0], c2[1], zBase], [0, 0, -sgn]),
    loops: [brepOuterLoop(Array.from({ length: N }, (_, i) => sgn > 0 ? brepUse(`${id}_eb${N - 1 - i}`, 'reversed') : brepUse(`${id}_eb${i}`, 'forward')))],
  });
  const domeS = (sid: string, k: number, m: MeridianQuadratic) => makeSurface(sid, rimData[k].degU, 2, rimData[k].knotsU, K2, rimData[k].pts2.map(p => [0, 1, 2].map(j => scalePt(p, m.a[j], sgn * m.z[j]))), rimData[k].wU.map(wu => m.w.map(wv => wu * wv)));
  const orient = (uses: readonly { readonly edge: string; readonly sense: 'forward' | 'reversed' }[]) => sgn > 0 ? [...uses] : [...uses].reverse().map(u => brepUse(u.edge, u.sense === 'forward' ? 'reversed' : 'forward'));
  const sense: 'forward' | 'reversed' = sgn > 0 ? 'forward' : 'reversed';
  for (let k = 0; k < N; k++) {
    const kn = (k + 1) % N, seg = rimSegs[k], rd = rimData[k];
    const analytic = seg.kind === 'line'
      ? (() => { const dx = seg.b[0] - seg.a[0], dy = seg.b[1] - seg.a[1], l = Math.hypot(dx, dy); return l > 1e-12 ? analyticPlane([seg.a[0], seg.a[1], 0], [dy / l, -dx / l, 0]) : undefined; })()
      : seg.kind === 'arc' ? analyticCylinder([seg.c[0], seg.c[1], 0], [0, 0, 1], seg.r, seg.sweep >= 0 ? 1 : -1) : undefined;
    faces.push({
      id: `${id}.skirt_${k}`, name: `${id}.skirt_${k}`,
      surface: makeSurface(`${id}_sskirt${k}`, rd.degU, 1, rd.knotsU, K1, rd.pts2.map(p => [[p[0], p[1], zBase] as Point, [p[0], p[1], 0] as Point]), rd.wU.map(wu => [wu, wu])),
      sense, ...(analytic ? { analytic } : {}),
      loops: [brepOuterLoop(orient([brepUse(`${id}_eb${k}`, 'forward'), brepUse(`${id}_ev${kn}`, 'forward'), brepUse(`${id}_er${k}`, 'reversed'), brepUse(`${id}_ev${k}`, 'reversed')]))],
    });
    if (twoTier) {
      faces.push(
        { id: `${id}.dome_low_${k}`, name: `${id}.dome_low_${k}`, surface: domeS(`${id}_sdl${k}`, k, lowM), sense, loops: [brepOuterLoop(orient([brepUse(`${id}_er${k}`, 'forward'), brepUse(`${id}_eml${kn}`, 'forward'), brepUse(`${id}_emr${k}`, 'reversed'), brepUse(`${id}_eml${k}`, 'reversed')]))] },
        { id: `${id}.dome_cap_${k}`, name: `${id}.dome_cap_${k}`, surface: domeS(`${id}_sdc${k}`, k, highM), sense, loops: [brepOuterLoop(orient([brepUse(`${id}_emr${k}`, 'forward'), brepUse(`${id}_emh${kn}`, 'forward'), brepUse(`${id}_emh${k}`, 'reversed')]))] },
      );
    } else faces.push({ id: `${id}.dome_${k}`, name: `${id}.dome_${k}`, surface: domeS(`${id}_sd${k}`, k, fullMerid), sense, loops: [brepOuterLoop(orient([brepUse(`${id}_er${k}`, 'forward'), brepUse(`${id}_em${kn}`, 'forward'), brepUse(`${id}_em${k}`, 'reversed')]))] });
  }
  return finalizeDomeBrep(buildBrep({ source: { family: 'face-dome', id }, vertices, edges, bodies: [brepSolidBody(`${id}_body`, [{ id: `${id}_shell`, closed: true, faces }])], tolerance: tol }));
}

/**
 * Directly replace planar cap face(s) (`continuous=true, inset=0`) with G1 side-wall-tangent NURBS dome patches
 * sharing exact boundary edges, eliminating forced `minBezel` G0 shelves and 90° tapered-wall blisters (#6177).
 */
export function replacePlanarCapWithG1Dome(opts: {
  readonly brep: Brep; readonly faceIds: readonly string[];
  readonly origin: Point; readonly e1: Point; readonly e2: Point; readonly n: Point;
  readonly id: string; readonly height: number; readonly shape: FaceDomeShape; readonly direction: FaceDomeDirection;
}): { readonly brep: Brep; readonly faceArea: number; readonly effectiveHeight: number } | null {
  const { brep, faceIds, origin, e1, e2, n, id, height, shape, direction } = opts;
  if (!Number.isFinite(height) || height <= 0) domeErr('PARAMETER', 'height must be > 0');
  const faceIdSet = new Set(faceIds);
  if (!brep.shells.some(sh => sh.closed && faceIds.every(fid => sh.faces.includes(fid)))) return null;

  const { orderedCoedges: ordered, maps: { loops: loopsById, coedges: coedgesById, edges: edgesById } } = extractChainedBoundaryCoedges(brep, faceIds);
  const M = ordered.length;
  if (M < 2 || coedgeEndVertex(ordered[M - 1], edgesById.get(ordered[M - 1].edge)!) !== coedgeStartVertex(ordered[0], edgesById.get(ordered[0].edge)!)) return null;

  const sgn = direction === 'convex' ? 1 : -1;
  const project2 = (p: Point): Vec2 => { const d = sub(p, origin); return [dot(d, e1), dot(d, e2)]; };
  const lift3 = (u: number, v: number, z: number): Point => [0, 1, 2].map(i => origin[i] + u * e1[i] + v * e2[i] + z * n[i]) as Point;

  const sampledRim = sampleCoedges2D(ordered, edgesById, project2);
  const [minU, maxU, minV, maxV] = bbox2D(sampledRim);
  const { area2, centroid } = signedPolygonAreaAndCentroid2D(sampledRim);
  if (!(area2 > 0.5)) return null;
  const faceArea = area2 * 0.5;
  const capStar = resolveStarCenter2D(sampledRim, centroid);
  if (!capStar) domeErr('GEOMETRY', 'not star-shaped');
  if (!(minEdgeDistance2D(capStar, sampledRim) > 0.25)) domeErr('GEOMETRY', 'face too small');

  const faceById = new Map(brep.faces.map(f => [f.id, f]));
  const sideOfEdge = new Map<string, Brep['faces'][number]>();
  for (const ce of brep.coedges) {
    const fid = loopsById.get(ce.loop)?.face;
    if (fid && !faceIdSet.has(fid)) sideOfEdge.set(ce.edge, faceById.get(fid)!);
  }
  if (ordered.some(ce => !sideOfEdge.has(ce.edge))) return null;
  const sideFaceIds = new Set(ordered.map(ce => sideOfEdge.get(ce.edge)!.id));

  const pad = Math.max(1e-2, 1e-3 * Math.max(maxU - minU, maxV - minV));
  let minHostZ = Infinity;
  for (const fc of brep.faces) {
    if (faceIdSet.has(fc.id)) continue;
    const pts: Point[] = [];
    for (const lid of fc.loops) for (const cid of loopsById.get(lid)?.coedges ?? []) {
      const ed = edgesById.get(coedgesById.get(cid)?.edge ?? '');
      if (ed) pts.push(...ed.curve.controlPoints);
    }
    if (fc.surface.kind === 'surface' && fc.analytic?.kind !== 'plane' && (fc.surface.degreeU > 1 || fc.surface.degreeV > 1)) {
      for (const row of fc.surface.controlPoints) pts.push(...row);
    }
    if (!pts.length) continue;
    const { min: [fMinU, fMinV, fMinZ], max: [fMaxU, fMaxV, fMaxZ] } = aabb3OfPoints(pts.map(pt => { const d = sub(pt, origin); return [dot(d, e1), dot(d, e2), dot(d, n)] as Point; }));
    if (fMinZ < minHostZ) minHostZ = fMinZ;
    if (fMaxU >= minU - pad && fMinU <= maxU + pad && fMaxV >= minV - pad && fMinV <= maxV + pad
      && (sgn > 0 ? fMaxZ > 1e-3 : (!sideFaceIds.has(fc.id) && fMaxZ > -height - 1e-2 && fMinZ < -1e-3))) return null;
  }
  if (sgn < 0 && !(minHostZ < -height - 1e-2)) return null;

  const clampIn = (x: number, a: number, b: number, eps = 1e-6) => clamp(x, a + eps * (b - a), b - eps * (b - a));
  const tryNudge = <T>(fn: () => T, fb: () => T): T => { try { return fn(); } catch { return fb(); } };
  const edgeSample = (k: number, f01: number): { p2: Vec2; nWall: Point; slope: Vec2; cosT: number } => {
    const ce = ordered[k], ed = edgesById.get(ce.edge)!, [t0, t1] = curveDomain(ed.curve), fwd = isForward(ce);
    const tc = clampIn(fwd ? t0 + f01 * (t1 - t0) : t1 - f01 * (t1 - t0), t0, t1);
    const d1 = tryNudge(() => evaluateCurveD1(ed.curve, tc), () => evaluateCurveD1(ed.curve, clampIn(tc + 1.3e-5 * (t1 - t0), t0, t1)));
    const tDir = unit(fwd ? d1.derivative : scale(d1.derivative, -1)), nOut2 = unit(cross(tDir, n)), sf = sideOfEdge.get(ce.edge)!;
    let nWall: Point = nOut2;
    const surf = sf.surface;
    if (surf.kind === 'surface') {
      const hit = closestSurfacePointUV(surf, d1.point);
      if (hit.dist <= 1e-2) {
        const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(surf), uIn = clampIn(hit.u, u0, u1), vIn = clampIn(hit.v, v0, v1);
        const sd1 = tryNudge(() => evaluateSurfaceD1(surf, uIn, vIn), () => evaluateSurfaceD1(surf, clampIn(uIn + 1.3e-5 * (u1 - u0), u0, u1), clampIn(vIn + 1.3e-5 * (v1 - v0), v0, v1)));
        const cr = cross(sd1.du, sd1.dv), cl = len(cr);
        if (cl > 1e-12) nWall = scale(cr, (sf.sense === 'reversed' ? -1 : 1) / cl);
      }
    }
    const sinT = dot(nWall, nOut2) > 0.05 ? clamp(dot(nWall, n), -0.422618, 0.988686) : 0;
    const cosT = Math.sqrt(1 - sinT * sinT), tanT = sgn < 0 ? 0 : -sinT / cosT;
    return { p2: project2(d1.point), nWall, slope: [tanT * dot(nOut2, e1), tanT * dot(nOut2, e2)], cosT };
  };

  const startS = ordered.map((_, k) => edgeSample(k, 0)), endS = ordered.map((_, k) => edgeSample(k, 1));
  const vertexSlope: Vec2[] = [];
  let maxWallSin = 0, sumCos = 0;
  for (let k = 0; k < M; k++) {
    const prev = endS[(k - 1 + M) % M], next = startS[k];
    if (sgn < 0 && (dot(prev.nWall, n) < -1e-3 || dot(next.nWall, n) < -1e-3)) return null;
    maxWallSin = Math.max(maxWallSin, Math.abs(dot(prev.nWall, n)), Math.abs(dot(next.nWall, n)));
    const cr = cross(prev.nWall, next.nWall), crl = len(cr);
    let sl = lerp2(prev.slope, next.slope, 0.5), cT = 0.5 * (prev.cosT + next.cosT);
    if (sgn > 0 && crl >= 1e-3) {
      const s = dot(cr, n) < 0 ? -1 / crl : 1 / crl, cz = dot(cr, n) * s;
      if (cz >= 0.15) { sl = [dot(cr, e1) * s / cz, dot(cr, e2) * s / cz]; cT = cz; }
    }
    vertexSlope.push(sl); sumCos += cT;
  }

  const isVertical = sgn < 0 || maxWallSin <= 1e-3;
  const edgeRims = ordered.map((ce, k) => {
    const ed = edgesById.get(ce.edge)!, { degree: deg, knots, pts2: rawP2, weights } = curveToNurbs2D(ed.curve, isForward(ce), project2);
    const pts2 = rawP2 as readonly Vec2[], sStart = vertexSlope[k], sEnd = vertexSlope[(k + 1) % M];
    const slopes2: Vec2[] = isVertical
      ? pts2.map(() => [0, 0] as Vec2)
      : pts2.map((_, i) => i === 0 ? sStart : i === pts2.length - 1 ? sEnd : edgeSample(k, i / (pts2.length - 1)).slope);
    const spanMeta = deg === 2 && pts2.length >= 3 && (pts2.length - 1) % 2 === 0
      ? (() => {
        const S = (pts2.length - 1) / 2, sk = [0, ...Array.from({ length: S - 1 }, (_, s) => knots[2 * s + 3]), 1];
        return Array.from({ length: S }, (_, s) => ({ k, u0: sk[s], u1: sk[s + 1] }));
      })()
      : [{ k, u0: 0, u1: 1 }];
    return { degree: deg, knots, pts2, slopes2, weights, edgeUses: [brepUse(ce.edge, ce.sense)], spanMeta, startVertex: coedgeStartVertex(ce, ed) };
  });

  const rRef = sampledRim.reduce((acc, p) => acc + dist2(p, capStar), 0) / sampledRim.length;
  const origRing = isVertical ? [] : ordered.flatMap((_, k) => {
    const r = edgeRims[k], s0 = [r.pts2[0] as Vec2, r.slopes2[0]] as const;
    if (r.degree < 2) return [s0];
    const sm = edgeSample(k, 0.5);
    return [s0, [sm.p2, sm.slope] as const];
  });
  const evalMid = (hT: number): Vec2 | null => {
    if (isVertical) return capStar;
    const ring: Vec2[] = origRing.map(([p, s]) => [p[0] + hT * s[0], p[1] + hT * s[1]]);
    for (let i = 0; i < ring.length; i++) {
      const j = (i + 1) % ring.length, o0 = origRing[i][0], o1 = origRing[j][0], dxO = o1[0] - o0[0], dyO = o1[1] - o0[1];
      if (dxO * (ring[j][0] - ring[i][0]) + dyO * (ring[j][1] - ring[i][1]) <= 1e-6 * (dxO * dxO + dyO * dyO)) return null;
    }
    const { area2: mA, centroid: mC } = signedPolygonAreaAndCentroid2D(ring);
    return mA > Math.max(1e-3, 1e-3 * area2) ? resolveStarCenter2D(ring, mC, 1e-3) : null;
  };

  let effH = height, apex2 = evalMid(effH);
  if (!apex2) {
    let lo = 0, hi = height;
    for (let it = 0; it < 18; it++) { const mid = 0.5 * (lo + hi); if (evalMid(mid)) lo = mid; else hi = mid; }
    if (!(lo > 1e-2) || !(apex2 = evalMid(effH = lo * 0.85))) return null;
  }
  const patches = mergeSmoothNurbsRimRuns(edgeRims);
  if (patches.length < 2) return null;
  const zApex = sgn * effH, pApex = lift3(apex2[0], apex2[1], zApex);
  const vertSph = isVertical && shape === 'spherical' && effH <= rRef * 0.995;
  const { a1: a1Vert, w1: wVert } = meridianShapeParams(effH, rRef, vertSph ? 'spherical' : 'elliptical');
  const wMerid = vertSph ? wVert : shape === 'spherical' ? clamp(Math.cos(0.5 * Math.acos(clamp(sumCos / M, 0, 1))), Math.SQRT1_2, 0.96) : Math.SQRT1_2;
  const midPt3 = (p2: Vec2, s2: Vec2): Point => isVertical
    ? lift3(apex2[0] + a1Vert * (p2[0] - apex2[0]), apex2[1] + a1Vert * (p2[1] - apex2[1]), zApex)
    : lift3(p2[0] + effH * s2[0], p2[1] + effH * s2[1], zApex);

  const pfx = `${id}_g1_${brep.vertices.length}`, vApexId = `${pfx}_va`, P = patches.length;
  const newEdges = patches.map((patch, p) => ({
    id: `${pfx}_em${p}`,
    curve: makeCurve(`${pfx}_em${p}`, 2, K2, [lift3(patch.pts2[0][0], patch.pts2[0][1], 0), midPt3(patch.pts2[0], patch.slopes2[0]), pApex], [1, wMerid, 1]),
    vertices: [patch.startVertex, vApexId] as [string, string],
  }));
  const buildDomeSurface = (patch: (typeof patches)[number], p: number) => {
    const sid = `${pfx}_sd${p}`, pts2 = patch.pts2, S = (pts2.length - 1) / 2;
    const isQuad = patch.degree === 2 && Number.isInteger(S) && S >= 1 && patch.spanMeta?.length === S;
    let pC: ReturnType<typeof makeCurve> | null = null, spanU: number[] | null = null, refineRat = false;
    if (isQuad && patch.weights.every(w => Math.abs(w - 1) <= 1e-9)) {
      const dt = [1];
      let c1Ok = true;
      for (let s = 1; s < S; s++) {
        const pL = pts2[2 * s - 1], pM = pts2[2 * s], pR = pts2[2 * s + 1];
        const lx = pM[0] - pL[0], ly = pM[1] - pL[1], rx = pR[0] - pM[0], ry = pR[1] - pM[1], lL = Math.hypot(lx, ly), lR = Math.hypot(rx, ry);
        if (!(lL > 1e-9 && lR > 1e-9 && (lx * rx + ly * ry) / (lL * lR) >= 1 - 1e-5)) { c1Ok = false; break; }
        dt.push(dt[s - 1] * (lR / lL));
      }
      if (c1Ok) {
        const tot = dt.reduce((a, b) => a + b, 0), U = [0];
        for (let s = 0, acc = 0; s < S; s++) U.push((acc += dt[s]) / tot);
        U[S] = 1;
        spanU = U;
        const P3: Point[] = [lift3(pts2[0][0], pts2[0][1], 0)];
        for (let s = 0; s < S; s++) {
          const a = pts2[2 * s], b = pts2[2 * s + 1], c = pts2[2 * s + 2];
          P3.push(lift3((a[0] + 2 * b[0]) / 3, (a[1] + 2 * b[1]) / 3, 0), lift3((c[0] + 2 * b[0]) / 3, (c[1] + 2 * b[1]) / 3, 0));
        }
        P3.push(lift3(pts2[2 * S][0], pts2[2 * S][1], 0));
        pC = makeCurve(`${sid}_p`, 3, [0, 0, 0, 0, ...U.slice(1, -1).flatMap(u => [u, u]), 1, 1, 1, 1], P3, P3.map(() => 1));
        if (!isVertical) {
          const subs = 5 * S + 2 <= 64 ? 4 : 3 * S + 2 <= 64 ? 2 : 1;
          for (let s = 0; s < S; s++) for (let j = 1; j < subs; j++) pC = insertCurveKnotCoefficientsTrusted(pC, U[s] + (j / subs) * (U[s + 1] - U[s]), 1).candidate;
        }
      }
    }
    if (!pC) {
      pC = makeCurve(`${sid}_pr`, patch.degree, [...patch.knots], pts2.map(q2 => lift3(q2[0], q2[1], 0)), [...patch.weights]);
      refineRat = !isVertical && isQuad && S >= 2 && 3 * S + 1 <= 64;
      if (refineRat) for (let s = 0; s < S; s++) pC = insertCurveKnotCoefficientsTrusted(pC, (s + 0.5) / S, 1).candidate;
    }
    const midQ = isVertical || !patch.spanMeta?.length
      ? (spanU ? pC.controlPoints.map(pt => midPt3(project2(pt), [0, 0])) : pts2.map((q2, i) => midPt3(q2, patch.slopes2[i])))
      : interpolateRationalCurve(pC, u => {
        let s = 0, f01 = 0;
        if (spanU) {
          while (s + 1 < S && u > spanU[s + 1]) s++;
          f01 = clamp((u - spanU[s]) / Math.max(1e-12, spanU[s + 1] - spanU[s]), 0, 1);
        } else {
          const mS = patch.spanMeta!.length;
          s = Math.min(mS - 1, Math.max(0, Math.floor(u * mS)));
          f01 = clamp(u * mS - s, 0, 1);
        }
        const meta = patch.spanMeta![s], sm = edgeSample(meta.k, meta.u0 + f01 * (meta.u1 - meta.u0));
        return midPt3(sm.p2, sm.slope);
      }, midPt3(pts2[0], patch.slopes2[0]), midPt3(pts2[pts2.length - 1], patch.slopes2[pts2.length - 1]));
    if (refineRat) {
      for (let s = 1; s < S; s++) {
        const i = 3 * s, wM = pC.weights[i] || 1;
        const adj = alignG1DerivativePair(pC.controlPoints[i - 1], pC.controlPoints[i], pC.controlPoints[i + 1], midQ[i - 1], midQ[i], midQ[i + 1], pC.weights[i - 1] / wM, pC.weights[i + 1] / wM);
        if (adj) { midQ[i - 1] = adj[0]; midQ[i + 1] = adj[1]; }
      }
    }
    return makeSurface(sid, pC.degree, 2, [...pC.knots], K2, pC.controlPoints.map((pt, i) => [pt, midQ[i], pApex]), pC.weights.map(wu => [wu, wu * wMerid, wu]));
  };
  const domeSurfaces = patches.map((patch, p) => buildDomeSurface(patch, p));
  // Enforce exact G1 seam continuity Q'_next(0) = lambda * Q'_prev(1) across smooth dome-to-dome meridians (#6210).
  if (!isVertical && P >= 2) {
    for (let p = 0; p < P; p++) {
      const sA = domeSurfaces[(p - 1 + P) % P], sB = domeSurfaces[p];
      if (sA.degreeU < 2 || sB.degreeU < 2 || sA.controlPoints.length < 4 || sB.controlPoints.length < 4) continue;
      const nA = sA.controlPoints.length;
      const kA = (sA.degreeU * (sA.weights[nA - 2][0] / (sA.weights[nA - 1][0] || 1))) / Math.max(1e-12, sA.knotsU[nA] - sA.knotsU[nA - 1]);
      const kB = (sB.degreeU * (sB.weights[1][0] / (sB.weights[0][0] || 1))) / Math.max(1e-12, sB.knotsU[sB.degreeU + 1] - sB.knotsU[0]);
      const adj = alignG1DerivativePair(sA.controlPoints[nA - 2][0], sA.controlPoints[nA - 1][0], sB.controlPoints[1][0], sA.controlPoints[nA - 2][1], sA.controlPoints[nA - 1][1], sB.controlPoints[1][1], kA, kB);
      if (!adj) continue;
      const cA = sA.controlPoints.map(r => r.slice()), cB = sB.controlPoints.map(r => r.slice());
      cA[nA - 2][1] = adj[0]; cB[1][1] = adj[1];
      domeSurfaces[(p - 1 + P) % P] = makeSurface(sA.id, sA.degreeU, sA.degreeV, [...sA.knotsU], [...sA.knotsV], cA, sA.weights.map(w => [...w]));
      domeSurfaces[p] = makeSurface(sB.id, sB.degreeU, sB.degreeV, [...sB.knotsU], [...sB.knotsV], cB, sB.weights.map(w => [...w]));
    }
  }
  const newFaces: BrepFaceInput[] = patches.map((patch, p) => ({
    id: `${pfx}.dome_${p}`, name: `${id}.dome_${p}`,
    surface: domeSurfaces[p],
    sense: 'forward',
    loops: [brepOuterLoop([...patch.edgeUses, brepUse(`${pfx}_em${(p + 1) % P}`, 'forward'), brepUse(`${pfx}_em${p}`, 'reversed')])],
  }));
  const usedE = new Set(newFaces.flatMap(nf => nf.loops[0].uses.map(u => u.edge)));
  const shMap = new Map(brep.shells.map(s => [s.id, s]));
  const bodies = brep.bodies.map(b => ({
    ...b,
    shells: b.shells.map(sid => {
      const sh = shMap.get(sid)!;
      let ins = false;
      const fs = sh.faces.flatMap(fid => {
        if (faceIdSet.has(fid)) return ins ? [] : ((ins = true), newFaces);
        const fc = faceById.get(fid)!;
        return [{ ...fc, loops: fc.loops.map(lid => { const lp = loopsById.get(lid)!; return { kind: lp.kind, uses: lp.coedges.map(cid => { const ce = coedgesById.get(cid)!; usedE.add(ce.edge); return brepUse(ce.edge, ce.sense); }) }; }) }];
      });
      return { id: sh.id, closed: sh.closed, faces: fs };
    }),
  }));
  const keptEdges = [...brep.edges.filter(e => usedE.has(e.id)), ...newEdges];
  const usedV = new Set(keptEdges.flatMap(e => e.vertices));
  const outBrep = buildBrep({ source: { family: 'face-dome', id }, vertices: [...brep.vertices.filter(v => usedV.has(v.id)), { id: vApexId, point: pApex }], edges: keptEdges, bodies });
  normalizeBrepEdgeNames(outBrep);
  return checkBrepStrict(outBrep).valid ? { brep: outBrep, faceArea, effectiveHeight: effH } : null;
}
