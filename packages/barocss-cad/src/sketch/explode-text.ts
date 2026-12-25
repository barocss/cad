import { KernelError } from '../core/barocss-error.js';
import { curveDomain, evaluateCurve, validateCurve } from '../core/math.js';
import { CadNumericPolicy } from '../numeric-policy.js';
import type { Curve, Point } from '../types.js';
import { clamp } from '../core/vec3.js';

export type XY2 = readonly [number, number];

export interface ExplodeTextPoint {
  readonly x: number;
  readonly y: number;
  readonly onCurve: boolean;
}

export type ExplodeTextCurveMode = 'arcs-and-lines' | 'lines';

export type ExplodedSpanSegment =
  | { readonly kind: 'line'; readonly start: [number, number]; readonly end: [number, number] }
  | {
      readonly kind: 'quadratic';
      readonly start: [number, number];
      readonly control: [number, number];
      readonly end: [number, number];
      readonly cubic: Curve;
    };

export type ExplodedProfilePrimitive =
  | { readonly kind: 'line'; readonly start: [number, number]; readonly end: [number, number] }
  | {
      readonly kind: 'arc';
      readonly start: [number, number];
      readonly end: [number, number];
      readonly center: [number, number];
      readonly direction: 'ccw' | 'cw';
      readonly radius: number;
      readonly bulge: number;
    };

export interface ExplodedTextContourOptions {
  readonly scale?: number;
  readonly origin?: XY2;
  readonly angleDeg?: number;
  readonly z?: number;
  readonly tolerance?: number;
  readonly curveMode?: ExplodeTextCurveMode;
  readonly idPrefix?: string;
  readonly minimumSegmentLength?: number;
  readonly minimumArcRadius?: number;
  readonly maximumArcRadius?: number;
  readonly maximumSegments?: number;
}

export interface ExplodedTextContourResult {
  readonly spans: readonly ExplodedSpanSegment[];
  readonly cubicCurves: readonly Curve[];
  readonly segments: readonly ExplodedProfilePrimitive[];
}

const DEFAULT_MIN_SEGMENT = 1e-4;
const DEFAULT_MIN_RADIUS = 0.02;
const DEFAULT_MAX_RADIUS = 5000;
const MAX_SUBDIVISION_DEPTH = 14;
const MAX_SPANS_PER_CURVE = 21; // 21 * 3 + 1 = 64 poles <= validateCurve limit
const BIARC_SAMPLE_TS = [0.08, 0.2, 0.35, 0.5, 0.65, 0.8, 0.92] as const;

function fail(code: string, detail: string): never {
  throw new KernelError(`[${code}] Explode text: ${detail}`);
}

const sameXY = (a: XY2, b: XY2): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) <= 1e-12;
const distXY = (a: XY2, b: XY2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
const midXY = (a: XY2, b: XY2): [number, number] => [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];

function placePoint(p: ExplodeTextPoint, scale: number, origin: XY2, cosA: number, sinA: number): [number, number] {
  if (!p || typeof p.onCurve !== 'boolean' || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
    fail('EXPLODE_TEXT_INPUT', 'Contour point must have finite x, y coordinates and boolean onCurve flag.');
  }
  const sx = p.x * scale, sy = p.y * scale;
  const x = origin[0] + sx * cosA - sy * sinA;
  const y = origin[1] + sx * sinA + sy * cosA;
  if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > CadNumericPolicy.coordinateAbs || Math.abs(y) > CadNumericPolicy.coordinateAbs) {
    fail('EXPLODE_TEXT_INPUT', 'Placed text contour coordinate exceeds modeling range.');
  }
  return [x, y];
}

function cubicId(raw: string): string {
  const clean = raw.replace(/[^A-Za-z0-9_-]/g, '_');
  const prefixed = /^[A-Za-z_]/.test(clean) ? clean : `t_${clean}`;
  return prefixed.slice(0, 64) || 'text_curve';
}

/**
 * Exactly elevate a quadratic Bézier `(a, control, b)` (or degree-1 line when `control === null`)
 * in the contour plane `z` into a validated clamped cubic Bézier `Curve`.
 */
