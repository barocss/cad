import type { Camera } from './camera.js';
import type { OrbitOptions } from './controls.js';
import type { BindGroup, Buffer, Pipeline, Texture } from './gpu.js';
import { parseColor, type Background, type Color, type Environment, type Light } from './lights.js';
import type { Vec3 } from './math.js';
import { Mesh, ViewerError } from './scene.js';

export type View = ReturnType<Texture['createView']>;

/** Byte size of one RefractParams uniform block (5 × vec4f = 80 bytes). */
export const REFRACT_PARAMS_BYTES = 80;

/** The ground grid on the plane across the camera's up axis. */
export interface GridOptions {
  visible?: boolean;
  /** Cell size; by default a power of ten fitted to the view distance. */
  cell?: number;
  /** Cells per major line (default 10). */
  major?: number;
  color?: Color;
  /** 0–1 (default 0.5). */
  opacity?: number;
  /** Offset of the plane along the up axis (default 0). */
  height?: number;
  /** Rendering style: `'lines'` (default architectural grid) or `'dots'` (subtle dotted studio floor). */
  style?: 'lines' | 'dots';
}

export type BackgroundInput = Color | { top: Color; bottom: Color } | 'transparent';

export const backgroundOf = (b: BackgroundInput | undefined): Background => {
  if (b === 'transparent') return null;
  if (b && typeof b === 'object' && !Array.isArray(b) && 'top' in b) return { top: parseColor(b.top), bottom: parseColor(b.bottom) };
  const c = parseColor(b as Color | undefined, [0.12, 0.125, 0.135]);
  return { top: c, bottom: c };
};

export const pixelRatioOf = (ratio: number): number => {
  if (!Number.isFinite(ratio) || ratio <= 0) throw new ViewerError('SIZE_INVALID', 'A pixel ratio must be finite and positive');
  return ratio;
};

/** Viewer rendering preset: `'cad'` preserves legacy lighting & edge overlays; `'product'` enables procedural studio softbox IBL & crevice AO; `'studio-warm'` uses warm-neutral `#f4f3ef` softbox fill. */
export type RenderStyle = 'cad' | 'product' | 'studio-warm';

export const renderStyleOf = (style: RenderStyle | undefined): RenderStyle => {
  if (style === undefined || style === 'cad') return 'cad';
  if (style === 'product' || style === 'studio-warm') return style;
  throw new ViewerError('MATERIAL_INVALID', `Unsupported renderStyle: ${String(style)}`);
};

/** CAD surface continuity and manufacturability inspection mode. */
export type SurfaceAnalysisMode = 'none' | 'zebra' | 'draft' | 'curvature';

/** Orientation of virtual reflection light strips in camera view space (`mode: 'zebra'`). */
export type SurfaceAnalysisAxis = 'horizontal' | 'vertical' | 'diagonal';

/** Mold pull direction in world space (`mode: 'draft'`). */
export type SurfaceAnalysisPullAxis = 'x' | 'y' | 'z' | '-x' | '-y' | '-z';
export type SurfaceAnalysisCurvatureMetric = 'mean' | 'gaussian' | 'max' | 'min';

/**
 * CAD surface analysis settings (Zebra stripes / Draft angle / Curvature heatmap).
 * When `mode` is `'none'` (default), the standard PBR surface shader runs untouched.
 */
export interface SurfaceAnalysisOptions {
  /** Analysis mode: `'none'` (default PBR), `'zebra'` (reflection lines), `'draft'` (pull angle), or `'curvature'` (curvature heatmap). */
  mode?: SurfaceAnalysisMode;
  /** Number of light/dark stripe cycles across the reflection hemisphere for `'zebra'` (default 16, clamped to 1–128). */
  stripeCount?: number;
  /** Stripe orientation in camera view space for `'zebra'`: `'horizontal'` (default), `'vertical'`, or `'diagonal'`. */
  axis?: SurfaceAnalysisAxis;
  /** Stripe contrast in 0–1 for `'zebra'` (default 0.92). */
  contrast?: number;
  /** World-space pull direction for `'draft'` analysis (default `'z'`, +Z up). */
  pullAxis?: SurfaceAnalysisPullAxis;
  /** Minimum draft-angle threshold in degrees for `'draft'` analysis (default 3°, clamped to 0.1–45°). */
  draftAngle?: number;
  /** Full-scale curvature sensitivity (1/world-unit) for `'curvature'` analysis (default 0.5, clamped to 0.01–100). */
  curvatureScale?: number;
  /** Curvature metric for `'curvature'` analysis: `'mean'` (default H), `'gaussian'` (signed K), `'max'` (|κ₁|), or `'min'` (|κ₂|). */
  curvatureMetric?: SurfaceAnalysisCurvatureMetric;
}

