// An ASCII DXF reader and 2D sketch importer for drawings and sketches (DXF R12 AC1009 and DXF 2000+ AC1015+).
// Counterpart to `dxf-writer.ts`: parses HEADER, TABLES (LAYER, LTYPE, STYLE, DIMSTYLE), BLOCKS, and ENTITIES
// (LINE, CIRCLE, ARC, ELLIPSE, LWPOLYLINE, R12 POLYLINE/VERTEX/SEQEND, SPLINE, TEXT, MTEXT, SOLID, HATCH,
// INSERT, DIMENSION) into a `DxfDocument`, and converts 2D entities into exact sketch curves (`line`, `arc`,
// `nurbs`) plus chained outer/hole closed loops ready for `evaluateCadPart`.
import { isFrom, kernelRefusal, type KernelDiagnostic, type KernelError } from '../core/barocss-error.js';
import type {
  DxfBlock,
  DxfDimensionGeometry,
  DxfDocument,
  DxfEntity,
  DxfHatchFill,
  DxfHatchLoop,
  DxfLayer,
  DxfLinetype,
  DxfTextStyle,
  DxfUnits,
  DxfXY,
} from './dxf-writer.js';

export const DXF_IMPORTER_VERSION = 'barocss-dxf-importer-v1';

export type DxfImportErrorCode =
  | 'EMPTY_INPUT'
  | 'INVALID_FORMAT'
  | 'TRUNCATED_DATA'
  | 'NOT_FINITE'
  | 'BAD_ENTITY'
  | 'UNKNOWN_BLOCK'
  | 'BLOCK_CYCLE'
  | 'UNSUPPORTED'
  | 'BUDGET';

/** This module's refusal: a BarocssError with `details.source` `'dxf-import'`. */
export const dxfImportError = (code: DxfImportErrorCode, detail: string, diagnostic?: KernelDiagnostic) =>
  kernelRefusal('dxf-import', code, `DXF import [${code}]: ${detail}`, undefined, diagnostic) as KernelError & { readonly code: DxfImportErrorCode };

/** Whether something thrown is this module's refusal. */
export const isDxfImportError = (e: unknown): e is KernelError & { readonly code: DxfImportErrorCode } =>
  isFrom<DxfImportErrorCode>(e, 'dxf-import');

export interface DxfImportOptions {
  /** If true, refuse unsupported/unknown entity types instead of skipping them with a warning. Default false. */
  readonly strict?: boolean;
  /** Include paper-space entities (`67 === 1`). Default false (model space only). */
  readonly includePaperSpace?: boolean;
  /** Default units when `$INSUNITS` is absent (such as DXF R12). Default `'unitless'`. */
  readonly defaultUnits?: DxfUnits;
  /** Maximum group-code/value pairs accepted. Default 2,000,000. */
  readonly maxPairs?: number;
  /** Maximum entities accepted across model space and blocks. Default 200,000. */
  readonly maxEntities?: number;
  /** Maximum DXF input size in bytes accepted. Default 64 MiB (#30836). */
  readonly maxBytes?: number;
}

export interface DxfImportWarning {
  readonly code: string;
  readonly entityType?: string;
  readonly detail: string;
}

export interface DxfImportReport {
  readonly contract: typeof DXF_IMPORTER_VERSION;
  readonly acadVersion: string | null;
  readonly codePage: string | null;
  readonly encoding: 'utf-8' | 'windows-1252';
  readonly insunits: number | null;
  readonly units: DxfUnits;
  readonly measurement: number | null;
  readonly pairCount: number;
  readonly modelSpace: Readonly<Record<string, number>>;
  readonly blocks: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly skippedEntities: Readonly<Record<string, number>>;
  readonly extents: { readonly min: readonly [number, number]; readonly max: readonly [number, number] } | null;
}

export interface DxfImportResult {
  readonly document: DxfDocument;
  readonly report: DxfImportReport;
  readonly warnings: readonly DxfImportWarning[];
}

/**
 * A 2D sketch segment structurally compatible with `CadPartLoopSegment` and `ProfileSegmentInput`:
 * runs from `start` to `end` (in closed loops, `end` coincides with the next segment's `start`).
 */
export type DxfSketchSegment =
  | { readonly kind: 'line'; readonly start: DxfXY; readonly end: DxfXY }
  | { readonly kind: 'arc'; readonly start: DxfXY; readonly end: DxfXY; readonly center: DxfXY; readonly direction: 'ccw' | 'cw' }
  | {
      readonly kind: 'nurbs';
      readonly start: DxfXY;
      readonly end: DxfXY;
      readonly degree: number;
      readonly knots: readonly number[];
      readonly controlPoints: readonly DxfXY[];
      readonly weights?: readonly number[];
    };

export type DxfSketchCurve =
  | { readonly kind: 'line'; readonly layer: string; readonly sourceType: string; readonly start: DxfXY; readonly end: DxfXY; readonly closed: false }
  | { readonly kind: 'circle'; readonly layer: string; readonly sourceType: string; readonly center: DxfXY; readonly radius: number; readonly closed: true }
  | {
      readonly kind: 'arc';
      readonly layer: string;
      readonly sourceType: string;
      readonly center: DxfXY;
      readonly radius: number;
      readonly start: DxfXY;
      readonly end: DxfXY;
      readonly startAngle: number;
      readonly endAngle: number;
      readonly direction: 'ccw' | 'cw';
      readonly closed: false;
    }
  | {
      readonly kind: 'nurbs';
      readonly layer: string;
      readonly sourceType: string;
      readonly start: DxfXY;
      readonly end: DxfXY;
      readonly degree: number;
      readonly knots: readonly number[];
      readonly controlPoints: readonly DxfXY[];
      readonly weights?: readonly number[];
      readonly closed: boolean;
    };

export interface DxfSketchBounds {
  readonly min: readonly [number, number];
  readonly max: readonly [number, number];
}

export interface DxfSketchLoop {
  readonly segments: readonly DxfSketchSegment[];
  readonly signedArea: number;
  readonly area: number;
  readonly orientation: 'ccw' | 'cw';
  readonly role: 'outer' | 'hole';
  readonly parentLoopIndex: number | null;
  readonly layers: readonly string[];
  readonly bounds: DxfSketchBounds;
}

export interface DxfSketchPath {
  readonly segments: readonly DxfSketchSegment[];
  readonly layers: readonly string[];
  readonly bounds: DxfSketchBounds;
}

/** A closed outer boundary paired with its enclosed hole loops, directly passable to `evaluateCadPart` (`sketch` `profile: 'loop'`). */
export interface DxfSketchProfile {
  readonly outer: readonly DxfSketchSegment[];
  readonly holes: readonly (readonly DxfSketchSegment[])[];
  readonly netArea: number;
  readonly bounds: DxfSketchBounds;
  readonly layers: readonly string[];
}

export interface DxfToSketchOptions {
  /** Only convert entities on these layers (case-insensitive). Default: all layers. */
  readonly layers?: readonly string[];
  /** Scale output coordinates to millimetres using `$INSUNITS`, or preserve raw document units. Default `'mm'`. */
  readonly targetUnits?: 'mm' | 'document';
  /** Explicit scale multiplier applied to coordinates (overrides `targetUnits`). */
  readonly scale?: number;
  /** Recursively expand `INSERT` block references with similarity transforms. Default true. */
  readonly expandInserts?: boolean;
  /** Maximum nested `INSERT` expansion depth. Default 32. */
  readonly maxInsertDepth?: number;
  /** Include `HATCH` boundary loops as sketch curves. Default false. */
  readonly includeHatchBoundaries?: boolean;
  /** Endpoint tolerance for chaining open curves into closed loops (in output units). Default `1e-4`. */
  readonly chainTolerance?: number;
  /** How to represent `ELLIPSE` entities: exact rational quadratic NURBS (`'nurbs'`, default) or chords (`'polyline'`). */
  readonly ellipseMode?: 'nurbs' | 'polyline';
  /** Chord tolerance when `ellipseMode === 'polyline'` (in output units). Default `0.05`. */
  readonly chordTolerance?: number;
  /** Maximum total expanded entities visited across all nested `INSERT` blocks (prevents DAG expansion bombs). Default `100_000`. */
  readonly maxExpandedEntities?: number;
  /** Options forwarded to `parseDxf` when `source` is raw DXF text/bytes. */
  readonly importOptions?: DxfImportOptions;
}

export interface DxfSketchResult {
  readonly units: DxfUnits;
  readonly scaleApplied: number;
  readonly curves: readonly DxfSketchCurve[];
  readonly loops: readonly DxfSketchLoop[];
  readonly openPaths: readonly DxfSketchPath[];
  readonly profiles: readonly DxfSketchProfile[];
  readonly warnings: readonly DxfImportWarning[];
  readonly report: DxfImportReport | null;
}

// ---------------------------------------------------------------------------------------------------------
// Module-level immutable constants

const BINARY_DXF_PREFIX = 'AutoCAD Binary DXF';
const DEFAULT_MAX_PAIRS = 2_000_000;
const DEFAULT_MAX_ENTITIES = 200_000;
const DEFAULT_MAX_INSERT_DEPTH = 32;
const DEFAULT_MAX_EXPANDED_ENTITIES = 100_000;
const DEFAULT_CHAIN_TOLERANCE = 1e-4;
const DEFAULT_CHORD_TOLERANCE = 0.05;
const ZERO_XY: DxfXY = Object.freeze([0, 0] as const);
const IDENTITY_XF: readonly [number, number, number, number, number, number] = Object.freeze([1, 0, 0, 1, 0, 0] as const);

/** Windows-1252 bytes 0x80..0x9F mapped to Unicode code points. */
const CP1252_DECODE: readonly number[] = Object.freeze([
  0x20ac, 0x0081, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021,
  0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x008d, 0x017d, 0x008f,
  0x0090, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
  0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x009d, 0x017e, 0x0178,
]);

const INSUNITS_TO_NAME: Readonly<Record<number, DxfUnits>> = Object.freeze({
  0: 'unitless',
  1: 'in',
  2: 'ft',
  4: 'mm',
  5: 'cm',
  6: 'm',
});

const UNIT_TO_MM: Readonly<Record<DxfUnits, number>> = Object.freeze({
  unitless: 1,
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  ft: 304.8,
});

/** Extended AutoCAD `$INSUNITS` scale factors to millimetres when outside `DxfUnits`. */
const EXTRA_INSUNITS_TO_MM: Readonly<Record<number, number>> = Object.freeze({
  3: 1_609_344, // miles
  7: 1_000_000, // km
  8: 2.54e-5,   // microinches
  9: 0.0254,    // mils
  10: 914.4,    // yards
  11: 1e-7,     // angstroms
  12: 1e-6,     // nanometers
  13: 1e-3,     // microns
  14: 100,      // decimeters
});

const BUILTIN_LTYPES_UPPER: ReadonlySet<string> = new Set(['BYBLOCK', 'BYLAYER', 'CONTINUOUS']);
const BUILTIN_STYLES_UPPER: ReadonlySet<string> = new Set(['STANDARD']);
const DIM_KIND_BY_TYPE: Readonly<Record<number, DxfDimensionGeometry['kind']>> = Object.freeze({
  0: 'linear',
  1: 'aligned',
  2: 'angular',
  3: 'diameter',
  4: 'radius',
});
const ALIGN_BY_CODE: Readonly<Record<number, 'left' | 'center' | 'right'>> = Object.freeze({
  0: 'left',
  1: 'center',
  2: 'right',
});
const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;
const TWO_PI = 2 * Math.PI;
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const UTF8_LENIENT_DECODER = new TextDecoder('utf-8', { fatal: false });
const KNOWN_UTF8_VERSIONS: ReadonlySet<string> = new Set(['AC1021', 'AC1024', 'AC1027', 'AC1032']);
const QUADRATIC_BEZIER_KNOTS: readonly number[] = Object.freeze([0, 0, 0, 1, 1, 1]);

// ---------------------------------------------------------------------------------------------------------
// Encoding & DXF text decoding

function decodeCp1252(bytes: Uint8Array): string {
  const chunks: string[] = [];
  const step = 16384;
  for (let i = 0; i < bytes.length; i += step) {
    const end = Math.min(bytes.length, i + step);
    const codes = new Array<number>(end - i);
    for (let j = i; j < end; j++) {
      const b = bytes[j];
      codes[j - i] = b >= 0x80 && b <= 0x9f ? CP1252_DECODE[b - 0x80] : b;
    }
    chunks.push(String.fromCharCode(...codes));
  }
  return chunks.join('');
}

function asciiPreview(bytes: Uint8Array, limit = 8192): string {
  const n = Math.min(bytes.length, limit);
  let out = '';
  for (let i = 0; i < n; i++) {
    const b = bytes[i];
    out += b < 0x80 ? String.fromCharCode(b) : ' ';
  }
  return out;
}

function decodeInput(input: string | Uint8Array): { text: string; encoding: 'utf-8' | 'windows-1252' } {
  if (typeof input === 'string') {
    if (input.startsWith(BINARY_DXF_PREFIX)) {
      throw dxfImportError('UNSUPPORTED', 'binary DXF is not supported; export ASCII DXF');
    }
    const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
    return { text, encoding: 'utf-8' };
  }
  if (!(input instanceof Uint8Array)) {
    throw dxfImportError('INVALID_FORMAT', 'DXF input must be a string or Uint8Array');
  }
  if (input.length === 0) {
    throw dxfImportError('EMPTY_INPUT', 'DXF input is empty');
  }
  const head = asciiPreview(input, 64);
  if (head.startsWith(BINARY_DXF_PREFIX)) {
    throw dxfImportError('UNSUPPORTED', 'binary DXF is not supported; export ASCII DXF');
  }
  // UTF-8 BOM always means UTF-8.
  if (input.length >= 3 && input[0] === 0xef && input[1] === 0xbb && input[2] === 0xbf) {
    return { text: UTF8_LENIENT_DECODER.decode(input.subarray(3)), encoding: 'utf-8' };
  }
  const preview = asciiPreview(input, 8192);
  const verMatch = /\$ACADVER\s+1\s+(AC\d{4})/.exec(preview);
  const cpMatch = /\$DWGCODEPAGE\s+3\s+(\S+)/.exec(preview);
  const ver = verMatch?.[1] ?? null;
  const cp = cpMatch?.[1]?.toUpperCase() ?? null;
  if (ver && KNOWN_UTF8_VERSIONS.has(ver)) {
    try {
      return { text: UTF8_DECODER.decode(input), encoding: 'utf-8' };
    } catch {
      return { text: decodeCp1252(input), encoding: 'windows-1252' };
    }
  }
  if (cp && cp.includes('1252')) {
    return { text: decodeCp1252(input), encoding: 'windows-1252' };
  }
  try {
    return { text: UTF8_DECODER.decode(input), encoding: 'utf-8' };
  } catch {
    return { text: decodeCp1252(input), encoding: 'windows-1252' };
  }
}

