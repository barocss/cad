import {
  projectBrepHiddenLines,
  type Brep,
  type BrepProjection,
  type HiddenLineView,
} from '@barocss/cad';
import { curvePoints } from './curves.js';
import { preparedMeshFor } from './fill-visibility.js';
import { encodePng } from './png.js';
import { rasterDepthTriangle, rasterSegment } from './raster.js';
import { VIEW_IDS, viewsFor, type Orientation, type ViewId } from './views.js';
import type { ProjectionCamera } from './project.js';

export type InspectionShading = 'none' | 'flat' | 'shaded';
export type InspectionLabelMode = 'faces' | 'edges' | 'both' | 'none';

export interface InspectionFaceMeta {
  readonly name: string;
  readonly aliases?: readonly string[];
}

export interface InspectionMesh {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
  readonly faces: readonly InspectionFaceMeta[];
  /** Face index per vertex (matching DisplayMesh.faceOfVertex), or omitted when faceRanges is supplied. */
  readonly faceOfVertex?: ArrayLike<number>;
  /** Explicit triangle index ranges per face (matching tessellateBrep output). */
  readonly faceRanges?: readonly { readonly faceIndex: number; readonly indexOffset: number; readonly indexCount: number }[];
}

export interface InspectionViewInput {
  readonly id: string;
  readonly view: HiddenLineView;
  readonly projection?: BrepProjection;
}

export interface InspectionOptions {
  /** Custom view specs. When omitted, uses camera (if set) or standard 4-view sheet. */
  readonly views?: readonly InspectionViewInput[];
  /** Single custom orthographic camera (mutually exclusive with views). */
  readonly camera?: ProjectionCamera;
  /** Standard orientation ('y-' default, 'y+' for opposite four-view). */
  readonly orientation?: Orientation;
  /** Optional display view ID remapping (e.g. front->back, right->left for opposite sheets). */
  readonly viewLabels?: Readonly<Record<string, string>>;
  /** Pixel size of each cell. Default: 500 (so 2x2 sheet = 1000x1000). */
  readonly cellSize?: number;
  /** Margin inside each cell in pixels. Default: 28. */
  readonly padding?: number;
  /** Draw thin dashed hidden lines beneath visible outlines. Default: true. */
  readonly hiddenLines?: boolean;
  /** Face fill mode: 'none' (wireframe), 'flat' (uniform light gray), 'shaded' (normal-based CPU shading). Default: 'flat'. */
  readonly shading?: InspectionShading;
  /** Set-of-Mark label overlay mode. Default: 'faces'. */
  readonly labels?: InspectionLabelMode;
  /** Minimum visible pixels required to place a face Set-of-Mark badge. Default: 60. */
  readonly labelMinPixels?: number;
  /** Minimum projected screen length (px) to place an edge Set-of-Mark badge. Default: 22. */
  readonly edgeLabelMinPixels?: number;
  /** Face names/aliases to highlight in red tint and ring their labels. */
  readonly highlightFaces?: readonly string[];
  /** Edge names to highlight in red stroke and ring their labels. */
  readonly highlightEdges?: readonly string[];
  /** HLR / tessellation curve quality when auto-tessellating B-reps. Default: 12. */
  readonly segmentsPerQuarter?: number;
  /** Draw thin gray separator borders around cells in multi-view layouts. Default: true. */
  readonly frameCells?: boolean;
  /** Optional prefixes for multi-body B-rep edge names. */
  readonly prefixes?: readonly string[];
  /** Optional clipping plane in 3D world space: keeps points with dot(p, normal) <= offset. */
  readonly clipPlane?: { readonly normal: readonly [number, number, number]; readonly offset: number };
}

export interface InspectionViewStats {
  readonly visibleFaces: string[];
  readonly visibleEdges: string[];
  readonly mmPerPx: number;
}

export interface InspectionResult {
  readonly png: Uint8Array;
  readonly width: number;
  readonly height: number;
  /** Face Set-of-Mark legend: badge number ("1", "2", ...) -> face name. */
  readonly legend: Record<string, string>;
  /** Edge Set-of-Mark legend: badge ("E1", "E2", ...) -> edge name. */
  readonly edgeLegend: Record<string, string>;
  readonly views: Record<string, InspectionViewStats>;
  readonly notes: string[];
}

