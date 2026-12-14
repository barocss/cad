// Ruled Surface (layer 3 feature):
// Sweeps straight rulings of a given length and draft angle from an open or closed edge chain
// along reference surface normals, tangent planes, or a fixed pull direction, yielding a valid
// strict sheet B-rep with clean corner mitering and exact base boundary reproduction.
import { KernelError } from '../core/barocss-error.js';
import {
  curveDomain, evaluateCurve, evaluateSurface, validateCurve, validateSurface,
} from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import {
  buildBrep, checkBrep, lineCurve, nurbsOf as surfaceOfFace,
  type Brep, type BrepFace, type BrepFaceInput,
} from '../brep/brep-core.js';
import { curveReversed } from '../nurbs/curves/curve-segment.js';
import {
  closestSurfacePointUV, curveTangentAt, fitBestPlane, fitCompanionCurveInRationalBasis, normalizeBrepEdgeNames,
  surfaceFrameAt, type BrepBodyInput, type BrepEdgeInput, type BrepVertexInput,
} from '../brep/freeform-surface-utils.js';
import type { Curve, Point, Surface } from '../types.js';

export type RuledDirectionMode = 'normal' | 'tangent' | 'direction';

export interface RuledChainInput {
  readonly body?: string;
  readonly brep: Brep;
  readonly edges: readonly string[];
  readonly referenceFace?: string;
}

export interface RuledSurfaceOptions {
  readonly id?: string;
  readonly chain?: RuledChainInput;
  readonly curves?: readonly Curve[];
  readonly referenceNormal?: Point;
  readonly directionMode?: RuledDirectionMode;
  readonly length: number;
  readonly draftAngle?: number;
  readonly direction?: Point;
  readonly flip?: boolean;
  readonly cornerMode?: 'miter' | 'split';
  readonly tolerance?: number;
}

export interface RuledSurfaceReport {
  readonly faceCount: number;
  readonly edgeCount: number;
  readonly closedLoop: boolean;
  readonly directionMode: RuledDirectionMode;
  readonly length: number;
  readonly draftAngle: number;
  readonly miteredCorners: number;
  readonly maxBoundaryGap: number;
}

export interface RuledSurfaceResult {
  readonly brep: Brep;
  readonly report: RuledSurfaceReport;
}

export class RuledSurfaceError extends KernelError {
  constructor(readonly refusal: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'GEOMETRY', detail: string) {
    super(`ruled surface: ${detail}`, { code: refusal });
    this.name = 'RuledSurfaceError';
  }
}

interface ChainSeg {
  readonly curve: Curve; // oriented start -> end along chain
  readonly pStart: Point;
  readonly pEnd: Point;
  readonly adjFace?: { readonly face: BrepFace; readonly surface: Surface; readonly coedgeForward: boolean };
}

