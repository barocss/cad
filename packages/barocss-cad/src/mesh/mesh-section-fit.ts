// Fit Curves to Mesh Section (fit-mesh-section): slices a triangle mesh or B-rep solid with a
// plane, extracts oriented closed outer and hole intersection loops, and automatically fits straight
// lines, circular arcs, and full circles into closed 2D sketch profiles ready for `extrude`/`revolve`.
import { add, cross, dist, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { Point } from '../types.js';
import { canonicalFrame } from '../brep/analytic-surface.js';
import { meshBrepError } from './mesh-brep.js';
import { extractMeshTriangles } from './mesh-input-internal.js';
import type { MeshToCadInput } from './mesh-to-cad.js';

type XY = [number, number];
type CadPartLoopSegment =
  | { readonly kind: 'line'; readonly start: XY }
  | { readonly kind: 'arc'; readonly start: XY; readonly center: XY; readonly direction: 'ccw' | 'cw' };
type ProfileSegmentInput = CadPartLoopSegment;
export type MeshSectionSegment = CadPartLoopSegment;

export interface MeshSectionPlaneSpec {
  readonly origin: readonly [number, number, number];
  readonly normal: readonly [number, number, number];
  readonly xAxis?: readonly [number, number, number];
}

export type MeshSectionPlaneInput = 'xy' | 'xz' | 'yz' | MeshSectionPlaneSpec;

export interface NumericCadPartSketchPlane {
  readonly origin: readonly [number, number, number];
  readonly normal: readonly [number, number, number];
  readonly xAxis: readonly [number, number, number];
}

export interface FitMeshSectionOptions {
  /** Cutting plane specification (`'xy' | 'xz' | 'yz'`, or `{ origin, normal, xAxis? }`). Default: `'xy'`. */
  readonly plane?: MeshSectionPlaneInput;
  /** Offset distance (mm) along the normalized plane normal. Default: `0`. */
  readonly offset?: number;
  /** Vertex welding tolerance (mm) before slicing. Default: adaptive from bounding size. */
  readonly weldToleranceMM?: number;
  /** Maximum deviation (mm) to collapse collinear edges along flat faces. Default: adaptive. */
  readonly lineToleranceMM?: number;
  /** Maximum radial deviation (mm) to accept circular arc / full circle fits. Default: adaptive. */
  readonly arcToleranceMM?: number;
  /** Minimum vertices in a closed loop before classifying it as a full circle. Default: `10`. */
  readonly minCircleVertices?: number;
}

export interface MeshSectionFittedLoop {
  readonly kind: 'outer' | 'hole';
  readonly isCircle: boolean;
  readonly circle?: { readonly center: XY; readonly radius: number };
  readonly segments: readonly CadPartLoopSegment[];
  readonly profileSegments: readonly ProfileSegmentInput[];
  readonly bounds: { readonly min: XY; readonly max: XY };
  readonly area: number;
  readonly maxDeviationMM: number;
}

export interface MeshSectionRegion {
  readonly outer: readonly CadPartLoopSegment[];
  readonly holes: readonly (readonly CadPartLoopSegment[])[];
}

export interface MeshSectionFitResult {
  readonly plane: NumericCadPartSketchPlane;
  readonly frame: { readonly origin: Point; readonly xAxis: Point; readonly yAxis: Point; readonly normal: Point };
  readonly offset: number;
  readonly loops: readonly MeshSectionFittedLoop[];
  readonly regions: readonly MeshSectionRegion[];
  readonly sketch:
    | { readonly kind: 'sketch'; readonly profile: 'circle'; readonly center: XY; readonly radius: number; readonly plane: NumericCadPartSketchPlane; readonly holes?: readonly (readonly CadPartLoopSegment[])[] }
    | { readonly kind: 'sketch'; readonly profile: 'loop'; readonly segments: readonly CadPartLoopSegment[]; readonly holes?: readonly (readonly CadPartLoopSegment[])[]; readonly plane: NumericCadPartSketchPlane };
  readonly outer: readonly ProfileSegmentInput[];
  readonly holes: readonly (readonly ProfileSegmentInput[])[];
  readonly report: {
    readonly loopCount: number;
    readonly lineCount: number;
    readonly arcCount: number;
    readonly circleCount: number;
    readonly maxDeviationMM: number;
  };
}

// ---- Geometry Helpers ---------------------------------------------------------------------------

function extractTriangles(input: MeshToCadInput, arcToleranceMM?: number): { positions: Float64Array; indices: Uint32Array | null } {
  return extractMeshTriangles(input, 'fitCurvesToMeshSection', { tessellateAnalytic: true, arcToleranceMM });
}

function resolvePlaneFrame(
  planeInput: MeshSectionPlaneInput | undefined,
  offset: number,
): { origin: Point; xAxis: Point; yAxis: Point; normal: Point; cadPlane: NumericCadPartSketchPlane } {
  let origin: Point = [0, 0, 0];
  let normal: Point = [0, 0, 1];
  let xHint: Point | undefined;

  if (!planeInput || planeInput === 'xy') {
    normal = [0, 0, 1]; xHint = [1, 0, 0];
  } else if (planeInput === 'xz') {
    normal = [0, -1, 0]; xHint = [1, 0, 0];
  } else if (planeInput === 'yz') {
    normal = [1, 0, 0]; xHint = [0, 1, 0];
  } else {
    origin = [planeInput.origin[0], planeInput.origin[1], planeInput.origin[2]];
    const nRaw: Point = [planeInput.normal[0], planeInput.normal[1], planeInput.normal[2]];
    if (!(len(nRaw) > 1e-9)) throw meshBrepError('fitCurvesToMeshSection: plane normal must be non-zero');
    normal = unit(nRaw);
    if (planeInput.xAxis) {
      const xr: Point = [planeInput.xAxis[0], planeInput.xAxis[1], planeInput.xAxis[2]];
      const proj = sub(xr, scale(normal, dot(xr, normal)));
      if (len(proj) > 1e-6) xHint = unit(proj);
    }
  }

  const shiftedOrigin = add(origin, scale(normal, offset));
  const xAxis = xHint ?? canonicalFrame(normal).e1;
  const yAxis = unit(cross(normal, xAxis));
  return {
    origin: shiftedOrigin,
    xAxis,
    yAxis,
    normal,
    cadPlane: {
      origin: shiftedOrigin,
      normal,
      xAxis,
    },
  };
}

function weldSoup(
  rawPos: Float64Array,
  rawIdx: Uint32Array | null,
  weldOpt?: number,
): { P: Float64Array; tris: Uint32Array; scaleMM: number } {
  const nVerts = rawPos.length / 3;
  const srcIdx = rawIdx ?? Uint32Array.from({ length: nVerts }, (_, i) => i);
  if (srcIdx.length < 9 || srcIdx.length % 3 !== 0) {
    throw meshBrepError('fitCurvesToMeshSection: mesh must contain triangles');
  }
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < rawPos.length; i += 3) {
    const x = rawPos[i], y = rawPos[i + 1], z = rawPos[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const scaleMM = Math.max(1e-3, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ));
  const weldTol = weldOpt ?? Math.min(1e-4, Math.max(1e-7, 2e-6 * scaleMM));
  const cell = Math.max(weldTol * 2, 1e-6), tolSq = weldTol * weldTol;
  const buckets = new Map<string, number[]>(), uniq: number[] = [], remap = new Uint32Array(nVerts);

  for (let i = 0; i < nVerts; i++) {
    const x = rawPos[3 * i], y = rawPos[3 * i + 1], z = rawPos[3 * i + 2];
    const gx = Math.floor(x / cell), gy = Math.floor(y / cell), gz = Math.floor(z / cell);
    let found = -1;
    loop: for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const list = buckets.get(`${gx + dx},${gy + dy},${gz + dz}`);
      if (!list) continue;
      for (const v of list) {
        const vx = uniq[3 * v] - x, vy = uniq[3 * v + 1] - y, vz = uniq[3 * v + 2] - z;
        if (vx * vx + vy * vy + vz * vz <= tolSq) { found = v; break loop; }
      }
    }
    if (found < 0) {
      found = uniq.length / 3;
      uniq.push(x, y, z);
      const k = `${gx},${gy},${gz}`, list = buckets.get(k);
      if (list) list.push(found); else buckets.set(k, [found]);
    }
    remap[i] = found;
  }

  const clean: number[] = [];
  for (let t = 0; t < srcIdx.length; t += 3) {
    const a = remap[srcIdx[t]], b = remap[srcIdx[t + 1]], c = remap[srcIdx[t + 2]];
    if (a !== b && b !== c && c !== a) clean.push(a, b, c);
  }
  return { P: Float64Array.from(uniq), tris: Uint32Array.from(clean), scaleMM };
}

