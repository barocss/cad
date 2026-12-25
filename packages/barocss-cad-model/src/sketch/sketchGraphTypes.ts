import type { P2 } from './profile';
import type { RegionFeatureDirection, RegionFeatureOperation, RegionFeatureRole, VectorNetworkEdge, VectorNetworkEdgeKind, VectorNetworkRegionBinding, VectorNetworkVertex } from './vectorNetwork';

// ---- Data Model ---------------------------------------------------------------------------------------

export type SketchGraphDimensionKind =
  | 'distance'
  | 'dx'
  | 'dy'
  | 'point_line_distance'
  | 'length'
  | 'angle'
  | 'radius'
  | 'diameter'
  | 'arc_angle';

export type SketchGraphConstraint =
  | { readonly id: string; readonly kind: 'fixed'; readonly vertexId?: string; readonly segmentId?: string; readonly x?: number; readonly y?: number }
  | { readonly id: string; readonly kind: 'coincident'; readonly aVertexId: string; readonly bVertexId: string }
  | { readonly id: string; readonly kind: 'horizontal'; readonly segmentId?: string; readonly aVertexId?: string; readonly bVertexId?: string }
  | { readonly id: string; readonly kind: 'vertical'; readonly segmentId?: string; readonly aVertexId?: string; readonly bVertexId?: string }
  | { readonly id: string; readonly kind: 'distance'; readonly aVertexId: string; readonly bVertexId: string; readonly value: number; readonly driven?: boolean; readonly expression?: string }
  | { readonly id: string; readonly kind: 'dx'; readonly aVertexId: string; readonly bVertexId: string; readonly value: number; readonly driven?: boolean; readonly expression?: string }
  | { readonly id: string; readonly kind: 'dy'; readonly aVertexId: string; readonly bVertexId: string; readonly value: number; readonly driven?: boolean; readonly expression?: string }
  | { readonly id: string; readonly kind: 'point_line_distance'; readonly vertexId: string; readonly segmentId: string; readonly value: number; readonly driven?: boolean; readonly expression?: string }
  | { readonly id: string; readonly kind: 'length'; readonly segmentId: string; readonly value: number; readonly driven?: boolean; readonly expression?: string }
  | { readonly id: string; readonly kind: 'equal_length'; readonly segmentAId: string; readonly segmentBId: string }
  | { readonly id: string; readonly kind: 'equal_radius'; readonly segmentAId: string; readonly segmentBId: string }
  | { readonly id: string; readonly kind: 'concentric'; readonly segmentAId: string; readonly segmentBId: string }
  | { readonly id: string; readonly kind: 'collinear'; readonly segmentAId: string; readonly segmentBId: string }
  | { readonly id: string; readonly kind: 'parallel'; readonly segmentAId: string; readonly segmentBId: string }
  | { readonly id: string; readonly kind: 'perpendicular'; readonly segmentAId: string; readonly segmentBId: string }
  | { readonly id: string; readonly kind: 'angle'; readonly segmentAId: string; readonly segmentBId: string; readonly value: number; readonly driven?: boolean; readonly expression?: string }
  | { readonly id: string; readonly kind: 'radius'; readonly segmentId: string; readonly value: number; readonly driven?: boolean; readonly expression?: string }
  | { readonly id: string; readonly kind: 'diameter'; readonly segmentId: string; readonly value: number; readonly driven?: boolean; readonly expression?: string }
  | { readonly id: string; readonly kind: 'arc_angle'; readonly segmentId: string; readonly value: number; readonly driven?: boolean; readonly expression?: string }
  | { readonly id: string; readonly kind: 'tangent'; readonly segmentAId: string; readonly segmentBId: string; readonly mode?: 'external' | 'internal'; readonly sharedVertexId?: string }
  | { readonly id: string; readonly kind: 'curvature'; readonly segmentAId: string; readonly segmentBId: string; readonly sharedVertexId?: string; readonly sign?: 1 | -1 }
  | { readonly id: string; readonly kind: 'midpoint'; readonly vertexId: string; readonly segmentId: string }
  | { readonly id: string; readonly kind: 'point_on_line'; readonly vertexId: string; readonly segmentId: string }
  | { readonly id: string; readonly kind: 'symmetric'; readonly aVertexId?: string; readonly bVertexId?: string; readonly segmentAId?: string; readonly segmentBId?: string; readonly axisSegmentId: string };

export type SketchGraphDimensionConstraint = Extract<SketchGraphConstraint, { readonly kind: SketchGraphDimensionKind }>;

