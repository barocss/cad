// Shared analytic face-edit vertex, curve-projection, and surface-extension solvers (#5338).
// Single source of truth for `combine-cut-offset.ts` and `transform-face.ts`.
import { analyticCone, analyticCylinder, planeDescriptorFromBilinear } from '../brep/analytic-descriptor.js';
import type { FaceGeometry } from '../brep/analytic-boolean.js';
import type { Brep, BrepCoedge, BrepEdge, BrepFace, BrepLoop } from '../brep/brep-core.js';
import { pointInPolygon as pointInPolygon2D, type XY } from '../brep/curved-arrangement.js';
import { affinePcurveOnBilinearPlane, rebuildBilinearPlaneSurface } from '../brep/direct-heal.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { add, cross, dot, len, scale, signedArea2D, solve3, sub, unit, dist, addScaled, subScaled, dotSub, dist2, clamp, neg, unitCross, lenSq } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';

import { isLineCurve, isForward } from '../brep/brep-core.js';

import { addToMapSet } from '../core/kernel-ssot-utils.js';

export interface AnalyticPlaneEq {
  readonly o: Point;
  readonly n: Point;
  readonly selected: boolean;
}

export interface AnalyticCylEq {
  readonly c: Point;
  readonly a: Point;
  readonly r: number;
  readonly out: 1 | -1;
  readonly selected: boolean;
  readonly origR?: number;
  readonly shift?: Point;
}

export interface AnalyticConeEq {
  readonly apex: Point;
  readonly a: Point;
  readonly slope: number;
  readonly halfAngle: number;
  readonly out: 1 | -1;
  readonly selected: boolean;
  readonly origApex?: Point;
}

export type FaceEditSolverFailure = 'parallel' | 'topology' | 'degenerate';
export type FaceEditFailFn = (kind: FaceEditSolverFailure, detail: string) => never;

export function radialScaleAboutAxis(pt: Point, c: Point, a: Point, factor: number): Point {
  const d = sub(pt, c);
  const z = dot(d, a);
  const axial = scale(a, z);
  const rad = sub(d, axial);
  return addScaled(add(c, axial), rad, factor);
}

export function dedupeCylinders<T extends AnalyticCylEq>(list: readonly T[], tol: number, checkOut = false): T[] {
  const out: T[] = [];
  for (const cy of list) {
    if (!out.some(q =>
      (!checkOut || q.out === cy.out)
      && len(cross(q.a, cy.a)) < 1e-9
      && Math.abs(q.r - cy.r) <= 10 * tol
      && len(cross(sub(q.c, cy.c), cy.a)) <= 10 * tol,
    )) out.push(cy);
  }
  return out;
}

export function dedupeCones<T extends AnalyticConeEq>(list: readonly T[], tol: number, checkOut = false): T[] {
  const out: T[] = [];
  for (const cn of list) {
    if (!out.some(q =>
      (!checkOut || q.out === cn.out)
      && len(cross(q.a, cn.a)) < 1e-9
      && dot(q.a, cn.a) > 0
      && Math.abs(q.slope - cn.slope) < 1e-7
      && dist(q.apex, cn.apex) <= 10 * tol,
    )) out.push(cn);
  }
  return out;
}

export function dedupePlanes<T extends AnalyticPlaneEq>(list: readonly T[], tol: number, refPoint: Point): T[] {
  const out: T[] = [];
  for (const p of list) {
    const dp = dot(p.n, sub(p.o, refPoint));
    const dup = out.some(q => dist(q.n, p.n) < 1e-9 && Math.abs(dot(q.n, sub(q.o, refPoint)) - dp) <= 10 * tol);
    if (!dup) out.push(p);
  }
  return out;
}

export function solveAnalyticPlanarVertex(
  planes: readonly AnalyticPlaneEq[],
  tol: number,
  vertexId: string,
  refPoint: Point,
  fail: FaceEditFailFn,
  allowTwoPlaneProjection = false,
): Point {
  const uniq = dedupePlanes(planes, tol, refPoint);
  if (allowTwoPlaneProjection && uniq.length === 2 && planes.length >= 2) {
    const [p0, p1] = uniq;
    const c = cross(p0.n, p1.n);
    if (len(c) < 1e-8) {
      fail('parallel', `transformed face is parallel to an adjacent face at vertex ${vertexId}`);
    }
    const lineDir = unit(c);
    const d0 = solve3([p0.n, p1.n, lineDir], [dot(p0.n, sub(p0.o, refPoint)), dot(p1.n, sub(p1.o, refPoint)), 0]);
    if (!d0) fail('parallel', `failed to intersect planes at vertex ${vertexId}`);
    return add(refPoint, d0);
  }
  if (uniq.length < 3) {
    fail('topology', `vertex ${vertexId} has fewer than 3 independent support planes`);
  }
  let bestTriple: [AnalyticPlaneEq, AnalyticPlaneEq, AnalyticPlaneEq] | null = null;
  let bestDet = 0;
  for (let i = 0; i < uniq.length; i++) {
    for (let j = i + 1; j < uniq.length; j++) {
      for (let k = j + 1; k < uniq.length; k++) {
        const d = Math.abs(dot(uniq[i].n, cross(uniq[j].n, uniq[k].n)));
        if (d > bestDet) {
          bestDet = d;
          bestTriple = [uniq[i], uniq[j], uniq[k]];
        }
      }
    }
  }
  if (!bestTriple || bestDet < 1e-8) {
    fail('parallel', `planes became parallel or ill-conditioned at vertex ${vertexId}`);
  }
  const [p0, p1, p2] = bestTriple;
  const delta0 = solve3(
    [p0.n, p1.n, p2.n],
    [dot(p0.n, sub(p0.o, refPoint)), dot(p1.n, sub(p1.o, refPoint)), dot(p2.n, sub(p2.o, refPoint))],
  );
  if (!delta0) {
    fail('parallel', `failed to intersect planes at vertex ${vertexId}`);
  }
  const pt0 = add(refPoint, delta0);
  const delta1 = solve3(
    [p0.n, p1.n, p2.n],
    [dot(p0.n, sub(p0.o, pt0)), dot(p1.n, sub(p1.o, pt0)), dot(p2.n, sub(p2.o, pt0))],
  );
  const pt = delta1 ? add(pt0, delta1) : pt0;
  const residualTol = Math.max(1e-5, 1e3 * tol);
  for (const p of uniq) {
    if (Math.abs(dot(p.n, sub(pt, p.o))) > residualTol) {
      fail('topology', `faces do not meet cleanly at multi-plane vertex ${vertexId}`);
    }
  }
  return pt;
}

