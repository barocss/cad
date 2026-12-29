// The part as engineering views for an agent to look at (A2.3): front, top, right and isometric on one 2 × 2
// sheet, delegated to @barocss/cad-projection's re-entrant AI Visual Oracle (exact kernel hidden-line
// projection + Z-buffer face fill + Set-of-Mark face numbering and legend).
// Rendered only when asked, and cached by the model and the options.
import { projectBrepHiddenLines, type Brep, type BrepProjection } from '@barocss/cad';
import {
  encodePng as png,
  explodeBreps,
  rasterDepthTriangle,
  rasterSegment,
  renderInspectionSheet,
  renderVisualDiff,
  type InspectionLabelMode,
  type InspectionMesh,
  type InspectionShading,
  type VisualDiffViewSummary,
} from '@barocss/cad-projection';
import { withNode } from '../doc/graph';
import type { StudioDoc } from '../doc/types';
import { partBreps, type BodyResult, type EvalResult } from '../engine/evaluate';
import { bodyKeyFor } from '../doc/ids';
import { contentKey } from '../engine/evalMemo';
import { sha256Hex } from '../util/sha256';
import { refOf } from '../app/bodyRef';
import { viewsFor, VIEWS } from '../drawing/views';
import { VIEW_IDS, type ViewId, type XY } from '../drawing/types';
import type { DirectDisplay } from '../engine/direct';
import { loadDirect } from '../engine/directModule';
import { bodyMesh, type DisplayMesh } from '../engine/mesh';

const CELL = 500, MARGIN = 28, W = CELL * 2, H = CELL * 2;
const LAYOUT = 'one 1000 × 1000 PNG, four views: front (top left), top (top right), right (bottom left), isometric (bottom right); third-angle';
const OPPOSITE_LAYOUT = 'one 1000 × 1000 PNG, four views: back (top left), top (top right), left (bottom left), opposite isometric (bottom right); third-angle';
const OPPOSITE_VIEWS = viewsFor('y+');
const LABEL_MIN_PIXELS = 60;

const base64 = (bytes: Uint8Array) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

// ---- the sheet -----------------------------------------------------------------------------------------------
export interface ViewsResult {
  image: string;
  imageSha256: string;
  legend: Record<string, string>;
  edgeLegend?: Record<string, string>;
  views: Record<string, { visible_faces: string[]; visible_edges?: string[]; mm_per_px: number }>;
  layout: string;
  notes: string[];
  orientation?: 'opposite';
  labelMode?: InspectionLabelMode;
  exploded?: { factor: number; movedBodies: number };
}

export interface DiffViewOptions {
  orientation?: 'opposite';
  baseline: 'turnBase' | 'proposal';
  explode?: number;
}

export interface DiffSummary {
  changed: boolean;
  baseline: 'turnBase' | 'proposal';
  totalChangedPixels: number;
  changedPixelRatio: number;
  addedPixels: number;
  removedPixels: number;
  modifiedDepthPixels: number;
  unchangedPixels: number;
  addedFaces: string[];
  removedFaces: string[];
  views: Record<string, VisualDiffViewSummary>;
}

export interface DiffViewsResult {
  image: string;
  imageSha256: string;
  legend: Record<string, string>;
  views: Record<string, VisualDiffViewSummary>;
  layout: string;
  notes: string[];
  orientation?: 'opposite';
  exploded?: { factor: number; movedBodies: number };
  diff: DiffSummary;
}

const cache = new Map<string, { doc: WeakRef<StudioDoc>; bodies: WeakRef<readonly BodyResult[]>; result: ViewsResult }>();

/**
 * The views' hidden-line projections, kept for the last bodies (the same B-rep objects: the part unchanged, a
 * highlight or another label asked) — the projections do not depend on the highlight; PERF3 C16.
 */
let lastProjections: { breps: readonly Brep[]; byView: Map<string, BrepProjection> } | null = null;
function projectionOf(breps: readonly Brep[], id: ViewId, opposite: boolean): BrepProjection {
  const last = lastProjections;
  if (!last || last.breps.length !== breps.length || last.breps.some((b, i) => b !== breps[i])) {
    lastProjections = { breps: [...breps], byView: new Map() };
  }
  const byView = lastProjections!.byView;
  const key = opposite ? `opposite:${id}` : id;
  let pr = byView.get(key);
  if (!pr) {
    pr = projectBrepHiddenLines(breps, (opposite ? OPPOSITE_VIEWS : VIEWS)[id]);
    byView.set(key, pr);
  }
  return pr;
}

