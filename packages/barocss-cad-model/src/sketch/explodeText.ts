import { CadNumericPolicy, type Curve, type ExplodeTextCurveMode, type ExplodedProfilePrimitive } from '@barocss/cad';
import {
  explodeFontText,
  explodeSketchTextItemsToLoops,
  type ExplodedFontTextResult,
} from '../engine/font/explode';
import { readFontSource } from '../engine/font/source';
import { fontSourceError, type FontSource } from '../doc/fontSource';
import { resolveDim, type NodeExtras, type SketchNode, type SketchTextItem } from '../doc/types';
import { refusal } from '../engine/refusal';
import { nextIdOf, withIds } from './entityIds';
import { loopOf, profileOf } from './loops';
import type { Polygon } from './rules';
import type { SketchShape, SketchState } from './types';

export type SketchTextShape = Extract<SketchShape, { kind: 'text' }>;
export type SketchPolygonShape = Extract<SketchShape, { kind: 'polygon' }>;

export interface ExplodeSketchTextOptions {
  /** Emit tangent circular arcs + lines (`'arcs-and-lines'`, default) or chords (`'lines'`). */
  readonly curveMode?: ExplodeTextCurveMode;
  /** Override the curve tolerance (defaults to text entity's tolerance or `0.01` mm). */
  readonly tolerance?: number;
  /** Optional prefix used to name generated cubic BSpline NURBS curves. */
  readonly idPrefix?: string;
}

export interface ExplodedSketchTextResult {
  /** Editable closed polygon shapes (`closed: true`, lines & tangent arc bulges) preserving outer contours and holes. */
  readonly shapes: SketchPolygonShape[];
  /** Outer contour shapes (CCW winding). */
  readonly outerShapes: SketchPolygonShape[];
  /** Inner hole contour shapes (CW winding). */
  readonly holeShapes: SketchPolygonShape[];
  /** Exact quadratic-to-cubic BSpline NURBS `Curve`s matching the unapproximated TrueType glyph contours. */
  readonly cubicCurves: Curve[];
  /** Text advance along local baseline (mm). */
  readonly advance: number;
  /** Tight 2D bounding box `[min, max]` of the exploded glyphs in sketch coordinates (mm). */
  readonly bounds: { readonly min: readonly [number, number]; readonly max: readonly [number, number] };
}

export interface ExplodeSketchDraftOptions extends ExplodeSketchTextOptions {
  /** Index into `draftShapeOrder` (`done` + active `shape`) or explicit object reference(s) to explode. Default: active text or all text entities. */
  readonly targets?: readonly SketchTextShape[];
}

export interface ExplodeSketchDraftResult {
  readonly state: SketchState;
  readonly explodedCount: number;
  readonly shapes: SketchPolygonShape[];
  readonly cubicCurves: Curve[];
}

const DEFAULT_TOLERANCE = 0.01;

/** Convert a closed kernel primitive loop into an ordinary editable closed `polygon` SketchShape. */
export function primitivesToSketchPolygon(
  primitives: readonly ExplodedProfilePrimitive[],
  options: { readonly construction?: true; readonly ids?: string[] } = {},
): SketchPolygonShape {
  const points: [number, number][] = [];
  const bulges: number[] = [];
  let hasArc = false;
  for (let i = 0; i < primitives.length; i++) {
    const p = primitives[i];
    points.push([p.start[0], p.start[1]]);
    if (p.kind === 'arc') {
      bulges.push(p.bulge);
      hasArc = true;
    } else {
      bulges.push(0);
    }
  }
  return {
    kind: 'polygon',
    points,
    closed: true,
    ...(hasArc ? { bulges } : {}),
    ...(options.construction ? { construction: true } : {}),
    ...(options.ids ? { ids: options.ids } : {}),
  };
}

function normalizedTextTolerance(size: number, tolerance: number | undefined): number {
  const raw = tolerance ?? Math.min(DEFAULT_TOLERANCE, size / 10);
  return Math.max(CadNumericPolicy.linearTolerance, Math.min(size / 8, raw));
}

