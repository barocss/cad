// Analytic Combine Cut Clearance Offset (#3867).
// Offsets a tool body's faces along their outward normals (positive = outward clearance,
// negative = inward press-fit) without mutating the original tool body, optionally
// rounding sharp edges shared between offset faces with exact analytic fillets.
import { finishBrepEdges } from '../blend/edge-finish.js';
import { booleanAnalytic, faceGeometry, type FaceGeometry, type NonManifoldMode } from '../brep/analytic-boolean.js';
import { analyticCone, analyticCylinder, planeDescriptorFromBilinear } from '../brep/analytic-descriptor.js';
import {
  BrepError,
  checkBrep,
  lineCurve,
  type Brep,
  type BrepCoedge,
  type BrepEdge,
  type BrepFace,
  type BrepLoop,
} from '../brep/brep-core.js';
import { attachOperationLineage } from '../brep/brep-lineage.js';
import { assignBrepEdgeNames } from '../brep/edge-names.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import { kernelDiagnosticOf, type KernelDiagnostic } from '../core/barocss-error.js';
import { curveDomain, evaluateCurve, surfaceD1Into, surfaceDomain } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { revolutionOf } from '../nurbs/surfaces/surface-revolution.js';
import { CadNumericPolicy, linearToleranceMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';

export type CombineCutOffsetFaces = 'all' | 'selected';
export type CombineCutOffsetEdges = 'sharp' | 'round';

export interface CombineCutClearanceOptions {
  /** Signed normal offset in mm: > 0 expands tool outward (clearance), < 0 shrinks tool inward (press-fit). */
  readonly offset?: number;
  /** Which faces of each tool body to offset. Default: `'all'`. */
  readonly offsetFaces?: CombineCutOffsetFaces;
  /** Face names (exact or base name before `#`) to offset when `offsetFaces === 'selected'`. */
  readonly facesToOffset?: readonly string[];
  /** Edge treatment between two offset faces: `'sharp'` (default) or `'round'`. */
  readonly offsetEdges?: CombineCutOffsetEdges;
  /** Fillet radius in mm when `offsetEdges === 'round'`. Default: `Math.abs(offset)`. */
  readonly roundRadius?: number;
}

export interface OffsetToolBodyResult {
  readonly brep: Brep;
  readonly modified: boolean;
  readonly offsetFaceNames: readonly string[];
  readonly roundedEdgeNames: readonly string[];
}

export type CombineOffsetRefusalCode =
  | 'COMBINE_OFFSET_INVALID_INPUT'
  | 'COMBINE_OFFSET_UNSUPPORTED'
  | 'COMBINE_OFFSET_TOOL_COLLAPSED'
  | 'COMBINE_OFFSET_ROUND_FAILED';

type PlaneEq = { readonly o: Point; readonly n: Point; readonly selected: boolean };
type CylEq = {
  readonly c: Point;
  readonly a: Point;
  readonly r: number;
  readonly origR: number;
  readonly out: 1 | -1;
  readonly selected: boolean;
};
type ConeEq = {
  readonly apex: Point;
  readonly origApex: Point;
  readonly a: Point;
  readonly slope: number;
  readonly halfAngle: number;
  readonly out: 1 | -1;
  readonly selected: boolean;
};
type XY = readonly [number, number];

const _coneD1Buf = new Float64Array(9);
const SMOOTH_NORMAL_DOT = 1 - 1e-4;

function refuse(
  brepCode: 'INPUT' | 'GEOMETRY',
  category: 'PARAMETER' | 'CAPABILITY' | 'GEOMETRY',
  diagnosticCode: CombineOffsetRefusalCode,
  detail: string,
  extra?: Partial<KernelDiagnostic>,
): never {
  throw new BrepError(brepCode, `${category}: [${diagnosticCode}] ${detail}`, undefined, undefined, {
    diagnosticCode,
    ...extra,
  });
}

function bodyScaleMM(brep: Brep): number {
  let maxCoord = 1;
  for (const v of brep.vertices) {
    for (let k = 0; k < 3; k++) maxCoord = Math.max(maxCoord, Math.abs(v.point[k]));
  }
  return maxCoord;
}

function readConeGeometry(face: BrepFace, scaleMM: number): Omit<ConeEq, 'selected' | 'origApex'> | null {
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

function solve3(rows: readonly [Point, Point, Point], b: readonly [number, number, number]): Point | null {
  const c0 = cross(rows[1], rows[2]);
  const det = dot(rows[0], c0);
  if (Math.abs(det) < 1e-12) return null;
  const c1 = cross(rows[2], rows[0]);
  const c2 = cross(rows[0], rows[1]);
  return scale(add(add(scale(c0, b[0]), scale(c1, b[1])), scale(c2, b[2])), 1 / det);
}

function dedupePlanes(list: readonly PlaneEq[], tol: number, refPoint: Point): PlaneEq[] {
  const out: PlaneEq[] = [];
  for (const p of list) {
    const dp = dot(p.n, sub(p.o, refPoint));
    const dup = out.some(q => len(sub(q.n, p.n)) < 1e-9 && Math.abs(dot(q.n, sub(q.o, refPoint)) - dp) <= 10 * tol);
    if (!dup) out.push(p);
  }
  return out;
}

function sameCylinderSupport(a: Pick<CylEq, 'c' | 'a' | 'r' | 'out'>, b: Pick<CylEq, 'c' | 'a' | 'r' | 'out'>, tol: number): boolean {
  return (
    a.out === b.out
    && len(cross(a.a, b.a)) < 1e-9
    && Math.abs(a.r - b.r) <= 10 * tol
    && len(cross(sub(a.c, b.c), b.a)) <= 10 * tol
  );
}

function dedupeCylinders(list: readonly CylEq[], tol: number): CylEq[] {
  const out: CylEq[] = [];
  for (const cy of list) {
    const dup = out.some(q => sameCylinderSupport(q, cy, tol));
    if (!dup) out.push(cy);
  }
  return out;
}

function sameConeSupport(
  a: Pick<ConeEq, 'apex' | 'a' | 'slope' | 'out'>,
  b: Pick<ConeEq, 'apex' | 'a' | 'slope' | 'out'>,
  tol: number,
): boolean {
  return (
    a.out === b.out
    && len(cross(a.a, b.a)) < 1e-9
    && dot(a.a, b.a) > 0
    && Math.abs(a.slope - b.slope) < 1e-7
    && len(sub(a.apex, b.apex)) <= 10 * tol
  );
}

function dedupeCones(list: readonly ConeEq[], tol: number): ConeEq[] {
  const out: ConeEq[] = [];
  for (const cn of list) {
    const dup = out.some(q => sameConeSupport(q, cn, tol));
    if (!dup) out.push(cn);
  }
  return out;
}

function radialScaleAboutAxis(pt: Point, c: Point, a: Point, factor: number): Point {
  const d = sub(pt, c);
  const z = dot(d, a);
  const axial = scale(a, z);
  const rad = sub(d, axial);
  return add(add(c, axial), scale(rad, factor));
}

function solvePlanarVertex(planes: readonly PlaneEq[], tol: number, vertexId: string, refPoint: Point): Point {
  const uniq = dedupePlanes(planes, tol, refPoint);
  if (uniq.length < 3) {
    refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `vertex ${vertexId} has fewer than 3 independent support planes after offset`);
  }
  let bestTriple: [PlaneEq, PlaneEq, PlaneEq] | null = null;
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
    refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `offset planes became parallel or ill-conditioned at vertex ${vertexId}`);
  }
  const [p0, p1, p2] = bestTriple;
  const delta0 = solve3(
    [p0.n, p1.n, p2.n],
    [dot(p0.n, sub(p0.o, refPoint)), dot(p1.n, sub(p1.o, refPoint)), dot(p2.n, sub(p2.o, refPoint))],
  );
  if (!delta0) {
    refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `failed to intersect offset planes at vertex ${vertexId}`);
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
      refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `offset faces no longer meet cleanly at multi-plane vertex ${vertexId}`);
    }
  }
  return pt;
}

