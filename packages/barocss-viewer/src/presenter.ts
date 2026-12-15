// How the Viewer draws: what it shows (surfaces, curves, points; colours, poses and materials) as
// meshes of the @barocss/gpu viewer core. The Viewer keeps the CPU state, picking and measurement;
// Geometry changes rebuild the drawing (scenes are bounded to a few thousand vertices).
import { createViewer as createCore } from '@barocss/gpu/viewer';
import type {
  Viewer as Core,
  Mesh,
  ShaderMaterial,
  Light,
  Environment,
  GeometryInput,
  AddMeshOptions,
  SurfaceAnalysisOptions,
} from '@barocss/gpu/viewer';
import type { MeshLighting, PrimitiveSceneEntryV1, PrimitiveSceneEntryV2, PrimitiveSceneMaterial,
  ParticleLayerV0, ClothLayerV0 } from '@barocss/gpu';
import { resolveOrthoHalfHeight, type ProjectionMeshCamera } from './camera-projection.js';
import type { ViewerDeviceEvent } from './index.js';
import type { SceneClipPlane } from './section-plane.js';
import {
  createFallbackCore,
  type ViewerFallbackMode,
  type ViewerRenderBackend,
} from './fallback-presenter.js';
import type { ViewerBackendPreference } from './cpu-renderer.js';

type Vec3 = [number, number, number];
/** A vector only read (gpu's readonly Vec3 passes as one, R7.3c). */
type ReadVec3 = readonly [number, number, number];
type Quat = [number, number, number, number];

/** A display pose in authored millimetres: scale, then rotation, then translation. */
export interface DrawnPose { translation: ReadVec3; rotationXYZW: Quat; scale: ReadVec3 }
export interface DrawnTriangles {
  kind: 'triangles';
  /** Authored millimetres (with `mm`) or scene units. */
  positions: ArrayLike<number>; normals?: ArrayLike<number>; indices?: ArrayLike<number>; uvs?: ArrayLike<number>;
  color: Vec3;
  metallic?: number;
  roughness?: number;
  opacity?: number;
  /** Positions are in millimetres: the pose and the Viewer's mm-to-scene scale place them. */
  mm?: boolean; pose?: DrawnPose | null;
  shader?: ShaderMaterial; doubleSided?: boolean; unlit?: boolean; name?: string;
}
export interface DrawnLines {
  kind: 'lines';
  /** A polyline (consecutive points) unless indices give segment pairs. */
  positions: ArrayLike<number>; indices?: ArrayLike<number>;
  color: Vec3; mm?: boolean; pose?: DrawnPose | null; name?: string;
}
/** Round dots of a fixed screen size (CSS pixels) at scene-unit positions. */
export interface DrawnPoints { kind: 'points'; positions: ArrayLike<number>; color: Vec3; sizePx: number }
export type DrawnItem = DrawnTriangles | DrawnLines | DrawnPoints;
export interface Drawing {
  items: DrawnItem[]; camera: ProjectionMeshCamera; lighting: MeshLighting | null; background: Vec3;
  /** Scene units per authored millimetre, and a scene-unit offset after it. */
  mmToScene: number; translate?: ReadVec3;
  /** Lights and environment in place of the ones from `lighting`. */
  lights?: { lights: Light[]; environment: Environment };
  /** Optional display section clip plane in scene units (caps disabled by default, #2914). */
  clipPlane?: SceneClipPlane | null;
}

const CLOTH_COLOR: Vec3 = [0.76, 0.52, 0.22], PARTICLE_COLOR: Vec3 = [0.1, 0.7, 1.0];
const refKey = (r: { modelId: string; geometryId: string }) => `${r.modelId}\0${r.geometryId}`;

function hasWritableProperty(obj: object, prop: string): boolean {
  let cur: object | null = obj;
  while (cur) {
    const desc = Object.getOwnPropertyDescriptor(cur, prop);
    if (desc) return typeof desc.set === 'function' || ('writable' in desc && desc.writable === true);
    cur = Object.getPrototypeOf(cur);
  }
  return false;
}

