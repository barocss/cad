/**
 * Zero-dependency deterministic CPU software renderer for `@barocss/viewer`.
 *
 * Designed for GPU-less environments (cloud headless Chromium `--disable-gpu`,
 * VDI, CI visual/interaction verification, Node.js headless rendering) with:
 * - Float32 NDC Z-buffer ImageData triangle rasterizer (perspective & orthographic)
 * - Exact 3D half-space section-plane clipping (`dot(normal, p) - offset >= 0`)
 * - Body colors, face/body selection & hover highlights, translucent/ghost alpha pass, instances
 * - Depth-tested 2D Canvas vector edges, world grid, axes, and overlays
 * - Exact CPU raycast face picking (Möller–Trumbore) & Z-buffer-tested edge picking
 * - Structured `unsupportedFeatures` diagnostics for GPU-only surfaces
 */
import type {
  AddMeshOptions,
  ClipPlane,
  Environment,
  GeometryInput,
  Light,
  Mesh,
  SurfaceAnalysisOptions,
  Viewer as Core,
} from '@barocss/gpu/viewer';
import { resolveOrthoHalfHeight } from './camera-projection.js';

export type Vec3 = [number, number, number];
export type ReadVec3 = readonly [number, number, number];

export type ViewerBackendPreference = 'auto' | 'webgpu' | 'webgl2' | 'cpu';
export type CpuRenderDisplayMode = 'shaded-with-edges' | 'shaded' | 'wireframe' | 'hidden-lines-removed';

export interface CpuCameraInput {
  readonly projection?: 'perspective' | 'orthographic';
  readonly eye: ReadVec3;
  readonly target: ReadVec3;
  readonly up: ReadVec3;
  readonly fovY: number;
  readonly orthoHeight?: number;
  readonly near: number;
  readonly far: number;
}

export interface CpuClipPlane {
  readonly normal: ReadVec3;
  readonly offset: number;
}

export interface CpuInstanceInput {
  readonly id: string;
  /** Column-major 4×4 transform matrix (16 numbers). */
  readonly transform: ArrayLike<number>;
  readonly color?: ReadVec3;
  readonly opacity?: number;
  readonly hidden?: boolean;
  readonly selected?: boolean;
}

export interface CpuMeshInput {
  readonly id: string;
  readonly positions: ArrayLike<number>;
  readonly normals?: ArrayLike<number>;
  readonly indices?: ArrayLike<number>;
  /** Optional topology (`'triangles'` default, or `'lines'` for wireframe/curve segments). */
  readonly topology?: 'triangles' | 'lines';
  /** Optional per-vertex face index for face picking and face selection highlighting. */
  readonly faceOfVertex?: ArrayLike<number>;
  /** Optional flat edge segments `[ax,ay,az, bx,by,bz, ...]` for edge rendering and edge picking. */
  readonly edges?: ArrayLike<number>;
  /** Optional edge index per segment (length `edges.length / 6`). */
  readonly edgeIds?: ArrayLike<number>;
  readonly color?: ReadVec3;
  readonly opacity?: number;
  readonly ghost?: boolean;
  readonly hidden?: boolean;
  readonly unlit?: boolean;
  readonly doubleSided?: boolean;
  readonly pickable?: boolean;
  /** Optional column-major 4×4 model transform matrix (16 numbers). */
  readonly transform?: ArrayLike<number>;
  readonly instances?: readonly CpuInstanceInput[];
}

export interface CpuSelectionState {
  readonly selectedBodyIds?: ReadonlySet<string> | readonly string[];
  readonly selectedFaces?: readonly { readonly bodyId: string; readonly faceIndex: number }[];
  readonly hoverFace?: { readonly bodyId: string; readonly faceIndex: number } | null;
  readonly selectedEdges?: readonly { readonly bodyId: string; readonly edgeIndex: number }[];
  readonly hoverEdge?: { readonly bodyId: string; readonly edgeIndex: number } | null;
  readonly selectedInstanceIds?: ReadonlySet<string> | readonly string[];
}

export interface CpuGridOptions {
  readonly visible?: boolean;
  readonly extent?: number;
  readonly step?: number;
  readonly plane?: 'xy' | 'xz';
  readonly color?: ReadVec3;
  readonly showAxes?: boolean;
}

export interface CpuOverlayLines {
  readonly segments: ArrayLike<number>;
  readonly color: string;
  readonly width?: number;
  readonly opacity?: number;
  readonly dash?: readonly number[];
  readonly depthTest?: boolean;
}

export interface CpuOverlayPoints {
  readonly positions: ArrayLike<number>;
  readonly color?: string;
  readonly sizePx?: number;
  readonly opacity?: number;
}

export interface CpuOverlayLabels {
  readonly labels: readonly {
    readonly at: ReadVec3;
    readonly text: string;
    readonly offsetPx?: readonly [number, number];
  }[];
  readonly color: string;
  readonly opacity?: number;
}

export interface CpuPickFaceHit {
  readonly kind: 'face';
  readonly bodyId: string;
  readonly instanceId: string | null;
  readonly faceIndex: number;
  readonly triangleIndex: number;
  readonly distance: number;
  readonly point: Vec3;
  readonly normal: Vec3;
}

export interface CpuPickEdgeHit {
  readonly kind: 'edge';
  readonly bodyId: string;
  readonly instanceId: string | null;
  readonly edgeIndex: number;
  readonly segmentIndex: number;
  readonly distance: number;
  readonly screenDistancePx: number;
  readonly point: Vec3;
}

export type CpuPickHit = CpuPickFaceHit | CpuPickEdgeHit;

export interface CpuRasterBuffer {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8ClampedArray;
  readonly depth: Float32Array;
  readonly triangleCount: number;
  readonly lineCount: number;
}

export interface CpuSoftwareRendererOptions {
  readonly canvas?: HTMLCanvasElement | null;
  readonly width?: number;
  readonly height?: number;
  readonly background?: ReadVec3;
  readonly maxRasterPixels?: number;
  readonly displayMode?: CpuRenderDisplayMode;
  readonly grid?: CpuGridOptions;
  readonly lightDirection?: ReadVec3;
  readonly ambient?: number;
  readonly directional?: number;
  readonly selectionColor?: ReadVec3;
  readonly hoverColor?: ReadVec3;
  readonly edgeColor?: ReadVec3;
}

export const DEFAULT_CPU_MAX_RASTER_PIXELS = 1_600_000;
const MAX_CPU_CANVAS_DIM = 4096;
const DEFAULT_BG: ReadVec3 = Object.freeze([0.13, 0.15, 0.18]);
const DEFAULT_MESH_COLOR: ReadVec3 = Object.freeze([0.65, 0.72, 0.8]);
const DEFAULT_SELECTION_COLOR: ReadVec3 = Object.freeze([0.29, 0.62, 1.0]);
const DEFAULT_HOVER_COLOR: ReadVec3 = Object.freeze([0.55, 0.78, 1.0]);
const DEFAULT_EDGE_COLOR: ReadVec3 = Object.freeze([0.12, 0.14, 0.17]);
const DEFAULT_LIGHT_DIR: ReadVec3 = Object.freeze([-0.55, 0.72, 0.42]);
const IDENTITY_MAT4 = new Float32Array([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
]);

const VALID_BACKEND_PREFERENCES = new Set<string>(['auto', 'webgpu', 'webgl2', 'cpu']);

/**
 * Resolve a preferred render backend from an explicit override and/or URL query string
 * (`?renderer=cpu|webgl2|webgpu|auto`). Explicit non-`'auto'` values take precedence;
 * otherwise a valid `?renderer=` parameter wins before falling back to `'auto'`.
 */
export function resolvePreferredRendererBackend(
  options: {
    readonly explicit?: ViewerBackendPreference;
    readonly search?: string | null;
  } = {},
): ViewerBackendPreference {
  const { explicit } = options;
  if (explicit && explicit !== 'auto' && VALID_BACKEND_PREFERENCES.has(explicit)) {
    return explicit;
  }
  const rawSearch = options.search !== undefined
    ? options.search
    : (typeof globalThis !== 'undefined' && 'location' in globalThis
      ? (globalThis as { location?: { search?: string } }).location?.search ?? null
      : null);
  if (typeof rawSearch === 'string' && rawSearch.length > 0) {
    try {
      const params = new URLSearchParams(rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch);
      const val = params.get('renderer')?.trim().toLowerCase();
      if (val && VALID_BACKEND_PREFERENCES.has(val)) {
        return val as ViewerBackendPreference;
      }
    } catch {
      /* Ignore malformed query strings. */
    }
  }
  return explicit && VALID_BACKEND_PREFERENCES.has(explicit) ? explicit : 'auto';
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clampDim(v: number, fallback: number): number {
  if (!Number.isFinite(v) || v <= 0) return fallback;
  return Math.max(1, Math.min(MAX_CPU_CANVAS_DIM, Math.round(v)));
}

function toFloat32(values: ArrayLike<number>): Float32Array {
  if (values instanceof Float32Array) return values;
  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const v = Number(values[i]);
    out[i] = Number.isFinite(v) ? v : 0;
  }
  return out;
}

