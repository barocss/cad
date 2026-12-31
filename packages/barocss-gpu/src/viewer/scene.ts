// The viewer's scene objects (R2c: moved out of viewer.ts as they were, viewer.ts the facade): materials and their
// options, image textures, geometry kept on the CPU and its GPU buffers, meshes and their object blocks.
import { ViewerError } from './viewer-error.js';
import type { MeshCost } from './viewer.js';
import { boxOfPositions, growBox, transformBox, type Box3 } from './bounds.js';
import { prepareScalars, segmentInstances, pointInstances, rasterOrigin, vertexColors, fillVertexColors, type PreparedGeometry } from './geometry.js';
import { BufferUsage, type BindGroup, type Buffer, type Device, type Texture } from './gpu.js';
import { linear, parseColor, type Color } from './lights.js';
import { identity, multiply, normalMatrixInto, srgbToLinear, type Mat4, type Vec3 } from './math.js';
import { type SurfaceShader } from './shaders.js';
import type { Viewer } from './viewer.js';
import type { RenderTargetTexture } from './render-target.js';
export { ViewerError, type ViewerErrorCode } from './viewer-error.js';

export interface Material {
  color?: Color;
  /** 0 (clear) – 1 (opaque); below 1 the mesh is drawn after the opaque ones, back to front. */
  opacity?: number;
  metallic?: number;
  roughness?: number;
  /** Adds the base colour times this, unlit. */
  emissive?: number;
  /** Optional RGB emissive tint for physical HDR emitters (path tracer); falls back to `color` when omitted. */
  emissiveColor?: Color | null;
  /** Flat colour, no lighting. */
  unlit?: boolean;
  /** Translucent Fresnel silhouette ghost mode for subassembly isolate views (casts no shadow, skips section caps). */
  ghost?: boolean;
  /** Draw back faces too (lit from their own side). */
  doubleSided?: boolean;
  /** Width of lines in CSS pixels (default 1). */
  lineWidth?: number;
  /** Lines dashed: on and off lengths in CSS pixels, from each segment's start (default solid; G7). */
  lineDash?: readonly [number, number] | null;
  /** Hidden parts' dash lengths in CSS pixels. Omitted: use lineDash; null: solid. */
  lineHiddenDash?: readonly [number, number] | null;
  /** Lines drawn over the whole scene, not hidden by surfaces (default false: they test depth; G7). */
  lineOver?: boolean;
  /** Depth-tested lines' hidden parts drawn too, at this share of their opacity (0 – 1, default 0: not drawn; G7). */
  lineHidden?: number;
  /** Draw surface/cap depth without colour (default true). Picking and clipping remain enabled. */
  colorWrite?: boolean;
  /** Points' size (diameter or side) in CSS pixels (default 4; G8). lineOver and lineHidden apply to points too. */
  pointSize?: number;
  /** Points drawn as discs (default) or squares (G8). */
  pointShape?: 'circle' | 'square';
  /** A border inside each point's edge (G8): its width in CSS pixels and colour (sRGB); a point's own alpha 0 leaves a ring. */
  pointBorder?: { width: number; color: Color } | null;
  /**
   * A shadow catcher: draws nothing but the shadow of the shadow-casting light, in the colour (default
   * black) and as dark as the opacity — a ground under a model, say.
   */
  shadowOnly?: boolean;
  /** A colour map from Viewer.createTexture or RenderTarget.asTexture, multiplied into the colour through the geometry's uvs. */
  map?: ImageTexture | RenderTargetTexture | null;
  /** Tangent-space +Y normals, RGB decoded as 2 × value − 1, through the geometry's uvs. Requires a live srgb:false texture. */
  normalMap?: ImageTexture | null;
  /** Normal-map X/Y scale (default [1, 1]); two finite f32 values. Negative and zero scales are allowed. */
  normalScale?: readonly [number, number];
  /** Green channel multiplied into roughness through the geometry's uvs. Requires a live srgb:false texture. */
  roughnessMap?: ImageTexture | null;
  /** Blue channel multiplied into metallic through the geometry's uvs. Requires a live srgb:false texture. */
  metallicMap?: ImageTexture | null;
  /**
   * Drawn a little in front of the surfaces it lies on (G12: an overlay sharing faces with a body, such as a proposal's
   * added or removed material) — the opposite of the surfaces' own depth bias. Default false.
   */
  decal?: boolean;
  /** Alpha cutout: pixels whose alpha (colour × map) is below this (0 – 1) are not drawn — leaves, grilles, decals with holes; 0: off. */
  alphaCutoff?: number;
  /**
   * A shader material: WGSL that computes the base colour per pixel (then lit, unless unlit). The
   * expression is a vec3<f32> of linear colour with uv, world, normal and materialParams (an
   * array<vec4<f32>, 4> named slot: 64 bytes, from params) in scope; declarations may define helpers
   * and their own struct MaterialParams of that size; aliases name uv, world or normal otherwise.
   */
  shader?: ShaderMaterial | null;
  /** A surface finish (G15a): relief and roughness made per pixel from the mesh's own coordinates; none by default. */
  finish?: SurfaceFinish | null;
  /** Convenience triplanar micro-surface preset ('none' | 'carbon_weave' | 'brushed_metal' | 'cast_grain' | 'knurled' | 'leather_grain' | 'bead_blasted' | 'straight_knurl' | 'wire_mesh' | 'wood_grain'). */
  surfaceFinish?: ProceduralSurfaceFinish | null;
  /** A clear lacquer over the surface (G15a, paint): 0 none – 1, its own roughness (default 0.08). */
  clearcoat?: number;
  clearcoatRoughness?: number;
  /** An oil film's thin-film tint on the reflections (G15a): 0 none – 1. */
  film?: number;
  /** Dielectric transmission for glass/acrylic/polycarbonate (path tracer): 0 opaque – 1 fully transmissive (default 0). */
  transmission?: number;
  /** Index of refraction for transmissive dielectrics: 1.0 – 2.5 (default 1.5). */
  ior?: number;
  /** Optional shader-level rounded-edge micro-bevel radius in mm (`0..1.5`, default `0` = off; #6098). */
  edgeBevelMm?: number;
}
/**
 * A surface finish (G15a), from the mesh's own coordinates (its transform's frame, so the pattern stays on the part as it
 * moves): cast and sand-cast grain, machined lines across `axis`, turned rings about `axis` through `origin`, brushed
 * streaks along `axis`, a knurl's diamonds round `axis`, a blasted surface's pits. Machined, turned and brushed also stretch
 * the highlights across their marks (anisotropic reflection).
 */
export type SurfaceFinishBrushDir = 'u' | 'v';
export type SurfaceFinishMapping = 'radial' | 'triplanar' | 'axis';
export interface SurfaceFinish {
  kind: SurfaceFinishKind;
  /** The marks' size or pitch in the mesh's units (default 1). */
  scale?: number;
  /** How deep they look: 0 none – 1 (default 0.5). */
  strength?: number;
  /** Machined, turned, brushed, knurled: the direction (mesh frame; default its Z). */
  axis?: Vec3;
  /** Turned, knurled: a point on the axis (mesh frame; default its origin). */
  origin?: Vec3;
  /** Local tangent brush orientation for brushed/brushed_metal (`'u'` default, `'v'` rotates 90°). */
  brushDir?: SurfaceFinishBrushDir;
  /** Pattern projection mode for wood_grain (`'radial'` default 3D rings, `'triplanar'`, or `'axis'`). */
  mapping?: SurfaceFinishMapping;
}
export type SurfaceFinishKind =
  | 'cast' | 'sand-cast' | 'machined' | 'turned' | 'brushed' | 'knurled' | 'blasted'
  | 'carbon_weave' | 'brushed_metal' | 'cast_grain' | 'leather_grain' | 'bead_blasted' | 'straight_knurl' | 'wire_mesh' | 'wood_grain';
