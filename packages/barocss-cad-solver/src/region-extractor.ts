// Planar region extraction from a vector-network-compatible sketch graph:
// - Excludes construction segments from region boundaries.
// - Supports exact line, arc (with analytic circular-segment area/length), cubic Bezier spline,
//   and closed circle self-loop arrangements with virtual intersection & T-junction splitting
//   that leave source IDs immutable.
// - Prunes degree-1 dangling spurs/filaments before DCEL face extraction while preserving
//   OPEN_ENDPOINT / MICRO_GAP diagnostics on the unpruned graph.
// - Classifies nesting depth (outer / hole / island) using guaranteed interior sample points
//   for arbitrary concave polygons and reports netArea.
// - Surfaces structured diagnostics: DUPLICATE_SEGMENT, OPEN_ENDPOINT, MICRO_GAP, SELF_INTERSECTION, ZERO_AREA_REGION.

export interface PlanarVertex {
  readonly id: string;
  readonly x: number;
  readonly y: number;
}

export interface PlanarSegment {
  readonly id: string;
  readonly kind: 'line' | 'arc' | 'circle' | 'spline';
  readonly startVertexId: string;
  readonly endVertexId: string;
  readonly centerVertexId?: string;
  readonly ccw?: boolean;
  readonly handles?: {
    readonly c1: readonly [number, number];
    readonly c2: readonly [number, number];
  };
  readonly construction?: boolean;
}

export interface PlanarGraphInput {
  readonly vertices: readonly PlanarVertex[];
  readonly segments: readonly PlanarSegment[];
}

export type RegionDiagnosticCode =
  | 'DUPLICATE_SEGMENT'
  | 'OPEN_ENDPOINT'
  | 'MICRO_GAP'
  | 'SELF_INTERSECTION'
  | 'ZERO_AREA_REGION';

export interface RegionDiagnostic {
  readonly code: RegionDiagnosticCode;
  readonly message: string;
  readonly entityIds: readonly string[];
  readonly at?: readonly [number, number];
}

export interface VirtualSplit {
  readonly segmentIds: readonly [string, string];
  readonly point: readonly [number, number];
}

export interface ExtractedRegion {
  readonly id: string;
  readonly area: number;
  readonly netArea: number;
  readonly perimeter: number;
  readonly boundarySegmentIds: readonly string[];
  readonly depth: number;
  readonly isHole: boolean;
  readonly parentRegionId: string | null;
  readonly holeRegionIds: readonly string[];
  readonly samplePoint: readonly [number, number];
  readonly polygon: readonly (readonly [number, number])[];
}

export interface RegionExtractionOptions {
  readonly mergeTolerance?: number;
  readonly gapTolerance?: number;
  readonly areaTolerance?: number;
  readonly circleSamples?: number;
}

export interface RegionExtractionResult {
  readonly regions: readonly ExtractedRegion[];
  readonly diagnostics: readonly RegionDiagnostic[];
  readonly virtualSplits: readonly VirtualSplit[];
}

interface Pt {
  readonly x: number;
  readonly y: number;
}

interface PolySegment {
  readonly sourceId: string;
  readonly a: Pt;
  readonly b: Pt;
  readonly startVertexId: string | null;
  readonly endVertexId: string | null;
  readonly areaCorrection: number;
  readonly exactLength: number;
}

interface VirtualEdge {
  readonly sourceId: string;
  readonly a: number;
  readonly b: number;
  readonly areaCorrection: number;
  readonly exactLength: number;
}

function signedArea(poly: readonly Pt[]): number {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    sum += p.x * q.y - q.x * p.y;
  }
  return 0.5 * sum;
}

function pointInPolygon(pt: Pt, poly: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersects = yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 0) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/**
 * Computes a point guaranteed to lie strictly inside a simple (possibly deeply concave) polygon.
 * Uses the vertex average when it already lies strictly inside (preserving convex behavior),
 * and otherwise selects the midpoint of the widest horizontal scanline chord across vertex Y bands.
 */
