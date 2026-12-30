// First-Class CNC & Sheet-Metal Shop-Floor Drawing Annotations (#3448):
// - Hole Tables (auto-labeled A1, A2, ... with X/Y datum coordinates, diameter, depth/thru)
// - Sheet-Metal Flat Pattern Bend Tables & Bend Direction Notes (`B1: UP 90° R1.5 · Ded 2.42 mm`)
// - Bolt-Circle (PCD) Centerlines, Centermarks, Ordinate Dimensions & Revision Clouds
// Compiled once into sheet-space (mm, Y-up) vector primitives for 1:1 parity across
// SVG (`renderDrawingSheetSvg`), Vector PDF 1.4 (`renderPdf`), and layered AC1015 DXF (`exportDrawingDxf`).
import type { SheetLayout, SheetRect, SheetViewPlacement } from './sheet-layout.js';
import { projectionDiagnosticError } from './projection-error.js';

export type ShopAnnotationLayer = 'VISIBLE' | 'HIDDEN' | 'CENTER' | 'DIM' | 'SECTION_HATCH' | 'BORDER';
export type ShopStrokeDash = 'solid' | 'dashed' | 'center';

export interface DrawingHoleEntry {
  /** Hole center X in model coordinates (mm). */
  readonly x: number;
  /** Hole center Y in model coordinates (mm). */
  readonly y: number;
  /** Hole diameter in mm. */
  readonly diameterMm: number;
  /** Optional blind depth in mm (omit or set `through: true` for through holes). */
  readonly depthMm?: number;
  /** True for through-all holes (default: `depthMm === undefined`). */
  readonly through?: boolean;
  /** Optional explicit hole tag override (e.g. `'A1'`). */
  readonly tag?: string;
  /** Optional custom description appended to size string (e.g. `'M6x1.0 TAP'`). */
  readonly note?: string;
}

export interface DrawingHoleTable {
  /** View ID where holes live (defaults to first view in layout). */
  readonly view?: string;
  /** Model-space datum origin `[x0, y0]` in mm (default: `[0, 0]`). */
  readonly datumOrigin?: readonly [number, number];
  /** Table header title (default: `'HOLE TABLE'`). */
  readonly title?: string;
  /** Optional explicit sheet-space table placement rectangle in mm. */
  readonly rect?: SheetRect;
  /** Holes to tabulate and call out on the view. */
  readonly holes: readonly DrawingHoleEntry[];
}

export interface ResolvedHoleTableRow {
  readonly tag: string;
  readonly group: string;
  readonly modelX: number;
  readonly modelY: number;
  readonly datumXMm: number;
  readonly datumYMm: number;
  readonly diameterMm: number;
  readonly depthMm: number | null;
  readonly through: boolean;
  readonly sizeLabel: string;
}

export interface ResolvedHoleTable {
  readonly title: string;
  readonly view: string | undefined;
  readonly datumOrigin: readonly [number, number];
  readonly rows: readonly ResolvedHoleTableRow[];
}

export type DrawingBendDirection = 'UP' | 'DOWN';

export interface DrawingBendEntry {
  /** Optional explicit bend tag override (default: `B1`, `B2`, ...). */
  readonly tag?: string;
  /** Bend direction relative to flat pattern top face. */
  readonly direction: DrawingBendDirection;
  /** Bend angle in degrees (e.g. `90`). */
  readonly angleDeg: number;
  /** Inner bend radius in mm (e.g. `1.5`). */
  readonly innerRadiusMm: number;
  /** Bend deduction in mm (e.g. `2.42`). */
  readonly bendDeductionMm?: number;
  /** Bend allowance in mm (optional alternative/supplement to bend deduction). */
  readonly bendAllowanceMm?: number;
  /** Optional K-factor metadata. */
  readonly kFactor?: number;
  /** Optional flat-pattern bend line endpoints in model coordinates `[x, y]` (mm). */
  readonly lineStart?: readonly [number, number];
  readonly lineEnd?: readonly [number, number];
}

export interface DrawingBendTable {
  /** View ID of the flat pattern (defaults to first view in layout). */
  readonly view?: string;
  /** Table header title (default: `'BEND TABLE'`). */
  readonly title?: string;
  /** Optional explicit sheet-space table placement rectangle in mm. */
  readonly rect?: SheetRect;
  /** Sheet-metal bends to tabulate and annotate on the flat pattern. */
  readonly bends: readonly DrawingBendEntry[];
}

export interface ResolvedBendTableRow {
  readonly tag: string;
  readonly direction: DrawingBendDirection;
  readonly angleDeg: number;
  readonly innerRadiusMm: number;
  readonly bendDeductionMm: number | null;
  readonly bendAllowanceMm: number | null;
  readonly kFactor: number | null;
  readonly note: string;
  readonly lineStart?: readonly [number, number];
  readonly lineEnd?: readonly [number, number];
}

export interface ResolvedBendTable {
  readonly title: string;
  readonly view: string | undefined;
  readonly rows: readonly ResolvedBendTableRow[];
}

export interface DrawingBoltCircle {
  readonly view?: string;
  /** Bolt-circle center in model coordinates (mm). */
  readonly centerX: number;
  readonly centerY: number;
  /** Pitch-circle diameter (PCD) in mm. */
  readonly pcdDiameterMm: number;
  /** Number of equally spaced bolt holes (optional when `holes` is provided). */
  readonly holeCount?: number;
  /** Optional individual hole diameter in mm for callout text & centermark sizing. */
  readonly holeDiameterMm?: number;
  /** Starting angle in degrees for hole 0 (default: 0, +X). */
  readonly startAngleDeg?: number;
  /** Optional explicit bolt-hole centers in model coordinates (mm). */
  readonly holes?: readonly (readonly [number, number])[];
  /** Optional override callout text (default: `PCD Ø<D>` or `PCD Ø<D> (<N>x Ø<d>)`). */
  readonly label?: string;
}

export interface DrawingCentermark {
  readonly view?: string;
  /** Circle/arc center in model coordinates (mm). */
  readonly x: number;
  readonly y: number;
  /** Feature radius in mm (centermark arms extend past this radius). */
  readonly radiusMm: number;
  /** Extension beyond the feature radius in sheet mm (default: 2.5). */
  readonly extensionMm?: number;
  /** Optional rotation angle of the crosshairs in degrees (default: 0). */
  readonly rotationDeg?: number;
}

