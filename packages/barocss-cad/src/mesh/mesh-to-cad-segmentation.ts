import { add, dist, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import type { Curve, FacetPatch, Point, Surface } from '../types.js';
import { analyticCone, analyticCylinder, analyticPlane, analyticSphere, type AnalyticSurfaceDescriptor } from '../brep/analytic-descriptor.js';
import { buildBrep, lineCurve, type Brep } from '../brep/brep-core.js';
import { meshBrepError } from './mesh-brep.js';
import { extractMeshTriangles } from './mesh-input-internal.js';
import { selfIntersections } from './mesh-repair.js';

export type MeshToCadInput =
  | Uint8Array
  | string
  | Brep
  | { readonly positions: ArrayLike<number>; readonly indices?: ArrayLike<number> | null; readonly groups?: ArrayLike<number> };

export interface ConvertMeshToCadOptions {
  /** Base id / prefix used for generated B-rep vertices, edges, and faces. Default: `'mesh_cad'`. */
  readonly id?: string;
  /** Vertex weld tolerance in mm. Defaults to adaptive precision from bounding diagonal. */
  readonly weldToleranceMM?: number;
  /** Maximum normal deviation (degrees) for planar clustering. Default: `2.5`. */
  readonly planarAngleDeg?: number;
  /** Dihedral crease threshold (degrees) for initial smooth surface components. Default: `42`. */
  readonly smoothAngleDeg?: number;
  /** Maximum vertex residual (mm) to accept an analytic primitive fit. Default: adaptive from scale. */
  readonly residualToleranceMM?: number;
  /** Keep unrecognized non-planar clusters as `FacetPatch` (true) vs triangulated planar NURBS (false). Default: `true`. */
  readonly keepUnrecognizedFacets?: boolean;
  /** Minimum triangle count required to promote a curved patch to cylinder/cone/sphere. Default: `6`. */
  readonly minCurvedTriangles?: number;
  /** Run triangle-triangle self-intersection preflight validation before conversion. Default: `true`. */
  readonly checkSelfIntersections?: boolean;
  /** Attempt bounded localized vertex relaxation to resolve shallow scan-noise self-intersections before throwing `SELF_INTERSECTING_MESH`. Default: `true`. */
  readonly repairSelfIntersections?: boolean;
  /** Maximum per-vertex displacement (mm) allowed during localized self-intersection pre-repair. Default: `min(0.25, max(0.05, 0.01 * extentMM))`. */
  readonly maxSelfIntersectionRepairDisplacementMM?: number;
}

export type RecognizedPrimitiveKind = 'plane' | 'cylinder' | 'cone' | 'sphere' | 'facets';

export interface RecognizedFaceReport {
  readonly faceId: string;
  readonly name: string;
  readonly kind: RecognizedPrimitiveKind;
  readonly triangleCount: number;
  readonly maxVertexErrorMM: number;
  readonly rmsVertexErrorMM: number;
  readonly analytic?: AnalyticSurfaceDescriptor;
}

/** Explicit report entry for a triangle cluster that could not be fitted to an analytic surface. */
export interface UnrecognizedMeshCluster {
  readonly clusterId: number;
  readonly faceId: string;
  readonly faceName: string;
  readonly triangleCount: number;
  readonly areaMm2: number;
  readonly reason: string;
}

export interface MeshToCadReport {
  readonly inputTriangles: number;
  readonly weldedVertices: number;
  readonly bodyCount: number;
  readonly faceCount: number;
  readonly analyticFaces: number;
  readonly facetFaces: number;
  readonly primitives: {
    readonly plane: number;
    readonly cylinder: number;
    readonly cone: number;
    readonly sphere: number;
    readonly facets: number;
  };
  readonly maxVertexErrorMM: number;
  readonly maxFitResidualMm: number;
  readonly rmsFitResidualMm: number;
  readonly volumeMeshMm3: number;
  readonly volumeBrepMm3: number;
  readonly volumeRelError: number;
  readonly areaMeshMm2: number;
  readonly areaBrepMm2: number;
  readonly areaRelError: number;
  readonly unrecognizedClusters: readonly UnrecognizedMeshCluster[];
  readonly unrecognizedTriangleCount: number;
  readonly warnings: readonly string[];
  readonly watertight: boolean;
  readonly strictValid: boolean;
  readonly stepReady: boolean;
  readonly faces: readonly RecognizedFaceReport[];
}

export interface MeshToCadResult {
  readonly brep: Brep;
  readonly report: MeshToCadReport;
}

/** Structured non-throwing result returned by `meshConvert` / `mesh.convert` (#3608). */
export interface MeshConvertReport {
  readonly ok: boolean;
  readonly body: Brep | null;
  readonly brep: Brep | null;
  readonly report: MeshToCadReport | null;
  readonly recognizedFaces: {
    readonly plane: number;
    readonly cylinder: number;
    readonly sphere: number;
    readonly cone: number;
  };
  readonly unrecognizedClusters: readonly UnrecognizedMeshCluster[];
  readonly unrecognizedTriangleCount: number;
  readonly volumeMeshMm3: number;
  readonly volumeBrepMm3: number;
  readonly volumeRelError: number;
  readonly areaMeshMm2: number;
  readonly areaBrepMm2: number;
  readonly areaRelError: number;
  readonly maxFitResidualMm: number;
  readonly rmsFitResidualMm: number;
  readonly warnings: readonly string[];
  readonly diagnostic: KernelDiagnostic | null;
}

export interface PlaneModel {
  readonly kind: 'plane';
  readonly origin: Point;
  readonly normal: Point; // outward unit normal
  readonly uAxis: Point;
  readonly vAxis: Point;
}

export interface CylinderModel {
  readonly kind: 'cylinder';
  readonly origin: Point;
  readonly axis: Point; // unit vector
  readonly radius: number;
  readonly outward: 1 | -1;
}

export interface ConeModel {
  readonly kind: 'cone';
  readonly apex: Point;
  readonly axis: Point; // unit vector from apex toward cone body
  readonly halfAngle: number; // radians in (0, pi/2)
  readonly baseOrigin: Point; // lowest-radius point on boundary
  readonly minRadius: number;
  readonly outward: 1 | -1;
}

export interface SphereModel {
  readonly kind: 'sphere';
  readonly center: Point;
  readonly radius: number;
  readonly outward: 1 | -1;
}

interface FacetModel {
  readonly kind: 'facets';
}

export type RegionModel = PlaneModel | CylinderModel | ConeModel | SphereModel | FacetModel;

export interface TriMesh {
  readonly positions: Float64Array; // 3 * V
  readonly vertexCount: number;
  readonly tris: Uint32Array; // 3 * T
  readonly triCount: number;
  readonly scaleMM: number;
  readonly extentMM: number;
  readonly volumeMM3: number;
  readonly signedVolumeMM3: number;
  readonly areaMM2: number;
  readonly isVoid: boolean;
  readonly parentOuterIndex: number | null;
  readonly bbox: readonly [number, number, number, number, number, number];
  readonly repairWarnings?: readonly string[];
}

export interface RegionInfo {
  readonly id: number;
  tris: number[];
  model: RegionModel;
  maxErr: number;
  rmsErr: number;
  readonly fromUnrecognizedFacets?: boolean;
}

export const TAU = 2 * Math.PI;
const CONTAINMENT_RAY_DIRS: readonly (readonly [number, number, number])[] = Object.freeze([
  Object.freeze([0.9731, 0.1943, 0.1237] as const),
  Object.freeze([0.2113, 0.9417, 0.2619] as const),
  Object.freeze([-0.3171, 0.2739, 0.9081] as const),
]);
export const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
export const normalizeAngle = (a: number) => {
  let x = a % TAU;
  if (x < 0) x += TAU;
  return x;
};

/** Exact Möller–Trumbore ray-cast parity test (3-ray majority vote) for point-in-closed-triangle-mesh containment. */
function pointInsideClosedTriMesh(pt: Point, positions: Float64Array, tris: Uint32Array): boolean {
  const [ox, oy, oz] = pt;
  let insideVotes = 0;
  for (let r = 0; r < CONTAINMENT_RAY_DIRS.length; r++) {
    const [dx, dy, dz] = CONTAINMENT_RAY_DIRS[r];
    let hits = 0;
    for (let i = 0; i < tris.length; i += 3) {
      const ia = 3 * tris[i], ib = 3 * tris[i + 1], ic = 3 * tris[i + 2];
      const ax = positions[ia], ay = positions[ia + 1], az = positions[ia + 2];
      const e1x = positions[ib] - ax, e1y = positions[ib + 1] - ay, e1z = positions[ib + 2] - az;
      const e2x = positions[ic] - ax, e2y = positions[ic + 1] - ay, e2z = positions[ic + 2] - az;
      const px = dy * e2z - dz * e2y;
      const py = dz * e2x - dx * e2z;
      const pz = dx * e2y - dy * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-14) continue;
      const invDet = 1 / det;
      const tx = ox - ax, ty = oy - ay, tz = oz - az;
      const u = (tx * px + ty * py + tz * pz) * invDet;
      if (u < 0 || u > 1) continue;
      const qx = ty * e1z - tz * e1y;
      const qy = tz * e1x - tx * e1z;
      const qz = tx * e1y - ty * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * invDet;
      if (v < 0 || u + v > 1) continue;
      const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
      if (t > 1e-12) hits++;
    }
    if ((hits & 1) === 1) insideVotes++;
  }
  return insideVotes >= 2;
}

