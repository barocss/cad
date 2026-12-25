// Associative Circular Sketch Pattern (#3493).
//
// Generates exact polar-patterned sketch instances around a 2D center point with:
// - `count` total instances (including seed ordinal 0),
// - `equalSpacing` over `totalAngleDeg` (default 360°) OR explicit `stepAngleDeg`,
// - `clockwise` direction toggle,
// - `skipOrdinals` to omit specific 1-based patterned copies (e.g. `[2, 4]`),
// - deterministic fresh entity IDs via `withIds` while preserving exact circular arcs (`bulges`).
import { withIds } from './entityIds';
import {
  transformHvForRotation,
  transformRulesForRotation,
} from './internal/transformConstraints';
import type { SketchShape } from './types';

export type Point2 = readonly [number, number];

export interface CircularPatternSpec {
  /** Optional stable pattern identifier (e.g. `cpat_1`). */
  readonly id?: string;
  /** Entity/side IDs identifying seed shapes (matches any `shape.ids` entry). */
  readonly seedIds: readonly string[];
  /** Polar pattern rotation center in sketch-plane mm coordinates. */
  readonly center: Point2;
  /** Total number of instances including the seed (must be integer >= 2). */
  readonly count: number;
  /** Total angular span in degrees (default 360). Used when `equalSpacing !== false`. */
  readonly totalAngleDeg?: number;
  /** Explicit per-instance angular step in degrees. Used when `equalSpacing === false`. */
  readonly stepAngleDeg?: number;
  /** Distribute instances evenly across `totalAngleDeg` (default true). */
  readonly equalSpacing?: boolean;
  /** 1-based instance ordinals (`1 .. count - 1`) to omit from generated copies. */
  readonly skipOrdinals?: readonly number[];
  /** When true, rotate clockwise (negative mathematical angle); default false (CCW). */
  readonly clockwise?: boolean;
}

export interface CircularPatternInstance {
  /** 1-based ordinal in the polar array (`1 .. count - 1`; ordinal `0` is the seed). */
  readonly ordinal: number;
  /** Signed rotation angle in degrees applied to the seed. */
  readonly angleDeg: number;
  /** Primary ID of the originating seed shape. */
  readonly sourceSeedId: string;
  /** Newly rotated sketch shape with freshly allocated side IDs. */
  readonly shape: SketchShape;
}

export type CircularPatternRefusalCode =
  | 'INVALID_COUNT'
  | 'INVALID_ANGLE'
  | 'INVALID_CENTER'
  | 'NO_SEEDS'
  | 'ALL_SKIPPED';

export type CircularPatternResult =
  | {
      readonly ok: true;
      readonly patternId: string;
      readonly anglesDeg: readonly number[];
      readonly skippedOrdinals: readonly number[];
      readonly instances: readonly CircularPatternInstance[];
      readonly shapes: readonly SketchShape[];
    }
  | {
      readonly ok: false;
      readonly code: CircularPatternRefusalCode;
      readonly reason: string;
    };

const DEG_TO_RAD = Math.PI / 180;
const EPS = 1e-12;
export const CIRCULAR_PATTERN_MAX_COUNT = 360;

function isFinitePoint2(p: Point2 | undefined): p is Point2 {
  return Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
}

function cleanZero(v: number): number {
  return Math.abs(v) < 1e-13 ? 0 : v;
}

/** Rotates a 2D point around `center` by `angleRad` (CCW positive). */
export function rotatePointAround(
  point: Point2,
  center: Point2,
  angleRad: number,
): [number, number] {
  if (!isFinitePoint2(point)) {
    throw new RangeError(`rotatePointAround: point must be a finite 2D point [x, y] (got ${String(point)}).`);
  }
  if (!isFinitePoint2(center)) {
    throw new RangeError(`rotatePointAround: center must be a finite 2D point [x, y] (got ${String(center)}).`);
  }
  if (!Number.isFinite(angleRad)) {
    throw new RangeError(`rotatePointAround: angleRad must be a finite number (got ${String(angleRad)}).`);
  }
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const dx = point[0] - center[0];
  const dy = point[1] - center[1];
  return [
    cleanZero(center[0] + dx * c - dy * s),
    cleanZero(center[1] + dx * s + dy * c),
  ];
}

