/**
 * #3557: Typed Sketch Graph Local Operations Diff API & 5-Stage Validation Ladder.
 *
 * Pure, framework-free analytic 2D sketch graph engine built on `VectorNetwork`, `@barocss/cad`'s
 * 2D GCS solver (`solveGcs2D`, `analyzeGcsDofNullspace`, `diagnoseMinimalConflictGcs2D`), exact
 * planar curve arrangement region extraction (`detectVectorNetworkRegions`), and strict B-Rep
 * extrude verification (`prismaticFromProfile` + `brepFromPrismatic` + `checkBrep`).
 *
 * Key guarantees:
 * - Every mutation references stable entity IDs (no full sketch JSON re-upload).
 * - Exact analytic splitting for circular arcs (`Math.tan(remainingSweep / 4)`) and cubic Béziers
 *   (De Casteljau subdivision), with 2-vertex curved loops treated as valid closed regions.
 * - Per-operation atomic rollback (`partialRollback: true` default): invalid ops fail with
 *   structured `{ opIndex, opType, stage, code, entityIds, message }` while valid ops apply cleanly.
 * - 5-Stage Validation Ladder response `{ solved, dof, conflicts, regions, warnings, stages, diff, opResults }`.
 */
import {
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  diagnoseMinimalConflictGcs2D,
  prismaticFromProfile,
  solveGcs2D,
  type GcsArc2,
  type GcsConstraint2,
  type GcsDragTarget2,
  type GcsLine2,
  type GcsPoint2,
  type GcsSketch2,
  type GcsSpline2,
  type ProfileSegmentInput,
} from '@barocss/cad';
import type { LoopSegment as DocLoopSegment } from '../doc/nodeTypes';
import { arcOf, type P2 } from './profile';
import {
  detectRevolveAxisCrossings,
  evaluateSketchDimensionExpression,
  reflectPointAcrossLine,
} from './sketchGraphSolverExtras';
import {
  MIN_BOOLEAN_SLIVER_AREA_MM2,
  addNetworkEdge,
  addNetworkVertex,
  buildRegionFeaturePlan,
  createVectorNetwork,
  deleteNetworkEdge,
  detectVectorNetworkRegions,
  setNetworkRegionBinding,
  splitNetworkEdge,
  type RegionFeatureDirection,
  type RegionFeatureOperation,
  type RegionFeatureRole,
  type VectorNetwork,
  type VectorNetworkEdge,
  type VectorNetworkEdgeKind,
  type VectorNetworkRegionBinding,
  type VectorNetworkVertex,
} from './vectorNetwork';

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

// ---- Constants & Helpers ------------------------------------------------------------------------------

const GEOM_EPS = 1e-6;
const ZERO_LEN_EPS = 1e-4;
const MOVE_DIFF_EPS = 1e-6;
const DEFAULT_MICRO_GAP_MM = 2.0;

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isFiniteP2(p: unknown): p is P2 {
  return Array.isArray(p) && p.length === 2 && isFiniteNum(p[0]) && isFiniteNum(p[1]);
}

