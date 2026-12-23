// Exact deterministic arc-length parameterization, Rotation-Minimizing Frame (RMF),
// up-vector locked frame, closest-point projection, and slot centerline clamping for
// Path Mate (`kind: 'path'`) and Slot Mate (`kind: 'slot'`).
import { curveD1Evaluator, type Curve } from '@barocss/cad';
import { add, cross, dot, len, scale, sub, unit, type Vec3 } from '../engine/vec3';
import { clean, type Mat3 } from '../engine/placement';
import type { PathOrientation } from '../doc/domainTypes';

export type CurveSegment =
  | { kind: 'line'; start: Vec3; end: Vec3 }
  | { kind: 'arc'; center: Vec3; axis: Vec3; radius: number; start: Vec3; end: Vec3; sweep: number }
  | { kind: 'nurbs'; degree: number; knots: number[]; controlPoints: Vec3[]; weights: number[] };

export interface PathEvalOptions {
  /** Wrap arc-length / normalized ratio periodically across `u = 1 -> 0` for closed loops. */
  readonly closed?: boolean;
  /** Select left (`1`, default) or right (`-1`) limit at exact interior segment seams and C0 NURBS knots. */
  readonly seamBias?: -1 | 1;
}

export interface PathSample {
  point: Vec3;
  tangent: Vec3;
  /** Frame +Z (RMF normal for `tangent`, projected up-vector for `up-locked`). */
  normal: Vec3;
  /** Frame +Y (`cross(normal, tangent)`), forming right-handed `[tangent, binormal, normal]`. */
  binormal: Vec3;
  /** Clamped (or wrapped when `closed: true`) arc-length in `[0, length]` (mm). */
  s: number;
  /** Clamped (or wrapped when `closed: true`) normalized ratio in `[0, 1]`. */
  u: number;
  /** Total path length (mm). */
  length: number;
}

export interface PathProjection {
  s: number;
  u: number;
  length: number;
  point: Vec3;
  distance: number;
}

// 8-point Gauss-Legendre nodes and weights on [-1, 1] (exact up to degree 15).
const GL8_X = [
  -0.9602898564975363, -0.7966664774136267, -0.525532409916329, -0.1834346424956498,
  0.1834346424956498, 0.525532409916329, 0.7966664774136267, 0.9602898564975363,
] as const;
const GL8_W = [
  0.10122853629037626, 0.22238103445337447, 0.3137066458778873, 0.362683783378362,
  0.362683783378362, 0.3137066458778873, 0.22238103445337447, 0.10122853629037626,
] as const;

const clamp = (v: number, lo: number, hi: number) => v <= lo ? lo : v >= hi ? hi : v;
const wrapPeriodic = (v: number, period: number) => {
  const m = v % period;
  return m < 0 ? m + period : m;
};
const applyMat3 = (m: Mat3, v: Vec3): Vec3 => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];

/** Deterministic unit vector perpendicular to unit `t`. */
function defaultPerp(t: Vec3, preferred?: Vec3): Vec3 {
  const candidates: Vec3[] = preferred ? [preferred, [0, 0, 1], [0, 1, 0], [1, 0, 0]] : [[0, 0, 1], [0, 1, 0], [1, 0, 0]];
  for (const cand of candidates) {
    const cl = len(cand);
    if (cl < 1e-12) continue;
    const u = scale(cand, 1 / cl);
    const p = sub(u, scale(t, dot(u, t)));
    const pl = len(p);
    if (pl > 1e-6) return scale(p, 1 / pl);
  }
  return [0, 0, 1];
}

interface NurbsArcEntry {
  rawEval: (t: number) => { point: Vec3; derivative: Vec3 };
  evalD1: (t: number) => { point: Vec3; derivative: Vec3 };
  tMin: number;
  tMax: number;
  /** Sub-interval parameter endpoints (strictly increasing). */
  ts: number[];
  /** Cumulative arc-length at each `ts[i]`, starting at 0. */
  cumS: number[];
  /** Unique knot values for C0 corner safety. */
  interiorC0: number[];
  length: number;
}

const nurbsCache = new WeakMap<Extract<CurveSegment, { kind: 'nurbs' }>, NurbsArcEntry>();

