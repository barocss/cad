// Associative 2D Sketch Mirror about a centerline axis (#3484).
//
// Reflects sketch entities across an arbitrary 2D centerline `[a, b]` while flipping arc bulge
// signs cleanly, handling oblique rectangle reflections as exact 4-point polygons, assigning
// fresh unique side IDs, and supporting associative recomputation when the source or axis moves.

import type { XY as P2 } from '../doc/drawingTypes';
import { withIds } from './entityIds';
import { transformRulesForMirror } from './internal/transformConstraints';
import type { SketchShape } from './types';

export interface MirrorAxis2D {
  readonly a: P2;
  readonly b: P2;
}

export interface SketchMirrorRelation {
  readonly id: string;
  readonly sourceShapeIndex: number;
  readonly mirroredShapeIndex: number;
  readonly axis: MirrorAxis2D;
}

export interface MirrorShapesOptions {
  readonly axis: MirrorAxis2D;
  readonly shapeIndices?: readonly number[];
  /** When true (default), keeps source shapes and appends mirrored copies. When false, replaces in-place. */
  readonly copy?: boolean;
  /** Optional prefix for generated associative mirror relation IDs. */
  readonly relationIdPrefix?: string;
}

export type MirrorShapesResult =
  | {
      readonly shapes: SketchShape[];
      readonly mirroredIndices: readonly number[];
      readonly relations: readonly SketchMirrorRelation[];
    }
  | { readonly error: string };

const AXIS_EPS = 1e-9;

function axisUnitDirection(axis: MirrorAxis2D): readonly [number, number] | null {
  if (
    !Number.isFinite(axis.a[0]) || !Number.isFinite(axis.a[1]) ||
    !Number.isFinite(axis.b[0]) || !Number.isFinite(axis.b[1])
  ) {
    return null;
  }
  const dx = axis.b[0] - axis.a[0];
  const dy = axis.b[1] - axis.a[1];
  const len = Math.hypot(dx, dy);
  if (!Number.isFinite(len) || !(len > AXIS_EPS)) return null;
  return [dx / len, dy / len];
}

/**
 * Reflects a 2D point across the infinite line passing through `axis.a` and `axis.b`.
 */
export function reflectPointAcrossAxis(p: P2, axis: MirrorAxis2D): P2 {
  const dir = axisUnitDirection(axis);
  if (!dir) return [p[0], p[1]];
  const [ux, uy] = dir;
  const rx = p[0] - axis.a[0];
  const ry = p[1] - axis.a[1];
  const proj = rx * ux + ry * uy;
  const fx = axis.a[0] + proj * ux;
  const fy = axis.a[1] + proj * uy;
  return [2 * fx - p[0], 2 * fy - p[1]];
}

function classifyAxisOrientation(dir: readonly [number, number]): 'hv' | 'diag' | 'oblique' {
  const ax = Math.abs(dir[0]);
  const ay = Math.abs(dir[1]);
  if (ax < 1e-6 || ay < 1e-6) return 'hv';
  if (Math.abs(ax - ay) < 1e-6) return 'diag';
  return 'oblique';
}

