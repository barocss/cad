// Pure topological graph operations on canonical `VectorNetwork` (#3563):
// - `insertMidPathVertexOnSegment` (exact line, `arcOf` arc, and De Casteljau cubic Bézier split)
// - `weldOpenEndpoints`
// - `joinVectorNetworkSelection` (weld, line, or G1 smooth cubic Bézier join)
// - `deleteAndHealNetworkVertices` (degree-2 vertex heal preserving line, co-circular arc, or G1 Bézier curvature)
// - `translateVectorNetworkSegments` (rigid edge translation moving endpoint vertices & Bézier control points)
// - `scissorSwipeTrimVectorNetwork` (atomic multi-segment swipe trim across line/arc/Bézier edges)
// - `evaluateSketchShapesBoolean2D` (shape-level wrapper over `evaluateSketchBoolean2D` with < 0.05 mm² sliver filter)
import { detectSketchRegions, type DetectedSketchRegion } from './autoRegions';
import { nurbsSegmentToCubicBezier } from './bezier';
import { evaluateCubicBezier2D, fitCubicBezierToBiarcSegments, splitCubicBezierDeCasteljau } from './cubicBezierMath';
import { arcOf, type LoopSegment, type P2 } from './profile';
import type { SketchPolygon } from './shapeBounds2d';
import type { SketchBezierSegment, SketchShape } from './types';
import {
  evaluateSketchBoolean2D,
  incidentNetworkEdges,
  MIN_BOOLEAN_SLIVER_AREA_MM2,
  vertexDegree,
  type SketchBooleanOp,
  type SketchBooleanOperand,
  type SketchBooleanResult,
  type VectorNetwork,
  type VectorNetworkConstraint,
  type VectorNetworkEdge,
  type VectorNetworkVertex,
} from './vectorNetwork';

const EPS = 1e-9;

export interface MidPathInsertResult {
  readonly ok: true;
  readonly network: VectorNetwork;
  readonly insertedVertexId: string;
  readonly firstEdgeId: string;
  readonly secondEdgeId: string;
  readonly point: P2;
}

export type MidPathInsertOutcome =
  | MidPathInsertResult
  | { readonly ok: false; readonly reason: string };

export interface OpenEndpointWeldResult {
  readonly ok: true;
  readonly network: VectorNetwork;
  readonly weldedVertexId: string;
}

export type OpenEndpointWeldOutcome =
  | OpenEndpointWeldResult
  | { readonly ok: false; readonly reason: string };

export interface JoinVectorNetworkOptions {
  /** Explicit open endpoint vertex IDs to join (falls back to nearest open pair when omitted). */
  readonly vertexIds?: readonly string[];
  /** When true, connects open endpoints with a G1 tangent-continuous cubic Bézier bridge. */
  readonly smooth?: boolean;
  /** Endpoints closer than `weldTolMm` are welded directly into 1 vertex (default: 1.0 mm). */
  readonly weldTolMm?: number;
}

export interface JoinVectorNetworkResult {
  readonly ok: true;
  readonly network: VectorNetwork;
  readonly joinedKind: 'weld' | 'line' | 'bezier';
  readonly endpointIds: readonly [string, string];
  readonly createdEdgeId?: string;
}

export type JoinVectorNetworkOutcome =
  | JoinVectorNetworkResult
  | { readonly ok: false; readonly reason: string };

export interface HealDeleteVerticesResult {
  readonly ok: true;
  readonly network: VectorNetwork;
  readonly healedCount: number;
  readonly removedVertexIds: readonly string[];
  readonly createdEdgeIds: readonly string[];
}

export type HealDeleteVerticesOutcome =
  | HealDeleteVerticesResult
  | { readonly ok: false; readonly reason: string };

export interface TranslateNetworkSegmentsResult {
  readonly ok: true;
  readonly network: VectorNetwork;
  readonly movedVertexIds: readonly string[];
  readonly translatedEdgeIds: readonly string[];
}

export type TranslateNetworkSegmentsOutcome =
  | TranslateNetworkSegmentsResult
  | { readonly ok: false; readonly reason: string };

export interface ScissorSwipeTrimResult {
  readonly ok: true;
  readonly network: VectorNetwork;
  readonly trimmedEdgeIds: readonly string[];
  readonly removedVertexIds: readonly string[];
}

export type ScissorSwipeTrimOutcome =
  | ScissorSwipeTrimResult
  | { readonly ok: false; readonly reason: string };

export interface FilteredSketchBooleanOptions {
  readonly tolerance?: number;
  /** Minimum region area in mm²; smaller slivers are discarded (default: 0.05 mm²). */
  readonly minRegionAreaMm2?: number;
}

function cleanZero(v: number): number {
  return Object.is(v, -0) ? 0 : v;
}

function nextId(prefix: string, used: Set<string>): string {
  let k = 1;
  while (used.has(`${prefix}${k}`)) k++;
  const id = `${prefix}${k}`;
  used.add(id);
  return id;
}