function fitCell(min: Readonly<XY>, max: Readonly<XY>) {
  const sx = (CELL - 2 * MARGIN) / Math.max(1e-9, max[0] - min[0]);
  const sy = (CELL - 2 * MARGIN) / Math.max(1e-9, max[1] - min[1]);
  const s = Math.min(sx, sy);
  const cx = MARGIN + ((CELL - 2 * MARGIN) - (max[0] - min[0]) * s) / 2;
  const cy = MARGIN + ((CELL - 2 * MARGIN) - (max[1] - min[1]) * s) / 2;
  return { X: (x: number) => cx + (x - min[0]) * s, Y: (y: number) => CELL - cy - (y - min[1]) * s, mm_per_px: Math.round(1e4 / s) / 1e4 };
}

function directProjection(items: readonly DirectDisplay[], { right, up, toward }: BrepProjection) {
  const min: XY = [Infinity, Infinity], max: XY = [-Infinity, -Infinity];
  const projected = items.map(({ positions }) => {
    const points = new Float64Array(positions.length);
    for (let i = 0; i < positions.length; i += 3) {
      const [x, y, z] = [positions[i], positions[i + 1], positions[i + 2]];
      const u = x * right[0] + y * right[1] + z * right[2], v = x * up[0] + y * up[1] + z * up[2];
      points[i] = u;
      points[i + 1] = v;
      points[i + 2] = x * toward[0] + y * toward[1] + z * toward[2];
      min[0] = Math.min(min[0], u);
      min[1] = Math.min(min[1], v);
      max[0] = Math.max(max[0], u);
      max[1] = Math.max(max[1], v);
    }
    return points;
  });
  return { projected, ...fitCell(min, max) };
}

/** Four orthographic views of the same surface tessellation and curve segments Studio draws (re-entrant). */
export async function renderDirectViews(doc: StudioDoc): Promise<(ViewsResult & { directObjects: Pick<DirectDisplay, 'id' | 'name' | 'kind'>[] }) | null> {
  const { directDisplay } = await loadDirect();
  const items = directDisplay(doc.direct).filter(({ kind, positions, indices }) =>
    positions.length >= 6 && positions.every(Number.isFinite) && (kind === 'curve' || !!indices?.length));
  if (!items.length) return null;
  const directObjects = items.map(({ id, name, kind }) => ({ id, name, kind }));
  const views: ViewsResult['views'] = {};
  const img = new Uint8ClampedArray(W * H * 4).fill(255);
  const ids = new Int32Array(CELL * CELL);
  const depth = new Float32Array(CELL * CELL);

  VIEW_IDS.forEach((id, v) => {
    const ox = (v % 2) * CELL, oy = Math.floor(v / 2) * CELL;
    const { projected, X, Y, mm_per_px } = directProjection(items, projectBrepHiddenLines([], VIEWS[id]));
    ids.fill(-1);
    depth.fill(-Infinity);
    items.forEach(({ indices }, index) => {
      if (!indices) return;
      const p = projected[index];
      for (let i = 0; i < indices.length; i += 3) {
        const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
        rasterDepthTriangle(ids, depth, CELL, CELL, X(p[a]), Y(p[a + 1]), p[a + 2], X(p[b]), Y(p[b + 1]), p[b + 2], X(p[c]), Y(p[c + 1]), p[c + 2], index);
      }
    });
    for (let y = 0; y < CELL; y++) {
      for (let x = 0; x < CELL; x++) {
        if (ids[y * CELL + x] >= 0) {
          const at = ((oy + y) * W + (ox + x)) * 4;
          img[at] = 171;
          img[at + 1] = 199;
          img[at + 2] = 228;
        }
      }
    }
    items.forEach(({ kind }, index) => {
      if (kind !== 'curve') return;
      const p = projected[index];
      for (let i = 0; i < p.length; i += 6) {
        rasterSegment(img, W, H, ox + X(p[i]), oy + Y(p[i + 1]), ox + X(p[i + 3]), oy + Y(p[i + 4]), 2, 23, 101, 125, 0, 0);
      }
    });
    rasterSegment(img, W, H, ox + 0.5, oy + CELL - 0.5, ox + CELL - 0.5, oy + CELL - 0.5, 1, 200, 200, 205, 0, 0);
    rasterSegment(img, W, H, ox + CELL - 0.5, oy + 0.5, ox + CELL - 0.5, oy + CELL - 0.5, 1, 200, 200, 205, 0, 0);
    views[id] = { visible_faces: [], mm_per_px };
  });
  const bytes = await png(img, W, H);
  return {
    image: base64(bytes),
    imageSha256: sha256Hex(bytes),
    legend: {},
    views,
    layout: LAYOUT,
    directObjects,
    notes: ['Orthographic review uses Studio display samples for shaded sheets and overlaid curve traces.'],
  };
}