/** Extract flat triangle vertex soup + welded vertex graph from any supported input. */
export function extractInputSoup(input: MeshToCadInput): { positions: Float64Array; indices: Uint32Array | null } {
  return extractMeshTriangles(input, 'convertMeshToCad', { tessellateAnalytic: false });
}

/** Bounded localized Laplacian relaxation for shallow scan-noise self-intersections (#5003). */
function tryRepairLocalizedSelfIntersections(
  posArr: Float64Array,
  tris: Uint32Array,
  initialBadTris: Set<number>,
  initialCount: number,
  extentMM: number,
  maxDispOverride?: number,
): { repaired: boolean; iterations: number; maxDisplacementMM: number; residualCount: number } {
  const nVerts = posArr.length / 3;
  const nTris = tris.length / 3;
  // Only attempt bounded pre-repair when self-intersections are small and localized.
  const maxEligiblePairs = Math.max(32, Math.floor(nTris * 0.15));
  if (initialCount > maxEligiblePairs) {
    return { repaired: false, iterations: 0, maxDisplacementMM: 0, residualCount: initialCount };
  }
  const initialVerts = new Set<number>();
  for (const t of initialBadTris) {
    initialVerts.add(tris[3 * t]);
    initialVerts.add(tris[3 * t + 1]);
    initialVerts.add(tris[3 * t + 2]);
  }
  if (initialVerts.size > Math.max(24, Math.floor(nVerts * 0.25))) {
    return { repaired: false, iterations: 0, maxDisplacementMM: 0, residualCount: initialCount };
  }

  const maxDispMM = maxDispOverride !== undefined && Number.isFinite(maxDispOverride) && maxDispOverride > 0
    ? maxDispOverride
    : Math.min(0.25, Math.max(0.05, 0.01 * extentMM));
  const maxDispSq = maxDispMM * maxDispMM;

  // Build 1-ring vertex adjacency.
  const neighbors: Set<number>[] = Array.from({ length: nVerts }, () => new Set<number>());
  for (let i = 0; i < tris.length; i += 3) {
    const a = tris[i], b = tris[i + 1], c = tris[i + 2];
    neighbors[a].add(b); neighbors[a].add(c);
    neighbors[b].add(a); neighbors[b].add(c);
    neighbors[c].add(a); neighbors[c].add(b);
  }

  const orig = Float64Array.from(posArr);
  const work = Float64Array.from(posArr);
  let badTris = initialBadTris;
  let residualCount = initialCount;
  const maxIters = 12;

  for (let iter = 1; iter <= maxIters; iter++) {
    const active = new Set<number>();
    for (const t of badTris) {
      const a = tris[3 * t], b = tris[3 * t + 1], c = tris[3 * t + 2];
      active.add(a); active.add(b); active.add(c);
      if (iter >= 3) {
        for (const nb of neighbors[a]) active.add(nb);
        for (const nb of neighbors[b]) active.add(nb);
        for (const nb of neighbors[c]) active.add(nb);
      }
    }

    const next = Float64Array.from(work);
    const lambda = 0.5;
    for (const v of active) {
      const nbs = neighbors[v];
      if (!nbs.size) continue;
      let ax = 0, ay = 0, az = 0;
      for (const nb of nbs) {
        const o = 3 * nb;
        ax += work[o]; ay += work[o + 1]; az += work[o + 2];
      }
      const inv = 1 / nbs.size;
      const o = 3 * v;
      let nx = work[o] + lambda * (ax * inv - work[o]);
      let ny = work[o + 1] + lambda * (ay * inv - work[o + 1]);
      let nz = work[o + 2] + lambda * (az * inv - work[o + 2]);
      const dx = nx - orig[o], dy = ny - orig[o + 1], dz = nz - orig[o + 2];
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq > maxDispSq) {
        const s = maxDispMM / Math.sqrt(dSq);
        nx = orig[o] + dx * s;
        ny = orig[o + 1] + dy * s;
        nz = orig[o + 2] + dz * s;
      }
      next[o] = nx; next[o + 1] = ny; next[o + 2] = nz;
    }
    work.set(next);

    const nextBad = new Set<number>();
    const si = selfIntersections(work, tris, nextBad);
    residualCount = si.count;
    if (si.count === 0) {
      let maxDisp = 0;
      for (let v = 0; v < nVerts; v++) {
        const o = 3 * v;
        const d = Math.hypot(work[o] - orig[o], work[o + 1] - orig[o + 1], work[o + 2] - orig[o + 2]);
        if (d > maxDisp) maxDisp = d;
      }
      posArr.set(work);
      return { repaired: true, iterations: iter, maxDisplacementMM: maxDisp, residualCount: 0 };
    }
    badTris = nextBad;
  }

  return { repaired: false, iterations: maxIters, maxDisplacementMM: maxDispMM, residualCount };
}

