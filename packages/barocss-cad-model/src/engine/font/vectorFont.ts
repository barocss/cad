// Built-in MIT engineering single-stroke vector font ('cad-sans-single') + stroke centerline &
// closed stroked-outline profile generator (#3753).
// Original geometric glyph definitions authored under MIT license for BaroCSS CAD.
// Zero external dependencies, zero TTF upload prerequisite.

import { BarocssError } from '@barocss/cad/api';
import { booleanCurveRegions, CadNumericPolicy, isCurvedArrangementError, type CurveSegment2 } from '@barocss/cad';
import { BUILTIN_FONT_IDS, type BuiltinFontId, type TextStyle } from '../../doc/fontSource';
import type { FontProfileComponent, FontProfileGlyph, FontProfileLine, FontProfileRun } from './profiles';
import { nextHangulLayoutScalar } from './layoutText';
import { composeHangulStrokes } from './hangulJamo';

export type VectorStroke2D = {
  readonly closed: boolean;
  readonly points: readonly (readonly [number, number])[];
};

export interface BuiltinVectorGlyph {
  readonly codePoint: number;
  readonly glyphId: number;
  readonly advance: number;
  readonly strokes: readonly VectorStroke2D[];
}

export interface BuiltinVectorFontInfo {
  readonly id: BuiltinFontId;
  readonly name: string;
  readonly license: 'MIT';
  readonly source: string;
  readonly unitsPerEm: number;
  readonly capHeight: number;
  readonly xHeight: number;
  readonly descender: number;
  readonly defaultStrokeWidthRatio: number;
  readonly glyphCount: number;
}

export interface VectorTextStroke {
  readonly glyphIndex: number;
  readonly strokeIndex: number;
  readonly codePoint: number;
  readonly closed: boolean;
  readonly points: readonly (readonly [number, number])[];
  readonly lengthMM: number;
}

export interface VectorTextStrokeRun {
  readonly fontId: BuiltinFontId;
  readonly style: 'single-line' | 'skeleton';
  readonly text: string;
  readonly size: number;
  readonly advance: number;
  readonly bounds: { readonly min: readonly [number, number]; readonly max: readonly [number, number] };
  readonly strokes: readonly VectorTextStroke[];
  readonly totalStrokeLengthMM: number;
}

export interface VectorTextStrokeOptions {
  readonly fontId?: BuiltinFontId;
  readonly style?: 'single-line' | 'skeleton';
  readonly size: number;
  readonly tracking?: number;
  readonly at?: readonly [number, number];
  readonly angleDeg?: number;
}

export interface VectorTextOutlineOptions {
  readonly fontId?: BuiltinFontId;
  readonly size: number;
  readonly tracking?: number;
  readonly strokeWidth?: number;
  readonly tolerance?: number;
}

export const BUILTIN_VECTOR_FONT_ID: BuiltinFontId = BUILTIN_FONT_IDS[0];
const UNITS_PER_EM = 1000;
const CAP_HEIGHT = 700;
const X_HEIGHT = 480;
const DESCENDER = -200;
const DEFAULT_STROKE_WIDTH_RATIO = 0.095;
const MAX_COORDINATE = CadNumericPolicy.coordinateAbs;
const MAX_SCALARS = 256;
const MIN_LINE = 1e-4;

type Pt = readonly [number, number];
type LineSeg = Extract<CurveSegment2, { readonly kind: 'line' }>;

function fail(code: string, message: string): never {
  throw new BarocssError(code, message, undefined, { source: 'vector-font' });
}

function poly(...pts: Pt[]): VectorStroke2D {
  return { closed: false, points: pts };
}

function closedPoly(...pts: Pt[]): VectorStroke2D {
  return { closed: true, points: pts };
}

/** Deterministic elliptic/circular arc sampled into smooth polyline vertices (angles in degrees, CCW). */
function arcPts(cx: number, cy: number, rx: number, ry: number, startDeg: number, endDeg: number, segments = 12): Pt[] {
  const n = Math.max(2, segments);
  const out: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const a = ((startDeg + (endDeg - startDeg) * (i / n)) * Math.PI) / 180;
    out.push([Math.round(cx + rx * Math.cos(a)), Math.round(cy + ry * Math.sin(a))]);
  }
  return out;
}

