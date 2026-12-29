// Solid -> Modify -> Dome (#2815):
// Builds an exact closed watertight 2-manifold convex (raised) or concave (dished)
// spherical or elliptical dome solid fitted to any planar circular, rectangular, or
// polygonal face loop, ready for clean non-tangent Boolean union or difference.
import { KernelError } from '../core/barocss-error.js';
import { curveDomain, evaluateCurve, makeCurve, makeSurface } from '../core/math.js';
import { splitCurveAtParameterGeometry } from '../nurbs/curves/curve-parameter-split.js';
import { dot, sub, dist, dist2, clamp, dot2, lerp2, lineSeg2 } from '../core/vec3.js';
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
import { createPolyhedralSolidBuilder, normalizeBrepEdgeNames } from '../brep/freeform-surface-utils.js';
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

/** Extract a clean ordered 2D CCW boundary polygon from one or more coplanar planar B-rep faces,
 *  cancelling internal/shared seam edges (e.g. 360° Revolve radial seam/pole caps) and skipping degenerate pole edges. */
export function extractPlanarFacesLoop2D(
  brep: Brep,
  faceIds: readonly string[],
  origin: Point,
  e1: Point,
  e2: Point,
): [number, number][] {
  if (faceIds.length === 0) throw new FaceDomeError('REFERENCE', 'no face specified');
  const { loops: loopsById, coedges: coedgesById, edges: edgesById } = brepEdgeMaps(brep);

  const outerCoedges: { readonly id: string; readonly edge: string; readonly sense: 'forward' | 'reversed' }[] = [];
  for (const faceId of faceIds) {
    const face = brep.faces.find(f => f.id === faceId);
    if (!face) throw new FaceDomeError('REFERENCE', `face ${faceId} not found`);
    const faceLoops = face.loops
      .map(lid => loopsById.get(lid))
      .filter((l): l is NonNullable<typeof l> => Boolean(l));
    const innerLoops = faceLoops.filter(l => l.kind === 'inner' && l.coedges.length > 0);
    if (innerLoops.length > 0) {
      throw new FaceDomeError(
        'CAPABILITY',
        `picked face has ${innerLoops.length} inner hole loop(s); dome on faces with holes is not supported`,
      );
    }
    const outerLoop = faceLoops.find(l => l.kind === 'outer');
    if (!outerLoop || !outerLoop.coedges.length) {
      throw new FaceDomeError('GEOMETRY', 'picked face has no outer boundary loop');
    }
    for (const cid of outerLoop.coedges) {
      const ce = coedgesById.get(cid);
      if (ce) outerCoedges.push(ce);
    }
  }

  // Cancel internal seam edges (edges used twice with opposite sense within a single face or shared between coplanar halves)
  const edgeCounts = new Map<string, { fwd: number; rev: number }>();
  for (const ce of outerCoedges) {
    const rec = edgeCounts.get(ce.edge) ?? { fwd: 0, rev: 0 };
    if (isForward(ce)) rec.fwd++;
    else rec.rev++;
    edgeCounts.set(ce.edge, rec);
  }

  const boundaryCoedges = outerCoedges.filter(ce => {
    const rec = edgeCounts.get(ce.edge)!;
    if (rec.fwd > 0 && rec.rev > 0 && rec.fwd === rec.rev) return false;
    const edge = edgesById.get(ce.edge);
    if (!edge) return false;
    // Skip degenerate zero-length pole edges
    const cps = edge.curve.controlPoints;
    if (cps.length >= 2) {
      const p0 = cps[0];
      if (cps.every(cp => dist(cp, p0) <= 1e-9)) return false;
    }
    return true;
  });

  if (boundaryCoedges.length === 0) {
    throw new FaceDomeError('GEOMETRY', 'picked face boundary is degenerate');
  }

  // Chain exterior boundary coedges head-to-tail into one closed loop
  const orientedEndpoints = (ce: { readonly edge: string; readonly sense: 'forward' | 'reversed' }) => {
    const edge = edgesById.get(ce.edge)!;
    const [t0, t1] = curveDomain(edge.curve);
    const pStart = evaluateCurve(edge.curve, isForward(ce) ? t0 : t1);
    const pEnd = evaluateCurve(edge.curve, isForward(ce) ? t1 : t0);
    const vStart = coedgeStartVertex(ce, edge);
    const vEnd = coedgeEndVertex(ce, edge);
    return { pStart, pEnd, vStart, vEnd };
  };

  let orderedCoedges = boundaryCoedges;
  if (faceIds.length > 1 || boundaryCoedges.length !== outerCoedges.length) {
    const eps = boundaryCoedges.map(ce => ({ ce, ...orientedEndpoints(ce) }));
    const used = new Uint8Array(eps.length);
    const chained: typeof boundaryCoedges = [eps[0].ce];
    used[0] = 1;
    let curV = eps[0].vEnd;
    let curP = eps[0].pEnd;
    for (let step = 1; step < eps.length; step++) {
      let nextIdx = -1;
      for (let j = 0; j < eps.length; j++) {
        if (used[j]) continue;
        if (eps[j].vStart === curV) {
          nextIdx = j;
          break;
        }
      }
      if (nextIdx < 0) {
        let bestDist = 1e-4;
        for (let j = 0; j < eps.length; j++) {
          if (used[j]) continue;
          const d = dist(eps[j].pStart, curP);
          if (d < bestDist) {
            bestDist = d;
            nextIdx = j;
          }
        }
      }
      if (nextIdx < 0) break;
      used[nextIdx] = 1;
      chained.push(eps[nextIdx].ce);
      curV = eps[nextIdx].vEnd;
      curP = eps[nextIdx].pEnd;
    }
    if (chained.length !== eps.length) {
      throw new FaceDomeError('CAPABILITY', 'picked coplanar faces have disconnected outer boundary loops');
    }
    orderedCoedges = chained;
  }

  const project2 = (p: Point): [number, number] => {
    const d = sub(p, origin);
    return [dot(d, e1), dot(d, e2)];
  };

  const pts: [number, number][] = [];
  for (const ce of orderedCoedges) {
    const edge = edgesById.get(ce.edge);
    if (!edge) continue;
    const [t0, t1] = curveDomain(edge.curve);
    const isLine = isLineCurve(edge.curve);
    const segs = isLine ? 4 : 12;
    for (let k = 0; k < segs; k++) {
      const f = k / segs;
      const t = isForward(ce) ? t0 + f * (t1 - t0) : t1 - f * (t1 - t0);
      const p2 = project2(evaluateCurve(edge.curve, t));
      const prev = pts[pts.length - 1];
      if (!prev || dist2(p2, prev) > 1e-4) {
        pts.push(p2);
      }
    }
  }

  // Drop closing duplicate if coincident with first point
  if (pts.length > 2 && Math.hypot(pts[pts.length - 1][0] - pts[0][0], pts[pts.length - 1][1] - pts[0][1]) < 1e-4) {
    pts.pop();
  }
  if (pts.length < 3) {
    throw new FaceDomeError('GEOMETRY', 'picked face boundary is degenerate');
  }

  // Ensure CCW orientation in (e1, e2)
  let area2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  if (area2 < 0) pts.reverse();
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
 * whenever its outer loop contains freeform/spline curves (preserving native degree, knots, and G1/C2 joints, #6129).
 * Returns `null` if the face has holes, degenerate/empty outer loop, or no curved NURBS edges.
 */
export function extractPlanarFaceNurbsRim2D(
  brep: Brep,
  faceId: string,
  origin: Point,
  e1: Point,
  e2: Point,
): FaceDomeNurbsSeg2[] | null {
  const { loops: loopsById, coedges: coedgesById, edges: edgesById } = brepEdgeMaps(brep);
  const face = brep.faces.find(f => f.id === faceId);
  if (!face) return null;
  const faceLoops = face.loops.map(lid => loopsById.get(lid)).filter((l): l is NonNullable<typeof l> => Boolean(l));
  if (faceLoops.some(l => l.kind === 'inner' && l.coedges.length > 0)) return null;
  const outerLoop = faceLoops.find(l => l.kind === 'outer');
  if (!outerLoop || !outerLoop.coedges.length) return null;

  const project2 = (p: Point): [number, number] => {
    const d = sub(p, origin);
    return [dot(d, e1), dot(d, e2)];
  };
  const revSeg = (s: FaceDomeNurbsSeg2): FaceDomeNurbsSeg2 => {
    const k0 = s.knots[0], k1 = s.knots[s.knots.length - 1];
    return {
      kind: 'nurbs',
      degree: s.degree,
      knots: [...s.knots].reverse().map(k => k0 + k1 - k),
      pts2: [...s.pts2].reverse(),
      weights: [...s.weights].reverse(),
    };
  };
  const toSeg = (c: Brep['edges'][number]['curve'], forward: boolean): FaceDomeNurbsSeg2 => {
    const [t0, t1] = curveDomain(c);
    const span = t1 - t0 || 1;
    const knots = c.knots.map(k => (k - t0) / span);
    const pts2 = c.controlPoints.map(project2);
    const weights = c.weights ? [...c.weights] : pts2.map(() => 1);
    const seg: FaceDomeNurbsSeg2 = { kind: 'nurbs', degree: c.degree, knots, pts2, weights };
    return forward ? seg : revSeg(seg);
  };

  let hasFreeform = false;
  const segs: FaceDomeNurbsSeg2[] = [];
  const sampled: Vec2[] = [];
  for (const cid of outerLoop.coedges) {
    const ce = coedgesById.get(cid);
    const ed = ce ? edgesById.get(ce.edge) : undefined;
    if (!ce || !ed) return null;
    const c = ed.curve;
    const [t0, t1] = curveDomain(c);
    const fwd = isForward(ce);
    const isLine = isLineCurve(c);
    if (!isLine && !circleOf(c)) hasFreeform = true;
    // Split closed single-edge loops (or very wide curves) in half so buildSmoothNurbsDomeSolid always has N >= 2 non-periodic edges.
    if (outerLoop.coedges.length === 1 || dist(evaluateCurve(c, t0), evaluateCurve(c, t1)) <= 1e-6) {
      const { lower: cA, upper: cB } = splitCurveAtParameterGeometry(c, {
        parameter: 0.5 * (t0 + t1),
        lowerCurveId: `${ed.id}_a`,
        upperCurveId: `${ed.id}_b`,
      });
      segs.push(...(fwd ? [toSeg(cA, true), toSeg(cB, true)] : [toSeg(cB, false), toSeg(cA, false)]));
    } else {
      segs.push(toSeg(c, fwd));
    }
    const nS = isLine ? 2 : 8;
    for (let k = 0; k < nS; k++) {
      const f = k / nS;
      sampled.push(project2(evaluateCurve(c, fwd ? t0 + f * (t1 - t0) : t1 - f * (t1 - t0))));
    }
  }
  if (!hasFreeform || segs.length < 2) return null;
  const { area2 } = signedPolygonAreaAndCentroid2D(sampled);
  if (Math.abs(area2) <= 1e-6) return null;
  const ccwSegs = area2 < 0 ? segs.reverse().map(revSeg) : segs;
  return mergeSmoothNurbsRimRuns(ccwSegs);
}

/**
 * Merge consecutive same-degree G1-continuous 2D NURBS rim segments into at most 2 half-loop
 * multi-span NURBS curves (respecting the 64-pole kernel cap) so closed smooth spline domes
 * emit 2 clean Class-A dome faces instead of N narrow radial wedges (#6129).
 */
function mergeSmoothNurbsRimRuns(segs: readonly FaceDomeNurbsSeg2[]): FaceDomeNurbsSeg2[] {
  const n = segs.length;
  if (n <= 2) return [...segs];
  const tangentAt = (s: FaceDomeNurbsSeg2, atEnd: boolean): Vec2 | null => {
    const pts = s.pts2;
    const i0 = atEnd ? pts.length - 2 : 0;
    const i1 = atEnd ? pts.length - 1 : 1;
    const dx = pts[i1][0] - pts[i0][0], dy = pts[i1][1] - pts[i0][1];
    const l = Math.hypot(dx, dy);
    return l > 1e-9 ? [dx / l, dy / l] : null;
  };
  const canJoin = (a: FaceDomeNurbsSeg2, b: FaceDomeNurbsSeg2): boolean => {
    if (a.degree !== b.degree || a.degree < 2) return false;
    const pA = a.pts2[a.pts2.length - 1], pB = b.pts2[0];
    if (dist2(pA, pB) > 1e-5) return false;
    const tA = tangentAt(a, true), tB = tangentAt(b, false);
    return !!tA && !!tB && dot2(tA, tB) >= 1 - 1e-3;
  };
  const joinRun = (run: readonly FaceDomeNurbsSeg2[]): FaceDomeNurbsSeg2 => {
    if (run.length === 1) return run[0];
    const deg = run[0].degree;
    const m = run.length;
    const pts2: Vec2[] = [[run[0].pts2[0][0], run[0].pts2[0][1]]];
    const weights: number[] = [run[0].weights[0]];
    const knots: number[] = new Array<number>(deg + 1).fill(0);
    for (let i = 0; i < m; i++) {
      const s = run[i];
      // Normalize boundary weight ratio so adjacent spans keep exact rational shape across the shared C0/G1 knot
      const wScale = weights[weights.length - 1] / (s.weights[0] || 1);
      for (let j = 1; j < s.pts2.length; j++) {
        pts2.push([s.pts2[j][0], s.pts2[j][1]]);
        weights.push(s.weights[j] * wScale);
      }
      const k0 = s.knots[0], k1 = s.knots[s.knots.length - 1], kSpan = k1 - k0 || 1;
      for (let j = deg + 1; j < s.knots.length - deg - 1; j++) {
        knots.push((i + (s.knots[j] - k0) / kSpan) / m);
      }
      if (i < m - 1) {
        const kv = (i + 1) / m;
        for (let r = 0; r < deg; r++) knots.push(kv);
      }
    }
    for (let r = 0; r <= deg; r++) knots.push(1);
    return { kind: 'nurbs', degree: deg, knots, pts2, weights };
  };

  // If the entire loop is G1-continuous and same degree, split cleanly into 2 balanced halves (or >= 2 if > 48 poles)
  const allSmooth = segs.every((s, i) => canJoin(s, segs[(i + 1) % n]));
  if (allSmooth) {
    const totalPoles = segs.reduce((acc, s) => acc + s.pts2.length - 1, 0);
    const pieces = Math.max(2, Math.ceil(totalPoles / 40));
    const out: FaceDomeNurbsSeg2[] = [];
    for (let p = 0; p < pieces; p++) {
      const i0 = Math.round((p * n) / pieces);
      const i1 = Math.round(((p + 1) * n) / pieces);
      if (i1 > i0) out.push(joinRun(segs.slice(i0, i1)));
    }
    return out;
  }

  // Otherwise merge maximal G1-smooth runs while respecting the pole cap and keeping >= 2 segments
  const runs: FaceDomeNurbsSeg2[][] = [[segs[0]]];
  for (let i = 1; i < n; i++) {
    const cur = runs[runs.length - 1];
    const curPoles = cur.reduce((acc, s) => acc + s.pts2.length - 1, 1);
    if (canJoin(cur[cur.length - 1], segs[i]) && curPoles + segs[i].pts2.length - 1 <= 48) {
      cur.push(segs[i]);
    } else {
      runs.push([segs[i]]);
    }
  }
  if (runs.length === 1 && runs[0].length >= 2) {
    const mid = Math.floor(runs[0].length / 2);
    return [joinRun(runs[0].slice(0, mid)), joinRun(runs[0].slice(mid))];
  }
  return runs.map(joinRun);
}

type Vec2 = [number, number];

function signedPolygonAreaAndCentroid2D(pts: readonly Vec2[]): { area2: number; centroid: Vec2 } {
  let area2 = 0;
  let cx = 0;
  let cy = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % n];
    const cr = x0 * y1 - x1 * y0;
    area2 += cr;
    cx += (x0 + x1) * cr;
    cy += (y0 + y1) * cr;
  }
  const centroid: Vec2 = Math.abs(area2) > 1e-12
    ? [cx / (3 * area2), cy / (3 * area2)]
    : [0, 0];
  return { area2, centroid };
}

