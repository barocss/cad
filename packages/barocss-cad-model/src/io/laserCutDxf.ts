// 1-Click Clean 1:1 Laser-Cut Profile DXF Export (SendCutSend / OSH Cut / LaserBoost Ready) (#3481).
//
// Emits single-part 1:1 millimetre ($INSUNITS = 4) fabrication-ready DXF files containing:
// - Closed LWPOLYLINE (with exact arc bulges) and CIRCLE outer/inner cut contours
// - Optional sheet-metal bend lines isolated on a dedicated non-cutting BEND layer
// - Strictly ZERO text, MTEXT, dimensions, borders, title blocks, hatches, or block inserts.
//
// Pure TypeScript with zero `node:*` or DOM globals; delegates DXF serialization to `@barocss/cad`'s
// deterministic `writeDxf`.

import {
  writeDxf,
  type DxfDocument,
  type DxfEntity,
  type DxfLayer,
  type DxfLinetype,
  type DxfVersion,
  type DxfWriteResult,
  type DxfXY,
} from '@barocss/cad';

export const LASER_CUT_DXF_VERSION = 'barocss-laser-cut-dxf-v1' as const;

export type LaserCutPortalPreset = 'generic' | 'sendcutsend' | 'oshcut' | 'laserboost';
export type LaserCutContourRole = 'outer' | 'inner';
export type LaserCutOriginMode = 'preserve' | 'min-corner-origin';

export interface LaserCutSegmentLine {
  readonly kind: 'line';
  readonly a: DxfXY;
  readonly b: DxfXY;
}

export interface LaserCutSegmentArc {
  readonly kind: 'arc';
  readonly center: DxfXY;
  readonly radius: number;
  /** Start angle in radians (counter-clockwise from +X). */
  readonly startAngle: number;
  /** End angle in radians (counter-clockwise from +X). */
  readonly endAngle: number;
  /** True for counter-clockwise sweep, false for clockwise sweep. Defaults to true. */
  readonly ccw?: boolean;
}

export type LaserCutSegment = LaserCutSegmentLine | LaserCutSegmentArc;

export type LaserCutContour =
  | {
      readonly kind: 'polyline';
      readonly points: readonly DxfXY[];
      /** Optional per-edge bulge (`tan(sweep / 4)`), matching `points.length`. */
      readonly bulges?: readonly number[];
      readonly role?: LaserCutContourRole;
    }
  | {
      readonly kind: 'circle';
      readonly center: DxfXY;
      readonly radius: number;
      readonly role?: LaserCutContourRole;
    }
  | {
      readonly kind: 'segments';
      readonly segments: readonly LaserCutSegment[];
      readonly role?: LaserCutContourRole;
    };

export interface LaserCutBendLine {
  readonly a: DxfXY;
  readonly b: DxfXY;
  readonly direction?: 'up' | 'down';
  readonly angleDeg?: number;
  readonly radiusMm?: number;
}

export interface LaserCutDxfOptions {
  /** Fabrication portal layer naming preset (defaults to `'generic'`). */
  readonly preset?: LaserCutPortalPreset;
  /** Override outer cut layer name. */
  readonly outerLayer?: string;
  /** Override inner cut (holes/cutouts) layer name. */
  readonly innerLayer?: string;
  /** Override non-cutting bend line layer name (defaults to `'BEND'`). */
  readonly bendLayer?: string;
  /** Translate geometry so min corner sits at (0, 0) or preserve model coordinates (default `'min-corner-origin'`). */
  readonly originMode?: LaserCutOriginMode;
  /** DXF version (`'AC1015'` writes `$INSUNITS = 4` mm; `'AC1009'` is R12 fallback). Defaults to `'AC1015'`. */
  readonly version?: DxfVersion;
  /** Endpoint snap tolerance (mm) for closing near-closed contours. Defaults to `1e-4`. */
  readonly closureToleranceMm?: number;
  /** Remove micro-segments shorter than this length (mm). Defaults to `1e-5`. */
  readonly minSegmentLengthMm?: number;
}

export interface LaserCutDxfInput {
  readonly contours: readonly LaserCutContour[];
  readonly bendLines?: readonly LaserCutBendLine[];
  readonly options?: LaserCutDxfOptions;
}