function safeEvalD1(
  rawEval: (t: number) => { point: Vec3; derivative: Vec3 },
  t: number,
  tMin: number,
  tMax: number,
  interiorC0: readonly number[],
  bias: -1 | 1 = 1,
): { point: Vec3; derivative: Vec3 } {
  const span = Math.max(1e-12, tMax - tMin);
  let clamped = clamp(t, tMin, tMax);
  for (const knot of interiorC0) {
    if (Math.abs(clamped - knot) <= 1e-12 * span) {
      clamped = clamp(knot + bias * 1e-10 * span, tMin, tMax);
      break;
    }
  }
  const r = rawEval(clamped);
  return {
    point: [r.point[0], r.point[1], r.point[2]],
    derivative: [r.derivative[0], r.derivative[1], r.derivative[2]],
  };
}

function gl8ArcLength(
  evalD1: (t: number) => { point: Vec3; derivative: Vec3 },
  a: number,
  b: number,
): number {
  const half = (b - a) * 0.5;
  if (!(half > 0)) return 0;
  const mid = (a + b) * 0.5;
  let sum = 0;
  for (let i = 0; i < 8; i++) {
    const t = mid + half * GL8_X[i];
    sum += GL8_W[i] * len(evalD1(t).derivative);
  }
  return half * sum;
}

function compileNurbs(seg: Extract<CurveSegment, { kind: 'nurbs' }>): NurbsArcEntry {
  const cached = nurbsCache.get(seg);
  if (cached) return cached;
  const curve: Curve = {
    kind: 'curve',
    id: 'path_seg',
    degree: seg.degree,
    knots: seg.knots,
    controlPoints: seg.controlPoints,
    weights: seg.weights,
  };
  const rawEval = curveD1Evaluator(curve);
  const tMin = seg.knots[seg.degree];
  const tMax = seg.knots[seg.controlPoints.length];
  const uniqueKnots: number[] = [tMin];
  const interiorC0: number[] = [];
  for (let i = seg.degree + 1; i <= seg.controlPoints.length; i++) {
    const k = seg.knots[i];
    if (k > uniqueKnots[uniqueKnots.length - 1] + 1e-14) uniqueKnots.push(k);
  }
  // Identify interior knots with multiplicity >= degree (C0 breaks where evaluateCurveD1 rejects).
  for (let idx = 1; idx < uniqueKnots.length - 1; idx++) {
    const k = uniqueKnots[idx];
    let mult = 0;
    for (const v of seg.knots) if (Math.abs(v - k) <= 1e-14) mult++;
    if (mult >= seg.degree) interiorC0.push(k);
  }
  const evalD1 = (t: number) => safeEvalD1(rawEval, t, tMin, tMax, interiorC0, 1);

  const subPerSpan = 16;
  const ts: number[] = [tMin];
  const cumS: number[] = [0];
  let total = 0;
  for (let spanIdx = 0; spanIdx < uniqueKnots.length - 1; spanIdx++) {
    const a = uniqueKnots[spanIdx], b = uniqueKnots[spanIdx + 1];
    for (let j = 1; j <= subPerSpan; j++) {
      const t0 = a + (b - a) * (j - 1) / subPerSpan;
      const t1 = a + (b - a) * j / subPerSpan;
      total += gl8ArcLength(evalD1, t0, t1);
      ts.push(t1);
      cumS.push(total);
    }
  }
  const entry: NurbsArcEntry = { rawEval, evalD1, tMin, tMax, ts, cumS, interiorC0, length: total };
  nurbsCache.set(seg, entry);
  return entry;
}

function nurbsArcLengthUpTo(entry: NurbsArcEntry, tTarget: number): number {
  const t = clamp(tTarget, entry.tMin, entry.tMax);
  if (t <= entry.tMin) return 0;
  if (t >= entry.tMax) return entry.length;
  let lo = 0, hi = entry.ts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (entry.ts[mid] <= t) lo = mid;
    else hi = mid;
  }
  return entry.cumS[lo] + gl8ArcLength(entry.evalD1, entry.ts[lo], t);
}

