import { writeDxf } from '@barocss/cad/io';
import type { DxfDocument, DxfEntity, DxfLayer, DxfLinetype, DxfUnits, DxfVersion, DxfWriteReport, DxfXY, ProjectedCurve } from '@barocss/cad';
import { validateCurve } from './curves.js';
import { explodeTrailLineStyle, isExplodeTrailEdge, isPhantomOverlayEdge } from './overlay.js';
import { projectionDiagnosticError } from './projection-error.js';
import { faceGuideStrokes, type FaceGuideStyle } from './face-guide-strokes.js';
import type { ProjectionDocument } from './project.js';
import { compileSectionViewCallouts, type CompiledSectionCallouts } from './section-views.js';
import { compileShopAnnotations, type CompiledShopAnnotations } from './shop-annotations.js';
import {
  DEFAULT_FRACTIONAL_INCH_DENOMINATOR,
  ISO_128_HATCH_PRESETS,
  MM_PER_INCH,
  computeSheetLayout,
  detectAutoCenterlines,
  formatBomRowCells,
  formatDimensionLength,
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
  type DrawingProjectionAngle,
  type DrawingSectionHatch,
  type DrawingSheetInput,
  type DrawingTitleBlock,
  type FractionalInchDenominator,
  type ResolvedDrawingBalloon,
  type SheetDetailPlacement,
  type SheetLayout,
  type SheetLayoutOptions,
  type SheetRect,
  type SheetViewPlacement,
} from './sheet-layout.js';

export {
  DEFAULT_FRACTIONAL_INCH_DENOMINATOR,
  DEFAULT_SHEET_VIEW_LABELS,
  GRAMS_PER_POUND,
  ISO_128_HATCH_PRESETS,
  MM_PER_INCH,
  SHEET_SIZES_MM,
  STANDARD_SCALES,
  computeSheetLayout,
  convertLengthFromMm,
  detectAutoCenterlines,
  formatBomRowCells,
  formatDimensionLength,
  formatDisplayLength,
  formatDisplayMass,
  formatFractionalInches,
  formatScaleLabel,
  generateSectionHatchSegments,
  layoutDrawingBalloons,
  parseDrawingScale,
  partitionTitleBlockCustomFields,
  projectionSymbolGeometry,
  resolveFractionalInchDenominator,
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
  type DrawingProjectionAngle,
  type DrawingSectionHatch,
  type DrawingSheetInput,
  type DrawingTitleBlock,
  type DrawingTitleBlockCustomField,
  type DrawingTitleBlockFieldToggles,
  type HatchStrokeSegment,
  type ResolvedDrawingBalloon,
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
  type SheetViewPlacement,
} from './sheet-layout.js';

export const DXF_DRAWING_EXPORTER_VERSION = 'barocss-projection-dxf-v1';

export type DrawingDxfLayerName =
  | 'VISIBLE'
  | 'HIDDEN'
  | 'CENTER'
  | 'DIM'
  | 'SECTION_HATCH'
  | 'BORDER';

export const DRAWING_DXF_LAYER_NAMES: readonly DrawingDxfLayerName[] = /*#__PURE__*/ Object.freeze([
  'VISIBLE',
  'HIDDEN',
  'CENTER',
  'DIM',
  'SECTION_HATCH',
  'BORDER',
]);

/** Standard CAD linetypes registered in every exported 2D drawing DXF. */
export const DRAWING_DXF_LINETYPES: readonly DxfLinetype[] = /*#__PURE__*/ Object.freeze([
  /*#__PURE__*/ Object.freeze({ name: 'DASHED', description: 'Dashed __ __ __', pattern: /*#__PURE__*/ Object.freeze([4, -3]) }),
  /*#__PURE__*/ Object.freeze({ name: 'CENTER', description: 'Center ____ _ ____ _', pattern: /*#__PURE__*/ Object.freeze([10, -2, 2, -2]) }),
]);

/** ISO 128 chain-double-dashed PHANTOM linetype & layer (declared when phantom overlays or trails are exported, #3890). */
export const DRAWING_DXF_PHANTOM_LINETYPE: DxfLinetype = /*#__PURE__*/ Object.freeze({
  name: 'PHANTOM',
  description: 'Phantom ____ _ _ ____ (ISO 128)',
  pattern: /*#__PURE__*/ Object.freeze([10, -1.5, 1.5, -1.5, 1.5, -1.5]),
});
export const DRAWING_DXF_PHANTOM_LAYER: DxfLayer = /*#__PURE__*/ Object.freeze({
  name: 'PHANTOM',
  color: 5,
  linetype: 'PHANTOM',
  lineweight: 25,
});

/** Standard CAD drawing layers with ISO lineweights (1/100 mm) and AutoCAD Color Index (ACI). */
export const DRAWING_DXF_LAYERS: readonly DxfLayer[] = /*#__PURE__*/ Object.freeze([
  /*#__PURE__*/ Object.freeze({ name: 'VISIBLE', color: 7, linetype: 'Continuous', lineweight: 35 }),
  /*#__PURE__*/ Object.freeze({ name: 'HIDDEN', color: 8, linetype: 'DASHED', lineweight: 18 }),
  /*#__PURE__*/ Object.freeze({ name: 'CENTER', color: 1, linetype: 'CENTER', lineweight: 18 }),
  /*#__PURE__*/ Object.freeze({ name: 'DIM', color: 3, linetype: 'Continuous', lineweight: 18 }),
  /*#__PURE__*/ Object.freeze({ name: 'SECTION_HATCH', color: 9, linetype: 'Continuous', lineweight: 15 }),
  /*#__PURE__*/ Object.freeze({ name: 'BORDER', color: 7, linetype: 'Continuous', lineweight: 50 }),
]);

const BOM_COLUMN_RATIOS: readonly number[] = /*#__PURE__*/ Object.freeze([0.09, 0.22, 0.34, 0.15, 0.09, 0.11]);
const BOM_HEADERS_MM: readonly string[] = /*#__PURE__*/ Object.freeze(['ITEM', 'PART NO.', 'DESCRIPTION', 'MATERIAL', 'QTY', 'MASS (g)']);
const BOM_HEADERS_IN: readonly string[] = /*#__PURE__*/ Object.freeze(['ITEM', 'PART NO.', 'DESCRIPTION', 'MATERIAL', 'QTY', 'MASS (lb)']);
const DEFAULT_R12_CHORD_TOLERANCE = 0.05;

export type DxfDrawingMode = 'sheet' | 'model';

