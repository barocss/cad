// Surface Patch / N-Sided Fill (layer 3 feature):
// Fills a closed 3D loop of 2..N B-rep edges or NURBS curves with a C0 or G1 smooth sheet B-rep.
// Supports exact trimmed planar loops, 4-sided G1 Hermite-Coons cubic NURBS patches, N-sided
// trimmed thin-plate biharmonic NURBS patches, and a star-center Coons fallback for folded loops.
import { KernelError } from '../core/barocss-error.js';
import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain, validateCurve, validateSurface, makeSurface } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, subScaled, clamp, dir3, neg, unitCross, midpoint3, div3 } from '../core/vec3.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import { buildBrep, loopVectorArea, type AnalyticSurfaceDescriptor, type Brep, type BrepFace, type BrepFaceInput, type BrepLoopInput, checkBrepStrict, brepOuterLoop, brepInnerLoop, brepUse } from '../brep/brep-core.js';
import { curvePiece, curveReversed } from '../nurbs/curves/curve-segment.js';
import {
  bsplineBasisDers, buildPlaneSurface, clampedUniformKnots, closestSurfacePointUV, collectFaceUsesByEdge, curveTangentAt,
  fitBestPlane, fitClampedCurve, normalizeBrepEdgeNames, solveSpdSystem, surfaceFrameAt,
  type BrepEdgeInput, type BrepVertexInput,
} from '../brep/freeform-surface-utils.js';
import type { Curve, Point, Surface } from '../types.js';
import { indexFieldById, isFiniteNum } from '../core/kernel-ssot-utils.js';

export type PatchContinuity = 'C0' | 'G1';

export interface SurfacePatchSideInput {
  readonly body?: string;
  readonly brep: Brep;
  readonly edges: readonly string[];
  readonly face?: string;
}

export interface SurfacePatchOptions {
  readonly id?: string;
  readonly sides?: readonly SurfacePatchSideInput[];
  readonly curves?: readonly Curve[];
  /** Optional closed internal hole curve loops coplanar with (or projected onto) the patch (#6588). */
  readonly holeCurves?: readonly (readonly Curve[])[];
  readonly continuity?: PatchContinuity;
  readonly bulge?: number;
  readonly tolerance?: number;
}

export interface SurfacePatchReport {
  readonly continuityRequested: PatchContinuity;
  readonly continuityAchieved: PatchContinuity;
  readonly sides: number;
  readonly faces: number;
  readonly planar: boolean;
  readonly maxBoundaryGap: number;
  readonly maxNormalDeviationDeg: number;
}

export interface SurfacePatchResult {
  readonly brep: Brep;
  readonly report: SurfacePatchReport;
}

export class SurfacePatchError extends KernelError {
  constructor(readonly refusal: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'GEOMETRY', detail: string) {
    super(`surface patch: ${detail}`, { code: refusal });
    this.name = 'SurfacePatchError';
  }
}

interface LoopEdgeSeg {
  readonly curve: Curve; // oriented CCW/forward around the loop
  readonly pStart: Point;
  readonly pEnd: Point;
  readonly adj?: {
    readonly face: BrepFace;
    readonly surface: Surface;
    readonly coedgeForward: boolean; // whether edge's oriented loop direction matches adj face's coedge
  };
}

/** Resolve and order B-rep edges or curves into a single closed loop with optional adjacent G1 face handles. */
function buildClosedLoop(opts: SurfacePatchOptions, tol: number): { segs: LoopEdgeSeg[]; linkTol: number; scaleSize: number } {
  interface Raw {
    curve: Curve;
    p0: Point;
    p1: Point;
    faceOpts: { face: BrepFace; surface: Surface; edgeForward: boolean }[];
  }
  const rawList: Raw[] = [];
  const seenEdgeIds = new Set<string>();

  if (opts.sides?.length) {
    for (let sideIdx = 0; sideIdx < opts.sides.length; sideIdx++) {
      const side = opts.sides[sideIdx];
      if (!side.edges.length) throw new SurfacePatchError('INPUT', 'patch side edge list cannot be empty');
      const { brep } = side;
      const faceUses = collectFaceUsesByEdge(brep, 'surface patch');
      for (const req of side.edges) {
        const matched = brep.edges.filter(e => e.name === req || e.id === req);
        if (!matched.length) throw new SurfacePatchError('REFERENCE', `edge ${req} not found on source body`);
        for (const e of matched) {
          const globalKey = `${side.body ?? `b${sideIdx}`}::${e.id}`;
          if (seenEdgeIds.has(globalKey)) throw new SurfacePatchError('INPUT', `duplicate edge ${req} in patch loop`);
          seenEdgeIds.add(globalKey);
          const [t0, t1] = curveDomain(e.curve);
          let fOpts = faceUses.get(e.id) ?? [];
          if (side.face) {
            const subOpts = fOpts.filter(o => o.face.name === side.face || o.face.id === side.face);
            if (subOpts.length) fOpts = subOpts;
          }
          rawList.push({
            curve: e.curve,
            p0: evaluateCurve(e.curve, t0),
            p1: evaluateCurve(e.curve, t1),
            faceOpts: fOpts,
          });
        }
      }
    }
  }
  if (opts.curves?.length) {
    for (const c of opts.curves) {
      const [t0, t1] = curveDomain(c);
      rawList.push({ curve: c, p0: evaluateCurve(c, t0), p1: evaluateCurve(c, t1), faceOpts: [] });
    }
  }
  if (!rawList.length) {
    throw new SurfacePatchError('INPUT', 'surface patch requires closed loop edges or curves');
  }

  if (rawList.length < 2) {
    throw new SurfacePatchError('INPUT', 'a closed surface patch loop requires at least 2 boundary curves');
  }

  const allPts: Point[] = [];
  for (const r of rawList) {
    const [t0, t1] = curveDomain(r.curve);
    allPts.push(r.p0, evaluateCurve(r.curve, (t0 + t1) * 0.5), r.p1);
  }
  const scaleSize = Math.max(1, geometryScaleMM(allPts));
  const linkTol = Math.max(tol * 25, 2e-4 * scaleSize);

  const used = new Array<boolean>(rawList.length).fill(false);
  const segs: LoopEdgeSeg[] = [];

  const pushSeg = (idx: number, flip: boolean) => {
    used[idx] = true;
    const raw = rawList[idx];
    const curve = flip ? curveReversed(raw.curve) : raw.curve;
    const [t0, t1] = curveDomain(curve);
    const picked = raw.faceOpts[0];
    segs.push({
      curve,
      pStart: evaluateCurve(curve, t0),
      pEnd: evaluateCurve(curve, t1),
      ...(picked ? { adj: { face: picked.face, surface: picked.surface, coedgeForward: flip ? !picked.edgeForward : picked.edgeForward } } : {}),
    });
  };

  pushSeg(0, false);
  while (segs.length < rawList.length) {
    const end = segs[segs.length - 1].pEnd;
    let bestIdx = -1;
    let bestFlip = false;
    let bestDist = Infinity;
    for (let i = 0; i < rawList.length; i++) {
      if (used[i]) continue;
      const d0 = dist(rawList[i].p0, end);
      const d1 = dist(rawList[i].p1, end);
      if (d0 <= linkTol && d0 < bestDist) { bestDist = d0; bestIdx = i; bestFlip = false; }
      if (d1 <= linkTol && d1 < bestDist) { bestDist = d1; bestIdx = i; bestFlip = true; }
    }
    if (bestIdx < 0) {
      throw new SurfacePatchError('INPUT', 'patch boundary edges do not form one closed connected loop');
    }
    pushSeg(bestIdx, bestFlip);
  }

  const closeGap = dist(segs[segs.length - 1].pEnd, segs[0].pStart);
  if (closeGap > linkTol) {
    throw new SurfacePatchError('INPUT', `patch boundary loop is open (gap ${closeGap.toFixed(4)} mm)`);
  }

  // Ensure a consistent loop sense against adjacent face normals (when present) or PCA Newell normal.
  const loopPts: Point[] = [];
  for (const s of segs) {
    const [t0, t1] = curveDomain(s.curve);
    for (let k = 0; k < 6; k++) loopPts.push(evaluateCurve(s.curve, t0 + ((t1 - t0) * k) / 6));
  }
  const plane = fitBestPlane(loopPts);
  let targetNormal = plane.normal;
  let adjSum: Point = [0, 0, 0];
  for (const s of segs) {
    if (!s.adj) continue;
    const [t0, t1] = curveDomain(s.curve);
    const midPt = evaluateCurve(s.curve, (t0 + t1) * 0.5);
    const proj = closestSurfacePointUV(s.adj.surface, midPt);
    const nAdj = surfaceFrameAt(s.adj.surface, proj.u, proj.v, s.adj.face.sense).normal;
    adjSum = add(adjSum, nAdj);
  }
  if (len(adjSum) > 1e-6) {
    targetNormal = unit(adjSum);
  }
  const loopAreaVec = loopVectorArea(segs.map(s => ({ curve: s.curve, sense: 'forward' as const })));
  if (dot(loopAreaVec, targetNormal) < 0) {
    const reversed: LoopEdgeSeg[] = [];
    for (let i = segs.length - 1; i >= 0; i--) {
      const s = segs[i];
      const rc = curveReversed(s.curve);
      const [t0, t1] = curveDomain(rc);
      reversed.push({
        curve: rc,
        pStart: evaluateCurve(rc, t0),
        pEnd: evaluateCurve(rc, t1),
        ...(s.adj ? { adj: { ...s.adj, coedgeForward: !s.adj.coedgeForward } } : {}),
      });
    }
    return { segs: reversed, linkTol, scaleSize };
  }
  return { segs, linkTol, scaleSize };
}