function vertexLookup(net: VectorNetwork): Map<string, VectorNetworkVertex> {
  const map = new Map<string, VectorNetworkVertex>();
  for (let i = 0; i < net.vertices.length; i++) map.set(net.vertices[i].id, net.vertices[i]);
  return map;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function bezierControlsForEdge(a: VectorNetworkVertex, b: VectorNetworkVertex, edge: VectorNetworkEdge): readonly [P2, P2] {
  const cp1: P2 = edge.cp1
    ? [edge.cp1[0], edge.cp1[1]]
    : [a.x + (b.x - a.x) / 3, a.y + (b.y - a.y) / 3];
  const cp2: P2 = edge.cp2
    ? [edge.cp2[0], edge.cp2[1]]
    : [a.x + ((b.x - a.x) * 2) / 3, a.y + ((b.y - a.y) * 2) / 3];
  return [cp1, cp2];
}

/**
 * Insert a mid-path vertex along any `line`, `arc`, or `bezier` edge at parameter `t ∈ (0.01, 0.99)`:
 * - `line`: exact linear split
 * - `arc`: exact `arcOf` angular split with exact sub-arc bulges `tan(sweep * t / 4)` & `tan(sweep * (1-t) / 4)`
 * - `bezier`: exact De Casteljau cubic subdivision preserving `< 1e-12` curve identity
 */
export function insertMidPathVertexOnSegment(
  net: VectorNetwork,
  edgeId: string,
  t: number,
): MidPathInsertOutcome {
  const edgeIndex = net.edges.findIndex(e => e.id === edgeId);
  if (edgeIndex < 0) return { ok: false, reason: `Edge '${edgeId}' not found.` };
  if (!Number.isFinite(t)) return { ok: false, reason: 'Split parameter t must be finite.' };

  const edge = net.edges[edgeIndex];
  const vMap = vertexLookup(net);
  const va = vMap.get(edge.startVertexId);
  const vb = vMap.get(edge.endVertexId);
  if (!va || !vb) return { ok: false, reason: 'Edge endpoints are missing.' };

  const clampedT = clamp(t, 0.01, 0.99);
  const usedV = new Set(net.vertices.map(v => v.id));
  const usedE = new Set(net.edges.map(e => e.id));
  const insertedVertexId = nextId('v', usedV);
  const firstEdgeId = nextId('e', usedE);
  const secondEdgeId = nextId('e', usedE);
  const constructionTag = edge.construction ? { construction: true as const } : {};

  let point: P2;
  let e1: VectorNetworkEdge;
  let e2: VectorNetworkEdge;

  if (edge.kind === 'bezier') {
    const p0: P2 = [va.x, va.y];
    const p3: P2 = [vb.x, vb.y];
    const [cp1, cp2] = bezierControlsForEdge(va, vb, edge);
    const sub = splitCubicBezierDeCasteljau(p0, cp1, cp2, p3, clampedT);
    point = [cleanZero(sub.point[0]), cleanZero(sub.point[1])];
    e1 = {
      id: firstEdgeId,
      startVertexId: edge.startVertexId,
      endVertexId: insertedVertexId,
      kind: 'bezier',
      cp1: [cleanZero(sub.left[1][0]), cleanZero(sub.left[1][1])],
      cp2: [cleanZero(sub.left[2][0]), cleanZero(sub.left[2][1])],
      ...constructionTag,
    };
    e2 = {
      id: secondEdgeId,
      startVertexId: insertedVertexId,
      endVertexId: edge.endVertexId,
      kind: 'bezier',
      cp1: [cleanZero(sub.right[1][0]), cleanZero(sub.right[1][1])],
      cp2: [cleanZero(sub.right[2][0]), cleanZero(sub.right[2][1])],
      ...constructionTag,
    };
  } else if (edge.kind === 'arc' && edge.bulge !== undefined && Math.abs(edge.bulge) > 1e-6) {
    const arc = arcOf([va.x, va.y], [vb.x, vb.y], edge.bulge);
    const sweep = Number.isFinite(arc.radius) && arc.radius > EPS ? arc.sweep : 4 * Math.atan(edge.bulge);
    point =
      Number.isFinite(arc.radius) && arc.radius > EPS
        ? [
            cleanZero(arc.center[0] + Math.cos(arc.start + arc.sweep * clampedT) * arc.radius),
            cleanZero(arc.center[1] + Math.sin(arc.start + arc.sweep * clampedT) * arc.radius),
          ]
        : [cleanZero(va.x + (vb.x - va.x) * clampedT), cleanZero(va.y + (vb.y - va.y) * clampedT)];
    e1 = {
      id: firstEdgeId,
      startVertexId: edge.startVertexId,
      endVertexId: insertedVertexId,
      kind: 'arc',
      bulge: Math.tan((sweep * clampedT) * 0.25),
      ...constructionTag,
    };
    e2 = {
      id: secondEdgeId,
      startVertexId: insertedVertexId,
      endVertexId: edge.endVertexId,
      kind: 'arc',
      bulge: Math.tan((sweep * (1 - clampedT)) * 0.25),
      ...constructionTag,
    };
  } else {
    point = [cleanZero(va.x + (vb.x - va.x) * clampedT), cleanZero(va.y + (vb.y - va.y) * clampedT)];
    e1 = {
      id: firstEdgeId,
      startVertexId: edge.startVertexId,
      endVertexId: insertedVertexId,
      kind: 'line',
      ...constructionTag,
    };
    e2 = {
      id: secondEdgeId,
      startVertexId: insertedVertexId,
      endVertexId: edge.endVertexId,
      kind: 'line',
      ...constructionTag,
    };
  }

  const nextEdges = [...net.edges];
  nextEdges.splice(edgeIndex, 1, e1, e2);

  return {
    ok: true,
    insertedVertexId,
    firstEdgeId,
    secondEdgeId,
    point,
    network: {
      ...net,
      vertices: [...net.vertices, { id: insertedVertexId, x: point[0], y: point[1] }],
      edges: nextEdges,
    },
  };
}

function rewireConstraintVertex(
  c: VectorNetworkConstraint,
  fromId: string,
  toId: string,
): VectorNetworkConstraint | null {
  if (c.kind === 'fixed') {
    return c.vertexId === fromId ? { ...c, vertexId: toId } : c;
  }
  const aVertexId = c.aVertexId === fromId ? toId : c.aVertexId;
  const bVertexId = c.bVertexId === fromId ? toId : c.bVertexId;
  if (aVertexId === bVertexId) return null;
  return { ...c, aVertexId, bVertexId };
}

/**
 * Weld two vertices (`movingVertexId` -> `targetVertexId`) into 1 shared vertex with zero
 * duplicate vertices, rewiring all incident edges and constraints cleanly.
 */
export function weldOpenEndpoints(
  net: VectorNetwork,
  movingVertexId: string,
  targetVertexId: string,
): OpenEndpointWeldOutcome {
  if (movingVertexId === targetVertexId) {
    return { ok: false, reason: 'Cannot weld a vertex to itself.' };
  }
  const vMap = vertexLookup(net);
  if (!vMap.has(movingVertexId) || !vMap.has(targetVertexId)) {
    return { ok: false, reason: 'Weld endpoint vertex not found.' };
  }

  const nextEdges: VectorNetworkEdge[] = [];
  for (let i = 0; i < net.edges.length; i++) {
    const e = net.edges[i];
    const startVertexId = e.startVertexId === movingVertexId ? targetVertexId : e.startVertexId;
    const endVertexId = e.endVertexId === movingVertexId ? targetVertexId : e.endVertexId;
    if (startVertexId === endVertexId) continue;
    nextEdges.push(
      startVertexId === e.startVertexId && endVertexId === e.endVertexId
        ? e
        : { ...e, startVertexId, endVertexId },
    );
  }

  const nextConstraints = net.constraints
    ? net.constraints
        .map(c => rewireConstraintVertex(c, movingVertexId, targetVertexId))
        .filter((c): c is VectorNetworkConstraint => c !== null)
    : undefined;

  return {
    ok: true,
    weldedVertexId: targetVertexId,
    network: {
      ...net,
      vertices: net.vertices.filter(v => v.id !== movingVertexId),
      edges: nextEdges,
      ...(nextConstraints ? { constraints: nextConstraints } : {}),
    },
  };
}

/** Exact outward unit continuation tangent leaving a degree-1 open endpoint vertex. */
function openEndpointOutwardTangent(net: VectorNetwork, vertexId: string): P2 {
  const inc = incidentNetworkEdges(net, vertexId);
  const vMap = vertexLookup(net);
  const v = vMap.get(vertexId);
  if (!v || inc.length === 0) return [1, 0];
  const edge = inc[0];
  const isStart = edge.startVertexId === vertexId;
  const other = vMap.get(isStart ? edge.endVertexId : edge.startVertexId);
  if (!other) return [1, 0];

  if (edge.kind === 'bezier') {
    const va = isStart ? v : other;
    const vb = isStart ? other : v;
    const [cp1, cp2] = bezierControlsForEdge(va, vb, edge);
    const ref = isStart ? cp1 : cp2;
    const dx = v.x - ref[0];
    const dy = v.y - ref[1];
    const len = Math.hypot(dx, dy);
    if (len > EPS) return [dx / len, dy / len];
  }

  if (edge.kind === 'arc' && edge.bulge !== undefined && Math.abs(edge.bulge) > 1e-6) {
    const va = isStart ? v : other;
    const vb = isStart ? other : v;
    const arc = arcOf([va.x, va.y], [vb.x, vb.y], edge.bulge);
    if (Number.isFinite(arc.radius) && arc.radius > EPS) {
      const sign = arc.sweep >= 0 ? 1 : -1;
      const theta = isStart ? arc.start : arc.start + arc.sweep;
      // Forward tangent along edge at theta is sign * [-sin, cos].
      // Leaving edge outward beyond endpoint: at start -> -forward; at end -> +forward.
      const dir = isStart ? -sign : sign;
      return [-Math.sin(theta) * dir, Math.cos(theta) * dir];
    }
  }

  const dx = v.x - other.x;
  const dy = v.y - other.y;
  const len = Math.hypot(dx, dy);
  return len > EPS ? [dx / len, dy / len] : [1, 0];
}

/**
 * Join 2 open endpoints (`degree === 1`) in a `VectorNetwork`:
 * - If distance `<= weldTolMm`: welds the two endpoints into 1 vertex.
 * - Else if `smooth === true`: creates a G1 tangent-continuous cubic Bézier bridge edge.
 * - Else: creates a straight `line` bridge edge.
 */
export function joinVectorNetworkSelection(
  net: VectorNetwork,
  opts: JoinVectorNetworkOptions = {},
): JoinVectorNetworkOutcome {
  const smooth = opts.smooth ?? false;
  const weldTolMm = opts.weldTolMm ?? 1.0;
  if (!Number.isFinite(weldTolMm) || weldTolMm < 0) {
    return { ok: false, reason: 'Weld tolerance must be a finite non-negative number.' };
  }

  let pair: [string, string] | null = null;
  if (opts.vertexIds && opts.vertexIds.length >= 2) {
    const openSelected = opts.vertexIds.filter(id => vertexDegree(net, id) === 1);
    if (openSelected.length >= 2 && openSelected[0] !== openSelected[1]) {
      pair = [openSelected[0], openSelected[1]];
    }
  }

  if (!pair) {
    const allOpen = net.vertices.filter(v => vertexDegree(net, v.id) === 1);
    if (allOpen.length < 2) {
      return { ok: false, reason: 'Need at least 2 open endpoints to join.' };
    }
    let bestDist = Infinity;
    for (let i = 0; i < allOpen.length; i++) {
      for (let j = i + 1; j < allOpen.length; j++) {
        const a = allOpen[i];
        const b = allOpen[j];
        const onlySingleEdge =
          net.edges.length === 1 &&
          ((net.edges[0].startVertexId === a.id && net.edges[0].endVertexId === b.id) ||
            (net.edges[0].endVertexId === a.id && net.edges[0].startVertexId === b.id));
        if (onlySingleEdge) continue;
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (d < bestDist) {
          bestDist = d;
          pair = [a.id, b.id];
        }
      }
    }
  }

  if (!pair) {
    return { ok: false, reason: 'Need at least 2 distinct open endpoints to join.' };
  }

  const vMap = vertexLookup(net);
  const va = vMap.get(pair[0]);
  const vb = vMap.get(pair[1]);
  if (!va || !vb) return { ok: false, reason: 'Open endpoint vertex missing.' };

  if (!Number.isFinite(va.x) || !Number.isFinite(va.y) || !Number.isFinite(vb.x) || !Number.isFinite(vb.y)) {
    return { ok: false, reason: 'Endpoint vertex coordinates must be finite.' };
  }

  const dist = Math.hypot(vb.x - va.x, vb.y - va.y);
  if (!Number.isFinite(dist)) {
    return { ok: false, reason: 'Endpoint vertex coordinates must be finite.' };
  }
  if (dist <= weldTolMm) {
    const welded = weldOpenEndpoints(net, pair[0], pair[1]);
    if (!welded.ok) return welded;
    return { ok: true, network: welded.network, joinedKind: 'weld', endpointIds: pair };
  }

  const usedE = new Set(net.edges.map(e => e.id));
  const createdEdgeId = nextId('e', usedE);
  let newEdge: VectorNetworkEdge;

  if (smooth) {
    const dirA = openEndpointOutwardTangent(net, va.id);
    const dirB = openEndpointOutwardTangent(net, vb.id);
    const handleLen = Math.max(1, dist / 3);
    newEdge = {
      id: createdEdgeId,
      startVertexId: va.id,
      endVertexId: vb.id,
      kind: 'bezier',
      cp1: [cleanZero(va.x + dirA[0] * handleLen), cleanZero(va.y + dirA[1] * handleLen)],
      cp2: [cleanZero(vb.x + dirB[0] * handleLen), cleanZero(vb.y + dirB[1] * handleLen)],
    };
  } else {
    newEdge = {
      id: createdEdgeId,
      startVertexId: va.id,
      endVertexId: vb.id,
      kind: 'line',
    };
  }

  return {
    ok: true,
    joinedKind: newEdge.kind === 'bezier' ? 'bezier' : 'line',
    endpointIds: pair,
    createdEdgeId,
    network: {
      ...net,
      edges: [...net.edges, newEdge],
    },
  };
}

/** Outward tangent leaving `anchorVertex` along `edge` toward `centerVertex`. */
function edgeLeavingTangent(
  anchor: VectorNetworkVertex,
  center: VectorNetworkVertex,
  edge: VectorNetworkEdge,
): P2 {
  const startsAtAnchor = edge.startVertexId === anchor.id;
  if (edge.kind === 'bezier') {
    const va = startsAtAnchor ? anchor : center;
    const vb = startsAtAnchor ? center : anchor;
    const [cp1, cp2] = bezierControlsForEdge(va, vb, edge);
    const ctrl = startsAtAnchor ? cp1 : cp2;
    const dx = ctrl[0] - anchor.x;
    const dy = ctrl[1] - anchor.y;
    const len = Math.hypot(dx, dy);
    if (len > EPS) return [dx / len, dy / len];
  }
  if (edge.kind === 'arc' && edge.bulge !== undefined && Math.abs(edge.bulge) > 1e-6) {
    const va = startsAtAnchor ? anchor : center;
    const vb = startsAtAnchor ? center : anchor;
    const arc = arcOf([va.x, va.y], [vb.x, vb.y], edge.bulge);
    if (Number.isFinite(arc.radius) && arc.radius > EPS) {
      const sign = arc.sweep >= 0 ? 1 : -1;
      const theta = startsAtAnchor ? arc.start : arc.start + arc.sweep;
      const dir = startsAtAnchor ? sign : -sign;
      return [-Math.sin(theta) * dir, Math.cos(theta) * dir];
    }
  }
  const dx = center.x - anchor.x;
  const dy = center.y - anchor.y;
  const len = Math.hypot(dx, dy);
  return len > EPS ? [dx / len, dy / len] : [1, 0];
}

/**
 * Delete 1 or more interior vertices (`degree === 2`) while healing/bridging the adjacent
 * edges continuously (merges co-circular arcs into a single exact arc, bridges curved pairs
 * with a G1 cubic Bézier, and straight pairs with a straight line). Degree-1 endpoints are
 * cleanly trimmed.
 */
export function deleteAndHealNetworkVertices(
  net: VectorNetwork,
  vertexIds: readonly string[],
): HealDeleteVerticesOutcome {
  if (vertexIds.length === 0) {
    return { ok: false, reason: 'Select at least one vertex to delete and heal.' };
  }

  let vertices = [...net.vertices];
  let edges = [...net.edges];
  const usedE = new Set(edges.map(e => e.id));
  const removedVertexIds: string[] = [];
  const createdEdgeIds: string[] = [];

  for (let idx = 0; idx < vertexIds.length; idx++) {
    const vid = vertexIds[idx];
    const vCenter = vertices.find(v => v.id === vid);
    if (!vCenter) continue;
    const inc = edges.filter(e => e.startVertexId === vid || e.endVertexId === vid);

    if (inc.length === 0) {
      vertices = vertices.filter(v => v.id !== vid);
      removedVertexIds.push(vid);
      continue;
    }

    if (inc.length === 1) {
      edges = edges.filter(e => e.id !== inc[0].id);
      vertices = vertices.filter(v => v.id !== vid);
      removedVertexIds.push(vid);
      continue;
    }

    if (inc.length !== 2) continue;

    const [edgeA, edgeB] = inc;
    const otherAId = edgeA.startVertexId === vid ? edgeA.endVertexId : edgeA.startVertexId;
    const otherBId = edgeB.startVertexId === vid ? edgeB.endVertexId : edgeB.startVertexId;
    if (otherAId === otherBId) continue;

    const vA = vertices.find(v => v.id === otherAId);
    const vB = vertices.find(v => v.id === otherBId);
    if (!vA || !vB) continue;

    const bridgedId = nextId('e', usedE);
    const constructionTag = edgeA.construction && edgeB.construction ? { construction: true as const } : {};
    let bridged: VectorNetworkEdge | null = null;

    // Exact co-circular arc merge when both incident edges are arcs on the same circle
    if (
      edgeA.kind === 'arc' &&
      edgeB.kind === 'arc' &&
      edgeA.bulge !== undefined &&
      edgeB.bulge !== undefined &&
      Math.abs(edgeA.bulge) > 1e-6 &&
      Math.abs(edgeB.bulge) > 1e-6
    ) {
      const bA = edgeA.startVertexId === otherAId ? edgeA.bulge : -edgeA.bulge;
      const bB = edgeB.startVertexId === vid ? edgeB.bulge : -edgeB.bulge;
      const arcA = arcOf([vA.x, vA.y], [vCenter.x, vCenter.y], bA);
      const arcB = arcOf([vCenter.x, vCenter.y], [vB.x, vB.y], bB);
      const sameCenter = Math.hypot(arcA.center[0] - arcB.center[0], arcA.center[1] - arcB.center[1]) < 1e-3;
      const sameRadius = Math.abs(arcA.radius - arcB.radius) < 1e-3;
      const sameSign = arcA.sweep * arcB.sweep > 0;
      const totalSweep = arcA.sweep + arcB.sweep;
      if (sameCenter && sameRadius && sameSign && Math.abs(totalSweep) < Math.PI * 1.95) {
        bridged = {
          id: bridgedId,
          startVertexId: otherAId,
          endVertexId: otherBId,
          kind: 'arc',
          bulge: Math.tan(totalSweep * 0.25),
          ...constructionTag,
        };
      }
    }

    if (!bridged) {
      const isCurved = edgeA.kind !== 'line' || edgeB.kind !== 'line';
      if (isCurved) {
        const chordAB = Math.hypot(vB.x - vA.x, vB.y - vA.y);
        const dirA = edgeLeavingTangent(vA, vCenter, edgeA);
        const dirB = edgeLeavingTangent(vB, vCenter, edgeB);
        const hLen = Math.max(0.5, chordAB / 3);
        bridged = {
          id: bridgedId,
          startVertexId: otherAId,
          endVertexId: otherBId,
          kind: 'bezier',
          cp1: [cleanZero(vA.x + dirA[0] * hLen), cleanZero(vA.y + dirA[1] * hLen)],
          cp2: [cleanZero(vB.x + dirB[0] * hLen), cleanZero(vB.y + dirB[1] * hLen)],
          ...constructionTag,
        };
      } else {
        bridged = {
          id: bridgedId,
          startVertexId: otherAId,
          endVertexId: otherBId,
          kind: 'line',
          ...constructionTag,
        };
      }
    }

    edges = [...edges.filter(e => e.id !== edgeA.id && e.id !== edgeB.id), bridged];
    vertices = vertices.filter(v => v.id !== vid);
    removedVertexIds.push(vid);
    createdEdgeIds.push(bridgedId);
  }

  if (removedVertexIds.length === 0) {
    return { ok: false, reason: 'Selected vertex cannot be heal-deleted (needs degree 0, 1, or 2).' };
  }

  const removedSet = new Set(removedVertexIds);
  const nextConstraints = net.constraints
    ? net.constraints.filter(c =>
        c.kind === 'fixed'
          ? !removedSet.has(c.vertexId)
          : !removedSet.has(c.aVertexId) && !removedSet.has(c.bVertexId),
      )
    : undefined;

  return {
    ok: true,
    healedCount: removedVertexIds.length,
    removedVertexIds,
    createdEdgeIds,
    network: {
      ...net,
      vertices,
      edges,
      ...(nextConstraints ? { constraints: nextConstraints } : {}),
    },
  };
}

/**
 * Rigidly translate 1 or more selected segments (`edgeIds`) by `(dx, dy)` in mm:
 * - Translates all non-fixed endpoint vertices of the selected edges.
 * - Translates both `cp1` and `cp2` on selected Bézier edges for rigid curve motion.
 * - Shifts only the attached control point on adjacent unselected Bézier edges so neighbor
 *   curves rubber-band smoothly with the moved endpoints.
 */
export function translateVectorNetworkSegments(
  net: VectorNetwork,
  edgeIds: readonly string[],
  dx: number,
  dy: number,
): TranslateNetworkSegmentsOutcome {
  if (edgeIds.length === 0) {
    return { ok: false, reason: 'Select at least one segment to translate.' };
  }
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
    return { ok: false, reason: 'Translation delta must be finite.' };
  }

  const edgeSet = new Set(edgeIds);
  const translatedEdgeIds: string[] = [];
  const candidateVerts = new Set<string>();
  for (let i = 0; i < net.edges.length; i++) {
    const e = net.edges[i];
    if (!edgeSet.has(e.id)) continue;
    translatedEdgeIds.push(e.id);
    candidateVerts.add(e.startVertexId);
    candidateVerts.add(e.endVertexId);
  }
  if (translatedEdgeIds.length === 0) {
    return { ok: false, reason: 'No matching segments found in vector network.' };
  }

  const movedVerts = new Set<string>();
  const nextVertices = net.vertices.map(v => {
    if (!candidateVerts.has(v.id) || v.fixed) return v;
    movedVerts.add(v.id);
    return { ...v, x: cleanZero(v.x + dx), y: cleanZero(v.y + dy) };
  });

  if (movedVerts.size === 0) {
    return { ok: false, reason: 'All endpoint vertices of the selected segment(s) are fixed.' };
  }

  const nextEdges = net.edges.map(e => {
    if (e.kind !== 'bezier') return e;
    const moveStart = movedVerts.has(e.startVertexId);
    const moveEnd = movedVerts.has(e.endVertexId);
    if (!moveStart && !moveEnd) return e;
    const cp1: P2 | undefined = e.cp1
      ? (moveStart ? [cleanZero(e.cp1[0] + dx), cleanZero(e.cp1[1] + dy)] : e.cp1)
      : undefined;
    const cp2: P2 | undefined = e.cp2
      ? (moveEnd ? [cleanZero(e.cp2[0] + dx), cleanZero(e.cp2[1] + dy)] : e.cp2)
      : undefined;
    return { ...e, ...(cp1 ? { cp1 } : {}), ...(cp2 ? { cp2 } : {}) };
  });

  return {
    ok: true,
    movedVertexIds: [...movedVerts],
    translatedEdgeIds,
    network: {
      ...net,
      vertices: nextVertices,
      edges: nextEdges,
    },
  };
}