export interface SolidViewOptions {
  highlight?: readonly string[];
  section?: { axis: 'x' | 'y' | 'z'; at: number };
  orientation?: 'opposite';
  labels?: InspectionLabelMode;
  explode?: number;
  shading?: InspectionShading;
}

export async function renderViews(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  evaluate: (doc: StudioDoc) => Promise<EvalResult | null>,
  options: SolidViewOptions = {},
): Promise<ViewsResult | string> {
  if (!bodies.length) return 'there is no body to show';
  const key = `${contentKey(doc)}\u0003${JSON.stringify(options)}`;
  const hit = cache.get(key);
  if (hit?.doc.deref() === doc && hit.bodies.deref() === bodies) return hit.result;
  let shown: readonly BodyResult[] = bodies, model = doc;
  if (options.section) {
    const { axis, at } = options.section, k = 'xyz'.indexOf(axis);
    const side = axis === 'y' ? 'positive' : 'negative';
    const kept = (b: BodyResult) => side === 'positive' ? b.mesh.bounds.min[k] >= at - 1e-6 : b.mesh.bounds.max[k] <= at + 1e-6;
    let probe = doc;
    const keep: string[] = [];
    for (const b of bodies) {
      if (b.mesh.bounds.min[k] < at - 1e-6 && b.mesh.bounds.max[k] > at + 1e-6) {
        probe = withNode(probe, { kind: 'split', parent: refOf(b), axis, at });
        keep.push(bodyKeyFor(probe.nodes, probe.nodes.length - 1, side));
      } else if (kept(b)) keep.push(b.key);
    }
    const r = await evaluate(probe);
    if (!r?.ok) return 'the section could not be cut';
    shown = r.bodies.filter(b => keep.includes(b.key));
    model = probe;
    if (!shown.length) return `nothing lies on the kept side of ${axis} = ${at}`;
  }
  if (!shown.length) return 'there is no body to show';
  const keys = new Set(shown.map(b => b.key));
  const breps: Brep[] = partBreps(model).filter(b => keys.has(b.key)).map(b => b.brep);
  const result = await paintSolidViews(shown.map(body => body.mesh), breps, options);
  cache.set(key, { doc: new WeakRef(doc), bodies: new WeakRef(bodies), result });
  if (cache.size > 8) cache.delete(cache.keys().next().value!);
  return result;
}

function translateMesh(mesh: DisplayMesh, offset: readonly [number, number, number]): DisplayMesh {
  if (offset[0] === 0 && offset[1] === 0 && offset[2] === 0) return mesh;
  const src = mesh.positions;
  const positions = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    positions[i] = src[i] + offset[0];
    positions[i + 1] = src[i + 1] + offset[1];
    positions[i + 2] = src[i + 2] + offset[2];
  }
  return { ...mesh, positions };
}

/** Paint already verified world-space solids. Both the fill and the hidden lines use these same bodies. */
export function renderPlacedViews(breps: readonly Brep[], orientation?: 'opposite'): Promise<ViewsResult> {
  return paintSolidViews(breps.map(brep => bodyMesh(brep, 0)), breps, { orientation });
}

