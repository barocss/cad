// Backend-agnostic viewport scene state, theme, overlay, selection, and transform policy
// shared between the WebGPU (`gpuRenderer.ts`) and WebGL2 (`renderer.ts`) renderers.
import { BASE } from '@barocss/cad-model/assembly/mates';
import type { CanvasMimeType, DocPlane } from '@barocss/cad-model/doc';
import { fmt } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { DisplayMesh, Vec3 } from '@barocss/cad-model/engine/mesh';
import { multiply } from '@barocss/gpu/viewer';
import type { ProposalOverlay } from '../engine/client';
import type { OrbitCamera } from './camera';
import type { CamDisplay } from './camDisplay';
import type { ClearanceDisplay } from './clearanceDisplay';
import { EDGE_OPACITY, FADED, GHOST_OPACITY, HATCH_OPACITY, ISOLATION_WIREFRAME_EDGE_OPACITY, PALETTE, THREAD_OPACITY, XRAY_OPACITY } from './displayPolicy';
import type { FrameCost } from './frameCost';
import type { InstanceRenderLooks } from './instanceLook';
import type { OverlayDrawing } from './overlayDrawing';
import type { PrintDisplay } from './printDisplay';
import type { ViewportRecoveryNotice } from './viewportRecovery';

export interface FaceRef { body: number; face: number }
export interface EdgeRef { body: number; edge: number }
export interface CanvasVisual {
  readonly id: string;
  readonly blob: string;
  readonly mimeType: CanvasMimeType;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly resolvedPlane: DocPlane;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly rotationDeg: number;
  readonly scale: number;
  readonly flipX?: boolean;
  readonly flipY?: boolean;
  readonly opacity: number;
  readonly selected?: boolean;
}
export type DisplayMode =
  | 'shaded-with-edges'
  | 'technical'
  | 'matcap-clay'
  | 'matcap-steel'
  | 'matcap-ceramic'
  | 'matcap-anodized'
  | 'hidden-lines-removed'
  | 'hidden-lines-dashed'
  | 'wireframe'
  | 'x-ray';
export type MatCapDisplayPreset = 'studio-clay' | 'brushed-steel' | 'ceramic-white' | 'anodized-aluminum';
export interface DisplayModeStatus { requested: DisplayMode; effective: DisplayMode; supported: boolean; reason?: string }

export const lineDisplayMode = (mode: DisplayMode): boolean =>
  mode === 'hidden-lines-removed' || mode === 'hidden-lines-dashed' || mode === 'wireframe';

const DISPLAY_MODE_MATCAP_PRESET: Readonly<Partial<Record<DisplayMode, MatCapDisplayPreset>>> = {
  'matcap-clay': 'studio-clay',
  'matcap-steel': 'brushed-steel',
  'matcap-ceramic': 'ceramic-white',
  'matcap-anodized': 'anodized-aluminum',
};

/** Returns the `@barocss/gpu` MatCap preset name when `mode` is a MatCap display mode, else `null`. */
export const matCapPresetOfDisplayMode = (mode: DisplayMode): MatCapDisplayPreset | null =>
  DISPLAY_MODE_MATCAP_PRESET[mode] ?? null;

const KNOWN_DISPLAY_MODES: ReadonlySet<string> = new Set([
  'shaded-with-edges', 'technical', 'matcap-clay', 'matcap-steel', 'matcap-ceramic', 'matcap-anodized',
  'hidden-lines-removed', 'hidden-lines-dashed', 'wireframe', 'x-ray',
]);

/** Unsupported requests preserve the last effective appearance and leave geometry/clip state alone. */
export function displayModeStatus(
  view: Pick<ViewState, 'displayMode' | 'displayModeUnsupported'>,
  previous: DisplayMode,
  localReason?: string,
): DisplayModeStatus {
  const requested = view.displayMode ?? 'shaded-with-edges';
  const known = KNOWN_DISPLAY_MODES.has(requested);
  const reason = !known ? 'Unknown CAD display mode.' : requested === 'shaded-with-edges' ? undefined : view.displayModeUnsupported ?? localReason;
  return { requested, effective: reason ? previous : requested, supported: !reason, ...(reason ? { reason } : {}) };
}

export type IsolationContextMode = 'hide' | 'ghost' | 'wireframe';

export type PeekHiddenTarget =
  | { kind: 'body'; bodyIndex: number; bodyKey: string; state: 'hidden' | 'ghost' }
  | { kind: 'instance-body'; instanceId: string; bodyIndex: number; bodyKey: string; state: 'hidden' | 'ghost' };

