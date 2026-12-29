import { resolveSweepAxes } from '../brep/sweep-solid.js';
// Smooth tensor-product NURBS B-rep skinning for open 3D `sweep-curve` paths (issue #1068).
//
// Sweeps a validated closed line/arc profile (with optional holes) along an open, C1-smooth 3D NURBS
// path using rotation-minimising frames (RMF, double reflection). Each profile segment (with circular
// arcs split into <= 90 deg exact rational quadratic spans) becomes compact NURBS wall patches
// (degreeU in {1, 2}, degreeV in {1, 3}, <= 16 V control points per patch) instead of thousands of
// planar triangle facets, capped by exact planar end faces (`<id>.start`, `<id>.end`) with exact
// linear/quadratic pcurves.
//
// Long paths requiring more than 16 V control points are split by exact Boehm knot insertion on the
// joint 9D trajectory (P(v), X(v), Y(v)), preserving C2/G1 normal continuity across every interior
// ring seam so downstream `offsetShell` / `regionShell` work cleanly without [SHELL_WALL_UNION].
//
// If the path has C0 kinks, zero-tangent cusps, or the resulting B-rep fails strict validation,
// returns `null` so callers can fall back to the faceted `sweepSolid` builder.
import { buildBrep, type Brep, type BrepBuildInput, type BrepFaceInput, type BrepLoopInput, lineCurve, checkBrepStrict, brepOuterLoop, brepUse } from '../brep/brep-core.js';
import { tryExactClosedPlanarSweep } from '../brep/exact-closed-planar-sweep.js';
import { assertNoSelfIntersectingRailPoints } from '../brep/rail-validation-internal.js';
import { assertSweepNoFoldOver } from '../brep/sweep-solid.js';
import { buildProfileLoop, type ProfileLoop, type ProfileSegmentInput, type XY } from './extruded-profile-solid.js';
import { chordParameters, plainBasis, plainFindSpan } from './fit-plain.js';
import { curveDomain, evaluateCurve, makeCurve, makeSurface } from '../core/math.js';
import { evaluateCurveD1 } from '../core/derivatives.js';
import type { SideTags } from '../document/side-names.js';
import type { Curve, Point, Surface } from '../types.js';
import { cross, dot, solveDenseLinearMulti, sub, dist, len, len2, add, div3, dir3, lenSq, clone3, addScaled, scale, clamp } from '../core/vec3.js';

import { incMapCount } from '../core/kernel-ssot-utils.js';

export interface SmoothSweepSolidRequest {
  readonly id?: string;
  readonly outer: readonly ProfileSegmentInput[];
  readonly holes?: readonly (readonly ProfileSegmentInput[])[];
  readonly xAxis?: Point;
  readonly yAxis?: Point;
  readonly path: Curve;
  readonly sideTags?: SideTags;
}

export interface SweepPiece2 {
  readonly degree: number;
  readonly knots: readonly number[];
  readonly p: readonly XY[];
  readonly w: readonly number[];
  readonly srcIndex: number;
}
type Piece2 = SweepPiece2 & { readonly p: XY[] };

export interface SkinnedSweepBrepInput {
  readonly id: string;
  readonly isClosed: boolean;
  readonly loopsPieces: readonly (readonly SweepPiece2[])[];
  readonly chunks: readonly { readonly degree: number; readonly knots: readonly number[]; readonly cp: readonly Point[] }[];
  readonly ringFrameAt: (s: number, li: number) => { readonly p: Point; readonly x: Point; readonly y: Point };
  readonly chunkAxesAt: (s: number, li: number) => { readonly cx: readonly Point[]; readonly cy: readonly Point[] };
  readonly wallName: (s: number, li: number, i: number) => string;
  readonly caps?: {
    readonly first: Frame;
    readonly last: Frame;
    readonly startBox: readonly [number, number, number, number];
    readonly endBox: readonly [number, number, number, number];
    readonly scaleAt?: (isStart: boolean, li: number) => number;
  };
}

