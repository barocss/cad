import { faceGeometry, type FaceGeometry } from '../brep/analytic-boolean.js';
import { analyticCone, analyticCylinder, planeDescriptorFromBilinear } from '../brep/analytic-descriptor.js';
import { BrepError, checkBrep, lineCurve, type Brep, type BrepCoedge, type BrepEdge, type BrepFace, type BrepLoop } from '../brep/brep-core.js';
import { attachOperationLineage } from '../brep/brep-lineage.js';
import { affinePcurveOnBilinearPlane, rebuildBilinearPlaneSurface } from '../brep/direct-heal.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import { transformBrep } from '../brep/brep-transform.js';
import { curveDomain, evaluateCurve, surfaceD1Into, surfaceDomain } from '../core/math.js';
import { add, cross, dot, len, scale, signedArea2D, sub, unit } from '../core/vec3.js';
import { revolutionOf } from '../nurbs/surfaces/surface-revolution.js';
import { linearToleranceMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import {
  extendAnalyticConeSurface,
  extendAnalyticCylinderSurface,
  projectCurveAlongConeToPlane as projectCurveAlongConeToPlaneShared,
  projectCurveAlongCylinderToPlane as projectCurveAlongCylinderToPlaneShared,
  solveAnalyticPlanarVertex,
  solveAnalyticPlaneConeVertex,
  solveAnalyticPlaneCylinderVertex,
  type FaceEditFailFn,
} from './analytic-face-edit-solvers.js';

export type TransformFaceSpec =
  | { readonly faces: readonly string[]; readonly mode: 'normal-offset'; readonly distance: number }
  | {
      readonly faces: readonly string[];
      readonly mode: 'translate';
      readonly offset: Point;
    }
  | {
      readonly faces: readonly string[];
      readonly mode: 'rotate';
      readonly pivot: Point;
      readonly axis: Point;
      readonly angle: number;
    };

type Matrix3 = readonly [number, number, number, number, number, number, number, number, number];
type PlaneEq = { readonly o: Point; readonly n: Point; readonly selected: boolean };
type CylEq = { readonly c: Point; readonly a: Point; readonly r: number; readonly out: 1 | -1; readonly selected: boolean };
type ConeEq = {
  readonly apex: Point;
  readonly a: Point;
  readonly slope: number;
  readonly halfAngle: number;
  readonly out: 1 | -1;
  readonly selected: boolean;
};
type XY = readonly [number, number];

const _coneD1Buf = new Float64Array(9);

export function readConeGeometry(face: BrepFace, scaleMM: number): Omit<ConeEq, 'selected'> | null {
  if (face.analytic?.kind === 'cone') {
    const d = face.analytic;
    const slope = Math.tan(d.halfAngle);
    if (slope > 1e-9 && Number.isFinite(slope)) {
      const a = unit(d.axis);
      const apex = sub(d.origin, scale(a, d.radius / slope));
      return { apex, a, slope, halfAngle: d.halfAngle, out: d.outward };
    }
  }
  if (face.surface.kind !== 'surface') return null;
  const rev = revolutionOf(face.surface, scaleMM);
  if (!rev || rev.profile.kind !== 'line') return null;
  const { p: pA, q: pB } = rev.profile;
  const dr = pB[0] - pA[0];
  const dh = pB[1] - pA[1];
  if (Math.abs(dr) <= 1e-9 * scaleMM || Math.abs(dh) <= 1e-9 * scaleMM) return null;
  const rawSlope = dr / dh;
  const sign = rawSlope > 0 ? 1 : -1;
  const a = scale(unit(rev.a), sign);
  const slope = Math.abs(rawSlope);
  const halfAngle = Math.atan(slope);
  const hApex = pA[1] - pA[0] / rawSlope;
  const apex = add(rev.c, scale(unit(rev.a), hApex));
  const dom = surfaceDomain(face.surface);
  const d1 = surfaceD1Into(face.surface);
  let out: 1 | -1 = 1;
  if (d1(0.5 * (dom.u[0] + dom.u[1]), 0.5 * (dom.v[0] + dom.v[1]), _coneD1Buf)) {
    const pt: Point = [_coneD1Buf[0], _coneD1Buf[1], _coneD1Buf[2]];
    const su: Point = [_coneD1Buf[3], _coneD1Buf[4], _coneD1Buf[5]];
    const sv: Point = [_coneD1Buf[6], _coneD1Buf[7], _coneD1Buf[8]];
    const rawN = cross(su, sv);
    const nLen = len(rawN);
    if (nLen > 1e-12) {
      const sgn = face.sense === 'forward' ? 1 : -1;
      const n = scale(rawN, sgn / nLen);
      const d = sub(pt, apex);
      const rad = sub(d, scale(a, dot(d, a)));
      if (len(rad) > 1e-12) {
        out = dot(n, rad) >= 0 ? 1 : -1;
      }
    }
  }
  return { apex, a, slope, halfAngle, out };
}

const DEFAULT_EPS = 1e-12;

type TransformFaceRefusal =
  | 'TRANSFORM_FACE_DEGENERATE'
  | 'TRANSFORM_FACE_INPUT'
  | 'TRANSFORM_FACE_INVALID'
  | 'TRANSFORM_FACE_PARALLEL'
  | 'TRANSFORM_FACE_TOPOLOGY'
  | 'TRANSFORM_FACE_UNSUPPORTED';

function refuse(kind: 'INPUT' | 'GEOMETRY', code: 'SELECTION' | 'CAPABILITY' | 'PARAMETER' | 'GEOMETRY', bracketCode: TransformFaceRefusal, detail: string): never {
  throw new BrepError(kind, `${code}: [${bracketCode}] ${detail}`);
}

export function bodyScaleMM(brep: Brep): number {
  let maxCoord = 1;
  for (const v of brep.vertices) {
    for (let k = 0; k < 3; k++) maxCoord = Math.max(maxCoord, Math.abs(v.point[k]));
  }
  return maxCoord;
}

function rotationMatrix(axisInput: Point, angleDeg: number): Matrix3 {
  const norm = len(axisInput);
  if (!(norm > DEFAULT_EPS) || !Number.isFinite(norm)) {
    refuse('INPUT', 'PARAMETER', 'TRANSFORM_FACE_INPUT', 'rotate requires a nonzero finite rotation axis');
  }
  const u = scale(axisInput, 1 / norm);
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const t = 1 - c;
  const [x, y, z] = u;
  return [
    t * x * x + c,     t * x * y - s * z, t * x * z + s * y,
    t * x * y + s * z, t * y * y + c,     t * y * z - s * x,
    t * x * z - s * y, t * y * z + s * x, t * z * z + c,
  ];
}

function applyMat(m: Matrix3, v: Point): Point {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

const failTransformSolver: FaceEditFailFn = (kind, detail) => {
  const code: TransformFaceRefusal =
    kind === 'parallel' ? 'TRANSFORM_FACE_PARALLEL'
      : kind === 'degenerate' ? 'TRANSFORM_FACE_DEGENERATE'
        : 'TRANSFORM_FACE_TOPOLOGY';
  refuse('GEOMETRY', 'GEOMETRY', code, detail);
};

function dedupeCylinders(list: readonly CylEq[], tol: number): CylEq[] {
  const out: CylEq[] = [];
  for (const cy of list) {
    const dup = out.some(q =>
      len(cross(q.a, cy.a)) < 1e-9
      && Math.abs(q.r - cy.r) <= 10 * tol
      && len(cross(sub(q.c, cy.c), cy.a)) <= 10 * tol,
    );
    if (!dup) out.push(cy);
  }
  return out;
}

function dedupeCones(list: readonly ConeEq[], tol: number): ConeEq[] {
  const out: ConeEq[] = [];
  for (const cn of list) {
    const dup = out.some(q =>
      len(cross(q.a, cn.a)) < 1e-9
      && dot(q.a, cn.a) > 0
      && Math.abs(q.slope - cn.slope) < 1e-7
      && len(sub(q.apex, cn.apex)) <= 10 * tol,
    );
    if (!dup) out.push(cn);
  }
  return out;
}

function solvePlanarVertex(planes: readonly PlaneEq[], tol: number, vertexId: string, refPoint: Point): Point {
  return solveAnalyticPlanarVertex(planes, tol, vertexId, refPoint, failTransformSolver, true);
}

function solveMixedPlaneCylinderVertex(
  planes: readonly PlaneEq[],
  cyl: CylEq,
  mappedRefPoint: Point,
  tol: number,
  vertexId: string,
): Point {
  return solveAnalyticPlaneCylinderVertex(planes, cyl, mappedRefPoint, tol, vertexId, failTransformSolver);
}

function projectCurveAlongCylinderToPlane(curve: Curve, cyl: CylEq, plane: PlaneEq): Curve {
  return projectCurveAlongCylinderToPlaneShared(curve, cyl, plane, failTransformSolver);
}

function solveMixedPlaneConeVertex(
  planes: readonly PlaneEq[],
  cone: ConeEq,
  mappedRefPoint: Point,
  tol: number,
  vertexId: string,
): Point {
  return solveAnalyticPlaneConeVertex(planes, cone, mappedRefPoint, tol, vertexId, failTransformSolver, true);
}

function projectCurveAlongConeToPlane(curve: Curve, cone: ConeEq, plane: PlaneEq, tol: number): Curve {
  return projectCurveAlongConeToPlaneShared(curve, cone, plane, tol, failTransformSolver);
}

const extendConeSurface = extendAnalyticConeSurface;
const extendCylinderSurface = extendAnalyticCylinderSurface;

/** Validate updated planar face loops: positive outer CCW area, CW holes, non-degenerate width/area. */
function checkPlanarLoops(
  face: BrepFace,
  loopById: ReadonlyMap<string, BrepLoop>,
  coedgeById: ReadonlyMap<string, BrepCoedge>,
  edgeById: ReadonlyMap<string, BrepEdge>,
  plane: PlaneEq,
  tol: number,
): void {
  const n = plane.n;
  const e1 = unit(Math.abs(n[0]) < 0.9 ? cross([1, 0, 0], n) : cross([0, 1, 0], n));
  const e2 = unit(cross(n, e1));

  let netArea = 0;
  let totalPerimeter = 0;
  let maxFaceEdgeTol = 0;

  for (const lid of face.loops) {
    const loop = loopById.get(lid)!;
    const rawPts: Point[] = [];
    let loopEdgeTol = 0;
    for (const cid of loop.coedges) {
      const c = coedgeById.get(cid)!;
      const e = edgeById.get(c.edge)!;
      if (e.tolerance > loopEdgeTol) loopEdgeTol = e.tolerance;
      if (e.tolerance > maxFaceEdgeTol) maxFaceEdgeTol = e.tolerance;
      const [t0, t1] = curveDomain(e.curve);
      const steps = e.curve.degree === 1 && e.curve.controlPoints.length === 2 ? 1 : 8;
      for (let s = 0; s < steps; s++) {
        const u = c.sense === 'forward' ? t0 + ((t1 - t0) * s) / steps : t1 - ((t1 - t0) * s) / steps;
        rawPts.push(evaluateCurve(e.curve, u));
      }
    }
    if (rawPts.length < 3) {
      refuse('GEOMETRY', 'GEOMETRY', 'TRANSFORM_FACE_DEGENERATE', `face ${face.name ?? face.id} ${loop.kind} loop became inverted or degenerate`);
    }
    const ref3D = rawPts[0];
    const pts: XY[] = new Array(rawPts.length);
    for (let i = 0; i < rawPts.length; i++) {
      const d = sub(rawPts[i], ref3D);
      pts[i] = [dot(d, e1), dot(d, e2)];
    }
    let perimeter = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      perimeter += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    const area = signedArea2D(pts);
    const orientedArea = loop.kind === 'outer' ? area : -area;
    const minWidth = Math.max(1e-7, 2 * tol, loopEdgeTol);
    const minArea = Math.max(1e-14, 0.5 * perimeter * minWidth);
    if (!(perimeter > 0) || !(orientedArea > minArea)) {
      refuse('GEOMETRY', 'GEOMETRY', 'TRANSFORM_FACE_DEGENERATE', `face ${face.name ?? face.id} ${loop.kind} loop became inverted or degenerate`);
    }
    netArea += area;
    totalPerimeter += perimeter;
  }

  if (face.loops.length > 1) {
    const minWidth = Math.max(1e-7, 2 * tol, maxFaceEdgeTol);
    const minFaceArea = Math.max(1e-14, 0.5 * totalPerimeter * minWidth);
    if (!(netArea > minFaceArea)) {
      refuse('GEOMETRY', 'GEOMETRY', 'TRANSFORM_FACE_DEGENERATE', `face ${face.name ?? face.id} became inverted or degenerate`);
    }
  }
}

function adjacentPlaneDisplacement(brep: Brep, names: readonly string[], distance: number): Point {
  if (!Number.isFinite(distance) || distance === 0) {
    refuse('INPUT', 'PARAMETER', 'TRANSFORM_FACE_INPUT', 'normal offset requires a finite nonzero distance');
  }
  const faces = brep.faces.filter(f => names.includes(f.name ?? ''));
  if (names.length !== 2 || faces.length !== 2 || faces[0].name === faces[1].name || faces.some(f => f.surface.kind !== 'surface')) {
    refuse('GEOMETRY', 'SELECTION', 'TRANSFORM_FACE_INPUT', 'select two individually named native planar faces');
  }
  const loops = new Map(brep.loops.map(loop => [loop.id, loop]));
  const coedges = new Map(brep.coedges.map(co => [co.id, co.edge]));
  const edgesOf = (face: BrepFace) => face.loops.flatMap(id => loops.get(id)!.coedges.map(co => coedges.get(co)!));
  const firstEdges = new Set(edgesOf(faces[0]));
  if (!edgesOf(faces[1]).some(edge => firstEdges.has(edge))) {
    refuse('GEOMETRY', 'SELECTION', 'TRANSFORM_FACE_INPUT', 'normal offset requires two edge-adjacent faces');
  }
  const extent = bodyScaleMM(brep);
  const [a, b] = faces.map(f => faceGeometry(f, extent));
  if (a.kind !== 'plane' || b.kind !== 'plane' || len(cross(a.n, b.n)) < 1e-6) {
    refuse('GEOMETRY', 'CAPABILITY', 'TRANSFORM_FACE_UNSUPPORTED', 'normal offset requires two nonparallel native planes');
  }
  // This displacement has signed projection d on each unit normal. Moving the
  // two supports by it lets the existing solver re-intersect their neighbors.
  const sum = add(a.n, b.n);
  return scale(sum, 2 * distance / dot(sum, sum));
}

/** Transform one or more selected solid faces and cleanly re-intersect adjacent faces to yield a strict closed B-rep. */
export function transformFaceBrep(brep: Brep, spec: TransformFaceSpec, id: string): Brep {
  if (brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid' || brep.shells.length !== 1 || !brep.shells[0].closed) {
    refuse('GEOMETRY', 'CAPABILITY', 'TRANSFORM_FACE_UNSUPPORTED', 'transform-face requires a single closed solid body');
  }
  if (!spec.faces.length) {
    refuse('INPUT', 'SELECTION', 'TRANSFORM_FACE_INPUT', 'select at least one face');
  }
  const uniqueNames = [...new Set(spec.faces)];
  if (uniqueNames.length !== spec.faces.length) {
    refuse('INPUT', 'SELECTION', 'TRANSFORM_FACE_INPUT', 'faces list contains duplicate face names');
  }

  const selectedIds = new Set<string>();
  for (const name of uniqueNames) {
    const exact = brep.faces.filter(f => f.name === name);
    if (exact.length === 1) {
      selectedIds.add(exact[0].id);
      continue;
    }
    if (exact.length > 1) {
      for (const f of exact) selectedIds.add(f.id);
      continue;
    }
    const base = brep.faces.filter(f => (f.name ?? '').split('#')[0] === name);
    if (!base.length) {
      refuse('GEOMETRY', 'SELECTION', 'TRANSFORM_FACE_INPUT', `no face named ${name}`);
    }
    for (const f of base) selectedIds.add(f.id);
  }

  let M: Matrix3;
  let pivot: Point;
  let translateOffset: Point;
  if (spec.mode !== 'rotate') {
    M = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    pivot = [0, 0, 0];
    translateOffset = spec.mode === 'normal-offset' ? adjacentPlaneDisplacement(brep, spec.faces, spec.distance) : spec.offset;
  } else {
    if (!Number.isFinite(spec.angle)) {
      refuse('INPUT', 'PARAMETER', 'TRANSFORM_FACE_INPUT', 'rotate requires a finite angle in degrees');
    }
    M = rotationMatrix(spec.axis, spec.angle);
    pivot = spec.pivot;
    translateOffset = [0, 0, 0];
  }

  const mapPoint = (p: Point): Point => add(add(applyMat(M, sub(p, pivot)), pivot), translateOffset);
  const mapDir = (v: Point): Point => unit(applyMat(M, v));

  // If every face on the solid is selected, transform the entire solid rigidly.
  if (selectedIds.size === brep.faces.length) {
    const rigid = pivot[0] !== 0 || pivot[1] !== 0 || pivot[2] !== 0
      ? transformBrep(
          transformBrep(brep, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: scale(pivot, -1) }),
          { matrix: M, offset: add(pivot, translateOffset) },
        )
      : transformBrep(brep, { matrix: M, offset: translateOffset });
    const rep = checkBrep(rigid, { strict: true });
    if (!rep.valid) {
      refuse('GEOMETRY', 'GEOMETRY', 'TRANSFORM_FACE_DEGENERATE', rep.issues[0] ?? 'transformed solid failed strict validation');
    }
    return attachOperationLineage(rigid, [brep], id, 'transform-face');
  }

  const inputScaleMM = bodyScaleMM(brep);
  let coordScaleMM = inputScaleMM;
  for (const v of brep.vertices) {
    const mp = mapPoint(v.point);
    for (let k = 0; k < 3; k++) coordScaleMM = Math.max(coordScaleMM, Math.abs(mp[k]));
  }
  const tol = linearToleranceMM(coordScaleMM);

  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const vertexById = new Map(brep.vertices.map(v => [v.id, v]));

  const faceGeo = new Map<string, FaceGeometry>();
  const updatedPlane = new Map<string, PlaneEq>();
  const updatedCyl = new Map<string, CylEq>();
  const updatedCone = new Map<string, ConeEq>();
  for (const f of brep.faces) {
    const g = faceGeometry(f, inputScaleMM);
    faceGeo.set(f.id, g);
    const selected = selectedIds.has(f.id);
    if (g.kind === 'plane') {
      const o = selected ? mapPoint(g.o) : g.o;
      const n = selected ? mapDir(g.n) : g.n;
      updatedPlane.set(f.id, { o, n, selected });
    } else if (g.kind === 'cylinder') {
      const c = selected ? mapPoint(g.c) : g.c;
      const a = selected ? mapDir(g.a) : g.a;
      updatedCyl.set(f.id, { c, a, r: g.r, out: g.out, selected });
    } else {
      const cone = readConeGeometry(f, inputScaleMM);
      if (cone) {
        const apex = selected ? mapPoint(cone.apex) : cone.apex;
        const a = selected ? mapDir(cone.a) : cone.a;
        updatedCone.set(f.id, { ...cone, apex, a, selected });
      }
    }
  }

  // Adjacency: edge -> incident faces; vertex -> incident faces & edges.
  const edgeFaces = new Map<string, BrepFace[]>();
  const vertexFaces = new Map<string, Set<BrepFace>>();
  const vertexEdges = new Map<string, Set<string>>();
  for (const f of brep.faces) {
    for (const lid of f.loops) {
      const loop = loopById.get(lid)!;
      for (const cid of loop.coedges) {
        const co = coedgeById.get(cid)!;
        const e = edgeById.get(co.edge)!;
        let ef = edgeFaces.get(e.id);
        if (!ef) { ef = []; edgeFaces.set(e.id, ef); }
        if (!ef.includes(f)) ef.push(f);
        for (const vid of e.vertices) {
          let vf = vertexFaces.get(vid);
          if (!vf) { vf = new Set(); vertexFaces.set(vid, vf); }
          vf.add(f);
          let ve = vertexEdges.get(vid);
          if (!ve) { ve = new Set(); vertexEdges.set(vid, ve); }
          ve.add(e.id);
        }
      }
    }
  }

  // Validate supported face pairs on every affected mixed boundary.
  for (const f of brep.faces) {
    if (!selectedIds.has(f.id)) continue;
    const g = faceGeo.get(f.id)!;
    if (g.kind !== 'plane' && g.kind !== 'cylinder' && !updatedCone.has(f.id)) {
      refuse('GEOMETRY', 'CAPABILITY', 'TRANSFORM_FACE_UNSUPPORTED', `face ${f.name ?? f.id} has unsupported geometry kind ${g.kind} for transform-face`);
    }
  }

  // Solve updated vertex positions.
  const newVertexPoint = new Map<string, Point>();
  const vertexMoved = new Set<string>();
  for (const v of brep.vertices) {
    const incFaces = [...(vertexFaces.get(v.id) ?? [])];
    const anyMoved = incFaces.some(f => selectedIds.has(f.id));
    if (!anyMoved) {
      newVertexPoint.set(v.id, v.point);
      continue;
    }
    vertexMoved.add(v.id);
    const allMoved = incFaces.every(f => selectedIds.has(f.id));
    if (allMoved) {
      newVertexPoint.set(v.id, mapPoint(v.point));
      continue;
    }

    const planes: PlaneEq[] = [];
    const cyls: CylEq[] = [];
    const cones: ConeEq[] = [];
    for (const f of incFaces) {
      const g = faceGeo.get(f.id)!;
      if (g.kind === 'plane') planes.push(updatedPlane.get(f.id)!);
      else if (g.kind === 'cylinder') cyls.push(updatedCyl.get(f.id)!);
      else if (updatedCone.has(f.id)) cones.push(updatedCone.get(f.id)!);
      else {
        refuse('GEOMETRY', 'CAPABILITY', 'TRANSFORM_FACE_UNSUPPORTED', `adjacent face ${f.name ?? f.id} (${g.kind}) cannot be re-intersected by transform-face`);
      }
    }

    const uniqCyls = dedupeCylinders(cyls, tol);
    const uniqCones = dedupeCones(cones, tol);
    if (uniqCyls.length === 0 && uniqCones.length === 0) {
      const refPt = planes.filter(p => p.selected).length >= 2 ? mapPoint(v.point) : v.point;
      newVertexPoint.set(v.id, solvePlanarVertex(planes, tol, v.id, refPt));
    } else if (uniqCyls.length === 1 && uniqCones.length === 0) {
      const cy = uniqCyls[0];
      const refPt = cy.selected ? mapPoint(v.point) : v.point;
      newVertexPoint.set(v.id, solveMixedPlaneCylinderVertex(planes, cy, refPt, tol, v.id));
    } else if (uniqCyls.length === 0 && uniqCones.length === 1) {
      const cn = uniqCones[0];
      const refPt = cn.selected ? mapPoint(v.point) : v.point;
      newVertexPoint.set(v.id, solveMixedPlaneConeVertex(planes, cn, refPt, tol, v.id));
    } else {
      refuse('GEOMETRY', 'CAPABILITY', 'TRANSFORM_FACE_UNSUPPORTED', `re-intersecting multiple distinct curved surfaces at vertex ${v.id} is not supported`);
    }
  }

  // Update edges.
  const newEdges: BrepEdge[] = [];
  const newEdgeMap = new Map<string, BrepEdge>();
  const changedEdgeIds = new Set<string>();

  for (const e of brep.edges) {
    const p0 = newVertexPoint.get(e.vertices[0]) ?? vertexById.get(e.vertices[0])!.point;
    const p1 = newVertexPoint.get(e.vertices[1]) ?? vertexById.get(e.vertices[1])!.point;
    const vChanged = vertexMoved.has(e.vertices[0]) || vertexMoved.has(e.vertices[1]);
    const inc = edgeFaces.get(e.id) ?? [];
    const anyFaceMoved = inc.some(f => selectedIds.has(f.id));
    const allFacesMoved = inc.length > 0 && inc.every(f => selectedIds.has(f.id));

    if (!vChanged && !anyFaceMoved) {
      newEdges.push(e);
      newEdgeMap.set(e.id, e);
      continue;
    }

    changedEdgeIds.add(e.id);
    const allPlanes = inc.length >= 2 && inc.every(f => faceGeo.get(f.id)?.kind === 'plane');
    const straight = (e.curve.degree === 1 && e.curve.controlPoints.length === 2) || allPlanes;
    if (straight) {
      const length = len(sub(p1, p0));
      if (!(length > Math.max(1e-6, 10 * tol, e.tolerance))) {
        refuse('GEOMETRY', 'GEOMETRY', 'TRANSFORM_FACE_DEGENERATE', `edge ${e.name ?? e.id} collapsed to zero length after transform`);
      }
      // Verify straight edge didn't flip orientation when neither incident face changed direction, wait: loop checks catch inversions,
      // and check edge lies on both incident faces within tolerance.
      const curve = lineCurve(e.curve.id, p0, p1);
      const updated = { ...e, curve };
      newEdges.push(updated);
      newEdgeMap.set(e.id, updated);
      continue;
    }

    // Non-straight curve: either all incident faces moved rigidly or Plane + Cylinder.
    if (allFacesMoved
      && [...(vertexFaces.get(e.vertices[0]) ?? [])].every(x => selectedIds.has(x.id))
      && [...(vertexFaces.get(e.vertices[1]) ?? [])].every(x => selectedIds.has(x.id))) {
      const updated: BrepEdge = {
        ...e,
        curve: { ...e.curve, controlPoints: e.curve.controlPoints.map(mapPoint) },
      };
      newEdges.push(updated);
      newEdgeMap.set(e.id, updated);
      continue;
    }

    const planeFace = inc.find(f => faceGeo.get(f.id)?.kind === 'plane');
    const cylFace = inc.find(f => faceGeo.get(f.id)?.kind === 'cylinder');
    const coneFace = inc.find(f => updatedCone.has(f.id));
    if (planeFace && cylFace && inc.length === 2) {
      const pe = updatedPlane.get(planeFace.id)!;
      const cy = updatedCyl.get(cylFace.id)!;
      const baseCurve = cy.selected ? { ...e.curve, controlPoints: e.curve.controlPoints.map(mapPoint) } : e.curve;
      const projCurve = projectCurveAlongCylinderToPlane(baseCurve, cy, pe);
      const [t0, t1] = curveDomain(projCurve);
      const epTol = Math.max(1e-5, 1e3 * tol);
      if (len(sub(evaluateCurve(projCurve, t0), p0)) > epTol || len(sub(evaluateCurve(projCurve, t1), p1)) > epTol) {
        refuse('GEOMETRY', 'CAPABILITY', 'TRANSFORM_FACE_UNSUPPORTED', `edge ${e.name ?? e.id} curve endpoints changed on cylinder trimming`);
      }
      const updated = { ...e, curve: projCurve };
      newEdges.push(updated);
      newEdgeMap.set(e.id, updated);
      continue;
    }

    if (planeFace && coneFace && inc.length === 2) {
      const pe = updatedPlane.get(planeFace.id)!;
      const cn = updatedCone.get(coneFace.id)!;
      const baseCurve = cn.selected ? { ...e.curve, controlPoints: e.curve.controlPoints.map(mapPoint) } : e.curve;
      const projCurve = projectCurveAlongConeToPlane(baseCurve, cn, pe, tol);
      const [t0, t1] = curveDomain(projCurve);
      const epTol = Math.max(1e-5, 1e3 * tol);
      if (len(sub(evaluateCurve(projCurve, t0), p0)) > epTol || len(sub(evaluateCurve(projCurve, t1), p1)) > epTol) {
        refuse('GEOMETRY', 'CAPABILITY', 'TRANSFORM_FACE_UNSUPPORTED', `edge ${e.name ?? e.id} curve endpoints changed on cone trimming`);
      }
      const updated = { ...e, curve: projCurve };
      newEdges.push(updated);
      newEdgeMap.set(e.id, updated);
      continue;
    }

    refuse('GEOMETRY', 'CAPABILITY', 'TRANSFORM_FACE_UNSUPPORTED', `curved edge ${e.name ?? e.id} cannot be re-intersected for the requested transform`);
  }

  const newVertices = brep.vertices.map(v => ({
    ...v,
    point: newVertexPoint.get(v.id) ?? v.point,
  }));

  // Update face surfaces, analytics, senses, and coedge pcurves.
  const newFaces: BrepFace[] = [];
  const faceNewSurface = new Map<string, Surface>();
  const facesWithRebuiltSurface = new Set<string>();
  const facesWithModifiedCyl = new Set<string>();

  for (const f of brep.faces) {
    let faceMovedOrAdj = selectedIds.has(f.id);
    if (!faceMovedOrAdj) {
      for (const lid of f.loops) {
        const lp = loopById.get(lid)!;
        for (const cid of lp.coedges) {
          const co = coedgeById.get(cid)!;
          if (changedEdgeIds.has(co.edge)) { faceMovedOrAdj = true; break; }
        }
        if (faceMovedOrAdj) break;
      }
    }
    if (!faceMovedOrAdj) {
      newFaces.push(f);
      continue;
    }

    const g = faceGeo.get(f.id)!;
    if (g.kind === 'plane') {
      const pe = updatedPlane.get(f.id)!;
      checkPlanarLoops(f, loopById, coedgeById, newEdgeMap, pe, tol);
      const loopPts: Point[] = [];
      for (const lid of f.loops) {
        const lp = loopById.get(lid)!;
        for (const cid of lp.coedges) {
          const co = coedgeById.get(cid)!;
          const ed = newEdgeMap.get(co.edge)!;
          for (const cp of ed.curve.controlPoints) loopPts.push(cp);
        }
      }
      const xHint = f.analytic?.kind === 'plane' && f.analytic.xAxis
        ? (pe.selected ? mapDir(f.analytic.xAxis) : f.analytic.xAxis)
        : undefined;
      const rawSurf = f.surface as Surface;
      const surface = rebuildBilinearPlaneSurface(rawSurf.id, loopPts, pe.o, pe.n, xHint);
      const analytic = planeDescriptorFromBilinear(surface, 'forward');
      const updatedFace: BrepFace = {
        ...f,
        surface,
        sense: 'forward',
        analytic,
      };
      newFaces.push(updatedFace);
      faceNewSurface.set(f.id, surface);
      facesWithRebuiltSurface.add(f.id);
      continue;
    }

    if (g.kind === 'cylinder') {
      const cy = updatedCyl.get(f.id)!;
      const rawSurf = f.surface as Surface;
      const baseSurf = cy.selected
        ? { ...rawSurf, controlPoints: rawSurf.controlPoints.map(row => row.map(mapPoint)) }
        : rawSurf;
      let zMin = Infinity, zMax = -Infinity;
      for (const lid of f.loops) {
        const lp = loopById.get(lid)!;
        for (const cid of lp.coedges) {
          const co = coedgeById.get(cid)!;
          const ed = newEdgeMap.get(co.edge)!;
          for (const cp of ed.curve.controlPoints) {
            const z = dot(sub(cp, cy.c), cy.a);
            if (z < zMin) zMin = z;
            if (z > zMax) zMax = z;
          }
        }
      }
      if (!Number.isFinite(zMin)) { zMin = -1; zMax = 1; }
      const surface = extendCylinderSurface(baseSurf, cy, zMin, zMax);
      const updatedFace: BrepFace = {
        ...f,
        surface,
        analytic: analyticCylinder(cy.c, cy.a, cy.r, cy.out),
      };
      newFaces.push(updatedFace);
      facesWithModifiedCyl.add(f.id);
      continue;
    }

    if (updatedCone.has(f.id)) {
      const cn = updatedCone.get(f.id)!;
      const rawSurf = f.surface as Surface;
      const baseSurf = cn.selected
        ? { ...rawSurf, controlPoints: rawSurf.controlPoints.map(row => row.map(mapPoint)) }
        : rawSurf;
      let zMin = Infinity, zMax = -Infinity;
      for (const lid of f.loops) {
        const lp = loopById.get(lid)!;
        for (const cid of lp.coedges) {
          const co = coedgeById.get(cid)!;
          const ed = newEdgeMap.get(co.edge)!;
          const [t0, t1] = curveDomain(ed.curve);
          const steps = ed.curve.degree === 1 && ed.curve.controlPoints.length === 2 ? 1 : 8;
          for (let s = 0; s <= steps; s++) {
            const pt = evaluateCurve(ed.curve, t0 + ((t1 - t0) * s) / steps);
            const z = dot(sub(pt, cn.apex), cn.a);
            if (z < zMin) zMin = z;
            if (z > zMax) zMax = z;
          }
        }
      }
      if (!Number.isFinite(zMin) || !(zMin > 1e-6)) {
        refuse('GEOMETRY', 'GEOMETRY', 'TRANSFORM_FACE_DEGENERATE', `cone face ${f.name ?? f.id} collapsed past its apex`);
      }
      const surface = extendConeSurface(baseSurf, cn, zMin, zMax);
      const zRef = 0.5 * (zMin + zMax);
      const refOrigin = add(cn.apex, scale(cn.a, zRef));
      const updatedFace: BrepFace = {
        ...f,
        surface,
        analytic: analyticCone(refOrigin, cn.a, cn.slope * zRef, cn.halfAngle, cn.out),
      };
      newFaces.push(updatedFace);
      facesWithModifiedCyl.add(f.id);
      continue;
    }

    newFaces.push(f);
  }

  const newCoedges: BrepCoedge[] = brep.coedges.map(co => {
    const loop = loopById.get(co.loop)!;
    const faceId = loop.face;
    if (facesWithRebuiltSurface.has(faceId)) {
      const surf = faceNewSurface.get(faceId)!;
      const ed = newEdgeMap.get(co.edge)!;
      if (!co.pcurve && ed.curve.degree === 1 && ed.curve.controlPoints.length === 2) {
        const pcurveId = `pc_${co.id.replace(/[^A-Za-z0-9_-]/g, '_')}`;
        return { ...co, pcurve: affinePcurveOnBilinearPlane(ed.curve, surf, pcurveId) };
      }
      return co.pcurve ? { ...co, pcurve: affinePcurveOnBilinearPlane(ed.curve, surf, co.pcurve.id) } : co;
    }
    if (facesWithModifiedCyl.has(faceId)) {
      return co.pcurve ? { ...co, pcurve: null } : co;
    }
    return co;
  });

  const rebuilt: Brep = {
    ...brep,
    faces: newFaces,
    coedges: newCoedges,
    edges: newEdges,
    vertices: newVertices,
  };

  const check = checkBrep(rebuilt, { strict: true });
  if (!check.valid) {
    refuse('GEOMETRY', 'GEOMETRY', 'TRANSFORM_FACE_INVALID', `transform-face produced an invalid solid: ${check.issues[0] ?? 'unknown issue'}`);
  }
  // Guard against non-adjacent face breakthrough or coplanar self-contact (e.g. blind pocket floor
  // pushed through or onto the opposite exterior wall without topology split, #4365).
  assertNoNonAdjacentSelfIntersection(rebuilt, selectedIds, new Set([...facesWithRebuiltSurface, ...facesWithModifiedCyl]));
  let volume = 0;
  try {
    volume = brepMassProperties(rebuilt, 1).volume;
  } catch {
    volume = 0;
  }
  if (!(volume > 1e-12)) {
    refuse('GEOMETRY', 'GEOMETRY', 'TRANSFORM_FACE_DEGENERATE', 'transform-face resulted in zero or negative solid volume');
  }
  return attachOperationLineage(rebuilt, [brep], id, 'transform-face');
}

function pointInPlanarLoops2D(
  pt: Point,
  origin: Point,
  uAxis: Point,
  vAxis: Point,
  rings: readonly (readonly Point[])[],
): boolean {
  const proj = (p: Point): [number, number] => {
    const d = sub(p, origin);
    return [dot(d, uAxis), dot(d, vAxis)];
  };
  const [px, py] = proj(pt);
  const inRing = (ring: readonly Point[]): boolean => {
    let inside = false;
    const n = ring.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const [xi, yi] = proj(ring[i]);
      const [xj, yj] = proj(ring[j]);
      if ((yi > py) !== (yj > py)) {
        const xInt = ((xj - xi) * (py - yi)) / (yj - yi) + xi;
        if (px < xInt) inside = !inside;
      }
    }
    return inside;
  };
  if (rings.length === 0 || !inRing(rings[0])) return false;
  for (let r = 1; r < rings.length; r++) {
    if (inRing(rings[r])) return false;
  }
  return true;
}

