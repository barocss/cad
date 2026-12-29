// Exact rational NURBS corrugated tubular solid (curved bellows) along an open 3D NURBS path.
//
// Sweeps a radius-modulated circular (or annular, when `wall` is set) cross-section along an open
// C1-smooth 3D NURBS centerline using rotation-minimising frames (RMF, double reflection).
// Every axial segment (cuffs and accordion rib flanks) becomes 4 exact quarter-circle rational
// quadratic NURBS wall patches per wall (outer + optional inner bore), closed by exact planar
// circular/annular start and end caps and strictly validated by `checkBrepStrict`.
import {
  buildBrep,
  brepOuterLoop,
  brepUse,
  checkBrepStrict,
  lineCurve,
  type Brep,
  type BrepBuildInput,
  type BrepFaceInput,
  type BrepLoopInput,
} from '../brep/brep-core.js';
import { assertNoSelfIntersectingRailPoints } from '../brep/rail-validation-internal.js';
import { resolveSweepAxes } from '../brep/sweep-solid.js';
import { evaluateCurveD1 } from '../core/derivatives.js';
import { curveDomain, evaluateCurve, makeCurve, makeSurface } from '../core/math.js';
import {
  add,
  addScaled,
  clamp,
  cross,
  dir3,
  dist,
  div3,
  dot,
  len,
  lenSq,
  scale,
  solveDenseLinearMulti,
  sub,
} from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';
import type { XY } from './extruded-profile-solid.js';
import { chordParameters, plainBasis, plainFindSpan } from './fit-plain.js';

export interface SweepCorrugationSpec {
  readonly rBase: number;
  readonly rTip: number;
  readonly ribs: number;
  readonly amplitude: number;
  readonly wall?: number;
  readonly profile?: 'sharp' | 'round';
}

export interface CorrugatedSweepSolidRequest {
  readonly id?: string;
  readonly path: Curve;
  readonly corrugation: SweepCorrugationSpec;
  readonly xAxis?: Point;
  readonly yAxis?: Point;
}

interface UnitArcPiece {
  readonly p: readonly XY[];
  readonly w: readonly number[];
}

interface RmfFrame {
  readonly p: Point;
  readonly t: Point;
  readonly x: Point;
  readonly y: Point;
  readonly rOut: number;
  readonly rIn?: number;
}

interface AxialInterval {
  readonly u0: number;
  readonly u1: number;
  readonly evalR: (u: number) => number;
  readonly isRoundPleat: boolean;
}

interface CorrugatedChunk {
  readonly degree: number;
  readonly knots: number[];
  readonly cp: Point[];
  readonly loopAxes: readonly { readonly cx: Point[]; readonly cy: Point[] }[];
}

const QUAD_KNOTS: readonly number[] = Object.freeze([0, 0, 0, 1, 1, 1]);
const INV_SQRT2 = Math.SQRT1_2;

const UNIT_OUTER_ARCS: readonly UnitArcPiece[] = Object.freeze([
  { p: [[1, 0], [1, 1], [0, 1]], w: [1, INV_SQRT2, 1] },
  { p: [[0, 1], [-1, 1], [-1, 0]], w: [1, INV_SQRT2, 1] },
  { p: [[-1, 0], [-1, -1], [0, -1]], w: [1, INV_SQRT2, 1] },
  { p: [[0, -1], [1, -1], [1, 0]], w: [1, INV_SQRT2, 1] },
]);

const UNIT_INNER_ARCS: readonly UnitArcPiece[] = Object.freeze([
  { p: [[1, 0], [1, -1], [0, -1]], w: [1, INV_SQRT2, 1] },
  { p: [[0, -1], [-1, -1], [-1, 0]], w: [1, INV_SQRT2, 1] },
  { p: [[-1, 0], [-1, 1], [0, 1]], w: [1, INV_SQRT2, 1] },
  { p: [[0, 1], [1, 1], [1, 0]], w: [1, INV_SQRT2, 1] },
]);

const unit = (v: readonly number[]): Point => {
  const l = len(v);
  if (!(l > 1e-12)) throw new RangeError('corrugated bellows path has a zero tangent');
  return div3(v, l);
};

