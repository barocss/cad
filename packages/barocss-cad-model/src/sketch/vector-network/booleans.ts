// Vector Network Planar Graph Engine (#3513) — 2D Sketch Booleans & Region Feature Planning.
import {
  extractMinimalCurveRegions,
  locateInRegion,
  mergeCurveRegions,
  regionMoments,
  restrictNurbs2Interval,
  reverseNurbs2,
  segAt,
  segEnd,
  segStart,
  type CurveRegion2,
  type CurveSegment2,
} from '@barocss/cad';
import {
  buildDetectedRegionsFromCurveRegions,
  curveRegionsToSketchNode,
  sketchShapesToCurveSegments,
  type DetectedSketchRegion,
} from '../autoRegions';
import { nurbsSegmentToCubicBezier } from '../bezier';
import type { P2 } from '../profile';
import type {
  RegionFeaturePlan,
  RegionFeaturePlanEntry,
  SketchBooleanGroup,
  SketchBooleanOp,
  SketchBooleanOperand,
  SketchBooleanResult,
  VectorNetwork,
  VectorNetworkEdge,
  VectorNetworkRegionBinding,
  VectorNetworkVertex,
} from './types';
import { vn_findOrCreateWeldedVertex } from './geometry';
import { detectVectorNetworkRegions, vectorNetworkToCurveSegments } from './core';

/** Default minimum region area (mm²) retained by 2D Sketch Booleans; smaller numerical slivers are discarded. */
export const MIN_BOOLEAN_SLIVER_AREA_MM2 = 0.05;

function vn_operandToCurveRegions(
  operand: SketchBooleanOperand,
  tolerance?: number,
): readonly CurveRegion2[] {
  if (operand.kind === 'regions') return operand.regions;
  const segments = operand.kind === 'shapes'
    ? sketchShapesToCurveSegments(operand.shapes)
    : vectorNetworkToCurveSegments(operand.network);
  if (segments.length === 0) return [];
  const elementary = extractMinimalCurveRegions(segments, tolerance);
  if (elementary.length <= 1) return elementary;
  return mergeCurveRegions(elementary, tolerance);
}

function vn_pointInsideAnyRegion(
  point: P2,
  regions: readonly CurveRegion2[],
  tolerance: number,
): boolean {
  for (let i = 0; i < regions.length; i++) {
    if (locateInRegion(point, regions[i], tolerance) === 'in') return true;
  }
  return false;
}

function vn_collectRegionSegments(regions: readonly CurveRegion2[], out: CurveSegment2[]): void {
  for (let i = 0; i < regions.length; i++) {
    const r = regions[i];
    for (let j = 0; j < r.outer.length; j++) out.push(r.outer[j]);
    for (let h = 0; h < r.holes.length; h++) {
      const ring = r.holes[h];
      for (let j = 0; j < ring.length; j++) out.push(ring[j]);
    }
  }
}

function vn_matchesBooleanRule(
  op: SketchBooleanOp,
  inMask: readonly boolean[],
): boolean {
  let count = 0;
  for (let i = 0; i < inMask.length; i++) if (inMask[i]) count++;
  if (op === 'union') return count >= 1;
  if (op === 'intersect') return count === inMask.length;
  if (op === 'exclude') return count % 2 === 1;
  // subtract: inside operand[0] and outside operands[1..N-1]
  return Boolean(inMask[0]) && count === 1;
}