export interface ViewState {
  /** Appearance only: leaves document, geometry and picking authority unchanged. */
  displayMode?: DisplayMode;
  /** Scope guard from the viewport for combinations an adapter cannot observe. */
  displayModeUnsupported?: string;
  hoverFace: FaceRef | null; hoverEdge: EdgeRef | null;
  selectedFaces: FaceRef[]; selectedEdges: EdgeRef[]; selectedBodies: number[];
  offsets: Map<number, Vec3>;
  /** Bodies shown moved by a matrix (column-major 4 × 4) while a gizmo drags them (its turn too, on WebGL2 as well: G16). */
  transforms?: Map<number, Float64Array>;
  ghostBodies: Set<number>;
  /** Per-body opacity in [0.1, 1] (omitted / 1 = opaque). */
  bodyOpacities?: Map<number, number>;
  /** Session-only focus: other solids fade/hide/wireframe and have no pick authority. */
  isolatedInstances?: readonly string[];
  /** Base bodies kept opaque/pickable when isolating. */
  isolatedBodies?: ReadonlySet<number>;
  /** How non-isolated context renders: 'hide', 'ghost' (default), or 'wireframe'. */
  isolationContextMode?: IsolationContextMode;
  /** Temporary peek preview for a hidden/ghost body or instance body under cursor. */
  peekTarget?: PeekHiddenTarget | null;
  /** Bodies' own colours (0…1 RGB) in the modelling view, by index; the rest are the theme's grey. */
  bodyColors?: Map<number, [number, number, number]>;
  /** Bodies' engineering material ids (e.g. al6061, steel, abs) by index for default Render PBR fallback. */
  bodyMaterials?: Map<number, string>;
  bodyLookKeys?: Map<number, string>;
  /** Colours of single faces, by body and face index (WebGPU only). */
  faceColors?: Map<number, Map<number, [number, number, number]>>;
  /** Bodies hidden in the browser: not drawn, not picked. */
  hiddenBodies?: Set<number>;
  /** A body pointed at elsewhere (its row in the browser): lit a little, as a hover. */
  hoverBody?: number;
}

export type ThemeName = 'dark' | 'light';

/**
 * A placed part's bodies (in the world, as placed) and thread rings; with its placement (column-major 4 × 4), copies of the
 * same tessellation share one geometry, drawn through the placements' difference (G10).
 */
export interface InstanceItem {
  id: string; bodies: BodyResult[]; threads?: Float32Array; placement?: Float64Array;
  /** The bodies' looks by body key (roadmap 10 ①): the occurrence's colour, face colours, hidden. A body without an entry is drawn in the base colour. */
  looks?: InstanceRenderLooks;
  /** CPU section packet provenance; absent means the original body/face/edge ordinal. */
  sourceBodies?: readonly number[];
  sourceFaces?: readonly (readonly number[])[];
  sourceEdges?: readonly (readonly number[])[];
  hatch?: SectionHatch;
}

/** The mould as the viewport shows it (G6): the loops (world polylines), the halves' bodies, the pull and the spread. */
export interface MouldShown { pull: Vec3; loops: { points: Vec3[]; closed: boolean }[]; plus: BodyResult[]; minus: BodyResult[]; spread: number }

/** A proposal's added and removed material (G12): the view triad's green and red. */
export const PROPOSAL_ADDED = '#57b26b', PROPOSAL_REMOVED = '#e5534b';
/** A chip's height and the gap to the next (CSS px): 12 px type, 4 px padding, 2 px apart. */
export const PROPOSAL_CHIP_STEP = 22;

/**
 * Where a proposal's volume chips stand (G12): over their material's box top, or — both shown — one above the other over
 * the two boxes' top, so they never meet however the view turns.
 * `stack`: 0 the lower, 1 the one above it.
 */
export function proposalChips(view: ProposalOverlay): { side: 'added' | 'removed'; at: Vec3; stack: number; text: string }[] {
  const shown = (['added', 'removed'] as const).filter(side => !!view[side]?.mesh.indices.length);
  if (!shown.length) return [];
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const side of shown) growBounds(lo, hi, view[side]!.mesh.bounds);
  const at: Vec3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, hi[2]];
  const scoped = view.stockRemovedMM3 !== undefined;
  return shown.map((side, stack) => {
    const volume = view[side]!.volume, sign = side === 'added' ? '+' : '−';
    const text = scoped ? `Scene ${sign}${fmt(volume)} mm³` : `${sign}${Math.round(volume).toLocaleString('en-US')} mm³`;
    return { side, at, stack, text };
  });
}

/** World points for an overlay (G8): a colour each (sRGB 0–1, rgb) or one; size and border in CSS pixels. */
export interface OverlayPoints {
  positions: ArrayLike<number>;
  colors?: ArrayLike<number>;
  color?: string;
  size: number;
  shape?: 'circle' | 'square';
  border?: { width: number; color: string };
  opacity?: number;
  over?: boolean;
  hidden?: number;
}

/**
 * Text labels for an overlay (G15): each at a world point, sized in CSS pixels (or on a plane, in world units); one look
 * for the set — a colour, a chip behind each (fill and border), its opacity and depth rule as the overlay lines'.
 */
export interface OverlayLabels {
  labels: { text: string; at: ArrayLike<number>; size?: number; align?: readonly [number, number]; offset?: readonly [number, number]; plane?: { right: ArrayLike<number>; up: ArrayLike<number> } | null }[];
  color: string;
  chip?: { fill: string; border?: string; padding?: number } | null;
  opacity?: number;
  over?: boolean;
  hidden?: number;
}

