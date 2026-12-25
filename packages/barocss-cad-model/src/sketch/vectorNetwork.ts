// Figma-Style Vector Network Planar Graph Engine & 2D Sketch Booleans (#3513).
//
// Combines Figma's arbitrary-degree planar Vector Network editing with parametric CAD constraints:
// 1. Exact Line / Circular Arc / Cubic Bézier planar curve arrangement into minimal enclosed regions.
// 2. Arbitrary-degree branching vertices (degree 3, 4, N) with automatic Coincident-on-Edge splitting
//    (exact Line, Arc, and de Casteljau Cubic Bézier subdivision) and live rubber-band vertex drag
//    honoring locked `gcs-2d` constraints.
// 3. Bend Segment primitives: parametric conversion of straight segments to exact circular Arcs
//    (default CAD mode) or Cubic Bézier curves from a single midpoint drag vector.
// 4. Non-destructive per-vertex `cornerRadius` metadata (live reversible tangent fillets) and
//    Smart Edge Delete (merges adjacent regions) + Heal Vertex Delete (`Shift+Delete` reconnects
//    incident edges without opening a gap).
// 5. Exact 2D Sketch Booleans (`union`, `subtract`, `intersect`, `exclude`) via elementary-region
//    classification + `mergeCurveRegions` boundary dissolution — both Live non-destructive Boolean
//    Groups and destructive `Flatten` into a clean outer/hole Vector Network.
// 6. Per-region independent feature binding (`active` / `hole` / `inactive` + independent Extrude/Cut depths).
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
  solveGcs2D,
  type CurveRegion2,
  type CurveSegment2,
  type GcsConstraint2,
  type GcsLine2,
  type GcsPoint2,
} from '@barocss/cad';
import type { SketchNode } from '../doc/types';
import {
  bezierPolesToCurveSegment,
  buildDetectedRegionsFromCurveRegions,
  curveRegionsToSketchNode,
  detectCurveRegions,
  sketchShapesToCurveSegments,
  type DetectedSketchRegion,
} from './autoRegions';
import { bezierPoint, nurbsSegmentToCubicBezier, wellFormedBezier, wellFormedBezierSegment } from './bezier';
import { arcOf, bulgeThrough, slotSegments, type P2 } from './profile';
import { loopShape } from './reopen';
import type { SketchBezierSegment, SketchShape } from './types';

// ---- Data Model ---------------------------------------------------------------------------------------

export interface VectorNetworkVertex {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  /** Pinned vertex that cannot move during rubber-band drags or constraint solves. */
  readonly fixed?: boolean;
  /** Non-destructive per-vertex fillet radius in mm (`0` or omitted = sharp corner). */
  readonly cornerRadius?: number;
}

export type VectorNetworkEdgeKind = 'line' | 'arc' | 'bezier';

export interface VectorNetworkEdge {
  readonly id: string;
  readonly startVertexId: string;
  readonly endVertexId: string;
  readonly kind: VectorNetworkEdgeKind;
  /** Circular arc bulge (`tan(sweep/4)`) when `kind === 'arc'`. Positive = CCW, negative = CW. */
  readonly bulge?: number;
  /** First cubic Bézier control point in sketch-plane mm when `kind === 'bezier'`. */
  readonly cp1?: P2;
  /** Second cubic Bézier control point in sketch-plane mm when `kind === 'bezier'`. */
  readonly cp2?: P2;
  /** Construction edges participate in snapping/constraints but do not bound enclosed regions. */
  readonly construction?: boolean;
  /** Optional construction role: marks this segment as a revolve axis for crossing checks (#3555). */
  readonly revolveAxis?: boolean;
}

export type VectorNetworkConstraint =
  | { readonly id: string; readonly kind: 'fixed'; readonly vertexId: string; readonly x?: number; readonly y?: number }
  | { readonly id: string; readonly kind: 'distance'; readonly aVertexId: string; readonly bVertexId: string; readonly value: number }
  | { readonly id: string; readonly kind: 'horizontal'; readonly aVertexId: string; readonly bVertexId: string }
  | { readonly id: string; readonly kind: 'vertical'; readonly aVertexId: string; readonly bVertexId: string };

export type RegionFeatureRole = 'active' | 'hole' | 'inactive';
export type RegionFeatureOperation = 'extrude' | 'cut' | 'revolve' | 'loft';
export type RegionFeatureDirection = 'positive' | 'negative' | 'symmetric';

export interface VectorNetworkRegionBinding {
  readonly regionId: string;
  readonly role: RegionFeatureRole;
  readonly operation?: RegionFeatureOperation;
  readonly depth?: number;
  readonly direction?: RegionFeatureDirection;
  readonly label?: string;
}

export interface VectorNetwork {
  readonly vertices: readonly VectorNetworkVertex[];
  readonly edges: readonly VectorNetworkEdge[];
  readonly constraints?: readonly VectorNetworkConstraint[];
  readonly regionBindings?: readonly VectorNetworkRegionBinding[];
}

export interface VectorNetworkSplitResult {
  readonly network: VectorNetwork;
  readonly junctionVertexId: string;
  readonly firstEdgeId: string;
  readonly secondEdgeId: string;
  readonly splitParameter: number;
}

export interface VectorNetworkBranchResult extends VectorNetworkSplitResult {
  readonly branchEdgeId: string;
  readonly targetVertexId: string;
  readonly junctionDegree: number;
}

export interface VectorNetworkDragOptions {
  readonly tolerance?: number;
  readonly dragWeight?: number;
  readonly regionTolerance?: number;
}

export interface VectorNetworkDragResult {
  readonly network: VectorNetwork;
  readonly regions: readonly DetectedSketchRegion[];
  readonly converged: boolean;
  readonly maxResidual: number;
  readonly movedVertexIds: readonly string[];
}

export interface VectorNetworkBendOptions {
  /** `'arc'` (default CAD mode: exact circular arc) or `'bezier'` (cubic Bézier passing through drag point). */
  readonly mode?: 'arc' | 'bezier';
  /** Optional explicit circular arc radius (mm) when `mode === 'arc'`. */
  readonly radius?: number;
}

export interface VectorNetworkBendResult {
  readonly network: VectorNetwork;
  readonly edge: VectorNetworkEdge;
  readonly mode: 'arc' | 'bezier';
  /** Exact arc radius in mm when `mode === 'arc'`. */
  readonly radius?: number;
  /** Exact arc center in mm when `mode === 'arc'`. */
  readonly center?: P2;
  /** Exact signed sweep angle in radians when `mode === 'arc'`. */
  readonly sweep?: number;
  /** Live-updated minimal enclosed regions after bending the edge. */
  readonly regions: readonly DetectedSketchRegion[];
}

export interface VectorNetworkDeleteResult {
  readonly network: VectorNetwork;
  readonly regions: readonly DetectedSketchRegion[];
  readonly removedVertexIds: readonly string[];
  readonly removedEdgeIds: readonly string[];
  readonly createdEdgeIds: readonly string[];
}

export type SketchBooleanOp = 'union' | 'subtract' | 'intersect' | 'exclude';

export type SketchBooleanOperand =
  | { readonly id: string; readonly kind: 'shapes'; readonly shapes: readonly SketchShape[]; readonly label?: string }
  | { readonly id: string; readonly kind: 'network'; readonly network: VectorNetwork; readonly label?: string }
  | { readonly id: string; readonly kind: 'regions'; readonly regions: readonly CurveRegion2[]; readonly label?: string };

export interface SketchBooleanGroup {
  readonly id: string;
  readonly operation: SketchBooleanOp;
  readonly operands: readonly SketchBooleanOperand[];
}