export interface LaserCutPortalChecks {
  readonly insunitsMm: boolean;
  readonly hasText: boolean;
  readonly hasDimensions: boolean;
  readonly hasTitleBlock: boolean;
  readonly hasOpenCutContours: boolean;
  readonly bendLinesIsolated: boolean;
  readonly passed: boolean;
  readonly issues: readonly string[];
}

export interface LaserCutBoundingBoxMm {
  readonly min: readonly [number, number];
  readonly max: readonly [number, number];
  readonly width: number;
  readonly height: number;
}

export interface LaserCutDxfResult {
  readonly contract: typeof LASER_CUT_DXF_VERSION;
  readonly dxf: DxfWriteResult;
  readonly units: 'mm';
  readonly insunits: 4;
  readonly scale: 1;
  readonly preset: LaserCutPortalPreset;
  readonly layers: {
    readonly outer: string;
    readonly inner: string;
    readonly bend?: string;
  };
  readonly outerContourCount: number;
  readonly innerContourCount: number;
  readonly bendLineCount: number;
  readonly boundingBoxMm: LaserCutBoundingBoxMm;
  readonly portalChecks: LaserCutPortalChecks;
}

interface LcdResolvedPreset {
  readonly outerLayer: string;
  readonly innerLayer: string;
  readonly bendLayer: string;
  readonly outerColor: number;
  readonly innerColor: number;
  readonly bendColor: number;
}

interface LcdNormalizedPoly {
  readonly kind: 'polyline';
  readonly points: DxfXY[];
  readonly bulges: number[];
  readonly role?: LaserCutContourRole;
  readonly areaAbs: number;
  readonly bbox: [number, number, number, number];
}

interface LcdNormalizedCircle {
  readonly kind: 'circle';
  readonly center: DxfXY;
  readonly radius: number;
  readonly role?: LaserCutContourRole;
  readonly areaAbs: number;
  readonly bbox: [number, number, number, number];
}

type LcdNormalizedContour = LcdNormalizedPoly | LcdNormalizedCircle;

const LCD_TAU = 2 * Math.PI;
const LCD_BEND_LINETYPE: DxfLinetype = {
  name: 'BC_BEND',
  description: 'Bend line __ __ __ (6, 3)',
  pattern: [6, -3],
};

const LCD_FORBIDDEN_ENTITY_TYPES = new Set([
  'TEXT',
  'MTEXT',
  'DIMENSION',
  'HATCH',
  'INSERT',
  'SOLID',
  'ATTDEF',
  'ATTRIB',
  'LEADER',
  'MLEADER',
]);

const LCD_FORBIDDEN_LAYER_NAMES = new Set([
  'FRAME',
  'BORDER',
  'TITLE_BLOCK',
  'TITLEBLOCK',
  'TEXT',
  'DIMENSIONS',
  'DIM',
  'NOTES',
  'HATCH',
]);

// ---- Top-Level Pure Helpers (Zero Nested Named Block Closures) ----------------------------------------

function lcd_presetConfig(preset: LaserCutPortalPreset): LcdResolvedPreset {
  switch (preset) {
    case 'sendcutsend':
      return { outerLayer: 'CUT', innerLayer: 'CUT', bendLayer: 'BEND', outerColor: 7, innerColor: 7, bendColor: 4 };
    case 'oshcut':
      return { outerLayer: 'CUT_OUTER', innerLayer: 'CUT_INNER', bendLayer: 'BEND', outerColor: 7, innerColor: 3, bendColor: 5 };
    case 'laserboost':
      return { outerLayer: 'OUTER_CONTOUR', innerLayer: 'INNER_CONTOUR', bendLayer: 'BEND', outerColor: 7, innerColor: 2, bendColor: 4 };
    case 'generic':
    default:
      return { outerLayer: 'CUT_OUTER', innerLayer: 'CUT_INNER', bendLayer: 'BEND', outerColor: 7, innerColor: 3, bendColor: 4 };
  }
}

function lcd_dist(a: DxfXY, b: DxfXY): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function lcd_isFinitePt(p: DxfXY): boolean {
  return Number.isFinite(p[0]) && Number.isFinite(p[1]);
}

function lcd_signedPolygonArea(pts: readonly DxfXY[]): number {
  let sum = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * sum;
}