function toUint32(values: ArrayLike<number> | undefined, vertexCount: number): Uint32Array {
  if (values) {
    if (values instanceof Uint32Array) return values;
    const out = new Uint32Array(values.length);
    for (let i = 0; i < values.length; i++) out[i] = Number(values[i]) >>> 0;
    return out;
  }
  const out = new Uint32Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) out[i] = i;
  return out;
}

function mat4Multiply(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] =
        a[row] * b0 +
        a[4 + row] * b1 +
        a[8 + row] * b2 +
        a[12 + row] * b3;
    }
  }
  return out;
}

function lookAtMatrix(eye: ReadVec3, target: ReadVec3, up: ReadVec3): Float32Array {
  const safeEye: ReadVec3 = eye.every(Number.isFinite) ? eye : [0, 0, 6];
  const safeTarget: ReadVec3 = target.every(Number.isFinite) ? target : [0, 0, 0];
  const safeUp: ReadVec3 = up.every(Number.isFinite) ? up : [0, 1, 0];
  let zx = safeEye[0] - safeTarget[0];
  let zy = safeEye[1] - safeTarget[1];
  let zz = safeEye[2] - safeTarget[2];
  const zLen = Math.hypot(zx, zy, zz);
  if (!(Number.isFinite(zLen) && zLen > 1e-12)) {
    zx = 0; zy = 0; zz = 1;
  } else {
    zx /= zLen; zy /= zLen; zz /= zLen;
  }

  let xx = safeUp[1] * zz - safeUp[2] * zy;
  let xy = safeUp[2] * zx - safeUp[0] * zz;
  let xz = safeUp[0] * zy - safeUp[1] * zx;
  const xLen = Math.hypot(xx, xy, xz);
  if (!(Number.isFinite(xLen) && xLen > 1e-6)) {
    const refX = Math.abs(zx) < 0.9 ? 1 : 0;
    const refY = Math.abs(zx) < 0.9 ? 0 : 1;
    xx = refY * zz;
    xy = -refX * zz;
    xz = refX * zy - refY * zx;
    const fbLen = Math.hypot(xx, xy, xz) || 1;
    xx /= fbLen; xy /= fbLen; xz /= fbLen;
  } else {
    xx /= xLen; xy /= xLen; xz /= xLen;
  }

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  return new Float32Array([
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    -(xx * safeEye[0] + xy * safeEye[1] + xz * safeEye[2]),
    -(yx * safeEye[0] + yy * safeEye[1] + yz * safeEye[2]),
    -(zx * safeEye[0] + zy * safeEye[1] + zz * safeEye[2]),
    1,
  ]);
}

function perspectiveMatrix(fovYDeg: number, aspect: number, near: number, far: number): Float32Array {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const safeNear = Number.isFinite(near) ? Math.max(1e-4, near) : 0.01;
  const safeFar = Number.isFinite(far) ? Math.max(safeNear + 1e-3, far) : safeNear + 100;
  const safeFov = Number.isFinite(fovYDeg) ? Math.max(1, Math.min(175, fovYDeg)) : 45;
  const f = 1 / Math.tan((safeFov * Math.PI) / 360);
  const nf = 1 / (safeNear - safeFar);
  return new Float32Array([
    f / safeAspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (safeFar + safeNear) * nf, -1,
    0, 0, 2 * safeFar * safeNear * nf, 0,
  ]);
}

function orthographicMatrix(halfHeight: number, aspect: number, near: number, far: number): Float32Array {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const safeHalfH = Number.isFinite(halfHeight) && halfHeight > 1e-6 ? halfHeight : 1;
  const safeHalfW = safeHalfH * safeAspect;
  const safeNear = Number.isFinite(near) ? near : -1000;
  const safeFar = Number.isFinite(far) && far > safeNear + 1e-4 ? far : safeNear + 2000;
  const invDepth = 1 / (safeFar - safeNear);
  return new Float32Array([
    1 / safeHalfW, 0, 0, 0,
    0, 1 / safeHalfH, 0, 0,
    0, 0, -2 * invDepth, 0,
    0, 0, -(safeFar + safeNear) * invDepth, 1,
  ]);
}

function buildViewProj(camera: CpuCameraInput, aspect: number): {
  readonly view: Float32Array;
  readonly proj: Float32Array;
  readonly vp: Float32Array;
  readonly basis: {
    readonly eye: Vec3;
    readonly right: Vec3;
    readonly up: Vec3;
    readonly forward: Vec3;
    readonly halfHeight: number;
    readonly halfWidth: number;
    readonly isOrtho: boolean;
  };
} {
  const view = lookAtMatrix(camera.eye, camera.target, camera.up);
  const dx = camera.eye[0] - camera.target[0];
  const dy = camera.eye[1] - camera.target[1];
  const dz = camera.eye[2] - camera.target[2];
  const dist = Math.max(1e-4, Math.hypot(dx, dy, dz));
  const isOrtho = camera.projection === 'orthographic';
  const halfHeight = isOrtho
    ? resolveOrthoHalfHeight(camera.fovY, dist, camera.orthoHeight)
    : Math.tan((Math.max(1, Math.min(175, Number.isFinite(camera.fovY) ? camera.fovY : 45)) * Math.PI) / 360);
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const proj = isOrtho
    ? orthographicMatrix(halfHeight, safeAspect, camera.near, camera.far)
    : perspectiveMatrix(camera.fovY, safeAspect, camera.near, camera.far);
  const vp = mat4Multiply(proj, view);
  return {
    view,
    proj,
    vp,
    basis: {
      eye: [camera.eye[0], camera.eye[1], camera.eye[2]],
      right: [view[0], view[4], view[8]],
      up: [view[1], view[5], view[9]],
      forward: [-view[2], -view[6], -view[10]],
      halfHeight,
      halfWidth: halfHeight * safeAspect,
      isOrtho,
    },
  };
}

function transformPoint(m: Float32Array, x: number, y: number, z: number): Vec3 {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

function projectToScreen(
  vp: Float32Array,
  p: ReadVec3,
  width: number,
  height: number,
): { readonly sx: number; readonly sy: number; readonly ndcZ: number; readonly clipW: number } {
  const x = p[0], y = p[1], z = p[2];
  const cx = vp[0] * x + vp[4] * y + vp[8] * z + vp[12];
  const cy = vp[1] * x + vp[5] * y + vp[9] * z + vp[13];
  const cz = vp[2] * x + vp[6] * y + vp[10] * z + vp[14];
  const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
  const invW = Math.abs(cw) > 1e-8 ? 1 / cw : 1;
  return {
    sx: (cx * invW * 0.5 + 0.5) * width,
    sy: (0.5 - cy * invW * 0.5) * height,
    ndcZ: cz * invW,
    clipW: cw,
  };
}

/** Exact Sutherland–Hodgman half-space clip of a 3D triangle against `dot(normal, p) - offset >= 0`. */
function clipTriangleAgainstPlane(
  a: Vec3,
  b: Vec3,
  c: Vec3,
  plane: CpuClipPlane,
): readonly [Vec3, Vec3, Vec3][] {
  const nx = plane.normal[0], ny = plane.normal[1], nz = plane.normal[2];
  const off = plane.offset;
  const da = a[0] * nx + a[1] * ny + a[2] * nz - off;
  const db = b[0] * nx + b[1] * ny + b[2] * nz - off;
  const dc = c[0] * nx + c[1] * ny + c[2] * nz - off;
  if (da >= 0 && db >= 0 && dc >= 0) return [[a, b, c]];
  if (da < 0 && db < 0 && dc < 0) return [];
  const poly: Vec3[] = [a, b, c];
  const dists = [da, db, dc];
  const out: Vec3[] = [];
  for (let i = 0; i < 3; i++) {
    const j = (i + 1) % 3;
    const di = dists[i];
    const dj = dists[j];
    const pi = poly[i];
    const pj = poly[j];
    if (di >= 0) out.push(pi);
    if ((di >= 0) !== (dj >= 0)) {
      const t = di / (di - dj);
      out.push([
        pi[0] + (pj[0] - pi[0]) * t,
        pi[1] + (pj[1] - pi[1]) * t,
        pi[2] + (pj[2] - pi[2]) * t,
      ]);
    }
  }
  if (out.length === 3) return [[out[0], out[1], out[2]]];
  if (out.length === 4) return [[out[0], out[1], out[2]], [out[0], out[2], out[3]]];
  return [];
}

function clipSegmentAgainstPlane(a: Vec3, b: Vec3, plane: CpuClipPlane): readonly [Vec3, Vec3] | null {
  const nx = plane.normal[0], ny = plane.normal[1], nz = plane.normal[2];
  const off = plane.offset;
  const da = a[0] * nx + a[1] * ny + a[2] * nz - off;
  const db = b[0] * nx + b[1] * ny + b[2] * nz - off;
  if (da >= 0 && db >= 0) return [a, b];
  if (da < 0 && db < 0) return null;
  const t = da / (da - db);
  const mid: Vec3 = [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
  return da >= 0 ? [a, mid] : [mid, b];
}

function mixRgb(a: ReadVec3, b: ReadVec3, t: number): Vec3 {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function rasterizeTriangle(
  rgba: Uint8ClampedArray,
  depth: Float32Array,
  width: number,
  height: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  rByte: number, gByte: number, bByte: number,
  alpha: number,
  writeDepth: boolean,
): boolean {
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (Math.abs(area) < 1e-6) return false;
  const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(ax, bx, cx)));
  const minY = Math.max(0, Math.floor(Math.min(ay, by, cy)));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(ay, by, cy)));
  if (minX > maxX || minY > maxY) return false;

  const invArea = 1 / area;
  const invAlpha = 1 - alpha;
  const opaque = alpha >= 0.999;

  for (let py = minY; py <= maxY; py++) {
    const sy = py + 0.5;
    const rowOff = py * width;
    for (let px = minX; px <= maxX; px++) {
      const sx = px + 0.5;
      const w0 = ((bx - sx) * (cy - sy) - (by - sy) * (cx - sx)) * invArea;
      const w1 = ((cx - sx) * (ay - sy) - (cy - sy) * (ax - sx)) * invArea;
      const w2 = 1 - w0 - w1;
      if (w0 < -1e-5 || w1 < -1e-5 || w2 < -1e-5) continue;
      const z = w0 * az + w1 * bz + w2 * cz;
      if (z < -1.0001 || z > 1.0001) continue;
      const idx = rowOff + px;
      if (z >= depth[idx]) continue;
      if (writeDepth) depth[idx] = z;
      const p4 = idx * 4;
      if (opaque) {
        rgba[p4] = rByte;
        rgba[p4 + 1] = gByte;
        rgba[p4 + 2] = bByte;
        rgba[p4 + 3] = 255;
      } else {
        rgba[p4] = Math.round(rgba[p4] * invAlpha + rByte * alpha);
        rgba[p4 + 1] = Math.round(rgba[p4 + 1] * invAlpha + gByte * alpha);
        rgba[p4 + 2] = Math.round(rgba[p4 + 2] * invAlpha + bByte * alpha);
        rgba[p4 + 3] = 255;
      }
    }
  }
  return true;
}