/** Weld coincident vertices, remove degenerate triangles, validate watertightness & self-intersections, and orient closed shells consistently outward. */
export function preprocessMesh(
  rawPos: Float64Array,
  rawIdx: Uint32Array | null,
  weldOpt?: number,
  checkSelfIntersections = true,
  repairSelfIntersections = true,
  maxSelfIntersectionRepairDisplacementMM?: number,
): TriMesh[] {
  const nRawVerts = rawPos.length / 3;
  if (!Number.isInteger(nRawVerts) || nRawVerts < 3) {
    throw meshBrepError('convertMeshToCad: mesh requires at least 3 vertices', {
      diagnosticCode: 'DEGENERATE_MESH',
      measured: Number.isInteger(nRawVerts) ? nRawVerts : 0,
      limit: 3,
      unit: 'count',
      recoveryHint: 'Provide a closed triangle mesh with at least 4 non-degenerate triangles.',
    });
  }
  const triSource = rawIdx ?? Uint32Array.from({ length: nRawVerts }, (_, i) => i);
  if (triSource.length % 3 !== 0 || triSource.length < 12) {
    throw meshBrepError('convertMeshToCad: closed mesh requires at least 4 triangles', {
      diagnosticCode: 'DEGENERATE_MESH',
      measured: Math.floor(triSource.length / 3),
      limit: 4,
      unit: 'count',
      recoveryHint: 'Provide a closed manifold triangle mesh with at least 4 triangles.',
    });
  }

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < rawPos.length; i += 3) {
    const x = rawPos[i], y = rawPos[i + 1], z = rawPos[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw meshBrepError('convertMeshToCad: mesh contains non-finite coordinates', {
        diagnosticCode: 'DEGENERATE_MESH',
        recoveryHint: 'Remove NaN or Infinity vertex coordinates before converting the mesh.',
      });
    }
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
  if (!(diag > 1e-9)) {
    throw meshBrepError('convertMeshToCad: degenerate zero-size mesh', {
      diagnosticCode: 'DEGENERATE_MESH',
      measured: diag,
      unit: 'mm',
      recoveryHint: 'Provide a non-degenerate mesh with positive bounding volume.',
    });
  }

  // Spatial-hash welding using Float32-safe tolerance (auto ~ 1e-6 * diag)
  const weldTol = weldOpt ?? Math.min(1e-4, Math.max(1e-7, 2e-6 * diag));
  const cell = Math.max(weldTol * 2, 1e-6);
  const buckets = new Map<string, number[]>();
  const uniqPos: number[] = [];
  const remap = new Uint32Array(nRawVerts);

  const keyCell = (ix: number, iy: number, iz: number) => `${ix},${iy},${iz}`;
  const tolSq = weldTol * weldTol;

  for (let i = 0; i < nRawVerts; i++) {
    const x = rawPos[3 * i], y = rawPos[3 * i + 1], z = rawPos[3 * i + 2];
    const gx = Math.floor(x / cell), gy = Math.floor(y / cell), gz = Math.floor(z / cell);
    let found = -1;
    search: for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const list = buckets.get(keyCell(gx + dx, gy + dy, gz + dz));
          if (!list) continue;
          for (const v of list) {
            const vx = uniqPos[3 * v] - x, vy = uniqPos[3 * v + 1] - y, vz = uniqPos[3 * v + 2] - z;
            if (vx * vx + vy * vy + vz * vz <= tolSq) {
              found = v;
              break search;
            }
          }
        }
      }
    }
    if (found < 0) {
      found = uniqPos.length / 3;
      uniqPos.push(x, y, z);
      const k = keyCell(gx, gy, gz);
      const arr = buckets.get(k);
      if (arr) arr.push(found); else buckets.set(k, [found]);
    }
    remap[i] = found;
  }

  // Filter degenerate triangles
  const areaEps = 1e-12 * diag * diag;
  const cleanTris: number[] = [];
  for (let t = 0; t < triSource.length; t += 3) {
    const a = remap[triSource[t]], b = remap[triSource[t + 1]], c = remap[triSource[t + 2]];
    if (a === b || b === c || c === a) continue;
    const ax = uniqPos[3 * a], ay = uniqPos[3 * a + 1], az = uniqPos[3 * a + 2];
    const ux = uniqPos[3 * b] - ax, uy = uniqPos[3 * b + 1] - ay, uz = uniqPos[3 * b + 2] - az;
    const vx = uniqPos[3 * c] - ax, vy = uniqPos[3 * c + 1] - ay, vz = uniqPos[3 * c + 2] - az;
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    if (cx * cx + cy * cy + cz * cz <= areaEps) continue;
    cleanTris.push(a, b, c);
  }
  const nTris = cleanTris.length / 3;
  if (nTris < 4) {
    throw meshBrepError('convertMeshToCad: mesh has fewer than 4 non-degenerate triangles', {
      diagnosticCode: 'DEGENERATE_MESH',
      measured: nTris,
      limit: 4,
      unit: 'count',
      recoveryHint: 'Provide a closed mesh with at least 4 non-degenerate triangles.',
    });
  }

  // Build undirected edge adjacency to split connected manifold shell components & enforce consistent winding
  const triEdgeOpp = new Map<string, number[]>();
  const triEdgeVerts = new Map<string, readonly [number, number]>();
  const uKey = (u: number, v: number) => u < v ? `${u}:${v}` : `${v}:${u}`;
  for (let t = 0; t < nTris; t++) {
    const a = cleanTris[3 * t], b = cleanTris[3 * t + 1], c = cleanTris[3 * t + 2];
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const k = uKey(u, v);
      const arr = triEdgeOpp.get(k);
      if (arr) {
        arr.push(t);
      } else {
        triEdgeOpp.set(k, [t]);
        triEdgeVerts.set(k, u < v ? [u, v] : [v, u]);
      }
    }
  }
  let openEdgeCount = 0;
  let nonManifoldEdgeCount = 0;
  const openEdgeLocations: Point[] = [];
  const nonManifoldLocations: Point[] = [];
  const edgeMid = (u: number, v: number): Point => [
    0.5 * (uniqPos[3 * u] + uniqPos[3 * v]),
    0.5 * (uniqPos[3 * u + 1] + uniqPos[3 * v + 1]),
    0.5 * (uniqPos[3 * u + 2] + uniqPos[3 * v + 2]),
  ];
  for (const [k, ts] of triEdgeOpp) {
    if (ts.length < 2) {
      openEdgeCount++;
      if (openEdgeLocations.length < 16) {
        const [u, v] = triEdgeVerts.get(k)!;
        openEdgeLocations.push(edgeMid(u, v));
      }
    } else if (ts.length > 2) {
      nonManifoldEdgeCount++;
      if (nonManifoldLocations.length < 16) {
        const [u, v] = triEdgeVerts.get(k)!;
        nonManifoldLocations.push(edgeMid(u, v));
      }
    }
  }
  if (openEdgeCount > 0) {
    throw meshBrepError(
      `convertMeshToCad: open boundary edge found (${openEdgeCount} open boundary edge(s); closed watertight triangle mesh required)`,
      {
        diagnosticCode: 'OPEN_MESH_BOUNDARY',
        measured: openEdgeCount,
        limit: 0,
        unit: 'count',
        location: openEdgeLocations[0],
        recoveryHint: 'Close or repair all open boundary holes with repairMesh() before converting to an analytic B-Rep solid.',
        context: {
          openEdgeCount,
          nonManifoldEdgeCount,
          sampleLocations: openEdgeLocations,
        },
      },
    );
  }
  if (nonManifoldEdgeCount > 0) {
    throw meshBrepError(
      `convertMeshToCad: non-manifold edge shared by more than two triangles (${nonManifoldEdgeCount} non-manifold edge(s))`,
      {
        diagnosticCode: 'NON_MANIFOLD_MESH',
        measured: nonManifoldEdgeCount,
        limit: 0,
        unit: 'count',
        location: nonManifoldLocations[0],
        recoveryHint: 'Remove internal fins or non-manifold shared edges with repairMesh() before converting to an analytic B-Rep solid.',
        context: {
          nonManifoldEdgeCount,
          sampleLocations: nonManifoldLocations,
        },
      },
    );
  }

  // BFS connected components + winding orientation unification
  const compOf = new Int32Array(nTris).fill(-1);
  const compList: number[][] = [];
  const halfDir = (t: number, u: number, v: number): number => {
    const a = cleanTris[3 * t], b = cleanTris[3 * t + 1], c = cleanTris[3 * t + 2];
    if ((a === u && b === v) || (b === u && c === v) || (c === u && a === v)) return 1;
    return -1;
  };
  for (let start = 0; start < nTris; start++) {
    if (compOf[start] >= 0) continue;
    const cid = compList.length;
    const queue = [start];
    compOf[start] = cid;
    const members: number[] = [];
    for (let qi = 0; qi < queue.length; qi++) {
      const t = queue[qi];
      members.push(t);
      const a = cleanTris[3 * t], b = cleanTris[3 * t + 1], c = cleanTris[3 * t + 2];
      for (const [u, v] of [[a, b], [b, c], [c, a]]) {
        const pair = triEdgeOpp.get(uKey(u, v))!;
        const nb = pair[0] === t ? pair[1] : pair[0];
        if (compOf[nb] >= 0) {
          if (halfDir(nb, u, v) === halfDir(t, u, v)) {
            throw meshBrepError('convertMeshToCad: non-orientable mesh winding (inverted adjacent half-edges)', {
              diagnosticCode: 'NON_ORIENTABLE_MESH',
              location: edgeMid(u, v),
              recoveryHint: 'Fix non-orientable or inverted triangle winding with repairMesh() before conversion.',
            });
          }
          continue;
        }
        // Adjacent opposite triangle must traverse edge in opposite sense (u->v vs v->u).
        if (halfDir(nb, u, v) === 1) {
          // Flip nb winding in place
          const tmp = cleanTris[3 * nb + 1];
          cleanTris[3 * nb + 1] = cleanTris[3 * nb + 2];
          cleanTris[3 * nb + 2] = tmp;
        }
        compOf[nb] = cid;
        queue.push(nb);
      }
    }
    compList.push(members);
  }

  // Build compacted TriMesh per component with outward-oriented fitting geometry, containment depth
  // classification (preserving nested inner void shells instead of flipping them outward, #3644),
  // surface area, and self-intersection preflight.
  const rawComps = compList.map(members => {
    const used = new Map<number, number>();
    const pos: number[] = [];
    const tris = new Uint32Array(members.length * 3);
    const vIdx = (orig: number) => {
      let id = used.get(orig);
      if (id === undefined) {
        id = pos.length / 3;
        pos.push(uniqPos[3 * orig], uniqPos[3 * orig + 1], uniqPos[3 * orig + 2]);
        used.set(orig, id);
      }
      return id;
    };
    for (let i = 0; i < members.length; i++) {
      const t = members[i];
      tris[3 * i] = vIdx(cleanTris[3 * t]);
      tris[3 * i + 1] = vIdx(cleanTris[3 * t + 1]);
      tris[3 * i + 2] = vIdx(cleanTris[3 * t + 2]);
    }
    let vol6 = 0;
    let areaSum = 0;
    let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity, cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;
    for (let i = 0; i < pos.length; i += 3) {
      if (pos[i] < cMinX) cMinX = pos[i]; if (pos[i] > cMaxX) cMaxX = pos[i];
      if (pos[i + 1] < cMinY) cMinY = pos[i + 1]; if (pos[i + 1] > cMaxY) cMaxY = pos[i + 1];
      if (pos[i + 2] < cMinZ) cMinZ = pos[i + 2]; if (pos[i + 2] > cMaxZ) cMaxZ = pos[i + 2];
    }
    for (let i = 0; i < tris.length; i += 3) {
      const a = 3 * tris[i], b = 3 * tris[i + 1], c = 3 * tris[i + 2];
      const ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
      const bx = pos[b], by = pos[b + 1], bz = pos[b + 2];
      const cx = pos[c], cy = pos[c + 1], cz = pos[c + 2];
      vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      areaSum += 0.5 * Math.hypot(nx, ny, nz);
    }
    const cDiag = Math.hypot(cMaxX - cMinX, cMaxY - cMinY, cMaxZ - cMinZ);
    const absVol = Math.abs(vol6) / 6;
    if (!(absVol > 1e-12 * Math.max(1, cDiag * cDiag * cDiag))) {
      throw meshBrepError('convertMeshToCad: closed shell encloses zero volume', {
        diagnosticCode: 'DEGENERATE_MESH',
        measured: absVol,
        unit: 'mm',
        recoveryHint: 'Provide a watertight shell with non-zero enclosed volume.',
      });
    }
    // Orient local triangle winding outward for analytic surface fitting; nested void shells are
    // classified by enclosure parity below and inverted back to inward-pointing B-rep void shells.
    if (vol6 < 0) {
      for (let i = 0; i < tris.length; i += 3) {
        const tmp = tris[i + 1];
        tris[i + 1] = tris[i + 2];
        tris[i + 2] = tmp;
      }
    }
    const posArr = Float64Array.from(pos);
    let cExtent = Math.max(1e-3, cMaxX - cMinX, cMaxY - cMinY, cMaxZ - cMinZ);
    let finalVol = absVol;
    let finalArea = areaSum;
    let finalDiag = cDiag;
    const repairWarnings: string[] = [];
    if (checkSelfIntersections) {
      const badTris = new Set<number>();
      const si = selfIntersections(posArr, tris, badTris);
      if (si.count > 0) {
        let repaired = false;
        let repairInfo: { iterations: number; maxDisplacementMM: number; residualCount: number } | null = null;
        if (repairSelfIntersections) {
          const attempt = tryRepairLocalizedSelfIntersections(
            posArr,
            tris,
            badTris,
            si.count,
            cExtent,
            maxSelfIntersectionRepairDisplacementMM,
          );
          repairInfo = attempt;
          if (attempt.repaired) {
            // Recompute volume, area, and bounds after bounded relaxation and verify shell remained valid.
            let rVol6 = 0, rArea = 0;
            let rMinX = Infinity, rMinY = Infinity, rMinZ = Infinity, rMaxX = -Infinity, rMaxY = -Infinity, rMaxZ = -Infinity;
            for (let i = 0; i < posArr.length; i += 3) {
              if (posArr[i] < rMinX) rMinX = posArr[i]; if (posArr[i] > rMaxX) rMaxX = posArr[i];
              if (posArr[i + 1] < rMinY) rMinY = posArr[i + 1]; if (posArr[i + 1] > rMaxY) rMaxY = posArr[i + 1];
              if (posArr[i + 2] < rMinZ) rMinZ = posArr[i + 2]; if (posArr[i + 2] > rMaxZ) rMaxZ = posArr[i + 2];
            }
            for (let i = 0; i < tris.length; i += 3) {
              const a = 3 * tris[i], b = 3 * tris[i + 1], c = 3 * tris[i + 2];
              const ax = posArr[a], ay = posArr[a + 1], az = posArr[a + 2];
              const bx = posArr[b], by = posArr[b + 1], bz = posArr[b + 2];
              const cx = posArr[c], cy = posArr[c + 1], cz = posArr[c + 2];
              rVol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
              const ux = bx - ax, uy = by - ay, uz = bz - az;
              const vx = cx - ax, vy = cy - ay, vz = cz - az;
              rArea += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
            }
            const rDiag = Math.hypot(rMaxX - rMinX, rMaxY - rMinY, rMaxZ - rMinZ);
            if (rVol6 > 6e-12 * Math.max(1, rDiag * rDiag * rDiag)) {
              repaired = true;
              cMinX = rMinX; cMinY = rMinY; cMinZ = rMinZ;
              cMaxX = rMaxX; cMaxY = rMaxY; cMaxZ = rMaxZ;
              cExtent = Math.max(1e-3, cMaxX - cMinX, cMaxY - cMinY, cMaxZ - cMinZ);
              finalVol = rVol6 / 6;
              finalArea = rArea;
              finalDiag = rDiag;
              repairWarnings.push(
                `Repaired ${si.count} localized self-intersecting triangle pair(s) in ${attempt.iterations} iteration(s) (max vertex displacement ${attempt.maxDisplacementMM.toFixed(4)} mm).`,
              );
            }
          }
        }
        if (!repaired) {
          throw meshBrepError(
            `convertMeshToCad: self-intersecting triangle mesh detected (${si.count} intersecting triangle pair(s))`,
            {
              diagnosticCode: 'SELF_INTERSECTING_MESH',
              measured: si.count,
              limit: 0,
              unit: 'count',
              ...(si.at[0] ? { location: si.at[0] } : {}),
              recoveryHint: 'Resolve or remesh self-intersecting triangles before converting to an analytic B-Rep solid.',
              context: {
                intersectionPairCount: si.count,
                sampleLocations: si.at.slice(0, 16),
                ...(repairInfo ? {
                  repairAttempted: true,
                  repairIterations: repairInfo.iterations,
                  residualPairCount: repairInfo.residualCount,
                  maxDisplacementBudgetMM: repairInfo.maxDisplacementMM,
                } : {}),
              },
            },
          );
        }
      }
    }
    const a0 = 3 * tris[0], b0 = 3 * tris[1], c0 = 3 * tris[2];
    const samplePt: Point = [
      (posArr[a0] + posArr[b0] + posArr[c0]) / 3,
      (posArr[a0 + 1] + posArr[b0 + 1] + posArr[c0 + 1]) / 3,
      (posArr[a0 + 2] + posArr[b0 + 2] + posArr[c0 + 2]) / 3,
    ];
    const bbox: readonly [number, number, number, number, number, number] = [cMinX, cMinY, cMinZ, cMaxX, cMaxY, cMaxZ];
    return {
      positions: posArr,
      vertexCount: pos.length / 3,
      tris,
      triCount: members.length,
      scaleMM: Math.max(1e-3, finalDiag),
      extentMM: cExtent,
      volumeMM3: finalVol,
      areaMM2: finalArea,
      bbox,
      samplePt,
      ...(repairWarnings.length ? { repairWarnings } : {}),
    };
  });

  // Classify nested void shells via exact ray-cast enclosure depth among strictly larger shells.
  return rawComps.map((comp, i): TriMesh => {
    let isVoid = false;
    let parentOuterIndex: number | null = null;
    if (rawComps.length > 1) {
      const [sx, sy, sz] = comp.samplePt;
      const enclosing: number[] = [];
      for (let j = 0; j < rawComps.length; j++) {
        if (j === i || !(rawComps[j].volumeMM3 > comp.volumeMM3)) continue;
        const b = rawComps[j].bbox;
        if (sx < b[0] || sx > b[3] || sy < b[1] || sy > b[4] || sz < b[2] || sz > b[5]) continue;
        if (pointInsideClosedTriMesh(comp.samplePt, rawComps[j].positions, rawComps[j].tris)) {
          enclosing.push(j);
        }
      }
      if ((enclosing.length & 1) === 1) {
        isVoid = true;
        // Attach the void shell to its immediate (smallest-volume) enclosing outer solid shell.
        enclosing.sort((a, b) => rawComps[a].volumeMM3 - rawComps[b].volumeMM3);
        parentOuterIndex = enclosing[0];
      }
    }
    return {
      positions: comp.positions,
      vertexCount: comp.vertexCount,
      tris: comp.tris,
      triCount: comp.triCount,
      scaleMM: comp.scaleMM,
      extentMM: comp.extentMM,
      volumeMM3: comp.volumeMM3,
      signedVolumeMM3: isVoid ? -comp.volumeMM3 : comp.volumeMM3,
      areaMM2: comp.areaMM2,
      isVoid,
      parentOuterIndex,
      bbox: comp.bbox,
      ...(comp.repairWarnings ? { repairWarnings: comp.repairWarnings } : {}),
    };
  });
}

