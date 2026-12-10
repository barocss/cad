// Declarative Topology Query Pipeline — inspired by Onshape FeatureScript (`qCreatedBy`,
// `qAdjacent`, `qTangentConnected`, `qContainsPoint`) and Build123d (`filter_by`, `sort_by`,
// `GeomType`, `Axis`, `Convexity`) (#2192 Item 1).
//
// Provides both fluent chainable builders (`queryFaces`, `queryEdges`, `queryVertices`) and a
// JSON-serializable declarative evaluator (`evaluateTopologyQuery`) so features, scripts, and AI
// agents select faces/edges/vertices by geometric, topological, and lineage semantics instead of
// brittle positional indices.
import { cross, dot, len, sub, unit } from '../core/vec3.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import type { Point } from '../types.js';
import { analyticOfFace, type AnalyticSurfaceDescriptor, type AnalyticSurfaceKind } from './analytic-descriptor.js';
import type { Brep, BrepEdge, BrepFace, BrepVertex } from './brep-core.js';

export type AxisName = 'x' | 'y' | 'z';
export type SignedAxisName = '+x' | '-x' | '+y' | '-y' | '+z' | '-z';
export type AxisSpec = AxisName | SignedAxisName | Point;
export type FaceSurfaceFilter = AnalyticSurfaceKind | 'freeform';
export type EdgeCurveKind = 'line' | 'circle' | 'arc' | 'curve';
export type EdgeConvexity = 'convex' | 'concave' | 'smooth';

export interface QueriedFace {
  readonly face: BrepFace;
  readonly id: string;
  readonly name: string;
  readonly analytic: AnalyticSurfaceDescriptor | null;
  readonly surfaceKind: FaceSurfaceFilter;
  readonly centroid: Point;
  readonly normal: Point | null;
  readonly axis: Point | null;
  readonly radius: number | null;
  readonly outward: 1 | -1 | null;
  readonly areaEstimate: number;
  readonly adjacentFaceNames: readonly string[];
  readonly edgeNames: readonly string[];
}

export interface QueriedEdge {
  readonly edge: BrepEdge;
  readonly id: string;
  readonly name: string;
  readonly curveKind: EdgeCurveKind;
  readonly start: Point;
  readonly end: Point;
  readonly midpoint: Point;
  readonly startTangent: Point;
  readonly endTangent: Point;
  readonly direction: Point | null;
  readonly axis: Point | null;
  readonly radius: number | null;
  readonly length: number;
  readonly convexity: EdgeConvexity | null;
  readonly adjacentFaceNames: readonly string[];
}

export interface QueriedVertex {
  readonly vertex: BrepVertex;
  readonly id: string;
  readonly point: Point;
  readonly incidentEdgeNames: readonly string[];
  readonly incidentFaceNames: readonly string[];
}

export interface TopologyQuerySpec {
  readonly kind: 'faces' | 'edges' | 'vertices';
  readonly surface?: FaceSurfaceFilter | readonly FaceSurfaceFilter[];
  readonly normal?: AxisSpec;
  readonly axis?: AxisSpec;
  readonly orientation?: 'boss' | 'bore' | 'convex' | 'concave';
  readonly curveKind?: EdgeCurveKind | readonly EdgeCurveKind[];
  readonly convexity?: EdgeConvexity;
  readonly minRadius?: number;
  readonly maxRadius?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly minArea?: number;
  readonly maxArea?: number;
  readonly createdBy?: string;
  readonly adjacentTo?: string | readonly string[];
  readonly tangentConnectedTo?: string;
  readonly containsPoint?: Point;
  readonly nearPoint?: { readonly point: Point; readonly radiusMM: number };
  readonly nearestTo?: Point;
  readonly sortBy?: 'x' | 'y' | 'z' | '-x' | '-y' | '-z' | 'area' | '-area' | 'length' | '-length' | 'radius' | '-radius';
  readonly tolDeg?: number;
  readonly tolMM?: number;
}

const AXIS_VECS: Readonly<Record<AxisName | SignedAxisName, Point>> = {
  x: [1, 0, 0],
  '+x': [1, 0, 0],
  '-x': [-1, 0, 0],
  y: [0, 1, 0],
  '+y': [0, 1, 0],
  '-y': [0, -1, 0],
  z: [0, 0, 1],
  '+z': [0, 0, 1],
  '-z': [0, 0, -1],
};

function resolveAxisVec(spec: AxisSpec): Point {
  if (typeof spec === 'string') return AXIS_VECS[spec];
  return len(spec) > 1e-12 ? unit(spec) : [0, 0, 1];
}

function entityName(entity: { readonly id: string; readonly name?: string }): string {
  return entity.name ?? entity.id;
}

function dist3(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function pointLineDistance(p: Point, origin: Point, dir: Point): number {
  const v = sub(p, origin);
  const proj = dot(v, dir);
  const px = v[0] - proj * dir[0], py = v[1] - proj * dir[1], pz = v[2] - proj * dir[2];
  return Math.hypot(px, py, pz);
}

function pointSegmentDistance(p: Point, a: Point, b: Point): number {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  if (l2 <= 1e-18) return dist3(p, a);
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2));
  return Math.hypot(p[0] - (a[0] + ab[0] * t), p[1] - (a[1] + ab[1] * t), p[2] - (a[2] + ab[2] * t));
}