function lcd_pointInPolygon(pt: DxfXY, poly: readonly DxfXY[]): boolean {
  let inside = false;
  const px = pt[0];
  const py = pt[1];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect = (yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function lcd_sampleArcEdge(a: DxfXY, b: DxfXY, bulge: number, out: DxfXY[]): void {
  if (!Number.isFinite(bulge) || Math.abs(bulge) < 1e-9) {
    out.push(a);
    return;
  }
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-9) return;
  const theta = 4 * Math.atan(bulge);
  const half = theta * 0.5;
  const sinHalf = Math.sin(half);
  if (Math.abs(sinHalf) < 1e-12) {
    out.push(a);
    return;
  }
  const radius = Math.abs(chord / (2 * sinHalf));
  const cotHalf = Math.cos(half) / sinHalf;
  const cx = 0.5 * (a[0] + b[0]) - 0.5 * dy * cotHalf;
  const cy = 0.5 * (a[1] + b[1]) + 0.5 * dx * cotHalf;
  const startAng = Math.atan2(a[1] - cy, a[0] - cx);
  const steps = Math.max(4, Math.min(64, Math.ceil(Math.abs(theta) / (Math.PI / 16))));
  for (let s = 0; s < steps; s++) {
    const ang = startAng + (theta * s) / steps;
    out.push([cx + radius * Math.cos(ang), cy + radius * Math.sin(ang)]);
  }
}

function lcd_polySampleRing(pts: readonly DxfXY[], bulges: readonly number[]): DxfXY[] {
  const ring: DxfXY[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    lcd_sampleArcEdge(a, b, bulges[i] ?? 0, ring);
  }
  return ring;
}

function lcd_bboxOfPoints(pts: readonly DxfXY[]): [number, number, number, number] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
  }
  return [minX, minY, maxX, maxY];
}

function lcd_reversePoly(points: readonly DxfXY[], bulges: readonly number[]): { points: DxfXY[]; bulges: number[] } {
  const n = points.length;
  const revPts: DxfXY[] = [];
  const revBulges: number[] = [];
  for (let i = 0; i < n; i++) {
    const idx = (n - i) % n;
    const prevIdx = (idx - 1 + n) % n;
    revPts.push(points[idx]);
    revBulges.push(-(bulges[prevIdx] ?? 0));
  }
  return { points: revPts, bulges: revBulges };
}

function lcd_arcEndpoints(seg: LaserCutSegmentArc): { start: DxfXY; end: DxfXY; bulge: number; fullCircle: boolean } {
  if (!Number.isFinite(seg.startAngle) || !Number.isFinite(seg.endAngle)) {
    throw new RangeError('Invalid laser-cut arc contour (non-finite startAngle/endAngle).');
  }
  const ccw = seg.ccw !== false;
  let sweep = ccw ? seg.endAngle - seg.startAngle : seg.startAngle - seg.endAngle;
  if (sweep < 0 || sweep > LCD_TAU + 1e-9) {
    const raw = sweep;
    sweep = ((sweep % LCD_TAU) + LCD_TAU) % LCD_TAU;
    if (raw > LCD_TAU + 1e-9 && sweep <= 1e-9) sweep = LCD_TAU;
  }
  const fullCircle = sweep >= LCD_TAU - 1e-7;
  const start: DxfXY = [
    seg.center[0] + seg.radius * Math.cos(seg.startAngle),
    seg.center[1] + seg.radius * Math.sin(seg.startAngle),
  ];
  const end: DxfXY = [
    seg.center[0] + seg.radius * Math.cos(seg.endAngle),
    seg.center[1] + seg.radius * Math.sin(seg.endAngle),
  ];
  const signedSweep = ccw ? sweep : -sweep;
  const bulge = fullCircle ? 0 : Math.tan(signedSweep * 0.25);
  return { start, end, bulge, fullCircle };
}

