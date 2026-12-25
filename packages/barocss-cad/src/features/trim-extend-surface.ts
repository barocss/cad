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
  boundedPlaneGFace, brepToGFaces, buildSheetBrepFromPieces, closestPointOnCurve, closestSurfacePointUV,
  curve3FromBrepCurve, curve3ToSegment2, curveTangentAt, fitCompanionCurveInRationalBasis,
  intersectGFaces, normalizeBrepEdgeNames, partitionSheetShells, projectCurve3CutsToGFace, subdivideGFaces, surfaceFrameAt,
  type BrepEdgeInput, type BrepVertexInput,
  type GFace, type SubdividedPiece,
} from '../brep/freeform-surface-utils.js';
import { locateInRegion, regionArea, regionInteriorPoint, segAt as segAtAny, segEnd, segStart, type CurveSegment2 } from '../brep/curved-arrangement.js';
import { tessellateBrep } from '../brep/brep-tessellate.js';
import { brepSurfaceArea } from '../brep/solid-mass.js';
import type { Curve, Point, Surface } from '../types.js';
import { normalOut, to2, to3 } from '../brep/analytic-surface.js';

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
    if (!brep.faces.length) throw new TrimExtendError('REFERENCE', 'sheet has no faces');
    const isU = side[0] === 'u', isMin = side.endsWith('min');
    const openEdges: { edgeId: string; face: BrepFace; coedgeSense: 'forward' | 'reversed'; c0: number; cMid: number; c1: number; isIso: boolean; domTarget: number; domTol: number }[] = [];
    for (const [edgeId, uses] of usesByEdge) {
      if (uses.length !== 1) continue;
      const e = edgeById.get(edgeId);
      if (!e) continue;
      const ownFace = uses[0].face;
      const ownSurf = surfaceOfFace(ownFace, 'extend surface');
      const dom = surfaceDomain(ownSurf);
      const domSpan = isU ? dom.u : dom.v;
      const domTarget = isMin ? domSpan[0] : domSpan[1];
      const domTol = 1e-3 * Math.max(1e-6, domSpan[1] - domSpan[0]);
      const coordOf = (p: Point) => { const uv = closestSurfacePointUV(ownSurf, p); return isU ? uv.u : uv.v; };
      const [t0, t1] = curveDomain(e.curve);
      const c0 = coordOf(evaluateCurve(e.curve, t0)), cMid = coordOf(evaluateCurve(e.curve, (t0 + t1) * 0.5)), c1 = coordOf(evaluateCurve(e.curve, t1));
      const isIso = Math.abs(c0 - c1) <= domTol * 5 && Math.abs(cMid - c0) <= domTol * 5;
      openEdges.push({ edgeId, face: ownFace, coedgeSense: uses[0].sense, c0, cMid, c1, isIso, domTarget, domTol });
      if (isIso && Math.abs(cMid - domTarget) <= domTol) {
        out.push({ edgeId, face: ownFace, coedgeSense: uses[0].sense });
      }
    }
    if (!out.length && openEdges.length) {
      const isoEdges = openEdges.filter(oe => oe.isIso);
      const pool = isoEdges.length ? isoEdges : openEdges;
      let lo = Infinity, hi = -Infinity;
      for (const oe of pool) { lo = Math.min(lo, oe.c0, oe.cMid, oe.c1); hi = Math.max(hi, oe.c0, oe.cMid, oe.c1); }
      const target = isMin ? lo : hi, eTol = 1e-3 * Math.max(1e-6, hi - lo);
      for (const oe of pool) {
        if (Math.abs(oe.c0 - target) <= eTol && Math.abs(oe.cMid - target) <= eTol && Math.abs(oe.c1 - target) <= eTol) {
          out.push({ edgeId: oe.edgeId, face: oe.face, coedgeSense: oe.coedgeSense });
        }
      }
      if (!out.length) {
        for (const oe of pool) {
          if (Math.abs(oe.cMid - target) <= eTol) out.push({ edgeId: oe.edgeId, face: oe.face, coedgeSense: oe.coedgeSense });
        }
      }
    }
    if (!out.length) throw new TrimExtendError('SELECTION', `no open boundary edge lies on ${side}`);
    return out;
  }

  throw new TrimExtendError('INPUT', 'extend surface requires boundary `edges` or `side`');
}