/** The finish kinds in the order the shader numbers them from 1. */
export const SURFACE_FINISHES: readonly SurfaceFinishKind[] = [
  'cast', 'sand-cast', 'machined', 'turned', 'brushed', 'knurled', 'blasted',
  'carbon_weave', 'brushed_metal', 'cast_grain', 'leather_grain', 'bead_blasted', 'straight_knurl', 'wire_mesh', 'wood_grain',
];
/** Triplanar procedural micro-surface presets selectable directly via `Material.surfaceFinish`. */
export const PROCEDURAL_SURFACE_FINISHES = [
  'none', 'carbon_weave', 'brushed_metal', 'cast_grain', 'knurled', 'leather_grain', 'bead_blasted', 'straight_knurl', 'wire_mesh', 'wood_grain',
] as const;
export type ProceduralSurfaceFinish = typeof PROCEDURAL_SURFACE_FINISHES[number];
export const DEFAULT_PROCEDURAL_FINISH_SCALE: Readonly<Record<Exclude<ProceduralSurfaceFinish, 'none'>, number>> = {
  carbon_weave: 2.0,
  brushed_metal: 0.32,
  cast_grain: 0.9,
  knurled: 1.7,
  leather_grain: 0.88,
  bead_blasted: 0.22,
  straight_knurl: 0.95,
  wire_mesh: 1.0,
  wood_grain: 0.8,
};
export const DEFAULT_PROCEDURAL_FINISH_STRENGTH: Readonly<Record<Exclude<ProceduralSurfaceFinish, 'none'>, number>> = {
  carbon_weave: 0.85,
  brushed_metal: 0.72,
  cast_grain: 0.68,
  knurled: 0.85,
  leather_grain: 0.52,
  bead_blasted: 0.42,
  straight_knurl: 0.78,
  wire_mesh: 0.78,
  wood_grain: 0.75,
};
export interface ShaderMaterial extends SurfaceShader {
  /** Up to 16 numbers for materialParams. */
  params?: ArrayLike<number>;
}

/** Pixels for a texture: an image, a canvas or a bitmap, or RGBA bytes rows top to bottom. */
export type TextureSource = ImageBitmap | HTMLImageElement | HTMLCanvasElement | OffscreenCanvas | { width: number; height: number; data: Uint8Array | Uint8ClampedArray };
export interface TextureOptions {
  /** Colour data in sRGB (default true); false for data maps. */
  srgb?: boolean;
  /** A mip chain filtered down from the image (default true). */
  mipmaps?: boolean;
  wrap?: 'repeat' | 'clamp';
  filter?: 'linear' | 'nearest';
}

/** A live image texture uses its caller-owned source for upload and device recovery. */
export class ImageTexture {
  /** @internal (`lighting`: as an environment, its prefiltered reflections and diffuse light — G15b.) */
  gpu: { texture: Texture; group: BindGroup; device: Device; sampler: object; lighting?: { specular: Texture; irradiance: Texture } } | null = null;
  disposed = false;
  constructor(readonly source: TextureSource, readonly options: Required<TextureOptions>, private readonly owner: Viewer) {}
  get width(): number { return this.source.width; }
  get height(): number { return this.source.height; }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const allocation = this.gpu;
    this.gpu = null;
    this.owner.forget?.(this);
    allocation?.texture.destroy();
    allocation?.lighting?.specular.destroy();
    allocation?.lighting?.irradiance.destroy();
    this.owner.requestRender();
  }
}
export interface AddMeshOptions {
  material?: Material; transform?: ArrayLike<number>; visible?: boolean; pickable?: boolean; name?: string;
  /** Casts a shadow from the shadow-casting light (default true). */
  castShadow?: boolean;
  /** Darkened by shadows (default true). */
  receiveShadow?: boolean;
  /** Many copies in one draw: a transform each (16 numbers, column-major) and optionally a colour each (sRGB, 3 or 4 numbers). */
  instances?: InstancesInput;
  /** Cut by the viewer's clip plane when one is set (default true). */
  clipped?: boolean;
  /** Its cap's colour (sRGB, times the material colour); default the clip plane's. */
  capColor?: Color | null;
  /** Hatch lines on its cap (G19.3; Mesh.capHatch); default none. */
  capHatch?: CapHatch | null;
  /** Counted in the scene's bounds — what fit() frames and the shadow and ground are sized to (default true; false for overlays, G7). */
  bounded?: boolean;
  /**
   * A closed solid: where the clip plane cuts it, its cut is filled with the plane's cap (default false). The cap is drawn
   * from the mesh's back faces seen through the cut, so an open mesh would show one where its inside shows.
   */
  cap?: boolean;
}
/** A clip plane: what is drawn of the meshes it clips is where dot(normal, p) ≥ offset; their caps in a colour (sRGB). */
export interface ClipPlane { normal: ArrayLike<number>; offset: number; cap?: Color; outline?: Color; outlineWidth?: number }
/**
 * A colour map for a mesh's scalar field (G6): colours (sRGB) at values, at least two, rising; between them interpolated in
 * linear light, across the first's and the last's values (a 256-texel ramp). Below and above them the end colours, or
 * `below` / `above` when given; `missing` where the field has none (default mid grey); `bands` ≥ 2: that many flat steps.
 */
export interface ColorMap { stops: readonly (readonly [number, Color])[]; below?: Color | null; above?: Color | null; missing?: Color; bands?: number }
/** A colour map as the GPU takes it: its ramp's 256 sRGB texels and its 16 parameters (range, bands, missing, below, above). */
export function packColorMap(map: ColorMap): { ramp: Uint8Array; params: Float32Array } {
  const stops = map.stops.map(([v, c]) => [v, linear(parseColor(c))] as const);
  if (stops.length < 2 || stops.some(([v], i) => !Number.isFinite(v) || (i > 0 && !(v > stops[i - 1][0])))) throw new ViewerError('COLOR_MAP_INVALID', 'A colour map needs two or more stops at rising finite values');
  const lo = stops[0][0], hi = stops[stops.length - 1][0], ramp = new Uint8Array(256 * 4), encode = (x: number) => Math.round(Math.min(1, Math.max(0, x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055)) * 255);
  for (let i = 0; i < 256; i++) {
    const v = lo + ((hi - lo) * i) / 255;
    let k = 0; while (k < stops.length - 2 && v > stops[k + 1][0]) k++;
    const [va, ca] = stops[k], [vb, cb] = stops[k + 1], t = Math.min(1, Math.max(0, (v - va) / (vb - va)));
    for (let c = 0; c < 3; c++) ramp[4 * i + c] = encode(ca[c] + (cb[c] - ca[c]) * t);
    ramp[4 * i + 3] = 255;
  }
  const params = new Float32Array(16), bands = map.bands && map.bands >= 2 ? Math.floor(map.bands) : 0;
  params.set([lo, hi, bands, 0], 0);
  params.set([...linear(parseColor(map.missing, [0.5, 0.5, 0.5])), 1], 4);
  if (map.below) params.set([...linear(parseColor(map.below)), 1], 8);
  if (map.above) params.set([...linear(parseColor(map.above)), 1], 12);
  return { ramp, params };
}
export interface InstancesInput { transforms: ArrayLike<number>; colors?: ArrayLike<number> }

