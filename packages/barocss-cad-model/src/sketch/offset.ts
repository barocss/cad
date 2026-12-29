// Offsetting closed shapes and open sketch chains in 2D (`miter`, `round`, `bevel` corners; single or multi-instance;
// unidirectional or symmetric bidirectional) with self-intersection and collapse diagnostics.
import { ExtrudedProfileLimits } from '@barocss/cad';
import type { SketchOffsetCornerStyle, SketchOffsetSide } from '../doc/sketchTypes';
import type { SketchBezierSegment, SketchShape } from './types';
import {
  evaluateCubicBezier2D,
  evaluateCubicBezierDerivative2D,
  evaluateCubicBezierSecondDerivative2D,
  splitCubicBezierDeCasteljau,
} from './cubicBezierMath';
import { arcOf, type P2 } from './profile';
import { r6Signed as r6 } from '../util/round';

export type SketchOffsetErrorCode =
  | 'OFFSET_INVALID_INPUT'
  | 'OFFSET_INVALID_COUNT'
  | 'OFFSET_ZERO_DISTANCE'
  | 'OFFSET_UNSUPPORTED_CURVE'
  | 'OFFSET_RADIUS_TOO_SMALL'
  | 'OFFSET_COLLAPSE'
  | 'OFFSET_SELF_INTERSECTION';

export interface OffsetShapesOptions {
  /** Offset distance per step in mm (magnitude when `side` is given, or signed outward/+ left when omitted). */
  distance: number;
  /** Optional explicit direction; when omitted, sign of `distance` selects `'out'` (> 0) or `'in'` (< 0). */
  side?: SketchOffsetSide;
  /** Number of evenly spaced offset copies per side (whole number >= 1, default 1). */
  instances?: number;
  /** Corner join style for non-tangent corners (`'miter'` default, `'round'`, or `'bevel'`). */
  cornerStyle?: SketchOffsetCornerStyle;
  /** When true, generate `instances` copies on both sides (`+k * distance` and `-k * distance`). */
  symmetric?: boolean;
  /** Upper bound on offset copies per side (default 64). */
  maxInstances?: number;
}

export interface OffsetShapeInstanceMeta {
  side: SketchOffsetSide;
  instance: number;
  signedDistance: number;
}

export type OffsetShapesResult =
  | { ok: true; shapes: SketchShape[]; items: OffsetShapeInstanceMeta[] }
  | { ok: false; code: SketchOffsetErrorCode; error: string; instance?: number };

const DEFAULT_MAX_INSTANCES = 64;
const MIN_RADIUS_MM = ExtrudedProfileLimits.minimumRadiusMM;
const MIN_EDGE_MM = 1e-5;
const AREA_EPS = 1e-6;
const TWO_PI = 2 * Math.PI;
const EMPTY_MEET: P2[] = [];
const SIDE_OUT_ONLY: readonly SketchOffsetSide[] = ['out'];
const SIDE_IN_ONLY: readonly SketchOffsetSide[] = ['in'];
const SIDE_OUT_IN: readonly SketchOffsetSide[] = ['out', 'in'];
const SIDE_IN_OUT: readonly SketchOffsetSide[] = ['in', 'out'];

const ERR_OFFSET_DIST_SIMPLE = { error: 'Give the offset a distance (negative goes inside).' };
const ERR_OFFSET_CLOSE_SIMPLE = { error: 'Close the shape before offsetting.' };
const ERR_OFFSET_FINITE: OffsetShapesResult = { ok: false, code: 'OFFSET_INVALID_INPUT', error: 'Enter a finite Offset distance.' };
const ERR_OFFSET_SIDE: OffsetShapesResult = { ok: false, code: 'OFFSET_INVALID_INPUT', error: 'Offset direction must be "out" or "in".' };
const ERR_OFFSET_CORNER: OffsetShapesResult = { ok: false, code: 'OFFSET_INVALID_INPUT', error: 'Corner style must be "miter", "round", or "bevel".' };
const ERR_OFFSET_ZERO_SIDE: OffsetShapesResult = { ok: false, code: 'OFFSET_ZERO_DISTANCE', error: 'Enter an Offset distance greater than zero.' };
const ERR_OFFSET_ZERO_SIGNED: OffsetShapesResult = { ok: false, code: 'OFFSET_ZERO_DISTANCE', error: 'Give the offset a nonzero distance (negative goes inside).' };
const ERR_OFFSET_NEG_SIDE: OffsetShapesResult = { ok: false, code: 'OFFSET_INVALID_INPUT', error: 'Enter an Offset distance greater than zero.' };
const ERR_OFFSET_BEZIER: SingleResult = { ok: false, code: 'OFFSET_UNSUPPORTED_CURVE', error: 'A Bézier curve is not offset.' };
const ERR_OFFSET_EQUATION: SingleResult = { ok: false, code: 'OFFSET_UNSUPPORTED_CURVE', error: 'Equation curves are not offset directly; use Make curves first.' };
const ERR_OFFSET_TEXT: SingleResult = { ok: false, code: 'OFFSET_UNSUPPORTED_CURVE', error: 'Text outlines are not offset directly; use Explode text first.' };
const ERR_OFFSET_CIRCLE_COLLAPSE: SingleResult = { ok: false, code: 'OFFSET_COLLAPSE', error: 'Offset inward goes past the circle’s centre. Reduce Offset distance and try again.' };
const ERR_OFFSET_CIRCLE_SMALL: SingleResult = { ok: false, code: 'OFFSET_RADIUS_TOO_SMALL', error: 'Offset inward goes past the circle’s centre. Reduce Offset distance and try again.' };
const ERR_OFFSET_SLOT_COLLAPSE: SingleResult = { ok: false, code: 'OFFSET_COLLAPSE', error: 'Offset inward collapses the slot’s width. Reduce Offset distance and try again.' };
const ERR_OFFSET_SLOT_SMALL: SingleResult = { ok: false, code: 'OFFSET_RADIUS_TOO_SMALL', error: 'Offset inward collapses the slot’s width. Reduce Offset distance and try again.' };
const ERR_OFFSET_RECT_COLLAPSE: SingleResult = { ok: false, code: 'OFFSET_COLLAPSE', error: 'Offset inward collapses the rectangle. Reduce Offset distance and try again.' };
const ERR_OFFSET_ROUND_RECT_MIN: SingleResult = { ok: false, code: 'OFFSET_RADIUS_TOO_SMALL', error: `Round corner offset radius must be at least ${MIN_RADIUS_MM} mm.` };
const ERR_OFFSET_CLOSE_FIRST: SingleResult = { ok: false, code: 'OFFSET_INVALID_INPUT', error: 'Close the shape before offsetting.' };
const ERR_OFFSET_MIN_CLOSED: SingleResult = { ok: false, code: 'OFFSET_INVALID_INPUT', error: 'Close the shape with at least 3 points (or 2 arc points) before offsetting.' };
const ERR_OFFSET_MIN_OPEN: SingleResult = { ok: false, code: 'OFFSET_INVALID_INPUT', error: 'An open chain needs at least 2 points.' };
const ERR_OFFSET_NO_AREA: SingleResult = { ok: false, code: 'OFFSET_INVALID_INPUT', error: 'The outline does not enclose a clear area.' };
const ERR_OFFSET_ZERO_SEG: SingleResult = { ok: false, code: 'OFFSET_INVALID_INPUT', error: 'The outline has a zero-length segment that cannot be offset.' };
const ERR_OFFSET_ARC_NEG: SingleResult = { ok: false, code: 'OFFSET_RADIUS_TOO_SMALL', error: 'Offset distance is more than an arc’s radius: use a smaller one.' };
const ERR_OFFSET_ARC_MIN: SingleResult = { ok: false, code: 'OFFSET_RADIUS_TOO_SMALL', error: `Offset distance is more than an arc’s radius (leaves an arc radius below ${MIN_RADIUS_MM} mm): use a smaller one.` };
const ERR_OFFSET_CORNER_ARC_MIN: SingleResult = { ok: false, code: 'OFFSET_RADIUS_TOO_SMALL', error: `That offset leaves a round corner arc below ${MIN_RADIUS_MM} mm: use a smaller offset.` };
const ERR_OFFSET_PULL_APART: SingleResult = { ok: false, code: 'OFFSET_COLLAPSE', error: 'Offset segments pull apart or fail to intersect: use a smaller one.' };
const ERR_OFFSET_DEGEN_CORNER: SingleResult = { ok: false, code: 'OFFSET_COLLAPSE', error: 'That offset creates a degenerate corner: use a smaller one.' };
const ERR_OFFSET_SEG_FLIP: SingleResult = { ok: false, code: 'OFFSET_COLLAPSE', error: 'That offset turns a segment inside out or collapses it: use a smaller one.' };
const ERR_OFFSET_ARC_FLIP: SingleResult = { ok: false, code: 'OFFSET_COLLAPSE', error: 'That offset reverses or collapses an arc segment: use a smaller one.' };
const ERR_OFFSET_TOO_FEW: SingleResult = { ok: false, code: 'OFFSET_COLLAPSE', error: 'That offset leaves too few valid segments.' };
const ERR_OFFSET_SELF_INT: SingleResult = { ok: false, code: 'OFFSET_SELF_INTERSECTION', error: 'That offset causes the outline to self-intersect: use a smaller Offset distance.' };
const ERR_OFFSET_INSIDE_OUT: SingleResult = { ok: false, code: 'OFFSET_COLLAPSE', error: 'That offset turns the outline inside out: use a smaller one.' };