function analyticDistance(a: AnalyticSurfaceDescriptor, p: Point): number {
  switch (a.kind) {
    case 'plane':
      return Math.abs(dot(sub(p, a.origin), a.normal));
    case 'cylinder':
      return Math.abs(pointLineDistance(p, a.origin, a.axis) - a.radius);
    case 'sphere':
      return Math.abs(dist3(p, a.center) - a.radius);
    case 'cone': {
      const v = sub(p, a.origin);
      const h = dot(v, a.axis);
      const rAtH = a.radius + h * Math.tan(a.halfAngle);
      const rProj = pointLineDistance(p, a.origin, a.axis);
      return Math.abs(rProj - Math.max(0, rAtH)) * Math.cos(a.halfAngle);
    }
    case 'torus': {
      const v = sub(p, a.center);
      const h = dot(v, a.axis);
      const rProj = pointLineDistance(p, a.center, a.axis);
      return Math.abs(Math.hypot(rProj - a.majorRadius, h) - a.minorRadius);
    }
  }
}

function analyticNormalAt(a: AnalyticSurfaceDescriptor, p: Point): Point | null {
  switch (a.kind) {
    case 'plane':
      return a.normal;
    case 'cylinder': {
      const v = sub(p, a.origin);
      const h = dot(v, a.axis);
      const rad: Point = [v[0] - h * a.axis[0], v[1] - h * a.axis[1], v[2] - h * a.axis[2]];
      const rl = len(rad);
      if (rl < 1e-12) return null;
      return [(rad[0] / rl) * a.outward, (rad[1] / rl) * a.outward, (rad[2] / rl) * a.outward];
    }
    case 'sphere': {
      const rad = sub(p, a.center);
      const rl = len(rad);
      if (rl < 1e-12) return null;
      return [(rad[0] / rl) * a.outward, (rad[1] / rl) * a.outward, (rad[2] / rl) * a.outward];
    }
    case 'cone': {
      const v = sub(p, a.origin);
      const h = dot(v, a.axis);
      const rad: Point = [v[0] - h * a.axis[0], v[1] - h * a.axis[1], v[2] - h * a.axis[2]];
      const rl = len(rad);
      if (rl < 1e-12) return null;
      const c = Math.cos(a.halfAngle), s = Math.sin(a.halfAngle);
      const nx = (rad[0] / rl) * c - a.axis[0] * s;
      const ny = (rad[1] / rl) * c - a.axis[1] * s;
      const nz = (rad[2] / rl) * c - a.axis[2] * s;
      const nl = Math.hypot(nx, ny, nz) || 1;
      return [(nx / nl) * a.outward, (ny / nl) * a.outward, (nz / nl) * a.outward];
    }
    case 'torus': {
      const v = sub(p, a.center);
      const h = dot(v, a.axis);
      const rad: Point = [v[0] - h * a.axis[0], v[1] - h * a.axis[1], v[2] - h * a.axis[2]];
      const rl = len(rad);
      if (rl < 1e-12) return null;
      const ringPt: Point = [
        a.center[0] + (rad[0] / rl) * a.majorRadius,
        a.center[1] + (rad[1] / rl) * a.majorRadius,
        a.center[2] + (rad[2] / rl) * a.majorRadius,
      ];
      const tube = sub(p, ringPt);
      const tl = len(tube);
      if (tl < 1e-12) return null;
      return [(tube[0] / tl) * a.outward, (tube[1] / tl) * a.outward, (tube[2] / tl) * a.outward];
    }
  }
}

interface BrepQueryIndex {
  readonly faces: readonly QueriedFace[];
  readonly faceByName: ReadonlyMap<string, QueriedFace>;
  readonly faceBoxes: ReadonlyMap<string, readonly [Point, Point]>;
  readonly edges: readonly QueriedEdge[];
  readonly edgeByName: ReadonlyMap<string, QueriedEdge>;
  readonly vertices: readonly QueriedVertex[];
  readonly createdFaceOps: ReadonlyMap<string, ReadonlySet<string>>;
  readonly createdEdgeOps: ReadonlyMap<string, ReadonlySet<string>>;
}

const queryIndexCache = new WeakMap<Brep, BrepQueryIndex>();

