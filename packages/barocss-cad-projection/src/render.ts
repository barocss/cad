import type { BrepProjection, ProjectedCurve, ProjectedEdge } from '@barocss/cad';
import { isBreakLineEdge } from './break-view.js';
import { explodeTrailLineStyle, isExplodeTrailEdge, isPhantomOverlayEdge } from './overlay.js';
import { compactCoord, compactDecimalsForScale, compactFillPolygons } from './compact-fills.js';
import { curvePoints, validateCurve } from './curves.js';
import {
  createDetailView,
  detailRegionBounds,
  formatDetailScaleLabel,
  isRectDetailRegion,
  validateDetailRegion,
  type DetailRegion,
} from './detail.js';
import { faceGuideStrokes, type FaceGuideStyle } from './face-guide-strokes.js';
import { checkedProjectedFills } from './fill-selection.js';
import type { ProjectedFill } from './fill-visibility.js';
import { encodePng } from './png.js';
import type { ProjectionDocument } from './project.js';
import { compileSectionViewCallouts, type CompiledSectionCallouts } from './section-views.js';
import { rasterFillMeshes, rasterFillPolygons, rasterSegment, type ProjectedRasterFillMesh } from './raster.js';
import { compileShopAnnotations, type CompiledShopAnnotations } from './shop-annotations.js';
import {
  computeSheetLayout,
  convertLengthFromMm,
  DEFAULT_FRACTIONAL_INCH_DENOMINATOR,
  detectAutoCenterlines,
  formatBomRowCells,
  formatDimensionLength,
  formatDisplayLength,
  formatDisplayMass,
  generateSectionHatchSegments,
  layoutDrawingBalloons,
  partitionTitleBlockCustomFields,
  projectionSymbolGeometry,
  resolveDimensionTextHeightMm,
  resolveFractionalInchDenominator,
  resolveLinearDrawingDimension,
  resolveSheetInput,
  transformViewPoint,
  wrapDrawingNoteLines,
  type DrawingBalloon,
  type DrawingBomRow,
  type DrawingCenterline,
  type DrawingDetailView,
  type DrawingDimension,
  type DrawingDimensionFormat,
  type DrawingDisplayUnit,
  type DrawingNote,
  type DrawingPmiAnnotation,
  type DrawingSectionHatch,
  type DrawingSheetInput,
  type FractionalInchDenominator,
  type ResolvedDrawingBalloon,
  type SheetLayoutOptions,
  type SheetViewPlacement,
} from './sheet-layout.js';

export interface DetailRenderSpec {
  id: string;
  /** Parent view id in `doc.views` (defaults to the first view in `doc.views`). */
  parentId?: string;
  region: DetailRegion;
  /** Enlargement factor relative to the parent view (default: 2 -> "2:1"). */
  scale?: number;
  /** Override caption (default: `DETAIL <id> (<scale>:1)`). */
  label?: string;
}

export interface RenderOptions {
  /** Default: 500 × 500 for one view, 1000 × 1000 for four views (2 × 2), 1500 × 1000 for six views (3 × 2). */
  width?: number;
  height?: number;
  padding?: number;
  /** Include dashed hidden edges. Default: false. Projection data always retains them. */
  hiddenLines?: boolean;
  /** Sparse shape hints by default; continuous displays all visible face-guide data. */
  faceGuideStyle?: FaceGuideStyle;
  /** Merge shared interior edges of same-color fill polygons and compact SVG coordinates to sub-pixel precision. Default: false. */
  compactFills?: boolean;
  /** Emit semantic `data-item`, `data-face`, `data-edge-kind`, and `data-visible` attributes on SVG edges and fills. Default: false. */
  semanticMetadata?: boolean;
  /** Draw thin gray separator borders between cells on multi-view sheets (SVG & PNG). Default: false. */
  frameCells?: boolean;
  /** Draw view title captions (e.g. FRONT, BACK, TOP, BOTTOM, RIGHT, LEFT) in each SVG cell. Default: false. */
  viewLabels?: boolean;
  /** Optional magnified detail views placed alongside the parent view(s). SVG only. */
  details?: readonly DetailRenderSpec[];
  /** Optional engineering dimensions overlaid on SVG views. */
  dimensions?: readonly DrawingDimension[];
  /** Optional ISO 128 section hatches overlaid on SVG views (respecting inner holes). */
  sectionHatches?: readonly DrawingSectionHatch[];
  /** Optional assembly Parts List / BOM rows rendered in an ISO/ANSI table. */
  bom?: readonly DrawingBomRow[];
  /** Optional circular assembly balloon callouts linked to BOM item numbers. */
  balloons?: readonly DrawingBalloon[];
  /** Default dimension text height in mm (clamped `[1, 50]`, default `3.5`). SVG scales 1 mm ≈ 3.4 px. */
  dimensionTextHeightMm?: number;
  /** Display unit for SVG dimension labels (`'mm'` default, or `'in'`). */
  displayUnit?: DrawingDisplayUnit;
  /** Default dimension format (`'decimal'` default, or `'fractional-inch'` e.g. `3/8"`, `1-1/16"`). */
  dimensionFormat?: DrawingDimensionFormat;
  /** Default fractional-inch denominator (`16 | 32 | 64`, default `16`). */
  fractionalDenominator?: FractionalInchDenominator;
}

export interface DrawingSheetSvgOptions extends SheetLayoutOptions {
  /** Include dashed hidden edges. Default: `true`. */
  readonly hiddenLines?: boolean;
  /** Render vector face fills beneath edges when present. Default: `true`. */
  readonly fills?: boolean;
  /** Automatically emit crosshair centerlines for circular holes/bosses. Default: `true`. */
  readonly autoCenterlines?: boolean;
  /** Sparse shape hints by default; `'continuous'` displays all face-guide curves. */
  readonly faceGuideStyle?: FaceGuideStyle;
  /** Pixels per sheet mm in SVG output (default: `4`, so A3 420×297 mm renders at 1680×1188 px). */
  readonly pixelsPerMm?: number;
  readonly dimensions?: readonly DrawingDimension[];
  readonly centerlines?: readonly DrawingCenterline[];
  readonly sectionHatches?: readonly DrawingSectionHatch[];
  readonly bom?: readonly DrawingBomRow[];
  readonly balloons?: readonly DrawingBalloon[];
  readonly details?: readonly DrawingDetailView[];
  readonly pmi?: readonly DrawingPmiAnnotation[];
  readonly notes?: readonly DrawingNote[];
}

const DEFAULT_VIEW_LABELS: Readonly<Record<string, string>> = {
  front: 'FRONT',
  back: 'BACK',
  top: 'TOP',
  bottom: 'BOTTOM',
  right: 'RIGHT',
  left: 'LEFT',
  iso: 'ISOMETRIC',
  dimetric: 'DIMETRIC',
  trimetric: 'TRIMETRIC',
};

interface Cell {
  id: string;
  projection: BrepProjection;
  fills?: readonly ProjectedFill[];
  rasterFills?: readonly ProjectedRasterFillMesh[];
  x: number;
  y: number;
  w: number;
  h: number;
  scale: number;
  ox: number;
  oy: number;
}

function expandBoundsForDimensions(
  min: readonly [number, number],
  max: readonly [number, number],
  viewId: string,
  dimensions: readonly DrawingDimension[] | undefined,
  sheetTextHeightMm: number,
): { min: [number, number]; max: [number, number] } {
  let minX = min[0];
  let minY = min[1];
  let maxX = max[0];
  let maxY = max[1];
  if (!dimensions || dimensions.length === 0) return { min: [minX, minY], max: [maxX, maxY] };
  const include = (x: number, y: number, pad: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x - pad < minX) minX = x - pad;
    if (x + pad > maxX) maxX = x + pad;
    if (y - pad < minY) minY = y - pad;
    if (y + pad > maxY) maxY = y + pad;
  };
  for (const dim of dimensions) {
    if (dim.viewId !== undefined && dim.viewId !== viewId) continue;
    const textHeightMm = resolveDimensionTextHeightMm(dim.textHeightMm, sheetTextHeightMm);
    const pad = Math.max(3, textHeightMm * 1.45);
    if (dim.kind === 'diameter' || dim.kind === 'radius') {
      const angle = ((dim.angleDeg ?? 45) * Math.PI) / 180;
      const leaderLen = Math.max(10, dim.radius * 0.7);
      const tx = dim.center[0] + (dim.radius + leaderLen) * Math.cos(angle);
      const ty = dim.center[1] + (dim.radius + leaderLen) * Math.sin(angle);
      include(tx, ty, pad);
      continue;
    }
    const resolved = resolveLinearDrawingDimension(dim);
    if (!resolved) continue;
    const { p1, p2, axis, offset } = resolved;
    if (axis === 'horizontal') {
      const baseY = offset >= 0 ? Math.max(p1[1], p2[1]) : Math.min(p1[1], p2[1]);
      const yLine = baseY + offset;
      include(p1[0], yLine, pad);
      include(p2[0], yLine, pad);
    } else if (axis === 'vertical') {
      const baseX = offset >= 0 ? Math.max(p1[0], p2[0]) : Math.min(p1[0], p2[0]);
      const xLine = baseX + offset;
      include(xLine, p1[1], pad);
      include(xLine, p2[1], pad);
    } else {
      const dx = p2[0] - p1[0];
      const dy = p2[1] - p1[1];
      const len = Math.hypot(dx, dy);
      if (len > 1e-9) {
        const nx = -dy / len;
        const ny = dx / len;
        include(p1[0] + nx * offset, p1[1] + ny * offset, pad);
        include(p2[0] + nx * offset, p2[1] + ny * offset, pad);
      }
    }
  }
  return { min: [minX, minY], max: [maxX, maxY] };
}

function layout(
  doc: ProjectionDocument,
  options: RenderOptions,
  checkFills?: (fills: readonly ProjectedFill[]) => readonly ProjectedFill[],
) {
  if (!doc.views.length || doc.views.length > 6) throw new Error('Render one to six projections.');
  const cols = doc.views.length === 1 ? 1 : doc.views.length <= 4 ? 2 : 3, rows = Math.ceil(doc.views.length / cols);
  const width = options.width ?? cols * 500, height = options.height ?? rows * 500, padding = options.padding ?? 28;
  if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 8192) || width * height > 32000000) throw new Error('Image dimensions must be positive integers, at most 8192 per side and 32 million pixels.');
  const cw = width / cols, ch = height / rows;
  if (!Number.isFinite(padding) || padding < 0 || padding * 2 >= Math.min(cw, ch)) throw new Error('Padding must leave a positive drawing area in each cell.');
  const sheetTextHeightMm = resolveDimensionTextHeightMm(options.dimensionTextHeightMm);
  const cells: Cell[] = doc.views.map(({ id, projection, fills, rasterFills }, i) => {
    const rawMin = projection.min;
    const rawMax = projection.max;
    if (![...rawMin, ...rawMax].every(Number.isFinite) || rawMax.some((n, k) => n < rawMin[k])) throw new Error('The projection has invalid bounds.');
    const { min, max } = expandBoundsForDimensions(rawMin, rawMax, id, options.dimensions, sheetTextHeightMm);
    const dx = max[0] - min[0], dy = max[1] - min[1], scale = Math.min((cw - 2 * padding) / Math.max(1e-9, dx), (ch - 2 * padding) / Math.max(1e-9, dy));
    const x = (i % cols) * cw, y = Math.floor(i / cols) * ch;
    return {
      id,
      projection,
      ...(fills === undefined ? {} : { fills: checkFills ? checkFills(fills) : fills }),
      ...(rasterFills === undefined ? {} : { rasterFills }),
      x,
      y,
      w: cw,
      h: ch,
      scale,
      ox: x + (cw - dx * scale) / 2 - min[0] * scale,
      oy: y + (ch + dy * scale) / 2 + min[1] * scale,
    };
  });
  return { width, height, cols, cells };
}

