// Boundary Fill to Solid (layer 2 brep):
// Takes 2..N intersecting sheets, solids, and/or infinite planes; computes pairwise intersections;
// splits into elementary regions; builds a canonical 3D edge/vertex graph; peels open/dangling
// boundary fins; extracts all minimal enclosed 3D volume cells via dihedral wedge cycles around edges;
// and materializes user-selected cell(s) into a watertight `strict: true` B-rep solid.
import { KernelError } from '../core/barocss-error.js';
import { curveDomain, curveEvaluator } from '../core/math.js';
import { add, cross, dot, len, sub, unit } from '../core/vec3.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import type { Point } from '../types.js';
import {
  buildBrep, checkBrep,
  type Brep, type BrepFaceInput, type BrepShellInput,
} from './brep-core.js';
import { triangulatePolygonWithHoles } from './brep-tessellate.js';
import { brepMassProperties, brepSurfaceArea } from './solid-mass.js';
import {
  boundedPlaneGFace, brepToGFaces, buildCanonicalTopology, buildFaceInput, curveTangentAt,
  fitSurfaceForPiece, intersectGFaces, normalizeBrepEdgeNames,
  subdivideGFaces, type BrepBodyInput, type BrepEdgeInput, type BrepVertexInput,
  type CanonicalTopology, type GFace, type P3, type SubdividedPiece,
} from './freeform-surface-utils.js';

function reverseArr<T>(arr: readonly T[]): T[] {
  const out = new Array<T>(arr.length);
  for (let i = 0; i < arr.length; i++) out[i] = arr[arr.length - 1 - i];
  return out;
}
import { locateInRegion, segAt as segAtAny, type CurveSegment2 } from './curved-arrangement.js';
import { normalOut, to2, to3 } from './analytic-surface.js';