function buildQueryIndex(brep: Brep): BrepQueryIndex {
  const cached = queryIndexCache.get(brep);
  if (cached) return cached;

  const vertexById = new Map<string, BrepVertex>();
  for (const v of brep.vertices) vertexById.set(v.id, v);
  const loopById = new Map<string, Brep['loops'][number]>();
  for (const l of brep.loops) loopById.set(l.id, l);
  const faceById = new Map<string, BrepFace>();
  for (const f of brep.faces) faceById.set(f.id, f);

  // Map edgeId -> coedges & incident faces (preserving sense).
  const edgeCoedges = new Map<string, { readonly faceId: string; readonly sense: 'forward' | 'reversed' }[]>();
  const faceEdgeIds = new Map<string, Set<string>>();
  for (const f of brep.faces) faceEdgeIds.set(f.id, new Set<string>());

  for (const co of brep.coedges) {
    const loop = loopById.get(co.loop);
    if (!loop) continue;
    let list = edgeCoedges.get(co.edge);
    if (!list) { list = []; edgeCoedges.set(co.edge, list); }
    list.push({ faceId: loop.face, sense: co.sense });
    faceEdgeIds.get(loop.face)?.add(co.edge);
  }

  // Pre-compute analytic descriptors per face.
  const faceAnalytic = new Map<string, AnalyticSurfaceDescriptor | null>();
  for (const f of brep.faces) faceAnalytic.set(f.id, analyticOfFace(f) ?? null);

  // Build QueriedFaces (centroid, normal, area estimate, adjacency, bounding boxes).
  const faceAdj = new Map<string, Set<string>>();
  for (const f of brep.faces) faceAdj.set(f.id, new Set<string>());
  for (const list of edgeCoedges.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (list[i].faceId === list[j].faceId) continue;
        faceAdj.get(list[i].faceId)?.add(entityName(faceById.get(list[j].faceId)!));
        faceAdj.get(list[j].faceId)?.add(entityName(faceById.get(list[i].faceId)!));
      }
    }
  }

  const edgeById = new Map<string, BrepEdge>();
  for (const e of brep.edges) edgeById.set(e.id, e);
  const coedgeById = new Map<string, Brep['coedges'][number]>();
  for (const co of brep.coedges) coedgeById.set(co.id, co);

  const faces: QueriedFace[] = [];
  const faceByName = new Map<string, QueriedFace>();
  const faceBoxes = new Map<string, readonly [Point, Point]>();

  for (const f of brep.faces) {
    const name = entityName(f);
    const analytic = faceAnalytic.get(f.id) ?? null;
    const pts: Point[] = [];
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    for (const lid of f.loops) {
      const loop = loopById.get(lid);
      if (!loop) continue;
      for (const coId of loop.coedges) {
        const co = coedgeById.get(coId);
        if (!co) continue;
        const e = edgeById.get(co.edge);
        if (!e) continue;
        const [t0, t1] = curveDomain(e.curve);
        const samples = e.curve.degree === 1 && e.curve.controlPoints.length === 2 ? [t0] : [t0, t0 + (t1 - t0) * 0.25, t0 + (t1 - t0) * 0.5, t0 + (t1 - t0) * 0.75];
        for (const t of samples) {
          const p = evaluateCurve(e.curve, t);
          pts.push(p);
          if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
          if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
          if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
        }
      }
    }

    const nPts = pts.length || 1;
    const centroid: Point = [
      pts.reduce((s, p) => s + p[0], 0) / nPts,
      pts.reduce((s, p) => s + p[1], 0) / nPts,
      pts.reduce((s, p) => s + p[2], 0) / nPts,
    ];
    faceBoxes.set(name, [
      Number.isFinite(minX) ? [minX, minY, minZ] : centroid,
      Number.isFinite(maxX) ? [maxX, maxY, maxZ] : centroid,
    ]);

    // Newell area estimate on outer loop points (for planar & approximate curved area sorting).
    let areaEstimate = 0;
    const outerLoop = f.loops.length ? loopById.get(f.loops[0]) : undefined;
    if (outerLoop && outerLoop.coedges.length >= 3) {
      const ring: Point[] = [];
      for (const coId of outerLoop.coedges) {
        const co = coedgeById.get(coId);
        if (!co) continue;
        const e = edgeById.get(co.edge);
        if (!e) continue;
        const vId = co.sense === 'reversed' ? e.vertices[1] : e.vertices[0];
        const v = vertexById.get(vId);
        if (v) ring.push(v.point);
      }
      if (ring.length >= 3) {
        let nx = 0, ny = 0, nz = 0;
        const p0 = ring[0];
        for (let i = 1; i + 1 < ring.length; i++) {
          const c = cross(sub(ring[i], p0), sub(ring[i + 1], p0));
          nx += c[0]; ny += c[1]; nz += c[2];
        }
        areaEstimate = 0.5 * Math.hypot(nx, ny, nz);
      }
    }
    if (areaEstimate <= 1e-9 && analytic && (analytic.kind === 'cylinder' || analytic.kind === 'sphere')) {
      const spanZ = Number.isFinite(maxZ) ? Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) : 1;
      areaEstimate = analytic.kind === 'sphere' ? 4 * Math.PI * analytic.radius * analytic.radius : 2 * Math.PI * analytic.radius * spanZ;
    }

    const normal = analytic?.kind === 'plane' ? analytic.normal : null;
    const axis = analytic
      ? analytic.kind === 'plane'
        ? analytic.normal
        : analytic.kind === 'cylinder' || analytic.kind === 'cone' || analytic.kind === 'torus'
          ? analytic.axis
          : null
      : null;
    const radius = analytic
      ? analytic.kind === 'cylinder' || analytic.kind === 'cone' || analytic.kind === 'sphere'
        ? analytic.radius
        : analytic.kind === 'torus'
          ? analytic.minorRadius
          : null
      : null;
    const outward = analytic && analytic.kind !== 'plane' ? analytic.outward : null;

    const eNames = [...(faceEdgeIds.get(f.id) ?? [])].map(eid => entityName(edgeById.get(eid)!)).sort();
    const qf: QueriedFace = {
      face: f,
      id: f.id,
      name,
      analytic,
      surfaceKind: analytic ? analytic.kind : 'freeform',
      centroid,
      normal,
      axis,
      radius,
      outward,
      areaEstimate,
      adjacentFaceNames: [...(faceAdj.get(f.id) ?? [])].sort(),
      edgeNames: eNames,
    };
    faces.push(qf);
    faceByName.set(name, qf);
  }

  // Build QueriedEdges (curve classification, length, tangents, radius, dihedral convexity).
  const edges: QueriedEdge[] = [];
  const edgeByName = new Map<string, QueriedEdge>();
  const vertexEdges = new Map<string, Set<string>>();
  const vertexFaces = new Map<string, Set<string>>();
  for (const v of brep.vertices) {
    vertexEdges.set(v.id, new Set<string>());
    vertexFaces.set(v.id, new Set<string>());
  }

  for (const e of brep.edges) {
    const name = entityName(e);
    const [t0, t1] = curveDomain(e.curve);
    const start = vertexById.get(e.vertices[0])?.point ?? evaluateCurve(e.curve, t0);
    const end = vertexById.get(e.vertices[1])?.point ?? evaluateCurve(e.curve, t1);
    const mid = evaluateCurve(e.curve, 0.5 * (t0 + t1));

    const sampleN = e.curve.degree === 1 && e.curve.controlPoints.length === 2 ? 2 : 16;
    let length = 0;
    let prev = evaluateCurve(e.curve, t0);
    for (let k = 1; k <= sampleN; k++) {
      const cur = evaluateCurve(e.curve, t0 + ((t1 - t0) * k) / sampleN);
      length += dist3(prev, cur);
      prev = cur;
    }

    const dt = (t1 - t0) * 1e-4;
    const pStartNext = evaluateCurve(e.curve, t0 + dt);
    const pEndPrev = evaluateCurve(e.curve, t1 - dt);
    const startTangent = len(sub(pStartNext, start)) > 1e-12 ? unit(sub(pStartNext, start)) : [1, 0, 0] as Point;
    const endTangent = len(sub(end, pEndPrev)) > 1e-12 ? unit(sub(end, pEndPrev)) : startTangent;

    // Classify curve kind (line vs circle/arc vs general curve) & compute axis/radius when circular.
    const chord = sub(end, start);
    const chordLen = len(chord);
    let curveKind: EdgeCurveKind = 'curve';
    let direction: Point | null = null;
    let axis: Point | null = null;
    let radius: number | null = null;

    if (e.curve.degree === 1 && e.curve.controlPoints.length === 2) {
      curveKind = 'line';
      direction = chordLen > 1e-12 ? unit(chord) : startTangent;
      axis = direction;
    } else if (chordLen > 1e-9 && pointSegmentDistance(mid, start, end) <= 1e-5 * Math.max(1, chordLen) && Math.abs(length - chordLen) <= 1e-4 * chordLen) {
      curveKind = 'line';
      direction = unit(chord);
      axis = direction;
    } else {
      // Check circularity via 3-point circumcircle (start, q1, mid, q3).
      const pA = evaluateCurve(e.curve, t0);
      const pB = evaluateCurve(e.curve, t0 + (t1 - t0) / 3);
      const pC = evaluateCurve(e.curve, t0 + (2 * (t1 - t0)) / 3);
      const u = sub(pB, pA), v = sub(pC, pA);
      const nVec = cross(u, v);
      const nLen = len(nVec);
      if (nLen > 1e-10) {
        const nUnit = unit(nVec);
        const uu = dot(u, u), vv = dot(v, v);
        const num = sub(
          [cross(nVec, u)[0] * vv, cross(nVec, u)[1] * vv, cross(nVec, u)[2] * vv],
          [cross(nVec, v)[0] * uu, cross(nVec, v)[1] * uu, cross(nVec, v)[2] * uu],
        );
        const denom = 2 * nLen * nLen;
        const center: Point = [pA[0] + num[0] / denom, pA[1] + num[1] / denom, pA[2] + num[2] / denom];
        const rEst = dist3(center, pA);
        let maxRadErr = 0;
        for (let k = 1; k <= 8; k++) {
          const pk = evaluateCurve(e.curve, t0 + ((t1 - t0) * k) / 8);
          const err = Math.abs(dist3(center, pk) - rEst);
          const planeErr = Math.abs(dot(sub(pk, pA), nUnit));
          maxRadErr = Math.max(maxRadErr, err, planeErr);
        }
        if (rEst > 1e-6 && maxRadErr <= Math.max(1e-4, 1e-3 * rEst)) {
          const closed = dist3(start, end) <= Math.max(1e-5, 1e-4 * rEst);
          curveKind = closed ? 'circle' : 'arc';
          radius = rEst;
          axis = nUnit;
        }
      }
    }

    const cos = edgeCoedges.get(e.id) ?? [];
    const adjFaceNames = [...new Set(cos.map(co => entityName(faceById.get(co.faceId)!)))].sort();

    // Compute exact dihedral convexity for manifold 2-face edges.
    let convexity: EdgeConvexity | null = null;
    if (cos.length === 2 && cos[0].faceId !== cos[1].faceId) {
      const a0 = faceAnalytic.get(cos[0].faceId);
      const a1 = faceAnalytic.get(cos[1].faceId);
      if (a0 && a1) {
        const n0 = analyticNormalAt(a0, mid);
        const n1 = analyticNormalAt(a1, mid);
        if (n0 && n1) {
          const midDt = (t1 - t0) * 1e-4;
          const tMidRaw = sub(evaluateCurve(e.curve, 0.5 * (t0 + t1) + midDt), evaluateCurve(e.curve, 0.5 * (t0 + t1) - midDt));
          if (len(tMidRaw) > 1e-12) {
            const tEdge = unit(tMidRaw);
            // Coedge 0 travels along +tEdge if forward, -tEdge if reversed.
            const t0Dir: Point = cos[0].sense === 'forward' ? tEdge : [-tEdge[0], -tEdge[1], -tEdge[2]];
            // On a CCW face with outward normal n0, `n0 × t0Dir` points into face 0's interior.
            // Face 1 lies on the opposite side of t0Dir, so if `dot(n0 × n1, t0Dir) > 0` the dihedral is convex!
            const sinDihedral = dot(cross(n0, n1), t0Dir);
            if (Math.abs(sinDihedral) < 1e-3 && dot(n0, n1) > 0.999) {
              convexity = 'smooth';
            } else {
              convexity = sinDihedral > 0 ? 'convex' : 'concave';
            }
          }
        }
      }
    }

    const qe: QueriedEdge = {
      edge: e,
      id: e.id,
      name,
      curveKind,
      start,
      end,
      midpoint: mid,
      startTangent,
      endTangent,
      direction,
      axis,
      radius,
      length,
      convexity,
      adjacentFaceNames: adjFaceNames,
    };
    edges.push(qe);
    edgeByName.set(name, qe);

    for (const vid of e.vertices) {
      vertexEdges.get(vid)?.add(name);
      for (const fn of adjFaceNames) vertexFaces.get(vid)?.add(fn);
    }
  }

  const vertices: QueriedVertex[] = brep.vertices.map(v => ({
    vertex: v,
    id: v.id,
    point: v.point,
    incidentEdgeNames: [...(vertexEdges.get(v.id) ?? [])].sort(),
    incidentFaceNames: [...(vertexFaces.get(v.id) ?? [])].sort(),
  }));

  // Index lineage `opId` creation/generation provenance.
  const createdFaceOps = new Map<string, Set<string>>();
  const createdEdgeOps = new Map<string, Set<string>>();
  for (const entry of brep.lineage?.entries ?? []) {
    if (entry.relation !== 'generated' && entry.relation !== 'modified' && entry.relation !== 'split' && entry.relation !== 'merged') continue;
    const map = entry.entityKind === 'edge' ? createdEdgeOps : createdFaceOps;
    for (const tid of entry.targetEntityIds) {
      let set = map.get(tid);
      if (!set) { set = new Set<string>(); map.set(tid, set); }
      set.add(entry.opId);
    }
  }

  const index: BrepQueryIndex = {
    faces,
    faceByName,
    faceBoxes,
    edges,
    edgeByName,
    vertices,
    createdFaceOps,
    createdEdgeOps,
  };
  queryIndexCache.set(brep, index);
  return index;
}

