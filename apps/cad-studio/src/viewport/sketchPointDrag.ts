import { CadNumericPolicy } from '@barocss/cad';
import { savedFilletRadius } from '@barocss/cad-model/sketch/filletEdit';
import type { P2 } from '@barocss/cad-model/sketch/profile';
import type { Polygon } from '@barocss/cad-model/sketch/rules';
import { canDragOutlinePoint, dragOutlinePoint } from '@barocss/cad-model/sketch/pointDrag';
import type { SketchShape, SketchState } from '@barocss/cad-model/sketch/types';
import type { CoordinateIntent } from '../sketch/coordinateFeedback';
import type { SketchAlignmentResult } from '../sketch/sketchAlignmentGuides';
import { snapTo } from './gizmo';

export type SketchRectangle = Extract<SketchShape, { kind: 'rectangle' }>;
export type SketchCircle = Extract<SketchShape, { kind: 'circle' }>;
export type DraggableSketchOutline = Polygon | SketchRectangle | SketchCircle;

export function pointDragOutline(sketch: SketchState | null): DraggableSketchOutline | null {
  if (sketch?.tool !== 'select' || sketch.editDim || sketch.association || sketch.band) return null;
  if (sketch.shape?.kind === 'rectangle') {
    const [x0, y0] = sketch.shape.a, [x1, y1] = sketch.shape.b;
    return Number.isFinite(x0) && Number.isFinite(y0) && Number.isFinite(x1) && Number.isFinite(y1)
      && Math.abs(x1 - x0) > 1e-6 && Math.abs(y1 - y0) > 1e-6 ? sketch.shape : null;
  }
  if (sketch.shape?.kind === 'circle') {
    const [cx, cy] = sketch.shape.c, r = sketch.shape.r;
    return Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(r) && r > 1e-6 ? sketch.shape : null;
  }
  return canDragOutlinePoint(sketch.shape) ? sketch.shape : null;
}