function distPointToSegment2D(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-18) return dist2(p, a);
  const t = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq, 0, 1);
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function minEdgeDistance2D(p: Vec2, poly: readonly Vec2[]): number {
  let rMin = Infinity;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const d = distPointToSegment2D(p, poly[i], poly[(i + 1) % n]);
    if (d < rMin) rMin = d;
  }
  return rMin;
}

function isStrictlyStarCenter2D(poly: readonly Vec2[], center: Vec2, minClearance = 1e-4): boolean {
  const n = poly.length;
  if (n < 3) return false;
  let winding = 0;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const edgeLen = dist2(b, a);
    if (edgeLen <= 1e-9) return false;
    const ax = a[0] - center[0];
    const ay = a[1] - center[1];
    const bx = b[0] - center[0];
    const by = b[1] - center[1];
    const cr = ax * by - ay * bx;
    if (cr / edgeLen <= minClearance) return false;
    winding += Math.atan2(cr, ax * bx + ay * by);
  }
  return Math.abs(winding - 2 * Math.PI) < 1e-2;
}

/**
 * Compute the exact 2D star-shaped kernel polygon via Sutherland-Hodgman half-plane clipping
 * against all CCW boundary edges, returning its centroid if the kernel has positive area.
 */
function computeStarKernelCenter2D(poly: readonly Vec2[]): Vec2 | null {
  let minX = Infinity; let maxX = -Infinity;
  let minY = Infinity; let maxY = -Infinity;
  for (const [x, y] of poly) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!(maxX > minX && maxY > minY)) return null;

  let kernel: Vec2[] = [
    [minX, minY],
    [maxX, minY],
    [maxX, maxY],
    [minX, maxY],
  ];

  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    const eLen = Math.hypot(ex, ey);
    if (eLen <= 1e-9) continue;

    const signedDist = (q: Vec2): number => (ex * (q[1] - a[1]) - ey * (q[0] - a[0])) / eLen;
    const next: Vec2[] = [];
    const m = kernel.length;
    for (let j = 0; j < m; j++) {
      const s = kernel[j];
      const p = kernel[(j + 1) % m];
      const fs = signedDist(s);
      const fp = signedDist(p);
      const sIn = fs >= -1e-12;
      const pIn = fp >= -1e-12;
      if (sIn && pIn) {
        next.push(p);
      } else if (sIn && !pIn) {
        const t = fs / (fs - fp);
        next.push([s[0] + t * (p[0] - s[0]), s[1] + t * (p[1] - s[1])]);
      } else if (!sIn && pIn) {
        const t = fs / (fs - fp);
        next.push([s[0] + t * (p[0] - s[0]), s[1] + t * (p[1] - s[1])]);
        next.push(p);
      }
    }
    kernel = next;
    if (kernel.length < 3) return null;
  }

  const { area2, centroid } = signedPolygonAreaAndCentroid2D(kernel);
  if (!(area2 * 0.5 > 1e-6)) return null;
  return centroid;
}

