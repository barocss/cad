// Offset Surface (layer 3 feature):
// Extracts and offsets one or more picked faces from a solid or sheet B-rep along their outward
// normals into a strict open sheet B-rep. Distance 0 performs an exact zero-distance face copy
// (preserving shared twin coedges across adjacent picked faces); non-zero distance delegates
// surface offsetting to `offsetSurface()` (exact analytic plane/cylinder/sphere/torus and certified
// NURBS with strict `OFFSET_FOLDS` refusal) while preserving outer and inner hole trim loops.
import { KernelError, isFrom } from '../core/barocss-error.js';
import {
  curveDomain, evaluateCurve, evaluateSurface, validateCurve, validateSurface,
} from '../core/math.js';
import { add, dot, len, scale, sub } from '../core/vec3.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import {
  buildBrep, checkBrep, nurbsOf as surfaceOfFace,
  type AnalyticSurfaceDescriptor, type Brep, type BrepFace, type BrepFaceInput,
} from '../brep/brep-core.js';
import {
  closestSurfacePointUV, fitCompanionCurveInRationalBasis, normalizeBrepEdgeNames,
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
  const cps = fitCompanionCurveInRationalBasis(
    srcCurve,
    uNorm => {
      const p = evaluateCurve(srcCurve, t0 + (t1 - t0) * uNorm);
      const { u, v } = closestSurfacePointUV(srcSurf, p);
      return evaluateSurface(offSurf, u, v);
    },
    pinnedStart,
    pinnedEnd,
  );
  return cloneCurve(srcCurve, newCurveId, cps);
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
    const matches = opts.brep.faces.filter(f => f.name === req || f.id === req);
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

  // For zero-distance face copy, share vertices and edges across adjacent picked faces so the
  // extracted open sheet stays stitched with twin coedges.
  const sharedVertexId = new Map<string, string>();
  const sharedEdgeId = new Map<string, string>();
  let vSeq = 0;
  let eSeq = 0;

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
      if (zeroOffset) {
        const existingId = sharedVertexId.get(srcVid);
        if (existingId) {
          const v = vertexById.get(srcVid)!;
          return { id: existingId, point: [v.point[0], v.point[1], v.point[2]] };
        }
      } else {
        const existing = localVertexMap.get(srcVid);
        if (existing) return existing;
      }
      const srcV = vertexById.get(srcVid);
      if (!srcV) {
        throw new OffsetSurfaceSheetError('GEOMETRY', `source vertex ${srcVid} is missing`);
      }
      const pt = mapPoint(srcV.point);
      const newId = `${id}_v${vSeq++}`;
      vertices.push({ id: newId, point: pt, tolerance: tol });
      const entry = { id: newId, point: pt };
      if (zeroOffset) sharedVertexId.set(srcVid, newId);
      else localVertexMap.set(srcVid, entry);
      return entry;
    };

    const getOrCreateEdge = (srcEid: string): string => {
      if (zeroOffset) {
        const existingId = sharedEdgeId.get(srcEid);
        if (existingId) return existingId;
      } else {
        const existingId = localEdgeMap.get(srcEid);
        if (existingId) return existingId;
      }
      const srcE = edgeById.get(srcEid);
      if (!srcE) {
        throw new OffsetSurfaceSheetError('GEOMETRY', `source edge ${srcEid} is missing`);
      }
      const v0 = getOrCreateVertex(srcE.vertices[0]);
      const v1 = getOrCreateVertex(srcE.vertices[1]);
      const newId = `${id}_e${eSeq++}`;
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
      );
      // Verify endpoint alignment tolerance so checkBrep({ strict: true }) never sees silent drift.
      const [t0, t1] = curveDomain(newCurve);
      const g0 = len(sub(evaluateCurve(newCurve, t0), v0.point));
      const g1 = len(sub(evaluateCurve(newCurve, t1), v1.point));
      const edgeTol = Math.max(tol, g0 * 2, g1 * 2);
      edges.push({ id: newId, curve: newCurve, vertices: [v0.id, v1.id], tolerance: edgeTol });
      if (zeroOffset) sharedEdgeId.set(srcEid, newId);
      else localEdgeMap.set(srcEid, newId);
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

  // Partition faces into edge-connected shells so disconnected non-zero offset faces remain valid strict sheet shells.
  const edgeToFaces = new Map<string, number[]>();
  faces.forEach((f, idx) => {
    for (const lp of f.loops) {
      for (const u of lp.uses) {
        const list = edgeToFaces.get(u.edge);
        if (list) list.push(idx);
        else edgeToFaces.set(u.edge, [idx]);
      }
    }
  });
  const visited = new Uint8Array(faces.length);
  const shells: BrepBodyInput['shells'][number][] = [];
  for (let start = 0; start < faces.length; start++) {
    if (visited[start]) continue;
    const comp: BrepFaceInput[] = [];
    const queue = [start];
    visited[start] = 1;
    while (queue.length) {
      const cur = queue.shift()!;
      comp.push(faces[cur]);
      for (const lp of faces[cur].loops) {
        for (const u of lp.uses) {
          for (const nb of edgeToFaces.get(u.edge) ?? []) {
            if (!visited[nb]) {
              visited[nb] = 1;
              queue.push(nb);
            }
          }
        }
      }
    }
    shells.push({ id: shells.length === 0 ? `${id}_shell` : `${id}_shell_${shells.length}`, closed: false, faces: comp });
  }

  const body: BrepBodyInput = {
    id: `${id}_sheet`,
    kind: 'sheet',
    shells,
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
