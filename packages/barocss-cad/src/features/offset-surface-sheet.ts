// Offset Surface (layer 3 feature):
// Extracts and offsets one or more picked faces from a solid or sheet B-rep along their outward
// normals into a strict open sheet B-rep. Distance 0 performs an exact zero-distance face copy
// (preserving shared twin coedges across adjacent picked faces); non-zero distance delegates
// surface offsetting to `offsetSurface()` (exact analytic plane/cylinder/sphere/torus and certified
// NURBS with strict `OFFSET_FOLDS` refusal) while preserving outer and inner hole trim loops.
import { KernelError, isFrom } from '../core/barocss-error.js';
import {
  basis, curveDomain, evaluateCurve, evaluateSurface, surfaceDomain, validateCurve, validateSurface,
} from '../core/math.js';
import { add, dot, len, scale, sub } from '../core/vec3.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import { curvePiece, curveReversed } from '../nurbs/curves/curve-segment.js';
import {
  buildBrep, checkBrep, nurbsOf as surfaceOfFace,
  type AnalyticSurfaceDescriptor, type Brep, type BrepFace, type BrepFaceInput,
} from '../brep/brep-core.js';
import {
  closestSurfacePointUV, fitClampedCurve, fitCompanionCurveInRationalBasis,
  normalizeBrepEdgeNames, partitionSheetShells,
  type BrepBodyInput, type BrepEdgeInput, type BrepVertexInput,
} from '../brep/freeform-surface-utils.js';
import { isOffsetSurfaceError, offsetSurface, type OffsetSurfaceKind } from '../blend/offset-surface.js';
import type { Curve, Point, Surface } from '../types.js';

export interface OffsetSurfaceSheetOptions {
  readonly id?: string;
  readonly brep: Brep;
  /** Face names (or ids) on `brep` to copy/offset into an open sheet body. */
  readonly faces: readonly string[];
  /** Signed offset distance in mm along each face's outward normal (0 = exact face copy). */
  readonly distance: number;
  /** Flip offset direction (negates `distance`). */
  readonly flip?: boolean;
  readonly tolerance?: number;
}

export interface OffsetSurfaceSheetReport {
  readonly faceCount: number;
  readonly edgeCount: number;
  readonly distance: number;
  readonly exact: boolean;
  readonly maxDeviationMM: number;
  readonly surfaceKinds: readonly OffsetSurfaceKind[];
}

export interface OffsetSurfaceSheetResult {
  readonly brep: Brep;
  readonly report: OffsetSurfaceSheetReport;
}

export class OffsetSurfaceSheetError extends KernelError {
  constructor(readonly refusal: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'GEOMETRY', detail: string) {
    super(`offset surface: ${detail}`, { code: refusal });
    this.name = 'OffsetSurfaceSheetError';
  }
}

function mapPointOnAnalytic(
  analytic: AnalyticSurfaceDescriptor | undefined,
  effDist: number,
  point: Point,
): Point | null {
  if (!analytic) return null;
  if (analytic.kind === 'plane') {
    return add(point, scale(analytic.normal, effDist));
  }
  if (analytic.kind === 'cylinder') {
    const newRadius = analytic.radius + analytic.outward * effDist;
    if (!(newRadius > 1e-9)) return null;
    const ratio = newRadius / analytic.radius;
    const axial = scale(analytic.axis, dot(sub(point, analytic.origin), analytic.axis));
    const spine = add(analytic.origin, axial);
    return add(spine, scale(sub(point, spine), ratio));
  }
  if (analytic.kind === 'sphere') {
    const newRadius = analytic.radius + analytic.outward * effDist;
    if (!(newRadius > 1e-9)) return null;
    const ratio = newRadius / analytic.radius;
    return add(analytic.center, scale(sub(point, analytic.center), ratio));
  }
  if (analytic.kind === 'torus') {
    const newMinor = analytic.minorRadius + analytic.outward * effDist;
    if (!(newMinor > 1e-9)) return null;
    const v = sub(point, analytic.center);
    const vPlane = sub(v, scale(analytic.axis, dot(v, analytic.axis)));
    const rPlane = len(vPlane);
    if (!(rPlane > 1e-12)) return null;
    const spine = add(analytic.center, scale(vPlane, analytic.majorRadius / rPlane));
    const tubeVec = sub(point, spine);
    const tubeLen = len(tubeVec);
    if (!(tubeLen > 1e-12)) return null;
    return add(spine, scale(tubeVec, newMinor / tubeLen));
  }
  if (analytic.kind === 'cone') {
    const v = sub(point, analytic.origin);
    const axial = dot(v, analytic.axis);
    const radial = sub(v, scale(analytic.axis, axial));
    const rLen = len(radial);
    if (!(rLen > 1e-12)) return null;
    const rHat = scale(radial, 1 / rLen);
    const nOut = add(
      scale(rHat, Math.cos(analytic.halfAngle)),
      scale(analytic.axis, -Math.sin(analytic.halfAngle)),
    );
    return add(point, scale(nOut, analytic.outward * effDist));
  }
  return null;
}