/** Scene entries (surfaces and curves, with colours and poses), materials by surface, particles and cloth. */
export function itemsOf(entries: readonly (PrimitiveSceneEntryV1 | PrimitiveSceneEntryV2)[],
  materials: readonly PrimitiveSceneMaterial[] = [], particles: ParticleLayerV0 | null = null,
  cloth: ClothLayerV0 | null = null): DrawnItem[] {
  const materialBindings = new Map(materials.map(m => [refKey(m.ref), m.binding]));
  const items: DrawnItem[] = entries.map((entry): DrawnItem => {
    const ref = 'ref' in entry ? entry.ref : null, name = ref ? refKey(ref) : undefined;
    if (entry.kind === 'surface') {
      const binding = ref ? materialBindings.get(refKey(ref)) : undefined;
      return {
        kind: 'triangles',
        positions: entry.packet.positions,
        normals: entry.packet.normals,
        indices: entry.packet.indices,
        color: (binding?.color as Vec3 | undefined) ?? entry.color as Vec3,
        ...(binding?.metallic !== undefined ? { metallic: binding.metallic } : {}),
        ...(binding?.roughness !== undefined ? { roughness: binding.roughness } : {}),
        ...(binding?.opacity !== undefined ? { opacity: binding.opacity } : {}),
        mm: true,
        pose: entry.transform ?? null,
        name,
      };
    }
    return { kind: 'lines', positions: entry.sample.pointsMM.flat(), color: entry.color as Vec3, mm: true, pose: entry.transform ?? null, name };
  });
  if (particles && particles.positions.length) items.push({ kind: 'points', positions: particles.positions, color: PARTICLE_COLOR, sizePx: 6 });
  if (cloth) items.push({ kind: 'triangles', positions: cloth.positions, indices: cloth.indices, color: CLOTH_COLOR, doubleSided: true });
  return items;
}

/** The lighting the Viewer had without an authored one: from the upper left front, mostly diffuse. */
export const DEFAULT_LIGHTING: MeshLighting = { ambientStrength: 0.35, directionalStrength: 0.65, direction: [-0.6, 0.8, 1] };

/** Column-major T(offset) · S(mm) · T(t) · R(q) · S(s). */
export function poseMatrix(pose: DrawnPose | null | undefined, mmToScene: number, offset: ReadVec3 = [0, 0, 0]): number[] {
  const [x, y, z, w] = pose?.rotationXYZW ?? [0, 0, 0, 1], s = pose?.scale ?? [1, 1, 1], t = pose?.translation ?? [0, 0, 0];
  const r = [
    1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w),
    2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w),
    2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y),
  ];
  const m = new Array<number>(16).fill(0);
  for (let c = 0; c < 3; c++) for (let row = 0; row < 3; row++) m[c * 4 + row] = r[c * 3 + row] * s[c] * mmToScene;
  for (let row = 0; row < 3; row++) m[12 + row] = t[row] * mmToScene + offset[row];
  m[15] = 1;
  return m;
}

/** The old MeshLighting (a direction towards the light, ambient + Lambert) as core lights. */
export function lightsOf(lighting: MeshLighting | null): { lights: Light[]; environment: Environment } {
  const l = lighting ?? DEFAULT_LIGHTING, d = l.direction;
  const rawLen = Math.hypot(d[0], d[1], d[2]);
  const dir: Vec3 = Number.isFinite(rawLen) && rawLen > 1e-12
    ? [-d[0] / rawLen, -d[1] / rawLen, -d[2] / rawLen]
    : [0, 0, -1];
  const directionalStrength = Number.isFinite(l.directionalStrength) ? Math.max(0, l.directionalStrength) : 0;
  const ambientStrength = Number.isFinite(l.ambientStrength) ? Math.max(0, l.ambientStrength) : 0;
  return {
    lights: directionalStrength > 0 ? [{ kind: 'directional', direction: dir, intensity: directionalStrength }] : [],
    environment: { sky: [1, 1, 1], ground: [1, 1, 1], ambient: ambientStrength, toneMapping: 'none', exposure: 1, ambientOcclusion: false },
  };
}

/** An octahedron of unit radius: the shape of a dot. */
const DOT = {
  positions: [1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1],
  indices: [0, 2, 4, 2, 1, 4, 1, 3, 4, 3, 0, 4, 2, 0, 5, 1, 2, 5, 3, 1, 5, 0, 3, 5],
};

