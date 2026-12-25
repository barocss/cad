// Compact parametric Hangul syllable (U+AC00..U+D7A3) & compatibility jamo (U+3131..U+3163)
// stroke and closed-outline composer (#5467).
// Pure geometric definitions (MIT) — composes all 11,172 modern Hangul syllables from 14 base
// consonant + 14 base vowel stroke primitives with zero external font data.

import { booleanCurveRegions, CadNumericPolicy, isCurvedArrangementError, type CurveSegment2 } from '@barocss/cad';

export interface HangulStroke2D {
  readonly closed: boolean;
  readonly points: readonly (readonly [number, number])[];
}

export interface HangulGlyphStrokes {
  readonly advance: number;
  readonly strokes: readonly HangulStroke2D[];
}

export interface HangulProfileLine {
  readonly kind: 'line';
  readonly start: [number, number];
}

export interface HangulProfileComponent {
  readonly outer: HangulProfileLine[];
  readonly holes: HangulProfileLine[][];
}

const S_BASE = 0xac00;
const S_END = 0xd7a3;
const CJ_BASE = 0x3131;
const CJ_END = 0x3163;
const V_COUNT = 21;
const T_COUNT = 28;
const N_COUNT = V_COUNT * T_COUNT; // 588

export const HANGUL_UNITS_PER_EM = 1000;
export const HANGUL_ADVANCE = 900;
const DEFAULT_STROKE_RATIO = 0.082;
const MIN_LINE = 1e-4;

type Pt = readonly [number, number];
type Box = readonly [x0: number, y0: number, x1: number, y1: number];
type LineSeg = Extract<CurveSegment2, { readonly kind: 'line' }>;

function poly(...points: Pt[]): HangulStroke2D {
  return { closed: false, points };
}

function ovalPts(cx: number, cy: number, rx: number, ry: number, segments = 12): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (2 * Math.PI * i) / segments;
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return pts;
}

function oval(cx: number, cy: number, rx: number, ry: number, segments = 12): HangulStroke2D {
  return { closed: true, points: ovalPts(cx, cy, rx, ry, segments) };
}

// 14 base consonants in normalized [0, 1] x [0, 1] (y=0 bottom, y=1 top)
// Indices: 0:ㄱ 1:ㄴ 2:ㄷ 3:ㄹ 4:ㅁ 5:ㅂ 6:ㅅ 7:ㅇ 8:ㅈ 9:ㅊ 10:ㅋ 11:ㅌ 12:ㅍ 13:ㅎ
const BASE_CONSONANTS: readonly (readonly HangulStroke2D[])[] = [
  /* 0 ㄱ */ [poly([0.08, 0.92], [0.92, 0.92], [0.92, 0.08])],
  /* 1 ㄴ */ [poly([0.12, 0.92], [0.12, 0.12], [0.92, 0.12])],
  /* 2 ㄷ */ [poly([0.9, 0.92], [0.12, 0.92], [0.12, 0.12], [0.9, 0.12])],
  /* 3 ㄹ */ [poly([0.1, 0.92], [0.9, 0.92], [0.9, 0.52], [0.1, 0.52], [0.1, 0.12], [0.9, 0.12])],
  /* 4 ㅁ */ [{ closed: true, points: [[0.12, 0.12], [0.88, 0.12], [0.88, 0.88], [0.12, 0.88]] }],
  /* 5 ㅂ */ [poly([0.14, 0.94], [0.14, 0.1], [0.86, 0.1], [0.86, 0.94]), poly([0.14, 0.52], [0.86, 0.52])],
  /* 6 ㅅ */ [poly([0.5, 0.94], [0.1, 0.08]), poly([0.46, 0.58], [0.9, 0.08])],
  /* 7 ㅇ */ [oval(0.5, 0.5, 0.4, 0.4, 12)],
  /* 8 ㅈ */ [poly([0.1, 0.9], [0.9, 0.9]), poly([0.52, 0.9], [0.1, 0.08]), poly([0.48, 0.56], [0.9, 0.08])],
  /* 9 ㅊ */ [poly([0.36, 0.98], [0.64, 0.98]), poly([0.1, 0.78], [0.9, 0.78]), poly([0.52, 0.78], [0.1, 0.06]), poly([0.48, 0.48], [0.9, 0.06])],
  /* 10 ㅋ */ [poly([0.1, 0.92], [0.9, 0.92], [0.9, 0.08]), poly([0.1, 0.54], [0.9, 0.54])],
  /* 11 ㅌ */ [poly([0.9, 0.92], [0.12, 0.92], [0.12, 0.12], [0.9, 0.12]), poly([0.12, 0.52], [0.84, 0.52])],
  /* 12 ㅍ */ [poly([0.08, 0.92], [0.92, 0.92]), poly([0.08, 0.12], [0.92, 0.12]), poly([0.32, 0.92], [0.32, 0.12]), poly([0.68, 0.92], [0.68, 0.12])],
  /* 13 ㅎ */ [poly([0.34, 0.98], [0.66, 0.98]), poly([0.08, 0.78], [0.92, 0.78]), oval(0.5, 0.36, 0.32, 0.28, 12)],
];