const clampAngleDelta = (start: number, end: number, ccw: boolean): number => {
  let d = end - start;
  if (ccw) {
    while (d <= 0) d += TWO_PI;
    while (d > TWO_PI) d -= TWO_PI;
  } else {
    while (d >= 0) d -= TWO_PI;
    while (d < -TWO_PI) d += TWO_PI;
  }
  return d;
};

/**
 * Offsets a single closed sketch shape by signed distance `d` mm (`> 0` outward) using miter corners.
 * Preserved for backwards-compatible single-shape callers (`offsetShape(s, d)`).
 */
export function offsetShape(s: SketchShape, d: number): { shape: SketchShape } | { error: string } {
  if (!Number.isFinite(d) || d === 0) return ERR_OFFSET_DIST_SIMPLE;
  if (s.kind === 'polygon' && !s.closed) return ERR_OFFSET_CLOSE_SIMPLE;
  const res = offsetSingleShape(s, d, 'miter', false, false);
  return res.ok ? { shape: res.shape } : { error: res.error };
}

/**
 * Generates one or multiple parametric offset copies from a closed loop or open chain (`miter` / `round` / `bevel`),
 * optionally mirrored across both sides (`symmetric: true`), failing cleanly with typed refusal codes on collapse or self-intersection.
 */
export function offsetShapes(s: SketchShape, options: OffsetShapesOptions): OffsetShapesResult {
  const { distance, side, cornerStyle = 'miter', symmetric = false, maxInstances = DEFAULT_MAX_INSTANCES } = options;
  if (!Number.isFinite(distance)) {
    return ERR_OFFSET_FINITE;
  }
  if (side !== undefined && side !== 'out' && side !== 'in') {
    return ERR_OFFSET_SIDE;
  }
  if (cornerStyle !== 'miter' && cornerStyle !== 'round' && cornerStyle !== 'bevel') {
    return ERR_OFFSET_CORNER;
  }
  if (distance === 0 || (side !== undefined && distance < 0)) {
    if (distance === 0) return side !== undefined ? ERR_OFFSET_ZERO_SIDE : ERR_OFFSET_ZERO_SIGNED;
    return ERR_OFFSET_NEG_SIDE;
  }
  const rawInstances = options.instances ?? 1;
  if (!Number.isFinite(rawInstances) || !Number.isInteger(rawInstances) || rawInstances < 1 || rawInstances > maxInstances) {
    return {
      ok: false,
      code: 'OFFSET_INVALID_COUNT',
      error: `Offset instances must be a whole number from 1 to ${maxInstances}.`,
    };
  }

  const primarySide: SketchOffsetSide = side ?? (distance > 0 ? 'out' : 'in');
  const primarySign = primarySide === 'out' ? 1 : -1;
  const step = Math.abs(distance);
  const sideQueue: readonly SketchOffsetSide[] = symmetric
    ? (primarySide === 'out' ? SIDE_OUT_IN : SIDE_IN_OUT)
    : (primarySide === 'out' ? SIDE_OUT_ONLY : SIDE_IN_ONLY);

  const shapes: SketchShape[] = [];
  const items: OffsetShapeInstanceMeta[] = [];

  for (const currentSide of sideQueue) {
    const sign = currentSide === primarySide ? primarySign : -primarySign;
    for (let k = 1; k <= rawInstances; k++) {
      const signedDist = sign * step * k;
      const single = offsetSingleShape(s, signedDist, cornerStyle, true, true);
      if (!single.ok) {
        return {
          ok: false,
          code: single.code,
          error: rawInstances > 1 ? `Instance ${k} (${Math.abs(signedDist).toPrecision(4)} mm): ${single.error}` : single.error,
          instance: k,
        };
      }
      shapes.push(single.shape);
      items.push({ side: currentSide, instance: k, signedDistance: signedDist });
    }
  }

  return { ok: true, shapes, items };
}