function nurbsParamAtArcLength(entry: NurbsArcEntry, sTarget: number): number {
  const s = clamp(sTarget, 0, entry.length);
  if (s <= 0 || entry.length <= 0) return entry.tMin;
  if (s >= entry.length) return entry.tMax;
  let lo = 0, hi = entry.cumS.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (entry.cumS[mid] <= s) lo = mid;
    else hi = mid;
  }
  const t0 = entry.ts[lo], t1 = entry.ts[hi];
  const s0 = entry.cumS[lo], s1 = entry.cumS[hi];
  const rem = s - s0;
  if (rem <= 0) return t0;
  if (s1 - s0 <= 1e-15) return t0;
  let left = t0, right = t1;
  let t = t0 + (t1 - t0) * (rem / (s1 - s0));
  for (let iter = 0; iter < 16; iter++) {
    const f = gl8ArcLength(entry.evalD1, t0, t) - rem;
    if (Math.abs(f) < 1e-11) break;
    if (f < 0) left = t; else right = t;
    const speed = len(entry.evalD1(t).derivative);
    const next = speed > 1e-12 ? t - f / speed : (left + right) * 0.5;
    t = next > left && next < right ? next : (left + right) * 0.5;
  }
  return clamp(t, entry.tMin, entry.tMax);
}

/** Exact length of a single curve segment (mm). */
export function segmentLength(seg: CurveSegment): number {
  if (seg.kind === 'line') return len(sub(seg.end, seg.start));
  if (seg.kind === 'arc') return seg.radius * Math.abs(seg.sweep);
  return compileNurbs(seg).length;
}

/** Exact total arc-length of a piecewise curve (mm). */
export function segmentsLength(segments: readonly CurveSegment[]): number {
  let total = 0;
  for (const seg of segments) total += segmentLength(seg);
  return total;
}

/** Evaluate position and unit tangent on one segment at local arc-length `ls ∈ [0, segmentLength(seg)]`. */
export function evaluateSegmentAt(seg: CurveSegment, ls: number, seamBias: -1 | 1 = 1): { point: Vec3; tangent: Vec3 } {
  if (seg.kind === 'line') {
    const d = sub(seg.end, seg.start);
    const l = len(d);
    if (!(l > 1e-15)) return { point: [...seg.start], tangent: [1, 0, 0] };
    const t = scale(d, 1 / l);
    const s = clamp(ls, 0, l);
    return { point: add(seg.start, scale(t, s)), tangent: t };
  }
  if (seg.kind === 'arc') {
    const l = seg.radius * Math.abs(seg.sweep);
    const ax = unit(seg.axis);
    const e0 = unit(sub(seg.start, seg.center));
    const e1 = cross(ax, e0);
    const sign = seg.sweep >= 0 ? 1 : -1;
    const u = l > 1e-15 ? clamp(ls, 0, l) / l : 0;
    const angle = u * seg.sweep;
    const c = Math.cos(angle), sn = Math.sin(angle);
    const point = add(seg.center, scale(add(scale(e0, c), scale(e1, sn)), seg.radius));
    const tangent = unit(scale(add(scale(e0, -sn), scale(e1, c)), sign));
    return { point, tangent };
  }
  const entry = compileNurbs(seg);
  const t = nurbsParamAtArcLength(entry, ls);
  const { point, derivative } = safeEvalD1(entry.rawEval, t, entry.tMin, entry.tMax, entry.interiorC0, seamBias);
  let dl = len(derivative);
  if (dl > 1e-12) return { point, tangent: scale(derivative, 1 / dl) };
  // Degenerate endpoint derivative fallback via tiny interior step.
  const eps = 1e-6 * (entry.tMax - entry.tMin);
  const tA = clamp(t - eps, entry.tMin, entry.tMax), tB = clamp(t + eps, entry.tMin, entry.tMax);
  const diff = sub(entry.evalD1(tB).point, entry.evalD1(tA).point);
  dl = len(diff);
  return { point, tangent: dl > 1e-15 ? scale(diff, 1 / dl) : [1, 0, 0] };
}

