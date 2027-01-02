// Blend Surface (layer 3 feature):
// Builds a smooth G0 (Position), G1 (Tangent / cubic Bézier), or G2 (Curvature / quintic Bézier)
// NURBS transition surface bridging two open edge chains or two closed edge loops on one or two
// bodies, matching adjacent face outward tangents and normal curvatures with adjustable Bulge 1/2.
import { KernelError } from '../core/barocss-error.js';
import { boehmInsertOnceND, curveDomain, evaluateCurve, evaluateSurface, surfaceDomain, validateSurface, makeSurface } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, dotSub, clamp, dir3, neg, lenSq, clone3 } from '../core/vec3.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import { buildBrep, nurbsOf as surfaceOfFace, type Brep, type BrepFace, type BrepFaceInput, forEachFaceCoedge, isForward, checkBrepStrict, brepOuterLoop, brepUse } from '../brep/brep-core.js';
import { curveReversed } from '../nurbs/curves/curve-segment.js';
import {
  closestSurfacePointUV, curveTangentAt, fitSplinePoles3D, isoCurveFromGrid, normalizeBrepEdgeNames, solveLinear3D as solveLinear3DShared, surfaceFrameAt,
  type BrepBodyInput, type BrepEdgeInput, type BrepVertexInput,
} from '../brep/freeform-surface-utils.js';
import type { Curve, Point, Surface } from '../types.js';
import { indexById, indexFieldById, appendToMapArray } from '../core/kernel-ssot-utils.js';

export type BlendContinuity = 'g0' | 'g1' | 'g2';

export interface BlendSideInput {
  readonly body?: string;
  readonly brep: Brep;
  readonly edges: readonly string[];
  readonly referenceFace?: string;
}

export interface BlendSurfaceOptions {
  readonly id?: string;
  readonly sideA: BlendSideInput;
  readonly sideB: BlendSideInput;
  readonly continuity?: BlendContinuity;
  readonly bulge1?: number;
  readonly bulge2?: number;
  readonly flipA?: boolean;
  readonly flipB?: boolean;
  readonly reverse?: boolean;
  readonly tolerance?: number;
}

export interface BlendSurfaceReport {
  readonly faceCount: number;
  readonly edgeCount: number;
  readonly closedLoop: boolean;
  readonly continuity: BlendContinuity;
  readonly bulge1: number;
  readonly bulge2: number;
  readonly maxG1AngleDeg: number;
}

export interface BlendSurfaceResult {
  readonly brep: Brep;
  readonly report: BlendSurfaceReport;
}

export class BlendSurfaceError extends KernelError {
  constructor(readonly refusal: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'GEOMETRY', detail: string) {
    super(`blend surface: ${detail}`, { code: refusal });
    this.name = 'BlendSurfaceError';
  }
}

const KNOTS_G0: readonly number[] = Object.freeze([0, 0, 1, 1]);
const KNOTS_G1: readonly number[] = Object.freeze([0, 0, 0, 0, 1, 1, 1, 1]);
const KNOTS_G2: readonly number[] = Object.freeze([0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1]);
const REV_CHOICES: readonly boolean[] = Object.freeze([false, true]);
const G1_EVAL_U_SAMPLES: readonly number[] = Object.freeze([0.1, 0.5, 0.9]);
const CORNER_COS_THRESHOLD = Math.cos((2 * Math.PI) / 180);
const FACE_CREASE_COS_THRESHOLD = Math.cos((5 * Math.PI) / 180);
const PERIODIC_SPANS_PER_STRIP = 8;
const SINGLE_STRIP_POINTS = 13;
const MULTI_RUN_SPANS_PER_STRIP = 8;

interface ChainSeg {
  readonly curve: Curve;
  readonly pStart: Point;
  readonly pEnd: Point;
  readonly adjFace?: {
    readonly face: BrepFace;
    readonly surface: Surface;
    /** True when the oriented chain segment runs in the same direction as this face's coedge. */
    readonly sameAsCoedge: boolean;
  };
}

interface SideSample {
  readonly point: Point;
  readonly edgeTangent: Point;
  readonly normal: Point;
  /** Outward tangent leaving the adjacent face, with flipOutward applied. */
  readonly outward: Point;
  /** True geometric outward tangent leaving the adjacent face (before flipOutward). */
  readonly trueOutward: Point;
  readonly curvature: number;
  readonly hasFace: boolean;
}

interface FaceUseOption {
  readonly face: BrepFace;
  readonly surface: Surface;
  readonly edgeForward: boolean;
}

function wrap01(t: number): number {
  const w = ((t % 1) + 1) % 1;
  return w >= 1 - 1e-15 ? 0 : w;
}

function clamp01(t: number): number {
  return t <= 0 ? 0 : t >= 1 ? 1 : t;
}

function evalFaceFrameOnCurve(
  curve: Curve,
  u: number,
  faceOpt: FaceUseOption,
  sameAsCoedge: boolean,
  probeStep: number,
): { normal: Point; outward: Point; tangent: Point; valid: boolean } {
  const pt = evaluateCurve(curve, u);
  const rawTan = curveTangentAt(curve, u);
  const tangent: Point = len(rawTan) > 1e-12 ? unit(rawTan) : [1, 0, 0];
  const { face, surface } = faceOpt;
  const uv = closestSurfacePointUV(surface, pt);
  const frame = surfaceFrameAt(surface, uv.u, uv.v);
  const faceSign = face.sense === 'reversed' ? -1 : 1;
  const normal: Point = scale(frame.normal, faceSign);
  const coedgeDir = sameAsCoedge ? tangent : neg(tangent);
  let outVec = cross(coedgeDir, normal);
  if (len(outVec) <= 1e-9) {
    return { normal, outward: [0, 0, 0], tangent, valid: false };
  }
  outVec = unit(outVec);

  const probePlus = addScaled(pt, outVec, probeStep);
  const probeMinus = addScaled(pt, outVec, -probeStep);
  const uvPlus = closestSurfacePointUV(surface, probePlus);
  const uvMinus = closestSurfacePointUV(surface, probeMinus);
  const dPlus = dist(evaluateSurface(surface, uvPlus.u, uvPlus.v), probePlus);
  const dMinus = dist(evaluateSurface(surface, uvMinus.u, uvMinus.v), probeMinus);
  if (dPlus + 1e-4 < dMinus) {
    outVec = neg(outVec);
  }
  return { normal, outward: outVec, tangent, valid: true };
}

function selectConsistentFacesForChain(
  ordered: readonly {
    curve: Curve;
    pStart: Point;
    pEnd: Point;
    reversed: boolean;
    faceOpts: readonly FaceUseOption[];
  }[],
  closed: boolean,
  referenceFace: string | undefined,
): (FaceUseOption | undefined)[] {
  const n = ordered.length;
  if (n === 0) return [];

  // 1. When referenceFace is omitted, prefer a face shared by ALL segments in the chain.
  if (!referenceFace && ordered[0].faceOpts.length > 0) {
    for (const cand of ordered[0].faceOpts) {
      if (ordered.every(seg => seg.faceOpts.some(o => o.face.id === cand.face.id))) {
        return ordered.map(seg => seg.faceOpts.find(o => o.face.id === cand.face.id));
      }
    }
  }

  // Single segment or every segment has <= 1 face option: trivial selection.
  if (n === 1 || ordered.every(seg => seg.faceOpts.length <= 1)) {
    return ordered.map(seg => seg.faceOpts[0]);
  }

  // 2. No single globally shared face: choose the sequence of adjacent faces maximizing
  // normal & same-side outward continuity across neighboring segment junctions via exact DP.
  const segIndicesWithFaces: number[] = [];
  for (let i = 0; i < n; i++) {
    if (ordered[i].faceOpts.length > 0) segIndicesWithFaces.push(i);
  }
  if (segIndicesWithFaces.length === 0) return new Array<FaceUseOption | undefined>(n).fill(undefined);

  const m = segIndicesWithFaces.length;
  const startFrames: { normal: Point; outward: Point; tangent: Point; valid: boolean }[][] = [];
  const endFrames: { normal: Point; outward: Point; tangent: Point; valid: boolean }[][] = [];

  for (let idx = 0; idx < m; idx++) {
    const seg = ordered[segIndicesWithFaces[idx]];
    const [t0, t1] = curveDomain(seg.curve);
    const chord = dist(seg.pEnd, seg.pStart);
    const probeStep = clamp(chord * 0.01, 0.02, 0.5);
    const sf: { normal: Point; outward: Point; tangent: Point; valid: boolean }[] = [];
    const ef: { normal: Point; outward: Point; tangent: Point; valid: boolean }[] = [];
    for (const opt of seg.faceOpts) {
      const sameAsCoedge = seg.reversed ? !opt.edgeForward : opt.edgeForward;
      sf.push(evalFaceFrameOnCurve(seg.curve, t0, opt, sameAsCoedge, probeStep));
      ef.push(evalFaceFrameOnCurve(seg.curve, t1, opt, sameAsCoedge, probeStep));
    }
    startFrames.push(sf);
    endFrames.push(ef);
  }

  const transitionScore = (aIdx: number, optA: number, bIdx: number, optB: number): number => {
    const segA = ordered[segIndicesWithFaces[aIdx]];
    const segB = ordered[segIndicesWithFaces[bIdx]];
    const fA = endFrames[aIdx][optA];
    const fB = startFrames[bIdx][optB];
    let score = segA.faceOpts[optA].face.id === segB.faceOpts[optB].face.id ? 0.25 : 0;
    if (!fA.valid || !fB.valid) return score;
    score += 2.0 * dot(fA.normal, fB.normal);
    const sideA = dot(fA.outward, cross(fA.tangent, fA.normal));
    const sideB = dot(fB.outward, cross(fB.tangent, fB.normal));
    score += sideA * sideB >= 0 ? 1.0 : -1.0;
    if (dot(fA.tangent, fB.tangent) > CORNER_COS_THRESHOLD) {
      score += 0.5 * dot(fA.outward, fB.outward);
    }
    return score;
  };

  const chosenOpt = new Array<number>(m).fill(0);
  if (m === 1) {
    chosenOpt[0] = 0;
  } else if (closed && segIndicesWithFaces.length === n) {
    let bestTotal = -Infinity;
    let bestPath = new Array<number>(m).fill(0);
    const k0Count = ordered[segIndicesWithFaces[0]].faceOpts.length;
    for (let startOpt = 0; startOpt < k0Count; startOpt++) {
      const dp: number[][] = Array.from({ length: m }, (_, idx) =>
        new Array<number>(ordered[segIndicesWithFaces[idx]].faceOpts.length).fill(-Infinity));
      const parent: number[][] = Array.from({ length: m }, (_, idx) =>
        new Array<number>(ordered[segIndicesWithFaces[idx]].faceOpts.length).fill(0));
      dp[0][startOpt] = 0;
      for (let i = 1; i < m; i++) {
        const curCount = dp[i].length;
        const prevCount = dp[i - 1].length;
        for (let c = 0; c < curCount; c++) {
          for (let p = 0; p < prevCount; p++) {
            if (!Number.isFinite(dp[i - 1][p])) continue;
            const cand = dp[i - 1][p] + transitionScore(i - 1, p, i, c);
            if (cand > dp[i][c]) {
              dp[i][c] = cand;
              parent[i][c] = p;
            }
          }
        }
      }
      const lastCount = dp[m - 1].length;
      for (let last = 0; last < lastCount; last++) {
        if (!Number.isFinite(dp[m - 1][last])) continue;
        const totalScore = dp[m - 1][last] + transitionScore(m - 1, last, 0, startOpt);
        if (totalScore > bestTotal) {
          bestTotal = totalScore;
          const path = new Array<number>(m).fill(0);
          let cur = last;
          for (let i = m - 1; i >= 0; i--) {
            path[i] = cur;
            cur = parent[i][cur];
          }
          bestPath = path;
        }
      }
    }
    for (let i = 0; i < m; i++) chosenOpt[i] = bestPath[i];
  } else {
    const dp: number[][] = Array.from({ length: m }, (_, idx) =>
      new Array<number>(ordered[segIndicesWithFaces[idx]].faceOpts.length).fill(-Infinity));
    const parent: number[][] = Array.from({ length: m }, (_, idx) =>
      new Array<number>(ordered[segIndicesWithFaces[idx]].faceOpts.length).fill(0));
    for (let c = 0; c < dp[0].length; c++) dp[0][c] = 0;
    for (let i = 1; i < m; i++) {
      const curCount = dp[i].length;
      const prevCount = dp[i - 1].length;
      for (let c = 0; c < curCount; c++) {
        for (let p = 0; p < prevCount; p++) {
          const cand = dp[i - 1][p] + transitionScore(i - 1, p, i, c);
          if (cand > dp[i][c]) {
            dp[i][c] = cand;
            parent[i][c] = p;
          }
        }
      }
    }
    let bestLast = 0;
    for (let c = 1; c < dp[m - 1].length; c++) {
      if (dp[m - 1][c] > dp[m - 1][bestLast]) bestLast = c;
    }
    let cur = bestLast;
    for (let i = m - 1; i >= 0; i--) {
      chosenOpt[i] = cur;
      cur = parent[i][cur];
    }
  }

  const result = new Array<FaceUseOption | undefined>(n).fill(undefined);
  for (let idx = 0; idx < m; idx++) {
    const si = segIndicesWithFaces[idx];
    result[si] = ordered[si].faceOpts[chosenOpt[idx]];
  }
  return result;
}

