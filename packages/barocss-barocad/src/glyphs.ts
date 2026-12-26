/**
 * Pure, deterministic, framework-free 2D vector block-stroke glyph builder for BaroCAD `emboss` & `engrave`.
 * Zero DOM, zero font files, zero external dependencies.
 *
 * Each glyph is defined on a normalized unit-height grid:
 *   - Height: [0, 1]
 *   - Nominal width: [0, 0.62] (narrower for I, 1, ., :, space)
 *   - Stroke thickness: 0.13 (scaled by `size`)
 *
 * Every stroke is emitted as either an axis-aligned rectangle (`kind: 'rect'`) or a clean CCW
 * 4-vertex oriented bar polygon (`kind: 'poly'`) so B-Rep extrusion + boolean union/difference
 * stays 100% watertight without zero-width tangent seams.
 */

export type GlyphStroke2D =
  | { readonly kind: 'rect'; readonly min: readonly [number, number]; readonly max: readonly [number, number] }
  | { readonly kind: 'poly'; readonly points: readonly (readonly [number, number])[] };

interface GlyphDef {
  readonly width: number;
  /** Segment list `[x0, y0, x1, y1]` in normalized glyph coordinates `[0..width] x [0..1]`. */
  readonly segs: readonly (readonly [number, number, number, number])[];
}

const W = 0.6;
const MX = W / 2; // 0.30
const T = 0.13;   // stroke thickness
const HALF_T = T / 2;

/**
 * Normalized centerline stroke definitions for `A-Z`, `0-9`, `-`, `_`, `.`, `/`, `+`, `:`, and space.
 * Centerlines are inset by `HALF_T` from `[0..W] x [0..1]` so stroked glyphs fit cleanly within bounds.
 */
const L = HALF_T;
const R = W - HALF_T;
const B = HALF_T;
const TOP = 1 - HALF_T;
const MID = 0.5;
const Q1 = 0.28;
const Q3 = 0.72;

