// Pure TypeScript, zero-dependency SVG importer for native editable CAD sketches (#3752).
// Counterpart to `dxf-import.ts`: parses SVG `<path>` (M/m/L/l/H/h/V/v/C/c/S/s/Q/q/T/t/A/a/Z/z),
// basic shapes (`rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`), nested `<g>`/`<use>`
// transform stacks (`matrix`, `translate`, `scale`, `rotate`, `skewX`, `skewY`), and declared SVG
// physical/pixel units + `viewBox` into exact analytic CAD sketch curves (`line`, `arc`, degree-3
// `nurbs`), closed outer/hole profiles, self-intersection diagnostics, and transparent unsupported
// element reports — directly consumable by `evaluateCadPart` (`sketch` `profile: 'loop'`).
import { isFrom, kernelRefusal, type KernelDiagnostic, type KernelError } from '../core/barocss-error.js';
import { len2 } from '../core/vec3.js';

export const SVG_IMPORTER_VERSION = 'barocss-svg-importer-v1';

export type SvgImportErrorCode =
  | 'EMPTY_INPUT'
  | 'INVALID_FORMAT'
  | 'BUDGET'
  | 'UNSUPPORTED'
  | 'NOT_FINITE';

/** This module's refusal: a BarocssError with `details.source` `'svg-import'`. */
export const svgImportError = (
  code: SvgImportErrorCode,
  detail: string,
  diagnostic?: KernelDiagnostic,
): KernelError & { readonly code: SvgImportErrorCode } =>
  kernelRefusal('svg-import', code, `SVG import [${code}]: ${detail}`, undefined, diagnostic) as KernelError & {
    readonly code: SvgImportErrorCode;
  };

/** Whether something thrown is this module's refusal. */
export const isSvgImportError = (e: unknown): e is KernelError & { readonly code: SvgImportErrorCode } =>
  isFrom<SvgImportErrorCode>(e, 'svg-import');

export type SvgXY = readonly [number, number];
/** 2D affine transform `[a, b, c, d, e, f]` representing `x' = a*x + c*y + e`, `y' = b*x + d*y + f`. */
export type SvgMatrix2D = readonly [number, number, number, number, number, number];
export type SvgLengthUnit = 'mm' | 'cm' | 'in' | 'pt' | 'pc' | 'px' | 'q' | 'unitless';

export interface SvgBounds {
  readonly min: SvgXY;
  readonly max: SvgXY;
}

/**
 * A 2D sketch segment structurally compatible with `CadPartLoopSegment` and `LoopSegment`:
 * runs from `start` to `end` (in closed loops, `end` coincides with the next segment's `start`).
 */
export type SvgSketchSegment =
  | { readonly kind: 'line'; readonly start: SvgXY; readonly end: SvgXY }
  | {
      readonly kind: 'arc';
      readonly start: SvgXY;
      readonly end: SvgXY;
      readonly center: SvgXY;
      readonly direction: 'ccw' | 'cw';
    }
  | {
      readonly kind: 'nurbs';
      readonly start: SvgXY;
      readonly end: SvgXY;
      readonly degree: number;
      readonly knots: readonly number[];
      readonly controlPoints: readonly SvgXY[];
      readonly weights?: readonly number[];
    };

export type SvgSketchCurve =
  | {
      readonly kind: 'line';
      readonly sourceTag: string;
      readonly sourceId?: string;
      readonly start: SvgXY;
      readonly end: SvgXY;
      readonly closed: false;
    }
  | {
      readonly kind: 'circle';
      readonly sourceTag: string;
      readonly sourceId?: string;
      readonly center: SvgXY;
      readonly radius: number;
      readonly closed: true;
    }
  | {
      readonly kind: 'arc';
      readonly sourceTag: string;
      readonly sourceId?: string;
      readonly center: SvgXY;
      readonly radius: number;
      readonly start: SvgXY;
      readonly end: SvgXY;
      readonly direction: 'ccw' | 'cw';
      readonly closed: false;
    }
  | {
      readonly kind: 'nurbs';
      readonly sourceTag: string;
      readonly sourceId?: string;
      readonly start: SvgXY;
      readonly end: SvgXY;
      readonly degree: number;
      readonly knots: readonly number[];
      readonly controlPoints: readonly SvgXY[];
      readonly weights?: readonly number[];
      readonly closed: boolean;
    };

export interface SvgSketchLoop {
  readonly segments: readonly SvgSketchSegment[];
  readonly signedArea: number;
  readonly area: number;
  readonly orientation: 'ccw' | 'cw';
  readonly role: 'outer' | 'hole';
  readonly parentLoopIndex: number | null;
  readonly sourceTag: string;
  readonly sourceId?: string;
  readonly bounds: SvgBounds;
  readonly selfIntersecting: boolean;
}

export interface SvgSketchPath {
  readonly segments: readonly SvgSketchSegment[];
  readonly sourceTag: string;
  readonly sourceId?: string;
  readonly bounds: SvgBounds;
  readonly selfIntersecting: boolean;
}

/** A closed outer boundary paired with its enclosed hole loops, directly passable to `evaluateCadPart`. */
export interface SvgSketchProfile {
  readonly outer: readonly SvgSketchSegment[];
  readonly holes: readonly (readonly SvgSketchSegment[])[];
  readonly netArea: number;
  readonly bounds: SvgBounds;
  readonly sourceIds: readonly string[];
  readonly selfIntersecting: boolean;
}

export interface SvgUnsupportedElement {
  readonly tagName: string;
  readonly count: number;
  readonly ids: readonly string[];
  readonly reason: string;
}

export interface SvgSelfIntersection {
  readonly kind: 'self-intersection' | 'loop-crossing';
  readonly loopIndex: number;
  readonly otherLoopIndex?: number;
  readonly point: SvgXY;
  readonly sourceId?: string;
}

export interface SvgImportWarning {
  readonly code:
    | 'SVG_UNSUPPORTED_ELEMENT'
    | 'SVG_EXTERNAL_USE'
    | 'SVG_UNRESOLVED_USE'
    | 'SVG_USE_CYCLE'
    | 'SVG_MALFORMED_PATH'
    | 'SVG_MALFORMED_TRANSFORM'
    | 'SVG_DEGENERATE_SHAPE'
    | 'SVG_SELF_INTERSECTION'
    | 'SVG_LOOP_CROSSING'
    | 'SVG_OPEN_PATH'
    | 'SVG_BUDGET_TRUNCATED';
  readonly tagName?: string;
  readonly elementId?: string;
  readonly detail: string;
}

export interface SvgUnitMetadata {
  readonly declaredWidthUnit: SvgLengthUnit | null;
  readonly declaredHeightUnit: SvgLengthUnit | null;
  readonly widthMM: number | null;
  readonly heightMM: number | null;
  readonly viewBox: readonly [number, number, number, number] | null;
  readonly dpi: number;
  readonly scaleXMM: number;
  readonly scaleYMM: number;
  readonly flipY: boolean;
}

export interface SvgImportReport {
  readonly contract: typeof SVG_IMPORTER_VERSION;
  readonly units: SvgUnitMetadata;
  readonly elementCounts: Readonly<Record<string, number>>;
  readonly closedLoopCount: number;
  readonly profileCount: number;
  readonly openPathCount: number;
  readonly unsupportedElements: readonly SvgUnsupportedElement[];
  readonly selfIntersections: readonly SvgSelfIntersection[];
  readonly bounds: SvgBounds | null;
}

export interface SvgSketchResult {
  readonly units: 'mm';
  readonly curves: readonly SvgSketchCurve[];
  readonly loops: readonly SvgSketchLoop[];
  readonly openPaths: readonly SvgSketchPath[];
  readonly profiles: readonly SvgSketchProfile[];
  readonly warnings: readonly SvgImportWarning[];
  readonly report: SvgImportReport;
}

/** Structurally compatible with `CadPartFeature` (`kind: 'sketch', profile: 'loop'`) without upward imports. */
export interface SvgPartSketchFeature {
  readonly id: string;
  readonly kind: 'sketch';
  readonly profile: 'loop';
  readonly segments: readonly SvgSketchSegment[];
  readonly regions?: readonly (readonly SvgSketchSegment[])[];
  readonly holes?: readonly (readonly SvgSketchSegment[])[];
  readonly plane?: {
    readonly origin: readonly [number, number, number];
    readonly normal: readonly [number, number, number];
    readonly xAxis: readonly [number, number, number];
  };
}

export interface SvgImportOptions {
  /** Pixels per inch used when converting CSS `px` to `mm` (default `96`). */
  readonly dpi?: number;
  /** Default unit for unitless SVG user coordinates when no physical `width`/`height` is declared (default `'px'`). */
  readonly defaultUnit?: Exclude<SvgLengthUnit, 'unitless'>;
  /** Explicit additional scale multiplier applied after unit conversion (default `1`). */
  readonly scale?: number;
  /** Flip SVG Y-down coordinates into CAD Y-up right-handed coordinates (default `true`). */
  readonly flipY?: boolean;
  /** Origin placement after unit/viewBox conversion (`'viewbox'` maps bottom-left of viewBox to `(0, 0)`, `'raw'` keeps `(0, 0)`). Default `'viewbox'`. */
  readonly origin?: 'viewbox' | 'raw';
  /** Distance tolerance (mm) for closing subpaths whose endpoints coincide (default `1e-4`). */
  readonly closeToleranceMM?: number;
  /** Maximum SVG input bytes accepted (default `16 MiB`). */
  readonly maxBytes?: number;
  /** Maximum XML elements processed (default `50_000`). */
  readonly maxElements?: number;
  /** Maximum nested element depth (default `64`). */
  readonly maxDepth?: number;
  /** Maximum `<use>` reference nesting depth (default `16`). */
  readonly maxUseDepth?: number;
  /** Maximum cumulative node/use visits during `<use>` expansion (default `100_000`, guards acyclic DAG bombs #4472). */
  readonly maxExpandedNodes?: number;
  /** If true, throw `svgImportError('UNSUPPORTED', ...)` on any unsupported element instead of warning. Default `false`. */
  readonly strict?: boolean;
}

export interface SvgPathCommand {
  readonly type: string;
  readonly args: readonly number[];
}

// ---------------------------------------------------------------------------------------------------------
// Module-level immutable constants

const DEFAULT_DPI = 96;
const DEFAULT_CLOSE_TOL_MM = 1e-4;
const DEFAULT_MAX_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_ELEMENTS = 50_000;
const DEFAULT_MAX_DEPTH = 64;
const DEFAULT_MAX_USE_DEPTH = 16;
const DEFAULT_MAX_EXPANDED_NODES = 100_000;
const CUBIC_KNOTS: readonly number[] = Object.freeze([0, 0, 0, 0, 1, 1, 1, 1]);
const IDENTITY_XF: SvgMatrix2D = Object.freeze([1, 0, 0, 1, 0, 0]);
const RAD_PER_DEG = Math.PI / 180;

const CONTAINER_TAGS: ReadonlySet<string> = new Set(['svg', 'g', 'a', 'switch']);
const DEFS_TAGS: ReadonlySet<string> = new Set(['defs', 'symbol']);
const IGNORED_METADATA_TAGS: ReadonlySet<string> = new Set(['title', 'desc', 'metadata']);
const GEOMETRY_TAGS: ReadonlySet<string> = new Set([
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
]);