function arc(cx: number, cy: number, rx: number, ry: number, startDeg: number, endDeg: number, segments = 12): VectorStroke2D {
  return { closed: false, points: arcPts(cx, cy, rx, ry, startDeg, endDeg, segments) };
}

function circle(cx: number, cy: number, r: number, segments = 16): VectorStroke2D {
  const pts = arcPts(cx, cy, r, r, 0, 360, segments);
  pts.pop();
  return { closed: true, points: pts };
}

function oval(cx: number, cy: number, rx: number, ry: number, segments = 16): VectorStroke2D {
  const pts = arcPts(cx, cy, rx, ry, 0, 360, segments);
  pts.pop();
  return { closed: true, points: pts };
}

function join(...parts: (Pt | Pt[])[]): VectorStroke2D {
  const pts: Pt[] = [];
  for (const part of parts) {
    if (Array.isArray(part[0])) {
      for (const p of part as Pt[]) {
        const last = pts[pts.length - 1];
        if (!last || last[0] !== p[0] || last[1] !== p[1]) pts.push(p);
      }
    } else {
      const p = part as Pt;
      const last = pts[pts.length - 1];
      if (!last || last[0] !== p[0] || last[1] !== p[1]) pts.push(p);
    }
  }
  return { closed: false, points: pts };
}

function dotStroke(cx: number, cy: number): VectorStroke2D {
  return poly([cx, cy - 22], [cx, cy + 22]);
}

interface RawGlyphDef {
  readonly advance: number;
  readonly strokes: readonly VectorStroke2D[];
}