const mapPoint = (p: Point, x: Point, y: Point, q: XY): Point =>
  addScaled(addScaled(p, x, q[0]), y, q[1]);

function evalSmoothD1(curve: Curve, u: number, t0: number, t1: number): { point: Point; derivative: Point } {
  const span = t1 - t0;
  const eps = 1e-7 * span;
  const clamped = clamp(u, t0, t1);
  try {
    const d = evaluateCurveD1(curve, clamped);
    if (len(d.derivative) > 1e-12) return d;
  } catch { /* fall through to interior one-sided evaluation */ }
  const probe = clamped <= t0 + eps ? t0 + eps : clamped >= t1 - eps ? t1 - eps : clamped;
  const d = evaluateCurveD1(curve, probe);
  if (!(len(d.derivative) > 1e-12)) {
    throw new RangeError('corrugated bellows path has a zero tangent');
  }
  return { point: evaluateCurve(curve, clamped), derivative: d.derivative };
}

function interpolateCubicClamped(
  points: readonly Point[],
  params: readonly number[],
  d0: Point,
  d1: Point,
): { knots: number[]; points: Point[] } {
  const M = points.length - 1;
  const n = M + 2;
  const knots = [0, 0, 0, 0, ...params.slice(1, M), 1, 1, 1, 1];
  const p0 = points[0];
  const pLast = points[M];
  const p1: Point = addScaled(p0, d0, knots[4] / 3);
  const pPrev: Point = addScaled(pLast, d1, -(1 - knots[M + 2]) / 3);

  const inner = M - 1;
  const A: number[][] = Array.from({ length: inner }, () => Array<number>(inner).fill(0));
  const rhs: number[][] = Array.from({ length: inner }, () => [0, 0, 0]);
  for (let k = 1; k < M; k++) {
    const u = params[k];
    const span = plainFindSpan(n, 3, u, knots);
    const N = plainBasis(span, u, 3, knots);
    const r = k - 1;
    const target = [points[k][0], points[k][1], points[k][2]];
    for (let j = 0; j <= 3; j++) {
      const idx = span - 3 + j;
      const w = N[j];
      if (!w) continue;
      if (idx === 0) { for (let c = 0; c < 3; c++) target[c] -= w * p0[c]; }
      else if (idx === 1) { for (let c = 0; c < 3; c++) target[c] -= w * p1[c]; }
      else if (idx === n - 1) { for (let c = 0; c < 3; c++) target[c] -= w * pPrev[c]; }
      else if (idx === n) { for (let c = 0; c < 3; c++) target[c] -= w * pLast[c]; }
      else A[r][idx - 2] = w;
    }
    rhs[r] = target;
  }
  const mid = solveDenseLinearMulti(A, rhs, 1e-14);
  if (!mid) throw new RangeError('corrugated bellows interpolation matrix is singular');
  return { knots, points: [p0, p1, ...(mid as Point[]), pPrev, pLast] };
}

function endDerivatives(pts: readonly Point[], params: readonly number[]): [Point, Point] {
  const m = pts.length - 1;
  // Exact 3-point Lagrange quadratic endpoint derivatives on nonuniform chord parameters.
  const u0 = params[0], u1 = params[1], u2 = params[2];
  const d01 = u1 - u0, d02 = u2 - u0, d12 = u2 - u1;
  const w00 = -(d01 + d02) / (d01 * d02);
  const w01 = d02 / (d01 * d12);
  const w02 = -d01 / (d02 * d12);
  const dStart: Point = [
    w00 * pts[0][0] + w01 * pts[1][0] + w02 * pts[2][0],
    w00 * pts[0][1] + w01 * pts[1][1] + w02 * pts[2][1],
    w00 * pts[0][2] + w01 * pts[1][2] + w02 * pts[2][2],
  ];

  const a0 = params[m - 2], a1 = params[m - 1], a2 = params[m];
  const e01 = a1 - a0, e02 = a2 - a0, e12 = a2 - a1;
  const v0 = e12 / (e01 * e02);
  const v1 = -e02 / (e01 * e12);
  const v2 = (e12 + e02) / (e02 * e12);
  const dEnd: Point = [
    v0 * pts[m - 2][0] + v1 * pts[m - 1][0] + v2 * pts[m][0],
    v0 * pts[m - 2][1] + v1 * pts[m - 1][1] + v2 * pts[m][1],
    v0 * pts[m - 2][2] + v1 * pts[m - 1][2] + v2 * pts[m][2],
  ];
  return [dStart, dEnd];
}

