// A profile swept along a curve (a path in 3D) as a faceted solid: the profile's middle starts on the
// path's start, square to it, and is carried along with a rotation-minimising frame (double reflection),
// so it does not twist about the path; the ends are capped flat. Holes in the profile run through as
// bores (a tube). Built as one closed mesh, sampled every so often along the path and round each loop.
import { assertNoSelfIntersectingRailPoints } from './rail-validation-internal.js';
import { brepFromTriangles } from '../mesh/mesh-brep.js';
import { triangulatePolygonWithHoles } from './brep-tessellate.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { evaluateCurveD1 } from '../core/derivatives.js';
import { BrepError, type Brep } from './brep-core.js';
import type { Curve, Point, XY } from '../types.js';
import { cross, dot, sub, dist, clamp, len, len2, add } from '../core/vec3.js';

export interface SweepSolidRequest {
  readonly id?: string;
  /** The profile in its plane's coordinates: an outer loop and holes (points in order, either way round). */
  readonly outer: readonly XY[]; readonly holes?: readonly (readonly XY[])[];
  /** The profile's plane in the world: its X and Y axes (unit, square) — X is carried along the path. Optional; defaults to a deterministic orthonormal basis perpendicular to the start tangent. */
  readonly xAxis?: Point; readonly yAxis?: Point;
  /** The path. */
  readonly path: Curve;
  /** Positions along the path (default from its length and the profile's size, 32 to 512). */
  readonly samples?: number;
}

const unit = (a: readonly number[]): Point => { const l = len(a); if (!(l > 0)) throw new RangeError('the path stops (a zero tangent)'); return [a[0] / l, a[1] / l, a[2] / l]; };
const along = (a: readonly number[], k: number, b: readonly number[]): Point => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];

function isValidSweepAxisVec3(v: unknown): v is Point {
  return (
    Array.isArray(v)
    && v.length === 3
    && typeof v[0] === 'number' && Number.isFinite(v[0])
    && typeof v[1] === 'number' && Number.isFinite(v[1])
    && typeof v[2] === 'number' && Number.isFinite(v[2])
    && len(v) > 1e-12
  );
}

