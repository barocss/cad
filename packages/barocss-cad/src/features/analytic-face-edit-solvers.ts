// Shared analytic face-edit vertex, curve-projection, and surface-extension solvers (#5338).
// Single source of truth for `combine-cut-offset.ts` and `transform-face.ts`.
import { add, cross, dot, len, scale, solve3, sub, unit } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';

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
  return add(add(c, axial), scale(rad, factor));
}

export function dedupePlanes<T extends AnalyticPlaneEq>(list: readonly T[], tol: number, refPoint: Point): T[] {
  const out: T[] = [];
  for (const p of list) {
    const dp = dot(p.n, sub(p.o, refPoint));
    const dup = out.some(q => len(sub(q.n, p.n)) < 1e-9 && Math.abs(dot(q.n, sub(q.o, refPoint)) - dp) <= 10 * tol);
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
    return add(radRef, scale(cyl.a, t));
  }
  if (uniqPlanes.length >= 2) {
    if (tangencyScaleMM !== undefined) {
      const tangentPlane = uniqPlanes.find(p => {
        if (Math.abs(dot(p.n, cyl.a)) > 1e-6) return false;
        const signedDist = dot(sub(p.o, cyl.c), p.n);
        return Math.abs(Math.abs(signedDist) - cyl.r) <= Math.max(1e-5, 1e3 * tol) * Math.max(1, tangencyScaleMM * 1e-3);
      });
      const capPlane = tangentPlane
        ? uniqPlanes.find(p => p !== tangentPlane && Math.abs(dot(p.n, cyl.a)) > 1e-6)
        : undefined;
      if (tangentPlane && capPlane && uniqPlanes.length === 2) {
        const signedDist = dot(sub(tangentPlane.o, cyl.c), tangentPlane.n);
        const radialDir = signedDist >= 0 ? tangentPlane.n : scale(tangentPlane.n, -1);
        const onGen = add(cyl.c, scale(radialDir, cyl.r));
        const t = dot(capPlane.n, sub(capPlane.o, onGen)) / dot(capPlane.n, cyl.a);
        const pt = add(onGen, scale(cyl.a, t));
        const residualTol = Math.max(1e-5, 1e3 * tol);
        if (
          Math.abs(dot(tangentPlane.n, sub(pt, tangentPlane.o))) <= residualTol
          && Math.abs(dot(capPlane.n, sub(pt, capPlane.o))) <= residualTol
        ) {
          return pt;
        }
      }
    }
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
      fail('parallel', `adjacent planes are parallel at cylinder vertex ${vertexId}`);
    }
    const lineDir = unit(cross(pA.n, pB.n));
    const dx0 = solve3(
      [pA.n, pB.n, lineDir],
      [dot(pA.n, sub(pA.o, radRef)), dot(pB.n, sub(pB.o, radRef)), 0],
    );
    if (!dx0) {
      fail('parallel', `failed to intersect planes at cylinder vertex ${vertexId}`);
    }
    const perp = (v: Point): Point => sub(v, scale(cyl.a, dot(v, cyl.a)));
    const q0 = perp(add(sub(radRef, cyl.c), dx0));
    const qd = perp(lineDir);
    const aCoef = dot(qd, qd);
    if (aCoef < 1e-12) {
      fail('topology', `plane intersection runs parallel to cylinder axis at vertex ${vertexId}`);
    }
    const bCoef = 2 * dot(q0, qd);
    const cCoef = dot(q0, q0) - cyl.r * cyl.r;
    const disc = bCoef * bCoef - 4 * aCoef * cCoef;
    const discSlack = Math.max(1e-6 * cyl.r * cyl.r, 4 * cyl.r * tol) * aCoef;
    if (disc < -discSlack) {
      fail('topology', `planes miss adjacent cylinder at vertex ${vertexId}`);
    }
    const sq = Math.sqrt(Math.max(0, disc));
    const d1 = add(dx0, scale(lineDir, (-bCoef + sq) / (2 * aCoef)));
    const d2 = add(dx0, scale(lineDir, (-bCoef - sq) / (2 * aCoef)));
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
    return add(cone.apex, scale(rDir, t));
  }
  if (uniqPlanes.length >= 2) {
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
      fail('parallel', `adjacent planes are parallel at cone vertex ${vertexId}`);
    }
    const lineDir = unit(cross(pA.n, pB.n));
    const dx0 = solve3(
      [pA.n, pB.n, lineDir],
      [dot(pA.n, sub(pA.o, refPt)), dot(pB.n, sub(pB.o, refPt)), 0],
    );
    if (!dx0) {
      fail('parallel', `failed to intersect planes at cone vertex ${vertexId}`);
    }
    const x0 = add(refPt, dx0);
    const q0 = sub(x0, cone.apex);
    const z0 = dot(q0, cone.a);
    const zd = dot(lineDir, cone.a);
    const p0 = sub(q0, scale(cone.a, z0));
    const pd = sub(lineDir, scale(cone.a, zd));
    const s2 = cone.slope * cone.slope;
    const aCoef = dot(pd, pd) - s2 * zd * zd;
    const bCoef = 2 * (dot(p0, pd) - s2 * z0 * zd);
    const cCoef = dot(p0, p0) - s2 * z0 * z0;
    const candidates: Point[] = [];
    if (Math.abs(aCoef) < 1e-12) {
      if (Math.abs(bCoef) > 1e-12) candidates.push(add(x0, scale(lineDir, -cCoef / bCoef)));
    } else {
      const disc = bCoef * bCoef - 4 * aCoef * cCoef;
      const slack = Math.max(1e-6, 4 * tol) * Math.abs(aCoef);
      if (disc < -slack) {
        fail('topology', `planes miss adjacent cone at vertex ${vertexId}`);
      }
      const sq = Math.sqrt(Math.max(0, disc));
      candidates.push(add(x0, scale(lineDir, (-bCoef + sq) / (2 * aCoef))));
      candidates.push(add(x0, scale(lineDir, (-bCoef - sq) / (2 * aCoef))));
    }
    const valid = candidates.filter(pt => dot(sub(pt, cone.apex), cone.a) > Math.max(1e-6, 10 * tol));
    if (!valid.length) {
      fail('degenerate', `planes miss active half-cone at vertex ${vertexId}`);
    }
    valid.sort((u, v) => len(sub(u, refPt)) - len(sub(v, refPt)));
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
    return add(base, scale(cyl.a, t));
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
    controlPoints.push(add(cone.apex, scale(dir, 1 / s)));
    rawWeights.push(curve.weights[i] * s);
  }
  const wScale = rawWeights[0] / curve.weights[0];
  const weights = rawWeights.map(w => w / wScale);
  return { ...curve, controlPoints, weights };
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
  const axial = (pt: Point): number => dot(sub(pt, cyl.c), cyl.a);

  if (surface.degreeU === 1 && cp.length === 2) {
    const z0 = axial(cp[0][0]);
    const z1 = axial(cp[1][0]);
    const loRow = z0 <= z1 ? 0 : 1;
    const hiRow = 1 - loRow;
    const dLo = loZ - axial(cp[loRow][0]);
    const dHi = hiZ - axial(cp[hiRow][0]);
    cp[loRow] = cp[loRow].map(p => add(p, scale(cyl.a, dLo)));
    cp[hiRow] = cp[hiRow].map(p => add(p, scale(cyl.a, dHi)));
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
      cp[i][loCol] = add(cp[i][loCol], scale(cyl.a, dLo));
      cp[i][hiCol] = add(cp[i][hiCol], scale(cyl.a, dHi));
    }
    return { ...surface, controlPoints: cp };
  }
  return hasScale ? { ...surface, controlPoints: cp } : surface;
}

export function extendAnalyticConeSurface(surface: Surface, cone: AnalyticConeEq, zMin: number, zMax: number): Surface {
  const hasShift = cone.selected && cone.origApex !== undefined;
  const apexDelta = hasShift ? sub(cone.apex, cone.origApex!) : null;
  const pad = Math.max(0.5, 0.25 * Math.max(zMax - zMin, 1));
  const loZ = Math.max(Math.min(0.5 * zMin, 1e-2), Math.max(0.25 * zMin, zMin - pad));
  const hiZ = zMax + pad;
  const cp = surface.controlPoints.map(row =>
    row.map(pt => (apexDelta ? add(pt, apexDelta) : ([...pt] as Point))),
  );
  if (!(loZ > 1e-6 && hiZ > loZ)) return hasShift ? { ...surface, controlPoints: cp } : surface;
  const axial = (pt: Point): number => dot(sub(pt, cone.apex), cone.a);
  const scaleFromApex = (pt: Point, k: number): Point => add(cone.apex, scale(sub(pt, cone.apex), k));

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