// Clean ISO/DIN-proportioned engineering single-stroke glyph table:
// Printable ASCII 0x20..0x7E (95 glyphs) + common CAD engineering symbols.
const GLYPH_TABLE: Readonly<Record<number, RawGlyphDef>> = (() => {
  const t: Record<number, RawGlyphDef> = {};
  const def = (ch: string, advance: number, ...strokes: VectorStroke2D[]) => {
    t[ch.codePointAt(0)!] = { advance, strokes };
  };

  // Space & Punctuation (0x20..0x2F)
  def(' ', 400);
  def('!', 280, poly([140, 700], [140, 210]), dotStroke(140, 50));
  def('"', 400, poly([130, 700], [130, 520]), poly([270, 700], [270, 520]));
  def('#', 620, poly([200, 700], [140, 0]), poly([460, 700], [400, 0]), poly([80, 480], [540, 480]), poly([60, 220], [520, 220]));
  def('$', 600,
    join(arcPts(300, 525, 170, 125, 30, 270, 10), arcPts(300, 225, 180, 145, 90, -155, 10)),
    poly([300, 740], [300, -40]),
  );
  def('%', 680, oval(180, 560, 90, 100, 12), oval(500, 140, 90, 100, 12), poly([120, 0], [560, 700]));
  def('&', 640,
    join([540, 0], [170, 430], arcPts(260, 560, 110, 120, 225, -45, 10), [140, 260], arcPts(270, 150, 160, 150, 150, 350, 10), [520, 310]),
  );
  def("'", 240, poly([120, 700], [120, 520]));
  def('(', 340, arc(340, 350, 210, 420, 125, 235, 10));
  def(')', 340, arc(0, 350, 210, 420, 55, -55, 10));
  def('*', 500, poly([250, 560], [250, 200]), poly([94, 470], [406, 290]), poly([94, 290], [406, 470]));
  def('+', 580, poly([290, 580], [290, 120]), poly([60, 350], [520, 350]));
  def(',', 280, poly([155, 70], [155, 10], [105, -110]));
  def('-', 520, poly([80, 350], [440, 350]));
  def('.', 280, dotStroke(140, 35));
  def('/', 480, poly([80, 0], [400, 700]));

  // Digits (0x30..0x39)
  def('0', 600, oval(300, 350, 210, 350, 16), poly([155, 110], [445, 590]));
  def('1', 480, poly([140, 560], [280, 700], [280, 0]), poly([140, 0], [420, 0]));
  def('2', 600, join(arcPts(300, 510, 200, 190, 155, -25, 10), [95, 0], [510, 0]));
  def('3', 600,
    arc(290, 525, 190, 175, 145, -90, 10),
    arc(290, 175, 200, 175, 90, -145, 10),
  );
  def('4', 600, poly([420, 0], [420, 700], [80, 230], [520, 230]));
  def('5', 600, join([490, 700], [130, 700], [110, 390], arcPts(295, 225, 205, 225, 130, -145, 12)));
  def('6', 600, join(arcPts(310, 350, 210, 350, 45, 225, 10), arcPts(305, 220, 200, 220, 175, -180, 14)));
  def('7', 600, poly([90, 700], [510, 700], [230, 0]));
  def('8', 600, oval(300, 535, 175, 165, 14), oval(300, 185, 205, 185, 14));
  def('9', 600, join(arcPts(295, 480, 200, 220, -15, 345, 14), arcPts(295, 350, 200, 350, 0, -135, 10)));

  // Punctuation (0x3A..0x40)
  def(':', 280, dotStroke(140, 450), dotStroke(140, 50));
  def(';', 280, dotStroke(140, 450), poly([155, 70], [155, 10], [105, -110]));
  def('<', 580, poly([490, 560], [90, 350], [490, 140]));
  def('=', 580, poly([80, 440], [500, 440]), poly([80, 260], [500, 260]));
  def('>', 580, poly([90, 560], [490, 350], [90, 140]));
  def('?', 560, join(arcPts(280, 520, 180, 180, 160, -50, 10), [280, 260], [280, 190]), dotStroke(280, 40));
  def('@', 760,
    oval(380, 340, 140, 150, 14),
    join([520, 490], [520, 210], arcPts(380, 350, 290, 340, -25, 260, 16)),
  );

  // Uppercase A-Z (0x41..0x5A)
  def('A', 640, poly([70, 0], [320, 700], [570, 0]), poly([155, 230], [485, 230]));
  def('B', 620,
    poly([100, 0], [100, 700]),
    join([100, 700], [330, 700], arcPts(330, 530, 165, 170, 90, -90, 10), [100, 360]),
    join([100, 360], [350, 360], arcPts(350, 180, 180, 180, 90, -90, 10), [100, 0]),
  );
  def('C', 620, arc(340, 350, 240, 350, 42, 318, 14));
  def('D', 640, poly([100, 0], [100, 700]), join([100, 700], [290, 700], arcPts(290, 350, 255, 350, 90, -90, 12), [100, 0]));
  def('E', 580, poly([500, 700], [100, 700], [100, 0], [500, 0]), poly([100, 360], [430, 360]));
  def('F', 560, poly([480, 700], [100, 700], [100, 0]), poly([100, 360], [410, 360]));
  def('G', 660, join(arcPts(345, 350, 245, 350, 42, 352, 16), [590, 330], [360, 330]));
  def('H', 640, poly([100, 0], [100, 700]), poly([540, 0], [540, 700]), poly([100, 360], [540, 360]));
  def('I', 340, poly([170, 0], [170, 700]), poly([80, 700], [260, 700]), poly([80, 0], [260, 0]));
  def('J', 540, join([430, 700], [430, 200], arcPts(260, 200, 170, 200, 0, -165, 10)));
  def('K', 620, poly([100, 0], [100, 700]), poly([530, 700], [100, 300]), poly([250, 440], [540, 0]));
  def('L', 540, poly([100, 700], [100, 0], [480, 0]));
  def('M', 740, poly([90, 0], [90, 700], [370, 180], [650, 700], [650, 0]));
  def('N', 640, poly([100, 0], [100, 700], [540, 0], [540, 700]));
  def('O', 660, oval(330, 350, 240, 350, 16));
  def('P', 600, poly([100, 0], [100, 700]), join([100, 700], [340, 700], arcPts(340, 515, 180, 185, 90, -90, 10), [100, 330]));
  def('Q', 660, oval(330, 350, 240, 350, 16), poly([380, 170], [580, -30]));
  def('R', 620,
    poly([100, 0], [100, 700]),
    join([100, 700], [340, 700], arcPts(340, 520, 180, 180, 90, -90, 10), [100, 340]),
    poly([320, 340], [540, 0]),
  );
  def('S', 600,
    join(arcPts(300, 525, 190, 175, 32, 270, 10), arcPts(300, 175, 200, 175, 90, -150, 10)),
  );
  def('T', 600, poly([60, 700], [540, 700]), poly([300, 700], [300, 0]));
  def('U', 640, join([100, 700], [100, 220], arcPts(320, 220, 220, 220, 180, 360, 12), [540, 700]));
  def('V', 620, poly([70, 700], [310, 0], [550, 700]));
  def('W', 780, poly([70, 700], [210, 0], [390, 480], [570, 0], [710, 700]));
  def('X', 600, poly([80, 700], [520, 0]), poly([520, 700], [80, 0]));
  def('Y', 600, poly([70, 700], [300, 350], [530, 700]), poly([300, 350], [300, 0]));
  def('Z', 580, poly([80, 700], [500, 700], [80, 0], [500, 0]));

  // Brackets & Symbols (0x5B..0x60)
  def('[', 340, poly([260, 740], [110, 740], [110, -80], [260, -80]));
  def('\\', 480, poly([80, 700], [400, 0]));
  def(']', 340, poly([80, 740], [230, 740], [230, -80], [80, -80]));
  def('^', 520, poly([110, 450], [260, 700], [410, 450]));
  def('_', 560, poly([50, -60], [510, -60]));
  def('`', 320, poly([110, 700], [210, 560]));

  // Lowercase a-z (0x61..0x7A)
  def('a', 540,
    join(arcPts(270, 370, 175, 110, 145, 0, 8), [445, 0]),
    join([445, 240], [220, 240], arcPts(220, 120, 140, 120, 90, 270, 10), [310, 0], [445, 95]),
  );
  def('b', 560, poly([100, 700], [100, 0]), join([100, 380], arcPts(280, 240, 190, 240, 130, -130, 12), [100, 100]));
  def('c', 500, arc(275, 240, 195, 240, 40, 320, 12));
  def('d', 560, poly([460, 700], [460, 0]), join([460, 380], arcPts(280, 240, 190, 240, 50, 310, 12), [460, 100]));
  def('e', 540, join([85, 250], [465, 250], arcPts(275, 240, 190, 240, 3, 320, 14)));
  def('f', 380, join(arcPts(265, 580, 110, 120, 45, 180, 8), [155, 0]), poly([65, 480], [320, 480]));
  def('g', 560,
    oval(275, 250, 185, 230, 14),
    join([460, 480], [460, -55], arcPts(275, -55, 185, 145, 0, -150, 10)),
  );
  def('h', 540, poly([100, 700], [100, 0]), join([100, 320], arcPts(275, 320, 175, 160, 155, 0, 10), [450, 0]));
  def('i', 280, poly([140, 480], [140, 0]), dotStroke(140, 640));
  def('j', 300, join([180, 480], [180, -60], arcPts(75, -60, 105, 140, 0, -135, 8)), dotStroke(180, 640));
  def('k', 520, poly([100, 700], [100, 0]), poly([435, 480], [100, 200]), poly([215, 300], [450, 0]));
  def('l', 280, poly([140, 700], [140, 0]));
  def('m', 780,
    poly([95, 480], [95, 0]),
    join([95, 340], arcPts(240, 340, 145, 140, 160, 0, 8), [385, 0]),
    join([385, 340], arcPts(535, 340, 150, 140, 160, 0, 8), [685, 0]),
  );
  def('n', 540, poly([100, 480], [100, 0]), join([100, 330], arcPts(275, 330, 175, 150, 155, 0, 10), [450, 0]));
  def('o', 560, oval(280, 240, 195, 240, 14));
  def('p', 560, poly([100, 480], [100, -200]), join([100, 380], arcPts(280, 240, 190, 240, 130, -130, 12), [100, 100]));
  def('q', 560, poly([460, 480], [460, -200]), join([460, 380], arcPts(280, 240, 190, 240, 50, 310, 12), [460, 100]));
  def('r', 400, poly([110, 480], [110, 0]), arc(270, 320, 160, 160, 160, 55, 8));
  def('s', 500, join(arcPts(250, 360, 165, 120, 30, 270, 9), arcPts(250, 120, 175, 120, 90, -150, 9)));
  def('t', 380, join([165, 660], [165, 110], arcPts(255, 110, 90, 110, 180, 295, 8)), poly([65, 480], [315, 480]));
  def('u', 540, join([100, 480], [100, 155], arcPts(275, 155, 175, 155, 180, 345, 10)), poly([450, 480], [450, 0]));
  def('v', 520, poly([75, 480], [260, 0], [445, 480]));
  def('w', 700, poly([70, 480], [190, 0], [350, 350], [510, 0], [630, 480]));
  def('x', 500, poly([80, 480], [420, 0]), poly([420, 480], [80, 0]));
  def('y', 520, poly([80, 480], [260, 0]), poly([440, 480], [170, -200]));
  def('z', 480, poly([80, 480], [400, 480], [80, 0], [400, 0]));

  // Braces & Tilde (0x7B..0x7E)
  def('{', 380,
    join([290, 740], [220, 740], [185, 690], [185, 400], [110, 350], [185, 300], [185, -30], [220, -80], [290, -80]),
  );
  def('|', 280, poly([140, 740], [140, -120]));
  def('}', 380,
    join([90, 740], [160, 740], [195, 690], [195, 400], [270, 350], [195, 300], [195, -30], [160, -80], [90, -80]),
  );
  def('~', 580, join(arcPts(195, 350, 115, 75, 170, 0, 7), arcPts(385, 350, 115, 75, 180, 350, 7)));

  // Engineering symbols: °, ±, Ø, ø, ×, µ, ·, –, —, ², ³, ÷
  def('°', 380, circle(190, 585, 95, 12));
  def('±', 580, poly([290, 620], [290, 220]), poly([90, 420], [490, 420]), poly([90, 100], [490, 100]));
  def('Ø', 660, oval(330, 350, 240, 350, 16), poly([100, -30], [560, 730]));
  def('ø', 560, oval(280, 240, 195, 240, 14), poly([100, -30], [460, 510]));
  def('×', 560, poly([110, 530], [450, 170]), poly([450, 530], [110, 170]));
  def('µ', 580, poly([110, 480], [110, -200]), join([110, 160], arcPts(280, 160, 170, 160, 180, 345, 10)), poly([450, 480], [450, 0]));
  def('·', 280, dotStroke(140, 350));
  def('–', 580, poly([70, 350], [510, 350]));
  def('—', 740, poly([60, 350], [680, 350]));
  def('²', 400, join(arcPts(200, 600, 110, 100, 155, -25, 8), [90, 360], [315, 360]));
  def('³', 400, arc(195, 615, 105, 85, 145, -90, 8), arc(195, 445, 115, 85, 90, -145, 8));
  def('÷', 580, poly([90, 350], [490, 350]), dotStroke(290, 560), dotStroke(290, 140));

  return Object.freeze(t);
})();