function validateCorrugationSpec(spec: SweepCorrugationSpec): {
  rBase: number;
  rTip: number;
  ribs: number;
  amplitude: number;
  wall?: number;
  profile: 'sharp' | 'round';
} {
  if (!spec || typeof spec !== 'object') {
    throw new RangeError('corrugation spec is required');
  }
  const { rBase, rTip, ribs, amplitude, wall } = spec;
  const profile = spec.profile ?? 'sharp';
  if (!Number.isFinite(rBase) || rBase <= 0) {
    throw new RangeError(`bellows rBase must be finite and > 0 (got ${String(rBase)})`);
  }
  if (!Number.isFinite(rTip) || rTip <= 0) {
    throw new RangeError(`bellows rTip must be finite and > 0 (got ${String(rTip)})`);
  }
  if (!Number.isFinite(ribs) || !Number.isInteger(ribs) || ribs < 1 || ribs > 32) {
    throw new RangeError(`bellows ribs must be an integer in [1, 32] (got ${String(ribs)})`);
  }
  if (!Number.isFinite(amplitude) || amplitude < 0) {
    throw new RangeError(`bellows amplitude must be finite and >= 0 (got ${String(amplitude)})`);
  }
  if (wall !== undefined && (!Number.isFinite(wall) || wall <= 0)) {
    throw new RangeError(`bellows wall must be finite and > 0 (got ${String(wall)})`);
  }
  if (profile !== 'sharp' && profile !== 'round') {
    throw new RangeError(`bellows profile must be sharp or round (got ${String(profile)})`);
  }
  const minInner = Math.min(rBase, rTip) - amplitude - (wall ?? 0);
  if (!Number.isFinite(minInner) || minInner <= 1e-3) {
    throw new RangeError(
      wall !== undefined
        ? `bellows wall (${wall} mm) and amplitude (${amplitude} mm) exceed minimum radius (${Math.min(rBase, rTip)} mm)`
        : `bellows amplitude (${amplitude} mm) exceeds minimum radius (${Math.min(rBase, rTip)} mm)`,
    );
  }
  return { rBase, rTip, ribs, amplitude, ...(wall !== undefined ? { wall } : {}), profile };
}

function buildAxialIntervals(
  totalLen: number,
  rBase: number,
  rTip: number,
  ribs: number,
  amplitude: number,
  profile: 'sharp' | 'round',
): AxialInterval[] {
  const cuff = Math.min(totalLen * 0.1, (totalLen / (ribs + 2)) * 0.6);
  const pleatLen = totalLen - 2 * cuff;
  const uCuff0 = cuff / totalLen;
  const uCuff1 = (totalLen - cuff) / totalLen;
  const intervals: AxialInterval[] = [
    { u0: 0, u1: uCuff0, evalR: () => rBase, isRoundPleat: false },
  ];

  if (amplitude <= 1e-9) {
    const du = Math.max(1e-9, uCuff1 - uCuff0);
    intervals.push({
      u0: uCuff0,
      u1: uCuff1,
      evalR: u => rBase + (rTip - rBase) * clamp((u - uCuff0) / du, 0, 1),
      isRoundPleat: false,
    });
  } else if (profile === 'round') {
    const pitch = pleatLen / ribs;
    for (let i = 0; i < ribs; i++) {
      const uA = (cuff + i * pitch) / totalLen;
      const uMid = (cuff + (i + 0.5) * pitch) / totalLen;
      const uB = (cuff + (i + 1) * pitch) / totalLen;
      const evalRound = (u: number): number => {
        const t = clamp((u * totalLen - cuff) / pleatLen, 0, 1);
        const ribPos = clamp((u - uA) / Math.max(1e-12, uB - uA), 0, 1);
        const s = 1 - 2 * Math.abs(ribPos - 0.5);
        const rEnv = rBase + (rTip - rBase) * t;
        return rEnv - amplitude * (1 - Math.cos(s * Math.PI * 0.5));
      };
      intervals.push({ u0: uA, u1: uMid, evalR: evalRound, isRoundPleat: true });
      intervals.push({ u0: uMid, u1: uB, evalR: evalRound, isRoundPleat: true });
    }
  } else {
    const pitch = pleatLen / ribs;
    for (let i = 0; i < ribs; i++) {
      const uA = (cuff + i * pitch) / totalLen;
      const uV = (cuff + (i + 0.5) * pitch) / totalLen;
      const uB = (cuff + (i + 1) * pitch) / totalLen;
      const rA = rBase + (rTip - rBase) * (i / ribs);
      const rV = rBase + (rTip - rBase) * ((i + 0.5) / ribs) - amplitude;
      const rB = rBase + (rTip - rBase) * ((i + 1) / ribs);
      intervals.push({
        u0: uA,
        u1: uV,
        evalR: u => rA + (rV - rA) * clamp((u - uA) / Math.max(1e-12, uV - uA), 0, 1),
        isRoundPleat: false,
      });
      intervals.push({
        u0: uV,
        u1: uB,
        evalR: u => rV + (rB - rV) * clamp((u - uV) / Math.max(1e-12, uB - uV), 0, 1),
        isRoundPleat: false,
      });
    }
  }

  intervals.push({ u0: uCuff1, u1: 1, evalR: () => rTip, isRoundPleat: false });
  return intervals;
}