/** World line segments for an overlay (G7): six numbers a segment; a colour (CSS, sRGB), a width and dashes in CSS pixels. */
export interface OverlayLines {
  segments: ArrayLike<number>;
  color: string;
  width: number;
  opacity?: number;
  dash?: readonly [number, number];
  /** Drawn over the scene, not hidden by surfaces (the SubD cage, the thing edited). */
  over?: boolean;
  /** Its parts behind surfaces drawn too, at this share of its opacity (0 – 1; default 0: hidden). */
  hidden?: number;
}

/** The section's planes on the GPU (G2, G19); `hatch`: the caps' hatch spacing (mm, G19.3), null for none. */
export interface SectionClip { /** Session-only whole occurrences kept uncut for a single plane. */ excludedInstances?: readonly string[]; planes: { normal: Vec3; offset: number }[]; bodies: boolean; hatch?: number | null; /** A cut-out (G20): kept on any plane's kept side. */ cutout?: boolean }
/** The hatch on the cut drawn as lines (G19.3): each body's (by its index) segments, six numbers each. */
export type SectionHatch = readonly { body: number; segments: Float32Array }[];

/** Path-tracing session creation options (including interactive temporal reprojection). */
export interface RenderPathTraceOptions {
  width?: number;
  height?: number;
  bounces?: number;
  temporalReprojection?: boolean;
}

/** Interactive WebGPU path tracing session statistics (when supported by the backend). */
export interface RenderPathTraceStats {
  readonly samples: number;
  readonly cameraUpdates: number;
  readonly temporalEnabled: boolean;
  readonly temporalFrames: number;
  readonly envCdfCacheHit: boolean;
}

/** Progressive path tracing session; supports optional live camera updates with temporal reprojection. */
export interface RenderPathTraceSession {
  readonly width: number; readonly height: number; readonly samples: number; readonly running: boolean;
  sample(count?: number): Promise<number>;
  start(onProgress?: (samples: number) => void): Promise<void>;
  stop(): void;
  capture(denoise?: boolean): Promise<{ width: number; height: number; samples: number; data: Uint8Array }>;
  setCamera?(camera: unknown): Promise<void>;
  interactiveStats?(): RenderPathTraceStats;
  dispose(): void;
}

export interface ConnectionHighlights {
  instances: readonly string[];
  base?: boolean;
}