/** 3 × 5 bitmap font for digits 0-9 and uppercase 'E' (index 10). */
const GLYPHS: Record<string, readonly number[]> = {
  '0': [7, 5, 5, 5, 7],
  '1': [2, 6, 2, 2, 7],
  '2': [7, 1, 7, 4, 7],
  '3': [7, 1, 7, 1, 7],
  '4': [5, 5, 7, 1, 1],
  '5': [7, 4, 7, 1, 7],
  '6': [7, 4, 7, 5, 7],
  '7': [7, 1, 1, 1, 1],
  '8': [7, 5, 7, 5, 7],
  '9': [7, 5, 7, 1, 7],
  E: [7, 4, 7, 4, 7],
};

function blendPixel(img: Uint8ClampedArray, W: number, H: number, x: number, y: number, r: number, g: number, b: number, a: number): void {
  if (x < 0 || y < 0 || x >= W || y >= H || a <= 0) return;
  const i = (y * W + x) * 4;
  const k = a < 1 ? a : 1;
  img[i] = img[i] * (1 - k) + r * k;
  img[i + 1] = img[i + 1] * (1 - k) + g * k;
  img[i + 2] = img[i + 2] * (1 - k) + b * k;
}

function drawBadge(
  img: Uint8ClampedArray,
  W: number,
  H: number,
  x: number,
  y: number,
  text: string,
  rimR: number,
  rimG: number,
  rimB: number,
  bgR = 255,
  bgG = 255,
  bgB = 255,
): void {
  const S = 2;
  const w = text.length * 4 * S + S;
  const h = 5 * S + 2 * S;
  const x0 = Math.round(x - w / 2);
  const y0 = Math.round(y - h / 2);
  for (let yy = -1; yy <= h; yy++) {
    for (let xx = -1; xx <= w; xx++) {
      const rim = yy === -1 || xx === -1 || yy === h || xx === w;
      if (rim) blendPixel(img, W, H, x0 + xx, y0 + yy, rimR, rimG, rimB, 1);
      else blendPixel(img, W, H, x0 + xx, y0 + yy, bgR, bgG, bgB, 1);
    }
  }
  for (let c = 0; c < text.length; c++) {
    const g = GLYPHS[text[c]];
    if (!g) continue;
    for (let row = 0; row < 5; row++) {
      for (let col = 0; col < 3; col++) {
        if (g[row] & (4 >> col)) {
          for (let sy = 0; sy < S; sy++) {
            for (let sx = 0; sx < S; sx++) {
              blendPixel(img, W, H, x0 + S + c * 4 * S + col * S + sx, y0 + S + row * S + sy, 20, 20, 20, 1);
            }
          }
        }
      }
    }
  }
}

/** Chamfer (1, √2) distance transform on an arbitrary-sized ID buffer (re-entrant). */
function computeDistanceTransform(ids: Int32Array, dist: Float32Array, W: number, H: number): void {
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      const k = row + x;
      const f = ids[k];
      dist[k] =
        f < 0 || x === 0 || y === 0 || x === W - 1 || y === H - 1 ||
        ids[k - 1] !== f || ids[k + 1] !== f || ids[k - W] !== f || ids[k + W] !== f
          ? 0
          : Infinity;
    }
  }
  for (let y = 1; y < H; y++) {
    const row = y * W;
    for (let x = 1; x < W - 1; x++) {
      const k = row + x;
      dist[k] = Math.min(dist[k], dist[k - 1] + 1, dist[k - W] + 1, dist[k - W - 1] + Math.SQRT2, dist[k - W + 1] + Math.SQRT2);
    }
  }
  for (let y = H - 2; y >= 0; y--) {
    const row = y * W;
    for (let x = W - 2; x >= 1; x--) {
      const k = row + x;
      dist[k] = Math.min(dist[k], dist[k + 1] + 1, dist[k + W] + 1, dist[k + W + 1] + Math.SQRT2, dist[k + W - 1] + Math.SQRT2);
    }
  }
}