function intersectBestPlanePair(
  uniqPlanes: readonly AnalyticPlaneEq[],
  refPt: Point,
  kind: string,
  vertexId: string,
  fail: FaceEditFailFn,
): { readonly lineDir: Point; readonly dx0: Point } {
  let pA = uniqPlanes[0];
  let pB = uniqPlanes[1];
  let bestCross = len(cross(pA.n, pB.n));
  for (let i = 0; i < uniqPlanes.length; i++) {
    for (let j = i + 1; j < uniqPlanes.length; j++) {
      const cLen = len(cross(uniqPlanes[i].n, uniqPlanes[j].n));
      if (cLen > bestCross) { bestCross = cLen; pA = uniqPlanes[i]; pB = uniqPlanes[j]; }
    }
  }
  if (bestCross < 1e-8) {
    fail('parallel', `adjacent planes are parallel at ${kind} vertex ${vertexId}`);
  }
  const lineDir = unitCross(pA.n, pB.n);
  const dx0 = solve3(
    [pA.n, pB.n, lineDir],
    [dot(pA.n, sub(pA.o, refPt)), dot(pB.n, sub(pB.o, refPt)), 0],
  );
  if (!dx0) {
    fail('parallel', `failed to intersect planes at ${kind} vertex ${vertexId}`);
  }
  return { lineDir, dx0 };
}

export function solveAnalyticPlaneCylinderVertex(
  planes: readonly AnalyticPlaneEq[],
  cyl: AnalyticCylEq,
  refPoint: Point,
  tol: number,
  vertexId: string,
  fail: FaceEditFailFn,
  tangencyScaleMM?: number,
): Point {
  const radRef =
    cyl.selected && cyl.origR !== undefined
      ? radialScaleAboutAxis(refPoint, cyl.c, cyl.a, cyl.r / cyl.origR)
      : refPoint;
  const uniqPlanes = dedupePlanes(planes, tol, radRef);
  if (uniqPlanes.length === 1) {
    const p = uniqPlanes[0];
    const denom = dot(p.n, cyl.a);
    if (Math.abs(denom) < 1e-8) {
      fail('parallel', `plane is parallel to adjacent cylinder axis at vertex ${vertexId}`);
    }
    const t = dot(p.n, sub(p.o, radRef)) / denom;
    return addScaled(radRef, cyl.a, t);
  }
  if (uniqPlanes.length >= 2) {
    if (tangencyScaleMM !== undefined) {
      const tangentPlane = uniqPlanes.find(p => {
        if (Math.abs(dot(p.n, cyl.a)) > 1e-6) return false;
        const signedDist = dotSub(p.o, cyl.c, p.n);
        return Math.abs(Math.abs(signedDist) - cyl.r) <= Math.max(1e-5, 1e3 * tol) * Math.max(1, tangencyScaleMM * 1e-3);
      });
      const capPlane = tangentPlane
        ? uniqPlanes.find(p => p !== tangentPlane && Math.abs(dot(p.n, cyl.a)) > 1e-6)
        : undefined;
      if (tangentPlane && capPlane && uniqPlanes.length === 2) {
        const signedDist = dotSub(tangentPlane.o, cyl.c, tangentPlane.n);
        const radialDir = signedDist >= 0 ? tangentPlane.n : neg(tangentPlane.n);
        const onGen = addScaled(cyl.c, radialDir, cyl.r);
        const t = dot(capPlane.n, sub(capPlane.o, onGen)) / dot(capPlane.n, cyl.a);
        const pt = addScaled(onGen, cyl.a, t);
        const residualTol = Math.max(1e-5, 1e3 * tol);
        if (
          Math.abs(dot(tangentPlane.n, sub(pt, tangentPlane.o))) <= residualTol
          && Math.abs(dot(capPlane.n, sub(pt, capPlane.o))) <= residualTol
        ) {
          return pt;
        }
      }
    }
    const { lineDir, dx0 } = intersectBestPlanePair(uniqPlanes, radRef, 'cylinder', vertexId, fail);
    const perp = (v: Point): Point => subScaled(v, cyl.a, dot(v, cyl.a));
    const q0 = perp(add(sub(radRef, cyl.c), dx0));
    const qd = perp(lineDir);
    const aCoef = lenSq(qd);
    if (aCoef < 1e-12) {
      fail('topology', `plane intersection runs parallel to cylinder axis at vertex ${vertexId}`);
    }
    const bCoef = 2 * dot(q0, qd);
    const cCoef = lenSq(q0) - cyl.r * cyl.r;
    const disc = bCoef * bCoef - 4 * aCoef * cCoef;
    const discSlack = Math.max(1e-6 * cyl.r * cyl.r, 4 * cyl.r * tol) * aCoef;
    if (disc < -discSlack) {
      fail('topology', `planes miss adjacent cylinder at vertex ${vertexId}`);
    }
    const sq = Math.sqrt(Math.max(0, disc));
    const d1 = addScaled(dx0, lineDir, (-bCoef + sq) / (2 * aCoef));
    const d2 = addScaled(dx0, lineDir, (-bCoef - sq) / (2 * aCoef));
    const chosen = add(radRef, len(d1) <= len(d2) ? d1 : d2);
    const residualTol = Math.max(1e-5, 1e3 * tol);
    for (const p of uniqPlanes) {
      if (Math.abs(dot(p.n, sub(chosen, p.o))) > residualTol) {
        fail('topology', `faces do not meet cleanly at cylinder vertex ${vertexId}`);
      }
    }
    return chosen;
  }
  fail('topology', `invalid plane-cylinder incidence at vertex ${vertexId}`);
}

