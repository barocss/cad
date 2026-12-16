// Wave 9 Item 1 (#2295): Surface Geodesic Distance Field (Fast Marching Method with
// Kimmel-Sethian obtuse-triangle unfolding), Exact Gradient-Descent Geodesic Curve Tracing,
// and Marching-Triangles Geodesic Isoline Extraction on 3D Triangle & B-rep Meshes.

import type { Brep } from '@barocss/cad';
import { tessellateBrep } from '@barocss/cad/brep';
import type { BrepTessellationOptions } from '@barocss/cad';
import { closestPointOnTriangle } from '@barocss/cad/mesh';

export type GeodesicPoint3 = readonly [number, number, number];

export interface GeodesicMeshInput {
  /** Flat XYZ vertex coordinates [x0, y0, z0, x1, y1, z1, ...]. */
  readonly positions: ArrayLike<number>;
  /** Flat triangle vertex indices [i0, i1, i2, ...]. */
  readonly indices: ArrayLike<number>;
}

export interface WeldedGeodesicMesh {
  /** Welded vertex coordinates (length = 3 * vertexCount). */
  readonly positions: Float64Array;
  /** Welded triangle indices (length = 3 * triangleCount). */
  readonly indices: Uint32Array;
  readonly vertexCount: number;
  readonly triangleCount: number;
  /** Map from original input vertex index -> welded vertex index. */
  readonly originalToWelded: Uint32Array;
}

export interface GeodesicFieldOptions {
  /** Vertex indices in the input mesh to use as zero-distance sources. */
  readonly sourceVertices?: readonly number[];
  /** Arbitrary 3D points projected onto the mesh surface as zero-distance sources. */
  readonly sourcePoints?: readonly GeodesicPoint3[];
  /** Tolerance for welding seam-duplicated vertices (default: 1e-5). */
  readonly weldTolerance?: number;
  /** Maximum obtuse-triangle unfolding depth (default: 4). */
  readonly maxUnfoldDepth?: number;
  /**
   * Optional maximum triangle edge length for automatic 1-to-4 midpoint mesh refinement
   * (recommended when tracing geodesics over coarse planar B-rep faces).
   */
  readonly maxEdgeLength?: number;
}

export interface GeodesicDistanceField {
  readonly mesh: WeldedGeodesicMesh;
  /** Geodesic distance per welded vertex (Infinity for disconnected components). */
  readonly weldedDistances: Float64Array;
  /** Geodesic distance mapped back to every vertex of the original input mesh. */
  readonly distances: Float64Array;
  /** Maximum finite geodesic distance across the reachable mesh. */
  readonly maxDistance: number;
  /** Number of reachable vertices with finite distance. */
  readonly reachableVertexCount: number;
  /** Projected surface source locations used to seed the field. */
  readonly projectedSources: readonly {
    readonly point: GeodesicPoint3;
    readonly triangleIndex: number;
  }[];
}

export interface GeodesicPathResult {
  /** Ordered 3D points on the mesh surface from start to end. */
  readonly points: readonly GeodesicPoint3[];
  /** Exact cumulative arc length along the traced geodesic polyline. */
  readonly geodesicLength: number;
  /** Direct 3D Euclidean chord distance between projected start and end points. */
  readonly euclideanLength: number;
  /** Surface tortuosity ratio = geodesicLength / euclideanLength (>= 1). */
  readonly tortuosityRatio: number;
  /** True if gradient backtracking cleanly reached the source triangle/point. */
  readonly reachedSource: boolean;
  /** Underlying geodesic distance field computed from the start point. */
  readonly field: GeodesicDistanceField;
}

export interface GeodesicIsolineCurve {
  readonly distance: number;
  readonly points: readonly GeodesicPoint3[];
  readonly closed: boolean;
  readonly arcLength: number;
}

interface UnfoldedStencil {
  readonly vA: number;
  readonly vB: number;
  /** Length of opposite base edge AB. */
  readonly c: number;
  /** Local 2D coordinates of apex C when A=(0,0), B=(c,0), yC > 0. */
  readonly xC: number;
  readonly yC: number;
  /** Direct edge lengths |C-A| and |C-B|. */
  readonly lenCA: number;
  readonly lenCB: number;
}