function mirrorSingleShape(
  shape: SketchShape,
  axis: MirrorAxis2D,
  dir: readonly [number, number],
  preserveIds: boolean,
): SketchShape {
  const axisKind = classifyAxisOrientation(dir);
  const baseMeta = {
    ...(shape.construction ? { construction: true as const } : {}),
    ...(preserveIds && shape.ids ? { ids: [...shape.ids] } : {}),
    ...(shape.dimHints ? { dimHints: { ...shape.dimHints } } : {}),
    ...(shape.pendingParams
      ? { pendingParams: Object.fromEntries(Object.entries(shape.pendingParams).map(([k, v]) => [k, { ...v }])) }
      : {}),
  };

  if (shape.kind === 'rectangle') {
    if (axisKind === 'hv' || axisKind === 'diag') {
      const a = reflectPointAcrossAxis(shape.a, axis);
      const b = reflectPointAcrossAxis(shape.b, axis);
      return {
        kind: 'rectangle',
        a,
        b,
        ...(shape.expressions ? { expressions: { ...shape.expressions } } : {}),
        ...baseMeta,
      };
    }
    const corners: P2[] = [
      reflectPointAcrossAxis(shape.a, axis),
      reflectPointAcrossAxis([shape.b[0], shape.a[1]], axis),
      reflectPointAcrossAxis(shape.b, axis),
      reflectPointAcrossAxis([shape.a[0], shape.b[1]], axis),
    ];
    return {
      kind: 'polygon',
      points: corners,
      closed: true,
      ...baseMeta,
    };
  }

  if (shape.kind === 'circle') {
    return {
      kind: 'circle',
      c: reflectPointAcrossAxis(shape.c, axis),
      r: shape.r,
      ...(shape.expressions ? { expressions: { ...shape.expressions } } : {}),
      ...baseMeta,
    };
  }

  if (shape.kind === 'slot') {
    return {
      kind: 'slot',
      a: reflectPointAcrossAxis(shape.a, axis),
      b: reflectPointAcrossAxis(shape.b, axis),
      r: shape.r,
      ...(shape.expressions ? { expressions: { ...shape.expressions } } : {}),
      ...baseMeta,
    };
  }

  if (shape.kind === 'bezier') {
    return {
      kind: 'bezier',
      poles: shape.poles.map(pt => reflectPointAcrossAxis(pt, axis)),
      ...baseMeta,
    };
  }

  if (shape.kind === 'polygon') {
    const mapPt = (pt: readonly [number, number]): [number, number] => reflectPointAcrossAxis([pt[0], pt[1]], axis);
    const points = shape.points.map(pt => reflectPointAcrossAxis(pt, axis));
    // Reflection reverses orientation, so every circular arc bulge negates.
    const bulges = shape.bulges ? shape.bulges.map(b => (b === 0 ? 0 : -b)) : undefined;
    const beziers = shape.beziers
      ? shape.beziers.map(bz => (bz
          ? { cp1: reflectPointAcrossAxis(bz.cp1, axis), cp2: reflectPointAcrossAxis(bz.cp2, axis) }
          : null))
      : undefined;
    const circles = shape.circles
      ? shape.circles.map(c => ({ c: reflectPointAcrossAxis(c.c, axis), r: c.r }))
      : undefined;
    const spline = shape.spline
      ? { ...shape.spline, fit: shape.spline.fit.map(pt => reflectPointAcrossAxis(pt, axis)) }
      : undefined;
    const axisAngleDeg = (Math.atan2(dir[1], dir[0]) * 180) / Math.PI;
    const ellipse = shape.ellipse
      ? {
          ...shape.ellipse,
          center: reflectPointAcrossAxis(shape.ellipse.center, axis),
          angle: Math.abs(2 * axisAngleDeg - shape.ellipse.angle) < 1e-13 ? 0 : 2 * axisAngleDeg - shape.ellipse.angle,
        }
      : undefined;
    let hv: { h: number[]; v: number[] } | undefined;
    if (shape.hv) {
      if (axisKind === 'hv') hv = { h: [...shape.hv.h], v: [...shape.hv.v] };
      else if (axisKind === 'diag') hv = { h: [...shape.hv.v], v: [...shape.hv.h] };
    }
    const rules = transformRulesForMirror(shape.rules, axisKind, dir, mapPt);
    return {
      kind: 'polygon',
      points,
      closed: shape.closed,
      ...(bulges ? { bulges } : {}),
      ...(beziers ? { beziers } : {}),
      ...(shape.lengths ? { lengths: { ...shape.lengths } } : {}),
      ...(shape.radii ? { radii: { ...shape.radii } } : {}),
      ...(shape.tangents ? { tangents: [...shape.tangents] } : {}),
      ...(shape.expressions ? { expressions: { ...shape.expressions } } : {}),
      ...(shape.equalRadii ? { equalRadii: shape.equalRadii.map(([x, y]) => [x, y] as [number, number]) } : {}),
      ...(shape.concentric ? { concentric: shape.concentric.map(([x, y]) => [x, y] as [number, number]) } : {}),
      ...(hv ? { hv } : {}),
      ...(rules ? { rules } : {}),
      ...(shape.fromRectangle && (axisKind === 'hv' || axisKind === 'diag') ? { fromRectangle: true as const } : {}),
      ...(shape.fromSpline ? { fromSpline: true as const } : {}),
      ...(spline ? { spline } : {}),
      ...(shape.fromEllipse ? { fromEllipse: true as const } : {}),
      ...(ellipse ? { ellipse } : {}),
      ...(circles ? { circles } : {}),
      ...(preserveIds && shape.circleIds ? { circleIds: [...shape.circleIds] } : {}),
      ...baseMeta,
    };
  }

  if (shape.kind === 'text') {
    return {
      ...shape,
      at: reflectPointAcrossAxis(shape.at, axis),
      ...baseMeta,
    };
  }

  // equation-curve: preserve definition metadata
  return { ...shape, ...baseMeta };
}

