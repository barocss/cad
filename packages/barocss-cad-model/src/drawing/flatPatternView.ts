// First-class sheet-metal Flat Pattern drawing view projection, exact 90° rotation,
// ISO 128 bend-line clipping (Type 04 UP / Type 05 DOWN), and bend-note synthesis (#3859).
import type { BrepProjection, ProjectedCurve, ProjectedEdge } from '@barocss/cad';
import {
  flatPattern as computeFlatPattern,
  type FlatBend,
  type FlatLoop,
  type FlatPattern,
  type FlatSegment,
} from '@barocss/cad-sheet';
import type {
  DrawingFlatPatternView,
  FlatPatternRef,
  FlatPatternRotationDeg,
  XY,
} from '../doc/drawingTypes';
import type { StudioDoc } from '../doc/types';
import { evaluatePart, partBreps, type BodyResult } from '../engine/evaluate';
import { isFiniteNum as finite } from '../util/guards';

const TAU = 2 * Math.PI;
const EPS = 1e-9;
const LOOP_TOL = 1e-5;
const FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_ROTATIONS = new Set<number>([0, 90, 180, 270]);

export type FlatPatternRefusalCode = 'NOT_A_SHEET' | 'BODY_NOT_FOUND' | 'INVALID_FLAT_PATTERN';

export interface ResolvedFlatBendLine {
  readonly index: number;
  readonly name: string;
  readonly direction: 'up' | 'down';
  /** ISO 128-20 line type: `'04'` (long-dash dot chain) for UP, `'05'` (long-dash double-dot phantom) for DOWN. */
  readonly isoLineType: '04' | '05';
  /** Drawing pen matching ISO 128-20 (`'center'` for UP Type 04, `'phantom'` for DOWN Type 05). */
  readonly pen: 'center' | 'phantom';
  readonly angleDeg: number;
  readonly includedAngleDeg: number;
  readonly innerRadiusMM: number;
  readonly kFactor: number;
  readonly allowanceMM: number;
  /** Straight bend line segments clipped cleanly to the flat outer boundary and around cutouts/holes. */
  readonly segments: readonly (readonly [XY, XY])[];
  /** Optional curved bend centerline (for curved path flanges), already transformed into view coordinates. */
  readonly arc?: { readonly center: XY; readonly radius: number; readonly start: XY; readonly end: XY; readonly ccw: boolean };
  /** Formatted bend note text (e.g. `UP 90° R2.0`). */
  readonly noteText: string;
  /** Anchor point for the bend note in view coordinates (model mm, y up). */
  readonly noteAnchor: XY;
  /** Normal offset direction (unit vector in view coordinates, y up) away from the bend line. */
  readonly noteNormal: XY;
  /** Upright bend line angle in degrees in `(-90, 90]`. */
  readonly noteAngleDeg: number;
}

export interface FlatPatternProjectionResult {
  readonly id: string;
  readonly ref: FlatPatternRef;
  readonly rotationDeg: FlatPatternRotationDeg;
  readonly flat: FlatPattern;
  /** Transformed flat pattern normalized to `[0, 0]..[widthMM, heightMM]`. */
  readonly transformedFlat: FlatPattern;
  /** Exact flat bounding extents after rotation (`widthMM = max[0] - min[0]`, `heightMM = max[1] - min[1]`). */
  readonly widthMM: number;
  readonly heightMM: number;
  /** Exact analytic `BrepProjection` (zero polyline approximations for lines, arcs, and full circles). */
  readonly projection: BrepProjection;
  /** Exact clipped ISO 128 bend lines & formatted bend notes. */
  readonly bendLines: readonly ResolvedFlatBendLine[];
}

export type ResolvedFlatPatternSource =
  | {
      readonly ok: true;
      readonly spec: DrawingFlatPatternView;
      readonly bodyKey: string;
      readonly flat: FlatPattern;
      readonly projected: FlatPatternProjectionResult;
    }
  | {
      readonly ok: false;
      readonly spec: DrawingFlatPatternView;
      readonly code: FlatPatternRefusalCode;
      readonly message: string;
    };

export interface SheetFlatPatternInput {
  readonly spec: DrawingFlatPatternView;
  readonly resolved: ResolvedFlatPatternSource;
}

export interface SheetFlatPatternMissing {
  readonly id: string;
  readonly why: 'not-a-sheet' | 'body-not-found' | 'room';
  readonly code: FlatPatternRefusalCode | 'NO_ROOM';
  readonly message: string;
}

// ---------------------------------------------------------------------------
// 1. Validation & Settings Reader
// ---------------------------------------------------------------------------

const xyOk = (p: unknown): p is XY => Array.isArray(p) && p.length === 2 && p.every(finite);