export function solveAnalyticPlaneConeVertex(
  planes: readonly AnalyticPlaneEq[],
  cone: AnalyticConeEq,
  origRefPoint: Point,
  tol: number,
  vertexId: string,
  fail: FaceEditFailFn,
  verifyResidual = false,
): Point {
  const refPt =
    cone.selected && cone.origApex !== undefined
      ? add(origRefPoint, sub(cone.apex, cone.origApex))
      : origRefPoint;
  const uniqPlanes = dedupePlanes(planes, tol, refPt);
  if (uniqPlanes.length === 1) {
    const p = uniqPlanes[0];
    const rDir = sub(refPt, cone.apex);
    const rLen = len(rDir);
    if (!(rLen > Math.max(1e-9, tol))) {
      fail('degenerate', `vertex ${vertexId} coincides with cone apex`);
    }
    const denom = dot(p.n, rDir);
    if (Math.abs(denom) < 1e-9 * rLen) {
      fail('parallel', `plane is parallel to adjacent cone ruling at vertex ${vertexId}`);
    }
    const t = dot(p.n, sub(p.o, cone.apex)) / denom;
    if (!(t > 1e-6)) {
      fail('degenerate', `plane crosses cone apex at vertex ${vertexId}`);
    }
    return addScaled(cone.apex, rDir, t);
  }
  if (uniqPlanes.length >= 2) {
    const { lineDir, dx0 } = intersectBestPlanePair(uniqPlanes, refPt, 'cone', vertexId, fail);
    const x0 = add(refPt, dx0);
    const q0 = sub(x0, cone.apex);
    const z0 = dot(q0, cone.a);
    const zd = dot(lineDir, cone.a);
    const p0 = subScaled(q0, cone.a, z0);
    const pd = subScaled(lineDir, cone.a, zd);
    const s2 = cone.slope * cone.slope;
    const aCoef = lenSq(pd) - s2 * zd * zd;
    const bCoef = 2 * (dot(p0, pd) - s2 * z0 * zd);
    const cCoef = lenSq(p0) - s2 * z0 * z0;
    const candidates: Point[] = [];
    if (Math.abs(aCoef) < 1e-12) {
      if (Math.abs(bCoef) > 1e-12) candidates.push(addScaled(x0, lineDir, -cCoef / bCoef));
    } else {
      const disc = bCoef * bCoef - 4 * aCoef * cCoef;
      const slack = Math.max(1e-6, 4 * tol) * Math.abs(aCoef);
      if (disc < -slack) {
        fail('topology', `planes miss adjacent cone at vertex ${vertexId}`);
      }
      const sq = Math.sqrt(Math.max(0, disc));
      candidates.push(addScaled(x0, lineDir, (-bCoef + sq) / (2 * aCoef)));
      candidates.push(addScaled(x0, lineDir, (-bCoef - sq) / (2 * aCoef)));
    }
    const valid = candidates.filter(pt => dotSub(pt, cone.apex, cone.a) > Math.max(1e-6, 10 * tol));
    if (!valid.length) {
      fail('degenerate', `planes miss active half-cone at vertex ${vertexId}`);
    }
    valid.sort((u, v) => dist(u, refPt) - dist(v, refPt));
    const chosen = valid[0];
    if (verifyResidual) {
      const residualTol = Math.max(1e-5, 1e3 * tol);
      for (const p of uniqPlanes) {
        if (Math.abs(dot(p.n, sub(chosen, p.o))) > residualTol) {
          fail('topology', `faces do not meet cleanly at cone vertex ${vertexId}`);
        }
      }
    }
    return chosen;
  }
  fail('topology', `invalid plane-cone incidence at vertex ${vertexId}`);
}