export const DEFAULT_SURFACE_ANALYSIS: Readonly<Required<SurfaceAnalysisOptions>> = Object.freeze({
  mode: 'none',
  stripeCount: 16,
  axis: 'horizontal',
  contrast: 0.92,
  pullAxis: 'z',
  draftAngle: 3,
  curvatureScale: 0.5,
  curvatureMetric: 'mean',
});

const PULL_AXES: readonly SurfaceAnalysisPullAxis[] = ['x', 'y', 'z', '-x', '-y', '-z'];
const CURVATURE_METRICS: readonly SurfaceAnalysisCurvatureMetric[] = ['mean', 'gaussian', 'max', 'min'];

export const surfaceAnalysisOf = (input: SurfaceAnalysisOptions | null | undefined): Readonly<Required<SurfaceAnalysisOptions>> => {
  if (input == null) return DEFAULT_SURFACE_ANALYSIS;
  if (typeof input !== 'object') throw new ViewerError('MATERIAL_INVALID', 'surfaceAnalysis must be an object or null');
  const mode = input.mode ?? 'none';
  if (mode !== 'none' && mode !== 'zebra' && mode !== 'draft' && mode !== 'curvature') {
    throw new ViewerError('MATERIAL_INVALID', `Unsupported surfaceAnalysis mode: ${String(mode)}`);
  }
  const axis = input.axis ?? 'horizontal';
  if (axis !== 'horizontal' && axis !== 'vertical' && axis !== 'diagonal') {
    throw new ViewerError('MATERIAL_INVALID', `Unsupported surfaceAnalysis axis: ${String(axis)}`);
  }
  const rawStripes = input.stripeCount ?? 16;
  if (typeof rawStripes !== 'number' || !Number.isFinite(rawStripes) || rawStripes <= 0) {
    throw new ViewerError('MATERIAL_INVALID', 'surfaceAnalysis.stripeCount must be a positive finite number');
  }
  const rawContrast = input.contrast ?? 0.92;
  if (typeof rawContrast !== 'number' || !Number.isFinite(rawContrast)) {
    throw new ViewerError('MATERIAL_INVALID', 'surfaceAnalysis.contrast must be a finite number');
  }
  const pullAxis = input.pullAxis ?? 'z';
  if (!PULL_AXES.includes(pullAxis)) {
    throw new ViewerError('MATERIAL_INVALID', `Unsupported surfaceAnalysis pullAxis: ${String(pullAxis)}`);
  }
  const rawDraftAngle = input.draftAngle ?? 3;
  if (typeof rawDraftAngle !== 'number' || !Number.isFinite(rawDraftAngle) || rawDraftAngle <= 0) {
    throw new ViewerError('MATERIAL_INVALID', 'surfaceAnalysis.draftAngle must be a positive finite number');
  }
  const rawCurvatureScale = input.curvatureScale ?? 0.5;
  if (typeof rawCurvatureScale !== 'number' || !Number.isFinite(rawCurvatureScale) || rawCurvatureScale <= 0) {
    throw new ViewerError('MATERIAL_INVALID', 'surfaceAnalysis.curvatureScale must be a positive finite number');
  }
  const curvatureMetric = input.curvatureMetric ?? 'mean';
  if (!CURVATURE_METRICS.includes(curvatureMetric)) {
    throw new ViewerError('MATERIAL_INVALID', `Unsupported surfaceAnalysis curvatureMetric: ${String(curvatureMetric)}`);
  }
  return Object.freeze({
    mode,
    stripeCount: Math.max(1, Math.min(128, rawStripes)),
    axis,
    contrast: Math.max(0, Math.min(1, rawContrast)),
    pullAxis,
    draftAngle: Math.max(0.1, Math.min(45, rawDraftAngle)),
    curvatureScale: Math.max(0.01, Math.min(100, rawCurvatureScale)),
    curvatureMetric,
  });
};

export interface DeviceLostInfo {
  readonly reason: string;
  readonly message: string;
}