function buildOrderedSideChain(side: BlendSideInput, label: string, tol: number): { segs: ChainSeg[]; closed: boolean } {
  const { brep, edges: requested, referenceFace } = side;
  if (!requested.length) throw new BlendSurfaceError('INPUT', `select at least one edge for ${label}`);

  const loopById = indexById(brep.loops);
  const ceById = indexById(brep.coedges);
  const faceUsesByEdge = new Map<string, FaceUseOption[]>();
  for (const face of brep.faces) {
    const surf = surfaceOfFace(face, 'blend surface');
    forEachFaceCoedge(face, loopById, ceById, ce => { const entry: FaceUseOption = { face, surface: surf, edgeForward: isForward(ce) };
        appendToMapArray(faceUsesByEdge, ce.edge, entry); });
  }

  const seenIds = new Set<string>();
  const rawSegs: {
    curve: Curve;
    p0: Point;
    p1: Point;
    faceOpts: FaceUseOption[];
  }[] = [];

  for (const req of requested) {
    const matched = brep.edges.filter(e => e.name === req || e.id === req);
    if (!matched.length) throw new BlendSurfaceError('REFERENCE', `edge ${req} does not exist on ${label}`);
    for (const e of matched) {
      if (seenIds.has(e.id)) throw new BlendSurfaceError('INPUT', `duplicate edge ${req} in ${label}`);
      seenIds.add(e.id);
      const [t0, t1] = curveDomain(e.curve);
      let faceOpts = faceUsesByEdge.get(e.id) ?? [];
      if (referenceFace) {
        const exact = faceOpts.filter(f => f.face.name === referenceFace || f.face.id === referenceFace);
        if (exact.length) faceOpts = exact;
      }
      rawSegs.push({
        curve: e.curve,
        p0: evaluateCurve(e.curve, t0),
        p1: evaluateCurve(e.curve, t1),
        faceOpts,
      });
    }
  }

  const snapTol = Math.max(tol * 25, 1e-3);
  const used = new Array<boolean>(rawSegs.length).fill(false);
  const ordered: {
    curve: Curve;
    pStart: Point;
    pEnd: Point;
    reversed: boolean;
    faceOpts: FaceUseOption[];
  }[] = [];

  // Start at a free endpoint if open, else segment 0.
  let startIdx = 0;
  for (let i = 0; i < rawSegs.length; i++) {
    let deg0 = 0;
    for (let j = 0; j < rawSegs.length; j++) {
      if (i === j) continue;
      if (dist(rawSegs[i].p0, rawSegs[j].p0) <= snapTol || dist(rawSegs[i].p0, rawSegs[j].p1) <= snapTol) deg0++;
    }
    if (deg0 === 0) { startIdx = i; break; }
  }

  used[startIdx] = true;
  ordered.push({
    curve: rawSegs[startIdx].curve,
    pStart: rawSegs[startIdx].p0,
    pEnd: rawSegs[startIdx].p1,
    reversed: false,
    faceOpts: rawSegs[startIdx].faceOpts,
  });

  while (ordered.length < rawSegs.length) {
    const tail = ordered[ordered.length - 1].pEnd;
    let found = false;
    for (let i = 0; i < rawSegs.length; i++) {
      if (used[i]) continue;
      if (dist(rawSegs[i].p0, tail) <= snapTol) {
        used[i] = true;
        ordered.push({ curve: rawSegs[i].curve, pStart: rawSegs[i].p0, pEnd: rawSegs[i].p1, reversed: false, faceOpts: rawSegs[i].faceOpts });
        found = true;
        break;
      }
      if (dist(rawSegs[i].p1, tail) <= snapTol) {
        used[i] = true;
        ordered.push({ curve: curveReversed(rawSegs[i].curve), pStart: rawSegs[i].p1, pEnd: rawSegs[i].p0, reversed: true, faceOpts: rawSegs[i].faceOpts });
        found = true;
        break;
      }
    }
    if (found) continue;
    const head = ordered[0].pStart;
    for (let i = 0; i < rawSegs.length; i++) {
      if (used[i]) continue;
      if (dist(rawSegs[i].p1, head) <= snapTol) {
        used[i] = true;
        ordered.unshift({ curve: rawSegs[i].curve, pStart: rawSegs[i].p0, pEnd: rawSegs[i].p1, reversed: false, faceOpts: rawSegs[i].faceOpts });
        found = true;
        break;
      }
      if (dist(rawSegs[i].p0, head) <= snapTol) {
        used[i] = true;
        ordered.unshift({ curve: curveReversed(rawSegs[i].curve), pStart: rawSegs[i].p1, pEnd: rawSegs[i].p0, reversed: true, faceOpts: rawSegs[i].faceOpts });
        found = true;
        break;
      }
    }
    if (!found) {
      throw new BlendSurfaceError('GEOMETRY', `selected edges on ${label} do not form a single connected chain`);
    }
  }

  const closed = dist(ordered[0].pStart, ordered[ordered.length - 1].pEnd) <= snapTol;
  const chosenFaces = selectConsistentFacesForChain(ordered, closed, referenceFace);
  const segs: ChainSeg[] = ordered.map((o, idx) => {
    const f0 = chosenFaces[idx];
    return {
      curve: o.curve,
      pStart: o.pStart,
      pEnd: o.pEnd,
      ...(f0 ? {
        adjFace: {
          face: f0.face,
          surface: f0.surface,
          sameAsCoedge: o.reversed ? !f0.edgeForward : f0.edgeForward,
        },
      } : {}),
    };
  });
  return { segs, closed };
}

interface SideSampler {
  readonly totalLength: number;
  readonly corners: readonly number[];
  evalPointAt(sNorm: number): Point;
  evalAt(sNorm: number, flipOutward: boolean, sideBias?: 'left' | 'right' | 'mid'): SideSample;
}

