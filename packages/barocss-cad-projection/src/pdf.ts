import { dxfHatchLines, type BrepProjection, type ProjectedCurve, type ProjectedEdge } from '@barocss/cad';
import { validateCurve } from './curves.js';
import { faceGuideStrokes, type FaceGuideStyle } from './face-guide-strokes.js';
import { checkedProjectedFills } from './fill-selection.js';
import type { ProjectionDocument } from './project.js';
import {
  computeSheetLayout,
  detectAutoCenterlines,
  projectionSymbolGeometry,
  resolveSheetInput,
  transformViewPoint,
  type DrawingBomRow,
  type DrawingCenterline,
  type DrawingDimension,
  type DrawingProjectionAngle,
  type DrawingSectionHatch,
  type DrawingSheetInput,
  type DrawingTitleBlock,
  type SheetLayout,
  type SheetLayoutOptions,
  type SheetRect,
  type SheetViewPlacement,
} from './sheet-layout.js';

export {
  DEFAULT_SHEET_VIEW_LABELS,
  SHEET_SIZES_MM,
  STANDARD_SCALES,
  computeSheetLayout,
  detectAutoCenterlines,
  formatScaleLabel,
  projectionSymbolGeometry,
  resolveSheetSizeMm,
  type CustomSheetSize,
  type DrawingBomRow,
  type DrawingCenterline,
  type DrawingDimension,
  type DrawingProjectionAngle,
  type DrawingSectionHatch,
  type DrawingSheetInput,
  type DrawingTitleBlock,
  type DrawingTitleBlockFieldToggles,
  type SheetDimensionsMm,
  type SheetLayout,
  type SheetLayoutOptions,
  type SheetOrientation,
  type SheetRect,
  type SheetSize,
  type SheetSizeName,
  type SheetViewPlacement,
} from './sheet-layout.js';

export const PDF_WRITER_VERSION = 'barocss-projection-pdf-v1';

const MM_TO_PT = 72 / 25.4;
const PDF_HEADER_BYTES = Object.freeze([
  0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, // %PDF-1.4\n
  0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a, // binary comment marker
]);

interface RgbTriple {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

const PDF_COLORS = Object.freeze({
  border: Object.freeze({ r: 0.08, g: 0.1, b: 0.14 }),
  visible: Object.freeze({ r: 0.06, g: 0.09, b: 0.14 }),
  hidden: Object.freeze({ r: 0.42, g: 0.46, b: 0.52 }),
  center: Object.freeze({ r: 0.12, g: 0.42, b: 0.72 }),
  dim: Object.freeze({ r: 0.1, g: 0.34, b: 0.24 }),
  hatch: Object.freeze({ r: 0.34, g: 0.38, b: 0.44 }),
  faceGuide: Object.freeze({ r: 0.62, g: 0.66, b: 0.72 }),
  cellFrame: Object.freeze({ r: 0.82, g: 0.85, b: 0.89 }),
  titleBg: Object.freeze({ r: 0.96, g: 0.97, b: 0.98 }),
  labelText: Object.freeze({ r: 0.22, g: 0.26, b: 0.32 }),
  mutedText: Object.freeze({ r: 0.42, g: 0.46, b: 0.52 }),
});

const PDF_LINE_WIDTHS_MM = Object.freeze({
  border: 0.5,
  titleGrid: 0.25,
  visible: 0.35,
  hidden: 0.18,
  center: 0.18,
  dim: 0.18,
  hatch: 0.15,
  faceGuide: 0.15,
  cellFrame: 0.15,
});

const DASH_PATTERNS_PT = Object.freeze({
  solid: '[] 0 d',
  hidden: '[4 3] 0 d',
  center: '[8 2 1.5 2] 0 d',
});

const BOM_COLUMN_RATIOS: readonly number[] = Object.freeze([0.09, 0.22, 0.34, 0.15, 0.09, 0.11]);
const BOM_HEADERS: readonly string[] = Object.freeze(['ITEM', 'PART NO.', 'DESCRIPTION', 'MATERIAL', 'QTY', 'MASS (g)']);

const WINANSI_SPECIAL_OCTAL: Readonly<Record<number, string>> = Object.freeze({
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
}

export interface PdfRenderStats {
  readonly visiblePaths: number;
  readonly hiddenPaths: number;
  readonly centerlinePaths: number;
  readonly dimensionCount: number;
  readonly hatchLines: number;
  readonly fillPolygons: number;
  readonly bomRows: number;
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

function pdfLiteral(text: string): string {
  let out = '(';
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code === 0x28) out += '\\(';
    else if (code === 0x29) out += '\\)';
    else if (code === 0x5c) out += '\\\\';
    else if (code >= 0x20 && code <= 0x7e) out += ch;
    else if (WINANSI_SPECIAL_OCTAL[code] !== undefined) out += WINANSI_SPECIAL_OCTAL[code];
    else if (code >= 0xa0 && code <= 0xff) out += '\\' + code.toString(8).padStart(3, '0');
    else out += '?';
  }
  return out + ')';
}

function approxTextWidthMm(text: string, fontSizePt: number): number {
  return (text.length * fontSizePt * 0.54) / MM_TO_PT;
}

class PdfContentStream {
  private readonly ops: string[] = [];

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