/** Deterministic edge-keyed slicing of welded mesh at plane `origin, normal`. */
function sliceWeldedMesh(
  P: Float64Array,
  tris: Uint32Array,
  origin: Point,
  normal: Point,
): Point[][] {
  const nVerts = P.length / 3;
  const dists = new Float64Array(nVerts);
  const sign = new Int8Array(nVerts);
  for (let v = 0; v < nVerts; v++) {
    const d = (P[3 * v] - origin[0]) * normal[0] + (P[3 * v + 1] - origin[1]) * normal[1] + (P[3 * v + 2] - origin[2]) * normal[2];
    dists[v] = d;
    sign[v] = d >= 0 ? 1 : -1;
  }

  const eKey = (u: number, v: number) => u < v ? `${u}:${v}` : `${v}:${u}`;
  const xPt = new Map<string, Point>();
  const intersectEdge = (u: number, v: number): string => {
    const k = eKey(u, v);
    if (!xPt.has(k)) {
      const du = dists[u], dv = dists[v], denom = du - dv;
      const t = Math.abs(denom) > 1e-18 ? Math.max(0, Math.min(1, du / denom)) : 0.5;
      const ux = P[3 * u], uy = P[3 * u + 1], uz = P[3 * u + 2];
      xPt.set(k, [
        ux + (P[3 * v] - ux) * t,
        uy + (P[3 * v + 1] - uy) * t,
        uz + (P[3 * v + 2] - uz) * t,
      ]);
    }
    return k;
  };

  interface Seg { a: string; b: string; used: boolean }
  const segs: Seg[] = [];
  const adj = new Map<string, Seg[]>();

  for (let t = 0; t < tris.length; t += 3) {
    const i0 = tris[t], i1 = tris[t + 1], i2 = tris[t + 2];
    const s0 = sign[i0], s1 = sign[i1], s2 = sign[i2];
    if (s0 === s1 && s1 === s2) continue;

    const verts = [i0, i1, i2], signs = [s0, s1, s2];
    const crossEdges: string[] = [];
    for (let k = 0; k < 3; k++) {
      const u = verts[k], v = verts[(k + 1) % 3];
      if (signs[k] !== signs[(k + 1) % 3]) crossEdges.push(intersectEdge(u, v));
    }
    if (crossEdges.length !== 2) continue;
    let [ka, kb] = crossEdges;
    if (ka === kb) continue;
    const pa = xPt.get(ka)!, pb = xPt.get(kb)!;
    // Skip zero-length segment (shared plane vertex)
    if (dist(pa, pb) <= 1e-11) continue;

    // Orient segment CCW around interior when seen along +normal:
    // outward normal x planeNormal points tangent to CCW outer boundary
    const p0: Point = [P[3 * i0], P[3 * i0 + 1], P[3 * i0 + 2]];
    const p1: Point = [P[3 * i1], P[3 * i1 + 1], P[3 * i1 + 2]];
    const p2: Point = [P[3 * i2], P[3 * i2 + 1], P[3 * i2 + 2]];
    const triN = cross(sub(p1, p0), sub(p2, p0));
    const ccwDir = cross(normal, triN);
    if (dot(sub(pb, pa), ccwDir) < 0) {
      const tmp = ka; ka = kb; kb = tmp;
    }

    const seg: Seg = { a: ka, b: kb, used: false };
    segs.push(seg);
    const listA = adj.get(ka);
    if (listA) listA.push(seg); else adj.set(ka, [seg]);
  }

  // Chain closed loops by intersection vertex key
  const loops: Point[][] = [];
  for (const start of segs) {
    if (start.used) continue;
    start.used = true;
    const ring: Point[] = [xPt.get(start.a)!];
    let curr = start.b;
    const keysSeen = new Set<string>([start.a]);
    let guard = segs.length + 2;
    while (curr !== start.a && guard-- > 0) {
      ring.push(xPt.get(curr)!);
      if (keysSeen.has(curr)) break;
      keysSeen.add(curr);
      const next = adj.get(curr)?.find(s => !s.used);
      if (!next) break;
      next.used = true;
      curr = next.b;
    }
    if (curr === start.a && ring.length >= 3) loops.push(ring);
  }
  return loops;
}