/** Bytes per instance: a 4×4 transform and an RGBA8 colour (see Instance in shaders.ts). */
/** @internal (R2c: used by the viewer too.) */
export const INSTANCE_STRIDE = 68;
/** @internal (R2c: used by the viewer too.) */
export function packInstances(input: InstancesInput): { count: number; data: ArrayBuffer; matrices: Float64Array[] } {
  const t = input.transforms, count = t.length / 16;
  if (!Number.isInteger(count) || count < 1) throw new ViewerError('INSTANCES_INVALID', 'instances.transforms must hold 16 numbers per instance');
  const data = new ArrayBuffer(count * INSTANCE_STRIDE), f = new DataView(data), matrices: Float64Array[] = [];
  const k = input.colors ? (input.colors.length === count * 4 ? 4 : input.colors.length === count * 3 ? 3 : 0) : 0;
  if (input.colors && !k) throw new ViewerError('INSTANCES_INVALID', 'instances.colors must hold three or four numbers per instance');
  for (let i = 0; i < count; i++) {
    const m = Float64Array.from({ length: 16 }, (_, j) => t[i * 16 + j]);
    matrices.push(m);
    for (let j = 0; j < 16; j++) f.setFloat32(i * INSTANCE_STRIDE + j * 4, m[j], true);
    for (let j = 0; j < 4; j++) {
      const c = input.colors ? (j < 3 ? srgbToLinear(Math.min(1, Math.max(0, input.colors[i * k + j]))) : k === 4 ? input.colors[i * k + 3] : 1) : 1;
      f.setUint8(i * INSTANCE_STRIDE + 64 + j, Math.round(Math.min(1, Math.max(0, c)) * 255));
    }
  }
  return { count, data, matrices };
}

export class Geometry {
  /** @internal Triangles: positions, normals, colours, indices. Lines: positions holds the segment instances. */
  /** `ownUVs` false: `uvs` is the viewer's shared zero buffer (the geometry has none; G13). */
  gpu: { positions: Buffer; positionsCapacity?: number; normals: Buffer | null; colors: Buffer | null; uvs: Buffer | null; ownUVs?: boolean; indices: Buffer | null; device: Device; labels?: { count: number; atlas: number; data: Float32Array; glyphs: readonly { labelIndex: number; instance: number }[] } } | null = null;
  disposed = false;
  constructor(readonly data: PreparedGeometry, private readonly owner: Viewer) {}
  get topology(): 'triangles' | 'lines' | 'points' | 'labels' { return this.data.topology; }
  get bounds(): Box3 | null { return this.data.bounds; }
  /** Replace the vertex colours (sRGB, three or four per vertex): per-face highlights, say. */
  setColors(colors: ArrayLike<number> | null): void {
    if (this.data.contour) throw new ViewerError('GEOMETRY_INVALID', 'A contour has no vertex colours');
    this.data.colors = vertexColors(colors ?? undefined, this.data.vertexCount);
    if (this.gpu?.colors) this.gpu.device.queue.writeBuffer(this.gpu.colors, 0, this.data.colors);
    else if (this.gpu) this.gpu.device.queue.writeBuffer(this.gpu.positions, 0, new Uint8Array(this.data.topology === 'points' ? pointInstances(this.data) : segmentInstances(this.data)));
    this.owner.requestRender();
  }
  /**
   * One colour (sRGB, three or four numbers) on vertices `first` … `first + count − 1` of a triangle geometry, and only
   * that range sent to the GPU: a face's highlight changed without re-sending the rest of the colours.
   */
  fillColors(first: number, count: number, color: ArrayLike<number>): void {
    if (this.data.topology !== 'triangles') throw new ViewerError('GEOMETRY_INVALID', 'Only triangle geometry has a colour range');
    fillVertexColors(this.data.colors, first, count, color);
    if (this.gpu?.colors && count) this.gpu.device.queue.writeBuffer(this.gpu.colors, 4 * first, this.data.colors, 4 * first, 4 * count);
    this.owner.requestRender();
  }
  /** Replace the texture coordinates (two per vertex) of a triangle geometry: a colour map's placement. */
  setUVs(uvs: ArrayLike<number>): void {
    if (this.data.topology !== 'triangles') throw new ViewerError('GEOMETRY_INVALID', 'Only triangle geometry has texture coordinates');
    if (uvs.length !== this.data.vertexCount * 2) throw new ViewerError('GEOMETRY_INVALID', 'uvs must hold two numbers per vertex');
    this.data.uvs = Float32Array.from(uvs);
    // (Drawn with the shared zeros until now: its own buffer from here.)
    if (this.gpu && !this.gpu.ownUVs) { this.gpu.uvs = this.gpu.device.createBuffer({ size: Math.max(4, this.data.uvs.byteLength), usage: BufferUsage.VERTEX | BufferUsage.COPY_DST, label: 'uvs' }); this.gpu.ownUVs = true; }
    if (this.gpu?.uvs) this.gpu.device.queue.writeBuffer(this.gpu.uvs, 0, this.data.uvs);
    this.owner.requestRender();
  }
  /**
   * A scalar field for a colour map (G6): one value per vertex (interpolated) or per triangle (drawn flat), NaN where there
   * is none; null removes it. Meshes with a colour map show it (Mesh.colorMap); picks read it (PickHit.scalar).
   */
  setScalars(values: ArrayLike<number> | null, per: 'vertex' | 'triangle' = 'vertex'): void {
    this.data.scalars = values ? prepareScalars(this.data, values, per) : null;
    this.releaseScalars();
    this.owner.requestRender();
  }
  /** @internal The field's GPU buffers (made on first draw, and again after a device loss or a new field). */
  scalarGpu: { device: Device; positions: Buffer | null; normals: Buffer | null; values: Buffer } | null = null;
  /** @internal */ releaseScalars(): void {
    const s = this.scalarGpu; if (!s) return;
    s.positions?.destroy(); s.normals?.destroy(); s.values.destroy(); this.scalarGpu = null;
  }
  /**
   * Update line segment positions in-place without disposing the geometry or reallocating its GPU buffer
   * when capacity suffices (arch #915: hover/selection edge highlight reuse).
   */
  setLinePositions(positions: ArrayLike<number>): void {
    if (this.data.topology !== 'lines' || this.data.contour) throw new ViewerError('GEOMETRY_INVALID', 'setLinePositions only applies to non-contour line geometry');
    if (positions.length % 6) throw new ViewerError('GEOMETRY_INVALID', 'line positions must hold six numbers per segment');
    const nextPositions = positions instanceof Float64Array ? Float64Array.from(positions) : Float32Array.from(positions);
    const vertexCount = nextPositions.length / 3;
    this.data.positions = nextPositions;
    this.data.normals = new Float32Array(nextPositions.length);
    this.data.colors = vertexColors(undefined, vertexCount);
    this.data.indices = null;
    this.data.edges = null;
    this.data.vertexCount = vertexCount;
    this.data.elementCount = vertexCount;
    this.data.bounds = boxOfPositions(nextPositions);
    if (this.gpu) {
      const bytes = new Uint8Array(segmentInstances(this.data));
      const needed = Math.max(4, Math.ceil(bytes.byteLength / 4) * 4);
      const currentCapacity = this.gpu.positionsCapacity ?? this.gpu.positions.size;
      if (needed > currentCapacity) {
        const grown = Math.max(needed, currentCapacity * 2);
        this.gpu.positions.destroy();
        this.gpu.positions = this.gpu.device.createBuffer({ size: grown, usage: BufferUsage.VERTEX | BufferUsage.COPY_DST, label: 'lines' });
        this.gpu.positionsCapacity = grown;
      }
      if (bytes.byteLength) {
        if (bytes.byteLength % 4) {
          const padded = new Uint8Array(needed);
          padded.set(bytes);
          this.gpu.device.queue.writeBuffer(this.gpu.positions, 0, padded);
        } else {
          this.gpu.device.queue.writeBuffer(this.gpu.positions, 0, bytes);
        }
      }
    }
    for (const mesh of this.owner.meshList) {
      if (mesh.geometry === this) mesh.invalidateBounds();
    }
    this.owner.sceneMoved();
    this.owner.requestRender();
  }
  /** Release the GPU buffers (meshes using it stop drawing). */
  dispose(): void { this.disposed = true; this.release(); this.owner.forget(this); this.owner.requestRender(); }
  /** @internal */ release(): void {
    this.releaseScalars();
    if (!this.gpu) return;
    this.gpu.positions.destroy(); this.gpu.normals?.destroy(); this.gpu.colors?.destroy(); if (this.gpu.ownUVs) this.gpu.uvs?.destroy(); this.gpu.indices?.destroy();
    this.gpu = null;
  }
}