/** Bresenham/DDA software line segment rasterizer with Z-buffer depth test (used in headless/buffer mode). */
function rasterizeLine(
  rgba: Uint8ClampedArray,
  depth: Float32Array,
  width: number,
  height: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  rByte: number, gByte: number, bByte: number,
  depthBias = 0.0025,
): void {
  const dx = bx - ax;
  const dy = by - ay;
  const steps = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)));
  if (steps <= 0 || steps > MAX_CPU_CANVAS_DIM * 2) return;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const px = Math.round(ax + dx * t);
    const py = Math.round(ay + dy * t);
    if (px < 0 || px >= width || py < 0 || py >= height) continue;
    const z = az + (bz - az) * t;
    if (z < -1.0001 || z > 1.0001) continue;
    const idx = py * width + px;
    if (z > depth[idx] + depthBias) continue;
    const p4 = idx * 4;
    rgba[p4] = rByte;
    rgba[p4 + 1] = gByte;
    rgba[p4 + 2] = bByte;
    rgba[p4 + 3] = 255;
  }
}

function rayFromScreen(
  basis: ReturnType<typeof buildViewProj>['basis'],
  xCss: number,
  yCss: number,
  cssW: number,
  cssH: number,
): { readonly origin: Vec3; readonly dir: Vec3 } {
  const ndcX = (xCss / Math.max(1, cssW)) * 2 - 1;
  const ndcY = 1 - (yCss / Math.max(1, cssH)) * 2;
  if (basis.isOrtho) {
    const origin: Vec3 = [
      basis.eye[0] + basis.right[0] * (ndcX * basis.halfWidth) + basis.up[0] * (ndcY * basis.halfHeight),
      basis.eye[1] + basis.right[1] * (ndcX * basis.halfWidth) + basis.up[1] * (ndcY * basis.halfHeight),
      basis.eye[2] + basis.right[2] * (ndcX * basis.halfWidth) + basis.up[2] * (ndcY * basis.halfHeight),
    ];
    return { origin, dir: basis.forward };
  }
  const rx = basis.forward[0] + basis.right[0] * (ndcX * basis.halfWidth) + basis.up[0] * (ndcY * basis.halfHeight);
  const ry = basis.forward[1] + basis.right[1] * (ndcX * basis.halfWidth) + basis.up[1] * (ndcY * basis.halfHeight);
  const rz = basis.forward[2] + basis.right[2] * (ndcX * basis.halfWidth) + basis.up[2] * (ndcY * basis.halfHeight);
  const len = Math.hypot(rx, ry, rz) || 1;
  return { origin: basis.eye, dir: [rx / len, ry / len, rz / len] };
}

/** Exact Möller–Trumbore ray-triangle intersection (returns ray distance `t >= 0`, or `null`). */
function intersectRayTriangle(
  orig: ReadVec3,
  dir: ReadVec3,
  a: ReadVec3,
  b: ReadVec3,
  c: ReadVec3,
  cullBackfaces = false,
): number | null {
  const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
  const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
  const px = dir[1] * e2z - dir[2] * e2y;
  const py = dir[2] * e2x - dir[0] * e2z;
  const pz = dir[0] * e2y - dir[1] * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (cullBackfaces ? det < 1e-10 : Math.abs(det) < 1e-10) return null;
  const invDet = 1 / det;
  const tx = orig[0] - a[0], ty = orig[1] - a[1], tz = orig[2] - a[2];
  const u = (tx * px + ty * py + tz * pz) * invDet;
  if (u < -1e-6 || u > 1 + 1e-6) return null;
  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (dir[0] * qx + dir[1] * qy + dir[2] * qz) * invDet;
  if (v < -1e-6 || u + v > 1 + 1e-6) return null;
  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  return t >= 1e-6 ? t : null;
}

function pointToSegmentDist2D(
  px: number, py: number,
  ax: number, ay: number,
  bx: number, by: number,
): { readonly dist: number; readonly t: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq > 1e-12 ? clamp01(((px - ax) * dx + (py - ay) * dy) / lenSq) : 0;
  const cx = ax + dx * t;
  const cy = ay + dy * t;
  return { dist: Math.hypot(px - cx, py - cy), t };
}

interface InternalDrawItem {
  readonly mesh: CpuMeshInput;
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  readonly topology: 'triangles' | 'lines';
  readonly model: Float32Array;
  readonly color: ReadVec3;
  readonly opacity: number;
  readonly ghost: boolean;
  readonly instanceId: string | null;
  readonly selectedBody: boolean;
}

/**
 * Deterministic CPU software renderer supporting both live 2D `<canvas>` presentation
 * and zero-DOM headless RGBA + Z-buffer rendering and CPU raycast picking.
 */
export class CpuSoftwareRenderer {
  readonly backend = 'cpu' as const;
  private readonly unsupportedSet = new Set<string>();
  private canvas: HTMLCanvasElement | null;
  private ctx: CanvasRenderingContext2D | null = null;
  private offscreen: HTMLCanvasElement | null = null;
  private width: number;
  private height: number;
  private maxRasterPixels: number;
  private background: Vec3;
  private displayMode: CpuRenderDisplayMode;
  private grid: CpuGridOptions;
  private lightDir: Vec3;
  private ambient: number;
  private directional: number;
  private selectionColor: Vec3;
  private hoverColor: Vec3;
  private edgeColor: Vec3;
  private meshes: CpuMeshInput[] = [];
  private selection: CpuSelectionState = {};
  private clipPlane: CpuClipPlane | null = null;
  private overlayLines = new Map<string, CpuOverlayLines>();
  private overlayPoints = new Map<string, CpuOverlayPoints>();
  private overlayLabels = new Map<string, CpuOverlayLabels>();
  private camera: CpuCameraInput = {
    projection: 'perspective',
    eye: [0, 0, 6],
    target: [0, 0, 0],
    up: [0, 1, 0],
    fovY: 45,
    near: 0.01,
    far: 1000,
  };
  private lastBuffer: CpuRasterBuffer | null = null;
  private disposed = false;

  constructor(options: CpuSoftwareRendererOptions = {}) {
    this.canvas = options.canvas ?? null;
    if (this.canvas && typeof this.canvas.getContext === 'function') {
      try {
        this.ctx = this.canvas.getContext('2d') as CanvasRenderingContext2D | null;
      } catch {
        this.ctx = null;
      }
      if (!this.ctx) {
        throw new Error('CpuSoftwareRenderer: 2D canvas context unavailable');
      }
    }
    this.width = clampDim(options.width ?? this.canvas?.width ?? 320, 320);
    this.height = clampDim(options.height ?? this.canvas?.height ?? 240, 240);
    this.maxRasterPixels = Number.isFinite(options.maxRasterPixels) && (options.maxRasterPixels ?? 0) > 0
      ? Math.round(options.maxRasterPixels!)
      : DEFAULT_CPU_MAX_RASTER_PIXELS;
    const bg = options.background ?? DEFAULT_BG;
    this.background = [clamp01(bg[0]), clamp01(bg[1]), clamp01(bg[2])];
    this.displayMode = options.displayMode ?? 'shaded-with-edges';
    this.grid = options.grid ?? { visible: false };
    const ld = options.lightDirection ?? DEFAULT_LIGHT_DIR;
    const lLen = Math.hypot(ld[0], ld[1], ld[2]) || 1;
    this.lightDir = [ld[0] / lLen, ld[1] / lLen, ld[2] / lLen];
    this.ambient = clamp01(options.ambient ?? 0.36);
    this.directional = clamp01(options.directional ?? 0.64);
    const sel = options.selectionColor ?? DEFAULT_SELECTION_COLOR;
    this.selectionColor = [clamp01(sel[0]), clamp01(sel[1]), clamp01(sel[2])];
    const hov = options.hoverColor ?? DEFAULT_HOVER_COLOR;
    this.hoverColor = [clamp01(hov[0]), clamp01(hov[1]), clamp01(hov[2])];
    const ec = options.edgeColor ?? DEFAULT_EDGE_COLOR;
    this.edgeColor = [clamp01(ec[0]), clamp01(ec[1]), clamp01(ec[2])];
  }