function dist2(a: P2, b: P2): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function nextUniqueId(prefix: string, existingIds: ReadonlySet<string>): string {
  let n = existingIds.size;
  while (existingIds.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

function asVectorNetwork(state: SketchGraphState): VectorNetwork {
  return {
    vertices: state.vertices,
    edges: state.edges,
    regionBindings: state.regionBindings,
  };
}

function toSketchGraphState(input: SketchGraphState | VectorNetwork): SketchGraphState {
  const rawConstraints = (input.constraints ?? []) as readonly SketchGraphConstraint[];
  const vars = 'variables' in input ? input.variables : undefined;
  return {
    vertices: [...input.vertices],
    edges: [...input.edges],
    constraints: [...rawConstraints],
    regionBindings: [...(input.regionBindings ?? [])],
    ...(vars ? { variables: { ...vars } } : {}),
  };
}

/** Creates an empty or initialized `SketchGraphState` with stable entity IDs. */
export function createSketchGraph(initial?: Partial<SketchGraphState>): SketchGraphState {
  const base = createVectorNetwork({
    vertices: initial?.vertices,
    edges: initial?.edges,
    regionBindings: initial?.regionBindings,
  });
  return {
    vertices: base.vertices,
    edges: base.edges,
    constraints: initial?.constraints ? [...initial.constraints] : [],
    regionBindings: base.regionBindings ?? [],
    ...(initial?.variables ? { variables: { ...initial.variables } } : {}),
  };
}

export function isDimensionConstraint(c: SketchGraphConstraint): c is SketchGraphDimensionConstraint {
  return (
    c.kind === 'distance'
    || c.kind === 'dx'
    || c.kind === 'dy'
    || c.kind === 'point_line_distance'
    || c.kind === 'length'
    || c.kind === 'angle'
    || c.kind === 'radius'
    || c.kind === 'diameter'
    || c.kind === 'arc_angle'
  );
}

/** Computes the exact analytic live measurement of a dimension constraint on `state`. */
export function measureSketchGraphDimensionValue(
  state: SketchGraphState,
  c: SketchGraphDimensionConstraint,
): number | null {
  const vMap = new Map(state.vertices.map(v => [v.id, v]));
  const eMap = new Map(state.edges.map(e => [e.id, e]));
  switch (c.kind) {
    case 'distance': {
      const a = vMap.get(c.aVertexId), b = vMap.get(c.bVertexId);
      return a && b ? dist2([a.x, a.y], [b.x, b.y]) : null;
    }
    case 'dx': {
      const a = vMap.get(c.aVertexId), b = vMap.get(c.bVertexId);
      return a && b ? Math.abs(b.x - a.x) : null;
    }
    case 'dy': {
      const a = vMap.get(c.aVertexId), b = vMap.get(c.bVertexId);
      return a && b ? Math.abs(b.y - a.y) : null;
    }
    case 'point_line_distance': {
      const p = vMap.get(c.vertexId);
      const e = eMap.get(c.segmentId);
      if (!p || !e) return null;
      const a = vMap.get(e.startVertexId), b = vMap.get(e.endVertexId);
      if (!a || !b) return null;
      const dx = b.x - a.x, dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len <= 1e-12) return null;
      return Math.abs(dx * (p.y - a.y) - dy * (p.x - a.x)) / len;
    }
    case 'length': {
      const e = eMap.get(c.segmentId);
      if (!e) return null;
      const a = vMap.get(e.startVertexId), b = vMap.get(e.endVertexId);
      return a && b ? dist2([a.x, a.y], [b.x, b.y]) : null;
    }
    case 'angle': {
      const ea = eMap.get(c.segmentAId), eb = eMap.get(c.segmentBId);
      if (!ea || !eb) return null;
      const a0 = vMap.get(ea.startVertexId), a1 = vMap.get(ea.endVertexId);
      const b0 = vMap.get(eb.startVertexId), b1 = vMap.get(eb.endVertexId);
      if (!a0 || !a1 || !b0 || !b1) return null;
      const dax = a1.x - a0.x, day = a1.y - a0.y;
      const dbx = b1.x - b0.x, dby = b1.y - b0.y;
      if (Math.hypot(dax, day) <= 1e-12 || Math.hypot(dbx, dby) <= 1e-12) return null;
      const deg = (Math.atan2(dax * dby - day * dbx, dax * dbx + day * dby) * 180) / Math.PI;
      return deg;
    }
    case 'radius':
    case 'diameter':
    case 'arc_angle': {
      const e = eMap.get(c.segmentId);
      if (!e || e.kind !== 'arc' || Math.abs(e.bulge ?? 0) <= 1e-9) return null;
      const a = vMap.get(e.startVertexId), b = vMap.get(e.endVertexId);
      if (!a || !b) return null;
      const arc = arcOf([a.x, a.y], [b.x, b.y], e.bulge!);
      if (!Number.isFinite(arc.radius)) return null;
      if (c.kind === 'radius') return arc.radius;
      if (c.kind === 'diameter') return 2 * arc.radius;
      return (Math.abs(arc.sweep) * 180) / Math.PI;
    }
  }
}

/** Measures all driving & driven dimension constraints currently attached to `state`. */
export function measureSketchGraphDimensions(
  state: SketchGraphState,
): readonly SketchGraphMeasuredDimension[] {
  const out: SketchGraphMeasuredDimension[] = [];
  for (const c of state.constraints) {
    if (!isDimensionConstraint(c)) continue;
    const measured = measureSketchGraphDimensionValue(state, c);
    out.push({
      id: c.id,
      kind: c.kind,
      value: measured ?? c.value,
      driven: Boolean(c.driven),
      ...(c.expression ? { expression: c.expression } : {}),
      unit: c.kind === 'angle' || c.kind === 'arc_angle' ? 'deg' : 'mm',
    });
  }
  return out;
}

function syncDrivenDimensionValues(state: SketchGraphState): SketchGraphState {
  let changed = false;
  const nextConstraints = state.constraints.map(c => {
    if (!isDimensionConstraint(c) || !c.driven) return c;
    const measured = measureSketchGraphDimensionValue(state, c);
    if (measured === null || !Number.isFinite(measured) || Math.abs(measured - c.value) <= 1e-12) return c;
    changed = true;
    return { ...c, value: measured };
  });
  return changed ? { ...state, constraints: nextConstraints } : state;
}

function constraintEntityIds(c: SketchGraphConstraint): string[] {
  const ids: string[] = [c.id];
  switch (c.kind) {
    case 'fixed':
      if (c.vertexId) ids.push(c.vertexId);
      if (c.segmentId) ids.push(c.segmentId);
      break;
    case 'coincident':
    case 'distance':
    case 'dx':
    case 'dy':
      ids.push(c.aVertexId, c.bVertexId);
      break;
    case 'horizontal':
    case 'vertical':
      if (c.segmentId) ids.push(c.segmentId);
      if (c.aVertexId) ids.push(c.aVertexId);
      if (c.bVertexId) ids.push(c.bVertexId);
      break;
    case 'length':
    case 'radius':
    case 'diameter':
    case 'arc_angle':
      ids.push(c.segmentId);
      break;
    case 'equal_length':
    case 'equal_radius':
    case 'concentric':
    case 'collinear':
    case 'parallel':
    case 'perpendicular':
    case 'angle':
    case 'tangent':
    case 'curvature':
      ids.push(c.segmentAId, c.segmentBId);
      break;
    case 'midpoint':
    case 'point_on_line':
    case 'point_line_distance':
      ids.push(c.vertexId, c.segmentId);
      break;
    case 'symmetric':
      if (c.aVertexId) ids.push(c.aVertexId);
      if (c.bVertexId) ids.push(c.bVertexId);
      if (c.segmentAId) ids.push(c.segmentAId);
      if (c.segmentBId) ids.push(c.segmentBId);
      ids.push(c.axisSegmentId);
      break;
  }
  return ids;
}

function constraintReferencesSegment(c: SketchGraphConstraint, segmentId: string): boolean {
  switch (c.kind) {
    case 'fixed':
    case 'horizontal':
    case 'vertical':
      return c.segmentId === segmentId;
    case 'length':
    case 'radius':
    case 'diameter':
    case 'arc_angle':
    case 'midpoint':
    case 'point_on_line':
    case 'point_line_distance':
      return c.segmentId === segmentId;
    case 'equal_length':
    case 'equal_radius':
    case 'concentric':
    case 'collinear':
    case 'parallel':
    case 'perpendicular':
    case 'angle':
    case 'tangent':
    case 'curvature':
      return c.segmentAId === segmentId || c.segmentBId === segmentId;
    case 'symmetric':
      return c.axisSegmentId === segmentId || c.segmentAId === segmentId || c.segmentBId === segmentId;
    default:
      return false;
  }
}

function constraintReferencesVertex(c: SketchGraphConstraint, vertexId: string): boolean {
  switch (c.kind) {
    case 'fixed':
      return c.vertexId === vertexId;
    case 'coincident':
    case 'distance':
    case 'dx':
    case 'dy':
      return c.aVertexId === vertexId || c.bVertexId === vertexId;
    case 'symmetric':
      return c.aVertexId === vertexId || c.bVertexId === vertexId;
    case 'horizontal':
    case 'vertical':
      return c.aVertexId === vertexId || c.bVertexId === vertexId;
    case 'midpoint':
    case 'point_on_line':
    case 'point_line_distance':
      return c.vertexId === vertexId;
    default:
      return false;
  }
}

// ---- Stage 2: GCS 2D Constraint Solver Bridge ---------------------------------------------------------

interface InternalGcsSolveOutcome {
  readonly sketch: SketchGraphState;
  readonly solved: boolean;
  readonly dof: number;
  readonly maxResidual: number;
  readonly redundantConstraintIds: readonly string[];
  readonly conflictingConstraintIds: readonly string[];
  readonly minimalConflictingIds: readonly string[];
  readonly singleRemovalFixes: readonly string[];
  readonly status: string;
}

const MAX_ARC_SWEEP_RAD = 2 * Math.PI - 1e-3;

function arcBulgeFromSolvedCenter(a: P2, b: P2, center: P2, prevSign: number): number {
  const a0 = Math.atan2(a[1] - center[1], a[0] - center[0]);
  const a1 = Math.atan2(b[1] - center[1], b[0] - center[0]);
  let sweep = a1 - a0;
  if (prevSign >= 0) {
    while (sweep < 0) sweep += 2 * Math.PI;
    while (sweep > 2 * Math.PI) sweep -= 2 * Math.PI;
    if (sweep > MAX_ARC_SWEEP_RAD) sweep = MAX_ARC_SWEEP_RAD;
  } else {
    while (sweep > 0) sweep -= 2 * Math.PI;
    while (sweep < -2 * Math.PI) sweep += 2 * Math.PI;
    if (sweep < -MAX_ARC_SWEEP_RAD) sweep = -MAX_ARC_SWEEP_RAD;
  }
  return Math.tan(sweep / 4);
}

function resolveConstraintNumericValue(
  c: SketchGraphDimensionConstraint,
  variables?: Readonly<Record<string, number>>,
): number {
  if (c.expression !== undefined && c.expression.trim().length > 0) {
    const evalRes = evaluateSketchDimensionExpression(c.expression, variables);
    if (evalRes.ok) return evalRes.value;
  }
  return c.value;
}

function buildGcsFromSketchGraph(
  state: SketchGraphState,
  variables?: Readonly<Record<string, number>>,
): {
  readonly gcsSketch: GcsSketch2;
  readonly arcCenterByEdge: ReadonlyMap<string, { readonly centerPointId: string; readonly prevSign: number }>;
  readonly bezierControlIdsByEdge: ReadonlyMap<string, readonly [string, string]>;
  readonly gcsConstraintToUserId: ReadonlyMap<string, string>;
} {
  const vMap = new Map(state.vertices.map(v => [v.id, v]));
  const eMap = new Map(state.edges.map(e => [e.id, e]));
  const mergedVars = state.variables || variables ? { ...(state.variables ?? {}), ...(variables ?? {}) } : undefined;

  const points: GcsPoint2[] = state.vertices.map(v => ({
    id: v.id,
    x: v.x,
    y: v.y,
    fixed: Boolean(v.fixed),
  }));

  const lines: GcsLine2[] = [];
  const lineByEdgeId = new Map<string, string>();
  const arcs: GcsArc2[] = [];
  const arcCenterByEdge = new Map<string, { readonly centerPointId: string; readonly prevSign: number }>();
  const arcInfoByEdge = new Map<string, { readonly center: P2; readonly radius: number }>();
  const splines: GcsSpline2[] = [];
  const bezierControlIdsByEdge = new Map<string, readonly [string, string]>();

  for (const e of state.edges) {
    const va = vMap.get(e.startVertexId);
    const vb = vMap.get(e.endVertexId);
    if (!va || !vb) continue;
    if (e.kind === 'line') {
      lines.push({ id: e.id, startPointId: e.startVertexId, endPointId: e.endVertexId });
      lineByEdgeId.set(e.id, e.id);
    } else if (e.kind === 'arc') {
      const bulge = e.bulge ?? 0;
      if (Math.abs(bulge) > 1e-9) {
        const arc = arcOf([va.x, va.y], [vb.x, vb.y], bulge);
        const centerPointId = `__arc_c_${e.id}`;
        points.push({ id: centerPointId, x: arc.center[0], y: arc.center[1] });
        arcs.push({ id: e.id, centerPointId, startPointId: e.startVertexId, endPointId: e.endVertexId, radius: arc.radius });
        arcCenterByEdge.set(e.id, { centerPointId, prevSign: bulge >= 0 ? 1 : -1 });
        arcInfoByEdge.set(e.id, { center: arc.center, radius: arc.radius });
      } else {
        lines.push({ id: e.id, startPointId: e.startVertexId, endPointId: e.endVertexId });
        lineByEdgeId.set(e.id, e.id);
      }
    } else if (e.kind === 'bezier') {
      const cp1Id = `__bez_cp1_${e.id}`;
      const cp2Id = `__bez_cp2_${e.id}`;
      const cp1: P2 = e.cp1 ?? [va.x + (vb.x - va.x) / 3, va.y + (vb.y - va.y) / 3];
      const cp2: P2 = e.cp2 ?? [va.x + (2 * (vb.x - va.x)) / 3, va.y + (2 * (vb.y - va.y)) / 3];
      points.push({ id: cp1Id, x: cp1[0], y: cp1[1] });
      points.push({ id: cp2Id, x: cp2[0], y: cp2[1] });
      splines.push({ id: e.id, controlPointIds: [e.startVertexId, cp1Id, cp2Id, e.endVertexId] });
      bezierControlIdsByEdge.set(e.id, [cp1Id, cp2Id]);
    }
  }

  // Helper to ensure a virtual line exists for vertex-pair constraints and auxiliary constructions.
  const virtualLines = new Map<string, string>();
  const ensureVirtualLine = (aId: string, bId: string): string => {
    const key = `${aId}__${bId}`;
    const existing = virtualLines.get(key);
    if (existing) return existing;
    const lid = `__vline_${virtualLines.size}`;
    lines.push({ id: lid, startPointId: aId, endPointId: bId });
    virtualLines.set(key, lid);
    return lid;
  };

  let auxPointCounter = 0;
  const addAuxPoint = (x: number, y: number): string => {
    const pid = `__aux_p_${auxPointCounter++}`;
    points.push({ id: pid, x, y });
    return pid;
  };

  const gcsConstraints: GcsConstraint2[] = [];
  const gcsConstraintToUserId = new Map<string, string>();
  const pushConstraint = (c: GcsConstraint2, userId: string): void => {
    gcsConstraints.push(c);
    gcsConstraintToUserId.set(c.id, userId);
  };

  for (const c of state.constraints) {
    // Driven/reference dimensions are live measurement outputs and NEVER enter solver equations.
    if (isDimensionConstraint(c) && c.driven) continue;

    switch (c.kind) {
      case 'fixed': {
        if (c.segmentId) {
          const aMeta = arcCenterByEdge.get(c.segmentId);
          const ea = eMap.get(c.segmentId);
          const info = arcInfoByEdge.get(c.segmentId);
          if (!aMeta || !ea || !info) break;
          pushConstraint(
            { id: c.id, kind: 'fixed', pointId: aMeta.centerPointId, x: c.x ?? info.center[0], y: c.y ?? info.center[1] },
            c.id,
          );
          // For a 180-degree semicircle arc, keep the fixed center collinear with (start, end)
          // so diametric endpoints expand symmetrically around (cx, cy) when radius is edited (#3657).
          if (Math.abs(Math.abs(ea.bulge ?? 0) - 1) < 1e-6) {
            pushConstraint(
              {
                id: `${c.id}__semi`,
                kind: 'point-on-line',
                pointId: aMeta.centerPointId,
                lineId: ensureVirtualLine(ea.startVertexId, ea.endVertexId),
              },
              c.id,
            );
          }
          break;
        }
        if (!c.vertexId) break;
        const v = vMap.get(c.vertexId);
        if (!v) break;
        pushConstraint({ id: c.id, kind: 'fixed', pointId: c.vertexId, x: c.x ?? v.x, y: c.y ?? v.y }, c.id);
        break;
      }
      case 'coincident':
        pushConstraint({ id: c.id, kind: 'coincident', pointA: c.aVertexId, pointB: c.bVertexId }, c.id);
        break;
      case 'horizontal': {
        const lid = c.segmentId && lineByEdgeId.has(c.segmentId)
          ? c.segmentId
          : (c.aVertexId && c.bVertexId ? ensureVirtualLine(c.aVertexId, c.bVertexId) : null);
        if (lid) pushConstraint({ id: c.id, kind: 'horizontal', lineId: lid }, c.id);
        break;
      }
      case 'vertical': {
        const lid = c.segmentId && lineByEdgeId.has(c.segmentId)
          ? c.segmentId
          : (c.aVertexId && c.bVertexId ? ensureVirtualLine(c.aVertexId, c.bVertexId) : null);
        if (lid) pushConstraint({ id: c.id, kind: 'vertical', lineId: lid }, c.id);
        break;
      }
      case 'distance': {
        const val = resolveConstraintNumericValue(c, mergedVars);
        pushConstraint({ id: c.id, kind: 'distance', pointA: c.aVertexId, pointB: c.bVertexId, value: val }, c.id);
        break;
      }
      case 'dx': {
        const va = vMap.get(c.aVertexId);
        const vb = vMap.get(c.bVertexId);
        if (!va || !vb) break;
        const val = Math.abs(resolveConstraintNumericValue(c, mergedVars));
        if (val <= 1e-9) {
          pushConstraint({ id: c.id, kind: 'vertical', lineId: ensureVirtualLine(c.aVertexId, c.bVertexId) }, c.id);
        } else {
          const sign = vb.x - va.x < -1e-9 ? -1 : 1;
          const initX = Math.abs(vb.x - va.x) > 1e-6 ? vb.x : va.x + sign * val;
          const pAux = addAuxPoint(initX, va.y);
          pushConstraint({ id: `${c.id}__h`, kind: 'horizontal', lineId: ensureVirtualLine(c.aVertexId, pAux) }, c.id);
          pushConstraint({ id: `${c.id}__v`, kind: 'vertical', lineId: ensureVirtualLine(pAux, c.bVertexId) }, c.id);
          pushConstraint({ id: c.id, kind: 'distance', pointA: c.aVertexId, pointB: pAux, value: val }, c.id);
        }
        break;
      }
      case 'dy': {
        const va = vMap.get(c.aVertexId);
        const vb = vMap.get(c.bVertexId);
        if (!va || !vb) break;
        const val = Math.abs(resolveConstraintNumericValue(c, mergedVars));
        if (val <= 1e-9) {
          pushConstraint({ id: c.id, kind: 'horizontal', lineId: ensureVirtualLine(c.aVertexId, c.bVertexId) }, c.id);
        } else {
          const sign = vb.y - va.y < -1e-9 ? -1 : 1;
          const initY = Math.abs(vb.y - va.y) > 1e-6 ? vb.y : va.y + sign * val;
          const pAux = addAuxPoint(va.x, initY);
          pushConstraint({ id: `${c.id}__v`, kind: 'vertical', lineId: ensureVirtualLine(c.aVertexId, pAux) }, c.id);
          pushConstraint({ id: `${c.id}__h`, kind: 'horizontal', lineId: ensureVirtualLine(pAux, c.bVertexId) }, c.id);
          pushConstraint({ id: c.id, kind: 'distance', pointA: c.aVertexId, pointB: pAux, value: val }, c.id);
        }
        break;
      }
      case 'point_line_distance': {
        const vp = vMap.get(c.vertexId);
        const seg = eMap.get(c.segmentId);
        if (!vp || !seg || !lineByEdgeId.has(seg.id)) break;
        const va = vMap.get(seg.startVertexId);
        const vb = vMap.get(seg.endVertexId);
        if (!va || !vb) break;
        const val = Math.abs(resolveConstraintNumericValue(c, mergedVars));
        if (val <= 1e-9) {
          pushConstraint({ id: c.id, kind: 'point-on-line', pointId: c.vertexId, lineId: seg.id }, c.id);
        } else {
          const dx = vb.x - va.x;
          const dy = vb.y - va.y;
          const segLen = Math.hypot(dx, dy);
          const lenSq = Math.max(dx * dx + dy * dy, 1e-12);
          const t = ((vp.x - va.x) * dx + (vp.y - va.y) * dy) / lenSq;
          let fx = va.x + t * dx;
          let fy = va.y + t * dy;
          const perpX = vp.x - fx;
          const perpY = vp.y - fy;
          if (Math.hypot(perpX, perpY) <= 1e-6) {
            // Avoid 0/0 distance-Jacobian singularity when `vp` starts directly on `seg`:
            // offset initial `pFoot` along the line normal so `distance(vp, pFoot, val)` has
            // a well-conditioned unit gradient from iteration 0.
            const nx = segLen > 1e-12 ? -dy / segLen : 0;
            const ny = segLen > 1e-12 ? dx / segLen : 1;
            const sideSign = perpX * nx + perpY * ny < -1e-12 ? -1 : 1;
            const initOffset = Math.min(1e-3, val * 0.1);
            fx -= sideSign * nx * initOffset;
            fy -= sideSign * ny * initOffset;
          }
          const pFoot = addAuxPoint(fx, fy);
          const lPerp = ensureVirtualLine(c.vertexId, pFoot);
          pushConstraint({ id: `${c.id}__on`, kind: 'point-on-line', pointId: pFoot, lineId: seg.id }, c.id);
          pushConstraint({ id: `${c.id}__perp`, kind: 'perpendicular', lineA: lPerp, lineB: seg.id }, c.id);
          pushConstraint({ id: c.id, kind: 'distance', pointA: c.vertexId, pointB: pFoot, value: val }, c.id);
        }
        break;
      }
      case 'length':
        if (lineByEdgeId.has(c.segmentId)) {
          const val = resolveConstraintNumericValue(c, mergedVars);
          pushConstraint({ id: c.id, kind: 'length', lineId: c.segmentId, value: val }, c.id);
        }
        break;
      case 'equal_length':
        if (lineByEdgeId.has(c.segmentAId) && lineByEdgeId.has(c.segmentBId)) {
          pushConstraint({ id: c.id, kind: 'equal-length', lineA: c.segmentAId, lineB: c.segmentBId }, c.id);
        }
        break;
      case 'equal_radius': {
        const aMeta = arcCenterByEdge.get(c.segmentAId);
        const bMeta = arcCenterByEdge.get(c.segmentBId);
        const ea = eMap.get(c.segmentAId);
        const eb = eMap.get(c.segmentBId);
        if (aMeta && bMeta && ea && eb) {
          const rLineA = ensureVirtualLine(aMeta.centerPointId, ea.startVertexId);
          const rLineB = ensureVirtualLine(bMeta.centerPointId, eb.startVertexId);
          pushConstraint({ id: c.id, kind: 'equal-length', lineA: rLineA, lineB: rLineB }, c.id);
        }
        break;
      }
      case 'concentric': {
        const aMeta = arcCenterByEdge.get(c.segmentAId);
        const bMeta = arcCenterByEdge.get(c.segmentBId);
        if (aMeta && bMeta) {
          pushConstraint({ id: c.id, kind: 'coincident', pointA: aMeta.centerPointId, pointB: bMeta.centerPointId }, c.id);
        }
        break;
      }
      case 'collinear': {
        const ea = eMap.get(c.segmentAId);
        const eb = eMap.get(c.segmentBId);
        if (ea && eb && ea.id !== eb.id && lineByEdgeId.has(ea.id) && lineByEdgeId.has(eb.id)) {
          // Exclude endpoints of `eb` shared with `ea` (and duplicate endpoints of `eb`):
          // emitting `point-on-line(v, ea)` when `v ∈ {ea.startVertexId, ea.endVertexId}`
          // injects an identically zero Jacobian row that falsely flags the sketch over-constrained.
          const unshared: string[] = [];
          for (const vid of [eb.startVertexId, eb.endVertexId]) {
            if (vid === ea.startVertexId || vid === ea.endVertexId) continue;
            if (!unshared.includes(vid)) unshared.push(vid);
          }
          for (let i = 0; i < unshared.length; i++) {
            pushConstraint(
              {
                id: unshared.length === 1 ? c.id : `${c.id}__${i}`,
                kind: 'point-on-line',
                pointId: unshared[i],
                lineId: ea.id,
              },
              c.id,
            );
          }
        }
        break;
      }
      case 'parallel':
        if (lineByEdgeId.has(c.segmentAId) && lineByEdgeId.has(c.segmentBId)) {
          pushConstraint({ id: c.id, kind: 'parallel', lineA: c.segmentAId, lineB: c.segmentBId }, c.id);
        }
        break;
      case 'perpendicular':
        if (lineByEdgeId.has(c.segmentAId) && lineByEdgeId.has(c.segmentBId)) {
          pushConstraint({ id: c.id, kind: 'perpendicular', lineA: c.segmentAId, lineB: c.segmentBId }, c.id);
        }
        break;
      case 'angle':
        if (lineByEdgeId.has(c.segmentAId) && lineByEdgeId.has(c.segmentBId)) {
          const val = resolveConstraintNumericValue(c, mergedVars);
          pushConstraint(
            { id: c.id, kind: 'angle', lineA: c.segmentAId, lineB: c.segmentBId, value: (val * Math.PI) / 180 },
            c.id,
          );
        }
        break;
      case 'radius':
        if (arcCenterByEdge.has(c.segmentId)) {
          const val = resolveConstraintNumericValue(c, mergedVars);
          pushConstraint({ id: c.id, kind: 'arc-radius', arcId: c.segmentId, value: val }, c.id);
        }
        break;
      case 'diameter':
        if (arcCenterByEdge.has(c.segmentId)) {
          const val = resolveConstraintNumericValue(c, mergedVars);
          pushConstraint({ id: c.id, kind: 'arc-radius', arcId: c.segmentId, value: val * 0.5 }, c.id);
        }
        break;
      case 'arc_angle': {
        const aMeta = arcCenterByEdge.get(c.segmentId);
        const ea = eMap.get(c.segmentId);
        if (aMeta && ea) {
          const val = resolveConstraintNumericValue(c, mergedVars);
          const lStart = ensureVirtualLine(aMeta.centerPointId, ea.startVertexId);
          const lEnd = ensureVirtualLine(aMeta.centerPointId, ea.endVertexId);
          const signedRad = ((aMeta.prevSign >= 0 ? 1 : -1) * Math.abs(val) * Math.PI) / 180;
          pushConstraint({ id: c.id, kind: 'angle', lineA: lStart, lineB: lEnd, value: signedRad }, c.id);
        }
        break;
      }
      case 'tangent': {
        const ea = eMap.get(c.segmentAId);
        const eb = eMap.get(c.segmentBId);
        if (!ea || !eb) break;
        const aIsLine = lineByEdgeId.has(ea.id);
        const bIsLine = lineByEdgeId.has(eb.id);
        const aIsArc = arcCenterByEdge.has(ea.id);
        const bIsArc = arcCenterByEdge.has(eb.id);
        const aIsSpline = bezierControlIdsByEdge.has(ea.id);
        const bIsSpline = bezierControlIdsByEdge.has(eb.id);
        const detectedShared = c.sharedVertexId ?? (
          ea.startVertexId === eb.startVertexId || ea.startVertexId === eb.endVertexId
            ? ea.startVertexId
            : (ea.endVertexId === eb.startVertexId || ea.endVertexId === eb.endVertexId
              ? ea.endVertexId
              : undefined)
        );
        if ((aIsLine && bIsArc) || (bIsLine && aIsArc)) {
          const lineEdge = aIsLine ? ea : eb;
          const arcEdge = aIsLine ? eb : ea;
          if (detectedShared && (arcEdge.startVertexId === detectedShared || arcEdge.endVertexId === detectedShared)) {
            // Shared-vertex Line–Arc G1 tangency: radial vector (center -> shared) ⊥ line (full first-order Jacobian rank).
            const arcMeta = arcCenterByEdge.get(arcEdge.id)!;
            const radialLine = ensureVirtualLine(arcMeta.centerPointId, detectedShared);
            pushConstraint({ id: c.id, kind: 'perpendicular', lineA: lineEdge.id, lineB: radialLine }, c.id);
          } else {
            // Separated-entity Line–Arc tangency: |dist(center, line)| = radius.
            pushConstraint({ id: c.id, kind: 'tangent-line-arc', lineId: lineEdge.id, arcId: arcEdge.id }, c.id);
          }
        } else if (aIsArc && bIsArc) {
          if (detectedShared) {
            // Shared-vertex Arc–Arc G1 tangency: centerA, sharedVertex, centerB are collinear (full first-order Jacobian rank).
            const aMeta = arcCenterByEdge.get(ea.id)!;
            const bMeta = arcCenterByEdge.get(eb.id)!;
            const radA = ensureVirtualLine(aMeta.centerPointId, detectedShared);
            const radB = ensureVirtualLine(detectedShared, bMeta.centerPointId);
            pushConstraint({ id: c.id, kind: 'parallel', lineA: radA, lineB: radB }, c.id);
          } else {
            let mode = c.mode;
            if (!mode) {
              const infoA = arcInfoByEdge.get(ea.id);
              const infoB = arcInfoByEdge.get(eb.id);
              if (infoA && infoB) {
                const d = dist2(infoA.center, infoB.center);
                mode = Math.abs(d - Math.abs(infoA.radius - infoB.radius)) < Math.abs(d - (infoA.radius + infoB.radius))
                  ? 'internal'
                  : 'external';
              }
            }
            pushConstraint({ id: c.id, kind: 'tangent-arc-arc', arcA: ea.id, arcB: eb.id, ...(mode ? { mode } : {}) }, c.id);
          }
        } else if (aIsLine && bIsSpline) {
          const sharedStart = detectedShared
            ? eb.startVertexId === detectedShared
            : (eb.startVertexId === ea.startVertexId || eb.startVertexId === ea.endVertexId);
          pushConstraint({ id: c.id, kind: 'tangent-line-spline', lineId: ea.id, splineId: eb.id, end: sharedStart ? 'start' : 'end' }, c.id);
        } else if (bIsLine && aIsSpline) {
          const sharedStart = detectedShared
            ? ea.startVertexId === detectedShared
            : (ea.startVertexId === eb.startVertexId || ea.startVertexId === eb.endVertexId);
          pushConstraint({ id: c.id, kind: 'tangent-line-spline', lineId: eb.id, splineId: ea.id, end: sharedStart ? 'start' : 'end' }, c.id);
        } else if (aIsSpline && bIsSpline) {
          const endA = detectedShared
            ? (ea.endVertexId === detectedShared ? 'end' : 'start')
            : (ea.endVertexId === eb.startVertexId || ea.endVertexId === eb.endVertexId ? 'end' : 'start');
          const endB = detectedShared
            ? (eb.startVertexId === detectedShared ? 'start' : 'end')
            : (eb.startVertexId === ea.startVertexId || eb.startVertexId === ea.endVertexId ? 'start' : 'end');
          pushConstraint({ id: c.id, kind: 'tangent-spline-spline', splineA: ea.id, endA, splineB: eb.id, endB }, c.id);
        } else if ((aIsArc && bIsSpline) || (bIsArc && aIsSpline)) {
          const arcEdge = aIsArc ? ea : eb;
          const spEdge = aIsArc ? eb : ea;
          const arcMeta = arcCenterByEdge.get(arcEdge.id)!;
          const [cp1Id, cp2Id] = bezierControlIdsByEdge.get(spEdge.id)!;
          const sharedVid = detectedShared ?? spEdge.startVertexId;
          const isStart = sharedVid === spEdge.startVertexId;
          const handleCpId = isStart ? cp1Id : cp2Id;
          const radialLine = ensureVirtualLine(arcMeta.centerPointId, sharedVid);
          const handleLine = ensureVirtualLine(sharedVid, handleCpId);
          pushConstraint({ id: c.id, kind: 'perpendicular', lineA: radialLine, lineB: handleLine }, c.id);
        }
        break;
      }
      case 'curvature': {
        const ea = eMap.get(c.segmentAId);
        const eb = eMap.get(c.segmentBId);
        if (!ea || !eb) break;
        const aIsLine = lineByEdgeId.has(ea.id);
        const bIsLine = lineByEdgeId.has(eb.id);
        const aIsArc = arcCenterByEdge.has(ea.id);
        const bIsArc = arcCenterByEdge.has(eb.id);
        const aIsSpline = bezierControlIdsByEdge.has(ea.id);
        const bIsSpline = bezierControlIdsByEdge.has(eb.id);
        if (aIsLine && bIsSpline) {
          const isStart = c.sharedVertexId
            ? eb.startVertexId === c.sharedVertexId
            : (eb.startVertexId === ea.startVertexId || eb.startVertexId === ea.endVertexId);
          pushConstraint({ id: c.id, kind: 'curvature-line-spline', lineId: ea.id, splineId: eb.id, end: isStart ? 'start' : 'end' }, c.id);
        } else if (bIsLine && aIsSpline) {
          const isStart = c.sharedVertexId
            ? ea.startVertexId === c.sharedVertexId
            : (ea.startVertexId === eb.startVertexId || ea.startVertexId === eb.endVertexId);
          pushConstraint({ id: c.id, kind: 'curvature-line-spline', lineId: eb.id, splineId: ea.id, end: isStart ? 'start' : 'end' }, c.id);
        } else if (aIsArc && bIsSpline) {
          const isStart = c.sharedVertexId
            ? eb.startVertexId === c.sharedVertexId
            : (eb.startVertexId === ea.startVertexId || eb.startVertexId === ea.endVertexId);
          pushConstraint({ id: c.id, kind: 'curvature-arc-spline', arcId: ea.id, splineId: eb.id, end: isStart ? 'start' : 'end', ...(c.sign ? { sign: c.sign } : {}) }, c.id);
        } else if (bIsArc && aIsSpline) {
          const isStart = c.sharedVertexId
            ? ea.startVertexId === c.sharedVertexId
            : (ea.startVertexId === eb.startVertexId || ea.startVertexId === eb.endVertexId);
          pushConstraint({ id: c.id, kind: 'curvature-arc-spline', arcId: eb.id, splineId: ea.id, end: isStart ? 'start' : 'end', ...(c.sign ? { sign: c.sign } : {}) }, c.id);
        } else if (aIsSpline && bIsSpline) {
          const endA = c.sharedVertexId
            ? (ea.endVertexId === c.sharedVertexId ? 'end' : 'start')
            : (ea.endVertexId === eb.startVertexId || ea.endVertexId === eb.endVertexId ? 'end' : 'start');
          const endB = c.sharedVertexId
            ? (eb.startVertexId === c.sharedVertexId ? 'start' : 'end')
            : (eb.startVertexId === ea.startVertexId || eb.startVertexId === ea.endVertexId ? 'start' : 'end');
          pushConstraint({ id: c.id, kind: 'curvature-spline-spline', splineA: ea.id, endA, splineB: eb.id, endB }, c.id);
        } else if (aIsArc && bIsArc) {
          const aMeta = arcCenterByEdge.get(ea.id)!;
          const bMeta = arcCenterByEdge.get(eb.id)!;
          const rLineA = ensureVirtualLine(aMeta.centerPointId, ea.startVertexId);
          const rLineB = ensureVirtualLine(bMeta.centerPointId, eb.startVertexId);
          pushConstraint({ id: `${c.id}__eqr`, kind: 'equal-length', lineA: rLineA, lineB: rLineB }, c.id);
        }
        break;
      }
      case 'midpoint':
        if (lineByEdgeId.has(c.segmentId)) {
          pushConstraint({ id: c.id, kind: 'midpoint', pointId: c.vertexId, lineId: c.segmentId }, c.id);
        }
        break;
      case 'point_on_line':
        if (lineByEdgeId.has(c.segmentId)) {
          pushConstraint({ id: c.id, kind: 'point-on-line', pointId: c.vertexId, lineId: c.segmentId }, c.id);
        }
        break;
      case 'symmetric': {
        if (!lineByEdgeId.has(c.axisSegmentId)) break;
        if (c.aVertexId && c.bVertexId) {
          pushConstraint({ id: c.id, kind: 'symmetric', pointA: c.aVertexId, pointB: c.bVertexId, axisLineId: c.axisSegmentId }, c.id);
        } else if (c.segmentAId && c.segmentBId) {
          const ea = eMap.get(c.segmentAId);
          const eb = eMap.get(c.segmentBId);
          const axisEdge = eMap.get(c.axisSegmentId);
          if (!ea || !eb || !axisEdge) break;
          const ax0 = vMap.get(axisEdge.startVertexId);
          const ax1 = vMap.get(axisEdge.endVertexId);
          const a0 = vMap.get(ea.startVertexId), a1 = vMap.get(ea.endVertexId);
          const b0 = vMap.get(eb.startVertexId), b1 = vMap.get(eb.endVertexId);
          let pairDirect = true;
          if (ax0 && ax1 && a0 && a1 && b0 && b1) {
            const ra0 = reflectPointAcrossLine([a0.x, a0.y], [ax0.x, ax0.y], [ax1.x, ax1.y]);
            const ra1 = reflectPointAcrossLine([a1.x, a1.y], [ax0.x, ax0.y], [ax1.x, ax1.y]);
            const errDirect = dist2(ra0, [b0.x, b0.y]) + dist2(ra1, [b1.x, b1.y]);
            const errSwap = dist2(ra0, [b1.x, b1.y]) + dist2(ra1, [b0.x, b0.y]);
            pairDirect = errDirect <= errSwap;
          }
          const pA0 = ea.startVertexId, pB0 = pairDirect ? eb.startVertexId : eb.endVertexId;
          const pA1 = ea.endVertexId, pB1 = pairDirect ? eb.endVertexId : eb.startVertexId;
          if (pA0 !== pB0) {
            pushConstraint({ id: `${c.id}__0`, kind: 'symmetric', pointA: pA0, pointB: pB0, axisLineId: c.axisSegmentId }, c.id);
          }
          if (pA1 !== pB1) {
            pushConstraint({ id: `${c.id}__1`, kind: 'symmetric', pointA: pA1, pointB: pB1, axisLineId: c.axisSegmentId }, c.id);
          }
          const aArc = arcCenterByEdge.get(ea.id);
          const bArc = arcCenterByEdge.get(eb.id);
          if (aArc && bArc) {
            pushConstraint({ id: `${c.id}__c`, kind: 'symmetric', pointA: aArc.centerPointId, pointB: bArc.centerPointId, axisLineId: c.axisSegmentId }, c.id);
          }
        }
        break;
      }
    }
  }

  return {
    gcsSketch: {
      points,
      ...(lines.length > 0 ? { lines } : {}),
      ...(arcs.length > 0 ? { arcs } : {}),
      ...(splines.length > 0 ? { splines } : {}),
      constraints: gcsConstraints,
    },
    arcCenterByEdge,
    bezierControlIdsByEdge,
    gcsConstraintToUserId,
  };
}

function solveSketchGraphWithGcs(
  state: SketchGraphState,
  drag?: readonly GcsDragTarget2[],
  variables?: Readonly<Record<string, number>>,
): InternalGcsSolveOutcome {
  if (state.vertices.length === 0) {
    return {
      sketch: state,
      solved: true,
      dof: 0,
      maxResidual: 0,
      redundantConstraintIds: [],
      conflictingConstraintIds: [],
      minimalConflictingIds: [],
      singleRemovalFixes: [],
      status: 'fully-constrained',
    };
  }

  const hasDrivingConstraints = state.constraints.some(c => !(isDimensionConstraint(c) && c.driven));
  // If no driving constraints are present, every non-fixed vertex contributes 2 DOF (+1 per arc, +4 per bezier) and state is trivially solved.
  if (!hasDrivingConstraints) {
    let freeDof = 0;
    for (const v of state.vertices) if (!v.fixed) freeDof += 2;
    for (const e of state.edges) {
      if (e.kind === 'arc' && Math.abs(e.bulge ?? 0) > 1e-9) freeDof += 1;
      else if (e.kind === 'bezier') freeDof += 4;
    }
    const synced = syncDrivenDimensionValues(state);
    return {
      sketch: synced,
      solved: true,
      dof: freeDof,
      maxResidual: 0,
      redundantConstraintIds: [],
      conflictingConstraintIds: [],
      minimalConflictingIds: [],
      singleRemovalFixes: [],
      status: freeDof === 0 ? 'fully-constrained' : 'under-constrained',
    };
  }

  const { gcsSketch, arcCenterByEdge, bezierControlIdsByEdge, gcsConstraintToUserId } = buildGcsFromSketchGraph(state, variables);
  const gcs = solveGcs2D(gcsSketch, {
    tolerance: 1e-7,
    maxIterations: 80,
    ...(drag && drag.length > 0 ? { drag } : {}),
  });

  const mapIds = (ids: readonly string[]): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      const mapped = gcsConstraintToUserId.get(id) ?? id;
      if (!seen.has(mapped)) { seen.add(mapped); out.push(mapped); }
    }
    return out;
  };

  const conflictingConstraintIds = mapIds(gcs.conflictingConstraintIds);
  const redundantConstraintIds = mapIds(gcs.redundantConstraintIds);
  const hasConflict =
    gcs.status === 'over-constrained'
    || gcs.status === 'conflicting'
    || !gcs.converged
    || conflictingConstraintIds.length > 0
    || gcs.maxResidual > 1e-4;

  let minimalConflictingIds: string[] = [];
  let singleRemovalFixes: string[] = [];
  if (hasConflict) {
    try {
      const diag = diagnoseMinimalConflictGcs2D(gcsSketch, { tolerance: 1e-7, maxIterations: 80 });
      minimalConflictingIds = mapIds(diag.minimalConflictingIds);
      singleRemovalFixes = mapIds(diag.singleRemovalFixes);
    } catch {
      minimalConflictingIds = conflictingConstraintIds;
    }
  }

  // Compute accurate DOF directly from `solveGcs2D` (which includes implicit `__arc-endpoint` rows).
  const dof = Math.max(0, gcs.dof);

  if (hasConflict) {
    return {
      sketch: state,
      solved: false,
      dof,
      maxResidual: gcs.maxResidual,
      redundantConstraintIds,
      conflictingConstraintIds: conflictingConstraintIds.length > 0 ? conflictingConstraintIds : minimalConflictingIds,
      minimalConflictingIds,
      singleRemovalFixes,
      status: gcs.status,
    };
  }

  // Write solved vertex positions, arc bulges, and cubic Bézier handles back cleanly.
  const solvedPtById = new Map(gcs.points.map(p => [p.id, p]));
  const nextVertices: VectorNetworkVertex[] = state.vertices.map(v => {
    const sp = solvedPtById.get(v.id);
    if (!sp || !isFiniteNum(sp.x) || !isFiniteNum(sp.y)) return v;
    return { ...v, x: sp.x, y: sp.y };
  });
  const nextVMap = new Map(nextVertices.map(v => [v.id, v]));

  const nextEdges: VectorNetworkEdge[] = state.edges.map(e => {
    const arcMeta = arcCenterByEdge.get(e.id);
    if (arcMeta) {
      const va = nextVMap.get(e.startVertexId);
      const vb = nextVMap.get(e.endVertexId);
      const vc = solvedPtById.get(arcMeta.centerPointId);
      if (va && vb && vc) {
        const nextBulge = arcBulgeFromSolvedCenter([va.x, va.y], [vb.x, vb.y], [vc.x, vc.y], arcMeta.prevSign);
        if (Number.isFinite(nextBulge)) {
          return { ...e, bulge: nextBulge };
        }
      }
    }
    const bezIds = bezierControlIdsByEdge.get(e.id);
    if (bezIds) {
      const c1 = solvedPtById.get(bezIds[0]);
      const c2 = solvedPtById.get(bezIds[1]);
      if (c1 && c2) {
        return { ...e, cp1: [c1.x, c1.y], cp2: [c2.x, c2.y] };
      }
    }
    return e;
  });

  const solvedState = syncDrivenDimensionValues({ ...state, vertices: nextVertices, edges: nextEdges });
  return {
    sketch: solvedState,
    solved: true,
    dof,
    maxResidual: gcs.maxResidual,
    redundantConstraintIds,
    conflictingConstraintIds: [],
    minimalConflictingIds: [],
    singleRemovalFixes: [],
    status: gcs.status,
  };
}