export interface ViewerOptions {
  /** 4× multisampling (default true). */
  antialias?: boolean;
  /** The labels' font (G15), a CSS font family with an optional weight ("500 'IBM Plex Mono', monospace"): one the page already has. */
  labelFont?: string;
  /** Canvas background (sRGB): a colour, a vertical gradient, or 'transparent' (the page shows through). */
  background?: BackgroundInput;
  /** Device pixels per CSS pixel; default devicePixelRatio, capped at 2. */
  pixelRatio?: number;
  /** Orbit controls on the canvas (default true), with options. */
  controls?: boolean | OrbitOptions;
  lights?: Light[];
  environment?: Environment;
  /** Rendering style: `'cad'` (default) or `'product'` (procedural WGSL studio softbox IBL, crevice AO, soft shadow fade). */
  renderStyle?: RenderStyle;
  camera?: Partial<Pick<Camera, 'projection' | 'position' | 'target' | 'up' | 'fovY'>>;
  /** A ground grid (default none). */
  grid?: boolean | GridOptions;
  /** CAD surface continuity analysis mode (Zebra stripes / reflection lines; default none). */
  surfaceAnalysis?: SurfaceAnalysisOptions | null;
  /** Follow the canvas's CSS size (default true); false: the application sets the backing size with setSize. */
  autoResize?: boolean;
  /** GPU errors the browser reports outside any check (default: console.error). */
  onError?: (message: string) => void;
  /** Called immediately when the GPUDevice or canvas context is lost and automatic recovery begins. */
  onDeviceLost?: (info: DeviceLostInfo) => void;
  /** Called after a lost device has been replaced and the active scene re-uploaded. */
  onRecover?: () => void;
  /** Called when automatic device-loss recovery fails; the original error is attached as `cause`. */
  onRecoverError?: (error: ViewerError & { cause: unknown }) => void;
  /**
   * Host-driven frames: the viewer asks the host for a frame (a mesh, light or size changed) instead of scheduling its
   * own, and the host calls render() once in its own animation frame. An application that renders the viewer in its
   * frame loop then draws one frame per animation frame, not its own and the viewer's (PERF3 A2).
   */
  onRequestRender?: () => void;
}

export interface PickHit {
  mesh: Mesh;
  /** World point under the pixel. */
  point: Vec3;
  /** The triangle of the mesh's geometry under the pixel, when a ray finds it. */
  triangle: number | null;
  /** That triangle's face id (GeometryInput.faces), when the geometry has them. */
  face: number | null;
  /** Which instance, for an instanced mesh. */
  instance: number | null;
  /** Reversed depth of the pixel (1 near, 0 far). */
  depth: number;
  /** On the clip plane's cap of the mesh (triangle and face are null then). */
  cap?: boolean;
  /** On a cap: the index of its clip plane in clipPlanes (G19). */
  capPlane?: number;
  /** The mesh's scalar field at the point (G6: its triangle's, or its vertices' interpolated), when it has one; NaN where none. */
  scalar?: number;
}

export interface LineHit {
  mesh: Mesh;
  /** The segment of the mesh's geometry nearest the point, and its id (GeometryInput.edges). */
  segment: number; edge: number | null;
  /** The nearest world point on the segment, and its distance from the point on screen (CSS pixels). */
  point: Vec3; distance: number;
}

/**
 * A text label (G15): its text (lines split at '\n'), where it is, and how it looks. A screen label is `size` CSS pixels
 * high (default 12) whatever the zoom, placed by `align` (0–1 across and down its box; default its centre) and `offset`
 * (CSS pixels); with `plane` it lies on a plane in the world (along its right and up), `size` its height in world units.
 * `background`: a rounded box behind it, `padding` and `radius` in CSS pixels (scaled with a plane label), a 1-pixel border.
 */
export interface TextLabel {
  text: string;
  at: ArrayLike<number>;
  size?: number;
  color?: Color;
  align?: readonly [number, number];
  offset?: readonly [number, number];
  background?: { color: Color; opacity?: number; padding?: number; radius?: number; border?: Color | null } | null;
  plane?: { right: ArrayLike<number>; up: ArrayLike<number> } | null;
}

/** A point picked (G8): its mesh, its index (the geometry's element: its vertex, or its entry in indices), where it is, and its distance on screen (CSS pixels). */
export interface PointHit { mesh: Mesh; index: number; point: Vec3; distance: number }