export interface SketchBooleanResult {
  readonly operation: SketchBooleanOp;
  readonly regions: readonly DetectedSketchRegion[];
  readonly elementaryRegions: readonly DetectedSketchRegion[];
  readonly selectedElementaryIds: readonly string[];
  readonly area: number;
  readonly node: SketchNode | null;
}

export interface RegionFeaturePlanEntry {
  readonly regionId: string;
  readonly role: RegionFeatureRole;
  readonly operation: RegionFeatureOperation;
  readonly depth: number;
  readonly direction: RegionFeatureDirection;
  readonly area: number;
  readonly holeRegionIds: readonly string[];
  readonly node: SketchNode;
  readonly label?: string;
}

export interface RegionFeaturePlan {
  readonly entries: readonly RegionFeaturePlanEntry[];
  readonly detectedRegions: readonly DetectedSketchRegion[];
  readonly holeRegionIds: readonly string[];
  readonly inactiveRegionIds: readonly string[];
}

// ---- Internal Top-Level Helpers (Zero Nested Named Closures) ------------------------------------------

const VN_EPS = 1e-9;

function vn_dist(a: readonly [number, number], b: readonly [number, number]): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function vn_nextId(prefix: string, existing: readonly { readonly id: string }[]): string {
  const used = new Set<string>();
  for (let i = 0; i < existing.length; i++) used.add(existing[i].id);
  let k = 1;
  while (used.has(`${prefix}${k}`)) k++;
  return `${prefix}${k}`;
}

function vn_vertexMap(net: VectorNetwork): Map<string, VectorNetworkVertex> {
  const map = new Map<string, VectorNetworkVertex>();
  for (let i = 0; i < net.vertices.length; i++) map.set(net.vertices[i].id, net.vertices[i]);
  return map;
}

function vn_vertexPt(v: VectorNetworkVertex): P2 {
  return [v.x, v.y];
}

function vn_clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function vn_lerp2(a: P2, b: P2, t: number): P2 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function vn_subdivideCubicBezier(
  p0: P2,
  p1: P2,
  p2: P2,
  p3: P2,
  t: number,
): {
  readonly splitPoint: P2;
  readonly left: readonly [P2, P2, P2, P2];
  readonly right: readonly [P2, P2, P2, P2];
} {
  const q0 = vn_lerp2(p0, p1, t);
  const q1 = vn_lerp2(p1, p2, t);
  const q2 = vn_lerp2(p2, p3, t);
  const r0 = vn_lerp2(q0, q1, t);
  const r1 = vn_lerp2(q1, q2, t);
  const s = vn_lerp2(r0, r1, t);
  return {
    splitPoint: s,
    left: [p0, q0, r0, s],
    right: [s, r1, q2, p3],
  };
}

function vn_closestTOnLine(a: P2, b: P2, p: P2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (!(len2 > 1e-18)) return 0.5;
  return vn_clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2, 1e-4, 1 - 1e-4);
}

function vn_closestTOnArc(a: P2, b: P2, bulge: number, p: P2): number {
  const arc = arcOf(a, b, bulge);
  if (!Number.isFinite(arc.radius) || !(arc.radius > VN_EPS) || Math.abs(arc.sweep) <= 1e-12) {
    return vn_closestTOnLine(a, b, p);
  }
  const ang = Math.atan2(p[1] - arc.center[1], p[0] - arc.center[0]);
  let delta = ang - arc.start;
  if (arc.sweep > 0) {
    while (delta < -1e-9) delta += 2 * Math.PI;
    while (delta > 2 * Math.PI + 1e-9) delta -= 2 * Math.PI;
  } else {
    while (delta > 1e-9) delta -= 2 * Math.PI;
    while (delta < -2 * Math.PI - 1e-9) delta += 2 * Math.PI;
  }
  return vn_clamp(delta / arc.sweep, 1e-4, 1 - 1e-4);
}

function vn_closestTOnBezier(poles: readonly P2[], p: P2): number {
  const samples = 64;
  let bestT = 0.5;
  let bestD = Infinity;
  for (let i = 1; i < samples; i++) {
    const t = i / samples;
    const q = bezierPoint(poles, t);
    const d = vn_dist(q, p);
    if (d < bestD) { bestD = d; bestT = t; }
  }
  let lo = Math.max(1e-4, bestT - 1 / samples);
  let hi = Math.min(1 - 1e-4, bestT + 1 / samples);
  for (let iter = 0; iter < 24; iter++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    const d1 = vn_dist(bezierPoint(poles, m1), p);
    const d2 = vn_dist(bezierPoint(poles, m2), p);
    if (d1 < d2) hi = m2;
    else lo = m1;
  }
  return 0.5 * (lo + hi);
}

interface VnCornerFilletInfo {
  readonly vertexId: string;
  readonly edgeAId: string;
  readonly edgeBId: string;
  readonly trimA: P2;
  readonly trimB: P2;
  readonly center: P2;
  readonly radius: number;
  readonly startAngle: number;
  readonly sweep: number;
}

function vn_computeCornerFillet(
  vertex: VectorNetworkVertex,
  edgeA: VectorNetworkEdge,
  edgeB: VectorNetworkEdge,
  vMap: ReadonlyMap<string, VectorNetworkVertex>,
): VnCornerFilletInfo | null {
  const reqR = vertex.cornerRadius ?? 0;
  if (!(reqR > VN_EPS) || edgeA.kind !== 'line' || edgeB.kind !== 'line') return null;
  const otherAId = edgeA.startVertexId === vertex.id ? edgeA.endVertexId : edgeA.startVertexId;
  const otherBId = edgeB.startVertexId === vertex.id ? edgeB.endVertexId : edgeB.startVertexId;
  const vA = vMap.get(otherAId);
  const vB = vMap.get(otherBId);
  if (!vA || !vB) return null;

  const p: P2 = [vertex.x, vertex.y];
  const dAx = vA.x - p[0], dAy = vA.y - p[1];
  const dBx = vB.x - p[0], dBy = vB.y - p[1];
  const lenA = Math.hypot(dAx, dAy);
  const lenB = Math.hypot(dBx, dBy);
  if (!(lenA > 1e-6) || !(lenB > 1e-6)) return null;

  const uAx = dAx / lenA, uAy = dAy / lenA;
  const uBx = dBx / lenB, uBy = dBy / lenB;
  const dot = vn_clamp(uAx * uBx + uAy * uBy, -1, 1);
  const theta = Math.acos(dot);
  if (!(theta > 1e-4) || !(theta < Math.PI - 1e-4)) return null;

  const tanHalf = Math.tan(theta / 2);
  const maxSetback = Math.min(lenA, lenB) * 0.45;
  const maxR = maxSetback * tanHalf;
  const r = Math.min(reqR, maxR);
  if (!(r > VN_EPS)) return null;
  const setback = r / tanHalf;

  const trimA: P2 = [p[0] + uAx * setback, p[1] + uAy * setback];
  const trimB: P2 = [p[0] + uBx * setback, p[1] + uBy * setback];
  const bisX = uAx + uBx;
  const bisY = uAy + uBy;
  const bisLen = Math.hypot(bisX, bisY);
  if (!(bisLen > 1e-9)) return null;
  const centerDist = r / Math.sin(theta / 2);
  const center: P2 = [p[0] + (bisX / bisLen) * centerDist, p[1] + (bisY / bisLen) * centerDist];

  const angA = Math.atan2(trimA[1] - center[1], trimA[0] - center[0]);
  const angB = Math.atan2(trimB[1] - center[1], trimB[0] - center[0]);
  let sweep = angB - angA;
  while (sweep > Math.PI) sweep -= 2 * Math.PI;
  while (sweep < -Math.PI) sweep += 2 * Math.PI;
  if (Math.abs(sweep) <= 1e-9) return null;

  return {
    vertexId: vertex.id,
    edgeAId: edgeA.id,
    edgeBId: edgeB.id,
    trimA,
    trimB,
    center,
    radius: r,
    startAngle: angA,
    sweep,
  };
}