// ---- 2D Curve Fitting (Lines, Circular Arcs, Full Circles) ---------------------------------------

function solve2or3(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col, best = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > best) { best = Math.abs(M[r][col]); piv = r; }
    if (!(best > 1e-15)) return null;
    if (piv !== col) [M[col], M[piv]] = [M[piv], M[col]];
    for (let r = col + 1; r < n; r++) {
      const f = M[r][col] / M[col][col];
      for (let k = col; k <= n; k++) M[r][k] -= f * M[col][k];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
    if (!Number.isFinite(x[r])) return null;
  }
  return x;
}

function fitCircle2DLS(pts: readonly XY[]): { cx: number; cy: number; radius: number; maxErr: number } | null {
  const n = pts.length;
  if (n < 3) return null;
  let mx = 0, my = 0;
  for (const [x, y] of pts) { mx += x; my += y; }
  mx /= n; my /= n;
  let sxx = 0, sxy = 0, syy = 0, sxz = 0, syz = 0;
  for (const [px, py] of pts) {
    const x = px - mx, y = py - my, z = x * x + y * y;
    sxx += x * x; sxy += x * y; syy += y * y;
    sxz += x * z; syz += y * z;
  }
  const init = solve2or3([[2 * sxx, 2 * sxy], [2 * sxy, 2 * syy]], [sxz, syz]);
  if (!init) return null;
  let cx = mx + init[0], cy = my + init[1], r2 = 0;
  for (const [px, py] of pts) r2 += (px - cx) ** 2 + (py - cy) ** 2;
  let radius = Math.sqrt(r2 / n);
  if (!(radius > 1e-6 && Number.isFinite(radius))) return null;

  for (let iter = 0; iter < 14; iter++) {
    const H = [[1e-12, 0, 0], [0, 1e-12, 0], [0, 0, 1e-12]];
    const g = [0, 0, 0];
    for (const [px, py] of pts) {
      const dx = px - cx, dy = py - cy, d = Math.hypot(dx, dy);
      if (d < 1e-12) continue;
      const err = d - radius;
      const j0 = -dx / d, j1 = -dy / d, j2 = -1;
      H[0][0] += j0 * j0; H[0][1] += j0 * j1; H[0][2] += j0 * j2;
      H[1][1] += j1 * j1; H[1][2] += j1 * j2; H[2][2] += j2 * j2;
      g[0] -= j0 * err; g[1] -= j1 * err; g[2] -= j2 * err;
    }
    H[1][0] = H[0][1]; H[2][0] = H[0][2]; H[2][1] = H[1][2];
    const delta = solve2or3(H, g);
    if (!delta) break;
    cx += delta[0]; cy += delta[1]; radius += delta[2];
    if (!(radius > 1e-6 && Number.isFinite(radius))) return null;
    if (Math.hypot(delta[0], delta[1], delta[2]) < 1e-13) break;
  }

  let maxErr = 0;
  for (const [px, py] of pts) {
    const e = Math.abs(Math.hypot(px - cx, py - cy) - radius);
    if (e > maxErr) maxErr = e;
  }
  return { cx, cy, radius, maxErr };
}