function rasterShadedDepthTriangle(
  ids: Int32Array,
  depth: Float32Array,
  shade: Uint8Array | null,
  W: number,
  H: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  id: number,
  shadeVal: number,
): void {
  if (!shade) {
    rasterDepthTriangle(ids, depth, W, H, ax, ay, az, bx, by, bz, cx, cy, cz, id);
    return;
  }
  const xa = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
  const xb = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)));
  const ya = Math.max(0, Math.floor(Math.min(ay, by, cy)));
  const yb = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
  if (xa > xb || ya > yb) return;
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (Math.abs(area) < 1e-12) return;
  const positive = area > 0;
  for (let y = ya; y <= yb; y++) {
    const py = y + 0.5;
    const ayPy = ay - py, byPy = by - py, cyPy = cy - py;
    const row = y * W;
    for (let x = xa; x <= xb; x++) {
      const px = x + 0.5;
      const e0 = (bx - px) * cyPy - byPy * (cx - px);
      if (positive ? e0 < 0 : e0 > 0) continue;
      const e1 = (cx - px) * ayPy - cyPy * (ax - px);
      if (positive ? e1 < 0 : e1 > 0) continue;
      const w0 = e0 / area, w1 = e1 / area, w2 = 1 - w0 - w1;
      if (w2 < 0) continue;
      const z = w0 * az + w1 * bz + w2 * cz;
      const k = row + x;
      if (z > depth[k]) {
        depth[k] = z;
        ids[k] = id;
        shade[k] = shadeVal;
      }
    }
  }
}

function cameraToView(camera: ProjectionCamera): HiddenLineView {
  const tx = camera.position[0] - camera.target[0];
  const ty = camera.position[1] - camera.target[1];
  const tz = camera.position[2] - camera.target[2];
  const d = Math.hypot(tx, ty, tz);
  const ul = Math.hypot(camera.up[0], camera.up[1], camera.up[2]);
  if (!Number.isFinite(d) || d === 0 || !Number.isFinite(ul) || ul === 0) {
    throw new Error('Inspection camera position and target must differ, and up must be nonzero.');
  }
  return { toward: [tx / d, ty / d, tz / d], up: [camera.up[0] / ul, camera.up[1] / ul, camera.up[2] / ul] };
}

/** Build InspectionMesh descriptors from native B-reps using the shared WeakMap tessellation cache. */
export function inspectionMeshesFromBreps(
  breps: readonly Brep[],
  segmentsPerQuarter = 12,
  prefixes?: readonly string[],
): InspectionMesh[] {
  return breps.map((brep, bi) => {
    const prefix = prefixes?.[bi] ?? '';
    const { mesh } = preparedMeshFor(brep, segmentsPerQuarter);
    const faceById = new Map(brep.faces.map(f => [f.id, f]));
    const faces: InspectionFaceMeta[] = [];
    const faceRanges: { faceIndex: number; indexOffset: number; indexCount: number }[] = [];
    mesh.faces.forEach((mf, fi) => {
      const bf = faceById.get(mf.faceId);
      const primary = prefix + (bf?.name ?? mf.faceId);
      const aliases = bf?.name && bf.name !== mf.faceId ? [prefix + mf.faceId] : undefined;
      faces.push(aliases ? { name: primary, aliases } : { name: primary });
      faceRanges.push({ faceIndex: fi, indexOffset: mf.indexOffset, indexCount: mf.indexCount });
    });
    return { positions: mesh.positions, indices: mesh.indices, faces, faceRanges };
  });
}

function clipTriangleByPlane(
  p0: readonly [number, number, number],
  p1: readonly [number, number, number],
  p2: readonly [number, number, number],
  nx: number, ny: number, nz: number, offset: number,
): [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]][] {
  const pts = [p0, p1, p2];
  const d = pts.map(p => p[0] * nx + p[1] * ny + p[2] * nz - offset);
  const inside = d.map(v => v <= 1e-9);
  const count = (inside[0] ? 1 : 0) + (inside[1] ? 1 : 0) + (inside[2] ? 1 : 0);
  if (count === 0) return [];
  if (count === 3) return [[p0, p1, p2]];
  const poly: [number, number, number][] = [];
  for (let i = 0; i < 3; i++) {
    const j = (i + 1) % 3;
    const a = pts[i], b = pts[j], da = d[i], db = d[j];
    const inA = inside[i], inB = inside[j];
    if (inA) poly.push([a[0], a[1], a[2]]);
    if (inA !== inB) {
      const t = da / (da - db);
      poly.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
    }
  }
  if (poly.length === 3) return [[poly[0], poly[1], poly[2]]];
  if (poly.length === 4) return [[poly[0], poly[1], poly[2]], [poly[0], poly[2], poly[3]]];
  return [];
}

