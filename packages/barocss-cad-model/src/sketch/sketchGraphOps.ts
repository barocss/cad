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
  analyzeGcsDofNullspace,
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

export type SketchGraphConstraint =
  | { readonly id: string; readonly kind: 'fixed'; readonly vertexId: string; readonly x?: number; readonly y?: number }
  | { readonly id: string; readonly kind: 'coincident'; readonly aVertexId: string; readonly bVertexId: string }
  | { readonly id: string; readonly kind: 'horizontal'; readonly segmentId?: string; readonly aVertexId?: string; readonly bVertexId?: string }
  | { readonly id: string; readonly kind: 'vertical'; readonly segmentId?: string; readonly aVertexId?: string; readonly bVertexId?: string }
  | { readonly id: string; readonly kind: 'distance'; readonly aVertexId: string; readonly bVertexId: string; readonly value: number }
  | { readonly id: string; readonly kind: 'length'; readonly segmentId: string; readonly value: number }
  | { readonly id: string; readonly kind: 'equal_length'; readonly segmentAId: string; readonly segmentBId: string }
  | { readonly id: string; readonly kind: 'parallel'; readonly segmentAId: string; readonly segmentBId: string }
  | { readonly id: string; readonly kind: 'perpendicular'; readonly segmentAId: string; readonly segmentBId: string }
  | { readonly id: string; readonly kind: 'angle'; readonly segmentAId: string; readonly segmentBId: string; readonly value: number }
  | { readonly id: string; readonly kind: 'radius'; readonly segmentId: string; readonly value: number }
  | { readonly id: string; readonly kind: 'tangent'; readonly segmentAId: string; readonly segmentBId: string }
  | { readonly id: string; readonly kind: 'midpoint'; readonly vertexId: string; readonly segmentId: string }
  | { readonly id: string; readonly kind: 'point_on_line'; readonly vertexId: string; readonly segmentId: string }
  | { readonly id: string; readonly kind: 'symmetric'; readonly aVertexId: string; readonly bVertexId: string; readonly axisSegmentId: string };

export type SketchGraphConstraintInput =
  | { readonly id?: string; readonly kind: 'fixed'; readonly vertexId: string; readonly x?: number; readonly y?: number }
  | { readonly id?: string; readonly kind: 'coincident'; readonly aVertexId: string; readonly bVertexId: string }
  | { readonly id?: string; readonly kind: 'horizontal'; readonly segmentId?: string; readonly aVertexId?: string; readonly bVertexId?: string }
  | { readonly id?: string; readonly kind: 'vertical'; readonly segmentId?: string; readonly aVertexId?: string; readonly bVertexId?: string }
  | { readonly id?: string; readonly kind: 'distance'; readonly aVertexId: string; readonly bVertexId: string; readonly value: number }
  | { readonly id?: string; readonly kind: 'length'; readonly segmentId: string; readonly value: number }
  | { readonly id?: string; readonly kind: 'equal_length'; readonly segmentAId: string; readonly segmentBId: string }
  | { readonly id?: string; readonly kind: 'parallel'; readonly segmentAId: string; readonly segmentBId: string }
  | { readonly id?: string; readonly kind: 'perpendicular'; readonly segmentAId: string; readonly segmentBId: string }
  | { readonly id?: string; readonly kind: 'angle'; readonly segmentAId: string; readonly segmentBId: string; readonly value: number }
  | { readonly id?: string; readonly kind: 'radius'; readonly segmentId: string; readonly value: number }
  | { readonly id?: string; readonly kind: 'tangent'; readonly segmentAId: string; readonly segmentBId: string }
  | { readonly id?: string; readonly kind: 'midpoint'; readonly vertexId: string; readonly segmentId: string }
  | { readonly id?: string; readonly kind: 'point_on_line'; readonly vertexId: string; readonly segmentId: string }
  | { readonly id?: string; readonly kind: 'symmetric'; readonly aVertexId: string; readonly bVertexId: string; readonly axisSegmentId: string };