  get unsupportedFeatures(): ReadonlySet<string> {
    return this.unsupportedSet;
  }

  getUnsupportedFeatures(): readonly string[] {
    return Array.from(this.unsupportedSet).sort();
  }

  markUnsupportedFeature(feature: string): void {
    if (typeof feature === 'string' && feature.trim().length > 0) {
      this.unsupportedSet.add(feature.trim());
    }
  }

  getSize(): { readonly width: number; readonly height: number } {
    return { width: this.width, height: this.height };
  }

  setSize(width: number, height: number): void {
    if (this.disposed) return;
    this.width = clampDim(width, this.width);
    this.height = clampDim(height, this.height);
  }

  setBackground(rgb: ReadVec3): void {
    this.background = [clamp01(rgb[0]), clamp01(rgb[1]), clamp01(rgb[2])];
  }

  setDisplayMode(mode: CpuRenderDisplayMode): void {
    this.displayMode = mode;
  }

  setGrid(grid: CpuGridOptions): void {
    this.grid = grid;
  }

  setLighting(direction: ReadVec3, ambient: number, directional: number): void {
    const lLen = Math.hypot(direction[0], direction[1], direction[2]) || 1;
    this.lightDir = [direction[0] / lLen, direction[1] / lLen, direction[2] / lLen];
    this.ambient = clamp01(ambient);
    this.directional = clamp01(directional);
  }

  setCamera(camera: CpuCameraInput): void {
    this.camera = {
      ...camera,
      eye: [camera.eye[0], camera.eye[1], camera.eye[2]],
      target: [camera.target[0], camera.target[1], camera.target[2]],
      up: [camera.up[0], camera.up[1], camera.up[2]],
    };
  }

  getCamera(): CpuCameraInput {
    return this.camera;
  }

  setClipPlane(clipPlane: CpuClipPlane | null): void {
    this.clipPlane = clipPlane
      ? { normal: [clipPlane.normal[0], clipPlane.normal[1], clipPlane.normal[2]], offset: clipPlane.offset }
      : null;
  }

  setMeshes(meshes: readonly CpuMeshInput[]): void {
    this.meshes = [...meshes];
  }

  setSelection(selection: CpuSelectionState): void {
    this.selection = selection;
  }

  setOverlayLines(key: string, lines: CpuOverlayLines | null): void {
    if (lines) this.overlayLines.set(key, lines);
    else this.overlayLines.delete(key);
  }

  setOverlayPoints(key: string, points: CpuOverlayPoints | null): void {
    if (points) this.overlayPoints.set(key, points);
    else this.overlayPoints.delete(key);
  }

  setOverlayLabels(key: string, labels: CpuOverlayLabels | null): void {
    if (labels) this.overlayLabels.set(key, labels);
    else this.overlayLabels.delete(key);
  }

  private resolveRasterDimensions(): { readonly rw: number; readonly rh: number } {
    let rw = this.width;
    let rh = this.height;
    const pixels = rw * rh;
    if (pixels > this.maxRasterPixels) {
      const s = Math.sqrt(this.maxRasterPixels / pixels);
      rw = Math.max(1, Math.floor(rw * s));
      rh = Math.max(1, Math.floor(rh * s));
    }
    return { rw, rh };
  }

  private collectDrawItems(): InternalDrawItem[] {
    const selBodies = this.selection.selectedBodyIds
      ? (this.selection.selectedBodyIds instanceof Set
        ? this.selection.selectedBodyIds
        : new Set(this.selection.selectedBodyIds))
      : null;
    const selInsts = this.selection.selectedInstanceIds
      ? (this.selection.selectedInstanceIds instanceof Set
        ? this.selection.selectedInstanceIds
        : new Set(this.selection.selectedInstanceIds))
      : null;

    const items: InternalDrawItem[] = [];
    for (const mesh of this.meshes) {
      if (mesh.hidden) continue;
      const positions = toFloat32(mesh.positions);
      const vertexCount = Math.floor(positions.length / 3);
      if (vertexCount === 0) continue;
      const topology = mesh.topology === 'lines' ? 'lines' : 'triangles';
      const indices = toUint32(mesh.indices, vertexCount);
      const baseTransform = mesh.transform ? toFloat32(mesh.transform) : IDENTITY_MAT4;
      const baseColor = mesh.color ?? DEFAULT_MESH_COLOR;
      const baseOpacity = mesh.ghost ? Math.min(0.28, clamp01(mesh.opacity ?? 0.25)) : clamp01(mesh.opacity ?? 1);
      const bodySel = Boolean(selBodies?.has(mesh.id));

      if (mesh.instances && mesh.instances.length > 0) {
        for (const inst of mesh.instances) {
          if (inst.hidden) continue;
          const instMat = toFloat32(inst.transform);
          const model = baseTransform === IDENTITY_MAT4 ? instMat : mat4Multiply(baseTransform, instMat);
          const color = inst.color ?? baseColor;
          const opacity = clamp01(inst.opacity ?? baseOpacity);
          const selectedBody = Boolean(inst.selected || selInsts?.has(inst.id) || bodySel);
          items.push({
            mesh,
            positions,
            indices,
            topology,
            model,
            color,
            opacity,
            ghost: Boolean(mesh.ghost),
            instanceId: inst.id,
            selectedBody,
          });
        }
      } else {
        items.push({
          mesh,
          positions,
          indices,
          topology,
          model: baseTransform,
          color: baseColor,
          opacity: baseOpacity,
          ghost: Boolean(mesh.ghost),
          instanceId: null,
          selectedBody: bodySel,
        });
      }
    }
    return items;
  }

  /**
   * Rasterize the current scene into a deterministic RGBA + Float32 NDC Z-buffer.
   * Safe to run in pure Node.js without any DOM or `<canvas>`.
   */
  renderToBuffer(): CpuRasterBuffer {
    const { rw, rh } = this.resolveRasterDimensions();
    const rgba = new Uint8ClampedArray(rw * rh * 4);
    const depth = new Float32Array(rw * rh);
    depth.fill(Number.POSITIVE_INFINITY);

    const bgR = Math.round(this.background[0] * 255);
    const bgG = Math.round(this.background[1] * 255);
    const bgB = Math.round(this.background[2] * 255);
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = bgR;
      rgba[i + 1] = bgG;
      rgba[i + 2] = bgB;
      rgba[i + 3] = 255;
    }

    const { vp } = buildViewProj(this.camera, rw / Math.max(1, rh));
    const items = this.collectDrawItems();

    const selectedFaceKeys = new Set(
      (this.selection.selectedFaces ?? []).map(f => `${f.bodyId}\0${f.faceIndex}`),
    );
    const hoverFaceKey = this.selection.hoverFace
      ? `${this.selection.hoverFace.bodyId}\0${this.selection.hoverFace.faceIndex}`
      : null;

    const isWireframe = this.displayMode === 'wireframe';
    const isHlr = this.displayMode === 'hidden-lines-removed';
    const lx = this.lightDir[0], ly = this.lightDir[1], lz = this.lightDir[2];
    let triangleCount = 0;
    let lineCount = 0;