function lcd_normalizeContour(
  contour: LaserCutContour,
  closureTol: number,
  minSegLen: number,
): LcdNormalizedContour {
  if (contour.kind === 'circle') {
    if (!lcd_isFinitePt(contour.center) || !Number.isFinite(contour.radius) || contour.radius <= minSegLen) {
      throw new Error(`Invalid laser-cut circle contour (radius=${String(contour.radius)}).`);
    }
    const r = contour.radius;
    return {
      kind: 'circle',
      center: [contour.center[0], contour.center[1]],
      radius: r,
      role: contour.role,
      areaAbs: Math.PI * r * r,
      bbox: [contour.center[0] - r, contour.center[1] - r, contour.center[0] + r, contour.center[1] + r],
    };
  }

  let rawPoints: DxfXY[] = [];
  let rawBulges: number[] = [];

  if (contour.kind === 'polyline') {
    for (let i = 0; i < contour.points.length; i++) {
      const p = contour.points[i];
      if (!lcd_isFinitePt(p)) throw new Error('Laser-cut polyline contour contains non-finite coordinates.');
      rawPoints.push([p[0], p[1]]);
      rawBulges.push(contour.bulges?.[i] ?? 0);
    }
    if (rawPoints.length >= 2 && lcd_dist(rawPoints[0], rawPoints[rawPoints.length - 1]) <= closureTol) {
      rawPoints.pop();
      rawBulges.pop();
    }
  } else {
    if (contour.segments.length === 0) {
      throw new Error('Laser-cut segment contour is empty.');
    }
    if (contour.segments.length === 1 && contour.segments[0].kind === 'arc') {
      const single = contour.segments[0];
      const info = lcd_arcEndpoints(single);
      if (info.fullCircle) {
        return {
          kind: 'circle',
          center: [single.center[0], single.center[1]],
          radius: single.radius,
          role: contour.role,
          areaAbs: Math.PI * single.radius * single.radius,
          bbox: [
            single.center[0] - single.radius,
            single.center[1] - single.radius,
            single.center[0] + single.radius,
            single.center[1] + single.radius,
          ],
        };
      }
    }
    let lastEnd: DxfXY | null = null;
    for (let i = 0; i < contour.segments.length; i++) {
      const seg = contour.segments[i];
      if (seg.kind === 'line') {
        if (!lcd_isFinitePt(seg.a) || !lcd_isFinitePt(seg.b)) {
          throw new Error('Laser-cut line segment contains non-finite coordinates.');
        }
        if (lcd_dist(seg.a, seg.b) <= minSegLen) continue;
        if (lastEnd && lcd_dist(lastEnd, seg.a) > closureTol) {
          throw new Error(
            `Open laser-cut contour detected: gap of ${lcd_dist(lastEnd, seg.a).toFixed(4)} mm exceeds closure tolerance ${closureTol} mm.`,
          );
        }
        rawPoints.push([seg.a[0], seg.a[1]]);
        rawBulges.push(0);
        lastEnd = seg.b;
      } else {
        if (!lcd_isFinitePt(seg.center) || !Number.isFinite(seg.radius) || seg.radius <= minSegLen) {
          throw new Error('Laser-cut arc segment has invalid center or radius.');
        }
        const info = lcd_arcEndpoints(seg);
        if (lastEnd && lcd_dist(lastEnd, info.start) > closureTol) {
          throw new Error(
            `Open laser-cut contour detected at arc: gap of ${lcd_dist(lastEnd, info.start).toFixed(4)} mm exceeds closure tolerance ${closureTol} mm.`,
          );
        }
        rawPoints.push(info.start);
        rawBulges.push(info.bulge);
        lastEnd = info.end;
      }
    }
    if (!lastEnd || rawPoints.length < 2) {
      throw new Error('Laser-cut segment contour does not form a closed loop.');
    }
    const closingGap = lcd_dist(lastEnd, rawPoints[0]);
    if (closingGap > closureTol) {
      throw new Error(
        `Open laser-cut contour detected: end-to-start gap of ${closingGap.toFixed(4)} mm exceeds closure tolerance ${closureTol} mm.`,
      );
    }
  }

  // Drop degenerate zero-length consecutive edges while preserving arc bulges.
  const pts: DxfXY[] = [];
  const bulges: number[] = [];
  for (let i = 0; i < rawPoints.length; i++) {
    const a = rawPoints[i];
    const b = rawPoints[(i + 1) % rawPoints.length];
    const bulge = rawBulges[i] ?? 0;
    if (Math.abs(bulge) < 1e-9 && lcd_dist(a, b) <= minSegLen) continue;
    pts.push(a);
    bulges.push(bulge);
  }

  if (pts.length < 2) {
    throw new Error('Laser-cut polyline contour must have at least 2 non-degenerate edges to close.');
  }

  const ring = lcd_polySampleRing(pts, bulges);
  const areaAbs = Math.abs(lcd_signedPolygonArea(ring));
  if (areaAbs <= 1e-9) {
    throw new Error('Laser-cut contour has zero enclosed area.');
  }
  return {
    kind: 'polyline',
    points: pts,
    bulges,
    role: contour.role,
    areaAbs,
    bbox: lcd_bboxOfPoints(ring),
  };
}

