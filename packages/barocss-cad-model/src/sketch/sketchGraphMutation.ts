import type { GcsDragTarget2 } from '@barocss/cad-solver/sketch';
import type { P2 } from './profile';
import { evaluateSketchDimensionExpression } from './sketchGraphSolverExtras';
import { addNetworkEdge, addNetworkVertex, deleteNetworkEdge, detectVectorNetworkRegions, setNetworkRegionBinding, splitNetworkEdge, type RegionFeatureRole, type VectorNetworkEdgeKind } from './vectorNetwork';
import type { SketchGraphConstraint, SketchGraphDimensionConstraint, SketchGraphState, SketchGraphOp, SketchGraphOpErrorCode, SketchGraphMigratedDimension, SketchGraphDiff } from './sketchGraphTypes';
import { GEOM_EPS, MOVE_DIFF_EPS, isFiniteNum, isFiniteP2, dist2, nextUniqueId, asVectorNetwork, isDimensionConstraint, measureSketchGraphDimensionValue, constraintEntityIds, constraintReferencesSegment, constraintReferencesVertex } from './sketchGraphBase';
import { resolveConstraintNumericValue } from './sketchGraphGcsSolver';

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

export function applySingleOpStage1(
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
      if (!isFiniteP2([va.x, va.y]) || !isFiniteP2([vb.x, vb.y])) {
        return {
          ok: false,
          state,
          entityIds: [op.startVertexId, op.endVertexId],
          code: 'INVALID_COORDINATE',
          message: `Segment endpoints '${op.startVertexId}' and '${op.endVertexId}' must have finite coordinates.`,
        };
      }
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

export function buildSketchGraphDiff(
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