function isPointStrictlyInsidePolygon2D(p: Vec2, poly: readonly Vec2[]): boolean {
  let inside = false;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (distPointToSegment2D(p, poly[j], poly[i]) <= 1e-6) return false;
    const intersects = ((yi > p[1]) !== (yj > p[1]))
      && (p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi);
    if (intersects) inside = !inside;
  }
  return inside;
}

interface CollapsedCornerPolygon2D {
  readonly corners: Vec2[];
  readonly subdivCounts: number[];
}

/**
 * Collapse consecutive collinear vertices into exact corners while preserving each edge's
 * subdivision count so uniform inward edge-offset never inverts collinear mid-edge points.
 */
function collapseCollinearCorners2D(pts: readonly Vec2[]): CollapsedCornerPolygon2D {
  const n = pts.length;
  const isCorner: boolean[] = new Array<boolean>(n).fill(true);
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const v1x = curr[0] - prev[0];
    const v1y = curr[1] - prev[1];
    const v2x = next[0] - curr[0];
    const v2y = next[1] - curr[1];
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 > 1e-9 && l2 > 1e-9) {
      const cr = (v1x * v2y - v1y * v2x) / (l1 * l2);
      const dt = (v1x * v2x + v1y * v2y) / (l1 * l2);
      if (Math.abs(cr) < 1e-6 && dt > 0) {
        isCorner[i] = false;
      }
    }
  }
  const cornerIdxs: number[] = [];
  for (let i = 0; i < n; i++) {
    if (isCorner[i]) cornerIdxs.push(i);
  }
  if (cornerIdxs.length < 3) {
    return {
      corners: pts.map(p => [p[0], p[1]]),
      subdivCounts: new Array<number>(n).fill(1),
    };
  }
  const corners = cornerIdxs.map(idx => [pts[idx][0], pts[idx][1]] as Vec2);
  const subdivCounts = cornerIdxs.map((idx, k) => {
    const nextIdx = cornerIdxs[(k + 1) % cornerIdxs.length];
    return nextIdx > idx ? nextIdx - idx : n - idx + nextIdx;
  });
  return { corners, subdivCounts };
}

