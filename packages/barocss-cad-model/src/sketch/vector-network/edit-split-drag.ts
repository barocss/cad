// Vector Network Planar Graph Engine (#3513) — Edge Splitting, Branching & Constrained Vertex Drag.
import {
  solveGcs2D,
  type GcsConstraint2,
  type GcsLine2,
  type GcsPoint2,
} from '@barocss/cad';
import { arcOf, type P2 } from '../profile';
import type {
  VectorNetwork,
  VectorNetworkBranchResult,
  VectorNetworkDragOptions,
  VectorNetworkDragResult,
  VectorNetworkEdge,
  VectorNetworkEdgeKind,
  VectorNetworkSplitResult,
  VectorNetworkVertex,
} from './types';
import {
  vn_clamp,
  vn_closestTOnArc,
  vn_closestTOnBezier,
  vn_closestTOnLine,
  vn_lerp2,
  vn_nextId,
  vn_subdivideCubicBezier,
  vn_vertexMap,
  vn_vertexPt,
} from './geometry';
import {
  addNetworkEdge,
  addNetworkVertex,
  detectVectorNetworkRegions,
  vertexDegree,
} from './core';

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

/**
 * Drags any vertex (including arbitrary-degree branching hubs) toward `targetPoint`:
 * - Translates all attached Bézier control handles by their endpoint's delta (rubber-band feel).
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
