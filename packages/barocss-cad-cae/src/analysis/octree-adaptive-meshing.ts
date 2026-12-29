/**
 * Deterministic Octree Adaptive Volumetric Mesher with Curvature / Wall-Distance / Thin-Gap
 * Auto-Refinement, 26-Neighbor 2:1 Balancing, Conforming Tet4 Extraction & Quality Gate (#4865).
 *
 * Pure TypeScript, zero Node-only dependencies (runs identically in browser, Web Worker, and Node).
 * Reuses `analyzeTriangleMeshQuality` for input/boundary surface diagnostics and emits a conforming
 * `FeaMesh3D` (`elementKind: 'tet4'`) directly consumable by `solveStructuralFea3D` and solver bridges.
 *
 * Note: Boundary-layer anisotropic prism layers are intentionally separated into a follow-up stage
 * (`generationMetadata.boundaryLayerPrismsDeferred = true`).
 */
import type { Brep, Vec3 } from '@barocss/cad';
import { tessellateBrep } from '@barocss/cad/brep';
import {
  analyzeTriangleMeshQuality,
  type TriangleMeshQualityReport,
} from '../geometry-cam/mesh-smoothing-quality.js';
import type { FeaMesh3D } from './structural-fea.js';

export const OCTREE_ADAPTIVE_MESH_SCHEMA = 'barocss-octree-adaptive-mesh' as const;
export const OCTREE_ADAPTIVE_MESH_VERSION = 1 as const;

export const DEFAULT_OCTREE_QUALITY_LIMITS = Object.freeze({
  maxSkewness: 0.85,
  maxAspectRatio: 8.0,
  maxVolumeChangeRatio: 6.0,
});

const HARD_MAX_LEVEL = 7;
const DEFAULT_AUTO_MAX_LEVEL_CAP = 5;
const DEFAULT_MAX_CELLS = 6_000;
const HARD_MAX_CELLS = 120_000;
const DEFAULT_CURVATURE_ANGLE_RAD = 0.35;
const DEFAULT_WALL_BAND_FACTOR = 0.75;
const DEFAULT_GAP_CELLS_TARGET = 2.0;
const DEFAULT_MAX_QUALITY_PASSES = 3;

export type OctreeMeshingErrorCode =
  | 'INVALID_GEOMETRY'
  | 'NON_FINITE_GEOMETRY'
  | 'NON_WATERTIGHT_SURFACE'
  | 'DEGENERATE_GEOMETRY'
  | 'INVALID_CONFIG'
  | 'EMPTY_DOMAIN'
  | 'QUALITY_GATE_FAILED';

export class OctreeMeshingError extends Error {
  readonly code: OctreeMeshingErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: OctreeMeshingErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(`[${code}] ${message}`);
    this.name = 'OctreeMeshingError';
    this.code = code;
    this.details = details;
  }
}

export interface OctreeSurfaceMeshInput {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
}

export type OctreeDomainMode = 'solid' | 'fluid_enclosure';

export interface OctreeQualityLimits {
  /** Maximum allowable tetrahedral equilateral volume skewness in `(0, 1)` (default: `0.85`). */
  readonly maxSkewness?: number;
  /** Maximum allowable tetrahedral circumradius/(3*inradius) aspect ratio `>= 1` (default: `8.0`). */
  readonly maxAspectRatio?: number;
  /** Maximum allowable face-adjacent tetrahedron volume ratio `>= 1` (default: `6.0`). */
  readonly maxVolumeChangeRatio?: number;
}

export interface OctreeAdaptiveMeshInput {
  /** Watertight B-Rep solid to mesh. */
  readonly brep?: Brep;
  /** Multiple watertight B-Rep solids (e.g., thin-gap multi-body assembly). */
  readonly breps?: readonly Brep[];
  /** Closed watertight triangle surface mesh to mesh. */
  readonly surfaceMesh?: OctreeSurfaceMeshInput;
  /** Multiple closed triangle surface meshes (e.g., multi-body gap channel). */
  readonly surfaceMeshes?: readonly OctreeSurfaceMeshInput[];
  /**
   * Volumetric domain mode:
   * - `'solid'` (default): meshes the interior of the solid body/bodies.
   * - `'fluid_enclosure'`: meshes the fluid space inside a padded enclosure box surrounding the bodies.
   */
  readonly domainMode?: OctreeDomainMode;
  /** Padding ratio around input bounding box for `'fluid_enclosure'` mode (default: `0.25`). */
  readonly enclosurePaddingRatio?: number;
  /** Minimum octree depth `>= 0` (default: `1`). */
  readonly minLevel?: number;
  /** Maximum octree depth in `[minLevel, 7]` (default: auto-determined from curvature & thin gaps). */
  readonly maxLevel?: number;
  /** Hard octree leaf cell budget in `[8, 120000]` (default: `24000`). */
  readonly maxCells?: number;
  /** Curvature angle threshold `kappa * h` in radians triggering refinement (default: `0.35`). */
  readonly curvatureAngleLimitRad?: number;
  /** Wall-distance band multiplier `d_wall <= wallBandFactor * h` (default: `1.15`). */
  readonly wallBandFactor?: number;
  /** Minimum target cell count spanning detected thin walls / gaps (default: `2.0`). */
  readonly gapCellsTarget?: number;
  /** Quality gate limits enforced on the resulting volume mesh. */
  readonly qualityLimits?: OctreeQualityLimits;
  /** Maximum automatic remediation passes (local refinement + smart Laplacian relaxation, default: `3`). */
  readonly maxQualityPasses?: number;
  /** When `true`, throw `OctreeMeshingError('QUALITY_GATE_FAILED')` if quality gate fails. */
  readonly throwOnQualityFailure?: boolean;
}

export interface OctreeMetricDistribution {
  readonly min: number;
  readonly max: number;
  readonly mean: number;
  readonly p95: number;
}

export interface OctreeQualityMetrics {
  readonly skewness: OctreeMetricDistribution;
  readonly aspectRatio: OctreeMetricDistribution;
  readonly volumeChangeRatio: OctreeMetricDistribution;
  readonly minElementVolumeMM3: number;
  readonly maxElementVolumeMM3: number;
  readonly invertedElementCount: number;
}

export interface OctreeQualityFailure {
  readonly metric: 'skewness' | 'aspectRatio' | 'volumeChangeRatio' | 'invertedElements';
  readonly observed: number;
  readonly limit: number;
  readonly violatingCount: number;
  readonly message: string;
}

export interface OctreeQualityRemediationPass {
  readonly pass: number;
  readonly action: 'local_refinement' | 'laplacian_relaxation';
  readonly worstSkewnessBefore: number;
  readonly worstSkewnessAfter: number;
  readonly worstAspectRatioBefore: number;
  readonly worstAspectRatioAfter: number;
  readonly worstVolumeChangeBefore: number;
  readonly worstVolumeChangeAfter: number;
  readonly improved: boolean;
}

export interface OctreeQualityGateReport {
  readonly passed: boolean;
  readonly limits: {
    readonly maxSkewness: number;
    readonly maxAspectRatio: number;
    readonly maxVolumeChangeRatio: number;
  };
  readonly remediationPassesRun: number;
  readonly remediationHistory: readonly OctreeQualityRemediationPass[];
  readonly failures: readonly OctreeQualityFailure[];
}

export interface OctreeMeshStats {
  readonly octreeLeafCount: number;
  readonly occupiedLeafCount: number;
  readonly nodeCount: number;
  readonly elementCount: number;
  readonly boundaryTriangleCount: number;
  readonly minLevel: number;
  readonly maxLevel: number;
  readonly achievedMinLevel: number;
  readonly achievedMaxLevel: number;
  readonly levelHistogram: Readonly<Record<number, number>>;
  readonly maxNeighborLevelDiff: number;
  readonly is2To1Balanced: boolean;
  readonly totalVolumeMM3: number;
  readonly inputVolumeMM3: number;
  readonly volumeRelativeError: number;
  readonly boundsMM: readonly [Vec3, Vec3];
  readonly refinementTriggers: {
    readonly curvatureCells: number;
    readonly wallDistanceCells: number;
    readonly thinGapCells: number;
    readonly balanceCells: number;
  };
  readonly detectedFeatures: {
    readonly minCurvatureRadiusMM: number | null;
    readonly maxCurvaturePerMM: number;
    readonly minGapOrThicknessMM: number | null;
    readonly autoMaxLevel: number;
  };
  readonly qualityDistribution: OctreeQualityMetrics;
  readonly generationMetadata: {
    readonly algorithm: 'octree-2to1-conforming-tet4';
    readonly domainMode: OctreeDomainMode;
    readonly boundaryLayerPrismsDeferred: true;
    readonly inputWindingNormalized: boolean;
    readonly generationTimeMs: number;
    readonly deterministicConfigHash: string;
    readonly meshDigest: string;
  };
}

export interface OctreeAdaptiveMeshResult {
  readonly schema: typeof OCTREE_ADAPTIVE_MESH_SCHEMA;
  readonly version: typeof OCTREE_ADAPTIVE_MESH_VERSION;
  readonly status: 'ok' | 'quality_gate_failed';
  readonly mesh: FeaMesh3D;
  readonly inputSurfaceQuality: TriangleMeshQualityReport;
  readonly surfaceQuality: TriangleMeshQualityReport;
  readonly stats: OctreeMeshStats;
  readonly qualityGate: OctreeQualityGateReport;
}

export interface ReproducibleAnalysisWithMesh<TAnalysis> {
  readonly analysis: TAnalysis;
  readonly meshStats: OctreeMeshStats;
  readonly qualityGate: OctreeQualityGateReport;
}

// ---------------------------------------------------------------------------
// Deterministic hashing (pure-TS 64-bit FNV-1a pair -> 16-hex digest)
// ---------------------------------------------------------------------------

function fnv64UpdateBytes(h: [number, number], bytes: Uint8Array): void {
  let h1 = h[0];
  let h2 = h[1];
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    h1 ^= b;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= b;
    h2 = Math.imul(h2, 0x01000193) >>> 0;
    h2 = (h2 ^ (h1 >>> 7)) >>> 0;
  }
  h[0] = h1;
  h[1] = h2;
}

function fnv64Text(text: string): string {
  const h: [number, number] = [0x811c9dc5, 0x050c5d1f];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h[0] ^= c & 0xff;
    h[0] = Math.imul(h[0], 0x01000193) >>> 0;
    h[1] ^= (c >>> 8) & 0xff;
    h[1] = Math.imul(h[1], 0x01000193) >>> 0;
    h[1] = (h[1] ^ (h[0] >>> 7)) >>> 0;
  }
  return h[0].toString(16).padStart(8, '0') + h[1].toString(16).padStart(8, '0');
}

function computeMeshDigest(
  nodes: Float64Array,
  elements: Uint32Array,
  levelHistogram: Readonly<Record<number, number>>,
): string {
  const h: [number, number] = [0x811c9dc5, 0x050c5d1f];
  // Quantize coordinates cleanly to float64 IEEE bytes after normalizing -0 -> +0
  const normNodes = new Float64Array(nodes.length);
  for (let i = 0; i < nodes.length; i++) {
    const v = nodes[i];
    normNodes[i] = v === 0 ? 0 : Math.round(v * 1e9) / 1e9;
  }
  fnv64UpdateBytes(h, new Uint8Array(normNodes.buffer, normNodes.byteOffset, normNodes.byteLength));
  fnv64UpdateBytes(h, new Uint8Array(elements.buffer, elements.byteOffset, elements.byteLength));
  const histStr = Object.keys(levelHistogram)
    .map(Number)
    .sort((a, b) => a - b)
    .map((k) => `${k}:${levelHistogram[k]}`)
    .join(',');
  for (let i = 0; i < histStr.length; i++) {
    const c = histStr.charCodeAt(i);
    h[0] ^= c;
    h[0] = Math.imul(h[0], 0x01000193) >>> 0;
    h[1] = (h[1] ^ (h[0] >>> 7)) >>> 0;
  }
  return h[0].toString(16).padStart(8, '0') + h[1].toString(16).padStart(8, '0');
}

function round6(v: number): number {
  if (!Number.isFinite(v)) return v;
  const r = Math.round(v * 1e6) / 1e6;
  return r === 0 ? 0 : r;
}

// ---------------------------------------------------------------------------
// Surface geometry preparation, validation & feature detection
// ---------------------------------------------------------------------------