function findInteriorSamplePoint(poly: readonly Pt[]): Pt {
  const n = poly.length;
  if (n === 0) return { x: 0, y: 0 };
  const cx = poly.reduce((s, p) => s + p.x, 0) / n;
  const cy = poly.reduce((s, p) => s + p.y, 0) / n;
  const meanPt = { x: cx, y: cy };
  if (pointInPolygon(meanPt, poly)) {
    return meanPt;
  }

  // Horizontal scanline chord midpoint across all consecutive unique vertex Y slabs
  const ys = [...new Set(poly.map(p => p.y))].sort((a, b) => a - b);
  let bestWidth = -1;
  let bestPt: Pt | null = null;
  for (let k = 0; k < ys.length - 1; k++) {
    const dy = ys[k + 1] - ys[k];
    if (dy <= 1e-12) continue;
    const yMid = 0.5 * (ys[k] + ys[k + 1]);
    const xs: number[] = [];
    for (let i = 0; i < n; i++) {
      const p = poly[i];
      const q = poly[(i + 1) % n];
      if ((p.y <= yMid && q.y > yMid) || (q.y <= yMid && p.y > yMid)) {
        const t = (yMid - p.y) / (q.y - p.y);
        xs.push(p.x + t * (q.x - p.x));
      }
    }
    xs.sort((a, b) => a - b);
    for (let m = 0; m + 1 < xs.length; m += 2) {
      const width = xs[m + 1] - xs[m];
      if (width > bestWidth) {
        const cand = { x: 0.5 * (xs[m] + xs[m + 1]), y: yMid };
        if (pointInPolygon(cand, poly)) {
          bestWidth = width;
          bestPt = cand;
        }
      }
    }
  }
  if (bestPt) return bestPt;

  // Fallback: centroid of any strictly convex ear triangle
  for (let i = 0; i < n; i++) {
    const prev = poly[(i - 1 + n) % n];
    const curr = poly[i];
    const next = poly[(i + 1) % n];
    const cross = (curr.x - prev.x) * (next.y - curr.y) - (curr.y - prev.y) * (next.x - curr.x);
    if (cross > 1e-12) {
      const cand = { x: (prev.x + curr.x + next.x) / 3, y: (prev.y + curr.y + next.y) / 3 };
      if (pointInPolygon(cand, poly)) return cand;
    }
  }
  return meanPt;
}

function properLineIntersection(a: Pt, b: Pt, c: Pt, d: Pt, eps: number): { t: number; u: number; p: Pt } | null {
  const rx = b.x - a.x;
  const ry = b.y - a.y;
  const sx = d.x - c.x;
  const sy = d.y - c.y;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) <= eps) return null;
  const qpx = c.x - a.x;
  const qpy = c.y - a.y;
  const t = (qpx * sy - qpy * sx) / denom;
  const u = (qpx * ry - qpy * rx) / denom;
  if (t > eps && t < 1 - eps && u > eps && u < 1 - eps) {
    return { t, u, p: { x: a.x + t * rx, y: a.y + t * ry } };
  }
  return null;
}

function evalCubicBezier(p0: Pt, c1: readonly [number, number], c2: readonly [number, number], p3: Pt, t: number): Pt {
  const u = 1 - t;
  const u2 = u * u;
  const t2 = t * t;
  const b0 = u2 * u;
  const b1 = 3 * u2 * t;
  const b2 = 3 * u * t2;
  const b3 = t2 * t;
  return {
    x: b0 * p0.x + b1 * c1[0] + b2 * c2[0] + b3 * p3.x,
    y: b0 * p0.y + b1 * c1[1] + b2 * c2[1] + b3 * p3.y,
  };
}

/**
 * Extract closed planar regions, nesting depth (outer/hole/island), virtual splits, and diagnostics
 * without mutating the input graph or its persistent segment IDs.
 */