function offsetAnalyticDescriptor(
  analytic: AnalyticSurfaceDescriptor | undefined,
  effDist: number,
): AnalyticSurfaceDescriptor | undefined {
  if (!analytic) return undefined;
  if (Math.abs(effDist) === 0) return analytic;
  if (analytic.kind === 'plane') {
    return {
      ...analytic,
      origin: add(analytic.origin, scale(analytic.normal, effDist)),
    };
  }
  if (analytic.kind === 'cylinder') {
    const radius = analytic.radius + analytic.outward * effDist;
    return radius > 1e-9 ? { ...analytic, radius } : undefined;
  }
  if (analytic.kind === 'cone') {
    const cosA = Math.cos(analytic.halfAngle);
    const sinA = Math.sin(analytic.halfAngle);
    if (!(cosA > 1e-9) || !(sinA > 1e-9)) return undefined;
    const newRadius = analytic.radius + (analytic.outward * effDist) / cosA;
    if (newRadius >= 0) return { ...analytic, radius: newRadius };
    // Shift origin along increasing-radius axis to where the offset cone radius reaches 0
    const shift = -newRadius * (cosA / sinA);
    return { ...analytic, origin: add(analytic.origin, scale(analytic.axis, shift)), radius: 0 };
  }
  if (analytic.kind === 'sphere') {
    const radius = analytic.radius + analytic.outward * effDist;
    return radius > 1e-9 ? { ...analytic, radius } : undefined;
  }
  if (analytic.kind === 'torus') {
    const minorRadius = analytic.minorRadius + analytic.outward * effDist;
    return minorRadius > 1e-9 ? { ...analytic, minorRadius } : undefined;
  }
  return undefined;
}

function cloneCurve(curve: Curve, id: string, controlPoints?: readonly Point[]): Curve {
  const out: Curve = {
    kind: 'curve',
    id,
    degree: curve.degree,
    knots: [...curve.knots],
    controlPoints: (controlPoints ?? curve.controlPoints).map(p => [p[0], p[1], p[2]] as Point),
    weights: [...curve.weights],
  };
  validateCurve(out);
  return out;
}

function surfaceIsoCurve(surface: Surface, axis: 'u' | 'v', param: number, id: string): Curve {
  const nu = surface.controlPoints.length, nv = surface.controlPoints[0].length;
  const fixedU = axis === 'u';
  const { start, values } = basis(fixedU ? surface.knotsU : surface.knotsV, fixedU ? surface.degreeU : surface.degreeV, fixedU ? nu : nv, param);
  const nVar = fixedU ? nv : nu;
  const cps: Point[] = new Array(nVar);
  const ws: number[] = new Array(nVar);
  for (let j = 0; j < nVar; j++) {
    let hx = 0, hy = 0, hz = 0, hw = 0;
    for (let k = 0; k < values.length; k++) {
      const b = values[k];
      if (b === 0) continue;
      const iu = fixedU ? start + k : j, iv = fixedU ? j : start + k;
      const w = surface.weights[iu][iv], p = surface.controlPoints[iu][iv], f = b * w;
      hx += f * p[0]; hy += f * p[1]; hz += f * p[2]; hw += f;
    }
    cps[j] = [hx / hw, hy / hw, hz / hw];
    ws[j] = hw;
  }
  const out: Curve = { kind: 'curve', id, degree: fixedU ? surface.degreeV : surface.degreeU, knots: [...(fixedU ? surface.knotsV : surface.knotsU)], controlPoints: cps, weights: ws };
  validateCurve(out);
  return out;
}

