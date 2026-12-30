// Class-A Surface Repair & Continuity Matching (#3452) — Public and Internal Types.
import type { AnalyticSurfaceKind, Brep, BrepCheckReport } from '../../brep/brep-core.js';
import type {
  EdgeContinuityCheckResult,
  SurfaceCurvatureAnalysisResult,
} from '../../analysis/surface-diagnostics.js';
import type { Point, Surface } from '../../types.js';

export type SurfaceRepairBoundaryEdge = 'uMin' | 'uMax' | 'vMin' | 'vMax';
export type UntrimFaceMode = 'all' | 'outer-only' | 'holes-only' | 'selected-holes';
export type SurfaceMatchContinuityOrder = 'G1' | 'G2' | 'G3';

export type SurfaceExtendAngleLaw =
  | { readonly kind: 'constant'; readonly angleDeg: number }
  | { readonly kind: 'linear'; readonly startAngleDeg: number; readonly endAngleDeg: number }
  | { readonly kind: 'smoothstep'; readonly startAngleDeg: number; readonly endAngleDeg: number }
  | { readonly kind: 'cubic'; readonly controlAnglesDeg: readonly [number, number, number, number] }
  | { readonly kind: 'custom'; readonly evaluateDeg: (s: number) => number };

export interface UntrimFaceOptions {
  readonly id?: string;
  readonly brep: Brep;
  /** Target face id or name inside `brep`. */
  readonly faceId: string;
  /**
   * Untrim strategy:
   * - `'all'` (default): restore full underlying parametric surface domain and remove all holes.
   * - `'outer-only'`: restore outer boundary to full domain while keeping interior holes (filtered by `keepHoleIndices`).
   * - `'holes-only'`: preserve outer trim boundary and remove all interior holes.
   * - `'selected-holes'`: preserve outer trim boundary and selectively keep/remove interior holes.
   */
  readonly mode?: UntrimFaceMode;
  /** 0-based interior hole indices to keep (used with `'selected-holes'` or `'outer-only'`). */
  readonly keepHoleIndices?: readonly number[];
  /** 0-based interior hole indices to remove (used with `'selected-holes'` when `keepHoleIndices` is omitted). */
  readonly removeHoleIndices?: readonly number[];
  readonly tolerance?: number;
}

export interface UntrimFaceResult {
  readonly brep: Brep;
  readonly faceId: string;
  readonly mode: UntrimFaceMode;
  readonly surface: Surface;
  readonly analyticKind?: AnalyticSurfaceKind;
  readonly restoredOuterDomain: boolean;
  readonly removedHoleCount: number;
  readonly keptHoleCount: number;
  readonly strictCheck: BrepCheckReport;
  readonly curvature: SurfaceCurvatureAnalysisResult;
}

export interface ExtendSurfaceG2OrLawAngleOptions {
  readonly id?: string;
  readonly surface: Surface;
  readonly edge: SurfaceRepairBoundaryEdge;
  /** Extension length in mm (> 0). */
  readonly distance: number;
  /** `'g2'` for curvature-continuous extension; `'law-angle'` for ruled/ribbon extension at angle theta(s). */
  readonly mode: 'g2' | 'law-angle';
  /** Angle law (required when `mode === 'law-angle'`, defaults to 0 deg). */
  readonly angleLaw?: SurfaceExtendAngleLaw;
  /** Sew extension surface with source surface into a single B-Rep sheet (default: true). */
  readonly sewWithSource?: boolean;
  readonly tolerance?: number;
}

export interface ExtendSurfaceG2OrLawAngleResult {
  readonly mode: 'g2' | 'law-angle';
  readonly edge: SurfaceRepairBoundaryEdge;
  readonly distanceMM: number;
  readonly extensionSurface: Surface;
  readonly brep: Brep;
  readonly strictCheck: BrepCheckReport;
  readonly seamContinuity: EdgeContinuityCheckResult | null;
  readonly extensionCurvature: SurfaceCurvatureAnalysisResult;
  /** Sampled departure angles (deg) at s = 0, 0.25, 0.5, 0.75, 1 relative to source tangent plane. */
  readonly sampledAnglesDeg: readonly number[];
}

export interface MatchSurfaceContinuityOptions {
  readonly id?: string;
  readonly sourceSurface: Surface;
  readonly sourceEdge: SurfaceRepairBoundaryEdge;
  readonly targetSurface: Surface;
  readonly targetEdge: SurfaceRepairBoundaryEdge;
  readonly continuity: SurfaceMatchContinuityOrder;
  /** Preserve opposite boundary position/tangent/curvature (default: true). */
  readonly preserveOppositeEnd?: boolean;
  /** Automatically orient target edge parameter direction to match source edge endpoints (default: true). */
  readonly autoOrient?: boolean;
  /** Sew matched surface with target surface into a strict B-Rep sheet (default: true). */
  readonly sewResult?: boolean;
  readonly tolerance?: number;
}

export interface MatchSurfaceContinuityResult {
  readonly continuity: SurfaceMatchContinuityOrder;
  readonly matchedSurface: Surface;
  readonly brep: Brep;
  readonly strictCheck: BrepCheckReport;
  readonly seamContinuity: EdgeContinuityCheckResult | null;
  readonly matchedCurvature: SurfaceCurvatureAnalysisResult;
  /** Maximum transverse curvature-rate (dKappa/ds, 1/mm^2) jump across the matched seam. */
  readonly maxCurvatureRateJumpPerMM2: number;
}

export interface SrmBoundaryFrame {
  readonly point: Point;
  readonly edgeTangent: Point;
  readonly outwardTangent: Point;
  readonly normal: Point;
  readonly transverseCurvature: number;
  readonly transverseCurvatureRate: number;
}

export interface SrmSurfaceDerivs {
  readonly point: Point;
  readonly du: Point;
  readonly dv: Point;
}