    // Pass 1: Opaque triangles (or HLR background-fill depth prepass)
    // Pass 2: Translucent / ghost triangles alpha-blended against opaque Z-buffer
    const passes: readonly { readonly translucent: boolean }[] = [{ translucent: false }, { translucent: true }];
    for (const pass of passes) {
      for (const item of items) {
        if (item.topology !== 'triangles') continue;
        const isTranslucent = item.opacity < 0.999 || item.ghost;
        if (isTranslucent !== pass.translucent) continue;
        if (isWireframe) continue;

        const { positions, indices, model, mesh } = item;
        const faceOf = mesh.faceOfVertex;
        const clip = this.clipPlane;

        for (let i = 0; i + 2 < indices.length; i += 3) {
          const i0 = indices[i];
          const i1 = indices[i + 1];
          const i2 = indices[i + 2];
          if (i0 * 3 + 2 >= positions.length || i1 * 3 + 2 >= positions.length || i2 * 3 + 2 >= positions.length) continue;

          const wa = transformPoint(model, positions[i0 * 3], positions[i0 * 3 + 1], positions[i0 * 3 + 2]);
          const wb = transformPoint(model, positions[i1 * 3], positions[i1 * 3 + 1], positions[i1 * 3 + 2]);
          const wc = transformPoint(model, positions[i2 * 3], positions[i2 * 3 + 1], positions[i2 * 3 + 2]);

          const clippedTris = clip ? clipTriangleAgainstPlane(wa, wb, wc, clip) : [[wa, wb, wc] as [Vec3, Vec3, Vec3]];
          if (clippedTris.length === 0) continue;

          const abx = wb[0] - wa[0], aby = wb[1] - wa[1], abz = wb[2] - wa[2];
          const acx = wc[0] - wa[0], acy = wc[1] - wa[1], acz = wc[2] - wa[2];
          let nx = aby * acz - abz * acy;
          let ny = abz * acx - abx * acz;
          let nz = abx * acy - aby * acx;
          const nLen = Math.hypot(nx, ny, nz);
          if (nLen > 1e-9) {
            nx /= nLen; ny /= nLen; nz /= nLen;
          } else {
            nx = 0; ny = 1; nz = 0;
          }

          let triColor: ReadVec3 = item.color;
          if (isHlr) {
            triColor = this.background;
          } else {
            const faceIdx = faceOf && i0 < faceOf.length ? Math.round(Number(faceOf[i0])) : -1;
            const faceKey = faceIdx >= 0 ? `${mesh.id}\0${faceIdx}` : '';
            if (faceKey && selectedFaceKeys.has(faceKey)) {
              triColor = mixRgb(triColor, this.selectionColor, 0.55);
            } else if (faceKey && faceKey === hoverFaceKey) {
              triColor = mixRgb(triColor, this.hoverColor, 0.38);
            } else if (item.selectedBody) {
              triColor = mixRgb(triColor, this.selectionColor, 0.28);
            }
          }

          const ndl = Math.abs(nx * lx + ny * ly + nz * lz);
          const shade = isHlr || mesh.unlit
            ? 1
            : clamp01(this.ambient + this.directional * (0.22 + 0.78 * ndl));
          const rByte = Math.round(clamp01(triColor[0] * shade) * 255);
          const gByte = Math.round(clamp01(triColor[1] * shade) * 255);
          const bByte = Math.round(clamp01(triColor[2] * shade) * 255);

          for (const [ta, tb, tc] of clippedTris) {
            const pa = projectToScreen(vp, ta, rw, rh);
            const pb = projectToScreen(vp, tb, rw, rh);
            const pc = projectToScreen(vp, tc, rw, rh);
            if (pa.clipW <= 1e-4 || pb.clipW <= 1e-4 || pc.clipW <= 1e-4) continue;
            if (!Number.isFinite(pa.sx) || !Number.isFinite(pa.sy) || !Number.isFinite(pa.ndcZ)
              || !Number.isFinite(pb.sx) || !Number.isFinite(pb.sy) || !Number.isFinite(pb.ndcZ)
              || !Number.isFinite(pc.sx) || !Number.isFinite(pc.sy) || !Number.isFinite(pc.ndcZ)) continue;

            if (mesh.doubleSided === false) {
              const signedArea2 = (pb.sx - pa.sx) * (pc.sy - pa.sy) - (pb.sy - pa.sy) * (pc.sx - pa.sx);
              if (signedArea2 >= 0) continue;
            }

            if (rasterizeTriangle(
              rgba, depth, rw, rh,
              pa.sx, pa.sy, pa.ndcZ,
              pb.sx, pb.sy, pb.ndcZ,
              pc.sx, pc.sy, pc.ndcZ,
              rByte, gByte, bByte,
              item.opacity,
              !pass.translucent,
            )) {
              triangleCount += 1;
            }
          }
        }
      }
    }

    // Pass 3: Software line meshes (always rasterized into buffer so headless capture() includes them)
    for (const item of items) {
      if (item.topology !== 'lines') continue;
      const { positions, indices, model } = item;
      const rByte = Math.round(clamp01(item.color[0]) * 255);
      const gByte = Math.round(clamp01(item.color[1]) * 255);
      const bByte = Math.round(clamp01(item.color[2]) * 255);
      for (let i = 0; i + 1 < indices.length; i += 2) {
        const ia = indices[i] * 3;
        const ib = indices[i + 1] * 3;
        if (ia + 2 >= positions.length || ib + 2 >= positions.length) continue;
        const wa = transformPoint(model, positions[ia], positions[ia + 1], positions[ia + 2]);
        const wb = transformPoint(model, positions[ib], positions[ib + 1], positions[ib + 2]);
        const seg = this.clipPlane ? clipSegmentAgainstPlane(wa, wb, this.clipPlane) : [wa, wb] as const;
        if (!seg) continue;
        const pa = projectToScreen(vp, seg[0], rw, rh);
        const pb = projectToScreen(vp, seg[1], rw, rh);
        if (pa.clipW <= 1e-4 || pb.clipW <= 1e-4) continue;
        rasterizeLine(rgba, depth, rw, rh, pa.sx, pa.sy, pa.ndcZ, pb.sx, pb.sy, pb.ndcZ, rByte, gByte, bByte);
        lineCount += 1;
      }
    }