const UNSUPPORTED_REASON_BY_TAG: Readonly<Record<string, string>> = Object.freeze({
  text: 'SVG <text> requires font glyph outlining (not converted to native sketch curves).',
  tspan: 'SVG <tspan> text runs are not converted to native sketch curves.',
  textpath: 'SVG <textPath> text along curves is not converted to native sketch curves.',
  image: 'Raster/embedded <image> elements cannot be represented as native CAD sketch geometry.',
  filter: 'Visual <filter> effects do not affect native CAD sketch geometry.',
  clippath: 'Visual <clipPath> clipping masks are not boolean-applied during sketch import.',
  mask: 'Visual <mask> opacity masks are not converted to native CAD sketch geometry.',
  pattern: 'SVG <pattern> fills are visual styles and not converted to native CAD sketch geometry.',
  foreignobject: 'Embedded <foreignObject> content is unsupported in CAD sketch import.',
  lineargradient: 'Paint server <linearGradient> is a visual fill only.',
  radialgradient: 'Paint server <radialGradient> is a visual fill only.',
  marker: 'Stroke <marker> arrowheads are not expanded into native sketch geometry.',
  script: 'Executable <script> blocks are ignored for security.',
  style: 'Stylesheet <style> blocks are not evaluated; use inline style or presentation attributes.',
  animate: 'SMIL <animate> animations are not supported in static sketch import.',
  animatetransform: 'SMIL <animateTransform> animations are not supported in static sketch import.',
  animatemotion: 'SMIL <animateMotion> animations are not supported in static sketch import.',
  set: 'SMIL <set> animations are not supported in static sketch import.',
});

const PATH_PARAM_COUNTS: Readonly<Record<string, number>> = Object.freeze({
  M: 2, m: 2,
  L: 2, l: 2,
  H: 1, h: 1,
  V: 1, v: 1,
  C: 6, c: 6,
  S: 4, s: 4,
  Q: 4, q: 4,
  T: 2, t: 2,
  A: 7, a: 7,
  Z: 0, z: 0,
});

// ---------------------------------------------------------------------------------------------------------
// 2D affine matrix & unit helpers

function cleanZero(v: number): number {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

function mulXf(m1: SvgMatrix2D, m2: SvgMatrix2D): SvgMatrix2D {
  return Object.freeze([
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ] as const);
}

function applyXf(m: SvgMatrix2D, p: SvgXY): SvgXY {
  return Object.freeze([
    cleanZero(m[0] * p[0] + m[2] * p[1] + m[4]),
    cleanZero(m[1] * p[0] + m[3] * p[1] + m[5]),
  ] as const);
}

function xfDet(m: SvgMatrix2D): number {
  return m[0] * m[3] - m[1] * m[2];
}

function xfUniformScale(m: SvgMatrix2D): number | null {
  const s1 = len2(m);
  const s2 = Math.hypot(m[2], m[3]);
  const maxS = Math.max(s1, s2);
  if (!(maxS > 1e-12)) return null;
  if (Math.abs(s1 - s2) > 1e-6 * maxS) return null;
  const dot = m[0] * m[2] + m[1] * m[3];
  if (Math.abs(dot) > 1e-6 * s1 * s2) return null;
  return 0.5 * (s1 + s2);
}

function unitToMm(unit: Exclude<SvgLengthUnit, 'unitless'>, dpi: number): number {
  switch (unit) {
    case 'mm': return 1;
    case 'cm': return 10;
    case 'in': return 25.4;
    case 'pt': return 25.4 / 72;
    case 'pc': return 25.4 / 6;
    case 'q': return 0.25;
    case 'px': return 25.4 / dpi;
  }
}

function parseSvgLength(
  raw: string | undefined,
  dpi: number,
): { readonly value: number; readonly unit: SvgLengthUnit; readonly mm: number } | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.endsWith('%')) return null;
  const m = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*(mm|cm|in|pt|pc|px|q)?$/i.exec(trimmed);
  if (!m) return null;
  const value = Number(m[1]);
  if (!Number.isFinite(value)) return null;
  const rawUnit = (m[2] ?? '').toLowerCase();
  const unit: SvgLengthUnit =
    rawUnit === 'mm' || rawUnit === 'cm' || rawUnit === 'in'
    || rawUnit === 'pt' || rawUnit === 'pc' || rawUnit === 'px' || rawUnit === 'q'
      ? rawUnit
      : 'unitless';
  const mm = unit === 'unitless' ? value * unitToMm('px', dpi) : value * unitToMm(unit, dpi);
  return { value, unit, mm };
}

function parseNumberList(raw: string | undefined): number[] {
  if (!raw) return [];
  const out: number[] = [];
  const re = /[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw)) !== null) {
    const v = Number(match[0]);
    if (Number.isFinite(v)) out.push(v);
  }
  return out;
}

/**
 * Parse an SVG `transform="..."` attribute (`matrix`, `translate`, `scale`, `rotate`, `skewX`, `skewY`)
 * into a composed 2D affine matrix `[a, b, c, d, e, f]`.
 */
export function parseSvgTransform(
  raw: string | undefined,
  onWarning?: (detail: string) => void,
): SvgMatrix2D {
  if (!raw || !raw.trim()) return IDENTITY_XF;
  let acc: SvgMatrix2D = IDENTITY_XF;
  const re = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  let match: RegExpExecArray | null;
  let matchedAny = false;
  while ((match = re.exec(raw)) !== null) {
    matchedAny = true;
    const fn = match[1].toLowerCase();
    const args = parseNumberList(match[2]);
    let next: SvgMatrix2D | null = null;
    if (fn === 'matrix' && args.length === 6) {
      next = [args[0], args[1], args[2], args[3], args[4], args[5]];
    } else if (fn === 'translate' && (args.length === 1 || args.length === 2)) {
      next = [1, 0, 0, 1, args[0], args[1] ?? 0];
    } else if (fn === 'scale' && (args.length === 1 || args.length === 2)) {
      next = [args[0], 0, 0, args[1] ?? args[0], 0, 0];
    } else if (fn === 'rotate' && (args.length === 1 || args.length === 3)) {
      const rad = args[0] * RAD_PER_DEG;
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      const rot: SvgMatrix2D = [c, s, -s, c, 0, 0];
      if (args.length === 3) {
        const cx = args[1];
        const cy = args[2];
        next = mulXf(mulXf([1, 0, 0, 1, cx, cy], rot), [1, 0, 0, 1, -cx, -cy]);
      } else {
        next = rot;
      }
    } else if (fn === 'skewx' && args.length === 1) {
      next = [1, 0, Math.tan(args[0] * RAD_PER_DEG), 1, 0, 0];
    } else if (fn === 'skewy' && args.length === 1) {
      next = [1, Math.tan(args[0] * RAD_PER_DEG), 0, 1, 0, 0];
    }
    if (next && next.every(Number.isFinite)) {
      acc = mulXf(acc, next);
    } else {
      onWarning?.(`Ignored malformed SVG transform "${match[0]}".`);
    }
  }
  if (!matchedAny && raw.trim().length > 0) {
    onWarning?.(`Ignored malformed SVG transform "${raw.trim().slice(0, 60)}".`);
  }
  return acc;
}

// ---------------------------------------------------------------------------------------------------------
// Pure-TS SVG XML parser (XXE-safe: zero DTD entity expansion)

interface SvgNode {
  readonly tagName: string; // lowercased local tag name (namespace stripped)
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: SvgNode[];
}

function decodeXmlEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|(lt|gt|amp|quot|apos));/g, (whole, dec, hex, named) => {
    if (dec) {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    if (hex) {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    switch (named) {
      case 'lt': return '<';
      case 'gt': return '>';
      case 'amp': return '&';
      case 'quot': return '"';
      case 'apos': return "'";
      default: return whole;
    }
  });
}

function stripNamespace(rawName: string): string {
  const colon = rawName.lastIndexOf(':');
  return (colon >= 0 ? rawName.slice(colon + 1) : rawName).toLowerCase();
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = Object.create(null);
  const re = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw)) !== null) {
    const rawKey = match[1].toLowerCase();
    const val = decodeXmlEntities(match[2] ?? match[3] ?? match[4] ?? '');
    attrs[rawKey] = val;
    const localKey = stripNamespace(rawKey);
    if (!(localKey in attrs)) {
      attrs[localKey] = val;
    }
  }
  return attrs;
}

function parseSvgXml(
  source: string,
  maxElements: number,
  maxDepth: number,
  warnings: SvgImportWarning[],
): { readonly root: SvgNode | null; readonly idMap: Map<string, SvgNode> } {
  const text = source.replace(/^\uFEFF/, '');
  const idMap = new Map<string, SvgNode>();
  const stack: SvgNode[] = [];
  let root: SvgNode | null = null;
  let elementCount = 0;
  let i = 0;
  const len = text.length;

  while (i < len) {
    const lt = text.indexOf('<', i);
    if (lt === -1) break;
    i = lt;

    // Comment <!-- ... -->
    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }
    // CDATA <![CDATA[ ... ]]>
    if (text.startsWith('<![CDATA[', i)) {
      const end = text.indexOf(']]>', i + 9);
      i = end === -1 ? len : end + 3;
      continue;
    }
    // Processing instruction <? ... ?>
    if (text.startsWith('<?', i)) {
      const end = text.indexOf('?>', i + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }
    // DOCTYPE <!DOCTYPE ... [ ... ]>
    if (text.slice(i, i + 9).toUpperCase() === '<!DOCTYPE' || text.startsWith('<!', i)) {
      let depthBracket = 0;
      let j = i + 2;
      while (j < len) {
        const ch = text[j];
        if (ch === '[') depthBracket++;
        else if (ch === ']' && depthBracket > 0) depthBracket--;
        else if (ch === '>' && depthBracket === 0) {
          j++;
          break;
        }
        j++;
      }
      i = j;
      continue;
    }

    // Find closing '>' respecting quoted attribute strings
    let j = i + 1;
    let quote: string | null = null;
    while (j < len) {
      const ch = text[j];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      j++;
    }
    if (j >= len) break;
    const tagBody = text.slice(i + 1, j).trim();
    i = j + 1;
    if (!tagBody) continue;

    // Closing tag </tag>
    if (tagBody.startsWith('/')) {
      const closeName = stripNamespace(tagBody.slice(1).trim().split(/\s+/)[0] ?? '');
      for (let k = stack.length - 1; k >= 0; k--) {
        if (stack[k].tagName === closeName) {
          stack.length = k;
          break;
        }
      }
      continue;
    }

    const selfClosing = tagBody.endsWith('/');
    const cleanBody = selfClosing ? tagBody.slice(0, -1).trim() : tagBody;
    const sp = cleanBody.search(/\s/);
    const rawTag = sp === -1 ? cleanBody : cleanBody.slice(0, sp);
    if (!/^[a-zA-Z_:][\w:.-]*$/.test(rawTag)) continue;

    elementCount++;
    if (elementCount > maxElements) {
      warnings.push({
        code: 'SVG_BUDGET_TRUNCATED',
        detail: `SVG element count exceeded maxElements (${maxElements}); remaining elements skipped.`,
      });
      break;
    }

    const tagName = stripNamespace(rawTag);
    const attrs = sp === -1 ? Object.create(null) : parseAttributes(cleanBody.slice(sp + 1));
    const node: SvgNode = { tagName, attrs, children: [] };

    if (attrs.id && !idMap.has(attrs.id)) {
      idMap.set(attrs.id, node);
    }

    if (stack.length === 0) {
      if (tagName === 'svg' && !root) {
        root = node;
      }
    } else if (stack.length < maxDepth) {
      stack[stack.length - 1].children.push(node);
    } else {
      warnings.push({
        code: 'SVG_BUDGET_TRUNCATED',
        tagName,
        elementId: attrs.id,
        detail: `SVG nesting depth exceeded maxDepth (${maxDepth}); nested element skipped.`,
      });
    }

    if (!selfClosing && stack.length < maxDepth) {
      if (root || tagName === 'svg') {
        if (!root && tagName === 'svg') root = node;
        stack.push(node);
      }
    }
  }

  return { root, idMap };
}