const GLYPH_ID_MAP = new Map<number, number>(
  Object.keys(GLYPH_TABLE).map((k, idx) => [Number(k), idx + 1]),
);

const FALLBACK_GLYPH: RawGlyphDef = Object.freeze({
  advance: 560,
  strokes: Object.freeze([closedPoly([90, 0], [470, 0], [470, 700], [90, 700])]),
});

/** Catalog of built-in MIT vector fonts shipped directly inside `@barocss/cad-model`. */
export const BUILTIN_VECTOR_FONTS: readonly BuiltinVectorFontInfo[] = Object.freeze([
  Object.freeze({
    id: BUILTIN_VECTOR_FONT_ID,
    name: 'CAD Sans Single-Stroke',
    license: 'MIT',
    source: 'BaroCSS CAD built-in engineering single-stroke vector font',
    unitsPerEm: UNITS_PER_EM,
    capHeight: CAP_HEIGHT,
    xHeight: X_HEIGHT,
    descender: DESCENDER,
    defaultStrokeWidthRatio: DEFAULT_STROKE_WIDTH_RATIO,
    glyphCount: GLYPH_ID_MAP.size,
  }),
]);

/** Look up one glyph in the built-in vector font (unknown printable code points fall back to a clean .notdef box). */
export function getBuiltinVectorGlyph(
  codePoint: number,
  fontId: BuiltinFontId = BUILTIN_VECTOR_FONT_ID,
): BuiltinVectorGlyph {
  if (fontId !== BUILTIN_VECTOR_FONT_ID) {
    fail('FONT_PROFILE_INPUT', `Unknown built-in vector font "${String(fontId)}".`);
  }
  if (Object.hasOwn(GLYPH_TABLE, codePoint)) {
    const raw = GLYPH_TABLE[codePoint];
    return {
      codePoint,
      glyphId: GLYPH_ID_MAP.get(codePoint) ?? 0,
      advance: raw.advance,
      strokes: raw.strokes,
    };
  }
  const hangul = composeHangulStrokes(codePoint);
  if (hangul) {
    return {
      codePoint,
      glyphId: 0,
      advance: hangul.advance,
      strokes: hangul.strokes,
    };
  }
  return {
    codePoint,
    glyphId: 0,
    advance: FALLBACK_GLYPH.advance,
    strokes: FALLBACK_GLYPH.strokes,
  };
}

