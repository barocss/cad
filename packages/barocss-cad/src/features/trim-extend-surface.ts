// Trim & Extend Surface (layer 3 feature):
// - `extendSurfaceSheet`: extends open sheet boundary edges in `'linear'` (G1 flat tangent strip)
//   or `'natural'` (G2 curvature-preserving osculating arc strip) mode, stitching seamlessly with twin coedges.
// - `trimSurfaceSheet`: trims a sheet B-rep against an intersecting plane, sheet/solid B-rep, or 3D curves,
//   keeping selected side(s) and returning a strictly valid trimmed sheet B-rep.
import { KernelError } from '../core/barocss-error.js';
import {
  curveDomain, evaluateCurve,
  surfaceDomain, validateCurve, validateSurface,
} from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import { curveReversed } from '../nurbs/curves/curve-segment.js';
import {
  buildBrep, checkBrep, lineCurve, nurbsOf as surfaceOfFace,
  type Brep, type BrepFace, type BrepFaceInput,
} from '../brep/brep-core.js';
import {
  boundedPlaneGFace, brepToGFaces, buildSheetBrepFromPieces, closestSurfacePointUV, curve3FromBrepCurve,
  curve3ToSegment2, curveTangentAt, fitCompanionCurveInRationalBasis,
  intersectGFaces, normalizeBrepEdgeNames, subdivideGFaces, surfaceFrameAt,
  type BrepEdgeInput, type BrepVertexInput,
  type GFace, type SubdividedPiece,
} from '../brep/freeform-surface-utils.js';
import { locateInRegion, regionInteriorPoint, segAt as segAtAny, type CurveSegment2 } from '../brep/curved-arrangement.js';
import { triangulatePolygonWithHoles } from '../brep/brep-tessellate.js';
import type { Curve, Point, Surface } from '../types.js';
import { normalOut, to3 } from '../brep/analytic-surface.js';

export type ExtendSurfaceMode = 'linear' | 'natural';
export type ExtendBoundarySide = 'u-min' | 'u-max' | 'v-min' | 'v-max';

export interface ExtendSurfaceOptions {
  readonly id?: string;
  readonly brep: Brep;
  readonly edges?: readonly string[];
  readonly side?: ExtendBoundarySide;
  readonly distance: number;
  readonly mode?: ExtendSurfaceMode;
  readonly tolerance?: number;
}

export interface ExtendSurfaceReport {
  readonly mode: ExtendSurfaceMode;
  readonly distance: number;
  readonly extendedEdgeCount: number;
  readonly addedFaces: number;
  readonly totalFaces: number;
  readonly maxCurvatureKappa: number;
}

export interface ExtendSurfaceResult {
  readonly brep: Brep;
  readonly report: ExtendSurfaceReport;
}

export type TrimKeepSide = 'positive' | 'negative' | 'inside' | 'outside' | 'both' | { readonly point: Point };

export type TrimSurfaceTool =
  | { readonly kind: 'plane'; readonly origin: Point; readonly normal: Point }
  | { readonly kind: 'brep'; readonly brep: Brep }
  | { readonly kind: 'curves'; readonly curves: readonly Curve[] };

export interface TrimSurfaceOptions {
  readonly id?: string;
  readonly target: Brep;
  readonly tool: TrimSurfaceTool;
  readonly keep?: TrimKeepSide;
  readonly tolerance?: number;
}

export interface TrimSurfaceReport {
  readonly inputFaces: number;
  readonly keptFaces: number;
  readonly cutCount: number;
  readonly surfaceArea: number;
}

export interface TrimSurfaceResult {
  readonly brep: Brep;
  readonly report: TrimSurfaceReport;
}

export class TrimExtendError extends KernelError {
  constructor(readonly refusal: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'SELECTION' | 'GEOMETRY', detail: string) {
    super(`trim/extend surface: ${detail}`, { code: refusal });
    this.name = 'TrimExtendError';
  }
}