function sampleSideAtArcLength(segs: readonly ChainSeg[], closed: boolean): SideSampler {
  const perSeg = 256;
  const pts: Point[] = [];
  const segIdx: number[] = [];
  const segU: number[] = [];
  const cumLen: number[] = [0];
  const segStartSampleIdx: number[] = [];
  let total = 0;

  for (let si = 0; si < segs.length; si++) {
    const c = segs[si].curve;
    const [t0, t1] = curveDomain(c);
    segStartSampleIdx.push(pts.length === 0 ? 0 : pts.length - 1);
    const kStart = si === 0 ? 0 : 1;
    for (let k = kStart; k <= perSeg; k++) {
      const u = t0 + ((t1 - t0) * k) / perSeg;
      const p = evaluateCurve(c, u);
      if (pts.length > 0) {
        total += dist(p, pts[pts.length - 1]);
        cumLen.push(total);
      }
      pts.push(p);
      segIdx.push(si);
      segU.push(u);
    }
  }
  if (!(total > 1e-6)) {
    throw new BlendSurfaceError('GEOMETRY', 'blend edge chain has zero arc length');
  }

  const segArcStarts = segStartSampleIdx.map(idx => cumLen[idx] / total);
  segArcStarts.push(1);

  const probeStep = clamp(total * 0.005, 0.02, 0.5);

  const evalSegAtU = (si: number, u: number, flipOutward: boolean): SideSample => {
    const seg = segs[si];
    const point = evaluateCurve(seg.curve, u);
    const rawTan = curveTangentAt(seg.curve, u);
    const edgeTangent: Point = len(rawTan) > 1e-12 ? unit(rawTan) : [1, 0, 0];

    if (!seg.adjFace) {
      return {
        point,
        edgeTangent,
        normal: [0, 0, 1],
        outward: [0, 0, 0],
        trueOutward: [0, 0, 0],
        curvature: 0,
        hasFace: false,
      };
    }

    const { face, surface, sameAsCoedge } = seg.adjFace;
    const uv = closestSurfacePointUV(surface, point);
    const frame = surfaceFrameAt(surface, uv.u, uv.v);
    const faceSign = face.sense === 'reversed' ? -1 : 1;
    const normal: Point = scale(frame.normal, faceSign);

    const coedgeDir = sameAsCoedge ? edgeTangent : neg(edgeTangent);
    let trueOutVec = cross(coedgeDir, normal);
    if (len(trueOutVec) <= 1e-9) {
      return {
        point,
        edgeTangent,
        normal,
        outward: [0, 0, 0],
        trueOutward: [0, 0, 0],
        curvature: 0,
        hasFace: false,
      };
    }
    trueOutVec = unit(trueOutVec);

    const dom = surfaceDomain(surface);
    const uMin = dom.u[0], uMax = dom.u[1], vMin = dom.v[0], vMax = dom.v[1];
    const probePlus = addScaled(point, trueOutVec, probeStep);
    const probeMinus = addScaled(point, trueOutVec, -probeStep);
    const uvPlus = closestSurfacePointUV(surface, probePlus);
    const uvMinus = closestSurfacePointUV(surface, probeMinus);
    const dPlus = dist(evaluateSurface(surface, uvPlus.u, uvPlus.v), probePlus);
    const dMinus = dist(evaluateSurface(surface, uvMinus.u, uvMinus.v), probeMinus);
    if (dPlus + 1e-4 < dMinus) {
      trueOutVec = neg(trueOutVec);
    }

    // Measure Weingarten normal curvature strictly inward into the adjacent face (-trueOutVec).
    let curvature = 0;
    const inDir = neg(trueOutVec);
    const eps = clamp(total * 0.015, 0.05, 1.0);
    const pIn = addScaled(point, inDir, eps);
    const uvIn = closestSurfacePointUV(surface, pIn);
    const inClampedU = clamp(uvIn.u, uMin, uMax);
    const inClampedV = clamp(uvIn.v, vMin, vMax);
    const pSurfIn = evaluateSurface(surface, inClampedU, inClampedV);
    const stepActual = dist(pSurfIn, point);
    if (stepActual > 1e-5) {
      const fIn = surfaceFrameAt(surface, inClampedU, inClampedV);
      const nIn = scale(fIn.normal, faceSign);
      const stepUnit = dir3(pSurfIn, point);
      curvature = -dotSub(nIn, normal, stepUnit) / stepActual;
      if (!Number.isFinite(curvature)) curvature = 0;
    }

    const outVec = flipOutward ? neg(trueOutVec) : trueOutVec;
    return {
      point,
      edgeTangent,
      normal,
      outward: outVec,
      trueOutward: trueOutVec,
      curvature,
      hasFace: true,
    };
  };

  const locateArc = (sNorm: number, sideBias: 'left' | 'right' | 'mid'): { si: number; u: number } => {
    const clamped = closed ? wrap01(sNorm) : clamp01(sNorm);
    if (sideBias === 'left' && clamped <= 1e-12) {
      const si = closed ? segs.length - 1 : 0;
      const [t0, t1] = curveDomain(segs[si].curve);
      return { si, u: closed ? t1 : t0 };
    }
    if (sideBias === 'right' && clamped >= 1 - 1e-12) {
      const si = closed ? 0 : segs.length - 1;
      const [t0, t1] = curveDomain(segs[si].curve);
      return { si, u: closed ? t0 : t1 };
    }

    const biasEps = 1e-9;
    const queryNorm = sideBias === 'left'
      ? (closed ? wrap01(clamped - biasEps) : clamp01(clamped - biasEps))
      : sideBias === 'right'
        ? (closed ? wrap01(clamped + biasEps) : clamp01(clamped + biasEps))
        : clamped;
    const target = queryNorm * total;
    let lo = 0;
    let hi = cumLen.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cumLen[mid] <= target) lo = mid;
      else hi = mid;
    }
    const segLen = cumLen[hi] - cumLen[lo];
    const frac = segLen > 1e-12 ? (target - cumLen[lo]) / segLen : 0;
    const si = segIdx[hi];
    const [t0, t1] = curveDomain(segs[si].curve);
    const u0 = segIdx[lo] === si ? segU[lo] : t0;
    const u1 = segU[hi];
    let u = u0 + (u1 - u0) * frac;
    // Snap directly to exact segment endpoint if queried right at a segment boundary.
    if (sideBias === 'left' && Math.abs(clamped - segArcStarts[si + 1]) <= 1e-7) u = t1;
    if (sideBias === 'right' && Math.abs(clamped - segArcStarts[si]) <= 1e-7) u = t0;
    return { si, u };
  };

  const evalPointAt = (sNorm: number): Point => {
    const { si, u } = locateArc(sNorm, 'mid');
    return evaluateCurve(segs[si].curve, u);
  };

  const evalAt = (sNorm: number, flipOutward: boolean, sideBias: 'left' | 'right' | 'mid' = 'mid'): SideSample => {
    const { si, u } = locateArc(sNorm, sideBias);
    return evalSegAtU(si, u, flipOutward);
  };

  // Detect G0 curve corners and sharp adjacent-face normal creases at segment junctions
  // AND intra-segment C0 knots (multiplicity >= degree).
  const rawCorners: number[] = [];
  const pushCorner = (sVal: number) => {
    const sNorm = closed ? wrap01(sVal) : sVal;
    if (!closed && (sNorm <= 1e-5 || sNorm >= 1 - 1e-5)) return;
    for (const existing of rawCorners) {
      const diff = Math.abs(existing - sNorm);
      const cycDiff = closed ? Math.min(diff, 1 - diff) : diff;
      if (cycDiff <= 1e-5) return;
    }
    rawCorners.push(sNorm);
  };

  // Inter-segment junctions
  const startJunction = closed ? 0 : 1;
  for (let k = startJunction; k < segs.length; k++) {
    const prevIdx = (k - 1 + segs.length) % segs.length;
    const [, tPrevEnd] = curveDomain(segs[prevIdx].curve);
    const [tNextStart] = curveDomain(segs[k].curve);
    const sPrev = evalSegAtU(prevIdx, tPrevEnd, false);
    const sNext = evalSegAtU(k, tNextStart, false);
    const curveKink = dot(sPrev.edgeTangent, sNext.edgeTangent) < CORNER_COS_THRESHOLD;
    const faceCrease = sPrev.hasFace && sNext.hasFace
      && (dot(sPrev.normal, sNext.normal) < FACE_CREASE_COS_THRESHOLD
        || (dot(sPrev.edgeTangent, sNext.edgeTangent) >= CORNER_COS_THRESHOLD
          && dot(sPrev.trueOutward, sNext.trueOutward) < FACE_CREASE_COS_THRESHOLD));
    if (curveKink || faceCrease) {
      pushCorner(segArcStarts[k]);
    }
  }

  // Intra-segment C0 knots (e.g. polylines or curves with multiplicity >= degree interior knots)
  for (let si = 0; si < segs.length; si++) {
    const c = segs[si].curve;
    const [t0, t1] = curveDomain(c);
    const span = t1 - t0;
    if (!(span > 1e-12)) continue;
    const knots = c.knots;
    let i = c.degree + 1;
    while (i < knots.length - c.degree - 1) {
      const kv = knots[i];
      let mult = 1;
      while (i + mult < knots.length - c.degree - 1 && Math.abs(knots[i + mult] - kv) <= 1e-12) mult++;
      if (mult >= c.degree && kv > t0 + 1e-9 * span && kv < t1 - 1e-9 * span) {
        const h = Math.min(1e-5 * span, (kv - t0) * 0.25, (t1 - kv) * 0.25);
        const pMid = evaluateCurve(c, kv);
        const dL = sub(pMid, evaluateCurve(c, kv - h));
        const dR = sub(evaluateCurve(c, kv + h), pMid);
        if (len(dL) > 1e-14 && len(dR) > 1e-14 && dot(unit(dL), unit(dR)) < CORNER_COS_THRESHOLD) {
          // Interpolate normalized arc length of knot kv inside segment si.
          const fracU = (kv - t0) / span;
          const idxFloat = fracU * perSeg;
          const kLo = Math.min(perSeg - 1, Math.max(0, Math.floor(idxFloat)));
          const baseIdx = segStartSampleIdx[si];
          const sampleLo = baseIdx + kLo;
          const sampleHi = baseIdx + kLo + 1;
          const localFrac = idxFloat - kLo;
          const sAtKnot = (cumLen[sampleLo] + (cumLen[sampleHi] - cumLen[sampleLo]) * localFrac) / total;
          pushCorner(sAtKnot);
        }
      }
      i += mult;
    }
  }

  rawCorners.sort((a, b) => a - b);
  return { totalLength: total, corners: rawCorners, evalPointAt, evalAt };
}

function combineCornerSamples(left: SideSample, right: SideSample, flipOutward: boolean): SideSample {
  const point = left.point;
  if (!left.hasFace && !right.hasFace) return left;
  if (!left.hasFace) return right;
  if (!right.hasFace) return left;

  const avgNormalRaw = add(left.normal, right.normal);
  const normal: Point = len(avgNormalRaw) > 1e-9 ? unit(avgNormalRaw) : left.normal;
  const bisRaw = add(left.trueOutward, right.trueOutward);
  let trueOutward: Point;

  const nCross = cross(left.normal, right.normal);
  if (len(nCross) > 1e-3 && len(bisRaw) > 1e-9) {
    // Tangent-plane intersection line lies in BOTH faces' tangent planes simultaneously.
    const nLine = unit(nCross);
    const bisUnit = unit(bisRaw);
    const proj = dot(nLine, bisUnit);
    if (Math.abs(proj) > 0.25) {
      trueOutward = proj >= 0 ? nLine : neg(nLine);
    } else {
      trueOutward = bisUnit;
    }
  } else if (len(bisRaw) > 1e-9) {
    trueOutward = unit(bisRaw);
  } else {
    trueOutward = left.trueOutward;
  }

  const outward = flipOutward ? neg(trueOutward) : trueOutward;
  const avgTanRaw = add(left.edgeTangent, right.edgeTangent);
  const edgeTangent: Point = len(avgTanRaw) > 1e-9 ? unit(avgTanRaw) : left.edgeTangent;
  return {
    point,
    edgeTangent,
    normal,
    outward,
    trueOutward,
    curvature: 0.5 * (left.curvature + right.curvature),
    hasFace: true,
  };
}