/** Validate a single `DrawingFlatPatternView` specification. */
export function flatPatternViewOk(raw: unknown): raw is DrawingFlatPatternView {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const v = raw as Record<string, unknown>;
  if (typeof v.id !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(v.id) || FORBIDDEN_IDS.has(v.id)) return false;
  if (v.bodyKey !== undefined && (typeof v.bodyKey !== 'string' || !v.bodyKey.trim() || FORBIDDEN_IDS.has(v.bodyKey))) return false;
  if (v.scale !== undefined && (!finite(v.scale) || v.scale <= 0 || v.scale > 1000)) return false;
  if (v.rotationDeg !== undefined && (typeof v.rotationDeg !== 'number' || !VALID_ROTATIONS.has(v.rotationDeg))) return false;
  if (v.at !== undefined && !xyOk(v.at)) return false;
  if (v.fixedFace !== undefined && (typeof v.fixedFace !== 'string' || !v.fixedFace.trim())) return false;
  if (v.showBendLines !== undefined && typeof v.showBendLines !== 'boolean') return false;
  if (v.showBendNotes !== undefined && typeof v.showBendNotes !== 'boolean') return false;
  if (v.showCenterMarks !== undefined && typeof v.showCenterMarks !== 'boolean') return false;
  if (v.includeBendTable !== undefined && typeof v.includeBendTable !== 'boolean') return false;
  if (v.label !== undefined && (typeof v.label !== 'string' || !v.label.trim() || v.label.length > 80 || /[\r\n\t]/.test(v.label))) return false;
  return true;
}

/** Read & sanitize persisted `flatPatterns` from `doc.drawing`. */
export function readFlatPatternViews(raw: unknown): DrawingFlatPatternView[] | null {
  if (!Array.isArray(raw)) return null;
  const out: DrawingFlatPatternView[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!flatPatternViewOk(item) || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push({
      id: item.id,
      ...(item.bodyKey !== undefined ? { bodyKey: item.bodyKey.trim() } : {}),
      ...(item.scale !== undefined ? { scale: item.scale } : {}),
      ...(item.rotationDeg !== undefined ? { rotationDeg: item.rotationDeg } : {}),
      ...(item.at !== undefined ? { at: [item.at[0], item.at[1]] as XY } : {}),
      ...(item.fixedFace !== undefined ? { fixedFace: item.fixedFace.trim() } : {}),
      ...(item.showBendLines !== undefined ? { showBendLines: item.showBendLines } : {}),
      ...(item.showBendNotes !== undefined ? { showBendNotes: item.showBendNotes } : {}),
      ...(item.showCenterMarks !== undefined ? { showCenterMarks: item.showCenterMarks } : {}),
      ...(item.includeBendTable !== undefined ? { includeBendTable: item.includeBendTable } : {}),
      ...(item.label !== undefined ? { label: item.label.trim() } : {}),
    });
  }
  return out.length ? out : null;
}

// ---------------------------------------------------------------------------
// 2. Exact 0° / 90° / 180° / 270° Isometry & Coordinate Normalization
// ---------------------------------------------------------------------------

/** Exact zero-drift 90° CCW rotation of a 2D point normalized into `[0, 0]..[rotW, rotH]`. */
export function rotateFlatPoint(
  p: readonly [number, number],
  box: { readonly min: XY; readonly max: XY },
  rotationDeg: FlatPatternRotationDeg,
): XY {
  const [x0, y0] = box.min;
  const [x1, y1] = box.max;
  switch (rotationDeg) {
    case 0:
      return [p[0] - x0, p[1] - y0];
    case 90:
      return [y1 - p[1], p[0] - x0];
    case 180:
      return [x1 - p[0], y1 - p[1]];
    case 270:
      return [p[1] - y0, x1 - p[0]];
  }
}

/** Inverse mapping from rotated view coordinates back into original flat-pattern coordinates. */
export function unrotateFlatPoint(
  q: readonly [number, number],
  box: { readonly min: XY; readonly max: XY },
  rotationDeg: FlatPatternRotationDeg,
): XY {
  const [x0, y0] = box.min;
  const [x1, y1] = box.max;
  switch (rotationDeg) {
    case 0:
      return [q[0] + x0, q[1] + y0];
    case 90:
      return [q[1] + x0, y1 - q[0]];
    case 180:
      return [x1 - q[0], y1 - q[1]];
    case 270:
      return [x1 - q[1], q[0] + y0];
  }
}

/** Transform a single `FlatSegment` by exact 0°/90°/180°/270° rotation (preserves exact radii & CCW/CW orientation). */
export function rotateFlatSegment(
  seg: FlatSegment,
  box: { readonly min: XY; readonly max: XY },
  rotationDeg: FlatPatternRotationDeg,
): FlatSegment {
  if (seg.kind === 'line') {
    return {
      kind: 'line',
      a: rotateFlatPoint(seg.a, box, rotationDeg),
      b: rotateFlatPoint(seg.b, box, rotationDeg),
    };
  }
  if (seg.kind === 'arc') {
    return {
      kind: 'arc',
      center: rotateFlatPoint(seg.center, box, rotationDeg),
      radius: seg.radius,
      start: rotateFlatPoint(seg.start, box, rotationDeg),
      end: rotateFlatPoint(seg.end, box, rotationDeg),
      ccw: seg.ccw,
    };
  }
  return {
    kind: 'spline',
    degree: seg.degree,
    knots: [...seg.knots],
    control: seg.control.map(pt => rotateFlatPoint(pt, box, rotationDeg)),
    weights: [...seg.weights],
  };
}