// ---- Dense Linear Solver & Eigen Helpers ---------------------------------------------------------

/** Exact 3x3 symmetric Jacobi eigensolver returning eigenvalues + eigenvectors (row-major columns in 9-array). */
export function symmetricEigen3(M: ArrayLike<number>): { values: [number, number, number]; vectors: Float64Array } {
  const a = Float64Array.from(M);
  const v = Float64Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  for (let sweep = 0; sweep < 25; sweep++) {
    for (let p = 0; p < 2; p++) {
      for (let q = p + 1; q < 3; q++) {
        const apq = a[3 * p + q];
        if (Math.abs(apq) <= 1e-15) continue;
        const tau = (a[3 * q + q] - a[3 * p + p]) / (2 * apq);
        const t = tau >= 0 ? 1 / (tau + Math.sqrt(1 + tau * tau)) : -1 / (-tau + Math.sqrt(1 + tau * tau));
        const c = 1 / Math.sqrt(1 + t * t), s = t * c;
        const app = a[3 * p + p], aqq = a[3 * q + q];
        a[3 * p + p] = app - t * apq;
        a[3 * q + q] = aqq + t * apq;
        a[3 * p + q] = a[3 * q + p] = 0;
        for (let r = 0; r < 3; r++) {
          if (r !== p && r !== q) {
            const arp = a[3 * r + p], arq = a[3 * r + q];
            a[3 * r + p] = a[3 * p + r] = c * arp - s * arq;
            a[3 * r + q] = a[3 * q + r] = s * arp + c * arq;
          }
          const vp = v[3 * p + r], vq = v[3 * q + r];
          v[3 * p + r] = c * vp - s * vq;
          v[3 * q + r] = s * vp + c * vq;
        }
      }
    }
  }
  return { values: [a[0], a[4], a[8]], vectors: v };
}