const xml = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
const pair = (p: readonly number[]) => `${p[0]} ${p[1]}`;

/** Exact local SVG geometry for lines and affine circular arcs; polylines retain their samples. */
export function curveSvg(curve: ProjectedCurve): string {
  validateCurve(curve);
  if (curve.kind === 'line') return `<path${curve.a[0] === curve.b[0] && curve.a[1] === curve.b[1] ? ' stroke-linecap="round"' : ''} d="M ${pair(curve.a)} L ${pair(curve.b)}"/>`;
  if (curve.kind === 'polyline') {
    if (!curve.points.length) return '';
    const collapsed = curve.points.every(point => point[0] === curve.points[0][0] && point[1] === curve.points[0][1]);
    return `<path${collapsed ? ' stroke-linecap="round"' : ''} d="M ${curve.points.map(pair).join(' L ')}"/>`;
  }
  const { center: c, u, v, t0, t1 } = curve, sweep = t1 - t0;
  if (![...c, ...u, ...v, t0, t1].every(Number.isFinite)) throw new Error('An arc has non-finite geometry.');
  if (sweep === 0) return '';
  const n = Math.ceil(Math.abs(sweep) / Math.PI);
  if (n > 10000) throw new Error('Arc sweep exceeds the supported render limit.');
  const point = (t: number) => [c[0] + u[0] * Math.cos(t) + v[0] * Math.sin(t), c[1] + u[1] * Math.cos(t) + v[1] * Math.sin(t)];
  // A rank-one affine circle covers a line, with reversals at its scalar extrema.
  if (u[0] * v[1] - u[1] * v[0] === 0) {
    const k = Math.abs(u[0]) + Math.abs(v[0]) >= Math.abs(u[1]) + Math.abs(v[1]) ? 0 : 1;
    const theta = Math.atan2(v[k], u[k]), lo = Math.min(t0, t1), hi = Math.max(t0, t1), ts = [t0, t1];
    for (let n = Math.ceil((lo - theta) / Math.PI); theta + n * Math.PI < hi; n++) if (theta + n * Math.PI > lo) ts.push(theta + n * Math.PI);
    ts.sort((a, b) => sweep > 0 ? a - b : b - a);
    return `<path d="M ${ts.map(t => pair(point(t))).join(' L ')}"/>`;
  }
  let d = `M ${Math.cos(t0)} ${Math.sin(t0)}`;
  for (let i = 1; i <= n; i++) { const t = i === n ? t1 : t0 + sweep * i / n; d += ` A 1 1 0 0 ${sweep > 0 ? 1 : 0} ${Math.cos(t)} ${Math.sin(t)}`; }
  return `<path transform="matrix(${u[0]} ${u[1]} ${v[0]} ${v[1]} ${c[0]} ${c[1]})" d="${d}"/>`;
}

/** Region annotations go below ordinary visible outlines; a coincident region never lightens an outline. */
const inkOrder = (edges: BrepProjection['edges']) => edges.some(edge => edge.faceGuide)
  ? [...edges.filter(edge => edge.faceGuide), ...edges.filter(edge => !edge.faceGuide)] : edges;
const inkCurves = (edge: ProjectedEdge, visible: boolean, guides: ReadonlyMap<ProjectedEdge, readonly ProjectedCurve[]>): readonly ProjectedCurve[] =>
  visible && edge.faceGuide ? guides.get(edge) ?? [] : edge.pieces.filter(piece => piece.ink !== false && piece.visible === visible).map(piece => piece.curve);

function decodeItemPrefix(name: string): { item?: string; local: string } {
  const slash = name.indexOf('/');
  if (slash <= 0) return { local: name };
  const raw = name.slice(0, slash);
  try { return { item: decodeURIComponent(raw), local: name.slice(slash + 1) }; }
  catch { return { item: raw, local: name.slice(slash + 1) }; }
}

function edgeFacesAttribute(edge: ProjectedEdge, local: string): string | undefined {
  if (edge.guideSource?.kind === 'normal-region-guide' && edge.guideSource.face) {
    return decodeItemPrefix(edge.guideSource.face).local;
  }
  if (edge.cylinder?.face) {
    return decodeItemPrefix(edge.cylinder.face).local;
  }
  const stripped = local.replace(/~sil\d*$/, '');
  if (!stripped || stripped === 'curve') return undefined;
  if (stripped.includes('|')) {
    const parts = stripped.split('|').filter(Boolean);
    return parts.length ? parts.join(',') : undefined;
  }
  if (stripped !== local) return stripped;
  return undefined;
}

function edgeKindAttribute(edge: ProjectedEdge): string {
  if (isBreakLineEdge(edge)) return 'break-line';
  if (edge.faceGuide) return 'face-guide';
  if (edge.tangent) return 'tangent';
  return edge.kind;
}

function edgeSemanticAttrs(edge: ProjectedEdge, visible: boolean): string {
  const { item, local } = decodeItemPrefix(edge.name);
  const face = edgeFacesAttribute(edge, local);
  return `${item ? ` data-item="${xml(item)}"` : ''}${face ? ` data-face="${xml(face)}"` : ''} data-edge-kind="${xml(edgeKindAttribute(edge))}" data-visible="${visible ? 'true' : 'false'}"`;
}

function fillSemanticAttrs(doc: ProjectionDocument, color: string): string {
  const matches = doc.fillSelections?.filter(receipt => receipt.color === color);
  if (!matches?.length) return '';
  const items = [...new Set(matches.map(r => r.item).filter((v): v is string => typeof v === 'string' && v.length > 0))];
  const faces = [...new Set(matches.flatMap(r => r.faces).filter(v => v.length > 0))];
  return `${items.length ? ` data-item="${xml(items.join(','))}"` : ''}${faces.length ? ` data-face="${xml(faces.join(','))}"` : ''}`;
}

function renderFillInk(
  doc: ProjectionDocument,
  fills: readonly ProjectedFill[] | undefined,
  scale: number,
  compactFills: boolean,
  semantic: boolean,
): string {
  return fills?.map(fill => {
    const fillMeta = semantic ? fillSemanticAttrs(doc, fill.color) : '';
    if (compactFills) {
      const merged = compactFillPolygons(fill.polygons);
      if (!merged.length) return '';
      const decimals = compactDecimalsForScale(scale);
      const cPair = (p: readonly number[]) => `${compactCoord(p[0], decimals)} ${compactCoord(p[1], decimals)}`;
      return `<path${fillMeta} fill="${xml(fill.color)}" fill-rule="nonzero" stroke="none" d="${merged.map(polygon => `M${polygon.map(cPair).join('L')}Z`).join('')}"/>`;
    }
    return `<path${fillMeta} fill="${xml(fill.color)}" fill-rule="nonzero" stroke="none" d="${fill.polygons.map(polygon => `M ${polygon.map(pair).join(' L ')} Z`).join(' ')}"/>`;
  }).join('') ?? '';
}

function renderSvgDimension(
  cell: Cell,
  dim: DrawingDimension,
  displayUnit: DrawingDisplayUnit,
  sheetDimensionTextHeightMm: number,
  sheetDimensionFormat: DrawingDimensionFormat = 'decimal',
  sheetFractionalDenominator: FractionalInchDenominator = DEFAULT_FRACTIONAL_INCH_DENOMINATOR,
): string {
  const textHeightMm = resolveDimensionTextHeightMm(dim.textHeightMm, sheetDimensionTextHeightMm);
  const dimFormat: DrawingDimensionFormat = dim.format ?? sheetDimensionFormat;
  const dimDenom = resolveFractionalInchDenominator(dim.fractionalDenominator, sheetFractionalDenominator);
  const fontPx = Number((textHeightMm * 3.4).toFixed(2));
  const mapPt = (p: readonly [number, number]): [number, number] => [
    cell.ox + p[0] * cell.scale,
    cell.oy - p[1] * cell.scale,
  ];
  const arrowSvg = (tip: [number, number], dirX: number, dirY: number, len: number): string => {
    const hw = len * 0.34;
    const bx = tip[0] - dirX * len;
    const by = tip[1] - dirY * len;
    const nx = -dirY * hw;
    const ny = dirX * hw;
    return `<polygon fill="#19573d" points="${tip[0]} ${tip[1]} ${bx + nx} ${by + ny} ${bx - nx} ${by - ny}"/>`;
  };
  const arrowLen = Math.max(5.5, Math.min(20, fontPx * 0.7));

  const linear = resolveLinearDrawingDimension(dim);
  if (linear) {
    const a = mapPt(linear.p1);
    const b = mapPt(linear.p2);
    const offPx = linear.offset * cell.scale;
    const sign = offPx >= 0 ? 1 : -1;
    let d1: [number, number];
    let d2: [number, number];
    if (linear.axis === 'horizontal') {
      const yLine = (sign >= 0 ? Math.min(a[1], b[1]) : Math.max(a[1], b[1])) - offPx;
      d1 = [a[0], yLine];
      d2 = [b[0], yLine];
    } else if (linear.axis === 'vertical') {
      const xLine = (sign >= 0 ? Math.max(a[0], b[0]) : Math.min(a[0], b[0])) + offPx;
      d1 = [xLine, a[1]];
      d2 = [xLine, b[1]];
    } else {
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const d = Math.hypot(dx, dy);
      if (!(d > 1e-6)) return '';
      const nx = dy / d;
      const ny = -dx / d;
      d1 = [a[0] + nx * offPx, a[1] + ny * offPx];
      d2 = [b[0] + nx * offPx, b[1] + ny * offPx];
    }
    const span = Math.hypot(d2[0] - d1[0], d2[1] - d1[1]);
    if (!(span > 1e-6)) return '';
    const dxu = (d2[0] - d1[0]) / span;
    const dyu = (d2[1] - d1[1]) / span;
    const label = linear.label ?? formatDimensionLength(linear.measuredModel, displayUnit, dimFormat, dimDenom);
    const midX = 0.5 * (d1[0] + d2[0]);
    const midY = 0.5 * (d1[1] + d2[1]) - Math.max(4, fontPx * 0.35);
    const angleDeg = (Math.atan2(dyu, dxu) * 180) / Math.PI;
    const normDeg = angleDeg > 90 ? angleDeg - 180 : angleDeg <= -90 ? angleDeg + 180 : angleDeg;
    const rot = Math.abs(normDeg) > 0.5 ? ` transform="rotate(${normDeg.toFixed(2)} ${midX.toFixed(2)} ${midY.toFixed(2)})"` : '';
    return `<g data-dimension="${xml(dim.kind)}" data-dimension-text-height-mm="${textHeightMm}">`
      + `<line x1="${a[0]}" y1="${a[1]}" x2="${d1[0]}" y2="${d1[1]}" stroke="#19573d" stroke-width="0.8"/>`
      + `<line x1="${b[0]}" y1="${b[1]}" x2="${d2[0]}" y2="${d2[1]}" stroke="#19573d" stroke-width="0.8"/>`
      + `<line x1="${d1[0]}" y1="${d1[1]}" x2="${d2[0]}" y2="${d2[1]}" stroke="#19573d" stroke-width="0.9"/>`
      + arrowSvg(d1, -dxu, -dyu, arrowLen)
      + arrowSvg(d2, dxu, dyu, arrowLen)
      + `<text x="${midX.toFixed(2)}" y="${midY.toFixed(2)}"${rot} text-anchor="middle" font-family="sans-serif" font-size="${fontPx}" fill="#19573d">${xml(label)}</text>`
      + `</g>`;
  }

  if (dim.kind !== 'diameter' && dim.kind !== 'radius') return '';
  const c = mapPt(dim.center);
  const rPx = dim.radius * cell.scale;
  const rad = ((dim.angleDeg ?? 45) * Math.PI) / 180;
  const dx = Math.cos(rad);
  const dy = -Math.sin(rad);
  const rim: [number, number] = [c[0] + dx * rPx, c[1] + dy * rPx];
  const leaderEnd: [number, number] = [rim[0] + dx * 22, rim[1] + dy * 22];
  const landingX = leaderEnd[0] + (dx >= 0 ? 18 : -18);
  const defaultVal = dim.kind === 'diameter' ? dim.radius * 2 : dim.radius;
  const prefix = dim.kind === 'diameter' ? 'Ø' : 'R';
  const label = dim.label ?? `${prefix}${formatDimensionLength(defaultVal, displayUnit, dimFormat, dimDenom)}`;
  const startPt: [number, number] = dim.kind === 'diameter' ? [c[0] - dx * rPx, c[1] - dy * rPx] : c;
  return `<g data-dimension="${xml(dim.kind)}" data-dimension-text-height-mm="${textHeightMm}">`
    + `<line x1="${startPt[0]}" y1="${startPt[1]}" x2="${leaderEnd[0]}" y2="${leaderEnd[1]}" stroke="#19573d" stroke-width="0.9"/>`
    + `<line x1="${leaderEnd[0]}" y1="${leaderEnd[1]}" x2="${landingX}" y2="${leaderEnd[1]}" stroke="#19573d" stroke-width="0.9"/>`
    + arrowSvg(rim, dx, dy, arrowLen)
    + `<text x="${landingX + (dx >= 0 ? 3 : -3)}" y="${leaderEnd[1] + fontPx * 0.35}" text-anchor="${dx >= 0 ? 'start' : 'end'}" font-family="sans-serif" font-size="${fontPx}" fill="#19573d">${xml(label)}</text>`
    + `</g>`;
}