export class Presenter {
  private meshes: Mesh[] = [];
  private disposed = false;
  private watchedDevice: object | null = null;
  private reportedLosses = 0;
  private awaitingRecreation = false;
  private onCanvasLost: ((event: Event) => void) | null = null;
  private onCanvasRestored: (() => void) | null = null;
  private constructor(
    readonly core: Core,
    private readonly onDeviceEvent?: (event: ViewerDeviceEvent) => void,
    readonly backend: ViewerRenderBackend = 'webgpu',
  ) {
    core.onRecover = () => {
      if (this.disposed) return;
      this.watchDevice();
      try {
        const render = (core as { render?: () => void }).render;
        if (typeof render === 'function') render.call(core);
      } catch { /* Host render after recreation must not block recovery event delivery. */ }
      if (this.awaitingRecreation) {
        this.awaitingRecreation = false;
        this.emitDeviceEvent({ type: 'recreated' });
      }
    };
    core.onRecoverError = error => {
      if (this.disposed) return;
      this.awaitingRecreation = false;
      this.emitDeviceEvent({ type: 'recovery-failed', message: error.message, cause: error.cause });
    };
    // A loss can occur before createCore resolves and this listener is attached.
    if ((core.stats?.deviceLosses ?? 0) > 0) {
      this.reportedLosses = core.stats.deviceLosses;
      this.awaitingRecreation = true;
      this.emitDeviceEvent({ type: 'lost' });
      // (A recovery that already failed before this listener was attached: nothing is drawing.)
      if (core.ready === false && core.recovery === null) this.emitDeviceEvent({ type: 'recovery-failed', message: 'The GPU device was lost and could not be recreated.', cause: null });
    }
    this.watchDevice();
    this.watchCanvasContext();
  }

  private watchCanvasContext(): void {
    const canvas = (this.core as { canvas?: { addEventListener?: (t: string, f: EventListener) => void } }).canvas;
    if (this.disposed || typeof canvas?.addEventListener !== 'function') return;
    this.onCanvasLost = (event: Event) => {
      event.preventDefault?.();
      if (this.disposed || this.awaitingRecreation) return;
      this.awaitingRecreation = true;
      this.emitDeviceEvent({ type: 'lost' });
    };
    this.onCanvasRestored = () => {
      if (this.disposed) return;
      if ((this.core as { recovery?: Promise<void> | null }).recovery) return;
      try {
        for (const m of this.meshes) {
          m.dirty = true;
          (m as { materialState?: unknown }).materialState = null;
          (m as { mapState?: unknown }).mapState = null;
          const g = m.geometry as { release?: () => void; gpu?: unknown; scalarGpu?: unknown };
          g.gpu = null;
          g.scalarGpu = null;
        }
        const render = (this.core as { render?: () => void }).render;
        if (typeof render === 'function') render.call(this.core);
      } catch { /* Best-effort restore when core does not run async WebGPU recreation. */ }
      if (this.awaitingRecreation) {
        this.awaitingRecreation = false;
        this.emitDeviceEvent({ type: 'recreated' });
      }
    };
    canvas.addEventListener('webglcontextlost', this.onCanvasLost);
    canvas.addEventListener('webglcontextrestored', this.onCanvasRestored);
  }

  private emitDeviceEvent(event: ViewerDeviceEvent): void {
    if (this.disposed) return;
    try { this.onDeviceEvent?.(event); } catch { /* Host callbacks must not interrupt GPU recovery. */ }
  }

  private watchDevice(): void {
    const device = this.core.computeDevice;
    if (!device || device === this.watchedDevice) return;
    this.watchedDevice = device;
    const lost = (device as { lost?: PromiseLike<unknown> }).lost;
    if (!lost || typeof lost.then !== 'function') return;
    void Promise.resolve(lost).then(() => {
      if (this.disposed || this.watchedDevice !== device) return;
      const losses = this.core.stats?.deviceLosses ?? 0;
      if (losses <= this.reportedLosses) return;
      this.reportedLosses = losses;
      this.awaitingRecreation = true;
      this.emitDeviceEvent({ type: 'lost' });
    }, () => { /* A rejected non-WebGPU promise is not a device-loss event. */ });
  }