const ALT_AXIS_X: P3 = [1, 0, 0];
const ALT_AXIS_Y: P3 = [0, 1, 0];
const RAY_DIRS: readonly P3[] = [
  unit([0.371390676, 0.557086015, 0.742781353]),
  unit([0.742781353, -0.371390676, 0.557086015]),
  unit([-0.557086015, 0.742781353, 0.371390676]),
  unit([0.461880215, -0.719846310, -0.518061428]),
  unit([-0.685994341, -0.428746463, 0.588794801]),
];
const SCAN_FRACS: readonly number[] = [
  0.5,
  0.3819660112501051,
  0.6180339887498949,
  0.2360679774997897,
  0.7639320225002103,
];
const AXIS_DIRS: readonly P3[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

export type BoundaryFillInput =
  | { readonly kind: 'brep'; readonly id?: string; readonly brep: Brep }
  | { readonly kind: 'plane'; readonly id?: string; readonly origin: Point; readonly normal: Point };

export type BoundaryFillSelect =
  | 'largest'
  | 'all'
  | 'outer-added'
  | { readonly indices: readonly number[] }
  | { readonly seedPoints: readonly Point[] };

export interface BoundaryFillCellInfo {
  readonly index: number;
  readonly volume: number;
  readonly surfaceArea: number;
  readonly centroid: Point;
  readonly bounds: { readonly min: Point; readonly max: Point };
  readonly faceCount: number;
  readonly insideInputSolids: readonly number[];
}

export interface BoundaryFillOptions {
  readonly id?: string;
  readonly tolerance?: number;
}

export interface BoundaryFillResult {
  readonly brep: Brep;
  readonly selectedCellIndices: readonly number[];
  readonly cells: readonly BoundaryFillCellInfo[];
  readonly volume: number;
  readonly surfaceArea: number;
  readonly genus: number;
  readonly strictValid: boolean;
}

export class BoundaryFillError extends KernelError {
  constructor(readonly refusal: 'INPUT' | 'REFERENCE' | 'SELECTION' | 'GEOMETRY', detail: string) {
    super(`boundary fill: ${detail}`, { code: refusal });
    this.name = 'BoundaryFillError';
  }
}

interface HalfFaceCell {
  readonly halfFaces: readonly number[]; // indices in [0 .. 2 * pieces.length - 1], encoding (pieceIdx << 1) | (side < 0 ? 1 : 0)
  readonly volume: number;
  readonly surfaceArea: number;
  readonly centroid: Point;
  readonly bounds: { readonly min: Point; readonly max: Point };
  readonly faceCount: number;
  readonly insideInputSolids: readonly number[];
}

interface Arrangement {
  readonly id: string;
  readonly tol: number;
  readonly pieces: readonly SubdividedPiece[];
  readonly topo: CanonicalTopology;
  readonly cells: readonly HalfFaceCell[];
}

/** Triangulate a subdivided piece in UV (with 1-to-4 UV midpoint refinement for curved surfaces) and lift to 3D. */
function pieceTriangles3D(
  piece: SubdividedPiece,
  curveSamples: number,
  curvedSubdividePasses: number,
): { verts3: P3[]; tris: [number, number, number][]; flip: boolean } {
  const nonPlanar = piece.face.surf.kind !== 'plane';
  const sampleRing2 = (ring: readonly CurveSegment2[]): [number, number][] => {
    const out: [number, number][] = [];
    for (const seg of ring) {
      const n = !nonPlanar && seg.kind === 'line' ? 1 : seg.kind === 'line' ? Math.min(curveSamples, 6) : curveSamples;
      for (let k = 0; k < n; k++) out.push(segAtAny(seg, k / n));
    }
    return out;
  };
  let outer = sampleRing2(piece.region.outer);
  let holes = piece.region.holes.map(sampleRing2);
  let area2 = 0;
  for (let i = 0; i < outer.length; i++) {
    const p = outer[i], q = outer[(i + 1) % outer.length];
    area2 += p[0] * q[1] - q[0] * p[1];
  }
  const flip = area2 < 0;
  if (flip) {
    outer = reverseArr(outer);
    holes = holes.map(h => reverseArr(h));
  }
  const verts2: [number, number][] = outer.concat(holes.flat());
  let tris: [number, number, number][] = verts2.length >= 3 ? triangulatePolygonWithHoles(outer, holes) : [];
  if (nonPlanar && tris.length > 0 && curvedSubdividePasses > 0) {
    const midCache = new Map<string, number>();
    const midpoint = (i0: number, i1: number): number => {
      const key = i0 < i1 ? `${i0}|${i1}` : `${i1}|${i0}`;
      const hit = midCache.get(key);
      if (hit !== undefined) return hit;
      const a = verts2[i0], b = verts2[i1];
      const idx = verts2.length;
      verts2.push([(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5]);
      midCache.set(key, idx);
      return idx;
    };
    for (let pass = 0; pass < curvedSubdividePasses; pass++) {
      const next: [number, number, number][] = [];
      for (const [i0, i1, i2] of tris) {
        const m01 = midpoint(i0, i1);
        const m12 = midpoint(i1, i2);
        const m20 = midpoint(i2, i0);
        next.push([i0, m01, m20], [m01, i1, m12], [m20, m12, i2], [m01, m12, m20]);
      }
      tris = next;
    }
  }
  const verts3 = verts2.map(uv => to3(piece.face, uv));
  return { verts3, tris, flip };
}

/** Compute exact cell volume/area/centroid moments using the local-normal-aligned cached piece tri-mesh. */
function pieceMeshMoments(piece: SubdividedPiece): { signedVol: number; area: number; volMoment: P3; min: P3; max: P3 } {
  const mesh = getCachedPieceTriMesh(piece);
  const { verts3, tris, area, min, max } = mesh;
  let signedVol = 0;
  let vx = 0, vy = 0, vz = 0;
  for (const [i0, i1, i2] of tris) {
    const a = verts3[i0], b = verts3[i1], c = verts3[i2];
    const signed = dot(a, cross(b, c)) / 6;
    signedVol += signed;
    vx += signed * (a[0] + b[0] + c[0]) * 0.25;
    vy += signed * (a[1] + b[1] + c[1]) * 0.25;
    vz += signed * (a[2] + b[2] + c[2]) * 0.25;
  }
  return { signedVol, area, volMoment: [vx, vy, vz], min, max };
}

interface PieceTriMesh {
  readonly piece: SubdividedPiece;
  readonly verts3: readonly P3[];
  /** Triangles oriented so (v1 - v0) x (v2 - v0) aligns with +normalOut(piece.face). */
  readonly tris: readonly [number, number, number][];
  readonly min: P3;
  readonly max: P3;
  readonly area: number;
}

const pieceTriMeshCache = new WeakMap<SubdividedPiece, PieceTriMesh>();

/** Build triangulated 3D mesh for a subdivided piece with triangles oriented to +normalOut(piece.face). */
function buildPieceTriMesh(piece: SubdividedPiece, curveSamples: number, curvedSubdividePasses: number): PieceTriMesh {
  const { verts3, tris } = pieceTriangles3D(piece, curveSamples, curvedSubdividePasses);
  const min: P3 = [Infinity, Infinity, Infinity];
  const max: P3 = [-Infinity, -Infinity, -Infinity];
  for (const p of verts3) {
    if (p[0] < min[0]) min[0] = p[0]; if (p[0] > max[0]) max[0] = p[0];
    if (p[1] < min[1]) min[1] = p[1]; if (p[1] > max[1]) max[1] = p[1];
    if (p[2] < min[2]) min[2] = p[2]; if (p[2] > max[2]) max[2] = p[2];
  }
  let area = 0;
  let largestCrLen = -1;
  let largestCr: P3 = [0, 0, 1];
  let largestCenter: P3 = piece.point3;
  for (const [i0, i1, i2] of tris) {
    const a = verts3[i0], b = verts3[i1], c = verts3[i2];
    const cr = cross(sub(b, a), sub(c, a));
    const crLen = len(cr);
    area += 0.5 * crLen;
    if (crLen > largestCrLen) {
      largestCrLen = crLen;
      largestCr = cr;
      largestCenter = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
    }
  }
  let orientedTris: readonly [number, number, number][] = tris;
  if (largestCrLen > 0) {
    const refNormal = piece.face.surf.kind === 'plane' ? piece.normal3 : normalOut(piece.face, largestCenter);
    if (dot(largestCr, refNormal) < 0) {
      orientedTris = tris.map(([i0, i1, i2]) => [i0, i2, i1]);
    }
  }
  return { piece, verts3, tris: orientedTris, min, max, area };
}

function getCachedPieceTriMesh(piece: SubdividedPiece): PieceTriMesh {
  let cached = pieceTriMeshCache.get(piece);
  if (!cached) {
    cached = buildPieceTriMesh(piece, 12, 2);
    pieceTriMeshCache.set(piece, cached);
  }
  return cached;
}

function boundsOfMeshes(meshes: readonly PieceTriMesh[]): { readonly min: P3; readonly max: P3 } {
  const min: P3 = [Infinity, Infinity, Infinity];
  const max: P3 = [-Infinity, -Infinity, -Infinity];
  for (const m of meshes) {
    if (m.min[0] < min[0]) min[0] = m.min[0]; if (m.max[0] > max[0]) max[0] = m.max[0];
    if (m.min[1] < min[1]) min[1] = m.min[1]; if (m.max[1] > max[1]) max[1] = m.max[1];
    if (m.min[2] < min[2]) min[2] = m.min[2]; if (m.max[2] > max[2]) max[2] = m.max[2];
  }
  return { min, max };
}

/** Exact squared Euclidean distance from point `p` to 3D triangle `(a, b, c)`. */
function pointToTriangleDistSq(p: P3, a: P3, b: P3, c: P3): number {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const acx = c[0] - a[0], acy = c[1] - a[1], acz = c[2] - a[2];
  const apx = p[0] - a[0], apy = p[1] - a[1], apz = p[2] - a[2];
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;

  const bpx = p[0] - b[0], bpy = p[1] - b[1], bpz = p[2] - b[2];
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const dx = a[0] + v * abx - p[0], dy = a[1] + v * aby - p[1], dz = a[2] + v * abz - p[2];
    return dx * dx + dy * dy + dz * dz;
  }

  const cpx = p[0] - c[0], cpy = p[1] - c[1], cpz = p[2] - c[2];
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const dx = a[0] + w * acx - p[0], dy = a[1] + w * acy - p[1], dz = a[2] + w * acz - p[2];
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    const dx = b[0] + w * (c[0] - b[0]) - p[0];
    const dy = b[1] + w * (c[1] - b[1]) - p[1];
    const dz = b[2] + w * (c[2] - b[2]) - p[2];
    return dx * dx + dy * dy + dz * dz;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const dx = a[0] + abx * v + acx * w - p[0];
  const dy = a[1] + aby * v + acy * w - p[1];
  const dz = a[2] + abz * v + acz * w - p[2];
  return dx * dx + dy * dy + dz * dz;
}

function minDistSqToMeshes(p: P3, meshes: readonly PieceTriMesh[]): number {
  let best = Infinity;
  let hasTri = false;
  for (const m of meshes) {
    if (!m.tris.length) continue;
    hasTri = true;
    const dx = p[0] < m.min[0] ? m.min[0] - p[0] : p[0] > m.max[0] ? p[0] - m.max[0] : 0;
    const dy = p[1] < m.min[1] ? m.min[1] - p[1] : p[1] > m.max[1] ? p[1] - m.max[1] : 0;
    const dz = p[2] < m.min[2] ? m.min[2] - p[2] : p[2] > m.max[2] ? p[2] - m.max[2] : 0;
    if (dx * dx + dy * dy + dz * dz >= best) continue;
    for (const [i0, i1, i2] of m.tris) {
      const d2 = pointToTriangleDistSq(p, m.verts3[i0], m.verts3[i1], m.verts3[i2]);
      if (d2 < best) best = d2;
    }
  }
  return hasTri ? best : 0;
}

function rayHitsAabb(origin: P3, dir: P3, min: P3, max: P3, pad: number, maxT: number): boolean {
  let tMin = 0;
  let tMax = maxT;
  for (let k = 0; k < 3; k++) {
    const a = min[k] - pad, b = max[k] + pad;
    if (Math.abs(dir[k]) < 1e-15) {
      if (origin[k] < a || origin[k] > b) return false;
    } else {
      const invD = 1 / dir[k];
      const t0 = (a - origin[k]) * invD, t1 = (b - origin[k]) * invD;
      tMin = Math.max(tMin, Math.min(t0, t1));
      tMax = Math.min(tMax, Math.max(t0, t1));
      if (tMin > tMax) return false;
    }
  }
  return true;
}

/** Collect sorted, deduplicated positive ray distances against pre-triangulated meshes. */
function rayTriMeshHits(origin: P3, dir: P3, meshes: readonly PieceTriMesh[], tol: number): number[] {
  const pad = Math.max(tol, 1e-6);
  const raw: number[] = [];
  for (const m of meshes) {
    if (!m.tris.length) continue;
    if (!rayHitsAabb(origin, dir, m.min, m.max, pad, Infinity)) continue;
    for (const [i0, i1, i2] of m.tris) {
      const v0 = m.verts3[i0], v1 = m.verts3[i1], v2 = m.verts3[i2];
      const e1 = sub(v1, v0), e2 = sub(v2, v0);
      const h = cross(dir, e2);
      const det = dot(e1, h);
      if (Math.abs(det) < 1e-14) continue;
      const inv = 1 / det;
      const s = sub(origin, v0);
      const u = inv * dot(s, h);
      if (u < 0 || u > 1) continue;
      const q = cross(s, e1);
      const v = inv * dot(dir, q);
      if (v < 0 || u + v > 1) continue;
      const t = inv * dot(e2, q);
      if (t > 1e-9) raw.push(t);
    }
  }
  raw.sort((a, b) => a - b);
  const hits: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (i === 0 || raw[i] - raw[i - 1] > 1e-7) hits.push(raw[i]);
  }
  return hits;
}

