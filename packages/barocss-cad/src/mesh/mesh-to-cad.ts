// Mesh-to-CAD Analytic Recognition (convert-mesh-to-cad): segments closed triangle meshes via
// normal clustering and least-squares fitting into planar, cylindrical, conical, and spherical
// analytic B-rep faces (preserving unrecognized freeform regions as FacetPatch when mixed) and
// stitches periodic-split watertight NURBS topology passing `checkBrep(..., { strict: true })`.
import { add, cross, dist, dot, len, scale, sub, unit } from '../core/vec3.js';
import { evaluateCurve, curveDomain } from '../core/math.js';
import { kernelDiagnosticOf, type KernelDiagnostic } from '../core/barocss-error.js';
import type { Curve, FacetPatch, Point, Surface } from '../types.js';
import {
  analyticCone, analyticCylinder, analyticPlane, analyticSphere,
  type AnalyticSurfaceDescriptor,
} from '../brep/analytic-descriptor.js';
import { canonicalFrame } from '../brep/analytic-surface.js';
import {
  BrepError, buildBrep, checkBrep, lineCurve, loopVectorArea, surfaceNormalAtCentre,
  type Brep, type BrepFaceInput, type BrepLoopInput,
} from '../brep/brep-core.js';
import { attachOperationLineage } from '../brep/brep-lineage.js';
import { brepSignedVolumeFast, brepSurfaceArea } from '../brep/solid-mass.js';
import { facetVectorArea, boundsOf } from './facet-patch.js';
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

interface PlaneModel {
  readonly kind: 'plane';
  readonly origin: Point;
  readonly normal: Point; // outward unit normal
  readonly uAxis: Point;
  readonly vAxis: Point;
}

interface CylinderModel {
  readonly kind: 'cylinder';
  readonly origin: Point;
  readonly axis: Point; // unit vector
  readonly radius: number;
  readonly outward: 1 | -1;
}

interface ConeModel {
  readonly kind: 'cone';
  readonly apex: Point;
  readonly axis: Point; // unit vector from apex toward cone body
  readonly halfAngle: number; // radians in (0, pi/2)
  readonly baseOrigin: Point; // lowest-radius point on boundary
  readonly minRadius: number;
  readonly outward: 1 | -1;
}

interface SphereModel {
  readonly kind: 'sphere';
  readonly center: Point;
  readonly radius: number;
  readonly outward: 1 | -1;
}

interface FacetModel {
  readonly kind: 'facets';
}

type RegionModel = PlaneModel | CylinderModel | ConeModel | SphereModel | FacetModel;

interface TriMesh {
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
}

interface RegionInfo {
  readonly id: number;
  tris: number[];
  model: RegionModel;
  maxErr: number;
  rmsErr: number;
  readonly fromUnrecognizedFacets?: boolean;
}

const TAU = 2 * Math.PI;
const CONTAINMENT_RAY_DIRS: readonly (readonly [number, number, number])[] = Object.freeze([
  Object.freeze([0.9731, 0.1943, 0.1237] as const),
  Object.freeze([0.2113, 0.9417, 0.2619] as const),
  Object.freeze([-0.3171, 0.2739, 0.9081] as const),
]);
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const normalizeAngle = (a: number) => {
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
function extractInputSoup(input: MeshToCadInput): { positions: Float64Array; indices: Uint32Array | null } {
  return extractMeshTriangles(input, 'convertMeshToCad', { tessellateAnalytic: false });
}

/** Weld coincident vertices, remove degenerate triangles, validate watertightness & self-intersections, and orient closed shells consistently outward. */
function preprocessMesh(
  rawPos: Float64Array,
  rawIdx: Uint32Array | null,
  weldOpt?: number,
  checkSelfIntersections = true,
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
    if (checkSelfIntersections) {
      const si = selfIntersections(posArr, tris);
      if (si.count > 0) {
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
            },
          },
        );
      }
    }
    const cExtent = Math.max(1e-3, cMaxX - cMinX, cMaxY - cMinY, cMaxZ - cMinZ);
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
      scaleMM: Math.max(1e-3, cDiag),
      extentMM: cExtent,
      volumeMM3: absVol,
      areaMM2: areaSum,
      bbox,
      samplePt,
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
    };
  });
}

// ---- Dense Linear Solver & Eigen Helpers ---------------------------------------------------------

