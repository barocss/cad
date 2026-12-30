import type { ProjectedCurve } from '@barocss/cad';
import { isBreakLineEdge } from './break-view.js';
import { explodeTrailLineStyle, isExplodeTrailEdge, isPhantomOverlayEdge } from './overlay.js';
import { validateCurve } from './curves.js';
import { faceGuideStrokes, type FaceGuideStyle } from './face-guide-strokes.js';
import type { ProjectedFill } from './fill-visibility.js';
import { checkedProjectedFills } from './fill-selection.js';
import type { ProjectionDocument } from './project.js';
import { compileSectionViewCallouts, type CompiledSectionCallouts } from './section-views.js';
import {
  compileShopAnnotations,
  type CompiledShopAnnotations,
  type ShopAnnotationLayer,
  type ShopStrokeDash,
} from './shop-annotations.js';
import {
  DEFAULT_FRACTIONAL_INCH_DENOMINATOR,
  MM_PER_INCH,
  computeSheetLayout,
  convertLengthFromMm,
  detectAutoCenterlines,
  formatBomRowCells,
  formatDimensionLength,
  formatDisplayLength,
  formatDisplayMass,
  generateSectionHatchSegments,
  orderProjectionEdges,
  partitionTitleBlockCustomFields,
  projectionSymbolGeometry,
  resolveDimensionTextHeightMm,
  resolveFractionalInchDenominator,
  resolveLinearDrawingDimension,
  resolveSheetInput,
  transformViewPoint,
  truncateDrawingText,
  wrapDrawingNoteLines,
  type DrawingBalloon,
  type DrawingBomRow,
  type DrawingCenterline,
  type DrawingDetailView,
  type DrawingDimension,
  type DrawingDimensionFormat,
  type DrawingDisplayUnit,
  type DrawingGdtKind,
  type DrawingPmiAnnotation,
  type DrawingProjectionAngle,
  type DrawingSectionHatch,
  type DrawingSheetInput,
  type DrawingTitleBlock,
  type DrawingTitleBlockCustomField,
  type FractionalInchDenominator,
  type ResolvedDrawingBalloon,
  type SheetDetailPlacement,
  type SheetLayout,
  type SheetLayoutOptions,
  type SheetRect,
  type SheetViewPlacement,
} from './sheet-layout.js';

export {
  DEFAULT_DIMENSION_TEXT_HEIGHT_MM,
  DEFAULT_FRACTIONAL_INCH_DENOMINATOR,
  DEFAULT_SHEET_VIEW_LABELS,
  GRAMS_PER_POUND,
  ISO_128_HATCH_PRESETS,
  MAX_DIMENSION_TEXT_HEIGHT_MM,
  MIN_DIMENSION_TEXT_HEIGHT_MM,
  MM_PER_INCH,
  SHEET_SIZES_MM,
  STANDARD_SCALES,
  computeSheetLayout,
  convertLengthFromMm,
  detectAutoCenterlines,
  detectSilhouetteExtrema,
  drawingPmiFromStepSemanticReport,
  formatBomRowCells,
  formatDimensionLength,
  formatDisplayLength,
  formatDisplayMass,
  formatFractionalInches,
  formatScaleLabel,
  generateSectionHatchSegments,
  layoutDrawingBalloons,
  overallHeightDimensionForProjection,
  parseDrawingScale,
  partitionTitleBlockCustomFields,
  projectionSymbolGeometry,
  resolveDimensionTextHeightMm,
  resolveFractionalInchDenominator,
  resolveLinearDrawingDimension,
  resolveSheetSizeMm,
  wrapDrawingNoteLines,
  type CustomSheetSize,
  type DrawingBalloon,
  type DrawingBomRow,
  type DrawingCenterline,
  type DrawingDetailView,
  type DrawingDimensionFormat,
  type DrawingNote,
  type FractionalInchDenominator,
  type DrawingDimension,
  type DrawingDisplayUnit,
  type DrawingGdtKind,
  type DrawingPmiAnnotation,
  type DrawingProjectionAngle,
  type DrawingSectionHatch,
  type DrawingSheetInput,
  type DrawingTitleBlock,
  type DrawingTitleBlockCustomField,
  type DrawingTitleBlockFieldToggles,
  type HatchStrokeSegment,
  type ResolvedDrawingBalloon,
  type ResolvedLinearDimension,
  type SectionHatchMaterial,
  type SectionHatchPatternSpec,
  type SheetDetailPlacement,
  type SheetDimensionsMm,
  type SheetLayout,
  type SheetLayoutOptions,
  type SheetOrientation,
  type SheetRect,
  type SheetSize,
  type SheetSizeName,
  type SilhouetteExtremaReport,
  type SilhouetteExtremum,
  type StepSemanticPmiLike,
  type SheetViewPlacement,
} from './sheet-layout.js';

export const PDF_WRITER_VERSION = 'barocss-projection-pdf-v1';
export const ENGINEERING_REPORT_PDF_VERSION = 'barocss-engineering-report-pdf-v1';

const MM_TO_PT = 72 / 25.4;
const PDF_HEADER_BYTES = /*#__PURE__*/ Object.freeze([
  0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, // %PDF-1.4\n
  0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a, // binary comment marker
]);

interface RgbTriple {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

const PDF_COLORS = /*#__PURE__*/ Object.freeze({
  border: /*#__PURE__*/ Object.freeze({ r: 0.08, g: 0.1, b: 0.14 }),
  visible: /*#__PURE__*/ Object.freeze({ r: 0.06, g: 0.09, b: 0.14 }),
  hidden: /*#__PURE__*/ Object.freeze({ r: 0.42, g: 0.46, b: 0.52 }),
  center: /*#__PURE__*/ Object.freeze({ r: 0.12, g: 0.42, b: 0.72 }),
  phantom: /*#__PURE__*/ Object.freeze({ r: 0.22, g: 0.36, b: 0.56 }),
  dim: /*#__PURE__*/ Object.freeze({ r: 0.1, g: 0.34, b: 0.24 }),
  hatch: /*#__PURE__*/ Object.freeze({ r: 0.34, g: 0.38, b: 0.44 }),
  faceGuide: /*#__PURE__*/ Object.freeze({ r: 0.62, g: 0.66, b: 0.72 }),
  breakLine: /*#__PURE__*/ Object.freeze({ r: 0.2, g: 0.25, b: 0.33 }),
  cellFrame: /*#__PURE__*/ Object.freeze({ r: 0.82, g: 0.85, b: 0.89 }),
  titleBg: /*#__PURE__*/ Object.freeze({ r: 0.96, g: 0.97, b: 0.98 }),
  labelText: /*#__PURE__*/ Object.freeze({ r: 0.22, g: 0.26, b: 0.32 }),
  mutedText: /*#__PURE__*/ Object.freeze({ r: 0.42, g: 0.46, b: 0.52 }),
  headerDark: /*#__PURE__*/ Object.freeze({ r: 0.09, g: 0.13, b: 0.2 }),
  white: /*#__PURE__*/ Object.freeze({ r: 1, g: 1, b: 1 }),
  passFill: /*#__PURE__*/ Object.freeze({ r: 0.11, g: 0.56, b: 0.32 }),
  warnFill: /*#__PURE__*/ Object.freeze({ r: 0.82, g: 0.52, b: 0.08 }),
  failFill: /*#__PURE__*/ Object.freeze({ r: 0.78, g: 0.16, b: 0.18 }),
  infoFill: /*#__PURE__*/ Object.freeze({ r: 0.18, g: 0.44, b: 0.76 }),
  passTint: /*#__PURE__*/ Object.freeze({ r: 0.91, g: 0.98, b: 0.94 }),
  warnTint: /*#__PURE__*/ Object.freeze({ r: 0.99, g: 0.96, b: 0.88 }),
  failTint: /*#__PURE__*/ Object.freeze({ r: 0.99, g: 0.91, b: 0.91 }),
});

const PDF_LINE_WIDTHS_MM = /*#__PURE__*/ Object.freeze({
  border: 0.5,
  titleGrid: 0.25,
  visible: 0.35,
  hidden: 0.18,
  center: 0.18,
  phantom: 0.25,
  dim: 0.18,
  hatch: 0.15,
  faceGuide: 0.15,
  breakLine: 0.18,
  cellFrame: 0.15,
});

const DASH_PATTERNS_PT = /*#__PURE__*/ Object.freeze({
  solid: '[] 0 d',
  hidden: '[4 3] 0 d',
  center: '[8 2 1.5 2] 0 d',
  phantom: '[10 1.5 1.5 1.5 1.5 1.5] 0 d',
});

const BOM_COLUMN_RATIOS: readonly number[] = /*#__PURE__*/ Object.freeze([0.09, 0.22, 0.34, 0.15, 0.09, 0.11]);
const BOM_HEADERS_MM: readonly string[] = /*#__PURE__*/ Object.freeze(['ITEM', 'PART NO.', 'DESCRIPTION', 'MATERIAL', 'QTY', 'MASS (g)']);
const BOM_HEADERS_IN: readonly string[] = /*#__PURE__*/ Object.freeze(['ITEM', 'PART NO.', 'DESCRIPTION', 'MATERIAL', 'QTY', 'MASS (lb)']);
const PMI_COLUMN_RATIOS: readonly number[] = /*#__PURE__*/ Object.freeze([0.11, 0.28, 0.27, 0.14, 0.20]);
const PMI_HEADERS: readonly string[] = /*#__PURE__*/ Object.freeze(['SYM', 'PMI / GD&T', 'SPECIFICATION', 'DATUMS', 'TARGET FACE']);
const REPORT_KPI_RATIOS: readonly number[] = /*#__PURE__*/ Object.freeze([0.16, 0.32, 0.2, 0.18, 0.14]);
const REPORT_KPI_HEADERS: readonly string[] = /*#__PURE__*/ Object.freeze(['CATEGORY', 'METRIC', 'MEASURED', 'LIMIT', 'STATUS']);
const REPORT_BC_RATIOS: readonly number[] = /*#__PURE__*/ Object.freeze([0.18, 0.28, 0.54]);
const REPORT_BC_HEADERS: readonly string[] = /*#__PURE__*/ Object.freeze(['TYPE', 'LABEL', 'SPECIFICATION']);
const REPORT_STRESS_PALETTE: readonly RgbTriple[] = /*#__PURE__*/ Object.freeze([
  /*#__PURE__*/ Object.freeze({ r: 0.16, g: 0.48, b: 0.84 }),
  /*#__PURE__*/ Object.freeze({ r: 0.16, g: 0.66, b: 0.54 }),
  /*#__PURE__*/ Object.freeze({ r: 0.86, g: 0.68, b: 0.14 }),
  /*#__PURE__*/ Object.freeze({ r: 0.88, g: 0.38, b: 0.12 }),
  /*#__PURE__*/ Object.freeze({ r: 0.78, g: 0.16, b: 0.18 }),
]);

const WINANSI_SPECIAL_OCTAL: Readonly<Record<number, string>> = /*#__PURE__*/ Object.freeze({
  0x00b0: '\\260', // °
  0x00b1: '\\261', // ±
  0x00d7: '\\327', // ×
  0x00d8: '\\330', // Ø
  0x00f8: '\\370', // ø
  0x2013: '\\226', // –
  0x2014: '\\227', // —
  0x2022: '\\225', // •
});

export interface PdfRenderOptions extends SheetLayoutOptions {
  /** Include dashed hidden edges. Default: `true`. */
  readonly hiddenLines?: boolean;
  /** Sparse shape hints by default; `'continuous'` displays all face-guide curves. */
  readonly faceGuideStyle?: FaceGuideStyle;
  /** Render vector face fills beneath edges when present on projection views. Default: `true`. */
  readonly fills?: boolean;
  /** Automatically emit crosshair centerlines for circular holes/bosses. Default: `true`. */
  readonly autoCenterlines?: boolean;
  /** Additional explicit engineering dimensions (model mm). */
  readonly dimensions?: readonly DrawingDimension[];
  /** Additional explicit centerlines (model mm). */
  readonly centerlines?: readonly DrawingCenterline[];
  /** Additional explicit section hatches (model mm). */
  readonly sectionHatches?: readonly DrawingSectionHatch[];
  /** Optional magnified circular/rectangular detail views cropped from parent views. */
  readonly details?: readonly DrawingDetailView[];
  /** Optional assembly balloon callouts linked to BOM items. */
  readonly balloons?: readonly DrawingBalloon[];
}

export interface PdfRenderStats {
  readonly visiblePaths: number;
  readonly hiddenPaths: number;
  readonly centerlinePaths: number;
  readonly dimensionCount: number;
  readonly hatchLines: number;
  readonly fillPolygons: number;
  readonly bomRows: number;
  readonly detailViews: number;
  readonly balloons: number;
  readonly pmiCount: number;
  /** Count of characters that could not be encoded in WinAnsi or CJK CID fonts and fell back to `'?'`. */
  readonly substitutedChars: number;
  readonly byteLength: number;
}

export interface PdfRenderResult {
  readonly contract: typeof PDF_WRITER_VERSION;
  readonly bytes: Uint8Array;
  readonly text: string;
  readonly widthPt: number;
  readonly heightPt: number;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly scale: number;
  readonly scaleLabel: string;
  readonly viewCount: number;
  readonly layout: SheetLayout;
  readonly stats: PdfRenderStats;
}

function fmt(n: number): string {
  if (!Number.isFinite(n)) {
    throw new Error(`PDF writer encountered non-finite coordinate (${n}).`);
  }
  const clean = Math.abs(n) < 1e-9 ? 0 : n;
  const s = clean.toFixed(4).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
}

function pt(mm: number): string {
  return fmt(mm * MM_TO_PT);
}

function pdfRgbStroke(c: RgbTriple): string {
  return `${fmt(c.r)} ${fmt(c.g)} ${fmt(c.b)} RG`;
}

function pdfRgbFill(c: RgbTriple): string {
  return `${fmt(c.r)} ${fmt(c.g)} ${fmt(c.b)} rg`;
}

function parseHexColor(hex: string): RgbTriple | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1];
  if (h.length === 3) {
    return {
      r: parseInt(h[0] + h[0], 16) / 255,
      g: parseInt(h[1] + h[1], 16) / 255,
      b: parseInt(h[2] + h[2], 16) / 255,
    };
  }
  return {
    r: parseInt(h.slice(0, 2), 16) / 255,
    g: parseInt(h.slice(2, 4), 16) / 255,
    b: parseInt(h.slice(4, 6), 16) / 255,
  };
}