interface SurfaceMeshData {
  readonly positions: Float64Array;
  readonly indices: Uint32Array;
  readonly triCount: number;
  readonly triNormals: Float64Array;
  readonly triCentroids: Float64Array;
  readonly triMinX: Float64Array;
  readonly triMaxX: Float64Array;
  readonly triMinY: Float64Array;
  readonly triMaxY: Float64Array;
  readonly triMinZ: Float64Array;
  readonly triMaxZ: Float64Array;
  readonly triCurvature: Float64Array;
  readonly triLfs: Float64Array;
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
  readonly inputVolumeMM3: number;
  readonly inputSurfaceQuality: TriangleMeshQualityReport;
  readonly inputWindingNormalized: boolean;
  readonly minCurvatureRadiusMM: number | null;
  readonly maxCurvaturePerMM: number;
  readonly minGapOrThicknessMM: number | null;
}

/**
 * 27-neighbor spatial vertex welding (tolerance-straddling safe across `(k + 0.5) * tol`).
 * Welds split face vertices from B-Rep tessellation into a watertight manifold surface while
 * filtering degenerate collapsed triangles (`i0 === i1 || i1 === i2 || i2 === i0`).
 */
function weldSurfaceMesh27(
  rawPositions: Float64Array,
  rawIndices: Uint32Array,
  tolerance = 1e-5,
): { positions: Float64Array; indices: Uint32Array } {
  const tolSq = tolerance * tolerance;
  const invTol = 1 / tolerance;
  const buckets = new Map<string, number[]>();
  const weldedCoords: number[] = [];
  const nv = rawPositions.length / 3;
  const remap = new Uint32Array(nv);

  for (let v = 0; v < nv; v++) {
    const x = rawPositions[v * 3];
    const y = rawPositions[v * 3 + 1];
    const z = rawPositions[v * 3 + 2];
    const cx = Math.floor(x * invTol);
    const cy = Math.floor(y * invTol);
    const cz = Math.floor(z * invTol);

    let matched = -1;
    let bestD2 = tolSq;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const list = buckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (!list) continue;
          for (let k = 0; k < list.length; k++) {
            const idx = list[k];
            const ex = x - weldedCoords[idx * 3];
            const ey = y - weldedCoords[idx * 3 + 1];
            const ez = z - weldedCoords[idx * 3 + 2];
            const d2 = ex * ex + ey * ey + ez * ez;
            if (d2 <= bestD2) {
              bestD2 = d2;
              matched = idx;
            }
          }
        }
      }
    }

    if (matched >= 0) {
      remap[v] = matched;
    } else {
      const nextIdx = weldedCoords.length / 3;
      weldedCoords.push(x, y, z);
      remap[v] = nextIdx;
      const homeKey = `${cx},${cy},${cz}`;
      const list = buckets.get(homeKey);
      if (list) list.push(nextIdx);
      else buckets.set(homeKey, [nextIdx]);
    }
  }

  const outIdx: number[] = [];
  const nt = rawIndices.length / 3;
  for (let t = 0; t < nt; t++) {
    const a = remap[rawIndices[t * 3]];
    const b = remap[rawIndices[t * 3 + 1]];
    const c = remap[rawIndices[t * 3 + 2]];
    if (a === b || b === c || c === a) continue;
    outIdx.push(a, b, c);
  }

  return {
    positions: new Float64Array(weldedCoords),
    indices: new Uint32Array(outIdx),
  };
}

function validateAndMergeSurfaces(input: OctreeAdaptiveMeshInput): {
  positions: Float64Array;
  indices: Uint32Array;
  analyticMinRadiusMM: number | null;
  inputWindingNormalized: boolean;
  inputSurfaceQuality: TriangleMeshQualityReport;
} {
  const rawMeshes: { mesh: OctreeSurfaceMeshInput; weld: boolean }[] = [];
  let analyticMinRadiusMM: number | null = null;

  const collectBrep = (b: Brep, label: string): void => {
    if (!b || typeof b !== 'object' || !Array.isArray(b.faces)) {
      throw new OctreeMeshingError('INVALID_GEOMETRY', `${label}: invalid B-Rep object.`);
    }
    for (const face of b.faces) {
      const a = face.analytic;
      if (!a) continue;
      let r: number | null = null;
      if (a.kind === 'cylinder' || a.kind === 'sphere') r = a.radius;
      else if (a.kind === 'torus') r = Math.min(a.majorRadius, a.minorRadius);
      else if (a.kind === 'cone' && Number.isFinite(a.radius) && a.radius > 1e-4) r = a.radius;
      if (r !== null && Number.isFinite(r) && r > 1e-4) {
        analyticMinRadiusMM = analyticMinRadiusMM === null ? r : Math.min(analyticMinRadiusMM, r);
      }
    }
    const tess = tessellateBrep(b);
    rawMeshes.push({ mesh: { positions: tess.positions, indices: tess.indices }, weld: true });
  };

  if (input.brep) collectBrep(input.brep, 'brep');
  if (input.breps) {
    for (let i = 0; i < input.breps.length; i++) collectBrep(input.breps[i], `breps[${i}]`);
  }
  if (input.surfaceMesh) rawMeshes.push({ mesh: input.surfaceMesh, weld: true });
  if (input.surfaceMeshes) {
    for (const m of input.surfaceMeshes) rawMeshes.push({ mesh: m, weld: true });
  }

  if (rawMeshes.length === 0) {
    throw new OctreeMeshingError(
      'INVALID_GEOMETRY',
      'At least one B-Rep (brep/breps) or closed triangle mesh (surfaceMesh/surfaceMeshes) is required.',
    );
  }

  const weldedParts: { positions: Float64Array; indices: Uint32Array }[] = [];
  let totalFloats = 0;
  let totalIdx = 0;
  let inputWindingNormalized = false;

  for (let m = 0; m < rawMeshes.length; m++) {
    const { mesh, weld } = rawMeshes[m];
    if (!mesh || !mesh.positions || !mesh.indices) {
      throw new OctreeMeshingError('INVALID_GEOMETRY', `surfaceMesh[${m}] is missing positions or indices.`);
    }
    if (mesh.positions.length < 9 || mesh.positions.length % 3 !== 0) {
      throw new OctreeMeshingError('INVALID_GEOMETRY', `surfaceMesh[${m}].positions length must be a multiple of 3 (>= 9).`);
    }
    if (mesh.indices.length < 12 || mesh.indices.length % 3 !== 0) {
      throw new OctreeMeshingError('DEGENERATE_GEOMETRY', `surfaceMesh[${m}].indices must contain at least 4 triangles to enclose a 3D volume.`);
    }

    const nv = mesh.positions.length / 3;
    const rawPos = new Float64Array(mesh.positions.length);
    for (let i = 0; i < mesh.positions.length; i++) {
      const v = mesh.positions[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        throw new OctreeMeshingError(
          'NON_FINITE_GEOMETRY',
          `surfaceMesh[${m}].positions[${i}] is non-finite (${String(v)}).`,
        );
      }
      rawPos[i] = v === 0 ? 0 : v;
    }

    const nt = mesh.indices.length / 3;
    const rawIdx = new Uint32Array(mesh.indices.length);
    for (let t = 0; t < nt; t++) {
      const i0 = mesh.indices[t * 3];
      const i1 = mesh.indices[t * 3 + 1];
      const i2 = mesh.indices[t * 3 + 2];
      if (
        !Number.isInteger(i0) || !Number.isInteger(i1) || !Number.isInteger(i2)
        || i0 < 0 || i1 < 0 || i2 < 0 || i0 >= nv || i1 >= nv || i2 >= nv
      ) {
        throw new OctreeMeshingError(
          'INVALID_GEOMETRY',
          `surfaceMesh[${m}] triangle ${t} has out-of-range vertex index [${i0}, ${i1}, ${i2}] for ${nv} vertices.`,
        );
      }
      rawIdx[t * 3] = i0;
      rawIdx[t * 3 + 1] = i1;
      rawIdx[t * 3 + 2] = i2;
    }

    const part = weld ? weldSurfaceMesh27(rawPos, rawIdx, 1e-5) : { positions: rawPos, indices: rawIdx };
    if (part.indices.length < 12) {
      throw new OctreeMeshingError('DEGENERATE_GEOMETRY', `surfaceMesh[${m}] collapsed to fewer than 4 non-degenerate triangles.`);
    }

    let vol6 = 0;
    const partNt = part.indices.length / 3;
    for (let t = 0; t < partNt; t++) {
      const i0 = part.indices[t * 3] * 3;
      const i1 = part.indices[t * 3 + 1] * 3;
      const i2 = part.indices[t * 3 + 2] * 3;
      const ax = part.positions[i0], ay = part.positions[i0 + 1], az = part.positions[i0 + 2];
      const bx = part.positions[i1], by = part.positions[i1 + 1], bz = part.positions[i1 + 2];
      const cx = part.positions[i2], cy = part.positions[i2 + 1], cz = part.positions[i2 + 2];
      vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    }

    if (Math.abs(vol6 / 6) <= 1e-9) {
      throw new OctreeMeshingError(
        'DEGENERATE_GEOMETRY',
        `surfaceMesh[${m}] encloses zero or degenerate volume (${(vol6 / 6).toExponential(3)} mm^3).`,
      );
    }
    if (vol6 < 0) {
      inputWindingNormalized = true;
      for (let t = 0; t < partNt; t++) {
        const tmp = part.indices[t * 3 + 1];
        part.indices[t * 3 + 1] = part.indices[t * 3 + 2];
        part.indices[t * 3 + 2] = tmp;
      }
    }

    weldedParts.push(part);
    totalFloats += part.positions.length;
    totalIdx += part.indices.length;
  }

  const positions = new Float64Array(totalFloats);
  const indices = new Uint32Array(totalIdx);
  let posOffset = 0;
  let idxOffset = 0;
  let vertBase = 0;
  for (const part of weldedParts) {
    positions.set(part.positions, posOffset);
    for (let i = 0; i < part.indices.length; i++) {
      indices[idxOffset + i] = vertBase + part.indices[i];
    }
    posOffset += part.positions.length;
    idxOffset += part.indices.length;
    vertBase += part.positions.length / 3;
  }

  const inputSurfaceQuality = analyzeTriangleMeshQuality(positions, indices);
  if (inputSurfaceQuality.boundaryEdgeCount > 0) {
    throw new OctreeMeshingError(
      'NON_WATERTIGHT_SURFACE',
      `Input surface mesh is not watertight (${inputSurfaceQuality.boundaryEdgeCount} open boundary edge(s)).`,
      { boundaryEdgeCount: inputSurfaceQuality.boundaryEdgeCount },
    );
  }
  if (!Number.isFinite(inputSurfaceQuality.signedVolume) || inputSurfaceQuality.signedVolume <= 1e-9) {
    throw new OctreeMeshingError(
      'DEGENERATE_GEOMETRY',
      `Input surface mesh has non-positive enclosed volume (${inputSurfaceQuality.signedVolume} mm^3).`,
    );
  }

  return { positions, indices, analyticMinRadiusMM, inputWindingNormalized, inputSurfaceQuality };
}

function rayTriangleIntersectDist(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): number {
  const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
  const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
  const px = dy * e2z - dz * e2y;
  const py = dz * e2x - dx * e2z;
  const pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-13) return Infinity;
  const invDet = 1 / det;
  const tx = ox - ax, ty = oy - ay, tz = oz - az;
  const u = (tx * px + ty * py + tz * pz) * invDet;
  if (u < -1e-7 || u > 1 + 1e-7) return Infinity;
  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * invDet;
  if (v < -1e-7 || u + v > 1 + 1e-7) return Infinity;
  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  return t > 1e-6 ? t : Infinity;
}

function closestPointOnTriangle(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  out: [number, number, number],
): number {
  // Ericson (2004) Real-Time Collision Detection exact closest-point-on-triangle
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) {
    out[0] = ax; out[1] = ay; out[2] = az;
    return apx * apx + apy * apy + apz * apz;
  }

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) {
    out[0] = bx; out[1] = by; out[2] = bz;
    return bpx * bpx + bpy * bpy + bpz * bpz;
  }

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    out[0] = ax + v * abx; out[1] = ay + v * aby; out[2] = az + v * abz;
    const dx = px - out[0], dy = py - out[1], dz = pz - out[2];
    return dx * dx + dy * dy + dz * dz;
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) {
    out[0] = cx; out[1] = cy; out[2] = cz;
    return cpx * cpx + cpy * cpy + cpz * cpz;
  }

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    out[0] = ax + w * acx; out[1] = ay + w * acy; out[2] = az + w * acz;
    const dx = px - out[0], dy = py - out[1], dz = pz - out[2];
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    out[0] = bx + w * (cx - bx); out[1] = by + w * (cy - by); out[2] = bz + w * (cz - bz);
    const dx = px - out[0], dy = py - out[1], dz = pz - out[2];
    return dx * dx + dy * dy + dz * dz;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  out[0] = ax + abx * v + acx * w;
  out[1] = ay + aby * v + acy * w;
  out[2] = az + abz * v + acz * w;
  const dx = px - out[0], dy = py - out[1], dz = pz - out[2];
  return dx * dx + dy * dy + dz * dz;
}