    const buffer: CpuRasterBuffer = { width: rw, height: rh, rgba, depth, triangleCount, lineCount };
    this.lastBuffer = buffer;
    return buffer;
  }

  /** Render the current scene to both the internal RGBA/Z-buffer and the attached 2D canvas (if any). */
  render(): CpuRasterBuffer {
    const buffer = this.renderToBuffer();
    const ctx = this.ctx;
    if (!ctx || this.disposed) return buffer;

    const canvasW = this.width;
    const canvasH = this.height;
    const { width: rw, height: rh, rgba, depth } = buffer;

    // Blit ImageData onto 2D canvas (handling mock contexts without createImageData/putImageData gracefully).
    if (typeof ctx.putImageData === 'function' && typeof ImageData === 'function') {
      const img = new ImageData(new Uint8ClampedArray(rgba), rw, rh);
      if (rw === canvasW && rh === canvasH) {
        ctx.putImageData(img, 0, 0);
      } else if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
        if (!this.offscreen) this.offscreen = document.createElement('canvas');
        if (this.offscreen.width !== rw) this.offscreen.width = rw;
        if (this.offscreen.height !== rh) this.offscreen.height = rh;
        const offCtx = this.offscreen.getContext('2d');
        if (offCtx) {
          offCtx.putImageData(img, 0, 0);
          ctx.clearRect(0, 0, canvasW, canvasH);
          ctx.drawImage(this.offscreen, 0, 0, canvasW, canvasH);
        }
      } else {
        ctx.putImageData(img, 0, 0);
      }
    } else if (typeof ctx.fillRect === 'function') {
      ctx.fillStyle = `rgb(${Math.round(this.background[0] * 255)},${Math.round(this.background[1] * 255)},${Math.round(this.background[2] * 255)})`;
      ctx.fillRect(0, 0, canvasW, canvasH);
    }

    const { vp } = buildViewProj(this.camera, canvasW / Math.max(1, canvasH));
    const depthAt = (x: number, y: number): number => {
      const rx = Math.max(0, Math.min(rw - 1, Math.round((x / Math.max(1, canvasW)) * (rw - 1))));
      const ry = Math.max(0, Math.min(rh - 1, Math.round((y / Math.max(1, canvasH)) * (rh - 1))));
      return depth[ry * rw + rx];
    };

    // Depth-tested world grid
    if (this.grid.visible) {
      this.drawGrid2D(ctx, vp, canvasW, canvasH, depthAt);
    }

    // Depth-tested B-Rep edges & edge selection/hover highlights
    if (this.displayMode !== 'shaded') {
      this.drawEdges2D(ctx, vp, canvasW, canvasH, depthAt);
    }

    // Vector overlays
    this.drawOverlays2D(ctx, vp, canvasW, canvasH, depthAt);

    return buffer;
  }

  private strokeSegment2D(
    ctx: CanvasRenderingContext2D,
    a: { readonly sx: number; readonly sy: number; readonly ndcZ: number; readonly clipW: number },
    b: { readonly sx: number; readonly sy: number; readonly ndcZ: number; readonly clipW: number },
    color: string,
    lineWidth: number,
    depthAt?: (x: number, y: number) => number,
  ): void {
    if (a.clipW <= 1e-4 || b.clipW <= 1e-4) return;
    if (!Number.isFinite(a.sx) || !Number.isFinite(a.sy) || !Number.isFinite(b.sx) || !Number.isFinite(b.sy)) return;
    if (depthAt) {
      const mx = 0.5 * (a.sx + b.sx);
      const my = 0.5 * (a.sy + b.sy);
      const mz = 0.5 * (a.ndcZ + b.ndcZ);
      if (mz > depthAt(mx, my) + 0.004) return;
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    ctx.moveTo(a.sx, a.sy);
    ctx.lineTo(b.sx, b.sy);
    ctx.stroke();
  }

  private drawGrid2D(
    ctx: CanvasRenderingContext2D,
    vp: Float32Array,
    width: number,
    height: number,
    depthAt: (x: number, y: number) => number,
  ): void {
    const extent = Number.isFinite(this.grid.extent) && (this.grid.extent ?? 0) > 0 ? this.grid.extent! : 100;
    const step = Number.isFinite(this.grid.step) && (this.grid.step ?? 0) > 0 ? this.grid.step! : 10;
    const plane = this.grid.plane ?? 'xy';
    const col = this.grid.color ?? [0.45, 0.48, 0.54];
    const gridCss = `rgba(${Math.round(clamp01(col[0]) * 255)},${Math.round(clamp01(col[1]) * 255)},${Math.round(clamp01(col[2]) * 255)},0.32)`;
    const count = Math.min(200, Math.floor(extent / step));
    const pt = (u: number, v: number): Vec3 => (plane === 'xz' ? [u, 0, v] : [u, v, 0]);
    for (let i = -count; i <= count; i++) {
      if (i === 0 && this.grid.showAxes !== false) continue;
      const d = i * step;
      this.strokeSegment2D(ctx, projectToScreen(vp, pt(-extent, d), width, height), projectToScreen(vp, pt(extent, d), width, height), gridCss, 1, depthAt);
      this.strokeSegment2D(ctx, projectToScreen(vp, pt(d, -extent), width, height), projectToScreen(vp, pt(d, extent), width, height), gridCss, 1, depthAt);
    }
    if (this.grid.showAxes !== false) {
      this.strokeSegment2D(ctx, projectToScreen(vp, pt(-extent, 0), width, height), projectToScreen(vp, pt(extent, 0), width, height), 'rgba(217,77,77,0.65)', 1.25, depthAt);
      this.strokeSegment2D(ctx, projectToScreen(vp, pt(0, -extent), width, height), projectToScreen(vp, pt(0, extent), width, height), 'rgba(77,191,89,0.65)', 1.25, depthAt);
    }
  }

  private drawEdges2D(
    ctx: CanvasRenderingContext2D,
    vp: Float32Array,
    width: number,
    height: number,
    depthAt: (x: number, y: number) => number,
  ): void {
    const selectedEdgeKeys = new Set(
      (this.selection.selectedEdges ?? []).map(e => `${e.bodyId}\0${e.edgeIndex}`),
    );
    const hoverEdgeKey = this.selection.hoverEdge
      ? `${this.selection.hoverEdge.bodyId}\0${this.selection.hoverEdge.edgeIndex}`
      : null;
    const isLineOnly = this.displayMode === 'wireframe' || this.displayMode === 'hidden-lines-removed';
    const baseEdgeCss = `rgba(${Math.round(this.edgeColor[0] * 255)},${Math.round(this.edgeColor[1] * 255)},${Math.round(this.edgeColor[2] * 255)},${isLineOnly ? 0.95 : 0.78})`;
    const selEdgeCss = `rgb(${Math.round(this.selectionColor[0] * 255)},${Math.round(this.selectionColor[1] * 255)},${Math.round(this.selectionColor[2] * 255)})`;
    const hovEdgeCss = `rgb(${Math.round(this.hoverColor[0] * 255)},${Math.round(this.hoverColor[1] * 255)},${Math.round(this.hoverColor[2] * 255)})`;
    const useDepth = this.displayMode !== 'wireframe';

    for (const item of this.collectDrawItems()) {
      const edges = item.mesh.edges;
      if (!edges || edges.length < 6) continue;
      const edgeIds = item.mesh.edgeIds;
      for (let s = 0; s + 5 < edges.length; s += 6) {
        const wa = transformPoint(item.model, edges[s], edges[s + 1], edges[s + 2]);
        const wb = transformPoint(item.model, edges[s + 3], edges[s + 4], edges[s + 5]);
        const seg = this.clipPlane ? clipSegmentAgainstPlane(wa, wb, this.clipPlane) : [wa, wb] as const;
        if (!seg) continue;
        const pa = projectToScreen(vp, seg[0], width, height);
        const pb = projectToScreen(vp, seg[1], width, height);
        const segIdx = s / 6;
        const edgeIdx = edgeIds && segIdx < edgeIds.length ? Math.round(Number(edgeIds[segIdx])) : segIdx;
        const key = `${item.mesh.id}\0${edgeIdx}`;
        if (selectedEdgeKeys.has(key)) {
          this.strokeSegment2D(ctx, pa, pb, selEdgeCss, 2.5);
        } else if (hoverEdgeKey === key) {
          this.strokeSegment2D(ctx, pa, pb, hovEdgeCss, 2.0);
        } else {
          this.strokeSegment2D(ctx, pa, pb, baseEdgeCss, 1.0, useDepth ? depthAt : undefined);
        }
      }
    }
  }

  private drawOverlays2D(
    ctx: CanvasRenderingContext2D,
    vp: Float32Array,
    width: number,
    height: number,
    depthAt: (x: number, y: number) => number,
  ): void {
    for (const lines of this.overlayLines.values()) {
      ctx.save?.();
      ctx.globalAlpha = lines.opacity ?? 1;
      if (lines.dash && typeof ctx.setLineDash === 'function') ctx.setLineDash([...lines.dash]);
      const seg = lines.segments;
      for (let s = 0; s + 5 < seg.length; s += 6) {
        const pa = projectToScreen(vp, [seg[s], seg[s + 1], seg[s + 2]], width, height);
        const pb = projectToScreen(vp, [seg[s + 3], seg[s + 4], seg[s + 5]], width, height);
        this.strokeSegment2D(ctx, pa, pb, lines.color, lines.width ?? 1.5, lines.depthTest ? depthAt : undefined);
      }
      ctx.restore?.();
    }
    for (const points of this.overlayPoints.values()) {
      ctx.save?.();
      ctx.fillStyle = points.color ?? '#e8b45a';
      ctx.globalAlpha = points.opacity ?? 1;
      const r = (points.sizePx ?? 6) / 2;
      const pos = points.positions;
      for (let i = 0; i + 2 < pos.length; i += 3) {
        const p = projectToScreen(vp, [pos[i], pos[i + 1], pos[i + 2]], width, height);
        if (p.clipW <= 1e-4) continue;
        ctx.beginPath();
        ctx.arc?.(p.sx, p.sy, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore?.();
    }
    for (const labels of this.overlayLabels.values()) {
      if (typeof ctx.fillText !== 'function') continue;
      ctx.save?.();
      ctx.font = '12px sans-serif';
      ctx.fillStyle = labels.color;
      ctx.globalAlpha = labels.opacity ?? 1;
      for (const lbl of labels.labels) {
        const p = projectToScreen(vp, lbl.at, width, height);
        if (p.clipW <= 1e-4) continue;
        ctx.fillText(lbl.text, p.sx + (lbl.offsetPx?.[0] ?? 0), p.sy + (lbl.offsetPx?.[1] ?? 0));
      }
      ctx.restore?.();
    }
  }

  /**
   * Exact CPU raycast face pick at CSS/viewport pixel `(xCss, yCss)`.
   * Honors visibility, `pickable`, ghost exclusion (unless `includeGhost: true`), instances, and `clipPlane`.
   */
  pickFace(
    xCss: number,
    yCss: number,
    options: { readonly viewportWidth?: number; readonly viewportHeight?: number; readonly includeGhost?: boolean } = {},
  ): CpuPickFaceHit | null {
    if (!Number.isFinite(xCss) || !Number.isFinite(yCss)) return null;
    const cssW = clampDim(options.viewportWidth ?? this.canvas?.clientWidth ?? this.width, this.width);
    const cssH = clampDim(options.viewportHeight ?? this.canvas?.clientHeight ?? this.height, this.height);
    const { basis } = buildViewProj(this.camera, cssW / Math.max(1, cssH));
    const { origin, dir } = rayFromScreen(basis, xCss, yCss, cssW, cssH);

    let best: CpuPickFaceHit | null = null;
    for (const item of this.collectDrawItems()) {
      if (item.topology !== 'triangles') continue;
      if (item.mesh.pickable === false) continue;
      if (item.ghost && !options.includeGhost) continue;
      const { positions, indices, model, mesh } = item;
      const faceOf = mesh.faceOfVertex;
      const cullBackfaces = mesh.doubleSided === false;

      for (let i = 0; i + 2 < indices.length; i += 3) {
        const i0 = indices[i];
        const i1 = indices[i + 1];
        const i2 = indices[i + 2];
        if (i0 * 3 + 2 >= positions.length || i1 * 3 + 2 >= positions.length || i2 * 3 + 2 >= positions.length) continue;

        const wa = transformPoint(model, positions[i0 * 3], positions[i0 * 3 + 1], positions[i0 * 3 + 2]);
        const wb = transformPoint(model, positions[i1 * 3], positions[i1 * 3 + 1], positions[i1 * 3 + 2]);
        const wc = transformPoint(model, positions[i2 * 3], positions[i2 * 3 + 1], positions[i2 * 3 + 2]);
        const t = intersectRayTriangle(origin, dir, wa, wb, wc, cullBackfaces);
        if (t === null || (best !== null && t >= best.distance)) continue;

        const hitPt: Vec3 = [origin[0] + dir[0] * t, origin[1] + dir[1] * t, origin[2] + dir[2] * t];
        if (this.clipPlane) {
          const d = hitPt[0] * this.clipPlane.normal[0] + hitPt[1] * this.clipPlane.normal[1] + hitPt[2] * this.clipPlane.normal[2] - this.clipPlane.offset;
          if (d < -1e-6) continue;
        }
        const abx = wb[0] - wa[0], aby = wb[1] - wa[1], abz = wb[2] - wa[2];
        const acx = wc[0] - wa[0], acy = wc[1] - wa[1], acz = wc[2] - wa[2];
        let nx = aby * acz - abz * acy;
        let ny = abz * acx - abx * acz;
        let nz = abx * acy - aby * acx;
        const nLen = Math.hypot(nx, ny, nz) || 1;
        nx /= nLen; ny /= nLen; nz /= nLen;
        const faceIndex = faceOf && i0 < faceOf.length ? Math.round(Number(faceOf[i0])) : 0;

        best = {
          kind: 'face',
          bodyId: mesh.id,
          instanceId: item.instanceId,
          faceIndex,
          triangleIndex: i / 3,
          distance: t,
          point: hitPt,
          normal: [nx, ny, nz],
        };
      }
    }
    return best;
  }

  /**
   * CPU screen-space edge pick with Z-buffer occlusion check at `(xCss, yCss)`.
   */
  pickEdge(
    xCss: number,
    yCss: number,
    options: { readonly viewportWidth?: number; readonly viewportHeight?: number; readonly tolerancePx?: number } = {},
  ): CpuPickEdgeHit | null {
    if (!Number.isFinite(xCss) || !Number.isFinite(yCss)) return null;
    const cssW = clampDim(options.viewportWidth ?? this.canvas?.clientWidth ?? this.width, this.width);
    const cssH = clampDim(options.viewportHeight ?? this.canvas?.clientHeight ?? this.height, this.height);
    const tolerancePx = Number.isFinite(options.tolerancePx) && (options.tolerancePx ?? 0) > 0
      ? options.tolerancePx!
      : 6;
    const { vp } = buildViewProj(this.camera, cssW / Math.max(1, cssH));
    const buf = this.lastBuffer ?? this.renderToBuffer();
    const depthAtCss = (x: number, y: number): number => {
      const rx = Math.max(0, Math.min(buf.width - 1, Math.round((x / Math.max(1, cssW)) * (buf.width - 1))));
      const ry = Math.max(0, Math.min(buf.height - 1, Math.round((y / Math.max(1, cssH)) * (buf.height - 1))));
      return buf.depth[ry * buf.width + rx];
    };

    let best: CpuPickEdgeHit | null = null;
    for (const item of this.collectDrawItems()) {
      if (item.mesh.pickable === false || item.ghost) continue;
      const edges = item.mesh.edges;
      if (!edges || edges.length < 6) continue;
      const edgeIds = item.mesh.edgeIds;

      for (let s = 0; s + 5 < edges.length; s += 6) {
        const wa = transformPoint(item.model, edges[s], edges[s + 1], edges[s + 2]);
        const wb = transformPoint(item.model, edges[s + 3], edges[s + 4], edges[s + 5]);
        const seg = this.clipPlane ? clipSegmentAgainstPlane(wa, wb, this.clipPlane) : [wa, wb] as const;
        if (!seg) continue;
        const pa = projectToScreen(vp, seg[0], cssW, cssH);
        const pb = projectToScreen(vp, seg[1], cssW, cssH);
        if (pa.clipW <= 1e-4 || pb.clipW <= 1e-4) continue;
        const { dist, t } = pointToSegmentDist2D(xCss, yCss, pa.sx, pa.sy, pb.sx, pb.sy);
        if (dist > tolerancePx) continue;
        const ndcZ = pa.ndcZ + (pb.ndcZ - pa.ndcZ) * t;
        const sx = pa.sx + (pb.sx - pa.sx) * t;
        const sy = pa.sy + (pb.sy - pa.sy) * t;
        if (this.displayMode !== 'wireframe' && ndcZ > depthAtCss(sx, sy) + 0.012) continue;

        const worldPt: Vec3 = [
          seg[0][0] + (seg[1][0] - seg[0][0]) * t,
          seg[0][1] + (seg[1][1] - seg[0][1]) * t,
          seg[0][2] + (seg[1][2] - seg[0][2]) * t,
        ];
        const rayDist = Math.hypot(
          worldPt[0] - this.camera.eye[0],
          worldPt[1] - this.camera.eye[1],
          worldPt[2] - this.camera.eye[2],
        );
        const segIdx = s / 6;
        const edgeIdx = edgeIds && segIdx < edgeIds.length ? Math.round(Number(edgeIds[segIdx])) : segIdx;
        if (best === null || dist < best.screenDistancePx - 0.5 || (Math.abs(dist - best.screenDistancePx) <= 0.5 && rayDist < best.distance)) {
          best = {
            kind: 'edge',
            bodyId: item.mesh.id,
            instanceId: item.instanceId,
            edgeIndex: edgeIdx,
            segmentIndex: segIdx,
            distance: rayDist,
            screenDistancePx: dist,
            point: worldPt,
          };
        }
      }
    }
    return best;
  }

  /** Compute the world-space axis-aligned bounding box of all currently visible meshes & instances. */
  getBounds(): { readonly min: Vec3; readonly max: Vec3 } | null {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const item of this.collectDrawItems()) {
      const { positions, model } = item;
      for (let i = 0; i + 2 < positions.length; i += 3) {
        const p = transformPoint(model, positions[i], positions[i + 1], positions[i + 2]);
        if (p[0] < minX) minX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[2] < minZ) minZ = p[2];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] > maxY) maxY = p[1];
        if (p[2] > maxZ) maxZ = p[2];
      }
    }
    return Number.isFinite(minX)
      ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
      : null;
  }

  /** Convenience raycast surface-point pick returning world point, face normal, and distance. */
  pickSurfacePoint(
    xCss: number,
    yCss: number,
    options: { readonly viewportWidth?: number; readonly viewportHeight?: number; readonly includeGhost?: boolean } = {},
  ): { readonly point: Vec3; readonly normal: Vec3; readonly distance: number; readonly bodyId: string; readonly faceIndex: number } | null {
    const hit = this.pickFace(xCss, yCss, options);
    if (!hit) return null;
    return {
      point: hit.point,
      normal: hit.normal,
      distance: hit.distance,
      bodyId: hit.bodyId,
      faceIndex: hit.faceIndex,
    };
  }

  /** Unified CPU pick: checks visible edges within `edgeTolerancePx` first (if `preferEdges !== false`), then raycast faces. */
  pick(
    xCss: number,
    yCss: number,
    options: {
      readonly viewportWidth?: number;
      readonly viewportHeight?: number;
      readonly edgeTolerancePx?: number;
      readonly preferEdges?: boolean;
    } = {},
  ): CpuPickHit | null {
    if (options.preferEdges !== false) {
      const edgeHit = this.pickEdge(xCss, yCss, {
        viewportWidth: options.viewportWidth,
        viewportHeight: options.viewportHeight,
        tolerancePx: options.edgeTolerancePx,
      });
      if (edgeHit) return edgeHit;
    }
    return this.pickFace(xCss, yCss, {
      viewportWidth: options.viewportWidth,
      viewportHeight: options.viewportHeight,
    });
  }

  /** Capture deterministic top-down RGBA bytes (`width * height * 4`). */
  capture(): { readonly width: number; readonly height: number; readonly data: Uint8Array } {
    const buffer = this.render();
    return {
      width: buffer.width,
      height: buffer.height,
      data: new Uint8Array(buffer.rgba),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.meshes = [];
    this.overlayLines.clear();
    this.overlayPoints.clear();
    this.overlayLabels.clear();
    this.lastBuffer = null;
    this.offscreen = null;
    this.ctx = null;
    this.canvas = null;
  }
}