function solveMixedPlaneCylinderVertex(
  planes: readonly PlaneEq[],
  cyl: CylEq,
  origPoint: Point,
  tol: number,
  scaleMM: number,
  vertexId: string,
): Point {
  const radRef = cyl.selected ? radialScaleAboutAxis(origPoint, cyl.c, cyl.a, cyl.r / cyl.origR) : origPoint;
  const uniqPlanes = dedupePlanes(planes, tol, radRef);
  if (uniqPlanes.length === 1) {
    const p = uniqPlanes[0];
    const denom = dot(p.n, cyl.a);
    if (Math.abs(denom) < 1e-8) {
      refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `cap plane is parallel to cylinder axis at vertex ${vertexId}`);
    }
    const t = dot(p.n, sub(p.o, radRef)) / denom;
    return add(radRef, scale(cyl.a, t));
  }
  if (uniqPlanes.length >= 2) {
    // Detect exact plane-cylinder tangency (e.g., stadium/rounded-slot walls tangent to corner cylinders)
    // to avoid quadratic discriminant cancellation when Δ ≈ 0.
    const tangentPlane = uniqPlanes.find(p => {
      if (Math.abs(dot(p.n, cyl.a)) > 1e-6) return false;
      const signedDist = dot(sub(p.o, cyl.c), p.n);
      return Math.abs(Math.abs(signedDist) - cyl.r) <= Math.max(1e-5, 1e3 * tol) * Math.max(1, scaleMM * 1e-3);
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
      refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `adjacent planes became parallel at cylinder vertex ${vertexId}`);
    }
    const lineDir = unit(cross(pA.n, pB.n));
    const dx0 = solve3(
      [pA.n, pB.n, lineDir],
      [dot(pA.n, sub(pA.o, radRef)), dot(pB.n, sub(pB.o, radRef)), 0],
    );
    if (!dx0) {
      refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `failed to intersect planes at cylinder vertex ${vertexId}`);
    }
    const perp = (v: Point): Point => sub(v, scale(cyl.a, dot(v, cyl.a)));
    const q0 = perp(add(sub(radRef, cyl.c), dx0));
    const qd = perp(lineDir);
    const aCoef = dot(qd, qd);
    if (aCoef < 1e-12) {
      refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `plane intersection runs parallel to cylinder axis at vertex ${vertexId}`);
    }
    const bCoef = 2 * dot(q0, qd);
    const cCoef = dot(q0, q0) - cyl.r * cyl.r;
    const disc = bCoef * bCoef - 4 * aCoef * cCoef;
    const discSlack = Math.max(1e-6 * cyl.r * cyl.r, 4 * cyl.r * tol) * aCoef;
    if (disc < -discSlack) {
      refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `offset planes miss adjacent cylinder at vertex ${vertexId}`);
    }
    const sq = Math.sqrt(Math.max(0, disc));
    const d1 = add(dx0, scale(lineDir, (-bCoef + sq) / (2 * aCoef)));
    const d2 = add(dx0, scale(lineDir, (-bCoef - sq) / (2 * aCoef)));
    const chosen = add(radRef, len(d1) <= len(d2) ? d1 : d2);
    const residualTol = Math.max(1e-5, 1e3 * tol);
    for (const p of uniqPlanes) {
      if (Math.abs(dot(p.n, sub(chosen, p.o))) > residualTol) {
        refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `offset faces do not meet cleanly at cylinder vertex ${vertexId}`);
      }
    }
    return chosen;
  }
  refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `invalid plane-cylinder incidence at vertex ${vertexId}`);
}