const _closestScratch: [number, number, number] = [0, 0, 0];

function pointToTriangleDistSq(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): number {
  return closestPointOnTriangle(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz, _closestScratch);
}

function buildSurfaceMeshData(input: OctreeAdaptiveMeshInput): SurfaceMeshData {
  const {
    positions,
    indices,
    analyticMinRadiusMM,
    inputWindingNormalized,
    inputSurfaceQuality,
  } = validateAndMergeSurfaces(input);

  const triCount = indices.length / 3;
  const triNormals = new Float64Array(triCount * 3);
  const triCentroids = new Float64Array(triCount * 3);
  const triMinX = new Float64Array(triCount);
  const triMaxX = new Float64Array(triCount);
  const triMinY = new Float64Array(triCount);
  const triMaxY = new Float64Array(triCount);
  const triMinZ = new Float64Array(triCount);
  const triMaxZ = new Float64Array(triCount);
  const triAreas = new Float64Array(triCount);

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  const edgeToTris = new Map<string, { u: number; v: number; tris: number[] }>();
  const nv = positions.length / 3;
  const vertexArea = new Float64Array(nv);

  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3];
    const i1 = indices[t * 3 + 1];
    const i2 = indices[t * 3 + 2];
    const ax = positions[i0 * 3], ay = positions[i0 * 3 + 1], az = positions[i0 * 3 + 2];
    const bx = positions[i1 * 3], by = positions[i1 * 3 + 1], bz = positions[i1 * 3 + 2];
    const cx = positions[i2 * 3], cy = positions[i2 * 3 + 1], cz = positions[i2 * 3 + 2];

    const tMinX = Math.min(ax, bx, cx), tMaxX = Math.max(ax, bx, cx);
    const tMinY = Math.min(ay, by, cy), tMaxY = Math.max(ay, by, cy);
    const tMinZ = Math.min(az, bz, cz), tMaxZ = Math.max(az, bz, cz);
    triMinX[t] = tMinX; triMaxX[t] = tMaxX;
    triMinY[t] = tMinY; triMaxY[t] = tMaxY;
    triMinZ[t] = tMinZ; triMaxZ[t] = tMaxZ;
    if (tMinX < minX) minX = tMinX; if (tMaxX > maxX) maxX = tMaxX;
    if (tMinY < minY) minY = tMinY; if (tMaxY > maxY) maxY = tMaxY;
    if (tMinZ < minZ) minZ = tMinZ; if (tMaxZ > maxZ) maxZ = tMaxZ;

    triCentroids[t * 3] = (ax + bx + cx) / 3;
    triCentroids[t * 3 + 1] = (ay + by + cy) / 3;
    triCentroids[t * 3 + 2] = (az + bz + cz) / 3;

    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const nLen = Math.hypot(nx, ny, nz);
    triAreas[t] = 0.5 * nLen;
    if (nLen > 1e-15) {
      triNormals[t * 3] = nx / nLen;
      triNormals[t * 3 + 1] = ny / nLen;
      triNormals[t * 3 + 2] = nz / nLen;
    }
    const share = triAreas[t] / 3;
    vertexArea[i0] += share;
    vertexArea[i1] += share;
    vertexArea[i2] += share;

    const edges: [number, number][] = [[i0, i1], [i1, i2], [i2, i0]];
    for (const [u, v] of edges) {
      const k = u < v ? `${u}:${v}` : `${v}:${u}`;
      const entry = edgeToTris.get(k);
      if (entry) entry.tris.push(t);
      else edgeToTris.set(k, { u, v, tris: [t] });
    }
  }

  const spanX = maxX - minX, spanY = maxY - minY, spanZ = maxZ - minZ;
  if (!(spanX > 1e-6 && spanY > 1e-6 && spanZ > 1e-6)) {
    throw new OctreeMeshingError(
      'DEGENERATE_GEOMETRY',
      `Input bounding box is degenerate: [${spanX}, ${spanY}, ${spanZ}] mm.`,
    );
  }

  // 1. Estimate per-triangle curvature (1/mm) from smooth dihedral angles + vertex Gaussian defects
  const triCurvature = new Float64Array(triCount);
  const defects = inputSurfaceQuality.vertexAngleDefects;

  for (const entry of edgeToTris.values()) {
    const list = entry.tris;
    if (list.length !== 2) continue;
    const t0 = list[0], t1 = list[1];
    const dot = Math.max(-1, Math.min(1,
      triNormals[t0 * 3] * triNormals[t1 * 3]
      + triNormals[t0 * 3 + 1] * triNormals[t1 * 3 + 1]
      + triNormals[t0 * 3 + 2] * triNormals[t1 * 3 + 2],
    ));
    const angle = Math.acos(dot);
    // Smooth curved surface edges have 0.005 rad < angle < 1.15 rad (~66°); 90° sharp box edges are excluded from smooth curvature radius
    if (angle > 5e-3 && angle < 1.15) {
      const u = entry.u * 3, v = entry.v * 3;
      const edgeLen = Math.hypot(
        positions[v] - positions[u],
        positions[v + 1] - positions[u + 1],
        positions[v + 2] - positions[u + 2],
      );
      // Transverse triangle altitude perpendicular to shared edge: recovers exact 1/R on elongated cylinder/cone strips
      const h0 = edgeLen > 1e-9 ? (2 * triAreas[t0]) / edgeLen : 0;
      const h1 = edgeLen > 1e-9 ? (2 * triAreas[t1]) / edgeLen : 0;
      const wAvg = 0.5 * (h0 + h1);
      if (wAvg > 1e-6) {
        const kappa = (2 * Math.sin(0.5 * angle)) / wAvg;
        if (kappa > triCurvature[t0]) triCurvature[t0] = kappa;
        if (kappa > triCurvature[t1]) triCurvature[t1] = kappa;
      }
    }
  }

  // Fold in smooth vertex Gaussian curvature sqrt(|K_v| / A_v) for curved domes/spheres
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3], i1 = indices[t * 3 + 1], i2 = indices[t * 3 + 2];
    let smoothNeighbors = 0;
    for (const v of [i0, i1, i2]) {
      const area = vertexArea[v];
      const defect = Math.abs(defects[v]);
      if (area > 1e-8 && defect > 1e-4 && defect < 1.0) {
        const kGauss = Math.sqrt(defect / area);
        if (kGauss > triCurvature[t]) triCurvature[t] = kGauss;
        smoothNeighbors++;
      }
    }
    void smoothNeighbors;
  }

  let maxCurvaturePerMM = 0;
  for (let t = 0; t < triCount; t++) {
    if (triCurvature[t] > maxCurvaturePerMM) maxCurvaturePerMM = triCurvature[t];
  }
  if (analyticMinRadiusMM !== null && 1 / analyticMinRadiusMM > maxCurvaturePerMM) {
    maxCurvaturePerMM = 1 / analyticMinRadiusMM;
  }
  const minCurvatureRadiusMM = maxCurvaturePerMM > 1e-5
    ? Math.min(1 / maxCurvaturePerMM, analyticMinRadiusMM ?? Infinity)
    : analyticMinRadiusMM;

  // 2. Estimate per-triangle local feature size (wall thickness & narrow external gap width)
  // via opposing-normal inward (-n) and outward (+n) ray probes.
  const triLfs = new Float64Array(triCount);
  triLfs.fill(Infinity);
  const diag = Math.hypot(spanX, spanY, spanZ);
  let minGapOrThicknessMM: number | null = null;

  // Sample deterministically (all triangles up to 1500, else stride-sampled + propagated)
  const stride = triCount > 1500 ? Math.ceil(triCount / 1500) : 1;
  for (let t = 0; t < triCount; t += stride) {
    const ox = triCentroids[t * 3], oy = triCentroids[t * 3 + 1], oz = triCentroids[t * 3 + 2];
    const nx = triNormals[t * 3], ny = triNormals[t * 3 + 1], nz = triNormals[t * 3 + 2];
    if (Math.hypot(nx, ny, nz) < 0.5) continue;

    let bestDist = Infinity;
    for (let dirSign = -1; dirSign <= 1; dirSign += 2) {
      const dx = nx * dirSign, dy = ny * dirSign, dz = nz * dirSign;
      const sx = ox + dx * 1e-4, sy = oy + dy * 1e-4, sz = oz + dz * 1e-4;
      for (let u = 0; u < triCount; u++) {
        if (u === t) continue;
        // Require roughly opposing surface normal so coplanar/grazing triangles are ignored
        const nDot = nx * triNormals[u * 3] + ny * triNormals[u * 3 + 1] + nz * triNormals[u * 3 + 2];
        if (nDot > -0.35) continue;
        // Fast ray-AABB slab reject
        if (dx > 0 && triMaxX[u] < sx) continue;
        if (dx < 0 && triMinX[u] > sx) continue;
        if (dy > 0 && triMaxY[u] < sy) continue;
        if (dy < 0 && triMinY[u] > sy) continue;
        if (dz > 0 && triMaxZ[u] < sz) continue;
        if (dz < 0 && triMinZ[u] > sz) continue;

        const i0 = indices[u * 3] * 3, i1 = indices[u * 3 + 1] * 3, i2 = indices[u * 3 + 2] * 3;
        const dist = rayTriangleIntersectDist(
          sx, sy, sz, dx, dy, dz,
          positions[i0], positions[i0 + 1], positions[i0 + 2],
          positions[i1], positions[i1 + 1], positions[i1 + 2],
          positions[i2], positions[i2 + 1], positions[i2 + 2],
        );
        if (dist < bestDist && dist > 1e-4) bestDist = dist;
      }
    }

    if (Number.isFinite(bestDist) && bestDist < diag) {
      triLfs[t] = bestDist;
      if (minGapOrThicknessMM === null || bestDist < minGapOrThicknessMM) {
        minGapOrThicknessMM = bestDist;
      }
    }
  }
  if (stride > 1) {
    // Propagate stride-sampled LFS to neighboring triangles cleanly
    for (let t = 0; t < triCount; t++) {
      if (!Number.isFinite(triLfs[t])) {
        const ref = Math.floor(t / stride) * stride;
        triLfs[t] = triLfs[ref];
      }
    }
  }

  return {
    positions,
    indices,
    triCount,
    triNormals,
    triCentroids,
    triMinX,
    triMaxX,
    triMinY,
    triMaxY,
    triMinZ,
    triMaxZ,
    triCurvature,
    triLfs,
    minX,
    minY,
    minZ,
    maxX,
    maxY,
    maxZ,
    inputVolumeMM3: inputSurfaceQuality.signedVolume,
    inputSurfaceQuality,
    inputWindingNormalized,
    minCurvatureRadiusMM,
    maxCurvaturePerMM,
    minGapOrThicknessMM,
  };
}

// ---------------------------------------------------------------------------
// Robust 3-ray majority-vote inside/outside classification
// ---------------------------------------------------------------------------

// Slight irrational direction tilts prevent rays from skimming axis-aligned box edges/vertices
const PROBE_RAYS: readonly (readonly [number, number, number])[] = Object.freeze([
  Object.freeze([0.999847695156, 0.012345678901, 0.012345678901] as const),
  Object.freeze([0.013579246801, 0.999812345678, 0.013876543210] as const),
  Object.freeze([0.011223344556, 0.014433221100, 0.999832849123] as const),
]);

function isPointInsideSurface(surf: SurfaceMeshData, px: number, py: number, pz: number): boolean {
  if (
    px < surf.minX || px > surf.maxX
    || py < surf.minY || py > surf.maxY
    || pz < surf.minZ || pz > surf.maxZ
  ) {
    return false;
  }
  const pos = surf.positions;
  const idx = surf.indices;
  let insideVotes = 0;
  for (let r = 0; r < 3; r++) {
    const [dx, dy, dz] = PROBE_RAYS[r];
    let hits = 0;
    for (let t = 0; t < surf.triCount; t++) {
      if (surf.triMaxX[t] < px && dx > 0) continue;
      if (surf.triMaxY[t] < py && dy > 0) continue;
      if (surf.triMaxZ[t] < pz && dz > 0) continue;
      const i0 = idx[t * 3] * 3, i1 = idx[t * 3 + 1] * 3, i2 = idx[t * 3 + 2] * 3;
      const d = rayTriangleIntersectDist(
        px, py, pz, dx, dy, dz,
        pos[i0], pos[i0 + 1], pos[i0 + 2],
        pos[i1], pos[i1 + 1], pos[i1 + 2],
        pos[i2], pos[i2 + 1], pos[i2 + 2],
      );
      if (Number.isFinite(d)) hits++;
    }
    if ((hits & 1) === 1) insideVotes++;
  }
  return insideVotes >= 2;
}