export class Mesh {
  /** Picking opacity classification, independent of display-only fades; null follows the material. */
  pickTransparent: boolean | null = null;
  /** @internal */ slot = -1;
  /** @internal */ dirty = true;
  private worldBox: Box3 | null | undefined;
  private _transform: Mat4 = identity();
  private _material: ReturnType<typeof materialOf>;
  private _params: Float32Array | null = null;
  private _visible: boolean;
  pickable: boolean;
  name: string | undefined;
  castShadow: boolean;
  /** Counted in the scene's bounds (AddMeshOptions.bounded). */
  bounded: boolean;
  private _receiveShadow: boolean;
  private _outline: Vec3 | null = null;
  private _clipped: boolean;
  /** Filled where the clip plane cuts it (a closed solid; AddMeshOptions.cap). */
  cap: boolean;
  private _capColor: Vec3 | null = null;
  private _capHatch: CapHatch | null = null;
  private _colorMap: (ColorMap & { packed: { ramp: Uint8Array; params: Float32Array } }) | null = null;
  /** @internal A colour map's bind group (its ramp and parameters), for the device and map it was made for. */
  mapState: { device: Device; map: object; texture: Texture; params: Buffer; group: BindGroup } | null = null;
  /** @internal Instances: their count, packed data, transforms, and the GPU buffer (null: not uploaded). */
  instances: { count: number; data: ArrayBuffer; matrices: Float64Array[]; buffer: Buffer | null; device: Device | null } | null = null;
  /** @internal Which outline colour of the frame (1-based; 0 none). */
  outlineSlot = 0;
  /** @internal A shader material's bind group (its map and its own parameters), for the device and inputs it was made for. */
  materialState: { device: Device; map: ImageTexture | RenderTargetTexture | null; params: Buffer; group: BindGroup; data: Float32Array; maps: readonly (ImageTexture | null)[]; pbrParams: Buffer; pbrData: Float32Array } | null = null;
  /** @internal Its frame cost record while the viewer counts (Viewer.costs, O10), made when first drawn counting. */
  cost: MeshCost | null = null;
  /** Pick id (1-based; 0 is empty space). */
  private _explicitFinishOrigin = false;
  private _explicitFinishAxis = false;
  readonly id: number;

  constructor(readonly geometry: Geometry, private readonly owner: Viewer, id: number, options: AddMeshOptions) {
    this.id = id;
    this._explicitFinishOrigin = hasExplicitFinishOrigin(options.material?.finish);
    this._explicitFinishAxis = hasExplicitFinishAxis(options.material?.finish);
    const material = materialOf(options.material);
    this.checkMaterialMaps(material);
    this._material = material;
    this._visible = options.visible ?? true;
    this.pickable = options.pickable ?? true;
    this.castShadow = options.castShadow ?? true;
    this.bounded = options.bounded ?? true;
    this._receiveShadow = options.receiveShadow ?? true;
    this._clipped = options.clipped ?? true;
    this.cap = options.cap ?? false;
    if (options.capColor) this._capColor = parseColor(options.capColor);
    if (options.capHatch) this._capHatch = hatchOf(options.capHatch);
    this.name = options.name;
    if (options.transform) this.transform = options.transform;
    if (options.instances) this.setInstances(options.instances);
  }

  /** Copies of the mesh, each with its own transform (after the mesh's) and colour; null: a single mesh. */
  setInstances(input: InstancesInput | null): void {
    if (input && this.geometry.topology !== 'triangles') throw new ViewerError('INSTANCES_INVALID', 'Only triangle meshes can be instanced');
    const next = input ? { ...packInstances(input), buffer: null, device: null } : null;
    const changed = this.instances !== null || next !== null;
    this.instances?.buffer?.destroy();
    this.instances = next;
    this.worldBox = undefined;
    this.owner.sceneMoved(changed ? this : undefined);
    this.owner.requestRender();
  }
  get instanceCount(): number { return this.instances?.count ?? 1; }