// ---- Stage 3 & Stage 5 Analytic Geometry Diagnostics --------------------------------------------------

function edgeChordSamplePolyline(
  edge: VectorNetworkEdge,
  vMap: ReadonlyMap<string, VectorNetworkVertex>,
  steps = 12,
): P2[] {
  const va = vMap.get(edge.startVertexId);
  const vb = vMap.get(edge.endVertexId);
  if (!va || !vb) return [];
  const a: P2 = [va.x, va.y];
  const b: P2 = [vb.x, vb.y];
  if (edge.kind === 'line') return [a, b];
  if (edge.kind === 'arc') {
    const bulge = edge.bulge ?? 0;
    if (Math.abs(bulge) < 1e-9) return [a, b];
    const arc = arcOf(a, b, bulge);
    const pts: P2[] = [];
    for (let i = 0; i <= steps; i++) {
      const ang = arc.start + (arc.sweep * i) / steps;
      pts.push([arc.center[0] + arc.radius * Math.cos(ang), arc.center[1] + arc.radius * Math.sin(ang)]);
    }
    return pts;
  }
  const cp1: P2 = edge.cp1 ?? [a[0] + (b[0] - a[0]) / 3, a[1] + (b[1] - a[1]) / 3];
  const cp2: P2 = edge.cp2 ?? [a[0] + (2 * (b[0] - a[0])) / 3, a[1] + (2 * (b[1] - a[1])) / 3];
  const pts: P2[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const x = mt * mt * mt * a[0] + 3 * mt * mt * t * cp1[0] + 3 * mt * t * t * cp2[0] + t * t * t * b[0];
    const y = mt * mt * mt * a[1] + 3 * mt * mt * t * cp1[1] + 3 * mt * t * t * cp2[1] + t * t * t * b[1];
    pts.push([x, y]);
  }
  return pts;
}

function segment2DInteriorCrossing(a0: P2, a1: P2, b0: P2, b1: P2): P2 | null {
  const dax = a1[0] - a0[0], day = a1[1] - a0[1];
  const dbx = b1[0] - b0[0], dby = b1[1] - b0[1];
  const denom = dax * dby - day * dbx;
  if (Math.abs(denom) <= 1e-12) return null;
  const rx = b0[0] - a0[0], ry = b0[1] - a0[1];
  const t = (rx * dby - ry * dbx) / denom;
  const u = (rx * day - ry * dax) / denom;
  if (t > 1e-4 && t < 1 - 1e-4 && u > 1e-4 && u < 1 - 1e-4) {
    return [a0[0] + t * dax, a0[1] + t * day];
  }
  return null;
}