export function quadraticToCubicBezierCurve(
  a: XY2,
  control: XY2 | null,
  b: XY2,
  options: { readonly id?: string; readonly z?: number } = {},
): Curve {
  const z = options.z ?? 0;
  if (!Number.isFinite(z) || Math.abs(z) > CadNumericPolicy.coordinateAbs) {
    fail('EXPLODE_TEXT_INPUT', 'Curve plane Z coordinate exceeds modeling range.');
  }
  const p0: Point = [a[0], a[1], z];
  const p3: Point = [b[0], b[1], z];
  let p1: Point;
  let p2: Point;
  if (control === null) {
    p1 = [(2 * a[0] + b[0]) / 3, (2 * a[1] + b[1]) / 3, z];
    p2 = [(a[0] + 2 * b[0]) / 3, (a[1] + 2 * b[1]) / 3, z];
  } else {
    p1 = [(a[0] + 2 * control[0]) / 3, (a[1] + 2 * control[1]) / 3, z];
    p2 = [(2 * control[0] + b[0]) / 3, (2 * control[1] + b[1]) / 3, z];
  }
  const curve: Curve = {
    kind: 'curve',
    id: cubicId(options.id ?? 'glyph_cubic'),
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [p0, p1, p2, p3],
    weights: [1, 1, 1, 1],
  };
  validateCurve(curve);
  return curve;
}

/**
 * Pack an ordered sequence of cubic Bézier spans into chunked C0 multi-span clamped cubic BSpline `Curve`s
 * obeying the kernel 64-control-point cap per `Curve`.
 */
export function spansToCubicBSplineCurves(
  spans: readonly ExplodedSpanSegment[],
  options: { readonly idPrefix?: string; readonly z?: number } = {},
): Curve[] {
  if (!spans.length) return [];
  const z = options.z ?? 0;
  const prefix = options.idPrefix ?? 'text_spline';
  const curves: Curve[] = [];
  for (let start = 0, chunkIdx = 0; start < spans.length; start += MAX_SPANS_PER_CURVE, chunkIdx++) {
    const end = Math.min(spans.length, start + MAX_SPANS_PER_CURVE);
    const chunkCount = end - start;
    const first = spans[start];
    const controlPoints: Point[] = [[first.start[0], first.start[1], z]];
    const knots: number[] = [0, 0, 0, 0];
    for (let i = 0; i < chunkCount; i++) {
      const sp = spans[start + i];
      if (sp.kind === 'quadratic') {
        const cp = sp.cubic.controlPoints;
        controlPoints.push([cp[1][0], cp[1][1], cp[1][2]], [cp[2][0], cp[2][1], cp[2][2]], [cp[3][0], cp[3][1], cp[3][2]]);
      } else {
        const a = sp.start, b = sp.end;
        controlPoints.push(
          [(2 * a[0] + b[0]) / 3, (2 * a[1] + b[1]) / 3, z],
          [(a[0] + 2 * b[0]) / 3, (a[1] + 2 * b[1]) / 3, z],
          [b[0], b[1], z],
        );
      }
      const knotVal = i + 1;
      if (i === chunkCount - 1) knots.push(knotVal, knotVal, knotVal, knotVal);
      else knots.push(knotVal, knotVal, knotVal);
    }
    const weights = new Array<number>(controlPoints.length).fill(1);
    const curve: Curve = {
      kind: 'curve',
      id: cubicId(`${prefix}_c${chunkIdx}`),
      degree: 3,
      knots,
      controlPoints,
      weights,
    };
    validateCurve(curve);
    curves.push(curve);
  }
  return curves;
}

/**
 * Expand one closed TrueType contour (possibly containing consecutive off-curve points or starting off-curve)
 * into closed sequence of line and quadratic-to-cubic spans.
 */