/**
 * Mirrors selected sketch shapes across a centerline axis, returning updated shapes,
 * mirrored shape indices, and associative mirror relations.
 */
export function mirrorSketchShapes(
  shapes: readonly SketchShape[],
  options: MirrorShapesOptions,
): MirrorShapesResult {
  const dir = axisUnitDirection(options.axis);
  if (!dir) {
    return { error: 'Mirror axis must have non-zero length.' };
  }
  const indices = options.shapeIndices
    ? [...new Set(options.shapeIndices)].filter(i => Number.isInteger(i) && i >= 0 && i < shapes.length)
    : shapes.map((_, i) => i);
  if (indices.length === 0) {
    return { error: 'Select at least one sketch shape to mirror.' };
  }

  const copy = options.copy ?? true;
  const prefix = options.relationIdPrefix ?? 'mirror';
  const next: SketchShape[] = [...shapes];
  const mirroredIndices: number[] = [];
  const relations: SketchMirrorRelation[] = [];

  for (let k = 0; k < indices.length; k++) {
    const srcIdx = indices[k];
    const mirrored = mirrorSingleShape(shapes[srcIdx], options.axis, dir, !copy);
    if (copy) {
      const dstIdx = next.length;
      next.push(mirrored);
      mirroredIndices.push(dstIdx);
      relations.push({
        id: `${prefix}_${srcIdx}_${dstIdx}`,
        sourceShapeIndex: srcIdx,
        mirroredShapeIndex: dstIdx,
        axis: { a: [...options.axis.a], b: [...options.axis.b] },
      });
    } else {
      next[srcIdx] = mirrored;
      mirroredIndices.push(srcIdx);
    }
  }

  const finalized = copy ? withIds(next) : next;
  return { shapes: finalized, mirroredIndices, relations };
}

/**
 * Recomputes an associative mirrored shape in-place from its updated source shape (or updated axis),
 * preserving the mirrored entity's existing side IDs for stable downstream TNP references.
 */
export function recomputeAssociativeMirror(
  shapes: readonly SketchShape[],
  relation: SketchMirrorRelation,
  updatedAxis?: MirrorAxis2D,
): { readonly shapes: SketchShape[] } | { readonly error: string } {
  const axis = updatedAxis ?? relation.axis;
  const dir = axisUnitDirection(axis);
  if (!dir) return { error: 'Mirror axis must have non-zero length.' };
  const src = shapes[relation.sourceShapeIndex];
  const dst = shapes[relation.mirroredShapeIndex];
  if (!src || !dst) return { error: 'Associative mirror references a missing shape index.' };

  const recomputed = mirrorSingleShape(src, axis, dir, false);
  const preserved: SketchShape = {
    ...recomputed,
    ...(dst.ids ? { ids: [...dst.ids] } : {}),
    ...(recomputed.kind === 'polygon' && dst.kind === 'polygon' && dst.circleIds
      ? { circleIds: [...dst.circleIds] }
      : {}),
  };
  const out = [...shapes];
  out[relation.mirroredShapeIndex] = preserved;
  return { shapes: out };
}