function checkIntervalFoldOver(a: RmfFrame, b: RmfFrame): void {
  const stepLen = dist(b.p, a.p);
  if (!(stepLen > 1e-12)) {
    throw new RangeError('corrugated bellows path has degenerate zero-length step');
  }
  const tSum = add(a.t, b.t);
  const tMidLen = len(tSum);
  if (!(tMidLen > 1e-6)) {
    throw new RangeError('the path bends too tightly for this bellows profile: increase bend radius or reduce r_base/r_tip');
  }
  const tMid = div3(tSum, tMidLen);
  const samples = 16;
  const minForward = 1e-5 * stepLen;
  for (let k = 0; k < samples; k++) {
    const ang = (2 * Math.PI * k) / samples;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const q0 = addScaled(addScaled(a.p, a.x, a.rOut * ca), a.y, a.rOut * sa);
    const q1 = addScaled(addScaled(b.p, b.x, b.rOut * ca), b.y, b.rOut * sa);
    if (dot(sub(q1, q0), tMid) <= minForward) {
      throw new RangeError(
        'the path bends too tightly for this bellows profile: increase bend radius or reduce r_base/r_tip',
      );
    }
  }
}

/**
 * Builds an exact rational NURBS B-rep solid for a corrugated bellows along an open 3D NURBS path.
 */