export interface DxfDrawingExportOptions extends SheetLayoutOptions {
  /** DXF format version: `'AC1015'` (DXF 2000+, default) or `'AC1009'` (DXF R12). */
  readonly version?: DxfVersion;
  /** Drawing units recorded in `$INSUNITS`. Default: `'mm'`. */
  readonly units?: DxfUnits;
  /**
   * `'sheet'` (default): full ISO/ANSI sheet layout with border, title block, projection symbol,
   * view labels, and uniform multi-view scaling.
   * `'model'`: 1:1 model-space export (single view, no border or title block; ideal for CNC/CAM).
   */
  readonly mode?: DxfDrawingMode;
  /** Include hidden lines on layer `HIDDEN`. Default: `true`. */
  readonly hiddenLines?: boolean;
  /** Sparse shape hints by default; `'continuous'` emits all face-guide curves. */
  readonly faceGuideStyle?: FaceGuideStyle;
  /** Automatically emit crosshair centerlines for circular holes/bosses on layer `CENTER`. Default: `true`. */
  readonly autoCenterlines?: boolean;
  /** Chord tolerance (mm) when approximating ellipses in DXF R12 (`AC1009`). Default: `0.05`. */
  readonly r12ChordTolerance?: number;
  /** Additional explicit engineering dimensions (model mm). */
  readonly dimensions?: readonly DrawingDimension[];
  /** Additional explicit centerlines (model mm). */
  readonly centerlines?: readonly DrawingCenterline[];
  /** Additional explicit section hatches (model mm). */
  readonly sectionHatches?: readonly DrawingSectionHatch[];
  /** Optional magnified circular/rectangular detail views cropped from parent views. */
  readonly details?: readonly DrawingDetailView[];
  /** Optional assembly balloon callouts linked to BOM item numbers. */
  readonly balloons?: readonly DrawingBalloon[];
}

export interface DxfDrawingExportResult {
  readonly contract: typeof DXF_DRAWING_EXPORTER_VERSION;
  readonly version: DxfVersion;
  readonly text: string;
  readonly bytes: Uint8Array;
  readonly dxfDocument: DxfDocument;
  readonly report: DxfWriteReport;
  readonly layerCounts: Readonly<Record<DrawingDxfLayerName, number>>;
  /** Count of ISO 128 PHANTOM entities emitted when alternate-position overlays or explode trails are present (#3890). */
  readonly phantomEntityCount?: number;
  readonly sheetWidthMm: number;
  readonly sheetHeightMm: number;
  readonly scale: number;
  readonly scaleLabel: string;
  readonly viewCount: number;
  readonly layout: SheetLayout | null;
}

function projectedCurveToDxfEntities(
  curve: ProjectedCurve,
  ox: number,
  oy: number,
  scale: number,
  layer: DrawingDxfLayerName | 'PHANTOM',
): DxfEntity[] {
  validateCurve(curve);

  if (curve.kind === 'line') {
    const a: DxfXY = [ox + curve.a[0] * scale, oy + curve.a[1] * scale];
    const b: DxfXY = [ox + curve.b[0] * scale, oy + curve.b[1] * scale];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= 1e-9) return [];
    return [{ type: 'line', a, b, layer }];
  }

  if (curve.kind === 'polyline') {
    if (curve.points.length < 2) return [];
    const pts: DxfXY[] = curve.points.map(p => [ox + p[0] * scale, oy + p[1] * scale]);
    if (pts.length === 2) {
      if (Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]) <= 1e-9) return [];
      return [{ type: 'line', a: pts[0], b: pts[1], layer }];
    }
    const first = pts[0];
    const last = pts[pts.length - 1];
    const closed = Math.hypot(last[0] - first[0], last[1] - first[1]) <= 1e-7 && pts.length >= 4;
    return [{ type: 'lwpolyline', points: closed ? pts.slice(0, -1) : pts, closed, layer }];
  }

  const { center, u, v, t0, t1 } = curve;
  const sweep = t1 - t0;
  if (Math.abs(sweep) <= 1e-9) return [];

  const cx = ox + center[0] * scale;
  const cy = oy + center[1] * scale;
  const ux = u[0] * scale;
  const uy = u[1] * scale;
  const vx = v[0] * scale;
  const vy = v[1] * scale;
  const u2 = ux * ux + uy * uy;
  const v2 = vx * vx + vy * vy;
  const uv = ux * vx + uy * vy;
  const det = ux * vy - uy * vx;

  // Degenerate rank-1 projected circle (edge-on circle -> straight segment)
  if (Math.abs(det) <= 1e-9 * Math.max(1e-9, u2 + v2)) {
    const evalPt = (t: number): DxfXY => [
      cx + ux * Math.cos(t) + vx * Math.sin(t),
      cy + uy * Math.cos(t) + vy * Math.sin(t),
    ];
    const useX = Math.abs(ux) + Math.abs(vx) >= Math.abs(uy) + Math.abs(vy);
    const theta = Math.atan2(useX ? vx : vy, useX ? ux : uy);
    const lo = Math.min(t0, t1);
    const hi = Math.max(t0, t1);
    const ts: number[] = [t0, t1];
    for (let k = Math.ceil((lo - theta) / Math.PI); theta + k * Math.PI < hi; k++) {
      const tk = theta + k * Math.PI;
      if (tk > lo + 1e-9 && tk < hi - 1e-9) ts.push(tk);
    }
    ts.sort((a, b) => (sweep > 0 ? a - b : b - a));
    const pts = ts.map(evalPt);
    if (pts.length === 2) {
      if (Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]) <= 1e-9) return [];
      return [{ type: 'line', a: pts[0], b: pts[1], layer }];
    }
    return [{ type: 'lwpolyline', points: pts, closed: false, layer }];
  }

  const ru = Math.sqrt(u2);
  const rv = Math.sqrt(v2);
  const isCircular = Math.abs(ru - rv) <= 1e-5 * Math.max(ru, rv) && Math.abs(uv) <= 1e-5 * ru * rv;

  if (isCircular) {
    const r = 0.5 * (ru + rv);
    if (!(r > 1e-9)) return [];
    if (Math.abs(sweep) >= 2 * Math.PI - 1e-5) {
      return [{ type: 'circle', center: [cx, cy], radius: r, layer }];
    }
    const p0x = ux * Math.cos(t0) + vx * Math.sin(t0);
    const p0y = uy * Math.cos(t0) + vy * Math.sin(t0);
    const p1x = ux * Math.cos(t1) + vx * Math.sin(t1);
    const p1y = uy * Math.cos(t1) + vy * Math.sin(t1);
    const a0 = Math.atan2(p0y, p0x) * (180 / Math.PI);
    const a1 = Math.atan2(p1y, p1x) * (180 / Math.PI);
    const ccw = det * sweep > 0;
    return [
      {
        type: 'arc',
        center: [cx, cy],
        radius: r,
        start: ccw ? a0 : a1,
        end: ccw ? a1 : a0,
        layer,
      },
    ];
  }

  // Exact 2x2 SVD / major-minor axis decomposition of affine circle into DXF ELLIPSE
  let tMax = 0.5 * Math.atan2(2 * uv, u2 - v2);
  let ax = ux * Math.cos(tMax) + vx * Math.sin(tMax);
  let ay = uy * Math.cos(tMax) + vy * Math.sin(tMax);
  let bx = -ux * Math.sin(tMax) + vx * Math.cos(tMax);
  let by = -uy * Math.sin(tMax) + vy * Math.cos(tMax);
  let aLen = Math.hypot(ax, ay);
  let bLen = Math.hypot(bx, by);
  if (bLen > aLen) {
    tMax += Math.PI / 2;
    ax = ux * Math.cos(tMax) + vx * Math.sin(tMax);
    ay = uy * Math.cos(tMax) + vy * Math.sin(tMax);
    bx = -ux * Math.sin(tMax) + vx * Math.cos(tMax);
    by = -uy * Math.sin(tMax) + vy * Math.cos(tMax);
    aLen = Math.hypot(ax, ay);
    bLen = Math.hypot(bx, by);
  }
  if (!(aLen > 1e-9 && bLen > 1e-9)) return [];
  const ratio = Math.min(1, Math.max(1e-6, bLen / aLen));

  if (Math.abs(sweep) >= 2 * Math.PI - 1e-5) {
    return [
      {
        type: 'ellipse',
        center: [cx, cy],
        major: [ax, ay],
        ratio,
        start: 0,
        end: 2 * Math.PI,
        layer,
      },
    ];
  }

  const crossAB = ax * by - ay * bx;
  const theta0 = crossAB > 0 ? t0 - tMax : tMax - t0;
  const theta1 = crossAB > 0 ? t1 - tMax : tMax - t1;
  const start = theta1 >= theta0 ? theta0 : theta1;
  const end = theta1 >= theta0 ? theta1 : theta0;
  return [
    {
      type: 'ellipse',
      center: [cx, cy],
      major: [ax, ay],
      ratio,
      start,
      end,
      layer,
    },
  ];
}