export function projectCurveAlongCylinderToPlane(
  curve: Curve,
  cyl: AnalyticCylEq,
  plane: AnalyticPlaneEq,
  fail: FaceEditFailFn,
): Curve {
  const denom = dot(plane.n, cyl.a);
  if (Math.abs(denom) < 1e-8) {
    fail('parallel', 'plane is parallel to adjacent cylinder axis');
  }
  const hasScale = cyl.selected && cyl.origR !== undefined;
  const factor = hasScale ? cyl.r / cyl.origR! : 1;
  const controlPoints = curve.controlPoints.map(pt => {
    const base = hasScale ? radialScaleAboutAxis(pt, cyl.c, cyl.a, factor) : pt;
    const t = dot(plane.n, sub(plane.o, base)) / denom;
    return addScaled(base, cyl.a, t);
  });
  return { ...curve, controlPoints };
}

export function projectCurveAlongConeToPlane(
  curve: Curve,
  cone: AnalyticConeEq,
  plane: AnalyticPlaneEq,
  tol: number,
  fail: FaceEditFailFn,
): Curve {
  const d0 = dot(plane.n, sub(plane.o, cone.apex));
  if (Math.abs(d0) < Math.max(1e-8, 10 * tol)) {
    fail('degenerate', 'plane passes through adjacent cone apex');
  }
  const hasShift = cone.selected && cone.origApex !== undefined;
  const apexDelta = hasShift ? sub(cone.apex, cone.origApex!) : null;
  const controlPoints: Point[] = [];
  const rawWeights: number[] = [];
  for (let i = 0; i < curve.controlPoints.length; i++) {
    const base = apexDelta ? add(curve.controlPoints[i], apexDelta) : curve.controlPoints[i];
    const dir = sub(base, cone.apex);
    const s = dot(plane.n, dir) / d0;
    if (!(s > 1e-6) || !Number.isFinite(s)) {
      fail('degenerate', 'plane produces unbounded or inverted section on adjacent cone');
    }
    controlPoints.push(addScaled(cone.apex, dir, 1 / s));
    rawWeights.push(curve.weights[i] * s);
  }
  const wScale = rawWeights[0] / curve.weights[0];
  const weights = rawWeights.map(w => w / wScale);
  return { ...curve, controlPoints, weights };
}

export function solveAnalyticEditedVertices(
  brep: Brep,
  selectedIds: ReadonlySet<string>,
  vertexFaces: ReadonlyMap<string, Set<BrepFace>>,
  faceGeo: ReadonlyMap<string, FaceGeometry>,
  updatedPlane: ReadonlyMap<string, AnalyticPlaneEq>,
  updatedCyl: ReadonlyMap<string, AnalyticCylEq>,
  updatedCone: ReadonlyMap<string, AnalyticConeEq>,
  tol: number,
  coordScaleMM: number,
  fail: FaceEditFailFn,
  onUnsupported: (detail: string) => never,
  mapPoint?: (p: Point) => Point,
  cylShift?: ReadonlyMap<string, Point>,
): { readonly newVertexPoint: Map<string, Point>; readonly vertexMoved: Set<string> } {
  const isTransform = !!mapPoint;
  const newVertexPoint = new Map<string, Point>();
  const vertexMoved = new Set<string>();
  for (const v of brep.vertices) {
    const incFaces = [...(vertexFaces.get(v.id) ?? [])];
    if (!incFaces.some(f => selectedIds.has(f.id) || cylShift?.has(f.id))) {
      newVertexPoint.set(v.id, v.point);
      continue;
    }
    vertexMoved.add(v.id);
    if (mapPoint && incFaces.every(f => selectedIds.has(f.id))) {
      newVertexPoint.set(v.id, mapPoint(v.point));
      continue;
    }
    const planes: AnalyticPlaneEq[] = [];
    const cyls: AnalyticCylEq[] = [];
    const cones: AnalyticConeEq[] = [];
    for (const f of incFaces) {
      const g = faceGeo.get(f.id)!;
      if (g.kind === 'plane') planes.push(updatedPlane.get(f.id)!);
      else if (g.kind === 'cylinder') cyls.push(updatedCyl.get(f.id)!);
      else if (updatedCone.has(f.id)) cones.push(updatedCone.get(f.id)!);
      else onUnsupported(`adjacent face ${f.name ?? f.id} (${g.kind}) cannot be re-intersected`);
    }
    const uniqCyls = dedupeCylinders(cyls, tol, !isTransform);
    const uniqCones = dedupeCones(cones, tol, !isTransform);
    if (!uniqCyls.length && !uniqCones.length) {
      const refPt = mapPoint && planes.filter(p => p.selected).length >= 2 ? mapPoint(v.point) : v.point;
      newVertexPoint.set(v.id, solveAnalyticPlanarVertex(planes, tol, v.id, refPt, fail, isTransform));
    } else if (uniqCyls.length === 1 && !uniqCones.length) {
      const cy = uniqCyls[0];
      const refPt = cy.shift ? add(v.point, cy.shift) : cy.selected && mapPoint ? mapPoint(v.point) : v.point;
      newVertexPoint.set(v.id, solveAnalyticPlaneCylinderVertex(planes, cy, refPt, tol, v.id, fail, coordScaleMM));
    } else if (!uniqCyls.length && uniqCones.length === 1) {
      const cn = uniqCones[0];
      const refPt = cn.selected && mapPoint ? mapPoint(v.point) : v.point;
      newVertexPoint.set(v.id, solveAnalyticPlaneConeVertex(planes, cn, refPt, tol, v.id, fail, isTransform));
    } else {
      onUnsupported(`re-intersecting multiple distinct curved surfaces at vertex ${v.id} is not supported`);
    }
  }
  return { newVertexPoint, vertexMoved };
}