export interface SketchGraphState {
  readonly vertices: readonly VectorNetworkVertex[];
  readonly edges: readonly VectorNetworkEdge[];
  readonly constraints: readonly SketchGraphConstraint[];
  readonly regionBindings: readonly VectorNetworkRegionBinding[];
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
  | 'ZERO_LENGTH_SEGMENT'
  | 'FIXED_VERTEX'
  | 'UNSUPPORTED_CONSTRAINT_TARGET'
  | 'NOT_A_DIMENSION'
  | 'REGION_NOT_FOUND'
  | 'SOLVER_CONFLICT';

export interface SketchGraphOpResult {
  readonly opIndex: number;
  readonly opType: SketchGraphOp['type'];
  readonly ok: boolean;
  readonly stage: SketchGraphValidationStage;
  readonly code?: SketchGraphOpErrorCode;
  readonly entityIds: readonly string[];
  readonly createdIds?: readonly string[];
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
  | 'EXTRUDE_INVALID'
  | 'ZERO_LENGTH_SEGMENT'
  | 'DUPLICATE_SEGMENT'
  | 'REDUNDANT_CONSTRAINT'
  | 'OVERCONSTRAINED'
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
  return {
    vertices: [...input.vertices],
    edges: [...input.edges],
    constraints: [...rawConstraints],
    regionBindings: [...(input.regionBindings ?? [])],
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
  };
}

function constraintEntityIds(c: SketchGraphConstraint): string[] {
  const ids: string[] = [c.id];
  switch (c.kind) {
    case 'fixed':
      ids.push(c.vertexId);
      break;
    case 'coincident':
    case 'distance':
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
      ids.push(c.segmentId);
      break;
    case 'equal_length':
    case 'parallel':
    case 'perpendicular':
    case 'angle':
    case 'tangent':
      ids.push(c.segmentAId, c.segmentBId);
      break;
    case 'midpoint':
    case 'point_on_line':
      ids.push(c.vertexId, c.segmentId);
      break;
    case 'symmetric':
      ids.push(c.aVertexId, c.bVertexId, c.axisSegmentId);
      break;
  }
  return ids;
}

function constraintReferencesSegment(c: SketchGraphConstraint, segmentId: string): boolean {
  switch (c.kind) {
    case 'horizontal':
    case 'vertical':
      return c.segmentId === segmentId;
    case 'length':
    case 'radius':
    case 'midpoint':
    case 'point_on_line':
      return c.segmentId === segmentId;
    case 'equal_length':
    case 'parallel':
    case 'perpendicular':
    case 'angle':
    case 'tangent':
      return c.segmentAId === segmentId || c.segmentBId === segmentId;
    case 'symmetric':
      return c.axisSegmentId === segmentId;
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
    case 'symmetric':
      return c.aVertexId === vertexId || c.bVertexId === vertexId;
    case 'horizontal':
    case 'vertical':
      return c.aVertexId === vertexId || c.bVertexId === vertexId;
    case 'midpoint':
    case 'point_on_line':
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

function arcBulgeFromSolvedCenter(a: P2, b: P2, center: P2, prevSign: number): number {
  const a0 = Math.atan2(a[1] - center[1], a[0] - center[0]);
  const a1 = Math.atan2(b[1] - center[1], b[0] - center[0]);
  let sweep = a1 - a0;
  if (prevSign >= 0) {
    while (sweep < 0) sweep += 2 * Math.PI;
    while (sweep > 2 * Math.PI) sweep -= 2 * Math.PI;
  } else {
    while (sweep > 0) sweep -= 2 * Math.PI;
    while (sweep < -2 * Math.PI) sweep += 2 * Math.PI;
  }
  return Math.tan(sweep / 4);
}

function buildGcsFromSketchGraph(
  state: SketchGraphState,
): {
  readonly gcsSketch: GcsSketch2;
  readonly arcCenterByEdge: ReadonlyMap<string, { readonly centerPointId: string; readonly prevSign: number }>;
  readonly bezierControlIdsByEdge: ReadonlyMap<string, readonly [string, string]>;
  readonly gcsConstraintToUserId: ReadonlyMap<string, string>;
} {
  const vMap = new Map(state.vertices.map(v => [v.id, v]));
  const eMap = new Map(state.edges.map(e => [e.id, e]));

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

  // Helper to ensure a virtual line exists for vertex-pair horizontal/vertical constraints.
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

  const gcsConstraints: GcsConstraint2[] = [];
  const gcsConstraintToUserId = new Map<string, string>();
  const pushConstraint = (c: GcsConstraint2, userId: string): void => {
    gcsConstraints.push(c);
    gcsConstraintToUserId.set(c.id, userId);
  };

  for (const c of state.constraints) {
    switch (c.kind) {
      case 'fixed': {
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
      case 'distance':
        pushConstraint({ id: c.id, kind: 'distance', pointA: c.aVertexId, pointB: c.bVertexId, value: c.value }, c.id);
        break;
      case 'length':
        if (lineByEdgeId.has(c.segmentId)) {
          pushConstraint({ id: c.id, kind: 'length', lineId: c.segmentId, value: c.value }, c.id);
        }
        break;
      case 'equal_length':
        if (lineByEdgeId.has(c.segmentAId) && lineByEdgeId.has(c.segmentBId)) {
          pushConstraint({ id: c.id, kind: 'equal-length', lineA: c.segmentAId, lineB: c.segmentBId }, c.id);
        }
        break;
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
          pushConstraint(
            { id: c.id, kind: 'angle', lineA: c.segmentAId, lineB: c.segmentBId, value: (c.value * Math.PI) / 180 },
            c.id,
          );
        }
        break;
      case 'radius':
        if (arcCenterByEdge.has(c.segmentId)) {
          pushConstraint({ id: c.id, kind: 'arc-radius', arcId: c.segmentId, value: c.value }, c.id);
        }
        break;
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
        if (aIsLine && bIsArc) {
          pushConstraint({ id: c.id, kind: 'tangent-line-arc', lineId: ea.id, arcId: eb.id }, c.id);
        } else if (bIsLine && aIsArc) {
          pushConstraint({ id: c.id, kind: 'tangent-line-arc', lineId: eb.id, arcId: ea.id }, c.id);
        } else if (aIsArc && bIsArc) {
          pushConstraint({ id: c.id, kind: 'tangent-arc-arc', arcA: ea.id, arcB: eb.id }, c.id);
        } else if (aIsLine && bIsSpline) {
          const sharedStart = eb.startVertexId === ea.startVertexId || eb.startVertexId === ea.endVertexId;
          pushConstraint({ id: c.id, kind: 'tangent-line-spline', lineId: ea.id, splineId: eb.id, end: sharedStart ? 'start' : 'end' }, c.id);
        } else if (bIsLine && aIsSpline) {
          const sharedStart = ea.startVertexId === eb.startVertexId || ea.startVertexId === eb.endVertexId;
          pushConstraint({ id: c.id, kind: 'tangent-line-spline', lineId: eb.id, splineId: ea.id, end: sharedStart ? 'start' : 'end' }, c.id);
        } else if (aIsSpline && bIsSpline) {
          const endA = ea.endVertexId === eb.startVertexId || ea.endVertexId === eb.endVertexId ? 'end' : 'start';
          const endB = eb.startVertexId === ea.startVertexId || eb.startVertexId === ea.endVertexId ? 'start' : 'end';
          pushConstraint({ id: c.id, kind: 'tangent-spline-spline', splineA: ea.id, endA, splineB: eb.id, endB }, c.id);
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
      case 'symmetric':
        if (lineByEdgeId.has(c.axisSegmentId)) {
          pushConstraint({ id: c.id, kind: 'symmetric', pointA: c.aVertexId, pointB: c.bVertexId, axisLineId: c.axisSegmentId }, c.id);
        }
        break;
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

  // If no constraints are present, every non-fixed vertex contributes 2 DOF and state is trivially solved.
  if (state.constraints.length === 0) {
    let freeDof = 0;
    for (const v of state.vertices) if (!v.fixed) freeDof += 2;
    return {
      sketch: state,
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

  const { gcsSketch, arcCenterByEdge, bezierControlIdsByEdge, gcsConstraintToUserId } = buildGcsFromSketchGraph(state);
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

  // Compute accurate DOF on user vertices.
  let dof = gcs.dof;
  try {
    const nullspace = analyzeGcsDofNullspace(gcsSketch);
    dof = Math.max(0, nullspace.dof);
  } catch {
    dof = Math.max(0, gcs.dof);
  }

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

  return {
    sketch: { ...state, vertices: nextVertices, edges: nextEdges },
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
  readonly code?: SketchGraphOpErrorCode;
  readonly message: string;
}

function validateConstraintPreconditions(
  state: SketchGraphState,
  c: SketchGraphConstraint,
): { readonly ok: true } | { readonly ok: false; readonly code: SketchGraphOpErrorCode; readonly entityIds: readonly string[]; readonly message: string } {
  const vMap = new Map(state.vertices.map(v => [v.id, v]));
  const eMap = new Map(state.edges.map(e => [e.id, e]));
  const requireVertex = (id: string | undefined): string | null => (id && vMap.has(id) ? null : (id ?? 'missing'));
  const requireEdge = (id: string | undefined): string | null => (id && eMap.has(id) ? null : (id ?? 'missing'));

  switch (c.kind) {
    case 'fixed': {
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
    case 'distance': {
      for (const vid of [c.aVertexId, c.bVertexId]) {
        const m = requireVertex(vid);
        if (m) return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [m], message: `Unknown vertex '${m}' for distance constraint.` };
      }
      if (c.aVertexId === c.bVertexId) {
        return { ok: false, code: 'INVALID_PARAMETER', entityIds: [c.aVertexId], message: 'Distance constraint requires two distinct vertices.' };
      }
      if (!isFiniteNum(c.value) || c.value <= 0) {
        return { ok: false, code: 'INVALID_PARAMETER', entityIds: [c.id], message: `Distance value must be > 0 (got ${c.value}).` };
      }
      return { ok: true };
    }
    case 'length': {
      const m = requireEdge(c.segmentId);
      if (m) return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [m], message: `Unknown segment '${m}' for length constraint.` };
      if (eMap.get(c.segmentId)!.kind !== 'line') {
        return { ok: false, code: 'UNSUPPORTED_CONSTRAINT_TARGET', entityIds: [c.segmentId], message: 'Length constraint requires a line segment.' };
      }
      if (!isFiniteNum(c.value) || c.value <= 0) {
        return { ok: false, code: 'INVALID_PARAMETER', entityIds: [c.id], message: `Length value must be > 0 (got ${c.value}).` };
      }
      return { ok: true };
    }
    case 'radius': {
      const m = requireEdge(c.segmentId);
      if (m) return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [m], message: `Unknown segment '${m}' for radius constraint.` };
      const e = eMap.get(c.segmentId)!;
      if (e.kind !== 'arc' || Math.abs(e.bulge ?? 0) <= 1e-9) {
        return { ok: false, code: 'UNSUPPORTED_CONSTRAINT_TARGET', entityIds: [c.segmentId], message: 'Radius constraint requires a curved arc segment.' };
      }
      if (!isFiniteNum(c.value) || c.value <= 0) {
        return { ok: false, code: 'INVALID_PARAMETER', entityIds: [c.id], message: `Radius value must be > 0 (got ${c.value}).` };
      }
      return { ok: true };
    }
    case 'equal_length':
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
      if (c.kind === 'angle' && (!isFiniteNum(c.value) || Math.abs(c.value) >= 360)) {
        return { ok: false, code: 'INVALID_PARAMETER', entityIds: [c.id], message: `Angle value must be finite in (-360, 360) deg (got ${c.value}).` };
      }
      return { ok: true };
    }
    case 'tangent': {
      for (const sid of [c.segmentAId, c.segmentBId]) {
        const m = requireEdge(sid);
        if (m) return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [m], message: `Unknown segment '${m}' for tangent constraint.` };
      }
      if (c.segmentAId === c.segmentBId) {
        return { ok: false, code: 'INVALID_PARAMETER', entityIds: [c.segmentAId], message: 'Tangent constraint requires two distinct segments.' };
      }
      const ea = eMap.get(c.segmentAId)!;
      const eb = eMap.get(c.segmentBId)!;
      if (ea.kind === 'line' && eb.kind === 'line') {
        return { ok: false, code: 'UNSUPPORTED_CONSTRAINT_TARGET', entityIds: [ea.id, eb.id], message: 'Tangent constraint requires at least one arc or bezier segment.' };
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
      for (const vid of [c.aVertexId, c.bVertexId]) {
        const mv = requireVertex(vid);
        if (mv) return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [mv], message: `Unknown vertex '${mv}' for symmetric constraint.` };
      }
      const me = requireEdge(c.axisSegmentId);
      if (me) return { ok: false, code: 'ENTITY_NOT_FOUND', entityIds: [me], message: `Unknown axis segment '${me}' for symmetric constraint.` };
      if (eMap.get(c.axisSegmentId)!.kind !== 'line') {
        return { ok: false, code: 'UNSUPPORTED_CONSTRAINT_TARGET', entityIds: [c.axisSegmentId], message: 'Symmetric axis must be a line segment.' };
      }
      return { ok: true };
    }
  }
}

function applySingleOpStage1(
  state: SketchGraphState,
  op: SketchGraphOp,
  regionToleranceMm?: number,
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
        if (e.id === splitRes.firstEdgeId) return { ...e, id: firstId };
        if (e.id === splitRes.secondEdgeId) return { ...e, id: secondId };
        return e;
      });
      // Drop constraints that directly referenced the replaced parent segment (their IDs appear in diff.removedConstraints).
      const nextConstraints = state.constraints.filter(c => !constraintReferencesSegment(c, op.segmentId));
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
      const fullConstraint = { ...raw, id: cid } as SketchGraphConstraint;
      const check = validateConstraintPreconditions(state, fullConstraint);
      if (!check.ok) {
        return { ok: false, state, entityIds: check.entityIds, code: check.code, message: check.message };
      }
      return {
        ok: true,
        state: { ...state, constraints: [...state.constraints, fullConstraint] },
        entityIds: constraintEntityIds(fullConstraint),
        createdIds: [cid],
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
      if (existing.kind !== 'distance' && existing.kind !== 'length' && existing.kind !== 'radius' && existing.kind !== 'angle') {
        return {
          ok: false,
          state,
          entityIds: [op.constraintId],
          code: 'NOT_A_DIMENSION',
          message: `Constraint '${op.constraintId}' (${existing.kind}) is not a driving dimension.`,
        };
      }
      if (!isFiniteNum(op.value) || (existing.kind !== 'angle' && op.value <= 0) || (existing.kind === 'angle' && Math.abs(op.value) >= 360)) {
        return { ok: false, state, entityIds: [op.constraintId], code: 'INVALID_PARAMETER', message: `Invalid dimension value ${op.value} for ${existing.kind} constraint '${op.constraintId}'.` };
      }
      const nextConstraints = state.constraints.map(c => (c.id === op.constraintId ? { ...c, value: op.value } : c));
      return {
        ok: true,
        state: { ...state, constraints: nextConstraints },
        entityIds: constraintEntityIds(existing),
        message: `Updated ${existing.kind} dimension ${op.constraintId} from ${existing.value} to ${op.value}.`,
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
    if ((c.kind === 'distance' || c.kind === 'length' || c.kind === 'radius' || c.kind === 'angle')
      && (prev.kind === 'distance' || prev.kind === 'length' || prev.kind === 'radius' || prev.kind === 'angle')) {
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

  const initialState = toSketchGraphState(inputSketch);
  const initialDetected = detectVectorNetworkRegions(asVectorNetwork(initialState), regionToleranceMm);
  const initialRegionIds = initialDetected.map(r => r.id);
  const initialRegionCentroidById = new Map(initialDetected.map(r => [r.id, r.centroid]));

  let current = initialState;
  const opResults: SketchGraphOpResult[] = [];
  const conflicts: SketchGraphConflict[] = [];
  let appliedCount = 0;
  let rolledBackCount = 0;

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    const snapshot = current;
    const step = applySingleOpStage1(current, op, regionToleranceMm);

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
        break;
      }
      current = snapshot;
      continue;
    }

    // Solve immediately after constraint/dimension/move ops to detect Stage 2 conflicts per-op!
    const needsSolveCheck =
      op.type === 'add_constraint'
      || op.type === 'remove_constraint'
      || op.type === 'set_dimension'
      || op.type === 'move_point';

    if (needsSolveCheck && step.state.constraints.length > 0) {
      const solveCheck = solveSketchGraphWithGcs(step.state, step.dragTarget ? [step.dragTarget] : undefined);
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
            message: conflictMsg,
          });
          current = snapshot;
          if (!partialRollback) {
            current = initialState;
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
  const finalSolve = solveSketchGraphWithGcs(current);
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

  // Stage 3: Region extraction & topology diagnostics.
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

  const warnings: SketchGraphWarning[] = detectStage3TopologyWarnings(finalSketch, microGapThresholdMm);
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

  const stage1SyntaxOk = opResults.every(r => r.ok || r.stage !== 1);
  const stage2SolverOk = finalSolve.solved && conflicts.every(c => c.rolledBack);
  const stage3RegionsOk =
    regions.every(r => r.area > 0)
    && !warnings.some(w => w.stage === 3 && (w.code === 'SELF_INTERSECTION' || w.code === 'OPEN_ENDPOINT' || w.code === 'MICRO_GAP'));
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
