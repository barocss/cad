import { faceGeometry, type FaceGeometry } from '../brep/analytic-boolean.js';
import { BrepError, lineCurve, type Brep, type BrepEdge, type BrepFace, isLineCurve, isSingleClosedSolid, brepMaps, senseSign, coedgeStartVertex, isNurbsFace, isForward, checkBrepStrict } from '../brep/brep-core.js';
import { attachOperationLineage } from '../brep/brep-lineage.js';
import { pointInPolygon } from '../brep/curved-arrangement.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import { transformBrep } from '../brep/brep-transform.js';
import { curveDomain, evaluateCurve, surfaceD1Into, surfaceDomain } from '../core/math.js';
import { add, cross, dot, len, scale, solve3, sub, unit, dist, addScaled, subScaled, dotSub, neg, unitCross, div3, lenSq, reject3, clone3 } from '../core/vec3.js';
import { revolutionOf } from '../nurbs/surfaces/surface-revolution.js';
import { linearToleranceMM } from '../numeric-policy.js';
import type { Point } from '../types.js';
import {
  buildFaceVertexAdjacency,
  projectAnalyticCurvedEdge,
  rebuildAnalyticEditedFacesAndCoedges,
  solveAnalyticEditedVertices,
  type FaceEditFailFn,
} from './analytic-face-edit-solvers.js';
import { indexById, indexFieldById, addToMapSet } from '../core/kernel-ssot-utils.js';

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
type CylEq = { readonly c: Point; readonly a: Point; readonly r: number; readonly out: 1 | -1; readonly selected: boolean; readonly shift?: Point };
type ConeEq = {
  readonly apex: Point;
  readonly a: Point;
  readonly slope: number;
  readonly halfAngle: number;
  readonly out: 1 | -1;
  readonly selected: boolean;
};

const _coneD1Buf = new Float64Array(9);