/**
 * True uniform 2D inward edge-offset along inward edge normals (exact miter intersection),
 * returning null if any edge collapses/inverts or any offset vertex escapes the source polygon.
 */
function offsetPolygonInward2D(corners: readonly Vec2[], distance: number): Vec2[] | null {
  const n = corners.length;
  if (n < 3) return null;
  const tangents: Vec2[] = [];
  const normals: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % n];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l = Math.hypot(dx, dy);
    if (l <= 1e-9) return null;
    const tx = dx / l;
    const ty = dy / l;
    tangents.push([tx, ty]);
    // CCW inward unit normal (left of directed edge)
    normals.push([-ty, tx]);
  }

  const offset: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const nPrev = normals[(i - 1 + n) % n];
    const nNext = normals[i];
    const denom = 1 + dot2(nPrev, nNext);
    if (!(denom > 1e-4)) return null;
    const scale = distance / denom;
    const q: Vec2 = [
      corners[i][0] + (nPrev[0] + nNext[0]) * scale,
      corners[i][1] + (nPrev[1] + nNext[1]) * scale,
    ];
    if (!Number.isFinite(q[0]) || !Number.isFinite(q[1])) return null;
    offset.push(q);
  }

  // Reject any collapsed/inverted offset edge or escaped vertex
  for (let i = 0; i < n; i++) {
    const a = offset[i];
    const b = offset[(i + 1) % n];
    const proj = (b[0] - a[0]) * tangents[i][0] + (b[1] - a[1]) * tangents[i][1];
    if (!(proj > 1e-4)) return null;
    if (!isPointStrictlyInsidePolygon2D(a, corners)) return null;
  }

  const { area2 } = signedPolygonAreaAndCentroid2D(offset);
  if (!(area2 * 0.5 > 0.05)) return null;
  return offset;
}