// ---------------------------------------------------------------------------
// Octree data structure & 26-neighbor 2:1 balancing
// ---------------------------------------------------------------------------

interface OctreeNode {
  readonly id: number;
  readonly level: number;
  readonly ix: number;
  readonly iy: number;
  readonly iz: number;
  children: OctreeNode[] | null;
}

interface ResolvedConfig {
  readonly domainMode: OctreeDomainMode;
  readonly enclosurePaddingRatio: number;
  readonly minLevel: number;
  readonly maxLevel: number;
  readonly autoMaxLevel: number;
  readonly maxCells: number;
  readonly curvatureAngleLimitRad: number;
  readonly wallBandFactor: number;
  readonly gapCellsTarget: number;
  readonly maxQualityPasses: number;
  readonly throwOnQualityFailure: boolean;
  readonly limits: {
    readonly maxSkewness: number;
    readonly maxAspectRatio: number;
    readonly maxVolumeChangeRatio: number;
  };
}

function resolveConfig(input: OctreeAdaptiveMeshInput, surf: SurfaceMeshData, rootSide: number): ResolvedConfig {
  const domainMode: OctreeDomainMode = input.domainMode ?? 'solid';
  if (domainMode !== 'solid' && domainMode !== 'fluid_enclosure') {
    throw new OctreeMeshingError('INVALID_CONFIG', `domainMode must be 'solid' or 'fluid_enclosure' (got ${String(domainMode)}).`);
  }
  const enclosurePaddingRatio = input.enclosurePaddingRatio ?? 0.25;
  if (!Number.isFinite(enclosurePaddingRatio) || enclosurePaddingRatio < 0.05 || enclosurePaddingRatio > 2.0) {
    throw new OctreeMeshingError('INVALID_CONFIG', `enclosurePaddingRatio must be in [0.05, 2.0] (got ${String(enclosurePaddingRatio)}).`);
  }
  const minLevel = input.minLevel ?? 1;
  if (!Number.isInteger(minLevel) || minLevel < 0 || minLevel > HARD_MAX_LEVEL) {
    throw new OctreeMeshingError('INVALID_CONFIG', `minLevel must be an integer in [0, ${HARD_MAX_LEVEL}] (got ${String(minLevel)}).`);
  }

  // Automatic maxLevel computation from detected curvature radius & thin-gap/wall thickness
  let autoDepth = Math.max(2, minLevel);
  if (surf.minCurvatureRadiusMM !== null && surf.minCurvatureRadiusMM > 1e-4) {
    const hCurv = surf.minCurvatureRadiusMM * 0.45;
    const curvDepth = Math.ceil(Math.log2(Math.max(1, rootSide / hCurv)));
    if (curvDepth > autoDepth) autoDepth = curvDepth;
  }
  if (surf.minGapOrThicknessMM !== null && surf.minGapOrThicknessMM > 1e-4) {
    const hGap = surf.minGapOrThicknessMM * 0.55;
    const gapDepth = Math.ceil(Math.log2(Math.max(1, rootSide / hGap)));
    if (gapDepth > autoDepth) autoDepth = gapDepth;
  }
  const autoMaxLevel = Math.max(minLevel, Math.min(DEFAULT_AUTO_MAX_LEVEL_CAP, autoDepth));

  const maxLevel = input.maxLevel ?? autoMaxLevel;
  if (!Number.isInteger(maxLevel) || maxLevel < minLevel || maxLevel > HARD_MAX_LEVEL) {
    throw new OctreeMeshingError(
      'INVALID_CONFIG',
      `maxLevel must be an integer in [${minLevel}, ${HARD_MAX_LEVEL}] (got ${String(maxLevel)}).`,
    );
  }
  const maxCells = input.maxCells ?? DEFAULT_MAX_CELLS;
  if (!Number.isInteger(maxCells) || maxCells < 8 || maxCells > HARD_MAX_CELLS) {
    throw new OctreeMeshingError('INVALID_CONFIG', `maxCells must be an integer in [8, ${HARD_MAX_CELLS}] (got ${String(maxCells)}).`);
  }
  const curvatureAngleLimitRad = input.curvatureAngleLimitRad ?? DEFAULT_CURVATURE_ANGLE_RAD;
  if (!Number.isFinite(curvatureAngleLimitRad) || curvatureAngleLimitRad <= 0 || curvatureAngleLimitRad > Math.PI) {
    throw new OctreeMeshingError('INVALID_CONFIG', `curvatureAngleLimitRad must be in (0, pi] (got ${String(curvatureAngleLimitRad)}).`);
  }
  const wallBandFactor = input.wallBandFactor ?? DEFAULT_WALL_BAND_FACTOR;
  if (!Number.isFinite(wallBandFactor) || wallBandFactor < 0 || wallBandFactor > 10) {
    throw new OctreeMeshingError('INVALID_CONFIG', `wallBandFactor must be in [0, 10] (got ${String(wallBandFactor)}).`);
  }
  const gapCellsTarget = input.gapCellsTarget ?? DEFAULT_GAP_CELLS_TARGET;
  if (!Number.isFinite(gapCellsTarget) || gapCellsTarget < 0.5 || gapCellsTarget > 16) {
    throw new OctreeMeshingError('INVALID_CONFIG', `gapCellsTarget must be in [0.5, 16] (got ${String(gapCellsTarget)}).`);
  }
  const maxQualityPasses = input.maxQualityPasses ?? DEFAULT_MAX_QUALITY_PASSES;
  if (!Number.isInteger(maxQualityPasses) || maxQualityPasses < 0 || maxQualityPasses > 10) {
    throw new OctreeMeshingError('INVALID_CONFIG', `maxQualityPasses must be an integer in [0, 10] (got ${String(maxQualityPasses)}).`);
  }
  const maxSkewness = input.qualityLimits?.maxSkewness ?? DEFAULT_OCTREE_QUALITY_LIMITS.maxSkewness;
  if (!Number.isFinite(maxSkewness) || maxSkewness <= 0 || maxSkewness >= 1) {
    throw new OctreeMeshingError('INVALID_CONFIG', `qualityLimits.maxSkewness must be in (0, 1) (got ${String(maxSkewness)}).`);
  }
  const maxAspectRatio = input.qualityLimits?.maxAspectRatio ?? DEFAULT_OCTREE_QUALITY_LIMITS.maxAspectRatio;
  if (!Number.isFinite(maxAspectRatio) || maxAspectRatio < 1) {
    throw new OctreeMeshingError('INVALID_CONFIG', `qualityLimits.maxAspectRatio must be >= 1 (got ${String(maxAspectRatio)}).`);
  }
  const maxVolumeChangeRatio = input.qualityLimits?.maxVolumeChangeRatio ?? DEFAULT_OCTREE_QUALITY_LIMITS.maxVolumeChangeRatio;
  if (!Number.isFinite(maxVolumeChangeRatio) || maxVolumeChangeRatio < 1) {
    throw new OctreeMeshingError('INVALID_CONFIG', `qualityLimits.maxVolumeChangeRatio must be >= 1 (got ${String(maxVolumeChangeRatio)}).`);
  }

  return {
    domainMode,
    enclosurePaddingRatio,
    minLevel,
    maxLevel,
    autoMaxLevel,
    maxCells,
    curvatureAngleLimitRad,
    wallBandFactor,
    gapCellsTarget,
    maxQualityPasses,
    throwOnQualityFailure: input.throwOnQualityFailure === true,
    limits: { maxSkewness, maxAspectRatio, maxVolumeChangeRatio },
  };
}

class AdaptiveOctree {
  readonly root: OctreeNode;
  readonly originX: number;
  readonly originY: number;
  readonly originZ: number;
  readonly rootSide: number;
  readonly maxLevel: number;
  private nextId = 1;
  leafCount = 1;

  constructor(originX: number, originY: number, originZ: number, rootSide: number, maxLevel: number) {
    this.originX = originX;
    this.originY = originY;
    this.originZ = originZ;
    this.rootSide = rootSide;
    this.maxLevel = maxLevel;
    this.root = { id: 0, level: 0, ix: 0, iy: 0, iz: 0, children: null };
  }

  cellSize(level: number): number {
    return this.rootSide / (1 << level);
  }

  split(node: OctreeNode): boolean {
    if (node.children !== null || node.level >= this.maxLevel) return false;
    const nextLevel = node.level + 1;
    const bx = node.ix << 1;
    const by = node.iy << 1;
    const bz = node.iz << 1;
    const children: OctreeNode[] = [];
    for (let dz = 0; dz <= 1; dz++) {
      for (let dy = 0; dy <= 1; dy++) {
        for (let dx = 0; dx <= 1; dx++) {
          children.push({
            id: this.nextId++,
            level: nextLevel,
            ix: bx + dx,
            iy: by + dy,
            iz: bz + dz,
            children: null,
          });
        }
      }
    }
    node.children = children;
    this.leafCount += 7;
    return true;
  }

  /** Locate the leaf node containing integer lattice point `(gx, gy, gz)` at resolution `1 << maxLevel`. */
  findLeafAtFineCell(fx: number, fy: number, fz: number): OctreeNode | null {
    const dim = 1 << this.maxLevel;
    if (fx < 0 || fx >= dim || fy < 0 || fy >= dim || fz < 0 || fz >= dim) return null;
    let cur = this.root;
    while (cur.children !== null) {
      const bit = this.maxLevel - cur.level - 1;
      const dx = (fx >>> bit) & 1;
      const dy = (fy >>> bit) & 1;
      const dz = (fz >>> bit) & 1;
      cur = cur.children[dx + (dy << 1) + (dz << 2)];
    }
    return cur;
  }

  collectLeaves(): OctreeNode[] {
    const leaves: OctreeNode[] = [];
    const stack: OctreeNode[] = [this.root];
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (node.children === null) {
        leaves.push(node);
      } else {
        // Push in reverse deterministic order so DFS visits child 0..7 in ascending order
        for (let i = node.children.length - 1; i >= 0; i--) {
          stack.push(node.children[i]);
        }
      }
    }
    return leaves;
  }

  /**
   * Single-sweep finest-to-coarsest 26-neighbor 2:1 balancing.
   * Guarantees every pair of face-, edge-, or corner-adjacent leaves differs by at most 1 level.
   */
  balance2To1(): number {
    let balanceSplits = 0;
    const byLevel: OctreeNode[][] = Array.from({ length: this.maxLevel + 1 }, () => []);
    for (const leaf of this.collectLeaves()) {
      byLevel[leaf.level].push(leaf);
    }

    const dim = 1 << this.maxLevel;
    for (let level = this.maxLevel; level >= 2; level--) {
      const shift = this.maxLevel - level;
      const cellSpan = 1 << shift;
      const bucket = byLevel[level];
      for (let i = 0; i < bucket.length; i++) {
        const node = bucket[i];
        if (node.children !== null) continue;
        const baseFx = node.ix << shift;
        const baseFy = node.iy << shift;
        const baseFz = node.iz << shift;

        for (let dz = -1; dz <= 1; dz++) {
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0 && dz === 0) continue;
              const nfx = dx < 0 ? baseFx - 1 : dx > 0 ? baseFx + cellSpan : baseFx;
              const nfy = dy < 0 ? baseFy - 1 : dy > 0 ? baseFy + cellSpan : baseFy;
              const nfz = dz < 0 ? baseFz - 1 : dz > 0 ? baseFz + cellSpan : baseFz;
              if (nfx < 0 || nfx >= dim || nfy < 0 || nfy >= dim || nfz < 0 || nfz >= dim) continue;

              let neighbor = this.findLeafAtFineCell(nfx, nfy, nfz);
              while (neighbor !== null && neighbor.level < level - 1) {
                this.split(neighbor);
                balanceSplits++;
                for (const child of neighbor.children!) {
                  byLevel[child.level].push(child);
                }
                neighbor = this.findLeafAtFineCell(nfx, nfy, nfz);
              }
            }
          }
        }
      }
    }
    return balanceSplits;
  }

  /** Audit maximum neighbor level difference across all 26 directions of all leaves. */
  computeMaxNeighborLevelDiff(leaves: readonly OctreeNode[]): number {
    const dim = 1 << this.maxLevel;
    let maxDiff = 0;
    for (const node of leaves) {
      const shift = this.maxLevel - node.level;
      const span = 1 << shift;
      const baseFx = node.ix << shift;
      const baseFy = node.iy << shift;
      const baseFz = node.iz << shift;

      for (let dz = -1; dz <= 1; dz++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0 && dz === 0) continue;
            const nfx = dx < 0 ? baseFx - 1 : dx > 0 ? baseFx + span : baseFx;
            const nfy = dy < 0 ? baseFy - 1 : dy > 0 ? baseFy + span : baseFy;
            const nfz = dz < 0 ? baseFz - 1 : dz > 0 ? baseFz + span : baseFz;
            if (nfx < 0 || nfx >= dim || nfy < 0 || nfy >= dim || nfz < 0 || nfz >= dim) continue;
            const neighbor = this.findLeafAtFineCell(nfx, nfy, nfz);
            if (neighbor) {
              const diff = Math.abs(node.level - neighbor.level);
              if (diff > maxDiff) maxDiff = diff;
            }
          }
        }
      }
    }
    return maxDiff;
  }
}