/** Validate a `SketchTextShape` before exploding or placing. */
export function sketchTextShapeError(shape: SketchTextShape): string | null {
  if (!shape || shape.kind !== 'text') return 'Select a sketch text entity.';
  if (typeof shape.text !== 'string' || !shape.text.trim().length) return 'Sketch text must contain at least one non-whitespace character.';
  const fErr = fontSourceError(shape.font);
  if (fErr) return fErr;
  if (!Number.isFinite(shape.size) || shape.size <= 0 || shape.size > CadNumericPolicy.coordinateAbs) {
    return 'Text em size must be finite and positive.';
  }
  if (!Array.isArray(shape.at) || shape.at.length !== 2 || !Number.isFinite(shape.at[0]) || !Number.isFinite(shape.at[1])) {
    return 'Text anchor must be finite 2D coordinates.';
  }
  if (shape.angle !== undefined && !Number.isFinite(shape.angle)) return 'Text angle must be finite.';
  if (shape.tracking !== undefined && (!Number.isFinite(shape.tracking) || Math.abs(shape.tracking) > CadNumericPolicy.coordinateAbs)) {
    return 'Text tracking must be finite.';
  }
  if (shape.tolerance !== undefined && (!Number.isFinite(shape.tolerance) || shape.tolerance <= 0)) {
    return 'Curve tolerance must be finite and positive.';
  }
  const tol = normalizedTextTolerance(shape.size, shape.tolerance);
  if (!Number.isFinite(tol) || tol < CadNumericPolicy.linearTolerance) return 'Curve tolerance is invalid.';
  return null;
}

/** Construct a normalized `SketchTextShape` from user/tool inputs. */
export function createSketchTextShape(input: {
  readonly text: string;
  readonly font: FontSource;
  readonly size: number;
  readonly at: readonly [number, number];
  readonly angle?: number;
  readonly tracking?: number;
  readonly tolerance?: number;
  readonly construction?: true;
}): SketchTextShape {
  const shape: SketchTextShape = {
    kind: 'text',
    text: input.text,
    font: input.font,
    size: input.size,
    at: [input.at[0], input.at[1]],
    ...(input.angle !== undefined && input.angle !== 0 ? { angle: input.angle } : {}),
    ...(input.tracking !== undefined && input.tracking !== 0 ? { tracking: input.tracking } : {}),
    ...(input.tolerance !== undefined ? { tolerance: input.tolerance } : {}),
    ...(input.construction ? { construction: true } : {}),
  };
  const err = sketchTextShapeError(shape);
  if (err) throw refusal('VALUE', err);
  return shape;
}

/**
 * Explode one `SketchTextShape` into ordinary editable closed `polygon` sketch curves (lines + tangent arcs)
 * preserving outer contours and inner holes, alongside exact quadratic-to-cubic BSpline NURBS `Curve`s.
 */
export function explodeSketchTextShape(
  textShape: SketchTextShape,
  options: ExplodeSketchTextOptions = {},
): ExplodedSketchTextResult {
  const err = sketchTextShapeError(textShape);
  if (err) throw refusal('VALUE', err);
  if (options.tolerance !== undefined && (!Number.isFinite(options.tolerance) || options.tolerance <= 0)) {
    throw refusal('VALUE', 'Curve tolerance must be finite and positive.');
  }
  const font = readFontSource(textShape.font);
  const tolerance = options.tolerance ?? normalizedTextTolerance(textShape.size, textShape.tolerance);
  const exploded: ExplodedFontTextResult = explodeFontText(font, textShape.text, {
    size: textShape.size,
    tolerance,
    tracking: textShape.tracking,
    at: textShape.at,
    angleDeg: textShape.angle ?? 0,
    curveMode: options.curveMode ?? 'arcs-and-lines',
    idPrefix: options.idPrefix ?? 'sktext',
  });
  if (!exploded.components.length) {
    throw refusal('BAD_VALUE', 'Text contains no filled glyph contour to explode.');
  }

  const shapes: SketchPolygonShape[] = [];
  const outerShapes: SketchPolygonShape[] = [];
  const holeShapes: SketchPolygonShape[] = [];
  const opt = textShape.construction ? { construction: true as const } : {};
  for (let i = 0; i < exploded.components.length; i++) {
    const comp = exploded.components[i];
    const outer = primitivesToSketchPolygon(comp.outer, opt);
    outerShapes.push(outer);
    shapes.push(outer);
    for (let h = 0; h < comp.holes.length; h++) {
      const hole = primitivesToSketchPolygon(comp.holes[h], opt);
      holeShapes.push(hole);
      shapes.push(hole);
    }
  }
  return {
    shapes,
    outerShapes,
    holeShapes,
    cubicCurves: [...exploded.cubicCurves],
    advance: exploded.advance,
    bounds: exploded.bounds,
  };
}

