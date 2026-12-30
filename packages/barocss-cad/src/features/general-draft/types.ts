/**
 * General Draft Engine (#3491) — Public and internal geometry/topology types.
 */
import type { Brep, BrepCheckReport, BrepFace } from '../../brep/brep-core.js';
import type { Curve, Point } from '../../types.js';

// ---- Public Types ----

export interface DraftPlaneSpec {
  readonly origin: Point;
  readonly normal?: Point;
}

export interface DraftTangentChainOptions {
  readonly seedFaces: readonly string[];
  readonly pullDirection: Point;
  readonly tangentToleranceDeg?: number;
  readonly propagate?: boolean;
}

export interface DraftTangentChainReport {
  readonly pullDirection: Point;
  readonly seedFaceNames: readonly string[];
  readonly propagatedFaceNames: readonly string[];
  readonly addedFaceNames: readonly string[];
  readonly faceKinds: Readonly<Record<string, 'plane' | 'cylinder' | 'spline' | 'other'>>;
  readonly tangentLinks: readonly {
    readonly edgeName: string;
    readonly faceA: string;
    readonly faceB: string;
    readonly normalAngleDeg: number;
  }[];
  readonly isClosedLoop: boolean;
}

export interface NeutralPlaneDraftOptions {
  readonly faces: readonly string[];
  readonly pullDirection: Point;
  readonly angleDeg: number;
  readonly neutralPlane?: number | DraftPlaneSpec;
  readonly tangentPropagation?: boolean;
  readonly tangentToleranceDeg?: number;
  readonly id?: string;
}

export interface NeutralPlaneDraftResult {
  readonly brep: Brep;
  readonly operation: 'general-draft-neutral-plane';
  readonly pullDirection: Point;
  readonly angleDeg: number;
  readonly neutralCoordinateMM: number;
  readonly seedFaceNames: readonly string[];
  readonly draftedFaceNames: readonly string[];
  readonly propagatedFaceNames: readonly string[];
  readonly chain: DraftTangentChainReport;
  readonly volumeBeforeMM3: number;
  readonly volumeAfterMM3: number;
  readonly volumeDeltaMM3: number;
  readonly check: BrepCheckReport;
}

export type PartingLineDraftMode = 'one-sided' | 'two-sided' | 'step';

export interface PartingLineDraftOptions {
  readonly faces: readonly string[];
  readonly pullDirection: Point;
  readonly angleDeg: number;
  readonly angle2Deg?: number;
  readonly partingCurve?: Curve | readonly Point[];
  readonly partingEdges?: readonly string[];
  readonly partingCoordinate?: number;
  readonly mode?: PartingLineDraftMode;
  readonly side?: 'upper' | 'lower';
  readonly stepOffsetMM?: number;
  readonly samplesPerSegment?: number;
  readonly tangentPropagation?: boolean;
  readonly id?: string;
}

export interface PartingLineDraftResult {
  readonly brep: Brep;
  readonly operation: 'general-draft-parting-line';
  readonly mode: PartingLineDraftMode;
  readonly pullDirection: Point;
  readonly angleDeg: number;
  readonly angle2Deg: number;
  readonly isNonPlanarParting: boolean;
  readonly partingHeightRangeMM: readonly [number, number];
  readonly splitFaceNames: readonly string[];
  readonly partingEdgeNames: readonly string[];
  readonly stepFaceNames: readonly string[];
  readonly volumeBeforeMM3: number;
  readonly volumeAfterMM3: number;
  readonly volumeDeltaMM3: number;
  readonly check: BrepCheckReport;
}

export interface PreFilletedDraftBlendRecord {
  readonly featureId: string;
  readonly kind: 'fillet' | 'chamfer';
  readonly placement: 'top' | 'bottom' | 'side';
  readonly continuity: 'G1' | 'G2';
  readonly sizeMM: number;
  readonly supportFaceNames: readonly [string, string];
  readonly supportNormals: readonly [Point, Point];
  readonly faceNames: readonly string[];
}

export interface PreFilletedWallDraftOptions extends NeutralPlaneDraftOptions {
  readonly continuityOverride?: 'G1' | 'G2';
  readonly g2Tension?: number;
  readonly filletRadiusScale?: number;
  readonly overrideFilletRadiusMM?: number;
  readonly includeChamfers?: boolean;
}

export interface PreFilletedWallDraftResult {
  readonly brep: Brep;
  readonly operation: 'general-draft-pre-filleted';
  readonly pullDirection: Point;
  readonly angleDeg: number;
  readonly neutralCoordinateMM: number;
  readonly draftedFaceNames: readonly string[];
  readonly detectedBlends: readonly PreFilletedDraftBlendRecord[];
  readonly unfilletedCount: number;
  readonly reappliedEdgeNames: readonly string[];
  readonly restoredContinuities: readonly ('G1' | 'G2' | 'chamfer')[];
  readonly sharpIntermediateCheck: BrepCheckReport;
  readonly draftedSharpCheck: BrepCheckReport;
  readonly volumeBeforeMM3: number;
  readonly volumeAfterMM3: number;
  readonly volumeDeltaMM3: number;
  readonly check: BrepCheckReport;
}

// ---- Internal Types ----

export type XY = readonly [number, number];

export interface Sampled3DPartingCurve {
  readonly samples2D: readonly { readonly xy: XY; readonly s: number }[];
  readonly zMin: number;
  readonly zMax: number;
  readonly isNonPlanar: boolean;
}

export interface ExtractedWallLoopItem {
  readonly face: BrepFace;
  readonly faceName: string;
  readonly selected: boolean;
  readonly isStraight: boolean;
  readonly points2D: readonly XY[];
  readonly normals2D: readonly XY[];
}

export interface PreservedThroughHole {
  readonly botLoopUses: readonly { readonly edgeId: string; readonly sense: 'forward' | 'reversed' }[];
  readonly topLoopUses: readonly { readonly edgeId: string; readonly sense: 'forward' | 'reversed' }[];
  readonly botSample2D: readonly XY[];
  readonly topSample2D: readonly XY[];
  readonly wallFaces: readonly BrepFace[];
}

export interface UnselectedStepWallPlan {
  readonly isPlanarSurface: boolean;
  readonly p0: XY;
  readonly t2: XY;
  readonly uMin: number;
  readonly uMax: number;
  readonly startInward: boolean;
  readonly startOutward: boolean;
  readonly endInward: boolean;
  readonly endOutward: boolean;
}

export interface PartingGridLayout {
  readonly partSBySeg: readonly (readonly number[])[];
  readonly stepCorners2D: readonly XY[];
  readonly botPts3: readonly (readonly Point[])[];
  readonly partLoPts3: readonly (readonly Point[])[];
  readonly partHiPts3: readonly (readonly Point[])[];
  readonly topPts3: readonly (readonly Point[])[];
  readonly tol: number;
}