function vn_fitCubicBezierToCurveSegment(seg: CurveSegment2): { readonly cp1: P2; readonly cp2: P2 } {
  if (seg.kind === 'curve' && seg.nurbs) {
    const forward = seg.t1 >= seg.t0;
    const uLo = forward ? seg.t0 : seg.t1;
    const uHi = forward ? seg.t1 : seg.t0;
    const chunks = restrictNurbs2Interval(seg.nurbs, uLo, uHi, 16);
    if (chunks.length === 1) {
      const directed = forward ? chunks[0] : reverseNurbs2(chunks[0]);
      const exact = nurbsSegmentToCubicBezier(directed);
      if (exact) return exact;
    }
  }
  const p0 = segStart(seg);
  const p3 = segEnd(seg);
  const q1 = segAt(seg, 1 / 3);
  const q2 = segAt(seg, 2 / 3);
  // Exact cubic interpolation through B(0)=p0, B(1/3)=q1, B(2/3)=q2, B(1)=p3:
  // P1 = (-5*P0 + 18*Q1 - 9*Q2 + 2*P3) / 6
  // P2 = (2*P0 - 9*Q1 + 18*Q2 - 5*P3) / 6
  const cp1: P2 = [
    (-5 * p0[0] + 18 * q1[0] - 9 * q2[0] + 2 * p3[0]) / 6,
    (-5 * p0[1] + 18 * q1[1] - 9 * q2[1] + 2 * p3[1]) / 6,
  ];
  const cp2: P2 = [
    (2 * p0[0] - 9 * q1[0] + 18 * q2[0] - 5 * p3[0]) / 6,
    (2 * p0[1] - 9 * q1[1] + 18 * q2[1] - 5 * p3[1]) / 6,
  ];
  return { cp1, cp2 };
}

function vn_appendRingToNetwork(
  ring: readonly CurveSegment2[],
  vertices: VectorNetworkVertex[],
  edges: VectorNetworkEdge[],
  weldTol: number,
): void {
  for (let i = 0; i < ring.length; i++) {
    const seg = ring[i];
    const sPt = segStart(seg);
    const ePt = segEnd(seg);
    const startVertexId = vn_findOrCreateWeldedVertex(vertices, sPt, weldTol);
    const endVertexId = vn_findOrCreateWeldedVertex(vertices, ePt, weldTol);
    if (startVertexId === endVertexId && seg.kind === 'line') continue;
    const id = `e${edges.length + 1}`;
    if (seg.kind === 'line') {
      edges.push({ id, startVertexId, endVertexId, kind: 'line' });
    } else if (seg.kind === 'arc') {
      // Split near-full arcs into two half-arcs so startVertexId !== endVertexId.
      if (Math.abs(seg.sweep) >= Math.PI * 1.99) {
        const midPt = segAt(seg, 0.5);
        const midId = vn_findOrCreateWeldedVertex(vertices, midPt, weldTol);
        const halfBulge = Math.tan(seg.sweep / 8);
        edges.push({ id, startVertexId, endVertexId: midId, kind: 'arc', bulge: halfBulge });
        edges.push({ id: `e${edges.length + 1}`, startVertexId: midId, endVertexId, kind: 'arc', bulge: halfBulge });
      } else {
        edges.push({ id, startVertexId, endVertexId, kind: 'arc', bulge: Math.tan(seg.sweep / 4) });
      }
    } else {
      const { cp1, cp2 } = vn_fitCubicBezierToCurveSegment(seg);
      edges.push({ id, startVertexId, endVertexId, kind: 'bezier', cp1, cp2 });
    }
  }
}

/**
 * Evaluates an exact 2D Sketch Boolean (`union`, `subtract`, `intersect`, `exclude`) across 2+
 * closed sketch operands (SketchShape[], VectorNetwork, or CurveRegion2[]) using the planar curve
 * arrangement elementary-region classifier + `mergeCurveRegions` boundary dissolution, filtering
 * out numerical slivers smaller than `minRegionAreaMm2` (default: `0.05 mm²`).
 */