/** Apply exact 0°/90°/180°/270° rotation to an entire `FlatPattern`, normalizing its bounding box to `[0, 0]..[W, H]`. */
export function transformFlatPattern(
  flat: FlatPattern,
  rotationDeg: FlatPatternRotationDeg = 0,
): FlatPattern {
  const { box } = flat;
  const origW = box.max[0] - box.min[0];
  const origH = box.max[1] - box.min[1];
  const rotW = rotationDeg === 90 || rotationDeg === 270 ? origH : origW;
  const rotH = rotationDeg === 90 || rotationDeg === 270 ? origW : origH;

  const loops: FlatLoop[] = flat.loops.map(lp => ({
    outer: lp.outer,
    area: lp.area,
    segments: lp.segments.map(seg => rotateFlatSegment(seg, box, rotationDeg)),
  }));

  const bends: FlatBend[] = flat.bends.map(b => ({
    ...b,
    centre: [
      rotateFlatPoint(b.centre[0], box, rotationDeg),
      rotateFlatPoint(b.centre[1], box, rotationDeg),
    ] as const,
    tangents: [
      [
        rotateFlatPoint(b.tangents[0][0], box, rotationDeg),
        rotateFlatPoint(b.tangents[0][1], box, rotationDeg),
      ] as const,
      [
        rotateFlatPoint(b.tangents[1][0], box, rotationDeg),
        rotateFlatPoint(b.tangents[1][1], box, rotationDeg),
      ] as const,
    ] as const,
    ...(b.arc
      ? {
          arc: {
            center: rotateFlatPoint(b.arc.center, box, rotationDeg),
            radius: b.arc.radius,
            start: rotateFlatPoint(b.arc.start, box, rotationDeg),
            end: rotateFlatPoint(b.arc.end, box, rotationDeg),
            ccw: b.arc.ccw,
          },
        }
      : {}),
  }));

  return {
    ...flat,
    loops,
    bends,
    box: { min: [0, 0], max: [rotW, rotH] },
  };
}

// ---------------------------------------------------------------------------
// 3. Exact Rational B-Spline Evaluation & Arc Parameterization Helpers
// ---------------------------------------------------------------------------

function evalNurbs2D(seg: Extract<FlatSegment, { kind: 'spline' }>, t: number): XY {
  const p = seg.degree;
  const U = seg.knots;
  const P = seg.control;
  const W = seg.weights;
  const n = P.length - 1;
  if (n < 0) return [0, 0];
  if (t <= U[p]) return [P[0][0], P[0][1]];
  if (t >= U[n + 1]) return [P[n][0], P[n][1]];

  let span = p;
  let lo = p;
  let hi = n + 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (t < U[mid]) hi = mid - 1;
    else if (t >= U[mid + 1]) lo = mid + 1;
    else { span = mid; break; }
  }

  const N = new Float64Array(p + 1);
  const left = new Float64Array(p + 1);
  const right = new Float64Array(p + 1);
  N[0] = 1;
  for (let j = 1; j <= p; j++) {
    left[j] = t - U[span + 1 - j];
    right[j] = U[span + j] - t;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const denom = right[r + 1] + left[j - r];
      const temp = denom > 0 ? N[r] / denom : 0;
      N[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    N[j] = saved;
  }

  let x = 0;
  let y = 0;
  let wSum = 0;
  for (let j = 0; j <= p; j++) {
    const idx = span - p + j;
    const w = (W[idx] ?? 1) * N[j];
    x += P[idx][0] * w;
    y += P[idx][1] * w;
    wSum += w;
  }
  return wSum > 0 ? [x / wSum, y / wSum] : [P[0][0], P[0][1]];
}

function sampleSpline2D(seg: Extract<FlatSegment, { kind: 'spline' }>, steps = 32): XY[] {
  if (seg.control.length < 2) return seg.control.map(pt => [pt[0], pt[1]] as XY);
  const t0 = seg.knots[seg.degree];
  const t1 = seg.knots[seg.control.length];
  if (!finite(t0) || !finite(t1) || t1 <= t0) {
    return seg.control.map(pt => [pt[0], pt[1]] as XY);
  }
  const pts: XY[] = [];
  for (let i = 0; i <= steps; i++) {
    pts.push(evalNurbs2D(seg, t0 + ((t1 - t0) * i) / steps));
  }
  return pts;
}

/** Normalize an angle into `[0, 2π)`. */
function wrapAngle(a: number): number {
  let r = a % TAU;
  if (r < 0) r += TAU;
  return r;
}

/** Exact CCW sweep from `a0` to `a1` in `(0, 2π]`. */
function ccwSweep(a0: number, a1: number): number {
  let d = wrapAngle(a1 - a0);
  if (d <= 1e-9) d = TAU;
  return d;
}

/** Compute exact CCW `[t0, t1]` (`t1 > t0`, `u=[r,0], v=[0,r]`) representing a `FlatSegment` arc. */
function arcCcwInterval(seg: Extract<FlatSegment, { kind: 'arc' }>): { t0: number; t1: number; fullCircle: boolean } {
  const aStart = Math.atan2(seg.start[1] - seg.center[1], seg.start[0] - seg.center[0]);
  const aEnd = Math.atan2(seg.end[1] - seg.center[1], seg.end[0] - seg.center[0]);
  const sameEndpoints = Math.hypot(seg.start[0] - seg.end[0], seg.start[1] - seg.end[1]) <= 1e-6 * Math.max(1, seg.radius);
  if (sameEndpoints) {
    return { t0: 0, t1: TAU, fullCircle: true };
  }
  if (seg.ccw) {
    const sweep = ccwSweep(aStart, aEnd);
    return { t0: aStart, t1: aStart + sweep, fullCircle: sweep >= TAU - 1e-6 };
  }
  // CW from start -> end equals CCW from end -> start (exact same geometric curve with u x v > 0!)
  const sweep = ccwSweep(aEnd, aStart);
  return { t0: aEnd, t1: aEnd + sweep, fullCircle: sweep >= TAU - 1e-6 };
}