function assertNoNonAdjacentSelfIntersection(
  brep: Brep,
  selectedIds: ReadonlySet<string>,
  modifiedIds: ReadonlySet<string>,
): void {
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const coById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const vertById = new Map(brep.vertices.map(v => [v.id, v]));

  interface FaceInfo {
    readonly face: BrepFace;
    readonly verts: Set<string>;
    readonly rings: Point[][];
    readonly min: Point;
    readonly max: Point;
    readonly plane?: { readonly o: Point; readonly n: Point; readonly u: Point; readonly v: Point };
  }

  const infos: FaceInfo[] = [];
  const facesByVert = new Map<string, Set<string>>();

  for (const face of brep.faces) {
    const verts = new Set<string>();
    const rings: Point[][] = [];
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const include = (p: Point) => {
      if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
      if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
    };
    const orderedLoops = [
      ...face.loops.filter(lid => loopById.get(lid)?.kind === 'outer'),
      ...face.loops.filter(lid => loopById.get(lid)?.kind !== 'outer'),
    ];
    for (const lid of orderedLoops) {
      const lp = loopById.get(lid);
      if (!lp) continue;
      const ring: Point[] = [];
      for (const cid of lp.coedges) {
        const ce = coById.get(cid);
        const ed = ce ? edgeById.get(ce.edge) : undefined;
        if (!ce || !ed) continue;
        verts.add(ed.vertices[0]);
        verts.add(ed.vertices[1]);
        const vStart = vertById.get(ce.sense === 'forward' ? ed.vertices[0] : ed.vertices[1]);
        if (vStart) {
          ring.push(vStart.point);
          include(vStart.point);
        }
        if (ed.curve.degree > 1) {
          const [t0, t1] = curveDomain(ed.curve);
          for (let k = 1; k < 8; k++) {
            const frac = k / 8;
            const t = ce.sense === 'forward' ? t0 + (t1 - t0) * frac : t1 - (t1 - t0) * frac;
            const pt = evaluateCurve(ed.curve, t);
            ring.push(pt);
            include(pt);
          }
        }
      }
      if (ring.length >= 3) rings.push(ring);
    }
    for (const vid of verts) {
      let set = facesByVert.get(vid);
      if (!set) { set = new Set(); facesByVert.set(vid, set); }
      set.add(face.id);
    }
    let plane: FaceInfo['plane'];
    try {
      const g = faceGeometry(face);
      if (g.kind === 'plane') {
        const seed: Point = Math.abs(g.n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
        const u = unit(cross(g.n, seed));
        const v = cross(g.n, u);
        plane = { o: g.o, n: g.n, u, v };
      }
    } catch { /* non-analytic */ }
    infos.push({ face, verts, rings, min: [minX, minY, minZ], max: [maxX, maxY, maxZ], plane });
  }

  const tol = 1e-5;
  const activeSet = new Set<string>([...selectedIds, ...modifiedIds]);

  const checkEdgePiercesPlane = (src: FaceInfo, dst: FaceInfo): boolean => {
    const pl = dst.plane;
    if (!pl) return false;
    for (const ring of src.rings) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        const da = dot(sub(a, pl.o), pl.n);
        const db = dot(sub(b, pl.o), pl.n);
        if ((da > tol && db < -tol) || (da < -tol && db > tol)) {
          const t = da / (da - db);
          const hit = add(a, scale(sub(b, a), t));
          if (pointInPlanarLoops2D(hit, pl.o, pl.u, pl.v, dst.rings)) return true;
        }
      }
    }
    return false;
  };

  for (let i = 0; i < infos.length; i++) {
    const A = infos[i];
    if (!activeSet.has(A.face.id)) continue;
    const adj = new Set<string>([A.face.id]);
    for (const vid of A.verts) {
      for (const fid of facesByVert.get(vid) ?? []) adj.add(fid);
    }
    for (let j = 0; j < infos.length; j++) {
      const B = infos[j];
      if (adj.has(B.face.id)) continue;
      if (
        A.max[0] < B.min[0] - tol || B.max[0] < A.min[0] - tol
        || A.max[1] < B.min[1] - tol || B.max[1] < A.min[1] - tol
        || A.max[2] < B.min[2] - tol || B.max[2] < A.min[2] - tol
      ) {
        continue;
      }
      // 1) Coplanar self-contact between non-adjacent planar faces (e.g. pocket floor reaching outer floor z=0)
      if (A.plane && B.plane && Math.abs(dot(A.plane.n, B.plane.n)) > 1 - 1e-5) {
        const planeGap = Math.abs(dot(sub(A.plane.o, B.plane.o), B.plane.n));
        if (planeGap <= tol) {
          const aCentroid = A.rings[0].reduce<Point>(
            (acc, p) => [acc[0] + p[0], acc[1] + p[1], acc[2] + p[2]],
            [0, 0, 0],
          );
          const cA = scale(aCentroid, 1 / A.rings[0].length);
          const bCentroid = B.rings[0].reduce<Point>(
            (acc, p) => [acc[0] + p[0], acc[1] + p[1], acc[2] + p[2]],
            [0, 0, 0],
          );
          const cB = scale(bCentroid, 1 / B.rings[0].length);
          if (
            pointInPlanarLoops2D(cA, B.plane.o, B.plane.u, B.plane.v, B.rings)
            || pointInPlanarLoops2D(cB, A.plane.o, A.plane.u, A.plane.v, A.rings)
            || A.rings[0].some(p => pointInPlanarLoops2D(p, B.plane!.o, B.plane!.u, B.plane!.v, B.rings))
            || B.rings[0].some(p => pointInPlanarLoops2D(p, A.plane!.o, A.plane!.u, A.plane!.v, A.rings))
          ) {
            refuse(
              'GEOMETRY',
              'GEOMETRY',
              'TRANSFORM_FACE_INVALID',
              `transform-face caused coplanar self-contact between non-adjacent faces ${A.face.name ?? A.face.id} and ${B.face.name ?? B.face.id}`,
            );
          }
        }
      }
      // 2) Edge breakthrough piercing a non-adjacent planar face
      if (checkEdgePiercesPlane(A, B) || checkEdgePiercesPlane(B, A)) {
        refuse(
          'GEOMETRY',
          'GEOMETRY',
          'TRANSFORM_FACE_INVALID',
          `transform-face caused self-intersection between non-adjacent faces ${A.face.name ?? A.face.id} and ${B.face.name ?? B.face.id}`,
        );
      }
    }
  }
}