// ---------------------------------------------------------------------------------------------------------
// SVG Path Data Tokenizer & Parser (full SVG 1.1 / 2 grammar incl. compact arc flags)

function readPathNumber(d: string, start: number): { readonly value: number; readonly next: number } | null {
  let i = start;
  const len = d.length;
  while (i < len && /[\s,]/.test(d[i])) i++;
  if (i >= len) return null;

  const numStart = i;
  if (d[i] === '+' || d[i] === '-') i++;
  let hasDigits = false;
  while (i < len && d[i] >= '0' && d[i] <= '9') { hasDigits = true; i++; }
  if (i < len && d[i] === '.') {
    i++;
    while (i < len && d[i] >= '0' && d[i] <= '9') { hasDigits = true; i++; }
  }
  if (!hasDigits) return null;
  if (i < len && (d[i] === 'e' || d[i] === 'E')) {
    let ePos = i + 1;
    if (ePos < len && (d[ePos] === '+' || d[ePos] === '-')) ePos++;
    let hasExp = false;
    while (ePos < len && d[ePos] >= '0' && d[ePos] <= '9') { hasExp = true; ePos++; }
    if (hasExp) i = ePos;
  }
  const value = Number(d.slice(numStart, i));
  if (!Number.isFinite(value)) return null;
  return { value, next: i };
}

function readArcFlag(d: string, start: number): { readonly value: number; readonly next: number } | null {
  let i = start;
  const len = d.length;
  while (i < len && /[\s,]/.test(d[i])) i++;
  if (i >= len) return null;
  if (d[i] === '0' || d[i] === '1') {
    return { value: d[i] === '1' ? 1 : 0, next: i + 1 };
  }
  return null;
}

/** Parse an SVG `<path d="...">` attribute into normalized explicit commands. */
export function parseSvgPathData(
  d: string,
  onWarning?: (detail: string) => void,
): readonly SvgPathCommand[] {
  const cmds: SvgPathCommand[] = [];
  let i = 0;
  const len = d.length;
  let activeCmd: string | null = null;

  while (i < len) {
    while (i < len && /[\s,]/.test(d[i])) i++;
    if (i >= len) break;

    const ch = d[i];
    if (ch in PATH_PARAM_COUNTS) {
      activeCmd = ch;
      i++;
      if (ch === 'Z' || ch === 'z') {
        cmds.push(Object.freeze({ type: ch, args: Object.freeze([]) }));
        activeCmd = null;
        continue;
      }
    } else if (!activeCmd) {
      onWarning?.(`Unexpected token "${ch}" in SVG path data at offset ${i}.`);
      i++;
      continue;
    }

    const cmd = activeCmd;
    const paramCount = PATH_PARAM_COUNTS[cmd];
    if (paramCount === undefined || paramCount === 0) {
      activeCmd = null;
      continue;
    }

    const args: number[] = [];
    let failed = false;
    for (let k = 0; k < paramCount; k++) {
      const parsed = (cmd === 'A' || cmd === 'a') && (k === 3 || k === 4)
        ? readArcFlag(d, i)
        : readPathNumber(d, i);
      if (!parsed) {
        failed = true;
        break;
      }
      args.push(parsed.value);
      i = parsed.next;
    }
    if (failed) {
      onWarning?.(`Truncated or invalid parameters for SVG path command "${cmd}" at offset ${i}.`);
      break;
    }
    cmds.push(Object.freeze({ type: cmd, args: Object.freeze(args) }));
    // Per SVG spec: subsequent coordinate pairs after M/m are treated as implicit L/l
    if (cmd === 'M') activeCmd = 'L';
    else if (cmd === 'm') activeCmd = 'l';
  }

  return Object.freeze(cmds);
}

// ---------------------------------------------------------------------------------------------------------
// Analytic curve & arc conversion (SVG elliptical arc F.6.5/F.6.6, exact quad->cubic, exact circular arc)

function makeCubicSegment(p0: SvgXY, p1: SvgXY, p2: SvgXY, p3: SvgXY): SvgSketchSegment {
  return Object.freeze({
    kind: 'nurbs' as const,
    start: p0,
    end: p3,
    degree: 3,
    knots: CUBIC_KNOTS,
    controlPoints: Object.freeze([p0, p1, p2, p3] as const),
  });
}

function makeLineSegment(start: SvgXY, end: SvgXY): SvgSketchSegment {
  return Object.freeze({ kind: 'line' as const, start, end });
}

function makeArcSegment(start: SvgXY, end: SvgXY, center: SvgXY, direction: 'ccw' | 'cw'): SvgSketchSegment {
  return Object.freeze({ kind: 'arc' as const, start, end, center, direction });
}

function pointsClose(a: SvgXY, b: SvgXY, tol = 1e-7): boolean {
  return Math.hypot(a[0] - b[0], a[1] - b[1]) <= tol;
}

/**
 * Convert an SVG elliptical arc from `p0` to `p1` (in local SVG coordinates) through accumulated
 * 2D transform `xf` into exact CAD sketch segments:
 * - Uniformly scaled circular arcs → exact analytic `'arc'` segment(s) (ZERO polyline approximation).
 * - True ellipses / non-uniformly scaled or skewed arcs → exact affine-mapped degree-3 cubic Bézier segments.
 */
function svgArcToSketchSegments(
  p0: SvgXY,
  p1: SvgXY,
  rawRx: number,
  rawRy: number,
  xAxisRotationDeg: number,
  largeArcFlag: number,
  sweepFlag: number,
  xf: SvgMatrix2D,
  outSegments: SvgSketchSegment[],
): void {
  const tp0 = applyXf(xf, p0);
  const tp1 = applyXf(xf, p1);
  if (pointsClose(p0, p1, 1e-9)) return;

  let rx = Math.abs(rawRx);
  let ry = Math.abs(rawRy);
  if (!Number.isFinite(rx) || !Number.isFinite(ry) || rx <= 1e-9 || ry <= 1e-9) {
    if (!pointsClose(tp0, tp1, 1e-9)) outSegments.push(makeLineSegment(tp0, tp1));
    return;
  }

  // W3C SVG 1.1 Appendix F.6.5: Endpoint to center parameterization (overflow-safe normalized ratios, #4485)
  const phi = xAxisRotationDeg * RAD_PER_DEG;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const dx2 = 0.5 * (p0[0] - p1[0]);
  const dy2 = 0.5 * (p0[1] - p1[1]);
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  // F.6.6: Ensure radii are large enough using normalized ratios so huge finite radii (e.g. 1e300) never overflow rx*rx.
  const ux0 = x1p / rx;
  const uy0 = y1p / ry;
  let lambda = ux0 * ux0 + uy0 * uy0;
  if (!Number.isFinite(lambda) || lambda <= 1e-18) {
    // Radius is >= 1e9x the half-chord (arc sagitta < 1e-18 * chord): geometrically a straight segment (#4485).
    if (!pointsClose(tp0, tp1, 1e-9)) outSegments.push(makeLineSegment(tp0, tp1));
    return;
  }
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
    lambda = 1;
  }

  // Exact algebraic identity: (rx^2*ry^2 - (rx^2*y1p^2 + ry^2*x1p^2)) / (rx^2*y1p^2 + ry^2*x1p^2) === (1 - lambda) / lambda.
  const coef = (largeArcFlag === sweepFlag ? -1 : 1) * Math.sqrt(Math.max(0, 1 - lambda) / lambda);
  const cxp = coef * rx * (y1p / ry);
  const cyp = coef * -ry * (x1p / rx);

  const cx = cosPhi * cxp - sinPhi * cyp + 0.5 * (p0[0] + p1[0]);
  const cy = sinPhi * cxp + cosPhi * cyp + 0.5 * (p0[1] + p1[1]);
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(rx) || !Number.isFinite(ry)) {
    if (!pointsClose(tp0, tp1, 1e-9)) outSegments.push(makeLineSegment(tp0, tp1));
    return;
  }

  const vecAngle = (ux: number, uy: number, vx: number, vy: number): number => {
    const cross = ux * vy - uy * vx;
    const dot = ux * vx + uy * vy;
    return Math.atan2(cross, dot);
  };

  const ux = (x1p - cxp) / rx;
  const uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx;
  const vy = (-y1p - cyp) / ry;

  const theta1 = vecAngle(1, 0, ux, uy);
  let dTheta = vecAngle(ux, uy, vx, vy);
  if (sweepFlag === 0 && dTheta > 0) dTheta -= 2 * Math.PI;
  else if (sweepFlag !== 0 && dTheta < 0) dTheta += 2 * Math.PI;

  const uniformS = xfUniformScale(xf);
  const isCircular = Math.abs(rx - ry) <= 1e-6 * Math.max(rx, ry);

  // Exact analytic circular arc preservation (AGENTS.md §2)
  if (isCircular && uniformS !== null) {
    const center = applyXf(xf, [cx, cy]);
    const det = xfDet(xf);
    const direction: 'ccw' | 'cw' = (dTheta > 0) !== (det < 0) ? 'ccw' : 'cw';
    // Only split if sweep is nearly a full 360° circle; every arc 0 < |sweep| < 2π is unambiguous.
    const count = Math.abs(dTheta) >= Math.PI * 1.999 ? 2 : 1;
    const step = dTheta / count;
    let curStart = tp0;
    for (let k = 0; k < count; k++) {
      const tEnd = theta1 + step * (k + 1);
      const rxCt = rx * Math.cos(tEnd);
      const rySt = ry * Math.sin(tEnd);
      const localEnd: SvgXY = [
        cx + cosPhi * rxCt - sinPhi * rySt,
        cy + sinPhi * rxCt + cosPhi * rySt,
      ];
      const curEnd = k === count - 1 ? tp1 : applyXf(xf, localEnd);
      if (!pointsClose(curStart, curEnd, 1e-9)) {
        outSegments.push(makeArcSegment(curStart, curEnd, center, direction));
      }
      curStart = curEnd;
    }
    return;
  }

  // True ellipse or non-uniform / skewed transform: exact affine-mapped cubic Bézier sub-arcs (<= 45 deg each, radial error < 1.5e-6)
  const count = Math.max(1, Math.ceil(Math.abs(dTheta) / (Math.PI / 4)));
  const step = dTheta / count;
  const alpha = (4 / 3) * Math.tan(step / 4);

  const ellipsePt = (t: number): SvgXY => {
    const rxCt = rx * Math.cos(t);
    const rySt = ry * Math.sin(t);
    return [
      cx + cosPhi * rxCt - sinPhi * rySt,
      cy + sinPhi * rxCt + cosPhi * rySt,
    ];
  };
  const ellipseDeriv = (t: number): SvgXY => {
    const rxSt = rx * Math.sin(t);
    const ryCt = ry * Math.cos(t);
    return [
      -cosPhi * rxSt - sinPhi * ryCt,
      -sinPhi * rxSt + cosPhi * ryCt,
    ];
  };

  let curStart = tp0;
  for (let k = 0; k < count; k++) {
    const t0 = theta1 + step * k;
    const t1 = theta1 + step * (k + 1);
    const e0 = ellipsePt(t0);
    const e1 = ellipsePt(t1);
    const d0 = ellipseDeriv(t0);
    const d1 = ellipseDeriv(t1);
    const cp1 = applyXf(xf, [e0[0] + alpha * d0[0], e0[1] + alpha * d0[1]]);
    const cp2 = applyXf(xf, [e1[0] - alpha * d1[0], e1[1] - alpha * d1[1]]);
    const curEnd = k === count - 1 ? tp1 : applyXf(xf, e1);
    outSegments.push(makeCubicSegment(curStart, cp1, cp2, curEnd));
    curStart = curEnd;
  }
}