/** Evaluate position and unit tangent on a piecewise curve at global arc-length `s ∈ [0, L]` (or wrapped when `options.closed`). */
export function evaluateSegmentsPointTangent(
  segments: readonly CurveSegment[],
  sInput: number,
  options?: PathEvalOptions,
): { point: Vec3; tangent: Vec3; s: number; u: number; length: number } {
  const lengths = segments.map(segmentLength);
  const total = lengths.reduce((a, b) => a + b, 0);
  if (!segments.length || !(total > 1e-15)) {
    const p: Vec3 = segments[0]?.kind === 'line' || segments[0]?.kind === 'arc'
      ? [...segments[0].start]
      : segments[0]?.kind === 'nurbs' ? [...segments[0].controlPoints[0]] : [0, 0, 0];
    return { point: p, tangent: [1, 0, 0], s: 0, u: 0, length: 0 };
  }
  const s = options?.closed ? wrapPeriodic(sInput, total) : clamp(sInput, 0, total);
  const seamBias: -1 | 1 = options?.seamBias === -1 ? -1 : 1;
  let acc = 0;
  for (let i = 0; i < segments.length; i++) {
    const segLen = lengths[i];
    const inSeg = seamBias === -1 ? s < acc + segLen : s <= acc + segLen;
    if (inSeg || i === segments.length - 1) {
      const { point, tangent } = evaluateSegmentAt(segments[i], s - acc, seamBias);
      return { point, tangent, s, u: s / total, length: total };
    }
    acc += segLen;
  }
  const last = evaluateSegmentAt(segments[segments.length - 1], lengths[lengths.length - 1], seamBias);
  return { ...last, s: total, u: 1, length: total };
}

/** Double-reflection RMF transport (Wang et al. 2008) from s=0 to target s. */
function rmfNormalAt(
  segments: readonly CurveSegment[],
  sTarget: number,
  length: number,
  initialUp?: Vec3,
  options?: PathEvalOptions,
): Vec3 {
  const start = evaluateSegmentsPointTangent(segments, 0, options);
  let x = defaultPerp(start.tangent, initialUp);
  if (!(sTarget > 1e-12) || !(length > 1e-15)) return x;
  // Exact shortcut for a single straight segment: tangent is constant, so initial normal stays constant.
  if (segments.length === 1 && segments[0].kind === 'line') return x;

  const steps = Math.max(16, Math.min(256, Math.ceil((sTarget / length) * 128)));
  const reflect = (v: Vec3, axis: Vec3): Vec3 => sub(v, scale(axis, 2 * dot(v, axis)));
  let prevP = start.point;
  let prevT = start.tangent;
  for (let i = 1; i <= steps; i++) {
    const s = (sTarget * i) / steps;
    const cur = evaluateSegmentsPointTangent(segments, s, options);
    const v1 = sub(cur.point, prevP);
    const c1 = dot(v1, v1);
    if (c1 > 1e-18) {
      const chord = scale(v1, 1 / Math.sqrt(c1));
      const rL = reflect(x, chord);
      const tL = reflect(prevT, chord);
      const v2 = sub(cur.tangent, tL);
      const c2 = dot(v2, v2);
      const next = c2 > 1e-18 ? reflect(rL, scale(v2, 1 / Math.sqrt(c2))) : rL;
      const proj = sub(next, scale(cur.tangent, dot(next, cur.tangent)));
      const pl = len(proj);
      x = pl > 1e-12 ? scale(proj, 1 / pl) : defaultPerp(cur.tangent, x);
    } else {
      const proj = sub(x, scale(cur.tangent, dot(x, cur.tangent)));
      const pl = len(proj);
      x = pl > 1e-12 ? scale(proj, 1 / pl) : defaultPerp(cur.tangent, x);
    }
    prevP = cur.point;
    prevT = cur.tangent;
  }
  return x;
}

/**
 * Evaluate exact position, tangent, and orthonormal right-handed frame `[tangent, binormal, normal]`
 * on a piecewise path at arc-length `s ∈ [0, L]` (or wrapped when `options.closed`).
 */