  static async create(
    canvas: HTMLCanvasElement,
    background: Vec3,
    onDeviceEvent?: (event: ViewerDeviceEvent) => void,
    fallback: ViewerFallbackMode = 'none',
    onBackendSelected?: (backend: ViewerRenderBackend, reason: string | null) => void,
    preferredBackend?: ViewerBackendPreference,
  ): Promise<Presenter> {
    let core: Core;
    let backend: ViewerRenderBackend = 'webgpu';
    let fallbackReason: string | null = null;
    if (preferredBackend === 'cpu' || fallback === 'cpu') {
      const created = createFallbackCore(canvas, background, 'cpu', 'Explicit CPU software renderer requested.');
      core = created.core;
      backend = created.backend;
      fallbackReason = created.reason;
    } else if (preferredBackend === 'webgl2' || fallback === 'webgl2' || fallback === '2d-canvas') {
      const targetMode: 'webgl2' | '2d-canvas' = preferredBackend === 'webgl2'
        ? 'webgl2'
        : (fallback === '2d-canvas' ? '2d-canvas' : 'webgl2');
      const created = createFallbackCore(canvas, background, targetMode, `Explicit ${targetMode} fallback requested.`);
      core = created.core;
      backend = created.backend;
      fallbackReason = created.reason;
    } else {
      try {
        core = await createCore(canvas, { controls: false, autoResize: false, background, pixelRatio: 1 });
      } catch (webgpuError) {
        const allowFallback = preferredBackend === 'auto' || fallback !== 'none';
        if (!allowFallback) throw webgpuError;
        const detail = webgpuError instanceof Error && webgpuError.message ? webgpuError.message : String(webgpuError);
        const mode: Exclude<ViewerFallbackMode, 'none'> = fallback === 'none' ? 'auto' : fallback;
        const created = createFallbackCore(
          canvas,
          background,
          mode,
          `WebGPU unavailable (${detail}).`,
          { preferCpu: preferredBackend === 'auto' },
        );
        core = created.core;
        backend = created.backend;
        fallbackReason = created.reason;
      }
    }
    try {
      core.setSize(canvas.width, canvas.height);
      const presenter = new Presenter(core, onDeviceEvent, backend);
      try { onBackendSelected?.(backend, fallbackReason); } catch { /* Host callback must not abort initialization. */ }
      return presenter;
    } catch (error) {
      core.onRecover = null; core.onRecoverError = null;
      try { core.dispose(); }
      catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Viewer creation and cleanup failed'); }
      throw error;
    }
  }

  /** Every geometry created here belongs to this Presenter, never to an external shared mesh. */
  private addOwned(input: GeometryInput, options: AddMeshOptions): void {
    const geometry = this.core.createGeometry(input);
    try { this.meshes.push(this.core.add(geometry, options)); }
    catch (error) { geometry.dispose(); throw error; }
  }

  /** Update viewport background color live without recreating GPU resources (#2883). */
  setBackground(background: Vec3): void {
    if (this.disposed) return;
    this.core.setBackground(background);
    const render = (this.core as { render?: () => void }).render;
    if (typeof render === 'function') render.call(this.core);
  }

  /** Replace what is drawn. */
  show(drawing: Drawing): void {
    const core = this.core;
    for (const m of this.meshes) { m.remove(); m.geometry.dispose(); }
    this.meshes = [];
    const cam = drawing.camera;
    const projection = cam.projection === 'orthographic' ? 'orthographic' : 'perspective';
    Object.assign(core.camera, { projection, position: [...cam.eye], target: [...cam.target], up: [...cam.up], fovY: cam.fovY,
      near: cam.near, far: cam.far, autoClip: false });
    const explicitOrthoHalfHeight =
      projection === 'orthographic'
      && cam.orthoHeight !== undefined
      && Number.isFinite(cam.orthoHeight)
      && cam.orthoHeight > 0
        ? cam.orthoHeight / 2
        : undefined;
    if (hasWritableProperty(core.camera, 'orthoHalfHeight')) {
      (core.camera as unknown as { orthoHalfHeight?: number }).orthoHalfHeight = explicitOrthoHalfHeight;
    }
    if (hasWritableProperty(core.camera, 'halfHeight')) {
      (core.camera as unknown as { halfHeight: number }).halfHeight = explicitOrthoHalfHeight ?? Number.NaN;
    }
    const { lights, environment } = drawing.lights ?? lightsOf(drawing.lighting);
    core.lights = lights; core.environment = environment;
    core.setBackground(drawing.background);
    if ('clipPlane' in core) {
      core.clipPlane = drawing.clipPlane
        ? { normal: [...drawing.clipPlane.normal], offset: drawing.clipPlane.offset }
        : null;
    }
    // A pixel at the target, for dots of a screen size.
    const distance = Math.hypot(cam.eye[0] - cam.target[0], cam.eye[1] - cam.target[1], cam.eye[2] - cam.target[2]);
    const safeHeight = Number.isFinite(core.canvas.height) ? Math.max(1, core.canvas.height) : 1;
    const halfHeight = projection === 'orthographic'
      ? resolveOrthoHalfHeight(cam.fovY, distance, cam.orthoHeight)
      : distance * Math.tan((cam.fovY * Math.PI) / 360);
    const pixel = (2 * halfHeight) / safeHeight;
    for (const item of drawing.items) {
      if (item.kind === 'points') {
        const count = item.positions.length / 3;
        if (!count) continue;
        const r = (item.sizePx / 2) * pixel, transforms = new Float32Array(count * 16);
        for (let i = 0; i < count; i++) {
          transforms.set([r, 0, 0, 0, 0, r, 0, 0, 0, 0, r, 0, item.positions[i * 3], item.positions[i * 3 + 1], item.positions[i * 3 + 2], 1], i * 16);
        }
        this.addOwned(DOT, { material: { color: item.color, unlit: true }, instances: { transforms }, pickable: false, castShadow: false });
        continue;
      }
      const transform = item.mm ? poseMatrix(item.pose, drawing.mmToScene, drawing.translate) : undefined;
      if (item.kind === 'lines') {
        const count = item.positions.length / 3;
        if (count < 2) continue;
        const indices = item.indices ?? Array.from({ length: (count - 1) * 2 }, (_, i) => (i >> 1) + (i & 1));
        this.addOwned({ positions: item.positions, indices, topology: 'lines' },
          { material: { color: item.color, unlit: true, lineWidth: 1 }, ...(transform ? { transform } : {}), name: item.name, pickable: false, castShadow: false });
        continue;
      }
      this.addOwned({ positions: item.positions, normals: item.normals, indices: item.indices, uvs: item.uvs }, {
        material: {
          color: item.color,
          metallic: item.metallic ?? 0,
          roughness: item.roughness ?? 1,
          ...(item.opacity !== undefined ? { opacity: item.opacity } : {}),
          doubleSided: item.doubleSided ?? true,
          unlit: item.unlit,
          shader: item.shader ?? null,
        },
        ...(transform ? { transform } : {}), name: item.name, castShadow: false, receiveShadow: false,
      });
    }
    core.requestRender();
  }