type SingleResult =
  | { ok: true; shape: SketchShape }
  | { ok: false; code: SketchOffsetErrorCode; error: string };

function offsetSingleShape(
  s: SketchShape,
  d: number,
  cornerStyle: SketchOffsetCornerStyle,
  allowOpen: boolean,
  collapseVanishingArcs: boolean,
): SingleResult {
  if (s.kind === 'bezier') return ERR_OFFSET_BEZIER;
  if (s.kind === 'equation-curve') {
    return ERR_OFFSET_EQUATION;
  }
  if (s.kind === 'text') {
    return ERR_OFFSET_TEXT;
  }
  if (s.kind === 'circle') {
    const r = r6(s.r + d);
    if (!Number.isFinite(r) || r <= MIN_RADIUS_MM) {
      return r <= 0 ? ERR_OFFSET_CIRCLE_COLLAPSE : ERR_OFFSET_CIRCLE_SMALL;
    }
    return { ok: true, shape: { kind: 'circle', c: [s.c[0], s.c[1]], r } };
  }
  if (s.kind === 'slot') {
    const r = r6(s.r + d);
    if (!Number.isFinite(r) || r <= MIN_RADIUS_MM) {
      return r <= 0 ? ERR_OFFSET_SLOT_COLLAPSE : ERR_OFFSET_SLOT_SMALL;
    }
    return { ok: true, shape: { kind: 'slot', a: [s.a[0], s.a[1]], b: [s.b[0], s.b[1]], r } };
  }
  if (s.kind === 'rectangle') {
    const x0 = Math.min(s.a[0], s.b[0]), x1 = Math.max(s.a[0], s.b[0]);
    const y0 = Math.min(s.a[1], s.b[1]), y1 = Math.max(s.a[1], s.b[1]);
    const nx0 = r6(x0 - d), ny0 = r6(y0 - d), nx1 = r6(x1 + d), ny1 = r6(y1 + d);
    if (!(nx1 - nx0 > MIN_EDGE_MM && ny1 - ny0 > MIN_EDGE_MM)) {
      return ERR_OFFSET_RECT_COLLAPSE;
    }
    if (d > 0 && cornerStyle === 'round') {
      if (d < MIN_RADIUS_MM) {
        return ERR_OFFSET_ROUND_RECT_MIN;
      }
      const b8 = Math.tan(Math.PI / 8);
      const pts: P2[] = [
        [r6(x0), ny0], [r6(x1), ny0],
        [nx1, r6(y0)], [nx1, r6(y1)],
        [r6(x1), ny1], [r6(x0), ny1],
        [nx0, r6(y1)], [nx0, r6(y0)],
      ];
      return { ok: true, shape: { kind: 'polygon', points: pts, closed: true, bulges: [0, b8, 0, b8, 0, b8, 0, b8] } };
    }
    if (d > 0 && cornerStyle === 'bevel') {
      const pts: P2[] = [
        [r6(x0), ny0], [r6(x1), ny0],
        [nx1, r6(y0)], [nx1, r6(y1)],
        [r6(x1), ny1], [r6(x0), ny1],
        [nx0, r6(y1)], [nx0, r6(y0)],
      ];
      return { ok: true, shape: { kind: 'polygon', points: pts, closed: true } };
    }
    return { ok: true, shape: { kind: 'rectangle', a: [nx0, ny0], b: [nx1, ny1] } };
  }

  if (!s.closed && !allowOpen) {
    return ERR_OFFSET_CLOSE_FIRST;
  }
  return offsetPolygon(s, d, cornerStyle, collapseVanishingArcs);
}

interface MovedLine {
  kind: 'line';
  origIdx: number;
  origStart: P2;
  origEnd: P2;
  origDir: P2;
  start: P2;
  end: P2;
  dir: P2;
  tanStart: P2;
  tanEnd: P2;
}

interface MovedArc {
  kind: 'arc';
  origIdx: number;
  origStart: P2;
  origEnd: P2;
  origSweep: number;
  origBulge: number;
  center: P2;
  radius: number;
  ccw: boolean;
  start: P2;
  end: P2;
  tanStart: P2;
  tanEnd: P2;
}

interface MovedBezier {
  kind: 'bezier';
  origIdx: number;
  origStart: P2;
  origEnd: P2;
  start: P2;
  end: P2;
  cp1: P2;
  cp2: P2;
  tanStart: P2;
  tanEnd: P2;
}

type MovedPiece = MovedLine | MovedArc | MovedBezier;

function cubicBezierSignedArea(p0: P2, c1: P2, c2: P2, p3: P2): number {
  return (
    6 * (p0[0] * c1[1] - c1[0] * p0[1]) +
    3 * (p0[0] * c2[1] - c2[0] * p0[1]) +
    (p0[0] * p3[1] - p3[0] * p0[1]) +
    3 * (c1[0] * c2[1] - c2[0] * c1[1]) +
    3 * (c1[0] * p3[1] - p3[0] * c1[1]) +
    6 * (c2[0] * p3[1] - p3[0] * c2[1])
  ) / 20;
}

function arcOutlineArea(
  pts: readonly P2[],
  bulges?: readonly number[],
  beziers?: readonly (SketchBezierSegment | null)[],
): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const bz = beziers?.[i];
    if (bz) {
      area += cubicBezierSignedArea(a, bz.cp1, bz.cp2, b);
      continue;
    }
    const bulge = bulges?.[i] ?? 0;
    area += (a[0] * b[1] - b[0] * a[1]) / 2;
    if (Math.abs(bulge) >= 1e-9) {
      const { radius, sweep } = arcOf(a, b, bulge);
      area += (radius * radius / 2) * (sweep - Math.sin(sweep));
    }
  }
  return area;
}

function unitDirOrFallback(a: P2, b: P2, f1a: P2, f1b: P2, f2a: P2, f2b: P2): P2 {
  for (const [p, q] of [[a, b], [f1a, f1b], [f2a, f2b]] as const) {
    const dx = q[0] - p[0], dy = q[1] - p[1], len = Math.hypot(dx, dy);
    if (len > 1e-9) return [dx / len, dy / len];
  }
  return [1, 0];
}