export function rectangleCorners(rect: SketchRectangle): [P2, P2, P2, P2] {
  const [x0, y0] = rect.a, [x1, y1] = rect.b;
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

export function outlineCornerPoint(outline: DraggableSketchOutline, point: number): P2 {
  if (outline.kind === 'rectangle') return rectangleCorners(outline)[point] ?? outline.a;
  if (outline.kind === 'circle') return point === 1 ? [outline.c[0] + outline.r, outline.c[1]] : outline.c;
  return outline.points[point];
}

export function hitRectangleCorner(
  rect: SketchRectangle,
  project: (u: number, v: number) => readonly number[],
  x: number,
  y: number,
  pointPx = 9,
): number | null {
  const corners = rectangleCorners(rect);
  let best: number | null = null;
  let bestD = pointPx;
  for (let i = 0; i < corners.length; i++) {
    const q = project(corners[i][0], corners[i][1]);
    const d = Math.hypot(q[0] - x, q[1] - y);
    if (d <= bestD) { bestD = d; best = i; }
  }
  return best;
}

function pointToSegmentDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Hit-test a Circle's center (0: move) or rim (1: resize radius) in viewport pixels. */
export function hitCircleHandle(
  circle: SketchCircle,
  project: (u: number, v: number) => readonly number[],
  x: number,
  y: number,
  pointPx = 9,
): 0 | 1 | null {
  const [cx, cy] = circle.c;
  const centerPx = project(cx, cy);
  if (Math.hypot(centerPx[0] - x, centerPx[1] - y) <= pointPx) return 0;
  const steps = 32;
  let prev = project(cx + circle.r, cy);
  let minRim = Infinity;
  for (let i = 1; i <= steps; i++) {
    const theta = (i / steps) * Math.PI * 2;
    const cur = project(cx + Math.cos(theta) * circle.r, cy + Math.sin(theta) * circle.r);
    const d = pointToSegmentDist(x, y, prev[0], prev[1], cur[0], cur[1]);
    if (d < minRim) minRim = d;
    prev = cur;
  }
  return minRim <= pointPx ? 1 : null;
}

export function dragCircleHandle(circle: SketchCircle, index: number, target: P2): SketchCircle | null {
  if ((index !== 0 && index !== 1) || !target.every(Number.isFinite)) return null;
  if (index === 0) {
    if (target[0] === circle.c[0] && target[1] === circle.c[1]) return circle;
    return { ...circle, c: [target[0], target[1]] };
  }
  const r = Math.hypot(target[0] - circle.c[0], target[1] - circle.c[1]);
  if (!Number.isFinite(r) || r < 0.5) return null;
  if (Math.abs(r - circle.r) < 1e-9) return circle;
  return { ...circle, r };
}

export function dragRectangleCorner(rect: SketchRectangle, index: number, target: P2): SketchRectangle | null {
  if (!Number.isInteger(index) || index < 0 || index > 3 || !target.every(Number.isFinite)) return null;
  let [x0, y0] = rect.a, [x1, y1] = rect.b;
  if (index === 0) { x0 = target[0]; y0 = target[1]; }
  else if (index === 1) { x1 = target[0]; y0 = target[1]; }
  else if (index === 2) { x1 = target[0]; y1 = target[1]; }
  else { x0 = target[0]; y1 = target[1]; }
  if (Math.abs(x1 - x0) < 0.1 || Math.abs(y1 - y0) < 0.1) return null;
  if (x0 === rect.a[0] && y0 === rect.a[1] && x1 === rect.b[0] && y1 === rect.b[1]) return rect;
  return { ...rect, a: [x0, y0], b: [x1, y1] };
}

/** Use the finite point-drag solve for a numeric coordinate on an original Fillet endpoint. */
export function resolveFilletPointCoordinate(sketch: SketchState | null, { source, point, axis, requested }: CoordinateIntent) {
  if (sketch?.shape !== source || source.kind !== 'polygon' || !Number.isInteger(point) || !Number.isFinite(requested)) return;
  const current = source.points[point], previous = (point - 1 + source.points.length) % source.points.length;
  if (!current || (!source.bulges?.[point] && !source.bulges?.[previous])) return;
  if (savedFilletRadius(source, point) === undefined && savedFilletRadius(source, previous) === undefined) return;
  if (pointDragOutline(sketch) !== source) return;
  if (current[axis] === requested) return source;
  const target: P2 = [...current];
  target[axis] = requested;
  const shape = dragOutlinePoint(source, point, target);
  // The pointer can project onto a free axis. A typed coordinate must reach its own value.
  return shape && Math.abs(shape.points[point][axis] - requested) <= CadNumericPolicy.linearTolerance ? shape : null;
}

export interface SketchPointPress {
  owner: SketchState;
  outline: DraggableSketchOutline;
  point: number;
  pointer: number;
  frame: string;
  pixel: P2;
  at: P2;
  active: boolean;
  target?: P2;
  last?: DraggableSketchOutline;
}

export function advanceSketchPointPress(
  press: SketchPointPress,
  pixel: P2,
  at: P2,
  step: number,
  fine: boolean,
  alignment?: SketchAlignmentResult | null,
) {
  if (!press.active && Math.hypot(pixel[0] - press.pixel[0], pixel[1] - press.pixel[1]) <= 5) return;
  press.active = true;
  const grid = fine ? Math.max(0.001, step / 10) : Math.max(0.001, step);
  if (press.outline.kind === 'circle' && press.point === 1) {
    const [cx, cy] = press.outline.c;
    const rawR = Math.hypot(at[0] - cx, at[1] - cy);
    const snappedR = Math.max(0.5, snapTo(rawR, grid));
    const target: P2 = [cx + snappedR, cy];
    if (press.target?.[0] === target[0] && press.target[1] === target[1]) return;
    press.target = target;
    const next = dragCircleHandle(press.outline, 1, target);
    if (next) press.last = next === press.outline ? undefined : next;
    return;
  }
  const from = outlineCornerPoint(press.outline, press.point);
  const target: P2 = [
    alignment?.vertical ? alignment.point[0] : from[0] + snapTo(at[0] - press.at[0], grid),
    alignment?.horizontal ? alignment.point[1] : from[1] + snapTo(at[1] - press.at[1], grid),
  ];
  if (press.target?.[0] === target[0] && press.target[1] === target[1]) return;
  press.target = target;
  if (target[0] === from[0] && target[1] === from[1]) { press.last = undefined; return; }
  const next = press.outline.kind === 'rectangle'
    ? dragRectangleCorner(press.outline, press.point, target)
    : press.outline.kind === 'circle'
      ? dragCircleHandle(press.outline, press.point, target)
      : dragOutlinePoint(press.outline, press.point, target);
  if (next) press.last = next === press.outline ? undefined : next;
}