function rectLines(r: SheetRect, layer: DrawingDxfLayerName): DxfEntity[] {
  const x0 = r.x;
  const y0 = r.y;
  const x1 = r.x + r.width;
  const y1 = r.y + r.height;
  return [
    { type: 'line', a: [x0, y0], b: [x1, y0], layer },
    { type: 'line', a: [x1, y0], b: [x1, y1], layer },
    { type: 'line', a: [x1, y1], b: [x0, y1], layer },
    { type: 'line', a: [x0, y1], b: [x0, y0], layer },
  ];
}

const truncateDxfText = truncateDrawingText;

function scaleDxfEntity(entity: DxfEntity, s: number): DxfEntity {
  if (s === 1) return entity;
  const pt = (p: DxfXY): DxfXY => [p[0] * s, p[1] * s];
  switch (entity.type) {
    case 'line':
      return { ...entity, a: pt(entity.a), b: pt(entity.b) };
    case 'lwpolyline':
      return { ...entity, points: entity.points.map(pt) };
    case 'circle':
      return { ...entity, center: pt(entity.center), radius: entity.radius * s };
    case 'arc':
      return { ...entity, center: pt(entity.center), radius: entity.radius * s };
    case 'ellipse':
      return { ...entity, center: pt(entity.center), major: pt(entity.major) };
    case 'text':
    case 'mtext':
      return { ...entity, at: pt(entity.at), height: entity.height * s };
    case 'hatch':
      return {
        ...entity,
        loops: entity.loops.map(loop => ({ ...loop, points: loop.points.map(pt) })),
        fill: entity.fill.kind === 'lines'
          ? { ...entity.fill, spacing: entity.fill.spacing * s }
          : entity.fill,
      };
    default:
      return entity;
  }
}