function isWinAnsiCode(code: number): boolean {
  return (code >= 0x20 && code <= 0x7e) || WINANSI_SPECIAL_OCTAL[code] !== undefined || (code >= 0xa0 && code <= 0xff);
}

function isCjkCidCode(code: number): boolean {
  return (
    (code >= 0xac00 && code <= 0xd7a3) || // Hangul Syllables
    (code >= 0x1100 && code <= 0x11ff) || // Hangul Jamo
    (code >= 0x3130 && code <= 0x318f) || // Hangul Compatibility Jamo
    (code >= 0x3000 && code <= 0x30ff) || // CJK Symbols, Hiragana, Katakana
    (code >= 0x3400 && code <= 0x4dbf) || // CJK Unified Ideographs Ext A
    (code >= 0x4e00 && code <= 0x9fff) || // CJK Unified Ideographs
    (code >= 0xf900 && code <= 0xfaff) || // CJK Compatibility Ideographs
    (code >= 0xff00 && code <= 0xffef) // Halfwidth and Fullwidth Forms
  );
}

function pdfUtf16BeHex(text: string, withBom = false): string {
  let out = withBom ? '<FEFF' : '<';
  for (let i = 0; i < text.length; i++) {
    out += text.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0');
  }
  return out + '>';
}

function pdfLiteralWithCount(text: string): { readonly literal: string; readonly substituted: number } {
  let out = '(';
  let substituted = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code === 0x28) out += '\\(';
    else if (code === 0x29) out += '\\)';
    else if (code === 0x5c) out += '\\\\';
    else if (code >= 0x20 && code <= 0x7e) out += ch;
    else if (WINANSI_SPECIAL_OCTAL[code] !== undefined) out += WINANSI_SPECIAL_OCTAL[code];
    else if (code >= 0xa0 && code <= 0xff) out += '\\' + code.toString(8).padStart(3, '0');
    else {
      out += '?';
      substituted++;
    }
  }
  return { literal: out + ')', substituted };
}

function pdfInfoString(text: string): string {
  for (const ch of text) {
    if (!isWinAnsiCode(ch.codePointAt(0)!)) {
      return pdfUtf16BeHex(text, true);
    }
  }
  return pdfLiteralWithCount(text).literal;
}

function approxTextWidthMm(text: string, fontSizePt: number): number {
  let units = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    units += isCjkCidCode(code) ? 0.95 : 0.54;
  }
  return (units * fontSizePt) / MM_TO_PT;
}

class PdfContentStream {
  private readonly ops: string[] = [];
  substitutedChars = 0;

  raw(line: string): void {
    this.ops.push(line);
  }

  save(): void {
    this.ops.push('q');
  }

  restore(): void {
    this.ops.push('Q');
  }

  setStroke(color: RgbTriple, widthMm: number, dash: string = DASH_PATTERNS_PT.solid): void {
    this.ops.push(`${pdfRgbStroke(color)} ${pt(widthMm)} w 1 J 1 j ${dash}`);
  }

  setFill(color: RgbTriple): void {
    this.ops.push(pdfRgbFill(color));
  }

  lineMm(ax: number, ay: number, bx: number, by: number): void {
    this.ops.push(`${pt(ax)} ${pt(ay)} m ${pt(bx)} ${pt(by)} l S`);
  }

  rectStrokeMm(r: SheetRect): void {
    this.ops.push(`${pt(r.x)} ${pt(r.y)} ${pt(r.width)} ${pt(r.height)} re S`);
  }

  rectFillMm(r: SheetRect): void {
    this.ops.push(`${pt(r.x)} ${pt(r.y)} ${pt(r.width)} ${pt(r.height)} re f`);
  }

  rectMm(x: number, y: number, width: number, height: number, fill = false): void {
    this.ops.push(`${pt(x)} ${pt(y)} ${pt(width)} ${pt(height)} re ${fill ? 'f' : 'S'}`);
  }

  fillRectMm(x: number, y: number, width: number, height: number, color: RgbTriple): void {
    this.setFill(color);
    this.rectMm(x, y, width, height, true);
  }

  polylineMm(points: readonly (readonly [number, number])[], closed = false): void {
    if (points.length < 2) return;
    const parts: string[] = [`${pt(points[0][0])} ${pt(points[0][1])} m`];
    for (let i = 1; i < points.length; i++) {
      parts.push(`${pt(points[i][0])} ${pt(points[i][1])} l`);
    }
    parts.push(closed ? 'h S' : 'S');
    this.ops.push(parts.join(' '));
  }

  fillPolygonEvenOddMm(rings: readonly (readonly (readonly [number, number])[])[]): void {
    const parts: string[] = [];
    for (const ring of rings) {
      if (ring.length < 3) continue;
      parts.push(`${pt(ring[0][0])} ${pt(ring[0][1])} m`);
      for (let i = 1; i < ring.length; i++) {
        parts.push(`${pt(ring[i][0])} ${pt(ring[i][1])} l`);
      }
      parts.push('h');
    }
    if (parts.length > 0) {
      parts.push('f*');
      this.ops.push(parts.join(' '));
    }
  }

  private circlePathOps(cx: number, cy: number, r: number): string[] {
    const k = 0.5522847498307936 * r;
    return [
      `${pt(cx + r)} ${pt(cy)} m`,
      `${pt(cx + r)} ${pt(cy + k)} ${pt(cx + k)} ${pt(cy + r)} ${pt(cx)} ${pt(cy + r)} c`,
      `${pt(cx - k)} ${pt(cy + r)} ${pt(cx - r)} ${pt(cy + k)} ${pt(cx - r)} ${pt(cy)} c`,
      `${pt(cx - r)} ${pt(cy - k)} ${pt(cx - k)} ${pt(cy - r)} ${pt(cx)} ${pt(cy - r)} c`,
      `${pt(cx + k)} ${pt(cy - r)} ${pt(cx + r)} ${pt(cy - k)} ${pt(cx + r)} ${pt(cy)} c`,
      'h',
    ];
  }

  circleStrokeMm(cx: number, cy: number, r: number): void {
    if (!(r > 1e-6)) return;
    this.ops.push([...this.circlePathOps(cx, cy, r), 'S'].join(' '));
  }

  circleFillMm(cx: number, cy: number, r: number): void {
    if (!(r > 1e-6)) return;
    this.ops.push([...this.circlePathOps(cx, cy, r), 'f'].join(' '));
  }

  circleFillStrokeMm(cx: number, cy: number, r: number): void {
    if (!(r > 1e-6)) return;
    this.ops.push([...this.circlePathOps(cx, cy, r), 'B'].join(' '));
  }

  clipCircleMm(cx: number, cy: number, r: number): void {
    if (!(r > 1e-6)) return;
    this.ops.push([...this.circlePathOps(cx, cy, r), 'W n'].join(' '));
  }

  clipRectMm(rect: SheetRect): void {
    this.ops.push(`${pt(rect.x)} ${pt(rect.y)} ${pt(rect.width)} ${pt(rect.height)} re W n`);
  }

  textMm(
    text: string,
    xMm: number,
    yMm: number,
    fontSizePt: number,
    options: {
      readonly bold?: boolean;
      readonly align?: 'left' | 'center' | 'right';
      readonly color?: RgbTriple;
      readonly angleRad?: number;
    } = {},
  ): void {
    if (!text) return;
    const font = options.bold ? '/F2' : '/F1';
    const cjkFont = options.bold ? '/F4' : '/F3';
    const align = options.align ?? 'left';
    const wMm = approxTextWidthMm(text, fontSizePt);
    const shiftMm = align === 'center' ? -wMm / 2 : align === 'right' ? -wMm : 0;
    const angle = options.angleRad ?? 0;
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const txMm = xMm + shiftMm * ca;
    const tyMm = yMm + shiftMm * sa;
    const colorCmd = options.color ? `${pdfRgbFill(options.color)} ` : '';
    const matrix =
      Math.abs(angle) > 1e-6
        ? `${fmt(ca)} ${fmt(sa)} ${fmt(-sa)} ${fmt(ca)} ${pt(txMm)} ${pt(tyMm)} Tm`
        : `1 0 0 1 ${pt(txMm)} ${pt(tyMm)} Tm`;
    let hasCjk = false;
    for (const ch of text) {
      if (isCjkCidCode(ch.codePointAt(0)!)) {
        hasCjk = true;
        break;
      }
    }
    if (!hasCjk) {
      const encoded = pdfLiteralWithCount(text);
      this.substitutedChars += encoded.substituted;
      this.ops.push(`${colorCmd}BT ${font} ${fmt(fontSizePt)} Tf ${matrix} ${encoded.literal} Tj ET`);
      return;
    }
    const runs: { cjk: boolean; text: string }[] = [];
    for (const ch of text) {
      const cjk = isCjkCidCode(ch.codePointAt(0)!);
      const last = runs[runs.length - 1];
      if (last && last.cjk === cjk) last.text += ch;
      else runs.push({ cjk, text: ch });
    }
    const sizeStr = fmt(fontSizePt);
    const body = runs
      .map(run => {
        if (run.cjk) return `${cjkFont} ${sizeStr} Tf ${pdfUtf16BeHex(run.text)} Tj`;
        const encoded = pdfLiteralWithCount(run.text);
        this.substitutedChars += encoded.substituted;
        return `${font} ${sizeStr} Tf ${encoded.literal} Tj`;
      })
      .join(' ');
    this.ops.push(`${colorCmd}BT ${matrix} ${body} ET`);
  }

  arrowHeadMm(tipX: number, tipY: number, dirX: number, dirY: number, lengthMm = 2.6, halfWidthMm = 0.75): void {
    const baseX = tipX - dirX * lengthMm;
    const baseY = tipY - dirY * lengthMm;
    const nx = -dirY * halfWidthMm;
    const ny = dirX * halfWidthMm;
    this.ops.push(
      `${pt(tipX)} ${pt(tipY)} m ${pt(baseX + nx)} ${pt(baseY + ny)} l ${pt(baseX - nx)} ${pt(baseY - ny)} l h f`,
    );
  }

  toString(): string {
    return this.ops.join('\n') + '\n';
  }
}

function emitProjectedCurve(stream: PdfContentStream, view: SheetViewPlacement, curve: ProjectedCurve): boolean {
  validateCurve(curve);
  const s = view.scale;
  const ox = view.originX;
  const oy = view.originY;

  if (curve.kind === 'line') {
    const ax = ox + curve.a[0] * s;
    const ay = oy + curve.a[1] * s;
    const bx = ox + curve.b[0] * s;
    const by = oy + curve.b[1] * s;
    stream.lineMm(ax, ay, bx, by);
    return true;
  }

  if (curve.kind === 'polyline') {
    if (curve.points.length < 2) return false;
    const pts: [number, number][] = curve.points.map(p => [ox + p[0] * s, oy + p[1] * s]);
    stream.polylineMm(pts, false);
    return true;
  }

  // Exact affine circular/elliptical arc -> piecewise cubic Bezier (<= 90 deg per segment)
  const { center, u, v, t0, t1 } = curve;
  const sweep = t1 - t0;
  if (Math.abs(sweep) < 1e-12) return false;
  const cx = ox + center[0] * s;
  const cy = oy + center[1] * s;
  const ux = u[0] * s;
  const uy = u[1] * s;
  const vx = v[0] * s;
  const vy = v[1] * s;

  const segments = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2)));
  const dt = sweep / segments;
  const alpha = (4 / 3) * Math.tan(dt / 4);

  const evalPt = (t: number): [number, number] => [
    cx + ux * Math.cos(t) + vx * Math.sin(t),
    cy + uy * Math.cos(t) + vy * Math.sin(t),
  ];
  const evalDer = (t: number): [number, number] => [
    -ux * Math.sin(t) + vx * Math.cos(t),
    -uy * Math.sin(t) + vy * Math.cos(t),
  ];

  const start = evalPt(t0);
  const parts: string[] = [`${pt(start[0])} ${pt(start[1])} m`];
  for (let i = 0; i < segments; i++) {
    const ta = t0 + i * dt;
    const tb = i === segments - 1 ? t1 : t0 + (i + 1) * dt;
    const p0 = evalPt(ta);
    const d0 = evalDer(ta);
    const p3 = evalPt(tb);
    const d3 = evalDer(tb);
    const p1x = p0[0] + alpha * d0[0];
    const p1y = p0[1] + alpha * d0[1];
    const p2x = p3[0] - alpha * d3[0];
    const p2y = p3[1] - alpha * d3[1];
    parts.push(`${pt(p1x)} ${pt(p1y)} ${pt(p2x)} ${pt(p2y)} ${pt(p3[0])} ${pt(p3[1])} c`);
  }
  if (Math.abs(Math.abs(sweep) - 2 * Math.PI) < 1e-5) {
    parts.push('h S');
  } else {
    parts.push('S');
  }
  stream.raw(parts.join(' '));
  return true;
}

const inkOrder = orderProjectionEdges;