async function paintSolidViews(meshes: readonly DisplayMesh[], breps: readonly Brep[], options: SolidViewOptions): Promise<ViewsResult> {
  const opposite = options.orientation === 'opposite';
  const viewDefs = opposite ? OPPOSITE_VIEWS : VIEWS;
  const labelMode: InspectionLabelMode = options.labels ?? 'faces';

  let effectiveBreps: readonly Brep[] = breps;
  let effectiveMeshes: readonly DisplayMesh[] = meshes;
  let explodedMeta: { factor: number; movedBodies: number } | undefined;
  if (options.explode !== undefined) {
    const exploded = explodeBreps(breps, { explodeFactor: options.explode });
    effectiveBreps = exploded.breps;
    effectiveMeshes = meshes.map((m, i) => translateMesh(m, exploded.offsets[i] ?? [0, 0, 0]));
    const movedBodies = exploded.offsets.filter(o => Math.hypot(o[0], o[1], o[2]) > 1e-9).length;
    explodedMeta = { factor: options.explode, movedBodies };
  }

  const inspectionMeshes: InspectionMesh[] = effectiveMeshes.map(m => ({
    positions: m.positions,
    indices: m.indices,
    faceOfVertex: m.faceOfVertex,
    faces: m.faces.map(face => {
      const display = face.name.split('+')[0];
      const name = face.nativePlaneName ?? display;
      return display !== name ? { name, aliases: [display] } : { name };
    }),
  }));

  const inspected = await renderInspectionSheet(inspectionMeshes, effectiveBreps, {
    views: VIEW_IDS.map((id: ViewId) => ({
      id,
      view: viewDefs[id],
      projection: projectionOf(effectiveBreps, id, opposite),
    })),
    ...(opposite ? { viewLabels: { front: 'back', right: 'left' } } : {}),
    cellSize: CELL,
    padding: MARGIN,
    hiddenLines: true,
    shading: options.shading ?? 'flat',
    labels: labelMode,
    labelMinPixels: LABEL_MIN_PIXELS,
    ...(options.highlight?.length ? { highlightFaces: options.highlight } : {}),
    frameCells: true,
  });

  const includeEdges = labelMode === 'edges' || labelMode === 'both';
  const out: ViewsResult['views'] = {};
  for (const [viewKey, stats] of Object.entries(inspected.views)) {
    out[viewKey] = {
      visible_faces: stats.visibleFaces,
      ...(includeEdges ? { visible_edges: stats.visibleEdges } : {}),
      mm_per_px: stats.mmPerPx,
    };
  }
  const hasHot = (options.highlight?.length ?? 0) > 0;
  return {
    image: base64(inspected.png),
    imageSha256: sha256Hex(inspected.png),
    legend: inspected.legend,
    ...(includeEdges ? { edgeLegend: inspected.edgeLegend } : {}),
    views: out,
    layout: opposite ? OPPOSITE_LAYOUT : LAYOUT,
    ...(opposite ? { orientation: 'opposite' as const } : {}),
    ...(options.labels !== undefined ? { labelMode } : {}),
    ...(explodedMeta ? { exploded: explodedMeta } : {}),
    notes: [
      "edges by the kernel's exact hidden-line projection: solid visible, thin dashed hidden",
      'face fill and labels from the display mesh (to its chord error); a face showing under 60 px is listed but not labelled',
      ...(options.section
        ? [`cut at ${options.section.axis} = ${options.section.at}, the side ${options.section.axis === 'y' ? 'beyond (y > at)' : `below (${options.section.axis} < at)`} kept: its cut faces look at the ${options.section.axis === 'y' ? 'front' : options.section.axis === 'x' ? 'right' : 'top'} view`]
        : []),
      ...(hasHot ? ['highlighted faces filled red, their labels ringed red'] : []),
      ...(options.labels !== undefined && options.labels !== 'faces'
        ? [`Set-of-Mark label mode: ${labelMode}${includeEdges ? ' (blue E1, E2, ... badges index edges in edgeLegend)' : ''}`]
        : []),
      ...(explodedMeta
        ? [`exploded view (factor ${explodedMeta.factor}, ${explodedMeta.movedBodies} ${explodedMeta.movedBodies === 1 ? 'body' : 'bodies'} separated)`]
        : []),
    ],
  };
}