function createdByMatches(entityId: string, opIdOrPrefix: string, lineageMap: ReadonlyMap<string, ReadonlySet<string>>): boolean {
  if (entityId === opIdOrPrefix || entityId.startsWith(`${opIdOrPrefix}.`)) return true;
  const ops = lineageMap.get(entityId);
  if (!ops) return false;
  for (const op of ops) {
    if (op === opIdOrPrefix || op.startsWith(`${opIdOrPrefix}.`) || op.startsWith(`${opIdOrPrefix}_`)) return true;
  }
  return false;
}

/** Fluent chainable face query builder (Onshape FeatureScript + Build123d style). */
export class FaceQuery {
  readonly #index: BrepQueryIndex;
  readonly #items: readonly QueriedFace[];

  constructor(index: BrepQueryIndex, items?: readonly QueriedFace[]) {
    this.#index = index;
    this.#items = items ?? index.faces;
  }

  #next(items: readonly QueriedFace[]): FaceQuery {
    return new FaceQuery(this.#index, items);
  }

  bySurface(kind: FaceSurfaceFilter | readonly FaceSurfaceFilter[]): FaceQuery {
    const allowed = new Set(Array.isArray(kind) ? kind : [kind]);
    return this.#next(this.#items.filter(f => allowed.has(f.surfaceKind)));
  }