function ellipseToSketchSegments(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  xf: SvgMatrix2D,
): { readonly segments: SvgSketchSegment[]; readonly circle?: { readonly center: SvgXY; readonly radius: number } } {
  const uniformS = xfUniformScale(xf);
  const isCircular = Math.abs(rx - ry) <= 1e-6 * Math.max(rx, ry);
  if (isCircular && uniformS !== null) {
    const center = applyXf(xf, [cx, cy]);
    const r = 0.5 * (rx + ry) * uniformS;
    const pRight: SvgXY = Object.freeze([cleanZero(center[0] + r), cleanZero(center[1])] as const);
    const pLeft: SvgXY = Object.freeze([cleanZero(center[0] - r), cleanZero(center[1])] as const);
    return {
      segments: [
        makeArcSegment(pRight, pLeft, center, 'ccw'),
        makeArcSegment(pLeft, pRight, center, 'ccw'),
      ],
      circle: { center, radius: r },
    };
  }

  // Exact 8-segment (45-degree) cubic Bézier representation mapped through affine xf (< 1.5e-6 radial error)
  const segments: SvgSketchSegment[] = [];
  const n = 8;
  const step = (2 * Math.PI) / n;
  const alpha = (4 / 3) * Math.tan(step / 4);
  for (let k = 0; k < n; k++) {
    const t0 = k * step;
    const t1 = (k + 1) * step;
    const c0 = Math.cos(t0), s0 = Math.sin(t0);
    const c1 = Math.cos(t1), s1 = Math.sin(t1);
    const p0 = applyXf(xf, [cx + rx * c0, cy + ry * s0]);
    const p3 = applyXf(xf, [cx + rx * c1, cy + ry * s1]);
    const p1 = applyXf(xf, [cx + rx * (c0 - alpha * s0), cy + ry * (s0 + alpha * c0)]);
    const p2 = applyXf(xf, [cx + rx * (c1 + alpha * s1), cy + ry * (s1 - alpha * c1)]);
    segments.push(makeCubicSegment(p0, p1, p2, p3));
  }
  return { segments };
}

// ---------------------------------------------------------------------------------------------------------
// Analytic area, bounds, orientation reversal, point-in-loop & self-intersection diagnostics

function cross2(a: SvgXY, b: SvgXY): number {
  return a[0] * b[1] - a[1] * b[0];
}

function evalCubic(p0: SvgXY, p1: SvgXY, p2: SvgXY, p3: SvgXY, t: number): SvgXY {
  const u = 1 - t;
  const u2 = u * u;
  const t2 = t * t;
  const b0 = u2 * u;
  const b1 = 3 * u2 * t;
  const b2 = 3 * u * t2;
  const b3 = t2 * t;
  return [
    b0 * p0[0] + b1 * p1[0] + b2 * p2[0] + b3 * p3[0],
    b0 * p0[1] + b1 * p1[1] + b2 * p2[1] + b3 * p3[1],
  ];
}

function arcSweep(start: SvgXY, end: SvgXY, center: SvgXY, direction: 'ccw' | 'cw'): { readonly r: number; readonly t0: number; readonly sweep: number } {
  const r = Math.hypot(start[0] - center[0], start[1] - center[1]);
  const t0 = Math.atan2(start[1] - center[1], start[0] - center[0]);
  let t1 = Math.atan2(end[1] - center[1], end[0] - center[0]);
  if (direction === 'ccw') {
    while (t1 <= t0 + 1e-12) t1 += 2 * Math.PI;
  } else {
    while (t1 >= t0 - 1e-12) t1 -= 2 * Math.PI;
  }
  return { r, t0, sweep: t1 - t0 };
}

/** Exact signed area of a closed loop of lines, circular arcs, and cubic Béziers via Green's theorem. */
function signedAreaOfLoop(segments: readonly SvgSketchSegment[]): number {
  let area = 0;
  for (const s of segments) {
    if (s.kind === 'line') {
      area += 0.5 * cross2(s.start, s.end);
    } else if (s.kind === 'arc') {
      const { r, sweep } = arcSweep(s.start, s.end, s.center, s.direction);
      area += 0.5 * cross2(s.start, s.end) + 0.5 * r * r * (sweep - Math.sin(sweep));
    } else if (s.controlPoints.length === 4) {
      const [p0, p1, p2, p3] = s.controlPoints;
      area += (
        6 * cross2(p0, p1)
        + 3 * cross2(p0, p2)
        + cross2(p0, p3)
        + 3 * cross2(p1, p2)
        + 3 * cross2(p1, p3)
        + 6 * cross2(p2, p3)
      ) / 20;
    } else {
      area += 0.5 * cross2(s.start, s.end);
    }
  }
  return area;
}

function reverseSegment(s: SvgSketchSegment): SvgSketchSegment {
  if (s.kind === 'line') {
    return makeLineSegment(s.end, s.start);
  }
  if (s.kind === 'arc') {
    return makeArcSegment(s.end, s.start, s.center, s.direction === 'ccw' ? 'cw' : 'ccw');
  }
  const revPts = [...s.controlPoints].reverse();
  const revWeights = s.weights ? [...s.weights].reverse() : undefined;
  return Object.freeze({
    kind: 'nurbs' as const,
    start: s.end,
    end: s.start,
    degree: s.degree,
    knots: s.knots,
    controlPoints: Object.freeze(revPts),
    ...(revWeights ? { weights: Object.freeze(revWeights) } : {}),
  });
}

function reverseLoop(segments: readonly SvgSketchSegment[]): readonly SvgSketchSegment[] {
  const out: SvgSketchSegment[] = [];
  for (let i = segments.length - 1; i >= 0; i--) {
    out.push(reverseSegment(segments[i]));
  }
  return Object.freeze(out);
}

function sampleSegmentPoints(s: SvgSketchSegment, samplesPerCurve = 24): SvgXY[] {
  if (s.kind === 'line') return [s.start, s.end];
  if (s.kind === 'arc') {
    const { r, t0, sweep } = arcSweep(s.start, s.end, s.center, s.direction);
    const steps = Math.max(4, Math.ceil((Math.abs(sweep) / (Math.PI / 2)) * (samplesPerCurve / 2)));
    const pts: SvgXY[] = [s.start];
    for (let k = 1; k < steps; k++) {
      const t = t0 + (sweep * k) / steps;
      pts.push([s.center[0] + r * Math.cos(t), s.center[1] + r * Math.sin(t)]);
    }
    pts.push(s.end);
    return pts;
  }
  if (s.controlPoints.length === 4) {
    const [p0, p1, p2, p3] = s.controlPoints;
    const pts: SvgXY[] = [s.start];
    for (let k = 1; k < samplesPerCurve; k++) {
      pts.push(evalCubic(p0, p1, p2, p3, k / samplesPerCurve));
    }
    pts.push(s.end);
    return pts;
  }
  return [s.start, s.end];
}

function sampleChainPolyline(segments: readonly SvgSketchSegment[], closed: boolean, samplesPerCurve = 20): SvgXY[] {
  const pts: SvgXY[] = [];
  for (let i = 0; i < segments.length; i++) {
    const segPts = sampleSegmentPoints(segments[i], samplesPerCurve);
    for (let j = i === 0 ? 0 : 1; j < segPts.length; j++) {
      pts.push(segPts[j]);
    }
  }
  if (closed && pts.length >= 2 && pointsClose(pts[0], pts[pts.length - 1], 1e-7)) {
    pts.pop();
  }
  return pts;
}

function computeSegmentsBounds(segments: readonly SvgSketchSegment[]): SvgBounds {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const grow = (p: SvgXY): void => {
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
  };
  for (const s of segments) {
    grow(s.start);
    grow(s.end);
    if (s.kind === 'arc') {
      const { r, t0, sweep } = arcSweep(s.start, s.end, s.center, s.direction);
      const t1 = t0 + sweep;
      const lo = Math.min(t0, t1);
      const hi = Math.max(t0, t1);
      const qMin = Math.ceil(lo / (Math.PI / 2));
      const qMax = Math.floor(hi / (Math.PI / 2));
      for (let q = qMin; q <= qMax; q++) {
        const a = q * (Math.PI / 2);
        grow([s.center[0] + r * Math.cos(a), s.center[1] + r * Math.sin(a)]);
      }
    } else if (s.kind === 'nurbs' && s.controlPoints.length === 4) {
      for (const p of sampleSegmentPoints(s, 16)) grow(p);
    }
  }
  return Object.freeze({
    min: Object.freeze([cleanZero(minX), cleanZero(minY)] as const),
    max: Object.freeze([cleanZero(maxX), cleanZero(maxY)] as const),
  });
}

function pointInPolygon2D(pt: SvgXY, poly: readonly SvgXY[]): boolean {
  let inside = false;
  const px = pt[0], py = pt[1];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const intersects = ((yi > py) !== (yj > py))
      && (px < ((xj - xi) * (py - yi)) / (yj - yi) + xi);
    if (intersects) inside = !inside;
  }
  return inside;
}

