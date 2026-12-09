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
export type DraggableSketchOutline = Polygon | SketchRectangle;

export function pointDragOutline(sketch: SketchState | null): DraggableSketchOutline | null {
  if (sketch?.tool !== 'select' || sketch.editDim || sketch.association || sketch.base || sketch.band ||
    sketch.anchor?.face?.linkSource) return null;
  if (sketch.shape?.kind === 'rectangle') {
    const [x0, y0] = sketch.shape.a, [x1, y1] = sketch.shape.b;
    return Number.isFinite(x0) && Number.isFinite(y0) && Number.isFinite(x1) && Number.isFinite(y1)
      && Math.abs(x1 - x0) > 1e-6 && Math.abs(y1 - y0) > 1e-6 ? sketch.shape : null;
  }
  return canDragOutlinePoint(sketch.shape) ? sketch.shape : null;
}

export function rectangleCorners(rect: SketchRectangle): [P2, P2, P2, P2] {
  const [x0, y0] = rect.a, [x1, y1] = rect.b;
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

export function outlineCornerPoint(outline: DraggableSketchOutline, point: number): P2 {
  if (outline.kind === 'rectangle') return rectangleCorners(outline)[point] ?? outline.a;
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
    : dragOutlinePoint(press.outline, press.point, target);
  if (next) press.last = next === press.outline ? undefined : next;
}