function maxCurveSurfaceGap(curve: Curve, surf: Surface, samples = 17): number {
  const [t0, t1] = curveDomain(curve);
  let maxD = 0;
  for (let i = 1; i < samples; i++) {
    const d = closestSurfacePointUV(surf, evaluateCurve(curve, t0 + ((t1 - t0) * i) / samples)).dist;
    if (d > maxD) maxD = d;
  }
  return maxD;
}

function mapCurveToOffsetSurface(
  srcCurve: Curve,
  newCurveId: string,
  srcSurf: Surface,
  offSurf: Surface,
  offKind: OffsetSurfaceKind,
  analytic: AnalyticSurfaceDescriptor | undefined,
  effDist: number,
  pinnedStart: Point,
  pinnedEnd: Point,
  tol: number,
): Curve {
  if (Math.abs(effDist) === 0) {
    return cloneCurve(srcCurve, newCurveId);
  }
  // Exact affine/radial mapping for plane, cylinder, and sphere preserves rational circles/arcs identically.
  if (offKind === 'plane') {
    const shift = sub(offSurf.controlPoints[0][0], srcSurf.controlPoints[0][0]);
    const cps = srcCurve.controlPoints.map(p => add(p, shift));
    return cloneCurve(srcCurve, newCurveId, cps);
  }
  if (analytic && (analytic.kind === 'cylinder' || analytic.kind === 'sphere')) {
    const mapped = srcCurve.controlPoints.map(p => mapPointOnAnalytic(analytic, effDist, p));
    if (mapped.every((p): p is Point => p !== null)) {
      return cloneCurve(srcCurve, newCurveId, mapped);
    }
  }
  // General curved surface (torus, cone, freeform NURBS): project source curve to (u, v) on srcSurf
  // and lift onto offSurf(u, v), which preserves the identical knot/parameter domain.
  const [t0, t1] = curveDomain(srcCurve);
  const dom = surfaceDomain(srcSurf);
  const uSpan = Math.max(1e-9, dom.u[1] - dom.u[0]), vSpan = Math.max(1e-9, dom.v[1] - dom.v[0]);
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (let i = 0; i <= 8; i++) {
    const { u, v } = closestSurfacePointUV(srcSurf, evaluateCurve(srcCurve, t0 + ((t1 - t0) * i) / 8));
    if (u < minU) minU = u; if (u > maxU) maxU = u;
    if (v < minV) minV = v; if (v > maxV) maxV = v;
  }
  const tryIso = (axis: 'u' | 'v', fLo: number, fHi: number, vLo: number, vHi: number): Curve | null => {
    const [fMin, fMax] = axis === 'u' ? dom.u : dom.v;
    const [vMin, vMax] = axis === 'u' ? dom.v : dom.u;
    const fSpan = axis === 'u' ? uSpan : vSpan, varSpan = axis === 'u' ? vSpan : uSpan;
    if (fHi - fLo > 1e-4 * fSpan) return null;
    const avg = 0.5 * (fLo + fHi);
    const param = Math.abs(avg - fMin) <= 1e-4 * fSpan ? fMin : Math.abs(avg - fMax) <= 1e-4 * fSpan ? fMax : avg;
    let iso = surfaceIsoCurve(offSurf, axis, param, newCurveId);
    if (vLo > vMin + 1e-5 * varSpan || vHi < vMax - 1e-5 * varSpan) {
      if (vHi - vLo <= 1e-6 * varSpan) return null;
      iso = curvePiece(iso, Math.max(vMin, vLo), Math.min(vMax, vHi), newCurveId);
    }
    const [d0, d1] = curveDomain(iso);
    const pS = evaluateCurve(iso, d0), pE = evaluateCurve(iso, d1);
    if (len(sub(pE, pinnedStart)) + len(sub(pS, pinnedEnd)) < len(sub(pS, pinnedStart)) + len(sub(pE, pinnedEnd))) {
      iso = { ...curveReversed(iso), id: newCurveId };
    }
    const [e0, e1] = curveDomain(iso);
    if (Math.max(len(sub(evaluateCurve(iso, e0), pinnedStart)), len(sub(evaluateCurve(iso, e1), pinnedEnd))) > Math.max(tol * 20, 1e-3)) return null;
    const cps = iso.controlPoints.map(p => [p[0], p[1], p[2]] as Point);
    cps[0] = pinnedStart; cps[cps.length - 1] = pinnedEnd;
    const out = { ...iso, id: newCurveId, controlPoints: cps };
    validateCurve(out);
    return out;
  };
  const exactIso = tryIso('u', minU, maxU, minV, maxV) ?? tryIso('v', minV, maxV, minU, maxU);
  if (exactIso) return exactIso;

  const liftAt = (uNorm: number): Point => {
    const { u, v } = closestSurfacePointUV(srcSurf, evaluateCurve(srcCurve, t0 + (t1 - t0) * uNorm));
    return evaluateSurface(offSurf, u, v);
  };
  const comp = cloneCurve(srcCurve, newCurveId, fitCompanionCurveInRationalBasis(srcCurve, liftAt, pinnedStart, pinnedEnd));
  if (maxCurveSurfaceGap(comp, offSurf) <= Math.max(tol * 0.5, 1e-5)) return comp;

  // Higher-DOF clamped B-spline refit directly on offSurf(u, v) when srcCurve's basis lacks sufficient DOF.
  let best = comp;
  let bestGap = maxCurveSurfaceGap(comp, offSurf);
  for (const nPts of [25, 49]) {
    const pts: Point[] = [];
    for (let i = 0; i < nPts; i++) {
      pts.push(i === 0 ? pinnedStart : i === nPts - 1 ? pinnedEnd : liftAt(i / (nPts - 1)));
    }
    const cand = fitClampedCurve(pts, newCurveId, nPts);
    const gap = maxCurveSurfaceGap(cand, offSurf);
    if (gap < bestGap) { best = cand; bestGap = gap; }
    if (bestGap <= Math.max(tol * 0.5, 1e-5)) break;
  }
  return best;
}