export interface DrawingOrdinateEntry {
  /** Coordinate along the measured axis in model mm. */
  readonly coord: number;
  /** Perpendicular coordinate of the feature anchor in model mm. */
  readonly featureCoord: number;
  /** Optional text override (defaults to formatted `coord - datumCoord`). */
  readonly label?: string;
}

export interface DrawingOrdinateDimension {
  readonly view?: string;
  /** Measured axis: `'x'` (horizontal ordinate coordinates) or `'y'` (vertical ordinate coordinates). */
  readonly axis: 'x' | 'y';
  /** Zero-datum coordinate along `axis` in model mm (default: 0). */
  readonly datumCoord?: number;
  /** Perpendicular baseline coordinate where witness lines terminate in model mm. */
  readonly baselineCoord: number;
  /** Extension past `baselineCoord` in sheet mm (default: 6). */
  readonly witnessOffsetMm?: number;
  /** Ordinate measurement entries. */
  readonly entries: readonly DrawingOrdinateEntry[];
}

export interface DrawingRevisionCloud {
  readonly view?: string;
  /** Closed polygon boundary points in model mm (either `points` or `rect` is required). */
  readonly points?: readonly (readonly [number, number])[];
  /** Axis-aligned rectangle in model mm (alternative to `points`). */
  readonly rect?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  /** Target chord length of each revision-cloud scallop arc in sheet mm (default: 6). */
  readonly arcChordMm?: number;
  /** Optional revision triangle tag (e.g. `'A'`, `'B'`, `'1'`). */
  readonly revisionTag?: string;
}

export interface ShopAnnotationsBundle {
  readonly holeTable?: DrawingHoleTable;
  readonly bendTable?: DrawingBendTable;
  readonly boltCircles?: readonly DrawingBoltCircle[];
  readonly centermarks?: readonly DrawingCentermark[];
  readonly ordinateDimensions?: readonly DrawingOrdinateDimension[];
  readonly revisionClouds?: readonly DrawingRevisionCloud[];
}

export interface CompiledShopLine {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly layer: ShopAnnotationLayer;
  readonly dash: ShopStrokeDash;
  readonly strokeWidthMm: number;
}

export interface CompiledShopCircle {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly layer: ShopAnnotationLayer;
  readonly dash: ShopStrokeDash;
  readonly strokeWidthMm: number;
}

export interface CompiledShopArc {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  /** Start angle in radians (CCW from +X, Y-up sheet space). */
  readonly startAngleRad: number;
  /** End angle in radians (CCW from +X, Y-up sheet space, `endAngleRad > startAngleRad`). */
  readonly endAngleRad: number;
  readonly layer: ShopAnnotationLayer;
  readonly strokeWidthMm: number;
}

export interface CompiledShopRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fillRgb?: readonly [number, number, number];
  readonly stroke: boolean;
  readonly layer: ShopAnnotationLayer;
  readonly strokeWidthMm: number;
}

export interface CompiledShopText {
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly heightMm: number;
  readonly align: 'left' | 'center' | 'right';
  readonly bold?: boolean;
  readonly layer: ShopAnnotationLayer;
}

export interface CompiledShopAnnotations {
  readonly lines: readonly CompiledShopLine[];
  readonly circles: readonly CompiledShopCircle[];
  readonly arcs: readonly CompiledShopArc[];
  readonly rects: readonly CompiledShopRect[];
  readonly texts: readonly CompiledShopText[];
  readonly resolvedHoleTable: ResolvedHoleTable | null;
  readonly resolvedBendTable: ResolvedBendTable | null;
}

const SA_DEG2RAD = Math.PI / 180;
const SA_HEADER_FILL: readonly [number, number, number] = /*#__PURE__*/ Object.freeze([0.93, 0.95, 0.97]);
const SA_WHITE_FILL: readonly [number, number, number] = /*#__PURE__*/ Object.freeze([1, 1, 1]);
const MAX_BOLT_CIRCLE_HOLES = 1024;
const MAX_CLOUD_SCALLOPS_PER_SEG = 1024;
const MAX_CLOUD_SCALLOPS = 4096;
const VALID_BEND_DIRECTIONS: ReadonlySet<DrawingBendDirection> = /*#__PURE__*/ new Set(['UP', 'DOWN']);
const VALID_ORDINATE_AXES: ReadonlySet<'x' | 'y'> = /*#__PURE__*/ new Set(['x', 'y']);

function assertFiniteNumber(v: number, name: string): void {
  if (!Number.isFinite(v)) {
    throw projectionDiagnosticError(
      'PROJECTION_INVALID_SHOP_ANNOTATION',
      `${name} must be a finite number (got ${v})`,
      `Provide a finite numeric value for ${name}.`,
    );
  }
}

function assertPositiveFinite(v: number, name: string): void {
  if (!Number.isFinite(v) || v <= 0) {
    throw projectionDiagnosticError(
      'PROJECTION_INVALID_SHOP_ANNOTATION',
      `${name} must be a positive finite number (got ${v})`,
      `Provide a finite value > 0 for ${name}.`,
    );
  }
}

function assertNonNegativeFinite(v: number, name: string): void {
  if (!Number.isFinite(v) || v < 0) {
    throw projectionDiagnosticError(
      'PROJECTION_INVALID_SHOP_ANNOTATION',
      `${name} must be a non-negative finite number (got ${v})`,
      `Provide a finite value >= 0 for ${name}.`,
    );
  }
}

function assertFinitePoint2(pt: readonly [number, number], name: string): void {
  if (!Array.isArray(pt) || pt.length !== 2 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
    throw projectionDiagnosticError(
      'PROJECTION_INVALID_SHOP_ANNOTATION',
      `${name} must be a finite 2D point [x, y]`,
      `Provide finite [x, y] coordinates for ${name}.`,
    );
  }
}

function assertValidSheetRect(rect: SheetRect, name: string): void {
  assertFiniteNumber(rect.x, `${name}.x`);
  assertFiniteNumber(rect.y, `${name}.y`);
  assertPositiveFinite(rect.width, `${name}.width`);
  assertPositiveFinite(rect.height, `${name}.height`);
}