// ---- Piegl & Tiller global clamped B-spline interpolation -----------------------------------------------

const failBlendSingular = (): never => {
  throw new BlendSurfaceError('GEOMETRY', 'singular interpolation matrix along blend edges');
};
const solveLinear3D = (A: number[][], rhs: readonly Point[]): Point[] => solveLinear3DShared(A, rhs, failBlendSingular);
function fitSplinePoles(pts: readonly Point[], params: readonly number[], degree: number): { degree: number; knots: number[]; poles: Point[] } {
  return fitSplinePoles3D(pts, params, degree, failBlendSingular);
}

/** Piegl & Tiller Algorithm A5.1: single Boehm knot insertion (exact geometric identity). */
function insertKnotOnce(
  degree: number,
  knots: readonly number[],
  poles: readonly Point[],
  uInsert: number,
): { knots: number[]; poles: Point[] } {
  const n = poles.length;
  let k = degree;
  for (let i = degree; i < n; i++) {
    if (uInsert >= knots[i] - 1e-14 && uInsert < knots[i + 1] - 1e-14) { k = i; break; }
    if (i === n - 1 && Math.abs(uInsert - knots[n]) <= 1e-14) k = n - 1;
  }
  return boehmInsertOnceND(degree, knots, poles, uInsert, k, 1e-15);
}

/** Extract an exact clamped sub-curve over [uA, uB] normalized to [0, 1] via Boehm knot insertion. */
function extractClampedSubCurve(
  degree: number,
  knotsIn: readonly number[],
  polesIn: readonly Point[],
  uA: number,
  uB: number,
): { degree: number; knots: number[]; poles: Point[] } {
  let knots = [...knotsIn];
  let poles = polesIn.map(p => clone3(p) as Point);

  const countMult = (ks: readonly number[], val: number): number => {
    let c = 0;
    for (let i = 0; i < ks.length; i++) {
      if (Math.abs(ks[i] - val) <= 1e-11) c++;
    }
    return c;
  };

  const addA = Math.max(0, degree - countMult(knots, uA));
  for (let r = 0; r < addA; r++) {
    const ins = insertKnotOnce(degree, knots, poles, uA);
    knots = ins.knots;
    poles = ins.poles;
  }
  const addB = Math.max(0, degree - countMult(knots, uB));
  for (let r = 0; r < addB; r++) {
    const ins = insertKnotOnce(degree, knots, poles, uB);
    knots = ins.knots;
    poles = ins.poles;
  }

  let lastA = -1;
  for (let i = 0; i < knots.length; i++) {
    if (Math.abs(knots[i] - uA) <= 1e-11) lastA = i;
  }
  let firstB = -1;
  for (let i = 0; i < knots.length; i++) {
    if (Math.abs(knots[i] - uB) <= 1e-11) {
      firstB = i;
      break;
    }
  }
  if (lastA < degree || firstB < 0) {
    throw new BlendSurfaceError('GEOMETRY', 'failed to split smooth B-spline strip at knot boundary');
  }
  const idxA = lastA - degree + 1;
  const idxB = firstB;
  const subPoles = poles.slice(idxA - 1, idxB);
  const rawKnots = [uA, ...knots.slice(idxA, idxB + degree), uB];
  const span = uB - uA;
  const normKnots = rawKnots.map(k => {
    const t = span > 1e-15 ? (k - uA) / span : 0;
    return t <= 1e-14 ? 0 : t >= 1 - 1e-14 ? 1 : t;
  });
  for (let i = 0; i <= degree; i++) normKnots[i] = 0;
  for (let i = normKnots.length - degree - 1; i < normKnots.length; i++) normKnots[i] = 1;
  return { degree, knots: normKnots, poles: subPoles };
}

/**
 * Fits an exact periodic C2 uniform cubic B-spline interpolating Q[0..M-1] on [0, M],
 * returning the extended unclamped representation ready for exact Boehm strip extraction.
 */
function fitPeriodicCubicUniform(pts: readonly Point[]): { degree: number; knots: number[]; poles: Point[] } {
  const m = pts.length;
  const A: number[][] = Array.from({ length: m }, () => new Array<number>(m).fill(0));
  for (let k = 0; k < m; k++) {
    A[k][(k - 1 + m) % m] = 1 / 6;
    A[k][k] = 4 / 6;
    A[k][(k + 1) % m] = 1 / 6;
  }
  const C = solveLinear3D(A, pts);
  // Extended unclamped B-spline over domain [0, m]: m + 3 poles, m + 7 uniform knots [-3 .. m+3].
  const poles: Point[] = [C[m - 1], ...C, C[0], C[1]];
  const knots: number[] = [];
  for (let k = -3; k <= m + 3; k++) knots.push(k);
  return { degree: 3, knots, poles };
}

interface StripSpan {
  readonly a0: number;
  readonly da: number;
  readonly b0: number;
  readonly db: number;
  /** True when the seam at the end of this strip has NO G0 corner on either side (smooth G1/C2 seam). */
  readonly smoothJoinEnd: boolean;
}

function fineClosedShiftAlignment(
  samplerA: SideSampler,
  samplerB: SideSampler,
  reverseOption: boolean,
): { shift: number; useRev: boolean } {
  const probeCount = 48;
  const ptsA: Point[] = Array.from({ length: probeCount }, (_, i) => samplerA.evalPointAt(i / probeCount));
  const evalCost = (shift: number, rev: boolean): number => {
    let cost = 0;
    for (let i = 0; i < probeCount; i++) {
      const f = i / probeCount;
      const pb = samplerB.evalPointAt(rev ? shift - f : shift + f);
      const d = sub(pb, ptsA[i]);
      cost += lenSq(d);
    }
    return cost;
  };

  let bestShift = 0;
  let bestRev = false;
  let bestCost = Infinity;
  const coarseSteps = 64;
  for (const rev of REV_CHOICES) {
    for (let si = 0; si < coarseSteps; si++) {
      const shift = si / coarseSteps;
      const cost = evalCost(shift, rev);
      if (cost < bestCost) {
        bestCost = cost;
        bestShift = shift;
        bestRev = rev;
      }
    }
  }
  const useRev = reverseOption ? !bestRev : bestRev;
  // Refine shift locally for the selected traversal direction to < 1e-6 accuracy.
  if (reverseOption) {
    bestCost = Infinity;
    for (let si = 0; si < coarseSteps; si++) {
      const shift = si / coarseSteps;
      const cost = evalCost(shift, useRev);
      if (cost < bestCost) {
        bestCost = cost;
        bestShift = shift;
      }
    }
  }
  let lo = bestShift - 1 / coarseSteps;
  let hi = bestShift + 1 / coarseSteps;
  const phi = 0.5 * (Math.sqrt(5) - 1);
  let x1 = hi - phi * (hi - lo);
  let x2 = lo + phi * (hi - lo);
  let f1 = evalCost(x1, useRev);
  let f2 = evalCost(x2, useRev);
  for (let iter = 0; iter < 24; iter++) {
    if (f1 < f2) {
      hi = x2;
      x2 = x1;
      f2 = f1;
      x1 = hi - phi * (hi - lo);
      f1 = evalCost(x1, useRev);
    } else {
      lo = x1;
      x1 = x2;
      f1 = f2;
      x2 = lo + phi * (hi - lo);
      f2 = evalCost(x2, useRev);
    }
  }
  return { shift: wrap01(0.5 * (lo + hi)), useRev };
}