function segmentIntersect2D(a0: SvgXY, a1: SvgXY, b0: SvgXY, b1: SvgXY): SvgXY | null {
  // Fast AABB reject
  if (
    Math.max(a0[0], a1[0]) < Math.min(b0[0], b1[0]) - 1e-9
    || Math.max(b0[0], b1[0]) < Math.min(a0[0], a1[0]) - 1e-9
    || Math.max(a0[1], a1[1]) < Math.min(b0[1], b1[1]) - 1e-9
    || Math.max(b0[1], b1[1]) < Math.min(a0[1], a1[1]) - 1e-9
  ) {
    return null;
  }
  const rx = a1[0] - a0[0], ry = a1[1] - a0[1];
  const sx = b1[0] - b0[0], sy = b1[1] - b0[1];
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) <= 1e-12) return null;
  const qpx = b0[0] - a0[0], qpy = b0[1] - a0[1];
  const t = (qpx * sy - qpy * sx) / denom;
  const u = (qpx * ry - qpy * rx) / denom;
  const eps = 1e-6;
  if (t > eps && t < 1 - eps && u > eps && u < 1 - eps) {
    return Object.freeze([cleanZero(a0[0] + t * rx), cleanZero(a0[1] + t * ry)] as const);
  }
  return null;
}

function detectPolylineSelfIntersection(poly: readonly SvgXY[], closed: boolean): SvgXY | null {
  const segCount = closed ? poly.length : poly.length - 1;
  if (segCount < 3) return null;
  for (let i = 0; i < segCount; i++) {
    const a0 = poly[i];
    const a1 = poly[(i + 1) % poly.length];
    for (let j = i + 2; j < segCount; j++) {
      if (closed && i === 0 && j === segCount - 1) continue;
      const b0 = poly[j];
      const b1 = poly[(j + 1) % poly.length];
      const hit = segmentIntersect2D(a0, a1, b0, b1);
      if (hit) return hit;
    }
  }
  return null;
}

function detectTwoPolygonsCrossing(polyA: readonly SvgXY[], polyB: readonly SvgXY[]): SvgXY | null {
  for (let i = 0; i < polyA.length; i++) {
    const a0 = polyA[i];
    const a1 = polyA[(i + 1) % polyA.length];
    for (let j = 0; j < polyB.length; j++) {
      const b0 = polyB[j];
      const b1 = polyB[(j + 1) % polyB.length];
      const hit = segmentIntersect2D(a0, a1, b0, b1);
      if (hit) return hit;
    }
  }
  return null;
}

function boundsOverlap(a: SvgBounds, b: SvgBounds): boolean {
  return !(a.max[0] < b.min[0] - 1e-6 || b.max[0] < a.min[0] - 1e-6 || a.max[1] < b.min[1] - 1e-6 || b.max[1] < a.min[1] - 1e-6);
}

// ---------------------------------------------------------------------------------------------------------
// Element visibility & style helpers

function parseInlineStyle(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  if (!raw) return out;
  for (const decl of raw.split(';')) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const k = decl.slice(0, colon).trim().toLowerCase();
    const v = decl.slice(colon + 1).trim().toLowerCase();
    if (k) out[k] = v;
  }
  return out;
}

function isHiddenElement(attrs: Readonly<Record<string, string>>): boolean {
  const style = parseInlineStyle(attrs.style);
  const display = (style.display ?? attrs.display ?? '').trim().toLowerCase();
  if (display === 'none') return true;
  const visibility = (style.visibility ?? attrs.visibility ?? '').trim().toLowerCase();
  if (visibility === 'hidden' || visibility === 'collapse') return true;
  return false;
}

// ---------------------------------------------------------------------------------------------------------
// Subpath extraction for all SVG basic shapes and `<path>`

interface ExtractedChain {
  readonly segments: readonly SvgSketchSegment[];
  readonly closed: boolean;
  readonly sourceTag: string;
  readonly sourceId?: string;
  readonly circle?: { readonly center: SvgXY; readonly radius: number };
}

function extractPathChains(
  d: string,
  xf: SvgMatrix2D,
  sourceId: string | undefined,
  closeTolMM: number,
  warnings: SvgImportWarning[],
): ExtractedChain[] {
  const commands = parseSvgPathData(d, detail => {
    warnings.push({ code: 'SVG_MALFORMED_PATH', tagName: 'path', elementId: sourceId, detail });
  });
  const chains: ExtractedChain[] = [];
  let cur: SvgXY = [0, 0];
  let subStart: SvgXY = [0, 0];
  let lastCmd = '';
  let lastCubicCp2: SvgXY | null = null;
  let lastQuadCp: SvgXY | null = null;
  let segs: SvgSketchSegment[] = [];

  const flushSubpath = (explicitClose: boolean): void => {
    if (segs.length === 0) return;
    let closed = explicitClose;
    const firstPt = segs[0].start;
    const lastPt = segs[segs.length - 1].end;
    if (explicitClose) {
      if (!pointsClose(lastPt, firstPt, 1e-7)) {
        segs.push(makeLineSegment(lastPt, firstPt));
      } else if (segs.length >= 1) {
        // Snap exact closure vertex to avoid tiny floating drift
        const last = segs[segs.length - 1];
        if (last.kind === 'line') segs[segs.length - 1] = makeLineSegment(last.start, firstPt);
        else if (last.kind === 'arc') segs[segs.length - 1] = makeArcSegment(last.start, firstPt, last.center, last.direction);
        else if (last.controlPoints.length === 4) {
          segs[segs.length - 1] = makeCubicSegment(last.controlPoints[0], last.controlPoints[1], last.controlPoints[2], firstPt);
        }
      }
    } else if (segs.length >= 2 && pointsClose(lastPt, firstPt, closeTolMM)) {
      closed = true;
      const last = segs[segs.length - 1];
      if (last.kind === 'line') segs[segs.length - 1] = makeLineSegment(last.start, firstPt);
      else if (last.kind === 'arc') segs[segs.length - 1] = makeArcSegment(last.start, firstPt, last.center, last.direction);
      else if (last.controlPoints.length === 4) {
        segs[segs.length - 1] = makeCubicSegment(last.controlPoints[0], last.controlPoints[1], last.controlPoints[2], firstPt);
      }
    }
    chains.push({ segments: Object.freeze(segs), closed, sourceTag: 'path', sourceId });
    segs = [];
  };

  for (const cmd of commands) {
    const t = cmd.type;
    const a = cmd.args;
    const rel = t === t.toLowerCase();
    const ox = rel ? cur[0] : 0;
    const oy = rel ? cur[1] : 0;

    if (t === 'M' || t === 'm') {
      flushSubpath(false);
      cur = [ox + a[0], oy + a[1]];
      subStart = cur;
      lastCubicCp2 = null;
      lastQuadCp = null;
    } else if (t === 'L' || t === 'l') {
      const next: SvgXY = [ox + a[0], oy + a[1]];
      const p0 = applyXf(xf, cur);
      const p1 = applyXf(xf, next);
      if (!pointsClose(p0, p1, 1e-9)) segs.push(makeLineSegment(p0, p1));
      cur = next;
      lastCubicCp2 = null;
      lastQuadCp = null;
    } else if (t === 'H' || t === 'h') {
      const next: SvgXY = [(rel ? cur[0] : 0) + a[0], cur[1]];
      const p0 = applyXf(xf, cur);
      const p1 = applyXf(xf, next);
      if (!pointsClose(p0, p1, 1e-9)) segs.push(makeLineSegment(p0, p1));
      cur = next;
      lastCubicCp2 = null;
      lastQuadCp = null;
    } else if (t === 'V' || t === 'v') {
      const next: SvgXY = [cur[0], (rel ? cur[1] : 0) + a[0]];
      const p0 = applyXf(xf, cur);
      const p1 = applyXf(xf, next);
      if (!pointsClose(p0, p1, 1e-9)) segs.push(makeLineSegment(p0, p1));
      cur = next;
      lastCubicCp2 = null;
      lastQuadCp = null;
    } else if (t === 'C' || t === 'c') {
      const cp1: SvgXY = [ox + a[0], oy + a[1]];
      const cp2: SvgXY = [ox + a[2], oy + a[3]];
      const next: SvgXY = [ox + a[4], oy + a[5]];
      const p0 = applyXf(xf, cur);
      const p1 = applyXf(xf, cp1);
      const p2 = applyXf(xf, cp2);
      const p3 = applyXf(xf, next);
      if (!pointsClose(p0, p3, 1e-9) || !pointsClose(p0, p1, 1e-9) || !pointsClose(p0, p2, 1e-9)) {
        segs.push(makeCubicSegment(p0, p1, p2, p3));
      }
      cur = next;
      lastCubicCp2 = cp2;
      lastQuadCp = null;
    } else if (t === 'S' || t === 's') {
      const cp1: SvgXY =
        (lastCmd === 'C' || lastCmd === 'c' || lastCmd === 'S' || lastCmd === 's') && lastCubicCp2
          ? [2 * cur[0] - lastCubicCp2[0], 2 * cur[1] - lastCubicCp2[1]]
          : cur;
      const cp2: SvgXY = [ox + a[0], oy + a[1]];
      const next: SvgXY = [ox + a[2], oy + a[3]];
      const p0 = applyXf(xf, cur);
      const p1 = applyXf(xf, cp1);
      const p2 = applyXf(xf, cp2);
      const p3 = applyXf(xf, next);
      if (!pointsClose(p0, p3, 1e-9) || !pointsClose(p0, p1, 1e-9) || !pointsClose(p0, p2, 1e-9)) {
        segs.push(makeCubicSegment(p0, p1, p2, p3));
      }
      cur = next;
      lastCubicCp2 = cp2;
      lastQuadCp = null;
    } else if (t === 'Q' || t === 'q') {
      const qcp: SvgXY = [ox + a[0], oy + a[1]];
      const next: SvgXY = [ox + a[2], oy + a[3]];
      // Exact quadratic -> cubic Bézier degree elevation
      const cp1: SvgXY = [cur[0] + (2 / 3) * (qcp[0] - cur[0]), cur[1] + (2 / 3) * (qcp[1] - cur[1])];
      const cp2: SvgXY = [next[0] + (2 / 3) * (qcp[0] - next[0]), next[1] + (2 / 3) * (qcp[1] - next[1])];
      const p0 = applyXf(xf, cur);
      const p1 = applyXf(xf, cp1);
      const p2 = applyXf(xf, cp2);
      const p3 = applyXf(xf, next);
      if (!pointsClose(p0, p3, 1e-9) || !pointsClose(p0, p1, 1e-9)) {
        segs.push(makeCubicSegment(p0, p1, p2, p3));
      }
      cur = next;
      lastQuadCp = qcp;
      lastCubicCp2 = null;
    } else if (t === 'T' || t === 't') {
      const qcp: SvgXY =
        (lastCmd === 'Q' || lastCmd === 'q' || lastCmd === 'T' || lastCmd === 't') && lastQuadCp
          ? [2 * cur[0] - lastQuadCp[0], 2 * cur[1] - lastQuadCp[1]]
          : cur;
      const next: SvgXY = [ox + a[0], oy + a[1]];
      const cp1: SvgXY = [cur[0] + (2 / 3) * (qcp[0] - cur[0]), cur[1] + (2 / 3) * (qcp[1] - cur[1])];
      const cp2: SvgXY = [next[0] + (2 / 3) * (qcp[0] - next[0]), next[1] + (2 / 3) * (qcp[1] - next[1])];
      const p0 = applyXf(xf, cur);
      const p1 = applyXf(xf, cp1);
      const p2 = applyXf(xf, cp2);
      const p3 = applyXf(xf, next);
      if (!pointsClose(p0, p3, 1e-9) || !pointsClose(p0, p1, 1e-9)) {
        segs.push(makeCubicSegment(p0, p1, p2, p3));
      }
      cur = next;
      lastQuadCp = qcp;
      lastCubicCp2 = null;
    } else if (t === 'A' || t === 'a') {
      const next: SvgXY = [ox + a[5], oy + a[6]];
      svgArcToSketchSegments(cur, next, a[0], a[1], a[2], a[3], a[4], xf, segs);
      cur = next;
      lastCubicCp2 = null;
      lastQuadCp = null;
    } else if (t === 'Z' || t === 'z') {
      flushSubpath(true);
      cur = subStart;
      lastCubicCp2 = null;
      lastQuadCp = null;
    }
    lastCmd = t;
  }

  flushSubpath(false);
  return chains;
}

