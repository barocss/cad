import type { Point } from '../../types.js';
import type { AnalyticSurfaceDescriptor, AnalyticSurfaceKind } from '../analytic-descriptor.js';
import type { Brep, BrepCheckReport } from '../brep-core.js';

export interface AnalyticSimplificationOptions {
  readonly toleranceMM?: number;
  readonly sampleGrid?: number;
  readonly mergeSplitCylinders?: boolean;
}

export interface AnalyticSurfaceFit {
  readonly descriptor: AnalyticSurfaceDescriptor;
  readonly maxErrorMM: number;
  readonly rmsErrorMM: number;
}

export interface SplitCylinderPair {
  readonly faceIds: readonly [string, string];
  readonly axisOrigin: Point;
  readonly axisDirection: Point;
  readonly radius: number;
  readonly outward: 1 | -1;
  readonly sharedEdgeIds: readonly string[];
}

export interface SimplifyAnalyticFacesResult {
  readonly brep: Brep;
  readonly simplifiedCount: number;
  readonly alreadyAnalyticCount: number;
  readonly remainingNurbsCount: number;
  readonly byKind: Readonly<Record<AnalyticSurfaceKind, number>>;
  readonly faceFits: Readonly<Record<string, AnalyticSurfaceFit>>;
  readonly splitCylinderPairs: readonly SplitCylinderPair[];
}

export interface BrepHealthSummary {
  readonly valid: boolean;
  readonly bodyCount: number;
  readonly shellCount: number;
  readonly closedShellCount: number;
  readonly openShellCount: number;
  readonly faceCount: number;
  readonly analyticFaceCount: number;
  readonly nurbsFaceCount: number;
  readonly facetFaceCount: number;
  readonly edgeCount: number;
  readonly openBoundaryEdgeCount: number;
  readonly zeroLengthEdgeCount: number;
  readonly microSliverFaceCount: number;
  readonly maxVertexToleranceMM: number;
  readonly maxEdgeToleranceMM: number;
  readonly issueCount: number;
}

export interface HealBrepOptions {
  readonly stitchToleranceMM?: number;
  readonly sliverThresholdMM?: number;
  readonly zeroEdgeToleranceMM?: number;
  readonly analyticToleranceMM?: number;
  readonly simplifyAnalytics?: boolean;
  readonly removeSlivers?: boolean;
  readonly collapseZeroLengthEdges?: boolean;
  readonly stitchGaps?: boolean;
  readonly mergeSplitCylinders?: boolean;
}

export interface StitchedEdgePair {
  readonly keptEdgeId: string;
  readonly mergedEdgeId: string;
  readonly gapMM: number;
  readonly newToleranceMM: number;
}

export interface MergedVertexRecord {
  readonly keptVertexId: string;
  readonly mergedVertexId: string;
  readonly distanceMM: number;
}

export interface HealBrepResult {
  readonly brep: Brep;
  readonly before: BrepHealthSummary;
  readonly after: BrepHealthSummary;
  readonly checkReport: BrepCheckReport;
  readonly collapsedZeroLengthEdges: readonly string[];
  readonly removedSliverFaces: readonly string[];
  readonly stitchedEdgePairs: readonly StitchedEdgePair[];
  readonly mergedVertices: readonly MergedVertexRecord[];
  readonly analyticSimplification: SimplifyAnalyticFacesResult | null;
}