/** What the viewport draws with: the WebGL2 Renderer (`renderer.ts`), or the WebGPU one (`gpuRenderer.ts`). */
export interface ViewRenderer {
  /** Private Studio feedback, after a recovered frame and its device queue have completed. */
  setRecoveryHost?(host: (notice: ViewportRecoveryNotice) => void): void;
  /** Host-driven frames (GPU viewer): its own frame requests go here instead of to its own animation frame (PERF3 A2). */
  setRequestHost?(request: () => void): void;
  aoEnabled: boolean;
  /** While the camera moves: ambient occlusion is left out (it comes back, unchanged, when the camera stops). */
  interacting: boolean;
  setTheme(name: ThemeName): void;
  setBodies(results: BodyResult[]): void;
  setState(view: ViewState): void;
  /** Current-pose assembly analysis, separate from native bodies and picking; null clears it. */
  setClearanceDisplay?(display: ClearanceDisplay | null): void;
  /** Model print-layer output in bed coordinates, independent of native geometry and IDs. */
  setPrintDisplay?(display: PrintDisplay | null): void;
  /** G23 CNC: the stock, paths, remaining stock and tool in world coordinates, independent of native geometry and IDs. */
  setCamDisplay?(display: CamDisplay | null): void;
  /** G24: the drawing's annotation lines and heads on the model (world), display only; null clears them. */
  setAnnotationDrawings?(drawings: readonly OverlayDrawing[] | null): void;
  /** Linked KiCad PCB copper, solder-mask, silkscreen, and courtyard display overlays; null clears them. */
  setPcbDrawings?(drawings: readonly OverlayDrawing[] | null): void;
  /** G25: the renderer's GPU device for compute passes (WebGPU only; null while it is not ready). */
  computeDevice?(): object | null;
  getDisplayModeStatus?(): DisplayModeStatus;
  render(camera: OrbitCamera, view: ViewState): void;
  /** O10: count each body's draws and primitives in the frames drawn (off by default; read-only — nothing drawn changes). */
  trackFrameCost(on: boolean): void;
  /** O10: the last frame tracked in each display mode, for the bodies shown now (work counts, not time). */
  frameCosts(): Partial<Record<DisplayMode, FrameCost>>;
  /** #1667: read-only live WebGPU technical shading, per-part ISO cap hatching, and GPU silhouette state. */
  technicalSectionStats?(): {
    backend: 'webgpu';
    displayMode: DisplayMode;
    clipActive: boolean;
    clipPlanesCount: number;
    partCount: number;
    technicalInstancesActive: number;
    hatchedCapCount: number;
    distinctHatchStyles: { angle: number; spacing: number; pattern: string }[];
    gpuSilhouetteMeshCount: number;
    gpuSilhouetteClippedCount: number;
    viewerStats: { cpuTime: number; drawCalls: number; triangles: number; deviceLosses: number };
  };
  /** The visible surface's world point, including curved faces, instances and section caps (Render focus). */
  pickSurfacePoint?(x: number, y: number, camera: OrbitCamera): Vec3 | null;
  pickFace(x: number, y: number, camera: OrbitCamera, view: ViewState): FaceRef | null;
  pickEdge(x: number, y: number, camera: OrbitCamera, view: ViewState, radius?: number, frontOnly?: boolean): EdgeRef | null;
  bounds(visibleOnly?: boolean): { min: Vec3; max: Vec3 } | null;
  dispose?(): void;
  /** Render settings (the Render workspace; WebGPU only). */
  setRender?(settings: import('@barocss/cad-model/engine/render').RenderSettings | null): void;
  /** The frame as a PNG. */
  capture?(): Promise<Blob>;
  /** Create a progressive WebGPU path-tracing session (with optional temporal reprojection). */
  createPathTrace?(camera: OrbitCamera, options?: RenderPathTraceOptions): Promise<RenderPathTraceSession>;
  /** Synchronize the active viewport camera into a running path-tracing session without rebuilding its BVH. */
  syncPathTraceCamera?(session: RenderPathTraceSession, camera: OrbitCamera): Promise<void>;
  /** Read-only GPU-driven large-assembly batching & culling stats for the current mesh assembly. */
  meshAssemblyGpuDrivenStats?(): import('./meshAssembly').MeshAssemblyGpuDrivenStats;
  /** Zebra stripes or the curvature map on the bodies (WebGPU only; null: off). */
  setAnalysis?(mode: import('./analysis').Analysis | null): void;
  /** Cosmetic thread rings (line segments, WebGPU only). */
  setThreads?(lines: Float32Array): void;
  /** See-through tool regions (a hole's whole cylinder) as a mesh and its rims (WebGPU only). */
  setRegions?(mesh: ReturnType<typeof import('@barocss/cad-model/app/holeRegion').regionMesh> | null): void;
  /** Direct curves and surfaces, and the one under a point (WebGL2 too: G16). */
  setDirect?(items: import('@barocss/cad-model/engine/direct').DirectDisplay[], selected: readonly string[]): void;
  /** Parametric Reference Canvases (PNG/JPEG/SVG textured quads in 3D plane coordinates). */
  setCanvases?(canvases: readonly CanvasVisual[] | null): void;
  pickDirect?(x: number, y: number, camera: OrbitCamera): string | null;
  /** Placed instances of other parts, and the one under a point. */
  setInstances?(items: InstanceItem[], selected: readonly string[]): void;
  /** RS2: the links in contact as a motion plays (instance ids; BASE, the part's own bodies), marked in the error colour. */
  setContactLinks?(links: readonly string[]): void;
  /** Assembly Steps: visible mate partner bodies and base highlighted in amber ACCENT (read-only overlay). */
  setConnectionHighlights?(highlights: ConnectionHighlights | null): void;
  /** WebGL2: the frame drawn again in this task, before its canvas is read (the video recorder). */
  drawNow?(): void;
  /** Instances shown moved by a matrix each (column-major 4 × 4; posed, exploded), the rest as placed (G1). */
  setInstanceTransforms?(transforms: ReadonlyMap<string, Float64Array> | null): void;
  /** The section's clip plane (WebGPU only, G2): the placed parts cut and capped, the part's bodies too when `bodies`. */
  setClip?(clip: SectionClip | null): void;
  /**
   * The hatch on the cut as lines (G19.3): on WebGL2 the clipped bodies' caps, on either the exact section's cut faces — a
   * line 1 CSS pixel wide, the face's colour × 0.45 under it; null none.
   */
  setSectionHatch?(hatch: SectionHatch | null): void;
  /** Analysis maps on the bodies (WebGPU only, G6): each body's scalar field in its colour map; null: the bodies' own look. */
  setScalarMaps?(maps: readonly import('./scalarMaps').ScalarMap[] | null): void;
  /** The map's value under a point (WebGPU only, G6), or null off the mapped bodies. */
  scalarAt?(x: number, y: number, camera: OrbitCamera, expectedMaps?: readonly import('./scalarMaps').ScalarMap[] | null): number | null;
  /**
   * The mould's view (WebGPU only, G6): its parting loops as lines and its halves see-through, spread apart along the pull
   * by `spread` (mm); while the halves show, picks reach only them (pickHalf), the part's bodies none.
   */
  setMould?(view: MouldShown | null): void;
  /** Isoclines (WebGPU only, G6): world polylines drawn with the draft map, or none. */
  setIsoclines?(lines: readonly { points: readonly Vec3[]; closed: boolean }[] | null): void;
  /**
   * Overlay lines drawn by the engine (WebGPU only, G7) — what were SVG paths projected every frame: world segments under a
   * key, uploaded once and depth-tested (or over the scene); null removes them. Not picked, clipped or counted in the bounds.
   */
  setOverlayLines?(key: string, lines: OverlayLines | null): void;
  /** Overlay points drawn by the engine (WebGPU only, G8): sprites at world points under a key (the overlay lines' keys apart). */
  setOverlayPoints?(key: string, points: OverlayPoints | null): void;
  /**
   * A proposal's diff (G12): the material it adds (green) and takes away (red) as see-through decals over the bodies, with
   * their edges and a volume chip each; null removes them.
   */
  setProposalOverlay?(view: import('../engine/client').ProposalOverlay | null): void;
  /** Overlay labels drawn by the engine (WebGPU only, G15) under a key — readouts, chips and drawings' texts. */
  setOverlayLabels?(key: string, labels: OverlayLabels | null): void;
  /** Current submitted padded glyph quads; canvas-local CSS pixels, not occlusion proof. */
  overlayLabelBounds?(key: string, camera: OrbitCamera): import('./pmiGpuBounds').PmiGlyphSnapshot | null;
  /** The overlay lines and points shown, segments or points a key (G7, G8; for the flow). */
  overlayLines?(): Record<string, number>;
  /** The overlay labels' texts, a key (G15; for the flow). */
  overlayTexts?(): Record<string, string[]>;
  pickHalf?(x: number, y: number, camera: OrbitCamera): { half: '+' | '-'; index: number } | null;
  pickInstance?(x: number, y: number, camera: OrbitCamera): string | null;
  /** Nearest kept surface: original native face, or face -1/cap true for an instance-only generated cap hit. */
  pickInstanceFace?(x: number, y: number, camera: OrbitCamera): { id: string; body: number; face: number; cap?: true } | null;
  pickInstanceEdge?(x: number, y: number, camera: OrbitCamera, radius?: number): { id: string; body: number; edge: number } | null;
  setInstanceFaces?(faces: readonly { id: string; body: number; face: number }[]): void;
  /** One instance shown moved by a matrix (column-major 4 × 4) while it is dragged; null: as placed. */
  setInstancePreview?(preview: { id: string; matrix: Float64Array } | null): void;
}