function rectangleToPolygonCorners(a: Point2, b: Point2): [number, number][] {
  return [
    [a[0], a[1]],
    [b[0], a[1]],
    [b[0], b[1]],
    [a[0], b[1]],
  ];
}

/**
 * Rotates a `SketchShape` around `center` by `angleRad` (CCW positive),
 * stripping source `ids` so freshly allocated IDs can be assigned by `withIds`.
 * Rectangles rotated by non-zero angles are converted to exact closed 4-vertex polygons
 * so orientation is preserved without axis-aligned distortion.
 */
export function rotateSketchShape(
  shape: SketchShape,
  center: Point2,
  angleRad: number,
): SketchShape {
  if (!isFinitePoint2(center) || !Number.isFinite(angleRad)) {
    return shape;
  }
  const baseFlags: { construction?: true } = shape.construction ? { construction: true } : {};

  if (shape.kind === 'circle') {
    return {
      kind: 'circle',
      c: rotatePointAround(shape.c, center, angleRad),
      r: shape.r,
      ...baseFlags,
    };
  }

  if (shape.kind === 'slot') {
    return {
      kind: 'slot',
      a: rotatePointAround(shape.a, center, angleRad),
      b: rotatePointAround(shape.b, center, angleRad),
      r: shape.r,
      ...baseFlags,
    };
  }

  if (shape.kind === 'rectangle') {
    const corners = rectangleToPolygonCorners(shape.a, shape.b).map((pt) =>
      rotatePointAround(pt, center, angleRad),
    );
    return {
      kind: 'polygon',
      points: corners,
      closed: true,
      ...baseFlags,
    };
  }

  if (shape.kind === 'polygon') {
    const angleDeg = angleRad / DEG_TO_RAD;
    const rotPt = (pt: Point2): [number, number] => rotatePointAround(pt, center, angleRad);
    const rotatedPoints = shape.points.map(rotPt);
    const rotatedBeziers = shape.beziers
      ? shape.beziers.map((bz) => (bz
          ? {
              cp1: rotPt(bz.cp1),
              cp2: rotPt(bz.cp2),
            }
          : null))
      : undefined;
    const rotatedCircles = shape.circles
      ? shape.circles.map((circle) => ({
          c: rotPt(circle.c),
          r: circle.r,
        }))
      : undefined;
    const rotatedSpline = shape.spline
      ? { ...shape.spline, fit: shape.spline.fit.map(rotPt) }
      : undefined;
    const rotatedEllipse = shape.ellipse
      ? {
          ...shape.ellipse,
          center: rotPt(shape.ellipse.center),
          angle: cleanZero(shape.ellipse.angle + angleDeg),
        }
      : undefined;
    const rotatedHv = transformHvForRotation(shape.hv, angleDeg);
    const rotatedRules = transformRulesForRotation(shape.rules, angleDeg, rotPt);
    return {
      kind: 'polygon',
      points: rotatedPoints,
      closed: shape.closed,
      ...(shape.bulges ? { bulges: [...shape.bulges] } : {}),
      ...(rotatedBeziers ? { beziers: rotatedBeziers } : {}),
      ...(shape.lengths ? { lengths: { ...shape.lengths } } : {}),
      ...(shape.radii ? { radii: { ...shape.radii } } : {}),
      ...(shape.tangents ? { tangents: [...shape.tangents] } : {}),
      ...(shape.equalRadii ? { equalRadii: shape.equalRadii.map(([x, y]) => [x, y] as [number, number]) } : {}),
      ...(shape.concentric ? { concentric: shape.concentric.map(([x, y]) => [x, y] as [number, number]) } : {}),
      ...(rotatedHv ? { hv: rotatedHv } : {}),
      ...(rotatedRules ? { rules: rotatedRules } : {}),
      ...(shape.fromSpline ? { fromSpline: true as const } : {}),
      ...(rotatedSpline ? { spline: rotatedSpline } : {}),
      ...(shape.fromEllipse ? { fromEllipse: true as const } : {}),
      ...(rotatedEllipse ? { ellipse: rotatedEllipse } : {}),
      ...(rotatedCircles ? { circles: rotatedCircles } : {}),
      ...baseFlags,
    };
  }

  if (shape.kind === 'bezier') {
    return {
      kind: 'bezier',
      poles: shape.poles.map((pt) => rotatePointAround(pt, center, angleRad)),
      ...baseFlags,
    };
  }

  if (shape.kind === 'text') {
    return {
      ...shape,
      ids: undefined,
      at: rotatePointAround(shape.at, center, angleRad),
      angle: (shape.angle ?? 0) + angleRad / DEG_TO_RAD,
    };
  }

  return {
    ...shape,
    ids: undefined,
  };
}