/** Find which open boundary edges match a named list or a side convenience selector. */
function resolveOpenBoundaryEdges(
  brep: Brep,
  edges?: readonly string[],
  side?: ExtendBoundarySide,
): { edgeId: string; face: BrepFace; coedgeSense: 'forward' | 'reversed' }[] {
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const ceById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));

  const usesByEdge = new Map<string, { face: BrepFace; sense: 'forward' | 'reversed' }[]>();
  for (const f of brep.faces) {
    for (const lid of f.loops) {
      const l = loopById.get(lid);
      if (!l) continue;
      for (const cid of l.coedges) {
        const ce = ceById.get(cid);
        if (!ce) continue;
        const arr = usesByEdge.get(ce.edge);
        if (arr) arr.push({ face: f, sense: ce.sense });
        else usesByEdge.set(ce.edge, [{ face: f, sense: ce.sense }]);
      }
    }
  }

  const out: { edgeId: string; face: BrepFace; coedgeSense: 'forward' | 'reversed' }[] = [];
  const seen = new Set<string>();

  if (edges?.length) {
    for (const req of edges) {
      const matched = brep.edges.filter(e => e.name === req || e.id === req);
      if (!matched.length) throw new TrimExtendError('REFERENCE', `edge ${req} not found on sheet`);
      for (const e of matched) {
        if (seen.has(e.id)) continue;
        const uses = usesByEdge.get(e.id) ?? [];
        if (uses.length !== 1) {
          throw new TrimExtendError('SELECTION', `edge ${req} is not an open boundary edge (shared by ${uses.length} faces)`);
        }
        seen.add(e.id);
        out.push({ edgeId: e.id, face: uses[0].face, coedgeSense: uses[0].sense });
      }
    }
    return out;
  }

  if (side) {
    const face = brep.faces[0];
    if (!face) throw new TrimExtendError('REFERENCE', 'sheet has no faces');
    const surf = surfaceOfFace(face, 'extend surface');
    const dom = surfaceDomain(surf);
    const tolU = 1e-3 * Math.max(1e-6, dom.u[1] - dom.u[0]);
    const tolV = 1e-3 * Math.max(1e-6, dom.v[1] - dom.v[0]);
    const openEdges: {
      edgeId: string;
      face: BrepFace;
      coedgeSense: 'forward' | 'reversed';
      u0: number; v0: number;
      uMid: number; vMid: number;
      u1: number; v1: number;
    }[] = [];
    for (const [edgeId, uses] of usesByEdge) {
      if (uses.length !== 1) continue;
      const e = edgeById.get(edgeId);
      if (!e) continue;
      const [t0, t1] = curveDomain(e.curve);
      const p0 = evaluateCurve(e.curve, t0);
      const mid = evaluateCurve(e.curve, (t0 + t1) * 0.5);
      const p1 = evaluateCurve(e.curve, t1);
      const uv0 = closestSurfacePointUV(surf, p0);
      const uvMid = closestSurfacePointUV(surf, mid);
      const uv1 = closestSurfacePointUV(surf, p1);
      openEdges.push({
        edgeId,
        face: uses[0].face,
        coedgeSense: uses[0].sense,
        u0: uv0.u, v0: uv0.v,
        uMid: uvMid.u, vMid: uvMid.v,
        u1: uv1.u, v1: uv1.v,
      });
      const match =
        (side === 'u-min' && Math.abs(uvMid.u - dom.u[0]) <= tolU) ||
        (side === 'u-max' && Math.abs(uvMid.u - dom.u[1]) <= tolU) ||
        (side === 'v-min' && Math.abs(uvMid.v - dom.v[0]) <= tolV) ||
        (side === 'v-max' && Math.abs(uvMid.v - dom.v[1]) <= tolV);
      if (match) out.push({ edgeId, face: uses[0].face, coedgeSense: uses[0].sense });
    }
    // Padded carrier surfaces (e.g. `surfacePatch` planar patches or trimmed sheets) keep their
    // outer loop strictly inside the carrier domain; fall back to extremal open-boundary UV bounds.
    if (!out.length && openEdges.length) {
      let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
      for (const oe of openEdges) {
        minU = Math.min(minU, oe.u0, oe.uMid, oe.u1);
        maxU = Math.max(maxU, oe.u0, oe.uMid, oe.u1);
        minV = Math.min(minV, oe.v0, oe.vMid, oe.v1);
        maxV = Math.max(maxV, oe.v0, oe.vMid, oe.v1);
      }
      const eTolU = 1e-3 * Math.max(1e-6, maxU - minU);
      const eTolV = 1e-3 * Math.max(1e-6, maxV - minV);
      const onTargetAll = (oe: (typeof openEdges)[number]): boolean =>
        (side === 'u-min' && Math.abs(oe.u0 - minU) <= eTolU && Math.abs(oe.uMid - minU) <= eTolU && Math.abs(oe.u1 - minU) <= eTolU) ||
        (side === 'u-max' && Math.abs(oe.u0 - maxU) <= eTolU && Math.abs(oe.uMid - maxU) <= eTolU && Math.abs(oe.u1 - maxU) <= eTolU) ||
        (side === 'v-min' && Math.abs(oe.v0 - minV) <= eTolV && Math.abs(oe.vMid - minV) <= eTolV && Math.abs(oe.v1 - minV) <= eTolV) ||
        (side === 'v-max' && Math.abs(oe.v0 - maxV) <= eTolV && Math.abs(oe.vMid - maxV) <= eTolV && Math.abs(oe.v1 - maxV) <= eTolV);
      for (const oe of openEdges) {
        if (onTargetAll(oe)) out.push({ edgeId: oe.edgeId, face: oe.face, coedgeSense: oe.coedgeSense });
      }
      if (!out.length) {
        const onTargetMid = (oe: (typeof openEdges)[number]): boolean =>
          (side === 'u-min' && Math.abs(oe.uMid - minU) <= eTolU) ||
          (side === 'u-max' && Math.abs(oe.uMid - maxU) <= eTolU) ||
          (side === 'v-min' && Math.abs(oe.vMid - minV) <= eTolV) ||
          (side === 'v-max' && Math.abs(oe.vMid - maxV) <= eTolV);
        for (const oe of openEdges) {
          if (onTargetMid(oe)) out.push({ edgeId: oe.edgeId, face: oe.face, coedgeSense: oe.coedgeSense });
        }
      }
    }
    if (!out.length) throw new TrimExtendError('SELECTION', `no open boundary edge lies on ${side}`);
    return out;
  }

  throw new TrimExtendError('INPUT', 'extend surface requires boundary `edges` or `side`');
}