// ---- Shared themes & palette constants ----

export interface ViewportThemePalette {
  selection: Vec3;
  selectionHover: Vec3;
  bgTop: Vec3;
  bgBottom: Vec3;
  grid: Vec3;
  base: Vec3;
  edge: Vec3;
  ao: number;
  shadow: number;
}

export interface GpuViewportTheme extends ViewportThemePalette {
  gridOpacity: number;
}

export interface GlViewportTheme extends ViewportThemePalette {
  amb: number;
  gridAlpha: number[];
}

export const GPU_THEMES: Record<ThemeName, GpuViewportTheme> = {
  dark: { ...PALETTE.dark, gridOpacity: 0.16, ao: 0.9, shadow: 0.45 },
  light: { ...PALETTE.light, gridOpacity: 0.14, ao: 0.8, shadow: 0.28 },
};

export const GL_THEMES: Record<ThemeName, GlViewportTheme> = {
  dark: { ...PALETTE.dark, amb: 0.18, gridAlpha: [0.12, 0.26], shadow: 0.55, ao: 0.85 },
  light: { ...PALETTE.light, amb: 0.34, gridAlpha: [0.10, 0.22], shadow: 0.32, ao: 0.75 },
};

/** RS2: a link in contact as a motion plays, the error colour. */
export const CONTACT_COLOR: Vec3 = [0.92, 0.27, 0.24];

/** Shared direct-object styling across WebGPU (hex) and WebGL2 (RGB/RGBA float). */
export const DIRECT_LOOK_HEX = {
  surface: '#8fb3d9',
  curve: '#5ec8e5',
  isos: '#f3f5f7',
  controls: '#c9a3ff',
} as const;

export const DIRECT_LOOK_RGBA = {
  surface: [0.561, 0.702, 0.851],
  curve: [0.369, 0.784, 0.898, 1],
  isos: [0.953, 0.961, 0.969, 0.55],
  controls: [0.788, 0.639, 1, 1],
} as const;

/** Device pixels per CSS pixel, clamped to [1, 3] for both WebGPU and WebGL2 viewports. */
export const viewportPixelRatio = (): number => {
  const w = (globalThis as { window?: { devicePixelRatio?: number } }).window;
  return Math.min(3, Math.max(1, (w?.devicePixelRatio ?? globalThis.devicePixelRatio) || 1));
};

// ---- Shared selection, isolation, and opacity policy ----

/** Whether any session isolation filter (instances and/or base bodies) is active. */
export function hasActiveIsolation(view: Pick<ViewState, 'isolatedInstances' | 'isolatedBodies'> | null | undefined): boolean {
  return !!(view?.isolatedInstances?.length || view?.isolatedBodies?.size);
}

/** Whether a base body is outside the active session isolation set. */
export function isBodyIsolatedOut(view: Pick<ViewState, 'isolatedInstances' | 'isolatedBodies'> | null | undefined, bodyIndex: number): boolean {
  return hasActiveIsolation(view) && !view?.isolatedBodies?.has(bodyIndex);
}

/** Whether an instance is faded/contexted out due to active session-only isolation. */
export function isInstanceFaded(view: Pick<ViewState, 'isolatedInstances' | 'isolatedBodies'> | null | undefined, id: string): boolean {
  return hasActiveIsolation(view) && !view?.isolatedInstances?.includes(id);
}

/** Exact set equality for contact-link updates. */
export function sameStringSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) if (!b.has(item)) return false;
  return true;
}

/** Exact equality for two optional string arrays (empty and null/undefined are both treated as none). */
export function sameStringArray(a: readonly string[] | null | undefined, b: readonly string[] | null | undefined): boolean {
  const lenA = a?.length ?? 0, lenB = b?.length ?? 0;
  if (lenA !== lenB) return false;
  if (a === b || lenA === 0) return true;
  for (let i = 0; i < lenA; i++) if (a![i] !== b![i]) return false;
  return true;
}