function drawTitleBlock(
  stream: PdfContentStream,
  rect: SheetRect,
  tb: DrawingTitleBlock,
  scaleLabel: string,
  projectionAngle: DrawingProjectionAngle,
  displayUnit: DrawingDisplayUnit,
): void {
  const fields = tb.fields ?? {};
  const showProjection = fields.projection !== false;
  const customRows = partitionTitleBlockCustomFields(tb.customFields);
  const customTotalH = customRows.length > 0 ? Math.min(rect.height * 0.42, customRows.length * 8.5) : 0;
  const baseY = rect.y + customTotalH;
  const baseH = rect.height - customTotalH;
  const topRowH = baseH * 0.44;
  const midRowH = baseH * 0.28;
  const botRowH = baseH - topRowH - midRowH;
  const symW = showProjection ? Math.min(30, rect.width * 0.24) : 0;
  const mainX = rect.x + symW;
  const mainW = rect.width - symW;

  // Subtle header tint
  stream.setFill(PDF_COLORS.titleBg);
  stream.rectFillMm({ x: mainX, y: rect.y + rect.height - topRowH, width: mainW, height: topRowH });

  // Outer frame and internal dividers
  stream.setStroke(PDF_COLORS.border, PDF_LINE_WIDTHS_MM.border);
  stream.rectStrokeMm(rect);

  stream.setStroke(PDF_COLORS.border, PDF_LINE_WIDTHS_MM.titleGrid);
  if (showProjection) {
    stream.lineMm(mainX, rect.y, mainX, rect.y + rect.height);
  }
  stream.lineMm(mainX, baseY + botRowH, rect.x + rect.width, baseY + botRowH);
  stream.lineMm(mainX, baseY + botRowH + midRowH, rect.x + rect.width, baseY + botRowH + midRowH);
  if (customRows.length > 0) {
    stream.lineMm(mainX, baseY, rect.x + rect.width, baseY);
  }

  // Mid row splits: Part No (36%), Material (26%), Mass (22%), Rev (16%)
  const c1 = mainX + mainW * 0.36;
  const c2 = mainX + mainW * 0.62;
  const c3 = mainX + mainW * 0.84;
  stream.lineMm(c1, baseY + botRowH, c1, baseY + botRowH + midRowH);
  stream.lineMm(c2, baseY + botRowH, c2, baseY + botRowH + midRowH);
  stream.lineMm(c3, baseY + botRowH, c3, baseY + botRowH + midRowH);

  // Bottom row splits: Scale (24%), Units (20%), Author (30%), Date (26%)
  const b1 = mainX + mainW * 0.24;
  const b2 = mainX + mainW * 0.44;
  const b3 = mainX + mainW * 0.74;
  stream.lineMm(b1, baseY, b1, baseY + botRowH);
  stream.lineMm(b2, baseY, b2, baseY + botRowH);
  stream.lineMm(b3, baseY, b3, baseY + botRowH);

  // ISO 128 projection angle symbol in left cell
  if (showProjection) {
    const symBox: SheetRect = { x: rect.x + 2, y: rect.y + 4, width: symW - 4, height: rect.height - 8 };
    const sym = projectionSymbolGeometry(symBox, projectionAngle);
    stream.setStroke(PDF_COLORS.center, PDF_LINE_WIDTHS_MM.center, DASH_PATTERNS_PT.center);
    for (const [a, b] of sym.centerlines) {
      stream.lineMm(a[0], a[1], b[0], b[1]);
    }
    stream.setStroke(PDF_COLORS.border, PDF_LINE_WIDTHS_MM.titleGrid);
    stream.polylineMm(sym.trapezoid, true);
    stream.circleStrokeMm(sym.outerCircle.cx, sym.outerCircle.cy, sym.outerCircle.r);
    stream.circleStrokeMm(sym.innerCircle.cx, sym.innerCircle.cy, sym.innerCircle.r);
    stream.textMm(
      projectionAngle === 'first-angle' ? 'FIRST ANGLE' : 'THIRD ANGLE',
      rect.x + symW / 2,
      rect.y + 1.8,
      5.5,
      { align: 'center', color: PDF_COLORS.mutedText },
    );
  }

  // Text entries
  const titleY = rect.y + rect.height - topRowH;
  if (fields.organization !== false) {
    stream.textMm(tb.organization ?? tb.company ?? 'BAROCSS CAD', mainX + 2.5, rect.y + rect.height - 3.6, 6, {
      bold: true,
      color: PDF_COLORS.mutedText,
    });
  }
  stream.textMm(tb.title ?? 'ENGINEERING DRAWING', mainX + 2.5, titleY + 3.2, 10.5, {
    bold: true,
    color: PDF_COLORS.border,
  });
  if (tb.sheet) {
    stream.textMm(`SHEET ${tb.sheet}`, rect.x + rect.width - 2.5, rect.y + rect.height - 3.6, 6, {
      align: 'right',
      color: PDF_COLORS.mutedText,
    });
  }

  const midBaseY = baseY + botRowH;
  const field = (enabled: boolean, label: string, value: string, x: number, y: number, h: number) => {
    if (!enabled) return;
    stream.textMm(label, x + 1.8, y + h - 2.7, 5, { color: PDF_COLORS.mutedText });
    stream.textMm(value, x + 1.8, y + 1.8, 7.2, { bold: true, color: PDF_COLORS.border });
  };

  const massValue = tb.mass ?? (tb.massGrams !== undefined ? formatDisplayMass(tb.massGrams, displayUnit) : '-');
  field(fields.partNumber !== false, 'PART NO.', tb.partNumber ?? '-', mainX, midBaseY, midRowH);
  field(fields.material !== false, 'MATERIAL', tb.material ?? '-', c1, midBaseY, midRowH);
  field(fields.mass !== false, 'MASS', massValue, c2, midBaseY, midRowH);
  field(fields.revision !== false, 'REV', tb.revision ?? 'A', c3, midBaseY, midRowH);

  field(fields.scale !== false, 'SCALE', scaleLabel, mainX, baseY, botRowH);
  field(true, 'UNITS', tb.units ?? displayUnit, b1, baseY, botRowH);
  field(fields.author !== false, 'DRAWN BY', tb.author ?? '-', b2, baseY, botRowH);
  field(fields.date !== false, 'DATE', tb.date ?? '-', b3, baseY, botRowH);

  // Optional custom metadata rows below bottom row
  if (customRows.length > 0) {
    const rowH = customTotalH / customRows.length;
    for (let r = 0; r < customRows.length; r++) {
      const row = customRows[r];
      const ry = baseY - (r + 1) * rowH;
      if (r < customRows.length - 1) {
        stream.setStroke(PDF_COLORS.border, PDF_LINE_WIDTHS_MM.titleGrid);
        stream.lineMm(mainX, ry, rect.x + rect.width, ry);
      }
      const cellW = mainW / row.length;
      const maxChars = Math.max(8, Math.floor(cellW / 1.9));
      for (let c = 0; c < row.length; c++) {
        const cx = mainX + c * cellW;
        if (c > 0) {
          stream.setStroke(PDF_COLORS.border, PDF_LINE_WIDTHS_MM.titleGrid);
          stream.lineMm(cx, ry, cx, ry + rowH);
        }
        const entry = row[c];
        field(true, truncateText(entry.label.toUpperCase(), maxChars), truncateText(entry.value, maxChars), cx, ry, rowH);
      }
    }
  }
}

function drawBomTable(
  stream: PdfContentStream,
  rect: SheetRect,
  rows: readonly DrawingBomRow[],
  displayUnit: DrawingDisplayUnit,
): void {
  const headerH = 6.5;
  const rowH = (rect.height - headerH) / Math.max(1, rows.length);
  const headers = displayUnit === 'in' ? BOM_HEADERS_IN : BOM_HEADERS_MM;

  stream.setFill(PDF_COLORS.titleBg);
  stream.rectFillMm({ x: rect.x, y: rect.y + rect.height - headerH, width: rect.width, height: headerH });

  stream.setStroke(PDF_COLORS.border, PDF_LINE_WIDTHS_MM.titleGrid);
  stream.rectStrokeMm(rect);

  const colXs: number[] = [rect.x];
  let acc = rect.x;
  for (let i = 0; i < BOM_COLUMN_RATIOS.length - 1; i++) {
    acc += rect.width * BOM_COLUMN_RATIOS[i];
    colXs.push(acc);
    stream.lineMm(acc, rect.y, acc, rect.y + rect.height);
  }
  colXs.push(rect.x + rect.width);

  const headerY = rect.y + rect.height - headerH;
  stream.lineMm(rect.x, headerY, rect.x + rect.width, headerY);
  for (let c = 0; c < headers.length; c++) {
    stream.textMm(headers[c], colXs[c] + 1.5, headerY + 2.1, 5.5, {
      bold: true,
      color: PDF_COLORS.labelText,
    });
  }

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    const ry = headerY - (r + 1) * rowH;
    if (r < rows.length - 1) {
      stream.lineMm(rect.x, ry, rect.x + rect.width, ry);
    }
    const vals = formatBomRowCells(row, r, displayUnit);
    for (let c = 0; c < vals.length; c++) {
      stream.textMm(vals[c], colXs[c] + 1.5, ry + 1.6, 6, { color: PDF_COLORS.border });
    }
  }
}

function drawBalloon(stream: PdfContentStream, balloon: ResolvedDrawingBalloon): void {
  const [ax, ay] = balloon.anchorMm;
  const [lx, ly] = balloon.leaderEndMm;
  const [cx, cy] = balloon.centerMm;

  stream.setStroke(PDF_COLORS.border, 0.22);
  stream.lineMm(ax, ay, lx, ly);

  stream.setFill(PDF_COLORS.border);
  if (balloon.terminator === 'arrow') {
    const dx = lx - ax;
    const dy = ly - ay;
    const dl = Math.hypot(dx, dy);
    if (dl > 1e-4) {
      const ux = dx / dl;
      const uy = dy / dl;
      const px = -uy;
      const py = ux;
      const arrowLen = 2.4;
      const halfW = 0.85;
      stream.fillPolygonEvenOddMm([
        [
          [ax, ay],
          [ax + ux * arrowLen + px * halfW, ay + uy * arrowLen + py * halfW],
          [ax + ux * arrowLen - px * halfW, ay + uy * arrowLen - py * halfW],
        ],
      ]);
    }
  } else {
    stream.circleFillMm(ax, ay, 0.75);
  }

  stream.setFill({ r: 1, g: 1, b: 1 });
  stream.setStroke(PDF_COLORS.border, 0.3);
  stream.circleFillStrokeMm(cx, cy, balloon.radiusMm);

  const fontSizePt = Math.max(6.5, Math.min(9.5, balloon.radiusMm * 2.1));
  const baselineShift = (fontSizePt * 0.34) / MM_TO_PT;
  stream.textMm(balloon.item, cx, cy - baselineShift, fontSizePt, {
    bold: true,
    align: 'center',
    color: PDF_COLORS.border,
  });
}

function drawSectionHatchForPlacement(
  stream: PdfContentStream,
  placement: Pick<SheetViewPlacement, 'originX' | 'originY' | 'scale'>,
  hatch: DrawingSectionHatch,
): number {
  const allModelLoops = [...hatch.loops, ...(hatch.holes ?? [])];
  const sheetLoops = allModelLoops
    .filter(loop => loop.length >= 3)
    .map(loop => loop.map(p => [placement.originX + p[0] * placement.scale, placement.originY + p[1] * placement.scale] as const));
  if (!sheetLoops.length) return 0;
  const segments = generateSectionHatchSegments(sheetLoops, {
    material: hatch.material,
    angleDeg: hatch.angleDeg,
    spacingMm: hatch.spacingMm,
  });
  if (!segments.length) return 0;
  const solid = segments.filter(s => !s.dashed);
  const dashed = segments.filter(s => s.dashed);
  if (solid.length) {
    stream.setStroke(PDF_COLORS.hatch, PDF_LINE_WIDTHS_MM.hatch);
    for (const seg of solid) {
      stream.lineMm(seg.a[0], seg.a[1], seg.b[0], seg.b[1]);
    }
  }
  if (dashed.length) {
    stream.setStroke(PDF_COLORS.hatch, PDF_LINE_WIDTHS_MM.hatch, DASH_PATTERNS_PT.hidden);
    for (const seg of dashed) {
      stream.lineMm(seg.a[0], seg.a[1], seg.b[0], seg.b[1]);
    }
  }
  return segments.length;
}

function drawDetailCallout(stream: PdfContentStream, detail: SheetDetailPlacement): void {
  const [cx, cy] = detail.calloutCenterMm;
  stream.setStroke(PDF_COLORS.border, 0.25, DASH_PATTERNS_PT.hidden);
  if (detail.calloutRectMm) {
    stream.rectStrokeMm(detail.calloutRectMm);
    stream.textMm(
      detail.id,
      detail.calloutRectMm.x + detail.calloutRectMm.width + 1.5,
      detail.calloutRectMm.y + detail.calloutRectMm.height + 1.0,
      8.5,
      { bold: true, color: PDF_COLORS.border },
    );
  } else if (detail.calloutRadiusMm !== undefined) {
    stream.circleStrokeMm(cx, cy, detail.calloutRadiusMm);
    const off = detail.calloutRadiusMm * Math.SQRT1_2 + 1.5;
    stream.textMm(detail.id, cx + off, cy + off, 8.5, { bold: true, color: PDF_COLORS.border });
  }
}