/** Order selected edges/curves into one continuous open chain or closed loop. */
function buildOrderedChain(opts: RuledSurfaceOptions, tol: number): { segs: ChainSeg[]; closed: boolean; chainNormal: Point } {
  const rawSegs: { curve: Curve; p0: Point; p1: Point; faceOpts: { face: BrepFace; surface: Surface; edgeForward: boolean }[] }[] = [];

  if (opts.chain) {
    const { brep, edges: requested, referenceFace } = opts.chain;
    if (!requested.length) throw new RuledSurfaceError('INPUT', 'select at least one edge for ruled surface');
    const seenEdgeIds = new Set<string>();
    const loopById = new Map(brep.loops.map(l => [l.id, l]));
    const ceById = new Map(brep.coedges.map(c => [c.id, c]));
    const faceUsesByEdge = new Map<string, { face: BrepFace; surface: Surface; edgeForward: boolean }[]>();
    for (const face of brep.faces) {
      const surf = surfaceOfFace(face, 'ruled surface');
      for (const lid of face.loops) {
        const loop = loopById.get(lid);
        if (!loop) continue;
        for (const cid of loop.coedges) {
          const ce = ceById.get(cid);
          if (!ce) continue;
          const entry = { face, surface: surf, edgeForward: ce.sense === 'forward' };
          const list = faceUsesByEdge.get(ce.edge);
          if (list) list.push(entry);
          else faceUsesByEdge.set(ce.edge, [entry]);
        }
      }
    }

    // Resolve each requested name against edges (support name or id match; unique name matching multiple split pieces -> take matching edges).
    for (const req of requested) {
      const matched = brep.edges.filter(e => e.name === req || e.id === req);
      if (!matched.length) throw new RuledSurfaceError('REFERENCE', `edge ${req} does not exist on source body`);
      for (const e of matched) {
        if (seenEdgeIds.has(e.id)) throw new RuledSurfaceError('INPUT', `duplicate edge ${req} in ruled surface chain`);
        seenEdgeIds.add(e.id);
        const [t0, t1] = curveDomain(e.curve);
        let faceOpts = faceUsesByEdge.get(e.id) ?? [];
        if (referenceFace) {
          const exact = faceOpts.filter(f => f.face.name === referenceFace || f.face.id === referenceFace);
          if (exact.length) faceOpts = exact;
        }
        rawSegs.push({ curve: e.curve, p0: evaluateCurve(e.curve, t0), p1: evaluateCurve(e.curve, t1), faceOpts });
      }
    }
  } else if (opts.curves?.length) {
    for (const c of opts.curves) {
      const [t0, t1] = curveDomain(c);
      rawSegs.push({ curve: c, p0: evaluateCurve(c, t0), p1: evaluateCurve(c, t1), faceOpts: [] });
    }
  } else {
    throw new RuledSurfaceError('INPUT', 'ruled surface requires an edge chain or curves');
  }

  // Prefer a common shared face if all selected edges share one (e.g. top cap of a solid box).
  let sharedFaceId: string | null = null;
  if (!opts.chain?.referenceFace && rawSegs[0].faceOpts.length > 0) {
    for (const cand of rawSegs[0].faceOpts) {
      if (rawSegs.every(s => s.faceOpts.some(o => o.face.id === cand.face.id))) {
        sharedFaceId = cand.face.id;
        break;
      }
    }
  }

  // Chain segments end-to-end.
  const ptsAll: Point[] = [];
  for (const s of rawSegs) ptsAll.push(s.p0, s.p1);
  const scaleSize = Math.max(1, geometryScaleMM(ptsAll));
  const linkTol = Math.max(tol * 25, 2e-4 * scaleSize);

  const used = new Array<boolean>(rawSegs.length).fill(false);
  // Find open endpoint if any to start at one end of an open chain.
  const deg = (p: Point): number => {
    let d = 0;
    for (const s of rawSegs) {
      if (len(sub(s.p0, p)) <= linkTol) d++;
      if (len(sub(s.p1, p)) <= linkTol) d++;
    }
    return d;
  };
  let startIdx = 0;
  let startFlip = false;
  for (let i = 0; i < rawSegs.length; i++) {
    if (deg(rawSegs[i].p0) === 1) { startIdx = i; startFlip = false; break; }
    if (deg(rawSegs[i].p1) === 1) { startIdx = i; startFlip = true; break; }
  }

  const pickFace = (s: typeof rawSegs[number], chainFwd: boolean) => {
    const f = (sharedFaceId ? s.faceOpts.find(o => o.face.id === sharedFaceId) : undefined) ?? s.faceOpts[0];
    if (!f) return undefined;
    const coedgeForward = chainFwd ? f.edgeForward : !f.edgeForward;
    return { face: f.face, surface: f.surface, coedgeForward };
  };

  const ordered: ChainSeg[] = [];
  const pushSeg = (idx: number, flip: boolean) => {
    used[idx] = true;
    const raw = rawSegs[idx];
    const curve = flip ? curveReversed(raw.curve) : raw.curve;
    const [t0, t1] = curveDomain(curve);
    ordered.push({
      curve,
      pStart: evaluateCurve(curve, t0),
      pEnd: evaluateCurve(curve, t1),
      adjFace: pickFace(raw, !flip),
    });
  };

  pushSeg(startIdx, startFlip);
  while (ordered.length < rawSegs.length) {
    const curEnd = ordered[ordered.length - 1].pEnd;
    let found = -1;
    let foundFlip = false;
    let bestD = Infinity;
    for (let i = 0; i < rawSegs.length; i++) {
      if (used[i]) continue;
      const d0 = len(sub(rawSegs[i].p0, curEnd));
      const d1 = len(sub(rawSegs[i].p1, curEnd));
      if (d0 <= linkTol && d0 < bestD) { bestD = d0; found = i; foundFlip = false; }
      if (d1 <= linkTol && d1 < bestD) { bestD = d1; found = i; foundFlip = true; }
    }
    if (found < 0) {
      throw new RuledSurfaceError('INPUT', 'selected edges must form one connected chain without gaps or branches');
    }
    pushSeg(found, foundFlip);
  }

  const closed = len(sub(ordered[ordered.length - 1].pEnd, ordered[0].pStart)) <= linkTol && ordered.length >= 1;
  const samplePts: Point[] = [];
  for (const s of ordered) {
    const [t0, t1] = curveDomain(s.curve);
    for (let k = 0; k < 4; k++) samplePts.push(evaluateCurve(s.curve, t0 + ((t1 - t0) * k) / 4));
  }
  const plane = opts.referenceNormal
    ? { normal: unit(opts.referenceNormal) }
    : fitBestPlane(samplePts);
  return { segs: ordered, closed, chainNormal: plane.normal };
}