export function evaluatePathAtArcLength(
  segments: readonly CurveSegment[],
  sInput: number,
  orientation: PathOrientation = 'tangent',
  upVector?: Vec3,
  flip = false,
  options?: PathEvalOptions,
): PathSample {
  const base = evaluateSegmentsPointTangent(segments, sInput, options);
  const rawT = base.tangent;
  let normal: Vec3;
  if (orientation === 'up-locked') {
    const up = upVector && len(upVector) > 1e-12 ? unit(upVector) : ([0, 0, 1] as Vec3);
    const perp = sub(up, scale(rawT, dot(up, rawT)));
    const pl = len(perp);
    normal = pl > 1e-6 ? scale(perp, 1 / pl) : rmfNormalAt(segments, base.s, base.length, up, options);
  } else {
    normal = rmfNormalAt(segments, base.s, base.length, upVector, options);
  }
  const tangent: Vec3 = flip ? scale(rawT, -1) : rawT;
  const binormal = unit(cross(normal, tangent));
  return { point: base.point, tangent, normal, binormal, s: base.s, u: base.u, length: base.length };
}

/** Evaluate exact path frame at normalized ratio `u ∈ [0, 1]` (or wrapped when `options.closed`). */
export function evaluatePathAtRatio(
  segments: readonly CurveSegment[],
  uInput: number,
  orientation: PathOrientation = 'tangent',
  upVector?: Vec3,
  flip = false,
  options?: PathEvalOptions,
): PathSample {
  const total = segmentsLength(segments);
  const u = options?.closed ? wrapPeriodic(uInput, 1) : clamp(uInput, 0, 1);
  return evaluatePathAtArcLength(segments, u * total, orientation, upVector, flip, options);
}

function projectPointOntoSegment(seg: CurveSegment, query: Vec3): { ls: number; point: Vec3; distance: number } {
  if (seg.kind === 'line') {
    const d = sub(seg.end, seg.start);
    const l = len(d);
    if (!(l > 1e-15)) return { ls: 0, point: [...seg.start], distance: len(sub(query, seg.start)) };
    const t = scale(d, 1 / l);
    const ls = clamp(dot(sub(query, seg.start), t), 0, l);
    const point = add(seg.start, scale(t, ls));
    return { ls, point, distance: len(sub(query, point)) };
  }
  if (seg.kind === 'arc') {
    const l = seg.radius * Math.abs(seg.sweep);
    const ax = unit(seg.axis);
    const e0 = unit(sub(seg.start, seg.center));
    const e1 = cross(ax, e0);
    const rel = sub(query, seg.center);
    const inPlane = sub(rel, scale(ax, dot(rel, ax)));
    const sign = seg.sweep >= 0 ? 1 : -1;
    const absSweep = Math.abs(seg.sweep);
    const candidates: number[] = [0, l];
    if (len(inPlane) > 1e-12) {
      let ang = Math.atan2(dot(inPlane, e1), dot(inPlane, e0)) * sign;
      while (ang < 0) ang += 2 * Math.PI;
      while (ang >= 2 * Math.PI) ang -= 2 * Math.PI;
      if (ang <= absSweep) candidates.push(ang * seg.radius);
    }
    let bestLs = 0;
    let bestPt = evaluateSegmentAt(seg, 0).point;
    let bestDist = len(sub(query, bestPt));
    for (const cand of candidates) {
      const pt = evaluateSegmentAt(seg, cand).point;
      const dist = len(sub(query, pt));
      if (dist < bestDist) { bestDist = dist; bestLs = cand; bestPt = pt; }
    }
    return { ls: bestLs, point: bestPt, distance: bestDist };
  }
  const entry = compileNurbs(seg);
  const samples = 64;
  const distSqAt = (t: number) => {
    const p = entry.evalD1(t).point;
    const d = sub(p, query);
    return dot(d, d);
  };
  let bestT = entry.tMin;
  let bestD2 = distSqAt(entry.tMin);
  const grid: { t: number; d2: number }[] = [];
  for (let i = 0; i <= samples; i++) {
    const t = entry.tMin + (entry.tMax - entry.tMin) * i / samples;
    const d2 = distSqAt(t);
    grid.push({ t, d2 });
    if (d2 < bestD2) { bestD2 = d2; bestT = t; }
  }
  // Collect top local minima brackets and refine with golden-section search.
  const brackets: [number, number][] = [];
  for (let i = 0; i <= samples; i++) {
    const leftOk = i === 0 || grid[i].d2 <= grid[i - 1].d2;
    const rightOk = i === samples || grid[i].d2 <= grid[i + 1].d2;
    if (leftOk && rightOk) {
      brackets.push([grid[Math.max(0, i - 1)].t, grid[Math.min(samples, i + 1)].t]);
    }
  }
  const invPhi = (Math.sqrt(5) - 1) * 0.5;
  for (const [bLo, bHi] of brackets) {
    let a = bLo, b = bHi;
    let c = b - invPhi * (b - a), d = a + invPhi * (b - a);
    let fc = distSqAt(c), fd = distSqAt(d);
    for (let iter = 0; iter < 48; iter++) {
      if (b - a < 1e-12 * Math.max(1, entry.tMax - entry.tMin)) break;
      if (fc < fd) { b = d; d = c; fd = fc; c = b - invPhi * (b - a); fc = distSqAt(c); }
      else { a = c; c = d; fc = fd; d = a + invPhi * (b - a); fd = distSqAt(d); }
    }
    const tCand = (a + b) * 0.5;
    const d2Cand = distSqAt(tCand);
    if (d2Cand < bestD2) { bestD2 = d2Cand; bestT = tCand; }
  }
  const point = entry.evalD1(bestT).point;
  const ls = nurbsArcLengthUpTo(entry, bestT);
  return { ls, point, distance: Math.sqrt(Math.max(0, bestD2)) };
}