/** Build a closed watertight 2-manifold dome solid in local face coordinates (z=0 on face, +z along face normal). */
export function buildFaceDomeSolid(opts: FaceDomeOptions): { brep: Brep; faceArea: number } {
  const id = opts.id ?? 'dome';
  const { boundary2D, height: h, shape, direction } = opts;
  const continuous = opts.continuous !== false;
  const inset = opts.inset ?? 0;

  if (shape !== 'elliptical' && shape !== 'spherical') {
    throw new FaceDomeError('PARAMETER', 'dome shape must be "elliptical" or "spherical"');
  }
  if (direction !== 'convex' && direction !== 'concave') {
    throw new FaceDomeError('PARAMETER', 'dome direction must be "convex" or "concave"');
  }
  if (!(Number.isFinite(h) && h >= 0.3 && h <= 500)) {
    throw new FaceDomeError('PARAMETER', 'dome height must be between 0.3 and 500 mm');
  }
  if (!(Number.isFinite(inset) && inset >= 0)) {
    throw new FaceDomeError('PARAMETER', 'dome rim inset must be non-negative');
  }
  const embed = opts.embed ?? clamp(h * 0.15, 0.2, 0.45);
  if (!(Number.isFinite(embed) && embed > 0)) {
    throw new FaceDomeError('PARAMETER', `dome embed depth must be finite and positive (got ${opts.embed})`);
  }
  if (boundary2D.length < 3) {
    throw new FaceDomeError('GEOMETRY', 'dome boundary must have at least 3 points');
  }

  // Sanitize finite points, drop duplicate consecutive/closing vertices, and normalize CW -> CCW
  const cleanBoundary: Vec2[] = [];
  for (const pt of boundary2D) {
    if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
      throw new FaceDomeError('PARAMETER', 'dome boundary contains non-finite coordinates');
    }
    const prev = cleanBoundary[cleanBoundary.length - 1];
    if (!prev || dist2(pt, prev) > 1e-6) {
      cleanBoundary.push([pt[0], pt[1]]);
    }
  }
  if (
    cleanBoundary.length > 2 &&
    Math.hypot(cleanBoundary[cleanBoundary.length - 1][0] - cleanBoundary[0][0], cleanBoundary[cleanBoundary.length - 1][1] - cleanBoundary[0][1]) <= 1e-6
  ) {
    cleanBoundary.pop();
  }
  if (cleanBoundary.length < 3) {
    throw new FaceDomeError('GEOMETRY', 'dome boundary is degenerate after removing duplicate points');
  }

  let { area2, centroid } = signedPolygonAreaAndCentroid2D(cleanBoundary);
  if (area2 < 0) {
    cleanBoundary.reverse();
    ({ area2, centroid } = signedPolygonAreaAndCentroid2D(cleanBoundary));
  }
  const faceArea = area2 * 0.5;
  if (!(faceArea > 0.25)) {
    throw new FaceDomeError('GEOMETRY', 'picked face area is too small for a dome');
  }

  // Collapse collinear mid-edge points into true corners so edge-offset & star-kernel checks are exact
  const { corners, subdivCounts } = collapseCollinearCorners2D(cleanBoundary);

  // Verify centroid lies strictly inside the star-shaped kernel; if not (e.g. L-shaped face),
  // compute the exact 2D star-kernel center, or refuse non-star-shaped polygons (e.g. U-shaped face).
  let c2: Vec2 = centroid;
  if (!isStrictlyStarCenter2D(corners, c2)) {
    const kernelCenter = computeStarKernelCenter2D(corners);
    if (!kernelCenter || !isStrictlyStarCenter2D(corners, kernelCenter)) {
      throw new FaceDomeError(
        'GEOMETRY',
        'picked face boundary is not star-shaped and cannot form a valid non-self-intersecting dome',
      );
    }
    c2 = kernelCenter;
  }

  // Compute exact minimum perpendicular distance from dome center to all boundary edges (not just vertices)
  const rMin = minEdgeDistance2D(c2, corners);
  if (!(rMin > 0.25)) {
    throw new FaceDomeError('GEOMETRY', 'picked face is too narrow for a dome');
  }

  // Clean minimum seating bezel avoids coplanar side-wall overlap and sub-0.1 mm sliver rings in strict B-rep checks
  const minBezel = clamp(rMin * 0.025, 0.25, 0.4);
  const effInset = Math.max(inset, minBezel);
  if (effInset >= rMin * 0.85) {
    throw new FaceDomeError('PARAMETER', `rim inset (${inset} mm) exceeds available face width (max ${(rMin * 0.8).toFixed(2)} mm)`);
  }

  // True uniform 2D inward edge-offset along inward edge normals (zero aspect-ratio distortion)
  const offsetCorners = offsetPolygonInward2D(corners, effInset);
  if (!offsetCorners) {
    throw new FaceDomeError(
      inset > 0 ? 'PARAMETER' : 'GEOMETRY',
      inset > 0
        ? `rim inset (${inset} mm) collapses or self-intersects the face boundary`
        : 'picked face boundary cannot be uniformly offset inward for a dome',
    );
  }

  // Ensure dome center remains strictly inside the offset rim's star-kernel
  if (!isStrictlyStarCenter2D(offsetCorners, c2)) {
    const offsetKernelCenter = computeStarKernelCenter2D(offsetCorners);
    if (!offsetKernelCenter || !isStrictlyStarCenter2D(offsetCorners, offsetKernelCenter)) {
      throw new FaceDomeError(
        inset > 0 ? 'PARAMETER' : 'GEOMETRY',
        'offset dome rim is not star-shaped and would self-intersect',
      );
    }
    c2 = offsetKernelCenter;
  }

  // Re-subdivide offset edges using the original edge subdivision counts
  const rimPts: Vec2[] = [];
  for (let i = 0; i < offsetCorners.length; i++) {
    const a = offsetCorners[i];
    const b = offsetCorners[(i + 1) % offsetCorners.length];
    const segs = subdivCounts[i];
    for (let s = 0; s < segs; s++) {
      const f = s / segs;
      rimPts.push(lerp2(a, b, f));
    }
  }
  const K = rimPts.length;

  let rRimSum = 0;
  for (let i = 0; i < K; i++) {
    rRimSum += Math.hypot(rimPts[i][0] - c2[0], rimPts[i][1] - c2[1]);
  }
  const rRef = rRimSum / K;
  const sgn = direction === 'convex' ? 1 : -1;

  // Smooth circular rim: emit an exact rational NURBS surface of revolution (analytic sphere for
  // spherical caps, exact rational quadratic NURBS ellipsoid for elliptical caps) with zero facets.
  const isCircularRim = continuous && K >= 12 && rimPts.every(
    p => Math.abs(dist2(p, c2) - rRef) <= Math.max(1e-2, 5e-3 * rRef),
  );
  if (isCircularRim) {
    const useExactSphere = shape === 'spherical' && h <= rRef * 0.995;
    const meridianSeg: ProfileSegmentInput = useExactSphere
      ? (() => {
          const Rs = (rRef * rRef + h * h) / (2 * h);
          return {
            kind: 'arc',
            start: [rRef, 0] as const,
            center: [0, h - Rs] as const,
            direction: 'ccw' as const,
          };
        })()
      : {
          kind: 'nurbs',
          start: [rRef, 0] as const,
          degree: 2,
          knots: [0, 0, 0, 1, 1, 1],
          controlPoints: [[rRef, 0], [rRef, h], [0, h]],
          weights: [1, Math.SQRT1_2, 1],
        };
    const profile: ProfileSegmentInput[] = [
      { kind: 'line', start: [0, -embed] },
      { kind: 'line', start: [rRef, -embed] },
      meridianSeg,
      { kind: 'line', start: [0, h] },
    ];
    const revolved = revolveProfile({
      id,
      profile,
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 360,
    });
    // Map revolved coordinates (X_rev=radial, Y_rev=axial, Z_rev) into local face frame (u, v, w):
    // Both matrices have det = +1, preserving outward surface orientation for convex (+Z) and concave (-Z).
    const placed = transformBrep(revolved, {
      matrix: sgn > 0
        ? [1, 0, 0, 0, 0, -1, 0, 1, 0]
        : [1, 0, 0, 0, 0, 1, 0, -1, 0],
      offset: [c2[0], c2[1], 0],
    });
    const brep: Brep = { ...placed, source: { family: 'face-dome', id } };
    const check = checkBrepStrict(brep);
    if (!check.valid) {
      throw new FaceDomeError(
        'GEOMETRY',
        `circular NURBS dome produced invalid B-rep (${check.issues.slice(0, 3).join('; ')})`,
      );
    }
    return { brep, faceArea };
  }

  // Smooth non-circular dome (continuous=true): emit an exact rational NURBS tensor-product dome
  // from exact analytic Line+Arc rim segments, native rational NURBS spline rims (#6129), or
  // collapsed polygon edges with G1/C∞ smooth patches instead of a faceted polyhedral strip fan (#6031).
  if (continuous) {
    let smoothRim: FaceDomeRimSeg2[] | null = null;
    let smoothCenter: Vec2 = c2;
    if (opts.boundarySegments2D && opts.boundarySegments2D.length >= 2) {
      const offsetSegs = offsetMixedLoopInward1to1(opts.boundarySegments2D, effInset, 0.05);
      if (offsetSegs && offsetSegs.length >= 2) {
        const sampled = sampleMixedLoop2D(offsetSegs, 6);
        let centerOk = isStrictlyStarCenter2D(sampled, smoothCenter);
        if (!centerOk) {
          const kc = computeStarKernelCenter2D(sampled);
          if (kc && isStrictlyStarCenter2D(sampled, kc)) {
            smoothCenter = kc;
            centerOk = true;
          }
        }
        if (centerOk) smoothRim = splitWideArcsForNurbs(offsetSegs);
      }
    } else if (opts.boundaryCurves2D && opts.boundaryCurves2D.length >= 2) {
      // Exact homothetic inward scaling about verified star-kernel center c2 preserves every spline's
      // native degree, knot vector, weights, and G1/C2 seam continuity while guaranteeing strict interior clearance.
      for (const seg of opts.boundaryCurves2D) {
        if (seg.kind === 'nurbs') {
          if (
            !Number.isInteger(seg.degree) || seg.degree < 1 || seg.pts2.length < seg.degree + 1
            || seg.weights.length !== seg.pts2.length
            || seg.knots.length !== seg.pts2.length + seg.degree + 1
            || seg.pts2.some(p => !Number.isFinite(p[0]) || !Number.isFinite(p[1]))
            || seg.weights.some(w => !Number.isFinite(w) || !(w > 0))
            || seg.knots.some(k => !Number.isFinite(k))
          ) {
            throw new FaceDomeError('PARAMETER', 'dome boundaryCurves2D contains invalid or non-finite NURBS data');
          }
        }
      }
      const sScale = (rMin - effInset) / rMin;
      if (sScale > 0.1 && sScale < 1) {
        const scalePt2 = (p: readonly [number, number]): Vec2 => [
          c2[0] + sScale * (p[0] - c2[0]),
          c2[1] + sScale * (p[1] - c2[1]),
        ];
        smoothRim = opts.boundaryCurves2D.map((seg): FaceDomeRimSeg2 => {
          if (seg.kind === 'line') return lineSeg2(scalePt2(seg.a), scalePt2(seg.b));
          if (seg.kind === 'arc') return { kind: 'arc', c: scalePt2(seg.c), r: seg.r * sScale, t0: seg.t0, sweep: seg.sweep };
          return { kind: 'nurbs', degree: seg.degree, knots: [...seg.knots], pts2: seg.pts2.map(scalePt2), weights: [...seg.weights] };
        });
        smoothCenter = c2;
      }
    }
    if (!smoothRim) {
      smoothRim = offsetCorners.map((a, i) => lineSeg2(a, offsetCorners[(i + 1) % offsetCorners.length]));
      smoothCenter = c2;
    }
    const tolSmooth = linearToleranceMM(Math.max(rRef * 2, h, 20));
    const brep = buildSmoothNurbsDomeSolid(id, smoothRim, smoothCenter, h, shape, sgn, embed, rRef, tolSmooth);
    return { brep, faceArea };
  }

  // Dome height law z(t) for radial fraction t in [0, 1] (t=1 at rim -> z=0, t=0 at apex -> z=h)
  const zOfT = (t: number): number => {
    if (t >= 1) return 0;
    if (t <= 0) return h;
    if (shape === 'elliptical') {
      return h * Math.sqrt(Math.max(0, 1 - t * t));
    }
    // Spherical circular-arc cap through (rRef, 0) and (0, h)
    const hEff = Math.min(h, rRef * 0.995);
    const Rs = (rRef * rRef + hEff * hEff) / (2 * hEff);
    const zArc = Math.sqrt(Math.max(0, Rs * Rs - (t * rRef) * (t * rRef))) - (Rs - hEff);
    return zArc * (h / hEff);
  };

  const tol = linearToleranceMM(Math.max(rRef * 2, h, 20));
  const M = continuous ? 6 : 2;

  const { vertices, edges, faces, addVertex, addPolyFace } = createPolyhedralSolidBuilder(id, tol, 0.2);

  // Build skirt ring at z = -sgn * embed, plus M elevation rings from rim (r=0, z=0) up to r=M-1, plus central apex
  const skirtRing = rimPts.map(p => addVertex([p[0], p[1], -sgn * embed]));
  const domeRings: number[][] = [];
  for (let r = 0; r < M; r++) {
    // Cosine spacing concentrates elevation rings near the steep rim for silky elliptical smoothness
    const phi = (Math.PI * 0.5 * r) / M;
    const t = Math.cos(phi);
    const z = sgn * zOfT(t);
    domeRings.push(
      rimPts.map(p => addVertex([
        c2[0] + (p[0] - c2[0]) * t,
        c2[1] + (p[1] - c2[1]) * t,
        z,
      ])),
    );
  }
  const apex = addVertex([c2[0], c2[1], sgn * h]);

  // Helper to emit a triangle or quad oriented outward regardless of convex (sgn=+1) vs concave (sgn=-1)
  const addOriented = (name: string, idxs: readonly number[]) => {
    addPolyFace(name, sgn > 0 ? idxs : [...idxs].reverse());
  };

  // Flat base cap closing skirt ring (outward normal = -sgn * Z)
  addOriented(`${id}.base`, [...skirtRing].reverse());

  // Vertical embedding skirt connecting skirtRing -> domeRings[0]
  for (let k = 0; k < K; k++) {
    const kNext = (k + 1) % K;
    addOriented(`${id}.skirt_${k}`, [skirtRing[k], skirtRing[kNext], domeRings[0][kNext], domeRings[0][k]]);
  }

  // Elevation bands connecting domeRings[r] -> domeRings[r+1] (triangulated into exact flat triangles)
  for (let r = 0; r < M - 1; r++) {
    const r0 = domeRings[r];
    const r1 = domeRings[r + 1];
    for (let k = 0; k < K; k++) {
      const kNext = (k + 1) % K;
      addOriented(`${id}.bandA_${r}_${k}`, [r0[k], r0[kNext], r1[kNext]]);
      addOriented(`${id}.bandB_${r}_${k}`, [r0[k], r1[kNext], r1[k]]);
    }
  }

  // Crown fan connecting top ring domeRings[M-1] -> apex
  const topRing = domeRings[M - 1];
  for (let k = 0; k < K; k++) {
    const kNext = (k + 1) % K;
    addOriented(`${id}.crown_${k}`, [topRing[k], topRing[kNext], apex]);
  }

  const input: BrepBuildInput = {
    source: { family: 'face-dome', id },
    vertices,
    edges,
    bodies: [brepSolidBody(`${id}_body`, [{ id: `${id}_shell`, closed: true, faces }])],
    tolerance: tol,
  };
  const brep = buildBrep(input);
  normalizeBrepEdgeNames(brep);
  const check = checkBrepStrict(brep);
  if (!check.valid) {
    throw new FaceDomeError(
      'GEOMETRY',
      `dome produced invalid B-rep (${check.issues.slice(0, 3).join('; ')})`,
    );
  }
  return { brep, faceArea };
}