// ---------------------------------------------------------------------------
// Octree adaptive refinement pass (curvature + wall distance + thin gap)
// ---------------------------------------------------------------------------

interface RefinementCounts {
  curvatureCells: number;
  wallDistanceCells: number;
  thinGapCells: number;
  balanceCells: number;
}

function buildAdaptiveOctree(
  surf: SurfaceMeshData,
  cfg: ResolvedConfig,
  originX: number,
  originY: number,
  originZ: number,
  rootSide: number,
): { tree: AdaptiveOctree; counts: RefinementCounts } {
  const tree = new AdaptiveOctree(originX, originY, originZ, rootSide, cfg.maxLevel);
  const counts: RefinementCounts = {
    curvatureCells: 0,
    wallDistanceCells: 0,
    thinGapCells: 0,
    balanceCells: 0,
  };

  // Pre-seed uniform minimum level
  const seedStack: OctreeNode[] = [tree.root];
  while (seedStack.length > 0) {
    const node = seedStack.pop()!;
    if (node.level < cfg.minLevel && tree.leafCount + 7 <= cfg.maxCells) {
      tree.split(node);
      for (let i = node.children!.length - 1; i >= 0; i--) seedStack.push(node.children![i]);
    }
  }

  // Adaptive refinement BFS level-by-level for strict determinism and budget fairness
  const pos = surf.positions;
  const idx = surf.indices;
  const wallTargetLevel = Math.min(cfg.maxLevel, Math.max(cfg.minLevel + 1, Math.min(cfg.maxLevel - 1, cfg.minLevel + 2)));

  for (let level = cfg.minLevel; level < cfg.maxLevel; level++) {
    const leaves = tree.collectLeaves().filter((n) => n.level === level);
    const h = tree.cellSize(level);
    const halfH = 0.5 * h;
    const expandBand = Math.max(cfg.wallBandFactor, 1.0) * h;

    for (const node of leaves) {
      if (tree.leafCount + 7 > cfg.maxCells) break;
      const cx = originX + (node.ix + 0.5) * h;
      const cy = originY + (node.iy + 0.5) * h;
      const cz = originZ + (node.iz + 0.5) * h;

      // Quick surface AABB proximity reject (expanded by band)
      const nearSurfX = cx + expandBand >= surf.minX && cx - expandBand <= surf.maxX;
      const nearSurfY = cy + expandBand >= surf.minY && cy - expandBand <= surf.maxY;
      const nearSurfZ = cz + expandBand >= surf.minZ && cz - expandBand <= surf.maxZ;
      if (!nearSurfX || !nearSurfY || !nearSurfZ) continue;

      let minDistSq = Infinity;
      let maxLocalKappa = 0;
      let minLocalLfs = Infinity;

      const queryRadius = expandBand + halfH * Math.SQRT2;
      const curvRadiusSq = (0.9 * h) * (0.9 * h);
      const gapRadiusSq = (0.95 * h) * (0.95 * h);

      for (let t = 0; t < surf.triCount; t++) {
        if (
          surf.triMaxX[t] < cx - queryRadius || surf.triMinX[t] > cx + queryRadius
          || surf.triMaxY[t] < cy - queryRadius || surf.triMinY[t] > cy + queryRadius
          || surf.triMaxZ[t] < cz - queryRadius || surf.triMinZ[t] > cz + queryRadius
        ) {
          continue;
        }
        const i0 = idx[t * 3] * 3, i1 = idx[t * 3 + 1] * 3, i2 = idx[t * 3 + 2] * 3;
        const d2 = pointToTriangleDistSq(
          cx, cy, cz,
          pos[i0], pos[i0 + 1], pos[i0 + 2],
          pos[i1], pos[i1 + 1], pos[i1 + 2],
          pos[i2], pos[i2 + 1], pos[i2 + 2],
        );
        if (d2 < minDistSq) minDistSq = d2;
        if (d2 <= curvRadiusSq && surf.triCurvature[t] > maxLocalKappa) {
          maxLocalKappa = surf.triCurvature[t];
        }
        if (d2 <= gapRadiusSq && surf.triLfs[t] < minLocalLfs) {
          minLocalLfs = surf.triLfs[t];
        }
      }

      if (!Number.isFinite(minDistSq)) continue;
      const dist = Math.sqrt(minDistSq);

      const triggerCurvature = maxLocalKappa * h > cfg.curvatureAngleLimitRad;
      const triggerGap = Number.isFinite(minLocalLfs) && minLocalLfs < cfg.gapCellsTarget * h;
      const triggerWall = level < wallTargetLevel && dist <= cfg.wallBandFactor * h;

      if (triggerCurvature || triggerGap || triggerWall) {
        if (tree.split(node)) {
          if (triggerCurvature) counts.curvatureCells++;
          if (triggerGap) counts.thinGapCells++;
          if (triggerWall) counts.wallDistanceCells++;
        }
      }
    }
  }

  counts.balanceCells = tree.balance2To1();
  return { tree, counts };
}

// ---------------------------------------------------------------------------
// Conforming 2:1 Balanced Octree -> Zero-Hanging-Node Tet4 Mesh Extraction
// ---------------------------------------------------------------------------

// 6 cube faces with outward CCW corner index order on [0..1]^3:
// bit0 = x, bit1 = y, bit2 = z -> corner(dx, dy, dz) = dx + 2*dy + 4*dz
interface CubeFaceDef {
  readonly normal: readonly [number, number, number];
  readonly corners: readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];
}

const CUBE_FACES: readonly CubeFaceDef[] = Object.freeze([
  // -X (normal = [-1, 0, 0]): outward CCW from outside (-X looking +X)
  { normal: [-1, 0, 0], corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
  // +X (normal = [+1, 0, 0])
  { normal: [1, 0, 0], corners: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]] },
  // -Y (normal = [0, -1, 0])
  { normal: [0, -1, 0], corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
  // +Y (normal = [0, +1, 0])
  { normal: [0, 1, 0], corners: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]] },
  // -Z (normal = [0, 0, -1])
  { normal: [0, 0, -1], corners: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]] },
  // +Z (normal = [0, 0, +1])
  { normal: [0, 0, 1], corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
]);

function packGridKey(gx: number, gy: number, gz: number): number {
  // Exact integer lattice key (safe up to grid coord 511 -> maxLevel <= 8)
  return gx + (gy << 9) + (gz << 18);
}

interface ExtractedConformingTetMesh {
  readonly mesh: FeaMesh3D;
  readonly occupiedLeaves: readonly OctreeNode[];
  readonly elementOwnerLeaf: Uint32Array;
  readonly boundaryTris: Uint32Array;
  readonly isBoundaryVertex: Uint8Array;
}

function cellOverlapsAnyTriangleAabb(
  surf: SurfaceMeshData,
  cMinX: number, cMaxX: number,
  cMinY: number, cMaxY: number,
  cMinZ: number, cMaxZ: number,
): boolean {
  for (let t = 0; t < surf.triCount; t++) {
    if (
      surf.triMaxX[t] >= cMinX && surf.triMinX[t] <= cMaxX
      && surf.triMaxY[t] >= cMinY && surf.triMinY[t] <= cMaxY
      && surf.triMaxZ[t] >= cMinZ && surf.triMinZ[t] <= cMaxZ
    ) {
      return true;
    }
  }
  return false;
}

function cellContainsThinSolidWitness(
  surf: SurfaceMeshData,
  cx: number, cy: number, cz: number,
  h: number,
  cMinX: number, cMaxX: number,
  cMinY: number, cMaxY: number,
  cMinZ: number, cMaxZ: number,
): boolean {
  const pos = surf.positions;
  const idx = surf.indices;
  const q: [number, number, number] = [0, 0, 0];
  const thinCutoff = 1.25 * h;

  for (let t = 0; t < surf.triCount; t++) {
    if (
      surf.triMaxX[t] < cMinX || surf.triMinX[t] > cMaxX
      || surf.triMaxY[t] < cMinY || surf.triMinY[t] > cMaxY
      || surf.triMaxZ[t] < cMinZ || surf.triMinZ[t] > cMaxZ
    ) {
      continue;
    }
    const lfs = surf.triLfs[t];
    if (!(lfs < thinCutoff)) continue;

    const i0 = idx[t * 3] * 3, i1 = idx[t * 3 + 1] * 3, i2 = idx[t * 3 + 2] * 3;
    closestPointOnTriangle(
      cx, cy, cz,
      pos[i0], pos[i0 + 1], pos[i0 + 2],
      pos[i1], pos[i1 + 1], pos[i1 + 2],
      pos[i2], pos[i2 + 1], pos[i2 + 2],
      q,
    );
    const nx = surf.triNormals[t * 3], ny = surf.triNormals[t * 3 + 1], nz = surf.triNormals[t * 3 + 2];
    const eps = Math.max(1e-5, Math.min(1e-2, 0.2 * lfs, 0.05 * h));
    const wx = q[0] - eps * nx;
    const wy = q[1] - eps * ny;
    const wz = q[2] - eps * nz;
    if (
      wx >= cMinX && wx <= cMaxX
      && wy >= cMinY && wy <= cMaxY
      && wz >= cMinZ && wz <= cMaxZ
      && isPointInsideSurface(surf, wx, wy, wz)
    ) {
      return true;
    }
  }
  return false;
}

function classifyOccupiedLeaves(
  tree: AdaptiveOctree,
  leaves: readonly OctreeNode[],
  surf: SurfaceMeshData,
  cfg: ResolvedConfig,
): OctreeNode[] {
  const occupied: OctreeNode[] = [];
  const hasThinFeature = surf.minGapOrThicknessMM !== null;

  for (const leaf of leaves) {
    const h = tree.cellSize(leaf.level);
    const halfH = 0.5 * h;
    const cx = tree.originX + (leaf.ix + 0.5) * h;
    const cy = tree.originY + (leaf.iy + 0.5) * h;
    const cz = tree.originZ + (leaf.iz + 0.5) * h;
    const cMinX = cx - halfH, cMaxX = cx + halfH;
    const cMinY = cy - halfH, cMaxY = cy + halfH;
    const cMinZ = cz - halfH, cMaxZ = cz + halfH;

    const overlapsBbox = cMaxX >= surf.minX && cMinX <= surf.maxX
      && cMaxY >= surf.minY && cMinY <= surf.maxY
      && cMaxZ >= surf.minZ && cMinZ <= surf.maxZ;

    if (!overlapsBbox) {
      if (cfg.domainMode === 'fluid_enclosure') occupied.push(leaf);
      continue;
    }

    const centerInside = isPointInsideSurface(surf, cx, cy, cz);

    if (cfg.domainMode === 'solid') {
      if (centerInside) {
        occupied.push(leaf);
      } else if (cellOverlapsAnyTriangleAabb(surf, cMinX, cMaxX, cMinY, cMaxY, cMinZ, cMaxZ)) {
        // Sub-sample 8 octant centers on cells straddling the boundary surface
        let subInside = 0;
        const q = 0.25 * h;
        for (let dz = -1; dz <= 1; dz += 2) {
          for (let dy = -1; dy <= 1; dy += 2) {
            for (let dx = -1; dx <= 1; dx += 2) {
              if (isPointInsideSurface(surf, cx + dx * q, cy + dy * q, cz + dz * q)) subInside++;
            }
          }
        }
        if (subInside >= 4) {
          occupied.push(leaf);
        } else if (
          hasThinFeature
          && surf.minGapOrThicknessMM! < 1.25 * h
          && cellContainsThinSolidWitness(surf, cx, cy, cz, h, cMinX, cMaxX, cMinY, cMaxY, cMinZ, cMaxZ)
        ) {
          // Thin sheet / slender wall witness strictly inside this cell and strictly inside the solid
          occupied.push(leaf);
        }
      }
    } else {
      // 'fluid_enclosure': keep cells outside solid bodies
      if (!centerInside) occupied.push(leaf);
    }
  }
  return occupied;
}