interface SvgFillHelpers {
  readonly checkFills: (fills: readonly ProjectedFill[]) => readonly ProjectedFill[];
  readonly renderFills: (
    doc: ProjectionDocument,
    fills: readonly ProjectedFill[] | undefined,
    scale: number,
    compactFills: boolean,
    semantic: boolean,
  ) => string;
}

const DEFAULT_SVG_FILL_HELPERS: SvgFillHelpers = /*#__PURE__*/ Object.freeze({
  checkFills: checkedProjectedFills,
  renderFills: renderFillInk,
});

function renderSvgCore(
  doc: ProjectionDocument,
  options: RenderOptions = {},
  fillHelpers?: SvgFillHelpers,
): string {
  const base = layout(doc, options, fillHelpers?.checkFills);
  const semantic = options.semanticMetadata === true;
  const padding = options.padding ?? 28;
  const calloutsByView = new Map<string, string[]>();
  const detailGroups: string[] = [];
  let svgWidth = base.width;
  let svgHeight = base.height;

  if (options.details?.length) {
    let cursorY = padding;
    let maxDetailWidth = 0;
    const detailItems = options.details.map((spec, idx) => {
      const parentId = spec.parentId ?? doc.views[0]?.id;
      const parentView = doc.views.find(v => v.id === parentId);
      const parentCell = base.cells.find(c => c.id === parentId);
      if (!parentView || !parentCell) {
        throw new Error(`Detail view "${spec.id}" references unknown parent view "${String(parentId)}".`);
      }
      validateDetailRegion(spec.region);
      const factor = spec.scale ?? 2;
      if (!Number.isFinite(factor) || factor <= 0) throw new Error(`Detail scale for "${spec.id}" must be positive.`);
      const built = createDetailView(parentView, { id: spec.id, region: spec.region, scale: factor, label: spec.label });
      const bounds = detailRegionBounds(spec.region);
      const dx = bounds.max[0] - bounds.min[0];
      const dy = bounds.max[1] - bounds.min[1];
      const detailScale = parentCell.scale * factor;
      const wPx = dx * detailScale;
      const hPx = dy * detailScale;
      maxDetailWidth = Math.max(maxDetailWidth, wPx + 2 * padding);
      return { built, parentCell, factor, detailScale, bounds, dx, dy, wPx, hPx, idx };
    });

    const detailColX = base.width;
    const detailColW = Math.max(base.width / base.cols, maxDetailWidth);
    svgWidth = base.width + detailColW;

    for (const item of detailItems) {
      const { built, parentCell, factor, detailScale, wPx, hPx, idx } = item;
      const [cx, cy] = built.region.center;
      const calloutX = parentCell.ox + cx * parentCell.scale;
      const calloutY = parentCell.oy - cy * parentCell.scale;
      let calloutSvg = '';
      if (isRectDetailRegion(built.region)) {
        const rw = built.region.width * parentCell.scale;
        const rh = built.region.height * parentCell.scale;
        calloutSvg = `<g class="detail-callout" data-detail-callout="${xml(built.id)}">` +
          `<rect x="${calloutX - rw / 2}" y="${calloutY - rh / 2}" width="${rw}" height="${rh}" fill="none" stroke="#1e2026" stroke-width="1.1" stroke-dasharray="5 3"/>` +
          `<text x="${calloutX + rw / 2 + 4}" y="${calloutY - rh / 2 - 4}" font-family="sans-serif" font-size="13" font-weight="600" fill="#1e2026">${xml(built.id)}</text>` +
          `</g>`;
      } else {
        const rr = built.region.radius * parentCell.scale;
        const off = rr * Math.SQRT1_2 + 4;
        calloutSvg = `<g class="detail-callout" data-detail-callout="${xml(built.id)}">` +
          `<circle cx="${calloutX}" cy="${calloutY}" r="${rr}" fill="none" stroke="#1e2026" stroke-width="1.1" stroke-dasharray="5 3"/>` +
          `<text x="${calloutX + off}" y="${calloutY - off}" font-family="sans-serif" font-size="13" font-weight="600" fill="#1e2026">${xml(built.id)}</text>` +
          `</g>`;
      }
      const list = calloutsByView.get(parentCell.id) ?? [];
      list.push(calloutSvg);
      calloutsByView.set(parentCell.id, list);

      const centerX = detailColX + detailColW / 2;
      const centerY = cursorY + hPx / 2 + 12;
      const dox = centerX - cx * detailScale;
      const doy = centerY + cy * detailScale;
      const safeId = built.id.replace(/[^A-Za-z0-9_-]/g, '_');
      const clipId = `detail-clip-${safeId}-${idx}`;
      const clipGeom = isRectDetailRegion(built.region)
        ? `<rect x="${cx - built.region.width / 2}" y="${cy - built.region.height / 2}" width="${built.region.width}" height="${built.region.height}"/>`
        : `<circle cx="${cx}" cy="${cy}" r="${built.region.radius}"/>`;
      const detailFillInk = fillHelpers ? fillHelpers.renderFills(doc, parentCell.fills, detailScale, options.compactFills === true, semantic) : '';
      const guides = faceGuideStrokes(built.projection, detailScale, options.faceGuideStyle);
      let dPaths = '';
      const isSpecialOverlay = (edge: ProjectedEdge) => isPhantomOverlayEdge(edge) || isExplodeTrailEdge(edge);
      for (const visible of [false, true]) {
        if (!visible && options.hiddenLines !== true) continue;
        const ink = (visible ? inkOrder(built.projection.edges) : built.projection.edges)
          .filter(edge => !isSpecialOverlay(edge))
          .flatMap(edge => inkCurves(edge, visible, guides).map(curve =>
            `<g data-edge="${xml(edge.name)}"${semantic ? edgeSemanticAttrs(edge, visible) : ''}${visible && edge.faceGuide ? ' stroke="#6f7580" stroke-width="0.9" stroke-linecap="round"' : visible && isBreakLineEdge(edge) ? ' stroke="#334155" stroke-width="1.0" stroke-linecap="round" stroke-linejoin="round"' : ''}>${curveSvg(curve)}</g>`))
          .join('');
        dPaths += `<g fill="none" stroke="${visible ? '#1e2026' : '#969ba5'}" stroke-width="${visible ? 1.6 : 0.9}"${visible ? '' : ' stroke-dasharray="4 4"'}>${ink}</g>`;
      }
      const dPhantomInk = built.projection.edges
        .filter(edge => isPhantomOverlayEdge(edge) || (isExplodeTrailEdge(edge) && explodeTrailLineStyle(edge) === 'phantom'))
        .flatMap(edge => inkCurves(edge, true, guides).map(curve =>
          `<g data-edge="${xml(edge.name)}"${isExplodeTrailEdge(edge) ? ' data-explode-trail="true"' : ' data-phantom-overlay="true"'}>${curveSvg(curve)}</g>`))
        .join('');
      if (dPhantomInk) {
        dPaths += `<g fill="none" data-layer="PHANTOM" stroke="#3b5b8c" stroke-width="0.9" stroke-dasharray="10 1.5 1.5 1.5 1.5 1.5">${dPhantomInk}</g>`;
      }
      const dCenterTrailInk = built.projection.edges
        .filter(edge => isExplodeTrailEdge(edge) && explodeTrailLineStyle(edge) === 'center')
        .flatMap(edge => inkCurves(edge, true, guides).map(curve =>
          `<g data-edge="${xml(edge.name)}" data-explode-trail="true">${curveSvg(curve)}</g>`))
        .join('');
      if (dCenterTrailInk) {
        dPaths += `<g fill="none" data-layer="CENTER" stroke="#166534" stroke-width="0.85" stroke-dasharray="8 1.5 1.5 1.5">${dCenterTrailInk}</g>`;
      }
      const borderGeom = isRectDetailRegion(built.region)
        ? `<rect x="${centerX - wPx / 2}" y="${centerY - hPx / 2}" width="${wPx}" height="${hPx}" fill="none" stroke="#1e2026" stroke-width="1.2"/>`
        : `<circle cx="${centerX}" cy="${centerY}" r="${built.region.radius * detailScale}" fill="none" stroke="#1e2026" stroke-width="1.2"/>`;
      const caption = built.label || `DETAIL ${built.id} (${formatDetailScaleLabel(factor)})`;
      const labelY = centerY + hPx / 2 + 20;
      detailGroups.push(
        `<g data-detail="${xml(built.id)}" data-parent-view="${xml(built.parentId)}" data-detail-scale="${factor}">` +
        `<g transform="translate(${dox} ${doy}) scale(${detailScale} ${-detailScale})">` +
        `<defs><clipPath id="${clipId}">${clipGeom}</clipPath></defs>` +
        `<g clip-path="url(#${clipId})">${detailFillInk}${dPaths}</g></g>` +
        borderGeom +
        `<text x="${centerX}" y="${labelY}" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="600" fill="#1e2026">${xml(caption)}</text>` +
        `</g>`,
      );
      cursorY = labelY + padding;
    }
    svgHeight = Math.max(base.height, cursorY);
  }

  const groups = base.cells.map(cell => {
    if (cell.rasterFills?.length && !cell.fills) {
      throw new Error('SVG export requires vector fills (use fillMode: "vector").');
    }
    const guides = faceGuideStrokes(cell.projection, cell.scale, options.faceGuideStyle);
    const fillInk = fillHelpers ? fillHelpers.renderFills(doc, cell.fills, cell.scale, options.compactFills === true, semantic) : '';
    let paths = '';
    const isSpecialEdge = (edge: ProjectedEdge) => isPhantomOverlayEdge(edge) || isExplodeTrailEdge(edge);
    for (const visible of [false, true]) {
      if (!visible && options.hiddenLines !== true) continue;
      const ink = (visible ? inkOrder(cell.projection.edges) : cell.projection.edges)
        .filter(edge => !isSpecialEdge(edge))
        .flatMap(edge => inkCurves(edge, visible, guides).map(curve => `<g data-edge="${xml(edge.name)}"${semantic ? edgeSemanticAttrs(edge, visible) : ''}${visible && edge.faceGuide ? ' stroke="#6f7580" stroke-width="0.9" stroke-linecap="round"' : visible && isBreakLineEdge(edge) ? ' stroke="#334155" stroke-width="1.0" stroke-linecap="round" stroke-linejoin="round"' : ''}>${curveSvg(curve)}</g>`)).join('');
      paths += `<g fill="none" stroke="${visible ? '#1e2026' : '#969ba5'}" stroke-width="${visible ? 1.6 : 0.9}"${visible ? '' : ' stroke-dasharray="4 4"'}>${ink}</g>`;
    }
    const phantomInk = cell.projection.edges
      .filter(edge => isPhantomOverlayEdge(edge) || (isExplodeTrailEdge(edge) && explodeTrailLineStyle(edge) === 'phantom'))
      .flatMap(edge => inkCurves(edge, true, guides).map(curve =>
        `<g data-edge="${xml(edge.name)}"${isExplodeTrailEdge(edge) ? ' data-explode-trail="true"' : ' data-phantom-overlay="true"'}>${curveSvg(curve)}</g>`))
      .join('');
    if (phantomInk) {
      paths += `<g fill="none" data-layer="PHANTOM" stroke="#3b5b8c" stroke-width="0.9" stroke-dasharray="10 1.5 1.5 1.5 1.5 1.5">${phantomInk}</g>`;
    }
    const centerTrailInk = cell.projection.edges
      .filter(edge => isExplodeTrailEdge(edge) && explodeTrailLineStyle(edge) === 'center')
      .flatMap(edge => inkCurves(edge, true, guides).map(curve =>
        `<g data-edge="${xml(edge.name)}" data-explode-trail="true">${curveSvg(curve)}</g>`))
      .join('');
    if (centerTrailInk) {
      paths += `<g fill="none" data-layer="CENTER" stroke="#166534" stroke-width="0.85" stroke-dasharray="8 1.5 1.5 1.5">${centerTrailInk}</g>`;
    }
    const callouts = calloutsByView.get(cell.id)?.join('') ?? '';
    const defaultViewId = base.cells[0]?.id;
    const cellDims = options.dimensions?.filter(d => (d.viewId ?? defaultViewId) === cell.id) ?? [];
    const dimTextHeightMm = resolveDimensionTextHeightMm(options.dimensionTextHeightMm);
    const dimUnit: DrawingDisplayUnit = options.displayUnit ?? 'mm';
    const dimFormat: DrawingDimensionFormat = options.dimensionFormat ?? 'decimal';
    const dimDenom = resolveFractionalInchDenominator(options.fractionalDenominator);
    const dimsSvg = cellDims.length > 0
      ? `<g data-role="dimensions" data-dimension-text-height-mm="${dimTextHeightMm}">${cellDims.map(d => renderSvgDimension(cell, d, dimUnit, dimTextHeightMm, dimFormat, dimDenom)).join('')}</g>`
      : '';
    const frameSvg = options.frameCells && base.cells.length > 1
      ? `<rect class="cell-frame" x="${cell.x + 0.5}" y="${cell.y + 0.5}" width="${cell.w - 1}" height="${cell.h - 1}" fill="none" stroke="#c8c8cd" stroke-width="1"/>`
      : '';
    const labelText = DEFAULT_VIEW_LABELS[cell.id] ?? cell.id.toUpperCase();
    const labelSvg = options.viewLabels
      ? `<text class="view-label" data-view-label="${xml(cell.id)}" x="${cell.x + 12}" y="${cell.y + 20}" font-family="sans-serif" font-size="12" font-weight="600" fill="#475569">${xml(labelText)}</text>`
      : '';
    const cellHatches = options.sectionHatches?.filter(h => (h.viewId ?? defaultViewId) === cell.id) ?? [];
    const hatchSvg = cellHatches.length > 0
      ? cellHatches.map(h => {
          const allLoops = [...h.loops, ...(h.holes ?? [])];
          const pxLoops = allLoops
            .filter(l => l.length >= 3)
            .map(l => l.map(p => [cell.ox + p[0] * cell.scale, cell.oy - p[1] * cell.scale] as const));
          const segs = generateSectionHatchSegments(pxLoops, {
            material: h.material,
            angleDeg: h.angleDeg !== undefined ? -h.angleDeg : undefined,
            spacingMm: (h.spacingMm ?? 2.5) * 3.4,
          });
          const lines = segs.map(s =>
            `<line x1="${s.a[0].toFixed(2)}" y1="${s.a[1].toFixed(2)}" x2="${s.b[0].toFixed(2)}" y2="${s.b[1].toFixed(2)}"${s.dashed ? ' stroke-dasharray="5 3"' : ''}/>`,
          ).join('');
          return `<g data-section-hatch="${xml(cell.id)}" data-hatch-material="${xml(h.material ?? 'steel')}" stroke="#5b6270" stroke-width="0.85">${lines}</g>`;
        }).join('')
      : '';
    return `<g data-view="${xml(cell.id)}" transform="translate(${cell.ox} ${cell.oy}) scale(${cell.scale} ${-cell.scale})">${fillInk}${paths}</g>${hatchSvg}${callouts}${dimsSvg}${frameSvg}${labelSvg}`;
  }).join('');

  let balloonsSvg = '';
  if (options.balloons?.length) {
    const pxPerMm = 3.4;
    const pseudoViews: SheetViewPlacement[] = base.cells.map(c => ({
      id: c.id,
      label: c.id,
      cell: { x: c.x / pxPerMm, y: (svgHeight - c.y - c.h) / pxPerMm, width: c.w / pxPerMm, height: c.h / pxPerMm },
      scale: c.scale / pxPerMm,
      originX: c.ox / pxPerMm,
      originY: (svgHeight - c.oy) / pxPerMm,
      projection: c.projection,
    }));
    const resolvedBalloons = layoutDrawingBalloons(
      pseudoViews,
      options.balloons,
      { x: 2, y: 2, width: svgWidth / pxPerMm - 4, height: svgHeight / pxPerMm - 4 },
    );
    balloonsSvg = `<g data-role="balloons">${resolvedBalloons.map(b => renderSheetBalloonSvg(b, svgHeight / pxPerMm, pxPerMm)).join('')}</g>`;
  }

  let bomSvg = '';
  if (options.bom?.length) {
    const bomW = Math.min(460, svgWidth - 24);
    const headerH = 22;
    const rowH = 19;
    const bomH = headerH + options.bom.length * rowH;
    const bx = svgWidth - bomW - 12;
    const by = svgHeight - bomH - 12;
    bomSvg = renderBomTableSvgPx(bx, by, bomW, bomH, options.bom, options.displayUnit ?? 'mm');
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${svgWidth}" height="${svgHeight}" viewBox="0 0 ${svgWidth} ${svgHeight}"><style>path{vector-effect:non-scaling-stroke}</style><rect width="100%" height="100%" fill="white"/>${groups}${detailGroups.join('')}${balloonsSvg}${bomSvg}</svg>`;
}

/** SVG uses exact kernel arc geometry. Visibility and non-circular curves retain kernel accuracy limits. */
export function renderSvg(doc: ProjectionDocument, options: RenderOptions = {}): string {
  return renderSvgCore(doc, options, DEFAULT_SVG_FILL_HELPERS);
}

/** Tree-shakeable wireframe-only SVG renderer (skips fill polygon validation/compaction helpers when no fills exist). */
export function renderSvgWireframe(doc: ProjectionDocument, options: RenderOptions = {}): string {
  return renderSvgCore(doc, options);
}

const SVG_BOM_RATIOS: readonly number[] = /*#__PURE__*/ Object.freeze([0.08, 0.21, 0.30, 0.17, 0.12, 0.12]);

function renderBomTableSvgPx(
  x: number,
  y: number,
  width: number,
  height: number,
  rows: readonly DrawingBomRow[],
  displayUnit: DrawingDisplayUnit,
): string {
  const headerH = Math.min(24, height / (rows.length + 1) * 1.18);
  const rowH = (height - headerH) / Math.max(1, rows.length);
  const headers = displayUnit === 'in'
    ? ['ITEM', 'PART NO.', 'DESCRIPTION', 'MATERIAL', 'QTY', 'MASS (lb)']
    : ['ITEM', 'PART NO.', 'DESCRIPTION', 'MATERIAL', 'QTY', 'MASS (g)'];
  const fontSize = Math.max(8, Math.min(11, rowH * 0.56));
  const headerFont = Math.max(8, Math.min(10.5, headerH * 0.48));
  const parts: string[] = [
    `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${width.toFixed(2)}" height="${headerH.toFixed(2)}" fill="#f1f5f9"/>`,
    `<rect x="${x.toFixed(2)}" y="${(y + headerH).toFixed(2)}" width="${width.toFixed(2)}" height="${(height - headerH).toFixed(2)}" fill="#ffffff"/>`,
    `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${width.toFixed(2)}" height="${height.toFixed(2)}" fill="none" stroke="#1e2026" stroke-width="1.1"/>`,
    `<line x1="${x.toFixed(2)}" y1="${(y + headerH).toFixed(2)}" x2="${(x + width).toFixed(2)}" y2="${(y + headerH).toFixed(2)}" stroke="#1e2026" stroke-width="1.0"/>`,
  ];
  const colXs: number[] = [x];
  let acc = x;
  for (let i = 0; i < SVG_BOM_RATIOS.length - 1; i++) {
    acc += width * SVG_BOM_RATIOS[i];
    colXs.push(acc);
    parts.push(`<line x1="${acc.toFixed(2)}" y1="${y.toFixed(2)}" x2="${acc.toFixed(2)}" y2="${(y + height).toFixed(2)}" stroke="#475569" stroke-width="0.7"/>`);
  }
  for (let c = 0; c < headers.length; c++) {
    parts.push(
      `<text x="${(colXs[c] + 5).toFixed(2)}" y="${(y + headerH * 0.68).toFixed(2)}" font-family="sans-serif" font-size="${headerFont.toFixed(1)}" font-weight="700" fill="#334155">${xml(headers[c])}</text>`,
    );
  }
  for (let r = 0; r < rows.length; r++) {
    const ry = y + headerH + r * rowH;
    if (r > 0) {
      parts.push(`<line x1="${x.toFixed(2)}" y1="${ry.toFixed(2)}" x2="${(x + width).toFixed(2)}" y2="${ry.toFixed(2)}" stroke="#cbd5e1" stroke-width="0.7"/>`);
    }
    const vals = formatBomRowCells(rows[r], r, displayUnit);
    for (let c = 0; c < vals.length; c++) {
      parts.push(
        `<text x="${(colXs[c] + 5).toFixed(2)}" y="${(ry + rowH * 0.68).toFixed(2)}" font-family="sans-serif" font-size="${fontSize.toFixed(1)}" fill="#0f172a">${xml(vals[c])}</text>`,
      );
    }
  }
  return `<g data-role="bom" data-bom-rows="${rows.length}">${parts.join('')}</g>`;
}

function renderSheetBalloonSvg(
  balloon: ResolvedDrawingBalloon,
  sheetHeightMm: number,
  ppm: number,
): string {
  const sx = (mm: number) => mm * ppm;
  const sy = (mm: number) => (sheetHeightMm - mm) * ppm;
  const ax = sx(balloon.anchorMm[0]);
  const ay = sy(balloon.anchorMm[1]);
  const lx = sx(balloon.leaderEndMm[0]);
  const ly = sy(balloon.leaderEndMm[1]);
  const cx = sx(balloon.centerMm[0]);
  const cy = sy(balloon.centerMm[1]);
  const r = balloon.radiusMm * ppm;
  let term = '';
  if (balloon.terminator === 'arrow') {
    const dx = lx - ax;
    const dy = ly - ay;
    const dl = Math.hypot(dx, dy);
    if (dl > 1e-4) {
      const ux = dx / dl;
      const uy = dy / dl;
      const px = -uy;
      const py = ux;
      const al = 2.4 * ppm;
      const hw = 0.85 * ppm;
      term = `<polygon points="${ax.toFixed(2)},${ay.toFixed(2)} ${(ax + ux * al + px * hw).toFixed(2)},${(ay + uy * al + py * hw).toFixed(2)} ${(ax + ux * al - px * hw).toFixed(2)},${(ay + uy * al - py * hw).toFixed(2)}" fill="#1e2026"/>`;
    }
  } else {
    term = `<circle cx="${ax.toFixed(2)}" cy="${ay.toFixed(2)}" r="${(0.75 * ppm).toFixed(2)}" fill="#1e2026"/>`;
  }
  const fontSize = Math.max(9, Math.min(15, r * 0.92));
  return `<g data-balloon="${xml(balloon.item)}" data-view="${xml(balloon.viewId)}">`
    + `<line x1="${ax.toFixed(2)}" y1="${ay.toFixed(2)}" x2="${lx.toFixed(2)}" y2="${ly.toFixed(2)}" stroke="#1e2026" stroke-width="1.1"/>`
    + term
    + `<circle cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="${r.toFixed(2)}" fill="#ffffff" stroke="#1e2026" stroke-width="1.4"/>`
    + `<text x="${cx.toFixed(2)}" y="${(cy + fontSize * 0.35).toFixed(2)}" text-anchor="middle" font-family="sans-serif" font-size="${fontSize.toFixed(1)}" font-weight="700" fill="#0f172a">${xml(balloon.item)}</text>`
    + `</g>`;
}

/**
 * Render a full ISO/ANSI 2D engineering drawing sheet to SVG with 1:1 layout parity with `renderPdf`
 * and `exportDrawingDxf` (border frame, title block, BOM table, multi-views, ISO 128 section hatches
 * with inner holes, magnified detail views + dashed callouts, dimensions, centerlines, and balloons).
 */
function sa_escSvg(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function sa_svgColorForLayer(layer: string): string {
  if (layer === 'CENTER') return '#c0392b';
  if (layer === 'DIM') return '#0f4c81';
  if (layer === 'BORDER') return '#1e2026';
  return '#111827';
}

function sa_svgDashForStyle(dash: string, ppm: number): string {
  if (dash === 'center') return ` stroke-dasharray="${(10 * ppm).toFixed(2)},${(2 * ppm).toFixed(2)},${(2 * ppm).toFixed(2)},${(2 * ppm).toFixed(2)}"`;
  if (dash === 'dashed') return ` stroke-dasharray="${(4 * ppm).toFixed(2)},${(3 * ppm).toFixed(2)}"`;
  return '';
}

function sa_renderShopAnnotationsSvg(
  compiled: CompiledShopAnnotations,
  sx: (mm: number) => number,
  sy: (mm: number) => number,
  ppm: number,
): string {
  const out: string[] = [];
  for (const r of compiled.rects) {
    const fill = r.fillRgb
      ? `rgb(${Math.round(r.fillRgb[0] * 255)},${Math.round(r.fillRgb[1] * 255)},${Math.round(r.fillRgb[2] * 255)})`
      : 'none';
    const stroke = r.stroke ? sa_svgColorForLayer(r.layer) : 'none';
    out.push(`<rect data-layer="${r.layer}" x="${sx(r.x).toFixed(2)}" y="${sy(r.y + r.height).toFixed(2)}" width="${(r.width * ppm).toFixed(2)}" height="${(r.height * ppm).toFixed(2)}" fill="${fill}" stroke="${stroke}" stroke-width="${(r.strokeWidthMm * ppm).toFixed(2)}"/>`);
  }
  for (const l of compiled.lines) {
    out.push(`<line data-layer="${l.layer}" x1="${sx(l.x1).toFixed(2)}" y1="${sy(l.y1).toFixed(2)}" x2="${sx(l.x2).toFixed(2)}" y2="${sy(l.y2).toFixed(2)}" stroke="${sa_svgColorForLayer(l.layer)}" stroke-width="${(l.strokeWidthMm * ppm).toFixed(2)}"${sa_svgDashForStyle(l.dash, ppm)}/>`);
  }
  for (const c of compiled.circles) {
    out.push(`<circle data-layer="${c.layer}" cx="${sx(c.cx).toFixed(2)}" cy="${sy(c.cy).toFixed(2)}" r="${(c.r * ppm).toFixed(2)}" fill="none" stroke="${sa_svgColorForLayer(c.layer)}" stroke-width="${(c.strokeWidthMm * ppm).toFixed(2)}"${sa_svgDashForStyle(c.dash, ppm)}/>`);
  }
  for (const a of compiled.arcs) {
    const x0 = sx(a.cx + a.r * Math.cos(a.startAngleRad));
    const y0 = sy(a.cy + a.r * Math.sin(a.startAngleRad));
    const x1 = sx(a.cx + a.r * Math.cos(a.endAngleRad));
    const y1 = sy(a.cy + a.r * Math.sin(a.endAngleRad));
    const rPx = a.r * ppm;
    const largeArc = (a.endAngleRad - a.startAngleRad) > Math.PI ? 1 : 0;
    out.push(`<path data-layer="${a.layer}" d="M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${rPx.toFixed(2)} ${rPx.toFixed(2)} 0 ${largeArc} 0 ${x1.toFixed(2)} ${y1.toFixed(2)}" fill="none" stroke="${sa_svgColorForLayer(a.layer)}" stroke-width="${(a.strokeWidthMm * ppm).toFixed(2)}"/>`);
  }
  for (const t of compiled.texts) {
    const anchor = t.align === 'center' ? 'middle' : t.align === 'right' ? 'end' : 'start';
    const weight = t.bold ? ' font-weight="700"' : '';
    out.push(`<text data-layer="${t.layer}" x="${sx(t.x).toFixed(2)}" y="${sy(t.y).toFixed(2)}" font-size="${(t.heightMm * ppm).toFixed(2)}" text-anchor="${anchor}"${weight} fill="${sa_svgColorForLayer(t.layer)}" font-family="Helvetica, Arial, sans-serif">${sa_escSvg(t.text)}</text>`);
  }
  return `<g data-role="shop-annotations">${out.join('')}</g>`;
}

export function renderDrawingSheetSvg(
  input: ProjectionDocument | DrawingSheetInput,
  options: DrawingSheetSvgOptions = {},
): string {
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

  const ppm = Math.max(1, options.pixelsPerMm ?? 4);
  const W = layout.sheetWidthMm * ppm;
  const H = layout.sheetHeightMm * ppm;
  const sx = (mm: number) => mm * ppm;
  const sy = (mm: number) => (layout.sheetHeightMm - mm) * ppm;
  const includeHidden = options.hiddenLines !== false;
  const includeFills = options.fills !== false;
  const includeAutoCenterlines = options.autoCenterlines !== false;
  const faceGuideStyle: FaceGuideStyle = options.faceGuideStyle ?? 'illustration';

  const parts: string[] = [];

  // 1. Sheet border
  if (options.border !== false) {
    const b = layout.borderRect;
    parts.push(
      `<rect data-role="border" x="${sx(b.x).toFixed(2)}" y="${sy(b.y + b.height).toFixed(2)}" width="${(b.width * ppm).toFixed(2)}" height="${(b.height * ppm).toFixed(2)}" fill="none" stroke="#1e2026" stroke-width="1.6"/>`,
    );
  }

  const viewById = new Map(layout.views.map(v => [v.id, v]));
  const defaultView = layout.views[0];

  const renderHatchGroup = (
    placement: Pick<SheetViewPlacement, 'originX' | 'originY' | 'scale'>,
    hatch: DrawingSectionHatch,
    key: string,
  ): string => {
    const allModelLoops = [...hatch.loops, ...(hatch.holes ?? [])];
    const sheetLoops = allModelLoops
      .filter(l => l.length >= 3)
      .map(l => l.map(p => [placement.originX + p[0] * placement.scale, placement.originY + p[1] * placement.scale] as const));
    if (!sheetLoops.length) return '';
    const segments = generateSectionHatchSegments(sheetLoops, {
      material: hatch.material,
      angleDeg: hatch.angleDeg,
      spacingMm: hatch.spacingMm,
    });
    if (!segments.length) return '';
    const lines = segments.map(s =>
      `<line x1="${sx(s.a[0]).toFixed(2)}" y1="${sy(s.a[1]).toFixed(2)}" x2="${sx(s.b[0]).toFixed(2)}" y2="${sy(s.b[1]).toFixed(2)}"${s.dashed ? ' stroke-dasharray="5 3"' : ''}/>`,
    ).join('');
    return `<g data-section-hatch="${xml(key)}" data-hatch-material="${xml(hatch.material ?? 'steel')}" stroke="#64748b" stroke-width="0.85">${lines}</g>`;
  };

  const renderViewEdges = (
    proj: BrepProjection,
    scalePx: number,
  ): string => {
    const guides = faceGuideStrokes(proj, scalePx, faceGuideStyle);
    const isSpecialEdge = (edge: ProjectedEdge) => isPhantomOverlayEdge(edge) || isExplodeTrailEdge(edge);
    let out = '';
    if (includeHidden) {
      const hiddenInk = proj.edges
        .filter(edge => !isSpecialEdge(edge))
        .flatMap(edge => inkCurves(edge, false, guides).map(curve => curveSvg(curve)))
        .join('');
      if (hiddenInk) {
        out += `<g fill="none" stroke="#94a3b8" stroke-width="0.9" stroke-dasharray="4 4">${hiddenInk}</g>`;
      }
    }
    const visInk = inkOrder(proj.edges)
      .filter(edge => !isSpecialEdge(edge))
      .flatMap(edge => inkCurves(edge, true, guides).map(curve =>
        `<g${edge.faceGuide ? ' stroke="#6f7580" stroke-width="0.85"' : isBreakLineEdge(edge) ? ' stroke="#334155" stroke-width="1.0"' : ''}>${curveSvg(curve)}</g>`,
      ))
      .join('');
    if (visInk) {
      out += `<g fill="none" stroke="#1e2026" stroke-width="1.45">${visInk}</g>`;
    }
    const phantomInk = proj.edges
      .filter(edge => isPhantomOverlayEdge(edge) || (isExplodeTrailEdge(edge) && explodeTrailLineStyle(edge) === 'phantom'))
      .flatMap(edge => inkCurves(edge, true, guides).map(curve =>
        `<g${isExplodeTrailEdge(edge) ? ' data-explode-trail="true"' : ' data-phantom-overlay="true"'}>${curveSvg(curve)}</g>`,
      ))
      .join('');
    if (phantomInk) {
      out += `<g fill="none" data-layer="PHANTOM" stroke="#3b5b8c" stroke-width="0.9" stroke-dasharray="10 1.5 1.5 1.5 1.5 1.5">${phantomInk}</g>`;
    }
    const centerTrailInk = proj.edges
      .filter(edge => isExplodeTrailEdge(edge) && explodeTrailLineStyle(edge) === 'center')
      .flatMap(edge => inkCurves(edge, true, guides).map(curve =>
        `<g data-explode-trail="true">${curveSvg(curve)}</g>`,
      ))
      .join('');
    if (centerTrailInk) {
      out += `<g fill="none" data-layer="CENTER" stroke="#166534" stroke-width="0.85" stroke-dasharray="8 1.5 1.5 1.5">${centerTrailInk}</g>`;
    }
    return out;
  };

  // 2. Projected views
  for (const view of layout.views) {
    const oxPx = sx(view.originX);
    const oyPx = sy(view.originY);
    const sPx = view.scale * ppm;
    const fillInk = includeFills ? renderFillInk(resolved.projection, view.fills, sPx, false, false) : '';
    const edgeInk = renderViewEdges(view.projection, sPx);
    const hatchSvg = resolved.sectionHatches
      .filter(h => (h.viewId ? viewById.get(h.viewId) : defaultView) === view)
      .map(h => renderHatchGroup(view, h, view.id))
      .join('');

    const baseAutoProjection = view.projection.edges.some(e => isPhantomOverlayEdge(e) || isExplodeTrailEdge(e))
      ? { ...view.projection, edges: view.projection.edges.filter(e => !isPhantomOverlayEdge(e) && !isExplodeTrailEdge(e)) }
      : view.projection;
    const autoCl = includeAutoCenterlines ? detectAutoCenterlines(baseAutoProjection) : [];
    const expCl = resolved.centerlines.filter(cl => (cl.viewId ? viewById.get(cl.viewId) : defaultView) === view);
    const clSvg = [...autoCl, ...expCl].map(cl =>
      `<line x1="${sx(view.originX + cl.a[0] * view.scale).toFixed(2)}" y1="${sy(view.originY + cl.a[1] * view.scale).toFixed(2)}" x2="${sx(view.originX + cl.b[0] * view.scale).toFixed(2)}" y2="${sy(view.originY + cl.b[1] * view.scale).toFixed(2)}" stroke="#166534" stroke-width="0.75" stroke-dasharray="10 3 2 3"/>`,
    ).join('');

    const labelSvg = options.viewLabels !== false
      ? `<text x="${sx(view.cell.x + view.cell.width / 2).toFixed(2)}" y="${sy(view.cell.y + 2.2).toFixed(2)}" text-anchor="middle" font-family="sans-serif" font-size="${(2.6 * ppm).toFixed(1)}" font-weight="600" fill="#334155">${xml(`${view.label} (${layout.scaleLabel})`)}</text>`
      : '';

    parts.push(
      `<g data-view="${xml(view.id)}">`
      + `<g transform="translate(${oxPx.toFixed(2)} ${oyPx.toFixed(2)}) scale(${sPx.toFixed(4)} ${(-sPx).toFixed(4)})">${fillInk}${edgeInk}</g>`
      + hatchSvg
      + (clSvg ? `<g data-role="centerlines">${clSvg}</g>` : '')
      + labelSvg
      + `</g>`,
    );
  }

  // 3. Magnified detail callouts & clipped detail views
  for (let di = 0; di < layout.details.length; di++) {
    const d = layout.details[di];
    const [ccx, ccy] = d.calloutCenterMm;
    if (d.calloutRectMm) {
      const r = d.calloutRectMm;
      parts.push(
        `<g data-detail-callout="${xml(d.id)}">`
        + `<rect x="${sx(r.x).toFixed(2)}" y="${sy(r.y + r.height).toFixed(2)}" width="${(r.width * ppm).toFixed(2)}" height="${(r.height * ppm).toFixed(2)}" fill="none" stroke="#0f172a" stroke-width="1.2" stroke-dasharray="6 3"/>`
        + `<text x="${sx(r.x + r.width + 1.5).toFixed(2)}" y="${sy(r.y + r.height + 1.0).toFixed(2)}" font-family="sans-serif" font-size="${(3.2 * ppm).toFixed(1)}" font-weight="700" fill="#0f172a">${xml(d.id)}</text>`
        + `</g>`,
      );
    } else if (d.calloutRadiusMm !== undefined) {
      const off = d.calloutRadiusMm * Math.SQRT1_2 + 1.8;
      parts.push(
        `<g data-detail-callout="${xml(d.id)}">`
        + `<circle cx="${sx(ccx).toFixed(2)}" cy="${sy(ccy).toFixed(2)}" r="${(d.calloutRadiusMm * ppm).toFixed(2)}" fill="none" stroke="#0f172a" stroke-width="1.2" stroke-dasharray="6 3"/>`
        + `<text x="${sx(ccx + off).toFixed(2)}" y="${sy(ccy + off).toFixed(2)}" font-family="sans-serif" font-size="${(3.2 * ppm).toFixed(1)}" font-weight="700" fill="#0f172a">${xml(d.id)}</text>`
        + `</g>`,
      );
    }

    const clipId = `sheet-detail-clip-${d.id.replace(/[^A-Za-z0-9_-]/g, '_')}-${di}`;
    const oxPx = sx(d.originX);
    const oyPx = sy(d.originY);
    const sPx = d.scale * ppm;
    const clipElem = d.borderRectMm
      ? `<rect x="${sx(d.borderRectMm.x).toFixed(2)}" y="${sy(d.borderRectMm.y + d.borderRectMm.height).toFixed(2)}" width="${(d.borderRectMm.width * ppm).toFixed(2)}" height="${(d.borderRectMm.height * ppm).toFixed(2)}"/>`
      : `<circle cx="${sx(d.centerMm[0]).toFixed(2)}" cy="${sy(d.centerMm[1]).toFixed(2)}" r="${((d.borderRadiusMm ?? 10) * ppm).toFixed(2)}"/>`;
    const borderElem = d.borderRectMm
      ? `<rect x="${sx(d.borderRectMm.x).toFixed(2)}" y="${sy(d.borderRectMm.y + d.borderRectMm.height).toFixed(2)}" width="${(d.borderRectMm.width * ppm).toFixed(2)}" height="${(d.borderRectMm.height * ppm).toFixed(2)}" fill="none" stroke="#0f172a" stroke-width="1.4"/>`
      : `<circle cx="${sx(d.centerMm[0]).toFixed(2)}" cy="${sy(d.centerMm[1]).toFixed(2)}" r="${((d.borderRadiusMm ?? 10) * ppm).toFixed(2)}" fill="none" stroke="#0f172a" stroke-width="1.4"/>`;
    const detailFill = includeFills ? renderFillInk(resolved.projection, d.fills, sPx, false, false) : '';
    const detailEdge = renderViewEdges(d.projection, sPx);
    const detailHatch = resolved.sectionHatches
      .filter(h => (h.viewId ?? defaultView.id) === d.parentId)
      .map(h => renderHatchGroup(d, h, d.id))
      .join('');
    const captionY = d.borderRectMm
      ? Math.max(d.cell.y + 2, d.borderRectMm.y - 4.5)
      : Math.max(d.cell.y + 2, d.centerMm[1] - (d.borderRadiusMm ?? 10) - 4.5);

    parts.push(
      `<g data-detail="${xml(d.id)}" data-parent-view="${xml(d.parentId)}">`
      + `<defs><clipPath id="${clipId}">${clipElem}</clipPath></defs>`
      + `<g clip-path="url(#${clipId})">`
      + `<g transform="translate(${oxPx.toFixed(2)} ${oyPx.toFixed(2)}) scale(${sPx.toFixed(4)} ${(-sPx).toFixed(4)})">${detailFill}${detailEdge}</g>`
      + detailHatch
      + `</g>`
      + borderElem
      + `<text x="${sx(d.centerMm[0]).toFixed(2)}" y="${sy(captionY).toFixed(2)}" text-anchor="middle" font-family="sans-serif" font-size="${(2.8 * ppm).toFixed(1)}" font-weight="700" fill="#1e293b">${xml(d.label)}</text>`
      + `</g>`,
    );
  }

  // 4. Dimensions
  if (resolved.dimensions.length) {
    const dimParts: string[] = [];
    for (const dim of resolved.dimensions) {
      const target = dim.viewId ? viewById.get(dim.viewId) : defaultView;
      if (!target) continue;
      const pseudoCell: Cell = {
        id: target.id,
        projection: target.projection,
        x: sx(target.cell.x),
        y: sy(target.cell.y + target.cell.height),
        w: target.cell.width * ppm,
        h: target.cell.height * ppm,
        scale: target.scale * ppm,
        ox: sx(target.originX),
        oy: sy(target.originY),
      };
      dimParts.push(
        renderSvgDimension(
          pseudoCell,
          dim,
          resolved.displayUnit,
          resolved.dimensionTextHeightMm,
          resolved.dimensionFormat,
          resolved.fractionalDenominator,
        ),
      );
    }
    if (dimParts.length) parts.push(`<g data-role="dimensions">${dimParts.join('')}</g>`);
  }

  // 4b. Semantic PMI / GD&T Schedule Table & On-View Callouts
  if (layout.pmiTableRect && resolved.pmi.length) {
    const pr = layout.pmiTableRect;
    const px = sx(pr.x);
    const py = sy(pr.y + pr.height);
    const pw = pr.width * ppm;
    const ph = pr.height * ppm;
    const visible = resolved.pmi.slice(0, 8);
    const headerH = 6.5 * ppm;
    const rowH = (ph - headerH) / Math.max(1, visible.length);
    const colRatios = [0.1, 0.28, 0.26, 0.14, 0.22];
    const headers = ['SYM', 'PMI / GD&T', 'SPEC', 'DATUMS', 'TARGET'];
    const pmiParts: string[] = [
      `<rect x="${px.toFixed(2)}" y="${py.toFixed(2)}" width="${pw.toFixed(2)}" height="${headerH.toFixed(2)}" fill="#f8fafc"/>`,
      `<rect x="${px.toFixed(2)}" y="${py.toFixed(2)}" width="${pw.toFixed(2)}" height="${ph.toFixed(2)}" fill="none" stroke="#1e2026" stroke-width="1.2"/>`,
      `<line x1="${px.toFixed(2)}" y1="${(py + headerH).toFixed(2)}" x2="${(px + pw).toFixed(2)}" y2="${(py + headerH).toFixed(2)}" stroke="#1e2026" stroke-width="1.0"/>`,
    ];
    let cx = px;
    const colStarts: number[] = [];
    for (let c = 0; c < colRatios.length; c++) {
      const colW = pw * colRatios[c];
      colStarts.push(cx);
      if (c > 0) {
        pmiParts.push(`<line x1="${cx.toFixed(2)}" y1="${py.toFixed(2)}" x2="${cx.toFixed(2)}" y2="${(py + ph).toFixed(2)}" stroke="#475569" stroke-width="0.8"/>`);
      }
      pmiParts.push(`<text x="${(cx + colW / 2).toFixed(2)}" y="${(py + headerH * 0.68).toFixed(2)}" text-anchor="middle" font-family="sans-serif" font-size="${(2.1 * ppm).toFixed(1)}" font-weight="700" fill="#0f172a">${xml(headers[c])}</text>`);
      cx += colW;
    }
    const fmtTol = (mm: number): string => {
      const digits = resolved.displayUnit === 'in' ? 4 : 3;
      const val = convertLengthFromMm(mm, resolved.displayUnit);
      const s = val.toFixed(digits).replace(/\.?0+$/, '');
      return s === '' || s === '-0' ? '0' : s;
    };
    const gdtGlyph = (kind: string): string => {
      switch (kind) {
        case 'flatness': return '⏥';
        case 'perpendicularity': return '⊥';
        case 'parallelism': return '∥';
        case 'position': return '⌖';
        case 'concentricity': return '◎';
        case 'cylindricity': return '⌭';
        case 'circularity': return '○';
        case 'straightness': return '—';
        case 'profile-surface': return '⌓';
        case 'profile-line': return '⌒';
        case 'runout': return '↗';
        case 'total-runout': return '⌰';
        case 'angularity': return '∠';
        default: return '□';
      }
    };
    for (let r = 0; r < visible.length; r++) {
      const item = visible[r];
      const ry = py + headerH + r * rowH;
      const ty = ry + rowH * 0.68;
      if (r > 0) {
        pmiParts.push(`<line x1="${px.toFixed(2)}" y1="${ry.toFixed(2)}" x2="${(px + pw).toFixed(2)}" y2="${ry.toFixed(2)}" stroke="#cbd5e1" stroke-width="0.7"/>`);
      }
      const fs = (2.0 * ppm).toFixed(1);
      if (item.kind === 'datum') {
        const lbl = item.label.toUpperCase();
        pmiParts.push(
          `<text x="${(colStarts[0] + pw * colRatios[0] / 2).toFixed(2)}" y="${ty.toFixed(2)}" text-anchor="middle" font-family="sans-serif" font-size="${fs}" font-weight="700" fill="#0f172a">${xml(lbl)}</text>`,
          `<text x="${(colStarts[1] + 4).toFixed(2)}" y="${ty.toFixed(2)}" font-family="sans-serif" font-size="${fs}" font-weight="700" fill="#0f172a">${xml(`DATUM ${lbl}`)}</text>`,
          `<text x="${(colStarts[2] + 4).toFixed(2)}" y="${ty.toFixed(2)}" font-family="sans-serif" font-size="${fs}" fill="#334155">Reference Datum Feature</text>`,
          `<text x="${(colStarts[3] + pw * colRatios[3] / 2).toFixed(2)}" y="${ty.toFixed(2)}" text-anchor="middle" font-family="sans-serif" font-size="${fs}" fill="#64748b">-</text>`,
          `<text x="${(colStarts[4] + 4).toFixed(2)}" y="${ty.toFixed(2)}" font-family="sans-serif" font-size="${fs}" fill="#334155">${xml(item.targetFace ?? '-')}</text>`,
        );
      } else if (item.kind === 'gdt') {
        const label = item.name || item.gdtKind.toUpperCase();
        const mc = item.materialCondition && item.materialCondition !== 'RFS'
          ? ` (${item.materialCondition === 'MMC' ? 'M' : 'L'})`
          : '';
        const spec = `${item.diameterZone ? 'Ø' : ''}${fmtTol(item.toleranceMM)} ${resolved.displayUnit}${mc}`;
        const datums = item.datumRefs && item.datumRefs.length > 0
          ? item.datumRefs.map(d => d.toUpperCase()).join(' | ')
          : '-';
        pmiParts.push(
          `<text x="${(colStarts[0] + pw * colRatios[0] / 2).toFixed(2)}" y="${ty.toFixed(2)}" text-anchor="middle" font-family="sans-serif" font-size="${fs}" font-weight="700" fill="#0f172a">${xml(gdtGlyph(item.gdtKind))}</text>`,
          `<text x="${(colStarts[1] + 4).toFixed(2)}" y="${ty.toFixed(2)}" font-family="sans-serif" font-size="${fs}" fill="#0f172a">${xml(label)}</text>`,
          `<text x="${(colStarts[2] + 4).toFixed(2)}" y="${ty.toFixed(2)}" font-family="sans-serif" font-size="${fs}" font-weight="700" fill="#0f172a">${xml(spec)}</text>`,
          `<text x="${(colStarts[3] + pw * colRatios[3] / 2).toFixed(2)}" y="${ty.toFixed(2)}" text-anchor="middle" font-family="sans-serif" font-size="${fs}" font-weight="700" fill="#0f172a">${xml(datums)}</text>`,
          `<text x="${(colStarts[4] + 4).toFixed(2)}" y="${ty.toFixed(2)}" font-family="sans-serif" font-size="${fs}" fill="#334155">${xml(item.targetFace ?? '-')}</text>`,
        );
      } else {
        const sym = item.dimKind === 'diameter' ? 'Ø' : item.dimKind === 'radius' ? 'R' : 'L';
        const label = item.name || `${item.dimKind.toUpperCase()} SIZE`;
        const plus = item.plusToleranceMM !== undefined ? fmtTol(Math.abs(item.plusToleranceMM)) : null;
        const minus = item.minusToleranceMM !== undefined ? fmtTol(Math.abs(item.minusToleranceMM)) : plus;
        const tolPart = plus !== null ? ` +${plus}/-${minus}` : '';
        const spec = `${formatDisplayLength(item.nominalMM, resolved.displayUnit)}${tolPart}`;
        pmiParts.push(
          `<text x="${(colStarts[0] + pw * colRatios[0] / 2).toFixed(2)}" y="${ty.toFixed(2)}" text-anchor="middle" font-family="sans-serif" font-size="${fs}" font-weight="700" fill="#19573d">${xml(sym)}</text>`,
          `<text x="${(colStarts[1] + 4).toFixed(2)}" y="${ty.toFixed(2)}" font-family="sans-serif" font-size="${fs}" fill="#0f172a">${xml(label)}</text>`,
          `<text x="${(colStarts[2] + 4).toFixed(2)}" y="${ty.toFixed(2)}" font-family="sans-serif" font-size="${fs}" fill="#19573d">${xml(spec)}</text>`,
          `<text x="${(colStarts[3] + pw * colRatios[3] / 2).toFixed(2)}" y="${ty.toFixed(2)}" text-anchor="middle" font-family="sans-serif" font-size="${fs}" fill="#64748b">-</text>`,
          `<text x="${(colStarts[4] + 4).toFixed(2)}" y="${ty.toFixed(2)}" font-family="sans-serif" font-size="${fs}" fill="#334155">${xml(item.targetFace ?? '-')}</text>`,
        );
      }
    }
    parts.push(`<g data-role="pmi">${pmiParts.join('')}</g>`);
  }

  // 5. Balloon callouts
  if (layout.balloons.length) {
    parts.push(
      `<g data-role="balloons">${layout.balloons.map(b => renderSheetBalloonSvg(b, layout.sheetHeightMm, ppm)).join('')}</g>`,
    );
  }

  // 5b. Width-wrapped multi-line notes (#31005)
  if (resolved.notes.length) {
    const noteParts: string[] = [];
    for (const note of resolved.notes) {
      const targetView = note.viewId ? viewById.get(note.viewId) : undefined;
      const anchorMm: readonly [number, number] = targetView
        ? transformViewPoint(targetView, note.position)
        : note.position;
      const textHeightMm = resolveDimensionTextHeightMm(note.textHeightMm, 3.0);
      const lineSpacing = note.lineSpacing && note.lineSpacing > 0 ? note.lineSpacing : 1.35;
      const lines = wrapDrawingNoteLines(note.text, note.maxWidthMm, textHeightMm);
      const xPx = sx(anchorMm[0]);
      const yPx = sy(anchorMm[1]);
      const fontPx = textHeightMm * ppm;
      const dyPx = fontPx * lineSpacing;
      const anchorAttr = note.align === 'center' ? 'middle' : note.align === 'right' ? 'end' : 'start';
      const weightAttr = note.bold ? ' font-weight="700"' : '';
      const maxWAttr = note.maxWidthMm !== undefined ? ` data-max-width-mm="${note.maxWidthMm}"` : '';
      const idAttr = note.id ? ` data-note-id="${xml(note.id)}"` : '';
      const tspans = lines
        .map((line, idx) => `<tspan x="${xPx.toFixed(2)}" dy="${idx === 0 ? '0' : dyPx.toFixed(2)}">${xml(line || ' ')}</tspan>`)
        .join('');
      noteParts.push(
        `<text${idAttr}${maxWAttr} data-line-count="${lines.length}" x="${xPx.toFixed(2)}" y="${yPx.toFixed(2)}" text-anchor="${anchorAttr}" font-family="sans-serif" font-size="${fontPx.toFixed(1)}"${weightAttr} fill="#0f172a">${tspans}</text>`,
      );
    }
    parts.push(`<g data-role="notes">${noteParts.join('')}</g>`);
  }

  // 5c. Auxiliary, Stepped, Aligned & Broken-Out Section Callouts (#3449)
  if (resolved.sectionCallouts.length) {
    const compiled = compileSectionViewCallouts(resolved.sectionCallouts, layout.views);
    parts.push(sv_renderSectionCalloutsSvg(compiled, sx, sy, ppm));
  }

  // 5b. Shop-floor annotations (Hole Table, Bend Table, PCD Bolt Circles, Centermarks, Ordinate Dims, Revision Clouds) (#3448)
  const shopCompiled = compileShopAnnotations(resolved, layout);
  if (shopCompiled.lines.length || shopCompiled.circles.length || shopCompiled.arcs.length || shopCompiled.rects.length || shopCompiled.texts.length) {
    parts.push(sa_renderShopAnnotationsSvg(shopCompiled, sx, sy, ppm));
  }

  // 6. BOM Table
  if (layout.bomRect && resolved.bom.length) {
    const br = layout.bomRect;
    parts.push(renderBomTableSvgPx(sx(br.x), sy(br.y + br.height), br.width * ppm, br.height * ppm, resolved.bom, resolved.displayUnit));
  }

  // 7. Title block
  if (layout.titleBlockRect && resolved.titleBlock) {
    const tb = layout.titleBlockRect;
    const meta = resolved.titleBlock;
    const tx = sx(tb.x);
    const ty = sy(tb.y + tb.height);
    const tw = tb.width * ppm;
    const th = tb.height * ppm;
    const customRows = partitionTitleBlockCustomFields(meta.customFields);
    const totalRows = 4 + customRows.length;
    const rowH = th / totalRows;
    const tbParts: string[] = [
      `<rect x="${tx.toFixed(2)}" y="${ty.toFixed(2)}" width="${tw.toFixed(2)}" height="${th.toFixed(2)}" fill="#f8fafc" stroke="#1e2026" stroke-width="1.3"/>`,
      `<line x1="${tx.toFixed(2)}" y1="${(ty + rowH).toFixed(2)}" x2="${(tx + tw).toFixed(2)}" y2="${(ty + rowH).toFixed(2)}" stroke="#1e2026" stroke-width="1.0"/>`,
      `<line x1="${tx.toFixed(2)}" y1="${(ty + rowH * 2).toFixed(2)}" x2="${(tx + tw).toFixed(2)}" y2="${(ty + rowH * 2).toFixed(2)}" stroke="#475569" stroke-width="0.8"/>`,
      `<line x1="${tx.toFixed(2)}" y1="${(ty + rowH * 3).toFixed(2)}" x2="${(tx + tw).toFixed(2)}" y2="${(ty + rowH * 3).toFixed(2)}" stroke="#475569" stroke-width="0.8"/>`,
      `<text x="${(tx + 6).toFixed(2)}" y="${(ty + rowH * 0.68).toFixed(2)}" font-family="sans-serif" font-size="${(3.2 * ppm).toFixed(1)}" font-weight="700" fill="#0f172a">${xml(meta.title ?? 'ENGINEERING DRAWING')}</text>`,
      `<text x="${(tx + 6).toFixed(2)}" y="${(ty + rowH * 1.65).toFixed(2)}" font-family="sans-serif" font-size="${(2.2 * ppm).toFixed(1)}" fill="#334155">${xml(`PART NO: ${meta.partNumber ?? '-'}   |   REV: ${meta.revision ?? 'A'}   |   MAT: ${meta.material ?? '-'}`)}</text>`,
      `<text x="${(tx + 6).toFixed(2)}" y="${(ty + rowH * 2.65).toFixed(2)}" font-family="sans-serif" font-size="${(2.2 * ppm).toFixed(1)}" fill="#334155">${xml(`SCALE: ${layout.scaleLabel}   |   UNITS: ${resolved.displayUnit.toUpperCase()}   |   MASS: ${meta.massGrams !== undefined ? formatDisplayMass(meta.massGrams, resolved.displayUnit) : '-'}`)}</text>`,
      `<text x="${(tx + 6).toFixed(2)}" y="${(ty + rowH * 3.65).toFixed(2)}" font-family="sans-serif" font-size="${(2.0 * ppm).toFixed(1)}" fill="#475569">${xml(`${meta.organization ?? 'BaroCSS CAD'}   |   ${meta.author ?? ''}   |   ${meta.date ?? ''}`)}</text>`,
    ];
    // ISO 128 projection symbol in bottom-right of title block
    const sym = projectionSymbolGeometry(
      { x: tb.x + tb.width - 26, y: tb.y + 1.5, width: 24, height: Math.max(6, tb.height / totalRows - 1.5) },
      layout.projectionAngle,
    );
    const trapPts = sym.trapezoid.map(p => `${sx(p[0]).toFixed(2)},${sy(p[1]).toFixed(2)}`).join(' ');
    tbParts.push(
      `<polygon points="${trapPts}" fill="none" stroke="#334155" stroke-width="0.9"/>`,
      `<circle cx="${sx(sym.outerCircle.cx).toFixed(2)}" cy="${sy(sym.outerCircle.cy).toFixed(2)}" r="${(sym.outerCircle.r * ppm).toFixed(2)}" fill="none" stroke="#334155" stroke-width="0.9"/>`,
      `<circle cx="${sx(sym.innerCircle.cx).toFixed(2)}" cy="${sy(sym.innerCircle.cy).toFixed(2)}" r="${(sym.innerCircle.r * ppm).toFixed(2)}" fill="none" stroke="#334155" stroke-width="0.9"/>`,
    );
    parts.push(`<g data-role="title-block">${tbParts.join('')}</g>`);
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W.toFixed(0)}" height="${H.toFixed(0)}" viewBox="0 0 ${W.toFixed(0)} ${H.toFixed(0)}"><style>path{vector-effect:non-scaling-stroke}</style><rect width="100%" height="100%" fill="#ffffff"/>${parts.join('')}</svg>`;
}

/** CPU image, with antialiased lines and 64-step-per-turn arc samples. No DOM, GPU, or canvas. */
export async function renderPng(doc: ProjectionDocument, options: RenderOptions = {}): Promise<Uint8Array> {
  const { width, height, cells } = layout(doc, options, checkedProjectedFills), rgba = new Uint8ClampedArray(width * height * 4).fill(255);
  for (const cell of cells) {
    if (cell.fills?.length) rasterFillPolygons(rgba, width, height, cell.fills, cell.scale, cell.ox, cell.oy, cell.x, cell.y, cell.w, cell.h);
    else if (cell.rasterFills?.length) rasterFillMeshes(rgba, width, height, cell.rasterFills, cell.projection, cell.scale, cell.ox, cell.oy, cell.x, cell.y, cell.w, cell.h);
    const guides = faceGuideStrokes(cell.projection, cell.scale, options.faceGuideStyle);
    for (const visible of [false, true]) {
      if (!visible && options.hiddenLines !== true) continue;
      for (const edge of visible ? inkOrder(cell.projection.edges) : cell.projection.edges) for (const curve of inkCurves(edge, visible, guides)) {
        const points = curvePoints(curve), color = visible ? edge.faceGuide ? [111, 117, 128] : [30, 32, 38] : [150, 155, 165], lineWidth = visible && !edge.faceGuide ? 1.6 : 0.9;
        let phase = 0;
        for (let k = 0; k + 1 < points.length; k++) {
          const a = points[k], b = points[k + 1], x0 = cell.ox + a[0] * cell.scale, y0 = cell.oy - a[1] * cell.scale, x1 = cell.ox + b[0] * cell.scale, y1 = cell.oy - b[1] * cell.scale;
          phase = rasterSegment(rgba, width, height, x0, y0, x1, y1, lineWidth, color[0], color[1], color[2], visible ? 0 : 4, phase);
        }
      }
    }
    if (options.frameCells && cells.length > 1) {
      rasterSegment(rgba, width, height, cell.x + 0.5, cell.y + cell.h - 0.5, cell.x + cell.w - 0.5, cell.y + cell.h - 0.5, 1, 200, 200, 205, 0, 0);
      rasterSegment(rgba, width, height, cell.x + cell.w - 0.5, cell.y + 0.5, cell.x + cell.w - 0.5, cell.y + cell.h - 0.5, 1, 200, 200, 205, 0, 0);
    }
  }
  return encodePng(rgba, width, height);
}

function sv_renderSectionCalloutsSvg(
  compiled: CompiledSectionCallouts,
  sx: (xMm: number) => number,
  sy: (yMm: number) => number,
  ppm: number,
): string {
  const out: string[] = [];
  for (const ln of compiled.lines) {
    const sw = (ln.style === 'thick' ? 0.65 : 0.28) * ppm;
    const dash = ln.style === 'chain' ? ` stroke-dasharray="${(7 * ppm).toFixed(1)},${(1.8 * ppm).toFixed(1)},${(1.4 * ppm).toFixed(1)},${(1.8 * ppm).toFixed(1)}"` : '';
    out.push(
      `<line x1="${sx(ln.a[0]).toFixed(2)}" y1="${sy(ln.a[1]).toFixed(2)}" x2="${sx(ln.b[0]).toFixed(2)}" y2="${sy(ln.b[1]).toFixed(2)}" stroke="#0f172a" stroke-width="${sw.toFixed(2)}"${dash} stroke-linecap="round"/>`,
    );
  }
  for (const pl of compiled.polylines) {
    const pts = pl.points.map(p => `${sx(p[0]).toFixed(2)},${sy(p[1]).toFixed(2)}`).join(' ');
    const tag = pl.closed ? 'polygon' : 'polyline';
    const sw = (pl.style === 'thick' ? 0.55 : 0.3) * ppm;
    out.push(`<${tag} points="${pts}" fill="none" stroke="#0f172a" stroke-width="${sw.toFixed(2)}" stroke-linejoin="round"/>`);
  }
  for (const ar of compiled.arrows) {
    out.push(
      `<line x1="${sx(ar.tail[0]).toFixed(2)}" y1="${sy(ar.tail[1]).toFixed(2)}" x2="${sx(ar.tip[0]).toFixed(2)}" y2="${sy(ar.tip[1]).toFixed(2)}" stroke="#0f172a" stroke-width="${(0.35 * ppm).toFixed(2)}"/>`,
    );
    const headPts = `${sx(ar.tip[0]).toFixed(2)},${sy(ar.tip[1]).toFixed(2)} ${sx(ar.wingA[0]).toFixed(2)},${sy(ar.wingA[1]).toFixed(2)} ${sx(ar.wingB[0]).toFixed(2)},${sy(ar.wingB[1]).toFixed(2)}`;
    out.push(`<polygon points="${headPts}" fill="#0f172a"/>`);
  }
  for (const lb of compiled.labels) {
    const fontPx = lb.heightMm * ppm;
    out.push(
      `<text x="${sx(lb.position[0]).toFixed(2)}" y="${sy(lb.position[1]).toFixed(2)}" text-anchor="middle" dominant-baseline="central" font-family="sans-serif" font-size="${fontPx.toFixed(1)}" font-weight="700" fill="#0f172a">${xml(lb.text)}</text>`,
    );
  }
  return `<g data-role="section-callouts">${out.join('')}</g>`;
}