function attrNum(
  attrs: Readonly<Record<string, string>>,
  key: string,
  dpi: number,
  userUnitMM: number,
  fallback = 0,
): number {
  const parsed = parseSvgLength(attrs[key], dpi);
  if (!parsed) return fallback;
  if (parsed.unit === 'unitless') return parsed.value;
  return userUnitMM > 1e-12 ? parsed.mm / userUnitMM : parsed.value;
}

function extractGeometryElement(
  node: SvgNode,
  xf: SvgMatrix2D,
  dpi: number,
  userUnitMM: number,
  closeTolMM: number,
  warnings: SvgImportWarning[],
): ExtractedChain[] {
  const id = node.attrs.id;
  const tag = node.tagName;

  if (tag === 'path') {
    const d = node.attrs.d ?? '';
    if (!d.trim()) return [];
    return extractPathChains(d, xf, id, closeTolMM, warnings);
  }

  if (tag === 'rect') {
    const x = attrNum(node.attrs, 'x', dpi, userUnitMM, 0);
    const y = attrNum(node.attrs, 'y', dpi, userUnitMM, 0);
    const w = attrNum(node.attrs, 'width', dpi, userUnitMM, 0);
    const h = attrNum(node.attrs, 'height', dpi, userUnitMM, 0);
    if (!(w > 1e-9 && h > 1e-9)) {
      warnings.push({ code: 'SVG_DEGENERATE_SHAPE', tagName: 'rect', elementId: id, detail: 'Skipped <rect> with non-positive width or height.' });
      return [];
    }
    const rawRx = node.attrs.rx !== undefined ? attrNum(node.attrs, 'rx', dpi, userUnitMM, 0) : null;
    const rawRy = node.attrs.ry !== undefined ? attrNum(node.attrs, 'ry', dpi, userUnitMM, 0) : null;
    let rx = rawRx !== null ? Math.max(0, rawRx) : rawRy !== null ? Math.max(0, rawRy) : 0;
    let ry = rawRy !== null ? Math.max(0, rawRy) : rawRx !== null ? Math.max(0, rawRx) : 0;
    rx = Math.min(rx, w / 2);
    ry = Math.min(ry, h / 2);

    const segs: SvgSketchSegment[] = [];
    if (rx <= 1e-9 || ry <= 1e-9) {
      const c0 = applyXf(xf, [x, y]);
      const c1 = applyXf(xf, [x + w, y]);
      const c2 = applyXf(xf, [x + w, y + h]);
      const c3 = applyXf(xf, [x, y + h]);
      segs.push(
        makeLineSegment(c0, c1),
        makeLineSegment(c1, c2),
        makeLineSegment(c2, c3),
        makeLineSegment(c3, c0),
      );
    } else {
      // Exact rounded rectangle: 4 lines + 4 analytic circular/elliptic corner arcs
      const addLine = (a: SvgXY, b: SvgXY): void => {
        const ta = applyXf(xf, a), tb = applyXf(xf, b);
        if (!pointsClose(ta, tb, 1e-9)) segs.push(makeLineSegment(ta, tb));
      };
      addLine([x + rx, y], [x + w - rx, y]);
      svgArcToSketchSegments([x + w - rx, y], [x + w, y + ry], rx, ry, 0, 0, 1, xf, segs);
      addLine([x + w, y + ry], [x + w, y + h - ry]);
      svgArcToSketchSegments([x + w, y + h - ry], [x + w - rx, y + h], rx, ry, 0, 0, 1, xf, segs);
      addLine([x + w - rx, y + h], [x + rx, y + h]);
      svgArcToSketchSegments([x + rx, y + h], [x, y + h - ry], rx, ry, 0, 0, 1, xf, segs);
      addLine([x, y + h - ry], [x, y + ry]);
      svgArcToSketchSegments([x, y + ry], [x + rx, y], rx, ry, 0, 0, 1, xf, segs);
    }
    return [{ segments: Object.freeze(segs), closed: true, sourceTag: 'rect', sourceId: id }];
  }

  if (tag === 'circle') {
    const cx = attrNum(node.attrs, 'cx', dpi, userUnitMM, 0);
    const cy = attrNum(node.attrs, 'cy', dpi, userUnitMM, 0);
    const r = attrNum(node.attrs, 'r', dpi, userUnitMM, 0);
    if (!(r > 1e-9)) {
      warnings.push({ code: 'SVG_DEGENERATE_SHAPE', tagName: 'circle', elementId: id, detail: 'Skipped <circle> with non-positive radius.' });
      return [];
    }
    const { segments, circle } = ellipseToSketchSegments(cx, cy, r, r, xf);
    return [{ segments: Object.freeze(segments), closed: true, sourceTag: 'circle', sourceId: id, circle }];
  }

  if (tag === 'ellipse') {
    const cx = attrNum(node.attrs, 'cx', dpi, userUnitMM, 0);
    const cy = attrNum(node.attrs, 'cy', dpi, userUnitMM, 0);
    const rx = attrNum(node.attrs, 'rx', dpi, userUnitMM, 0);
    const ry = attrNum(node.attrs, 'ry', dpi, userUnitMM, 0);
    if (!(rx > 1e-9 && ry > 1e-9)) {
      warnings.push({ code: 'SVG_DEGENERATE_SHAPE', tagName: 'ellipse', elementId: id, detail: 'Skipped <ellipse> with non-positive rx or ry.' });
      return [];
    }
    const { segments, circle } = ellipseToSketchSegments(cx, cy, rx, ry, xf);
    return [{ segments: Object.freeze(segments), closed: true, sourceTag: 'ellipse', sourceId: id, circle }];
  }

  if (tag === 'line') {
    const x1 = attrNum(node.attrs, 'x1', dpi, userUnitMM, 0);
    const y1 = attrNum(node.attrs, 'y1', dpi, userUnitMM, 0);
    const x2 = attrNum(node.attrs, 'x2', dpi, userUnitMM, 0);
    const y2 = attrNum(node.attrs, 'y2', dpi, userUnitMM, 0);
    const p0 = applyXf(xf, [x1, y1]);
    const p1 = applyXf(xf, [x2, y2]);
    if (pointsClose(p0, p1, 1e-9)) return [];
    return [{ segments: Object.freeze([makeLineSegment(p0, p1)]), closed: false, sourceTag: 'line', sourceId: id }];
  }

  if (tag === 'polyline' || tag === 'polygon') {
    const nums = parseNumberList(node.attrs.points);
    const pts: SvgXY[] = [];
    for (let k = 0; k + 1 < nums.length; k += 2) {
      pts.push(applyXf(xf, [nums[k], nums[k + 1]]));
    }
    if (pts.length < 2) return [];
    const segs: SvgSketchSegment[] = [];
    for (let k = 0; k + 1 < pts.length; k++) {
      if (!pointsClose(pts[k], pts[k + 1], 1e-9)) segs.push(makeLineSegment(pts[k], pts[k + 1]));
    }
    let closed = tag === 'polygon';
    if (closed) {
      if (!pointsClose(pts[pts.length - 1], pts[0], 1e-9)) {
        segs.push(makeLineSegment(pts[pts.length - 1], pts[0]));
      }
    } else if (segs.length >= 2 && pointsClose(segs[0].start, segs[segs.length - 1].end, closeTolMM)) {
      closed = true;
    }
    if (segs.length === 0) return [];
    return [{ segments: Object.freeze(segs), closed, sourceTag: tag, sourceId: id }];
  }

  return [];
}

// ---------------------------------------------------------------------------------------------------------
// Public entrypoints: `svgToSketchCurves` & `svgToCadPartSketchFeatures`

/**
 * Parse an SVG document string or UTF-8 bytes into exact analytic CAD sketch curves,
 * closed outer/hole profiles, open paths, self-intersection diagnostics, and an explicit
 * unsupported-element report (all coordinates normalized to millimetres).
 */
