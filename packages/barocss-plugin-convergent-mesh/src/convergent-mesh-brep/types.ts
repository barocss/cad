// Convergent B-Rep x Mesh Modeling & 3D Scan Reverse Engineering (#3498) — Public Types.
import type { BrepCheckReport, Point } from '@barocss/cad';
import type { Brep } from '@barocss/cad/plugin';
import type {
  FittedAnalyticPrimitive,
  FittedConeParams,
  FittedCylinderParams,
  FittedPlaneParams,
  FittedSphereParams,
  FittedTorusParams,
  ReverseEngineeredPrimitiveKind,
  ScanTriangleMesh,
} from '../convergent-mesh-fit-internal.js';
import type { SegmentedMeshPrimitiveRegion } from '../convergent-mesh-solid-internal.js';

export type {
  FittedAnalyticPrimitive,
  FittedConeParams,
  FittedCylinderParams,
  FittedPlaneParams,
  FittedSphereParams,
  FittedTorusParams,
  ReverseEngineeredPrimitiveKind,
  ScanTriangleMesh,
  SegmentedMeshPrimitiveRegion,
};

export interface SynthesizedEditableFeature {
  readonly featureId: string;
  readonly kind: 'extrude' | 'revolve' | 'hole' | 'shell-patch';
  readonly sourceRegionIds: readonly string[];
  readonly parameters: Readonly<Record<string, number | string | boolean>>;
}

export interface MeshToBrepOptions {
  readonly id?: string;
  /** Target RMS fit tolerance in mm (default: 0.05 mm). */
  readonly distanceToleranceMM?: number;
  /** Max normal dihedral angle (deg) for planar region growing (default: 18 deg). */
  readonly normalAngleDeg?: number;
  /** Minimum triangles per segmented region (default: 2). */
  readonly minRegionTriangles?: number;
  /** Synthesize editable parametric feature tree (`Extrude`/`Revolve`/`Hole`) (default: true). */
  readonly synthesizeFeatureTree?: boolean;
}

export interface MeshToBrepResult {
  readonly brep: Brep;
  readonly strictCheck: BrepCheckReport;
  readonly regions: readonly SegmentedMeshPrimitiveRegion[];
  readonly overallRmsDeviationMM: number;
  readonly maxDeviationMM: number;
  readonly synthesizedFeatures: readonly SynthesizedEditableFeature[];
}

export interface ConvergentDatumPlaneCutOp {
  readonly kind: 'datum-plane-cut';
  readonly id?: string;
  /** Point on the cutting datum plane. */
  readonly origin: Point;
  /** Outward normal of the removed half-space (geometry on the negative side is kept). */
  readonly normal: Point;
}

export interface ConvergentCylindricalHoleOp {
  readonly kind: 'cylindrical-hole';
  readonly id?: string;
  readonly origin: Point;
  readonly axis: Point;
  readonly radius: number;
  readonly depth?: number;
  readonly radialSegments?: number;
}

export interface ConvergentMountingBossOp {
  readonly kind: 'mounting-boss';
  readonly id?: string;
  readonly origin: Point;
  readonly axis: Point;
  readonly radius: number;
  readonly height: number;
  readonly radialSegments?: number;
}

export type ConvergentFeatureOp =
  | ConvergentDatumPlaneCutOp
  | ConvergentCylindricalHoleOp
  | ConvergentMountingBossOp;

export interface ConvergentAnalyticFaceGroup {
  readonly groupId: string;
  readonly source: 'scan-mesh' | 'analytic-feature';
  readonly analyticKind?: 'plane' | 'cylinder';
  readonly origin?: Point;
  readonly axisOrNormal?: Point;
  readonly radius?: number;
  readonly triangleStart: number;
  readonly triangleCount: number;
}

export interface ConvergentTaggedMesh {
  readonly id: string;
  readonly positions: readonly Point[];
  readonly indices: readonly number[];
  readonly faceGroups: readonly ConvergentAnalyticFaceGroup[];
}

export interface ConvergentMeshFeatureResult {
  readonly mesh: ConvergentTaggedMesh;
  readonly watertight: boolean;
  readonly openBoundaryEdgeCount: number;
  readonly analyticFaceGroupCount: number;
  readonly removedTriangleCount: number;
  readonly addedTriangleCount: number;
}
