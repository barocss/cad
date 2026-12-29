import { GEOMETRIC_GLYPHS, type GlyphContourDef } from './glyphsGeometric.js';
import { buildHangulGlyphDef, type WeightedGlyphSeg } from './glyphsHangul.js';

/**
 * Pure, deterministic, framework-free 2D vector block-stroke glyph builder for BaroCAD `emboss` & `engrave`.
 * Zero DOM, zero font files, zero external dependencies.
 *
 * Supports:
 *   - ASCII `A-Z` (case-insensitive) and `0-9`
 *   - Korean Hangul syllables (`가-힣`, U+AC00..U+D7A3) & Compatibility Jamo (`ㄱ-ㅣ`, U+3131..U+3163)
 *   - Engineering / CAD symbols: `°`, `Ø`/`ø`, `±`, `×`, `#`, `(`, `)`, `[`, `]`, `=`, `+`, `-`, `*`, `/`, `.`, `,`, `:`, `%`, `_`, `'`, `"`, space
 *   - Control & punctuation symbols: `<`, `>`, `|`, `~`, `^`, `@`, `&`, `!`, `?`
 *   - Hardware / media panel symbols: `▶`, `⏸`, `⏹`, `⏮`, `⏭`, `▲`, `▼`, `◀`, `●`, `⏻`
 *
 * Every stroke is emitted as either an axis-aligned rectangle (`kind: 'rect'`) or a clean CCW
 * 4-vertex oriented bar polygon (`kind: 'poly'`) so B-Rep extrusion + boolean union/difference
 * stays 100% watertight without zero-width tangent seams.
 */

export type GlyphStroke2D =
  | { readonly kind: 'rect'; readonly min: readonly [number, number]; readonly max: readonly [number, number] }
  | {
      readonly kind: 'poly';
      readonly points: readonly (readonly [number, number])[];
      readonly holes?: readonly (readonly (readonly [number, number])[])[];
    };

interface GlyphDef {
  readonly width: number;
  /** Segment list `[x0, y0, x1, y1, thicknessScale?]` in normalized glyph coordinates `[0..width] x [0..1]`. */
  readonly segs: readonly WeightedGlyphSeg[];
  /** Optional solid CCW polygon contours (used for crisp filled hardware/media icons). */
  readonly polys?: readonly (readonly (readonly [number, number])[])[];
  /** Optional smooth CCW outer contours with CW inner counter holes (geometric sans-serif glyphs). */
  readonly contours?: readonly GlyphContourDef[];
}

function buildRegularDiscPoly(cx: number, cy: number, r: number, sides = 12): (readonly [number, number])[] {
  const pts: [number, number][] = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return pts;
}

function buildPowerArcSegs(cx: number, cy: number, r: number): WeightedGlyphSeg[] {
  const segs: WeightedGlyphSeg[] = [];
  const startDeg = 128;
  const endDeg = 412;
  const steps = 8;
  for (let i = 0; i < steps; i++) {
    const a0 = ((startDeg + ((endDeg - startDeg) * i) / steps) * Math.PI) / 180;
    const a1 = ((startDeg + ((endDeg - startDeg) * (i + 1)) / steps) * Math.PI) / 180;
    segs.push([cx + Math.cos(a0) * r, cy + Math.sin(a0) * r, cx + Math.cos(a1) * r, cy + Math.sin(a1) * r, 0.78]);
  }
  segs.push([cx, cy + 0.02, cx, cy + r + 0.16, 0.85]);
  return segs;
}

