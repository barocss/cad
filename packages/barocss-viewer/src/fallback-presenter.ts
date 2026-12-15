/**
 * Universal fallback renderer backends for `@barocss/viewer` when WebGPU is unavailable
 * (Safari < 18, iOS WebViews, VDI, Firefox without WebGPU, headless/SSR environments).
 *
 * Degradation chain: WebGPU -> WebGL2 (GLSL ES 3.00) -> 2D Canvas (software painter's projection)
 * plus pure SSR-safe `renderDisplayMeshesSvg` vector projection.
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
import { validateMeshCamera, type MeshCamera } from '@barocss/gpu';
import { prepareViewerDisplayMeshes, type ViewerDisplayMeshInputV0 } from './display-mesh.js';
import { resolveOrthoHalfHeight } from './camera-projection.js';
import { createCpuFallbackCore } from './cpu-renderer.js';
import { cameraForBounds, check } from './viewer-math.js';
import { PALETTE } from './viewer-parse.js';

type Vec3 = [number, number, number];
type ReadVec3 = readonly [number, number, number];

export type ViewerRenderBackend = 'webgpu' | 'webgl2' | 'cpu' | '2d-canvas';
export type ViewerFallbackMode = 'none' | 'auto' | 'webgl2' | 'cpu' | '2d-canvas';

export interface FallbackCoreResult {
  readonly backend: 'webgl2' | 'cpu' | '2d-canvas';
  readonly core: Core;
  readonly reason: string;
}

export interface DisplayMeshSvgOptions {
  readonly width?: number;
  readonly height?: number;
  readonly mmToSceneUnit?: number;
  readonly background?: ReadVec3;
  readonly camera?: MeshCamera;
  readonly strokeWidth?: number;
  readonly palette?: readonly ReadVec3[];
}

interface FallbackCameraState {
  projection: 'perspective' | 'orthographic';
  position: Vec3;
  target: Vec3;
  up: Vec3;
  fovY: number;
  halfHeight: number;
  near: number;
  far: number;
  autoClip: boolean;
}

interface FallbackGeometryData {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  readonly topology: 'triangles' | 'lines';
  disposed: boolean;
  gpu: unknown;
  scalarGpu: unknown;
  dispose(): void;
}

interface FallbackMeshEntry {
  readonly geometry: FallbackGeometryData;
  readonly color: Vec3;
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

const IDENTITY_MAT4 = new Float32Array([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
]);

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

const MAX_FALLBACK_CANVAS_DIM = 8192;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function clampCanvasDim(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(MAX_FALLBACK_CANVAS_DIM, Math.round(value)));
}

function toFloat32(values: ArrayLike<number>): Float32Array {
  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const v = Number(values[i]);
    out[i] = Number.isFinite(v) ? v : 0;
  }
  return out;
}

function toUint32(values: ArrayLike<number> | undefined, vertexCount: number): Uint32Array {
  if (values) {
    if (values instanceof Uint32Array) return new Uint32Array(values);
    const out = new Uint32Array(values.length);
    for (let i = 0; i < values.length; i++) out[i] = Number(values[i]) >>> 0;
    return out;
  }
  const out = new Uint32Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) out[i] = i;
  return out;
}

function computeTriangleNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const normals = new Float32Array(positions.length);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const ia = indices[i] * 3;
    const ib = indices[i + 1] * 3;
    const ic = indices[i + 2] * 3;
    if (ia + 2 >= positions.length || ib + 2 >= positions.length || ic + 2 >= positions.length) continue;
    const abx = positions[ib] - positions[ia];
    const aby = positions[ib + 1] - positions[ia + 1];
    const abz = positions[ib + 2] - positions[ia + 2];
    const acx = positions[ic] - positions[ia];
    const acy = positions[ic + 1] - positions[ia + 1];
    const acz = positions[ic + 2] - positions[ia + 2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    normals[ia] += nx; normals[ia + 1] += ny; normals[ia + 2] += nz;
    normals[ib] += nx; normals[ib + 1] += ny; normals[ib + 2] += nz;
    normals[ic] += nx; normals[ic + 1] += ny; normals[ic + 2] += nz;
  }
  for (let i = 0; i + 2 < normals.length; i += 3) {
    const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
    if (len > 1e-8) {
      normals[i] /= len;
      normals[i + 1] /= len;
      normals[i + 2] /= len;
    } else {
      normals[i] = 0;
      normals[i + 1] = 1;
      normals[i + 2] = 0;
    }
  }
  return normals;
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
    // Pick a reference axis guaranteed non-collinear with z so x and y always form a rank-3 orthonormal basis (#3975).
    const refX = Math.abs(zx) < 0.9 ? 1 : 0;
    const refY = Math.abs(zx) < 0.9 ? 0 : 1;
    xx = refY * zz;
    xy = -refX * zz;
    xz = refX * zy - refY * zx;
    const fbLen = Math.hypot(xx, xy, xz);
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

function createFallbackCameraState(): FallbackCameraState {
  let explicitHalfHeight: number | undefined;
  return {
    projection: 'perspective',
    position: [0, 0, 6],
    target: [0, 0, 0],
    up: [0, 1, 0],
    fovY: 45,
    get halfHeight(): number {
      if (explicitHalfHeight !== undefined && Number.isFinite(explicitHalfHeight) && explicitHalfHeight > 0) {
        return explicitHalfHeight;
      }
      const dx = this.position[0] - this.target[0];
      const dy = this.position[1] - this.target[1];
      const dz = this.position[2] - this.target[2];
      const dist = Math.max(1e-4, Math.hypot(dx, dy, dz));
      const fov = Math.max(1, Math.min(175, Number.isFinite(this.fovY) ? this.fovY : 45));
      return Math.max(1e-4, resolveOrthoHalfHeight(fov, dist));
    },
    set halfHeight(value: number) {
      explicitHalfHeight = Number.isFinite(value) && value > 0 ? value : undefined;
    },
    near: 0.01,
    far: 100,
    autoClip: false,
  };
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

function projectionMatrixForCamera(camera: FallbackCameraState, aspect: number): Float32Array {
  if (camera.projection === 'orthographic') {
    return orthographicMatrix(camera.halfHeight, aspect, camera.near, camera.far);
  }
  return perspectiveMatrix(camera.fovY, aspect, camera.near, camera.far);
}

function transformPoint(m: Float32Array, x: number, y: number, z: number): [number, number, number] {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

function projectPoint(
  vp: Float32Array,
  x: number,
  y: number,
  z: number,
  width: number,
  height: number,
): { readonly sx: number; readonly sy: number; readonly ndcZ: number; readonly clipW: number } {
  const cx = vp[0] * x + vp[4] * y + vp[8] * z + vp[12];
  const cy = vp[1] * x + vp[5] * y + vp[9] * z + vp[13];
  const cz = vp[2] * x + vp[6] * y + vp[10] * z + vp[14];
  const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
  const invW = Math.abs(cw) > 1e-8 ? 1 / cw : 1;
  const ndcX = cx * invW;
  const ndcY = cy * invW;
  const ndcZ = cz * invW;
  return {
    sx: (ndcX * 0.5 + 0.5) * width,
    sy: (0.5 - ndcY * 0.5) * height,
    ndcZ,
    clipW: cw,
  };
}

function resolveLightParameters(lights: readonly Light[], environment: Environment | null): {
  readonly lightDir: Vec3;
  readonly ambient: number;
  readonly directional: number;
} {
  let lightDir: Vec3 = [-0.55, 0.72, 0.42];
  let directional = 0.65;
  for (const light of lights) {
    if (light.kind === 'directional') {
      const d = light.direction;
      const len = Math.hypot(d[0], d[1], d[2]);
      if (Number.isFinite(len) && len > 1e-12) {
        lightDir = [-d[0] / len, -d[1] / len, -d[2] / len];
      }
      directional = clamp01(light.intensity ?? 0.65);
      break;
    }
  }
  const ambient = clamp01(environment?.ambient ?? 0.35);
  return { lightDir, ambient, directional };
}

function createGeometryRecord(input: GeometryInput): FallbackGeometryData {
  const positions = toFloat32(input.positions);
  const vertexCount = Math.floor(positions.length / 3);
  const topology: 'triangles' | 'lines' = input.topology === 'lines' ? 'lines' : 'triangles';
  const indices = toUint32(input.indices, vertexCount);
  const normals = input.normals
    ? toFloat32(input.normals)
    : topology === 'triangles'
      ? computeTriangleNormals(positions, indices)
      : new Float32Array(positions.length);
  const record: FallbackGeometryData = {
    positions,
    normals,
    indices,
    topology,
    disposed: false,
    gpu: null,
    scalarGpu: null,
    dispose() {
      record.disposed = true;
      record.gpu = null;
      record.scalarGpu = null;
    },
  };
  return record;
}

function createMeshEntry(
  geometry: FallbackGeometryData,
  options: AddMeshOptions,
  meshes: FallbackMeshEntry[],
): FallbackMeshEntry {
  const rawColor = options.material?.color;
  const color: Vec3 = Array.isArray(rawColor) && rawColor.length >= 3
    ? [Number(rawColor[0]) || 0, Number(rawColor[1]) || 0, Number(rawColor[2]) || 0]
    : [0.65, 0.72, 0.8];
  const transform = options.transform ? toFloat32(options.transform) : IDENTITY_MAT4;
  const instances = options.instances?.transforms ? toFloat32(options.instances.transforms) : null;
  const entry: FallbackMeshEntry = {
    geometry,
    color,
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
  return entry;
}

const WEBGL2_VERT_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_position;
layout(location = 1) in vec3 a_normal;
uniform mat4 u_viewProj;
uniform mat4 u_model;
out vec3 v_worldPos;
out vec3 v_worldNormal;
void main() {
  vec4 wp = u_model * vec4(a_position, 1.0);
  v_worldPos = wp.xyz;
  v_worldNormal = mat3(u_model) * a_normal;
  gl_Position = u_viewProj * wp;
}`;

const WEBGL2_FRAG_SRC = `#version 300 es
precision highp float;
in vec3 v_worldPos;
in vec3 v_worldNormal;
uniform vec3 u_color;
uniform vec3 u_lightDir;
uniform float u_ambient;
uniform float u_directional;
uniform int u_unlit;
uniform int u_clipEnabled;
uniform vec4 u_clipPlane;
out vec4 outColor;
void main() {
  if (u_clipEnabled != 0 && dot(v_worldPos, u_clipPlane.xyz) + u_clipPlane.w < 0.0) {
    discard;
  }
  if (u_unlit != 0) {
    outColor = vec4(u_color, 1.0);
    return;
  }
  vec3 n = normalize(v_worldNormal);
  if (!gl_FrontFacing) n = -n;
  float ndl = max(dot(n, normalize(u_lightDir)), 0.0);
  float shade = clamp(u_ambient + u_directional * (0.2 + 0.8 * ndl), 0.0, 1.0);
  outColor = vec4(u_color * shade, 1.0);
}`;

function compileWebGL2Program(gl: WebGL2RenderingContext): WebGLProgram | null {
  const compile = (type: number, source: string): WebGLShader | null => {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  };
  const vert = compile(gl.VERTEX_SHADER, WEBGL2_VERT_SRC);
  const frag = compile(gl.FRAGMENT_SHADER, WEBGL2_FRAG_SRC);
  if (!vert || !frag) {
    if (vert) gl.deleteShader(vert);
    if (frag) gl.deleteShader(frag);
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vert);
    gl.deleteShader(frag);
    return null;
  }
  gl.attachShader(program, vert);
  gl.attachShader(program, frag);
  gl.linkProgram(program);
  gl.deleteShader(vert);
  gl.deleteShader(frag);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

interface WebGL2Buffers {
  readonly vao: WebGLVertexArrayObject | null;
  readonly posBuf: WebGLBuffer | null;
  readonly normBuf: WebGLBuffer | null;
  readonly idxBuf: WebGLBuffer | null;
  readonly count: number;
}

function probeWebGL2ShaderCompilation(): boolean {
  let probeCanvas: OffscreenCanvas | HTMLCanvasElement | null = null;
  try {
    if (typeof OffscreenCanvas === 'function') {
      probeCanvas = new OffscreenCanvas(1, 1);
    } else if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      const el = document.createElement('canvas');
      el.width = 1;
      el.height = 1;
      probeCanvas = el;
    }
  } catch {
    probeCanvas = null;
  }
  if (!probeCanvas || typeof probeCanvas.getContext !== 'function') {
    // No offscreen/DOM canvas available (e.g. headless mock canvas): defer to target canvas.
    return true;
  }
  let probeGl: WebGL2RenderingContext | null = null;
  try {
    probeGl = probeCanvas.getContext('webgl2', {
      antialias: false,
      preserveDrawingBuffer: false,
      alpha: true,
    }) as WebGL2RenderingContext | null;
  } catch {
    return true;
  }
  if (!probeGl) {
    // Temporary canvas could not obtain WebGL2; defer to target canvas (which may be a mock or also return null without locking 2D).
    return true;
  }
  const program = compileWebGL2Program(probeGl);
  const ok = program !== null;
  if (program) probeGl.deleteProgram(program);
  try {
    probeGl.getExtension?.('WEBGL_lose_context')?.loseContext();
  } catch {
    /* ignore optional context-loss cleanup failure */
  }
  return ok;
}