function countRayInsideVotes(point: P3, meshes: readonly PieceTriMesh[], tol: number): number {
  let votes = 0;
  for (const dir of RAY_DIRS) {
    if ((rayTriMeshHits(point, dir, meshes, tol).length & 1) === 1) votes++;
  }
  return votes;
}

function isPointInsideTriMeshes(
  point: P3,
  meshes: readonly PieceTriMesh[],
  bounds: { readonly min: P3; readonly max: P3 } | null,
  tol: number,
): boolean {
  if (!meshes.length) return false;
  if (bounds && (
    point[0] < bounds.min[0] - tol || point[0] > bounds.max[0] + tol ||
    point[1] < bounds.min[1] - tol || point[1] > bounds.max[1] + tol ||
    point[2] < bounds.min[2] - tol || point[2] > bounds.max[2] + tol
  )) return false;
  return countRayInsideVotes(point, meshes, tol) >= 3;
}

function isPointInsideBrep(point: P3, faces: readonly SubdividedPiece[], tol: number): boolean {
  const meshes = faces.map(getCachedPieceTriMesh).filter(m => m.tris.length > 0);
  return isPointInsideTriMeshes(point, meshes, null, tol);
}

interface VerifiedInteriorHit {
  readonly point: P3;
  readonly clearance: number;
  readonly votes: number;
}

/**
 * Verify that `point` lies strictly inside the cell solid:
 * strictly inside bounds, strictly separated (> minClearance) from every boundary triangle,
 * and odd-parity inside across >= 4 of 5 non-collinear rays.
 */
function verifyPointStrictlyInsideCell(
  point: P3,
  cellMeshes: readonly PieceTriMesh[],
  bounds: { readonly min: Point; readonly max: Point },
  tol: number,
  minClearance: number,
): VerifiedInteriorHit | null {
  if (
    !Number.isFinite(point[0]) || !Number.isFinite(point[1]) || !Number.isFinite(point[2]) ||
    point[0] <= bounds.min[0] + minClearance || point[0] >= bounds.max[0] - minClearance ||
    point[1] <= bounds.min[1] + minClearance || point[1] >= bounds.max[1] - minClearance ||
    point[2] <= bounds.min[2] + minClearance || point[2] >= bounds.max[2] - minClearance
  ) {
    return null;
  }
  const distSq = minDistSqToMeshes(point, cellMeshes);
  if (!(distSq > minClearance * minClearance)) return null;
  const votes = countRayInsideVotes(point, cellMeshes, tol);
  if (votes < 4) return null;
  return { point, clearance: Math.sqrt(distSq), votes };
}

/** Find first positive exit distance `t > 1e-9` along `dir` from a cell boundary point. */
function firstRayExitHit(
  origin: P3,
  dir: P3,
  selfMeshIdx: number,
  selfTriIdx: number,
  selfIsPlanar: boolean,
  cellHalfMeshes: readonly { readonly mesh: PieceTriMesh; readonly side: 1 | -1 }[],
): number | null {
  let bestT = Infinity;
  for (let hi = 0; hi < cellHalfMeshes.length; hi++) {
    if (hi === selfMeshIdx && selfIsPlanar) continue;
    const { mesh, side } = cellHalfMeshes[hi];
    if (!mesh.tris.length) continue;
    if (!rayHitsAabb(origin, dir, mesh.min, mesh.max, 1e-4, bestT)) continue;
    for (let ti = 0; ti < mesh.tris.length; ti++) {
      if (hi === selfMeshIdx && ti === selfTriIdx) continue;
      const [i0, i1, i2] = mesh.tris[ti];
      const v0 = mesh.verts3[i0], v1 = mesh.verts3[i1], v2 = mesh.verts3[i2];
      const e1 = sub(v1, v0), e2 = sub(v2, v0);
      const h = cross(dir, e2);
      const det = dot(e1, h);
      if (Math.abs(det) < 1e-14) continue;
      const inv = 1 / det;
      const s = sub(origin, v0);
      const u = inv * dot(s, h);
      if (u < -1e-6 || u > 1 + 1e-6) continue;
      const q = cross(s, e1);
      const v = inv * dot(dir, q);
      if (v < -1e-6 || u + v > 1 + 1e-6) continue;
      const t = inv * dot(e2, q);
      if (!(t > 1e-9 && t < bestT)) continue;
      // Ignore chord-sagitta self-hits on a curved starting face (outward normal faces opposite `dir`).
      if (hi === selfMeshIdx && side * dot(cross(e1, e2), dir) <= 0) continue;
      bestT = t;
    }
  }
  return bestT < Infinity ? bestT : null;
}

/**
 * Find and verify a point strictly inside a closed cell solid (never outside or on a face).
 * Prefers unanimous 5/5 ray consensus and maximum boundary clearance. Returns `null` if none can be proven.
 */