export function projectAnalyticCurvedEdge(
  e: BrepEdge,
  inc: readonly BrepFace[],
  p0: Point,
  p1: Point,
  faceGeo: ReadonlyMap<string, FaceGeometry>,
  updatedPlane: ReadonlyMap<string, AnalyticPlaneEq>,
  updatedCyl: ReadonlyMap<string, AnalyticCylEq>,
  updatedCone: ReadonlyMap<string, AnalyticConeEq>,
  tol: number,
  fail: FaceEditFailFn,
  onEndpointMismatch: (detail: string) => never,
  mapPoint?: (p: Point) => Point,
): BrepEdge | null {
  if (inc.length !== 2) return null;
  const planeFace = inc.find(f => faceGeo.get(f.id)?.kind === 'plane');
  const cylFace = inc.find(f => faceGeo.get(f.id)?.kind === 'cylinder');
  const coneFace = inc.find(f => updatedCone.has(f.id));
  if (!planeFace || (!cylFace && !coneFace)) return null;
  const pe = updatedPlane.get(planeFace.id)!;
  let projCurve: Curve;
  if (cylFace) {
    const cy = updatedCyl.get(cylFace.id)!;
    const baseCurve = cy.shift
      ? { ...e.curve, controlPoints: e.curve.controlPoints.map(pt => add(pt, cy.shift!)) }
      : cy.selected && mapPoint
        ? { ...e.curve, controlPoints: e.curve.controlPoints.map(mapPoint) }
        : e.curve;
    projCurve = projectCurveAlongCylinderToPlane(baseCurve, cy, pe, fail);
  } else {
    const cn = updatedCone.get(coneFace!.id)!;
    const baseCurve = cn.selected && mapPoint
      ? { ...e.curve, controlPoints: e.curve.controlPoints.map(mapPoint) }
      : e.curve;
    projCurve = projectCurveAlongConeToPlane(baseCurve, cn, pe, tol, fail);
  }
  const [t0, t1] = curveDomain(projCurve);
  const epTol = Math.max(1e-5, 1e3 * tol);
  if (dist(evaluateCurve(projCurve, t0), p0) > epTol || dist(evaluateCurve(projCurve, t1), p1) > epTol) {
    onEndpointMismatch(`edge ${e.name ?? e.id} curve endpoints changed on ${cylFace ? 'cylinder' : 'cone'} trimming`);
  }
  return { ...e, curve: projCurve };
}

export function extendAnalyticCylinderSurface(surface: Surface, cyl: AnalyticCylEq, zMin: number, zMax: number): Surface {
  const hasScale = cyl.selected && cyl.origR !== undefined;
  const factor = hasScale ? cyl.r / cyl.origR! : 1;
  const pad = Math.max(0.5, 0.25 * Math.max(zMax - zMin, 1));
  const loZ = zMin - pad;
  const hiZ = zMax + pad;
  const cp = surface.controlPoints.map(row =>
    row.map(pt => (hasScale ? radialScaleAboutAxis(pt, cyl.c, cyl.a, factor) : ([...pt] as Point))),
  );
  const axial = (pt: Point): number => dotSub(pt, cyl.c, cyl.a);

  if (surface.degreeU === 1 && cp.length === 2) {
    const z0 = axial(cp[0][0]);
    const z1 = axial(cp[1][0]);
    const loRow = z0 <= z1 ? 0 : 1;
    const hiRow = 1 - loRow;
    const dLo = loZ - axial(cp[loRow][0]);
    const dHi = hiZ - axial(cp[hiRow][0]);
    cp[loRow] = cp[loRow].map(p => addScaled(p, cyl.a, dLo));
    cp[hiRow] = cp[hiRow].map(p => addScaled(p, cyl.a, dHi));
    return { ...surface, controlPoints: cp };
  }
  if (surface.degreeV === 1 && cp[0].length === 2) {
    const z0 = axial(cp[0][0]);
    const z1 = axial(cp[0][1]);
    const loCol = z0 <= z1 ? 0 : 1;
    const hiCol = 1 - loCol;
    const dLo = loZ - axial(cp[0][loCol]);
    const dHi = hiZ - axial(cp[0][hiCol]);
    for (let i = 0; i < cp.length; i++) {
      cp[i][loCol] = addScaled(cp[i][loCol], cyl.a, dLo);
      cp[i][hiCol] = addScaled(cp[i][hiCol], cyl.a, dHi);
    }
    return { ...surface, controlPoints: cp };
  }
  return hasScale ? { ...surface, controlPoints: cp } : surface;
}