function vn_bulgeForRadius(a: P2, b: P2, dragPoint: P2, radius: number): number {
  const chord = vn_dist(a, b);
  if (!(chord > VN_EPS)) return bulgeThrough(a, b, dragPoint);
  if (!Number.isFinite(radius) || radius <= 0) return bulgeThrough(a, b, dragPoint);
  // Clamp explicitly requested radius < chord/2 to the minimum geometrically feasible semicircle (r = chord/2)
  // rather than silently discarding the radius request in favor of dragPoint.
  const r = Math.max(radius, chord * 0.5);
  const cross = (b[0] - a[0]) * (dragPoint[1] - a[1]) - (b[1] - a[1]) * (dragPoint[0] - a[0]);
  const sign = cross < 0 ? 1 : -1;
  const halfSweep = Math.asin(vn_clamp(chord / (2 * r), 0, 1));
  return sign * Math.tan(halfSweep / 2);
}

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

function vn_findOrCreateWeldedVertex(
  vertices: VectorNetworkVertex[],
  pt: readonly [number, number],
  weldTol: number,
): string {
  for (let i = 0; i < vertices.length; i++) {
    if (Math.hypot(vertices[i].x - pt[0], vertices[i].y - pt[1]) <= weldTol) {
      return vertices[i].id;
    }
  }
  const id = `v${vertices.length + 1}`;
  vertices.push({ id, x: pt[0], y: pt[1] });
  return id;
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

// ---- Public Vector Network Construction & Topology APIs -----------------------------------------------

export function createVectorNetwork(
  init?: Partial<VectorNetwork>,
): VectorNetwork {
  return {
    vertices: init?.vertices ? [...init.vertices] : [],
    edges: init?.edges ? [...init.edges] : [],
    ...(init?.constraints ? { constraints: [...init.constraints] } : {}),
    ...(init?.regionBindings ? { regionBindings: [...init.regionBindings] } : {}),
  };
}

export function addNetworkVertex(
  net: VectorNetwork,
  point: P2,
  options?: { readonly id?: string; readonly fixed?: boolean; readonly cornerRadius?: number },
): { readonly network: VectorNetwork; readonly vertexId: string } {
  const vertexId = options?.id ?? vn_nextId('v', net.vertices);
  const v: VectorNetworkVertex = {
    id: vertexId,
    x: point[0],
    y: point[1],
    ...(options?.fixed ? { fixed: true } : {}),
    ...(options?.cornerRadius && options.cornerRadius > 0 ? { cornerRadius: options.cornerRadius } : {}),
  };
  return {
    network: { ...net, vertices: [...net.vertices, v] },
    vertexId,
  };
}

export function addNetworkEdge(
  net: VectorNetwork,
  startVertexId: string,
  endVertexId: string,
  options?: {
    readonly id?: string;
    readonly kind?: VectorNetworkEdgeKind;
    readonly bulge?: number;
    readonly cp1?: P2;
    readonly cp2?: P2;
    readonly construction?: boolean;
    readonly revolveAxis?: boolean;
  },
): { readonly network: VectorNetwork; readonly edgeId: string } {
  const edgeId = options?.id ?? vn_nextId('e', net.edges);
  const kind: VectorNetworkEdgeKind = options?.kind ?? 'line';
  const edge: VectorNetworkEdge = {
    id: edgeId,
    startVertexId,
    endVertexId,
    kind,
    ...(kind === 'arc' ? { bulge: options?.bulge ?? 0 } : {}),
    ...(kind === 'bezier' && options?.cp1 ? { cp1: options.cp1 } : {}),
    ...(kind === 'bezier' && options?.cp2 ? { cp2: options.cp2 } : {}),
    ...(options?.construction ? { construction: true } : {}),
    ...(options?.revolveAxis ? { revolveAxis: true } : {}),
  };
  return {
    network: { ...net, edges: [...net.edges, edge] },
    edgeId,
  };
}

export function incidentNetworkEdges(
  net: VectorNetwork,
  vertexId: string,
): readonly VectorNetworkEdge[] {
  const out: VectorNetworkEdge[] = [];
  for (let i = 0; i < net.edges.length; i++) {
    const e = net.edges[i];
    if (e.startVertexId === vertexId || e.endVertexId === vertexId) out.push(e);
  }
  return out;
}

export function vertexDegree(
  net: VectorNetwork,
  vertexId: string,
): number {
  let deg = 0;
  for (let i = 0; i < net.edges.length; i++) {
    const e = net.edges[i];
    if (e.startVertexId === vertexId) deg++;
    if (e.endVertexId === vertexId) deg++;
  }
  return deg;
}

// ---- Planar Arrangement Conversion & Non-Destructive Corner Radius (#3513 Items 1 & 4) ----------------

/**
 * Converts a `VectorNetwork` into tagged `@barocss/cad` `CurveSegment2[]`, dynamically applying
 * non-destructive per-vertex `cornerRadius` tangent circular fillets without mutating the network.
 */
export function vectorNetworkToCurveSegments(
  net: VectorNetwork,
): CurveSegment2[] {
  const vMap = vn_vertexMap(net);
  const nonConstEdges = net.edges.filter(e => !e.construction);

  // Build non-destructive corner fillet metadata on degree-2 vertices between straight edges.
  const incidentByVertex = new Map<string, VectorNetworkEdge[]>();
  for (let i = 0; i < nonConstEdges.length; i++) {
    const e = nonConstEdges[i];
    let la = incidentByVertex.get(e.startVertexId);
    if (!la) { la = []; incidentByVertex.set(e.startVertexId, la); }
    la.push(e);
    let lb = incidentByVertex.get(e.endVertexId);
    if (!lb) { lb = []; incidentByVertex.set(e.endVertexId, lb); }
    lb.push(e);
  }

  const fillets: VnCornerFilletInfo[] = [];
  const edgeTrimStart = new Map<string, P2>();
  const edgeTrimEnd = new Map<string, P2>();

  for (let i = 0; i < net.vertices.length; i++) {
    const v = net.vertices[i];
    if (!(v.cornerRadius && v.cornerRadius > VN_EPS)) continue;
    const inc = incidentByVertex.get(v.id);
    if (!inc || inc.length !== 2) continue;
    const fillet = vn_computeCornerFillet(v, inc[0], inc[1], vMap);
    if (!fillet) continue;
    fillets.push(fillet);
    if (inc[0].startVertexId === v.id) edgeTrimStart.set(inc[0].id, fillet.trimA);
    else edgeTrimEnd.set(inc[0].id, fillet.trimA);
    if (inc[1].startVertexId === v.id) edgeTrimStart.set(inc[1].id, fillet.trimB);
    else edgeTrimEnd.set(inc[1].id, fillet.trimB);
  }

  const out: CurveSegment2[] = [];
  for (let i = 0; i < nonConstEdges.length; i++) {
    const e = nonConstEdges[i];
    const va = vMap.get(e.startVertexId);
    const vb = vMap.get(e.endVertexId);
    if (!va || !vb) continue;
    const a: P2 = edgeTrimStart.get(e.id) ?? [va.x, va.y];
    const b: P2 = edgeTrimEnd.get(e.id) ?? [vb.x, vb.y];
    if (!Number.isFinite(a[0]) || !Number.isFinite(a[1]) || !Number.isFinite(b[0]) || !Number.isFinite(b[1])) continue;
    if (!(vn_dist(a, b) > VN_EPS)) continue;

    if (e.kind === 'line') {
      out.push({ kind: 'line', a: [a[0], a[1]], b: [b[0], b[1]], tag: e.id });
    } else if (e.kind === 'arc') {
      if (e.bulge !== undefined && !Number.isFinite(e.bulge)) continue;
      const bulge = e.bulge ?? 0;
      if (Math.abs(bulge) <= 1e-12) {
        out.push({ kind: 'line', a: [a[0], a[1]], b: [b[0], b[1]], tag: e.id });
      } else {
        const arc = arcOf(a, b, bulge);
        if (Number.isFinite(arc.radius) && arc.radius > VN_EPS && Math.abs(arc.sweep) > 1e-12) {
          out.push({ kind: 'arc', c: [arc.center[0], arc.center[1]], r: arc.radius, t0: arc.start, sweep: arc.sweep, tag: e.id });
        } else {
          out.push({ kind: 'line', a: [a[0], a[1]], b: [b[0], b[1]], tag: e.id });
        }
      }
    } else {
      const cp1 = e.cp1 ?? vn_lerp2(a, b, 1 / 3);
      const cp2 = e.cp2 ?? vn_lerp2(a, b, 2 / 3);
      const seg = bezierPolesToCurveSegment([a, cp1, cp2, b], e.id);
      if (seg) out.push(seg);
    }
  }

  for (let i = 0; i < fillets.length; i++) {
    const f = fillets[i];
    out.push({
      kind: 'arc',
      c: [f.center[0], f.center[1]],
      r: f.radius,
      t0: f.startAngle,
      sweep: f.sweep,
      tag: `fillet_${f.vertexId}`,
    });
  }

  return out;
}

/**
 * Detects all minimal enclosed elementary regions in a `VectorNetwork` (lines, arcs, Béziers,
 * branching ribs, and non-destructive corner fillets) without requiring manual Trim (#3513).
 */
export function detectVectorNetworkRegions(
  net: VectorNetwork,
  tolerance?: number,
): readonly DetectedSketchRegion[] {
  const segments = vectorNetworkToCurveSegments(net);
  return detectCurveRegions(segments, tolerance);
}

// ---- Arbitrary-Degree Branching & Coincident-on-Edge Splitting (#3513 Item 2) -------------------------

/**
 * Splits an existing network edge (Line, Arc, or Cubic Bézier via exact de Casteljau subdivision)
 * at parameter `t ∈ (0, 1)` or closest projection of a 2D point, creating a shared junction vertex.
 */
export function splitNetworkEdge(
  net: VectorNetwork,
  edgeId: string,
  pointOrT: P2 | number,
  options?: { readonly junctionVertexId?: string },
): VectorNetworkSplitResult {
  const edgeIdx = net.edges.findIndex(e => e.id === edgeId);
  if (edgeIdx < 0) throw new Error(`VectorNetwork: unknown edge '${edgeId}'`);
  const edge = net.edges[edgeIdx];
  const vMap = vn_vertexMap(net);
  const va = vMap.get(edge.startVertexId);
  const vb = vMap.get(edge.endVertexId);
  if (!va || !vb) throw new Error(`VectorNetwork: edge '${edgeId}' references missing vertex`);
  const a = vn_vertexPt(va);
  const b = vn_vertexPt(vb);

  let t: number;
  let splitPt: P2;
  let firstEdge: VectorNetworkEdge;
  let secondEdge: VectorNetworkEdge;
  const junctionVertexId = options?.junctionVertexId ?? vn_nextId('v', net.vertices);
  const firstEdgeId = `${edge.id}_a`;
  const secondEdgeId = `${edge.id}_b`;

  if (edge.kind === 'line') {
    t = typeof pointOrT === 'number' ? vn_clamp(pointOrT, 1e-4, 1 - 1e-4) : vn_closestTOnLine(a, b, pointOrT);
    splitPt = vn_lerp2(a, b, t);
    firstEdge = {
      id: firstEdgeId,
      startVertexId: edge.startVertexId,
      endVertexId: junctionVertexId,
      kind: 'line',
      ...(edge.construction ? { construction: true } : {}),
    };
    secondEdge = {
      id: secondEdgeId,
      startVertexId: junctionVertexId,
      endVertexId: edge.endVertexId,
      kind: 'line',
      ...(edge.construction ? { construction: true } : {}),
    };
  } else if (edge.kind === 'arc') {
    const bulge = edge.bulge ?? 0;
    t = typeof pointOrT === 'number' ? vn_clamp(pointOrT, 1e-4, 1 - 1e-4) : vn_closestTOnArc(a, b, bulge, pointOrT);
    const arc = arcOf(a, b, bulge);
    const splitAngle = arc.start + arc.sweep * t;
    splitPt = [arc.center[0] + arc.radius * Math.cos(splitAngle), arc.center[1] + arc.radius * Math.sin(splitAngle)];
    firstEdge = {
      id: firstEdgeId,
      startVertexId: edge.startVertexId,
      endVertexId: junctionVertexId,
      kind: 'arc',
      bulge: Math.tan((arc.sweep * t) / 4),
      ...(edge.construction ? { construction: true } : {}),
    };
    secondEdge = {
      id: secondEdgeId,
      startVertexId: junctionVertexId,
      endVertexId: edge.endVertexId,
      kind: 'arc',
      bulge: Math.tan((arc.sweep * (1 - t)) / 4),
      ...(edge.construction ? { construction: true } : {}),
    };
  } else {
    const cp1 = edge.cp1 ?? vn_lerp2(a, b, 1 / 3);
    const cp2 = edge.cp2 ?? vn_lerp2(a, b, 2 / 3);
    const poles: readonly P2[] = [a, cp1, cp2, b];
    t = typeof pointOrT === 'number' ? vn_clamp(pointOrT, 1e-4, 1 - 1e-4) : vn_closestTOnBezier(poles, pointOrT);
    const sub = vn_subdivideCubicBezier(a, cp1, cp2, b, t);
    splitPt = sub.splitPoint;
    firstEdge = {
      id: firstEdgeId,
      startVertexId: edge.startVertexId,
      endVertexId: junctionVertexId,
      kind: 'bezier',
      cp1: sub.left[1],
      cp2: sub.left[2],
      ...(edge.construction ? { construction: true } : {}),
    };
    secondEdge = {
      id: secondEdgeId,
      startVertexId: junctionVertexId,
      endVertexId: edge.endVertexId,
      kind: 'bezier',
      cp1: sub.right[1],
      cp2: sub.right[2],
      ...(edge.construction ? { construction: true } : {}),
    };
  }

  const nextVertices: VectorNetworkVertex[] = [
    ...net.vertices,
    { id: junctionVertexId, x: splitPt[0], y: splitPt[1] },
  ];
  const nextEdges: VectorNetworkEdge[] = [
    ...net.edges.slice(0, edgeIdx),
    firstEdge,
    secondEdge,
    ...net.edges.slice(edgeIdx + 1),
  ];

  return {
    network: { ...net, vertices: nextVertices, edges: nextEdges },
    junctionVertexId,
    firstEdgeId,
    secondEdgeId,
    splitParameter: t,
  };
}

/**
 * Branches a new edge off any mid-segment point of `edgeId` (automatic Coincident-on-Edge split),
 * creating an arbitrary-degree (3, 4, N) T-junction or crossing rib vertex (#3513 Item 2).
 * If `targetPoint` is within `snapTolerance` of an existing vertex, it welds directly to that vertex.
 */
export function branchFromNetworkEdge(
  net: VectorNetwork,
  edgeId: string,
  atPointOrT: P2 | number,
  targetPoint: P2,
  options?: {
    readonly snapTolerance?: number;
    readonly branchEdgeKind?: VectorNetworkEdgeKind;
    readonly bulge?: number;
    readonly cp1?: P2;
    readonly cp2?: P2;
  },
): VectorNetworkBranchResult {
  const split = splitNetworkEdge(net, edgeId, atPointOrT);
  const snapTol = options?.snapTolerance ?? 1e-5;

  let curNet = split.network;
  let targetVertexId: string | null = null;
  for (let i = 0; i < curNet.vertices.length; i++) {
    const v = curNet.vertices[i];
    if (Math.hypot(v.x - targetPoint[0], v.y - targetPoint[1]) <= snapTol) {
      targetVertexId = v.id;
      break;
    }
  }
  if (!targetVertexId) {
    const added = addNetworkVertex(curNet, targetPoint);
    curNet = added.network;
    targetVertexId = added.vertexId;
  }

  const branchAdded = addNetworkEdge(curNet, split.junctionVertexId, targetVertexId, {
    kind: options?.branchEdgeKind ?? 'line',
    bulge: options?.bulge,
    cp1: options?.cp1,
    cp2: options?.cp2,
  });
  const finalNet = branchAdded.network;
  return {
    ...split,
    network: finalNet,
    branchEdgeId: branchAdded.edgeId,
    targetVertexId,
    junctionDegree: vertexDegree(finalNet, split.junctionVertexId),
  };
}

// ---- Live Rubber-Band Drag with `gcs-2d` Constraints (#3513 Item 2) -----------------------------------

/**
 * Drags any vertex (including arbitrary-degree branching hubs) toward `targetPoint`:
 * - Translates all attached Bézier control handles by their endpoint's delta (Figma rubber-band feel).
 * - Honors locked `gcs-2d` constraints (`fixed`, `distance`, `horizontal`, `vertical`) via `solveGcs2D`.
 * - Re-evaluates all minimal enclosed `DetectedSketchRegion[]` live.
 */
export function dragNetworkVertex(
  net: VectorNetwork,
  vertexId: string,
  targetPoint: P2,
  options: VectorNetworkDragOptions = {},
): VectorNetworkDragResult {
  const targetVertex = net.vertices.find(v => v.id === vertexId);
  if (!targetVertex) throw new Error(`VectorNetwork: unknown vertex '${vertexId}'`);

  const oldPositions = new Map<string, P2>();
  for (let i = 0; i < net.vertices.length; i++) {
    oldPositions.set(net.vertices[i].id, [net.vertices[i].x, net.vertices[i].y]);
  }

  let nextVertices: VectorNetworkVertex[];
  let converged = true;
  let maxResidual = 0;

  const constraints = net.constraints ?? [];
  if (constraints.length === 0) {
    nextVertices = net.vertices.map(v => (
      v.id === vertexId && !v.fixed
        ? { ...v, x: targetPoint[0], y: targetPoint[1] }
        : v
    ));
  } else {
    const gcsPoints: GcsPoint2[] = net.vertices.map(v => ({
      id: v.id,
      x: v.x,
      y: v.y,
      ...(v.fixed ? { fixed: true } : {}),
    }));
    const gcsLines: GcsLine2[] = [];
    const gcsConstraints: GcsConstraint2[] = [];
    for (let i = 0; i < constraints.length; i++) {
      const c = constraints[i];
      if (c.kind === 'fixed') {
        const v = net.vertices.find(item => item.id === c.vertexId);
        if (v) {
          gcsConstraints.push({
            id: c.id,
            kind: 'fixed',
            pointId: c.vertexId,
            x: c.x ?? v.x,
            y: c.y ?? v.y,
          });
        }
      } else if (c.kind === 'distance') {
        gcsConstraints.push({
          id: c.id,
          kind: 'distance',
          pointA: c.aVertexId,
          pointB: c.bVertexId,
          value: c.value,
        });
      } else if (c.kind === 'horizontal' || c.kind === 'vertical') {
        const lineId = `__vn_line_${c.id}`;
        gcsLines.push({ id: lineId, startPointId: c.aVertexId, endPointId: c.bVertexId });
        gcsConstraints.push({ id: c.id, kind: c.kind, lineId });
      }
    }

    const solved = solveGcs2D(
      { points: gcsPoints, lines: gcsLines, constraints: gcsConstraints },
      {
        tolerance: options.tolerance ?? 1e-6,
        drag: [{ pointId: vertexId, x: targetPoint[0], y: targetPoint[1], weight: options.dragWeight ?? 1e-2 }],
        preventInversion: false,
      },
    );
    converged = solved.converged;
    maxResidual = solved.maxResidual;
    const solvedMap = new Map<string, GcsPoint2>();
    for (let i = 0; i < solved.points.length; i++) solvedMap.set(solved.points[i].id, solved.points[i]);
    nextVertices = net.vertices.map(v => {
      const sp = solvedMap.get(v.id);
      return sp ? { ...v, x: sp.x, y: sp.y } : v;
    });
  }

  // Translate attached Bézier handles by their endpoint's displacement delta.
  const movedVertexIds: string[] = [];
  const deltaByVertex = new Map<string, P2>();
  for (let i = 0; i < nextVertices.length; i++) {
    const nv = nextVertices[i];
    const old = oldPositions.get(nv.id)!;
    const dx = nv.x - old[0];
    const dy = nv.y - old[1];
    if (Math.hypot(dx, dy) > 1e-9) {
      movedVertexIds.push(nv.id);
      deltaByVertex.set(nv.id, [dx, dy]);
    }
  }

  const nextEdges: VectorNetworkEdge[] = net.edges.map(e => {
    if (e.kind !== 'bezier') return e;
    const dStart = deltaByVertex.get(e.startVertexId);
    const dEnd = deltaByVertex.get(e.endVertexId);
    if (!dStart && !dEnd) return e;
    const cp1: P2 | undefined = e.cp1 && dStart ? [e.cp1[0] + dStart[0], e.cp1[1] + dStart[1]] : e.cp1;
    const cp2: P2 | undefined = e.cp2 && dEnd ? [e.cp2[0] + dEnd[0], e.cp2[1] + dEnd[1]] : e.cp2;
    return { ...e, ...(cp1 ? { cp1 } : {}), ...(cp2 ? { cp2 } : {}) };
  });

  const nextNet: VectorNetwork = { ...net, vertices: nextVertices, edges: nextEdges };
  const regions = detectVectorNetworkRegions(nextNet, options.regionTolerance);

  return {
    network: nextNet,
    regions,
    converged,
    maxResidual,
    movedVertexIds,
  };
}

// ---- Bend Segment Primitives (#3513 Item 3) -----------------------------------------------------------

/**
 * Parametrically converts any straight (or existing) edge into an exact circular `Arc`
 * (default CAD mode, radius `R`) or a `Cubic Bézier` whose midpoint `B(0.5)` passes through
 * `dragPoint`, and live-updates all enclosed regions.
 */
export function bendNetworkEdge(
  net: VectorNetwork,
  edgeId: string,
  dragPoint: P2,
  options: VectorNetworkBendOptions = {},
): VectorNetworkBendResult {
  const edgeIdx = net.edges.findIndex(e => e.id === edgeId);
  if (edgeIdx < 0) throw new Error(`VectorNetwork: unknown edge '${edgeId}'`);
  const edge = net.edges[edgeIdx];
  const vMap = vn_vertexMap(net);
  const va = vMap.get(edge.startVertexId);
  const vb = vMap.get(edge.endVertexId);
  if (!va || !vb) throw new Error(`VectorNetwork: edge '${edgeId}' references missing vertex`);
  const a = vn_vertexPt(va);
  const b = vn_vertexPt(vb);
  const mode = options.mode ?? 'arc';

  let bentEdge: VectorNetworkEdge;
  let radius: number | undefined;
  let center: P2 | undefined;
  let sweep: number | undefined;

  if (mode === 'arc') {
    const bulge = options.radius !== undefined && options.radius > 0
      ? vn_bulgeForRadius(a, b, dragPoint, options.radius)
      : bulgeThrough(a, b, dragPoint);
    if (Math.abs(bulge) <= 1e-12) {
      bentEdge = {
        id: edge.id,
        startVertexId: edge.startVertexId,
        endVertexId: edge.endVertexId,
        kind: 'line',
        ...(edge.construction ? { construction: true } : {}),
      };
    } else {
      const arc = arcOf(a, b, bulge);
      radius = arc.radius;
      center = [arc.center[0], arc.center[1]];
      sweep = arc.sweep;
      bentEdge = {
        id: edge.id,
        startVertexId: edge.startVertexId,
        endVertexId: edge.endVertexId,
        kind: 'arc',
        bulge,
        ...(edge.construction ? { construction: true } : {}),
      };
    }
  } else {
    // Cubic Bézier with B(0.5) === dragPoint:
    // M = (A + B) / 2, D = dragPoint - M
    // P1 = A + (B - A)/3 + (4/3)*D, P2 = A + 2*(B - A)/3 + (4/3)*D
    const mx = 0.5 * (a[0] + b[0]);
    const my = 0.5 * (a[1] + b[1]);
    const dx = dragPoint[0] - mx;
    const dy = dragPoint[1] - my;
    const cp1: P2 = [
      a[0] + (b[0] - a[0]) / 3 + (4 / 3) * dx,
      a[1] + (b[1] - a[1]) / 3 + (4 / 3) * dy,
    ];
    const cp2: P2 = [
      a[0] + (2 * (b[0] - a[0])) / 3 + (4 / 3) * dx,
      a[1] + (2 * (b[1] - a[1])) / 3 + (4 / 3) * dy,
    ];
    bentEdge = {
      id: edge.id,
      startVertexId: edge.startVertexId,
      endVertexId: edge.endVertexId,
      kind: 'bezier',
      cp1,
      cp2,
      ...(edge.construction ? { construction: true } : {}),
    };
  }

  const nextEdges = [
    ...net.edges.slice(0, edgeIdx),
    bentEdge,
    ...net.edges.slice(edgeIdx + 1),
  ];
  const nextNet: VectorNetwork = { ...net, edges: nextEdges };
  const regions = detectVectorNetworkRegions(nextNet);

  return {
    network: nextNet,
    edge: bentEdge,
    mode,
    ...(radius !== undefined ? { radius } : {}),
    ...(center !== undefined ? { center } : {}),
    ...(sweep !== undefined ? { sweep } : {}),
    regions,
  };
}

// ---- Non-Destructive Per-Vertex Corner Radius & Smart/Heal Delete (#3513 Item 4) ----------------------

/**
 * Sets (or clears with `0`) non-destructive per-vertex `cornerRadius` metadata for one or more
 * vertices without mutating underlying vertex coordinates or edge topology.
 */
export function setVertexCornerRadius(
  net: VectorNetwork,
  vertexIds: string | readonly string[],
  radius: number,
): VectorNetwork {
  const targets = new Set<string>(typeof vertexIds === 'string' ? [vertexIds] : vertexIds);
  const clamped = Number.isFinite(radius) && radius > 0 ? radius : 0;
  const nextVertices: VectorNetworkVertex[] = net.vertices.map(v => {
    if (!targets.has(v.id)) return v;
    if (clamped > 0) return { ...v, cornerRadius: clamped };
    const { cornerRadius: _dropped, ...rest } = v;
    void _dropped;
    return rest;
  });
  return { ...net, vertices: nextVertices };
}

/**
 * Smart Edge Delete: deletes an internal dividing segment (or any edge), optionally prunes
 * degree-0 orphan vertices, and cleanly merges its two adjacent enclosed regions.
 */
export function deleteNetworkEdge(
  net: VectorNetwork,
  edgeId: string,
  options?: { readonly pruneOrphans?: boolean; readonly tolerance?: number },
): VectorNetworkDeleteResult {
  const exists = net.edges.some(e => e.id === edgeId);
  if (!exists) {
    return {
      network: net,
      regions: detectVectorNetworkRegions(net, options?.tolerance),
      removedVertexIds: [],
      removedEdgeIds: [],
      createdEdgeIds: [],
    };
  }
  const nextEdges = net.edges.filter(e => e.id !== edgeId);
  const pruneOrphans = options?.pruneOrphans ?? true;
  const removedVertexIds: string[] = [];
  let nextVertices = net.vertices;
  if (pruneOrphans) {
    const used = new Set<string>();
    for (let i = 0; i < nextEdges.length; i++) {
      used.add(nextEdges[i].startVertexId);
      used.add(nextEdges[i].endVertexId);
    }
    nextVertices = net.vertices.filter(v => {
      if (used.has(v.id)) return true;
      removedVertexIds.push(v.id);
      return false;
    });
  }
  const removedVertSet = removedVertexIds.length > 0 ? new Set(removedVertexIds) : null;
  const nextConstraints = removedVertSet && net.constraints
    ? net.constraints.filter(c => (
      c.kind === 'fixed'
        ? !removedVertSet.has(c.vertexId)
        : !removedVertSet.has(c.aVertexId) && !removedVertSet.has(c.bVertexId)
    ))
    : net.constraints;
  const nextNet: VectorNetwork = {
    ...net,
    vertices: nextVertices,
    edges: nextEdges,
    ...(nextConstraints !== undefined ? { constraints: nextConstraints } : {}),
  };
  return {
    network: nextNet,
    regions: detectVectorNetworkRegions(nextNet, options?.tolerance),
    removedVertexIds,
    removedEdgeIds: [edgeId],
    createdEdgeIds: [],
  };
}

/**
 * Heal Delete (`Shift+Delete`): removes a vertex and reconnects its incident edges without
 * opening a gap (degree-2 corner -> single spanning edge; degree-3+ hub -> angularly ordered
 * neighbor bridge; degree-1 spur -> clean removal).
 */
export function healDeleteNetworkVertex(
  net: VectorNetwork,
  vertexId: string,
  options?: { readonly tolerance?: number },
): VectorNetworkDeleteResult {
  const target = net.vertices.find(v => v.id === vertexId);
  if (!target) {
    return {
      network: net,
      regions: detectVectorNetworkRegions(net, options?.tolerance),
      removedVertexIds: [],
      removedEdgeIds: [],
      createdEdgeIds: [],
    };
  }

  const incident = incidentNetworkEdges(net, vertexId);
  const removedEdgeIds = incident.map(e => e.id);
  const remainingEdges = net.edges.filter(e => e.startVertexId !== vertexId && e.endVertexId !== vertexId);
  const remainingVertices = net.vertices.filter(v => v.id !== vertexId);
  const remainingConstraints = (net.constraints ?? []).filter(c => {
    if (c.kind === 'fixed') return c.vertexId !== vertexId;
    return c.aVertexId !== vertexId && c.bVertexId !== vertexId;
  });

  const vMap = vn_vertexMap(net);
  const neighborIds: string[] = [];
  const seenNeighbor = new Set<string>();
  for (let i = 0; i < incident.length; i++) {
    const e = incident[i];
    const other = e.startVertexId === vertexId ? e.endVertexId : e.startVertexId;
    if (other !== vertexId && !seenNeighbor.has(other)) {
      seenNeighbor.add(other);
      neighborIds.push(other);
    }
  }

  const createdEdges: VectorNetworkEdge[] = [];
  const createdEdgeIds: string[] = [];

  if (neighborIds.length === 2) {
    const [aId, bId] = neighborIds;
    const alreadyConnected = remainingEdges.some(
      e => (e.startVertexId === aId && e.endVertexId === bId) || (e.startVertexId === bId && e.endVertexId === aId),
    );
    if (!alreadyConnected) {
      const id = vn_nextId('e', remainingEdges);
      createdEdges.push({ id, startVertexId: aId, endVertexId: bId, kind: 'line' });
      createdEdgeIds.push(id);
    }
  } else if (neighborIds.length >= 3) {
    // Order neighbors CCW around the removed vertex and bridge consecutive pairs to keep contour closed.
    const sorted = [...neighborIds].sort((idA, idB) => {
      const pA = vMap.get(idA)!;
      const pB = vMap.get(idB)!;
      return Math.atan2(pA.y - target.y, pA.x - target.x) - Math.atan2(pB.y - target.y, pB.x - target.x);
    });
    const scratchEdges = [...remainingEdges];
    for (let i = 0; i < sorted.length; i++) {
      const aId = sorted[i];
      const bId = sorted[(i + 1) % sorted.length];
      const exists = scratchEdges.some(
        e => (e.startVertexId === aId && e.endVertexId === bId) || (e.startVertexId === bId && e.endVertexId === aId),
      );
      if (!exists) {
        const id = vn_nextId('e', scratchEdges);
        const ne: VectorNetworkEdge = { id, startVertexId: aId, endVertexId: bId, kind: 'line' };
        scratchEdges.push(ne);
        createdEdges.push(ne);
        createdEdgeIds.push(id);
      }
    }
  }

  const nextNet: VectorNetwork = {
    ...net,
    vertices: remainingVertices,
    edges: [...remainingEdges, ...createdEdges],
    ...(net.constraints ? { constraints: remainingConstraints } : {}),
  };

  return {
    network: nextNet,
    regions: detectVectorNetworkRegions(nextNet, options?.tolerance),
    removedVertexIds: [vertexId],
    removedEdgeIds,
    createdEdgeIds,
  };
}

// ---- 2D Sketch Boolean Operations (`Union`, `Subtract`, `Intersect`, `Exclude`) (#3513 Item 5) --------

/** Default minimum region area (mm²) retained by 2D Sketch Booleans; smaller numerical slivers are discarded. */
export const MIN_BOOLEAN_SLIVER_AREA_MM2 = 0.05;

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

/** Creates a non-destructive Live 2D Boolean Group (Figma Boolean Group) keeping operands editable. */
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

// ---- Per-Region Independent Feature Binding (#3513 Item 6) --------------------------------------------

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

// ---- Lossless SketchShape <-> VectorNetwork Conversion (#3558) ----------------------------------------

function vn_appendCircleToNetwork(
  c: P2,
  r: number,
  vertices: VectorNetworkVertex[],
  edges: VectorNetworkEdge[],
  weldTolerance: number,
): void {
  if (!(r > VN_EPS)) return;
  const v0 = vn_findOrCreateWeldedVertex(vertices, [c[0] + r, c[1]], weldTolerance);
  const v1 = vn_findOrCreateWeldedVertex(vertices, [c[0] - r, c[1]], weldTolerance);
  edges.push({ id: `e${edges.length + 1}`, startVertexId: v0, endVertexId: v1, kind: 'arc', bulge: 1 });
  edges.push({ id: `e${edges.length + 1}`, startVertexId: v1, endVertexId: v0, kind: 'arc', bulge: 1 });
}

function vn_orientedEdgeStep(
  edge: VectorNetworkEdge,
  fromId: string,
  vMap: ReadonlyMap<string, VectorNetworkVertex>,
): { readonly nextId: string; readonly bulge: number; readonly bezier: SketchBezierSegment | null } {
  const forward = edge.startVertexId === fromId;
  const nextId = forward ? edge.endVertexId : edge.startVertexId;
  if (edge.kind === 'bezier') {
    const aV = vMap.get(edge.startVertexId)!;
    const bV = vMap.get(edge.endVertexId)!;
    const cp1: P2 = edge.cp1
      ? [edge.cp1[0], edge.cp1[1]]
      : [aV.x + (bV.x - aV.x) / 3, aV.y + (bV.y - aV.y) / 3];
    const cp2: P2 = edge.cp2
      ? [edge.cp2[0], edge.cp2[1]]
      : [aV.x + (2 * (bV.x - aV.x)) / 3, aV.y + (2 * (bV.y - aV.y)) / 3];
    return {
      nextId,
      bulge: 0,
      bezier: forward ? { cp1, cp2 } : { cp1: cp2, cp2: cp1 },
    };
  }
  if (edge.kind === 'arc') {
    const b = edge.bulge ?? 0;
    return { nextId, bulge: forward ? b : -b, bezier: null };
  }
  return { nextId, bulge: 0, bezier: null };
}

/**
 * Losslessly imports `SketchShape[]` (rectangles, circles, slots, standalone Béziers, and closed or open
 * `Polygon` shapes carrying mixed `line`, `arc` (`bulges`), and exact cubic `bezier` (`beziers`) segments)
 * into a welded `VectorNetwork` with zero chord tessellation.
 */
export function importSketchToVectorNetwork(
  shapes: readonly SketchShape[],
  weldTolerance = 1e-5,
): VectorNetwork {
  const vertices: VectorNetworkVertex[] = [];
  const edges: VectorNetworkEdge[] = [];

  for (let si = 0; si < shapes.length; si++) {
    const s = shapes[si];
    if (s.construction || s.kind === 'text' || s.kind === 'equation-curve') continue;

    if (s.kind === 'rectangle') {
      const corners: P2[] = [s.a, [s.b[0], s.a[1]], s.b, [s.a[0], s.b[1]]];
      for (let i = 0; i < 4; i++) {
        const a = corners[i], b = corners[(i + 1) % 4];
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= VN_EPS) continue;
        const vA = vn_findOrCreateWeldedVertex(vertices, a, weldTolerance);
        const vB = vn_findOrCreateWeldedVertex(vertices, b, weldTolerance);
        if (vA !== vB) edges.push({ id: `e${edges.length + 1}`, startVertexId: vA, endVertexId: vB, kind: 'line' });
      }
      continue;
    }

    if (s.kind === 'circle') {
      vn_appendCircleToNetwork(s.c, s.r, vertices, edges, weldTolerance);
      continue;
    }

    if (s.kind === 'slot') {
      const len = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
      if (!(s.r > VN_EPS) || len <= VN_EPS) continue;
      const segs = slotSegments(s.a, s.b, s.r);
      for (let i = 0; i < segs.length; i++) {
        const cur = segs[i], next = segs[(i + 1) % segs.length];
        const vA = vn_findOrCreateWeldedVertex(vertices, cur.start, weldTolerance);
        const vB = vn_findOrCreateWeldedVertex(vertices, next.start, weldTolerance);
        if (vA === vB) continue;
        if (cur.kind === 'line') {
          edges.push({ id: `e${edges.length + 1}`, startVertexId: vA, endVertexId: vB, kind: 'line' });
        } else if (cur.kind === 'arc') {
          edges.push({
            id: `e${edges.length + 1}`,
            startVertexId: vA,
            endVertexId: vB,
            kind: 'arc',
            bulge: cur.direction === 'ccw' ? 1 : -1,
          });
        }
      }
      continue;
    }

    if (s.kind === 'bezier') {
      if (!wellFormedBezier(s)) continue;
      const p0 = s.poles[0], pEnd = s.poles[s.poles.length - 1];
      let cp1: P2, cp2: P2;
      if (s.poles.length === 4) {
        cp1 = [s.poles[1][0], s.poles[1][1]];
        cp2 = [s.poles[2][0], s.poles[2][1]];
      } else {
        const q1 = s.poles[1];
        cp1 = [(p0[0] + 2 * q1[0]) / 3, (p0[1] + 2 * q1[1]) / 3];
        cp2 = [(pEnd[0] + 2 * q1[0]) / 3, (pEnd[1] + 2 * q1[1]) / 3];
      }
      const vA = vn_findOrCreateWeldedVertex(vertices, p0, weldTolerance);
      const vB = vn_findOrCreateWeldedVertex(vertices, pEnd, weldTolerance);
      edges.push({ id: `e${edges.length + 1}`, startVertexId: vA, endVertexId: vB, kind: 'bezier', cp1, cp2 });
      continue;
    }

    if (s.kind === 'polygon') {
      const pts = s.points;
      const segCount = s.closed ? pts.length : Math.max(0, pts.length - 1);
      for (let i = 0; i < segCount; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        const vA = vn_findOrCreateWeldedVertex(vertices, a, weldTolerance);
        const vB = vn_findOrCreateWeldedVertex(vertices, b, weldTolerance);
        const bez = s.beziers?.[i];
        if (bez && wellFormedBezierSegment(bez)) {
          edges.push({
            id: `e${edges.length + 1}`,
            startVertexId: vA,
            endVertexId: vB,
            kind: 'bezier',
            cp1: [bez.cp1[0], bez.cp1[1]],
            cp2: [bez.cp2[0], bez.cp2[1]],
          });
          continue;
        }
        if (vA === vB) continue;
        const bulge = s.bulges?.[i] ?? 0;
        if (Math.abs(bulge) > 1e-12) {
          edges.push({ id: `e${edges.length + 1}`, startVertexId: vA, endVertexId: vB, kind: 'arc', bulge });
        } else {
          edges.push({ id: `e${edges.length + 1}`, startVertexId: vA, endVertexId: vB, kind: 'line' });
        }
      }
      if (s.closed && s.circles?.length) {
        for (let ci = 0; ci < s.circles.length; ci++) {
          vn_appendCircleToNetwork(s.circles[ci].c, s.circles[ci].r, vertices, edges, weldTolerance);
        }
      }
    }
  }

  return { vertices, edges };
}