interface MeridianQuadratic {
  readonly a: readonly [number, number, number];
  readonly z: readonly [number, number, number];
  readonly w: readonly [number, number, number];
}

function splitWideArcsForNurbs(segs: readonly LineOrArcSeg2[]): LineOrArcSeg2[] {
  const out: LineOrArcSeg2[] = [];
  for (const s of segs) {
    if (s.kind === 'arc' && Math.abs(s.sweep) > Math.PI * 0.75) {
      const half = s.sweep * 0.5;
      out.push(
        { kind: 'arc', c: s.c, r: s.r, t0: s.t0, sweep: half },
        { kind: 'arc', c: s.c, r: s.r, t0: s.t0 + half, sweep: half },
      );
    } else {
      out.push(s);
    }
  }
  return out;
}

function splitMeridianQuadratic(m: MeridianQuadratic, t: number): readonly [MeridianQuadratic, MeridianQuadratic] {
  const u = 1 - t;
  const hw = (i: number): [number, number, number] => [m.w[i] * m.a[i], m.w[i] * m.z[i], m.w[i]];
  const mix = (p: readonly [number, number, number], q: readonly [number, number, number]): [number, number, number] => [
    u * p[0] + t * q[0], u * p[1] + t * q[1], u * p[2] + t * q[2],
  ];
  const h0 = hw(0), h1 = hw(1), h2 = hw(2);
  const q0 = mix(h0, h1), q1 = mix(h1, h2), r0 = mix(q0, q1);
  const unproj = (a: readonly [number, number, number], b: readonly [number, number, number], c: readonly [number, number, number]): MeridianQuadratic => ({
    a: [a[0] / a[2], b[0] / b[2], c[0] / c[2]],
    z: [a[1] / a[2], b[1] / b[2], c[1] / c[2]],
    w: [a[2], b[2], c[2]],
  });
  return [unproj(h0, q0, r0), unproj(r0, q1, h2)];
}