/** Small dense linear system solver A x = b via scaled partial-pivot Gaussian elimination. */
export function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col, best = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > best) { best = v; piv = r; }
    }
    if (!(best > 1e-15)) return null;
    if (piv !== col) [M[col], M[piv]] = [M[piv], M[col]];
    const diag = M[col][col];
    for (let r = col + 1; r < n; r++) {
      const f = M[r][col] / diag;
      if (f === 0) continue;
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

/** Triangle precomputed attributes for fitting & clustering. */
export interface TriGeom {
  readonly areas: Float64Array;
  readonly normals: Float64Array; // 3 * T
  readonly centroids: Float64Array; // 3 * T
  readonly neighbors: Int32Array; // 3 * T (edge 0=ab, 1=bc, 2=ca opposite tri index)
}

// ---- Least-Squares Analytic Primitive Fitters ----------------------------------------------------

export interface FitOutcome<M extends RegionModel> {
  readonly model: M;
  readonly maxErr: number;
  readonly rmsErr: number;
  readonly normalRmsErr: number;
}

/** 2D algebraic Pratt (with Kasa fallback) + Gauss-Newton geometric circle fit (unbiased on partial 90° fillet arcs). */
export function fitCircle2D(pts: readonly [number, number][]): { cx: number; cy: number; radius: number } | null {
  const n = pts.length;
  if (n < 3) return null;
  let mx = 0, my = 0;
  for (const [x, y] of pts) { mx += x; my += y; }
  mx /= n; my /= n;

  // Algebraic Pratt fit on shifted coords (B^2 + C^2 - 4AD = 1 gradient constraint prevents partial-arc shrinkage bias)
  let mxx = 0, mxy = 0, myy = 0, mxz = 0, myz = 0, mzz = 0;
  for (const [px, py] of pts) {
    const x = px - mx, y = py - my, z = x * x + y * y;
    mxx += x * x; mxy += x * y; myy += y * y;
    mxz += x * z; myz += y * z; mzz += z * z;
  }
  const sxx = mxx, sxy = mxy, syy = myy, sxz = mxz, syz = myz;
  mxx /= n; mxy /= n; myy /= n; mxz /= n; myz /= n; mzz /= n;

  let cx = NaN, cy = NaN, radius = NaN;
  const mz = mxx + myy;
  const covXY = mxx * myy - mxy * mxy;
  const varZ = mzz - mz * mz;
  const a2 = 4 * covXY - 3 * mz * mz - mzz;
  const a1 = varZ * mz + 4 * covXY * mz - mxz * mxz - myz * myz;
  const a0 = mxz * (mxz * myy - myz * mxy) + myz * (myz * mxx - mxz * mxy) - varZ * covXY;
  let eta = 0;
  for (let it = 0; it < 20; it++) {
    const yVal = a0 + eta * (a1 + eta * (a2 + 4 * eta * eta));
    const dy = a1 + eta * (2 * a2 + 16 * eta * eta);
    if (Math.abs(dy) < 1e-18) break;
    const next = eta - yVal / dy;
    if (!Number.isFinite(next)) break;
    if (Math.abs(next - eta) < 1e-12) { eta = next < 0 ? 0 : next; break; }
    eta = next < 0 ? 0 : next;
  }
  const detPratt = eta * eta - eta * mz + covXY;
  if (Math.abs(detPratt) > 1e-14) {
    const xLoc = (mxz * (myy - eta) - myz * mxy) / (2 * detPratt);
    const yLoc = (myz * (mxx - eta) - mxz * mxy) / (2 * detPratt);
    const rPratt = Math.sqrt(Math.max(0, xLoc * xLoc + yLoc * yLoc + mz + 2 * eta));
    if (rPratt > 1e-6 && Number.isFinite(rPratt)) {
      cx = mx + xLoc;
      cy = my + yLoc;
      radius = rPratt;
    }
  }

  // Fallback to algebraic Kasa if Pratt pencil was nearly collinear
  if (!Number.isFinite(radius) || !(radius > 1e-6)) {
    const sol = solveLinear([[2 * sxx, 2 * sxy], [2 * sxy, 2 * syy]], [sxz, syz]);
    if (!sol) return null;
    cx = mx + sol[0];
    cy = my + sol[1];
    let r2 = 0;
    for (const [px, py] of pts) r2 += (px - cx) ** 2 + (py - cy) ** 2;
    radius = Math.sqrt(r2 / n);
    if (!(radius > 1e-6 && Number.isFinite(radius))) return null;
  }

  // Gauss-Newton refinement minimizing sum (dist_i - R)^2
  for (let iter = 0; iter < 15; iter++) {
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
    const delta = solveLinear(H, g);
    if (!delta) break;
    cx += delta[0]; cy += delta[1]; radius += delta[2];
    if (!(radius > 1e-6 && Number.isFinite(radius))) return null;
    if (Math.hypot(delta[0], delta[1], delta[2]) < 1e-13) break;
  }
  return { cx, cy, radius };
}

// ---- Exact Analytic Geometry Projection & NURBS Builders -----------------------------------------

export function surfaceDistanceAndNormal(m: RegionModel, p: Point): { d: number; n: Point } | null {
  if (m.kind === 'plane') {
    return { d: dot(sub(p, m.origin), m.normal), n: m.normal };
  }
  if (m.kind === 'sphere') {
    const v = sub(p, m.center), l = len(v);
    if (l < 1e-12) return null;
    return { d: l - m.radius, n: scale(v, 1 / l) };
  }
  if (m.kind === 'cylinder') {
    const q = sub(p, m.origin), h = dot(q, m.axis), rVec = sub(q, scale(m.axis, h)), l = len(rVec);
    if (l < 1e-12) return null;
    return { d: l - m.radius, n: scale(rVec, 1 / l) };
  }
  if (m.kind === 'cone') {
    const q = sub(p, m.apex), h = dot(q, m.axis), rVec = sub(q, scale(m.axis, h)), l = len(rVec);
    if (l < 1e-12) return { d: 0, n: m.axis };
    const ca = Math.cos(m.halfAngle), sa = Math.sin(m.halfAngle);
    return { d: l * ca - h * sa, n: unit(sub(scale(rVec, ca / l), scale(m.axis, sa))) };
  }
  return null;
}

/** Damped Gauss-Newton projection onto intersection of all incident analytic surfaces. */
export function projectCornerToAnalytic(raw: Point, models: readonly RegionModel[], maxMove: number): Point {
  const analytic = models.filter(m => m.kind !== 'facets');
  if (!analytic.length || analytic.length !== models.length) return raw;
  const maxSurfaceDist = (pt: Point) => {
    let w = 0;
    for (const m of analytic) {
      const dn = surfaceDistanceAndNormal(m, pt);
      if (dn && Math.abs(dn.d) > w) w = Math.abs(dn.d);
    }
    return w;
  };
  const rawWorst = maxSurfaceDist(raw);
  let p = raw;
  for (let iter = 0; iter < 15; iter++) {
    const JtJ = [[1e-10, 0, 0], [0, 1e-10, 0], [0, 0, 1e-10]];
    const Jtd = [0, 0, 0];
    let maxD = 0;
    for (const m of analytic) {
      const dn = surfaceDistanceAndNormal(m, p);
      if (!dn) continue;
      if (Math.abs(dn.d) > maxD) maxD = Math.abs(dn.d);
      for (let i = 0; i < 3; i++) {
        Jtd[i] -= dn.n[i] * dn.d;
        for (let j = 0; j < 3; j++) JtJ[i][j] += dn.n[i] * dn.n[j];
      }
    }
    if (maxD < 1e-13) break;
    const step = solveLinear(JtJ, Jtd);
    if (!step) break;
    p = [p[0] + step[0], p[1] + step[1], p[2] + step[2]];
    if (len(step) < 1e-13) break;
  }
  const projWorst = maxSurfaceDist(p);
  return dist(p, raw) <= maxMove && projWorst <= rawWorst + 1e-9 ? p : raw;
}

/** Unit circle arc from 0 through `sweep` (<= 2*pi) using rational quadratic segments <= 90 deg. */
export function unitArc(sweep: number): { pts: [number, number][]; w: number[]; knots: number[] } {
  const spans = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-12));
  const dt = sweep / spans, wm = Math.cos(dt / 2);
  const pts: [number, number][] = [[1, 0]], w = [1], knots = [0, 0, 0];
  for (let s = 0; s < spans; s++) {
    const a = dt * (s + 0.5), b = dt * (s + 1);
    pts.push([Math.cos(a) / wm, Math.sin(a) / wm], [Math.cos(b), Math.sin(b)]);
    w.push(wm, 1);
    if (s < spans - 1) knots.push((s + 1) / spans, (s + 1) / spans);
  }
  knots.push(1, 1, 1);
  return { pts, w, knots };
}