/** Build a ruled surface sheet B-rep along an edge chain with draft angle and normal/tangent/direction orientation. */
export function ruledSurface(options: RuledSurfaceOptions): RuledSurfaceResult {
  const id = options.id ?? 'ruled_surface';
  const directionMode: RuledDirectionMode = options.directionMode ?? 'normal';
  const length = options.length;
  const draftAngle = options.draftAngle ?? 0;
  const flip = options.flip === true;
  const cornerMode = options.cornerMode ?? 'miter';

  if (!(typeof length === 'number' && Number.isFinite(length) && length > 0)) {
    throw new RuledSurfaceError('PARAMETER', 'length must be a finite positive number');
  }
  if (!(typeof draftAngle === 'number' && Number.isFinite(draftAngle) && Math.abs(draftAngle) <= 85)) {
    throw new RuledSurfaceError('PARAMETER', 'draftAngle must be between -85 and 85 degrees');
  }
  if (directionMode === 'direction') {
    if (!options.direction || len(options.direction) <= 1e-12) {
      throw new RuledSurfaceError('INPUT', 'directionMode="direction" requires a non-zero direction vector');
    }
  }

  const tol = options.tolerance ?? linearToleranceMM(length);
  const { segs, closed, chainNormal } = buildOrderedChain(options, tol);
  const theta = (draftAngle * Math.PI) / 180;
  const cosT = Math.cos(theta), sinT = Math.sin(theta);

  // Helper returning both the unit ruling direction D(u) and the local reference normal Nref(u) at uNorm in [0, 1].
  const dirFrameAlong = (si: number, uNorm: number): { dir: Point; tangent: Point; refNormal: Point } => {
    const seg = segs[si];
    const [t0, t1] = curveDomain(seg.curve);
    const t = t0 + (t1 - t0) * uNorm;
    const pt = evaluateCurve(seg.curve, t);
    const T = curveTangentAt(seg.curve, t);

    let Nref = chainNormal;
    let Bout: Point;
    if (seg.adjFace) {
      const af = seg.adjFace;
      const proj = closestSurfacePointUV(af.surface, pt);
      Nref = surfaceFrameAt(af.surface, proj.u, proj.v, af.face.sense).normal;
      // If chain runs in coedge direction, Nref x T points INTO adjFace, so T x Nref points OUT of adjFace.
      const coedgeT = af.coedgeForward ? T : scale(T, -1);
      const rawOut = cross(coedgeT, Nref);
      Bout = len(rawOut) > 1e-12 ? unit(rawOut) : unit(cross(Nref, T));
    } else {
      const rawOut = cross(T, Nref);
      Bout = len(rawOut) > 1e-12 ? unit(rawOut) : unit(cross([0, 0, 1], T));
    }

    if (directionMode === 'direction') {
      const P = unit(flip ? scale(options.direction!, -1) : options.direction!);
      const lat = cross(T, P);
      const Bperp = len(lat) > 1e-10 ? unit(lat) : unit(cross(Nref, P));
      return { dir: unit(add(scale(P, cosT), scale(Bperp, sinT))), tangent: T, refNormal: P };
    }
    if (directionMode === 'tangent') {
      const Bdir = flip ? scale(Bout, -1) : Bout;
      return { dir: unit(add(scale(Bdir, cosT), scale(Nref, sinT))), tangent: T, refNormal: Nref };
    }
    // 'normal' mode
    const Ndir = flip ? scale(Nref, -1) : Nref;
    return { dir: unit(add(scale(Ndir, cosT), scale(Bout, sinT))), tangent: T, refNormal: Ndir };
  };
  const dirAlong = (si: number, uNorm: number): Point => dirFrameAlong(si, uNorm).dir;

  // Compute start & end corner ruling vectors for every segment, applying exact 3-plane 3D mitering
  // at shared corners in 'miter' mode and true vertex/edge separation in 'split' mode (#3749).
  const startFrames = segs.map((_, i) => dirFrameAlong(i, 0));
  const endFrames = segs.map((_, i) => dirFrameAlong(i, 1));
  const startRulings = startFrames.map(f => scale(f.dir, length));
  const endRulings = endFrames.map(f => scale(f.dir, length));
  const n = segs.length;
  const cornerJoined = new Array<boolean>(n).fill(false);
  let miteredCorners = 0;
  const maxMiterLen = length * 4.0;

  if (n >= 2 || closed) {
    const joinCount = closed ? n : n - 1;
    const smoothCos = Math.cos((0.25 * Math.PI) / 180);
    for (let i = 0; i < joinCount; i++) {
      const j = (i + 1) % n;
      const rPrev = endRulings[i];
      const rNext = startRulings[j];
      const dPrev = endFrames[i].dir;
      const dNext = startFrames[j].dir;
      if (len(sub(rPrev, rNext)) <= Math.max(tol * 10, 1e-6 * length) || dot(dPrev, dNext) >= smoothCos) {
        const avgDir = add(dPrev, dNext);
        const sharedSmooth = len(avgDir) > 1e-12 ? scale(unit(avgDir), length) : rNext;
        endRulings[i] = sharedSmooth;
        startRulings[j] = sharedSmooth;
        cornerJoined[j] = true;
        continue;
      }
      if (cornerMode !== 'miter') {
        if (closed && n === 1) {
          // A single closed face cannot split its sole periodic seam without pinching its closed base vertex.
          const avgDir = add(dPrev, dNext);
          const sharedSeam = len(avgDir) > 1e-12 ? scale(unit(avgDir), length) : rNext;
          endRulings[0] = sharedSeam;
          startRulings[0] = sharedSeam;
          cornerJoined[0] = true;
        } else {
          cornerJoined[j] = false;
        }
        continue;
      }

      const d0 = endFrames[i].dir;
      const d1 = startFrames[j].dir;
      const tEnd = endFrames[i].tangent;
      const tStart = startFrames[j].tangent;
      const n0Raw = cross(tEnd, d0);
      const n1Raw = cross(tStart, d1);
      const n0Len = len(n0Raw);
      const n1Len = len(n1Raw);

      let shared: Point | null = null;
      if (n0Len > 1e-10 && n1Len > 1e-10) {
        const n0 = scale(n0Raw, 1 / n0Len);
        const n1 = scale(n1Raw, 1 / n1Len);
        const mRaw = cross(n0, n1);
        const mLen = len(mRaw);
        if (mLen > 1e-6) {
          // Exact 3D 3-plane intersection of draft plane P_i, draft plane P_j, and top elevation plane.
          let mDir = scale(mRaw, 1 / mLen);
          const avgDir = add(d0, d1);
          if (len(avgDir) > 1e-10 && dot(mDir, avgDir) < 0) {
            mDir = scale(mDir, -1);
          }
          const elevRaw = add(endFrames[i].refNormal, startFrames[j].refNormal);
          if (len(elevRaw) > 1e-10) {
            const elevN = unit(elevRaw);
            const hAvg = 0.5 * (dot(rPrev, elevN) + dot(rNext, elevN));
            const denom = dot(mDir, elevN);
            if (Math.abs(hAvg) > 1e-6 * length && Math.abs(denom) > 1e-6) {
              const s = hAvg / denom;
              if (s > 0 && s <= maxMiterLen) {
                shared = scale(mDir, s);
              }
            }
          }
        } else if (dot(d0, d1) > -0.75) {
          // Coplanar 2D flange miter (e.g., tangent mode with draftAngle === 0).
          const bisector = unit(add(d0, d1));
          const cosHalf = dot(bisector, d0);
          if (cosHalf > 0.25) {
            const s = length / cosHalf;
            if (s <= maxMiterLen) {
              shared = scale(bisector, s);
            }
          }
        }
      }

      if (shared) {
        endRulings[i] = shared;
        startRulings[j] = shared;
        cornerJoined[j] = true;
        miteredCorners++;
      } else if (closed && n === 1) {
        // Single closed face cannot split its sole periodic seam: fall back to averaged seam ruling.
        const avgDir = add(d0, d1);
        const sharedSeam = len(avgDir) > 1e-12 ? scale(unit(avgDir), length) : rNext;
        endRulings[0] = sharedSeam;
        startRulings[0] = sharedSeam;
        cornerJoined[0] = true;
      } else {
        // Degenerate/acute corner exceeds miter limit -> cleanly split instead of distorting.
        cornerJoined[j] = false;
      }
    }
  }

  // Construct exact bottom vertices, top vertices (shared at joined corners, distinct at split corners), and side edges.
  const botVerts: BrepVertexInput[] = [];
  const topVerts: BrepVertexInput[] = [];
  const botEdges: BrepEdgeInput[] = [];
  const topEdges: BrepEdgeInput[] = [];
  const sideEdges: BrepEdgeInput[] = [];

  for (let i = 0; i < n; i++) {
    botVerts.push({ id: `${id}_vb${i}`, point: segs[i].pStart, tolerance: tol });
  }
  if (!closed) {
    botVerts.push({ id: `${id}_vb${n}`, point: segs[n - 1].pEnd, tolerance: tol });
  }

  const endVertIdx = (i: number) => (closed ? (i + 1) % n : i + 1);
  const startTopVert: BrepVertexInput[] = new Array(n);
  const endTopVert: BrepVertexInput[] = new Array(n);
  const startSideEdge: BrepEdgeInput[] = new Array(n);
  const endSideEdge: BrepEdgeInput[] = new Array(n);

  const makeTopVertAndSide = (
    vId: string,
    eId: string,
    botV: BrepVertexInput,
    ruling: Point,
  ): { tv: BrepVertexInput; se: BrepEdgeInput } => {
    const tv: BrepVertexInput = { id: vId, point: add(botV.point, ruling), tolerance: tol };
    topVerts.push(tv);
    const se: BrepEdgeInput = {
      id: eId,
      curve: lineCurve(eId, botV.point, tv.point),
      vertices: [botV.id, tv.id],
      tolerance: tol,
    };
    sideEdges.push(se);
    return { tv, se };
  };

  // Create shared top vertices & side edges for joined corners and open endpoints.
  if (!closed) {
    const first = makeTopVertAndSide(`${id}_vt0`, `${id}_es0`, botVerts[0], startRulings[0]);
    startTopVert[0] = first.tv;
    startSideEdge[0] = first.se;

    const last = makeTopVertAndSide(`${id}_vt${n}`, `${id}_es${n}`, botVerts[n], endRulings[n - 1]);
    endTopVert[n - 1] = last.tv;
    endSideEdge[n - 1] = last.se;
  }

  if (closed && n === 1) {
    // Single closed curve (e.g. 360-deg NURBS circle or closed B-spline): emit exactly 1 top vertex and 1 seam edge (#3782).
    const single = makeTopVertAndSide(`${id}_vt0`, `${id}_es0`, botVerts[0], startRulings[0]);
    startTopVert[0] = single.tv;
    startSideEdge[0] = single.se;
    endTopVert[0] = single.tv;
    endSideEdge[0] = single.se;
  } else {
    const joinCount = closed ? n : n - 1;
    for (let i = 0; i < joinCount; i++) {
      const j = (i + 1) % n;
      const vb = botVerts[j];
      if (cornerJoined[j]) {
        const joined = makeTopVertAndSide(`${id}_vt${j}`, `${id}_es${j}`, vb, startRulings[j]);
        endTopVert[i] = joined.tv;
        endSideEdge[i] = joined.se;
        startTopVert[j] = joined.tv;
        startSideEdge[j] = joined.se;
      } else {
        const endSplit = makeTopVertAndSide(`${id}_vt_e${i}`, `${id}_es_e${i}`, vb, endRulings[i]);
        endTopVert[i] = endSplit.tv;
        endSideEdge[i] = endSplit.se;
        const startSplit = makeTopVertAndSide(`${id}_vt_s${j}`, `${id}_es_s${j}`, vb, startRulings[j]);
        startTopVert[j] = startSplit.tv;
        startSideEdge[j] = startSplit.se;
      }
    }
  }

  const faces: BrepFaceInput[] = [];
  let maxBoundaryGap = 0;

  for (let i = 0; i < n; i++) {
    const seg = segs[i];
    const j = endVertIdx(i);
    const botA = botVerts[i].point, botB = botVerts[j].point;
    const topA = startTopVert[i].point, topB = endTopVert[i].point;
    const baseC = seg.curve;
    const r0 = startRulings[i], r1 = endRulings[i];
    const constantRuling = len(sub(r1, r0)) <= tol * 10 &&
      len(sub(scale(dirAlong(i, 0.5), length), r0)) <= tol * 10;

    // Preserve exact base curve along v=0; snap tiny endpoints cleanly.
    const botCps = [...baseC.controlPoints];
    botCps[0] = botA;
    botCps[botCps.length - 1] = botB;
    const botCurve: Curve = { ...baseC, id: `${id}_eb${i}`, controlPoints: botCps };
    validateCurve(botCurve);

    let topCps: Point[];
    if (constantRuling) {
      topCps = botCps.map((p, k) => (k === 0 ? topA : k === botCps.length - 1 ? topB : add(p, r0)));
    } else if (botCps.length === 2) {
      topCps = [topA, topB];
    } else {
      topCps = fitCompanionCurveInRationalBasis(
        botCurve,
        uNorm => {
          const [t0, t1] = curveDomain(botCurve);
          const bp = evaluateCurve(botCurve, t0 + (t1 - t0) * uNorm);
          // Blend interior direction smoothly with mitered end rulings near endpoints.
          const raw = scale(dirAlong(i, uNorm), length);
          const blendStart = uNorm < 0.25 ? Math.pow(1 - uNorm / 0.25, 2) : 0;
          const blendEnd = uNorm > 0.75 ? Math.pow((uNorm - 0.75) / 0.25, 2) : 0;
          const rVec = add(
            add(scale(r0, blendStart), scale(r1, blendEnd)),
            scale(raw, 1 - blendStart - blendEnd),
          );
          return add(bp, rVec);
        },
        topA,
        topB,
      );
    }

    const topCurve: Curve = {
      kind: 'curve',
      id: `${id}_et${i}`,
      degree: botCurve.degree,
      knots: [...botCurve.knots],
      controlPoints: topCps,
      weights: [...botCurve.weights],
    };
    validateCurve(topCurve);

    const surface: Surface = {
      kind: 'surface',
      id: `${id}_s${i}`,
      degreeU: botCurve.degree,
      degreeV: 1,
      knotsU: [...botCurve.knots],
      knotsV: [0, 0, 1, 1],
      controlPoints: botCps.map((bp, k) => [bp, topCps[k]]),
      weights: botCurve.weights.map(w => [w, w]),
    };
    validateSurface(surface);

    // Measure boundary gap along v=0 and v=1 boundaries.
    const [b0, b1] = curveDomain(botCurve);
    for (const s of [0, 0.25, 0.5, 0.75, 1]) {
      const su = surface.knotsU[surface.degreeU] + (surface.knotsU[botCps.length] - surface.knotsU[surface.degreeU]) * s;
      maxBoundaryGap = Math.max(
        maxBoundaryGap,
        len(sub(evaluateCurve(botCurve, b0 + (b1 - b0) * s), evaluateSurface(surface, su, 0))),
        len(sub(evaluateCurve(topCurve, b0 + (b1 - b0) * s), evaluateSurface(surface, su, 1))),
      );
    }

    botEdges.push({ id: botCurve.id, curve: botCurve, vertices: [botVerts[i].id, botVerts[j].id], tolerance: tol });
    topEdges.push({ id: topCurve.id, curve: topCurve, vertices: [startTopVert[i].id, endTopVert[i].id], tolerance: tol });

    // Coedge order CCW in (u, v): bottom (u: 0->1, forward) -> right (v: 0->1, forward) -> top (u: 1->0, reversed) -> left (v: 1->0, reversed).
    faces.push({
      id: `${id}_f${i}`,
      name: `${id}.face${i}`,
      surface,
      sense: 'forward',
      loops: [{
        kind: 'outer',
        uses: [
          { edge: botCurve.id, sense: 'forward' },
          { edge: endSideEdge[i].id, sense: 'forward' },
          { edge: topCurve.id, sense: 'reversed' },
          { edge: startSideEdge[i].id, sense: 'reversed' },
        ],
      }],
    });
  }

  // Partition faces into edge-connected open shells so cornerMode='split' produces valid connected shells (#3749).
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
  const visitedFace = new Uint8Array(faces.length);
  const shells: BrepBodyInput['shells'][number][] = [];
  for (let start = 0; start < faces.length; start++) {
    if (visitedFace[start]) continue;
    const comp: BrepFaceInput[] = [];
    const queue = [start];
    visitedFace[start] = 1;
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      comp.push(faces[cur]);
      for (const lp of faces[cur].loops) {
        for (const u of lp.uses) {
          for (const nb of edgeToFaces.get(u.edge) ?? []) {
            if (!visitedFace[nb]) {
              visitedFace[nb] = 1;
              queue.push(nb);
            }
          }
        }
      }
    }
    shells.push({
      id: shells.length === 0 ? `${id}_shell` : `${id}_shell_${shells.length}`,
      closed: false,
      faces: comp,
    });
  }

  const body: BrepBodyInput = {
    id: `${id}_sheet`,
    kind: 'sheet',
    shells,
  };
  const brep = buildBrep({
    source: { family: 'ruled-surface', id },
    vertices: [...botVerts, ...topVerts],
    edges: [...botEdges, ...topEdges, ...sideEdges],
    bodies: [body],
    tolerance: tol,
  });
  normalizeBrepEdgeNames(brep);

  const strict = checkBrep(brep, { strict: true });
  if (!strict.valid) {
    throw new RuledSurfaceError('GEOMETRY', `ruled surface failed strict B-rep validation: ${strict.issues[0]}`);
  }

  return {
    brep,
    report: {
      faceCount: faces.length,
      edgeCount: brep.edges.length,
      closedLoop: closed,
      directionMode,
      length,
      draftAngle,
      miteredCorners,
      maxBoundaryGap,
    },
  };
}
