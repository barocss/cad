// Associative 2D Sketch Patterns (Linear 1D/2D Grid & Circular Polar) for `@barocss/cad-model`.
//
// Pure, immutable, framework-free associative pattern engine:
// - Stores parametric `SketchPatternGroup` definitions (`kind: 'linear' | 'circular'`).
// - Reuses exact analytic 2D transforms (`rotateSketchShape`, `rotatePointAround`,
//   `computeCircularPatternAngles`, `transformRulesForRotation`) so `Polygon.beziers`,
//   `bulges`, `ellipse.angle`, `hv`, `rules`, and 2-vertex curved loops are preserved exactly.
// - Assigns deterministic instance IDs (`pat_<id>_<instanceIdx>_<sourceIdx>`) so downstream
//   3D features and topology tags remain stable across source edits and syncs.
// - Supports create, topological chained sync, parameter update, explode, and delete with
//   strict bounds validation, cycle rejection, non-finite input refusal, and zero input mutation.

import type {
  Pt2,
  SketchCircularPatternGroup,
  SketchLinearPatternGroup,
  SketchPatternGroup,
} from '../doc/sketchTypes';
import { cubicBezierBounds } from './bezier';
import {
  computeCircularPatternAngles,
  rotatePointAround,
  rotateSketchShape,
} from './circularPattern';
import { sidesOf, withIds } from './entityIds';
import { transformRulesForRotation } from './internal/transformConstraints';
import type { SketchShape } from './types';

export type {
  Pt2,
  SketchCircularPatternGroup,
  SketchLinearPatternGroup,
  SketchPatternGroup,
} from '../doc/sketchTypes';

export const ASSOCIATIVE_PATTERN_MIN_COUNT = 1;
export const ASSOCIATIVE_PATTERN_CIRCULAR_MIN_COUNT = 2;
export const ASSOCIATIVE_PATTERN_MAX_COUNT = 64;
export const ASSOCIATIVE_PATTERN_MAX_CHAIN_DEPTH = 16;

const DEG_TO_RAD = Math.PI / 180;
const EPS = 1e-12;
const PATTERN_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

export interface LinearAssociativePatternSpec {
  readonly kind: 'linear';
  readonly id?: string;
  readonly sourceShapeIds: readonly string[];
  /** Number of instances along primary axis (1..64, including source at (0, 0)). */
  readonly count1: number;
  /** Spacing along primary axis in mm. */
  readonly spacing1: number;
  /** Primary axis direction in degrees (CCW from +X, default 0). */
  readonly angle1Deg?: number;
  /** Number of instances along secondary axis (1..64, default 1). */
  readonly count2?: number;
  /** Spacing along secondary axis in mm (default 0). */
  readonly spacing2?: number;
  /** Secondary axis direction in degrees (CCW from +X, default 90). */
  readonly angle2Deg?: number;
  /** 1-based linear indices (`i * count2 + j`, skipping 0 = source) to omit. */
  readonly skipIndices?: readonly number[];
}

export interface CircularAssociativePatternSpec {
  readonly kind: 'circular';
  readonly id?: string;
  readonly sourceShapeIds: readonly string[];
  /** Polar rotation center in sketch-plane mm coordinates. */
  readonly center: Pt2;
  /** Total number of instances including source (2..64). */
  readonly count: number;
  /** Total angular span in degrees (default 360, in [-360, 360], non-zero). */
  readonly totalAngleDeg?: number;
  /** Distribute instances evenly across `totalAngleDeg` (default true). */
  readonly equalSpacing?: boolean;
  /** Explicit per-instance angular step in degrees (used when `equalSpacing === false`). */
  readonly stepAngleDeg?: number;
  /** Rotate each instance around `center` (default true); when false, translate only. */
  readonly rotateInstances?: boolean;
  /** 1-based instance indices (`1..count-1`; 0 = source) to omit. */
  readonly skipIndices?: readonly number[];
}

export type AssociativeSketchPatternSpec =
  | LinearAssociativePatternSpec
  | CircularAssociativePatternSpec;

export type AssociativeLinearPatternPatch = Partial<
  Pick<
    SketchLinearPatternGroup,
    | 'sourceShapeIds'
    | 'count1'
    | 'spacing1'
    | 'angle1Deg'
    | 'count2'
    | 'spacing2'
    | 'angle2Deg'
    | 'skipIndices'
  >
>;

export type AssociativeCircularPatternPatch = Partial<
  Pick<
    SketchCircularPatternGroup,
    | 'sourceShapeIds'
    | 'center'
    | 'count'
    | 'totalAngleDeg'
    | 'equalSpacing'
    | 'stepAngleDeg'
    | 'rotateInstances'
    | 'skipIndices'
  >
>;

export type AssociativeSketchPatternPatch =
  | AssociativeLinearPatternPatch
  | AssociativeCircularPatternPatch;

export type AssociativePatternRefusalCode =
  | 'INVALID_PATTERN_ID'
  | 'DUPLICATE_PATTERN_ID'
  | 'PATTERN_NOT_FOUND'
  | 'INVALID_COUNT'
  | 'INVALID_SPACING'
  | 'INVALID_ANGLE'
  | 'INVALID_CENTER'
  | 'INVALID_SKIP_INDICES'
  | 'NO_SOURCES'
  | 'INVALID_SOURCE_GEOMETRY'
  | 'CYCLE_DETECTED'
  | 'MAX_CHAIN_DEPTH'
  | 'ALL_SKIPPED';

export type AssociativePatternMutationResult =
  | {
      readonly ok: true;
      readonly shapes: SketchShape[];
      readonly patterns: SketchPatternGroup[];
      readonly patternId: string;
    }
  | {
      readonly ok: false;
      readonly code: AssociativePatternRefusalCode;
      readonly reason: string;
    };

export interface SyncAssociativePatternsResult {
  readonly shapes: SketchShape[];
  readonly patterns: SketchPatternGroup[];
  readonly prunedPatternIds: string[];
}

export interface ExplodeAssociativePatternResult {
  readonly shapes: SketchShape[];
  readonly patterns: SketchPatternGroup[];
  readonly exploded: boolean;
}