function sub3(a: GeodesicPoint3, b: GeodesicPoint3): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot3(a: GeodesicPoint3, b: GeodesicPoint3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: GeodesicPoint3, b: GeodesicPoint3): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function norm3(a: GeodesicPoint3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function dist3(a: GeodesicPoint3, b: GeodesicPoint3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function getVert(pos: Float64Array, v: number): [number, number, number] {
  const o = v * 3;
  return [pos[o], pos[o + 1], pos[o + 2]];
}

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}_${b}` : `${b}_${a}`;
}

/**
 * Welds coincident seam vertices (e.g. from face-split B-rep tessellations) into a
 * single connected manifold index buffer while preserving original-to-welded mapping.
 */
export function weldGeodesicMesh(
  input: GeodesicMeshInput,
  weldTolerance = 1e-5,
): WeldedGeodesicMesh {
  const origVertCount = Math.floor(input.positions.length / 3);
  const tol = Math.max(1e-12, weldTolerance);
  const invCell = 1 / tol;

  const originalToWelded = new Uint32Array(origVertCount);
  const weldedCoords: number[] = [];
  const grid = new Map<string, number[]>();

  for (let i = 0; i < origVertCount; i++) {
    const x = input.positions[i * 3];
    const y = input.positions[i * 3 + 1];
    const z = input.positions[i * 3 + 2];
    const cx = Math.floor(x * invCell);
    const cy = Math.floor(y * invCell);
    const cz = Math.floor(z * invCell);

    let found = -1;
    for (let dx = -1; dx <= 1 && found === -1; dx++) {
      for (let dy = -1; dy <= 1 && found === -1; dy++) {
        for (let dz = -1; dz <= 1 && found === -1; dz++) {
          const bucket = grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (!bucket) continue;
          for (const wi of bucket) {
            const wx = weldedCoords[wi * 3];
            const wy = weldedCoords[wi * 3 + 1];
            const wz = weldedCoords[wi * 3 + 2];
            if (Math.hypot(x - wx, y - wy, z - wz) <= tol) {
              found = wi;
              break;
            }
          }
        }
      }
    }

    if (found !== -1) {
      originalToWelded[i] = found;
    } else {
      const wi = weldedCoords.length / 3;
      weldedCoords.push(x, y, z);
      originalToWelded[i] = wi;
      const key = `${cx},${cy},${cz}`;
      const bucket = grid.get(key);
      if (bucket) bucket.push(wi);
      else grid.set(key, [wi]);
    }
  }

  const triIndices: number[] = [];
  for (let t = 0; t + 2 < input.indices.length; t += 3) {
    const a = originalToWelded[input.indices[t]];
    const b = originalToWelded[input.indices[t + 1]];
    const c = originalToWelded[input.indices[t + 2]];
    if (a === b || b === c || c === a) continue;
    const ax = weldedCoords[a * 3], ay = weldedCoords[a * 3 + 1], az = weldedCoords[a * 3 + 2];
    const e1x = weldedCoords[b * 3] - ax, e1y = weldedCoords[b * 3 + 1] - ay, e1z = weldedCoords[b * 3 + 2] - az;
    const e2x = weldedCoords[c * 3] - ax, e2y = weldedCoords[c * 3 + 1] - ay, e2z = weldedCoords[c * 3 + 2] - az;
    const cxp = e1y * e2z - e1z * e2y;
    const cyp = e1z * e2x - e1x * e2z;
    const czp = e1x * e2y - e1y * e2x;
    if (cxp * cxp + cyp * cyp + czp * czp <= 1e-24) continue;
    triIndices.push(a, b, c);
  }

  return {
    positions: new Float64Array(weldedCoords),
    indices: new Uint32Array(triIndices),
    vertexCount: weldedCoords.length / 3,
    triangleCount: triIndices.length / 3,
    originalToWelded,
  };
}

interface MeshTopology {
  /** For each undirected edge key -> array of incident triangle indices. */
  readonly edgeToTris: Map<string, number[]>;
  /** For each welded vertex -> array of incident triangle indices. */
  readonly vertToTris: number[][];
  /** For each welded vertex -> array of adjacent [neighborVert, edgeLen]. */
  readonly vertNeighbors: Array<Array<[number, number]>>;
}

function buildTopology(mesh: WeldedGeodesicMesh): MeshTopology {
  const edgeToTris = new Map<string, number[]>();
  const vertToTris: number[][] = Array.from({ length: mesh.vertexCount }, () => []);
  const neighborMaps: Map<number, number>[] = Array.from({ length: mesh.vertexCount }, () => new Map());

  for (let t = 0; t < mesh.triangleCount; t++) {
    const i0 = mesh.indices[t * 3];
    const i1 = mesh.indices[t * 3 + 1];
    const i2 = mesh.indices[t * 3 + 2];
    vertToTris[i0].push(t);
    vertToTris[i1].push(t);
    vertToTris[i2].push(t);

    const p0 = getVert(mesh.positions, i0);
    const p1 = getVert(mesh.positions, i1);
    const p2 = getVert(mesh.positions, i2);
    const l01 = dist3(p0, p1);
    const l12 = dist3(p1, p2);
    const l20 = dist3(p2, p0);

    neighborMaps[i0].set(i1, l01);
    neighborMaps[i1].set(i0, l01);
    neighborMaps[i1].set(i2, l12);
    neighborMaps[i2].set(i1, l12);
    neighborMaps[i2].set(i0, l20);
    neighborMaps[i0].set(i2, l20);

    for (const [u, v] of [[i0, i1], [i1, i2], [i2, i0]] as const) {
      const k = edgeKey(u, v);
      const list = edgeToTris.get(k);
      if (list) list.push(t);
      else edgeToTris.set(k, [t]);
    }
  }

  const vertNeighbors = neighborMaps.map(m => Array.from(m.entries()));
  return { edgeToTris, vertToTris, vertNeighbors };
}

/**
 * Builds Kimmel & Sethian (1998) planar triangle stencils per vertex, unfolding
 * obtuse corners across their opposite edges into virtual acute triangles.
 */
function buildFmmStencils(
  mesh: WeldedGeodesicMesh,
  topo: MeshTopology,
  maxUnfoldDepth: number,
): UnfoldedStencil[][] {
  const stencils: UnfoldedStencil[][] = Array.from({ length: mesh.vertexCount }, () => []);

  const addStencil2D = (
    vC: number,
    vA: number,
    vB: number,
    ax: number,
    ay: number,
    bx: number,
    by: number,
  ): void => {
    // Shift/rotate so A=(0,0), B=(c,0), and C=(0,0) originally -> place C in local frame of AB
    const abx = bx - ax;
    const aby = by - ay;
    const c = Math.hypot(abx, aby);
    if (c <= 1e-12) return;
    // Unit axis along A->B
    const ux = abx / c;
    const uy = aby / c;
    // Vector A->C (C is at origin (0,0))
    const acx = -ax;
    const acy = -ay;
    const xC = acx * ux + acy * uy;
    const yC = Math.abs(-acx * uy + acy * ux);
    if (yC <= 1e-12) return;
    stencils[vC].push({
      vA,
      vB,
      c,
      xC,
      yC,
      lenCA: Math.hypot(ax, ay),
      lenCB: Math.hypot(bx, by),
    });
  };

  // Recursive unfolding across edge (vU, vV) from apex C=(0,0) in 2D
  const unfoldObtuse = (
    vC: number,
    triIdx: number,
    vU: number,
    vV: number,
    ux: number,
    uy: number,
    vx: number,
    vy: number,
    depth: number,
  ): void => {
    if (depth >= maxUnfoldDepth) {
      addStencil2D(vC, vU, vV, ux, uy, vx, vy);
      return;
    }
    const adj = topo.edgeToTris.get(edgeKey(vU, vV));
    if (!adj || adj.length !== 2) {
      addStencil2D(vC, vU, vV, ux, uy, vx, vy);
      return;
    }
    const otherTri = adj[0] === triIdx ? adj[1] : adj[0];
    const t0 = mesh.indices[otherTri * 3];
    const t1 = mesh.indices[otherTri * 3 + 1];
    const t2 = mesh.indices[otherTri * 3 + 2];
    const vW = t0 !== vU && t0 !== vV ? t0 : t1 !== vU && t1 !== vV ? t1 : t2;
    if (vW === vC || vW === vU || vW === vV) {
      addStencil2D(vC, vU, vV, ux, uy, vx, vy);
      return;
    }

    // Place vW in 2D on the opposite side of edge UV from C=(0,0)
    const pU = getVert(mesh.positions, vU);
    const pV = getVert(mesh.positions, vV);
    const pW = getVert(mesh.positions, vW);
    const eUV = dist3(pU, pV);
    if (eUV <= 1e-12) return;
    const eUW = dist3(pU, pW);
    const eVW = dist3(pV, pW);
    const proj = (eUV * eUV + eUW * eUW - eVW * eVW) / (2 * eUV);
    const perpSq = Math.max(0, eUW * eUW - proj * proj);
    const perp = Math.sqrt(perpSq);
    if (perp <= 1e-12) {
      addStencil2D(vC, vU, vV, ux, uy, vx, vy);
      return;
    }

    // Direction along U->V in 2D
    const dx = (vx - ux) / eUV;
    const dy = (vy - uy) / eUV;
    // Two perpendicular normals; pick the one pointing AWAY from C=(0,0)
    let nx = -dy;
    let ny = dx;
    const sideC = (-ux) * nx + (-uy) * ny;
    if (sideC > 0) {
      nx = -nx;
      ny = -ny;
    }
    const wx = ux + proj * dx + perp * nx;
    const wy = uy + proj * dy + perp * ny;

    // Check if angle U-C-W or W-C-V are now acute (dot > 0)
    const dotUCW = ux * wx + uy * wy;
    const dotWCV = wx * vx + wy * vy;
    if (dotUCW >= 0 && dotWCV >= 0) {
      addStencil2D(vC, vU, vW, ux, uy, wx, wy);
      addStencil2D(vC, vW, vV, wx, wy, vx, vy);
    } else if (dotUCW < 0) {
      unfoldObtuse(vC, otherTri, vU, vW, ux, uy, wx, wy, depth + 1);
      addStencil2D(vC, vW, vV, wx, wy, vx, vy);
    } else {
      addStencil2D(vC, vU, vW, ux, uy, wx, wy);
      unfoldObtuse(vC, otherTri, vW, vV, wx, wy, vx, vy, depth + 1);
    }
  };

  for (let t = 0; t < mesh.triangleCount; t++) {
    const verts = [mesh.indices[t * 3], mesh.indices[t * 3 + 1], mesh.indices[t * 3 + 2]];
    const pts = verts.map(v => getVert(mesh.positions, v));
    for (let k = 0; k < 3; k++) {
      const vC = verts[k];
      const vA = verts[(k + 1) % 3];
      const vB = verts[(k + 2) % 3];
      const pC = pts[k];
      const pA = pts[(k + 1) % 3];
      const pB = pts[(k + 2) % 3];
      const ca = sub3(pA, pC);
      const cb = sub3(pB, pC);
      const lenCA = norm3(ca);
      const lenCB = norm3(cb);
      if (lenCA <= 1e-12 || lenCB <= 1e-12) continue;

      const dotAB = dot3(ca, cb);
      // Embed C at (0,0), A at (lenCA, 0), B at (bx, by) with by > 0
      const cosTheta = Math.max(-1, Math.min(1, dotAB / (lenCA * lenCB)));
      const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));
      const ax = lenCA, ay = 0;
      const bx = lenCB * cosTheta, by = lenCB * sinTheta;

      if (dotAB < -1e-9 && maxUnfoldDepth > 0) {
        unfoldObtuse(vC, t, vA, vB, ax, ay, bx, by, 0);
      } else {
        addStencil2D(vC, vA, vB, ax, ay, bx, by);
      }
    }
  }

  return stencils;
}

/**
 * Exact planar Eikonal update for apex C given known arrival times TA, TB on base AB.
 */
function solveTriangleUpdate(s: UnfoldedStencil, tA: number, tB: number): number {
  const edgeBest = Math.min(tA + s.lenCA, tB + s.lenCB);
  if (!Number.isFinite(tA) || !Number.isFinite(tB)) return edgeBest;

  const diff = tB - tA;
  if (Math.abs(diff) >= s.c - 1e-12) return edgeBest;

  // Wavefront unit normal n = (cosPhi, sinPhi) satisfying n . (B - A) = tB - tA
  const cosPhi = diff / s.c;
  const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
  if (sinPhi <= 1e-12) return edgeBest;

  // Causality check: characteristic ray from C=(xC, yC) backward along -n must cross interior of AB
  const footX = s.xC - s.yC * (cosPhi / sinPhi);
  if (footX <= 0 || footX >= s.c) return edgeBest;

  const tCandidate = tA + s.xC * cosPhi + s.yC * sinPhi;
  return tCandidate < edgeBest && tCandidate >= Math.max(tA, tB) - 1e-9 ? tCandidate : edgeBest;
}

class MinHeap {
  private readonly ids: number[] = [];
  private readonly keys: number[] = [];

  get size(): number {
    return this.ids.length;
  }

  push(id: number, key: number): void {
    let i = this.ids.length;
    this.ids.push(id);
    this.keys.push(key);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.keys[parent] <= key) break;
      this.ids[i] = this.ids[parent];
      this.keys[i] = this.keys[parent];
      i = parent;
    }
    this.ids[i] = id;
    this.keys[i] = key;
  }

  pop(): [number, number] {
    const topId = this.ids[0];
    const topKey = this.keys[0];
    const lastId = this.ids.pop()!;
    const lastKey = this.keys.pop()!;
    const n = this.ids.length;
    if (n > 0) {
      let i = 0;
      while (true) {
        const l = i * 2 + 1;
        const r = l + 1;
        let smallest = i;
        let smallKey = lastKey;
        if (l < n && this.keys[l] < smallKey) {
          smallest = l;
          smallKey = this.keys[l];
        }
        if (r < n && this.keys[r] < smallKey) {
          smallest = r;
        }
        if (smallest === i) break;
        this.ids[i] = this.ids[smallest];
        this.keys[i] = this.keys[smallest];
        i = smallest;
      }
      this.ids[i] = lastId;
      this.keys[i] = lastKey;
    }
    return [topId, topKey];
  }
}

function projectPointToWeldedMesh(
  mesh: WeldedGeodesicMesh,
  point: GeodesicPoint3,
): { readonly point: GeodesicPoint3; readonly triangleIndex: number; readonly distanceSq: number } {
  let bestDistSq = Infinity;
  let bestTri = 0;
  let bestPt: GeodesicPoint3 = [0, 0, 0];

  for (let t = 0; t < mesh.triangleCount; t++) {
    const a = getVert(mesh.positions, mesh.indices[t * 3]);
    const b = getVert(mesh.positions, mesh.indices[t * 3 + 1]);
    const c = getVert(mesh.positions, mesh.indices[t * 3 + 2]);
    const q = closestPointOnTriangle(point, a, b, c);
    const dx = point[0] - q[0];
    const dy = point[1] - q[1];
    const dz = point[2] - q[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < bestDistSq) {
      bestDistSq = d2;
      bestTri = t;
      bestPt = [q[0], q[1], q[2]];
    }
  }
  return { point: bestPt, triangleIndex: bestTri, distanceSq: bestDistSq };
}

/**
 * Uniformly refines a welded triangle mesh by 1-to-4 edge-midpoint subdivision until all edges
 * are at most `maxEdgeLength` (capped at 4 passes to keep memory bounded).
 */
function refineWeldedMesh(mesh: WeldedGeodesicMesh, maxEdgeLength: number): WeldedGeodesicMesh {
  const coords = Array.from(mesh.positions);
  let tris = Array.from(mesh.indices);
  let origMap = mesh.originalToWelded;

  for (let pass = 0; pass < 4; pass++) {
    let maxLen = 0;
    for (let t = 0; t + 2 < tris.length; t += 3) {
      const a = tris[t], b = tris[t + 1], c = tris[t + 2];
      const pa: GeodesicPoint3 = [coords[a * 3], coords[a * 3 + 1], coords[a * 3 + 2]];
      const pb: GeodesicPoint3 = [coords[b * 3], coords[b * 3 + 1], coords[b * 3 + 2]];
      const pc: GeodesicPoint3 = [coords[c * 3], coords[c * 3 + 1], coords[c * 3 + 2]];
      const m = Math.max(dist3(pa, pb), dist3(pb, pc), dist3(pc, pa));
      if (m > maxLen) maxLen = m;
    }
    if (maxLen <= maxEdgeLength) break;

    const midCache = new Map<string, number>();
    const getMid = (u: number, v: number): number => {
      const k = edgeKey(u, v);
      const hit = midCache.get(k);
      if (hit !== undefined) return hit;
      const idx = coords.length / 3;
      coords.push(
        0.5 * (coords[u * 3] + coords[v * 3]),
        0.5 * (coords[u * 3 + 1] + coords[v * 3 + 1]),
        0.5 * (coords[u * 3 + 2] + coords[v * 3 + 2]),
      );
      midCache.set(k, idx);
      return idx;
    };

    const nextTris: number[] = [];
    for (let t = 0; t + 2 < tris.length; t += 3) {
      const a = tris[t], b = tris[t + 1], c = tris[t + 2];
      const ab = getMid(a, b);
      const bc = getMid(b, c);
      const ca = getMid(c, a);
      nextTris.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
    }
    tris = nextTris;
    // Original vertex indices are preserved at 0..originalVertCount-1
    origMap = mesh.originalToWelded;
  }

  return {
    positions: new Float64Array(coords),
    indices: new Uint32Array(tris),
    vertexCount: coords.length / 3,
    triangleCount: tris.length / 3,
    originalToWelded: origMap,
  };
}

/**
 * Computes the Fast Marching Method geodesic distance field over a 3D triangle mesh
 * from one or more source vertices or arbitrary 3D surface points.
 */
export function computeMeshGeodesicField(
  input: GeodesicMeshInput,
  options: GeodesicFieldOptions,
): GeodesicDistanceField {
  const weldTol = options.weldTolerance ?? 1e-5;
  if (!Number.isFinite(weldTol) || weldTol < 0) {
    throw new RangeError(`computeMeshGeodesicField: weldTolerance must be finite and >= 0 (got ${String(weldTol)})`);
  }
  for (let i = 0; i < input.positions.length; i++) {
    if (!Number.isFinite(input.positions[i])) {
      throw new RangeError(`computeMeshGeodesicField: non-finite vertex coordinate at index ${i}`);
    }
  }
  for (let i = 0; i < (options.sourcePoints?.length ?? 0); i++) {
    const sp = options.sourcePoints![i];
    if (!Number.isFinite(sp[0]) || !Number.isFinite(sp[1]) || !Number.isFinite(sp[2])) {
      throw new RangeError(`computeMeshGeodesicField: sourcePoints[${i}] must have finite coordinates`);
    }
  }
  for (let i = 0; i < (options.sourceVertices?.length ?? 0); i++) {
    const sv = options.sourceVertices![i];
    if (!Number.isInteger(sv) || sv < 0) {
      throw new RangeError(`computeMeshGeodesicField: sourceVertices[${i}] must be a non-negative integer`);
    }
  }
  let mesh = weldGeodesicMesh(input, weldTol);
  if (mesh.vertexCount === 0 || mesh.triangleCount === 0) {
    throw new Error('Geodesic mesh input contains no valid non-degenerate triangles.');
  }
  if (options.maxEdgeLength !== undefined && options.maxEdgeLength > 0) {
    mesh = refineWeldedMesh(mesh, options.maxEdgeLength);
  }

  const topo = buildTopology(mesh);
  const stencils = buildFmmStencils(mesh, topo, options.maxUnfoldDepth ?? 4);

  // Build reverse stencil index: when vertex u becomes accepted, which apex vertices C reference u?
  const incidentStencils: Array<Array<{ readonly vC: number; readonly stencil: UnfoldedStencil }>> =
    Array.from({ length: mesh.vertexCount }, () => []);
  for (let vC = 0; vC < mesh.vertexCount; vC++) {
    for (const s of stencils[vC]) {
      incidentStencils[s.vA].push({ vC, stencil: s });
      incidentStencils[s.vB].push({ vC, stencil: s });
    }
  }

  const dist = new Float64Array(mesh.vertexCount).fill(Infinity);
  const frozen = new Uint8Array(mesh.vertexCount);
  const heap = new MinHeap();
  const projectedSources: Array<{ readonly point: GeodesicPoint3; readonly triangleIndex: number }> = [];

  for (const sv of options.sourceVertices ?? []) {
    if (sv < 0 || sv >= mesh.originalToWelded.length) continue;
    const wv = mesh.originalToWelded[sv];
    if (0 < dist[wv]) {
      dist[wv] = 0;
      heap.push(wv, 0);
    }
    const tris = topo.vertToTris[wv];
    if (tris.length > 0) {
      projectedSources.push({ point: getVert(mesh.positions, wv), triangleIndex: tris[0] });
    }
  }

  for (const sp of options.sourcePoints ?? []) {
    const proj = projectPointToWeldedMesh(mesh, sp);
    projectedSources.push({ point: proj.point, triangleIndex: proj.triangleIndex });
    const t = proj.triangleIndex;
    for (let k = 0; k < 3; k++) {
      const v = mesh.indices[t * 3 + k];
      const d = dist3(proj.point, getVert(mesh.positions, v));
      if (d < dist[v]) {
        dist[v] = d;
        heap.push(v, d);
      }
    }
  }

  if (heap.size === 0) {
    throw new Error('computeMeshGeodesicField requires at least one valid sourceVertices or sourcePoints entry.');
  }

  while (heap.size > 0) {
    const [u, du] = heap.pop();
    if (frozen[u] || du > dist[u] + 1e-12) continue;
    frozen[u] = 1;

    // 1. Direct edge updates (guarantees connectivity even on boundary/degenerate corners)
    for (const [nb, edgeLen] of topo.vertNeighbors[u]) {
      if (frozen[nb]) continue;
      const cand = du + edgeLen;
      if (cand < dist[nb] - 1e-12) {
        dist[nb] = cand;
        heap.push(nb, cand);
      }
    }

    // 2. Planar Eikonal updates on all stencils referencing u
    for (const { vC, stencil } of incidentStencils[u]) {
      if (frozen[vC]) continue;
      const tA = dist[stencil.vA];
      const tB = dist[stencil.vB];
      const cand = solveTriangleUpdate(stencil, tA, tB);
      if (cand < dist[vC] - 1e-12) {
        dist[vC] = cand;
        heap.push(vC, cand);
      }
    }
  }

  let maxDistance = 0;
  let reachableVertexCount = 0;
  for (let i = 0; i < mesh.vertexCount; i++) {
    if (Number.isFinite(dist[i])) {
      reachableVertexCount++;
      if (dist[i] > maxDistance) maxDistance = dist[i];
    }
  }

  const origDistances = new Float64Array(mesh.originalToWelded.length);
  for (let i = 0; i < origDistances.length; i++) {
    origDistances[i] = dist[mesh.originalToWelded[i]];
  }

  return {
    mesh,
    weldedDistances: dist,
    distances: origDistances,
    maxDistance,
    reachableVertexCount,
    projectedSources,
  };
}

/**
 * Computes the Fast Marching geodesic distance field directly on a live B-rep solid.
 */
export function computeBrepGeodesicField(
  brep: Brep,
  options: GeodesicFieldOptions & { readonly tessellation?: BrepTessellationOptions },
): GeodesicDistanceField {
  const brepMesh = tessellateBrep(brep, options.tessellation ?? { segmentsPerQuarter: 16 });
  return computeMeshGeodesicField(
    { positions: brepMesh.positions, indices: brepMesh.indices },
    options,
  );
}

/**
 * Traces the shortest geodesic curve across a 3D triangle mesh from `startPoint` to `endPoint`
 * by computing the FMM geodesic field from `startPoint` and integrating the exact piecewise-linear
 * negative gradient (-grad T) across triangle faces from `endPoint` back to `startPoint`.
 */
export function traceSurfaceGeodesicPath(
  input: GeodesicMeshInput,
  startPoint: GeodesicPoint3,
  endPoint: GeodesicPoint3,
  options: { readonly weldTolerance?: number; readonly maxSteps?: number; readonly maxEdgeLength?: number } = {},
): GeodesicPathResult {
  const field = computeMeshGeodesicField(input, {
    sourcePoints: [startPoint],
    weldTolerance: options.weldTolerance,
    maxEdgeLength: options.maxEdgeLength,
  });
  const mesh = field.mesh;
  const topo = buildTopology(mesh);
  const dist = field.weldedDistances;

  const srcProj = field.projectedSources[0];
  const endProj = projectPointToWeldedMesh(mesh, endPoint);
  const maxSteps = options.maxSteps ?? Math.max(256, mesh.triangleCount * 4);

  const reversePts: GeodesicPoint3[] = [endProj.point];
  let curPt: GeodesicPoint3 = endProj.point;
  let curTri = endProj.triangleIndex;
  let lastEdgeKey = '';
  let reachedSource = curTri === srcProj.triangleIndex;

  const pushPt = (p: GeodesicPoint3) => {
    const prev = reversePts[reversePts.length - 1];
    if (dist3(prev, p) > 1e-7) reversePts.push(p);
  };

  const triDescentDir = (tri: number): [number, number, number] | null => {
    const v0 = mesh.indices[tri * 3];
    const v1 = mesh.indices[tri * 3 + 1];
    const v2 = mesh.indices[tri * 3 + 2];
    const t0 = dist[v0], t1 = dist[v1], t2 = dist[v2];
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || !Number.isFinite(t2)) return null;
    const p0 = getVert(mesh.positions, v0);
    const p1 = getVert(mesh.positions, v1);
    const p2 = getVert(mesh.positions, v2);
    const e1 = sub3(p1, p0);
    const e2 = sub3(p2, p0);
    const nVec = cross3(e1, e2);
    const area2 = norm3(nVec);
    if (area2 <= 1e-12) return null;
    const nHat: [number, number, number] = [nVec[0] / area2, nVec[1] / area2, nVec[2] / area2];
    const nCrossE2 = cross3(nHat, e2);
    const e1CrossN = cross3(e1, nHat);
    const dt1 = t1 - t0;
    const dt2 = t2 - t0;
    const dVec: [number, number, number] = [
      (dt1 * nCrossE2[0] + dt2 * e1CrossN[0]) / area2,
      (dt1 * nCrossE2[1] + dt2 * e1CrossN[1]) / area2,
      (dt1 * nCrossE2[2] + dt2 * e1CrossN[2]) / area2,
    ];
    const dNorm = norm3(dVec);
    if (dNorm <= 1e-12) return null;
    return [dVec[0] / dNorm, dVec[1] / dNorm, dVec[2] / dNorm];
  };

  /**
   * When standing on vertex `v`, inspects the entire 1-ring fan around `v`:
   * 1) If any incident triangle's negative gradient points strictly inside its corner wedge at `v`,
   *    shoots across its opposite edge into the neighbor triangle.
   * 2) Otherwise steps along the 1-ring edge with maximum steepest-descent slope (dT / edgeLen).
   */
  const stepFromVertex = (v: number): boolean => {
    const vp = getVert(mesh.positions, v);
    if (topo.vertToTris[v].includes(srcProj.triangleIndex)) {
      reachedSource = true;
      return true;
    }

    let bestInterior: {
      readonly hit: GeodesicPoint3;
      readonly nextTri: number;
      readonly edgeKeyStr: string;
      readonly slope: number;
    } | null = null;

    for (const nt of topo.vertToTris[v]) {
      const dir = triDescentDir(nt);
      if (!dir) continue;
      const vs = [mesh.indices[nt * 3], mesh.indices[nt * 3 + 1], mesh.indices[nt * 3 + 2]];
      const k = vs.indexOf(v);
      if (k === -1) continue;
      const vu = vs[(k + 1) % 3];
      const vv = vs[(k + 2) % 3];
      const pu = getVert(mesh.positions, vu);
      const pv = getVert(mesh.positions, vv);
      const e1 = sub3(pu, vp);
      const e2 = sub3(pv, vp);
      const nVec = cross3(e1, e2);
      const area2 = norm3(nVec);
      if (area2 <= 1e-12) continue;
      const nHat: [number, number, number] = [nVec[0] / area2, nVec[1] / area2, nVec[2] / area2];

      const edgeVec = sub3(pv, pu);
      const denom = dot3(cross3(dir, edgeVec), nHat);
      if (Math.abs(denom) <= 1e-12) continue;
      const rhs = sub3(pu, vp);
      const alpha = dot3(cross3(rhs, edgeVec), nHat) / denom;
      const s = dot3(cross3(rhs, dir), nHat) / denom;
      if (alpha > 1e-6 && s > 1e-3 && s < 1 - 1e-3) {
        const hit: GeodesicPoint3 = [
          pu[0] + s * edgeVec[0],
          pu[1] + s * edgeVec[1],
          pu[2] + s * edgeVec[2],
        ];
        const hitDist = (1 - s) * dist[vu] + s * dist[vv];
        const slope = (dist[v] - hitDist) / alpha;
        const ek = edgeKey(vu, vv);
        const adj = topo.edgeToTris.get(ek);
        if (adj && adj.length === 2 && slope > 1e-6) {
          const nextTri = adj[0] === nt ? adj[1] : adj[0];
          if (!bestInterior || slope > bestInterior.slope) {
            bestInterior = { hit, nextTri, edgeKeyStr: ek, slope };
          }
        }
      }
    }

    // Compare best interior ray-step against steepest 1-ring edge step
    let bestEdgeV = -1;
    let bestEdgeSlope = 0;
    const curD = dist[v];
    for (const [nb, edgeLen] of topo.vertNeighbors[v]) {
      if (edgeLen <= 1e-12) continue;
      const slope = (curD - dist[nb]) / edgeLen;
      if (slope > bestEdgeSlope + 1e-9) {
        bestEdgeSlope = slope;
        bestEdgeV = nb;
      }
    }

    if (bestInterior && bestInterior.slope >= bestEdgeSlope - 1e-4) {
      pushPt(bestInterior.hit);
      curPt = bestInterior.hit;
      curTri = bestInterior.nextTri;
      lastEdgeKey = bestInterior.edgeKeyStr;
      return true;
    }
    if (bestEdgeV !== -1) {
      const nbPt = getVert(mesh.positions, bestEdgeV);
      pushPt(nbPt);
      curPt = nbPt;
      lastEdgeKey = '';
      if (topo.vertToTris[bestEdgeV].includes(srcProj.triangleIndex)) {
        reachedSource = true;
      } else {
        curTri = topo.vertToTris[bestEdgeV][0];
      }
      return true;
    }
    return false;
  };

  for (let step = 0; step < maxSteps && !reachedSource; step++) {
    if (curTri === srcProj.triangleIndex) {
      reachedSource = true;
      break;
    }

    const v0 = mesh.indices[curTri * 3];
    const v1 = mesh.indices[curTri * 3 + 1];
    const v2 = mesh.indices[curTri * 3 + 2];
    const p0 = getVert(mesh.positions, v0);
    const p1 = getVert(mesh.positions, v1);
    const p2 = getVert(mesh.positions, v2);
    const t0 = dist[v0], t1 = dist[v1], t2 = dist[v2];

    if (dist3(curPt, srcProj.point) < 1e-5) {
      reachedSource = true;
      break;
    }

    // If curPt coincides with a vertex of curTri, use the full 1-ring vertex fan selector
    let atVertex = -1;
    if (dist3(curPt, p0) < 1e-5) atVertex = v0;
    else if (dist3(curPt, p1) < 1e-5) atVertex = v1;
    else if (dist3(curPt, p2) < 1e-5) atVertex = v2;
    if (atVertex !== -1) {
      if (!stepFromVertex(atVertex)) break;
      continue;
    }

    // Compute exact piecewise-linear negative gradient on triangle (p0, p1, p2)
    const e1 = sub3(p1, p0);
    const e2 = sub3(p2, p0);
    const nVec = cross3(e1, e2);
    const area2 = norm3(nVec);
    let advanced = false;

    const dir = triDescentDir(curTri);
    if (area2 > 1e-12 && dir && Number.isFinite(t0) && Number.isFinite(t1) && Number.isFinite(t2)) {
      const nHat: [number, number, number] = [nVec[0] / area2, nVec[1] / area2, nVec[2] / area2];
      // Intersect ray curPt + alpha * dir (alpha > 0) with the 3 edges of curTri in the triangle plane
      const edges: Array<[number, number, [number, number, number], [number, number, number]]> = [
        [v0, v1, p0, p1],
        [v1, v2, p1, p2],
        [v2, v0, p2, p0],
      ];
      let bestAlpha = Infinity;
      let bestEdge: [number, number] | null = null;
      let bestHit: GeodesicPoint3 | null = null;
      let bestS = 0;

      for (const [eu, ev, pu, pv] of edges) {
        const ek = edgeKey(eu, ev);
        if (ek === lastEdgeKey) continue;
        const edgeVec = sub3(pv, pu);
        const denom = dot3(cross3(dir, edgeVec), nHat);
        if (Math.abs(denom) <= 1e-12) continue;
        const rhs = sub3(pu, curPt);
        const alpha = dot3(cross3(rhs, edgeVec), nHat) / denom;
        const s = dot3(cross3(rhs, dir), nHat) / denom;
        if (alpha > 1e-7 && s >= -1e-4 && s <= 1 + 1e-4 && alpha < bestAlpha) {
          bestAlpha = alpha;
          bestEdge = [eu, ev];
          bestS = Math.max(0, Math.min(1, s));
          bestHit = [
            pu[0] + bestS * edgeVec[0],
            pu[1] + bestS * edgeVec[1],
            pu[2] + bestS * edgeVec[2],
          ];
        }
      }

      if (bestEdge && bestHit) {
        const [eu, ev] = bestEdge;
        const ek = edgeKey(eu, ev);
        const adj = topo.edgeToTris.get(ek);
        if (bestS < 1e-3 || bestS > 1 - 1e-3) {
          const hitV = bestS < 0.5 ? eu : ev;
          const hitPt = getVert(mesh.positions, hitV);
          pushPt(hitPt);
          curPt = hitPt;
          lastEdgeKey = '';
          advanced = true;
        } else if (adj && adj.length === 2) {
          const nextTri = adj[0] === curTri ? adj[1] : adj[0];
          pushPt(bestHit);
          curPt = bestHit;
          curTri = nextTri;
          lastEdgeKey = ek;
          advanced = true;
        }
      }
    }

    // Fallback when edge-crossing exits a boundary or hits a flat triangle: snap to lowest vertex
    if (!advanced) {
      const triVerts = [v0, v1, v2];
      let bestV = triVerts[0];
      for (const v of triVerts) {
        if (dist[v] < dist[bestV]) bestV = v;
      }
      const vPt = getVert(mesh.positions, bestV);
      pushPt(vPt);
      curPt = vPt;
      lastEdgeKey = '';
      if (!stepFromVertex(bestV)) break;
    }
  }

  pushPt(srcProj.point);
  const points = reversePts.reverse();

  let geodesicLength = 0;
  for (let i = 1; i < points.length; i++) {
    geodesicLength += dist3(points[i - 1], points[i]);
  }
  const euclideanLength = dist3(srcProj.point, endProj.point);
  const tortuosityRatio = euclideanLength > 1e-12 ? geodesicLength / euclideanLength : 1;

  return {
    points,
    geodesicLength,
    euclideanLength,
    tortuosityRatio,
    reachedSource,
    field,
  };
}

/**
 * Traces the shortest geodesic surface curve between two 3D points directly on a live B-rep solid.
 */
export function traceBrepGeodesicPath(
  brep: Brep,
  startPoint: GeodesicPoint3,
  endPoint: GeodesicPoint3,
  options: {
    readonly tessellation?: BrepTessellationOptions;
    readonly weldTolerance?: number;
    readonly maxSteps?: number;
    readonly maxEdgeLength?: number;
  } = {},
): GeodesicPathResult {
  const brepMesh = tessellateBrep(brep, options.tessellation ?? { segmentsPerQuarter: 16 });
  return traceSurfaceGeodesicPath(
    { positions: brepMesh.positions, indices: brepMesh.indices },
    startPoint,
    endPoint,
    options,
  );
}

/**
 * Extracts ordered 3D geodesic iso-distance contour polylines (open curves or closed loops)
 * on the curved mesh surface using marching-triangles interpolation and segment chaining.
 */
export function extractGeodesicIsolines(
  field: GeodesicDistanceField,
  targetDistances: readonly number[],
): readonly GeodesicIsolineCurve[] {
  const mesh = field.mesh;
  const dist = field.weldedDistances;
  const curves: GeodesicIsolineCurve[] = [];

  for (const iso of targetDistances) {
    if (!(iso > 0)) continue;

    // Collect triangle cross-segments with topological edge keys for exact chaining
    interface Seg {
      readonly k0: string;
      readonly k1: string;
      readonly p0: GeodesicPoint3;
      readonly p1: GeodesicPoint3;
    }
    const segs: Seg[] = [];

    for (let t = 0; t < mesh.triangleCount; t++) {
      const vs = [mesh.indices[t * 3], mesh.indices[t * 3 + 1], mesh.indices[t * 3 + 2]];
      const ds = [dist[vs[0]], dist[vs[1]], dist[vs[2]]];
      if (!Number.isFinite(ds[0]) || !Number.isFinite(ds[1]) || !Number.isFinite(ds[2])) continue;

      const crossings: Array<{ readonly key: string; readonly pt: GeodesicPoint3 }> = [];
      for (let e = 0; e < 3; e++) {
        const a = vs[e], b = vs[(e + 1) % 3];
        const da = ds[e], db = ds[(e + 1) % 3];
        if ((da < iso && db >= iso) || (db < iso && da >= iso)) {
          const denom = db - da;
          const alpha = Math.abs(denom) > 1e-12 ? (iso - da) / denom : 0.5;
          const pa = getVert(mesh.positions, a);
          const pb = getVert(mesh.positions, b);
          const pt: GeodesicPoint3 = [
            pa[0] + alpha * (pb[0] - pa[0]),
            pa[1] + alpha * (pb[1] - pa[1]),
            pa[2] + alpha * (pb[2] - pa[2]),
          ];
          crossings.push({ key: edgeKey(a, b), pt });
        }
      }
      if (crossings.length === 2) {
        segs.push({
          k0: crossings[0].key,
          k1: crossings[1].key,
          p0: crossings[0].pt,
          p1: crossings[1].pt,
        });
      }
    }

    if (segs.length === 0) continue;

    // Build adjacency from edge-crossing key -> segment indices
    const keyToSegs = new Map<string, number[]>();
    for (let i = 0; i < segs.length; i++) {
      for (const k of [segs[i].k0, segs[i].k1]) {
        const arr = keyToSegs.get(k);
        if (arr) arr.push(i);
        else keyToSegs.set(k, [i]);
      }
    }

    const used = new Uint8Array(segs.length);
    for (let startIdx = 0; startIdx < segs.length; startIdx++) {
      if (used[startIdx]) continue;
      used[startIdx] = 1;

      const chainPts: GeodesicPoint3[] = [segs[startIdx].p0, segs[startIdx].p1];
      let headKey = segs[startIdx].k0;
      let tailKey = segs[startIdx].k1;

      // Extend forward from tailKey
      while (true) {
        const candidates = keyToSegs.get(tailKey);
        let nextIdx = -1;
        if (candidates) {
          for (const ci of candidates) {
            if (!used[ci]) {
              nextIdx = ci;
              break;
            }
          }
        }
        if (nextIdx === -1) break;
        used[nextIdx] = 1;
        const s = segs[nextIdx];
        if (s.k0 === tailKey) {
          chainPts.push(s.p1);
          tailKey = s.k1;
        } else {
          chainPts.push(s.p0);
          tailKey = s.k0;
        }
      }

      // Extend backward from headKey
      while (true) {
        const candidates = keyToSegs.get(headKey);
        let prevIdx = -1;
        if (candidates) {
          for (const ci of candidates) {
            if (!used[ci]) {
              prevIdx = ci;
              break;
            }
          }
        }
        if (prevIdx === -1) break;
        used[prevIdx] = 1;
        const s = segs[prevIdx];
        if (s.k1 === headKey) {
          chainPts.unshift(s.p0);
          headKey = s.k0;
        } else {
          chainPts.unshift(s.p1);
          headKey = s.k1;
        }
      }

      const closed = headKey === tailKey && chainPts.length >= 3;
      let arcLength = 0;
      for (let i = 1; i < chainPts.length; i++) {
        arcLength += dist3(chainPts[i - 1], chainPts[i]);
      }
      if (closed && dist3(chainPts[0], chainPts[chainPts.length - 1]) > 1e-7) {
        arcLength += dist3(chainPts[0], chainPts[chainPts.length - 1]);
      }

      curves.push({
        distance: iso,
        points: chainPts,
        closed,
        arcLength,
      });
    }
  }

  return curves;
}