/** Deterministic Before/After Visual Diff across the standard four-view sheet. */
export async function renderDiffViews(
  beforeBreps: readonly Brep[],
  afterBreps: readonly Brep[],
  options: DiffViewOptions,
): Promise<DiffViewsResult | string> {
  if (!beforeBreps.length && !afterBreps.length) return 'there is no body to diff';
  const opposite = options.orientation === 'opposite';

  let effectiveBefore: readonly Brep[] = beforeBreps;
  let effectiveAfter: readonly Brep[] = afterBreps;
  let explodedMeta: { factor: number; movedBodies: number } | undefined;
  if (options.explode !== undefined) {
    const afterExp = afterBreps.length ? explodeBreps(afterBreps, { explodeFactor: options.explode }) : null;
    const beforeExp = beforeBreps.length
      ? explodeBreps(beforeBreps, { explodeFactor: options.explode, ...(afterExp ? { center: afterExp.center } : {}) })
      : null;
    if (afterExp) effectiveAfter = afterExp.breps;
    if (beforeExp) effectiveBefore = beforeExp.breps;
    const movedAfter = afterExp ? afterExp.offsets.filter(o => Math.hypot(o[0], o[1], o[2]) > 1e-9).length : 0;
    const movedBefore = beforeExp ? beforeExp.offsets.filter(o => Math.hypot(o[0], o[1], o[2]) > 1e-9).length : 0;
    explodedMeta = { factor: options.explode, movedBodies: Math.max(movedAfter, movedBefore) };
  }

  const res = await renderVisualDiff(effectiveBefore, effectiveAfter, {
    orientation: opposite ? 'y+' : 'y-',
    cellSize: CELL,
    padding: MARGIN,
    hiddenLines: false,
  });

  const viewLabels: Record<string, string> = opposite ? { front: 'back', right: 'left' } : {};
  const mappedViews: Record<string, VisualDiffViewSummary> = {};
  for (const [k, v] of Object.entries(res.views)) {
    mappedViews[viewLabels[k] ?? k] = v;
  }
  const totalChangedPixels = res.addedPixels + res.removedPixels + res.modifiedDepthPixels;

  return {
    image: base64(res.png),
    imageSha256: sha256Hex(res.png),
    legend: {},
    views: mappedViews,
    layout: opposite ? OPPOSITE_LAYOUT : LAYOUT,
    ...(opposite ? { orientation: 'opposite' as const } : {}),
    ...(explodedMeta ? { exploded: explodedMeta } : {}),
    diff: {
      changed: totalChangedPixels > 0,
      baseline: options.baseline,
      totalChangedPixels,
      changedPixelRatio: res.changedPixelRatio,
      addedPixels: res.addedPixels,
      removedPixels: res.removedPixels,
      modifiedDepthPixels: res.modifiedDepthPixels,
      unchangedPixels: res.unchangedPixels,
      addedFaces: res.addedFaces,
      removedFaces: res.removedFaces,
      views: mappedViews,
    },
    notes: [
      'visual diff: green = added geometry, red = removed geometry, saturated green/red = depth change, light gray = unchanged',
      'dashed red = before visible edges, solid dark = after visible edges',
      ...(explodedMeta
        ? [`exploded view (factor ${explodedMeta.factor}, ${explodedMeta.movedBodies} ${explodedMeta.movedBodies === 1 ? 'body' : 'bodies'} separated)`]
        : []),
    ],
  };
}

export const encodePngBytes = png;

export type PictureViewId = 'front' | 'top' | 'right' | 'isometric' | 'back' | 'left' | 'opposite-isometric' | 'sheet';

const PICTURE_VIEW_SPEC_MAP: Readonly<Record<Exclude<PictureViewId, 'sheet'>, { readonly id: ViewId; readonly opposite: boolean; readonly label: string }>> = {
  front: { id: 'front', opposite: false, label: 'front' },
  top: { id: 'top', opposite: false, label: 'top' },
  right: { id: 'right', opposite: false, label: 'right' },
  isometric: { id: 'iso', opposite: false, label: 'isometric' },
  back: { id: 'front', opposite: true, label: 'back' },
  left: { id: 'right', opposite: true, label: 'left' },
  'opposite-isometric': { id: 'iso', opposite: true, label: 'opposite-isometric' },
};