function drawDimension(
  stream: PdfContentStream,
  view: SheetViewPlacement,
  dim: DrawingDimension,
  displayUnit: DrawingDisplayUnit,
  sheetDimensionTextHeightMm: number,
  sheetDimensionFormat: DrawingDimensionFormat = 'decimal',
  sheetFractionalDenominator: FractionalInchDenominator = DEFAULT_FRACTIONAL_INCH_DENOMINATOR,
): void {
  const textHeightMm = resolveDimensionTextHeightMm(dim.textHeightMm, sheetDimensionTextHeightMm);
  const dimFormat: DrawingDimensionFormat = dim.format ?? sheetDimensionFormat;
  const dimDenom = resolveFractionalInchDenominator(dim.fractionalDenominator, sheetFractionalDenominator);
  const fontSizePt = textHeightMm * MM_TO_PT;
  const labelClearanceMm = Math.max(1.2, textHeightMm * 0.45);
  const arrowLenMm = Math.max(2.0, Math.min(8.0, textHeightMm * 0.85));
  const arrowHalfW = arrowLenMm * 0.34;
  stream.setStroke(PDF_COLORS.dim, PDF_LINE_WIDTHS_MM.dim);
  stream.setFill(PDF_COLORS.dim);

  const resolvedLinear = resolveLinearDrawingDimension(dim);
  if (resolvedLinear) {
    // Draw ISO center-mark crosshairs for circle-to-circle dimensions
    if (resolvedLinear.centerMarks) {
      stream.setStroke(PDF_COLORS.center, PDF_LINE_WIDTHS_MM.center);
      for (const mark of resolvedLinear.centerMarks) {
        const cm = transformViewPoint(view, mark.center);
        const arm = Math.max(1.8, Math.min(4.5, mark.radius > 0 ? mark.radius * view.scale + 1.0 : 2.2));
        stream.lineMm(cm[0] - arm, cm[1], cm[0] + arm, cm[1]);
        stream.lineMm(cm[0], cm[1] - arm, cm[0], cm[1] + arm);
      }
      stream.setStroke(PDF_COLORS.dim, PDF_LINE_WIDTHS_MM.dim);
    }

    // Draw thin reference-line extension to off-segment orthogonal foot for point-to-line dimensions
    if (resolvedLinear.referenceExtension) {
      const refA = transformViewPoint(view, resolvedLinear.referenceExtension[0]);
      const refB = transformViewPoint(view, resolvedLinear.referenceExtension[1]);
      stream.setStroke(PDF_COLORS.dim, PDF_LINE_WIDTHS_MM.dim, DASH_PATTERNS_PT.hidden);
      stream.lineMm(refA[0], refA[1], refB[0], refB[1]);
      stream.setStroke(PDF_COLORS.dim, PDF_LINE_WIDTHS_MM.dim);
    }

    const a = transformViewPoint(view, resolvedLinear.p1);
    const b = transformViewPoint(view, resolvedLinear.p2);
    const axis = resolvedLinear.axis;
    const measuredModel = resolvedLinear.measuredModel;
    let ux = b[0] - a[0];
    let uy = b[1] - a[1];

    if (axis === 'horizontal') {
      ux = b[0] >= a[0] ? 1 : -1;
      uy = 0;
    } else if (axis === 'vertical') {
      ux = 0;
      uy = b[1] >= a[1] ? 1 : -1;
    } else {
      const d = Math.hypot(ux, uy);
      if (!(d > 1e-6)) return;
      ux /= d;
      uy /= d;
    }

    const nx = -uy;
    const ny = ux;
    const offsetMm = resolvedLinear.offset * view.scale;
    const sign = offsetMm >= 0 ? 1 : -1;
    const extOver = 1.8 * sign;
    const extGap = 1.2 * sign;

    let d1: [number, number];
    let d2: [number, number];
    if (axis === 'horizontal') {
      const yLine = (sign >= 0 ? Math.max(a[1], b[1]) : Math.min(a[1], b[1])) + offsetMm;
      d1 = [a[0], yLine];
      d2 = [b[0], yLine];
    } else if (axis === 'vertical') {
      const xLine = (sign >= 0 ? Math.max(a[0], b[0]) : Math.min(a[0], b[0])) + offsetMm;
      d1 = [xLine, a[1]];
      d2 = [xLine, b[1]];
    } else {
      d1 = [a[0] + nx * offsetMm, a[1] + ny * offsetMm];
      d2 = [b[0] + nx * offsetMm, b[1] + ny * offsetMm];
    }

    // Extension lines
    const ex1x = d1[0] - a[0];
    const ex1y = d1[1] - a[1];
    const ex1L = Math.hypot(ex1x, ex1y);
    if (ex1L > 1e-6) {
      stream.lineMm(
        a[0] + (ex1x / ex1L) * Math.abs(extGap),
        a[1] + (ex1y / ex1L) * Math.abs(extGap),
        d1[0] + (ex1x / ex1L) * Math.abs(extOver),
        d1[1] + (ex1y / ex1L) * Math.abs(extOver),
      );
    }
    const ex2x = d2[0] - b[0];
    const ex2y = d2[1] - b[1];
    const ex2L = Math.hypot(ex2x, ex2y);
    if (ex2L > 1e-6) {
      stream.lineMm(
        b[0] + (ex2x / ex2L) * Math.abs(extGap),
        b[1] + (ex2y / ex2L) * Math.abs(extGap),
        d2[0] + (ex2x / ex2L) * Math.abs(extOver),
        d2[1] + (ex2y / ex2L) * Math.abs(extOver),
      );
    }

    // Dimension line + arrowheads
    stream.lineMm(d1[0], d1[1], d2[0], d2[1]);
    const dirX = d2[0] - d1[0];
    const dirY = d2[1] - d1[1];
    const span = Math.hypot(dirX, dirY);
    if (span > 1e-6) {
      const dxu = dirX / span;
      const dyu = dirY / span;
      stream.arrowHeadMm(d1[0], d1[1], -dxu, -dyu, arrowLenMm, arrowHalfW);
      stream.arrowHeadMm(d2[0], d2[1], dxu, dyu, arrowLenMm, arrowHalfW);

      let angleRad = Math.atan2(dyu, dxu);
      if (angleRad > Math.PI / 2) angleRad -= Math.PI;
      if (angleRad <= -Math.PI / 2) angleRad += Math.PI;
      const label = resolvedLinear.label ?? formatDimensionLength(measuredModel, displayUnit, dimFormat, dimDenom);
      const midX = 0.5 * (d1[0] + d2[0]) - Math.sin(angleRad) * labelClearanceMm;
      const midY = 0.5 * (d1[1] + d2[1]) + Math.cos(angleRad) * labelClearanceMm;
      stream.textMm(label, midX, midY, fontSizePt, { align: 'center', color: PDF_COLORS.dim, angleRad });
    }
    return;
  }

  if (dim.kind !== 'diameter' && dim.kind !== 'radius') return;

  // Diameter or Radius leader dimension
  const c = transformViewPoint(view, dim.center);
  const rSheet = dim.radius * view.scale;
  const rad = ((dim.angleDeg ?? 45) * Math.PI) / 180;
  const dx = Math.cos(rad);
  const dy = Math.sin(rad);
  const rimX = c[0] + dx * rSheet;
  const rimY = c[1] + dy * rSheet;
  const leaderEndX = rimX + dx * 8;
  const leaderEndY = rimY + dy * 8;
  const landingX = leaderEndX + (dx >= 0 ? 7 : -7);

  if (dim.kind === 'diameter') {
    const oppX = c[0] - dx * rSheet;
    const oppY = c[1] - dy * rSheet;
    stream.lineMm(oppX, oppY, leaderEndX, leaderEndY);
    stream.arrowHeadMm(rimX, rimY, dx, dy, arrowLenMm, arrowHalfW);
    stream.arrowHeadMm(oppX, oppY, -dx, -dy, arrowLenMm, arrowHalfW);
  } else {
    stream.lineMm(c[0], c[1], leaderEndX, leaderEndY);
    stream.arrowHeadMm(rimX, rimY, dx, dy, arrowLenMm, arrowHalfW);
  }
  stream.lineMm(leaderEndX, leaderEndY, landingX, leaderEndY);
  const defaultVal = dim.kind === 'diameter' ? dim.radius * 2 : dim.radius;
  const prefix = dim.kind === 'diameter' ? 'Ø' : 'R';
  const label = dim.label ?? `${prefix}${formatDimensionLength(defaultVal, displayUnit, dimFormat, dimDenom)}`;
  stream.textMm(label, landingX + (dx >= 0 ? 1 : -1), leaderEndY - textHeightMm * 0.3, fontSizePt, {
    align: dx >= 0 ? 'left' : 'right',
    color: PDF_COLORS.dim,
  });
}

function drawGdtSymbolMm(
  stream: PdfContentStream,
  kind: DrawingGdtKind,
  cx: number,
  cy: number,
  sizeMm: number,
): void {
  const h = sizeMm * 0.44;
  stream.setStroke(PDF_COLORS.visible, 0.22);
  if (kind === 'flatness') {
    stream.polylineMm(
      [
        [cx - h, cy - h * 0.55],
        [cx + h * 0.55, cy - h * 0.55],
        [cx + h, cy + h * 0.55],
        [cx - h * 0.55, cy + h * 0.55],
      ],
      true,
    );
  } else if (kind === 'perpendicularity') {
    stream.lineMm(cx - h * 0.85, cy - h * 0.75, cx + h * 0.85, cy - h * 0.75);
    stream.lineMm(cx, cy - h * 0.75, cx, cy + h * 0.8);
  } else if (kind === 'position') {
    const r = h * 0.65;
    stream.circleStrokeMm(cx, cy, r);
    stream.lineMm(cx - h * 0.95, cy, cx + h * 0.95, cy);
    stream.lineMm(cx, cy - h * 0.95, cx, cy + h * 0.95);
  } else if (kind === 'concentricity') {
    stream.circleStrokeMm(cx, cy, h * 0.82);
    stream.circleStrokeMm(cx, cy, h * 0.44);
  } else if (kind === 'parallelism') {
    stream.lineMm(cx - h * 0.7, cy - h * 0.75, cx - h * 0.1, cy + h * 0.75);
    stream.lineMm(cx + h * 0.1, cy - h * 0.75, cx + h * 0.7, cy + h * 0.75);
  } else if (kind === 'cylindricity') {
    stream.circleStrokeMm(cx, cy, h * 0.5);
    stream.lineMm(cx - h * 0.9, cy - h * 0.75, cx - h * 0.45, cy + h * 0.75);
    stream.lineMm(cx + h * 0.45, cy - h * 0.75, cx + h * 0.9, cy + h * 0.75);
  } else if (kind === 'roundness') {
    stream.circleStrokeMm(cx, cy, h * 0.78);
  } else {
    // surface-profile: upper semicircle + baseline
    const r = h * 0.78;
    const pts: [number, number][] = [];
    for (let i = 0; i <= 12; i++) {
      const a = (Math.PI * i) / 12;
      pts.push([cx + r * Math.cos(a), cy - h * 0.35 + r * Math.sin(a)]);
    }
    stream.polylineMm(pts, true);
  }
}

function formatPmiToleranceValue(mm: number, displayUnit: DrawingDisplayUnit): string {
  const digits = displayUnit === 'in' ? 4 : 3;
  const val = convertLengthFromMm(mm, displayUnit);
  return val.toFixed(digits).replace(/0+$/, '').replace(/\.$/, '');
}

function drawPmiCalloutOnView(
  stream: PdfContentStream,
  view: SheetViewPlacement,
  item: DrawingPmiAnnotation,
  displayUnit: DrawingDisplayUnit,
): void {
  if (!item.anchor) return;
  const [ax, ay] = transformViewPoint(view, item.anchor);
  const dx = item.leaderOffset?.[0] ?? 14;
  const dy = item.leaderOffset?.[1] ?? 10;
  const lx = ax + dx;
  const ly = ay + dy;

  if (item.kind === 'datum') {
    // ISO 5459 filled datum triangle at anchor + stem + boxed datum letter
    const boxSize = 5.2;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    stream.setFill(PDF_COLORS.visible);
    stream.arrowHeadMm(ax, ay, -ux, -uy, 2.2, 1.3);
    stream.setStroke(PDF_COLORS.visible, 0.25);
    stream.lineMm(ax, ay, lx, ly);
    const bx = dx >= 0 ? lx : lx - boxSize;
    const by = ly - boxSize / 2;
    stream.fillRectMm(bx, by, boxSize, boxSize, PDF_COLORS.white);
    stream.setStroke(PDF_COLORS.visible, 0.3);
    stream.rectMm(bx, by, boxSize, boxSize, false);
    stream.textMm(item.label.toUpperCase(), bx + boxSize / 2, by + 1.4, 7.2, {
      bold: true,
      align: 'center',
      color: PDF_COLORS.visible,
    });
    return;
  }

  if (item.kind === 'gdt') {
    const len = Math.hypot(dx, dy) || 1;
    stream.setStroke(PDF_COLORS.visible, 0.22);
    stream.setFill(PDF_COLORS.visible);
    stream.arrowHeadMm(ax, ay, -dx / len, -dy / len, 2.2, 0.7);
    stream.lineMm(ax, ay, lx, ly);

    const frameH = 5.4;
    const symW = 5.6;
    const mcSuffix = item.materialCondition && item.materialCondition !== 'RFS' ? ` (${item.materialCondition === 'MMC' ? 'M' : 'L'})` : '';
    const tolText = `${item.diameterZone ? 'Ø' : ''}${formatPmiToleranceValue(item.toleranceMM, displayUnit)}${mcSuffix}`;
    const tolW = Math.max(11, approxTextWidthMm(tolText, 6.8) + 3.2);
    const datumRefs = item.datumRefs ?? [];
    const datumCellW = 5.2;
    const totalW = symW + tolW + datumRefs.length * datumCellW;
    const fx = dx >= 0 ? lx : lx - totalW;
    const fy = ly - frameH / 2;

    stream.fillRectMm(fx, fy, totalW, frameH, PDF_COLORS.white);
    stream.setStroke(PDF_COLORS.visible, 0.28);
    stream.rectMm(fx, fy, totalW, frameH, false);
    drawGdtSymbolMm(stream, item.gdtKind, fx + symW / 2, fy + frameH / 2, 3.6);

    let cx = fx + symW;
    stream.setStroke(PDF_COLORS.visible, 0.25);
    stream.lineMm(cx, fy, cx, fy + frameH);
    stream.textMm(tolText, cx + tolW / 2, fy + 1.5, 6.8, { align: 'center', color: PDF_COLORS.visible });
    cx += tolW;
    for (const d of datumRefs) {
      stream.lineMm(cx, fy, cx, fy + frameH);
      stream.textMm(d.toUpperCase(), cx + datumCellW / 2, fy + 1.5, 6.8, { bold: true, align: 'center', color: PDF_COLORS.visible });
      cx += datumCellW;
    }
    return;
  }

  // Semantic dimension leader callout
  const len = Math.hypot(dx, dy) || 1;
  stream.setStroke(PDF_COLORS.dim, 0.2);
  stream.setFill(PDF_COLORS.dim);
  stream.arrowHeadMm(ax, ay, -dx / len, -dy / len, 2.2, 0.7);
  stream.lineMm(ax, ay, lx, ly);
  const pfx = item.dimKind === 'diameter' ? 'Ø' : item.dimKind === 'radius' ? 'R' : '';
  const nom = formatDisplayLength(item.nominalMM, displayUnit);
  const tolStr =
    item.plusToleranceMM !== undefined || item.minusToleranceMM !== undefined
      ? ` +${formatPmiToleranceValue(Math.abs(item.plusToleranceMM ?? 0), displayUnit)}/-${formatPmiToleranceValue(Math.abs(item.minusToleranceMM ?? item.plusToleranceMM ?? 0), displayUnit)}`
      : '';
  stream.textMm(`${pfx}${nom}${tolStr}`, lx + (dx >= 0 ? 1.2 : -1.2), ly - 0.8, 6.8, {
    align: dx >= 0 ? 'left' : 'right',
    color: PDF_COLORS.dim,
  });
}

