import type { Point, XY } from '../../types.js';
import type { BrepMeshFace } from '../brep-tessellate.js';

export interface EdgeDiscretizationOptions {
  /** Maximum allowed chordal sagitta error in mm (default: 0.05 mm). */
  readonly maxChordErrorMM?: number;
  /** Maximum allowed tangent turning angle per segment in radians (default: PI / 16). */
  readonly maxAngleRad?: number;
  /** Minimum segments on a non-linear curve (default: 4). */
  readonly minCurvedSegments?: number;
  /** Maximum segments per edge to bound worst-case subdivision (default: 256). */
  readonly maxSegmentsPerEdge?: number;
}

export interface DiscretizedEdgeRecord {
  readonly edgeId: string;
  readonly startVertexId: string;
  readonly endVertexId: string;
  readonly parameters: readonly number[];
  readonly points: readonly Point[];
  readonly globalVertexIds: readonly number[];
  readonly maxMeasuredChordErrorMM: number;
  readonly segmentCount: number;
}

export interface EdgeFirstDiscretizationResult {
  readonly vertices: readonly Point[];
  readonly edges: readonly DiscretizedEdgeRecord[];
  readonly edgeById: ReadonlyMap<string, DiscretizedEdgeRecord>;
  readonly totalEdgeSamples: number;
  readonly uniqueVertexCount: number;
  readonly maxChordErrorMM: number;
}

export interface ConstrainedDelaunayOptions {
  /** Optional interior Steiner points in UV space to insert before Lawson legalization. */
  readonly steinerPoints?: readonly XY[];
  /** Maximum Lawson flip passes (default: 64). */
  readonly maxFlipPasses?: number;
}

export interface ConstrainedDelaunayUVResult {
  readonly points: readonly XY[];
  readonly triangles: readonly (readonly [number, number, number])[];
  readonly constrainedEdgeCount: number;
  readonly steinerPointCount: number;
  readonly flipCount: number;
  readonly minAngleRad: number;
  readonly boundaryPreserved: boolean;
}

export interface WatertightCoTessellationOptions extends EdgeDiscretizationOptions {
  /** Fallback angular resolution for complex/trimmed/pole surfaces (default: 8 segments per quarter). */
  readonly segmentsPerQuarter?: number;
  /** Run integrated watertight & T-junction verification gate (default: true). */
  readonly verifyWatertight?: boolean;
  /** Spatial weld & T-junction tolerance in mm (default: 1e-6 mm). */
  readonly weldToleranceMM?: number;
}

export interface WatertightEdgePolyline {
  readonly edgeId: string;
  readonly vertexIndices: readonly number[];
  readonly points: Float64Array;
}

export interface WatertightFaceGroup {
  readonly faceId: string;
  readonly kind: BrepMeshFace['kind'] | 'cdt-planar' | 'cdt-uv';
  readonly triangleOffset: number;
  readonly triangleCount: number;
  readonly cdtFlipCount: number;
}

export interface WatertightCoTessellationMesh {
  readonly positions: Float64Array;
  readonly normals: Float64Array;
  readonly indices: Uint32Array;
  readonly triangleFaceIds: readonly string[];
  readonly faces: readonly WatertightFaceGroup[];
  readonly edges: readonly WatertightEdgePolyline[];
  /** Optional per-vertex B-Rep shell index preserving disjoint shell topology when shells touch at a point/line (#4468). */
  readonly vertexShellIds?: Uint32Array;
  /** Effective spatial weld tolerance in mm used to weld this mesh without merging distinct near-tangent boundary branches (#4616). */
  readonly effectiveWeldToleranceMM?: number;
}

export interface TJunctionDiagnostic {
  readonly vertexIndex: number;
  readonly edgeVertexA: number;
  readonly edgeVertexB: number;
  readonly distanceMM: number;
  readonly paramT: number;
}

export interface WatertightVerificationReport {
  readonly isWatertight: boolean;
  readonly isManifold: boolean;
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly uniqueEdgeCount: number;
  readonly openBoundaryEdgeCount: number;
  readonly nonManifoldEdgeCount: number;
  readonly orientationMismatchEdgeCount: number;
  readonly tJunctionCount: number;
  readonly nanVertexCount: number;
  readonly degenerateTriangleCount: number;
  readonly eulerCharacteristic: number;
  readonly tJunctionSamples: readonly TJunctionDiagnostic[];
}

export interface WatertightCoTessellationResult {
  readonly mesh: WatertightCoTessellationMesh;
  readonly edgeDiscretization: EdgeFirstDiscretizationResult;
  readonly verification: WatertightVerificationReport;
  readonly totalCdtFlips: number;
}