function solveMixedPlaneConeVertex(
  planes: readonly PlaneEq[],
  cone: ConeEq,
  origPoint: Point,
  tol: number,
  vertexId: string,
): Point {
  const apexDelta = sub(cone.apex, cone.origApex);
  const refPt = cone.selected ? add(origPoint, apexDelta) : origPoint;
  const uniqPlanes = dedupePlanes(planes, tol, refPt);
  if (uniqPlanes.length === 1) {
    const p = uniqPlanes[0];
    const rDir = sub(refPt, cone.apex);
    const rLen = len(rDir);
    if (!(rLen > Math.max(1e-9, tol))) {
      refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `vertex ${vertexId} coincides with cone apex after offset`);
    }
    const denom = dot(p.n, rDir);
    if (Math.abs(denom) < 1e-9 * rLen) {
      refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `plane is parallel to cone ruling at vertex ${vertexId}`);
    }
    const t = dot(p.n, sub(p.o, cone.apex)) / denom;
    if (!(t > 1e-6)) {
      refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `offset plane crosses cone apex at vertex ${vertexId}`);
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
      refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `adjacent planes are parallel at cone vertex ${vertexId}`);
    }
    const lineDir = unit(cross(pA.n, pB.n));
    const dx0 = solve3(
      [pA.n, pB.n, lineDir],
      [dot(pA.n, sub(pA.o, refPt)), dot(pB.n, sub(pB.o, refPt)), 0],
    );
    if (!dx0) {
      refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `failed to intersect planes at cone vertex ${vertexId}`);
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
        refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `offset planes miss adjacent cone at vertex ${vertexId}`);
      }
      const sq = Math.sqrt(Math.max(0, disc));
      candidates.push(add(x0, scale(lineDir, (-bCoef + sq) / (2 * aCoef))));
      candidates.push(add(x0, scale(lineDir, (-bCoef - sq) / (2 * aCoef))));
    }
    const valid = candidates.filter(pt => dot(sub(pt, cone.apex), cone.a) > Math.max(1e-6, 10 * tol));
    if (!valid.length) {
      refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `offset planes miss active half-cone at vertex ${vertexId}`);
    }
    valid.sort((u, v) => len(sub(u, refPt)) - len(sub(v, refPt)));
    return valid[0];
  }
  refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `invalid plane-cone incidence at vertex ${vertexId}`);
}

function projectCurveAlongCylinderToPlane(curve: Curve, cyl: CylEq, plane: PlaneEq): Curve {
  const denom = dot(plane.n, cyl.a);
  if (Math.abs(denom) < 1e-8) {
    refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', 'plane is parallel to adjacent cylinder axis');
  }
  const factor = cyl.selected ? cyl.r / cyl.origR : 1;
  const controlPoints = curve.controlPoints.map(pt => {
    const scaled = cyl.selected ? radialScaleAboutAxis(pt, cyl.c, cyl.a, factor) : pt;
    const t = dot(plane.n, sub(plane.o, scaled)) / denom;
    return add(scaled, scale(cyl.a, t));
  });
  return { ...curve, controlPoints };
}

function projectCurveAlongConeToPlane(curve: Curve, cone: ConeEq, plane: PlaneEq, tol: number): Curve {
  const d0 = dot(plane.n, sub(plane.o, cone.apex));
  if (Math.abs(d0) < Math.max(1e-8, 10 * tol)) {
    refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', 'offset plane passes through adjacent cone apex');
  }
  const apexDelta = sub(cone.apex, cone.origApex);
  const controlPoints: Point[] = [];
  const rawWeights: number[] = [];
  for (let i = 0; i < curve.controlPoints.length; i++) {
    const base = cone.selected ? add(curve.controlPoints[i], apexDelta) : curve.controlPoints[i];
    const dir = sub(base, cone.apex);
    const s = dot(plane.n, dir) / d0;
    if (!(s > 1e-6) || !Number.isFinite(s)) {
      refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', 'offset plane produces unbounded or inverted section on cone');
    }
    controlPoints.push(add(cone.apex, scale(dir, 1 / s)));
    rawWeights.push(curve.weights[i] * s);
  }
  const wScale = rawWeights[0] / curve.weights[0];
  const weights = rawWeights.map(w => w / wScale);
  return { ...curve, controlPoints, weights };
}

function rebuildBilinearPlaneSurface(
  id: string,
  points: readonly Point[],
  origin: Point,
  normal: Point,
  xHint?: Point,
): Surface {
  const n = unit(normal);
  let uAxis: Point;
  if (xHint) {
    const proj = sub(xHint, scale(n, dot(xHint, n)));
    uAxis = len(proj) > 1e-9 ? unit(proj) : unit(Math.abs(n[0]) < 0.9 ? cross([1, 0, 0], n) : cross([0, 1, 0], n));
  } else {
    uAxis = unit(Math.abs(n[0]) < 0.9 ? cross([1, 0, 0], n) : cross([0, 1, 0], n));
  }
  const vAxis = unit(cross(n, uAxis));

  const localOrigin = points.length > 0
    ? sub(points[0], scale(n, dot(sub(points[0], origin), n)))
    : origin;

  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const pt of points) {
    const d = sub(pt, localOrigin);
    const u = dot(d, uAxis);
    const v = dot(d, vAxis);
    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
  }
  if (!Number.isFinite(uMin)) { uMin = -1; uMax = 1; vMin = -1; vMax = 1; }
  const pad = Math.max(0.5, 0.25 * Math.max(uMax - uMin, vMax - vMin, 1));
  const at = (u: number, v: number): Point => add(localOrigin, add(scale(uAxis, u), scale(vAxis, v)));
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [at(uMin - pad, vMin - pad), at(uMin - pad, vMax + pad)],
      [at(uMax + pad, vMin - pad), at(uMax + pad, vMax + pad)],
    ],
    weights: [[1, 1], [1, 1]],
  };
}

function affinePcurveOnBilinearPlane(edgeCurve: Curve, surface: Surface, id: string): Curve {
  const S00 = surface.controlPoints[0][0];
  const dU = sub(surface.controlPoints[1][0], S00);
  const dV = sub(surface.controlPoints[0][1], S00);
  const uLen2 = dot(dU, dU);
  const vLen2 = dot(dV, dV);
  const controlPoints = edgeCurve.controlPoints.map(pt => {
    const d = sub(pt, S00);
    return [dot(d, dU) / uLen2, dot(d, dV) / vLen2, 0] as Point;
  });
  return {
    kind: 'curve',
    id,
    degree: edgeCurve.degree,
    knots: [...edgeCurve.knots],
    controlPoints,
    weights: [...edgeCurve.weights],
  };
}

