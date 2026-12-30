// Vector Network Planar Graph Engine (#3513) — Edge Bending, Corner Radius & Smart/Heal Delete.
import { arcOf, bulgeThrough, type P2 } from '../profile';
import type {
  VectorNetwork,
  VectorNetworkBendOptions,
  VectorNetworkBendResult,
  VectorNetworkDeleteResult,
  VectorNetworkEdge,
  VectorNetworkVertex,
} from './types';
import {
  vn_bulgeForRadius,
  vn_nextId,
  vn_vertexMap,
  vn_vertexPt,
} from './geometry';
import {
  detectVectorNetworkRegions,
  incidentNetworkEdges,
} from './core';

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