function offsetCubicBezierPieces(
  origIdx: number,
  p0: P2,
  c1: P2,
  c2: P2,
  p3: P2,
  d: number,
  outSign: number,
  normalOf: (t: P2) => P2,
  depth: number,
  out: MovedBezier[],
): 'ok' | 'radius-neg' | 'radius-min' {
  // Check evolute / center-of-curvature inversion along the cubic segment.
  for (let s = 0; s <= 8; s++) {
    const t = s / 8;
    const d1 = evaluateCubicBezierDerivative2D(p0, c1, c2, p3, t);
    const speed = Math.hypot(d1[0], d1[1]);
    if (speed > 1e-8) {
      const d2 = evaluateCubicBezierSecondDerivative2D(p0, c1, c2, p3, t);
      const kappa = (d1[0] * d2[1] - d1[1] * d2[0]) / (speed * speed * speed);
      const factor = 1 + d * outSign * kappa;
      if (!Number.isFinite(factor) || factor <= 1e-5) {
        return 'radius-neg';
      }
      if (d * outSign * kappa < 0 && Math.abs(kappa) > 1e-9 && factor / Math.abs(kappa) <= MIN_RADIUS_MM) {
        return 'radius-min';
      }
    }
  }

  const t0 = unitDirOrFallback(p0, c1, p0, c2, p0, p3);
  const t1 = unitDirOrFallback(c2, p3, c1, p3, p0, p3);
  const n0 = normalOf(t0);
  const n1 = normalOf(t1);
  const q0: P2 = [p0[0] + d * n0[0], p0[1] + d * n0[1]];
  const q3: P2 = [p3[0] + d * n1[0], p3[1] + d * n1[1]];

  // Compute Hermite curvature-scaled fallback control points (exact position & tangent at endpoints).
  const kappaAt = (t: number): number => {
    const d1 = evaluateCubicBezierDerivative2D(p0, c1, c2, p3, t);
    const speed = Math.hypot(d1[0], d1[1]);
    if (speed <= 1e-8) return 0;
    const d2 = evaluateCubicBezierSecondDerivative2D(p0, c1, c2, p3, t);
    return (d1[0] * d2[1] - d1[1] * d2[0]) / (speed * speed * speed);
  };
  const scale0 = Math.max(0.05, 1 + d * outSign * kappaAt(0));
  const scale1 = Math.max(0.05, 1 + d * outSign * kappaAt(1));
  const hermiteD1: P2 = [q0[0] + scale0 * (c1[0] - p0[0]), q0[1] + scale0 * (c1[1] - p0[1])];
  const hermiteD2: P2 = [q3[0] - scale1 * (p3[0] - c2[0]), q3[1] - scale1 * (p3[1] - c2[1])];

  // Tiller-Hanson control-polygon offset intersection, falling back to Hermite when legs are nearly parallel or flipped.
  let d1: P2 = hermiteD1;
  let d2: P2 = hermiteD2;
  const midDx = c2[0] - c1[0], midDy = c2[1] - c1[1], midLen = Math.hypot(midDx, midDy);
  if (midLen > 1e-8) {
    const tm: P2 = [midDx / midLen, midDy / midLen];
    const nm = normalOf(tm);
    const m0: P2 = [c1[0] + d * nm[0], c1[1] + d * nm[1]];
    const m1: P2 = [c2[0] + d * nm[0], c2[1] + d * nm[1]];
    const i1 = meet({ kind: 'line', p: q0, dir: t0 }, { kind: 'line', p: m0, dir: tm });
    if (i1.length > 0) {
      const cand = i1[0];
      const proj = (cand[0] - q0[0]) * t0[0] + (cand[1] - q0[1]) * t0[1];
      const maxArm = Math.max(1e-3, Math.hypot(c1[0] - p0[0], c1[1] - p0[1]) * 4 + Math.abs(d) * 4);
      if (proj > 0 && proj <= maxArm) d1 = cand;
    }
    const i2 = meet({ kind: 'line', p: m1, dir: tm }, { kind: 'line', p: q3, dir: t1 });
    if (i2.length > 0) {
      const cand = i2[0];
      const proj = (q3[0] - cand[0]) * t1[0] + (q3[1] - cand[1]) * t1[1];
      const maxArm = Math.max(1e-3, Math.hypot(p3[0] - c2[0], p3[1] - c2[1]) * 4 + Math.abs(d) * 4);
      if (proj > 0 && proj <= maxArm) d2 = cand;
    }
  }

  // Adaptive accuracy check at interior parameters; subdivide via De Casteljau if needed.
  const errTol = Math.max(0.02, 0.005 * Math.abs(d));
  let maxErr = 0;
  for (const t of [0.25, 0.5, 0.75]) {
    const pt = evaluateCubicBezier2D(p0, c1, c2, p3, t);
    const der = evaluateCubicBezierDerivative2D(p0, c1, c2, p3, t);
    const speed = Math.hypot(der[0], der[1]);
    if (speed > 1e-8) {
      const nrm = normalOf([der[0] / speed, der[1] / speed]);
      const exact: P2 = [pt[0] + d * nrm[0], pt[1] + d * nrm[1]];
      const approx = evaluateCubicBezier2D(q0, d1, d2, q3, t);
      const err = Math.hypot(approx[0] - exact[0], approx[1] - exact[1]);
      if (err > maxErr) maxErr = err;
    }
  }

  if (maxErr > errTol && depth < 3) {
    const sub = splitCubicBezierDeCasteljau(p0, c1, c2, p3, 0.5);
    const rL = offsetCubicBezierPieces(origIdx, sub.left[0], sub.left[1], sub.left[2], sub.left[3], d, outSign, normalOf, depth + 1, out);
    if (rL !== 'ok') return rL;
    return offsetCubicBezierPieces(origIdx, sub.right[0], sub.right[1], sub.right[2], sub.right[3], d, outSign, normalOf, depth + 1, out);
  }

  out.push({
    kind: 'bezier',
    origIdx,
    origStart: p0,
    origEnd: p3,
    start: q0,
    end: q3,
    cp1: d1,
    cp2: d2,
    tanStart: t0,
    tanEnd: t1,
  });
  return 'ok';
}

