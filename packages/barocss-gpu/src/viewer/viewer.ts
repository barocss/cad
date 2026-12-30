import { projectedGlyphBounds, type LabelBoundsSnapshot } from './label-bounds.js';
// One WebGPU renderer for a canvas: it owns the device and the canvas context, keeps geometry in long-
// lived buffers and every pipeline it needs, renders on demand (one frame per animation frame at most),
// follows the canvas size and pixel ratio, and recreates its device and re-uploads the scene when the
// device is lost. Meshes carry a transform and a material; lights and the camera are plain data.
import { ATLAS_CELLS, ATLAS_SIZE, GLYPH_CELL, GlyphAtlas, layoutLabels } from './glyphs.js';
import { boxCenter, boxInFrustum, boxRadius, frustumPlanes, growBox, screenRect, transformBox, type Box3 } from './bounds.js';
import type { PathTraceSession, PathTraceOptions } from './path-trace.js';
import { RenderTargetTexture, ViewerRenderTarget, type RenderTarget, type RenderTargetOptions } from './render-target.js';
import { Camera } from './camera.js';
import { orthographicDepth } from './orthographic-depth-internal.js';
import { OrbitControls } from './controls.js';
import { pointInstances, sceneRay, sceneTree, type SceneTree, prepareGeometry, segmentInstances, contourInstances, lineCount, type GeometryInput } from './geometry.js';
import { BufferUsage, MapMode, TextureUsage, gpuOf, type BindGroup, type Buffer, type CanvasContext, type Device, type Pipeline, type RenderPass, type Texture } from './gpu.js';
// (R2c: the scene objects are scene.ts's; their public names exported here as before.)
import { Geometry, ImageTexture, INSTANCE_STRIDE, Mesh, ViewerError, packColorMap, packInstances, type AddMeshOptions, type CapHatch, type CapHatchPattern, type ClipPlane, type ColorMap, type InstancesInput, type Material, type ShaderMaterial, type TextureOptions, type TextureSource } from './scene.js';
export { Geometry, ImageTexture, Mesh, ViewerError, packColorMap };
export type { AddMeshOptions, CapHatch, CapHatchPattern, ClipPlane, ColorMap, InstancesInput, Material, ShaderMaterial, TextureOptions, TextureSource };
import { defaultLights, directionalLights, linear, spotLights, pointLights, packFrame, packOutput, parseColor, type Background, type ClipFrame, type ContactFrame, type Environment, type GridFrame, type Light, type ShadowFrame } from './lights.js';
import { spotShadowFrame, validateSpotShadowLights } from './spot-shadow.js';
import { pointShadowFrames, validatePointShadowLights } from './point-shadow.js';
import { add, cross, dot, identity, invert, lookAt, multiply, normalize, orthographic, scale, sub, type Mat4, type Vec3 } from './math.js';
import { captureRaster, decodeRasterPoint, packRasterMetadata, rasterInputs, rasterModel, sameRasterInputs, ZERO_RASTER_ORIGIN, type RasterCapture } from './relative-raster.js';
import { rasterOrigin, rasterPositions, setRasterOrigin } from './geometry.js';
import { FRAME_BYTES, MAX_CLIP_PLANES, MAX_DIRECTIONAL, MAX_SHADOWS, POINT_SHADOW_START, MAX_OUTLINES, OBJECT_BYTES, OBJECT_STRIDE, OUTPUT_BYTES, BRDF_LUT_SIZE, surfaceWGSL } from './shaders.js';
import {
  FRAME_PASSES, SCENE_FORMAT, SAMPLES, CAP_SAMPLES_FORMAT, OBJECT_RUN_GAP, OIT_ACCUM, OIT_REVEAL,
  backgroundOf, pixelRatioOf, renderStyleOf, surfaceAnalysisOf, zeroCost, newCost, oitSurface, sortKeys, pipelineOrder, byPipeline, farFirst,
  type View, type GridOptions, type BackgroundInput, type RenderStyle, type SurfaceAnalysisMode, type SurfaceAnalysisAxis, type SurfaceAnalysisPullAxis, type SurfaceAnalysisCurvatureMetric, type SurfaceAnalysisOptions,
  type DeviceLostInfo, type ViewerOptions, type PickHit, type LineHit,
  type TextLabel, type PointHit, type FramePass, type MeshCost, type FrameStats, type PipelineKey,
  type SurfaceDescriptorFn, type ViewerTargets, type ViewerBloomChain, type ViewerFocusPass,
} from './viewer-types.js';
export { FRAME_PASSES };
export type { GridOptions, BackgroundInput, RenderStyle, SurfaceAnalysisMode, SurfaceAnalysisAxis, SurfaceAnalysisPullAxis, SurfaceAnalysisCurvatureMetric, SurfaceAnalysisOptions, DeviceLostInfo, ViewerOptions, PickHit, LineHit, TextLabel, PointHit, FramePass, MeshCost, FrameStats };
import {
  clipBox, packLabelColor, labelInput, boxMissesRect,
  computeContactFrame, computeOcclusionFrame,
  NO_LIGHTS, SHADOW_VIEWPORT,
} from './viewer-helpers.js';
export { clipBox };
import { createViewerPipelines } from './viewer-pipelines.js';
import { ensureEnvLighting, generateTextureMips, runEnvPass } from './viewer-env.js';
import { drawBloomChain, drawFocusPass, ensureBloomChain, isApertureFocusEnabled, isFocusEnabled, releaseBloomChain } from './viewer-post.js';
import {
  allocatePickTargets, capRayHit, destroyPickTargets, instanceTransformOf, meshRayHit, pickLineInScene, pickPointInScene, pointIsHidden, raycastScene, scalarHitOf,
  type PickingContext, type ViewerPickTargets,
} from './viewer-picking.js';
import { computeViewerResourceStats, type ViewerPipelineStats, type ViewerResourceStats } from './viewer-resources.js';
import {
  REFRACT_PARAMS_BYTES,
  REFRACT_PARAMS_STRIDE,
  computeSceneAttenuationDistance,
  computeTransmissiveNestRoles,
  isTransmissiveSurface,
  packRefractParams,
  planTransmissiveLayers,
} from './transmissive-layers.js';
export type { ViewerPipelineStats, ViewerResourceStats };

interface ViewerRefractionTargets {
  width: number;
  height: number;
  texture: Texture;
  view: View;
  depth: Texture;
  depthView: View;
  depthCopyGroup: BindGroup;
  depthSource: Texture;
  buffer: Buffer;
  capacity: number;
  data: Float32Array;
  group: BindGroup;
}

interface ViewerOitTargets {
  width: number;
  height: number;
  accumMs: Texture | null;
  revealMs: Texture | null;
  accum: Texture;
  reveal: Texture;
  group: BindGroup;
  views: { accumMs: View | null; revealMs: View | null; accum: View; reveal: View };
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Best-effort cleanup so one throwing destroy cannot leak sibling GPU resources or mask the original error.
  }
}

function destroyTargets(targets: ViewerTargets): void {
  for (const tex of [
    targets.msaa,
    targets.scene,
    targets.depth,
    targets.mask,
    targets.maskDepth,
    targets.capFront,
    targets.capFrontSamples,
  ]) {
    safeDestroy(tex);
  }
}

function destroyOit(oit: ViewerOitTargets): void {
  for (const tex of [oit.accumMs, oit.revealMs, oit.accum, oit.reveal]) {
    safeDestroy(tex);
  }
}

function destroyRefraction(refraction: ViewerRefractionTargets): void {
  safeDestroy(refraction.texture);
  safeDestroy(refraction.depth);
  safeDestroy(refraction.buffer);
}