function checkCoord(value: number): number {
  if (!Number.isFinite(value) || Math.abs(value) > MAX_COORDINATE) {
    fail('FONT_PROFILE_INPUT', 'A placed vector font coordinate exceeds the CAD modeling range.');
  }
  return value;
}

/**
 * Generate centerline stroke paths (`style: 'single-line' | 'skeleton'`) from the built-in vector font.
 * Ready for engraving / follow-line CAM toolpaths and lightweight sketch/preview paths.
 */
export function buildVectorTextStrokes(
  text: string,
  options: VectorTextStrokeOptions,
): VectorTextStrokeRun {
  const fontId: BuiltinFontId = options.fontId ?? BUILTIN_VECTOR_FONT_ID;
  const style: 'single-line' | 'skeleton' = options.style ?? 'single-line';
  if (fontId !== BUILTIN_VECTOR_FONT_ID) {
    fail('FONT_PROFILE_INPUT', `Unknown built-in vector font "${String(fontId)}".`);
  }
  if (style !== 'single-line' && style !== 'skeleton') {
    fail('FONT_PROFILE_INPUT', `Stroke centerline style must be "single-line" or "skeleton", got "${String(style)}".`);
  }
  if (typeof text !== 'string' || !options || !Number.isFinite(options.size) || options.size <= 0 || options.size > MAX_COORDINATE) {
    fail('FONT_PROFILE_INPUT', 'A bounded text string and positive CAD em size are required.');
  }
  const tracking = options.tracking ?? 0;
  if (!Number.isFinite(tracking) || Math.abs(tracking) > MAX_COORDINATE) {
    fail('FONT_PROFILE_INPUT', 'Font tracking must be finite and inside the CAD modeling range.');
  }
  const at = options.at ?? [0, 0];
  const angleDeg = options.angleDeg ?? 0;
  if (!Number.isFinite(at[0]) || !Number.isFinite(at[1]) || !Number.isFinite(angleDeg)) {
    fail('FONT_PROFILE_INPUT', 'Text anchor and rotation angle must be finite.');
  }
  if (text.length > 2 * MAX_SCALARS) {
    fail('FONT_PROFILE_BUDGET', 'The text run exceeds the fixed scalar budget.');
  }

  const scale = options.size / UNITS_PER_EM;
  const rad = (angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  const strokes: VectorTextStroke[] = [];
  let cursorX = 0;
  let glyphIndex = 0;
  let totalStrokeLengthMM = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

  for (let offset = 0; offset < text.length;) {
    const { codePoint, nextOffset } = nextHangulLayoutScalar(text, offset, () =>
      fail('FONT_PROFILE_INPUT', 'Only printable Unicode scalars are accepted in a single font run.'),
    );
    if (glyphIndex >= MAX_SCALARS) fail('FONT_PROFILE_BUDGET', 'The text run exceeds the fixed scalar budget.');
    if (glyphIndex > 0) cursorX = checkCoord(cursorX + tracking);
    const glyph = getBuiltinVectorGlyph(codePoint, fontId);

    for (let sIdx = 0; sIdx < glyph.strokes.length; sIdx++) {
      const rawStroke = glyph.strokes[sIdx];
      if (rawStroke.points.length < 2) continue;
      const placed: [number, number][] = [];
      for (let p = 0; p < rawStroke.points.length; p++) {
        const lx = cursorX + rawStroke.points[p][0] * scale;
        const ly = rawStroke.points[p][1] * scale;
        const wx = checkCoord(at[0] + lx * cosA - ly * sinA);
        const wy = checkCoord(at[1] + lx * sinA + ly * cosA);
        placed.push([wx, wy]);
        if (wx < minX) minX = wx;
        if (wx > maxX) maxX = wx;
        if (wy < minY) minY = wy;
        if (wy > maxY) maxY = wy;
      }
      if (rawStroke.closed) {
        const first = placed[0];
        const last = placed[placed.length - 1];
        if (first[0] !== last[0] || first[1] !== last[1]) {
          placed.push([first[0], first[1]]);
        }
      }
      let len = 0;
      for (let i = 1; i < placed.length; i++) {
        len += Math.hypot(placed[i][0] - placed[i - 1][0], placed[i][1] - placed[i - 1][1]);
      }
      totalStrokeLengthMM += len;
      strokes.push({
        glyphIndex,
        strokeIndex: sIdx,
        codePoint,
        closed: rawStroke.closed,
        points: placed,
        lengthMM: len,
      });
    }

    cursorX = checkCoord(cursorX + glyph.advance * scale);
    glyphIndex++;
    offset = nextOffset;
  }

  const bounds = Number.isFinite(minX)
    ? { min: [minX, minY] as const, max: [maxX, maxY] as const }
    : { min: [at[0], at[1]] as const, max: [at[0], at[1]] as const };

  return {
    fontId,
    style,
    text,
    size: options.size,
    advance: cursorX,
    bounds,
    strokes,
    totalStrokeLengthMM,
  };
}

/** Build a simple CCW rounded-cap capsule polygon around segment A->B with radius `hw`. */
function capsuleRing(ax: number, ay: number, bx: number, by: number, hw: number, capSteps = 4): LineSeg[] | null {
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy);
  if (!(len >= MIN_LINE)) return null;
  const baseAngle = Math.atan2(dy, dx);
  const pts: [number, number][] = [];
  // Half-circle cap around B from baseAngle - pi/2 to baseAngle + pi/2
  for (let i = 0; i <= capSteps; i++) {
    const a = baseAngle - Math.PI / 2 + (Math.PI * i) / capSteps;
    pts.push([bx + hw * Math.cos(a), by + hw * Math.sin(a)]);
  }
  // Half-circle cap around A from baseAngle + pi/2 to baseAngle + 3*pi/2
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

function toProfileLines(segs: readonly CurveSegment2[], wantCcw: boolean): FontProfileLine[] {
  const raw: [number, number][] = [];
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (seg.kind !== 'line') fail('FONT_PROFILE_TOPOLOGY', 'Expected straight-segment stroked vector glyph region.');
    const last = raw[raw.length - 1];
    if (!last || Math.hypot(seg.a[0] - last[0], seg.a[1] - last[1]) >= MIN_LINE) {
      raw.push([seg.a[0], seg.a[1]]);
    }
  }
  // Remove closing duplicate if within MIN_LINE of first point
  if (raw.length >= 2 && Math.hypot(raw[0][0] - raw[raw.length - 1][0], raw[0][1] - raw[raw.length - 1][1]) < MIN_LINE) {
    raw.pop();
  }
  // Drop near-collinear interior vertices so downstream B-Rep extrude stays lean and crisp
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
  if (clean.length < 3) fail('FONT_PROFILE_GEOMETRY', 'A stroked vector glyph contour collapsed.');
  const area = signedLoopArea(segs);
  const ordered = (wantCcw ? area < 0 : area > 0) ? [...clean].reverse() : clean;
  return ordered.map(start => ({ kind: 'line' as const, start }));
}