function findVerifiedCellInteriorPoint(
  outwardHalfFaces: readonly number[],
  pieces: readonly SubdividedPiece[],
  centroid: Point,
  bounds: { readonly min: Point; readonly max: Point },
  tol: number,
): P3 | null {
  const cellHalfMeshes = outwardHalfFaces
    .map(hf => ({
      mesh: getCachedPieceTriMesh(pieces[hf >> 1]),
      side: ((hf & 1) === 0 ? 1 : -1) as 1 | -1,
    }))
    .filter(item => item.mesh.tris.length > 0)
    .sort((a, b) => b.mesh.area - a.mesh.area);

  if (!cellHalfMeshes.length) return null;
  const cellMeshes = cellHalfMeshes.map(item => item.mesh);

  const minClearance = Math.max(tol * 5, 5e-7);
  const minSpan = Math.max(
    0,
    Math.min(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]),
  );
  const goodClearance = Math.max(tol * 100, minSpan * 0.02, 1e-3);

  let bestHit: VerifiedInteriorHit | null = null;
  const tryPoint = (pt: P3): P3 | null => {
    const hit = verifyPointStrictlyInsideCell(pt, cellMeshes, bounds, tol, minClearance);
    if (!hit) return null;
    if (
      !bestHit ||
      hit.votes > bestHit.votes ||
      (hit.votes === bestHit.votes && hit.clearance > bestHit.clearance)
    ) {
      bestHit = hit;
    }
    return bestHit.votes === RAY_DIRS.length && bestHit.clearance >= goodClearance ? bestHit.point : null;
  };

  // Tier 1: Fast path for convex / regular cells when volume centroid is strictly inside.
  const t1 = tryPoint(centroid);
  if (t1) return t1;

  // Tier 2: Inward-normal ray midpoints (and adaptive inward offsets) from each face's 2D-interior point.
  const fracs: readonly number[] = [0.5, 0.25, 0.75];
  for (let hi = 0; hi < cellHalfMeshes.length; hi++) {
    const { mesh, side } = cellHalfMeshes[hi];
    const origin = mesh.piece.point3;
    const inward = scaleVec(mesh.piece.normal3, -side);
    const tExit = firstRayExitHit(origin, inward, hi, -1, mesh.piece.face.surf.kind === 'plane', cellHalfMeshes);
    if (tExit !== null && tExit > minClearance * 2) {
      for (const f of fracs) {
        const done = tryPoint(add(origin, scaleVec(inward, f * tExit)));
        if (done) return done;
      }
      const step = Math.min(0.5 * tExit, Math.max(tol * 50, 0.05));
      if (step > minClearance) {
        const done = tryPoint(add(origin, scaleVec(inward, step)));
        if (done) return done;
      }
    }
  }

  // Tier 3: Sampled triangle centroids + local triangle inward normal ray midpoints (curved / jagged shells).
  const currentBest = bestHit as VerifiedInteriorHit | null;
  if (!currentBest || currentBest.votes < RAY_DIRS.length || currentBest.clearance < goodClearance) {
    for (let hi = 0; hi < cellHalfMeshes.length; hi++) {
      const { mesh, side } = cellHalfMeshes[hi];
      const tris = mesh.tris;
      const step = Math.max(1, Math.ceil(tris.length / 24));
      for (let ti = 0; ti < tris.length; ti += step) {
        const [i0, i1, i2] = tris[ti];
        const a = mesh.verts3[i0], b = mesh.verts3[i1], c = mesh.verts3[i2];
        const cr = cross(sub(b, a), sub(c, a));
        const crLen = len(cr);
        if (crLen <= tol * tol) continue;
        const triCenter: P3 = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
        const triInward = scaleVec(cr, -side / crLen);
        const tExit = firstRayExitHit(triCenter, triInward, hi, ti, mesh.piece.face.surf.kind === 'plane', cellHalfMeshes);
        if (tExit !== null && tExit > minClearance * 2) {
          for (const f of fracs) {
            const done = tryPoint(add(triCenter, scaleVec(triInward, f * tExit)));
            if (done) return done;
          }
        }
      }
    }
  }

  // Tier 4: 3D axis scanline odd-parity interval midpoints across cell bounds.
  if (!bestHit) {
    for (let axis = 0; axis < 3; axis++) {
      const uAxis = (axis + 1) % 3;
      const vAxis = (axis + 2) % 3;
      const dir = AXIS_DIRS[axis];
      const uSpan = bounds.max[uAxis] - bounds.min[uAxis];
      const vSpan = bounds.max[vAxis] - bounds.min[vAxis];
      if (!(uSpan > minClearance * 2 && vSpan > minClearance * 2)) continue;
      for (const fy of SCAN_FRACS) {
        for (let fi = 0; fi < 3; fi++) {
          const fz = SCAN_FRACS[fi];
          const aVal = bounds.min[axis] - 1;
          const uVal = bounds.min[uAxis] + uSpan * fy;
          const vVal = bounds.min[vAxis] + vSpan * fz;
          const origin: P3 = axis === 0 ? [aVal, uVal, vVal] : axis === 1 ? [vVal, aVal, uVal] : [uVal, vVal, aVal];
          const hits = rayTriMeshHits(origin, dir, cellMeshes, tol);
          const intervals: { mid: number; span: number }[] = [];
          for (let k = 0; k + 1 < hits.length; k += 2) {
            const span = hits[k + 1] - hits[k];
            if (span > minClearance * 2) intervals.push({ mid: (hits[k] + hits[k + 1]) * 0.5, span });
          }
          intervals.sort((a, b) => b.span - a.span);
          for (const iv of intervals) {
            const done = tryPoint(add(origin, scaleVec(dir, iv.mid)));
            if (done) return done;
          }
        }
      }
    }
  }

  const finalHit = bestHit as VerifiedInteriorHit | null;
  return finalHit ? finalHit.point : null;
}

interface DihedralUse {
  readonly idx: number;
  readonly inward3: P3;
  readonly normal3: P3;
}

interface DihedralIncident {
  readonly idx: number;
  readonly theta: number;
  readonly incSign: 1 | -1; // half-face (+incSign) faces toward increasing theta (next in cyclic order)
}

/** Sort half-face uses around an edge in CCW radial dihedral order around edge tangent `Te`. */
function sortEdgeIncidents(
  eRec: CanonicalTopology['edges'][number],
  uses: readonly DihedralUse[],
): DihedralIncident[] {
  const [et0, et1] = curveDomain(eRec.curve);
  const Te = curveTangentAt(eRec.curve, (et0 + et1) * 0.5);
  const alt = Math.abs(Te[0]) < 0.8 ? ALT_AXIS_X : ALT_AXIS_Y;
  const U = unit(cross(alt, Te));
  const V = unit(cross(Te, U));
  const incidents: DihedralIncident[] = [];
  for (const u of uses) {
    const wProj = sub(u.inward3, scaleVec(Te, dot(u.inward3, Te)));
    const W = len(wProj) > 1e-12 ? unit(wProj) : U;
    const theta = Math.atan2(dot(W, V), dot(W, U));
    const cwTest = dot(u.normal3, cross(Te, W));
    incidents.push({ idx: u.idx, theta, incSign: cwTest >= 0 ? 1 : -1 });
  }
  incidents.sort((a, b) => a.theta - b.theta);
  return incidents;
}