const W = 0.6;
const MX = W / 2; // 0.30
const T = 0.13;   // stroke thickness
const HALF_T = T / 2;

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
  ',': {
    width: 0.24,
    segs: [[0.14, B + 0.08, 0.09, B - 0.02, 0.85]],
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
  '=': {
    width: 0.5,
    segs: [
      [L, 0.36, 0.5 - HALF_T, 0.36],
      [L, 0.64, 0.5 - HALF_T, 0.64],
    ],
  },
  '*': {
    width: 0.5,
    segs: [
      [0.25, 0.28, 0.25, 0.72, 0.8],
      [0.08, 0.36, 0.42, 0.64, 0.8],
      [0.08, 0.64, 0.42, 0.36, 0.8],
    ],
  },
  '×': {
    width: 0.52,
    segs: [
      [L, Q1, 0.52 - HALF_T, Q3, 0.85],
      [L, Q3, 0.52 - HALF_T, Q1, 0.85],
    ],
  },
  '±': {
    width: 0.54,
    segs: [
      [L, 0.64, 0.54 - HALF_T, 0.64, 0.82],
      [0.27, 0.44, 0.27, 0.84, 0.82],
      [L, 0.18, 0.54 - HALF_T, 0.18, 0.82],
    ],
  },
  '°': {
    width: 0.34,
    segs: [
      [0.07, 0.7, 0.07, 0.9, 0.7],
      [0.07, 0.9, 0.27, 0.9, 0.7],
      [0.27, 0.9, 0.27, 0.7, 0.7],
      [0.27, 0.7, 0.07, 0.7, 0.7],
    ],
  },
  'Ø': {
    width: 0.64,
    segs: [
      [0.1, 0.16, 0.1, 0.84, 0.82],
      [0.1, 0.84, 0.54, 0.84, 0.82],
      [0.54, 0.84, 0.54, 0.16, 0.82],
      [0.54, 0.16, 0.1, 0.16, 0.82],
      [0.05, 0.08, 0.59, 0.92, 0.8],
    ],
  },
  '#': {
    width: 0.62,
    segs: [
      [0.21, B, 0.21, TOP, 0.78],
      [0.41, B, 0.41, TOP, 0.78],
      [L, 0.36, 0.62 - HALF_T, 0.36, 0.78],
      [L, 0.64, 0.62 - HALF_T, 0.64, 0.78],
    ],
  },
  '%': {
    width: 0.62,
    segs: [
      [0.08, B, 0.54, TOP, 0.78],
      [0.08, 0.72, 0.22, 0.72, 0.72],
      [0.08, 0.88, 0.22, 0.88, 0.72],
      [0.08, 0.72, 0.08, 0.88, 0.72],
      [0.22, 0.72, 0.22, 0.88, 0.72],
      [0.4, 0.12, 0.54, 0.12, 0.72],
      [0.4, 0.28, 0.54, 0.28, 0.72],
      [0.4, 0.12, 0.4, 0.28, 0.72],
      [0.54, 0.12, 0.54, 0.28, 0.72],
    ],
  },
  '(': {
    width: 0.32,
    segs: [
      [0.23, TOP, 0.11, Q3, 0.85],
      [0.11, Q3, 0.11, Q1, 0.85],
      [0.11, Q1, 0.23, B, 0.85],
    ],
  },
  ')': {
    width: 0.32,
    segs: [
      [0.09, TOP, 0.21, Q3, 0.85],
      [0.21, Q3, 0.21, Q1, 0.85],
      [0.21, Q1, 0.09, B, 0.85],
    ],
  },
  '[': {
    width: 0.32,
    segs: [
      [0.24, TOP, 0.1, TOP, 0.85],
      [0.1, TOP, 0.1, B, 0.85],
      [0.1, B, 0.24, B, 0.85],
    ],
  },
  ']': {
    width: 0.32,
    segs: [
      [0.08, TOP, 0.22, TOP, 0.85],
      [0.22, TOP, 0.22, B, 0.85],
      [0.22, B, 0.08, B, 0.85],
    ],
  },
  "'": {
    width: 0.22,
    segs: [[0.11, 0.7, 0.11, TOP, 0.8]],
  },
  '"': {
    width: 0.34,
    segs: [
      [0.1, 0.7, 0.1, TOP, 0.75],
      [0.24, 0.7, 0.24, TOP, 0.75],
    ],
  },
  '<': {
    width: 0.52,
    segs: [
      [0.42, 0.8, 0.1, MID, 0.9],
      [0.1, MID, 0.42, 0.2, 0.9],
    ],
  },
  '>': {
    width: 0.52,
    segs: [
      [0.1, 0.8, 0.42, MID, 0.9],
      [0.42, MID, 0.1, 0.2, 0.9],
    ],
  },
  '|': {
    width: 0.26,
    segs: [[0.13, B, 0.13, TOP, 0.95]],
  },
  '~': {
    width: 0.58,
    segs: [
      [L, 0.48, 0.19, 0.6, 0.82],
      [0.19, 0.6, 0.39, 0.4, 0.82],
      [0.39, 0.4, 0.58 - HALF_T, 0.52, 0.82],
    ],
  },
  '^': {
    width: 0.52,
    segs: [
      [0.1, 0.62, 0.26, TOP, 0.88],
      [0.26, TOP, 0.42, 0.62, 0.88],
    ],
  },
  '!': {
    width: 0.26,
    segs: [
      [0.13, 0.34, 0.13, TOP, 0.95],
      [0.13, B, 0.13, B + 0.06, 0.95],
    ],
  },
  '?': {
    width: 0.54,
    segs: [
      [L, 0.78, 0.14, TOP, 0.85],
      [0.14, TOP, 0.4, TOP, 0.85],
      [0.4, TOP, 0.47, 0.74, 0.85],
      [0.47, 0.74, 0.27, 0.52, 0.85],
      [0.27, 0.52, 0.27, 0.34, 0.85],
      [0.27, B, 0.27, B + 0.06, 0.9],
    ],
  },
  '@': {
    width: 0.64,
    segs: [
      [L, Q1, L, Q3, 0.7],
      [L, Q3, 0.16, TOP, 0.7],
      [0.16, TOP, 0.48, TOP, 0.7],
      [0.48, TOP, 0.57, Q3, 0.7],
      [0.57, Q3, 0.57, 0.36, 0.7],
      [0.57, 0.36, 0.4, 0.36, 0.7],
      [L, Q1, 0.16, B, 0.7],
      [0.16, B, 0.48, B, 0.7],
      [0.24, 0.36, 0.24, 0.64, 0.68],
      [0.24, 0.64, 0.4, 0.64, 0.68],
      [0.4, 0.64, 0.4, 0.36, 0.68],
      [0.4, 0.36, 0.24, 0.36, 0.68],
    ],
  },
  '&': {
    width: 0.6,
    segs: [
      [0.14, TOP, 0.4, TOP, 0.78],
      [0.14, TOP, 0.14, 0.58, 0.78],
      [0.4, TOP, 0.4, 0.62, 0.78],
      [0.14, 0.58, 0.52, B, 0.78],
      [0.1, Q1, 0.4, 0.62, 0.78],
      [0.1, Q1, 0.18, B, 0.78],
      [0.18, B, 0.36, B, 0.78],
      [0.36, B, 0.52, 0.36, 0.78],
    ],
  },
  '▶': {
    width: 0.56,
    segs: [],
    polys: [[[0.08, 0.16], [0.5, 0.5], [0.08, 0.84]]],
  },
  '◀': {
    width: 0.56,
    segs: [],
    polys: [[[0.48, 0.16], [0.48, 0.84], [0.06, 0.5]]],
  },
  '▲': {
    width: 0.56,
    segs: [],
    polys: [[[0.08, 0.22], [0.48, 0.22], [0.28, 0.78]]],
  },
  '▼': {
    width: 0.56,
    segs: [],
    polys: [[[0.08, 0.78], [0.28, 0.22], [0.48, 0.78]]],
  },
  '⏸': {
    width: 0.52,
    segs: [
      [0.15, 0.2, 0.15, 0.8, 1.3],
      [0.37, 0.2, 0.37, 0.8, 1.3],
    ],
  },
  '⏹': {
    width: 0.56,
    segs: [[0.28, 0.5, 0.28, 0.5, 3.6]],
  },
  '⏮': {
    width: 0.62,
    segs: [[0.12, 0.22, 0.12, 0.78, 1.05]],
    polys: [[[0.55, 0.18], [0.55, 0.82], [0.19, 0.5]]],
  },
  '⏭': {
    width: 0.62,
    segs: [[0.5, 0.22, 0.5, 0.78, 1.05]],
    polys: [[[0.07, 0.18], [0.43, 0.5], [0.07, 0.82]]],
  },
  '●': {
    width: 0.56,
    segs: [],
    polys: [buildRegularDiscPoly(0.28, 0.5, 0.24, 12)],
  },
  '⏻': {
    width: 0.58,
    segs: buildPowerArcSegs(0.29, 0.44, 0.22),
  },
  '∞': {
    width: 0.86,
    segs: [
      [0.22, 0.30, 0.08, 0.42], [0.08, 0.42, 0.08, 0.58], [0.08, 0.58, 0.22, 0.70],
      [0.22, 0.70, 0.43, 0.50], [0.43, 0.50, 0.64, 0.30], [0.64, 0.30, 0.78, 0.42],
      [0.78, 0.42, 0.78, 0.58], [0.78, 0.58, 0.64, 0.70], [0.64, 0.70, 0.43, 0.50],
      [0.43, 0.50, 0.22, 0.30],
    ],
  },
};