/** Evaluate normal & inward tangent direction along a boundary edge segment at normalized parameter `u in [0, 1]`. */
function adjSampleOnEdge(
  seg: LoopEdgeSeg,
  uNorm: number,
  loopCenter: Point,
  _tol: number,
): { point: Point; tangent: Point; adjNormal?: Point; inward?: Point } {
  const [t0, t1] = curveDomain(seg.curve);
  const t = t0 + (t1 - t0) * uNorm;
  const point = evaluateCurve(seg.curve, t);
  const tangent = curveTangentAt(seg.curve, t);
  if (!seg.adj) return { point, tangent };

  const { face, surface, coedgeForward } = seg.adj;
  const proj = closestSurfacePointUV(surface, point);
  const uS = proj.u, vS = proj.v;
  const adjNormal = surfaceFrameAt(surface, uS, vS, face.sense).normal;
  // On adjacent face, coedge direction has material on left (N x T_coedge), so T_coedge x N points outward into patch.
  const coedgeT = coedgeForward ? tangent : neg(tangent);
  let inward = cross(coedgeT, adjNormal);
  if (len(inward) > 1e-12) {
    inward = unit(inward);
    // If edge belongs to a 2-face solid edge or inverted opening, ensure inward points toward loop center when clearly wrong.
    const toCenter = sub(loopCenter, point);
    if (len(toCenter) > 1e-9 && dot(inward, toCenter) < -0.5 * len(toCenter)) {
      inward = neg(inward);
    }
  } else {
    inward = dir3(loopCenter, point);
  }
  return { point, tangent, adjNormal, inward };
}

/** Measure max signed normal angle deviation (degrees) across edges that have adjacent faces (#3759). */
function measureSeamNormalDeviation(
  faceSurface: Surface,
  faceSense: 'forward' | 'reversed',
  segs: readonly LoopEdgeSeg[],
  loopCenter: Point,
  tol: number,
): number {
  let maxDeg = 0;
  for (const seg of segs) {
    if (!seg.adj) continue;
    for (const u of [0.2, 0.5, 0.8]) {
      const s = adjSampleOnEdge(seg, u, loopCenter, tol);
      if (!s.adjNormal) continue;
      const proj = closestSurfacePointUV(faceSurface, s.point);
      const patchN = surfaceFrameAt(faceSurface, proj.u, proj.v, faceSense).normal;
      // Use signed dot product so 180° inverted normals report 180° instead of being masked as 0° G1.
      const c = clamp(dot(patchN, s.adjNormal), -1, 1);
      const deg = (Math.acos(c) * 180) / Math.PI;
      if (deg > maxDeg) maxDeg = deg;
    }
  }
  return maxDeg;
}

/** 2D even-odd ray-cast containment test (safe for non-convex L/U polygons). */
function pointInPoly2D(px: number, py: number, poly: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function segsIntersect2D(
  a: readonly [number, number],
  b: readonly [number, number],
  c: readonly [number, number],
  d: readonly [number, number],
  eps: number,
): boolean {
  const orient = (p: readonly [number, number], q: readonly [number, number], r: readonly [number, number]) =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const o1 = orient(a, b, c), o2 = orient(a, b, d);
  const o3 = orient(c, d, a), o4 = orient(c, d, b);
  return ((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps))
    && ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps));
}

function sampleLoopPoly2D(
  segs: readonly LoopEdgeSeg[],
  origin: Point,
  e1: Point,
  e2: Point,
  perSeg = 12,
): [number, number][] {
  const poly: [number, number][] = [];
  for (const s of segs) {
    const [t0, t1] = curveDomain(s.curve);
    for (let k = 0; k < perSeg; k++) {
      const pt = evaluateCurve(s.curve, t0 + ((t1 - t0) * k) / perSeg);
      const d = sub(pt, origin);
      poly.push([dot(d, e1), dot(d, e2)]);
    }
  }
  return poly;
}

function signedArea2D(poly: readonly (readonly [number, number])[]): number {
  let area2 = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    area2 += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  }
  return 0.5 * area2;
}

function minDistSqToPoly2D(px: number, py: number, poly: readonly (readonly [number, number])[]): number {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const ax = poly[j][0], ay = poly[j][1];
    const dx = poly[i][0] - ax, dy = poly[i][1] - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 1e-24 ? clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1) : 0;
    const ex = px - (ax + dx * t), ey = py - (ay + dy * t);
    const d2 = ex * ex + ey * ey;
    if (d2 < best) best = d2;
  }
  return best;
}