function sampleClosedPolygonLoop(
  pts: readonly P2[],
  bulges?: readonly number[],
  beziers?: readonly (SketchBezierSegment | null)[],
): P2[] {
  const out: P2[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const bz = beziers?.[i];
    if (bz) {
      for (let k = 0; k < 16; k++) {
        out.push(evaluateCubicBezier2D(a, bz.cp1, bz.cp2, b, k / 16));
      }
      continue;
    }
    const bulge = bulges?.[i] ?? 0;
    if (Math.abs(bulge) >= 1e-9) {
      const { center, radius, start, sweep } = arcOf(a, b, bulge);
      const steps = Math.max(4, Math.ceil(Math.abs(sweep) / (Math.PI / 16)));
      for (let k = 0; k < steps; k++) {
        const ang = start + (sweep * k) / steps;
        out.push([center[0] + radius * Math.cos(ang), center[1] + radius * Math.sin(ang)]);
      }
      continue;
    }
    out.push(a);
  }
  return out;
}

function pointInSampledPolygon(p: P2, poly: readonly P2[]): boolean {
  let inside = false;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    if (((yi > p[1]) !== (yj > p[1])) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function offsetPolygon(
  s: Extract<SketchShape, { kind: 'polygon' }>,
  d: number,
  cornerStyle: SketchOffsetCornerStyle,
  collapseVanishingArcs: boolean,
): SingleResult {
  const n = s.points.length;
  const hasInputArc = Boolean(s.bulges?.some(b => Math.abs(b) >= 1e-9));
  const hasInputBezier = Boolean(s.beziers?.some(b => b != null));
  if (s.closed ? (n < 2 || (!(hasInputArc || hasInputBezier) && n < 3)) : n < 2) {
    return s.closed ? ERR_OFFSET_MIN_CLOSED : ERR_OFFSET_MIN_OPEN;
  }

  let origArea = 0;
  let outSign = 1;
  if (s.closed) {
    origArea = arcOutlineArea(s.points, s.bulges, s.beziers);
    if (Math.abs(origArea) <= AREA_EPS) {
      return ERR_OFFSET_NO_AREA;
    }
    outSign = origArea > 0 ? 1 : -1;
  }
  const normalOf = (t: P2): P2 => [outSign * t[1], -outSign * t[0]];
  const segCount = s.closed ? n : n - 1;

  const moved: MovedPiece[] = [];
  let collapsedArcErr: SingleResult | null = null;
  for (let i = 0; i < segCount; i++) {
    const a = s.points[i], b = s.points[(i + 1) % n];
    const bz = s.beziers?.[i];
    if (bz) {
      const ctrlLen = Math.hypot(bz.cp1[0] - a[0], bz.cp1[1] - a[1])
        + Math.hypot(bz.cp2[0] - bz.cp1[0], bz.cp2[1] - bz.cp1[1])
        + Math.hypot(b[0] - bz.cp2[0], b[1] - bz.cp2[1]);
      if (!(ctrlLen > 1e-9)) {
        return ERR_OFFSET_ZERO_SEG;
      }
      const bezPieces: MovedBezier[] = [];
      const bRes = offsetCubicBezierPieces(i, a, bz.cp1, bz.cp2, b, d, outSign, normalOf, 0, bezPieces);
      if (bRes === 'radius-neg') return ERR_OFFSET_ARC_NEG;
      if (bRes === 'radius-min') return ERR_OFFSET_ARC_MIN;
      moved.push(...bezPieces);
      continue;
    }
    const bulge = s.bulges?.[i] ?? 0;
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    if (!(len > 1e-9)) {
      return ERR_OFFSET_ZERO_SEG;
    }
    if (Math.abs(bulge) >= 1e-9) {
      const { center, radius, start: startAng, sweep } = arcOf(a, b, bulge);
      const ccw = sweep > 0;
      const newR = radius + (ccw ? 1 : -1) * outSign * d;
      if (!Number.isFinite(newR) || newR <= 0 || r6(newR) <= MIN_RADIUS_MM) {
        const arcErr = (!Number.isFinite(newR) || newR <= 0) ? ERR_OFFSET_ARC_NEG : ERR_OFFSET_ARC_MIN;
        // A corner fillet arc (< 180 deg) shrinking to r <= 0 collapses naturally into a sharp corner
        // between its flanking offset segments; semi-circular / full-body arcs still refuse (#5939).
        if (collapseVanishingArcs && Math.abs(sweep) < Math.PI - 1e-3 && segCount >= 3) {
          collapsedArcErr ??= arcErr;
          continue;
        }
        return arcErr;
      }
      const scale = newR / radius;
      const start: P2 = [center[0] + (a[0] - center[0]) * scale, center[1] + (a[1] - center[1]) * scale];
      const end: P2 = [center[0] + (b[0] - center[0]) * scale, center[1] + (b[1] - center[1]) * scale];
      const endAng = startAng + sweep;
      const tanAt = (ang: number): P2 => (ccw ? [-Math.sin(ang), Math.cos(ang)] : [Math.sin(ang), -Math.cos(ang)]);
      moved.push({
        kind: 'arc',
        origIdx: i,
        origStart: a,
        origEnd: b,
        origSweep: sweep,
        origBulge: bulge,
        center,
        radius: newR,
        ccw,
        start,
        end,
        tanStart: tanAt(startAng),
        tanEnd: tanAt(endAng),
      });
    } else {
      const dir: P2 = [dx / len, dy / len];
      const nrm = normalOf(dir);
      const shiftX = d * nrm[0], shiftY = d * nrm[1];
      moved.push({
        kind: 'line',
        origIdx: i,
        origStart: a,
        origEnd: b,
        origDir: dir,
        start: [a[0] + shiftX, a[1] + shiftY],
        end: [b[0] + shiftX, b[1] + shiftY],
        dir,
        tanStart: dir,
        tanEnd: dir,
      });
    }
  }

  const m = moved.length;
  const minRequiredMoved = s.closed ? (moved.some(x => x.kind !== 'line') ? 2 : 3) : 1;
  if (m < minRequiredMoved) {
    return collapsedArcErr ?? ERR_OFFSET_TOO_FEW;
  }
  const geomOf = (p: MovedPiece, atEnd: boolean) => p.kind === 'line'
    ? ({ kind: 'line' as const, p: p.start, dir: p.dir })
    : p.kind === 'arc'
      ? ({ kind: 'circle' as const, c: p.center, r: p.radius })
      : ({ kind: 'line' as const, p: atEnd ? p.end : p.start, dir: atEnd ? p.tanEnd : p.tanStart });

  type OutSeg = {
    start: P2;
    end: P2;
    kind: 'line' | 'arc' | 'bezier';
    center?: P2;
    radius?: number;
    ccw?: boolean;
    cp1?: P2;
    cp2?: P2;
    origPiece?: MovedPiece;
  };

  // Join vertices: each corner i connects moved[i].end -> (optional corner piece) -> moved[iNext].start
  const segStartPt: P2[] = new Array(m);
  const segEndPt: P2[] = new Array(m);
  const cornerAfter: (OutSeg | null)[] = new Array(m).fill(null);

  if (!s.closed) {
    segStartPt[0] = moved[0].start;
    segEndPt[m - 1] = moved[m - 1].end;
  }

  const jointCount = s.closed ? m : m - 1;

  const capOpenCorner = (
    i: number,
    iNext: number,
    p0: MovedPiece,
    p1: MovedPiece,
    V: P2,
    cross: number,
    hairpinOpen: boolean,
    preferRound: boolean,
  ) => {
    segEndPt[i] = p0.end;
    segStartPt[iNext] = p1.start;
    const radius = Math.abs(d);
    if (preferRound && radius >= MIN_RADIUS_MM) {
      const ccw = hairpinOpen ? (outSign * d > 0) : (cross > 0);
      cornerAfter[i] = { start: p0.end, end: p1.start, kind: 'arc', center: V, radius, ccw };
    } else {
      cornerAfter[i] = { start: p0.end, end: p1.start, kind: 'line' };
    }
  };

  for (let i = 0; i < jointCount; i++) {
    const iNext = (i + 1) % m;
    const p0 = moved[i], p1 = moved[iNext];
    const V: P2 = [(p0.origEnd[0] + p1.origStart[0]) * 0.5, (p0.origEnd[1] + p1.origStart[1]) * 0.5];
    const gapDist = Math.hypot(p0.end[0] - p1.start[0], p0.end[1] - p1.start[1]);
    const tDot = p0.tanEnd[0] * p1.tanStart[0] + p0.tanEnd[1] * p1.tanStart[1];
    const cross = p0.tanEnd[0] * p1.tanStart[1] - p0.tanEnd[1] * p1.tanStart[0];

    // Already tangent / coincident endpoints.
    if (gapDist <= 1e-5 && tDot > 1 - 1e-6) {
      const mid: P2 = [(p0.end[0] + p1.start[0]) * 0.5, (p0.end[1] + p1.start[1]) * 0.5];
      segEndPt[i] = mid;
      segStartPt[iNext] = mid;
      continue;
    }

    const hairpinOpen = gapDist > 1e-5 && tDot < -0.9999 && Math.abs(cross) <= 1e-5;
    const opensGap = gapDist > 1e-5 && ((cross * outSign * d > 1e-10) || hairpinOpen);
    const isOpposingArcCusp = p0.kind === 'arc' && p1.kind === 'arc' && p0.ccw !== p1.ccw;
    const isSameSenseArcPair = p0.kind === 'arc' && p1.kind === 'arc' && p0.ccw === p1.ccw;
    const jointMiterLimit = !opensGap || isSameSenseArcPair
      ? Math.max(1e5, 1000 * Math.abs(d))
      : isOpposingArcCusp
        ? 2 * Math.abs(d)
        : Math.max(4 * Math.abs(d), 1e-3);

    if (opensGap && (cornerStyle === 'round' || cornerStyle === 'bevel')) {
      if (cornerStyle === 'round' && Math.abs(d) < MIN_RADIUS_MM) {
        return ERR_OFFSET_CORNER_ARC_MIN;
      }
      capOpenCorner(i, iNext, p0, p1, V, cross, hairpinOpen, cornerStyle === 'round');
      continue;
    }

    const candidates = meet(geomOf(p0, true), geomOf(p1, false));
    if (!candidates.length) {
      // Exterior gap whose offset curves pulled apart (e.g. sharp crescent cusp or 180° hairpin):
      // cap cleanly with a round arc (for arc cusps) or bevel instead of failing or flattening (#5328).
      if (opensGap && cornerStyle === 'miter') {
        capOpenCorner(i, iNext, p0, p1, V, cross, hairpinOpen, isOpposingArcCusp);
        continue;
      }
      return ERR_OFFSET_PULL_APART;
    }

    let best = candidates[0];
    let bestDist = Infinity;
    for (const c of candidates) {
      const dist = Math.hypot(c[0] - V[0], c[1] - V[1]);
      if (dist < bestDist) {
        bestDist = dist;
        best = c;
      }
    }
    if (!Number.isFinite(bestDist) || bestDist > jointMiterLimit) {
      if (cornerStyle === 'miter' && opensGap) {
        // Guard acute miter spikes (e.g. crescent tips or needle corners) from exploding (#5328).
        capOpenCorner(i, iNext, p0, p1, V, cross, hairpinOpen, isOpposingArcCusp);
        continue;
      }
      return ERR_OFFSET_DEGEN_CORNER;
    }
    segEndPt[i] = best;
    segStartPt[iNext] = best;
  }

  // Assemble continuous sequence of segments and check each piece kept forward direction (no inversion/collapse).
  const assembled: OutSeg[] = [];
  for (let i = 0; i < m; i++) {
    const piece = moved[i];
    const start = segStartPt[i], end = segEndPt[i];
    const chordX = end[0] - start[0], chordY = end[1] - start[1];
    const chord = Math.hypot(chordX, chordY);

    if (piece.kind === 'line') {
      const dotFwd = chordX * piece.origDir[0] + chordY * piece.origDir[1];
      if (!(chord > MIN_EDGE_MM && dotFwd > 1e-7 * Math.max(1, chord))) {
        return ERR_OFFSET_SEG_FLIP;
      }
      assembled.push({ start, end, kind: 'line', origPiece: piece });
    } else if (piece.kind === 'bezier') {
      const cp1: P2 = [
        piece.cp1[0] + (start[0] - piece.start[0]),
        piece.cp1[1] + (start[1] - piece.start[1]),
      ];
      const cp2: P2 = [
        piece.cp2[0] + (end[0] - piece.end[0]),
        piece.cp2[1] + (end[1] - piece.end[1]),
      ];
      const polyLen = Math.hypot(cp1[0] - start[0], cp1[1] - start[1])
        + Math.hypot(cp2[0] - cp1[0], cp2[1] - cp1[1])
        + Math.hypot(end[0] - cp2[0], end[1] - cp2[1]);
      if (!(polyLen > MIN_EDGE_MM)) {
        return ERR_OFFSET_SEG_FLIP;
      }
      assembled.push({ start, end, kind: 'bezier', cp1, cp2, origPiece: piece });
    } else {
      const a0 = Math.atan2(start[1] - piece.center[1], start[0] - piece.center[0]);
      const a1 = Math.atan2(end[1] - piece.center[1], end[0] - piece.center[0]);
      const newSweep = clampAngleDelta(a0, a1, piece.ccw);
      const arcLen = Math.abs(newSweep) * piece.radius;
      const sweepDiff = Math.abs(newSweep - piece.origSweep);
      if (!(arcLen > MIN_EDGE_MM && newSweep * piece.origSweep > 0 && sweepDiff < Math.PI)) {
        return ERR_OFFSET_ARC_FLIP;
      }
      assembled.push({ start, end, kind: 'arc', center: piece.center, radius: piece.radius, ccw: piece.ccw, origPiece: piece });
    }

    const corner = cornerAfter[i];
    if (corner) {
      if (Math.hypot(corner.end[0] - corner.start[0], corner.end[1] - corner.start[1]) > 1e-7) {
        assembled.push(corner);
      }
    }
  }

  if (assembled.length < (s.closed ? (assembled.some(x => x.kind !== 'line') ? 2 : 3) : 1)) {
    return ERR_OFFSET_TOO_FEW;
  }

  // Self-intersection guard across non-adjacent segments of the offset chain/loop.
  if (hasSelfIntersection(assembled, s.closed)) {
    return ERR_OFFSET_SELF_INT;
  }

  // Emit SketchShape polygon points, bulges, and optional cubic Bézier handles (rounded with `r6`).
  const points: P2[] = [];
  const bulges: number[] = [];
  const beziers: (SketchBezierSegment | null)[] = [];
  for (let i = 0; i < assembled.length; i++) {
    const seg = assembled[i];
    points.push([r6(seg.start[0]), r6(seg.start[1])]);
    if (seg.kind === 'arc') {
      const a0 = Math.atan2(seg.start[1] - seg.center![1], seg.start[0] - seg.center![0]);
      const a1 = Math.atan2(seg.end[1] - seg.center![1], seg.end[0] - seg.center![0]);
      const sweep = clampAngleDelta(a0, a1, seg.ccw!);
      if (seg.origPiece?.kind === 'arc' && Math.abs(sweep - seg.origPiece.origSweep) < 1e-11) {
        bulges.push(seg.origPiece.origBulge);
      } else {
        bulges.push(Math.tan(sweep / 4));
      }
      beziers.push(null);
    } else if (seg.kind === 'bezier') {
      bulges.push(0);
      beziers.push({
        cp1: [r6(seg.cp1![0]), r6(seg.cp1![1])],
        cp2: [r6(seg.cp2![0]), r6(seg.cp2![1])],
      });
    } else {
      bulges.push(0);
      beziers.push(null);
    }
  }
  if (!s.closed) {
    const last = assembled[assembled.length - 1];
    points.push([r6(last.end[0]), r6(last.end[1])]);
    beziers.push(null);
  }

  const hasArc = bulges.some(b => Math.abs(b) > 1e-12);
  const hasBezier = beziers.some(b => b !== null);

  if (s.closed) {
    const newArea = arcOutlineArea(points, bulges, hasBezier ? beziers : undefined);
    if (Math.abs(newArea) <= AREA_EPS || newArea * origArea <= 0) {
      return ERR_OFFSET_INSIDE_OUT;
    }
    if (d < 0 && Math.abs(newArea) >= Math.abs(origArea) - AREA_EPS) {
      return ERR_OFFSET_INSIDE_OUT;
    }
    if (d > 0 && Math.abs(newArea) <= Math.abs(origArea) + AREA_EPS) {
      return ERR_OFFSET_INSIDE_OUT;
    }
    // Verify inward offset lies strictly inside the original closed loop (refuses inverted ribbons, #5328).
    if (d < 0) {
      const origPoly = sampleClosedPolygonLoop(s.points, s.bulges, s.beziers);
      for (let i = 0; i < assembled.length; i++) {
        const seg = assembled[i];
        let mid: P2;
        if (seg.kind === 'line') {
          mid = [(seg.start[0] + seg.end[0]) * 0.5, (seg.start[1] + seg.end[1]) * 0.5];
        } else if (seg.kind === 'bezier') {
          mid = evaluateCubicBezier2D(seg.start, seg.cp1!, seg.cp2!, seg.end, 0.5);
        } else {
          const c = seg.center!, r = seg.radius!;
          const a0 = Math.atan2(seg.start[1] - c[1], seg.start[0] - c[0]);
          const a1 = Math.atan2(seg.end[1] - c[1], seg.end[0] - c[0]);
          const midAng = a0 + 0.5 * clampAngleDelta(a0, a1, seg.ccw!);
          mid = [c[0] + r * Math.cos(midAng), c[1] + r * Math.sin(midAng)];
        }
        if (!pointInSampledPolygon(mid, origPoly)) {
          return ERR_OFFSET_INSIDE_OUT;
        }
      }
    }
  }

  return {
    ok: true,
    shape: {
      kind: 'polygon',
      points,
      closed: s.closed,
      ...(hasArc || hasBezier ? { bulges } : {}),
      ...(hasBezier ? { beziers } : {}),
    },
  };
}

/** Strict interior intersection / crossing test for closed and open offset chains. */
function hasSelfIntersection(
  segs: readonly { start: P2; end: P2; kind: 'line' | 'arc' | 'bezier'; center?: P2; radius?: number; ccw?: boolean; cp1?: P2; cp2?: P2 }[],
  closed: boolean,
): boolean {
  const m = segs.length;
  if (m < 2) return false;

  // Represent each segment as exact polyline samples (lines stay exact 1 segment; arcs & cubics sampled densely)
  const chains: P2[][] = segs.map(seg => {
    if (seg.kind === 'line') return [seg.start, seg.end];
    if (seg.kind === 'bezier') {
      const steps = 16;
      const pts: P2[] = [seg.start];
      for (let k = 1; k < steps; k++) {
        pts.push(evaluateCubicBezier2D(seg.start, seg.cp1!, seg.cp2!, seg.end, k / steps));
      }
      pts.push(seg.end);
      return pts;
    }
    const c = seg.center!, r = seg.radius!, ccw = seg.ccw!;
    const a0 = Math.atan2(seg.start[1] - c[1], seg.start[0] - c[0]);
    const a1 = Math.atan2(seg.end[1] - c[1], seg.end[0] - c[0]);
    const sweep = clampAngleDelta(a0, a1, ccw);
    const steps = Math.max(4, Math.ceil(Math.abs(sweep) / (Math.PI / 16)));
    const pts: P2[] = [seg.start];
    for (let k = 1; k < steps; k++) {
      const ang = a0 + (sweep * k) / steps;
      pts.push([c[0] + r * Math.cos(ang), c[1] + r * Math.sin(ang)]);
    }
    pts.push(seg.end);
    return pts;
  });

  const boxes = chains.map(pts => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of pts) {
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    return [x0 - 1e-6, y0 - 1e-6, x1 + 1e-6, y1 + 1e-6] as const;
  });

  const cross2 = (a: P2, b: P2, p: P2) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);

  const segmentsIntersect = (a1: P2, a2: P2, b1: P2, b2: P2, skipSharedEndpoint: 'none' | 'aEnd-bStart' | 'aStart-bEnd'): boolean => {
    if (skipSharedEndpoint === 'aEnd-bStart' && Math.hypot(a2[0] - b1[0], a2[1] - b1[1]) < 1e-5) {
      // Only allow meeting cleanly at the shared endpoint; check collinear foldback along the interior.
      const va = [a1[0] - a2[0], a1[1] - a2[1]], vb = [b2[0] - b1[0], b2[1] - b1[1]];
      const la = Math.hypot(va[0], va[1]), lb = Math.hypot(vb[0], vb[1]);
      if (la > 1e-9 && lb > 1e-9) {
        const dot = (va[0] * vb[0] + va[1] * vb[1]) / (la * lb);
        if (dot > 1 - 1e-8) return true; // overlaps backwards on top of previous segment!
      }
      return false;
    }
    if (skipSharedEndpoint === 'aStart-bEnd' && Math.hypot(a1[0] - b2[0], a1[1] - b2[1]) < 1e-5) {
      const va = [a2[0] - a1[0], a2[1] - a1[1]], vb = [b1[0] - b2[0], b1[1] - b2[1]];
      const la = Math.hypot(va[0], va[1]), lb = Math.hypot(vb[0], vb[1]);
      if (la > 1e-9 && lb > 1e-9) {
        const dot = (va[0] * vb[0] + va[1] * vb[1]) / (la * lb);
        if (dot > 1 - 1e-8) return true;
      }
      return false;
    }
    const maxAx = Math.max(a1[0], a2[0]), minAx = Math.min(a1[0], a2[0]);
    const maxAy = Math.max(a1[1], a2[1]), minAy = Math.min(a1[1], a2[1]);
    const maxBx = Math.max(b1[0], b2[0]), minBx = Math.min(b1[0], b2[0]);
    const maxBy = Math.max(b1[1], b2[1]), minBy = Math.min(b1[1], b2[1]);
    if (maxAx < minBx - 1e-7 || maxBx < minAx - 1e-7 || maxAy < minBy - 1e-7 || maxBy < minAy - 1e-7) return false;

    const d1 = cross2(a1, a2, b1), d2 = cross2(a1, a2, b2);
    const d3 = cross2(b1, b2, a1), d4 = cross2(b1, b2, a2);
    const eps = 1e-9 * Math.max(1, maxAx - minAx, maxAy - minAy, maxBx - minBx, maxBy - minBy);
    if (((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))) {
      return true;
    }
    const onSeg = (p: P2, q: P2, r: P2) =>
      Math.abs(cross2(p, q, r)) <= eps
      && r[0] >= Math.min(p[0], q[0]) - 1e-6 && r[0] <= Math.max(p[0], q[0]) + 1e-6
      && r[1] >= Math.min(p[1], q[1]) - 1e-6 && r[1] <= Math.max(p[1], q[1]) + 1e-6;
    return onSeg(a1, a2, b1) || onSeg(a1, a2, b2) || onSeg(b1, b2, a1) || onSeg(b1, b2, a2);
  };

  for (let i = 0; i < m; i++) {
    const ba = boxes[i], ca = chains[i];
    for (let j = i + 1; j < m; j++) {
      const bb = boxes[j];
      if (ba[2] < bb[0] || bb[2] < ba[0] || ba[3] < bb[1] || bb[3] < ba[1]) continue;
      const cb = chains[j];
      const nextAdj = j === i + 1;
      const wrapAdj = closed && i === 0 && j === m - 1;
      for (let p = 0; p < ca.length - 1; p++) {
        for (let q = 0; q < cb.length - 1; q++) {
          let skip: 'none' | 'aEnd-bStart' | 'aStart-bEnd' = 'none';
          if (nextAdj && p === ca.length - 2 && q === 0) skip = 'aEnd-bStart';
          else if (wrapAdj && p === 0 && q === cb.length - 2) skip = 'aStart-bEnd';
          if (segmentsIntersect(ca[p], ca[p + 1], cb[q], cb[q + 1], skip)) return true;
        }
      }
    }
  }
  return false;
}

