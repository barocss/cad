import type { BrepProjection, ProjectedCurve, ProjectedEdge } from '@barocss/cad';
import type { ProjectionDocument } from './project.js';
import { curvePoints, validateCurve } from './curves.js';
import { encodePng } from './png.js';
import { rasterSegment, rasterFillPolygons, rasterFillMeshes, type ProjectedRasterFillMesh } from './raster.js';
import { checkedProjectedFills } from './fill-selection.js';
import { compactCoord, compactDecimalsForScale, compactFillPolygons } from './compact-fills.js';
export { compactFillPolygons } from './compact-fills.js';
import type { ProjectedFill } from './fill-visibility.js';
export type { ProjectedFill } from './fill-visibility.js';
import { faceGuideStrokes, type FaceGuideStyle } from './face-guide-strokes.js';
export type { FaceGuideStyle } from './face-guide-strokes.js';
export { rasterSegment, rasterDepthTriangle, rasterFillMeshes, type ProjectedRasterFillMesh, type ProjectedRasterFillFace } from './raster.js';
export {
  VIEW_IDS,
  VIEWS,
  viewsFor,
  ORIENTATIONS,
  AXONOMETRIC_VIEW_IDS,
  EXTENDED_VIEW_IDS,
  dimetricView,
  trimetricView,
  allViewsFor,
  isExtendedViewId,
  viewProjectionMatrix,
  type Orientation,
  type ViewId,
  type AxonometricViewId,
  type ExtendedViewId,
  type ViewProjectionMatrix,
} from './views.js';
export {
  clipSegmentToDisk,
  clipSegmentToRect,
  clipCurveToRegion,
  clipRingToRect,
  clipProjectionToRegion,
  createDetailView,
  detailRegionBounds,
  formatDetailScaleLabel,
  isRectDetailRegion,
  validateDetailRegion,
  type DetailShape,
  type DetailCircleRegion,
  type DetailRectRegion,
  type DetailRegion,
  type DetailViewOptions,
  type DetailViewResult,
} from './detail.js';
export { curvePoints } from './curves.js';
export { encodePng } from './png.js';
export type { Brep, BrepProjection, HiddenLineView, ProjectedCurve } from '@barocss/cad';
export { projectBreps, projectFourViews } from './project.js';
export type { FillMode, ProjectionCamera, ProjectionOptions, ProjectionDiagnostic, ProjectionDocument, ProjectionView, ProjectionFillSelection, FillSelectionReceipt } from './project.js';
export { projectGeometry, projectGeometryFourViews, ProjectionSceneError } from './scene.js';
export type { ProjectionItem, ProjectionTrimLoop, SceneProjectionOptions, ProjectionCoverage, ProjectionCoverageView, GeometryProjectionDocument, SceneFillSelection } from './scene-types.js';
export { projectionGeometryFromDirect, projectDirectGeometry, projectionGeometryFromModel, projectModel, ProjectionSourceError } from './direct.js';
export type { ProjectionDirectData, ProjectionDirectObject, ProjectionSourceIssue } from './direct.js';
export { explodedTextProjectionItems, projectExplodedText } from './text-curves.js';
export type { ExplodedTextProjectionItemsOptions, ExplodedTextProjectionItemsResult, ProjectExplodedTextResult } from './text-curves.js';
export { inspectBreps, inspectionMeshesFromBreps, renderInspectionSheet } from './inspect.js';
export type { InspectionFaceMeta, InspectionLabelMode, InspectionMesh, InspectionOptions, InspectionResult, InspectionShading, InspectionViewInput, InspectionViewStats } from './inspect.js';
export { renderVisualDiff } from './diff.js';
export type { VisualDiffOptions, VisualDiffResult, VisualDiffViewSummary } from './diff.js';
export { explodeBreps, explodeProjectionItems } from './explode.js';
export type { ExplodeOptions, ExplodedBrepsResult } from './explode.js';