// Initial consonants (0..18) mapped to single [idx] or double [idxA, idxB] base consonant
const L_MAP: readonly (readonly number[])[] = [
  [0], [0, 0], [1], [2], [2, 2], [3], [4], [5], [5, 5], [6], [6, 6], [7], [8], [8, 8], [9], [10], [11], [12], [13],
];

// Final consonants (1..27; index 0 = none) mapped to single or cluster base consonants
const T_MAP: readonly (readonly number[])[] = [
  [],
  [0], [0, 0], [0, 6], [1], [1, 8], [1, 13], [2], [3],
  [3, 0], [3, 4], [3, 5], [3, 6], [3, 11], [3, 12], [3, 13],
  [4], [5], [5, 6], [6], [6, 6], [7], [8], [9], [10], [11], [12], [13],
];

// Vertical vowel primitives in normalized [0, 1] x [0, 1]
// 0:ㅏ 1:ㅐ 2:ㅑ 3:ㅒ 4:ㅓ 5:ㅔ 6:ㅕ 7:ㅖ 8:ㅣ
const VERT_VOWELS: readonly (readonly HangulStroke2D[])[] = [
  /* 0 ㅏ */ [poly([0.3, 0.96], [0.3, 0.04]), poly([0.3, 0.52], [0.92, 0.52])],
  /* 1 ㅐ */ [poly([0.2, 0.96], [0.2, 0.04]), poly([0.2, 0.52], [0.76, 0.52]), poly([0.78, 0.96], [0.78, 0.04])],
  /* 2 ㅑ */ [poly([0.28, 0.96], [0.28, 0.04]), poly([0.28, 0.66], [0.92, 0.66]), poly([0.28, 0.38], [0.92, 0.38])],
  /* 3 ㅒ */ [poly([0.18, 0.96], [0.18, 0.04]), poly([0.18, 0.66], [0.76, 0.66]), poly([0.18, 0.38], [0.76, 0.38]), poly([0.78, 0.96], [0.78, 0.04])],
  /* 4 ㅓ */ [poly([0.72, 0.96], [0.72, 0.04]), poly([0.08, 0.52], [0.72, 0.52])],
  /* 5 ㅔ */ [poly([0.48, 0.96], [0.48, 0.04]), poly([0.04, 0.52], [0.48, 0.52]), poly([0.86, 0.96], [0.86, 0.04])],
  /* 6 ㅕ */ [poly([0.72, 0.96], [0.72, 0.04]), poly([0.08, 0.66], [0.72, 0.66]), poly([0.08, 0.38], [0.72, 0.38])],
  /* 7 ㅖ */ [poly([0.48, 0.96], [0.48, 0.04]), poly([0.04, 0.66], [0.48, 0.66]), poly([0.04, 0.38], [0.48, 0.38]), poly([0.86, 0.96], [0.86, 0.04])],
  /* 8 ㅣ */ [poly([0.5, 0.96], [0.5, 0.04])],
];

