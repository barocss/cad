import { BarocssError } from '@barocss/cad/api';
import {
  CadNumericPolicy,
  type Curve,
  type ExplodeTextCurveMode,
  type ExplodedProfilePrimitive,
} from '@barocss/cad';
import { EXTENSION_KEYS, getExtension } from '../../util/extensions';
import { resolveDim } from '../../doc/dim';
import type { LoopSegment, SketchTextItem } from '../../doc/types';
import { nextHangulLayoutScalar } from './layoutText';
import { readFontSource } from './source';
import type { TrueTypeFont } from './trueType';

export interface ExplodedTextComponent {
  readonly outer: readonly ExplodedProfilePrimitive[];
  readonly holes: readonly (readonly ExplodedProfilePrimitive[])[];
  readonly outerLoop: readonly unknown[];
  readonly holeLoops: readonly (readonly unknown[])[];
  readonly cubicCurves: readonly Curve[];
}

export interface ExplodedTextContoursResult {
  readonly components: readonly ExplodedTextComponent[];
  readonly cubicCurves: readonly Curve[];
  readonly bounds: { readonly min: readonly [number, number]; readonly max: readonly [number, number] };
}

export interface VcarveTextExtension {
  readonly explodeTextContours?: (
    contours: readonly (readonly unknown[])[],
    options?: {
      readonly scale?: number;
      readonly origin?: readonly [number, number];
      readonly angleDeg?: number;
      readonly curveMode?: ExplodeTextCurveMode;
      readonly tolerance?: number;
      readonly idPrefix?: string;
    },
  ) => ExplodedTextContoursResult;
}

const MAX_COORDINATE = CadNumericPolicy.coordinateAbs;
const MAX_SCALARS = 256;

export interface ExplodeFontTextOptions {
  readonly size: number;
  readonly tolerance: number;
  readonly tracking?: number;
  readonly at?: readonly [number, number];
  readonly angleDeg?: number;
  readonly curveMode?: ExplodeTextCurveMode;
  readonly idPrefix?: string;
}

export interface ExplodedFontGlyph {
  readonly codePoint: number;
  readonly glyphId: number;
  readonly origin: readonly [number, number];
  readonly advance: number;
  readonly components: readonly ExplodedTextComponent[];
  readonly cubicCurves: readonly Curve[];
}

export interface ExplodedFontTextResult {
  readonly advance: number;
  readonly bounds: { readonly min: readonly [number, number]; readonly max: readonly [number, number] };
  readonly glyphs: readonly ExplodedFontGlyph[];
  readonly components: readonly ExplodedTextComponent[];
  readonly cubicCurves: readonly Curve[];
}

function fail(code: string, message: string): never {
  throw new BarocssError(code, message, undefined, { source: 'font-explode' });
}

function finiteCoord(value: number): number {
  if (!Number.isFinite(value) || Math.abs(value) > MAX_COORDINATE) {
    fail('FONT_EXPLODE_INPUT', 'Placed font coordinate exceeds CAD modeling range.');
  }
  return value;
}

/**
 * Explode a string of TrueType glyphs into smooth lines/arcs and exact quadratic-to-cubic BSpline
 * `Curve`s, preserving outer contours and inner holes (`curve-arrangement` union per glyph).
 */