function extractConformingTet4Mesh(
  tree: AdaptiveOctree,
  leaves: readonly OctreeNode[],
  surf: SurfaceMeshData,
  cfg: ResolvedConfig,
): ExtractedConformingTetMesh {
  const occupiedLeaves = classifyOccupiedLeaves(tree, leaves, surf, cfg);
  if (occupiedLeaves.length === 0) {
    throw new OctreeMeshingError(
      'EMPTY_DOMAIN',
      'Adaptive octree classification produced 0 occupied volumetric cells for the input geometry.',
    );
  }

  const maxL = tree.maxLevel;
  const fineDim = 1 << maxL;
  const gridScale = tree.rootSide / (2 * fineDim);

  // Build occupied leaf lookup set by node.id and collect exact integer corner set of all occupied leaves
  const occupiedIds = new Set<number>();
  const occupiedCornerKeys = new Set<number>();
  for (const leaf of occupiedLeaves) {
    occupiedIds.add(leaf.id);
    const step = 2 << (maxL - leaf.level);
    const bx = leaf.ix * step;
    const by = leaf.iy * step;
    const bz = leaf.iz * step;
    for (let dz = 0; dz <= 1; dz++) {
      for (let dy = 0; dy <= 1; dy++) {
        for (let dx = 0; dx <= 1; dx++) {
          occupiedCornerKeys.add(packGridKey(bx + dx * step, by + dy * step, bz + dz * step));
        }
      }
    }
  }

  const vertexKeyToIndex = new Map<number, number>();
  const coords: number[] = [];
  const getVertex = (gx: number, gy: number, gz: number): number => {
    const k = packGridKey(gx, gy, gz);
    const existing = vertexKeyToIndex.get(k);
    if (existing !== undefined) return existing;
    const idx = coords.length / 3;
    coords.push(
      tree.originX + gx * gridScale,
      tree.originY + gy * gridScale,
      tree.originZ + gz * gridScale,
    );
    vertexKeyToIndex.set(k, idx);
    return idx;
  };

  const tets: number[] = [];
  const ownerList: number[] = [];

  const emitTet = (vCenter: number, v0: number, v1: number, v2: number, leafIdx: number): void => {
    // Verify positive signed volume: det(p0 - vc, p1 - vc, p2 - vc) / 6 > 0
    const cx = coords[vCenter * 3], cy = coords[vCenter * 3 + 1], cz = coords[vCenter * 3 + 2];
    const ax = coords[v0 * 3] - cx, ay = coords[v0 * 3 + 1] - cy, az = coords[v0 * 3 + 2] - cz;
    const bx = coords[v1 * 3] - cx, by = coords[v1 * 3 + 1] - cy, bz = coords[v1 * 3 + 2] - cz;
    const dx = coords[v2 * 3] - cx, dy = coords[v2 * 3 + 1] - cy, dz = coords[v2 * 3 + 2] - cz;
    const det = ax * (by * dz - bz * dy) + ay * (bz * dx - bx * dz) + az * (bx * dy - by * dx);
    if (det >= 0) {
      tets.push(vCenter, v0, v1, v2);
    } else {
      tets.push(vCenter, v0, v2, v1);
    }
    ownerList.push(leafIdx);
  };

  for (let leafIdx = 0; leafIdx < occupiedLeaves.length; leafIdx++) {
    const leaf = occupiedLeaves[leafIdx];
    const step = 2 << (maxL - leaf.level);
    const halfStep = step >>> 1;
    const bx = leaf.ix * step;
    const by = leaf.iy * step;
    const bz = leaf.iz * step;
    const vCenter = getVertex(bx + halfStep, by + halfStep, bz + halfStep);

    const fineShift = maxL - leaf.level;
    const fineSpan = 1 << fineShift;
    const fineBaseX = leaf.ix << fineShift;
    const fineBaseY = leaf.iy << fineShift;
    const fineBaseZ = leaf.iz << fineShift;

    for (let f = 0; f < 6; f++) {
      const face = CUBE_FACES[f];
      const [nx, ny, nz] = face.normal;

      // Check per-quadrant whether an occupied finer neighbor exists across this face (2:1 balanced => level + 1)
      const quadOccupied: [boolean, boolean, boolean, boolean] = [false, false, false, false];
      let anyFinerOccupied = false;
      if (leaf.level < maxL) {
        const probeHalf = fineSpan >>> 1;
        for (let q = 0; q < 4; q++) {
          const [cx0, cy0, cz0] = face.corners[q];
          const nfx = nx !== 0
            ? (nx < 0 ? fineBaseX - 1 : fineBaseX + fineSpan)
            : fineBaseX + (cx0 ? probeHalf : 0);
          const nfy = ny !== 0
            ? (ny < 0 ? fineBaseY - 1 : fineBaseY + fineSpan)
            : fineBaseY + (cy0 ? probeHalf : 0);
          const nfz = nz !== 0
            ? (nz < 0 ? fineBaseZ - 1 : fineBaseZ + fineSpan)
            : fineBaseZ + (cz0 ? probeHalf : 0);
          const neighbor = tree.findLeafAtFineCell(nfx, nfy, nfz);
          if (neighbor && neighbor.level > leaf.level && occupiedIds.has(neighbor.id)) {
            quadOccupied[q] = true;
            anyFinerOccupied = true;
          }
        }
      }

      const c0 = face.corners[0], c1 = face.corners[1], c2 = face.corners[2], c3 = face.corners[3];
      const p0x = bx + c0[0] * step, p0y = by + c0[1] * step, p0z = bz + c0[2] * step;
      const p1x = bx + c1[0] * step, p1y = by + c1[1] * step, p1z = bz + c1[2] * step;
      const p2x = bx + c2[0] * step, p2y = by + c2[1] * step, p2z = bz + c2[2] * step;
      const p3x = bx + c3[0] * step, p3y = by + c3[1] * step, p3z = bz + c3[2] * step;

      const fcx = (p0x + p2x) >>> 1;
      const fcy = (p0y + p2y) >>> 1;
      const fcz = (p0z + p2z) >>> 1;

      const ring: readonly (readonly [number, number, number])[] = [
        [p0x, p0y, p0z],
        [p1x, p1y, p1z],
        [p2x, p2y, p2z],
        [p3x, p3y, p3z],
      ];

      if (anyFinerOccupied) {
        const vFace = getVertex(fcx, fcy, fcz);
        const mids: readonly (readonly [number, number, number])[] = [
          [(p0x + p1x) >>> 1, (p0y + p1y) >>> 1, (p0z + p1z) >>> 1],
          [(p1x + p2x) >>> 1, (p1y + p2y) >>> 1, (p1z + p2z) >>> 1],
          [(p2x + p3x) >>> 1, (p2y + p3y) >>> 1, (p2z + p3z) >>> 1],
          [(p3x + p0x) >>> 1, (p3y + p0y) >>> 1, (p3z + p0z) >>> 1],
        ];

        // 1. Emit conforming Kuhn 2-tet sub-quads along diagonal (p_q, fc) matching the level+1 neighbor's even-sum diagonal!
        for (let q = 0; q < 4; q++) {
          if (!quadOccupied[q]) continue;
          const p = ring[q];
          const mNext = mids[q];
          const mPrev = mids[(q + 3) & 3];
          const vp = getVertex(p[0], p[1], p[2]);
          const vmNext = getVertex(mNext[0], mNext[1], mNext[2]);
          const vmPrev = getVertex(mPrev[0], mPrev[1], mPrev[2]);
          emitTet(vCenter, vp, vmNext, vFace, leafIdx);
          emitTet(vCenter, vp, vFace, vmPrev, leafIdx);
        }

        // 2. Cover remaining unoccupied face edges around vFace without creating phantom midpoints
        for (let e = 0; e < 4; e++) {
          const qA = e;
          const qB = (e + 1) & 3;
          const a = ring[qA];
          const b = ring[qB];
          const m = mids[e];
          const va = getVertex(a[0], a[1], a[2]);
          const vb = getVertex(b[0], b[1], b[2]);
          if (quadOccupied[qA] && quadOccupied[qB]) continue;
          if (quadOccupied[qA] && !quadOccupied[qB]) {
            emitTet(vCenter, vFace, getVertex(m[0], m[1], m[2]), vb, leafIdx);
          } else if (!quadOccupied[qA] && quadOccupied[qB]) {
            emitTet(vCenter, vFace, va, getVertex(m[0], m[1], m[2]), leafIdx);
          } else if (occupiedCornerKeys.has(packGridKey(m[0], m[1], m[2]))) {
            const vm = getVertex(m[0], m[1], m[2]);
            emitTet(vCenter, vFace, va, vm, leafIdx);
            emitTet(vCenter, vFace, vm, vb, leafIdx);
          } else {
            emitTet(vCenter, vFace, va, vb, leafIdx);
          }
        }
      } else {
        // Case A: Check if any edge of this face is split by an occupied edge-neighbor midpoint
        const edgeMidActive: [boolean, boolean, boolean, boolean] = [false, false, false, false];
        let anyEdgeSplit = false;
        const edgeMids: (readonly [number, number, number])[] = [];
        for (let e = 0; e < 4; e++) {
          const a = ring[e];
          const b = ring[(e + 1) & 3];
          const m: readonly [number, number, number] = [(a[0] + b[0]) >>> 1, (a[1] + b[1]) >>> 1, (a[2] + b[2]) >>> 1];
          edgeMids.push(m);
          if (occupiedCornerKeys.has(packGridKey(m[0], m[1], m[2]))) {
            edgeMidActive[e] = true;
            anyEdgeSplit = true;
          }
        }

        if (!anyEdgeSplit) {
          // Even-sum parity diagonal matches BOTH same-level neighbors AND coarser Case B sub-quad diagonal (p_q, fc)
          const u0 = nx !== 0 ? (ring[0][1] / step) : (ring[0][0] / step);
          const v0 = nz !== 0 ? (ring[0][1] / step) : (ring[0][2] / step);
          const useDiag02 = (((u0 + v0) & 1) === 0);
          const v0i = getVertex(ring[0][0], ring[0][1], ring[0][2]);
          const v1i = getVertex(ring[1][0], ring[1][1], ring[1][2]);
          const v2i = getVertex(ring[2][0], ring[2][1], ring[2][2]);
          const v3i = getVertex(ring[3][0], ring[3][1], ring[3][2]);
          if (useDiag02) {
            emitTet(vCenter, v0i, v1i, v2i, leafIdx);
            emitTet(vCenter, v0i, v2i, v3i, leafIdx);
          } else {
            emitTet(vCenter, v1i, v2i, v3i, leafIdx);
            emitTet(vCenter, v1i, v3i, v0i, leafIdx);
          }
        } else {
          const vFace = getVertex(fcx, fcy, fcz);
          for (let e = 0; e < 4; e++) {
            const a = ring[e];
            const b = ring[(e + 1) & 3];
            const va = getVertex(a[0], a[1], a[2]);
            const vb = getVertex(b[0], b[1], b[2]);
            if (edgeMidActive[e]) {
              const m = edgeMids[e];
              const vm = getVertex(m[0], m[1], m[2]);
              emitTet(vCenter, vFace, va, vm, leafIdx);
              emitTet(vCenter, vFace, vm, vb, leafIdx);
            } else {
              emitTet(vCenter, vFace, va, vb, leafIdx);
            }
          }
        }
      }
    }
  }

  const nodeCount = coords.length / 3;
  const elementCount = tets.length / 4;
  const nodes = new Float64Array(coords);
  const elements = new Uint32Array(tets);

  // Extract boundary surface triangles (faces belonging to exactly 1 tetrahedron)
  const faceMap = new Map<string, { count: number; v0: number; v1: number; v2: number }>();
  const TET_FACES: readonly (readonly [number, number, number])[] = [
    [0, 2, 1],
    [0, 1, 3],
    [1, 2, 3],
    [2, 0, 3],
  ];
  for (let e = 0; e < elementCount; e++) {
    const base = e * 4;
    const v = [elements[base], elements[base + 1], elements[base + 2], elements[base + 3]];
    for (let lf = 0; lf < 4; lf++) {
      const a = v[TET_FACES[lf][0]];
      const b = v[TET_FACES[lf][1]];
      const c = v[TET_FACES[lf][2]];
      let k0 = a, k1 = b, k2 = c;
      if (k0 > k1) { const t = k0; k0 = k1; k1 = t; }
      if (k1 > k2) { const t = k1; k1 = k2; k2 = t; }
      if (k0 > k1) { const t = k0; k0 = k1; k1 = t; }
      const key = `${k0}:${k1}:${k2}`;
      const existing = faceMap.get(key);
      if (existing) existing.count++;
      else faceMap.set(key, { count: 1, v0: a, v1: b, v2: c });
    }
  }

  const boundaryList: number[] = [];
  const isBoundaryVertex = new Uint8Array(nodeCount);
  for (const entry of faceMap.values()) {
    if (entry.count === 1) {
      boundaryList.push(entry.v0, entry.v1, entry.v2);
      isBoundaryVertex[entry.v0] = 1;
      isBoundaryVertex[entry.v1] = 1;
      isBoundaryVertex[entry.v2] = 1;
    }
  }

  return {
    mesh: {
      elementKind: 'tet4',
      nodes,
      elements,
      nodeCount,
      elementCount,
    },
    occupiedLeaves,
    elementOwnerLeaf: new Uint32Array(ownerList),
    boundaryTris: new Uint32Array(boundaryList),
    isBoundaryVertex,
  };
}