export function expandTrueTypeContour(
  points: readonly ExplodeTextPoint[],
  options: Pick<ExplodedTextContourOptions, 'scale' | 'origin' | 'angleDeg' | 'z' | 'idPrefix'> = {},
): ExplodedSpanSegment[] {
  if (!Array.isArray(points) || points.length < 2) {
    fail('EXPLODE_TEXT_GEOMETRY', 'A contour requires at least two points.');
  }
  const scale = options.scale ?? 1;
  if (!Number.isFinite(scale) || scale <= 0) fail('EXPLODE_TEXT_INPUT', 'Font contour scale must be positive.');
  const origin: XY2 = options.origin ?? [0, 0];
  const angle = ((options.angleDeg ?? 0) * Math.PI) / 180;
  const cosA = Math.cos(angle), sinA = Math.sin(angle);
  const z = options.z ?? 0;
  const idPrefix = options.idPrefix ?? 'glyph';

  const expanded: { point: [number, number]; on: boolean }[] = [];
  for (let i = 0; i < points.length; i++) {
    const curr = points[i], next = points[(i + 1) % points.length];
    const p = placePoint(curr, scale, origin, cosA, sinA);
    const q = placePoint(next, scale, origin, cosA, sinA);
    expanded.push({ point: p, on: curr.onCurve });
    if (!curr.onCurve && !next.onCurve) expanded.push({ point: midXY(p, q), on: true });
  }
  let start = 0;
  while (start < expanded.length && !expanded[start].on) start++;
  if (start >= expanded.length) fail('EXPLODE_TEXT_GEOMETRY', 'Contour produced no on-curve anchor.');

  const spans: ExplodedSpanSegment[] = [];
  const first = expanded[start].point;
  let current: [number, number] = first;
  let i = 1;
  let spanIndex = 0;
  while (i < expanded.length) {
    const entry = expanded[(start + i) % expanded.length];
    if (entry.on) {
      if (!sameXY(current, entry.point)) {
        spans.push({ kind: 'line', start: current, end: entry.point });
        current = entry.point;
      }
      i += 1;
      continue;
    }
    const nextEntry = expanded[(start + i + 1) % expanded.length];
    const ctrl = entry.point;
    const end = nextEntry.point;
    if (!sameXY(current, end) || !sameXY(current, ctrl)) {
      if (sameXY(current, end)) {
        i += 2;
        continue;
      }
      const cubic = quadraticToCubicBezierCurve(current, ctrl, end, { id: `${idPrefix}_s${spanIndex++}`, z });
      spans.push({ kind: 'quadratic', start: current, control: ctrl, end, cubic });
      current = end;
    }
    i += 2;
  }
  if (!sameXY(current, first)) spans.push({ kind: 'line', start: current, end: first });
  if (!spans.length) fail('EXPLODE_TEXT_GEOMETRY', 'Contour collapsed to zero spans.');
  return spans;
}

function evalQuadratic(a: XY2, c: XY2, b: XY2, t: number): [number, number] {
  const u = 1 - t;
  return [u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]];
}

function pointToLineDist(p: XY2, a: XY2, b: XY2): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  if (l2 <= 1e-24) return distXY(p, a);
  const t = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2, 0, 1);
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function angleInSweep(angle: number, start: number, sweep: number): boolean {
  const tau = Math.PI * 2;
  let d = (angle - start) % tau;
  if (sweep >= 0) {
    if (d < 0) d += tau;
    return d <= sweep + 1e-6 || d >= tau - 1e-6;
  }
  if (d > 0) d -= tau;
  return d >= sweep - 1e-6 || d <= -tau + 1e-6;
}

function pointToPrimitiveDist(p: XY2, seg: ExplodedProfilePrimitive): number {
  if (seg.kind === 'line') return pointToLineDist(p, seg.start, seg.end);
  const a0 = Math.atan2(seg.start[1] - seg.center[1], seg.start[0] - seg.center[0]);
  const sweep = 4 * Math.atan(seg.bulge);
  const ap = Math.atan2(p[1] - seg.center[1], p[0] - seg.center[0]);
  if (angleInSweep(ap, a0, sweep)) {
    return Math.abs(distXY(p, seg.center) - seg.radius);
  }
  return Math.min(distXY(p, seg.start), distXY(p, seg.end));
}

function unitVec(dx: number, dy: number): [number, number] | null {
  const len = Math.hypot(dx, dy);
  return len > 1e-12 ? [dx / len, dy / len] : null;
}

