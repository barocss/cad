// Ruled Surface (layer 3 feature):
// Sweeps straight rulings of a given length and draft angle from an open or closed edge chain
// along reference surface normals, tangent planes, or a fixed pull direction, yielding a valid
// strict sheet B-rep with clean corner mitering and exact base boundary reproduction.
import { KernelError } from '../core/barocss-error.js';
import {
  curveDomain, evaluateCurve, evaluateSurface, surfaceDomain, validateCurve, validateSurface,
} from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import { nurbsParam, surfaceOf } from '../brep/analytic-surface.js';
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

  // Determine exact unit ruling vector D(u) along segment `si` at normalized u in [0, 1].
  const dirAlong = (si: number, uNorm: number): Point => {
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
      return unit(add(scale(P, cosT), scale(Bperp, sinT)));
    }
    if (directionMode === 'tangent') {
      const Bdir = flip ? scale(Bout, -1) : Bout;
      return unit(add(scale(Bdir, cosT), scale(Nref, sinT)));
    }
    // 'normal' mode
    const Ndir = flip ? scale(Nref, -1) : Nref;
    return unit(add(scale(Ndir, cosT), scale(Bout, sinT)));
  };

  // Compute start & end corner ruling vectors for every segment, applying clean mitering at shared corners.
  const startRulings = segs.map((_, i) => scale(dirAlong(i, 0), length));
  const endRulings = segs.map((_, i) => scale(dirAlong(i, 1), length));
  let miteredCorners = 0;

  if (cornerMode === 'miter' && segs.length >= 2) {
    const joinCount = closed ? segs.length : segs.length - 1;
    for (let i = 0; i < joinCount; i++) {
      const j = (i + 1) % segs.length;
      const rPrev = endRulings[i];
      const rNext = startRulings[j];
      const d0 = unit(rPrev), d1 = unit(rNext);
      if (len(sub(d0, d1)) <= 1e-6) continue;
      if (dot(d0, d1) > -0.75) {
        const bisector = unit(add(d0, d1));
        const miterLen = length / Math.max(0.35, dot(bisector, d0));
        const shared = scale(bisector, miterLen);
        endRulings[i] = shared;
        startRulings[j] = shared;
        miteredCorners++;
      }
    }
  }

  // Construct exact shared bottom/top vertices & ruled NURBS surfaces.
  const n = segs.length;
  const botVerts: BrepVertexInput[] = [];
  const topVerts: BrepVertexInput[] = [];
  const botEdges: BrepEdgeInput[] = [];
  const topEdges: BrepEdgeInput[] = [];
  const sideEdges: BrepEdgeInput[] = [];

  for (let i = 0; i < n; i++) {
    botVerts.push({ id: `${id}_vb${i}`, point: segs[i].pStart, tolerance: tol });
    topVerts.push({ id: `${id}_vt${i}`, point: add(segs[i].pStart, startRulings[i]), tolerance: tol });
  }
  if (!closed) {
    botVerts.push({ id: `${id}_vb${n}`, point: segs[n - 1].pEnd, tolerance: tol });
    topVerts.push({ id: `${id}_vt${n}`, point: add(segs[n - 1].pEnd, endRulings[n - 1]), tolerance: tol });
  }

  const endVertIdx = (i: number) => (closed ? (i + 1) % n : i + 1);
  const sideCount = closed ? n : n + 1;
  for (let i = 0; i < sideCount; i++) {
    const vb = botVerts[i], vt = topVerts[i];
    sideEdges.push({
      id: `${id}_es${i}`,
      curve: lineCurve(`${id}_es${i}`, vb.point, vt.point),
      vertices: [vb.id, vt.id],
      tolerance: tol,
    });
  }

  const faces: BrepFaceInput[] = [];
  let maxBoundaryGap = 0;

  for (let i = 0; i < n; i++) {
    const seg = segs[i];
    const j = endVertIdx(i);
    const botA = botVerts[i].point, botB = botVerts[j].point;
    const topA = topVerts[i].point, topB = topVerts[j].point;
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
    topEdges.push({ id: topCurve.id, curve: topCurve, vertices: [topVerts[i].id, topVerts[j].id], tolerance: tol });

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
          { edge: sideEdges[j].id, sense: 'forward' },
          { edge: topCurve.id, sense: 'reversed' },
          { edge: sideEdges[i].id, sense: 'reversed' },
        ],
      }],
    });
  }

  const body: BrepBodyInput = {
    id: `${id}_sheet`,
    kind: 'sheet',
    shells: [{ id: `${id}_shell`, closed: false, faces }],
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