export function extendAnalyticConeSurface(surface: Surface, cone: AnalyticConeEq, zMin: number, zMax: number): Surface {
  const hasShift = cone.selected && cone.origApex !== undefined;
  const apexDelta = hasShift ? sub(cone.apex, cone.origApex!) : null;
  const pad = Math.max(0.5, 0.25 * Math.max(zMax - zMin, 1));
  const loZ = clamp(0.5 * zMin, Math.max(0.25 * zMin, zMin - pad), 1e-2);
  const hiZ = zMax + pad;
  const cp = surface.controlPoints.map(row =>
    row.map(pt => (apexDelta ? add(pt, apexDelta) : ([...pt] as Point))),
  );
  if (!(loZ > 1e-6 && hiZ > loZ)) return hasShift ? { ...surface, controlPoints: cp } : surface;
  const axial = (pt: Point): number => dotSub(pt, cone.apex, cone.a);
  const scaleFromApex = (pt: Point, k: number): Point => addScaled(cone.apex, sub(pt, cone.apex), k);

  if (surface.degreeU === 1 && cp.length === 2) {
    const z0 = axial(cp[0][0]);
    const z1 = axial(cp[1][0]);
    if (z0 > 1e-6 && z1 > 1e-6) {
      const loRow = z0 <= z1 ? 0 : 1;
      const hiRow = 1 - loRow;
      const kLo = loZ / axial(cp[loRow][0]);
      const kHi = hiZ / axial(cp[hiRow][0]);
      cp[loRow] = cp[loRow].map(p => scaleFromApex(p, kLo));
      cp[hiRow] = cp[hiRow].map(p => scaleFromApex(p, kHi));
      return { ...surface, controlPoints: cp };
    }
  }
  if (surface.degreeV === 1 && cp[0].length === 2) {
    const z0 = axial(cp[0][0]);
    const z1 = axial(cp[0][1]);
    if (z0 > 1e-6 && z1 > 1e-6) {
      const loCol = z0 <= z1 ? 0 : 1;
      const hiCol = 1 - loCol;
      const kLo = loZ / axial(cp[0][loCol]);
      const kHi = hiZ / axial(cp[0][hiCol]);
      for (let i = 0; i < cp.length; i++) {
        cp[i][loCol] = scaleFromApex(cp[i][loCol], kLo);
        cp[i][hiCol] = scaleFromApex(cp[i][hiCol], kHi);
      }
      return { ...surface, controlPoints: cp };
    }
  }
  return hasShift ? { ...surface, controlPoints: cp } : surface;
}

export function buildFaceVertexAdjacency(
  brep: Brep,
  loopById: ReadonlyMap<string, BrepLoop>,
  coedgeById: ReadonlyMap<string, BrepCoedge>,
  edgeById: ReadonlyMap<string, BrepEdge>,
): {
  readonly edgeFaces: Map<string, BrepFace[]>;
  readonly vertexFaces: Map<string, Set<BrepFace>>;
  readonly vertexEdges: Map<string, Set<string>>;
} {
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
          addToMapSet(vertexFaces, vid, f);
          addToMapSet(vertexEdges, vid, e.id);
        }
      }
    }
  }
  return { edgeFaces, vertexFaces, vertexEdges };
}

function segmentsIntersect2D(a: XY, b: XY, c: XY, d: XY, eps: number): boolean {
  const maxAx = Math.max(a[0], b[0]), minAx = Math.min(a[0], b[0]);
  const maxAy = Math.max(a[1], b[1]), minAy = Math.min(a[1], b[1]);
  const maxCx = Math.max(c[0], d[0]), minCx = Math.min(c[0], d[0]);
  const maxCy = Math.max(c[1], d[1]), minCy = Math.min(c[1], d[1]);
  if (maxAx + eps < minCx || maxCx + eps < minAx || maxAy + eps < minCy || maxCy + eps < minAy) return false;
  const cross2 = (p: XY, q: XY, r: XY) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = cross2(c, d, a);
  const d2 = cross2(c, d, b);
  const d3 = cross2(a, b, c);
  const d4 = cross2(a, b, d);
  if (((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))) {
    return true;
  }
  const onSeg = (p: XY, q: XY, r: XY) =>
    Math.abs(cross2(p, q, r)) <= eps * Math.max(1, dist2(q, p))
    && r[0] >= Math.min(p[0], q[0]) - eps
    && r[0] <= Math.max(p[0], q[0]) + eps
    && r[1] >= Math.min(p[1], q[1]) - eps
    && r[1] <= Math.max(p[1], q[1]) + eps;
  return onSeg(c, d, a) || onSeg(c, d, b) || onSeg(a, b, c) || onSeg(a, b, d);
}