function lcd_contourRepresentativePoint(c: LcdNormalizedContour): DxfXY {
  if (c.kind === 'circle') return [c.center[0] + c.radius, c.center[1]];
  return c.points[0];
}

function lcd_contourContainsPoint(c: LcdNormalizedContour, pt: DxfXY): boolean {
  if (pt[0] < c.bbox[0] - 1e-6 || pt[0] > c.bbox[2] + 1e-6 || pt[1] < c.bbox[1] - 1e-6 || pt[1] > c.bbox[3] + 1e-6) {
    return false;
  }
  if (c.kind === 'circle') {
    return lcd_dist(c.center, pt) < c.radius - 1e-6;
  }
  const ring = lcd_polySampleRing(c.points, c.bulges);
  return lcd_pointInPolygon(pt, ring);
}

function lcd_classifyContourRoles(contours: readonly LcdNormalizedContour[]): LaserCutContourRole[] {
  const roles: LaserCutContourRole[] = [];
  for (let i = 0; i < contours.length; i++) {
    const explicit = contours[i].role;
    if (explicit) {
      roles.push(explicit);
      continue;
    }
    const probe = lcd_contourRepresentativePoint(contours[i]);
    let nestingDepth = 0;
    for (let j = 0; j < contours.length; j++) {
      if (i === j) continue;
      if (contours[j].areaAbs <= contours[i].areaAbs + 1e-6) continue;
      if (lcd_contourContainsPoint(contours[j], probe)) nestingDepth += 1;
    }
    roles.push(nestingDepth % 2 === 0 ? 'outer' : 'inner');
  }
  return roles;
}

function lcd_translatePt(p: DxfXY, dx: number, dy: number): DxfXY {
  return [p[0] - dx, p[1] - dy];
}

function lcd_parseDxfPairs(text: string): Array<{ code: number; value: string }> {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const pairs: Array<{ code: number; value: string }> = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i].trim());
    if (!Number.isInteger(code)) continue;
    pairs.push({ code, value: lines[i + 1].trim() });
  }
  return pairs;
}

// ---- Public APIs (#3481) ------------------------------------------------------------------------------

/**
 * Validates any ASCII DXF text against laser-cutting fabrication portal requirements
 * (SendCutSend / OSH Cut / LaserBoost):
 * - 1:1 mm units (`$INSUNITS = 4` in AC1015)
 * - Zero TEXT, MTEXT, DIMENSION, HATCH, INSERT, or SOLID entities
 * - Zero title-block / border / frame layers
 * - Every LWPOLYLINE on cut layers is explicitly closed (`70` bit 1 set)
 * - Non-cutting bend lines remain isolated on their own `BEND` layer.
 */