export const MAX_VECTOR_TEXT_LENGTH = 128;
export const MAX_VECTOR_TEXT_STROKES = 1200;

const CHAR_SPACING = 0.18;

function resolveGlyphDef(rawChar: string): GlyphDef | null {
  if (rawChar === 'ø') return GEOMETRIC_GLYPHS['Ø'] ?? GLYPHS['Ø'];
  const upper = rawChar >= 'a' && rawChar <= 'z' ? rawChar.toUpperCase() : rawChar;
  const geoDef = GEOMETRIC_GLYPHS[upper];
  if (geoDef) return geoDef;
  const staticDef = GLYPHS[upper];
  if (staticDef) return staticDef;
  return buildHangulGlyphDef(rawChar);
}

export interface VectorTextCharGroup {
  /** Character horizontal center offset from the whole string center, in mm. */
  readonly centerX: number;
  /** Strokes in character-local 2D coordinates (centered at x=0, y=0). */
  readonly strokes: readonly GlyphStroke2D[];
}

export interface VectorTextCharLayout {
  readonly totalWidth: number;
  readonly chars: readonly VectorTextCharGroup[];
}

function appendGlyphDefStrokes(
  def: GlyphDef,
  xBase: number,
  yOrigin: number,
  size: number,
  baseHalfT: number,
  strokes: GlyphStroke2D[],
): void {
  for (const seg of def.segs) {
    const [ax, ay, bx, by, tScale] = seg;
    const halfT = baseHalfT * (tScale ?? 1);
    const x0 = xBase + ax * size;
    const y0 = yOrigin + ay * size;
    const x1 = xBase + bx * size;
    const y1 = yOrigin + by * size;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) {
      strokes.push({
        kind: 'rect',
        min: [x0 - halfT, y0 - halfT],
        max: [x0 + halfT, y0 + halfT],
      });
    } else if (Math.abs(dy) < 1e-6) {
      const minX = Math.min(x0, x1) - halfT;
      const maxX = Math.max(x0, x1) + halfT;
      strokes.push({
        kind: 'rect',
        min: [minX, y0 - halfT],
        max: [maxX, y0 + halfT],
      });
    } else if (Math.abs(dx) < 1e-6) {
      const minY = Math.min(y0, y1) - halfT;
      const maxY = Math.max(y0, y1) + halfT;
      strokes.push({
        kind: 'rect',
        min: [x0 - halfT, minY],
        max: [x0 + halfT, maxY],
      });
    } else {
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
  if (def.polys) {
    for (const poly of def.polys) {
      strokes.push({
        kind: 'poly',
        points: poly.map(([px, py]) => [xBase + px * size, yOrigin + py * size] as const),
      });
    }
  }
  if (def.contours) {
    for (const c of def.contours) {
      strokes.push({
        kind: 'poly',
        points: c.outer.map(([px, py]) => [xBase + px * size, yOrigin + py * size] as const),
        ...(c.holes && c.holes.length > 0
          ? {
              holes: c.holes.map((h) =>
                h.map(([px, py]) => [xBase + px * size, yOrigin + py * size] as const),
              ),
            }
          : {}),
      });
    }
  }
}

function resolveValidatedTextGlyphs(text: string, size: number): { defs: GlyphDef[]; totalNormW: number } {
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new Error('Text must be a non-empty string');
  }
  if (!Number.isFinite(size) || size <= 0) {
    throw new Error('Text size must be a positive finite number');
  }
  const normalized = text.normalize('NFC');
  const chars = Array.from(normalized);
  if (chars.length > MAX_VECTOR_TEXT_LENGTH) {
    throw new Error(
      `Text length (${chars.length}) exceeds maximum (${MAX_VECTOR_TEXT_LENGTH} characters)`,
    );
  }
  const defs: GlyphDef[] = [];
  let totalStrokes = 0;
  for (const ch of chars) {
    const def = resolveGlyphDef(ch);
    if (!def) {
      throw new Error(
        `Unsupported character "${ch}" in text "${text}" (supported: A-Z, 0-9, Korean Hangul 가-힣/ㄱ-ㅣ, CAD symbols ° Ø ± × ∞ # ( ) [ ] = + - * / . , : % _ ' " space, control < > | ~ ^ @ & ! ?, and panel symbols ▶ ⏸ ⏹ ⏮ ⏭ ▲ ▼ ◀ ● ⏻)`,
      );
    }
    totalStrokes += def.segs.length + (def.polys?.length ?? 0) + (def.contours?.length ?? 0);
    defs.push(def);
  }
  if (totalStrokes > MAX_VECTOR_TEXT_STROKES) {
    throw new Error(
      `Text "${text}" generates ${totalStrokes} strokes, exceeding maximum (${MAX_VECTOR_TEXT_STROKES})`,
    );
  }
  let totalNormW = 0;
  for (let i = 0; i < defs.length; i++) {
    totalNormW += defs[i].width;
    if (i < defs.length - 1) totalNormW += CHAR_SPACING;
  }
  return { defs, totalNormW };
}