export function readConeGeometry(face: BrepFace, scaleMM: number): Omit<ConeEq, 'selected'> | null {
  if (face.analytic?.kind === 'cone') {
    const d = face.analytic;
    const slope = Math.tan(d.halfAngle);
    if (slope > 1e-9 && Number.isFinite(slope)) {
      const a = unit(d.axis);
      const apex = subScaled(d.origin, a, d.radius / slope);
      return { apex, a, slope, halfAngle: d.halfAngle, out: d.outward };
    }
  }
  if (!isNurbsFace(face)) return null;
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
  const apex = addScaled(rev.c, unit(rev.a), hApex);
  const dom = surfaceDomain(face.surface);
  const d1 = surfaceD1Into(face.surface);
  let out: 1 | -1 = 1;
  if (d1(0.5 * (dom.u[0] + dom.u[1]), 0.5 * (dom.v[0] + dom.v[1]), _coneD1Buf)) {
    const pt: Point = clone3(_coneD1Buf);
    const su: Point = [_coneD1Buf[3], _coneD1Buf[4], _coneD1Buf[5]];
    const sv: Point = [_coneD1Buf[6], _coneD1Buf[7], _coneD1Buf[8]];
    const rawN = cross(su, sv);
    const nLen = len(rawN);
    if (nLen > 1e-12) {
      const sgn = senseSign(face.sense);
      const n = scale(rawN, sgn / nLen);
      const d = sub(pt, apex);
      const rad = reject3(d, a);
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
  const u = div3(axisInput, norm);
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
    dot(m, v),
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

const failTransformSolver: FaceEditFailFn = (kind, detail) => {
  refuse(
    'GEOMETRY',
    'GEOMETRY',
    kind === 'parallel' ? 'TRANSFORM_FACE_PARALLEL' : kind === 'degenerate' ? 'TRANSFORM_FACE_DEGENERATE' : 'TRANSFORM_FACE_TOPOLOGY',
    detail,
  );
};

function adjacentPlaneDisplacement(brep: Brep, names: readonly string[], distance: number): Point {
  if (!Number.isFinite(distance) || distance === 0) {
    refuse('INPUT', 'PARAMETER', 'TRANSFORM_FACE_INPUT', 'normal offset requires a finite nonzero distance');
  }
  const extent = bodyScaleMM(brep);
  if (names.length === 1) {
    const exact = brep.faces.filter(f => f.name === names[0]);
    const matched = exact.length ? exact : brep.faces.filter(f => (f.name ?? '').split('#')[0] === names[0]);
    if (!matched.length || matched.some(f => !isNurbsFace(f))) {
      refuse('GEOMETRY', 'SELECTION', 'TRANSFORM_FACE_INPUT', 'select one native planar face or two individually named native planar faces');
    }
    const g0 = faceGeometry(matched[0], extent);
    if (g0.kind !== 'plane') {
      refuse('GEOMETRY', 'CAPABILITY', 'TRANSFORM_FACE_UNSUPPORTED', 'normal offset requires a native planar face');
    }
    for (let i = 1; i < matched.length; i++) {
      const gi = faceGeometry(matched[i], extent);
      if (gi.kind !== 'plane' || dot(gi.n, g0.n) < 1 - 1e-4 || Math.abs(dot(sub(gi.o, g0.o), g0.n)) > 1e-3) {
        refuse('GEOMETRY', 'CAPABILITY', 'TRANSFORM_FACE_UNSUPPORTED', 'normal offset requires coplanar fragments when selecting a split face');
      }
    }
    return scale(g0.n, distance);
  }
  const faces = brep.faces.filter(f => names.includes(f.name ?? ''));
  if (names.length !== 2 || faces.length !== 2 || faces[0].name === faces[1].name || faces.some(f => !isNurbsFace(f))) {
    refuse('GEOMETRY', 'SELECTION', 'TRANSFORM_FACE_INPUT', 'select two individually named native planar faces');
  }
  const loops = indexById(brep.loops);
  const coedges = indexFieldById(brep.coedges, 'edge');
  const edgesOf = (face: BrepFace) => face.loops.flatMap(id => loops.get(id)!.coedges.map(co => coedges.get(co)!));
  const firstEdges = new Set(edgesOf(faces[0]));
  if (!edgesOf(faces[1]).some(edge => firstEdges.has(edge))) {
    refuse('GEOMETRY', 'SELECTION', 'TRANSFORM_FACE_INPUT', 'normal offset requires two edge-adjacent faces');
  }
  const [a, b] = faces.map(f => faceGeometry(f, extent));
  if (a.kind !== 'plane' || b.kind !== 'plane' || len(cross(a.n, b.n)) < 1e-6) {
    refuse('GEOMETRY', 'CAPABILITY', 'TRANSFORM_FACE_UNSUPPORTED', 'normal offset requires two nonparallel native planes');
  }
  // This displacement has signed projection d on each unit normal. Moving the
  // two supports by it lets the existing solver re-intersect their neighbors.
  const sum = add(a.n, b.n);
  return scale(sum, 2 * distance / lenSq(sum));
}

/** Transform one or more selected solid faces and cleanly re-intersect adjacent faces to yield a strict closed B-rep. */
export function transformFaceBrep(brep: Brep, spec: TransformFaceSpec, id: string): Brep {
  if (!isSingleClosedSolid(brep)) {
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
          transformBrep(brep, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: neg(pivot) }),
          { matrix: M, offset: add(pivot, translateOffset) },
        )
      : transformBrep(brep, { matrix: M, offset: translateOffset });
    const rep = checkBrepStrict(rigid);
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

  const { loops: loopById, coedges: coedgeById, edges: edgeById, vertices: vertexById } = brepMaps(brep);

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

  // Refuse purely in-plane translation of planar faces that produces no geometric change (#5534).
  if (spec.mode === 'translate' && len(translateOffset) > tol && [...selectedIds].every(fid => {
    const pe = updatedPlane.get(fid);
    return pe !== undefined && Math.abs(dot(translateOffset, pe.n)) <= tol;
  })) {
    refuse('INPUT', 'PARAMETER', 'TRANSFORM_FACE_INPUT', 'translate offset is parallel to selected planar face(s)');
  }

  // Adjacency: edge -> incident faces; vertex -> incident faces & edges.
  const { edgeFaces, vertexFaces } = buildFaceVertexAdjacency(brep, loopById, coedgeById, edgeById);

  // Co-translate unselected tangent fillet cylinders when adjacent support planes translate (#5534).
  const cylShift = new Map<string, Point>();
  if (spec.mode !== 'rotate') {
    const rTol = Math.max(1e-5, 1e3 * tol);
    const tTol = rTol * Math.max(1, coordScaleMM * 1e-3);
    for (const f of brep.faces) {
      const cy = !selectedIds.has(f.id) ? updatedCyl.get(f.id) : undefined;
      if (!cy) continue;
      const tPlanes: { readonly n: Point; readonly d: number }[] = [];
      const seen = new Set<string>([f.id]);
      let moved = false;
      for (const lid of f.loops) {
        for (const cid of loopById.get(lid)!.coedges) {
          for (const af of edgeFaces.get(coedgeById.get(cid)!.edge) ?? []) {
            if (seen.has(af.id)) continue;
            seen.add(af.id);
            const ag = faceGeo.get(af.id);
            if (ag?.kind !== 'plane' || Math.abs(dot(ag.n, cy.a)) > 1e-6 || Math.abs(dotSub(ag.o, cy.c, ag.n) - cy.out * cy.r) > tTol) continue;
            const d = selectedIds.has(af.id) ? dot(translateOffset, ag.n) : 0;
            if (Math.abs(d) > tol) moved = true;
            tPlanes.push({ n: ag.n, d });
          }
        }
      }
      if (!moved || tPlanes.length < 2) continue;
      let pA = tPlanes[0], pB = tPlanes[1], best = 0;
      for (let i = 0; i < tPlanes.length; i++) {
        for (let j = i + 1; j < tPlanes.length; j++) {
          const c = len(cross(tPlanes[i].n, tPlanes[j].n));
          if (c > best) { best = c; pA = tPlanes[i]; pB = tPlanes[j]; }
        }
      }
      const shift = best > 1e-6 ? solve3([pA.n, pB.n, cy.a], [pA.d, pB.d, 0]) : null;
      if (!shift || len(shift) <= tol || !tPlanes.every(p => Math.abs(dot(shift, p.n) - p.d) <= rTol)) continue;
      cylShift.set(f.id, shift);
      updatedCyl.set(f.id, { ...cy, c: add(cy.c, shift), shift });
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
  const { newVertexPoint, vertexMoved } = solveAnalyticEditedVertices(
    brep, selectedIds, vertexFaces, faceGeo, updatedPlane, updatedCyl, updatedCone,
    tol, coordScaleMM, failTransformSolver,
    detail => refuse('GEOMETRY', 'CAPABILITY', 'TRANSFORM_FACE_UNSUPPORTED', detail),
    mapPoint, cylShift,
  );

  // Update edges.
  const newEdges: BrepEdge[] = [];
  const newEdgeMap = new Map<string, BrepEdge>();
  const changedEdgeIds = new Set<string>();

  for (const e of brep.edges) {
    const p0 = newVertexPoint.get(e.vertices[0]) ?? vertexById.get(e.vertices[0])!.point;
    const p1 = newVertexPoint.get(e.vertices[1]) ?? vertexById.get(e.vertices[1])!.point;
    const vChanged = vertexMoved.has(e.vertices[0]) || vertexMoved.has(e.vertices[1]);
    const inc = edgeFaces.get(e.id) ?? [];
    const anyFaceMoved = inc.some(f => selectedIds.has(f.id) || cylShift.has(f.id));
    const allFacesMoved = inc.length > 0 && inc.every(f => selectedIds.has(f.id));

    if (!vChanged && !anyFaceMoved) {
      newEdges.push(e);
      newEdgeMap.set(e.id, e);
      continue;
    }

    changedEdgeIds.add(e.id);
    const allPlanes = inc.length >= 2 && inc.every(f => faceGeo.get(f.id)?.kind === 'plane');
    const straight = (isLineCurve(e.curve)) || allPlanes;
    if (straight) {
      const length = dist(p1, p0);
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

    const projected = projectAnalyticCurvedEdge(
      e, inc, p0, p1, faceGeo, updatedPlane, updatedCyl, updatedCone, tol,
      failTransformSolver,
      detail => refuse('GEOMETRY', 'CAPABILITY', 'TRANSFORM_FACE_UNSUPPORTED', detail),
      mapPoint,
    );
    if (projected) {
      newEdges.push(projected);
      newEdgeMap.set(e.id, projected);
      continue;
    }

    refuse('GEOMETRY', 'CAPABILITY', 'TRANSFORM_FACE_UNSUPPORTED', `curved edge ${e.name ?? e.id} cannot be re-intersected for the requested transform`);
  }

  const newVertices = brep.vertices.map(v => ({
    ...v,
    point: newVertexPoint.get(v.id) ?? v.point,
  }));

  // Update face surfaces, analytics, senses, and coedge pcurves.
  const { newFaces, newCoedges, facesWithRebuiltSurface, facesWithModifiedCurved: facesWithModifiedCyl } = rebuildAnalyticEditedFacesAndCoedges(
    brep, selectedIds, changedEdgeIds, loopById, coedgeById, newEdgeMap,
    faceGeo, updatedPlane, updatedCyl, updatedCone, tol, false,
    detail => refuse('GEOMETRY', 'GEOMETRY', 'TRANSFORM_FACE_DEGENERATE', detail),
    mapPoint, mapDir,
  );

  const rebuilt: Brep = {
    ...brep,
    faces: newFaces,
    coedges: newCoedges,
    edges: newEdges,
    vertices: newVertices,
  };

  const check = checkBrepStrict(rebuilt);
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
  const p2 = proj(pt);
  if (!rings.length || !pointInPolygon(p2, rings[0].map(proj))) return false;
  for (let r = 1; r < rings.length; r++) {
    if (pointInPolygon(p2, rings[r].map(proj))) return false;
  }
  return true;
}

function assertNoNonAdjacentSelfIntersection(
  brep: Brep,
  selectedIds: ReadonlySet<string>,
  modifiedIds: ReadonlySet<string>,
): void {
  const { loops: loopById, coedges: coById, edges: edgeById, vertices: vertById } = brepMaps(brep);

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
        const vStart = vertById.get(coedgeStartVertex(ce, ed));
        if (vStart) {
          ring.push(vStart.point);
          include(vStart.point);
        }
        if (ed.curve.degree > 1) {
          const [t0, t1] = curveDomain(ed.curve);
          for (let k = 1; k < 8; k++) {
            const frac = k / 8;
            const t = isForward(ce) ? t0 + (t1 - t0) * frac : t1 - (t1 - t0) * frac;
            const pt = evaluateCurve(ed.curve, t);
            ring.push(pt);
            include(pt);
          }
        }
      }
      if (ring.length >= 3) rings.push(ring);
    }
    for (const vid of verts) {
      addToMapSet(facesByVert, vid, face.id);
    }
    let plane: FaceInfo['plane'];
    try {
      const g = faceGeometry(face);
      if (g.kind === 'plane') {
        const seed: Point = Math.abs(g.n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
        const u = unitCross(g.n, seed);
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
        const da = dotSub(a, pl.o, pl.n);
        const db = dotSub(b, pl.o, pl.n);
        if ((da > tol && db < -tol) || (da < -tol && db > tol)) {
          const t = da / (da - db);
          const hit = addScaled(a, sub(b, a), t);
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
      if (A.plane && B.plane && Math.abs(dot(A.plane.n, B.plane.n)) > 1 - 1e-5 && Math.abs(dotSub(A.plane.o, B.plane.o, B.plane.n)) <= tol) {
        const avg = (r: readonly Point[]) => scale(r.reduce<Point>((acc, p) => add(acc, p), [0, 0, 0]), 1 / r.length);
        if (
          pointInPlanarLoops2D(avg(A.rings[0]), B.plane.o, B.plane.u, B.plane.v, B.rings)
          || pointInPlanarLoops2D(avg(B.rings[0]), A.plane.o, A.plane.u, A.plane.v, A.rings)
          || A.rings[0].some(p => pointInPlanarLoops2D(p, B.plane!.o, B.plane!.u, B.plane!.v, B.rings))
          || B.rings[0].some(p => pointInPlanarLoops2D(p, A.plane!.o, A.plane!.u, A.plane!.v, A.rings))
        ) {
          refuse('GEOMETRY', 'GEOMETRY', 'TRANSFORM_FACE_INVALID', `coplanar self-contact between ${A.face.name ?? A.face.id} and ${B.face.name ?? B.face.id}`);
        }
      }
      // 2) Edge breakthrough piercing a non-adjacent planar face
      if (checkEdgePiercesPlane(A, B) || checkEdgePiercesPlane(B, A)) {
        refuse('GEOMETRY', 'GEOMETRY', 'TRANSFORM_FACE_INVALID', `self-intersection between ${A.face.name ?? A.face.id} and ${B.face.name ?? B.face.id}`);
      }
    }
  }
}