/** The passes a frame draws meshes in (O10): where a mesh's draws went. Caps include their probes. */
export type FramePass = 'shadow' | 'surface' | 'transparent' | 'oit' | 'hiddenLines' | 'caps' | 'outlineMask';
export const FRAME_PASSES: readonly FramePass[] = ['shadow', 'surface', 'transparent', 'oit', 'hiddenLines', 'caps', 'outlineMask'];

/**
 * What a mesh cost the last frame drawn while Viewer.costs is on (O10): its draw calls, the primitives they drew, and
 * its draws by pass. Work counts, not time: a frame's time is FrameStats.cpuTime.
 */
export interface MeshCost { draws: number; triangles: number; lines: number; points: number; passes: Record<FramePass, number> }

export const zeroCost = (c: MeshCost): void => {
  c.draws = 0; c.triangles = 0; c.lines = 0; c.points = 0;
  const p = c.passes;
  p.shadow = 0; p.surface = 0; p.transparent = 0; p.oit = 0; p.hiddenLines = 0; p.caps = 0; p.outlineMask = 0;
};

export const newCost = (): MeshCost => ({
  draws: 0, triangles: 0, lines: 0, points: 0,
  passes: { shadow: 0, surface: 0, transparent: 0, oit: 0, hiddenLines: 0, caps: 0, outlineMask: 0 },
});

/** The viewer's running counts; `cpuTime` is the last frame's CPU time to record and submit it, in milliseconds. */
export interface FrameStats { frames: number; drawCalls: number; culled: number; triangles: number; lines: number; points: number; deviceLosses: number; cpuTime: number }

/** Built-in pipelines by name; a shader material's are `shader<id>:<variant>`. */
export type PipelineKey = string;
/** The scene target: linear, half float (blendable and multisampled everywhere). */
export const SCENE_FORMAT = 'rgba16float';
export const SAMPLES = 4;
/** The caps' samples (G9): a triangle's key a sample, 2 bytes (was rgba16float's 8: its depth's bits and a flag). */
export const CAP_SAMPLES_FORMAT = 'r16uint';
/** Clean object blocks a dirty run may span (writeUniforms). */
export const OBJECT_RUN_GAP = 4;
/** G11's order-independent transparency: the accumulation (premultiplied colour × weight) and the revealage. */
export const OIT_ACCUM = 'rgba16float';
export const OIT_REVEAL = 'r16float';

/** Whether a mesh goes through the order-independent pass (G11): a see-through surface (a shadow catcher darkens, it stays). */
export const oitSurface = (m: Mesh): boolean => m.geometry.topology === 'triangles' && (m.transparent || m.material.ghost === true) && !m.material.shadowOnly;

export const sortKeys = new Map<Mesh, number>();
const pipelineIds = new Map<string, number>();
export const pipelineOrder = (key: string): number => {
  let i = pipelineIds.get(key);
  if (i === undefined) { i = pipelineIds.size; pipelineIds.set(key, i); }
  return i;
};
export const byPipeline = (a: Mesh, b: Mesh): number => {
  const x = sortKeys.get(a)!, y = sortKeys.get(b)!;
  return x < y ? -1 : x > y ? 1 : 0;
};
export const farFirst = (a: { d: number }, b: { d: number }): number => b.d - a.d;

export type SurfaceDescriptorFn = (
  module: object,
  lit: boolean,
  two: boolean,
  transparent: boolean | 'oit',
  decal?: boolean,
) => object;

export interface ViewerTargets {
  width: number;
  height: number;
  msaa: Texture | null;
  scene: Texture;
  depth: Texture;
  mask: Texture;
  maskDepth: Texture;
  capFront: Texture;
  capFrontSamples: Texture | null;
  output: BindGroup;
  views: {
    msaa: View | null;
    scene: View;
    depth: View;
    mask: View;
    maskDepth: View;
    capFront: View;
    capFrontSamples: View | null;
  };
}

export interface ViewerBloomChain {
  targets: ViewerTargets;
  levels: Texture[];
  views: View[];
  prefilter: BindGroup;
  down: BindGroup[];
  up: BindGroup[];
  params: Buffer[];
  output: BindGroup;
}

export interface ViewerFocusPass {
  targets: ViewerTargets;
  color: Texture;
  params: Buffer;
  group: BindGroup;
  output: BindGroup;
  bloom: Texture;
}

export interface ViewerPipelineBundle {
  pipelines: Map<PipelineKey, Pipeline>;
  materialLayout: object;
  surfaceLayout: object;
  refractLayout: object;
  atlasLayout: object;
  surfaceDescriptor: SurfaceDescriptorFn;
}