function buildStripSpans(
  samplerA: SideSampler,
  samplerB: SideSampler,
  closed: boolean,
  reverseOption: boolean,
): StripSpan[] {
  const cA = samplerA.corners;
  const cB = samplerB.corners;

  // Case 1: Matching corner count >= 1 on both sides -> exact 1:1 corner pairing (zero quantization error).
  if (cA.length > 0 && cA.length === cB.length) {
    const kCount = cA.length;
    if (!closed) {
      const stA = [0, ...cA, 1];
      const stBFwd = [0, ...cB, 1];
      const stBRev = [1, ...[...cB].reverse(), 0];
      const spanCost = (stB: readonly number[]): number => {
        let cost = 0;
        for (let s = 0; s < stA.length - 1; s++) {
          for (let j = 0; j <= 4; j++) {
            const t = j / 4;
            const pa = samplerA.evalPointAt(stA[s] + (stA[s + 1] - stA[s]) * t);
            const pb = samplerB.evalPointAt(stB[s] + (stB[s + 1] - stB[s]) * t);
            const d = sub(pb, pa);
            cost += lenSq(d);
          }
        }
        return cost;
      };
      const bestRev = spanCost(stBRev) < spanCost(stBFwd);
      const useRev = reverseOption ? !bestRev : bestRev;
      const stB = useRev ? stBRev : stBFwd;
      const spans: StripSpan[] = [];
      for (let s = 0; s < stA.length - 1; s++) {
        spans.push({
          a0: stA[s],
          da: stA[s + 1] - stA[s],
          b0: stB[s],
          db: stB[s + 1] - stB[s],
          smoothJoinEnd: false,
        });
      }
      return spans;
    }

    // Closed with kCount >= 1 matching corners: exact cyclic corner alignment.
    const cyclicDelta = (from: number, to: number, rev: boolean): number => {
      if (kCount === 1) return rev ? -1 : 1;
      const raw = rev ? wrap01(from - to) : wrap01(to - from);
      const mag = raw <= 1e-12 ? 1 : raw;
      return rev ? -mag : mag;
    };

    const evalCornerPairing = (shiftIdx: number, rev: boolean): number => {
      let cost = 0;
      for (let s = 0; s < kCount; s++) {
        const a0 = cA[s];
        const a1 = cA[(s + 1) % kCount];
        const da = cyclicDelta(a0, a1, false);
        const bi0 = rev ? ((shiftIdx - s) % kCount + kCount) % kCount : (shiftIdx + s) % kCount;
        const bi1 = rev ? ((shiftIdx - s - 1) % kCount + kCount) % kCount : (shiftIdx + s + 1) % kCount;
        const b0 = cB[bi0];
        const db = cyclicDelta(b0, cB[bi1], rev);
        for (let j = 0; j < 6; j++) {
          const t = j / 6;
          const pa = samplerA.evalPointAt(wrap01(a0 + da * t));
          const pb = samplerB.evalPointAt(wrap01(b0 + db * t));
          const d = sub(pb, pa);
          cost += lenSq(d);
        }
      }
      return cost;
    };

    let bestShiftIdx = 0;
    let bestRev = false;
    let bestCost = Infinity;
    for (const rev of REV_CHOICES) {
      for (let si = 0; si < kCount; si++) {
        const cost = evalCornerPairing(si, rev);
        if (cost < bestCost) {
          bestCost = cost;
          bestShiftIdx = si;
          bestRev = rev;
        }
      }
    }
    const useRev = reverseOption ? !bestRev : bestRev;
    if (reverseOption) {
      bestCost = Infinity;
      for (let si = 0; si < kCount; si++) {
        const cost = evalCornerPairing(si, useRev);
        if (cost < bestCost) {
          bestCost = cost;
          bestShiftIdx = si;
        }
      }
    }

    if (kCount === 1) {
      // Single-corner closed loop (teardrop): subdivide into 4 strips starting at the corner,
      // keeping the 3 interior seams smooth (C2) and the corner seam G0.
      const subCount = 4;
      const aStart = cA[0];
      const bStart = cB[0];
      const bSign = useRev ? -1 : 1;
      const spans: StripSpan[] = [];
      for (let s = 0; s < subCount; s++) {
        spans.push({
          a0: wrap01(aStart + s / subCount),
          da: 1 / subCount,
          b0: wrap01(bStart + (bSign * s) / subCount),
          db: bSign / subCount,
          smoothJoinEnd: s < subCount - 1,
        });
      }
      return spans;
    }

    const spans: StripSpan[] = [];
    for (let s = 0; s < kCount; s++) {
      const a0 = cA[s];
      const a1 = cA[(s + 1) % kCount];
      const da = cyclicDelta(a0, a1, false);
      const bi0 = useRev ? ((bestShiftIdx - s) % kCount + kCount) % kCount : (bestShiftIdx + s) % kCount;
      const bi1 = useRev ? ((bestShiftIdx - s - 1) % kCount + kCount) % kCount : (bestShiftIdx + s + 1) % kCount;
      const b0 = cB[bi0];
      const db = cyclicDelta(b0, cB[bi1], useRev);
      spans.push({ a0, da, b0, db, smoothJoinEnd: false });
    }
    return spans;
  }

  // Case 2: Both sides are completely smooth (0 G0 corners).
  if (cA.length === 0 && cB.length === 0) {
    if (!closed) {
      const evalOpenCost = (rev: boolean): number => {
        let cost = 0;
        for (let i = 0; i <= 12; i++) {
          const f = i / 12;
          const pa = samplerA.evalPointAt(f);
          const pb = samplerB.evalPointAt(rev ? 1 - f : f);
          const d = sub(pb, pa);
          cost += lenSq(d);
        }
        return cost;
      };
      const bestRev = evalOpenCost(true) < evalOpenCost(false);
      const useRev = reverseOption ? !bestRev : bestRev;
      return [{ a0: 0, da: 1, b0: useRev ? 1 : 0, db: useRev ? -1 : 1, smoothJoinEnd: false }];
    }
    const { shift, useRev } = fineClosedShiftAlignment(samplerA, samplerB, reverseOption);
    const subCount = 4;
    const bSign = useRev ? -1 : 1;
    const spans: StripSpan[] = [];
    for (let s = 0; s < subCount; s++) {
      spans.push({
        a0: s / subCount,
        da: 1 / subCount,
        b0: wrap01(shift + (bSign * s) / subCount),
        db: bSign / subCount,
        smoothJoinEnd: true,
      });
    }
    return spans;
  }

  // Case 3: Mismatched corner counts (e.g. rectangle to circle, chamfered 5-corner to 4-corner, or U-to-L).
  // Merge all corners in unwrapped monotonic coordinates (uA, uB) maintaining strict simultaneous
  // monotonicity in BOTH uA and uB at every step (zero fold-back, zero 360-deg wrap-around, zero dropped corners).
  const mergeUnwrappedBreakPairs = (
    cAList: readonly number[],
    cBList: readonly number[],
    isClosed: boolean,
    shiftVal: number,
    revFlag: boolean,
  ): { readonly uA: number; readonly uB: number }[] => {
    const cycDist = (x: number, y: number): number => {
      const d = Math.abs(x - y);
      return Math.min(d, 1 - d);
    };
    const cycFwd = (from: number, to: number): number => {
      const d = wrap01(to - from);
      return d <= 1e-12 ? 1 : d;
    };
    const strictBetween = (lo: number, val: number, hi: number, count: number): boolean => {
      const eps = 1e-6;
      if (!isClosed) return val > lo + eps && val < hi - eps;
      if (count <= 1) return true;
      if (count === 2) return cycDist(val, lo) > eps && cycDist(val, hi) > eps;
      const span = cycFwd(lo, hi);
      const off = wrap01(val - lo);
      return off > eps && off < span - eps;
    };

    const pairs: { uA: number; uB: number; fixedA: boolean; fixedB: boolean }[] = [];
    if (!isClosed) {
      pairs.push({ uA: 0, uB: 0, fixedA: true, fixedB: true });
      pairs.push({ uA: 1, uB: 1, fixedA: true, fixedB: true });
      for (const c of cAList) {
        if (c <= 1e-5 || c >= 1 - 1e-5) continue;
        if (pairs.every(p => Math.abs(p.uA - c) > 1e-5)) {
          pairs.push({ uA: c, uB: c, fixedA: true, fixedB: false });
        }
      }
    } else {
      for (const c of cAList) {
        const w = wrap01(c);
        if (pairs.every(p => cycDist(p.uA, w) > 1e-5)) {
          pairs.push({ uA: w, uB: w, fixedA: true, fixedB: false });
        }
      }
    }
    pairs.sort((x, y) => x.uA - y.uA);

    for (const c of cBList) {
      const uTarget = isClosed
        ? wrap01(revFlag ? shiftVal - c : c - shiftVal)
        : (revFlag ? 1 - c : c);
      if (!isClosed && (uTarget <= 1e-5 || uTarget >= 1 - 1e-5)) continue;
      // Skip if an already-fixed Side B corner matches within 1e-6.
      if (pairs.some(p => p.fixedB && (isClosed ? cycDist(p.uB, uTarget) : Math.abs(p.uB - uTarget)) <= 1e-6)) {
        continue;
      }

      if (pairs.length === 0) {
        pairs.push({ uA: uTarget, uB: uTarget, fixedA: false, fixedB: true });
        continue;
      }

      // 1. Find the CLOSEST unsnapped pair within 1e-3 whose snap preserves strict uB monotonicity.
      let bestIdx = -1;
      let bestDist = Infinity;
      const n = pairs.length;
      for (let i = 0; i < n; i++) {
        if (pairs[i].fixedB) continue;
        const d = isClosed ? cycDist(pairs[i].uA, uTarget) : Math.abs(pairs[i].uA - uTarget);
        if (d > 1e-3 || d >= bestDist) continue;
        const prevIdx = isClosed ? (i - 1 + n) % n : i - 1;
        const nextIdx = isClosed ? (i + 1) % n : i + 1;
        if (!isClosed && (prevIdx < 0 || nextIdx >= n)) continue;
        if (strictBetween(pairs[prevIdx].uB, uTarget, pairs[nextIdx].uB, n)) {
          bestDist = d;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0) {
        pairs[bestIdx].uB = uTarget;
        pairs[bestIdx].fixedB = true;
        continue;
      }

      // 2. Otherwise splice a new pair inside the unique monotonic uB interval containing uTarget,
      // choosing uA strictly inside the corresponding (prev.uA, next.uA) interval.
      if (isClosed && n === 1) {
        const only = pairs[0];
        const gap = cycFwd(only.uB, uTarget);
        const uANew = wrap01(only.uA + gap);
        pairs.push({ uA: uANew, uB: uTarget, fixedA: false, fixedB: true });
        pairs.sort((x, y) => x.uA - y.uA);
        continue;
      }

      const intervalCount = isClosed ? n : n - 1;
      let insAfter = -1;
      for (let i = 0; i < intervalCount; i++) {
        const j = (i + 1) % n;
        const loB = pairs[i].uB;
        const hiB = pairs[j].uB;
        const spanB = isClosed ? cycFwd(loB, hiB) : hiB - loB;
        const offB = isClosed ? wrap01(uTarget - loB) : uTarget - loB;
        if (offB > 1e-6 && offB < spanB - 1e-6) {
          insAfter = i;
          break;
        }
      }
      if (insAfter < 0) continue;

      const j = (insAfter + 1) % n;
      const loA = pairs[insAfter].uA;
      const hiA = pairs[j].uA;
      const spanA = isClosed ? cycFwd(loA, hiA) : hiA - loA;
      const loB = pairs[insAfter].uB;
      const hiB = pairs[j].uB;
      const spanB = isClosed ? cycFwd(loB, hiB) : hiB - loB;
      const offB = isClosed ? wrap01(uTarget - loB) : uTarget - loB;
      const fracB = spanB > 1e-12 ? offB / spanB : 0.5;
      const offATarget = isClosed ? wrap01(uTarget - loA) : uTarget - loA;
      const minStepA = Math.min(1e-5, 0.2 * spanA);
      const offANew = (offATarget > minStepA && offATarget < spanA - minStepA)
        ? offATarget
        : clamp(fracB * spanA, minStepA, spanA - minStepA);
      const uANew = isClosed ? wrap01(loA + offANew) : loA + offANew;
      pairs.splice(insAfter + 1, 0, { uA: uANew, uB: uTarget, fixedA: false, fixedB: true });
    }

    if (isClosed && pairs.length > 1) {
      // Rotate cyclic pairs so the smallest uA is first (preserving cyclic order of BOTH uA and uB).
      let minIdx = 0;
      for (let i = 1; i < pairs.length; i++) {
        if (pairs[i].uA < pairs[minIdx].uA) minIdx = i;
      }
      if (minIdx > 0) {
        return [...pairs.slice(minIdx), ...pairs.slice(0, minIdx)].map(p => ({ uA: p.uA, uB: p.uB }));
      }
    }
    return pairs.map(p => ({ uA: p.uA, uB: p.uB }));
  };

  if (!closed) {
    const evalOpenCost = (rev: boolean): number => {
      let cost = 0;
      for (let i = 0; i <= 24; i++) {
        const f = i / 24;
        const pa = samplerA.evalPointAt(f);
        const pb = samplerB.evalPointAt(rev ? 1 - f : f);
        const d = sub(pb, pa);
        cost += lenSq(d);
      }
      return cost;
    };
    const bestRev = evalOpenCost(true) < evalOpenCost(false);
    const useRev = reverseOption ? !bestRev : bestRev;
    const merged = mergeUnwrappedBreakPairs(cA, cB, false, 0, useRev);
    const spans: StripSpan[] = [];
    for (let s = 0; s < merged.length - 1; s++) {
      const a0 = merged[s].uA;
      const da = merged[s + 1].uA - merged[s].uA;
      const b0 = useRev ? 1 - merged[s].uB : merged[s].uB;
      const b1 = useRev ? 1 - merged[s + 1].uB : merged[s + 1].uB;
      spans.push({ a0, da, b0, db: b1 - b0, smoothJoinEnd: false });
    }
    return spans;
  }

  const { shift, useRev } = fineClosedShiftAlignment(samplerA, samplerB, reverseOption);
  const bSign = useRev ? -1 : 1;
  const merged = mergeUnwrappedBreakPairs(cA, cB, true, shift, useRev);

  if (merged.length === 1) {
    const subCount = 4;
    const baseA = merged[0].uA;
    const baseB = wrap01(shift + bSign * merged[0].uB);
    const spans: StripSpan[] = [];
    for (let s = 0; s < subCount; s++) {
      spans.push({
        a0: wrap01(baseA + s / subCount),
        da: 1 / subCount,
        b0: wrap01(baseB + (bSign * s) / subCount),
        db: bSign / subCount,
        smoothJoinEnd: s < subCount - 1,
      });
    }
    return spans;
  }

  const spans: StripSpan[] = [];
  for (let s = 0; s < merged.length; s++) {
    const cur = merged[s];
    const nxt = merged[(s + 1) % merged.length];
    const rawDa = wrap01(nxt.uA - cur.uA);
    const da = rawDa <= 1e-12 ? 1 : rawDa;
    const rawDbMag = wrap01(nxt.uB - cur.uB);
    const dbMag = rawDbMag <= 1e-12 ? 1 : rawDbMag;
    const b0 = wrap01(shift + bSign * cur.uB);
    spans.push({ a0: cur.uA, da, b0, db: bSign * dbMag, smoothJoinEnd: false });
  }
  return spans;
}

function buildVControlColumn(
  a: SideSample,
  b: SideSample,
  continuity: BlendContinuity,
  bulge1: number,
  bulge2: number,
  tol: number,
): Point[] {
  const chordVec = sub(b.point, a.point);
  const chord = Math.max(len(chordVec), tol * 10);
  const chordDir = len(chordVec) > 1e-12 ? unit(chordVec) : ([0, 0, 1] as Point);

  const tA: Point = a.hasFace && len(a.outward) > 1e-9 ? a.outward : chordDir;
  const tB: Point = b.hasFace && len(b.outward) > 1e-9 ? b.outward : neg(chordDir);

  if (continuity === 'g0') {
    return [a.point, b.point];
  }
  if (continuity === 'g1') {
    const m1 = bulge1 * chord;
    const m2 = bulge2 * chord;
    return [
      a.point,
      addScaled(a.point, tA, m1 / 3),
      addScaled(b.point, tB, m2 / 3),
      b.point,
    ];
  }
  const m1 = bulge1 * chord;
  const m2 = bulge2 * chord;
  const maxNormalLift = 0.35 * chord;
  const liftA = clamp((m1 * m1 * a.curvature) / 20, -maxNormalLift, maxNormalLift);
  const liftB = clamp((m2 * m2 * b.curvature) / 20, -maxNormalLift, maxNormalLift);
  return [
    a.point,
    addScaled(a.point, tA, m1 / 5),
    addScaled(addScaled(a.point, tA, (2 * m1) / 5), a.normal, liftA),
    addScaled(addScaled(b.point, tB, (2 * m2) / 5), b.normal, liftB),
    addScaled(b.point, tB, m2 / 5),
    b.point,
  ];
}

function evalStationPair(
  uk: number,
  spans: readonly StripSpan[],
  samplerA: SideSampler,
  samplerB: SideSampler,
  closed: boolean,
  flipA: boolean,
  flipB: boolean,
): { a: SideSample; b: SideSample } {
  const uStripCount = spans.length;
  const hasPrev = closed || uk > 0;
  const hasNext = closed || uk < uStripCount;
  const prevSpan = hasPrev ? spans[(uk - 1 + uStripCount) % uStripCount] : undefined;
  const nextSpan = hasNext ? spans[uk % uStripCount] : undefined;

  const sA = nextSpan ? nextSpan.a0 : clamp01(prevSpan!.a0 + prevSpan!.da);
  const sB = nextSpan ? nextSpan.b0 : (closed ? wrap01(prevSpan!.b0 + prevSpan!.db) : clamp01(prevSpan!.b0 + prevSpan!.db));

  let aSample: SideSample;
  if (hasPrev && hasNext) {
    const aLeft = samplerA.evalAt(sA, flipA, 'left');
    const aRight = samplerA.evalAt(sA, flipA, 'right');
    aSample = combineCornerSamples(aLeft, aRight, flipA);
  } else if (hasNext) {
    aSample = samplerA.evalAt(sA, flipA, 'right');
  } else {
    aSample = samplerA.evalAt(sA, flipA, 'left');
  }

  let bSample: SideSample;
  if (hasPrev && hasNext) {
    const bInBias: 'left' | 'right' = prevSpan!.db >= 0 ? 'left' : 'right';
    const bOutBias: 'left' | 'right' = nextSpan!.db >= 0 ? 'right' : 'left';
    const bLeft = samplerB.evalAt(sB, flipB, bInBias);
    const bRight = samplerB.evalAt(sB, flipB, bOutBias);
    bSample = combineCornerSamples(bLeft, bRight, flipB);
  } else if (hasNext) {
    bSample = samplerB.evalAt(sB, flipB, nextSpan!.db >= 0 ? 'right' : 'left');
  } else {
    bSample = samplerB.evalAt(sB, flipB, prevSpan!.db >= 0 ? 'left' : 'right');
  }
  return { a: aSample, b: bSample };
}

/**
 * Builds a G0 (Position), G1 (Tangent), or G2 (Curvature) NURBS blend surface bridging two
 * open chains or two closed loops of B-rep edges.
 */
export function blendSurfaceSheet(options: BlendSurfaceOptions): BlendSurfaceResult {
  const id = options.id ?? 'blend_surface';
  const continuity: BlendContinuity = options.continuity ?? 'g1';
  if (continuity !== 'g0' && continuity !== 'g1' && continuity !== 'g2') {
    throw new BlendSurfaceError('PARAMETER', 'continuity must be g0, g1, or g2');
  }
  const bulge1 = options.bulge1 ?? 1;
  const bulge2 = options.bulge2 ?? 1;
  if (!Number.isFinite(bulge1) || bulge1 < 0.05 || bulge1 > 4) {
    throw new BlendSurfaceError('PARAMETER', 'bulge1 must be between 0.05 and 4.0');
  }
  if (!Number.isFinite(bulge2) || bulge2 < 0.05 || bulge2 > 4) {
    throw new BlendSurfaceError('PARAMETER', 'bulge2 must be between 0.05 and 4.0');
  }
  if (options.tolerance !== undefined && (!Number.isFinite(options.tolerance) || options.tolerance <= 0)) {
    throw new BlendSurfaceError('PARAMETER', 'tolerance must be a finite positive number');
  }

  const allPts = [
    ...options.sideA.brep.vertices.map(v => v.point),
    ...options.sideB.brep.vertices.map(v => v.point),
  ];
  const tol = options.tolerance ?? linearToleranceMM(geometryScaleMM(allPts));

  const chainA = buildOrderedSideChain(options.sideA, 'side A', tol);
  const chainB = buildOrderedSideChain(options.sideB, 'side B', tol);
  if (chainA.closed !== chainB.closed) {
    throw new BlendSurfaceError('INPUT', 'both blend chains must be open or both closed');
  }
  const closed = chainA.closed;

  // If two closed loops share a coincident/touching seam (e.g. adjacent sheets where all boundary edges were passed, #5317),
  // extract the opposing non-touching open chains automatically to avoid degenerate zero-width self-intersecting loops.
  if (closed && chainA.segs.length >= 2 && chainB.segs.length >= 2) {
    const touchTol = Math.max(tol * 25, 1e-3);
    const ptsA = chainA.segs.flatMap(s => [s.pStart, s.pEnd]);
    const ptsB = chainB.segs.flatMap(s => [s.pStart, s.pEnd]);
    const touchesAny = (p: Point, others: readonly Point[]): boolean => others.some(q => dist(p, q) <= touchTol);
    const hasTouch = ptsA.some(p => touchesAny(p, ptsB));
    if (hasTouch) {
      const pickFreeEdges = (side: BlendSideInput, otherPts: readonly Point[]): string[] => {
        const vMap = indexFieldById(side.brep.vertices, 'point');
        const out: string[] = [];
        for (const req of side.edges) {
          const e = side.brep.edges.find(ed => ed.name === req || ed.id === req);
          if (!e) continue;
          const p0 = vMap.get(e.vertices[0])!;
          const p1 = vMap.get(e.vertices[1])!;
          if (!touchesAny(p0, otherPts) && !touchesAny(p1, otherPts)) out.push(req);
        }
        return out;
      };
      const freeA = pickFreeEdges(options.sideA, ptsB);
      const freeB = pickFreeEdges(options.sideB, ptsA);
      if (freeA.length > 0 && freeB.length > 0) {
        return blendSurfaceSheet({
          ...options,
          sideA: { ...options.sideA, edges: freeA },
          sideB: { ...options.sideB, edges: freeB },
        });
      }
      throw new BlendSurfaceError('INPUT', 'blend sides share coincident or touching edges; select non-touching boundary edges on each sheet');
    }
  }

  const samplerA = sampleSideAtArcLength(chainA.segs, closed);
  const samplerB = sampleSideAtArcLength(chainB.segs, closed);

  const spans = buildStripSpans(samplerA, samplerB, closed, options.reverse === true);
  const uStripCount = spans.length;
  const uStationCount = closed ? uStripCount : uStripCount + 1;

  // Auto-align omitted flipA/flipB when BOTH faces' outward tangents point away from the opposite edge,
  // preventing S-cusps and [OFFSET_FOLDS] on side-by-side same-oriented patches (#6574) while
  // preserving legitimate single-side C-arch blends where one tangent curls over.
  let flipA = options.flipA === true;
  let flipB = options.flipB === true;
  if (continuity !== 'g0' && options.flipA === undefined && options.flipB === undefined) {
    let sumDotA = 0, countA = 0;
    let sumDotB = 0, countB = 0;
    for (let us = 0; us < uStripCount; us++) {
      const sp = spans[us];
      for (const frac of [0.25, 0.5, 0.75]) {
        const sA = closed ? wrap01(sp.a0 + sp.da * frac) : clamp01(sp.a0 + sp.da * frac);
        const sB = closed ? wrap01(sp.b0 + sp.db * frac) : clamp01(sp.b0 + sp.db * frac);
        const a = samplerA.evalAt(sA, false, 'mid');
        const b = samplerB.evalAt(sB, false, 'mid');
        const chordVec = sub(b.point, a.point);
        const chordLen = len(chordVec);
        if (!(chordLen > tol * 10)) continue;
        const chordDir = scale(chordVec, 1 / chordLen);
        if (a.hasFace && len(a.trueOutward) > 1e-9) {
          sumDotA += dot(a.trueOutward, chordDir);
          countA++;
        }
        if (b.hasFace && len(b.trueOutward) > 1e-9) {
          sumDotB += dot(b.trueOutward, neg(chordDir));
          countB++;
        }
      }
    }
    if (countA > 0 && countB > 0 && sumDotA / countA < -0.15 && sumDotB / countB < -0.15) {
      flipA = true;
      flipB = true;
    }
  }

  const degV = continuity === 'g0' ? 1 : continuity === 'g1' ? 3 : 5;
  const knotsV = continuity === 'g0' ? KNOTS_G0 : continuity === 'g1' ? KNOTS_G1 : KNOTS_G2;
  const vRowCount = degV + 1;

  // Evaluate exact shared station V-columns at every strip junction (using tangent-plane corner bisectors).
  const stationCols: Point[][] = [];
  let maxChord = 0;
  for (let uk = 0; uk < uStationCount; uk++) {
    const pair = evalStationPair(uk, spans, samplerA, samplerB, closed, flipA, flipB);
    const d = dist(pair.b.point, pair.a.point);
    if (d > maxChord) maxChord = d;
    stationCols.push(buildVControlColumn(pair.a, pair.b, continuity, bulge1, bulge2, tol));
  }

  const sampleInteriorCol = (us: number, frac: number): Point[] => {
    const sp = spans[us];
    const sA = closed ? wrap01(sp.a0 + sp.da * frac) : clamp01(sp.a0 + sp.da * frac);
    const sB = closed ? wrap01(sp.b0 + sp.db * frac) : clamp01(sp.b0 + sp.db * frac);
    const a = samplerA.evalAt(sA, flipA, 'mid');
    const b = samplerB.evalAt(sB, flipB, 'mid');
    const d = dist(b.point, a.point);
    if (d > maxChord) maxChord = d;
    return buildVControlColumn(a, b, continuity, bulge1, bulge2, tol);
  };

  interface FittedStripRows {
    degreeU: number;
    knotsU: number[];
    polesByV: Point[][];
  }
  const fittedStrips = new Array<FittedStripRows>(uStripCount);

  const allSmoothClosed = closed && spans.every(s => s.smoothJoinEnd);
  if (allSmoothClosed) {
    // Global periodic C2 cubic B-spline interpolation around the entire closed smooth loop,
    // then exact Boehm knot insertion to split into uStripCount clamped strips with 0° seam kink.
    // Adapt periodic span count using the O(h^4) cubic spline circle-approximation bound so
    // sewn blend boundaries stay well below STEP_BASE_ACCURACY_MM (1e-6 mm) at any engineering radius (#4505).
    const approxRadius = Math.max(samplerA.totalLength, samplerB.totalLength) / (2 * Math.PI);
    const scaleFactor = Math.pow(Math.max(1, (8e-8 * approxRadius) / 1e-7), 0.25);
    const rawM = Math.max(PERIODIC_SPANS_PER_STRIP, Math.ceil(PERIODIC_SPANS_PER_STRIP * scaleFactor));
    // Round up to a power of two (8, 16, 32, 64) so stations stay uniformly aligned with the perSeg=256 arc-length LUT.
    let mPerStrip = PERIODIC_SPANS_PER_STRIP;
    while (mPerStrip < rawM && mPerStrip < 64) mPerStrip *= 2;
    const totalM = uStripCount * mPerStrip;
    const periodicRows: Point[][] = Array.from({ length: vRowCount }, () => new Array<Point>(totalM));
    for (let us = 0; us < uStripCount; us++) {
      const startCol = stationCols[us];
      for (let vr = 0; vr < vRowCount; vr++) periodicRows[vr][us * mPerStrip] = startCol[vr];
      for (let j = 1; j < mPerStrip; j++) {
        const col = sampleInteriorCol(us, j / mPerStrip);
        for (let vr = 0; vr < vRowCount; vr++) periodicRows[vr][us * mPerStrip + j] = col[vr];
      }
    }
    const periodicCurves = periodicRows.map(row => fitPeriodicCubicUniform(row));
    for (let us = 0; us < uStripCount; us++) {
      const uA = us * mPerStrip;
      const uB = (us + 1) * mPerStrip;
      const startCol = stationCols[us];
      const endCol = stationCols[(us + 1) % uStripCount];
      let knotsU: number[] = [];
      let actualDegU = 3;
      const polesByV: Point[][] = [];
      for (let vr = 0; vr < vRowCount; vr++) {
        const subC = extractClampedSubCurve(
          periodicCurves[vr].degree,
          periodicCurves[vr].knots,
          periodicCurves[vr].poles,
          uA,
          uB,
        );
        // Snap exact endpoint poles to shared station points (eliminating 1e-15 float drift).
        subC.poles[0] = [startCol[vr][0], startCol[vr][1], startCol[vr][2]];
        subC.poles[subC.poles.length - 1] = [endCol[vr][0], endCol[vr][1], endCol[vr][2]];
        knotsU = subC.knots;
        actualDegU = subC.degree;
        polesByV.push(subC.poles);
      }
      fittedStrips[us] = { degreeU: actualDegU, knotsU, polesByV };
    }
  } else {
    // Group strips into maximal smooth runs separated by G0 corners / open ends.
    let runOrigin = 0;
    if (closed) {
      for (let us = 0; us < uStripCount; us++) {
        if (!spans[(us - 1 + uStripCount) % uStripCount].smoothJoinEnd) {
          runOrigin = us;
          break;
        }
      }
    }
    const runs: number[][] = [];
    let curRun: number[] = [];
    for (let offset = 0; offset < uStripCount; offset++) {
      const us = (runOrigin + offset) % uStripCount;
      curRun.push(us);
      if (!spans[us].smoothJoinEnd || offset === uStripCount - 1) {
        runs.push(curRun);
        curRun = [];
      }
    }

    const boundaryTargetMM = Math.min(2e-7, tol * 0.25);
    const maxStripBoundaryGap = (
      us: number,
      degU: number,
      knotsU: readonly number[],
      polesA: readonly Point[],
      polesB: readonly Point[],
      nIntervals: number,
    ): number => {
      const sp = spans[us];
      const curveA = isoCurveFromGrid(`${id}_chkA`, degU, knotsU, polesA);
      const curveB = isoCurveFromGrid(`${id}_chkB`, degU, knotsU, polesB);
      let maxErr = 0;
      for (let j = 0; j < nIntervals; j++) {
        const frac = (j + 0.5) / nIntervals;
        const sA = closed ? wrap01(sp.a0 + sp.da * frac) : clamp01(sp.a0 + sp.da * frac);
        const sB = closed ? wrap01(sp.b0 + sp.db * frac) : clamp01(sp.b0 + sp.db * frac);
        const eA = dist(evaluateCurve(curveA, frac), samplerA.evalPointAt(sA));
        const eB = dist(evaluateCurve(curveB, frac), samplerB.evalPointAt(sB));
        if (eA > maxErr) maxErr = eA;
        if (eB > maxErr) maxErr = eB;
      }
      return maxErr;
    };

    for (const run of runs) {
      if (run.length === 1) {
        const us = run[0];
        const startCol = stationCols[us];
        const endCol = stationCols[closed ? (us + 1) % uStripCount : us + 1];
        let nIntervals = SINGLE_STRIP_POINTS - 1;
        let fittedStrip: FittedStripRows | undefined;
        for (let attempt = 0; attempt < 4; attempt++) {
          const ptsCount = nIntervals + 1;
          const paramsU = Array.from({ length: ptsCount }, (_, i) => i / nIntervals);
          const degU = Math.min(3, ptsCount - 1);
          const stripRows: Point[][] = Array.from({ length: vRowCount }, () => new Array<Point>(ptsCount));
          for (let vr = 0; vr < vRowCount; vr++) {
            stripRows[vr][0] = startCol[vr];
            stripRows[vr][ptsCount - 1] = endCol[vr];
          }
          for (let j = 1; j < ptsCount - 1; j++) {
            const col = sampleInteriorCol(us, j / nIntervals);
            for (let vr = 0; vr < vRowCount; vr++) stripRows[vr][j] = col[vr];
          }
          let knotsU: number[] = [];
          let actualDegU = degU;
          const polesByV: Point[][] = [];
          for (let vr = 0; vr < vRowCount; vr++) {
            const fitted = fitSplinePoles(stripRows[vr], paramsU, degU);
            knotsU = fitted.knots;
            actualDegU = fitted.degree;
            polesByV.push(fitted.poles);
          }
          fittedStrip = { degreeU: actualDegU, knotsU, polesByV };
          if (maxStripBoundaryGap(us, actualDegU, knotsU, polesByV[0], polesByV[vRowCount - 1], nIntervals) <= boundaryTargetMM) {
            break;
          }
          nIntervals *= 2;
        }
        fittedStrips[us] = fittedStrip!;
      } else {
        // Multi-strip smooth run: fit one C2 clamped cubic B-spline across the run and split
        // at interior smooth boundaries via exact Boehm knot insertion.
        let mPer = MULTI_RUN_SPANS_PER_STRIP;
        for (let attempt = 0; attempt < 4; attempt++) {
          const totalRunPts = run.length * mPer + 1;
          const runParams = Array.from({ length: totalRunPts }, (_, i) => i / (totalRunPts - 1));
          const runRows: Point[][] = Array.from({ length: vRowCount }, () => new Array<Point>(totalRunPts));
          for (let r = 0; r < run.length; r++) {
            const us = run[r];
            const startCol = stationCols[us];
            for (let vr = 0; vr < vRowCount; vr++) runRows[vr][r * mPer] = startCol[vr];
            for (let j = 1; j < mPer; j++) {
              const col = sampleInteriorCol(us, j / mPer);
              for (let vr = 0; vr < vRowCount; vr++) runRows[vr][r * mPer + j] = col[vr];
            }
          }
          const lastUs = run[run.length - 1];
          const lastEndCol = stationCols[closed ? (lastUs + 1) % uStripCount : lastUs + 1];
          for (let vr = 0; vr < vRowCount; vr++) runRows[vr][totalRunPts - 1] = lastEndCol[vr];

          const globalFitted = runRows.map(row => fitSplinePoles(row, runParams, 3));
          let worstGap = 0;
          for (let r = 0; r < run.length; r++) {
            const us = run[r];
            const uA = (r * mPer) / (totalRunPts - 1);
            const uB = ((r + 1) * mPer) / (totalRunPts - 1);
            const startCol = stationCols[us];
            const endCol = stationCols[closed ? (us + 1) % uStripCount : us + 1];
            let knotsU: number[] = [];
            let actualDegU = 3;
            const polesByV: Point[][] = [];
            for (let vr = 0; vr < vRowCount; vr++) {
              const subC = extractClampedSubCurve(
                globalFitted[vr].degree,
                globalFitted[vr].knots,
                globalFitted[vr].poles,
                uA,
                uB,
              );
              subC.poles[0] = [startCol[vr][0], startCol[vr][1], startCol[vr][2]];
              subC.poles[subC.poles.length - 1] = [endCol[vr][0], endCol[vr][1], endCol[vr][2]];
              knotsU = subC.knots;
              actualDegU = subC.degree;
              polesByV.push(subC.poles);
            }
            fittedStrips[us] = { degreeU: actualDegU, knotsU, polesByV };
            const g = maxStripBoundaryGap(us, actualDegU, knotsU, polesByV[0], polesByV[vRowCount - 1], mPer);
            if (g > worstGap) worstGap = g;
          }
          if (worstGap <= boundaryTargetMM) break;
          mPer *= 2;
        }
      }
    }
  }

  if (!(maxChord > tol * 10)) {
    throw new BlendSurfaceError('GEOMETRY', 'blend edges are coincident; select two separated edges');
  }

  interface StripPatch {
    surface: Surface;
    uCurveStart: Curve;
    uCurveEnd: Curve;
    vCurveStart: Curve;
    vCurveEnd: Curve;
  }

  const patches: StripPatch[] = [];
  let maxG1AngleDeg = 0;

  for (let us = 0; us < uStripCount; us++) {
    const { degreeU: actualDegU, knotsU, polesByV } = fittedStrips[us];
    const uPoleCount = polesByV[0].length;

    // Transpose to controlPoints[uIndex][vIndex]
    const controlPoints: Point[][] = [];
    for (let ui = 0; ui < uPoleCount; ui++) {
      const col: Point[] = [];
      for (let vr = 0; vr < vRowCount; vr++) col.push(polesByV[vr][ui]);
      controlPoints.push(col);
    }
    const weights = controlPoints.map(row => row.map(() => 1));
    const surface: Surface = makeSurface(`${id}_f_${us}`, actualDegU, degV, knotsU, [...knotsV], controlPoints, weights);
    validateSurface(surface);

    // Reject pinched/coplanar self-folding strips whose normal flips ~180° across adjacent v stations.
    if (continuity !== 'g0') {
      for (const uEval of G1_EVAL_U_SAMPLES) {
        let prevN = surfaceFrameAt(surface, uEval, 0).normal;
        for (let vi = 1; vi <= 32; vi++) {
          const curN = surfaceFrameAt(surface, uEval, vi / 32).normal;
          if (dot(prevN, curN) < -0.95) {
            throw new BlendSurfaceError(
              'GEOMETRY',
              'blend surface folds back onto itself (reversed normal); check flip_a/flip_b or bulge values',
            );
          }
          prevN = curN;
        }
      }
    }

    // Measure signed multi-sample G1 boundary tangency agreement on BOTH Side A (v = 1e-4)
    // and Side B (v = 1 - 1e-4) across u in {0.1, 0.5, 0.9}, detecting normal inversions honestly.
    if (continuity !== 'g0') {
      const sp = spans[us];
      for (const uEval of G1_EVAL_U_SAMPLES) {
        const sA = closed ? wrap01(sp.a0 + sp.da * uEval) : clamp01(sp.a0 + sp.da * uEval);
        const sampleA = samplerA.evalAt(sA, false, 'mid');
        if (sampleA.hasFace && len(sampleA.trueOutward) > 1e-9) {
          const sFrameA = surfaceFrameAt(surface, uEval, 1e-4);
          if (len(sFrameA.su) > 1e-12) {
            const refRawA = cross(unit(sFrameA.su), sampleA.trueOutward);
            if (len(refRawA) > 1e-9) {
              const cDotA = clamp(dot(sFrameA.normal, unit(refRawA)), -1, 1);
              const angleDegA = (Math.acos(cDotA) * 180) / Math.PI;
              if (angleDegA > maxG1AngleDeg) maxG1AngleDeg = angleDegA;
            }
          }
        }

        const sB = closed ? wrap01(sp.b0 + sp.db * uEval) : clamp01(sp.b0 + sp.db * uEval);
        const sampleB = samplerB.evalAt(sB, false, 'mid');
        if (sampleB.hasFace && len(sampleB.trueOutward) > 1e-9) {
          const sFrameB = surfaceFrameAt(surface, uEval, 1 - 1e-4);
          if (len(sFrameB.su) > 1e-12) {
            // Entering Side B smoothly requires Sv aligned with -trueOutwardB, so Su × (-trueOutwardB) = trueOutwardB × Su.
            const refRawB = cross(sampleB.trueOutward, unit(sFrameB.su));
            if (len(refRawB) > 1e-9) {
              const cDotB = clamp(dot(sFrameB.normal, unit(refRawB)), -1, 1);
              const angleDegB = (Math.acos(cDotB) * 180) / Math.PI;
              if (angleDegB > maxG1AngleDeg) maxG1AngleDeg = angleDegB;
            }
          }
        }
      }
    }

    const uStartPoles = controlPoints.map(row => row[0]);
    const uEndPoles = controlPoints.map(row => row[vRowCount - 1]);
    const vStartPoles = controlPoints[0];
    const vEndPoles = controlPoints[uPoleCount - 1];

    patches.push({
      surface,
      uCurveStart: isoCurveFromGrid(`${id}_eu0_${us}`, actualDegU, knotsU, uStartPoles),
      uCurveEnd: isoCurveFromGrid(`${id}_eu1_${us}`, actualDegU, knotsU, uEndPoles),
      vCurveStart: isoCurveFromGrid(`${id}_ev_${us}_0`, degV, knotsV, vStartPoles),
      vCurveEnd: isoCurveFromGrid(`${id}_ev_${us}_1`, degV, knotsV, vEndPoles),
    });
  }

  // Assemble exact shared vertices, edges, and faces into a strict sheet B-rep.
  const vertices: BrepVertexInput[] = [];
  const vertId = (vk: number, uk: number) => `${id}_v${vk}_${uk}`;
  for (let uk = 0; uk < uStationCount; uk++) {
    const pA = stationCols[uk][0];
    const pB = stationCols[uk][vRowCount - 1];
    vertices.push({ id: vertId(0, uk), point: clone3(pA), tolerance: tol });
    vertices.push({ id: vertId(1, uk), point: clone3(pB), tolerance: tol });
  }

  const edges: BrepEdgeInput[] = [];
  const uEdgeId = (vk: number, us: number) => `${id}_eu${vk}_${us}`;
  const vEdgeId = (uk: number) => `${id}_ev_${uk}`;
  const nextU = (us: number) => (closed ? (us + 1) % uStripCount : us + 1);

  for (let us = 0; us < uStripCount; us++) {
    edges.push({
      id: uEdgeId(0, us),
      curve: { ...patches[us].uCurveStart, id: uEdgeId(0, us) },
      vertices: [vertId(0, us), vertId(0, nextU(us))],
      tolerance: tol,
    });
    edges.push({
      id: uEdgeId(1, us),
      curve: { ...patches[us].uCurveEnd, id: uEdgeId(1, us) },
      vertices: [vertId(1, us), vertId(1, nextU(us))],
      tolerance: tol,
    });
  }
  for (let uk = 0; uk < uStationCount; uk++) {
    const eId = vEdgeId(uk);
    const curve = uk < uStripCount
      ? { ...patches[uk].vCurveStart, id: eId }
      : { ...patches[uStripCount - 1].vCurveEnd, id: eId };
    edges.push({
      id: eId,
      curve,
      vertices: [vertId(0, uk), vertId(1, uk)],
      tolerance: tol,
    });
  }

  const faces: BrepFaceInput[] = [];
  for (let us = 0; us < uStripCount; us++) {
    const uNext = nextU(us);
    faces.push({
      id: `${id}_f${us}`,
      name: `${id}.blend${us}`,
      surface: patches[us].surface,
      sense: 'forward',
      loops: [brepOuterLoop([
          brepUse(uEdgeId(0, us), 'forward'),
          brepUse(vEdgeId(uNext), 'forward'),
          brepUse(uEdgeId(1, us), 'reversed'),
          brepUse(vEdgeId(us), 'reversed'),
        ])],
    });
  }

  const body: BrepBodyInput = {
    id: `${id}_sheet`,
    kind: 'sheet',
    shells: [{ id: `${id}_shell`, closed: false, faces }],
  };

  const brep = buildBrep({
    source: { family: 'blend-surface', id },
    vertices,
    edges,
    bodies: [body],
    tolerance: tol,
  });
  normalizeBrepEdgeNames(brep);
  const check = checkBrepStrict(brep);
  if (!check.valid) {
    throw new BlendSurfaceError(
      'GEOMETRY',
      `blend surface produced invalid B-rep (${check.issues.slice(0, 3).join('; ')})`,
    );
  }

  return {
    brep,
    report: {
      faceCount: brep.faces.length,
      edgeCount: brep.edges.length,
      closedLoop: closed,
      continuity,
      bulge1,
      bulge2,
      maxG1AngleDeg: Number(maxG1AngleDeg.toFixed(3)),
    },
  };
}