// ---------------------------------------------------------------------------
// 3D Tetrahedral Quality Evaluation & Smart-Laplacian Relaxation
// ---------------------------------------------------------------------------

const EQUILATERAL_TET_VOL_FACTOR = 8 / (9 * Math.sqrt(3));

interface SingleTetQuality {
  readonly volume: number;
  readonly skewness: number;
  readonly aspectRatio: number;
}

function evaluateSingleTet(
  nodes: Float64Array,
  i0: number,
  i1: number,
  i2: number,
  i3: number,
): SingleTetQuality {
  const x0 = nodes[i0 * 3], y0 = nodes[i0 * 3 + 1], z0 = nodes[i0 * 3 + 2];
  const ax = nodes[i1 * 3] - x0, ay = nodes[i1 * 3 + 1] - y0, az = nodes[i1 * 3 + 2] - z0;
  const bx = nodes[i2 * 3] - x0, by = nodes[i2 * 3 + 1] - y0, bz = nodes[i2 * 3 + 2] - z0;
  const cx = nodes[i3 * 3] - x0, cy = nodes[i3 * 3 + 1] - y0, cz = nodes[i3 * 3 + 2] - z0;

  const bxcx = by * cz - bz * cy, bxcy = bz * cx - bx * cz, bxcz = bx * cy - by * cx;
  const det = ax * bxcx + ay * bxcy + az * bxcz;
  const volume = det / 6;
  if (!(volume > 1e-12)) {
    return { volume, skewness: 1, aspectRatio: Infinity };
  }

  // Exact circumradius: R = | |a|^2 (b x c) + |b|^2 (c x a) + |c|^2 (a x b) | / (2 * |det|)
  const a2 = ax * ax + ay * ay + az * az;
  const b2 = bx * bx + by * by + bz * bz;
  const c2 = cx * cx + cy * cy + cz * cz;

  const cxax = cy * az - cz * ay, cxay = cz * ax - cx * az, cxaz = cx * ay - cy * ax;
  const axbx = ay * bz - az * by, axby = az * bx - ax * bz, axbz = ax * by - ay * bx;

  const rx = a2 * bxcx + b2 * cxax + c2 * axbx;
  const ry = a2 * bxcy + b2 * cxay + c2 * axby;
  const rz = a2 * bxcz + b2 * cxaz + c2 * axbz;
  const rCirc = Math.hypot(rx, ry, rz) / (2 * Math.abs(det));

  // Total surface area of all 4 faces -> exact inradius r_in = 3 * V / A
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const f3x = aby * acz - abz * acy, f3y = abz * acx - abx * acz, f3z = abx * acy - aby * acx;
  const areaSum = 0.5 * (
    Math.hypot(bxcx, bxcy, bxcz)
    + Math.hypot(cxax, cxay, cxaz)
    + Math.hypot(axbx, axby, axbz)
    + Math.hypot(f3x, f3y, f3z)
  );

  if (!(areaSum > 1e-12) || !Number.isFinite(rCirc) || !(rCirc > 1e-12)) {
    return { volume, skewness: 1, aspectRatio: Infinity };
  }

  const vEq = EQUILATERAL_TET_VOL_FACTOR * rCirc * rCirc * rCirc;
  const skewness = Math.max(0, Math.min(1, 1 - volume / vEq));
  const rIn = (3 * volume) / areaSum;
  const aspectRatio = rIn > 1e-15 ? Math.max(1, rCirc / (3 * rIn)) : Infinity;
  return { volume, skewness, aspectRatio };
}