export function createCpuSoftwareRenderer(options: CpuSoftwareRendererOptions = {}): CpuSoftwareRenderer {
  return new CpuSoftwareRenderer(options);
}

interface CpuCoreGeometry {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  readonly topology: 'triangles' | 'lines';
  disposed: boolean;
  gpu: unknown;
  scalarGpu: unknown;
  dispose(): void;
}

interface CpuCoreMeshEntry {
  readonly id: string;
  readonly geometry: CpuCoreGeometry;
  readonly color: Vec3;
  readonly opacity: number;
  readonly unlit: boolean;
  readonly doubleSided: boolean;
  readonly transform: Float32Array;
  readonly instances: Float32Array | null;
  readonly name: string | undefined;
  readonly pickable: boolean;
  dirty: boolean;
  materialState: unknown;
  mapState: unknown;
  removed: boolean;
  remove(): void;
}

const DEFAULT_SURFACE_ANALYSIS: Required<SurfaceAnalysisOptions> = Object.freeze({
  mode: 'none',
  stripeCount: 16,
  axis: 'horizontal',
  contrast: 0.92,
  pullAxis: 'z',
  draftAngle: 3,
  curvatureScale: 0.5,
  curvatureMetric: 'mean',
});

const DEFAULT_ENV: Environment = Object.freeze({
  sky: [1, 1, 1] as Vec3,
  ground: [1, 1, 1] as Vec3,
  ambient: 0.35,
  toneMapping: 'none' as const,
  exposure: 1,
  ambientOcclusion: false,
});

/**
 * Create a `@barocss/gpu/viewer`-compatible Core powered by `CpuSoftwareRenderer`
 * with Float32 Z-buffer rasterization, section-plane clipping, real CPU raycast picking,
 * and structured `unsupportedFeatures` diagnostics.
 */