function signedArea2D(pts: readonly XY[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return 0.5 * a;
}

function pointInPoly2D(pt: XY, ring: readonly XY[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi + 0) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function dist2D(a: XY, b: XY): number { return Math.hypot(a[0] - b[0], a[1] - b[1]); }

/** Maximum radial deviation from any point on chord [a, b] to circle (cx, cy, radius). */
function segmentToCircleMaxDeviation(a: XY, b: XY, cx: number, cy: number, radius: number): number {
  const ax = a[0] - cx, ay = a[1] - cy;
  const bx = b[0] - cx, by = b[1] - cy;
  const da = Math.hypot(ax, ay);
  const db = Math.hypot(bx, by);
  let maxErr = Math.max(Math.abs(da - radius), Math.abs(db - radius));

  const dx = bx - ax, dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq > 1e-24) {
    // Radial distance along a straight chord is convex, so its extrema occur at endpoints or
    // the closest point to the circle center (e.g. chord midpoint sagitta on regular polygons).
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lenSq));
    const dMin = Math.hypot(ax + t * dx, ay + t * dy);
    const minErr = Math.abs(dMin - radius);
    if (minErr > maxErr) maxErr = minErr;
  }
  return maxErr;
}

/** Worst-case point-to-circle deviation across every chord interval of a closed 2D ring. */
function maxCircleChordDeviation(ring: readonly XY[], cx: number, cy: number, radius: number): number {
  let maxErr = 0;
  for (let i = 0; i < ring.length; i++) {
    const e = segmentToCircleMaxDeviation(ring[i], ring[(i + 1) % ring.length], cx, cy, radius);
    if (e > maxErr) maxErr = e;
  }
  return maxErr;
}

/** Verify chords wind monotonically around (cx, cy) over one complete 360-degree turn. */
function hasSingleWrapWinding(ring: readonly XY[], cx: number, cy: number, wantCCW: boolean): boolean {
  const dir = wantCCW ? 1 : -1;
  let total = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const ax = a[0] - cx, ay = a[1] - cy;
    const bx = b[0] - cx, by = b[1] - cy;
    const dt = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
    if (dt * dir < -1e-3) return false;
    total += dt;
  }
  return Math.abs(total - dir * 2 * Math.PI) < 1e-2;
}

/** Remove duplicate near-coincident points and strictly collinear interior vertices on a closed 2D ring. */
function simplifyCollinearClosed(
  pts: readonly XY[],
  epsDist: number,
  epsCollinear: number,
): { sourceRing: XY[]; ring: XY[]; origIdx: number[] } {
  // 1) Deduplicate consecutive coincident points
  const sourceRing: XY[] = [];
  for (const p of pts) {
    if (!sourceRing.length || dist2D(sourceRing[sourceRing.length - 1], p) > epsDist) sourceRing.push(p);
  }
  while (sourceRing.length > 1 && dist2D(sourceRing[0], sourceRing[sourceRing.length - 1]) <= epsDist) sourceRing.pop();
  if (sourceRing.length < 3) {
    return { sourceRing, ring: [...sourceRing], origIdx: sourceRing.map((_, i) => i) };
  }

  // 2) Drop strictly collinear interior vertices (never drop genuine curve turns)
  const cosStraight = Math.cos(0.4 * Math.PI / 180);
  let cur = sourceRing.map((pt, idx) => ({ pt, idx }));
  let changed = true;
  while (changed && cur.length > 3) {
    changed = false;
    const next: { pt: XY; idx: number }[] = [];
    for (let i = 0; i < cur.length; i++) {
      const a = (next.length ? next[next.length - 1] : cur[cur.length - 1]).pt;
      const b = cur[i].pt;
      const c = cur[(i + 1) % cur.length].pt;
      const ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1];
      const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy), lTot = Math.hypot(c[0] - a[0], c[1] - a[1]);
      if (lu > 0 && lv > 0 && lTot > 0) {
        const dotCos = (ux * vx + uy * vy) / (lu * lv);
        const perp = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / lTot;
        if (dotCos >= cosStraight && perp <= epsCollinear) {
          changed = true;
          continue;
        }
      }
      next.push(cur[i]);
    }
    if (next.length >= 3) cur = next;
  }
  return {
    sourceRing,
    ring: cur.map(e => e.pt),
    origIdx: cur.map(e => e.idx),
  };
}

/** Adjust arc center onto perpendicular bisector of [start, end] so start & end radii match to machine precision. */
function exactEquidistantCenter(start: XY, end: XY, rawCenter: XY): XY {
  const mx = 0.5 * (start[0] + end[0]), my = 0.5 * (start[1] + end[1]);
  const dx = end[0] - start[0], dy = end[1] - start[1], chord = Math.hypot(dx, dy);
  if (!(chord > 1e-12)) return rawCenter;
  const nx = -dy / chord, ny = dx / chord; // left-hand normal (+perp)
  const proj = (rawCenter[0] - mx) * nx + (rawCenter[1] - my) * ny;
  // Ensure center is never right at zero if half-circle needs exact midpoint
  return [mx + proj * nx, my + proj * ny];
}