function rimSegStart2D(seg: FaceDomeRimSeg2): Vec2 {
  if (seg.kind === 'nurbs') return [seg.pts2[0][0], seg.pts2[0][1]];
  const p = segStart(seg);
  return [p[0], p[1]];
}

function rimSegRational2D(seg: FaceDomeRimSeg2): { degU: number; knotsU: number[]; pts2: Vec2[]; wU: number[] } {
  if (seg.kind === 'nurbs') {
    return {
      degU: seg.degree,
      knotsU: [...seg.knots],
      pts2: seg.pts2.map(p => [p[0], p[1]] as Vec2),
      wU: [...seg.weights],
    };
  }
  if (seg.kind === 'line') {
    return { degU: 1, knotsU: [0, 0, 1, 1], pts2: [[seg.a[0], seg.a[1]], [seg.b[0], seg.b[1]]], wU: [1, 1] };
  }
  const p0 = segStart(seg);
  const p2 = segEnd(seg);
  const half = seg.sweep * 0.5;
  const cosH = Math.cos(half);
  const midA = seg.t0 + half;
  const p1: Vec2 = [seg.c[0] + (seg.r / cosH) * Math.cos(midA), seg.c[1] + (seg.r / cosH) * Math.sin(midA)];
  return { degU: 2, knotsU: [0, 0, 0, 1, 1, 1], pts2: [[p0[0], p0[1]], p1, [p2[0], p2[1]]], wU: [1, cosH, 1] };
}

