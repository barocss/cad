/**
 * Algorithmic vector block-stroke synthesis for Korean Hangul syllables (`가..힣`, U+AC00..U+D7A3)
 * and Hangul Compatibility Jamo (`ㄱ..ㅣ`, U+3131..U+3163).
 *
 * Every modern Hangul syllable `cp` decomposes algebraically:
 *   code    = cp - 0xAC00
 *   initial = Math.floor(code / 588)         (19 modern Choseong)
 *   medial  = Math.floor((code % 588) / 28)  (21 modern Jungseong)
 *   final   = code % 28                      (0 = none, 1..27 = modern Jongseong)
 *
 * Each basic consonant (`14`) and basic vowel (`10`) is rendered inside a bounding sub-box
 * `[x0, y0, x1, y1]` using non-degenerate centerline segments with normalized stroke scale `0.58`.
 */

export type WeightedGlyphSeg = readonly [
  ax: number,
  ay: number,
  bx: number,
  by: number,
  thicknessScale?: number,
];

interface SubBox {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

const HANGUL_W = 0.84;
const HS = 0.58; // stroke thickness scale relative to Latin HALF_T (0.13 * 0.58 = 0.0754)

const INITIALS = [
  'ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ',
  'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ',
] as const;

const MEDIALS = [
  'ㅏ', 'ㅐ', 'ㅑ', 'ㅒ', 'ㅓ', 'ㅔ', 'ㅕ', 'ㅖ',
  'ㅗ', 'ㅘ', 'ㅙ', 'ㅚ', 'ㅛ', 'ㅜ', 'ㅝ', 'ㅞ', 'ㅟ', 'ㅠ', 'ㅡ', 'ㅢ', 'ㅣ',
] as const;

const FINALS = [
  '', 'ㄱ', 'ㄲ', 'ㄳ', 'ㄴ', 'ㄵ', 'ㄶ', 'ㄷ', 'ㄹ',
  'ㄺ', 'ㄻ', 'ㄼ', 'ㄽ', 'ㄾ', 'ㄿ', 'ㅀ', 'ㅁ', 'ㅂ',
  'ㅄ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ',
] as const;

const DOUBLE_CONSONANTS: Readonly<Record<string, readonly [string, string]>> = {
  'ㄲ': ['ㄱ', 'ㄱ'],
  'ㄸ': ['ㄷ', 'ㄷ'],
  'ㅃ': ['ㅂ', 'ㅂ'],
  'ㅆ': ['ㅅ', 'ㅅ'],
  'ㅉ': ['ㅈ', 'ㅈ'],
  'ㄳ': ['ㄱ', 'ㅅ'],
  'ㄵ': ['ㄴ', 'ㅈ'],
  'ㄶ': ['ㄴ', 'ㅎ'],
  'ㄺ': ['ㄹ', 'ㄱ'],
  'ㄻ': ['ㄹ', 'ㅁ'],
  'ㄼ': ['ㄹ', 'ㅂ'],
  'ㄽ': ['ㄹ', 'ㅅ'],
  'ㄾ': ['ㄹ', 'ㅌ'],
  'ㄿ': ['ㄹ', 'ㅍ'],
  'ㅀ': ['ㄹ', 'ㅎ'],
  'ㅄ': ['ㅂ', 'ㅅ'],
};

const MIXED_MEDIALS: Readonly<Record<string, readonly [under: string, right: string]>> = {
  'ㅘ': ['ㅗ', 'ㅏ'],
  'ㅙ': ['ㅗ', 'ㅐ'],
  'ㅚ': ['ㅗ', 'ㅣ'],
  'ㅝ': ['ㅜ', 'ㅓ'],
  'ㅞ': ['ㅜ', 'ㅔ'],
  'ㅟ': ['ㅜ', 'ㅣ'],
  'ㅢ': ['ㅡ', 'ㅣ'],
};

const UNDER_MEDIALS = new Set<string>(['ㅗ', 'ㅛ', 'ㅜ', 'ㅠ', 'ㅡ']);

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

function emitConsonantInBox(jamo: string, box: SubBox, out: WeightedGlyphSeg[]): void {
  const pair = DOUBLE_CONSONANTS[jamo];
  if (pair) {
    const w = box.x1 - box.x0;
    const gap = Math.min(0.035, w * 0.08);
    const xm = (box.x0 + box.x1) / 2;
    emitConsonantInBox(pair[0], { x0: box.x0, y0: box.y0, x1: xm - gap, y1: box.y1 }, out);
    emitConsonantInBox(pair[1], { x0: xm + gap, y0: box.y0, x1: box.x1, y1: box.y1 }, out);
    return;
  }

  const { x0, y0, x1, y1 } = box;
  const xm = (x0 + x1) / 2;
  const ym = (y0 + y1) / 2;
  const push = (ax: number, ay: number, bx: number, by: number): void => {
    out.push([ax, ay, bx, by, HS]);
  };

  switch (jamo) {
    case 'ㄱ':
      push(x0, y1, x1, y1);
      push(x1, y1, x1, y0);
      break;
    case 'ㄴ':
      push(x0, y1, x0, y0);
      push(x0, y0, x1, y0);
      break;
    case 'ㄷ':
      push(x0, y1, x1, y1);
      push(x0, y1, x0, y0);
      push(x0, y0, x1, y0);
      break;
    case 'ㄹ':
      push(x0, y1, x1, y1);
      push(x1, y1, x1, ym);
      push(x0, ym, x1, ym);
      push(x0, ym, x0, y0);
      push(x0, y0, x1, y0);
      break;
    case 'ㅁ':
      push(x0, y1, x1, y1);
      push(x1, y1, x1, y0);
      push(x1, y0, x0, y0);
      push(x0, y0, x0, y1);
      break;
    case 'ㅂ':
      push(x0, y1, x0, y0);
      push(x1, y1, x1, y0);
      push(x0, ym, x1, ym);
      push(x0, y0, x1, y0);
      break;
    case 'ㅅ': {
      const apexY = lerp(y0, y1, 0.88);
      push(xm, apexY, x0, y0);
      push(xm, lerp(y0, apexY, 0.65), x1, y0);
      break;
    }
    case 'ㅇ': {
      const dx = (x1 - x0) * 0.22;
      const dy = (y1 - y0) * 0.22;
      push(x0 + dx, y1, x1 - dx, y1);
      push(x1 - dx, y1, x1, y1 - dy);
      push(x1, y1 - dy, x1, y0 + dy);
      push(x1, y0 + dy, x1 - dx, y0);
      push(x1 - dx, y0, x0 + dx, y0);
      push(x0 + dx, y0, x0, y0 + dy);
      push(x0, y0 + dy, x0, y1 - dy);
      push(x0, y1 - dy, x0 + dx, y1);
      break;
    }
    case 'ㅈ': {
      const topY = y1;
      const splitY = lerp(y0, y1, 0.72);
      push(x0, topY, x1, topY);
      push(xm, topY, x0, y0);
      push(xm, splitY, x1, y0);
      break;
    }
    case 'ㅊ': {
      const barY = lerp(y0, y1, 0.74);
      push(lerp(x0, x1, 0.28), y1, lerp(x0, x1, 0.72), y1);
      push(x0, barY, x1, barY);
      push(xm, barY, x0, y0);
      push(xm, lerp(y0, barY, 0.68), x1, y0);
      break;
    }
    case 'ㅋ':
      push(x0, y1, x1, y1);
      push(x0, ym, x1, ym);
      push(x1, y1, x1, y0);
      break;
    case 'ㅌ':
      push(x0, y1, x1, y1);
      push(x0, ym, x1, ym);
      push(x0, y0, x1, y0);
      push(x0, y1, x0, y0);
      break;
    case 'ㅍ': {
      const ix0 = lerp(x0, x1, 0.24);
      const ix1 = lerp(x0, x1, 0.76);
      push(x0, y1, x1, y1);
      push(x0, y0, x1, y0);
      push(ix0, y1, ix0, y0);
      push(ix1, y1, ix1, y0);
      break;
    }
    case 'ㅎ': {
      const barY = lerp(y0, y1, 0.74);
      const cy1 = lerp(y0, y1, 0.56);
      push(lerp(x0, x1, 0.3), y1, lerp(x0, x1, 0.7), y1);
      push(x0, barY, x1, barY);
      emitConsonantInBox('ㅇ', { x0: lerp(x0, x1, 0.12), y0, x1: lerp(x0, x1, 0.88), y1: cy1 }, out);
      break;
    }
    default:
      break;
  }
}

function emitSimpleMedialInBox(medial: string, box: SubBox, out: WeightedGlyphSeg[]): void {
  const { x0, y0, x1, y1 } = box;
  const xm = (x0 + x1) / 2;
  const ym = (y0 + y1) / 2;
  const ya = lerp(y0, y1, 0.36);
  const yb = lerp(y0, y1, 0.64);
  const xa = lerp(x0, x1, 0.36);
  const xb = lerp(x0, x1, 0.64);
  const push = (ax: number, ay: number, bx: number, by: number): void => {
    out.push([ax, ay, bx, by, HS]);
  };

  switch (medial) {
    case 'ㅏ':
      push(x0, y0, x0, y1);
      push(x0, ym, x1, ym);
      break;
    case 'ㅑ':
      push(x0, y0, x0, y1);
      push(x0, yb, x1, yb);
      push(x0, ya, x1, y2Safe(ya, yb));
      break;
    case 'ㅓ':
      push(x1, y0, x1, y1);
      push(x0, ym, x1, ym);
      break;
    case 'ㅕ':
      push(x1, y0, x1, y1);
      push(x0, yb, x1, yb);
      push(x0, ya, x1, y2Safe(ya, yb));
      break;
    case 'ㅐ':
      push(x0, y0, x0, y1);
      push(x1, y0, x1, y1);
      push(x0, ym, x1, ym);
      break;
    case 'ㅒ':
      push(x0, y0, x0, y1);
      push(x1, y0, x1, y1);
      push(x0, yb, x1, yb);
      push(x0, ya, x1, y2Safe(ya, yb));
      break;
    case 'ㅔ':
      push(xm, y0, xm, y1);
      push(x1, y0, x1, y1);
      push(x0, ym, xm, ym);
      break;
    case 'ㅖ':
      push(xm, y0, xm, y1);
      push(x1, y0, x1, y1);
      push(x0, yb, xm, yb);
      push(x0, ya, xm, y2Safe(ya, yb));
      break;
    case 'ㅣ':
      push(xm, y0, xm, y1);
      break;
    case 'ㅗ':
      push(x0, y0, x1, y0);
      push(xm, y0, xm, y1);
      break;
    case 'ㅛ':
      push(x0, y0, x1, y0);
      push(xa, y0, xa, y1);
      push(xb, y0, xb, y1);
      break;
    case 'ㅜ':
      push(x0, y1, x1, y1);
      push(xm, y1, xm, y0);
      break;
    case 'ㅠ':
      push(x0, y1, x1, y1);
      push(xa, y1, xa, y0);
      push(xb, y1, xb, y0);
      break;
    case 'ㅡ':
      push(x0, ym, x1, ym);
      break;
    default:
      break;
  }
}

function y2Safe(ya: number, _yb: number): number {
  return ya;
}

/**
 * Returns synthesized vector stroke segments `{ width, segs }` for a Korean Hangul syllable
 * (`가..힣`) or Compatibility Jamo (`ㄱ..ㅣ`), or `null` if `ch` is not a Hangul character.
 */
export function buildHangulGlyphDef(
  ch: string,
): { readonly width: number; readonly segs: readonly WeightedGlyphSeg[] } | null {
  const cp = ch.codePointAt(0);
  if (cp === undefined) return null;

  // Modern Hangul Syllables (U+AC00..U+D7A3)
  if (cp >= 0xac00 && cp <= 0xd7a3) {
    const code = cp - 0xac00;
    const initial = INITIALS[Math.floor(code / 588)];
    const medial = MEDIALS[Math.floor((code % 588) / 28)];
    const final = FINALS[code % 28];
    const hasFinal = final.length > 0;
    const mixed = MIXED_MEDIALS[medial];
    const isUnder = UNDER_MEDIALS.has(medial);
    const segs: WeightedGlyphSeg[] = [];

    if (mixed) {
      if (!hasFinal) {
        emitConsonantInBox(initial, { x0: 0.08, y0: 0.48, x1: 0.44, y1: 0.91 }, segs);
        emitSimpleMedialInBox(mixed[0], { x0: 0.06, y0: 0.16, x1: 0.48, y1: 0.38 }, segs);
        emitSimpleMedialInBox(mixed[1], { x0: 0.54, y0: 0.09, x1: 0.77, y1: 0.92 }, segs);
      } else {
        emitConsonantInBox(initial, { x0: 0.08, y0: 0.62, x1: 0.44, y1: 0.93 }, segs);
        emitSimpleMedialInBox(mixed[0], { x0: 0.06, y0: 0.41, x1: 0.48, y1: 0.54 }, segs);
        emitSimpleMedialInBox(mixed[1], { x0: 0.54, y0: 0.40, x1: 0.77, y1: 0.93 }, segs);
        emitConsonantInBox(final, { x0: 0.12, y0: 0.07, x1: 0.74, y1: 0.30 }, segs);
      }
    } else if (isUnder) {
      if (!hasFinal) {
        emitConsonantInBox(initial, { x0: 0.13, y0: 0.48, x1: 0.71, y1: 0.91 }, segs);
        emitSimpleMedialInBox(medial, { x0: 0.07, y0: 0.12, x1: 0.77, y1: 0.36 }, segs);
      } else {
        emitConsonantInBox(initial, { x0: 0.13, y0: 0.64, x1: 0.71, y1: 0.93 }, segs);
        emitSimpleMedialInBox(medial, { x0: 0.07, y0: 0.41, x1: 0.77, y1: 0.55 }, segs);
        emitConsonantInBox(final, { x0: 0.12, y0: 0.07, x1: 0.72, y1: 0.30 }, segs);
      }
    } else {
      if (!hasFinal) {
        emitConsonantInBox(initial, { x0: 0.08, y0: 0.12, x1: 0.44, y1: 0.90 }, segs);
        emitSimpleMedialInBox(medial, { x0: 0.52, y0: 0.08, x1: 0.77, y1: 0.92 }, segs);
      } else {
        emitConsonantInBox(initial, { x0: 0.08, y0: 0.45, x1: 0.44, y1: 0.92 }, segs);
        emitSimpleMedialInBox(medial, { x0: 0.52, y0: 0.43, x1: 0.77, y1: 0.93 }, segs);
        emitConsonantInBox(final, { x0: 0.12, y0: 0.07, x1: 0.74, y1: 0.32 }, segs);
      }
    }

    return { width: HANGUL_W, segs };
  }

  // Hangul Compatibility Jamo (U+3131..U+3163)
  if (cp >= 0x3131 && cp <= 0x3163) {
    const segs: WeightedGlyphSeg[] = [];
    const fullBox: SubBox = { x0: 0.1, y0: 0.1, x1: 0.74, y1: 0.9 };
    const mixed = MIXED_MEDIALS[ch];
    if (mixed) {
      emitSimpleMedialInBox(mixed[0], { x0: 0.08, y0: 0.18, x1: 0.48, y1: 0.52 }, segs);
      emitSimpleMedialInBox(mixed[1], { x0: 0.52, y0: 0.1, x1: 0.76, y1: 0.9 }, segs);
    } else if ((MEDIALS as readonly string[]).includes(ch)) {
      emitSimpleMedialInBox(ch, fullBox, segs);
    } else {
      emitConsonantInBox(ch, fullBox, segs);
    }
    if (segs.length > 0) {
      return { width: HANGUL_W, segs };
    }
  }

  return null;
}