/**
 * Losslessly exports a `VectorNetwork` back to `SketchShape[]`, preserving every closed or open
 * cubic Bézier edge as a first-class `Polygon.beziers[i]` entry (or standalone `bezier` for a single
 * open cubic edge) instead of tessellating into straight polyline chords (#3558).
 */
export function exportVectorNetworkToSketchShapes(
  net: VectorNetwork,
  options?: { readonly tolerance?: number },
): SketchShape[] {
  const vMap = vn_vertexMap(net);
  const adj = new Map<string, VectorNetworkEdge[]>();
  for (const v of net.vertices) adj.set(v.id, []);
  for (const e of net.edges) {
    if (e.construction) continue;
    if (!vMap.has(e.startVertexId) || !vMap.has(e.endVertexId)) continue;
    adj.get(e.startVertexId)!.push(e);
    if (e.endVertexId !== e.startVertexId) adj.get(e.endVertexId)!.push(e);
  }

  const visitedVerts = new Set<string>();
  const shapes: SketchShape[] = [];

  for (const startV of net.vertices) {
    if (visitedVerts.has(startV.id)) continue;
    const inc0 = adj.get(startV.id) ?? [];
    if (inc0.length === 0) {
      visitedVerts.add(startV.id);
      continue;
    }

    // BFS connected component
    const compVerts: VectorNetworkVertex[] = [];
    const compEdgeSet = new Set<VectorNetworkEdge>();
    const queue: string[] = [startV.id];
    visitedVerts.add(startV.id);
    while (queue.length > 0) {
      const curId = queue.shift()!;
      compVerts.push(vMap.get(curId)!);
      for (const e of adj.get(curId) ?? []) {
        compEdgeSet.add(e);
        const other = e.startVertexId === curId ? e.endVertexId : e.startVertexId;
        if (!visitedVerts.has(other)) {
          visitedVerts.add(other);
          queue.push(other);
        }
      }
    }

    const compEdges = [...compEdgeSet];
    const hasBranching = compVerts.some(v => (adj.get(v.id)?.length ?? 0) > 2);
    const hasCornerRadius = compVerts.some(v => (v.cornerRadius ?? 0) > 1e-9);
    const isSimpleClosedCycle = !hasBranching && !compVerts.some(v => (adj.get(v.id)?.length ?? 0) === 1);

    if (!hasBranching && !(isSimpleClosedCycle && hasCornerRadius)) {
      // Simple closed cycle (all degree 2) or open chain (two degree-1 endpoints).
      const endpoint = compVerts.find(v => (adj.get(v.id)?.length ?? 0) === 1);
      const isClosed = !endpoint;
      const walkStartId = endpoint ? endpoint.id : compVerts[0].id;
      const usedEdges = new Set<string>();
      const points: [number, number][] = [];
      const bulges: number[] = [];
      const beziers: (SketchBezierSegment | null)[] = [];

      let curId = walkStartId;
      while (true) {
        const cv = vMap.get(curId)!;
        points.push([cv.x, cv.y]);
        const nextEdge = (adj.get(curId) ?? []).find(e => !usedEdges.has(e.id));
        if (!nextEdge) break;
        usedEdges.add(nextEdge.id);
        const step = vn_orientedEdgeStep(nextEdge, curId, vMap);
        bulges.push(step.bulge);
        beziers.push(step.bezier);
        curId = step.nextId;
        if (isClosed && curId === walkStartId) break;
      }

      if (isClosed) {
        const hasBulges = bulges.some(b => Math.abs(b) > 1e-12);
        const hasBeziers = beziers.some(Boolean);
        shapes.push({
          kind: 'polygon',
          points,
          closed: true,
          ...(hasBulges || !hasBeziers ? { bulges } : { bulges: points.map(() => 0) }),
          ...(hasBeziers ? { beziers } : {}),
        });
      } else {
        // Standalone single open Bézier edge -> exact `{ kind: 'bezier', poles }`.
        if (points.length === 2 && beziers.length === 1 && beziers[0]) {
          shapes.push({
            kind: 'bezier',
            poles: [points[0], beziers[0].cp1, beziers[0].cp2, points[1]],
          });
        } else {
          bulges.push(0);
          beziers.push(null);
          const hasBeziers = beziers.some(Boolean);
          shapes.push({
            kind: 'polygon',
            points,
            closed: false,
            bulges,
            ...(hasBeziers ? { beziers } : {}),
          });
        }
      }
    } else {
      // Branching component (degree >= 3 hubs): convert detected minimal regions losslessly via exact NURBS loops.
      const subNet: VectorNetwork = { vertices: compVerts, edges: compEdges };
      const regions = detectVectorNetworkRegions(subNet, options?.tolerance);
      for (const reg of regions) {
        const outerShape = loopShape(reg.outer);
        if (outerShape) shapes.push(outerShape);
        for (const hole of reg.holes) {
          const holeShape = loopShape(hole);
          if (holeShape) shapes.push(holeShape);
        }
      }
    }
  }

  return shapes;
}