const GLYPHS: Readonly<Record<string, GlyphDef>> = {
  ' ': { width: 0.36, segs: [] },
  A: {
    width: W,
    segs: [
      [L, B, MX, TOP],
      [MX, TOP, R, B],
      [L + 0.08, 0.36, R - 0.08, 0.36],
    ],
  },
  B: {
    width: W,
    segs: [
      [L, B, L, TOP],
      [L, TOP, R - 0.06, TOP],
      [R - 0.06, TOP, R, Q3],
      [R, Q3, R - 0.06, MID],
      [L, MID, R - 0.06, MID],
      [R - 0.06, MID, R, Q1],
      [R, Q1, R - 0.06, B],
      [L, B, R - 0.06, B],
    ],
  },
  C: {
    width: W,
    segs: [
      [R, TOP, L, TOP],
      [L, TOP, L, B],
      [L, B, R, B],
    ],
  },
  D: {
    width: W,
    segs: [
      [L, B, L, TOP],
      [L, TOP, R - 0.1, TOP],
      [R - 0.1, TOP, R, Q3],
      [R, Q3, R, Q1],
      [R, Q1, R - 0.1, B],
      [L, B, R - 0.1, B],
    ],
  },
  E: {
    width: W,
    segs: [
      [L, B, L, TOP],
      [L, TOP, R, TOP],
      [L, MID, R - 0.08, MID],
      [L, B, R, B],
    ],
  },
  F: {
    width: W,
    segs: [
      [L, B, L, TOP],
      [L, TOP, R, TOP],
      [L, MID, R - 0.08, MID],
    ],
  },
  G: {
    width: W,
    segs: [
      [R, TOP, L, TOP],
      [L, TOP, L, B],
      [L, B, R, B],
      [R, B, R, MID],
      [MX, MID, R, MID],
    ],
  },
  H: {
    width: W,
    segs: [
      [L, B, L, TOP],
      [R, B, R, TOP],
      [L, MID, R, MID],
    ],
  },
  I: {
    width: 0.36,
    segs: [
      [0.18, B, 0.18, TOP],
      [L, TOP, 0.36 - HALF_T, TOP],
      [L, B, 0.36 - HALF_T, B],
    ],
  },
  J: {
    width: W,
    segs: [
      [L, TOP, R, TOP],
      [R, TOP, R, B],
      [L, B, R, B],
      [L, B, L, Q1],
    ],
  },
  K: {
    width: W,
    segs: [
      [L, B, L, TOP],
      [L, MID, R, TOP],
      [L + 0.08, MID + 0.04, R, B],
    ],
  },
  L: {
    width: W,
    segs: [
      [L, TOP, L, B],
      [L, B, R, B],
    ],
  },
  M: {
    width: 0.68,
    segs: [
      [L, B, L, TOP],
      [L, TOP, 0.34, 0.38],
      [0.34, 0.38, 0.68 - HALF_T, TOP],
      [0.68 - HALF_T, TOP, 0.68 - HALF_T, B],
    ],
  },
  N: {
    width: W,
    segs: [
      [L, B, L, TOP],
      [L, TOP, R, B],
      [R, B, R, TOP],
    ],
  },
  O: {
    width: W,
    segs: [
      [L, B, L, TOP],
      [L, TOP, R, TOP],
      [R, TOP, R, B],
      [R, B, L, B],
    ],
  },
  P: {
    width: W,
    segs: [
      [L, B, L, TOP],
      [L, TOP, R, TOP],
      [R, TOP, R, MID],
      [R, MID, L, MID],
    ],
  },
  Q: {
    width: W,
    segs: [
      [L, B, L, TOP],
      [L, TOP, R, TOP],
      [R, TOP, R, B],
      [R, B, L, B],
      [MX, 0.28, R + 0.02, B - 0.02],
    ],
  },
  R: {
    width: W,
    segs: [
      [L, B, L, TOP],
      [L, TOP, R, TOP],
      [R, TOP, R, MID],
      [R, MID, L, MID],
      [MX, MID, R, B],
    ],
  },
  S: {
    width: W,
    segs: [
      [R, TOP, L, TOP],
      [L, TOP, L, MID],
      [L, MID, R, MID],
      [R, MID, R, B],
      [R, B, L, B],
    ],
  },
  T: {
    width: W,
    segs: [
      [L, TOP, R, TOP],
      [MX, TOP, MX, B],
    ],
  },
  U: {
    width: W,
    segs: [
      [L, TOP, L, B],
      [L, B, R, B],
      [R, B, R, TOP],
    ],
  },
  V: {
    width: W,
    segs: [
      [L, TOP, MX, B],
      [MX, B, R, TOP],
    ],
  },
  W: {
    width: 0.72,
    segs: [
      [L, TOP, 0.2, B],
      [0.2, B, 0.36, 0.56],
      [0.36, 0.56, 0.52, B],
      [0.52, B, 0.72 - HALF_T, TOP],
    ],
  },
  X: {
    width: W,
    segs: [
      [L, TOP, R, B],
      [L, B, R, TOP],
    ],
  },
  Y: {
    width: W,
    segs: [
      [L, TOP, MX, MID],
      [R, TOP, MX, MID],
      [MX, MID, MX, B],
    ],
  },
  Z: {
    width: W,
    segs: [
      [L, TOP, R, TOP],
      [R, TOP, L, B],
      [L, B, R, B],
    ],
  },
  '0': {
    width: W,
    segs: [
      [L, B, L, TOP],
      [L, TOP, R, TOP],
      [R, TOP, R, B],
      [R, B, L, B],
      [L, B, R, TOP],
    ],
  },
  '1': {
    width: 0.42,
    segs: [
      [0.21, B, 0.21, TOP],
      [L, Q3, 0.21, TOP],
      [L, B, 0.42 - HALF_T, B],
    ],
  },
  '2': {
    width: W,
    segs: [
      [L, TOP, R, TOP],
      [R, TOP, R, MID],
      [R, MID, L, MID],
      [L, MID, L, B],
      [L, B, R, B],
    ],
  },
  '3': {
    width: W,
    segs: [
      [L, TOP, R, TOP],
      [R, TOP, R, B],
      [L, MID, R, MID],
      [L, B, R, B],
    ],
  },
  '4': {
    width: W,
    segs: [
      [L, TOP, L, MID],
      [L, MID, R, MID],
      [R, TOP, R, B],
    ],
  },
  '5': {
    width: W,
    segs: [
      [R, TOP, L, TOP],
      [L, TOP, L, MID],
      [L, MID, R, MID],
      [R, MID, R, B],
      [R, B, L, B],
    ],
  },
  '6': {
    width: W,
    segs: [
      [R, TOP, L, TOP],
      [L, TOP, L, B],
      [L, MID, R, MID],
      [R, MID, R, B],
      [L, B, R, B],
    ],
  },
  '7': {
    width: W,
    segs: [
      [L, TOP, R, TOP],
      [R, TOP, MX - 0.04, B],
    ],
  },
  '8': {
    width: W,
    segs: [
      [L, B, L, TOP],
      [L, TOP, R, TOP],
      [R, TOP, R, B],
      [R, B, L, B],
      [L, MID, R, MID],
    ],
  },
  '9': {
    width: W,
    segs: [
      [L, TOP, R, TOP],
      [L, TOP, L, MID],
      [L, MID, R, MID],
      [R, TOP, R, B],
      [L, B, R, B],
    ],
  },
  '-': {
    width: 0.44,
    segs: [[L, MID, 0.44 - HALF_T, MID]],
  },
  '_': {
    width: 0.56,
    segs: [[L, B, 0.56 - HALF_T, B]],
  },
  '.': {
    width: 0.24,
    segs: [[0.12, B, 0.12, B + 0.06]],
  },
  '/': {
    width: 0.52,
    segs: [[L, B, 0.52 - HALF_T, TOP]],
  },
  '+': {
    width: 0.52,
    segs: [
      [L, MID, 0.52 - HALF_T, MID],
      [0.26, Q1, 0.26, Q3],
    ],
  },
  ':': {
    width: 0.24,
    segs: [
      [0.12, Q1, 0.12, Q1 + 0.06],
      [0.12, Q3 - 0.06, 0.12, Q3],
    ],
  },
};