interface WebGL2ProgramState {
  readonly program: WebGLProgram;
  readonly uViewProj: WebGLUniformLocation | null;
  readonly uModel: WebGLUniformLocation | null;
  readonly uColor: WebGLUniformLocation | null;
  readonly uLightDir: WebGLUniformLocation | null;
  readonly uAmbient: WebGLUniformLocation | null;
  readonly uDirectional: WebGLUniformLocation | null;
  readonly uUnlit: WebGLUniformLocation | null;
  readonly uClipEnabled: WebGLUniformLocation | null;
  readonly uClipPlane: WebGLUniformLocation | null;
}

function resolveWebGL2ProgramState(gl: WebGL2RenderingContext): WebGL2ProgramState | null {
  const program = compileWebGL2Program(gl);
  if (!program) return null;
  return {
    program,
    uViewProj: gl.getUniformLocation(program, 'u_viewProj'),
    uModel: gl.getUniformLocation(program, 'u_model'),
    uColor: gl.getUniformLocation(program, 'u_color'),
    uLightDir: gl.getUniformLocation(program, 'u_lightDir'),
    uAmbient: gl.getUniformLocation(program, 'u_ambient'),
    uDirectional: gl.getUniformLocation(program, 'u_directional'),
    uUnlit: gl.getUniformLocation(program, 'u_unlit'),
    uClipEnabled: gl.getUniformLocation(program, 'u_clipEnabled'),
    uClipPlane: gl.getUniformLocation(program, 'u_clipPlane'),
  };
}