function appendTitleBlockEntities(
  out: DxfEntity[],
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

  out.push(...rectLines(rect, 'BORDER'));
  if (showProjection) {
    out.push({ type: 'line', a: [mainX, rect.y], b: [mainX, rect.y + rect.height], layer: 'BORDER' });
  }
  out.push({ type: 'line', a: [mainX, baseY + botRowH], b: [rect.x + rect.width, baseY + botRowH], layer: 'BORDER' });
  out.push({
    type: 'line',
    a: [mainX, baseY + botRowH + midRowH],
    b: [rect.x + rect.width, baseY + botRowH + midRowH],
    layer: 'BORDER',
  });
  if (customRows.length > 0) {
    out.push({ type: 'line', a: [mainX, baseY], b: [rect.x + rect.width, baseY], layer: 'BORDER' });
  }

  const c1 = mainX + mainW * 0.36;
  const c2 = mainX + mainW * 0.62;
  const c3 = mainX + mainW * 0.84;
  out.push({ type: 'line', a: [c1, baseY + botRowH], b: [c1, baseY + botRowH + midRowH], layer: 'BORDER' });
  out.push({ type: 'line', a: [c2, baseY + botRowH], b: [c2, baseY + botRowH + midRowH], layer: 'BORDER' });
  out.push({ type: 'line', a: [c3, baseY + botRowH], b: [c3, baseY + botRowH + midRowH], layer: 'BORDER' });

  const b1 = mainX + mainW * 0.24;
  const b2 = mainX + mainW * 0.44;
  const b3 = mainX + mainW * 0.74;
  out.push({ type: 'line', a: [b1, baseY], b: [b1, baseY + botRowH], layer: 'BORDER' });
  out.push({ type: 'line', a: [b2, baseY], b: [b2, baseY + botRowH], layer: 'BORDER' });
  out.push({ type: 'line', a: [b3, baseY], b: [b3, baseY + botRowH], layer: 'BORDER' });

  // ISO 128 projection angle symbol
  if (showProjection) {
    const symBox: SheetRect = { x: rect.x + 2, y: rect.y + 4, width: symW - 4, height: rect.height - 8 };
    const sym = projectionSymbolGeometry(symBox, projectionAngle);
    for (const [a, b] of sym.centerlines) {
      out.push({ type: 'line', a, b, layer: 'CENTER' });
    }
    out.push({ type: 'lwpolyline', points: sym.trapezoid, closed: true, layer: 'BORDER' });
    out.push({
      type: 'circle',
      center: [sym.outerCircle.cx, sym.outerCircle.cy],
      radius: sym.outerCircle.r,
      layer: 'BORDER',
    });
    out.push({
      type: 'circle',
      center: [sym.innerCircle.cx, sym.innerCircle.cy],
      radius: sym.innerCircle.r,
      layer: 'BORDER',
    });
    out.push({
      type: 'text',
      at: [rect.x + symW / 2, rect.y + 1.6],
      height: 1.8,
      text: projectionAngle === 'first-angle' ? 'FIRST ANGLE' : 'THIRD ANGLE',
      align: 'center',
      layer: 'BORDER',
    });
  }

  const titleY = rect.y + rect.height - topRowH;
  if (fields.organization !== false) {
    out.push({
      type: 'text',
      at: [mainX + 2.5, rect.y + rect.height - 4.2],
      height: 2.0,
      text: tb.organization ?? tb.company ?? 'BAROCSS CAD',
      layer: 'BORDER',
    });
  }
  out.push({
    type: 'text',
    at: [mainX + 2.5, titleY + 3.0],
    height: 3.6,
    text: tb.title ?? 'ENGINEERING DRAWING',
    layer: 'BORDER',
  });
  if (tb.sheet) {
    out.push({
      type: 'text',
      at: [rect.x + rect.width - 2.5, rect.y + rect.height - 4.2],
      height: 2.0,
      text: `SHEET ${tb.sheet}`,
      align: 'right',
      layer: 'BORDER',
    });
  }

  const field = (enabled: boolean, label: string, value: string, x: number, y: number, h: number) => {
    if (!enabled) return;
    out.push({ type: 'text', at: [x + 1.8, y + h - 2.9], height: 1.6, text: label, layer: 'BORDER' });
    out.push({ type: 'text', at: [x + 1.8, y + 1.6], height: 2.4, text: value, layer: 'BORDER' });
  };

  const midBaseY = baseY + botRowH;
  const massValue = tb.mass ?? (tb.massGrams !== undefined ? formatDisplayMass(tb.massGrams, displayUnit) : '-');
  field(fields.partNumber !== false, 'PART NO.', tb.partNumber ?? '-', mainX, midBaseY, midRowH);
  field(fields.material !== false, 'MATERIAL', tb.material ?? '-', c1, midBaseY, midRowH);
  field(fields.mass !== false, 'MASS', massValue, c2, midBaseY, midRowH);
  field(fields.revision !== false, 'REV', tb.revision ?? 'A', c3, midBaseY, midRowH);

  field(fields.scale !== false, 'SCALE', scaleLabel, mainX, baseY, botRowH);
  field(true, 'UNITS', tb.units ?? displayUnit, b1, baseY, botRowH);
  field(fields.author !== false, 'DRAWN BY', tb.author ?? '-', b2, baseY, botRowH);
  field(fields.date !== false, 'DATE', tb.date ?? '-', b3, baseY, botRowH);

  if (customRows.length > 0) {
    const rowH = customTotalH / customRows.length;
    for (let r = 0; r < customRows.length; r++) {
      const row = customRows[r];
      const ry = baseY - (r + 1) * rowH;
      if (r < customRows.length - 1) {
        out.push({ type: 'line', a: [mainX, ry], b: [rect.x + rect.width, ry], layer: 'BORDER' });
      }
      const cellW = mainW / row.length;
      const maxChars = Math.max(8, Math.floor(cellW / 1.9));
      for (let c = 0; c < row.length; c++) {
        const cx = mainX + c * cellW;
        if (c > 0) {
          out.push({ type: 'line', a: [cx, ry], b: [cx, ry + rowH], layer: 'BORDER' });
        }
        const entry = row[c];
        field(true, truncateDxfText(entry.label.toUpperCase(), maxChars), truncateDxfText(entry.value, maxChars), cx, ry, rowH);
      }
    }
  }
}

function appendBomEntities(
  out: DxfEntity[],
  rect: SheetRect,
  rows: readonly DrawingBomRow[],
  displayUnit: DrawingDisplayUnit,
): void {
  const headerH = 6.5;
  const rowH = (rect.height - headerH) / Math.max(1, rows.length);
  const headers = displayUnit === 'in' ? BOM_HEADERS_IN : BOM_HEADERS_MM;
  out.push(...rectLines(rect, 'BORDER'));

  const colXs: number[] = [rect.x];
  let acc = rect.x;
  for (let i = 0; i < BOM_COLUMN_RATIOS.length - 1; i++) {
    acc += rect.width * BOM_COLUMN_RATIOS[i];
    colXs.push(acc);
    out.push({ type: 'line', a: [acc, rect.y], b: [acc, rect.y + rect.height], layer: 'BORDER' });
  }
  colXs.push(rect.x + rect.width);

  const headerY = rect.y + rect.height - headerH;
  out.push({ type: 'line', a: [rect.x, headerY], b: [rect.x + rect.width, headerY], layer: 'BORDER' });
  for (let c = 0; c < headers.length; c++) {
    out.push({
      type: 'text',
      at: [colXs[c] + 1.5, headerY + 2.0],
      height: 1.9,
      text: headers[c],
      layer: 'BORDER',
    });
  }

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    const ry = headerY - (r + 1) * rowH;
    if (r < rows.length - 1) {
      out.push({ type: 'line', a: [rect.x, ry], b: [rect.x + rect.width, ry], layer: 'BORDER' });
    }
    const vals = formatBomRowCells(row, r, displayUnit);
    for (let c = 0; c < vals.length; c++) {
      out.push({
        type: 'text',
        at: [colXs[c] + 1.5, ry + 1.5],
        height: 2.0,
        text: vals[c],
        layer: 'BORDER',
      });
    }
  }
}