/** Detect whether a `FlatLoop` is a pure full circular loop (1 circle or N contiguous arcs sharing center & radius). */
function detectFullCircleLoop(loop: FlatLoop): { center: XY; radius: number } | null {
  if (loop.segments.length === 0) return null;
  if (!loop.segments.every(s => s.kind === 'arc')) return null;
  const arcs = loop.segments as readonly Extract<FlatSegment, { kind: 'arc' }>[];
  const refCenter = arcs[0].center;
  const refRadius = arcs[0].radius;
  const refCcw = arcs[0].ccw;
  if (!(refRadius > EPS)) return null;
  const tol = 1e-5 * Math.max(1, refRadius);
  let totalSweep = 0;
  for (let i = 0; i < arcs.length; i++) {
    const a = arcs[i];
    if (a.ccw !== refCcw) return null;
    if (Math.hypot(a.center[0] - refCenter[0], a.center[1] - refCenter[1]) > tol) return null;
    if (Math.abs(a.radius - refRadius) > tol) return null;
    const next = arcs[(i + 1) % arcs.length];
    if (Math.hypot(a.end[0] - next.start[0], a.end[1] - next.start[1]) > tol) return null;
    const { t0, t1 } = arcCcwInterval(a);
    totalSweep += t1 - t0;
  }
  if (Math.abs(totalSweep - TAU) > 1e-3) return null;
  return { center: [refCenter[0], refCenter[1]], radius: refRadius };
}

/** Check whether angle `theta` lies inside `[t0, t1]` (`t1 > t0`). */
function angleInInterval(theta: number, t0: number, t1: number, tol = 1e-7): boolean {
  const sweep = t1 - t0;
  if (sweep >= TAU - tol) return true;
  const delta = wrapAngle(theta - t0);
  return delta <= sweep + tol || delta >= TAU - tol;
}

// ---------------------------------------------------------------------------
// 4. Exact Analytic Bend-Line Clipping Against Flat Outer Boundary & Holes
// ---------------------------------------------------------------------------

/** Signed point-in-loop test using exact ray-casting against line/arc/spline loop segments. */
function pointInFlatLoop(pt: XY, loop: FlatLoop): { inside: boolean; onBoundary: boolean } {
  const [px, py] = pt;
  let crossings = 0;
  const yRay = py;

  for (const seg of loop.segments) {
    if (seg.kind === 'line') {
      const [ax, ay] = seg.a;
      const [bx, by] = seg.b;
      // Boundary proximity check
      const dx = bx - ax;
      const dy = by - ay;
      const lenSq = dx * dx + dy * dy;
      if (lenSq > EPS * EPS) {
        const tProj = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
        const dist = Math.hypot(px - (ax + tProj * dx), py - (ay + tProj * dy));
        if (dist <= LOOP_TOL) return { inside: true, onBoundary: true };
      }
      // Half-open ray crossing to +X
      if ((ay <= yRay && by > yRay) || (by <= yRay && ay > yRay)) {
        const xCross = ax + ((yRay - ay) / (by - ay)) * dx;
        if (xCross > px) crossings++;
      }
      continue;
    }

    if (seg.kind === 'arc') {
      const { center: [cx, cy], radius: r } = seg;
      const { t0, t1 } = arcCcwInterval(seg);
      const distToCenter = Math.hypot(px - cx, py - cy);
      if (Math.abs(distToCenter - r) <= LOOP_TOL) {
        const ang = Math.atan2(py - cy, px - cx);
        if (angleInInterval(ang, t0, t1, 1e-5)) return { inside: true, onBoundary: true };
      }
      // Exact analytic ray y = yRay intersection with circle (x - cx)^2 + (y - cy)^2 = r^2
      const dy = yRay - cy;
      if (Math.abs(dy) < r - 1e-12) {
        const dx = Math.sqrt(Math.max(0, r * r - dy * dy));
        for (const sx of [-dx, dx]) {
          const ix = cx + sx;
          if (ix <= px) continue;
          const ang = Math.atan2(dy, sx);
          // Skip exact vertical tangency; use half-open angular endpoints to avoid double-counting shared vertices
          if (!angleInInterval(ang, t0, t1, 1e-9)) continue;
          // Exclude the lower/higher endpoint consistently with half-open rule: check arc's start/end y
          const aStartPt: XY = [cx + r * Math.cos(t0), cy + r * Math.sin(t0)];
          const aEndPt: XY = [cx + r * Math.cos(t1), cy + r * Math.sin(t1)];
          if (Math.hypot(ix - aStartPt[0], yRay - aStartPt[1]) <= 1e-7) {
            // Crossing at start vertex: only count if arc goes strictly upward from t0 (cos(t0) > 0)
            if (Math.cos(t0) <= 0) continue;
          } else if (Math.hypot(ix - aEndPt[0], yRay - aEndPt[1]) <= 1e-7) {
            // Crossing at end vertex: only count if arc arrives strictly from above (cos(t1) < 0)
            if (Math.cos(t1) >= 0) continue;
          }
          crossings++;
        }
      }
      continue;
    }

    // Spline segment: dense polyline test
    const pts = sampleSpline2D(seg, 32);
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[i + 1];
      const dx = bx - ax;
      const dy = by - ay;
      const lenSq = dx * dx + dy * dy;
      if (lenSq > EPS * EPS) {
        const tProj = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
        if (Math.hypot(px - (ax + tProj * dx), py - (ay + tProj * dy)) <= LOOP_TOL) {
          return { inside: true, onBoundary: true };
        }
      }
      if ((ay <= yRay && by > yRay) || (by <= yRay && ay > yRay)) {
        const xCross = ax + ((yRay - ay) / (by - ay)) * dx;
        if (xCross > px) crossings++;
      }
    }
  }

  return { inside: (crossings & 1) === 1, onBoundary: false };
}