function tryCreateWebGL2FallbackCore(canvas: HTMLCanvasElement, initialBackground: ReadVec3): Core | null {
  if (typeof canvas.getContext !== 'function') return null;
  // Pre-validate shader compilation on a temporary offscreen/detached canvas so a shader
  // failure never permanently locks the target <canvas> against getContext('2d') (#3793).
  if (!probeWebGL2ShaderCompilation()) return null;

  let gl: WebGL2RenderingContext | null = null;
  try {
    gl = canvas.getContext('webgl2', {
      antialias: true,
      preserveDrawingBuffer: true,
      alpha: true,
    }) as WebGL2RenderingContext | null;
  } catch {
    return null;
  }
  if (!gl) return null;

  let programState: WebGL2ProgramState | null = resolveWebGL2ProgramState(gl);
  if (!programState) return null;

  let disposed = false;
  let contextLost = Boolean(gl.isContextLost?.());
  let width = clampCanvasDim(canvas.width || 300, 300);
  let height = clampCanvasDim(canvas.height || 150, 150);
  let background: Vec3 = [clamp01(initialBackground[0]), clamp01(initialBackground[1]), clamp01(initialBackground[2])];
  let lights: Light[] = [];
  let environment: Environment = { ...DEFAULT_ENV };
  let clipPlane: ClipPlane | null = null;
  let surfaceAnalysis: Required<SurfaceAnalysisOptions> = { ...DEFAULT_SURFACE_ANALYSIS };
  let rafId: number | null = null;
  const meshes: FallbackMeshEntry[] = [];
  const bufferCache = new Map<FallbackGeometryData, WebGL2Buffers>();

  const camera: FallbackCameraState = createFallbackCameraState();

  const isLost = (): boolean => contextLost || Boolean(gl?.isContextLost?.());

  const releaseGeometryBuffers = (geom: FallbackGeometryData): void => {
    const cached = bufferCache.get(geom);
    if (!cached) return;
    bufferCache.delete(geom);
    if (isLost()) return;
    if (cached.vao) gl.deleteVertexArray(cached.vao);
    if (cached.posBuf) gl.deleteBuffer(cached.posBuf);
    if (cached.normBuf) gl.deleteBuffer(cached.normBuf);
    if (cached.idxBuf) gl.deleteBuffer(cached.idxBuf);
  };

  const ensureBuffers = (geom: FallbackGeometryData): WebGL2Buffers => {
    const existing = bufferCache.get(geom);
    if (existing && geom.gpu !== null) return existing;
    if (existing) releaseGeometryBuffers(geom);
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const posBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, geom.positions, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

    const normBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, normBuf);
    gl.bufferData(gl.ARRAY_BUFFER, geom.normals, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);

    const idxBuf = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geom.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);

    const created: WebGL2Buffers = { vao, posBuf, normBuf, idxBuf, count: geom.indices.length };
    geom.gpu = created;
    bufferCache.set(geom, created);
    return created;
  };

  const render = (): void => {
    if (disposed || isLost() || !programState) return;
    const ps = programState;
    gl.viewport(0, 0, width, height);
    gl.clearColor(background[0], background[1], background[2], 1);
    gl.enable(gl.DEPTH_TEST);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.useProgram(ps.program);
    const view = lookAtMatrix(camera.position, camera.target, camera.up);
    const proj = projectionMatrixForCamera(camera, width / Math.max(1, height));
    const viewProj = mat4Multiply(proj, view);
    gl.uniformMatrix4fv(ps.uViewProj, false, viewProj);

    const { lightDir, ambient, directional } = resolveLightParameters(lights, environment);
    gl.uniform3f(ps.uLightDir, lightDir[0], lightDir[1], lightDir[2]);
    gl.uniform1f(ps.uAmbient, ambient);
    gl.uniform1f(ps.uDirectional, directional);
    if (clipPlane) {
      gl.uniform1i(ps.uClipEnabled, 1);
      // Standard section-plane contract: keep dot(normal, pos) - offset >= 0, discard < 0 (#3792).
      gl.uniform4f(ps.uClipPlane, clipPlane.normal[0], clipPlane.normal[1], clipPlane.normal[2], -clipPlane.offset);
    } else {
      gl.uniform1i(ps.uClipEnabled, 0);
      gl.uniform4f(ps.uClipPlane, 0, 0, 1, 0);
    }

    for (const mesh of meshes) {
      if (mesh.removed || mesh.geometry.disposed || mesh.geometry.indices.length === 0) continue;
      const buffers = ensureBuffers(mesh.geometry);
      gl.bindVertexArray(buffers.vao);
      gl.uniform3f(ps.uColor, mesh.color[0], mesh.color[1], mesh.color[2]);
      gl.uniform1i(ps.uUnlit, mesh.unlit || mesh.geometry.topology === 'lines' ? 1 : 0);
      if (mesh.doubleSided) gl.disable(gl.CULL_FACE);
      else gl.enable(gl.CULL_FACE);

      const mode = mesh.geometry.topology === 'lines' ? gl.LINES : gl.TRIANGLES;
      if (mesh.instances && mesh.instances.length >= 16) {
        const count = Math.floor(mesh.instances.length / 16);
        for (let i = 0; i < count; i++) {
          const instMat = mesh.instances.subarray(i * 16, i * 16 + 16);
          const combined = mat4Multiply(mesh.transform, instMat);
          gl.uniformMatrix4fv(ps.uModel, false, combined);
          gl.drawElements(mode, buffers.count, gl.UNSIGNED_INT, 0);
        }
      } else {
        gl.uniformMatrix4fv(ps.uModel, false, mesh.transform);
        gl.drawElements(mode, buffers.count, gl.UNSIGNED_INT, 0);
      }
      mesh.dirty = false;
    }
    gl.bindVertexArray(null);
  };

  const requestRender = (): void => {
    if (disposed || isLost()) return;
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

  const onContextLost = (event: Event): void => {
    event.preventDefault?.();
    if (disposed) return;
    contextLost = true;
    core.stats.deviceLosses += 1;
    programState = null;
    bufferCache.clear();
    for (const mesh of meshes) {
      mesh.geometry.gpu = null;
      mesh.geometry.scalarGpu = null;
      mesh.dirty = true;
    }
  };

  const onContextRestored = (): void => {
    if (disposed) return;
    contextLost = false;
    bufferCache.clear();
    for (const mesh of meshes) {
      mesh.geometry.gpu = null;
      mesh.geometry.scalarGpu = null;
      mesh.dirty = true;
    }
    const nextState = resolveWebGL2ProgramState(gl);
    if (!nextState) {
      programState = null;
      core.onRecoverError?.(new Error('WebGL2 fallback shader program failed to recompile after context restore.'));
      return;
    }
    programState = nextState;
    render();
    core.onRecover?.();
  };

  if (typeof canvas.addEventListener === 'function') {
    canvas.addEventListener('webglcontextlost', onContextLost);
    canvas.addEventListener('webglcontextrestored', onContextRestored);
  }

  const core = {
    canvas,
    camera,
    get lights(): Light[] { return lights; },
    set lights(value: Light[]) { lights = value; },
    get environment(): Environment { return environment; },
    set environment(value: Environment) { environment = value; },
    get clipPlane(): ClipPlane | null { return clipPlane; },
    set clipPlane(value: ClipPlane | null) { clipPlane = value; },
    get surfaceAnalysis(): Required<SurfaceAnalysisOptions> { return surfaceAnalysis; },
    set surfaceAnalysis(value: SurfaceAnalysisOptions | null) {
      surfaceAnalysis = value ? { ...DEFAULT_SURFACE_ANALYSIS, ...value } : { ...DEFAULT_SURFACE_ANALYSIS };
    },
    get ready(): boolean { return !disposed && !isLost() && programState !== null; },
    recovery: null,
    stats: { deviceLosses: 0 },
    computeDevice: null,
    onRecover: null as (() => void) | null,
    onRecoverError: null as ((error: Error) => void) | null,
    setBackground(rgb: ReadVec3): void {
      background = [clamp01(rgb[0]), clamp01(rgb[1]), clamp01(rgb[2])];
    },
    setSize(nextWidth: number, nextHeight: number): void {
      width = clampCanvasDim(nextWidth, width);
      height = clampCanvasDim(nextHeight, height);
      requestRender();
    },
    createGeometry(input: GeometryInput): FallbackGeometryData {
      const record = createGeometryRecord(input);
      const origDispose = record.dispose;
      record.dispose = () => {
        releaseGeometryBuffers(record);
        origDispose();
      };
      return record;
    },
    add(geometry: FallbackGeometryData, options: AddMeshOptions): Mesh {
      return createMeshEntry(geometry, options, meshes) as unknown as Mesh;
    },
    requestRender,
    render,
    async frame(): Promise<void> {
      render();
    },
    async pick(): Promise<{ mesh: Mesh } | null> {
      return null;
    },
    async capture(): Promise<{ width: number; height: number; data: Uint8Array }> {
      if (disposed || isLost() || !programState) {
        const blank = new Uint8Array(width * height * 4);
        const r = Math.round(clamp01(background[0]) * 255);
        const g = Math.round(clamp01(background[1]) * 255);
        const b = Math.round(clamp01(background[2]) * 255);
        for (let i = 0; i < blank.length; i += 4) {
          blank[i] = r; blank[i + 1] = g; blank[i + 2] = b; blank[i + 3] = 255;
        }
        return { width, height, data: blank };
      }
      render();
      const raw = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, raw);
      const flipped = new Uint8Array(raw.length);
      const rowBytes = width * 4;
      for (let y = 0; y < height; y++) {
        const srcStart = (height - 1 - y) * rowBytes;
        flipped.set(raw.subarray(srcStart, srcStart + rowBytes), y * rowBytes);
      }
      return { width, height, data: flipped };
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      if (typeof canvas.removeEventListener === 'function') {
        canvas.removeEventListener('webglcontextlost', onContextLost);
        canvas.removeEventListener('webglcontextrestored', onContextRestored);
      }
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      for (const geom of [...bufferCache.keys()]) releaseGeometryBuffers(geom);
      meshes.length = 0;
      if (programState && !isLost()) {
        gl.deleteProgram(programState.program);
      }
      programState = null;
    },
  };

  return core as unknown as Core;
}

