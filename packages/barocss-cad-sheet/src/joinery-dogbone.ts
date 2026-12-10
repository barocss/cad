import type { Point } from '@barocss/cad/internal/part-kernel';
import type { Brep, BrepEdge, BrepFace } from '@barocss/cad/internal/part-kernel';
import type { XY } from '@barocss/cad/internal/part-kernel';
import { tessellateBrep } from '@barocss/cad/internal/part-kernel';
import { faceGeometry } from '@barocss/cad/internal/part-kernel';
import {
  JOINERY_OVERSHOOT,
  add,
  cross,
  dot,
  edgeByName,
  edgeIncidentFaces,
  extrudedSegmentsPrism,
  faceByName,
  finalizeJoineryPart,
  len,
  orthogonalBasis,
  planarOfFace,
  pointDist,
  scale,
  snapVec,
  straightEdgeEndpoints,
  sub,
  unit,
  type JoineryFail,
  type JoineryOps,
  type JoineryPart,
  type JoinerySolid,
} from './joinery.js';

export type DogboneStyle = 'classic-dogbone' | 't-bone' | 'minimal';

export interface DogboneInput {
  readonly target: JoineryPart;
  readonly edges?: readonly string[];
  readonly faces?: readonly string[];
  readonly bitDiameter: number;
  readonly style: DogboneStyle;
  readonly flip?: boolean;
  readonly at: string;
}

interface ConcaveCorner {
  readonly edge: BrepEdge;
  readonly pA: Point;
  readonly pB: Point;
  readonly axis: Point;
  readonly edgeLength: number;
  readonly t1: Point;
  readonly n1: Point;
  readonly l1: number;
  readonly t2: Point;
  readonly n2: Point;
  readonly l2: number;
  readonly openStart: boolean;
  readonly openEnd: boolean;
}

function dominantPlateNormal(brep: Brep): Point | null {
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: 4 });
  const P = mesh.positions, I = mesh.indices;
  const byId = new Map(brep.faces.map(f => [f.id, f]));
  let bestArea = -1, bestNormal: Point | null = null;
  for (const mf of mesh.faces) {
    const bf = byId.get(mf.faceId);
    if (!bf) continue;
    const g = faceGeometry(bf);
    if (g.kind !== 'plane') continue;
    let area = 0;
    for (let k = mf.indexOffset; k < mf.indexOffset + mf.indexCount; k += 3) {
      const a = 3 * I[k], b = 3 * I[k + 1], c = 3 * I[k + 2];
      const ax = P[b] - P[a], ay = P[b + 1] - P[a + 1], az = P[b + 2] - P[a + 2];
      const bx = P[c] - P[a], by = P[c + 1] - P[a + 1], bz = P[c + 2] - P[a + 2];
      area += 0.5 * Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
    }
    if (area > bestArea) {
      bestArea = area;
      bestNormal = snapVec(g.n);
    }
  }
  return bestNormal;
}

function wallSpanFromEdge(brep: Brep, face: BrepFace, pA: Point, tDir: Point): number {
  const loops = new Set(brep.loops.filter(l => l.face === face.id).map(l => l.id));
  const edges = new Map(brep.edges.map(e => [e.id, e]));
  let maxT = 0;
  for (const c of brep.coedges) {
    if (!loops.has(c.loop)) continue;
    for (const pt of edges.get(c.edge)!.curve.controlPoints) {
      const proj = dot(sub(pt, pA), tDir);
      if (proj > maxT) maxT = proj;
    }
  }
  return maxT;
}

/**
 * Checks whether endpoint `endPt` of `edge` terminates at an open exit (`true`, overshoot past plate skin)
 * vs a blind pocket floor (`false`, stop cutter flush at floor plane).
 */
function isEndpointOpen(brep: Brep, edge: BrepEdge, endPt: Point, inwardDir: Point): boolean {
  const loopToFace = new Map(brep.loops.map(l => [l.id, l.face]));
  const faceMap = new Map(brep.faces.map(f => [f.id, f]));
  const endEdges = new Set<string>();
  for (const e of brep.edges) {
    if (e.id === edge.id) continue;
    const pts = e.curve.controlPoints;
    if (pts.length < 2) continue;
    if (pointDist(pts[0], endPt) <= 1e-4 || pointDist(pts[pts.length - 1], endPt) <= 1e-4) {
      endEdges.add(e.id);
    }
  }
  for (const c of brep.coedges) {
    if (!endEdges.has(c.edge)) continue;
    const fid = loopToFace.get(c.loop);
    const face = fid ? faceMap.get(fid) : undefined;
    if (!face) continue;
    const g = faceGeometry(face);
    if (g.kind !== 'plane') continue;
    const d = dot(unit(g.n), inwardDir);
    if (d > 0.5) return false; // Cap face normal points along inwardDir (pocket floor beneath void)
    if (d < -0.5) return true; // Cap face normal points away from inwardDir (open plate skin)
  }
  return true;
}