/** Test whether a point lies inside the sheet metal material (inside outer loop and outside all holes). */
function pointInFlatMaterial(pt: XY, flat: FlatPattern): boolean {
  const outerLoops = flat.loops.filter(l => l.outer);
  const holeLoops = flat.loops.filter(l => !l.outer);
  if (!outerLoops.length) return true;
  let inOuter = false;
  for (const ol of outerLoops) {
    const test = pointInFlatLoop(pt, ol);
    if (test.inside || test.onBoundary) {
      inOuter = true;
      break;
    }
  }
  if (!inOuter) return false;
  for (const hl of holeLoops) {
    const test = pointInFlatLoop(pt, hl);
    if (test.inside && !test.onBoundary) return false;
  }
  return true;
}

/** Collect exact parameter intersections `t ∈ [0, 1]` of segment `A -> B` with a single `FlatSegment`. */
function intersectSegmentWithFlatSegment(a: XY, b: XY, seg: FlatSegment, outT: number[]): void {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (!(lenSq > EPS * EPS)) return;

  if (seg.kind === 'line') {
    const [cx, cy] = seg.a;
    const [ex, ey] = seg.b;
    const sx = ex - cx;
    const sy = ey - cy;
    const denom = dx * sy - dy * sx;
    if (Math.abs(denom) <= 1e-12 * Math.sqrt(lenSq * Math.max(1, sx * sx + sy * sy))) {
      // Collinear check: project segment endpoints onto A -> B
      const distLine = Math.abs((cx - a[0]) * dy - (cy - a[1]) * dx) / Math.sqrt(lenSq);
      if (distLine <= LOOP_TOL) {
        const tc = ((cx - a[0]) * dx + (cy - a[1]) * dy) / lenSq;
        const te = ((ex - a[0]) * dx + (ey - a[1]) * dy) / lenSq;
        if (tc >= -1e-7 && tc <= 1 + 1e-7) outT.push(Math.max(0, Math.min(1, tc)));
        if (te >= -1e-7 && te <= 1 + 1e-7) outT.push(Math.max(0, Math.min(1, te)));
      }
      return;
    }
    const qpx = cx - a[0];
    const qpy = cy - a[1];
    const t = (qpx * sy - qpy * sx) / denom;
    const u = (qpx * dy - qpy * dx) / denom;
    if (t >= -1e-7 && t <= 1 + 1e-7 && u >= -1e-7 && u <= 1 + 1e-7) {
      outT.push(Math.max(0, Math.min(1, t)));
    }
    return;
  }

  if (seg.kind === 'arc') {
    const [cx, cy] = seg.center;
    const r = seg.radius;
    const { t0, t1 } = arcCcwInterval(seg);
    const fx = a[0] - cx;
    const fy = a[1] - cy;
    const A = lenSq;
    const B = 2 * (fx * dx + fy * dy);
    const C = fx * fx + fy * fy - r * r;
    const disc = B * B - 4 * A * C;
    if (disc < -1e-10 * A) return;
    const sqrtDisc = Math.sqrt(Math.max(0, disc));
    const roots = sqrtDisc <= 1e-12 ? [-B / (2 * A)] : [(-B - sqrtDisc) / (2 * A), (-B + sqrtDisc) / (2 * A)];
    for (const t of roots) {
      if (t < -1e-7 || t > 1 + 1e-7) continue;
      const tc = Math.max(0, Math.min(1, t));
      const ix = a[0] + tc * dx;
      const iy = a[1] + tc * dy;
      const ang = Math.atan2(iy - cy, ix - cx);
      if (angleInInterval(ang, t0, t1, 1e-5)) outT.push(tc);
    }
    return;
  }

  // Spline: intersect against dense chords
  const pts = sampleSpline2D(seg, 32);
  for (let i = 0; i + 1 < pts.length; i++) {
    intersectSegmentWithFlatSegment(a, b, { kind: 'line', a: pts[i], b: pts[i + 1] }, outT);
  }
}

/**
 * Analytically clip a bend centerline segment `[a, b]` against the flat pattern's outer boundary and
 * internal cutouts/holes, returning exact sub-segments inside the sheet metal material (#3859).
 */