/** Extend open sheet boundary edges linearly (tangent) or naturally (curvature-preserving G2 osculating). */
export function extendSurfaceSheet(options: ExtendSurfaceOptions): ExtendSurfaceResult {
  const id = options.id ?? 'extend_surface';
  const distance = options.distance;
  const mode: ExtendSurfaceMode = options.mode ?? 'natural';
  if (!(typeof distance === 'number' && Number.isFinite(distance) && distance > 0)) {
    throw new TrimExtendError('PARAMETER', 'extend distance must be a positive finite number');
  }
  if (!options.brep.bodies.some(b => b.kind === 'sheet')) {
    throw new TrimExtendError('REFERENCE', 'extend surface requires an open sheet B-rep');
  }
  const scaleSize = Math.max(1, geometryScaleMM(options.brep.vertices.map(v => v.point)));
  const tol = options.tolerance ?? linearToleranceMM(scaleSize);
  const targets = resolveOpenBoundaryEdges(options.brep, options.edges, options.side);

  // Copy existing vertices, edges, and faces cleanly.
  const vertices: BrepVertexInput[] = options.brep.vertices.map(v => ({ id: v.id, point: v.point, tolerance: v.tolerance }));
  const edges: BrepEdgeInput[] = options.brep.edges.map(e => ({ id: e.id, name: e.name, curve: e.curve, vertices: e.vertices, tolerance: e.tolerance }));
  const loopById = new Map(options.brep.loops.map(l => [l.id, l]));
  const ceById = new Map(options.brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(options.brep.edges.map(e => [e.id, e]));
  const vertById = new Map(options.brep.vertices.map(v => [v.id, v]));

  const faces: BrepFaceInput[] = options.brep.faces.map(f => ({
    id: f.id,
    name: f.name,
    surface: surfaceOfFace(f, 'extend surface'),
    sense: f.sense,
    ...(f.analytic ? { analytic: f.analytic } : {}),
    loops: f.loops.map((lid, li) => {
      const l = loopById.get(lid)!;
      return {
        kind: li === 0 ? ('outer' as const) : ('inner' as const),
        uses: l.coedges.map(cid => {
          const ce = ceById.get(cid)!;
          return { edge: ce.edge, sense: ce.sense };
        }),
      };
    }),
  }));

  // Map original boundary vertices to mitered/shared extended corner vertices if multiple adjacent open edges are extended.
  let maxCurvatureKappa = 0;

  interface ExtPrep {
    readonly edgeId: string;
    readonly baseCurve: Curve; // oriented in coedge direction along F
    readonly vStartId: string;
    readonly vEndId: string;
    readonly coedgeSense: 'forward' | 'reversed';
    readonly sampleAt: (uNorm: number) => { p0: Point; outDir: Point; normal: Point; kappaN: number };
  }

  const preps: ExtPrep[] = targets.map(t => {
    const origEdge = edgeById.get(t.edgeId)!;
    // Coedge traverses along original face boundary.
    const coedgeCurve = t.coedgeSense === 'forward' ? origEdge.curve : curveReversed(origEdge.curve);
    const vStartId = t.coedgeSense === 'forward' ? origEdge.vertices[0] : origEdge.vertices[1];
    const vEndId = t.coedgeSense === 'forward' ? origEdge.vertices[1] : origEdge.vertices[0];
    const surf = surfaceOfFace(t.face, 'extend surface');

    const sampleAt = (uNorm: number) => {
      const [c0, c1] = curveDomain(coedgeCurve);
      const tc = c0 + (c1 - c0) * uNorm;
      const p0 = evaluateCurve(coedgeCurve, tc);
      const T = curveTangentAt(coedgeCurve, tc);
      const proj = closestSurfacePointUV(surf, p0);
      const u = proj.u, v = proj.v;
      const fr = surfaceFrameAt(surf, u, v, t.face.sense);
      // Since T runs along coedge (material on left: N x T), T x N points OUTWARD away from face F!
      const rawOut = cross(T, fr.normal);
      const outDir = len(rawOut) > 1e-12 ? unit(rawOut) : unit(sub(p0, fr.point));
      let kappaN = 0;
      if (mode === 'natural') {
        const g11 = dot(fr.su, fr.su), g12 = dot(fr.su, fr.sv), g22 = dot(fr.sv, fr.sv);
        const det = g11 * g22 - g12 * g12;
        if (Math.abs(det) > 1e-24) {
          const r1 = dot(outDir, fr.su), r2 = dot(outDir, fr.sv);
          const du = (r1 * g22 - r2 * g12) / det;
          const dv = (g11 * r2 - g12 * r1) / det;
          const d2 = add(
            add(scale(fr.suu, du * du), scale(fr.suv, 2 * du * dv)),
            scale(fr.svv, dv * dv),
          );
          kappaN = dot(d2, fr.normal);
        }
      }
      return { p0, outDir, normal: fr.normal, kappaN };
    };

    return { edgeId: origEdge.id, baseCurve: coedgeCurve, vStartId, vEndId, coedgeSense: t.coedgeSense, sampleAt };
  });

  // Helper to evaluate natural or linear trajectory end & middle Bézier pole at uNorm.
  const trajectoryAt = (prep: ExtPrep, uNorm: number): { q0: Point; q1: Point; q2: Point; phi: number } => {
    const { p0, outDir, normal, kappaN } = prep.sampleAt(uNorm);
    maxCurvatureKappa = Math.max(maxCurvatureKappa, Math.abs(kappaN));
    if (mode === 'linear' || Math.abs(kappaN) * distance <= 1e-5) {
      const q2 = add(p0, scale(outDir, distance));
      return { q0: p0, q1: scale(add(p0, q2), 0.5), q2, phi: 0 };
    }
    const phi = Math.min(Math.PI * 0.45, Math.abs(kappaN) * distance);
    const R = distance / phi;
    const dirN = kappaN >= 0 ? normal : scale(normal, -1);
    const q1 = add(p0, scale(outDir, R * Math.tan(phi * 0.5)));
    const q2 = add(
      add(p0, scale(outDir, R * Math.sin(phi))),
      scale(dirN, R * (1 - Math.cos(phi))),
    );
    return { q0: p0, q1, q2, phi };
  };

  // Miter corner endpoints shared by two adjacent selected open edges!
  const endTipSum = new Map<string, Point[]>();
  const endTipMid = new Map<string, Point[]>();
  const endPhiSum = new Map<string, number[]>();
  const endInfo = preps.map(prep => {
    const tr0 = trajectoryAt(prep, 0);
    const tr1 = trajectoryAt(prep, 1);
    const addCorner = (vid: string, tr: typeof tr0) => {
      const a = endTipSum.get(vid); if (a) a.push(tr.q2); else endTipSum.set(vid, [tr.q2]);
      const m = endTipMid.get(vid); if (m) m.push(tr.q1); else endTipMid.set(vid, [tr.q1]);
      const p = endPhiSum.get(vid); if (p) p.push(tr.phi); else endPhiSum.set(vid, [tr.phi]);
    };
    addCorner(prep.vStartId, tr0);
    addCorner(prep.vEndId, tr1);
    return { tr0, tr1 };
  });

  const sharedOuterVert = new Map<string, { id: string; point: Point; mid: Point; phi: number }>();
  for (const [vid, pts] of endTipSum) {
    const baseP = vertById.get(vid)!.point;
    let tipP: Point;
    let midP: Point;
    const mids = endTipMid.get(vid)!;
    const phis = endPhiSum.get(vid)!;
    const phiAvg = phis.reduce((a, b) => a + b, 0) / phis.length;
    if (pts.length === 1) {
      tipP = pts[0];
      midP = mids[0];
    } else {
      const d0 = unit(sub(pts[0], baseP)), d1 = unit(sub(pts[1], baseP));
      const dotD = dot(d0, d1);
      if (dotD > -0.7 && len(sub(d0, d1)) > 1e-4) {
        // Base miter length on actual arc chord displacement instead of raw arc length `distance` (#3758).
        const avgChord = 0.5 * (len(sub(pts[0], baseP)) + len(sub(pts[1], baseP)));
        const bis = unit(add(d0, d1));
        const miterL = avgChord / Math.max(0.35, dot(bis, d0));
        tipP = add(baseP, scale(bis, miterL));
        const md0 = unit(sub(mids[0], baseP));
        const md1 = unit(sub(mids[1], baseP));
        const mbRaw = add(md0, md1);
        if (len(mbRaw) > 1e-9) {
          const mb = unit(mbRaw);
          const avgMidChord = 0.5 * (len(sub(mids[0], baseP)) + len(sub(mids[1], baseP)));
          const mDist = avgMidChord / Math.max(0.35, dot(mb, md0));
          midP = add(baseP, scale(mb, mDist));
        } else {
          midP = scale(add(mids[0], mids[1]), 0.5);
        }
      } else {
        tipP = scale(add(pts[0], pts[1]), 0.5);
        midP = scale(add(mids[0], mids[1]), 0.5);
      }
    }
    const newVid = `${id}_vx_${vid}`;
    vertices.push({ id: newVid, point: tipP, tolerance: tol });
    sharedOuterVert.set(vid, { id: newVid, point: tipP, mid: midP, phi: phiAvg });
  }

  const sideEdgesCreated = new Map<string, { id: string; curve: Curve }>();

  for (let pi = 0; pi < preps.length; pi++) {
    const prep = preps[pi];
    const baseC = prep.baseCurve;
    const [b0, b1] = curveDomain(baseC);
    const vStartBase = vertById.get(prep.vStartId)!.point;
    const vEndBase = vertById.get(prep.vEndId)!.point;
    const cStart = sharedOuterVert.get(prep.vStartId)!;
    const cEnd = sharedOuterVert.get(prep.vEndId)!;

    const trMid = trajectoryAt(prep, 0.5);
    const useCurvedQuad = mode === 'natural' && (trMid.phi > 1e-4 || cStart.phi > 1e-4 || cEnd.phi > 1e-4 || endInfo[pi].tr0.phi > 1e-4 || endInfo[pi].tr1.phi > 1e-4);

    // Side edges: base -> outer corner (using outer.phi consistently across shared corners & surface boundary weights, #3758)
    const sideWeightOf = (outerPhi: number): number =>
      (!useCurvedQuad || outerPhi <= 1e-5) ? 1 : Math.max(0.5, Math.cos(outerPhi * 0.5));

    const makeSideEdge = (baseVid: string, basePt: Point, outer: typeof cStart) => {
      if (sideEdgesCreated.has(baseVid)) return sideEdgesCreated.get(baseVid)!;
      const eid = `${id}_es_${baseVid}`;
      let curve: Curve;
      if (!useCurvedQuad || outer.phi <= 1e-5) {
        curve = lineCurve(eid, basePt, outer.point);
      } else {
        const w1 = sideWeightOf(outer.phi);
        curve = {
          kind: 'curve',
          id: eid,
          degree: 2,
          knots: [0, 0, 0, 1, 1, 1],
          controlPoints: [basePt, outer.mid, outer.point],
          weights: [1, w1, 1],
        };
        validateCurve(curve);
      }
      edges.push({ id: eid, curve, vertices: [baseVid, outer.id], tolerance: tol });
      const res = { id: eid, curve };
      sideEdgesCreated.set(baseVid, res);
      return res;
    };

    const sideStart = makeSideEdge(prep.vStartId, vStartBase, cStart);
    const sideEnd = makeSideEdge(prep.vEndId, vEndBase, cEnd);

    // Preserve exact base curve along seam; fit Q1 & Q2 curves in exact rational basis of baseCurve!
    const baseCps = [...baseC.controlPoints];
    baseCps[0] = vStartBase;
    baseCps[baseCps.length - 1] = vEndBase;

    const q2Cps = fitCompanionCurveInRationalBasis(
      baseC,
      uNorm => trajectoryAt(prep, uNorm).q2,
      cStart.point,
      cEnd.point,
    );

    const outerCurve: Curve = {
      kind: 'curve',
      id: `${id}_eout_${pi}`,
      degree: baseC.degree,
      knots: [...baseC.knots],
      controlPoints: q2Cps,
      weights: [...baseC.weights],
    };
    validateCurve(outerCurve);
    edges.push({ id: outerCurve.id, curve: outerCurve, vertices: [cStart.id, cEnd.id], tolerance: tol });

    let surface: Surface;
    if (!useCurvedQuad) {
      surface = {
        kind: 'surface',
        id: `${id}_s_${pi}`,
        degreeU: baseC.degree,
        degreeV: 1,
        knotsU: [...baseC.knots],
        knotsV: [0, 0, 1, 1],
        controlPoints: baseCps.map((p, k) => [p, q2Cps[k]]),
        weights: baseC.weights.map(w => [w, w]),
      };
    } else {
      // At u=0 and u=1, use exact midpoints when a corner side edge is linear so degree-2 V matches degree-1 side edge identically.
      const startMidPt = cStart.phi <= 1e-5 ? scale(add(vStartBase, cStart.point), 0.5) : cStart.mid;
      const endMidPt = cEnd.phi <= 1e-5 ? scale(add(vEndBase, cEnd.point), 0.5) : cEnd.mid;
      const q1Cps = fitCompanionCurveInRationalBasis(
        baseC,
        uNorm => trajectoryAt(prep, uNorm).q1,
        startMidPt,
        endMidPt,
      );
      const m = baseCps.length;
      const wStart = sideWeightOf(cStart.phi);
      const wEnd = sideWeightOf(cEnd.phi);
      const vMidWeights = baseCps.map((_, k) => {
        if (k === 0) return wStart;
        if (k === m - 1) return wEnd;
        const localPhi = trajectoryAt(prep, k / (m - 1)).phi;
        return localPhi <= 1e-5 ? 1 : Math.max(0.5, Math.cos(localPhi * 0.5));
      });
      surface = {
        kind: 'surface',
        id: `${id}_s_${pi}`,
        degreeU: baseC.degree,
        degreeV: 2,
        knotsU: [...baseC.knots],
        knotsV: [0, 0, 0, 1, 1, 1],
        controlPoints: baseCps.map((p, k) => [p, q1Cps[k], q2Cps[k]]),
        weights: baseC.weights.map((w, k) => [w, w * vMidWeights[k], w]),
      };
    }
    validateSurface(surface);

    // Original face uses `prep.edgeId` with `prep.coedgeSense`; the extension strip attaches on the opposite side,
    // so its bottom coedge along `prep.edgeId` MUST have opposite sense (`coedgeSense === 'forward' ? 'reversed' : 'forward'`).
    //Wait: check CCW winding in `(u, v)` of extension surface:
    // Our `surface` has U aligned with `prep.baseCurve` (vStart -> vEnd), and V moving outward (`v: 0->1`).
    // Look at orientation: U points along `T_coedge`, V points along `T_coedge x N`!
    // What is `(dS/du) x (dS/dv) = T_coedge x (T_coedge x N) = -N`!!
    // Therefore, to have normal `+N` matching the original face AND outer loop CCW around `+N`:
    // Set `sense: 'reversed'` AND loop uses in clockwise-(U,V) = v=0 (reversed: vEnd->vStart), v=1->0? Wait:
    // Let's check exact 3D coedge rule: on `+N` face, coedge along seam MUST be OPPOSITE of original face's `T_coedge` (i.e. `vEnd -> vStart`)!
    // And along `vEnd -> cEnd`, coedge goes `cEnd -> vEnd`? Let's trace `+N` x `(vEnd->vStart)` = `+N x (-T) = T x N = +V` (OUTWARD into the extension face!!)!
    // Yes!! So loop starting at `vEnd -> vStart` (`u: 1->0`), then `vStart -> cStart` (`sideStart: forward`), then `cStart -> cEnd` (`outerCurve: forward`), then `cEnd -> vEnd` (`sideEnd: reversed`) moves CCW around `+N` AND shares `prep.edgeId` with OPPOSITE coedge sense!
    // Let's also check 2D `(ku * u, v)` winding when `sense = 'reversed'` (`ku = -1`):
    // u: 1->0 in `-u` means `-1 -> 0` (`+X`!), then `(-0, 0) -> (-0, 1)` (`+Y`? wait: (-1,0)->(0,0) is `+X`, then (0,0)->(0,1) is `+Y`, (0,1)->(-1,1) is `-X`, (-1,1)->(-1,0) is `-Y` = CCW `+1`!! Wait: let's trace carefully:
    // `vEnd -> vStart` goes `u=1 -> u=0`, in `-u` that is `-1 -> 0` (`+X`).
    // Next `vStart -> cStart` is `u=0, v: 0 -> 1`, in `(-u, v)` that is `(0, 0) -> (0, 1)` (`+Y`)!
    // That makes `(0,0) -> (0,1)` at RIGHT edge = exact CCW rectangle!!
    void b0; void b1;
    faces.push({
      id: `${id}_fx_${pi}`,
      name: `${id}.ext${pi}`,
      surface,
      sense: 'reversed',
      loops: [{
        kind: 'outer',
        uses: [
          { edge: prep.edgeId, sense: prep.coedgeSense === 'forward' ? 'reversed' : 'forward' },
          { edge: sideStart.id, sense: 'forward' },
          { edge: outerCurve.id, sense: 'forward' },
          { edge: sideEnd.id, sense: 'reversed' },
        ],
      }],
    });
  }

  const brep = buildBrep({
    source: { family: 'extend-surface', id },
    vertices,
    edges,
    bodies: [{ id: `${id}_sheet`, kind: 'sheet', shells: [{ id: `${id}_shell`, closed: false, faces }] }],
    tolerance: tol,
  });
  normalizeBrepEdgeNames(brep);

  const strict = checkBrep(brep, { strict: true });
  if (!strict.valid) {
    throw new TrimExtendError('GEOMETRY', `extended sheet failed strict B-rep validation: ${strict.issues[0]}`);
  }

  return {
    brep,
    report: {
      mode,
      distance,
      extendedEdgeCount: preps.length,
      addedFaces: preps.length,
      totalFaces: faces.length,
      maxCurvatureKappa,
    },
  };
}

/** Measure approximate surface area of subdivided sheet pieces. */
function piecesSurfaceArea(pieces: readonly SubdividedPiece[], _tol: number): number {
  let total = 0;
  for (const p of pieces) {
    const sample = (r: readonly CurveSegment2[]) => r.flatMap(s => Array.from({ length: s.kind === 'line' ? 1 : 8 }, (_, k) => segAtAny(s, k / (s.kind === 'line' ? 1 : 8))));
    let outer = sample(p.region.outer);
    let holes = p.region.holes.map(sample);
    let a = 0;
    for (let i = 0; i < outer.length; i++) {
      const q0 = outer[i], q1 = outer[(i + 1) % outer.length];
      a += q0[0] * q1[1] - q1[0] * q0[1];
    }
    if (a < 0) { outer = [...outer].reverse(); holes = holes.map(h => [...h].reverse()); }
    const pts3 = [...outer, ...holes.flat()].map(uv => to3(p.face, uv));
    for (const [i0, i1, i2] of triangulatePolygonWithHoles(outer, holes)) {
      total += 0.5 * len(cross(sub(pts3[i1], pts3[i0]), sub(pts3[i2], pts3[i0])));
    }
  }
  return total;
}

/**
 * Trim a sheet B-rep against an intersecting plane, B-rep (sheet or solid), or 3D curves.
 * Keeps selected regions and stitches them into a strictly valid sheet B-rep.
 */
export function trimSurfaceSheet(options: TrimSurfaceOptions): TrimSurfaceResult {
  const id = options.id ?? 'trim_surface';
  const keep: TrimKeepSide = options.keep ?? 'positive';
  if (!options.target.bodies.some(b => b.kind === 'sheet')) {
    throw new TrimExtendError('REFERENCE', 'trim surface target must be an open sheet B-rep');
  }
  const pts = options.target.vertices.map(v => v.point);
  const scaleSize = Math.max(10, geometryScaleMM(pts));
  const tol = options.tolerance ?? linearToleranceMM(scaleSize);
  const span = Math.max(50, scaleSize * 2.5);

  const targetEntries = brepToGFaces(options.target, 0, tol);
  if (!targetEntries.length) throw new TrimExtendError('REFERENCE', 'target sheet has no faces');

  let toolGFaces: GFace[] = [];
  if (options.tool.kind === 'plane') {
    const nLen = len(options.tool.normal);
    if (!(nLen > 1e-12)) throw new TrimExtendError('INPUT', 'trim plane normal cannot be zero');
    const n = scale(options.tool.normal, 1 / nLen);
    // Center plane patch near target bounds projection so plane fully crosses sheet.
    const center = targetEntries.reduce((acc, e) => add(acc, scale(add(e.face.min, e.face.max), 0.5)), [0, 0, 0] as Point);
    const avgC = scale(center, 1 / targetEntries.length);
    const projC = sub(avgC, scale(n, dot(sub(avgC, options.tool.origin), n)));
    const pGF = boundedPlaneGFace(`${id}_plane`, projC, n, span, 1);
    toolGFaces = [pGF];
    for (const te of targetEntries) intersectGFaces(te.face, pGF, tol, span);
  } else if (options.tool.kind === 'brep') {
    const toolEntries = brepToGFaces(options.tool.brep, 1, tol);
    if (!toolEntries.length) throw new TrimExtendError('REFERENCE', 'trim tool B-rep has no faces');
    toolGFaces = toolEntries.map(e => e.face);
    for (const te of targetEntries) for (const tf of toolGFaces) {
      intersectGFaces(te.face, tf, tol, span);
    }
  } else {
    if (!options.tool.curves.length) throw new TrimExtendError('INPUT', 'trim tool curve list cannot be empty');
    const curveTouchTol = Math.max(tol * 25, 1e-3 * scaleSize);
    for (const c of options.tool.curves) {
      const k3 = curve3FromBrepCurve(c, true);
      const [c0, c1] = curveDomain(c);
      const curvePts: Point[] = [];
      for (let k = 0; k <= 12; k++) {
        curvePts.push(evaluateCurve(c, c0 + ((c1 - c0) * k) / 12));
      }
      for (const te of targetEntries) {
        // Only cut target faces that the 3D curve actually touches/crosses (#3758).
        let minD = Infinity;
        for (const cp of curvePts) {
          const hit = closestPointAndNormalOnGFace(te.face, cp, tol);
          if (hit.dist < minD) minD = hit.dist;
          if (minD <= curveTouchTol) break;
        }
        if (minD <= curveTouchTol) {
          te.face.cuts.push(curve3ToSegment2(te.face, k3, tol));
        }
      }
    }
  }

  const cutCount = targetEntries.reduce((acc, e) => acc + e.face.cuts.length, 0);
  if (cutCount === 0) {
    throw new TrimExtendError('GEOMETRY', 'trim tool does not intersect any face of the target sheet');
  }

  const pieces = subdivideGFaces(targetEntries, tol);
  if (!pieces.length) {
    throw new TrimExtendError('GEOMETRY', 'trimming produced no valid surface regions');
  }

  const toolIsSolid = options.tool.kind === 'brep' && options.tool.brep.bodies.some(b => b.kind === 'solid');
  const toolSolidPieces = toolIsSolid ? subdivideGFaces(toolGFaces.map(face => ({ face, tool: 1 })), tol) : [];

  const isInsideToolSolid = (pt: Point): boolean => {
    if (!toolSolidPieces.length) return false;
    const dir = unit([0.371390676, 0.557086015, 0.742781353]);
    const hits: number[] = [];
    for (const p of toolSolidPieces) {
      const sample = (r: readonly CurveSegment2[]) => r.flatMap(s => Array.from({ length: s.kind === 'line' ? 1 : 8 }, (_, k) => segAtAny(s, k / (s.kind === 'line' ? 1 : 8))));
      let outer = sample(p.region.outer);
      let holes = p.region.holes.map(sample);
      let a2 = 0;
      for (let i = 0; i < outer.length; i++) {
        const q0 = outer[i], q1 = outer[(i + 1) % outer.length];
        a2 += q0[0] * q1[1] - q1[0] * q0[1];
      }
      if (a2 < 0) { outer = [...outer].reverse(); holes = holes.map(h => [...h].reverse()); }
      const pts3 = [...outer, ...holes.flat()].map(uv => to3(p.face, uv));
      for (const [i0, i1, i2] of triangulatePolygonWithHoles(outer, holes)) {
        const v0 = pts3[i0], v1 = pts3[i1], v2 = pts3[i2];
        const e1 = sub(v1, v0), e2 = sub(v2, v0), h = cross(dir, e2), det = dot(e1, h);
        if (Math.abs(det) < 1e-14) continue;
        const inv = 1 / det, s = sub(pt, v0), u = inv * dot(s, h);
        if (u < 0 || u > 1) continue;
        const q = cross(s, e1), v = inv * dot(dir, q);
        if (v < 0 || u + v > 1) continue;
        const t = inv * dot(e2, q);
        if (t > 1e-9) hits.push(t);
      }
    }
    hits.sort((a, b) => a - b);
    let c = 0;
    for (let i = 0; i < hits.length; i++) if (i === 0 || hits[i] - hits[i - 1] > 1e-7) c++;
    return (c & 1) === 1;
  };

  let keptPieces: SubdividedPiece[];
  if (keep === 'both') {
    keptPieces = pieces;
  } else if (typeof keep === 'object' && 'point' in keep) {
    // Keep the piece nearest to keep.point plus all pieces reachable across original uncut seams.
    let bestPi = 0;
    let bestD = Infinity;
    for (let pi = 0; pi < pieces.length; pi++) {
      const d = len(sub(pieces[pi].point3, keep.point));
      if (d < bestD) { bestD = d; bestPi = pi; }
    }
    const signHint = options.tool.kind === 'plane'
      ? Math.sign(dot(sub(pieces[bestPi].point3, options.tool.origin), options.tool.normal))
      : toolIsSolid
        ? (isInsideToolSolid(pieces[bestPi].point3) ? -1 : 1)
        : 0;
    if (options.tool.kind === 'plane' && signHint !== 0) {
      const n = options.tool.normal, o = options.tool.origin;
      keptPieces = pieces.filter(p => dot(sub(p.point3, o), n) * signHint > 0);
    } else if (toolIsSolid && signHint !== 0) {
      keptPieces = pieces.filter(p => (isInsideToolSolid(p.point3) ? -1 : 1) === signHint);
    } else {
      keptPieces = [pieces[bestPi]];
    }
  } else if (options.tool.kind === 'plane') {
    const n = unit(options.tool.normal), o = options.tool.origin;
    const wantPos = keep === 'positive' || keep === 'outside';
    keptPieces = pieces.filter(p => {
      const s = dot(sub(p.point3, o), n);
      return wantPos ? s >= 0 : s < 0;
    });
  } else if (toolIsSolid) {
    const wantOut = keep === 'outside' || keep === 'positive';
    keptPieces = pieces.filter(p => isInsideToolSolid(p.point3) !== wantOut);
  } else {
    // Tool is open sheet or curves: classify relative to nearest tool face local UV normal or curve loop/open side (#3758).
    const tool = options.tool;
    if (tool.kind === 'curves') {
      const loopTol = Math.max(tol * 25, 1e-3 * scaleSize);
      const isClosedCurveLoop = curvesFormClosedLoop(tool.curves, loopTol);
      if (isClosedCurveLoop) {
        const wantIn = keep === 'inside' || keep === 'negative';
        keptPieces = pieces.filter(p => {
          const uvs = tool.curves.map(c => curve3ToSegment2(p.face, curve3FromBrepCurve(c, true), tol));
          const loc = locateInRegion(regionInteriorPoint(p.region) ?? p.key, { outer: uvs, holes: [] }, tol);
          return wantIn ? loc === 'in' : loc === 'out';
        });
      } else {
        // Open cutting curve(s): classify each piece by signed side dot(p - q, N_face x T_curve) relative to closest curve point.
        const wantPos = keep === 'positive' || keep === 'outside';
        keptPieces = pieces.filter(p => {
          const nearest = closestPointAndTangentOnCurves(tool.curves, p.point3);
          const faceN = normalOut(p.face, p.point3);
          const sideVec = cross(faceN, nearest.tangent);
          const side = len(sideVec) > 1e-12 ? dot(sub(p.point3, nearest.point), sideVec) : 1;
          return wantPos ? side >= 0 : side < 0;
        });
      }
    } else {
      const wantPos = keep === 'positive' || keep === 'outside';
      keptPieces = pieces.filter(p => {
        const side = nearestToolFaceSignedSide(toolGFaces, p.point3, tol);
        return wantPos ? side >= 0 : side < 0;
      });
    }
  }

  if (!keptPieces.length) {
    throw new TrimExtendError('GEOMETRY', 'trimming left zero surface area on the kept side');
  }

  const brep = buildSheetBrepFromPieces(id, 'trim-surface', keptPieces, tol);
  normalizeBrepEdgeNames(brep);

  return {
    brep,
    report: {
      inputFaces: targetEntries.length,
      keptFaces: keptPieces.length,
      cutCount,
      surfaceArea: piecesSurfaceArea(keptPieces, tol),
    },
  };
}

function closestPointOnRegionBoundary2D(
  uv: readonly [number, number],
  outer: readonly CurveSegment2[],
): [number, number] {
  let best: [number, number] = [uv[0], uv[1]];
  let bestD2 = Infinity;
  for (const s of outer) {
    if (s.kind === 'line') {
      const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1];
      const l2 = dx * dx + dy * dy;
      const t = l2 > 1e-24 ? Math.max(0, Math.min(1, ((uv[0] - s.a[0]) * dx + (uv[1] - s.a[1]) * dy) / l2)) : 0;
      const qx = s.a[0] + dx * t, qy = s.a[1] + dy * t;
      const d2 = (uv[0] - qx) ** 2 + (uv[1] - qy) ** 2;
      if (d2 < bestD2) { bestD2 = d2; best = [qx, qy]; }
    } else {
      const steps = 16;
      for (let k = 0; k <= steps; k++) {
        const q = segAtAny(s, k / steps);
        const d2 = (uv[0] - q[0]) ** 2 + (uv[1] - q[1]) ** 2;
        if (d2 < bestD2) { bestD2 = d2; best = [q[0], q[1]]; }
      }
    }
  }
  return best;
}