interface ProjectedTriangle {
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  readonly cx: number;
  readonly cy: number;
  readonly depth: number;
  readonly fill: string;
  readonly stroke: string;
  readonly bodyId?: string;
}

function rgbCss(color: ReadVec3, shade = 1): string {
  const r = Math.round(clamp01(color[0] * shade) * 255);
  const g = Math.round(clamp01(color[1] * shade) * 255);
  const b = Math.round(clamp01(color[2] * shade) * 255);
  return `rgb(${r},${g},${b})`;
}

function projectMeshTriangles(
  meshes: readonly FallbackMeshEntry[],
  vp: Float32Array,
  width: number,
  height: number,
  lightDir: Vec3,
  ambient: number,
  directional: number,
  clipPlane: ClipPlane | null,
  cullBackfaces = false,
): { readonly triangles: ProjectedTriangle[]; readonly lines: { readonly ax: number; readonly ay: number; readonly bx: number; readonly by: number; readonly color: string }[] } {
  const triangles: ProjectedTriangle[] = [];
  const lines: { readonly ax: number; readonly ay: number; readonly bx: number; readonly by: number; readonly color: string }[] = [];
  const lLen = Math.hypot(lightDir[0], lightDir[1], lightDir[2]) || 1;
  const lx = lightDir[0] / lLen;
  const ly = lightDir[1] / lLen;
  const lz = lightDir[2] / lLen;

  for (const mesh of meshes) {
    if (mesh.removed || mesh.geometry.disposed) continue;
    const { positions, indices, topology } = mesh.geometry;
    const matrices: Float32Array[] = [];
    if (mesh.instances && mesh.instances.length >= 16) {
      const count = Math.floor(mesh.instances.length / 16);
      for (let i = 0; i < count; i++) {
        matrices.push(mat4Multiply(mesh.transform, mesh.instances.subarray(i * 16, i * 16 + 16)));
      }
    } else {
      matrices.push(mesh.transform);
    }

    for (const model of matrices) {
      if (topology === 'lines') {
        const stroke = rgbCss(mesh.color, 1);
        for (let i = 0; i + 1 < indices.length; i += 2) {
          const ia = indices[i] * 3;
          const ib = indices[i + 1] * 3;
          if (ia + 2 >= positions.length || ib + 2 >= positions.length) continue;
          const wa = transformPoint(model, positions[ia], positions[ia + 1], positions[ia + 2]);
          const wb = transformPoint(model, positions[ib], positions[ib + 1], positions[ib + 2]);
          if (clipPlane) {
            const mx = 0.5 * (wa[0] + wb[0]);
            const my = 0.5 * (wa[1] + wb[1]);
            const mz = 0.5 * (wa[2] + wb[2]);
            if (mx * clipPlane.normal[0] + my * clipPlane.normal[1] + mz * clipPlane.normal[2] - clipPlane.offset < 0) {
              continue;
            }
          }
          const pa = projectPoint(vp, wa[0], wa[1], wa[2], width, height);
          const pb = projectPoint(vp, wb[0], wb[1], wb[2], width, height);
          if (pa.clipW <= 0 || pb.clipW <= 0
            || !Number.isFinite(pa.sx) || !Number.isFinite(pa.sy)
            || !Number.isFinite(pb.sx) || !Number.isFinite(pb.sy)) continue;
          lines.push({ ax: pa.sx, ay: pa.sy, bx: pb.sx, by: pb.sy, color: stroke });
        }
        continue;
      }

      for (let i = 0; i + 2 < indices.length; i += 3) {
        const ia = indices[i] * 3;
        const ib = indices[i + 1] * 3;
        const ic = indices[i + 2] * 3;
        if (ia + 2 >= positions.length || ib + 2 >= positions.length || ic + 2 >= positions.length) continue;
        const wa = transformPoint(model, positions[ia], positions[ia + 1], positions[ia + 2]);
        const wb = transformPoint(model, positions[ib], positions[ib + 1], positions[ib + 2]);
        const wc = transformPoint(model, positions[ic], positions[ic + 1], positions[ic + 2]);

        if (clipPlane) {
          const cx = (wa[0] + wb[0] + wc[0]) / 3;
          const cy = (wa[1] + wb[1] + wc[1]) / 3;
          const cz = (wa[2] + wb[2] + wc[2]) / 3;
          // Standard section-plane contract: keep dot(normal, pos) - offset >= 0, discard < 0 (#3792).
          if (cx * clipPlane.normal[0] + cy * clipPlane.normal[1] + cz * clipPlane.normal[2] - clipPlane.offset < 0) {
            continue;
          }
        }

        const pa = projectPoint(vp, wa[0], wa[1], wa[2], width, height);
        const pb = projectPoint(vp, wb[0], wb[1], wb[2], width, height);
        const pc = projectPoint(vp, wc[0], wc[1], wc[2], width, height);
        if (pa.clipW <= 0 || pb.clipW <= 0 || pc.clipW <= 0
          || !Number.isFinite(pa.sx) || !Number.isFinite(pa.sy) || !Number.isFinite(pa.ndcZ)
          || !Number.isFinite(pb.sx) || !Number.isFinite(pb.sy) || !Number.isFinite(pb.ndcZ)
          || !Number.isFinite(pc.sx) || !Number.isFinite(pc.sy) || !Number.isFinite(pc.ndcZ)) continue;

        if (cullBackfaces && !mesh.doubleSided) {
          // Screen space has Y-down; outward CCW 3D triangles project to negative 2D signed area.
          const signedArea2 = (pb.sx - pa.sx) * (pc.sy - pa.sy) - (pb.sy - pa.sy) * (pc.sx - pa.sx);
          if (signedArea2 >= 0) continue;
        }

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
        const ndl = Math.abs(nx * lx + ny * ly + nz * lz);
        const shade = mesh.unlit ? 1 : clamp01(ambient + directional * (0.25 + 0.75 * ndl));
        const fill = rgbCss(mesh.color, shade);
        triangles.push({
          ax: pa.sx,
          ay: pa.sy,
          bx: pb.sx,
          by: pb.sy,
          cx: pc.sx,
          cy: pc.sy,
          depth: (pa.ndcZ + pb.ndcZ + pc.ndcZ) / 3,
          fill,
          stroke: fill,
          bodyId: mesh.name,
        });
      }
    }
  }

  triangles.sort((a, b) => b.depth - a.depth);
  return { triangles, lines };
}