/**
 * Decodes DXF text control codes (`%%c` → `Ø`, `%%d` → `°`, `%%p` → `±`, `%%%` → `%`, `%%nnn`, `\U+XXXX`)
 * and, when `mtext` is true, MTEXT escapes (`\P` → `\n`, `\\`, `\{`, `\}`, `\~`) and inline formatting runs.
 */
export function decodeDxfText(raw: string, mtext = false): string {
  let out = '';
  let i = 0;
  const n = raw.length;
  while (i < n) {
    const ch = raw[i];
    if (ch === '%' && i + 2 < n && raw[i + 1] === '%') {
      const next = raw[i + 2];
      if (next === '%') { out += '%'; i += 3; continue; }
      if (next === 'c' || next === 'C') { out += '\u00d8'; i += 3; continue; }
      if (next === 'd' || next === 'D') { out += '\u00b0'; i += 3; continue; }
      if (next === 'p' || next === 'P') { out += '\u00b1'; i += 3; continue; }
      if (next === 'u' || next === 'U' || next === 'o' || next === 'O') { i += 3; continue; }
      if (i + 4 < n && /^\d{3}$/.test(raw.slice(i + 2, i + 5))) {
        const code = Number.parseInt(raw.slice(i + 2, i + 5), 10);
        if (code >= 0x20) out += String.fromCharCode(code);
        i += 5;
        continue;
      }
    }
    if (ch === '\\' && i + 1 < n) {
      const next = raw[i + 1];
      if ((next === 'U' || next === 'u') && raw[i + 2] === '+' && i + 7 <= n) {
        const hex = raw.slice(i + 3, i + 7);
        if (/^[0-9A-Fa-f]{4}$/.test(hex)) {
          out += String.fromCharCode(Number.parseInt(hex, 16));
          i += 7;
          continue;
        }
      }
      if (mtext) {
        if (next === 'P') { out += '\n'; i += 2; continue; }
        if (next === '\\' || next === '{' || next === '}') { out += next; i += 2; continue; }
        if (next === '~') { out += ' '; i += 2; continue; }
        if (next === 'L' || next === 'l' || next === 'O' || next === 'o' || next === 'K' || next === 'k') {
          i += 2;
          continue;
        }
        // Inline MTEXT formatting codes terminated by `;` (e.g. \fArial|b1;, \H2.5x;, \C1;, \A1;, \S1/2;).
        if ('fFHCTQAWpqS'.includes(next)) {
          const semi = raw.indexOf(';', i + 2);
          if (semi !== -1) {
            if (next === 'S') {
              out += raw.slice(i + 2, semi).replace(/[\^#]/g, '/');
            }
            i = semi + 1;
            continue;
          }
        }
      }
    }
    if (mtext && (ch === '{' || ch === '}')) {
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------
// Group-code pair tokenizer

interface DxfPair {
  readonly code: number;
  readonly value: string;
}

function tokenizePairs(text: string, maxPairs: number): DxfPair[] {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  // Drop trailing empty lines caused by final newline(s).
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  if (lines.length === 0) {
    throw dxfImportError('EMPTY_INPUT', 'DXF input has no content');
  }
  const pairs: DxfPair[] = [];
  let i = 0;
  while (i < lines.length) {
    const rawCode = lines[i].trim();
    if (rawCode === '' && i === lines.length - 1) break;
    if (!/^-?\d+$/.test(rawCode)) {
      throw dxfImportError('INVALID_FORMAT', `expected integer group code at line ${i + 1}, got ${JSON.stringify(lines[i])}`);
    }
    if (i + 1 >= lines.length) {
      throw dxfImportError('TRUNCATED_DATA', `missing value line after group code ${rawCode} at line ${i + 1}`);
    }
    const code = Number.parseInt(rawCode, 10);
    const value = lines[i + 1];
    pairs.push({ code, value });
    if (pairs.length > maxPairs) {
      throw dxfImportError('BUDGET', `DXF exceeds maxPairs limit (${maxPairs})`, {
        diagnosticCode: 'DXF_BUDGET_EXCEEDED',
        measured: pairs.length,
        limit: maxPairs,
        unit: 'count',
        recoveryHint: 'Simplify the DXF drawing or pass a higher maxPairs budget option.',
      });
    }
    i += 2;
    if (code === 0 && value.trim().toUpperCase() === 'EOF') break;
  }
  if (pairs.length === 0) {
    throw dxfImportError('EMPTY_INPUT', 'DXF input has no group-code pairs');
  }
  return pairs;
}

function parseNum(raw: string, what: string): number {
  const v = Number(raw.trim());
  if (!Number.isFinite(v)) {
    throw dxfImportError('NOT_FINITE', `${what} is not a finite number: ${JSON.stringify(raw)}`);
  }
  return Object.is(v, -0) ? 0 : v;
}

function parseIntVal(raw: string, what: string): number {
  const s = raw.trim();
  const v = Number(s);
  if (!Number.isFinite(v)) {
    throw dxfImportError('NOT_FINITE', `${what} is not a finite integer: ${JSON.stringify(raw)}`);
  }
  return Math.trunc(v);
}

// ---------------------------------------------------------------------------------------------------------
// Section & entity parsers

interface ParsedHeader {
  acadVersion: string | null;
  codePage: string | null;
  insunits: number | null;
  measurement: number | null;
  extMin: [number, number] | null;
  extMax: [number, number] | null;
}

function parseHeaderSection(pairs: readonly DxfPair[], start: number, end: number): ParsedHeader {
  const h: ParsedHeader = {
    acadVersion: null,
    codePage: null,
    insunits: null,
    measurement: null,
    extMin: null,
    extMax: null,
  };
  let curVar: string | null = null;
  let extMinX: number | null = null;
  let extMinY: number | null = null;
  let extMaxX: number | null = null;
  let extMaxY: number | null = null;

  for (let i = start; i < end; i++) {
    const { code, value } = pairs[i];
    if (code === 9) {
      curVar = value.trim().toUpperCase();
      continue;
    }
    if (!curVar) continue;
    if (curVar === '$ACADVER' && code === 1) h.acadVersion = value.trim();
    else if (curVar === '$DWGCODEPAGE' && code === 3) h.codePage = value.trim();
    else if (curVar === '$INSUNITS' && code === 70) h.insunits = parseIntVal(value, '$INSUNITS');
    else if (curVar === '$MEASUREMENT' && code === 70) h.measurement = parseIntVal(value, '$MEASUREMENT');
    else if (curVar === '$EXTMIN') {
      if (code === 10) extMinX = parseNum(value, '$EXTMIN X');
      else if (code === 20) extMinY = parseNum(value, '$EXTMIN Y');
    } else if (curVar === '$EXTMAX') {
      if (code === 10) extMaxX = parseNum(value, '$EXTMAX X');
      else if (code === 20) extMaxY = parseNum(value, '$EXTMAX Y');
    }
  }
  if (extMinX !== null && extMinY !== null && extMaxX !== null && extMaxY !== null && extMaxX >= extMinX && extMaxY >= extMinY) {
    h.extMin = [extMinX, extMinY];
    h.extMax = [extMaxX, extMaxY];
  }
  return h;
}

interface ParsedTables {
  layers: DxfLayer[];
  linetypes: DxfLinetype[];
  styles: DxfTextStyle[];
  dimensionStyle?: DxfDocument['dimensionStyle'];
}

function parseTablesSection(pairs: readonly DxfPair[], start: number, end: number): ParsedTables {
  const layers: DxfLayer[] = [];
  const linetypes: DxfLinetype[] = [];
  const styles: DxfTextStyle[] = [];
  let dimensionStyle: DxfDocument['dimensionStyle'];

  let i = start;
  while (i < end) {
    if (pairs[i].code !== 0 || pairs[i].value.trim().toUpperCase() !== 'TABLE') {
      i++;
      continue;
    }
    i++;
    let tableName = '';
    while (i < end && pairs[i].code !== 0) {
      if (pairs[i].code === 2) tableName = pairs[i].value.trim().toUpperCase();
      i++;
    }
    while (i < end) {
      if (pairs[i].code === 0 && pairs[i].value.trim().toUpperCase() === 'ENDTAB') {
        i++;
        break;
      }
      if (pairs[i].code !== 0) {
        i++;
        continue;
      }
      const recType = pairs[i].value.trim().toUpperCase();
      i++;
      const recStart = i;
      while (i < end && pairs[i].code !== 0) i++;
      const recEnd = i;

      if (tableName === 'LAYER' && recType === 'LAYER') {
        let name = '';
        let color: number | undefined;
        let linetype: string | undefined;
        let lineweight: number | undefined;
        for (let k = recStart; k < recEnd; k++) {
          const { code, value } = pairs[k];
          if (code === 2) name = value.trim();
          else if (code === 62) {
            const c = Math.abs(parseIntVal(value, 'LAYER color'));
            if (c >= 1 && c <= 255) color = c;
          } else if (code === 6) {
            const lt = value.trim();
            if (lt) linetype = lt.toUpperCase() === 'CONTINUOUS' ? 'Continuous' : lt;
          } else if (code === 370) {
            const lw = parseIntVal(value, 'LAYER lineweight');
            if (lw >= 0 && lw <= 211) lineweight = lw;
          }
        }
        if (name && name !== '0') {
          const layer: DxfLayer = { name };
          if (color !== undefined) layer.color = color;
          if (linetype !== undefined) layer.linetype = linetype;
          if (lineweight !== undefined) layer.lineweight = lineweight;
          layers.push(layer);
        }
      } else if (tableName === 'LTYPE' && recType === 'LTYPE') {
        let name = '';
        let description = '';
        const pattern: number[] = [];
        for (let k = recStart; k < recEnd; k++) {
          const { code, value } = pairs[k];
          if (code === 2) name = value.trim();
          else if (code === 3) description = decodeDxfText(value, false);
          else if (code === 49) pattern.push(parseNum(value, 'LTYPE pattern element'));
        }
        if (name && !BUILTIN_LTYPES_UPPER.has(name.toUpperCase()) && pattern.length > 0) {
          linetypes.push({ name, description, pattern });
        }
      } else if (tableName === 'STYLE' && recType === 'STYLE') {
        let name = '';
        let font = '';
        for (let k = recStart; k < recEnd; k++) {
          const { code, value } = pairs[k];
          if (code === 2) name = value.trim();
          else if (code === 3) font = value.trim();
        }
        if (name && !BUILTIN_STYLES_UPPER.has(name.toUpperCase()) && font) {
          styles.push({ name, font });
        }
      } else if (tableName === 'DIMSTYLE' && recType === 'DIMSTYLE') {
        let name = '';
        let textHeight: number | undefined;
        let dimtad: number | undefined;
        let dimtih: number | undefined;
        let dimtoh: number | undefined;
        for (let k = recStart; k < recEnd; k++) {
          const { code, value } = pairs[k];
          if (code === 2) name = value.trim();
          else if (code === 140) textHeight = parseNum(value, 'DIMSTYLE textHeight');
          else if (code === 77) dimtad = parseIntVal(value, 'DIMSTYLE DIMTAD');
          else if (code === 73) dimtih = parseIntVal(value, 'DIMSTYLE DIMTIH');
          else if (code === 74) dimtoh = parseIntVal(value, 'DIMSTYLE DIMTOH');
        }
        if (name.toUpperCase() === 'STANDARD' && textHeight !== undefined && textHeight > 0 && (dimtih !== undefined || dimtoh !== undefined)) {
          dimensionStyle = {
            textHeight,
            textPlacement: dimtad === 0 ? 'center' : 'above',
            textOrientation: dimtih === 1 || dimtoh === 1 ? 'horizontal' : 'aligned',
          };
        }
      }
    }
  }
  return { layers, linetypes, styles, dimensionStyle };
}

interface EntityParseContext {
  readonly strict: boolean;
  readonly includePaperSpace: boolean;
  readonly maxEntities: number;
  totalEntities: number;
  readonly warnings: DxfImportWarning[];
  readonly skippedEntities: Record<string, number>;
  readonly allBlocks: Map<string, readonly DxfEntity[]>;
}

interface CommonProps {
  layer?: string;
  linetype?: string;
  color?: number;
  paperSpace: boolean;
  extrusionZ: number;
}

function readCommonProps(pairs: readonly DxfPair[], start: number, end: number): CommonProps {
  let layer: string | undefined;
  let linetype: string | undefined;
  let color: number | undefined;
  let paperSpace = false;
  let extrusionZ = 1;
  for (let i = start; i < end; i++) {
    const { code, value } = pairs[i];
    if (code === 8) {
      const l = value.trim();
      if (l && l !== '0') layer = l;
    } else if (code === 6) {
      const lt = value.trim();
      if (lt) linetype = lt.toUpperCase() === 'CONTINUOUS' ? 'Continuous' : lt;
    } else if (code === 62) {
      const c = parseIntVal(value, 'entity color');
      if (c >= 0 && c <= 256) color = c;
    } else if (code === 67) {
      paperSpace = parseIntVal(value, 'entity paperSpace') === 1;
    } else if (code === 230) {
      extrusionZ = parseNum(value, 'entity extrusion Z');
    }
  }
  return { layer, linetype, color, paperSpace, extrusionZ };
}

function withBase<T extends object>(common: CommonProps, body: T): T & { layer?: string; linetype?: string; color?: number } {
  return {
    ...body,
    ...(common.layer !== undefined ? { layer: common.layer } : {}),
    ...(common.linetype !== undefined ? { linetype: common.linetype } : {}),
    ...(common.color !== undefined ? { color: common.color } : {}),
  };
}

function ocsFlipXY(x: number, y: number, extrusionZ: number): [number, number] {
  return extrusionZ < 0 ? [-x, y] : [x, y];
}

function normDeg(angle: number): number {
  let d = angle % 360;
  if (d < 0) d += 360;
  return Object.is(d, -0) ? 0 : d;
}

/**
 * Fits a clamped cubic (or lower-degree for 2-3 points) interpolating B-spline through fit points
 * when a DXF SPLINE entity supplies fit points (`11/21`) without control points (`10/20`).
 */
function fitSplineFromFitPoints(fitPoints: readonly DxfXY[]): { degree: number; knots: number[]; control: DxfXY[] } {
  const m = fitPoints.length;
  if (m === 2) {
    return { degree: 1, knots: [0, 0, 1, 1], control: [fitPoints[0], fitPoints[1]] };
  }
  if (m === 3) {
    // Exact quadratic Bézier through p0, p1 (at t=0.5), p2: B(0.5) = 0.25 P0 + 0.5 C1 + 0.25 P2 = p1.
    const c1: DxfXY = [
      2 * fitPoints[1][0] - 0.5 * (fitPoints[0][0] + fitPoints[2][0]),
      2 * fitPoints[1][1] - 0.5 * (fitPoints[0][1] + fitPoints[2][1]),
    ];
    return { degree: 2, knots: [0, 0, 0, 1, 1, 1], control: [fitPoints[0], c1, fitPoints[2]] };
  }
  // Chord-length parameterization for natural clamped cubic B-spline interpolation (Piegl & Tiller §9.2.1).
  const params = new Array<number>(m);
  params[0] = 0;
  let total = 0;
  for (let i = 1; i < m; i++) {
    total += Math.hypot(fitPoints[i][0] - fitPoints[i - 1][0], fitPoints[i][1] - fitPoints[i - 1][1]);
    params[i] = total;
  }
  if (!(total > 0)) {
    throw dxfImportError('BAD_ENTITY', 'SPLINE fit points are all coincident');
  }
  for (let i = 1; i < m; i++) params[i] /= total;
  params[m - 1] = 1;

  const degree = 3;
  // Averaged interior knots (Piegl & Tiller §9.2.1): m - p - 1 = m - 4 interior knots for m control points.
  const knots: number[] = [0, 0, 0, 0];
  for (let j = 1; j <= m - 4; j++) {
    knots.push((params[j] + params[j + 1] + params[j + 2]) / 3);
  }
  knots.push(1, 1, 1, 1);

  // Build m × m dense collocation matrix (m is small for fit-point splines; Gaussian elimination with partial pivoting).
  const A: number[][] = Array.from({ length: m }, () => new Array<number>(m).fill(0));
  for (let i = 0; i < m; i++) {
    const u = params[i];
    const basis = evaluateBasisAll(degree, knots, m, u);
    for (let j = 0; j < m; j++) A[i][j] = basis[j];
  }
  const bx = fitPoints.map(p => p[0]);
  const by = fitPoints.map(p => p[1]);
  const cx = solveLinearSystem(A, bx);
  const cy = solveLinearSystem(A, by);
  const control: DxfXY[] = [];
  for (let i = 0; i < m; i++) control.push([cx[i], cy[i]]);
  return { degree, knots, control };
}

function evaluateBasisAll(p: number, U: readonly number[], nCtrl: number, u: number): number[] {
  const out = new Array<number>(nCtrl).fill(0);
  if (u <= U[0]) { out[0] = 1; return out; }
  if (u >= U[U.length - 1]) { out[nCtrl - 1] = 1; return out; }
  let span = p;
  while (span < nCtrl - 1 && u >= U[span + 1]) span++;
  const N = new Array<number>(p + 1).fill(0);
  const left = new Array<number>(p + 1).fill(0);
  const right = new Array<number>(p + 1).fill(0);
  N[0] = 1;
  for (let j = 1; j <= p; j++) {
    left[j] = u - U[span + 1 - j];
    right[j] = U[span + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const denom = right[r + 1] + left[j - r];
      const temp = denom === 0 ? 0 : N[r] / denom;
      N[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    N[j] = saved;
  }
  for (let j = 0; j <= p; j++) out[span - p + j] = N[j];
  return out;
}

function solveLinearSystem(matrix: readonly (readonly number[])[], rhs: readonly number[]): number[] {
  const n = rhs.length;
  const a = matrix.map(row => [...row]);
  const b = [...rhs];
  for (let col = 0; col < n; col++) {
    let pivot = col;
    let maxAbs = Math.abs(a[col][col]);
    for (let row = col + 1; row < n; row++) {
      const v = Math.abs(a[row][col]);
      if (v > maxAbs) { maxAbs = v; pivot = row; }
    }
    if (!(maxAbs > 1e-14)) {
      throw dxfImportError('BAD_ENTITY', 'singular collocation matrix while fitting DXF SPLINE fit points');
    }
    if (pivot !== col) {
      const tmpRow = a[col]; a[col] = a[pivot]; a[pivot] = tmpRow;
      const tmpB = b[col]; b[col] = b[pivot]; b[pivot] = tmpB;
    }
    const diag = a[col][col];
    for (let row = col + 1; row < n; row++) {
      const factor = a[row][col] / diag;
      if (factor === 0) continue;
      for (let k = col; k < n; k++) a[row][k] -= factor * a[col][k];
      b[row] -= factor * b[col];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = b[i];
    for (let j = i + 1; j < n; j++) sum -= a[i][j] * x[j];
    x[i] = sum / a[i][i];
  }
  return x;
}

function parseHatchEntity(pairs: readonly DxfPair[], start: number, end: number, common: CommonProps): DxfEntity {
  let solidFlag = 0;
  let patternAngle52: number | undefined;
  let patternScale41: number | undefined;
  let lineAngle53: number | undefined;
  let lineOriginX = 0;
  let lineOriginY = 0;
  let lineOffsetX = 0;
  let lineOffsetY = 0;
  let hasLineDef = false;

  const loops: DxfHatchLoop[] = [];
  let i = start;
  while (i < end) {
    const { code, value } = pairs[i];
    if (code === 70) { solidFlag = parseIntVal(value, 'HATCH solid flag'); i++; continue; }
    if (code === 91) {
      const loopCount = parseIntVal(value, 'HATCH loop count');
      i++;
      for (let li = 0; li < loopCount && i < end; li++) {
        if (pairs[i].code !== 92) break;
        const pathFlags = parseIntVal(pairs[i].value, 'HATCH path flags');
        i++;
        const isPolyline = (pathFlags & 2) !== 0;
        if (isPolyline) {
          let hasBulge = false;
          let vertexCount = 0;
          while (i < end && pairs[i].code !== 10 && pairs[i].code !== 97 && pairs[i].code !== 92 && pairs[i].code !== 75) {
            if (pairs[i].code === 72) hasBulge = parseIntVal(pairs[i].value, 'HATCH bulge flag') !== 0;
            else if (pairs[i].code === 93) vertexCount = parseIntVal(pairs[i].value, 'HATCH vertex count');
            i++;
          }
          const pts: DxfXY[] = [];
          const bulges: number[] = [];
          let collected = 0;
          while (i < end && collected < vertexCount) {
            if (pairs[i].code === 10) {
              const x = parseNum(pairs[i].value, 'HATCH vertex X');
              i++;
              let y = 0;
              let bulge = 0;
              if (i < end && pairs[i].code === 20) { y = parseNum(pairs[i].value, 'HATCH vertex Y'); i++; }
              if (i < end && pairs[i].code === 42) { bulge = parseNum(pairs[i].value, 'HATCH vertex bulge'); i++; }
              pts.push(ocsFlipXY(x, y, common.extrusionZ));
              bulges.push(common.extrusionZ < 0 ? -bulge : bulge);
              collected++;
            } else if (pairs[i].code === 97 || pairs[i].code === 92 || pairs[i].code === 75) {
              break;
            } else {
              i++;
            }
          }
          if (pts.length >= 2) {
            const anyBulge = hasBulge || bulges.some(b => b !== 0);
            loops.push(anyBulge ? { points: pts, bulges } : { points: pts });
          }
        } else {
          // Edge-path boundary loop (lines & circular arcs converted to polyline vertices + bulges).
          let edgeCount = 0;
          if (i < end && pairs[i].code === 93) {
            edgeCount = parseIntVal(pairs[i].value, 'HATCH edge count');
            i++;
          }
          const pts: DxfXY[] = [];
          const bulges: number[] = [];
          for (let ei = 0; ei < edgeCount && i < end; ei++) {
            if (pairs[i].code !== 72) break;
            const edgeType = parseIntVal(pairs[i].value, 'HATCH edge type');
            i++;
            if (edgeType === 1) {
              let x0 = 0; let y0 = 0;
              while (i < end && pairs[i].code !== 72 && pairs[i].code !== 97 && pairs[i].code !== 92 && pairs[i].code !== 75) {
                if (pairs[i].code === 10) x0 = parseNum(pairs[i].value, 'HATCH line edge X0');
                else if (pairs[i].code === 20) y0 = parseNum(pairs[i].value, 'HATCH line edge Y0');
                i++;
              }
              pts.push(ocsFlipXY(x0, y0, common.extrusionZ));
              bulges.push(0);
            } else if (edgeType === 2) {
              let cx = 0; let cy = 0; let r = 0; let a0 = 0; let a1 = 0; let ccw = 1;
              while (i < end && pairs[i].code !== 72 && pairs[i].code !== 97 && pairs[i].code !== 92 && pairs[i].code !== 75) {
                if (pairs[i].code === 10) cx = parseNum(pairs[i].value, 'HATCH arc edge CX');
                else if (pairs[i].code === 20) cy = parseNum(pairs[i].value, 'HATCH arc edge CY');
                else if (pairs[i].code === 40) r = parseNum(pairs[i].value, 'HATCH arc edge R');
                else if (pairs[i].code === 50) a0 = parseNum(pairs[i].value, 'HATCH arc edge start');
                else if (pairs[i].code === 51) a1 = parseNum(pairs[i].value, 'HATCH arc edge end');
                else if (pairs[i].code === 73) ccw = parseIntVal(pairs[i].value, 'HATCH arc edge CCW');
                i++;
              }
              const sRad = a0 * DEG_TO_RAD;
              const sweepDeg = ccw ? ((a1 - a0) % 360 + 360) % 360 || 360 : -(((a0 - a1) % 360 + 360) % 360 || 360);
              const bulge = Math.tan((sweepDeg * DEG_TO_RAD) / 4);
              pts.push([cx + r * Math.cos(sRad), cy + r * Math.sin(sRad)]);
              bulges.push(bulge);
            } else {
              // Skip unsupported hatch edge types (ellipse/spline edge paths) gracefully to next edge.
              while (i < end && pairs[i].code !== 72 && pairs[i].code !== 97 && pairs[i].code !== 92 && pairs[i].code !== 75) i++;
            }
          }
          if (pts.length >= 2) {
            const anyBulge = bulges.some(b => b !== 0);
            loops.push(anyBulge ? { points: pts, bulges } : { points: pts });
          }
        }
        // Skip source boundary object references (`97` count + `330` handles).
        if (i < end && pairs[i].code === 97) {
          const refCount = parseIntVal(pairs[i].value, 'HATCH boundary ref count');
          i++;
          for (let r = 0; r < refCount && i < end; r++) i++;
        }
      }
      continue;
    }
    if (code === 52) patternAngle52 = parseNum(value, 'HATCH angle');
    else if (code === 41) patternScale41 = parseNum(value, 'HATCH scale');
    else if (code === 53 && !hasLineDef) { lineAngle53 = parseNum(value, 'HATCH line angle'); hasLineDef = true; }
    else if (code === 43) lineOriginX = parseNum(value, 'HATCH line origin X');
    else if (code === 44) lineOriginY = parseNum(value, 'HATCH line origin Y');
    else if (code === 45) lineOffsetX = parseNum(value, 'HATCH line offset X');
    else if (code === 46) lineOffsetY = parseNum(value, 'HATCH line offset Y');
    i++;
  }

  let fill: DxfHatchFill;
  if (solidFlag === 1) {
    fill = { kind: 'solid' };
  } else {
    const offsetSpacing = Math.hypot(lineOffsetX, lineOffsetY);
    const spacing = offsetSpacing > 0 ? offsetSpacing : (patternScale41 && patternScale41 > 0 ? patternScale41 : 1);
    const angle = lineAngle53 ?? patternAngle52 ?? 0;
    const origin: DxfXY | undefined = lineOriginX !== 0 || lineOriginY !== 0 ? [lineOriginX, lineOriginY] : undefined;
    fill = origin ? { kind: 'lines', angle, spacing, origin } : { kind: 'lines', angle, spacing };
  }
  return withBase(common, { type: 'hatch' as const, loops, fill });
}

function parseDimensionEntity(
  pairs: readonly DxfPair[],
  start: number,
  end: number,
  common: CommonProps,
  allBlocks: ReadonlyMap<string, readonly DxfEntity[]>,
): DxfEntity {
  let blockName = '';
  let dimFlags = 0;
  let x10 = 0; let y10 = 0;
  let x11 = 0; let y11 = 0;
  let x13 = 0; let y13 = 0;
  let x14 = 0; let y14 = 0;
  let x15 = 0; let y15 = 0;
  let x16 = 0; let y16 = 0;
  let angle = 0;
  let text = '';
  let measurement: number | undefined;
  let suppressExtension: 'p1' | 'p2' | undefined;
  let inAcadDstyle = false;
  let pendingDstyleCode: number | null = null;

  for (let i = start; i < end; i++) {
    const { code, value } = pairs[i];
    if (code === 2) blockName = value.trim();
    else if (code === 70) dimFlags = parseIntVal(value, 'DIMENSION type');
    else if (code === 10) x10 = parseNum(value, 'DIMENSION defpoint X');
    else if (code === 20) y10 = parseNum(value, 'DIMENSION defpoint Y');
    else if (code === 11) x11 = parseNum(value, 'DIMENSION textAt X');
    else if (code === 21) y11 = parseNum(value, 'DIMENSION textAt Y');
    else if (code === 13) x13 = parseNum(value, 'DIMENSION p1 X');
    else if (code === 23) y13 = parseNum(value, 'DIMENSION p1 Y');
    else if (code === 14) x14 = parseNum(value, 'DIMENSION p2 X');
    else if (code === 24) y14 = parseNum(value, 'DIMENSION p2 Y');
    else if (code === 15) x15 = parseNum(value, 'DIMENSION p15 X');
    else if (code === 25) y15 = parseNum(value, 'DIMENSION p15 Y');
    else if (code === 16) x16 = parseNum(value, 'DIMENSION p16 X');
    else if (code === 26) y16 = parseNum(value, 'DIMENSION p16 Y');
    else if (code === 50) angle = parseNum(value, 'DIMENSION angle');
    else if (code === 42) measurement = parseNum(value, 'DIMENSION measurement');
    else if (code === 1) text = decodeDxfText(value, false);
    else if (code === 1001) inAcadDstyle = value.trim().toUpperCase() === 'ACAD';
    else if (inAcadDstyle && code === 1070) {
      const iv = parseIntVal(value, 'DIMENSION XDATA 1070');
      if (pendingDstyleCode === null) {
        pendingDstyleCode = iv;
      } else {
        if (pendingDstyleCode === 75 && iv === 1) suppressExtension = 'p1';
        else if (pendingDstyleCode === 76 && iv === 1) suppressExtension = 'p2';
        pendingDstyleCode = null;
      }
    } else if (code === 1002 && value.trim() === '}') {
      pendingDstyleCode = null;
    }
  }

  const kind = DIM_KIND_BY_TYPE[dimFlags & 7] ?? 'linear';
  let geometry: DxfDimensionGeometry;
  if (kind === 'linear') {
    geometry = { kind: 'linear', p1: [x13, y13], p2: [x14, y14], line: [x10, y10], angle };
  } else if (kind === 'aligned') {
    geometry = { kind: 'aligned', p1: [x13, y13], p2: [x14, y14], line: [x10, y10] };
  } else if (kind === 'angular') {
    geometry = { kind: 'angular', line1: [[x13, y13], [x14, y14]], line2: [[x15, y15], [x10, y10]], arc: [x16, y16] };
  } else if (kind === 'diameter') {
    geometry = { kind: 'diameter', rim: [x15, y15], opposite: [x10, y10] };
  } else {
    geometry = { kind: 'radius', center: [x10, y10], rim: [x15, y15] };
  }
  const block = allBlocks.get(blockName) ?? [];
  return withBase(common, {
    type: 'dimension' as const,
    geometry,
    ...(suppressExtension !== undefined ? { suppressExtension } : {}),
    block,
    text,
    textAt: [x11, y11] as DxfXY,
    ...(measurement !== undefined ? { measurement } : {}),
  });
}

function parseEntityStream(
  pairs: readonly DxfPair[],
  start: number,
  end: number,
  ctx: EntityParseContext,
  counts: Record<string, number>,
): DxfEntity[] {
  const entities: DxfEntity[] = [];
  let i = start;

  while (i < end) {
    if (pairs[i].code !== 0) { i++; continue; }
    const entityType = pairs[i].value.trim().toUpperCase();
    i++;
    const entStart = i;
    while (i < end && pairs[i].code !== 0) i++;
    const entEnd = i;

    const common = readCommonProps(pairs, entStart, entEnd);

    // R12 POLYLINE consumes following VERTEX ... SEQEND records.
    if (entityType === 'POLYLINE') {
      let flags = 0;
      for (let k = entStart; k < entEnd; k++) {
        if (pairs[k].code === 70) flags = parseIntVal(pairs[k].value, 'POLYLINE flags');
      }
      const is3dMesh = (flags & (16 | 64)) !== 0;
      const points: DxfXY[] = [];
      const bulges: number[] = [];
      while (i < end) {
        if (pairs[i].code !== 0) { i++; continue; }
        const subType = pairs[i].value.trim().toUpperCase();
        if (subType === 'SEQEND') {
          i++;
          while (i < end && pairs[i].code !== 0) i++;
          break;
        }
        if (subType !== 'VERTEX') break;
        i++;
        const vStart = i;
        while (i < end && pairs[i].code !== 0) i++;
        const vEnd = i;
        if (!is3dMesh) {
          let vx = 0; let vy = 0; let bulge = 0; let vFlags = 0;
          for (let k = vStart; k < vEnd; k++) {
            const { code, value } = pairs[k];
            if (code === 10) vx = parseNum(value, 'VERTEX X');
            else if (code === 20) vy = parseNum(value, 'VERTEX Y');
            else if (code === 42) bulge = parseNum(value, 'VERTEX bulge');
            else if (code === 70) vFlags = parseIntVal(value, 'VERTEX flags');
          }
          // Skip spline frame control vertices (flag 16) when reading fitted 2D polylines.
          if ((vFlags & 16) === 0) {
            points.push(ocsFlipXY(vx, vy, common.extrusionZ));
            bulges.push(common.extrusionZ < 0 ? -bulge : bulge);
          }
        }
      }
      if (common.paperSpace && !ctx.includePaperSpace) continue;
      if (is3dMesh) {
        if (ctx.strict) throw dxfImportError('UNSUPPORTED', '3D polygon/polyface mesh POLYLINE is not supported');
        ctx.skippedEntities.POLYLINE_MESH = (ctx.skippedEntities.POLYLINE_MESH ?? 0) + 1;
        ctx.warnings.push({ code: 'SKIPPED_MESH_POLYLINE', entityType: 'POLYLINE', detail: 'skipped 3D polygon/polyface mesh POLYLINE' });
        continue;
      }
      if (points.length < 2) {
        ctx.warnings.push({ code: 'DEGENERATE_POLYLINE', entityType: 'POLYLINE', detail: `skipped POLYLINE with ${points.length} vertices` });
        continue;
      }
      ctx.totalEntities++;
      if (ctx.totalEntities > ctx.maxEntities) {
        throw dxfImportError('BUDGET', `DXF exceeds maxEntities limit (${ctx.maxEntities})`, {
          diagnosticCode: 'DXF_BUDGET_EXCEEDED',
          measured: ctx.totalEntities,
          limit: ctx.maxEntities,
          unit: 'count',
          recoveryHint: 'Reduce DXF entity count or pass a higher maxEntities budget option.',
          context: { howToRaise: `Pass { maxEntities: ${ctx.totalEntities} } in DxfImportOptions.` },
        });
      }
      counts.POLYLINE = (counts.POLYLINE ?? 0) + 1;
      const anyBulge = bulges.some(b => b !== 0);
      const closed = (flags & 1) !== 0;
      entities.push(withBase(common, {
        type: 'lwpolyline' as const,
        points,
        ...(anyBulge ? { bulges } : {}),
        ...(closed ? { closed: true } : {}),
      }));
      continue;
    }

    if (common.paperSpace && !ctx.includePaperSpace) continue;

    let parsed: DxfEntity | null = null;
    switch (entityType) {
      case 'LINE': {
        let x10 = 0; let y10 = 0; let x11 = 0; let y11 = 0;
        for (let k = entStart; k < entEnd; k++) {
          const { code, value } = pairs[k];
          if (code === 10) x10 = parseNum(value, 'LINE a.x');
          else if (code === 20) y10 = parseNum(value, 'LINE a.y');
          else if (code === 11) x11 = parseNum(value, 'LINE b.x');
          else if (code === 21) y11 = parseNum(value, 'LINE b.y');
        }
        parsed = withBase(common, { type: 'line' as const, a: [x10, y10] as DxfXY, b: [x11, y11] as DxfXY });
        break;
      }
      case 'CIRCLE': {
        let cx = 0; let cy = 0; let r = 0;
        for (let k = entStart; k < entEnd; k++) {
          const { code, value } = pairs[k];
          if (code === 10) cx = parseNum(value, 'CIRCLE center.x');
          else if (code === 20) cy = parseNum(value, 'CIRCLE center.y');
          else if (code === 40) r = parseNum(value, 'CIRCLE radius');
        }
        if (!(r > 0)) throw dxfImportError('BAD_ENTITY', `CIRCLE radius must be positive, got ${r}`);
        parsed = withBase(common, { type: 'circle' as const, center: ocsFlipXY(cx, cy, common.extrusionZ), radius: r });
        break;
      }
      case 'ARC': {
        let cx = 0; let cy = 0; let r = 0; let a0 = 0; let a1 = 0;
        for (let k = entStart; k < entEnd; k++) {
          const { code, value } = pairs[k];
          if (code === 10) cx = parseNum(value, 'ARC center.x');
          else if (code === 20) cy = parseNum(value, 'ARC center.y');
          else if (code === 40) r = parseNum(value, 'ARC radius');
          else if (code === 50) a0 = parseNum(value, 'ARC start angle');
          else if (code === 51) a1 = parseNum(value, 'ARC end angle');
        }
        if (!(r > 0)) throw dxfImportError('BAD_ENTITY', `ARC radius must be positive, got ${r}`);
        const center = ocsFlipXY(cx, cy, common.extrusionZ);
        const startDeg = common.extrusionZ < 0 ? normDeg(180 - a1) : normDeg(a0);
        const endDeg = common.extrusionZ < 0 ? normDeg(180 - a0) : normDeg(a1);
        parsed = withBase(common, { type: 'arc' as const, center, radius: r, start: startDeg, end: endDeg });
        break;
      }
      case 'ELLIPSE': {
        let cx = 0; let cy = 0; let mx = 0; let my = 0; let ratio = 1; let t0 = 0; let t1 = TWO_PI;
        for (let k = entStart; k < entEnd; k++) {
          const { code, value } = pairs[k];
          if (code === 10) cx = parseNum(value, 'ELLIPSE center.x');
          else if (code === 20) cy = parseNum(value, 'ELLIPSE center.y');
          else if (code === 11) mx = parseNum(value, 'ELLIPSE major.x');
          else if (code === 21) my = parseNum(value, 'ELLIPSE major.y');
          else if (code === 40) ratio = parseNum(value, 'ELLIPSE ratio');
          else if (code === 41) t0 = parseNum(value, 'ELLIPSE start');
          else if (code === 42) t1 = parseNum(value, 'ELLIPSE end');
        }
        if (!(Math.hypot(mx, my) > 0) || !(ratio > 0 && ratio <= 1.000001)) {
          throw dxfImportError('BAD_ENTITY', `ELLIPSE axis [${mx}, ${my}] ratio ${ratio} is invalid`);
        }
        const clampedRatio = Math.min(1, ratio);
        if (common.extrusionZ < 0) {
          const newStart = TWO_PI - t1;
          const newEnd = TWO_PI - t0;
          parsed = withBase(common, {
            type: 'ellipse' as const,
            center: [cx, cy] as DxfXY,
            major: [mx, my] as DxfXY,
            ratio: clampedRatio,
            start: newStart,
            end: newEnd,
          });
        } else {
          parsed = withBase(common, {
            type: 'ellipse' as const,
            center: [cx, cy] as DxfXY,
            major: [mx, my] as DxfXY,
            ratio: clampedRatio,
            start: t0,
            end: t1,
          });
        }
        break;
      }
      case 'LWPOLYLINE': {
        let flags = 0;
        const points: DxfXY[] = [];
        const bulges: number[] = [];
        let curX: number | null = null;
        let curY = 0;
        let curBulge = 0;
        const flushVertex = () => {
          if (curX !== null) {
            points.push(ocsFlipXY(curX, curY, common.extrusionZ));
            bulges.push(common.extrusionZ < 0 ? -curBulge : curBulge);
            curX = null;
            curY = 0;
            curBulge = 0;
          }
        };
        for (let k = entStart; k < entEnd; k++) {
          const { code, value } = pairs[k];
          if (code === 70) flags = parseIntVal(value, 'LWPOLYLINE flags');
          else if (code === 10) {
            flushVertex();
            curX = parseNum(value, 'LWPOLYLINE vertex X');
          } else if (code === 20) {
            curY = parseNum(value, 'LWPOLYLINE vertex Y');
          } else if (code === 42) {
            curBulge = parseNum(value, 'LWPOLYLINE bulge');
          }
        }
        flushVertex();
        if (points.length < 2) {
          throw dxfImportError('BAD_ENTITY', `LWPOLYLINE needs at least 2 vertices, got ${points.length}`);
        }
        const anyBulge = bulges.some(b => b !== 0);
        const closed = (flags & 1) !== 0;
        parsed = withBase(common, {
          type: 'lwpolyline' as const,
          points,
          ...(anyBulge ? { bulges } : {}),
          ...(closed ? { closed: true } : {}),
        });
        break;
      }
      case 'SPLINE': {
        let flags = 0;
        let degree = 3;
        const knots: number[] = [];
        const weights: number[] = [];
        const control: DxfXY[] = [];
        const fitPoints: DxfXY[] = [];
        let pendingCtrlX: number | null = null;
        let pendingFitX: number | null = null;
        for (let k = entStart; k < entEnd; k++) {
          const { code, value } = pairs[k];
          if (code === 70) flags = parseIntVal(value, 'SPLINE flags');
          else if (code === 71) degree = parseIntVal(value, 'SPLINE degree');
          else if (code === 40) knots.push(parseNum(value, 'SPLINE knot'));
          else if (code === 41) weights.push(parseNum(value, 'SPLINE weight'));
          else if (code === 10) pendingCtrlX = parseNum(value, 'SPLINE control X');
          else if (code === 20 && pendingCtrlX !== null) {
            control.push([pendingCtrlX, parseNum(value, 'SPLINE control Y')]);
            pendingCtrlX = null;
          } else if (code === 11) pendingFitX = parseNum(value, 'SPLINE fit X');
          else if (code === 21 && pendingFitX !== null) {
            fitPoints.push([pendingFitX, parseNum(value, 'SPLINE fit Y')]);
            pendingFitX = null;
          }
        }
        if (control.length === 0 && fitPoints.length >= 2) {
          const fitted = fitSplineFromFitPoints(fitPoints);
          parsed = withBase(common, {
            type: 'spline' as const,
            degree: fitted.degree,
            knots: fitted.knots,
            control: fitted.control,
          });
        } else {
          if (degree < 1 || control.length < degree + 1) {
            throw dxfImportError('BAD_ENTITY', `SPLINE degree ${degree} with ${control.length} control points is invalid`);
          }
          if (knots.length !== control.length + degree + 1) {
            throw dxfImportError('BAD_ENTITY', `SPLINE has ${knots.length} knots, expected ${control.length + degree + 1}`);
          }
          for (let ki = 1; ki < knots.length; ki++) {
            if (!(knots[ki] >= knots[ki - 1])) {
              throw dxfImportError(
                'BAD_ENTITY',
                `SPLINE knot vector must be non-decreasing (knots[${ki - 1}]=${knots[ki - 1]} > knots[${ki}]=${knots[ki]})`,
              );
            }
          }
          if (!(knots[control.length] > knots[degree])) {
            throw dxfImportError(
              'BAD_ENTITY',
              `SPLINE parameter domain is degenerate (knots[${degree}]=${knots[degree]} >= knots[${control.length}]=${knots[control.length]})`,
            );
          }
          const isRational = (flags & 4) !== 0 || (weights.length === control.length && weights.some(w => Math.abs(w - 1) > 1e-12));
          if (isRational) {
            if (weights.length !== control.length || weights.some(w => !(w > 0))) {
              throw dxfImportError('BAD_ENTITY', 'rational SPLINE weights must be positive and match control point count');
            }
          }
          parsed = withBase(common, {
            type: 'spline' as const,
            degree,
            knots,
            control,
            ...(isRational ? { weights } : {}),
          });
        }
        break;
      }
      case 'TEXT': {
        let x10 = 0; let y10 = 0; let x11 = 0; let y11 = 0; let has11 = false;
        let height = 2.5;
        let text = '';
        let rotation = 0;
        let hAlign = 0;
        let style: string | undefined;
        for (let k = entStart; k < entEnd; k++) {
          const { code, value } = pairs[k];
          if (code === 10) x10 = parseNum(value, 'TEXT x');
          else if (code === 20) y10 = parseNum(value, 'TEXT y');
          else if (code === 11) { x11 = parseNum(value, 'TEXT align x'); has11 = true; }
          else if (code === 21) y11 = parseNum(value, 'TEXT align y');
          else if (code === 40) height = parseNum(value, 'TEXT height');
          else if (code === 1) text = decodeDxfText(value, false);
          else if (code === 50) rotation = parseNum(value, 'TEXT rotation');
          else if (code === 72) hAlign = parseIntVal(value, 'TEXT halign');
          else if (code === 7) {
            const st = value.trim();
            if (st && !BUILTIN_STYLES_UPPER.has(st.toUpperCase())) style = st;
          }
        }
        if (!(height > 0)) throw dxfImportError('BAD_ENTITY', `TEXT height must be positive, got ${height}`);
        const align = ALIGN_BY_CODE[hAlign];
        const at: DxfXY = (hAlign === 1 || hAlign === 2) && has11 ? [x11, y11] : [x10, y10];
        parsed = withBase(common, {
          type: 'text' as const,
          at,
          height,
          text,
          ...(rotation !== 0 ? { rotation: normDeg(rotation) } : {}),
          ...(align && align !== 'left' ? { align } : {}),
          ...(style !== undefined ? { style } : {}),
        });
        break;
      }
      case 'MTEXT': {
        let x10 = 0; let y10 = 0;
        let x11 = 0; let y11 = 0; let hasDir = false;
        let height = 2.5;
        let rotation = 0;
        let style: string | undefined;
        const chunks: string[] = [];
        let tail = '';
        for (let k = entStart; k < entEnd; k++) {
          const { code, value } = pairs[k];
          if (code === 10) x10 = parseNum(value, 'MTEXT x');
          else if (code === 20) y10 = parseNum(value, 'MTEXT y');
          else if (code === 11) { x11 = parseNum(value, 'MTEXT dir x'); hasDir = true; }
          else if (code === 21) y11 = parseNum(value, 'MTEXT dir y');
          else if (code === 40) height = parseNum(value, 'MTEXT height');
          else if (code === 50) rotation = parseNum(value, 'MTEXT rotation');
          else if (code === 3) chunks.push(value);
          else if (code === 1) tail = value;
          else if (code === 7) {
            const st = value.trim();
            if (st && !BUILTIN_STYLES_UPPER.has(st.toUpperCase())) style = st;
          }
        }
        if (!(height > 0)) throw dxfImportError('BAD_ENTITY', `MTEXT height must be positive, got ${height}`);
        // Per AutoCAD DXF spec (AcDbMText), group 50 is in radians (unlike TEXT group 50 which is in degrees);
        // group 11/21 X-axis direction vector takes precedence when present.
        const rotDeg = hasDir && Math.hypot(x11, y11) > 1e-12
          ? normDeg(Math.atan2(y11, x11) * RAD_TO_DEG)
          : normDeg(rotation * RAD_TO_DEG);
        const text = decodeDxfText(chunks.join('') + tail, true);
        parsed = withBase(common, {
          type: 'mtext' as const,
          at: [x10, y10] as DxfXY,
          height,
          text,
          ...(rotDeg !== 0 ? { rotation: rotDeg } : {}),
          ...(style !== undefined ? { style } : {}),
        });
        break;
      }
      case 'SOLID': {
        let x10 = 0; let y10 = 0;
        let x11 = 0; let y11 = 0;
        let x12 = 0; let y12 = 0;
        let x13 = 0; let y13 = 0;
        let has13 = false;
        for (let k = entStart; k < entEnd; k++) {
          const { code, value } = pairs[k];
          if (code === 10) x10 = parseNum(value, 'SOLID p0.x');
          else if (code === 20) y10 = parseNum(value, 'SOLID p0.y');
          else if (code === 11) x11 = parseNum(value, 'SOLID p1.x');
          else if (code === 21) y11 = parseNum(value, 'SOLID p1.y');
          else if (code === 12) x12 = parseNum(value, 'SOLID p2.x');
          else if (code === 22) y12 = parseNum(value, 'SOLID p2.y');
          else if (code === 13) { x13 = parseNum(value, 'SOLID p3.x'); has13 = true; }
          else if (code === 23) y13 = parseNum(value, 'SOLID p3.y');
        }
        const p0: DxfXY = [x10, y10];
        const p1: DxfXY = [x11, y11];
        const p2: DxfXY = [x12, y12];
        const p3: DxfXY = has13 ? [x13, y13] : p2;
        const isTriangle = Math.hypot(p2[0] - p3[0], p2[1] - p3[1]) <= 1e-12;
        // Reverse DXF's bowtie corner order [0, 1, 3, 2] back to boundary order.
        const points: DxfXY[] = isTriangle ? [p0, p1, p2] : [p0, p1, p3, p2];
        parsed = withBase(common, { type: 'solid' as const, points });
        break;
      }
      case 'HATCH': {
        parsed = parseHatchEntity(pairs, entStart, entEnd, common);
        break;
      }
      case 'INSERT': {
        let block = '';
        let x10 = 0; let y10 = 0;
        let sx = 1; let sy = 1;
        let rotation = 0;
        for (let k = entStart; k < entEnd; k++) {
          const { code, value } = pairs[k];
          if (code === 2) block = value.trim();
          else if (code === 10) x10 = parseNum(value, 'INSERT x');
          else if (code === 20) y10 = parseNum(value, 'INSERT y');
          else if (code === 41) sx = parseNum(value, 'INSERT scale X');
          else if (code === 42) sy = parseNum(value, 'INSERT scale Y');
          else if (code === 50) rotation = parseNum(value, 'INSERT rotation');
        }
        if (!block) throw dxfImportError('BAD_ENTITY', 'INSERT is missing block name (group code 2)');
        const effSx = sx === 0 ? 1 : sx;
        const effSy = sy === 0 ? 1 : sy;
        // Uniform reflections (|sx| == |sy| with opposite signs, e.g. X-mirror -1,1 or Y-mirror 1,-1)
        // are exact isometric transforms; only warn on genuinely anisotropic |sx| != |sy| (#4369).
        if (Math.abs(Math.abs(effSx) - Math.abs(effSy)) > 1e-6 * Math.max(1, Math.abs(effSx), Math.abs(effSy))) {
          ctx.warnings.push({
            code: 'NON_UNIFORM_INSERT_SCALE',
            entityType: 'INSERT',
            detail: `block ${JSON.stringify(block)} has non-uniform scale (${effSx}, ${effSy})`,
          });
        }
        parsed = withBase(common, {
          type: 'insert' as const,
          block,
          at: [x10, y10] as DxfXY,
          ...(effSx !== 1 ? { scale: effSx } : {}),
          ...(effSy !== effSx ? { scaleY: effSy } : {}),
          ...(rotation !== 0 ? { rotation: normDeg(rotation) } : {}),
        });
        break;
      }
      case 'DIMENSION': {
        parsed = parseDimensionEntity(pairs, entStart, entEnd, common, ctx.allBlocks);
        break;
      }
      default: {
        if (ctx.strict) {
          throw dxfImportError('UNSUPPORTED', `unsupported DXF entity type ${JSON.stringify(entityType)}`);
        }
        ctx.skippedEntities[entityType] = (ctx.skippedEntities[entityType] ?? 0) + 1;
        ctx.warnings.push({
          code: 'SKIPPED_ENTITY',
          entityType,
          detail: `skipped unsupported DXF entity ${entityType}`,
        });
        break;
      }
    }

    if (parsed !== null) {
      ctx.totalEntities++;
      if (ctx.totalEntities > ctx.maxEntities) {
        throw dxfImportError('BUDGET', `DXF exceeds maxEntities limit (${ctx.maxEntities})`, {
          diagnosticCode: 'DXF_BUDGET_EXCEEDED',
          measured: ctx.totalEntities,
          limit: ctx.maxEntities,
          unit: 'count',
          recoveryHint: 'Reduce DXF entity count or pass a higher maxEntities budget option.',
          context: { howToRaise: `Pass { maxEntities: ${ctx.totalEntities} } in DxfImportOptions.` },
        });
      }
      counts[entityType] = (counts[entityType] ?? 0) + 1;
      entities.push(parsed);
    }
  }
  return entities;
}

function parseBlocksSection(
  pairs: readonly DxfPair[],
  start: number,
  end: number,
  ctx: EntityParseContext,
  blockCounts: Record<string, Record<string, number>>,
): DxfBlock[] {
  const userBlocks: DxfBlock[] = [];
  let i = start;
  while (i < end) {
    if (pairs[i].code !== 0 || pairs[i].value.trim().toUpperCase() !== 'BLOCK') {
      i++;
      continue;
    }
    i++;
    let name = '';
    let bx = 0; let by = 0;
    while (i < end && pairs[i].code !== 0) {
      const { code, value } = pairs[i];
      if (code === 2) name = value.trim();
      else if (code === 10) bx = parseNum(value, 'BLOCK base X');
      else if (code === 20) by = parseNum(value, 'BLOCK base Y');
      i++;
    }
    const bodyStart = i;
    while (i < end && !(pairs[i].code === 0 && pairs[i].value.trim().toUpperCase() === 'ENDBLK')) i++;
    const bodyEnd = i;
    if (i < end) {
      i++;
      while (i < end && pairs[i].code !== 0) i++;
    }
    const counts: Record<string, number> = {};
    const entities = parseEntityStream(pairs, bodyStart, bodyEnd, ctx, counts);
    if (name) {
      ctx.allBlocks.set(name, entities);
      const upper = name.toUpperCase();
      const isSpaceBlock = upper === '*MODEL_SPACE' || upper === '*PAPER_SPACE' || upper.startsWith('*PAPER_SPACE');
      if (!isSpaceBlock) {
        blockCounts[name] = counts;
        if (!name.startsWith('*')) {
          const base: DxfXY | undefined = bx !== 0 || by !== 0 ? [bx, by] : undefined;
          userBlocks.push(base ? { name, base, entities } : { name, entities });
        }
      }
    }
  }
  return userBlocks;
}

function checkBlockCycles(blocks: readonly DxfBlock[]): void {
  const byName = new Map<string, DxfBlock>();
  for (const b of blocks) byName.set(b.name, b);
  const state = new Map<string, 1 | 2>();
  const stack: Array<{ name: string; entities: readonly DxfEntity[]; index: number }> = [];

  for (const startBlock of blocks) {
    if (state.get(startBlock.name) === 2) continue;
    state.set(startBlock.name, 1);
    stack.push({ name: startBlock.name, entities: startBlock.entities, index: 0 });

    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      let pushedChild = false;
      while (frame.index < frame.entities.length) {
        const e = frame.entities[frame.index++];
        if (e.type !== 'insert') continue;
        const target = byName.get(e.block);
        if (!target) continue;
        const s = state.get(e.block);
        if (s === 1) {
          throw dxfImportError('BLOCK_CYCLE', `block ${JSON.stringify(e.block)} inserts itself directly or indirectly`);
        }
        if (s === 2) continue;
        state.set(e.block, 1);
        stack.push({ name: e.block, entities: target.entities, index: 0 });
        pushedChild = true;
        break;
      }
      if (!pushedChild) {
        state.set(frame.name, 2);
        stack.pop();
      }
    }
  }
}

/**
 * Parses an ASCII DXF file (R12 `AC1009` and DXF 2000+ `AC1015`..`AC1032`) into a `DxfDocument`,
 * structured import report, and non-fatal warnings.
 */
export function parseDxf(input: string | Uint8Array, options: DxfImportOptions = {}): DxfImportResult {
  const maxBytes = options.maxBytes ?? 64 * 1024 * 1024;
  if (!Number.isInteger(maxBytes) || maxBytes < 1) {
    throw dxfImportError('BUDGET', `maxBytes must be a positive integer, got ${maxBytes}`, {
      diagnosticCode: 'DXF_BUDGET_EXCEEDED',
      limit: 1,
      unit: 'count',
      recoveryHint: 'Pass a positive integer maxBytes budget option.',
      context: { howToRaise: 'Pass { maxBytes: <bytes> } in DxfImportOptions.' },
    });
  }
  const inputBytes = typeof input === 'string' ? input.length : input.byteLength;
  if (inputBytes > maxBytes) {
    throw dxfImportError('BUDGET', `DXF input size ${inputBytes} bytes exceeds limit ${maxBytes} bytes`, {
      diagnosticCode: 'DXF_BUDGET_EXCEEDED',
      measured: inputBytes,
      limit: maxBytes,
      unit: 'count',
      recoveryHint: `Reduce DXF input size or raise maxBytes above ${inputBytes}.`,
      context: { howToRaise: `Pass { maxBytes: ${inputBytes} } in DxfImportOptions.` },
    });
  }
  const maxPairs = options.maxPairs ?? DEFAULT_MAX_PAIRS;
  const maxEntities = options.maxEntities ?? DEFAULT_MAX_ENTITIES;
  if (!Number.isInteger(maxPairs) || maxPairs < 1) {
    throw dxfImportError('BUDGET', `maxPairs must be a positive integer, got ${maxPairs}`, {
      diagnosticCode: 'DXF_BUDGET_EXCEEDED',
      ...(typeof maxPairs === 'number' && Number.isFinite(maxPairs) ? { measured: maxPairs } : {}),
      limit: 1,
      unit: 'count',
      recoveryHint: 'Pass a positive integer maxPairs budget option.',
    });
  }
  if (!Number.isInteger(maxEntities) || maxEntities < 1) {
    throw dxfImportError('BUDGET', `maxEntities must be a positive integer, got ${maxEntities}`, {
      diagnosticCode: 'DXF_BUDGET_EXCEEDED',
      ...(typeof maxEntities === 'number' && Number.isFinite(maxEntities) ? { measured: maxEntities } : {}),
      limit: 1,
      unit: 'count',
      recoveryHint: 'Pass a positive integer maxEntities budget option.',
    });
  }

  const { text, encoding } = decodeInput(input);
  const pairs = tokenizePairs(text, maxPairs);

  // Locate top-level SECTION ... ENDSEC spans.
  const sections = new Map<string, { start: number; end: number }>();
  let i = 0;
  while (i < pairs.length) {
    if (pairs[i].code === 0 && pairs[i].value.trim().toUpperCase() === 'SECTION') {
      i++;
      if (i >= pairs.length || pairs[i].code !== 2) {
        throw dxfImportError('INVALID_FORMAT', 'SECTION header is missing section name (group code 2)');
      }
      const secName = pairs[i].value.trim().toUpperCase();
      i++;
      const secStart = i;
      while (i < pairs.length && !(pairs[i].code === 0 && pairs[i].value.trim().toUpperCase() === 'ENDSEC')) i++;
      if (i >= pairs.length) {
        throw dxfImportError('TRUNCATED_DATA', `SECTION ${secName} is missing ENDSEC`);
      }
      sections.set(secName, { start: secStart, end: i });
      i++;
    } else {
      i++;
    }
  }
  if (sections.size === 0) {
    throw dxfImportError('INVALID_FORMAT', 'DXF input contains no SECTION blocks');
  }

  const headerSpan = sections.get('HEADER');
  const header: ParsedHeader = headerSpan
    ? parseHeaderSection(pairs, headerSpan.start, headerSpan.end)
    : { acadVersion: null, codePage: null, insunits: null, measurement: null, extMin: null, extMax: null };

  const tablesSpan = sections.get('TABLES');
  const tables: ParsedTables = tablesSpan
    ? parseTablesSection(pairs, tablesSpan.start, tablesSpan.end)
    : { layers: [], linetypes: [], styles: [] };

  const warnings: DxfImportWarning[] = [];
  const skippedEntities: Record<string, number> = {};
  const ctx: EntityParseContext = {
    strict: options.strict ?? false,
    includePaperSpace: options.includePaperSpace ?? false,
    maxEntities,
    totalEntities: 0,
    warnings,
    skippedEntities,
    allBlocks: new Map(),
  };

  const blockCounts: Record<string, Record<string, number>> = {};
  const blocksSpan = sections.get('BLOCKS');
  const userBlocks = blocksSpan ? parseBlocksSection(pairs, blocksSpan.start, blocksSpan.end, ctx, blockCounts) : [];
  checkBlockCycles(userBlocks);

  const modelSpaceCounts: Record<string, number> = {};
  const entitiesSpan = sections.get('ENTITIES');
  const entities = entitiesSpan ? parseEntityStream(pairs, entitiesSpan.start, entitiesSpan.end, ctx, modelSpaceCounts) : [];

  // Ensure every layer referenced by entities exists in `document.layers` so `writeDxf(result.document)` never rejects.
  const knownLayers = new Set<string>(['0', ...tables.layers.map(l => l.name.toUpperCase())]);
  const registerEntityLayers = (list: readonly DxfEntity[]) => {
    for (const e of list) {
      if (e.layer && !knownLayers.has(e.layer.toUpperCase())) {
        knownLayers.add(e.layer.toUpperCase());
        tables.layers.push({ name: e.layer });
      }
      if (e.type === 'dimension') registerEntityLayers(e.block);
    }
  };
  for (const b of userBlocks) registerEntityLayers(b.entities);
  registerEntityLayers(entities);

  const mappedUnits: DxfUnits =
    header.insunits !== null && header.insunits in INSUNITS_TO_NAME
      ? INSUNITS_TO_NAME[header.insunits]
      : (options.defaultUnits ?? 'unitless');

  const document: DxfDocument = {
    units: mappedUnits,
    ...(tables.dimensionStyle ? { dimensionStyle: tables.dimensionStyle } : {}),
    ...(tables.layers.length > 0 ? { layers: tables.layers } : {}),
    ...(tables.linetypes.length > 0 ? { linetypes: tables.linetypes } : {}),
    ...(tables.styles.length > 0 ? { styles: tables.styles } : {}),
    ...(userBlocks.length > 0 ? { blocks: userBlocks } : {}),
    entities,
  };

  const extents = header.extMin && header.extMax ? { min: header.extMin, max: header.extMax } : null;
  const report: DxfImportReport = {
    contract: DXF_IMPORTER_VERSION,
    acadVersion: header.acadVersion,
    codePage: header.codePage,
    encoding,
    insunits: header.insunits,
    units: mappedUnits,
    measurement: header.measurement,
    pairCount: pairs.length,
    modelSpace: modelSpaceCounts,
    blocks: blockCounts,
    skippedEntities,
    extents,
  };

  return { document, report, warnings };
}

// ---------------------------------------------------------------------------------------------------------
// 2D Sketch conversion, exact NURBS ellipse conversion, loop chaining & outer/hole classification

type Xf2 = readonly [number, number, number, number, number, number];

function applyXf(t: Xf2, p: DxfXY): [number, number] {
  return [t[0] * p[0] + t[1] * p[1] + t[4], t[2] * p[0] + t[3] * p[1] + t[5]];
}

function applyXfVec(t: Xf2, v: DxfXY): [number, number] {
  return [t[0] * v[0] + t[1] * v[1], t[2] * v[0] + t[3] * v[1]];
}

function composeInsertXf(parent: Xf2, at: DxfXY, scaleX: number, scaleY: number, rotationDeg: number, base: DxfXY): Xf2 {
  const r = rotationDeg * DEG_TO_RAD;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const a = scaleX * cos;
  const b = -scaleY * sin;
  const cc = scaleX * sin;
  const d = scaleY * cos;
  const ex = at[0] - (a * base[0] + b * base[1]);
  const fy = at[1] - (cc * base[0] + d * base[1]);
  return [
    parent[0] * a + parent[1] * cc,
    parent[0] * b + parent[1] * d,
    parent[2] * a + parent[3] * cc,
    parent[2] * b + parent[3] * d,
    parent[0] * ex + parent[1] * fy + parent[4],
    parent[2] * ex + parent[3] * fy + parent[5],
  ];
}

function dist2(a: DxfXY, b: DxfXY): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function ellipseSpanRad(start: number, end: number): number {
  const d = end - start;
  if (Math.abs(Math.abs(d) - TWO_PI) <= 1e-12 * TWO_PI) return TWO_PI;
  const span = ((d % TWO_PI) + TWO_PI) % TWO_PI;
  return span > 0 ? span : TWO_PI;
}

/** Evaluates a conic parameterized by conjugate semi-diameters: C + U cos(t) + V sin(t). */
function evalConic(center: DxfXY, u: DxfXY, v: DxfXY, t: number): [number, number] {
  const ct = Math.cos(t);
  const st = Math.sin(t);
  return [center[0] + u[0] * ct + v[0] * st, center[1] + u[1] * ct + v[1] * st];
}

/** Checks whether conjugate semi-diameters (U, V) define a circle (conformal/isometric image). */
function isConformalConic(u: DxfXY, v: DxfXY): { conformal: boolean; radius: number; cross: number; maxR: number } {
  const ru = Math.hypot(u[0], u[1]);
  const rv = Math.hypot(v[0], v[1]);
  const maxR = Math.max(ru, rv);
  const dot = u[0] * v[0] + u[1] * v[1];
  const cross = u[0] * v[1] - u[1] * v[0];
  const conformal =
    ru > 1e-12 &&
    rv > 1e-12 &&
    Math.abs(ru - rv) <= 1e-9 * Math.max(1, maxR) &&
    Math.abs(dot) <= 1e-9 * ru * rv;
  return { conformal, radius: (ru + rv) / 2, cross, maxR };
}

/**
 * Converts a 2D conic arc P(t) = C + U cos(t) + V sin(t) over [start, start + span]
 * into exact rational quadratic NURBS segments (each |pieceSpan| <= 90°).
 * Affine-invariant and exact to machine precision for arbitrary anisotropic/sheared/mirrored transforms.
 */
function conicToNurbsSegments(
  center: DxfXY,
  u: DxfXY,
  v: DxfXY,
  start: number,
  span: number,
): DxfSketchSegment[] {
  const absSpan = Math.abs(span);
  const pieces = Math.max(1, Math.ceil(absSpan / (Math.PI / 2) - 1e-12));
  const segs: DxfSketchSegment[] = [];
  for (let k = 0; k < pieces; k++) {
    const t0 = start + (span * k) / pieces;
    const t1 = k === pieces - 1 ? start + span : start + (span * (k + 1)) / pieces;
    const h = (t1 - t0) / 2;
    const tm = (t0 + t1) / 2;
    const cosH = Math.cos(h);
    const p0: [number, number] = evalConic(center, u, v, t0);
    const p2: [number, number] = evalConic(center, u, v, t1);
    const invCos = 1 / cosH;
    const cm = Math.cos(tm) * invCos;
    const sm = Math.sin(tm) * invCos;
    const p1: [number, number] = [
      center[0] + u[0] * cm + v[0] * sm,
      center[1] + u[1] * cm + v[1] * sm,
    ];
    segs.push({
      kind: 'nurbs',
      start: p0,
      end: p2,
      degree: 2,
      knots: QUADRATIC_BEZIER_KNOTS,
      controlPoints: [p0, p1, p2],
      weights: [1, cosH, 1],
    });
  }
  return segs;
}

function conicToPolylineSegments(
  center: DxfXY,
  u: DxfXY,
  v: DxfXY,
  start: number,
  span: number,
  chordTol: number,
): DxfSketchSegment[] {
  const absSpan = Math.abs(span);
  const maxR = Math.max(Math.hypot(u[0], u[1]), Math.hypot(v[0], v[1]));
  const dTheta = maxR > chordTol ? 2 * Math.acos(Math.max(-1, 1 - chordTol / maxR)) : Math.PI / 4;
  const count = Math.max(8, Math.min(2048, Math.ceil(absSpan / Math.max(1e-3, dTheta))));
  const segs: DxfSketchSegment[] = [];
  let prev = evalConic(center, u, v, start);
  for (let k = 1; k <= count; k++) {
    const t = k === count ? start + span : start + (span * k) / count;
    const next = evalConic(center, u, v, t);
    if (dist2(prev, next) > 1e-12) {
      segs.push({ kind: 'line', start: prev, end: next });
      prev = next;
    }
  }
  return segs;
}

function snapSegmentEndpoints(segs: DxfSketchSegment[], p0: DxfXY, p1: DxfXY): DxfSketchSegment[] {
  if (segs.length === 0) return segs;
  const out = [...segs];
  const first = out[0];
  if (first.kind === 'nurbs') {
    const cp = [...first.controlPoints];
    cp[0] = p0;
    out[0] = { ...first, start: p0, controlPoints: cp };
  } else if (first.kind === 'line') {
    out[0] = { ...first, start: p0 };
  }
  const last = out[out.length - 1];
  if (last.kind === 'nurbs') {
    const cp = [...last.controlPoints];
    cp[cp.length - 1] = p1;
    out[out.length - 1] = { ...last, end: p1, controlPoints: cp };
  } else if (last.kind === 'line') {
    out[out.length - 1] = { ...last, end: p1 };
  }
  return out;
}

function bulgeToSegment(p0: DxfXY, p1: DxfXY, bulge: number, warnings?: DxfImportWarning[]): DxfSketchSegment | null {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const chord = Math.hypot(dx, dy);
  if (!(chord > 1e-12)) return null;
  if (!Number.isFinite(bulge)) {
    warnings?.push({ code: 'DEGENERATE_ARC', entityType: 'LWPOLYLINE', detail: `Skipped LWPOLYLINE arc segment with non-finite bulge (${bulge}).` });
    return null;
  }
  if (Math.abs(bulge) <= 1e-12) {
    return { kind: 'line', start: p0, end: p1 };
  }
  // Overflow-safe cot(theta/2) = (1/b - b) / 2 avoids b*b overflow for |b| >= 1e155 (#4312).
  const cotHalf = (1 / bulge - bulge) / 2;
  const mx = (p0[0] + p1[0]) / 2;
  const my = (p0[1] + p1[1]) / 2;
  const cx = mx - (dy / 2) * cotHalf;
  const cy = my + (dx / 2) * cotHalf;
  const radius = Math.hypot(p0[0] - cx, p0[1] - cy);
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(radius) || !(radius > 1e-12) || radius > 1e12) {
    warnings?.push({ code: 'DEGENERATE_ARC', entityType: 'LWPOLYLINE', detail: `LWPOLYLINE bulge (${bulge}) produces an out-of-range or non-finite arc radius; skipped.` });
    return null;
  }
  return {
    kind: 'arc',
    start: p0,
    end: p1,
    center: [cx, cy],
    direction: bulge > 0 ? 'ccw' : 'cw',
  };
}

function normalizeKnots01(knots: readonly number[]): number[] {
  const u0 = knots[0];
  const u1 = knots[knots.length - 1];
  const span = u1 - u0;
  if (!(span > 0)) return knots.map(() => 0);
  return knots.map(u => (u - u0) / span);
}

/** Evaluates a 2D B-spline (rational if `weights` provided) at parameter `u` via De Boor's algorithm. */
function evalNurbs2(
  degree: number,
  knots: readonly number[],
  controlPoints: readonly DxfXY[],
  weights: readonly number[] | undefined,
  u: number,
): [number, number] {
  const n = controlPoints.length;
  const uMin = knots[degree];
  const uMax = knots[n];
  const uc = Math.max(uMin, Math.min(uMax, u));
  let span = degree;
  while (span < n - 1 && uc >= knots[span + 1]) span++;
  const dx = new Array<number>(degree + 1);
  const dy = new Array<number>(degree + 1);
  const dw = new Array<number>(degree + 1);
  for (let j = 0; j <= degree; j++) {
    const idx = span - degree + j;
    const w = weights ? weights[idx] : 1;
    dx[j] = controlPoints[idx][0] * w;
    dy[j] = controlPoints[idx][1] * w;
    dw[j] = w;
  }
  for (let r = 1; r <= degree; r++) {
    for (let j = degree; j >= r; j--) {
      const i = span - degree + j;
      const denom = knots[i + degree + 1 - r] - knots[i];
      const alpha = denom === 0 ? 0 : (uc - knots[i]) / denom;
      dx[j] = (1 - alpha) * dx[j - 1] + alpha * dx[j];
      dy[j] = (1 - alpha) * dy[j - 1] + alpha * dy[j];
      dw[j] = (1 - alpha) * dw[j - 1] + alpha * dw[j];
    }
  }
  const w = dw[degree] || 1;
  return [dx[degree] / w, dy[degree] / w];
}

/** Splits a clamped B-spline at interior parameter `uSplit` by exact Boehm knot insertion. */
function splitNurbsAt(
  degree: number,
  knots: readonly number[],
  controlPoints: readonly DxfXY[],
  weights: readonly number[] | undefined,
  uSplit: number,
): readonly [DxfSketchSegment, DxfSketchSegment] {
  let U = [...knots];
  let P: [number, number, number][] = controlPoints.map((pt, i) => {
    const w = weights ? weights[i] : 1;
    return [pt[0] * w, pt[1] * w, w];
  });
  let mult = 0;
  for (const k of U) if (Math.abs(k - uSplit) <= 1e-12) mult++;
  const insertions = Math.max(0, degree - mult);
  for (let ins = 0; ins < insertions; ins++) {
    let span = degree;
    while (span < P.length - 1 && uSplit >= U[span + 1]) span++;
    const nextP: [number, number, number][] = new Array(P.length + 1);
    for (let i = 0; i <= span - degree; i++) nextP[i] = P[i];
    for (let i = span - degree + 1; i <= span; i++) {
      const denom = U[i + degree] - U[i];
      const a = denom === 0 ? 0 : (uSplit - U[i]) / denom;
      nextP[i] = [
        (1 - a) * P[i - 1][0] + a * P[i][0],
        (1 - a) * P[i - 1][1] + a * P[i][1],
        (1 - a) * P[i - 1][2] + a * P[i][2],
      ];
    }
    for (let i = span; i < P.length; i++) nextP[i + 1] = P[i];
    const nextU = [...U.slice(0, span + 1), uSplit, ...U.slice(span + 1)];
    P = nextP;
    U = nextU;
  }
  let firstSplit = degree;
  while (firstSplit < U.length - 1 && U[firstSplit] < uSplit - 1e-12) firstSplit++;
  // With uSplit at multiplicity `degree` starting at `firstSplit`, P[firstSplit - 1] is the exact split point C(uSplit).
  const leftP = P.slice(0, firstSplit);
  const rightP = P.slice(firstSplit - 1);
  const leftKnots = normalizeKnots01([...U.slice(0, firstSplit + degree), uSplit]);
  const rightKnots = normalizeKnots01([uSplit, ...U.slice(firstSplit)]);

  const makeSeg = (pts: readonly [number, number, number][], ks: readonly number[]): DxfSketchSegment => {
    const ctrl: DxfXY[] = pts.map(q => [q[0] / q[2], q[1] / q[2]]);
    const ws = weights ? pts.map(q => q[2]) : undefined;
    return {
      kind: 'nurbs',
      start: ctrl[0],
      end: ctrl[ctrl.length - 1],
      degree,
      knots: ks,
      controlPoints: ctrl,
      ...(ws ? { weights: ws } : {}),
    };
  };
  return [makeSeg(leftP, leftKnots), makeSeg(rightP, rightKnots)];
}

function reverseSegment(seg: DxfSketchSegment): DxfSketchSegment {
  if (seg.kind === 'line') {
    return { kind: 'line', start: seg.end, end: seg.start };
  }
  if (seg.kind === 'arc') {
    return {
      kind: 'arc',
      start: seg.end,
      end: seg.start,
      center: seg.center,
      direction: seg.direction === 'ccw' ? 'cw' : 'ccw',
    };
  }
  const uMin = seg.knots[0];
  const uMax = seg.knots[seg.knots.length - 1];
  const knots = [...seg.knots].reverse().map(u => uMin + uMax - u);
  const controlPoints = [...seg.controlPoints].reverse();
  const weights = seg.weights ? [...seg.weights].reverse() : undefined;
  return {
    kind: 'nurbs',
    start: seg.end,
    end: seg.start,
    degree: seg.degree,
    knots,
    controlPoints,
    ...(weights ? { weights } : {}),
  };
}

function reverseLoopSegments(segs: readonly DxfSketchSegment[]): DxfSketchSegment[] {
  const out: DxfSketchSegment[] = [];
  for (let i = segs.length - 1; i >= 0; i--) out.push(reverseSegment(segs[i]));
  return out;
}

function sampleSegmentPoints(seg: DxfSketchSegment, samplesPerCurve = 24): [number, number][] {
  if (seg.kind === 'line') return [[seg.start[0], seg.start[1]], [seg.end[0], seg.end[1]]];
  if (seg.kind === 'arc') {
    const cx = seg.center[0];
    const cy = seg.center[1];
    const r = Math.hypot(seg.start[0] - cx, seg.start[1] - cy);
    const a0 = Math.atan2(seg.start[1] - cy, seg.start[0] - cx);
    const a1 = Math.atan2(seg.end[1] - cy, seg.end[0] - cx);
    let sweep = seg.direction === 'ccw' ? a1 - a0 : a0 - a1;
    while (sweep <= 1e-12) sweep += TWO_PI;
    if (sweep > TWO_PI + 1e-9) sweep -= TWO_PI;
    const signedSweep = seg.direction === 'ccw' ? sweep : -sweep;
    const steps = Math.max(4, Math.ceil((Math.abs(sweep) / (Math.PI / 2)) * 8));
    const pts: [number, number][] = [];
    for (let k = 0; k <= steps; k++) {
      const a = a0 + (signedSweep * k) / steps;
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
    return pts;
  }
  const u0 = seg.knots[seg.degree];
  const u1 = seg.knots[seg.controlPoints.length];
  const pts: [number, number][] = [];
  for (let k = 0; k <= samplesPerCurve; k++) {
    pts.push(evalNurbs2(seg.degree, seg.knots, seg.controlPoints, seg.weights, u0 + ((u1 - u0) * k) / samplesPerCurve));
  }
  return pts;
}

function polygonSignedArea(poly: readonly [number, number][]): number {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum / 2;
}

function pointInPolygon(pt: readonly [number, number], poly: readonly [number, number][]): boolean {
  let inside = false;
  const px = pt[0];
  const py = pt[1];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0]; const yi = poly[i][1];
    const xj = poly[j][0]; const yj = poly[j][1];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function computeSegmentsPolygonAndBounds(segs: readonly DxfSketchSegment[]): { poly: [number, number][]; bounds: DxfSketchBounds } {
  const poly: [number, number][] = [];
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const s of segs) {
    const pts = sampleSegmentPoints(s);
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k];
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
      if (k < pts.length - 1) poly.push(p);
    }
  }
  if (!(maxX >= minX)) {
    return { poly, bounds: { min: [0, 0], max: [0, 0] } };
  }
  return { poly, bounds: { min: [minX, minY], max: [maxX, maxY] } };
}

interface OpenItem {
  segment: DxfSketchSegment;
  layer: string;
}

interface RawLoop {
  segments: DxfSketchSegment[];
  layers: string[];
}

function snapClosedLoop(segs: DxfSketchSegment[]): DxfSketchSegment[] {
  if (segs.length === 0) return segs;
  const out = [...segs];
  const firstStart = out[0].start;
  const last = out[out.length - 1];
  if (last.kind === 'line') {
    out[out.length - 1] = { kind: 'line', start: last.start, end: firstStart };
  } else if (last.kind === 'arc') {
    out[out.length - 1] = { kind: 'arc', start: last.start, end: firstStart, center: last.center, direction: last.direction };
  } else {
    const ctrl = [...last.controlPoints];
    ctrl[ctrl.length - 1] = firstStart;
    out[out.length - 1] = { ...last, end: firstStart, controlPoints: ctrl };
  }
  return out;
}

function chainOpenItems(items: readonly OpenItem[], tol: number): { loops: RawLoop[]; openPaths: DxfSketchPath[] } {
  const used = new Uint8Array(items.length);
  const loops: RawLoop[] = [];
  const openPaths: DxfSketchPath[] = [];

  for (let seed = 0; seed < items.length; seed++) {
    if (used[seed]) continue;
    used[seed] = 1;
    const chain: DxfSketchSegment[] = [items[seed].segment];
    const layerSet = new Set<string>([items[seed].layer]);

    // Grow forward from chain tail.
    let grew = true;
    while (grew) {
      grew = false;
      const tail = chain[chain.length - 1].end;
      if (chain.length >= 2 && dist2(tail, chain[0].start) <= tol) break;
      let bestIdx = -1;
      let bestFlip = false;
      let bestDist = tol;
      for (let j = 0; j < items.length; j++) {
        if (used[j]) continue;
        const dStart = dist2(tail, items[j].segment.start);
        if (dStart <= bestDist) { bestDist = dStart; bestIdx = j; bestFlip = false; }
        const dEnd = dist2(tail, items[j].segment.end);
        if (dEnd < bestDist) { bestDist = dEnd; bestIdx = j; bestFlip = true; }
      }
      if (bestIdx >= 0) {
        used[bestIdx] = 1;
        layerSet.add(items[bestIdx].layer);
        chain.push(bestFlip ? reverseSegment(items[bestIdx].segment) : items[bestIdx].segment);
        grew = true;
      }
    }

    // Grow backward from chain head if not yet closed.
    let grewBack = true;
    while (grewBack && dist2(chain[chain.length - 1].end, chain[0].start) > tol) {
      grewBack = false;
      const head = chain[0].start;
      let bestIdx = -1;
      let bestFlip = false;
      let bestDist = tol;
      for (let j = 0; j < items.length; j++) {
        if (used[j]) continue;
        const dEnd = dist2(head, items[j].segment.end);
        if (dEnd <= bestDist) { bestDist = dEnd; bestIdx = j; bestFlip = false; }
        const dStart = dist2(head, items[j].segment.start);
        if (dStart < bestDist) { bestDist = dStart; bestIdx = j; bestFlip = true; }
      }
      if (bestIdx >= 0) {
        used[bestIdx] = 1;
        layerSet.add(items[bestIdx].layer);
        chain.unshift(bestFlip ? reverseSegment(items[bestIdx].segment) : items[bestIdx].segment);
        grewBack = true;
      }
    }

    const layers = [...layerSet];
    const isClosed = chain.length >= 2 && dist2(chain[chain.length - 1].end, chain[0].start) <= tol;
    if (isClosed) {
      loops.push({ segments: snapClosedLoop(chain), layers });
    } else {
      const { bounds } = computeSegmentsPolygonAndBounds(chain);
      openPaths.push({ segments: chain, layers, bounds });
    }
  }
  return { loops, openPaths };
}

function classifyLoops(rawLoops: readonly RawLoop[]): { loops: DxfSketchLoop[]; profiles: DxfSketchProfile[] } {
  const analyzed = rawLoops.map(rl => {
    const { poly, bounds } = computeSegmentsPolygonAndBounds(rl.segments);
    const signedArea = polygonSignedArea(poly);
    const area = Math.abs(signedArea);
    const probe: [number, number] = poly[0] ?? [0, 0];
    return { raw: rl, poly, bounds, signedArea, area, probe };
  });

  // Compute immediate enclosing parent (smallest-area loop strictly containing this loop's probe point).
  const parentOf = new Array<number | null>(analyzed.length).fill(null);
  for (let i = 0; i < analyzed.length; i++) {
    let bestParent: number | null = null;
    let bestArea = Infinity;
    for (let j = 0; j < analyzed.length; j++) {
      if (i === j || analyzed[j].area <= analyzed[i].area + 1e-9) continue;
      const b = analyzed[j].bounds;
      const p = analyzed[i].probe;
      if (p[0] < b.min[0] || p[0] > b.max[0] || p[1] < b.min[1] || p[1] > b.max[1]) continue;
      if (pointInPolygon(p, analyzed[j].poly) && analyzed[j].area < bestArea) {
        bestArea = analyzed[j].area;
        bestParent = j;
      }
    }
    parentOf[i] = bestParent;
  }

  const depthOf = (idx: number): number => {
    let d = 0;
    let cur = parentOf[idx];
    while (cur !== null && d <= analyzed.length) {
      d++;
      cur = parentOf[cur];
    }
    return d;
  };

  const loops: DxfSketchLoop[] = analyzed.map((item, idx) => {
    const depth = depthOf(idx);
    const role: 'outer' | 'hole' = depth % 2 === 0 ? 'outer' : 'hole';
    const wantCCW = role === 'outer';
    const isCCW = item.signedArea >= 0;
    const segments = wantCCW === isCCW ? item.raw.segments : reverseLoopSegments(item.raw.segments);
    const signedArea = wantCCW ? item.area : -item.area;
    return {
      segments,
      signedArea,
      area: item.area,
      orientation: wantCCW ? 'ccw' : 'cw',
      role,
      parentLoopIndex: parentOf[idx],
      layers: item.raw.layers,
      bounds: item.bounds,
    };
  });

  const profiles: DxfSketchProfile[] = [];
  for (let i = 0; i < loops.length; i++) {
    if (loops[i].role !== 'outer') continue;
    const holes: (readonly DxfSketchSegment[])[] = [];
    let holeArea = 0;
    const layerSet = new Set<string>(loops[i].layers);
    for (let j = 0; j < loops.length; j++) {
      if (loops[j].role === 'hole' && loops[j].parentLoopIndex === i) {
        holes.push(loops[j].segments);
        holeArea += loops[j].area;
        for (const l of loops[j].layers) layerSet.add(l);
      }
    }
    profiles.push({
      outer: loops[i].segments,
      holes,
      netArea: Math.max(0, loops[i].area - holeArea),
      bounds: loops[i].bounds,
      layers: [...layerSet],
    });
  }

  return { loops, profiles };
}

function isDxfImportResult(x: unknown): x is DxfImportResult {
  return typeof x === 'object' && x !== null && 'document' in x && 'report' in x;
}

/**
 * Converts a DXF file, `DxfImportResult`, or `DxfDocument` into 2D sketch curves (`line`, `circle`, `arc`,
 * `nurbs`), automatically chained closed loops, and outer/hole `DxfSketchProfile`s directly consumable by
 * `evaluateCadPart` (`sketch` `profile: 'loop'`).
 */
export function dxfToSketchCurves(
  source: string | Uint8Array | DxfDocument | DxfImportResult,
  options: DxfToSketchOptions = {},
): DxfSketchResult {
  let doc: DxfDocument;
  let report: DxfImportReport | null = null;
  const warnings: DxfImportWarning[] = [];

  if (typeof source === 'string' || source instanceof Uint8Array) {
    const parsed = parseDxf(source, options.importOptions);
    doc = parsed.document;
    report = parsed.report;
    for (const w of parsed.warnings) warnings.push(w);
  } else if (isDxfImportResult(source)) {
    doc = source.document;
    report = source.report;
    for (const w of source.warnings) warnings.push(w);
  } else {
    doc = source;
  }

  const targetUnits = options.targetUnits ?? 'mm';
  let scaleApplied = 1;
  let outputUnits: DxfUnits = doc.units;
  if (options.scale !== undefined) {
    if (!Number.isFinite(options.scale) || !(options.scale > 0)) {
      throw dxfImportError('NOT_FINITE', `scale must be a positive finite number, got ${options.scale}`);
    }
    scaleApplied = options.scale;
  } else if (targetUnits === 'mm') {
    if (report?.insunits !== null && report?.insunits !== undefined && report.insunits in EXTRA_INSUNITS_TO_MM) {
      scaleApplied = EXTRA_INSUNITS_TO_MM[report.insunits];
    } else {
      scaleApplied = UNIT_TO_MM[doc.units] ?? 1;
    }
    outputUnits = 'mm';
  }

  const layerFilter = options.layers ? new Set(options.layers.map(l => l.toUpperCase())) : null;
  const expandInserts = options.expandInserts ?? true;
  const maxInsertDepth = options.maxInsertDepth ?? DEFAULT_MAX_INSERT_DEPTH;
  const maxExpandedEntities = options.maxExpandedEntities ?? DEFAULT_MAX_EXPANDED_ENTITIES;
  if (!Number.isInteger(maxExpandedEntities) || maxExpandedEntities < 1) {
    throw dxfImportError('BUDGET', `maxExpandedEntities must be a positive integer, got ${maxExpandedEntities}`, {
      diagnosticCode: 'DXF_BUDGET_EXCEEDED',
    });
  }
  let expandedEntityVisits = 0;
  const includeHatchBoundaries = options.includeHatchBoundaries ?? false;
  const chainTolerance = options.chainTolerance ?? DEFAULT_CHAIN_TOLERANCE;
  const ellipseMode = options.ellipseMode ?? 'nurbs';
  const chordTolerance = options.chordTolerance ?? DEFAULT_CHORD_TOLERANCE;

  const blocksByName = new Map<string, DxfBlock>();
  for (const b of doc.blocks ?? []) blocksByName.set(b.name, b);

  const curves: DxfSketchCurve[] = [];
  const openItems: OpenItem[] = [];
  const closedLoops: RawLoop[] = [];

  const rootXf: Xf2 = scaleApplied === 1 ? IDENTITY_XF : [scaleApplied, 0, 0, scaleApplied, 0, 0];

  const pushSegmentCurves = (segs: readonly DxfSketchSegment[], layer: string, sourceType: string) => {
    for (const s of segs) {
      if (s.kind === 'nurbs') {
        curves.push({
          kind: 'nurbs',
          layer,
          sourceType,
          start: s.start,
          end: s.end,
          degree: s.degree,
          knots: s.knots,
          controlPoints: s.controlPoints,
          ...(s.weights ? { weights: s.weights } : {}),
          closed: false,
        });
      } else if (s.kind === 'line') {
        curves.push({ kind: 'line', layer, sourceType, start: s.start, end: s.end, closed: false });
      } else if (s.kind === 'arc') {
        const radius = dist2(s.start, s.center);
        const startAngle = normDeg(Math.atan2(s.start[1] - s.center[1], s.start[0] - s.center[0]) * RAD_TO_DEG);
        const endAngle = normDeg(Math.atan2(s.end[1] - s.center[1], s.end[0] - s.center[0]) * RAD_TO_DEG);
        curves.push({
          kind: 'arc',
          layer,
          sourceType,
          center: s.center,
          radius,
          start: s.start,
          end: s.end,
          startAngle,
          endAngle,
          direction: s.direction,
          closed: false,
        });
      }
    }
  };

  const emitConic = (
    center: DxfXY,
    u: DxfXY,
    v: DxfXY,
    startRad: number,
    spanRad: number,
    isClosed: boolean,
    layer: string,
    sourceType: string,
  ) => {
    const { conformal, radius, cross, maxR } = isConformalConic(u, v);
    if (!(maxR > 1e-12)) return;
    if (conformal) {
      if (isClosed) {
        curves.push({ kind: 'circle', layer, sourceType, center, radius, closed: true });
        const pRight: [number, number] = [center[0] + radius, center[1]];
        const pLeft: [number, number] = [center[0] - radius, center[1]];
        closedLoops.push({
          segments: [
            { kind: 'arc', start: pRight, end: pLeft, center, direction: 'ccw' },
            { kind: 'arc', start: pLeft, end: pRight, center, direction: 'ccw' },
          ],
          layers: [layer],
        });
        return;
      }
      const startPt = evalConic(center, u, v, startRad);
      const endPt = evalConic(center, u, v, startRad + spanRad);
      const direction: 'ccw' | 'cw' = cross * spanRad >= 0 ? 'ccw' : 'cw';
      const startAngle = normDeg(Math.atan2(startPt[1] - center[1], startPt[0] - center[0]) * RAD_TO_DEG);
      const endAngle = normDeg(Math.atan2(endPt[1] - center[1], endPt[0] - center[0]) * RAD_TO_DEG);
      curves.push({
        kind: 'arc',
        layer,
        sourceType,
        center,
        radius,
        start: startPt,
        end: endPt,
        startAngle,
        endAngle,
        direction,
        closed: false,
      });
      openItems.push({ segment: { kind: 'arc', start: startPt, end: endPt, center, direction }, layer });
      return;
    }
    const segs =
      ellipseMode === 'polyline'
        ? conicToPolylineSegments(center, u, v, startRad, spanRad, chordTolerance)
        : conicToNurbsSegments(center, u, v, startRad, spanRad);
    pushSegmentCurves(segs, layer, sourceType);
    if (isClosed && segs.length >= 2) {
      closedLoops.push({ segments: snapClosedLoop(segs), layers: [layer] });
    } else {
      for (const s of segs) openItems.push({ segment: s, layer });
    }
  };

  const emitPolyline = (
    points: readonly DxfXY[],
    bulges: readonly number[] | undefined,
    closed: boolean,
    layer: string,
    sourceType: string,
    xf: Xf2,
  ) => {
    const tPts = points.map(p => applyXf(xf, p));
    const segCount = closed ? tPts.length : tPts.length - 1;
    const segs: DxfSketchSegment[] = [];
    for (let i = 0; i < segCount; i++) {
      const lp0 = points[i];
      const lp1 = points[(i + 1) % points.length];
      const p0 = tPts[i];
      const p1 = tPts[(i + 1) % tPts.length];
      const rawBulge = bulges?.[i] ?? 0;
      if (!Number.isFinite(rawBulge)) {
        warnings.push({ code: 'DEGENERATE_ARC', entityType: 'LWPOLYLINE', detail: `Skipped LWPOLYLINE arc segment with non-finite bulge (${rawBulge}).` });
        continue;
      }
      if (Math.abs(rawBulge) <= 1e-12) {
        if (dist2(p0, p1) <= 1e-12) continue;
        const lineSeg: DxfSketchSegment = { kind: 'line', start: p0, end: p1 };
        segs.push(lineSeg);
        curves.push({ kind: 'line', layer, sourceType, start: p0, end: p1, closed: false });
        continue;
      }
      const localSeg = bulgeToSegment(lp0, lp1, rawBulge, warnings);
      if (!localSeg) continue;
      if (localSeg.kind === 'line') {
        if (dist2(p0, p1) <= 1e-12) continue;
        const lineSeg: DxfSketchSegment = { kind: 'line', start: p0, end: p1 };
        segs.push(lineSeg);
        curves.push({ kind: 'line', layer, sourceType, start: p0, end: p1, closed: false });
        continue;
      }
      if (localSeg.kind !== 'arc') continue;
      const localCenter = localSeg.center;
      const localR = Math.hypot(lp0[0] - localCenter[0], lp0[1] - localCenter[1]);
      const center = applyXf(xf, localCenter);
      const u = applyXfVec(xf, [localR, 0]);
      const v = applyXfVec(xf, [0, localR]);
      const { conformal, cross, maxR } = isConformalConic(u, v);
      if (!(maxR > 1e-12)) continue;
      if (conformal) {
        if (dist2(p0, p1) <= 1e-12) continue;
        const direction: 'ccw' | 'cw' = (cross >= 0 ? rawBulge : -rawBulge) > 0 ? 'ccw' : 'cw';
        const arcSeg: DxfSketchSegment = { kind: 'arc', start: p0, end: p1, center, direction };
        segs.push(arcSeg);
        pushSegmentCurves([arcSeg], layer, sourceType);
      } else {
        const startRad = Math.atan2(lp0[1] - localCenter[1], lp0[0] - localCenter[0]);
        const spanRad = 4 * Math.atan(rawBulge);
        const rawPieceSegs =
          ellipseMode === 'polyline'
            ? conicToPolylineSegments(center, u, v, startRad, spanRad, chordTolerance)
            : conicToNurbsSegments(center, u, v, startRad, spanRad);
        const pieceSegs = snapSegmentEndpoints(rawPieceSegs, p0, p1);
        for (const ps of pieceSegs) segs.push(ps);
        pushSegmentCurves(pieceSegs, layer, sourceType);
      }
    }
    if (segs.length === 0) return;
    if (closed && segs.length >= 2) {
      closedLoops.push({ segments: snapClosedLoop(segs), layers: [layer] });
    } else if (closed && segs.length === 1 && segs[0].kind === 'arc') {
      // Single closed bulged segment (rare); treat as open fallback.
      openItems.push({ segment: segs[0], layer });
    } else {
      for (const s of segs) openItems.push({ segment: s, layer });
    }
  };

  const visitEntity = (e: DxfEntity, xf: Xf2, inheritedLayer: string, depth: number, stack: Set<string>) => {
    expandedEntityVisits++;
    if (expandedEntityVisits > maxExpandedEntities) {
      throw dxfImportError('BUDGET', `DXF block expansion exceeded maxExpandedEntities (${maxExpandedEntities})`, {
        diagnosticCode: 'DXF_BUDGET_EXCEEDED',
        measured: expandedEntityVisits,
        limit: maxExpandedEntities,
        unit: 'count',
        recoveryHint: 'Flatten exponential nested DXF INSERT blocks or increase maxExpandedEntities.',
      });
    }
    const layer = e.layer ?? inheritedLayer;
    if (e.type === 'insert') {
      if (!expandInserts) return;
      if (depth >= maxInsertDepth) {
        throw dxfImportError('BUDGET', `INSERT expansion exceeded maxInsertDepth (${maxInsertDepth})`, {
          diagnosticCode: 'DXF_BUDGET_EXCEEDED',
          measured: depth + 1,
          limit: maxInsertDepth,
          unit: 'count',
          recoveryHint: 'Flatten nested DXF INSERT blocks or increase maxInsertDepth.',
        });
      }
      if (stack.has(e.block)) {
        throw dxfImportError('BLOCK_CYCLE', `cyclic INSERT of block ${JSON.stringify(e.block)}`);
      }
      const blk = blocksByName.get(e.block);
      if (!blk) {
        warnings.push({ code: 'UNKNOWN_BLOCK', entityType: 'INSERT', detail: `block ${JSON.stringify(e.block)} is not defined` });
        return;
      }
      const sx = e.scale ?? 1;
      const sy = e.scaleY ?? sx;
      const nextXf = composeInsertXf(xf, e.at, sx, sy, e.rotation ?? 0, blk.base ?? ZERO_XY);
      stack.add(e.block);
      for (const child of blk.entities) visitEntity(child, nextXf, layer, depth + 1, stack);
      stack.delete(e.block);
      return;
    }

    if (layerFilter && !layerFilter.has(layer.toUpperCase())) return;

    switch (e.type) {
      case 'line': {
        const a = applyXf(xf, e.a);
        const b = applyXf(xf, e.b);
        if (dist2(a, b) <= 1e-12) return;
        curves.push({ kind: 'line', layer, sourceType: 'LINE', start: a, end: b, closed: false });
        openItems.push({ segment: { kind: 'line', start: a, end: b }, layer });
        return;
      }
      case 'circle': {
        const center = applyXf(xf, e.center);
        const u = applyXfVec(xf, [e.radius, 0]);
        const v = applyXfVec(xf, [0, e.radius]);
        emitConic(center, u, v, 0, TWO_PI, true, layer, 'CIRCLE');
        return;
      }
      case 'arc': {
        const center = applyXf(xf, e.center);
        const u = applyXfVec(xf, [e.radius, 0]);
        const v = applyXfVec(xf, [0, e.radius]);
        const rawSpanDeg = ((e.end - e.start) % 360 + 360) % 360;
        const spanDeg = rawSpanDeg > 1e-12 ? rawSpanDeg : 360;
        const isFull = Math.abs(spanDeg - 360) <= 1e-9;
        emitConic(center, u, v, e.start * DEG_TO_RAD, spanDeg * DEG_TO_RAD, isFull, layer, 'ARC');
        return;
      }
      case 'lwpolyline': {
        emitPolyline(e.points, e.bulges, !!e.closed, layer, 'LWPOLYLINE', xf);
        return;
      }
      case 'ellipse': {
        const center = applyXf(xf, e.center);
        const u = applyXfVec(xf, e.major);
        const v = applyXfVec(xf, [-e.major[1] * e.ratio, e.major[0] * e.ratio]);
        const span = ellipseSpanRad(e.start, e.end);
        const isClosed = Math.abs(span - TWO_PI) <= 1e-9;
        emitConic(center, u, v, e.start, span, isClosed, layer, 'ELLIPSE');
        return;
      }
      case 'spline': {
        const ctrl = e.control.map(p => applyXf(xf, p));
        const knots = normalizeKnots01(e.knots);
        const startPt = evalNurbs2(e.degree, knots, ctrl, e.weights, knots[e.degree]);
        const endPt = evalNurbs2(e.degree, knots, ctrl, e.weights, knots[ctrl.length]);
        const isClosed = dist2(startPt, endPt) <= chainTolerance;
        curves.push({
          kind: 'nurbs',
          layer,
          sourceType: 'SPLINE',
          start: startPt,
          end: endPt,
          degree: e.degree,
          knots,
          controlPoints: ctrl,
          ...(e.weights ? { weights: [...e.weights] } : {}),
          closed: isClosed,
        });
        if (isClosed) {
          const uMid = (knots[e.degree] + knots[ctrl.length]) / 2;
          const [s1, s2] = splitNurbsAt(e.degree, knots, ctrl, e.weights, uMid);
          closedLoops.push({ segments: snapClosedLoop([s1, s2]), layers: [layer] });
        } else {
          openItems.push({
            segment: {
              kind: 'nurbs',
              start: startPt,
              end: endPt,
              degree: e.degree,
              knots,
              controlPoints: ctrl,
              ...(e.weights ? { weights: [...e.weights] } : {}),
            },
            layer,
          });
        }
        return;
      }
      case 'hatch': {
        if (!includeHatchBoundaries) return;
        for (const loop of e.loops) {
          emitPolyline(loop.points, loop.bulges, true, layer, 'HATCH', xf);
        }
        return;
      }
      default:
        // Annotations (TEXT, MTEXT, SOLID, DIMENSION) do not emit sketch curves.
        return;
    }
  };

  const stack = new Set<string>();
  for (const e of doc.entities) visitEntity(e, rootXf, '0', 0, stack);

  const chained = chainOpenItems(openItems, chainTolerance);
  const allRawLoops: RawLoop[] = [...closedLoops, ...chained.loops];
  const { loops, profiles } = classifyLoops(allRawLoops);

  return {
    units: outputUnits,
    scaleApplied,
    curves,
    loops,
    openPaths: chained.openPaths,
    profiles,
    warnings,
    report,
  };
}