/** Builds a strictly validated rational NURBS swept solid B-rep from ring frames, trajectory chunks, and optional end caps. */
export function buildSkinnedSweepBrep(spec: SkinnedSweepBrepInput): { readonly brep: Brep; readonly report: ReturnType<typeof checkBrepStrict> } {
  const { id, isClosed, loopsPieces, chunks, ringFrameAt, chunkAxesAt, wallName, caps } = spec;
  const K = chunks.length;
  const ringCount = isClosed ? K : K + 1;
  const vertices: { id: string; point: Point }[] = [];
  const edges: BrepBuildInput['edges'][number][] = [];
  const faces: BrepFaceInput[] = [];
  const facesByLoop: BrepFaceInput[][] = loopsPieces.map(() => []);
  const vertexPoint = new Map<string, Point>();
  const vid = (s: number, li: number, i: number) => `${id}_v${s}_${li}_${i}`;
  const rid = (s: number, li: number, i: number) => `${id}_r${s}_${li}_${i}`;
  const cid = (s: number, li: number, i: number) => `${id}_c${s}_${li}_${i}`;

  for (let li = 0; li < loopsPieces.length; li++) {
    const pcs = loopsPieces[li];
    const n = pcs.length;
    const ringPoles: Point[][][] = new Array(ringCount);
    for (let s = 0; s < ringCount; s++) {
      const rf = ringFrameAt(s, li);
      for (let i = 0; i < n; i++) {
        const pt = mapPoint(rf.p, rf.x, rf.y, pcs[i].p[0]);
        const vId = vid(s, li, i);
        vertices.push({ id: vId, point: pt });
        vertexPoint.set(vId, pt);
      }
      ringPoles[s] = new Array(n);
      for (let i = 0; i < n; i++) {
        const pc = pcs[i];
        const next = (i + 1) % n;
        const poles: Point[] = pc.p.map(q => mapPoint(rf.p, rf.x, rf.y, q));
        poles[0] = vertexPoint.get(vid(s, li, i))!;
        poles[poles.length - 1] = vertexPoint.get(vid(s, li, next))!;
        ringPoles[s][i] = poles;
        const rId = rid(s, li, i);
        const sideA = isClosed ? wallName((s - 1 + K) % K, li, i) : (s === 0 ? `${id}.start` : wallName(s - 1, li, i));
        const sideB = isClosed ? wallName(s, li, i) : (s === K ? `${id}.end` : wallName(s, li, i));
        edges.push({
          id: rId,
          name: [sideA, sideB].sort().join('|') + (isClosed && K <= 2 ? `#${s}` : ''),
          curve: makeCurve(`${rId}c`, pc.degree, [...pc.knots], poles, [...pc.w]),
          vertices: [vid(s, li, i), vid(s, li, next)],
        });
      }
    }
    for (let s = 0; s < K; s++) {
      const nextS = isClosed ? (s + 1) % K : s + 1;
      const ch = chunks[s];
      const ax = chunkAxesAt(s, li);
      const nCols = ch.cp.length;
      const onesV = Array<number>(nCols).fill(1);
      const seamCurves: Point[][] = new Array(n);
      for (let i = 0; i < n; i++) {
        const q = pcs[i].p[0];
        const rail: Point[] = new Array(nCols);
        for (let k = 0; k < nCols; k++) rail[k] = mapPoint(ch.cp[k], ax.cx[k], ax.cy[k], q);
        rail[0] = vertexPoint.get(vid(s, li, i))!;
        rail[nCols - 1] = vertexPoint.get(vid(nextS, li, i))!;
        seamCurves[i] = rail;
        const seamId = cid(s, li, i);
        edges.push({
          id: seamId,
          name: [wallName(s, li, (i + n - 1) % n), wallName(s, li, i)].sort().join('|') + (n <= 2 ? `#${i}` : ''),
          curve: makeCurve(`${seamId}c`, ch.degree, [...ch.knots], rail, [...onesV]),
          vertices: [vid(s, li, i), vid(nextS, li, i)],
        });
      }
      for (let i = 0; i < n; i++) {
        const pc = pcs[i];
        const next = (i + 1) % n;
        const rows: Point[][] = pc.p.map((q, j) => {
          if (j === 0) return seamCurves[i];
          if (j === pc.p.length - 1) return seamCurves[next];
          const mid: Point[] = new Array(nCols);
          for (let k = 0; k < nCols; k++) mid[k] = mapPoint(ch.cp[k], ax.cx[k], ax.cy[k], q);
          mid[0] = ringPoles[s][i][j];
          mid[nCols - 1] = ringPoles[nextS][i][j];
          return mid;
        });
        const faceId = `${id}_f${s}_${li}_${i}`;
        const faceInput: BrepFaceInput = {
          id: faceId,
          name: wallName(s, li, i),
          sense: 'forward',
          surface: makeSurface(`${faceId}s`, pc.degree, ch.degree, [...pc.knots], [...ch.knots], rows, pc.w.map(w => Array<number>(nCols).fill(w))),
          loops: [brepOuterLoop([
            brepUse(rid(s, li, i), 'forward', lineCurve(`${faceId}_pc0`, [0, 0, 0], [1, 0, 0])),
            brepUse(cid(s, li, next), 'forward', lineCurve(`${faceId}_pc1`, [1, 0, 0], [1, 1, 0])),
            brepUse(rid(nextS, li, i), 'reversed', lineCurve(`${faceId}_pc2`, [0, 1, 0], [1, 1, 0])),
            brepUse(cid(s, li, i), 'reversed', lineCurve(`${faceId}_pc3`, [0, 0, 0], [0, 1, 0])),
          ])],
        };
        faces.push(faceInput);
        facesByLoop[li].push(faceInput);
      }
    }
  }

  if (!isClosed && caps) {
    const pushCap = (isStart: boolean) => {
      const tag = isStart ? 'start' : 'end';
      const frame = isStart ? caps.first : caps.last;
      const [uLo, uHi, vLo, vHi] = isStart ? caps.startBox : caps.endBox;
      const yAxis: Point = isStart ? [-frame.y[0], -frame.y[1], -frame.y[2]] : frame.y;
      const normal: Point = isStart ? [-frame.t[0], -frame.t[1], -frame.t[2]] : frame.t;
      const ySign = isStart ? -1 : 1;
      const ringIdx = isStart ? 0 : K;
      const surface: Surface = makeSurface(
        `${id}_${tag}_s`, 1, 1, [uLo, uLo, uHi, uHi], [vLo, vLo, vHi, vHi],
        [
          [mapPoint(frame.p, frame.x, yAxis, [uLo, vLo]), mapPoint(frame.p, frame.x, yAxis, [uLo, vHi])],
          [mapPoint(frame.p, frame.x, yAxis, [uHi, vLo]), mapPoint(frame.p, frame.x, yAxis, [uHi, vHi])],
        ],
        [[1, 1], [1, 1]],
      );
      const loops: BrepLoopInput[] = loopsPieces.map((pcs, li) => {
        const sc = caps.scaleAt ? caps.scaleAt(isStart, li) : 1;
        const uses: BrepLoopInput['uses'][number][] = [];
        for (let step = 0; step < pcs.length; step++) {
          const k = isStart ? pcs.length - 1 - step : step;
          const pc = pcs[k];
          const pcurve: Curve = makeCurve(`${id}_${tag}_pc_${li}_${k}`, pc.degree, [...pc.knots], pc.p.map(q => [q[0] * sc, ySign * q[1] * sc, 0] as Point), [...pc.w]);
          uses.push(brepUse(rid(ringIdx, li, k), isStart ? 'reversed' : 'forward', pcurve));
        }
        return { kind: li === 0 ? 'outer' : 'inner', uses };
      });
      faces.push({
        id: `${id}_${tag}`,
        name: `${id}.${tag}`,
        sense: 'forward',
        surface,
        analytic: { kind: 'plane', origin: frame.p, normal, xAxis: frame.x, yAxis },
        loops,
      });
    };
    pushCap(true);
    pushCap(false);
  }

  const shells = isClosed
    ? facesByLoop.map((loopFaces, li) => ({ id: li === 0 ? `${id}.shell` : `${id}.cavity${li - 1}`, faces: loopFaces, closed: true }))
    : [{ id: `${id}.shell`, faces, closed: true }];
  const brep = buildBrep({ source: { family: 'sweep-curve', id }, vertices, edges, bodies: [{ id, kind: 'solid', shells }] });
  return { brep, report: checkBrepStrict(brep) };
}