export interface DeleteAssociativePatternResult {
  readonly shapes: SketchShape[];
  readonly patterns: SketchPatternGroup[];
  readonly deleted: boolean;
}

function cleanZero(v: number): number {
  return Math.abs(v) < 1e-13 ? 0 : v;
}

function isFinitePt2(p: Pt2 | undefined): p is Pt2 {
  return Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
}

function translatePt(p: Pt2, dx: number, dy: number): [number, number] {
  return [cleanZero(p[0] + dx), cleanZero(p[1] + dy)];
}

/** Deterministic primary ID for a generated associative pattern instance. */
export function associativePatternInstanceId(
  patternId: string,
  instanceIdx: number,
  sourceIdx: number,
): string {
  return `pat_${patternId}_${instanceIdx}_${sourceIdx}`;
}

function stampPatternInstanceIds(
  shape: SketchShape,
  patternId: string,
  instanceIdx: number,
  sourceIdx: number,
): SketchShape {
  const primary = associativePatternInstanceId(patternId, instanceIdx, sourceIdx);
  const sideCount = sidesOf(shape);
  const ids =
    sideCount <= 1
      ? [primary]
      : [primary, ...Array.from({ length: sideCount - 1 }, (_, k) => `${primary}_s${k + 1}`)];

  if (shape.kind === 'polygon' && shape.circles && shape.circles.length > 0) {
    const circleIds = shape.circles.map((_, cIdx) => `${primary}_c${cIdx}`);
    return { ...shape, ids, circleIds };
  }
  return { ...shape, ids };
}

function hasFiniteShapeGeometry(shape: SketchShape): boolean {
  switch (shape.kind) {
    case 'rectangle':
      return isFinitePt2(shape.a) && isFinitePt2(shape.b);
    case 'circle':
      return isFinitePt2(shape.c) && Number.isFinite(shape.r) && shape.r > 0;
    case 'slot':
      return isFinitePt2(shape.a) && isFinitePt2(shape.b) && Number.isFinite(shape.r) && shape.r > 0;
    case 'polygon':
      if (!Array.isArray(shape.points) || shape.points.length < 2) return false;
      for (const pt of shape.points) if (!isFinitePt2(pt)) return false;
      if (shape.bulges) {
        for (const b of shape.bulges) if (!Number.isFinite(b)) return false;
      }
      if (shape.beziers) {
        for (const bz of shape.beziers) {
          if (bz && (!isFinitePt2(bz.cp1) || !isFinitePt2(bz.cp2))) return false;
        }
      }
      if (shape.circles) {
        for (const c of shape.circles) {
          if (!isFinitePt2(c.c) || !Number.isFinite(c.r) || c.r <= 0) return false;
        }
      }
      if (shape.ellipse) {
        const e = shape.ellipse;
        if (
          !isFinitePt2(e.center) ||
          !Number.isFinite(e.rx) ||
          !Number.isFinite(e.ry) ||
          !Number.isFinite(e.angle)
        ) {
          return false;
        }
      }
      return true;
    case 'bezier':
      return Array.isArray(shape.poles) && shape.poles.length >= 2 && shape.poles.every(isFinitePt2);
    case 'text':
      return isFinitePt2(shape.at) && Number.isFinite(shape.size) && shape.size > 0;
    case 'equation-curve':
      return true;
  }
}

/**
 * Translates a `SketchShape` by `[dx, dy]` (mm), returning a deep-cloned shape with `ids`
 * stripped so deterministic fresh IDs can be stamped. Preserves `Polygon.beziers`, `bulges`,
 * `hv`, `rules`, `ellipse`, `spline`, `circles`, and 2-vertex curved loops exactly.
 */
export function translateSketchShape(shape: SketchShape, dx: number, dy: number): SketchShape {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return shape;
  const baseFlags: { construction?: true } = shape.construction ? { construction: true } : {};

  if (shape.kind === 'rectangle') {
    return {
      kind: 'rectangle',
      a: translatePt(shape.a, dx, dy),
      b: translatePt(shape.b, dx, dy),
      ...(shape.expressions ? { expressions: { ...shape.expressions } } : {}),
      ...baseFlags,
    };
  }

  if (shape.kind === 'circle') {
    return {
      kind: 'circle',
      c: translatePt(shape.c, dx, dy),
      r: shape.r,
      ...(shape.expressions ? { expressions: { ...shape.expressions } } : {}),
      ...baseFlags,
    };
  }

  if (shape.kind === 'slot') {
    return {
      kind: 'slot',
      a: translatePt(shape.a, dx, dy),
      b: translatePt(shape.b, dx, dy),
      r: shape.r,
      ...(shape.expressions ? { expressions: { ...shape.expressions } } : {}),
      ...baseFlags,
    };
  }

  if (shape.kind === 'bezier') {
    return {
      kind: 'bezier',
      poles: shape.poles.map((pt) => translatePt(pt, dx, dy)),
      ...baseFlags,
    };
  }

  if (shape.kind === 'polygon') {
    const mapPt = (pt: Pt2): [number, number] => translatePt(pt, dx, dy);
    const beziers = shape.beziers
      ? shape.beziers.map((bz) => (bz ? { cp1: mapPt(bz.cp1), cp2: mapPt(bz.cp2) } : null))
      : undefined;
    const rules = transformRulesForRotation(shape.rules, 0, mapPt);
    const spline = shape.spline
      ? {
          ...shape.spline,
          fit: shape.spline.fit.map(mapPt),
          ...(shape.spline.handles ? { handles: [...shape.spline.handles] } : {}),
        }
      : undefined;
    const ellipse = shape.ellipse
      ? { ...shape.ellipse, center: mapPt(shape.ellipse.center) }
      : undefined;
    const circles = shape.circles
      ? shape.circles.map((c) => ({ c: mapPt(c.c), r: c.r }))
      : undefined;
    return {
      kind: 'polygon',
      points: shape.points.map(mapPt),
      closed: shape.closed,
      ...(shape.bulges ? { bulges: [...shape.bulges] } : {}),
      ...(beziers ? { beziers } : {}),
      ...(shape.lengths ? { lengths: { ...shape.lengths } } : {}),
      ...(shape.radii ? { radii: { ...shape.radii } } : {}),
      ...(shape.tangents ? { tangents: [...shape.tangents] } : {}),
      ...(shape.equalRadii
        ? { equalRadii: shape.equalRadii.map(([x, y]) => [x, y] as [number, number]) }
        : {}),
      ...(shape.concentric
        ? { concentric: shape.concentric.map(([x, y]) => [x, y] as [number, number]) }
        : {}),
      ...(shape.hv ? { hv: { h: [...shape.hv.h], v: [...shape.hv.v] } } : {}),
      ...(rules ? { rules } : {}),
      ...(shape.fromRectangle ? { fromRectangle: true as const } : {}),
      ...(shape.fromSpline ? { fromSpline: true as const } : {}),
      ...(spline ? { spline } : {}),
      ...(shape.fromEllipse ? { fromEllipse: true as const } : {}),
      ...(ellipse ? { ellipse } : {}),
      ...(circles ? { circles } : {}),
      ...baseFlags,
    };
  }

  if (shape.kind === 'text') {
    return {
      ...shape,
      ids: undefined,
      at: translatePt(shape.at, dx, dy),
      ...baseFlags,
    };
  }

  return {
    ...shape,
    ids: undefined,
    ...baseFlags,
  };
}

