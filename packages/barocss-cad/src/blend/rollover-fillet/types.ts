import type { Brep, BrepCheckReport, BrepEdge, BrepFace } from '../../brep/brep-core.js';
import type { KernelDiagnostic } from '../../core/barocss-error.js';
import type { Point } from '../../types.js';
import type { Geo, Use } from '../edge-finish-reach.js';

export type FilletSeamKind = 'planar-planar' | 'curved-planar' | 'curved-curved';

export type FilletOverflowStrategy =
  | 'direct'
  | 'smooth-overflow'
  | 'cliff-rollover'
  | 'consume-narrow-face'
  | 'chained-wave'
  | 'partial-skip'
  | 'tangent-skip'
  | 'unfeasible';

export interface SkippedFilletEdge {
  readonly edgeName: string;
  readonly diagnostic: KernelDiagnostic;
}

export interface PostBooleanChainHealOptions {
  /** Maximum angular deviation in degrees for merging C1-tangent/colinear split edges (default: 2.0). */
  readonly tangentToleranceDeg?: number;
  /** Edges shorter than this threshold (mm) are treated as boolean micro-slivers (default: max(0.05, 1e-3 * bodyScale)). */
  readonly sliverThresholdMM?: number;
  /** Automatically expand base face-pair names (e.g. `faceA|faceB` -> `faceA|faceB#1`, `#2`) (default: true). */
  readonly expandSplitPieces?: boolean;
  /** Drop smooth/tangent edges (180° dihedral) instead of keeping them in chains (default: true). */
  readonly dropTangentSeams?: boolean;
}

export interface PostBooleanFilletChain {
  readonly id: string;
  readonly edgeNames: readonly string[];
  readonly edgeIds: readonly string[];
  readonly seamKind: FilletSeamKind;
  readonly convexity: 'convex' | 'concave' | 'mixed' | 'unknown';
  readonly closed: boolean;
  readonly totalLengthMM: number;
  readonly mergedSplitCount: number;
  readonly supportFaceNames: readonly string[];
}

export interface PostBooleanChainHealReport {
  readonly chains: readonly PostBooleanFilletChain[];
  readonly resolvedEdgeNames: readonly string[];
  readonly mergedSplitGroups: readonly (readonly string[])[];
  readonly bridgedSliverEdges: readonly string[];
  readonly droppedTangentEdges: readonly string[];
  readonly unresolvedInputs: readonly string[];
}

export interface FilletOverflowEdgeAnalysis {
  readonly edgeName: string;
  readonly edgeId: string;
  readonly seamKind: FilletSeamKind;
  readonly convexity: 'convex' | 'concave' | 'tangent' | 'unknown';
  readonly dihedralDeg: number;
  readonly requiredSetbackMM: number;
  readonly faceNames: readonly [string, string];
  readonly faceReachesMM: readonly [number, number];
  readonly minReachMM: number;
  readonly maxDirectRadiusMM: number;
  readonly overflowDetected: boolean;
  readonly narrowFaceName: string | null;
  readonly downstreamFaceName: string | null;
  readonly recommendedStrategy: FilletOverflowStrategy;
  readonly diagnostic?: KernelDiagnostic;
}

export interface FilletOverflowAnalysisReport {
  readonly radiusMM: number;
  readonly feasible: boolean;
  readonly recommendedStrategy: FilletOverflowStrategy;
  readonly maxDirectRadiusMM: number;
  readonly edges: readonly FilletOverflowEdgeAnalysis[];
  readonly consumedFaceNames: readonly string[];
  readonly diagnostics: readonly KernelDiagnostic[];
}

export interface ResilientFilletOptions {
  readonly id?: string;
  /** Allow overflow/roll-over strategies past narrow adjacent faces (default: true). */
  readonly allowOverflow?: boolean;
  /** Allow consuming/defeaturing overtaken prior bevel/fillet faces and re-filleting (default: true). */
  readonly allowFaceConsumption?: boolean;
  /** Allow multi-wave sequential execution for post-boolean multi-chain selections (default: true). */
  readonly allowChainedWaves?: boolean;
  /**
   * When true, if full-selection fillet fails because one or more edges exceed their adjacent
   * narrow face / curvature limit, apply the fillet to the valid subset and report every skipped
   * edge with its exact `KernelDiagnostic` in `skippedEdges` (default: false, fail-closed).
   */
  readonly allowPartialSkip?: boolean;
  /** Chain healing options for post-boolean split/sliver edges. */
  readonly healOptions?: PostBooleanChainHealOptions;
  /**
   * Total wall-clock budget in ms for the whole resilient strategy ladder (default 20 000 ms, #5303). Each
   * full-selection attempt (direct, overflow/roll-over) additionally gets at most 4 000 ms so a stalled analytic
   * Boolean retry ladder falls through to the cheaper per-chain strategies instead of hanging. When the total
   * budget runs out the call refuses with `[FILLET_BUDGET_EXCEEDED]` rather than running on.
   */
  readonly budgetMs?: number;
}

/** Default total wall-clock budget (ms) for {@link filletEdgesResilient} (#5303). */
export const RESILIENT_FILLET_BUDGET_MS = 20_000;
/** Per full-selection strategy budget cap (ms): a stalled attempt yields to the next strategy (#5303). */
export const RESILIENT_FILLET_STRATEGY_BUDGET_MS = 4_000;

export interface ResilientFilletResult {
  readonly brep: Brep;
  readonly strategy: Exclude<FilletOverflowStrategy, 'tangent-skip' | 'unfeasible'>;
  readonly radiusMM: number;
  readonly appliedEdgeNames: readonly string[];
  readonly healedChains: readonly PostBooleanFilletChain[];
  readonly consumedFaceNames: readonly string[];
  readonly bridgedSliverEdges: readonly string[];
  readonly droppedTangentEdges: readonly string[];
  /** Edges skipped under `allowPartialSkip: true`, each paired with its exact `KernelDiagnostic`. */
  readonly skippedEdges?: readonly SkippedFilletEdge[];
  readonly analysis: FilletOverflowAnalysisReport;
  readonly volumeBeforeMM3: number;
  readonly volumeAfterMM3: number;
  readonly volumeDeltaMM3: number;
  readonly check: BrepCheckReport;
  readonly warnings: readonly string[];
}

export interface RolloverTopology {
  readonly scaleMM: number;
  readonly tol: number;
  readonly faceById: ReadonlyMap<string, BrepFace>;
  readonly edgeById: ReadonlyMap<string, BrepEdge>;
  readonly usesOf: ReadonlyMap<string, readonly Use[]>;
  readonly atVertex: ReadonlyMap<string, readonly BrepEdge[]>;
  readonly geomOf: (faceId: string) => Geo;
}

export interface EdgeEndpointFrame {
  readonly vertexId: string;
  readonly point: Point;
  readonly outTangent: Point;
}