export function evaluateSketchBoolean2D(
  operands: readonly SketchBooleanOperand[],
  operation: SketchBooleanOp,
  tolerance?: number,
  minRegionAreaMm2 = MIN_BOOLEAN_SLIVER_AREA_MM2,
): SketchBooleanResult {
  if (operands.length === 0) {
    return { operation, regions: [], elementaryRegions: [], selectedElementaryIds: [], area: 0, node: null };
  }

  const operandRegions: (readonly CurveRegion2[])[] = [];
  const allSegments: CurveSegment2[] = [];
  for (let i = 0; i < operands.length; i++) {
    const regs = vn_operandToCurveRegions(operands[i], tolerance);
    operandRegions.push(regs);
    vn_collectRegionSegments(regs, allSegments);
  }

  if (allSegments.length === 0) {
    return { operation, regions: [], elementaryRegions: [], selectedElementaryIds: [], area: 0, node: null };
  }

  const rawElementary = extractMinimalCurveRegions(allSegments, tolerance);
  const elementaryRegions = buildDetectedRegionsFromCurveRegions(rawElementary);
  const hitTol = tolerance ?? 1e-6;

  const selectedCurveRegions: CurveRegion2[] = [];
  const selectedElementaryIds: string[] = [];

  for (let i = 0; i < elementaryRegions.length; i++) {
    const elem = elementaryRegions[i];
    const inMask: boolean[] = [];
    for (let k = 0; k < operandRegions.length; k++) {
      inMask.push(vn_pointInsideAnyRegion(elem.interiorPoint, operandRegions[k], hitTol));
    }
    if (vn_matchesBooleanRule(operation, inMask)) {
      selectedCurveRegions.push(elem.curveRegion);
      selectedElementaryIds.push(elem.id);
    }
  }

  if (selectedCurveRegions.length === 0) {
    return {
      operation,
      regions: [],
      elementaryRegions,
      selectedElementaryIds: [],
      area: 0,
      node: null,
    };
  }

  const merged = mergeCurveRegions(selectedCurveRegions, tolerance);
  const allDetected = buildDetectedRegionsFromCurveRegions(merged);
  const sliverFloor = Math.max(0, minRegionAreaMm2);
  const regions = sliverFloor > 0 ? allDetected.filter(r => Math.abs(r.area) >= sliverFloor) : allDetected;
  if (regions.length === 0) {
    return {
      operation,
      regions: [],
      elementaryRegions,
      selectedElementaryIds: [],
      area: 0,
      node: null,
    };
  }
  const keptMerged = regions.map(r => r.curveRegion);
  let area = 0;
  for (let i = 0; i < regions.length; i++) area += regions[i].area;
  const node = curveRegionsToSketchNode(keptMerged);

  return {
    operation,
    regions,
    elementaryRegions,
    selectedElementaryIds,
    area,
    node,
  };
}

/** Creates a non-destructive Live 2D Boolean Group keeping operands editable. */
export function createSketchBooleanGroup(
  id: string,
  operation: SketchBooleanOp,
  operands: readonly SketchBooleanOperand[],
): SketchBooleanGroup {
  return { id, operation, operands: [...operands] };
}

/** Non-destructively updates one operand inside a Live 2D Boolean Group. */
export function updateSketchBooleanOperand(
  group: SketchBooleanGroup,
  operandId: string,
  updater: (operand: SketchBooleanOperand) => SketchBooleanOperand,
): SketchBooleanGroup {
  return {
    ...group,
    operands: group.operands.map(op => (op.id === operandId ? updater(op) : op)),
  };
}

/** Evaluates a Live 2D Boolean Group in real time without mutating any operand. */
export function evaluateSketchBooleanGroup(
  group: SketchBooleanGroup,
  tolerance?: number,
): SketchBooleanResult {
  return evaluateSketchBoolean2D(group.operands, group.operation, tolerance);
}

/**
 * Converts merged `CurveRegion2[]` into a single clean, welded outer/hole `VectorNetwork`
 * ready for uniform Offset or per-vertex `cornerRadius` filleting.
 */
export function flattenCurveRegionsToVectorNetwork(
  regions: readonly CurveRegion2[],
  weldTolerance = 1e-5,
): VectorNetwork {
  const vertices: VectorNetworkVertex[] = [];
  const edges: VectorNetworkEdge[] = [];
  for (let i = 0; i < regions.length; i++) {
    const r = regions[i];
    vn_appendRingToNetwork(r.outer, vertices, edges, weldTolerance);
    for (let h = 0; h < r.holes.length; h++) {
      vn_appendRingToNetwork(r.holes[h], vertices, edges, weldTolerance);
    }
  }
  return { vertices, edges };
}

/**
 * Destructive `Flatten` 2D Boolean: collapses a Live 2D Boolean Group into a single clean
 * outer/hole `VectorNetwork` with zero internal dividing seams.
 */
export function flattenSketchBooleanGroup(
  group: SketchBooleanGroup,
  tolerance?: number,
): { readonly network: VectorNetwork; readonly evaluated: SketchBooleanResult } {
  const evaluated = evaluateSketchBooleanGroup(group, tolerance);
  const network = flattenCurveRegionsToVectorNetwork(
    evaluated.regions.map(r => r.curveRegion),
    tolerance ?? 1e-5,
  );
  return { network, evaluated };
}

