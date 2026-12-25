// Sketch Copy/Paste & Construction (`X`) Toggle Polish (#3484).
//
// Deep-clones selected sketch entities with bounding-box anchor computation, translates pasted
// entities by an offset or target anchor with fresh unique side IDs, and provides standard CAD
// `X`-key construction-geometry toggling across arbitrary sketch selections.

import type { XY as P2 } from '../doc/drawingTypes';
import { cubicBezierBounds } from './bezier';
import { withIds } from './entityIds';
import type { SketchShape } from './types';

export interface SketchClipboardPayload {
  readonly version: 1;
  readonly shapes: readonly SketchShape[];
  readonly anchor: P2;
}

export interface PasteSketchOptions {
  /** Explicit translation vector `[dx, dy]` (mm). Ignored if `targetAnchor` is provided. */
  readonly offset?: P2;
  /** Places the clipboard's bounding-box `anchor` at `targetAnchor` (mm). */
  readonly targetAnchor?: P2;
}

export interface PasteSketchResult {
  readonly shapes: SketchShape[];
  readonly pastedIndices: readonly number[];
}

export interface ToggleConstructionResult {
  readonly shapes: SketchShape[];
  readonly constructionCount: number;
  readonly profileCount: number;
}

function collectShapePoints(shape: SketchShape, out: P2[]): void {
  if (shape.kind === 'rectangle') {
    out.push(shape.a, shape.b);
  } else if (shape.kind === 'circle') {
    out.push([shape.c[0] - shape.r, shape.c[1] - shape.r], [shape.c[0] + shape.r, shape.c[1] + shape.r]);
  } else if (shape.kind === 'slot') {
    out.push(
      [shape.a[0] - shape.r, shape.a[1] - shape.r],
      [shape.a[0] + shape.r, shape.a[1] + shape.r],
      [shape.b[0] - shape.r, shape.b[1] - shape.r],
      [shape.b[0] + shape.r, shape.b[1] + shape.r],
    );
  } else if (shape.kind === 'polygon') {
    for (const pt of shape.points) out.push(pt);
    if (shape.beziers) {
      const n = shape.points.length;
      const segCount = shape.closed ? n : Math.max(0, n - 1);
      for (let i = 0; i < segCount; i++) {
        const bz = shape.beziers[i];
        if (!bz) continue;
        const b = cubicBezierBounds(shape.points[i], bz.cp1, bz.cp2, shape.points[(i + 1) % n]);
        out.push(b.min, b.max);
      }
    }
    for (const c of shape.circles ?? []) {
      out.push([c.c[0] - c.r, c.c[1] - c.r], [c.c[0] + c.r, c.c[1] + c.r]);
    }
  } else if (shape.kind === 'bezier') {
    for (const pt of shape.poles) out.push(pt);
  } else if (shape.kind === 'text') {
    out.push(shape.at);
  }
}

function computeShapesAnchor(shapes: readonly SketchShape[]): P2 {
  const pts: P2[] = [];
  for (const s of shapes) collectShapePoints(s, pts);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let count = 0;
  for (const [x, y] of pts) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    count++;
  }
  if (count === 0) return [0, 0];
  return [0.5 * (minX + maxX), 0.5 * (minY + maxY)];
}

function translatePoint(p: P2, dx: number, dy: number): P2 {
  return [p[0] + dx, p[1] + dy];
}

function cloneAndTranslateShape(shape: SketchShape, dx: number, dy: number): SketchShape {
  const constructionMeta = shape.construction ? { construction: true as const } : {};

  if (shape.kind === 'rectangle') {
    return {
      kind: 'rectangle',
      a: translatePoint(shape.a, dx, dy),
      b: translatePoint(shape.b, dx, dy),
      ...(shape.expressions ? { expressions: { ...shape.expressions } } : {}),
      ...constructionMeta,
    };
  }
  if (shape.kind === 'circle') {
    return {
      kind: 'circle',
      c: translatePoint(shape.c, dx, dy),
      r: shape.r,
      ...(shape.expressions ? { expressions: { ...shape.expressions } } : {}),
      ...constructionMeta,
    };
  }
  if (shape.kind === 'slot') {
    return {
      kind: 'slot',
      a: translatePoint(shape.a, dx, dy),
      b: translatePoint(shape.b, dx, dy),
      r: shape.r,
      ...(shape.expressions ? { expressions: { ...shape.expressions } } : {}),
      ...constructionMeta,
    };
  }
  if (shape.kind === 'bezier') {
    return {
      kind: 'bezier',
      poles: shape.poles.map(pt => translatePoint(pt, dx, dy)),
      ...constructionMeta,
    };
  }
  if (shape.kind === 'polygon') {
    const beziers = shape.beziers
      ? shape.beziers.map(bz => (bz
          ? { cp1: translatePoint(bz.cp1, dx, dy), cp2: translatePoint(bz.cp2, dx, dy) }
          : null))
      : undefined;
    const rules = shape.rules
      ? shape.rules.map(rule => (
          rule.kind === 'fix'
            ? { ...rule, at: translatePoint(rule.at, dx, dy) }
            : { ...rule }
        ))
      : undefined;
    return {
      kind: 'polygon',
      points: shape.points.map(pt => translatePoint(pt, dx, dy)),
      closed: shape.closed,
      ...(shape.bulges ? { bulges: [...shape.bulges] } : {}),
      ...(beziers ? { beziers } : {}),
      ...(shape.lengths ? { lengths: { ...shape.lengths } } : {}),
      ...(shape.radii ? { radii: { ...shape.radii } } : {}),
      ...(shape.tangents ? { tangents: [...shape.tangents] } : {}),
      ...(shape.equalRadii ? { equalRadii: shape.equalRadii.map(([x, y]) => [x, y] as [number, number]) } : {}),
      ...(shape.concentric ? { concentric: shape.concentric.map(([x, y]) => [x, y] as [number, number]) } : {}),
      ...(shape.hv ? { hv: { h: [...shape.hv.h], v: [...shape.hv.v] } } : {}),
      ...(rules ? { rules } : {}),
      ...(shape.fromEllipse ? { fromEllipse: true as const } : {}),
      ...(shape.ellipse ? { ellipse: { ...shape.ellipse, center: translatePoint(shape.ellipse.center, dx, dy) } } : {}),
      ...(shape.circles
        ? { circles: shape.circles.map(c => ({ c: translatePoint(c.c, dx, dy), r: c.r })) }
        : {}),
      ...constructionMeta,
    };
  }
  if (shape.kind === 'text') {
    return {
      ...shape,
      at: translatePoint(shape.at, dx, dy),
      ...constructionMeta,
    };
  }
  return { ...shape, ...constructionMeta };
}