function detectStage3TopologyWarnings(
  state: SketchGraphState,
  microGapThresholdMm: number,
): SketchGraphWarning[] {
  const warnings: SketchGraphWarning[] = [];
  const vMap = new Map(state.vertices.map(v => [v.id, v]));
  const activeEdges = state.edges.filter(e => !e.construction);

  // 1. Open endpoints (degree-1 vertices on non-construction edges) & micro-gaps.
  const degree = new Map<string, number>();
  for (const e of activeEdges) {
    degree.set(e.startVertexId, (degree.get(e.startVertexId) ?? 0) + 1);
    degree.set(e.endVertexId, (degree.get(e.endVertexId) ?? 0) + 1);
  }
  const openVerts: VectorNetworkVertex[] = [];
  for (const [vid, deg] of degree) {
    if (deg === 1) {
      const v = vMap.get(vid);
      if (v) openVerts.push(v);
    }
  }
  const pairedMicroGap = new Set<string>();
  for (let i = 0; i < openVerts.length; i++) {
    const a = openVerts[i];
    if (pairedMicroGap.has(a.id)) continue;
    let bestJ = -1;
    let bestDist = Infinity;
    for (let j = i + 1; j < openVerts.length; j++) {
      const b = openVerts[j];
      if (pairedMicroGap.has(b.id)) continue;
      const d = dist2([a.x, a.y], [b.x, b.y]);
      if (d < bestDist) { bestDist = d; bestJ = j; }
    }
    if (bestJ >= 0 && bestDist <= microGapThresholdMm) {
      const b = openVerts[bestJ];
      pairedMicroGap.add(a.id);
      pairedMicroGap.add(b.id);
      warnings.push({
        stage: 3,
        code: 'MICRO_GAP',
        severity: 'warning',
        entityIds: [a.id, b.id],
        location: [0.5 * (a.x + b.x), 0.5 * (a.y + b.y)],
        measuredMm: +bestDist.toFixed(6),
        message: `Open endpoints ${a.id} and ${b.id} have a ${bestDist.toFixed(3)} mm micro-gap (<= ${microGapThresholdMm} mm).`,
      });
    } else {
      warnings.push({
        stage: 3,
        code: 'OPEN_ENDPOINT',
        severity: 'warning',
        entityIds: [a.id],
        location: [a.x, a.y],
        message: `Vertex ${a.id} is an open endpoint (degree 1) on a non-construction chain.`,
      });
    }
  }

  // 2. Self-intersections / interior crossing between non-construction segments.
  const polys = activeEdges.map(e => ({ edge: e, pts: edgeChordSamplePolyline(e, vMap, 12) }));
  for (let i = 0; i < polys.length; i++) {
    const pa = polys[i];
    for (let j = i + 1; j < polys.length; j++) {
      const pb = polys[j];
      let hit: P2 | null = null;
      outer: for (let ia = 0; ia + 1 < pa.pts.length; ia++) {
        for (let ib = 0; ib + 1 < pb.pts.length; ib++) {
          const p = segment2DInteriorCrossing(pa.pts[ia], pa.pts[ia + 1], pb.pts[ib], pb.pts[ib + 1]);
          if (p) { hit = p; break outer; }
        }
      }
      if (hit) {
        warnings.push({
          stage: 3,
          code: 'SELF_INTERSECTION',
          severity: 'warning',
          entityIds: [pa.edge.id, pb.edge.id],
          location: hit,
          message: `Segments ${pa.edge.id} and ${pb.edge.id} cross at (${hit[0].toFixed(3)}, ${hit[1].toFixed(3)}) mm.`,
        });
      }
    }
  }

  return warnings;
}

function detectStage5IntentWarnings(
  state: SketchGraphState,
  regions: readonly SketchGraphRegionSummary[],
  redundantConstraintIds: readonly string[],
  solveStatus: string,
): SketchGraphWarning[] {
  const warnings: SketchGraphWarning[] = [];
  const vMap = new Map(state.vertices.map(v => [v.id, v]));

  // 1. Zero-length / near-degenerate segments.
  for (const e of state.edges) {
    const va = vMap.get(e.startVertexId);
    const vb = vMap.get(e.endVertexId);
    if (!va || !vb) continue;
    const chord = dist2([va.x, va.y], [vb.x, vb.y]);
    if (chord < ZERO_LEN_EPS) {
      warnings.push({
        stage: 5,
        code: 'ZERO_LENGTH_SEGMENT',
        severity: 'warning',
        entityIds: [e.id],
        location: [va.x, va.y],
        measuredMm: +chord.toFixed(6),
        message: `Segment ${e.id} has near-zero length (${chord.toFixed(6)} mm).`,
      });
    }
  }

  // 2. Duplicate overlapping segments (same undirected endpoints + kind + bulge/handles).
  for (let i = 0; i < state.edges.length; i++) {
    const a = state.edges[i];
    for (let j = i + 1; j < state.edges.length; j++) {
      const b = state.edges[j];
      if (a.kind !== b.kind) continue;
      const sameDir = a.startVertexId === b.startVertexId && a.endVertexId === b.endVertexId;
      const revDir = a.startVertexId === b.endVertexId && a.endVertexId === b.startVertexId;
      if (!sameDir && !revDir) continue;
      if (a.kind === 'arc') {
        const ba = a.bulge ?? 0;
        const bb = revDir ? -(b.bulge ?? 0) : (b.bulge ?? 0);
        if (Math.abs(ba - bb) > 1e-4) continue;
      } else if (a.kind === 'bezier') {
        const ac1 = a.cp1, ac2 = a.cp2;
        const bc1 = revDir ? b.cp2 : b.cp1;
        const bc2 = revDir ? b.cp1 : b.cp2;
        if (!ac1 || !ac2 || !bc1 || !bc2) continue;
        if (dist2(ac1, bc1) > 1e-3 || dist2(ac2, bc2) > 1e-3) continue;
      }
      warnings.push({
        stage: 5,
        code: 'DUPLICATE_SEGMENT',
        severity: 'warning',
        entityIds: [a.id, b.id],
        message: `Segments ${a.id} and ${b.id} overlap identically between ${a.startVertexId} and ${a.endVertexId}.`,
      });
    }
  }

  // 3. Redundant / overconstrained constraints.
  if (redundantConstraintIds.length > 0) {
    warnings.push({
      stage: 5,
      code: 'REDUNDANT_CONSTRAINT',
      severity: 'info',
      entityIds: redundantConstraintIds,
      message: `${redundantConstraintIds.length} redundant constraint(s) detected: ${redundantConstraintIds.join(', ')}.`,
    });
  }
  if (solveStatus === 'over-constrained') {
    warnings.push({
      stage: 5,
      code: 'OVERCONSTRAINED',
      severity: 'error',
      entityIds: [],
      message: 'Sketch graph is over-constrained.',
    });
  }

  // 4. Sliver regions / missing closed regions.
  for (const r of regions) {
    if (r.area < MIN_BOOLEAN_SLIVER_AREA_MM2) {
      warnings.push({
        stage: 5,
        code: 'SLIVER_REGION',
        severity: 'warning',
        entityIds: [r.id],
        location: r.centroid,
        measuredMm: +r.area.toFixed(6),
        message: `Region ${r.id} has sliver area ${r.area.toFixed(6)} mm² (< ${MIN_BOOLEAN_SLIVER_AREA_MM2} mm²).`,
      });
    }
  }
  const hasNonConstruction = state.edges.some(e => !e.construction);
  if (hasNonConstruction && regions.length === 0) {
    warnings.push({
      stage: 5,
      code: 'NO_CLOSED_REGION',
      severity: 'warning',
      entityIds: state.edges.filter(e => !e.construction).map(e => e.id),
      message: 'Sketch contains non-construction segments but encloses zero closed regions.',
    });
  }

  return warnings;
}

// ---- Stage 4: Strict B-Rep Extrude Validation ---------------------------------------------------------

function docLoopToProfileSegments(loop: readonly DocLoopSegment[]): ProfileSegmentInput[] {
  const out: ProfileSegmentInput[] = [];
  for (const seg of loop) {
    const start: P2 = [Number(seg.start[0]), Number(seg.start[1])];
    if (seg.kind === 'line') {
      out.push({ kind: 'line', start });
    } else if (seg.kind === 'arc') {
      out.push({
        kind: 'arc',
        start,
        center: [Number(seg.center[0]), Number(seg.center[1])],
        direction: seg.direction,
      });
    } else if (seg.kind === 'nurbs') {
      out.push({
        kind: 'nurbs',
        start,
        degree: seg.degree,
        knots: seg.knots,
        controlPoints: seg.controlPoints.map(pt => [Number(pt[0]), Number(pt[1])] as P2),
        ...(seg.weights ? { weights: seg.weights } : {}),
      });
    }
  }
  return out;
}

function runStage4ExtrudeValidation(
  state: SketchGraphState,
  depthMm: number,
  tolerance?: number,
): SketchGraphExtrudeValidation {
  if (!isFiniteNum(depthMm) || depthMm <= 0) {
    return {
      attempted: true,
      depthMm,
      valid: false,
      bodyCount: 0,
      totalVolumeMm3: 0,
      issues: [`Invalid extrude validation depth: ${depthMm} mm (must be > 0).`],
    };
  }
  const plan = buildRegionFeaturePlan(asVectorNetwork(state), tolerance);
  if (plan.entries.length === 0) {
    return {
      attempted: true,
      depthMm,
      valid: false,
      bodyCount: 0,
      totalVolumeMm3: 0,
      issues: ['No active closed regions available to extrude.'],
    };
  }
  const issues: string[] = [];
  let bodyCount = 0;
  let totalVolumeMm3 = 0;
  for (let i = 0; i < plan.entries.length; i++) {
    const entry = plan.entries[i];
    const node = entry.node;
    if (node.profile !== 'loop' || !node.segments || node.segments.length === 0) {
      issues.push(`Region ${entry.regionId}: failed to build loop profile.`);
      continue;
    }
    try {
      const outer = docLoopToProfileSegments(node.segments);
      const holes = node.holes?.map(h => docLoopToProfileSegments(h));
      const prismatic = prismaticFromProfile({
        outer,
        ...(holes && holes.length > 0 ? { holes } : {}),
        from: 0,
        height: depthMm,
        tag: `sg_ext_${i}`,
      });
      const brep = brepFromPrismatic(prismatic, { id: `sg_ext_${i}` });
      const chk = checkBrep(brep, { strict: true });
      if (!chk.valid) {
        issues.push(`Region ${entry.regionId}: strict B-Rep check failed (${chk.issues[0] ?? 'invalid'}).`);
        continue;
      }
      const vol = brepMassProperties(brep, 1).volume;
      if (!(Number.isFinite(vol) && vol > 1e-9)) {
        issues.push(`Region ${entry.regionId}: extruded B-Rep produced non-positive volume (${vol}).`);
        continue;
      }
      bodyCount++;
      totalVolumeMm3 += vol;
    } catch (err) {
      issues.push(`Region ${entry.regionId}: extrude failed (${err instanceof Error ? err.message : String(err)}).`);
    }
  }
  return {
    attempted: true,
    depthMm,
    valid: issues.length === 0 && bodyCount > 0,
    bodyCount,
    totalVolumeMm3,
    issues,
  };
}

// ---- Single-Op Executor (Stage 1 Preconditions) -------------------------------------------------------

interface SingleOpApplyOutcome {
  readonly ok: boolean;
  readonly state: SketchGraphState;
  readonly entityIds: readonly string[];
  readonly createdIds?: readonly string[];
  readonly dragTarget?: GcsDragTarget2;
  readonly addedConstraint?: SketchGraphConstraint;
  readonly migratedDimensions?: readonly SketchGraphMigratedDimension[];
  readonly code?: SketchGraphOpErrorCode;
  readonly message: string;
}

function isInvalidDimensionValue(kind: SketchGraphDimensionConstraint['kind'], value: number): boolean {
  return (
    !isFiniteNum(value)
    || (kind === 'angle' && Math.abs(value) >= 360)
    || (kind === 'arc_angle' && (value <= 0 || value >= 360))
    || ((kind === 'dx' || kind === 'dy' || kind === 'point_line_distance') && value < 0)
    || ((kind === 'distance' || kind === 'length' || kind === 'radius' || kind === 'diameter') && value <= 0)
  );
}