export type SketchGraphConstraintInput =
  | { readonly id?: string; readonly kind: 'fixed'; readonly vertexId?: string; readonly segmentId?: string; readonly x?: number; readonly y?: number }
  | { readonly id?: string; readonly kind: 'coincident'; readonly aVertexId: string; readonly bVertexId: string }
  | { readonly id?: string; readonly kind: 'horizontal'; readonly segmentId?: string; readonly aVertexId?: string; readonly bVertexId?: string }
  | { readonly id?: string; readonly kind: 'vertical'; readonly segmentId?: string; readonly aVertexId?: string; readonly bVertexId?: string }
  | { readonly id?: string; readonly kind: 'distance'; readonly aVertexId: string; readonly bVertexId: string; readonly value: number; readonly driven?: boolean; readonly expression?: string }
  | { readonly id?: string; readonly kind: 'dx'; readonly aVertexId: string; readonly bVertexId: string; readonly value: number; readonly driven?: boolean; readonly expression?: string }
  | { readonly id?: string; readonly kind: 'dy'; readonly aVertexId: string; readonly bVertexId: string; readonly value: number; readonly driven?: boolean; readonly expression?: string }
  | { readonly id?: string; readonly kind: 'point_line_distance'; readonly vertexId: string; readonly segmentId: string; readonly value: number; readonly driven?: boolean; readonly expression?: string }
  | { readonly id?: string; readonly kind: 'length'; readonly segmentId: string; readonly value: number; readonly driven?: boolean; readonly expression?: string }
  | { readonly id?: string; readonly kind: 'equal_length'; readonly segmentAId: string; readonly segmentBId: string }
  | { readonly id?: string; readonly kind: 'equal_radius'; readonly segmentAId: string; readonly segmentBId: string }
  | { readonly id?: string; readonly kind: 'concentric'; readonly segmentAId: string; readonly segmentBId: string }
  | { readonly id?: string; readonly kind: 'collinear'; readonly segmentAId: string; readonly segmentBId: string }
  | { readonly id?: string; readonly kind: 'parallel'; readonly segmentAId: string; readonly segmentBId: string }
  | { readonly id?: string; readonly kind: 'perpendicular'; readonly segmentAId: string; readonly segmentBId: string }
  | { readonly id?: string; readonly kind: 'angle'; readonly segmentAId: string; readonly segmentBId: string; readonly value: number; readonly driven?: boolean; readonly expression?: string }
  | { readonly id?: string; readonly kind: 'radius'; readonly segmentId: string; readonly value: number; readonly driven?: boolean; readonly expression?: string }
  | { readonly id?: string; readonly kind: 'diameter'; readonly segmentId: string; readonly value: number; readonly driven?: boolean; readonly expression?: string }
  | { readonly id?: string; readonly kind: 'arc_angle'; readonly segmentId: string; readonly value: number; readonly driven?: boolean; readonly expression?: string }
  | { readonly id?: string; readonly kind: 'tangent'; readonly segmentAId: string; readonly segmentBId: string; readonly mode?: 'external' | 'internal'; readonly sharedVertexId?: string }
  | { readonly id?: string; readonly kind: 'curvature'; readonly segmentAId: string; readonly segmentBId: string; readonly sharedVertexId?: string; readonly sign?: 1 | -1 }
  | { readonly id?: string; readonly kind: 'midpoint'; readonly vertexId: string; readonly segmentId: string }
  | { readonly id?: string; readonly kind: 'point_on_line'; readonly vertexId: string; readonly segmentId: string }
  | { readonly id?: string; readonly kind: 'symmetric'; readonly aVertexId?: string; readonly bVertexId?: string; readonly segmentAId?: string; readonly segmentBId?: string; readonly axisSegmentId: string };

export interface SketchGraphState {
  readonly vertices: readonly VectorNetworkVertex[];
  readonly edges: readonly VectorNetworkEdge[];
  readonly constraints: readonly SketchGraphConstraint[];
  readonly regionBindings: readonly VectorNetworkRegionBinding[];
  /** Optional sketch/document variables referenced by dimension expressions (#3555). */
  readonly variables?: Readonly<Record<string, number>>;
}