/** Compute sampled 2D display polylines + bounds for live rendering of an unexploded `SketchTextShape`. */
export function textShapePreviewOutlines(
  textShape: SketchTextShape,
): { readonly outer: [number, number][][]; readonly holes: [number, number][][]; readonly bounds: { readonly min: readonly [number, number]; readonly max: readonly [number, number] } } | null {
  if (sketchTextShapeError(textShape)) return null;
  try {
    const exploded = explodeSketchTextShape(textShape);
    const sample = (p: Polygon): [number, number][] => {
      const pts: [number, number][] = [];
      const n = p.points.length;
      for (let i = 0; i < n; i++) {
        const a = p.points[i], b = p.points[(i + 1) % n], bulge = p.bulges?.[i] ?? 0;
        pts.push([a[0], a[1]]);
        if (bulge) {
          const theta = 4 * Math.atan(bulge);
          const steps = Math.max(4, Math.min(24, Math.ceil(Math.abs(theta) / (Math.PI / 16))));
          const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
          if (d > 1e-12) {
            const mx = (a[0] + b[0]) * 0.5, my = (a[1] + b[1]) * 0.5;
            const k = ((1 / bulge) - bulge) * 0.5;
            const nx = -(b[1] - a[1]) / d, ny = (b[0] - a[0]) / d;
            const cx = mx + nx * (d * 0.5 * k), cy = my + ny * (d * 0.5 * k);
            const r = Math.hypot(a[0] - cx, a[1] - cy);
            const t0 = Math.atan2(a[1] - cy, a[0] - cx);
            for (let step = 1; step < steps; step++) {
              const ang = t0 + theta * (step / steps);
              pts.push([cx + r * Math.cos(ang), cy + r * Math.sin(ang)]);
            }
          }
        }
      }
      return pts;
    };
    return {
      outer: exploded.outerShapes.map(sample),
      holes: exploded.holeShapes.map(sample),
      bounds: exploded.bounds,
    };
  } catch {
    return null;
  }
}

/**
 * Convert an active `SketchState`'s text entity (or all text entities when `targets` is omitted)
 * into ordinary editable closed `polygon` curves in a single atomic state transition (one undo step).
 */
export function explodeSketchDraftText(
  draft: SketchState,
  options: ExplodeSketchDraftOptions = {},
): ExplodeSketchDraftResult | { error: string } {
  const ordered: SketchShape[] = [...(draft.done ?? [])];
  if (draft.shape) ordered.splice(draft.activeOutlineIndex ?? ordered.length, 0, draft.shape);

  const candidateTexts = options.targets?.length
    ? ordered.filter((s): s is SketchTextShape => s.kind === 'text' && options.targets!.includes(s))
    : draft.shape?.kind === 'text'
      ? [draft.shape]
      : ordered.filter((s): s is SketchTextShape => s.kind === 'text');

  if (!candidateTexts.length) {
    return { error: 'No sketch text entity found in this sketch.' };
  }

  const targetSet = new Set<SketchShape>(candidateTexts);
  const nextAll: SketchShape[] = [];
  const addedShapes: SketchPolygonShape[] = [];
  const allCubicCurves: Curve[] = [];
  let nextId = nextIdOf(ordered);

  for (let i = 0; i < ordered.length; i++) {
    const s = ordered[i];
    if (!targetSet.has(s) || s.kind !== 'text') {
      nextAll.push(s);
      continue;
    }
    try {
      const exploded = explodeSketchTextShape(s, { ...options, idPrefix: `${options.idPrefix ?? 'sktext'}_${i}` });
      const tagged = withIds(exploded.shapes, nextId) as SketchPolygonShape[];
      nextId = nextIdOf([...nextAll, ...tagged]);
      for (const poly of tagged) {
        addedShapes.push(poly);
        nextAll.push(poly);
      }
      for (const c of exploded.cubicCurves) allCubicCurves.push(c);
    } catch (error) {
      return { error: error instanceof Error ? error.message.replace(/^\[[A-Z_]+\] /, '') : String(error) };
    }
  }

  // Prefer first newly exploded material polygon as active shape if none or active shape was exploded
  const activeWasExploded = !draft.shape || targetSet.has(draft.shape);
  let nextShape: SketchShape | null = activeWasExploded ? null : draft.shape;
  const done: SketchShape[] = [];
  for (const s of nextAll) {
    if (s === nextShape) continue;
    if (!nextShape && addedShapes.includes(s as SketchPolygonShape) && !s.construction) {
      nextShape = s;
    } else {
      done.push(s);
    }
  }
  const activeIdx = nextShape ? nextAll.indexOf(nextShape) : undefined;

  return {
    state: {
      ...draft,
      tool: 'select',
      shape: nextShape,
      done,
      activeOutlineIndex: activeIdx !== undefined && activeIdx >= 0 ? activeIdx : undefined,
      picked: [],
      editDim: null,
    },
    explodedCount: candidateTexts.length,
    shapes: addedShapes,
    cubicCurves: allCubicCurves,
  };
}