export function offsetSurfaceSheet(opts: OffsetSurfaceSheetOptions): OffsetSurfaceSheetResult {
  const id = opts.id ?? 'offset_surface';
  if (!Number.isFinite(opts.distance)) {
    throw new OffsetSurfaceSheetError('PARAMETER', `distance must be a finite number (got ${opts.distance})`);
  }
  if (!opts.faces.length) {
    throw new OffsetSurfaceSheetError('INPUT', 'select at least one face to offset');
  }

  const effDist = (opts.flip ? -1 : 1) * opts.distance;
  const zeroOffset = Math.abs(effDist) === 0;
  const tol = opts.tolerance ?? linearToleranceMM(geometryScaleMM(opts.brep.vertices.map(v => v.point)));

  // Resolve requested face names/ids in selection order, deduplicated by face id.
  const pickedFaces: BrepFace[] = [];
  const seenFaceIds = new Set<string>();
  for (const req of opts.faces) {
    let matches = opts.brep.faces.filter(f => f.name === req || f.id === req);
    if (!matches.length) {
      matches = opts.brep.faces.filter(
        f => typeof f.name === 'string' && f.name.startsWith(req + '#') && /^#\d+$/.test(f.name.slice(req.length)),
      );
    }
    if (!matches.length) {
      throw new OffsetSurfaceSheetError('REFERENCE', `face "${req}" does not exist on source body`);
    }
    for (const face of matches) {
      if (seenFaceIds.has(face.id)) continue;
      seenFaceIds.add(face.id);
      pickedFaces.push(face);
    }
  }

  const vertexById = new Map(opts.brep.vertices.map(v => [v.id, v]));
  const edgeById = new Map(opts.brep.edges.map(e => [e.id, e]));
  const loopById = new Map(opts.brep.loops.map(l => [l.id, l]));
  const coedgeById = new Map(opts.brep.coedges.map(c => [c.id, c]));

  const vertices: BrepVertexInput[] = [];
  const edges: BrepEdgeInput[] = [];
  const faces: BrepFaceInput[] = [];
  const surfaceKinds: OffsetSurfaceKind[] = [];
  let allExact = true;
  let maxDeviationMM = 0;

  // Share vertices and edges across adjacent picked faces whenever their offset geometry coincides
  // within tolerance (always true for zero-distance copies AND across G1 tangent seams like the two
  // half-cylinders of a cylinder, while keeping sharp diverging corners cleanly separated).
  const mergeTol = Math.max(1e-4, tol * 10);
  const sharedVerticesBySrc = new Map<string, { id: string; point: Point }[]>();
  const sharedEdgesBySrc = new Map<string, { id: string; v0: string; v1: string; curve: Curve; edgeIdx: number }[]>();
  let vSeq = 0;
  let eSeq = 0;

  const curvesCoincideSameDir = (a: Curve, b: Curve): boolean => {
    const [a0, a1] = curveDomain(a);
    const [b0, b1] = curveDomain(b);
    for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
      const pa = evaluateCurve(a, a0 + (a1 - a0) * frac);
      const pb = evaluateCurve(b, b0 + (b1 - b0) * frac);
      if (len(sub(pa, pb)) > mergeTol) return false;
    }
    return true;
  };

  for (let fi = 0; fi < pickedFaces.length; fi++) {
    const srcFace = pickedFaces[fi];
    const srcSurf = surfaceOfFace(srcFace, 'offset surface');
    const surfSignedD = srcFace.sense === 'reversed' ? -effDist : effDist;

    let off;
    try {
      off = offsetSurface(srcSurf, surfSignedD, { id: `${id}_s${fi}` });
    } catch (cause) {
      if (isOffsetSurfaceError(cause) || isFrom(cause, 'offset-surface')) {
        throw new OffsetSurfaceSheetError('GEOMETRY', cause.message);
      }
      throw cause;
    }
    validateSurface(off.surface);
    surfaceKinds.push(off.surfaceKind);
    if (!off.exact) allExact = false;
    if (off.deviationMM > maxDeviationMM) maxDeviationMM = off.deviationMM;

    const localVertexMap = new Map<string, { id: string; point: Point }>();
    const localEdgeMap = new Map<string, string>();

    const mapPoint = (pt: Point): Point => {
      if (zeroOffset) return [pt[0], pt[1], pt[2]];
      if (off.surfaceKind === 'plane') {
        const shift = sub(off.surface.controlPoints[0][0], srcSurf.controlPoints[0][0]);
        return add(pt, shift);
      }
      const analyticPt = mapPointOnAnalytic(srcFace.analytic, effDist, pt);
      if (analyticPt) return analyticPt;
      const { u, v } = closestSurfacePointUV(srcSurf, pt);
      return evaluateSurface(off.surface, u, v);
    };

    const getOrCreateVertex = (srcVid: string): { id: string; point: Point } => {
      const existingLocal = localVertexMap.get(srcVid);
      if (existingLocal) return existingLocal;
      const srcV = vertexById.get(srcVid);
      if (!srcV) {
        throw new OffsetSurfaceSheetError('GEOMETRY', `source vertex ${srcVid} is missing`);
      }
      const pt = mapPoint(srcV.point);
      const bucket = sharedVerticesBySrc.get(srcVid);
      if (bucket) {
        for (const prev of bucket) {
          if (zeroOffset || len(sub(prev.point, pt)) <= mergeTol) {
            localVertexMap.set(srcVid, prev);
            return prev;
          }
        }
      }
      const newId = `${id}_v${vSeq++}`;
      vertices.push({ id: newId, point: pt, tolerance: tol });
      const entry = { id: newId, point: pt };
      localVertexMap.set(srcVid, entry);
      if (bucket) bucket.push(entry);
      else sharedVerticesBySrc.set(srcVid, [entry]);
      return entry;
    };

    const getOrCreateEdge = (srcEid: string): string => {
      const existingLocal = localEdgeMap.get(srcEid);
      if (existingLocal) return existingLocal;
      const srcE = edgeById.get(srcEid);
      if (!srcE) {
        throw new OffsetSurfaceSheetError('GEOMETRY', `source edge ${srcEid} is missing`);
      }
      const v0 = getOrCreateVertex(srcE.vertices[0]);
      const v1 = getOrCreateVertex(srcE.vertices[1]);
      const newId = `${id}_e${eSeq}`;
      const newCurve = mapCurveToOffsetSurface(
        srcE.curve,
        newId,
        srcSurf,
        off.surface,
        off.surfaceKind,
        srcFace.analytic,
        effDist,
        v0.point,
        v1.point,
        tol,
      );
      // Verify endpoint and interior surface alignment tolerance so checkBrep({ strict: true }) never sees silent drift.
      const [t0, t1] = curveDomain(newCurve);
      const g0 = len(sub(evaluateCurve(newCurve, t0), v0.point));
      const g1 = len(sub(evaluateCurve(newCurve, t1), v1.point));
      const surfGap = zeroOffset || off.surfaceKind === 'plane' ? 0 : maxCurveSurfaceGap(newCurve, off.surface, 9);
      const edgeTol = Math.max(tol, g0 * 2, g1 * 2, surfGap * 2);

      const eBucket = sharedEdgesBySrc.get(srcEid);
      if (eBucket) {
        for (const prev of eBucket) {
          if (
            prev.v0 === v0.id
            && prev.v1 === v1.id
            && (zeroOffset || curvesCoincideSameDir(prev.curve, newCurve))
          ) {
            const existingEdge = edges[prev.edgeIdx];
            if (edgeTol > (existingEdge.tolerance ?? 0)) {
              edges[prev.edgeIdx] = { ...existingEdge, tolerance: edgeTol };
            }
            localEdgeMap.set(srcEid, prev.id);
            return prev.id;
          }
        }
      }

      eSeq++;
      const edgeIdx = edges.length;
      edges.push({ id: newId, curve: newCurve, vertices: [v0.id, v1.id], tolerance: edgeTol });
      localEdgeMap.set(srcEid, newId);
      const entry = { id: newId, v0: v0.id, v1: v1.id, curve: newCurve, edgeIdx };
      if (eBucket) eBucket.push(entry);
      else sharedEdgesBySrc.set(srcEid, [entry]);
      return newId;
    };

    const loops: { kind: 'outer' | 'inner'; uses: { edge: string; sense: 'forward' | 'reversed' }[] }[] = [];
    for (const lid of srcFace.loops) {
      const srcLoop = loopById.get(lid);
      if (!srcLoop) continue;
      const uses: { edge: string; sense: 'forward' | 'reversed' }[] = [];
      for (const cid of srcLoop.coedges) {
        const ce = coedgeById.get(cid);
        if (!ce) continue;
        const newEid = getOrCreateEdge(ce.edge);
        uses.push({ edge: newEid, sense: ce.sense });
      }
      if (uses.length) {
        loops.push({ kind: srcLoop.kind, uses });
      }
    }

    const analytic = offsetAnalyticDescriptor(srcFace.analytic, effDist);
    faces.push({
      id: `${id}_f${fi}`,
      name: pickedFaces.length === 1 ? `${id}.face0` : `${id}.face${fi}`,
      surface: off.surface,
      sense: srcFace.sense,
      ...(analytic ? { analytic } : {}),
      loops,
    });
  }

  const rawShells = partitionSheetShells(faces, id);
  const shells = rawShells.map(sh => {
    const useCounts = new Map<string, number>();
    for (const f of sh.faces) {
      for (const lp of f.loops) {
        for (const u of lp.uses) {
          useCounts.set(u.edge, (useCounts.get(u.edge) ?? 0) + 1);
        }
      }
    }
    const isClosed = sh.faces.length >= 2 && useCounts.size > 0 && [...useCounts.values()].every(c => c === 2);
    return { ...sh, closed: isClosed };
  });
  const allClosed = shells.length > 0 && shells.every(s => s.closed);
  const body: BrepBodyInput = {
    id: `${id}_sheet`,
    kind: allClosed ? 'solid' : 'sheet',
    shells: allClosed ? shells : shells.map(s => ({ ...s, closed: false })),
  };
  const brep = buildBrep({
    source: { family: 'offset-surface', id },
    vertices,
    edges,
    bodies: [body],
    tolerance: tol,
  });
  normalizeBrepEdgeNames(brep);

  const strict = checkBrep(brep, { strict: true });
  if (!strict.valid) {
    throw new OffsetSurfaceSheetError('GEOMETRY', `offset surface failed strict B-rep validation: ${strict.issues[0]}`);
  }

  return {
    brep,
    report: {
      faceCount: faces.length,
      edgeCount: brep.edges.length,
      distance: effDist,
      exact: allExact,
      maxDeviationMM,
      surfaceKinds,
    },
  };
}