function validateConstraintPreconditions(
  state: SketchGraphState,
  c: SketchGraphConstraint,
  variables?: Readonly<Record<string, number>>,
): { readonly ok: true } | { readonly ok: false; readonly code: SketchGraphOpErrorCode; readonly entityIds: readonly string[]; readonly message: string } {
  const vMap = new Map(state.vertices.map(v => [v.id, v]));
  const eMap = new Map(state.edges.map(e => [e.id, e]));
  const requireVertex = (id: string | undefined): string | null => (id && vMap.has(id) ? null : (id ?? 'missing'));
  const requireEdge = (id: string | undefined): string | null => (id && eMap.has(id) ? null : (id ?? 'missing'));
  const mergedVars = state.variables || variables ? { ...(state.variables ?? {}), ...(variables ?? {}) } : undefined;

  // Validate optional dimension expression before checking numeric bounds.
  let effectiveDimVal: number | undefined;
  const isDrivenDim = isDimensionConstraint(c) && Boolean(c.driven);
  if (isDimensionConstraint(c)) {
    if (!isDrivenDim && c.expression !== undefined && c.expression.trim().length > 0) {
      const exprRes = evaluateSketchDimensionExpression(c.expression, mergedVars);
      if (!exprRes.ok) {
        return { ok: false, code: 'INVALID_EXPRESSION', entityIds: [c.id], message: `Invalid dimension expression '${c.expression}': ${exprRes.error}` };
      }
      effectiveDimVal = exprRes.value;
    } else {
      effectiveDimVal = c.value;
    }
  }

  switch (c.kind) {
    case 'fixed': {
      if (c.segmentId) {
        const e = eMap.get(c.segmentId);
        if (!e) {
          return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [c.segmentId], message: `Unknown segment '${c.segmentId}' for fixed center constraint.` };
        }
        if (e.kind !== 'arc' || Math.abs(e.bulge ?? 0) <= GEOM_EPS) {
          return { ok: false, code: 'INVALID_PARAMETER', entityIds: [c.segmentId], message: `Fixed center constraint requires an arc segment ('${c.segmentId}').` };
        }
        if ((c.x !== undefined && !isFiniteNum(c.x)) || (c.y !== undefined && !isFiniteNum(c.y))) {
          return { ok: false, code: 'INVALID_COORDINATE', entityIds: [c.segmentId], message: 'Fixed constraint coordinates must be finite.' };
        }
        return { ok: true };
      }
      if (!c.vertexId) {
        return { ok: false, code: 'INVALID_PARAMETER', entityIds: [], message: 'Fixed constraint requires vertexId or arc segmentId.' };
      }
      const m = requireVertex(c.vertexId);
      if (m) return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [m], message: `Unknown vertex '${m}' for fixed constraint.` };
      if ((c.x !== undefined && !isFiniteNum(c.x)) || (c.y !== undefined && !isFiniteNum(c.y))) {
        return { ok: false, code: 'INVALID_COORDINATE', entityIds: [c.vertexId], message: 'Fixed constraint coordinates must be finite.' };
      }
      return { ok: true };
    }
    case 'coincident': {
      for (const vid of [c.aVertexId, c.bVertexId]) {
        const m = requireVertex(vid);
        if (m) return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [m], message: `Unknown vertex '${m}' for coincident constraint.` };
      }
      if (c.aVertexId === c.bVertexId) {
        return { ok: false, code: 'INVALID_PARAMETER', entityIds: [c.aVertexId], message: 'Coincident constraint requires two distinct vertices.' };
      }
      return { ok: true };
    }
    case 'horizontal':
    case 'vertical': {
      if (c.segmentId) {
        const m = requireEdge(c.segmentId);
        if (m) return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [m], message: `Unknown segment '${m}' for ${c.kind} constraint.` };
        const edge = eMap.get(c.segmentId)!;
        if (edge.kind !== 'line') {
          return { ok: false, code: 'UNSUPPORTED_CONSTRAINT_TARGET', entityIds: [c.segmentId], message: `${c.kind} constraint requires a line segment (got ${edge.kind}).` };
        }
        return { ok: true };
      }
      if (c.aVertexId && c.bVertexId) {
        for (const vid of [c.aVertexId, c.bVertexId]) {
          const m = requireVertex(vid);
          if (m) return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [m], message: `Unknown vertex '${m}' for ${c.kind} constraint.` };
        }
        if (c.aVertexId === c.bVertexId) {
          return { ok: false, code: 'INVALID_PARAMETER', entityIds: [c.aVertexId], message: `${c.kind} constraint requires two distinct vertices.` };
        }
        return { ok: true };
      }
      return { ok: false, code: 'INVALID_PARAMETER', entityIds: [c.id], message: `${c.kind} constraint requires either segmentId or (aVertexId, bVertexId).` };
    }
    case 'distance':
    case 'dx':
    case 'dy': {
      for (const vid of [c.aVertexId, c.bVertexId]) {
        const m = requireVertex(vid);
        if (m) return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [m], message: `Unknown vertex '${m}' for ${c.kind} constraint.` };
      }
      if (c.aVertexId === c.bVertexId) {
        return { ok: false, code: 'INVALID_PARAMETER', entityIds: [c.aVertexId], message: `${c.kind} constraint requires two distinct vertices.` };
      }
      if (!isDrivenDim && (!isFiniteNum(effectiveDimVal) || (c.kind === 'distance' ? effectiveDimVal <= 0 : effectiveDimVal < 0))) {
        return { ok: false, code: 'INVALID_PARAMETER', entityIds: [c.id], message: `${c.kind} value must be ${c.kind === 'distance' ? '> 0' : '>= 0'} (got ${effectiveDimVal}).` };
      }
      return { ok: true };
    }
    case 'point_line_distance': {
      const mv = requireVertex(c.vertexId);
      if (mv) return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [mv], message: `Unknown vertex '${mv}' for point_line_distance constraint.` };
      const me = requireEdge(c.segmentId);
      if (me) return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [me], message: `Unknown segment '${me}' for point_line_distance constraint.` };
      if (eMap.get(c.segmentId)!.kind !== 'line') {
        return { ok: false, code: 'UNSUPPORTED_CONSTRAINT_TARGET', entityIds: [c.segmentId], message: 'point_line_distance constraint requires a line segment.' };
      }
      if (!isDrivenDim && (!isFiniteNum(effectiveDimVal) || effectiveDimVal < 0)) {
        return { ok: false, code: 'INVALID_PARAMETER', entityIds: [c.id], message: `point_line_distance value must be >= 0 (got ${effectiveDimVal}).` };
      }
      return { ok: true };
    }
    case 'length': {
      const m = requireEdge(c.segmentId);
      if (m) return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [m], message: `Unknown segment '${m}' for length constraint.` };
      if (eMap.get(c.segmentId)!.kind !== 'line') {
        return { ok: false, code: 'UNSUPPORTED_CONSTRAINT_TARGET', entityIds: [c.segmentId], message: 'Length constraint requires a line segment.' };
      }
      if (!isDrivenDim && (!isFiniteNum(effectiveDimVal) || effectiveDimVal <= 0)) {
        return { ok: false, code: 'INVALID_PARAMETER', entityIds: [c.id], message: `Length value must be > 0 (got ${effectiveDimVal}).` };
      }
      return { ok: true };
    }
    case 'radius':
    case 'diameter':
    case 'arc_angle': {
      const m = requireEdge(c.segmentId);
      if (m) return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [m], message: `Unknown segment '${m}' for ${c.kind} constraint.` };
      const e = eMap.get(c.segmentId)!;
      if (e.kind !== 'arc' || Math.abs(e.bulge ?? 0) <= 1e-9) {
        return { ok: false, code: 'UNSUPPORTED_CONSTRAINT_TARGET', entityIds: [c.segmentId], message: `${c.kind} constraint requires a curved arc segment.` };
      }
      if (!isDrivenDim && (!isFiniteNum(effectiveDimVal) || effectiveDimVal <= 0 || (c.kind === 'arc_angle' && effectiveDimVal >= 360))) {
        return { ok: false, code: 'INVALID_PARAMETER', entityIds: [c.id], message: `Invalid ${c.kind} value (got ${effectiveDimVal}).` };
      }
      return { ok: true };
    }
    case 'equal_radius':
    case 'concentric': {
      for (const sid of [c.segmentAId, c.segmentBId]) {
        const m = requireEdge(sid);
        if (m) return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [m], message: `Unknown segment '${m}' for ${c.kind} constraint.` };
        const e = eMap.get(sid)!;
        if (e.kind !== 'arc' || Math.abs(e.bulge ?? 0) <= 1e-9) {
          return { ok: false, code: 'UNSUPPORTED_CONSTRAINT_TARGET', entityIds: [sid], message: `${c.kind} constraint requires curved arc segments.` };
        }
      }
      if (c.segmentAId === c.segmentBId) {
        return { ok: false, code: 'INVALID_PARAMETER', entityIds: [c.segmentAId], message: `${c.kind} constraint requires two distinct arc segments.` };
      }
      return { ok: true };
    }
    case 'equal_length':
    case 'collinear':
    case 'parallel':
    case 'perpendicular':
    case 'angle': {
      for (const sid of [c.segmentAId, c.segmentBId]) {
        const m = requireEdge(sid);
        if (m) return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [m], message: `Unknown segment '${m}' for ${c.kind} constraint.` };
        if (eMap.get(sid)!.kind !== 'line') {
          return { ok: false, code: 'UNSUPPORTED_CONSTRAINT_TARGET', entityIds: [sid], message: `${c.kind} constraint requires line segments.` };
        }
      }
      if (c.segmentAId === c.segmentBId) {
        return { ok: false, code: 'INVALID_PARAMETER', entityIds: [c.segmentAId], message: `${c.kind} constraint requires two distinct segments.` };
      }
      if (c.kind === 'angle' && !isDrivenDim && (!isFiniteNum(effectiveDimVal) || Math.abs(effectiveDimVal) >= 360)) {
        return { ok: false, code: 'INVALID_PARAMETER', entityIds: [c.id], message: `Angle value must be finite in (-360, 360) deg (got ${effectiveDimVal}).` };
      }
      return { ok: true };
    }
    case 'tangent':
    case 'curvature': {
      for (const sid of [c.segmentAId, c.segmentBId]) {
        const m = requireEdge(sid);
        if (m) return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [m], message: `Unknown segment '${m}' for ${c.kind} constraint.` };
      }
      if (c.segmentAId === c.segmentBId) {
        return { ok: false, code: 'INVALID_PARAMETER', entityIds: [c.segmentAId], message: `${c.kind} constraint requires two distinct segments.` };
      }
      const ea = eMap.get(c.segmentAId)!;
      const eb = eMap.get(c.segmentBId)!;
      if (ea.kind === 'line' && eb.kind === 'line') {
        return { ok: false, code: 'UNSUPPORTED_CONSTRAINT_TARGET', entityIds: [ea.id, eb.id], message: `${c.kind} constraint requires at least one arc or bezier segment.` };
      }
      return { ok: true };
    }
    case 'midpoint':
    case 'point_on_line': {
      const mv = requireVertex(c.vertexId);
      if (mv) return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [mv], message: `Unknown vertex '${mv}' for ${c.kind} constraint.` };
      const me = requireEdge(c.segmentId);
      if (me) return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [me], message: `Unknown segment '${me}' for ${c.kind} constraint.` };
      if (eMap.get(c.segmentId)!.kind !== 'line') {
        return { ok: false, code: 'UNSUPPORTED_CONSTRAINT_TARGET', entityIds: [c.segmentId], message: `${c.kind} constraint requires a line segment.` };
      }
      return { ok: true };
    }
    case 'symmetric': {
      const me = requireEdge(c.axisSegmentId);
      if (me) return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [me], message: `Unknown axis segment '${me}' for symmetric constraint.` };
      if (eMap.get(c.axisSegmentId)!.kind !== 'line') {
        return { ok: false, code: 'UNSUPPORTED_CONSTRAINT_TARGET', entityIds: [c.axisSegmentId], message: 'Symmetric axis must be a line segment.' };
      }
      if (c.aVertexId && c.bVertexId) {
        for (const vid of [c.aVertexId, c.bVertexId]) {
          const mv = requireVertex(vid);
          if (mv) return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [mv], message: `Unknown vertex '${mv}' for symmetric constraint.` };
        }
        return { ok: true };
      }
      if (c.segmentAId && c.segmentBId) {
        for (const sid of [c.segmentAId, c.segmentBId]) {
          const ms = requireEdge(sid);
          if (ms) return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [ms], message: `Unknown segment '${ms}' for symmetric constraint.` };
        }
        return { ok: true };
      }
      return { ok: false, code: 'INVALID_PARAMETER', entityIds: [c.id], message: 'Symmetric constraint requires either (aVertexId, bVertexId) or (segmentAId, segmentBId).' };
    }
  }
}