export function clipBendLineToFlatPattern(
  a: XY,
  b: XY,
  flat: FlatPattern,
): readonly (readonly [XY, XY])[] {
  const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!(segLen > 1e-6)) return [];

  const ts: number[] = [0, 1];
  for (const lp of flat.loops) {
    for (const seg of lp.segments) {
      intersectSegmentWithFlatSegment(a, b, seg, ts);
    }
  }
  ts.sort((x, y) => x - y);

  // Deduplicate breakpoints within 1e-6 of segment length
  const uniqueT: number[] = [];
  for (const t of ts) {
    if (!uniqueT.length || t - uniqueT[uniqueT.length - 1] > 1e-7) {
      uniqueT.push(t);
    }
  }

  const keptIntervals: [number, number][] = [];
  for (let i = 0; i + 1 < uniqueT.length; i++) {
    const t0 = uniqueT[i];
    const t1 = uniqueT[i + 1];
    if ((t1 - t0) * segLen <= 1e-5) continue;
    const tm = 0.5 * (t0 + t1);
    const mid: XY = [a[0] + tm * (b[0] - a[0]), a[1] + tm * (b[1] - a[1])];
    if (pointInFlatMaterial(mid, flat)) {
      if (keptIntervals.length && Math.abs(keptIntervals[keptIntervals.length - 1][1] - t0) <= 1e-6) {
        keptIntervals[keptIntervals.length - 1][1] = t1;
      } else {
        keptIntervals.push([t0, t1]);
      }
    }
  }

  return keptIntervals.map(([t0, t1]): readonly [XY, XY] => [
    [a[0] + t0 * (b[0] - a[0]), a[1] + t0 * (b[1] - a[1])],
    [a[0] + t1 * (b[0] - a[0]), a[1] + t1 * (b[1] - a[1])],
  ]);
}

// ---------------------------------------------------------------------------
// 5. Bend Note Formatting & Exact FlatPattern -> BrepProjection Synthesis
// ---------------------------------------------------------------------------

/** Format a concise ISO shop bend note (e.g. `UP 90° R2.0`, `DOWN 45.5° R1.5`). */
export function formatBendNote(bend: Pick<FlatBend, 'direction' | 'angle' | 'radius'>): string {
  const dir = bend.direction === 'up' ? 'UP' : 'DOWN';
  const roundedAngle = Math.round(bend.angle * 10) / 10;
  const angleStr = Number.isInteger(roundedAngle) ? String(roundedAngle) : roundedAngle.toFixed(1);
  const roundedR = Math.round(bend.radius * 100) / 100;
  const radiusStr = Math.abs(roundedR * 10 - Math.round(roundedR * 10)) < 1e-6
    ? roundedR.toFixed(1)
    : roundedR.toFixed(2);
  return `${dir} ${angleStr}° R${radiusStr}`;
}

function updateMinMax(min: [number, number], max: [number, number], p: readonly [number, number]): void {
  if (p[0] < min[0]) min[0] = p[0];
  if (p[0] > max[0]) max[0] = p[0];
  if (p[1] < min[1]) min[1] = p[1];
  if (p[1] > max[1]) max[1] = p[1];
}

function updateArcMinMax(
  min: [number, number],
  max: [number, number],
  center: XY,
  radius: number,
  t0: number,
  t1: number,
): void {
  updateMinMax(min, max, [center[0] + radius * Math.cos(t0), center[1] + radius * Math.sin(t0)]);
  updateMinMax(min, max, [center[0] + radius * Math.cos(t1), center[1] + radius * Math.sin(t1)]);
  for (const cardinal of [0, Math.PI / 2, Math.PI, 1.5 * Math.PI]) {
    if (angleInInterval(cardinal, t0, t1, 1e-9)) {
      updateMinMax(min, max, [center[0] + radius * Math.cos(cardinal), center[1] + radius * Math.sin(cardinal)]);
    }
  }
}

/**
 * Convert a `FlatPattern` into an exact analytic `BrepProjection` (zero polyline approximations for
 * lines, arcs, and full circular holes) plus clipped ISO 128 bend lines & bend notes (#3859).
 */