function rotateShapeForPattern(shape: SketchShape, center: Pt2, angleDeg: number): SketchShape {
  const rotated = rotateSketchShape(shape, center, angleDeg * DEG_TO_RAD);
  if (
    shape.kind === 'polygon' &&
    rotated.kind === 'polygon' &&
    shape.spline?.handles &&
    rotated.spline
  ) {
    return {
      ...rotated,
      spline: {
        ...rotated.spline,
        handles: shape.spline.handles.map((h) => (typeof h === 'number' ? cleanZero(h + angleDeg) : h)),
      },
    };
  }
  return rotated;
}

function collectAnchorPoints(shape: SketchShape, out: [number, number][]): void {
  if (shape.kind === 'rectangle') {
    out.push([shape.a[0], shape.a[1]], [shape.b[0], shape.b[1]]);
  } else if (shape.kind === 'circle') {
    out.push(
      [shape.c[0] - shape.r, shape.c[1] - shape.r],
      [shape.c[0] + shape.r, shape.c[1] + shape.r],
    );
  } else if (shape.kind === 'slot') {
    out.push(
      [shape.a[0] - shape.r, shape.a[1] - shape.r],
      [shape.a[0] + shape.r, shape.a[1] + shape.r],
      [shape.b[0] - shape.r, shape.b[1] - shape.r],
      [shape.b[0] + shape.r, shape.b[1] + shape.r],
    );
  } else if (shape.kind === 'polygon') {
    for (const pt of shape.points) out.push([pt[0], pt[1]]);
    if (shape.beziers) {
      const n = shape.points.length;
      const segCount = shape.closed ? n : Math.max(0, n - 1);
      for (let i = 0; i < segCount; i++) {
        const bz = shape.beziers[i];
        if (!bz) continue;
        const b = cubicBezierBounds(shape.points[i], bz.cp1, bz.cp2, shape.points[(i + 1) % n]);
        out.push([b.min[0], b.min[1]], [b.max[0], b.max[1]]);
      }
    }
    for (const c of shape.circles ?? []) {
      out.push([c.c[0] - c.r, c.c[1] - c.r], [c.c[0] + c.r, c.c[1] + c.r]);
    }
  } else if (shape.kind === 'bezier') {
    for (const pt of shape.poles) out.push([pt[0], pt[1]]);
  } else if (shape.kind === 'text') {
    out.push([shape.at[0], shape.at[1]]);
  }
}

function computeSourceGroupAnchor(shapes: readonly SketchShape[]): [number, number] {
  const pts: [number, number][] = [];
  for (const s of shapes) collectAnchorPoints(s, pts);
  if (pts.length === 0) return [0, 0];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [cleanZero(0.5 * (minX + maxX)), cleanZero(0.5 * (minY + maxY))];
}

function nextAutoPatternId(existingPatterns: readonly SketchPatternGroup[]): string {
  let maxSeq = 0;
  const used = new Set<string>();
  for (const p of existingPatterns) {
    used.add(p.id);
    const m = /^p(\d+)$/.exec(p.id);
    if (m) maxSeq = Math.max(maxSeq, Number(m[1]));
  }
  let seq = maxSeq + 1;
  while (used.has(`p${seq}`)) seq++;
  return `p${seq}`;
}

function clonePatternGroup(p: SketchPatternGroup): SketchPatternGroup {
  if (p.kind === 'linear') {
    return {
      kind: 'linear',
      id: p.id,
      sourceShapeIds: [...p.sourceShapeIds],
      count1: p.count1,
      spacing1: p.spacing1,
      angle1Deg: p.angle1Deg,
      count2: p.count2,
      spacing2: p.spacing2,
      angle2Deg: p.angle2Deg,
      ...(p.skipIndices && p.skipIndices.length > 0 ? { skipIndices: [...p.skipIndices] } : {}),
      generatedShapeIds: [...p.generatedShapeIds],
    };
  }
  return {
    kind: 'circular',
    id: p.id,
    sourceShapeIds: [...p.sourceShapeIds],
    center: [p.center[0], p.center[1]],
    count: p.count,
    totalAngleDeg: p.totalAngleDeg,
    equalSpacing: p.equalSpacing,
    ...(p.stepAngleDeg !== undefined ? { stepAngleDeg: p.stepAngleDeg } : {}),
    rotateInstances: p.rotateInstances,
    ...(p.skipIndices && p.skipIndices.length > 0 ? { skipIndices: [...p.skipIndices] } : {}),
    generatedShapeIds: [...p.generatedShapeIds],
  };
}