function appendDimensionEntities(
  out: DxfEntity[],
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
  const labelClearanceMm = Math.max(1.2, textHeightMm * 0.45);
  const resolvedLinear = resolveLinearDrawingDimension(dim);
  if (resolvedLinear) {
    if (resolvedLinear.centerMarks) {
      for (const mark of resolvedLinear.centerMarks) {
        const cm = transformViewPoint(view, mark.center);
        const arm = Math.max(1.8, Math.min(4.5, mark.radius > 0 ? mark.radius * view.scale + 1.0 : 2.2));
        out.push({ type: 'line', a: [cm[0] - arm, cm[1]], b: [cm[0] + arm, cm[1]], layer: 'CENTER' });
        out.push({ type: 'line', a: [cm[0], cm[1] - arm], b: [cm[0], cm[1] + arm], layer: 'CENTER' });
      }
    }
    if (resolvedLinear.referenceExtension) {
      const refA = transformViewPoint(view, resolvedLinear.referenceExtension[0]);
      const refB = transformViewPoint(view, resolvedLinear.referenceExtension[1]);
      out.push({ type: 'line', a: refA, b: refB, layer: 'DIM' });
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
    let d1: DxfXY;
    let d2: DxfXY;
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

    // Extension lines + dimension line + text label on DIM layer
    const pushExt = (from: DxfXY, to: DxfXY) => {
      const ex = to[0] - from[0];
      const ey = to[1] - from[1];
      const L = Math.hypot(ex, ey);
      if (!(L > 1e-6)) return;
      out.push({
        type: 'line',
        a: [from[0] + (ex / L) * 1.2, from[1] + (ey / L) * 1.2],
        b: [to[0] + (ex / L) * 1.8, to[1] + (ey / L) * 1.8],
        layer: 'DIM',
      });
    };
    pushExt(a, d1);
    pushExt(b, d2);
    out.push({ type: 'line', a: d1, b: d2, layer: 'DIM' });

    const dirX = d2[0] - d1[0];
    const dirY = d2[1] - d1[1];
    const span = Math.hypot(dirX, dirY);
    if (span > 1e-6) {
      let angleRad = Math.atan2(dirY, dirX);
      if (angleRad > Math.PI / 2) angleRad -= Math.PI;
      if (angleRad <= -Math.PI / 2) angleRad += Math.PI;
      const rotationDeg = (angleRad * 180) / Math.PI;
      const label = resolvedLinear.label ?? formatDimensionLength(measuredModel, displayUnit, dimFormat, dimDenom);
      const midX = 0.5 * (d1[0] + d2[0]) - Math.sin(angleRad) * labelClearanceMm;
      const midY = 0.5 * (d1[1] + d2[1]) + Math.cos(angleRad) * labelClearanceMm;
      out.push({
        type: 'text',
        at: [midX, midY],
        height: textHeightMm,
        text: label,
        rotation: rotationDeg,
        align: 'center',
        layer: 'DIM',
      });
    }
    return;
  }

  if (dim.kind !== 'diameter' && dim.kind !== 'radius') return;

  // Diameter or Radius leader on DIM layer
  const c = transformViewPoint(view, dim.center);
  const rSheet = dim.radius * view.scale;
  const rad = ((dim.angleDeg ?? 45) * Math.PI) / 180;
  const dx = Math.cos(rad);
  const dy = Math.sin(rad);
  const rim: DxfXY = [c[0] + dx * rSheet, c[1] + dy * rSheet];
  const leaderEnd: DxfXY = [rim[0] + dx * 8, rim[1] + dy * 8];
  const landing: DxfXY = [leaderEnd[0] + (dx >= 0 ? 7 : -7), leaderEnd[1]];

  if (dim.kind === 'diameter') {
    const opp: DxfXY = [c[0] - dx * rSheet, c[1] - dy * rSheet];
    out.push({ type: 'line', a: opp, b: leaderEnd, layer: 'DIM' });
  } else {
    out.push({ type: 'line', a: c, b: leaderEnd, layer: 'DIM' });
  }
  out.push({ type: 'line', a: leaderEnd, b: landing, layer: 'DIM' });
  const val = dim.kind === 'diameter' ? dim.radius * 2 : dim.radius;
  const prefix = dim.kind === 'diameter' ? 'Ø' : 'R';
  const label = dim.label ?? `${prefix}${formatDimensionLength(val, displayUnit, dimFormat, dimDenom)}`;
  out.push({
    type: 'text',
    at: [landing[0] + (dx >= 0 ? 1 : -1), landing[1] - textHeightMm * 0.3],
    height: textHeightMm,
    text: label,
    align: dx >= 0 ? 'left' : 'right',
    layer: 'DIM',
  });
}

const inkOrder = orderProjectionEdges;

function sa_appendShopAnnotationsDxf(out: DxfEntity[], compiled: CompiledShopAnnotations): void {
  for (const r of compiled.rects) {
    if (r.stroke) {
      out.push(...rectLines({ x: r.x, y: r.y, width: r.width, height: r.height }, r.layer));
    }
  }
  for (const l of compiled.lines) {
    if (Math.hypot(l.x2 - l.x1, l.y2 - l.y1) <= 1e-9) continue;
    out.push({ type: 'line', a: [l.x1, l.y1], b: [l.x2, l.y2], layer: l.layer });
  }
  for (const c of compiled.circles) {
    if (!(c.r > 1e-9)) continue;
    out.push({ type: 'circle', center: [c.cx, c.cy], radius: c.r, layer: c.layer });
  }
  for (const a of compiled.arcs) {
    if (!(a.r > 1e-9)) continue;
    out.push({
      type: 'arc',
      center: [a.cx, a.cy],
      radius: a.r,
      start: a.startAngleRad * (180 / Math.PI),
      end: a.endAngleRad * (180 / Math.PI),
      layer: a.layer,
    });
  }
  for (const t of compiled.texts) {
    if (!t.text) continue;
    out.push({
      type: 'text',
      at: [t.x, t.y],
      height: t.heightMm,
      text: t.text,
      align: t.align,
      layer: t.layer,
    });
  }
}

/**
 * Build a layered `DxfDocument` from a `ProjectionDocument` or `DrawingSheetInput` with standard
 * CAD layers (`VISIBLE`, `HIDDEN`, `CENTER`, `DIM`, `SECTION_HATCH`, `BORDER`).
 */
export function buildDrawingDxfDocument(
  input: ProjectionDocument | DrawingSheetInput,
  options: DxfDrawingExportOptions = {},
): {
  readonly dxfDocument: DxfDocument;
  readonly layout: SheetLayout | null;
  readonly sheetWidthMm: number;
  readonly sheetHeightMm: number;
  readonly scale: number;
  readonly scaleLabel: string;
  readonly viewCount: number;
} {
  const resolved = resolveSheetInput(input, options);
  const displayUnit = resolved.displayUnit;
  const dxfUnits: DxfUnits = options.units ?? (displayUnit === 'in' ? 'in' : 'mm');
  const coordScale = dxfUnits === 'in' ? 1 / MM_PER_INCH : 1;
  const mode: DxfDrawingMode = options.mode ?? 'sheet';
  const includeHidden = options.hiddenLines !== false;
  const includeAutoCenterlines = options.autoCenterlines !== false;
  const faceGuideStyle: FaceGuideStyle = options.faceGuideStyle ?? 'illustration';
  const entities: DxfEntity[] = [];

  if (mode === 'model') {
    if (resolved.projection.views.length !== 1) {
      throw new Error('DXF model mode requires a single projected view; use mode: "sheet" for multi-view sheets.');
    }
    const view = resolved.projection.views[0];
    const placement: SheetViewPlacement = {
      id: view.id,
      label: view.id.toUpperCase(),
      cell: {
        x: view.projection.min[0],
        y: view.projection.min[1],
        width: view.projection.max[0] - view.projection.min[0],
        height: view.projection.max[1] - view.projection.min[1],
      },
      scale: 1,
      originX: 0,
      originY: 0,
      projection: view.projection,
      ...(view.fills !== undefined ? { fills: view.fills } : {}),
    };
    emitViewEntities(
      entities,
      placement,
      includeHidden,
      includeAutoCenterlines,
      faceGuideStyle,
      resolved.centerlines,
      resolved.sectionHatches,
      true,
    );
    for (const dim of resolved.dimensions) {
      appendDimensionEntities(
        entities,
        placement,
        dim,
        displayUnit,
        resolved.dimensionTextHeightMm,
        resolved.dimensionFormat,
        resolved.fractionalDenominator,
      );
    }
    const dx = view.projection.max[0] - view.projection.min[0];
    const dy = view.projection.max[1] - view.projection.min[1];
    const hasPhantom = entities.some(e => e.layer === 'PHANTOM');
    return {
      dxfDocument: {
        units: dxfUnits,
        layers: hasPhantom ? [...DRAWING_DXF_LAYERS, DRAWING_DXF_PHANTOM_LAYER] : DRAWING_DXF_LAYERS,
        linetypes: hasPhantom ? [...DRAWING_DXF_LINETYPES, DRAWING_DXF_PHANTOM_LINETYPE] : DRAWING_DXF_LINETYPES,
        entities: coordScale === 1 ? entities : entities.map(e => scaleDxfEntity(e, coordScale)),
      },
      layout: null,
      sheetWidthMm: dx,
      sheetHeightMm: dy,
      scale: 1,
      scaleLabel: '1:1',
      viewCount: 1,
    };
  }

  const layout = computeSheetLayout(resolved.projection, {
    ...options,
    displayUnit,
    titleBlock: resolved.titleBlock ?? false,
    bom: resolved.bom,
    balloons: resolved.balloons,
    details: resolved.details,
  });

  if (options.border !== false) {
    entities.push(...rectLines(layout.borderRect, 'BORDER'));
  }

  const viewById = new Map<string, SheetViewPlacement>(layout.views.map(v => [v.id, v]));
  const defaultView = layout.views[0];

  for (const view of layout.views) {
    if (options.frameCells) {
      entities.push(...rectLines(view.cell, 'BORDER'));
    }
    const viewCenterlines = resolved.centerlines.filter(
      cl => (cl.viewId ? viewById.get(cl.viewId) : defaultView) === view,
    );
    const viewHatches = resolved.sectionHatches.filter(
      h => (h.viewId ? viewById.get(h.viewId) : defaultView) === view,
    );
    emitViewEntities(
      entities,
      view,
      includeHidden,
      includeAutoCenterlines,
      faceGuideStyle,
      viewCenterlines,
      viewHatches,
      false,
    );
    if (options.viewLabels !== false) {
      entities.push({
        type: 'text',
        at: [view.cell.x + view.cell.width / 2, view.cell.y + 2.4],
        height: 2.6,
        text: `${view.label} (${layout.scaleLabel})`,
        align: 'center',
        layer: 'BORDER',
      });
    }
  }

  for (const detail of layout.details) {
    appendDetailViewEntities(entities, detail, includeHidden, faceGuideStyle);
  }

  for (const dim of resolved.dimensions) {
    const target = dim.viewId ? viewById.get(dim.viewId) : defaultView;
    if (!target) continue;
    appendDimensionEntities(
      entities,
      target,
      dim,
      displayUnit,
      resolved.dimensionTextHeightMm,
      resolved.dimensionFormat,
      resolved.fractionalDenominator,
    );
  }

  for (const balloon of layout.balloons) {
    appendBalloonEntities(entities, balloon);
  }

  for (const note of resolved.notes) {
    const target = note.viewId ? viewById.get(note.viewId) : undefined;
    const anchorMm: DxfXY = target ? transformViewPoint(target, note.position) : [note.position[0], note.position[1]];
    const textHeightMm = resolveDimensionTextHeightMm(note.textHeightMm, 3.0);
    const lines = wrapDrawingNoteLines(note.text, note.maxWidthMm, textHeightMm);
    entities.push({
      type: 'mtext',
      at: anchorMm,
      height: textHeightMm,
      text: lines.join('\n'),
      layer: 'BORDER',
    });
  }

  if (resolved.sectionCallouts.length) {
    const compiled = compileSectionViewCallouts(resolved.sectionCallouts, layout.views);
    sv_appendSectionCalloutsDxf(entities, compiled);
  }

  if (layout.titleBlockRect && resolved.titleBlock) {
    appendTitleBlockEntities(
      entities,
      layout.titleBlockRect,
      resolved.titleBlock,
      layout.scaleLabel,
      layout.projectionAngle,
      displayUnit,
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
    sa_appendShopAnnotationsDxf(entities, shopCompiled);
  }
  if (layout.bomRect && resolved.bom.length) {
    appendBomEntities(entities, layout.bomRect, resolved.bom, displayUnit);
  }

  const hasPhantom = entities.some(e => e.layer === 'PHANTOM');
  return {
    dxfDocument: {
      units: dxfUnits,
      layers: hasPhantom ? [...DRAWING_DXF_LAYERS, DRAWING_DXF_PHANTOM_LAYER] : DRAWING_DXF_LAYERS,
      linetypes: hasPhantom ? [...DRAWING_DXF_LINETYPES, DRAWING_DXF_PHANTOM_LINETYPE] : DRAWING_DXF_LINETYPES,
      entities: coordScale === 1 ? entities : entities.map(e => scaleDxfEntity(e, coordScale)),
    },
    layout,
    sheetWidthMm: layout.sheetWidthMm,
    sheetHeightMm: layout.sheetHeightMm,
    scale: layout.scale,
    scaleLabel: layout.scaleLabel,
    viewCount: layout.views.length,
  };
}

function emitViewEntities(
  entities: DxfEntity[],
  view: SheetViewPlacement,
  includeHidden: boolean,
  includeAutoCenterlines: boolean,
  faceGuideStyle: FaceGuideStyle,
  explicitCenterlines: readonly DrawingCenterline[],
  hatches: readonly DrawingSectionHatch[],
  isModelMode: boolean,
): void {
  const ox = isModelMode ? 0 : view.originX;
  const oy = isModelMode ? 0 : view.originY;
  const s = isModelMode ? 1 : view.scale;

  // Section hatches on SECTION_HATCH layer (ISO 128 material presets + inner holes)
  for (const hatch of hatches) {
    const allModelLoops = [...hatch.loops, ...(hatch.holes ?? [])];
    for (const loop of allModelLoops) {
      for (const p of loop) {
        if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
          throw projectionDiagnosticError(
            'DXF_INVALID_HATCH',
            'DXF section hatch loop contains non-finite coordinates.',
            'Ensure every hatch loop point has finite [x, y] coordinates.',
          );
        }
      }
    }
    const loops = allModelLoops
      .filter(loop => loop.length >= 3)
      .map(loop => ({ points: loop.map(p => [ox + p[0] * s, oy + p[1] * s] as DxfXY) }));
    if (!loops.length) continue;
    const matKey = hatch.material ?? 'steel';
    const preset = Object.prototype.hasOwnProperty.call(ISO_128_HATCH_PRESETS, matKey)
      ? ISO_128_HATCH_PRESETS[matKey]
      : ISO_128_HATCH_PRESETS.steel;
    if (hatch.angleDeg !== undefined && !Number.isFinite(hatch.angleDeg)) {
      throw projectionDiagnosticError(
        'DXF_INVALID_HATCH',
        `DXF section hatch angleDeg must be finite (got ${hatch.angleDeg}).`,
        'Provide a finite hatch angle in degrees.',
      );
    }
    if (hatch.spacingMm !== undefined && (!Number.isFinite(hatch.spacingMm) || hatch.spacingMm <= 0)) {
      throw projectionDiagnosticError(
        'DXF_INVALID_HATCH',
        `DXF section hatch spacingMm must be a positive finite number (got ${hatch.spacingMm}).`,
        'Provide a positive finite hatch spacing in millimeters.',
      );
    }
    const angle = hatch.angleDeg ?? preset.angleDeg;
    const spacing = hatch.spacingMm ?? preset.spacingMm;
    entities.push({
      type: 'hatch',
      loops,
      fill: { kind: 'lines', angle, spacing },
      layer: 'SECTION_HATCH',
    });
    // Emit exact clipped line geometry for multi-pass ISO 128 presets (aluminum paired, plastic cross, brass dashed)
    if (preset.crossAngleDeg !== undefined || preset.pairedOffsetRatio !== undefined || preset.alternateDashed) {
      const sheetPolys = loops.map(l => l.points);
      const segments = generateSectionHatchSegments(sheetPolys, {
        material: hatch.material,
        angleDeg: hatch.angleDeg,
        spacingMm: hatch.spacingMm,
      });
      for (const seg of segments) {
        entities.push({
          type: 'line',
          a: [seg.a[0], seg.a[1]],
          b: [seg.b[0], seg.b[1]],
          layer: 'SECTION_HATCH',
        });
      }
    }
  }

  const guides = faceGuideStrokes(view.projection, s * (72 / 25.4), faceGuideStyle);
  const orderedEdges = inkOrder(view.projection.edges);

  if (includeHidden) {
    for (const edge of orderedEdges) {
      if (edge.faceGuide || isPhantomOverlayEdge(edge) || isExplodeTrailEdge(edge)) continue;
      for (const piece of edge.pieces) {
        if (piece.ink !== false && !piece.visible) {
          entities.push(...projectedCurveToDxfEntities(piece.curve, ox, oy, s, 'HIDDEN'));
        }
      }
    }
  }

  for (const edge of orderedEdges) {
    if (isPhantomOverlayEdge(edge) || isExplodeTrailEdge(edge)) continue;
    const curves: readonly ProjectedCurve[] = edge.faceGuide
      ? (guides.get(edge) ?? [])
      : edge.pieces.filter(p => p.ink !== false && p.visible).map(p => p.curve);
    for (const curve of curves) {
      entities.push(...projectedCurveToDxfEntities(curve, ox, oy, s, 'VISIBLE'));
    }
  }

  for (const edge of orderedEdges) {
    if (isPhantomOverlayEdge(edge) || (isExplodeTrailEdge(edge) && explodeTrailLineStyle(edge) === 'phantom')) {
      for (const piece of edge.pieces) {
        if (piece.ink !== false && piece.visible) {
          entities.push(...projectedCurveToDxfEntities(piece.curve, ox, oy, s, 'PHANTOM'));
        }
      }
    } else if (isExplodeTrailEdge(edge) && explodeTrailLineStyle(edge) === 'center') {
      for (const piece of edge.pieces) {
        if (piece.ink !== false && piece.visible) {
          entities.push(...projectedCurveToDxfEntities(piece.curve, ox, oy, s, 'CENTER'));
        }
      }
    }
  }

  const baseAutoProjection = view.projection.edges.some(e => isPhantomOverlayEdge(e) || isExplodeTrailEdge(e))
    ? { ...view.projection, edges: view.projection.edges.filter(e => !isPhantomOverlayEdge(e) && !isExplodeTrailEdge(e)) }
    : view.projection;
  const autoLines = includeAutoCenterlines ? detectAutoCenterlines(baseAutoProjection) : [];
  for (const cl of [...autoLines, ...explicitCenterlines]) {
    const a: DxfXY = [ox + cl.a[0] * s, oy + cl.a[1] * s];
    const b: DxfXY = [ox + cl.b[0] * s, oy + cl.b[1] * s];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= 1e-9) continue;
    entities.push({ type: 'line', a, b, layer: 'CENTER' });
  }
}