function validatePatchHoleLoops(
  outerSegs: readonly LoopEdgeSeg[],
  holeSegsList: readonly (readonly LoopEdgeSeg[])[],
  origin: Point,
  e1: Point,
  e2: Point,
  planeNormal: Point,
  planeTol: number,
): void {
  const outerPoly = sampleLoopPoly2D(outerSegs, origin, e1, e2, 16);
  const holePolys: [number, number][][] = [];
  const crossEps = Math.max(1e-9, planeTol * planeTol);
  const touchTolSq = Math.max(1e-12, planeTol * planeTol);
  const minHoleArea = Math.max(1e-8, planeTol * planeTol * 10);
  for (let hi = 0; hi < holeSegsList.length; hi++) {
    const hSegs = holeSegsList[hi];
    for (const s of hSegs) {
      const [t0, t1] = curveDomain(s.curve);
      for (let k = 0; k <= 4; k++) {
        const pt = evaluateCurve(s.curve, t0 + ((t1 - t0) * k) / 4);
        const dev = Math.abs(dot(sub(pt, origin), planeNormal));
        if (dev > planeTol) {
          throw new SurfacePatchError('GEOMETRY', `hole loop ${hi} deviates from patch plane by ${dev.toFixed(4)} mm`);
        }
      }
    }
    const hPoly = sampleLoopPoly2D(hSegs, origin, e1, e2, 16);
    if (Math.abs(signedArea2D(hPoly)) <= minHoleArea) {
      throw new SurfacePatchError('GEOMETRY', `hole loop ${hi} is degenerate with near-zero enclosed area`);
    }
    for (const pt of hPoly) {
      if (minDistSqToPoly2D(pt[0], pt[1], outerPoly) <= touchTolSq) {
        throw new SurfacePatchError('GEOMETRY', `hole loop ${hi} touches or coincides with the patch outer boundary`);
      }
      if (!pointInPoly2D(pt[0], pt[1], outerPoly)) {
        throw new SurfacePatchError('GEOMETRY', `hole loop ${hi} extends outside the patch outer boundary`);
      }
    }
    for (let i = 0; i < hPoly.length; i++) {
      const a = hPoly[i], b = hPoly[(i + 1) % hPoly.length];
      for (let j = 0; j < outerPoly.length; j++) {
        if (segsIntersect2D(a, b, outerPoly[j], outerPoly[(j + 1) % outerPoly.length], crossEps)) {
          throw new SurfacePatchError('GEOMETRY', `hole loop ${hi} intersects the patch outer boundary`);
        }
      }
    }
    for (let prev = 0; prev < holePolys.length; prev++) {
      const prevPoly = holePolys[prev];
      for (const pt of hPoly) {
        if (minDistSqToPoly2D(pt[0], pt[1], prevPoly) <= touchTolSq) {
          throw new SurfacePatchError('GEOMETRY', `hole loops ${prev} and ${hi} touch or coincide`);
        }
      }
      if (pointInPoly2D(hPoly[0][0], hPoly[0][1], prevPoly) || pointInPoly2D(prevPoly[0][0], prevPoly[0][1], hPoly)) {
        throw new SurfacePatchError('GEOMETRY', `hole loops ${prev} and ${hi} overlap or are nested`);
      }
      for (let i = 0; i < hPoly.length; i++) {
        const a = hPoly[i], b = hPoly[(i + 1) % hPoly.length];
        for (let j = 0; j < prevPoly.length; j++) {
          if (segsIntersect2D(a, b, prevPoly[j], prevPoly[(j + 1) % prevPoly.length], crossEps)) {
            throw new SurfacePatchError('GEOMETRY', `hole loops ${prev} and ${hi} intersect`);
          }
        }
      }
    }
    holePolys.push(hPoly);
  }
}

/** Build a valid single-face trimmed/untrimmed sheet B-rep from closed `segs`, optional `holeLoops`, and surface `S`. */
function assembleSingleFaceSheet(
  id: string,
  surface: Surface,
  _sense: 'forward' | 'reversed',
  analytic: AnalyticSurfaceDescriptor | undefined,
  segs: readonly LoopEdgeSeg[],
  tol: number,
  holeLoops?: readonly (readonly LoopEdgeSeg[])[],
  projectHolesToSurface = false,
): { brep: Brep; maxGap: number; resolvedSense: 'forward' | 'reversed' } {
  const n = segs.length;
  const vertices: BrepVertexInput[] = [];
  for (let i = 0; i < n; i++) {
    const prevEnd = segs[(i - 1 + n) % n].pEnd;
    const curStart = segs[i].pStart;
    vertices.push({ id: `${id}_v${i}`, point: midpoint3(prevEnd, curStart), tolerance: Math.max(tol, dist(prevEnd, curStart)) });
  }

  const evalEdgeSurfaceGap = (c: Curve): number => {
    const [t0, t1] = curveDomain(c);
    const nSamples = 24;
    let maxD = 0;
    for (let k = 0; k <= nSamples; k++) {
      const pt = evaluateCurve(c, t0 + ((t1 - t0) * k) / nSamples);
      maxD = Math.max(maxD, closestSurfacePointUV(surface, pt).dist);
    }
    return maxD;
  };

  let maxGap = 0;
  const edges: BrepEdgeInput[] = [];
  const uses: { edge: string; sense: 'forward' | 'reversed' }[] = [];
  for (let i = 0; i < n; i++) {
    const va = vertices[i], vb = vertices[(i + 1) % n];
    const cps = [...segs[i].curve.controlPoints];
    cps[0] = va.point;
    cps[cps.length - 1] = vb.point;
    const curve: Curve = { ...segs[i].curve, id: `${id}_e${i}`, controlPoints: cps };
    validateCurve(curve);
    const gap = evalEdgeSurfaceGap(curve);
    maxGap = Math.max(maxGap, gap);
    edges.push({
      id: curve.id,
      name: `${id}.edge${i}`,
      curve,
      vertices: [va.id, vb.id],
      tolerance: Math.max(tol, gap * 2),
    });
    uses.push(brepUse(curve.id, 'forward'));
  }

  // Orient face sense directly from outer loop Newell area vs surface center normal so `sense` always agrees with its outer loop.
  const loopArea = loopVectorArea(edges.map(e => ({ curve: e.curve, sense: 'forward' as const })));
  const surfN = surfaceFrameAt(
    surface,
    (surfaceDomain(surface).u[0] + surfaceDomain(surface).u[1]) * 0.5,
    (surfaceDomain(surface).v[0] + surfaceDomain(surface).v[1]) * 0.5,
    'forward',
  ).normal;
  const resolvedSense: 'forward' | 'reversed' = dot(loopArea, surfN) >= 0 ? 'forward' : 'reversed';

  const faceLoops: BrepLoopInput[] = [brepOuterLoop(uses)];

  if (holeLoops?.length) {
    for (let hi = 0; hi < holeLoops.length; hi++) {
      let hSegs: LoopEdgeSeg[] = holeLoops[hi].map(s => s);
      if (projectHolesToSurface) {
        // Lift each hole curve onto the curved thin-plate NURBS surface via dense closest-point projection.
        const projectedCorners = hSegs.map((s, si) => {
          const prevEnd = hSegs[(si - 1 + hSegs.length) % hSegs.length].pEnd;
          const mid = midpoint3(prevEnd, s.pStart);
          const proj = closestSurfacePointUV(surface, mid);
          return evaluateSurface(surface, proj.u, proj.v);
        });
        hSegs = hSegs.map((s, si) => {
          const [t0, t1] = curveDomain(s.curve);
          const isCurved = s.curve.degree > 1 || s.curve.controlPoints.length > 2;
          const nLift = isCurved ? 33 : 17;
          const cpCount = isCurved ? 17 : 9;
          const liftedPts: Point[] = [];
          for (let k = 0; k < nLift; k++) {
            if (k === 0) {
              liftedPts.push(projectedCorners[si]);
            } else if (k === nLift - 1) {
              liftedPts.push(projectedCorners[(si + 1) % hSegs.length]);
            } else {
              const p3 = evaluateCurve(s.curve, t0 + ((t1 - t0) * k) / (nLift - 1));
              const proj = closestSurfacePointUV(surface, p3);
              liftedPts.push(evaluateSurface(surface, proj.u, proj.v));
            }
          }
          const fitted = fitClampedCurve(liftedPts, `${id}_h${hi}_proj${si}`, cpCount);
          return {
            curve: fitted,
            pStart: projectedCorners[si],
            pEnd: projectedCorners[(si + 1) % hSegs.length],
          };
        });
      }

      // Inner hole loops MUST be oriented opposite to the outer loop (`dot(holeArea, loopArea) < 0`).
      const hArea = loopVectorArea(hSegs.map(s => ({ curve: s.curve, sense: 'forward' as const })));
      if (dot(hArea, loopArea) > 0) {
        const rev: LoopEdgeSeg[] = [];
        for (let i = hSegs.length - 1; i >= 0; i--) {
          const rc = curveReversed(hSegs[i].curve);
          const [t0, t1] = curveDomain(rc);
          rev.push({ curve: rc, pStart: evaluateCurve(rc, t0), pEnd: evaluateCurve(rc, t1) });
        }
        hSegs = rev;
      }

      const hn = hSegs.length;
      const hVerts: BrepVertexInput[] = [];
      for (let i = 0; i < hn; i++) {
        const prevEnd = hSegs[(i - 1 + hn) % hn].pEnd;
        const curStart = hSegs[i].pStart;
        const hv: BrepVertexInput = {
          id: `${id}_h${hi}_v${i}`,
          point: midpoint3(prevEnd, curStart),
          tolerance: Math.max(tol, dist(prevEnd, curStart)),
        };
        hVerts.push(hv);
        vertices.push(hv);
      }

      const hUses: { edge: string; sense: 'forward' | 'reversed' }[] = [];
      for (let i = 0; i < hn; i++) {
        const va = hVerts[i], vb = hVerts[(i + 1) % hn];
        const cps = [...hSegs[i].curve.controlPoints];
        cps[0] = va.point;
        cps[cps.length - 1] = vb.point;
        const curve: Curve = { ...hSegs[i].curve, id: `${id}_h${hi}_e${i}`, controlPoints: cps };
        validateCurve(curve);
        const gap = evalEdgeSurfaceGap(curve);
        maxGap = Math.max(maxGap, gap);
        edges.push({
          id: curve.id,
          name: `${id}.hole${hi}.edge${i}`,
          curve,
          vertices: [va.id, vb.id],
          tolerance: Math.max(tol, gap * 2),
        });
        hUses.push(brepUse(curve.id, 'forward'));
      }
      faceLoops.push(brepInnerLoop(hUses));
    }
  }

  const face: BrepFaceInput = {
    id: `${id}_f0`,
    name: `${id}.face0`,
    surface,
    sense: resolvedSense,
    ...(analytic ? { analytic } : {}),
    loops: faceLoops,
  };

  const brep = buildBrep({
    source: { family: 'surface-patch', id },
    vertices,
    edges,
    bodies: [{ id: `${id}_sheet`, kind: 'sheet', shells: [{ id: `${id}_shell`, closed: false, faces: [face] }] }],
    tolerance: Math.max(tol, maxGap),
  });
  normalizeBrepEdgeNames(brep);
  return { brep, maxGap, resolvedSense };
}