/**
 * Copies the selected sketch entities into a serializable clipboard payload, stripping side IDs
 * so pasted copies always receive fresh unique IDs.
 */
export function copySketchEntities(
  shapes: readonly SketchShape[],
  indices?: readonly number[],
): SketchClipboardPayload {
  const picked = indices
    ? [...new Set(indices)].filter(i => Number.isInteger(i) && i >= 0 && i < shapes.length)
    : shapes.map((_, i) => i);
  const cloned = picked.map(i => cloneAndTranslateShape(shapes[i], 0, 0));
  return {
    version: 1,
    shapes: cloned,
    anchor: computeShapesAnchor(cloned),
  };
}

/**
 * Pastes a `SketchClipboardPayload` into `existingShapes` at `targetAnchor` or shifted by `offset`
 * (defaulting to `[10, 10]` mm), assigning fresh non-colliding side IDs.
 */
export function pasteSketchEntities(
  existingShapes: readonly SketchShape[],
  payload: SketchClipboardPayload,
  options: PasteSketchOptions = {},
): PasteSketchResult {
  if (payload.shapes.length === 0) {
    return { shapes: [...existingShapes], pastedIndices: [] };
  }
  let dx: number;
  let dy: number;
  if (options.targetAnchor) {
    if (
      !Number.isFinite(options.targetAnchor[0])
      || !Number.isFinite(options.targetAnchor[1])
      || !Number.isFinite(payload.anchor[0])
      || !Number.isFinite(payload.anchor[1])
    ) {
      return { shapes: [...existingShapes], pastedIndices: [] };
    }
    dx = options.targetAnchor[0] - payload.anchor[0];
    dy = options.targetAnchor[1] - payload.anchor[1];
  } else if (options.offset) {
    if (!Number.isFinite(options.offset[0]) || !Number.isFinite(options.offset[1])) {
      return { shapes: [...existingShapes], pastedIndices: [] };
    }
    dx = options.offset[0];
    dy = options.offset[1];
  } else {
    dx = 10;
    dy = 10;
  }
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
    return { shapes: [...existingShapes], pastedIndices: [] };
  }

  const startIdx = existingShapes.length;
  const pasted = payload.shapes.map(s => cloneAndTranslateShape(s, dx, dy));
  const merged = withIds([...existingShapes, ...pasted]);
  const pastedIndices = pasted.map((_, i) => startIdx + i);
  return { shapes: merged, pastedIndices };
}

/**
 * Toggles construction (`X`) state across the selected sketch indices.
 * If `forceState` is omitted: converts to profile when all selected shapes are already construction,
 * otherwise marks all selected shapes as `construction: true`.
 */
export function toggleConstructionEntities(
  shapes: readonly SketchShape[],
  indices: readonly number[],
  forceState?: boolean,
): ToggleConstructionResult {
  const valid = new Set(indices.filter(i => Number.isInteger(i) && i >= 0 && i < shapes.length));
  if (valid.size === 0) {
    let constructionCount = 0;
    for (const s of shapes) if (s.construction) constructionCount++;
    return { shapes: [...shapes], constructionCount, profileCount: shapes.length - constructionCount };
  }

  let allConstruction = true;
  for (const idx of valid) {
    if (!shapes[idx].construction) {
      allConstruction = false;
      break;
    }
  }
  const nextConstruction = forceState ?? !allConstruction;

  const out: SketchShape[] = shapes.map((s, idx) => {
    if (!valid.has(idx)) return s;
    if (nextConstruction) {
      return s.construction ? s : { ...s, construction: true as const };
    }
    if (!s.construction) return s;
    const copy = { ...s };
    delete copy.construction;
    return copy;
  });

  let constructionCount = 0;
  for (const s of out) if (s.construction) constructionCount++;
  return {
    shapes: out,
    constructionCount,
    profileCount: out.length - constructionCount,
  };
}