function createCanvas2DFallbackCore(canvas: HTMLCanvasElement, initialBackground: ReadVec3): Core {
  let ctx: CanvasRenderingContext2D | null = null;
  if (typeof canvas.getContext === 'function') {
    try {
      ctx = canvas.getContext('2d') as CanvasRenderingContext2D | null;
    } catch {
      ctx = null;
    }
  }
  if (!ctx) {
    throw new Error('2D Canvas fallback requested, but canvas.getContext("2d") returned null');
  }

  let disposed = false;
  let width = clampCanvasDim(canvas.width || 300, 300);
  let height = clampCanvasDim(canvas.height || 150, 150);
  let background: Vec3 = [clamp01(initialBackground[0]), clamp01(initialBackground[1]), clamp01(initialBackground[2])];
  let lights: Light[] = [];
  let environment: Environment = { ...DEFAULT_ENV };
  let clipPlane: ClipPlane | null = null;
  let surfaceAnalysis: Required<SurfaceAnalysisOptions> = { ...DEFAULT_SURFACE_ANALYSIS };
  let rafId: number | null = null;
  const meshes: FallbackMeshEntry[] = [];

  const camera: FallbackCameraState = createFallbackCameraState();

  const render = (): void => {
    if (disposed || !ctx) return;
    ctx.fillStyle = rgbCss(background, 1);
    ctx.fillRect(0, 0, width, height);

    const view = lookAtMatrix(camera.position, camera.target, camera.up);
    const proj = projectionMatrixForCamera(camera, width / Math.max(1, height));
    const vp = mat4Multiply(proj, view);
    const { lightDir, ambient, directional } = resolveLightParameters(lights, environment);
    const { triangles, lines } = projectMeshTriangles(
      meshes,
      vp,
      width,
      height,
      lightDir,
      ambient,
      directional,
      clipPlane,
      true,
    );

    ctx.lineWidth = 0.6;
    for (const tri of triangles) {
      ctx.beginPath();
      ctx.moveTo(tri.ax, tri.ay);
      ctx.lineTo(tri.bx, tri.by);
      ctx.lineTo(tri.cx, tri.cy);
      ctx.closePath();
      ctx.fillStyle = tri.fill;
      ctx.fill();
      ctx.strokeStyle = tri.stroke;
      ctx.stroke();
    }

    ctx.lineWidth = 1.25;
    for (const line of lines) {
      ctx.beginPath();
      ctx.moveTo(line.ax, line.ay);
      ctx.lineTo(line.bx, line.by);
      ctx.strokeStyle = line.color;
      ctx.stroke();
    }

    for (const mesh of meshes) mesh.dirty = false;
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
    get lights(): Light[] { return lights; },
    set lights(value: Light[]) { lights = value; },
    get environment(): Environment { return environment; },
    set environment(value: Environment) { environment = value; },
    get clipPlane(): ClipPlane | null { return clipPlane; },
    set clipPlane(value: ClipPlane | null) { clipPlane = value; },
    get surfaceAnalysis(): Required<SurfaceAnalysisOptions> { return surfaceAnalysis; },
    set surfaceAnalysis(value: SurfaceAnalysisOptions | null) {
      surfaceAnalysis = value ? { ...DEFAULT_SURFACE_ANALYSIS, ...value } : { ...DEFAULT_SURFACE_ANALYSIS };
    },
    get ready(): boolean { return !disposed; },
    recovery: null,
    stats: { deviceLosses: 0 },
    computeDevice: null,
    onRecover: null as (() => void) | null,
    onRecoverError: null as ((error: Error) => void) | null,
    setBackground(rgb: ReadVec3): void {
      background = [clamp01(rgb[0]), clamp01(rgb[1]), clamp01(rgb[2])];
    },
    setSize(nextWidth: number, nextHeight: number): void {
      width = clampCanvasDim(nextWidth, width);
      height = clampCanvasDim(nextHeight, height);
      requestRender();
    },
    createGeometry(input: GeometryInput): FallbackGeometryData {
      return createGeometryRecord(input);
    },
    add(geometry: FallbackGeometryData, options: AddMeshOptions): Mesh {
      return createMeshEntry(geometry, options, meshes) as unknown as Mesh;
    },
    requestRender,
    render,
    async frame(): Promise<void> {
      render();
    },
    async pick(): Promise<{ mesh: Mesh } | null> {
      return null;
    },
    async capture(): Promise<{ width: number; height: number; data: Uint8Array }> {
      render();
      if (ctx && typeof ctx.getImageData === 'function') {
        try {
          const imageData = ctx.getImageData(0, 0, width, height);
          return { width, height, data: new Uint8Array(imageData.data) };
        } catch {
          /* Fall through to deterministic background RGBA buffer when canvas is tainted/mocked. */
        }
      }
      const data = new Uint8Array(width * height * 4);
      const r = Math.round(clamp01(background[0]) * 255);
      const g = Math.round(clamp01(background[1]) * 255);
      const b = Math.round(clamp01(background[2]) * 255);
      for (let i = 0; i < data.length; i += 4) {
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
        data[i + 3] = 255;
      }
      return { width, height, data };
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      meshes.length = 0;
    },
  };

  return core as unknown as Core;
}