const CHAR_SPACING = 0.18;

/**
 * Converts a string into centered 2D vector stroke shapes scaled by `size` (mm) and shifted by `offset`.
 * Throws a clear error if `text` is empty/whitespace-only or contains an unsupported character.
 */
export function layoutVectorTextStrokes(
  text: string,
  size: number,
  offset: readonly [number, number] = [0, 0],
): GlyphStroke2D[] {
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new Error('Text must be a non-empty string');
  }
  if (!Number.isFinite(size) || size <= 0) {
    throw new Error('Text size must be a positive finite number');
  }
  if (!Number.isFinite(offset[0]) || !Number.isFinite(offset[1])) {
    throw new Error('Text offset must be finite');
  }

  const upper = text.toUpperCase();
  const defs: GlyphDef[] = [];
  for (let i = 0; i < upper.length; i++) {
    const ch = upper[i];
    const def = GLYPHS[ch];
    if (!def) {
      throw new Error(
        `Unsupported character "${ch}" in text "${text}" (supported: A-Z, 0-9, -, _, ., /, +, :, space)`,
      );
    }
    defs.push(def);
  }

  let totalNormW = 0;
  for (let i = 0; i < defs.length; i++) {
    totalNormW += defs[i].width;
    if (i < defs.length - 1) totalNormW += CHAR_SPACING;
  }

  const xOrigin = offset[0] - (totalNormW * size) / 2;
  const yOrigin = offset[1] - size / 2;
  const halfT = HALF_T * size;

  const strokes: GlyphStroke2D[] = [];
  let cursor = 0;

  for (let i = 0; i < defs.length; i++) {
    const def = defs[i];
    for (const [ax, ay, bx, by] of def.segs) {
      const x0 = xOrigin + (cursor + ax) * size;
      const y0 = yOrigin + ay * size;
      const x1 = xOrigin + (cursor + bx) * size;
      const y1 = yOrigin + by * size;
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len = Math.hypot(dx, dy);
      if (len < 1e-6) {
        // Square dot
        strokes.push({
          kind: 'rect',
          min: [x0 - halfT, y0 - halfT],
          max: [x0 + halfT, y0 + halfT],
        });
      } else if (Math.abs(dy) < 1e-6) {
        // Horizontal axis-aligned stroke
        const minX = Math.min(x0, x1) - halfT;
        const maxX = Math.max(x0, x1) + halfT;
        strokes.push({
          kind: 'rect',
          min: [minX, y0 - halfT],
          max: [maxX, y0 + halfT],
        });
      } else if (Math.abs(dx) < 1e-6) {
        // Vertical axis-aligned stroke
        const minY = Math.min(y0, y1) - halfT;
        const maxY = Math.max(y0, y1) + halfT;
        strokes.push({
          kind: 'rect',
          min: [x0 - halfT, minY],
          max: [x0 + halfT, maxY],
        });
      } else {
        // Diagonal stroke: CCW oriented rectangle with square end-caps (halfT extension)
        const ux = dx / len;
        const uy = dy / len;
        const nx = -uy * halfT;
        const ny = ux * halfT;
        const ex = ux * halfT;
        const ey = uy * halfT;
        const sx0 = x0 - ex;
        const sy0 = y0 - ey;
        const sx1 = x1 + ex;
        const sy1 = y1 + ey;
        // CCW order: (s0 - n) -> (s1 - n) -> (s1 + n) -> (s0 + n)
        strokes.push({
          kind: 'poly',
          points: [
            [sx0 - nx, sy0 - ny],
            [sx1 - nx, sy1 - ny],
            [sx1 + nx, sy1 + ny],
            [sx0 + nx, sy0 + ny],
          ],
        });
      }
    }
    cursor += def.width + CHAR_SPACING;
  }

  return strokes;
}