// Horizontal vowel primitives in normalized [0, 1] x [0, 1]
// 0:ㅗ 1:ㅛ 2:ㅜ 3:ㅠ 4:ㅡ
const HORIZ_VOWELS: readonly (readonly HangulStroke2D[])[] = [
  /* 0 ㅗ */ [poly([0.04, 0.25], [0.96, 0.25]), poly([0.5, 0.25], [0.5, 0.92])],
  /* 1 ㅛ */ [poly([0.04, 0.25], [0.96, 0.25]), poly([0.34, 0.25], [0.34, 0.92]), poly([0.66, 0.25], [0.66, 0.92])],
  /* 2 ㅜ */ [poly([0.04, 0.78], [0.96, 0.78]), poly([0.5, 0.78], [0.5, 0.08])],
  /* 3 ㅠ */ [poly([0.04, 0.78], [0.96, 0.78]), poly([0.34, 0.78], [0.34, 0.08]), poly([0.66, 0.78], [0.66, 0.08])],
  /* 4 ㅡ */ [poly([0.04, 0.5], [0.96, 0.5])],
];

type VowelKind =
  | { readonly kind: 'vert'; readonly v: number }
  | { readonly kind: 'horiz'; readonly h: number }
  | { readonly kind: 'comp'; readonly h: number; readonly v: number };

// 21 medial vowels (V index 0..20)
const V_MAP: readonly VowelKind[] = [
  { kind: 'vert', v: 0 }, // 0 ㅏ
  { kind: 'vert', v: 1 }, // 1 ㅐ
  { kind: 'vert', v: 2 }, // 2 ㅑ
  { kind: 'vert', v: 3 }, // 3 ㅒ
  { kind: 'vert', v: 4 }, // 4 ㅓ
  { kind: 'vert', v: 5 }, // 5 ㅔ
  { kind: 'vert', v: 6 }, // 6 ㅕ
  { kind: 'vert', v: 7 }, // 7 ㅖ
  { kind: 'horiz', h: 0 }, // 8 ㅗ
  { kind: 'comp', h: 0, v: 0 }, // 9 ㅘ
  { kind: 'comp', h: 0, v: 1 }, // 10 ㅙ
  { kind: 'comp', h: 0, v: 8 }, // 11 ㅚ
  { kind: 'horiz', h: 1 }, // 12 ㅛ
  { kind: 'horiz', h: 2 }, // 13 ㅜ
  { kind: 'comp', h: 2, v: 4 }, // 14 ㅝ
  { kind: 'comp', h: 2, v: 5 }, // 15 ㅞ
  { kind: 'comp', h: 2, v: 8 }, // 16 ㅟ
  { kind: 'horiz', h: 3 }, // 17 ㅠ
  { kind: 'horiz', h: 4 }, // 18 ㅡ
  { kind: 'comp', h: 4, v: 8 }, // 19 ㅢ
  { kind: 'vert', v: 8 }, // 20 ㅣ
];

// Hangul Compatibility Jamo U+3131..U+314E (30 consonants) -> base consonant index pairs
const CJ_CONSONANTS: readonly (readonly number[])[] = [
  [0], [0, 0], [0, 6], [1], [1, 8], [1, 13], [2], [2, 2], [3],
  [3, 0], [3, 4], [3, 5], [3, 6], [3, 11], [3, 12], [3, 13],
  [4], [5], [5, 5], [5, 6], [6], [6, 6], [7], [8], [8, 8], [9], [10], [11], [12], [13],
];

function emitMapped(out: HangulStroke2D[], strokes: readonly HangulStroke2D[], box: Box): void {
  const [x0, y0, x1, y1] = box;
  const w = x1 - x0;
  const h = y1 - y0;
  for (const s of strokes) {
    out.push({
      closed: s.closed,
      points: s.points.map(([u, v]) => [Math.round(x0 + u * w), Math.round(y0 + v * h)] as const),
    });
  }
}

function emitConsonant(out: HangulStroke2D[], parts: readonly number[], box: Box): void {
  if (parts.length === 1) {
    emitMapped(out, BASE_CONSONANTS[parts[0]], box);
    return;
  }
  if (parts.length === 2) {
    const [x0, y0, x1, y1] = box;
    const w = x1 - x0;
    emitMapped(out, BASE_CONSONANTS[parts[0]], [x0, y0, x0 + w * 0.46, y1]);
    emitMapped(out, BASE_CONSONANTS[parts[1]], [x0 + w * 0.54, y0, x1, y1]);
  }
}

export function isHangulFallbackCodePoint(codePoint: number): boolean {
  return (codePoint >= S_BASE && codePoint <= S_END) || (codePoint >= CJ_BASE && codePoint <= CJ_END);
}