export function flatPatternToProjection(
  flat: FlatPattern,
  options: { readonly id?: string; readonly rotationDeg?: FlatPatternRotationDeg } = {},
): FlatPatternProjectionResult {
  const id = options.id ?? 'FP1';
  const rotationDeg: FlatPatternRotationDeg = options.rotationDeg ?? 0;
  const transformed = transformFlatPattern(flat, rotationDeg);

  const edges: ProjectedEdge[] = [];
  const min: [number, number] = [Infinity, Infinity];
  const max: [number, number] = [-Infinity, -Infinity];

  let outerIdx = 0;
  let holeIdx = 0;

  for (const loop of transformed.loops) {
    const loopTag = loop.outer ? `outer.${outerIdx++}` : `hole.${holeIdx++}`;
    const fullCircle = detectFullCircleLoop(loop);
    if (fullCircle) {
      const { center, radius } = fullCircle;
      const curve: ProjectedCurve = {
        kind: 'arc',
        center: [center[0], center[1]],
        u: [radius, 0],
        v: [0, radius],
        t0: 0,
        t1: TAU,
      };
      updateArcMinMax(min, max, center, radius, 0, TAU);
      edges.push({
        name: `flat.${loopTag}`,
        kind: 'circle',
        ends: null,
        pieces: [{ curve, visible: true }],
        circle: {
          center: [center[0], center[1], 0],
          radius,
          normal: [0, 0, 1],
          full: true,
          sweep: TAU,
        },
      });
      continue;
    }

    for (let sIdx = 0; sIdx < loop.segments.length; sIdx++) {
      const seg = loop.segments[sIdx];
      const name = `flat.${loopTag}.${sIdx}`;
      if (seg.kind === 'line') {
        const curve: ProjectedCurve = { kind: 'line', a: [seg.a[0], seg.a[1]], b: [seg.b[0], seg.b[1]] };
        updateMinMax(min, max, seg.a);
        updateMinMax(min, max, seg.b);
        edges.push({
          name,
          kind: 'line',
          pieces: [{ curve, visible: true }],
          ends: [
            [seg.a[0], seg.a[1], 0],
            [seg.b[0], seg.b[1], 0],
          ],
          circle: null,
        });
      } else if (seg.kind === 'arc') {
        const { t0, t1, fullCircle: isFull } = arcCcwInterval(seg);
        const r = seg.radius;
        const curve: ProjectedCurve = {
          kind: 'arc',
          center: [seg.center[0], seg.center[1]],
          u: [r, 0],
          v: [0, r],
          t0,
          t1,
        };
        updateArcMinMax(min, max, seg.center, r, t0, t1);
        edges.push({
          name,
          kind: 'circle',
          pieces: [{ curve, visible: true }],
          ends: isFull
            ? null
            : [
                [seg.start[0], seg.start[1], 0],
                [seg.end[0], seg.end[1], 0],
              ],
          circle: {
            center: [seg.center[0], seg.center[1], 0],
            radius: r,
            normal: [0, 0, 1],
            full: isFull,
            sweep: Math.abs(t1 - t0),
          },
        });
      } else {
        const pts = sampleSpline2D(seg, 32);
        if (pts.length >= 2) {
          for (const pt of pts) updateMinMax(min, max, pt);
          const first = pts[0];
          const last = pts[pts.length - 1];
          edges.push({
            name,
            kind: 'curve',
            pieces: [{ curve: { kind: 'polyline', points: pts }, visible: true }],
            ends: [
              [first[0], first[1], 0],
              [last[0], last[1], 0],
            ],
            circle: null,
          });
        }
      }
    }
  }

  // Fallback to transformed.box if loop list was degenerate
  if (!Number.isFinite(min[0])) {
    min[0] = transformed.box.min[0];
    min[1] = transformed.box.min[1];
    max[0] = transformed.box.max[0];
    max[1] = transformed.box.max[1];
  }

  // Clip every bend line cleanly to the flat outer boundary and around cutouts/holes
  const bendLines: ResolvedFlatBendLine[] = transformed.bends.map((bend, index) => {
    const isoLineType: '04' | '05' = bend.direction === 'up' ? '04' : '05';
    const pen: 'center' | 'phantom' = bend.direction === 'up' ? 'center' : 'phantom';
    const clipped = bend.arc
      ? []
      : clipBendLineToFlatPattern(bend.centre[0], bend.centre[1], transformed);
    const segments = clipped.length > 0
      ? clipped
      : bend.arc
        ? []
        : [[bend.centre[0], bend.centre[1]] as const];

    // Pick longest clipped segment (or curved arc midpoint) for readable note anchor
    let anchor: XY = [
      0.5 * (bend.centre[0][0] + bend.centre[1][0]),
      0.5 * (bend.centre[0][1] + bend.centre[1][1]),
    ];
    let dirX = bend.centre[1][0] - bend.centre[0][0];
    let dirY = bend.centre[1][1] - bend.centre[0][1];

    if (segments.length > 0) {
      let bestSeg = segments[0];
      let bestLen = -1;
      for (const seg of segments) {
        const l = Math.hypot(seg[1][0] - seg[0][0], seg[1][1] - seg[0][1]);
        if (l > bestLen) {
          bestLen = l;
          bestSeg = seg;
        }
      }
      anchor = [0.5 * (bestSeg[0][0] + bestSeg[1][0]), 0.5 * (bestSeg[0][1] + bestSeg[1][1])];
      dirX = bestSeg[1][0] - bestSeg[0][0];
      dirY = bestSeg[1][1] - bestSeg[0][1];
    } else if (bend.arc) {
      const { t0, t1 } = arcCcwInterval({ kind: 'arc', ...bend.arc });
      const tm = 0.5 * (t0 + t1);
      anchor = [
        bend.arc.center[0] + bend.arc.radius * Math.cos(tm),
        bend.arc.center[1] + bend.arc.radius * Math.sin(tm),
      ];
      dirX = -Math.sin(tm);
      dirY = Math.cos(tm);
    }

    const dirLen = Math.hypot(dirX, dirY) || 1;
    let ux = dirX / dirLen;
    let uy = dirY / dirLen;
    // Keep text upright in (-90°, +90°]
    let angleDeg = (Math.atan2(uy, ux) * 180) / Math.PI;
    if (angleDeg <= -90) {
      angleDeg += 180;
      ux = -ux;
      uy = -uy;
    } else if (angleDeg > 90) {
      angleDeg -= 180;
      ux = -ux;
      uy = -uy;
    }
    const noteNormal: XY = [-uy, ux];

    return {
      index,
      name: bend.name,
      direction: bend.direction,
      isoLineType,
      pen,
      angleDeg: bend.angle,
      includedAngleDeg: bend.includedAngle,
      innerRadiusMM: bend.radius,
      kFactor: bend.kFactor,
      allowanceMM: bend.allowance,
      segments,
      ...(bend.arc ? { arc: bend.arc } : {}),
      noteText: formatBendNote(bend),
      noteAnchor: anchor,
      noteNormal,
      noteAngleDeg: Math.round(angleDeg * 1000) / 1000,
    };
  });

  const projection: BrepProjection = {
    toward: [0, 0, 1],
    right: [1, 0, 0],
    up: [0, 1, 0],
    edges,
    min: [min[0], min[1]],
    max: [max[0], max[1]],
  };

  return {
    id,
    ref: `flat_pattern:${id}`,
    rotationDeg,
    flat,
    transformedFlat: transformed,
    widthMM: max[0] - min[0],
    heightMM: max[1] - min[1],
    projection,
    bendLines,
  };
}