export function createCpuFallbackCore(
  canvas: HTMLCanvasElement,
  initialBackground: ReadVec3,
): Core & { readonly unsupportedFeatures: ReadonlySet<string>; readonly cpuRenderer: CpuSoftwareRenderer } {
  const renderer = new CpuSoftwareRenderer({
    canvas: typeof canvas.getContext === 'function' ? canvas : null,
    width: canvas.width || 300,
    height: canvas.height || 150,
    background: initialBackground,
    displayMode: 'shaded',
  });

  let disposed = false;
  let lights: Light[] = [];
  let environment: Environment = { ...DEFAULT_ENV };
  let clipPlane: ClipPlane | null = null;
  let surfaceAnalysis: Required<SurfaceAnalysisOptions> = { ...DEFAULT_SURFACE_ANALYSIS };
  let rafId: number | null = null;
  let meshCounter = 0;
  const meshes: CpuCoreMeshEntry[] = [];

  let explicitHalfHeight: number | undefined;
  const camera = {
    projection: 'perspective' as 'perspective' | 'orthographic',
    position: [0, 0, 6] as Vec3,
    target: [0, 0, 0] as Vec3,
    up: [0, 1, 0] as Vec3,
    fovY: 45,
    get halfHeight(): number {
      if (explicitHalfHeight !== undefined && Number.isFinite(explicitHalfHeight) && explicitHalfHeight > 0) {
        return explicitHalfHeight;
      }
      const dx = this.position[0] - this.target[0];
      const dy = this.position[1] - this.target[1];
      const dz = this.position[2] - this.target[2];
      const dist = Math.max(1e-4, Math.hypot(dx, dy, dz));
      return Math.max(1e-4, resolveOrthoHalfHeight(this.fovY, dist));
    },
    set halfHeight(value: number) {
      explicitHalfHeight = Number.isFinite(value) && value > 0 ? value : undefined;
    },
    near: 0.01,
    far: 100,
    autoClip: false,
  };

  const syncRendererState = (): void => {
    let lightDir: Vec3 = [-0.55, 0.72, 0.42];
    let directional = 0.65;
    for (const light of lights) {
      if (light.kind === 'directional') {
        const d = light.direction;
        const lLen = Math.hypot(d[0], d[1], d[2]);
        if (Number.isFinite(lLen) && lLen > 1e-12) {
          lightDir = [-d[0] / lLen, -d[1] / lLen, -d[2] / lLen];
        }
        directional = clamp01(light.intensity ?? 0.65);
        break;
      }
    }
    const ambient = clamp01(environment?.ambient ?? 0.35);
    renderer.setLighting(lightDir, ambient, directional);
    renderer.setCamera({
      projection: camera.projection,
      eye: camera.position,
      target: camera.target,
      up: camera.up,
      fovY: camera.fovY,
      ...(camera.projection === 'orthographic' ? { orthoHeight: camera.halfHeight * 2 } : {}),
      near: camera.near,
      far: camera.far,
    });
    renderer.setClipPlane(clipPlane
      ? { normal: [clipPlane.normal[0], clipPlane.normal[1], clipPlane.normal[2]], offset: clipPlane.offset }
      : null);

    const cpuMeshes: CpuMeshInput[] = [];
    for (const entry of meshes) {
      if (entry.removed || entry.geometry.disposed || entry.geometry.indices.length === 0) continue;
      let insts: CpuInstanceInput[] | undefined;
      if (entry.instances && entry.instances.length >= 16) {
        const count = Math.floor(entry.instances.length / 16);
        insts = [];
        for (let i = 0; i < count; i++) {
          insts.push({
            id: `${entry.id}#${i}`,
            transform: entry.instances.subarray(i * 16, i * 16 + 16),
          });
        }
      }
      cpuMeshes.push({
        id: entry.id,
        positions: entry.geometry.positions,
        normals: entry.geometry.normals,
        indices: entry.geometry.indices,
        topology: entry.geometry.topology,
        color: entry.color,
        opacity: entry.opacity,
        unlit: entry.unlit,
        doubleSided: entry.doubleSided,
        pickable: entry.pickable,
        transform: entry.transform,
        ...(insts ? { instances: insts } : {}),
      });
    }
    renderer.setMeshes(cpuMeshes);
  };

  const render = (): void => {
    if (disposed) return;
    syncRendererState();
    renderer.render();
    for (const m of meshes) m.dirty = false;
  };

  const requestRender = (): void => {
    if (disposed) return;
    if (typeof requestAnimationFrame === 'function') {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        render();
      });
    } else {
      render();
    }
  };

  const core = {
    canvas,
    camera,
    cpuRenderer: renderer,
    get unsupportedFeatures(): ReadonlySet<string> {
      return renderer.unsupportedFeatures;
    },
    get lights(): Light[] { return lights; },
    set lights(value: Light[]) { lights = value; },
    get environment(): Environment { return environment; },
    set environment(value: Environment) {
      environment = value;
      if (value?.ambientOcclusion) renderer.markUnsupportedFeature('ambient-occlusion');
    },
    get clipPlane(): ClipPlane | null { return clipPlane; },
    set clipPlane(value: ClipPlane | null) {
      clipPlane = value;
      if (value?.cap) renderer.markUnsupportedFeature('section-cap-stencil');
    },
    get surfaceAnalysis(): Required<SurfaceAnalysisOptions> { return surfaceAnalysis; },
    set surfaceAnalysis(value: SurfaceAnalysisOptions | null) {
      surfaceAnalysis = value ? { ...DEFAULT_SURFACE_ANALYSIS, ...value } : { ...DEFAULT_SURFACE_ANALYSIS };
      if (surfaceAnalysis.mode !== 'none') {
        renderer.markUnsupportedFeature(`surface-analysis:${surfaceAnalysis.mode}`);
      }
    },
    get ready(): boolean { return !disposed; },
    recovery: null,
    stats: { deviceLosses: 0 },
    computeDevice: null,
    onRecover: null as (() => void) | null,
    onRecoverError: null as ((error: Error) => void) | null,
    setBackground(rgb: ReadVec3): void {
      renderer.setBackground(rgb);
    },
    setSize(nextWidth: number, nextHeight: number): void {
      renderer.setSize(nextWidth, nextHeight);
      requestRender();
    },
    createGeometry(input: GeometryInput): CpuCoreGeometry {
      const positions = toFloat32(input.positions);
      const vertexCount = Math.floor(positions.length / 3);
      const topology: 'triangles' | 'lines' = input.topology === 'lines' ? 'lines' : 'triangles';
      const indices = toUint32(input.indices, vertexCount);
      const normals = input.normals ? toFloat32(input.normals) : new Float32Array(positions.length);
      const rec: CpuCoreGeometry = {
        positions,
        normals,
        indices,
        topology,
        disposed: false,
        gpu: null,
        scalarGpu: null,
        dispose() {
          rec.disposed = true;
          rec.gpu = null;
          rec.scalarGpu = null;
        },
      };
      return rec;
    },
    add(geometry: CpuCoreGeometry, options: AddMeshOptions): Mesh {
      const rawColor = options.material?.color;
      const color: Vec3 = Array.isArray(rawColor) && rawColor.length >= 3
        ? [clamp01(Number(rawColor[0])), clamp01(Number(rawColor[1])), clamp01(Number(rawColor[2]))]
        : [0.65, 0.72, 0.8];
      const opacity = options.material?.opacity !== undefined ? clamp01(Number(options.material.opacity)) : 1;
      if (options.material?.shader) renderer.markUnsupportedFeature('custom-shader');
      if (options.castShadow) renderer.markUnsupportedFeature('shadows');
      const transform = options.transform ? toFloat32(options.transform) : IDENTITY_MAT4;
      const instances = options.instances?.transforms ? toFloat32(options.instances.transforms) : null;
      const id = options.name ?? `cpu-mesh-${meshCounter++}`;
      const entry: CpuCoreMeshEntry = {
        id,
        geometry,
        color,
        opacity,
        unlit: Boolean(options.material?.unlit),
        doubleSided: options.material?.doubleSided ?? true,
        transform,
        instances,
        name: options.name,
        pickable: options.pickable !== false,
        dirty: true,
        materialState: null,
        mapState: null,
        removed: false,
        remove() {
          entry.removed = true;
          const idx = meshes.indexOf(entry);
          if (idx >= 0) meshes.splice(idx, 1);
        },
      };
      meshes.push(entry);
      return entry as unknown as Mesh;
    },
    requestRender,
    render,
    async frame(): Promise<void> {
      render();
    },
    async pick(x: number, y: number): Promise<{ mesh: Mesh } | null> {
      if (disposed) return null;
      syncRendererState();
      const size = renderer.getSize();
      const rect = typeof canvas.getBoundingClientRect === 'function' ? canvas.getBoundingClientRect() : null;
      const cssW = rect && rect.width > 0 ? rect.width : size.width;
      const cssH = rect && rect.height > 0 ? rect.height : size.height;
      const hit = renderer.pickFace(x, y, { viewportWidth: cssW, viewportHeight: cssH });
      if (!hit) return null;
      const found = meshes.find(m => !m.removed && m.id === hit.bodyId);
      return found ? { mesh: found as unknown as Mesh } : null;
    },
    async capture(): Promise<{ width: number; height: number; data: Uint8Array }> {
      if (disposed) {
        const size = renderer.getSize();
        return { width: size.width, height: size.height, data: new Uint8Array(size.width * size.height * 4) };
      }
      syncRendererState();
      return renderer.capture();
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      meshes.length = 0;
      renderer.dispose();
    },
  };

  return core as unknown as Core & { readonly unsupportedFeatures: ReadonlySet<string>; readonly cpuRenderer: CpuSoftwareRenderer };
}