function fitClosedLoop2D(
  rawRing: readonly XY[],
  lineTol: number,
  arcTol: number,
  minCircleVerts: number,
  wantCCW: boolean,
): {
  isCircle: boolean;
  circle?: { center: XY; radius: number };
  segments: CadPartLoopSegment[];
  profileSegments: ProfileSegmentInput[];
  maxDeviationMM: number;
} {
  const orientedRing = wantCCW
    ? (signedArea2D(rawRing) >= 0 ? [...rawRing] : [...rawRing].reverse())
    : (signedArea2D(rawRing) <= 0 ? [...rawRing] : [...rawRing].reverse());

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of orientedRing) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  const scale = Math.max(1e-3, Math.hypot(maxX - minX, maxY - minY));
  const epsDist = Math.max(1e-7, Math.min(1e-6 * scale, arcTol > 0 ? 0.1 * arcTol : 1e-7));
  const epsCollinear = Math.max(1e-6, Math.min(lineTol, arcTol > 0 ? 0.25 * arcTol : 1e-6, 2e-4 * scale));
  const epsLineMerge = Math.max(1e-6, Math.min(lineTol, 2e-4 * scale));
  const { sourceRing, ring, origIdx } = simplifyCollinearClosed(orientedRing, epsDist, epsCollinear);

  const n = ring.length;
  const sourceLen = sourceRing.length;
  const sourceEdgeSpan = (startRingIdx: number, count: number): number => {
    let span = 0;
    for (let m = 0; m < count; m++) {
      const i0 = origIdx[(startRingIdx + m) % n];
      const i1 = origIdx[(startRingIdx + m + 1) % n];
      const d = (i1 - i0 + sourceLen) % sourceLen;
      span += d === 0 ? sourceLen : d;
    }
    return span;
  };
  const linePieceMaxDev = (startRingIdx: number, count: number): number => {
    const a = ring[startRingIdx], b = ring[(startRingIdx + count) % n];
    const abx = b[0] - a[0], aby = b[1] - a[1], abLen = Math.hypot(abx, aby);
    if (!(abLen > 0)) return 0;
    const s0 = origIdx[startRingIdx];
    const sCount = sourceEdgeSpan(startRingIdx, count);
    let maxE = 0;
    for (let j = 1; j < sCount; j++) {
      const p = sourceRing[(s0 + j) % sourceLen];
      const d = Math.abs((p[0] - a[0]) * aby - (p[1] - a[1]) * abx) / abLen;
      if (d > maxE) maxE = d;
    }
    return maxE;
  };
  const edgeLen = (i: number) => dist2D(ring[i], ring[(i + 1) % n]);
  const turningAngle = (i: number): number => {
    const a = ring[(i - 1 + n) % n], b = ring[i], c = ring[(i + 1) % n];
    const ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1];
    return Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  };

  // 1) Check full closed circle across all vertices and source chord intervals
  if (n >= minCircleVerts) {
    const cf = fitCircle2DLS(ring);
    if (cf && cf.maxErr <= arcTol) {
      let maxTurn = 0;
      const angles = ring.map(([x, y]) => {
        let a = Math.atan2(y - cf.cy, x - cf.cx);
        if (a < 0) a += 2 * Math.PI;
        return a;
      }).sort((a, b) => a - b);
      let maxGap = 0;
      for (let i = 0; i < angles.length; i++) {
        const nxt = i + 1 < angles.length ? angles[i + 1] : angles[0] + 2 * Math.PI;
        if (nxt - angles[i] > maxGap) maxGap = nxt - angles[i];
      }
      for (let i = 0; i < n; i++) {
        const t = Math.abs(turningAngle(i));
        if (t > maxTurn) maxTurn = t;
      }
      // Require smooth polygonal chords (< 38 deg per turn), full 360 coverage (gap < 60 deg),
      // monotonic winding, and worst-case whole-chord deviation within arcTol.
      if (maxTurn < 38 * Math.PI / 180 && maxGap < 60 * Math.PI / 180 && hasSingleWrapWinding(sourceRing, cf.cx, cf.cy, wantCCW)) {
        const chordMaxErr = maxCircleChordDeviation(sourceRing, cf.cx, cf.cy, cf.radius);
        if (chordMaxErr <= arcTol) {
          const center: XY = [cf.cx, cf.cy];
          const p0: XY = [cf.cx + cf.radius, cf.cy];
          const p1: XY = [cf.cx - cf.radius, cf.cy];
          const dir: 'ccw' | 'cw' = wantCCW ? 'ccw' : 'cw';
          const segments: CadPartLoopSegment[] = [
            { kind: 'arc', start: p0, center, direction: dir },
            { kind: 'arc', start: p1, center, direction: dir },
          ];
          const profileSegments: ProfileSegmentInput[] = [
            { kind: 'arc', start: p0, center, direction: dir },
          ];
          return { isCircle: true, circle: { center, radius: cf.radius }, segments, profileSegments, maxDeviationMM: chordMaxErr };
        }
      }
    }
  }

  // 2) Piecewise lines + circular arcs via smooth-chord run extraction
  const lens = ring.map((_, i) => edgeLen(i));
  const sortedLens = [...lens].sort((a, b) => a - b);
  const shortChordRef = sortedLens[Math.min(sortedLens.length - 1, Math.floor(sortedLens.length * 0.25))];
  const longLineThreshold = Math.max(4 * arcTol, 3.0 * shortChordRef);
  const sharpBreakRad = 38 * Math.PI / 180;

  // Identify edges strictly eligible to belong to an arc chain vs definite straight lines:
  // An edge i is a candidate arc chord if it isn't disproportionately long compared to adjacent arc steps.
  const isLongLineEdge = lens.map(L => L > longLineThreshold && sortedLens[0] < longLineThreshold * 0.5);
  const turnAngles = ring.map((_, i) => turningAngle(i));
  const isBreakVertex = turnAngles.map((t, i) => {
    const prevEdge = (i - 1 + n) % n;
    if (isLongLineEdge[i] || isLongLineEdge[prevEdge]) return true;
    if (Math.abs(t) >= sharpBreakRad || Math.abs(t) < 0.8 * Math.PI / 180) return true;
    const prevT = turnAngles[prevEdge];
    if (t * prevT < 0) return true; // Inflection
    return false;
  });

  // Build ordered segment list starting from a definite break vertex (else 0)
  const breakIdx = isBreakVertex.findIndex(Boolean);
  const startVert = breakIdx >= 0 ? breakIdx : 0;

  interface FittedPiece {
    readonly kind: 'line' | 'arc';
    readonly startIdx: number;
    readonly endIdx: number; // modular count of edges consumed = k
    readonly count: number;
    readonly center?: XY;
    readonly ccw?: boolean;
    readonly err: number;
  }

  const evaluateArcSpan = (
    startRingIdx: number,
    count: number,
  ): { count: number; center: XY; ccw: boolean; err: number } | null => {
    if (count < 3) return null;
    const subPts: XY[] = [];
    for (let m = 0; m <= count; m++) subPts.push(ring[(startRingIdx + m) % n]);
    const cf = fitCircle2DLS(subPts);
    if (!cf || cf.maxErr > arcTol) return null;

    // Sum step-wise central angles so sweep and orientation stay exact even across >= 180 deg spans
    let totalSweep = 0;
    let posSteps = 0, negSteps = 0;
    for (let m = 0; m < count; m++) {
      const ax = subPts[m][0] - cf.cx, ay = subPts[m][1] - cf.cy;
      const bx = subPts[m + 1][0] - cf.cx, by = subPts[m + 1][1] - cf.cy;
      const dt = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
      totalSweep += dt;
      if (dt > 1e-6) posSteps++;
      else if (dt < -1e-6) negSteps++;
    }
    if (posSteps > 0 && negSteps > 0) return null;
    if (Math.abs(totalSweep) < 12 * Math.PI / 180) return null;

    // Split > 175 deg arcs cleanly into <= 90-175 deg spans so no leftover chord stub or 360-wrap remains
    if (Math.abs(totalSweep) > 175 * Math.PI / 180 && count >= 6) {
      return evaluateArcSpan(startRingIdx, Math.floor(count / 2));
    }
    if (count === n || Math.abs(totalSweep) >= 355 * Math.PI / 180) return null;

    const pA = subPts[0], pB = subPts[count];
    if (dist2D(pA, pB) <= 1e-4) return null;
    const eqCenter = exactEquidistantCenter(pA, pB, [cf.cx, cf.cy]);
    const eqRadius = dist2D(pA, eqCenter);
    if (!(eqRadius > 1e-6 && Number.isFinite(eqRadius))) return null;

    // Validate true worst-case deviation across the entire source chord interval against the emitted arc
    const ccw = totalSweep > 0;
    const dir = ccw ? 1 : -1;
    const s0 = origIdx[startRingIdx];
    const sCount = sourceEdgeSpan(startRingIdx, count);
    let chordMaxErr = 0;
    for (let j = 0; j < sCount; j++) {
      const a = sourceRing[(s0 + j) % sourceLen];
      const b = sourceRing[(s0 + j + 1) % sourceLen];
      const ax = a[0] - eqCenter[0], ay = a[1] - eqCenter[1];
      const bx = b[0] - eqCenter[0], by = b[1] - eqCenter[1];
      const dt = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
      if (dt * dir < -1e-4) return null;
      const e = segmentToCircleMaxDeviation(a, b, eqCenter[0], eqCenter[1], eqRadius);
      if (e > chordMaxErr) chordMaxErr = e;
      if (chordMaxErr > arcTol) return null;
    }
    return { count, center: eqCenter, ccw, err: chordMaxErr };
  };

  const pieces: FittedPiece[] = [];
  let cursor = 0; // offset from startVert in [0, n)

  while (cursor < n) {
    const vStart = (startVert + cursor) % n;
    // If starting edge is a long line or hits a break at vStart+1, emit line edge(s)
    if (isLongLineEdge[vStart]) {
      pieces.push({ kind: 'line', startIdx: vStart, endIdx: (vStart + 1) % n, count: 1, err: linePieceMaxDev(vStart, 1) });
      cursor += 1;
      continue;
    }

    // Gather contiguous candidate run up to next break vertex or inflection
    let runEdges = 1;
    while (cursor + runEdges < n) {
      const vNext = (startVert + cursor + runEdges) % n;
      if (isBreakVertex[vNext]) break;
      runEdges += 1;
    }

    if (runEdges >= 3) {
      // Find longest circular arc prefix within [vStart .. vStart + k] (k >= 3 chords => k+1 points)
      let bestArc: { count: number; center: XY; ccw: boolean; err: number } | null = null;
      for (let k = runEdges; k >= 3; k--) {
        const candidate = evaluateArcSpan(vStart, k);
        if (candidate) {
          bestArc = candidate;
          break;
        }
      }

      if (bestArc) {
        pieces.push({
          kind: 'arc',
          startIdx: vStart,
          endIdx: (startVert + cursor + bestArc.count) % n,
          count: bestArc.count,
          center: bestArc.center,
          ccw: bestArc.ccw,
          err: bestArc.err,
        });
        cursor += bestArc.count;
        continue;
      }
    }

    // Fallback: emit single straight edge
    pieces.push({ kind: 'line', startIdx: vStart, endIdx: (vStart + 1) % n, count: 1, err: linePieceMaxDev(vStart, 1) });
    cursor += 1;
  }

  // Merge adjacent collinear line pieces seamlessly
  const merged: FittedPiece[] = [];
  for (const pc of pieces) {
    const prev = merged[merged.length - 1];
    if (pc.kind === 'line' && prev && prev.kind === 'line') {
      const a = ring[prev.startIdx], b = ring[prev.endIdx], c = ring[pc.endIdx];
      const uLen = dist2D(a, b), vLen = dist2D(b, c), tLen = dist2D(a, c);
      if (uLen > 0 && vLen > 0 && tLen > 0) {
        const cosA = ((b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])) / (uLen * vLen);
        const spanErr = linePieceMaxDev(prev.startIdx, prev.count + pc.count);
        if (cosA >= Math.cos(0.5 * Math.PI / 180) && spanErr <= epsLineMerge) {
          merged[merged.length - 1] = {
            kind: 'line',
            startIdx: prev.startIdx,
            endIdx: pc.endIdx,
            count: prev.count + pc.count,
            err: spanErr,
          };
          continue;
        }
      }
    }
    merged.push(pc);
  }
  // Check wrap-around merge of last + first line pieces
  if (merged.length > 2 && merged[0].kind === 'line' && merged[merged.length - 1].kind === 'line') {
    const first = merged[0], last = merged[merged.length - 1];
    const a = ring[last.startIdx], b = ring[last.endIdx], c = ring[first.endIdx];
    const uLen = dist2D(a, b), vLen = dist2D(b, c), tLen = dist2D(a, c);
    if (uLen > 0 && vLen > 0 && tLen > 0) {
      const cosA = ((b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])) / (uLen * vLen);
      const spanErr = linePieceMaxDev(last.startIdx, last.count + first.count);
      if (cosA >= Math.cos(0.5 * Math.PI / 180) && spanErr <= epsLineMerge) {
        merged[0] = {
          kind: 'line',
          startIdx: last.startIdx,
          endIdx: first.endIdx,
          count: last.count + first.count,
          err: spanErr,
        };
        merged.pop();
      }
    }
  }

  let maxDev = 0;
  for (const pc of merged) if (pc.err > maxDev) maxDev = pc.err;

  const segments: CadPartLoopSegment[] = merged.map(pc => {
    const start = ring[pc.startIdx];
    if (pc.kind === 'line') return { kind: 'line', start };
    return {
      kind: 'arc',
      start,
      center: pc.center!,
      direction: pc.ccw ? 'ccw' : 'cw',
    };
  });

  const profileSegments: ProfileSegmentInput[] = segments.map((s): ProfileSegmentInput =>
    s.kind === 'line'
      ? { kind: 'line', start: [Number(s.start[0]), Number(s.start[1])] }
      : { kind: 'arc', start: [Number(s.start[0]), Number(s.start[1])], center: [Number(s.center[0]), Number(s.center[1])], direction: s.direction },
  );
  return { isCircle: false, segments, profileSegments, maxDeviationMM: maxDev };
}

