// Planar region extraction from a vector-network-compatible sketch graph:
// - Excludes construction segments from region boundaries.
// - Supports exact line arrangements (with virtual intersection splitting that leaves source IDs immutable)
//   and closed circle self-loops.
// - Classifies nesting depth (outer / hole / island) and reports netArea.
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

interface VirtualEdge {
  readonly sourceId: string;
  readonly a: number;
  readonly b: number;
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

function polyPerimeter(poly: readonly Pt[]): number {
  let total = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    total += Math.hypot(q.x - p.x, q.y - p.y);
  }
  return total;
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

/**
 * Extract closed planar regions, nesting depth (outer/hole/island), virtual splits, and diagnostics
 * without mutating the input graph or its persistent segment IDs.
 */
export function extractPlanarRegions(
  graph: PlanarGraphInput,
  options: RegionExtractionOptions = {},
): RegionExtractionResult {
  const eps = options.mergeTolerance ?? 1e-6;
  const gapTol = options.gapTolerance ?? 1e-2;
  const areaTol = options.areaTolerance ?? 1e-6;
  const circleSamples = Math.max(24, options.circleSamples ?? 64);

  const vertexById = new Map<string, PlanarVertex>();
  for (const v of graph.vertices) vertexById.set(v.id, v);

  const diagnostics: RegionDiagnostic[] = [];
  const virtualSplits: VirtualSplit[] = [];

  const active = graph.segments.filter(s => !s.construction);
  const lineSegments: { seg: PlanarSegment; a: Pt; b: Pt }[] = [];
  const circleSegments: { seg: PlanarSegment; center: Pt; r: number }[] = [];

  // Duplicate endpoint check for non-construction lines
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
      lineSegments.push({ seg, a: { x: va.x, y: va.y }, b: { x: vb.x, y: vb.y } });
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

  // Virtual node pool (coordinates quantized by eps)
  const nodes: Pt[] = [];
  const nodeIndexByKey = new Map<string, number>();
  const getNode = (p: Pt): number => {
    const kx = Math.round(p.x / eps);
    const ky = Math.round(p.y / eps);
    const key = `${kx},${ky}`;
    const found = nodeIndexByKey.get(key);
    if (found !== undefined) return found;
    const idx = nodes.length;
    nodes.push({ x: p.x, y: p.y });
    nodeIndexByKey.set(key, idx);
    return idx;
  };

  // Detect proper intersections for virtual splitting (source segments stay untouched)
  const splitParams: { t: number; nodeId: number }[][] = lineSegments.map(() => []);
  for (let i = 0; i < lineSegments.length; i++) {
    for (let j = i + 1; j < lineSegments.length; j++) {
      const li = lineSegments[i];
      const lj = lineSegments[j];
      if (
        li.seg.startVertexId === lj.seg.startVertexId ||
        li.seg.startVertexId === lj.seg.endVertexId ||
        li.seg.endVertexId === lj.seg.startVertexId ||
        li.seg.endVertexId === lj.seg.endVertexId
      ) {
        continue;
      }
      const hit = properLineIntersection(li.a, li.b, lj.a, lj.b, eps);
      if (!hit) continue;
      const nId = getNode(hit.p);
      splitParams[i].push({ t: hit.t, nodeId: nId });
      splitParams[j].push({ t: hit.u, nodeId: nId });
      virtualSplits.push({
        segmentIds: [li.seg.id, lj.seg.id],
        point: [hit.p.x, hit.p.y],
      });
      diagnostics.push({
        code: 'SELF_INTERSECTION',
        message: `Segments "${li.seg.id}" and "${lj.seg.id}" cross; virtually split during extraction.`,
        entityIds: [li.seg.id, lj.seg.id],
        at: [hit.p.x, hit.p.y],
      });
    }
  }

  // Build virtual planar edge list
  const edges: VirtualEdge[] = [];
  for (let i = 0; i < lineSegments.length; i++) {
    const { seg, a, b } = lineSegments[i];
    const startNode = getNode(a);
    const endNode = getNode(b);
    const stops = [
      { t: 0, nodeId: startNode },
      ...splitParams[i],
      { t: 1, nodeId: endNode },
    ].sort((x, y) => x.t - y.t);
    for (let k = 0; k < stops.length - 1; k++) {
      const u = stops[k].nodeId;
      const v = stops[k + 1].nodeId;
      if (u === v) continue;
      edges.push({ sourceId: seg.id, a: u, b: v });
    }
  }

  // Detect open endpoints and micro gaps (non-construction line vertices)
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

  // Half-edge DCEL leftmost-turn walk to extract bounded CCW faces
  interface HalfEdge {
    readonly id: number;
    readonly from: number;
    readonly to: number;
    readonly sourceId: string;
    readonly angle: number;
    readonly twin: number;
  }
  const halfEdges: HalfEdge[] = [];
  const outgoing = new Map<number, number[]>();
  for (const e of edges) {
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
    });
    halfEdges.push({
      id: h1,
      from: e.b,
      to: e.a,
      sourceId: e.sourceId,
      angle: Math.atan2(pa.y - pb.y, pa.x - pb.x),
      twin: h0,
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
    const sa = signedArea(poly);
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
    const cx = poly.reduce((s, p) => s + p.x, 0) / poly.length;
    const cy = poly.reduce((s, p) => s + p.y, 0) / poly.length;
    rawRegions.push({
      area: sa,
      perimeter: polyPerimeter(poly),
      boundarySegmentIds: segIds,
      poly,
      sample: { x: cx, y: cy },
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
