// Exact analytic 2D tight bounding boxes (arc cardinal extrema & cubic Bézier derivative roots),
// Slot/Rectangle/Circle polygon promotion, exact hit-testing, and analytic affine transforms (#3563).
import { evaluateCubicBezier2D, cubicBezierTightBounds } from './cubicBezierMath';
import { wellFormedBezierSegment } from './bezier';
import { evaluateEquationCurveShape } from './equationCurve';
import { textShapePreviewOutlines } from './explodeText';
import { arcOf, type P2 } from './profile';
import {
  classifyRotationAngle,
  transformHvForRotation,
  transformRulesForMirror,
  transformRulesForRotation,
} from './internal/transformConstraints';
import type { SketchBezierSegment, SketchShape } from './types';

export type SketchPolygon = Extract<SketchShape, { kind: 'polygon' }>;

export interface Bounds2D {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly cx: number;
  readonly cy: number;
  readonly width: number;
  readonly height: number;
}

export type TransformHandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

const EPS = 1e-9;
const TWO_PI = Math.PI * 2;
const TAN_PI_8 = Math.tan(Math.PI / 8);
const CARDINAL_ANGLES: readonly number[] = Object.freeze([0, Math.PI * 0.5, Math.PI, Math.PI * 1.5]);

function cleanZero(v: number): number {
  return Object.is(v, -0) ? 0 : v;
}

function isFinitePt(p: readonly number[] | undefined): p is readonly [number, number] {
  return Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
}

function isFiniteBox(box: Bounds2D | null | undefined): box is Bounds2D {
  if (!box) return false;
  if (!Number.isFinite(box.minX) || !Number.isFinite(box.minY) || !Number.isFinite(box.maxX) || !Number.isFinite(box.maxY)) {
    return false;
  }
  if (box.width !== undefined && !Number.isFinite(box.width)) return false;
  if (box.height !== undefined && !Number.isFinite(box.height)) return false;
  return true;
}

function makeBounds(minX: number, minY: number, maxX: number, maxY: number): Bounds2D | null {
  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
    return null;
  }
  const x0 = cleanZero(Math.min(minX, maxX));
  const x1 = cleanZero(Math.max(minX, maxX));
  const y0 = cleanZero(Math.min(minY, maxY));
  const y1 = cleanZero(Math.max(minY, maxY));
  const cx = cleanZero((x0 + x1) * 0.5);
  const cy = cleanZero((y0 + y1) * 0.5);
  const width = cleanZero(x1 - x0);
  const height = cleanZero(y1 - y0);
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return null;
  }
  return {
    minX: x0,
    minY: y0,
    maxX: x1,
    maxY: y1,
    cx,
    cy,
    width,
    height,
  };
}

/** Returns true if angle `theta` lies along the directed circular arc sweep from `start` by `sweep` radians. */
function angleInArcSweep(theta: number, start: number, sweep: number): boolean {
  if (Math.abs(sweep) >= TWO_PI - 1e-9) return true;
  if (sweep >= 0) {
    const delta = (((theta - start) % TWO_PI) + TWO_PI) % TWO_PI;
    return delta <= sweep + 1e-9;
  }
  const delta = (((start - theta) % TWO_PI) + TWO_PI) % TWO_PI;
  return delta <= -sweep + 1e-9;
}

function includeBulgeArcBounds(
  a: readonly [number, number],
  b: readonly [number, number],
  bulge: number,
  acc: { minX: number; minY: number; maxX: number; maxY: number },
): void {
  includePt(acc, a[0], a[1]);
  includePt(acc, b[0], b[1]);
  if (!Number.isFinite(bulge) || Math.abs(bulge) < 1e-6) return;
  const arc = arcOf([a[0], a[1]], [b[0], b[1]], bulge);
  if (!Number.isFinite(arc.radius) || !(arc.radius > EPS)) return;
  const [cx, cy] = arc.center;
  const r = arc.radius;
  for (let i = 0; i < CARDINAL_ANGLES.length; i++) {
    const theta = CARDINAL_ANGLES[i];
    if (angleInArcSweep(theta, arc.start, arc.sweep)) {
      includePt(acc, cx + r * Math.cos(theta), cy + r * Math.sin(theta));
    }
  }
}

function includePt(acc: { minX: number; minY: number; maxX: number; maxY: number }, x: number, y: number): void {
  if (x < acc.minX) acc.minX = x;
  if (x > acc.maxX) acc.maxX = x;
  if (y < acc.minY) acc.minY = y;
  if (y > acc.maxY) acc.maxY = y;
}