interface Frame {
  readonly p: Point;
  readonly t: Point;
  readonly x: Point;
  readonly y: Point;
}

interface SampledFrames {
  readonly frames: Frame[];
  /** Approximate dT/dv at start (v=0) and end (v=1), normalized to chord-length parameter v in [0, 1]. */
  readonly dT0: Point;
  readonly dT1: Point;
  /** Distributed closure twist angle (radians) absorbed across the loop when `closed` is true (0 for open paths). */
  readonly twistAngle: number;
}

interface FrameChunk {
  readonly degree: number;
  readonly knots: number[];
  readonly cp: Point[];
  readonly cx: Point[];
  readonly cy: Point[];
}

const LINE_KNOTS: readonly number[] = Object.freeze([0, 0, 1, 1]);
export const QUAD_KNOTS: readonly number[] = Object.freeze([0, 0, 0, 1, 1, 1]);
const MAX_SURFACE_V_POLES = 16;

const unit = (a: readonly number[]): Point => {
  const l = len(a);
  if (!(l > 0)) throw new RangeError('the path stops (a zero tangent)');
  return div3(a, l);
};
const along = (a: readonly number[], k: number, b: readonly number[]): Point => addScaled(a, b, k);

export const mapSweepPoint = (p: Point, x: Point, y: Point, q: XY): Point => addScaled(addScaled(p, x, q[0]), y, q[1]);
const mapPoint = mapSweepPoint;

/** Single double-reflection RMF frame step with tangent re-orthogonalization. */
export function stepRmfX(curP: Point, curT: Point, curX: Point, nextP: Point, nextT: Point): Point {
  const v1 = sub(nextP, curP);
  const c1 = lenSq(v1);
  if (!(c1 > 1e-24)) return curX;
  const rL = addScaled(curX, v1, (-2 * dot(v1, curX)) / c1);
  const tL = addScaled(curT, v1, (-2 * dot(v1, curT)) / c1);
  const v2 = sub(nextT, tL);
  const c2 = lenSq(v2);
  const nextX = c2 > 1e-30 ? addScaled(rL, v2, (-2 * dot(v2, rL)) / c2) : rL;
  return unit(sub(nextX, scale(nextT, dot(nextX, nextT))));
}

/**
 * Clamped cubic B-spline interpolation with prescribed endpoint derivatives D0, D1 (NURBS Book §9.2.2).
 * Produces M+3 poles and clamped knots [0,0,0,0, u_1..u_{M-1}, 1,1,1,1] so C'(0) === D0 and C'(1) === D1
 * to floating-point precision (ensuring swept walls meet planar end caps at an exact right angle).
 */