export function checkAnalyticPlanarLoops(
  face: BrepFace,
  loopById: ReadonlyMap<string, BrepLoop>,
  coedgeById: ReadonlyMap<string, BrepCoedge>,
  edgeById: ReadonlyMap<string, BrepEdge>,
  plane: AnalyticPlaneEq,
  tol: number,
  curvedSteps: number,
  checkSelfAndHoleContainment: boolean,
  onFail: (detail: string) => never,
): void {
  const n = plane.n;
  const e1 = unit(Math.abs(n[0]) < 0.9 ? cross([1, 0, 0], n) : cross([0, 1, 0], n));
  const e2 = unitCross(n, e1);

  let netArea = 0;
  let totalPerimeter = 0;
  let maxFaceEdgeTol = 0;
  let outerPoly: XY[] | null = null;
  const innerPolys: XY[][] = [];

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
      const steps = isLineCurve(e.curve) ? 1 : curvedSteps;
      for (let s = 0; s < steps; s++) {
        const u = isForward(c) ? t0 + ((t1 - t0) * s) / steps : t1 - ((t1 - t0) * s) / steps;
        rawPts.push(evaluateCurve(e.curve, u));
      }
    }
    if (rawPts.length < 3) {
      onFail(`face ${face.name ?? face.id} ${loop.kind} loop collapsed or inverted`);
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
      perimeter += dist2(b, a);
    }
    const area = signedArea2D(pts);
    const orientedArea = loop.kind === 'outer' ? area : -area;
    const minWidth = Math.max(1e-7, 2 * tol, loopEdgeTol);
    const minArea = Math.max(1e-14, 0.5 * perimeter * minWidth);
    if (!(perimeter > 0) || !(orientedArea > minArea)) {
      onFail(`face ${face.name ?? face.id} ${loop.kind} loop collapsed or inverted`);
    }
    if (checkSelfAndHoleContainment) {
      const m = pts.length;
      const selfEps = Math.max(1e-8, tol);
      for (let i = 0; i < m; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % m];
        for (let j = i + 2; j < m; j++) {
          if (i === 0 && j === m - 1) continue;
          const c = pts[j];
          const d = pts[(j + 1) % m];
          if (segmentsIntersect2D(a, b, c, d, selfEps)) {
            onFail(`face ${face.name ?? face.id} ${loop.kind} loop self-intersected`);
          }
        }
      }
      const commonPts: XY[] = rawPts.map(p => {
        const d = sub(p, plane.o);
        return [dot(d, e1), dot(d, e2)];
      });
      if (loop.kind === 'outer') outerPoly = commonPts;
      else innerPolys.push(commonPts);
    }
    netArea += area;
    totalPerimeter += perimeter;
  }

  if (checkSelfAndHoleContainment && outerPoly && innerPolys.length > 0) {
    const minWidth = Math.max(1e-7, 2 * tol, maxFaceEdgeTol);
    const minFaceArea = Math.max(1e-14, 0.5 * totalPerimeter * minWidth);
    if (!(netArea > minFaceArea)) {
      onFail(`face ${face.name ?? face.id} collapsed`);
    }
    const crossEps = Math.max(1e-8, tol);
    for (const inner of innerPolys) {
      for (let i = 0; i < inner.length; i++) {
        if (!pointInPolygon2D(inner[i], outerPoly)) {
          onFail(`inner loop crossed outer boundary on face ${face.name ?? face.id}`);
        }
        const a = inner[i];
        const b = inner[(i + 1) % inner.length];
        for (let j = 0; j < outerPoly.length; j++) {
          const c = outerPoly[j];
          const d = outerPoly[(j + 1) % outerPoly.length];
          if (segmentsIntersect2D(a, b, c, d, crossEps)) {
            onFail(`inner loop intersected outer boundary on face ${face.name ?? face.id}`);
          }
        }
      }
    }
    if (innerPolys.length >= 2) {
      for (let a = 0; a < innerPolys.length; a++) {
        const polyA = innerPolys[a];
        for (let b = a + 1; b < innerPolys.length; b++) {
          const polyB = innerPolys[b];
          if (pointInPolygon2D(polyA[0], polyB) || pointInPolygon2D(polyB[0], polyA)) {
            onFail(`inner loops overlapped on face ${face.name ?? face.id}`);
          }
          for (let i = 0; i < polyA.length; i++) {
            const p1 = polyA[i];
            const p2 = polyA[(i + 1) % polyA.length];
            for (let j = 0; j < polyB.length; j++) {
              const q1 = polyB[j];
              const q2 = polyB[(j + 1) % polyB.length];
              if (segmentsIntersect2D(p1, p2, q1, q2, crossEps)) {
                onFail(`inner loops intersected on face ${face.name ?? face.id}`);
              }
            }
          }
        }
      }
    }
  } else if (!checkSelfAndHoleContainment && face.loops.length > 1) {
    const minWidth = Math.max(1e-7, 2 * tol, maxFaceEdgeTol);
    const minFaceArea = Math.max(1e-14, 0.5 * totalPerimeter * minWidth);
    if (!(netArea > minFaceArea)) {
      onFail(`face ${face.name ?? face.id} became inverted or degenerate`);
    }
  }
}