/**
 * Lays out a string as per-character stroke groups in character-local coordinates
 * so callers can place each glyph tangent along a planar circular arc or cylinder.
 */
export function layoutVectorTextCharGroups(text: string, size: number): VectorTextCharLayout {
  const { defs, totalNormW } = resolveValidatedTextGlyphs(text, size);
  const totalWidth = totalNormW * size;
  const baseHalfT = HALF_T * size;
  const yOrigin = -size / 2;
  const chars: VectorTextCharGroup[] = [];
  let cursor = 0;
  for (let i = 0; i < defs.length; i++) {
    const def = defs[i];
    const strokes: GlyphStroke2D[] = [];
    appendGlyphDefStrokes(def, (-def.width * size) / 2, yOrigin, size, baseHalfT, strokes);
    const centerX = (cursor + def.width * 0.5 - totalNormW * 0.5) * size;
    if (strokes.length > 0) chars.push({ centerX, strokes });
    cursor += def.width + CHAR_SPACING;
  }
  return { totalWidth, chars };
}

/**
 * Converts a string into centered 2D vector stroke shapes scaled by `size` (mm) and shifted by `offset`.
 * Throws a clear error if `text` is empty/whitespace-only, exceeds length/stroke caps, or contains an unsupported character.
 */
export function layoutVectorTextStrokes(
  text: string,
  size: number,
  offset: readonly [number, number] = [0, 0],
): GlyphStroke2D[] {
  if (!Number.isFinite(offset[0]) || !Number.isFinite(offset[1])) {
    throw new Error('Text offset must be finite');
  }
  const { defs, totalNormW } = resolveValidatedTextGlyphs(text, size);
  const xOrigin = offset[0] - (totalNormW * size) / 2;
  const yOrigin = offset[1] - size / 2;
  const baseHalfT = HALF_T * size;
  const strokes: GlyphStroke2D[] = [];
  let cursor = 0;
  for (let i = 0; i < defs.length; i++) {
    const def = defs[i];
    appendGlyphDefStrokes(def, xOrigin + cursor * size, yOrigin, size, baseHalfT, strokes);
    cursor += def.width + CHAR_SPACING;
  }
  return strokes;
}