export function extractPlanarRegions(
  graph: PlanarGraphInput,
  options: RegionExtractionOptions = {},
): RegionExtractionResult {
  if (!graph || typeof graph !== 'object' || !Array.isArray(graph.vertices) || !Array.isArray(graph.segments)) {
    throw new RangeError('extractPlanarRegions: graph must be an object with vertices and segments arrays');
  }
  const opts = options && typeof options === 'object' ? options : {};
  const eps = opts.mergeTolerance ?? 1e-6;
  const gapTol = opts.gapTolerance ?? 1e-2;
  const areaTol = opts.areaTolerance ?? 1e-6;
  const circleSamples = Math.max(24, opts.circleSamples ?? 64);

  const vertexById = new Map<string, PlanarVertex>();
  for (const v of graph.vertices) vertexById.set(v.id, v);

  const diagnostics: RegionDiagnostic[] = [];
  const virtualSplits: VirtualSplit[] = [];

  const active = graph.segments.filter(s => !s.construction);
  const polySegments: PolySegment[] = [];
  const circleSegments: { seg: PlanarSegment; center: Pt; r: number }[] = [];
  const sourceEndpoints: { pt: Pt; sourceId: string }[] = [];

  // Duplicate endpoint check for non-construction lines, plus discretization of arcs & splines (#5165)
  const seenPairs = new Map<string, string>();
  for (const seg of active) {
    const va = vertexById.get(seg.startVertexId);
    const vb = vertexById.get(seg.endVertexId);
    if (!va || !vb) continue;

    if (seg.kind === 'line') {
      const key =
        seg.startVertexId < seg.endVertexId
          ? `${seg.startVertexId}|${seg.endVertexId}`
          : `${seg.endVertexId}|${seg.startVertexId}`;
      const existing = seenPairs.get(key);
      if (existing) {
        diagnostics.push({
          code: 'DUPLICATE_SEGMENT',
          message: `Duplicate line segment "${seg.id}" overlaps "${existing}".`,
          entityIds: [existing, seg.id],
          at: [(va.x + vb.x) * 0.5, (va.y + vb.y) * 0.5],
        });
        continue;
      }
      seenPairs.set(key, seg.id);
      const a = { x: va.x, y: va.y };
      const b = { x: vb.x, y: vb.y };
      polySegments.push({
        sourceId: seg.id,
        a,
        b,
        startVertexId: seg.startVertexId,
        endVertexId: seg.endVertexId,
        areaCorrection: 0,
        exactLength: Math.hypot(b.x - a.x, b.y - a.y),
      });
      sourceEndpoints.push({ pt: a, sourceId: seg.id }, { pt: b, sourceId: seg.id });
    } else if (seg.kind === 'arc' && seg.centerVertexId) {
      const vc = vertexById.get(seg.centerVertexId);
      if (!vc) continue;
      const rStart = Math.hypot(va.x - vc.x, va.y - vc.y);
      const rEnd = Math.hypot(vb.x - vc.x, vb.y - vc.y);
      const r = 0.5 * (rStart + rEnd);
      if (r <= eps || rStart <= eps || rEnd <= eps) {
        diagnostics.push({
          code: 'ZERO_AREA_REGION',
          message: `Arc segment "${seg.id}" has zero radius.`,
          entityIds: [seg.id],
          at: [vc.x, vc.y],
        });
        continue;
      }
      const a0 = Math.atan2(va.y - vc.y, va.x - vc.x);
      const a1 = Math.atan2(vb.y - vc.y, vb.x - vc.x);
      const ccw = seg.ccw ?? true;
      let dTheta = a1 - a0;
      if (ccw) {
        while (dTheta <= eps) dTheta += 2 * Math.PI;
      } else {
        while (dTheta >= -eps) dTheta -= 2 * Math.PI;
      }
      const steps = Math.max(8, Math.ceil((Math.abs(dTheta) / (2 * Math.PI)) * circleSamples));
      const delta = dTheta / steps;
      const subAreaCorr = 0.5 * r * r * (delta - Math.sin(delta));
      const subArcLen = r * Math.abs(delta);
      const pts: Pt[] = [{ x: va.x, y: va.y }];
      for (let k = 1; k < steps; k++) {
        const ang = a0 + delta * k;
        pts.push({ x: vc.x + r * Math.cos(ang), y: vc.y + r * Math.sin(ang) });
      }
      pts.push({ x: vb.x, y: vb.y });
      for (let k = 0; k < steps; k++) {
        polySegments.push({
          sourceId: seg.id,
          a: pts[k],
          b: pts[k + 1],
          startVertexId: k === 0 ? seg.startVertexId : null,
          endVertexId: k === steps - 1 ? seg.endVertexId : null,
          areaCorrection: subAreaCorr,
          exactLength: subArcLen,
        });
      }
      sourceEndpoints.push({ pt: pts[0], sourceId: seg.id }, { pt: pts[steps], sourceId: seg.id });
    } else if (seg.kind === 'spline') {
      const p0: Pt = { x: va.x, y: va.y };
      const p3: Pt = { x: vb.x, y: vb.y };
      if (seg.handles) {
        const steps = Math.max(16, Math.ceil(circleSamples / 2));
        let prev = p0;
        for (let k = 1; k <= steps; k++) {
          const curr = k === steps ? p3 : evalCubicBezier(p0, seg.handles.c1, seg.handles.c2, p3, k / steps);
          polySegments.push({
            sourceId: seg.id,
            a: prev,
            b: curr,
            startVertexId: k === 1 ? seg.startVertexId : null,
            endVertexId: k === steps ? seg.endVertexId : null,
            areaCorrection: 0,
            exactLength: Math.hypot(curr.x - prev.x, curr.y - prev.y),
          });
          prev = curr;
        }
      } else {
        polySegments.push({
          sourceId: seg.id,
          a: p0,
          b: p3,
          startVertexId: seg.startVertexId,
          endVertexId: seg.endVertexId,
          areaCorrection: 0,
          exactLength: Math.hypot(p3.x - p0.x, p3.y - p0.y),
        });
      }
      sourceEndpoints.push({ pt: p0, sourceId: seg.id }, { pt: p3, sourceId: seg.id });
    } else if (seg.kind === 'circle' && seg.centerVertexId) {
      const vc = vertexById.get(seg.centerVertexId);
      if (!vc) continue;
      const r = Math.hypot(va.x - vc.x, va.y - vc.y);
      if (r <= eps) {
        diagnostics.push({
          code: 'ZERO_AREA_REGION',
          message: `Circle segment "${seg.id}" has zero radius.`,
          entityIds: [seg.id],
          at: [vc.x, vc.y],
        });
        continue;
      }
      circleSegments.push({ seg, center: { x: vc.x, y: vc.y }, r });
    }
  }

  // Virtual node pool using 9-neighbor 2D spatial hashing so tolerance-straddling points never split
  const nodes: Pt[] = [];
  const buckets = new Map<string, number[]>();
  const eps2 = eps * eps;
  const getNode = (p: Pt): number => {
    const cx = Math.floor(p.x / eps);
    const cy = Math.floor(p.y / eps);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = buckets.get(`${cx + dx},${cy + dy}`);
        if (!list) continue;
        for (const idx of list) {
          const q = nodes[idx];
          const ddx = q.x - p.x;
          const ddy = q.y - p.y;
          if (ddx * ddx + ddy * ddy <= eps2) return idx;
        }
      }
    }
    const idx = nodes.length;
    nodes.push({ x: p.x, y: p.y });
    const homeKey = `${cx},${cy}`;
    let home = buckets.get(homeKey);
    if (!home) {
      home = [];
      buckets.set(homeKey, home);
    }
    home.push(idx);
    return idx;
  };

  // Detect proper intersections for virtual splitting (source segments stay untouched)
  const splitParams: { t: number; nodeId: number }[][] = polySegments.map(() => []);
  for (let i = 0; i < polySegments.length; i++) {
    for (let j = i + 1; j < polySegments.length; j++) {
      const li = polySegments[i];
      const lj = polySegments[j];
      if (
        (li.startVertexId && (li.startVertexId === lj.startVertexId || li.startVertexId === lj.endVertexId)) ||
        (li.endVertexId && (li.endVertexId === lj.startVertexId || li.endVertexId === lj.endVertexId))
      ) {
        continue;
      }
      if (li.sourceId === lj.sourceId) continue;
      const hit = properLineIntersection(li.a, li.b, lj.a, lj.b, eps);
      if (!hit) continue;
      const nId = getNode(hit.p);
      splitParams[i].push({ t: hit.t, nodeId: nId });
      splitParams[j].push({ t: hit.u, nodeId: nId });
      virtualSplits.push({
        segmentIds: [li.sourceId, lj.sourceId],
        point: [hit.p.x, hit.p.y],
      });
      diagnostics.push({
        code: 'SELF_INTERSECTION',
        message: `Segments "${li.sourceId}" and "${lj.sourceId}" cross; virtually split during extraction.`,
        entityIds: [li.sourceId, lj.sourceId],
        at: [hit.p.x, hit.p.y],
      });
    }
  }

  // Detect endpoint-on-segment T-junctions and split the host segment virtually (#5165)
  const seenTJunctions = new Set<string>();
  for (let i = 0; i < polySegments.length; i++) {
    const seg = polySegments[i];
    const dx = seg.b.x - seg.a.x;
    const dy = seg.b.y - seg.a.y;
    const lenSq = dx * dx + dy * dy;
    const segLen = Math.sqrt(lenSq);
    if (segLen <= eps) continue;
    const minX = Math.min(seg.a.x, seg.b.x) - eps;
    const maxX = Math.max(seg.a.x, seg.b.x) + eps;
    const minY = Math.min(seg.a.y, seg.b.y) - eps;
    const maxY = Math.max(seg.a.y, seg.b.y) + eps;
    const tMargin = eps / segLen;

    for (const ep of sourceEndpoints) {
      if (ep.sourceId === seg.sourceId) continue;
      const p = ep.pt;
      if (p.x < minX || p.x > maxX || p.y < minY || p.y > maxY) continue;
      const t = ((p.x - seg.a.x) * dx + (p.y - seg.a.y) * dy) / lenSq;
      if (t <= tMargin || t >= 1 - tMargin) continue;
      const projX = seg.a.x + t * dx;
      const projY = seg.a.y + t * dy;
      const distSq = (p.x - projX) * (p.x - projX) + (p.y - projY) * (p.y - projY);
      if (distSq > eps2) continue;

      const nId = getNode(p);
      splitParams[i].push({ t, nodeId: nId });
      const tjKey = `${seg.sourceId}|${ep.sourceId}|${nId}`;
      if (!seenTJunctions.has(tjKey)) {
        seenTJunctions.add(tjKey);
        virtualSplits.push({
          segmentIds: [seg.sourceId, ep.sourceId],
          point: [p.x, p.y],
        });
      }
    }
  }

  // Build virtual planar edge list
  const edges: VirtualEdge[] = [];
  for (let i = 0; i < polySegments.length; i++) {
    const seg = polySegments[i];
    const startNode = getNode(seg.a);
    const endNode = getNode(seg.b);
    const stops = [
      { t: 0, nodeId: startNode },
      ...splitParams[i],
      { t: 1, nodeId: endNode },
    ].sort((x, y) => x.t - y.t);
    for (let k = 0; k < stops.length - 1; k++) {
      const u = stops[k].nodeId;
      const v = stops[k + 1].nodeId;
      if (u === v) continue;
      const dt = Math.max(0, stops[k + 1].t - stops[k].t);
      const isUnsplit = stops.length === 2;
      const edgeLen = isUnsplit
        ? seg.exactLength
        : seg.areaCorrection !== 0
          ? seg.exactLength * dt
          : Math.hypot(nodes[v].x - nodes[u].x, nodes[v].y - nodes[u].y);
      edges.push({
        sourceId: seg.sourceId,
        a: u,
        b: v,
        areaCorrection: isUnsplit ? seg.areaCorrection : seg.areaCorrection * dt,
        exactLength: edgeLen,
      });
    }
  }

  // Detect open endpoints and micro gaps on the unpruned edge graph
  const degree = new Map<number, number>();
  const sourceByNode = new Map<number, string[]>();
  for (const e of edges) {
    degree.set(e.a, (degree.get(e.a) ?? 0) + 1);
    degree.set(e.b, (degree.get(e.b) ?? 0) + 1);
    if (!sourceByNode.has(e.a)) sourceByNode.set(e.a, []);
    if (!sourceByNode.has(e.b)) sourceByNode.set(e.b, []);
    sourceByNode.get(e.a)!.push(e.sourceId);
    sourceByNode.get(e.b)!.push(e.sourceId);
  }
  const openNodes: number[] = [];
  for (const [nodeId, deg] of degree.entries()) {
    if (deg === 1) {
      openNodes.push(nodeId);
      const p = nodes[nodeId];
      diagnostics.push({
        code: 'OPEN_ENDPOINT',
        message: `Open endpoint with degree 1 at (${p.x.toFixed(3)}, ${p.y.toFixed(3)}).`,
        entityIds: [...new Set(sourceByNode.get(nodeId) ?? [])],
        at: [p.x, p.y],
      });
    }
  }
  for (let i = 0; i < openNodes.length; i++) {
    for (let j = i + 1; j < openNodes.length; j++) {
      const p = nodes[openNodes[i]];
      const q = nodes[openNodes[j]];
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d > eps && d <= gapTol) {
        diagnostics.push({
          code: 'MICRO_GAP',
          message: `Micro gap of ${d.toFixed(5)} mm between open endpoints.`,
          entityIds: [
            ...new Set([
              ...(sourceByNode.get(openNodes[i]) ?? []),
              ...(sourceByNode.get(openNodes[j]) ?? []),
            ]),
          ],
          at: [(p.x + q.x) * 0.5, (p.y + q.y) * 0.5],
        });
      }
    }
  }

  // Iteratively prune degree-1 dangling spurs/filaments before DCEL face extraction (#5165)
  // so inward spurs do not inflate closed face perimeters or pollute boundarySegmentIds.
  const activeEdge = new Uint8Array(edges.length).fill(1);
  const pruneDeg = new Map<number, number>(degree);
  const incidentEdges = new Map<number, number[]>();
  for (let ei = 0; ei < edges.length; ei++) {
    const e = edges[ei];
    let la = incidentEdges.get(e.a);
    if (!la) { la = []; incidentEdges.set(e.a, la); }
    la.push(ei);
    let lb = incidentEdges.get(e.b);
    if (!lb) { lb = []; incidentEdges.set(e.b, lb); }
    lb.push(ei);
  }
  const pruneQueue: number[] = [...openNodes];
  let pqHead = 0;
  while (pqHead < pruneQueue.length) {
    const u = pruneQueue[pqHead++];
    if ((pruneDeg.get(u) ?? 0) !== 1) continue;
    for (const ei of incidentEdges.get(u) ?? []) {
      if (!activeEdge[ei]) continue;
      activeEdge[ei] = 0;
      const e = edges[ei];
      const other = e.a === u ? e.b : e.a;
      pruneDeg.set(u, 0);
      const nextDeg = (pruneDeg.get(other) ?? 0) - 1;
      pruneDeg.set(other, nextDeg);
      if (nextDeg === 1) pruneQueue.push(other);
    }
  }
  const closedEdges = edges.filter((_, ei) => activeEdge[ei] === 1);

  // Half-edge DCEL leftmost-turn walk to extract bounded CCW faces
  interface HalfEdge {
    readonly id: number;
    readonly from: number;
    readonly to: number;
    readonly sourceId: string;
    readonly angle: number;
    readonly twin: number;
    readonly areaCorrection: number;
    readonly exactLength: number;
  }
  const halfEdges: HalfEdge[] = [];
  const outgoing = new Map<number, number[]>();
  for (const e of closedEdges) {
    const pa = nodes[e.a];
    const pb = nodes[e.b];
    const h0 = halfEdges.length;
    const h1 = h0 + 1;
    halfEdges.push({
      id: h0,
      from: e.a,
      to: e.b,
      sourceId: e.sourceId,
      angle: Math.atan2(pb.y - pa.y, pb.x - pa.x),
      twin: h1,
      areaCorrection: e.areaCorrection,
      exactLength: e.exactLength,
    });
    halfEdges.push({
      id: h1,
      from: e.b,
      to: e.a,
      sourceId: e.sourceId,
      angle: Math.atan2(pa.y - pb.y, pa.x - pb.x),
      twin: h0,
      areaCorrection: -e.areaCorrection,
      exactLength: e.exactLength,
    });
    if (!outgoing.has(e.a)) outgoing.set(e.a, []);
    if (!outgoing.has(e.b)) outgoing.set(e.b, []);
    outgoing.get(e.a)!.push(h0);
    outgoing.get(e.b)!.push(h1);
  }
  for (const list of outgoing.values()) {
    list.sort((a, b) => halfEdges[a].angle - halfEdges[b].angle);
  }

  const nextHalfEdge = (heId: number): number => {
    const he = halfEdges[heId];
    const list = outgoing.get(he.to);
    if (!list || list.length === 0) return -1;
    const twinIdx = list.indexOf(he.twin);
    if (twinIdx < 0) return -1;
    // Choose the immediately preceding outgoing angle (leftmost turn -> CCW interior face)
    const nextIdx = (twinIdx - 1 + list.length) % list.length;
    return list[nextIdx];
  };

  interface RawRegion {
    area: number;
    perimeter: number;
    boundarySegmentIds: string[];
    poly: Pt[];
    sample: Pt;
  }
  const rawRegions: RawRegion[] = [];
  const visited = new Uint8Array(halfEdges.length);

  for (let start = 0; start < halfEdges.length; start++) {
    if (visited[start]) continue;
    const cycle: number[] = [];
    let cur = start;
    let guard = 0;
    while (cur >= 0 && !visited[cur] && guard < halfEdges.length + 1) {
      visited[cur] = 1;
      cycle.push(cur);
      cur = nextHalfEdge(cur);
      guard += 1;
    }
    if (cur !== start || cycle.length < 3) continue;
    const poly = cycle.map(id => nodes[halfEdges[id].from]);
    const polySa = signedArea(poly);
    let arcCorr = 0;
    let perim = 0;
    for (const id of cycle) {
      arcCorr += halfEdges[id].areaCorrection;
      perim += halfEdges[id].exactLength;
    }
    const sa = polySa + arcCorr;
    const segIds = [...new Set(cycle.map(id => halfEdges[id].sourceId))].sort();
    if (Math.abs(sa) <= areaTol) {
      diagnostics.push({
        code: 'ZERO_AREA_REGION',
        message: 'Degenerate zero-area region detected.',
        entityIds: segIds,
        at: [poly[0].x, poly[0].y],
      });
      continue;
    }
    if (sa < 0) continue; // Outer unbounded face (CW)
    const sample = findInteriorSamplePoint(poly);
    rawRegions.push({
      area: sa,
      perimeter: perim,
      boundarySegmentIds: segIds,
      poly,
      sample,
    });
  }

  // Add closed circle regions with exact analytic area & perimeter
  for (const c of circleSegments) {
    const poly: Pt[] = [];
    for (let k = 0; k < circleSamples; k++) {
      const ang = (2 * Math.PI * k) / circleSamples;
      poly.push({ x: c.center.x + c.r * Math.cos(ang), y: c.center.y + c.r * Math.sin(ang) });
    }
    rawRegions.push({
      area: Math.PI * c.r * c.r,
      perimeter: 2 * Math.PI * c.r,
      boundarySegmentIds: [c.seg.id],
      poly,
      sample: { x: c.center.x, y: c.center.y },
    });
  }

  // Sort largest area first for deterministic IDs & parent resolution
  rawRegions.sort((a, b) => b.area - a.area);
  const ids = rawRegions.map((_, idx) => `r${idx + 1}`);
  const parentIdx = rawRegions.map(() => -1);
  const depths = rawRegions.map(() => 0);

  for (let i = 0; i < rawRegions.length; i++) {
    let bestParent = -1;
    let bestArea = Infinity;
    for (let j = 0; j < i; j++) {
      if (rawRegions[j].area <= rawRegions[i].area + areaTol) continue;
      if (pointInPolygon(rawRegions[i].sample, rawRegions[j].poly) && rawRegions[j].area < bestArea) {
        bestArea = rawRegions[j].area;
        bestParent = j;
      }
    }
    if (bestParent >= 0) {
      parentIdx[i] = bestParent;
      depths[i] = depths[bestParent] + 1;
    }
  }

  const children: string[][] = rawRegions.map(() => []);
  const childAreaSum: number[] = rawRegions.map(() => 0);
  for (let i = 0; i < rawRegions.length; i++) {
    const p = parentIdx[i];
    if (p >= 0) {
      children[p].push(ids[i]);
      childAreaSum[p] += rawRegions[i].area;
    }
  }

  const regions: ExtractedRegion[] = rawRegions.map((r, i) => ({
    id: ids[i],
    area: r.area,
    netArea: Math.max(0, r.area - childAreaSum[i]),
    perimeter: r.perimeter,
    boundarySegmentIds: r.boundarySegmentIds,
    depth: depths[i],
    isHole: depths[i] % 2 === 1,
    parentRegionId: parentIdx[i] >= 0 ? ids[parentIdx[i]] : null,
    holeRegionIds: children[i],
    samplePoint: [r.sample.x, r.sample.y] as const,
    polygon: r.poly.map(p => [p.x, p.y] as const),
  }));

  return { regions, diagnostics, virtualSplits };
}