function sa_fmtNum(v: number, digits = 2): string {
  const clean = Math.abs(v) < 1e-9 ? 0 : v;
  return clean.toFixed(digits);
}

function sa_fmtTrim(v: number, maxDigits = 2): string {
  const clean = Math.abs(v) < 1e-9 ? 0 : v;
  const fixed = clean.toFixed(maxDigits);
  return fixed.replace(/\.0+$/, '').replace(/(\.\d*?[1-9])0+$/, '$1');
}

function sa_groupLetter(idx: number): string {
  let n = idx;
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

/**
 * Build a deterministic, auto-labeled CNC Hole Table (`A1, A2, ...`, `B1, B2, ...`)
 * grouped by hole specification with datum-relative X/Y coordinates and size callouts.
 */
export function buildHoleTable(table: DrawingHoleTable): ResolvedHoleTable {
  const datumOrigin: readonly [number, number] = table.datumOrigin ?? [0, 0];
  assertFinitePoint2(datumOrigin, 'holeTable.datumOrigin');
  if (table.rect !== undefined) {
    assertValidSheetRect(table.rect, 'holeTable.rect');
  }
  const groupByKey = new Map<string, { letter: string; count: number }>();
  const rows: ResolvedHoleTableRow[] = [];

  for (let i = 0; i < table.holes.length; i++) {
    const h = table.holes[i];
    assertFiniteNumber(h.x, `holeTable.holes[${i}].x`);
    assertFiniteNumber(h.y, `holeTable.holes[${i}].y`);
    assertPositiveFinite(h.diameterMm, `holeTable.holes[${i}].diameterMm`);
    const isThru = h.through !== undefined ? h.through : h.depthMm === undefined;
    let depth: number | null;
    if (isThru) {
      if (h.depthMm !== undefined) {
        assertNonNegativeFinite(h.depthMm, `holeTable.holes[${i}].depthMm`);
      }
      depth = null;
    } else {
      assertPositiveFinite(h.depthMm as number, `holeTable.holes[${i}].depthMm`);
      depth = h.depthMm as number;
    }
    const sizeBase = isThru
      ? `Ø${sa_fmtTrim(h.diameterMm, 2)} THRU`
      : `Ø${sa_fmtTrim(h.diameterMm, 2)} DP ${sa_fmtTrim(depth ?? 0, 2)}`;
    const sizeLabel = h.note ? `${sizeBase} ${h.note}` : sizeBase;
    const key = `${h.diameterMm.toFixed(4)}|${isThru ? 'THRU' : (depth ?? 0).toFixed(4)}|${h.note ?? ''}`;

    let grp = groupByKey.get(key);
    if (!grp) {
      grp = { letter: sa_groupLetter(groupByKey.size), count: 0 };
      groupByKey.set(key, grp);
    }
    grp.count += 1;
    const tag = h.tag ?? `${grp.letter}${grp.count}`;

    rows.push({
      tag,
      group: grp.letter,
      modelX: h.x,
      modelY: h.y,
      datumXMm: h.x - datumOrigin[0],
      datumYMm: h.y - datumOrigin[1],
      diameterMm: h.diameterMm,
      depthMm: depth,
      through: isThru,
      sizeLabel,
    });
  }

  return {
    title: table.title?.trim() || 'HOLE TABLE',
    view: table.view,
    datumOrigin,
    rows,
  };
}

/**
 * Format a shop-floor sheet-metal bend direction note (e.g. `B1: UP 90° R1.5 · Ded 2.42 mm`).
 */
export function formatBendNote(
  row: Pick<ResolvedBendTableRow, 'tag' | 'direction' | 'angleDeg' | 'innerRadiusMm' | 'bendDeductionMm' | 'bendAllowanceMm'>,
): string {
  if (!VALID_BEND_DIRECTIONS.has(row.direction)) {
    throw projectionDiagnosticError(
      'PROJECTION_INVALID_SHOP_ANNOTATION',
      `bend.direction must be 'UP' or 'DOWN' (got ${String(row.direction)})`,
      `Use 'UP' or 'DOWN' for bend direction.`,
    );
  }
  assertPositiveFinite(row.angleDeg, 'bend.angleDeg');
  assertNonNegativeFinite(row.innerRadiusMm, 'bend.innerRadiusMm');
  if (row.bendDeductionMm !== null) {
    assertFiniteNumber(row.bendDeductionMm, 'bend.bendDeductionMm');
  }
  if (row.bendAllowanceMm !== null) {
    assertFiniteNumber(row.bendAllowanceMm, 'bend.bendAllowanceMm');
  }
  const base = `${row.tag}: ${row.direction} ${sa_fmtTrim(row.angleDeg, 1)}° R${sa_fmtTrim(row.innerRadiusMm, 2)}`;
  if (row.bendDeductionMm !== null) {
    return `${base} · Ded ${sa_fmtNum(row.bendDeductionMm, 2)} mm`;
  }
  if (row.bendAllowanceMm !== null) {
    return `${base} · BA ${sa_fmtNum(row.bendAllowanceMm, 2)} mm`;
  }
  return base;
}

/**
 * Build a deterministic Sheet-Metal Bend Table (`B1, B2, ...`) with shop-floor bend direction notes.
 */
export function buildBendTable(table: DrawingBendTable): ResolvedBendTable {
  if (table.rect !== undefined) {
    assertValidSheetRect(table.rect, 'bendTable.rect');
  }
  const rows: ResolvedBendTableRow[] = [];
  for (let i = 0; i < table.bends.length; i++) {
    const b = table.bends[i];
    if (!VALID_BEND_DIRECTIONS.has(b.direction)) {
      throw projectionDiagnosticError(
        'PROJECTION_INVALID_SHOP_ANNOTATION',
        `bendTable.bends[${i}].direction must be 'UP' or 'DOWN' (got ${String(b.direction)})`,
        `Use 'UP' or 'DOWN' for bend direction.`,
      );
    }
    assertPositiveFinite(b.angleDeg, `bendTable.bends[${i}].angleDeg`);
    assertNonNegativeFinite(b.innerRadiusMm, `bendTable.bends[${i}].innerRadiusMm`);
    if (b.bendDeductionMm !== undefined) {
      assertFiniteNumber(b.bendDeductionMm, `bendTable.bends[${i}].bendDeductionMm`);
    }
    if (b.bendAllowanceMm !== undefined) {
      assertFiniteNumber(b.bendAllowanceMm, `bendTable.bends[${i}].bendAllowanceMm`);
    }
    if (b.kFactor !== undefined) {
      assertFiniteNumber(b.kFactor, `bendTable.bends[${i}].kFactor`);
      if (b.kFactor < 0 || b.kFactor > 1) {
        throw projectionDiagnosticError(
          'PROJECTION_INVALID_SHOP_ANNOTATION',
          `bendTable.bends[${i}].kFactor must lie in [0, 1] (got ${b.kFactor})`,
          `Provide a sheet-metal K-factor between 0 and 1.`,
        );
      }
    }
    if (b.lineStart !== undefined) {
      assertFinitePoint2(b.lineStart, `bendTable.bends[${i}].lineStart`);
    }
    if (b.lineEnd !== undefined) {
      assertFinitePoint2(b.lineEnd, `bendTable.bends[${i}].lineEnd`);
    }
    const tag = b.tag ?? `B${i + 1}`;
    const bendDeductionMm = b.bendDeductionMm !== undefined ? b.bendDeductionMm : null;
    const bendAllowanceMm = b.bendAllowanceMm !== undefined ? b.bendAllowanceMm : null;
    const kFactor = b.kFactor !== undefined ? b.kFactor : null;
    const note = formatBendNote({
      tag,
      direction: b.direction,
      angleDeg: b.angleDeg,
      innerRadiusMm: b.innerRadiusMm,
      bendDeductionMm,
      bendAllowanceMm,
    });
    rows.push({
      tag,
      direction: b.direction,
      angleDeg: b.angleDeg,
      innerRadiusMm: b.innerRadiusMm,
      bendDeductionMm,
      bendAllowanceMm,
      kFactor,
      note,
      lineStart: b.lineStart,
      lineEnd: b.lineEnd,
    });
  }
  return {
    title: table.title?.trim() || 'BEND TABLE',
    view: table.view,
    rows,
  };
}

function sa_resolveView(layout: SheetLayout, viewId?: string): SheetViewPlacement | undefined {
  if (viewId) {
    const match = layout.views.find(v => v.id === viewId);
    if (match) return match;
  }
  return layout.views[0];
}

function sa_toSheetX(view: SheetViewPlacement, modelX: number): number {
  return view.originX + modelX * view.scale;
}

function sa_toSheetY(view: SheetViewPlacement, modelY: number): number {
  return view.originY + modelY * view.scale;
}

function sa_emitTableGrid(
  rect: SheetRect,
  title: string,
  headers: readonly string[],
  colRatios: readonly number[],
  bodyRows: readonly (readonly string[])[],
  rects: CompiledShopRect[],
  lines: CompiledShopLine[],
  texts: CompiledShopText[],
): void {
  assertValidSheetRect(rect, 'table.rect');
  const rowCount = 2 + bodyRows.length; // title row + column header row + body rows
  const rowH = rect.height / rowCount;

  // Outer table background & border
  rects.push({
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    fillRgb: SA_WHITE_FILL,
    stroke: true,
    layer: 'BORDER',
    strokeWidthMm: 0.35,
  });

  // Title banner fill (top row in Y-up coords)
  const titleY = rect.y + rect.height - rowH;
  rects.push({
    x: rect.x,
    y: titleY,
    width: rect.width,
    height: rowH,
    fillRgb: SA_HEADER_FILL,
    stroke: true,
    layer: 'BORDER',
    strokeWidthMm: 0.25,
  });
  texts.push({
    x: rect.x + rect.width * 0.5,
    y: titleY + rowH * 0.32,
    text: title,
    heightMm: Math.min(2.8, rowH * 0.55),
    align: 'center',
    bold: true,
    layer: 'BORDER',
  });

  // Column header row
  const hdrY = titleY - rowH;
  rects.push({
    x: rect.x,
    y: hdrY,
    width: rect.width,
    height: rowH,
    fillRgb: SA_HEADER_FILL,
    stroke: true,
    layer: 'BORDER',
    strokeWidthMm: 0.2,
  });

  let cx = rect.x;
  const colXs: number[] = [cx];
  for (let c = 0; c < colRatios.length; c++) {
    const cw = rect.width * colRatios[c];
    texts.push({
      x: cx + cw * 0.5,
      y: hdrY + rowH * 0.32,
      text: headers[c],
      heightMm: Math.min(2.2, rowH * 0.48),
      align: 'center',
      bold: true,
      layer: 'BORDER',
    });
    cx += cw;
    colXs.push(cx);
    if (c < colRatios.length - 1) {
      lines.push({
        x1: cx,
        y1: rect.y,
        x2: cx,
        y2: titleY,
        layer: 'BORDER',
        dash: 'solid',
        strokeWidthMm: 0.18,
      });
    }
  }

  // Body rows (top-to-bottom in Y-up coordinates)
  for (let r = 0; r < bodyRows.length; r++) {
    const ry = hdrY - (r + 1) * rowH;
    if (r > 0) {
      lines.push({
        x1: rect.x,
        y1: ry + rowH,
        x2: rect.x + rect.width,
        y2: ry + rowH,
        layer: 'BORDER',
        dash: 'solid',
        strokeWidthMm: 0.15,
      });
    }
    const row = bodyRows[r];
    for (let c = 0; c < row.length; c++) {
      const cw = colXs[c + 1] - colXs[c];
      texts.push({
        x: colXs[c] + (c === 0 ? cw * 0.5 : 1.2),
        y: ry + rowH * 0.32,
        text: row[c],
        heightMm: Math.min(2.1, rowH * 0.46),
        align: c === 0 ? 'center' : 'left',
        bold: c === 0,
        layer: 'DIM',
      });
    }
  }
}

function sa_emitCentermarkAt(
  cx: number,
  cy: number,
  sheetRadius: number,
  extMm: number,
  rotDeg: number,
  lines: CompiledShopLine[],
): void {
  const rad = rotDeg * SA_DEG2RAD;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  const vx = -uy;
  const vy = ux;
  const inner = Math.max(0.8, Math.min(2.0, sheetRadius * 0.35));
  const gap = Math.max(0.5, inner * 0.45);
  const outer = Math.max(inner + gap + 1.0, sheetRadius + extMm);

  // Inner cross
  lines.push({ x1: cx - ux * inner, y1: cy - uy * inner, x2: cx + ux * inner, y2: cy + uy * inner, layer: 'CENTER', dash: 'solid', strokeWidthMm: 0.18 });
  lines.push({ x1: cx - vx * inner, y1: cy - vy * inner, x2: cx + vx * inner, y2: cy + vy * inner, layer: 'CENTER', dash: 'solid', strokeWidthMm: 0.18 });

  // 4 radial extension ticks
  const tickStart = inner + gap;
  lines.push({ x1: cx + ux * tickStart, y1: cy + uy * tickStart, x2: cx + ux * outer, y2: cy + uy * outer, layer: 'CENTER', dash: 'solid', strokeWidthMm: 0.18 });
  lines.push({ x1: cx - ux * tickStart, y1: cy - uy * tickStart, x2: cx - ux * outer, y2: cy - uy * outer, layer: 'CENTER', dash: 'solid', strokeWidthMm: 0.18 });
  lines.push({ x1: cx + vx * tickStart, y1: cy + vy * tickStart, x2: cx + vx * outer, y2: cy + vy * outer, layer: 'CENTER', dash: 'solid', strokeWidthMm: 0.18 });
  lines.push({ x1: cx - vx * tickStart, y1: cy - vy * tickStart, x2: cx - vx * outer, y2: cy - vy * outer, layer: 'CENTER', dash: 'solid', strokeWidthMm: 0.18 });
}

function sa_emitRevisionCloud(
  cloud: DrawingRevisionCloud,
  cloudIdx: number,
  view: SheetViewPlacement,
  arcs: CompiledShopArc[],
  lines: CompiledShopLine[],
  texts: CompiledShopText[],
): void {
  if (cloud.arcChordMm !== undefined) {
    assertPositiveFinite(cloud.arcChordMm, `revisionClouds[${cloudIdx}].arcChordMm`);
  }
  let modelPts: readonly (readonly [number, number])[];
  if (cloud.points !== undefined) {
    if (cloud.points.length > MAX_CLOUD_SCALLOPS) {
      throw projectionDiagnosticError(
        'PROJECTION_INVALID_SHOP_ANNOTATION',
        `revisionClouds[${cloudIdx}].points exceeds maximum vertex count (${MAX_CLOUD_SCALLOPS})`,
        `Reduce the revision cloud boundary to at most ${MAX_CLOUD_SCALLOPS} vertices.`,
      );
    }
    for (let j = 0; j < cloud.points.length; j++) {
      assertFinitePoint2(cloud.points[j], `revisionClouds[${cloudIdx}].points[${j}]`);
    }
    if (cloud.points.length < 3) return;
    modelPts = cloud.points;
  } else if (cloud.rect !== undefined) {
    assertValidSheetRect(cloud.rect, `revisionClouds[${cloudIdx}].rect`);
    const r = cloud.rect;
    modelPts = [
      [r.x, r.y],
      [r.x + r.width, r.y],
      [r.x + r.width, r.y + r.height],
      [r.x, r.y + r.height],
    ];
  } else {
    return;
  }

  const sheetPts: [number, number][] = modelPts.map(([mx, my], j) => {
    const sx = sa_toSheetX(view, mx);
    const sy = sa_toSheetY(view, my);
    assertFiniteNumber(sx, `revisionClouds[${cloudIdx}].sheetPoints[${j}].x`);
    assertFiniteNumber(sy, `revisionClouds[${cloudIdx}].sheetPoints[${j}].y`);
    return [sx, sy];
  });
  // Ensure CCW winding so outward normal points outside the loop
  let area2 = 0;
  for (let i = 0; i < sheetPts.length; i++) {
    const [x0, y0] = sheetPts[i];
    const [x1, y1] = sheetPts[(i + 1) % sheetPts.length];
    area2 += x0 * y1 - x1 * y0;
  }
  if (area2 < 0) sheetPts.reverse();

  const segLens: number[] = [];
  let totalPerimeter = 0;
  let nonZeroSegCount = 0;
  for (let i = 0; i < sheetPts.length; i++) {
    const [ax, ay] = sheetPts[i];
    const [bx, by] = sheetPts[(i + 1) % sheetPts.length];
    const segLen = Math.hypot(bx - ax, by - ay);
    assertFiniteNumber(segLen, `revisionClouds[${cloudIdx}].segmentLength[${i}]`);
    segLens.push(segLen);
    if (segLen > 1e-6) {
      totalPerimeter += segLen;
      nonZeroSegCount += 1;
    }
  }
  assertFiniteNumber(totalPerimeter, `revisionClouds[${cloudIdx}].perimeter`);
  if (nonZeroSegCount === 0) return;

  const baseChord = Math.max(2.0, cloud.arcChordMm ?? 6.0);
  const targetChord = Math.max(baseChord, totalPerimeter / MAX_CLOUD_SCALLOPS);
  let topX = sheetPts[0][0];
  let topY = sheetPts[0][1];
  let emittedScallops = 0;
  let remainingNonZeroSegs = nonZeroSegCount;

  for (let i = 0; i < sheetPts.length; i++) {
    const [ax, ay] = sheetPts[i];
    const [bx, by] = sheetPts[(i + 1) % sheetPts.length];
    if (ay > topY) { topY = ay; topX = ax; }
    const segLen = segLens[i];
    if (!(segLen > 1e-6)) continue;
    remainingNonZeroSegs -= 1;
    const budgetForSeg = Math.max(1, MAX_CLOUD_SCALLOPS - emittedScallops - remainingNonZeroSegs);
    const nScallops = Math.min(
      MAX_CLOUD_SCALLOPS_PER_SEG,
      budgetForSeg,
      Math.max(1, Math.round(segLen / targetChord)),
    );
    const dx = bx - ax;
    const dy = by - ay;
    const ux = dx / segLen;
    const uy = dy / segLen;
    // Outward right-hand normal for CCW loop is (uy, -ux); semi-circle center at chord midpoint
    const step = segLen / nScallops;
    const radius = step * 0.5;
    const segAngle = Math.atan2(uy, ux);
    for (let k = 0; k < nScallops; k++) {
      const mx = ax + ux * ((k + 0.5) * step);
      const my = ay + uy * ((k + 0.5) * step);
      // Outward semicircle goes from segAngle - pi to segAngle (bulging toward outward normal)
      const startAngleRad = segAngle - Math.PI;
      const endAngleRad = segAngle;
      arcs.push({ cx: mx, cy: my, r: radius, startAngleRad, endAngleRad, layer: 'DIM', strokeWidthMm: 0.25 });
    }
    emittedScallops += nScallops;
  }

  if (cloud.revisionTag) {
    const tx = topX + 4;
    const ty = topY + 4;
    const sz = 4.2;
    lines.push({ x1: tx, y1: ty + sz * 0.65, x2: tx - sz * 0.6, y2: ty - sz * 0.4, layer: 'DIM', dash: 'solid', strokeWidthMm: 0.25 });
    lines.push({ x1: tx - sz * 0.6, y1: ty - sz * 0.4, x2: tx + sz * 0.6, y2: ty - sz * 0.4, layer: 'DIM', dash: 'solid', strokeWidthMm: 0.25 });
    lines.push({ x1: tx + sz * 0.6, y1: ty - sz * 0.4, x2: tx, y2: ty + sz * 0.65, layer: 'DIM', dash: 'solid', strokeWidthMm: 0.25 });
    texts.push({ x: tx, y: ty - sz * 0.22, text: cloud.revisionTag, heightMm: 2.2, align: 'center', bold: true, layer: 'DIM' });
  }
}

/**
 * Compile all first-class CNC & sheet-metal shop-floor annotations (`holeTable`, `bendTable`,
 * `boltCircles`, `centermarks`, `ordinateDimensions`, `revisionClouds`) into unified sheet-space
 * vector primitives for 1:1 parity across SVG, Vector PDF 1.4, and layered AC1015 DXF.
 */
export function compileShopAnnotations(
  bundle: ShopAnnotationsBundle,
  layout: SheetLayout,
): CompiledShopAnnotations {
  const lines: CompiledShopLine[] = [];
  const circles: CompiledShopCircle[] = [];
  const arcs: CompiledShopArc[] = [];
  const rects: CompiledShopRect[] = [];
  const texts: CompiledShopText[] = [];

  const border = layout.borderRect;
  let topLeftTableCursorY = border.y + border.height - 4;

  // 1. Hole Table + Datum Origin + On-View Hole Tags
  let resolvedHoleTable: ResolvedHoleTable | null = null;
  if (bundle.holeTable?.rect !== undefined) {
    assertValidSheetRect(bundle.holeTable.rect, 'holeTable.rect');
  }
  if (bundle.holeTable && bundle.holeTable.holes.length > 0) {
    resolvedHoleTable = buildHoleTable(bundle.holeTable);
    const view = sa_resolveView(layout, resolvedHoleTable.view);
    if (view) {
      // Datum origin symbol (0,0)
      const ox = sa_toSheetX(view, resolvedHoleTable.datumOrigin[0]);
      const oy = sa_toSheetY(view, resolvedHoleTable.datumOrigin[1]);
      lines.push({ x1: ox - 3, y1: oy, x2: ox + 3, y2: oy, layer: 'DIM', dash: 'solid', strokeWidthMm: 0.25 });
      lines.push({ x1: ox, y1: oy - 3, x2: ox, y2: oy + 3, layer: 'DIM', dash: 'solid', strokeWidthMm: 0.25 });
      circles.push({ cx: ox, cy: oy, r: 1.5, layer: 'DIM', dash: 'solid', strokeWidthMm: 0.25 });
      texts.push({ x: ox + 2.2, y: oy - 3.2, text: '0,0', heightMm: 2.0, align: 'left', bold: true, layer: 'DIM' });

      // Per-hole centermark + tag callout
      for (const row of resolvedHoleTable.rows) {
        const hx = sa_toSheetX(view, row.modelX);
        const hy = sa_toSheetY(view, row.modelY);
        const hr = Math.max(1.2, 0.5 * row.diameterMm * view.scale);
        sa_emitCentermarkAt(hx, hy, hr, 1.8, 0, lines);
        lines.push({ x1: hx + hr * 0.7, y1: hy + hr * 0.7, x2: hx + hr + 3.2, y2: hy + hr + 3.2, layer: 'DIM', dash: 'solid', strokeWidthMm: 0.18 });
        texts.push({ x: hx + hr + 3.6, y: hy + hr + 2.6, text: row.tag, heightMm: 2.2, align: 'left', bold: true, layer: 'DIM' });
      }
    }

    const rowH = 5.2;
    const tableH = (2 + resolvedHoleTable.rows.length) * rowH;
    const tableW = 92;
    const rect: SheetRect = bundle.holeTable.rect ?? {
      x: border.x + 4,
      y: Math.max(border.y + 4, topLeftTableCursorY - tableH),
      width: tableW,
      height: tableH,
    };
    topLeftTableCursorY = rect.y - 4;
    sa_emitTableGrid(
      rect,
      resolvedHoleTable.title,
      ['TAG', 'X LOC', 'Y LOC', 'SIZE'],
      [0.14, 0.20, 0.20, 0.46],
      resolvedHoleTable.rows.map(r => [r.tag, sa_fmtNum(r.datumXMm, 2), sa_fmtNum(r.datumYMm, 2), r.sizeLabel]),
      rects,
      lines,
      texts,
    );
  }

  // 2. Sheet-Metal Bend Table + Flat-Pattern Bend Lines & Bend Direction Notes
  let resolvedBendTable: ResolvedBendTable | null = null;
  if (bundle.bendTable?.rect !== undefined) {
    assertValidSheetRect(bundle.bendTable.rect, 'bendTable.rect');
  }
  if (bundle.bendTable && bundle.bendTable.bends.length > 0) {
    resolvedBendTable = buildBendTable(bundle.bendTable);
    const view = sa_resolveView(layout, resolvedBendTable.view);
    if (view) {
      for (const row of resolvedBendTable.rows) {
        if (row.lineStart && row.lineEnd) {
          const x1 = sa_toSheetX(view, row.lineStart[0]);
          const y1 = sa_toSheetY(view, row.lineStart[1]);
          const x2 = sa_toSheetX(view, row.lineEnd[0]);
          const y2 = sa_toSheetY(view, row.lineEnd[1]);
          lines.push({ x1, y1, x2, y2, layer: 'CENTER', dash: 'center', strokeWidthMm: 0.22 });
          const mx = 0.5 * (x1 + x2);
          const my = 0.5 * (y1 + y2);
          texts.push({ x: mx, y: my + 1.8, text: row.note, heightMm: 2.2, align: 'center', bold: false, layer: 'DIM' });
        }
      }
    }

    const rowH = 5.2;
    const tableH = (2 + resolvedBendTable.rows.length) * rowH;
    const tableW = 104;
    const rect: SheetRect = bundle.bendTable.rect ?? {
      x: border.x + 4,
      y: Math.max(border.y + 4, topLeftTableCursorY - tableH),
      width: tableW,
      height: tableH,
    };
    topLeftTableCursorY = rect.y - 4;
    sa_emitTableGrid(
      rect,
      resolvedBendTable.title,
      ['TAG', 'DIR', 'ANGLE', 'RADIUS', 'DED / BA'],
      [0.14, 0.16, 0.18, 0.20, 0.32],
      resolvedBendTable.rows.map(r => [
        r.tag,
        r.direction,
        `${sa_fmtTrim(r.angleDeg, 1)}°`,
        `R${sa_fmtTrim(r.innerRadiusMm, 2)}`,
        r.bendDeductionMm !== null
          ? `Ded ${sa_fmtNum(r.bendDeductionMm, 2)} mm`
          : r.bendAllowanceMm !== null
            ? `BA ${sa_fmtNum(r.bendAllowanceMm, 2)} mm`
            : '-',
      ]),
      rects,
      lines,
      texts,
    );
  }

  // 3. Bolt-Circle (PCD) Centerlines
  const boltCircles = bundle.boltCircles ?? [];
  for (let bcIdx = 0; bcIdx < boltCircles.length; bcIdx++) {
    const bc = boltCircles[bcIdx];
    assertFiniteNumber(bc.centerX, `boltCircles[${bcIdx}].centerX`);
    assertFiniteNumber(bc.centerY, `boltCircles[${bcIdx}].centerY`);
    assertPositiveFinite(bc.pcdDiameterMm, `boltCircles[${bcIdx}].pcdDiameterMm`);
    if (bc.holeDiameterMm !== undefined) {
      assertPositiveFinite(bc.holeDiameterMm, `boltCircles[${bcIdx}].holeDiameterMm`);
    }
    if (bc.startAngleDeg !== undefined) {
      assertFiniteNumber(bc.startAngleDeg, `boltCircles[${bcIdx}].startAngleDeg`);
    }
    if (bc.holeCount !== undefined) {
      if (!Number.isInteger(bc.holeCount) || bc.holeCount < 1 || bc.holeCount > MAX_BOLT_CIRCLE_HOLES) {
        throw projectionDiagnosticError(
          'PROJECTION_INVALID_SHOP_ANNOTATION',
          `boltCircles[${bcIdx}].holeCount must be an integer in [1, ${MAX_BOLT_CIRCLE_HOLES}] (got ${bc.holeCount})`,
          `Specify an integer holeCount between 1 and ${MAX_BOLT_CIRCLE_HOLES}.`,
        );
      }
    }
    if (bc.holes !== undefined) {
      if (bc.holes.length > MAX_BOLT_CIRCLE_HOLES) {
        throw projectionDiagnosticError(
          'PROJECTION_INVALID_SHOP_ANNOTATION',
          `boltCircles[${bcIdx}].holes exceeds maximum count (${MAX_BOLT_CIRCLE_HOLES})`,
          `Limit explicit bolt-circle hole positions to at most ${MAX_BOLT_CIRCLE_HOLES}.`,
        );
      }
      for (let hIdx = 0; hIdx < bc.holes.length; hIdx++) {
        assertFinitePoint2(bc.holes[hIdx], `boltCircles[${bcIdx}].holes[${hIdx}]`);
      }
    }

    const view = sa_resolveView(layout, bc.view);
    if (!view) continue;
    const cx = sa_toSheetX(view, bc.centerX);
    const cy = sa_toSheetY(view, bc.centerY);
    const pcdR = 0.5 * bc.pcdDiameterMm * view.scale;

    // Dashed/center PCD reference circle + center cross
    circles.push({ cx, cy, r: pcdR, layer: 'CENTER', dash: 'center', strokeWidthMm: 0.18 });
    sa_emitCentermarkAt(cx, cy, Math.min(pcdR * 0.25, 4), 1.5, 0, lines);

    // Radial hole centermarks around the bolt circle
    const holeR = bc.holeDiameterMm !== undefined ? 0.5 * bc.holeDiameterMm * view.scale : Math.max(1.5, pcdR * 0.1);
    if (bc.holes && bc.holes.length > 0) {
      for (const [hxM, hyM] of bc.holes) {
        const hx = sa_toSheetX(view, hxM);
        const hy = sa_toSheetY(view, hyM);
        const angDeg = Math.atan2(hy - cy, hx - cx) / SA_DEG2RAD;
        sa_emitCentermarkAt(hx, hy, holeR, 1.8, angDeg, lines);
      }
    } else if (bc.holeCount !== undefined) {
      const startDeg = bc.startAngleDeg ?? 0;
      for (let i = 0; i < bc.holeCount; i++) {
        const angDeg = startDeg + (360 * i) / bc.holeCount;
        const rad = angDeg * SA_DEG2RAD;
        const hx = cx + pcdR * Math.cos(rad);
        const hy = cy + pcdR * Math.sin(rad);
        sa_emitCentermarkAt(hx, hy, holeR, 1.8, angDeg, lines);
      }
    }

    const defaultLabel = bc.holeCount !== undefined && bc.holeDiameterMm !== undefined
      ? `PCD Ø${sa_fmtTrim(bc.pcdDiameterMm, 2)} (${bc.holeCount}x Ø${sa_fmtTrim(bc.holeDiameterMm, 2)})`
      : `PCD Ø${sa_fmtTrim(bc.pcdDiameterMm, 2)}`;
    const label = bc.label ?? defaultLabel;
    const lx = cx + pcdR * Math.cos(45 * SA_DEG2RAD);
    const ly = cy + pcdR * Math.sin(45 * SA_DEG2RAD);
    lines.push({ x1: lx, y1: ly, x2: lx + 6, y2: ly + 6, layer: 'DIM', dash: 'solid', strokeWidthMm: 0.18 });
    lines.push({ x1: lx + 6, y1: ly + 6, x2: lx + 12, y2: ly + 6, layer: 'DIM', dash: 'solid', strokeWidthMm: 0.18 });
    texts.push({ x: lx + 12.8, y: ly + 5.2, text: label, heightMm: 2.3, align: 'left', bold: false, layer: 'DIM' });
  }

  // 4. Standalone Centermarks
  const centermarks = bundle.centermarks ?? [];
  for (let cmIdx = 0; cmIdx < centermarks.length; cmIdx++) {
    const cm = centermarks[cmIdx];
    assertFiniteNumber(cm.x, `centermarks[${cmIdx}].x`);
    assertFiniteNumber(cm.y, `centermarks[${cmIdx}].y`);
    assertPositiveFinite(cm.radiusMm, `centermarks[${cmIdx}].radiusMm`);
    if (cm.extensionMm !== undefined) {
      assertNonNegativeFinite(cm.extensionMm, `centermarks[${cmIdx}].extensionMm`);
    }
    if (cm.rotationDeg !== undefined) {
      assertFiniteNumber(cm.rotationDeg, `centermarks[${cmIdx}].rotationDeg`);
    }
    const view = sa_resolveView(layout, cm.view);
    if (!view) continue;
    const cx = sa_toSheetX(view, cm.x);
    const cy = sa_toSheetY(view, cm.y);
    sa_emitCentermarkAt(cx, cy, cm.radiusMm * view.scale, cm.extensionMm ?? 2.5, cm.rotationDeg ?? 0, lines);
  }

  // 5. Ordinate Dimensions
  const ordinateDimensions = bundle.ordinateDimensions ?? [];
  for (let ordIdx = 0; ordIdx < ordinateDimensions.length; ordIdx++) {
    const ord = ordinateDimensions[ordIdx];
    if (!VALID_ORDINATE_AXES.has(ord.axis)) {
      throw projectionDiagnosticError(
        'PROJECTION_INVALID_SHOP_ANNOTATION',
        `ordinateDimensions[${ordIdx}].axis must be 'x' or 'y' (got ${String(ord.axis)})`,
        `Use 'x' or 'y' for ordinate dimension axis.`,
      );
    }
    if (ord.datumCoord !== undefined) {
      assertFiniteNumber(ord.datumCoord, `ordinateDimensions[${ordIdx}].datumCoord`);
    }
    assertFiniteNumber(ord.baselineCoord, `ordinateDimensions[${ordIdx}].baselineCoord`);
    if (ord.witnessOffsetMm !== undefined) {
      assertNonNegativeFinite(ord.witnessOffsetMm, `ordinateDimensions[${ordIdx}].witnessOffsetMm`);
    }
    for (let eIdx = 0; eIdx < ord.entries.length; eIdx++) {
      const e = ord.entries[eIdx];
      assertFiniteNumber(e.coord, `ordinateDimensions[${ordIdx}].entries[${eIdx}].coord`);
      assertFiniteNumber(e.featureCoord, `ordinateDimensions[${ordIdx}].entries[${eIdx}].featureCoord`);
    }

    const view = sa_resolveView(layout, ord.view);
    if (!view || ord.entries.length === 0) continue;
    const datum = ord.datumCoord ?? 0;
    const ext = ord.witnessOffsetMm ?? 6;
    for (const e of ord.entries) {
      const val = e.coord - datum;
      const text = e.label ?? sa_fmtNum(val, 2);
      if (ord.axis === 'x') {
        const sx = sa_toSheetX(view, e.coord);
        const syFeat = sa_toSheetY(view, e.featureCoord);
        const syBase = sa_toSheetY(view, ord.baselineCoord);
        const dir = syBase >= syFeat ? 1 : -1;
        const syEnd = syBase + dir * ext;
        lines.push({ x1: sx, y1: syFeat, x2: sx, y2: syEnd, layer: 'DIM', dash: 'solid', strokeWidthMm: 0.18 });
        texts.push({ x: sx, y: syEnd + (dir > 0 ? 1.2 : -3.0), text, heightMm: 2.2, align: 'center', bold: Math.abs(val) < 1e-9, layer: 'DIM' });
      } else {
        const sy = sa_toSheetY(view, e.coord);
        const sxFeat = sa_toSheetX(view, e.featureCoord);
        const sxBase = sa_toSheetX(view, ord.baselineCoord);
        const dir = sxBase >= sxFeat ? 1 : -1;
        const sxEnd = sxBase + dir * ext;
        lines.push({ x1: sxFeat, y1: sy, x2: sxEnd, y2: sy, layer: 'DIM', dash: 'solid', strokeWidthMm: 0.18 });
        texts.push({
          x: sxEnd + (dir > 0 ? 1.2 : -1.2),
          y: sy - 0.8,
          text,
          heightMm: 2.2,
          align: dir > 0 ? 'left' : 'right',
          bold: Math.abs(val) < 1e-9,
          layer: 'DIM',
        });
      }
    }
  }

  // 6. Revision Clouds
  const revisionClouds = bundle.revisionClouds ?? [];
  for (let rcIdx = 0; rcIdx < revisionClouds.length; rcIdx++) {
    const rc = revisionClouds[rcIdx];
    const view = sa_resolveView(layout, rc.view);
    if (!view) {
      if (rc.arcChordMm !== undefined) {
        assertPositiveFinite(rc.arcChordMm, `revisionClouds[${rcIdx}].arcChordMm`);
      }
      if (rc.rect !== undefined) {
        assertValidSheetRect(rc.rect, `revisionClouds[${rcIdx}].rect`);
      }
      if (rc.points !== undefined) {
        for (let j = 0; j < rc.points.length; j++) {
          assertFinitePoint2(rc.points[j], `revisionClouds[${rcIdx}].points[${j}]`);
        }
      }
      continue;
    }
    sa_emitRevisionCloud(rc, rcIdx, view, arcs, lines, texts);
  }

  return {
    lines,
    circles,
    arcs,
    rects,
    texts,
    resolvedHoleTable,
    resolvedBendTable,
  };
}