function applySingleOpStage1(
  state: SketchGraphState,
  op: SketchGraphOp,
  regionToleranceMm?: number,
  variables?: Readonly<Record<string, number>>,
): SingleOpApplyOutcome {
  const vIds = new Set(state.vertices.map(v => v.id));
  const eIds = new Set(state.edges.map(e => e.id));
  const cIds = new Set(state.constraints.map(c => c.id));
  const vMap = new Map(state.vertices.map(v => [v.id, v]));
  const eMap = new Map(state.edges.map(e => [e.id, e]));

  switch (op.type) {
    case 'add_point': {
      if (!isFiniteNum(op.x) || !isFiniteNum(op.y)) {
        return { ok: false, state, entityIds: op.id ? [op.id] : [], code: 'INVALID_COORDINATE', message: `add_point requires finite (x, y) coordinates.` };
      }
      if (op.id !== undefined && vIds.has(op.id)) {
        return { ok: false, state, entityIds: [op.id], code: 'DUPLICATE_ID', message: `Vertex ID '${op.id}' already exists.` };
      }
      if (op.cornerRadius !== undefined && (!isFiniteNum(op.cornerRadius) || op.cornerRadius < 0)) {
        return { ok: false, state, entityIds: op.id ? [op.id] : [], code: 'INVALID_PARAMETER', message: `cornerRadius must be >= 0.` };
      }
      const id = op.id ?? nextUniqueId('v', vIds);
      const added = addNetworkVertex(asVectorNetwork(state), [op.x, op.y], {
        id,
        ...(op.fixed ? { fixed: true } : {}),
        ...(op.cornerRadius !== undefined ? { cornerRadius: op.cornerRadius } : {}),
      });
      return {
        ok: true,
        state: { ...state, vertices: added.network.vertices },
        entityIds: [added.vertexId],
        createdIds: [added.vertexId],
        message: `Added point ${added.vertexId} at (${op.x}, ${op.y}).`,
      };
    }

    case 'move_point': {
      if (!isFiniteNum(op.x) || !isFiniteNum(op.y)) {
        return { ok: false, state, entityIds: [op.id], code: 'INVALID_COORDINATE', message: `move_point requires finite (x, y) coordinates.` };
      }
      const existing = vMap.get(op.id);
      if (!existing) {
        return { ok: false, state, entityIds: [op.id], code: 'ENTITY_NOT_FOUND', message: `Unknown vertex '${op.id}'.` };
      }
      const hasFixedConstraint = state.constraints.some(c => c.kind === 'fixed' && c.vertexId === op.id);
      if ((existing.fixed || hasFixedConstraint) && !op.force) {
        return {
          ok: false,
          state,
          entityIds: [op.id],
          code: 'FIXED_VERTEX',
          message: `Vertex '${op.id}' is fixed and cannot be moved without force: true or removing its fixed constraint.`,
        };
      }
      const dx = op.x - existing.x;
      const dy = op.y - existing.y;
      const nextVertices = state.vertices.map(v => (v.id === op.id ? { ...v, x: op.x, y: op.y } : v));
      // Translate incident cubic Bézier handles alongside their endpoint to preserve local tangent intent.
      const nextEdges = state.edges.map(e => {
        if (e.kind !== 'bezier') return e;
        if (e.startVertexId === op.id && e.cp1) {
          return { ...e, cp1: [e.cp1[0] + dx, e.cp1[1] + dy] as P2 };
        }
        if (e.endVertexId === op.id && e.cp2) {
          return { ...e, cp2: [e.cp2[0] + dx, e.cp2[1] + dy] as P2 };
        }
        return e;
      });
      const nextConstraints = op.force
        ? state.constraints.map(c => (c.kind === 'fixed' && c.vertexId === op.id ? { ...c, x: op.x, y: op.y } : c))
        : state.constraints;
      return {
        ok: true,
        state: { ...state, vertices: nextVertices, edges: nextEdges, constraints: nextConstraints },
        entityIds: [op.id],
        dragTarget: { pointId: op.id, x: op.x, y: op.y, weight: 0.25 },
        message: `Moved point ${op.id} to (${op.x}, ${op.y}).`,
      };
    }

    case 'add_segment': {
      if (op.id !== undefined && eIds.has(op.id)) {
        return { ok: false, state, entityIds: [op.id], code: 'DUPLICATE_ID', message: `Segment ID '${op.id}' already exists.` };
      }
      if (!vMap.has(op.startVertexId)) {
        return { ok: false, state, entityIds: [op.startVertexId], code: 'ENTITY_NOT_FOUND', message: `Unknown start vertex '${op.startVertexId}'.` };
      }
      if (!vMap.has(op.endVertexId)) {
        return { ok: false, state, entityIds: [op.endVertexId], code: 'ENTITY_NOT_FOUND', message: `Unknown end vertex '${op.endVertexId}'.` };
      }
      if (op.startVertexId === op.endVertexId) {
        return { ok: false, state, entityIds: [op.startVertexId], code: 'ZERO_LENGTH_SEGMENT', message: `Segment cannot connect vertex '${op.startVertexId}' to itself.` };
      }
      const va = vMap.get(op.startVertexId)!;
      const vb = vMap.get(op.endVertexId)!;
      if (dist2([va.x, va.y], [vb.x, vb.y]) <= GEOM_EPS) {
        return {
          ok: false,
          state,
          entityIds: [op.startVertexId, op.endVertexId],
          code: 'ZERO_LENGTH_SEGMENT',
          message: `Start vertex '${op.startVertexId}' and end vertex '${op.endVertexId}' are coincident.`,
        };
      }
      const kind: VectorNetworkEdgeKind = op.kind ?? (op.bulge !== undefined ? 'arc' : (op.cp1 || op.cp2 ? 'bezier' : 'line'));
      if (kind === 'arc') {
        if (!isFiniteNum(op.bulge) || Math.abs(op.bulge) <= 1e-9 || Math.abs(op.bulge) > 1e4) {
          return { ok: false, state, entityIds: op.id ? [op.id] : [op.startVertexId, op.endVertexId], code: 'INVALID_PARAMETER', message: `Arc segment requires a finite non-zero bulge (got ${op.bulge}).` };
        }
      }
      if (kind === 'bezier') {
        if ((op.cp1 !== undefined && !isFiniteP2(op.cp1)) || (op.cp2 !== undefined && !isFiniteP2(op.cp2))) {
          return { ok: false, state, entityIds: op.id ? [op.id] : [op.startVertexId, op.endVertexId], code: 'INVALID_COORDINATE', message: 'Bezier control points cp1/cp2 must be finite [x, y] pairs.' };
        }
      }
      const id = op.id ?? nextUniqueId('e', eIds);
      const added = addNetworkEdge(asVectorNetwork(state), op.startVertexId, op.endVertexId, {
        id,
        kind,
        ...(kind === 'arc' ? { bulge: op.bulge } : {}),
        ...(kind === 'bezier' && op.cp1 ? { cp1: op.cp1 } : {}),
        ...(kind === 'bezier' && op.cp2 ? { cp2: op.cp2 } : {}),
        ...(op.construction ? { construction: true } : {}),
        ...(op.revolveAxis ? { revolveAxis: true } : {}),
      });
      return {
        ok: true,
        state: { ...state, edges: added.network.edges },
        entityIds: [added.edgeId, op.startVertexId, op.endVertexId],
        createdIds: [added.edgeId],
        message: `Added ${kind} segment ${added.edgeId} (${op.startVertexId} -> ${op.endVertexId}).`,
      };
    }

    case 'split_segment': {
      const existing = eMap.get(op.segmentId);
      if (!existing) {
        return { ok: false, state, entityIds: [op.segmentId], code: 'ENTITY_NOT_FOUND', message: `Unknown segment '${op.segmentId}'.` };
      }
      if (typeof op.at === 'number') {
        if (!isFiniteNum(op.at) || op.at <= 1e-4 || op.at >= 1 - 1e-4) {
          return { ok: false, state, entityIds: [op.segmentId], code: 'INVALID_PARAMETER', message: `split_segment parameter 'at' must lie strictly inside (0, 1) (got ${op.at}).` };
        }
      } else if (!isFiniteP2(op.at)) {
        return { ok: false, state, entityIds: [op.segmentId], code: 'INVALID_COORDINATE', message: `split_segment point 'at' must be a finite [x, y] pair.` };
      }
      if (op.junctionVertexId !== undefined && vIds.has(op.junctionVertexId)) {
        return { ok: false, state, entityIds: [op.junctionVertexId], code: 'DUPLICATE_ID', message: `Junction vertex ID '${op.junctionVertexId}' already exists.` };
      }
      const junctionId = op.junctionVertexId ?? nextUniqueId('v', vIds);
      const splitRes = splitNetworkEdge(asVectorNetwork(state), op.segmentId, op.at, { junctionVertexId: junctionId });
      const firstId = op.firstSegmentId ?? splitRes.firstEdgeId;
      const secondId = op.secondSegmentId ?? splitRes.secondEdgeId;
      if ((firstId !== splitRes.firstEdgeId && eIds.has(firstId)) || (secondId !== splitRes.secondEdgeId && eIds.has(secondId)) || firstId === secondId) {
        return { ok: false, state, entityIds: [firstId, secondId], code: 'DUPLICATE_ID', message: `Split segment IDs '${firstId}', '${secondId}' conflict with existing edges.` };
      }
      const renamedEdges = splitRes.network.edges.map(e => {
        if (e.id === splitRes.firstEdgeId) return { ...e, id: firstId, ...(existing.revolveAxis ? { revolveAxis: true } : {}) };
        if (e.id === splitRes.secondEdgeId) return { ...e, id: secondId, ...(existing.revolveAxis ? { revolveAxis: true } : {}) };
        return e;
      });
      // #3555: Never silently drop attached length / radius / diameter / H / V constraints on split!
      // Migrate `length` onto endpoint-to-endpoint `distance(startVertexId, endVertexId)`,
      // preserve `horizontal`/`vertical` across both child segments, and migrate arc `radius`/`diameter`.
      const nextConstraints: SketchGraphConstraint[] = [];
      const migratedDimensions: SketchGraphMigratedDimension[] = [];
      const usedCIds = new Set(cIds);
      for (const c of state.constraints) {
        if (!constraintReferencesSegment(c, op.segmentId)) {
          nextConstraints.push(c);
          continue;
        }
        if (c.kind === 'length' && c.segmentId === op.segmentId) {
          const migrated: SketchGraphConstraint = {
            id: c.id,
            kind: 'distance',
            aVertexId: existing.startVertexId,
            bVertexId: existing.endVertexId,
            value: c.value,
            ...(c.driven ? { driven: true } : {}),
            ...(c.expression ? { expression: c.expression } : {}),
          };
          nextConstraints.push(migrated);
          migratedDimensions.push({
            constraintId: c.id,
            fromSegmentId: op.segmentId,
            fromKind: 'length',
            toKind: 'distance',
            targetEntityIds: [existing.startVertexId, existing.endVertexId],
            value: c.value,
            driven: Boolean(c.driven),
            message: `Migrated length dimension '${c.id}' from split segment '${op.segmentId}' to endpoint distance (${existing.startVertexId}, ${existing.endVertexId}) = ${c.value}.`,
          });
          continue;
        }
        if ((c.kind === 'horizontal' || c.kind === 'vertical') && c.segmentId === op.segmentId) {
          nextConstraints.push({ ...c, segmentId: firstId });
          const part2Id = nextUniqueId(`${c.id}_s`, usedCIds);
          usedCIds.add(part2Id);
          nextConstraints.push({ ...c, id: part2Id, segmentId: secondId });
          continue;
        }
        if ((c.kind === 'radius' || c.kind === 'diameter') && c.segmentId === op.segmentId) {
          nextConstraints.push({ ...c, segmentId: firstId });
          if (!c.driven) {
            const eqId = nextUniqueId(`${c.id}_eqr`, usedCIds);
            usedCIds.add(eqId);
            nextConstraints.push({ id: eqId, kind: 'equal_radius', segmentAId: firstId, segmentBId: secondId });
          }
          migratedDimensions.push({
            constraintId: c.id,
            fromSegmentId: op.segmentId,
            fromKind: c.kind,
            toKind: c.kind,
            targetEntityIds: c.driven ? [firstId] : [firstId, secondId],
            value: c.value,
            driven: Boolean(c.driven),
            message: c.driven
              ? `Migrated driven ${c.kind} dimension '${c.id}' from split arc '${op.segmentId}' onto '${firstId}' without injecting driving constraints.`
              : `Migrated ${c.kind} dimension '${c.id}' from split arc '${op.segmentId}' onto '${firstId}' + equal_radius('${firstId}', '${secondId}').`,
          });
          continue;
        }
        // Remaining segment-specific constraints (e.g. midpoint on split edge) drop cleanly & appear in diff.removedConstraints.
      }
      return {
        ok: true,
        state: {
          ...state,
          vertices: splitRes.network.vertices,
          edges: renamedEdges,
          constraints: nextConstraints,
        },
        entityIds: [op.segmentId, junctionId, firstId, secondId],
        createdIds: [junctionId, firstId, secondId],
        ...(migratedDimensions.length > 0 ? { migratedDimensions } : {}),
        message: `Split segment ${op.segmentId} analytically at t=${splitRes.splitParameter.toFixed(4)} into ${firstId} + ${secondId} via ${junctionId}.`,
      };
    }

    case 'delete_segment': {
      if (!eMap.has(op.segmentId)) {
        return { ok: false, state, entityIds: [op.segmentId], code: 'ENTITY_NOT_FOUND', message: `Unknown segment '${op.segmentId}'.` };
      }
      const del = deleteNetworkEdge(asVectorNetwork(state), op.segmentId, { pruneOrphans: op.pruneOrphanVertices ?? false });
      const survivingVerts = new Set(del.network.vertices.map(v => v.id));
      const nextConstraints = state.constraints.filter(c => {
        if (constraintReferencesSegment(c, op.segmentId)) return false;
        for (const vid of del.removedVertexIds) {
          if (!survivingVerts.has(vid) && constraintReferencesVertex(c, vid)) return false;
        }
        return true;
      });
      return {
        ok: true,
        state: {
          ...state,
          vertices: del.network.vertices,
          edges: del.network.edges,
          constraints: nextConstraints,
        },
        entityIds: [op.segmentId, ...del.removedVertexIds],
        message: `Deleted segment ${op.segmentId}.`,
      };
    }

    case 'add_constraint': {
      const raw = op.constraint;
      if (raw.id !== undefined && cIds.has(raw.id)) {
        return { ok: false, state, entityIds: [raw.id], code: 'DUPLICATE_ID', message: `Constraint ID '${raw.id}' already exists.` };
      }
      const cid = raw.id ?? nextUniqueId('c', cIds);
      let fullConstraint = { ...raw, id: cid } as SketchGraphConstraint;
      const check = validateConstraintPreconditions(state, fullConstraint, variables);
      if (!check.ok) {
        return { ok: false, state, entityIds: check.entityIds, code: check.code, message: check.message };
      }
      if (isDimensionConstraint(fullConstraint)) {
        const mergedVars = state.variables || variables ? { ...(state.variables ?? {}), ...(variables ?? {}) } : undefined;
        if (fullConstraint.expression !== undefined) {
          const trimmed = fullConstraint.expression.trim();
          if (trimmed.length === 0) {
            const copy: Record<string, unknown> = { ...fullConstraint };
            delete copy.expression;
            fullConstraint = copy as unknown as SketchGraphDimensionConstraint;
          } else {
            fullConstraint = { ...fullConstraint, expression: trimmed };
          }
        }
        if (fullConstraint.driven) {
          const measured = measureSketchGraphDimensionValue(state, fullConstraint);
          if (measured !== null && Number.isFinite(measured)) {
            fullConstraint = { ...fullConstraint, value: measured };
          } else if (!isFiniteNum(fullConstraint.value)) {
            return {
              ok: false,
              state,
              entityIds: [cid],
              code: 'INVALID_PARAMETER',
              message: `Invalid dimension value ${fullConstraint.value} for driven ${fullConstraint.kind} constraint '${cid}'.`,
            };
          }
        } else if (fullConstraint.expression !== undefined && fullConstraint.expression.length > 0) {
          const ev = evaluateSketchDimensionExpression(fullConstraint.expression, mergedVars);
          if (!ev.ok) {
            return {
              ok: false,
              state,
              entityIds: [cid],
              code: 'INVALID_EXPRESSION',
              message: `Invalid dimension expression '${fullConstraint.expression}': ${ev.error}`,
            };
          }
          if (isInvalidDimensionValue(fullConstraint.kind, ev.value)) {
            return {
              ok: false,
              state,
              entityIds: [cid],
              code: 'INVALID_PARAMETER',
              message: `Invalid dimension value ${ev.value} for ${fullConstraint.kind} constraint '${cid}'.`,
            };
          }
          fullConstraint = { ...fullConstraint, value: ev.value };
        } else if (isInvalidDimensionValue(fullConstraint.kind, fullConstraint.value)) {
          return {
            ok: false,
            state,
            entityIds: [cid],
            code: 'INVALID_PARAMETER',
            message: `Invalid dimension value ${fullConstraint.value} for ${fullConstraint.kind} constraint '${cid}'.`,
          };
        }
      }
      return {
        ok: true,
        state: { ...state, constraints: [...state.constraints, fullConstraint] },
        entityIds: constraintEntityIds(fullConstraint),
        createdIds: [cid],
        addedConstraint: fullConstraint,
        message: `Added ${fullConstraint.kind} constraint ${cid}.`,
      };
    }

    case 'remove_constraint': {
      if (!cIds.has(op.constraintId)) {
        return { ok: false, state, entityIds: [op.constraintId], code: 'ENTITY_NOT_FOUND', message: `Unknown constraint '${op.constraintId}'.` };
      }
      return {
        ok: true,
        state: { ...state, constraints: state.constraints.filter(c => c.id !== op.constraintId) },
        entityIds: [op.constraintId],
        message: `Removed constraint ${op.constraintId}.`,
      };
    }

    case 'set_dimension': {
      const existing = state.constraints.find(c => c.id === op.constraintId);
      if (!existing) {
        return { ok: false, state, entityIds: [op.constraintId], code: 'ENTITY_NOT_FOUND', message: `Unknown constraint '${op.constraintId}'.` };
      }
      if (!isDimensionConstraint(existing)) {
        return {
          ok: false,
          state,
          entityIds: [op.constraintId],
          code: 'NOT_A_DIMENSION',
          message: `Constraint '${op.constraintId}' (${existing.kind}) is not a dimension.`,
        };
      }
      const wasDriven = Boolean(existing.driven);
      const nextDriven = op.driven !== undefined ? op.driven : wasDriven;
      const existingExpr = existing.expression !== undefined && existing.expression.trim().length > 0
        ? existing.expression.trim()
        : undefined;
      const normalizedOpExpr = op.expression !== undefined
        ? (op.expression.trim().length > 0 ? op.expression.trim() : undefined)
        : undefined;
      const exprChanged = op.expression !== undefined && normalizedOpExpr !== existingExpr;
      if (wasDriven && nextDriven && (Math.abs(op.value - existing.value) > 1e-12 || exprChanged)) {
        return {
          ok: false,
          state,
          entityIds: [op.constraintId],
          code: 'DRIVEN_DIMENSION_READONLY',
          message: `Dimension '${op.constraintId}' is driven (reference-only); convert it to driving before setting its value or expression.`,
        };
      }
      const mergedVars = state.variables || variables ? { ...(state.variables ?? {}), ...(variables ?? {}) } : undefined;
      const resolvedExistingValue = resolveConstraintNumericValue(existing, mergedVars);
      let resolvedValue = op.value;
      let nextExpr: string | undefined;
      if (op.expression !== undefined) {
        nextExpr = normalizedOpExpr;
        if (nextExpr !== undefined) {
          const ev = evaluateSketchDimensionExpression(nextExpr, mergedVars);
          if (!ev.ok) {
            return { ok: false, state, entityIds: [op.constraintId], code: 'INVALID_EXPRESSION', message: `Invalid dimension expression '${op.expression}': ${ev.error}` };
          }
          resolvedValue = ev.value;
        }
      } else if (existingExpr !== undefined) {
        const isDrivingPromotion = wasDriven && !nextDriven;
        const isDrivenToggleOnly = !wasDriven && nextDriven && Math.abs(op.value - resolvedExistingValue) <= 1e-12;
        const numericOverridesExpr =
          !isDrivenToggleOnly
          && (
            isDrivingPromotion
            || Math.abs(op.value - resolvedExistingValue) > 1e-12
            || Math.abs(op.value - existing.value) > 1e-12
          );
        nextExpr = numericOverridesExpr ? undefined : existingExpr;
      }
      if (isInvalidDimensionValue(existing.kind, resolvedValue)) {
        return { ok: false, state, entityIds: [op.constraintId], code: 'INVALID_PARAMETER', message: `Invalid dimension value ${resolvedValue} for ${existing.kind} constraint '${op.constraintId}'.` };
      }
      const nextConstraints = state.constraints.map(c => {
        if (c.id !== op.constraintId) return c;
        const copy: Record<string, unknown> = {
          ...(c as SketchGraphDimensionConstraint),
          value: resolvedValue,
          driven: nextDriven,
        };
        if (nextExpr !== undefined) {
          copy.expression = nextExpr;
        } else {
          delete copy.expression;
        }
        return copy as unknown as SketchGraphDimensionConstraint;
      });
      return {
        ok: true,
        state: { ...state, constraints: nextConstraints },
        entityIds: constraintEntityIds(existing),
        message: `Updated ${existing.kind} dimension ${op.constraintId} from ${existing.value} to ${resolvedValue}.`,
      };
    }

    case 'toggle_region': {
      const detected = detectVectorNetworkRegions(asVectorNetwork(state), regionToleranceMm);
      const found = detected.find(r => r.id === op.regionId);
      if (!found) {
        return {
          ok: false,
          state,
          entityIds: [op.regionId],
          code: 'REGION_NOT_FOUND',
          message: `Region '${op.regionId}' does not exist in the current sketch arrangement.`,
        };
      }
      const existing = state.regionBindings.find(b => b.regionId === op.regionId);
      const prevRole: RegionFeatureRole = existing?.role ?? 'active';
      const nextRole: RegionFeatureRole = op.role ?? (prevRole === 'active' ? 'inactive' : 'active');
      const nextNet = setNetworkRegionBinding(asVectorNetwork(state), {
        regionId: op.regionId,
        role: nextRole,
        operation: op.operation ?? existing?.operation ?? 'extrude',
        depth: op.depth ?? existing?.depth ?? 10,
        direction: op.direction ?? existing?.direction ?? 'positive',
        ...(existing?.label ? { label: existing.label } : {}),
      });
      return {
        ok: true,
        state: { ...state, regionBindings: nextNet.regionBindings ?? [] },
        entityIds: [op.regionId],
        message: `Set region ${op.regionId} role ${prevRole} -> ${nextRole}.`,
      };
    }
  }
}

// ---- Diff Builder -------------------------------------------------------------------------------------

function buildSketchGraphDiff(
  before: SketchGraphState,
  after: SketchGraphState,
  beforeRegionIds: readonly string[],
  afterRegionIds: readonly string[],
): SketchGraphDiff {
  const bvMap = new Map(before.vertices.map(v => [v.id, v]));
  const avMap = new Map(after.vertices.map(v => [v.id, v]));
  const addedPoints: { id: string; x: number; y: number }[] = [];
  const movedPoints: { id: string; from: P2; to: P2; deltaMm: number }[] = [];
  const removedPoints: string[] = [];

  for (const v of after.vertices) {
    const prev = bvMap.get(v.id);
    if (!prev) {
      addedPoints.push({ id: v.id, x: v.x, y: v.y });
    } else {
      const d = dist2([prev.x, prev.y], [v.x, v.y]);
      if (d > MOVE_DIFF_EPS) {
        movedPoints.push({ id: v.id, from: [prev.x, prev.y], to: [v.x, v.y], deltaMm: +d.toFixed(6) });
      }
    }
  }
  for (const v of before.vertices) {
    if (!avMap.has(v.id)) removedPoints.push(v.id);
  }

  const beSet = new Set(before.edges.map(e => e.id));
  const aeSet = new Set(after.edges.map(e => e.id));
  const addedSegments = after.edges
    .filter(e => !beSet.has(e.id))
    .map(e => ({ id: e.id, kind: e.kind, startVertexId: e.startVertexId, endVertexId: e.endVertexId }));
  const removedSegments = before.edges.filter(e => !aeSet.has(e.id)).map(e => e.id);

  const bcMap = new Map(before.constraints.map(c => [c.id, c]));
  const acMap = new Map(after.constraints.map(c => [c.id, c]));
  const addedConstraints = after.constraints.filter(c => !bcMap.has(c.id)).map(c => c.id);
  const removedConstraints = before.constraints.filter(c => !acMap.has(c.id)).map(c => c.id);
  const updatedDimensions: { constraintId: string; previousValue: number; nextValue: number }[] = [];
  for (const c of after.constraints) {
    const prev = bcMap.get(c.id);
    if (!prev || prev.kind !== c.kind) continue;
    if (isDimensionConstraint(c) && isDimensionConstraint(prev)) {
      if (Math.abs(c.value - prev.value) > 1e-9) {
        updatedDimensions.push({ constraintId: c.id, previousValue: prev.value, nextValue: c.value });
      }
    }
  }

  const beforeRoleMap = new Map(before.regionBindings.map(b => [b.regionId, b.role]));
  const afterRoleMap = new Map(after.regionBindings.map(b => [b.regionId, b.role]));
  const allBoundRegionIds = new Set([...beforeRoleMap.keys(), ...afterRoleMap.keys()]);
  const toggledRegions: { regionId: string; previousRole: RegionFeatureRole; nextRole: RegionFeatureRole }[] = [];
  for (const rid of allBoundRegionIds) {
    const prevRole = beforeRoleMap.get(rid) ?? 'active';
    const nextRole = afterRoleMap.get(rid) ?? 'active';
    if (prevRole !== nextRole) {
      toggledRegions.push({ regionId: rid, previousRole: prevRole, nextRole });
    }
  }

  const beforeRegSet = new Set(beforeRegionIds);
  const afterRegSet = new Set(afterRegionIds);
  const lostRegions = beforeRegionIds.filter(id => !afterRegSet.has(id));
  const gainedRegions = afterRegionIds.filter(id => !beforeRegSet.has(id));

  return {
    addedPoints,
    movedPoints,
    removedPoints,
    addedSegments,
    removedSegments,
    addedConstraints,
    removedConstraints,
    updatedDimensions,
    toggledRegions,
    lostRegions,
    gainedRegions,
  };
}