function extendCylinderSurface(surface: Surface, cyl: CylEq, zMin: number, zMax: number): Surface {
  const factor = cyl.selected ? cyl.r / cyl.origR : 1;
  const pad = Math.max(0.5, 0.25 * Math.max(zMax - zMin, 1));
  const loZ = zMin - pad;
  const hiZ = zMax + pad;
  const cp = surface.controlPoints.map(row =>
    row.map(pt => (cyl.selected ? radialScaleAboutAxis(pt, cyl.c, cyl.a, factor) : ([...pt] as Point))),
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
  return { ...surface, controlPoints: cp };
}

function extendConeSurface(surface: Surface, cone: ConeEq, zMin: number, zMax: number): Surface {
  const apexDelta = sub(cone.apex, cone.origApex);
  const pad = Math.max(0.5, 0.25 * Math.max(zMax - zMin, 1));
  const loZ = Math.max(Math.min(0.5 * zMin, 1e-2), Math.max(0.25 * zMin, zMin - pad));
  const hiZ = zMax + pad;
  const cp = surface.controlPoints.map(row =>
    row.map(pt => (cone.selected ? add(pt, apexDelta) : ([...pt] as Point))),
  );
  if (!(loZ > 1e-6 && hiZ > loZ)) return { ...surface, controlPoints: cp };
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
  return { ...surface, controlPoints: cp };
}

function signedArea2D(pts: readonly XY[]): number {
  if (pts.length < 3) return 0;
  const x0 = pts[0][0];
  const y0 = pts[0][1];
  let area2 = 0;
  for (let i = 1; i + 1 < pts.length; i++) {
    const ax = pts[i][0] - x0;
    const ay = pts[i][1] - y0;
    const bx = pts[i + 1][0] - x0;
    const by = pts[i + 1][1] - y0;
    area2 += ax * by - bx * ay;
  }
  return area2 / 2;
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
    Math.abs(cross2(p, q, r)) <= eps * Math.max(1, Math.hypot(q[0] - p[0], q[1] - p[1]))
    && r[0] >= Math.min(p[0], q[0]) - eps
    && r[0] <= Math.max(p[0], q[0]) + eps
    && r[1] >= Math.min(p[1], q[1]) - eps
    && r[1] <= Math.max(p[1], q[1]) + eps;
  return onSeg(c, d, a) || onSeg(c, d, b) || onSeg(a, b, c) || onSeg(a, b, d);
}

function pointInPolygon2D(pt: XY, poly: readonly XY[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const crosses = (yi > pt[1]) !== (yj > pt[1])
      && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi;
    if (crosses) inside = !inside;
  }
  return inside;
}

/** Validate updated planar face loops: winding, positive area, zero self-intersection, and hole containment. */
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
      const steps = e.curve.degree === 1 && e.curve.controlPoints.length === 2 ? 1 : 16;
      for (let s = 0; s < steps; s++) {
        const u = c.sense === 'forward' ? t0 + ((t1 - t0) * s) / steps : t1 - ((t1 - t0) * s) / steps;
        rawPts.push(evaluateCurve(e.curve, u));
      }
    }
    if (rawPts.length < 3) {
      refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `face ${face.name ?? face.id} ${loop.kind} loop collapsed after offset`);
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
      refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `face ${face.name ?? face.id} ${loop.kind} loop collapsed or inverted after offset`);
    }
    // Check non-adjacent edge self-intersection (catches concave L/U-shape pinch-off).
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
          refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `face ${face.name ?? face.id} ${loop.kind} loop self-intersected after offset`);
        }
      }
    }
    // Store in face-common 2D coordinates (relative to plane.o) for outer/inner checks.
    const commonPts: XY[] = rawPts.map(p => {
      const d = sub(p, plane.o);
      return [dot(d, e1), dot(d, e2)];
    });
    if (loop.kind === 'outer') outerPoly = commonPts;
    else innerPolys.push(commonPts);

    netArea += area;
    totalPerimeter += perimeter;
  }

  if (outerPoly && innerPolys.length > 0) {
    const minWidth = Math.max(1e-7, 2 * tol, maxFaceEdgeTol);
    const minFaceArea = Math.max(1e-14, 0.5 * totalPerimeter * minWidth);
    if (!(netArea > minFaceArea)) {
      refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `face ${face.name ?? face.id} collapsed after offset`);
    }
    const crossEps = Math.max(1e-8, tol);
    for (const inner of innerPolys) {
      for (let i = 0; i < inner.length; i++) {
        if (!pointInPolygon2D(inner[i], outerPoly)) {
          refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `inner loop crossed outer boundary on face ${face.name ?? face.id} after offset`);
        }
        const a = inner[i];
        const b = inner[(i + 1) % inner.length];
        for (let j = 0; j < outerPoly.length; j++) {
          const c = outerPoly[j];
          const d = outerPoly[(j + 1) % outerPoly.length];
          if (segmentsIntersect2D(a, b, c, d, crossEps)) {
            refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `inner loop intersected outer boundary on face ${face.name ?? face.id} after offset`);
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
            refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `inner loops overlapped on face ${face.name ?? face.id} after offset`);
          }
          for (let i = 0; i < polyA.length; i++) {
            const p1 = polyA[i];
            const p2 = polyA[(i + 1) % polyA.length];
            for (let j = 0; j < polyB.length; j++) {
              const q1 = polyB[j];
              const q2 = polyB[(j + 1) % polyB.length];
              if (segmentsIntersect2D(p1, p2, q1, q2, crossEps)) {
                refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `inner loops intersected on face ${face.name ?? face.id} after offset`);
              }
            }
          }
        }
      }
    }
  }
}