/** Exact element-wise comparison of two 3-component vectors. */
export function sameVec3(a: Vec3, b: Vec3): boolean {
  return a === b || (a[0] === b[0] && a[1] === b[1] && a[2] === b[2]);
}

/** Exact comparison of two optional 3-component vectors. */
export function sameVec3OrNull(a: Vec3 | null | undefined, b: Vec3 | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

/** Primitive cache key for a 3-component vector without JSON.stringify. */
export function vec3Key(v: Vec3): string {
  return `${v[0]},${v[1]},${v[2]}`;
}

/** Exact comparison of two optional number->number maps (null/undefined and empty map compare equal). */
export function sameNumberMap(a: ReadonlyMap<number, number> | null | undefined, b: ReadonlyMap<number, number> | null | undefined): boolean {
  const sizeA = a?.size ?? 0, sizeB = b?.size ?? 0;
  if (sizeA !== sizeB) return false;
  if (a === b || sizeA === 0) return true;
  for (const [k, v] of a!) if (b!.get(k) !== v) return false;
  return true;
}

/** Exact comparison of two optional number sets (null/undefined and empty set compare equal). */
export function sameNumberSet(a: ReadonlySet<number> | null | undefined, b: ReadonlySet<number> | null | undefined): boolean {
  const sizeA = a?.size ?? 0, sizeB = b?.size ?? 0;
  if (sizeA !== sizeB) return false;
  if (a === b || sizeA === 0) return true;
  for (const k of a!) if (!b!.has(k)) return false;
  return true;
}

/** Exact comparison of two optional face->RGB color maps (null/undefined and empty map compare equal). */
export function sameColorMap(a: ReadonlyMap<number, Vec3> | null | undefined, b: ReadonlyMap<number, Vec3> | null | undefined): boolean {
  const sizeA = a?.size ?? 0, sizeB = b?.size ?? 0;
  if (sizeA !== sizeB) return false;
  if (a === b || sizeA === 0) return true;
  for (const [k, v] of a!) {
    const other = b!.get(k);
    if (!other || !sameVec3(v, other)) return false;
  }
  return true;
}

/** Primitive palette key for face-paint caching without spreading collections or JSON.stringify. */
export function paintPaletteKey(
  base: Vec3,
  faces: ReadonlyMap<number, Vec3> | null | undefined,
  selection: Vec3,
  selectionHover: Vec3,
): string {
  let key = `${base[0]},${base[1]},${base[2]}|${selection[0]},${selection[1]},${selection[2]}|${selectionHover[0]},${selectionHover[1]},${selectionHover[2]}`;
  if (faces && faces.size > 0) {
    for (const [f, c] of faces) key += `;${f}:${c[0]},${c[1]},${c[2]}`;
  }
  return key;
}

const EMPTY_NUMBER_MAP: ReadonlyMap<number, number> = new Map();

/** Structural snapshot of a body's rendered view state so hover/selection diffs avoid JSON.stringify. */
export interface BodyStateSnapshot {
  mode: DisplayMode;
  faceState: ReadonlyMap<number, number>;
  edgeState: ReadonlyMap<number, number>;
  bodyColor: Vec3 | null;
  faceColors: ReadonlyMap<number, Vec3> | null;
  ghost: boolean;
  isolated: boolean;
  hidden: boolean;
  bodyPick: 0 | 1 | 2;
  contactBase: boolean;
  transform: Float64Array | null;
  offset: Vec3 | null;
  opacity: number;
  isolationMode: IsolationContextMode;
  peeking: boolean;
}

export function sameBodyState(
  prev: BodyStateSnapshot,
  mode: DisplayMode,
  faceState: ReadonlyMap<number, number>,
  edgeState: ReadonlyMap<number, number>,
  bodyColor: Vec3 | null | undefined,
  faceColors: ReadonlyMap<number, Vec3> | null | undefined,
  ghost: boolean,
  isolated: boolean,
  hidden: boolean,
  bodyPick: 0 | 1 | 2,
  contactBase: boolean,
  transform: Float64Array | null | undefined,
  offset: Vec3 | null | undefined,
  opacity = 1,
  isolationMode: IsolationContextMode = 'ghost',
  peeking = false,
): boolean {
  if (
    prev.mode !== mode
    || prev.ghost !== ghost
    || prev.isolated !== isolated
    || prev.hidden !== hidden
    || prev.bodyPick !== bodyPick
    || prev.contactBase !== contactBase
    || prev.opacity !== opacity
    || prev.isolationMode !== isolationMode
    || prev.peeking !== peeking
  ) return false;
  if (!sameVec3OrNull(prev.bodyColor, bodyColor)) return false;
  if (!sameNumberMap(prev.faceState, faceState)) return false;
  if (!sameNumberMap(prev.edgeState, edgeState)) return false;
  if (!sameColorMap(prev.faceColors, faceColors)) return false;
  if (transform) return prev.transform !== null && sameMatrix4(prev.transform, transform);
  return prev.transform === null && sameVec3OrNull(prev.offset, offset);
}

export function captureBodyState(
  mode: DisplayMode,
  faceState: ReadonlyMap<number, number>,
  edgeState: ReadonlyMap<number, number>,
  bodyColor: Vec3 | null | undefined,
  faceColors: ReadonlyMap<number, Vec3> | null | undefined,
  ghost: boolean,
  isolated: boolean,
  hidden: boolean,
  bodyPick: 0 | 1 | 2,
  contactBase: boolean,
  transform: Float64Array | null | undefined,
  offset: Vec3 | null | undefined,
  opacity = 1,
  isolationMode: IsolationContextMode = 'ghost',
  peeking = false,
): BodyStateSnapshot {
  let clonedFaces: Map<number, Vec3> | null = null;
  if (faceColors && faceColors.size > 0) {
    clonedFaces = new Map();
    for (const [f, c] of faceColors) clonedFaces.set(f, [c[0], c[1], c[2]]);
  }
  return {
    mode,
    faceState: faceState.size ? new Map(faceState) : EMPTY_NUMBER_MAP,
    edgeState: edgeState.size ? new Map(edgeState) : EMPTY_NUMBER_MAP,
    bodyColor: bodyColor ? [bodyColor[0], bodyColor[1], bodyColor[2]] : null,
    faceColors: clonedFaces,
    ghost,
    isolated,
    hidden,
    bodyPick,
    contactBase,
    transform: transform ? Float64Array.from(transform) : null,
    offset: !transform && offset ? [offset[0], offset[1], offset[2]] : null,
    opacity,
    isolationMode,
    peeking,
  };
}

/** Flat scalar snapshot of a Reference Canvas's quad geometry so setCanvases avoids JSON.stringify and array copies. */
export interface CanvasGeometrySnapshot {
  readonly originX: number;
  readonly originY: number;
  readonly originZ: number;
  readonly normalX: number;
  readonly normalY: number;
  readonly normalZ: number;
  readonly xAxisX: number;
  readonly xAxisY: number;
  readonly xAxisZ: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly rotationDeg: number;
  readonly scale: number;
  readonly flipX: boolean;
  readonly flipY: boolean;
}

/** Capture scalar geometry fields of a CanvasVisual without sharing mutable plane tuple references. */
export function captureCanvasGeometry(canvas: CanvasVisual): CanvasGeometrySnapshot {
  const { origin, normal, xAxis } = canvas.resolvedPlane;
  return {
    originX: origin[0],
    originY: origin[1],
    originZ: origin[2],
    normalX: normal[0],
    normalY: normal[1],
    normalZ: normal[2],
    xAxisX: xAxis[0],
    xAxisY: xAxis[1],
    xAxisZ: xAxis[2],
    widthPx: canvas.widthPx,
    heightPx: canvas.heightPx,
    offsetX: canvas.offsetX,
    offsetY: canvas.offsetY,
    rotationDeg: canvas.rotationDeg,
    scale: canvas.scale,
    flipX: !!canvas.flipX,
    flipY: !!canvas.flipY,
  };
}

/** Zero-allocation scalar comparison of cached canvas quad geometry against an incoming CanvasVisual. */
export function sameCanvasGeometry(prev: CanvasGeometrySnapshot, next: CanvasVisual): boolean {
  const { origin, normal, xAxis } = next.resolvedPlane;
  return (
    prev.widthPx === next.widthPx
    && prev.heightPx === next.heightPx
    && prev.offsetX === next.offsetX
    && prev.offsetY === next.offsetY
    && prev.rotationDeg === next.rotationDeg
    && prev.scale === next.scale
    && prev.flipX === !!next.flipX
    && prev.flipY === !!next.flipY
    && prev.originX === origin[0]
    && prev.originY === origin[1]
    && prev.originZ === origin[2]
    && prev.normalX === normal[0]
    && prev.normalY === normal[1]
    && prev.normalZ === normal[2]
    && prev.xAxisX === xAxis[0]
    && prev.xAxisY === xAxis[1]
    && prev.xAxisZ === xAxis[2]
  );
}

/** Body highlight level (0 = plain, 1 = hovered, 2 = selected) when not isolated, ghosted, or in contact. */
export function bodyHighlightLevel(view: ViewState, bodyIndex: number, contactLinks: ReadonlySet<string>): 0 | 1 | 2 {
  if (isBodyIsolatedOut(view, bodyIndex) || view.ghostBodies.has(bodyIndex) || contactLinks.has(BASE)) return 0;
  return view.selectedBodies.includes(bodyIndex) ? 2 : view.hoverBody === bodyIndex ? 1 : 0;
}

/** Whether a body's crease edges should take selection thickness (not ghosted or isolated). */
export function isBodySelectedForEdges(view: ViewState, bodyIndex: number): boolean {
  return view.selectedBodies.includes(bodyIndex) && !view.ghostBodies.has(bodyIndex) && !isBodyIsolatedOut(view, bodyIndex);
}

/** Whether a base body participates in face/edge picking. */
export function isBodyPickable(view: ViewState, bodyIndex: number, halvesOn = false): boolean {
  return !view.ghostBodies.has(bodyIndex) && !view.hiddenBodies?.has(bodyIndex) && !isBodyIsolatedOut(view, bodyIndex) && !halvesOn;
}

/** Effective surface opacity applying X-ray and isolation fade policy. */
export function bodySurfaceOpacity(
  baseOpacity: number,
  mode: DisplayMode,
  ghost: boolean,
  isolated: boolean,
  bakeGhostXray = false,
): number {
  const effective = mode === 'x-ray'
    ? Math.min(bakeGhostXray && ghost ? XRAY_OPACITY * GHOST_OPACITY : XRAY_OPACITY, baseOpacity)
    : baseOpacity;
  return effective * (isolated ? FADED : 1);
}

/** Effective edge opacity applying ghost and isolation fade policy. */
export function bodyEdgeOpacity(ghost: boolean, isolated: boolean, isolationMode: IsolationContextMode = 'ghost'): number {
  if (isolated) {
    if (isolationMode === 'hide') return 0;
    if (isolationMode === 'wireframe') return ISOLATION_WIREFRAME_EDGE_OPACITY;
  }
  return (ghost ? GHOST_OPACITY : EDGE_OPACITY) * (isolated ? FADED : 1);
}

/** Effective section-hatch opacity on a base body. */
export function bodyHatchOpacity(ghost: boolean, isolated: boolean): number {
  return HATCH_OPACITY * (ghost ? GHOST_OPACITY : 1) * (isolated ? FADED : 1);
}

/** Effective cosmetic thread opacity on an instance. */
export function instanceThreadOpacity(faded: boolean): number {
  return faded ? THREAD_OPACITY * FADED : THREAD_OPACITY;
}

/** Effective section-hatch opacity on an instance. */
export function instanceHatchOpacity(faded: boolean): number {
  return faded ? HATCH_OPACITY * FADED : HATCH_OPACITY;
}

/** Whether a display mesh contains non-faceted curved faces requiring screen silhouettes. */
export function hasCurvedSilhouette(mesh: Pick<DisplayMesh, 'faces'>): boolean {
  return !!mesh.faces?.some(face => face.kind === 'curved' && !face.facet);
}

/** Scene diagonal and ambient-occlusion sampling radius derived from world bounds. */
export function aoRadiusOfBounds(bounds: { min: Vec3; max: Vec3 } | null): { size: number; radius: number } {
  const size = bounds
    ? Math.hypot(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2])
    : 50;
  return { size, radius: Math.max(1, size * 0.045) };
}

