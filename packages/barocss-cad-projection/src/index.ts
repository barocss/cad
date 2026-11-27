import { projectBrepHiddenLines, type Brep, type BrepProjection, type HiddenLineOptions, type HiddenLineView, type ProjectedCurve } from '@barocss/cad';
import { VIEW_IDS, viewsFor, type Orientation, type ViewId } from './views.js';
import { curvePoints, validateCurve } from './curves.js';
import { encodePng } from './png.js';
import { rasterSegment } from './raster.js';
export { rasterSegment } from './raster.js';
export { VIEW_IDS, VIEWS, viewsFor, ORIENTATIONS, type Orientation, type ViewId } from './views.js';
export { curvePoints } from './curves.js';
export { encodePng } from './png.js';
export type { Brep, BrepProjection, HiddenLineView, ProjectedCurve } from '@barocss/cad';

export interface ProjectionCamera {
  /** Orthographic viewing direction is position - target. Distance does not set zoom. */
  position: readonly [number, number, number];
  target: readonly [number, number, number];
  up: readonly [number, number, number];
}
export interface ProjectionOptions extends HiddenLineOptions {
  /** Select one standard/custom view. Omit for a single isometric view. */
  view?: ViewId | HiddenLineView;
  /** A custom orthographic camera. Cannot be combined with view. */
  camera?: ProjectionCamera;
  orientation?: Orientation;
}
export interface ProjectionDiagnostic { code: 'POLYLINE_APPROXIMATION'; view: string; edge: string; message: string }
export interface ProjectionDocument {
  /** Visibility uses sampled kernel occluders; exact SVG arcs do not imply exact visibility. */
  notes?: readonly string[];
  views: readonly { id: string; projection: BrepProjection }[];
  diagnostics: readonly ProjectionDiagnostic[];
}
/** Project one orthographic view. The default is isometric; the renderer auto-fits model bounds. */
export function projectBreps(breps: readonly Brep[], options: ProjectionOptions = {}): ProjectionDocument {
  if (options.camera !== undefined && options.view !== undefined) throw new Error('Choose camera or view, not both.');
  if (options.camera !== undefined) {
    const camera = options.camera;
    if (!camera || !validVector(camera.position) || !validVector(camera.target) || !validVector(camera.up)) throw new Error('Camera position, target, and up must be finite three-component vectors.');
    const toward: [number, number, number] = [camera.position[0] - camera.target[0], camera.position[1] - camera.target[1], camera.position[2] - camera.target[2]];
    const distance = Math.hypot(...toward), upLength = Math.hypot(...camera.up);
    if (!Number.isFinite(distance) || distance === 0 || !Number.isFinite(upLength) || upLength === 0) throw new Error('Camera position and target must differ, and up must be nonzero.');
    const direction: [number, number, number] = [toward[0] / distance, toward[1] / distance, toward[2] / distance];
    const up: [number, number, number] = [camera.up[0] / upLength, camera.up[1] / upLength, camera.up[2] / upLength];
    return projectSelected(breps, [{ id: 'camera', view: { toward: direction, up } }], options);
  }
  const id = options.view ?? 'iso';
  const selected = typeof id === 'string' ? { id, view: viewsFor(options.orientation)[id] } : { id: 'custom', view: id };
  return projectSelected(breps, [selected], options);
}
/** Explicit four-view inspection sheet: front, top, right, and isometric. */
export function projectFourViews(breps: readonly Brep[], options: Omit<ProjectionOptions, 'view' | 'camera'> = {}): ProjectionDocument {
  if ('view' in options || 'camera' in options) throw new Error('Four-view projection does not accept a single view or camera.');
  const defs = viewsFor(options.orientation);
  return projectSelected(breps, VIEW_IDS.map(id => ({ id, view: defs[id] })), options);
}
function validVector(value: unknown): value is readonly [number, number, number] {
  return Array.isArray(value) && value.length === 3 && value.every(n => typeof n === 'number' && Number.isFinite(n));
}
function projectSelected(breps: readonly Brep[], selected: readonly { id: string; view: HiddenLineView }[], options: HiddenLineOptions): ProjectionDocument {
  if (!breps.length) throw new Error('There is no B-rep to project.');
  if (options.segmentsPerQuarter !== undefined && (!Number.isInteger(options.segmentsPerQuarter) || options.segmentsPerQuarter < 1)) throw new Error('segmentsPerQuarter must be a positive integer.');
  const diagnostics: ProjectionDiagnostic[] = [];
  const views = selected.map(({ id, view }) => {
    if (!view || !validVector(view.toward) || !validVector(view.up) || !Number.isFinite(Math.hypot(...view.toward)) || Math.hypot(...view.toward) === 0 || !Number.isFinite(Math.hypot(...view.up)) || Math.hypot(...view.up) === 0) throw new Error('A view needs finite, nonzero toward and up directions.');
    const projection = projectBrepHiddenLines(breps, view, options);
    for (const edge of projection.edges) if (edge.pieces.some(p => p.curve.kind === 'polyline')) diagnostics.push({ code: 'POLYLINE_APPROXIMATION', view: id, edge: edge.name, message: 'The kernel supplies sampled polyline geometry for this edge or silhouette.' });
    return { id, projection };
  });
  return { views, diagnostics, notes: ['Visibility is computed by the kernel from tessellated faces and sampled curve probes.', 'Non-circular curves and general silhouettes can use tessellation-derived geometry.', 'SVG preserves analytic kernel arcs; PNG uses sampled arc strokes.'] };
}
export interface RenderOptions {
  /** Default: 1000 × 1000 for four views; 500 × 500 for one. */
  width?: number;
  height?: number;
  padding?: number;
  /** Include dashed hidden edges. Default: false. Projection data always retains them. */
  hiddenLines?: boolean;
}
interface Cell { id: string; projection: BrepProjection; x: number; y: number; scale: number; ox: number; oy: number }
function layout(doc: ProjectionDocument, options: RenderOptions) {
  if (!doc.views.length || doc.views.length > 4) throw new Error('Render one to four projections.');
  const cols = doc.views.length === 1 ? 1 : 2, rows = Math.ceil(doc.views.length / cols);
  const width = options.width ?? cols * 500, height = options.height ?? rows * 500, padding = options.padding ?? 28;
  if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 8192) || width * height > 32000000) throw new Error('Image dimensions must be positive integers, at most 8192 per side and 32 million pixels.');
  const cw = width / cols, ch = height / rows;
  if (!Number.isFinite(padding) || padding < 0 || padding * 2 >= Math.min(cw, ch)) throw new Error('Padding must leave a positive drawing area in each cell.');
  const cells: Cell[] = doc.views.map(({ id, projection }, i) => {
    const { min, max } = projection;
    if (![...min, ...max].every(Number.isFinite) || max.some((n, k) => n < min[k])) throw new Error('The projection has invalid bounds.');
    const dx = max[0] - min[0], dy = max[1] - min[1], scale = Math.min((cw - 2 * padding) / Math.max(1e-9, dx), (ch - 2 * padding) / Math.max(1e-9, dy));
    const x = (i % cols) * cw, y = Math.floor(i / cols) * ch;
    return { id, projection, x, y, scale, ox: x + (cw - dx * scale) / 2 - min[0] * scale, oy: y + (ch + dy * scale) / 2 + min[1] * scale };
  });
  return { width, height, cells };
}
const xml = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
const pair = (p: readonly number[]) => `${p[0]} ${p[1]}`;
/** Exact local SVG geometry for lines and affine circular arcs; polylines retain their samples. */
export function curveSvg(curve: ProjectedCurve): string {
  validateCurve(curve);
  if (curve.kind === 'line') return `<path d="M ${pair(curve.a)} L ${pair(curve.b)}"/>`;
  if (curve.kind === 'polyline') return curve.points.length ? `<path d="M ${curve.points.map(pair).join(' L ')}"/>` : '';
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
/** SVG uses exact kernel arc geometry. Visibility and non-circular curves retain kernel accuracy limits. */
export function renderSvg(doc: ProjectionDocument, options: RenderOptions = {}): string {
  const { width, height, cells } = layout(doc, options);
  const groups = cells.map(cell => {
    let paths = '';
    for (const visible of [false, true]) {
      if (!visible && options.hiddenLines !== true) continue;
      const ink = cell.projection.edges.flatMap(edge => edge.pieces.filter(p => p.ink !== false && p.visible === visible).map(p => `<g data-edge="${xml(edge.name)}">${curveSvg(p.curve)}</g>`)).join('');
      paths += `<g fill="none" stroke="${visible ? '#1e2026' : '#969ba5'}" stroke-width="${visible ? 1.6 : 0.9}"${visible ? '' : ' stroke-dasharray="4 4"'}>${ink}</g>`;
    }
    return `<g data-view="${xml(cell.id)}" transform="translate(${cell.ox} ${cell.oy}) scale(${cell.scale} ${-cell.scale})">${paths}</g>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><style>path{vector-effect:non-scaling-stroke}</style><rect width="100%" height="100%" fill="white"/>${groups}</svg>`;
}
/** CPU image, with antialiased lines and 64-step-per-turn arc samples. No DOM, GPU, or canvas. */
export async function renderPng(doc: ProjectionDocument, options: RenderOptions = {}): Promise<Uint8Array> {
  const { width, height, cells } = layout(doc, options), rgba = new Uint8ClampedArray(width * height * 4).fill(255);
  for (const cell of cells) for (const visible of [false, true]) {
    if (!visible && options.hiddenLines !== true) continue;
    for (const edge of cell.projection.edges) for (const piece of edge.pieces) {
      if (piece.ink === false || piece.visible !== visible) continue;
      const points = curvePoints(piece.curve), color = visible ? [30, 32, 38] : [150, 155, 165], lineWidth = visible ? 1.6 : 0.9;
      let phase = 0;
      for (let k = 0; k + 1 < points.length; k++) {
        const a = points[k], b = points[k + 1], x0 = cell.ox + a[0] * cell.scale, y0 = cell.oy - a[1] * cell.scale, x1 = cell.ox + b[0] * cell.scale, y1 = cell.oy - b[1] * cell.scale;
        phase = rasterSegment(rgba, width, height, x0, y0, x1, y1, lineWidth, color[0], color[1], color[2], visible ? 0 : 4, phase);
      }
    }
  }
  return encodePng(rgba, width, height);
}