function faceOutwardNormalAt(
  face: BrepFace,
  geo: FaceGeometry,
  cone: ConeEq | undefined,
  pt: Point,
): Point | null {
  if (geo.kind === 'plane') return geo.n;
  if (geo.kind === 'cylinder') {
    const d = sub(pt, geo.c);
    const rad = sub(d, scale(geo.a, dot(d, geo.a)));
    const rLen = len(rad);
    return rLen > 1e-12 ? scale(rad, geo.out / rLen) : null;
  }
  if (cone) {
    const d = sub(pt, cone.apex);
    const rad = sub(d, scale(cone.a, dot(d, cone.a)));
    const rLen = len(rad);
    if (rLen <= 1e-12) return null;
    const radDir = scale(rad, 1 / rLen);
    return unit(scale(sub(scale(radDir, Math.cos(cone.halfAngle)), scale(cone.a, Math.sin(cone.halfAngle))), cone.out));
  }
  return null;
}

/** Validate Combine Cut clearance options upfront before geometry evaluation. */
export function validateCombineCutClearanceOptions(options: CombineCutClearanceOptions): {
  readonly offset: number;
  readonly offsetFaces: CombineCutOffsetFaces;
  readonly facesToOffset: readonly string[];
  readonly offsetEdges: CombineCutOffsetEdges;
  readonly roundRadius: number | undefined;
} {
  const offset = options.offset ?? 0;
  if (typeof offset !== 'number' || !Number.isFinite(offset) || Math.abs(offset) > CadNumericPolicy.coordinateAbs) {
    refuse('INPUT', 'PARAMETER', 'COMBINE_OFFSET_INVALID_INPUT', 'Combine Cut offset must be a finite number within the modeling range.');
  }
  const offsetFaces = options.offsetFaces ?? 'all';
  if (offsetFaces !== 'all' && offsetFaces !== 'selected') {
    refuse('INPUT', 'PARAMETER', 'COMBINE_OFFSET_INVALID_INPUT', 'Combine Cut offsetFaces must be "all" or "selected".');
  }
  let facesToOffset: readonly string[] = [];
  if (options.facesToOffset !== undefined) {
    if (!Array.isArray(options.facesToOffset) || !options.facesToOffset.every(s => typeof s === 'string' && s.trim().length > 0)) {
      refuse('INPUT', 'PARAMETER', 'COMBINE_OFFSET_INVALID_INPUT', 'Combine Cut facesToOffset must be an array of non-empty face names.');
    }
    facesToOffset = options.facesToOffset;
  }
  const offsetEdges = options.offsetEdges ?? 'sharp';
  if (offsetEdges !== 'sharp' && offsetEdges !== 'round') {
    refuse('INPUT', 'PARAMETER', 'COMBINE_OFFSET_INVALID_INPUT', 'Combine Cut offsetEdges must be "sharp" or "round".');
  }
  let roundRadius: number | undefined;
  if (options.roundRadius !== undefined) {
    if (
      typeof options.roundRadius !== 'number'
      || !Number.isFinite(options.roundRadius)
      || !(options.roundRadius > 0)
      || options.roundRadius > CadNumericPolicy.coordinateAbs
    ) {
      refuse('INPUT', 'PARAMETER', 'COMBINE_OFFSET_INVALID_INPUT', 'Combine Cut roundRadius must be a finite positive number within the modeling range.');
    }
    roundRadius = options.roundRadius;
  }
  return { offset, offsetFaces, facesToOffset, offsetEdges, roundRadius };
}

/**
 * Analytically offsets a closed solid tool body for a Combine Cut operation without mutating
 * the input B-Rep. Positive `offset` expands selected faces outward (clearance); negative
 * `offset` shrinks them inward (press-fit). When `offsetEdges === 'round'`, sharp edges
 * shared by two offset faces are analytically filleted with `roundRadius ?? Math.abs(offset)`.
 */