function buildArcFromStartTangent(
  start: [number, number],
  tangentStart: XY2,
  end: [number, number],
  minRadius: number,
  maxRadius: number,
  tolerance: number,
): ExplodedProfilePrimitive | null {
  const chord = distXY(start, end);
  if (chord < DEFAULT_MIN_SEGMENT) return null;
  const vx = end[0] - start[0], vy = end[1] - start[1];
  const nx = -tangentStart[1], ny = tangentStart[0];
  const denom = 2 * (vx * nx + vy * ny);
  if (Math.abs(denom) <= 1e-12) {
    // Tangent along chord: flat only if collinear forward
    return tangentStart[0] * vx + tangentStart[1] * vy > 0 ? { kind: 'line', start, end } : null;
  }
  const rSigned = (vx * vx + vy * vy) / denom;
  const radius = Math.abs(rSigned);
  if (radius > maxRadius) {
    const sagitta = radius - Math.sqrt(Math.max(0, radius * radius - 0.25 * chord * chord));
    return sagitta <= tolerance * 0.5 && tangentStart[0] * vx + tangentStart[1] * vy > 0
      ? { kind: 'line', start, end }
      : null;
  }
  if (radius < minRadius) return null;
  const crossTV = tangentStart[0] * vy - tangentStart[1] * vx;
  const dotTV = tangentStart[0] * vx + tangentStart[1] * vy;
  const halfSweep = Math.atan2(crossTV, dotTV);
  if (Math.abs(halfSweep) < 1e-5 || Math.abs(halfSweep) > Math.PI * 0.45) return null;
  const bulge = Math.tan(halfSweep * 0.5);
  if (Math.abs(bulge) < 1e-6) return { kind: 'line', start, end };
  const center: [number, number] = [start[0] + rSigned * nx, start[1] + rSigned * ny];
  const r0 = distXY(start, center), r1 = distXY(end, center);
  const scale = Math.max(1, Math.abs(start[0]), Math.abs(start[1]), Math.abs(center[0]), Math.abs(center[1]));
  if (Math.abs(r0 - r1) > Math.max(ExtrudedLimitTol(scale), r0 * 1e-9)) return null;
  return {
    kind: 'arc',
    start,
    end,
    center,
    direction: bulge >= 0 ? 'ccw' : 'cw',
    radius: r0,
    bulge,
  };
}

function ExtrudedLimitTol(scale: number): number {
  return Math.max(1e-7, scale * 1e-12);
}

function tryBiarc(
  a: [number, number],
  control: [number, number],
  b: [number, number],
  tolerance: number,
  minSegmentLength: number,
  minRadius: number,
  maxRadius: number,
): [ExplodedProfilePrimitive, ExplodedProfilePrimitive] | null {
  const t0 = unitVec(control[0] - a[0], control[1] - a[1]);
  const t2 = unitVec(b[0] - control[0], b[1] - control[1]);
  if (!t0 || !t2) return null;
  const cosAngle = t0[0] * t2[0] + t0[1] * t2[1];
  if (cosAngle < -0.95) return null;
  const vx = b[0] - a[0], vy = b[1] - a[1];
  const vv = vx * vx + vy * vy;
  const tsx = t0[0] + t2[0], tsy = t0[1] + t2[1];
  const vt = vx * tsx + vy * tsy;
  const c = 2 * (1 - cosAngle);
  const disc = vt * vt + c * vv;
  if (disc < 0) return null;
  const denom = vt + Math.sqrt(disc);
  if (denom <= 1e-12) return null;
  const d = vv / denom;
  if (!Number.isFinite(d) || d <= 0) return null;
  const j: [number, number] = [
    0.5 * (a[0] + b[0] + d * (t0[0] - t2[0])),
    0.5 * (a[1] + b[1] + d * (t0[1] - t2[1])),
  ];
  if (distXY(a, j) < minSegmentLength || distXY(j, b) < minSegmentLength) return null;

  const s1 = buildArcFromStartTangent(a, t0, j, minRadius, maxRadius, tolerance);
  if (!s1) return null;
  // Tangent at join j is reflection of t0 across vector (j - p1), equivalently computed from s1 end tangent
  let tJoin: [number, number] | null;
  if (s1.kind === 'line') {
    tJoin = unitVec(j[0] - a[0], j[1] - a[1]);
  } else {
    const rx = j[0] - s1.center[0], ry = j[1] - s1.center[1];
    tJoin = s1.direction === 'ccw' ? unitVec(-ry, rx) : unitVec(ry, -rx);
  }
  if (!tJoin) return null;
  const s2 = buildArcFromStartTangent(j, tJoin, b, minRadius, maxRadius, tolerance);
  if (!s2) return null;

  for (let i = 0; i < BIARC_SAMPLE_TS.length; i++) {
    const pt = evalQuadratic(a, control, b, BIARC_SAMPLE_TS[i]);
    const err = Math.min(pointToPrimitiveDist(pt, s1), pointToPrimitiveDist(pt, s2));
    if (err > tolerance) return null;
  }
  return [s1, s2];
}