function appendDetailViewEntities(
  entities: DxfEntity[],
  detail: SheetDetailPlacement,
  includeHidden: boolean,
  faceGuideStyle: FaceGuideStyle,
): void {
  // 1. Callout circle/rect + label on parent view
  const [ccx, ccy] = detail.calloutCenterMm;
  if (detail.calloutRectMm) {
    entities.push(...rectLines(detail.calloutRectMm, 'CENTER'));
    entities.push({
      type: 'text',
      at: [detail.calloutRectMm.x + detail.calloutRectMm.width + 1.5, detail.calloutRectMm.y + detail.calloutRectMm.height + 1.0],
      height: 3.0,
      text: detail.id,
      layer: 'DIM',
    });
  } else if (detail.calloutRadiusMm !== undefined) {
    entities.push({
      type: 'circle',
      center: [ccx, ccy],
      radius: detail.calloutRadiusMm,
      layer: 'CENTER',
    });
    const off = detail.calloutRadiusMm * Math.SQRT1_2 + 1.5;
    entities.push({
      type: 'text',
      at: [ccx + off, ccy + off],
      height: 3.0,
      text: detail.id,
      layer: 'DIM',
    });
  }

  // 2. Clipped magnified geometry inside the detail view cell
  const detailPlacement: SheetViewPlacement = {
    id: detail.id,
    label: detail.label,
    cell: detail.cell,
    scale: detail.scale,
    originX: detail.originX,
    originY: detail.originY,
    projection: detail.projection,
  };
  emitViewEntities(entities, detailPlacement, includeHidden, false, faceGuideStyle, [], [], false);

  // 3. Solid boundary circle/rect + caption
  if (detail.borderRectMm) {
    entities.push(...rectLines(detail.borderRectMm, 'BORDER'));
  } else if (detail.borderRadiusMm !== undefined) {
    entities.push({
      type: 'circle',
      center: [detail.centerMm[0], detail.centerMm[1]],
      radius: detail.borderRadiusMm,
      layer: 'BORDER',
    });
  }
  const captionY = detail.borderRectMm
    ? detail.borderRectMm.y - 4.5
    : detail.centerMm[1] - (detail.borderRadiusMm ?? 10) - 4.5;
  entities.push({
    type: 'text',
    at: [detail.centerMm[0], Math.max(detail.cell.y + 2, captionY)],
    height: 2.6,
    text: detail.label,
    align: 'center',
    layer: 'BORDER',
  });
}