function summarizeDistribution(values: readonly number[]): OctreeMetricDistribution {
  if (values.length === 0) return { min: 0, max: 0, mean: 0, p95: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  let sum = 0;
  for (let i = 0; i < sorted.length; i++) sum += sorted[i];
  const p95Idx = Math.min(sorted.length - 1, Math.floor(0.95 * (sorted.length - 1)));
  return {
    min: round6(sorted[0]),
    max: round6(sorted[sorted.length - 1]),
    mean: round6(sum / sorted.length),
    p95: round6(sorted[p95Idx]),
  };
}

interface MeshQualityEvaluation {
  readonly metrics: OctreeQualityMetrics;
  readonly totalVolumeMM3: number;
  readonly perElementSkewness: Float64Array;
  readonly perElementAspectRatio: Float64Array;
  readonly perElementVolume: Float64Array;
  readonly violatingElementIndices: number[];
  readonly failures: OctreeQualityFailure[];
}

function evaluateTetMeshQuality(
  mesh: FeaMesh3D,
  limits: ResolvedConfig['limits'],
): MeshQualityEvaluation {
  const nElem = mesh.elementCount;
  const nodes = mesh.nodes;
  const elems = mesh.elements;
  const perElementSkewness = new Float64Array(nElem);
  const perElementAspectRatio = new Float64Array(nElem);
  const perElementVolume = new Float64Array(nElem);

  let totalVolume = 0;
  let minVol = Infinity;
  let maxVol = -Infinity;
  let invertedCount = 0;
  let skewViolations = 0;
  let aspectViolations = 0;
  const violatingSet = new Set<number>();

  const faceOwner = new Map<string, number>();
  const volChangeRatios: number[] = [];
  let volRatioViolations = 0;

  const TET_FACES: readonly (readonly [number, number, number])[] = [
    [0, 2, 1],
    [0, 1, 3],
    [1, 2, 3],
    [2, 0, 3],
  ];

  for (let e = 0; e < nElem; e++) {
    const i0 = elems[e * 4], i1 = elems[e * 4 + 1], i2 = elems[e * 4 + 2], i3 = elems[e * 4 + 3];
    const q = evaluateSingleTet(nodes, i0, i1, i2, i3);
    perElementVolume[e] = q.volume;
    perElementSkewness[e] = q.skewness;
    perElementAspectRatio[e] = q.aspectRatio;
    totalVolume += Math.max(0, q.volume);
    if (q.volume < minVol) minVol = q.volume;
    if (q.volume > maxVol) maxVol = q.volume;

    if (!(q.volume > 1e-12)) {
      invertedCount++;
      violatingSet.add(e);
    }
    if (q.skewness > limits.maxSkewness) {
      skewViolations++;
      violatingSet.add(e);
    }
    if (q.aspectRatio > limits.maxAspectRatio) {
      aspectViolations++;
      violatingSet.add(e);
    }

    const v = [i0, i1, i2, i3];
    for (let lf = 0; lf < 4; lf++) {
      let a = v[TET_FACES[lf][0]], b = v[TET_FACES[lf][1]], c = v[TET_FACES[lf][2]];
      if (a > b) { const t = a; a = b; b = t; }
      if (b > c) { const t = b; b = c; c = t; }
      if (a > b) { const t = a; a = b; b = t; }
      const key = `${a}:${b}:${c}`;
      const other = faceOwner.get(key);
      if (other !== undefined) {
        const vA = Math.abs(perElementVolume[other]);
        const vB = Math.abs(q.volume);
        const ratio = Math.min(vA, vB) > 1e-15 ? Math.max(vA, vB) / Math.min(vA, vB) : Infinity;
        volChangeRatios.push(ratio);
        if (ratio > limits.maxVolumeChangeRatio) {
          volRatioViolations++;
          violatingSet.add(e);
          violatingSet.add(other);
        }
      } else {
        faceOwner.set(key, e);
      }
    }
  }

  const skewnessDist = summarizeDistribution(Array.from(perElementSkewness));
  const aspectDist = summarizeDistribution(Array.from(perElementAspectRatio));
  const volChangeDist = volChangeRatios.length > 0
    ? summarizeDistribution(volChangeRatios)
    : { min: 1, max: 1, mean: 1, p95: 1 };

  const failures: OctreeQualityFailure[] = [];
  if (invertedCount > 0) {
    failures.push({
      metric: 'invertedElements',
      observed: invertedCount,
      limit: 0,
      violatingCount: invertedCount,
      message: `${invertedCount} inverted or degenerate tetrahedron element(s) detected (min volume = ${minVol.toExponential(3)} mm^3).`,
    });
  }
  if (skewViolations > 0) {
    failures.push({
      metric: 'skewness',
      observed: skewnessDist.max,
      limit: limits.maxSkewness,
      violatingCount: skewViolations,
      message: `Maximum tetrahedral skewness ${skewnessDist.max} exceeds limit ${limits.maxSkewness} (${skewViolations} violating element(s)).`,
    });
  }
  if (aspectViolations > 0) {
    failures.push({
      metric: 'aspectRatio',
      observed: aspectDist.max,
      limit: limits.maxAspectRatio,
      violatingCount: aspectViolations,
      message: `Maximum tetrahedral aspect ratio ${aspectDist.max} exceeds limit ${limits.maxAspectRatio} (${aspectViolations} violating element(s)).`,
    });
  }
  if (volRatioViolations > 0) {
    failures.push({
      metric: 'volumeChangeRatio',
      observed: volChangeDist.max,
      limit: limits.maxVolumeChangeRatio,
      violatingCount: volRatioViolations,
      message: `Maximum adjacent volume change ratio ${volChangeDist.max} exceeds limit ${limits.maxVolumeChangeRatio} (${volRatioViolations} violating face pair(s)).`,
    });
  }

  return {
    metrics: {
      skewness: skewnessDist,
      aspectRatio: aspectDist,
      volumeChangeRatio: volChangeDist,
      minElementVolumeMM3: round6(minVol),
      maxElementVolumeMM3: round6(maxVol),
      invertedElementCount: invertedCount,
    },
    totalVolumeMM3: round6(totalVolume),
    perElementSkewness,
    perElementAspectRatio,
    perElementVolume,
    violatingElementIndices: [...violatingSet].sort((a, b) => a - b),
    failures,
  };
}

/**
 * Safe smart-Laplacian relaxation on interior vertices: moves a vertex toward the centroid of its
 * 1-ring neighbors only when the move strictly improves worst incident skewness & aspect ratio
 * while keeping every incident tetrahedron strictly positive volume.
 */
function applySafeInteriorRelaxation(
  mesh: FeaMesh3D,
  isBoundaryVertex: Uint8Array,
  iterations = 2,
): boolean {
  const nVert = mesh.nodeCount;
  const nElem = mesh.elementCount;
  const nodes = mesh.nodes;
  const elems = mesh.elements;

  const incidentElems: number[][] = Array.from({ length: nVert }, () => []);
  const neighborVerts: Set<number>[] = Array.from({ length: nVert }, () => new Set<number>());

  for (let e = 0; e < nElem; e++) {
    const base = e * 4;
    const vs = [elems[base], elems[base + 1], elems[base + 2], elems[base + 3]];
    for (let i = 0; i < 4; i++) {
      incidentElems[vs[i]].push(e);
      for (let j = 0; j < 4; j++) {
        if (i !== j) neighborVerts[vs[i]].add(vs[j]);
      }
    }
  }

  let movedAny = false;
  for (let iter = 0; iter < iterations; iter++) {
    for (let v = 0; v < nVert; v++) {
      if (isBoundaryVertex[v]) continue;
      const ring = neighborVerts[v];
      if (ring.size < 4) continue;
      const inc = incidentElems[v];

      let worstSkewBefore = 0;
      let worstArBefore = 1;
      for (const e of inc) {
        const q = evaluateSingleTet(nodes, elems[e * 4], elems[e * 4 + 1], elems[e * 4 + 2], elems[e * 4 + 3]);
        if (q.skewness > worstSkewBefore) worstSkewBefore = q.skewness;
        if (q.aspectRatio > worstArBefore) worstArBefore = q.aspectRatio;
      }

      let sx = 0, sy = 0, sz = 0;
      for (const nb of ring) {
        sx += nodes[nb * 3];
        sy += nodes[nb * 3 + 1];
        sz += nodes[nb * 3 + 2];
      }
      const inv = 1 / ring.size;
      const ox = nodes[v * 3], oy = nodes[v * 3 + 1], oz = nodes[v * 3 + 2];
      const nx = ox + 0.5 * (sx * inv - ox);
      const ny = oy + 0.5 * (sy * inv - oy);
      const nz = oz + 0.5 * (sz * inv - oz);

      nodes[v * 3] = nx;
      nodes[v * 3 + 1] = ny;
      nodes[v * 3 + 2] = nz;

      let valid = true;
      let worstSkewAfter = 0;
      let worstArAfter = 1;
      for (const e of inc) {
        const q = evaluateSingleTet(nodes, elems[e * 4], elems[e * 4 + 1], elems[e * 4 + 2], elems[e * 4 + 3]);
        if (!(q.volume > 1e-12)) {
          valid = false;
          break;
        }
        if (q.skewness > worstSkewAfter) worstSkewAfter = q.skewness;
        if (q.aspectRatio > worstArAfter) worstArAfter = q.aspectRatio;
      }

      if (valid && (worstSkewAfter < worstSkewBefore - 1e-6 || worstArAfter < worstArBefore - 1e-6) && worstSkewAfter <= worstSkewBefore + 1e-9) {
        movedAny = true;
      } else {
        nodes[v * 3] = ox;
        nodes[v * 3 + 1] = oy;
        nodes[v * 3 + 2] = oz;
      }
    }
  }
  return movedAny;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Generates a deterministic, 2:1 balanced, conforming octree adaptive volumetric mesh (`tet4`)
 * driven automatically by surface curvature, wall distance, and thin-gap/wall thickness,
 * enforced by a quality gate with automatic local refinement & smart-Laplacian remediation.
 */
export function generateOctreeAdaptiveMesh(
  input: OctreeAdaptiveMeshInput,
): OctreeAdaptiveMeshResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (!input || typeof input !== 'object') {
    throw new OctreeMeshingError('INVALID_GEOMETRY', 'generateOctreeAdaptiveMesh requires an input object.');
  }

  const surf = buildSurfaceMeshData(input);
  const spanX = surf.maxX - surf.minX;
  const spanY = surf.maxY - surf.minY;
  const spanZ = surf.maxZ - surf.minZ;
  const maxSpan = Math.max(spanX, spanY, spanZ);
  const domainMode = input.domainMode ?? 'solid';
  const padRatio = domainMode === 'fluid_enclosure' ? (input.enclosurePaddingRatio ?? 0.25) : 0.02;
  const rootSide = maxSpan * (1 + 2 * padRatio);
  const midX = 0.5 * (surf.minX + surf.maxX);
  const midY = 0.5 * (surf.minY + surf.maxY);
  const midZ = 0.5 * (surf.minZ + surf.maxZ);
  const originX = midX - 0.5 * rootSide;
  const originY = midY - 0.5 * rootSide;
  const originZ = midZ - 0.5 * rootSide;

  const cfg = resolveConfig(input, surf, rootSide);
  const { tree, counts } = buildAdaptiveOctree(surf, cfg, originX, originY, originZ, rootSide);

  let leaves = tree.collectLeaves();
  let extracted = extractConformingTet4Mesh(tree, leaves, surf, cfg);
  let qualityEval = evaluateTetMeshQuality(extracted.mesh, cfg.limits);

  const remediationHistory: OctreeQualityRemediationPass[] = [];
  let remediationPassesRun = 0;
  let tryLocalRefinement = true;

  while (qualityEval.failures.length > 0 && remediationPassesRun < cfg.maxQualityPasses) {
    remediationPassesRun++;
    const skewBefore = qualityEval.metrics.skewness.max;
    const arBefore = qualityEval.metrics.aspectRatio.max;
    const vrBefore = qualityEval.metrics.volumeChangeRatio.max;

    // Try local refinement of violating leaf cells first if octree depth & budget permit
    let refinedAny = false;
    if (tryLocalRefinement) {
      const targetLeafIndices = new Set<number>();
      for (const eIdx of qualityEval.violatingElementIndices) {
        targetLeafIndices.add(extracted.elementOwnerLeaf[eIdx]);
      }
      for (const leafIdx of [...targetLeafIndices].sort((a, b) => a - b)) {
        const leaf = extracted.occupiedLeaves[leafIdx];
        if (leaf && leaf.level < cfg.maxLevel && tree.leafCount + 7 <= cfg.maxCells) {
          if (tree.split(leaf)) refinedAny = true;
        }
      }
    }

    let action: 'local_refinement' | 'laplacian_relaxation';
    if (refinedAny) {
      action = 'local_refinement';
      counts.balanceCells += tree.balance2To1();
      leaves = tree.collectLeaves();
      extracted = extractConformingTet4Mesh(tree, leaves, surf, cfg);
      qualityEval = evaluateTetMeshQuality(extracted.mesh, cfg.limits);
    } else {
      action = 'laplacian_relaxation';
      const relaxed = applySafeInteriorRelaxation(extracted.mesh, extracted.isBoundaryVertex, 3);
      qualityEval = evaluateTetMeshQuality(extracted.mesh, cfg.limits);
      if (!relaxed && qualityEval.metrics.skewness.max >= skewBefore && qualityEval.metrics.aspectRatio.max >= arBefore) {
        remediationHistory.push({
          pass: remediationPassesRun,
          action,
          worstSkewnessBefore: skewBefore,
          worstSkewnessAfter: qualityEval.metrics.skewness.max,
          worstAspectRatioBefore: arBefore,
          worstAspectRatioAfter: qualityEval.metrics.aspectRatio.max,
          worstVolumeChangeBefore: vrBefore,
          worstVolumeChangeAfter: qualityEval.metrics.volumeChangeRatio.max,
          improved: false,
        });
        break;
      }
    }

    const improved = qualityEval.metrics.skewness.max < skewBefore - 1e-6
      || qualityEval.metrics.aspectRatio.max < arBefore - 1e-6
      || qualityEval.metrics.volumeChangeRatio.max < vrBefore - 1e-6;

    if (action === 'local_refinement' && !improved) {
      // Switch subsequent pass to Laplacian relaxation instead of repeating ineffective refinement
      tryLocalRefinement = false;
    }

    remediationHistory.push({
      pass: remediationPassesRun,
      action,
      worstSkewnessBefore: skewBefore,
      worstSkewnessAfter: qualityEval.metrics.skewness.max,
      worstAspectRatioBefore: arBefore,
      worstAspectRatioAfter: qualityEval.metrics.aspectRatio.max,
      worstVolumeChangeBefore: vrBefore,
      worstVolumeChangeAfter: qualityEval.metrics.volumeChangeRatio.max,
      improved,
    });
  }

  const levelHistogram: Record<number, number> = {};
  let achievedMinLevel = Infinity;
  let achievedMaxLevel = -Infinity;
  for (const leaf of extracted.occupiedLeaves) {
    levelHistogram[leaf.level] = (levelHistogram[leaf.level] ?? 0) + 1;
    if (leaf.level < achievedMinLevel) achievedMinLevel = leaf.level;
    if (leaf.level > achievedMaxLevel) achievedMaxLevel = leaf.level;
  }

  const maxNeighborLevelDiff = tree.computeMaxNeighborLevelDiff(leaves);
  const surfaceQuality = analyzeTriangleMeshQuality(extracted.mesh.nodes, extracted.boundaryTris);
  const expectedVolume = cfg.domainMode === 'solid'
    ? surf.inputVolumeMM3
    : Math.max(1e-9, rootSide * rootSide * rootSide - surf.inputVolumeMM3);
  const volumeRelativeError = round6(Math.abs(qualityEval.totalVolumeMM3 - expectedVolume) / Math.max(1e-9, expectedVolume));

  const meshDigest = computeMeshDigest(extracted.mesh.nodes, extracted.mesh.elements, levelHistogram);
  const deterministicConfigHash = fnv64Text(JSON.stringify({
    domainMode: cfg.domainMode,
    enclosurePaddingRatio: cfg.enclosurePaddingRatio,
    minLevel: cfg.minLevel,
    maxLevel: cfg.maxLevel,
    maxCells: cfg.maxCells,
    curvatureAngleLimitRad: cfg.curvatureAngleLimitRad,
    wallBandFactor: cfg.wallBandFactor,
    gapCellsTarget: cfg.gapCellsTarget,
    limits: cfg.limits,
    inputTriCount: surf.triCount,
    inputVolume: round6(surf.inputVolumeMM3),
  }));

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const generationTimeMs = round6(Math.max(0, t1 - t0));

  const qualityGate: OctreeQualityGateReport = {
    passed: qualityEval.failures.length === 0,
    limits: cfg.limits,
    remediationPassesRun,
    remediationHistory,
    failures: qualityEval.failures,
  };

  const stats: OctreeMeshStats = {
    octreeLeafCount: leaves.length,
    occupiedLeafCount: extracted.occupiedLeaves.length,
    nodeCount: extracted.mesh.nodeCount,
    elementCount: extracted.mesh.elementCount,
    boundaryTriangleCount: extracted.boundaryTris.length / 3,
    minLevel: cfg.minLevel,
    maxLevel: cfg.maxLevel,
    achievedMinLevel,
    achievedMaxLevel,
    levelHistogram,
    maxNeighborLevelDiff,
    is2To1Balanced: maxNeighborLevelDiff <= 1,
    totalVolumeMM3: qualityEval.totalVolumeMM3,
    inputVolumeMM3: round6(surf.inputVolumeMM3),
    volumeRelativeError,
    boundsMM: [
      [round6(surf.minX), round6(surf.minY), round6(surf.minZ)],
      [round6(surf.maxX), round6(surf.maxY), round6(surf.maxZ)],
    ],
    refinementTriggers: {
      curvatureCells: counts.curvatureCells,
      wallDistanceCells: counts.wallDistanceCells,
      thinGapCells: counts.thinGapCells,
      balanceCells: counts.balanceCells,
    },
    detectedFeatures: {
      minCurvatureRadiusMM: surf.minCurvatureRadiusMM !== null ? round6(surf.minCurvatureRadiusMM) : null,
      maxCurvaturePerMM: round6(surf.maxCurvaturePerMM),
      minGapOrThicknessMM: surf.minGapOrThicknessMM !== null ? round6(surf.minGapOrThicknessMM) : null,
      autoMaxLevel: cfg.autoMaxLevel,
    },
    qualityDistribution: qualityEval.metrics,
    generationMetadata: {
      algorithm: 'octree-2to1-conforming-tet4',
      domainMode: cfg.domainMode,
      boundaryLayerPrismsDeferred: true,
      inputWindingNormalized: surf.inputWindingNormalized,
      generationTimeMs,
      deterministicConfigHash,
      meshDigest,
    },
  };

  if (!qualityGate.passed && cfg.throwOnQualityFailure) {
    throw new OctreeMeshingError(
      'QUALITY_GATE_FAILED',
      qualityGate.failures.map((f) => f.message).join(' '),
      { qualityGate, stats },
    );
  }

  return {
    schema: OCTREE_ADAPTIVE_MESH_SCHEMA,
    version: OCTREE_ADAPTIVE_MESH_VERSION,
    status: qualityGate.passed ? 'ok' : 'quality_gate_failed',
    mesh: extracted.mesh,
    inputSurfaceQuality: surf.inputSurfaceQuality,
    surfaceQuality,
    stats,
    qualityGate,
  };
}

/**
 * Bundles any CAE analysis result with its reproducible octree mesh statistics and quality gate
 * so downstream reports and audit logs record cell counts, level histogram, quality distribution,
 * and deterministic mesh digest alongside solver outputs.
 */
export function attachOctreeMeshStats<TAnalysis>(
  analysis: TAnalysis,
  meshResult: OctreeAdaptiveMeshResult,
): ReproducibleAnalysisWithMesh<TAnalysis> {
  return {
    analysis,
    meshStats: meshResult.stats,
    qualityGate: meshResult.qualityGate,
  };
}