/**
 * Convert built-in vector font strokes into exact, self-intersection-free closed `FontProfileRun`
 * regions (outer loops + inner holes) suitable for `text` solid extrusion and `text-relief`.
 */
export function buildVectorFontProfiles(
  text: string,
  options: VectorTextOutlineOptions,
): FontProfileRun {
  const fontId: BuiltinFontId = options.fontId ?? BUILTIN_VECTOR_FONT_ID;
  if (fontId !== BUILTIN_VECTOR_FONT_ID) {
    fail('FONT_PROFILE_INPUT', `Unknown built-in vector font "${String(fontId)}".`);
  }
  if (typeof text !== 'string' || !options || !Number.isFinite(options.size) || options.size <= 0 || options.size > MAX_COORDINATE) {
    fail('FONT_PROFILE_INPUT', 'A bounded text string and positive CAD em size are required.');
  }
  const tracking = options.tracking ?? 0;
  if (!Number.isFinite(tracking) || Math.abs(tracking) > MAX_COORDINATE) {
    fail('FONT_PROFILE_INPUT', 'Font tracking must be finite and inside the CAD modeling range.');
  }
  const strokeWidth = options.strokeWidth ?? options.size * DEFAULT_STROKE_WIDTH_RATIO;
  if (!Number.isFinite(strokeWidth) || strokeWidth <= 2 * MIN_LINE || strokeWidth > options.size) {
    fail('FONT_PROFILE_INPUT', 'Stroke width must be positive and at most the em size.');
  }
  if (text.length > 2 * MAX_SCALARS) {
    fail('FONT_PROFILE_BUDGET', 'The text run exceeds the fixed scalar budget.');
  }

  const scale = options.size / UNITS_PER_EM;
  const hw = strokeWidth * 0.5;
  const glyphs: FontProfileGlyph[] = [];
  let origin = 0;

  for (let offset = 0; offset < text.length;) {
    const { codePoint, nextOffset } = nextHangulLayoutScalar(text, offset, () =>
      fail('FONT_PROFILE_INPUT', 'Only printable Unicode scalars are accepted in a single font run.'),
    );
    if (glyphs.length >= MAX_SCALARS) fail('FONT_PROFILE_BUDGET', 'The text run exceeds the fixed scalar budget.');
    if (glyphs.length > 0) origin = checkCoord(origin + tracking);

    const glyph = getBuiltinVectorGlyph(codePoint, fontId);
    const advance = glyph.advance * scale;
    const rings: LineSeg[][] = [];
    let coordScale = Math.max(1, Math.abs(origin) + advance, options.size);

    for (const stroke of glyph.strokes) {
      const pts = stroke.points;
      const segCount = stroke.closed ? pts.length : pts.length - 1;
      for (let i = 0; i < segCount; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        const ax = checkCoord(origin + a[0] * scale);
        const ay = checkCoord(a[1] * scale);
        const bx = checkCoord(origin + b[0] * scale);
        const by = checkCoord(b[1] * scale);
        coordScale = Math.max(coordScale, Math.abs(ax), Math.abs(ay), Math.abs(bx), Math.abs(by));
        const ring = capsuleRing(ax, ay, bx, by, hw, 4);
        if (ring) rings.push(ring);
      }
    }

    const components: FontProfileComponent[] = [];
    if (rings.length > 0) {
      const tol = Math.max(CadNumericPolicy.linearTolerance, CadNumericPolicy.relativeLinearTolerance * coordScale);
      let regions;
      try {
        regions = booleanCurveRegions(rings, [], 'union', tol, false);
      } catch (error) {
        if (isCurvedArrangementError(error)) {
          fail('FONT_PROFILE_TOPOLOGY', 'Built-in vector font stroke union could not form valid closed regions.');
        }
        throw error;
      }
      for (const region of regions) {
        const outer = toProfileLines(region.outer, true);
        const holes = region.holes.map(h => toProfileLines(h, false));
        components.push({ outer, holes });
      }
    }

    glyphs.push({
      codePoint,
      glyphId: glyph.glyphId,
      origin: [origin, 0],
      advance,
      components,
    });
    origin = checkCoord(origin + advance);
    offset = nextOffset;
  }

  return { advance: origin, glyphs };
}

export type { TextStyle };