/**
 * Solve a coupled bicubic B-spline surface `(nu x nv)` minimizing thin-plate bending energy
 * subject to boundary C0 positional constraints and optional G1 normal-plane + tangent constraints.
 */
function solveThinPlateG1Bspline(
  id: string,
  nu: number,
  nv: number,
  constraints: readonly {
    u: number;
    v: number;
    pos: Point;
    posWeight: number;
    adjNormal?: Point;
    g1Weight?: number;
    inwardUV?: [number, number];
    targetTangent3?: Point;
    tangentWeight?: number;
  }[],
  anchorNormal: Point,
  anchorOrigin: Point,
  bulge?: { centerPos: Point; weight: number },
): Surface {
  const deg = 3;
  const knotsU = clampedUniformKnots(nu, deg, 0, 1);
  const knotsV = clampedUniformKnots(nv, deg, 0, 1);
  const nPoles = nu * nv;
  const nVars = nPoles * 3;
  const A = new Float64Array(nVars * nVars);
  const b = new Float64Array(nVars);

  const addOuterScalar = (coeffs: readonly { idx: number; w: number }[], target: number, weight: number, dim: number) => {
    for (let i = 0; i < coeffs.length; i++) {
      const ci = coeffs[i];
      const ri = ci.idx * 3 + dim;
      b[ri] += weight * ci.w * target;
      for (let j = 0; j < coeffs.length; j++) {
        const cj = coeffs[j];
        A[ri * nVars + (cj.idx * 3 + dim)] += weight * ci.w * cj.w;
      }
    }
  };
  const addCoupledNormal = (coeffs3: readonly { pole: number; nx: number; ny: number; nz: number }[], target: number, weight: number) => {
    for (let i = 0; i < coeffs3.length; i++) {
      const ci = coeffs3[i];
      const r = ci.pole * 3;
      const gix = ci.nx, giy = ci.ny, giz = ci.nz;
      b[r] += weight * gix * target;
      b[r + 1] += weight * giy * target;
      b[r + 2] += weight * giz * target;
      for (let j = 0; j < coeffs3.length; j++) {
        const cj = coeffs3[j];
        const c = cj.pole * 3;
        const gjx = cj.nx, gjy = cj.ny, gjz = cj.nz;
        A[r * nVars + c] += weight * gix * gjx;
        A[r * nVars + c + 1] += weight * gix * gjy;
        A[r * nVars + c + 2] += weight * gix * gjz;
        A[(r + 1) * nVars + c] += weight * giy * gjx;
        A[(r + 1) * nVars + c + 1] += weight * giy * gjy;
        A[(r + 1) * nVars + c + 2] += weight * giy * gjz;
        A[(r + 2) * nVars + c] += weight * giz * gjx;
        A[(r + 2) * nVars + c + 1] += weight * giz * gjy;
        A[(r + 2) * nVars + c + 2] += weight * giz * gjz;
      }
    }
  };

  // 1. Biharmonic thin-plate fairness integral sampled over interior grid.
  const qGrid = 14;
  const wFair = 1.0 / (qGrid * qGrid);
  for (let iu = 0; iu < qGrid; iu++) {
    const u = (iu + 0.5) / qGrid;
    const bu = bsplineBasisDers(knotsU, deg, nu, u, 2);
    for (let iv = 0; iv < qGrid; iv++) {
      const v = (iv + 0.5) / qGrid;
      const bv = bsplineBasisDers(knotsV, deg, nv, v, 2);
      const suu: { idx: number; w: number }[] = [];
      const suv: { idx: number; w: number }[] = [];
      const svv: { idx: number; w: number }[] = [];
      for (let ru = 0; ru <= deg; ru++) {
        const i = bu.span - deg + ru;
        for (let rv = 0; rv <= deg; rv++) {
          const j = bv.span - deg + rv;
          const idx = i * nv + j;
          suu.push({ idx, w: bu.ders[2][ru] * bv.ders[0][rv] });
          suv.push({ idx, w: bu.ders[1][ru] * bv.ders[1][rv] });
          svv.push({ idx, w: bu.ders[0][ru] * bv.ders[2][rv] });
        }
      }
      for (let dim = 0; dim < 3; dim++) {
        addOuterScalar(suu, 0, wFair, dim);
        addOuterScalar(suv, 0, 2 * wFair, dim);
        addOuterScalar(svv, 0, wFair, dim);
      }
    }
  }

  // Soft regularizer keeping unconstrained corner poles well-behaved in plane height.
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      const idx = i * nv + j;
      for (let dim = 0; dim < 3; dim++) {
        A[(idx * 3 + dim) * nVars + (idx * 3 + dim)] += 1e-6;
        b[idx * 3 + dim] += 1e-6 * anchorOrigin[dim];
      }
      // Subtle normal flattening far outside trimmed region
      const nDot = dot(anchorOrigin, anchorNormal);
      addCoupledNormal([{ pole: idx, nx: anchorNormal[0], ny: anchorNormal[1], nz: anchorNormal[2] }], nDot, 1e-4);
    }
  }

  // 2. Boundary C0 positions + optional G1 normal-plane & directional cross-tangent targets.
  for (const c of constraints) {
    const bu = bsplineBasisDers(knotsU, deg, nu, c.u, 1);
    const bv = bsplineBasisDers(knotsV, deg, nv, c.v, 1);
    const posCoeffs: { idx: number; w: number }[] = [];
    const suCoeffs: { idx: number; w: number }[] = [];
    const svCoeffs: { idx: number; w: number }[] = [];
    for (let ru = 0; ru <= deg; ru++) {
      const i = bu.span - deg + ru;
      for (let rv = 0; rv <= deg; rv++) {
        const j = bv.span - deg + rv;
        const idx = i * nv + j;
        posCoeffs.push({ idx, w: bu.ders[0][ru] * bv.ders[0][rv] });
        suCoeffs.push({ idx, w: bu.ders[1][ru] * bv.ders[0][rv] });
        svCoeffs.push({ idx, w: bu.ders[0][ru] * bv.ders[1][rv] });
      }
    }
    for (let dim = 0; dim < 3; dim++) {
      addOuterScalar(posCoeffs, c.pos[dim], c.posWeight, dim);
    }
    if (c.adjNormal && c.g1Weight && c.g1Weight > 0) {
      const N = c.adjNormal;
      if (c.inwardUV) {
        const [iu, iv] = c.inwardUV;
        const dm: { idx: number; w: number }[] = [];
        for (let k = 0; k < suCoeffs.length; k++) {
          dm.push({ idx: suCoeffs[k].idx, w: iu * suCoeffs[k].w + iv * svCoeffs[k].w });
        }
        addCoupledNormal(dm.map(x => ({ pole: x.idx, nx: x.w * N[0], ny: x.w * N[1], nz: x.w * N[2] })), 0, c.g1Weight);
        if (c.targetTangent3 && c.tangentWeight && c.tangentWeight > 0) {
          for (let dim = 0; dim < 3; dim++) {
            addOuterScalar(dm, c.targetTangent3[dim], c.tangentWeight, dim);
          }
        }
      } else {
        addCoupledNormal(suCoeffs.map(x => ({ pole: x.idx, nx: x.w * N[0], ny: x.w * N[1], nz: x.w * N[2] })), 0, c.g1Weight);
        addCoupledNormal(svCoeffs.map(x => ({ pole: x.idx, nx: x.w * N[0], ny: x.w * N[1], nz: x.w * N[2] })), 0, c.g1Weight);
      }
    }
  }

  if (bulge && bulge.weight > 0) {
    const bu = bsplineBasisDers(knotsU, deg, nu, 0.5, 0);
    const bv = bsplineBasisDers(knotsV, deg, nv, 0.5, 0);
    const coeffs: { idx: number; w: number }[] = [];
    for (let ru = 0; ru <= deg; ru++) {
      const i = bu.span - deg + ru;
      for (let rv = 0; rv <= deg; rv++) {
        const j = bv.span - deg + rv;
        coeffs.push({ idx: i * nv + j, w: bu.ders[0][ru] * bv.ders[0][rv] });
      }
    }
    for (let dim = 0; dim < 3; dim++) {
      addOuterScalar(coeffs, bulge.centerPos[dim], bulge.weight, dim);
    }
  }

  const sol = solveSpdSystem(A, b, nVars);
  const cps: Point[][] = Array.from({ length: nu }, (_, i) =>
    Array.from({ length: nv }, (__, j) => {
      const off = (i * nv + j) * 3;
      return [sol[off], sol[off + 1], sol[off + 2]] as Point;
    }),
  );
  const weights = Array.from({ length: nu }, () => new Array<number>(nv).fill(1));
  const surface: Surface = makeSurface(`${id}_s0`, deg, deg, knotsU, knotsV, cps, weights);
  validateSurface(surface);
  return surface;
}