function drawPmiTable(
  stream: PdfContentStream,
  rect: SheetRect,
  pmi: readonly DrawingPmiAnnotation[],
  displayUnit: DrawingDisplayUnit,
): void {
  const visible = pmi.slice(0, 8);
  const headerH = 6.5;
  const rowH = (rect.height - headerH) / Math.max(1, visible.length);

  stream.setFill(PDF_COLORS.titleBg);
  stream.rectFillMm({ x: rect.x, y: rect.y + rect.height - headerH, width: rect.width, height: headerH });
  stream.setStroke(PDF_COLORS.border, PDF_LINE_WIDTHS_MM.titleGrid);
  stream.rectStrokeMm(rect);

  const headerY = rect.y + rect.height - headerH;
  stream.lineMm(rect.x, headerY, rect.x + rect.width, headerY);

  let cx = rect.x;
  for (let c = 0; c < PMI_COLUMN_RATIOS.length; c++) {
    const colW = rect.width * PMI_COLUMN_RATIOS[c];
    if (c > 0) stream.lineMm(cx, rect.y, cx, rect.y + rect.height);
    stream.textMm(PMI_HEADERS[c], cx + colW / 2, headerY + 2, 6, { bold: true, align: 'center', color: PDF_COLORS.visible });
    cx += colW;
  }

  for (let r = 0; r < visible.length; r++) {
    const item = visible[r];
    const rowY = headerY - (r + 1) * rowH;
    if (r < visible.length - 1) {
      stream.setStroke(PDF_COLORS.border, PDF_LINE_WIDTHS_MM.titleGrid);
      stream.lineMm(rect.x, rowY, rect.x + rect.width, rowY);
    }

    const col0W = rect.width * PMI_COLUMN_RATIOS[0];
    const col1W = rect.width * PMI_COLUMN_RATIOS[1];
    const col2W = rect.width * PMI_COLUMN_RATIOS[2];
    const col3W = rect.width * PMI_COLUMN_RATIOS[3];

    const c0 = rect.x;
    const c1 = c0 + col0W;
    const c2 = c1 + col1W;
    const c3 = c2 + col2W;
    const c4 = c3 + col3W;
    const textY = rowY + rowH * 0.3;

    if (item.kind === 'datum') {
      const box = Math.min(3.8, rowH * 0.72);
      stream.setStroke(PDF_COLORS.visible, 0.24);
      stream.rectMm(c0 + (col0W - box) / 2, rowY + (rowH - box) / 2, box, box, false);
      stream.textMm(item.label.toUpperCase(), c0 + col0W / 2, textY, 6, { bold: true, align: 'center', color: PDF_COLORS.visible });
      stream.textMm(`DATUM ${item.label.toUpperCase()}`, c1 + 1.5, textY, 6, { bold: true, color: PDF_COLORS.visible });
      stream.textMm('Reference Datum Feature', c2 + 1.5, textY, 5.8, { color: PDF_COLORS.labelText });
      stream.textMm('-', c3 + col3W / 2, textY, 6, { align: 'center', color: PDF_COLORS.mutedText });
      stream.textMm(truncateText(item.targetFace ?? '-', 18), c4 + 1.5, textY, 5.8, { color: PDF_COLORS.labelText });
    } else if (item.kind === 'gdt') {
      drawGdtSymbolMm(stream, item.gdtKind, c0 + col0W / 2, rowY + rowH / 2, Math.min(3.6, rowH * 0.68));
      const label = item.name ? truncateText(item.name, 22) : item.gdtKind.toUpperCase();
      const mc = item.materialCondition && item.materialCondition !== 'RFS' ? ` (${item.materialCondition === 'MMC' ? 'M' : 'L'})` : '';
      const spec = `${item.diameterZone ? 'Ø' : ''}${formatPmiToleranceValue(item.toleranceMM, displayUnit)} ${displayUnit}${mc}`;
      const datums = item.datumRefs && item.datumRefs.length > 0 ? item.datumRefs.map(d => d.toUpperCase()).join(' | ') : '-';
      stream.textMm(label, c1 + 1.5, textY, 5.8, { color: PDF_COLORS.visible });
      stream.textMm(spec, c2 + 1.5, textY, 6, { bold: true, color: PDF_COLORS.visible });
      stream.textMm(datums, c3 + col3W / 2, textY, 6, { bold: true, align: 'center', color: PDF_COLORS.visible });
      stream.textMm(truncateText(item.targetFace ?? '-', 18), c4 + 1.5, textY, 5.8, { color: PDF_COLORS.labelText });
    } else {
      const sym = item.dimKind === 'diameter' ? 'Ø' : item.dimKind === 'radius' ? 'R' : 'L';
      stream.textMm(sym, c0 + col0W / 2, textY, 6.5, { bold: true, align: 'center', color: PDF_COLORS.dim });
      const label = item.name ? truncateText(item.name, 22) : `${item.dimKind.toUpperCase()} SIZE`;
      const plus = item.plusToleranceMM !== undefined ? formatPmiToleranceValue(Math.abs(item.plusToleranceMM), displayUnit) : null;
      const minus = item.minusToleranceMM !== undefined ? formatPmiToleranceValue(Math.abs(item.minusToleranceMM), displayUnit) : plus;
      const tolPart = plus !== null ? ` +${plus}/-${minus}` : '';
      const spec = `${formatDisplayLength(item.nominalMM, displayUnit)}${tolPart}`;
      stream.textMm(label, c1 + 1.5, textY, 5.8, { color: PDF_COLORS.visible });
      stream.textMm(spec, c2 + 1.5, textY, 5.8, { color: PDF_COLORS.dim });
      stream.textMm('-', c3 + col3W / 2, textY, 6, { align: 'center', color: PDF_COLORS.mutedText });
      stream.textMm(truncateText(item.targetFace ?? '-', 18), c4 + 1.5, textY, 5.8, { color: PDF_COLORS.labelText });
    }
  }
}

interface PdfPageSpec {
  readonly widthPt: number;
  readonly heightPt: number;
  readonly contentStream: string;
}

function assembleMultiPagePdf14(
  pages: readonly PdfPageSpec[],
  title: string,
  creator = '@barocss/cad-projection/pdf',
): { readonly bytes: Uint8Array; readonly text: string } {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [new Uint8Array(PDF_HEADER_BYTES)];
  let offset = PDF_HEADER_BYTES.length;
  const offsets: number[] = [0];

  const pushText = (s: string) => {
    const b = encoder.encode(s);
    chunks.push(b);
    offset += b.length;
  };

  const addObj = (body: string | Uint8Array[]) => {
    const id = offsets.length;
    offsets.push(offset);
    pushText(`${id} 0 obj\n`);
    if (typeof body === 'string') {
      pushText(body);
    } else {
      for (const b of body) {
        chunks.push(b);
        offset += b.length;
      }
    }
    pushText('\nendobj\n');
    return id;
  };

  // Fixed IDs: 1=Catalog, 2=Pages, 3=Font F1, 4=Font F2, [optional 5..10=CJK CID fonts F3/F4], then pages, then Info
  const hasCjkFont = pages.some(p => p.contentStream.includes('/F3 ') || p.contentStream.includes('/F4 '));
  const firstPageId = hasCjkFont ? 11 : 5;
  const pageCount = pages.length;
  const pageIds: number[] = [];
  for (let i = 0; i < pageCount; i++) {
    pageIds.push(firstPageId + i * 2);
  }

  addObj('<< /Type /Catalog /Pages 2 0 R >>');
  addObj(`<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageCount} >>`);
  addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  if (hasCjkFont) {
    // 5: /F3 Type0 Korean/CJK regular, 6: CIDFontType0, 7: FontDescriptor
    addObj('<< /Type /Font /Subtype /Type0 /BaseFont /HYGoThic-Medium /Encoding /UniKS-UTF16-H /DescendantFonts [6 0 R] >>');
    addObj('<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HYGoThic-Medium /CIDSystemInfo << /Registry (Adobe) /Ordering (Korea1) /Supplement 2 >> /DW 1000 /FontDescriptor 7 0 R >>');
    addObj('<< /Type /FontDescriptor /FontName /HYGoThic-Medium /Flags 4 /FontBBox [-100 -200 1000 900] /ItalicAngle 0 /Ascent 850 /Descent -150 /CapHeight 750 /StemV 80 >>');
    // 8: /F4 Type0 Korean/CJK bold, 9: CIDFontType0, 10: FontDescriptor
    addObj('<< /Type /Font /Subtype /Type0 /BaseFont /HYGoThic-Medium,Bold /Encoding /UniKS-UTF16-H /DescendantFonts [9 0 R] >>');
    addObj('<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HYGoThic-Medium,Bold /CIDSystemInfo << /Registry (Adobe) /Ordering (Korea1) /Supplement 2 >> /DW 1000 /FontDescriptor 10 0 R >>');
    addObj('<< /Type /FontDescriptor /FontName /HYGoThic-Medium,Bold /Flags 4 /FontBBox [-100 -200 1000 900] /ItalicAngle 0 /Ascent 850 /Descent -150 /CapHeight 750 /StemV 120 >>');
  }

  const fontRes = hasCjkFont
    ? '/Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R /F4 8 0 R >>'
    : '/Font << /F1 3 0 R /F2 4 0 R >>';

  for (let i = 0; i < pageCount; i++) {
    const page = pages[i];
    const streamObjId = firstPageId + i * 2 + 1;
    const streamBytes = encoder.encode(page.contentStream);
    addObj(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmt(page.widthPt)} ${fmt(page.heightPt)}] /Resources << ${fontRes} >> /Contents ${streamObjId} 0 R >>`,
    );
    addObj([
      encoder.encode(`<< /Length ${streamBytes.length} >>\nstream\n`),
      streamBytes,
      encoder.encode('endstream'),
    ]);
  }

  const infoId = addObj(
    `<< /Producer (BaroCSS CAD Projection) /Creator ${pdfInfoString(creator)} /Title ${pdfInfoString(title)} >>`,
  );

  const xrefOffset = offset;
  const totalObjs = offsets.length;
  const xrefLines = [`xref\n0 ${totalObjs}\n`, '0000000000 65535 f \n'];
  for (let i = 1; i < totalObjs; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  pushText(xrefLines.join(''));
  pushText(
    `trailer\n<< /Size ${totalObjs} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );

  const bytes = new Uint8Array(offset);
  let cursor = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, cursor);
    cursor += chunk.length;
  }
  const decoder = new TextDecoder('latin1');
  return { bytes, text: decoder.decode(bytes) };
}

function assemblePdf14(
  widthPt: number,
  heightPt: number,
  contentStream: string,
  title: string,
): { readonly bytes: Uint8Array; readonly text: string } {
  return assembleMultiPagePdf14([{ widthPt, heightPt, contentStream }], title);
}

function sa_pdfLayerColor(layer: ShopAnnotationLayer): RgbTriple {
  if (layer === 'CENTER') return PDF_COLORS.center;
  if (layer === 'DIM') return PDF_COLORS.dim;
  if (layer === 'HIDDEN') return PDF_COLORS.hidden;
  if (layer === 'SECTION_HATCH') return PDF_COLORS.hatch;
  if (layer === 'VISIBLE') return PDF_COLORS.visible;
  return PDF_COLORS.border;
}

function sa_pdfDash(dash: ShopStrokeDash): string {
  if (dash === 'center') return DASH_PATTERNS_PT.center;
  if (dash === 'dashed') return DASH_PATTERNS_PT.hidden;
  return DASH_PATTERNS_PT.solid;
}

function sa_drawShopAnnotationsPdf(stream: PdfContentStream, compiled: CompiledShopAnnotations): void {
  for (const r of compiled.rects) {
    if (r.fillRgb) {
      stream.fillRectMm(r.x, r.y, r.width, r.height, { r: r.fillRgb[0], g: r.fillRgb[1], b: r.fillRgb[2] });
    }
    if (r.stroke) {
      stream.setStroke(sa_pdfLayerColor(r.layer), r.strokeWidthMm, DASH_PATTERNS_PT.solid);
      stream.rectStrokeMm({ x: r.x, y: r.y, width: r.width, height: r.height });
    }
  }
  for (const l of compiled.lines) {
    stream.setStroke(sa_pdfLayerColor(l.layer), l.strokeWidthMm, sa_pdfDash(l.dash));
    stream.lineMm(l.x1, l.y1, l.x2, l.y2);
  }
  for (const c of compiled.circles) {
    stream.setStroke(sa_pdfLayerColor(c.layer), c.strokeWidthMm, sa_pdfDash(c.dash));
    stream.circleStrokeMm(c.cx, c.cy, c.r);
  }
  for (const a of compiled.arcs) {
    const segs = 24;
    const pts: [number, number][] = [];
    const span = a.endAngleRad - a.startAngleRad;
    for (let i = 0; i <= segs; i++) {
      const ang = a.startAngleRad + (span * i) / segs;
      pts.push([a.cx + a.r * Math.cos(ang), a.cy + a.r * Math.sin(ang)]);
    }
    stream.setStroke(sa_pdfLayerColor(a.layer), a.strokeWidthMm, DASH_PATTERNS_PT.solid);
    stream.polylineMm(pts, false);
  }
  for (const t of compiled.texts) {
    stream.textMm(t.text, t.x, t.y, t.heightMm * MM_TO_PT, {
      bold: t.bold === true,
      align: t.align,
      color: sa_pdfLayerColor(t.layer),
    });
  }
}