/**
 * Slices a mesh with a plane and fits closed 2D lines, circular arcs, and full circles
 * into a parametric sketch profile ready for `extrude` or `revolve`.
 */
export function fitCurvesToMeshSection(
  input: MeshToCadInput,
  options: FitMeshSectionOptions = {},
): MeshSectionFitResult {
  if (options.lineToleranceMM !== undefined && (!Number.isFinite(options.lineToleranceMM) || options.lineToleranceMM < 0)) {
    throw meshBrepError('fitCurvesToMeshSection: lineToleranceMM must be a finite non-negative number');
  }
  if (options.arcToleranceMM !== undefined && (!Number.isFinite(options.arcToleranceMM) || options.arcToleranceMM < 0)) {
    throw meshBrepError('fitCurvesToMeshSection: arcToleranceMM must be a finite non-negative number');
  }
  const { positions: rawPos, indices: rawIdx } = extractTriangles(input, options.arcToleranceMM);
  const { P, tris, scaleMM } = weldSoup(rawPos, rawIdx, options.weldToleranceMM);
  const offset = options.offset ?? 0;
  const lineTol = options.lineToleranceMM ?? Math.max(1e-3, 2e-4 * scaleMM);
  const arcTol = options.arcToleranceMM ?? Math.max(5e-3, 1e-3 * scaleMM);
  const minCircleVerts = options.minCircleVertices ?? 10;

  const resolved = resolvePlaneFrame(options.plane, offset);
  let loops3D = sliceWeldedMesh(P, tris, resolved.origin, resolved.normal);
  // If plane sits flush on a boundary cap with zero straddling triangles, probe tiny interior epsilon
  if (!loops3D.length) {
    for (const delta of [1e-5 * scaleMM, -1e-5 * scaleMM]) {
      const probe = sliceWeldedMesh(P, tris, add(resolved.origin, scale(resolved.normal, delta)), resolved.normal);
      if (probe.length) { loops3D = probe; break; }
    }
  }
  if (!loops3D.length) {
    throw meshBrepError('fitCurvesToMeshSection: section plane does not intersect the mesh');
  }

  const rings2D = loops3D.map(loop => loop.map((p): XY => {
    const q = sub(p, resolved.origin);
    return [dot(q, resolved.xAxis), dot(q, resolved.yAxis)];
  }));

  // Classify each 2D ring as outer (even nesting depth) vs hole (odd nesting depth)
  const areas = rings2D.map(r => Math.abs(signedArea2D(r)));
  const depths = rings2D.map((r, i) => {
    const probe = r[0];
    let d = 0;
    for (let j = 0; j < rings2D.length; j++) {
      if (i !== j && areas[j] > areas[i] && pointInPoly2D(probe, rings2D[j])) d++;
    }
    return d;
  });

  // Ensure depth=0 outer boundary loops come largest-area first, nested inside parent regions
  const outers = rings2D
    .map((r, i) => ({ r, i, area: areas[i] }))
    .filter((_, idx) => depths[idx] % 2 === 0)
    .sort((a, b) => b.area - a.area);

  const holesByOuter = new Map<number, number[]>();
  for (const o of outers) holesByOuter.set(o.i, []);
  for (let i = 0; i < rings2D.length; i++) {
    if (depths[i] % 2 === 1) {
      // Find smallest enclosing outer loop
      let bestOuter = -1, bestArea = Infinity;
      for (const o of outers) {
        if (o.area > areas[i] && o.area < bestArea && pointInPoly2D(rings2D[i][0], o.r)) {
          bestOuter = o.i; bestArea = o.area;
        }
      }
      if (bestOuter >= 0) holesByOuter.get(bestOuter)!.push(i);
    }
  }

  const fittedLoops: MeshSectionFittedLoop[] = [];
  const fittedByRingIdx = new Map<number, MeshSectionFittedLoop>();
  let lineCount = 0, arcCount = 0, circleCount = 0, maxDeviationMM = 0;

  for (let i = 0; i < rings2D.length; i++) {
    const isOuter = depths[i] % 2 === 0;
    const fitted = fitClosedLoop2D(rings2D[i], lineTol, arcTol, minCircleVerts, isOuter);
    if (fitted.maxDeviationMM > maxDeviationMM) maxDeviationMM = fitted.maxDeviationMM;
    if (fitted.isCircle) circleCount++;
    else {
      for (const s of fitted.segments) if (s.kind === 'line') lineCount++; else arcCount++;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of rings2D[i]) {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    const loopObj: MeshSectionFittedLoop = {
      kind: isOuter ? 'outer' : 'hole',
      isCircle: fitted.isCircle,
      ...(fitted.circle ? { circle: fitted.circle } : {}),
      segments: fitted.segments,
      profileSegments: fitted.profileSegments,
      bounds: { min: [minX, minY], max: [maxX, maxY] },
      area: areas[i],
      maxDeviationMM: fitted.maxDeviationMM,
    };
    fittedLoops.push(loopObj);
    fittedByRingIdx.set(i, loopObj);
  }

  const regions: MeshSectionRegion[] = outers.map(o => ({
    outer: fittedByRingIdx.get(o.i)!.segments,
    holes: holesByOuter.get(o.i)!.map(hi => fittedByRingIdx.get(hi)!.segments),
  }));

  const primary = fittedByRingIdx.get(outers[0].i)!;
  const primaryHoleSegs = holesByOuter.get(outers[0].i)!.map(hi => fittedByRingIdx.get(hi)!.segments);
  const primaryHoleProfile = holesByOuter.get(outers[0].i)!.map(hi => fittedByRingIdx.get(hi)!.profileSegments);

  const sketch: MeshSectionFitResult['sketch'] = primary.isCircle && primary.circle
    ? {
      kind: 'sketch',
      profile: 'circle',
      center: primary.circle.center,
      radius: primary.circle.radius,
      plane: resolved.cadPlane,
      ...(primaryHoleSegs.length ? { holes: primaryHoleSegs } : {}),
    }
    : {
      kind: 'sketch',
      profile: 'loop',
      segments: primary.segments,
      ...(primaryHoleSegs.length ? { holes: primaryHoleSegs } : {}),
      plane: resolved.cadPlane,
    };

  return {
    plane: resolved.cadPlane,
    frame: { origin: resolved.origin, xAxis: resolved.xAxis, yAxis: resolved.yAxis, normal: resolved.normal },
    offset,
    loops: fittedLoops,
    regions,
    sketch,
    outer: primary.profileSegments,
    holes: primaryHoleProfile,
    report: {
      loopCount: fittedLoops.length,
      lineCount,
      arcCount,
      circleCount,
      maxDeviationMM,
    },
  };
}