function sampleNetworkEdgePoints(vMap: Map<string, VectorNetworkVertex>, edge: VectorNetworkEdge, steps = 20): P2[] {
  const va = vMap.get(edge.startVertexId);
  const vb = vMap.get(edge.endVertexId);
  if (!va || !vb) return [];
  const p0: P2 = [va.x, va.y];
  const p3: P2 = [vb.x, vb.y];

  if (edge.kind === 'bezier') {
    const [cp1, cp2] = bezierControlsForEdge(va, vb, edge);
    const pts: P2[] = [];
    for (let i = 0; i <= steps; i++) {
      pts.push(evaluateCubicBezier2D(p0, cp1, cp2, p3, i / steps));
    }
    return pts;
  }

  if (edge.kind === 'arc' && edge.bulge !== undefined && Math.abs(edge.bulge) > 1e-6) {
    const arc = arcOf(p0, p3, edge.bulge);
    if (Number.isFinite(arc.radius) && arc.radius > EPS) {
      const pts: P2[] = [];
      for (let i = 0; i <= steps; i++) {
        const ang = arc.start + (arc.sweep * i) / steps;
        pts.push([arc.center[0] + Math.cos(ang) * arc.radius, arc.center[1] + Math.sin(ang) * arc.radius]);
      }
      return pts;
    }
  }

  return [p0, p3];
}