/** Find closest point on finite GFace patch and exact local outward normal at that UV (#3758). */
function closestPointAndNormalOnGFace(
  f: GFace,
  pt: Point,
  tol: number,
): { point: Point; normal: Point; dist: number } {
  if (f.surf.kind === 'nurbs') {
    const proj = closestSurfacePointUV(f.surf.S, pt);
    const uvScaled: [number, number] = [proj.u * f.surf.ku, proj.v * f.surf.kv];
    let rawU = proj.u, rawV = proj.v;
    let q = to3(f, uvScaled);
    if (f.region.outer.length > 0 && locateInRegion(uvScaled, f.region, tol) === 'out') {
      const clamped = closestPointOnRegionBoundary2D(uvScaled, f.region.outer);
      rawU = clamped[0] / f.surf.ku;
      rawV = clamped[1] / f.surf.kv;
      q = to3(f, clamped);
    }
    const faceSense: 'forward' | 'reversed' = (f.surf.sense * f.out) >= 0 ? 'forward' : 'reversed';
    const n = surfaceFrameAt(f.surf.S, rawU, rawV, faceSense).normal;
    return { point: q, normal: n, dist: len(sub(pt, q)) };
  }
  const uv = nurbsNearestOrTo2(f, pt);
  const clampedUV = f.region.outer.length > 0 && locateInRegion(uv, f.region, tol) === 'out'
    ? closestPointOnRegionBoundary2D(uv, f.region.outer)
    : uv;
  const q = to3(f, clampedUV);
  const n = normalOut(f, q);
  return { point: q, normal: n, dist: len(sub(pt, q)) };
}