function sampleGeneralBezierPoint(poles: readonly [number, number][], t: number): P2 {
  let pts: P2[] = poles.map(p => [p[0], p[1]]);
  while (pts.length > 1) {
    const next: P2[] = [];
    for (let i = 0; i < pts.length - 1; i++) {
      next.push([
        pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t,
        pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t,
      ]);
    }
    pts = next;
  }
  return pts[0];
}

function distToSegment(p: P2, a: readonly [number, number], b: readonly [number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 <= 1e-18) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t));
}

function pointInRing(p: P2, pts: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0];
    const yi = pts[i][1];
    const xj = pts[j][0];
    const yj = pts[j][1];
    const denom = yj - yi;
    if (Math.abs(denom) < 1e-15) continue;
    const intersect = (yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / denom + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** Sample points along a bulged circular arc segment from `a` to `b` (inclusive) using `arcOf`. */
export function sampleBulgeArcPoints(
  a: readonly [number, number],
  b: readonly [number, number],
  bulge: number,
  steps = 24,
): P2[] {
  if (!Number.isFinite(bulge) || Math.abs(bulge) < 1e-6) {
    return [[a[0], a[1]], [b[0], b[1]]];
  }
  const arc = arcOf([a[0], a[1]], [b[0], b[1]], bulge);
  if (!Number.isFinite(arc.radius) || !(arc.radius > EPS)) {
    return [[a[0], a[1]], [b[0], b[1]]];
  }
  const count = Math.max(2, steps);
  const [cx, cy] = arc.center;
  const out: P2[] = [];
  for (let i = 0; i <= count; i++) {
    const ang = arc.start + (arc.sweep * i) / count;
    out.push([cx + Math.cos(ang) * arc.radius, cy + Math.sin(ang) * arc.radius]);
  }
  return out;
}

/** Convert an axis-aligned `Rectangle` into its exact 4-vertex closed CCW `Polygon`. */
export function rectangleToPolygon(rect: Extract<SketchShape, { kind: 'rectangle' }>): SketchPolygon {
  const minX = Math.min(rect.a[0], rect.b[0]);
  const maxX = Math.max(rect.a[0], rect.b[0]);
  const minY = Math.min(rect.a[1], rect.b[1]);
  const maxY = Math.max(rect.a[1], rect.b[1]);
  return {
    kind: 'polygon',
    points: [
      [minX, minY],
      [maxX, minY],
      [maxX, maxY],
      [minX, maxY],
    ],
    bulges: [0, 0, 0, 0],
    closed: true,
    pending: false,
    ...(rect.construction ? { construction: true } : {}),
  };
}

/**
 * Promote a parametric `Slot` into its exact 4-vertex closed CCW `Polygon`:
 * 2 straight sides + 2 outward semicircular ends with `bulges: [0, 1, 0, 1]`.
 */
export function slotToEditablePolygon(slot: Extract<SketchShape, { kind: 'slot' }>): SketchPolygon {
  const dx = slot.b[0] - slot.a[0];
  const dy = slot.b[1] - slot.a[1];
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const r = slot.r;
  return {
    kind: 'polygon',
    points: [
      [cleanZero(slot.a[0] - nx * r), cleanZero(slot.a[1] - ny * r)],
      [cleanZero(slot.b[0] - nx * r), cleanZero(slot.b[1] - ny * r)],
      [cleanZero(slot.b[0] + nx * r), cleanZero(slot.b[1] + ny * r)],
      [cleanZero(slot.a[0] + nx * r), cleanZero(slot.a[1] + ny * r)],
    ],
    bulges: [0, 1, 0, 1],
    closed: true,
    pending: false,
    ...(slot.construction ? { construction: true } : {}),
  };
}

/**
 * Promote an exact analytic `Circle` into an exact 4-arc closed CCW `Polygon`
 * (cardinal vertices E, N, W, S with `bulge = tan(π/8)`).
 */
export function promoteCircleToFourArcPolygon(
  circle: Extract<SketchShape, { kind: 'circle' }>,
  deformedCardinalIndex?: 0 | 1 | 2 | 3,
  nextPoint?: P2,
): SketchPolygon {
  const [cx, cy] = circle.c;
  const r = circle.r;
  const pts: [number, number][] = [
    [cleanZero(cx + r), cleanZero(cy)],
    [cleanZero(cx), cleanZero(cy + r)],
    [cleanZero(cx - r), cleanZero(cy)],
    [cleanZero(cx), cleanZero(cy - r)],
  ];
  if (deformedCardinalIndex !== undefined && nextPoint) {
    pts[deformedCardinalIndex] = [cleanZero(nextPoint[0]), cleanZero(nextPoint[1])];
  }
  return {
    kind: 'polygon',
    points: pts,
    bulges: [TAN_PI_8, TAN_PI_8, TAN_PI_8, TAN_PI_8],
    closed: true,
    pending: false,
    ...(circle.construction ? { construction: true } : {}),
  };
}

/**
 * Compute the exact tight 2D axis-aligned bounding box of any `SketchShape`:
 * - Exact arc cardinal extrema (`0, π/2, π, 3π/2`) via `arcOf`
 * - Exact cubic & quadratic Bézier derivative-root extrema (`B'(t) = 0`) for both `bezier` shapes
 *   and `Polygon.beziers` curved edges
 */
export function computeShapeBounds(shape: SketchShape): Bounds2D | null {
  switch (shape.kind) {
    case 'circle':
      if (!isFinitePt(shape.c) || !Number.isFinite(shape.r) || shape.r < 0) return null;
      return makeBounds(
        shape.c[0] - shape.r,
        shape.c[1] - shape.r,
        shape.c[0] + shape.r,
        shape.c[1] + shape.r,
      );
    case 'rectangle':
      if (!isFinitePt(shape.a) || !isFinitePt(shape.b)) return null;
      return makeBounds(shape.a[0], shape.a[1], shape.b[0], shape.b[1]);
    case 'slot': {
      if (!isFinitePt(shape.a) || !isFinitePt(shape.b) || !Number.isFinite(shape.r) || shape.r < 0) return null;
      const minX = Math.min(shape.a[0], shape.b[0]) - shape.r;
      const maxX = Math.max(shape.a[0], shape.b[0]) + shape.r;
      const minY = Math.min(shape.a[1], shape.b[1]) - shape.r;
      const maxY = Math.max(shape.a[1], shape.b[1]) + shape.r;
      return makeBounds(minX, minY, maxX, maxY);
    }
    case 'polygon': {
      if (shape.points.length === 0) return null;
      const acc = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
      for (let i = 0; i < shape.points.length; i++) {
        if (!isFinitePt(shape.points[i])) return null;
        includePt(acc, shape.points[i][0], shape.points[i][1]);
      }
      const n = shape.points.length;
      const segCount = shape.closed ? n : n - 1;
      for (let i = 0; i < segCount; i++) {
        const a = shape.points[i];
        const b = shape.points[(i + 1) % n];
        const bez = shape.beziers?.[i];
        if (bez && wellFormedBezierSegment(bez)) {
          const bb = cubicBezierTightBounds(a, bez.cp1, bez.cp2, b);
          includePt(acc, bb.min[0], bb.min[1]);
          includePt(acc, bb.max[0], bb.max[1]);
          continue;
        }
        const bulge = shape.bulges?.[i] ?? 0;
        if (!Number.isFinite(bulge)) return null;
        if (Math.abs(bulge) >= 1e-6) {
          includeBulgeArcBounds(a, b, bulge, acc);
        }
      }
      if (shape.circles) {
        for (let i = 0; i < shape.circles.length; i++) {
          const hole = shape.circles[i];
          if (!isFinitePt(hole.c) || !Number.isFinite(hole.r) || hole.r < 0) return null;
          includePt(acc, hole.c[0] - hole.r, hole.c[1] - hole.r);
          includePt(acc, hole.c[0] + hole.r, hole.c[1] + hole.r);
        }
      }
      return Number.isFinite(acc.minX) ? makeBounds(acc.minX, acc.minY, acc.maxX, acc.maxY) : null;
    }
    case 'bezier': {
      const poles = shape.poles;
      if (poles.length === 0 || poles.some(p => !isFinitePt(p))) return null;
      if (poles.length === 4) {
        const bb = cubicBezierTightBounds(poles[0], poles[1], poles[2], poles[3]);
        return makeBounds(bb.min[0], bb.min[1], bb.max[0], bb.max[1]);
      }
      const acc = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
      if (poles.length === 3) {
        const [p0, p1, p2] = poles;
        includePt(acc, p0[0], p0[1]);
        includePt(acc, p2[0], p2[1]);
        for (let axis = 0; axis < 2; axis++) {
          const denom = p0[axis] - 2 * p1[axis] + p2[axis];
          if (Math.abs(denom) > 1e-12) {
            const t = (p0[axis] - p1[axis]) / denom;
            if (t > 0 && t < 1) {
              const pt = sampleGeneralBezierPoint(poles, t);
              includePt(acc, pt[0], pt[1]);
            }
          }
        }
      } else {
        for (let s = 0; s <= 32; s++) {
          const pt = sampleGeneralBezierPoint(poles, s / 32);
          includePt(acc, pt[0], pt[1]);
        }
      }
      return Number.isFinite(acc.minX) ? makeBounds(acc.minX, acc.minY, acc.maxX, acc.maxY) : null;
    }
    case 'text': {
      if (!isFinitePt(shape.at) || !Number.isFinite(shape.size) || shape.size <= 0) return null;
      const preview = textShapePreviewOutlines(shape);
      if (
        preview?.bounds &&
        [preview.bounds.min[0], preview.bounds.min[1], preview.bounds.max[0], preview.bounds.max[1]].every(Number.isFinite)
      ) {
        return makeBounds(preview.bounds.min[0], preview.bounds.min[1], preview.bounds.max[0], preview.bounds.max[1]);
      }
      const estW = Math.max(shape.size, shape.text.length * shape.size * 0.62);
      const estH = Math.max(2, shape.size);
      const rad = ((shape.angle ?? 0) * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const acc = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
      const corners: readonly P2[] = [[0, 0], [estW, 0], [estW, estH], [0, estH]];
      for (let i = 0; i < corners.length; i++) {
        const [lx, ly] = corners[i];
        includePt(acc, shape.at[0] + lx * cos - ly * sin, shape.at[1] + lx * sin + ly * cos);
      }
      return makeBounds(acc.minX, acc.minY, acc.maxX, acc.maxY);
    }
    case 'equation-curve': {
      const evaluated = evaluateEquationCurveShape(shape, {});
      if (evaluated.ok && evaluated.result.bounds) {
        const { min, max } = evaluated.result.bounds;
        if ([min[0], min[1], max[0], max[1]].every(Number.isFinite)) {
          return makeBounds(min[0], min[1], max[0], max[1]);
        }
      }
      const x0 = shape.xMin ?? -20;
      const x1 = shape.xMax ?? 20;
      return makeBounds(x0, -20, x1, 20);
    }
    default:
      return null;
  }
}

/** Compute the union bounding box across all valid selected shape indices. */
export function computeSelectionBounds(
  shapes: readonly SketchShape[],
  selectedIndices: readonly number[],
): Bounds2D | null {
  const acc = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (let i = 0; i < selectedIndices.length; i++) {
    const sh = shapes[selectedIndices[i]];
    if (!sh) continue;
    const b = computeShapeBounds(sh);
    if (!b) continue;
    includePt(acc, b.minX, b.minY);
    includePt(acc, b.maxX, b.maxY);
  }
  return Number.isFinite(acc.minX) ? makeBounds(acc.minX, acc.minY, acc.maxX, acc.maxY) : null;
}

function testSingleShapeHit(sh: SketchShape, point: P2, tolMm: number): boolean {
  switch (sh.kind) {
    case 'circle':
      return Math.hypot(point[0] - sh.c[0], point[1] - sh.c[1]) <= sh.r + tolMm;
    case 'rectangle': {
      const b = computeShapeBounds(sh);
      return Boolean(
        b &&
          point[0] >= b.minX - tolMm &&
          point[0] <= b.maxX + tolMm &&
          point[1] >= b.minY - tolMm &&
          point[1] <= b.maxY + tolMm,
      );
    }
    case 'slot':
      return distToSegment(point, sh.a, sh.b) <= sh.r + tolMm;
    case 'polygon': {
      const n = sh.points.length;
      if (n === 0) return false;
      const segCount = sh.closed ? n : n - 1;
      const hasCurves = Boolean(
        sh.bulges?.some(b => Math.abs(b) > 1e-5) || sh.beziers?.some(Boolean),
      );
      const sampledRing: P2[] | null = sh.closed && hasCurves ? [] : null;
      for (let k = 0; k < segCount; k++) {
        const a = sh.points[k];
        const b = sh.points[(k + 1) % n];
        const bez = sh.beziers?.[k];
        if (bez && wellFormedBezierSegment(bez)) {
          const steps = 20;
          let prev: P2 = [a[0], a[1]];
          if (sampledRing) sampledRing.push(prev);
          for (let s = 1; s <= steps; s++) {
            const cur = evaluateCubicBezier2D(a, bez.cp1, bez.cp2, b, s / steps);
            if (distToSegment(point, prev, cur) <= tolMm) return true;
            if (sampledRing && s < steps) sampledRing.push(cur);
            prev = cur;
          }
          continue;
        }
        const bulge = sh.bulges?.[k] ?? 0;
        if (Math.abs(bulge) > 1e-5) {
          const arcPts = sampleBulgeArcPoints(a, b, bulge, 24);
          for (let s = 0; s < arcPts.length - 1; s++) {
            if (distToSegment(point, arcPts[s], arcPts[s + 1]) <= tolMm) return true;
            if (sampledRing) sampledRing.push(arcPts[s]);
          }
        } else {
          if (distToSegment(point, a, b) <= tolMm) return true;
          if (sampledRing) sampledRing.push([a[0], a[1]]);
        }
      }
      if (sh.closed && n >= 3) {
        if (sampledRing && sampledRing.length >= 3 && pointInRing(point, sampledRing)) return true;
        if (pointInRing(point, sh.points)) return true;
      }
      return false;
    }
    case 'bezier': {
      if (sh.poles.length < 2) return false;
      const steps = 24;
      let prev = sampleGeneralBezierPoint(sh.poles, 0);
      for (let s = 1; s <= steps; s++) {
        const cur = sampleGeneralBezierPoint(sh.poles, s / steps);
        if (distToSegment(point, prev, cur) <= tolMm) return true;
        prev = cur;
      }
      return false;
    }
    case 'text':
    case 'equation-curve': {
      const b = computeShapeBounds(sh);
      return Boolean(
        b &&
          point[0] >= b.minX - tolMm &&
          point[0] <= b.maxX + tolMm &&
          point[1] >= b.minY - tolMm &&
          point[1] <= b.maxY + tolMm,
      );
    }
    default:
      return false;
  }
}

/**
 * Exact 2D hit-test across `SketchShape[]` by fill or stroke (including bulged circular arcs
 * and exact cubic Bézier polygon edges). Checks `preferredIndices` first when supplied.
 */
export function hitTestSketchShape(
  shapes: readonly SketchShape[],
  point: P2,
  tolMm = 3.0,
  preferredIndices?: readonly number[],
): number | null {
  if (preferredIndices && preferredIndices.length > 0) {
    for (let k = preferredIndices.length - 1; k >= 0; k--) {
      const idx = preferredIndices[k];
      const sh = shapes[idx];
      if (sh && testSingleShapeHit(sh, point, tolMm)) return idx;
    }
  }
  for (let i = shapes.length - 1; i >= 0; i--) {
    const sh = shapes[i];
    if (sh && testSingleShapeHit(sh, point, tolMm)) return i;
  }
  return null;
}

// ---- Exact Analytic 2D Affine Transforms ---------------------------------------------------------------

function mapBezierSegments(
  beziers: readonly (SketchBezierSegment | null)[] | undefined,
  mapPt: (p: readonly [number, number]) => [number, number],
): readonly (SketchBezierSegment | null)[] | undefined {
  if (!beziers) return undefined;
  return beziers.map(seg => (seg ? { cp1: mapPt(seg.cp1), cp2: mapPt(seg.cp2) } : null));
}

/** Translate any `SketchShape` analytically by `(dx, dy)` in mm. */
export function translateShape(shape: SketchShape, dx: number, dy: number): SketchShape {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return shape;
  if (Math.abs(dx) < EPS && Math.abs(dy) < EPS) return shape;
  const move = (p: readonly [number, number]): [number, number] => [cleanZero(p[0] + dx), cleanZero(p[1] + dy)];
  switch (shape.kind) {
    case 'circle':
      return { ...shape, c: move(shape.c) };
    case 'rectangle':
      return { ...shape, a: move(shape.a), b: move(shape.b) };
    case 'slot':
      return { ...shape, a: move(shape.a), b: move(shape.b) };
    case 'polygon':
      return {
        ...shape,
        points: shape.points.map(move),
        ...(shape.beziers ? { beziers: mapBezierSegments(shape.beziers, move) } : {}),
        ...(shape.circles ? { circles: shape.circles.map(c => ({ ...c, c: move(c.c) })) } : {}),
        ...(shape.spline ? { spline: { ...shape.spline, fit: shape.spline.fit.map(move) } } : {}),
        ...(shape.ellipse ? { ellipse: { ...shape.ellipse, center: move(shape.ellipse.center) } } : {}),
      };
    case 'bezier':
      return { ...shape, poles: shape.poles.map(move) };
    case 'text':
      return { ...shape, at: move(shape.at) };
    default:
      return shape;
  }
}

export function translateSelectedShapes(
  shapes: readonly SketchShape[],
  selectedIndices: readonly number[],
  dx: number,
  dy: number,
): SketchShape[] {
  const sel = new Set(selectedIndices);
  return shapes.map((sh, i) => (sel.has(i) ? translateShape(sh, dx, dy) : sh));
}

/**
 * Uniformly scale a `SketchShape` by `factor` around `anchor`, preserving exact analytic
 * `circle` radius, `slot` radius, `ellipse` semi-axes, `text` size, `bulges` (scaling every arc radius
 * by exact `factor`), and `Polygon.beziers` handles.
 */
export function scaleShapeProportionally(
  shape: SketchShape,
  factor: number,
  anchor: P2,
): SketchShape {
  if (!Number.isFinite(factor) || factor <= 0 || !isFinitePt(anchor)) return shape;
  if (Math.abs(factor - 1) < EPS) return shape;
  const mapPt = (p: readonly [number, number]): [number, number] => [
    cleanZero(anchor[0] + (p[0] - anchor[0]) * factor),
    cleanZero(anchor[1] + (p[1] - anchor[1]) * factor),
  ];
  switch (shape.kind) {
    case 'circle':
      return { ...shape, c: mapPt(shape.c), r: Math.max(1e-4, shape.r * factor), expressions: undefined };
    case 'rectangle':
      return { ...shape, a: mapPt(shape.a), b: mapPt(shape.b), expressions: undefined };
    case 'slot':
      return { ...shape, a: mapPt(shape.a), b: mapPt(shape.b), r: Math.max(1e-4, shape.r * factor), expressions: undefined };
    case 'polygon':
      return {
        ...shape,
        points: shape.points.map(mapPt),
        ...(shape.beziers ? { beziers: mapBezierSegments(shape.beziers, mapPt) } : {}),
        lengths: undefined,
        radii: undefined,
        expressions: undefined,
        ...(shape.circles ? { circles: shape.circles.map(c => ({ ...c, c: mapPt(c.c), r: Math.max(1e-4, c.r * factor) })) } : {}),
        ...(shape.spline ? { spline: { ...shape.spline, fit: shape.spline.fit.map(mapPt) } } : {}),
        ...(shape.ellipse
          ? {
              ellipse: {
                ...shape.ellipse,
                center: mapPt(shape.ellipse.center),
                rx: Math.max(1e-4, shape.ellipse.rx * factor),
                ry: Math.max(1e-4, shape.ellipse.ry * factor),
              },
            }
          : {}),
      };
    case 'bezier':
      return { ...shape, poles: shape.poles.map(mapPt) };
    case 'text':
      return { ...shape, at: mapPt(shape.at), size: Math.max(0.5, shape.size * factor) };
    default:
      return shape;
  }
}

export function scaleShapesProportionally(
  shapes: readonly SketchShape[],
  selectedIndices: readonly number[],
  factor: number,
  anchor?: P2,
): SketchShape[] {
  if (!Number.isFinite(factor) || factor <= 0 || selectedIndices.length === 0) return [...shapes];
  const box = computeSelectionBounds(shapes, selectedIndices);
  if (!box) return [...shapes];
  const pivot: P2 = anchor ?? [box.cx, box.cy];
  const sel = new Set(selectedIndices);
  return shapes.map((sh, i) => (sel.has(i) ? scaleShapeProportionally(sh, factor, pivot) : sh));
}

/** Scale a `SketchShape` from `baseBox` into `nextBox`, preserving parametric `circle` / `slot` / `ellipse`. */
export function scaleShapeFromBox(
  shape: SketchShape,
  baseBox: Bounds2D,
  nextBox: Bounds2D,
): SketchShape {
  if (!isFiniteBox(baseBox) || !isFiniteBox(nextBox)) return shape;
  const baseW = Number.isFinite(baseBox.width) ? baseBox.width : baseBox.maxX - baseBox.minX;
  const baseH = Number.isFinite(baseBox.height) ? baseBox.height : baseBox.maxY - baseBox.minY;
  const nextW = Number.isFinite(nextBox.width) ? nextBox.width : nextBox.maxX - nextBox.minX;
  const nextH = Number.isFinite(nextBox.height) ? nextBox.height : nextBox.maxY - nextBox.minY;
  if (!Number.isFinite(baseW) || !Number.isFinite(baseH) || !Number.isFinite(nextW) || !Number.isFinite(nextH)) {
    return shape;
  }
  const sx = baseW > EPS ? nextW / baseW : 1;
  const sy = baseH > EPS ? nextH / baseH : 1;
  const mapPt = (p: readonly [number, number]): [number, number] => [
    cleanZero(nextBox.minX + (baseW > EPS ? ((p[0] - baseBox.minX) / baseW) * nextW : 0)),
    cleanZero(nextBox.minY + (baseH > EPS ? ((p[1] - baseBox.minY) / baseH) * nextH : 0)),
  ];

  switch (shape.kind) {
    case 'circle': {
      const wChanged = Math.abs(nextW - baseW) > 1e-6;
      const hChanged = Math.abs(nextH - baseH) > 1e-6;
      const scaleFactor = wChanged && !hChanged ? sx : hChanged && !wChanged ? sy : (sx + sy) * 0.5;
      return { ...shape, c: mapPt(shape.c), r: Math.max(1e-4, shape.r * scaleFactor), expressions: undefined };
    }
    case 'rectangle':
      return { ...shape, a: mapPt(shape.a), b: mapPt(shape.b), expressions: undefined };
    case 'slot': {
      const sAvg = (sx + sy) * 0.5;
      return { ...shape, a: mapPt(shape.a), b: mapPt(shape.b), r: Math.max(1e-4, shape.r * sAvg), expressions: undefined };
    }
    case 'polygon': {
      const sAvg = (sx + sy) * 0.5;
      return {
        ...shape,
        points: shape.points.map(mapPt),
        ...(shape.beziers ? { beziers: mapBezierSegments(shape.beziers, mapPt) } : {}),
        lengths: undefined,
        radii: undefined,
        expressions: undefined,
        ...(shape.circles ? { circles: shape.circles.map(c => ({ ...c, c: mapPt(c.c), r: Math.max(1e-4, c.r * sAvg) })) } : {}),
        ...(shape.spline ? { spline: { ...shape.spline, fit: shape.spline.fit.map(mapPt) } } : {}),
        ...(shape.ellipse
          ? {
              ellipse: {
                ...shape.ellipse,
                center: mapPt(shape.ellipse.center),
                rx: Math.max(1e-4, shape.ellipse.rx * sx),
                ry: Math.max(1e-4, shape.ellipse.ry * sy),
              },
            }
          : {}),
      };
    }
    case 'bezier':
      return { ...shape, poles: shape.poles.map(mapPt) };
    case 'text': {
      const wChanged = Math.abs(nextBox.width - baseBox.width) > 1e-6;
      const hChanged = Math.abs(nextBox.height - baseBox.height) > 1e-6;
      const scaleFactor = wChanged && !hChanged ? sx : hChanged && !wChanged ? sy : (sx + sy) * 0.5;
      return { ...shape, at: [nextBox.minX, nextBox.minY], size: Math.max(0.5, shape.size * scaleFactor) };
    }
    default:
      return shape;
  }
}

/** Rotate any `SketchShape` analytically by `angleDeg` around `center`. */
export function rotateShapeAround(shape: SketchShape, center: P2, angleDeg: number): SketchShape {
  if (!isFinitePt(center) || !Number.isFinite(angleDeg) || Math.abs(angleDeg) < 1e-9) return shape;
  const rotKind = classifyRotationAngle(angleDeg);
  const rad = (angleDeg * Math.PI) / 180;
  const cosA = rotKind === 'identity' ? 1 : rotKind === 'half' ? -1 : rotKind === 'ccw90' || rotKind === 'cw90' ? 0 : Math.cos(rad);
  const sinA = rotKind === 'ccw90' ? 1 : rotKind === 'cw90' ? -1 : rotKind === 'identity' || rotKind === 'half' ? 0 : Math.sin(rad);
  const rot = (p: readonly [number, number]): [number, number] => {
    const dx = p[0] - center[0];
    const dy = p[1] - center[1];
    return [cleanZero(center[0] + dx * cosA - dy * sinA), cleanZero(center[1] + dx * sinA + dy * cosA)];
  };
  const isRightAngle = rotKind !== 'oblique';

  switch (shape.kind) {
    case 'circle':
      return { ...shape, c: rot(shape.c) };
    case 'rectangle': {
      const b = computeShapeBounds(shape);
      if (!b) return shape;
      const corners: [number, number][] = [
        [b.minX, b.minY],
        [b.maxX, b.minY],
        [b.maxX, b.maxY],
        [b.minX, b.maxY],
      ];
      const rotated = corners.map(rot);
      if (isRightAngle) {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (let i = 0; i < rotated.length; i++) {
          const [x, y] = rotated[i];
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
        return { ...shape, a: [minX, minY], b: [maxX, maxY], expressions: undefined };
      }
      return {
        kind: 'polygon',
        points: rotated,
        closed: true,
        ...(shape.construction ? { construction: true } : {}),
      };
    }
    case 'slot':
      return { ...shape, a: rot(shape.a), b: rot(shape.b) };
    case 'polygon': {
      const nextHv = transformHvForRotation(shape.hv, angleDeg);
      const nextRules = transformRulesForRotation(shape.rules, angleDeg, rot);
      return {
        ...shape,
        points: shape.points.map(rot),
        ...(shape.beziers ? { beziers: mapBezierSegments(shape.beziers, rot) } : {}),
        ...(shape.hv !== undefined ? { hv: nextHv } : {}),
        ...(shape.rules !== undefined ? { rules: nextRules } : {}),
        ...(shape.circles ? { circles: shape.circles.map(c => ({ ...c, c: rot(c.c) })) } : {}),
        ...(shape.spline ? { spline: { ...shape.spline, fit: shape.spline.fit.map(rot) } } : {}),
        ...(shape.ellipse
          ? { ellipse: { ...shape.ellipse, center: rot(shape.ellipse.center), angle: cleanZero(shape.ellipse.angle + angleDeg) } }
          : {}),
      };
    }
    case 'bezier':
      return { ...shape, poles: shape.poles.map(rot) };
    case 'text':
      return { ...shape, at: rot(shape.at), angle: (shape.angle ?? 0) + angleDeg };
    default:
      return shape;
  }
}

export function rotateSelectedShapes(
  shapes: readonly SketchShape[],
  selectedIndices: readonly number[],
  center: P2,
  angleDeg: number,
): SketchShape[] {
  const sel = new Set(selectedIndices);
  return shapes.map((sh, i) => (sel.has(i) ? rotateShapeAround(sh, center, angleDeg) : sh));
}

/** Flip a single `SketchShape` across a vertical (`'horizontal'` mirror) or horizontal (`'vertical'` mirror) axis through `center`. */
export function flipShapeAcrossAxis(
  shape: SketchShape,
  axis: 'horizontal' | 'vertical',
  center: P2,
): SketchShape {
  if (!isFinitePt(center)) return shape;
  const flipPt = (p: readonly [number, number]): [number, number] =>
    axis === 'horizontal'
      ? [cleanZero(2 * center[0] - p[0]), p[1]]
      : [p[0], cleanZero(2 * center[1] - p[1])];

  switch (shape.kind) {
    case 'circle':
      return { ...shape, c: flipPt(shape.c) };
    case 'rectangle': {
      const a = flipPt(shape.a);
      const b = flipPt(shape.b);
      return {
        ...shape,
        a: [Math.min(a[0], b[0]), Math.min(a[1], b[1])],
        b: [Math.max(a[0], b[0]), Math.max(a[1], b[1])],
      };
    }
    case 'slot':
      return { ...shape, a: flipPt(shape.a), b: flipPt(shape.b) };
    case 'polygon': {
      const mirrorDir: readonly [number, number] = axis === 'horizontal' ? [0, 1] : [1, 0];
      const nextRules = transformRulesForMirror(shape.rules, 'hv', mirrorDir, flipPt);
      return {
        ...shape,
        points: shape.points.map(flipPt),
        ...(shape.bulges ? { bulges: shape.bulges.map(b => cleanZero(-b)) } : {}),
        ...(shape.beziers ? { beziers: mapBezierSegments(shape.beziers, flipPt) } : {}),
        ...(shape.hv ? { hv: { h: [...shape.hv.h], v: [...shape.hv.v] } } : {}),
        ...(shape.rules !== undefined ? { rules: nextRules } : {}),
        ...(shape.circles ? { circles: shape.circles.map(c => ({ ...c, c: flipPt(c.c) })) } : {}),
        ...(shape.spline ? { spline: { ...shape.spline, fit: shape.spline.fit.map(flipPt) } } : {}),
        ...(shape.ellipse
          ? {
              ellipse: {
                ...shape.ellipse,
                center: flipPt(shape.ellipse.center),
                angle: cleanZero(axis === 'horizontal' ? 180 - shape.ellipse.angle : -shape.ellipse.angle),
              },
            }
          : {}),
      };
    }
    case 'bezier':
      return { ...shape, poles: shape.poles.map(flipPt) };
    case 'text':
      return { ...shape, at: flipPt(shape.at) };
    default:
      return shape;
  }
}

export function flipSelectedShapes(
  shapes: readonly SketchShape[],
  selectedIndices: readonly number[],
  axis: 'horizontal' | 'vertical',
): SketchShape[] {
  const box = computeSelectionBounds(shapes, selectedIndices);
  if (!box) return [...shapes];
  const center: P2 = [box.cx, box.cy];
  const sel = new Set(selectedIndices);
  return shapes.map((sh, i) => (sel.has(i) ? flipShapeAcrossAxis(sh, axis, center) : sh));
}
