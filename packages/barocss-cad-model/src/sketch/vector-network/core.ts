// Vector Network Planar Graph Engine (#3513) — Construction, Topology & Region Arrangement.
import type { CurveSegment2 } from '@barocss/cad';
import {
  bezierPolesToCurveSegment,
  detectCurveRegions,
  type DetectedSketchRegion,
} from '../autoRegions';
import { arcOf, type P2 } from '../profile';
import type {
  VectorNetwork,
  VectorNetworkEdge,
  VectorNetworkEdgeKind,
  VectorNetworkVertex,
} from './types';
import {
  VN_EPS,
  vn_computeCornerFillet,
  vn_dist,
  vn_lerp2,
  vn_nextId,
  vn_vertexMap,
  type VnCornerFilletInfo,
} from './geometry';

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