/**
 * Convert a single quadratic Bézier segment `(a, control, b)` into smooth G1 circular arcs and/or lines
 * within geometric tolerance `tolerance` and compatible with B-rep extrusion limits.
 */
export function quadraticToArcsOrLines(
  a: [number, number],
  control: [number, number],
  b: [number, number],
  tolerance: number,
  options: Pick<ExplodedTextContourOptions, 'curveMode' | 'minimumSegmentLength' | 'minimumArcRadius' | 'maximumArcRadius'> = {},
): ExplodedProfilePrimitive[] {
  const mode = options.curveMode ?? 'arcs-and-lines';
  const minLen = Math.max(DEFAULT_MIN_SEGMENT, options.minimumSegmentLength ?? DEFAULT_MIN_SEGMENT);
  const minR = Math.max(0.01, options.minimumArcRadius ?? DEFAULT_MIN_RADIUS);
  const maxR = Math.min(CadNumericPolicy.coordinateAbs, options.maximumArcRadius ?? DEFAULT_MAX_RADIUS);

  const out: ExplodedProfilePrimitive[] = [];
  const stack: { a: [number, number]; c: [number, number]; b: [number, number]; depth: number }[] = [
    { a, c: control, b, depth: 0 },
  ];
  while (stack.length) {
    const item = stack.pop()!;
    const chord = distXY(item.a, item.b);
    const dev = Math.hypot(item.a[0] - 2 * item.c[0] + item.b[0], item.a[1] - 2 * item.c[1] + item.b[1]) * 0.25;
    const vx = item.b[0] - item.a[0], vy = item.b[1] - item.a[1];
    const projA = (item.c[0] - item.a[0]) * vx + (item.c[1] - item.a[1]) * vy;
    const projB = (item.b[0] - item.c[0]) * vx + (item.b[1] - item.c[1]) * vy;
    if (chord >= minLen && dev <= tolerance && projA >= -1e-9 * chord && projB >= -1e-9 * chord) {
      out.push({ kind: 'line', start: item.a, end: item.b });
      continue;
    }
    if (mode === 'arcs-and-lines') {
      const biarc = tryBiarc(item.a, item.c, item.b, tolerance, Math.max(minLen, 1e-3), minR, maxR);
      if (biarc) {
        out.push(biarc[0], biarc[1]);
        continue;
      }
    }
    const ac = midXY(item.a, item.c), cb = midXY(item.c, item.b), mid = midXY(ac, cb);
    if (item.depth >= MAX_SUBDIVISION_DEPTH || distXY(item.a, mid) < 2 * minLen || distXY(mid, item.b) < 2 * minLen) {
      if (chord >= minLen) {
        out.push({ kind: 'line', start: item.a, end: item.b });
      }
      continue;
    }
    stack.push({ a: mid, c: cb, b: item.b, depth: item.depth + 1 });
    stack.push({ a: item.a, c: ac, b: mid, depth: item.depth + 1 });
  }
  return out;
}