export type SketchGraphOp =
  | {
      readonly type: 'add_point';
      readonly id?: string;
      readonly x: number;
      readonly y: number;
      readonly fixed?: boolean;
      readonly cornerRadius?: number;
    }
  | {
      readonly type: 'move_point';
      readonly id: string;
      readonly x: number;
      readonly y: number;
      readonly force?: boolean;
    }
  | {
      readonly type: 'add_segment';
      readonly id?: string;
      readonly startVertexId: string;
      readonly endVertexId: string;
      readonly kind?: VectorNetworkEdgeKind;
      readonly bulge?: number;
      readonly cp1?: P2;
      readonly cp2?: P2;
      readonly construction?: boolean;
      readonly revolveAxis?: boolean;
    }
  | {
      readonly type: 'split_segment';
      readonly segmentId: string;
      readonly at: number | P2;
      readonly junctionVertexId?: string;
      readonly firstSegmentId?: string;
      readonly secondSegmentId?: string;
    }
  | {
      readonly type: 'delete_segment';
      readonly segmentId: string;
      readonly pruneOrphanVertices?: boolean;
    }
  | {
      readonly type: 'add_constraint';
      readonly constraint: SketchGraphConstraintInput;
    }
  | {
      readonly type: 'remove_constraint';
      readonly constraintId: string;
    }
  | {
      readonly type: 'set_dimension';
      readonly constraintId: string;
      readonly value: number;
      readonly expression?: string;
      readonly driven?: boolean;
    }
  | {
      readonly type: 'toggle_region';
      readonly regionId: string;
      readonly role?: RegionFeatureRole;
      readonly operation?: RegionFeatureOperation;
      readonly depth?: number;
      readonly direction?: RegionFeatureDirection;
    };

export type SketchGraphValidationStage = 1 | 2 | 3 | 4 | 5;

export type SketchGraphOpErrorCode =
  | 'DUPLICATE_ID'
  | 'ENTITY_NOT_FOUND'
  | 'INVALID_COORDINATE'
  | 'INVALID_PARAMETER'
  | 'INVALID_EXPRESSION'
  | 'ZERO_LENGTH_SEGMENT'
  | 'FIXED_VERTEX'
  | 'UNSUPPORTED_CONSTRAINT_TARGET'
  | 'NOT_A_DIMENSION'
  | 'DRIVEN_DIMENSION_READONLY'
  | 'REGION_NOT_FOUND'
  | 'OVER_DEFINED_SUGGESTED_DRIVEN'
  | 'SOLVER_CONFLICT'
  | 'BATCH_ROLLED_BACK';

export interface SketchGraphOverDefineProposal {
  readonly opIndex?: number;
  readonly constraintId: string;
  readonly overDefined: true;
  readonly suggestedDriven: true;
  readonly proposedDrivenConstraint: SketchGraphDimensionConstraint;
  readonly conflicts: readonly string[];
  readonly removableCandidates: readonly string[];
  readonly message: string;
}

export interface SketchGraphMigratedDimension {
  readonly opIndex?: number;
  readonly constraintId: string;
  readonly fromSegmentId: string;
  readonly fromKind: SketchGraphDimensionKind;
  readonly toKind: SketchGraphDimensionKind;
  readonly targetEntityIds: readonly string[];
  readonly value: number;
  readonly driven: boolean;
  readonly message: string;
}

export interface SketchGraphMeasuredDimension {
  readonly id: string;
  readonly kind: SketchGraphDimensionKind;
  readonly value: number;
  readonly driven: boolean;
  readonly expression?: string;
  readonly unit: 'mm' | 'deg';
}

export interface SketchGraphOpResult {
  readonly opIndex: number;
  readonly opType: SketchGraphOp['type'];
  readonly ok: boolean;
  readonly stage: SketchGraphValidationStage;
  readonly code?: SketchGraphOpErrorCode;
  readonly entityIds: readonly string[];
  readonly createdIds?: readonly string[];
  readonly overDefined?: boolean;
  readonly suggestedDriven?: boolean;
  readonly proposedDrivenConstraint?: SketchGraphDimensionConstraint;
  readonly removableCandidates?: readonly string[];
  readonly message: string;
}

export interface SketchGraphConflict {
  readonly stage: 2;
  readonly code: 'SOLVER_CONFLICT';
  readonly constraintIds: readonly string[];
  readonly entityIds: readonly string[];
  readonly minimalConflictingIds: readonly string[];
  readonly singleRemovalFixes: readonly string[];
  readonly opIndex?: number;
  readonly rolledBack: boolean;
  readonly message: string;
}

export type SketchGraphWarningCode =
  | 'INVALID_COORDINATE'
  | 'OPEN_ENDPOINT'
  | 'MICRO_GAP'
  | 'SELF_INTERSECTION'
  | 'REGION_LOST'
  | 'REVOLVE_AXIS_CROSSING'
  | 'EXTRUDE_INVALID'
  | 'ZERO_LENGTH_SEGMENT'
  | 'DUPLICATE_SEGMENT'
  | 'REDUNDANT_CONSTRAINT'
  | 'OVERCONSTRAINED'
  | 'OVER_DEFINED_SUGGESTED_DRIVEN'
  | 'DIMENSION_CONVERTED_TO_DRIVEN'
  | 'DIMENSION_MIGRATED_ON_SPLIT'
  | 'SLIVER_REGION'
  | 'NO_CLOSED_REGION';