/** Build full arrangement graph across inputs, peel open boundary fins, and extract all enclosed minimal 3D cells. */
function computeArrangement(inputs: readonly BoundaryFillInput[], options: BoundaryFillOptions): Arrangement {
  if (inputs.length < 2) throw new BoundaryFillError('INPUT', 'boundary fill requires at least 2 boundary tools (surfaces, planes, or solids)');
  const id = options.id ?? 'boundary_fill';

  // First pass: estimate geometric extent from B-rep inputs so infinite planes can be bounded tightly past everything.
  const bMin: P3 = [Infinity, Infinity, Infinity];
  const bMax: P3 = [-Infinity, -Infinity, -Infinity];
  const growPoint = (p: Point) => {
    if (p[0] < bMin[0]) bMin[0] = p[0]; if (p[0] > bMax[0]) bMax[0] = p[0];
    if (p[1] < bMin[1]) bMin[1] = p[1]; if (p[1] > bMax[1]) bMax[1] = p[1];
    if (p[2] < bMin[2]) bMin[2] = p[2]; if (p[2] > bMax[2]) bMax[2] = p[2];
  };
  const growBrep = (brep: Brep) => {
    for (const v of brep.vertices) growPoint(v.point);
    for (const e of brep.edges) for (const cp of e.curve.controlPoints) growPoint(cp);
  };
  let hasBrep = false;
  const planeInfos: { ti: number; id: string; o: Point; n: P3 }[] = [];
  for (let ti = 0; ti < inputs.length; ti++) {
    const inp = inputs[ti];
    if (inp.kind === 'brep') { growBrep(inp.brep); hasBrep = true; }
    else {
      const nLen = len(inp.normal);
      if (!(nLen > 1e-12)) throw new BoundaryFillError('INPUT', `plane #${ti} normal cannot be zero`);
      planeInfos.push({ ti, id: inp.id ?? `${id}_p${ti}`, o: inp.origin, n: scaleVec(inp.normal, 1 / nLen) });
    }
  }
  // Intersect triples of non-coplanar planes to locate pure-plane enclosed cells anywhere in space.
  let hasTriple = false;
  const maxPlaneTriples = Math.min(planeInfos.length, 32);
  for (let i = 0; i < maxPlaneTriples; i++) {
    const p1 = planeInfos[i], d1 = dot(p1.n, p1.o);
    for (let j = i + 1; j < maxPlaneTriples; j++) {
      const p2 = planeInfos[j], d2 = dot(p2.n, p2.o);
      const n23_base = cross(p1.n, p2.n);
      if (len(n23_base) <= 1e-6) continue;
      for (let k = j + 1; k < maxPlaneTriples; k++) {
        const p3 = planeInfos[k], d3 = dot(p3.n, p3.o);
        const n2x3 = cross(p2.n, p3.n);
        const det = dot(p1.n, n2x3);
        if (Math.abs(det) <= 1e-3) continue;
        const n3x1 = cross(p3.n, p1.n);
        const n1x2 = n23_base;
        growPoint([
          (d1 * n2x3[0] + d2 * n3x1[0] + d3 * n1x2[0]) / det,
          (d1 * n2x3[1] + d2 * n3x1[1] + d3 * n1x2[1]) / det,
          (d1 * n2x3[2] + d2 * n3x1[2] + d3 * n1x2[2]) / det,
        ]);
        hasTriple = true;
      }
    }
  }
  if (hasBrep && !hasTriple) {
    const brepCenter = scaleVec(add(bMin, bMax), 0.5);
    for (const p of planeInfos) {
      growPoint(sub(brepCenter, scaleVec(p.n, dot(sub(brepCenter, p.o), p.n))));
    }
  } else if (!hasBrep && !hasTriple) {
    for (const p of planeInfos) growPoint(p.o);
  }
  const hasBounds = bMin[0] <= bMax[0];
  const extentLen = hasBounds ? len(sub(bMax, bMin)) : 0;
  const coordScale = hasBounds ? Math.max(10, extentLen, geometryScaleMM([bMin, bMax])) : 200;
  const tol = Math.max(options.tolerance ?? 0, linearToleranceMM(coordScale));
  const span = Math.max(50, extentLen * 2.5);
  const center: P3 = hasBounds ? scaleVec(add(bMin, bMax), 0.5) : [0, 0, 0];

  const faceEntries: { face: GFace; tool: number }[] = [];
  const solidToolMeshes = new Map<number, { readonly meshes: readonly PieceTriMesh[]; readonly bounds: { readonly min: P3; readonly max: P3 } }>();
  const solidToolIndices: number[] = [];

  for (let ti = 0; ti < inputs.length; ti++) {
    const inp = inputs[ti];
    if (inp.kind === 'brep') {
      const converted = brepToGFaces(inp.brep, ti, tol);
      if (!converted.length) throw new BoundaryFillError('REFERENCE', `boundary tool #${ti} contains no faces`);
      for (const c of converted) faceEntries.push({ face: c.face, tool: ti });
      const solidShellIds = new Set<string>();
      for (const b of inp.brep.bodies) {
        if (b.kind === 'solid') {
          for (const sid of b.shells) solidShellIds.add(sid);
        }
      }
      if (solidShellIds.size > 0) {
        const solidFaceIds = new Set<string>();
        for (const sh of inp.brep.shells) {
          if (solidShellIds.has(sh.id)) {
            for (const fid of sh.faces) solidFaceIds.add(fid);
          }
        }
        const solidConverted = converted.filter(c => solidFaceIds.has(c.brepFace.id));
        if (solidConverted.length > 0) {
          solidToolIndices.push(ti);
          const solidPieces = subdivideGFaces(solidConverted.map(c => ({ face: c.face, tool: ti })), tol);
          const meshes = solidPieces
            .map(p => buildPieceTriMesh(p, p.face.surf.kind !== 'plane' ? 24 : 12, 2))
            .filter(m => m.tris.length > 0);
          solidToolMeshes.set(ti, { meshes, bounds: boundsOfMeshes(meshes) });
        }
      }
    }
  }
  for (const p of planeInfos) {
    // Center the bounded plane patch around the projection of `center` onto the plane so all solids/cells are covered.
    const projCenter = sub(center, scaleVec(p.n, dot(sub(center, p.o), p.n)));
    faceEntries.push({ face: boundedPlaneGFace(p.id, projCenter, p.n, span, p.ti), tool: p.ti });
  }

  // Pairwise surface-surface intersection between faces from distinct tools (and within same multi-sheet tool if separate faces).
  for (let i = 0; i < faceEntries.length; i++) {
    for (let j = i + 1; j < faceEntries.length; j++) {
      if (faceEntries[i].tool === faceEntries[j].tool) continue;
      intersectGFaces(faceEntries[i].face, faceEntries[j].face, tol, span);
    }
  }

  // Split every face into elementary trimmed regions.
  const rawPieces = subdivideGFaces(faceEntries, tol);
  if (!rawPieces.length) throw new BoundaryFillError('GEOMETRY', 'inputs do not intersect to form any valid surface regions');

  // Deduplicate coplanar/overlapping pieces with identical centroids & normals? Keep distinct until canonical topology checks.
  const topo0 = buildCanonicalTopology(id, rawPieces, tol);

  // Deduplicate duplicate/coincident pieces (e.g. coplanar box face and capping plane) that share identical edge sets.
  const sigMap = new Map<string, number[]>();
  const uniqueMask = new Array<boolean>(rawPieces.length).fill(true);
  const dupTol = Math.max(tol * 100, 1e-4);
  for (let pi = 0; pi < rawPieces.length; pi++) {
    const edgeSet = topo0.pieceLoops[pi].flat().map(u => u.edgeIdx).sort((a, b) => a - b).join(',');
    const cands = sigMap.get(edgeSet);
    let duplicate = false;
    if (cands) {
      for (const prevIdx of cands) {
        if (Math.abs(dot(rawPieces[pi].normal3, rawPieces[prevIdx].normal3)) <= 0.99) continue;
        const uv = to2(rawPieces[prevIdx].face, rawPieces[pi].point3);
        const proj = to3(rawPieces[prevIdx].face, uv);
        if (len(sub(proj, rawPieces[pi].point3)) <= dupTol && locateInRegion(uv, rawPieces[prevIdx].region, dupTol) !== 'out') {
          duplicate = true;
          break;
        }
      }
      if (duplicate) {
        uniqueMask[pi] = false;
        continue;
      }
      cands.push(pi);
    } else {
      sigMap.set(edgeSet, [pi]);
    }
  }
  const pieces = rawPieces.filter((_, i) => uniqueMask[i]);
  const topo = pieces.length === rawPieces.length ? topo0 : buildCanonicalTopology(id, pieces, tol);

  // Peeling step: any canonical edge with total incidence use count < 2 cannot belong to a closed solid shell!
  const activePiece = new Array<boolean>(pieces.length).fill(true);
  const edgePieces: number[][] = Array.from({ length: topo.edges.length }, (): number[] => []);
  const edgeUseCount = new Int32Array(topo.edges.length);
  for (let pi = 0; pi < pieces.length; pi++) {
    for (const r of topo.pieceLoops[pi]) for (const u of r) {
      edgeUseCount[u.edgeIdx]++;
      edgePieces[u.edgeIdx].push(pi);
    }
  }

  const peelQueue: number[] = [];
  for (let ei = 0; ei < topo.edges.length; ei++) {
    if (edgeUseCount[ei] === 1) {
      for (const cand of edgePieces[ei]) peelQueue.push(cand);
    }
  }
  while (peelQueue.length) {
    const pi = peelQueue.pop()!;
    if (!activePiece[pi]) continue;
    activePiece[pi] = false;
    for (const r of topo.pieceLoops[pi]) for (const u of r) {
      edgeUseCount[u.edgeIdx]--;
      if (edgeUseCount[u.edgeIdx] === 1) {
        for (const cand of edgePieces[u.edgeIdx]) {
          if (activePiece[cand]) peelQueue.push(cand);
        }
      }
    }
  }

  const numHF = pieces.length * 2;
  const hfActive = new Array<boolean>(numHF).fill(false);
  for (let pi = 0; pi < pieces.length; pi++) {
    if (activePiece[pi]) {
      hfActive[pi * 2] = true;
      hfActive[pi * 2 + 1] = true;
    }
  }

  // Dihedral radial sorting around each surviving edge to pair half-faces enclosing each minimal 3D wedge.
  const parent = new Int32Array(numHF);
  for (let i = 0; i < numHF; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]];
    return x;
  };
  const unite = (a: number, b: number): void => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (let ei = 0; ei < topo.edges.length; ei++) {
    const eRec = topo.edges[ei];
    const usesAtEdge: DihedralUse[] = [];
    for (const pi of edgePieces[ei]) {
      if (!activePiece[pi]) continue;
      for (const r of topo.pieceLoops[pi]) for (const u of r) {
        if (u.edgeIdx === ei) usesAtEdge.push({ idx: pi, inward3: u.inward3, normal3: u.normal3 });
      }
    }
    if (usesAtEdge.length < 2) continue;
    const incidents = sortEdgeIncidents(eRec, usesAtEdge);
    const k = incidents.length;
    for (let idx = 0; idx < k; idx++) {
      const cur = incidents[idx];
      const nxt = incidents[(idx + 1) % k];
      const curHF = cur.idx * 2 + (cur.incSign > 0 ? 0 : 1);
      const nxtHF = nxt.idx * 2 + (-nxt.incSign > 0 ? 0 : 1);
      if (hfActive[curHF] && hfActive[nxtHF]) {
        unite(curHF, nxtHF);
      }
    }
  }

  // Group half-faces into connected shell components.
  const comps = new Map<number, number[]>();
  for (let hf = 0; hf < numHF; hf++) {
    if (!hfActive[hf]) continue;
    const r = find(hf);
    const arr = comps.get(r);
    if (arr) arr.push(hf);
    else comps.set(r, [hf]);
  }

  const pieceMoments = pieces.map((p, pi) => (activePiece[pi] ? pieceMeshMoments(p) : null));
  const volEps = Math.max(tol * tol * tol, 1e-6);

  interface ClosedComponent {
    readonly members: readonly number[];
    readonly pieceSet: ReadonlySet<number>;
    readonly vol: number;
    readonly area: number;
    readonly vx: number;
    readonly vy: number;
    readonly vz: number;
    readonly bounds: { readonly min: P3; readonly max: P3 };
    readonly meshes: readonly PieceTriMesh[];
    readonly cavities: ClosedComponent[];
  }

  const negComps: ClosedComponent[] = [];
  const posComps: ClosedComponent[] = [];

  for (const members of comps.values()) {
    // Reject degenerate self-connected baffle components where the same piece appears on BOTH +1 and -1 sides.
    const pieceUseSet = new Set<number>();
    let selfFolded = false;
    for (const hf of members) {
      const pi = hf >> 1;
      if (pieceUseSet.has(pi)) { selfFolded = true; break; }
      pieceUseSet.add(pi);
    }
    if (selfFolded || members.length < 2) continue;

    // Also verify every canonical edge within the component is used in balanced pairs inside this cell!
    const cellEdgeDeg = new Map<number, number>();
    for (const hf of members) {
      const pi = hf >> 1;
      for (const r of topo.pieceLoops[pi]) for (const u of r) {
        cellEdgeDeg.set(u.edgeIdx, (cellEdgeDeg.get(u.edgeIdx) ?? 0) + 1);
      }
    }
    let closedCell = true;
    for (const deg of cellEdgeDeg.values()) {
      if (deg % 2 !== 0) { closedCell = false; break; }
    }
    if (!closedCell) continue;

    let vol = 0, area = 0;
    let vx = 0, vy = 0, vz = 0;
    const min: P3 = [Infinity, Infinity, Infinity];
    const max: P3 = [-Infinity, -Infinity, -Infinity];
    for (const hf of members) {
      const pi = hf >> 1;
      const side = (hf & 1) === 0 ? 1 : -1;
      const m = pieceMoments[pi]!;
      vol += side * m.signedVol;
      vx += side * m.volMoment[0];
      vy += side * m.volMoment[1];
      vz += side * m.volMoment[2];
      area += m.area;
      min[0] = Math.min(min[0], m.min[0]); min[1] = Math.min(min[1], m.min[1]); min[2] = Math.min(min[2], m.min[2]);
      max[0] = Math.max(max[0], m.max[0]); max[1] = Math.max(max[1], m.max[1]); max[2] = Math.max(max[2], m.max[2]);
    }
    if (Math.abs(vol) <= volEps) continue;
    const comp: ClosedComponent = {
      members,
      pieceSet: pieceUseSet,
      vol,
      area,
      vx,
      vy,
      vz,
      bounds: { min, max },
      meshes: members.map(hf => getCachedPieceTriMesh(pieces[hf >> 1])).filter(m => m.tris.length > 0),
      cavities: [],
    };
    // Dihedral cycle pairs half-faces pointing INWARD into each bounded wedge;
    // therefore bounded interior cells have `vol < 0`, while outer void / nested cavity shells have `vol > 0`.
    if (vol < -volEps) negComps.push(comp);
    else posComps.push(comp);
  }

  // Attach finite closed `vol > 0` components strictly inside a `vol < 0` parent cell as inner cavity shells
  // (selecting the smallest enclosing parent cell so multi-level nested hollow cells compose cleanly).
  for (const pos of posComps) {
    const probePi = pos.members[0] >> 1;
    const probe = pieces[probePi].point3;
    let bestParent: ClosedComponent | null = null;
    let bestParentVol = Infinity;
    for (const parent of negComps) {
      const parentAbsVol = -parent.vol;
      if (parentAbsVol <= pos.vol + volEps) continue;
      if (parentAbsVol >= bestParentVol) continue;
      if (parent.pieceSet.has(probePi)) continue;
      if (
        pos.bounds.min[0] < parent.bounds.min[0] - tol || pos.bounds.max[0] > parent.bounds.max[0] + tol ||
        pos.bounds.min[1] < parent.bounds.min[1] - tol || pos.bounds.max[1] > parent.bounds.max[1] + tol ||
        pos.bounds.min[2] < parent.bounds.min[2] - tol || pos.bounds.max[2] > parent.bounds.max[2] + tol
      ) {
        continue;
      }
      if (isPointInsideTriMeshes(probe, parent.meshes, parent.bounds, tol)) {
        bestParent = parent;
        bestParentVol = parentAbsVol;
      }
    }
    if (bestParent) {
      bestParent.cavities.push(pos);
    }
  }

  const rawCells: HalfFaceCell[] = [];
  for (const cell of negComps) {
    // Flip each bounded cell's half-face sides (outer + cavities) so stored shells carry outward solid normals!
    let cellVol = -cell.vol;
    let outVx = -cell.vx;
    let outVy = -cell.vy;
    let outVz = -cell.vz;
    let totalArea = cell.area;
    const outwardHalfFaces: number[] = cell.members.map(hf => hf ^ 1);
    for (const cav of cell.cavities) {
      cellVol -= cav.vol;
      outVx -= cav.vx;
      outVy -= cav.vy;
      outVz -= cav.vz;
      totalArea += cav.area;
      for (const hf of cav.members) outwardHalfFaces.push(hf ^ 1);
    }
    if (!(cellVol > volEps)) continue;
    const centroid: Point = [outVx / cellVol, outVy / cellVol, outVz / cellVol];
    const cellBounds = cell.bounds;
    const verifiedInteriorPoint = findVerifiedCellInteriorPoint(outwardHalfFaces, pieces, centroid, cellBounds, tol);
    if (!verifiedInteriorPoint) {
      throw new BoundaryFillError('GEOMETRY', `cannot prove a strictly interior point for enclosed boundary-fill cell (volume=${cellVol.toFixed(6)})`);
    }
    const insideInputSolids = solidToolIndices.filter(ti => {
      const solidData = solidToolMeshes.get(ti);
      return solidData ? isPointInsideTriMeshes(verifiedInteriorPoint, solidData.meshes, solidData.bounds, tol) : false;
    });
    rawCells.push({
      halfFaces: outwardHalfFaces,
      volume: cellVol,
      surfaceArea: totalArea,
      centroid,
      bounds: cellBounds,
      faceCount: outwardHalfFaces.length,
      insideInputSolids,
    });
  }

  // Deterministic ordering: largest volume first (ties broken by centroid z, y, x).
  rawCells.sort((a, b) => {
    if (Math.abs(b.volume - a.volume) > 1e-6) return b.volume - a.volume;
    if (Math.abs(a.centroid[2] - b.centroid[2]) > 1e-5) return a.centroid[2] - b.centroid[2];
    if (Math.abs(a.centroid[1] - b.centroid[1]) > 1e-5) return a.centroid[1] - b.centroid[1];
    return a.centroid[0] - b.centroid[0];
  });

  if (!rawCells.length) {
    throw new BoundaryFillError('GEOMETRY', 'the boundary tools do not enclose any closed watertight volume cell');
  }

  return { id, tol, pieces, topo, cells: rawCells };
}

