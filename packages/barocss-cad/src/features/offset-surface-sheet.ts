// Offset Surface (layer 3 feature):
// Extracts and offsets one or more picked faces from a solid or sheet B-rep along their outward
// normals into a strict open sheet B-rep. Distance 0 performs an exact zero-distance face copy
// (preserving shared twin coedges across adjacent picked faces); non-zero distance delegates
// surface offsetting to `offsetSurface()` (exact analytic plane/cylinder/sphere/torus and certified
// NURBS with strict `OFFSET_FOLDS` refusal) while preserving outer and inner hole trim loops.
import { KernelError, isFrom } from '../core/barocss-error.js';
import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain, validateCurve, validateSurface, makeCurve, makeSurface } from '../core/math.js';
import { extractSurfaceIsoCurve } from '../nurbs/surfaces/surface-isocurve.js';
import { add, cross, dot, len, scale, sub, dist, addScaled, subScaled, dotSub, div3, clone3, unit } from '../core/vec3.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import { curvePiece, curveReversed } from '../nurbs/curves/curve-segment.js';
import { buildBrep, flipSense, isFacetFace, lineCurve, nurbsOf as surfaceOfFace, type AnalyticSurfaceDescriptor, type Brep, type BrepFace, type BrepFaceInput, brepGeometry, brepInput, brepMaps, checkBrepStrict } from '../brep/brep-core.js';
import { analyticPlane, flipAnalyticDescriptor } from '../brep/analytic-descriptor.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import {
  closestSurfacePointUV, fitClampedCurve, fitCompanionCurveInRationalBasis,
  normalizeBrepEdgeNames, partitionSheetShells,
  type BrepBodyInput, type BrepEdgeInput, type BrepVertexInput,
} from '../brep/freeform-surface-utils.js';
import { isOffsetSurfaceError, offsetSurface, type OffsetSurfaceKind } from '../blend/offset-surface.js';
import type { Curve, Point, Surface } from '../types.js';
import { incMapCount } from '../core/kernel-ssot-utils.js';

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
    return addScaled(point, analytic.normal, effDist);
  }
  if (analytic.kind === 'cylinder') {
    const newRadius = analytic.radius + analytic.outward * effDist;
    if (!(newRadius > 1e-9)) return null;
    const ratio = newRadius / analytic.radius;
    const axial = scale(analytic.axis, dotSub(point, analytic.origin, analytic.axis));
    const spine = add(analytic.origin, axial);
    return addScaled(spine, sub(point, spine), ratio);
  }
  if (analytic.kind === 'sphere') {
    const newRadius = analytic.radius + analytic.outward * effDist;
    if (!(newRadius > 1e-9)) return null;
    const ratio = newRadius / analytic.radius;
    return addScaled(analytic.center, sub(point, analytic.center), ratio);
  }
  if (analytic.kind === 'torus') {
    const newMinor = analytic.minorRadius + analytic.outward * effDist;
    if (!(newMinor > 1e-9)) return null;
    const v = sub(point, analytic.center);
    const vPlane = subScaled(v, analytic.axis, dot(v, analytic.axis));
    const rPlane = len(vPlane);
    if (!(rPlane > 1e-12)) return null;
    const spine = addScaled(analytic.center, vPlane, analytic.majorRadius / rPlane);
    const tubeVec = sub(point, spine);
    const tubeLen = len(tubeVec);
    if (!(tubeLen > 1e-12)) return null;
    return addScaled(spine, tubeVec, newMinor / tubeLen);
  }
  if (analytic.kind === 'cone') {
    const v = sub(point, analytic.origin);
    const axial = dot(v, analytic.axis);
    const radial = subScaled(v, analytic.axis, axial);
    const rLen = len(radial);
    if (!(rLen > 1e-12)) return null;
    const rHat = div3(radial, rLen);
    const nOut = addScaled(scale(rHat, Math.cos(analytic.halfAngle)), analytic.axis, -Math.sin(analytic.halfAngle));
    return addScaled(point, nOut, analytic.outward * effDist);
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
      origin: addScaled(analytic.origin, analytic.normal, effDist),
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
    return { ...analytic, origin: addScaled(analytic.origin, analytic.axis, shift), radius: 0 };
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
  const out: Curve = makeCurve(id, curve.degree, [...curve.knots], (controlPoints ?? curve.controlPoints).map(p => clone3(p) as Point), [...curve.weights]);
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
    let iso = extractSurfaceIsoCurve(offSurf, { fixedAxis: axis, parameter: param, curveId: newCurveId }).curve;
    if (vLo > vMin + 1e-5 * varSpan || vHi < vMax - 1e-5 * varSpan) {
      if (vHi - vLo <= 1e-6 * varSpan) return null;
      iso = curvePiece(iso, Math.max(vMin, vLo), Math.min(vMax, vHi), newCurveId);
    }
    const [d0, d1] = curveDomain(iso);
    const pS = evaluateCurve(iso, d0), pE = evaluateCurve(iso, d1);
    if (dist(pE, pinnedStart) + dist(pS, pinnedEnd) < dist(pS, pinnedStart) + dist(pE, pinnedEnd)) {
      iso = { ...curveReversed(iso), id: newCurveId };
    }
    const [e0, e1] = curveDomain(iso);
    if (Math.max(dist(evaluateCurve(iso, e0), pinnedStart), dist(evaluateCurve(iso, e1), pinnedEnd)) > Math.max(tol * 20, 1e-3)) return null;
    const cps = iso.controlPoints.map(p => clone3(p) as Point);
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
  let best = comp, bestGap = maxCurveSurfaceGap(comp, offSurf);
  if (bestGap <= Math.max(tol * 0.5, 1e-5)) return comp;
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

  const { vertices: vertexById, edges: edgeById, loops: loopById, coedges: coedgeById } = brepMaps(opts.brep);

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
      if (dist(pa, pb) > mergeTol) return false;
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
      if (zeroOffset) return clone3(pt);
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
          if (zeroOffset || dist(prev.point, pt) <= mergeTol) {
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
      const g0 = dist(evaluateCurve(newCurve, t0), v0.point);
      const g1 = dist(evaluateCurve(newCurve, t1), v1.point);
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

  const shells = partitionClosedShells(faces, id);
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

  const strict = checkBrepStrict(brep);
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

function partitionClosedShells(faces: readonly BrepFaceInput[], id: string) {
  return partitionSheetShells(faces, id).map(sh => {
    const uses = new Map<string, number>();
    for (const f of sh.faces) for (const lp of f.loops) for (const u of lp.uses) incMapCount(uses, u.edge);
    return { ...sh, closed: sh.faces.length >= 2 && uses.size > 0 && [...uses.values()].every(c => c === 2) };
  });
}

function buildRuledSideSurface(cLo: Curve, cHi: Curve, surfId: string): Surface {
  const normK = (ks: readonly number[]) => { const a = ks[0], sp = ks[ks.length - 1] - a; return ks.map(k => (k - a) / sp); };
  let a = cLo, b = cHi, ku = normK(cLo.knots);
  const kHi = normK(cHi.knots);
  if (a.degree !== b.degree || a.controlPoints.length !== b.controlPoints.length || ku.length !== kHi.length || ku.some((k, i) => Math.abs(k - kHi[i]) > 1e-9)) {
    const sample = (c: Curve, sfx: string) => {
      const [t0, t1] = curveDomain(c);
      return fitClampedCurve(Array.from({ length: 25 }, (_, i) => evaluateCurve(c, t0 + ((t1 - t0) * i) / 24)), `${surfId}_${sfx}`, 25);
    };
    a = sample(cLo, 'a'); b = sample(cHi, 'b'); ku = normK(a.knots);
  }
  const surf = makeSurface(surfId, a.degree, 1, ku, [0, 0, 1, 1], a.controlPoints.map((p, i) => [p, b.controlPoints[i]]), a.weights.map((w, i) => [w, b.weights[i]]));
  validateSurface(surf);
  return surf;
}

function tryPlanarRuledAnalytic(surface: Surface, tol: number): AnalyticSurfaceDescriptor | undefined {
  const g = surface.controlPoints, o = g[0][0], du = sub(g[1][0], o), dv = sub(g[0][1], o), nRaw = cross(du, dv);
  if (!(len(nRaw) > tol * tol)) return undefined;
  const n = unit(nRaw);
  return g.flat().every(p => Math.abs(dotSub(p, o, n)) <= Math.max(tol * 20, len(du) * 1e-6)) ? analyticPlane(o, n, unit(du)) : undefined;
}

export function thickenSheetExact(req: {
  readonly id?: string;
  readonly brep: Brep;
  readonly thickness: number;
  readonly side?: 'normal' | 'reverse' | 'both';
}): Brep | null {
  const id = req.id ?? 'thicken', t = req.thickness, src = req.brep;
  if (!(t > 0) || !Number.isFinite(t)) brepInput('a thickness must be positive');
  if (!src.faces.length || src.faces.some(isFacetFace)) return null;

  const [lo, hi] = req.side === 'reverse' ? [-t, 0] : req.side === 'both' ? [-t / 2, t / 2] : [0, t];
  const faceIds = src.faces.map(f => f.id);
  const runOffset = (tag: string, d: number): Brep | null => {
    try { return offsetSurfaceSheet({ id: `${id}_${tag}`, brep: src, faces: faceIds, distance: d }).brep; }
    catch (cause) {
      if (cause instanceof Error && /OFFSET_FOLDS/i.test(cause.message)) brepGeometry(`CAPABILITY: thicken: ${cause.message}`);
      return null;
    }
  };
  const loBrep = runOffset('lo', lo), hiBrep = loBrep ? runOffset('hi', hi) : null;
  if (!loBrep || !hiBrep || [loBrep, hiBrep].some(b => b.faces.length !== src.faces.length || b.edges.length !== src.edges.length || b.vertices.length !== src.vertices.length)) return null;

  const srcMaps = brepMaps(src), loMaps = brepMaps(loBrep), hiMaps = brepMaps(hiBrep);
  const tol = linearToleranceMM(geometryScaleMM(src.vertices.map(v => v.point)));
  const srcEdgeUses = new Map<string, number>();
  for (const ce of src.coedges) incMapCount(srcEdgeUses, ce.edge);

  const vertices: BrepVertexInput[] = [...loBrep.vertices, ...hiBrep.vertices];
  const edges: BrepEdgeInput[] = [...loBrep.edges, ...hiBrep.edges];
  const faces: BrepFaceInput[] = [];
  const pillarByPair = new Map<string, string>();
  const getPillar = (vLo: string, vHi: string): string => {
    const key = `${vLo}|${vHi}`, prev = pillarByPair.get(key);
    if (prev) return prev;
    const pLo = loMaps.vertices.get(vLo)!.point, pHi = hiMaps.vertices.get(vHi)!.point;
    if (dist(pLo, pHi) <= tol) throw new RangeError('degenerate pillar');
    const eid = `${id}_p${pillarByPair.size}`;
    edges.push({ id: eid, curve: lineCurve(eid, pLo, pHi), vertices: [vLo, vHi], tolerance: tol });
    pillarByPair.set(key, eid);
    return eid;
  };
  const copyLoops = (f: BrepFace, m: ReturnType<typeof brepMaps>, rev: boolean) => f.loops.map(lid => {
    const lp = m.loops.get(lid)!, cids = rev ? [...lp.coedges].reverse() : lp.coedges;
    return { kind: lp.kind, uses: cids.map(cid => { const ce = m.coedges.get(cid)!; return { edge: ce.edge, sense: rev ? flipSense(ce.sense) : ce.sense }; }) };
  });

  let sideIdx = 0;
  try {
    for (let fi = 0; fi < src.faces.length; fi++) {
      const srcF = src.faces[fi], loF = loBrep.faces[fi], hiF = hiBrep.faces[fi], sfx = src.faces.length > 1 ? `${fi}` : '';
      faces.push(
        { id: `${id}_hi_${fi}`, name: `${id}.normal${sfx}`, surface: surfaceOfFace(hiF, 'thicken'), sense: hiF.sense, ...(hiF.analytic ? { analytic: hiF.analytic } : {}), loops: copyLoops(hiF, hiMaps, false) },
        { id: `${id}_lo_${fi}`, name: `${id}.reverse${sfx}`, surface: surfaceOfFace(loF, 'thicken'), sense: flipSense(loF.sense), ...(loF.analytic ? { analytic: flipAnalyticDescriptor(loF.analytic) } : {}), loops: copyLoops(loF, loMaps, true) },
      );
      for (let li = 0; li < srcF.loops.length; li++) {
        const srcLp = srcMaps.loops.get(srcF.loops[li])!, loLp = loMaps.loops.get(loF.loops[li])!, hiLp = hiMaps.loops.get(hiF.loops[li])!;
        if (loLp.coedges.length !== srcLp.coedges.length || hiLp.coedges.length !== srcLp.coedges.length) return null;
        for (let ci = 0; ci < srcLp.coedges.length; ci++) {
          if (srcEdgeUses.get(srcMaps.coedges.get(srcLp.coedges[ci])!.edge) !== 1) continue;
          const loCe = loMaps.coedges.get(loLp.coedges[ci])!, hiCe = hiMaps.coedges.get(hiLp.coedges[ci])!;
          const loE = loMaps.edges.get(loCe.edge)!, hiE = hiMaps.edges.get(hiCe.edge)!;
          const loFwd = loCe.sense === 'forward', hiFwd = hiCe.sense === 'forward';
          const pA = getPillar(loE.vertices[loFwd ? 0 : 1], hiE.vertices[hiFwd ? 0 : 1]);
          const pB = getPillar(loE.vertices[loFwd ? 1 : 0], hiE.vertices[hiFwd ? 1 : 0]);
          const wallSurf = buildRuledSideSurface(loFwd ? loE.curve : curveReversed(loE.curve), hiFwd ? hiE.curve : curveReversed(hiE.curve), `${id}_w${sideIdx}`);
          const analytic = tryPlanarRuledAnalytic(wallSurf, tol);
          faces.push({
            id: `${id}_side_${sideIdx}`, name: `${id}.side${sideIdx}`, surface: wallSurf, sense: 'forward',
            ...(analytic ? { analytic } : {}),
            loops: [{ kind: 'outer', uses: [{ edge: loCe.edge, sense: loCe.sense }, { edge: pB, sense: 'forward' }, { edge: hiCe.edge, sense: flipSense(hiCe.sense) }, { edge: pA, sense: 'reversed' }] }],
          });
          sideIdx++;
        }
      }
    }
    const shells = partitionClosedShells(faces, id);
    if (!shells.length || !shells.every(s => s.closed)) return null;
    const solid = buildBrep({ source: { family: 'thicken', id }, vertices, edges, bodies: [{ id: `${id}_solid`, kind: 'solid', shells }], tolerance: tol });
    normalizeBrepEdgeNames(solid);
    return checkBrepStrict(solid).valid && brepMassProperties(solid, 1).volume > 1e-9 ? solid : null;
  } catch { return null; }
}
