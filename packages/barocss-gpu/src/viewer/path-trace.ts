// Offscreen progressive compute rendering. A session owns an immutable scene/camera snapshot and its GPU resources.
import { BufferUsage, MapMode, TextureUsage, type BindGroup, type Buffer, type Device, type Pipeline, type Texture } from './gpu.js';
import { Camera, type CameraState } from './camera.js';
import { linear, packOutput, parseColor, resolveApertureDepthOfField, type ApertureDepthOfFieldOptions, type Background, type Environment, type Light } from './lights.js';
import { normalize } from './math.js';
import { ImageTexture, type Mesh } from './scene.js';
import { traceLights } from './path-trace-lights.js';
import { buildEnvImportanceCdfHdr, packEnvCdfBuffer } from './path-trace-env.js';
import { encodeRgba16Float, type StudioHdrEnvironment } from './studio-env.js';
import {
  EnvImportanceCdfCache,
  TEMPORAL_REPROJECTION_WGSL,
} from './path-trace-temporal.js';
import { traceDataMapPixels, traceMapPixels, traceScene, traceSize } from './path-trace-scene.js';
import { pathTraceAtrousWGSL, pathTraceBlitWGSL, pathTraceBloomBlurWGSL, pathTraceBloomExtractWGSL, pathTraceDisplayWGSL, pathTraceWGSL } from './shaders/path-trace.js';
import { ViewerError } from './viewer-error.js';

const SHARED_ENV_CDF_CACHE = new EnvImportanceCdfCache(8);