function scaleVec(v: Point, k: number): P3 {
  return [v[0] * k, v[1] * k, v[2] * k];
}

function resolveCellSelection(arr: Arrangement, select: BoundaryFillSelect): number[] {
  const cells = arr.cells;
  if (select === 'largest') return [0];
  if (select === 'all') return cells.map((_, i) => i);
  if (select === 'outer-added') {
    const added = cells.map((c, i) => (c.insideInputSolids.length === 0 ? i : -1)).filter(i => i >= 0);
    if (!added.length) throw new BoundaryFillError('GEOMETRY', 'no newly added enclosed cells outside input solids');
    return added;
  }
  if (!select || typeof select !== 'object') {
    throw new BoundaryFillError('INPUT', 'select must be "largest", "all", "outer-added", { indices }, or { seedPoints }');
  }
  if ('indices' in select) {
    if (!Array.isArray(select.indices) || !select.indices.length) throw new BoundaryFillError('INPUT', 'cellIndices cannot be empty');
    const uniq = [...new Set(select.indices)];
    for (const idx of uniq) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= cells.length) {
        throw new BoundaryFillError('SELECTION', `cell index ${idx} out of range [0..${cells.length - 1}]`);
      }
    }
    return uniq;
  }
  if (!('seedPoints' in select) || !Array.isArray(select.seedPoints) || !select.seedPoints.length) {
    throw new BoundaryFillError('INPUT', 'seedPoints cannot be empty');
  }
  // Seed points: classify point against each cell's half-faces!
  const chosen = new Set<number>();
  for (const pt of select.seedPoints) {
    if (!Array.isArray(pt) || pt.length !== 3 || !pt.every(n => typeof n === 'number' && Number.isFinite(n))) {
      throw new BoundaryFillError('INPUT', 'each seedPoint must be a finite [x, y, z] point');
    }
    const seedPt: Point = [pt[0], pt[1], pt[2]];
    let matched = false;
    for (let ci = 0; ci < cells.length; ci++) {
      const c = cells[ci];
      if (
        seedPt[0] >= c.bounds.min[0] - arr.tol && seedPt[0] <= c.bounds.max[0] + arr.tol &&
        seedPt[1] >= c.bounds.min[1] - arr.tol && seedPt[1] <= c.bounds.max[1] + arr.tol &&
        seedPt[2] >= c.bounds.min[2] - arr.tol && seedPt[2] <= c.bounds.max[2] + arr.tol
      ) {
        const cellFaces = c.halfFaces.map(hf => arr.pieces[hf >> 1]);
        if (isPointInsideBrep(seedPt, cellFaces, arr.tol)) {
          chosen.add(ci);
          matched = true;
          break;
        }
      }
    }
    if (!matched) {
      throw new BoundaryFillError('SELECTION', `seed point (${seedPt.map(v => +v.toFixed(2)).join(', ')}) does not lie inside any enclosed cell`);
    }
  }
  return [...chosen];
}

