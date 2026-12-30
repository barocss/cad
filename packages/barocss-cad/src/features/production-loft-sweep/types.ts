/**
 * Production Loft & Sweep Controls (#3492) — Public and internal types.
 */
import type { Brep, BrepCheckReport } from '../../brep/brep-core.js';
import type { Curve, Point, XY } from '../../types.js';
import type { ProfileSegmentInput } from '../extruded-profile-solid.js';
import type { LoftSectionFrame } from '../loft.js';

// ---- Public Types ----

export type LoftEndContinuityKind =
  | 'free'
  | 'normal-to-profile'
  | 'direction-vector'
  | 'tangent-to-face'
  | 'curvature-to-face';

export type ProductionLoftEndCondition =
  | { readonly kind: 'free' }
  | { readonly kind: 'normal-to-profile'; readonly weight?: number }
  | { readonly kind: 'direction-vector'; readonly direction: Point; readonly weight?: number }
  | {
      readonly kind: 'tangent-to-face';
      readonly brep: Brep;
      readonly faceName: string;
      readonly weight?: number;
      readonly flip?: boolean;
    }
  | {
      readonly kind: 'curvature-to-face';
      readonly brep: Brep;
      readonly faceName: string;
      readonly weight?: number;
      readonly curvatureScale?: number;
      readonly flip?: boolean;
    };

export type ProductionLoftSectionInput =
  | {
      readonly kind?: 'profile';
      readonly profile: readonly ProfileSegmentInput[];
      readonly z?: number;
      readonly frame?: LoftSectionFrame;
    }
  | {
      readonly kind: 'point';
      readonly point: Point;
    };

export interface LoftVertexSyncPin {
  /** Normalized arc-length parameter u in [0, 1) on each profile section (length must equal profile section count). */
  readonly sectionParameters: readonly number[];
  readonly label?: string;
}

export interface TwistSyncOptions {
  /** Number of synchronized samples per closed profile ring (default 24, range 8..128). */
  readonly sampleCount?: number;
  /** Optional editable vertex sync connectors pinning corresponding u parameters across profile sections. */
  readonly syncPins?: readonly LoftVertexSyncPin[];
  /** Disable automatic minimum-twist phase search (default true). */
  readonly minimizeTwist?: boolean;
}

export interface TwistSyncSectionSummary {
  readonly sectionIndex: number;
  readonly originalSegmentCount: number;
  readonly phaseOffsetU: number;
  readonly perimeterMM: number;
  readonly centroid: Point;
  readonly normal: Point;
}

export interface LoftSelfIntersectionDiagnostic {
  readonly stationV: number;
  readonly reason: 'loop-self-intersection' | 'ruling-fold-over' | 'degenerate-ring';
  readonly detail: string;
}

export interface TwistAndSelfIntersectionReport {
  readonly synchronizedSampleCount: number;
  readonly edgeCountsBefore: readonly number[];
  readonly sectionSummaries: readonly TwistSyncSectionSummary[];
  readonly resolvedSyncPins: readonly (readonly number[])[];
  readonly totalTwistDeg: number;
  readonly maxLocalTwistDeg: number;
  readonly hasSelfIntersection: boolean;
  readonly selfIntersectionDiagnostics: readonly LoftSelfIntersectionDiagnostic[];
}

export interface ProductionLoftOptions {
  readonly id?: string;
  readonly name?: string;
  readonly sections: readonly ProductionLoftSectionInput[];
  readonly startCondition?: ProductionLoftEndCondition;
  readonly endCondition?: ProductionLoftEndCondition;
  readonly guides?: readonly Curve[];
  readonly centerline?: Curve;
  readonly syncPins?: readonly LoftVertexSyncPin[];
  readonly minimizeTwist?: boolean;
  readonly profileSamples?: number;
  readonly spanSamples?: number;
  readonly rejectSelfIntersection?: boolean;
}

export interface ProductionLoftResult {
  readonly brep: Brep;
  readonly operation: 'production-loft';
  readonly sectionCount: number;
  readonly hasApexStart: boolean;
  readonly hasApexEnd: boolean;
  readonly startContinuity: LoftEndContinuityKind;
  readonly endContinuity: LoftEndContinuityKind;
  readonly startWeight: number;
  readonly endWeight: number;
  readonly maxStartG1ErrorDeg: number;
  readonly maxEndG1ErrorDeg: number;
  readonly maxStartG2Error: number;
  readonly maxEndG2Error: number;
  readonly guideRailCount: number;
  readonly maxGuideDeviationMM: number;
  readonly usedCenterline: boolean;
  readonly syncReport: TwistAndSelfIntersectionReport;
  readonly volumeMM3: number;
  readonly check: BrepCheckReport;
}

export interface ProductionSweepOptions {
  readonly id?: string;
  readonly outer: readonly XY[];
  readonly holes?: readonly (readonly XY[])[];
  readonly xAxis: Point;
  readonly yAxis: Point;
  readonly path: Curve;
  readonly guides?: readonly Curve[];
  readonly samples?: number;
  readonly twistDeg?: number;
  readonly endScale?: number;
  readonly rejectSelfIntersection?: boolean;
}

export interface ProductionSweepResult {
  readonly brep: Brep;
  readonly operation: 'production-sweep';
  readonly pathLengthMM: number;
  readonly stationCount: number;
  readonly guideRailCount: number;
  readonly maxTwistStepDeg: number;
  readonly minFoldOverMargin: number;
  readonly hasSelfIntersection: boolean;
  readonly volumeMM3: number;
  readonly check: BrepCheckReport;
}

// ---- Internal Data Structures ----

export interface ResolvedProfileSection {
  readonly originalIndex: number;
  readonly segmentCount: number;
  readonly frame: {
    readonly origin: Point;
    readonly xAxis: Point;
    readonly yAxis: Point;
    readonly normal: Point;
  };
  readonly dense2D: readonly XY[];
  readonly cumArc: readonly number[];
  readonly perimeter: number;
  readonly centroid2D: XY;
  readonly centroid3D: Point;
}

export interface HermiteSampleRing {
  readonly points: readonly Point[];
  readonly v: number;
}

export interface RmfFrame {
  readonly point: Point;
  readonly tangent: Point;
  readonly xAxis: Point;
  readonly yAxis: Point;
}