function fingerprintEnvPixels(rgba: Uint8Array, width: number, height: number): string {
  const len = rgba.length;
  let h = (2166136261 ^ width ^ (height << 16)) >>> 0;
  const stride = Math.max(1, Math.floor(len / 256));
  for (let i = 0; i < len; i += stride) {
    h ^= rgba[i];
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `env:${width}x${height}:${len}:${h.toString(16)}`;
}

export interface PathTraceShadowCatcher {
  /** World coordinate along `normal` (default world `+Z`) of the horizontal shadow-catcher plane. */
  readonly height: number;
  /** World-space unit normal of the shadow-catcher floor plane (default `[0, 0, 1]`). */
  readonly normal?: readonly [number, number, number];
  /** Maximum shadow darkness opacity at full occlusion, in `[0, 1]` (default `0.46`). */
  readonly opacity?: number;
  /** Soft radial fade-out radius around `center` in world units (`0` disables fade). */
  readonly radius?: number;
  /** Center of the radial fade in world coordinates (default `[0, 0, height]`). */
  readonly center?: readonly [number, number, number];
  /** Shadow tint RGB in sRGB `[0, 1]` (default `[0.10, 0.095, 0.088]`). */
  readonly color?: readonly [number, number, number];
  /** Direction pointing toward the overhead softbox area light for the wide feathered penumbra. */
  readonly keyDir?: readonly [number, number, number];
  /** Tangent of the softbox half-cone angle (default `0.62`, ~32 deg radius). */
  readonly keySpread?: number;
  /** Blend weight between hemisphere contact AO (`0`) and softbox directional shadow (`1`; default `0.36`). */
  readonly keyWeight?: number;
}

export interface PathTraceOptions {
  /** Output backing pixels, independent of the interactive canvas. Defaults to that canvas's size. */
  width?: number; height?: number;
  /** Maximum surface bounces, 1–16 (default 6); finite-depth transport, with Russian roulette after bounce 3. */
  bounces?: number;
  /** Enable ISO 128 diagonal hatching on clipped section caps (default true). */
  hatchCaps?: boolean;
  /** Optional primary-ray-only shadow catcher plane composited over the transparent/cyclorama backdrop. */
  shadowCatcher?: PathTraceShadowCatcher | null;
  /** Optional unclamped linear RGBA float32 equirectangular HDR environment (uploaded as `rgba16float`). */
  hdrEnvironment?: StudioHdrEnvironment | null;
  /** Physical Beer-Lambert attenuation distance in world units (defaults to `max(16, sceneDiag * 0.12)` mm). */
  attenuationDistance?: number;
  /** Enable interactive temporal reprojection compute pass + live `setCamera()` history blending (default false). */
  temporalReprojection?: boolean;
  /** Optional thin-lens aperture depth of field (defaults to `viewer.environment.depthOfField` when aperture-based). */
  depthOfField?: ApertureDepthOfFieldOptions | false | null;
  /** Optional custom HDRI MIS CDF cache instance (defaults to a shared bounded LRU cache). */
  envCdfCache?: EnvImportanceCdfCache;
  /** Optional explicit cache key for the environment map CDF. */
  envCacheKey?: string;
  /** Optional shader-level rounded-edge micro-bevel radius in mm (`0..1.5`, defaults to `environment.edgeBevelMm ?? 0`; #6098). */
  edgeBevelMm?: number;
}

export interface PathTraceInteractiveStats {
  readonly samples: number;
  readonly cameraUpdates: number;
  readonly temporalEnabled: boolean;
  readonly temporalFrames: number;
  readonly envCdfCacheHit: boolean;
}
/** Pixels and their completed accumulation count, fixed when the queued capture runs. */
export interface PathTraceImage { width: number; height: number; samples: number; data: Uint8Array }
export interface TraceClipPlane { readonly normal: readonly [number, number, number]; readonly offset: number }
export interface TraceSnapshot { meshes: readonly Mesh[]; camera: Camera; environment: Environment; lights: readonly Light[]; background: Background; width: number; height: number; clipped: boolean; clipPlanes?: readonly TraceClipPlane[]; clipOutline?: readonly [number, number, number, number]; floorDots?: readonly [number, number, number, number] }

/** Frozen still. start() samples until stop(); sample() permits deterministic, bounded batches for tools and tests. */
export class PathTraceSession {
  private dead = false;
  private active = false;
  private epoch = 0;
  private count = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly buffers: Buffer[] = [];
  private atlas!: Texture;
  private dataAtlas!: Texture;
  private guideAlbedo!: Texture;
  private envHdr!: Texture;
  private target!: Texture;
  private params!: Buffer;
  private tracePipeline!: Pipeline;
  private atrousPipeline!: Pipeline;
  private bloomExtractPipeline!: Pipeline;
  private bloomBlurPipeline!: Pipeline;
  private displayPipeline!: Pipeline;
  private traceGroup!: BindGroup;
  private atrousSteps!: readonly { readonly group: BindGroup; readonly params: Buffer; readonly step: number }[];
  private bloomEnabled = false;
  private bloomWidth = 1;
  private bloomHeight = 1;
  private bloomExtractGroup!: BindGroup;
  private bloomExtractDenoisedGroup!: BindGroup;
  private bloomBlurGroups!: readonly BindGroup[];
  private displayGroup!: BindGroup;
  private displayDenoisedGroup!: BindGroup;
  private blitPipelines = new Map<string, Pipeline>();
  private blitGroup: BindGroup | null = null;
  private block!: Float32Array;
  private temporalEnabled = false;
  private temporalPipeline: Pipeline | null = null;
  private temporalGroup: BindGroup | null = null;
  private temporalParams: Buffer | null = null;
  private temporalBlock: Float32Array | null = null;
  private temporalGuidesBuf: Buffer | null = null;
  private temporalHistoryColorBuf: Buffer | null = null;
  private temporalHistoryGuideBuf: Buffer | null = null;
  private temporalHistoryCountBuf: Buffer | null = null;
  private temporalOutBuf: Buffer | null = null;
  private temporalOutCountBuf: Buffer | null = null;
  private hasTemporalHistory = false;
  private temporalFrames = 0;
  private cameraUpdates = 0;
  private envCdfCacheHit = false;
  private dofConfig: { readonly focusDistance: number; readonly aperture: number; readonly maxBlurPx: number } | null = null;
  private activeCamera!: Camera;
  private constructor(private readonly device: Device, readonly width: number, readonly height: number, private readonly removed: (session: PathTraceSession) => void) {}
  get samples(): number { return this.count; }
  get running(): boolean { return this.active; }
  interactiveStats(): PathTraceInteractiveStats {
    return {
      samples: this.count,
      cameraUpdates: this.cameraUpdates,
      temporalEnabled: this.temporalEnabled,
      temporalFrames: this.temporalFrames,
      envCdfCacheHit: this.envCdfCacheHit,
    };
  }

  /** @internal The viewer owns creation and disposes sessions on device loss or shutdown. */
  static async create(device: Device, snapshot: TraceSnapshot, options: PathTraceOptions, removed: (session: PathTraceSession) => void): Promise<PathTraceSession> {
    const width = options.width ?? snapshot.width, height = options.height ?? snapshot.height, bounces = options.bounces ?? 6;
    traceSize(width, height, device.limits.maxTextureDimension2D);
    if (!Number.isInteger(bounces) || bounces < 1 || bounces > 16) throw new ViewerError('PATH_TRACE_UNSUPPORTED', 'Path tracing bounces must be an integer from 1 to 16');
    let packedCatcher: Float32Array | null = null;
    let catcherFloorNormal: [number, number, number] = [0, 0, 1];
    if (options.shadowCatcher) {
      const sc = options.shadowCatcher;
      const opacity = sc.opacity ?? 0.46;
      const radius = sc.radius ?? 0;
      const spread = sc.keySpread ?? 0.62;
      const keyWeight = sc.keyWeight ?? 0.36;
      const rawFloorNormal = sc.normal ?? [0, 0, 1];
      const fnLen = rawFloorNormal.length === 3 && rawFloorNormal.every(Number.isFinite)
        ? Math.hypot(rawFloorNormal[0], rawFloorNormal[1], rawFloorNormal[2])
        : 0;
      if (!Number.isFinite(sc.height) || !(fnLen > 1e-6)) {
        throw new ViewerError('MATERIAL_INVALID', 'Invalid path trace shadowCatcher parameters');
      }
      catcherFloorNormal = [rawFloorNormal[0] / fnLen, rawFloorNormal[1] / fnLen, rawFloorNormal[2] / fnLen];
      const ctr = sc.center ?? [
        catcherFloorNormal[0] * sc.height,
        catcherFloorNormal[1] * sc.height,
        catcherFloorNormal[2] * sc.height,
      ];
      const rawCol = sc.color ?? [0.10, 0.095, 0.088];
      const rawKey = sc.keyDir ?? [-0.36, -0.42, 0.83];
      if (
        !Number.isFinite(opacity) || opacity < 0 || opacity > 1
        || !Number.isFinite(radius) || radius < 0
        || !Number.isFinite(spread) || spread < 0
        || !Number.isFinite(keyWeight) || keyWeight < 0 || keyWeight > 1
        || ctr.length !== 3 || !ctr.every(Number.isFinite)
        || rawCol.length !== 3 || !rawCol.every(v => Number.isFinite(v) && v >= 0)
        || rawKey.length !== 3 || !rawKey.every(Number.isFinite)
      ) {
        throw new ViewerError('MATERIAL_INVALID', 'Invalid path trace shadowCatcher parameters');
      }
      const col = linear([rawCol[0], rawCol[1], rawCol[2]]);
      const kLen = Math.hypot(rawKey[0], rawKey[1], rawKey[2]);
      const keyDir = kLen > 1e-6 ? [rawKey[0] / kLen, rawKey[1] / kLen, rawKey[2] / kLen] : catcherFloorNormal;
      packedCatcher = new Float32Array([
        sc.height, opacity, radius, 1,
        ctr[0], ctr[1], ctr[2], spread,
        col[0], col[1], col[2], keyWeight,
        keyDir[0], keyDir[1], keyDir[2], 0,
      ]);
    }
    let hdrEnv: StudioHdrEnvironment | null = null;
    if (options.hdrEnvironment) {
      const h = options.hdrEnvironment;
      if (
        !Number.isInteger(h.width) || !Number.isInteger(h.height) || h.width < 1 || h.height < 1
        || h.width > device.limits.maxTextureDimension2D || h.height > device.limits.maxTextureDimension2D
        || !(h.data instanceof Float32Array) || h.data.length !== h.width * h.height * 4
        || !h.data.every(v => Number.isFinite(v) && v >= 0)
      ) {
        throw new ViewerError('MATERIAL_INVALID', 'Invalid path trace hdrEnvironment parameters');
      }
      hdrEnv = h;
    }
    if (options.attenuationDistance !== undefined && (!Number.isFinite(options.attenuationDistance) || !(options.attenuationDistance > 0))) {
      throw new ViewerError('MATERIAL_INVALID', 'Path tracing attenuationDistance must be a finite positive number');
    }
    const rawDof = options.depthOfField === undefined ? snapshot.environment.depthOfField : options.depthOfField;
    const dofConfig = rawDof ? resolveApertureDepthOfField(rawDof) : null;
    const clipPlanes = snapshot.clipped ? (snapshot.clipPlanes ?? []).slice(0, 6) : [];
    const hatchCaps = options.hatchCaps !== false;
    const frozenCamera = new Camera(structuredClone(snapshot.camera.state())); frozenCamera.near = snapshot.camera.near;
    snapshot = { ...snapshot, camera: frozenCamera, environment: { ...structuredClone({ ...snapshot.environment, map: null }), map: snapshot.environment.map }, lights: structuredClone(snapshot.lights), background: structuredClone(snapshot.background) };
    const lightData = traceLights(snapshot.lights);
    const scene = traceScene(snapshot.meshes), env = snapshot.environment, maps = [...scene.maps];
    let sceneDiag = 1;
    let bMin: [number, number, number] | null = null;
    let bMax: [number, number, number] | null = null;
    for (const m of snapshot.meshes) {
      if (!m.visible || !m.bounded || m.material.shadowOnly || !m.bounds) continue;
      if (!bMin || !bMax) {
        bMin = [m.bounds.min[0], m.bounds.min[1], m.bounds.min[2]];
        bMax = [m.bounds.max[0], m.bounds.max[1], m.bounds.max[2]];
      } else {
        for (let k = 0; k < 3; k++) {
          bMin[k] = Math.min(bMin[k], m.bounds.min[k]);
          bMax[k] = Math.max(bMax[k], m.bounds.max[k]);
        }
      }
    }
    if (bMin && bMax) sceneDiag = Math.max(1e-3, Math.hypot(bMax[0] - bMin[0], bMax[1] - bMin[1], bMax[2] - bMin[2]));
    const attenuationDistance = options.attenuationDistance ?? Math.max(16.0, sceneDiag * 0.12);
    let envLayer = 0;
    if (hdrEnv) {
      envLayer = -1;
    } else if (env.map) {
      if (!(env.map instanceof ImageTexture) || env.map.disposed) throw new ViewerError('TEXTURE_INVALID', 'Path tracing needs a live viewer environment texture');
      let i = maps.indexOf(env.map); if (i < 0) { i = maps.length; maps.push(env.map); } envLayer = i + 1;
    }
    const atlasWidth = Math.max(1, ...maps.map(m => m.width)), atlasHeight = Math.max(1, ...maps.map(m => m.height));
    const dataMaps = scene.dataMaps, dataWidth = Math.max(1, ...dataMaps.map(m => m.width)), dataHeight = Math.max(1, ...dataMaps.map(m => m.height));
    traceSize(atlasWidth, atlasHeight, device.limits.maxTextureDimension2D);
    traceSize(dataWidth, dataHeight, device.limits.maxTextureDimension2D);
    if (maps.length + 1 > device.limits.maxTextureArrayLayers) throw new ViewerError('TEXTURE_INVALID', 'Too many path tracing texture layers');
    if (dataMaps.length + 1 > device.limits.maxTextureArrayLayers) throw new ViewerError('TEXTURE_INVALID', 'Too many path tracing data texture layers');
    // Do the CPU image copies now; later source edits/disposal cannot change this still.
    const pixels = maps.map(m => traceMapPixels(m, atlasWidth, atlasHeight));
    const dataPixels = dataMaps.map(m => traceDataMapPixels(m, dataWidth, dataHeight));
    const session = new PathTraceSession(device, width, height, removed);
    device.pushErrorScope('validation');
    let scope = true;
    try {
      const temporalEnabled = options.temporalReprojection === true;
      session.temporalEnabled = temporalEnabled;
      const traceModule = device.createShaderModule({ code: pathTraceWGSL, label: 'path trace transport' });
      const atrousModule = device.createShaderModule({ code: pathTraceAtrousWGSL, label: 'path trace a-trous denoise' });
      const bloomExtractModule = device.createShaderModule({ code: pathTraceBloomExtractWGSL, label: 'path trace bloom extract' });
      const bloomBlurModule = device.createShaderModule({ code: pathTraceBloomBlurWGSL, label: 'path trace bloom blur' });
      const displayModule = device.createShaderModule({ code: pathTraceDisplayWGSL, label: 'path trace output' });
      const temporalModule = temporalEnabled
        ? device.createShaderModule({ code: TEMPORAL_REPROJECTION_WGSL, label: 'path trace temporal reprojection' })
        : null;
      const baseModules = [traceModule, atrousModule, bloomExtractModule, bloomBlurModule, displayModule];
      const modules = temporalModule ? [...baseModules, temporalModule] : baseModules;
      const diagnostics = await Promise.all(modules.map(m => m.getCompilationInfo()));
      const errors = diagnostics.flatMap(info => info.messages.filter(m => m.type === 'error').map(m => `${m.lineNum}: ${m.message}`));
      if (errors.length) throw new ViewerError('SHADER', errors.join('\n'));
      const [trace, atrous, bloomExtract, bloomBlur, display, temporal] = await Promise.all([
        device.createComputePipelineAsync({ label: 'viewer path trace', layout: 'auto', compute: { module: traceModule, entryPoint: 'trace' } }),
        device.createComputePipelineAsync({ label: 'viewer path trace a-trous', layout: 'auto', compute: { module: atrousModule, entryPoint: 'denoise' } }),
        device.createComputePipelineAsync({ label: 'viewer path trace bloom extract', layout: 'auto', compute: { module: bloomExtractModule, entryPoint: 'extract' } }),
        device.createComputePipelineAsync({ label: 'viewer path trace bloom blur', layout: 'auto', compute: { module: bloomBlurModule, entryPoint: 'blur' } }),
        device.createComputePipelineAsync({ label: 'viewer path trace denoise/output', layout: 'auto', compute: { module: displayModule, entryPoint: 'display' } }),
        temporalModule
          ? device.createComputePipelineAsync({ label: 'viewer path trace temporal reprojection', layout: 'auto', compute: { module: temporalModule, entryPoint: 'reproject' } })
          : Promise.resolve(null),
      ]);
      session.tracePipeline = trace; session.atrousPipeline = atrous; session.bloomExtractPipeline = bloomExtract; session.bloomBlurPipeline = bloomBlur; session.displayPipeline = display; session.temporalPipeline = temporal;
      const storage = (data: ArrayBuffer | Float32Array | number, label: string, uniform = false, copySrc = false) => {
        const size = typeof data === 'number' ? data : data.byteLength;
        if (size > device.limits.maxBufferSize || (!uniform && size > device.limits.maxStorageBufferBindingSize)) throw new ViewerError('SIZE_INVALID', 'Path tracing data exceeds the device buffer limit');
        const b = device.createBuffer({
          size: Math.max(16, size),
          usage: BufferUsage.COPY_DST | (copySrc ? BufferUsage.COPY_SRC : 0) | (uniform ? BufferUsage.UNIFORM : BufferUsage.STORAGE),
          label,
        });
        session.buffers.push(b);
        if (typeof data !== 'number') device.queue.writeBuffer(b, 0, data instanceof ArrayBuffer ? new Uint8Array(data) : data);
        return b;
      };
      const nodes = storage(scene.bvh.nodes, 'trace BVH nodes'), triangles = storage(scene.bvh.triangles, 'trace BVH triangles');
      const attributes = storage(scene.attributes, 'trace triangle attributes'), materials = storage(scene.materials, 'trace materials');
      const accumulation = storage(width * height * 16, 'trace accumulation');
      const guides = storage(width * height * 16, 'trace guides', false, temporalEnabled);
      const denoiseA = storage(width * height * 16, 'trace denoise A'), denoiseB = storage(width * height * 16, 'trace denoise B');
      const camera = new Camera(snapshot.camera.state()); camera.near = snapshot.camera.near;
      session.activeCamera = camera;
      session.dofConfig = dofConfig;
      const basis = camera.basis(), aspect = width / height, half = camera.projection === 'perspective' ? Math.tan(camera.fovY * Math.PI / 360) : camera.halfHeight;
      const dofFocusDist = camera.projection === 'perspective' && dofConfig ? dofConfig.focusDistance : 0;
      const dofLensRadius = camera.projection === 'perspective' && dofConfig
        ? Math.min(dofConfig.focusDistance * 0.35, (dofConfig.aperture * 2 * dofConfig.focusDistance * half) / Math.max(1, height))
        : 0;
      const f = new Float32Array(96), u = new Uint32Array(f.buffer);
      const origin = camera.projection === 'perspective' ? camera.position : camera.position.map((v, i) => v + basis.forward[i] * camera.near);
      f.set([...origin, camera.projection === 'perspective' ? 1 : 0], 0);
      f.set([...basis.right, half * aspect], 4); f.set([...basis.up, half], 8); f.set([...basis.forward, dofFocusDist], 12);
      f.set([...linear(parseColor(env.sky, [0.85, 0.9, 1])), env.ambient ?? 0.3], 16); f.set([...linear(parseColor(env.ground, [0.45, 0.42, 0.4])), dofLensRadius], 20);
      const rawBevel = options.edgeBevelMm !== undefined ? options.edgeBevelMm : (env.edgeBevelMm ?? 0);
      const edgeBevelMm = typeof rawBevel === 'number' && Number.isFinite(rawBevel) ? Math.min(1.5, Math.max(0, rawBevel)) : 0;
      u.set([width, height, 0, bounces], 24); f.set([envLayer, env.mapIntensity ?? 1, snapshot.lights.length, attenuationDistance], 28); f.set([...normalize(camera.up), edgeBevelMm], 32);
      const envCdfCache = options.envCdfCache ?? SHARED_ENV_CDF_CACHE;
      let envCdfWidth = 0;
      let envCdfHeight = 0;
      let envPacked: Float32Array;
      if (hdrEnv) {
        const cdf = buildEnvImportanceCdfHdr(hdrEnv.data, hdrEnv.width, hdrEnv.height);
        envCdfWidth = cdf.width;
        envCdfHeight = cdf.height;
        envPacked = packEnvCdfBuffer(cdf);
      } else if (envLayer > 0) {
        const envPixels = pixels[envLayer - 1];
        const cacheKey = options.envCacheKey ?? fingerprintEnvPixels(envPixels, atlasWidth, atlasHeight);
        const hitsBefore = envCdfCache.stats().hits;
        const cached = envCdfCache.getOrBuild(cacheKey, envPixels, atlasWidth, atlasHeight);
        session.envCdfCacheHit = envCdfCache.stats().hits > hitsBefore;
        envCdfWidth = cached.cdf.width;
        envCdfHeight = cached.cdf.height;
        envPacked = cached.packedBuffer;
      } else {
        envPacked = packEnvCdfBuffer(null);
      }
      const envCdfBuffer = storage(envPacked, 'trace env importance CDF');
      u.set([clipPlanes.length, hatchCaps ? 1 : 0, envCdfWidth, envCdfHeight], 36);
      for (let i = 0; i < clipPlanes.length; i++) {
        const pl = clipPlanes[i];
        const n = normalize([pl.normal[0], pl.normal[1], pl.normal[2]]);
        f.set([n[0], n[1], n[2], pl.offset], 40 + i * 4);
      }
      if (packedCatcher) f.set(packedCatcher, 64);
      if (snapshot.clipOutline && snapshot.clipOutline[3] > 0) {
        f.set([snapshot.clipOutline[0], snapshot.clipOutline[1], snapshot.clipOutline[2], Math.min(8, Math.max(0.5, snapshot.clipOutline[3]))], 80);
      }
      if (snapshot.floorDots && snapshot.floorDots[3] > 0 && snapshot.floorDots[0] > 0) {
        f.set([snapshot.floorDots[0], Math.max(1, Math.abs(snapshot.floorDots[1])), snapshot.floorDots[2], Math.min(1, Math.max(0, snapshot.floorDots[3]))], 84);
        if (!packedCatcher) {
          const tgt = camera.target;
          f.set([Number.isFinite(tgt[0]) ? tgt[0] : 0, Number.isFinite(tgt[1]) ? tgt[1] : 0, snapshot.floorDots[2], 0], 68);
        }
      }
      // World-space shadow-catcher floor normal (default +Z, independent of tilted camera.up) + tight contact-AO core distance (#6015).
      const contactCoreDist = Math.max(4.0, sceneDiag * 0.03);
      f.set([catcherFloorNormal[0], catcherFloorNormal[1], catcherFloorNormal[2], contactCoreDist], 88);
      // Dual studio environment: pack calibrated studio backdrop radiance for forward dielectric transmission escape
      // so clear glass stays luminous against bright cyclorama sweeps while opaque metals keep full negative-fill contrast.
      if (hdrEnv) {
        const bgTop = snapshot.background ? linear(snapshot.background.top) : (env.renderStyle === 'studio-warm' ? [0.905, 0.896, 0.863] : [0, 0, 0]);
        const bgBot = snapshot.background ? linear(snapshot.background.bottom) : bgTop;
        const bgLin: [number, number, number] = [0.5 * (bgTop[0] + bgBot[0]), 0.5 * (bgTop[1] + bgBot[1]), 0.5 * (bgTop[2] + bgBot[2])];
        const bgLum = 0.2126 * bgLin[0] + 0.7152 * bgLin[1] + 0.0722 * bgLin[2];
        const tGate = Math.min(1, Math.max(0, (bgLum - 0.18) / (0.55 - 0.18)));
        const brightGate = tGate * tGate * (3 - 2 * tGate);
        if (brightGate > 1e-4) {
          const exp = Math.max(0.25, typeof env.exposure === 'number' && Number.isFinite(env.exposure) && env.exposure > 0 ? env.exposure : 1);
          const tmGain = env.toneMapping === 'agx' ? 2.6 : env.toneMapping === 'aces' ? 2.0 : 1.0;
          const gain = tmGain / exp;
          f.set([bgLin[0] * gain, bgLin[1] * gain, bgLin[2] * gain, brightGate], 92);
        }
      }
      session.block = f; session.params = storage(f, 'trace camera', true);
      const lights = storage(lightData, 'trace lights');
      session.atlas = device.createTexture({ label: 'trace image atlas', size: [atlasWidth, atlasHeight, maps.length + 1], format: 'rgba8unorm-srgb', usage: TextureUsage.TEXTURE_BINDING | TextureUsage.COPY_DST });
      const white = new Uint8Array(atlasWidth * atlasHeight * 4).fill(255);
      for (const [i, data] of [white, ...pixels].entries()) device.queue.writeTexture({ texture: session.atlas, origin: [0, 0, i] }, data, { bytesPerRow: atlasWidth * 4 }, [atlasWidth, atlasHeight, 1]);
      session.dataAtlas = device.createTexture({ label: 'trace data atlas', size: [dataWidth, dataHeight, dataMaps.length + 1], format: 'rgba8unorm', usage: TextureUsage.TEXTURE_BINDING | TextureUsage.COPY_DST });
      const dataWhite = new Uint8Array(dataWidth * dataHeight * 4).fill(255);
      for (const [i, data] of [dataWhite, ...dataPixels].entries()) device.queue.writeTexture({ texture: session.dataAtlas, origin: [0, 0, i] }, data, { bytesPerRow: dataWidth * 4 }, [dataWidth, dataHeight, 1]);
      session.guideAlbedo = device.createTexture({ label: 'trace guide albedo', size: [width, height], format: 'rgba8unorm', usage: TextureUsage.STORAGE_BINDING | TextureUsage.TEXTURE_BINDING });
      const hdrW = hdrEnv ? hdrEnv.width : 1, hdrH = hdrEnv ? hdrEnv.height : 1;
      session.envHdr = device.createTexture({ label: 'trace env HDR', size: [hdrW, hdrH], format: 'rgba16float', usage: TextureUsage.TEXTURE_BINDING | TextureUsage.COPY_DST });
      const hdrBytes = hdrEnv ? encodeRgba16Float(hdrEnv.data) : new Uint16Array(4);
      device.queue.writeTexture({ texture: session.envHdr }, hdrBytes, { bytesPerRow: hdrW * 8 }, [hdrW, hdrH, 1]);
      session.traceGroup = device.createBindGroup({ layout: trace.getBindGroupLayout(0), entries: [...[nodes, triangles, attributes, materials, accumulation, guides, session.params, lights].map((b, binding) => ({ binding, resource: { buffer: b } })), { binding: 8, resource: session.atlas.createView({ dimension: '2d-array' }) }, { binding: 9, resource: session.dataAtlas.createView({ dimension: '2d-array' }) }, { binding: 10, resource: { buffer: envCdfBuffer } }, { binding: 11, resource: session.guideAlbedo.createView() }, { binding: 12, resource: session.envHdr.createView() }] });
      let displaySource = accumulation;
      if (temporalEnabled && temporal) {
        const historyColor = storage(width * height * 16, 'trace temporal history color');
        const historyGuide = storage(width * height * 16, 'trace temporal history guide');
        const historyCount = storage(width * height * 4, 'trace temporal history count');
        const temporalOut = storage(width * height * 16, 'trace temporal output', false, true);
        const temporalOutCount = storage(width * height * 4, 'trace temporal output count', false, true);
        const tBlock = new Float32Array(44);
        const tU32 = new Uint32Array(tBlock.buffer);
        tU32.set([width, height, 1, 0], 0);
        // minAlpha=0.1, maxHistory=32, depthThreshold=0.04, normalThreshold=0.85
        tBlock.set([0.1, 32, 0.04, 0.85], 4);
        // varianceGamma=1.75
        tBlock.set([1.75, 0, 0, 0], 8);
        // Current & initial previous camera basis (words 0..15 of session.block)
        tBlock.set(f.subarray(0, 16), 12);
        tBlock.set(f.subarray(0, 16), 28);
        session.temporalBlock = tBlock;
        session.temporalGuidesBuf = guides;
        session.temporalHistoryColorBuf = historyColor;
        session.temporalHistoryGuideBuf = historyGuide;
        session.temporalHistoryCountBuf = historyCount;
        session.temporalOutBuf = temporalOut;
        session.temporalOutCountBuf = temporalOutCount;
        session.temporalParams = storage(tBlock, 'trace temporal params', true);
        session.temporalGroup = device.createBindGroup({
          layout: temporal.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: accumulation } },
            { binding: 1, resource: { buffer: guides } },
            { binding: 2, resource: { buffer: historyColor } },
            { binding: 3, resource: { buffer: historyGuide } },
            { binding: 4, resource: { buffer: historyCount } },
            { binding: 5, resource: { buffer: temporalOut } },
            { binding: 6, resource: { buffer: temporalOutCount } },
            { binding: 7, resource: { buffer: session.temporalParams } },
          ],
        });
        displaySource = temporalOut;
      }
      const atrousLayout = atrous.getBindGroupLayout(0);
      const makeAtrousStep = (step: number, src: Buffer, dst: Buffer) => {
        const params = storage(new Uint32Array([width, height, step, 1]).buffer, `trace atrous step ${step}`, true);
        const group = device.createBindGroup({ layout: atrousLayout, entries: [
          { binding: 0, resource: { buffer: src } }, { binding: 1, resource: { buffer: guides } },
          { binding: 2, resource: { buffer: dst } }, { binding: 3, resource: { buffer: params } },
          { binding: 4, resource: session.guideAlbedo.createView() },
        ] });
        return { group, params, step };
      };
      session.atrousSteps = [
        makeAtrousStep(1, displaySource, denoiseA),
        makeAtrousStep(2, denoiseA, denoiseB),
        makeAtrousStep(4, denoiseB, denoiseA),
      ];
      // Thresholded half-res HDR emissive bloom (default strictly 0 below exposed L=2.00 so non-emissives, white furnace & chrome stay crisp).
      const finiteBloomVal = (v: number | undefined, fallback: number, min = 0, max = 1e4): number =>
        typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
      const bloomCfg = env.bloom === false
        ? { strength: 0, threshold: 2.6, knee: 0.60 }
        : {
            strength: finiteBloomVal(env.bloom?.strength, 0.55, 0, 8),
            threshold: finiteBloomVal(env.bloom?.threshold, 2.6, 0, 1e4),
            knee: finiteBloomVal(env.bloom?.knee, 0.60, 1e-4, 1e4),
          };
      const bw = Math.max(1, Math.ceil(width / 2)), bh = Math.max(1, Math.ceil(height / 2));
      session.bloomEnabled = bloomCfg.strength > 0;
      session.bloomWidth = bw;
      session.bloomHeight = bh;
      const bloomA = storage(bw * bh * 16, 'trace bloom tight');
      const bloomB = storage(bw * bh * 16, 'trace bloom scratch');
      const bloomC = storage(bw * bh * 16, 'trace bloom wide');
      const bloomExtractBuf = new ArrayBuffer(32);
      new Uint32Array(bloomExtractBuf).set([width, height, bw, bh], 0);
      new Float32Array(bloomExtractBuf).set([bloomCfg.threshold, bloomCfg.knee, env.exposure ?? 1, 0], 4);
      const bloomExtractParams = storage(bloomExtractBuf, 'trace bloom extract params', true);
      const bloomExtractLayout = bloomExtract.getBindGroupLayout(0);
      const makeExtractGroup = (src: Buffer) => device.createBindGroup({ layout: bloomExtractLayout, entries: [
        { binding: 0, resource: { buffer: src } }, { binding: 1, resource: { buffer: bloomA } }, { binding: 2, resource: { buffer: bloomExtractParams } },
      ] });
      session.bloomExtractGroup = makeExtractGroup(displaySource);
      session.bloomExtractDenoisedGroup = makeExtractGroup(denoiseA);
      const blurLayout = bloomBlur.getBindGroupLayout(0);
      const makeBlurGroup = (src: Buffer, dst: Buffer, dx: number, dy: number, label: string) => {
        const buf = new ArrayBuffer(16);
        const u32 = new Uint32Array(buf), i32 = new Int32Array(buf);
        u32[0] = bw; u32[1] = bh; i32[2] = dx; i32[3] = dy;
        const pBuf = storage(buf, label, true);
        return device.createBindGroup({ layout: blurLayout, entries: [
          { binding: 0, resource: { buffer: src } }, { binding: 1, resource: { buffer: dst } }, { binding: 2, resource: { buffer: pBuf } },
        ] });
      };
      session.bloomBlurGroups = [
        makeBlurGroup(bloomA, bloomB, 1, 0, 'trace bloom H1'),
        makeBlurGroup(bloomB, bloomA, 0, 1, 'trace bloom V1'),
        makeBlurGroup(bloomA, bloomB, 3, 0, 'trace bloom H3'),
        makeBlurGroup(bloomB, bloomC, 0, 3, 'trace bloom V3'),
      ];
      const bloomMeta = storage(new Uint32Array([session.bloomEnabled ? bw : 0, session.bloomEnabled ? bh : 0, 0, 0]).buffer, 'trace bloom meta', true);
      session.target = device.createTexture({ label: 'trace export', size: [width, height], format: 'rgba8unorm', usage: TextureUsage.STORAGE_BINDING | TextureUsage.COPY_SRC | TextureUsage.TEXTURE_BINDING });
      const displayEnv = bloomCfg.strength > 0 ? { ...env, bloom: bloomCfg } : { ...env, bloom: false as const };
      const output = storage(packOutput(displayEnv, [], 0, snapshot.background), 'trace tone/grading', true);
      const displayLayout = display.getBindGroupLayout(0);
      const makeDisplayGroup = (src: Buffer) => device.createBindGroup({ layout: displayLayout, entries: [
        { binding: 0, resource: { buffer: src } }, { binding: 1, resource: { buffer: output } },
        { binding: 2, resource: session.target.createView() },
        { binding: 3, resource: { buffer: bloomA } }, { binding: 4, resource: { buffer: bloomC } },
        { binding: 5, resource: { buffer: bloomMeta } },
      ] });
      session.displayGroup = makeDisplayGroup(displaySource);
      session.displayDenoisedGroup = makeDisplayGroup(denoiseA);
      const error = await device.popErrorScope(); scope = false;
      if (error) throw new ViewerError('PIPELINE', error.message);
      return session;
    } catch (error) {
      try { if (scope) await device.popErrorScope(); } catch { /* Preserve the original pipeline/device failure. */ }
      finally { session.dispose(); }
      throw error;
    }
  }

  private alive(): void { if (this.dead) throw new ViewerError('DISPOSED', 'The path tracing session has been disposed'); }
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(() => { this.alive(); return work(); }); this.tail = next.catch(() => undefined); return next;
  }
  /**
   * Updates the active path-tracer camera without rebuilding BVH, textures, or pipelines.
   * Resets progressive sample accumulation while retaining interactive temporal history.
   */
  setCamera(nextCamera: Camera | CameraState): Promise<void> {
    return this.enqueue(async () => {
      // Snapshot the converged temporal output, guides, sample counts, and camera basis into history
      // BEFORE updating the camera so subsequent samples reproject against this view.
      if (
        this.temporalEnabled &&
        this.count > 0 &&
        this.temporalBlock &&
        this.temporalOutBuf &&
        this.temporalHistoryColorBuf &&
        this.temporalGuidesBuf &&
        this.temporalHistoryGuideBuf &&
        this.temporalOutCountBuf &&
        this.temporalHistoryCountBuf
      ) {
        this.temporalBlock.set(this.block.subarray(0, 16), 28);
        this.hasTemporalHistory = true;
        const enc = this.device.createCommandEncoder();
        if (enc.copyBufferToBuffer) {
          const rgbaBytes = this.width * this.height * 16;
          const countBytes = this.width * this.height * 4;
          enc.copyBufferToBuffer(this.temporalOutBuf, 0, this.temporalHistoryColorBuf, 0, rgbaBytes);
          enc.copyBufferToBuffer(this.temporalGuidesBuf, 0, this.temporalHistoryGuideBuf, 0, rgbaBytes);
          enc.copyBufferToBuffer(this.temporalOutCountBuf, 0, this.temporalHistoryCountBuf, 0, countBytes);
        }
        this.device.queue.submit([enc.finish()]);
      }

      const cam = nextCamera instanceof Camera ? new Camera(nextCamera.state()) : new Camera(structuredClone(nextCamera));
      if (nextCamera instanceof Camera) cam.near = nextCamera.near;
      else cam.near = this.activeCamera.near;
      this.activeCamera = cam;
      const basis = cam.basis();
      const aspect = this.width / this.height;
      const half = cam.projection === 'perspective' ? Math.tan(cam.fovY * Math.PI / 360) : cam.halfHeight;
      const origin = cam.projection === 'perspective' ? cam.position : cam.position.map((v, i) => v + basis.forward[i] * cam.near);
      const dofFocusDist = cam.projection === 'perspective' && this.dofConfig ? this.dofConfig.focusDistance : 0;
      const dofLensRadius = cam.projection === 'perspective' && this.dofConfig
        ? Math.min(this.dofConfig.focusDistance * 0.35, (this.dofConfig.aperture * 2 * this.dofConfig.focusDistance * half) / Math.max(1, this.height))
        : 0;
      this.block.set([...origin, cam.projection === 'perspective' ? 1 : 0], 0);
      this.block.set([...basis.right, half * aspect], 4);
      this.block.set([...basis.up, half], 8);
      this.block.set([...basis.forward, dofFocusDist], 12);
      this.block[23] = dofLensRadius;
      this.block.set([...normalize(cam.up), this.block[35]], 32);
      this.count = 0;
      this.cameraUpdates++;
      new Uint32Array(this.block.buffer)[26] = 0;
      this.device.queue.writeBuffer(this.params, 0, this.block);
      if (this.temporalEnabled && this.temporalBlock && this.temporalParams) {
        this.temporalBlock.set(this.block.subarray(0, 16), 12);
        const tU32 = new Uint32Array(this.temporalBlock.buffer);
        tU32[2] = 1;
        tU32[3] = this.hasTemporalHistory ? 1 : 0;
        this.device.queue.writeBuffer(this.temporalParams, 0, this.temporalBlock);
      }
    });
  }
  private one(): Promise<number> {
    return this.enqueue(async () => {
      if (this.count >= 16777215) throw new ViewerError('PATH_TRACE_UNSUPPORTED', 'Path tracing reached its f32 sample count limit');
      const wgX = Math.ceil(this.width / 8), wgY = Math.ceil(this.height / 8);
      new Uint32Array(this.block.buffer)[26] = this.count; this.device.queue.writeBuffer(this.params, 0, this.block);
      if (this.temporalEnabled && this.temporalBlock && this.temporalParams) {
        const tU32 = new Uint32Array(this.temporalBlock.buffer);
        tU32[2] = this.count + 1;
        tU32[3] = this.hasTemporalHistory ? 1 : 0;
        this.device.queue.writeBuffer(this.temporalParams, 0, this.temporalBlock);
      }
      const enc = this.device.createCommandEncoder(), pass = enc.beginComputePass({ label: 'progressive still sample' });
      pass.setPipeline(this.tracePipeline); pass.setBindGroup(0, this.traceGroup); pass.dispatchWorkgroups(wgX, wgY); pass.end();
      if (this.temporalEnabled && this.temporalPipeline && this.temporalGroup) {
        const tPass = enc.beginComputePass({ label: 'temporal reprojection' });
        tPass.setPipeline(this.temporalPipeline);
        tPass.setBindGroup(0, this.temporalGroup);
        tPass.dispatchWorkgroups(wgX, wgY);
        tPass.end();
        this.temporalFrames++;
      }
      this.device.queue.submit([enc.finish()]); await this.device.queue.onSubmittedWorkDone(); this.alive(); return ++this.count;
    });
  }
  async sample(count = 1): Promise<number> {
    this.alive(); if (this.active) throw new ViewerError('PATH_TRACE_BUSY', 'Stop progressive rendering before manual sampling');
    if (!Number.isInteger(count) || count < 1 || count > 64) throw new ViewerError('PATH_TRACE_UNSUPPORTED', 'A manual sample batch must contain 1 to 64 samples');
    for (let i = 0; i < count; i++) await this.one(); return this.count;
  }
  async start(onProgress?: (samples: number) => void): Promise<void> {
    this.alive(); if (this.active) throw new ViewerError('PATH_TRACE_BUSY', 'Progressive rendering is already running');
    this.active = true; const epoch = ++this.epoch;
    try { while (this.active && !this.dead && this.epoch === epoch) { await this.one(); if (this.active && !this.dead && this.epoch === epoch) onProgress?.(this.count); await new Promise<void>(resolve => setTimeout(resolve, 0)); } }
    finally { if (this.epoch === epoch) this.active = false; }
  }
  stop(): void { this.active = false; this.epoch++; }
  private enqueueBloomPasses(enc: ReturnType<Device['createCommandEncoder']>, denoise: boolean): void {
    if (!this.bloomEnabled) return;
    const bWgX = Math.ceil(this.bloomWidth / 8), bWgY = Math.ceil(this.bloomHeight / 8);
    const ePass = enc.beginComputePass({ label: 'trace bloom extract' });
    ePass.setPipeline(this.bloomExtractPipeline);
    ePass.setBindGroup(0, denoise ? this.bloomExtractDenoisedGroup : this.bloomExtractGroup);
    ePass.dispatchWorkgroups(bWgX, bWgY); ePass.end();
    for (const grp of this.bloomBlurGroups) {
      const bPass = enc.beginComputePass({ label: 'trace bloom blur' });
      bPass.setPipeline(this.bloomBlurPipeline);
      bPass.setBindGroup(0, grp);
      bPass.dispatchWorkgroups(bWgX, bWgY); bPass.end();
    }
  }
  capture(denoise = true): Promise<PathTraceImage> {
    return this.enqueue(async () => {
      if (!this.count) throw new ViewerError('PATH_TRACE_BUSY', 'Sample the still before capturing it');
      const samples = this.count;
      const wgX = Math.ceil(this.width / 8), wgY = Math.ceil(this.height / 8);
      const row = Math.ceil(this.width * 4 / 256) * 256;
      const read = this.device.createBuffer({ size: row * this.height, usage: BufferUsage.COPY_DST | BufferUsage.MAP_READ, label: 'trace PNG readback' });
      let mapped = false;
      try {
        const enc = this.device.createCommandEncoder();
        if (denoise) {
          for (const s of this.atrousSteps) {
            this.device.queue.writeBuffer(s.params, 0, new Uint32Array([this.width, this.height, s.step, samples]));
            const dPass = enc.beginComputePass({ label: `trace atrous step ${s.step}` });
            dPass.setPipeline(this.atrousPipeline); dPass.setBindGroup(0, s.group); dPass.dispatchWorkgroups(wgX, wgY); dPass.end();
          }
        }
        this.enqueueBloomPasses(enc, denoise);
        const pass = enc.beginComputePass({ label: 'trace denoise and output' });
        pass.setPipeline(this.displayPipeline); pass.setBindGroup(0, denoise ? this.displayDenoisedGroup : this.displayGroup); pass.dispatchWorkgroups(wgX, wgY); pass.end();
        enc.copyTextureToBuffer({ texture: this.target }, { buffer: read, bytesPerRow: row }, [this.width, this.height]); this.device.queue.submit([enc.finish()]);
        await read.mapAsync(MapMode.READ);
        mapped = true;
        this.alive();
        const src = new Uint8Array(read.getMappedRange()), data = new Uint8Array(this.width * this.height * 4);
        for (let y = 0; y < this.height; y++) data.set(src.subarray(y * row, y * row + this.width * 4), y * this.width * 4);
        return { width: this.width, height: this.height, samples, data };
      } finally {
        if (mapped) {
          try { read.unmap(); } catch { /* Best-effort unmap so original error is never masked. */ }
        }
        try { read.destroy(); } catch { /* Best-effort destroy so original error is never masked. */ }
      }
    });
  }
  /** Direct GPU canvas blit pipelining: runs denoise/display compute passes and blits directly to a swapchain/texture view without CPU readback (#1547). */
  renderToView(view: unknown, format: string, denoise = true): Promise<number> {
    return this.enqueue(async () => {
      if (!this.count) throw new ViewerError('PATH_TRACE_BUSY', 'Sample the still before rendering it');
      const samples = this.count;
      const wgX = Math.ceil(this.width / 8), wgY = Math.ceil(this.height / 8);
      let blit = this.blitPipelines.get(format);
      if (!blit) {
        const mod = this.device.createShaderModule({ code: pathTraceBlitWGSL, label: 'path trace canvas blit' });
        blit = await (this.device as unknown as {
          createRenderPipelineAsync(desc: unknown): Promise<Pipeline>;
        }).createRenderPipelineAsync({
          label: `viewer path trace blit (${format})`,
          layout: 'auto',
          vertex: { module: mod, entryPoint: 'vs' },
          fragment: { module: mod, entryPoint: 'fs', targets: [{ format }] },
          primitive: { topology: 'triangle-list' },
        });
        this.blitPipelines.set(format, blit);
      }
      if (!this.blitGroup) {
        const sampler = (this.device as unknown as { createSampler(desc: unknown): unknown }).createSampler({
          magFilter: 'linear',
          minFilter: 'linear',
        });
        this.blitGroup = this.device.createBindGroup({
          layout: blit.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: this.target.createView() },
            { binding: 1, resource: sampler },
          ],
        });
      }
      const enc = this.device.createCommandEncoder();
      if (denoise) {
        for (const s of this.atrousSteps) {
          this.device.queue.writeBuffer(s.params, 0, new Uint32Array([this.width, this.height, s.step, samples]));
          const dPass = enc.beginComputePass({ label: `trace atrous step ${s.step}` });
          dPass.setPipeline(this.atrousPipeline); dPass.setBindGroup(0, s.group); dPass.dispatchWorkgroups(wgX, wgY); dPass.end();
        }
      }
      this.enqueueBloomPasses(enc, denoise);
      const pass = enc.beginComputePass({ label: 'trace denoise and output' });
      pass.setPipeline(this.displayPipeline); pass.setBindGroup(0, denoise ? this.displayDenoisedGroup : this.displayGroup); pass.dispatchWorkgroups(wgX, wgY); pass.end();
      const rPass = (enc as unknown as {
        beginRenderPass(desc: unknown): { setPipeline(p: Pipeline): void; setBindGroup(i: number, g: BindGroup): void; draw(n: number): void; end(): void };
      }).beginRenderPass({
        label: 'path trace direct canvas blit',
        colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
      });
      rPass.setPipeline(blit);
      rPass.setBindGroup(0, this.blitGroup);
      rPass.draw(3);
      rPass.end();
      this.device.queue.submit([enc.finish()]);
      return samples;
    });
  }
  dispose(): void {
    if (this.dead) return;
    this.dead = true;
    try { this.stop(); } catch { /* Best-effort stop. */ }
    const buffers = this.buffers.splice(0);
    for (const b of buffers) {
      try { b.destroy(); } catch { /* Best-effort cleanup so sibling GPU resources are still released. */ }
    }
    this.blitPipelines.clear();
    this.blitGroup = null;
    for (const tex of [this.atlas, this.dataAtlas, this.guideAlbedo, this.envHdr, this.target]) {
      if (!tex) continue;
      try { tex.destroy(); } catch { /* Best-effort cleanup. */ }
    }
    try { this.removed(this); } catch { /* Best-effort removal callback. */ }
  }
}