  get transform(): Mat4 { return this._transform; }
  /** @internal Clear cached world bounds after in-place geometry vertex updates. */
  invalidateBounds(): void { this.worldBox = undefined; }
  set transform(m: ArrayLike<number>) {
    if (m.length !== 16) throw new ViewerError('TRANSFORM_INVALID', 'A transform has 16 numbers (column-major)');
    this._transform = Float64Array.from(m); this.worldBox = undefined; this.owner.sceneMoved(); this.touch();
  }
  get material(): Readonly<Material> { return this._material; }
  set material(m: Material) {
    const merged: Material = { ...this._material, ...m };
    if (m.surfaceFinish !== undefined && m.finish === undefined) {
      merged.finish = m.surfaceFinish === null || m.surfaceFinish === 'none' ? null : undefined;
    } else if (m.finish !== undefined && m.surfaceFinish === undefined) {
      merged.surfaceFinish = null;
    }
    const next = materialOf(merged);
    this.checkMaterialMaps(next);
    if (m.finish !== undefined) {
      this._explicitFinishOrigin = hasExplicitFinishOrigin(m.finish);
      this._explicitFinishAxis = hasExplicitFinishAxis(m.finish);
    } else if (m.surfaceFinish !== undefined) {
      this._explicitFinishOrigin = false;
      this._explicitFinishAxis = false;
    }
    this._material = next; this._params = null; this.touch();
  }
  private checkMaterialMaps(m: Material): void {
    if (!hasDataMaps(m)) return;
    if (this.geometry.topology !== 'triangles') throw new ViewerError('MATERIAL_INVALID', 'Material data maps need triangle surfaces');
    if (this._colorMap) throw new ViewerError('MATERIAL_INVALID', 'Material data maps cannot use the scalar-field colour map pass');
  }
  /**
   * @internal The 64 bytes of a shader material's parameters: the same array while they stay the same (they
   * are read every frame, so a params array changed in place is still seen), a new one when they change.
   */
  shaderParams(): Float32Array {
    const p = this._material.shader?.params, have = this._params;
    if (have) {
      let same = !p || p.length <= 16;
      for (let i = 0; same && i < 16; i++) same = have[i] === Math.fround(p && i < p.length ? p[i] : 0);
      if (same) return have;
    }
    const out = new Float32Array(16);
    if (p) { if (p.length > 16) throw new ViewerError('MATERIAL_INVALID', 'A shader material has at most 16 params'); for (let i = 0; i < p.length; i++) out[i] = p[i]; }
    return this._params = out;
  }
  get visible(): boolean { return this._visible; }
  set visible(v: boolean) {
    if (this._visible === v) return;
    this._visible = v;
    this.owner.requestRender();
  }
  get transparent(): boolean { return this._material.colorWrite && (this._material.opacity < 1 || this._material.transmission > 0.3 || this._material.shadowOnly); }
  /**
   * Its cap's colour (sRGB), times its material colour — as a face of it in that colour would be lit — or null: the clip
   * plane's own cap colour (G2b).
   */
  get capColor(): Vec3 | null { return this._capColor; }
  set capColor(c: Color | null) {
    const next = c === null ? null : parseColor(c), had = this._capColor;
    if (next === had || (next && had && next[0] === had[0] && next[1] === had[1] && next[2] === had[2])) return;
    this._capColor = next; this.touch();
  }
  /**
   * Hatch lines on its cap (G19.3), or null: lines 1 CSS pixel wide in its cap's colour × 0.45, `spacing` world units
   * apart, at `angle` degrees in the cap plane from its u axis toward its v (capHatchAxes) — fixed in the world, so a
   * part's cap keeps its hatch as the camera moves and parts at different angles read apart.
   */
  get capHatch(): CapHatch | null { return this._capHatch; }
  set capHatch(h: CapHatch | null) {
    const next = h ? hatchOf(h) : null, had = this._capHatch;
    if (next === had || (next && had && next.angle === had.angle && next.spacing === had.spacing && (next.pattern ?? 'single') === (had.pattern ?? 'single'))) return;
    this._capHatch = next; this.touch();
  }
  /**
   * A colour map of its geometry's scalar field (G6; Geometry.setScalars) in place of its material's colour, lit as the
   * surface (flat when unlit), or null for the material again. Without a field the material shows.
   */
  get colorMap(): ColorMap | null { return this._colorMap; }
  set colorMap(map: ColorMap | null) {
    if (map && hasDataMaps(this._material)) throw new ViewerError('MATERIAL_INVALID', 'Scalar-field colour maps cannot use UV material data maps');
    this._colorMap = map ? { ...map, packed: packColorMap(map) } : null; this.owner.requestRender();
  }
  /** @internal Whether it draws its colour map: one set, a field on its triangles, opaque. */
  get mapped(): boolean { return !!this._colorMap && !!this.geometry.data.scalars && this.geometry.topology === 'triangles' && !this.transparent; }
  /** @internal */ get packedMap(): { ramp: Uint8Array; params: Float32Array } | null { return this._colorMap?.packed ?? null; }
  /** Cut by the viewer's clip plane (when one is set). */
  get clipped(): boolean { return this._clipped; }
  set clipped(v: boolean) { if (v !== this._clipped) { this._clipped = v; this.touch(); } }
  get receiveShadow(): boolean { return this._receiveShadow; }
  set receiveShadow(v: boolean) { this._receiveShadow = v; this.touch(); }
  /** A selection outline around the visible part of the mesh (sRGB colour), or null. */
  get outline(): Vec3 | null { return this._outline; }
  set outline(c: Color | null) { this._outline = c === null ? null : parseColor(c); this.owner.requestRender(); }
  /** The world box of the mesh (its geometry box through its transform). */
  get bounds(): Box3 | null {
    if (this.worldBox === undefined) {
      const g = this.geometry.bounds;
      if (!g) {
        this.worldBox = null;
      } else if (!this.instances) {
        this.worldBox = transformBox(this._transform, g);
      } else {
        const mats = this.instances.matrices;
        const base = this._transform;
        const isIdentity =
          base[0] === 1 && base[1] === 0 && base[2] === 0 && base[3] === 0 &&
          base[4] === 0 && base[5] === 1 && base[6] === 0 && base[7] === 0 &&
          base[8] === 0 && base[9] === 0 && base[10] === 1 && base[11] === 0 &&
          base[12] === 0 && base[13] === 0 && base[14] === 0 && base[15] === 1;
        let out: Box3 | null = null;
        for (let i = 0; i < mats.length; i++) {
          const box = transformBox(isIdentity ? mats[i] : multiply(base, mats[i]), g);
          if (!out) out = box;
          else growBox(out, box);
        }
        this.worldBox = out;
      }
    }
    return this.worldBox;
  }
  remove(): void { this.owner.remove(this); }
  private touch(): void { this.dirty = true; this.owner.requestRender(); }