/** Precompute normalized cumulative chord-length fractions along `curve` so corner miter offsets blend without NURBS overshoot (#4609). */
function buildCurveArcFractionTable(curve: Curve, samples = 64): Float64Array {
  const [t0, t1] = curveDomain(curve);
  const table = new Float64Array(samples + 1);
  let prev = evaluateCurve(curve, t0);
  let total = 0;
  for (let k = 1; k <= samples; k++) {
    const pt = evaluateCurve(curve, t0 + ((t1 - t0) * k) / samples);
    total += Math.hypot(pt[0] - prev[0], pt[1] - prev[1], pt[2] - prev[2]);
    table[k] = total;
    prev = pt;
  }
  if (total > 1e-12) {
    for (let k = 1; k <= samples; k++) table[k] /= total;
    table[samples] = 1;
  } else {
    for (let k = 1; k <= samples; k++) table[k] = k / samples;
  }
  return table;
}

function evalArcFraction(table: Float64Array, uNorm: number): number {
  if (uNorm <= 0) return 0;
  if (uNorm >= 1) return 1;
  const scaled = uNorm * (table.length - 1);
  const idx = Math.min(table.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  return table[idx] + (table[idx + 1] - table[idx]) * frac;
}

function lerpVec3(a: Point, b: Point, t: number): Point {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Extend open sheet boundary edges linearly (tangent) or naturally (curvature-preserving G2 osculating). */
export function extendSurfaceSheet(options: ExtendSurfaceOptions): ExtendSurfaceResult {
  const baseId = options.id ?? 'extend_surface';
  // Ensure newly created vertex/edge/face/surface/shell IDs and face names never collide
  // with existing IDs on chained extendSurfaceSheet calls (#4407).
  const existingIds = new Set<string>();
  for (const v of options.brep.vertices) existingIds.add(v.id);
  for (const e of options.brep.edges) existingIds.add(e.id);
  for (const f of options.brep.faces) {
    existingIds.add(f.id);
    if (f.name) existingIds.add(f.name);
    if (f.surface && 'id' in f.surface && typeof f.surface.id === 'string') existingIds.add(f.surface.id);
  }
  for (const s of options.brep.shells) existingIds.add(s.id);
  for (const b of options.brep.bodies) existingIds.add(b.id);
  const prefixCollides = (cand: string): boolean => {
    const pUnder = `${cand}_`;
    const pDot = `${cand}.`;
    for (const eid of existingIds) {
      if (eid === cand || eid.startsWith(pUnder) || eid.startsWith(pDot)) return true;
    }
    return false;
  };
  let id = baseId;
  if (prefixCollides(id)) {
    let suffix = 2;
    while (prefixCollides(`${baseId}_${suffix}`)) suffix++;
    id = `${baseId}_${suffix}`;
  }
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
  const origSurfs = options.brep.faces.map(f => surfaceOfFace(f, 'extend surface'));
  const trajectoryAt = (prep: ExtPrep, uNorm: number): { q0: Point; q1: Point; q2: Point; phi: number; normal: Point } => {
    const { p0, outDir, normal, kappaN } = prep.sampleAt(uNorm);
    const absK = Math.abs(kappaN);
    maxCurvatureKappa = Math.max(maxCurvatureKappa, absK);
    if (mode === 'linear' || absK * distance <= 1e-5) {
      const q2 = add(p0, scale(outDir, distance));
      return { q0: p0, q1: scale(add(p0, q2), 0.5), q2, phi: 0, normal };
    }
    const rawPhi = absK * distance;
    const R = 1 / absK;
    const dirN = kappaN >= 0 ? normal : scale(normal, -1);
    if (rawPhi >= Math.PI * 1.95) {
      const maxSafe = +((Math.PI * 1.9) * R).toFixed(2);
      throw new TrimExtendError(
        'PARAMETER',
        `natural extend distance (${distance} mm) exceeds 360° curvature self-intersection limit for radius ${R.toFixed(2)} mm (max safe distance <= ${maxSafe} mm)`,
      );
    }
    // Check whether the osculating arc collides with the existing sheet (self-intersection past 360° closure).
    const checkSamples = Math.min(24, Math.max(8, Math.ceil(rawPhi / 0.15)));
    const hitTol = Math.max(tol * 25, Math.min(0.1, 0.015 * R));
    for (let s = 2; s <= checkSamples; s++) {
      const th = (rawPhi * s) / checkSamples;
      if (th < 0.25) continue;
      const pt = add(add(p0, scale(outDir, R * Math.sin(th))), scale(dirN, R * (1 - Math.cos(th))));
      for (const os of origSurfs) {
        if (closestSurfacePointUV(os, pt).dist <= hitTol) {
          const maxSafe = +(Math.max(0.1, ((rawPhi * (s - 1)) / checkSamples) * R)).toFixed(2);
          throw new TrimExtendError(
            'PARAMETER',
            `natural extend distance (${distance} mm) self-intersects the existing sheet (max safe distance <= ${maxSafe} mm)`,
          );
        }
      }
    }
    if (rawPhi >= Math.PI * 0.92) {
      const maxSafe = +((Math.PI * 0.9) * R).toFixed(2);
      throw new TrimExtendError(
        'PARAMETER',
        `natural extend sweep (${((rawPhi * 180) / Math.PI).toFixed(1)}°) exceeds single-span safe limit (max safe distance <= ${maxSafe} mm)`,
      );
    }
    const phi = rawPhi;
    const q1 = add(p0, scale(outDir, R * Math.tan(phi * 0.5)));
    const q2 = add(
      add(p0, scale(outDir, R * Math.sin(phi))),
      scale(dirN, R * (1 - Math.cos(phi))),
    );
    return { q0: p0, q1, q2, phi, normal };
  };

  // Miter corner endpoints shared by two adjacent selected open edges!
  const endTipSum = new Map<string, Point[]>();
  const endTipMid = new Map<string, Point[]>();
  const endPhiSum = new Map<string, number[]>();
  const endNormSum = new Map<string, Point[]>();
  const endInfo = preps.map(prep => {
    const tr0 = trajectoryAt(prep, 0);
    const tr1 = trajectoryAt(prep, 1);
    const addCorner = (vid: string, tr: typeof tr0) => {
      const a = endTipSum.get(vid); if (a) a.push(tr.q2); else endTipSum.set(vid, [tr.q2]);
      const m = endTipMid.get(vid); if (m) m.push(tr.q1); else endTipMid.set(vid, [tr.q1]);
      const p = endPhiSum.get(vid); if (p) p.push(tr.phi); else endPhiSum.set(vid, [tr.phi]);
      const n = endNormSum.get(vid); if (n) n.push(tr.normal); else endNormSum.set(vid, [tr.normal]);
    };
    addCorner(prep.vStartId, tr0);
    addCorner(prep.vEndId, tr1);
    return { tr0, tr1 };
  });

  const sharedOuterVert = new Map<string, { id: string; point: Point; mid: Point; phi: number }>();
  for (const [vid, pts] of endTipSum) {
    const baseP = vertById.get(vid)!.point;
    const mids = endTipMid.get(vid)!;
    const phis = endPhiSum.get(vid)!;
    const norms = endNormSum.get(vid)!;
    let tipP: Point = pts[0];
    let midP: Point = mids[0];
    const phiAvg = phis.reduce((a, b) => a + b, 0) / phis.length;
    if (pts.length > 1) {
      const d0 = unit(sub(pts[0], baseP)), d1 = unit(sub(pts[1], baseP));
      const dotD = dot(d0, d1);
      const rawLine = cross(norms[0], norms[1]);
      const lineLen = len(rawLine);
      // 3D non-coplanar corner: intersect the two adjacent faces' tangent planes along their exact
      // crease line v = unit(n0 × n1) so the mitered corner stays on BOTH tangent planes (#4590).
      let mitered3D = false;
      if (lineLen > 1e-4 && dotD > -0.7) {
        let v = scale(rawLine, 1 / lineLen);
        if (dot(v, add(d0, d1)) < 0) v = scale(v, -1);
        const c0 = dot(v, d0), c1 = dot(v, d1);
        if (c0 > 0.2 && c1 > 0.2) {
          const l0 = len(sub(pts[0], baseP)) / c0;
          const l1 = len(sub(pts[1], baseP)) / c1;
          tipP = add(baseP, scale(v, 0.5 * (l0 + l1)));
          if (phiAvg === 0) {
            midP = scale(add(baseP, tipP), 0.5);
          } else {
            const md0 = unit(sub(mids[0], baseP)), md1 = unit(sub(mids[1], baseP));
            const mc0 = dot(v, md0), mc1 = dot(v, md1);
            if (mc0 > 0.2 && mc1 > 0.2) {
              const ml0 = len(sub(mids[0], baseP)) / mc0;
              const ml1 = len(sub(mids[1], baseP)) / mc1;
              midP = add(baseP, scale(v, 0.5 * (ml0 + ml1)));
            } else {
              midP = scale(add(mids[0], mids[1]), 0.5);
            }
          }
          mitered3D = true;
        }
      }
      if (!mitered3D) {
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
      (!useCurvedQuad || outerPhi <= 1e-5) ? 1 : Math.max(0.1, Math.cos(outerPhi * 0.5));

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

    const arcTable = buildCurveArcFractionTable(baseC);
    const deltaQ2Start = sub(cStart.point, endInfo[pi].tr0.q2);
    const deltaQ2End = sub(cEnd.point, endInfo[pi].tr1.q2);
    const q2Cps = fitCompanionCurveInRationalBasis(
      baseC,
      uNorm => add(trajectoryAt(prep, uNorm).q2, lerpVec3(deltaQ2Start, deltaQ2End, evalArcFraction(arcTable, uNorm))),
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
      const deltaQ1Start = sub(startMidPt, endInfo[pi].tr0.q1);
      const deltaQ1End = sub(endMidPt, endInfo[pi].tr1.q1);
      const q1Cps = fitCompanionCurveInRationalBasis(
        baseC,
        uNorm => add(trajectoryAt(prep, uNorm).q1, lerpVec3(deltaQ1Start, deltaQ1End, evalArcFraction(arcTable, uNorm))),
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
        return localPhi <= 1e-5 ? 1 : Math.max(0.1, Math.cos(localPhi * 0.5));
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
    bodies: [{ id: `${id}_sheet`, kind: 'sheet', shells: partitionSheetShells(faces, id) }],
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

/** Exact Van Oosterom–Strackee solid-angle winding number test against a closed tessellated solid mesh (#4495). */
function isPointInsideClosedMesh(pt: Point, positions: ArrayLike<number>, indices: ArrayLike<number>): boolean {
  const px = pt[0], py = pt[1], pz = pt[2];
  let totalSolidAngle = 0;
  const triCount = Math.floor(indices.length / 3);
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[3 * t] * 3;
    const i1 = indices[3 * t + 1] * 3;
    const i2 = indices[3 * t + 2] * 3;
    const ax = positions[i0] - px, ay = positions[i0 + 1] - py, az = positions[i0 + 2] - pz;
    const bx = positions[i1] - px, by = positions[i1 + 1] - py, bz = positions[i1 + 2] - pz;
    const cx = positions[i2] - px, cy = positions[i2 + 1] - py, cz = positions[i2 + 2] - pz;
    const la = Math.hypot(ax, ay, az);
    const lb = Math.hypot(bx, by, bz);
    const lc = Math.hypot(cx, cy, cz);
    if (la < 1e-12 || lb < 1e-12 || lc < 1e-12) continue;
    const det = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    const denom = la * lb * lc + (ax * bx + ay * by + az * bz) * lc + (bx * cx + by * cy + bz * cz) * la + (cx * ax + cy * ay + cz * az) * lb;
    totalSolidAngle += 2 * Math.atan2(det, denom);
  }
  return Math.abs(totalSolidAngle) > 2 * Math.PI;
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
  const curveTouchedFaces = new Set<GFace>();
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
          const beforeCuts = te.face.cuts.length;
          te.face.cuts.push(...projectCurve3CutsToGFace(te.face, k3, tol));
          if (te.face.cuts.length > beforeCuts) {
            curveTouchedFaces.add(te.face);
          }
        }
      }
    }
  }

  const cutCount = targetEntries.reduce((acc, e) => acc + e.face.cuts.length, 0);
  if (cutCount === 0) {
    let straddlesSeam = false;
    if (options.tool.kind === 'plane') {
      const n = unit(options.tool.normal), o = options.tool.origin;
      let hasPos = false, hasNeg = false;
      for (const te of targetEntries) {
        const ip = regionInteriorPoint(te.face.region);
        const pt = ip ? to3(te.face, ip) : scale(add(te.face.min, te.face.max), 0.5);
        const s = dot(sub(pt, o), n);
        if (s > tol) hasPos = true;
        else if (s < -tol) hasNeg = true;
      }
      straddlesSeam = hasPos && hasNeg;
    }
    if (!straddlesSeam) {
      throw new TrimExtendError('GEOMETRY', 'trim tool does not intersect any face of the target sheet');
    }
  }

  const rawPieces = subdivideGFaces(targetEntries, tol);
  if (!rawPieces.length) {
    throw new TrimExtendError('GEOMETRY', 'trimming produced no valid surface regions');
  }
  // Collapse microscopic corner overshoot hairpins and detours (~1e-6 mm from independent
  // box-wall intersection traces on freeform NURBS sheets) before checking for macroscopic
  // dangling partial cuts (#4576, #4406).
  const snap = Math.max(tol * 20, 1e-4);
  const microSpur3Tol = Math.max(tol * 50, 1e-3);
  const segSpan3Of = (face: GFace, seg: CurveSegment2): number => {
    const p0 = to3(face, segStart(seg));
    const p1 = to3(face, segEnd(seg));
    const pm = to3(face, segAtAny(seg, 0.5));
    return Math.max(len(sub(p1, p0)), len(sub(pm, p0)), len(sub(p1, pm)));
  };
  const ringDiam3Of = (face: GFace, ring: readonly CurveSegment2[]): number => {
    if (!ring.length) return 0;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const seg of ring) {
      for (const uv of [segStart(seg), segAtAny(seg, 0.5), segEnd(seg)]) {
        const p = to3(face, uv);
        if (p[0] < minX) minX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[2] < minZ) minZ = p[2];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] > maxY) maxY = p[1];
        if (p[2] > maxZ) maxZ = p[2];
      }
    }
    return Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
  };
  const pruneMicroCornerDetours = (face: GFace, ring: readonly CurveSegment2[]): CurveSegment2[] => {
    let out = [...ring];
    // 1. Remove any maximal contiguous run of microscopic corner-overshoot segments whose
    //    preceding and following macroscopic segments already meet within microSpur3Tol in 3D.
    if (out.length >= 4) {
      const spans = out.map(seg => segSpan3Of(face, seg));
      const macroIdx: number[] = [];
      for (let i = 0; i < spans.length; i++) {
        if (spans[i] > microSpur3Tol) macroIdx.push(i);
      }
      if (macroIdx.length >= 2 && macroIdx.length < out.length) {
        const cleaned: CurveSegment2[] = [];
        for (let k = 0; k < macroIdx.length; k++) {
          const cur = macroIdx[k];
          const nxt = macroIdx[(k + 1) % macroIdx.length];
          cleaned.push(out[cur]);
          const runIndices: number[] = [];
          let idx = (cur + 1) % out.length;
          while (idx !== nxt) {
            runIndices.push(idx);
            idx = (idx + 1) % out.length;
          }
          if (runIndices.length > 0) {
            const pEnd = to3(face, segEnd(out[cur]));
            const pNext = to3(face, segStart(out[nxt]));
            if (len(sub(pNext, pEnd)) > microSpur3Tol) {
              for (const ri of runIndices) cleaned.push(out[ri]);
            }
          }
        }
        out = cleaned;
      }
    }
    // 2. Also collapse any remaining adjacent exact retracing micro-hairpin pair.
    let changed = true;
    while (changed && out.length >= 4) {
      changed = false;
      const n = out.length;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const a = out[i], b = out[j];
        const a0 = segStart(a), a1 = segEnd(a), am = segAtAny(a, 0.5);
        const b0 = segStart(b), b1 = segEnd(b), bm = segAtAny(b, 0.5);
        if (
          Math.hypot(a0[0] - b1[0], a0[1] - b1[1]) <= snap
          && Math.hypot(a1[0] - b0[0], a1[1] - b0[1]) <= snap
          && Math.hypot(am[0] - bm[0], am[1] - bm[1]) <= snap
          && segSpan3Of(face, a) <= microSpur3Tol
        ) {
          if (j > i) {
            out.splice(i, 2);
          } else {
            out.pop();
            out.shift();
          }
          changed = true;
          break;
        }
      }
    }
    return out;
  };

  const pieces: SubdividedPiece[] = rawPieces.map(p => {
    const hasMacroDivision = rawPieces.length > 1
      || p.region.holes.some(h => ringDiam3Of(p.face, h) > microSpur3Tol * 10);
    const filteredHoles = hasMacroDivision
      ? p.region.holes.filter(h => ringDiam3Of(p.face, h) > microSpur3Tol)
      : p.region.holes;
    return {
      ...p,
      region: {
        outer: pruneMicroCornerDetours(p.face, p.region.outer),
        holes: filteredHoles.map(h => pruneMicroCornerDetours(p.face, h)),
      },
    };
  });

  // Detect dangling partial intersection cuts that form 0-area slit holes or self-retracing spurs
  // without completely dividing a face, throwing a structured TrimExtendError instead of leaking
  // self-touching slit loops into strict B-Rep validation (#4406).
  const ringHasSelfRetracingSpur = (ring: readonly CurveSegment2[]): boolean => {
    for (let i = 0; i < ring.length; i++) {
      const a0 = segStart(ring[i]), a1 = segEnd(ring[i]), am = segAtAny(ring[i], 0.5);
      for (let j = i + 1; j < ring.length; j++) {
        const b0 = segStart(ring[j]), b1 = segEnd(ring[j]);
        if (Math.hypot(a0[0] - b1[0], a0[1] - b1[1]) <= snap && Math.hypot(a1[0] - b0[0], a1[1] - b0[1]) <= snap) {
          const bm = segAtAny(ring[j], 0.5);
          if (Math.hypot(am[0] - bm[0], am[1] - bm[1]) <= snap) return true;
        }
      }
    }
    return false;
  };
  for (const p of pieces) {
    if (ringHasSelfRetracingSpur(p.region.outer)) {
      throw new TrimExtendError('GEOMETRY', 'trim tool intersection does not completely divide the target sheet (dangling partial cut)');
    }
    for (const h of p.region.holes) {
      if (Math.abs(regionArea({ outer: h, holes: [] })) <= tol * tol * 16 || ringHasSelfRetracingSpur(h)) {
        throw new TrimExtendError('GEOMETRY', 'trim tool intersection does not completely divide the target sheet (dangling partial cut)');
      }
    }
  }

  const toolIsSolid = options.tool.kind === 'brep' && options.tool.brep.bodies.some(b => b.kind === 'solid');
  const toolSolidMesh = toolIsSolid && options.tool.kind === 'brep'
    ? tessellateBrep(options.tool.brep, { segmentsPerQuarter: 16 })
    : null;

  const isInsideToolSolid = (pt: Point): boolean => {
    if (!toolSolidMesh) return false;
    return isPointInsideClosedMesh(pt, toolSolidMesh.positions, toolSolidMesh.indices);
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
      // Open sheet or 3D curve tool (#5274): collect the connected component of pieces
      // reachable from bestPi across shared uncut seams between distinct original faces.
      const seamTol = Math.max(tol * 25, 1e-3 * scaleSize, 1e-3);
      type Edge3Sample = { p0: Point; pm: Point; p1: Point; span: number };
      const pieceEdges: Edge3Sample[][] = pieces.map(p => {
        const out: Edge3Sample[] = [];
        const rings = [p.region.outer, ...p.region.holes];
        for (const ring of rings) {
          for (const seg of ring) {
            const p0 = to3(p.face, segStart(seg));
            const pm = to3(p.face, segAtAny(seg, 0.5));
            const p1 = to3(p.face, segEnd(seg));
            const span = Math.max(len(sub(p1, p0)), len(sub(pm, p0)), len(sub(p1, pm)));
            if (span > seamTol) out.push({ p0, pm, p1, span });
          }
        }
        return out;
      });
      const edgesShareSeam = (a: Edge3Sample, b: Edge3Sample): boolean => {
        if (
          len(sub(a.pm, b.pm)) <= seamTol
          && (
            (len(sub(a.p0, b.p0)) <= seamTol && len(sub(a.p1, b.p1)) <= seamTol)
            || (len(sub(a.p0, b.p1)) <= seamTol && len(sub(a.p1, b.p0)) <= seamTol)
          )
        ) {
          return true;
        }
        // Handle partial collinear overlap when one face's seam edge was subdivided by a T-junction.
        const da = sub(a.p1, a.p0), la = len(da);
        const db = sub(b.p1, b.p0), lb = len(db);
        if (la <= seamTol || lb <= seamTol) return false;
        const ua = scale(da, 1 / la), ub = scale(db, 1 / lb);
        if (Math.abs(dot(ua, ub)) < 0.995) return false;
        const distToLineA = (pt: Point): number => {
          const v = sub(pt, a.p0);
          const proj = dot(v, ua);
          return len(sub(v, scale(ua, proj)));
        };
        if (distToLineA(b.p0) > seamTol || distToLineA(b.p1) > seamTol || distToLineA(b.pm) > seamTol) return false;
        const tB0 = dot(sub(b.p0, a.p0), ua);
        const tB1 = dot(sub(b.p1, a.p0), ua);
        const overlap = Math.min(la, Math.max(tB0, tB1)) - Math.max(0, Math.min(tB0, tB1));
        return overlap > seamTol;
      };
      const visited = new Set<number>([bestPi]);
      const queue: number[] = [bestPi];
      for (let head = 0; head < queue.length; head++) {
        const cur = queue[head];
        const curFace = pieces[cur].face;
        const curEdges = pieceEdges[cur];
        for (let nxt = 0; nxt < pieces.length; nxt++) {
          if (visited.has(nxt) || pieces[nxt].face === curFace) continue;
          const nxtEdges = pieceEdges[nxt];
          let connected = false;
          for (const ea of curEdges) {
            for (const eb of nxtEdges) {
              if (edgesShareSeam(ea, eb)) {
                connected = true;
                break;
              }
            }
            if (connected) break;
          }
          if (connected) {
            visited.add(nxt);
            queue.push(nxt);
          }
        }
      }
      keptPieces = pieces.filter((_, idx) => visited.has(idx));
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
          if (!curveTouchedFaces.has(p.face)) {
            // Uncut faces not contacted by the closed cutting curve loop are strictly outside (#5274).
            return !wantIn;
          }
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
      surfaceArea: brepSurfaceArea(brep),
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
  const uv = to2(f, pt);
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
  let best = { ...closestPointOnCurve(curves[0], pt, 32), curve: curves[0] };
  for (let i = 1; i < curves.length; i++) {
    const cand = closestPointOnCurve(curves[i], pt, 32);
    if (cand.dist < best.dist) best = { ...cand, curve: curves[i] };
  }
  return { point: best.point, tangent: curveTangentAt(best.curve, best.t), dist: best.dist };
}

// Keep unused helpers cleanly referenced if needed
export { curveEvaluator, curve3Point } from '../brep/freeform-surface-utils.js';