export function interpolateCubicClamped(
  points: readonly Point[],
  params: readonly number[],
  d0: Point,
  d1: Point,
): { knots: number[]; points: Point[] } {
  const M = points.length - 1;
  const n = M + 2; // last pole index (total M+3 poles)
  const knots = [0, 0, 0, 0, ...params.slice(1, M), 1, 1, 1, 1];
  const p0 = points[0];
  const pLast = points[M];
  const p1: Point = along(p0, knots[4] / 3, d0);
  const pPrev: Point = along(pLast, -(1 - knots[M + 2]) / 3, d1);
  if (M === 1) return { knots, points: [p0, p1, pPrev, pLast] };

  const inner = M - 1; // unknowns P[2..M]
  const A: number[][] = Array.from({ length: inner }, () => Array<number>(inner).fill(0));
  const rhs: number[][] = Array.from({ length: inner }, () => [0, 0, 0]);
  for (let k = 1; k < M; k++) {
    const u = params[k];
    const span = plainFindSpan(n, 3, u, knots);
    const N = plainBasis(span, u, 3, knots);
    const r = k - 1;
    const target = [...points[k]];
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
  if (!mid) throw new RangeError('singular clamped interpolation matrix');
  return { knots, points: [p0, p1, ...mid as Point[], pPrev, pLast] };
}

/** Normalizes a clamped knot vector linearly onto [0, 1]. */
function normalizeKnots(knots: readonly number[]): number[] {
  const lo = knots[0], hi = knots[knots.length - 1], span = hi - lo;
  if (!(span > 0)) return [...knots];
  return knots.map(u => {
    const t = (u - lo) / span;
    if (t <= 1e-15) return 0;
    if (t >= 1 - 1e-15) return 1;
    return t;
  });
}

/** Inserts knot `u` once into a clamped degree-`p` B-spline of D-dimensional poles (Boehm A5.1). */
function insertKnotOnce(p: number, knots: readonly number[], poles: readonly number[][], u: number): { knots: number[]; poles: number[][] } {
  const n = poles.length - 1;
  let k = p;
  for (let i = p; i <= n; i++) {
    if (knots[i] <= u && u < knots[i + 1]) { k = i; break; }
  }
  const newKnots = [...knots.slice(0, k + 1), u, ...knots.slice(k + 1)];
  const dim = poles[0].length;
  const newPoles: number[][] = new Array(n + 2);
  for (let i = 0; i <= k - p; i++) newPoles[i] = poles[i];
  for (let i = k - p + 1; i <= k; i++) {
    const denom = knots[i + p] - knots[i];
    const alpha = denom > 0 ? (u - knots[i]) / denom : 0;
    const prev = poles[i - 1], curr = poles[i];
    const q = new Array<number>(dim);
    for (let d = 0; d < dim; d++) q[d] = (1 - alpha) * prev[d] + alpha * curr[d];
    newPoles[i] = q;
  }
  for (let i = k + 1; i <= n + 1; i++) newPoles[i] = poles[i - 1];
  return { knots: newKnots, poles: newPoles };
}

/** Splits a clamped degree-`p` B-spline exactly at parameter `u` (interior) into two clamped sub-splines. */
function splitSplineAt(
  p: number,
  knots: readonly number[],
  poles: readonly number[][],
  u: number,
): { left: { knots: number[]; poles: number[][] }; right: { knots: number[]; poles: number[][] } } {
  let U = [...knots];
  let P = poles.map(v => [...v]);
  let mult = 0;
  for (const x of U) if (Math.abs(x - u) <= 1e-12) mult++;
  for (let m = mult; m < p; m++) {
    const next = insertKnotOnce(p, U, P, u);
    U = next.knots;
    P = next.poles;
  }
  let r = -1;
  for (let i = 0; i < U.length; i++) if (Math.abs(U[i] - u) <= 1e-12) r = i;
  const leftKnots = [...U.slice(0, r + 1), U[r]];
  const leftPoles = P.slice(0, r - p + 1);
  const rightKnots = [U[r], ...U.slice(r - p + 1)];
  const rightPoles = P.slice(r - p);
  return {
    left: { knots: leftKnots, poles: leftPoles },
    right: { knots: rightKnots, poles: rightPoles },
  };
}

/** Splits a joint (CP, CX, CY) trajectory into C2-continuous chunks each having <= 16 V poles. */
function splitFrameTrajectory(
  degree: number,
  knots: readonly number[],
  cp: readonly Point[],
  cx: readonly Point[],
  cy: readonly Point[],
  minChunks = 1,
): FrameChunk[] {
  const unpack = (U: readonly number[], P: readonly number[][]): FrameChunk => ({
    degree,
    knots: normalizeKnots(U),
    cp: P.map(v => clone3(v) as Point),
    cx: P.map(v => [v[3], v[4], v[5]] as Point),
    cy: P.map(v => [v[6], v[7], v[8]] as Point),
  });
  const packed: number[][] = cp.map((p, k) => [p[0], p[1], p[2], cx[k][0], cx[k][1], cx[k][2], cy[k][0], cy[k][1], cy[k][2]]);
  const queue: { knots: number[]; poles: number[][] }[] = [{ knots: [...knots], poles: packed }];
  const done: FrameChunk[] = [];
  while (queue.length) {
    const cur = queue.shift()!;
    const needMoreChunks = done.length + queue.length + 1 < minChunks;
    if (cur.poles.length <= MAX_SURFACE_V_POLES && !needMoreChunks) {
      done.push(unpack(cur.knots, cur.poles));
      continue;
    }
    // Split at the median distinct interior knot (exact knot-insertion bisection).
    const lo = cur.knots[0], hi = cur.knots[cur.knots.length - 1];
    const interior: number[] = [];
    for (const u of cur.knots) {
      if (u <= lo + 1e-12 || u >= hi - 1e-12) continue;
      if (!interior.length || Math.abs(u - interior[interior.length - 1]) > 1e-12) interior.push(u);
    }
    const splitU = interior.length ? interior[Math.floor(interior.length / 2)] : (lo + hi) / 2;
    const { left, right } = splitSplineAt(degree, cur.knots, cur.poles, splitU);
    queue.unshift(left, right);
  }
  return done;
}

/** Splits a CCW ProfileLoop into exact linear and <= 90 deg rational quadratic 2D Bezier pieces, shifted by (cx, cy). */
function loopToPieces(loop: ProfileLoop, cx: number, cy: number, reverseToCW: boolean): Piece2[] {
  const segCount = loop.segments.length;
  const pieces: Piece2[] = [];
  for (let gi = 0; gi < segCount; gi++) {
    const g = loop.segments[gi];
    const srcIndex = loop.reversed ? segCount - 1 - gi : gi;
    if (g.kind === 'line') {
      pieces.push({
        degree: 1,
        knots: [...LINE_KNOTS],
        p: [[g.start[0] - cx, g.start[1] - cy], [g.end[0] - cx, g.end[1] - cy]],
        w: [1, 1],
        srcIndex,
      });
      continue;
    }
    if (g.kind === 'nurbs') {
      pieces.push({
        degree: g.degree,
        knots: [...g.knots],
        p: g.controlPoints.map(q => [q[0] - cx, q[1] - cy]),
        w: g.weights,
        srcIndex,
      });
      continue;
    }
    const spans = Math.max(1, Math.ceil(Math.abs(g.sweep) / (Math.PI / 2) - 1e-9));
    const cc: XY = [g.center[0] - cx, g.center[1] - cy];
    const r = g.radius;
    for (let k = 0; k < spans; k++) {
      const a0 = g.startAngle + g.sweep * k / spans;
      const a1 = g.startAngle + g.sweep * (k + 1) / spans;
      const dt = g.sweep / spans;
      const half = dt / 2;
      const w1 = Math.cos(half);
      const rMid = r / w1;
      const p0: XY = k === 0
        ? [g.start[0] - cx, g.start[1] - cy]
        : [cc[0] + r * Math.cos(a0), cc[1] + r * Math.sin(a0)];
      const p2: XY = k === spans - 1
        ? [g.end[0] - cx, g.end[1] - cy]
        : [cc[0] + r * Math.cos(a1), cc[1] + r * Math.sin(a1)];
      const p1: XY = [cc[0] + rMid * Math.cos(a0 + half), cc[1] + rMid * Math.sin(a0 + half)];
      pieces.push({ degree: 2, knots: [...QUAD_KNOTS], p: [p0, p1, p2], w: [1, w1, 1], srcIndex });
    }
  }
  const ordered = reverseToCW
    ? pieces.reverse().map(pc => {
      const k0 = pc.knots[0];
      const k1 = pc.knots[pc.knots.length - 1];
      return {
        degree: pc.degree,
        knots: [...pc.knots].reverse().map(k => k0 + k1 - k),
        p: [...pc.p].reverse(),
        w: [...pc.w].reverse(),
        srcIndex: pc.srcIndex,
      };
    })
    : pieces;
  // Share exact corner coordinates between consecutive pieces to avoid 1e-16 vertex gaps.
  for (let i = 0; i < ordered.length; i++) {
    const next = ordered[(i + 1) % ordered.length];
    ordered[i].p[ordered[i].p.length - 1] = next.p[0];
  }
  return ordered;
}

/** Builds persistent wall base names for one loop, matching loft/extrude side-tagging conventions. */
function wallNamesForLoop(prefix: string, pieces: readonly Piece2[], tags: readonly string[] | undefined): string[] {
  if (!tags) return pieces.map((_, i) => `${prefix}.side${i}`);
  const counts = new Map<number, number>();
  const seen = new Map<number, number>();
  for (const pc of pieces) incMapCount(counts, pc.srcIndex);
  return pieces.map(pc => {
    const k = (seen.get(pc.srcIndex) ?? 0) + 1;
    seen.set(pc.srcIndex, k);
    const tag = tags[pc.srcIndex] ?? String(pc.srcIndex);
    return (counts.get(pc.srcIndex) ?? 0) > 1 ? `${prefix}.side[${tag}]#${k}` : `${prefix}.side[${tag}]`;
  });
}

/** Evaluates point and derivative on a smooth curve, handling G1-smooth knots of multiplicity === degree (e.g. multi-arc circles). */
export function evalSmoothD1(path: Curve, u: number, t0: number, t1: number): { point: Point; derivative: Point } {
  try {
    return evaluateCurveD1(path, u);
  } catch {
    const span = t1 - t0;
    const eps = 1e-7 * span;
    const point = evaluateCurve(path, u);
    const left = u > t0 + eps ? unit(evaluateCurveD1(path, u - eps).derivative) : null;
    const right = u < t1 - eps ? unit(evaluateCurveD1(path, u + eps).derivative) : null;
    if (left && right) {
      if (dot(left, right) < 1 - 1e-5) throw new RangeError('C0 tangent discontinuity');
      return { point, derivative: unit(add(left, right)) };
    }
    if (left) return { point, derivative: left };
    if (right) return { point, derivative: right };
    throw new RangeError('zero derivative');
  }
}

/** Collects sorted G1-smooth interior knots of multiplicity >= degree, or returns `null` if any has a C0 kink. */
function collectG1Breaks(path: Curve, t0: number, t1: number): number[] | null {
  const span = t1 - t0;
  if (!(span > 0)) return null;
  const eps = 1e-7 * span;
  const counts = new Map<number, number>();
  for (const u of path.knots) {
    if (u <= t0 + 1e-12 * span || u >= t1 - 1e-12 * span) continue;
    incMapCount(counts, u);
  }
  const out: number[] = [];
  for (const [u, mult] of counts) {
    if (mult < path.degree) continue;
    try {
      const left = unit(evaluateCurveD1(path, Math.max(t0, u - eps)).derivative);
      const right = unit(evaluateCurveD1(path, Math.min(t1, u + eps)).derivative);
      if (dot(left, right) < 1 - 1e-6) return null;
      out.push(u);
    } catch {
      return null;
    }
  }
  return out.sort((a, b) => a - b);
}

/** Counts distinct knot spans inside [t0, t1]. */
function distinctKnotSpanCount(path: Curve, t0: number, t1: number): number {
  const span = t1 - t0;
  const uniq: number[] = [];
  for (const u of path.knots) {
    if (u < t0 - 1e-12 * span || u > t1 + 1e-12 * span) continue;
    if (!uniq.length || Math.abs(u - uniq[uniq.length - 1]) > 1e-12 * span) uniq.push(u);
  }
  return Math.max(1, uniq.length - 1);
}


/** Samples M+1 approximately arc-length-spaced parameters in [t0, t1], propagating RMF on a 4x sub-grid. */
function sampleRmfFrames(
  path: Curve,
  t0: number,
  t1: number,
  M: number,
  xAxis: Point,
  yAxis: Point,
  arcT: readonly number[],
  arcS: readonly number[],
  closed = false,
  initFrame?: Frame,
): SampledFrames | null {
  const subFactor = M === 1 ? 1 : 4;
  const totalSteps = M * subFactor;
  const totalLen = arcS[arcS.length - 1];
  const params: number[] = new Array(totalSteps + 1);
  params[0] = t0;
  params[totalSteps] = t1;
  let seg = 0;
  for (let k = 1; k < totalSteps; k++) {
    const target = totalLen * k / totalSteps;
    while (seg + 1 < arcS.length - 1 && arcS[seg + 1] < target) seg++;
    const ds = arcS[seg + 1] - arcS[seg];
    const f = ds > 0 ? clamp((target - arcS[seg]) / ds, 0, 1) : 0;
    params[k] = arcT[seg] + f * (arcT[seg + 1] - arcT[seg]);
  }

  const pts: Point[] = new Array(totalSteps + 1);
  const tans: Point[] = new Array(totalSteps + 1);
  for (let k = 0; k <= totalSteps; k++) {
    try {
      const d = evalSmoothD1(path, params[k], t0, t1);
      pts[k] = d.point;
      tans[k] = unit(d.derivative);
    } catch {
      return null;
    }
  }

  let curX: Point;
  let out: Frame[];
  if (initFrame) {
    pts[0] = initFrame.p;
    tans[0] = initFrame.t;
    curX = unit(sub(initFrame.x, along([0, 0, 0], dot(initFrame.x, tans[0]), tans[0])));
    out = [initFrame];
  } else {
    let x0 = sub(xAxis, along([0, 0, 0], dot(xAxis, tans[0]), tans[0]));
    if (len(x0) < 1e-6) {
      x0 = sub(yAxis, along([0, 0, 0], dot(yAxis, tans[0]), tans[0]));
    }
    if (len(x0) < 1e-9) return null;
    curX = unit(x0);
    out = [{ p: pts[0], t: tans[0], x: curX, y: unit(cross(tans[0], curX)) }];
  }
  for (let k = 0; k < totalSteps; k++) {
    curX = stepRmfX(pts[k], tans[k], curX, pts[k + 1], tans[k + 1]);
    if ((k + 1) % subFactor === 0) {
      const t = tans[k + 1];
      out.push({ p: pts[k + 1], t, x: curX, y: unit(cross(t, curX)) });
    }
  }
  const ds0 = dist(pts[1], pts[0]) / totalLen;
  const ds1 = dist(pts[totalSteps], pts[totalSteps - 1]) / totalLen;
  const dT0: Point = ds0 > 1e-12 ? along([0, 0, 0], 1 / ds0, sub(tans[1], tans[0])) : [0, 0, 0];
  const dT1: Point = ds1 > 1e-12 ? along([0, 0, 0], 1 / ds1, sub(tans[totalSteps], tans[totalSteps - 1])) : [0, 0, 0];
  let twistAngle = 0;
  if (closed && out.length >= 2) {
    const f0 = out[0], fEnd = out[out.length - 1];
    twistAngle = Math.atan2(dot(fEnd.x, f0.y), dot(fEnd.x, f0.x));
    const count = out.length - 1;
    if (Math.abs(twistAngle) > 1e-12) {
      for (let i = 1; i < count; i++) {
        const ang = -twistAngle * (i / count);
        const ca = Math.cos(ang), sa = Math.sin(ang);
        const f = out[i];
        const rx = unit([ca * f.x[0] + sa * f.y[0], ca * f.x[1] + sa * f.y[1], ca * f.x[2] + sa * f.y[2]]);
        out[i] = { p: f.p, t: f.t, x: rx, y: unit(cross(f.t, rx)) };
      }
    }
    // Pin closing frame identically to start frame so periodic seam stitching is exact to bit precision.
    out[count] = { p: f0.p, t: f0.t, x: f0.x, y: f0.y };
  }
  return { frames: out, dT0, dT1, twistAngle };
}

/**
 * Attempts to build a compact, smooth NURBS B-rep solid by sweeping an exact line/arc profile
 * along an open or closed C1-smooth 3D NURBS path.
 *
 * Throws `RangeError` for invalid inputs (zero-length path or curvature fold-over),
 * and returns `null` when smooth skinning is not appropriate (e.g. C0-kinked path, degenerate
 * tangent, or strict B-rep validation failure) so the caller can fall back to `sweepSolid`.
 */
export function trySmoothSweepSolid(req: SmoothSweepSolidRequest): Brep | null {
  const id = req.id ?? 'sweep';
  const [t0, t1] = curveDomain(req.path);
  const probeN = 64;
  const probeP: Point[] = [];
  for (let k = 0; k <= probeN; k++) probeP.push(evaluateCurve(req.path, t0 + (t1 - t0) * k / probeN));
  let length = 0;
  for (let k = 1; k <= probeN; k++) length += dist(probeP[k], probeP[k - 1]);
  if (!(length > 1e-9)) throw new RangeError('the path has no length');
  const isClosed = dist(probeP[0], probeP[probeN]) < 1e-9 * Math.max(1, length);
  assertNoSelfIntersectingRailPoints(probeP, 'sweep path', isClosed);

  // C0 corners (e.g. polylines or kinked splines, or C0 seam corner on a closed loop) fall back to faceted sweepSolid.
  const g1All = collectG1Breaks(req.path, t0, t1);
  if (!g1All) return null;
  if (isClosed) {
    try {
      const tStart = unit(evalSmoothD1(req.path, t0, t0, t1).derivative);
      const tEnd = unit(evalSmoothD1(req.path, t1, t0, t1).derivative);
      if (dot(tStart, tEnd) < 1 - 1e-4) return null;
      // Exact analytic closed-path sweep (#30761): for closed planar G1 line+arc paths (rounded rectangles,
      // obrounds, L-loops, multi-arc closed rails), emit exact analytic planes, cylinders, cones, and tori
      // instead of cubic NURBS walls.
      const closedAxes = resolveSweepAxes(req, tStart);
      let px = sub(closedAxes.xAxis, along([0, 0, 0], dot(closedAxes.xAxis, tStart), tStart));
      if (len(px) < 1e-6) {
        px = sub(closedAxes.yAxis, along([0, 0, 0], dot(closedAxes.yAxis, tStart), tStart));
      }
      if (len(px) > 1e-6) {
        const fx = unit(px);
        const fy = unit(cross(tStart, fx));
        const exactOuterLoop = buildProfileLoop(req.outer, { maximumSegments: 256 });
        const exactHoleLoops = (req.holes ?? []).map(h => buildProfileLoop(h, { maximumSegments: 256 }));
        const exactClosed = tryExactClosedPlanarSweep({
          id,
          path: req.path,
          outerLoop: exactOuterLoop,
          holeLoops: exactHoleLoops,
          xAxis: fx,
          yAxis: fy,
          sideTags: req.sideTags,
        });
        if (exactClosed) return exactClosed;
      }
    } catch {
      return null;
    }
  }

  // Parse outer and hole loops via buildProfileLoop (preserves exact lines & arcs).
  let outerLoop: ProfileLoop;
  const holeLoops: ProfileLoop[] = [];
  try {
    outerLoop = buildProfileLoop(req.outer, { maximumSegments: 512 });
    for (const h of req.holes ?? []) holeLoops.push(buildProfileLoop(h, { maximumSegments: 512 }));
  } catch {
    return null;
  }

  const [cx, cy] = outerLoop.centroid;
  const loopsPieces: Piece2[][] = [
    loopToPieces(outerLoop, cx, cy, false),
    ...holeLoops.map(h => loopToPieces(h, cx, cy, true)),
  ];
  const totalPieces = loopsPieces.reduce((s, l) => s + l.length, 0);
  if (totalPieces === 0 || totalPieces > 512) return null;

  // Measure profile radial extent about centroid for adaptive tolerance and cap domain sizing.
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, size = 0;
  for (const pc of loopsPieces[0]) {
    for (const q of pc.p) {
      if (q[0] < minX) minX = q[0];
      if (q[0] > maxX) maxX = q[0];
      if (q[1] < minY) minY = q[1];
      if (q[1] > maxY) maxY = q[1];
      const r = len2(q);
      if (r > size) size = r;
    }
  }
  if (!(size > 0)) return null;

  // Split open G1 multi-span paths at multiplicity >= degree junctions (single [t0, t1] span otherwise, #5689).
  const multi = !isClosed && g1All.length > 0;
  const seq = multi ? [t0, ...g1All, t1] : [t0, t1];
  const nArc = multi ? 64 : 256;
  const resolvedAxes = resolveSweepAxes(req, unit(evalSmoothD1(req.path, t0, t0, t1).derivative));
  let frames: Frame[] = [], prevF: Frame | undefined;
  const chunks: FrameChunk[] = [];
  for (let si = 0; si + 1 < seq.length; si++) {
    const a = seq[si], b = seq[si + 1];
    const arcT: number[] = new Array(nArc + 1), arcS: number[] = new Array(nArc + 1);
    const p0 = evaluateCurve(req.path, a), p1 = evaluateCurve(req.path, b);
    arcT[0] = a; arcS[0] = 0;
    let prevP = p0, turning = 0, maxDev = 0, prevTan: Point | null = null;
    const cDir: Point | null = isClosed ? null : dir3(p1, p0);
    for (let k = 1; k <= nArc; k++) {
      const u = k === nArc ? b : a + (b - a) * k / nArc;
      const pt = k === nArc ? p1 : evaluateCurve(req.path, u);
      arcT[k] = u; arcS[k] = arcS[k - 1] + dist(pt, prevP); prevP = pt;
    }
    const segLen = arcS[nArc];
    if (segLen <= 1e-9 * Math.max(1, length)) { if (!multi) throw new RangeError('the path has no length'); continue; }
    for (let k = 0; k <= probeN; k++) {
      const u = k === probeN ? b : a + (b - a) * k / probeN;
      let d: { point: Point; derivative: Point };
      try { d = evalSmoothD1(req.path, u, a, b); } catch { return null; }
      const dl = len(d.derivative); if (!(dl > 1e-12)) return null;
      const tan = div3(d.derivative, dl);
      if (prevTan) turning += Math.acos(clamp(dot(prevTan, tan), -1, 1));
      prevTan = tan;
      if (cDir) { const rel = sub(d.point, p0); const dev = dist(d.point, addScaled(p0, cDir, dot(rel, cDir))); if (dev > maxDev) maxDev = dev; }
    }
    const straight = !isClosed && turning < 1e-6 && maxDev <= 1e-7 * Math.max(1, segLen);
    let mSeg = straight ? 1 : Math.max(isClosed ? 16 : (multi ? 4 : 8), Math.min(48, Math.max(Math.ceil(turning / (Math.PI / 16)), 2 * distinctKnotSpanCount(req.path, a, b))));
    let fitted: { frames: Frame[]; chunks: FrameChunk[] } | null = null;
    for (let attempt = 0; attempt < 2 && !fitted; attempt++) {
      const sampled = sampleRmfFrames(req.path, a, b, mSeg, resolvedAxes.xAxis, resolvedAxes.yAxis, arcT, arcS, isClosed, prevF);
      if (!sampled) return null;
      const sf = sampled.frames, P = sf.map(f => f.p), X = sf.map(f => f.x), Y = sf.map(f => f.y);
      if (mSeg === 1) { fitted = { frames: sf, chunks: [{ degree: 1, knots: [0, 0, 1, 1], cp: P, cx: X, cy: Y }] }; break; }
      const vParams = chordParameters(P);
      let chordLen = 0;
      for (let k = 1; k < P.length; k++) chordLen += dist(P[k], P[k - 1]);
      const f0 = sf[0], f1 = sf[sf.length - 1], tw = isClosed ? sampled.twistAngle : 0;
      const dT0 = isClosed ? scale(add(sampled.dT0, sampled.dT1), 0.5) : sampled.dT0, dT1 = isClosed ? dT0 : sampled.dT1;
      const fd = (f: Frame, v: Point, dT: Point, o: Point, s: number) => addScaled(scale(f.t, -dot(v, dT)), o, s);
      const dP0 = scale(f0.t, chordLen), dP1 = isClosed ? dP0 : scale(f1.t, chordLen);
      let fitP: { knots: number[]; points: Point[] }, fitX: { knots: number[]; points: Point[] }, fitY: { knots: number[]; points: Point[] };
      try {
        fitP = interpolateCubicClamped(P, vParams, dP0, dP1);
        fitX = interpolateCubicClamped(X, vParams, fd(f0, f0.x, dT0, f0.y, -tw), isClosed ? fd(f0, f0.x, dT0, f0.y, -tw) : fd(f1, f1.x, dT1, f1.y, 0));
        fitY = interpolateCubicClamped(Y, vParams, fd(f0, f0.y, dT0, f0.x, tw), isClosed ? fd(f0, f0.y, dT0, f0.x, tw) : fd(f1, f1.y, dT1, f1.x, 0));
      } catch { return null; }
      const cX = makeCurve('_cx', 3, fitP.knots, fitX.points), cY = makeCurve('_cy', 3, fitP.knots, fitY.points);
      let maxErr = 0;
      for (let k = 0; k < mSeg; k++) {
        const vm = (vParams[k] + vParams[k + 1]) / 2, xm = evaluateCurve(cX, vm), ym = evaluateCurve(cY, vm);
        maxErr = Math.max(maxErr, Math.abs(len(xm) - 1), Math.abs(len(ym) - 1), Math.abs(dot(xm, ym)));
      }
      if (maxErr <= 2e-3 || mSeg >= 64) fitted = { frames: sf, chunks: splitFrameTrajectory(3, fitP.knots, fitP.points, fitX.points, fitY.points, isClosed ? 2 : 1) };
      else mSeg = Math.min(64, mSeg * 2);
    }
    if (!fitted) return null;
    if (!prevF) frames = fitted.frames;
    else for (let k = 1; k < fitted.frames.length; k++) frames.push(fitted.frames[k]);
    chunks.push(...fitted.chunks);
    prevF = fitted.frames[fitted.frames.length - 1];
  }
  if (!frames.length || !chunks.length) return null;

  // Reject local curvature fold-over (profile radius >= path radius of curvature) before skinning NURBS walls.
  const outerSamplePts: XY[] = loopsPieces[0].flatMap(pc => pc.p);
  assertSweepNoFoldOver(
    outerSamplePts,
    frames.map(f => f.p),
    frames.map(f => f.t),
    frames.map(f => f.x),
  );
  const K = chunks.length;
  const first = frames[0];
  const last = frames[frames.length - 1];
  const ringCount = isClosed ? K : K + 1;
  const ringFrames: { p: Point; x: Point; y: Point }[] = new Array(ringCount);
  ringFrames[0] = { p: first.p, x: first.x, y: first.y };
  for (let s = 1; s < K; s++) {
    const ch = chunks[s];
    ringFrames[s] = { p: ch.cp[0], x: ch.cx[0], y: ch.cy[0] };
  }
  if (!isClosed) ringFrames[K] = { p: last.p, x: last.x, y: last.y };

  const baseLoopWallNames: string[][] = loopsPieces.map((pcs, li) => {
    const prefix = li === 0 ? id : `${id}.hole${li - 1}`;
    const tags = li === 0 ? req.sideTags?.outer : req.sideTags?.holes?.[li - 1];
    return wallNamesForLoop(prefix, pcs, tags);
  });
  const pad = Math.max(1, 0.1 * size);
  const uLo = minX - pad, uHi = maxX + pad, vLo = minY - pad, vHi = maxY + pad;

  try {
    const { brep, report } = buildSkinnedSweepBrep({
      id,
      isClosed,
      loopsPieces,
      chunks,
      ringFrameAt: (s) => ringFrames[s],
      chunkAxesAt: (s) => chunks[s],
      wallName: (s, li, i) => (K === 1 ? baseLoopWallNames[li][i] : `${baseLoopWallNames[li][i]}.s${s}`),
      ...(isClosed ? {} : { caps: { first, last, startBox: [uLo, uHi, -vHi, -vLo], endBox: [uLo, uHi, vLo, vHi] } }),
    });
    if (!report.valid) return null;
    return brep;
  } catch {
    return null;
  }
}
