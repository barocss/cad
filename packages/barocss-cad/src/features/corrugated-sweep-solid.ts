// Exact rational NURBS corrugated tubular solid (curved bellows) along an open 3D NURBS path.
import type { Brep } from '../brep/brep-core.js';
import { assertNoSelfIntersectingRailPoints } from '../brep/rail-validation-internal.js';
import { resolveSweepAxes } from '../brep/sweep-solid.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { add, addScaled, clamp, cross, dir3, dist, div3, dot, len, scale, sub } from '../core/vec3.js';
import type { Curve, Point } from '../types.js';
import type { XY } from './extruded-profile-solid.js';
import { chordParameters } from './fit-plain.js';
import {
  QUAD_KNOTS,
  buildSkinnedSweepBrep,
  evalSmoothD1,
  interpolateCubicClamped,
  stepRmfX,
  type SweepPiece2,
} from './smooth-sweep-solid.js';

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

const ARC_W: readonly number[] = Object.freeze([1, Math.SQRT1_2, 1]);
const UNIT_OUTER_ARCS: readonly SweepPiece2[] = Object.freeze(
  ([[[1, 0], [1, 1], [0, 1]], [[0, 1], [-1, 1], [-1, 0]], [[-1, 0], [-1, -1], [0, -1]], [[0, -1], [1, -1], [1, 0]]] as readonly (readonly XY[])[])
    .map((p, srcIndex) => ({ degree: 2, knots: QUAD_KNOTS, p, w: ARC_W, srcIndex })),
);
const UNIT_INNER_ARCS: readonly SweepPiece2[] = Object.freeze(
  UNIT_OUTER_ARCS.map(a => ({ ...a, p: a.p.map(([x, y]) => [x, -y] as XY) })),
);

const unit = (v: readonly number[]): Point => {
  const l = len(v);
  if (!(l > 1e-12)) throw new RangeError('corrugated bellows path has a zero tangent');
  return div3(v, l);
};

function lagrangeDerivAt(p0: Point, p1: Point, p2: Point, u0: number, u1: number, u2: number, atEnd: boolean): Point {
  const d01 = u1 - u0, d02 = u2 - u0, d12 = u2 - u1;
  const w0 = atEnd ? d12 / (d01 * d02) : -(d01 + d02) / (d01 * d02);
  const w1 = atEnd ? -d02 / (d01 * d12) : d02 / (d01 * d12);
  const w2 = atEnd ? (d12 + d02) / (d02 * d12) : -d01 / (d02 * d12);
  return [w0 * p0[0] + w1 * p1[0] + w2 * p2[0], w0 * p0[1] + w1 * p1[1] + w2 * p2[1], w0 * p0[2] + w1 * p1[2] + w2 * p2[2]];
}

function endDerivatives(pts: readonly Point[], params: readonly number[]): [Point, Point] {
  const m = pts.length - 1;
  return [
    lagrangeDerivAt(pts[0], pts[1], pts[2], params[0], params[1], params[2], false),
    lagrangeDerivAt(pts[m - 2], pts[m - 1], pts[m], params[m - 2], params[m - 1], params[m], true),
  ];
}