export function circularArcCurve3(
  id: string,
  center: Point,
  u: Point,
  v: Point,
  radius: number,
  a0: number,
  sweep: number,
): Curve {
  const arc = unitArc(sweep);
  const c0 = Math.cos(a0), s0 = Math.sin(a0);
  const cps = arc.pts.map(([x, y]): Point => {
    const X = x * c0 - y * s0, Y = x * s0 + y * c0;
    return add(center, add(scale(u, radius * X), scale(v, radius * Y)));
  });
  return { kind: 'curve', id, degree: 2, knots: arc.knots, controlPoints: cps, weights: arc.w };
}

export function polylineCurve3(id: string, pts: readonly Point[]): Curve {
  if (pts.length <= 2) return lineCurve(id, pts[0], pts[pts.length - 1]);
  const n = pts.length - 1;
  const knots = [0, 0];
  for (let i = 1; i < n; i++) knots.push(i / n);
  knots.push(1, 1);
  return { kind: 'curve', id, degree: 1, knots, controlPoints: pts.map(p => [...p] as Point), weights: pts.map(() => 1) };
}

export function interpBsplineCurve3(id: string, pts: readonly Point[]): Curve {
  if (pts.length <= 2) return lineCurve(id, pts[0], pts[pts.length - 1]);
  if (pts.length === 3) {
    // Quadratic interpolation through midpoint at t = 0.5
    const p1: Point = [
      2 * pts[1][0] - 0.5 * (pts[0][0] + pts[2][0]),
      2 * pts[1][1] - 0.5 * (pts[0][1] + pts[2][1]),
      2 * pts[1][2] - 0.5 * (pts[0][2] + pts[2][2]),
    ];
    return { kind: 'curve', id, degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[...pts[0]], p1, [...pts[2]]], weights: [1, 1, 1] };
  }
  const n = pts.length - 1, deg = 3;
  const t = [0];
  let total = 0;
  for (let i = 1; i <= n; i++) { total += dist(pts[i], pts[i - 1]); t.push(total); }
  for (let i = 0; i <= n; i++) t[i] = total > 0 ? t[i] / total : i / n;
  t[n] = 1;
  const knots = [0, 0, 0, 0];
  for (let j = 1; j <= n - deg; j++) knots.push((t[j] + t[j + 1] + t[j + 2]) / 3);
  knots.push(1, 1, 1, 1);

  const basis = (u: number): number[] => {
    const span = (() => {
      if (u >= knots[n + 1]) return n;
      if (u <= knots[deg]) return deg;
      let lo = deg, hi = n + 1, mid = (lo + hi) >> 1;
      while (u < knots[mid] || u >= knots[mid + 1]) { if (u < knots[mid]) hi = mid; else lo = mid; mid = (lo + hi) >> 1; }
      return mid;
    })();
    const N = [1], left: number[] = [], right: number[] = [];
    for (let j = 1; j <= deg; j++) {
      left[j] = u - knots[span + 1 - j]; right[j] = knots[span + j] - u;
      let saved = 0;
      for (let r = 0; r < j; r++) {
        const d = right[r + 1] + left[j - r], tmp = d === 0 ? 0 : N[r] / d;
        N[r] = saved + right[r + 1] * tmp;
        saved = left[j - r] * tmp;
      }
      N[j] = saved;
    }
    const row = new Array<number>(n + 1).fill(0);
    for (let k = 0; k <= deg; k++) row[span - deg + k] = N[k];
    return row;
  };
  const A = t.map(u => basis(u));
  const rx = solveLinear(A, pts.map(p => p[0]));
  const ry = solveLinear(A, pts.map(p => p[1]));
  const rz = solveLinear(A, pts.map(p => p[2]));
  if (!rx || !ry || !rz) return polylineCurve3(id, pts);
  const cps: Point[] = rx.map((x, i) => [x, ry[i], rz[i]]);
  cps[0] = [...pts[0]];
  cps[cps.length - 1] = [...pts[pts.length - 1]];
  return { kind: 'curve', id, degree: deg, knots, controlPoints: cps, weights: cps.map(() => 1) };
}