/** Star-center quad Coons fallback for heavily non-planar folded N-sided loops (`N >= 3`). */
function buildStarQuadFallback(
  id: string,
  segs: readonly LoopEdgeSeg[],
  continuity: PatchContinuity,
  bulgeFactor: number,
  tol: number,
): SurfacePatchResult {
  const n = segs.length;
  const allMidPts: Point[] = [];
  const halfPts: Point[] = [];
  for (let i = 0; i < n; i++) {
    const [t0, t1] = curveDomain(segs[i].curve);
    const midT = (t0 + t1) * 0.5;
    halfPts.push(evaluateCurve(segs[i].curve, midT));
    for (const f of [0.25, 0.5, 0.75]) allMidPts.push(evaluateCurve(segs[i].curve, t0 + (t1 - t0) * f));
  }
  const plane = fitBestPlane(allMidPts);
  let center: Point = [0, 0, 0];
  for (const p of halfPts) center = add(center, p);
  center = div3(center, n);
  if (Math.abs(bulgeFactor) > 1e-6) {
    const radius = allMidPts.reduce((acc, p) => Math.max(acc, dist(p, center)), 1);
    center = addScaled(center, plane.normal, bulgeFactor * 0.25 * radius);
  }

  const vertices: BrepVertexInput[] = [];
  const edges: BrepEdgeInput[] = [];
  const faces: BrepFaceInput[] = [];

  const vCenterId = `${id}_vc`;
  vertices.push({ id: vCenterId, point: center, tolerance: tol });

  const vCornerIds: string[] = [];
  const vMidIds: string[] = [];
  for (let i = 0; i < n; i++) {
    vCornerIds.push(`${id}_vk${i}`);
    vertices.push({ id: `${id}_vk${i}`, point: segs[i].pStart, tolerance: tol });
    vMidIds.push(`${id}_vm${i}`);
    vertices.push({ id: `${id}_vm${i}`, point: halfPts[i], tolerance: tol });
  }

  // Split each boundary curve cleanly into first half [t0, mid] & second half [mid, t1], plus radial spoke from mid to center.
  const firstHalfIds: string[] = [];
  const secondHalfIds: string[] = [];
  const radialIds: string[] = [];
  for (let i = 0; i < n; i++) {
    const c = segs[i].curve;
    const [t0, t1] = curveDomain(c);
    const tm = (t0 + t1) * 0.5;
    const c1 = curvePiece(c, t0, tm, `${id}_eh1_${i}`);
    const c2 = curvePiece(c, tm, t1, `${id}_eh2_${i}`);
    edges.push({ id: c1.id, curve: c1, vertices: [vCornerIds[i], vMidIds[i]], tolerance: tol });
    edges.push({ id: c2.id, curve: c2, vertices: [vMidIds[i], vCornerIds[(i + 1) % n]], tolerance: tol });
    firstHalfIds.push(c1.id);
    secondHalfIds.push(c2.id);

    const rMid = addScaled(midpoint3(halfPts[i], center), plane.normal, bulgeFactor * 0.08 * dist(center, halfPts[i]));
    const spoke = fitClampedCurve([halfPts[i], midpoint3(halfPts[i], rMid), rMid, midpoint3(rMid, center), center], `${id}_er${i}`, 5);
    edges.push({ id: spoke.id, curve: spoke, vertices: [vMidIds[i], vCenterId], tolerance: tol });
    radialIds.push(spoke.id);
  }

  // Build N Coons bilinear/bicubic quad faces meeting at center.
  const edgeMap = indexFieldById(edges, 'curve');
  const edgeGapById = new Map<string, number>();
  let maxBoundaryGap = 0;
  const evalEdgeGap = (surf: Surface, c: Curve): number => {
    const [a, b] = curveDomain(c);
    let maxD = 0;
    for (let k = 0; k <= 8; k++) {
      const pt = evaluateCurve(c, a + ((b - a) * k) / 8);
      maxD = Math.max(maxD, closestSurfacePointUV(surf, pt).dist);
    }
    return maxD;
  };

  const quadMeta: { surf: Surface; sense: 'forward' | 'reversed'; prevSegIdx: number; curSegIdx: number }[] = [];
  for (let i = 0; i < n; i++) {
    const prev = (i - 1 + n) % n;
    // Quad edges CCW around corner i:
    // v=0 (u: 0->1): secondHalf(prev) (vm[prev] -> vk[i])
    // u=1 (v: 0->1): firstHalf(i)     (vk[i] -> vm[i])
    // v=1 (u: 0->1): rev(radial(i))   (vc -> vm[i])
    // u=0 (v: 0->1): radial(prev)     (vm[prev] -> vc)
    const cS = edgeMap.get(secondHalfIds[prev])!; // u: 0->1 (vm[prev] -> vk[i])
    const cE = edgeMap.get(firstHalfIds[i])!;     // v: 0->1 (vk[i] -> vm[i])
    const cN = curveReversed(edgeMap.get(radialIds[i])!); // u: 0->1 (vc -> vm[i])
    const cW = edgeMap.get(radialIds[prev])!;     // v: 0->1 (vm[prev] -> vc)

    const evalNorm = (c: Curve, u: number) => {
      const [a, b] = curveDomain(c);
      return evaluateCurve(c, a + (b - a) * u);
    };
    const nu = 10, nv = 10;
    const constraints: {
      u: number; v: number; pos: Point; posWeight: number;
      adjNormal?: Point; g1Weight?: number; inwardUV?: [number, number];
      targetTangent3?: Point; tangentWeight?: number;
    }[] = [];
    for (let k = 0; k < 10; k++) {
      const f = k / 9;
      constraints.push({ u: f, v: 0, pos: evalNorm(cS, f), posWeight: 1e6 });
      constraints.push({ u: 1, v: f, pos: evalNorm(cE, f), posWeight: 1e6 });
      // cN is already oriented vc -> vm[i] so u: 0->1 tracks vc -> vm[i] cleanly without bowtie fold (#3759).
      constraints.push({ u: f, v: 1, pos: evalNorm(cN, f), posWeight: 1e6 });
      constraints.push({ u: 0, v: f, pos: evalNorm(cW, f), posWeight: 1e6 });
    }
    const surf = solveThinPlateG1Bspline(`${id}_q${i}`, nu, nv, constraints, plane.normal, center);

    const quadUses: { edge: string; sense: 'forward' | 'reversed' }[] = [
      brepUse(secondHalfIds[prev], 'forward'),
      brepUse(firstHalfIds[i], 'forward'),
      brepUse(radialIds[i], 'forward'),
      brepUse(radialIds[prev], 'reversed'),
    ];
    for (const u of quadUses) {
      const g = evalEdgeGap(surf, edgeMap.get(u.edge)!);
      maxBoundaryGap = Math.max(maxBoundaryGap, g);
      edgeGapById.set(u.edge, Math.max(edgeGapById.get(u.edge) ?? 0, g));
    }

    const loopArea = loopVectorArea(quadUses.map(u => ({ curve: edgeMap.get(u.edge)!, sense: u.sense })));
    const surfN = surfaceFrameAt(surf, 0.5, 0.5, 'forward').normal;
    const sense: 'forward' | 'reversed' = dot(loopArea, surfN) >= 0 ? 'forward' : 'reversed';
    quadMeta.push({ surf, sense, prevSegIdx: prev, curSegIdx: i });

    faces.push({
      id: `${id}_fq${i}`,
      name: `${id}.face${i}`,
      surface: surf,
      sense,
      loops: [brepOuterLoop(quadUses)],
    });
  }

  const adjustedEdges: BrepEdgeInput[] = edges.map(e => {
    const g = edgeGapById.get(e.id) ?? 0;
    return { ...e, tolerance: Math.max(tol, g * 1.25) };
  });

  const brep = buildBrep({
    source: { family: 'surface-patch', id },
    vertices,
    edges: adjustedEdges,
    bodies: [{ id: `${id}_sheet`, kind: 'sheet', shells: [{ id: `${id}_shell`, closed: false, faces }] }],
    tolerance: Math.max(tol, maxBoundaryGap),
  });
  normalizeBrepEdgeNames(brep);
  const strict = checkBrepStrict(brep);
  if (!strict.valid) {
    throw new SurfacePatchError('GEOMETRY', `star-center patch fallback failed strict check: ${strict.issues[0]}`);
  }

  // Measure real signed normal deviation against any adjacent boundary faces (#3759).
  let maxNormalDeviationDeg = 0;
  for (const qm of quadMeta) {
    const prevSeg = segs[qm.prevSegIdx];
    if (prevSeg.adj) {
      for (const u of [0.65, 0.85]) {
        const s = adjSampleOnEdge(prevSeg, u, center, tol);
        if (!s.adjNormal) continue;
        const proj = closestSurfacePointUV(qm.surf, s.point);
        const patchN = surfaceFrameAt(qm.surf, proj.u, proj.v, qm.sense).normal;
        const deg = (Math.acos(clamp(dot(patchN, s.adjNormal), -1, 1)) * 180) / Math.PI;
        if (deg > maxNormalDeviationDeg) maxNormalDeviationDeg = deg;
      }
    }
    const curSeg = segs[qm.curSegIdx];
    if (curSeg.adj) {
      for (const u of [0.15, 0.35]) {
        const s = adjSampleOnEdge(curSeg, u, center, tol);
        if (!s.adjNormal) continue;
        const proj = closestSurfacePointUV(qm.surf, s.point);
        const patchN = surfaceFrameAt(qm.surf, proj.u, proj.v, qm.sense).normal;
        const deg = (Math.acos(clamp(dot(patchN, s.adjNormal), -1, 1)) * 180) / Math.PI;
        if (deg > maxNormalDeviationDeg) maxNormalDeviationDeg = deg;
      }
    }
  }

  return {
    brep,
    report: {
      continuityRequested: continuity,
      continuityAchieved: 'C0',
      sides: segs.length,
      faces: faces.length,
      planar: false,
      maxBoundaryGap,
      maxNormalDeviationDeg,
    },
  };
}