function buildDrawingPdfContent(
  input: ProjectionDocument | DrawingSheetInput,
  options: PdfRenderOptions = {},
  checkFills?: (fills: readonly ProjectedFill[]) => readonly ProjectedFill[],
): {
  readonly contentStream: string;
  readonly widthPt: number;
  readonly heightPt: number;
  readonly title: string;
  readonly layout: SheetLayout;
  readonly stats: Omit<PdfRenderStats, 'byteLength'>;
} {
  const resolved = resolveSheetInput(input, options);
  const layout = computeSheetLayout(resolved.projection, {
    ...options,
    displayUnit: resolved.displayUnit,
    titleBlock: resolved.titleBlock ?? false,
    bom: resolved.bom,
    balloons: resolved.balloons,
    details: resolved.details,
    pmi: resolved.pmi,
  });

  const includeHidden = options.hiddenLines !== false;
  const includeFills = options.fills !== false;
  const includeAutoCenterlines = options.autoCenterlines !== false;
  const includeBorder = options.border !== false;
  const includeViewLabels = options.viewLabels !== false;
  const faceGuideStyle: FaceGuideStyle = options.faceGuideStyle ?? 'illustration';

  const stream = new PdfContentStream();
  let visiblePaths = 0;
  let hiddenPaths = 0;
  let centerlinePaths = 0;
  let hatchLines = 0;
  let fillPolygons = 0;

  // 1. Sheet border frame
  if (includeBorder) {
    stream.setStroke(PDF_COLORS.border, PDF_LINE_WIDTHS_MM.border);
    stream.rectStrokeMm(layout.borderRect);
  }

  const viewById = new Map<string, SheetViewPlacement>(layout.views.map(v => [v.id, v]));
  const defaultView = layout.views[0];

  // 2. Render each projected view
  for (const view of layout.views) {
    if (options.frameCells) {
      stream.setStroke(PDF_COLORS.cellFrame, PDF_LINE_WIDTHS_MM.cellFrame);
      stream.rectStrokeMm(view.cell);
    }

    // 2a. Vector face fills beneath edges
    if (includeFills && checkFills && view.fills?.length) {
      const checked = checkFills(view.fills);
      for (const fill of checked) {
        const rgb = parseHexColor(fill.color);
        if (!rgb) continue;
        stream.setFill(rgb);
        const rings = fill.polygons.map(ring => ring.map(p => transformViewPoint(view, p)));
        stream.fillPolygonEvenOddMm(rings);
        fillPolygons += rings.length;
      }
    }

    // 2b. Section hatches targeting this view (ISO 128 material presets + inner holes)
    for (const hatch of resolved.sectionHatches) {
      const target = hatch.viewId ? viewById.get(hatch.viewId) : defaultView;
      if (target !== view || !hatch.loops.length) continue;
      hatchLines += drawSectionHatchForPlacement(stream, view, hatch);
    }

    const guides = faceGuideStrokes(view.projection, view.scale * MM_TO_PT, faceGuideStyle);
    const orderedEdges = inkOrder(view.projection.edges);

    // 2c. Hidden edges (dashed)
    if (includeHidden) {
      stream.setStroke(PDF_COLORS.hidden, PDF_LINE_WIDTHS_MM.hidden, DASH_PATTERNS_PT.hidden);
      for (const edge of orderedEdges) {
        if (edge.faceGuide || isPhantomOverlayEdge(edge) || isExplodeTrailEdge(edge)) continue;
        for (const piece of edge.pieces) {
          if (piece.ink !== false && !piece.visible && emitProjectedCurve(stream, view, piece.curve)) {
            hiddenPaths++;
          }
        }
      }
    }

    // 2d. Face guide strokes (thin subtle gray)
    const guideEdges = orderedEdges.filter(e => e.faceGuide);
    if (guideEdges.length) {
      stream.setStroke(PDF_COLORS.faceGuide, PDF_LINE_WIDTHS_MM.faceGuide);
      for (const edge of guideEdges) {
        const curves = guides.get(edge) ?? [];
        for (const curve of curves) {
          if (emitProjectedCurve(stream, view, curve)) visiblePaths++;
        }
      }
    }

    // 2e. Visible outline edges (crisp solid dark ink)
    stream.setStroke(PDF_COLORS.visible, PDF_LINE_WIDTHS_MM.visible);
    for (const edge of orderedEdges) {
      if (edge.faceGuide || isBreakLineEdge(edge) || isPhantomOverlayEdge(edge) || isExplodeTrailEdge(edge)) continue;
      for (const piece of edge.pieces) {
        if (piece.ink !== false && piece.visible && emitProjectedCurve(stream, view, piece.curve)) {
          visiblePaths++;
        }
      }
    }

    // 2e2. Break-view cut lines (thin crisp ISO 128-24 stroke)
    const breakEdges = orderedEdges.filter(e => isBreakLineEdge(e));
    if (breakEdges.length) {
      stream.setStroke(PDF_COLORS.breakLine, PDF_LINE_WIDTHS_MM.breakLine);
      for (const edge of breakEdges) {
        for (const piece of edge.pieces) {
          if (piece.ink !== false && piece.visible && emitProjectedCurve(stream, view, piece.curve)) {
            visiblePaths++;
          }
        }
      }
    }

    // 2e3. ISO 128 PHANTOM alternate-position overlays & phantom explode trails
    const phantomEdges = orderedEdges.filter(
      e => isPhantomOverlayEdge(e) || (isExplodeTrailEdge(e) && explodeTrailLineStyle(e) === 'phantom'),
    );
    if (phantomEdges.length) {
      stream.setStroke(PDF_COLORS.phantom, PDF_LINE_WIDTHS_MM.phantom, DASH_PATTERNS_PT.phantom);
      for (const edge of phantomEdges) {
        for (const piece of edge.pieces) {
          if (piece.ink !== false && piece.visible && emitProjectedCurve(stream, view, piece.curve)) {
            visiblePaths++;
          }
        }
      }
    }

    // 2e4. Center-style explode path trails
    const centerTrailEdges = orderedEdges.filter(
      e => isExplodeTrailEdge(e) && explodeTrailLineStyle(e) === 'center',
    );
    if (centerTrailEdges.length) {
      stream.setStroke(PDF_COLORS.center, PDF_LINE_WIDTHS_MM.center, DASH_PATTERNS_PT.center);
      for (const edge of centerTrailEdges) {
        for (const piece of edge.pieces) {
          if (piece.ink !== false && piece.visible && emitProjectedCurve(stream, view, piece.curve)) {
            centerlinePaths++;
          }
        }
      }
    }

    // 2f. Centerlines (auto circular crosshairs on baseline geometry only + explicit)
    const baseAutoProjection = view.projection.edges.some(e => isPhantomOverlayEdge(e) || isExplodeTrailEdge(e))
      ? { ...view.projection, edges: view.projection.edges.filter(e => !isPhantomOverlayEdge(e) && !isExplodeTrailEdge(e)) }
      : view.projection;
    const autoLines = includeAutoCenterlines ? detectAutoCenterlines(baseAutoProjection) : [];
    const explicitLines = resolved.centerlines.filter(
      cl => (cl.viewId ? viewById.get(cl.viewId) : defaultView) === view,
    );
    const allCenterlines = [...autoLines, ...explicitLines];
    if (allCenterlines.length) {
      stream.setStroke(PDF_COLORS.center, PDF_LINE_WIDTHS_MM.center, DASH_PATTERNS_PT.center);
      for (const cl of allCenterlines) {
        const a = transformViewPoint(view, cl.a);
        const b = transformViewPoint(view, cl.b);
        stream.lineMm(a[0], a[1], b[0], b[1]);
        centerlinePaths++;
      }
    }

    // 2g. View label caption
    if (includeViewLabels) {
      stream.textMm(
        `${view.label} (${layout.scaleLabel})`,
        view.cell.x + view.cell.width / 2,
        view.cell.y + 2.5,
        7.5,
        { bold: true, align: 'center', color: PDF_COLORS.labelText },
      );
    }
  }

  // 2.5. Magnified detail view callouts & clipped detail views
  for (const detail of layout.details) {
    drawDetailCallout(stream, detail);
    const detailPlacement: SheetViewPlacement = {
      id: detail.id,
      label: detail.label,
      cell: detail.cell,
      scale: detail.scale,
      originX: detail.originX,
      originY: detail.originY,
      projection: detail.projection,
      ...(detail.fills !== undefined ? { fills: detail.fills } : {}),
    };
    stream.save();
    if (detail.borderRectMm) {
      stream.clipRectMm(detail.borderRectMm);
    } else if (detail.borderRadiusMm !== undefined) {
      stream.clipCircleMm(detail.centerMm[0], detail.centerMm[1], detail.borderRadiusMm);
    }
    if (includeFills && checkFills && detail.fills?.length) {
      const checked = checkFills(detail.fills);
      for (const fill of checked) {
        const rgb = parseHexColor(fill.color);
        if (!rgb) continue;
        stream.setFill(rgb);
        const rings = fill.polygons.map(ring => ring.map(p => transformViewPoint(detailPlacement, p)));
        stream.fillPolygonEvenOddMm(rings);
        fillPolygons += rings.length;
      }
    }
    for (const hatch of resolved.sectionHatches) {
      const hatchParentId = hatch.viewId ?? defaultView.id;
      if (hatchParentId !== detail.parentId || !hatch.loops.length) continue;
      hatchLines += drawSectionHatchForPlacement(stream, detailPlacement, hatch);
    }
    const detailGuides = faceGuideStrokes(detail.projection, detail.scale * MM_TO_PT, faceGuideStyle);
    const detailEdges = inkOrder(detail.projection.edges);
    if (includeHidden) {
      stream.setStroke(PDF_COLORS.hidden, PDF_LINE_WIDTHS_MM.hidden, DASH_PATTERNS_PT.hidden);
      for (const edge of detailEdges) {
        if (edge.faceGuide) continue;
        for (const piece of edge.pieces) {
          if (piece.ink !== false && !piece.visible && emitProjectedCurve(stream, detailPlacement, piece.curve)) {
            hiddenPaths++;
          }
        }
      }
    }
    stream.setStroke(PDF_COLORS.visible, PDF_LINE_WIDTHS_MM.visible);
    for (const edge of detailEdges) {
      if (edge.faceGuide) {
        const curves = detailGuides.get(edge) ?? [];
        for (const curve of curves) {
          if (emitProjectedCurve(stream, detailPlacement, curve)) visiblePaths++;
        }
        continue;
      }
      for (const piece of edge.pieces) {
        if (piece.ink !== false && piece.visible && emitProjectedCurve(stream, detailPlacement, piece.curve)) {
          visiblePaths++;
        }
      }
    }
    stream.restore();

    stream.setStroke(PDF_COLORS.border, 0.35);
    if (detail.borderRectMm) {
      stream.rectStrokeMm(detail.borderRectMm);
    } else if (detail.borderRadiusMm !== undefined) {
      stream.circleStrokeMm(detail.centerMm[0], detail.centerMm[1], detail.borderRadiusMm);
    }
    const captionY = detail.borderRectMm
      ? detail.borderRectMm.y - 4.5
      : detail.centerMm[1] - (detail.borderRadiusMm ?? 10) - 4.5;
    stream.textMm(detail.label, detail.centerMm[0], Math.max(detail.cell.y + 2, captionY), 7.5, {
      bold: true,
      align: 'center',
      color: PDF_COLORS.labelText,
    });
  }

  // 3. Engineering dimensions, balloons & view-anchored PMI/GD&T callouts
  let dimensionCount = 0;
  for (const dim of resolved.dimensions) {
    const target = dim.viewId ? viewById.get(dim.viewId) : defaultView;
    if (!target) continue;
    drawDimension(
      stream,
      target,
      dim,
      resolved.displayUnit,
      resolved.dimensionTextHeightMm,
      resolved.dimensionFormat,
      resolved.fractionalDenominator,
    );
    dimensionCount++;
  }
  for (const balloon of layout.balloons) {
    drawBalloon(stream, balloon);
  }
  for (const pmiItem of resolved.pmi) {
    if (!pmiItem.anchor) continue;
    const target = pmiItem.viewId ? viewById.get(pmiItem.viewId) : defaultView;
    if (!target) continue;
    drawPmiCalloutOnView(stream, target, pmiItem, resolved.displayUnit);
  }
  for (const note of resolved.notes) {
    const target = note.viewId ? viewById.get(note.viewId) : undefined;
    const anchorMm = target ? transformViewPoint(target, note.position) : note.position;
    const textHeightMm = resolveDimensionTextHeightMm(note.textHeightMm, 3.0);
    const fontSizePt = textHeightMm * MM_TO_PT;
    const lineStepMm = textHeightMm * (note.lineSpacing && note.lineSpacing > 0 ? note.lineSpacing : 1.35);
    const lines = wrapDrawingNoteLines(note.text, note.maxWidthMm, textHeightMm);
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i]) continue;
      stream.textMm(lines[i], anchorMm[0], anchorMm[1] - i * lineStepMm, fontSizePt, {
        align: note.align ?? 'left',
        bold: note.bold === true,
        color: PDF_COLORS.visible,
      });
    }
  }
  if (resolved.sectionCallouts.length) {
    const compiled = compileSectionViewCallouts(resolved.sectionCallouts, layout.views);
    sv_drawSectionCalloutsPdf(stream, compiled);
  }

  // 4. Title block, BOM table & Semantic PMI / GD&T schedule table
  if (layout.titleBlockRect && resolved.titleBlock) {
    drawTitleBlock(
      stream,
      layout.titleBlockRect,
      resolved.titleBlock,
      layout.scaleLabel,
      layout.projectionAngle,
      resolved.displayUnit,
    );
  }
  const shopCompiled = compileShopAnnotations(
    {
      holeTable: resolved.holeTable,
      bendTable: resolved.bendTable,
      boltCircles: resolved.boltCircles,
      centermarks: resolved.centermarks,
      ordinateDimensions: resolved.ordinateDimensions,
      revisionClouds: resolved.revisionClouds,
    },
    layout,
  );
  if (
    shopCompiled.rects.length > 0 ||
    shopCompiled.lines.length > 0 ||
    shopCompiled.circles.length > 0 ||
    shopCompiled.arcs.length > 0 ||
    shopCompiled.texts.length > 0
  ) {
    sa_drawShopAnnotationsPdf(stream, shopCompiled);
  }
  if (layout.bomRect && resolved.bom.length) {
    drawBomTable(stream, layout.bomRect, resolved.bom, resolved.displayUnit);
  }
  if (layout.pmiTableRect && resolved.pmi.length) {
    drawPmiTable(stream, layout.pmiTableRect, resolved.pmi, resolved.displayUnit);
  }

  const widthPt = layout.sheetWidthMm * MM_TO_PT;
  const heightPt = layout.sheetHeightMm * MM_TO_PT;
  const title = resolved.titleBlock?.title ?? 'BaroCSS CAD Engineering Drawing';

  return {
    contentStream: stream.toString(),
    widthPt,
    heightPt,
    title,
    layout,
    stats: {
      visiblePaths,
      hiddenPaths,
      centerlinePaths,
      dimensionCount,
      hatchLines,
      fillPolygons,
      bomRows: resolved.bom.length,
      detailViews: layout.details.length,
      balloons: layout.balloons.length,
      pmiCount: resolved.pmi.length,
      substitutedChars: stream.substitutedChars,
    },
  };
}

/**
 * Render a `ProjectionDocument` or `DrawingSheetInput` to a deterministic, pure-TypeScript
 * vector PDF 1.4 engineering drawing sheet (zero native dependencies, zero `node:*` imports).
 */
export function renderPdf(
  input: ProjectionDocument | DrawingSheetInput,
  options: PdfRenderOptions = {},
): PdfRenderResult {
  const built = buildDrawingPdfContent(input, options, checkedProjectedFills);
  const { bytes, text } = assemblePdf14(built.widthPt, built.heightPt, built.contentStream, built.title);

  return {
    contract: PDF_WRITER_VERSION,
    bytes,
    text,
    widthPt: built.widthPt,
    heightPt: built.heightPt,
    widthMm: built.layout.sheetWidthMm,
    heightMm: built.layout.sheetHeightMm,
    scale: built.layout.scale,
    scaleLabel: built.layout.scaleLabel,
    viewCount: built.layout.views.length,
    layout: built.layout,
    stats: {
      ...built.stats,
      byteLength: bytes.byteLength,
    },
  };
}

/** Convenience wrapper returning only the raw PDF 1.4 bytes. */
export function renderPdfBytes(
  input: ProjectionDocument | DrawingSheetInput,
  options: PdfRenderOptions = {},
): Uint8Array {
  return renderPdf(input, options).bytes;
}

/** Tree-shakeable wireframe-only PDF byte renderer (skips fill polygon validation when no fills exist). */
export function renderPdfBytesWireframe(
  input: ProjectionDocument | DrawingSheetInput,
  options: PdfRenderOptions = {},
): Uint8Array {
  const built = buildDrawingPdfContent(input, options);
  return assemblePdf14(built.widthPt, built.heightPt, built.contentStream, built.title).bytes;
}