function segmentsIntersect2D(a: P2, b: P2, c: P2, d: P2): boolean {
  const ccw = (p1: P2, p2: P2, p3: P2) =>
    (p3[1] - p1[1]) * (p2[0] - p1[0]) - (p2[1] - p1[1]) * (p3[0] - p1[0]);
  const d1 = ccw(a, b, c);
  const d2 = ccw(a, b, d);
  const d3 = ccw(c, d, a);
  const d4 = ccw(c, d, b);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function polylinesIntersect(a: readonly P2[], b: readonly P2[]): boolean {
  for (let i = 0; i < a.length - 1; i++) {
    for (let j = 0; j < b.length - 1; j++) {
      if (segmentsIntersect2D(a[i], a[i + 1], b[j], b[j + 1])) return true;
    }
  }
  return false;
}

/**
 * Atomic Scissor Swipe Trim across a `VectorNetwork`:
 * trims every `line`, `arc`, or `bezier` edge crossed by `swipeTrail` and prunes orphaned
 * degree-0 vertices cleanly in one atomic graph update.
 */
export function scissorSwipeTrimVectorNetwork(
  net: VectorNetwork,
  swipeTrail: readonly P2[],
): ScissorSwipeTrimOutcome {
  if (swipeTrail.length < 2) {
    return { ok: false, reason: 'Swipe trail needs at least 2 points.' };
  }

  const vMap = vertexLookup(net);
  const trimmedSet = new Set<string>();
  const trimmedEdgeIds: string[] = [];

  for (let i = 0; i < net.edges.length; i++) {
    const edge = net.edges[i];
    const pts = sampleNetworkEdgePoints(vMap, edge, edge.kind === 'line' ? 1 : 20);
    if (pts.length >= 2 && polylinesIntersect(swipeTrail, pts)) {
      trimmedSet.add(edge.id);
      trimmedEdgeIds.push(edge.id);
    }
  }

  if (trimmedEdgeIds.length === 0) {
    return { ok: false, reason: 'No edges crossed by scissor swipe.' };
  }

  const remainingEdges = net.edges.filter(e => !trimmedSet.has(e.id));
  const referencedVerts = new Set<string>();
  for (let i = 0; i < remainingEdges.length; i++) {
    referencedVerts.add(remainingEdges[i].startVertexId);
    referencedVerts.add(remainingEdges[i].endVertexId);
  }

  const removedVertexIds: string[] = [];
  const remainingVertices: VectorNetworkVertex[] = [];
  for (let i = 0; i < net.vertices.length; i++) {
    const v = net.vertices[i];
    if (referencedVerts.has(v.id)) {
      remainingVertices.push(v);
    } else {
      removedVertexIds.push(v.id);
    }
  }

  const removedSet = new Set(removedVertexIds);
  const nextConstraints = net.constraints
    ? net.constraints.filter(c =>
        c.kind === 'fixed'
          ? !removedSet.has(c.vertexId)
          : !removedSet.has(c.aVertexId) && !removedSet.has(c.bVertexId),
      )
    : undefined;

  return {
    ok: true,
    trimmedEdgeIds,
    removedVertexIds,
    network: {
      ...net,
      vertices: remainingVertices,
      edges: remainingEdges,
      ...(nextConstraints ? { constraints: nextConstraints } : {}),
    },
  };
}

export interface SliceSketchShapesOptions {
  /** Minimum area in mm² retained for each sliced piece (default: 0.05 mm²). */
  readonly minRegionAreaMm2?: number;
  /** Planar arrangement intersection tolerance in mm. */
  readonly tolerance?: number;
  /** How to represent curved NURBS/Bézier boundary segments in output polygons: `'biarc'` (arc bulges, default) or `'exact'` (`Polygon.beziers`). */
  readonly bezierMode?: 'biarc' | 'exact';
  /** Maximum biarc chord deviation in mm when `bezierMode === 'biarc'` (default: 0.05). */
  readonly bezierToleranceMm?: number;
}

export interface SliceSketchShapesResult {
  readonly ok: true;
  readonly shapes: readonly SketchPolygon[];
  readonly regions: readonly DetectedSketchRegion[];
  readonly totalAreaMm2: number;
}

export type SliceSketchShapesOutcome =
  | SliceSketchShapesResult
  | { readonly ok: false; readonly reason: string };

const TWO_PI = Math.PI * 2;

/**
 * Losslessly convert a closed `LoopSegment[]` (lines, circular arcs, and polynomial NURBS/Bézier spans)
 * into a closed `SketchPolygon`, preserving exact circular arc bulges (`tan(signedSweep / 4)`) with
 * zero polyline faceting.
 */
export function loopSegmentsToClosedPolygon(
  segments: readonly LoopSegment[],
  opts: { readonly bezierMode?: 'biarc' | 'exact'; readonly bezierToleranceMm?: number } = {},
): SketchPolygon | null {
  if (segments.length === 0) return null;
  const bezierMode = opts.bezierMode ?? 'biarc';
  const bezierTol = opts.bezierToleranceMm ?? 0.05;

  const points: [number, number][] = [];
  const bulges: number[] = [];
  const beziers: (SketchBezierSegment | null)[] = [];
  let hasExactBezier = false;

  const n = segments.length;
  for (let i = 0; i < n; i++) {
    const seg = segments[i];
    const next = segments[(i + 1) % n];
    const a: P2 = [cleanZero(seg.start[0]), cleanZero(seg.start[1])];
    const b: P2 = [cleanZero(next.start[0]), cleanZero(next.start[1])];

    if (seg.kind === 'line') {
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-7) continue;
      points.push(a);
      bulges.push(0);
      beziers.push(null);
      continue;
    }

    if (seg.kind === 'arc') {
      const cx = seg.center[0];
      const cy = seg.center[1];
      const r = Math.hypot(a[0] - cx, a[1] - cy);
      if (!(r > EPS)) continue;
      const a0 = Math.atan2(a[1] - cy, a[0] - cx);
      const a1 = Math.atan2(b[1] - cy, b[0] - cx);
      const isFullCircle = Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6;
      if (isFullCircle) {
        const opp: P2 = [cleanZero(cx - (a[0] - cx)), cleanZero(cy - (a[1] - cy))];
        const semiBulge = seg.direction === 'ccw' ? 1 : -1;
        points.push(a, opp);
        bulges.push(semiBulge, semiBulge);
        beziers.push(null, null);
        continue;
      }
      const sweep =
        seg.direction === 'ccw'
          ? (((a1 - a0) % TWO_PI) + TWO_PI) % TWO_PI
          : -((((a0 - a1) % TWO_PI) + TWO_PI) % TWO_PI);
      if (Math.abs(sweep) < 1e-7) continue;
      points.push(a);
      bulges.push(cleanZero(Math.tan(sweep * 0.25)));
      beziers.push(null);
      continue;
    }

    // NURBS / cubic Bézier segment
    const cubic = nurbsSegmentToCubicBezier(seg);
    if (cubic) {
      if (bezierMode === 'exact') {
        points.push(a);
        bulges.push(0);
        beziers.push({ cp1: [cleanZero(cubic.cp1[0]), cleanZero(cubic.cp1[1])], cp2: [cleanZero(cubic.cp2[0]), cleanZero(cubic.cp2[1])] });
        hasExactBezier = true;
      } else {
        const biarcs = fitCubicBezierToBiarcSegments(a, cubic.cp1, cubic.cp2, b, bezierTol);
        for (let k = 0; k < biarcs.length; k++) {
          const arcSeg = biarcs[k];
          if (Math.hypot(arcSeg.end[0] - arcSeg.start[0], arcSeg.end[1] - arcSeg.start[1]) < 1e-7) continue;
          points.push([cleanZero(arcSeg.start[0]), cleanZero(arcSeg.start[1])]);
          bulges.push(cleanZero(arcSeg.bulge));
          beziers.push(null);
        }
      }
    } else if (Math.hypot(b[0] - a[0], b[1] - a[1]) >= 1e-7) {
      points.push(a);
      bulges.push(0);
      beziers.push(null);
    }
  }

  if (points.length < 2) return null;
  return {
    kind: 'polygon',
    points,
    bulges,
    ...(hasExactBezier ? { beziers } : {}),
    closed: true,
    pending: false,
  };
}