// ---------------------------------------------------------------------------
// 6. Document Resolution & Non-Sheet Structured Refusal
// ---------------------------------------------------------------------------

/**
 * Resolve a `DrawingFlatPatternView` against `doc`: extracts the live parametric `FlatPattern`
 * from the evaluated sheet-metal body (re-evaluating with `fixedFace` if overridden) and returns
 * either the exact projected flat pattern or a structured refusal for non-sheet / missing bodies (#3859).
 */
export function resolveFlatPatternForDoc(
  doc: StudioDoc,
  spec: DrawingFlatPatternView,
  evaluatedBodies?: readonly BodyResult[],
): ResolvedFlatPatternSource {
  if (!flatPatternViewOk(spec)) {
    return {
      ok: false,
      spec,
      code: 'INVALID_FLAT_PATTERN',
      message: `[INVALID_FLAT_PATTERN] Flat pattern view "${String((spec as { id?: unknown })?.id)}" has invalid options.`,
    };
  }

  let bodies: readonly BodyResult[];
  if (evaluatedBodies) {
    bodies = evaluatedBodies;
  } else {
    const ev = evaluatePart(doc, 0);
    if (!ev.ok) {
      return {
        ok: false,
        spec,
        code: 'INVALID_FLAT_PATTERN',
        message: `[INVALID_FLAT_PATTERN] Could not evaluate document for flat pattern "${spec.id}": ${ev.error}`,
      };
    }
    bodies = ev.bodies;
  }

  if (!bodies.length) {
    return {
      ok: false,
      spec,
      code: 'BODY_NOT_FOUND',
      message: `[BODY_NOT_FOUND] Flat pattern view "${spec.id}" cannot be built: the document has no evaluated bodies.`,
    };
  }

  let target: BodyResult | undefined;
  if (spec.bodyKey !== undefined) {
    target = bodies.find(b => b.key === spec.bodyKey);
    if (!target) {
      return {
        ok: false,
        spec,
        code: 'BODY_NOT_FOUND',
        message: `[BODY_NOT_FOUND] Flat pattern view "${spec.id}" references body "${spec.bodyKey}", which was not found.`,
      };
    }
    if (!target.flat) {
      const detail = target.flatRefused ? ` (${target.flatRefused})` : '';
      return {
        ok: false,
        spec,
        code: 'NOT_A_SHEET',
        message: `[NOT_A_SHEET] Body "${spec.bodyKey}" is not a valid sheet-metal body with a flat pattern${detail}.`,
      };
    }
  } else {
    target = bodies.find(b => b.flat !== undefined);
    if (!target) {
      const firstRefused = bodies.find(b => b.flatRefused)?.flatRefused;
      const detail = firstRefused ? ` (${firstRefused})` : '';
      return {
        ok: false,
        spec,
        code: 'NOT_A_SHEET',
        message: `[NOT_A_SHEET] Flat pattern view "${spec.id}" requires a sheet-metal body; none found in document${detail}.`,
      };
    }
  }

  let flat = target.flat!;
  if (spec.fixedFace && spec.fixedFace !== flat.fixedFace) {
    const brepEntry = partBreps(doc).find(p => p.key === target!.key);
    if (!brepEntry) {
      return {
        ok: false,
        spec,
        code: 'BODY_NOT_FOUND',
        message: `[BODY_NOT_FOUND] Could not resolve B-Rep for body "${target.key}" to apply fixedFace "${spec.fixedFace}".`,
      };
    }
    try {
      flat = computeFlatPattern(brepEntry.brep, {
        thickness: flat.thickness,
        kFactor: flat.kFactor ?? flat.bends[0]?.kFactor ?? 0.5,
        fixedFace: spec.fixedFace,
      });
    } catch (err) {
      return {
        ok: false,
        spec,
        code: 'NOT_A_SHEET',
        message: `[NOT_A_SHEET] Failed to unfold body "${target.key}" with fixedFace "${spec.fixedFace}": ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  const projected = flatPatternToProjection(flat, {
    id: spec.id,
    rotationDeg: spec.rotationDeg ?? 0,
  });

  return {
    ok: true,
    spec,
    bodyKey: target.key,
    flat,
    projected,
  };
}