export function buildPlaneSurface(id: string, m: PlaneModel, pts: readonly Point[]): Surface {
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const p of pts) {
    const q = sub(p, m.origin), u = dot(q, m.uAxis), v = dot(q, m.vAxis);
    if (u < uMin) uMin = u; if (u > uMax) uMax = u;
    if (v < vMin) vMin = v; if (v > vMax) vMax = v;
  }
  const pad = Math.max(1, 0.1 * Math.max(uMax - uMin, vMax - vMin));
  uMin -= pad; uMax += pad; vMin -= pad; vMax += pad;
  const pt = (u: number, v: number): Point => add(m.origin, add(scale(m.uAxis, u), scale(m.vAxis, v)));
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [[pt(uMin, vMin), pt(uMin, vMax)], [pt(uMax, vMin), pt(uMax, vMax)]],
    weights: [[1, 1], [1, 1]],
  };
}

export function buildCylinderSurface(
  id: string,
  m: CylinderModel,
  U: Point,
  V: Point,
  phi0: number,
  phi1: number,
  hMin: number,
  hMax: number,
): Surface {
  const pad = Math.max(0.5, 0.05 * (hMax - hMin));
  const ha = hMin - pad, hb = hMax + pad;
  const arc = unitArc(phi1 - phi0), c0 = Math.cos(phi0), s0 = Math.sin(phi0);
  const controlPoints = arc.pts.map(([x, y]) => {
    const X = x * c0 - y * s0, Y = x * s0 + y * c0;
    const rad = add(scale(U, m.radius * X), scale(V, m.radius * Y));
    return [add(add(m.origin, scale(m.axis, ha)), rad), add(add(m.origin, scale(m.axis, hb)), rad)];
  });
  return {
    kind: 'surface',
    id,
    degreeU: 2,
    degreeV: 1,
    knotsU: arc.knots,
    knotsV: [0, 0, 1, 1],
    controlPoints,
    weights: arc.w.map(wa => [wa, wa]),
  };
}