/**
 * Computes signed rotation angles (in degrees) for ordinals `1 .. count - 1`.
 * For full-circle equal spacing (`totalAngleDeg === 360`), step is `360 / count` so the
 * last copy does not overlap the seed at `0°`. For partial-arc equal spacing (`totalAngleDeg < 360`),
 * step is `totalAngleDeg / (count - 1)` so the last copy lands exactly on `totalAngleDeg`.
 */
export function computeCircularPatternAngles(spec: CircularPatternSpec): readonly number[] {
  if (!isFinitePoint2(spec.center)) {
    throw new RangeError(`computeCircularPatternAngles: center must be a finite 2D point [x, y] (got ${String(spec.center)}).`);
  }
  if (!Number.isFinite(spec.count)) {
    throw new RangeError(`computeCircularPatternAngles: count must be a finite number (got ${String(spec.count)}).`);
  }
  const count = Math.trunc(spec.count);
  if (count < 2) return [];
  if (count > CIRCULAR_PATTERN_MAX_COUNT) {
    throw new RangeError(`computeCircularPatternAngles: count must be <= ${CIRCULAR_PATTERN_MAX_COUNT} (got ${String(spec.count)}).`);
  }
  const equalSpacing = spec.equalSpacing !== false;
  const sign = spec.clockwise ? -1 : 1;

  let stepDeg: number;
  if (equalSpacing) {
    const total = spec.totalAngleDeg ?? 360;
    if (!Number.isFinite(total)) {
      throw new RangeError(`computeCircularPatternAngles: totalAngleDeg must be a finite number (got ${String(total)}).`);
    }
    const isFullCircle = Math.abs(Math.abs(total) - 360) <= 1e-9;
    stepDeg = isFullCircle ? total / count : total / (count - 1);
  } else {
    const step = spec.stepAngleDeg ?? 0;
    if (!Number.isFinite(step)) {
      throw new RangeError(`computeCircularPatternAngles: stepAngleDeg must be a finite number (got ${String(step)}).`);
    }
    stepDeg = step;
  }

  const angles: number[] = [];
  for (let ordinal = 1; ordinal < count; ordinal++) {
    angles.push(cleanZero(sign * stepDeg * ordinal));
  }
  return angles;
}

function shapeMatchesSeeds(shape: SketchShape, seedSet: ReadonlySet<string>): boolean {
  if (!shape.ids || shape.ids.length === 0) return false;
  for (const id of shape.ids) {
    if (seedSet.has(id)) return true;
  }
  return false;
}

/**
 * Validates a circular pattern specification against the current sketch shapes.
 * Returns `null` when valid, or an explainable refusal payload otherwise.
 */