export function offsetToolBodyForCut(
  tool: Brep,
  options: CombineCutClearanceOptions,
  id = 'combine-cut-offset',
): OffsetToolBodyResult {
  const validated = validateCombineCutClearanceOptions(options);
  const { offset, offsetFaces, facesToOffset, offsetEdges } = validated;

  if (offset === 0) {
    return { brep: tool, modified: false, offsetFaceNames: [], roundedEdgeNames: [] };
  }

  if (tool.bodies.length !== 1 || tool.bodies[0].kind !== 'solid' || tool.shells.length !== 1 || !tool.shells[0].closed) {
    refuse('GEOMETRY', 'CAPABILITY', 'COMBINE_OFFSET_UNSUPPORTED', 'Combine Cut clearance offset requires a closed single-shell solid tool body.');
  }

  const inputScaleMM = bodyScaleMM(tool);
  const inputTol = linearToleranceMM(inputScaleMM);

  // Classify every face's analytic geometry up front.
  const origGeo = new Map<string, FaceGeometry>();
  const origCone = new Map<string, Omit<ConeEq, 'selected' | 'origApex'>>();
  for (const f of tool.faces) {
    const g = faceGeometry(f, inputScaleMM);
    origGeo.set(f.id, g);
    if (g.kind !== 'plane' && g.kind !== 'cylinder') {
      const cone = readConeGeometry(f, inputScaleMM);
      if (cone) origCone.set(f.id, cone);
    }
  }

  // Resolve target faces on this tool body.
  const selectedIds = new Set<string>();
  if (offsetFaces === 'all') {
    for (const f of tool.faces) selectedIds.add(f.id);
  } else {
    const wanted = new Set(facesToOffset);
    for (const f of tool.faces) {
      const fullName = f.name ?? '';
      const baseName = fullName.split('#')[0];
      if ((fullName && wanted.has(fullName)) || (baseName && wanted.has(baseName))) {
        selectedIds.add(f.id);
      }
    }
    // Expand coaxial cylindrical and conical half-face twins so selecting one patch of a full
    // cylinder or cone cleanly offsets the complete revolved carrier without introducing a seam step.
    for (const f of tool.faces) {
      if (!selectedIds.has(f.id)) continue;
      const g = origGeo.get(f.id);
      if (g?.kind === 'cylinder') {
        for (const other of tool.faces) {
          if (selectedIds.has(other.id)) continue;
          const og = origGeo.get(other.id);
          if (og?.kind === 'cylinder' && sameCylinderSupport(g, og, inputTol)) {
            selectedIds.add(other.id);
          }
        }
        continue;
      }
      const cn = origCone.get(f.id);
      if (cn) {
        for (const other of tool.faces) {
          if (selectedIds.has(other.id)) continue;
          const ocn = origCone.get(other.id);
          if (ocn && sameConeSupport(cn, ocn, inputTol)) {
            selectedIds.add(other.id);
          }
        }
      }
    }
  }

  // Requirement #2: if offsetFaces === 'selected' and no faces on this tool match, cut with unmodified tool.
  if (selectedIds.size === 0) {
    return { brep: tool, modified: false, offsetFaceNames: [], roundedEdgeNames: [] };
  }

  // Validate supported analytic surface kinds and compute shifted analytic equations.
  const updatedPlane = new Map<string, PlaneEq>();
  const updatedCyl = new Map<string, CylEq>();
  const updatedCone = new Map<string, ConeEq>();

  for (const f of tool.faces) {
    const g = origGeo.get(f.id)!;
    const selected = selectedIds.has(f.id);
    if (g.kind === 'plane') {
      const o = selected ? add(g.o, scale(g.n, offset)) : g.o;
      updatedPlane.set(f.id, { o, n: g.n, selected });
    } else if (g.kind === 'cylinder') {
      const nextR = selected ? g.r + g.out * offset : g.r;
      if (!(nextR > Math.max(1e-6, 10 * inputTol))) {
        const dirLabel = offset < 0 ? 'negative' : 'positive';
        refuse(
          'GEOMETRY',
          'GEOMETRY',
          'COMBINE_OFFSET_TOOL_COLLAPSED',
          `${dirLabel} offset (${offset} mm) collapsed cylindrical face ${f.name ?? f.id} (radius ${g.r} mm -> ${nextR} mm)`,
        );
      }
      updatedCyl.set(f.id, { c: g.c, a: g.a, r: nextR, origR: g.r, out: g.out, selected });
    } else if (origCone.has(f.id)) {
      const cn = origCone.get(f.id)!;
      const sinHalf = Math.sin(cn.halfAngle);
      const apexShift = selected ? scale(cn.a, (-cn.out * offset) / sinHalf) : ([0, 0, 0] as Point);
      const nextApex = add(cn.apex, apexShift);
      updatedCone.set(f.id, { ...cn, apex: nextApex, origApex: cn.apex, selected });
    } else if (selected) {
      refuse(
        'GEOMETRY',
        'CAPABILITY',
        'COMBINE_OFFSET_UNSUPPORTED',
        `face ${f.name ?? f.id} has unsupported geometry kind "${g.kind}" for Combine Cut clearance offset`,
      );
    }
  }

  let origVolume = 0;
  try {
    origVolume = brepMassProperties(tool, 1).volume;
  } catch {
    origVolume = 0;
  }

  const loopById = new Map(tool.loops.map(l => [l.id, l]));
  const coedgeById = new Map(tool.coedges.map(c => [c.id, c]));
  const edgeById = new Map(tool.edges.map(e => [e.id, e]));
  const vertexById = new Map(tool.vertices.map(v => [v.id, v]));

  const edgeFaces = new Map<string, BrepFace[]>();
  const vertexFaces = new Map<string, Set<BrepFace>>();
  for (const f of tool.faces) {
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
        }
      }
    }
  }

  const coordScaleMM = Math.max(inputScaleMM, inputScaleMM + Math.abs(offset));
  const tol = linearToleranceMM(coordScaleMM);

  // Solve updated vertex positions.
  const newVertexPoint = new Map<string, Point>();
  const vertexMoved = new Set<string>();
  for (const v of tool.vertices) {
    const incFaces = [...(vertexFaces.get(v.id) ?? [])];
    const anyMoved = incFaces.some(f => selectedIds.has(f.id));
    if (!anyMoved) {
      newVertexPoint.set(v.id, v.point);
      continue;
    }
    vertexMoved.add(v.id);

    const planes: PlaneEq[] = [];
    const cyls: CylEq[] = [];
    const cones: ConeEq[] = [];
    for (const f of incFaces) {
      const g = origGeo.get(f.id)!;
      if (g.kind === 'plane') planes.push(updatedPlane.get(f.id)!);
      else if (g.kind === 'cylinder') cyls.push(updatedCyl.get(f.id)!);
      else if (updatedCone.has(f.id)) cones.push(updatedCone.get(f.id)!);
      else {
        refuse(
          'GEOMETRY',
          'CAPABILITY',
          'COMBINE_OFFSET_UNSUPPORTED',
          `adjacent face ${f.name ?? f.id} (${g.kind}) cannot be re-intersected during Combine Cut offset`,
        );
      }
    }

    const uniqCyls = dedupeCylinders(cyls, tol);
    const uniqCones = dedupeCones(cones, tol);
    if (uniqCyls.length === 0 && uniqCones.length === 0) {
      newVertexPoint.set(v.id, solvePlanarVertex(planes, tol, v.id, v.point));
    } else if (uniqCyls.length === 1 && uniqCones.length === 0) {
      newVertexPoint.set(v.id, solveMixedPlaneCylinderVertex(planes, uniqCyls[0], v.point, tol, coordScaleMM, v.id));
    } else if (uniqCyls.length === 0 && uniqCones.length === 1) {
      newVertexPoint.set(v.id, solveMixedPlaneConeVertex(planes, uniqCones[0], v.point, tol, v.id));
    } else {
      refuse(
        'GEOMETRY',
        'CAPABILITY',
        'COMBINE_OFFSET_UNSUPPORTED',
        `re-intersecting multiple distinct curved surfaces at vertex ${v.id} is not supported`,
      );
    }
  }

  // Update edges and reject collapsed or direction-inverted edges.
  const newEdges: BrepEdge[] = [];
  const newEdgeMap = new Map<string, BrepEdge>();
  const changedEdgeIds = new Set<string>();

  for (const e of tool.edges) {
    const oldP0 = vertexById.get(e.vertices[0])!.point;
    const oldP1 = vertexById.get(e.vertices[1])!.point;
    const p0 = newVertexPoint.get(e.vertices[0]) ?? oldP0;
    const p1 = newVertexPoint.get(e.vertices[1]) ?? oldP1;
    const vChanged = vertexMoved.has(e.vertices[0]) || vertexMoved.has(e.vertices[1]);
    const inc = edgeFaces.get(e.id) ?? [];
    const anyFaceMoved = inc.some(f => selectedIds.has(f.id));

    if (!vChanged && !anyFaceMoved) {
      newEdges.push(e);
      newEdgeMap.set(e.id, e);
      continue;
    }

    changedEdgeIds.add(e.id);
    const straight = e.curve.degree === 1 && e.curve.controlPoints.length === 2;
    if (straight) {
      const oldDir = sub(oldP1, oldP0);
      const newDir = sub(p1, p0);
      const newLength = len(newDir);
      if (!(newLength > Math.max(1e-6, 10 * tol, e.tolerance))) {
        refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `edge ${e.name ?? e.id} collapsed to zero length after offset`);
      }
      if (len(oldDir) > 1e-12 && dot(newDir, oldDir) <= 0) {
        refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `edge ${e.name ?? e.id} inverted direction after offset`);
      }
      const updated: BrepEdge = { ...e, curve: lineCurve(e.curve.id, p0, p1) };
      newEdges.push(updated);
      newEdgeMap.set(e.id, updated);
      continue;
    }

    const planeFace = inc.find(f => origGeo.get(f.id)?.kind === 'plane');
    const cylFace = inc.find(f => origGeo.get(f.id)?.kind === 'cylinder');
    const coneFace = inc.find(f => updatedCone.has(f.id));
    if (planeFace && cylFace && inc.length === 2) {
      const pe = updatedPlane.get(planeFace.id)!;
      const cy = updatedCyl.get(cylFace.id)!;
      const projCurve = projectCurveAlongCylinderToPlane(e.curve, cy, pe);
      const [t0, t1] = curveDomain(projCurve);
      const epTol = Math.max(1e-5, 1e3 * tol);
      if (len(sub(evaluateCurve(projCurve, t0), p0)) > epTol || len(sub(evaluateCurve(projCurve, t1), p1)) > epTol) {
        refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `curved edge ${e.name ?? e.id} detached from endpoints after offset`);
      }
      const updated: BrepEdge = { ...e, curve: projCurve };
      newEdges.push(updated);
      newEdgeMap.set(e.id, updated);
      continue;
    }

    if (planeFace && coneFace && inc.length === 2) {
      const pe = updatedPlane.get(planeFace.id)!;
      const cn = updatedCone.get(coneFace.id)!;
      const projCurve = projectCurveAlongConeToPlane(e.curve, cn, pe, tol);
      const [t0, t1] = curveDomain(projCurve);
      const epTol = Math.max(1e-5, 1e3 * tol);
      if (len(sub(evaluateCurve(projCurve, t0), p0)) > epTol || len(sub(evaluateCurve(projCurve, t1), p1)) > epTol) {
        refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `curved edge ${e.name ?? e.id} detached from cone endpoints after offset`);
      }
      const updated: BrepEdge = { ...e, curve: projCurve };
      newEdges.push(updated);
      newEdgeMap.set(e.id, updated);
      continue;
    }

    refuse('GEOMETRY', 'CAPABILITY', 'COMBINE_OFFSET_UNSUPPORTED', `curved edge ${e.name ?? e.id} cannot be re-intersected for Combine Cut offset`);
  }

  const newVertices = tool.vertices.map(v => ({
    ...v,
    point: newVertexPoint.get(v.id) ?? v.point,
  }));

  // Update face surfaces, analytic descriptors, and coedge pcurves.
  const newFaces: BrepFace[] = [];
  const faceNewSurface = new Map<string, Surface>();
  const facesWithRebuiltSurface = new Set<string>();
  const facesWithModifiedCurved = new Set<string>();

  for (const f of tool.faces) {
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

    const g = origGeo.get(f.id)!;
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
      const xHint = f.analytic?.kind === 'plane' ? f.analytic.xAxis : undefined;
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
      if (!Number.isFinite(zMin) || !(zMax - zMin > Math.max(1e-6, 10 * tol))) {
        refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `cylindrical face ${f.name ?? f.id} collapsed axially after offset`);
      }
      const surface = extendCylinderSurface(rawSurf, cy, zMin, zMax);
      newFaces.push({ ...f, surface, analytic: analyticCylinder(cy.c, cy.a, cy.r, cy.out) });
      facesWithModifiedCurved.add(f.id);
      continue;
    }

    if (updatedCone.has(f.id)) {
      const cn = updatedCone.get(f.id)!;
      const rawSurf = f.surface as Surface;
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
      if (!Number.isFinite(zMin) || !(zMin > 1e-6) || !(zMax - zMin > Math.max(1e-6, 10 * tol))) {
        refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', `conical face ${f.name ?? f.id} collapsed past its apex after offset`);
      }
      const surface = extendConeSurface(rawSurf, cn, zMin, zMax);
      const zRef = 0.5 * (zMin + zMax);
      const refOrigin = add(cn.apex, scale(cn.a, zRef));
      newFaces.push({ ...f, surface, analytic: analyticCone(refOrigin, cn.a, cn.slope * zRef, cn.halfAngle, cn.out) });
      facesWithModifiedCurved.add(f.id);
      continue;
    }

    newFaces.push(f);
  }

  const newCoedges: BrepCoedge[] = tool.coedges.map(co => {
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
    if (facesWithModifiedCurved.has(faceId)) {
      return co.pcurve ? { ...co, pcurve: null } : co;
    }
    return co;
  });

  const rebuiltRaw: Brep = {
    ...tool,
    faces: newFaces,
    coedges: newCoedges,
    edges: newEdges,
    vertices: newVertices,
  };
  let resultBrep = rebuiltRaw.edges.some(e => !e.name) ? assignBrepEdgeNames(rebuiltRaw) : rebuiltRaw;

  const check = checkBrep(resultBrep, { strict: true });
  if (!check.valid) {
    refuse(
      'GEOMETRY',
      'GEOMETRY',
      'COMBINE_OFFSET_TOOL_COLLAPSED',
      `offset tool body failed strict B-Rep validation: ${check.issues[0] ?? 'unknown issue'}`,
    );
  }

  let newVolume = 0;
  try {
    newVolume = brepMassProperties(resultBrep, 1).volume;
  } catch {
    newVolume = 0;
  }
  if (!(newVolume > 1e-12)) {
    refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', 'offset tool body collapsed to zero or negative volume');
  }
  if (origVolume > 1e-12) {
    const volTol = Math.max(1e-9, origVolume * 1e-9);
    if (offset < 0 && !(newVolume < origVolume - volTol)) {
      refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', 'negative offset did not shrink tool body cleanly (possible inversion)');
    }
    if (offset > 0 && !(newVolume > origVolume + volTol)) {
      refuse('GEOMETRY', 'GEOMETRY', 'COMBINE_OFFSET_TOOL_COLLAPSED', 'positive offset did not expand tool body cleanly');
    }
  }

  const offsetFaceNames = resultBrep.faces
    .filter(f => selectedIds.has(f.id))
    .map(f => f.name ?? f.id);

  let roundedEdgeNames: string[] = [];
  if (offsetEdges === 'round') {
    const radius = validated.roundRadius ?? Math.abs(offset);
    const postScale = bodyScaleMM(resultBrep);
    const postGeo = new Map<string, FaceGeometry>(resultBrep.faces.map(f => [f.id, faceGeometry(f, postScale)]));
    const postLoopById = new Map(resultBrep.loops.map(l => [l.id, l]));
    const postCoedgeById = new Map(resultBrep.coedges.map(c => [c.id, c]));
    const postEdgeFaces = new Map<string, BrepFace[]>();
    for (const f of resultBrep.faces) {
      for (const lid of f.loops) {
        for (const cid of postLoopById.get(lid)!.coedges) {
          const eid = postCoedgeById.get(cid)!.edge;
          let arr = postEdgeFaces.get(eid);
          if (!arr) { arr = []; postEdgeFaces.set(eid, arr); }
          if (!arr.includes(f)) arr.push(f);
        }
      }
    }

    const candidates: string[] = [];
    for (const e of resultBrep.edges) {
      const inc = postEdgeFaces.get(e.id) ?? [];
      if (inc.length !== 2) continue;
      if (!selectedIds.has(inc[0].id) || !selectedIds.has(inc[1].id)) continue;
      const [t0, t1] = curveDomain(e.curve);
      const mid = evaluateCurve(e.curve, 0.5 * (t0 + t1));
      const nA = faceOutwardNormalAt(inc[0], postGeo.get(inc[0].id)!, updatedCone.get(inc[0].id), mid);
      const nB = faceOutwardNormalAt(inc[1], postGeo.get(inc[1].id)!, updatedCone.get(inc[1].id), mid);
      if (nA && nB && dot(nA, nB) > SMOOTH_NORMAL_DOT) continue; // skip tangent/seam edges
      if (e.name) candidates.push(e.name);
    }

    if (candidates.length > 0) {
      try {
        resultBrep = finishBrepEdges(resultBrep, candidates, radius, 'fillet', `${id}_round`);
      } catch (cause) {
        const innerDiag = kernelDiagnosticOf(cause);
        const detail = cause instanceof Error ? cause.message.replace(/^B-rep:\s*/, '') : String(cause);
        refuse(
          'GEOMETRY',
          'GEOMETRY',
          'COMBINE_OFFSET_ROUND_FAILED',
          `failed to round offset edges (radius ${radius} mm): ${detail}`,
          innerDiag ? { recoveryHint: innerDiag.recoveryHint } : undefined,
        );
      }
      const roundCheck = checkBrep(resultBrep, { strict: true });
      if (!roundCheck.valid) {
        refuse(
          'GEOMETRY',
          'GEOMETRY',
          'COMBINE_OFFSET_ROUND_FAILED',
          `rounded offset tool failed strict B-Rep validation: ${roundCheck.issues[0] ?? 'unknown issue'}`,
        );
      }
      roundedEdgeNames = candidates;
    }
  }

  return {
    brep: attachOperationLineage(resultBrep, [tool], id, 'combine-cut-offset'),
    modified: true,
    offsetFaceNames,
    roundedEdgeNames,
  };
}

/**
 * Direct B-Rep Combine Cut with optional signed clearance offset (`offset > 0` for clearance,
 * `offset < 0` for press-fit), per-face selection (`offsetFaces: 'selected'`), and automatic
 * rounding of edges shared between offset faces (`offsetEdges: 'round'`).
 * Never mutates `target` or any tool body in `tools`.
 */
export function booleanCutWithClearance(
  target: Brep,
  tools: Brep | readonly Brep[],
  options: CombineCutClearanceOptions & {
    readonly id?: string;
    readonly nonManifold?: NonManifoldMode;
  } = {},
): Brep {
  validateCombineCutClearanceOptions(options);
  const toolList = Array.isArray(tools) ? tools : [tools];
  const baseId = options.id ?? 'combine-cut';
  let current = target;
  for (let i = 0; i < toolList.length; i++) {
    const tool = toolList[i];
    const stepId = toolList.length === 1 ? baseId : `${baseId}_${i}`;
    const prepared = offsetToolBodyForCut(tool, options, `${stepId}_offset`);
    current = booleanAnalytic(current, prepared.brep, 'difference', {
      id: stepId,
      ...(options.nonManifold !== undefined ? { nonManifold: options.nonManifold } : {}),
    });
  }
  return current;
}