function appendBalloonEntities(entities: DxfEntity[], balloon: ResolvedDrawingBalloon): void {
  const [ax, ay] = balloon.anchorMm;
  const [lx, ly] = balloon.leaderEndMm;
  const [cx, cy] = balloon.centerMm;

  entities.push({ type: 'line', a: [ax, ay], b: [lx, ly], layer: 'DIM' });
  if (balloon.terminator === 'arrow') {
    const dx = lx - ax;
    const dy = ly - ay;
    const dl = Math.hypot(dx, dy);
    if (dl > 1e-4) {
      const ux = dx / dl;
      const uy = dy / dl;
      const px = -uy;
      const py = ux;
      const aLen = 2.4;
      const hw = 0.85;
      entities.push(
        { type: 'line', a: [ax, ay], b: [ax + ux * aLen + px * hw, ay + uy * aLen + py * hw], layer: 'DIM' },
        { type: 'line', a: [ax, ay], b: [ax + ux * aLen - px * hw, ay + uy * aLen - py * hw], layer: 'DIM' },
      );
    }
  } else {
    entities.push({ type: 'circle', center: [ax, ay], radius: 0.7, layer: 'DIM' });
  }
  entities.push({ type: 'circle', center: [cx, cy], radius: balloon.radiusMm, layer: 'DIM' });
  const textH = Math.max(2.2, Math.min(3.4, balloon.radiusMm * 0.72));
  entities.push({
    type: 'text',
    at: [cx, cy - textH * 0.45],
    height: textH,
    text: balloon.item,
    align: 'center',
    layer: 'DIM',
  });
}