/** Convert persisted `SketchTextItem[]` (on a `SketchNode`) into `SketchTextShape[]` when reopening a sketch. */
export function sketchTextsToShapes(
  texts: readonly SketchTextItem[] | undefined,
  parameters: Readonly<Record<string, number>> = {},
): SketchTextShape[] {
  if (!texts?.length) return [];
  const out: SketchTextShape[] = [];
  for (let i = 0; i < texts.length; i++) {
    const item = texts[i];
    const size = resolveDim(item.size, parameters);
    const ax = resolveDim(item.at[0], parameters);
    const ay = resolveDim(item.at[1], parameters);
    const tracking = item.tracking === undefined ? undefined : resolveDim(item.tracking, parameters);
    if (size === null || ax === null || ay === null || tracking === null) {
      throw refusal('VALUE', 'Sketch text dimensions resolve to missing or invalid parameters.');
    }
    out.push({
      kind: 'text',
      text: item.text,
      font: item.font,
      size,
      at: [ax, ay],
      ...(item.angle !== undefined ? { angle: item.angle } : {}),
      ...(tracking !== undefined && tracking !== 0 ? { tracking } : {}),
      tolerance: item.tolerance,
      ...(item.construction ? { construction: true } : {}),
      ...(item.id ? { ids: [item.id] } : {}),
    });
  }
  return out;
}

/** Convert `SketchTextShape[]` back into persisted `SketchTextItem[]` for storing on `SketchNode.texts`. */
export function sketchShapesToTexts(shapes: readonly SketchShape[]): SketchTextItem[] {
  const out: SketchTextItem[] = [];
  for (const s of shapes) {
    if (s.kind !== 'text') continue;
    out.push({
      text: s.text,
      font: s.font,
      size: s.size,
      at: [s.at[0], s.at[1]],
      ...(s.angle !== undefined ? { angle: s.angle } : {}),
      ...(s.tracking !== undefined ? { tracking: s.tracking } : {}),
      tolerance: normalizedTextTolerance(s.size, s.tolerance),
      ...(s.construction ? { construction: true } : {}),
      ...(s.ids?.[0] ? { id: s.ids[0] } : {}),
    });
  }
  return out;
}

/**
 * Convert an unexploded text-bearing `SketchNode` (`profile: 'text'` or `node.texts`) into an ordinary editable
 * closed-loop `SketchNode` preserving existing geometry, plane, tags, and outer/hole classification.
 */
export function explodeSketchNodeTexts(
  node: SketchNode & NodeExtras,
  parameters: Readonly<Record<string, number>> = {},
  options: ExplodeSketchTextOptions & { readonly existingShapes?: readonly SketchShape[] } = {},
): { readonly node: SketchNode & NodeExtras; readonly cubicCurves: Curve[]; readonly explodedCount: number } {
  const texts = node.texts;
  if (node.profile !== 'text' && (!texts || !texts.length)) {
    throw refusal('BAD_VALUE', 'The selected sketch has no unexploded text entities.');
  }
  const shapes: SketchShape[] = [...(options.existingShapes ?? []).filter(s => !s.construction && s.kind !== 'bezier' && s.kind !== 'text')];
  const cubicCurves: Curve[] = [];
  const explodedLoops = explodeSketchTextItemsToLoops(texts ?? [], parameters, {
    curveMode: options.curveMode,
    includeConstruction: true,
  });
  for (const c of explodedLoops.cubicCurves) cubicCurves.push(c);

  let constructionList: SketchShape[] = [...((node.construction ?? []) as SketchShape[])];
  for (let i = 0; i < (texts ?? []).length; i++) {
    const item = texts![i];
    const [textShape] = sketchTextsToShapes([item], parameters);
    const res = explodeSketchTextShape(textShape, { ...options, idPrefix: `${options.idPrefix ?? 'sk'}_t${i}` });
    if (textShape.construction) {
      constructionList = [...constructionList, ...res.shapes];
    } else {
      for (const poly of res.shapes) shapes.push(poly);
    }
  }

  if (!shapes.length) {
    throw refusal('BAD_VALUE', 'Cannot explode sketch text with only construction contours.');
  }
  const built = profileOf(shapes);
  if ('error' in built) throw refusal('BAD_VALUE', built.error);
  const baseLoop = loopOf(built.node);
  const merged: Record<string, unknown> = {
    ...built.node,
    profile: 'loop',
    segments: baseLoop,
    ...(built.node.regions ? { regions: built.node.regions } : {}),
    ...(built.node.holes ? { holes: built.node.holes } : {}),
    ...(node.plane ? { plane: node.plane } : {}),
    ...(node.planeRef !== undefined ? { planeRef: node.planeRef } : {}),
    ...(node.on ? { on: node.on } : {}),
    ...(node.pocketFloor !== undefined ? { pocketFloor: node.pocketFloor } : {}),
    ...(constructionList.length ? { construction: constructionList } : {}),
    ...(node.id !== undefined ? { id: node.id } : {}),
    ...(node.suppressed ? { suppressed: true } : {}),
    ...(node.bought !== undefined ? { bought: node.bought } : {}),
    ...(node.held !== undefined ? { held: node.held } : {}),
  };
  delete merged.texts;
  return { node: merged as unknown as SketchNode & NodeExtras, cubicCurves, explodedCount: shapes.length };
}