function coalesceLoopSegments(raw: readonly ExplodedProfilePrimitive[], minLen: number): ExplodedProfilePrimitive[] {
  if (raw.length < 2) return [...raw];
  const out: ExplodedProfilePrimitive[] = [];
  let pendingStart: [number, number] | null = null;
  for (let i = 0; i < raw.length; i++) {
    const s = raw[i];
    const prev = out[out.length - 1];
    const start: [number, number] = pendingStart ?? (prev ? prev.end : s.start);
    pendingStart = null;
    const end = s.end;
    if (distXY(start, end) < minLen) {
      if (prev && prev.kind === 'line') {
        out[out.length - 1] = { kind: 'line', start: prev.start, end };
        continue;
      }
      if (i + 1 < raw.length) {
        pendingStart = start;
        continue;
      }
    }
    if (s.kind === 'line') {
      if (prev && prev.kind === 'line') {
        const ax = prev.end[0] - prev.start[0], ay = prev.end[1] - prev.start[1];
        const bx = end[0] - start[0], by = end[1] - start[1];
        const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
        if (la > 0 && lb > 0 && Math.abs(ax * by - ay * bx) <= 1e-11 * la * lb && ax * bx + ay * by > 0) {
          out[out.length - 1] = { kind: 'line', start: prev.start, end };
          continue;
        }
      }
      out.push({ kind: 'line', start, end });
    } else {
      const r0 = distXY(start, s.center), r1 = distXY(end, s.center);
      if (r0 < 0.01 || Math.abs(r0 - r1) > Math.max(1e-7, r0 * 1e-9)) {
        out.push({ kind: 'line', start, end });
      } else {
        out.push({ ...s, start, end, radius: r0 });
      }
    }
  }
  // Snap last segment end strictly to first segment start
  if (out.length >= 2) {
    const firstStart = out[0].start;
    const last = out[out.length - 1];
    if (distXY(last.start, last.end) < minLen && out.length >= 3 && last.kind === 'line') {
      out.pop();
      const prevLast = out[out.length - 1];
      if (prevLast.kind === 'line') out[out.length - 1] = { kind: 'line', start: prevLast.start, end: firstStart };
    } else if (!sameXY(last.end, firstStart)) {
      if (last.kind === 'line') out[out.length - 1] = { kind: 'line', start: last.start, end: firstStart };
      else {
        const r1 = distXY(firstStart, last.center);
        if (Math.abs(last.radius - r1) <= Math.max(1e-7, last.radius * 1e-9)) {
          out[out.length - 1] = { ...last, end: firstStart };
        } else {
          out[out.length - 1] = { kind: 'line', start: last.start, end: firstStart };
        }
      }
    }
  }
  return out;
}

/**
 * Explode one raw TrueType contour into exact cubic BSpline NURBS curves AND B-rep-ready lines/arcs.
 */
export function explodeTextContour(
  points: readonly ExplodeTextPoint[],
  options: ExplodedTextContourOptions = {},
): ExplodedTextContourResult {
  const tolerance = options.tolerance ?? 0.01;
  if (!Number.isFinite(tolerance) || tolerance < CadNumericPolicy.linearTolerance || tolerance > 1250) {
    fail('EXPLODE_TEXT_INPUT', 'Tolerance must be finite and at least 1e-7 mm.');
  }
  const minLen = Math.max(DEFAULT_MIN_SEGMENT, options.minimumSegmentLength ?? DEFAULT_MIN_SEGMENT);
  const maxSegs = options.maximumSegments ?? 1024;
  const spans = expandTrueTypeContour(points, options);
  const cubicCurves = spansToCubicBSplineCurves(spans, options);

  const raw: ExplodedProfilePrimitive[] = [];
  for (let i = 0; i < spans.length; i++) {
    const sp = spans[i];
    if (sp.kind === 'line') {
      raw.push({ kind: 'line', start: sp.start, end: sp.end });
    } else {
      const pieces = quadraticToArcsOrLines(sp.start, sp.control, sp.end, tolerance, options);
      for (let k = 0; k < pieces.length; k++) raw.push(pieces[k]);
    }
  }
  const segments = coalesceLoopSegments(raw, minLen);
  if (segments.length < 2 || segments.length > maxSegs) {
    fail('EXPLODE_TEXT_BUDGET', `Exploded contour segment count (${segments.length}) outside 2..${maxSegs}.`);
  }
  // Sanity-check evaluated exact cubic curve domain matches span continuity
  for (let i = 0; i < cubicCurves.length; i++) {
    const [u0, u1] = curveDomain(cubicCurves[i]);
    if (!(u1 > u0)) fail('EXPLODE_TEXT_GEOMETRY', 'Invalid cubic BSpline parameter domain.');
    evaluateCurve(cubicCurves[i], u0);
  }
  return { spans, cubicCurves, segments };
}