import {
  createDetailView,
  detailRegionBounds,
  formatDetailScaleLabel,
  isRectDetailRegion,
  validateDetailRegion,
  type DetailRegion,
} from './detail.js';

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
  /** Default: 1000 × 1000 for four views; 500 × 500 for one. */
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
  /** Optional magnified detail views placed alongside the parent view(s). SVG only. */
  details?: readonly DetailRenderSpec[];
}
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
function layout(doc: ProjectionDocument, options: RenderOptions) {
  if (!doc.views.length || doc.views.length > 4) throw new Error('Render one to four projections.');
  const cols = doc.views.length === 1 ? 1 : 2, rows = Math.ceil(doc.views.length / cols);
  const width = options.width ?? cols * 500, height = options.height ?? rows * 500, padding = options.padding ?? 28;
  if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 8192) || width * height > 32000000) throw new Error('Image dimensions must be positive integers, at most 8192 per side and 32 million pixels.');
  const cw = width / cols, ch = height / rows;
  if (!Number.isFinite(padding) || padding < 0 || padding * 2 >= Math.min(cw, ch)) throw new Error('Padding must leave a positive drawing area in each cell.');
  const cells: Cell[] = doc.views.map(({ id, projection, fills, rasterFills }, i) => {
    const { min, max } = projection;
    if (![...min, ...max].every(Number.isFinite) || max.some((n, k) => n < min[k])) throw new Error('The projection has invalid bounds.');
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
  return { width, height, cells };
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
    const detailColW = Math.max(base.width / (doc.views.length === 1 ? 1 : 2), maxDetailWidth);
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
      const guides = faceGuideStrokes(built.projection, detailScale, options.faceGuideStyle);
      let dPaths = '';
      for (const visible of [false, true]) {
        if (!visible && options.hiddenLines !== true) continue;
        const ink = (visible ? inkOrder(built.projection.edges) : built.projection.edges)
          .flatMap(edge => inkCurves(edge, visible, guides).map(curve =>
            `<g data-edge="${xml(edge.name)}"${semantic ? edgeSemanticAttrs(edge, visible) : ''}${visible && edge.faceGuide ? ' stroke="#6f7580" stroke-width="0.9" stroke-linecap="round"' : ''}>${curveSvg(curve)}</g>`))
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
        `<g clip-path="url(#${clipId})">${dPaths}</g></g>` +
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
    const fillInk = cell.fills?.map(fill => {
      const fillMeta = semantic ? fillSemanticAttrs(doc, fill.color) : '';
      if (options.compactFills) {
        const merged = compactFillPolygons(fill.polygons);
        if (!merged.length) return '';
        const decimals = compactDecimalsForScale(cell.scale);
        const cPair = (p: readonly number[]) => `${compactCoord(p[0], decimals)} ${compactCoord(p[1], decimals)}`;
        return `<path${fillMeta} fill="${xml(fill.color)}" fill-rule="nonzero" stroke="none" d="${merged.map(polygon => `M${polygon.map(cPair).join('L')}Z`).join('')}"/>`;
      }
      return `<path${fillMeta} fill="${xml(fill.color)}" fill-rule="nonzero" stroke="none" d="${fill.polygons.map(polygon => `M ${polygon.map(pair).join(' L ')} Z`).join(' ')}"/>`;
    }).join('') ?? '';
    let paths = '';
    for (const visible of [false, true]) {
      if (!visible && options.hiddenLines !== true) continue;
      const ink = (visible ? inkOrder(cell.projection.edges) : cell.projection.edges).flatMap(edge => inkCurves(edge, visible, guides).map(curve => `<g data-edge="${xml(edge.name)}"${semantic ? edgeSemanticAttrs(edge, visible) : ''}${visible && edge.faceGuide ? ' stroke="#6f7580" stroke-width="0.9" stroke-linecap="round"' : ''}>${curveSvg(curve)}</g>`)).join('');
      paths += `<g fill="none" stroke="${visible ? '#1e2026' : '#969ba5'}" stroke-width="${visible ? 1.6 : 0.9}"${visible ? '' : ' stroke-dasharray="4 4"'}>${ink}</g>`;
    }
    const callouts = calloutsByView.get(cell.id)?.join('') ?? '';
    return `<g data-view="${xml(cell.id)}" transform="translate(${cell.ox} ${cell.oy}) scale(${cell.scale} ${-cell.scale})">${fillInk}${paths}</g>${callouts}`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${svgWidth}" height="${svgHeight}" viewBox="0 0 ${svgWidth} ${svgHeight}"><style>path{vector-effect:non-scaling-stroke}</style><rect width="100%" height="100%" fill="white"/>${groups}${detailGroups.join('')}</svg>`;
}
/** CPU image, with antialiased lines and 64-step-per-turn arc samples. No DOM, GPU, or canvas. */
export async function renderPng(doc: ProjectionDocument, options: RenderOptions = {}): Promise<Uint8Array> {
  const { width, height, cells } = layout(doc, options), rgba = new Uint8ClampedArray(width * height * 4).fill(255);
  for (const cell of cells) {
    if (cell.fills?.length) rasterFillPolygons(rgba, width, height, cell.fills, cell.scale, cell.ox, cell.oy);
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
  }
  return encodePng(rgba, width, height);
}