/** Classify `pt` against the nearest finite face across all open-sheet `toolGFaces` using exact local UV normal. */
function nearestToolFaceSignedSide(toolGFaces: readonly GFace[], pt: Point, tol: number): number {
  let best = closestPointAndNormalOnGFace(toolGFaces[0], pt, tol);
  for (let i = 1; i < toolGFaces.length; i++) {
    const cand = closestPointAndNormalOnGFace(toolGFaces[i], pt, tol);
    if (cand.dist < best.dist) best = cand;
  }
  return dot(sub(pt, best.point), best.normal);
}

/** Detect whether a set of 3D trim curves forms a closed loop (no open degree-1 endpoints). */
function curvesFormClosedLoop(curves: readonly Curve[], linkTol: number): boolean {
  if (!curves.length) return false;
  const ends: Point[] = [];
  for (const c of curves) {
    const [t0, t1] = curveDomain(c);
    ends.push(evaluateCurve(c, t0), evaluateCurve(c, t1));
  }
  if (curves.length === 1) {
    return len(sub(ends[0], ends[1])) <= linkTol;
  }
  // Every curve endpoint must match at least one other endpoint within linkTol (even degree >= 2).
  for (let i = 0; i < ends.length; i++) {
    let matches = 0;
    for (let j = 0; j < ends.length; j++) {
      if (i !== j && len(sub(ends[i], ends[j])) <= linkTol) matches++;
    }
    if (matches === 0) return false;
  }
  return true;
}