  /** Change only the existing core lights. Keep every mesh and camera object. */
  setLighting(lighting: MeshLighting | null): void {
    const candidate = lightsOf(lighting), core = this.core;
    const previousLights = core.lights, previousEnvironment = core.environment;
    try {
      core.lights = candidate.lights;
      core.environment = candidate.environment;
      core.requestRender();
    } catch (error) {
      try {
        core.lights = previousLights;
        core.environment = previousEnvironment;
        core.requestRender();
      } catch (recoveryError) {
        throw new AggregateError([error, recoveryError], 'Lighting update and recovery failed');
      }
      throw error;
    }
  }

  /** Change only the display section clip plane. Keep every mesh, light, and camera object (#2914). */
  setClipPlane(clipPlane: SceneClipPlane | null): void {
    const core = this.core;
    const previous = core.clipPlane;
    try {
      core.clipPlane = clipPlane
        ? { normal: [...clipPlane.normal], offset: clipPlane.offset }
        : null;
      core.requestRender();
    } catch (error) {
      try {
        core.clipPlane = previous
          ? { normal: [...previous.normal], offset: previous.offset, cap: previous.cap }
          : null;
        core.requestRender();
      } catch (recoveryError) {
        throw new AggregateError([error, recoveryError], 'Section plane update and recovery failed');
      }
      throw error;
    }
  }

  /** Read the current GPU surface analysis state (Zebra, Draft Angle, Curvature, or none). */
  getSurfaceAnalysis(): Required<SurfaceAnalysisOptions> {
    return this.core.surfaceAnalysis;
  }

  /** Unsupported GPU-only features touched on a software/fallback backend (empty on WebGPU). */
  getUnsupportedFeatures(): readonly string[] {
    const set = (this.core as { unsupportedFeatures?: ReadonlySet<string> }).unsupportedFeatures;
    return set ? Array.from(set).sort() : [];
  }

  /** Toggle or configure GPU surface analysis without rebuilding geometry or changing the camera. */
  setSurfaceAnalysis(options: SurfaceAnalysisOptions | null): void {
    this.core.surfaceAnalysis = options;
  }

  setSize(width: number, height: number): void { this.core.setSize(width, height); }

  /** The name of the drawn item under a canvas point (CSS pixels), if it was given one. */
  async pickName(x: number, y: number): Promise<string | null> {
    await this.core.frame();
    return (await this.core.pick(x, y))?.mesh.name ?? null;
  }

  /** The drawn pixels, RGBA rows from the top. */
  async readPixels(): Promise<Uint8Array> { await this.core.frame(); return (await this.core.capture()).data; }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true; this.watchedDevice = null; this.core.onRecover = null; this.core.onRecoverError = null;
    const canvas = (this.core as { canvas?: { removeEventListener?: (t: string, f: EventListener) => void } }).canvas;
    if (this.onCanvasLost && typeof canvas?.removeEventListener === 'function') canvas.removeEventListener('webglcontextlost', this.onCanvasLost);
    if (this.onCanvasRestored && typeof canvas?.removeEventListener === 'function') canvas.removeEventListener('webglcontextrestored', this.onCanvasRestored);
    this.onCanvasLost = null; this.onCanvasRestored = null;
    this.meshes = []; this.core.dispose();
  }
}
