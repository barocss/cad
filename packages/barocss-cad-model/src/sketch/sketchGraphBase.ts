import { arcOf, type P2 } from './profile';
import { createVectorNetwork, type VectorNetwork } from './vectorNetwork';
import type { SketchGraphConstraint, SketchGraphDimensionConstraint, SketchGraphState, SketchGraphMeasuredDimension } from './sketchGraphTypes';

// ---- Constants & Helpers ------------------------------------------------------------------------------

export const GEOM_EPS = 1e-6;
export const ZERO_LEN_EPS = 1e-4;
export const MOVE_DIFF_EPS = 1e-6;
export const DEFAULT_MICRO_GAP_MM = 2.0;

export function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function isFiniteP2(p: unknown): p is P2 {
  return Array.isArray(p) && p.length === 2 && isFiniteNum(p[0]) && isFiniteNum(p[1]);
}

export function dist2(a: P2, b: P2): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

// 5-point Gauss-Legendre nodes and weights on [-1, 1] for exact cubic Bézier arc-length quadrature.
const GL5_NODES: readonly number[] = [
  -0.906179845938664,
  -0.5384693101056831,
  0,
  0.5384693101056831,
  0.906179845938664,
];
const GL5_WEIGHTS: readonly number[] = [
  0.2369268850561891,
  0.4786286704993665,
  0.5688888888888889,
  0.4786286704993665,
  0.2369268850561891,
];

function cubicBezierArcLength2D(p0: P2, c1: P2, c2: P2, p3: P2, subIntervals = 8): number {
  let total = 0;
  const h = 1 / subIntervals;
  for (let s = 0; s < subIntervals; s++) {
    const tLo = s * h;
    const half = h * 0.5;
    const mid = tLo + half;
    let segSum = 0;
    for (let k = 0; k < 5; k++) {
      const t = mid + half * GL5_NODES[k];
      const mt = 1 - t;
      const a0 = 3 * mt * mt;
      const a1 = 6 * mt * t;
      const a2 = 3 * t * t;
      const dx = a0 * (c1[0] - p0[0]) + a1 * (c2[0] - c1[0]) + a2 * (p3[0] - c2[0]);
      const dy = a0 * (c1[1] - p0[1]) + a1 * (c2[1] - c1[1]) + a2 * (p3[1] - c2[1]);
      segSum += GL5_WEIGHTS[k] * Math.hypot(dx, dy);
    }
    total += segSum * half;
  }
  return total;
}

export function nextUniqueId(prefix: string, existingIds: ReadonlySet<string>): string {
  let n = existingIds.size;
  while (existingIds.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

export function asVectorNetwork(state: SketchGraphState): VectorNetwork {
  return {
    vertices: state.vertices,
    edges: state.edges,
    regionBindings: state.regionBindings,
  };
}

export function toSketchGraphState(input: SketchGraphState | VectorNetwork): SketchGraphState {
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
      if (!a || !b) return null;
      const p0: P2 = [a.x, a.y];
      const p3: P2 = [b.x, b.y];
      if (!isFiniteP2(p0) || !isFiniteP2(p3)) return null;
      if (e.kind === 'arc') {
        if (e.bulge !== undefined && !isFiniteNum(e.bulge)) return null;
        const bulge = e.bulge ?? 0;
        if (Math.abs(bulge) > 1e-9) {
          const arc = arcOf(p0, p3, bulge);
          if (!Number.isFinite(arc.radius) || !Number.isFinite(arc.sweep)) return null;
          return arc.radius * Math.abs(arc.sweep);
        }
      }
      if (e.kind === 'bezier') {
        const cp1: P2 = e.cp1 ?? [p0[0] + (p3[0] - p0[0]) / 3, p0[1] + (p3[1] - p0[1]) / 3];
        const cp2: P2 = e.cp2 ?? [p0[0] + (2 * (p3[0] - p0[0])) / 3, p0[1] + (2 * (p3[1] - p0[1])) / 3];
        if (!isFiniteP2(cp1) || !isFiniteP2(cp2)) return null;
        const arcLen = cubicBezierArcLength2D(p0, cp1, cp2, p3);
        return Number.isFinite(arcLen) ? arcLen : null;
      }
      return dist2(p0, p3);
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

export function syncDrivenDimensionValues(state: SketchGraphState): SketchGraphState {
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

export function constraintEntityIds(c: SketchGraphConstraint): string[] {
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

export function constraintReferencesSegment(c: SketchGraphConstraint, segmentId: string): boolean {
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

export function constraintReferencesVertex(c: SketchGraphConstraint, vertexId: string): boolean {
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