/** Create a C0 or G1 surface patch covering a closed 2..N-sided edge or curve loop. */
export function surfacePatch(options: SurfacePatchOptions): SurfacePatchResult {
  const id = options.id ?? 'surface_patch';
  const continuity: PatchContinuity = options.continuity ?? 'C0';
  const bulge = options.bulge ?? 0;
  if (!(isFiniteNum(bulge) && Math.abs(bulge) <= 2)) {
    throw new SurfacePatchError('PARAMETER', 'bulge must be between -2 and 2');
  }
  const baseTol = options.tolerance ?? linearToleranceMM(10);
  const { segs, scaleSize } = buildClosedLoop(options, baseTol);
  const tol = options.tolerance ?? linearToleranceMM(scaleSize);

  const samplePts: Point[] = [];
  for (const s of segs) {
    const [t0, t1] = curveDomain(s.curve);
    for (let k = 0; k < 10; k++) samplePts.push(evaluateCurve(s.curve, t0 + ((t1 - t0) * k) / 10));
  }
  const plane = fitBestPlane(samplePts);
  const center = plane.origin;

  const holeSegsList: LoopEdgeSeg[][] = [];
  if (options.holeCurves?.length) {
    for (const hc of options.holeCurves) {
      holeSegsList.push(buildClosedLoop({ curves: hc }, baseTol).segs);
    }
    const holePlaneTol = Math.max(tol * 50, 5e-4 * scaleSize);
    validatePatchHoleLoops(segs, holeSegsList, center, plane.e1, plane.e2, plane.normal, holePlaneTol);
  }

  // Check if G1 constraints align strictly non-coplanar with the loop plane.
  const hasAdj = segs.some(s => s.adj !== undefined);
  let coplanarAdj = true;
  if (hasAdj && continuity === 'G1') {
    for (const s of segs) {
      if (!s.adj) continue;
      const info = adjSampleOnEdge(s, 0.5, center, tol);
      if (info.adjNormal && Math.abs(dot(info.adjNormal, plane.normal)) < Math.cos((0.5 * Math.PI) / 180)) {
        coplanarAdj = false;
        break;
      }
    }
  }

  const tryPlanarCap = (): SurfacePatchResult | undefined => {
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const p of samplePts) {
      const d = sub(p, center);
      const uu = dot(d, plane.e1), vv = dot(d, plane.e2);
      if (uu < u0) u0 = uu; if (uu > u1) u1 = uu;
      if (vv < v0) v0 = vv; if (vv > v1) v1 = vv;
    }
    const pad = Math.max(1, 0.1 * Math.max(u1 - u0, v1 - v0));
    const { surface, analytic } = buildPlaneSurface(`${id}_s0`, center, plane.e1, plane.e2, u0 - pad, u1 + pad, v0 - pad, v1 + pad);
    const { brep, maxGap, resolvedSense } = assembleSingleFaceSheet(
      id,
      surface,
      'forward',
      analytic,
      segs,
      tol,
      holeSegsList.length ? holeSegsList : undefined,
      false,
    );
    const strict = checkBrepStrict(brep);
    if (!strict.valid) return undefined;
    const maxNormalDeviationDeg = hasAdj ? measureSeamNormalDeviation(surface, resolvedSense, segs, center, tol) : 0;
    return {
      brep,
      report: {
        continuityRequested: continuity,
        continuityAchieved: continuity === 'G1' && (!hasAdj || maxNormalDeviationDeg <= 2.5) ? 'G1' : 'C0',
        sides: segs.length,
        faces: 1,
        planar: true,
        maxBoundaryGap: maxGap,
        maxNormalDeviationDeg,
      },
    };
  };

  // Case 1: Planar loop with zero bulge and (C0 or coplanar G1).
  const isPlanar = plane.maxDeviation <= Math.max(tol * 20, 2e-4 * scaleSize);
  if (isPlanar && Math.abs(bulge) <= 1e-9 && (continuity === 'C0' || !hasAdj || coplanarAdj)) {
    const planarRes = tryPlanarCap();
    if (planarRes) return planarRes;
  }

  // Align plane.normal consistently with adjacent face normals if G1 edges exist.
  let meanAdjNormal = plane.normal;
  if (hasAdj) {
    let sumN: Point = [0, 0, 0];
    for (const s of segs) {
      if (!s.adj) continue;
      const n = adjSampleOnEdge(s, 0.5, center, tol).adjNormal;
      if (n) sumN = add(sumN, n);
    }
    if (len(sumN) > 1e-9) {
      meanAdjNormal = unit(sumN);
      if (dot(meanAdjNormal, plane.normal) < 0) {
        // Flip e2 to match normal = e1 x e2 orientation with meanAdjNormal.
        plane.normal = neg(plane.normal);
      }
    }
  }
  const e1 = unit(subScaled(plane.e1, plane.normal, dot(plane.e1, plane.normal)));
  const e2 = unitCross(plane.normal, e1);

  // Case 2: 4-sided loop -> direct [0, 1] x [0, 1] thin-plate + G1 Hermite-Coons cubic NURBS surface!
  if (segs.length === 4) {
    const constraints: {
      u: number; v: number; pos: Point; posWeight: number;
      adjNormal?: Point; g1Weight?: number; inwardUV?: [number, number];
      targetTangent3?: Point; tangentWeight?: number;
    }[] = [];
    // Side parameters in [0,1]^2:
    // side 0: (f, 0), inwardUV=(0, +1)
    // side 1: (1, f), inwardUV=(-1, 0)
    // side 2: (1-f, 1), inwardUV=(0, -1)
    // side 3: (0, 1-f), inwardUV=(+1, 0)
    const sideSpans = [
      dist(segs[0].pEnd, segs[0].pStart),
      dist(segs[1].pEnd, segs[1].pStart),
      dist(segs[2].pEnd, segs[2].pStart),
      dist(segs[3].pEnd, segs[3].pStart),
    ];
    const sideCrossScale = [sideSpans[1], sideSpans[0], sideSpans[3], sideSpans[2]];
    const nSamp = 14;

    for (let si = 0; si < 4; si++) {
      const seg = segs[si];
      const inwardUV: [number, number] = si === 0 ? [0, 1] : si === 1 ? [-1, 0] : si === 2 ? [0, -1] : [1, 0];
      for (let k = 0; k < nSamp; k++) {
        const f = k / (nSamp - 1);
        const uv: [number, number] = si === 0 ? [f, 0] : si === 1 ? [1, f] : si === 2 ? [1 - f, 1] : [0, 1 - f];
        const s = adjSampleOnEdge(seg, f, center, tol);
        // Smooth C2 Hermite taper toward corners prevents step-function twist pinching on orthogonal box shells (#5329).
        const edgeDist = Math.min(f, 1 - f);
        const tCorner = Math.min(1, edgeDist / 0.22);
        const cornerWeight = tCorner * tCorner * (3 - 2 * tCorner);
        const useG1 = continuity === 'G1' && cornerWeight > 1e-4 && s.adjNormal !== undefined;
        constraints.push({
          u: uv[0],
          v: uv[1],
          pos: s.point,
          posWeight: 5e7,
          ...(useG1 ? {
            adjNormal: s.adjNormal,
            g1Weight: 5e4 * cornerWeight,
            inwardUV,
            targetTangent3: scale(s.inward!, Math.max(tol, sideCrossScale[si])),
            tangentWeight: 25 * cornerWeight,
          } : {}),
        });
      }
    }

    const bulgeCfg = Math.abs(bulge) > 1e-6
      ? { centerPos: addScaled(center, plane.normal, bulge * 0.25 * scaleSize), weight: 5e2 }
      : undefined;

    const maxAllowedGap = Math.max(tol * 50, 5e-4 * scaleSize);
    for (const gridN of [12, 16]) {
      const surf = solveThinPlateG1Bspline(id, gridN, gridN, constraints, plane.normal, center, bulgeCfg);
      // Determine natural face sense matching positive (e1 x e2) or meanAdjNormal at center.
      const nCenter = surfaceFrameAt(surf, 0.5, 0.5, 'forward').normal;
      const sense: 'forward' | 'reversed' = dot(nCenter, plane.normal) >= 0 ? 'forward' : 'reversed';
      const { brep, maxGap, resolvedSense } = assembleSingleFaceSheet(
        id,
        surf,
        sense,
        undefined,
        segs,
        tol,
        holeSegsList.length ? holeSegsList : undefined,
        holeSegsList.length > 0,
      );
      const strict = checkBrepStrict(brep);
      if (strict.valid && maxGap <= maxAllowedGap) {
        const maxNormalDeviationDeg = hasAdj ? measureSeamNormalDeviation(surf, resolvedSense, segs, center, tol) : 0;
        const achieved: PatchContinuity = continuity === 'G1' && (!hasAdj || maxNormalDeviationDeg <= 2.5) ? 'G1' : 'C0';
        return {
          brep,
          report: {
            continuityRequested: continuity,
            continuityAchieved: achieved,
            sides: 4,
            faces: 1,
            planar: false,
            maxBoundaryGap: maxGap,
            maxNormalDeviationDeg,
          },
        };
      }
    }
  }

  // Case 3: General N-sided loop (`N = 2, 3, 5, 6, ...` or 4-sided fallback):
  // Project boundaries onto PCA frame normalized into [0.1, 0.9]^2 and fit trimmed biharmonic cubic NURBS.
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  const proj2 = (p: Point): [number, number] => {
    const d = sub(p, center);
    return [dot(d, e1), dot(d, e2)];
  };
  for (const p of samplePts) {
    const [u, v] = proj2(p);
    if (u < uMin) uMin = u; if (u > uMax) uMax = u;
    if (v < vMin) vMin = v; if (v > vMax) vMax = v;
  }
  const du = Math.max(1e-3, uMax - uMin);
  const dv = Math.max(1e-3, vMax - vMin);
  const toNormUV = (p: Point): [number, number] => {
    const [u, v] = proj2(p);
    return [0.12 + 0.76 * ((u - uMin) / du), 0.12 + 0.76 * ((v - vMin) / dv)];
  };

  const constraintsN: {
    u: number; v: number; pos: Point; posWeight: number;
    adjNormal?: Point; g1Weight?: number; inwardUV?: [number, number];
    targetTangent3?: Point; tangentWeight?: number;
  }[] = [];
  const nPerSeg = clamp(Math.ceil(60 / segs.length), 8, 18);
  for (const seg of segs) {
    for (let k = 0; k < nPerSeg; k++) {
      const f = k / nPerSeg;
      const s = adjSampleOnEdge(seg, f, center, tol);
      const [nuCoord, nvCoord] = toNormUV(s.point);
      const useG1 = continuity === 'G1' && s.adjNormal !== undefined;
      let inwardUV: [number, number] | undefined;
      let tangentTarget: Point | undefined;
      if (useG1 && s.inward) {
        const iu = (dot(s.inward, e1) / du) * 0.76;
        const iv = (dot(s.inward, e2) / dv) * 0.76;
        const mLen = Math.hypot(iu, iv);
        if (mLen > 1e-9) {
          inwardUV = [iu / mLen, iv / mLen];
          const avgScale = 0.5 * (du + dv) / 0.76;
          tangentTarget = scale(s.inward, avgScale);
        }
      }
      constraintsN.push({
        u: nuCoord,
        v: nvCoord,
        pos: s.point,
        posWeight: 2e6,
        ...(useG1 ? {
          adjNormal: s.adjNormal,
          g1Weight: 6e5,
          ...(inwardUV && tangentTarget ? { inwardUV, targetTangent3: tangentTarget, tangentWeight: 10 } : {}),
        } : {}),
      });
    }
  }

  const bulgeCfgN = Math.abs(bulge) > 1e-6
    ? { centerPos: addScaled(center, plane.normal, bulge * 0.25 * scaleSize), weight: 5e2 }
    : undefined;

  for (const gridN of [14, 16]) {
    const surf = solveThinPlateG1Bspline(id, gridN, gridN, constraintsN, plane.normal, center, bulgeCfgN);
    const nCenter = surfaceFrameAt(surf, 0.5, 0.5, 'forward').normal;
    const sense: 'forward' | 'reversed' = dot(nCenter, plane.normal) >= 0 ? 'forward' : 'reversed';
    const { brep, maxGap, resolvedSense } = assembleSingleFaceSheet(
      id,
      surf,
      sense,
      undefined,
      segs,
      tol,
      holeSegsList.length ? holeSegsList : undefined,
      holeSegsList.length > 0,
    );
    const strict = checkBrepStrict(brep);
    if (strict.valid && maxGap <= Math.max(tol * 50, 5e-4 * scaleSize)) {
      const maxNormalDeviationDeg = hasAdj ? measureSeamNormalDeviation(surf, resolvedSense, segs, center, tol) : 0;
      const achieved: PatchContinuity = continuity === 'G1' && (!hasAdj || maxNormalDeviationDeg <= 2.5) ? 'G1' : 'C0';
      if (isPlanar && Math.abs(bulge) <= 1e-9 && continuity === 'G1' && achieved === 'C0') {
        break;
      }
      return {
        brep,
        report: {
          continuityRequested: continuity,
          continuityAchieved: achieved,
          sides: segs.length,
          faces: 1,
          planar: false,
          maxBoundaryGap: maxGap,
          maxNormalDeviationDeg,
        },
      };
    }
  }

  if (isPlanar && Math.abs(bulge) <= 1e-9) {
    const planarRes = tryPlanarCap();
    if (planarRes) return planarRes;
  }

  if (holeSegsList.length > 0) {
    throw new SurfacePatchError('GEOMETRY', 'unable to construct a strictly valid holed patch surface for the given loop');
  }
  if (segs.length >= 3) {
    return buildStarQuadFallback(id, segs, continuity, bulge, tol);
  }
  throw new SurfacePatchError('GEOMETRY', 'unable to construct a strictly valid patch surface for the given 2-sided loop');
}