/** Find closest point and unit tangent on a set of 3D curves for open-curve signed trim classification. */
function closestPointAndTangentOnCurves(
  curves: readonly Curve[],
  pt: Point,
): { point: Point; tangent: Point; dist: number } {
  let bestC = curves[0];
  let bestT = curveDomain(curves[0])[0];
  let bestD = Infinity;
  const samples = 32;
  for (const c of curves) {
    const [t0, t1] = curveDomain(c);
    for (let k = 0; k <= samples; k++) {
      const t = t0 + ((t1 - t0) * k) / samples;
      const d = len(sub(pt, evaluateCurve(c, t)));
      if (d < bestD) { bestD = d; bestC = c; bestT = t; }
    }
  }
  // Local ternary refinement around bestT for accurate curve point & tangent.
  const [t0, t1] = curveDomain(bestC);
  let lo = Math.max(t0, bestT - (t1 - t0) / samples);
  let hi = Math.min(t1, bestT + (t1 - t0) / samples);
  for (let it = 0; it < 20; it++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    const d1 = len(sub(pt, evaluateCurve(bestC, m1)));
    const d2 = len(sub(pt, evaluateCurve(bestC, m2)));
    if (d1 < d2) hi = m2;
    else lo = m1;
  }
  const tFinal = 0.5 * (lo + hi);
  const q = evaluateCurve(bestC, tFinal);
  const T = curveTangentAt(bestC, tFinal);
  return { point: q, tangent: T, dist: len(sub(pt, q)) };
}

function nurbsNearestOrTo2(f: GFace, pt: Point): [number, number] {
  if (f.surf.kind === 'nurbs') {
    const { u, v } = closestSurfacePointUV(f.surf.S, pt);
    return [u * f.surf.ku, v * f.surf.kv];
  }
  if (f.surf.kind === 'plane') {
    const d = sub(pt, f.surf.o);
    return [dot(d, f.surf.e1), dot(d, f.surf.e2)];
  }
  const s = f.surf;
  const d = sub(pt, s.c);
  const th = Math.atan2(dot(d, s.e2), dot(d, s.e1));
  return [s.s * s.r * th, dot(d, s.a)];
}

// Keep unused helpers cleanly referenced if needed
export { curveEvaluator, curve3Point } from '../brep/freeform-surface-utils.js';