export function svgToSketchCurves(
  source: string | Uint8Array,
  options: SvgImportOptions = {},
): SvgSketchResult {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  if (source instanceof Uint8Array && source.byteLength > maxBytes) {
    throw svgImportError('BUDGET', `SVG input size (${source.byteLength} bytes) exceeds maxBytes (${maxBytes}).`);
  }
  const text = typeof source === 'string'
    ? source
    : new TextDecoder('utf-8').decode(source);

  if (text.length > maxBytes) {
    throw svgImportError('BUDGET', `SVG input length (${text.length}) exceeds maxBytes (${maxBytes}).`);
  }
  if (!text.trim()) {
    throw svgImportError('EMPTY_INPUT', 'SVG input is empty.');
  }

  const dpi = Number.isFinite(options.dpi) && (options.dpi as number) > 0 ? (options.dpi as number) : DEFAULT_DPI;
  const defaultUnit = options.defaultUnit ?? 'px';
  const extraScale = Number.isFinite(options.scale) && (options.scale as number) > 0 ? (options.scale as number) : 1;
  const flipY = options.flipY !== false;
  const originMode = options.origin ?? 'viewbox';
  const closeTolMM = options.closeToleranceMM ?? DEFAULT_CLOSE_TOL_MM;
  const maxElements = options.maxElements ?? DEFAULT_MAX_ELEMENTS;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxUseDepth = options.maxUseDepth ?? DEFAULT_MAX_USE_DEPTH;
  const maxExpandedNodes =
    typeof options.maxExpandedNodes === 'number' && Number.isFinite(options.maxExpandedNodes) && options.maxExpandedNodes > 0
      ? Math.floor(options.maxExpandedNodes)
      : DEFAULT_MAX_EXPANDED_NODES;

  const warnings: SvgImportWarning[] = [];
  const { root, idMap } = parseSvgXml(text, maxElements, maxDepth, warnings);
  if (!root || root.tagName !== 'svg') {
    throw svgImportError('INVALID_FORMAT', 'Missing root <svg> element.');
  }

  // Resolve SVG units, viewBox, and root transform to CAD millimetres
  const widthLen = parseSvgLength(root.attrs.width, dpi);
  const heightLen = parseSvgLength(root.attrs.height, dpi);
  const vbNums = parseNumberList(root.attrs.viewbox);
  const viewBox: readonly [number, number, number, number] | null =
    vbNums.length === 4 && vbNums[2] > 0 && vbNums[3] > 0
      ? Object.freeze([vbNums[0], vbNums[1], vbNums[2], vbNums[3]] as const)
      : null;

  let scaleXMM: number;
  let scaleYMM: number;
  let offsetXMM = 0;
  let offsetYMM = 0;
  let viewportHeightMM = 0;
  let widthMM: number | null = widthLen ? widthLen.mm : null;
  let heightMM: number | null = heightLen ? heightLen.mm : null;

  if (viewBox) {
    const [, , vbW, vbH] = viewBox;
    const par = (root.attrs.preserveaspectratio ?? 'xMidYMid meet').trim().toLowerCase();
    if (widthMM !== null && heightMM !== null) {
      const sx = widthMM / vbW;
      const sy = heightMM / vbH;
      if (par.startsWith('none')) {
        scaleXMM = sx;
        scaleYMM = sy;
      } else {
        const s = par.includes('slice') ? Math.max(sx, sy) : Math.min(sx, sy);
        scaleXMM = s;
        scaleYMM = s;
        // Compute alignment offset if aspect ratios differ
        const remX = widthMM - vbW * s;
        const remY = heightMM - vbH * s;
        if (par.includes('xmax')) offsetXMM = remX;
        else if (!par.includes('xmin')) offsetXMM = 0.5 * remX;
        if (par.includes('ymax')) offsetYMM = remY;
        else if (!par.includes('ymin')) offsetYMM = 0.5 * remY;
      }
      viewportHeightMM = heightMM;
    } else if (widthMM !== null) {
      scaleXMM = widthMM / vbW;
      scaleYMM = scaleXMM;
      heightMM = vbH * scaleYMM;
      viewportHeightMM = heightMM;
    } else if (heightMM !== null) {
      scaleYMM = heightMM / vbH;
      scaleXMM = scaleYMM;
      widthMM = vbW * scaleXMM;
      viewportHeightMM = heightMM;
    } else {
      const u = unitToMm(defaultUnit, dpi);
      scaleXMM = u;
      scaleYMM = u;
      widthMM = vbW * u;
      heightMM = vbH * u;
      viewportHeightMM = heightMM;
    }
  } else {
    const u = unitToMm(defaultUnit, dpi);
    scaleXMM = u;
    scaleYMM = u;
    viewportHeightMM = heightMM ?? 0;
  }

  scaleXMM *= extraScale;
  scaleYMM *= extraScale;
  offsetXMM *= extraScale;
  offsetYMM *= extraScale;
  viewportHeightMM *= extraScale;
  if (widthMM !== null) widthMM *= extraScale;
  if (heightMM !== null) heightMM *= extraScale;

  const vbMinX = viewBox && originMode === 'viewbox' ? viewBox[0] : 0;
  const vbMinY = viewBox && originMode === 'viewbox' ? viewBox[1] : 0;
  const flipOriginY = flipY ? (originMode === 'viewbox' ? viewportHeightMM : 0) : 0;

  // Map SVG user point (x, y) -> CAD mm
  const rootXf: SvgMatrix2D = flipY
    ? Object.freeze([
        scaleXMM,
        0,
        0,
        -scaleYMM,
        cleanZero(-vbMinX * scaleXMM + offsetXMM),
        cleanZero(flipOriginY + vbMinY * scaleYMM - offsetYMM),
      ] as const)
    : Object.freeze([
        scaleXMM,
        0,
        0,
        scaleYMM,
        cleanZero(-vbMinX * scaleXMM + offsetXMM),
        cleanZero(-vbMinY * scaleYMM + offsetYMM),
      ] as const);

  const elementCounts: Record<string, number> = Object.create(null);
  const unsupportedBuckets = new Map<string, { count: number; ids: string[]; reason: string }>();
  const chains: ExtractedChain[] = [];

  const recordUnsupported = (tagName: string, id: string | undefined, customReason?: string): void => {
    const reason =
      customReason
      ?? UNSUPPORTED_REASON_BY_TAG[tagName]
      ?? (tagName.startsWith('fe')
        ? `Filter primitive <${tagName}> is not supported in CAD sketch import.`
        : `SVG element <${tagName}> is not supported for native sketch geometry.`);
    let bucket = unsupportedBuckets.get(tagName);
    if (!bucket) {
      bucket = { count: 0, ids: [], reason };
      unsupportedBuckets.set(tagName, bucket);
    }
    bucket.count++;
    if (id) bucket.ids.push(id);
    warnings.push({
      code: 'SVG_UNSUPPORTED_ELEMENT',
      tagName,
      elementId: id,
      detail: reason,
    });
    if (options.strict) {
      throw svgImportError('UNSUPPORTED', `<${tagName}>: ${reason}`);
    }
  };

  const userUnitMM = scaleXMM / extraScale;

  const auditDefsUnsupported = (defsNode: SvgNode): void => {
    for (const child of defsNode.children) {
      const t = child.tagName;
      if (IGNORED_METADATA_TAGS.has(t) || GEOMETRY_TAGS.has(t) || CONTAINER_TAGS.has(t) || t === 'symbol' || t === 'use') {
        continue;
      }
      elementCounts[t] = (elementCounts[t] ?? 0) + 1;
      recordUnsupported(t, child.attrs.id);
    }
  };

  let expandedVisits = 0;
  const visit = (node: SvgNode, parentXf: SvgMatrix2D, useStack: Set<string>, useDepth: number): void => {
    if (++expandedVisits > maxExpandedNodes) {
      throw svgImportError(
        'BUDGET',
        `SVG <use>/element expansion exceeded maxExpandedNodes (${maxExpandedNodes}).`,
      );
    }
    const tag = node.tagName;
    elementCounts[tag] = (elementCounts[tag] ?? 0) + 1;

    if (IGNORED_METADATA_TAGS.has(tag)) return;
    if (DEFS_TAGS.has(tag)) {
      if (tag === 'defs') auditDefsUnsupported(node);
      return;
    }
    if (isHiddenElement(node.attrs)) return;

    const localXf = parseSvgTransform(node.attrs.transform, detail => {
      warnings.push({ code: 'SVG_MALFORMED_TRANSFORM', tagName: tag, elementId: node.attrs.id, detail });
    });
    const curXf = mulXf(parentXf, localXf);

    if (CONTAINER_TAGS.has(tag)) {
      // Nested <svg x="..." y="..."> offset support
      let innerXf = curXf;
      if (tag === 'svg' && node !== root) {
        const ox = attrNum(node.attrs, 'x', dpi, userUnitMM, 0);
        const oy = attrNum(node.attrs, 'y', dpi, userUnitMM, 0);
        if (ox !== 0 || oy !== 0) {
          innerXf = mulXf(curXf, [1, 0, 0, 1, ox, oy]);
        }
      }
      for (const child of node.children) {
        visit(child, innerXf, useStack, useDepth);
      }
      return;
    }

    if (tag === 'use') {
      const rawHref = (node.attrs.href ?? node.attrs['xlink:href'] ?? '').trim();
      if (!rawHref) {
        recordUnsupported('use', node.attrs.id, '<use> missing href/xlink:href target.');
        return;
      }
      if (!rawHref.startsWith('#')) {
        warnings.push({
          code: 'SVG_EXTERNAL_USE',
          tagName: 'use',
          elementId: node.attrs.id,
          detail: `External <use href="${rawHref}"> cannot be fetched during offline SVG sketch import.`,
        });
        recordUnsupported('use', node.attrs.id, `External <use href="${rawHref}"> is unsupported.`);
        return;
      }
      const targetId = rawHref.slice(1);
      const target = idMap.get(targetId);
      if (!target) {
        warnings.push({
          code: 'SVG_UNRESOLVED_USE',
          tagName: 'use',
          elementId: node.attrs.id,
          detail: `<use href="${rawHref}"> target "#${targetId}" was not found in document.`,
        });
        recordUnsupported('use', node.attrs.id, `Unresolved <use href="${rawHref}"> target.`);
        return;
      }
      if (useStack.has(targetId) || useDepth >= maxUseDepth) {
        warnings.push({
          code: 'SVG_USE_CYCLE',
          tagName: 'use',
          elementId: node.attrs.id,
          detail: `Circular or overly deep <use href="${rawHref}"> reference skipped.`,
        });
        return;
      }
      const ux = attrNum(node.attrs, 'x', dpi, userUnitMM, 0);
      const uy = attrNum(node.attrs, 'y', dpi, userUnitMM, 0);
      const useXf = ux !== 0 || uy !== 0 ? mulXf(curXf, [1, 0, 0, 1, ux, uy]) : curXf;
      useStack.add(targetId);
      if (target.tagName === 'symbol' || target.tagName === 'defs') {
        for (const child of target.children) visit(child, useXf, useStack, useDepth + 1);
      } else {
        visit(target, useXf, useStack, useDepth + 1);
      }
      useStack.delete(targetId);
      return;
    }

    if (GEOMETRY_TAGS.has(tag)) {
      const extracted = extractGeometryElement(node, curXf, dpi, userUnitMM, closeTolMM, warnings);
      for (const ch of extracted) chains.push(ch);
      return;
    }

    // Any other tag (text, image, filter, clipPath, mask, foreignObject, gradient, script, style, animate...)
    recordUnsupported(tag, node.attrs.id);
  };

  visit(root, rootXf, new Set(), 0);

  // Build curves, closed loops, open paths, self-intersection diagnostics, and outer/hole profiles
  const curves: SvgSketchCurve[] = [];
  const rawClosed: {
    segments: readonly SvgSketchSegment[];
    signedArea: number;
    area: number;
    sourceTag: string;
    sourceId?: string;
    bounds: SvgBounds;
    poly: SvgXY[];
    selfIntersecting: boolean;
  }[] = [];
  const openPaths: SvgSketchPath[] = [];
  const selfIntersections: SvgSelfIntersection[] = [];

  for (const ch of chains) {
    if (ch.circle) {
      curves.push(Object.freeze({
        kind: 'circle' as const,
        sourceTag: ch.sourceTag,
        ...(ch.sourceId ? { sourceId: ch.sourceId } : {}),
        center: ch.circle.center,
        radius: ch.circle.radius,
        closed: true as const,
      }));
    } else {
      for (const s of ch.segments) {
        if (s.kind === 'line') {
          curves.push(Object.freeze({
            kind: 'line' as const,
            sourceTag: ch.sourceTag,
            ...(ch.sourceId ? { sourceId: ch.sourceId } : {}),
            start: s.start,
            end: s.end,
            closed: false as const,
          }));
        } else if (s.kind === 'arc') {
          const r = Math.hypot(s.start[0] - s.center[0], s.start[1] - s.center[1]);
          curves.push(Object.freeze({
            kind: 'arc' as const,
            sourceTag: ch.sourceTag,
            ...(ch.sourceId ? { sourceId: ch.sourceId } : {}),
            center: s.center,
            radius: r,
            start: s.start,
            end: s.end,
            direction: s.direction,
            closed: false as const,
          }));
        } else {
          curves.push(Object.freeze({
            kind: 'nurbs' as const,
            sourceTag: ch.sourceTag,
            ...(ch.sourceId ? { sourceId: ch.sourceId } : {}),
            start: s.start,
            end: s.end,
            degree: s.degree,
            knots: s.knots,
            controlPoints: s.controlPoints,
            ...(s.weights ? { weights: s.weights } : {}),
            closed: false,
          }));
        }
      }
    }

    const bounds = computeSegmentsBounds(ch.segments);
    const poly = sampleChainPolyline(ch.segments, ch.closed, 20);
    const selfHit = detectPolylineSelfIntersection(poly, ch.closed);

    if (ch.closed) {
      const signed = signedAreaOfLoop(ch.segments);
      const area = Math.abs(signed);
      if (!selfHit && area <= 1e-10) {
        warnings.push({
          code: 'SVG_DEGENERATE_SHAPE',
          tagName: ch.sourceTag,
          elementId: ch.sourceId,
          detail: `Skipped degenerate zero-area closed loop from <${ch.sourceTag}>.`,
        });
        continue;
      }
      const loopIdx = rawClosed.length;
      if (selfHit) {
        selfIntersections.push(Object.freeze({
          kind: 'self-intersection' as const,
          loopIndex: loopIdx,
          point: selfHit,
          ...(ch.sourceId ? { sourceId: ch.sourceId } : {}),
        }));
        warnings.push({
          code: 'SVG_SELF_INTERSECTION',
          tagName: ch.sourceTag,
          elementId: ch.sourceId,
          detail: `Closed loop #${loopIdx} from <${ch.sourceTag}> self-intersects near (${selfHit[0].toFixed(3)}, ${selfHit[1].toFixed(3)}) mm.`,
        });
      }
      rawClosed.push({
        segments: ch.segments,
        signedArea: signed,
        area,
        sourceTag: ch.sourceTag,
        sourceId: ch.sourceId,
        bounds,
        poly,
        selfIntersecting: selfHit !== null,
      });
    } else {
      if (selfHit) {
        selfIntersections.push(Object.freeze({
          kind: 'self-intersection' as const,
          loopIndex: -1,
          point: selfHit,
          ...(ch.sourceId ? { sourceId: ch.sourceId } : {}),
        }));
        warnings.push({
          code: 'SVG_SELF_INTERSECTION',
          tagName: ch.sourceTag,
          elementId: ch.sourceId,
          detail: `Open path from <${ch.sourceTag}> self-intersects near (${selfHit[0].toFixed(3)}, ${selfHit[1].toFixed(3)}) mm.`,
        });
      }
      openPaths.push(Object.freeze({
        segments: ch.segments,
        sourceTag: ch.sourceTag,
        ...(ch.sourceId ? { sourceId: ch.sourceId } : {}),
        bounds,
        selfIntersecting: selfHit !== null,
      }));
    }
  }

  // Pairwise loop-loop boundary crossing checks
  const crossedLoops = new Set<number>();
  for (let i = 0; i < rawClosed.length; i++) {
    for (let j = i + 1; j < rawClosed.length; j++) {
      if (!boundsOverlap(rawClosed[i].bounds, rawClosed[j].bounds)) continue;
      const crossPt = detectTwoPolygonsCrossing(rawClosed[i].poly, rawClosed[j].poly);
      if (crossPt) {
        crossedLoops.add(i);
        crossedLoops.add(j);
        selfIntersections.push(Object.freeze({
          kind: 'loop-crossing' as const,
          loopIndex: i,
          otherLoopIndex: j,
          point: crossPt,
          ...(rawClosed[i].sourceId ? { sourceId: rawClosed[i].sourceId } : {}),
        }));
        warnings.push({
          code: 'SVG_LOOP_CROSSING',
          tagName: rawClosed[i].sourceTag,
          elementId: rawClosed[i].sourceId,
          detail: `Closed loops #${i} and #${j} cross near (${crossPt[0].toFixed(3)}, ${crossPt[1].toFixed(3)}) mm.`,
        });
      }
    }
  }

  // Classify outer vs hole via containment depth (even depth = outer CCW, odd depth = hole CW)
  const parentOf: (number | null)[] = new Array(rawClosed.length).fill(null);
  const depthOf: number[] = new Array(rawClosed.length).fill(0);
  for (let i = 0; i < rawClosed.length; i++) {
    const samplePt = rawClosed[i].poly[0];
    let depth = 0;
    let bestParent: number | null = null;
    let bestParentArea = Infinity;
    for (let j = 0; j < rawClosed.length; j++) {
      if (i === j) continue;
      if (rawClosed[j].area <= rawClosed[i].area + 1e-9) continue;
      if (!boundsOverlap(rawClosed[i].bounds, rawClosed[j].bounds)) continue;
      if (pointInPolygon2D(samplePt, rawClosed[j].poly)) {
        depth++;
        if (rawClosed[j].area < bestParentArea) {
          bestParentArea = rawClosed[j].area;
          bestParent = j;
        }
      }
    }
    depthOf[i] = depth;
    parentOf[i] = bestParent;
  }

  const loops: SvgSketchLoop[] = rawClosed.map((item, idx) => {
    const isHole = depthOf[idx] % 2 === 1;
    const role: 'outer' | 'hole' = isHole ? 'hole' : 'outer';
    const desiredPositive = !isHole;
    const orientedSegs = (item.signedArea >= 0) === desiredPositive
      ? item.segments
      : reverseLoop(item.segments);
    const orientedSigned = desiredPositive ? item.area : -item.area;
    return Object.freeze({
      segments: orientedSegs,
      signedArea: orientedSigned,
      area: item.area,
      orientation: isHole ? ('cw' as const) : ('ccw' as const),
      role,
      parentLoopIndex: parentOf[idx],
      sourceTag: item.sourceTag,
      ...(item.sourceId ? { sourceId: item.sourceId } : {}),
      bounds: item.bounds,
      selfIntersecting: item.selfIntersecting || crossedLoops.has(idx),
    });
  });

  // Group each outer loop with its immediate hole children into `profiles`
  const profiles: SvgSketchProfile[] = [];
  for (let i = 0; i < loops.length; i++) {
    if (loops[i].role !== 'outer') continue;
    const holes: (readonly SvgSketchSegment[])[] = [];
    const sourceIds: string[] = [];
    if (loops[i].sourceId) sourceIds.push(loops[i].sourceId!);
    let netArea = loops[i].area;
    let anySelf = loops[i].selfIntersecting;
    for (let j = 0; j < loops.length; j++) {
      if (loops[j].role === 'hole' && loops[j].parentLoopIndex === i) {
        holes.push(loops[j].segments);
        netArea -= loops[j].area;
        if (loops[j].selfIntersecting) anySelf = true;
        if (loops[j].sourceId && !sourceIds.includes(loops[j].sourceId!)) {
          sourceIds.push(loops[j].sourceId!);
        }
      }
    }
    profiles.push(Object.freeze({
      outer: loops[i].segments,
      holes: Object.freeze(holes),
      netArea: Math.max(0, netArea),
      bounds: loops[i].bounds,
      sourceIds: Object.freeze(sourceIds),
      selfIntersecting: anySelf,
    }));
  }

  // Overall geometry bounds
  let overallBounds: SvgBounds | null = null;
  const allBoxes = [...loops.map(l => l.bounds), ...openPaths.map(p => p.bounds)];
  if (allBoxes.length > 0) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const b of allBoxes) {
      if (b.min[0] < minX) minX = b.min[0];
      if (b.min[1] < minY) minY = b.min[1];
      if (b.max[0] > maxX) maxX = b.max[0];
      if (b.max[1] > maxY) maxY = b.max[1];
    }
    overallBounds = Object.freeze({
      min: Object.freeze([cleanZero(minX), cleanZero(minY)] as const),
      max: Object.freeze([cleanZero(maxX), cleanZero(maxY)] as const),
    });
  }

  const unsupportedElements: SvgUnsupportedElement[] = [...unsupportedBuckets.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([tagName, b]) => Object.freeze({
      tagName,
      count: b.count,
      ids: Object.freeze(b.ids),
      reason: b.reason,
    }));

  const report: SvgImportReport = Object.freeze({
    contract: SVG_IMPORTER_VERSION,
    units: Object.freeze({
      declaredWidthUnit: widthLen?.unit ?? null,
      declaredHeightUnit: heightLen?.unit ?? null,
      widthMM,
      heightMM,
      viewBox,
      dpi,
      scaleXMM,
      scaleYMM,
      flipY,
    }),
    elementCounts: Object.freeze(elementCounts),
    closedLoopCount: loops.length,
    profileCount: profiles.length,
    openPathCount: openPaths.length,
    unsupportedElements: Object.freeze(unsupportedElements),
    selfIntersections: Object.freeze(selfIntersections),
    bounds: overallBounds,
  });

  return Object.freeze({
    units: 'mm' as const,
    curves: Object.freeze(curves),
    loops: Object.freeze(loops),
    openPaths: Object.freeze(openPaths),
    profiles: Object.freeze(profiles),
    warnings: Object.freeze(warnings),
    report,
  });
}