function analyzeConcaveEdge(brep: Brep, edge: BrepEdge, fail?: JoineryFail): ConcaveCorner | null {
  const pts = edge.curve.controlPoints;
  if (pts.length < 2) {
    if (fail) fail('GEOMETRY', `edge ${edge.name ?? edge.id} is degenerate`);
    return null;
  }
  let pA = pts[0], pB = pts[pts.length - 1];
  const edgeLength = len(sub(pB, pA));
  if (!(edgeLength > 1e-6)) return null;
  const incident = edgeIncidentFaces(brep, edge.id);
  if (incident.length !== 2) {
    if (fail) fail('GEOMETRY', `edge ${edge.name ?? edge.id} does not connect two faces cleanly`);
    return null;
  }
  const f1 = incident[0].face, f2 = incident[1].face;
  const g1 = faceGeometry(f1), g2 = faceGeometry(f2);
  if (g1.kind !== 'plane' || g2.kind !== 'plane') {
    if (fail) fail('CAPABILITY', `[JOINERY_NON_PLANAR] corner edge ${edge.name ?? edge.id} must join two planar faces`);
    return null;
  }
  const n1 = snapVec(g1.n), n2 = snapVec(g2.n);
  // Coedge direction of f1 around edge: u1 runs p0->p1 if forward else p1->p0.
  const u1 = snapVec(incident[0].coedge.sense === 'forward' ? sub(pB, pA) : sub(pA, pB));
  const t1 = snapVec(cross(n1, u1));
  const t2 = snapVec(cross(u1, n2));

  // Concave corner iff inward surface tangent of f1 points into the outward half-space of f2.
  if (!(dot(t1, n2) > 1e-3 && dot(t2, n1) > 1e-3)) {
    if (fail) fail('GEOMETRY', `[CORNER_NOT_CONCAVE] edge ${edge.name ?? edge.id} is convex; dogbone reliefs apply only to concave internal corners`);
    return null;
  }

  let axis = snapVec(sub(pB, pA));
  if (axis[2] < -1e-6 || (Math.abs(axis[2]) <= 1e-6 && (axis[1] < -1e-6 || (Math.abs(axis[1]) <= 1e-6 && axis[0] < 0)))) {
    [pA, pB] = [pB, pA];
    axis = scale(axis, -1);
  }

  const l1 = wallSpanFromEdge(brep, f1, pA, t1);
  const l2 = wallSpanFromEdge(brep, f2, pA, t2);
  const openStart = isEndpointOpen(brep, edge, pA, axis);
  const openEnd = isEndpointOpen(brep, edge, pB, scale(axis, -1));

  return { edge, pA, pB, axis, edgeLength, t1, n1, l1, t2, n2, l2, openStart, openEnd };
}

function collectConcaveCorners(
  brep: Brep,
  edgeNames: readonly string[] | undefined,
  faceNames: readonly string[] | undefined,
  fail: JoineryFail,
): ConcaveCorner[] {
  const byEdgeId = new Map<string, ConcaveCorner>();

  if (edgeNames?.length) {
    for (const name of edgeNames) {
      const e = edgeByName(brep, name, fail);
      straightEdgeEndpoints(e, `edge ${name}`, fail);
      const info = analyzeConcaveEdge(brep, e, fail);
      if (info) byEdgeId.set(e.id, info);
    }
  }

  if (faceNames?.length) {
    const loopToFace = new Map(brep.loops.map(l => [l.id, l.face]));
    const faceObjs = faceNames.map(n => faceByName(brep, n, fail));
    const plateNormal = dominantPlateNormal(brep);

    for (const face of faceObjs) {
      const gf = planarOfFace(face, `face ${face.name ?? face.id}`, fail);
      const faceVertices: Point[] = [];
      for (const c of brep.coedges) {
        if (loopToFace.get(c.loop) !== face.id) continue;
        const e = brep.edges.find(ed => ed.id === c.edge);
        if (!e) continue;
        const pts = e.curve.controlPoints;
        faceVertices.push(pts[0], pts[pts.length - 1]);
        const info = analyzeConcaveEdge(brep, e);
        if (info && (!plateNormal || Math.abs(dot(info.axis, plateNormal)) > 0.7)) {
          byEdgeId.set(e.id, info);
        }
      }
      // If the user selected a pocket floor (normal parallel to plateNormal), gather concave vertical corners rising from its boundary vertices.
      if (plateNormal && Math.abs(dot(gf.n, plateNormal)) > 0.7) {
        for (const e of brep.edges) {
          const pts = e.curve.controlPoints;
          if (pts.length < 2) continue;
          const touchesFloor = faceVertices.some(vp => pointDist(pts[0], vp) <= 1e-4 || pointDist(pts[pts.length - 1], vp) <= 1e-4);
          if (!touchesFloor) continue;
          const info = analyzeConcaveEdge(brep, e);
          if (info && Math.abs(dot(info.axis, gf.n)) > 0.7) {
            byEdgeId.set(e.id, info);
          }
        }
      }
    }
  }

  const corners = [...byEdgeId.values()];
  if (!corners.length) {
    fail('GEOMETRY', '[CORNER_NOT_CONCAVE] no concave internal corners were found on the selected edges or faces');
  }
  return corners;
}