function buildSmoothNurbsDomeSolid(
  id: string,
  rimSegs: readonly FaceDomeRimSeg2[],
  c2: Vec2,
  h: number,
  shape: FaceDomeShape,
  sgn: 1 | -1,
  embed: number,
  rRef: number,
  tol: number,
): Brep {
  const N = rimSegs.length;
  const zBase = -sgn * embed;
  const q = Math.min(h, rRef * 0.995) / rRef;
  const fullMerid: MeridianQuadratic = shape === 'elliptical'
    ? { a: [1, 1, 0], z: [0, h, h], w: [1, Math.SQRT1_2, 1] }
    : { a: [1, 0.5 * (1 + q * q), 0], z: [0, h, h], w: [1, 1 / Math.sqrt(1 + q * q), 1] };
  // Pure straight-edge polygons split the exact analytic meridian at t=0.2 (C∞ continuous, 0° normal jump)
  // so perimeter elevation vertices remain available near the rim; curved Line+Arc loops use 1 single tier.
  const twoTier = rimSegs.every(s => s.kind === 'line');
  const [lowMerid, highMerid] = twoTier ? splitMeridianQuadratic(fullMerid, 0.2) : [fullMerid, fullMerid];
  const aSplit = lowMerid.a[2];
  const zSplit = sgn * lowMerid.z[2];

  const vertices: BrepBuildInput['vertices'][number][] = [];
  const edges: BrepBuildInput['edges'][number][] = [];
  const faces: BrepFaceInput[] = [];

  const scalePt = (p: Vec2, a: number, z: number): Point => [
    c2[0] + a * (p[0] - c2[0]),
    c2[1] + a * (p[1] - c2[1]),
    z,
  ];
  const rimStart = rimSegs.map(rimSegStart2D);
  const rimData = rimSegs.map(rimSegRational2D);

  for (let k = 0; k < N; k++) {
    vertices.push({ id: `${id}_vb${k}`, point: [rimStart[k][0], rimStart[k][1], zBase] });
    vertices.push({ id: `${id}_vr${k}`, point: [rimStart[k][0], rimStart[k][1], 0] });
    if (twoTier) vertices.push({ id: `${id}_vm${k}`, point: scalePt(rimStart[k], aSplit, zSplit) });
  }
  const vApex = `${id}_vapex`;
  vertices.push({ id: vApex, point: [c2[0], c2[1], sgn * h] });

  const makeRingCurve = (eid: string, k: number, a: number, z: number) => {
    const rd = rimData[k];
    return makeCurve(eid, rd.degU, rd.knotsU, rd.pts2.map(p => scalePt(p, a, z)), rd.wU);
  };
  const makeMeridCurve = (eid: string, p: Vec2, m: MeridianQuadratic) =>
    makeCurve(eid, 2, [0, 0, 0, 1, 1, 1], [0, 1, 2].map(j => scalePt(p, m.a[j], sgn * m.z[j])), [...m.w]);

  const eb = (k: number) => `${id}_eb${k}`;
  const er = (k: number) => `${id}_er${k}`;
  const ev = (k: number) => `${id}_ev${k}`;
  const em = (k: number) => `${id}_em${k}`;
  const emL = (k: number) => `${id}_eml${k}`;
  const emH = (k: number) => `${id}_emh${k}`;
  const emR = (k: number) => `${id}_emr${k}`;

  for (let k = 0; k < N; k++) {
    const kn = (k + 1) % N;
    edges.push(
      { id: eb(k), curve: makeRingCurve(eb(k), k, 1, zBase), vertices: [`${id}_vb${k}`, `${id}_vb${kn}`] },
      { id: er(k), curve: makeRingCurve(er(k), k, 1, 0), vertices: [`${id}_vr${k}`, `${id}_vr${kn}`] },
      { id: ev(k), curve: makeCurve(ev(k), 1, [0, 0, 1, 1], [[rimStart[k][0], rimStart[k][1], zBase], [rimStart[k][0], rimStart[k][1], 0]], [1, 1]), vertices: [`${id}_vb${k}`, `${id}_vr${k}`] },
    );
    if (twoTier) {
      edges.push(
        { id: emR(k), curve: makeRingCurve(emR(k), k, aSplit, zSplit), vertices: [`${id}_vm${k}`, `${id}_vm${kn}`] },
        { id: emL(k), curve: makeMeridCurve(emL(k), rimStart[k], lowMerid), vertices: [`${id}_vr${k}`, `${id}_vm${k}`] },
        { id: emH(k), curve: makeMeridCurve(emH(k), rimStart[k], highMerid), vertices: [`${id}_vm${k}`, vApex] },
      );
    } else {
      edges.push({ id: em(k), curve: makeMeridCurve(em(k), rimStart[k], fullMerid), vertices: [`${id}_vr${k}`, vApex] });
    }
  }

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const rd of rimData) for (const [x, y] of rd.pts2) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  const pad = 1;
  // Base plane oriented outward (-sgn * Z): dS/du x dS/dv = [0, 0, -sgn]
  const baseSurface = sgn > 0
    ? bilinearSurface(`${id}_sbase`, [minX - pad, maxY + pad, zBase], [minX - pad, minY - pad, zBase], [maxX + pad, maxY + pad, zBase], [maxX + pad, minY - pad, zBase])
    : bilinearSurface(`${id}_sbase`, [minX - pad, minY - pad, zBase], [minX - pad, maxY + pad, zBase], [maxX + pad, minY - pad, zBase], [maxX + pad, maxY + pad, zBase]);
  const baseLoop = sgn > 0
    ? Array.from({ length: N }, (_, i) => brepUse(eb(N - 1 - i), 'reversed'))
    : Array.from({ length: N }, (_, i) => brepUse(eb(i), 'forward'));
  faces.push({
    id: `${id}.base`,
    name: `${id}.base`,
    surface: baseSurface,
    sense: 'forward',
    analytic: analyticPlane([c2[0], c2[1], zBase], [0, 0, -sgn]),
    loops: [brepOuterLoop(baseLoop)],
  });

  const makeDomeSurface = (sid: string, k: number, m: MeridianQuadratic) => {
    const rd = rimData[k];
    const grid: Point[][] = rd.pts2.map(p => [0, 1, 2].map(j => scalePt(p, m.a[j], sgn * m.z[j])));
    const weights: number[][] = rd.wU.map(wu => m.w.map(wv => wu * wv));
    return makeSurface(sid, rd.degU, 2, rd.knotsU, [0, 0, 0, 1, 1, 1], grid, weights);
  };
  const orientLoop = (uses: readonly { readonly edge: string; readonly sense: 'forward' | 'reversed' }[]) =>
    sgn > 0 ? [...uses] : [...uses].reverse().map(u => brepUse(u.edge, u.sense === 'forward' ? 'reversed' : 'forward'));
  const surfSense: 'forward' | 'reversed' = sgn > 0 ? 'forward' : 'reversed';

  for (let k = 0; k < N; k++) {
    const kn = (k + 1) % N;
    const seg = rimSegs[k];
    const rd = rimData[k];
    const skirtSurf = makeSurface(
      `${id}_sskirt${k}`,
      rd.degU,
      1,
      rd.knotsU,
      [0, 0, 1, 1],
      rd.pts2.map(p => [[p[0], p[1], zBase] as Point, [p[0], p[1], 0] as Point]),
      rd.wU.map(wu => [wu, wu]),
    );
    const skirtAnalytic = seg.kind === 'line'
      ? (() => {
          const dx = seg.b[0] - seg.a[0], dy = seg.b[1] - seg.a[1], l = Math.hypot(dx, dy);
          return l > 1e-12 ? analyticPlane([seg.a[0], seg.a[1], 0], [dy / l, -dx / l, 0]) : undefined;
        })()
      : seg.kind === 'arc'
        ? analyticCylinder([seg.c[0], seg.c[1], 0], [0, 0, 1], seg.r, seg.sweep >= 0 ? 1 : -1)
        : undefined;
    faces.push({
      id: `${id}.skirt_${k}`,
      name: `${id}.skirt_${k}`,
      surface: skirtSurf,
      sense: surfSense,
      ...(skirtAnalytic ? { analytic: skirtAnalytic } : {}),
      loops: [brepOuterLoop(orientLoop([brepUse(eb(k), 'forward'), brepUse(ev(kn), 'forward'), brepUse(er(k), 'reversed'), brepUse(ev(k), 'reversed')]))],
    });
    if (twoTier) {
      faces.push(
        {
          id: `${id}.dome_low_${k}`,
          name: `${id}.dome_low_${k}`,
          surface: makeDomeSurface(`${id}_sdl${k}`, k, lowMerid),
          sense: surfSense,
          loops: [brepOuterLoop(orientLoop([brepUse(er(k), 'forward'), brepUse(emL(kn), 'forward'), brepUse(emR(k), 'reversed'), brepUse(emL(k), 'reversed')]))],
        },
        {
          id: `${id}.dome_cap_${k}`,
          name: `${id}.dome_cap_${k}`,
          surface: makeDomeSurface(`${id}_sdc${k}`, k, highMerid),
          sense: surfSense,
          loops: [brepOuterLoop(orientLoop([brepUse(emR(k), 'forward'), brepUse(emH(kn), 'forward'), brepUse(emH(k), 'reversed')]))],
        },
      );
    } else {
      faces.push({
        id: `${id}.dome_${k}`,
        name: `${id}.dome_${k}`,
        surface: makeDomeSurface(`${id}_sd${k}`, k, fullMerid),
        sense: surfSense,
        loops: [brepOuterLoop(orientLoop([brepUse(er(k), 'forward'), brepUse(em(kn), 'forward'), brepUse(em(k), 'reversed')]))],
      });
    }
  }

  const brep = buildBrep({
    source: { family: 'face-dome', id },
    vertices,
    edges,
    bodies: [brepSolidBody(`${id}_body`, [{ id: `${id}_shell`, closed: true, faces }])],
    tolerance: tol,
  });
  normalizeBrepEdgeNames(brep);
  const check = checkBrepStrict(brep);
  if (!check.valid) {
    throw new FaceDomeError(
      'GEOMETRY',
      `smooth NURBS dome produced invalid B-rep (${check.issues.slice(0, 3).join('; ')})`,
    );
  }
  return brep;
}