/** Synthesize em-space (0..1000) centerline strokes for any Hangul syllable or compatibility jamo. */
export function composeHangulStrokes(codePoint: number): HangulGlyphStrokes | null {
  if (codePoint >= S_BASE && codePoint <= S_END) {
    const s = codePoint - S_BASE;
    const lIdx = Math.floor(s / N_COUNT);
    const vIdx = Math.floor((s % N_COUNT) / T_COUNT);
    const tIdx = s % T_COUNT;
    const vowel = V_MAP[vIdx];
    const hasT = tIdx > 0;
    const strokes: HangulStroke2D[] = [];

    if (vowel.kind === 'vert') {
      if (!hasT) {
        emitConsonant(strokes, L_MAP[lIdx], [70, 120, 470, 660]);
        emitMapped(strokes, VERT_VOWELS[vowel.v], [540, 40, 840, 700]);
      } else {
        emitConsonant(strokes, L_MAP[lIdx], [70, 340, 470, 680]);
        emitMapped(strokes, VERT_VOWELS[vowel.v], [540, 310, 840, 700]);
        emitConsonant(strokes, T_MAP[tIdx], [150, 20, 750, 240]);
      }
    } else if (vowel.kind === 'horiz') {
      if (!hasT) {
        emitConsonant(strokes, L_MAP[lIdx], [160, 360, 740, 680]);
        emitMapped(strokes, HORIZ_VOWELS[vowel.h], [80, 90, 820, 280]);
      } else {
        emitConsonant(strokes, L_MAP[lIdx], [180, 470, 720, 690]);
        emitMapped(strokes, HORIZ_VOWELS[vowel.h], [80, 285, 820, 415]);
        emitConsonant(strokes, T_MAP[tIdx], [160, 20, 740, 220]);
      }
    } else {
      // Compound vowel (horizontal + vertical)
      if (!hasT) {
        emitConsonant(strokes, L_MAP[lIdx], [80, 380, 490, 680]);
        emitMapped(strokes, HORIZ_VOWELS[vowel.h], [70, 130, 530, 300]);
        emitMapped(strokes, VERT_VOWELS[vowel.v], [580, 40, 850, 700]);
      } else {
        emitConsonant(strokes, L_MAP[lIdx], [80, 465, 490, 690]);
        emitMapped(strokes, HORIZ_VOWELS[vowel.h], [70, 285, 530, 405]);
        emitMapped(strokes, VERT_VOWELS[vowel.v], [580, 275, 850, 700]);
        emitConsonant(strokes, T_MAP[tIdx], [150, 20, 750, 215]);
      }
    }

    return { advance: HANGUL_ADVANCE, strokes };
  }

  if (codePoint >= CJ_BASE && codePoint <= CJ_END) {
    const strokes: HangulStroke2D[] = [];
    if (codePoint <= 0x314e) {
      emitConsonant(strokes, CJ_CONSONANTS[codePoint - CJ_BASE], [140, 80, 760, 660]);
    } else {
      const vowel = V_MAP[codePoint - 0x314f];
      if (vowel.kind === 'vert') emitMapped(strokes, VERT_VOWELS[vowel.v], [240, 60, 680, 680]);
      else if (vowel.kind === 'horiz') emitMapped(strokes, HORIZ_VOWELS[vowel.h], [100, 220, 800, 520]);
      else {
        emitMapped(strokes, HORIZ_VOWELS[vowel.h], [80, 200, 540, 480]);
        emitMapped(strokes, VERT_VOWELS[vowel.v], [570, 60, 840, 680]);
      }
    }
    return { advance: HANGUL_ADVANCE, strokes };
  }

  return null;
}

function capsuleRing(ax: number, ay: number, bx: number, by: number, hw: number, capSteps = 3): LineSeg[] | null {
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy);
  if (!(len >= MIN_LINE)) return null;
  const baseAngle = Math.atan2(dy, dx);
  const pts: [number, number][] = [];
  for (let i = 0; i <= capSteps; i++) {
    const a = baseAngle - Math.PI / 2 + (Math.PI * i) / capSteps;
    pts.push([bx + hw * Math.cos(a), by + hw * Math.sin(a)]);
  }
  for (let i = 0; i <= capSteps; i++) {
    const a = baseAngle + Math.PI / 2 + (Math.PI * i) / capSteps;
    pts.push([ax + hw * Math.cos(a), ay + hw * Math.sin(a)]);
  }
  const segs: LineSeg[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    if (Math.hypot(q[0] - p[0], q[1] - p[1]) >= MIN_LINE) {
      segs.push({ kind: 'line', a: p, b: q });
    }
  }
  return segs.length >= 3 ? segs : null;
}