export function validateLaserCutDxf(
  dxfText: string,
  bendLayerName = 'BEND',
): LaserCutPortalChecks {
  const pairs = lcd_parseDxfPairs(dxfText);
  let insunitsMm = false;
  let hasText = false;
  let hasDimensions = false;
  let hasTitleBlock = false;
  let hasOpenCutContours = false;
  let bendLinesIsolated = true;
  const issues: string[] = [];

  let section = '';
  let inEntities = false;
  let curEntity = '';
  let curLayer = '0';
  let curPolyFlag = 0;

  for (let i = 0; i < pairs.length; i++) {
    const { code, value } = pairs[i];
    if (code === 0 && value === 'SECTION') {
      section = pairs[i + 1]?.value ?? '';
      inEntities = section === 'ENTITIES';
      continue;
    }
    if (code === 0 && value === 'ENDSEC') {
      if (inEntities && curEntity === 'LWPOLYLINE' && curLayer !== bendLayerName && (curPolyFlag & 1) === 0) {
        hasOpenCutContours = true;
        issues.push(`Open LWPOLYLINE detected on cutting layer "${curLayer}".`);
      }
      section = '';
      inEntities = false;
      curEntity = '';
      continue;
    }

    if (section === 'HEADER' && code === 9 && value === '$INSUNITS') {
      const next = pairs[i + 1];
      if (next && next.code === 70 && next.value === '4') insunitsMm = true;
    }

    if (section === 'TABLES' && code === 2 && LCD_FORBIDDEN_LAYER_NAMES.has(value.toUpperCase())) {
      hasTitleBlock = true;
      issues.push(`Forbidden drawing/border layer "${value}" found in DXF tables.`);
    }

    if (inEntities) {
      if (code === 0) {
        if (curEntity === 'LWPOLYLINE' && curLayer !== bendLayerName && (curPolyFlag & 1) === 0) {
          hasOpenCutContours = true;
          issues.push(`Open LWPOLYLINE detected on cutting layer "${curLayer}".`);
        }
        curEntity = value.toUpperCase();
        curLayer = '0';
        curPolyFlag = 0;
        if (curEntity === 'TEXT' || curEntity === 'MTEXT') {
          hasText = true;
          issues.push(`Forbidden text entity "${curEntity}" found in laser-cut DXF.`);
        } else if (curEntity === 'DIMENSION') {
          hasDimensions = true;
          issues.push('Forbidden DIMENSION entity found in laser-cut DXF.');
        } else if (LCD_FORBIDDEN_ENTITY_TYPES.has(curEntity)) {
          hasTitleBlock = true;
          issues.push(`Forbidden non-cutting entity "${curEntity}" found in laser-cut DXF.`);
        }
      } else if (code === 8) {
        curLayer = value;
        if (LCD_FORBIDDEN_LAYER_NAMES.has(value.toUpperCase())) {
          hasTitleBlock = true;
          issues.push(`Entity placed on forbidden drawing layer "${value}".`);
        }
        if (curEntity === 'LINE' && curLayer !== bendLayerName) {
          // Loose LINE entities on cutting layers indicate unclosed segments or leaked bend lines.
          hasOpenCutContours = true;
          bendLinesIsolated = false;
          issues.push(`Loose LINE entity on cutting layer "${curLayer}" (bend lines must stay on "${bendLayerName}").`);
        }
      } else if (code === 70 && curEntity === 'LWPOLYLINE') {
        curPolyFlag = Number(value) || 0;
      }
    }
  }

  if (!insunitsMm && dxfText.includes('AC1015')) {
    issues.push('Missing $INSUNITS = 4 (millimetres) in AC1015 header.');
  }

  const passed =
    (insunitsMm || !dxfText.includes('AC1015')) &&
    !hasText &&
    !hasDimensions &&
    !hasTitleBlock &&
    !hasOpenCutContours &&
    bendLinesIsolated;

  return {
    insunitsMm,
    hasText,
    hasDimensions,
    hasTitleBlock,
    hasOpenCutContours,
    bendLinesIsolated,
    passed,
    issues,
  };
}

/**
 * 1-click clean 1:1 millimetre laser-cut profile DXF exporter (#3481).
 *
 * Produces a fabrication-portal-ready DXF (SendCutSend / OSH Cut / LaserBoost):
 * - Strictly 1:1 mm (`$INSUNITS = 4` in AC1015).
 * - Closed `LWPOLYLINE` (with exact arc bulges) and `CIRCLE` entities for outer & inner cut contours,
 *   normalized to CCW outer / CW inner winding.
 * - Optional sheet-metal bend lines isolated on a dedicated non-cutting `BEND` layer (`LINE` entities
 *   with `BC_BEND` dashed linetype).
 * - Strictly ZERO text, borders, title blocks, hatches, or dimensions.
 */