/**
 * Convert an imported `SvgSketchResult` (or raw SVG text) directly into native `CadPartFeature`
 * sketch features (`kind: 'sketch', profile: 'loop'`) ready for `evaluateCadPart` + `extrude`/`revolve`.
 */
export function svgToCadPartSketchFeatures(
  input: SvgSketchResult | string | Uint8Array,
  options: {
    readonly idPrefix?: string;
    readonly plane?: SvgPartSketchFeature['plane'];
    readonly combineRegions?: boolean;
    readonly importOptions?: SvgImportOptions;
  } = {},
): {
  readonly features: readonly SvgPartSketchFeature[];
  readonly sketch: SvgSketchResult;
} {
  const sketch = typeof input === 'string' || input instanceof Uint8Array
    ? svgToSketchCurves(input, options.importOptions)
    : input;
  const prefix = options.idPrefix ?? 'svg_sketch';
  if (options.combineRegions && sketch.profiles.length > 0) {
    const first = sketch.profiles[0];
    const extraRegions = sketch.profiles.slice(1).map(p => p.outer);
    const allHoles = sketch.profiles.flatMap(p => p.holes);
    const combined: SvgPartSketchFeature = Object.freeze({
      id: prefix,
      kind: 'sketch' as const,
      profile: 'loop' as const,
      segments: first.outer,
      ...(extraRegions.length > 0 ? { regions: Object.freeze(extraRegions) } : {}),
      ...(allHoles.length > 0 ? { holes: Object.freeze(allHoles) } : {}),
      ...(options.plane ? { plane: options.plane } : {}),
    });
    return Object.freeze({ features: Object.freeze([combined]), sketch });
  }
  const features: SvgPartSketchFeature[] = sketch.profiles.map((prof, idx) => Object.freeze({
    id: sketch.profiles.length === 1 ? prefix : `${prefix}_${idx + 1}`,
    kind: 'sketch' as const,
    profile: 'loop' as const,
    segments: prof.outer,
    ...(prof.holes.length > 0 ? { holes: prof.holes } : {}),
    ...(options.plane ? { plane: options.plane } : {}),
  }));
  return Object.freeze({ features: Object.freeze(features), sketch });
}