/**
 * Export a `ProjectionDocument` or `DrawingSheetInput` as a deterministic, layered ASCII DXF
 * drawing (`AC1015` DXF 2000+ by default, or `AC1009` DXF R12) ready for AutoCAD, LibreCAD,
 * QCAD, and CNC CAM tools, and roundtrip-parseable by `@barocss/cad` `parseDxf`.
 */
export function exportDrawingDxf(
  input: ProjectionDocument | DrawingSheetInput,
  options: DxfDrawingExportOptions = {},
): DxfDrawingExportResult {
  const version: DxfVersion = options.version ?? 'AC1015';
  const built = buildDrawingDxfDocument(input, options);
  const written = writeDxf(built.dxfDocument, {
    version,
    ...(version === 'AC1009' ? { r12ChordTolerance: options.r12ChordTolerance ?? DEFAULT_R12_CHORD_TOLERANCE } : {}),
  });

  const counts: Record<DrawingDxfLayerName, number> = {
    VISIBLE: 0,
    HIDDEN: 0,
    CENTER: 0,
    DIM: 0,
    SECTION_HATCH: 0,
    BORDER: 0,
  };
  let phantomEntityCount = 0;
  for (const e of built.dxfDocument.entities) {
    if (e.layer === 'PHANTOM') {
      phantomEntityCount++;
      continue;
    }
    const layer = e.layer as DrawingDxfLayerName | undefined;
    if (layer && layer in counts) counts[layer]++;
  }

  return {
    contract: DXF_DRAWING_EXPORTER_VERSION,
    version,
    text: written.text,
    bytes: written.bytes,
    dxfDocument: built.dxfDocument,
    report: written.report,
    layerCounts: Object.freeze(counts),
    ...(phantomEntityCount > 0 ? { phantomEntityCount } : {}),
    sheetWidthMm: built.sheetWidthMm,
    sheetHeightMm: built.sheetHeightMm,
    scale: built.scale,
    scaleLabel: built.scaleLabel,
    viewCount: built.viewCount,
    layout: built.layout,
  };
}

function sv_appendSectionCalloutsDxf(
  entities: DxfEntity[],
  compiled: CompiledSectionCallouts,
): void {
  for (const ln of compiled.lines) {
    entities.push({
      type: 'line',
      a: [ln.a[0], ln.a[1]],
      b: [ln.b[0], ln.b[1]],
      layer: ln.style === 'chain' ? 'CENTER' : 'VISIBLE',
    });
  }
  for (const pl of compiled.polylines) {
    if (pl.points.length < 2) continue;
    entities.push({
      type: 'lwpolyline',
      points: pl.points.map(p => [p[0], p[1]] as DxfXY),
      closed: pl.closed,
      layer: 'VISIBLE',
    });
  }
  for (const ar of compiled.arrows) {
    entities.push({ type: 'line', a: [ar.tail[0], ar.tail[1]], b: [ar.tip[0], ar.tip[1]], layer: 'DIM' });
    entities.push({ type: 'line', a: [ar.tip[0], ar.tip[1]], b: [ar.wingA[0], ar.wingA[1]], layer: 'DIM' });
    entities.push({ type: 'line', a: [ar.tip[0], ar.tip[1]], b: [ar.wingB[0], ar.wingB[1]], layer: 'DIM' });
    entities.push({ type: 'line', a: [ar.wingA[0], ar.wingA[1]], b: [ar.wingB[0], ar.wingB[1]], layer: 'DIM' });
  }
  for (const lb of compiled.labels) {
    entities.push({
      type: 'mtext',
      at: [lb.position[0], lb.position[1]],
      height: lb.heightMm,
      text: lb.text,
      layer: 'DIM',
    });
  }
}