export function exportLaserCutDxf(input: LaserCutDxfInput): LaserCutDxfResult {
  if (!input.contours || input.contours.length === 0) {
    throw new Error('exportLaserCutDxf requires at least one closed cutting contour.');
  }

  const opts = input.options ?? {};
  const preset: LaserCutPortalPreset = opts.preset ?? 'generic';
  const presetCfg = lcd_presetConfig(preset);
  const outerLayer = opts.outerLayer ?? presetCfg.outerLayer;
  const innerLayer = opts.innerLayer ?? presetCfg.innerLayer;
  const bendLayer = opts.bendLayer ?? presetCfg.bendLayer;
  const originMode: LaserCutOriginMode = opts.originMode ?? 'min-corner-origin';
  const version: DxfVersion = opts.version ?? 'AC1015';
  const closureTol = opts.closureToleranceMm ?? 1e-4;
  const minSegLen = opts.minSegmentLengthMm ?? 1e-5;

  const normalized: LcdNormalizedContour[] = [];
  for (let i = 0; i < input.contours.length; i++) {
    normalized.push(lcd_normalizeContour(input.contours[i], closureTol, minSegLen));
  }

  const roles = lcd_classifyContourRoles(normalized);

  // Compute global bounding box across all contours.
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < normalized.length; i++) {
    const b = normalized[i].bbox;
    if (b[0] < minX) minX = b[0];
    if (b[1] < minY) minY = b[1];
    if (b[2] > maxX) maxX = b[2];
    if (b[3] > maxY) maxY = b[3];
  }

  const bendLines = input.bendLines ?? [];
  const validBends: LaserCutBendLine[] = [];
  for (let i = 0; i < bendLines.length; i++) {
    const bl = bendLines[i];
    if (!lcd_isFinitePt(bl.a) || !lcd_isFinitePt(bl.b)) {
      throw new Error('Laser-cut bend line contains non-finite coordinates.');
    }
    if (lcd_dist(bl.a, bl.b) <= minSegLen) continue;
    validBends.push(bl);
  }

  const shiftX = originMode === 'min-corner-origin' ? minX : 0;
  const shiftY = originMode === 'min-corner-origin' ? minY : 0;

  const entities: DxfEntity[] = [];
  let outerContourCount = 0;
  let innerContourCount = 0;

  for (let i = 0; i < normalized.length; i++) {
    const c = normalized[i];
    const role = roles[i];
    const layer = role === 'outer' ? outerLayer : innerLayer;
    if (role === 'outer') outerContourCount += 1;
    else innerContourCount += 1;

    if (c.kind === 'circle') {
      entities.push({
        type: 'circle',
        center: lcd_translatePt(c.center, shiftX, shiftY),
        radius: c.radius,
        layer,
      });
    } else {
      // Normalize winding: CCW for outer contour, CW for inner cutouts/holes.
      const ring = lcd_polySampleRing(c.points, c.bulges);
      const signedArea = lcd_signedPolygonArea(ring);
      const wantsCcw = role === 'outer';
      const isCcw = signedArea >= 0;
      const oriented = wantsCcw === isCcw ? { points: c.points, bulges: c.bulges } : lcd_reversePoly(c.points, c.bulges);
      const translatedPts: DxfXY[] = [];
      let hasBulge = false;
      for (let k = 0; k < oriented.points.length; k++) {
        translatedPts.push(lcd_translatePt(oriented.points[k], shiftX, shiftY));
        if (Math.abs(oriented.bulges[k] ?? 0) > 1e-9) hasBulge = true;
      }
      entities.push({
        type: 'lwpolyline',
        points: translatedPts,
        ...(hasBulge ? { bulges: oriented.bulges } : {}),
        closed: true,
        layer,
      });
    }
  }

  for (let i = 0; i < validBends.length; i++) {
    const bl = validBends[i];
    entities.push({
      type: 'line',
      a: lcd_translatePt(bl.a, shiftX, shiftY),
      b: lcd_translatePt(bl.b, shiftX, shiftY),
      layer: bendLayer,
      linetype: LCD_BEND_LINETYPE.name,
    });
  }

  const layers: DxfLayer[] = [{ name: outerLayer, color: presetCfg.outerColor, lineweight: 25 }];
  if (innerLayer !== outerLayer) {
    layers.push({ name: innerLayer, color: presetCfg.innerColor, lineweight: 25 });
  }
  const linetypes: DxfLinetype[] = [];
  if (validBends.length > 0) {
    layers.push({ name: bendLayer, color: presetCfg.bendColor, linetype: LCD_BEND_LINETYPE.name, lineweight: 18 });
    linetypes.push(LCD_BEND_LINETYPE);
  }

  const doc: DxfDocument = {
    units: 'mm',
    layers,
    ...(linetypes.length > 0 ? { linetypes } : {}),
    entities,
  };

  const dxf = writeDxf(doc, { version });
  const portalChecks = validateLaserCutDxf(dxf.text, bendLayer);

  const outMin: [number, number] = [minX - shiftX, minY - shiftY];
  const outMax: [number, number] = [maxX - shiftX, maxY - shiftY];

  return {
    contract: LASER_CUT_DXF_VERSION,
    dxf,
    units: 'mm',
    insunits: 4,
    scale: 1,
    preset,
    layers: {
      outer: outerLayer,
      inner: innerLayer,
      ...(validBends.length > 0 ? { bend: bendLayer } : {}),
    },
    outerContourCount,
    innerContourCount,
    bendLineCount: validBends.length,
    boundingBoxMm: {
      min: outMin,
      max: outMax,
      width: maxX - minX,
      height: maxY - minY,
    },
    portalChecks,
  };
}