  /** @internal Whether the mesh's material supplied an explicit finite `finish.origin`. */
  get explicitFinishOrigin(): boolean { return this._explicitFinishOrigin; }
  /** @internal Whether the mesh's material supplied an explicit finite non-zero `finish.axis`. */
  get explicitFinishAxis(): boolean { return this._explicitFinishAxis; }
  /** @internal The object block (see Object in shaders.ts); lines carry their width in device pixels. */
  pack(into: Float32Array, at: number, pixelRatio: number): void {
    const f = into, m = this._material, o = at / 4;
    // (G13: written in place — a scratch normal matrix, the colour by its parts.)
    f.set(this._transform, o);
    f.set(normalMatrixInto(packNormal, this._transform), o + 16);
    f[o + 32] = srgbToLinear(m.color[0]); f[o + 33] = srgbToLinear(m.color[1]); f[o + 34] = srgbToLinear(m.color[2]); f[o + 35] = m.opacity;
    if (this.geometry.topology === 'lines') { f[o + 36] = m.lineWidth * pixelRatio; f[o + 37] = (m.lineDash?.[0] ?? 0) * pixelRatio; f[o + 38] = (m.lineDash?.[1] ?? 0) * pixelRatio; f[o + 39] = m.lineHidden; }
    else if (this.geometry.topology === 'labels') { f[o + 36] = 0; f[o + 37] = 0; f[o + 38] = 0; f[o + 39] = m.lineHidden; }
    else if (this.geometry.topology === 'points') { f[o + 36] = m.pointSize * pixelRatio; f[o + 37] = (m.pointBorder?.width ?? 0) * pixelRatio; f[o + 38] = m.pointShape === 'square' ? 0 : 1; f[o + 39] = m.lineHidden; }
    else { f[o + 36] = m.metallic; f[o + 37] = m.roughness; f[o + 38] = m.emissive; f[o + 39] = m.unlit ? 1 : 0; }
    const u = packWords(f); u[o + 40] = this.id; u[o + 41] = this.outlineSlot; u[o + 42] = (this._receiveShadow ? 1 : 0) | (this._clipped ? 2 : 0) | (m.ghost ? 4 : 0) | (((this.slot % 65535) + 1) << 16); u[o + 43] = Math.round(m.alphaCutoff * 1000);
    // (A point's border colour where a surface's cap colour goes.)
    const capOrBorder = this.geometry.topology === 'points' ? m.pointBorder?.color ?? null : this._capColor;
    if (capOrBorder) { const c = linear(capOrBorder); f[o + 44] = c[0]; f[o + 45] = c[1]; f[o + 46] = c[2]; f[o + 47] = 1; } else f.fill(0, o + 44, o + 48);
    const h = this._capHatch;
    if (this.geometry.topology === 'lines') {
      const hiddenDash = m.lineHiddenDash === undefined ? m.lineDash : m.lineHiddenDash;
      f[o + 48] = (hiddenDash?.[0] ?? 0) * pixelRatio; f[o + 49] = (hiddenDash?.[1] ?? 0) * pixelRatio; f[o + 50] = 0; f[o + 51] = 0;
    } else if (h) { const a = (h.angle * Math.PI) / 180; f[o + 48] = Math.cos(a); f[o + 49] = Math.sin(a); f[o + 50] = h.spacing; f[o + 51] = h.pattern === 'double' ? 3 : h.pattern === 'cross' ? 2 : 1; } else f.fill(0, o + 48, o + 52);
    // (G15a: the finish — kind from 1, scale, strength, clearcoat; axis and the coat's roughness; origin and the oil film.
    // Surfaces only; zeros otherwise.)
    const fin = m.finish, surface = this.geometry.topology === 'triangles';
    if (surface && (fin || m.clearcoat > 0 || m.film > 0)) {
      f[o + 52] = packSurfaceFinishCode(fin); f[o + 53] = fin?.scale ?? 1; f[o + 54] = fin?.strength ?? 0; f[o + 55] = m.clearcoat;
      const ax = resolveFinishAxis(fin, this._explicitFinishAxis, this.geometry.data), og = resolveFinishOrigin(fin, this._explicitFinishOrigin, this.geometry.bounds);
      f[o + 56] = ax[0]; f[o + 57] = ax[1]; f[o + 58] = ax[2]; f[o + 59] = m.clearcoatRoughness;
      f[o + 60] = og[0]; f[o + 61] = og[1]; f[o + 62] = og[2]; f[o + 63] = m.film;
    } else f.fill(0, o + 52, o + 64);
    const origin = rasterOrigin(this.geometry.data);
    f[o + 64] = origin[0]; f[o + 65] = origin[1]; f[o + 66] = origin[2]; f[o + 67] = surface ? m.transmission : 0;
    const emIntensity = surface && Number.isFinite(m.emissive) && m.emissive > 0 ? m.emissive : 0;
    const emLinear = emIntensity > 0 ? linear(m.emissiveColor ?? m.color) : [0, 0, 0];
    f[o + 68] = Number.isFinite(emLinear[0]) && emLinear[0] > 0 ? emLinear[0] * emIntensity : 0;
    f[o + 69] = Number.isFinite(emLinear[1]) && emLinear[1] > 0 ? emLinear[1] * emIntensity : 0;
    f[o + 70] = Number.isFinite(emLinear[2]) && emLinear[2] > 0 ? emLinear[2] * emIntensity : 0;
    f[o + 71] = emIntensity;
  }
}

/** ISO 128 cap hatch pattern: single diagonal (steel/general), cross-hatch (polymer), or double-line (alloy). */
export type CapHatchPattern = 'single' | 'cross' | 'double';
/** Hatch lines on a cap (G19.3): `angle` in degrees in the cap plane (capHatchAxes), `spacing` in world units (> 0), optional ISO 128 `pattern`. */
export interface CapHatch { angle: number; spacing: number; pattern?: CapHatchPattern }
/** @internal (R2c: used by the viewer too.) */
export function hatchOf(h: CapHatch): CapHatch | null {
  if (!Number.isFinite(h.angle) || !Number.isFinite(h.spacing) || !(h.spacing > 0)) return null;
  const pattern: CapHatchPattern | undefined = h.pattern === 'cross' || h.pattern === 'double' ? h.pattern : h.pattern === 'single' ? 'single' : undefined;
  return pattern ? { angle: h.angle, spacing: h.spacing, pattern } : { angle: h.angle, spacing: h.spacing };
}

/** @internal (R2c: used by the viewer too.) */
type PackedSurfaceFinish = Required<Omit<SurfaceFinish, 'origin' | 'axis' | 'brushDir' | 'mapping'>> & { origin?: Vec3; axis?: Vec3; brushDir?: SurfaceFinishBrushDir; mapping?: SurfaceFinishMapping };
export function materialOf(m: Material = {}): Required<Omit<Material, 'color' | 'emissiveColor' | 'map' | 'shader' | 'lineDash' | 'lineHiddenDash' | 'pointBorder' | 'finish' | 'surfaceFinish'>> & { color: Vec3; emissiveColor: Vec3 | null; map: ImageTexture | RenderTargetTexture | null; shader: ShaderMaterial | null; lineDash: readonly [number, number] | null; lineHiddenDash: readonly [number, number] | null | undefined; pointBorder: { width: number; color: Vec3 } | null; finish: PackedSurfaceFinish | null; surfaceFinish: ProceduralSurfaceFinish | null } {
  const hiddenDash = m.lineHiddenDash;
  const normalMap = dataMapOf(m.normalMap), roughnessMap = dataMapOf(m.roughnessMap), metallicMap = dataMapOf(m.metallicMap);
  const scale = m.normalScale === undefined ? [1, 1] : m.normalScale;
  if (!scale || scale.length !== 2 || ![scale[0], scale[1]].every(v => typeof v === 'number' && Number.isFinite(v) && Number.isFinite(Math.fround(v)))) throw new ViewerError('MATERIAL_INVALID', 'normalScale needs exactly two finite f32 numbers');
  const resolvedSurfaceFinish = proceduralFinishOf(m.surfaceFinish);
  const resolvedFinish = m.finish !== undefined
    ? finishOf(m.finish)
    : resolvedSurfaceFinish && resolvedSurfaceFinish !== 'none'
      ? finishOf({
          kind: resolvedSurfaceFinish,
          scale: DEFAULT_PROCEDURAL_FINISH_SCALE[resolvedSurfaceFinish],
          strength: DEFAULT_PROCEDURAL_FINISH_STRENGTH[resolvedSurfaceFinish],
        })
      : null;
  return {
    normalMap, roughnessMap, metallicMap, normalScale: [scale[0], scale[1]],
    color: parseColor(m.color, m.shadowOnly ? [0, 0, 0] : [0.8, 0.8, 0.8]), emissiveColor: m.emissiveColor != null ? parseColor(m.emissiveColor, [1, 1, 1]) : null, opacity: Math.min(1, Math.max(0, m.opacity ?? 1)),
    colorWrite: m.colorWrite ?? true, lineHiddenDash: hiddenDash === undefined ? undefined : hiddenDash && hiddenDash[0] > 0 && hiddenDash[1] > 0 ? [hiddenDash[0], hiddenDash[1]] : null,
    metallic: m.metallic ?? 0, roughness: m.roughness ?? 0.55, emissive: m.emissive ?? 0, unlit: m.unlit ?? false, ghost: m.ghost ?? false, doubleSided: m.doubleSided ?? false, lineWidth: m.lineWidth ?? 1, lineDash: m.lineDash && m.lineDash[0] > 0 && m.lineDash[1] > 0 ? [m.lineDash[0], m.lineDash[1]] : null, lineOver: m.lineOver ?? false, lineHidden: Math.min(1, Math.max(0, m.lineHidden ?? 0)), decal: m.decal ?? false,
    pointSize: Math.max(0, m.pointSize ?? 4), pointShape: m.pointShape ?? 'circle', pointBorder: m.pointBorder && m.pointBorder.width > 0 ? { width: m.pointBorder.width, color: parseColor(m.pointBorder.color, [1, 1, 1]) } : null, shadowOnly: m.shadowOnly ?? false, map: m.map ?? null, shader: m.shader ?? null, alphaCutoff: Math.min(1, Math.max(0, m.alphaCutoff ?? 0)),
    finish: resolvedFinish, surfaceFinish: resolvedSurfaceFinish, clearcoat: unit(m.clearcoat), clearcoatRoughness: Math.min(1, Math.max(0.02, m.clearcoatRoughness ?? 0.04)), film: unit(m.film),
    transmission: unit(m.transmission), ior: Number.isFinite(m.ior) ? Math.min(2.5, Math.max(1.0, m.ior!)) : 1.5,
    edgeBevelMm: typeof m.edgeBevelMm === 'number' && Number.isFinite(m.edgeBevelMm) ? Math.min(1.5, Math.max(0, m.edgeBevelMm)) : 0,
  };
}
function proceduralFinishOf(raw: ProceduralSurfaceFinish | null | undefined): ProceduralSurfaceFinish | null {
  if (raw === undefined || raw === null) return null;
  if (!(PROCEDURAL_SURFACE_FINISHES as readonly string[]).includes(raw)) {
    throw new ViewerError('MATERIAL_INVALID', `Unsupported surfaceFinish "${String(raw)}"; expected one of ${PROCEDURAL_SURFACE_FINISHES.join(', ')}`);
  }
  return raw;
}
function dataMapOf(map: ImageTexture | null | undefined): ImageTexture | null {
  if (map == null) return null;
  if (!(map instanceof ImageTexture) || map.disposed || map.options?.srgb !== false) throw new ViewerError('TEXTURE_INVALID', 'A material data map needs a live ImageTexture with srgb:false');
  return map;
}
const hasDataMaps = (m: Material): boolean => !!(m.normalMap || m.roughnessMap || m.metallicMap);
const unit = (v: number | undefined) => Number.isFinite(v) ? Math.min(1, Math.max(0, v!)) : 0;
/** Returns true when `finish.origin` supplies exactly three finite coordinates. */
export const hasExplicitFinishOrigin = (f: SurfaceFinish | null | undefined): boolean =>
  Boolean(f?.origin && f.origin.length === 3 && f.origin.every(Number.isFinite));