function signedLoopArea(segs: readonly CurveSegment2[]): number {
  let s = 0;
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (seg.kind !== 'line') continue;
    s += seg.a[0] * seg.b[1] - seg.b[0] * seg.a[1];
  }
  return s * 0.5;
}

function toProfileLines(segs: readonly CurveSegment2[], wantCcw: boolean): HangulProfileLine[] {
  const raw: [number, number][] = [];
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (seg.kind !== 'line') continue;
    const last = raw[raw.length - 1];
    if (!last || Math.hypot(seg.a[0] - last[0], seg.a[1] - last[1]) >= MIN_LINE) {
      raw.push([seg.a[0], seg.a[1]]);
    }
  }
  if (raw.length >= 2 && Math.hypot(raw[0][0] - raw[raw.length - 1][0], raw[0][1] - raw[raw.length - 1][1]) < MIN_LINE) {
    raw.pop();
  }
  const clean: [number, number][] = [];
  for (let i = 0; i < raw.length; i++) {
    const prev = raw[(i + raw.length - 1) % raw.length];
    const cur = raw[i];
    const next = raw[(i + 1) % raw.length];
    const ux = cur[0] - prev[0], uy = cur[1] - prev[1];
    const vx = next[0] - cur[0], vy = next[1] - cur[1];
    const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
    if (lu < MIN_LINE || lv < MIN_LINE) continue;
    const cross = Math.abs(ux * vy - uy * vx) / (lu * lv);
    if (cross < 1e-6 && (ux * vx + uy * vy) > 0) continue;
    clean.push(cur);
  }
  const area = signedLoopArea(segs);
  const ordered = (wantCcw ? area < 0 : area > 0) ? [...clean].reverse() : clean;
  return ordered.map(start => ({ kind: 'line' as const, start }));
}

/**
 * Synthesize closed, self-intersection-free CCW outer / CW hole profile components for one
 * Hangul syllable or compatibility jamo at CAD `originX` and em `size` (mm).
 */
export function buildHangulFallbackComponents(
  codePoint: number,
  size: number,
  originX: number,
): { readonly advance: number; readonly components: HangulProfileComponent[] } | null {
  const composed = composeHangulStrokes(codePoint);
  if (!composed) return null;
  const scale = size / HANGUL_UNITS_PER_EM;
  const advance = composed.advance * scale;
  const hw = Math.max(MIN_LINE * 2, size * DEFAULT_STROKE_RATIO * 0.5);
  const rings: LineSeg[][] = [];
  let coordScale = Math.max(1, Math.abs(originX) + advance, size);

  for (const stroke of composed.strokes) {
    const pts = stroke.points;
    const segCount = stroke.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < segCount; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const ax = originX + a[0] * scale;
      const ay = a[1] * scale;
      const bx = originX + b[0] * scale;
      const by = b[1] * scale;
      coordScale = Math.max(coordScale, Math.abs(ax), Math.abs(ay), Math.abs(bx), Math.abs(by));
      const ring = capsuleRing(ax, ay, bx, by, hw, 3);
      if (ring) rings.push(ring);
    }
  }

  const components: HangulProfileComponent[] = [];
  if (rings.length > 0) {
    const tol = Math.max(CadNumericPolicy.linearTolerance, CadNumericPolicy.relativeLinearTolerance * coordScale);
    let regions;
    try {
      regions = booleanCurveRegions(rings, [], 'union', tol, false);
    } catch (error) {
      if (isCurvedArrangementError(error)) return null;
      throw error;
    }
    for (const region of regions) {
      const outer = toProfileLines(region.outer, true);
      if (outer.length < 3) continue;
      const holes = region.holes.map(h => toProfileLines(h, false)).filter(h => h.length >= 3);
      components.push({ outer, holes });
    }
  }
  return { advance, components };
}