/** Exact 3x3 symmetric Jacobi eigensolver returning eigenvalues + eigenvectors (row-major columns in 9-array). */
function symmetricEigen3(M: ArrayLike<number>): { values: [number, number, number]; vectors: Float64Array } {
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
function solveLinear(A: number[][], b: number[]): number[] | null {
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
interface TriGeom {
  readonly areas: Float64Array;
  readonly normals: Float64Array; // 3 * T
  readonly centroids: Float64Array; // 3 * T
  readonly neighbors: Int32Array; // 3 * T (edge 0=ab, 1=bc, 2=ca opposite tri index)
}

function buildTriGeom(mesh: TriMesh): TriGeom {
  const { positions: P, tris: I, triCount: T } = mesh;
  const areas = new Float64Array(T);
  const normals = new Float64Array(3 * T);
  const centroids = new Float64Array(3 * T);
  const neighbors = new Int32Array(3 * T).fill(-1);
  const edgeMap = new Map<string, { t: number; slot: number }>();

  for (let t = 0; t < T; t++) {
    const a = I[3 * t], b = I[3 * t + 1], c = I[3 * t + 2];
    const ax = P[3 * a], ay = P[3 * a + 1], az = P[3 * a + 2];
    const bx = P[3 * b], by = P[3 * b + 1], bz = P[3 * b + 2];
    const cx = P[3 * c], cy = P[3 * c + 1], cz = P[3 * c + 2];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const area2 = Math.hypot(nx, ny, nz) || 1;
    areas[t] = 0.5 * area2;
    normals[3 * t] = nx / area2;
    normals[3 * t + 1] = ny / area2;
    normals[3 * t + 2] = nz / area2;
    centroids[3 * t] = (ax + bx + cx) / 3;
    centroids[3 * t + 1] = (ay + by + cy) / 3;
    centroids[3 * t + 2] = (az + bz + cz) / 3;

    const edges: [number, number][] = [[a, b], [b, c], [c, a]];
    for (let slot = 0; slot < 3; slot++) {
      const [u, v] = edges[slot];
      const key = u < v ? `${u}:${v}` : `${v}:${u}`;
      const prev = edgeMap.get(key);
      if (prev) {
        neighbors[3 * t + slot] = prev.t;
        neighbors[3 * prev.t + prev.slot] = t;
      } else {
        edgeMap.set(key, { t, slot });
      }
    }
  }
  return { areas, normals, centroids, neighbors };
}

/** Unique vertex coordinates for a subset of triangles. */
function uniqueVerticesOf(mesh: TriMesh, tris: readonly number[]): Point[] {
  const seen = new Set<number>();
  const out: Point[] = [];
  const { positions: P, tris: I } = mesh;
  for (const t of tris) {
    for (let k = 0; k < 3; k++) {
      const v = I[3 * t + k];
      if (seen.has(v)) continue;
      seen.add(v);
      out.push([P[3 * v], P[3 * v + 1], P[3 * v + 2]]);
    }
  }
  return out;
}

// ---- Least-Squares Analytic Primitive Fitters ----------------------------------------------------

interface FitOutcome<M extends RegionModel> {
  readonly model: M;
  readonly maxErr: number;
  readonly rmsErr: number;
  readonly normalRmsErr: number;
}

function evalPlaneFit(
  mesh: TriMesh,
  geom: TriGeom,
  tris: readonly number[],
  verts: readonly Point[],
): FitOutcome<PlaneModel> | null {
  if (verts.length < 3) return null;
  let cx = 0, cy = 0, cz = 0;
  for (const p of verts) { cx += p[0]; cy += p[1]; cz += p[2]; }
  cx /= verts.length; cy /= verts.length; cz /= verts.length;

  // Area-weighted average normal
  let avgX = 0, avgY = 0, avgZ = 0;
  for (const t of tris) {
    const a = geom.areas[t];
    avgX += a * geom.normals[3 * t];
    avgY += a * geom.normals[3 * t + 1];
    avgZ += a * geom.normals[3 * t + 2];
  }
  const cov = new Float64Array(9);
  for (const p of verts) {
    const dx = p[0] - cx, dy = p[1] - cy, dz = p[2] - cz;
    cov[0] += dx * dx; cov[1] += dx * dy; cov[2] += dx * dz;
    cov[4] += dy * dy; cov[5] += dy * dz; cov[8] += dz * dz;
  }
  cov[3] = cov[1]; cov[6] = cov[2]; cov[7] = cov[5];
  const { values, vectors } = symmetricEigen3(cov);
  // Pick smallest eigenvalue direction
  let minIdx = 0;
  if (values[1] < values[minIdx]) minIdx = 1;
  if (values[2] < values[minIdx]) minIdx = 2;
  let normal: Point = unit([vectors[3 * minIdx], vectors[3 * minIdx + 1], vectors[3 * minIdx + 2]]);
  if (dot(normal, [avgX, avgY, avgZ]) < 0) normal = scale(normal, -1);

  let maxErr = 0, sumSq = 0;
  const origin: Point = [cx, cy, cz];
  for (const p of verts) {
    const d = Math.abs(dot(sub(p, origin), normal));
    if (d > maxErr) maxErr = d;
    sumSq += d * d;
  }
  const { e1, e2 } = canonicalFrame(normal);
  return {
    model: { kind: 'plane', origin, normal, uAxis: e1, vAxis: e2 },
    maxErr,
    rmsErr: Math.sqrt(sumSq / verts.length),
    normalRmsErr: 0,
  };
}

/** 2D algebraic Kasa + Gauss-Newton geometric circle fit. */
function fitCircle2D(pts: readonly [number, number][]): { cx: number; cy: number; radius: number } | null {
  const n = pts.length;
  if (n < 3) return null;
  let mx = 0, my = 0;
  for (const [x, y] of pts) { mx += x; my += y; }
  mx /= n; my /= n;

  // Algebraic Kasa fit on shifted coords
  let sxx = 0, sxy = 0, syy = 0, sxz = 0, syz = 0;
  for (const [px, py] of pts) {
    const x = px - mx, y = py - my, z = x * x + y * y;
    sxx += x * x; sxy += x * y; syy += y * y;
    sxz += x * z; syz += y * z;
  }
  const sol = solveLinear([[2 * sxx, 2 * sxy], [2 * sxy, 2 * syy]], [sxz, syz]);
  if (!sol) return null;
  let cx = mx + sol[0], cy = my + sol[1];
  let r2 = 0;
  for (const [px, py] of pts) r2 += (px - cx) ** 2 + (py - cy) ** 2;
  let radius = Math.sqrt(r2 / n);
  if (!(radius > 1e-6 && Number.isFinite(radius))) return null;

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

function fitSphere(
  mesh: TriMesh,
  geom: TriGeom,
  tris: readonly number[],
  verts: readonly Point[],
): FitOutcome<SphereModel> | null {
  if (verts.length < 5) return null;
  let mx = 0, my = 0, mz = 0;
  for (const p of verts) { mx += p[0]; my += p[1]; mz += p[2]; }
  mx /= verts.length; my /= verts.length; mz /= verts.length;

  const A = Array.from({ length: 4 }, () => [0, 0, 0, 0]);
  const b = [0, 0, 0, 0];
  for (const p of verts) {
    const row = [2 * (p[0] - mx), 2 * (p[1] - my), 2 * (p[2] - mz), 1];
    const y = (p[0] - mx) ** 2 + (p[1] - my) ** 2 + (p[2] - mz) ** 2;
    for (let i = 0; i < 4; i++) {
      b[i] += row[i] * y;
      for (let j = 0; j < 4; j++) A[i][j] += row[i] * row[j];
    }
  }
  const init = solveLinear(A, b);
  if (!init) return null;
  let center: Point = [mx + init[0], my + init[1], mz + init[2]];
  const r2 = init[0] ** 2 + init[1] ** 2 + init[2] ** 2 + init[3];
  if (!(r2 > 1e-10)) return null;
  let radius = Math.sqrt(r2);

  // Gauss-Newton refinement
  for (let iter = 0; iter < 15; iter++) {
    const H = Array.from({ length: 4 }, (_, i) => Array.from({ length: 4 }, (__, j) => i === j ? 1e-12 : 0));
    const g = [0, 0, 0, 0];
    for (const p of verts) {
      const dx = p[0] - center[0], dy = p[1] - center[1], dz = p[2] - center[2];
      const d = Math.hypot(dx, dy, dz);
      if (d < 1e-12) continue;
      const err = d - radius;
      const J = [-dx / d, -dy / d, -dz / d, -1];
      for (let i = 0; i < 4; i++) {
        g[i] -= J[i] * err;
        for (let j = i; j < 4; j++) H[i][j] += J[i] * J[j];
      }
    }
    for (let i = 0; i < 4; i++) for (let j = 0; j < i; j++) H[i][j] = H[j][i];
    const delta = solveLinear(H, g);
    if (!delta) break;
    center = [center[0] + delta[0], center[1] + delta[1], center[2] + delta[2]];
    radius += delta[3];
    if (!(radius > 1e-5)) return null;
    if (Math.hypot(delta[0], delta[1], delta[2], delta[3]) < 1e-13) break;
  }

  let maxErr = 0, sumSq = 0;
  for (const p of verts) {
    const err = Math.abs(dist(p, center) - radius);
    if (err > maxErr) maxErr = err;
    sumSq += err * err;
  }
  // Normal vote & agreement check
  let vote = 0, areaAlign = 0, areaTot = 0, normSinSq = 0;
  for (const t of tris) {
    const a = geom.areas[t];
    areaTot += a;
    const n: Point = [geom.normals[3 * t], geom.normals[3 * t + 1], geom.normals[3 * t + 2]];
    const c: Point = [geom.centroids[3 * t], geom.centroids[3 * t + 1], geom.centroids[3 * t + 2]];
    const rad = unit(sub(c, center));
    const d = dot(n, rad);
    vote += a * d;
    areaAlign += a * Math.abs(d);
    normSinSq += a * Math.max(0, 1 - d * d);
  }
  const normalRmsErr = areaTot > 0 ? Math.sqrt(normSinSq / areaTot) : 1;
  if (areaTot > 0 && (areaAlign / areaTot < 0.85 || normalRmsErr > 0.35)) return null;
  const outward: 1 | -1 = vote >= 0 ? 1 : -1;
  return {
    model: { kind: 'sphere', center, radius, outward },
    maxErr,
    rmsErr: Math.sqrt(sumSq / verts.length),
    normalRmsErr,
  };
}

function fitCylinderWithAxis(
  mesh: TriMesh,
  geom: TriGeom,
  tris: readonly number[],
  verts: readonly Point[],
  initAxis: Point,
): FitOutcome<CylinderModel> | null {
  let axis = unit(initAxis);
  const { e1: U0, e2: V0 } = canonicalFrame(axis);
  const pts2: [number, number][] = verts.map(p => [dot(p, U0), dot(p, V0)]);
  const circ = fitCircle2D(pts2);
  if (!circ || circ.radius < 1e-4) return null;

  let mAxis = 0;
  for (const p of verts) mAxis += dot(p, axis);
  mAxis /= verts.length;
  let origin: Point = add(scale(axis, mAxis), add(scale(U0, circ.cx), scale(V0, circ.cy)));
  let radius = circ.radius;

  // 5-DOF Levenberg-Marquardt: [dO_u, dO_v, dA_u, dA_v, dR]
  let lambda = 1e-9;
  const evalRss = (o: Point, a: Point, r: number) => {
    let ss = 0;
    for (const v of verts) {
      const p = sub(v, o);
      const q = sub(p, scale(a, dot(p, a)));
      const e = len(q) - r;
      ss += e * e;
    }
    return ss;
  };
  let bestRss = evalRss(origin, axis, radius);

  for (let iter = 0; iter < 20; iter++) {
    const { e1: U, e2: V } = canonicalFrame(axis);
    const diag = lambda;
    const H = Array.from({ length: 5 }, (_, i) => Array.from({ length: 5 }, (__, j) => i === j ? diag : 0));
    const g = [0, 0, 0, 0, 0];
    for (const v of verts) {
      const p = sub(v, origin);
      const h = dot(p, axis);
      const q = sub(p, scale(axis, h));
      const d = len(q);
      if (d < 1e-12) continue;
      const err = d - radius;
      const qu = dot(q, U) / d, qv = dot(q, V) / d;
      const J = [-qu, -qv, -h * qu, -h * qv, -1];
      for (let i = 0; i < 5; i++) {
        g[i] -= J[i] * err;
        for (let j = i; j < 5; j++) H[i][j] += J[i] * J[j];
      }
    }
    for (let i = 0; i < 5; i++) for (let j = 0; j < i; j++) H[i][j] = H[j][i];
    const step = solveLinear(H, g);
    if (!step) { lambda *= 10; continue; }
    const stepNorm = Math.hypot(...step);
    const candAxis = unit(add(axis, add(scale(U, step[2]), scale(V, step[3]))));
    let candOrigin = add(origin, add(scale(U, step[0]), scale(V, step[1])));
    const candRadius = radius + step[4];
    if (!(candRadius > 1e-4 && Number.isFinite(candRadius))) { lambda *= 10; continue; }
    // Re-center origin axially at mean projection
    let meanH = 0;
    for (const v of verts) meanH += dot(sub(v, candOrigin), candAxis);
    meanH /= verts.length;
    candOrigin = add(candOrigin, scale(candAxis, meanH));
    const rss = evalRss(candOrigin, candAxis, candRadius);
    if (rss <= bestRss + 1e-18) {
      origin = candOrigin;
      axis = candAxis;
      radius = candRadius;
      bestRss = rss;
      lambda = Math.max(1e-12, lambda * 0.3);
      if (stepNorm < 1e-12) break;
    } else {
      lambda *= 10;
    }
  }

  let maxErr = 0;
  for (const v of verts) {
    const p = sub(v, origin);
    const q = sub(p, scale(axis, dot(p, axis)));
    const err = Math.abs(len(q) - radius);
    if (err > maxErr) maxErr = err;
  }

  // Normal alignment & outward vote
  let vote = 0, align = 0, areaTot = 0, normSinSq = 0;
  for (const t of tris) {
    const a = geom.areas[t];
    areaTot += a;
    const n: Point = [geom.normals[3 * t], geom.normals[3 * t + 1], geom.normals[3 * t + 2]];
    const c: Point = [geom.centroids[3 * t], geom.centroids[3 * t + 1], geom.centroids[3 * t + 2]];
    const p = sub(c, origin);
    const q = sub(p, scale(axis, dot(p, axis)));
    const ql = len(q);
    if (ql < 1e-12) continue;
    const rad = scale(q, 1 / ql);
    const d = dot(n, rad);
    vote += a * d;
    align += a * Math.abs(d);
    normSinSq += a * Math.max(0, 1 - d * d);
  }
  const normalRmsErr = areaTot > 0 ? Math.sqrt(normSinSq / areaTot) : 1;
  if (areaTot > 0 && (align / areaTot < 0.85 || normalRmsErr > 0.35)) return null;

  // Reject nearly-flat partial strips whose total angular span normal variation is negligible (< 4 deg)
  let nSpan = 0;
  const n0: Point = [geom.normals[3 * tris[0]], geom.normals[3 * tris[0] + 1], geom.normals[3 * tris[0] + 2]];
  for (const t of tris) {
    const d = clamp(dot(n0, [geom.normals[3 * t], geom.normals[3 * t + 1], geom.normals[3 * t + 2]]), -1, 1);
    const ang = Math.acos(d);
    if (ang > nSpan) nSpan = ang;
  }
  if (nSpan < 4 * Math.PI / 180) return null;

  return {
    model: { kind: 'cylinder', origin, axis, radius, outward: vote >= 0 ? 1 : -1 },
    maxErr,
    rmsErr: Math.sqrt(bestRss / verts.length),
    normalRmsErr,
  };
}

function fitCylinder(
  mesh: TriMesh,
  geom: TriGeom,
  tris: readonly number[],
  verts: readonly Point[],
): FitOutcome<CylinderModel> | null {
  if (tris.length < 4 || verts.length < 5) return null;
  const cov = new Float64Array(9);
  for (const t of tris) {
    const a = geom.areas[t];
    const nx = geom.normals[3 * t], ny = geom.normals[3 * t + 1], nz = geom.normals[3 * t + 2];
    cov[0] += a * nx * nx; cov[1] += a * nx * ny; cov[2] += a * nx * nz;
    cov[4] += a * ny * ny; cov[5] += a * ny * nz; cov[8] += a * nz * nz;
  }
  cov[3] = cov[1]; cov[6] = cov[2]; cov[7] = cov[5];
  const { values, vectors } = symmetricEigen3(cov);
  const order = [0, 1, 2].sort((i, j) => values[i] - values[j]);
  // Try smallest eigenvector (always try second-smallest only if very close eigenvalue ratio for noisy partial patches)
  const candidates: Point[] = [[vectors[3 * order[0]], vectors[3 * order[0] + 1], vectors[3 * order[0] + 2]]];
  if (values[order[1]] < values[order[0]] * 1.5 + 1e-6) {
    candidates.push([vectors[3 * order[1]], vectors[3 * order[1] + 1], vectors[3 * order[1] + 2]]);
  }
  let best: FitOutcome<CylinderModel> | null = null;
  for (const cand of candidates) {
    const fit = fitCylinderWithAxis(mesh, geom, tris, verts, cand);
    if (fit && (!best || fit.rmsErr < best.rmsErr)) best = fit;
  }
  return best;
}

function fitCone(
  mesh: TriMesh,
  geom: TriGeom,
  tris: readonly number[],
  verts: readonly Point[],
): FitOutcome<ConeModel> | null {
  if (tris.length < 6 || verts.length < 6) return null;
  let areaTot = 0, mnx = 0, mny = 0, mnz = 0;
  for (const t of tris) {
    const a = geom.areas[t];
    areaTot += a;
    mnx += a * geom.normals[3 * t];
    mny += a * geom.normals[3 * t + 1];
    mnz += a * geom.normals[3 * t + 2];
  }
  if (!(areaTot > 0)) return null;
  mnx /= areaTot; mny /= areaTot; mnz /= areaTot;

  // Cone normals lie on a circle around the cone axis => smallest eigenvector of shifted normal covariance
  const cov = new Float64Array(9);
  for (const t of tris) {
    const a = geom.areas[t];
    const nx = geom.normals[3 * t] - mnx, ny = geom.normals[3 * t + 1] - mny, nz = geom.normals[3 * t + 2] - mnz;
    cov[0] += a * nx * nx; cov[1] += a * nx * ny; cov[2] += a * nx * nz;
    cov[4] += a * ny * ny; cov[5] += a * ny * nz; cov[8] += a * nz * nz;
  }
  cov[3] = cov[1]; cov[6] = cov[2]; cov[7] = cov[5];
  const { values, vectors } = symmetricEigen3(cov);
  let minIdx = 0;
  if (values[1] < values[minIdx]) minIdx = 1;
  if (values[2] < values[minIdx]) minIdx = 2;
  let axis = unit([vectors[3 * minIdx], vectors[3 * minIdx + 1], vectors[3 * minIdx + 2]]);

  // Linear least-squares apex P from tangent planes n_t . (P - c_t) = 0
  const TA = [[1e-9, 0, 0], [0, 1e-9, 0], [0, 0, 1e-9]];
  const Tb = [0, 0, 0];
  for (const t of tris) {
    const a = geom.areas[t];
    const n: Point = [geom.normals[3 * t], geom.normals[3 * t + 1], geom.normals[3 * t + 2]];
    const c: Point = [geom.centroids[3 * t], geom.centroids[3 * t + 1], geom.centroids[3 * t + 2]];
    const nc = dot(n, c);
    for (let i = 0; i < 3; i++) {
      Tb[i] += a * nc * n[i];
      for (let j = 0; j < 3; j++) TA[i][j] += a * n[i] * n[j];
    }
  }
  const apexSol = solveLinear(TA, Tb);
  if (!apexSol) return null;
  let apex: Point = [apexSol[0], apexSol[1], apexSol[2]];

  let mv = [0, 0, 0] as Point;
  for (const v of verts) mv = [mv[0] + v[0], mv[1] + v[1], mv[2] + v[2]];
  mv = scale(mv, 1 / verts.length);
  if (dot(sub(mv, apex), axis) < 0) axis = scale(axis, -1);

  // Initial half-angle from vertices
  let numTan = 0, denTan = 0;
  for (const v of verts) {
    const p = sub(v, apex), h = dot(p, axis), q = sub(p, scale(axis, h)), r = len(q);
    numTan += r * h;
    denTan += h * h;
  }
  if (!(denTan > 1e-12)) return null;
  let halfAngle = Math.atan2(Math.abs(numTan), Math.abs(denTan));
  if (halfAngle < 0.5 * Math.PI / 180 || halfAngle > 88 * Math.PI / 180) return null;

  // 6-DOF LM refinement: [dPx, dPy, dPz, dAu, dAv, dAlpha]
  let lambda = 1e-9;
  const evalRss = (px: Point, ax: Point, al: number) => {
    const ca = Math.cos(al), sa = Math.sin(al);
    let ss = 0;
    for (const v of verts) {
      const p = sub(v, px), h = dot(p, ax), r = len(sub(p, scale(ax, h)));
      const e = r * ca - h * sa;
      ss += e * e;
    }
    return ss;
  };
  let bestRss = evalRss(apex, axis, halfAngle);
  for (let iter = 0; iter < 20; iter++) {
    const { e1: U, e2: V } = canonicalFrame(axis);
    const ca = Math.cos(halfAngle), sa = Math.sin(halfAngle);
    const diag = lambda;
    const H = Array.from({ length: 6 }, (_, i) => Array.from({ length: 6 }, (__, j) => i === j ? diag : 0));
    const g = [0, 0, 0, 0, 0, 0];
    for (const v of verts) {
      const p = sub(v, apex), h = dot(p, axis), q = sub(p, scale(axis, h)), r = len(q);
      const ur = r > 1e-12 ? scale(q, 1 / r) : U;
      const err = r * ca - h * sa;
      const nPerp = sub(scale(ur, ca), scale(axis, sa));
      const dA = add(scale(ur, h * ca), scale(p, sa));
      const J = [-nPerp[0], -nPerp[1], -nPerp[2], -dot(dA, U), -dot(dA, V), -(r * sa + h * ca)];
      for (let i = 0; i < 6; i++) {
        g[i] -= J[i] * err;
        for (let j = i; j < 6; j++) H[i][j] += J[i] * J[j];
      }
    }
    for (let i = 0; i < 6; i++) for (let j = 0; j < i; j++) H[i][j] = H[j][i];
    const step = solveLinear(H, g);
    if (!step) { lambda *= 10; continue; }
    const candApex: Point = [apex[0] + step[0], apex[1] + step[1], apex[2] + step[2]];
    const candAxis = unit(add(axis, add(scale(U, step[3]), scale(V, step[4]))));
    const candAlpha = halfAngle + step[5];
    if (candAlpha < 0.3 * Math.PI / 180 || candAlpha > 88.5 * Math.PI / 180 || !Number.isFinite(candAlpha)) {
      lambda *= 10;
      continue;
    }
    const rss = evalRss(candApex, candAxis, candAlpha);
    if (rss <= bestRss + 1e-18) {
      apex = candApex; axis = candAxis; halfAngle = candAlpha; bestRss = rss;
      lambda = Math.max(1e-12, lambda * 0.3);
      if (Math.hypot(...step) < 1e-12) break;
    } else {
      lambda *= 10;
    }
  }

  let maxErr = 0, minH = Infinity;
  const ca = Math.cos(halfAngle), sa = Math.sin(halfAngle);
  for (const v of verts) {
    const p = sub(v, apex), h = dot(p, axis), r = len(sub(p, scale(axis, h)));
    if (h < minH) minH = h;
    const err = Math.abs(r * ca - h * sa);
    if (err > maxErr) maxErr = err;
  }
  if (minH < -1e-4) return null;

  let vote = 0, align = 0, normSinSq = 0;
  for (const t of tris) {
    const a = geom.areas[t];
    const n: Point = [geom.normals[3 * t], geom.normals[3 * t + 1], geom.normals[3 * t + 2]];
    const c: Point = [geom.centroids[3 * t], geom.centroids[3 * t + 1], geom.centroids[3 * t + 2]];
    const p = sub(c, apex), h = dot(p, axis), q = sub(p, scale(axis, h)), ql = len(q);
    if (ql < 1e-12) continue;
    const coneOut = unit(sub(scale(q, ca / ql), scale(axis, sa)));
    const d = dot(n, coneOut);
    vote += a * d;
    align += a * Math.abs(d);
    normSinSq += a * Math.max(0, 1 - d * d);
  }
  const normalRmsErr = areaTot > 0 ? Math.sqrt(normSinSq / areaTot) : 1;
  if (areaTot > 0 && (align / areaTot < 0.85 || normalRmsErr > 0.35)) return null;

  const h0 = Math.max(0, minH);
  return {
    model: {
      kind: 'cone',
      apex,
      axis,
      halfAngle,
      baseOrigin: add(apex, scale(axis, h0)),
      minRadius: h0 * Math.tan(halfAngle),
      outward: vote >= 0 ? 1 : -1,
    },
    maxErr,
    rmsErr: Math.sqrt(bestRss / verts.length),
    normalRmsErr,
  };
}

// ---- Mesh Segmentation (Planar + Curved + RANSAC Sub-Patch Refinement) ---------------------------

function segmentAndFitMesh(
  mesh: TriMesh,
  geom: TriGeom,
  planarAngleDeg: number,
  smoothAngleDeg: number,
  residualTol: number,
  minCurvedTriangles: number,
): RegionInfo[] {
  const cosPlanar = Math.cos(planarAngleDeg * Math.PI / 180);
  const cosSmooth = Math.cos(smoothAngleDeg * Math.PI / 180);
  const planeVertexTol = Math.min(residualTol, Math.max(1e-3, 2e-4 * mesh.scaleMM));
  const { triCount: T } = mesh;

  // Step 1: Partition by hard creases (dihedralAngle >= smoothAngleDeg) into smooth connected components
  const compOf = new Int32Array(T).fill(-1);
  const smoothComponents: number[][] = [];
  for (let start = 0; start < T; start++) {
    if (compOf[start] >= 0) continue;
    const cid = smoothComponents.length;
    const queue = [start];
    compOf[start] = cid;
    const list: number[] = [];
    for (let qi = 0; qi < queue.length; qi++) {
      const t = queue[qi];
      list.push(t);
      const nx = geom.normals[3 * t], ny = geom.normals[3 * t + 1], nz = geom.normals[3 * t + 2];
      for (let s = 0; s < 3; s++) {
        const nb = geom.neighbors[3 * t + s];
        if (nb < 0 || compOf[nb] >= 0) continue;
        const d = nx * geom.normals[3 * nb] + ny * geom.normals[3 * nb + 1] + nz * geom.normals[3 * nb + 2];
        if (d >= cosSmooth) {
          compOf[nb] = cid;
          queue.push(nb);
        }
      }
    }
    smoothComponents.push(list);
  }

  const regions: RegionInfo[] = [];

  const pushRegion = (tris: number[], model: RegionModel, maxErr: number, rmsErr: number) => {
    regions.push({ id: regions.length, tris, model, maxErr, rmsErr });
  };

  const cosCompoundPlanar = Math.cos(Math.min(planarAngleDeg, 0.5) * Math.PI / 180);
  const strictCompoundPlaneTol = Math.min(planeVertexTol, Math.max(1e-4, 2e-5 * mesh.extentMM));

  /** Split a compound/multi-primitive component first into strictly coplanar patches, then curved patches, then facets. */
  const splitCompoundComponent = (compTris: readonly number[]) => {
    const inComp = new Set<number>(compTris);
    const assigned = new Set<number>();

    // Phase A: Extract planar patches with seed-growing across strictly coplanar neighbors + plane refit.
    const sorted = [...compTris].sort((a, b) => geom.areas[b] - geom.areas[a]);

    for (const seed of sorted) {
      if (assigned.has(seed)) continue;
      const nSeed: Point = [geom.normals[3 * seed], geom.normals[3 * seed + 1], geom.normals[3 * seed + 2]];
      let nRef = nSeed;
      let oRef: Point = [geom.centroids[3 * seed], geom.centroids[3 * seed + 1], geom.centroids[3 * seed + 2]];

      const patch: number[] = [seed];
      const patchSet = new Set<number>([seed]);
      const queue = [seed];
      for (let qi = 0; qi < queue.length; qi++) {
        const t = queue[qi];
        for (let s = 0; s < 3; s++) {
          const nb = geom.neighbors[3 * t + s];
          if (nb < 0 || !inComp.has(nb) || assigned.has(nb) || patchSet.has(nb)) continue;
          const nbN: Point = [geom.normals[3 * nb], geom.normals[3 * nb + 1], geom.normals[3 * nb + 2]];
          if (dot(nbN, nRef) < cosCompoundPlanar) continue;
          const ia = mesh.tris[3 * nb], ib = mesh.tris[3 * nb + 1], ic = mesh.tris[3 * nb + 2];
          let okVert = true;
          for (const vi of [ia, ib, ic]) {
            const p: Point = [mesh.positions[3 * vi], mesh.positions[3 * vi + 1], mesh.positions[3 * vi + 2]];
            if (Math.abs(dot(sub(p, oRef), nRef)) > strictCompoundPlaneTol) { okVert = false; break; }
          }
          if (!okVert) continue;
          patchSet.add(nb);
          patch.push(nb);
          queue.push(nb);
          if (patch.length === 4 || patch.length === 12 || patch.length === 32) {
            const refit = evalPlaneFit(mesh, geom, patch, uniqueVerticesOf(mesh, patch));
            if (refit && refit.maxErr <= strictCompoundPlaneTol) {
              nRef = refit.model.normal;
              oRef = refit.model.origin;
            }
          }
        }
      }

      // Guard against claiming small quad strips / curved corners (<= 4 tris) on a curved surface as flat planes
      const hasNonPlanarSmoothNeighbor = patch.some(t => {
        for (let s = 0; s < 3; s++) {
          const nb = geom.neighbors[3 * t + s];
          if (nb >= 0 && inComp.has(nb) && !patchSet.has(nb)) {
            const d = geom.normals[3 * t] * geom.normals[3 * nb] + geom.normals[3 * t + 1] * geom.normals[3 * nb + 1] + geom.normals[3 * t + 2] * geom.normals[3 * nb + 2];
            if (d >= cosSmooth && d < cosCompoundPlanar) return true;
          }
        }
        return false;
      });
      if (hasNonPlanarSmoothNeighbor && patch.length <= 4) continue;

      const finalPlane = evalPlaneFit(mesh, geom, patch, uniqueVerticesOf(mesh, patch));
      if (!finalPlane || finalPlane.maxErr > strictCompoundPlaneTol) continue;

      // Ensure no sharp folding inside the planar patch
      let maxAngErr = false;
      for (const t of patch) {
        const d = geom.normals[3 * t] * finalPlane.model.normal[0] + geom.normals[3 * t + 1] * finalPlane.model.normal[1] + geom.normals[3 * t + 2] * finalPlane.model.normal[2];
        if (d < cosCompoundPlanar) { maxAngErr = true; break; }
      }
      if (maxAngErr) continue;

      for (const t of patch) assigned.add(t);
      pushRegion(patch, finalPlane.model, finalPlane.maxErr, finalPlane.rmsErr);
    }

    // Phase B: Fit curved primitives (cylinder, sphere, cone) on remaining unassigned connected subcomponents
    const remaining = compTris.filter(t => !assigned.has(t));
    if (!remaining.length) return;
    const remSet = new Set<number>(remaining);
    const subVisited = new Set<number>();
    const remComps: number[][] = [];
    for (const start of remaining) {
      if (subVisited.has(start)) continue;
      const q = [start];
      subVisited.add(start);
      for (let qi = 0; qi < q.length; qi++) {
        const t = q[qi];
        for (let s = 0; s < 3; s++) {
          const nb = geom.neighbors[3 * t + s];
          if (nb >= 0 && remSet.has(nb) && !subVisited.has(nb)) {
            subVisited.add(nb);
            q.push(nb);
          }
        }
      }
      remComps.push(q);
    }

    for (const subComp of remComps) {
      const fit = fitBestCurvedOrSplit(subComp);
      for (const item of fit) pushRegion(item.tris, item.model, item.maxErr, item.rmsErr);
    }
  };

  /** Check point residual against a RegionModel. */
  const modelPointDist = (m: RegionModel, p: Point): number => {
    if (m.kind === 'plane') return Math.abs(dot(sub(p, m.origin), m.normal));
    if (m.kind === 'sphere') return Math.abs(dist(p, m.center) - m.radius);
    if (m.kind === 'cylinder') {
      const q = sub(p, m.origin);
      return Math.abs(len(sub(q, scale(m.axis, dot(q, m.axis)))) - m.radius);
    }
    if (m.kind === 'cone') {
      const q = sub(p, m.apex), h = dot(q, m.axis), r = len(sub(q, scale(m.axis, h)));
      return Math.abs(r * Math.cos(m.halfAngle) - h * Math.sin(m.halfAngle));
    }
    return 0;
  };

  const fitBestCurved = (tris: readonly number[], subPatch = false): FitOutcome<CylinderModel | ConeModel | SphereModel> | null => {
    if (tris.length < minCurvedTriangles) return null;
    const verts = uniqueVerticesOf(mesh, tris);
    const tolUse = subPatch ? Math.min(residualTol, Math.max(2e-3, 3e-4 * mesh.extentMM)) : residualTol;
    const cyl = fitCylinder(mesh, geom, tris, verts);
    const sph = fitSphere(mesh, geom, tris, verts);
    const cone = fitCone(mesh, geom, tris, verts);
    const rawCands: (FitOutcome<CylinderModel | ConeModel | SphereModel> | null)[] = [cyl, sph, cone];
    const cands = rawCands.filter((c): c is FitOutcome<CylinderModel | ConeModel | SphereModel> => {
      if (!c || c.maxErr > tolUse) return false;
      if (subPatch) {
        if (c.normalRmsErr > 0.15) return false;
        if (c.model.kind === 'cylinder' && c.model.radius > 3 * mesh.extentMM) return false;
        if (c.model.kind === 'sphere' && c.model.radius > 3 * mesh.extentMM) return false;
      }
      return true;
    });
    if (!cands.length) return null;
    // Rank by vertex RMS combined with surface normal agreement (distinguishes cone frustums from two-ring spheres)
    const score = (c: FitOutcome<CylinderModel | ConeModel | SphereModel>) =>
      c.rmsErr + 0.05 * mesh.extentMM * c.normalRmsErr + (c.model.kind === 'cylinder' ? 0 : 1e-6);
    cands.sort((a, b) => score(a) - score(b));
    return cands[0];
  };

  const fitBestCurvedOrSplit = (
    subComp: number[],
  ): { tris: number[]; model: RegionModel; maxErr: number; rmsErr: number }[] => {
    const whole = fitBestCurved(subComp, false);
    if (whole) return [{ tris: subComp, model: whole.model, maxErr: whole.maxErr, rmsErr: whole.rmsErr }];

    // Attempt growing curved primitives inside compound curved component (e.g. cylinder + cone or two cylinders)
    if (subComp.length >= minCurvedTriangles * 2) {
      const subSet = new Set(subComp);
      const used = new Set<number>();
      const out: { tris: number[]; model: RegionModel; maxErr: number; rmsErr: number }[] = [];
      for (const seed of subComp) {
        if (used.has(seed)) continue;
        // 2-ring BFS neighborhood
        const nbh = new Set<number>([seed]);
        let frontier = [seed];
        for (let ring = 0; ring < 2; ring++) {
          const next: number[] = [];
          for (const t of frontier) {
            for (let s = 0; s < 3; s++) {
              const nb = geom.neighbors[3 * t + s];
              if (nb >= 0 && subSet.has(nb) && !used.has(nb) && !nbh.has(nb)) {
                nbh.add(nb);
                next.push(nb);
              }
            }
          }
          frontier = next;
        }
        if (nbh.size < minCurvedTriangles) continue;
        const seedFit = fitBestCurved([...nbh], true);
        if (!seedFit) continue;

        // Grow region across all subComp triangles conforming to seedFit
        const subTol = Math.min(residualTol, Math.max(2e-3, 3e-4 * mesh.extentMM));
        const grown = new Set<number>([...nbh]);
        const gq = [...nbh];
        for (let qi = 0; qi < gq.length; qi++) {
          const t = gq[qi];
          for (let s = 0; s < 3; s++) {
            const nb = geom.neighbors[3 * t + s];
            if (nb < 0 || !subSet.has(nb) || used.has(nb) || grown.has(nb)) continue;
            const ia = mesh.tris[3 * nb], ib = mesh.tris[3 * nb + 1], ic = mesh.tris[3 * nb + 2];
            const ok = [ia, ib, ic].every(vi =>
              modelPointDist(seedFit.model, [mesh.positions[3 * vi], mesh.positions[3 * vi + 1], mesh.positions[3 * vi + 2]]) <= subTol);
            if (ok) {
              grown.add(nb);
              gq.push(nb);
            }
          }
        }
        if (grown.size >= minCurvedTriangles) {
          const refit = fitBestCurved([...grown], true);
          if (refit) {
            for (const t of grown) used.add(t);
            out.push({ tris: [...grown], model: refit.model, maxErr: refit.maxErr, rmsErr: refit.rmsErr });
          }
        }
      }
      if (out.length > 0) {
        const leftover = subComp.filter(t => !used.has(t));
        // Split leftover into connected islands
        if (leftover.length) {
          const leftSet = new Set(leftover), seen = new Set<number>();
          for (const start of leftover) {
            if (seen.has(start)) continue;
            const island = [start];
            seen.add(start);
            for (let qi = 0; qi < island.length; qi++) {
              const t = island[qi];
              for (let s = 0; s < 3; s++) {
                const nb = geom.neighbors[3 * t + s];
                if (nb >= 0 && leftSet.has(nb) && !seen.has(nb)) { seen.add(nb); island.push(nb); }
              }
            }
            const pl = evalPlaneFit(mesh, geom, island, uniqueVerticesOf(mesh, island));
            if (pl && pl.maxErr <= planeVertexTol) {
              out.push({ tris: island, model: pl.model, maxErr: pl.maxErr, rmsErr: pl.rmsErr });
            } else {
              out.push({ tris: island, model: { kind: 'facets' }, maxErr: 0, rmsErr: 0 });
            }
          }
        }
        return out;
      }
    }

    // Check if leftover island is actually flat (e.g. solitary triangular bevel/flat face)
    const pl = evalPlaneFit(mesh, geom, subComp, uniqueVerticesOf(mesh, subComp));
    if (pl && pl.maxErr <= planeVertexTol) {
      let angleOk = true;
      for (const t of subComp) {
        const d = geom.normals[3 * t] * pl.model.normal[0] + geom.normals[3 * t + 1] * pl.model.normal[1] + geom.normals[3 * t + 2] * pl.model.normal[2];
        if (d < cosPlanar) { angleOk = false; break; }
      }
      if (angleOk) return [{ tris: subComp, model: pl.model, maxErr: pl.maxErr, rmsErr: pl.rmsErr }];
    }
    return [{ tris: subComp, model: { kind: 'facets' }, maxErr: 0, rmsErr: 0 }];
  };

  for (const comp of smoothComponents) {
    const verts = uniqueVerticesOf(mesh, comp);
    // Fast exact plane check for single crease-bounded flat face
    const plane = evalPlaneFit(mesh, geom, comp, verts);
    if (plane && plane.maxErr <= planeVertexTol) {
      let ok = true;
      for (const t of comp) {
        const d = geom.normals[3 * t] * plane.model.normal[0] + geom.normals[3 * t + 1] * plane.model.normal[1] + geom.normals[3 * t + 2] * plane.model.normal[2];
        if (d < cosPlanar) { ok = false; break; }
      }
      if (ok) {
        pushRegion(comp, plane.model, plane.maxErr, plane.rmsErr);
        continue;
      }
    }
    // Fast curved primitive check for whole component (cylinder, sphere, cone)
    const curved = fitBestCurved(comp);
    if (curved) {
      pushRegion(comp, curved.model, curved.maxErr, curved.rmsErr);
      continue;
    }
    // Otherwise split compound component (tangent fillets, shallow planes, mixed regions)
    splitCompoundComponent(comp);
  }

  return regions;
}

// ---- Exact Analytic Geometry Projection & NURBS Builders -----------------------------------------

function surfaceDistanceAndNormal(m: RegionModel, p: Point): { d: number; n: Point } | null {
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
function projectCornerToAnalytic(raw: Point, models: readonly RegionModel[], maxMove: number): Point {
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
function unitArc(sweep: number): { pts: [number, number][]; w: number[]; knots: number[] } {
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

function circularArcCurve3(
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

function polylineCurve3(id: string, pts: readonly Point[]): Curve {
  if (pts.length <= 2) return lineCurve(id, pts[0], pts[pts.length - 1]);
  const n = pts.length - 1;
  const knots = [0, 0];
  for (let i = 1; i < n; i++) knots.push(i / n);
  knots.push(1, 1);
  return { kind: 'curve', id, degree: 1, knots, controlPoints: pts.map(p => [...p] as Point), weights: pts.map(() => 1) };
}

function interpBsplineCurve3(id: string, pts: readonly Point[]): Curve {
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

function buildPlaneSurface(id: string, m: PlaneModel, pts: readonly Point[]): Surface {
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

function buildCylinderSurface(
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

function buildConeSurface(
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

function buildSphereSurface(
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

interface GraphVertex {
  readonly id: string;
  point: Point;
  readonly meshV?: number;
}

interface GraphEdge {
  readonly id: string;
  v0: string;
  v1: string;
  curve: Curve;
  tolerance: number;
}

interface GraphLoopRef {
  kind: 'outer' | 'inner';
  uses: { edge: string; sense: 'forward' | 'reversed' }[];
}

interface GraphFace {
  readonly id: string;
  readonly name: string;
  readonly surface: Surface | FacetPatch;
  readonly sense: 'forward' | 'reversed';
  readonly analytic?: AnalyticSurfaceDescriptor;
  readonly loops: GraphLoopRef[];
}

function descriptorOf(m: RegionModel): AnalyticSurfaceDescriptor | undefined {
  if (m.kind === 'plane') return analyticPlane(m.origin, m.normal, m.uAxis, m.vAxis);
  if (m.kind === 'cylinder') return analyticCylinder(m.origin, m.axis, m.radius, m.outward);
  if (m.kind === 'cone') return analyticCone(m.baseOrigin, m.axis, m.minRadius, m.halfAngle, m.outward);
  if (m.kind === 'sphere') return analyticSphere(m.center, m.radius, m.outward);
  return undefined;
}

/** Invert an analytic descriptor's outward sense for inward-oriented void cavity shells (#3644). */
function invertDescriptor(desc: AnalyticSurfaceDescriptor | undefined): AnalyticSurfaceDescriptor | undefined {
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

function buildComponentBrep(
  idPrefix: string,
  mesh: TriMesh,
  geom: TriGeom,
  regions: readonly RegionInfo[],
  residualTol: number,
  forcePlanarUnrecognized: boolean,
  faceNamePrefix = '',
): { brep: Brep; faceReports: RecognizedFaceReport[] } {
  const effectiveRegions = forcePlanarUnrecognized
    ? explodeFacetRegionsToPlanes(mesh, geom, regions)
    : regions;

  const triRegion = new Int32Array(mesh.triCount);
  for (const r of effectiveRegions) for (const t of r.tris) triRegion[t] = r.id;

  // Map mesh vertex index -> incident regions
  const vertRegions = Array.from({ length: mesh.vertexCount }, () => new Set<number>());
  for (let t = 0; t < mesh.triCount; t++) {
    const r = triRegion[t];
    for (let k = 0; k < 3; k++) vertRegions[mesh.tris[3 * t + k]].add(r);
  }

  // Directed boundary half-edges per region: (u -> v) where tri is on regA and opposite tri is on regB !== regA
  interface BoundaryHalf { u: number; v: number; regA: number; regB: number; visited: boolean }
  const halfEdges: BoundaryHalf[] = [];
  const regOut = Array.from({ length: effectiveRegions.length }, () => new Map<number, BoundaryHalf[]>());
  for (let t = 0; t < mesh.triCount; t++) {
    const regA = triRegion[t];
    const verts = [mesh.tris[3 * t], mesh.tris[3 * t + 1], mesh.tris[3 * t + 2]];
    for (let s = 0; s < 3; s++) {
      const nb = geom.neighbors[3 * t + s];
      const regB = nb >= 0 ? triRegion[nb] : -1;
      if (regB === regA) continue;
      const u = verts[s], v = verts[(s + 1) % 3];
      const h: BoundaryHalf = { u, v, regA, regB, visited: false };
      halfEdges.push(h);
      const map = regOut[regA];
      const arr = map.get(u);
      if (arr) arr.push(h); else map.set(u, [h]);
    }
  }

  // Topological corner vertices: vertices touching >= 3 regions OR vertex degree > 1 on a region's outgoing half-edges
  const isCorner = new Uint8Array(mesh.vertexCount);
  for (let v = 0; v < mesh.vertexCount; v++) {
    if (vertRegions[v].size >= 3) isCorner[v] = 1;
  }
  for (let r = 0; r < effectiveRegions.length; r++) {
    for (const [v, list] of regOut[r]) if (list.length > 1) isCorner[v] = 1;
  }

  // Also check special closed cone/sphere apex poles inside periodic surfaces
  // Trace chains per region; store canonical undirected chains by directed pair & vertex sequence
  interface RawChain {
    readonly key: string;
    readonly regA: number;
    readonly regB: number;
    readonly vIndices: number[]; // length >= 2; closed loop has vIndices[0] === vIndices[last] & !hasCorners
    readonly hasCornerEnds: boolean;
  }

  const pickNextHalf = (regA: number, prevU: number, currV: number, expectedRegB: number): BoundaryHalf | undefined => {
    const cands = regOut[regA].get(currV);
    if (!cands) return undefined;
    return cands.find(h => !h.visited && h.regB === expectedRegB && h.v !== prevU)
      ?? cands.find(h => !h.visited && h.regB === expectedRegB);
  };

  const regionChains: RawChain[][] = effectiveRegions.map(() => []);
  const canonicalChains = new Map<string, RawChain>();

  for (let r = 0; r < effectiveRegions.length; r++) {
    const outMap = regOut[r];
    // 1) Open chains starting at corner vertices
    for (const [, list] of outMap) {
      for (const startH of list) {
        if (startH.visited || !isCorner[startH.u]) continue;
        startH.visited = true;
        const vSeq = [startH.u, startH.v];
        let prev = startH.u, curr = startH.v;
        while (!isCorner[curr]) {
          const next = pickNextHalf(r, prev, curr, startH.regB);
          if (!next) break;
          next.visited = true;
          vSeq.push(next.v);
          prev = curr;
          curr = next.v;
        }
        const fwdKey = vSeq.join(':');
        const revKey = [...vSeq].reverse().join(':');
        const canonKey = fwdKey < revKey ? fwdKey : revKey;
        const ch: RawChain = { key: canonKey, regA: r, regB: startH.regB, vIndices: vSeq, hasCornerEnds: true };
        regionChains[r].push(ch);
        if (!canonicalChains.has(canonKey)) canonicalChains.set(canonKey, ch);
      }
    }
    // 2) Closed loops with no corners
    for (const [, list] of outMap) {
      for (const startH of list) {
        if (startH.visited) continue;
        startH.visited = true;
        const vSeq = [startH.u, startH.v];
        let prev = startH.u, curr = startH.v;
        while (curr !== startH.u) {
          const next = pickNextHalf(r, prev, curr, startH.regB);
          if (!next) break;
          next.visited = true;
          vSeq.push(next.v);
          prev = curr;
          curr = next.v;
        }
        // Canonical key independent of starting vertex and direction
        const ring = vSeq.slice(0, -1);
        const minRot = (arr: number[]) => {
          let bestIdx = 0;
          for (let i = 1; i < arr.length; i++) if (arr[i] < arr[bestIdx]) bestIdx = i;
          return [...arr.slice(bestIdx), ...arr.slice(0, bestIdx)].join(':');
        };
        const rk1 = minRot(ring), rk2 = minRot([...ring].reverse());
        const canonKey = `loop:${rk1 < rk2 ? rk1 : rk2}`;
        const ch: RawChain = { key: canonKey, regA: r, regB: startH.regB, vIndices: vSeq, hasCornerEnds: false };
        regionChains[r].push(ch);
        if (!canonicalChains.has(canonKey)) canonicalChains.set(canonKey, ch);
      }
    }
  }

  // Vertex registry
  const vertices: GraphVertex[] = [];
  const meshVertToGraphId = new Map<number, string>();
  const rawPos = (vi: number): Point => [mesh.positions[3 * vi], mesh.positions[3 * vi + 1], mesh.positions[3 * vi + 2]];

  const getOrCreateCornerVertex = (meshV: number): GraphVertex => {
    let gid = meshVertToGraphId.get(meshV);
    if (gid !== undefined) return vertices.find(v => v.id === gid)!;
    const raw = rawPos(meshV);
    const incModels = [...vertRegions[meshV]].map(ri => effectiveRegions[ri].model);
    const projected = projectCornerToAnalytic(raw, incModels, Math.max(0.5, 4 * residualTol));
    gid = `${idPrefix}_v${vertices.length}`;
    const gv: GraphVertex = { id: gid, point: projected, meshV };
    vertices.push(gv);
    meshVertToGraphId.set(meshV, gid);
    return gv;
  };
  const newFreeVertex = (point: Point): GraphVertex => {
    const id = `${idPrefix}_v${vertices.length}`;
    const gv: GraphVertex = { id, point };
    vertices.push(gv);
    return gv;
  };

  // Helper: fit analytic intersection curve for an open chain or pair of split closed-loop halves
  const scaleEdgeTol = Math.max(1e-5, 1e-6 * mesh.scaleMM);
  const edges: GraphEdge[] = [];
  const edgeById = new Map<string, GraphEdge>();
  const addEdge = (v0: string, v1: string, curve: Curve, tolerance = scaleEdgeTol): GraphEdge => {
    const ge: GraphEdge = { id: curve.id, v0, v1, curve, tolerance };
    edges.push(ge);
    edgeById.set(ge.id, ge);
    return ge;
  };

  const snapEndpointsToVertices = (c: Curve, p0: Point, p1: Point): Curve => {
    const cps = c.controlPoints.map(p => [...p] as Point);
    cps[0] = [...p0];
    cps[cps.length - 1] = [...p1];
    return { ...c, controlPoints: cps };
  };

  const computeEdgeTolerance = (c: Curve, mA: RegionModel, mB: RegionModel): number => {
    let worst = 0;
    const cap = 0.85e-3 * Math.max(1, mesh.extentMM);
    const checkPt = (pt: Point) => {
      for (const m of [mA, mB]) {
        const dn = surfaceDistanceAndNormal(m, pt);
        if (dn && Math.abs(dn.d) > worst) worst = Math.abs(dn.d);
      }
    };
    if (c.degree === 1) {
      for (let i = 0; i < c.controlPoints.length; i++) {
        checkPt(c.controlPoints[i] as Point);
        if (i + 1 < c.controlPoints.length) {
          const a = c.controlPoints[i] as Point, b = c.controlPoints[i + 1] as Point;
          checkPt([0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1]), 0.5 * (a[2] + b[2])]);
        }
      }
    } else {
      const [t0, t1] = curveDomain(c);
      const samples = Math.max(9, c.controlPoints.length * 2);
      for (let k = 0; k <= samples; k++) checkPt(evaluateCurve(c, t0 + (t1 - t0) * k / samples));
    }
    return Math.max(scaleEdgeTol, Math.min(Math.max(scaleEdgeTol, worst * 0.5), cap));
  };

  // Detect closed circular intersections between (mA, mB)
  const detectCirclePair = (
    mA: RegionModel,
    mB: RegionModel,
    pts: readonly Point[],
  ): { center: Point; normal: Point; radius: number } | null => {
    const checkPlaneCyl = (pl: PlaneModel, cy: CylinderModel) => {
      const nd = dot(pl.normal, cy.axis);
      if (Math.abs(nd) < 0.999) return null;
      const t = dot(sub(pl.origin, cy.origin), pl.normal) / nd;
      const center = add(cy.origin, scale(cy.axis, t));
      return { center, normal: cy.axis, radius: cy.radius };
    };
    const checkPlaneCone = (pl: PlaneModel, co: ConeModel) => {
      const nd = dot(pl.normal, co.axis);
      if (Math.abs(nd) < 0.999) return null;
      const h = dot(sub(pl.origin, co.apex), pl.normal) / nd;
      const center = add(co.apex, scale(co.axis, h));
      const radius = Math.abs(h) * Math.tan(co.halfAngle);
      return radius > 1e-5 ? { center, normal: co.axis, radius } : null;
    };
    const checkPlaneSphere = (pl: PlaneModel, sp: SphereModel) => {
      const signed = dot(sub(pl.origin, sp.center), pl.normal);
      const r2 = sp.radius * sp.radius - signed * signed;
      if (!(r2 > 1e-10)) return null;
      const center = add(sp.center, scale(pl.normal, signed));
      return { center, normal: pl.normal, radius: Math.sqrt(r2) };
    };
    if (mA.kind === 'plane' && mB.kind === 'cylinder') return checkPlaneCyl(mA, mB);
    if (mA.kind === 'cylinder' && mB.kind === 'plane') return checkPlaneCyl(mB, mA);
    if (mA.kind === 'plane' && mB.kind === 'cone') return checkPlaneCone(mA, mB);
    if (mA.kind === 'cone' && mB.kind === 'plane') return checkPlaneCone(mB, mA);
    if (mA.kind === 'plane' && mB.kind === 'sphere') return checkPlaneSphere(mA, mB);
    if (mA.kind === 'sphere' && mB.kind === 'plane') return checkPlaneSphere(mB, mA);

    // Coaxial pairs (Cylinder/Cone/Sphere x Cylinder/Cone/Sphere)
    if (mA.kind !== 'plane' && mA.kind !== 'facets' && mB.kind !== 'plane' && mB.kind !== 'facets') {
      const axisOf = (m: RegionModel): Point | null =>
        m.kind === 'cylinder' || m.kind === 'cone' ? m.axis : null;
      const aA = axisOf(mA), aB = axisOf(mB);
      if (aA && aB && Math.abs(dot(aA, aB)) > 0.999) {
        const ax = aA;
        let hMean = 0, rMean = 0;
        const refO = mA.kind === 'cylinder' ? mA.origin : mA.kind === 'cone' ? mA.apex : (mA as SphereModel).center;
        for (const p of pts) {
          const q = sub(p, refO), h = dot(q, ax);
          hMean += h;
          rMean += len(sub(q, scale(ax, h)));
        }
        hMean /= pts.length;
        rMean /= pts.length;
        return rMean > 1e-5 ? { center: add(refO, scale(ax, hMean)), normal: ax, radius: rMean } : null;
      }
      if (mA.kind === 'sphere' && mB.kind === 'sphere') {
        const dVec = sub(mB.center, mA.center), dLen = len(dVec);
        if (dLen > 1e-6) {
          const ax = scale(dVec, 1 / dLen);
          const x = (dLen * dLen + mA.radius * mA.radius - mB.radius * mB.radius) / (2 * dLen);
          const r2 = mA.radius * mA.radius - x * x;
          if (r2 > 1e-10) return { center: add(mA.center, scale(ax, x)), normal: ax, radius: Math.sqrt(r2) };
        }
      }
    }
    return null;
  };

  /** Determine exact ellipse curve when oblique plane cuts a cylinder. */
  const detectObliquePlaneCyl = (
    mA: RegionModel,
    mB: RegionModel,
  ): { pl: PlaneModel; cy: CylinderModel } | null => {
    if (mA.kind === 'plane' && mB.kind === 'cylinder') {
      return Math.abs(dot(mA.normal, mB.axis)) >= 0.05 && Math.abs(dot(mA.normal, mB.axis)) < 0.999
        ? { pl: mA, cy: mB } : null;
    }
    if (mA.kind === 'cylinder' && mB.kind === 'plane') {
      return Math.abs(dot(mB.normal, mA.axis)) >= 0.05 && Math.abs(dot(mB.normal, mA.axis)) < 0.999
        ? { pl: mB, cy: mA } : null;
    }
    return null;
  };

  const obliquePointOnCyl = (pl: PlaneModel, cy: CylinderModel, u: Point, v: Point, dirX: number, dirY: number): Point => {
    const radial = add(scale(u, cy.radius * dirX), scale(v, cy.radius * dirY));
    const base = add(cy.origin, radial);
    const dn = dot(cy.axis, pl.normal);
    const h = dot(sub(pl.origin, base), pl.normal) / dn;
    return add(base, scale(cy.axis, h));
  };

  // Canonical frame map for periodic revolution regions so seam lines align across coaxial steps
  const revFrameOf = new Map<number, { a: Point; e1: Point; e2: Point }>();
  for (const reg of effectiveRegions) {
    if (reg.model.kind === 'cylinder' || reg.model.kind === 'cone') {
      revFrameOf.set(reg.id, canonicalFrame(reg.model.axis));
    } else if (reg.model.kind === 'sphere') {
      // Pick pole direction from boundary normal if present, else global +Z
      const ch = regionChains[reg.id][0];
      let pole: Point = [0, 0, 1];
      if (ch) {
        const regOther = effectiveRegions[ch.regB];
        if (regOther.model.kind === 'plane') pole = regOther.model.normal;
      }
      revFrameOf.set(reg.id, canonicalFrame(pole));
    }
  }

  // Convert every canonical chain into 1 open edge OR 2 half-edges (splitting closed 360° loops!)
  interface ChainEdgesResult {
    readonly forwardEdges: { edge: GraphEdge; sense: 'forward' | 'reversed' }[];
    readonly splitPhi0?: number;
    readonly axisFrame?: { a: Point; e1: Point; e2: Point };
    readonly splitVerts?: [GraphVertex, GraphVertex]; // vertices at phi=0 and phi=pi when split
  }
  const builtChainEdges = new Map<string, ChainEdgesResult>();

  for (const [canonKey, ch] of canonicalChains) {
    const mA = effectiveRegions[ch.regA].model;
    const mB = effectiveRegions[ch.regB].model;
    const touchesFacet = mA.kind === 'facets' || mB.kind === 'facets';
    const ptsRaw = ch.vIndices.map(rawPos);

    if (ch.hasCornerEnds) {
      // Open chain from ch.vIndices[0] to ch.vIndices[last]
      const vStart = getOrCreateCornerVertex(ch.vIndices[0]);
      const vEnd = getOrCreateCornerVertex(ch.vIndices[ch.vIndices.length - 1]);
      const eId = `${idPrefix}_e${edges.length}`;

      if (touchesFacet) {
        // FacetPatch requires exact mesh vertices along degree-1 polyline
        const curve = polylineCurve3(eId, ptsRaw);
        const tol = computeEdgeTolerance(curve, mA, mB);
        const ge = addEdge(vStart.id, vEnd.id, curve, tol);
        builtChainEdges.set(canonKey, { forwardEdges: [{ edge: ge, sense: 'forward' }] });
        continue;
      }

      if (mA.kind === 'plane' && mB.kind === 'plane') {
        const curve = lineCurve(eId, vStart.point, vEnd.point);
        const ge = addEdge(vStart.id, vEnd.id, curve, computeEdgeTolerance(curve, mA, mB));
        builtChainEdges.set(canonKey, { forwardEdges: [{ edge: ge, sense: 'forward' }] });
        continue;
      }

      const circ = detectCirclePair(mA, mB, ptsRaw);
      if (circ && ptsRaw.length >= 2) {
        const { e1: U, e2: V } = canonicalFrame(circ.normal);
        const angOf = (p: Point) => Math.atan2(dot(sub(p, circ.center), V), dot(sub(p, circ.center), U));
        const a0 = angOf(vStart.point), a1 = angOf(vEnd.point);
        const aMid = angOf(ptsRaw[Math.floor(ptsRaw.length / 2)]);
        // Determine signed sweep from a0 -> a1 passing near aMid
        let ccw = normalizeAngle(a1 - a0);
        if (ccw < 1e-7) ccw = TAU;
        const ccwMid = normalizeAngle(aMid - a0);
        const sweep = ccwMid <= ccw + 1e-3 ? ccw : -(TAU - ccw);

        if (Math.abs(sweep) > 0.98 * Math.PI) {
          // Split > 176 deg arc into 2 edges at midpoint vertex
          const midPhi = a0 + sweep * 0.5;
          const midPt = add(circ.center, add(scale(U, circ.radius * Math.cos(midPhi)), scale(V, circ.radius * Math.sin(midPhi))));
          const vMid = newFreeVertex(midPt);
          const c1 = snapEndpointsToVertices(circularArcCurve3(`${idPrefix}_e${edges.length}`, circ.center, U, V, circ.radius, a0, sweep * 0.5), vStart.point, vMid.point);
          const ge1 = addEdge(vStart.id, vMid.id, c1, computeEdgeTolerance(c1, mA, mB));
          const c2 = snapEndpointsToVertices(circularArcCurve3(`${idPrefix}_e${edges.length}`, circ.center, U, V, circ.radius, midPhi, sweep * 0.5), vMid.point, vEnd.point);
          const ge2 = addEdge(vMid.id, vEnd.id, c2, computeEdgeTolerance(c2, mA, mB));
          builtChainEdges.set(canonKey, { forwardEdges: [{ edge: ge1, sense: 'forward' }, { edge: ge2, sense: 'forward' }] });
        } else {
          const c = snapEndpointsToVertices(circularArcCurve3(eId, circ.center, U, V, circ.radius, a0, sweep), vStart.point, vEnd.point);
          const ge = addEdge(vStart.id, vEnd.id, c, computeEdgeTolerance(c, mA, mB));
          builtChainEdges.set(canonKey, { forwardEdges: [{ edge: ge, sense: 'forward' }] });
        }
        continue;
      }

      // Check collinear straight line (e.g. cylinder/cone generator or meridian)
      const dir = unit(sub(vEnd.point, vStart.point));
      const dLen = dist(vStart.point, vEnd.point);
      let maxDev = 0;
      for (const p of ptsRaw) {
        const q = sub(p, vStart.point);
        const d = len(sub(q, scale(dir, dot(q, dir))));
        if (d > maxDev) maxDev = d;
      }
      if (dLen > 1e-6 && maxDev <= Math.max(1e-3, 2 * residualTol)) {
        const curve = lineCurve(eId, vStart.point, vEnd.point);
        const tol = computeEdgeTolerance(curve, mA, mB);
        const ge = addEdge(vStart.id, vEnd.id, curve, tol);
        builtChainEdges.set(canonKey, { forwardEdges: [{ edge: ge, sense: 'forward' }] });
        continue;
      }

      // General analytic ∩ analytic intersection curve: project intermediate samples & interpolate B-spline
      const projPts = ptsRaw.map((p, idx) =>
        idx === 0 ? vStart.point : idx === ptsRaw.length - 1 ? vEnd.point : projectCornerToAnalytic(p, [mA, mB], Math.max(0.5, 4 * residualTol)),
      );
      const curve = interpBsplineCurve3(eId, projPts);
      const tol = computeEdgeTolerance(curve, mA, mB);
      const ge = addEdge(vStart.id, vEnd.id, curve, tol);
      builtChainEdges.set(canonKey, { forwardEdges: [{ edge: ge, sense: 'forward' }] });
    } else {
      // Closed 360-degree loop with NO corners -> split cleanly into two 180-degree edges (v0 <-> v1)
      if (touchesFacet) {
        // Split vertex ring at index 0 and halfway index
        const ring = ch.vIndices.slice(0, -1);
        const halfIdx = Math.max(1, Math.floor(ring.length / 2));
        const gv0 = getOrCreateCornerVertex(ring[0]);
        const gv1 = getOrCreateCornerVertex(ring[halfIdx]);
        const p1 = ring.slice(0, halfIdx + 1).map(rawPos);
        const p2 = [...ring.slice(halfIdx), ring[0]].map(rawPos);
        const c1 = polylineCurve3(`${idPrefix}_e${edges.length}`, p1);
        const ge1 = addEdge(gv0.id, gv1.id, c1, computeEdgeTolerance(c1, mA, mB));
        const c2 = polylineCurve3(`${idPrefix}_e${edges.length}`, p2);
        const ge2 = addEdge(gv1.id, gv0.id, c2, computeEdgeTolerance(c2, mA, mB));
        builtChainEdges.set(canonKey, { forwardEdges: [{ edge: ge1, sense: 'forward' }, { edge: ge2, sense: 'forward' }] });
        continue;
      }

      const circ = detectCirclePair(mA, mB, ptsRaw);
      if (circ) {
        // Align split angle phi = 0 with the incident revolution surface's canonical frame so vertical seams meet cleanly!
        const revReg = revFrameOf.has(ch.regA) ? ch.regA : revFrameOf.has(ch.regB) ? ch.regB : -1;
        const frame = revReg >= 0 ? revFrameOf.get(revReg)! : canonicalFrame(circ.normal);
        // Ensure frame's normal matches circ.normal direction consistently
        const U = frame.e1;
        const V = unit(cross(circ.normal, U));
        const p0 = add(circ.center, scale(U, circ.radius));
        const p1 = sub(circ.center, scale(U, circ.radius));
        const v0 = newFreeVertex(p0), v1 = newFreeVertex(p1);
        const c1 = snapEndpointsToVertices(circularArcCurve3(`${idPrefix}_e${edges.length}`, circ.center, U, V, circ.radius, 0, Math.PI), v0.point, v1.point);
        const ge1 = addEdge(v0.id, v1.id, c1, computeEdgeTolerance(c1, mA, mB));
        const c2 = snapEndpointsToVertices(circularArcCurve3(`${idPrefix}_e${edges.length}`, circ.center, U, V, circ.radius, Math.PI, Math.PI), v1.point, v0.point);
        const ge2 = addEdge(v1.id, v0.id, c2, computeEdgeTolerance(c2, mA, mB));
        builtChainEdges.set(canonKey, {
          forwardEdges: [{ edge: ge1, sense: 'forward' }, { edge: ge2, sense: 'forward' }],
          axisFrame: { a: circ.normal, e1: U, e2: V },
          splitVerts: [v0, v1],
        });
        continue;
      }

      const oblique = detectObliquePlaneCyl(mA, mB);
      if (oblique) {
        const revReg = effectiveRegions[ch.regA].model.kind === 'cylinder' ? ch.regA : ch.regB;
        const frame = revFrameOf.get(revReg)!;
        const { e1: U, e2: V } = frame;
        const p0 = obliquePointOnCyl(oblique.pl, oblique.cy, U, V, 1, 0);
        const p1 = obliquePointOnCyl(oblique.pl, oblique.cy, U, V, -1, 0);
        const v0 = newFreeVertex(p0), v1 = newFreeVertex(p1);
        const halfArc = unitArc(Math.PI);
        const mapHalf = (c0: number, s0: number, id: string): Curve => {
          const cps = halfArc.pts.map(([x, y]) => {
            const X = x * c0 - y * s0, Y = x * s0 + y * c0;
            return obliquePointOnCyl(oblique.pl, oblique.cy, U, V, X, Y);
          });
          return { kind: 'curve', id, degree: 2, knots: halfArc.knots, controlPoints: cps, weights: halfArc.w };
        };
        const c1 = snapEndpointsToVertices(mapHalf(1, 0, `${idPrefix}_e${edges.length}`), v0.point, v1.point);
        const ge1 = addEdge(v0.id, v1.id, c1, computeEdgeTolerance(c1, mA, mB));
        const c2 = snapEndpointsToVertices(mapHalf(-1, 0, `${idPrefix}_e${edges.length}`), v1.point, v0.point);
        const ge2 = addEdge(v1.id, v0.id, c2, computeEdgeTolerance(c2, mA, mB));
        builtChainEdges.set(canonKey, {
          forwardEdges: [{ edge: ge1, sense: 'forward' }, { edge: ge2, sense: 'forward' }],
          axisFrame: frame,
          splitVerts: [v0, v1],
        });
        continue;
      }

      // General analytic closed loop: split in two halves
      const ring = ch.vIndices.slice(0, -1).map(vi => projectCornerToAnalytic(rawPos(vi), [mA, mB], Math.max(0.5, 4 * residualTol)));
      const halfIdx = Math.max(1, Math.floor(ring.length / 2));
      const v0 = newFreeVertex(ring[0]), v1 = newFreeVertex(ring[halfIdx]);
      const c1 = interpBsplineCurve3(`${idPrefix}_e${edges.length}`, ring.slice(0, halfIdx + 1));
      const ge1 = addEdge(v0.id, v1.id, snapEndpointsToVertices(c1, v0.point, v1.point), computeEdgeTolerance(c1, mA, mB));
      const c2 = interpBsplineCurve3(`${idPrefix}_e${edges.length}`, [...ring.slice(halfIdx), ring[0]]);
      const ge2 = addEdge(v1.id, v0.id, snapEndpointsToVertices(c2, v1.point, v0.point), computeEdgeTolerance(c2, mA, mB));
      builtChainEdges.set(canonKey, {
        forwardEdges: [{ edge: ge1, sense: 'forward' }, { edge: ge2, sense: 'forward' }],
      });
    }
  }

  // Helper to get oriented edge uses for a region's RawChain matching ch.vIndices order
  const chainUsesForRegion = (ch: RawChain): { edge: string; sense: 'forward' | 'reversed' }[] => {
    const canon = canonicalChains.get(ch.key)!;
    const built = builtChainEdges.get(ch.key)!;
    const list = built.forwardEdges;
    let sameDir: boolean;
    if (ch.hasCornerEnds) {
      sameDir = ch.vIndices[0] === canon.vIndices[0] && ch.vIndices[ch.vIndices.length - 1] === canon.vIndices[canon.vIndices.length - 1];
      if (ch.vIndices[0] === ch.vIndices[ch.vIndices.length - 1]) sameDir = ch.vIndices[1] === canon.vIndices[1];
    } else {
      // Compare second point of ring order against canonical ring
      const idx = canon.vIndices.indexOf(ch.vIndices[0]);
      const nxt = canon.vIndices[(idx + 1) % (canon.vIndices.length - 1)];
      sameDir = ch.vIndices[1] === nxt;
    }
    const ordered = sameDir ? list : [...list].reverse().map(u => ({
      edge: u.edge,
      sense: (u.sense === 'forward' ? 'reversed' : 'forward') as 'forward' | 'reversed',
    }));
    return ordered.map(u => ({ edge: u.edge.id, sense: u.sense }));
  };

  // Group raw chains of each region into closed boundary loops
  const assembleClosedLoopsForRegion = (regId: number): { uses: { edge: string; sense: 'forward' | 'reversed' }[] }[] => {
    const chains = regionChains[regId];
    if (!chains.length) return [];
    const usesPerChain = chains.map(chainUsesForRegion);
    // Group closed multi-chain rings by matching end vertex -> start vertex
    const remaining = new Set(usesPerChain.map((_, i) => i));
    const endV = (u: { edge: string; sense: 'forward' | 'reversed' }) => {
      const e = edgeById.get(u.edge)!;
      return u.sense === 'forward' ? e.v1 : e.v0;
    };
    const startV = (u: { edge: string; sense: 'forward' | 'reversed' }) => {
      const e = edgeById.get(u.edge)!;
      return u.sense === 'forward' ? e.v0 : e.v1;
    };
    const rings: { uses: { edge: string; sense: 'forward' | 'reversed' }[] }[] = [];
    while (remaining.size) {
      const firstIdx = remaining.values().next().value!;
      remaining.delete(firstIdx);
      const ring = [...usesPerChain[firstIdx]];
      for (;;) {
        const s0 = startV(ring[0]), eLast = endV(ring[ring.length - 1]);
        if (s0 === eLast) break;
        let matched = -1;
        for (const candIdx of remaining) {
          const cu = usesPerChain[candIdx];
          if (startV(cu[0]) === eLast) { matched = candIdx; break; }
        }
        if (matched < 0) break;
        remaining.delete(matched);
        ring.push(...usesPerChain[matched]);
      }
      rings.push({ uses: ring });
    }
    return rings;
  };

  const curveAreaVec = (uses: readonly { edge: string; sense: 'forward' | 'reversed' }[]): Point =>
    loopVectorArea(uses.map(u => ({ curve: edgeById.get(u.edge)!.curve, sense: u.sense })));

  const orientUses = (uses: readonly { edge: string; sense: 'forward' | 'reversed' }[], dir: Point) => {
    const area = curveAreaVec(uses);
    return dot(area, dir) >= 0 ? [...uses] : [...uses].reverse().map(u => ({
      edge: u.edge,
      sense: (u.sense === 'forward' ? 'reversed' : 'forward') as 'forward' | 'reversed',
    }));
  };

  const senseFor = (surface: Surface, outward: Point): 'forward' | 'reversed' =>
    dot(surfaceNormalAtCentre(surface), outward) >= 0 ? 'forward' : 'reversed';

  const faces: GraphFace[] = [];
  const faceReports: RecognizedFaceReport[] = [];

  for (const reg of effectiveRegions) {
    const m = reg.model;

    if (m.kind === 'plane') {
      const rings = assembleClosedLoopsForRegion(reg.id);
      if (!rings.length) continue;
      // Largest magnitude area loop is outer; remaining are inner holes
      const scored = rings.map(r => {
        const a = curveAreaVec(r.uses);
        return { uses: r.uses, mag: len(a) };
      }).sort((a, b) => b.mag - a.mag);

      const pts = uniqueVerticesOf(mesh, reg.tris);
      const fid = `${idPrefix}_f${faces.length}`;
      const surf = buildPlaneSurface(fid, m, pts);
      const loops: GraphLoopRef[] = scored.map((r, idx) => ({
        kind: idx === 0 ? 'outer' : 'inner',
        uses: orientUses(r.uses, idx === 0 ? m.normal : scale(m.normal, -1)),
      }));
      const isExplodedFacet = reg.fromUnrecognizedFacets === true;
      const desc = isExplodedFacet ? undefined : descriptorOf(m);
      const faceName = `${faceNamePrefix}${isExplodedFacet ? 'facets' : 'plane'}${reg.id}`;
      faces.push({ id: fid, name: faceName, surface: surf, sense: senseFor(surf, m.normal), analytic: desc, loops });
      faceReports.push({
        faceId: fid,
        name: faceName,
        kind: isExplodedFacet ? 'facets' : 'plane',
        triangleCount: reg.tris.length,
        maxVertexErrorMM: reg.maxErr,
        rmsVertexErrorMM: reg.rmsErr,
        ...(desc ? { analytic: desc } : {}),
      });
      continue;
    }

    if (m.kind === 'cylinder' || m.kind === 'cone' || m.kind === 'sphere') {
      const chains = regionChains[reg.id];
      const frame = revFrameOf.get(reg.id)!;
      const { e1: U, e2: V } = frame;
      const axis = m.kind === 'sphere' ? frame.a : m.axis;
      const refOrigin = m.kind === 'cylinder' ? m.origin : m.kind === 'cone' ? m.apex : m.center;
      const verts = uniqueVerticesOf(mesh, reg.tris);

      // Full closed sphere with zero boundary edges -> split into 2 hemispheres [0, pi] & [pi, 2*pi]
      if (m.kind === 'sphere' && chains.length === 0) {
        const southPt = add(m.center, scale(axis, -m.radius));
        const northPt = add(m.center, scale(axis, m.radius));
        const vS = newFreeVertex(southPt), vN = newFreeVertex(northPt);
        const meridian0 = snapEndpointsToVertices(circularArcCurve3(`${idPrefix}_e${edges.length}`, m.center, axis, U, m.radius, Math.PI, -Math.PI), southPt, northPt);
        // Note: from -axis (pi) via +U (pi/2) to +axis (0): in (axis, U) plane, vector is (-cos a)*axis? Actually axis=e_x, U=e_y: angle pi -> -axis, pi/2 -> +U, 0 -> +axis, sweep = -pi!
        const eM0 = addEdge(vS.id, vN.id, meridian0, scaleEdgeTol);
        const meridian1 = snapEndpointsToVertices(circularArcCurve3(`${idPrefix}_e${edges.length}`, m.center, axis, scale(U, -1), m.radius, Math.PI, -Math.PI), southPt, northPt);
        const eM1 = addEdge(vS.id, vN.id, meridian1, scaleEdgeTol);
        const desc = descriptorOf(m);
        for (const [k, [phi0, phi1]] of [[0, [0, Math.PI]], [1, [Math.PI, TAU]]] as const) {
          const fid = `${idPrefix}_f${faces.length}`;
          const surf = buildSphereSurface(fid, m, U, V, axis, phi0, phi1, -Math.PI / 2, Math.PI / 2);
          const pm = (phi0 + phi1) / 2;
          const outMid = scale(add(scale(U, Math.cos(pm)), scale(V, Math.sin(pm))), m.outward);
          const rawUses: { edge: string; sense: 'forward' | 'reversed' }[] = k === 0
            ? [{ edge: eM0.id, sense: 'forward' }, { edge: eM1.id, sense: 'reversed' }]
            : [{ edge: eM1.id, sense: 'forward' }, { edge: eM0.id, sense: 'reversed' }];
          const uses = orientUses(rawUses, outMid);
          faces.push({ id: fid, name: `${faceNamePrefix}sphere${reg.id}#${k + 1}`, surface: surf, sense: senseFor(surf, outMid), analytic: desc, loops: [{ kind: 'outer', uses }] });
          faceReports.push({ faceId: fid, name: `${faceNamePrefix}sphere${reg.id}#${k + 1}`, kind: 'sphere', triangleCount: Math.ceil(reg.tris.length / 2), maxVertexErrorMM: reg.maxErr, rmsVertexErrorMM: reg.rmsErr, analytic: desc });
        }
        continue;
      }

      // Check if all boundary chains are closed 360-deg periodic loops (possibly plus 1 pole apex for cone/dome)
      const allPeriodicClosed = chains.length > 0 && chains.every(ch => !ch.hasCornerEnds);
      if (allPeriodicClosed && (chains.length === 2 || chains.length === 1)) {
        // Compute axial height & split closed loops into half0 (0..pi) and half1 (pi..2pi)
        const loopInfo = chains.map(ch => {
          const uses = chainUsesForRegion(ch);
          // Evaluate midpoint of each half-edge to find which azimuth half it belongs to ([0, pi] vs [pi, 2*pi])
          const phiOfEdge = (u: { edge: string; sense: 'forward' | 'reversed' }) => {
            const c = edgeById.get(u.edge)!.curve;
            const [t0, t1] = curveDomain(c);
            const pt = evaluateCurve(c, 0.5 * (t0 + t1));
            const q = sub(pt, refOrigin);
            return normalizeAngle(Math.atan2(dot(q, V), dot(q, U)));
          };
          const pA = phiOfEdge(uses[0]), pB = phiOfEdge(uses[1]);
          const uFirstHalf = pA <= Math.PI ? uses[0] : uses[1];
          const uSecondHalf = pA <= Math.PI ? uses[1] : uses[0];
          const midPt = evaluateCurve(edgeById.get(uFirstHalf.edge)!.curve, 0.5);
          const hVal = dot(sub(midPt, refOrigin), axis);
          const built = builtChainEdges.get(ch.key)!;
          return { uses, uFirstHalf, uSecondHalf, hVal, splitVerts: built.splitVerts, midAngleFirst: pA <= Math.PI ? pA : pB };
        }).sort((a, b) => a.hVal - b.hVal);

        let hMin = Infinity, hMax = -Infinity;
        for (const p of verts) {
          const h = dot(sub(p, refOrigin), axis);
          if (h < hMin) hMin = h; if (h > hMax) hMax = h;
        }
        const desc = descriptorOf(m);

        if (loopInfo.length === 2 && loopInfo[0].splitVerts && loopInfo[1].splitVerts) {
          // Two closed loops (cylinder, cone frustum, or sphere zone): connect splitVerts[0..1] along phi=0 and phi=pi
          const bot = loopInfo[0], top = loopInfo[1];
          const seamCurve = (id: string, p0: Point, p1: Point): Curve => {
            if (m.kind !== 'sphere') return lineCurve(id, p0, p1);
            // Meridian arc on sphere between bottom lat and top lat
            const tOf = (pt: Point) => Math.atan2(dot(sub(pt, m.center), axis), len(sub(sub(pt, m.center), scale(axis, dot(sub(pt, m.center), axis)))));
            const lat0 = tOf(p0), lat1 = tOf(p1);
            const planeU = unit(sub(p0, add(m.center, scale(axis, dot(sub(p0, m.center), axis)))));
            return circularArcCurve3(id, m.center, planeU, axis, m.radius, lat0, lat1 - lat0);
          };
          const seam0 = addEdge(bot.splitVerts![0].id, top.splitVerts![0].id, seamCurve(`${idPrefix}_e${edges.length}`, bot.splitVerts![0].point, top.splitVerts![0].point), scaleEdgeTol);
          const seam1 = addEdge(bot.splitVerts![1].id, top.splitVerts![1].id, seamCurve(`${idPrefix}_e${edges.length}`, bot.splitVerts![1].point, top.splitVerts![1].point), scaleEdgeTol);

          // Orient each half loop cleanly against outward normal at half-face midpoint
          const makeChain = (halfIdx: 0 | 1) => {
            const bUse = halfIdx === 0 ? bot.uFirstHalf : bot.uSecondHalf;
            const tUse = halfIdx === 0 ? top.uFirstHalf : top.uSecondHalf;
            const bE = edgeById.get(bUse.edge)!, tE = edgeById.get(tUse.edge)!;
            const bStart = bUse.sense === 'forward' ? bE.v0 : bE.v1;
            const tStart = tUse.sense === 'forward' ? tE.v0 : tE.v1;
            const startIdx = bStart === bot.splitVerts![0].id ? 0 : 1;
            const endIdx = 1 - startIdx;
            const flipSense = (u: { edge: string; sense: 'forward' | 'reversed' }) =>
              ({ edge: u.edge, sense: (u.sense === 'forward' ? 'reversed' : 'forward') as 'forward' | 'reversed' });
            const endSeam = endIdx === 0 ? seam0 : seam1;
            const startSeam = startIdx === 0 ? seam0 : seam1;
            const wantTopStart = top.splitVerts![endIdx].id;
            const tRev = tStart === wantTopStart ? tUse : flipSense(tUse);
            return [
              bUse,
              { edge: endSeam.id, sense: 'forward' as const },
              tRev,
              { edge: startSeam.id, sense: 'reversed' as const },
            ];
          };

          for (const [k, [phi0, phi1]] of [[0, [0, Math.PI]], [1, [Math.PI, TAU]]] as const) {
            const fid = `${idPrefix}_f${faces.length}`;
            const surf = m.kind === 'cylinder'
              ? buildCylinderSurface(fid, m, U, V, phi0, phi1, hMin, hMax)
              : m.kind === 'cone'
                ? buildConeSurface(fid, m, U, V, phi0, phi1, hMin, hMax)
                : buildSphereSurface(fid, m, U, V, axis, phi0, phi1, -Math.PI / 2, Math.PI / 2);
            const pm = (phi0 + phi1) / 2;
            const rad = add(scale(U, Math.cos(pm)), scale(V, Math.sin(pm)));
            const outwardMid = m.kind === 'cone'
              ? scale(sub(scale(rad, Math.cos(m.halfAngle)), scale(axis, Math.sin(m.halfAngle))), m.outward)
              : scale(rad, m.outward);
            const rawUses = makeChain(k);
            // Fix winding if edge order didn't match endpoints cleanly: stitch directly by vertex matching
            const uses = orientUses(rawUses, outwardMid);
            faces.push({ id: fid, name: `${faceNamePrefix}${m.kind}${reg.id}#${k + 1}`, surface: surf, sense: senseFor(surf, outwardMid), analytic: desc, loops: [{ kind: 'outer', uses }] });
            faceReports.push({ faceId: fid, name: `${faceNamePrefix}${m.kind}${reg.id}#${k + 1}`, kind: m.kind, triangleCount: Math.ceil(reg.tris.length / 2), maxVertexErrorMM: reg.maxErr, rmsVertexErrorMM: reg.rmsErr, analytic: desc });
          }
          continue;
        }

        if (loopInfo.length === 1 && loopInfo[0].splitVerts && (m.kind === 'cone' || m.kind === 'sphere')) {
          // Single circular rim + pole apex (cone tip or spherical dome cap)
          const rim = loopInfo[0];
          const polePt = m.kind === 'cone'
            ? m.apex
            : (() => {
              // Sphere dome pole on opposite axial side of rim from sphere center
              const meanH = dot(sub(verts[0], m.center), axis);
              let sign = 0;
              for (const p of verts) sign += dot(sub(p, m.center), axis);
              return add(m.center, scale(axis, (sign >= meanH * 0 ? 1 : -1) * (sign >= 0 ? m.radius : -m.radius)));
            })();
          const vPole = newFreeVertex(polePt);
          const seamCurve = (id: string, p0: Point): Curve => {
            if (m.kind === 'cone') return lineCurve(id, p0, polePt);
            const tOf = (pt: Point) => Math.atan2(dot(sub(pt, m.center), axis), len(sub(sub(pt, m.center), scale(axis, dot(sub(pt, m.center), axis)))));
            const lat0 = tOf(p0), lat1 = tOf(polePt);
            const planeU = unit(sub(p0, add(m.center, scale(axis, dot(sub(p0, m.center), axis)))));
            return circularArcCurve3(id, m.center, planeU, axis, m.radius, lat0, lat1 - lat0);
          };
          const rimSplit = rim.splitVerts!;
          const seam0 = addEdge(rimSplit[0].id, vPole.id, seamCurve(`${idPrefix}_e${edges.length}`, rimSplit[0].point), scaleEdgeTol);
          const seam1 = addEdge(rimSplit[1].id, vPole.id, seamCurve(`${idPrefix}_e${edges.length}`, rimSplit[1].point), scaleEdgeTol);

          for (const [k, [phi0, phi1]] of [[0, [0, Math.PI]], [1, [Math.PI, TAU]]] as const) {
            const fid = `${idPrefix}_f${faces.length}`;
            const surf = m.kind === 'cone'
              ? buildConeSurface(fid, m, U, V, phi0, phi1, 0, hMax)
              : buildSphereSurface(fid, m, U, V, axis, phi0, phi1, -Math.PI / 2, Math.PI / 2);
            const pm = (phi0 + phi1) / 2;
            const rad = add(scale(U, Math.cos(pm)), scale(V, Math.sin(pm)));
            const outwardMid = m.kind === 'cone'
              ? scale(sub(scale(rad, Math.cos(m.halfAngle)), scale(axis, Math.sin(m.halfAngle))), m.outward)
              : scale(rad, m.outward);
            const arcU = k === 0 ? rim.uFirstHalf : rim.uSecondHalf;
            const eA = edgeById.get(arcU.edge)!;
            const aStart = arcU.sense === 'forward' ? eA.v0 : eA.v1;
            const firstSeam = aStart === rimSplit[0].id ? seam0 : seam1;
            const secondSeam = aStart === rimSplit[0].id ? seam1 : seam0;
            const rawUses: { edge: string; sense: 'forward' | 'reversed' }[] = [
              arcU,
              { edge: secondSeam.id, sense: 'forward' },
              { edge: firstSeam.id, sense: 'reversed' },
            ];
            const uses = orientUses(rawUses, outwardMid);
            faces.push({ id: fid, name: `${faceNamePrefix}${m.kind}${reg.id}#${k + 1}`, surface: surf, sense: senseFor(surf, outwardMid), analytic: desc, loops: [{ kind: 'outer', uses }] });
            faceReports.push({ faceId: fid, name: `${faceNamePrefix}${m.kind}${reg.id}#${k + 1}`, kind: m.kind, triangleCount: Math.ceil(reg.tris.length / 2), maxVertexErrorMM: reg.maxErr, rmsVertexErrorMM: reg.rmsErr, analytic: desc });
          }
          continue;
        }
      }

      // Partial cylinder/cone/sphere face with explicit boundary corners (e.g. fillet, notched shaft, partial slot)
      const rings = assembleClosedLoopsForRegion(reg.id);
      if (!rings.length) continue;
      // Compute azimuthal angles of vertices to determine [phi0, phi1]
      const phis = verts.map(p => {
        const q = sub(p, refOrigin);
        return normalizeAngle(Math.atan2(dot(q, V), dot(q, U)));
      }).sort((a, b) => a - b);
      // Largest angular gap defines outside of arc
      let maxGap = 0, gapStart = phis[phis.length - 1];
      for (let i = 0; i < phis.length; i++) {
        const next = i + 1 < phis.length ? phis[i + 1] : phis[0] + TAU;
        const g = next - phis[i];
        if (g > maxGap) { maxGap = g; gapStart = phis[i]; }
      }
      const phiStart = gapStart + maxGap;
      const phiSpan = Math.min(TAU - 1e-4, Math.max(0, TAU - maxGap));
      let hMin = Infinity, hMax = -Infinity;
      for (const p of verts) {
        const h = dot(sub(p, refOrigin), axis);
        if (h < hMin) hMin = h; if (h > hMax) hMax = h;
      }
      const scored = rings.map(r => ({ uses: r.uses, mag: len(curveAreaVec(r.uses)) })).sort((a, b) => b.mag - a.mag);
      // Sliver-to-facet fallback (#30276): when reconstruction squeezes a thin conic/curved patch degenerate
      // (tiny axial span, needle angular width, collapsed cone radius, or near-zero loop area), preserve it as
      // a clean facet face instead of emitting a degenerate conic surface that fails strict B-Rep validation.
      const isDegenerateAxial = (m.kind === 'cylinder' || m.kind === 'cone') && !(hMax - hMin > 1e-4 * mesh.extentMM);
      const isDegenerateConeRadius = m.kind === 'cone'
        && !(Math.max(Math.abs(hMin), Math.abs(hMax)) * Math.tan(m.halfAngle) > 1e-4 * mesh.extentMM);
      const isSliverWedge = !(phiSpan > 2e-3) || !(scored[0] && scored[0].mag > 1e-8 * mesh.extentMM * mesh.extentMM);
      if (!isDegenerateAxial && !isDegenerateConeRadius && !isSliverWedge) {
        const pm = phiStart + phiSpan * 0.5;
        const rad = add(scale(U, Math.cos(pm)), scale(V, Math.sin(pm)));
        const outwardMid = m.kind === 'cone'
          ? scale(sub(scale(rad, Math.cos(m.halfAngle)), scale(axis, Math.sin(m.halfAngle))), m.outward)
          : scale(rad, m.outward);
        const fid = `${idPrefix}_f${faces.length}`;
        const surf = m.kind === 'cylinder'
          ? buildCylinderSurface(fid, m, U, V, phiStart, phiStart + phiSpan, hMin, hMax)
          : m.kind === 'cone'
            ? buildConeSurface(fid, m, U, V, phiStart, phiStart + phiSpan, hMin, hMax)
            : buildSphereSurface(fid, m, U, V, axis, phiStart, phiStart + phiSpan, -Math.PI / 2, Math.PI / 2);
        const loops: GraphLoopRef[] = scored.map((r, idx) => ({
          kind: idx === 0 ? 'outer' : 'inner',
          uses: orientUses(r.uses, idx === 0 ? outwardMid : scale(outwardMid, -1)),
        }));
        const desc = descriptorOf(m);
        faces.push({ id: fid, name: `${faceNamePrefix}${m.kind}${reg.id}`, surface: surf, sense: senseFor(surf, outwardMid), analytic: desc, loops });
        faceReports.push({ faceId: fid, name: `${faceNamePrefix}${m.kind}${reg.id}`, kind: m.kind, triangleCount: reg.tris.length, maxVertexErrorMM: reg.maxErr, rmsVertexErrorMM: reg.rmsErr, analytic: desc });
        continue;
      }
      // Fall through to FacetPatch emitter below for degenerate sliver curved regions.
    }

    // FacetPatch (unrecognized freeform region preserved cleanly)
    const rings = assembleClosedLoopsForRegion(reg.id);
    if (!rings.length) continue;
    const localMap = new Map<number, number>();
    const fPos: number[] = [];
    const fIdx: number[] = [];
    const mapV = (vi: number) => {
      let li = localMap.get(vi);
      if (li === undefined) {
        li = fPos.length / 3;
        fPos.push(mesh.positions[3 * vi], mesh.positions[3 * vi + 1], mesh.positions[3 * vi + 2]);
        localMap.set(vi, li);
      }
      return li;
    };
    for (const t of reg.tris) fIdx.push(mapV(mesh.tris[3 * t]), mapV(mesh.tris[3 * t + 1]), mapV(mesh.tris[3 * t + 2]));
    const fid = `${idPrefix}_f${faces.length}`;
    const posArr = Float64Array.from(fPos);
    const patch: FacetPatch = { id: `${fid}_patch`, kind: 'facets', positions: posArr, indices: Uint32Array.from(fIdx), bounds: boundsOf(posArr) };
    const patchVec = facetVectorArea(patch);
    const scored = rings.map(r => ({ uses: r.uses, mag: len(curveAreaVec(r.uses)) })).sort((a, b) => b.mag - a.mag);
    const loops: GraphLoopRef[] = scored.map((r, idx) => ({
      kind: idx === 0 ? 'outer' : 'inner',
      uses: orientUses(r.uses, idx === 0 ? patchVec : scale(patchVec, -1)),
    }));
    faces.push({ id: fid, name: `${faceNamePrefix}facets${reg.id}`, surface: patch, sense: 'forward', loops });
    faceReports.push({ faceId: fid, name: `${faceNamePrefix}facets${reg.id}`, kind: 'facets', triangleCount: reg.tris.length, maxVertexErrorMM: 0, rmsVertexErrorMM: 0 });
  }

  // Name edges meaningfully by owner face names
  const owners = new Map<string, string[]>();
  for (const f of faces) {
    for (const l of f.loops) {
      for (const u of l.uses) {
        const list = owners.get(u.edge);
        if (list) list.push(f.name); else owners.set(u.edge, [f.name]);
      }
    }
  }
  const edgeBaseName = (id: string) => [...new Set(owners.get(id) ?? [id])].sort().join('|');
  const counts = new Map<string, number>(), seen = new Map<string, number>();
  for (const e of edges) {
    const base = edgeBaseName(e.id);
    counts.set(base, (counts.get(base) ?? 0) + 1);
  }
  const namedEdges = edges.map(e => {
    const base = edgeBaseName(e.id), idx = (seen.get(base) ?? 0) + 1;
    seen.set(base, idx);
    return { id: e.id, name: counts.get(base)! > 1 ? `${base}#${idx}` : base, curve: e.curve, vertices: [e.v0, e.v1] as [string, string], tolerance: e.tolerance };
  });

  // Snap endpoints of all curves tightly to final vertices
  const ptOf = new Map(vertices.map(v => [v.id, v.point]));
  for (const e of namedEdges) {
    const cp = e.curve.controlPoints as Point[];
    cp[0] = ptOf.get(e.vertices[0])!.slice() as Point;
    cp[cp.length - 1] = ptOf.get(e.vertices[1])!.slice() as Point;
  }

  // Invert face senses, loop winding, and analytic descriptors for nested void shells (#3644)
  // so void normals point inward into the cavity and contribute negative enclosed volume.
  const finalFaces: BrepFaceInput[] = faces.map((f): BrepFaceInput => {
    if (!mesh.isVoid) {
      return {
        id: f.id,
        name: f.name,
        surface: f.surface,
        sense: f.sense,
        ...(f.analytic ? { analytic: f.analytic } : {}),
        loops: f.loops as readonly BrepLoopInput[],
      };
    }
    const invAnalytic = invertDescriptor(f.analytic);
    return {
      id: f.id,
      name: f.name,
      surface: f.surface,
      sense: f.sense === 'forward' ? 'reversed' : 'forward',
      ...(invAnalytic ? { analytic: invAnalytic } : {}),
      loops: f.loops.map(l => ({
        kind: l.kind,
        uses: [...l.uses].reverse().map(u => ({
          edge: u.edge,
          sense: (u.sense === 'forward' ? 'reversed' : 'forward') as 'forward' | 'reversed',
        })),
      })),
    };
  });

  const finalFaceReports: RecognizedFaceReport[] = mesh.isVoid
    ? faceReports.map(fr => (fr.analytic ? { ...fr, analytic: invertDescriptor(fr.analytic) } : fr))
    : faceReports;

  const brep = buildBrep({
    source: { family: 'convert-mesh-to-cad', id: idPrefix },
    vertices: vertices.map(v => ({ id: v.id, point: v.point })),
    edges: namedEdges,
    bodies: [{
      id: `${idPrefix}_body`,
      kind: 'solid',
      shells: [{
        id: `${idPrefix}_shell`,
        closed: true,
        faces: finalFaces,
      }],
    }],
  });

  return { brep, faceReports: finalFaceReports };
}

/** Fallback: decompose any unrecognized curved `'facets'` regions into per-triangle planar patches if mixed `FacetPatch` boundaries exceed strict tolerances. */
function explodeFacetRegionsToPlanes(mesh: TriMesh, geom: TriGeom, regions: readonly RegionInfo[]): RegionInfo[] {
  const out: RegionInfo[] = [];
  for (const r of regions) {
    if (r.model.kind !== 'facets') {
      out.push(Object.assign({}, r, { id: out.length }));
      continue;
    }
    for (const t of r.tris) {
      const n: Point = [geom.normals[3 * t], geom.normals[3 * t + 1], geom.normals[3 * t + 2]];
      const o: Point = [geom.centroids[3 * t], geom.centroids[3 * t + 1], geom.centroids[3 * t + 2]];
      const { e1, e2 } = canonicalFrame(n);
      out.push({
        id: out.length,
        tris: [t],
        model: { kind: 'plane', origin: o, normal: n, uAxis: e1, vAxis: e2 },
        maxErr: r.maxErr,
        rmsErr: r.rmsErr,
        fromUnrecognizedFacets: true,
      });
    }
  }
  return out;
}

/** Merge multiple component B-reps into one B-rep document, attaching void shells onto their parent outer body (#3644). */
function combineBreps(id: string, comps: readonly Brep[], meta: readonly TriMesh[]): Brep {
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

/**
 * Converts a closed triangle mesh (raw `{ positions, indices }`, binary/ASCII STL bytes, OBJ text,
 * or faceted B-rep) into a watertight editable B-rep solid with recognized analytic plane, cylinder,
 * cone, and sphere NURBS faces (`strict: true` valid and directly exportable to STEP).
 */
export function convertMeshToCad(
  input: MeshToCadInput,
  options: ConvertMeshToCadOptions = {},
): MeshToCadResult {
  const id = options.id ?? 'mesh_cad';
  const planarAngleDeg = options.planarAngleDeg ?? 2.5;
  const smoothAngleDeg = options.smoothAngleDeg ?? 42;
  const minCurvedTriangles = options.minCurvedTriangles ?? 6;
  const keepUnrecognizedFacets = options.keepUnrecognizedFacets ?? true;
  const checkSelfIntersections = options.checkSelfIntersections ?? true;

  const { positions: rawPos, indices: rawIdx } = extractInputSoup(input);
  const components = preprocessMesh(rawPos, rawIdx, options.weldToleranceMM, checkSelfIntersections);

  const builtBreps: Brep[] = [];
  const allFaceReports: RecognizedFaceReport[] = [];
  const unrecognizedClusters: UnrecognizedMeshCluster[] = [];
  const warnings: string[] = [];
  let totalWeldedVerts = 0;
  let volumeMeshMm3 = 0;
  let areaMeshMm2 = 0;

  for (let c = 0; c < components.length; c++) {
    const mesh = components[c];
    totalWeldedVerts += mesh.vertexCount;
    volumeMeshMm3 += mesh.signedVolumeMM3;
    areaMeshMm2 += mesh.areaMM2;
    const geom = buildTriGeom(mesh);
    const residualTol = options.residualToleranceMM ?? Math.max(0.008, 3e-4 * mesh.extentMM);
    const regions = segmentAndFitMesh(mesh, geom, planarAngleDeg, smoothAngleDeg, residualTol, minCurvedTriangles);
    const compId = components.length > 1 ? `${id}_p${c}` : id;
    const faceNamePrefix = components.length > 1 ? `p${c}_` : '';
    let activeRegions: readonly RegionInfo[] = regions;
    let usedExplodedFallback = false;

    let built: { brep: Brep; faceReports: RecognizedFaceReport[] };
    try {
      built = buildComponentBrep(compId, mesh, geom, regions, residualTol, !keepUnrecognizedFacets, faceNamePrefix);
      let chk = checkBrep(built.brep, { strict: true });
      if (!chk.valid && keepUnrecognizedFacets) {
        // Targeted sliver-to-facet demotion (#30276): demote any offending or thin curved/conic regions
        // to FacetPatch while keeping all healthy analytic faces intact.
        const issueText = chk.issues.join('\n');
        const badRegionIds = new Set<number>();
        for (const r of regions) {
          if (r.model.kind === 'cone' || r.model.kind === 'cylinder' || r.model.kind === 'sphere') {
            if (issueText.includes(`${faceNamePrefix}${r.model.kind}${r.id}`)) badRegionIds.add(r.id);
          }
        }
        if (badRegionIds.size === 0) {
          for (const r of regions) {
            if (r.model.kind === 'cone' || r.model.kind === 'cylinder' || r.model.kind === 'sphere') {
              let regArea = 0;
              for (const t of r.tris) regArea += geom.areas[t];
              if (regArea < 1e-3 * mesh.extentMM * mesh.extentMM || r.tris.length <= minCurvedTriangles + 2) {
                badRegionIds.add(r.id);
              }
            }
          }
        }
        if (badRegionIds.size > 0) {
          const demoted: RegionInfo[] = regions.map(r => (
            badRegionIds.has(r.id) ? Object.assign({}, r, { model: { kind: 'facets' as const }, maxErr: 0, rmsErr: 0 }) : r
          ));
          try {
            const retried = buildComponentBrep(compId, mesh, geom, demoted, residualTol, false, faceNamePrefix);
            const rChk = checkBrep(retried.brep, { strict: true });
            if (rChk.valid) {
              built = retried;
              activeRegions = demoted;
              chk = rChk;
              warnings.push(`Demoted ${badRegionIds.size} thin/ill-conditioned curved region(s) to FacetPatch to maintain strict B-Rep validity.`);
            }
          } catch {
            // Fall through to exploded-facet fallback below.
          }
        }
      }
      if (!chk.valid && keepUnrecognizedFacets) {
        const explodedRegions: RegionInfo[] = regions.map(r => (
          r.model.kind === 'plane' ? r : { ...r, model: { kind: 'facets' }, maxErr: 0, rmsErr: 0 }
        ));
        try {
          const fallback = buildComponentBrep(compId, mesh, geom, explodedRegions, residualTol, true, faceNamePrefix);
          if (checkBrep(fallback.brep, { strict: true }).valid) {
            built = fallback;
            activeRegions = explodedRegions;
            usedExplodedFallback = true;
          } else {
            built = buildComponentBrep(compId, mesh, geom, regions, residualTol, true, faceNamePrefix);
            usedExplodedFallback = true;
          }
        } catch {
          built = buildComponentBrep(compId, mesh, geom, regions, residualTol, true, faceNamePrefix);
          usedExplodedFallback = true;
        }
      }
    } catch {
      // Fallback: triangulated exact planar B-rep preserves strict validity cleanly
      const allFacets: RegionInfo[] = regions.map(r => ({ ...r, model: { kind: 'facets' }, maxErr: 0, rmsErr: 0 }));
      try {
        built = buildComponentBrep(compId, mesh, geom, regions, residualTol, true, faceNamePrefix);
        if (!checkBrep(built.brep, { strict: true }).valid) {
          built = buildComponentBrep(compId, mesh, geom, allFacets, residualTol, true, faceNamePrefix);
          activeRegions = allFacets;
        }
      } catch {
        built = buildComponentBrep(compId, mesh, geom, allFacets, residualTol, true, faceNamePrefix);
        activeRegions = allFacets;
      }
      usedExplodedFallback = true;
    }

    // Explicitly record every unrecognized cluster (never silently pretend freeform facets are analytic).
    const faceReportByName = new Map(built.faceReports.map(fr => [fr.name, fr]));
    for (const r of activeRegions) {
      if (r.model.kind !== 'facets') continue;
      let regArea = 0;
      for (const t of r.tris) regArea += geom.areas[t];
      const fname = `${faceNamePrefix}facets${r.id}`;
      const matched = faceReportByName.get(fname);
      unrecognizedClusters.push({
        clusterId: r.id,
        faceId: matched?.faceId ?? `${compId}_unrecognized_${r.id}`,
        faceName: matched?.name ?? fname,
        triangleCount: r.tris.length,
        areaMm2: +regArea.toFixed(6),
        reason: usedExplodedFallback
          ? 'Unrecognized non-analytic cluster fell back to triangulated planar faces for strict manifold closure.'
          : 'Surface cluster did not match plane, cylinder, cone, or sphere within residual tolerance; preserved as FacetPatch.',
      });
    }
    if (usedExplodedFallback) {
      warnings.push(`Component ${compId}: unrecognized non-analytic region(s) required triangulated fallback to preserve strict manifold validity.`);
    }

    builtBreps.push(built.brep);
    allFaceReports.push(...built.faceReports);
  }

  const combinedBrep = combineBreps(id, builtBreps, components);
  const brep = attachOperationLineage(combinedBrep, [], id, 'convert-mesh-to-cad');
  const reportCheck = checkBrep(brep, { strict: true });
  if (!reportCheck.valid) {
    throw new BrepError(
      'GEOMETRY',
      `convertMeshToCad: reconstructed B-rep failed strict validation: ${reportCheck.issues[0]}`,
      undefined,
      undefined,
      {
        diagnosticCode: 'RECONSTRUCTION_INVALID',
        recoveryHint: 'Inspect input mesh quality or relax residualToleranceMM before re-running mesh conversion.',
        context: { issues: reportCheck.issues.slice(0, 8) },
      },
    );
  }

  const counts = { plane: 0, cylinder: 0, cone: 0, sphere: 0, facets: 0 };
  let maxErr = 0;
  let weightedSqErrSum = 0;
  let analyticTriWeightSum = 0;
  for (const fr of allFaceReports) {
    counts[fr.kind]++;
    if (fr.kind !== 'facets') {
      if (fr.maxVertexErrorMM > maxErr) maxErr = fr.maxVertexErrorMM;
      const w = Math.max(1, fr.triangleCount);
      weightedSqErrSum += fr.rmsVertexErrorMM * fr.rmsVertexErrorMM * w;
      analyticTriWeightSum += w;
    }
  }
  const rmsFitResidualMm = analyticTriWeightSum > 0 ? Math.sqrt(weightedSqErrSum / analyticTriWeightSum) : 0;
  const unrecognizedTriangleCount = unrecognizedClusters.reduce((s, cl) => s + cl.triangleCount, 0);
  if (unrecognizedTriangleCount > 0) {
    warnings.push(
      `Recognized ${allFaceReports.length - counts.facets} analytic face(s), but ${unrecognizedClusters.length} cluster(s) (${unrecognizedTriangleCount} triangle(s)) did not fit plane/cylinder/cone/sphere.`,
    );
  }

  const volumeBrepMm3 = brepSignedVolumeFast(brep);
  const areaBrepMm2 = brepSurfaceArea(brep);
  const volumeRelError = Math.abs(volumeBrepMm3 - volumeMeshMm3) / Math.max(Math.abs(volumeMeshMm3), 1e-12);
  const areaRelError = Math.abs(areaBrepMm2 - areaMeshMm2) / Math.max(Math.abs(areaMeshMm2), 1e-12);

  const analyticFaces = allFaceReports.length - counts.facets;
  return {
    brep,
    report: {
      inputTriangles: components.reduce((s, m) => s + m.triCount, 0),
      weldedVertices: totalWeldedVerts,
      bodyCount: brep.bodies.length,
      faceCount: brep.faces.length,
      analyticFaces,
      facetFaces: counts.facets,
      primitives: counts,
      maxVertexErrorMM: maxErr,
      maxFitResidualMm: maxErr,
      rmsFitResidualMm,
      volumeMeshMm3,
      volumeBrepMm3,
      volumeRelError,
      areaMeshMm2,
      areaBrepMm2,
      areaRelError,
      unrecognizedClusters,
      unrecognizedTriangleCount,
      warnings,
      watertight: brep.shells.every(s => s.closed),
      strictValid: reportCheck.valid,
      stepReady: reportCheck.valid,
      faces: allFaceReports,
    },
  };
}

/**
 * Non-throwing structured `mesh.convert` entry point (#3608):
 * Validates watertightness/self-intersections, fits analytic surfaces (plane, cylinder, sphere, cone),
 * explicitly reports any unrecognized regions and mesh-vs-B-Rep volume/area accuracy, and returns a
 * structured `KernelDiagnostic` on refusal without throwing.
 */
export function meshConvert(
  input: MeshToCadInput,
  options: ConvertMeshToCadOptions = {},
): MeshConvertReport {
  try {
    const res = convertMeshToCad(input, options);
    const rep = res.report;
    return {
      ok: true,
      body: res.brep,
      brep: res.brep,
      report: rep,
      recognizedFaces: {
        plane: rep.primitives.plane,
        cylinder: rep.primitives.cylinder,
        sphere: rep.primitives.sphere,
        cone: rep.primitives.cone,
      },
      unrecognizedClusters: rep.unrecognizedClusters,
      unrecognizedTriangleCount: rep.unrecognizedTriangleCount,
      volumeMeshMm3: rep.volumeMeshMm3,
      volumeBrepMm3: rep.volumeBrepMm3,
      volumeRelError: rep.volumeRelError,
      areaMeshMm2: rep.areaMeshMm2,
      areaBrepMm2: rep.areaBrepMm2,
      areaRelError: rep.areaRelError,
      maxFitResidualMm: rep.maxFitResidualMm,
      rmsFitResidualMm: rep.rmsFitResidualMm,
      warnings: rep.warnings,
      diagnostic: null,
    };
  } catch (err) {
    const diag: KernelDiagnostic = kernelDiagnosticOf(err) ?? {
      diagnosticCode: 'MESH_CONVERT_FAILED',
      recoveryHint: err instanceof Error ? err.message : String(err),
    };
    return {
      ok: false,
      body: null,
      brep: null,
      report: null,
      recognizedFaces: { plane: 0, cylinder: 0, sphere: 0, cone: 0 },
      unrecognizedClusters: [],
      unrecognizedTriangleCount: 0,
      volumeMeshMm3: 0,
      volumeBrepMm3: 0,
      volumeRelError: 0,
      areaMeshMm2: 0,
      areaBrepMm2: 0,
      areaRelError: 0,
      maxFitResidualMm: 0,
      rmsFitResidualMm: 0,
      warnings: [],
      diagnostic: diag,
    };
  }
}

/** Namespace entrypoint `mesh.convert(...)` for watertight triangle-mesh → analytic B-Rep conversion (#3608). */
export const mesh = Object.freeze({
  convert: meshConvert,
});