// ---- Main Public API ----------------------------------------------------------------------------------

/**
 * Applies a batch of typed local sketch graph operations referencing stable entity IDs,
 * enforces per-op atomic rollback (`partialRollback: true` default), solves constraints via
 * `@barocss/cad`'s 2D GCS solver, and returns the complete 5-Stage Validation Ladder response + diff.
 */
export function applySketchGraphOps(
  inputSketch: SketchGraphState | VectorNetwork,
  ops: readonly SketchGraphOp[],
  options: ApplySketchGraphOpsOptions = {},
): SketchGraphOpsResponse {
  const partialRollback = options.partialRollback ?? true;
  const rollbackOnConflict = options.rollbackOnConflict ?? partialRollback;
  const microGapThresholdMm = options.microGapThresholdMm ?? DEFAULT_MICRO_GAP_MM;
  const regionToleranceMm = options.regionToleranceMm;
  const autoConvertOverDefinedToDriven = options.autoConvertOverDefinedToDriven ?? false;

  const baseInitialState = toSketchGraphState(inputSketch);
  const mergedVariables = baseInitialState.variables || options.variables
    ? { ...(baseInitialState.variables ?? {}), ...(options.variables ?? {}) }
    : undefined;
  const initialState: SketchGraphState = mergedVariables
    ? { ...baseInitialState, variables: mergedVariables }
    : baseInitialState;
  const initialDetected = detectVectorNetworkRegions(asVectorNetwork(initialState), regionToleranceMm);
  const initialRegionIds = initialDetected.map(r => r.id);
  const initialRegionCentroidById = new Map(initialDetected.map(r => [r.id, r.centroid]));

  let current = initialState;
  const opResults: SketchGraphOpResult[] = [];
  const conflicts: SketchGraphConflict[] = [];
  const migratedDimensions: SketchGraphMigratedDimension[] = [];
  const overDefineProposals: SketchGraphOverDefineProposal[] = [];
  const extraWarnings: SketchGraphWarning[] = [];
  let appliedCount = 0;
  let rolledBackCount = 0;

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    const snapshot = current;
    const step = applySingleOpStage1(current, op, regionToleranceMm, mergedVariables);

    if (!step.ok) {
      rolledBackCount++;
      opResults.push({
        opIndex: i,
        opType: op.type,
        ok: false,
        stage: 1,
        code: step.code,
        entityIds: step.entityIds,
        message: step.message,
      });
      if (!partialRollback) {
        current = initialState;
        for (let k = 0; k < opResults.length; k++) {
          if (opResults[k].ok) {
            opResults[k] = {
              ...opResults[k],
              ok: false,
              code: 'BATCH_ROLLED_BACK',
              message: `Rolled back because batch operation #${i} failed (partialRollback: false).`,
            };
          }
        }
        for (let k = i + 1; k < ops.length; k++) {
          opResults.push({
            opIndex: k,
            opType: ops[k].type,
            ok: false,
            stage: 1,
            code: 'BATCH_ROLLED_BACK',
            entityIds: [],
            message: `Skipped and rolled back because batch operation #${i} failed (partialRollback: false).`,
          });
        }
        appliedCount = 0;
        rolledBackCount = ops.length;
        break;
      }
      current = snapshot;
      continue;
    }

    if (step.migratedDimensions && step.migratedDimensions.length > 0) {
      for (const md of step.migratedDimensions) {
        migratedDimensions.push({ ...md, opIndex: i });
        extraWarnings.push({
          stage: 5,
          code: 'DIMENSION_MIGRATED_ON_SPLIT',
          severity: 'info',
          entityIds: [md.constraintId, md.fromSegmentId, ...md.targetEntityIds],
          measuredMm: +md.value.toFixed(6),
          message: md.message,
        });
      }
    }

    // Solve immediately after constraint/dimension/move ops to detect Stage 2 conflicts & over-defines per-op!
    const needsSolveCheck =
      op.type === 'add_constraint'
      || op.type === 'remove_constraint'
      || op.type === 'set_dimension'
      || op.type === 'move_point';

    const addedDrivingDimension =
      op.type === 'add_constraint'
      && step.addedConstraint !== undefined
      && isDimensionConstraint(step.addedConstraint)
      && !step.addedConstraint.driven
        ? step.addedConstraint
        : null;

    const prevSetDimConstraint =
      op.type === 'set_dimension'
        ? snapshot.constraints.find(c => c.id === op.constraintId)
        : undefined;
    const nextSetDimConstraint =
      op.type === 'set_dimension'
        ? step.state.constraints.find(c => c.id === op.constraintId)
        : undefined;
    const promotedDrivingDimension =
      prevSetDimConstraint !== undefined
      && nextSetDimConstraint !== undefined
      && isDimensionConstraint(prevSetDimConstraint)
      && isDimensionConstraint(nextSetDimConstraint)
      && Boolean(prevSetDimConstraint.driven)
      && !nextSetDimConstraint.driven
        ? nextSetDimConstraint
        : null;

    const newlyDrivingDimension = addedDrivingDimension ?? promotedDrivingDimension;

    if (needsSolveCheck && step.state.constraints.length > 0) {
      const beforeSolveDof = newlyDrivingDimension
        ? solveSketchGraphWithGcs(snapshot, undefined, mergedVariables).dof
        : undefined;
      const solveCheck = solveSketchGraphWithGcs(
        step.state,
        step.dragTarget ? [step.dragTarget] : undefined,
        mergedVariables,
      );

      const isOverDefinedDimension =
        newlyDrivingDimension !== null
        && (
          !solveCheck.solved
          || solveCheck.status === 'over-constrained'
          || solveCheck.redundantConstraintIds.includes(newlyDrivingDimension.id)
          || (beforeSolveDof === 0 && solveCheck.dof === 0)
        );

      if (isOverDefinedDimension && newlyDrivingDimension) {
        const measured = measureSketchGraphDimensionValue(snapshot, newlyDrivingDimension) ?? newlyDrivingDimension.value;
        const proposedDriven: SketchGraphDimensionConstraint = {
          ...newlyDrivingDimension,
          value: measured,
          driven: true,
        };
        const conflictIds = solveCheck.conflictingConstraintIds.length > 0
          ? solveCheck.conflictingConstraintIds
          : (solveCheck.redundantConstraintIds.length > 0
            ? solveCheck.redundantConstraintIds
            : [newlyDrivingDimension.id]);
        const removableSet = new Set<string>();
        for (const id of solveCheck.singleRemovalFixes) {
          if (id !== newlyDrivingDimension.id) removableSet.add(id);
        }
        for (const id of solveCheck.redundantConstraintIds) {
          if (id !== newlyDrivingDimension.id) removableSet.add(id);
        }
        if (removableSet.size === 0) {
          for (const existingC of snapshot.constraints) {
            if (isDimensionConstraint(existingC) && !existingC.driven && existingC.id !== newlyDrivingDimension.id) {
              removableSet.add(existingC.id);
            }
          }
        }
        const removableCandidates = [...removableSet];

        if (autoConvertOverDefinedToDriven) {
          const withDrivenConstraints = promotedDrivingDimension
            ? snapshot.constraints.map(c => (c.id === newlyDrivingDimension.id ? proposedDriven : c))
            : [...snapshot.constraints, proposedDriven];
          const withDriven: SketchGraphState = {
            ...snapshot,
            constraints: withDrivenConstraints,
          };
          const syncedDriven = syncDrivenDimensionValues(withDriven);
          current = syncedDriven;
          appliedCount++;
          extraWarnings.push({
            stage: 2,
            code: 'DIMENSION_CONVERTED_TO_DRIVEN',
            severity: 'info',
            entityIds: constraintEntityIds(proposedDriven),
            measuredMm: +measured.toFixed(6),
            message: `Dimension '${newlyDrivingDimension.id}' would over-define the sketch and was converted to a driven reference dimension (${measured.toFixed(4)}).`,
          });
          opResults.push({
            opIndex: i,
            opType: op.type,
            ok: true,
            stage: 2,
            entityIds: step.entityIds,
            ...(promotedDrivingDimension ? {} : { createdIds: [newlyDrivingDimension.id] }),
            overDefined: true,
            suggestedDriven: true,
            proposedDrivenConstraint: proposedDriven,
            removableCandidates,
            message: `Auto-converted over-defining dimension '${newlyDrivingDimension.id}' to driven reference (${measured.toFixed(4)}).`,
          });
          continue;
        }

        const cMap = new Map(step.state.constraints.map(c => [c.id, c]));
        const involvedEntities = new Set<string>(step.entityIds);
        for (const cid of conflictIds) {
          const cObj = cMap.get(cid);
          if (cObj) for (const eid of constraintEntityIds(cObj)) involvedEntities.add(eid);
        }
        const proposalMsg = `Dimension '${newlyDrivingDimension.id}' (${newlyDrivingDimension.kind}) over-defines the sketch; convert to a driven reference dimension (${measured.toFixed(4)}) or remove one of [${removableCandidates.join(', ')}].`;
        const proposal: SketchGraphOverDefineProposal = {
          opIndex: i,
          constraintId: newlyDrivingDimension.id,
          overDefined: true,
          suggestedDriven: true,
          proposedDrivenConstraint: proposedDriven,
          conflicts: conflictIds,
          removableCandidates,
          message: proposalMsg,
        };
        overDefineProposals.push(proposal);
        conflicts.push({
          stage: 2,
          code: 'SOLVER_CONFLICT',
          constraintIds: conflictIds,
          entityIds: [...involvedEntities],
          minimalConflictingIds: solveCheck.minimalConflictingIds.length > 0 ? solveCheck.minimalConflictingIds : conflictIds,
          singleRemovalFixes: solveCheck.singleRemovalFixes.length > 0 ? solveCheck.singleRemovalFixes : [newlyDrivingDimension.id, ...removableCandidates],
          opIndex: i,
          rolledBack: true,
          message: proposalMsg,
        });
        extraWarnings.push({
          stage: 2,
          code: 'OVER_DEFINED_SUGGESTED_DRIVEN',
          severity: 'warning',
          entityIds: [...involvedEntities],
          measuredMm: +measured.toFixed(6),
          message: proposalMsg,
        });
        rolledBackCount++;
        opResults.push({
          opIndex: i,
          opType: op.type,
          ok: false,
          stage: 2,
          code: 'OVER_DEFINED_SUGGESTED_DRIVEN',
          entityIds: [...involvedEntities],
          overDefined: true,
          suggestedDriven: true,
          proposedDrivenConstraint: proposedDriven,
          removableCandidates,
          message: proposalMsg,
        });
        current = snapshot;
        if (!partialRollback) {
          current = initialState;
          for (let k = 0; k < opResults.length; k++) {
            if (opResults[k].ok) {
              opResults[k] = {
                ...opResults[k],
                ok: false,
                code: 'BATCH_ROLLED_BACK',
                message: `Rolled back because batch operation #${i} failed (partialRollback: false).`,
              };
            }
          }
          for (let k = i + 1; k < ops.length; k++) {
            opResults.push({
              opIndex: k,
              opType: ops[k].type,
              ok: false,
              stage: 2,
              code: 'BATCH_ROLLED_BACK',
              entityIds: [],
              message: `Skipped and rolled back because batch operation #${i} failed (partialRollback: false).`,
            });
          }
          appliedCount = 0;
          rolledBackCount = ops.length;
          break;
        }
        continue;
      }

      if (!solveCheck.solved) {
        const conflictConstraintIds = solveCheck.conflictingConstraintIds.length > 0
          ? solveCheck.conflictingConstraintIds
          : (step.createdIds ?? step.entityIds);
        const cMap = new Map(step.state.constraints.map(c => [c.id, c]));
        const involvedEntities = new Set<string>(step.entityIds);
        for (const cid of conflictConstraintIds) {
          const cObj = cMap.get(cid);
          if (cObj) for (const eid of constraintEntityIds(cObj)) involvedEntities.add(eid);
        }
        const conflictMsg = `Operation #${i} (${op.type}) caused a solver conflict across [${conflictConstraintIds.join(', ')}] (maxResidual=${solveCheck.maxResidual.toExponential(2)}).`;
        conflicts.push({
          stage: 2,
          code: 'SOLVER_CONFLICT',
          constraintIds: conflictConstraintIds,
          entityIds: [...involvedEntities],
          minimalConflictingIds: solveCheck.minimalConflictingIds,
          singleRemovalFixes: solveCheck.singleRemovalFixes,
          opIndex: i,
          rolledBack: rollbackOnConflict,
          message: conflictMsg,
        });
        if (rollbackOnConflict) {
          rolledBackCount++;
          opResults.push({
            opIndex: i,
            opType: op.type,
            ok: false,
            stage: 2,
            code: 'SOLVER_CONFLICT',
            entityIds: [...involvedEntities],
            removableCandidates: solveCheck.singleRemovalFixes,
            message: conflictMsg,
          });
          current = snapshot;
          if (!partialRollback) {
            current = initialState;
            for (let k = 0; k < opResults.length; k++) {
              if (opResults[k].ok) {
                opResults[k] = {
                  ...opResults[k],
                  ok: false,
                  code: 'BATCH_ROLLED_BACK',
                  message: `Rolled back because batch operation #${i} failed (partialRollback: false).`,
                };
              }
            }
            for (let k = i + 1; k < ops.length; k++) {
              opResults.push({
                opIndex: k,
                opType: ops[k].type,
                ok: false,
                stage: 2,
                code: 'BATCH_ROLLED_BACK',
                entityIds: [],
                message: `Skipped and rolled back because batch operation #${i} failed (partialRollback: false).`,
              });
            }
            appliedCount = 0;
            rolledBackCount = ops.length;
            break;
          }
          continue;
        }
        // Keep unrolled state when rollbackOnConflict === false (caller wants active conflict surfaced).
        current = step.state;
        appliedCount++;
        opResults.push({
          opIndex: i,
          opType: op.type,
          ok: true,
          stage: 2,
          entityIds: step.entityIds,
          ...(step.createdIds ? { createdIds: step.createdIds } : {}),
          message: step.message,
        });
        continue;
      }
      current = solveCheck.sketch;
    } else {
      current = step.state;
    }

    appliedCount++;
    opResults.push({
      opIndex: i,
      opType: op.type,
      ok: true,
      stage: 1,
      entityIds: step.entityIds,
      ...(step.createdIds ? { createdIds: step.createdIds } : {}),
      message: step.message,
    });
  }

  // Final Stage 2 solve on the resulting sketch graph.
  const finalSolve = solveSketchGraphWithGcs(current, undefined, mergedVariables);
  const finalSketch = finalSolve.sketch;
  if (!finalSolve.solved && conflicts.every(c => c.rolledBack)) {
    const cMap = new Map(finalSketch.constraints.map(c => [c.id, c]));
    const involvedEntities = new Set<string>();
    for (const cid of finalSolve.conflictingConstraintIds) {
      const cObj = cMap.get(cid);
      if (cObj) for (const eid of constraintEntityIds(cObj)) involvedEntities.add(eid);
    }
    conflicts.push({
      stage: 2,
      code: 'SOLVER_CONFLICT',
      constraintIds: finalSolve.conflictingConstraintIds,
      entityIds: [...involvedEntities],
      minimalConflictingIds: finalSolve.minimalConflictingIds,
      singleRemovalFixes: finalSolve.singleRemovalFixes,
      rolledBack: false,
      message: `Final sketch graph failed to converge (${finalSolve.status}, maxResidual=${finalSolve.maxResidual.toExponential(2)}).`,
    });
  }

  // Stage 3: Region extraction & topology diagnostics (including construction revolve-axis crossings).
  const bindingByRegion = new Map(finalSketch.regionBindings.map(b => [b.regionId, b]));
  const finalDetected = detectVectorNetworkRegions(asVectorNetwork(finalSketch), regionToleranceMm);
  const regions: SketchGraphRegionSummary[] = finalDetected
    .filter(r => r.area > 1e-12)
    .map(r => ({
      id: r.id,
      area: r.area,
      centroid: r.centroid,
      interiorPoint: r.interiorPoint,
      role: bindingByRegion.get(r.id)?.role ?? 'active',
      holeCount: r.holes.length,
      sourceEntityIds: r.sourceEntityIds,
    }));

  const diff = buildSketchGraphDiff(
    initialState,
    finalSketch,
    initialRegionIds,
    regions.map(r => r.id),
  );

  const warnings: SketchGraphWarning[] = [
    ...extraWarnings,
    ...detectStage3TopologyWarnings(finalSketch, microGapThresholdMm),
  ];
  for (const crossing of detectRevolveAxisCrossings(finalDetected, finalSketch.vertices, finalSketch.edges, options.revolveAxisSegmentId)) {
    warnings.push({
      stage: 3,
      code: 'REVOLVE_AXIS_CROSSING',
      severity: 'warning',
      entityIds: [crossing.regionId, crossing.axisSegmentId],
      location: crossing.location,
      message: crossing.message,
    });
  }
  for (const lostId of diff.lostRegions) {
    warnings.push({
      stage: 3,
      code: 'REGION_LOST',
      severity: 'warning',
      entityIds: [lostId],
      ...(initialRegionCentroidById.has(lostId) ? { location: initialRegionCentroidById.get(lostId) } : {}),
      message: `Previously closed region '${lostId}' was lost after applying the sketch graph operations.`,
    });
  }

  // Stage 4: Optional strict B-Rep extrude validation.
  let extrudeValidation: SketchGraphExtrudeValidation | null = null;
  if (options.validateExtrude) {
    extrudeValidation = runStage4ExtrudeValidation(finalSketch, options.validateExtrude.depthMm, regionToleranceMm);
    if (!extrudeValidation.valid) {
      warnings.push({
        stage: 4,
        code: 'EXTRUDE_INVALID',
        severity: 'error',
        entityIds: regions.filter(r => r.role === 'active').map(r => r.id),
        message: `Stage 4 extrude validation failed (${options.validateExtrude.depthMm} mm): ${extrudeValidation.issues.join('; ')}`,
      });
    }
  }

  // Stage 5: Dimension & design-intent sanity warnings.
  warnings.push(...detectStage5IntentWarnings(finalSketch, regions, finalSolve.redundantConstraintIds, finalSolve.status));

  const measuredDimensions = measureSketchGraphDimensions(finalSketch);

  const stage1SyntaxOk = opResults.every(r => r.ok || r.stage !== 1);
  const stage2SolverOk = finalSolve.solved && conflicts.every(c => c.rolledBack);
  const stage3RegionsOk =
    regions.every(r => r.area > 0)
    && !warnings.some(w => w.stage === 3 && (w.code === 'SELF_INTERSECTION' || w.code === 'OPEN_ENDPOINT' || w.code === 'MICRO_GAP' || w.code === 'REVOLVE_AXIS_CROSSING'));
  const stage4ExtrudeOk = extrudeValidation ? extrudeValidation.valid : null;
  const stage5IntentOk = !warnings.some(w => w.stage === 5 && (w.code === 'ZERO_LENGTH_SEGMENT' || w.code === 'DUPLICATE_SEGMENT' || w.code === 'OVERCONSTRAINED'));

  return {
    sketch: finalSketch,
    solved: finalSolve.solved,
    dof: finalSolve.dof,
    maxResidual: finalSolve.maxResidual,
    conflicts,
    regions,
    warnings,
    stages: {
      stage1SyntaxOk,
      stage2SolverOk,
      stage3RegionsOk,
      stage4ExtrudeOk,
      stage5IntentOk,
    },
    extrudeValidation,
    diff,
    opResults,
    appliedCount,
    rolledBackCount,
    measuredDimensions,
    migratedDimensions,
    overDefineProposals,
  };
}