/** Returns true when `finish.axis` supplies three finite coordinates with non-zero length. */
export const hasExplicitFinishAxis = (f: SurfaceFinish | null | undefined): boolean =>
  Boolean(
    f?.axis
    && f.axis.length === 3
    && f.axis.every(Number.isFinite)
    && Math.hypot(f.axis[0], f.axis[1], f.axis[2]) > 1e-12,
  );

function normalizeAxisVec(a: Vec3, fallback: Vec3 = [0, 0, 1]): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 1e-12 && Number.isFinite(l) ? [a[0] / l, a[1] / l, a[2] / l] : fallback;
}

/** Finish kinds whose pattern revolves around an axis of revolution (cylinder/lathe/knob/disc). */
const ROTATIONAL_FINISH_KINDS: ReadonlySet<string> = new Set([
  'turned',
  'straight_knurl',
  'knurled',
  'diamond_knurl',
  'radial_brush',
]);

function isRotationalFinishKind(kind: string): boolean {
  return ROTATIONAL_FINISH_KINDS.has(kind);
}

/** Canonicalizes an undirected unit axis onto a consistent positive hemisphere. */
function canonicalizeAxisHemisphere(nx: number, ny: number, nz: number): [number, number, number] {
  if (nx < -1e-6 || (Math.abs(nx) <= 1e-6 && (ny < -1e-6 || (Math.abs(ny) <= 1e-6 && nz < 0)))) {
    return [-nx, -ny, -nz];
  }
  return [nx, ny, nz];
}

/**
 * Finds the smallest-eigenvalue unit eigenvector of a symmetric 3x3 normal covariance matrix
 * `sum(area * n * n^T)` via Jacobi rotations. Returns `null` if isotropic (e.g. a sphere).
 */
function smallestCovarianceAxis(
  c00: number, c01: number, c02: number,
  c11: number, c12: number, c22: number,
): Vec3 | null {
  const trace = c00 + c11 + c22;
  if (!(trace > 1e-12) || !Number.isFinite(trace)) return null;
  const a = [
    [c00, c01, c02],
    [c01, c11, c12],
    [c02, c12, c22],
  ];
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let iter = 0; iter < 16; iter++) {
    let p = 0, q = 1, maxOff = Math.abs(a[0][1]);
    if (Math.abs(a[0][2]) > maxOff) { p = 0; q = 2; maxOff = Math.abs(a[0][2]); }
    if (Math.abs(a[1][2]) > maxOff) { p = 1; q = 2; maxOff = Math.abs(a[1][2]); }
    if (maxOff <= 1e-12 * trace) break;
    const app = a[p][p], aqq = a[q][q], apq = a[p][q];
    const tau = (aqq - app) / (2 * apq);
    const t = tau >= 0 ? 1 / (tau + Math.hypot(1, tau)) : -1 / (-tau + Math.hypot(1, tau));
    const c = 1 / Math.hypot(1, t);
    const s = t * c;
    for (let r = 0; r < 3; r++) {
      if (r === p || r === q) continue;
      const arp = a[r][p], arq = a[r][q];
      a[r][p] = a[p][r] = c * arp - s * arq;
      a[r][q] = a[q][r] = s * arp + c * arq;
    }
    a[p][p] = c * c * app - 2 * s * c * apq + s * s * aqq;
    a[q][q] = s * s * app + 2 * s * c * apq + c * c * aqq;
    a[p][q] = a[q][p] = 0;
    for (let r = 0; r < 3; r++) {
      const vrp = v[r][p], vrq = v[r][q];
      v[r][p] = c * vrp - s * vrq;
      v[r][q] = s * vrp + c * vrq;
    }
  }
  const eigs = [
    { val: a[0][0], col: 0 },
    { val: a[1][1], col: 1 },
    { val: a[2][2], col: 2 },
  ].sort((x, y) => x.val - y.val);
  // Require strong cylindrical/revolved normal anisotropy (min eigenvalue well below the other two; rejects spheres).
  if (!(eigs[1].val > 1e-12) || eigs[0].val > eigs[1].val * 0.35) return null;
  const col = eigs[0].col;
  const len = Math.hypot(v[0][col], v[1][col], v[2][col]);
  if (!(len > 1e-12)) return null;
  return canonicalizeAxisHemisphere(v[0][col] / len, v[1][col] / len, v[2][col] / len);
}

/**
 * Infers the dominant rotational axis of a turned or knurled mesh (cylinder, disc, knob, shaft,
 * or tilted/domed lathe body) by accumulating area across flat planar cap triangles, falling back
 * to the curved-barrel normal-covariance symmetry axis when no flat cap exists.
 * Falls back to `[0, 0, 1]` for isotropic shapes (e.g. spheres) or non-rotational finishes.
 */