  byNormal(dir: AxisSpec, tolDeg = 1): FaceQuery {
    const target = resolveAxisVec(dir);
    const minCos = Math.cos((tolDeg * Math.PI) / 180);
    return this.#next(this.#items.filter(f => f.normal !== null && dot(f.normal, target) >= minCos));
  }

  byAxis(axis: AxisSpec, tolDeg = 1): FaceQuery {
    const target = resolveAxisVec(axis);
    const minCos = Math.cos((tolDeg * Math.PI) / 180);
    return this.#next(this.#items.filter(f => f.axis !== null && Math.abs(dot(f.axis, target)) >= minCos));
  }

  byOrientation(mode: 'boss' | 'bore' | 'convex' | 'concave'): FaceQuery {
    const want: 1 | -1 = mode === 'boss' || mode === 'convex' ? 1 : -1;
    return this.#next(this.#items.filter(f => f.outward === want));
  }

  byRadius(min: number, max = Infinity): FaceQuery {
    return this.#next(this.#items.filter(f => f.radius !== null && f.radius >= min - 1e-9 && f.radius <= max + 1e-9));
  }

  byArea(min: number, max = Infinity): FaceQuery {
    return this.#next(this.#items.filter(f => f.areaEstimate >= min - 1e-9 && f.areaEstimate <= max + 1e-9));
  }

  byCreatedBy(opIdOrPrefix: string): FaceQuery {
    return this.#next(this.#items.filter(f => createdByMatches(f.name, opIdOrPrefix, this.#index.createdFaceOps)));
  }

  byAdjacentTo(faceNames: string | readonly string[]): FaceQuery {
    const seeds = new Set(Array.isArray(faceNames) ? faceNames : [faceNames]);
    return this.#next(this.#items.filter(f => !seeds.has(f.name) && f.adjacentFaceNames.some(adj => seeds.has(adj))));
  }

