import type { Brep } from '../brep-core.js';
import type { Curve, Point, Surface } from '../../types.js';

export type RadialEdgeKind = 'wire' | 'boundary' | 'manifold' | 'non-manifold';

export type RadialFaceSide = 'front' | 'back';

export type CellularRegionKind = 'interior' | 'void' | 'exterior' | 'sheet';

export interface RadialVertex {
  readonly id: string;
  readonly point: Point;
  readonly incidentEdgeIds: readonly string[];
}

export interface RadialEdgeUse {
  readonly id: string;
  readonly edgeId: string;
  readonly faceId: string;
  readonly sense: 'forward' | 'reversed';
  /** Dihedral angle (radians in [0, 2*pi)) around edge tangent in circular radial order. */
  readonly radialAngleRad: number;
  /** 0-based position in the edge's circular radial ring. */
  readonly radialIndex: number;
  /** Next edge-use CCW around the edge. */
  readonly radialNextId: string;
  /** Previous edge-use CW around the edge. */
  readonly radialPrevId: string;
}

export interface RadialEdge {
  readonly id: string;
  readonly curve: Curve;
  readonly vertices: readonly [string, string];
  readonly kind: RadialEdgeKind;
  /** O(1) fast-path flag: true iff the edge has exactly 2 incident face-uses. */
  readonly isManifold: boolean;
  /** O(1) fast-path mate pointers for standard 2-face solid edges (null if non-manifold/boundary/wire). */
  readonly manifoldMateIds: readonly [string, string] | null;
  /** Circularly ordered (CCW around edge tangent) edge-use IDs. */
  readonly radialUseIds: readonly string[];
  readonly tangentAtMidpoint: Point;
}

export interface RadialFaceUse {
  readonly id: string;
  readonly faceId: string;
  readonly side: RadialFaceSide;
  /** Oriented outward normal of this face-use (+N for front, -N for back). */
  readonly sampleNormal: Point;
  /** Assigned cellular region ID (populated after region classification). */
  readonly cellId: string | null;
}

export interface RadialFace {
  readonly id: string;
  readonly name?: string;
  readonly surface: Surface;
  readonly outerEdgeUses: readonly { readonly edgeId: string; readonly sense: 'forward' | 'reversed' }[];
  readonly frontUseId: string;
  readonly backUseId: string;
  readonly areaMM2: number;
  readonly centroid: Point;
  readonly normalAtCentroid: Point;
  readonly isInternalShared: boolean;
  readonly isBaffle: boolean;
  readonly sourceBodyId?: string;
}

export interface CellularRegion {
  readonly id: string;
  readonly kind: CellularRegionKind;
  readonly domainId: string;
  readonly materialId: string;
  readonly faceUseIds: readonly string[];
  readonly boundingFaceIds: readonly string[];
  readonly signedVolumeMM3: number;
  readonly centroid: Point;
}

export interface RadialEdgeComplex {
  readonly id: string;
  readonly tolerance: number;
  readonly vertices: readonly RadialVertex[];
  readonly edges: readonly RadialEdge[];
  readonly edgeUses: readonly RadialEdgeUse[];
  readonly faces: readonly RadialFace[];
  readonly faceUses: readonly RadialFaceUse[];
  readonly cells: readonly CellularRegion[];
  readonly nonManifoldEdgeIds: readonly string[];
  readonly manifoldEdgeIds: readonly string[];
  readonly boundaryEdgeIds: readonly string[];
  readonly sharedInternalFaceIds: readonly string[];
  readonly baffleFaceIds: readonly string[];
}

export interface RadialFacePolygonInput {
  readonly id: string;
  readonly name?: string;
  readonly vertices: readonly Point[];
  readonly sourceBodyId?: string;
}

export interface BuildRadialEdgeComplexOptions {
  readonly id?: string;
  /** Optional array of existing B-Rep solids/sheets to merge into a single non-manifold complex. */
  readonly breps?: readonly Brep[];
  /** Optional explicit planar/polygonal faces (e.g. baffles, T-junction fins, cellular walls). */
  readonly polygonFaces?: readonly RadialFacePolygonInput[];
  /** Vertex & edge welding tolerance in mm (default: 1e-4). */
  readonly tolerance?: number;
  /** Optional default material ID assigned to interior volumetric cells (default: 'default'). */
  readonly defaultMaterialId?: string;
}

export interface CellMaterialAssignment {
  /** Match by cell ID, or by a 3D probe point lying inside the cell. */
  readonly cellId?: string;
  readonly probePoint?: Point;
  readonly domainId?: string;
  readonly materialId: string;
}

export interface ConformalCellularTriangle {
  readonly vertices: readonly [number, number, number];
  readonly faceId: string;
  readonly frontCellId: string | null;
  readonly backCellId: string | null;
  readonly frontDomainId: string | null;
  readonly backDomainId: string | null;
  readonly frontMaterialId: string | null;
  readonly backMaterialId: string | null;
  readonly isInternalInterface: boolean;
  readonly isBaffle: boolean;
}

export interface ConformalDomainSummary {
  readonly cellId: string;
  readonly domainId: string;
  readonly materialId: string;
  readonly kind: CellularRegionKind;
  readonly triangleCount: number;
  readonly surfaceAreaMM2: number;
  readonly signedVolumeMM3: number;
}

export interface ConformalCellularMeshResult {
  readonly nodes: readonly Point[];
  readonly triangles: readonly ConformalCellularTriangle[];
  readonly domainSummaries: readonly ConformalDomainSummary[];
  readonly nonManifoldEdgeCount: number;
  readonly conformalInterfaceTriangleCount: number;
  readonly baffleTriangleCount: number;
  /** Guaranteed 0 for shared-node conformal interfaces. */
  readonly maxInterfaceGapMM: number;
}

export interface RadialEdgeVerificationReport {
  readonly valid: boolean;
  readonly issues: readonly string[];
  readonly vertexCount: number;
  readonly edgeCount: number;
  readonly manifoldEdgeCount: number;
  readonly nonManifoldEdgeCount: number;
  readonly boundaryEdgeCount: number;
  readonly faceCount: number;
  readonly cellCount: number;
}

export interface ReRawFaceSpec {
  readonly id: string;
  readonly name?: string;
  readonly surface: Surface;
  readonly boundaryCurves: readonly { readonly curve: Curve; readonly sense: 'forward' | 'reversed' }[];
  readonly sourceBodyId?: string;
}

export interface ReTempEdge {
  readonly id: string;
  readonly curve: Curve;
  readonly vertices: readonly [string, string];
  readonly tangentAtMidpoint: Point;
  readonly midpoint: Point;
}
