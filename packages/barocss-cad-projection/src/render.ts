import type { BrepProjection, ProjectedCurve, ProjectedEdge } from '@barocss/cad';
import { isBreakLineEdge } from './break-view.js';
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
import { rasterFillMeshes, rasterFillPolygons, rasterSegment, type ProjectedRasterFillMesh } from './raster.js';
import {
  formatDisplayLength,
  resolveDimensionTextHeightMm,
  resolveLinearDrawingDimension,
  type DrawingDimension,
  type DrawingDisplayUnit,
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
  /** Default dimension text height in mm (clamped `[1, 50]`, default `3.5`). SVG scales 1 mm ≈ 3.4 px. */
  dimensionTextHeightMm?: number;
  /** Display unit for SVG dimension labels (`'mm'` default, or `'in'`). */
  displayUnit?: DrawingDisplayUnit;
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

function layout(doc: ProjectionDocument, options: RenderOptions) {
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
      ...(fills === undefined ? {} : { fills: checkedProjectedFills(fills) }),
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
): string {
  const textHeightMm = resolveDimensionTextHeightMm(dim.textHeightMm, sheetDimensionTextHeightMm);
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
    const label = linear.label ?? formatDisplayLength(linear.measuredModel, displayUnit);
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
  const label = dim.label ?? `${prefix}${formatDisplayLength(defaultVal, displayUnit)}`;
  const startPt: [number, number] = dim.kind === 'diameter' ? [c[0] - dx * rPx, c[1] - dy * rPx] : c;
  return `<g data-dimension="${xml(dim.kind)}" data-dimension-text-height-mm="${textHeightMm}">`
    + `<line x1="${startPt[0]}" y1="${startPt[1]}" x2="${leaderEnd[0]}" y2="${leaderEnd[1]}" stroke="#19573d" stroke-width="0.9"/>`
    + `<line x1="${leaderEnd[0]}" y1="${leaderEnd[1]}" x2="${landingX}" y2="${leaderEnd[1]}" stroke="#19573d" stroke-width="0.9"/>`
    + arrowSvg(rim, dx, dy, arrowLen)
    + `<text x="${landingX + (dx >= 0 ? 3 : -3)}" y="${leaderEnd[1] + fontPx * 0.35}" text-anchor="${dx >= 0 ? 'start' : 'end'}" font-family="sans-serif" font-size="${fontPx}" fill="#19573d">${xml(label)}</text>`
    + `</g>`;
}

/** SVG uses exact kernel arc geometry. Visibility and non-circular curves retain kernel accuracy limits. */
export function renderSvg(doc: ProjectionDocument, options: RenderOptions = {}): string {
  const base = layout(doc, options);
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
      const detailFillInk = renderFillInk(doc, parentCell.fills, detailScale, options.compactFills === true, semantic);
      const guides = faceGuideStrokes(built.projection, detailScale, options.faceGuideStyle);
      let dPaths = '';
      for (const visible of [false, true]) {
        if (!visible && options.hiddenLines !== true) continue;
        const ink = (visible ? inkOrder(built.projection.edges) : built.projection.edges)
          .flatMap(edge => inkCurves(edge, visible, guides).map(curve =>
            `<g data-edge="${xml(edge.name)}"${semantic ? edgeSemanticAttrs(edge, visible) : ''}${visible && edge.faceGuide ? ' stroke="#6f7580" stroke-width="0.9" stroke-linecap="round"' : visible && isBreakLineEdge(edge) ? ' stroke="#334155" stroke-width="1.0" stroke-linecap="round" stroke-linejoin="round"' : ''}>${curveSvg(curve)}</g>`))
          .join('');
        dPaths += `<g fill="none" stroke="${visible ? '#1e2026' : '#969ba5'}" stroke-width="${visible ? 1.6 : 0.9}"${visible ? '' : ' stroke-dasharray="4 4"'}>${ink}</g>`;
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
    const fillInk = renderFillInk(doc, cell.fills, cell.scale, options.compactFills === true, semantic);
    let paths = '';
    for (const visible of [false, true]) {
      if (!visible && options.hiddenLines !== true) continue;
      const ink = (visible ? inkOrder(cell.projection.edges) : cell.projection.edges).flatMap(edge => inkCurves(edge, visible, guides).map(curve => `<g data-edge="${xml(edge.name)}"${semantic ? edgeSemanticAttrs(edge, visible) : ''}${visible && edge.faceGuide ? ' stroke="#6f7580" stroke-width="0.9" stroke-linecap="round"' : visible && isBreakLineEdge(edge) ? ' stroke="#334155" stroke-width="1.0" stroke-linecap="round" stroke-linejoin="round"' : ''}>${curveSvg(curve)}</g>`)).join('');
      paths += `<g fill="none" stroke="${visible ? '#1e2026' : '#969ba5'}" stroke-width="${visible ? 1.6 : 0.9}"${visible ? '' : ' stroke-dasharray="4 4"'}>${ink}</g>`;
    }
    const callouts = calloutsByView.get(cell.id)?.join('') ?? '';
    const defaultViewId = base.cells[0]?.id;
    const cellDims = options.dimensions?.filter(d => (d.viewId ?? defaultViewId) === cell.id) ?? [];
    const dimTextHeightMm = resolveDimensionTextHeightMm(options.dimensionTextHeightMm);
    const dimUnit: DrawingDisplayUnit = options.displayUnit ?? 'mm';
    const dimsSvg = cellDims.length > 0
      ? `<g data-role="dimensions" data-dimension-text-height-mm="${dimTextHeightMm}">${cellDims.map(d => renderSvgDimension(cell, d, dimUnit, dimTextHeightMm)).join('')}</g>`
      : '';
    const frameSvg = options.frameCells && base.cells.length > 1
      ? `<rect class="cell-frame" x="${cell.x + 0.5}" y="${cell.y + 0.5}" width="${cell.w - 1}" height="${cell.h - 1}" fill="none" stroke="#c8c8cd" stroke-width="1"/>`
      : '';
    const labelText = DEFAULT_VIEW_LABELS[cell.id] ?? cell.id.toUpperCase();
    const labelSvg = options.viewLabels
      ? `<text class="view-label" data-view-label="${xml(cell.id)}" x="${cell.x + 12}" y="${cell.y + 20}" font-family="sans-serif" font-size="12" font-weight="600" fill="#475569">${xml(labelText)}</text>`
      : '';
    return `<g data-view="${xml(cell.id)}" transform="translate(${cell.ox} ${cell.oy}) scale(${cell.scale} ${-cell.scale})">${fillInk}${paths}</g>${callouts}${dimsSvg}${frameSvg}${labelSvg}`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${svgWidth}" height="${svgHeight}" viewBox="0 0 ${svgWidth} ${svgHeight}"><style>path{vector-effect:non-scaling-stroke}</style><rect width="100%" height="100%" fill="white"/>${groups}${detailGroups.join('')}</svg>`;
}

/** CPU image, with antialiased lines and 64-step-per-turn arc samples. No DOM, GPU, or canvas. */
export async function renderPng(doc: ProjectionDocument, options: RenderOptions = {}): Promise<Uint8Array> {
  const { width, height, cells } = layout(doc, options), rgba = new Uint8ClampedArray(width * height * 4).fill(255);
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