/** Project a 3D point onto the closest point on a piecewise path, clamped strictly to `[0, L]`. */
export function projectPointOntoSegments(segments: readonly CurveSegment[], query: Vec3): PathProjection {
  const lengths = segments.map(segmentLength);
  const total = lengths.reduce((a, b) => a + b, 0);
  if (!segments.length) return { s: 0, u: 0, length: 0, point: [0, 0, 0], distance: len(query) };
  let acc = 0;
  let bestS = 0;
  let bestPt: Vec3 = [0, 0, 0];
  let bestDist = Infinity;
  for (let i = 0; i < segments.length; i++) {
    const r = projectPointOntoSegment(segments[i], query);
    if (r.distance < bestDist) {
      bestDist = r.distance;
      bestS = acc + r.ls;
      bestPt = r.point;
    }
    acc += lengths[i];
  }
  const s = clamp(bestS, 0, total);
  return { s, u: total > 1e-15 ? s / total : 0, length: total, point: bestPt, distance: bestDist };
}

/** Rigidly transform a curve segment by `(R, t)`. */
export function transformCurveSegment(seg: CurveSegment, R: Mat3, t: Vec3): CurveSegment {
  const tx = (p: Vec3): Vec3 => add(applyMat3(R, p), t);
  if (seg.kind === 'line') return { kind: 'line', start: tx(seg.start), end: tx(seg.end) };
  if (seg.kind === 'arc') {
    return {
      kind: 'arc',
      center: tx(seg.center),
      axis: applyMat3(R, seg.axis),
      radius: seg.radius,
      start: tx(seg.start),
      end: tx(seg.end),
      sweep: seg.sweep,
    };
  }
  return {
    kind: 'nurbs',
    degree: seg.degree,
    knots: [...seg.knots],
    controlPoints: seg.controlPoints.map(tx),
    weights: [...seg.weights],
  };
}

/** Build a clean `CurveSegment` from a circular `MateFace` (`kind: 'circle'`). */
export function arcSegmentFromCircle(
  point: Vec3,
  axis: Vec3,
  radius: number,
  ends?: [Vec3, Vec3],
): Extract<CurveSegment, { kind: 'arc' }> {
  const ax = unit(axis);
  if (ends) {
    const e0 = unit(sub(ends[0], point));
    const e1 = unit(sub(ends[1], point));
    let sweep = Math.atan2(dot(ax, cross(e0, e1)), dot(e0, e1));
    if (sweep <= 1e-12) sweep += 2 * Math.PI;
    return { kind: 'arc', center: [...point], axis: ax, radius, start: [...ends[0]], end: [...ends[1]], sweep };
  }
  const e0 = defaultPerp(ax);
  const start = add(point, scale(e0, radius));
  return { kind: 'arc', center: [...point], axis: ax, radius, start, end: [...start], sweep: 2 * Math.PI };
}

/** Snap tiny numerical noise on a 3D vector. */
export const snapVec3 = (v: Vec3): Vec3 => [clean(v[0]), clean(v[1]), clean(v[2])];