/**
 * 1-Click 2D Slice (`sliceSketchShapes`, #142 / #3563):
 * Splits closed shapes using overlapping closed shapes or open cutting curves (lines, circular arcs,
 * or Béziers) via exact planar curve arrangement (`detectSketchRegions`), pruning dangling open tails
 * automatically and converting every resulting elementary region (`area >= 0.05 mm²`) losslessly into
 * an independent closed `Polygon` with exact circular arc bulges.
 */
export function sliceSketchShapes(
  shapes: readonly SketchShape[],
  opts: SliceSketchShapesOptions = {},
): SliceSketchShapesOutcome {
  const nonConstruction = shapes.filter(sh => !sh.construction);
  if (nonConstruction.length < 2) {
    return { ok: false, reason: 'Slice requires at least 2 sketch shapes (e.g. a closed shape and a cutting curve, or 2 overlapping shapes).' };
  }

  const detected = detectSketchRegions(nonConstruction, opts.tolerance);
  const minArea = Math.max(0, opts.minRegionAreaMm2 ?? MIN_BOOLEAN_SLIVER_AREA_MM2);
  const validRegions = detected.filter(r => Math.abs(r.area) >= minArea);

  if (validRegions.length < 2) {
    return { ok: false, reason: 'No slice split found — ensure the cutting curve crosses completely through a closed profile or shapes overlap.' };
  }

  const canonicalLoopKey = (poly: SketchPolygon): string => {
    const pts = poly.points.map(p => `${Math.round(p[0] * 1e4)},${Math.round(p[1] * 1e4)}`).sort();
    const absBulges = (poly.bulges ?? []).map(b => `${Math.round(Math.abs(b) * 1e4)}`).sort();
    return `${pts.join('|')}#${absBulges.join(',')}`;
  };

  const polygons: SketchPolygon[] = [];
  const emittedKeys = new Set<string>();
  let totalAreaMm2 = 0;
  for (let i = 0; i < validRegions.length; i++) {
    const poly = loopSegmentsToClosedPolygon(validRegions[i].outer, {
      bezierMode: opts.bezierMode,
      bezierToleranceMm: opts.bezierToleranceMm,
    });
    if (!poly) continue;
    polygons.push(poly);
    emittedKeys.add(canonicalLoopKey(poly));
    totalAreaMm2 += Math.abs(validRegions[i].area);
  }

  // Preserve inner hole loops on any sliced region (avoiding duplicates when a hole interior
  // was already emitted as its own elementary region above).
  for (let i = 0; i < validRegions.length; i++) {
    const holes = validRegions[i].holes;
    for (let h = 0; h < holes.length; h++) {
      const holePoly = loopSegmentsToClosedPolygon(holes[h], {
        bezierMode: opts.bezierMode,
        bezierToleranceMm: opts.bezierToleranceMm,
      });
      if (!holePoly) continue;
      const key = canonicalLoopKey(holePoly);
      if (emittedKeys.has(key)) continue;
      emittedKeys.add(key);
      polygons.push(holePoly);
    }
  }

  if (polygons.length < 2) {
    return { ok: false, reason: 'Slice produced fewer than 2 valid closed regions.' };
  }

  return {
    ok: true,
    shapes: polygons,
    regions: validRegions,
    totalAreaMm2,
  };
}

/**
 * Convenience 2D Sketch Boolean evaluation over raw `SketchShape[]` with `< 0.05 mm²`
 * numerical sliver filtering (delegating to canonical `evaluateSketchBoolean2D`).
 */
export function evaluateSketchShapesBoolean2D(
  shapes: readonly SketchShape[],
  operation: SketchBooleanOp,
  opts: FilteredSketchBooleanOptions = {},
): SketchBooleanResult {
  const operands: SketchBooleanOperand[] = shapes
    .filter(sh => !sh.construction)
    .map((sh, i) => ({ id: `shape_${i}`, kind: 'shapes' as const, shapes: [sh] }));
  return evaluateSketchBoolean2D(
    operands,
    operation,
    opts.tolerance,
    opts.minRegionAreaMm2 ?? MIN_BOOLEAN_SLIVER_AREA_MM2,
  );
}