// ---- Shared transform, bounds, and colour helpers ----

export const IDENTITY_MAT4_F32 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
export const IDENTITY_MAT4_F64 = Float64Array.from(IDENTITY_MAT4_F32);
export const IDENTITY_MAT3_F32 = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);

/** Exact element-wise comparison of two 4x4 matrices. */
export function sameMatrix4(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  for (let i = 0; i < 16; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Compose an instance's current motion matrix (pose then active gizmo preview drag). */
export function resolveInstanceMotion(
  id: string,
  poses: ReadonlyMap<string, Float64Array> | null,
  preview: { id: string; matrix: Float64Array } | null,
  fallback: Float64Array = IDENTITY_MAT4_F64,
): Float64Array {
  const pose = poses?.get(id);
  const drag = preview && preview.id === id ? preview.matrix : null;
  return drag && pose ? multiply(drag, pose) : drag ?? pose ?? fallback;
}

/** Apply a shared geometry's reference-to-placement matrix under an instance's current motion. */
export function composeInstanceMatrix(motion: Float64Array, share: Float64Array, shared: boolean): Float64Array {
  return shared ? multiply(motion, share) : motion;
}

/** Grow an axis-aligned bounding box to enclose another box. */
export function growBounds(min: Vec3, max: Vec3, box: { min: readonly number[]; max: readonly number[] }): void {
  for (let k = 0; k < 3; k++) {
    if (box.min[k] < min[k]) min[k] = box.min[k];
    if (box.max[k] > max[k]) max[k] = box.max[k];
  }
}

/** Grow an axis-aligned bounding box by all 8 corners of a box transformed by a column-major 4x4 matrix. */
export function growTransformedBounds(
  min: Vec3,
  max: Vec3,
  box: { min: readonly number[]; max: readonly number[] },
  matrix: ArrayLike<number>,
): void {
  for (let corner = 0; corner < 8; corner++) {
    const p0 = corner & 1 ? box.max[0] : box.min[0];
    const p1 = corner & 2 ? box.max[1] : box.min[1];
    const p2 = corner & 4 ? box.max[2] : box.min[2];
    for (let k = 0; k < 3; k++) {
      const x = matrix[k] * p0 + matrix[4 + k] * p1 + matrix[8 + k] * p2 + matrix[12 + k];
      if (x < min[k]) min[k] = x;
      if (x > max[k]) max[k] = x;
    }
  }
}

/** Linear RGB interpolation between two 3-component colours. */
export const mixColor = (a: Vec3, b: Vec3, k: number): Vec3 => [
  a[0] + (b[0] - a[0]) * k,
  a[1] + (b[1] - a[1]) * k,
  a[2] + (b[2] - a[2]) * k,
];

/** Convert '#rrggbb' to 0–1 RGB triple. */
export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