export function buildCorrugatedSweepSolid(req: CorrugatedSweepSolidRequest): Brep {
  const id = req.id ?? 'bellows';
  const spec = validateCorrugationSpec(req.corrugation);
  const [t0, t1] = curveDomain(req.path);

  const nArc = 512;
  const arcT: number[] = new Array(nArc + 1);
  const arcS: number[] = new Array(nArc + 1);
  const probeP: Point[] = [];
  arcT[0] = t0;
  arcS[0] = 0;
  let prevP = evaluateCurve(req.path, t0);
  probeP.push(prevP);
  for (let k = 1; k <= nArc; k++) {
    const t = k === nArc ? t1 : t0 + ((t1 - t0) * k) / nArc;
    const pt = evaluateCurve(req.path, t);
    arcT[k] = t;
    arcS[k] = arcS[k - 1] + dist(pt, prevP);
    if (k % 8 === 0) probeP.push(pt);
    prevP = pt;
  }
  const totalLen = arcS[nArc];
  if (!(totalLen > 1e-6)) {
    throw new RangeError('corrugated bellows path has no length');
  }
  if (dist(probeP[0], probeP[probeP.length - 1]) < 1e-6 * Math.max(1, totalLen)) {
    throw new RangeError('corrugated bellows path must be open (distinct start and end points)');
  }
  assertNoSelfIntersectingRailPoints(probeP, 'bellows path', false);

  const paramAtArcU = (u: number): number => {
    if (u <= 0) return t0;
    if (u >= 1) return t1;
    const target = u * totalLen;
    let lo = 0, hi = nArc;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (arcS[mid] <= target) lo = mid;
      else hi = mid;
    }
    const ds = arcS[hi] - arcS[lo];
    const frac = ds > 0 ? (target - arcS[lo]) / ds : 0;
    return arcT[lo] + frac * (arcT[hi] - arcT[lo]);
  };

  const tStart = unit(evalSmoothD1(req.path, t0, t0, t1).derivative);
  const resolvedAxes = resolveSweepAxes(req, tStart);
  let xInit = sub(resolvedAxes.xAxis, scale(tStart, dot(resolvedAxes.xAxis, tStart)));
  if (len(xInit) < 1e-6) {
    xInit = sub(resolvedAxes.yAxis, scale(resolvedAxes.yAxis, dot(resolvedAxes.yAxis, tStart)));
  }
  if (len(xInit) < 1e-6) {
    const fallback: Point = Math.abs(tStart[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    xInit = cross(fallback, tStart);
  }
  const x0 = unit(xInit);
  const y0 = unit(cross(tStart, x0));

  const intervals = buildAxialIntervals(
    totalLen,
    spec.rBase,
    spec.rTip,
    spec.ribs,
    spec.amplitude,
    spec.profile,
  );
  const isHollow = spec.wall !== undefined;
  const loopTemplates: readonly (readonly UnitArcPiece[])[] = isHollow
    ? [UNIT_OUTER_ARCS, UNIT_INNER_ARCS]
    : [UNIT_OUTER_ARCS];

  // Sample continuous RMF frames across every axial interval and fit smooth NURBS chunks.
  const chunks: CorrugatedChunk[] = [];
  const boundaryFrames: RmfFrame[] = [];

  let prevFrame: RmfFrame = {
    p: evaluateCurve(req.path, t0),
    t: tStart,
    x: x0,
    y: y0,
    rOut: spec.rBase,
    ...(isHollow ? { rIn: spec.rBase - spec.wall! } : {}),
  };
  boundaryFrames.push(prevFrame);

  for (let sIdx = 0; sIdx < intervals.length; sIdx++) {
    const iv = intervals[sIdx];
    const pA = prevFrame.p;
    const tEndParam = paramAtArcU(iv.u1);
    const pB = evaluateCurve(req.path, tEndParam);
    const segChord = dist(pB, pA);
    const cDir = segChord > 1e-9 ? dir3(pB, pA) : prevFrame.t;

    // Check whether centerline is straight on this axial interval.
    let turning = 0;
    let maxDev = 0;
    let prevTan = prevFrame.t;
    for (let k = 1; k <= 4; k++) {
      const uk = iv.u0 + ((iv.u1 - iv.u0) * k) / 4;
      const tk = paramAtArcU(uk);
      const d = evalSmoothD1(req.path, tk, t0, t1);
      const tan = unit(d.derivative);
      turning += Math.acos(clamp(dot(prevTan, tan), -1, 1));
      prevTan = tan;
      const rel = sub(d.point, pA);
      const dev = dist(d.point, addScaled(pA, cDir, dot(rel, cDir)));
      if (dev > maxDev) maxDev = dev;
    }
    const isStraightCenterline = turning < 1e-6 && maxDev <= 1e-7 * Math.max(1, segChord);
    const mSub = iv.isRoundPleat ? 4 : (isStraightCenterline ? 1 : Math.max(3, Math.min(8, Math.ceil(turning / (Math.PI / 18)))));

    const segFrames: RmfFrame[] = [prevFrame];
    let cur = prevFrame;
    for (let k = 1; k <= mSub; k++) {
      const uk = k === mSub ? iv.u1 : iv.u0 + ((iv.u1 - iv.u0) * k) / mSub;
      const tk = paramAtArcU(uk);
      const d = evalSmoothD1(req.path, tk, t0, t1);
      const pk = d.point;
      const tanK = unit(d.derivative);
      const v1 = sub(pk, cur.p);
      const c1 = lenSq(v1);
      let xk: Point;
      if (c1 > 1e-24) {
        const rL = addScaled(cur.x, v1, (-2 * dot(v1, cur.x)) / c1);
        const tL = addScaled(cur.t, v1, (-2 * dot(v1, cur.t)) / c1);
        const v2 = sub(tanK, tL);
        const c2 = lenSq(v2);
        const rawX = c2 > 1e-30 ? addScaled(rL, v2, (-2 * dot(v2, rL)) / c2) : rL;
        // Re-orthogonalize against tanK to prevent numerical drift over many ribs.
        xk = unit(sub(rawX, scale(tanK, dot(rawX, tanK))));
      } else {
        xk = cur.x;
      }
      const yk = unit(cross(tanK, xk));
      const rOut = iv.evalR(uk);
      const next: RmfFrame = {
        p: pk,
        t: tanK,
        x: xk,
        y: yk,
        rOut,
        ...(isHollow ? { rIn: rOut - spec.wall! } : {}),
      };
      checkIntervalFoldOver(cur, next);
      segFrames.push(next);
      cur = next;
    }

    const P = segFrames.map(f => f.p);
    if (mSub === 1) {
      const loopAxes = loopTemplates.map((_, li) => ({
        cx: segFrames.map(f => scale(f.x, li === 0 ? f.rOut : f.rIn!)),
        cy: segFrames.map(f => scale(f.y, li === 0 ? f.rOut : f.rIn!)),
      }));
      chunks.push({ degree: 1, knots: [0, 0, 1, 1], cp: P, loopAxes });
    } else {
      const vParams = chordParameters(P);
      const [dP0, dP1] = endDerivatives(P, vParams);
      const fitP = interpolateCubicClamped(P, vParams, dP0, dP1);
      const loopAxes = loopTemplates.map((_, li) => {
        const rxPts = segFrames.map(f => scale(f.x, li === 0 ? f.rOut : f.rIn!));
        const ryPts = segFrames.map(f => scale(f.y, li === 0 ? f.rOut : f.rIn!));
        const [dRx0, dRx1] = endDerivatives(rxPts, vParams);
        const [dRy0, dRy1] = endDerivatives(ryPts, vParams);
        const fitRx = interpolateCubicClamped(rxPts, vParams, dRx0, dRx1);
        const fitRy = interpolateCubicClamped(ryPts, vParams, dRy0, dRy1);
        return { cx: fitRx.points, cy: fitRy.points };
      });
      chunks.push({ degree: 3, knots: fitP.knots, cp: fitP.points, loopAxes });
    }

    prevFrame = cur;
    boundaryFrames.push(cur);
  }

  const K = chunks.length;
  const ringCount = K + 1;
  const vertices: { id: string; point: Point }[] = [];
  const edges: BrepBuildInput['edges'][number][] = [];
  const faces: BrepFaceInput[] = [];
  const vertexPoint = new Map<string, Point>();

  const vid = (s: number, li: number, i: number) => `${id}_v${s}_${li}_${i}`;
  const rid = (s: number, li: number, i: number) => `${id}_r${s}_${li}_${i}`;
  const cid = (s: number, li: number, i: number) => `${id}_c${s}_${li}_${i}`;
  const wallName = (s: number, li: number, i: number) =>
    `${li === 0 ? id : `${id}.hole0`}.side${i}.s${s}`;

  // 1. Vertices, exact circular ring edges, seam edges, and rational NURBS walls.
  for (let li = 0; li < loopTemplates.length; li++) {
    const pcs = loopTemplates[li];
    const n = pcs.length;
    const ringPoles: Point[][][] = new Array(ringCount);

    for (let s = 0; s < ringCount; s++) {
      const bf = boundaryFrames[s];
      const rad = li === 0 ? bf.rOut : bf.rIn!;
      const rx = scale(bf.x, rad);
      const ry = scale(bf.y, rad);

      for (let i = 0; i < n; i++) {
        const pt = mapPoint(bf.p, rx, ry, pcs[i].p[0]);
        const vId = vid(s, li, i);
        vertices.push({ id: vId, point: pt });
        vertexPoint.set(vId, pt);
      }
      ringPoles[s] = new Array(n);
      for (let i = 0; i < n; i++) {
        const pc = pcs[i];
        const next = (i + 1) % n;
        const poles: Point[] = pc.p.map(q => mapPoint(bf.p, rx, ry, q));
        poles[0] = vertexPoint.get(vid(s, li, i))!;
        poles[poles.length - 1] = vertexPoint.get(vid(s, li, next))!;
        ringPoles[s][i] = poles;
        const rId = rid(s, li, i);
        const sideA = s === 0 ? `${id}.start` : wallName(s - 1, li, i);
        const sideB = s === K ? `${id}.end` : wallName(s, li, i);
        edges.push({
          id: rId,
          name: [sideA, sideB].sort().join('|'),
          curve: makeCurve(`${rId}c`, 2, [...QUAD_KNOTS], poles, [...pc.w]),
          vertices: [vid(s, li, i), vid(s, li, next)],
        });
      }
    }

    for (let s = 0; s < K; s++) {
      const ch = chunks[s];
      const ax = ch.loopAxes[li];
      const nCols = ch.cp.length;
      const onesV = Array<number>(nCols).fill(1);
      const seamCurves: Point[][] = new Array(n);

      for (let i = 0; i < n; i++) {
        const q = pcs[i].p[0];
        const rail: Point[] = new Array(nCols);
        for (let k = 0; k < nCols; k++) rail[k] = mapPoint(ch.cp[k], ax.cx[k], ax.cy[k], q);
        rail[0] = vertexPoint.get(vid(s, li, i))!;
        rail[nCols - 1] = vertexPoint.get(vid(s + 1, li, i))!;
        seamCurves[i] = rail;
        const seamId = cid(s, li, i);
        const prevWall = wallName(s, li, (i + n - 1) % n);
        const currWall = wallName(s, li, i);
        edges.push({
          id: seamId,
          name: [prevWall, currWall].sort().join('|'),
          curve: makeCurve(`${seamId}c`, ch.degree, [...ch.knots], rail, [...onesV]),
          vertices: [vid(s, li, i), vid(s + 1, li, i)],
        });
      }

      for (let i = 0; i < n; i++) {
        const pc = pcs[i];
        const next = (i + 1) % n;
        const startPoles = ringPoles[s][i];
        const endPoles = ringPoles[s + 1][i];
        const rows: Point[][] = pc.p.map((q, j) => {
          if (j === 0) return seamCurves[i];
          if (j === pc.p.length - 1) return seamCurves[next];
          const mid: Point[] = new Array(nCols);
          for (let k = 0; k < nCols; k++) mid[k] = mapPoint(ch.cp[k], ax.cx[k], ax.cy[k], q);
          mid[0] = startPoles[j];
          mid[nCols - 1] = endPoles[j];
          return mid;
        });
        const weights: number[][] = pc.w.map(w => Array<number>(nCols).fill(w));
        const faceId = `${id}_f${s}_${li}_${i}`;
        const surface: Surface = makeSurface(
          `${faceId}s`,
          2,
          ch.degree,
          [...QUAD_KNOTS],
          [...ch.knots],
          rows,
          weights,
        );
        faces.push({
          id: faceId,
          name: wallName(s, li, i),
          sense: 'forward',
          surface,
          loops: [brepOuterLoop([
            brepUse(rid(s, li, i), 'forward', lineCurve(`${faceId}_pc0`, [0, 0, 0], [1, 0, 0])),
            brepUse(cid(s, li, next), 'forward', lineCurve(`${faceId}_pc1`, [1, 0, 0], [1, 1, 0])),
            brepUse(rid(s + 1, li, i), 'reversed', lineCurve(`${faceId}_pc2`, [0, 1, 0], [1, 1, 0])),
            brepUse(cid(s, li, i), 'reversed', lineCurve(`${faceId}_pc3`, [0, 0, 0], [0, 1, 0])),
          ])],
        });
      }
    }
  }

  // 2. Exact planar circular/annular end caps (`<id>.start` facing -T0, `<id>.end` facing +TK).
  const first = boundaryFrames[0];
  const last = boundaryFrames[K];
  const startPad = Math.max(1, 0.15 * first.rOut);
  const startLim = first.rOut + startPad;
  const negY0: Point = [-first.y[0], -first.y[1], -first.y[2]];
  const negT0: Point = [-first.t[0], -first.t[1], -first.t[2]];
  const startCapSurface: Surface = makeSurface(
    `${id}_start_s`,
    1,
    1,
    [-startLim, -startLim, startLim, startLim],
    [-startLim, -startLim, startLim, startLim],
    [
      [mapPoint(first.p, first.x, negY0, [-startLim, -startLim]), mapPoint(first.p, first.x, negY0, [-startLim, startLim])],
      [mapPoint(first.p, first.x, negY0, [startLim, -startLim]), mapPoint(first.p, first.x, negY0, [startLim, startLim])],
    ],
    [[1, 1], [1, 1]],
  );
  const startCapLoops: BrepLoopInput[] = loopTemplates.map((pcs, li) => {
    const rad = li === 0 ? first.rOut : first.rIn!;
    const uses: BrepLoopInput['uses'][number][] = [];
    for (let k = pcs.length - 1; k >= 0; k--) {
      const pc = pcs[k];
      const pcurve = makeCurve(
        `${id}_start_pc_${li}_${k}`,
        2,
        [...QUAD_KNOTS],
        pc.p.map(q => [q[0] * rad, -q[1] * rad, 0] as Point),
        [...pc.w],
      );
      uses.push(brepUse(rid(0, li, k), 'reversed', pcurve));
    }
    return { kind: li === 0 ? 'outer' : 'inner', uses };
  });
  faces.push({
    id: `${id}_start`,
    name: `${id}.start`,
    sense: 'forward',
    surface: startCapSurface,
    analytic: { kind: 'plane', origin: first.p, normal: negT0, xAxis: first.x, yAxis: negY0 },
    loops: startCapLoops,
  });

  const endPad = Math.max(1, 0.15 * last.rOut);
  const endLim = last.rOut + endPad;
  const endCapSurface: Surface = makeSurface(
    `${id}_end_s`,
    1,
    1,
    [-endLim, -endLim, endLim, endLim],
    [-endLim, -endLim, endLim, endLim],
    [
      [mapPoint(last.p, last.x, last.y, [-endLim, -endLim]), mapPoint(last.p, last.x, last.y, [-endLim, endLim])],
      [mapPoint(last.p, last.x, last.y, [endLim, -endLim]), mapPoint(last.p, last.x, last.y, [endLim, endLim])],
    ],
    [[1, 1], [1, 1]],
  );
  const endCapLoops: BrepLoopInput[] = loopTemplates.map((pcs, li) => {
    const rad = li === 0 ? last.rOut : last.rIn!;
    const uses: BrepLoopInput['uses'][number][] = [];
    for (let k = 0; k < pcs.length; k++) {
      const pc = pcs[k];
      const pcurve = makeCurve(
        `${id}_end_pc_${li}_${k}`,
        2,
        [...QUAD_KNOTS],
        pc.p.map(q => [q[0] * rad, q[1] * rad, 0] as Point),
        [...pc.w],
      );
      uses.push(brepUse(rid(K, li, k), 'forward', pcurve));
    }
    return { kind: li === 0 ? 'outer' : 'inner', uses };
  });
  faces.push({
    id: `${id}_end`,
    name: `${id}.end`,
    sense: 'forward',
    surface: endCapSurface,
    analytic: { kind: 'plane', origin: last.p, normal: last.t, xAxis: last.x, yAxis: last.y },
    loops: endCapLoops,
  });

  const brep = buildBrep({
    source: { family: 'sweep-curve', id },
    vertices,
    edges,
    bodies: [{ id, kind: 'solid', shells: [{ id: `${id}.shell`, faces, closed: true }] }],
  });
  const report = checkBrepStrict(brep);
  if (!report.valid) {
    throw new RangeError(`corrugated bellows B-rep failed strict check: ${report.issues[0] ?? 'invalid topology'}`);
  }
  return brep;
}