export function resolveFinishAxis(
  finish: SurfaceFinish | null | undefined,
  explicitAxis: boolean,
  geometry: Pick<Geometry['data'], 'positions' | 'normals' | 'indices' | 'elementCount'> | null | undefined,
  fallback: Vec3 = [0, 0, 1],
): Vec3 {
  if (!finish) return fallback;
  if (explicitAxis && hasExplicitFinishAxis(finish)) return normalizeAxisVec(finish.axis!, fallback);
  if (!isRotationalFinishKind(finish.kind)) return hasExplicitFinishAxis(finish) ? normalizeAxisVec(finish.axis!, fallback) : fallback;
  if (!geometry || !geometry.positions || geometry.elementCount < 3) return fallback;
  const { positions, normals, indices, elementCount } = geometry;
  const hasNormals = Boolean(normals && normals.length >= 9);
  const clusters: { dir: [number, number, number]; weight: number }[] = [];
  let c00 = 0, c01 = 0, c02 = 0, c11 = 0, c12 = 0, c22 = 0;
  for (let t = 0; t + 2 < elementCount; t += 3) {
    const i0 = (indices ? indices[t] : t) * 3;
    const i1 = (indices ? indices[t + 1] : t + 1) * 3;
    const i2 = (indices ? indices[t + 2] : t + 2) * 3;
    if (i0 + 2 >= positions.length || i1 + 2 >= positions.length || i2 + 2 >= positions.length) continue;
    const ax = positions[i1] - positions[i0], ay = positions[i1 + 1] - positions[i0 + 1], az = positions[i1 + 2] - positions[i0 + 2];
    const bx = positions[i2] - positions[i0], by = positions[i2 + 1] - positions[i0 + 1], bz = positions[i2 + 2] - positions[i0 + 2];
    const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
    const area2 = Math.hypot(cx, cy, cz);
    if (!(area2 > 1e-12) || !Number.isFinite(area2)) continue;
    let nx = cx / area2, ny = cy / area2, nz = cz / area2;
    c00 += area2 * nx * nx; c01 += area2 * nx * ny; c02 += area2 * nx * nz;
    c11 += area2 * ny * ny; c12 += area2 * ny * nz; c22 += area2 * nz * nz;
    if (hasNormals && normals && i0 + 2 < normals.length && i1 + 2 < normals.length && i2 + 2 < normals.length) {
      const n0x = normals[i0], n0y = normals[i0 + 1], n0z = normals[i0 + 2];
      const n1x = normals[i1], n1y = normals[i1 + 1], n1z = normals[i1 + 2];
      const n2x = normals[i2], n2y = normals[i2 + 1], n2z = normals[i2 + 2];
      const d01 = n0x * n1x + n0y * n1y + n0z * n1z;
      const d02 = n0x * n2x + n0y * n2y + n0z * n2z;
      const d0f = Math.abs(n0x * nx + n0y * ny + n0z * nz);
      if (d01 < 0.999 || d02 < 0.999 || d0f < 0.998) continue;
    }
    // Canonicalize antipodal cap normals onto one hemisphere so top & bottom caps accumulate together.
    [nx, ny, nz] = canonicalizeAxisHemisphere(nx, ny, nz);
    let matched = false;
    for (let c = 0; c < clusters.length; c++) {
      const cl = clusters[c];
      if (cl.dir[0] * nx + cl.dir[1] * ny + cl.dir[2] * nz > 0.995) {
        cl.weight += area2;
        matched = true;
        break;
      }
    }
    if (!matched && clusters.length < 64) {
      clusters.push({ dir: [nx, ny, nz], weight: area2 });
    }
  }
  let best: { dir: [number, number, number]; weight: number } | null = null;
  for (let c = 0; c < clusters.length; c++) {
    if (!best || clusters[c].weight > best.weight) best = clusters[c];
  }
  if (best) return best.dir;
  return smallestCovarianceAxis(c00, c01, c02, c11, c12, c22) ?? fallback;
}

/** Computes the local bounding-box center of vertex positions; falls back to `[0, 0, 0]` if empty or non-finite. */
export function localBboxCenter(positions: ArrayLike<number> | null | undefined): Vec3 {
  if (!positions || positions.length < 3) return [0, 0, 0];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return [0, 0, 0];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) return [0, 0, 0];
  return [0.5 * minX + 0.5 * maxX, 0.5 * minY + 0.5 * maxY, 0.5 * minZ + 0.5 * maxZ];
}

/** Returns explicit finite `finish.origin`, or the mesh's local bbox center for rotational finishes when omitted. */
export function resolveFinishOrigin(
  finish: SurfaceFinish | null | undefined,
  explicitOrigin: boolean,
  bounds: Box3 | null,
  fallback: Vec3 = [0, 0, 0],
): Vec3 {
  if (!finish) return fallback;
  if (explicitOrigin) return finish.origin ? [finish.origin[0], finish.origin[1], finish.origin[2]] : fallback;
  if (isRotationalFinishKind(finish.kind) && bounds && bounds.min.every(Number.isFinite) && bounds.max.every(Number.isFinite)) {
    return [0.5 * bounds.min[0] + 0.5 * bounds.max[0], 0.5 * bounds.min[1] + 0.5 * bounds.max[1], 0.5 * bounds.min[2] + 0.5 * bounds.max[2]];
  }
  return finish.origin ? [finish.origin[0], finish.origin[1], finish.origin[2]] : fallback;
}

/**
 * Packs a surface finish kind and optional brush/mapping flags into the `object.finish.x` integer code:
 * bits 0..4 = finish kind (1..15, 0 = none), bit 5 = brushDir `'v'`, bits 6..7 = mapping (`0` radial/default, `1` triplanar, `2` axis).
 */
export function packSurfaceFinishCode(f: SurfaceFinish | null | undefined): number {
  if (!f) return 0;
  const kind = SURFACE_FINISHES.indexOf(f.kind) + 1;
  if (kind <= 0) return 0;
  const brushBit = f.brushDir === 'v' ? 32 : 0;
  const mapBits = f.mapping === 'triplanar' ? 64 : f.mapping === 'axis' ? 128 : 0;
  return kind | brushBit | mapBits;
}

/** A finish as packed: known kind, positive scale, strength 0–1, optional unit axis, explicit origin, brushDir & mapping. */
function finishOf(f: SurfaceFinish | null | undefined): PackedSurfaceFinish | null {
  if (!f || !SURFACE_FINISHES.includes(f.kind)) return null;
  const axis = hasExplicitFinishAxis(f) ? normalizeAxisVec(f.axis!) : undefined;
  const origin = hasExplicitFinishOrigin(f) ? ([f.origin![0], f.origin![1], f.origin![2]] as Vec3) : undefined;
  const brushDir = f.brushDir === 'u' || f.brushDir === 'v' ? f.brushDir : undefined;
  const mapping = f.mapping === 'radial' || f.mapping === 'triplanar' || f.mapping === 'axis' ? f.mapping : undefined;
  return { kind: f.kind, scale: Number.isFinite(f.scale) && f.scale! > 0 ? f.scale! : 1, strength: f.strength === undefined ? 0.5 : unit(f.strength),
    ...(axis ? { axis } : {}),
    ...(origin ? { origin } : {}),
    ...(brushDir ? { brushDir } : {}),
    ...(mapping ? { mapping } : {}) };
}


// (G13: scratch kept across frames — the object block's normal matrix and its 32-bit words.)
const packNormal = new Float64Array(16);
const packViews = new WeakMap<ArrayBuffer, Uint32Array>();
const packWords = (f: Float32Array): Uint32Array => { let u = packViews.get(f.buffer as ArrayBuffer); if (!u) { u = new Uint32Array(f.buffer); packViews.set(f.buffer as ArrayBuffer, u); } return u; };