/** Where two moved pieces (lines and circles, unbounded) meet. */
function meet(a: { kind: 'line'; p: P2; dir: P2 } | { kind: 'circle'; c: P2; r: number }, b: typeof a): P2[] {
  if (a.kind === 'line' && b.kind === 'line') {
    const den = a.dir[0] * b.dir[1] - a.dir[1] * b.dir[0];
    if (Math.abs(den) < 1e-12) return EMPTY_MEET;
    const t = ((b.p[0] - a.p[0]) * b.dir[1] - (b.p[1] - a.p[1]) * b.dir[0]) / den;
    return [[a.p[0] + a.dir[0] * t, a.p[1] + a.dir[1] * t]];
  }
  if (a.kind === 'circle' && b.kind === 'circle') {
    const dx = b.c[0] - a.c[0], dy = b.c[1] - a.c[1], D = Math.hypot(dx, dy);
    if (D < 1e-12) return EMPTY_MEET;
    const x = (a.r * a.r - b.r * b.r + D * D) / (2 * D), h2 = a.r * a.r - x * x;
    if (h2 < -1e-12) return EMPTY_MEET;
    const h = Math.sqrt(Math.max(0, h2)), mx = a.c[0] + x * dx / D, my = a.c[1] + x * dy / D;
    return [[mx + h * dy / D, my - h * dx / D], [mx - h * dy / D, my + h * dx / D]];
  }
  const L = (a.kind === 'line' ? a : b) as { p: P2; dir: P2 }, C = (a.kind === 'circle' ? a : b) as { c: P2; r: number };
  const f = [L.p[0] - C.c[0], L.p[1] - C.c[1]], B = f[0] * L.dir[0] + f[1] * L.dir[1];
  const disc = B * B - (f[0] * f[0] + f[1] * f[1] - C.r * C.r);
  if (disc < -1e-12) return EMPTY_MEET;
  const s = Math.sqrt(Math.max(0, disc));
  return [-B - s, -B + s].map(t => [L.p[0] + L.dir[0] * t, L.p[1] + L.dir[1] * t] as P2);
}