function defaultPerpAxis(t0: Point): Point {
  const ref: Point = Math.abs(t0[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  return unit(sub(ref, along([0, 0, 0], dot(ref, t0), t0)));
}

export function resolveSweepAxes(
  req: { readonly xAxis?: Point; readonly yAxis?: Point },
  t0: Point,
): { readonly xAxis: Point; readonly yAxis: Point } {
  if (req.xAxis !== undefined) {
    if (!isValidSweepAxisVec3(req.xAxis)) {
      throw new BrepError('INPUT', 'sweepSolid: xAxis must be a finite non-zero 3D vector');
    }
  }
  if (req.yAxis !== undefined) {
    if (!isValidSweepAxisVec3(req.yAxis)) {
      throw new BrepError('INPUT', 'sweepSolid: yAxis must be a finite non-zero 3D vector');
    }
  }
  if (req.xAxis !== undefined && req.yAxis !== undefined) {
    return { xAxis: req.xAxis, yAxis: req.yAxis };
  }
  if (req.xAxis !== undefined) {
    const proj = sub(req.xAxis, along([0, 0, 0], dot(req.xAxis, t0), t0));
    const fx = len(proj) >= 1e-6 ? unit(proj) : defaultPerpAxis(t0);
    return { xAxis: fx, yAxis: unit(cross(t0, fx)) };
  }
  if (req.yAxis !== undefined) {
    const proj = sub(req.yAxis, along([0, 0, 0], dot(req.yAxis, t0), t0));
    const fy = len(proj) >= 1e-6 ? unit(proj) : defaultPerpAxis(t0);
    return { xAxis: unit(cross(fy, t0)), yAxis: fy };
  }
  const fx = defaultPerpAxis(t0);
  return { xAxis: fx, yAxis: unit(cross(t0, fx)) };
}

const area = (r: readonly XY[]) => r.reduce((s, p, i) => { const q = r[(i + 1) % r.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;

/**
 * Rejects sweeps whose outer profile folds back through itself on a tight bend (`κ · r >= 1`),
 * detected when any outer-profile vertex advances backward along the midpoint spine tangent.
 */
export function assertSweepNoFoldOver(
  outerLoop: readonly XY[],
  P: readonly Point[],
  T: readonly Point[],
  X: readonly Point[],
): void {
  const N = P.length - 1;
  for (let k = 0; k < N; k++) {
    const dp = sub(P[k + 1], P[k]);
    const ds = len(dp);
    if (!(ds > 1e-12)) continue;
    const tSum: Point = [T[k][0] + T[k + 1][0], T[k][1] + T[k + 1][1], T[k][2] + T[k + 1][2]];
    const tLen = len(tSum);
    const tMid: Point = tLen > 1e-12 ? [tSum[0] / tLen, tSum[1] / tLen, tSum[2] / tLen] : [dp[0] / ds, dp[1] / ds, dp[2] / ds];
    const y0 = cross(T[k], X[k]);
    const y1 = cross(T[k + 1], X[k + 1]);
    for (const [u, v] of outerLoop) {
      const dq: Point = [
        dp[0] + u * (X[k + 1][0] - X[k][0]) + v * (y1[0] - y0[0]),
        dp[1] + u * (X[k + 1][1] - X[k][1]) + v * (y1[1] - y0[1]),
        dp[2] + u * (X[k + 1][2] - X[k][2]) + v * (y1[2] - y0[2]),
      ];
      if (dot(dq, tMid) <= 1e-9 * ds) {
        throw new RangeError('the path bends too tightly for this profile: reduce profile size or increase the path bend radius');
      }
    }
  }
}

/** Detect interior C0 corner knots where left/right unit tangents jump by more than ~0.8°. */
function findCornerKnots(path: Curve, t0: number, t1: number): number[] {
  const span = t1 - t0;
  const eps = 1e-6 * span;
  const distinct: number[] = [];
  for (const k of path.knots) {
    if (k <= t0 + 1e-10 * span || k >= t1 - 1e-10 * span) continue;
    if (!distinct.length || k - distinct[distinct.length - 1] > 1e-10 * span) distinct.push(k);
  }
  const corners: number[] = [];
  for (const k of distinct) {
    const p = evaluateCurve(path, k);
    const pL = evaluateCurve(path, Math.max(t0, k - eps));
    const pR = evaluateCurve(path, Math.min(t1, k + eps));
    const dL = sub(p, pL), dR = sub(pR, p);
    const lL = len(dL), lR = len(dR);
    if (lL > 1e-12 && lR > 1e-12) {
      const cosA = (dot(dL, dR)) / (lL * lR);
      if (cosA < 1 - 1e-4) corners.push(k);
    }
  }
  return corners;
}

/** Minimal rotation of vector `v` that maps unit vector `tFrom` to unit vector `tTo`. */
function rotateFrameVector(v: Point, tFrom: Point, tTo: Point): Point {
  const axis = cross(tFrom, tTo);
  const sinA = len(axis);
  const cosA = clamp(dot(tFrom, tTo), -1, 1);
  if (sinA < 1e-12) return v;
  const k: Point = [axis[0] / sinA, axis[1] / sinA, axis[2] / sinA];
  const kxv = cross(k, v);
  const kdv = dot(k, v);
  return unit([
    v[0] * cosA + kxv[0] * sinA + k[0] * kdv * (1 - cosA),
    v[1] * cosA + kxv[1] * sinA + k[1] * kdv * (1 - cosA),
    v[2] * cosA + kxv[2] * sinA + k[2] * kdv * (1 - cosA),
  ]);
}

/** Sweep along a C0-cornered 3D path (including corners after circular arcs, #30680) with exact 3D miter planes. */
function sweepSolidWithCorners(
  req: SweepSolidRequest,
  loops: readonly (readonly XY[])[],
  t0: number,
  t1: number,
  totalLength: number,
  isClosed: boolean,
  corners: readonly number[],
  N: number,
): Brep {
  const knots = [t0, ...corners, t1];
  const spanCount = knots.length - 1;
  const spanEps = 1e-7 * (t1 - t0);

  // Measure each smooth span's arc length and allocate samples.
  const spanLengths: number[] = [];
  for (let s = 0; s < spanCount; s++) {
    const a = knots[s], b = knots[s + 1];
    let sl = 0;
    let prev = evaluateCurve(req.path, a);
    for (let k = 1; k <= 16; k++) {
      const cur = evaluateCurve(req.path, a + (b - a) * k / 16);
      sl += dist(cur, prev);
      prev = cur;
    }
    spanLengths.push(sl);
  }

  const evalSideTangent = (u: number, a: number, b: number): Point => {
    const h = Math.min(spanEps, 0.01 * (b - a));
    const uClamped = u <= a + h ? a + h : u >= b - h ? b - h : u;
    try {
      return unit(evaluateCurveD1(req.path, uClamped).derivative);
    } catch {
      const lo = Math.max(a, uClamped - h), hi = Math.min(b, uClamped + h);
      return unit(sub(evaluateCurve(req.path, hi), evaluateCurve(req.path, lo)));
    }
  };

  interface SpanData {
    P: Point[];
    T: Point[];
    X: Point[];
    length: number;
  }
  const zeroOrigin: Point = [0, 0, 0];
  const spans: SpanData[] = [];
  let curX: Point | null = null;
  let prevTOut: Point | null = null;

  // Distinct interior knots (including G1 straight-to-arc transitions) so curved arcs get exact boundary stations (#5417).
  const allDistinctKnots: number[] = [];
  for (const k of req.path.knots) {
    if (k <= t0 + 1e-10 * (t1 - t0) || k >= t1 - 1e-10 * (t1 - t0)) continue;
    if (!allDistinctKnots.length || k - allDistinctKnots[allDistinctKnots.length - 1] > 1e-10 * (t1 - t0)) allDistinctKnots.push(k);
  }

  for (let s = 0; s < spanCount; s++) {
    const a = knots[s], b = knots[s + 1];
    const subKnots = [a, ...allDistinctKnots.filter(k => k > a + 1e-10 * (t1 - t0) && k < b - 1e-10 * (t1 - t0)), b];
    const uSamples: number[] = [a];
    for (let si = 0; si < subKnots.length - 1; si++) {
      const sa = subKnots[si], sb = subKnots[si + 1];
      let subLen = 0, turn = 0;
      let pPrev = evaluateCurve(req.path, sa);
      let tPrev = evalSideTangent(sa, sa, sb);
      for (let m = 1; m <= 8; m++) {
        const um = sa + (sb - sa) * m / 8;
        const pCur = evaluateCurve(req.path, um);
        const tCur = evalSideTangent(um, sa, sb);
        subLen += dist(pCur, pPrev);
        turn += Math.acos(clamp(dot(tPrev, tCur), -1, 1));
        pPrev = pCur;
        tPrev = tCur;
      }
      const nSub = turn > 1e-3
        ? Math.max(6, Math.ceil(turn / (Math.PI / 18)))
        : Math.max(2, Math.round(N * (subLen / Math.max(1e-9, totalLength))));
      for (let m = 1; m <= nSub; m++) {
        uSamples.push(m === nSub ? sb : sa + (sb - sa) * m / nSub);
      }
    }
    const ns = uSamples.length - 1;
    const P: Point[] = [];
    const T: Point[] = [];
    for (let k = 0; k <= ns; k++) {
      const u = uSamples[k];
      P.push(evaluateCurve(req.path, u));
      T.push(evalSideTangent(u, a, b));
    }
    let xStart: Point;
    if (!curX || !prevTOut) {
      const axes = resolveSweepAxes(req, T[0]);
      let x0 = sub(axes.xAxis, along(zeroOrigin, dot(axes.xAxis, T[0]), T[0]));
      if (Math.hypot(...x0) < 1e-6) x0 = sub(axes.yAxis, along(zeroOrigin, dot(axes.yAxis, T[0]), T[0]));
      xStart = Math.hypot(...x0) >= 1e-9 ? unit(x0) : defaultPerpAxis(T[0]);
    } else {
      xStart = rotateFrameVector(curX, prevTOut, T[0]);
      xStart = unit(sub(xStart, along(zeroOrigin, dot(xStart, T[0]), T[0])));
    }
    const X: Point[] = [xStart];
    for (let k = 0; k < ns; k++) {
      const v1 = sub(P[k + 1], P[k]), c1 = dot(v1, v1);
      if (!(c1 > 0)) { X.push(X[k]); continue; }
      const rL = along(X[k], -2 / c1 * dot(v1, X[k]), v1);
      const tL = along(T[k], -2 / c1 * dot(v1, T[k]), v1);
      const v2 = sub(T[k + 1], tL), c2 = dot(v2, v2);
      X.push(unit(c2 > 1e-30 ? along(rL, -2 / c2 * dot(v2, rL), v2) : rL));
    }
    spans.push({ P, T, X, length: spanLengths[s] });
    curX = X[ns];
    prevTOut = T[ns];
  }

  // Reconcile closed-loop spherical holonomy twist smoothly along cumulative arc length (#4989).
  if (isClosed && spans.length > 0) {
    const first = spans[0];
    const lastSpan = spans[spans.length - 1];
    const lastIdx = lastSpan.X.length - 1;
    let closingX = rotateFrameVector(lastSpan.X[lastIdx], lastSpan.T[lastIdx], first.T[0]);
    closingX = unit(sub(closingX, along(zeroOrigin, dot(closingX, first.T[0]), first.T[0])));
    const y0 = unit(cross(first.T[0], first.X[0]));
    const twist = Math.atan2(dot(closingX, y0), dot(closingX, first.X[0]));
    if (Math.abs(twist) > 1e-10) {
      let totalArcLen = 0;
      const spanCumS: number[][] = [];
      for (let s = 0; s < spans.length; s++) {
        const sp = spans[s];
        const cum: number[] = [totalArcLen];
        for (let k = 1; k < sp.P.length; k++) {
          totalArcLen += Math.hypot(...sub(sp.P[k], sp.P[k - 1]));
          cum.push(totalArcLen);
        }
        spanCumS.push(cum);
      }
      if (totalArcLen > 1e-12) {
        for (let s = 0; s < spans.length; s++) {
          const sp = spans[s];
          const cum = spanCumS[s];
          for (let k = 0; k < sp.X.length; k++) {
            const ang = -twist * (cum[k] / totalArcLen);
            if (Math.abs(ang) <= 1e-15) continue;
            const ca = Math.cos(ang), sa = Math.sin(ang);
            const yk = unit(cross(sp.T[k], sp.X[k]));
            sp.X[k] = unit([
              ca * sp.X[k][0] + sa * yk[0],
              ca * sp.X[k][1] + sa * yk[1],
              ca * sp.X[k][2] + sa * yk[2],
            ]);
          }
        }
      }
    }
  }
  for (const sp of spans) {
    assertSweepNoFoldOver(loops[0], sp.P, sp.T, sp.X);
  }

  // Compute exact 3D miter plane ring at each interior corner (and closing seam if closed & kinked).
  const cornerRingAt = (pCorner: Point, tIn: Point, xIn: Point, tOut: Point): { pts: Point[][]; maxTrim: number } => {
    const cosA = dot(tIn, tOut);
    if (cosA <= -0.95) {
      throw new RangeError('the path bends too tightly at a corner (near-180° reversal)');
    }
    const nMiter = unit(add(tIn, tOut));
    const denom = dot(tIn, nMiter);
    const yIn = cross(tIn, xIn);
    let maxTrim = 0;
    const pts = loops.map(l => l.map(([u, v]): Point => {
      const off: Point = [u * xIn[0] + v * yIn[0], u * xIn[1] + v * yIn[1], u * xIn[2] + v * yIn[2]];
      const lam = -dot(off, nMiter) / denom;
      if (Math.abs(lam) > maxTrim) maxTrim = Math.abs(lam);
      return [
        pCorner[0] + off[0] + lam * tIn[0],
        pCorner[1] + off[1] + lam * tIn[1],
        pCorner[2] + off[2] + lam * tIn[2],
      ];
    }));
    return { pts, maxTrim };
  };

  const cornerData: { pts: Point[][]; maxTrim: number }[] = [];
  for (let s = 0; s < spanCount - 1; s++) {
    const a = spans[s], b = spans[s + 1];
    const last = a.P.length - 1;
    const c = cornerRingAt(a.P[last], a.T[last], a.X[last], b.T[0]);
    const minAdjLen = Math.min(a.length, b.length);
    if (c.maxTrim >= 0.9 * minAdjLen) {
      throw new RangeError('the path bends too tightly for this profile: reduce profile size or increase segment length around the corner');
    }
    cornerData.push(c);
  }
  let closeCorner: { pts: Point[][]; maxTrim: number } | null = null;
  if (isClosed) {
    const first = spans[0], lastSpan = spans[spanCount - 1], last = lastSpan.P.length - 1;
    if (dot(lastSpan.T[last], first.T[0]) < 1 - 1e-4) {
      closeCorner = cornerRingAt(first.P[0], lastSpan.T[last], lastSpan.X[last], first.T[0]);
    }
  }

  // Emit ring vertices in order, skipping intermediate stations that fall inside a corner's miter trim clearance.
  const pos: number[] = [];
  const idx: number[] = [];
  const emittedRings: number[][][] = [];
  const pushRingPts = (ringPts: Point[][]): number[][] => {
    const r = ringPts.map(l => l.map(q => { pos.push(q[0], q[1], q[2]); return pos.length / 3 - 1; }));
    emittedRings.push(r);
    return r;
  };
  const evalNormalRing = (p: Point, t: Point, x: Point): Point[][] => {
    const y = cross(t, x);
    return loops.map(l => l.map(([u, v]): Point => [p[0] + u * x[0] + v * y[0], p[1] + u * x[1] + v * y[1], p[2] + u * x[2] + v * y[2]]));
  };

  for (let s = 0; s < spanCount; s++) {
    const sp = spans[s];
    const ns = sp.P.length - 1;
    const startTrim = s > 0 ? cornerData[s - 1].maxTrim * 1.05 : (closeCorner ? closeCorner.maxTrim * 1.05 : 0);
    const endTrim = s < spanCount - 1 ? cornerData[s].maxTrim * 1.05 : (closeCorner ? closeCorner.maxTrim * 1.05 : 0);

    // Emit start ring of span 0 (for open path, or smooth/mitered start of closed path).
    if (s === 0) {
      if (closeCorner) pushRingPts(closeCorner.pts);
      else pushRingPts(evalNormalRing(sp.P[0], sp.T[0], sp.X[0]));
    }

    // Cumulative arc distance along this span to skip stations inside miter trim zones.
    const cumS: number[] = [0];
    for (let k = 1; k <= ns; k++) {
      cumS.push(cumS[k - 1] + Math.hypot(...sub(sp.P[k], sp.P[k - 1])));
    }
    const spanL = cumS[ns];
    for (let k = 1; k < ns; k++) {
      if (cumS[k] <= startTrim || spanL - cumS[k] <= endTrim) continue;
      pushRingPts(evalNormalRing(sp.P[k], sp.T[k], sp.X[k]));
    }

    // Emit end ring: shared 3D miter corner ring between spans, or final cap ring for open path.
    if (s < spanCount - 1) {
      pushRingPts(cornerData[s].pts);
    } else if (!isClosed) {
      pushRingPts(evalNormalRing(sp.P[ns], sp.T[ns], sp.X[ns]));
    }
  }

  const ringCount = emittedRings.length;
  const segCount = isClosed ? ringCount : ringCount - 1;
  for (let k = 0; k < segCount; k++) {
    const nextK = isClosed ? (k + 1) % ringCount : k + 1;
    loops.forEach((l, li) => {
      const a = emittedRings[k][li], b = emittedRings[nextK][li];
      for (let j = 0; j < l.length; j++) {
        const j1 = (j + 1) % l.length;
        idx.push(a[j], a[j1], b[j1], a[j], b[j1], b[j]);
      }
    });
  }
  if (!isClosed) {
    const tris = triangulatePolygonWithHoles(loops[0], loops.slice(1)), flat = loops.flat();
    const ccw = (t: readonly number[]) => (flat[t[1]][0] - flat[t[0]][0]) * (flat[t[2]][1] - flat[t[0]][1]) - (flat[t[2]][0] - flat[t[0]][0]) * (flat[t[1]][1] - flat[t[0]][1]) > 0;
    const sRing = emittedRings[0].flat(), eRing = emittedRings[ringCount - 1].flat();
    for (const t of tris) {
      const [a, b, c] = ccw(t) ? t : [t[0], t[2], t[1]];
      idx.push(eRing[a], eRing[b], eRing[c], sRing[a], sRing[c], sRing[b]);
    }
  }
  return brepFromTriangles(pos, idx, { id: req.id ?? 'sweep', maximumTriangles: 400_000 });
}

export function sweepSolid(req: SweepSolidRequest): Brep {
  if (!req || typeof req !== 'object' || !Array.isArray(req.outer)) {
    throw new BrepError('INPUT', 'sweepSolid: expected a request object with an outer profile array');
  }
  if (!req.path || typeof req.path !== 'object') {
    throw new BrepError('INPUT', 'sweepSolid: expected a path curve');
  }
  if (req.xAxis !== undefined && (!isValidSweepAxisVec3(req.xAxis))) {
    throw new BrepError('INPUT', 'sweepSolid: xAxis must be a finite non-zero 3D vector');
  }
  if (req.yAxis !== undefined && (!isValidSweepAxisVec3(req.yAxis))) {
    throw new BrepError('INPUT', 'sweepSolid: yAxis must be a finite non-zero 3D vector');
  }
  if (req.outer.length < 3) throw new BrepError('INPUT', 'the profile needs three or more points');
  // Outer loop anticlockwise, holes clockwise, all about the outer loop's middle.
  const outer0 = area(req.outer) > 0 ? [...req.outer] : [...req.outer].reverse();
  let cx = 0, cy = 0; for (const p of outer0) { cx += p[0]; cy += p[1]; } cx /= outer0.length; cy /= outer0.length;
  const shift = (r: readonly XY[]): XY[] => r.map(p => [p[0] - cx, p[1] - cy]);
  const loops = [shift(outer0), ...(req.holes ?? []).map(h => shift(area(h) < 0 ? h : [...h].reverse()))];
  const size = Math.max(...loops[0].map(p => len2(p)));
  // The path, sampled.
  const [t0, t1] = curveDomain(req.path), probe = Array.from({ length: 65 }, (_, k) => evaluateCurve(req.path, t0 + (t1 - t0) * k / 64));
  let length = 0; for (let k = 1; k < probe.length; k++) length += Math.hypot(...sub(probe[k], probe[k - 1]));
  if (!(length > 1e-9)) throw new BrepError('INPUT', 'the path has no length');
  const isClosed = Math.hypot(...sub(probe[0], probe[64])) < 1e-9 * Math.max(1, length);
  assertNoSelfIntersectingRailPoints(probe, 'sweep path', isClosed);
  const N = req.samples ?? clamp(Math.ceil(length / Math.max(size / 3, length / 512)), 32, 512);
  const corners = findCornerKnots(req.path, t0, t1);
  if (corners.length > 0) {
    return sweepSolidWithCorners(req, loops, t0, t1, length, isClosed, corners, N);
  }
  const P = Array.from({ length: N + 1 }, (_, k) => evaluateCurve(req.path, t0 + (t1 - t0) * k / N));
  // Tangents: the curve's derivative; at a corner (a C0 knot, where it has none) the samples' difference.
  const T = P.map((_, k) => {
    try { return unit(evaluateCurveD1(req.path, t0 + (t1 - t0) * k / N).derivative); }
    catch {
      const prev = isClosed && k === 0 ? P[N - 1] : P[Math.max(0, k - 1)];
      const next = isClosed && k === N ? P[1] : P[Math.min(N, k + 1)];
      return unit(sub(next, prev));
    }
  });
  // The frames: X square to the start tangent (the profile's X, else its Y), then carried by double reflection.
  const axes = resolveSweepAxes(req, T[0]);
  let x0 = sub(axes.xAxis, along([0, 0, 0], dot(axes.xAxis, T[0]), T[0]));
  if (Math.hypot(...x0) < 1e-6) x0 = sub(axes.yAxis, along([0, 0, 0], dot(axes.yAxis, T[0]), T[0]));
  const X: Point[] = [Math.hypot(...x0) >= 1e-9 ? unit(x0) : defaultPerpAxis(T[0])];
  for (let k = 0; k < N; k++) {
    const v1 = sub(P[k + 1], P[k]), c1 = dot(v1, v1);
    if (!(c1 > 0)) { X.push(X[k]); continue; }
    const rL = along(X[k], -2 / c1 * dot(v1, X[k]), v1), tL = along(T[k], -2 / c1 * dot(v1, T[k]), v1), v2 = sub(T[k + 1], tL), c2 = dot(v2, v2);
    X.push(unit(c2 > 1e-30 ? along(rL, -2 / c2 * dot(v2, rL), v2) : rL));
  }
  if (isClosed) {
    const y0 = unit(cross(T[0], X[0]));
    const twist = Math.atan2(dot(X[N], y0), dot(X[N], X[0]));
    if (Math.abs(twist) > 1e-12) {
      for (let k = 1; k < N; k++) {
        const ang = -twist * (k / N), ca = Math.cos(ang), sa = Math.sin(ang);
        const yk = unit(cross(T[k], X[k]));
        X[k] = unit([ca * X[k][0] + sa * yk[0], ca * X[k][1] + sa * yk[1], ca * X[k][2] + sa * yk[2]]);
      }
    }
    P[N] = P[0];
    T[N] = T[0];
    X[N] = X[0];
  }
  assertSweepNoFoldOver(loops[0], P, T, X);
  // Rings: every loop's points placed in each frame (Y = T × X); closed sweeps reuse ring 0 for ring N.
  const pos: number[] = [], idx: number[] = [];
  const ringCount = isClosed ? N : N + 1;
  const rings = Array.from({ length: ringCount }, (_, k) => {
    const p = P[k], x = X[k], y = cross(T[k], x);
    return loops.map(l => l.map(([u, v]) => { pos.push(p[0] + u * x[0] + v * y[0], p[1] + u * x[1] + v * y[1], p[2] + u * x[2] + v * y[2]); return pos.length / 3 - 1; }));
  });
  for (let k = 0; k < N; k++) {
    const nextK = isClosed ? (k + 1) % N : k + 1;
    loops.forEach((l, li) => {
      const a = rings[k][li], b = rings[nextK][li];
      for (let j = 0; j < l.length; j++) { const j1 = (j + 1) % l.length; idx.push(a[j], a[j1], b[j1], a[j], b[j1], b[j]); }
    });
  }
  // Caps: the profile triangulated (holes cut out), facing back at the start and forward at the end (open paths only).
  if (!isClosed) {
    const tris = triangulatePolygonWithHoles(loops[0], loops.slice(1)), flat = loops.flat();
    const ccw = (t: readonly number[]) => (flat[t[1]][0] - flat[t[0]][0]) * (flat[t[2]][1] - flat[t[0]][1]) - (flat[t[2]][0] - flat[t[0]][0]) * (flat[t[1]][1] - flat[t[0]][1]) > 0;
    const at = (k: number) => rings[k].flat();
    for (const t of tris) {
      const [a, b, c] = ccw(t) ? t : [t[0], t[2], t[1]], s = at(0), e = at(N);
      idx.push(e[a], e[b], e[c], s[a], s[c], s[b]);
    }
  }
  return brepFromTriangles(pos, idx, { id: req.id ?? 'sweep', maximumTriangles: 400_000 });
}