function circularCutter(
  center: Point,
  axis: Point,
  z0: number,
  z1: number,
  radius: number,
  tag: string,
  ops: JoineryOps,
): JoinerySolid {
  const [e1, e2] = orthogonalBasis(axis);
  const seg = [{ kind: 'arc' as const, start: [radius, 0] as XY, center: [0, 0] as XY, direction: 'ccw' as const }];
  return extrudedSegmentsPrism(seg, z0, z1, center, e1, e2, axis, tag, ops);
}

/** Cuts CNC circular corner reliefs (`classic-dogbone`, `t-bone`, `minimal`) into concave pocket/slot corners. */
export function executeDogbone(
  input: DogboneInput,
  ops: JoineryOps,
  fail: JoineryFail,
): JoineryPart {
  const { target, edges, faces, bitDiameter, style, flip, at } = input;
  const R = bitDiameter / 2;
  const brep = ops.brepOf(target, at);
  const corners = collectConcaveCorners(brep, edges, faces, fail);

  // Compute bit centers per corner, coalescing coincident plunges (e.g. opposed T-bones when width == bitDiameter).
  const plunges: { center: Point; axis: Point; z0: number; z1: number }[] = [];

  for (const c of corners) {
    const [e1, e2] = orthogonalBasis(c.axis);
    const t1 = unit(sub(c.t1, scale(c.axis, dot(c.t1, c.axis))));
    const t2 = unit(sub(c.t2, scale(c.axis, dot(c.t2, c.axis))));
    const n1 = unit(sub(c.n1, scale(c.axis, dot(c.n1, c.axis))));
    const n2 = unit(sub(c.n2, scale(c.axis, dot(c.n2, c.axis))));
    const bPocket = unit(add(t1, t2));

    let offset2d: Point;
    if (style === 'minimal') {
      const clearShift = Math.min(0.02, 0.02 * R);
      offset2d = scale(bPocket, Math.max(0.02 * R, R - clearShift));
    } else if (style === 'classic-dogbone') {
      offset2d = scale(bPocket, 0.45 * R);
    } else {
      // T-bone: stay flush against the kept wall (default: longer wall stays straight) and plunge R into the other wall.
      const keepWall1 = flip ? c.l1 < c.l2 : c.l1 >= c.l2;
      const nKeep = keepWall1 ? n1 : n2;
      offset2d = scale(nKeep, R);
    }

    const center: Point = [
      c.pA[0] + e1[0] * dot(offset2d, e1) + e2[0] * dot(offset2d, e2),
      c.pA[1] + e1[1] * dot(offset2d, e1) + e2[1] * dot(offset2d, e2),
      c.pA[2] + e1[2] * dot(offset2d, e1) + e2[2] * dot(offset2d, e2),
    ];
    const z0 = c.openStart ? -JOINERY_OVERSHOOT : 0;
    const z1 = c.edgeLength + (c.openEnd ? JOINERY_OVERSHOOT : 0);

    const dup = plunges.find(p =>
      pointDist(
        add(p.center, scale(p.axis, 0.5 * (p.z0 + p.z1))),
        add(center, scale(c.axis, 0.5 * (z0 + z1))),
      ) <= 1e-4 && Math.abs(Math.abs(dot(p.axis, c.axis)) - 1) <= 1e-4,
    );
    if (!dup) plunges.push({ center, axis: c.axis, z0, z1 });
  }

  let cur = target.solid;
  const volBefore = ops.exactVolume(cur);

  for (let i = 0; i < plunges.length; i++) {
    const p = plunges[i];
    const cutter = circularCutter(p.center, p.axis, p.z0, p.z1, R, `${at}_db${i}`, ops);
    cur = ops.boolean(cur, cutter, 'difference', `${at}_diff${i}`);
  }

  if (ops.empty(cur) || !(ops.exactVolume(cur) > 1e-6) || ops.exactVolume(cur) >= volBefore - 1e-6) {
    fail('GEOMETRY', `[DOGBONE_DOES_NOT_FIT] bit diameter ${bitDiameter} mm does not produce a valid corner relief on this pocket`);
  }

  return finalizeJoineryPart(cur, target, at, ops, fail);
}