export interface PictureCamera {
  readonly position: readonly [number, number, number];
  readonly target?: readonly [number, number, number];
  readonly up?: readonly [number, number, number];
}

export interface RenderPictureOptions {
  readonly view?: PictureViewId;
  readonly camera?: PictureCamera;
  readonly size?: number;
  readonly width?: number;
  readonly height?: number;
  readonly padding?: number;
  readonly fill?: number;
  readonly hiddenLines?: boolean;
  readonly shading?: InspectionShading;
}

export interface RenderPictureResult {
  png: Uint8Array;
  width: number;
  height: number;
  view: string;
  views: Record<string, { visible_faces: string[]; mm_per_px: number }>;
}

/**
 * Renders a clean unbadged raster silhouette + visible-edge view (or 2x2 sheet) for image comparison.
 * Re-uses @barocss/cad-projection's deterministic HLR + Z-buffer inspection rasterizer without badges.
 */
export async function renderPictureView(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  options: RenderPictureOptions = {},
): Promise<RenderPictureResult | string> {
  if (!bodies.length) return 'there is no body to render';
  const keys = new Set(bodies.map(b => b.key));
  const breps: Brep[] = partBreps(doc).filter(b => keys.has(b.key)).map(b => b.brep);
  if (!breps.length) return 'there is no B-rep body to render';

  const cellSize = options.size ?? CELL;
  const cellWidth = options.width ?? cellSize;
  const cellHeight = options.height ?? cellSize;
  const padding = options.padding ?? MARGIN;
  const fillOpt = options.fill !== undefined ? { fill: options.fill } : {};
  const hiddenLines = options.hiddenLines ?? false;
  const inspectionMeshes: InspectionMesh[] = bodies.map(b => ({
    positions: b.mesh.positions,
    indices: b.mesh.indices,
    faceOfVertex: b.mesh.faceOfVertex,
    faces: b.mesh.faces.map(face => {
      const display = face.name.split('+')[0];
      const name = face.nativePlaneName ?? display;
      return display !== name ? { name, aliases: [display] } : { name };
    }),
  }));

  const shading: InspectionShading = options.shading ?? 'flat';
  const viewChoice: PictureViewId = options.view ?? 'isometric';
  let inspected;
  if (options.camera) {
    inspected = await renderInspectionSheet(inspectionMeshes, breps, {
      camera: {
        position: options.camera.position,
        target: options.camera.target ?? [0, 0, 0],
        up: options.camera.up ?? [0, 0, 1],
      },
      cellSize,
      cellWidth,
      cellHeight,
      padding,
      ...fillOpt,
      hiddenLines,
      shading,
      labels: 'none',
      frameCells: false,
    });
  } else if (viewChoice === 'sheet') {
    inspected = await renderInspectionSheet(inspectionMeshes, breps, {
      views: VIEW_IDS.map((id: ViewId) => ({
        id,
        view: VIEWS[id],
        projection: projectionOf(breps, id, false),
      })),
      cellSize,
      cellWidth,
      cellHeight,
      padding,
      ...fillOpt,
      hiddenLines,
      shading,
      labels: 'none',
      frameCells: true,
    });
  } else {
    const spec = PICTURE_VIEW_SPEC_MAP[viewChoice];
    const defs = spec.opposite ? OPPOSITE_VIEWS : VIEWS;
    inspected = await renderInspectionSheet(inspectionMeshes, breps, {
      views: [{
        id: spec.label,
        view: defs[spec.id],
        projection: projectionOf(breps, spec.id, spec.opposite),
      }],
      cellSize,
      cellWidth,
      cellHeight,
      padding,
      ...fillOpt,
      hiddenLines,
      shading,
      labels: 'none',
      frameCells: false,
    });
  }

  const outViews: RenderPictureResult['views'] = {};
  for (const [k, v] of Object.entries(inspected.views)) {
    outViews[k] = { visible_faces: v.visibleFaces, mm_per_px: v.mmPerPx };
  }
  return {
    png: inspected.png,
    width: inspected.width,
    height: inspected.height,
    view: options.camera ? 'camera' : viewChoice,
    views: outViews,
  };
}