export interface SketchGraphWarning {
  readonly stage: SketchGraphValidationStage;
  readonly code: SketchGraphWarningCode;
  readonly severity: 'error' | 'warning' | 'info';
  readonly entityIds: readonly string[];
  readonly location?: P2;
  readonly measuredMm?: number;
  readonly message: string;
}

export interface SketchGraphRegionSummary {
  readonly id: string;
  readonly area: number;
  readonly centroid: P2;
  readonly interiorPoint: P2;
  readonly role: RegionFeatureRole;
  readonly holeCount: number;
  readonly sourceEntityIds: readonly string[];
}

export interface SketchGraphExtrudeValidation {
  readonly attempted: boolean;
  readonly depthMm: number;
  readonly valid: boolean;
  readonly bodyCount: number;
  readonly totalVolumeMm3: number;
  readonly issues: readonly string[];
}

export interface SketchGraphStageSummary {
  readonly stage1SyntaxOk: boolean;
  readonly stage2SolverOk: boolean;
  readonly stage3RegionsOk: boolean;
  readonly stage4ExtrudeOk: boolean | null;
  readonly stage5IntentOk: boolean;
}

export interface SketchGraphDiff {
  readonly addedPoints: readonly { readonly id: string; readonly x: number; readonly y: number }[];
  readonly movedPoints: readonly { readonly id: string; readonly from: P2; readonly to: P2; readonly deltaMm: number }[];
  readonly removedPoints: readonly string[];
  readonly addedSegments: readonly {
    readonly id: string;
    readonly kind: VectorNetworkEdgeKind;
    readonly startVertexId: string;
    readonly endVertexId: string;
  }[];
  readonly removedSegments: readonly string[];
  readonly addedConstraints: readonly string[];
  readonly removedConstraints: readonly string[];
  readonly updatedDimensions: readonly {
    readonly constraintId: string;
    readonly previousValue: number;
    readonly nextValue: number;
  }[];
  readonly toggledRegions: readonly {
    readonly regionId: string;
    readonly previousRole: RegionFeatureRole;
    readonly nextRole: RegionFeatureRole;
  }[];
  readonly lostRegions: readonly string[];
  readonly gainedRegions: readonly string[];
}

export interface ApplySketchGraphOpsOptions {
  /** Roll back only failing op #k and continue applying remaining valid ops (default: true). */
  readonly partialRollback?: boolean;
  /** Roll back an op if it introduces an unsolvable Stage 2 solver conflict (default: true when partialRollback is true). */
  readonly rollbackOnConflict?: boolean;
  /** Micro-gap threshold in mm for Stage 3 open-endpoint proximity diagnostics (default: 2.0). */
  readonly microGapThresholdMm?: number;
  /** Region detection tolerance in mm (default: 1e-4). */
  readonly regionToleranceMm?: number;
  /** Optional Stage 4 strict B-Rep extrusion validation on active regions. */
  readonly validateExtrude?: { readonly depthMm: number };
  /** Optional variable map for resolving dimension expressions (merged over `sketch.variables`). */
  readonly variables?: Readonly<Record<string, number>>;
  /** Optional construction segment ID to treat as the revolve axis for `REVOLVE_AXIS_CROSSING` warnings. */
  readonly revolveAxisSegmentId?: string;
  /** When `true`, automatically converts over-defining driving dimensions to `driven: true` instead of refusing (default: `false`). */
  readonly autoConvertOverDefinedToDriven?: boolean;
}

export interface SketchGraphOpsResponse {
  readonly sketch: SketchGraphState;
  readonly solved: boolean;
  readonly dof: number;
  readonly maxResidual: number;
  readonly conflicts: readonly SketchGraphConflict[];
  readonly regions: readonly SketchGraphRegionSummary[];
  readonly warnings: readonly SketchGraphWarning[];
  readonly stages: SketchGraphStageSummary;
  readonly extrudeValidation: SketchGraphExtrudeValidation | null;
  readonly diff: SketchGraphDiff;
  readonly opResults: readonly SketchGraphOpResult[];
  readonly appliedCount: number;
  readonly rolledBackCount: number;
  /** Live measured readouts for all dimension constraints (driving and driven). */
  readonly measuredDimensions: readonly SketchGraphMeasuredDimension[];
  /** Dimensions automatically migrated when `split_segment` split their parent segment. */
  readonly migratedDimensions: readonly SketchGraphMigratedDimension[];
  /** Over-define auto-driven proposals returned when adding a driving dimension would over-constrain the sketch. */
  readonly overDefineProposals: readonly SketchGraphOverDefineProposal[];
}
