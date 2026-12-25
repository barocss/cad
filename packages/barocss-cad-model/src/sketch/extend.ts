// Extend-to-Next sketch operation (#3484).
//
// Builds on `trim.ts`'s exact line/arc crossing engine (`extendAt` / `extendPreview`) to provide
// programmatic endpoint-targeted extend-to-next (`start`, `end`, or `both`) for daily-driver
// parametric sketch workflows.

import type { XY as P2 } from '../doc/drawingTypes';
import { wellFormedBezierSegment } from './bezier';
import { extendAt, extendPreview } from './trim';
import type { SketchShape } from './types';

export { extendAt, extendPreview } from './trim';

export type ExtendEndSelection = 'start' | 'end' | 'both';

export interface ExtendToNextOptions {
  readonly shapeIndex: number;
  readonly end?: ExtendEndSelection;
  readonly tolerance?: number;
  readonly protectedShapes?: ReadonlySet<SketchShape>;
}

export type ExtendToNextResult =
  | { readonly shapes: SketchShape[]; readonly extendedEnds: readonly ('start' | 'end')[] }
  | { readonly error: string };

function endpointOfOpenPolygon(
  shape: SketchShape | undefined,
  which: 'start' | 'end',
): P2 | null {
  if (!shape || shape.kind !== 'polygon' || shape.closed || shape.points.length < 2) {
    return null;
  }
  const pt = which === 'start' ? shape.points[0] : shape.points[shape.points.length - 1];
  return [pt[0], pt[1]];
}

function isBezierEndSegment(
  shape: SketchShape | undefined,
  which: 'start' | 'end',
): boolean {
  if (!shape || shape.kind !== 'polygon' || shape.closed || shape.points.length < 2) {
    return false;
  }
  const segIdx = which === 'start' ? 0 : shape.points.length - 2;
  return wellFormedBezierSegment(shape.beziers?.[segIdx]);
}

/**
 * Extends an open polygon/line/arc entity at `shapeIndex` to the nearest forward intersection
 * boundary in `shapes`. Supports `'start'`, `'end'`, or `'both'` endpoints.
 */
export function extendToNext(
  shapes: readonly SketchShape[],
  options: ExtendToNextOptions,
): ExtendToNextResult {
  const { shapeIndex, end = 'end', tolerance = 1e-3, protectedShapes } = options;
  if (!Number.isInteger(shapeIndex) || shapeIndex < 0 || shapeIndex >= shapes.length) {
    return { error: `Invalid sketch shape index: ${shapeIndex}` };
  }
  const target = shapes[shapeIndex];
  if (protectedShapes?.has(target)) {
    return { error: 'Cannot extend a protected sketch shape.' };
  }
  if (target.kind !== 'polygon' || target.closed || target.points.length < 2) {
    return { error: 'Extend-to-Next requires an open line or arc polyline.' };
  }

  const order: readonly ('start' | 'end')[] = end === 'both' ? ['start', 'end'] : [end];
  let current: SketchShape[] = [...shapes];
  const extendedEnds: ('start' | 'end')[] = [];
  let lastError = 'No forward boundary crossing found to extend onto.';

  for (const which of order) {
    const curTarget = current[shapeIndex];
    if (isBezierEndSegment(curTarget, which)) {
      lastError = 'Cannot extend a cubic Bézier segment.';
      if (end !== 'both') return { error: lastError };
      continue;
    }
    const pt = endpointOfOpenPolygon(curTarget, which);
    if (!pt) continue;
    const step = extendAt(current, pt, tolerance, protectedShapes);
    if ('error' in step) {
      lastError = step.error;
      if (end !== 'both') return step;
      continue;
    }
    current = step.shapes;
    extendedEnds.push(which);
  }

  if (extendedEnds.length === 0) {
    return { error: lastError };
  }
  return { shapes: current, extendedEnds };
}

/**
 * Computes the preview polyline for extending an open polygon endpoint without mutating `shapes`.
 */
export function previewExtendToNext(
  shapes: readonly SketchShape[],
  shapeIndex: number,
  which: 'start' | 'end' = 'end',
  tolerance = 1e-3,
  protectedShapes?: ReadonlySet<SketchShape>,
): P2[] | null {
  if (isBezierEndSegment(shapes[shapeIndex], which)) return null;
  const pt = endpointOfOpenPolygon(shapes[shapeIndex], which);
  if (!pt) return null;
  return extendPreview([...shapes], pt, tolerance, protectedShapes);
}