/** Discover and inspect all minimal closed volume cells formed by the boundary tools without building the solid B-rep yet. */
export function inspectBoundaryFillCells(
  inputs: readonly BoundaryFillInput[],
  options: BoundaryFillOptions = {},
): readonly BoundaryFillCellInfo[] {
  const arr = computeArrangement(inputs, options);
  return arr.cells.map((c, index) => ({
    index,
    volume: c.volume,
    surfaceArea: c.surfaceArea,
    centroid: c.centroid,
    bounds: c.bounds,
    faceCount: c.faceCount,
    insideInputSolids: c.insideInputSolids,
  }));
}

/**
 * Materialize selected enclosed cell(s) from intersecting surfaces, planes, and solids
 * into a closed watertight `strict: true` solid B-rep.
 */
export function boundaryFillSolid(
  inputs: readonly BoundaryFillInput[],
  select: BoundaryFillSelect = 'largest',
  options: BoundaryFillOptions = {},
): BoundaryFillResult {
  const arr = computeArrangement(inputs, options);
  const selectedCellIndices = resolveCellSelection(arr, select);
  const cellInfos: BoundaryFillCellInfo[] = arr.cells.map((c, index) => ({
    index,
    volume: c.volume,
    surfaceArea: c.surfaceArea,
    centroid: c.centroid,
    bounds: c.bounds,
    faceCount: c.faceCount,
    insideInputSolids: c.insideInputSolids,
  }));

  // Union of selected cells: internal shared walls appear with BOTH (+1) and (-1) sides and cancel out!
  const pieceSides = new Map<number, Set<1 | -1>>();
  for (const ci of selectedCellIndices) {
    for (const hf of arr.cells[ci].halfFaces) {
      const pi = hf >> 1;
      const side: 1 | -1 = (hf & 1) === 0 ? 1 : -1;
      const cur = pieceSides.get(pi);
      if (cur) {
        if (cur.has(-side as 1 | -1)) cur.delete(-side as 1 | -1);
        else cur.add(side);
      } else {
        pieceSides.set(pi, new Set([side]));
      }
    }
  }

  const keptHalfFaces: { pieceIdx: number; side: 1 | -1 }[] = [];
  for (const [pieceIdx, sides] of pieceSides) {
    for (const side of sides) keptHalfFaces.push({ pieceIdx, side });
  }
  if (!keptHalfFaces.length) {
    throw new BoundaryFillError('GEOMETRY', 'selected cells cancelled out leaving zero boundary faces');
  }

  // Group kept half-faces into closed connected components (multiple shells or outer shell + cavity shell!).
  const edgeToKept = new Map<number, number[]>();
  const keptLoops = keptHalfFaces.map(({ pieceIdx, side }, ki) => {
    const baseRings = arr.topo.pieceLoops[pieceIdx];
    const oriented = baseRings.map(ring =>
      side > 0
        ? ring.map(u => ({ edgeIdx: u.edgeIdx, sense: u.sense, inward3: u.inward3, normal3: u.normal3 }))
        : reverseArr(ring).map(u => ({ edgeIdx: u.edgeIdx, sense: u.sense === 'forward' ? ('reversed' as const) : ('forward' as const), inward3: u.inward3, normal3: u.normal3 })),
    );
    for (const ring of oriented) for (const u of ring) {
      const list = edgeToKept.get(u.edgeIdx);
      if (list) list.push(ki);
      else edgeToKept.set(u.edgeIdx, [ki]);
    }
    return oriented;
  });

  // Connectivity via dihedral wedge pairing at non-manifold edges (e.g. diagonal checkerboard cells touching along an edge).
  const kRoot = Array.from({ length: keptHalfFaces.length }, (_, i) => i);
  const findShell = (x: number): number => {
    while (kRoot[x] !== x) x = kRoot[x] = kRoot[kRoot[x]];
    return x;
  };
  const uniteShell = (a: number, b: number): void => {
    const ra = findShell(a), rb = findShell(b);
    if (ra !== rb) kRoot[rb] = ra;
  };
  for (const [edgeIdx, inc] of edgeToKept) {
    if (inc.length === 2) {
      uniteShell(inc[0], inc[1]);
    } else if (inc.length > 2) {
      const uses: DihedralUse[] = [];
      for (const ki of inc) {
        for (const ring of keptLoops[ki]) for (const u of ring) {
          if (u.edgeIdx === edgeIdx) uses.push({ idx: ki, inward3: u.inward3, normal3: u.normal3 });
        }
      }
      const incidents = sortEdgeIncidents(arr.topo.edges[edgeIdx], uses);
      for (let i = 0; i < incidents.length; i++) {
        const cur = incidents[i];
        const nxt = incidents[(i + 1) % incidents.length];
        // Solid lies inside wedge (cur -> nxt) when cur faces -theta and nxt faces +theta.
        if (keptHalfFaces[cur.idx].side === -cur.incSign && keptHalfFaces[nxt.idx].side === nxt.incSign) {
          uniteShell(cur.idx, nxt.idx);
        }
      }
    }
  }
  const shellsByRoot = new Map<number, number[]>();
  for (let ki = 0; ki < keptHalfFaces.length; ki++) {
    const r = findShell(ki);
    const arrK = shellsByRoot.get(r);
    if (arrK) arrK.push(ki);
    else shellsByRoot.set(r, [ki]);
  }
  const shellIndexOfKept = new Int32Array(keptHalfFaces.length);
  const shellGroups = [...shellsByRoot.values()];
  for (let si = 0; si < shellGroups.length; si++) {
    for (const ki of shellGroups[si]) shellIndexOfKept[ki] = si;
  }

  // When distinct shells/bodies touch along a shared edge or vertex, clone per-shell edge/vertex records so every shell stays manifold.
  const edgeShellSets = new Map<number, Set<number>>();
  const vertShellSets = new Map<number, Set<number>>();
  for (let ki = 0; ki < keptHalfFaces.length; ki++) {
    const si = shellIndexOfKept[ki];
    for (const ring of keptLoops[ki]) for (const u of ring) {
      let es = edgeShellSets.get(u.edgeIdx);
      if (!es) { es = new Set(); edgeShellSets.set(u.edgeIdx, es); }
      es.add(si);
      const eRec = arr.topo.edges[u.edgeIdx];
      for (const vi of [eRec.v0, eRec.v1]) {
        let vs = vertShellSets.get(vi);
        if (!vs) { vs = new Set(); vertShellSets.set(vi, vs); }
        vs.add(si);
      }
    }
  }
  for (const [ei, shellsTouchingEdge] of edgeShellSets) {
    if (shellsTouchingEdge.size > 1) {
      const eRec = arr.topo.edges[ei];
      throw new BoundaryFillError(
        'GEOMETRY',
        `selected cells touch along a non-manifold edge (${eRec.id}); select face-adjacent cells or separate bodies`,
      );
    }
  }
  const vertexOutByKey = new Map<string, BrepVertexInput>();
  const vertIdFor = (vi: number, si: number): string => {
    const multi = (vertShellSets.get(vi)?.size ?? 0) > 1;
    const key = multi ? `${vi}@${si}` : `${vi}`;
    if (!vertexOutByKey.has(key)) {
      const base = arr.topo.vertices[vi];
      vertexOutByKey.set(key, {
        id: multi ? `${base.id}_s${si}` : base.id,
        point: base.point,
        tolerance: base.tolerance,
      });
    }
    return vertexOutByKey.get(key)!.id;
  };
  const edgeOutByKey = new Map<string, BrepEdgeInput>();
  const edgeIdFor = (ei: number, si: number): string => {
    const multi = (edgeShellSets.get(ei)?.size ?? 0) > 1;
    const key = multi ? `${ei}@${si}` : `${ei}`;
    if (!edgeOutByKey.has(key)) {
      const base = arr.topo.edges[ei];
      const eid = multi ? `${base.id}_s${si}` : base.id;
      const curve = multi ? {
        kind: base.curve.kind,
        id: eid,
        degree: base.curve.degree,
        knots: base.curve.knots,
        controlPoints: base.curve.controlPoints,
        weights: base.curve.weights,
      } : base.curve;
      edgeOutByKey.set(key, {
        id: eid,
        name: eid,
        curve,
        vertices: [vertIdFor(base.v0, si), vertIdFor(base.v1, si)],
        tolerance: base.tolerance,
      });
    }
    return edgeOutByKey.get(key)!.id;
  };

  const nameCounts = new Map<string, number>();
  const uniqueFaceName = (base: string): string => {
    const n = (nameCounts.get(base) ?? 0) + 1;
    nameCounts.set(base, n);
    return n === 1 ? base : `${base}#${n}`;
  };
  const builtFacesPerKept: BrepFaceInput[] = keptHalfFaces.map(({ pieceIdx, side }, ki) => {
    const piece = arr.pieces[pieceIdx];
    const si = shellIndexOfKept[ki];
    const rings = keptLoops[ki];
    const fitted = fitSurfaceForPiece(`${arr.id}_s${ki}`, piece.face.surf, side, rings, arr.topo.edges, piece.origFace);
    return buildFaceInput(
      `${arr.id}_f${ki}`,
      uniqueFaceName(piece.face.name ?? `${arr.id}.face${ki}`),
      fitted.surface,
      fitted.sense,
      fitted.analytic,
      rings.map((r, li) => ({
        kind: li === 0 ? ('outer' as const) : ('inner' as const),
        uses: r.map(u => ({ edge: edgeIdFor(u.edgeIdx, si), sense: u.sense })),
      })),
    );
  });

  // Separate outer shells (positive signed volume) and cavity shells (negative signed volume).
  const shellInfos = shellGroups.map(members => {
    let signedVol = 0;
    for (const ki of members) {
      const m = pieceMeshMoments(arr.pieces[keptHalfFaces[ki].pieceIdx]);
      signedVol += keptHalfFaces[ki].side * m.signedVol;
    }
    return { members, signedVol };
  });
  const outers = shellInfos.filter(s => s.signedVol > 0);
  const cavities = shellInfos.filter(s => s.signedVol <= 0);
  if (!outers.length) {
    throw new BoundaryFillError('GEOMETRY', 'selected region has non-positive enclosed volume');
  }

  const bodies: BrepBodyInput[] = outers.map((outer, bi) => {
    const outerShell: BrepShellInput = {
      id: `${arr.id}_s${bi}_outer`,
      closed: true,
      faces: outer.members.map(ki => builtFacesPerKept[ki]),
    };
    const bodyCavities: BrepShellInput[] = [];
    if (outers.length === 1) {
      cavities.forEach((cav, ci) => {
        bodyCavities.push({
          id: `${arr.id}_s${bi}_cav${ci}`,
          closed: true,
          faces: cav.members.map(ki => builtFacesPerKept[ki]),
        });
      });
    } else {
      const outerFaces = outer.members.map(ki => arr.pieces[keptHalfFaces[ki].pieceIdx]);
      cavities.forEach((cav, ci) => {
        const probe = arr.pieces[keptHalfFaces[cav.members[0]].pieceIdx].point3;
        if (isPointInsideBrep(probe, outerFaces, arr.tol)) {
          bodyCavities.push({
            id: `${arr.id}_s${bi}_cav${ci}`,
            closed: true,
            faces: cav.members.map(ki => builtFacesPerKept[ki]),
          });
        }
      });
    }
    return {
      id: `${arr.id}_body${bi}`,
      kind: 'solid',
      shells: [outerShell].concat(bodyCavities),
    };
  });

  const vertices: BrepVertexInput[] = [...vertexOutByKey.values()];
  const edges: BrepEdgeInput[] = [...edgeOutByKey.values()];

  const brep = buildBrep({
    source: { family: 'boundary-fill', id: arr.id },
    vertices,
    edges,
    bodies,
    tolerance: arr.tol,
  });
  normalizeBrepEdgeNames(brep);

  const report = checkBrep(brep, { strict: true });
  if (!report.valid) {
    throw new BoundaryFillError('GEOMETRY', `resulting solid failed strict B-rep validation: ${report.issues[0]}`);
  }
  const mass = brepMassProperties(brep, 1);
  if (!(mass.volume > 0)) {
    throw new BoundaryFillError('GEOMETRY', `resulting solid has non-positive volume (${mass.volume})`);
  }
  const surfaceArea = brepSurfaceArea(brep);

  return {
    brep,
    selectedCellIndices,
    cells: cellInfos,
    volume: mass.volume,
    surfaceArea,
    genus: report.topology[0]?.genus ?? 0,
    strictValid: report.valid,
  };
}

// Keep unused helpers cleanly referenced if needed by consumers
export { geometryScaleMM, curveEvaluator };