export function explodeFontText(
  font: TrueTypeFont,
  text: string,
  options: ExplodeFontTextOptions,
): ExplodedFontTextResult {
  if (!font || typeof font.glyph !== 'function' || !font.metrics || !Number.isFinite(font.metrics.unitsPerEm) || font.metrics.unitsPerEm <= 0) {
    fail('FONT_EXPLODE_INPUT', 'A parsed TrueType font is required.');
  }
  if (typeof text !== 'string' || !options || !Number.isFinite(options.size) || options.size <= 0 || options.size > MAX_COORDINATE) {
    fail('FONT_EXPLODE_INPUT', 'A text string and positive CAD em size are required.');
  }
  const { size, tolerance } = options;
  const tracking = options.tracking ?? 0;
  const at = options.at ?? [0, 0];
  const angleDeg = options.angleDeg ?? 0;
  const curveMode = options.curveMode ?? 'arcs-and-lines';
  const idPrefix = options.idPrefix ?? 'text';
  if (!Number.isFinite(tolerance) || tolerance < CadNumericPolicy.linearTolerance || tolerance > size / 8) {
    fail('FONT_EXPLODE_INPUT', 'Curve tolerance must be finite, at least 1e-7 mm, and at most size / 8.');
  }
  if (!Number.isFinite(tracking) || Math.abs(tracking) > MAX_COORDINATE) {
    fail('FONT_EXPLODE_INPUT', 'Tracking must be finite and within CAD modeling range.');
  }
  if (!Number.isFinite(at[0]) || !Number.isFinite(at[1]) || Math.abs(at[0]) > MAX_COORDINATE || Math.abs(at[1]) > MAX_COORDINATE) {
    fail('FONT_EXPLODE_INPUT', 'Text anchor coordinates must be finite and within CAD modeling range.');
  }
  if (!Number.isFinite(angleDeg)) {
    fail('FONT_EXPLODE_INPUT', 'Text rotation angle must be finite.');
  }
  if (text.length > 2 * MAX_SCALARS) {
    fail('FONT_EXPLODE_BUDGET', 'Text run exceeds fixed scalar budget.');
  }

  const angleRad = (angleDeg * Math.PI) / 180;
  const cosA = Math.cos(angleRad);
  const sinA = Math.sin(angleRad);
  const scale = size / font.metrics.unitsPerEm;

  const vcarveExt = getExtension<VcarveTextExtension>(EXTENSION_KEYS.vcarveText);
  if (!vcarveExt?.explodeTextContours) {
    fail(
      'FONT_EXPLODE_PLUGIN_MISSING',
      `Extension "${EXTENSION_KEYS.vcarveText}" (explodeTextContours) is not registered. Call registerExtension("${EXTENSION_KEYS.vcarveText}", impl) before exploding text contours.`,
    );
  }

  const glyphs: ExplodedFontGlyph[] = [];
  const allComponents: ExplodedTextComponent[] = [];
  const allCubicCurves: Curve[] = [];
  let originX = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

  for (let offset = 0; offset < text.length;) {
    const { codePoint, nextOffset } = nextHangulLayoutScalar(text, offset, () =>
      fail('FONT_EXPLODE_INPUT', 'Only printable Unicode scalars are accepted.'),
    );
    if (glyphs.length >= MAX_SCALARS) fail('FONT_EXPLODE_BUDGET', 'Text run exceeds fixed scalar budget.');
    if (glyphs.length) originX = finiteCoord(originX + tracking);
    const glyph = font.glyph(codePoint);
    const advance = glyph.advance * scale;
    if (!Number.isSafeInteger(glyph.glyphId) || glyph.glyphId < 0 || !Number.isFinite(advance) || advance < 0) {
      fail('FONT_EXPLODE_INPUT', 'A glyph has invalid font metrics.');
    }
    const placedOrigin: [number, number] = [
      finiteCoord(at[0] + originX * cosA),
      finiteCoord(at[1] + originX * sinA),
    ];
    const exploded = vcarveExt.explodeTextContours(glyph.contours, {
      scale,
      origin: placedOrigin,
      angleDeg,
      tolerance,
      curveMode,
      idPrefix: `${idPrefix}_g${glyphs.length}`,
    });
    if (exploded.components.length) {
      minX = Math.min(minX, exploded.bounds.min[0]);
      minY = Math.min(minY, exploded.bounds.min[1]);
      maxX = Math.max(maxX, exploded.bounds.max[0]);
      maxY = Math.max(maxY, exploded.bounds.max[1]);
      for (const comp of exploded.components) allComponents.push(comp);
    }
    for (const c of exploded.cubicCurves) allCubicCurves.push(c);
    glyphs.push({
      codePoint,
      glyphId: glyph.glyphId,
      origin: placedOrigin,
      advance,
      components: exploded.components,
      cubicCurves: exploded.cubicCurves,
    });
    originX = finiteCoord(originX + advance);
    offset = nextOffset;
  }

  return {
    advance: originX,
    bounds: Number.isFinite(minX) ? { min: [minX, minY], max: [maxX, maxY] } : { min: [at[0], at[1]], max: [at[0], at[1]] },
    glyphs,
    components: allComponents,
    cubicCurves: allCubicCurves,
  };
}

export function primitiveToLoopSegment(seg: ExplodedProfilePrimitive): LoopSegment {
  return seg.kind === 'line'
    ? { kind: 'line', start: [seg.start[0], seg.start[1]] }
    : { kind: 'arc', start: [seg.start[0], seg.start[1]], center: [seg.center[0], seg.center[1]], direction: seg.direction };
}

/**
 * Convert `SketchTextItem[]` into kernel-ready closed `LoopSegment` outer/region/hole loops.
 */
export function explodeSketchTextItemsToLoops(
  items: readonly SketchTextItem[],
  parameters: Readonly<Record<string, number>> = {},
  options: { readonly curveMode?: ExplodeTextCurveMode; readonly includeConstruction?: boolean } = {},
): {
  readonly segments: LoopSegment[];
  readonly regions: LoopSegment[][];
  readonly holes: LoopSegment[][];
  readonly components: ExplodedTextComponent[];
  readonly cubicCurves: Curve[];
} {
  const outers: LoopSegment[][] = [];
  const holes: LoopSegment[][] = [];
  const components: ExplodedTextComponent[] = [];
  const cubicCurves: Curve[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.construction && !options.includeConstruction) continue;
    const size = resolveDim(item.size, parameters);
    const ax = resolveDim(item.at[0], parameters);
    const ay = resolveDim(item.at[1], parameters);
    const tracking = item.tracking === undefined ? 0 : resolveDim(item.tracking, parameters);
    if (size === null || size <= 0 || ax === null || ay === null || tracking === null) {
      fail('FONT_EXPLODE_INPUT', 'Sketch text dimensions do not resolve to finite values.');
    }
    const font = readFontSource(item.font);
    const result = explodeFontText(font, item.text, {
      size,
      tolerance: item.tolerance,
      tracking,
      at: [ax, ay],
      angleDeg: item.angle ?? 0,
      curveMode: options.curveMode,
      idPrefix: `st${i}`,
    });
    for (const c of result.cubicCurves) cubicCurves.push(c);
    for (const comp of result.components) {
      components.push(comp);
      outers.push(comp.outer.map(primitiveToLoopSegment));
      for (const h of comp.holes) holes.push(h.map(primitiveToLoopSegment));
    }
  }
  if (!outers.length) {
    fail('FONT_EXPLODE_GEOMETRY', 'Sketch text produced no closed glyph contour.');
  }
  return {
    segments: outers[0],
    regions: outers.slice(1),
    holes,
    components,
    cubicCurves,
  };
}