function normalizeSkipIndices(
  raw: readonly number[] | undefined,
  maxInstanceIdx: number,
):
  | { readonly ok: true; readonly skipIndices: readonly number[] }
  | { readonly ok: false; readonly code: AssociativePatternRefusalCode; readonly reason: string } {
  if (!raw || raw.length === 0) return { ok: true, skipIndices: [] };
  const set = new Set<number>();
  for (const idx of raw) {
    if (typeof idx !== 'number' || !Number.isFinite(idx) || !Number.isInteger(idx)) {
      return {
        ok: false,
        code: 'INVALID_SKIP_INDICES',
        reason: `skipIndices must contain finite integers (got ${String(idx)}).`,
      };
    }
    if (idx >= 1 && idx <= maxInstanceIdx) {
      set.add(idx);
    }
  }
  if (set.size >= maxInstanceIdx) {
    return {
      ok: false,
      code: 'ALL_SKIPPED',
      reason: 'All patterned instances were skipped; leave at least one unskipped instance.',
    };
  }
  return { ok: true, skipIndices: [...set].sort((a, b) => a - b) };
}

function resolveCanonicalSourceIds(
  taggedShapes: readonly SketchShape[],
  rawSourceIds: readonly string[],
):
  | { readonly ok: true; readonly sourceShapeIds: string[]; readonly sources: SketchShape[] }
  | { readonly ok: false; readonly code: AssociativePatternRefusalCode; readonly reason: string } {
  if (!Array.isArray(rawSourceIds) || rawSourceIds.length === 0) {
    return {
      ok: false,
      code: 'NO_SOURCES',
      reason: 'Provide at least one sourceShapeId to create an associative sketch pattern.',
    };
  }

  const shapeByAnyId = new Map<string, SketchShape>();
  for (const shape of taggedShapes) {
    for (const id of shape.ids ?? []) {
      shapeByAnyId.set(id, shape);
    }
  }

  const seenPrimary = new Set<string>();
  const canonicalIds: string[] = [];
  const sources: SketchShape[] = [];
  for (const rawId of rawSourceIds) {
    if (typeof rawId !== 'string' || rawId.length === 0) {
      return {
        ok: false,
        code: 'NO_SOURCES',
        reason: 'sourceShapeIds must contain non-empty string IDs.',
      };
    }
    const found = shapeByAnyId.get(rawId);
    if (!found || !found.ids?.[0]) {
      return {
        ok: false,
        code: 'NO_SOURCES',
        reason: `No sketch shape matched sourceShapeId "${rawId}".`,
      };
    }
    if (!hasFiniteShapeGeometry(found)) {
      return {
        ok: false,
        code: 'INVALID_SOURCE_GEOMETRY',
        reason: `Source shape "${found.ids[0]}" contains non-finite or degenerate geometry.`,
      };
    }
    const primary = found.ids[0];
    if (!seenPrimary.has(primary)) {
      seenPrimary.add(primary);
      canonicalIds.push(primary);
      sources.push(found);
    }
  }

  return { ok: true, sourceShapeIds: canonicalIds, sources };
}