export class Viewer {
  readonly camera: Camera;
  readonly controls: OrbitControls | null = null;
  lights: Light[];
  environment: Environment;
  readonly stats: FrameStats = { frames: 0, drawCalls: 0, culled: 0, triangles: 0, lines: 0, points: 0, deviceLosses: 0, cpuTime: 0 };
  /**
   * Count each mesh's draws and primitives in the frames drawn (O10; off by default). Read-only: nothing drawn changes,
   * and off, a draw costs one branch.
   */
  costs = false;
  private costRecords = new Map<Mesh, MeshCost>();
  /** Counting this frame (costs, as the frame began), and the pass its draws go to. */
  private counting = false;
  private costPass: FramePass = 'surface';
  /** Selection outline width in CSS pixels. */
  outlineWidth = 2;
  /** The ground grid (change its fields, then requestRender). */
  grid: GridOptions = { visible: false };
  /** Shadow map size (texels per side) for the shadow-casting directional light. */
  shadowMapSize = 2048;
  /** Called immediately when the GPUDevice or canvas context is lost and automatic recovery begins. */
  onDeviceLost: ((info: DeviceLostInfo) => void) | null = null;
  /** Called after a lost device has been replaced and the scene re-uploaded. */
  onRecover: (() => void) | null = null;
  /** Called when device recovery fails; the original failure is available as cause. */
  onRecoverError: ((error: ViewerError & { cause: unknown }) => void) | null = null;
  private clip: ClipFrame | null = null;
  /**
   * The clip plane (G2), or null: the meshes it clips are drawn, shadowed, picked and ray-cast only on its kept side. Read:
   * the clip as it is (with several planes, `normal` and `offset` are the first's; `planes` all of them).
   */
  get clipPlane(): Readonly<ClipFrame> | null { return this.clip; }
  set clipPlane(p: ClipPlane | null) { this.clipPlanes = p ? [p] : null; }
  /**
   * The clip planes (G19), or null: up to MAX_CLIP_PLANES (6), the meshes they clip drawn, shadowed, picked and ray-cast
   * only in the intersection of their kept sides (a box section: six), capped where they cut; the caps in the first
   * colour given.
   */
  get clipPlanes(): readonly Readonly<{ normal: Vec3; offset: number }>[] | null { return this.clip?.planes ?? null; }
  set clipPlanes(list: readonly ClipPlane[] | null) {
    if (!list || !Array.isArray(list) || !list.length) { this.clip = null; this.requestRender(); return; }
    if (list.length > MAX_CLIP_PLANES) return;
    const planes: { normal: Vec3; offset: number }[] = [];
    for (const p of list) {
      if (!p || typeof p !== 'object' || !p.normal || p.normal.length < 3) return;
      const nx = p.normal[0], ny = p.normal[1], nz = p.normal[2], off = p.offset;
      if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz) || !Number.isFinite(off)) return;
      const l = Math.hypot(nx, ny, nz);
      if (!(l > 0) || !Number.isFinite(l)) return;
      const unx = nx / l, uny = ny / l, unz = nz / l, uoff = off / l;
      if (!Number.isFinite(unx) || !Number.isFinite(uny) || !Number.isFinite(unz) || !Number.isFinite(uoff)) return;
      planes.push({ normal: [unx, uny, unz] as Vec3, offset: uoff });
    }
    const firstOutline = list.find(p => p.outline != null);
    const outline = firstOutline ? parseColor(firstOutline.outline, [0.23, 0.51, 0.96]) : undefined;
    const outlineWidth = firstOutline ? Math.min(8, Math.max(0.5, Number.isFinite(firstOutline.outlineWidth) ? firstOutline.outlineWidth! : 2)) : undefined;
    this.clip = { normal: planes[0].normal, offset: planes[0].offset, cap: parseColor(list.find(p => p.cap)?.cap, [0.85, 0.7, 0.35]), planes, cutout: this._cutout, ...(outline ? { outline, outlineWidth } : {}) };
    this.requestRender();
  }
  /**
   * Whether the clip planes cut out a corner (G20; default false): the meshes they clip kept on any plane's kept side —
   * what is removed the intersection of their cut-away sides (two planes a quarter, three an octant) — and capped where
   * the eye's ray leaves that removed corner inside a solid. False: kept on every plane's kept side (G19).
   */
  get clipCutout(): boolean { return this._cutout; }
  set clipCutout(v: boolean) {
    if (v === this._cutout) return;
    this._cutout = v;
    if (this.clip) this.clip = { ...this.clip, cutout: v };
    this.requestRender();
  }
  private _cutout = false;
  private _surfaceAnalysis: Readonly<Required<SurfaceAnalysisOptions>>;
  /**
   * CAD surface continuity analysis mode (Zebra stripes / reflection lines).
   * Setting `{ mode: 'zebra', stripeCount?, axis?, contrast? }` switches lit surfaces to antialiased
   * view-space reflection lines for G0/G1/G2 inspection; `{ mode: 'none' }` or `null` restores PBR.
   */
  get renderStyle(): RenderStyle { return renderStyleOf(this.environment.renderStyle); }
  set renderStyle(style: RenderStyle) {
    const next = renderStyleOf(style);
    if ((this.environment.renderStyle ?? 'cad') === next) return;
    this.environment = { ...this.environment, renderStyle: next };
    this.requestRender();
  }
  get surfaceAnalysis(): Readonly<Required<SurfaceAnalysisOptions>> { return this._surfaceAnalysis; }
  set surfaceAnalysis(options: SurfaceAnalysisOptions | null | undefined) {
    const next = surfaceAnalysisOf(options);
    if (
      next.mode === this._surfaceAnalysis.mode &&
      next.stripeCount === this._surfaceAnalysis.stripeCount &&
      next.axis === this._surfaceAnalysis.axis &&
      next.contrast === this._surfaceAnalysis.contrast &&
      next.pullAxis === this._surfaceAnalysis.pullAxis &&
      next.draftAngle === this._surfaceAnalysis.draftAngle &&
      next.curvatureScale === this._surfaceAnalysis.curvatureScale &&
      next.curvatureMetric === this._surfaceAnalysis.curvatureMetric
    ) return;
    this._surfaceAnalysis = next;
    this.requestRender();
  }

  private device!: Device;
  private context!: CanvasContext;
  private format = 'bgra8unorm';
  private pipelines = new Map<PipelineKey, Pipeline>();
  private frameBuffer!: Buffer;
  private frameGroup!: BindGroup;
  private shadowFrameBuffers: Buffer[] = [];
  private shadowFrameGroups: BindGroup[] = [];
  /** The caps' probe from the light (G19.4; the shadow map's size, made while the planes cap a caster) and its group. */
  private lightProbe: Texture | null = null;
  private shadowCapGroups: (BindGroup | null)[] = [];
  private shadowSampler!: object;
  private emptyShadow!: Texture;
  /** A one-texel nearest front depth (none): what the frame bind groups hold where the caps' prepass target is not bound. */
  private emptyFront!: Texture;
  /** A one-pixel MSAA probe, bound when a pass must not sample its own probe attachment. */
  private emptyFrontSamples!: Texture;
  /** The frame bind group without the prepass target (for the prepass itself, which draws into it). */
  private frameGroupBare!: BindGroup;
  private shadowMap: Texture | null = null;
  private shadowLayers = 0;
  private shadowMask = 0;
  private materialLayout!: object;
  private surfaceLayout!: object;
  private refractLayout!: object;
  /** The surface pipeline description for a shader module and variant (lit or not, two-sided, transparent). */
  private surfaceDescriptor!: SurfaceDescriptorFn;
  /** Shader materials by their WGSL: an id and their module (made on first use). */
  private shaders = new Map<string, { id: number; module: object | null; device: Device | null }>();
  /** A shader material's surface WGSL (made once per material: the sort and the draw ask for it per mesh). */
  private shaderCode = new WeakMap<ShaderMaterial, string>();
  /** The scene's box while a frame is drawn (asked for by the shadow, occlusion and camera clip). */
  private frameBox: { box: Box3 | null } | null = null;
  /** What the shadow map was last drawn from (device, size, light view, each caster), as numbers: unchanged, it is kept. */
  private shadowCache = Array.from({ length: MAX_SHADOWS }, () => ({ drawn: new Float64Array(0), next: new Float64Array(0), length: -1 }));
  /** The frame's shadow casters (a list kept from frame to frame). */
  private casterList: Mesh[] = [];
  private ids = new WeakMap<object, number>();
  private nextObjectId = 1;
  private idOf(o: object): number { let i = this.ids.get(o); if (i === undefined) { i = this.nextObjectId++; this.ids.set(o, i); } return i; }
  private zeroParams!: Buffer;
  /** A white texel: the colour map of a material without one. */
  private white!: { texture: Texture; group: BindGroup };
  /** The environment map the frame bind groups were made with. */
  private boundEnv: ImageTexture | null = null;
  private mipPipelines = new Map<string, Pipeline>();
  private mipSampler!: object;
  /** G15b: the environment passes (by entry point), the environment's sampler (mips, wrapping round), the BRDF table. */
  private envPipelines = new Map<string, Pipeline>();
  /** G15d.2: the bloom passes' pipelines, by entry point (the device's: made again after a loss). */
  private bloomPipelines = new Map<string, Pipeline>();
  private envSampler!: object;
  private brdfLut!: Texture;
  /** The colour maps' ramp sampler (G6: linear, clamped). */
  private rampSampler!: object;
  private textures = new Set<ImageTexture>();
  /** The one identity instance plain meshes draw with. */
  private identityInstance!: Buffer;
  private objectBuffer!: Buffer;
  private objectGroup!: BindGroup;
  private objectCapacity = 0;
  private objectData = new Float32Array(0);
  // (Their views made once with them: a frame reuses them.)
  /** G15d.2: the bloom chain of the targets' size (its levels, each pass's bind group and parameters, the output's group
   *  reading it), made when bloom is first on. */
  private bloomChain: ViewerBloomChain | null = null;
  /** (The bloom's threshold and knee this frame, written into each pass's parameters.) */
  private bloomKnee = new Float32Array(2);
  private focusPass: ViewerFocusPass | null = null;
  private focusPipeline: Pipeline | null = null;
  private focusParams = new Float32Array(20);
  private black!: Texture;
  private targets: ViewerTargets | null = null;
  private outputBuffer!: Buffer;
  private pickTargets: ViewerPickTargets | null = null;
  private meshes: Mesh[] = [];
  /** Membership and accepted instance changes invalidate pending GPU pick readbacks. */
  private pickSceneRevision = 0;
  private raster: RasterCapture | null = null;
  private rasterGeneration = 0;
  private rasterRevision = 0;
  /** The dirty meshes' slots of a frame (writeUniforms), kept from frame to frame. */
  private dirtySlots = new Int32Array(64);
  private freeSlots: number[] = [];
  private nextSlot = 0;
  private nextId = 1;
  private geometries = new Set<Geometry>();
  private scheduled = 0;
  private waiters: { resolve: () => void; reject: (error: unknown) => void }[] = [];
  private disposed = false;
  private contextConfigured = false;
  /** The device, for compute passes beside the drawing (G25, experimental): null before it is ready or once disposed. */
  get computeDevice(): object | null { return this.ready ? this.device ?? null : null; }
  private recovering: Promise<void> | null = null;
  private recoveryFailure: (ViewerError & { cause: unknown }) | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private canvasContextLost = false;
  private onCanvasContextLost: ((event: Event) => void) | null = null;
  private onCanvasContextRestored: (() => void) | null = null;
  private background: Background;
  private pixelRatio: number;

  private constructor(readonly canvas: HTMLCanvasElement, private readonly options: ViewerOptions) {
    this.camera = new Camera(options.camera);
    this.lights = options.lights ?? defaultLights();
    validateSpotShadowLights(this.lights);
    validatePointShadowLights(this.lights);
    this.environment = options.environment ?? {};
    if (options.renderStyle !== undefined) {
      this.environment = { ...this.environment, renderStyle: renderStyleOf(options.renderStyle) };
    }
    if (options.grid) this.grid = options.grid === true ? { visible: true } : { visible: true, ...options.grid };
    this.background = backgroundOf(options.background);
    this._surfaceAnalysis = surfaceAnalysisOf(options.surfaceAnalysis);
    this.pixelRatio = pixelRatioOf(options.pixelRatio ?? Math.min(2, (globalThis as { devicePixelRatio?: number }).devicePixelRatio ?? 1));
    if (options.labelFont) this.atlas = new GlyphAtlas(options.labelFont);
    if (options.onDeviceLost) this.onDeviceLost = options.onDeviceLost;
    if (options.onRecover) this.onRecover = options.onRecover;
    if (options.onRecoverError) this.onRecoverError = options.onRecoverError;
  }

  /** Open a viewer on a canvas. Throws a ViewerError when WebGPU or a device is not available. */
  static async create(canvas: HTMLCanvasElement, options: ViewerOptions = {}): Promise<Viewer> {
    const v = new Viewer(canvas, options);
    try {
      await v.start();
      if (options.controls !== false) {
        const opts = typeof options.controls === 'object' ? options.controls : {};
        (v as { controls: OrbitControls | null }).controls = new OrbitControls(canvas, () => v.camera, () => v.requestRender(), { pointAt: (x, y) => v.pointAt(x, y), ...opts });
      }
      if (options.autoResize !== false && typeof ResizeObserver !== 'undefined') {
        const observer = new ResizeObserver(() => v.resize());
        v.resizeObserver = observer;
        observer.observe(canvas);
      }
      if (options.autoResize !== false) v.resize();
      v.watchCanvasContextLoss();
      return v;
    } catch (error) {
      try { v.dispose(); } catch { /* Keep the original initialization error. */ }
      throw error;
    }
  }

  /** Release every GPU resource allocated during start() without throwing (safe for partial initialization). */
  private releaseStartResources(pendingWhite?: Texture | null): void {
    const release = (resource: { destroy(): void } | null | undefined): void => {
      if (!resource) return;
      try { resource.destroy(); } catch { /* Keep the initial error. */ }
    };
    release(this.outputBuffer); this.outputBuffer = undefined!;
    release(this.frameBuffer); this.frameBuffer = undefined!;
    release(this.objectBuffer); this.objectBuffer = undefined!;
    this.objectCapacity = 0;
    for (const buffer of this.shadowFrameBuffers) release(buffer);
    this.shadowFrameBuffers = []; this.shadowFrameGroups = []; this.shadowCapGroups = [];
    release(this.zeroParams); this.zeroParams = undefined!;
    release(this.identityInstance); this.identityInstance = undefined!;
    if (pendingWhite && pendingWhite !== this.white?.texture) release(pendingWhite);
    release(this.white?.texture); this.white = undefined!;
    release(this.black); this.black = undefined!;
    release(this.emptyShadow); this.emptyShadow = undefined!;
    release(this.emptyFront); this.emptyFront = undefined!;
    release(this.emptyFrontSamples); this.emptyFrontSamples = undefined!;
    release(this.brdfLut); this.brdfLut = undefined!;
    this.pipelines.clear(); this.mipPipelines.clear(); this.envPipelines.clear(); this.bloomPipelines.clear();
    this.focusPipeline = null;
    this.releaseBloom(); this.releaseFocus();
  }

  private async start(): Promise<void> {
    const gpu = gpuOf();
    if (!gpu) throw new ViewerError('WEBGPU_UNAVAILABLE', 'WebGPU is not available in this browser');
    const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    this.alive();
    if (!adapter) throw new ViewerError('NO_ADAPTER', 'No WebGPU adapter');
    const device = await adapter.requestDevice();
    let context: CanvasContext | null = null, configured = false, whiteTexture: Texture | null = null;
    try {
      this.alive();
      context = this.canvas.getContext('webgpu') as unknown as CanvasContext | null;
      if (!context) throw new ViewerError('NO_CONTEXT', 'The canvas has no WebGPU context (is it used by another context?)');
      this.device = device; this.context = context; this.format = gpu.getPreferredCanvasFormat();
      device.onuncapturederror = e => this.report(e.error.message);
      context.configure({ device, format: this.format, alphaMode: this.background ? 'opaque' : 'premultiplied', usage: TextureUsage.RENDER_ATTACHMENT | TextureUsage.COPY_SRC });
      configured = true; this.contextConfigured = true;
      await this.createPipelines();
      this.alive();
      this.outputBuffer = device.createBuffer({ size: OUTPUT_BYTES, usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST, label: 'viewer output' });
      this.frameBuffer = device.createBuffer({ size: FRAME_BYTES, usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST, label: 'viewer frame' });
      this.shadowFrameBuffers = [];
      for (let i = 0; i < MAX_SHADOWS; i++) {
        this.shadowFrameBuffers.push(device.createBuffer({ size: FRAME_BYTES, usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST, label: `viewer shadow frame ${i}` }));
      }
      this.shadowSampler = (device as unknown as { createSampler(d: object): object }).createSampler({ compare: 'less', magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
      this.mipSampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear' });
      this.rampSampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
      this.atlasSampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
      this.mipPipelines.clear();
      this.envPipelines.clear(); this.bloomPipelines.clear(); this.focusPipeline = null; this.releaseFocus();
      this.envSampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'clamp-to-edge' });
      whiteTexture = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: TextureUsage.TEXTURE_BINDING | TextureUsage.COPY_DST, label: 'viewer white' });
      device.queue.writeTexture({ texture: whiteTexture }, new Uint8Array([255, 255, 255, 255]), { bytesPerRow: 4 }, [1, 1]);
      this.black = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: TextureUsage.TEXTURE_BINDING | TextureUsage.COPY_DST, label: 'viewer black' });
      device.queue.writeTexture({ texture: this.black }, new Uint8Array([0, 0, 0, 0]), { bytesPerRow: 4 }, [1, 1]);
      this.bloomChain = null;
      this.zeroParams = device.createBuffer({ size: 64, usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST, label: 'viewer no params' });
      this.white = { texture: whiteTexture, group: device.createBindGroup({ layout: this.materialLayout, entries: this.materialEntries(whiteTexture, this.mipSampler, this.zeroParams, undefined, whiteTexture) }) };
      whiteTexture = null;
      this.identityInstance = device.createBuffer({ size: INSTANCE_STRIDE, usage: BufferUsage.VERTEX | BufferUsage.COPY_DST, label: 'viewer identity instance' });
      device.queue.writeBuffer(this.identityInstance, 0, new Uint8Array(packInstances({ transforms: identity() }).data));
      this.emptyShadow = device.createTexture({ size: [1, 1], format: 'depth32float', usage: TextureUsage.TEXTURE_BINDING | TextureUsage.RENDER_ATTACHMENT, label: 'viewer no shadow' });
      this.emptyFront = device.createTexture({ size: [1, 1], format: 'rg32float', usage: TextureUsage.TEXTURE_BINDING | TextureUsage.COPY_DST, label: 'viewer no caps probe' });
      this.emptyFrontSamples = device.createTexture({ size: [1, 1], format: CAP_SAMPLES_FORMAT, sampleCount: SAMPLES, usage: TextureUsage.TEXTURE_BINDING | TextureUsage.RENDER_ATTACHMENT, label: 'viewer no caps samples' });
      this.brdfLut = device.createTexture({ size: [BRDF_LUT_SIZE, BRDF_LUT_SIZE], format: 'rg16float', usage: TextureUsage.TEXTURE_BINDING | TextureUsage.RENDER_ATTACHMENT, label: 'viewer BRDF table' });
      this.envPass('fsLut', this.white.texture, this.brdfLut, 0, 'rg16float', [0, 0, 1, 0]);
      this.shadowMap = null; this.shadowLayers = 0; this.shadowMask = 0; this.lightProbe = null;
      this.shadowFrameGroups = []; this.shadowCapGroups = [];
      for (const cache of this.shadowCache) cache.length = -1;
      // (The targets were the lost device's: made again, and bound, when next drawn.)
      this.targets = null; this.pickTargets = null; this.oit = null; this.refraction = null; this.atlasGpu = null; this.zeroUV = null; this.zeroUVBuffers = [];
      this.bindFrames();
      this.objectCapacity = 0; this.growObjects(Math.max(64, this.nextSlot));
      for (const m of this.meshes) m.dirty = true;
      device.lost.then(info => { if (!this.disposed && this.device === device) this.lose(info.message, info.reason); });
    } catch (error) {
      // dispose() may already have released a device published before an asynchronous pipeline wait.
      if (!this.disposed || this.device !== device) {
        try { device.onuncapturederror = null; } catch { /* Keep the initial error. */ }
        if (this.device === device) this.releaseStartResources(whiteTexture);
        else try { whiteTexture?.destroy(); } catch { /* Keep the initial error. */ }
        if (configured) {
          if (this.context === context) this.contextConfigured = false;
          try { context?.unconfigure(); } catch { /* Keep the initial error. */ }
        }
        try { device.destroy(); } catch { /* Keep the initial error. */ }
        if (this.device === device) {
          this.device = undefined!;
          this.context = undefined!;
        }
      }
      throw error;
    }
  }

  /** The frame bind groups: the scene's samples the shadow map; the shadow pass's must not. */
  private bindFrames(): void {
    const layout = this.pipelines.get('lit')!.getBindGroupLayout(0);
    // The environment map (uploaded with its mips as any map), or the white texel.
    const env = this.environment.map instanceof ImageTexture && !this.environment.map.disposed ? this.environment.map : null;
    if (env) this.mapGroup(env);
    this.boundEnv = env;
    // (G15b: its reflections prefiltered by roughness and its diffuse light, made once per map; the BRDF table always.)
    const lighting = env?.gpu ? this.envLighting(env) : null;
    const envView = lighting ? lighting.specular.createView() : this.white.texture.createView(), envSampler = lighting ? this.envSampler : this.mipSampler;
    const irradianceView = lighting ? lighting.irradiance.createView() : this.white.texture.createView(), lutView = this.brdfLut.createView();
    // (The caps' prepass target where the targets exist; the scene's group must not hold it while the prepass draws into it.)
    const front = this.targets?.capFront ?? this.emptyFront;
    const group = (buffer: Buffer, map: Texture, depth: Texture, samples = this.emptyFrontSamples) => this.device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer } }, { binding: 1, resource: map.createView({ dimension: '2d-array' }) }, { binding: 2, resource: this.shadowSampler }, { binding: 3, resource: envView }, { binding: 4, resource: envSampler }, { binding: 5, resource: depth.createView() }, { binding: 6, resource: samples.createView() }, { binding: 7, resource: irradianceView }, { binding: 8, resource: lutView }] });
    this.frameGroup = group(this.frameBuffer, this.shadowMap ?? this.emptyShadow, front, this.targets?.capFrontSamples ?? this.emptyFrontSamples);
    this.frameGroupBare = group(this.frameBuffer, this.shadowMap ?? this.emptyShadow, this.emptyFront);
    this.shadowFrameGroups = this.shadowFrameBuffers.map(buffer => group(buffer, this.emptyShadow, this.emptyFront));
    this.shadowCapGroups = this.shadowFrameBuffers.map(buffer => this.lightProbe ? group(buffer, this.emptyShadow, this.lightProbe) : null);
  }

  private async createPipelines(): Promise<void> {
    const bundle = await createViewerPipelines(this.device, this.format, this.options.antialias !== false);
    this.pipelines = bundle.pipelines;
    this.materialLayout = bundle.materialLayout;
    this.surfaceLayout = bundle.surfaceLayout;
    this.refractLayout = bundle.refractLayout;
    this.atlasLayout = bundle.atlasLayout;
    this.surfaceDescriptor = bundle.surfaceDescriptor;
  }

  private growObjects(slots: number): void {
    if (slots <= this.objectCapacity) return;
    const cap = Math.max(slots, this.objectCapacity * 2);
    this.objectBuffer?.destroy();
    this.objectBuffer = this.device.createBuffer({ size: cap * OBJECT_STRIDE, usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST, label: 'viewer objects' });
    this.objectGroup = this.device.createBindGroup({ layout: this.pipelines.get('lit')!.getBindGroupLayout(1), entries: [{ binding: 0, resource: { buffer: this.objectBuffer, size: OBJECT_BYTES } }] });
    const data = new Float32Array((cap * OBJECT_STRIDE) / 4);
    data.set(this.objectData.subarray(0, Math.min(this.objectData.length, data.length)));
    this.objectData = data; this.objectCapacity = cap;
    for (const m of this.meshes) m.dirty = true;
  }

  // ---- Scene -------------------------------------------------------------------------------------

  /** Upload geometry once; any number of meshes can draw it. */
  createGeometry(input: GeometryInput): Geometry {
    this.alive();
    const g = new Geometry(prepareGeometry(input), this);
    this.geometries.add(g);
    return g;
  }

  /** Add a mesh drawing a geometry (or geometry input) with a material and transform. */
  add(geometry: Geometry | GeometryInput, options: AddMeshOptions = {}): Mesh {
    this.alive();
    const g = geometry instanceof Geometry ? geometry : this.createGeometry(geometry);
    const m = new Mesh(g, this, this.nextId++, options);
    m.slot = this.freeSlots.pop() ?? this.nextSlot++;
    this.growObjects(this.nextSlot);
    this.meshes.push(m);
    this.pickSceneRevision++;
    this.scene = null;
    this.requestRender();
    return m;
  }

  /** @internal Rebuild scene trees after movement; instanceMesh signals an accepted instance replacement. */
  sceneMoved(instanceMesh?: Mesh): void {
    this.scene = null;
    if (instanceMesh && instanceMesh.slot >= 0) this.pickSceneRevision++;
  }
  /**
   * @internal Picks through the scene trees and large point meshes' hierarchies (G9, default); false: every mesh walked
   * in order, as before — the same answers (the test compares them), for tests.
   */
  accelerate = true;
  /** The scene trees (G9): the triangle meshes' world boxes (one an instance) for rays; the line and point meshes' for the pointer. */
  private scene: { rays: SceneTree; rayMesh: Mesh[]; rayInstance: Int32Array; marks: SceneTree; markMesh: Mesh[] } | null = null;
  private sceneTrees(): NonNullable<Viewer['scene']> {
    if (this.scene) return this.scene;
    const rayMesh: Mesh[] = [], rayInstance: number[] = [], rayBoxes: number[] = [], markMesh: Mesh[] = [], markBoxes: number[] = [];
    for (const m of this.meshes) {
      const b = m.geometry.data.bounds;
      if (!b) continue;
      if (m.geometry.topology === 'triangles') {
        for (let i = 0; i < m.instanceCount; i++) {
          const w = transformBox(this.instanceTransform(m, m.instances ? i : null), b);
          rayMesh.push(m); rayInstance.push(m.instances ? i : -1); rayBoxes.push(...w.min, ...w.max);
        }
      } else { const w = transformBox(m.transform, b); markMesh.push(m); markBoxes.push(...w.min, ...w.max); }
    }
    this.scene = { rays: sceneTree(Float64Array.from(rayBoxes), rayMesh.length), rayMesh, rayInstance: Int32Array.from(rayInstance), marks: sceneTree(Float64Array.from(markBoxes), markMesh.length), markMesh };
    return this.scene;
  }
  /**
   * The triangle leaves a world ray may hit before tmax, the earliest first (ties by leaf order): indices into the ray tree,
   * and for each the least parameter a hit on it can have — where the ray enters its box.
   */
  private rayLeaves(origin: Vec3, direction: Vec3, tmax: number): { leaves: number[]; ts: number[]; order: number[] } {
    // (Caps are not the leaves' — capHit finds them, G19 — so a leaf's least parameter is where the ray enters its box.)
    const S = this.sceneTrees(), n = sceneRay(S.rays, origin, direction, tmax, candLeaves, candTs), kept = n;
    candLeaves.length = kept; candTs.length = kept;
    candOrder.length = kept; for (let i = 0; i < kept; i++) candOrder[i] = i;
    candOrder.sort(byEntry);
    return { leaves: candLeaves, ts: candTs, order: candOrder };
  }

  /**
   * Each mesh's cost in the last frame drawn while `costs` was on (O10): the records are kept between frames — made when a
   * mesh is first drawn counting, dropped with it — and zeroed as each counted frame begins (a mesh not drawn: zeros).
   */
  meshCosts(): ReadonlyMap<Mesh, MeshCost> { return this.costRecords; }
  /** Snapshot of active GPU allocations, pipeline cache counts, and device recovery state. */
  resourceStats(): ViewerResourceStats {
    return computeViewerResourceStats({
      ready: this.ready,
      recovering: this.recovering !== null,
      disposed: this.disposed,
      deviceLosses: this.stats.deviceLosses,
      geometries: this.geometries,
      textures: this.textures,
      meshes: this.meshes,
      renderTargetCount: this.renderTargets.size,
      pathTraceCount: this.pathTraces.size,
      objectBuffer: this.objectBuffer,
      targets: this.targets,
      pickTargets: this.pickTargets,
      shadowMap: this.shadowMap,
      shadowLayers: this.shadowLayers,
      pipelines: {
        surface: this.pipelines.size,
        mip: this.mipPipelines.size,
        env: this.envPipelines.size,
        bloom: this.bloomPipelines.size,
        focus: this.focusPipeline ? 1 : 0,
        customShaders: this.shaders.size,
      },
    });
  }
  /** One draw of a mesh counted (O10). */
  private tally(m: Mesh, pass: FramePass, triangles: number, lines: number, points: number): void {
    let c = m.cost;
    if (!c) { c = m.cost = newCost(); this.costRecords.set(m, c); }
    c.draws++; c.triangles += triangles; c.lines += lines; c.points += points; c.passes[pass]++;
  }

  remove(mesh: Mesh): void {
    const i = this.meshes.indexOf(mesh);
    if (i < 0) return;
    this.meshes.splice(i, 1);
    this.pickSceneRevision++;
    this.scene = null;
    this.freeSlots.push(mesh.slot);
    mesh.slot = -1;
    if (mesh.cost) { this.costRecords.delete(mesh); mesh.cost = null; }
    // Its own GPU buffers go with it (made again should it be drawn again).
    if (mesh.instances?.buffer) { mesh.instances.buffer.destroy(); mesh.instances.buffer = null; mesh.instances.device = null; }
    mesh.materialState?.params.destroy(); mesh.materialState?.pbrParams.destroy(); mesh.materialState = null;
    mesh.mapState?.params.destroy(); mesh.mapState?.texture.destroy(); mesh.mapState = null;
    this.requestRender();
  }

  /** @internal Release a disposed resource from this Viewer's registry. */
  forget(resource: Geometry | ImageTexture): void {
    if (resource instanceof ImageTexture) this.textures.delete(resource);
    else this.geometries.delete(resource);
  }

  /** Remove every mesh and release every geometry. */
  clear(): void {
    if (this.meshes.length) this.pickSceneRevision++;
    for (const m of this.meshes) {
      m.slot = -1;
      m.cost = null;
      if (m.instances?.buffer) { m.instances.buffer.destroy(); m.instances.buffer = null; m.instances.device = null; }
      m.materialState?.params.destroy(); m.materialState?.pbrParams.destroy(); m.materialState = null;
      m.mapState?.params.destroy(); m.mapState?.texture.destroy(); m.mapState = null;
    }
    this.costRecords.clear();
    this.meshes = []; this.freeSlots = []; this.nextSlot = 0; this.scene = null;
    for (const g of this.geometries) g.release();
    this.geometries.clear();
    this.requestRender();
  }

  get meshList(): readonly Mesh[] { return this.meshes; }

  /**
   * The box the camera's depth range must hold (G19): the scene's, and under clip planes every capped mesh's whole box —
   * its probe and caps are drawn from its faces cut away too (a box section inside a solid: the solid's far faces).
   */
  private depthBounds(): Box3 | null {
    const b = this.sceneBounds();
    if (!this.clip) return b;
    let out: Box3 | null = b ? { min: [b.min[0], b.min[1], b.min[2]], max: [b.max[0], b.max[1], b.max[2]] } : null;
    for (const m of this.meshes) {
      if (!m.visible || !m.bounded || m.geometry.disposed || !this.capped(m) || !m.bounds) continue;
      if (!out) out = { min: [m.bounds.min[0], m.bounds.min[1], m.bounds.min[2]], max: [m.bounds.max[0], m.bounds.max[1], m.bounds.max[2]] }; else growBox(out, m.bounds);
    }
    return out;
  }
  /** The box around every visible mesh (a clipped mesh's box cut by an axis-aligned clip plane, as a clipped copy's would be). */
  sceneBounds(): Box3 | null {
    if (this.frameBox) return this.frameBox.box;
    // (Grown in one box, G13: no box a mesh.)
    let b: Box3 | null = null;
    for (const m of this.meshes) {
      if (!m.visible || !m.bounded || m.geometry.disposed) continue;
      const x = this.clip && m.clipped ? clipBox(m.bounds, this.clip) : m.bounds;
      if (!x) continue;
      if (!b) b = { min: [x.min[0], x.min[1], x.min[2]], max: [x.max[0], x.max[1], x.max[2]] }; else growBox(b, x);
    }
    return b;
  }

  /** Frame a box (default: the scene) in the view. */
  fit(box: Box3 | null = this.sceneBounds()): void {
    if (box) this.camera.fit(box, this.aspect);
    this.requestRender();
  }

  /** A new background; switching to or from 'transparent' takes effect after the next device setup. */
  setBackground(background: BackgroundInput): void { this.background = backgroundOf(background); this.requestRender(); }

  /** A texture from an image, canvas, bitmap or RGBA bytes, for Material.map. */
  createTexture(source: TextureSource, options: TextureOptions = {}): ImageTexture {
    this.alive();
    if (!(source.width > 0 && source.height > 0)) throw new ViewerError('TEXTURE_INVALID', 'A texture needs a width and height');
    if ('data' in source && source.data.length !== source.width * source.height * 4) throw new ViewerError('TEXTURE_INVALID', 'Texture data must hold width × height RGBA bytes');
    const t = new ImageTexture(source, { srgb: options.srgb ?? true, mipmaps: options.mipmaps ?? true, wrap: options.wrap ?? 'repeat', filter: options.filter ?? 'linear' }, this);
    this.textures.add(t);
    return t;
  }

  /** Every surface group has data-map defaults, including the white, custom-shader and scalar-ramp groups. */
  private materialEntries(texture: Texture, sampler: object, params: Buffer, pbr?: { maps: readonly (ImageTexture | null)[]; params: Buffer }, white = this.white?.texture ?? texture, baseView?: View): object[] {
    return [
      { binding: 0, resource: baseView ?? texture.createView() }, { binding: 1, resource: sampler }, { binding: 2, resource: { buffer: params } },
      ...[0, 1, 2].flatMap(i => {
        const gpu = pbr?.maps[i]?.gpu;
        return [{ binding: 3 + i * 2, resource: (gpu?.texture ?? white).createView() }, { binding: 4 + i * 2, resource: gpu?.sampler ?? this.mipSampler }];
      }),
      { binding: 9, resource: { buffer: pbr?.params ?? this.zeroParams } },
    ];
  }

  /** The material bind group of a colour map: uploaded (with its mips) on first use and after a device loss. */
  private readonly targetGroups = new WeakMap<RenderTargetTexture, BindGroup>();
  private mapGroup(map: ImageTexture | RenderTargetTexture | null): BindGroup {
    if (map instanceof RenderTargetTexture) {
      const sample = map.sampleFor(this);
      let group = this.targetGroups.get(map);
      if (!group) {
        group = this.device.createBindGroup({ layout: this.materialLayout, entries: this.materialEntries(sample.texture, sample.sampler, this.zeroParams, undefined, this.white.texture, sample.view) });
        this.targetGroups.set(map, group);
      }
      return group;
    }
    if (!map || map.disposed) return this.white.group;
    if (map.gpu && map.gpu.device === this.device) return map.gpu.group;
    const o = map.options, src = map.source, w = src.width, h = src.height, format = o.srgb ? 'rgba8unorm-srgb' : 'rgba8unorm';
    const levels = o.mipmaps ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1;
    const texture = this.device.createTexture({ size: [w, h], format, mipLevelCount: levels, usage: TextureUsage.TEXTURE_BINDING | TextureUsage.COPY_DST | TextureUsage.RENDER_ATTACHMENT, label: 'viewer map' });
    try {
      if ('data' in src) this.device.queue.writeTexture({ texture }, src.data, { bytesPerRow: w * 4 }, [w, h]);
      else this.device.queue.copyExternalImageToTexture({ source: src }, { texture }, [w, h]);
      if (levels > 1) this.generateMips(texture, format, levels);
      const sampler = this.device.createSampler({
        addressModeU: o.wrap === 'repeat' ? 'repeat' : 'clamp-to-edge', addressModeV: o.wrap === 'repeat' ? 'repeat' : 'clamp-to-edge',
        magFilter: o.filter, minFilter: o.filter, mipmapFilter: o.filter, ...(o.filter === 'linear' && o.mipmaps ? { maxAnisotropy: 8 } : {}),
      });
      const group = this.device.createBindGroup({ layout: this.materialLayout, entries: this.materialEntries(texture, sampler, this.zeroParams) });
      map.gpu = { texture, group, device: this.device, sampler };
      return group;
    } catch (error) {
      texture.destroy();
      throw error;
    }
  }

  /** A mesh's material group, with independently sampled linear data maps and custom shader parameters. */
  private materialGroup(m: Mesh): BindGroup {
    const mat = m.material, normal = mat.normalMap && !mat.normalMap.disposed ? mat.normalMap : null;
    const roughness = mat.roughnessMap && !mat.roughnessMap.disposed ? mat.roughnessMap : null, metallic = mat.metallicMap && !mat.metallicMap.disposed ? mat.metallicMap : null;
    if (!mat.shader && !normal && !roughness && !metallic) {
      m.materialState?.params.destroy(); m.materialState?.pbrParams.destroy(); m.materialState = null;
      return this.mapGroup(mat.map ?? null);
    }
    const map = mat.map instanceof ImageTexture && mat.map.disposed ? null : mat.map ?? null, data = m.shaderParams(), st = m.materialState;
    const scale = mat.normalScale ?? [1, 1], x = Math.fround(scale[0]), y = Math.fround(scale[1]);
    if (st && st.device === this.device && st.map === map && st.maps[0] === normal && st.maps[1] === roughness && st.maps[2] === metallic) {
      if (st.data !== data) { this.device.queue.writeBuffer(st.params, 0, data); st.data = data; }
      if (st.pbrData[0] !== x || st.pbrData[1] !== y) {
        st.pbrData[0] = x; st.pbrData[1] = y;
        this.device.queue.writeBuffer(st.pbrParams, 0, st.pbrData);
      }
      return st.group;
    }
    st?.params.destroy(); st?.pbrParams.destroy();
    this.mapGroup(map);
    const maps = [normal, roughness, metallic];
    for (const image of maps) if (image) this.mapGroup(image);
    const params = this.device.createBuffer({ size: 64, usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST, label: 'viewer shader params' });
    this.device.queue.writeBuffer(params, 0, data);
    const pbrData = new Float32Array([x, y, 0, 0]);
    new Uint32Array(pbrData.buffer)[2] = (normal ? 1 : 0) | (roughness ? 2 : 0) | (metallic ? 4 : 0);
    const pbrParams = this.device.createBuffer({ size: 16, usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST, label: 'viewer material maps' });
    this.device.queue.writeBuffer(pbrParams, 0, pbrData);
    const targetSample = map instanceof RenderTargetTexture ? map.sampleFor(this) : null;
    const imageGpu = map instanceof ImageTexture ? map.gpu : null;
    const sampler = targetSample?.sampler ?? imageGpu?.sampler ?? this.mipSampler;
    const group = this.device.createBindGroup({ layout: this.materialLayout, entries: this.materialEntries(targetSample?.texture ?? imageGpu?.texture ?? this.white.texture, sampler, params, { maps, params: pbrParams }, this.white.texture, targetSample?.view) });
    m.materialState = { device: this.device, map, params, group, data, maps, pbrParams, pbrData };
    return group;
  }

  /** A shader material's pipeline for a variant: its module compiled on first use (errors reported, not thrown). */
  private shaderPipeline(shader: ShaderMaterial, variant: string): PipelineKey {
    let code = this.shaderCode.get(shader);
    if (code === undefined) { code = surfaceWGSL(shader); this.shaderCode.set(shader, code); }
    let entry = this.shaders.get(code);
    if (!entry) { entry = { id: this.shaders.size + 1, module: null, device: null }; this.shaders.set(code, entry); }
    const key = `shader${entry.id}:${variant}`;
    if (entry.device !== this.device || !entry.module) {
      entry.module = this.device.createShaderModule({ code, label: `viewer shader material ${entry.id}` });
      entry.device = this.device;
      (entry.module as { getCompilationInfo(): Promise<{ messages: readonly { type: string; message: string; lineNum: number }[] }> }).getCompilationInfo().then(info => {
        const errors = info.messages.filter(x => x.type === 'error');
        if (errors.length) this.report(`Shader material ${entry!.id}: ${errors.map(e => `${e.lineNum}: ${e.message}`).join('; ')}`);
      }, () => undefined);
      for (const k of [...this.pipelines.keys()]) if (k.startsWith(`shader${entry.id}:`)) this.pipelines.delete(k);
    }
    if (!this.pipelines.has(key)) {
      const decal = variant.endsWith('D'), v = decal ? variant.slice(0, -1) : variant;
      const lit = !v.startsWith('unlit'), two = v.includes('2'), t = v.endsWith('O') ? 'oit' as const : v.endsWith('T');
      this.pipelines.set(key, (this.device as unknown as { createRenderPipeline(d: object): Pipeline }).createRenderPipeline({ label: `viewer ${key}`, layout: this.surfaceLayout, ...this.surfaceDescriptor(entry.module, lit, two, t, decal) }));
    }
    return key;
  }

  /**
   * G15b: an environment map's lighting — its reflections prefiltered by GGX, a mip level each from roughness 0 to 1
   * (ENV_LEVELS, from at most 1024 across), and its diffuse light (IRRADIANCE_SIZE) — made on first use and kept with it.
   */
  private envLighting(map: ImageTexture): { specular: Texture; irradiance: Texture } {
    return ensureEnvLighting(this.device, this.envPipelines, this.envSampler, map);
  }
  /** One environment pass: an entry point of envWGSL from a source into a target's level, with its four parameters. */
  private envPass(entry: string, source: Texture, target: Texture, level: number, format: string, params: readonly number[]): void {
    runEnvPass(this.device, this.envPipelines, this.envSampler, entry, source, target, level, format, params);
  }

  /** Fill a texture's mip levels, each a filtered half of the one above. */
  private generateMips(texture: Texture, format: string, levels: number): void {
    generateTextureMips(this.device, this.mipPipelines, this.mipSampler, texture, format, levels);
  }

  // ---- Size and frames ----------------------------------------------------------------------------

  get aspect(): number { return this.canvas.width / Math.max(1, this.canvas.height); }

  /** Match the canvas backing store to its CSS size times the pixel ratio. */
  resize(pixelRatio = this.pixelRatio): void {
    pixelRatio = pixelRatioOf(pixelRatio);
    const ratio = pixelRatio !== this.pixelRatio;
    if (ratio) for (const m of this.meshes) m.dirty = true;
    this.pixelRatio = pixelRatio;
    const max = this.device?.limits.maxTextureDimension2D ?? 8192;
    const w = Math.max(1, Math.min(max, Math.round((this.canvas.clientWidth || this.canvas.width) * pixelRatio)));
    const h = Math.max(1, Math.min(max, Math.round((this.canvas.clientHeight || this.canvas.height) * pixelRatio)));
    const sized = this.canvas.width !== w || this.canvas.height !== h;
    if (sized) { this.canvas.width = w; this.canvas.height = h; }
    // (Unchanged, nothing to draw again: a caller that resizes before each render() draws once.)
    if (sized || ratio) this.requestRender();
  }

  /** Set the canvas backing size in device pixels (with autoResize false; capped at the device's texture size). */
  setSize(width: number, height: number): void {
    const max = this.device?.limits.maxTextureDimension2D ?? 8192;
    if (!(width >= 1 && height >= 1)) throw new ViewerError('SIZE_INVALID', 'A backing size is at least 1 × 1');
    const w = Math.min(max, Math.round(width)), h = Math.min(max, Math.round(height));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    this.requestRender();
  }

  /** Whether the viewer can draw: false while disposed, recovering, context-lost, or after recovery fails. */
  get ready(): boolean { return !this.disposed && !this.recovering && !this.recoveryFailure && !this.canvasContextLost; }

  /** The frame callback, made once (not a closure a request; PERF3 C17). */
  private readonly scheduledRun = (): void => { this.scheduled = 0; this.renderCanvas(true); };
  /** Draw on the next animation frame (several requests make one frame). */
  requestRender(): void {
    this.rasterRevision = (this.rasterRevision ?? 0) + 1;
    if (this.disposed || this.recoveryFailure) return;
    if (this.options.onRequestRender) { this.options.onRequestRender(); return; }
    if (this.scheduled) return;
    const raf = (globalThis as { requestAnimationFrame?: (f: () => void) => number }).requestAnimationFrame;
    this.scheduled = raf ? raf(this.scheduledRun) : (setTimeout(this.scheduledRun, 0) as unknown as number);
  }

  private cancelScheduled(): void {
    if (!this.scheduled) return;
    const cancel = (globalThis as { cancelAnimationFrame?: (h: number) => void }).cancelAnimationFrame;
    if ((globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame && cancel) cancel(this.scheduled); else clearTimeout(this.scheduled);
    this.scheduled = 0;
  }

  /** Resolves once the next frame has been drawn and the GPU has finished it.
   * Rejects once device recovery has failed, or if a render target map is no longer valid. */
  frame(): Promise<void> {
    if (this.disposed) return Promise.reject(new ViewerError('DISPOSED', 'The viewer has been disposed'));
    if (this.recoveryFailure) return Promise.reject(this.recoveryFailure);
    return new Promise((resolve, reject) => { this.waiters.push({ resolve, reject }); this.requestRender(); });
  }

  /** Make an independent output. Explicit dimensions are independent of later canvas resizing. */
  createRenderTarget(options?: RenderTargetOptions): RenderTarget {
    this.requireDevice();
    if (options !== undefined && (options === null || typeof options !== 'object')) throw new ViewerError('SIZE_INVALID', 'Render target options need width and height');
    const width = options === undefined ? this.canvas.width : options.width, height = options === undefined ? this.canvas.height : options.height, device = this.device;
    const maxDimension = device.limits.maxTextureDimension2D, maxBuffer = device.limits.maxBufferSize;
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width > maxDimension || height > maxDimension) {
      throw new ViewerError('SIZE_INVALID', 'The render target size is invalid or exceeds the device limits');
    }
    const readBytes = Math.ceil(width * 4 / 256) * 256 * height;
    if (!Number.isSafeInteger(readBytes) || readBytes > maxBuffer) {
      throw new ViewerError('SIZE_INVALID', 'The render target size is invalid or exceeds the device limits');
    }
    const target = new ViewerRenderTarget(this, device, this.format, width, height, () => {
      this.alive();
      if (this.recovering || this.device !== device) throw new ViewerError('DEVICE_LOST', 'The render target device was lost');
      if (options === undefined && (this.canvas.width !== width || this.canvas.height !== height)) throw new ViewerError('SIZE_INVALID', 'The render target size differs from the canvas');
    }, released => this.renderTargets.delete(released));
    this.renderTargets.add(target);
    return target;
  }

  private validateTargetMaps(output?: ViewerRenderTarget): void {
    if (this.environment.map instanceof RenderTargetTexture) throw new ViewerError('TEXTURE_INVALID', 'A render target cannot be used as an environment map');
    for (const mesh of this.meshes) {
      // Lines, points and scalar surfaces do not bind the material map. A capped scalar surface
      // still binds it in the cap pass, so validate that case too.
      if (mesh.visible && !mesh.geometry.disposed && mesh.geometry.data.elementCount && mesh.geometry.topology === 'triangles'
        && (!mesh.mapped || !mesh.material.colorWrite || this.capped(mesh)) && mesh.material.map instanceof RenderTargetTexture) mesh.material.map.validateFor(this, output);
    }
  }

  /** Draw the canvas now, or draw a separate target without consuming a scheduled canvas frame. */
  render(target?: RenderTarget): void {
    if (target !== undefined) {
      this.alive();
      if (!(target instanceof ViewerRenderTarget)) throw new ViewerError('TEXTURE_INVALID', 'The render target is not owned by this viewer');
      const output = target.outputFor(this), t0 = performance.now();
      if (!this.renderTargets.has(target)) throw new ViewerError('TEXTURE_INVALID', 'The render target is not owned by this viewer');
      this.validateTargetMaps(target);
      const camera = this.camera, near = camera.near, far = camera.far;
      try { this.draw(null, output); } finally { camera.near = near; camera.far = far; }
      target.rendered(this.background !== null);
      this.stats.cpuTime = performance.now() - t0;
      return;
    }
    this.renderCanvas(false);
  }

  private renderCanvas(scheduled: boolean): void {
    if (this.disposed || this.recovering || this.recoveryFailure) return;
    try { this.validateTargetMaps(); } catch (error) {
      this.cancelScheduled();
      for (const waiter of this.waiters.splice(0)) waiter.reject(error);
      if (!scheduled) throw error;
      this.report(error instanceof ViewerError ? `${error.code}: ${error.message}` : String(error));
      return;
    }
    this.cancelScheduled();
    const t0 = performance.now();
    this.draw(null);
    this.stats.cpuTime = performance.now() - t0;
    const waiters = this.waiters.splice(0);
    if (waiters.length) this.device.queue.onSubmittedWorkDone().then(() => waiters.forEach(w => w.resolve()), () => waiters.forEach(w => w.resolve()));
  }

  private ensureTargets(w = this.canvas.width, h = this.canvas.height): NonNullable<Viewer['targets']> {
    const t = this.targets;
    if (t && t.width === w && t.height === h) return t;
    this.targets = null;
    if (t) destroyTargets(t);
    this.releaseBloom();
    this.releaseFocus();
    if (this.oit && (this.oit.width !== w || this.oit.height !== h)) {
      const o = this.oit;
      this.oit = null;
      destroyOit(o);
    }
    if (this.refraction && (this.refraction.width !== w || this.refraction.height !== h)) {
      const r = this.refraction;
      this.refraction = null;
      destroyRefraction(r);
    }
    const samples = this.options.antialias === false ? 1 : SAMPLES;
    const created: Texture[] = [];
    const track = (tex: Texture): Texture => {
      created.push(tex);
      return tex;
    };
    try {
      const msaa = samples > 1 ? track(this.device.createTexture({ size: [w, h], format: SCENE_FORMAT, sampleCount: samples, usage: TextureUsage.RENDER_ATTACHMENT, label: 'viewer msaa' })) : null;
      const scene = track(this.device.createTexture({ size: [w, h], format: SCENE_FORMAT, usage: TextureUsage.RENDER_ATTACHMENT | TextureUsage.TEXTURE_BINDING | TextureUsage.COPY_SRC, label: 'viewer scene' }));
      const depth = track(this.device.createTexture({ size: [w, h], format: 'depth32float', sampleCount: samples, usage: TextureUsage.RENDER_ATTACHMENT | TextureUsage.TEXTURE_BINDING, label: 'viewer depth' }));
      const mask = track(this.device.createTexture({ size: [w, h], format: 'r32uint', usage: TextureUsage.RENDER_ATTACHMENT | TextureUsage.TEXTURE_BINDING, label: 'viewer outline mask' }));
      const maskDepth = track(this.device.createTexture({ size: [w, h], format: 'depth32float', usage: TextureUsage.RENDER_ATTACHMENT, label: 'viewer outline depth' }));
      const capFront = track(this.device.createTexture({ size: [w, h], format: 'rg32float', usage: TextureUsage.RENDER_ATTACHMENT | TextureUsage.TEXTURE_BINDING, label: 'viewer caps probe' }));
      // The full MSAA probe is allocated only for a capped scene, not for ordinary unsectioned frames.
      const capFrontSamples = null;
      const views = { msaa: msaa ? msaa.createView() : null, scene: scene.createView(), depth: depth.createView(), mask: mask.createView(), maskDepth: maskDepth.createView(), capFront: capFront.createView(), capFrontSamples: null as View | null };
      const output = this.outputGroup(scene, mask, depth, this.black);
      this.targets = { width: w, height: h, msaa, scene, depth, mask, maskDepth, capFront, capFrontSamples, output, views };
      // (The frame bind group holds the new prepass target.)
      this.bindFrames();
      return this.targets;
    } catch (error) {
      this.targets = null;
      for (const tex of created) safeDestroy(tex);
      throw error;
    }
  }

  /** The output pass's bind group: the scene, its block, the outline mask, the depth and the bloom's top level. */
  private outputGroup(scene: Texture, mask: Texture, depth: Texture, bloom: Texture, focus: Texture = this.black): BindGroup {
    return this.device.createBindGroup({ layout: this.pipelines.get('output')!.getBindGroupLayout(0), entries: [{ binding: 0, resource: scene.createView() }, { binding: 1, resource: { buffer: this.outputBuffer } },
      { binding: 2, resource: mask.createView() }, { binding: 3, resource: depth.createView() }, { binding: 4, resource: bloom.createView() }, { binding: 5, resource: this.rampSampler }, { binding: 6, resource: focus.createView() }] });
  }

  private focusEnabled(): boolean {
    return isFocusEnabled(this.environment);
  }

  private releaseFocus(): void {
    const pass = this.focusPass;
    this.focusPass = null;
    if (!pass) return;
    safeDestroy(pass.color);
    safeDestroy(pass.params);
  }

  /** One half-resolution gather from the resolved scene, before the existing tone map, grade and outlines. */
  private drawFocus(enc: ReturnType<Device['createCommandEncoder']>, t: ViewerTargets, bloom: Texture, aspect: number): BindGroup {
    if (this.focusPass && this.focusPass.targets !== t) this.releaseFocus();
    const res = drawFocusPass(
      this.device, this.focusPipeline, this.focusPass, this.focusParams, enc, t, bloom, aspect,
      this.camera, this.environment, this.pixelRatio, this.options.antialias !== false,
      (scene, mask, depth, b, focus) => this.outputGroup(scene, mask, depth, b, focus),
    );
    this.focusPipeline = res.pipeline;
    this.focusPass = res.pass;
    return res.output;
  }

  private ensureBloom(t: ViewerTargets): ViewerBloomChain {
    if (this.bloomChain && this.bloomChain.targets === t) return this.bloomChain;
    this.releaseBloom();
    this.bloomChain = ensureBloomChain(
      this.device, this.bloomPipelines, this.rampSampler, t, null,
      (scene, mask, depth, bloom, focus) => this.outputGroup(scene, mask, depth, bloom, focus),
    );
    return this.bloomChain;
  }
  private releaseBloom(): void {
    const chain = this.bloomChain;
    this.bloomChain = null;
    releaseBloomChain(chain);
  }
  /** G15d.2: the bloom chain drawn from the scene — the prefilter, down the levels, back up adding into each. */
  private drawBloom(enc: { beginRenderPass(d: object): RenderPass }, t: ViewerTargets): BindGroup {
    const b = this.ensureBloom(t);
    return drawBloomChain(this.device, this.bloomPipelines, enc, b, this.environment, this.bloomKnee);
  }

  private ensureCapSamples(t: NonNullable<Viewer['targets']>): void {
    if (this.options.antialias === false || t.capFrontSamples) return;
    const tex = this.device.createTexture({ size: [t.width, t.height], format: CAP_SAMPLES_FORMAT, sampleCount: SAMPLES, usage: TextureUsage.RENDER_ATTACHMENT | TextureUsage.TEXTURE_BINDING, label: 'viewer caps probe samples' });
    try {
      const view = tex.createView();
      t.capFrontSamples = tex;
      t.views.capFrontSamples = view;
      this.bindFrames();
    } catch (error) {
      t.capFrontSamples = null;
      t.views.capFrontSamples = null;
      safeDestroy(tex);
      throw error;
    }
  }

  /**
   * @internal See-through surfaces through the order-independent pass (G11, default); false: sorted far to near and
   * blended over, as before (the test compares them).
   */
  orderIndependent = true;
  /** @internal While the order-independent pass draws: transparent surfaces take their 'O' pipelines. */
  private oitDrawing = false;
  /** G11's targets: the accumulation and revealage (multisampled when the scene is) and their resolved copies, and the composite's bind group. */
  private oit: ViewerOitTargets | null = null;
  private ensureOit(w = this.canvas.width, h = this.canvas.height): NonNullable<Viewer['oit']> {
    const o = this.oit;
    if (o && o.width === w && o.height === h) return o;
    this.oit = null;
    if (o) destroyOit(o);
    const samples = this.options.antialias === false ? 1 : SAMPLES, ms = samples > 1;
    const created: Texture[] = [];
    const tex = (format: string, count: number, label: string): Texture => {
      const texture = this.device.createTexture({ size: [w, h], format, sampleCount: count, usage: TextureUsage.RENDER_ATTACHMENT | (count === 1 ? TextureUsage.TEXTURE_BINDING : 0), label });
      created.push(texture);
      return texture;
    };
    try {
      const accumMs = ms ? tex(OIT_ACCUM, samples, 'viewer oit accum msaa') : null;
      const revealMs = ms ? tex(OIT_REVEAL, samples, 'viewer oit reveal msaa') : null;
      const accum = tex(OIT_ACCUM, 1, 'viewer oit accum');
      const reveal = tex(OIT_REVEAL, 1, 'viewer oit reveal');
      const views = { accumMs: accumMs?.createView() ?? null, revealMs: revealMs?.createView() ?? null, accum: accum.createView(), reveal: reveal.createView() };
      const group = this.device.createBindGroup({ layout: this.pipelines.get('oitComposite')!.getBindGroupLayout(0), entries: [{ binding: 0, resource: views.accum }, { binding: 1, resource: views.reveal }] });
      this.oit = { width: w, height: h, accumMs, revealMs, accum, reveal, group, views };
      return this.oit;
    } catch (error) {
      this.oit = null;
      for (const texture of created) safeDestroy(texture);
      throw error;
    }
  }

  /** Lazy backdrop snapshot, scratch depth, and dynamic uniform buffer for multi-layer RT transmissive refraction (#6095). */
  private refraction: ViewerRefractionTargets | null = null;
  private ensureRefraction(w: number, h: number, minSlots: number, targets: ViewerTargets): ViewerRefractionTargets {
    const r = this.refraction;
    const needed = Math.max(8, minSlots);
    if (r && r.width === w && r.height === h && r.capacity >= needed && r.depthSource === targets.depth) return r;
    this.refraction = null;
    if (r) destroyRefraction(r);
    let capacity = Math.max(8, r?.capacity ?? 8);
    while (capacity < needed) capacity *= 2;
    const samples = this.options.antialias === false ? 1 : SAMPLES;
    let texture: Texture | null = null;
    let depth: Texture | null = null;
    let buffer: Buffer | null = null;
    try {
      texture = this.device.createTexture({
        size: [w, h],
        format: SCENE_FORMAT,
        usage: TextureUsage.COPY_DST | TextureUsage.TEXTURE_BINDING,
        label: 'viewer refraction backdrop',
      });
      const view = texture.createView();
      depth = this.device.createTexture({
        size: [w, h],
        format: 'depth32float',
        sampleCount: samples,
        usage: TextureUsage.RENDER_ATTACHMENT,
        label: 'viewer refraction depth',
      });
      const depthView = depth.createView();
      const depthCopyGroup = this.device.createBindGroup({
        layout: this.pipelines.get('depthCopy')!.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: targets.views.depth }],
      });
      buffer = this.device.createBuffer({
        size: capacity * REFRACT_PARAMS_STRIDE,
        usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST,
        label: 'viewer refraction params',
      });
      const group = this.device.createBindGroup({
        layout: this.refractLayout,
        entries: [
          { binding: 0, resource: view },
          { binding: 1, resource: this.rampSampler },
          { binding: 2, resource: { buffer, size: REFRACT_PARAMS_BYTES } },
        ],
      });
      this.refraction = { width: w, height: h, texture, view, depth, depthView, depthCopyGroup, depthSource: targets.depth, buffer, capacity, data: new Float32Array((capacity * REFRACT_PARAMS_STRIDE) / 4), group };
      return this.refraction;
    } catch (error) {
      this.refraction = null;
      safeDestroy(texture);
      safeDestroy(depth);
      safeDestroy(buffer);
      throw error;
    }
  }

  /** A label geometry laid out against the glyph atlas (again when the atlas changes font, or the device is new). */
  private uploadLabels(g: Geometry): boolean {
    if (g.gpu && g.gpu.device === this.device && g.gpu.labels?.atlas === this.atlasVersion) return true;
    if (g.gpu) { g.gpu.positions.destroy(); g.gpu = null; }
    const { data, count, glyphs } = layoutLabels(g.data.labels ?? [], this.atlas, packLabelColor);
    if (!count) return false;
    const b = this.device.createBuffer({ size: Math.max(16, data.byteLength), usage: BufferUsage.VERTEX | BufferUsage.COPY_DST, label: 'labels' });
    this.device.queue.writeBuffer(b, 0, data);
    g.gpu = { device: this.device, positions: b, normals: null, colors: null, uvs: null, indices: null, labels: { count, atlas: this.atlasVersion, data, glyphs } };
    return true;
  }
  private labelBoundsFrame: { epoch: object; device: Device; atlas: number; width: number; height: number; cssWidth: number; cssHeight: number; ratio: number; camera: number[]; vp: Float32Array; meshes: Map<Mesh, { model: Float32Array; sourceModel: number[]; material: Mesh['material']; upload: NonNullable<Geometry['gpu']>; bounds: LabelBoundsSnapshot['bounds'] }> } | null = null;

  /** Last submitted canvas frame's conservative glyph-quad bounds in canvas-local CSS pixels.
   * Null means unverified/stale. Excludes backgrounds and empty glyphs; does not certify ink or occlusion.
   * Camera-relative raster frames are initially unsupported. Returned arrays cannot mutate the cache.
   */
  labelGlyphBounds(mesh: Mesh): LabelBoundsSnapshot | null {
    const f = this.labelBoundsFrame;
    if (!f || this.disposed || this.recovering || this.recoveryFailure || this.device !== f.device || this.atlasVersion !== f.atlas
      || this.canvas.width !== f.width || this.canvas.height !== f.height || this.pixelRatio !== f.ratio
      || (this.canvas.clientWidth || this.canvas.width) !== f.cssWidth || (this.canvas.clientHeight || this.canvas.height) !== f.cssHeight
      || !this.meshes.includes(mesh) || !mesh.visible || mesh.geometry.disposed || mesh.dirty || mesh.instances || (mesh.material.opacity ?? 1) <= 0
      || mesh.material.colorWrite === false || (mesh.clipped && !!this.clip)) return null;
    const entry = f.meshes.get(mesh), camera = this.camera.viewProjection(f.width / f.height);
    if (!entry || mesh.material !== entry.material || camera.length !== 16 || mesh.transform.length !== 16 || mesh.geometry.gpu !== entry.upload || !Array.from(camera).every((v,i)=>Number.isFinite(v)&&v===f.camera[i])
      || !Array.from(mesh.transform).every((v,i)=>Number.isFinite(v)&&v===entry.sourceModel[i])) return null;
    return { epoch: f.epoch, bounds: entry.bounds.map(b=>({labelIndex:b.labelIndex,rects:b.rects.map(r=>({...r}))})) };
  }

  private captureLabelBoundsFrame(vp: Mat4, drawn: readonly Mesh[], width: number, height: number): void {
    this.labelBoundsFrame = null;
    if (this.raster) return;
    const cssWidth=this.canvas.clientWidth||this.canvas.width, cssHeight=this.canvas.clientHeight||this.canvas.height;
    const meshes = new Map<Mesh, {model:Float32Array;sourceModel:number[];material:Mesh['material'];upload:NonNullable<Geometry['gpu']>;bounds:LabelBoundsSnapshot['bounds']}>();
    const packedVP = new Float32Array(frameBlock.subarray(0,16));
    for (const mesh of drawn) {
      const upload=mesh.geometry.gpu, layout=upload?.labels;
      if (!upload || !layout || mesh.instances || (mesh.material.opacity ?? 1)<=0 || mesh.material.colorWrite===false || (mesh.clipped && !!this.clip)) continue;
      const offset=mesh.slot*OBJECT_STRIDE/4, model=new Float32Array(this.objectData.subarray(offset,offset+16));
      const bounds=projectedGlyphBounds(layout,model,packedVP,width,height,this.pixelRatio,cssWidth,cssHeight);
      if (bounds) meshes.set(mesh,{model,sourceModel:Array.from(mesh.transform),material:mesh.material,upload,bounds});
    }
    this.labelBoundsFrame={epoch:{},device:this.device,atlas:this.atlasVersion,width,height,cssWidth,cssHeight,ratio:this.pixelRatio,camera:Array.from(vp),vp:packedVP,meshes};
  }
  /** The labels' font (G15): a new one draws every glyph again, and lays every label out again. */
  get labelFont(): string { return this.atlas.font; }
  set labelFont(font: string) {
    if (font === this.atlas.font) return;
    this.atlas = new GlyphAtlas(font); this.atlasVersion++;
    const prev = this.atlasGpu; this.atlasGpu = null; safeDestroy(prev?.texture);
    this.requestRender();
  }
  /** Draw every glyph again in the same font (a web font that has loaded since the first were drawn in its fallback). */
  redrawGlyphs(): void {
    this.atlas = new GlyphAtlas(this.atlas.font); this.atlasVersion++;
    const prev = this.atlasGpu; this.atlasGpu = null; safeDestroy(prev?.texture);
    this.requestRender();
  }
  private atlas = new GlyphAtlas("500 ui-monospace, 'SF Mono', Menlo, monospace");
  private atlasVersion = 1;
  private atlasLayout!: object;
  private atlasSampler!: object;
  private atlasGpu: { device: Device; texture: Texture; group: BindGroup; atlas: GlyphAtlas } | null = null;
  /** The atlas on the GPU: made for this device and atlas, the glyphs added since written into their cells. */
  private atlasGroup(): BindGroup {
    let a = this.atlasGpu;
    if (!a || a.device !== this.device || a.atlas !== this.atlas) {
      this.atlasGpu = null;
      safeDestroy(a?.texture);
      const texture = this.device.createTexture({ size: [ATLAS_SIZE, ATLAS_SIZE], format: 'r8unorm', usage: TextureUsage.TEXTURE_BINDING | TextureUsage.COPY_DST, label: 'viewer glyph atlas' });
      try {
        const group = this.device.createBindGroup({ layout: this.atlasLayout, entries: [{ binding: 0, resource: texture.createView() }, { binding: 1, resource: this.atlasSampler }] });
        a = this.atlasGpu = { device: this.device, texture, group, atlas: this.atlas };
        // (Every glyph drawn so far, into the new texture.)
        this.atlas.added = this.atlas.fields.map((_, i) => i);
      } catch (error) {
        this.atlasGpu = null;
        safeDestroy(texture);
        throw error;
      }
    }
    for (const cell of this.atlas.added) this.device.queue.writeTexture({ texture: a.texture, origin: [(cell % ATLAS_CELLS) * GLYPH_CELL, Math.floor(cell / ATLAS_CELLS) * GLYPH_CELL] }, this.atlas.fields[cell], { bytesPerRow: GLYPH_CELL }, [GLYPH_CELL, GLYPH_CELL]);
    this.atlas.added.length = 0;
    return a.group;
  }
  /** Labels (G15): text anchored at world points — sized in CSS pixels, or laid on a plane in world units — as one mesh. */
  addLabels(labels: readonly TextLabel[], options: AddMeshOptions = {}): Mesh {
    // (White by default: a label shows its own colours.)
    return this.add({ positions: [], topology: 'labels', labels: labels.map(labelInput) }, { castShadow: false, pickable: false, ...options, material: { unlit: true, color: '#ffffff', ...options.material } });
  }

  /** Zero texture coordinates for n vertices, one buffer shared by the geometries without their own (G13), grown by doubling. */
  private zeroUV: { device: Device; buffer: Buffer; vertices: number } | null = null;
  private zeroUVBuffers: Buffer[] = [];
  private zeroUVs(n: number): Buffer {
    const z = this.zeroUV;
    if (z && z.device === this.device && z.vertices >= n) return z.buffer;
    // (A smaller one stays with the geometries bound to it — only the larger is made; zeros on creation.)
    const vertices = Math.max(65536, 2 ** Math.ceil(Math.log2(Math.max(1, n))));
    const buffer = this.device.createBuffer({ size: vertices * 8, usage: BufferUsage.VERTEX, label: 'viewer zero uvs' });
    (this.zeroUVBuffers ??= []).push(buffer);
    this.zeroUV = { device: this.device, vertices, buffer };
    return buffer;
  }

  private upload(g: Geometry): boolean {
    if (g.disposed) return false;
    if (g.data.topology === 'labels') return this.uploadLabels(g);
    if (g.gpu && g.gpu.device === this.device) return true;
    const d = this.device, data = g.data;
    const buffer = (src: ArrayBufferView, usage: number, label: string) => {
      const size = Math.max(4, Math.ceil(src.byteLength / 4) * 4), b = d.createBuffer({ size, usage: usage | BufferUsage.COPY_DST, label });
      if (src.byteLength % 4) { const padded = new Uint8Array(size); padded.set(new Uint8Array(src.buffer, src.byteOffset, src.byteLength)); d.queue.writeBuffer(b, 0, padded); }
      else if (src.byteLength) d.queue.writeBuffer(b, 0, src);
      return b;
    };
    g.gpu = data.topology !== 'triangles'
      ? { device: d, positions: buffer(new Uint8Array(data.topology === 'lines' ? (data.contour ? contourInstances(data) : segmentInstances(data)) : pointInstances(data)), BufferUsage.VERTEX, data.topology), normals: null, colors: null, uvs: null, indices: null }
      : {
        device: d,
        positions: buffer(rasterPositions(data), BufferUsage.VERTEX, 'positions'), normals: buffer(data.normals, BufferUsage.VERTEX, 'normals'),
        colors: buffer(data.colors, BufferUsage.VERTEX, 'colors'), uvs: data.uvs ? buffer(data.uvs, BufferUsage.VERTEX, 'uvs') : this.zeroUVs(data.vertexCount), ownUVs: !!data.uvs, indices: data.indices ? buffer(data.indices, BufferUsage.INDEX, 'indices') : null,
      };
    return true;
  }

  /** The meshes to draw this frame: visible, uploaded and in the frustum; opaque first, then transparent back to front. */
  private visibleMeshes(viewProjection: Mat4): { opaque: Mesh[]; transparent: Mesh[]; culled: number } {
    // (The lists and the transparent meshes' entries kept from frame to frame, G13.)
    const planes = frustumPlanes(viewProjection), opaque = this.visOpaque, transparent = this.visEntries;
    opaque.length = 0; let entries = 0;
    let culled = 0;
    const eye = this.camera.position, forward = this.camera.basis().forward;
    for (const m of this.meshes) {
      if (!m.visible || !this.upload(m.geometry) || !m.geometry.data.elementCount) continue;
      const b = m.bounds;
      if (b && !boxInFrustum(planes, b)) { culled++; continue; }
      // (Lines over the scene after everything, transparent or not.)
      let d = 0;
      if (m.geometry.topology !== 'triangles' && m.material.lineOver) d = -1e300;
      else if (m.transparent) d = b ? ((b.min[0] + b.max[0]) / 2 - eye[0]) * forward[0] + ((b.min[1] + b.max[1]) / 2 - eye[1]) * forward[1] + ((b.min[2] + b.max[2]) / 2 - eye[2]) * forward[2] : 0;
      else { opaque.push(m); continue; }
      const e = transparent[entries] ??= { m, d }; e.m = m; e.d = d; entries++;
    }
    transparent.length = entries;
    // Opaque surfaces by pipeline (fewer state changes), then lines (they test depth but do not write
    // it, so they come after the surfaces), then transparent far to near.
    // (The keys in a map kept for the purpose, and comparators at module level: no closures a frame; PERF3 C17.)
    // (Numbers, G13: an id a pipeline key, lines and points after the surfaces — no string a mesh a frame.)
    sortKeys.clear(); for (const m of opaque) sortKeys.set(m, (m.geometry.topology !== 'triangles' ? 1e6 : 0) + pipelineOrder(this.pipelineKey(m, false)));
    opaque.sort(byPipeline); sortKeys.clear();
    transparent.sort(farFirst);
    const list = this.visTransparent; list.length = entries;
    for (let i = 0; i < entries; i++) list[i] = transparent[i].m;
    return { opaque, transparent: list, culled };
  }
  private visOpaque: Mesh[] = [];
  private visTransparent: Mesh[] = [];
  private visEntries: { m: Mesh; d: number }[] = [];

  private pipelineKey(m: Mesh, pick: boolean | 'mask'): PipelineKey {
    const mat = m.material, two = mat.doubleSided ? '2' : '', t = m.transparent ? (this.oitDrawing ? 'O' : 'T') : '';
    if (pick === 'mask') return (two ? 'mask2' : 'mask');
    if (pick) return this.camera.autoClip === false ? (two ? 'pickManual2' : 'pickManual') : (two ? 'pick2' : 'pick');
    if (m.geometry.topology === 'lines') return (m.geometry.data.contour ? 'contour' : 'line') + (mat.lineOver ? 'Over' : t ? 'T' : '');
    if (m.geometry.topology === 'points') return mat.lineOver ? 'pointOver' : 'point';
    if (m.geometry.topology === 'labels') return mat.lineOver ? 'labelOver' : 'label';
    if (!mat.colorWrite) return two ? 'depthOnly2' : 'depthOnly';
    if (mat.shadowOnly) return 'catcher';
    if (m.mapped) return two ? 'litMap2' : 'litMap';
    const variant = `${mat.unlit ? 'unlit' : 'lit'}${two}${t}${mat.decal ? 'D' : ''}`;
    return mat.shader ? this.shaderPipeline(mat.shader, variant) : variant;
  }

  /** One directional light's orthographic view of all scene casters, including those outside the camera. */
  private shadowFrame(light: ReturnType<typeof directionalLights>[number], origin: Vec3 = ZERO_RASTER_ORIGIN): ShadowFrame | null {
    const scene = this.sceneBounds();
    if (!light || !scene) return null;
    const r = Math.max(boxRadius(scene), 1e-6), c = boxCenter(scene), d = normalize(light.direction);
    const up: Vec3 = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0], eye = sub(c, scale(d, 2 * r));
    if (!cross(up, d).some(x => x !== 0)) return null;
    // (Its depth range holds the capped meshes' whole boxes too, as the camera's does — the caps' probe from the light
    // reads their faces cut away, G19.4; its breadth is the scene's.)
    let near = r * 0.9, far = r * 3.1;
    const deep = this.clip ? this.depthBounds() : null;
    if (deep) for (let i = 0; i < 8; i++) {
      const t = ((i & 1 ? deep.max[0] : deep.min[0]) - eye[0]) * d[0] + ((i & 2 ? deep.max[1] : deep.min[1]) - eye[1]) * d[1] + ((i & 4 ? deep.max[2] : deep.min[2]) - eye[2]) * d[2];
      if (t - r * 0.01 < near) near = Math.max(r * 1e-3, t - r * 0.01); if (t + r * 0.01 > far) far = t + r * 0.01;
    }
    const relative = origin[0] !== 0 || origin[1] !== 0 || origin[2] !== 0;
    const rasterEye = relative ? sub(eye, origin) : eye, rasterCenter = relative ? sub(c, origin) : c;
    const viewProjection = multiply(orthographic(r, r, near, far), lookAt(rasterEye, rasterCenter, up)), size = this.shadowMapSize;
    // (G15b: a light of an angular size softens it — the penumbra's uv per unit of map depth: the depth's world range
    // times the size's tangent, over the map's breadth, 2r.)
    const soft = this.environment.softShadows ?? 0;
    const softness = soft > 0 ? ((far - near) * Math.tan((Math.min(soft, 30) * Math.PI) / 180)) / (2 * r) : 0;
    return { viewProjection, normalOffset: (2 * r / size) * 1.5, texel: 1 / size, bias: 0.0005, eye: rasterEye, direction: d, softness };
  }

  /** The grid this frame: a power-of-ten cell fitted to the view distance unless one is set. */
  private gridFrame(): GridFrame | null {
    const g = this.grid;
    if (!g.visible) return null;
    const d = Math.max(this.camera.distance, 1e-9), cell = g.cell ?? Math.pow(10, Math.floor(Math.log10(d / 8)));
    return { cell, major: g.major ?? 10, fade: d * 6, height: g.height ?? 0, color: parseColor(g.color, [0.55, 0.56, 0.6]), opacity: g.opacity ?? 0.5, ...(g.style ? { style: g.style } : {}) };
  }

  private writeUniforms(viewProjection: Mat4, shadows: readonly (ShadowFrame | null)[] = [], width = this.canvas.width, height = this.canvas.height): void {
    // (Into the frame block kept for it, G13.)
    const vpt = frameViewport; vpt[0] = width; vpt[1] = height; vpt[2] = this.pixelRatio; const sb = this.sceneBounds(); vpt[3] = sb ? boxRadius(sb) : 0.866;
    const first = shadows.slice(0, MAX_DIRECTIONAL).find(frame => frame !== null) ?? null;
    const raster = this.raster, camera = raster?.camera ?? this.camera, vp = raster?.viewProjection ?? viewProjection;
    const packed = packFrame(vp, camera, this.lights, this.environment, first, vpt, raster ? raster.grid : this.gridFrame(), this.clip, frameBlock, shadows, this._surfaceAnalysis);
    packRasterMetadata(packed, raster);
    this.device.queue.writeBuffer(this.frameBuffer, 0, packed);
    for (let i = 0; i < shadows.length; i++) {
      const shadow = shadows[i]; if (!shadow) continue;
      const f = packFrame(shadow.viewProjection, camera, NO_LIGHTS, this.environment, null, SHADOW_VIEWPORT, null, this.clip, shadowFrameBlock);
      // Every encoded light pass owns a distinct buffer: queue writes all precede command submission.
      if (shadow.eye && shadow.direction) { f[16] = shadow.eye[0]; f[17] = shadow.eye[1]; f[18] = shadow.eye[2]; f[19] = shadow.perspective ? 1 : 0; f[20] = shadow.direction[0]; f[21] = shadow.direction[1]; f[22] = shadow.direction[2]; }
      packRasterMetadata(f, raster, false);
      this.device.queue.writeBuffer(this.shadowFrameBuffers[i], 0, f);
    }
    // (Each run of dirty slots written on its own, G8: one write from the lowest dirty slot to the highest sent every block
    // between them again — 70 KiB a frame while a section was dragged, two meshes far apart dirty.)
    this.flushDirtyObjects();
  }

  private writeDirtyObjectSlots(n: number): void {
    if (!n) return;
    const slots = this.dirtySlots.subarray(0, n).sort();
    let lo = slots[0], hi = lo;
    for (let i = 1; i <= n; i++) {
      const slot = i < n ? slots[i] : Infinity;
      // (A gap of a few clean blocks sent with its run: cheaper than another write.)
      if (slot - hi <= OBJECT_RUN_GAP) { hi = slot; continue; }
      this.device.queue.writeBuffer(this.objectBuffer, lo * OBJECT_STRIDE, this.objectData, (lo * OBJECT_STRIDE) / 4, ((hi - lo) * OBJECT_STRIDE + OBJECT_BYTES) / 4);
      lo = hi = slot;
    }
  }

  private flushDirtyObjects(): void {
    const raster = this.raster;
    let n = 0;
    for (const m of this.meshes) if (m.dirty) {
      m.pack(this.objectData, m.slot * OBJECT_STRIDE, this.pixelRatio);
      if (raster) this.objectData.set(rasterModel(m.transform, rasterOrigin(m.geometry.data), raster.origin), (m.slot * OBJECT_STRIDE) / 4);
      m.dirty = false;
      if (n === this.dirtySlots.length) { const grown = new Int32Array(n * 2); grown.set(this.dirtySlots); this.dirtySlots = grown; }
      this.dirtySlots[n++] = m.slot;
    }
    this.writeDirtyObjectSlots(n);
  }

  private uploadScalars(m: Mesh): NonNullable<Geometry['scalarGpu']> {
    const g = m.geometry, data = g.data, f = data.scalars!;
    let s = g.scalarGpu;
    if (!s || s.device !== this.device) {
      const buf = (src: Float32Array | Float64Array, label: string) => {
        const bytes = src instanceof Float64Array ? Float32Array.from(src) : src;
        const b = this.device.createBuffer({ size: Math.max(4, bytes.byteLength), usage: BufferUsage.VERTEX | BufferUsage.COPY_DST, label });
        this.device.queue.writeBuffer(b, 0, bytes);
        return b;
      };
      s = g.scalarGpu = { device: this.device, values: buf(f.draw.values, 'scalars'), positions: f.draw.positions ? buf(f.draw.positions, 'scalar positions') : null, normals: f.draw.normals ? buf(f.draw.normals, 'scalar normals') : null };
    }
    return s;
  }

  private reuploadActiveScene(): void {
    this.growObjects(Math.max(64, this.nextSlot));
    for (const m of this.meshes) {
      if (m.geometry.disposed) continue;
      if (this.upload(m.geometry)) {
        if (m.geometry.data.scalars) this.uploadScalars(m);
        if (m.instances) this.instanceBuffer(m);
        if (m.geometry.topology === 'triangles') {
          if (m.packedMap) this.mapGroup2(m);
          else if (!(m.material.map instanceof RenderTargetTexture)) this.materialGroup(m);
        }
      }
      m.dirty = true;
    }
    this.flushDirtyObjects();
  }

  /** A mesh's instance buffer (uploaded on first use and after a device loss), or the identity instance. */
  private instanceBuffer(m: Mesh): Buffer {
    const inst = m.instances;
    if (!inst) return this.identityInstance;
    if (!inst.buffer || inst.device !== this.device) {
      inst.buffer = this.device.createBuffer({ size: inst.data.byteLength, usage: BufferUsage.VERTEX | BufferUsage.COPY_DST, label: 'viewer instances' });
      this.device.queue.writeBuffer(inst.buffer, 0, new Uint8Array(inst.data));
      inst.device = this.device;
    }
    return inst.buffer;
  }

  /** Draw a mesh's triangles: surfaces with every attribute, the other passes with positions and instances. */
  private drawTriangles(pass: RenderPass, m: Mesh, full: boolean): void {
    const g = m.geometry.gpu!, data = m.geometry.data, n = m.instanceCount;
    pass.setVertexBuffer(0, g.positions);
    if (full) {
      pass.setVertexBuffer(1, g.normals!); pass.setVertexBuffer(2, g.colors!); pass.setVertexBuffer(3, this.instanceBuffer(m)); pass.setVertexBuffer(4, g.uvs!);
      pass.setBindGroup(2, this.materialGroup(m));
    }
    else pass.setVertexBuffer(1, this.instanceBuffer(m));
    if (g.indices) { pass.setIndexBuffer(g.indices, data.indices instanceof Uint16Array ? 'uint16' : 'uint32'); pass.drawIndexed(data.elementCount, n); }
    else pass.draw(data.elementCount, n);
    if (this.counting) this.tally(m, this.costPass, (data.elementCount / 3) * n, 0, 0);
  }

  private drawMesh(pass: RenderPass, m: Mesh, current: { pipeline?: Pipeline }, pick: boolean | 'mask'): void {
    const p = this.pipelines.get(this.pipelineKey(m, pick))!, g = m.geometry.gpu!, data = m.geometry.data;
    if (current.pipeline !== p) { pass.setPipeline(p); current.pipeline = p; }
    { dynamicOffset[0] = m.slot * OBJECT_STRIDE; pass.setBindGroup(1, this.objectGroup, dynamicOffset, 0, 1); }
    if (data.topology === 'lines') { pass.setVertexBuffer(0, g.positions); pass.draw(6, lineCount(data)); if (this.counting) this.tally(m, this.costPass, 0, lineCount(data), 0); return; }
    if (data.topology === 'points') { pass.setVertexBuffer(0, g.positions); pass.draw(6, data.elementCount); if (this.counting) this.tally(m, this.costPass, 0, 0, data.elementCount); return; }
    if (data.topology === 'labels') { pass.setBindGroup(2, this.atlasGroup()); pass.setVertexBuffer(0, g.positions); pass.draw(6, g.labels!.count); if (this.counting) this.tally(m, this.costPass, 0, 0, 0); return; }
    if (!pick && m.mapped && m.material.colorWrite) { this.drawMapped(pass, m); return; }
    this.drawTriangles(pass, m, !pick);
  }

  /** A line or point mesh's parts behind the surfaces, faint (Material.lineHidden; G7, G8). */
  private drawHiddenLines(pass: RenderPass, m: Mesh, current: { pipeline?: Pipeline }): void {
    const t = m.geometry.topology, points = t === 'points', p = this.pipelines.get(t === 'labels' ? 'labelHidden' : points ? 'pointHidden' : m.geometry.data.contour ? 'contourHidden' : 'lineHidden')!;
    if (current.pipeline !== p) { pass.setPipeline(p); current.pipeline = p; }
    if (t === 'labels') { { dynamicOffset[0] = m.slot * OBJECT_STRIDE; pass.setBindGroup(1, this.objectGroup, dynamicOffset, 0, 1); } pass.setBindGroup(2, this.atlasGroup()); pass.setVertexBuffer(0, m.geometry.gpu!.positions); pass.draw(6, m.geometry.gpu!.labels!.count); if (this.counting) this.tally(m, 'hiddenLines', 0, 0, 0); return; }
    { dynamicOffset[0] = m.slot * OBJECT_STRIDE; pass.setBindGroup(1, this.objectGroup, dynamicOffset, 0, 1); }
    const n = points ? m.geometry.data.elementCount : lineCount(m.geometry.data);
    pass.setVertexBuffer(0, m.geometry.gpu!.positions); pass.draw(6, n);
    if (this.counting) this.tally(m, 'hiddenLines', 0, points ? 0 : n, points ? n : 0);
  }

  /** A colour-mapped mesh (G6): its field's buffers (a per-triangle field's own positions and normals, drawn unindexed) and its map's bind group. */
  private drawMapped(pass: RenderPass, m: Mesh): void {
    const g = m.geometry, data = g.data, f = data.scalars!, base = g.gpu!, n = m.instanceCount;
    const s = this.uploadScalars(m);
    pass.setVertexBuffer(0, s.positions ?? base.positions); pass.setVertexBuffer(1, s.normals ?? base.normals!); pass.setVertexBuffer(2, this.instanceBuffer(m)); pass.setVertexBuffer(3, s.values);
    pass.setBindGroup(2, this.mapGroup2(m));
    if (f.per === 'triangle') pass.draw(data.elementCount, n);
    else if (base.indices) { pass.setIndexBuffer(base.indices, data.indices instanceof Uint16Array ? 'uint16' : 'uint32'); pass.drawIndexed(data.elementCount, n); }
    else pass.draw(data.elementCount, n);
    if (this.counting) this.tally(m, this.costPass, (data.elementCount / 3) * n, 0, 0);
  }
  /** A mesh's colour-map bind group: its ramp (sRGB texels, filtered) and its parameters, made when the map or device changes. */
  private mapGroup2(m: Mesh): BindGroup {
    const packed = m.packedMap!, st = m.mapState;
    if (st && st.device === this.device && st.map === packed) return st.group;
    st?.texture.destroy(); st?.params.destroy();
    const texture = this.device.createTexture({ size: [256, 1], format: 'rgba8unorm-srgb', usage: TextureUsage.TEXTURE_BINDING | TextureUsage.COPY_DST, label: 'viewer colour map' });
    this.device.queue.writeTexture({ texture }, packed.ramp, { bytesPerRow: 1024 }, [256, 1]);
    const params = this.device.createBuffer({ size: 64, usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST, label: 'viewer colour map params' });
    this.device.queue.writeBuffer(params, 0, packed.params);
    const group = this.device.createBindGroup({ layout: this.materialLayout, entries: this.materialEntries(texture, this.rampSampler, params) });
    m.mapState = { device: this.device, map: packed, texture, params, group };
    return group;
  }

  /** Whether a mesh's cut is capped this frame: a clip plane, an opaque closed triangle mesh it clips. */
  private capped(m: Mesh): boolean { return !!this.clip && m.cap && m.clipped && m.geometry.topology === 'triangles' && !m.transparent; }
  /** Whether any of a list is capped this frame (R2: a loop, not a closure a frame). */
  private anyCapped(list: readonly Mesh[]): boolean { for (const m of list) if (this.capped(m)) return true; return false; }
  private anyGhostCapped(list: readonly Mesh[]): boolean { for (const m of list) if (this.ghostCapped(m)) return true; return false; }
  /** A see-through mesh capped (G19.4, a ghost): its caps in the order-independent pass (none in the sorted one). */
  private ghostCapped(m: Mesh): boolean { return !!this.clip && this.orderIndependent && m.cap && m.clipped && oitSurface(m); }
  /** In the caps' probe: the opaque capped meshes and the see-through ones (whose entry it is inside decides either's cap). */
  private probed(m: Mesh): boolean { return this.capped(m) || this.ghostCapped(m); }
  /**
   * The caps' probe (G19, in place of G2's front-depth prepass): the capped meshes' faces, unclipped, the nearest beyond
   * each pixel's entry into the kept region — its depth and whether a back face, read by the caps: the entry is inside a
   * solid where that first surface after it is the solid's back face. Only while the planes cap one; `scissor`: the
   * pick's pixel.
   */
  private drawCapFront(enc: ReturnType<Device['createCommandEncoder']>, opaque: readonly Mesh[], transparent: readonly Mesh[], scissor: [number, number] | null, width: number, height: number): void {
    if (!this.clip || (!this.anyCapped(opaque) && !this.anyGhostCapped(transparent))) return;
    this.costPass = 'caps';
    const t = this.ensureTargets(width, height);
    if (!scissor) this.ensureCapSamples(t);
    // Keep the single-sample probe for picks and outline masks. Scene caps additionally read their
    // own sample's probe: a pixel-centre winner cannot describe both sides of a covered back-face edge.
    for (const samples of [false, true]) {
      if (samples && (scissor || !t.views.capFrontSamples)) continue;
      const pass = enc.beginRenderPass({ label: samples ? 'viewer cap front samples' : 'viewer cap front',
        colorAttachments: [{ view: samples ? t.views.capFrontSamples! : t.views.capFront, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }],
        depthStencilAttachment: { view: samples ? t.views.depth : t.views.maskDepth, depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'discard' },
      });
      if (scissor) pass.setScissorRect(scissor[0], scissor[1], 1, 1);
      pass.setBindGroup(0, this.frameGroupBare);
      pass.setPipeline(this.pipelines.get(samples ? 'capFrontSamples' : 'capFront')!);
      for (let l = 0; l < 2; l++) for (const m of l ? transparent : opaque) {
        if (!this.probed(m) || !this.upload(m.geometry)) continue;
        { dynamicOffset[0] = m.slot * OBJECT_STRIDE; pass.setBindGroup(1, this.objectGroup, dynamicOffset, 0, 1); }
        this.drawTriangles(pass, m, false);
      }
      pass.end();
    }
  }
  /**
   * The caps' probe from the shadow-casting light (G19.4): as drawCapFront, the capped casters' faces unclipped, the
   * nearest beyond each texel's entry into the kept region along the light — in the shadow map's depth (cleared and drawn
   * again by the shadow pass after it), read by the caps drawn into the shadow map.
   */
  private drawLightProbe(enc: ReturnType<Device['createCommandEncoder']>, casters: readonly Mesh[], slot: number, layer: number): void {
    const size = this.shadowMapSize;
    if (!this.lightProbe || this.lightProbe.width !== size) {
      const prev = this.lightProbe;
      this.lightProbe = null;
      safeDestroy(prev);
      const probe = this.device.createTexture({ size: [size, size], format: 'rg32float', usage: TextureUsage.RENDER_ATTACHMENT | TextureUsage.TEXTURE_BINDING, label: 'viewer caps probe from the light' });
      try {
        this.lightProbe = probe;
        this.bindFrames();
      } catch (error) {
        this.lightProbe = null;
        safeDestroy(probe);
        throw error;
      }
    }
    const pass = enc.beginRenderPass({ label: 'viewer light probe',
      colorAttachments: [{ view: this.lightProbe.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }],
      depthStencilAttachment: { view: this.shadowLayer(layer), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' },
    });
    pass.setBindGroup(0, this.shadowFrameGroups[slot]);
    pass.setPipeline(this.pipelines.get('shadowProbe')!);
    for (const m of casters) {
      if (!this.capped(m) || !this.upload(m.geometry)) continue;
      { dynamicOffset[0] = m.slot * OBJECT_STRIDE; pass.setBindGroup(1, this.objectGroup, dynamicOffset, 0, 1); }
      this.drawTriangles(pass, m, false);
    }
    pass.end();
  }
  /** The caps of the opaque meshes in a pass ('litCap' in the scene, 'capMask', 'capPick'): their count. */
  private drawCaps(pass: RenderPass, list: readonly Mesh[], current: { pipeline?: Pipeline }, key: 'litCap' | 'capMask' | 'capPick'): number {
    if (!this.clip) return 0;
    let n = 0;
    const was = this.costPass; this.costPass = key === 'capMask' ? 'outlineMask' : 'caps';
    for (const m of list) {
      if (key === 'capPick' ? (!this.probed(m) || (m.pickTransparent ?? m.transparent) || !m.pickable) : !this.capped(m)) continue;
      const p = this.pipelines.get(key === 'litCap' && !m.material.colorWrite ? 'depthCap'
        : key === 'capPick' && this.camera.autoClip === false ? 'capPickManual' : key)!;
      if (current.pipeline !== p) { pass.setPipeline(p); current.pipeline = p; }
      { dynamicOffset[0] = m.slot * OBJECT_STRIDE; pass.setBindGroup(1, this.objectGroup, dynamicOffset, 0, 1); }
      this.drawTriangles(pass, m, key === 'litCap');
      n++;
    }
    this.costPass = was;
    return n;
  }

  /** The grid, drawn in the main pass after the opaque surfaces. */
  private drawGrid(pass: RenderPass, current: { pipeline?: Pipeline }): void {
    pass.setPipeline(this.pipelines.get('grid')!); { dynamicOffset[0] = 0; pass.setBindGroup(1, this.objectGroup, dynamicOffset, 0, 1); } current.pipeline = undefined; pass.draw(3);
  }
  private shadowLayer(layer: number): View {
    return this.shadowMap!.createView({ dimension: '2d', baseArrayLayer: layer, arrayLayerCount: 1 });
  }
  /** Whether the shadow map must be drawn again: the light's view or a caster changed since it was (recorded when so). */
  private shadowChanged(layer: number, viewProjection: ArrayLike<number>, casters: readonly Mesh[]): boolean {
    const cache = this.shadowCache[layer];
    // (The key in a typed array kept from frame to frame, grown when needed — G13: an array of numbers emptied and
    // filled again each frame was its own new store, 70 KiB a frame for 240 casters.)
    const need = 3 + 4 + viewProjection.length + casters.length * 20;
    if (cache.next.length < need) cache.next = new Float64Array(need * 2);
    const k = cache.next;
    let n = 0;
    k[n++] = this.idOf(this.device); k[n++] = this.shadowMapSize;
    // (The clip plane changes what casts.)
    if (this.clip) { k[n++] = this.clip.planes.length * (this.clip.cutout ? -1 : 1); for (const p of this.clip.planes) { k[n++] = p.normal[0]; k[n++] = p.normal[1]; k[n++] = p.normal[2]; k[n++] = p.offset; } } else k[n++] = 0;
    for (let i = 0; i < viewProjection.length; i++) k[n++] = viewProjection[i];
    for (const m of casters) { k[n++] = m.slot * 2 + (this.capped(m) ? 1 : 0); k[n++] = this.idOf(m.geometry); k[n++] = m.geometry.gpu ? 1 : 0; k[n++] = m.instances ? this.idOf(m.instances) : 0; const t = m.transform; for (let i = 0; i < t.length; i++) k[n++] = t[i]; }
    const was = cache.drawn;
    let same = cache.length === n;
    for (let i = 0; same && i < n; i++) same = was[i] === k[i];
    if (same) return false;
    cache.drawn = k; cache.next = was; cache.length = n;
    return true;
  }
  /** Number each distinct outline colour of the frame (up to MAX_OUTLINES; later ones share the last). */
  private outlineColors(): Vec3[] {
    const colors: Vec3[] = [];
    for (const m of this.meshes) {
      let slot = 0;
      if (m.outline && m.visible) {
        const o = m.outline; let i = -1;
        for (let k = 0; k < colors.length && i < 0; k++) if (colors[k][0] === o[0] && colors[k][1] === o[1] && colors[k][2] === o[2]) i = k;
        if (i < 0 && colors.length < MAX_OUTLINES) { colors.push(m.outline); i = colors.length - 1; }
        slot = (i < 0 ? colors.length - 1 : i) + 1;
      }
      if (slot !== m.outlineSlot) { m.outlineSlot = slot; m.dirty = true; }
    }
    return colors;
  }

  /**
   * Where the outlines can be this frame (device pixels): the outlined meshes' screen box, widened by the outline's
   * reach and a pixel, or null (anywhere) when one reaches behind the eye. The output pass searches the mask only there.
   */
  private outlineRect(vp: Mat4, width: number, height: number): number[] | null {
    const boxes: Box3[] = [];
    for (const m of this.meshes) if (m.outlineSlot && m.visible && m.geometry.topology === 'triangles') { const b = m.bounds; if (!b) return null; boxes.push(b); }
    const r = boxes.length ? screenRect(vp, boxes, width, height) : null;
    if (!r) return null;
    const reach = Math.ceil(this.outlineWidth * this.pixelRatio + 0.5) + 2;
    return [r[0] - reach, r[1] - reach, r[2] + reach, r[3] + reach];
  }
  private draw(capture: Buffer | null, output?: Texture): void {
    this.labelBoundsFrame = null;
    this.frameBox = null; this.frameBox = { box: this.sceneBounds() };
    // (O10: the records kept, zeroed as a counted frame begins.)
    this.counting = this.costs;
    if (this.counting) for (const c of this.costRecords.values()) zeroCost(c);
    const width = output?.width ?? this.canvas.width, height = output?.height ?? this.canvas.height;
    try { this.drawFrame(capture, output, width, height); } finally { this.frameBox = null; this.counting = false; }
  }
  private drawFrame(capture: Buffer | null, output: Texture | undefined, width: number, height: number): void {
    validateSpotShadowLights(this.lights);
    validatePointShadowLights(this.lights);
    const aspect = width / Math.max(1, height), vp = this.prepareCamera(aspect);
    this.prepareRaster(aspect);
    const { opaque, transparent, culled } = this.visibleMeshes(vp);
    const outlines = this.outlineColors();
    const outlineArea = outlines.length ? this.outlineRect(vp, width, height) : null;
    const shadows: (ShadowFrame | null)[] = Array(MAX_SHADOWS).fill(null);
    directionalLights(this.lights).forEach((light, i) => { if (light.castShadow) shadows[i] = this.shadowFrame(light, this.raster?.origin); });
    const scene = this.sceneBounds(), depth = this.clip ? this.depthBounds() : null;
    spotLights(this.lights).forEach((light, i) => { if (light.castShadow) shadows[MAX_DIRECTIONAL + i] = spotShadowFrame(light, scene, depth, this.shadowMapSize); });
    const point = pointLights(this.lights).find(light => light.castShadow);
    const faces = point ? pointShadowFrames(point, scene, depth, this.shadowMapSize) : null;
    if (faces) for (let i = 0; i < faces.length; i++) shadows[POINT_SHADOW_START + i] = faces[i];
    let layers = 0, mask = 0;
    for (let i = 0; i < shadows.length; i++) if (shadows[i]) { layers++; mask |= 1 << i; }
    // Metadata slots are stable; the texture layers contain only active lights in slot order.
    // Changing that order can reuse a layer formerly drawn by another light, so invalidate all slots.
    if (mask !== this.shadowMask) { for (const cache of this.shadowCache) cache.length = -1; this.shadowMask = mask; }
    if (layers && (!this.shadowMap || this.shadowMap.width !== this.shadowMapSize || this.shadowLayers < layers)) {
      const prev = this.shadowMap;
      const nextLayers = Math.max(layers, this.shadowLayers);
      this.shadowMap = null;
      this.shadowLayers = 0;
      safeDestroy(prev);
      const map = this.device.createTexture({ size: [this.shadowMapSize, this.shadowMapSize, nextLayers], format: 'depth32float', usage: TextureUsage.RENDER_ATTACHMENT | TextureUsage.TEXTURE_BINDING, label: 'viewer shadow maps' });
      try {
        this.shadowMap = map;
        this.bindFrames();
        this.shadowLayers = nextLayers;
        for (const cache of this.shadowCache) cache.length = -1;
      } catch (error) {
        this.shadowMap = null;
        this.shadowLayers = 0;
        safeDestroy(map);
        throw error;
      }
    }
    const env = this.environment.map instanceof ImageTexture && !this.environment.map.disposed ? this.environment.map : null;
    if (env !== this.boundEnv || (env && !env.gpu)) this.bindFrames();
    this.writeUniforms(vp, shadows, width, height);
    const effEnv = this.effectiveOutputEnv();
    packOutput(effEnv, outlines, this.outlineWidth * this.pixelRatio, this.background, computeOcclusionFrame(effEnv, this.camera, this.sceneBounds(), aspect, height), outlineArea, outputBlock, this.contactFrame(aspect), (this.focusEnabled() || isApertureFocusEnabled(this.environment)) ? { inverseProjection: invert(this.camera.projectionMatrix(aspect)), pixelRatio: this.pixelRatio } : null);
    this.device.queue.writeBuffer(this.outputBuffer, 0, outputBytes);
    const targets = this.ensureTargets(width, height), out = output ?? this.context.getCurrentTexture(), sceneView = targets.views.scene;
    const enc = this.device.createCommandEncoder();
    // (The shadow map is drawn again only when the light's view or a caster changed.)
    const casters = this.casterList; casters.length = 0;
    if (layers) for (const m of this.meshes) if (m.visible && m.castShadow && !m.transparent && m.geometry.topology === 'triangles') casters.push(m);
    let layer = 0;
    for (let i = 0; i < shadows.length; i++) {
      const shadow = shadows[i];
      if (!shadow) continue;
      const physicalLayer = layer++;
      if (!this.shadowMap || !this.shadowChanged(i, shadow.viewProjection, casters)) continue;
      // (G19.4: the capped casters' caps too — first the probe from the light, into the shadow map's own depth.)
      const capping = this.clip ? this.anyCapped(casters) : false;
      this.costPass = 'shadow';
      if (capping) this.drawLightProbe(enc, casters, i, physicalLayer);
      // Every shadow caster, in view or not.
      const sp = enc.beginRenderPass({ label: `viewer shadow ${i}`, colorAttachments: [], depthStencilAttachment: { view: this.shadowLayer(physicalLayer), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' } });
      const capGroup = this.shadowCapGroups[i];
      sp.setBindGroup(0, capping && capGroup ? capGroup : this.shadowFrameGroups[i]);
      sp.setPipeline(this.pipelines.get('shadow')!);
      for (const m of casters) {
        if (!this.upload(m.geometry)) continue;
        { dynamicOffset[0] = m.slot * OBJECT_STRIDE; sp.setBindGroup(1, this.objectGroup, dynamicOffset, 0, 1); }
        this.drawTriangles(sp, m, false);
      }
      if (capping && capGroup) {
        sp.setPipeline(this.pipelines.get('shadowCap')!);
        for (const m of casters) {
          if (!this.capped(m) || !m.geometry.gpu) continue;
          { dynamicOffset[0] = m.slot * OBJECT_STRIDE; sp.setBindGroup(1, this.objectGroup, dynamicOffset, 0, 1); }
          this.drawTriangles(sp, m, false);
        }
      }
      sp.end();
    }
    this.drawCapFront(enc, opaque, transparent, null, width, height);
    // (G11: with a see-through surface in view, three passes — the opaque scene kept multisampled; the see-through
    // surfaces into the accumulation and revealage, in any order; their composite, then the see-through lines and points
    // over it. Without one, one pass as before.)
    // Multi-layer RT transmissive refraction (#6095): partition dielectric transmissive surfaces into
    // inner-to-outer / back-to-front layers, updating the refraction backdrop between layers so outer
    // clear glass refracts inner colored liquids without losing Beer-Lambert saturation.
    const transmissive: Mesh[] = [];
    const canCopyBackdrop = typeof enc.copyTextureToTexture === 'function' && this.pipelines.has('litRefract') && this.pipelines.has('depthCopy');
    if (canCopyBackdrop) {
      for (const m of transparent) if (isTransmissiveSurface(m)) transmissive.push(m);
    }
    const hasTrans = transmissive.length > 0;
    let oit = false;
    if (this.orderIndependent) {
      for (const m of transparent) {
        if (oitSurface(m) && !(hasTrans && isTransmissiveSurface(m))) { oit = true; break; }
      }
    }
    const keepMsaaAfterOpaque = !!(targets.msaa && (oit || hasTrans));
    const resolveAfterOpaque = !!(targets.msaa && (hasTrans || !oit));
    const pass = enc.beginRenderPass({ label: 'viewer surface',
      colorAttachments: [{ view: targets.views.msaa ?? sceneView, resolveTarget: resolveAfterOpaque ? sceneView : undefined, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: keepMsaaAfterOpaque ? 'store' : (targets.msaa ? 'discard' : 'store') }],
      // (The depth is kept for ambient occlusion in the output pass; the background is put in there too.)
      depthStencilAttachment: { view: targets.views.depth, depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'store' },
    });
    pass.setBindGroup(0, this.frameGroup);
    const current: { pipeline?: Pipeline } = {};
    let tris = 0, lines = 0, points = 0;
    // Opaque surfaces and their caps, the grid (tested against them), then lines and transparent meshes over it.
    let opaqueDone = false, caps = 0;
    for (let l = 0; l < 2; l++) for (const m of l ? transparent : opaque) {
      // (In the order-independent or transmissive frame the transparent list waits for its passes, except shadow catchers.)
      if (l === 1 && !m.material.shadowOnly && (oit || hasTrans)) continue;
      if (!opaqueDone && (m.geometry.topology !== 'triangles' || m.transparent)) { caps = this.drawCaps(pass, opaque, current, 'litCap'); if (this.grid.visible) this.drawGrid(pass, current); opaqueDone = true; }
      this.costPass = l ? 'transparent' : 'surface';
      this.drawMesh(pass, m, current, false);
      if (m.geometry.topology !== 'triangles' && (m.material.lineHidden ?? 0) > 0 && !m.material.lineOver) this.drawHiddenLines(pass, m, current);
      if (m.geometry.topology === 'lines') lines += lineCount(m.geometry.data); else if (m.geometry.topology === 'points') points += m.geometry.data.elementCount; else if (m.geometry.topology === 'triangles') tris += (m.geometry.data.elementCount / 3) * m.instanceCount;
    }
    if (!opaqueDone) { caps = this.drawCaps(pass, opaque, current, 'litCap'); if (this.grid.visible) this.drawGrid(pass, current); }
    pass.end();
    if (hasTrans) {
      const eye = this.camera.position, forward = this.camera.basis().forward;
      const transLayers = planTransmissiveLayers(transmissive, eye, forward, vp);
      const nestRoles = computeTransmissiveNestRoles(transmissive);
      const refr = this.ensureRefraction(width, height, transmissive.length, targets);
      // Seed scratch depth from pure opaque depth so transmissive layers occlude inner back walls
      // cleanly while keeping targets.depth untouched for SSAO / contact shadows in the output pass.
      const dcp = enc.beginRenderPass({
        label: 'viewer refraction depth copy',
        colorAttachments: [],
        depthStencilAttachment: { view: refr.depthView, depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'store' },
      });
      dcp.setPipeline(this.pipelines.get('depthCopy')!);
      dcp.setBindGroup(0, refr.depthCopyGroup);
      dcp.draw(3);
      dcp.end();
      const sceneBox = this.sceneBounds();
      const attenDist = computeSceneAttenuationDistance(sceneBox);
      const sceneDiag = sceneBox ? Math.max(1e-3, Math.hypot(sceneBox.max[0] - sceneBox.min[0], sceneBox.max[1] - sceneBox.min[1], sceneBox.max[2] - sceneBox.min[2])) : 100;
      const rOrigin = this.raster?.origin ?? ZERO_RASTER_ORIGIN;
      let totalSlots = 0;
      for (let li = 0; li < transLayers.length; li++) {
        for (const m of transLayers[li]) {
          packRefractParams(refr.data, totalSlots++, m, this.background, this.environment, attenDist, sceneDiag, li, rOrigin, nestRoles.get(m.id) ?? 0);
        }
      }
      this.device.queue.writeBuffer(refr.buffer, 0, refr.data, 0, (totalSlots * REFRACT_PARAMS_STRIDE) / 4);
      let slotCursor = 0;
      for (let li = 0; li < transLayers.length; li++) {
        enc.copyTextureToTexture!({ texture: targets.scene }, { texture: refr.texture }, [width, height, 1]);
        const isLastLayer = li === transLayers.length - 1;
        const keepMsaa = !!(targets.msaa && (!isLastLayer || oit));
        const tp = enc.beginRenderPass({
          label: `viewer transmissive ${li}`,
          colorAttachments: [{ view: targets.views.msaa ?? sceneView, resolveTarget: targets.msaa ? sceneView : undefined, loadOp: 'load', storeOp: keepMsaa ? 'store' : (targets.msaa ? 'discard' : 'store') }],
          depthStencilAttachment: { view: refr.depthView, depthLoadOp: 'load', depthStoreOp: 'store' },
        });
        tp.setBindGroup(0, this.frameGroup);
        const tcur: { pipeline?: Pipeline } = {};
        this.costPass = 'transparent';
        for (const m of transLayers[li]) {
          const p = this.pipelines.get(m.material.doubleSided ? 'litRefract2' : 'litRefract')!;
          if (tcur.pipeline !== p) { tp.setPipeline(p); tcur.pipeline = p; }
          dynamicOffset[0] = m.slot * OBJECT_STRIDE;
          tp.setBindGroup(1, this.objectGroup, dynamicOffset, 0, 1);
          refractDynamicOffset[0] = (slotCursor++) * REFRACT_PARAMS_STRIDE;
          tp.setBindGroup(3, refr.group, refractDynamicOffset, 0, 1);
          this.drawTriangles(tp, m, true);
          tris += (m.geometry.data.elementCount / 3) * m.instanceCount;
        }
        // When OIT is not running, finish any non-transmissive transparent items (e.g. lines/points or non-OIT transparent meshes) on the final pass.
        if (isLastLayer && !oit) {
          for (const m of transparent) {
            if (m.material.shadowOnly || isTransmissiveSurface(m)) continue;
            this.drawMesh(tp, m, tcur, false);
            if (m.geometry.topology !== 'triangles' && (m.material.lineHidden ?? 0) > 0 && !m.material.lineOver) this.drawHiddenLines(tp, m, tcur);
            if (m.geometry.topology === 'lines') lines += lineCount(m.geometry.data); else if (m.geometry.topology === 'points') points += m.geometry.data.elementCount; else if (m.geometry.topology === 'triangles') tris += (m.geometry.data.elementCount / 3) * m.instanceCount;
          }
        }
        tp.end();
      }
    }
    if (oit) {
      const o = this.ensureOit(width, height);
      const op = enc.beginRenderPass({ label: 'viewer oit',
        colorAttachments: [
          { view: o.views.accumMs ?? o.views.accum, resolveTarget: o.accumMs ? o.views.accum : undefined, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: o.accumMs ? 'discard' : 'store' },
          { view: o.views.revealMs ?? o.views.reveal, resolveTarget: o.revealMs ? o.views.reveal : undefined, clearValue: { r: 1, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: o.revealMs ? 'discard' : 'store' },
        ],
        depthStencilAttachment: { view: targets.views.depth, depthLoadOp: 'load', depthStoreOp: 'store' },
      });
      op.setBindGroup(0, this.frameGroup);
      const cur: { pipeline?: Pipeline } = {};
      this.oitDrawing = true; this.costPass = 'oit';
      try { for (const m of transparent) if (oitSurface(m) && !(hasTrans && isTransmissiveSurface(m))) { this.drawMesh(op, m, cur, false); tris += (m.geometry.data.elementCount / 3) * m.instanceCount; } } finally { this.oitDrawing = false; }
      // (G19.4: the see-through meshes' caps, weighted in with their surfaces.)
      if (this.clip) for (const m of transparent) {
        if (!this.ghostCapped(m) || !m.geometry.gpu) continue;
        const p = this.pipelines.get('oitCap')!;
        if (cur.pipeline !== p) { op.setPipeline(p); cur.pipeline = p; }
        { dynamicOffset[0] = m.slot * OBJECT_STRIDE; op.setBindGroup(1, this.objectGroup, dynamicOffset, 0, 1); }
        this.drawTriangles(op, m, true);
        caps++;
      }
      op.end();
      const cp = enc.beginRenderPass({ label: 'viewer oit composite',
        colorAttachments: [{ view: targets.views.msaa ?? sceneView, resolveTarget: targets.msaa ? sceneView : undefined, loadOp: 'load', storeOp: targets.msaa ? 'discard' : 'store' }],
        depthStencilAttachment: { view: targets.views.depth, depthLoadOp: 'load', depthStoreOp: 'store' },
      });
      cp.setPipeline(this.pipelines.get('oitComposite')!); cp.setBindGroup(0, o.group); cp.draw(3);
      cp.setBindGroup(0, this.frameGroup);
      const cc: { pipeline?: Pipeline } = {};
      this.costPass = 'transparent';
      for (const m of transparent) {
        if (m.geometry.topology === 'triangles') continue;
        this.drawMesh(cp, m, cc, false);
        if ((m.material.lineHidden ?? 0) > 0 && !m.material.lineOver) this.drawHiddenLines(cp, m, cc);
        if (m.geometry.topology === 'lines') lines += lineCount(m.geometry.data); else if (m.geometry.topology === 'points') points += m.geometry.data.elementCount;
      }
      cp.end();
    }
    if (outlines.length) {
      // The outline mask: every opaque surface hides what is behind it; outlined meshes write their number.
      const mask = enc.beginRenderPass({ label: 'viewer outline mask',
        colorAttachments: [{ view: targets.views.mask, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }],
        depthStencilAttachment: { view: targets.views.maskDepth, depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'discard' },
      });
      mask.setBindGroup(0, this.frameGroup);
      // (G13: only where the outline can be — the output reads the mask within that rectangle alone — so only the
      // meshes whose screen box meets it, scissored to it.)
      const W = width, H = height, a = outlineArea;
      if (a) {
        const x0 = Math.max(0, Math.floor(a[0])), y0 = Math.max(0, Math.floor(a[1])), x1 = Math.min(W, Math.ceil(a[2]) + 1), y1 = Math.min(H, Math.ceil(a[3]) + 1);
        if (x1 > x0 && y1 > y0) mask.setScissorRect(x0, y0, x1 - x0, y1 - y0);
      }
      const cur: { pipeline?: Pipeline } = {};
      this.costPass = 'outlineMask';
      for (let l = 0; l < 2; l++) for (const m of l ? transparent : opaque) {
        if (m.geometry.topology !== 'triangles' || (m.transparent && !m.outlineSlot)) continue;
        if (a && !m.outlineSlot && m.bounds && boxMissesRect(vp, m.bounds, a, W, H)) continue;
        this.drawMesh(mask, m, cur, 'mask');
      }
      // (Caps hide what is behind them, and carry their mesh's outline.)
      this.drawCaps(mask, opaque, cur, 'capMask');
      mask.end();
    }
    // (G15d.2: the bloom from the resolved scene, read by the output pass.)
    const bloom = this.environment.bloom && (this.environment.bloom.strength ?? 0.05) > 0;
    let outputGroup = bloom ? this.drawBloom(enc, targets) : targets.output;
    if (this.focusEnabled()) outputGroup = this.drawFocus(enc, targets, bloom ? this.bloomChain!.levels[0] : this.black, aspect);
    else if (this.focusPass) this.releaseFocus();
    const show = enc.beginRenderPass({ label: 'viewer output', colorAttachments: [{ view: out.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }] });
    show.setPipeline(this.pipelines.get('output')!);
    show.setBindGroup(0, outputGroup);
    show.draw(3);
    show.end();
    if (capture) enc.copyTextureToBuffer({ texture: out }, { buffer: capture, bytesPerRow: Math.ceil((out.width * 4) / 256) * 256 }, [out.width, out.height]);
    this.device.queue.submit([enc.finish()]);
    if (!output && !capture) this.captureLabelBoundsFrame(vp, [...opaque, ...transparent], width, height);
    Object.assign(this.stats, { frames: this.stats.frames + 1, drawCalls: opaque.length + transparent.length + caps, culled, triangles: tris, lines, points });
  }

  /** G15b: the contact shadows' ray toward the shadow-casting light, in view space (none without one or when off). */
  private contactFrame(aspect: number): ContactFrame | null {
    return computeContactFrame(this.environment, this.lights, this.camera, this.sceneBounds(), aspect);
  }

  private effectiveOutputEnv(): Environment {
    const envBevel = typeof this.environment.edgeBevelMm === 'number' && Number.isFinite(this.environment.edgeBevelMm) ? this.environment.edgeBevelMm : 0;
    if (envBevel > 0) return this.environment;
    let maxMeshBevel = 0;
    for (const m of this.meshes) {
      if (!m.visible || m.geometry.topology !== 'triangles') continue;
      const b = m.material.edgeBevelMm ?? 0;
      if (b > maxMeshBevel) maxMeshBevel = b;
    }
    return maxMeshBevel > 0 ? { ...this.environment, edgeBevelMm: maxMeshBevel } : this.environment;
  }

  private occlusionFrame(aspect: number, height: number) {
    return computeOcclusionFrame(this.environment, this.camera, this.sceneBounds(), aspect, height);
  }

  /** Select one complete upload frame; public matrices remain world inputs to CPU culling and queries. */
  private prepareRaster(aspect: number): void {
    const t = this.camera.target;
    const next = Math.max(Math.abs(t[0]), Math.abs(t[1]), Math.abs(t[2])) >= 65536
      ? captureRaster(this.meshes, this.camera, this.gridFrame(), this.lights, this.environment, this.clip, aspect) : null;
    const before = this.raster?.origin ?? ZERO_RASTER_ORIGIN, after = next?.origin ?? ZERO_RASTER_ORIGIN;
    let changed = !!this.raster !== !!next || before[0] !== after[0] || before[1] !== after[1] || before[2] !== after[2];
    for (const g of this.geometries ?? []) {
      const origin = next?.origins.get(g) ?? ZERO_RASTER_ORIGIN;
      if (setRasterOrigin(g.data, origin)) { g.release(); changed = true; }
    }
    this.raster = next;
    if (changed) {
      this.rasterGeneration = (this.rasterGeneration ?? 0) + 1;
      for (const m of this.meshes) m.dirty = true;
      for (const cache of this.shadowCache) cache.length = -1;
    }
  }

  private prepareCamera(aspect = this.aspect): Mat4 {
    this.validateManualClipping();
    this.clipCamera(aspect);
    return this.camera.viewProjection(aspect);
  }

  private manualFiniteClipping(): boolean { return this.camera.autoClip === false && Number.isFinite(this.camera.far); }

  private validateManualClipping(): void {
    if (!this.manualFiniteClipping()) return;
    if (this.pendingPathTraces) throw new ViewerError('PATH_TRACE_UNSUPPORTED', 'Manual finite clipping cannot run while a path trace is being created');
    for (const session of this.pathTraces) if (session.running) throw new ViewerError('PATH_TRACE_UNSUPPORTED', 'Manual finite clipping cannot run with an active path trace');
    const env = this.environment;
    if (this.grid.visible || (env.ambientOcclusion && (env.ambientOcclusion.strength ?? 1) > 0)
      || (env.contactShadows && (env.contactShadows.strength ?? 0.6) > 0) || this.focusEnabled() || isApertureFocusEnabled(env)) {
      throw new ViewerError('CLIP_INVALID', 'Manual finite clipping supports base raster and GPU picking; disable the grid and depth post effects');
    }
  }

  private requireTraceClipping(): void {
    if (this.manualFiniteClipping()) throw new ViewerError('PATH_TRACE_UNSUPPORTED', 'Path tracing does not support manual finite raster clipping');
  }

  /** Clip planes around the scene, and out to the grid's fade distance when the grid shows. */
  private clipCamera(aspect = this.aspect): void {
    const c = this.camera;
    if (c.autoClip === false) return;
    const scene = this.depthBounds();
    c.clip(scene);
    if (c.projection === 'orthographic' && scene) {
      // Glyphs can extend in world depth beyond their anchor-only geometry bounds.
      let labels = false;
      for (const m of this.meshes) if (m.visible && !m.geometry.disposed && m.geometry.topology === 'labels') { labels = true; break; }
      if (!labels) {
        const range = orthographicDepth(scene, c.position, c.target, c.halfHeight * aspect, c.halfHeight);
        if (range) { c.near = range.near; c.far = range.far; }
      }
    }
    const g = this.gridFrame();
    if (!g) return;
    if (c.projection === 'perspective') c.near = Math.min(c.near, Math.max(c.distance * 1e-3, 1e-6));
    else { c.near = Math.min(c.near, -g.fade); c.far = Math.max(c.far, g.fade); }
  }

  // ---- Reading back ------------------------------------------------------------------------------

  private readonly pathTraces = new Set<PathTraceSession>();
  private pendingPathTraces = 0;
  private readonly renderTargets = new Set<ViewerRenderTarget>();
  /** Create an offscreen still. After its lazy module loads, scene/camera inputs are frozen before GPU preparation.
   * Raster controls and rendering remain independent.
   * Visible bounded triangle surfaces and G15a materials are included. Lines, labels, overlays, raster shadow catchers and raster post effects
   * (bloom, DOF, SSAO, contact shadows, outlines) are excluded. Section caps and custom shaders are explicitly refused.
   */
  async createPathTrace(options: PathTraceOptions = {}): Promise<PathTraceSession> {
    this.requireDevice();
    for (const mesh of this.meshes) if (mesh.visible && mesh.bounded && !mesh.geometry.disposed && mesh.geometry.topology === 'triangles' && mesh.material.colorWrite !== false && !mesh.material.shadowOnly && mesh.material.map instanceof RenderTargetTexture) throw new ViewerError('PATH_TRACE_UNSUPPORTED', 'Path tracing cannot sample a render target');
    this.requireTraceClipping(); this.prepareCamera();
    const device = this.device;
    this.pendingPathTraces++;
    try {
      const { PathTraceSession: Session } = await import('./path-trace.js');
      this.alive();
      if (device !== this.device || this.recovering) throw new ViewerError('DEVICE_LOST', 'Viewer changed device before creating a still');
      this.requireTraceClipping(); this.prepareCamera();
      const gridSnapshot = this.gridFrame();
      const clipOutlinePacked = this.clip?.outline && (this.clip.outlineWidth ?? 0) > 0
        ? [...linear(this.clip.outline), this.clip.outlineWidth!] as const
        : undefined;
      const floorDotsPacked = gridSnapshot?.style === 'dots'
        ? [gridSnapshot.cell, Math.max(1, Math.abs(gridSnapshot.major)), gridSnapshot.height, gridSnapshot.opacity] as const
        : undefined;
      const session = await Session.create(device, { meshes: this.meshes, camera: this.camera, environment: this.environment, lights: this.lights, background: this.background, width: this.canvas.width, height: this.canvas.height, clipped: !!this.clip, clipPlanes: this.clip?.planes, ...(clipOutlinePacked ? { clipOutline: clipOutlinePacked } : {}), ...(floorDotsPacked ? { floorDots: floorDotsPacked } : {}) }, options, disposed => { this.pathTraces.delete(disposed); });
      if (this.disposed || this.device !== device || this.recovering) { session.dispose(); throw new ViewerError('DEVICE_LOST', 'Viewer changed device while creating a still'); }
      if (this.manualFiniteClipping()) { session.dispose(); throw new ViewerError('PATH_TRACE_UNSUPPORTED', 'Path tracing does not support manual finite raster clipping'); }
      this.pathTraces.add(session); return session;
    } finally { this.pendingPathTraces--; }
  }

  /** Draw a frame and read it back: RGBA bytes, rows top to bottom. */
  async capture(): Promise<{ width: number; height: number; data: Uint8Array }> {
    this.requireDevice();
    this.validateTargetMaps();
    const w = this.canvas.width, h = this.canvas.height, row = Math.ceil((w * 4) / 256) * 256;
    const buf = this.device.createBuffer({ size: row * h, usage: BufferUsage.MAP_READ | BufferUsage.COPY_DST, label: 'viewer capture' });
    try {
      this.draw(buf);
      await buf.mapAsync(MapMode.READ);
      const src = new Uint8Array(buf.getMappedRange()), data = new Uint8Array(w * h * 4), bgra = this.format.startsWith('bgra');
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const s = y * row + x * 4, d = (y * w + x) * 4;
        data[d] = src[s + (bgra ? 2 : 0)]; data[d + 1] = src[s + 1]; data[d + 2] = src[s + (bgra ? 0 : 2)]; data[d + 3] = src[s + 3];
      }
      buf.unmap();
      return { width: w, height: h, data };
    } finally { buf.destroy(); }
  }

  /**
   * What is under a point of the canvas (CSS pixels from its top-left): the mesh, the world point and
   * the triangle. Draws only that pixel of an id and depth target and reads it back.
   */
  pick(x: number, y: number): Promise<PickHit | null> {
    // One read buffer: picks run one after another.
    const run = this.picking.then(() => this.pickNow(x, y));
    this.picking = run.catch(() => undefined);
    return run;
  }
  private picking: Promise<unknown> = Promise.resolve();

  private async pickNow(x: number, y: number): Promise<PickHit | null> {
    this.requireDevice();
    const px = Math.floor((x / Math.max(1, this.canvas.clientWidth || this.canvas.width)) * this.canvas.width);
    const py = Math.floor((y / Math.max(1, this.canvas.clientHeight || this.canvas.height)) * this.canvas.height);
    if (px < 0 || py < 0 || px >= this.canvas.width || py >= this.canvas.height) return null;
    const vp = this.prepareCamera();
    this.prepareRaster(this.aspect);
    // The GPU depth belongs to this camera and pixel mapping, even while its readback waits.
    const camera = this.camera, clip = this.clip, pickSceneRevision = this.pickSceneRevision;
    const raster = this.raster, generation = this.rasterGeneration, revision = this.rasterRevision;
    const rasterKey = raster ? rasterInputs(this.meshes, camera, this.grid, this.lights, this.environment, clip) : null;
    const cameraValues = [...camera.position, ...camera.target, ...camera.up,
      camera.projection, camera.fovY, camera.orthoHalfHeight, camera.near, camera.far, camera.autoClip];
    const width = this.canvas.width, height = this.canvas.height;
    const clientWidth = this.canvas.clientWidth, clientHeight = this.canvas.clientHeight, aspect = this.aspect;
    const { opaque, transparent } = this.visibleMeshes(vp);
    this.writeUniforms(vp);
    const t = this.ensurePickTargets(), enc = this.device.createCommandEncoder();
    this.drawCapFront(enc, opaque, transparent, [px, py], width, height);
    const pass = enc.beginRenderPass({ label: 'viewer pick',
      colorAttachments: [
        { view: t.views.id, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
        { view: t.views.z, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
        { view: t.views.instance, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
      ],
      depthStencilAttachment: { view: t.views.depth, depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'discard' },
    });
    pass.setScissorRect(px, py, 1, 1);
    pass.setBindGroup(0, this.frameGroup);
    const current: { pipeline?: Pipeline } = {};
    const transforms = new Map<Mesh, Mat4>();
    for (let l = 0; l < 2; l++) for (const m of l ? transparent : opaque) if (m.pickable && m.geometry.topology === 'triangles') {
      transforms.set(m, m.transform.slice()); this.drawMesh(pass, m, current, true);
    }
    this.drawCaps(pass, opaque, current, 'capPick');
    this.drawCaps(pass, transparent, current, 'capPick');
    pass.end();
    enc.copyTextureToBuffer({ texture: t.id, origin: [px, py] }, { buffer: t.read, bytesPerRow: 256 }, [1, 1]);
    enc.copyTextureToBuffer({ texture: t.z, origin: [px, py] }, { buffer: t.read, offset: 256, bytesPerRow: 256 }, [1, 1]);
    enc.copyTextureToBuffer({ texture: t.instance, origin: [px, py] }, { buffer: t.read, offset: 512, bytesPerRow: 256 }, [1, 1]);
    this.device.queue.submit([enc.finish()]);
    const read = t.read;
    await read.mapAsync(MapMode.READ);
    if (this.disposed) return null;
    const id = new Uint32Array(read.getMappedRange(0, 4))[0], depth = new Float32Array(read.getMappedRange(256, 4))[0], instance = new Uint32Array(read.getMappedRange(512, 4))[0];
    read.unmap();
    // Unmap first, including stale results, so the next queued pick can use the buffer.
    const currentCameraValues = [...this.camera.position, ...this.camera.target, ...this.camera.up,
      this.camera.projection, this.camera.fovY, this.camera.orthoHalfHeight, this.camera.near, this.camera.far, this.camera.autoClip];
    if (this.pickSceneRevision !== pickSceneRevision || this.clip !== clip || this.camera !== camera || this.canvas.width !== width || this.canvas.height !== height
      || this.canvas.clientWidth !== clientWidth || this.canvas.clientHeight !== clientHeight || this.aspect !== aspect
      || cameraValues.some((value, i) => !Object.is(value, currentCameraValues[i]))) return null;
    for (const [mesh, transform] of transforms) if (transform.some((value, i) => !Object.is(value, mesh.transform[i]))) return null;
    if (rasterKey && (generation !== this.rasterGeneration || revision !== this.rasterRevision
      || !sameRasterInputs(rasterKey, rasterInputs(this.meshes, this.camera, this.grid, this.lights, this.environment, this.clip)))) return null;

    const mesh = id ? this.meshes.find(m => m.id === id) : undefined;
    if (!mesh) return null;
    const ndcX = ((px + 0.5) / this.canvas.width) * 2 - 1, ndcY = 1 - ((py + 0.5) / this.canvas.height) * 2;
    const point = raster ? decodeRasterPoint(raster, ndcX, ndcY, depth) : this.camera.unproject(ndcX, ndcY, depth, this.aspect);
    // The triangle: a ray through the pixel in the (instance's) own space (on the cap: none).
    const ray = this.camera.ray(ndcX, ndcY, this.aspect), c = this.capHit(ray.origin, ray.direction);
    const hit = this.meshRay(mesh, mesh.instances ? instance : null, ray.origin, ray.direction);
    // A cut-out can keep this mesh's front before its cap. Compare their parameters on the same pixel ray, as
    // raycast does: the nearer surface wins, a tie is the cap's. The GPU's float32 depth still supplies the point.
    const onCap = !!c && c.mesh === mesh && (c.instance ?? 0) === (mesh.instances ? instance : 0) && (!hit || c.t <= hit.t);
    const faces = mesh.geometry.data.faces, tri = !onCap && hit ? hit.triangle : null;
    return { mesh, point, triangle: tri, face: tri !== null && faces ? faces[tri] : null, instance: mesh.instances ? instance : null, depth, cap: onCap, ...(onCap ? { capPlane: c!.plane } : {}), ...this.scalarHit(mesh, mesh.instances ? instance : null, tri, point) };
  }

  private pickingContext(): PickingContext {
    return {
      camera: this.camera,
      aspect: this.aspect,
      canvasWidth: this.canvas.width,
      canvasHeight: this.canvas.height,
      clientWidth: this.canvas.clientWidth,
      clientHeight: this.canvas.clientHeight,
      clip: this.clip,
      accelerate: this.accelerate,
      meshes: this.meshes,
      probed: m => this.probed(m),
      clipCamera: () => this.clipCamera(),
      sceneTrees: () => this.sceneTrees(),
      rayLeaves: (origin, direction, tmax) => this.rayLeaves(origin, direction, tmax),
      hidden: p => this.hidden(p),
    };
  }

  private hidden(p: Vec3): boolean {
    return pointIsHidden(this.pickingContext(), p);
  }

  private meshRay(m: Mesh, instance: number | null, origin: Vec3, direction: Vec3) {
    return meshRayHit(this.pickingContext(), m, instance, origin, direction);
  }
  private capHit(
    origin: Vec3,
    direction: Vec3,
    includeBodies?: ReadonlySet<string>,
    excludeBodies?: ReadonlySet<string>,
  ) {
    return capRayHit(this.pickingContext(), origin, direction, includeBodies, excludeBodies);
  }
  private scalarHit(m: Mesh, instance: number | null, triangle: number | null, point: Vec3): { scalar?: number } {
    return scalarHitOf(m, instance, triangle, point);
  }
  private instanceTransform(m: Mesh, instance: number | null): Mat4 {
    return instanceTransformOf(m, instance);
  }

  private ensurePickTargets(): ViewerPickTargets {
    const t = allocatePickTargets(this.device, this.canvas.width, this.canvas.height, this.pickTargets);
    this.pickTargets = t;
    return t;
  }

  /**
   * What is under a point of the canvas (CSS pixels), found on the CPU at once: a ray against the
   * triangles of every visible, pickable mesh (pick() reads the GPU instead and waits for it).
   */
  raycast(
    x: number,
    y: number,
    options?: { bodies?: { include?: readonly string[] | ReadonlySet<string>; exclude?: readonly string[] | ReadonlySet<string> } },
  ): PickHit | null {
    this.alive();
    return raycastScene(this.pickingContext(), x, y, options);
  }

  /**
   * The line segment drawn nearest a point of the canvas (CSS pixels), within radius pixels.
   */
  pickLine(x: number, y: number, radius = 6, options: { throughSurfaces?: boolean; respectSurfaceDepth?: boolean } = {}): LineHit | null {
    this.alive();
    return pickLineInScene(this.pickingContext(), x, y, radius, options);
  }

  /**
   * The point drawn nearest a position of the canvas (CSS pixels, G8).
   */
  pickPoint(x: number, y: number, radius = 6, options: { throughSurfaces?: boolean } = {}): PointHit | null {
    this.alive();
    return pickPointInScene(this.pickingContext(), x, y, radius, options);
  }

  /** The world point under a pixel, or where the view ray meets the plane through the target (zoom to cursor). */
  async pointAt(x: number, y: number): Promise<Vec3> {
    const hit = await this.pick(x, y).catch(() => null);
    if (hit) return hit.point;
    const ndcX = (x / Math.max(1, this.canvas.clientWidth || this.canvas.width)) * 2 - 1, ndcY = 1 - (y / Math.max(1, this.canvas.clientHeight || this.canvas.height)) * 2;
    const ray = this.camera.ray(ndcX, ndcY, this.aspect), n = this.camera.basis().forward;
    const den = dot(ray.direction, n);
    if (Math.abs(den) < 1e-9) return this.camera.target;
    return add(ray.origin, scale(ray.direction, dot(sub(this.camera.target, ray.origin), n) / den));
  }

  // ---- Device loss and disposal -------------------------------------------------------------------

  private invalidateLostSceneResources(): void {
    const renderTargets = [...this.renderTargets];
    this.renderTargets.clear();
    for (const target of renderTargets) {
      try { target.invalidate('DEVICE_LOST'); } catch { /* Best-effort cleanup so device-loss recovery always starts. */ }
    }
    const pathTraces = [...this.pathTraces];
    this.pathTraces.clear();
    for (const session of pathTraces) {
      try { session.dispose(); } catch { /* Best-effort cleanup so device-loss recovery always starts. */ }
    }
    for (const g of this.geometries) { g.gpu = null; g.scalarGpu = null; }
    for (const t of this.textures) t.gpu = null;
    for (const m of this.meshes) {
      m.dirty = true;
      m.materialState = null;
      m.mapState = null;
      if (m.instances) { m.instances.buffer = null; m.instances.device = null; }
    }
    for (const entry of this.shaders.values()) { entry.module = null; entry.device = null; }
    this.boundEnv = null;
    this.scene = null;
    for (const cache of this.shadowCache) cache.length = -1;
    this.targets = null; this.pickTargets = null; this.oit = null; this.refraction = null; this.atlasGpu = null; this.zeroUV = null; this.zeroUVBuffers = [];
    this.bloomChain = null; this.focusPass = null; this.focusPipeline = null;
    this.shadowMap = null; this.shadowLayers = 0; this.lightProbe = null;
  }

  private watchCanvasContextLoss(): void {
    if (this.disposed || typeof this.canvas.addEventListener !== 'function') return;
    if (!this.onCanvasContextLost) {
      this.onCanvasContextLost = (event: Event) => {
        event.preventDefault?.();
        if (this.disposed) return;
        this.canvasContextLost = true;
        this.invalidateLostSceneResources();
      };
      this.canvas.addEventListener('webglcontextlost', this.onCanvasContextLost);
    }
    if (!this.onCanvasContextRestored) {
      this.onCanvasContextRestored = () => {
        if (this.disposed) return;
        this.canvasContextLost = false;
        if (!this.recovering) this.lose('webglcontextrestored', 'contextlost');
      };
      this.canvas.addEventListener('webglcontextrestored', this.onCanvasContextRestored);
    }
  }

  private lose(message: string, reason = 'unknown'): void {
    this.stats.deviceLosses++;
    this.invalidateLostSceneResources();
    if (!this.disposed) {
      try { this.onDeviceLost?.({ reason, message }); } catch (callbackError) { this.reportCallbackError('onDeviceLost', callbackError); }
    }
    // Defer recovery work until after the promise is assigned, even if unconfigure throws synchronously.
    this.recovering = Promise.resolve().then(async () => {
      if (this.disposed) { this.recovering = null; return; }
      try {
        if (this.contextConfigured) {
          this.contextConfigured = false;
          this.context.unconfigure();
        }
        await this.start();
        if (!this.disposed) this.reuploadActiveScene();
      } catch (cause) {
        if (this.disposed) return;
        const detail = `Device lost (${message}) and could not be recreated: ${cause instanceof Error ? cause.message : String(cause)}`;
        const error = Object.assign(new ViewerError('DEVICE_LOST', detail), { cause });
        this.recoveryFailure = error;
        this.cancelScheduled();
        for (const waiter of this.waiters.splice(0)) waiter.reject(error);
        try { this.report(detail); } catch (callbackError) { this.reportCallbackError('onError', callbackError); }
        if (!this.disposed) try { this.onRecoverError?.(error); } catch (callbackError) { this.reportCallbackError('onRecoverError', callbackError); }
        return;
      } finally { this.recovering = null; }
      if (this.disposed) return;
      try { this.requestRender(); } catch (callbackError) { this.reportCallbackError('onRequestRender', callbackError); }
      if (!this.disposed) try { this.onRecover?.(); } catch (callbackError) { this.reportCallbackError('onRecover', callbackError); }
    });
  }

  /** @internal For tests: wait for a device-loss recovery in progress. */
  get recovery(): Promise<void> | null { return this.recovering; }
  /** @internal For tests: destroy the device as a loss would. */
  loseDeviceForTesting(): void { this.device.destroy(); }

  private report(message: string): void {
    if (this.options.onError) this.options.onError(message);
    else console.error('[barocss viewer]', message); // eslint-disable-line no-console
  }

  private reportCallbackError(callback: string, error: unknown): void {
    // A host callback must not turn a reported recovery failure into an unhandled rejection.
    try { console.error(`[barocss viewer] ${callback} callback failed`, error); } catch { /* The host's logger may also throw. */ } // eslint-disable-line no-console
  }

  private alive(): void { if (this.disposed) throw new ViewerError('DISPOSED', 'The viewer has been disposed'); }
  private requireDevice(): void {
    this.alive();
    if (this.recoveryFailure) throw this.recoveryFailure;
    if (this.canvasContextLost) throw new ViewerError('DEVICE_LOST', 'The canvas context was lost and is awaiting restoration');
    if (this.recovering) throw new ViewerError('DEVICE_LOST', 'The viewer is replacing its device');
  }

  /** Release the device, every buffer and texture, and the canvas listeners. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const renderTargets = [...this.renderTargets];
    this.renderTargets.clear();
    for (const target of renderTargets) {
      try { target.invalidate('DISPOSED'); } catch { /* Best-effort cleanup. */ }
    }
    const pathTraces = [...this.pathTraces];
    this.pathTraces.clear();
    for (const session of pathTraces) {
      try { session.dispose(); } catch { /* Best-effort cleanup. */ }
    }
    const controls = this.controls;
    (this as { controls: OrbitControls | null }).controls = null;
    try { controls?.dispose(); } catch { /* Best-effort cleanup. */ }
    const resizeObserver = this.resizeObserver;
    this.resizeObserver = null;
    try { resizeObserver?.disconnect(); } catch { /* Best-effort cleanup. */ }
    if (this.onCanvasContextLost && typeof this.canvas.removeEventListener === 'function') {
      const onLost = this.onCanvasContextLost;
      this.onCanvasContextLost = null;
      try { this.canvas.removeEventListener('webglcontextlost', onLost); } catch { /* Best-effort cleanup. */ }
    }
    if (this.onCanvasContextRestored && typeof this.canvas.removeEventListener === 'function') {
      const onRestored = this.onCanvasContextRestored;
      this.onCanvasContextRestored = null;
      try { this.canvas.removeEventListener('webglcontextrestored', onRestored); } catch { /* Best-effort cleanup. */ }
    }
    try { this.cancelScheduled(); } catch { /* Best-effort cleanup. */ }
    for (const g of this.geometries) { try { g.release(); } catch { /* Best-effort cleanup. */ } }
    for (const m of this.meshes) {
      safeDestroy(m.instances?.buffer);
      safeDestroy(m.materialState?.params);
      safeDestroy(m.materialState?.pbrParams);
      safeDestroy(m.mapState?.params);
      safeDestroy(m.mapState?.texture);
    }
    this.geometries.clear(); this.meshes = [];
    const targets = this.targets;
    this.targets = null;
    if (targets) destroyTargets(targets);
    const pickTargets = this.pickTargets;
    this.pickTargets = null;
    if (pickTargets) destroyPickTargets(pickTargets);
    const oit = this.oit;
    this.oit = null;
    if (oit) destroyOit(oit);
    const refraction = this.refraction;
    this.refraction = null;
    if (refraction) destroyRefraction(refraction);
    const atlasGpu = this.atlasGpu;
    this.atlasGpu = null;
    safeDestroy(atlasGpu?.texture);
    if (this.zeroUVBuffers) {
      const buffers = this.zeroUVBuffers;
      this.zeroUVBuffers = [];
      for (const buffer of buffers) safeDestroy(buffer);
    } else safeDestroy(this.zeroUV?.buffer);
    this.zeroUV = null;
    safeDestroy(this.frameBuffer); safeDestroy(this.objectBuffer); safeDestroy(this.outputBuffer);
    const shadowFrameBuffers = this.shadowFrameBuffers;
    this.shadowFrameBuffers = []; this.shadowFrameGroups = []; this.shadowCapGroups = [];
    for (const buffer of shadowFrameBuffers) safeDestroy(buffer);
    safeDestroy(this.emptyFront); safeDestroy(this.emptyFrontSamples);
    const lightProbe = this.lightProbe;
    this.lightProbe = null;
    safeDestroy(lightProbe);
    const shadowMap = this.shadowMap;
    this.shadowMap = null;
    this.shadowLayers = 0;
    safeDestroy(shadowMap);
    safeDestroy(this.emptyShadow); safeDestroy(this.identityInstance); safeDestroy(this.white?.texture); safeDestroy(this.zeroParams); safeDestroy(this.brdfLut);
    this.releaseBloom(); this.releaseFocus(); safeDestroy(this.black);
    for (const t of this.textures) { try { t.dispose(); } catch { /* Best-effort cleanup. */ } }
    this.textures.clear();
    let cleanupError: unknown, cleanupFailed = false;
    if (this.device) try { this.device.onuncapturederror = null; } catch { /* Best-effort handler cleanup. */ }
    if (this.contextConfigured) {
      this.contextConfigured = false;
      try { this.context?.unconfigure(); } catch (error) { cleanupError = error; cleanupFailed = true; }
    }
    try { this.device?.destroy(); } catch (error) { if (!cleanupFailed) { cleanupError = error; cleanupFailed = true; } }
    for (const waiter of this.waiters.splice(0)) waiter.resolve();
    if (cleanupFailed) throw cleanupError;
  }
}

// (G13: scratch kept across frames — the object block's normal matrix, its 32-bit words, a draw's dynamic offset.)
const dynamicOffset = new Uint32Array(1), refractDynamicOffset = new Uint32Array(1), frameBlock = new Float32Array(FRAME_BYTES / 4), frameViewport = [1, 1, 1, 0];
// (R2: the shadow pass's frame block and the output block, kept from frame to frame like frameBlock; the shadow frame's
// arguments as constants.)
const shadowFrameBlock = new Float32Array(FRAME_BYTES / 4), outputBlock = new ArrayBuffer(OUTPUT_BYTES), outputBytes = new Uint8Array(outputBlock);
// (The scene trees' candidates, reused a pick: leaves, where a ray enters them, their order by entry; G9.)
const candLeaves: number[] = [], candTs: number[] = [], candOrder: number[] = [];
const byEntry = (a: number, b: number): number => candTs[a] - candTs[b] || candLeaves[a] - candLeaves[b];

export const createViewer = (canvas: HTMLCanvasElement, options?: ViewerOptions): Promise<Viewer> => Viewer.create(canvas, options);