  byContainsPoint(point: Point, tolMM = 1e-3): FaceQuery {
    return this.#next(this.#items.filter(f => {
      const box = this.#index.faceBoxes.get(f.name);
      if (box) {
        const [lo, hi] = box;
        if (
          point[0] < lo[0] - tolMM || point[0] > hi[0] + tolMM
          || point[1] < lo[1] - tolMM || point[1] > hi[1] + tolMM
          || point[2] < lo[2] - tolMM || point[2] > hi[2] + tolMM
        ) return false;
      }
      if (f.analytic) return analyticDistance(f.analytic, point) <= tolMM;
      return dist3(f.centroid, point) <= tolMM;
    }));
  }

  byName(pattern: string | RegExp): FaceQuery {
    return this.#next(this.#items.filter(f => (typeof pattern === 'string' ? f.name.includes(pattern) : pattern.test(f.name))));
  }

  where(predicate: (face: QueriedFace) => boolean): FaceQuery {
    return this.#next(this.#items.filter(predicate));
  }

  sortBy(metric: 'x' | 'y' | 'z' | '-x' | '-y' | '-z' | 'area' | '-area' | 'radius' | '-radius' | ((f: QueriedFace) => number)): FaceQuery {
    const keyOf = (f: QueriedFace): number => {
      if (typeof metric === 'function') return metric(f);
      switch (metric) {
        case 'x': return f.centroid[0];
        case '-x': return -f.centroid[0];
        case 'y': return f.centroid[1];
        case '-y': return -f.centroid[1];
        case 'z': return f.centroid[2];
        case '-z': return -f.centroid[2];
        case 'area': return f.areaEstimate;
        case '-area': return -f.areaEstimate;
        case 'radius': return f.radius ?? Infinity;
        case '-radius': return -(f.radius ?? -Infinity);
      }
    };
    return this.#next([...this.#items].sort((a, b) => keyOf(a) - keyOf(b) || a.name.localeCompare(b.name)));
  }

  nearestTo(point: Point): QueriedFace | null {
    if (this.#items.length === 0) return null;
    let best = this.#items[0], bestD = dist3(best.centroid, point);
    for (let i = 1; i < this.#items.length; i++) {
      const d = dist3(this.#items[i].centroid, point);
      if (d < bestD) { best = this.#items[i]; bestD = d; }
    }
    return best;
  }

  all(): readonly QueriedFace[] { return this.#items; }
  first(): QueriedFace | null { return this.#items[0] ?? null; }
  last(): QueriedFace | null { return this.#items[this.#items.length - 1] ?? null; }
  names(): readonly string[] { return this.#items.map(f => f.name); }
  ids(): readonly string[] { return this.#items.map(f => f.id); }
  count(): number { return this.#items.length; }
}

/** Fluent chainable edge query builder (Onshape FeatureScript + Build123d style). */
export class EdgeQuery {
  readonly #index: BrepQueryIndex;
  readonly #items: readonly QueriedEdge[];

  constructor(index: BrepQueryIndex, items?: readonly QueriedEdge[]) {
    this.#index = index;
    this.#items = items ?? index.edges;
  }

  #next(items: readonly QueriedEdge[]): EdgeQuery {
    return new EdgeQuery(this.#index, items);
  }

  byCurveKind(kind: EdgeCurveKind | readonly EdgeCurveKind[]): EdgeQuery {
    const allowed = new Set(Array.isArray(kind) ? kind : [kind]);
    return this.#next(this.#items.filter(e => allowed.has(e.curveKind)));
  }

  byAxis(axis: AxisSpec, tolDeg = 1): EdgeQuery {
    const target = resolveAxisVec(axis);
    const minCos = Math.cos((tolDeg * Math.PI) / 180);
    return this.#next(this.#items.filter(e => e.axis !== null && Math.abs(dot(e.axis, target)) >= minCos));
  }

  byConvexity(convexity: EdgeConvexity): EdgeQuery {
    return this.#next(this.#items.filter(e => e.convexity === convexity));
  }

  byLength(min: number, max = Infinity): EdgeQuery {
    return this.#next(this.#items.filter(e => e.length >= min - 1e-9 && e.length <= max + 1e-9));
  }

  byRadius(min: number, max = Infinity): EdgeQuery {
    return this.#next(this.#items.filter(e => e.radius !== null && e.radius >= min - 1e-9 && e.radius <= max + 1e-9));
  }

  byAdjacentFace(faceNames: string | readonly string[]): EdgeQuery {
    const wanted = new Set(Array.isArray(faceNames) ? faceNames : [faceNames]);
    return this.#next(this.#items.filter(e => e.adjacentFaceNames.some(fn => wanted.has(fn))));
  }

  byCreatedBy(opIdOrPrefix: string): EdgeQuery {
    return this.#next(this.#items.filter(e =>
      createdByMatches(e.name, opIdOrPrefix, this.#index.createdEdgeOps)
      || e.adjacentFaceNames.some(fn => createdByMatches(fn, opIdOrPrefix, this.#index.createdFaceOps)),
    ));
  }

  /** Onshape `qTangentConnected` / Fusion tangent-chain propagation starting from `seedEdgeName`. */
  byTangentConnected(seedEdgeName: string, tolDeg = 2): EdgeQuery {
    const seed = this.#index.edgeByName.get(seedEdgeName);
    if (!seed) return this.#next([]);
    const minCos = Math.cos((tolDeg * Math.PI) / 180);
    const visited = new Set<string>([seed.name]);
    const queue: QueriedEdge[] = [seed];
    const pool = this.#items;

    const tangentAtSharedVertex = (a: QueriedEdge, b: QueriedEdge): boolean => {
      const tol = 1e-4;
      const pairs: readonly [Point, Point, Point, Point][] = [
        [a.end, b.start, a.endTangent, b.startTangent],
        [a.end, b.end, a.endTangent, [-b.endTangent[0], -b.endTangent[1], -b.endTangent[2]]],
        [a.start, b.end, a.startTangent, b.endTangent],
        [a.start, b.start, [-a.startTangent[0], -a.startTangent[1], -a.startTangent[2]], b.startTangent],
      ];
      for (const [pa, pb, ta, tb] of pairs) {
        if (dist3(pa, pb) <= tol && dot(ta, tb) >= minCos) return true;
      }
      return false;
    };

    for (let qi = 0; qi < queue.length; qi++) {
      const cur = queue[qi];
      for (const cand of pool) {
        if (visited.has(cand.name)) continue;
        if (tangentAtSharedVertex(cur, cand)) {
          visited.add(cand.name);
          queue.push(cand);
        }
      }
    }
    return this.#next(pool.filter(e => visited.has(e.name)));
  }

  byContainsPoint(point: Point, tolMM = 1e-3): EdgeQuery {
    return this.#next(this.#items.filter(e => {
      if (e.curveKind === 'line') return pointSegmentDistance(point, e.start, e.end) <= tolMM;
      const [t0, t1] = curveDomain(e.edge.curve);
      let best = Infinity;
      for (let k = 0; k <= 16; k++) {
        const d = dist3(point, evaluateCurve(e.edge.curve, t0 + ((t1 - t0) * k) / 16));
        if (d < best) best = d;
      }
      return best <= Math.max(tolMM, e.length * 0.05);
    }));
  }

  byName(pattern: string | RegExp): EdgeQuery {
    return this.#next(this.#items.filter(e => (typeof pattern === 'string' ? e.name.includes(pattern) : pattern.test(e.name))));
  }

  where(predicate: (edge: QueriedEdge) => boolean): EdgeQuery {
    return this.#next(this.#items.filter(predicate));
  }

  sortBy(metric: 'x' | 'y' | 'z' | '-x' | '-y' | '-z' | 'length' | '-length' | 'radius' | '-radius' | ((e: QueriedEdge) => number)): EdgeQuery {
    const keyOf = (e: QueriedEdge): number => {
      if (typeof metric === 'function') return metric(e);
      switch (metric) {
        case 'x': return e.midpoint[0];
        case '-x': return -e.midpoint[0];
        case 'y': return e.midpoint[1];
        case '-y': return -e.midpoint[1];
        case 'z': return e.midpoint[2];
        case '-z': return -e.midpoint[2];
        case 'length': return e.length;
        case '-length': return -e.length;
        case 'radius': return e.radius ?? Infinity;
        case '-radius': return -(e.radius ?? -Infinity);
      }
    };
    return this.#next([...this.#items].sort((a, b) => keyOf(a) - keyOf(b) || a.name.localeCompare(b.name)));
  }

  nearestTo(point: Point): QueriedEdge | null {
    if (this.#items.length === 0) return null;
    let best = this.#items[0], bestD = dist3(best.midpoint, point);
    for (let i = 1; i < this.#items.length; i++) {
      const d = dist3(this.#items[i].midpoint, point);
      if (d < bestD) { best = this.#items[i]; bestD = d; }
    }
    return best;
  }

  all(): readonly QueriedEdge[] { return this.#items; }
  first(): QueriedEdge | null { return this.#items[0] ?? null; }
  last(): QueriedEdge | null { return this.#items[this.#items.length - 1] ?? null; }
  names(): readonly string[] { return this.#items.map(e => e.name); }
  ids(): readonly string[] { return this.#items.map(e => e.id); }
  count(): number { return this.#items.length; }
}

/** Fluent chainable vertex query builder. */
export class VertexQuery {
  readonly #items: readonly QueriedVertex[];

  constructor(items: readonly QueriedVertex[]) {
    this.#items = items;
  }

  byIncidentFace(faceNames: string | readonly string[]): VertexQuery {
    const wanted = new Set(Array.isArray(faceNames) ? faceNames : [faceNames]);
    return new VertexQuery(this.#items.filter(v => v.incidentFaceNames.some(fn => wanted.has(fn))));
  }

  byIncidentEdge(edgeNames: string | readonly string[]): VertexQuery {
    const wanted = new Set(Array.isArray(edgeNames) ? edgeNames : [edgeNames]);
    return new VertexQuery(this.#items.filter(v => v.incidentEdgeNames.some(en => wanted.has(en))));
  }

  byNearPoint(point: Point, radiusMM: number): VertexQuery {
    return new VertexQuery(this.#items.filter(v => dist3(v.point, point) <= radiusMM + 1e-9));
  }

  sortBy(metric: 'x' | 'y' | 'z' | '-x' | '-y' | '-z' | ((v: QueriedVertex) => number)): VertexQuery {
    const keyOf = (v: QueriedVertex): number => {
      if (typeof metric === 'function') return metric(v);
      switch (metric) {
        case 'x': return v.point[0];
        case '-x': return -v.point[0];
        case 'y': return v.point[1];
        case '-y': return -v.point[1];
        case 'z': return v.point[2];
        case '-z': return -v.point[2];
      }
    };
    return new VertexQuery([...this.#items].sort((a, b) => keyOf(a) - keyOf(b) || a.id.localeCompare(b.id)));
  }

  nearestTo(point: Point): QueriedVertex | null {
    if (this.#items.length === 0) return null;
    let best = this.#items[0], bestD = dist3(best.point, point);
    for (let i = 1; i < this.#items.length; i++) {
      const d = dist3(this.#items[i].point, point);
      if (d < bestD) { best = this.#items[i]; bestD = d; }
    }
    return best;
  }

  all(): readonly QueriedVertex[] { return this.#items; }
  first(): QueriedVertex | null { return this.#items[0] ?? null; }
  last(): QueriedVertex | null { return this.#items[this.#items.length - 1] ?? null; }
  ids(): readonly string[] { return this.#items.map(v => v.id); }
  points(): readonly Point[] { return this.#items.map(v => v.point); }
  count(): number { return this.#items.length; }
}

/** Starts a fluent declarative face query over `brep`. */
export function queryFaces(brep: Brep): FaceQuery {
  return new FaceQuery(buildQueryIndex(brep));
}

/** Starts a fluent declarative edge query over `brep`. */
export function queryEdges(brep: Brep): EdgeQuery {
  return new EdgeQuery(buildQueryIndex(brep));
}

/** Starts a fluent declarative vertex query over `brep`. */
export function queryVertices(brep: Brep): VertexQuery {
  return new VertexQuery(buildQueryIndex(brep).vertices);
}

/**
 * Evaluates a JSON-serializable declarative `TopologyQuerySpec` against `brep`, returning matched
 * entity names (faces/edges) or vertex IDs.
 */
export function evaluateTopologyQuery(brep: Brep, spec: TopologyQuerySpec): readonly string[] {
  const tolDeg = spec.tolDeg ?? 1;
  const tolMM = spec.tolMM ?? 1e-3;
  if (spec.kind === 'faces') {
    let q = queryFaces(brep);
    if (spec.surface) q = q.bySurface(spec.surface);
    if (spec.normal) q = q.byNormal(spec.normal, tolDeg);
    if (spec.axis) q = q.byAxis(spec.axis, tolDeg);
    if (spec.orientation) q = q.byOrientation(spec.orientation);
    if (spec.minRadius !== undefined || spec.maxRadius !== undefined) q = q.byRadius(spec.minRadius ?? 0, spec.maxRadius ?? Infinity);
    if (spec.minArea !== undefined || spec.maxArea !== undefined) q = q.byArea(spec.minArea ?? 0, spec.maxArea ?? Infinity);
    if (spec.createdBy) q = q.byCreatedBy(spec.createdBy);
    if (spec.adjacentTo) q = q.byAdjacentTo(spec.adjacentTo);
    if (spec.containsPoint) q = q.byContainsPoint(spec.containsPoint, tolMM);
    if (spec.sortBy && spec.sortBy !== 'length' && spec.sortBy !== '-length') q = q.sortBy(spec.sortBy);
    if (spec.nearestTo) {
      const hit = q.nearestTo(spec.nearestTo);
      return hit ? [hit.name] : [];
    }
    return q.names();
  }
  if (spec.kind === 'edges') {
    let q = queryEdges(brep);
    if (spec.curveKind) q = q.byCurveKind(spec.curveKind);
    if (spec.axis) q = q.byAxis(spec.axis, tolDeg);
    if (spec.convexity) q = q.byConvexity(spec.convexity);
    if (spec.minLength !== undefined || spec.maxLength !== undefined) q = q.byLength(spec.minLength ?? 0, spec.maxLength ?? Infinity);
    if (spec.minRadius !== undefined || spec.maxRadius !== undefined) q = q.byRadius(spec.minRadius ?? 0, spec.maxRadius ?? Infinity);
    if (spec.adjacentTo) q = q.byAdjacentFace(spec.adjacentTo);
    if (spec.createdBy) q = q.byCreatedBy(spec.createdBy);
    if (spec.tangentConnectedTo) q = q.byTangentConnected(spec.tangentConnectedTo, spec.tolDeg ?? 2);
    if (spec.containsPoint) q = q.byContainsPoint(spec.containsPoint, tolMM);
    if (spec.sortBy && spec.sortBy !== 'area' && spec.sortBy !== '-area') q = q.sortBy(spec.sortBy);
    if (spec.nearestTo) {
      const hit = q.nearestTo(spec.nearestTo);
      return hit ? [hit.name] : [];
    }
    return q.names();
  }
  let q = queryVertices(brep);
  if (spec.adjacentTo) q = q.byIncidentFace(spec.adjacentTo);
  if (spec.nearPoint) q = q.byNearPoint(spec.nearPoint.point, spec.nearPoint.radiusMM);
  if (spec.sortBy && (spec.sortBy === 'x' || spec.sortBy === '-x' || spec.sortBy === 'y' || spec.sortBy === '-y' || spec.sortBy === 'z' || spec.sortBy === '-z')) {
    q = q.sortBy(spec.sortBy);
  }
  if (spec.nearestTo) {
    const hit = q.nearestTo(spec.nearestTo);
    return hit ? [hit.id] : [];
  }
  return q.ids();
}