function validateAndBuildPatternGroup(
  patternId: string,
  spec: AssociativeSketchPatternSpec,
  canonicalSourceIds: readonly string[],
):
  | { readonly ok: true; readonly group: SketchPatternGroup }
  | { readonly ok: false; readonly code: AssociativePatternRefusalCode; readonly reason: string } {
  if (spec.kind === 'linear') {
    const count1 = spec.count1;
    const count2 = spec.count2 ?? 1;
    const spacing1 = spec.spacing1;
    const spacing2 = spec.spacing2 ?? 0;
    const angle1Deg = spec.angle1Deg ?? 0;
    const angle2Deg = spec.angle2Deg ?? 90;

    if (
      !Number.isInteger(count1) ||
      count1 < ASSOCIATIVE_PATTERN_MIN_COUNT ||
      count1 > ASSOCIATIVE_PATTERN_MAX_COUNT
    ) {
      return {
        ok: false,
        code: 'INVALID_COUNT',
        reason: `Linear pattern count1 must be an integer in ${ASSOCIATIVE_PATTERN_MIN_COUNT}..${ASSOCIATIVE_PATTERN_MAX_COUNT} (got ${String(count1)}).`,
      };
    }
    if (
      !Number.isInteger(count2) ||
      count2 < ASSOCIATIVE_PATTERN_MIN_COUNT ||
      count2 > ASSOCIATIVE_PATTERN_MAX_COUNT
    ) {
      return {
        ok: false,
        code: 'INVALID_COUNT',
        reason: `Linear pattern count2 must be an integer in ${ASSOCIATIVE_PATTERN_MIN_COUNT}..${ASSOCIATIVE_PATTERN_MAX_COUNT} (got ${String(count2)}).`,
      };
    }
    if (count1 * count2 < 2) {
      return {
        ok: false,
        code: 'INVALID_COUNT',
        reason: 'Linear pattern must generate at least one instance (count1 * count2 >= 2).',
      };
    }
    if (!Number.isFinite(spacing1) || (count1 > 1 && Math.abs(spacing1) <= EPS)) {
      return {
        ok: false,
        code: 'INVALID_SPACING',
        reason: `Linear pattern spacing1 must be a finite non-zero number when count1 > 1 (got ${String(spacing1)}).`,
      };
    }
    if (!Number.isFinite(spacing2) || (count2 > 1 && Math.abs(spacing2) <= EPS)) {
      return {
        ok: false,
        code: 'INVALID_SPACING',
        reason: `Linear pattern spacing2 must be a finite non-zero number when count2 > 1 (got ${String(spacing2)}).`,
      };
    }
    if (!Number.isFinite(angle1Deg) || !Number.isFinite(angle2Deg)) {
      return {
        ok: false,
        code: 'INVALID_ANGLE',
        reason: `Linear pattern angles must be finite numbers (got angle1Deg=${String(angle1Deg)}, angle2Deg=${String(angle2Deg)}).`,
      };
    }

    const maxInstanceIdx = count1 * count2 - 1;
    const skips = normalizeSkipIndices(spec.skipIndices, maxInstanceIdx);
    if (!skips.ok) return skips;

    const group: SketchLinearPatternGroup = {
      kind: 'linear',
      id: patternId,
      sourceShapeIds: [...canonicalSourceIds],
      count1,
      spacing1,
      angle1Deg,
      count2,
      spacing2,
      angle2Deg,
      ...(skips.skipIndices.length > 0 ? { skipIndices: skips.skipIndices } : {}),
      generatedShapeIds: [],
    };
    return { ok: true, group };
  }

  // Circular pattern validation
  if (!isFinitePt2(spec.center)) {
    return {
      ok: false,
      code: 'INVALID_CENTER',
      reason: 'Circular pattern center must be a finite 2D point [x, y].',
    };
  }
  const count = spec.count;
  if (
    !Number.isInteger(count) ||
    count < ASSOCIATIVE_PATTERN_CIRCULAR_MIN_COUNT ||
    count > ASSOCIATIVE_PATTERN_MAX_COUNT
  ) {
    return {
      ok: false,
      code: 'INVALID_COUNT',
      reason: `Circular pattern count must be an integer in ${ASSOCIATIVE_PATTERN_CIRCULAR_MIN_COUNT}..${ASSOCIATIVE_PATTERN_MAX_COUNT} (got ${String(count)}).`,
    };
  }

  const equalSpacing = spec.equalSpacing !== false;
  let totalAngleDeg: number;
  let stepAngleDeg: number | undefined;

  if (equalSpacing) {
    totalAngleDeg = spec.totalAngleDeg ?? 360;
    if (
      !Number.isFinite(totalAngleDeg) ||
      Math.abs(totalAngleDeg) <= EPS ||
      Math.abs(totalAngleDeg) > 360 + 1e-6
    ) {
      return {
        ok: false,
        code: 'INVALID_ANGLE',
        reason: `Circular pattern totalAngleDeg must be a finite non-zero angle in [-360, 360] (got ${String(totalAngleDeg)}).`,
      };
    }
  } else {
    stepAngleDeg = spec.stepAngleDeg;
    if (stepAngleDeg === undefined || !Number.isFinite(stepAngleDeg) || Math.abs(stepAngleDeg) <= EPS) {
      return {
        ok: false,
        code: 'INVALID_ANGLE',
        reason: `Circular pattern stepAngleDeg must be a finite non-zero angle when equalSpacing is false (got ${String(stepAngleDeg)}).`,
      };
    }
    totalAngleDeg =
      spec.totalAngleDeg !== undefined && Number.isFinite(spec.totalAngleDeg)
        ? spec.totalAngleDeg
        : cleanZero(stepAngleDeg * (count - 1));
  }

  const rotateInstances = spec.rotateInstances !== false;
  const skips = normalizeSkipIndices(spec.skipIndices, count - 1);
  if (!skips.ok) return skips;

  const group: SketchCircularPatternGroup = {
    kind: 'circular',
    id: patternId,
    sourceShapeIds: [...canonicalSourceIds],
    center: [spec.center[0], spec.center[1]],
    count,
    totalAngleDeg,
    equalSpacing,
    ...(stepAngleDeg !== undefined ? { stepAngleDeg } : {}),
    rotateInstances,
    ...(skips.skipIndices.length > 0 ? { skipIndices: skips.skipIndices } : {}),
    generatedShapeIds: [],
  };
  return { ok: true, group };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isGeneratedInstanceIdOfPattern(shapeId: string, patternId: string): boolean {
  const re = new RegExp(`^pat_${escapeRegExp(patternId)}_\\d+_\\d+(?:_[sc]\\d+)?$`);
  return re.test(shapeId);
}

function ownerPatternIdOfShape(
  shapeId: string,
  generatedByPattern: ReadonlyMap<string, string>,
  unpopulatedPatternIds: ReadonlySet<string>,
): string | undefined {
  const direct = generatedByPattern.get(shapeId);
  if (direct) return direct;
  if (!shapeId.startsWith('pat_')) return undefined;
  for (const pid of unpopulatedPatternIds) {
    if (isGeneratedInstanceIdOfPattern(shapeId, pid)) return pid;
  }
  return undefined;
}

interface TopologicalPlan {
  readonly order: readonly SketchPatternGroup[];
  readonly cycledOrTooDeepIds: readonly string[];
  readonly maxDepthExceeded: boolean;
  readonly hasCycle: boolean;
}

function planTopologicalOrder(patterns: readonly SketchPatternGroup[]): TopologicalPlan {
  const byId = new Map<string, SketchPatternGroup>();
  const unpopulatedPatternIds = new Set<string>();
  const generatedByPattern = new Map<string, string>();

  for (const p of patterns) {
    byId.set(p.id, p);
    if (p.generatedShapeIds.length === 0) {
      unpopulatedPatternIds.add(p.id);
    } else {
      for (const gid of p.generatedShapeIds) {
        generatedByPattern.set(gid, p.id);
      }
    }
  }

  const deps = new Map<string, Set<string>>();
  const dependents = new Map<string, Set<string>>();
  const inDegree = new Map<string, number>();

  for (const p of patterns) {
    deps.set(p.id, new Set());
    dependents.set(p.id, new Set());
    inDegree.set(p.id, 0);
  }

  let hasSelfCycle = false;
  for (const p of patterns) {
    for (const srcId of p.sourceShapeIds) {
      const owner = ownerPatternIdOfShape(srcId, generatedByPattern, unpopulatedPatternIds);
      if (!owner) continue;
      if (owner === p.id) {
        hasSelfCycle = true;
      }
      if (!deps.get(p.id)!.has(owner)) {
        deps.get(p.id)!.add(owner);
        dependents.get(owner)!.add(p.id);
        inDegree.set(p.id, (inDegree.get(p.id) ?? 0) + 1);
      }
    }
  }

  const queue: string[] = [];
  const depth = new Map<string, number>();
  for (const p of patterns) {
    if ((inDegree.get(p.id) ?? 0) === 0) {
      queue.push(p.id);
      depth.set(p.id, 0);
    }
  }

  const order: SketchPatternGroup[] = [];
  const cycledOrTooDeepIds: string[] = [];
  let maxDepthExceeded = false;

  let head = 0;
  while (head < queue.length) {
    const id = queue[head++];
    const d = depth.get(id) ?? 0;
    if (d > ASSOCIATIVE_PATTERN_MAX_CHAIN_DEPTH) {
      maxDepthExceeded = true;
      cycledOrTooDeepIds.push(id);
    } else {
      order.push(byId.get(id)!);
    }
    for (const nextId of dependents.get(id) ?? []) {
      const nextDepth = Math.max(depth.get(nextId) ?? 0, d + 1);
      depth.set(nextId, nextDepth);
      const deg = (inDegree.get(nextId) ?? 1) - 1;
      inDegree.set(nextId, deg);
      if (deg === 0) queue.push(nextId);
    }
  }

  const visited = new Set(queue);
  let hasCycle = hasSelfCycle;
  for (const p of patterns) {
    if (!visited.has(p.id)) {
      hasCycle = true;
      cycledOrTooDeepIds.push(p.id);
    }
  }

  return { order, cycledOrTooDeepIds, maxDepthExceeded, hasCycle };
}

function generatePatternInstances(
  pattern: SketchPatternGroup,
  sources: readonly SketchShape[],
): { readonly shapes: SketchShape[]; readonly generatedShapeIds: string[] } {
  const skipSet = new Set(pattern.skipIndices ?? []);
  const generatedShapes: SketchShape[] = [];
  const generatedIds: string[] = [];

  if (pattern.kind === 'linear') {
    const rad1 = pattern.angle1Deg * DEG_TO_RAD;
    const rad2 = pattern.angle2Deg * DEG_TO_RAD;
    const c1 = Math.cos(rad1);
    const s1 = Math.sin(rad1);
    const c2 = Math.cos(rad2);
    const s2 = Math.sin(rad2);

    for (let i = 0; i < pattern.count1; i++) {
      for (let j = 0; j < pattern.count2; j++) {
        const instanceIdx = i * pattern.count2 + j;
        if (instanceIdx === 0 || skipSet.has(instanceIdx)) continue;
        const dx = cleanZero(i * pattern.spacing1 * c1 + j * pattern.spacing2 * c2);
        const dy = cleanZero(i * pattern.spacing1 * s1 + j * pattern.spacing2 * s2);
        for (let srcIdx = 0; srcIdx < sources.length; srcIdx++) {
          const transformed = translateSketchShape(sources[srcIdx], dx, dy);
          const stamped = stampPatternInstanceIds(transformed, pattern.id, instanceIdx, srcIdx);
          generatedShapes.push(stamped);
          generatedIds.push(stamped.ids![0]);
        }
      }
    }
    return { shapes: generatedShapes, generatedShapeIds: generatedIds };
  }

  // Circular pattern
  const angles = computeCircularPatternAngles({
    id: pattern.id,
    seedIds: pattern.sourceShapeIds,
    center: pattern.center,
    count: pattern.count,
    totalAngleDeg: pattern.totalAngleDeg,
    equalSpacing: pattern.equalSpacing,
    stepAngleDeg: pattern.stepAngleDeg,
  });

  const groupAnchor = pattern.rotateInstances ? null : computeSourceGroupAnchor(sources);

  for (let i = 0; i < angles.length; i++) {
    const instanceIdx = i + 1;
    if (skipSet.has(instanceIdx)) continue;
    const angleDeg = angles[i];

    if (pattern.rotateInstances) {
      for (let srcIdx = 0; srcIdx < sources.length; srcIdx++) {
        const transformed = rotateShapeForPattern(sources[srcIdx], pattern.center, angleDeg);
        const stamped = stampPatternInstanceIds(transformed, pattern.id, instanceIdx, srcIdx);
        generatedShapes.push(stamped);
        generatedIds.push(stamped.ids![0]);
      }
    } else {
      const anchor = groupAnchor!;
      const rotatedAnchor = rotatePointAround(anchor, pattern.center, angleDeg * DEG_TO_RAD);
      const dx = cleanZero(rotatedAnchor[0] - anchor[0]);
      const dy = cleanZero(rotatedAnchor[1] - anchor[1]);
      for (let srcIdx = 0; srcIdx < sources.length; srcIdx++) {
        const transformed = translateSketchShape(sources[srcIdx], dx, dy);
        const stamped = stampPatternInstanceIds(transformed, pattern.id, instanceIdx, srcIdx);
        generatedShapes.push(stamped);
        generatedIds.push(stamped.ids![0]);
      }
    }
  }

  return { shapes: generatedShapes, generatedShapeIds: generatedIds };
}

/**
 * Synchronizes all associative 2D sketch patterns against the current `shapes`.
 *
 * - Deterministically regenerates all non-skipped pattern instances from updated source shapes
 *   while preserving all unrelated shapes, source shapes, and deterministic `pat_*` IDs.
 * - Prunes patterns whose source shapes were all deleted along with their orphaned generated shapes.
 * - Executes chained patterns in topological order up to `ASSOCIATIVE_PATTERN_MAX_CHAIN_DEPTH`
 *   and safely prunes cyclic or over-depth patterns without infinite loops.
 * - Never mutates input `shapes` or `patterns`.
 */
export function syncAssociativeSketchPatterns(
  shapes: readonly SketchShape[],
  patterns: readonly SketchPatternGroup[],
): SyncAssociativePatternsResult {
  const tagged = withIds(shapes);
  if (!patterns || patterns.length === 0) {
    return { shapes: [...tagged], patterns: [], prunedPatternIds: [] };
  }

  const allOldGeneratedIds = new Set<string>();
  for (const p of patterns) {
    for (const gid of p.generatedShapeIds) allOldGeneratedIds.add(gid);
  }

  const workingShapes: SketchShape[] = [];
  const shapeByPrimaryId = new Map<string, SketchShape>();
  const shapeByAnyId = new Map<string, SketchShape>();

  for (const s of tagged) {
    const primary = s.ids?.[0];
    if (primary && allOldGeneratedIds.has(primary)) continue;
    workingShapes.push(s);
    if (primary) shapeByPrimaryId.set(primary, s);
    for (const id of s.ids ?? []) shapeByAnyId.set(id, s);
  }

  const plan = planTopologicalOrder(patterns);
  const prunedPatternIds: string[] = [...plan.cycledOrTooDeepIds];
  const syncedById = new Map<string, SketchPatternGroup>();

  for (const pattern of plan.order) {
    const survivingIds: string[] = [];
    const survivingSources: SketchShape[] = [];
    const seen = new Set<string>();

    for (const srcId of pattern.sourceShapeIds) {
      const found = shapeByPrimaryId.get(srcId) ?? shapeByAnyId.get(srcId);
      if (!found || !found.ids?.[0] || !hasFiniteShapeGeometry(found)) continue;
      const primary = found.ids[0];
      if (!seen.has(primary)) {
        seen.add(primary);
        survivingIds.push(primary);
        survivingSources.push(found);
      }
    }

    if (survivingSources.length === 0) {
      prunedPatternIds.push(pattern.id);
      continue;
    }

    const generated = generatePatternInstances(pattern, survivingSources);
    for (const genShape of generated.shapes) {
      workingShapes.push(genShape);
      const primary = genShape.ids![0];
      shapeByPrimaryId.set(primary, genShape);
      for (const id of genShape.ids ?? []) shapeByAnyId.set(id, genShape);
    }

    const updatedGroup: SketchPatternGroup =
      pattern.kind === 'linear'
        ? {
            kind: 'linear',
            id: pattern.id,
            sourceShapeIds: survivingIds,
            count1: pattern.count1,
            spacing1: pattern.spacing1,
            angle1Deg: pattern.angle1Deg,
            count2: pattern.count2,
            spacing2: pattern.spacing2,
            angle2Deg: pattern.angle2Deg,
            ...(pattern.skipIndices && pattern.skipIndices.length > 0
              ? { skipIndices: [...pattern.skipIndices] }
              : {}),
            generatedShapeIds: generated.generatedShapeIds,
          }
        : {
            kind: 'circular',
            id: pattern.id,
            sourceShapeIds: survivingIds,
            center: [pattern.center[0], pattern.center[1]],
            count: pattern.count,
            totalAngleDeg: pattern.totalAngleDeg,
            equalSpacing: pattern.equalSpacing,
            ...(pattern.stepAngleDeg !== undefined ? { stepAngleDeg: pattern.stepAngleDeg } : {}),
            rotateInstances: pattern.rotateInstances,
            ...(pattern.skipIndices && pattern.skipIndices.length > 0
              ? { skipIndices: [...pattern.skipIndices] }
              : {}),
            generatedShapeIds: generated.generatedShapeIds,
          };

    syncedById.set(pattern.id, updatedGroup);
  }

  // Preserve original pattern declaration order for surviving patterns.
  const nextPatterns: SketchPatternGroup[] = [];
  for (const p of patterns) {
    const synced = syncedById.get(p.id);
    if (synced) nextPatterns.push(synced);
  }

  return {
    shapes: workingShapes,
    patterns: nextPatterns,
    prunedPatternIds,
  };
}

/**
 * Creates a new associative 2D sketch pattern (linear 1D/2D grid or circular polar),
 * validates bounds and acyclicity, assigns deterministic IDs (`pat_<id>_<instanceIdx>_<sourceIdx>`),
 * and returns the updated shapes and patterns without mutating inputs.
 */
export function createAssociativeSketchPattern(
  shapes: readonly SketchShape[],
  existingPatterns: readonly SketchPatternGroup[],
  spec: AssociativeSketchPatternSpec,
): AssociativePatternMutationResult {
  const patternsList = existingPatterns ?? [];
  const patternId = spec.id !== undefined ? spec.id : nextAutoPatternId(patternsList);

  if (typeof patternId !== 'string' || !PATTERN_ID_RE.test(patternId)) {
    return {
      ok: false,
      code: 'INVALID_PATTERN_ID',
      reason: `Pattern ID must match ${PATTERN_ID_RE.source} (got "${String(patternId)}").`,
    };
  }
  if (patternsList.some((p) => p.id === patternId)) {
    return {
      ok: false,
      code: 'DUPLICATE_PATTERN_ID',
      reason: `Associative sketch pattern "${patternId}" already exists.`,
    };
  }

  const tagged = withIds(shapes);
  const resolved = resolveCanonicalSourceIds(tagged, spec.sourceShapeIds);
  if (!resolved.ok) return resolved;

  // Reject patterning a generated instance of the same pattern ID.
  for (const srcId of resolved.sourceShapeIds) {
    if (isGeneratedInstanceIdOfPattern(srcId, patternId)) {
      return {
        ok: false,
        code: 'CYCLE_DETECTED',
        reason: `Pattern "${patternId}" cannot reference its own generated instance "${srcId}".`,
      };
    }
  }

  const built = validateAndBuildPatternGroup(patternId, spec, resolved.sourceShapeIds);
  if (!built.ok) return built;

  const candidatePatterns = [...patternsList.map(clonePatternGroup), built.group];
  const plan = planTopologicalOrder(candidatePatterns);
  if (plan.hasCycle) {
    return {
      ok: false,
      code: 'CYCLE_DETECTED',
      reason: `Creating pattern "${patternId}" would introduce a cyclic pattern dependency.`,
    };
  }
  if (plan.maxDepthExceeded) {
    return {
      ok: false,
      code: 'MAX_CHAIN_DEPTH',
      reason: `Pattern chain depth exceeds maximum allowed depth (${ASSOCIATIVE_PATTERN_MAX_CHAIN_DEPTH}).`,
    };
  }

  const synced = syncAssociativeSketchPatterns(tagged, candidatePatterns);
  return {
    ok: true,
    shapes: synced.shapes,
    patterns: synced.patterns,
    patternId,
  };
}

/**
 * Updates parameters (`count`, `spacing`, `angle`, `center`, `skipIndices`, `rotateInstances`,
 * `sourceShapeIds`, etc.) of an existing associative 2D sketch pattern and immediately re-syncs
 * all generated shapes cleanly.
 */
export function updateAssociativeSketchPattern(
  shapes: readonly SketchShape[],
  patterns: readonly SketchPatternGroup[],
  patternId: string,
  patch: AssociativeSketchPatternPatch,
): AssociativePatternMutationResult {
  const patternsList = patterns ?? [];
  const idx = patternsList.findIndex((p) => p.id === patternId);
  if (idx < 0) {
    return {
      ok: false,
      code: 'PATTERN_NOT_FOUND',
      reason: `Associative sketch pattern "${patternId}" was not found.`,
    };
  }

  const current = patternsList[idx];
  const tagged = withIds(shapes);
  const nextRawSources = patch.sourceShapeIds ?? current.sourceShapeIds;
  const resolved = resolveCanonicalSourceIds(tagged, nextRawSources);
  if (!resolved.ok) return resolved;

  const ownGenerated = new Set(current.generatedShapeIds);
  for (const srcId of resolved.sourceShapeIds) {
    if (ownGenerated.has(srcId) || isGeneratedInstanceIdOfPattern(srcId, patternId)) {
      return {
        ok: false,
        code: 'CYCLE_DETECTED',
        reason: `Pattern "${patternId}" cannot reference its own generated instance "${srcId}".`,
      };
    }
  }

  let nextSpec: AssociativeSketchPatternSpec;
  if (current.kind === 'linear') {
    const p = patch as AssociativeLinearPatternPatch;
    nextSpec = {
      kind: 'linear',
      id: current.id,
      sourceShapeIds: resolved.sourceShapeIds,
      count1: p.count1 ?? current.count1,
      spacing1: p.spacing1 ?? current.spacing1,
      angle1Deg: p.angle1Deg ?? current.angle1Deg,
      count2: p.count2 ?? current.count2,
      spacing2: p.spacing2 ?? current.spacing2,
      angle2Deg: p.angle2Deg ?? current.angle2Deg,
      skipIndices: p.skipIndices !== undefined ? p.skipIndices : current.skipIndices,
    };
  } else {
    const p = patch as AssociativeCircularPatternPatch;
    nextSpec = {
      kind: 'circular',
      id: current.id,
      sourceShapeIds: resolved.sourceShapeIds,
      center: p.center ?? current.center,
      count: p.count ?? current.count,
      totalAngleDeg: p.totalAngleDeg ?? current.totalAngleDeg,
      equalSpacing: p.equalSpacing ?? current.equalSpacing,
      stepAngleDeg: p.stepAngleDeg !== undefined ? p.stepAngleDeg : current.stepAngleDeg,
      rotateInstances: p.rotateInstances ?? current.rotateInstances,
      skipIndices: p.skipIndices !== undefined ? p.skipIndices : current.skipIndices,
    };
  }

  const built = validateAndBuildPatternGroup(patternId, nextSpec, resolved.sourceShapeIds);
  if (!built.ok) return built;

  // Preserve old `generatedShapeIds` on the candidate group until sync strips & regenerates them.
  const candidateGroup: SketchPatternGroup =
    built.group.kind === 'linear'
      ? { ...built.group, generatedShapeIds: [...current.generatedShapeIds] }
      : { ...built.group, generatedShapeIds: [...current.generatedShapeIds] };

  const candidatePatterns = patternsList.map((p, i) =>
    i === idx ? candidateGroup : clonePatternGroup(p),
  );
  const plan = planTopologicalOrder(candidatePatterns);
  if (plan.hasCycle) {
    return {
      ok: false,
      code: 'CYCLE_DETECTED',
      reason: `Updating pattern "${patternId}" would introduce a cyclic pattern dependency.`,
    };
  }
  if (plan.maxDepthExceeded) {
    return {
      ok: false,
      code: 'MAX_CHAIN_DEPTH',
      reason: `Pattern chain depth exceeds maximum allowed depth (${ASSOCIATIVE_PATTERN_MAX_CHAIN_DEPTH}).`,
    };
  }

  const synced = syncAssociativeSketchPatterns(tagged, candidatePatterns);
  return {
    ok: true,
    shapes: synced.shapes,
    patterns: synced.patterns,
    patternId,
  };
}

/**
 * Removes the associative pattern metadata for `patternId` while keeping all generated
 * shapes in `shapes` as independent editable 2D shapes.
 */
export function explodeAssociativeSketchPattern(
  shapes: readonly SketchShape[],
  patterns: readonly SketchPatternGroup[],
  patternId: string,
): ExplodeAssociativePatternResult {
  const patternsList = patterns ?? [];
  const exists = patternsList.some((p) => p.id === patternId);
  if (!exists) {
    return {
      shapes: [...shapes],
      patterns: patternsList.map(clonePatternGroup),
      exploded: false,
    };
  }
  return {
    shapes: [...shapes],
    patterns: patternsList.filter((p) => p.id !== patternId).map(clonePatternGroup),
    exploded: true,
  };
}

/**
 * Removes the associative pattern `patternId` and (when `deleteInstances !== false`) deletes
 * its generated instances while preserving all source shapes. Downstream patterns referencing
 * deleted instances are cleanly re-synced / pruned.
 */
export function deleteAssociativeSketchPattern(
  shapes: readonly SketchShape[],
  patterns: readonly SketchPatternGroup[],
  patternId: string,
  deleteInstances = true,
): DeleteAssociativePatternResult {
  const patternsList = patterns ?? [];
  const target = patternsList.find((p) => p.id === patternId);
  if (!target) {
    return {
      shapes: [...shapes],
      patterns: patternsList.map(clonePatternGroup),
      deleted: false,
    };
  }

  const remainingPatterns = patternsList.filter((p) => p.id !== patternId).map(clonePatternGroup);
  if (!deleteInstances) {
    return {
      shapes: [...shapes],
      patterns: remainingPatterns,
      deleted: true,
    };
  }

  const removeIds = new Set(target.generatedShapeIds);
  const filteredShapes = shapes.filter((s) => !(s.ids?.[0] && removeIds.has(s.ids[0])));
  const synced = syncAssociativeSketchPatterns(filteredShapes, remainingPatterns);
  return {
    shapes: synced.shapes,
    patterns: synced.patterns,
    deleted: true,
  };
}