/** Sets or updates the independent feature binding (`active` / `hole` / `inactive`, depth, op) for a region ID. */
export function setNetworkRegionBinding(
  net: VectorNetwork,
  binding: VectorNetworkRegionBinding,
): VectorNetwork {
  const existing = net.regionBindings ?? [];
  const idx = existing.findIndex(b => b.regionId === binding.regionId);
  const nextBindings = idx >= 0
    ? [...existing.slice(0, idx), binding, ...existing.slice(idx + 1)]
    : [...existing, binding];
  return { ...net, regionBindings: nextBindings };
}

/**
 * Builds an independent per-region extrusion/cut feature plan from a single Vector Network sketch:
 * - Each `active` region emits its own `SketchNode` and independent depth/operation/direction.
 * - Any region marked `hole` is excluded from extrusion (and subtracted if enclosed by an active region).
 * - Regions marked `inactive` are skipped without altering the underlying Vector Network.
 */
export function buildRegionFeaturePlan(
  net: VectorNetwork,
  tolerance?: number,
): RegionFeaturePlan {
  const detectedRegions = detectVectorNetworkRegions(net, tolerance);
  const bindingMap = new Map<string, VectorNetworkRegionBinding>();
  for (const b of net.regionBindings ?? []) bindingMap.set(b.regionId, b);

  const holeRegions: DetectedSketchRegion[] = [];
  const holeRegionIds: string[] = [];
  const inactiveRegionIds: string[] = [];
  const activeRegions: { readonly region: DetectedSketchRegion; readonly binding: VectorNetworkRegionBinding }[] = [];

  for (let i = 0; i < detectedRegions.length; i++) {
    const r = detectedRegions[i];
    const b: VectorNetworkRegionBinding = bindingMap.get(r.id) ?? {
      regionId: r.id,
      role: 'active',
      operation: 'extrude',
      depth: 10,
      direction: 'positive',
    };
    if (b.role === 'hole') {
      holeRegions.push(r);
      holeRegionIds.push(r.id);
    } else if (b.role === 'inactive') {
      inactiveRegionIds.push(r.id);
    } else {
      activeRegions.push({ region: r, binding: b });
    }
  }

  const hitTol = tolerance ?? 1e-6;
  const entries: RegionFeaturePlanEntry[] = [];
  for (let i = 0; i < activeRegions.length; i++) {
    const { region, binding } = activeRegions[i];
    // Find any hole regions strictly enclosed by this active region.
    const nestedHoleIds: string[] = [];
    const nestedHoles: CurveRegion2[] = [];
    for (let h = 0; h < holeRegions.length; h++) {
      const hr = holeRegions[h];
      if (locateInRegion(hr.interiorPoint, region.curveRegion, hitTol) === 'in') {
        nestedHoleIds.push(hr.id);
        nestedHoles.push(hr.curveRegion);
      }
    }

    let finalRegions: readonly CurveRegion2[] = [region.curveRegion];
    if (nestedHoles.length > 0) {
      const cut = evaluateSketchBoolean2D(
        [
          { id: region.id, kind: 'regions', regions: [region.curveRegion] },
          { id: '__holes', kind: 'regions', regions: nestedHoles },
        ],
        'subtract',
        tolerance,
      );
      finalRegions = cut.regions.map(r => r.curveRegion);
    }

    const node = curveRegionsToSketchNode(finalRegions);
    if (!node) continue;
    let totalArea = 0;
    for (let k = 0; k < finalRegions.length; k++) totalArea += regionMoments(finalRegions[k])[0];

    entries.push({
      regionId: region.id,
      role: 'active',
      operation: binding.operation ?? 'extrude',
      depth: binding.depth ?? 10,
      direction: binding.direction ?? 'positive',
      area: totalArea,
      holeRegionIds: nestedHoleIds,
      node,
      ...(binding.label ? { label: binding.label } : {}),
    });
  }

  return {
    entries,
    detectedRegions,
    holeRegionIds,
    inactiveRegionIds,
  };
}