// ---- Automated Engineering Verification PDF Report (#3371 P0 #2) ----

export type EngineeringVerificationStatus = 'PASS' | 'WARN' | 'FAIL' | 'INFO';

export interface EngineeringReportPartMeta {
  readonly partName: string;
  readonly partNumber?: string;
  readonly revision?: string;
  readonly material?: string;
  readonly massGrams?: number;
  readonly volumeMm3?: number;
  readonly surfaceAreaMm2?: number;
  readonly boundingBoxMm?: readonly [number, number, number];
  readonly author?: string;
  readonly organization?: string;
  readonly date?: string;
  readonly digest?: string;
  /** Optional custom metadata fields displayed in the Part Metadata card and Page 2 title block. */
  readonly customFields?: readonly DrawingTitleBlockCustomField[];
}

export interface EngineeringReportBoundaryItem {
  readonly kind: 'constraint' | 'load' | 'thermal' | 'environment';
  readonly label: string;
  readonly detail: string;
}

export interface EngineeringReportKpiRow {
  readonly category: string;
  readonly metric: string;
  readonly measured: string;
  readonly limit: string;
  readonly status: EngineeringVerificationStatus;
}

export interface EngineeringReportStressBin {
  readonly label: string;
  readonly fraction: number;
  readonly colorHex?: string;
}

export interface EngineeringReportStressSummary {
  readonly maxVonMisesMPa: number;
  readonly yieldStrengthMPa?: number;
  readonly minSafetyFactor: number;
  readonly maxDisplacementMM: number;
  readonly converged?: boolean;
  readonly iterations?: number;
  readonly bins?: readonly EngineeringReportStressBin[];
}

export interface EngineeringReportThermalSummary {
  readonly minTempC: number;
  readonly maxTempC: number;
  readonly meanTempC: number;
  readonly maxHeatFluxWPerM2?: number;
  readonly converged?: boolean;
  readonly mode?: 'steady' | 'transient';
}

export interface EngineeringReportDfmSummary {
  readonly process?: string;
  readonly manufacturable?: boolean;
  readonly minWallMM?: number;
  readonly draftIssues?: number;
  readonly undercuts?: number;
  readonly estimatedUnitCostUsd?: number;
  readonly recommendations?: readonly string[];
}

export interface EngineeringReportInput {
  readonly title?: string;
  readonly subtitle?: string;
  readonly part: EngineeringReportPartMeta;
  readonly overallStatus?: 'PASS' | 'WARN' | 'FAIL';
  readonly boundaryConditions?: readonly EngineeringReportBoundaryItem[];
  readonly kpis?: readonly EngineeringReportKpiRow[];
  readonly fea?: EngineeringReportStressSummary;
  readonly thermal?: EngineeringReportThermalSummary;
  readonly dfm?: EngineeringReportDfmSummary;
  readonly notes?: readonly string[];
  /** Optional 2D orthographic/isometric drawing views appended as Page 2 vector HLR sheet. */
  readonly views?: ProjectionDocument | DrawingSheetInput;
  readonly viewOptions?: PdfRenderOptions;
}

export interface EngineeringReportPdfOptions {
  readonly sheetSize?: 'A4' | 'A3' | 'ANSI-A' | 'ANSI-B';
  readonly orientation?: 'portrait' | 'landscape';
  /** Presentation-layer display unit (`'mm'` default, or `'in'` for imperial dimensions/mass/volume). */
  readonly displayUnit?: DrawingDisplayUnit;
  /** Additional custom metadata fields appended to the report metadata card and Page 2 title block. */
  readonly customFields?: readonly DrawingTitleBlockCustomField[];
}

export interface EngineeringReportPdfResult {
  readonly contract: typeof ENGINEERING_REPORT_PDF_VERSION;
  readonly bytes: Uint8Array;
  readonly text: string;
  readonly pageCount: number;
  readonly overallStatus: 'PASS' | 'WARN' | 'FAIL';
  readonly passCount: number;
  readonly warnCount: number;
  readonly failCount: number;
  readonly byteLength: number;
}

function statusBadgeColors(status: EngineeringVerificationStatus): { readonly bg: RgbTriple; readonly text: RgbTriple } {
  if (status === 'PASS') return { bg: PDF_COLORS.passFill, text: PDF_COLORS.white };
  if (status === 'WARN') return { bg: PDF_COLORS.warnFill, text: PDF_COLORS.white };
  if (status === 'FAIL') return { bg: PDF_COLORS.failFill, text: PDF_COLORS.white };
  return { bg: PDF_COLORS.infoFill, text: PDF_COLORS.white };
}

const truncateText = truncateDrawingText;

function deriveOverallStatus(
  explicit: EngineeringReportInput['overallStatus'],
  kpis: readonly EngineeringReportKpiRow[],
  fea?: EngineeringReportStressSummary,
  dfm?: EngineeringReportDfmSummary,
): 'PASS' | 'WARN' | 'FAIL' {
  if (explicit) return explicit;
  if (kpis.some(r => r.status === 'FAIL')) return 'FAIL';
  if (fea && (fea.converged === false || fea.minSafetyFactor < 1.0)) return 'FAIL';
  if (dfm && dfm.manufacturable === false) return 'FAIL';
  if (kpis.some(r => r.status === 'WARN')) return 'WARN';
  if (fea && fea.minSafetyFactor < 1.5) return 'WARN';
  return 'PASS';
}

/**
 * Render an automated, deterministic pure-TS Engineering Verification PDF 1.4 Report
 * combining part metadata, mass properties, boundary conditions/loads, FEA/Thermal/DFM
 * executive summaries, a PASS/WARN/FAIL KPI scorecard, and optional Page 2 vector HLR views.
 */
