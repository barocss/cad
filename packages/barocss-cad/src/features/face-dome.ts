// Solid -> Modify -> Dome (#2815):
// Builds an exact closed watertight 2-manifold convex (raised) or concave (dished)
// spherical or elliptical dome solid fitted to any planar circular, rectangular, or
// polygonal face loop, ready for clean non-tangent Boolean union or difference.
import { KernelError } from '../core/barocss-error.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { cross, dot, len, sub, unit } from '../core/vec3.js';
import { linearToleranceMM } from '../numeric-policy.js';
import {
  buildBrep, checkBrep, lineCurve, type Brep, type BrepBuildInput, type BrepFaceInput,
} from '../brep/brep-core.js';
import { buildPlaneSurface, normalizeBrepEdgeNames } from '../brep/freeform-surface-utils.js';
import type { Curve, Point } from '../types.js';

export type FaceDomeShape = 'elliptical' | 'spherical';
export type FaceDomeDirection = 'convex' | 'concave';

export interface FaceDomeOptions {
  readonly id?: string;
  /** Ordered 2D CCW boundary polygon points [u, v] in the face plane frame (mm). */
  readonly boundary2D: readonly (readonly [number, number])[];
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
  const loopsById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgesById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgesById = new Map(brep.edges.map(e => [e.id, e]));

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
    if (ce.sense === 'forward') rec.fwd++;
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
      if (cps.every(cp => len(sub(cp, p0)) <= 1e-9)) return false;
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
    const pStart = evaluateCurve(edge.curve, ce.sense === 'forward' ? t0 : t1);
    const pEnd = evaluateCurve(edge.curve, ce.sense === 'forward' ? t1 : t0);
    const vStart = ce.sense === 'forward' ? edge.vertices[0] : edge.vertices[1];
    const vEnd = ce.sense === 'forward' ? edge.vertices[1] : edge.vertices[0];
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
          const d = len(sub(eps[j].pStart, curP));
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
    const isLine = edge.curve.degree === 1 && edge.curve.controlPoints.length === 2;
    const segs = isLine ? 4 : 12;
    for (let k = 0; k < segs; k++) {
      const f = k / segs;
      const t = ce.sense === 'forward' ? t0 + f * (t1 - t0) : t1 - f * (t1 - t0);
      const p2 = project2(evaluateCurve(edge.curve, t));
      const prev = pts[pts.length - 1];
      if (!prev || Math.hypot(p2[0] - prev[0], p2[1] - prev[1]) > 1e-4) {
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
  if (lenSq <= 1e-18) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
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
    const edgeLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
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
    const denom = 1 + nPrev[0] * nNext[0] + nPrev[1] * nNext[1];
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
  const embed = opts.embed ?? Math.min(0.45, Math.max(0.2, h * 0.15));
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
    if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > 1e-6) {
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
  const minBezel = Math.min(0.4, Math.max(0.25, rMin * 0.025));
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
      rimPts.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
    }
  }
  const K = rimPts.length;

  let rRimSum = 0;
  for (let i = 0; i < K; i++) {
    rRimSum += Math.hypot(rimPts[i][0] - c2[0], rimPts[i][1] - c2[1]);
  }
  const rRef = rRimSum / K;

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

  const sgn = direction === 'convex' ? 1 : -1;
  const tol = linearToleranceMM(Math.max(rRef * 2, h, 20));
  const M = continuous ? 6 : 2;

  const vertices: { id: string; point: Point; tolerance: number }[] = [];
  const edges: { id: string; curve: Curve; vertices: [string, string]; tolerance: number }[] = [];
  const edgeMap = new Map<string, { id: string; v0: string; v1: string }>();
  const faces: BrepFaceInput[] = [];

  const addVertex = (p: Point): number => {
    const idx = vertices.length;
    vertices.push({ id: `${id}_v${idx}`, point: p, tolerance: tol });
    return idx;
  };

  const getEdge = (a: number, b: number): { edge: string; sense: 'forward' | 'reversed' } => {
    const va = vertices[a].id;
    const vb = vertices[b].id;
    const kFwd = `${va}>${vb}`;
    const foundFwd = edgeMap.get(kFwd);
    if (foundFwd) return { edge: foundFwd.id, sense: 'forward' };
    const kRev = `${vb}>${va}`;
    const foundRev = edgeMap.get(kRev);
    if (foundRev) return { edge: foundRev.id, sense: 'reversed' };
    const eid = `${id}_e${edges.length}`;
    edges.push({
      id: eid,
      curve: lineCurve(eid, vertices[a].point, vertices[b].point),
      vertices: [va, vb],
      tolerance: tol,
    });
    edgeMap.set(kFwd, { id: eid, v0: va, v1: vb });
    return { edge: eid, sense: 'forward' };
  };

  const addPolyFace = (name: string, idxs: readonly number[]) => {
    const pts = idxs.map(i => vertices[i].point);
    const p0 = pts[0];
    let nx = 0; let ny = 0; let nz = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      nx += (a[1] - b[1]) * (a[2] + b[2]);
      ny += (a[2] - b[2]) * (a[0] + b[0]);
      nz += (a[0] - b[0]) * (a[1] + b[1]);
    }
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen < 1e-12) return;
    const n: Point = [nx / nLen, ny / nLen, nz / nLen];

    let xAxis = unit(sub(pts[1], p0));
    if (len(xAxis) < 1e-12) {
      xAxis = unit(cross(Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], n));
    }
    const yAxis = unit(cross(n, xAxis));

    let minU = Infinity; let maxU = -Infinity;
    let minV = Infinity; let maxV = -Infinity;
    for (const p of pts) {
      const d = sub(p, p0);
      const u = dot(d, xAxis);
      const v = dot(d, yAxis);
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const pad = Math.max(0.5, (maxU - minU + maxV - minV) * 0.2);
    const fid = `${id}_f${faces.length}`;
    const { surface, analytic } = buildPlaneSurface(
      `${fid}_s`,
      p0,
      xAxis,
      yAxis,
      minU - pad,
      maxU + pad,
      minV - pad,
      maxV + pad,
    );
    const uses = idxs.map((vi, k) => getEdge(vi, idxs[(k + 1) % idxs.length]));
    faces.push({
      id: fid,
      name,
      surface,
      analytic,
      sense: 'forward',
      loops: [{ kind: 'outer', uses }],
    });
  };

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
    bodies: [{
      id: `${id}_body`,
      kind: 'solid',
      shells: [{ id: `${id}_shell`, closed: true, faces }],
    }],
    tolerance: tol,
  };
  const brep = buildBrep(input);
  normalizeBrepEdgeNames(brep);
  const check = checkBrep(brep, { strict: true });
  if (!check.valid) {
    throw new FaceDomeError(
      'GEOMETRY',
      `dome produced invalid B-rep (${check.issues.slice(0, 3).join('; ')})`,
    );
  }
  return { brep, faceArea };
}