/**
 * Create a fallback `@barocss/gpu/viewer`-compatible Core for environments where WebGPU is unavailable.
 * Prefers WebGL2 hardware acceleration when `mode` is `'auto'` or `'webgl2'`, degrading cleanly to
 * the Z-buffered CPU software renderer (`'cpu'`) or 2D Canvas painter's-algorithm renderer (`'2d-canvas'`).
 */
export function createFallbackCore(
  canvas: HTMLCanvasElement,
  background: ReadVec3,
  mode: Exclude<ViewerFallbackMode, 'none'> = 'auto',
  webgpuReason?: string,
  options?: { readonly preferCpu?: boolean },
): FallbackCoreResult {
  if (mode === 'cpu') {
    return {
      backend: 'cpu',
      core: createCpuFallbackCore(canvas, background),
      reason: webgpuReason ?? 'Explicit CPU software renderer requested.',
    };
  }
  if (mode === 'auto' || mode === 'webgl2') {
    const webgl2Core = tryCreateWebGL2FallbackCore(canvas, background);
    if (webgl2Core) {
      return {
        backend: 'webgl2',
        core: webgl2Core,
        reason: webgpuReason ?? 'WebGPU unavailable; using WebGL2 fallback renderer.',
      };
    }
    if (mode === 'webgl2') {
      throw new Error('WebGL2 fallback requested, but canvas.getContext("webgl2") returned null');
    }
  }
  if (mode === 'auto' && options?.preferCpu) {
    return {
      backend: 'cpu',
      core: createCpuFallbackCore(canvas, background),
      reason: webgpuReason ?? 'WebGPU and WebGL2 unavailable; using CPU software fallback renderer.',
    };
  }
  return {
    backend: '2d-canvas',
    core: createCanvas2DFallbackCore(canvas, background),
    reason: webgpuReason ?? 'WebGPU and WebGL2 unavailable; using 2D Canvas software fallback renderer.',
  };
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function fmtSvgNum(value: number): string {
  return Number.isFinite(value) ? value.toFixed(2) : '0';
}

/**
 * Pure, SSR-safe SVG fallback renderer for `ViewerDisplayMeshInputV0` scenes.
 * Projects shaded 3D triangles through a perspective camera with painter's sorting,
 * requiring zero DOM, WebGPU, or WebGL2 APIs.
 */
export function renderDisplayMeshesSvg(
  input: ViewerDisplayMeshInputV0,
  options: DisplayMeshSvgOptions = {},
): string {
  const rawWidth = options.width ?? 480;
  const rawHeight = options.height ?? 360;
  check(
    typeof rawWidth === 'number' && Number.isFinite(rawWidth) && rawWidth > 0
      && typeof rawHeight === 'number' && Number.isFinite(rawHeight) && rawHeight > 0,
    'SVG width and height must be finite positive numbers',
  );
  const width = Math.max(16, Math.min(MAX_FALLBACK_CANVAS_DIM, Math.round(rawWidth)));
  const height = Math.max(16, Math.min(MAX_FALLBACK_CANVAS_DIM, Math.round(rawHeight)));
  const mmToSceneUnit = options.mmToSceneUnit ?? 0.01;
  const background = options.background ?? [0.94, 0.95, 0.97];
  check(
    Array.isArray(background) && background.length === 3 && background.every(v => typeof v === 'number' && Number.isFinite(v)),
    'SVG background must be a finite RGB triple',
  );
  const palette = options.palette && options.palette.length > 0 ? options.palette : PALETTE;
  for (const col of palette) {
    check(
      Array.isArray(col) && col.length === 3 && col.every(v => typeof v === 'number' && Number.isFinite(v)),
      'SVG palette entries must be finite RGB triples',
    );
  }
  const strokeWidth = options.strokeWidth ?? 0.45;
  check(
    typeof strokeWidth === 'number' && Number.isFinite(strokeWidth) && strokeWidth >= 0,
    'SVG strokeWidth must be a finite non-negative number',
  );

  const prepared = prepareViewerDisplayMeshes(input, mmToSceneUnit);
  const cam = options.camera
    ? validateMeshCamera(options.camera)
    : cameraForBounds(
      prepared.boundsScene.min,
      prepared.boundsScene.max,
      width,
      height,
    );

  const scaleMat = new Float32Array([
    mmToSceneUnit, 0, 0, 0,
    0, mmToSceneUnit, 0, 0,
    0, 0, mmToSceneUnit, 0,
    0, 0, 0, 1,
  ]);
  const meshEntries: FallbackMeshEntry[] = [];
  prepared.bodies.forEach((body, idx) => {
    const geom = createGeometryRecord({
      positions: body.positions,
      normals: body.normals,
      indices: body.indices,
      topology: 'triangles',
    });
    const col = palette[idx % palette.length];
    createMeshEntry(
      geom,
      {
        material: { color: [col[0], col[1], col[2]], doubleSided: true },
        transform: scaleMat,
        name: body.bodyId,
      },
      meshEntries,
    );
  });

  const view = lookAtMatrix(cam.eye, cam.target, cam.up);
  const proj = perspectiveMatrix(cam.fovY, width / height, cam.near, cam.far);
  const vp = mat4Multiply(proj, view);
  const { triangles } = projectMeshTriangles(
    meshEntries,
    vp,
    width,
    height,
    [-0.55, 0.72, 0.42],
    0.35,
    0.65,
    null,
    true,
  );

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" data-viewer-fallback="svg">`,
    `<rect width="${width}" height="${height}" fill="${rgbCss(background, 1)}"/>`,
  ];
  for (const tri of triangles) {
    const pts = `${fmtSvgNum(tri.ax)},${fmtSvgNum(tri.ay)} ${fmtSvgNum(tri.bx)},${fmtSvgNum(tri.by)} ${fmtSvgNum(tri.cx)},${fmtSvgNum(tri.cy)}`;
    const bodyAttr = tri.bodyId ? ` data-body-id="${escapeXmlAttr(tri.bodyId)}"` : '';
    parts.push(`<polygon points="${pts}" fill="${tri.fill}" stroke="${tri.stroke}" stroke-width="${strokeWidth}" stroke-linejoin="round"${bodyAttr}/>`);
  }
  parts.push('</svg>');
  return parts.join('');
}