  circleStrokeMm(cx: number, cy: number, r: number): void {
    if (!(r > 1e-6)) return;
    const k = 0.5522847498307936 * r;
    const parts = [
      `${pt(cx + r)} ${pt(cy)} m`,
      `${pt(cx + r)} ${pt(cy + k)} ${pt(cx + k)} ${pt(cy + r)} ${pt(cx)} ${pt(cy + r)} c`,
      `${pt(cx - k)} ${pt(cy + r)} ${pt(cx - r)} ${pt(cy + k)} ${pt(cx - r)} ${pt(cy)} c`,
      `${pt(cx - r)} ${pt(cy - k)} ${pt(cx - k)} ${pt(cy - r)} ${pt(cx)} ${pt(cy - r)} c`,
      `${pt(cx + k)} ${pt(cy - r)} ${pt(cx + r)} ${pt(cy - k)} ${pt(cx + r)} ${pt(cy)} c`,
      'h S',
    ];
    this.ops.push(parts.join(' '));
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
    this.ops.push(`${colorCmd}BT ${font} ${fmt(fontSizePt)} Tf ${matrix} ${pdfLiteral(text)} Tj ET`);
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

function inkOrder(edges: BrepProjection['edges']): readonly ProjectedEdge[] {
  return edges.some(e => e.faceGuide)
    ? [...edges.filter(e => e.faceGuide), ...edges.filter(e => !e.faceGuide)]
    : edges;
}

function drawTitleBlock(
  stream: PdfContentStream,
  rect: SheetRect,
  tb: DrawingTitleBlock,
  scaleLabel: string,
  projectionAngle: DrawingProjectionAngle,
): void {
  const fields = tb.fields ?? {};
  const showProjection = fields.projection !== false;
  const topRowH = rect.height * 0.44;
  const midRowH = rect.height * 0.28;
  const botRowH = rect.height - topRowH - midRowH;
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
  stream.lineMm(mainX, rect.y + botRowH, rect.x + rect.width, rect.y + botRowH);
  stream.lineMm(mainX, rect.y + botRowH + midRowH, rect.x + rect.width, rect.y + botRowH + midRowH);

  // Mid row splits: Part No (36%), Material (26%), Mass (22%), Rev (16%)
  const c1 = mainX + mainW * 0.36;
  const c2 = mainX + mainW * 0.62;
  const c3 = mainX + mainW * 0.84;
  stream.lineMm(c1, rect.y + botRowH, c1, rect.y + botRowH + midRowH);
  stream.lineMm(c2, rect.y + botRowH, c2, rect.y + botRowH + midRowH);
  stream.lineMm(c3, rect.y + botRowH, c3, rect.y + botRowH + midRowH);

  // Bottom row splits: Scale (24%), Units (20%), Author (30%), Date (26%)
  const b1 = mainX + mainW * 0.24;
  const b2 = mainX + mainW * 0.44;
  const b3 = mainX + mainW * 0.74;
  stream.lineMm(b1, rect.y, b1, rect.y + botRowH);
  stream.lineMm(b2, rect.y, b2, rect.y + botRowH);
  stream.lineMm(b3, rect.y, b3, rect.y + botRowH);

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

  const midBaseY = rect.y + botRowH;
  const field = (enabled: boolean, label: string, value: string, x: number, y: number, h: number) => {
    if (!enabled) return;
    stream.textMm(label, x + 1.8, y + h - 2.7, 5, { color: PDF_COLORS.mutedText });
    stream.textMm(value, x + 1.8, y + 1.8, 7.2, { bold: true, color: PDF_COLORS.border });
  };

  const massValue = tb.mass ?? (tb.massGrams !== undefined ? `${tb.massGrams.toFixed(1)} g` : '-');
  field(fields.partNumber !== false, 'PART NO.', tb.partNumber ?? '-', mainX, midBaseY, midRowH);
  field(fields.material !== false, 'MATERIAL', tb.material ?? '-', c1, midBaseY, midRowH);
  field(fields.mass !== false, 'MASS', massValue, c2, midBaseY, midRowH);
  field(fields.revision !== false, 'REV', tb.revision ?? 'A', c3, midBaseY, midRowH);

  field(fields.scale !== false, 'SCALE', scaleLabel, mainX, rect.y, botRowH);
  field(true, 'UNITS', tb.units ?? 'mm', b1, rect.y, botRowH);
  field(fields.author !== false, 'DRAWN BY', tb.author ?? '-', b2, rect.y, botRowH);
  field(fields.date !== false, 'DATE', tb.date ?? '-', b3, rect.y, botRowH);
}

function drawBomTable(stream: PdfContentStream, rect: SheetRect, rows: readonly DrawingBomRow[]): void {
  const headerH = 6.5;
  const rowH = (rect.height - headerH) / Math.max(1, rows.length);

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
  for (let c = 0; c < BOM_HEADERS.length; c++) {
    stream.textMm(BOM_HEADERS[c], colXs[c] + 1.5, headerY + 2.1, 5.5, {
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
    const vals = [
      String(row.item),
      row.partNumber,
      row.description,
      row.material ?? '-',
      String(row.quantity),
      row.massGrams !== undefined ? row.massGrams.toFixed(1) : '-',
    ];
    for (let c = 0; c < vals.length; c++) {
      stream.textMm(vals[c], colXs[c] + 1.5, ry + 1.6, 6, { color: PDF_COLORS.border });
    }
  }
}

function drawDimension(
  stream: PdfContentStream,
  view: SheetViewPlacement,
  dim: DrawingDimension,
): void {
  stream.setStroke(PDF_COLORS.dim, PDF_LINE_WIDTHS_MM.dim);
  stream.setFill(PDF_COLORS.dim);

  if (dim.kind === 'linear') {
    const a = transformViewPoint(view, dim.p1);
    const b = transformViewPoint(view, dim.p2);
    const axis = dim.axis ?? 'aligned';
    let ux = b[0] - a[0];
    let uy = b[1] - a[1];
    let measuredModel: number;

    if (axis === 'horizontal') {
      measuredModel = Math.abs(dim.p2[0] - dim.p1[0]);
      ux = b[0] >= a[0] ? 1 : -1;
      uy = 0;
    } else if (axis === 'vertical') {
      measuredModel = Math.abs(dim.p2[1] - dim.p1[1]);
      ux = 0;
      uy = b[1] >= a[1] ? 1 : -1;
    } else {
      measuredModel = Math.hypot(dim.p2[0] - dim.p1[0], dim.p2[1] - dim.p1[1]);
      const d = Math.hypot(ux, uy);
      if (!(d > 1e-6)) return;
      ux /= d;
      uy /= d;
    }

    const nx = -uy;
    const ny = ux;
    const offsetMm = (dim.offset ?? 10) * view.scale;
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
      stream.arrowHeadMm(d1[0], d1[1], -dxu, -dyu);
      stream.arrowHeadMm(d2[0], d2[1], dxu, dyu);

      let angleRad = Math.atan2(dyu, dxu);
      if (angleRad > Math.PI / 2) angleRad -= Math.PI;
      if (angleRad <= -Math.PI / 2) angleRad += Math.PI;
      const label = dim.label ?? measuredModel.toFixed(2).replace(/\.?0+$/, '');
      const midX = 0.5 * (d1[0] + d2[0]) - Math.sin(angleRad) * 1.6;
      const midY = 0.5 * (d1[1] + d2[1]) + Math.cos(angleRad) * 1.6;
      stream.textMm(label, midX, midY, 7, { align: 'center', color: PDF_COLORS.dim, angleRad });
    }
    return;
  }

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
    stream.arrowHeadMm(rimX, rimY, dx, dy);
    stream.arrowHeadMm(oppX, oppY, -dx, -dy);
  } else {
    stream.lineMm(c[0], c[1], leaderEndX, leaderEndY);
    stream.arrowHeadMm(rimX, rimY, dx, dy);
  }
  stream.lineMm(leaderEndX, leaderEndY, landingX, leaderEndY);
  const defaultVal = dim.kind === 'diameter' ? dim.radius * 2 : dim.radius;
  const prefix = dim.kind === 'diameter' ? 'Ø' : 'R';
  const label = dim.label ?? `${prefix}${defaultVal.toFixed(2).replace(/\.?0+$/, '')}`;
  stream.textMm(label, landingX + (dx >= 0 ? 1 : -1), leaderEndY - 0.8, 7, {
    align: dx >= 0 ? 'left' : 'right',
    color: PDF_COLORS.dim,
  });
}

function assemblePdf14(
  widthPt: number,
  heightPt: number,
  contentStream: string,
  title: string,
): { readonly bytes: Uint8Array; readonly text: string } {
  const encoder = new TextEncoder();
  const streamBytes = encoder.encode(contentStream);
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
  };

  addObj('<< /Type /Catalog /Pages 2 0 R >>');
  addObj('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  addObj(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmt(widthPt)} ${fmt(heightPt)}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
  );
  addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  addObj([
    encoder.encode(`<< /Length ${streamBytes.length} >>\nstream\n`),
    streamBytes,
    encoder.encode('endstream'),
  ]);
  addObj(
    `<< /Producer (BaroCSS CAD Projection) /Creator (@barocss/cad-projection/pdf) /Title ${pdfLiteral(title)} >>`,
  );

  const xrefOffset = offset;
  const totalObjs = offsets.length;
  const xrefLines = [`xref\n0 ${totalObjs}\n`, '0000000000 65535 f \n'];
  for (let i = 1; i < totalObjs; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  pushText(xrefLines.join(''));
  pushText(
    `trailer\n<< /Size ${totalObjs} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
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

/**
 * Render a `ProjectionDocument` or `DrawingSheetInput` to a deterministic, pure-TypeScript
 * vector PDF 1.4 engineering drawing sheet (zero native dependencies, zero `node:*` imports).
 */
export function renderPdf(
  input: ProjectionDocument | DrawingSheetInput,
  options: PdfRenderOptions = {},
): PdfRenderResult {
  const resolved = resolveSheetInput(input, options);
  const layout = computeSheetLayout(resolved.projection, {
    ...options,
    titleBlock: resolved.titleBlock ?? false,
    bom: resolved.bom,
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
    if (includeFills && view.fills?.length) {
      const checked = checkedProjectedFills(view.fills);
      for (const fill of checked) {
        const rgb = parseHexColor(fill.color);
        if (!rgb) continue;
        stream.setFill(rgb);
        const rings = fill.polygons.map(ring => ring.map(p => transformViewPoint(view, p)));
        stream.fillPolygonEvenOddMm(rings);
        fillPolygons += rings.length;
      }
    }

    // 2b. Section hatches targeting this view
    for (const hatch of resolved.sectionHatches) {
      const target = hatch.viewId ? viewById.get(hatch.viewId) : defaultView;
      if (target !== view || !hatch.loops.length) continue;
      const sheetLoops = hatch.loops
        .filter(loop => loop.length >= 3)
        .map(loop => ({ points: loop.map(p => transformViewPoint(view, p)) }));
      if (!sheetLoops.length) continue;
      const segments = dxfHatchLines(sheetLoops, hatch.angleDeg ?? 45, hatch.spacingMm ?? 2.5);
      if (segments.length) {
        stream.setStroke(PDF_COLORS.hatch, PDF_LINE_WIDTHS_MM.hatch);
        for (const [a, b] of segments) {
          stream.lineMm(a[0], a[1], b[0], b[1]);
          hatchLines++;
        }
      }
    }

    const guides = faceGuideStrokes(view.projection, view.scale * MM_TO_PT, faceGuideStyle);
    const orderedEdges = inkOrder(view.projection.edges);

    // 2c. Hidden edges (dashed)
    if (includeHidden) {
      stream.setStroke(PDF_COLORS.hidden, PDF_LINE_WIDTHS_MM.hidden, DASH_PATTERNS_PT.hidden);
      for (const edge of orderedEdges) {
        if (edge.faceGuide) continue;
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
      if (edge.faceGuide) continue;
      for (const piece of edge.pieces) {
        if (piece.ink !== false && piece.visible && emitProjectedCurve(stream, view, piece.curve)) {
          visiblePaths++;
        }
      }
    }

    // 2f. Centerlines (auto circular crosshairs + explicit)
    const autoLines = includeAutoCenterlines ? detectAutoCenterlines(view.projection) : [];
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

  // 3. Engineering dimensions
  let dimensionCount = 0;
  for (const dim of resolved.dimensions) {
    const target = dim.viewId ? viewById.get(dim.viewId) : defaultView;
    if (!target) continue;
    drawDimension(stream, target, dim);
    dimensionCount++;
  }

  // 4. Title block & BOM table
  if (layout.titleBlockRect && resolved.titleBlock) {
    drawTitleBlock(stream, layout.titleBlockRect, resolved.titleBlock, layout.scaleLabel, layout.projectionAngle);
  }
  if (layout.bomRect && resolved.bom.length) {
    drawBomTable(stream, layout.bomRect, resolved.bom);
  }

  const widthPt = layout.sheetWidthMm * MM_TO_PT;
  const heightPt = layout.sheetHeightMm * MM_TO_PT;
  const title = resolved.titleBlock?.title ?? 'BaroCSS CAD Engineering Drawing';
  const { bytes, text } = assemblePdf14(widthPt, heightPt, stream.toString(), title);

  return {
    contract: PDF_WRITER_VERSION,
    bytes,
    text,
    widthPt,
    heightPt,
    widthMm: layout.sheetWidthMm,
    heightMm: layout.sheetHeightMm,
    scale: layout.scale,
    scaleLabel: layout.scaleLabel,
    viewCount: layout.views.length,
    layout,
    stats: {
      visiblePaths,
      hiddenPaths,
      centerlinePaths,
      dimensionCount,
      hatchLines,
      fillPolygons,
      bomRows: resolved.bom.length,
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
