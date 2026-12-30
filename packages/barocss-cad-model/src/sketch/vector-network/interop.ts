// Vector Network Planar Graph Engine (#3558) — Lossless SketchShape <-> VectorNetwork Conversion.
import { wellFormedBezier, wellFormedBezierSegment } from '../bezier';
import { slotSegments, type P2 } from '../profile';
import { loopShape } from '../reopen';
import type { SketchBezierSegment, SketchShape } from '../types';
import type { VectorNetwork, VectorNetworkEdge, VectorNetworkVertex } from './types';
import { VN_EPS, vn_findOrCreateWeldedVertex, vn_vertexMap } from './geometry';
import { detectVectorNetworkRegions } from './core';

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