// ---- #3555 Ergonomic Helpers: Driven Conversion, Over-Define Safe Add & Mirror-with-Symmetry ----------

export interface TryAddDimensionResult {
  readonly ok: boolean;
  readonly sketch: SketchGraphState;
  readonly overDefined: boolean;
  readonly suggestedDriven: boolean;
  readonly proposedDrivenConstraint: SketchGraphDimensionConstraint | null;
  readonly conflicts: readonly string[];
  readonly removableCandidates: readonly string[];
  readonly response: SketchGraphOpsResponse;
}

/**
 * Attempts to add a driving dimension constraint to `sketch`.
 * If adding it would over-define or conflict with existing constraints, refuses cleanly
 * (without corrupting solver state) and returns `{ overDefined: true, suggestedDriven: true, proposedDrivenConstraint, conflicts, removableCandidates }`.
 */
export function tryAddDimensionConstraint(
  sketch: SketchGraphState | VectorNetwork,
  constraint: Extract<SketchGraphConstraintInput, { readonly kind: SketchGraphDimensionKind }>,
  options: ApplySketchGraphOpsOptions = {},
): TryAddDimensionResult {
  const response = applySketchGraphOps(sketch, [{ type: 'add_constraint', constraint }], options);
  const opRes = response.opResults[0];
  const proposal = response.overDefineProposals[0];
  if (proposal) {
    return {
      ok: false,
      sketch: response.sketch,
      overDefined: true,
      suggestedDriven: true,
      proposedDrivenConstraint: proposal.proposedDrivenConstraint,
      conflicts: proposal.conflicts,
      removableCandidates: proposal.removableCandidates,
      response,
    };
  }
  return {
    ok: Boolean(opRes?.ok),
    sketch: response.sketch,
    overDefined: Boolean(opRes?.overDefined),
    suggestedDriven: Boolean(opRes?.suggestedDriven),
    proposedDrivenConstraint: opRes?.proposedDrivenConstraint ?? null,
    conflicts: response.conflicts.flatMap(c => c.constraintIds),
    removableCandidates: opRes?.removableCandidates ?? [],
    response,
  };
}

/**
 * Converts a driving dimension constraint into a driven/reference dimension (`driven: true`),
 * freeing its DOF while keeping its live measured value updated on every subsequent solve (#3555).
 */
export function convertConstraintToDriven(
  sketch: SketchGraphState | VectorNetwork,
  constraintId: string,
  options: ApplySketchGraphOpsOptions = {},
): SketchGraphOpsResponse {
  const state = toSketchGraphState(sketch);
  const existing = state.constraints.find(c => c.id === constraintId);
  if (!existing || !isDimensionConstraint(existing)) {
    return applySketchGraphOps(state, [{ type: 'set_dimension', constraintId, value: 1 }], options);
  }
  const measured = measureSketchGraphDimensionValue(state, existing) ?? existing.value;
  return applySketchGraphOps(
    state,
    [{ type: 'set_dimension', constraintId, value: measured, driven: true }],
    options,
  );
}

/**
 * Converts a driven/reference dimension back into a driving constraint (`driven: false`),
 * enforcing full over-define & solver conflict protection (#3555).
 */
export function convertConstraintToDriving(
  sketch: SketchGraphState | VectorNetwork,
  constraintId: string,
  options: ApplySketchGraphOpsOptions = {},
): SketchGraphOpsResponse {
  const state = toSketchGraphState(sketch);
  const existing = state.constraints.find(c => c.id === constraintId);
  if (!existing || !isDimensionConstraint(existing)) {
    return applySketchGraphOps(state, [{ type: 'set_dimension', constraintId, value: 1 }], options);
  }
  const measured = measureSketchGraphDimensionValue(state, existing) ?? existing.value;
  return applySketchGraphOps(
    state,
    [{ type: 'set_dimension', constraintId, value: measured, driven: false }],
    options,
  );
}

export interface MirrorWithSymmetryResult {
  readonly ok: boolean;
  readonly sketch: SketchGraphState;
  readonly mirroredVertexMap: Readonly<Record<string, string>>;
  readonly mirroredSegmentMap: Readonly<Record<string, string>>;
  readonly addedConstraintIds: readonly string[];
  readonly response: SketchGraphOpsResponse;
  readonly error?: string;
}

/**
 * Single-call Mirror + Symmetry helper (#3555):
 * Analytically reflects the requested vertices and/or segments (lines, arcs with negated bulge,
 * cubic Béziers with reflected control handles) across `axisSegmentId`, inserts the mirrored
 * entities into the sketch graph, attaches `symmetric` constraints pairing every original vertex
 * with its mirror across `axisSegmentId`, and solves cleanly with GCS.
 */
export function mirrorWithSymmetry(
  inputSketch: SketchGraphState | VectorNetwork,
  entityIds: readonly string[],
  axisSegmentId: string,
  options: ApplySketchGraphOpsOptions = {},
): MirrorWithSymmetryResult {
  const state = toSketchGraphState(inputSketch);
  const vMap = new Map(state.vertices.map(v => [v.id, v]));
  const eMap = new Map(state.edges.map(e => [e.id, e]));
  const axisEdge = eMap.get(axisSegmentId);
  if (!axisEdge || axisEdge.kind !== 'line') {
    const resp = applySketchGraphOps(state, [], options);
    return {
      ok: false,
      sketch: state,
      mirroredVertexMap: {},
      mirroredSegmentMap: {},
      addedConstraintIds: [],
      response: resp,
      error: `Mirror axis '${axisSegmentId}' must be an existing line segment.`,
    };
  }
  const axA = vMap.get(axisEdge.startVertexId);
  const axB = vMap.get(axisEdge.endVertexId);
  if (!axA || !axB || dist2([axA.x, axA.y], [axB.x, axB.y]) <= GEOM_EPS) {
    const resp = applySketchGraphOps(state, [], options);
    return {
      ok: false,
      sketch: state,
      mirroredVertexMap: {},
      mirroredSegmentMap: {},
      addedConstraintIds: [],
      response: resp,
      error: `Mirror axis '${axisSegmentId}' has degenerate endpoints.`,
    };
  }

  const axisP0: P2 = [axA.x, axA.y];
  const axisP1: P2 = [axB.x, axB.y];

  // Collect all unique vertices and segments to mirror (excluding the axis itself).
  const targetSegmentIds: string[] = [];
  const targetVertexSet = new Set<string>();
  const targetSegmentSet = new Set<string>();
  for (const id of entityIds) {
    if (id === axisSegmentId) continue;
    const edge = eMap.get(id);
    if (edge) {
      if (!targetSegmentSet.has(id)) {
        targetSegmentSet.add(id);
        targetSegmentIds.push(id);
        targetVertexSet.add(edge.startVertexId);
        targetVertexSet.add(edge.endVertexId);
      }
      continue;
    }
    if (vMap.has(id)) {
      targetVertexSet.add(id);
    }
  }

  if (targetVertexSet.size === 0 && targetSegmentIds.length === 0) {
    const resp = applySketchGraphOps(state, [], options);
    return {
      ok: false,
      sketch: state,
      mirroredVertexMap: {},
      mirroredSegmentMap: {},
      addedConstraintIds: [],
      response: resp,
      error: 'No valid vertices or segments found to mirror.',
    };
  }

  const usedVIds = new Set(state.vertices.map(v => v.id));
  const usedEIds = new Set(state.edges.map(e => e.id));
  const usedCIds = new Set(state.constraints.map(c => c.id));
  const ops: SketchGraphOp[] = [];
  const mirroredVertexMap: Record<string, string> = {};
  const mirroredSegmentMap: Record<string, string> = {};
  const addedConstraintIds: string[] = [];

  // 1. Mirror vertices (reusing vertices that lie directly on the mirror axis!).
  for (const vid of targetVertexSet) {
    const v = vMap.get(vid)!;
    const refPt = reflectPointAcrossLine([v.x, v.y], axisP0, axisP1);
    if (dist2([v.x, v.y], refPt) <= 1e-6) {
      mirroredVertexMap[vid] = vid;
      continue;
    }
    const mid = nextUniqueId(`${vid}_m`, usedVIds);
    usedVIds.add(mid);
    mirroredVertexMap[vid] = mid;
    ops.push({
      type: 'add_point',
      id: mid,
      x: refPt[0],
      y: refPt[1],
      ...(v.cornerRadius ? { cornerRadius: v.cornerRadius } : {}),
    });
  }

  // 2. Mirror segments analytically (negating arc bulge; reflecting cubic Bézier handles).
  for (const sid of targetSegmentIds) {
    const e = eMap.get(sid)!;
    const mStart = mirroredVertexMap[e.startVertexId] ?? e.startVertexId;
    const mEnd = mirroredVertexMap[e.endVertexId] ?? e.endVertexId;
    if (mStart === mEnd) continue;
    const mid = nextUniqueId(`${sid}_m`, usedEIds);
    usedEIds.add(mid);
    mirroredSegmentMap[sid] = mid;
    if (e.kind === 'arc') {
      ops.push({
        type: 'add_segment',
        id: mid,
        startVertexId: mStart,
        endVertexId: mEnd,
        kind: 'arc',
        bulge: -(e.bulge ?? 0),
        ...(e.construction ? { construction: true } : {}),
      });
    } else if (e.kind === 'bezier') {
      const va = vMap.get(e.startVertexId)!;
      const vb = vMap.get(e.endVertexId)!;
      const cp1: P2 = e.cp1 ?? [va.x + (vb.x - va.x) / 3, va.y + (vb.y - va.y) / 3];
      const cp2: P2 = e.cp2 ?? [va.x + (2 * (vb.x - va.x)) / 3, va.y + (2 * (vb.y - va.y)) / 3];
      ops.push({
        type: 'add_segment',
        id: mid,
        startVertexId: mStart,
        endVertexId: mEnd,
        kind: 'bezier',
        cp1: reflectPointAcrossLine(cp1, axisP0, axisP1),
        cp2: reflectPointAcrossLine(cp2, axisP0, axisP1),
        ...(e.construction ? { construction: true } : {}),
      });
    } else {
      ops.push({
        type: 'add_segment',
        id: mid,
        startVertexId: mStart,
        endVertexId: mEnd,
        kind: 'line',
        ...(e.construction ? { construction: true } : {}),
      });
    }
  }

  // 3. Attach `symmetric` constraints pairing each mirrored vertex with its original across `axisSegmentId`.
  for (const [origId, mirId] of Object.entries(mirroredVertexMap)) {
    if (origId === mirId) continue;
    const cid = nextUniqueId(`sym_${origId}_`, usedCIds);
    usedCIds.add(cid);
    addedConstraintIds.push(cid);
    ops.push({
      type: 'add_constraint',
      constraint: { id: cid, kind: 'symmetric', aVertexId: origId, bVertexId: mirId, axisSegmentId },
    });
  }
  // For mirrored arcs, tie equal_radius so curvature tracks dimension edits on either side.
  for (const [origSid, mirSid] of Object.entries(mirroredSegmentMap)) {
    const origEdge = eMap.get(origSid);
    if (origEdge?.kind === 'arc' && Math.abs(origEdge.bulge ?? 0) > 1e-9) {
      const cid = nextUniqueId(`symr_${origSid}_`, usedCIds);
      usedCIds.add(cid);
      addedConstraintIds.push(cid);
      ops.push({
        type: 'add_constraint',
        constraint: { id: cid, kind: 'equal_radius', segmentAId: origSid, segmentBId: mirSid },
      });
    }
  }

  const response = applySketchGraphOps(state, ops, options);
  return {
    ok: response.solved && response.rolledBackCount === 0,
    sketch: response.sketch,
    mirroredVertexMap,
    mirroredSegmentMap,
    addedConstraintIds,
    response,
  };
}

/**
 * Pure non-mutating preview for human-in-the-loop review: evaluates the full 5-stage validation
 * ladder and structured `diff` without committing to the caller's live sketch state.
 */
export function previewSketchGraphOps(
  sketch: SketchGraphState | VectorNetwork,
  ops: readonly SketchGraphOp[],
  options: ApplySketchGraphOpsOptions = {},
): SketchGraphOpsResponse {
  return applySketchGraphOps(sketch, ops, options);
}

/**
 * Human-in-the-loop partial approval helper: applies only the user-approved operation indices
 * from a candidate agent batch while preserving canonical ordering.
 */
export function applyApprovedSketchGraphOps(
  sketch: SketchGraphState | VectorNetwork,
  ops: readonly SketchGraphOp[],
  approvedOpIndices: readonly number[],
  options: ApplySketchGraphOpsOptions = {},
): SketchGraphOpsResponse {
  const approvedSet = new Set(approvedOpIndices);
  const filteredOps = ops.filter((_, idx) => approvedSet.has(idx));
  return applySketchGraphOps(sketch, filteredOps, options);
}