export function validateCircularPattern(
  shapes: readonly SketchShape[],
  spec: CircularPatternSpec,
): { readonly code: CircularPatternRefusalCode; readonly reason: string } | null {
  if (!isFinitePoint2(spec.center)) {
    return {
      code: 'INVALID_CENTER',
      reason: 'Circular pattern center must be a finite 2D point [x, y].',
    };
  }
  if (!Number.isInteger(spec.count) || spec.count < 2 || spec.count > CIRCULAR_PATTERN_MAX_COUNT) {
    return {
      code: 'INVALID_COUNT',
      reason: `Circular pattern count must be an integer in 2..${CIRCULAR_PATTERN_MAX_COUNT} (got ${String(spec.count)}).`,
    };
  }
  const equalSpacing = spec.equalSpacing !== false;
  if (equalSpacing) {
    const total = spec.totalAngleDeg ?? 360;
    if (!Number.isFinite(total) || total <= EPS || total > 360 + 1e-6) {
      return {
        code: 'INVALID_ANGLE',
        reason: `Equal-spacing totalAngleDeg must be in (0, 360] (got ${String(total)}).`,
      };
    }
  } else {
    const step = spec.stepAngleDeg;
    if (step === undefined || !Number.isFinite(step) || Math.abs(step) <= EPS) {
      return {
        code: 'INVALID_ANGLE',
        reason: `Explicit stepAngleDeg must be a non-zero finite angle (got ${String(step)}).`,
      };
    }
  }
  if (!spec.seedIds || spec.seedIds.length === 0) {
    return {
      code: 'NO_SEEDS',
      reason: 'Select at least one sketch entity ID to circular-pattern.',
    };
  }
  const tagged = withIds(shapes);
  const seedSet = new Set(spec.seedIds);
  const matched = tagged.filter((s) => shapeMatchesSeeds(s, seedSet));
  if (matched.length === 0) {
    return {
      code: 'NO_SEEDS',
      reason: `No sketch shapes matched seedIds [${spec.seedIds.join(', ')}].`,
    };
  }
  const skipSet = new Set(
    (spec.skipOrdinals ?? []).filter((n) => Number.isInteger(n) && n >= 1 && n < spec.count),
  );
  if (skipSet.size >= spec.count - 1) {
    return {
      code: 'ALL_SKIPPED',
      reason: 'All patterned instances were skipped; leave at least one unskipped ordinal.',
    };
  }
  return null;
}

/**
 * Applies an associative circular sketch pattern to the selected seed shapes,
 * returning all generated instances (with fresh stable side IDs) and the full updated shape list.
 */
export function applyCircularSketchPattern(
  shapes: readonly SketchShape[],
  spec: CircularPatternSpec,
): CircularPatternResult {
  const refusal = validateCircularPattern(shapes, spec);
  if (refusal) {
    return { ok: false, code: refusal.code, reason: refusal.reason };
  }

  const tagged = withIds(shapes);
  const seedSet = new Set(spec.seedIds);
  const seeds = tagged.filter((s) => shapeMatchesSeeds(s, seedSet));
  const angles = computeCircularPatternAngles(spec);
  const skipSet = new Set(
    (spec.skipOrdinals ?? []).filter((n) => Number.isInteger(n) && n >= 1 && n < spec.count),
  );
  const skippedOrdinals = [...skipSet].sort((a, b) => a - b);

  const generatedRaw: SketchShape[] = [];
  const generatedMeta: { ordinal: number; angleDeg: number; sourceSeedId: string }[] = [];

  for (let i = 0; i < angles.length; i++) {
    const ordinal = i + 1;
    if (skipSet.has(ordinal)) continue;
    const angleDeg = angles[i];
    const angleRad = angleDeg * DEG_TO_RAD;
    for (const seed of seeds) {
      generatedRaw.push(rotateSketchShape(seed, spec.center, angleRad));
      generatedMeta.push({
        ordinal,
        angleDeg,
        sourceSeedId: seed.ids?.[0] ?? '',
      });
    }
  }

  const combined = withIds([...tagged, ...generatedRaw]);
  const assignedGenerated = combined.slice(tagged.length);
  const instances: CircularPatternInstance[] = assignedGenerated.map((shape, idx) => ({
    ordinal: generatedMeta[idx].ordinal,
    angleDeg: generatedMeta[idx].angleDeg,
    sourceSeedId: generatedMeta[idx].sourceSeedId,
    shape,
  }));

  return {
    ok: true,
    patternId: spec.id ?? 'cpat_1',
    anglesDeg: angles,
    skippedOrdinals,
    instances,
    shapes: combined,
  };
}