function validateCorrugationSpec(spec: SweepCorrugationSpec) {
  if (!spec || typeof spec !== 'object') throw new RangeError('corrugation spec is required');
  const { rBase, rTip, ribs, amplitude, wall } = spec;
  const profile = spec.profile ?? 'sharp';
  if (!Number.isFinite(rBase) || rBase <= 0 || !Number.isFinite(rTip) || rTip <= 0) {
    throw new RangeError(`bellows rBase/rTip must be finite > 0 (got ${String(rBase)}, ${String(rTip)})`);
  }
  if (!Number.isFinite(ribs) || !Number.isInteger(ribs) || ribs < 1 || ribs > 32) {
    throw new RangeError(`bellows ribs must be an integer in [1, 32] (got ${String(ribs)})`);
  }
  if (!Number.isFinite(amplitude) || amplitude < 0 || (wall !== undefined && (!Number.isFinite(wall) || wall <= 0))) {
    throw new RangeError(`bellows amplitude/wall invalid (got ${String(amplitude)}, ${String(wall)})`);
  }
  if (profile !== 'sharp' && profile !== 'round') throw new RangeError(`bellows profile must be sharp or round`);
  const minR = Math.min(rBase, rTip);
  if (!Number.isFinite(minR - amplitude - (wall ?? 0)) || minR - amplitude - (wall ?? 0) <= 1e-3) {
    throw new RangeError(`bellows amplitude (${amplitude} mm)${wall !== undefined ? ` + wall (${wall} mm)` : ''} exceeds min radius (${minR} mm)`);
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
  const uC0 = cuff / totalLen, uC1 = (totalLen - cuff) / totalLen;
  const intervals: AxialInterval[] = [{ u0: 0, u1: uC0, evalR: () => rBase, isRoundPleat: false }];
  if (amplitude <= 1e-9) {
    const du = Math.max(1e-9, uC1 - uC0);
    intervals.push({ u0: uC0, u1: uC1, evalR: u => rBase + (rTip - rBase) * clamp((u - uC0) / du, 0, 1), isRoundPleat: false });
  } else {
    const pitch = pleatLen / ribs;
    for (let i = 0; i < ribs; i++) {
      const uA = (cuff + i * pitch) / totalLen, uM = (cuff + (i + 0.5) * pitch) / totalLen, uB = (cuff + (i + 1) * pitch) / totalLen;
      if (profile === 'round') {
        const evalRound = (u: number): number => {
          const t = clamp((u * totalLen - cuff) / pleatLen, 0, 1);
          const s = 1 - 2 * Math.abs(clamp((u - uA) / Math.max(1e-12, uB - uA), 0, 1) - 0.5);
          return rBase + (rTip - rBase) * t - amplitude * (1 - Math.cos(s * Math.PI * 0.5));
        };
        intervals.push({ u0: uA, u1: uM, evalR: evalRound, isRoundPleat: true }, { u0: uM, u1: uB, evalR: evalRound, isRoundPleat: true });
      } else {
        const rA = rBase + (rTip - rBase) * (i / ribs);
        const rV = rBase + (rTip - rBase) * ((i + 0.5) / ribs) - amplitude;
        const rB = rBase + (rTip - rBase) * ((i + 1) / ribs);
        intervals.push(
          { u0: uA, u1: uM, evalR: u => rA + (rV - rA) * clamp((u - uA) / Math.max(1e-12, uM - uA), 0, 1), isRoundPleat: false },
          { u0: uM, u1: uB, evalR: u => rV + (rB - rV) * clamp((u - uM) / Math.max(1e-12, uB - uM), 0, 1), isRoundPleat: false },
        );
      }
    }
  }
  intervals.push({ u0: uC1, u1: 1, evalR: () => rTip, isRoundPleat: false });
  return intervals;
}

function checkIntervalFoldOver(a: RmfFrame, b: RmfFrame): void {
  const stepLen = dist(b.p, a.p);
  if (!(stepLen > 1e-12)) throw new RangeError('corrugated bellows path has degenerate zero-length step');
  const tSum = add(a.t, b.t), tMidLen = len(tSum);
  const foldMsg = 'the path bends too tightly for this bellows profile: increase bend radius or reduce r_base/r_tip';
  if (!(tMidLen > 1e-6)) throw new RangeError(foldMsg);
  const tMid = div3(tSum, tMidLen);
  for (let k = 0; k < 16; k++) {
    const ang = (Math.PI * k) / 8, ca = Math.cos(ang), sa = Math.sin(ang);
    const q0 = addScaled(addScaled(a.p, a.x, a.rOut * ca), a.y, a.rOut * sa);
    const q1 = addScaled(addScaled(b.p, b.x, b.rOut * ca), b.y, b.rOut * sa);
    if (dot(sub(q1, q0), tMid) <= 1e-5 * stepLen) throw new RangeError(foldMsg);
  }
}

/** Builds an exact rational NURBS B-rep solid for a corrugated bellows along an open 3D NURBS path. */
export function buildCorrugatedSweepSolid(req: CorrugatedSweepSolidRequest): Brep {
  const id = req.id ?? 'bellows';
  const spec = validateCorrugationSpec(req.corrugation);
  const [t0, t1] = curveDomain(req.path);

  const nArc = 512;
  const arcT: number[] = new Array(nArc + 1), arcS: number[] = new Array(nArc + 1), probeP: Point[] = [];
  arcT[0] = t0; arcS[0] = 0;
  let prevP = evaluateCurve(req.path, t0);
  probeP.push(prevP);
  for (let k = 1; k <= nArc; k++) {
    const t = k === nArc ? t1 : t0 + ((t1 - t0) * k) / nArc;
    const pt = evaluateCurve(req.path, t);
    arcT[k] = t; arcS[k] = arcS[k - 1] + dist(pt, prevP);
    if (k % 8 === 0) probeP.push(pt);
    prevP = pt;
  }
  const totalLen = arcS[nArc];
  if (!(totalLen > 1e-6)) throw new RangeError('corrugated bellows path has no length');
  if (dist(probeP[0], probeP[probeP.length - 1]) < 1e-6 * Math.max(1, totalLen)) {
    throw new RangeError('corrugated bellows path must be open');
  }
  assertNoSelfIntersectingRailPoints(probeP, 'bellows path', false);

  const paramAtArcU = (u: number): number => {
    if (u <= 0) return t0;
    if (u >= 1) return t1;
    const target = u * totalLen;
    let lo = 0, hi = nArc;
    while (lo + 1 < hi) { const mid = (lo + hi) >> 1; if (arcS[mid] <= target) lo = mid; else hi = mid; }
    const ds = arcS[hi] - arcS[lo];
    return arcT[lo] + (ds > 0 ? (target - arcS[lo]) / ds : 0) * (arcT[hi] - arcT[lo]);
  };

  const tStart = unit(evalSmoothD1(req.path, t0, t0, t1).derivative);
  const resolvedAxes = resolveSweepAxes(req, tStart);
  let xInit = sub(resolvedAxes.xAxis, scale(tStart, dot(resolvedAxes.xAxis, tStart)));
  if (len(xInit) < 1e-6) xInit = sub(resolvedAxes.yAxis, scale(tStart, dot(resolvedAxes.yAxis, tStart)));
  if (len(xInit) < 1e-6) xInit = cross(Math.abs(tStart[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], tStart);
  const x0 = unit(xInit);

  const intervals = buildAxialIntervals(totalLen, spec.rBase, spec.rTip, spec.ribs, spec.amplitude, spec.profile);
  const isHollow = spec.wall !== undefined;
  const loopTemplates: readonly (readonly SweepPiece2[])[] = isHollow ? [UNIT_OUTER_ARCS, UNIT_INNER_ARCS] : [UNIT_OUTER_ARCS];

  const chunks: CorrugatedChunk[] = [];
  let prevFrame: RmfFrame = {
    p: evaluateCurve(req.path, t0), t: tStart, x: x0, y: unit(cross(tStart, x0)), rOut: spec.rBase,
    ...(isHollow ? { rIn: spec.rBase - spec.wall! } : {}),
  };
  const boundaryFrames: RmfFrame[] = [prevFrame];

  for (const iv of intervals) {
    const pA = prevFrame.p, pB = evaluateCurve(req.path, paramAtArcU(iv.u1)), segChord = dist(pB, pA);
    const cDir = segChord > 1e-9 ? dir3(pB, pA) : prevFrame.t;
    let turning = 0, maxDev = 0, prevTan = prevFrame.t;
    for (let k = 1; k <= 4; k++) {
      const d = evalSmoothD1(req.path, paramAtArcU(iv.u0 + ((iv.u1 - iv.u0) * k) / 4), t0, t1);
      const tan = unit(d.derivative);
      turning += Math.acos(clamp(dot(prevTan, tan), -1, 1));
      prevTan = tan;
      const dev = dist(d.point, addScaled(pA, cDir, dot(sub(d.point, pA), cDir)));
      if (dev > maxDev) maxDev = dev;
    }
    const isStraight = turning < 1e-6 && maxDev <= 1e-7 * Math.max(1, segChord);
    const mSub = iv.isRoundPleat ? 4 : (isStraight ? 1 : Math.max(3, Math.min(8, Math.ceil(turning / (Math.PI / 18)))));

    const segFrames: RmfFrame[] = [prevFrame];
    let cur = prevFrame;
    for (let k = 1; k <= mSub; k++) {
      const uk = k === mSub ? iv.u1 : iv.u0 + ((iv.u1 - iv.u0) * k) / mSub;
      const d = evalSmoothD1(req.path, paramAtArcU(uk), t0, t1);
      const tanK = unit(d.derivative), xk = stepRmfX(cur.p, cur.t, cur.x, d.point, tanK), rOut = iv.evalR(uk);
      const next: RmfFrame = { p: d.point, t: tanK, x: xk, y: unit(cross(tanK, xk)), rOut, ...(isHollow ? { rIn: rOut - spec.wall! } : {}) };
      checkIntervalFoldOver(cur, next);
      segFrames.push(next); cur = next;
    }

    const P = segFrames.map(f => f.p);
    if (mSub === 1) {
      chunks.push({
        degree: 1, knots: [0, 0, 1, 1], cp: P,
        loopAxes: loopTemplates.map((_, li) => ({
          cx: segFrames.map(f => scale(f.x, li === 0 ? f.rOut : f.rIn!)),
          cy: segFrames.map(f => scale(f.y, li === 0 ? f.rOut : f.rIn!)),
        })),
      });
    } else {
      const vParams = chordParameters(P);
      const [dP0, dP1] = endDerivatives(P, vParams);
      const fitP = interpolateCubicClamped(P, vParams, dP0, dP1);
      chunks.push({
        degree: 3, knots: fitP.knots, cp: fitP.points,
        loopAxes: loopTemplates.map((_, li) => {
          const rxPts = segFrames.map(f => scale(f.x, li === 0 ? f.rOut : f.rIn!));
          const ryPts = segFrames.map(f => scale(f.y, li === 0 ? f.rOut : f.rIn!));
          const [dRx0, dRx1] = endDerivatives(rxPts, vParams), [dRy0, dRy1] = endDerivatives(ryPts, vParams);
          return { cx: interpolateCubicClamped(rxPts, vParams, dRx0, dRx1).points, cy: interpolateCubicClamped(ryPts, vParams, dRy0, dRy1).points };
        }),
      });
    }
    prevFrame = cur;
    boundaryFrames.push(cur);
  }

  const first = boundaryFrames[0], last = boundaryFrames[chunks.length];
  const sLim = first.rOut + Math.max(1, 0.15 * first.rOut), eLim = last.rOut + Math.max(1, 0.15 * last.rOut);
  const { brep, report } = buildSkinnedSweepBrep({
    id,
    isClosed: false,
    loopsPieces: loopTemplates,
    chunks,
    ringFrameAt: (s, li) => {
      const bf = boundaryFrames[s], rad = li === 0 ? bf.rOut : bf.rIn!;
      return { p: bf.p, x: scale(bf.x, rad), y: scale(bf.y, rad) };
    },
    chunkAxesAt: (s, li) => chunks[s].loopAxes[li],
    wallName: (s, li, i) => `${li === 0 ? id : `${id}.hole0`}.side${i}.s${s}`,
    caps: {
      first,
      last,
      startBox: [-sLim, sLim, -sLim, sLim],
      endBox: [-eLim, eLim, -eLim, eLim],
      scaleAt: (isStart, li) => (isStart ? (li === 0 ? first.rOut : first.rIn!) : (li === 0 ? last.rOut : last.rIn!)),
    },
  });
  if (!report.valid) throw new RangeError(`corrugated bellows B-rep failed strict check: ${report.issues[0] ?? 'invalid topology'}`);
  return brep;
}