export function rebuildAnalyticEditedFacesAndCoedges(
  brep: Brep,
  selectedIds: ReadonlySet<string>,
  changedEdgeIds: ReadonlySet<string>,
  loopById: ReadonlyMap<string, BrepLoop>,
  coedgeById: ReadonlyMap<string, BrepCoedge>,
  newEdgeMap: ReadonlyMap<string, BrepEdge>,
  faceGeo: ReadonlyMap<string, FaceGeometry>,
  updatedPlane: ReadonlyMap<string, AnalyticPlaneEq>,
  updatedCyl: ReadonlyMap<string, AnalyticCylEq>,
  updatedCone: ReadonlyMap<string, AnalyticConeEq>,
  tol: number,
  strictOffsetMode: boolean,
  onCollapse: (detail: string) => never,
  mapPoint?: (p: Point) => Point,
  mapDir?: (d: Point) => Point,
): {
  readonly newFaces: BrepFace[];
  readonly newCoedges: BrepCoedge[];
  readonly facesWithRebuiltSurface: Set<string>;
  readonly facesWithModifiedCurved: Set<string>;
} {
  const curvedSteps = strictOffsetMode ? 16 : 8;
  const checkSelfAndHoleContainment = strictOffsetMode;
  const requireAxialCylSpan = strictOffsetMode;
  const requireAxialConeSpan = strictOffsetMode;
  const newFaces: BrepFace[] = [];
  const faceNewSurface = new Map<string, Surface>();
  const facesWithRebuiltSurface = new Set<string>();
  const facesWithModifiedCurved = new Set<string>();

  for (const f of brep.faces) {
    let faceChanged = selectedIds.has(f.id);
    if (!faceChanged) {
      for (const lid of f.loops) {
        const lp = loopById.get(lid)!;
        for (const cid of lp.coedges) {
          const co = coedgeById.get(cid)!;
          if (changedEdgeIds.has(co.edge)) { faceChanged = true; break; }
        }
        if (faceChanged) break;
      }
    }
    if (!faceChanged) {
      newFaces.push(f);
      continue;
    }

    const g = faceGeo.get(f.id)!;
    if (g.kind === 'plane') {
      const pe = updatedPlane.get(f.id)!;
      checkAnalyticPlanarLoops(f, loopById, coedgeById, newEdgeMap, pe, tol, curvedSteps, checkSelfAndHoleContainment, onCollapse);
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
        ? (pe.selected && mapDir ? mapDir(f.analytic.xAxis) : f.analytic.xAxis)
        : undefined;
      const rawSurf = f.surface as Surface;
      const surface = rebuildBilinearPlaneSurface(rawSurf.id, loopPts, pe.o, pe.n, xHint);
      const analytic = planeDescriptorFromBilinear(surface, 'forward');
      newFaces.push({ ...f, surface, sense: 'forward', analytic });
      faceNewSurface.set(f.id, surface);
      facesWithRebuiltSurface.add(f.id);
      continue;
    }

    if (g.kind === 'cylinder') {
      const cy = updatedCyl.get(f.id)!;
      const rawSurf = f.surface as Surface;
      const baseSurf = cy.shift
        ? { ...rawSurf, controlPoints: rawSurf.controlPoints.map(row => row.map(pt => add(pt, cy.shift!))) }
        : cy.selected && mapPoint
          ? { ...rawSurf, controlPoints: rawSurf.controlPoints.map(row => row.map(mapPoint)) }
          : rawSurf;
      let zMin = Infinity, zMax = -Infinity;
      for (const lid of f.loops) {
        const lp = loopById.get(lid)!;
        for (const cid of lp.coedges) {
          const co = coedgeById.get(cid)!;
          const ed = newEdgeMap.get(co.edge)!;
          for (const cp of ed.curve.controlPoints) {
            const z = dotSub(cp, cy.c, cy.a);
            if (z < zMin) zMin = z;
            if (z > zMax) zMax = z;
          }
        }
      }
      if (requireAxialCylSpan) {
        if (!Number.isFinite(zMin) || !(zMax - zMin > Math.max(1e-6, 10 * tol))) {
          onCollapse(`cylindrical face ${f.name ?? f.id} collapsed axially`);
        }
      } else if (!Number.isFinite(zMin)) {
        zMin = -1; zMax = 1;
      }
      const surface = extendAnalyticCylinderSurface(baseSurf, cy, zMin, zMax);
      newFaces.push({ ...f, surface, analytic: analyticCylinder(cy.c, cy.a, cy.r, cy.out) });
      facesWithModifiedCurved.add(f.id);
      continue;
    }

    if (updatedCone.has(f.id)) {
      const cn = updatedCone.get(f.id)!;
      const rawSurf = f.surface as Surface;
      const baseSurf = cn.selected && mapPoint
        ? { ...rawSurf, controlPoints: rawSurf.controlPoints.map(row => row.map(mapPoint)) }
        : rawSurf;
      let zMin = Infinity, zMax = -Infinity;
      for (const lid of f.loops) {
        const lp = loopById.get(lid)!;
        for (const cid of lp.coedges) {
          const co = coedgeById.get(cid)!;
          const ed = newEdgeMap.get(co.edge)!;
          const [t0, t1] = curveDomain(ed.curve);
          const steps = isLineCurve(ed.curve) ? 1 : 8;
          for (let s = 0; s <= steps; s++) {
            const pt = evaluateCurve(ed.curve, t0 + ((t1 - t0) * s) / steps);
            const z = dotSub(pt, cn.apex, cn.a);
            if (z < zMin) zMin = z;
            if (z > zMax) zMax = z;
          }
        }
      }
      if (!Number.isFinite(zMin) || !(zMin > 1e-6) || (requireAxialConeSpan && !(zMax - zMin > Math.max(1e-6, 10 * tol)))) {
        onCollapse(`conical face ${f.name ?? f.id} collapsed past its apex`);
      }
      const surface = extendAnalyticConeSurface(baseSurf, cn, zMin, zMax);
      const zRef = 0.5 * (zMin + zMax);
      const refOrigin = addScaled(cn.apex, cn.a, zRef);
      newFaces.push({ ...f, surface, analytic: analyticCone(refOrigin, cn.a, cn.slope * zRef, cn.halfAngle, cn.out) });
      facesWithModifiedCurved.add(f.id);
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
      if (!co.pcurve && isLineCurve(ed.curve)) {
        const pcurveId = `pc_${co.id.replace(/[^A-Za-z0-9_-]/g, '_')}`;
        return { ...co, pcurve: affinePcurveOnBilinearPlane(ed.curve, surf, pcurveId) };
      }
      return co.pcurve ? { ...co, pcurve: affinePcurveOnBilinearPlane(ed.curve, surf, co.pcurve.id) } : co;
    }
    if (facesWithModifiedCurved.has(faceId)) {
      return co.pcurve ? { ...co, pcurve: null } : co;
    }
    return co;
  });

  return { newFaces, newCoedges, facesWithRebuiltSurface, facesWithModifiedCurved };
}