export function buildConeSurface(
  id: string,
  m: ConeModel,
  U: Point,
  V: Point,
  phi0: number,
  phi1: number,
  hMin: number,
  hMax: number,
): Surface {
  const tanA = Math.tan(m.halfAngle);
  const ha = hMin <= 1e-6 ? 0 : Math.max(0, hMin - 0.05 * (hMax - hMin));
  const hb = hMax + Math.max(0.5, 0.05 * (hMax - hMin));
  const ra = ha * tanA, rb = hb * tanA;
  const arc = unitArc(phi1 - phi0), c0 = Math.cos(phi0), s0 = Math.sin(phi0);
  const controlPoints = arc.pts.map(([x, y]) => {
    const X = x * c0 - y * s0, Y = x * s0 + y * c0;
    const dir = add(scale(U, X), scale(V, Y));
    return [add(add(m.apex, scale(m.axis, ha)), scale(dir, ra)), add(add(m.apex, scale(m.axis, hb)), scale(dir, rb))];
  });
  return {
    kind: 'surface',
    id,
    degreeU: 2,
    degreeV: 1,
    knotsU: arc.knots,
    knotsV: [0, 0, 1, 1],
    controlPoints,
    weights: arc.w.map(wa => [wa, wa]),
  };
}

export function buildSphereSurface(
  id: string,
  m: SphereModel,
  U: Point,
  V: Point,
  axis: Point,
  phi0: number,
  phi1: number,
  theta0: number,
  theta1: number,
): Surface {
  const az = unitArc(phi1 - phi0), ca0 = Math.cos(phi0), sa0 = Math.sin(phi0);
  const lat = unitArc(theta1 - theta0), ct0 = Math.cos(theta0), st0 = Math.sin(theta0);
  const controlPoints = az.pts.map(([ax, ay]) => {
    const X = ax * ca0 - ay * sa0, Y = ax * sa0 + ay * ca0;
    const dir = add(scale(U, X), scale(V, Y));
    return lat.pts.map(([lx, ly]): Point => {
      const cosT = lx * ct0 - ly * st0, sinT = lx * st0 + ly * ct0;
      // Note: latitude angle from -pi/2 (south pole) to +pi/2 (north pole): radius = R*cosT, height = R*sinT
      return add(m.center, add(scale(axis, m.radius * sinT), scale(dir, m.radius * cosT)));
    });
  });
  return {
    kind: 'surface',
    id,
    degreeU: 2,
    degreeV: 2,
    knotsU: az.knots,
    knotsV: lat.knots,
    controlPoints,
    weights: az.w.map(wa => lat.w.map(wl => wa * wl)),
  };
}

// ---- Topology Extraction, Periodic Splitting, & Watertight B-rep Assembly -----------------------

export interface GraphVertex {
  readonly id: string;
  point: Point;
  readonly meshV?: number;
}

export interface GraphEdge {
  readonly id: string;
  v0: string;
  v1: string;
  curve: Curve;
  tolerance: number;
}

export interface GraphLoopRef {
  kind: 'outer' | 'inner';
  uses: { edge: string; sense: 'forward' | 'reversed' }[];
}

export interface GraphFace {
  readonly id: string;
  readonly name: string;
  readonly surface: Surface | FacetPatch;
  readonly sense: 'forward' | 'reversed';
  readonly analytic?: AnalyticSurfaceDescriptor;
  readonly loops: GraphLoopRef[];
}

export function descriptorOf(m: RegionModel): AnalyticSurfaceDescriptor | undefined {
  if (m.kind === 'plane') return analyticPlane(m.origin, m.normal, m.uAxis, m.vAxis);
  if (m.kind === 'cylinder') return analyticCylinder(m.origin, m.axis, m.radius, m.outward);
  if (m.kind === 'cone') return analyticCone(m.baseOrigin, m.axis, m.minRadius, m.halfAngle, m.outward);
  if (m.kind === 'sphere') return analyticSphere(m.center, m.radius, m.outward);
  return undefined;
}

/** Invert an analytic descriptor's outward sense for inward-oriented void cavity shells (#3644). */
export function invertDescriptor(desc: AnalyticSurfaceDescriptor | undefined): AnalyticSurfaceDescriptor | undefined {
  if (!desc) return undefined;
  if (desc.kind === 'plane') {
    return analyticPlane(
      desc.origin,
      scale(desc.normal, -1),
      desc.xAxis,
      desc.yAxis ? scale(desc.yAxis, -1) : undefined,
    );
  }
  if (desc.kind === 'cylinder') return analyticCylinder(desc.origin, desc.axis, desc.radius, desc.outward === 1 ? -1 : 1);
  if (desc.kind === 'cone') return analyticCone(desc.origin, desc.axis, desc.radius, desc.halfAngle, desc.outward === 1 ? -1 : 1);
  if (desc.kind === 'sphere') return analyticSphere(desc.center, desc.radius, desc.outward === 1 ? -1 : 1);
  return desc;
}

/** Merge multiple component B-reps into one B-rep document, attaching void shells onto their parent outer body (#3644). */
export function combineBreps(id: string, comps: readonly Brep[], meta: readonly TriMesh[]): Brep {
  if (comps.length === 1) return comps[0];

  const extractShellInputs = (b: Brep) => {
    const loopsById = new Map(b.loops.map(l => [l.id, l]));
    const coedgesById = new Map(b.coedges.map(c => [c.id, c]));
    return b.bodies.flatMap(body => body.shells.map(sid => {
      const s = b.shells.find(sh => sh.id === sid)!;
      return {
        id: s.id,
        closed: s.closed,
        faces: s.faces.map(fid => {
          const f = b.faces.find(fa => fa.id === fid)!;
          return {
            id: f.id,
            name: f.name,
            surface: f.surface,
            sense: f.sense,
            ...(f.analytic ? { analytic: f.analytic } : {}),
            loops: f.loops.map(lid => {
              const l = loopsById.get(lid)!;
              return {
                kind: l.kind,
                uses: l.coedges.map(cid => {
                  const c = coedgesById.get(cid)!;
                  return { edge: c.edge, sense: c.sense };
                }),
              };
            }),
          };
        }),
      };
    }));
  };

  const childVoidsByParent = new Map<number, number[]>();
  for (let i = 0; i < meta.length; i++) {
    const parentIdx = meta[i].parentOuterIndex;
    if (meta[i].isVoid && parentIdx !== null && parentIdx >= 0 && parentIdx < comps.length && !meta[parentIdx].isVoid) {
      const list = childVoidsByParent.get(parentIdx);
      if (list) list.push(i); else childVoidsByParent.set(parentIdx, [i]);
    }
  }

  const bodies: { id: string; kind: 'solid' | 'sheet' | 'general'; shells: ReturnType<typeof extractShellInputs> }[] = [];
  for (let i = 0; i < comps.length; i++) {
    const parentIdx = meta[i].parentOuterIndex;
    if (meta[i].isVoid && parentIdx !== null && parentIdx >= 0 && parentIdx < comps.length && !meta[parentIdx].isVoid) {
      continue;
    }
    const b = comps[i];
    const voidIndices = childVoidsByParent.get(i) ?? [];
    const primaryBody = b.bodies[0];
    const combinedShells = [
      ...extractShellInputs(b),
      ...voidIndices.flatMap(vi => extractShellInputs(comps[vi])),
    ];
    bodies.push({
      id: primaryBody?.id ?? `${id}_p${i}_body`,
      kind: primaryBody?.kind ?? 'solid',
      shells: combinedShells,
    });
  }

  return buildBrep({
    source: { family: 'convert-mesh-to-cad', id },
    vertices: comps.flatMap(b => b.vertices),
    edges: comps.flatMap(b => b.edges),
    bodies,
  });
}