export function renderEngineeringReportPdf(
  input: EngineeringReportInput,
  options: EngineeringReportPdfOptions = {},
): EngineeringReportPdfResult {
  const sheetKey = options.sheetSize ?? 'A4';
  const orientation = options.orientation ?? 'portrait';
  const displayUnit: DrawingDisplayUnit = options.displayUnit ?? 'mm';
  const reportCustomFields: readonly DrawingTitleBlockCustomField[] = [
    ...(input.part.customFields ?? []),
    ...(options.customFields ?? []),
  ];
  const baseDims = sheetKey === 'A3'
    ? { w: 297, h: 420 }
    : sheetKey === 'ANSI-A'
      ? { w: 215.9, h: 279.4 }
      : sheetKey === 'ANSI-B'
        ? { w: 279.4, h: 431.8 }
        : { w: 210, h: 297 };
  const sheetW = orientation === 'landscape' ? Math.max(baseDims.w, baseDims.h) : Math.min(baseDims.w, baseDims.h);
  const sheetH = orientation === 'landscape' ? Math.min(baseDims.w, baseDims.h) : Math.max(baseDims.w, baseDims.h);
  const margin = 12;
  const contentW = sheetW - margin * 2;
  const fmtDisp = (mm: number) =>
    displayUnit === 'in' ? `${convertLengthFromMm(mm, 'in').toFixed(5)} in` : `${mm.toFixed(4)} mm`;
  const fmtWall = (mm: number) =>
    displayUnit === 'in' ? `${convertLengthFromMm(mm, 'in').toFixed(3)} in` : `${mm.toFixed(2)} mm`;

  const kpis: EngineeringReportKpiRow[] = [...(input.kpis ?? [])];
  if (kpis.length === 0) {
    if (input.fea) {
      kpis.push({
        category: 'FEA',
        metric: 'Peak von Mises Stress',
        measured: `${input.fea.maxVonMisesMPa.toFixed(2)} MPa`,
        limit: input.fea.yieldStrengthMPa ? `${input.fea.yieldStrengthMPa.toFixed(1)} MPa yield` : '-',
        status: input.fea.minSafetyFactor >= 1.5 ? 'PASS' : input.fea.minSafetyFactor >= 1.0 ? 'WARN' : 'FAIL',
      });
      kpis.push({
        category: 'FEA',
        metric: 'Minimum Safety Factor (FoS)',
        measured: `${input.fea.minSafetyFactor.toFixed(2)}x`,
        limit: '>= 1.50x',
        status: input.fea.minSafetyFactor >= 1.5 ? 'PASS' : input.fea.minSafetyFactor >= 1.0 ? 'WARN' : 'FAIL',
      });
      kpis.push({
        category: 'FEA',
        metric: 'Max Displacement',
        measured: fmtDisp(input.fea.maxDisplacementMM),
        limit: 'Info',
        status: 'INFO',
      });
    }
    if (input.thermal) {
      kpis.push({
        category: 'Thermal',
        metric: 'Peak Temperature',
        measured: `${input.thermal.maxTempC.toFixed(2)} C`,
        limit: `Mean ${input.thermal.meanTempC.toFixed(1)} C`,
        status: input.thermal.converged === false ? 'FAIL' : 'PASS',
      });
    }
    if (input.dfm) {
      kpis.push({
        category: 'DFM',
        metric: `Manufacturability (${input.dfm.process ?? 'CNC'})`,
        measured: input.dfm.minWallMM !== undefined ? `Min wall ${fmtWall(input.dfm.minWallMM)}` : 'Checked',
        limit: input.dfm.undercuts !== undefined ? `${input.dfm.undercuts} undercuts` : '0 critical',
        status: input.dfm.manufacturable === false ? 'FAIL' : 'PASS',
      });
    }
  }

  let passCount = 0;
  let warnCount = 0;
  let failCount = 0;
  for (const row of kpis) {
    if (row.status === 'PASS') passCount++;
    else if (row.status === 'WARN') warnCount++;
    else if (row.status === 'FAIL') failCount++;
  }

  const overallStatus = deriveOverallStatus(input.overallStatus, kpis, input.fea, input.dfm);
  const title = input.title ?? `Engineering Verification Report - ${input.part.partName}`;
  const subtitle = input.subtitle ?? 'Automated Deterministic CAD / CAE Verification Summary';

  const stream = new PdfContentStream();

  // Outer frame
  stream.setStroke(PDF_COLORS.cellFrame, 0.35);
  stream.rectMm(margin, margin, contentW, sheetH - margin * 2, false);

  // Top dark header banner
  let cursorY = sheetH - margin;
  const headerH = 22;
  cursorY -= headerH;
  stream.fillRectMm(margin, cursorY, contentW, headerH, PDF_COLORS.headerDark);
  stream.textMm(truncateText(title, 68), margin + 4, cursorY + 13, 12.5, { bold: true, color: PDF_COLORS.white });
  stream.textMm(truncateText(subtitle, 84), margin + 4, cursorY + 6.5, 8, { color: PDF_COLORS.cellFrame });

  const badge = statusBadgeColors(overallStatus);
  const badgeW = 28;
  const badgeH = 10;
  stream.fillRectMm(margin + contentW - badgeW - 4, cursorY + 6, badgeW, badgeH, badge.bg);
  stream.textMm(overallStatus, margin + contentW - badgeW / 2 - 4, cursorY + 9.2, 9.5, {
    bold: true,
    align: 'center',
    color: badge.text,
  });

  // 1. Part Metadata & Mass Properties card
  const metaCustomRows = partitionTitleBlockCustomFields(reportCustomFields);
  cursorY -= 5;
  const metaH = 28 + metaCustomRows.length * 6.5;
  cursorY -= metaH;
  stream.fillRectMm(margin + 3, cursorY, contentW - 6, metaH, PDF_COLORS.titleBg);
  stream.setStroke(PDF_COLORS.cellFrame, 0.25);
  stream.rectMm(margin + 3, cursorY, contentW - 6, metaH, false);
  stream.textMm(
    `1. PART METADATA & MASS PROPERTIES (${displayUnit.toUpperCase()})`,
    margin + 6,
    cursorY + metaH - 5.5,
    8.5,
    { bold: true, color: PDF_COLORS.visible },
  );

  const leftColX = margin + 6;
  const midColX = margin + contentW * 0.36;
  const rightColX = margin + contentW * 0.68;
  const row1Y = cursorY + metaH - 12;
  const row2Y = cursorY + metaH - 18;
  const row3Y = cursorY + metaH - 24;

  const p = input.part;
  const massText = p.massGrams !== undefined
    ? (displayUnit === 'in' ? formatDisplayMass(p.massGrams, 'in') : `${p.massGrams.toFixed(2)} g`)
    : '-';
  const volumeText = p.volumeMm3 !== undefined
    ? (displayUnit === 'in'
        ? `${(p.volumeMm3 / (MM_PER_INCH * MM_PER_INCH * MM_PER_INCH)).toFixed(3)} in3`
        : `${p.volumeMm3.toFixed(1)} mm3`)
    : '-';
  stream.textMm(`Part: ${truncateText(p.partName, 26)}`, leftColX, row1Y, 7.5, { color: PDF_COLORS.labelText });
  stream.textMm(`Part No.: ${truncateText(p.partNumber ?? '-', 22)}`, leftColX, row2Y, 7.5, { color: PDF_COLORS.labelText });
  stream.textMm(`Revision: ${p.revision ?? 'A'}`, leftColX, row3Y, 7.5, { color: PDF_COLORS.labelText });

  stream.textMm(`Material: ${truncateText(p.material ?? 'Unspecified', 24)}`, midColX, row1Y, 7.5, { color: PDF_COLORS.labelText });
  stream.textMm(`Mass: ${massText}`, midColX, row2Y, 7.5, { color: PDF_COLORS.labelText });
  stream.textMm(`Volume: ${volumeText}`, midColX, row3Y, 7.5, { color: PDF_COLORS.labelText });

  const bboxText = p.boundingBoxMm
    ? (displayUnit === 'in'
        ? `${convertLengthFromMm(p.boundingBoxMm[0], 'in').toFixed(3)} x ${convertLengthFromMm(p.boundingBoxMm[1], 'in').toFixed(3)} x ${convertLengthFromMm(p.boundingBoxMm[2], 'in').toFixed(3)} in`
        : `${p.boundingBoxMm[0].toFixed(1)} x ${p.boundingBoxMm[1].toFixed(1)} x ${p.boundingBoxMm[2].toFixed(1)} mm`)
    : '-';
  stream.textMm(`Envelope: ${bboxText}`, rightColX, row1Y, 7.5, { color: PDF_COLORS.labelText });
  stream.textMm(`Date: ${p.date ?? '2026-12-11'}`, rightColX, row2Y, 7.5, { color: PDF_COLORS.labelText });
  stream.textMm(`Digest: ${p.digest ? truncateText(p.digest, 16) : '-'}`, rightColX, row3Y, 7.5, { color: PDF_COLORS.mutedText });

  for (let r = 0; r < metaCustomRows.length; r++) {
    const row = metaCustomRows[r];
    const ry = cursorY + metaH - 30.5 - r * 6.5;
    const colW = (contentW - 12) / row.length;
    const maxChars = Math.max(12, Math.floor(colW / 1.9));
    for (let c = 0; c < row.length; c++) {
      const entry = row[c];
      stream.textMm(
        truncateText(`${entry.label}: ${entry.value}`, maxChars),
        margin + 6 + c * colW,
        ry,
        7.2,
        { color: PDF_COLORS.labelText },
      );
    }
  }

  // 2. FEA / Thermal / DFM Executive Summary & Stress Utilization Bar
  if (input.fea || input.thermal || input.dfm) {
    cursorY -= 5;
    const summaryH = input.fea ? 36 : 24;
    cursorY -= summaryH;
    stream.setStroke(PDF_COLORS.cellFrame, 0.25);
    stream.rectMm(margin + 3, cursorY, contentW - 6, summaryH, false);
    stream.textMm('2. SIMULATION & DFM EXECUTIVE SUMMARY', margin + 6, cursorY + summaryH - 5.5, 8.5, {
      bold: true,
      color: PDF_COLORS.visible,
    });

    let lineY = cursorY + summaryH - 12;
    if (input.fea) {
      const fea = input.fea;
      stream.textMm(
        `Structural FEA: Max von Mises ${fea.maxVonMisesMPa.toFixed(2)} MPa | Min FoS ${fea.minSafetyFactor.toFixed(2)}x | Max Disp ${fmtDisp(fea.maxDisplacementMM)}${fea.converged === false ? ' (UNCONVERGED)' : ' (Converged)'}`,
        margin + 6,
        lineY,
        7.5,
        { bold: true, color: PDF_COLORS.visible },
      );
      lineY -= 7;

      // Vector Stress Utilization / Distribution Gauge Bar
      const barX = margin + 6;
      const barW = contentW - 12;
      const barH = 6;
      stream.fillRectMm(barX, lineY - 1, barW, barH, PDF_COLORS.titleBg);
      if (fea.bins && fea.bins.length > 0) {
        let bx = barX;
        for (let i = 0; i < fea.bins.length; i++) {
          const bin = fea.bins[i];
          const w = Math.max(0, Math.min(1, bin.fraction)) * barW;
          const color = (bin.colorHex ? parseHexColor(bin.colorHex) : null)
            ?? REPORT_STRESS_PALETTE[Math.min(i, REPORT_STRESS_PALETTE.length - 1)];
          if (w > 0.2) stream.fillRectMm(bx, lineY - 1, w, barH, color);
          bx += w;
        }
      } else {
        const yieldRef = fea.yieldStrengthMPa && fea.yieldStrengthMPa > 0
          ? fea.yieldStrengthMPa
          : fea.maxVonMisesMPa * Math.max(fea.minSafetyFactor, 0.01);
        const utilization = yieldRef > 0 ? Math.max(0.02, Math.min(1, fea.maxVonMisesMPa / yieldRef)) : 0;
        const barColor = fea.minSafetyFactor >= 1.5
          ? PDF_COLORS.passFill
          : fea.minSafetyFactor >= 1.0
            ? PDF_COLORS.warnFill
            : PDF_COLORS.failFill;
        stream.fillRectMm(barX, lineY - 1, barW * utilization, barH, barColor);
        stream.textMm(
          `Yield Utilization: ${(utilization * 100).toFixed(1)}%`,
          barX + barW - 2,
          lineY + 0.8,
          6.8,
          { align: 'right', bold: true, color: PDF_COLORS.labelText },
        );
      }
      stream.setStroke(PDF_COLORS.cellFrame, 0.2);
      stream.rectMm(barX, lineY - 1, barW, barH, false);
      lineY -= 6;
    }

    if (input.thermal) {
      const th = input.thermal;
      stream.textMm(
        `Thermal (${th.mode ?? 'steady'}): Min ${th.minTempC.toFixed(1)} C | Mean ${th.meanTempC.toFixed(1)} C | Max ${th.maxTempC.toFixed(1)} C${th.maxHeatFluxWPerM2 !== undefined ? ` | Peak Flux ${th.maxHeatFluxWPerM2.toFixed(1)} W/m2` : ''}`,
        margin + 6,
        lineY,
        7.5,
        { color: PDF_COLORS.labelText },
      );
      lineY -= 5.5;
    }

    if (input.dfm) {
      const dfm = input.dfm;
      stream.textMm(
        `DFM (${dfm.process ?? 'General'}): ${dfm.manufacturable === false ? 'ACTION REQUIRED' : 'OK'}${dfm.minWallMM !== undefined ? ` | Min Wall ${fmtWall(dfm.minWallMM)}` : ''}${dfm.draftIssues !== undefined ? ` | Draft Issues ${dfm.draftIssues}` : ''}${dfm.undercuts !== undefined ? ` | Undercuts ${dfm.undercuts}` : ''}${dfm.estimatedUnitCostUsd !== undefined ? ` | Est. $${dfm.estimatedUnitCostUsd.toFixed(2)}/unit` : ''}`,
        margin + 6,
        lineY,
        7.5,
        { color: PDF_COLORS.labelText },
      );
    }
  }

  // 3. Boundary Conditions & Loads Table
  const bcs = input.boundaryConditions ?? [];
  if (bcs.length > 0) {
    cursorY -= 5;
    const rowH = 5.5;
    const maxRows = Math.min(bcs.length, 6);
    const tableH = 12 + maxRows * rowH;
    cursorY -= tableH;
    const tableX = margin + 3;
    const tableW = contentW - 6;

    stream.textMm('3. BOUNDARY CONDITIONS & LOADS', tableX + 2, cursorY + tableH - 4.5, 8.5, {
      bold: true,
      color: PDF_COLORS.visible,
    });
    const headY = cursorY + tableH - 11.5;
    stream.fillRectMm(tableX, headY, tableW, rowH, PDF_COLORS.titleBg);
    stream.setStroke(PDF_COLORS.cellFrame, 0.2);
    stream.rectMm(tableX, cursorY, tableW, tableH - 6, false);

    let cx = tableX;
    for (let c = 0; c < REPORT_BC_HEADERS.length; c++) {
      const w = tableW * REPORT_BC_RATIOS[c];
      stream.textMm(REPORT_BC_HEADERS[c], cx + 2, headY + 1.6, 6.8, { bold: true, color: PDF_COLORS.visible });
      if (c > 0) stream.lineMm(cx, cursorY, cx, headY + rowH);
      cx += w;
    }

    for (let r = 0; r < maxRows; r++) {
      const item = bcs[r];
      const ry = headY - (r + 1) * rowH;
      stream.setStroke(PDF_COLORS.cellFrame, 0.15);
      stream.lineMm(tableX, ry + rowH, tableX + tableW, ry + rowH);
      const cells = [item.kind.toUpperCase(), truncateText(item.label, 28), truncateText(item.detail, 56)];
      let colX = tableX;
      for (let c = 0; c < cells.length; c++) {
        stream.textMm(cells[c], colX + 2, ry + 1.6, 6.8, { color: PDF_COLORS.labelText });
        colX += tableW * REPORT_BC_RATIOS[c];
      }
    }
  }

  // 4. Verification KPI Scorecard Table
  cursorY -= 5;
  const kpiRowH = 6;
  const maxKpiRows = Math.min(kpis.length, 12);
  const kpiTableH = 12 + Math.max(1, maxKpiRows) * kpiRowH;
  cursorY -= kpiTableH;
  const kpiX = margin + 3;
  const kpiW = contentW - 6;

  stream.textMm(
    `4. VERIFICATION SCORECARD (${passCount} PASS, ${warnCount} WARN, ${failCount} FAIL)`,
    kpiX + 2,
    cursorY + kpiTableH - 4.5,
    8.5,
    { bold: true, color: PDF_COLORS.visible },
  );
  const kpiHeadY = cursorY + kpiTableH - 12;
  stream.fillRectMm(kpiX, kpiHeadY, kpiW, kpiRowH, PDF_COLORS.titleBg);
  stream.setStroke(PDF_COLORS.cellFrame, 0.25);
  stream.rectMm(kpiX, cursorY, kpiW, kpiTableH - 6, false);

  let kcx = kpiX;
  for (let c = 0; c < REPORT_KPI_HEADERS.length; c++) {
    const w = kpiW * REPORT_KPI_RATIOS[c];
    stream.textMm(REPORT_KPI_HEADERS[c], kcx + 2, kpiHeadY + 1.8, 6.8, { bold: true, color: PDF_COLORS.visible });
    if (c > 0) stream.lineMm(kcx, cursorY, kcx, kpiHeadY + kpiRowH);
    kcx += w;
  }

  for (let r = 0; r < maxKpiRows; r++) {
    const row = kpis[r];
    const ry = kpiHeadY - (r + 1) * kpiRowH;
    const rowTint = row.status === 'FAIL'
      ? PDF_COLORS.failTint
      : row.status === 'WARN'
        ? PDF_COLORS.warnTint
        : row.status === 'PASS'
          ? PDF_COLORS.passTint
          : null;
    if (rowTint) stream.fillRectMm(kpiX + 0.2, ry + 0.1, kpiW - 0.4, kpiRowH - 0.2, rowTint);
    stream.setStroke(PDF_COLORS.cellFrame, 0.15);
    stream.lineMm(kpiX, ry + kpiRowH, kpiX + kpiW, ry + kpiRowH);

    const cells = [
      truncateText(row.category, 14),
      truncateText(row.metric, 32),
      truncateText(row.measured, 20),
      truncateText(row.limit, 18),
      row.status,
    ];
    let colX = kpiX;
    for (let c = 0; c < cells.length; c++) {
      const w = kpiW * REPORT_KPI_RATIOS[c];
      if (c === 4) {
        const sc = statusBadgeColors(row.status);
        stream.fillRectMm(colX + 2, ry + 1, w - 4, kpiRowH - 2, sc.bg);
        stream.textMm(cells[c], colX + w / 2, ry + 2, 6.5, { bold: true, align: 'center', color: sc.text });
      } else {
        stream.textMm(cells[c], colX + 2, ry + 1.8, 6.8, { color: PDF_COLORS.labelText });
      }
      colX += w;
    }
  }

  // 5. Recommendations & Engineering Notes
  const combinedNotes: string[] = [
    ...(input.dfm?.recommendations ?? []),
    ...(input.notes ?? []),
  ];
  if (combinedNotes.length > 0 && cursorY > margin + 18) {
    cursorY -= 6;
    stream.textMm('5. RECOMMENDATIONS & NOTES', margin + 5, cursorY, 8, { bold: true, color: PDF_COLORS.visible });
    cursorY -= 5;
    for (let i = 0; i < combinedNotes.length && cursorY > margin + 10; i++) {
      stream.textMm(`- ${truncateText(combinedNotes[i], 96)}`, margin + 6, cursorY, 7, { color: PDF_COLORS.labelText });
      cursorY -= 4.5;
    }
  }

  // Footer
  stream.textMm(
    `Generated deterministically by @barocss/cad-projection/pdf (${ENGINEERING_REPORT_PDF_VERSION})`,
    margin + 4,
    margin + 3,
    6.5,
    { color: PDF_COLORS.mutedText },
  );
  stream.textMm(
    input.views ? 'Page 1 of 2' : 'Page 1 of 1',
    margin + contentW - 4,
    margin + 3,
    6.5,
    { align: 'right', color: PDF_COLORS.mutedText },
  );

  const pages: PdfPageSpec[] = [
    {
      widthPt: sheetW * MM_TO_PT,
      heightPt: sheetH * MM_TO_PT,
      contentStream: stream.toString(),
    },
  ];

  if (input.views) {
    const drawingBuilt = buildDrawingPdfContent(input.views, {
      sheet: sheetKey,
      orientation: 'landscape',
      displayUnit,
      ...(reportCustomFields.length > 0 ? { customFields: reportCustomFields } : {}),
      ...input.viewOptions,
    }, checkedProjectedFills);
    pages.push({
      widthPt: drawingBuilt.widthPt,
      heightPt: drawingBuilt.heightPt,
      contentStream: drawingBuilt.contentStream,
    });
  }

  const { bytes, text } = assembleMultiPagePdf14(pages, title);
  return {
    contract: ENGINEERING_REPORT_PDF_VERSION,
    bytes,
    text,
    pageCount: pages.length,
    overallStatus,
    passCount,
    warnCount,
    failCount,
    byteLength: bytes.byteLength,
  };
}

/** Convenience wrapper returning only the raw Engineering Verification PDF 1.4 bytes. */
export function renderEngineeringReportPdfBytes(
  input: EngineeringReportInput,
  options: EngineeringReportPdfOptions = {},
): Uint8Array {
  return renderEngineeringReportPdf(input, options).bytes;
}

function sv_drawSectionCalloutsPdf(
  stream: PdfContentStream,
  compiled: CompiledSectionCallouts,
): void {
  for (const ln of compiled.lines) {
    const widthMm = ln.style === 'thick' ? 0.6 : 0.25;
    const dash = ln.style === 'chain' ? DASH_PATTERNS_PT.center : DASH_PATTERNS_PT.solid;
    stream.setStroke(PDF_COLORS.visible, widthMm, dash);
    stream.lineMm(ln.a[0], ln.a[1], ln.b[0], ln.b[1]);
  }
  for (const pl of compiled.polylines) {
    stream.setStroke(PDF_COLORS.visible, pl.style === 'thick' ? 0.55 : 0.28, DASH_PATTERNS_PT.solid);
    stream.polylineMm(pl.points, pl.closed);
  }
  for (const ar of compiled.arrows) {
    stream.setStroke(PDF_COLORS.visible, 0.3, DASH_PATTERNS_PT.solid);
    stream.lineMm(ar.tail[0], ar.tail[1], ar.tip[0], ar.tip[1]);
    stream.setFill(PDF_COLORS.visible);
    stream.fillPolygonEvenOddMm([[ar.tip, ar.wingA, ar.wingB]]);
  }
  for (const lb of compiled.labels) {
    const fontSizePt = lb.heightMm * MM_TO_PT;
    stream.textMm(lb.text, lb.position[0], lb.position[1] - lb.heightMm * 0.34, fontSizePt, {
      bold: true,
      align: 'center',
      color: PDF_COLORS.visible,
    });
  }
}