/**
 * Re-entrant Headless AI Visual Oracle renderer.
 * Renders 1–4 orthographic/isometric views with exact HLR edges, optional CPU shading,
 * Set-of-Mark face & edge labels, highlights, clip-plane preview, and structured legend metadata.
 * Zero module-global mutable buffers — safe for concurrent calls in Node/MCP/CI.
 */
export async function renderInspectionSheet(
  meshes: readonly InspectionMesh[],
  breps: readonly Brep[],
  options: InspectionOptions = {},
): Promise<InspectionResult> {
  const cellSize = options.cellSize ?? 500;
  const padding = options.padding ?? 28;
  const hiddenLines = options.hiddenLines ?? true;
  const shading: InspectionShading = options.shading ?? 'flat';
  const labelMode: InspectionLabelMode = options.labels ?? 'faces';
  const labelMinPixels = options.labelMinPixels ?? 60;
  const edgeLabelMinPixels = options.edgeLabelMinPixels ?? 22;
  const segmentsPerQuarter = options.segmentsPerQuarter ?? 12;
  const frameCells = options.frameCells ?? true;

  if (!Number.isInteger(cellSize) || cellSize < 64 || cellSize > 4096) {
    throw new Error('cellSize must be an integer between 64 and 4096.');
  }
  if (!Number.isFinite(padding) || padding < 0 || padding * 2 >= cellSize) {
    throw new Error('padding must leave a positive drawing area inside each cell.');
  }

  let viewSpecs: readonly InspectionViewInput[];
  if (options.views?.length) {
    viewSpecs = options.views;
  } else if (options.camera) {
    viewSpecs = [{ id: 'camera', view: cameraToView(options.camera) }];
  } else {
    const defs = viewsFor(options.orientation ?? 'y-');
    viewSpecs = VIEW_IDS.map((id: ViewId) => ({ id, view: defs[id] }));
  }
  if (!viewSpecs.length || viewSpecs.length > 4) {
    throw new Error('Inspection sheet supports between 1 and 4 views.');
  }

  const cols = viewSpecs.length === 1 ? 1 : 2;
  const rows = Math.ceil(viewSpecs.length / cols);
  const W = cols * cellSize;
  const H = rows * cellSize;

  const hotFaces = new Set(options.highlightFaces ?? []);
  const hotEdges = new Set(options.highlightEdges ?? []);

  const faceBase: number[] = [];
  let nFaces = 0;
  for (const m of meshes) {
    faceBase.push(nFaces);
    nFaces += m.faces.length;
  }
  const faceNames: string[] = new Array(nFaces);
  const hotFaceFlags = new Uint8Array(nFaces);
  meshes.forEach((m, bi) => {
    for (let f = 0; f < m.faces.length; f++) {
      const meta = m.faces[f];
      const idx = faceBase[bi] + f;
      faceNames[idx] = meta.name;
      hotFaceFlags[idx] = hotFaces.has(meta.name) || (meta.aliases?.some(a => hotFaces.has(a)) ?? false) ? 1 : 0;
    }
  });

  // Normalize clip plane if supplied.
  let clip: { nx: number; ny: number; nz: number; offset: number } | null = null;
  if (options.clipPlane) {
    const [nx, ny, nz] = options.clipPlane.normal;
    const nl = Math.hypot(nx, ny, nz);
    if (!Number.isFinite(nl) || nl === 0 || !Number.isFinite(options.clipPlane.offset)) {
      throw new Error('clipPlane requires a finite nonzero normal and finite offset.');
    }
    clip = { nx: nx / nl, ny: ny / nl, nz: nz / nl, offset: options.clipPlane.offset / nl };
  }

  // Per-call buffers (strictly re-entrant).
  const img = new Uint8ClampedArray(W * H * 4).fill(255);
  const ids = new Int32Array(cellSize * cellSize);
  const depth = new Float32Array(cellSize * cellSize);
  const shadeBuf = shading === 'shaded' ? new Uint8Array(cellSize * cellSize) : null;
  const dist = new Float32Array(cellSize * cellSize);

  const faceNumbers = new Map<string, number>();
  const edgeNumbers = new Map<string, number>();
  const outViews: Record<string, InspectionViewStats> = {};

  const labelFaces = labelMode === 'faces' || labelMode === 'both';
  const labelEdges = labelMode === 'edges' || labelMode === 'both';

  viewSpecs.forEach((spec, vi) => {
    const pr =
      spec.projection ??
      projectBrepHiddenLines(breps, spec.view, {
        segmentsPerQuarter,
        ...(options.prefixes ? { prefixes: options.prefixes } : {}),
      });
    const ox = (vi % cols) * cellSize;
    const oy = Math.floor(vi / cols) * cellSize;

    const spanX = Math.max(1e-9, pr.max[0] - pr.min[0]);
    const spanY = Math.max(1e-9, pr.max[1] - pr.min[1]);
    const scale = Math.min((cellSize - 2 * padding) / spanX, (cellSize - 2 * padding) / spanY);
    const cx = padding + (cellSize - 2 * padding - spanX * scale) / 2;
    const cy = padding + (cellSize - 2 * padding - spanY * scale) / 2;
    const X = (u: number) => cx + (u - pr.min[0]) * scale;
    const Y = (v: number) => cellSize - cy - (v - pr.min[1]) * scale;
    const mmPerPx = Math.round(1e4 / scale) / 1e4;

    const R = pr.right, U = pr.up, T = pr.toward;
    // Key light direction slightly angled relative to view direction for readable 3D curvature.
    const lx0 = T[0] * 0.8 + U[0] * 0.45 + R[0] * 0.35;
    const ly0 = T[1] * 0.8 + U[1] * 0.45 + R[1] * 0.35;
    const lz0 = T[2] * 0.8 + U[2] * 0.45 + R[2] * 0.35;
    const ll = Math.hypot(lx0, ly0, lz0) || 1;
    const lx = lx0 / ll, ly = ly0 / ll, lz = lz0 / ll;

    ids.fill(-1);
    depth.fill(-Infinity);
    if (shadeBuf) shadeBuf.fill(255);

    const emitTri = (
      p0: readonly [number, number, number],
      p1: readonly [number, number, number],
      p2: readonly [number, number, number],
      faceId: number,
    ) => {
      let sVal = 255;
      if (shadeBuf) {
        const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
        const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
        const nx = e1y * e2z - e1z * e2y;
        const ny = e1z * e2x - e1x * e2z;
        const nz = e1x * e2y - e1y * e2x;
        const nl = Math.hypot(nx, ny, nz);
        const ndotl = nl > 1e-12 ? Math.abs((nx * lx + ny * ly + nz * lz) / nl) : 0.85;
        sVal = Math.round((0.68 + 0.32 * ndotl) * 255);
      }
      const ax = X(p0[0] * R[0] + p0[1] * R[1] + p0[2] * R[2]);
      const ay = Y(p0[0] * U[0] + p0[1] * U[1] + p0[2] * U[2]);
      const az = p0[0] * T[0] + p0[1] * T[1] + p0[2] * T[2];
      const bx = X(p1[0] * R[0] + p1[1] * R[1] + p1[2] * R[2]);
      const by = Y(p1[0] * U[0] + p1[1] * U[1] + p1[2] * U[2]);
      const bz = p1[0] * T[0] + p1[1] * T[1] + p1[2] * T[2];
      const cxp = X(p2[0] * R[0] + p2[1] * R[1] + p2[2] * R[2]);
      const cyp = Y(p2[0] * U[0] + p2[1] * U[1] + p2[2] * U[2]);
      const cz = p2[0] * T[0] + p2[1] * T[1] + p2[2] * T[2];
      rasterShadedDepthTriangle(ids, depth, shadeBuf, cellSize, cellSize, ax, ay, az, bx, by, bz, cxp, cyp, cz, faceId, sVal);
    };

    if (shading !== 'none' || labelFaces) {
      meshes.forEach((m, bi) => {
        const P = m.positions, I = m.indices, base = faceBase[bi];
        const drawRange = (start: number, end: number, fixedFace?: number) => {
          for (let t = start; t < end; t += 3) {
            const ia = I[t] * 3, ib = I[t + 1] * 3, ic = I[t + 2] * 3;
            const fid = fixedFace !== undefined ? base + fixedFace : base + (m.faceOfVertex ? m.faceOfVertex[I[t]] : 0);
            const p0: [number, number, number] = [P[ia], P[ia + 1], P[ia + 2]];
            const p1: [number, number, number] = [P[ib], P[ib + 1], P[ib + 2]];
            const p2: [number, number, number] = [P[ic], P[ic + 1], P[ic + 2]];
            if (clip) {
              for (const tri of clipTriangleByPlane(p0, p1, p2, clip.nx, clip.ny, clip.nz, clip.offset)) {
                emitTri(tri[0], tri[1], tri[2], fid);
              }
            } else {
              emitTri(p0, p1, p2, fid);
            }
          }
        };
        if (m.faceRanges) {
          for (const fr of m.faceRanges) drawRange(fr.indexOffset, fr.indexOffset + fr.indexCount, fr.faceIndex);
        } else {
          drawRange(0, I.length);
        }
      });
    }

    const count = new Float64Array(nFaces);
    for (let y = 0; y < cellSize; y++) {
      const row = y * cellSize;
      for (let x = 0; x < cellSize; x++) {
        const k = row + x;
        const f = ids[k];
        if (f < 0) continue;
        count[f]++;
        if (shading === 'none') continue;
        const factor = shadeBuf ? shadeBuf[k] / 255 : 1;
        if (hotFaceFlags[f]) {
          blendPixel(img, W, H, ox + x, oy + y, Math.round(255 * factor), Math.round(205 * factor), Math.round(205 * factor), 1);
        } else {
          blendPixel(img, W, H, ox + x, oy + y, Math.round(236 * factor), Math.round(238 * factor), Math.round(242 * factor), 1);
        }
      }
    }

    // Draw edges: hidden first (thin, dashed), visible over them.
    const visibleEdges: string[] = [];
    const edgeAnchors: { name: string; x: number; y: number; len: number; hot: boolean }[] = [];

    for (const pass of [false, true]) {
      if (!pass && !hiddenLines) continue;
      for (const e of pr.edges) {
        const isHotEdge = pass && hotEdges.has(e.name);
        let bestLen = 0;
        let bestMidX = 0;
        let bestMidY = 0;
        let hasVisible = false;

        for (const piece of e.pieces) {
          if (piece.ink === false || piece.visible !== pass) continue;
          if (pass) hasVisible = true;
          const pts = curvePoints(piece.curve);
          let phase = 0;
          let pieceLen = 0;
          const segLens: number[] = [];
          for (let k = 0; k + 1 < pts.length; k++) {
            const sx0 = ox + X(pts[k][0]), sy0 = oy + Y(pts[k][1]);
            const sx1 = ox + X(pts[k + 1][0]), sy1 = oy + Y(pts[k + 1][1]);
            const segLen = Math.hypot(sx1 - sx0, sy1 - sy0);
            segLens.push(segLen);
            pieceLen += segLen;
            phase = pass
              ? rasterSegment(img, W, H, sx0, sy0, sx1, sy1, isHotEdge ? 2.4 : 1.6, isHotEdge ? 210 : 30, isHotEdge ? 32 : 32, isHotEdge ? 32 : 38, 0, phase)
              : rasterSegment(img, W, H, sx0, sy0, sx1, sy1, 0.9, 150, 155, 165, 4, phase);
          }
          if (pass && !e.faceGuide && pieceLen > bestLen) {
            bestLen = pieceLen;
            let acc = 0;
            const half = pieceLen / 2;
            for (let k = 0; k < segLens.length; k++) {
              if (acc + segLens[k] >= half && segLens[k] > 0) {
                const frac = (half - acc) / segLens[k];
                bestMidX = ox + X(pts[k][0] + (pts[k + 1][0] - pts[k][0]) * frac);
                bestMidY = oy + Y(pts[k][1] + (pts[k + 1][1] - pts[k][1]) * frac);
                break;
              }
              acc += segLens[k];
            }
          }
        }
        if (pass && hasVisible && !e.faceGuide) {
          if (!visibleEdges.includes(e.name)) visibleEdges.push(e.name);
          if (labelEdges && bestLen >= edgeLabelMinPixels) {
            edgeAnchors.push({ name: e.name, x: bestMidX, y: bestMidY, len: bestLen, hot: isHotEdge });
          }
        }
      }
    }

    // Face Set-of-Mark labels placed at deepest visible interior pixel.
    const visibleFaces: string[] = [];
    if (nFaces > 0) {
      if (labelFaces) computeDistanceTransform(ids, dist, cellSize, cellSize);
      const deepest = new Float64Array(nFaces).fill(-1);
      const at = new Int32Array(nFaces).fill(-1);
      const mx = new Float64Array(nFaces), my = new Float64Array(nFaces);
      const near = new Float64Array(nFaces).fill(Infinity);
      if (labelFaces) {
        for (let k = 0; k < cellSize * cellSize; k++) {
          const f = ids[k];
          if (f < 0) continue;
          mx[f] += k % cellSize;
          my[f] += Math.floor(k / cellSize);
          if (dist[k] > deepest[f]) deepest[f] = dist[k];
        }
        for (let k = 0; k < cellSize * cellSize; k++) {
          const f = ids[k];
          if (f < 0 || dist[k] < 0.85 * deepest[f]) continue;
          const d = (k % cellSize - mx[f] / count[f]) ** 2 + (Math.floor(k / cellSize) - my[f] / count[f]) ** 2;
          if (d < near[f]) {
            near[f] = d;
            at[f] = k;
          }
        }
      }
      for (let f = 0; f < nFaces; f++) {
        if (count[f] < 1) continue;
        const name = faceNames[f];
        if (!visibleFaces.includes(name)) visibleFaces.push(name);
        if (!labelFaces || count[f] < labelMinPixels || at[f] < 0) continue;
        if (!faceNumbers.has(name)) faceNumbers.set(name, faceNumbers.size + 1);
        const hot = hotFaces.has(name);
        drawBadge(
          img, W, H,
          ox + (at[f] % cellSize),
          oy + Math.floor(at[f] / cellSize),
          String(faceNumbers.get(name)!),
          hot ? 200 : 40, hot ? 30 : 40, hot ? 30 : 40,
        );
      }
    }

    // Edge Set-of-Mark labels (blue-rimmed E1, E2, ...) with simple screen-space de-overlap.
    if (labelEdges && edgeAnchors.length) {
      const placed: [number, number][] = [];
      for (const anchor of edgeAnchors) {
        if (placed.some(([px, py]) => Math.hypot(px - anchor.x, py - anchor.y) < 22)) continue;
        if (!edgeNumbers.has(anchor.name)) edgeNumbers.set(anchor.name, edgeNumbers.size + 1);
        const tag = `E${edgeNumbers.get(anchor.name)!}`;
        drawBadge(
          img, W, H, anchor.x, anchor.y, tag,
          anchor.hot ? 200 : 30, anchor.hot ? 30 : 90, anchor.hot ? 30 : 190,
          240, 247, 255,
        );
        placed.push([anchor.x, anchor.y]);
      }
    }

    if (frameCells && viewSpecs.length > 1) {
      rasterSegment(img, W, H, ox + 0.5, oy + cellSize - 0.5, ox + cellSize - 0.5, oy + cellSize - 0.5, 1, 200, 200, 205, 0, 0);
      rasterSegment(img, W, H, ox + cellSize - 0.5, oy + 0.5, ox + cellSize - 0.5, oy + cellSize - 0.5, 1, 200, 200, 205, 0, 0);
    }

    const viewKey = options.viewLabels?.[spec.id] ?? spec.id;
    outViews[viewKey] = { visibleFaces, visibleEdges, mmPerPx };
  });

  const png = await encodePng(img, W, H);
  const notes = [
    "edges by the kernel's exact hidden-line projection: solid visible, thin dashed hidden",
    `face fill (${shading}) and labels from display tessellation; faces under ${labelMinPixels} px are listed but not labelled`,
  ];
  if (clip) notes.push('raster surface preview clipped by inspection clipPlane (HLR edges remain uncut unless pre-split)');
  if (hotFaces.size) notes.push('highlighted faces filled red, their labels ringed red');
  if (hotEdges.size) notes.push('highlighted edges stroked red, their labels ringed red');

  return {
    png,
    width: W,
    height: H,
    legend: Object.fromEntries([...faceNumbers].map(([name, n]) => [String(n), name])),
    edgeLegend: Object.fromEntries([...edgeNumbers].map(([name, n]) => [`E${n}`, name])),
    views: outViews,
    notes,
  };
}

/** High-level convenience entry point to inspect native B-reps directly with zero external setup. */
export async function inspectBreps(breps: readonly Brep[], options: InspectionOptions = {}): Promise<InspectionResult> {
  if (!breps.length) throw new Error('There is no B-rep to inspect.');
  const meshes = inspectionMeshesFromBreps(breps, options.segmentsPerQuarter ?? 12, options.prefixes);
  return renderInspectionSheet(meshes, breps, options);
}
