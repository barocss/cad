import { MeshAssemblyScene, type MeshAssemblyBatch } from './meshAssembly';
import { pmiSvgCameraKey } from './pmiSvgBounds';
import { createViewportRecovery, type ViewportRecoveryNotice } from './viewportRecovery';
// The studio viewport on the @barocss/gpu viewer (WebGPU): the same interface as the WebGL2 Renderer, so
// the viewport keeps its own camera, pointer handling and overlays. Bodies are lit meshes with their edges
// as lines; hovered and selected faces are vertex colours, hovered and selected edges a wider line on top,
// selected bodies their native edge lines; ghost bodies are see-through. Picking is on the CPU (synchronous for hover).
// With render settings (the Render workspace) bodies take their appearances, and the lights, environment
// and ground come from the settings instead of the theme's modelling look.
import { instanceBodyLit, instanceLit, parseInstanceSelection, type ParsedInstanceSelection } from './instanceSelection';
import { ACCENT, BODY_HOVER_MIX, BODY_SELECTION_MIX, EDGE_OPACITY, FADED, GHOST_OPACITY, HIDDEN_DASH, HIDDEN_LINE_SHARE, HOVERED_EDGE_WIDTH, ISOLATION_WIREFRAME_EDGE_OPACITY, PICKED_EDGE_WIDTH, SELECT_MIX, SELECTION_MIX, SELECTION_HOVER_MIX, SELECTION_EDGE_WIDTH, SELECTION_OUTLINE_WIDTH, edgeStateOf, faceStateOf, showsRearEdges } from './displayPolicy';
import { clipBox, createViewer, invert, multiply, rotation, studioEnvironment, translation, type Geometry, type ImageTexture, type Light, type Mesh, type ShaderMaterial, type SurfaceAnalysisOptions, type Viewer } from '@barocss/gpu/viewer';
import { MATCAP_SURFACE_SHADERS, TECHNICAL_GOOCH_SURFACE_SHADER, selectPartIsoHatch } from '@barocss/gpu';
import { analysisKeyOf, overhang, surfaceAnalysisOptionsOf, type Analysis } from './analysis';
import { BASE } from '@barocss/cad-model/assembly/mates';
import { faceRuns, paintFaces, type FaceRuns, type Painted } from './facePaint';
import { movedCopy, topologyKey } from './instanceGeometry';
import { passesPlacedBore } from './placedBorePick';
import { contourTriangles } from './silhouette';
import { postOf } from './post';
import { finishOf } from './finish';
import { clipClearanceGeometry, type ClearanceDisplay } from './clearanceDisplay';
import type { PrintDisplay } from './printDisplay';
import { PrintOverlayGeometry } from './printOverlayGeometry';
import { FrameCostTally, type CostRecord, type FrameCost } from './frameCost';
import type { CamDisplay } from './camDisplay';
import { CamOverlayGeometry } from './camOverlayGeometry';
import { overlayTriangles, type OverlayDrawing } from './overlayDrawing';

import { materialShader, showScene, type MaterialShaderResult, type SceneView } from '@barocss/gpu';
import { canvasWorldQuad, getBlob } from '@barocss/cad-model/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { PointCloudBodyData } from '@barocss/cad-model/engine';
import { workerMeshVersion } from '@barocss/cad-model/engine/meshWire';
import { tiledUVs, validateRenderShadowLights, type Appearance, type RenderSettings, type StudioKind } from '@barocss/cad-model/engine/render';
import { resolveBaseBodyRenderAppearance, resolveInstanceBodyRenderAppearance } from './renderAppearanceResolve';
import { loadCanvasRaster } from './canvasImageLoader';
import type { DirectDisplay } from '@barocss/cad-model/engine/direct';
import type { DisplayMesh, Vec3 } from '@barocss/cad-model/engine/mesh';
import type { OrbitCamera } from './camera';
import {
  CONTACT_COLOR,
  DIRECT_LOOK_HEX,
  GPU_THEMES,
  IDENTITY_MAT4_F64,
  PROPOSAL_ADDED,
  PROPOSAL_CHIP_STEP,
  PROPOSAL_REMOVED,
  aoRadiusOfBounds,
  bodyEdgeOpacity,
  bodyHatchOpacity,
  bodyHighlightLevel,
  bodySurfaceOpacity,
  captureBodyState,
  captureCanvasGeometry,
  composeInstanceMatrix,
  displayModeStatus,
  growBounds,
  hasCurvedSilhouette,
  instanceThreadOpacity,
  isBodyIsolatedOut,
  isBodyPickable,
  isInstanceFaded,
  lineDisplayMode,
  matCapPresetOfDisplayMode,
  mixColor,
  paintPaletteKey,
  proposalChips,
  resolveInstanceMotion,
  sameBodyState,
  sameCanvasGeometry,
  sameColorMap,
  sameMatrix4,
  sameNumberSet,
  sameStringArray,
  sameStringSet,
  sameVec3,
  vec3Key,
  viewportPixelRatio,
  type BodyStateSnapshot,
  type CanvasGeometrySnapshot,
  type CanvasVisual,
  type DisplayModeStatus,
  type EdgeRef,
  type FaceRef,
  type GpuViewportTheme,
  type InstanceItem,
  type IsolationContextMode,
  type MouldShown,
  type OverlayLabels,
  type OverlayLines,
  type OverlayPoints,
  type RenderPathTraceSession,
  type SectionClip,
  type SectionHatch,
  type ThemeName,
  type ViewRenderer,
  type ViewState,
} from './viewportSceneShared';
import { isValidSectionClip } from './sectionView';
import { bodyLooksOf, faceColorsOfMesh, type InstanceRenderLook } from './instanceLook';
import type { ScalarMap } from './scalarMaps';
import type { ProposalOverlay } from '../engine/client';

/** G15b: the Render workspace's sun, its angular size in degrees (a soft shadow; the sun itself is half a degree, a studio's
 *  key light a few). */
const RENDER_SUN_SIZE = 3;
/** A direction in the camera's frame (x right, y up, z toward the eye) as the world's, negated: where a light shines (PERF3 C17: module level). */
const toward = (right: Vec3, up: Vec3, forward: Vec3, x: number, y: number, z: number): Vec3 => [-(x * right[0] + y * up[0] - z * forward[0]), -(x * right[1] + y * up[1] - z * forward[1]), -(x * right[2] + y * up[2] - z * forward[2])];
const LABEL_FONT = "500 'IBM Plex Mono', ui-monospace, monospace";
/** Refusal is a red striped analysis layer, not a solid collision classification. */
const CLEARANCE_REFUSAL: ShaderMaterial = {
  declarations: /* wgsl */ `
fn clearanceRefusal(world: vec3f, normal: vec3f) -> vec3f {
  let n = abs(normal);
  var p = world.xy;
  if (n.x >= n.y && n.x >= n.z) { p = world.yz; }
  else if (n.y >= n.z) { p = world.xz; }
  let h = (p.x + p.y) / 2.0;
  let width = max(fwidth(h), 1e-4);
  let stripe = 1.0 - smoothstep(0.16 - width, 0.16 + width, abs(fract(h) - 0.5));
  return mix(vec3f(1.0, 0.2, 0.2), vec3f(0.22, 0.015, 0.015), stripe);
}
`,
  expression: 'clearanceRefusal(world, normal)',
};

/** A mesh moved to `m`, when it is not there already. */
const place = (mesh: Mesh, m: ArrayLike<number>) => { if (!sameMatrix4(mesh.transform, m)) mesh.transform = m; };
/** The same rings (by identity, or by content). */
const sameLines = (a: Float32Array | undefined, b: Float32Array | undefined) => { if (a === b) return true; if (!a || !b || a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };

/** `state`: what setState last showed it as (hover, picks, colours, ghost, placement), so an unchanged body is left alone. */
/** `runs` and `painted`: the surface's vertices by face, and what its colours show (a hover repaints only what changed). */
/**
 * An instance's meshes: a surface a body and the bodies' edges. A body that is a copy of another instance's — the same
 * tessellation moved by the two placements' difference (G10) — draws that copy's shared geometry (`shapes`) through its own
 * matrix (`shareT`, under the pose); `sharing` says whether it does now (a copy with picked faces or a textured look paints
 * its own, so takes a private copy).
 */
interface PlacedInstance {
  /** Each body's own look (roadmap 10 ①: the occurrence's or definition's colour, face colours, hidden), set with the instance. */
  looks: (InstanceRenderLook | undefined)[];
  id: string; sigs: MeshSignature[]; threadLines: Float32Array | undefined; surfaces: Mesh[]; edges: Mesh[]; threads: Mesh | null;
  shapes: (Shape | null)[]; shareT: Float64Array[]; sharing: boolean[]; edgeBody: number[]; edgeSharing: boolean[]; bodies: BodyResult[];
}
const WHITE: Vec3 = [1, 1, 1];
const EMPTY_NUMBER_SET: ReadonlySet<number> = new Set();

/** Copies' one tessellation (G10): a reference copy's display mesh, the inverse of its placement, the geometries made from it and the meshes drawing them. */
interface Shape { key: string; ref: DisplayMesh; inverse: Float64Array; surface: Geometry; edges: Geometry | null; owners: number; colorKey: string | null }
interface Body {
  result: BodyResult; surface: Mesh; edges: Mesh | null; points?: Mesh | null; highlights: Mesh[]; geometries: Geometry[];
  sig: MeshSignature; state: BodyStateSnapshot | '' | null; tile?: number; runs: FaceRuns; painted: Painted | null;
  analysisSurface?: Mesh | null; surfaceVisible?: boolean; surfacePickable?: boolean;
  hoverHighlight?: Mesh | null; pickedHighlight?: Mesh | null;
  hoverEdges?: ReadonlySet<number> | null; pickedEdges?: ReadonlySet<number> | null;
  highlightTheme?: GpuViewportTheme | null;
}
interface InstancePaintState {
  mesh: DisplayMesh;
  base: Vec3;
  picked: ReadonlySet<number>;
  selection: Vec3;
  faces: ReadonlyMap<number, Vec3> | null;
}
interface SilhouetteEntry {
  source: DisplayMesh;
  mode: DisplayModeStatus['effective'] | null;
  opacity: number;
  edgeR: number;
  edgeG: number;
  edgeB: number;
  clipped: boolean;
  line: Mesh | null;
}

/**
 * Owned upload inputs. Worker-transferred DisplayMeshes carry an immutable monotonic version token
 * (`workerMeshVersion`) so `signature`/`sameMesh` run in O(1) with zero TypedArray copying (#915).
 * Manually constructed caller meshes without a worker token fall back to exact copy + value comparison.
 */
type MeshSignature =
  | { key: string; version: number; pointCloud?: PointCloudBodyData; mesh?: undefined }
  | { key: string; version?: undefined; pointCloud?: PointCloudBodyData; mesh: DisplayMesh };
function copyMesh(m: DisplayMesh): DisplayMesh {
  return { ...m, positions: m.positions.slice(), normals: m.normals.slice(), indices: m.indices.slice(),
    faceOfVertex: m.faceOfVertex.slice(), edgeLines: m.edgeLines.slice(), edgeOfSegment: m.edgeOfSegment.slice(),
    bounds: { min: [...m.bounds.min], max: [...m.bounds.max] } };
}
function signature(r: BodyResult): MeshSignature {
  const version = workerMeshVersion(r.mesh);
  return version !== undefined
    ? { key: r.key, version, pointCloud: r.pointCloud }
    : { key: r.key, pointCloud: r.pointCloud, mesh: copyMesh(r.mesh) };
}
const sameValues = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (x === y ? (x === 0 && 1 / x !== 1 / y) : !(Number.isNaN(x) && Number.isNaN(y))) return false;
  }
  return true;
};
/** Compare every uploaded value and pick/paint mapping; worker-versioned meshes match in O(1). */
function sameMesh(saved: MeshSignature, result: BodyResult): boolean {
  if (saved.key !== result.key) return false;
  if (saved.pointCloud !== result.pointCloud) return false;
  if (saved.version !== undefined) return workerMeshVersion(result.mesh) === saved.version;
  const a = saved.mesh, b = result.mesh;
  return a.positions.length === b.positions.length
    && a.normals.length === b.normals.length
    && a.indices.length === b.indices.length
    && a.faceOfVertex.length === b.faceOfVertex.length
    && a.edgeLines.length === b.edgeLines.length
    && a.edgeOfSegment.length === b.edgeOfSegment.length
    && sameValues(a.bounds.min, b.bounds.min) && sameValues(a.bounds.max, b.bounds.max)
    && sameValues(a.positions, b.positions) && sameValues(a.normals, b.normals) && sameValues(a.indices, b.indices)
    && sameValues(a.faceOfVertex, b.faceOfVertex) && sameValues(a.edgeLines, b.edgeLines) && sameValues(a.edgeOfSegment, b.edgeOfSegment);
}


export class GpuRenderer implements ViewRenderer {
  private displayMode: DisplayModeStatus = { requested: 'shaded-with-edges', effective: 'shaded-with-edges', supported: true };
  getDisplayModeStatus(): DisplayModeStatus { return { ...this.displayMode }; }
  aoEnabled = true;
  interacting = false;
  private theme: GpuViewportTheme = GPU_THEMES.dark;
  private bodies: Body[] = [];
  /** A shadow catcher under the bodies (the ground their shadow falls on). */
  private ground: Mesh | null = null;
  private settings: RenderSettings | null = null;
  /** The props scene (render settings' CSS source), and what it was made from. */
  private props: { view: SceneView; source: string; scale: number } | null = null;
  private shaders = new Map<string, MaterialShaderResult>();
  /** Direct curves and surfaces: their meshes by object id, and the control nets of the selected ones. */
  private direct: { id: string; mesh: Mesh; kind: 'curve' | 'surface'; selected: boolean }[] = [];
  private controls: Mesh[] = [];
  private regions: Mesh[] = [];
  /** Clearance owns local decal geometry and its clip; it never joins native pick or cap geometry. */
  private clearance?: { display: ClearanceDisplay; meshes: Mesh[] };
  private print?: { geometry: PrintOverlayGeometry; meshes: Map<OverlayDrawing, Mesh> };
  private cam?: { geometry: CamOverlayGeometry; meshes: Map<OverlayDrawing, Mesh> };
  private pmi?: Map<OverlayDrawing, Mesh>;
  private pcbOverlay?: Map<OverlayDrawing, Mesh>;
  /** A surface analysis look (overhang shader, or built-in GPU uniform zebra/draft/curvature) for the modelling view. */
  private analysis: ShaderMaterial | null = null;
  private gpuAnalysis: SurfaceAnalysisOptions | null = null;
  private analysisActive = false;
  private analysisKey: string | null = null;
  /** Colour maps by image (null while one loads), and the tiling each instance surface has. */
  private maps = new Map<string, ImageTexture | null>();
  private canvasTextures = new Map<string, ImageTexture | null>();
  private canvasEntries: { id: string; geom: CanvasGeometrySnapshot; texKey: string; opacity: number; mesh: Mesh; outline: Mesh }[] = [];
  private disposed = false;
  private instanceTiles = new WeakMap<Mesh, { tile?: number }>();
  /** What each instance surface's vertex colours show (the display mesh and its structural paint snapshot). */
  private instancePainted = new WeakMap<Mesh, InstancePaintState>();
  /** The isolation list last applied to instance materials (render may resolve a mode before setState). */
  private instanceIsolation: readonly string[] | null | undefined;
  private instanceIsolationMode: IsolationContextMode | undefined;
  private instanceHasBodyIsolation: boolean | undefined;
  private instancePeekKey: string | undefined;
  private silhouettes?: Map<Mesh, SilhouetteEntry>;
  private fadedInstance(id: string): boolean { return isInstanceFaded(this.view, id); }
  private instanceDisplayMode: DisplayModeStatus['effective'] = 'shaded-with-edges';
  private threads: Mesh | null = null;
  /**
   * Placed instances of other parts: their bodies' surfaces and edges and their thread rings, and what they were made from
   * (the bodies' signatures and the rings), so an unchanged instance keeps its meshes (G1).
   */
  private instances: PlacedInstance[] = [];
  /** The instances shown moved (posed, exploded): a matrix each on their meshes (G1). */
  private poses: ReadonlyMap<string, Float64Array> | null = null;
  /** The section's clip plane (G2), or none. */
  private clip: SectionClip | null = null;
  /** Analysis maps on the bodies (G6), and which map each body's surface shows now. */
  private scalarMaps: readonly ScalarMap[] | null = null;
  private mapShown = new WeakMap<Mesh, ScalarMap | null>();
  /** The mould's view (G6): its loops' line mesh and its halves' meshes, and what they were made from. */
  private mould: { from: MouldShown; lines: Mesh | null; halves: { half: '+' | '-'; index: number; surface: Mesh; edges: Mesh | null }[] } | null = null;
  private instanceSelection: readonly string[] = [];
  private litBodies: ParsedInstanceSelection = parseInstanceSelection([]);
  /** Instances' display meshes (for the face under a pick). */
  private instanceMeshes = new Map<string, DisplayMesh[]>();
  /** Faces of instances shown picked (mate faces). */
  private instanceFaces: readonly { id: string; body: number; face: number }[] = [];
  private view: ViewState | null = null;
  /** RS2: the links in contact as a motion plays (instance ids; BASE, the part's own bodies). */
  private contactLinks: ReadonlySet<string> = new Set();
  /** Assembly Steps: read-only partner occurrences (`host` or `host#body`) and base highlighted in amber. */
  private connectionBodies: ParsedInstanceSelection = parseInstanceSelection([]);
  private connectionInstanceIds: readonly string[] = [];
  private connectionBase = false;

  private host: { request: () => void } = { request: () => {} };
  private readonly meshAssembly = new MeshAssemblyScene();

  setMeshAssembly(batches: readonly MeshAssemblyBatch[]): void {
    this.meshAssembly.update(this.viewer, batches);
    if (import.meta.env.DEV) (window as unknown as { __studioMeshPaths(): string[] }).__studioMeshPaths = () => this.meshAssembly.displayedPaths();
    this.boundsKey = null;
  }

  private constructor(readonly canvas: HTMLCanvasElement, private readonly viewer: Viewer, private readonly recovery = createViewportRecovery(viewer)) {
    // (DEV: the viewer, for the bench's pick timings, G9.)
    // (G15: the labels in the page's own mono font — IBM Plex Mono, as the SVG chips were — drawn again once it has loaded.)
    viewer.labelFont = LABEL_FONT;
    const fonts = (globalThis as { document?: { fonts?: { load(f: string): Promise<unknown> } } }).document?.fonts;
    fonts?.load(`500 44px 'IBM Plex Mono'`).then(() => viewer.redrawGlyphs(), () => undefined);
    if (import.meta.env?.DEV) {
      (window as unknown as { __studioViewer: Viewer }).__studioViewer = viewer;
      // (G10's oracle: copies shared or each its own, every instance made again.)
      (window as unknown as { __studioShareCopies: (on: boolean) => void }).__studioShareCopies = on => this.setShareCopies(on);
    }
  }
  setRecoveryHost(host: (notice: ViewportRecoveryNotice) => void): void { this.recovery.setHost(host); }

  /** Where the viewer's frame requests go: the viewport's request (one draw per animation frame). */
  setRequestHost(request: () => void): void { this.host.request = request; }

  /** A renderer on the canvas, or an error when WebGPU is not available (the caller falls back). */
  static async create(canvas: HTMLCanvasElement): Promise<GpuRenderer> {
    // (Host-driven frames: the viewer's own requests go to the viewport's frame loop, which draws once per animation
    // frame; the viewer scheduling its own as well drew every change twice, PERF3 A2.)
    const host = { request: () => {} };
    const recovery = createViewportRecovery();
    let viewer: Viewer | undefined;
    try {
      viewer = await createViewer(canvas, { controls: false, camera: { up: [0, 0, 1] }, pixelRatio: viewportPixelRatio(), onRequestRender: () => host.request(),
        // eslint-disable-next-line no-console -- WebGPU runtime error surface
        onError: message => { recovery.report(message); console.error('[barocss viewer]', message); } });
      recovery.attach(viewer);
      viewer.outlineWidth = SELECTION_OUTLINE_WIDTH;
      const r = new GpuRenderer(canvas, viewer, recovery);
      r.host = host;
      r.setTheme('dark');
      return r;
    } catch (error) { recovery.dispose(); viewer?.dispose(); throw error; }
  }

  setTheme(name: ThemeName): void {
    this.theme = GPU_THEMES[name];
    this.applyLook();
    if (this.view) {
      for (const body of this.bodies) body.state = '';
      this.setState(this.view);
    }
    for (const direct of this.direct) if (direct.selected) {
      direct.mesh.material = direct.kind === 'surface'
        ? { color: this.theme.selection, roughness: 0.5, doubleSided: true }
        : { color: this.theme.selection, unlit: true, lineWidth: SELECTION_EDGE_WIDTH };
      if (direct.kind === 'surface') direct.mesh.outline = this.theme.selection;
    }
    // (The cap takes the theme's colour.)
    if (this.clip) this.setClip(this.clip);
  }

  /** Render settings (the Render workspace), or null for the modelling look. */
  setRender(settings: RenderSettings | null): void {
    if (settings) validateRenderShadowLights(settings.lights);
    this.settings = settings;
    this.viewer.surfaceAnalysis = settings ? { mode: 'none' } : (this.gpuAnalysis ?? { mode: 'none' });
    for (const b of this.bodies) b.state = '';
    this.applyLook();
    if (this.view) this.setState(this.view);
  }

  /** Background, grid, edges and ground of the modelling look or of the render settings. */
  private applyLook(): void {
    const t = this.theme, r = this.settings, env = r?.environment;
    this.viewer.setBackground(env ? { top: env.top, bottom: env.bottom } : { top: t.bgTop, bottom: t.bgBottom });
    this.desiredGridVisible = env ? env.grid : true;
    this.viewer.grid = { visible: this.desiredGridVisible && !this.tiltedUpActive, cell: 10, major: 5, color: t.grid, opacity: t.gridOpacity };
    for (const b of this.bodies) {
      if (b.edges) { b.edges.material = { color: t.edge }; b.edges.visible = env ? env.edges : true; }
      this.paint(b, new Map()); b.state = '';
    }
    if (this.ground) { this.ground.material = { opacity: env ? 0.68 : t.shadow }; this.ground.visible = env ? env.ground : true; }
    this.showProps();
    this.paintInstances();
    this.viewer.requestRender();
  }

  setBodies(results: BodyResult[]): void {
    // The same bodies again (a re-evaluation, a preview becoming the part): keep their GPU meshes, so
    // nothing is rebuilt and the frame does not flash.
    if (results.length === this.bodies.length && results.every((r, i) => sameMesh(this.bodies[i].sig, r))) {
      this.bodies.forEach((b, i) => { b.result = results[i]; });
      return;
    }
    // A key only narrows the candidates. Exact owned input values decide whether a resource can remain.
    const pool = new Map<string, Body[]>();
    for (const b of this.bodies) {
      const bucket = pool.get(b.sig.key);
      if (bucket) bucket.push(b); else pool.set(b.sig.key, [b]);
    }
    const was = this.bodies;
    this.bodies = results.map((result, bi) => {
      const candidates = pool.get(result.key), at = candidates?.findIndex(b => sameMesh(b.sig, result)) ?? -1;
      const old = at >= 0 ? candidates!.splice(at, 1)[0] : undefined;
      if (old) { if (was[bi] !== old) old.state = ''; old.result = result; return old; }
      return this.makeBody(result, signature(result));
    });
    for (const list of pool.values()) for (const b of list) {
      b.surface.remove();
      b.points?.remove();
      if (b.analysisSurface) { this.mapShown.delete(b.analysisSurface); b.analysisSurface.remove(); b.analysisSurface.geometry.dispose(); b.analysisSurface = null; }
      b.edges?.remove(); this.dropHighlights(b); b.geometries.forEach(g => g.dispose());
    }
    this.placeGround();
    this.applyClip();
    this.applyMaps();
    this.viewer.requestRender();
  }

  /** Analysis maps on the bodies (G6). */
  setScalarMaps(maps: readonly ScalarMap[] | null): void { this.scalarMaps = maps; this.applyMaps(); this.viewer.requestRender(); }
  /** Model-produced clearance output: draw its supplied fields/colours without changing the judgments. */
  setClearanceDisplay(display: ClearanceDisplay | null): void {
    if (display && this.clearance?.display === display) return;
    for (const m of this.clearance?.meshes ?? []) { m.remove(); m.geometry.dispose(); }
    this.clearance = undefined;
    if (display) {
      const meshes: Mesh[] = [];
      try {
        for (const overlay of display.overlays) {
          // CPU clipping is independent of the native Viewer clip and produces no caps.
          const geometry = clipClearanceGeometry(overlay, display.clip);
          if (geometry.indices.length < 3) continue;
          const m = this.viewer.add(geometry, {
            name: 'clearance:' + overlay.id, pickable: false, castShadow: false, receiveShadow: false, cap: false, clipped: false, bounded: false,
            material: { color: '#ffffff', opacity: overlay.opacity, unlit: true, doubleSided: true, decal: true, shader: overlay.hatched ? CLEARANCE_REFUSAL : null },
          });
          meshes.push(m); m.transform = overlay.model;
          // Even a supplied opaque decal must not become a native line-pick depth occluder.
          m.pickTransparent = true;
        }
        this.clearance = { display, meshes };
      } catch (error) {
        for (const m of meshes) { m.remove(); m.geometry.dispose(); }
        this.viewer.requestRender(); throw error;
      }
    }
    this.viewer.requestRender();
  }
  /** Additive bed-space print output; native bodies have already been projected by the host. */
  setPrintDisplay(display: PrintDisplay | null): void {
    if (!this.print && !display) return;
    const print = this.print ??= { geometry: new PrintOverlayGeometry(), meshes: new Map<OverlayDrawing, Mesh>() };
    try { this.syncOverlay(print.meshes, print.geometry.update(display), 'print:'); }
    catch (error) { print.geometry.update(null); throw error; }
    if (!display) this.print = undefined;
  }
  /** G23 CNC: the preview's stock, paths, remaining stock and tool, in world coordinates beside the native bodies. */
  setCamDisplay(display: CamDisplay | null): void {
    if (!this.cam && !display) return;
    const cam = this.cam ??= { geometry: new CamOverlayGeometry(), meshes: new Map<OverlayDrawing, Mesh>() };
    try { this.syncOverlay(cam.meshes, cam.geometry.update(display), 'cnc:'); }
    catch (error) { cam.geometry.update(null); throw error; }
    if (!display) this.cam = undefined;
  }
  /** G25: the viewer's device, for the analyses' compute passes. */
  computeDevice(): object | null { return this.viewer.computeDevice; }
  /** G24: the drawing's annotation lines and heads on the model, beside the native bodies. */
  setAnnotationDrawings(drawings: readonly OverlayDrawing[] | null): void {
    if (!this.pmi && !drawings?.length) return;
    const pmi = this.pmi ??= new Map<OverlayDrawing, Mesh>();
    this.syncOverlay(pmi, drawings ?? [], 'pmi:');
    if (!drawings?.length) this.pmi = undefined;
  }
  setPcbDrawings(drawings: readonly OverlayDrawing[] | null): void {
    if (!this.pcbOverlay && !drawings?.length) return;
    const pcb = this.pcbOverlay ??= new Map<OverlayDrawing, Mesh>();
    this.syncOverlay(pcb, drawings ?? [], 'pcb:');
    if (!drawings?.length) this.pcbOverlay = undefined;
  }
  /** Display-only overlay meshes: new drawings added, missing ones released; never pickable, bounded or shadowed. */
  private syncOverlay(meshes: Map<OverlayDrawing, Mesh>, drawings: readonly OverlayDrawing[], prefix: string): void {
    try {
      const desired = new Set(drawings);
      for (const [source, mesh] of meshes) if (!desired.has(source)) { mesh.remove(); mesh.geometry.dispose(); meshes.delete(source); }
      for (const source of desired) if (!meshes.has(source)) {
        const triangles = overlayTriangles(source), lit = triangles && !!source.lit && !!source.normals;
        const mesh = this.viewer.add({ positions: source.positions, normals: source.normals, indices: source.indices, topology: triangles ? 'triangles' : 'lines' }, {
          name: prefix + source.name, pickable: false, castShadow: false, receiveShadow: false, cap: false, clipped: false, bounded: false,
          material: { color: source.color, opacity: source.opacity, unlit: !lit, doubleSided: true, ...(triangles && source.decal ? { decal: true } : {}), lineWidth: source.width ?? 1 },
        });
        // Display overlays never become native face/edge-pick depth occluders.
        meshes.set(source, mesh); mesh.pickTransparent = true;
      }
      for (const [source, mesh] of meshes) if (mesh.visible !== (source.visible !== false)) mesh.visible = source.visible !== false;
    } catch (error) {
      for (const mesh of meshes.values()) { mesh.remove(); mesh.geometry.dispose(); }
      meshes.clear(); this.viewer.requestRender(); throw error;
    }
    this.viewer.requestRender();
  }
  /** Each body's surface showing its map (its field set once per map), or its own look again. */
  private applyMaps(): void {
    for (const b of this.bodies) {
      const map = this.analysisActive
        ? null
        : this.scalarMaps?.find(m => m.body === b.result.key && (m.mesh
          ? m.values.length === m.mesh.indices.length / 3
          : m.values.length === (m.per === 'vertex' ? b.result.mesh.positions.length / 3 : b.result.mesh.indices.length / 3))) ?? null;
      const prev = this.mapShown.get(b.surface) ?? null;
      // (Never shown and none now: nothing to clear.)
      if (prev === map) continue;
      this.mapShown.set(b.surface, map);
      const surfaceHadScalars = prev !== null && !prev.mesh;
      if (b.analysisSurface) {
        this.mapShown.delete(b.analysisSurface);
        b.analysisSurface.remove();
        b.analysisSurface.geometry.dispose();
        b.analysisSurface = null;
      }
      const colorMap = map ? { stops: map.legend.stops, above: map.above ?? null, below: map.below ?? null, missing: map.missing } : null;
      if (map?.mesh) {
        if (surfaceHadScalars) {
          b.surface.geometry.setScalars(null, 'vertex');
          b.surface.colorMap = null;
        }
        const g = this.viewer.createGeometry({ positions: map.mesh.positions, normals: map.mesh.normals, indices: map.mesh.indices, faces: map.mesh.faces });
        g.setScalars(map.values, map.per);
        const visible = b.surfaceVisible ?? b.surface.visible;
        const pickable = b.surfacePickable ?? b.surface.pickable;
        b.surfaceVisible = visible;
        b.surfacePickable = pickable;
        const surface = this.viewer.add(g, {
          name: `analysis:${b.result.key}`,
          visible,
          pickable,
          clipped: b.surface.clipped,
          cap: b.surface.cap,
          capColor: b.surface.capColor,
          capHatch: b.surface.capHatch,
          material: {
            color: b.surface.material.color,
            metallic: b.surface.material.metallic,
            roughness: b.surface.material.roughness,
            opacity: b.surface.material.opacity,
            colorWrite: b.surface.material.colorWrite,
            unlit: b.surface.material.unlit,
            doubleSided: b.surface.material.doubleSided,
          },
        });
        surface.pickTransparent = b.surface.pickTransparent;
        surface.outline = b.surface.outline;
        surface.transform = b.surface.transform;
        surface.colorMap = colorMap;
        b.analysisSurface = surface;
        this.mapShown.set(surface, map);
        b.surface.visible = false;
        b.surface.pickable = false;
      } else {
        if (b.surfaceVisible !== undefined) b.surface.visible = b.surfaceVisible;
        if (b.surfacePickable !== undefined) b.surface.pickable = b.surfacePickable;
        if (map || surfaceHadScalars) {
          b.surface.geometry.setScalars(map ? map.values : null, map?.per ?? 'vertex');
          b.surface.colorMap = colorMap;
        }
      }
    }
  }
  /**
   * The mould's view (G6): the loops as one line mesh (the accent, 2.4 px, depth-tested), each half's bodies see-through in
   * its colour (+ along the pull blue, − against it amber) with their edges, spread ± along the pull; made again only when
   * the loops or halves change, moved when only the spread does. While halves show, the part's bodies are not picked.
   */
  setMould(view: MouldShown | null): void {
    const had = this.mould;
    if (had && view && had.from.loops === view.loops && had.from.plus === view.plus && had.from.minus === view.minus) { had.from = view; this.placeHalves(); this.viewer.requestRender(); return; }
    if (had) { for (const m of [had.lines, ...had.halves.flatMap(h => [h.surface, h.edges])]) if (m) { m.remove(); m.geometry.dispose(); } }
    this.mould = null;
    if (view) {
      const segs: number[] = [];
      for (const l of view.loops) for (let i = 0; i + 1 < l.points.length + (l.closed ? 1 : 0); i++) { const a = l.points[i], b = l.points[(i + 1) % l.points.length]; segs.push(a[0], a[1], a[2], b[0], b[1], b[2]); }
      const lines = segs.length ? this.viewer.add({ positions: segs, topology: 'lines' }, { name: 'mould:parting', material: { color: ACCENT, unlit: true, lineWidth: 2.4 }, pickable: false, castShadow: false }) : null;
      const halves = (['+', '-'] as const).flatMap(half => (half === '+' ? view.plus : view.minus).map((b, index) => {
        const surface = this.viewer.add({ positions: b.mesh.positions, normals: b.mesh.normals, indices: b.mesh.indices }, { name: `half:${half}:${index}`, material: { color: half === '+' ? '#5b9bd5' : '#e0a040', roughness: 0.6, opacity: 0.6 }, castShadow: false });
        const edges = b.mesh.edgeLines.length ? this.viewer.add({ positions: b.mesh.edgeLines, topology: 'lines' }, { material: { color: this.theme.edge, unlit: true, lineWidth: 1, opacity: 0.6 }, pickable: false, castShadow: false }) : null;
        return { half, index, surface, edges };
      }));
      this.mould = { from: view, lines, halves };
      this.placeHalves();
    }
    // (While halves show, picks reach only them.)
    if (this.view) { for (const b of this.bodies) b.state = ''; this.setState(this.view); }
    this.applyClip();
    this.viewer.requestRender();
  }
  /** Each half moved ± along the pull by the spread. */
  private placeHalves(): void {
    const m = this.mould; if (!m) return;
    const p = m.from.pull, k = m.from.spread;
    for (const h of m.halves) { const s = h.half === '+' ? k : -k, t = translation([p[0] * s, p[1] * s, p[2] * s]); place(h.surface, t); if (h.edges) place(h.edges, t); }
  }
  /** Isoclines (G6): one line mesh (white, 1.6 px, depth-tested), made again when they change. */
  setIsoclines(lines: readonly { points: readonly Vec3[]; closed: boolean }[] | null): void {
    if (this.isoclines) { this.isoclines.remove(); this.isoclines.geometry.dispose(); this.isoclines = null; }
    const segs: number[] = [];
    for (const l of lines ?? []) for (let i = 0; i + 1 < l.points.length + (l.closed ? 1 : 0); i++) { const a = l.points[i], b = l.points[(i + 1) % l.points.length]; segs.push(a[0], a[1], a[2], b[0], b[1], b[2]); }
    if (segs.length) this.isoclines = this.viewer.add({ positions: segs, topology: 'lines' }, { name: 'isoclines', material: { color: '#ffffff', unlit: true, lineWidth: 1.6 }, pickable: false, castShadow: false });
    this.applyClip(); this.viewer.requestRender();
  }
  private isoclines: Mesh | null = null;

  /** Overlay lines by key (G7): one line mesh each, made when they change, never per frame. */
  setOverlayLines(key: string, lines: OverlayLines | null): void {
    const had = this.overlays.get(key);
    if (had) { had.remove(); had.geometry.dispose(); this.overlays.delete(key); }
    if (lines && lines.segments.length >= 6) {
      this.overlays.set(key, this.viewer.add({ positions: lines.segments, topology: 'lines' }, {
        name: 'overlay:' + key, pickable: false, castShadow: false, receiveShadow: false, clipped: false, bounded: false,
        material: { color: lines.color, unlit: true, lineWidth: lines.width, opacity: lines.opacity ?? 1, lineDash: lines.dash ?? null, lineOver: !!lines.over, lineHidden: lines.hidden ?? 0 },
      }));
    }
    this.viewer.requestRender();
  }
  /**
   * The hatch on the exact section's cut faces (G19.3): a line mesh a body, 1 CSS pixel wide, the face's colour × 0.45
   * under it; made when the section changes, moved with its body by the body's transform (setState, G19.4).
   */
  setSectionHatch(hatch: SectionHatch | null): void {
    for (const m of this.hatchLines.values()) { m.remove(); m.geometry.dispose(); }
    this.hatchLines.clear();
    for (const h of hatch ?? []) {
      const b = this.bodies[h.body]; if (!b || h.segments.length < 6) continue;
      // (Black at 0.55 over the face: its colour × 0.45 however it is lit, as the caps' hatch.)
      const m = this.viewer.add({ positions: h.segments, topology: 'lines' }, { name: 'section hatch', pickable: false, castShadow: false, receiveShadow: false, clipped: false, bounded: false,
        material: { color: '#000000', opacity: 0.55, unlit: true, lineWidth: 1 } });
      // (The segments in the part's frame, as the body's mesh: drawn through the body's own transform, G1.)
      m.transform = b.surface.transform; m.visible = (b.analysisSurface ?? b.surface).visible && !lineDisplayMode(this.displayMode.effective);
      this.hatchLines.set(h.body, m);
    }
    this.viewer.requestRender();
  }
  private hatchLines = new Map<number, Mesh>();
  /** Overlay points by key (G8): one point mesh each, made when they change. */
  setOverlayPoints(key: string, points: OverlayPoints | null): void {
    const had = this.overlays.get(key);
    if (had) { had.remove(); had.geometry.dispose(); this.overlays.delete(key); }
    if (points && points.positions.length >= 3) {
      this.overlays.set(key, this.viewer.add({ positions: points.positions, colors: points.colors, topology: 'points' }, {
        name: 'overlay:' + key, pickable: false, castShadow: false, receiveShadow: false, clipped: false, bounded: false,
        material: { color: points.color ?? '#ffffff', unlit: true, pointSize: points.size, pointShape: points.shape ?? 'circle', pointBorder: points.border ?? null, opacity: points.opacity ?? 1, lineOver: !!points.over, lineHidden: points.hidden ?? 0 },
      }));
    }
    this.viewer.requestRender();
  }
  /** A proposal's added and removed material (G12): see-through decals in green and red, their edges, a chip each. */
  setProposalOverlay(view: ProposalOverlay | null): void {
    for (const m of this.proposalMeshes) { m.remove(); m.geometry.dispose(); }
    this.proposalMeshes = [];
    if (view) for (const side of ['added', 'removed'] as const) {
      const s = view[side]; if (!s || !s.mesh.indices.length) continue;
      const color = side === 'added' ? PROPOSAL_ADDED : PROPOSAL_REMOVED, m = s.mesh;
      this.proposalMeshes.push(this.viewer.add({ positions: m.positions, normals: m.normals, indices: m.indices }, { name: 'proposal:' + side, material: { color, opacity: 0.5, doubleSided: true, decal: true, roughness: 0.6 }, castShadow: false, pickable: false }));
      if (m.edgeLines.length) this.proposalMeshes.push(this.viewer.add({ positions: m.edgeLines, topology: 'lines' }, { material: { color, unlit: true, lineWidth: 1.6, opacity: 0.9, lineHidden: 0.35 }, castShadow: false, pickable: false }));
    }
    for (const sheet of view?.directSheets ?? []) {
      this.proposalMeshes.push(this.viewer.add(sheet, { name: 'proposal:direct-sheet', material: { color: PROPOSAL_ADDED, opacity: 0.5, doubleSided: true, roughness: 0.6 }, castShadow: false, pickable: false }));
    }
    // (Their volumes over the scene as the readouts are drawn, G15-D2: stacked over the two boxes' top, so they never meet.)
    if (view) for (const c of proposalChips(view)) {
      const color = c.side === 'added' ? PROPOSAL_ADDED : PROPOSAL_REMOVED;
      this.proposalMeshes.push(this.viewer.addLabels([{ text: c.text, at: c.at, size: 12, color: '#ffffff', align: [0.5, 1], offset: [0, -6 - c.stack * PROPOSAL_CHIP_STEP], background: { color, padding: 4 } }], { bounded: false, clipped: false, material: { lineOver: true } }));
    }
    this.applyClip(); this.viewer.requestRender();
  }
  private proposalMeshes: Mesh[] = [];
  /** Overlay labels by key (G15): one label mesh each, laid out when they change. */
  setOverlayLabels(key: string, labels: OverlayLabels | null): void {
    const had = this.overlays.get(key);
    if (had) { had.remove(); had.geometry.dispose(); this.overlays.delete(key); this.overlayText.delete(key); }
    if (labels && labels.labels.length) {
      const chip = labels.chip;
      this.overlays.set(key, this.viewer.addLabels(labels.labels.map(l => ({ ...l, color: labels.color, background: chip ? { color: chip.fill, border: chip.border ?? null, padding: chip.padding ?? 4 } : null })), {
        name: 'overlay:' + key, clipped: false, bounded: false, receiveShadow: false,
        material: { opacity: labels.opacity ?? 1, lineOver: !!labels.over, lineHidden: labels.hidden ?? 0 },
      }));
      this.overlayText.set(key, labels.labels.map(l => l.text));
    }
    this.viewer.requestRender();
  }
  private submittedLabelCamera: string | null = null;
  overlayLabelBounds(key: string, camera: OrbitCamera): import('./pmiGpuBounds').PmiGlyphSnapshot | null {
    if (this.submittedLabelCamera !== pmiSvgCameraKey(camera, this.canvas)) return null;
    const mesh = this.overlays.get(key);
    return mesh ? this.viewer.labelGlyphBounds(mesh) : null;
  }
  overlayTexts(): Record<string, string[]> { return Object.fromEntries(this.overlayText); }
  private overlayText = new Map<string, string[]>();
  overlayLines(): Record<string, number> { return Object.fromEntries([...this.overlays].map(([k, m]) => [k, m.geometry.topology === 'points' ? m.geometry.data.elementCount : m.geometry.data.elementCount / 2])); }
  private overlays = new Map<string, Mesh>();

  /** The half under a point (G6), or null. */
  pickHalf(x: number, y: number, camera: OrbitCamera): { half: '+' | '-'; index: number } | null {
    if (!this.mould?.halves.length) return null;
    this.sync(camera);
    const hit = this.viewer.raycast(x, y), h = hit && this.mould.halves.find(q => q.surface === hit.mesh);
    return h ? { half: h.half, index: h.index } : null;
  }

  /** The map's value under a point (G6): the ray's hit on a mapped body, or null. */
  scalarAt(x: number, y: number, camera: OrbitCamera, expectedMaps?: readonly ScalarMap[] | null): number | null {
    // React may have a new owner before the renderer uploads that map. Never tag
    // a previous map's sample as belonging to the new source.
    if (expectedMaps !== undefined && this.scalarMaps !== expectedMaps) return null;
    if (!this.scalarMaps?.length) return null;
    this.sync(camera);
    const hit = this.viewer.raycast(x, y);
    return hit && hit.scalar !== undefined && Number.isFinite(hit.scalar) && this.mapShown.get(hit.mesh) ? hit.scalar : null;
  }

  /**
   * The section's clip plane (G2): the viewer's plane; each mesh's cap in its own colour (G2b: set where it is painted),
   * the theme's base mixed with the accent where none is; the part's bodies cut by it only while their exact section is not
   * shown.
   */
  setClip(clip: SectionClip | null): void {
    if (clip === null || clip === undefined || (typeof clip === 'object' && Array.isArray(clip.planes) && clip.planes.length === 0)) {
      this.clip = null;
      this.placeGround();
      this.viewer.clipCutout = false;
      this.viewer.clipPlanes = null;
      this.viewer.requestRender();
      return;
    }
    if (!isValidSectionClip(clip)) return;
    const validHatch = clip.hatch === undefined || clip.hatch === null || (typeof clip.hatch === 'number' && Number.isFinite(clip.hatch) && clip.hatch >= 0);
    this.clip = validHatch ? clip : { ...clip, hatch: null };
    // (The ground under what is shown, as the CPU's clipped bodies put it.)
    this.placeGround();
    // (G19: every plane; the caps' colour given with the first.)
    // (G20: a cut-out keeps any plane's kept side.)
    this.viewer.clipCutout = !!this.clip.cutout;
    this.viewer.clipPlanes = this.clip.planes.map((p, i) => i ? p : { ...p, cap: mixColor(this.theme.base, ACCENT, SELECT_MIX) });
    this.applyClip();
    this.viewer.requestRender();
  }
  /**
   * Which meshes the plane cuts, as the CPU section cut them: the bodies' surfaces, edges and highlights (while not exact)
   * and the placed parts' surfaces, edges and rings, their surfaces capped; nothing else (the ground, direct objects,
   * regions, rings, props).
   */
  private sectionExcludes(id: string): boolean {
    return this.clip?.planes.length === 1 && !!this.clip.excludedInstances?.includes(id);
  }
  private applyClip(): void {
    if (!this.clip) return;
    const bodies = this.clip.bodies, cut = new Set<Mesh>(), spacing = this.clip.hatch ?? 0;
    for (const b of this.bodies) {
      b.surface.clipped = bodies; cut.add(b.surface);
      if (b.analysisSurface) { b.analysisSurface.clipped = bodies; cut.add(b.analysisSurface); }
      if (b.edges) { b.edges.clipped = bodies; cut.add(b.edges); }
      if (b.points) { b.points.clipped = bodies; cut.add(b.points); }
      for (let i = 0; i < b.highlights.length; i++) { const h = b.highlights[i]; h.clipped = bodies; cut.add(h); }
    }
    // (G19.3 / #1667: each surface's cap hatched with distinct per-part ISO 128 angle, pattern & spacing by turn.)
    let turn = 0;
    for (const b of this.bodies) {
      const capHatch = spacing > 0 && bodies ? selectPartIsoHatch(turn, spacing) : null;
      b.surface.cap = true; b.surface.capHatch = capHatch;
      if (b.analysisSurface) { b.analysisSurface.cap = true; b.analysisSurface.capHatch = capHatch; }
      turn++;
    }
    for (const it of this.instances) {
      const clipped = !this.sectionExcludes(it.id);
      for (let i = 0; i < it.surfaces.length; i++) {
        const m = it.surfaces[i];
        m.clipped = clipped; cut.add(m);
        m.cap = clipped; m.capHatch = spacing > 0 && clipped ? selectPartIsoHatch(turn, spacing) : null; turn++;
      }
      for (let i = 0; i < it.edges.length; i++) { const m = it.edges[i]; m.clipped = clipped; cut.add(m); }
      if (it.threads) { it.threads.clipped = clipped; cut.add(it.threads); }
    }
    // (A curved face's silhouette cut as its surface is — G8: left out here, it was set false and back each frame.)
    if (this.silhouettes) for (const [surface, entry] of this.silhouettes) if (entry.line) { entry.line.clipped = surface.clipped; cut.add(entry.line); }
    for (const m of this.viewer.meshList) if (!cut.has(m)) m.clipped = false;
  }

  /**
   * The shadow catcher under the bodies (and the placed parts), 1.5 times their spread and 20 mm more each way, just
   * below them: one unit square made once, placed by its transform (G2: it follows the section's cut without a new mesh).
   */
  private placeGround(): void {
    const b = this.bounds();
    if (!b) { if (this.ground) this.ground.visible = false; return; }
    const cx = (b.min[0] + b.max[0]) / 2, cy = (b.min[1] + b.max[1]) / 2, r = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1]) * 1.5 + 20, z = b.min[2] - 0.01;
    this.ground ??= this.viewer.add({ positions: [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2, 0, 2, 3] },
      { material: { shadowOnly: true, opacity: this.settings ? 0.68 : this.theme.shadow }, pickable: false, castShadow: false, clipped: false });
    place(this.ground, [r, 0, 0, 0, 0, r, 0, 0, 0, 0, 1, 0, cx, cy, z, 1]);
    this.ground.visible = this.settings ? this.settings.environment.ground : true;
  }

  private makeBody(result: BodyResult, sig: MeshSignature): Body {
    const m = result.mesh, I = m.indices, faces = new Uint32Array(I.length / 3);
    for (let t = 0; t < faces.length; t++) faces[t] = m.faceOfVertex[I[3 * t]];
    const surfaceGeometry = this.viewer.createGeometry({ positions: m.positions, normals: m.normals, uvs: boxUVs(m.positions, m.normals, m.bounds), indices: I, faces });
    const surface = this.viewer.add(surfaceGeometry, { material: { color: '#ffffff', roughness: 0.62 }, ...(result.family === 'point-cloud' ? { pickable: false, visible: false, castShadow: false } : {}) });
    const geometries: Geometry[] = [surfaceGeometry];
    let points: Mesh | null = null;
    if (result.family === 'point-cloud' && result.pointCloud) {
      const pc = result.pointCloud;
      const pointGeometry = this.viewer.createGeometry({ positions: pc.positions, colors: pc.colors, topology: 'points' });
      geometries.push(pointGeometry);
      points = this.viewer.add(pointGeometry, {
        name: `pc:${result.key}`,
        material: { color: '#ffffff', unlit: true, pointSize: pc.display.pointSize, pointShape: 'circle', pointBorder: null, opacity: 1, lineHidden: 0 },
        pickable: true,
        bounded: true,
        castShadow: false,
        clipped: true,
      });
    }
    let edges: Mesh | null = null;
    if (m.edgeLines.length) {
      const ids = new Uint32Array(m.edgeLines.length / 6);
      for (let s = 0; s < ids.length; s++) ids[s] = m.edgeOfSegment[2 * s];
      const g = this.viewer.createGeometry({ positions: m.edgeLines, topology: 'lines', edges: ids });
      geometries.push(g);
      edges = this.viewer.add(g, { material: { color: this.theme.edge, unlit: true, lineWidth: 1.2 }, castShadow: false, visible: this.settings ? this.settings.environment.edges : true });
    }
    return { result, surface, edges, points, highlights: [], geometries, sig, state: '', runs: faceRuns(m.faceOfVertex), painted: null };
  }

  /**
   * The props of the render settings: their CSS scene, Y up, turned into the part's Z-up world at
   * sceneScale mm to the unit. A source that does not compile keeps the props shown before.
   */
  private showProps(): void {
    const r = this.settings, source = r?.scene.trim() ?? '';
    if (!r || !source) { this.props?.view.dispose(); this.props = null; return; }
    if (this.props && this.props.source === source && this.props.scale === r.sceneScale) return;
    const k = r.sceneScale, place = multiply(rotation([1, 0, 0], Math.PI / 2), Float64Array.from([k, 0, 0, 0, 0, k, 0, 0, 0, 0, k, 0, 0, 0, 0, 1]));
    if (this.props && this.props.scale === r.sceneScale) {
      if (this.props.view.update(source).ok) this.props.source = source;
      return;
    }
    try {
      const view = showScene(this.viewer, source, { fit: false, background: false, transform: place });
      this.props?.view.dispose();
      this.props = { view, source, scale: k };
    } catch { /* A refused source: the panel shows its diagnostics. */ }
  }

  /** A material's shader (compiled once per source), or nothing when it does not compile. */
  private shaderOf(name: string | undefined) {
    const source = name ? this.settings?.materials[name] : undefined;
    if (!source) return null;
    let compiled = this.shaders.get(source);
    if (!compiled) { compiled = materialShader(source); this.shaders.set(source, compiled); }
    return compiled.ok ? compiled.shader : null;
  }

  /** Face colours: the theme's base, mixed with selection/hover wash for picked bodies and stronger tint for picked faces. */
  private paint(b: Body, faceState: Map<number, number>, own?: Vec3, faces?: Map<number, Vec3>, bodyState: 0 | 1 | 2 = 0): void {
    if (b.result.family === 'point-cloud') return;
    // (Rendering: the appearance is the material colour, so faces are white unless picked — a face's
    // own colour tints it; modelling: the body's own colour when it has one, a face's own over it.)
    const rawBase: Vec3 = this.settings ? [1, 1, 1] : own ?? this.theme.base;
    const tintBody = (c: Vec3): Vec3 => bodyState === 2
      ? mixColor(c, this.theme.selection, BODY_SELECTION_MIX)
      : bodyState === 1
        ? mixColor(c, this.theme.selectionHover, BODY_HOVER_MIX)
        : c;
    const base = tintBody(rawBase);
    const shade = [base, mixColor(rawBase, this.theme.selectionHover, SELECTION_HOVER_MIX), mixColor(rawBase, this.theme.selection, SELECTION_MIX)], shades = new Map<number, Vec3[]>();
    for (const [f, c] of faces ?? []) shades.set(f, [tintBody(c), mixColor(c, this.theme.selectionHover, SELECTION_HOVER_MIX), mixColor(c, this.theme.selection, SELECTION_MIX)]);
    // (The same colours as last time: only the faces whose hover or selection changed are written.)
    const key = `${paintPaletteKey(rawBase, faces, this.theme.selection, this.theme.selectionHover)}|b${bodyState}`;
    b.painted = paintFaces(b.surface.geometry, b.runs, b.painted, key, faceState, shade, shades);
  }

  private resolveDisplayMode(view: ViewState): DisplayModeStatus {
    const localReason = view.displayMode === 'x-ray' && this.clip && this.viewer.orderIndependent === false
      ? 'X-ray section caps require order-independent transparency; the sorted transparency path is unsupported.'
      : this.settings || this.analysis || this.analysisActive || this.scalarMaps?.length || this.direct.length || this.proposalMeshes.length || this.mould
      ? 'CAD display modes currently support ordinary modelling solids and placed instances only; Render, analysis, direct/proposal and mould displays are unsupported.' : undefined;
    return displayModeStatus(view, this.displayMode.effective, localReason);
  }

  setState(view: ViewState): void {
    this.view = view;
    this.displayMode = this.resolveDisplayMode(view);
    const mode = this.displayMode.effective, lineOnly = lineDisplayMode(mode);
    const isolationMode: IsolationContextMode = view.isolationContextMode ?? 'ghost';
    const contactBase = this.contactLinks.has(BASE);
    const peek = view.peekTarget;
    let anyBodyChanged = false;
    this.bodies.forEach((b, bi) => {
      const bodyState = bodyHighlightLevel(view, bi, this.contactLinks);
      const faceState = faceStateOf(view, bi);
      // A closed smooth body can have no native edge lines. Tint its faces at full face-pick strength.
      const bodyFaceState = !b.edges ? bodyState : 0;
      if (bodyFaceState) for (const face of b.result.mesh.faceOfVertex) faceState.set(face, Math.max(bodyFaceState, faceState.get(face) ?? 0));
      // Hovered and selected edges: their segments again, wider and in the accent colour.
      const edgeState = edgeStateOf(view, bi);
      // (Only a body whose look changed is painted again: a hover repaints one body, not all.)
      const t = view.transforms?.get(bi), bodyColor = view.bodyColors?.get(bi), faces = view.faceColors?.get(bi);
      const ghost = view.ghostBodies.has(bi), hidden = !!view.hiddenBodies?.has(bi);
      const isolated = isBodyIsolatedOut(view, bi);
      const customOpacity = view.bodyOpacities?.get(bi);
      const peeking = peek?.kind === 'body' && peek.bodyIndex === bi;
      const bodyPick: 0 | 1 | 2 = view.selectedBodies.includes(bi) ? 2 : view.hoverBody === bi ? 1 : 0;
      const offset = t ? undefined : view.offsets.get(bi);
      if (typeof b.state === 'object' && b.state !== null && sameBodyState(b.state, mode, faceState, edgeState, bodyColor, faces, ghost, isolated, hidden, bodyPick, contactBase, t, offset, customOpacity ?? 1, isolationMode, peeking)) return;
      b.state = captureBodyState(mode, faceState, edgeState, bodyColor, faces, ghost, isolated, hidden, bodyPick, contactBase, t, offset, customOpacity ?? 1, isolationMode, peeking);
      anyBodyChanged = true;
      this.paint(b, faceState, bodyColor, faces, b.edges ? bodyState : 0);
      // (Its cap as the CPU's section painted its cut face: selected, the body's own colour or the base mixed with the accent; G2b.)
      b.surface.capColor = mixColor(this.settings ? WHITE : bodyColor ?? this.theme.base, ACCENT, SELECT_MIX);
      this.updateBodyEdgeHighlights(b, edgeState);
      const wireContext = isolated && isolationMode === 'wireframe';
      const hideContext = isolated && isolationMode === 'hide';
      const fadeContext = isolated && isolationMode === 'ghost';
      const look = this.settings ? resolveBaseBodyRenderAppearance(this.settings, b.result.key, bodyColor, view.bodyMaterials?.get(bi), view.bodyLookKeys?.get(bi)) : null;
      const lookOpacity = look ? look.opacity : 1;
      const baseOpacity = customOpacity !== undefined
        ? Math.max(0.1, Math.min(1, lookOpacity * customOpacity))
        : ghost ? Math.min(GHOST_OPACITY, lookOpacity) : lookOpacity;
      const isSheet = b.result.topology?.kind === 'sheet';
      const matCapPreset = !this.analysis ? matCapPresetOfDisplayMode(mode) : null;
      const modeShader = !this.analysis
        ? (mode === 'technical' ? TECHNICAL_GOOCH_SURFACE_SHADER : matCapPreset ? MATCAP_SURFACE_SHADERS[matCapPreset] : null)
        : null;
      b.surface.material = modeShader
        ? { color: '#ffffff', metallic: 0, roughness: 0.85, opacity: baseOpacity, shader: modeShader, unlit: true, doubleSided: isSheet, map: null, alphaCutoff: 0, ...finishOf(null, null) }
        : look
          ? { color: look.color, metallic: look.metallic, roughness: look.roughness, opacity: baseOpacity, shader: this.shaderOf(look.shader), doubleSided: !!look.twoSided || isSheet, map: this.mapFor(b.surface.geometry, b.result.mesh, look, b), alphaCutoff: look.cutout ?? 0, ...finishOf(look, b.result.mesh.positions) }
          : { color: '#ffffff', metallic: 0, roughness: 0.62, opacity: baseOpacity, shader: this.analysis, unlit: !!this.analysis, doubleSided: isSheet, map: this.mapFor(b.surface.geometry, b.result.mesh, null, b), alphaCutoff: 0, ...finishOf(null, null) };
      // Keep the original pick opacity while x-ray changes only its appearance.
      b.surface.pickTransparent = fadeContext || ghost || baseOpacity < 1;
      b.surface.material = { colorWrite: !lineOnly, opacity: peeking ? 0.42 : bodySurfaceOpacity(baseOpacity, mode, ghost, fadeContext, customOpacity === undefined) };
      // (While the mould's halves show, picks reach only them, G6.)
      const halvesOn = !!this.mould?.halves.length;
      const pickable = isBodyPickable(view, bi, halvesOn);
      const visible = peeking || (!hidden && !hideContext && !wireContext && !(fadeContext && lineOnly));
      b.surfaceVisible = visible;
      b.surfacePickable = pickable;
      const isPointCloud = b.result.family === 'point-cloud';
      b.surface.pickable = isPointCloud || b.analysisSurface ? false : pickable;
      b.surface.visible = isPointCloud || b.analysisSurface ? false : visible;
      if (b.points) {
        const pcOpacity = ghost ? 0.45 : fadeContext ? 0.35 : customOpacity !== undefined ? customOpacity : 1;
        const basePointSize = b.result.pointCloud?.display.pointSize ?? 3;
        b.points.visible = peeking || (!hidden && !hideContext);
        b.points.pickable = pickable;
        b.points.material = {
          pointSize: basePointSize + (bodyState === 2 ? 0.8 : bodyState === 1 ? 0.4 : 0),
          opacity: peeking ? 0.85 : pcOpacity,
          lineHidden: ghost ? 0.15 : 0,
        };
      }
      // Body picks use the same native edge centerlines as the normal display.
      // Keep the surface outline for contact warnings, active hidden/ghost peek, and non-faded step connection partners.
      const connBase = !peeking && !isolated && !this.contactLinks.has(BASE) && bodyState === 0 && this.connectionBase;
      b.surface.outline = peeking ? ACCENT : lineOnly || isolated ? null : contactBase ? CONTACT_COLOR : connBase ? ACCENT : null;
      const moved = t ?? translation(offset ?? [0, 0, 0]);
      b.surface.transform = moved;
      if (b.analysisSurface) {
        b.analysisSurface.capColor = b.surface.capColor;
        b.analysisSurface.pickTransparent = b.surface.pickTransparent;
        b.analysisSurface.material = {
          color: b.surface.material.color,
          metallic: b.surface.material.metallic,
          roughness: b.surface.material.roughness,
          opacity: b.surface.material.opacity,
          colorWrite: b.surface.material.colorWrite,
          unlit: b.surface.material.unlit,
          doubleSided: b.surface.material.doubleSided,
        };
        b.analysisSurface.pickable = pickable;
        b.analysisSurface.visible = visible;
        b.analysisSurface.outline = b.surface.outline;
        b.analysisSurface.transform = moved;
      }
      if (b.edges) b.edges.transform = moved;
      if (b.points) b.points.transform = moved;
      for (let i = 0; i < b.highlights.length; i++) b.highlights[i].transform = moved;
      // (Its hatch on the exact section's cut, G19.3/4: moved with it, faint when it is.)
      const hatch = this.hatchLines.get(bi);
      if (hatch) { hatch.transform = moved; hatch.visible = !hidden && !hideContext && !wireContext && !lineOnly; hatch.material = { opacity: bodyHatchOpacity(ghost, fadeContext) }; }
      const edgeStyle = { lineOver: mode === 'wireframe' || peeking || wireContext, lineDash: null, lineHidden: mode === 'hidden-lines-dashed' ? HIDDEN_LINE_SHARE : 0, lineHiddenDash: mode === 'hidden-lines-dashed' ? HIDDEN_DASH : null };
      if (b.edges) { b.edges.material = { color: peeking || connBase ? ACCENT : bodyState === 2 ? this.theme.selection : bodyState === 1 ? this.theme.selectionHover : this.theme.edge, lineWidth: peeking ? SELECTION_EDGE_WIDTH : bodyState === 2 ? SELECTION_EDGE_WIDTH : connBase ? 2.6 : bodyState === 1 ? 2.2 : 1.2, opacity: peeking ? EDGE_OPACITY : bodyEdgeOpacity(ghost, isolated, isolationMode), ...edgeStyle }; b.edges.pickable = pickable; b.edges.visible = peeking || (!hidden && !hideContext && (wireContext || bodyState > 0 || connBase || (this.settings ? this.settings.environment.edges : true))); }
      for (let i = 0; i < b.highlights.length; i++) { const highlight = b.highlights[i]; highlight.material = edgeStyle; highlight.visible = !hidden && !isolated; }
    });
    const nextIsolation = view.isolatedInstances?.length ? view.isolatedInstances : null;
    const hasBodyIsolation = !!view.isolatedBodies?.size;
    const nextPeekKey = peek ? (peek.kind === 'body' ? `b:${peek.bodyIndex}` : `i:${peek.instanceId}:${peek.bodyIndex}`) : '';
    const isolationChanged = this.instanceIsolation === undefined
      ? nextIsolation !== null
      : !sameStringArray(this.instanceIsolation, nextIsolation)
        || this.instanceIsolationMode !== isolationMode
        || this.instanceHasBodyIsolation !== hasBodyIsolation;
    const peekChanged = this.instancePeekKey !== nextPeekKey;
    if (isolationChanged || this.instanceIsolation === undefined) {
      this.instanceIsolation = nextIsolation ? nextIsolation.slice() : null;
      this.instanceIsolationMode = isolationMode;
      this.instanceHasBodyIsolation = hasBodyIsolation;
    }
    this.instancePeekKey = nextPeekKey;
    const instancesChanged = this.instanceDisplayMode !== mode || isolationChanged || peekChanged;
    if (instancesChanged) this.paintInstances();
    if (anyBodyChanged || instancesChanged) this.applyClip();
  }

  private updateBodyEdgeHighlights(b: Body, edgeState: Map<number, number>): void {
    let hoverSet: Set<number> | null = null;
    let pickedSet: Set<number> | null = null;
    for (const [edge, state] of edgeState) {
      if (state === 2) (pickedSet ??= new Set()).add(edge);
      else if (state === 1) (hoverSet ??= new Set()).add(edge);
    }
    const themeChanged = b.highlightTheme !== this.theme;
    const hoverChanged = themeChanged || !sameNumberSet(b.hoverEdges, hoverSet);
    const pickedChanged = themeChanged || !sameNumberSet(b.pickedEdges, pickedSet);
    if (!hoverChanged && !pickedChanged) return;

    const lines = b.result.mesh.edgeLines, edgeOf = b.result.mesh.edgeOfSegment;
    if (hoverChanged) {
      b.hoverHighlight = this.syncHighlightSlot(
        b.hoverHighlight ?? null,
        hoverSet,
        lines,
        edgeOf,
        this.theme.selectionHover,
        HOVERED_EDGE_WIDTH,
      );
      b.hoverEdges = hoverSet;
    }
    if (pickedChanged) {
      b.pickedHighlight = this.syncHighlightSlot(
        b.pickedHighlight ?? null,
        pickedSet,
        lines,
        edgeOf,
        this.theme.selection,
        PICKED_EDGE_WIDTH,
      );
      b.pickedEdges = pickedSet;
    }
    b.highlightTheme = this.theme;
    b.highlights.length = 0;
    if (b.hoverHighlight && b.hoverEdges?.size) b.highlights.push(b.hoverHighlight);
    if (b.pickedHighlight && b.pickedEdges?.size) b.highlights.push(b.pickedHighlight);
  }

  private syncHighlightSlot(
    existing: Mesh | null,
    edges: ReadonlySet<number> | null,
    lines: ArrayLike<number>,
    edgeOf: ArrayLike<number>,
    color: Vec3,
    lineWidth: number,
  ): Mesh | null {
    const positions: number[] = [];
    if (edges?.size) {
      for (let segment = 0; segment < lines.length / 6; segment++) {
        if (!edges.has(edgeOf[2 * segment])) continue;
        for (let k = 0; k < 6; k++) positions.push(lines[6 * segment + k]);
      }
    }
    const canReuse = !!existing && typeof (existing.geometry as Geometry & { setLinePositions?: unknown }).setLinePositions === 'function';
    if (!positions.length) {
      if (existing) {
        if (canReuse) {
          (existing.geometry as Geometry & { setLinePositions(p: ArrayLike<number>): void }).setLinePositions([]);
          existing.visible = false;
          return existing;
        }
        existing.remove();
        existing.geometry.dispose();
      }
      return null;
    }
    if (canReuse && existing) {
      (existing.geometry as Geometry & { setLinePositions(p: ArrayLike<number>): void }).setLinePositions(positions);
      existing.material = { color, unlit: true, lineWidth };
      existing.visible = true;
      return existing;
    }
    if (existing) {
      existing.remove();
      existing.geometry.dispose();
    }
    const geometry = this.viewer.createGeometry({ positions, topology: 'lines' });
    return this.viewer.add(geometry, { material: { color, unlit: true, lineWidth }, pickable: false, castShadow: false, bounded: false });
  }

  private dropHighlights(b: Body): void {
    const seen = new Set<Mesh>();
    for (const highlight of [b.hoverHighlight, b.pickedHighlight, ...b.highlights]) {
      if (!highlight || seen.has(highlight)) continue;
      seen.add(highlight);
      highlight.remove();
      highlight.geometry.dispose();
    }
    b.hoverHighlight = null;
    b.pickedHighlight = null;
    b.highlights.length = 0;
    b.hoverEdges = null;
    b.pickedEdges = null;
    b.highlightTheme = null;
  }

  /** Lights that follow the camera, as the WebGL renderer's: a key from upper left, a fill from the right. */
  private lights(camera: OrbitCamera): Light[] {
    const { right, up, forward } = camera.basis();
    return [
      { kind: 'directional', direction: toward(right, up, forward, -0.45, 0.55, 0.70), intensity: 0.8 },
      { kind: 'directional', direction: toward(right, up, forward, 0.6, -0.2, 0.5), intensity: 0.22 },
      // No light, only a shadow from nearly overhead (fixed, so it stays put as the view turns).
      { kind: 'directional', direction: [0.12, 0.18, -1], intensity: 0, castShadow: true },
    ];
  }

  render(camera: OrbitCamera, view: ViewState): void {
    const nextMode = this.resolveDisplayMode(view), modeChanged = nextMode.effective !== this.displayMode.effective;
    this.displayMode = nextMode;
    // Camera-only frames retain the existing per-body state cache and do not repaint every body.
    if (modeChanged || !this.view) this.setState(view);
    const lineOnly = lineDisplayMode(this.displayMode.effective);
    const v = this.viewer, w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    this.syncCameraToViewer(camera, w, h);
    const b = this.bounds(), { size, radius: aoRadius } = aoRadiusOfBounds(b);
    const r = this.settings;
    if (r) {
      // The settings' lights; the first directional one that casts a shadow casts it on the ground.
      v.lights = r.lights.map((l): Light => l.kind === 'directional' ? { ...l }
        : l.kind === 'point' ? { kind: 'point', position: l.position, color: l.color, intensity: l.intensity * size * size * 0.05, range: l.range,
          ...(l.castShadow === undefined ? {} : { castShadow: l.castShadow }), ...(l.shadowRadius === undefined ? {} : { shadowRadius: l.shadowRadius }) }
          : { kind: 'spot', position: l.position, direction: l.direction, color: l.color, intensity: l.intensity * size * size * 0.05, range: l.range, angle: l.angle, penumbra: l.penumbra,
            ...(l.castShadow === undefined ? {} : { castShadow: l.castShadow }), ...(l.shadowRadius === undefined ? {} : { shadowRadius: l.shadowRadius }) });
      const e = r.environment;
      const envMap = e.map ? this.imageTexture(e.map.image) : e.studio ? this.studioTexture(e.studio.kind) : null;
      v.environment = { sky: [0.95, 0.96, 1], ground: [0.55, 0.53, 0.5], ambient: e.ambient, exposure: e.exposure, toneMapping: e.toneMapping, ...postOf(e.post), softShadows: RENDER_SUN_SIZE, contactShadows: !this.interacting ? { strength: 0.72 } : false, ambientOcclusion: e.occlusion && !this.interacting ? { radius: aoRadius, strength: 0.9 } : false, ...(envMap ? { map: envMap, mapIntensity: e.map?.intensity ?? e.studio?.intensity ?? 1 } : {}) };
    } else {
      v.lights = this.lights(camera);
      v.environment = { sky: [0.95, 0.96, 1], ground: [0.55, 0.53, 0.5], ambient: 0.4, ambientOcclusion: this.aoEnabled && !this.interacting && !lineOnly ? { radius: aoRadius, strength: this.theme.ao } : false };
    }
    if (lineOnly) v.environment = { ...v.environment, ambientOcclusion: false };
    const groundVisible = !lineOnly && (r ? r.environment.ground : true);
    if (this.ground && this.ground.visible !== groundVisible) this.ground.visible = groundVisible;
    // The display's pixel ratio as it is now (it changes with the browser zoom, or on another screen).
    this.updateSilhouettes();
    v.resize(viewportPixelRatio());
    const gpuDrivenActive = this.meshAssembly.isGpuDrivenActive();
    const frameStart = gpuDrivenActive ? performance.now() : 0;
    if (gpuDrivenActive) {
      this.meshAssembly.prepareGpuDrivenFrame({
        viewProj: Array.from(camera.viewProjection()),
        viewportWidth: Math.max(1, w),
        viewportHeight: Math.max(1, h),
      });
    }
    v.render();
    if (gpuDrivenActive) {
      this.meshAssembly.recordFrameTiming(performance.now() - frameStart);
    }
    this.submittedLabelCamera = pmiSvgCameraKey(camera, this.canvas);
    if (this.tally.tracking) this.countFrame();
  }

  // ---- O10: frame costs — the viewer's per-mesh counts, each body's meshes under its key ----
  private tally = new FrameCostTally();
  trackFrameCost(on: boolean): void { this.tally.tracking = on; this.viewer.costs = on; }
  frameCosts(): Partial<Record<DisplayModeStatus['effective'], FrameCost>> {
    const shown: (CostRecord | null)[] = this.bodies.map(b => this.tally.recordOf(b));
    for (const it of this.instances) for (const m of it.surfaces) shown.push(this.tally.recordOf(m));
    return this.tally.report('webgpu', shown);
  }
  /** #1667: read-only live WebGPU technical shading, per-part ISO cap hatching, and GPU silhouette state. */
  technicalSectionStats() {
    const distinctMap = new Map<string, { angle: number; spacing: number; pattern: string }>();
    let hatchedCapCount = 0;
    let technicalInstancesActive = 0;
    const recordHatch = (m: Mesh) => {
      if (!m.cap || !m.capHatch || !m.clipped) return;
      hatchedCapCount++;
      const pat = m.capHatch.pattern ?? 'single';
      const key = `${m.capHatch.angle}|${m.capHatch.spacing.toFixed(4)}|${pat}`;
      if (!distinctMap.has(key)) distinctMap.set(key, { angle: m.capHatch.angle, spacing: m.capHatch.spacing, pattern: pat });
    };
    for (const b of this.bodies) recordHatch(b.surface);
    for (const it of this.instances) {
      for (const m of it.surfaces) {
        recordHatch(m);
        if (m.material.shader === TECHNICAL_GOOCH_SURFACE_SHADER
          || m.material.shader === MATCAP_SURFACE_SHADERS['studio-clay']
          || m.material.shader === MATCAP_SURFACE_SHADERS['brushed-steel']
          || m.material.shader === MATCAP_SURFACE_SHADERS['ceramic-white']
          || m.material.shader === MATCAP_SURFACE_SHADERS['anodized-aluminum']) {
          technicalInstancesActive++;
        }
      }
    }
    let gpuSilhouetteMeshCount = 0;
    let gpuSilhouetteClippedCount = 0;
    if (this.silhouettes) {
      for (const entry of this.silhouettes.values()) {
        if (!entry.line || !entry.line.visible) continue;
        gpuSilhouetteMeshCount++;
        if (entry.line.clipped) gpuSilhouetteClippedCount++;
      }
    }
    const s = this.viewer.stats;
    return {
      backend: 'webgpu' as const,
      displayMode: this.displayMode.effective,
      clipActive: !!this.clip && this.clip.planes.length > 0,
      clipPlanesCount: this.clip?.planes.length ?? 0,
      partCount: this.bodies.length + this.instances.length,
      technicalInstancesActive,
      hatchedCapCount,
      distinctHatchStyles: Array.from(distinctMap.values()),
      gpuSilhouetteMeshCount,
      gpuSilhouetteClippedCount,
      viewerStats: { cpuTime: s.cpuTime, drawCalls: s.drawCalls, triangles: s.triangles, deviceLosses: s.deviceLosses },
    };
  }
  /** A body's surface with its silhouette, edges and highlight counted under its record. */
  private countMeshes(r: CostRecord, surface: Mesh, other: Mesh | null, highlights: readonly Mesh[] = []): void {
    const T = this.tally, costs = this.viewer.meshCosts();
    T.addMesh(r, costs.get(surface)); if (other) T.addMesh(r, costs.get(other)); for (const highlight of highlights) T.addMesh(r, costs.get(highlight));
    const line = this.silhouettes?.get(surface)?.line; if (line) T.addMesh(r, costs.get(line));
  }
  /** After a tracked frame: every mesh into the scene, then each body's taken off it into its own record. */
  private countFrame(): void {
    const T = this.tally, costs = this.viewer.meshCosts(), meshes = this.viewer.meshList;
    T.begin(this.displayMode.effective);
    for (let i = 0; i < meshes.length; i++) T.addMesh(null, costs.get(meshes[i]));
    for (const b of this.bodies) {
      const r = T.recordOf(b) ?? T.recordNew(b, b.result.key);
      this.countMeshes(r, b.surface, b.edges, b.highlights);
      if (b.points) T.addMesh(r, costs.get(b.points));
      if (b.analysisSurface) T.addMesh(r, costs.get(b.analysisSurface));
    }
    for (const it of this.instances) {
      for (let bi = 0; bi < it.surfaces.length; bi++) this.countMeshes(T.recordOf(it.surfaces[bi]) ?? T.recordNew(it.surfaces[bi], it.id + '/' + it.bodies[bi].key), it.surfaces[bi], null);
      for (let e = 0; e < it.edges.length; e++) { const r = T.recordOf(it.surfaces[it.edgeBody[e]]); if (r) T.addMesh(r, costs.get(it.edges[e])); }
      if (it.threads && it.surfaces.length) { const r = T.recordOf(it.surfaces[0]); if (r) T.addMesh(r, costs.get(it.threads)); }
    }
    for (const b of this.bodies) { const r = T.recordOf(b); if (r) T.subtractFromScene(r); }
    for (const it of this.instances) for (const m of it.surfaces) { const r = T.recordOf(m); if (r) T.subtractFromScene(r); }
    T.end(this.viewer.stats.cpuTime);
  }

  /** Curved-face screen silhouettes are display lines, with no native pick identity. */
  private updateSilhouettes(): void {
    // (R2: the frame's seen set kept and cleared, not made a frame.)
    const cache = this.silhouettes ??= new Map(), seen = this.silhouettesSeen ??= new Set<Mesh>(); seen.clear();
    const isolationMode: IsolationContextMode = this.view?.isolationContextMode ?? 'ghost';
    const peek = this.view?.peekTarget;
    for (let bi = 0; bi < this.bodies.length; bi++) {
      const b = this.bodies[bi];
      const isolated = isBodyIsolatedOut(this.view, bi);
      const hideContext = isolated && isolationMode === 'hide';
      const peeking = peek?.kind === 'body' && peek.bodyIndex === bi;
      const visible = peeking || (!this.view?.hiddenBodies?.has(bi) && !hideContext);
      this.updateSilhouette(cache, seen, b.surface, b.result.mesh, peeking ? EDGE_OPACITY : b.edges?.material.opacity ?? ((b.analysisSurface ?? b.surface).pickable ? EDGE_OPACITY : FADED), visible);
    }
    for (const it of this.instances) {
      const faded = this.fadedInstance(it.id);
      const wireContext = faded && isolationMode === 'wireframe';
      const hideContext = faded && isolationMode === 'hide';
      for (let bi = 0; bi < it.surfaces.length; bi++) {
        const mine = it.looks[bi];
        const peeking = peek?.kind === 'instance-body' && peek.instanceId === it.id && peek.bodyIndex === bi;
        const opacity = peeking ? EDGE_OPACITY : wireContext ? ISOLATION_WIREFRAME_EDGE_OPACITY : faded ? FADED : mine?.ghost ? GHOST_OPACITY : 1;
        this.updateSilhouette(cache, seen, it.surfaces[bi], it.sharing[bi] ? it.shapes[bi]!.ref : it.bodies[bi].mesh, opacity, peeking || (!mine?.hidden && !hideContext));
      }
    }
    let dropped = false;
    for (const [surface, entry] of cache) if (!seen.has(surface)) { entry.line?.remove(); cache.delete(surface); dropped = true; }
    // (A contour no surface draws any more: its geometry released.)
    if (this.contours && (dropped || this.contoursStale)) {
      this.contoursStale = false;
      const live = new Set<DisplayMesh>(), contours = this.contours;
      for (const entry of cache.values()) live.add(entry.source);
      for (const [source, g] of contours) if (!live.has(source)) { g?.dispose(); contours.delete(source); }
    }
  }
  /**
   * A mesh's contour geometry (G8): its curved faces' triangles, drawn as the contour the GPU finds for the eye and the
   * surface's transform of each frame — one for every copy of that mesh, made once; null: no curved face.
   */
  private contourOf(source: DisplayMesh): Geometry | null {
    const contours = this.contours ??= new Map();
    if (contours.has(source)) return contours.get(source)!;
    const triangles = contourTriangles(source);
    const g = triangles.length ? this.viewer.createGeometry({ positions: source.positions, normals: source.normals, indices: triangles, topology: 'lines', contour: true }) : null;
    contours.set(source, g);
    return g;
  }
  private contours?: Map<DisplayMesh, Geometry | null>;
  private silhouettesSeen?: Set<Mesh>;
  private contoursStale?: boolean;
  /** One surface's silhouette: its mesh's contour through its transform; restyled when the mode or look did. */
  private updateSilhouette(cache: NonNullable<GpuRenderer['silhouettes']>, seen: Set<Mesh>, surface: Mesh, source: DisplayMesh, opacity: number, shown: boolean): void {
    if (!shown || this.settings || this.analysis || this.mould || !hasCurvedSilhouette(source)) return;
    seen.add(surface);
    const mode = this.displayMode.effective;
    let entry = cache.get(surface);
    if (!entry || entry.source !== source) {
      if (entry) { entry.line?.remove(); this.contoursStale = true; }
      const g = this.contourOf(source);
      const line = g ? this.viewer.add(g, { material: { color: this.theme.edge, unlit: true, lineWidth: 1.2 }, pickable: false, castShadow: false }) : null;
      entry = { source, mode: null, opacity: -1, edgeR: -1, edgeG: -1, edgeB: -1, clipped: false, line };
      cache.set(surface, entry);
    }
    if (entry.line) place(entry.line, surface.transform);
    const edge = this.theme.edge;
    if (entry.line && (entry.mode !== mode || entry.opacity !== opacity || entry.edgeR !== edge[0] || entry.edgeG !== edge[1] || entry.edgeB !== edge[2] || entry.clipped !== surface.clipped)) {
      entry.line.material = { color: edge, opacity, lineWidth: mode === 'technical' ? 1.8 : 1.2, lineOver: mode === 'wireframe', lineHidden: mode === 'hidden-lines-dashed' ? HIDDEN_LINE_SHARE : 0, lineHiddenDash: mode === 'hidden-lines-dashed' ? HIDDEN_DASH : null };
      entry.mode = mode;
      entry.opacity = opacity;
      entry.edgeR = edge[0];
      entry.edgeG = edge[1];
      entry.edgeB = edge[2];
      entry.clipped = surface.clipped;
    }
    if (entry.line && entry.line.clipped !== surface.clipped) entry.line.clipped = surface.clipped;
  }

  pickSurfacePoint(x: number, y: number, camera: OrbitCamera): Vec3 | null {
    this.sync(camera);
    const hit = this.raycastModel(x, y);
    return hit ? [...hit.point] as Vec3 : null;
  }

  pickFace(x: number, y: number, camera: OrbitCamera, _view: ViewState): FaceRef | null {
    this.sync(camera);
    const hit = this.raycastModel(x, y);
    if (!hit || hit.face === null) return null;
    const body = this.bodies.findIndex(b => b.surface === hit.mesh || b.analysisSurface === hit.mesh);
    return body < 0 ? null : { body, face: hit.face };
  }

  pickEdge(x: number, y: number, camera: OrbitCamera, _view: ViewState, radius = 6, frontOnly = false): EdgeRef | null {
    this.sync(camera);
    const hit = this.viewer.pickLine(x, y, radius, { throughSurfaces: !frontOnly && showsRearEdges(this.displayMode.effective), respectSurfaceDepth: true });
    if (!hit || hit.edge === null) return null;
    const body = this.bodies.findIndex(b => b.edges === hit.mesh);
    return body < 0 ? null : { body, edge: hit.edge };
  }

  /** The viewer's camera as the studio camera stands (picks may come between frames). */
  private desiredGridVisible = true;
  private tiltedUpActive = false;
  private tiltedGroundGrid: Mesh[] | null = null;

  private ensureTiltedGroundGrid(): Mesh[] {
    if (this.tiltedGroundGrid) return this.tiltedGroundGrid;
    const step = 10, half = 200;
    const minorPos: number[] = [], minorIdx: number[] = [];
    for (let v = -half; v <= half; v += step) {
      if (v === 0) continue;
      const baseX = minorPos.length / 3;
      minorPos.push(-half, v, 0, half, v, 0);
      minorIdx.push(baseX, baseX + 1);
      const baseY = minorPos.length / 3;
      minorPos.push(v, -half, 0, v, half, 0);
      minorIdx.push(baseY, baseY + 1);
    }
    const opts = { pickable: false, castShadow: false, receiveShadow: false, cap: false, clipped: false, bounded: false } as const;
    const minor = this.viewer.add(
      { positions: new Float32Array(minorPos), indices: new Uint32Array(minorIdx), topology: 'lines' },
      { ...opts, name: 'free-orbit-grid-minor', material: { color: '#787e88', opacity: 0.28, unlit: true, lineWidth: 1 } },
    );
    const axisX = this.viewer.add(
      { positions: new Float32Array([-half, 0, 0, half, 0, 0]), indices: new Uint32Array([0, 1]), topology: 'lines' },
      { ...opts, name: 'free-orbit-grid-x', material: { color: '#d96459', opacity: 0.75, unlit: true, lineWidth: 1.5 } },
    );
    const axisY = this.viewer.add(
      { positions: new Float32Array([0, -half, 0, 0, half, 0]), indices: new Uint32Array([0, 1]), topology: 'lines' },
      { ...opts, name: 'free-orbit-grid-y', material: { color: '#58b868', opacity: 0.75, unlit: true, lineWidth: 1.5 } },
    );
    for (const m of [minor, axisX, axisY]) m.pickTransparent = true;
    this.tiltedGroundGrid = [minor, axisX, axisY];
    return this.tiltedGroundGrid;
  }

  private syncCameraToViewer(camera: OrbitCamera, w = this.canvas.clientWidth, h = this.canvas.clientHeight): void {
    camera.aspect = w / Math.max(1, h);
    const { eye, forward, right, up } = camera.basis();
    // Normal unrolled upright Z-up views (including pitched 3D iso and top/bottom presets) keep world [0, 0, 1]
    // so Viewer.grid draws the procedural XY ground plane. Only switch to view-space up and the 3D ground mesh
    // when the horizon is rolled, the camera is upside down, or forward aligns with the Z pole.
    const tilted =
      Math.abs(camera.roll ?? 0) > 1e-4 ||
      Math.abs(right[2]) > 1e-4 ||
      up[2] <= 0 ||
      Math.hypot(forward[0], forward[1]) <= 1e-5;
    const farTarget = Math.max(Math.abs(camera.target[0]), Math.abs(camera.target[1]), Math.abs(camera.target[2])) >= 65536;
    this.tiltedUpActive = tilted;
    Object.assign(this.viewer.camera, {
      position: eye,
      target: [...camera.target],
      up: tilted ? [...up] : [0, 0, 1],
      fovY: (camera.fovY * 180) / Math.PI,
      projection: camera.ortho ? 'orthographic' : 'perspective',
    });
    const grid = this.viewer.grid;
    const show = Boolean(this.desiredGridVisible);
    if (tilted && !farTarget) {
      if (grid?.visible) grid.visible = false;
      const gridMeshes = show ? this.ensureTiltedGroundGrid() : this.tiltedGroundGrid;
      if (gridMeshes) for (const m of gridMeshes) if (m.visible !== show) m.visible = show;
    } else {
      if (grid && grid.visible !== show) grid.visible = show;
      if (this.tiltedGroundGrid) {
        if (farTarget) {
          // Remove world-origin grid meshes when target is far from origin so relative-raster precision stays active.
          for (const m of this.tiltedGroundGrid) { m.remove(); m.geometry.dispose(); }
          this.tiltedGroundGrid = null;
        } else {
          for (const m of this.tiltedGroundGrid) if (m.visible) m.visible = false;
        }
      }
    }
  }

  private sync(camera: OrbitCamera): void {
    this.syncCameraToViewer(camera);
  }

  /** The box around the bodies and the direct curves and surfaces. */
  bounds(visibleOnly = false): { min: Vec3; max: Vec3 } | null {
    if (visibleOnly) return this.measureBounds(true);
    // (Kept while what it is made of stays the same objects — the render asks for it every frame; G13.)
    const k = this.boundsKey;
    if (k && k[0] === this.bodies && k[1] === this.direct && k[2] === this.instances && k[3] === this.poses && k[4] === this.instancePreview && k[5] === this.clip) return this.boundsMemo;
    this.boundsKey = [this.bodies, this.direct, this.instances, this.poses, this.instancePreview, this.clip];
    return this.boundsMemo = this.measureBounds();
  }
  private boundsKey: unknown[] | null = null;
  private boundsMemo: { min: Vec3; max: Vec3 } | null = null;
  private measureBounds(visibleOnly = false): { min: Vec3; max: Vec3 } | null {
    if (!this.bodies.length && !this.direct.length && !this.instances.length && !this.meshAssembly.bounds) return null;
    const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
    if (this.meshAssembly.bounds) growBounds(min, max, this.meshAssembly.bounds);
    // (Cut by the section's plane where it cuts them, as the CPU's clipped meshes' boxes are: the ambient occlusion and the fit follow it.)
    const c = this.clip && { ...this.clip.planes[0], planes: this.clip.planes, bodies: this.clip.bodies, cutout: !!this.clip.cutout };
    for (const [index, body] of this.bodies.entries()) {
      if (visibleOnly && this.view?.hiddenBodies?.has(index)) continue;
      const box = visibleOnly
        ? ((body.points ?? body.analysisSurface ?? body.surface).bounds ?? body.result.mesh.bounds)
        : body.result.mesh.bounds;
      const kept = c?.bodies ? clipBox(box, c) : box;
      if (kept) growBounds(min, max, kept);
    }
    for (const d of this.direct) { const b = d.mesh.bounds; if (b) growBounds(min, max, b); }
    for (const it of this.instances) for (const [index, mesh] of it.surfaces.entries()) {
      if (visibleOnly && it.looks[index]?.hidden) continue;
      const box = c && !this.sectionExcludes(it.id) ? clipBox(mesh.bounds, c) : mesh.bounds;
      if (box) growBounds(min, max, box);
    }
    return min[0] <= max[0] ? { min, max } : null;
  }

  /** Cosmetic threads: thin rings in the edge colour, a little faded. */
  setThreads(lines: Float32Array): void {
    if (this.threads) { this.threads.remove(); this.threads.geometry.dispose(); this.threads = null; }
    if (lines.length) this.threads = this.viewer.add({ positions: lines, topology: 'lines' }, { material: { color: this.theme.edge, unlit: true, lineWidth: 1, opacity: 0.55 }, pickable: false, castShadow: false });
    this.applyClip(); this.viewer.requestRender();
  }

  /**
   * A look's colour map, loaded once per image (the bodies are painted again when it arrives), and the
   * geometry's texture coordinates to match: tiled every `scale` mm with a map, else as made (the
   * part's box, which shader materials read).
   */
  private mapFor(g: Geometry, mesh: DisplayMesh, look: Appearance | null, keep: { tile?: number }) {
    const t = look?.texture, tile = t ? t.scale : undefined;
    if (keep.tile !== tile) { g.setUVs(t ? tiledUVs(mesh.positions, mesh.normals, t.scale) : boxUVs(mesh.positions, mesh.normals, mesh.bounds)); keep.tile = tile; }
    return t ? this.imageTexture(t.image) : null;
  }

  /** G15b: a studio environment made by the viewer, once (kept with the images, by kind). */
  private studioTexture(kind: StudioKind): ImageTexture {
    const key = `studio:${kind}`;
    let t = this.maps.get(key);
    if (!t) { t = this.viewer.createTexture(studioEnvironment(kind, 1024)); this.maps.set(key, t); }
    return t;
  }

  /** An image (a data URL) as a texture, loaded once (null while it loads: the bodies are painted again when it arrives). */
  private imageTexture(url: string): ImageTexture | null {
    if (this.maps.has(url)) return this.maps.get(url) ?? null;
    this.maps.set(url, null);
    void (async () => {
      try {
        const bitmap = await createImageBitmap(await (await fetch(url)).blob());
        this.maps.set(url, this.viewer.createTexture(bitmap));
        for (const b of this.bodies) b.state = '';
        if (this.view) this.setState(this.view);
        this.paintInstances(); this.viewer.requestRender();
      } catch { /* not an image the browser reads: drawn without it */ }
    })();
    return null;
  }

  /** Zebra stripes, draft angle, curvature heatmap, or overhang map on every body in the modelling view (null: the plain look). */
  setAnalysis(mode: Analysis | null): void {
    const key = analysisKeyOf(mode);
    if (key === this.analysisKey) return;
    this.analysisKey = key;
    const nextGpu = surfaceAnalysisOptionsOf(mode);
    const nextShader = mode && typeof mode === 'object' && mode.kind === 'overhang' ? overhang(mode.sinLimit, mode.bedZ) : null;
    const prevShader = this.analysis;
    const prevActive = this.analysisActive;
    this.gpuAnalysis = nextGpu;
    this.analysis = nextShader;
    this.analysisActive = !!(nextGpu || nextShader);
    this.viewer.surfaceAnalysis = this.settings ? { mode: 'none' } : (nextGpu ?? { mode: 'none' });
    if (prevActive !== this.analysisActive) this.applyMaps();
    if (prevShader !== nextShader || prevActive !== this.analysisActive) {
      for (const b of this.bodies) b.state = '';
      if (this.view) this.setState(this.view);
      this.paintInstances();
    }
    this.viewer.requestRender();
  }

  /** Tool regions: a see-through blue surface and its rims. */
  setRegions(mesh: { positions: Float32Array; normals: Float32Array; indices: Uint32Array; rims: Float32Array } | null): void {
    for (const m of this.regions) { m.remove(); m.geometry.dispose(); }
    this.regions = [];
    if (mesh && mesh.indices.length) {
      this.regions.push(this.viewer.add({ positions: mesh.positions, normals: mesh.normals, indices: mesh.indices }, { material: { color: '#4aa8ff', roughness: 0.6, opacity: 0.22, doubleSided: true }, pickable: false, castShadow: false }));
      this.regions.push(this.viewer.add({ positions: mesh.rims, topology: 'lines' }, { material: { color: '#6cbcff', unlit: true, lineWidth: 1.4, opacity: 0.9 }, pickable: false, castShadow: false }));
    }
    this.applyClip(); this.viewer.requestRender();
  }

  /** Render parametric Reference Canvases as textured quads in world plane coordinates. */
  setCanvases(canvases: readonly CanvasVisual[] | null): void {
    const nextList = canvases ?? [];
    if (nextList.length === 0 && this.canvasEntries.length === 0) return;
    const oldById = new Map<string, (typeof this.canvasEntries)[number]>();
    for (const e of this.canvasEntries) oldById.set(e.id, e);
    const kept: (typeof this.canvasEntries) = [];

    for (const c of nextList) {
      const texKey = `${c.blob}:${c.mimeType}`;
      // Opacity stays strictly < 1 so unlit surface rendering enters the blended transparency pass (supports PNG/SVG alpha).
      const effOpacity = Math.min(0.999, Math.max(0.01, c.opacity));
      const tex = this.canvasTextureFor(c, texKey);
      const borderColor = c.selected ? '#4ea6ff' : '#7b8aa0';
      const borderOpacity = c.selected ? 0.92 : 0.45;
      const borderWidth = c.selected ? 1.8 : 1.0;

      const existing = oldById.get(c.id);
      if (existing && sameCanvasGeometry(existing.geom, c)) {
        oldById.delete(c.id);
        existing.texKey = texKey;
        existing.opacity = effOpacity;
        existing.mesh.material = tex
          ? { color: '#ffffff', unlit: true, doubleSided: true, opacity: effOpacity, map: tex }
          : { color: '#dce4ef', unlit: true, doubleSided: true, opacity: effOpacity * 0.3 };
        existing.outline.material = { color: borderColor, unlit: true, lineWidth: borderWidth, opacity: borderOpacity };
        kept.push(existing);
        continue;
      }

      const quad = canvasWorldQuad(
        {
          id: c.id,
          name: c.id,
          blob: c.blob,
          mimeType: c.mimeType,
          widthPx: c.widthPx,
          heightPx: c.heightPx,
          plane: c.resolvedPlane,
          offsetX: c.offsetX,
          offsetY: c.offsetY,
          rotationDeg: c.rotationDeg,
          scale: c.scale,
          flipX: c.flipX,
          flipY: c.flipY,
          opacity: c.opacity,
        },
        c.resolvedPlane,
      );
      const positions = new Float32Array([
        ...quad.topLeft,
        ...quad.topRight,
        ...quad.bottomRight,
        ...quad.bottomLeft,
      ]);
      const normals = new Float32Array([
        ...quad.normal,
        ...quad.normal,
        ...quad.normal,
        ...quad.normal,
      ]);
      const uvs = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
      const indices = new Uint32Array([0, 3, 2, 0, 2, 1]);
      const opts = { pickable: false, castShadow: false, receiveShadow: false, bounded: false, clipped: false } as const;
      const mesh = this.viewer.add(
        { positions, normals, uvs, indices, topology: 'triangles' },
        {
          ...opts,
          name: `ref-canvas-${c.id}`,
          material: tex
            ? { color: '#ffffff', unlit: true, doubleSided: true, opacity: effOpacity, map: tex }
            : { color: '#dce4ef', unlit: true, doubleSided: true, opacity: effOpacity * 0.3 },
        },
      );
      mesh.pickTransparent = true;
      const outlinePos = new Float32Array([
        ...quad.topLeft, ...quad.topRight,
        ...quad.topRight, ...quad.bottomRight,
        ...quad.bottomRight, ...quad.bottomLeft,
        ...quad.bottomLeft, ...quad.topLeft,
      ]);
      const outline = this.viewer.add(
        { positions: outlinePos, indices: new Uint32Array([0, 1, 2, 3, 4, 5, 6, 7]), topology: 'lines' },
        { ...opts, name: `ref-canvas-border-${c.id}`, material: { color: borderColor, unlit: true, lineWidth: borderWidth, opacity: borderOpacity } },
      );
      outline.pickTransparent = true;
      kept.push({ id: c.id, geom: captureCanvasGeometry(c), texKey, opacity: effOpacity, mesh, outline });
    }

    for (const stale of oldById.values()) {
      stale.mesh.remove();
      stale.mesh.geometry.dispose();
      stale.outline.remove();
      stale.outline.geometry.dispose();
    }
    this.canvasEntries = kept;
    this.viewer.requestRender();
  }

  private canvasTextureFor(c: CanvasVisual, texKey: string): ImageTexture | null {
    if (this.canvasTextures.has(texKey)) return this.canvasTextures.get(texKey) ?? null;
    const raw = getBlob(c.blob);
    if (!(raw instanceof Uint8Array)) return null;
    this.canvasTextures.set(texKey, null);
    void loadCanvasRaster(c.blob, raw, c.mimeType).then(raster => {
      if (this.disposed) return;
      const tex = this.viewer.createTexture(raster.source);
      this.canvasTextures.set(texKey, tex);
      let updated = false;
      for (const entry of this.canvasEntries) {
        if (entry.texKey !== texKey) continue;
        entry.mesh.material = { color: '#ffffff', unlit: true, doubleSided: true, opacity: entry.opacity, map: tex };
        updated = true;
      }
      if (updated) this.viewer.requestRender();
    }).catch(() => { /* invalid image bytes: keep fallback wireframe quad without throwing */ });
    return null;
  }

  /** Direct geometry: surfaces as two-sided meshes, curves as lines; the selected ones outlined with their control nets. */
  setDirect(items: DirectDisplay[], selected: readonly string[]): void {
    for (const d of this.direct) { d.mesh.remove(); d.mesh.geometry.dispose(); }
    for (const c of this.controls) { c.remove(); c.geometry.dispose(); }
    this.direct = []; this.controls = [];
    for (const it of items) {
      if (it.preview) {
        this.controls.push(this.viewer.add({ positions: it.positions, topology: 'lines' }, { material: { color: this.theme.selection, lineWidth: 3, unlit: true }, pickable: false, castShadow: false }));
        continue;
      }
      const on = selected.includes(it.id);
      const mesh = it.kind === 'surface'
        ? this.viewer.add({ positions: it.positions, normals: it.normals, indices: it.indices }, { name: 'direct:' + it.id, material: { color: on ? this.theme.selection : DIRECT_LOOK_HEX.surface, roughness: 0.5, doubleSided: true } })
        : this.viewer.add({ positions: it.positions, topology: 'lines' }, { name: 'direct:' + it.id, material: { color: on ? this.theme.selection : DIRECT_LOOK_HEX.curve, unlit: true, lineWidth: on ? SELECTION_EDGE_WIDTH : 2 }, castShadow: false });
      if (on && it.kind === 'surface') mesh.outline = this.theme.selection;
      this.direct.push({ id: it.id, mesh, kind: it.kind, selected: on });
      if (on && it.isos?.length) this.controls.push(this.viewer.add({ positions: it.isos, topology: 'lines' }, { material: { color: DIRECT_LOOK_HEX.isos, unlit: true, lineWidth: 1, opacity: 0.55 }, pickable: false, castShadow: false }));
      if (on && it.controls.length) this.controls.push(this.viewer.add({ positions: it.controls, topology: 'lines' }, { material: { color: DIRECT_LOOK_HEX.controls, unlit: true, lineWidth: 1.2 }, pickable: false, castShadow: false }));
    }
    this.applyClip(); this.viewer.requestRender();
  }

  /**
   * Instances of other parts: lit like bodies, with their edges and thread rings; the selected ones outlined. An instance
   * whose bodies and rings are as they were keeps its meshes (a new selection, a re-evaluation that changed nothing, G1):
   * only new or changed ones are made, and gone ones released.
   */
  /** @internal Copies share one tessellation (G10, default); false: each its own, as before (the flow's oracle compares them). */
  shareCopies = true;
  private shapes = new Map<string, Shape[]>();
  /** The shape a body is a copy of under its placement P, and the matrix that moves the shape's geometry onto it; or a new shape with it as the reference. */
  private shapeOf(mesh: DisplayMesh, P: Float64Array, owned: DisplayMesh, previous?: Shape | null): { shape: Shape; T: Float64Array } {
    const key = topologyKey(mesh), list = this.shapes.get(key) ?? [];
    for (const shape of list) {
      if (shape === previous) continue;
      const T = multiply(P, shape.inverse);
      if (movedCopy(shape.ref, mesh, T)) { shape.owners++; return { shape, T }; }
    }
    const shape: Shape = {
      key, ref: owned, inverse: invert(P), owners: 1, colorKey: null,
      surface: this.viewer.createGeometry({ positions: mesh.positions, normals: mesh.normals, indices: mesh.indices }),
      edges: mesh.edgeLines.length ? this.viewer.createGeometry({ positions: mesh.edgeLines, topology: 'lines' }) : null,
    };
    list.push(shape); this.shapes.set(key, list);
    return { shape, T: multiply(P, shape.inverse) };
  }
  /** Each placed body retains its shape even when it temporarily draws a private surface. */
  private releaseShape(shape: Shape): void {
    if (--shape.owners > 0) return;
    shape.surface.dispose(); shape.edges?.dispose();
    const list = this.shapes.get(shape.key)?.filter(x => x !== shape) ?? [];
    if (list.length) this.shapes.set(shape.key, list); else this.shapes.delete(shape.key);
  }

  /** @internal Copies shared or each its own (G10), every instance made again. */
  setShareCopies(on: boolean): void {
    this.shareCopies = on;
    for (const it of this.instances) this.dropInstance(it);
    this.instances = [];
    this.setInstances(this.lastItems, this.instanceSelection);
  }
  private lastItems: InstanceItem[] = [];

  /** RS2: the links in contact, outlined in the error colour (set at the time of impact, cleared with the motion). */
  setContactLinks(links: readonly string[]): void {
    const next = new Set(links);
    if (sameStringSet(next, this.contactLinks)) return;
    this.contactLinks = next;
    if (this.view) this.setState(this.view);
    this.paintInstances(); this.viewer.requestRender();
  }

  /** Assembly Steps: visible mate partner bodies and base outlined in amber ACCENT (read-only overlay). */
  setConnectionHighlights(highlights: { instances: readonly string[]; base?: boolean } | null): void {
    const nextInstances = highlights?.instances ?? [];
    const nextBase = !!highlights?.base;
    const sameInstances = nextInstances.length === this.connectionInstanceIds.length && nextInstances.every((v, i) => v === this.connectionInstanceIds[i]);
    if (sameInstances && nextBase === this.connectionBase) return;
    const baseChanged = nextBase !== this.connectionBase;
    this.connectionInstanceIds = [...nextInstances];
    this.connectionBodies = parseInstanceSelection(nextInstances);
    this.connectionBase = nextBase;
    if (baseChanged && this.view) {
      for (const b of this.bodies) b.state = null;
      this.setState(this.view);
    }
    this.paintInstances(); this.viewer.requestRender();
  }

  setInstances(items: InstanceItem[], selected: readonly string[]): void {
    this.meshAssembly.setSelection(selected);
    this.lastItems = items;
    const had = new Map(this.instances.map(it => [it.id, it]));
    this.instanceMeshes = new Map(items.map(it => [it.id, it.bodies.map(b => b.mesh)]));
    this.instances = items.map(it => {
      const old = had.get(it.id);
      if (old && old.sigs.length === it.bodies.length && old.sigs.every((s, i) => sameMesh(s, it.bodies[i])) && sameLines(old.threadLines, it.threads)) { had.delete(it.id); old.bodies = it.bodies; old.looks = bodyLooksOf(it.bodies, it.looks); return old; }
      // A changed owner cannot rejoin its own stale shape through G10's cross-copy rounding tolerance.
      const previous = it.bodies.map(body => {
        const bi = old?.sigs.findIndex(s => s.key === body.key) ?? -1;
        return old && bi >= 0 && !sameMesh(old.sigs[bi], body) ? old.shapes[bi] : null;
      });
      const made = this.makeInstance(it, it.bodies.map(signature), previous); made.looks = bodyLooksOf(it.bodies, it.looks);
      return made;
    });
    for (const it of had.values()) this.dropInstance(it);
    this.instanceSelection = selected; this.litBodies = parseInstanceSelection(selected);
    this.paintInstances(); this.placePreview(); this.applyClip();
  }

  private makeInstance(it: InstanceItem, sigs: MeshSignature[], previous: (Shape | null | undefined)[] = []): PlacedInstance {
    // (G10: with a placement, each body joins the copies of its shape — or starts a shape — and draws it through its matrix.)
    const P = this.shareCopies && it.placement ? it.placement : null, found = it.bodies.map((b, bi) => P ? this.shapeOf(b.mesh, P, sigs[bi].mesh ?? b.mesh, previous[bi]) : null);
    const out: PlacedInstance = {
      looks: [], id: it.id, sigs, threadLines: it.threads, bodies: it.bodies,
      shapes: found.map(f => f?.shape ?? null), shareT: found.map(f => f?.T ?? IDENTITY_MAT4_F64), sharing: found.map(f => !!f),
      surfaces: it.bodies.map((b, bi) => { const f = found[bi]; return f ? this.sharedSurface(it.id, f.shape) : this.privateSurface(it.id, b.mesh); }),
      edgeBody: [], edgeSharing: [], edges: [],
      threads: it.threads?.length ? this.viewer.add({ positions: it.threads, topology: 'lines' }, { material: { color: this.theme.edge, unlit: true, lineWidth: 1, opacity: 0.55 }, pickable: false, castShadow: false }) : null,
    };
    it.bodies.forEach((b, bi) => {
      if (!b.mesh.edgeLines.length) return;
      const f = found[bi];
      out.edgeBody.push(bi); out.edgeSharing.push(!!f);
      out.edges.push(f ? this.sharedEdges(it.id, f.shape) : this.privateEdges(it.id, b.mesh));
    });
    return out;
  }
  private privateSurface(id: string, mesh: DisplayMesh): Mesh { return this.viewer.add({ positions: mesh.positions, normals: mesh.normals, indices: mesh.indices }, { name: 'inst:' + id }); }
  private sharedSurface(id: string, shape: Shape): Mesh { return this.viewer.add(shape.surface, { name: 'inst:' + id }); }
  private privateEdges(id: string, mesh: DisplayMesh): Mesh { return this.viewer.add({ positions: mesh.edgeLines, topology: 'lines' }, { name: 'inst:' + id, material: { color: this.theme.edge, unlit: true, lineWidth: 1.2 }, castShadow: false, pickable: false }); }
  private sharedEdges(id: string, shape: Shape): Mesh { return this.viewer.add(shape.edges!, { name: 'inst:' + id, material: { color: this.theme.edge, unlit: true, lineWidth: 1.2 }, castShadow: false, pickable: false }); }

  private dropInstance(it: PlacedInstance): void {
    it.surfaces.forEach((m, bi) => { m.remove(); if (!it.sharing[bi]) m.geometry.dispose(); });
    it.edges.forEach((m, k) => { m.remove(); if (!it.edgeSharing[k]) m.geometry.dispose(); });
    for (const shape of it.shapes) if (shape) this.releaseShape(shape);
    if (it.threads) { it.threads.remove(); it.threads.geometry.dispose(); }
  }

  /**
   * Which copies draw their shape's geometry and which their own (G10): a copy whose faces are picked, or whose look has a
   * texture or a shader material (its uvs from its own positions), paints its own; so does one wanting another base colour
   * than the shape's first sharer. Meshes are swapped where that changed; true if any was.
   */
  private bindShares(): boolean {
    const r = this.settings, agreed = new Map<Shape, Vec3>(), want: { it: PlacedInstance; bi: number; share: boolean }[] = [];
    for (const it of this.instances) {
      let sourceBodies: InstanceItem['sourceBodies'];
      for (const item of this.lastItems) if (item.id === it.id) { sourceBodies = item.sourceBodies; break; }
      it.shapes.forEach((shape, bi) => {
        if (!shape) return;
        const mine = it.looks[bi];
        const look = r ? resolveInstanceBodyRenderAppearance(r, it.id, it.bodies[bi]?.key, mine?.color, mine?.renderAppearance, mine?.material) : null;
        const base: Vec3 = look ? WHITE : mine?.color ?? this.theme.base;
        // (Copies drawing one geometry agree on its colour; one with face colours of its own paints a copy of its own.)
        const edgeLessSelected = !it.bodies[bi].mesh.edgeLines.length && !this.fadedInstance(it.id) && !this.contactLinks.has(it.id) && instanceBodyLit(this.litBodies, it.id, bi, sourceBodies);
        const own = edgeLessSelected || !!look && (!!look.texture || !!look.shader) || !!mine?.faces || this.instanceFaces.some(f => f.id === it.id && f.body === bi);
        let sharedBase = agreed.get(shape);
        if (!own && !sharedBase) { sharedBase = base; agreed.set(shape, base); }
        want.push({ it, bi, share: !own && !!sharedBase && sameVec3(sharedBase, base) });
      });
    }
    let swapped = false;
    for (const { it, bi, share } of want) {
      if (it.sharing[bi] === share) continue;
      const shape = it.shapes[bi]!, old = it.surfaces[bi];
      old.remove(); if (!it.sharing[bi]) old.geometry.dispose();
      it.surfaces[bi] = share ? this.sharedSurface(it.id, shape) : this.privateSurface(it.id, it.bodies[bi].mesh);
      it.sharing[bi] = share;
      swapped = true;
    }
    return swapped;
  }

  /** The instances shown moved, by a matrix each (G1): their meshes' transforms only, nothing made or uploaded. */
  setInstanceTransforms(transforms: ReadonlyMap<string, Float64Array> | null): void {
    this.poses = transforms; this.placePreview();
  }

  /** Instances' look: the modelling base, or their render appearance (by key inst:<id>). */
  private paintInstances(): void {
    const r = this.settings, env = r?.environment;
    const mode = this.displayMode.effective, lineOnly = lineDisplayMode(mode);
    const edgeStyle = { lineOver: mode === 'wireframe', lineDash: null, lineHidden: mode === 'hidden-lines-dashed' ? HIDDEN_LINE_SHARE : 0, lineHiddenDash: mode === 'hidden-lines-dashed' ? HIDDEN_DASH : null };
    // (G10: which copies share their shape's geometry; a swapped mesh is placed, clipped and painted below.)
    const swapped = this.bindShares();
    const isolationMode: IsolationContextMode = this.view?.isolationContextMode ?? 'ghost';
    const peek = this.view?.peekTarget;
    for (const it of this.instances) {
      const faded = this.fadedInstance(it.id);
      const wireContext = faded && isolationMode === 'wireframe';
      const hideContext = faded && isolationMode === 'hide';
      const fadeContext = faded && isolationMode === 'ghost';
      // (A nested part of a sub-assembly lights only its own bodies; `sourceBodies`: a section's cut bodies by their source.)
      const sourceBodies = instanceLit(this.litBodies, it.id) || instanceLit(this.connectionBodies, it.id)
        ? this.lastItems.find(x => x.id === it.id)?.sourceBodies : undefined;
      it.surfaces.forEach((m, bi) => {
        const tiles = this.instanceTiles.get(m) ?? {}; this.instanceTiles.set(m, tiles);
        const dm = this.instanceMeshes.get(it.id)?.[bi], shared = it.sharing[bi];
        const mine = it.looks[bi], hidden = !!mine?.hidden, ghost = !!mine?.ghost, customOpacity = mine?.opacity;
        const look = r ? resolveInstanceBodyRenderAppearance(r, it.id, it.bodies[bi]?.key, mine?.color, mine?.renderAppearance, mine?.material) : null;
        const peeking = peek?.kind === 'instance-body' && peek.instanceId === it.id && peek.bodyIndex === bi;
        const selected = !faded && !ghost && !this.contactLinks.has(it.id) && instanceBodyLit(this.litBodies, it.id, bi, sourceBodies);
        const partnerLit = !peeking && !faded && !ghost && !selected && !this.contactLinks.has(it.id) && instanceBodyLit(this.connectionBodies, it.id, bi, sourceBodies);
        const lookOpacity = look ? look.opacity : 1;
        const baseOpacity = customOpacity !== undefined
          ? Math.max(0.1, Math.min(1, lookOpacity * customOpacity))
          : ghost ? Math.min(GHOST_OPACITY, lookOpacity) : lookOpacity;
        const matCapPreset = !this.analysis ? matCapPresetOfDisplayMode(mode) : null;
        const modeShader = !this.analysis
          ? (mode === 'technical' ? TECHNICAL_GOOCH_SURFACE_SHADER : matCapPreset ? MATCAP_SURFACE_SHADERS[matCapPreset] : null)
          : null;
        m.material = modeShader
          ? { color: '#ffffff', metallic: 0, roughness: 0.85, opacity: baseOpacity, shader: modeShader, unlit: true, map: null, alphaCutoff: 0, ...finishOf(null, null) }
          : look ? { color: look.color, metallic: look.metallic, roughness: look.roughness, opacity: baseOpacity, shader: this.shaderOf(look.shader), doubleSided: !!look.twoSided, map: dm && !shared ? this.mapFor(m.geometry, dm, look, tiles) : null, alphaCutoff: look.cutout ?? 0, ...finishOf(look, dm?.positions ?? null) }
          : { color: '#ffffff', metallic: 0, roughness: 0.62, opacity: baseOpacity, shader: this.analysis, unlit: !!this.analysis, map: null, alphaCutoff: 0, ...finishOf(null, null) };
        // X-ray changes appearance only; picks retain the original material's transparency policy.
        m.pickTransparent = fadeContext || ghost || baseOpacity < 1;
        m.pickable = !faded && !hidden && !ghost;
        // Faded line-only / wireframe / hide context never acts as a solid occluder in front of isolated focus.
        m.visible = peeking || (!hidden && !hideContext && !wireContext && !(fadeContext && lineOnly));
        m.material = { colorWrite: !lineOnly, opacity: peeking ? 0.42 : bodySurfaceOpacity(baseOpacity, mode, ghost, fadeContext, customOpacity === undefined) };
        m.outline = peeking || partnerLit ? ACCENT : lineOnly || faded ? null : this.contactLinks.has(it.id) ? CONTACT_COLOR : null;
        // Face colours as the bodies' (paint): the base, picked faces mixed with the accent.
        const mesh = this.instanceMeshes.get(it.id)?.[bi];
        if (!mesh) return;
        const base: Vec3 = look ? WHITE : mine?.color ?? this.theme.base;
        let picked: Set<number> | null = null;
        for (let i = 0; i < this.instanceFaces.length; i++) {
          const f = this.instanceFaces[i];
          if (f.id === it.id && f.body === bi) (picked ??= new Set()).add(f.face);
        }
        // (Face colours of the look, over the body's: not under a render appearance, as the part's own bodies'.)
        const faces = look ? null : faceColorsOfMesh(mine, mesh);
        if (!mesh.edgeLines.length && !faded && !this.contactLinks.has(it.id) && instanceBodyLit(this.litBodies, it.id, bi, sourceBodies)) {
          picked ??= new Set();
          for (let i = 0; i < mesh.faceOfVertex.length; i++) picked.add(mesh.faceOfVertex[i]);
        }
        // (Its cap as the CPU's section painted it: an instance's cut face was never selected, the base colour; G2b.)
        m.capColor = base;
        // (A shared geometry: painted once in its sharers' base colour — none of them has picked faces.)
        if (shared) {
          const shape = it.shapes[bi]!, key = vec3Key(base);
          if (shape.colorKey === key) return;
          shape.colorKey = key;
          const colors = new Float32Array(shape.ref.positions.length);
          for (let v = 0; v < colors.length / 3; v++) colors.set(base, v * 3);
          shape.surface.setColors(colors);
          return;
        }
        // (The same colours on the same mesh as last time: nothing written. A new selection repaints none of them.)
        const prevPaint = this.instancePainted.get(m);
        if (
          prevPaint
          && prevPaint.mesh === mesh
          && sameVec3(prevPaint.base, base)
          && sameVec3(prevPaint.selection, this.theme.selection)
          && sameNumberSet(prevPaint.picked, picked)
          && sameColorMap(prevPaint.faces, faces)
        ) return;
        let clonedFaces: Map<number, Vec3> | null = null;
        if (faces && faces.size > 0) {
          clonedFaces = new Map();
          for (const [f, c] of faces) clonedFaces.set(f, [c[0], c[1], c[2]]);
        }
        this.instancePainted.set(m, {
          mesh,
          base: [base[0], base[1], base[2]],
          picked: picked && picked.size > 0 ? picked : EMPTY_NUMBER_SET,
          selection: [this.theme.selection[0], this.theme.selection[1], this.theme.selection[2]],
          faces: clonedFaces,
        });
        const on = mixColor(base, this.theme.selection, SELECTION_MIX);
        let onFace: Map<number, Vec3> | null = null;
        if (faces && faces.size > 0 && picked && picked.size > 0) {
          onFace = new Map();
          for (const [f, c] of faces) onFace.set(f, mixColor(c, this.theme.selection, SELECTION_MIX));
        }
        const colors = new Float32Array(mesh.positions.length);
        for (let v = 0; v < colors.length / 3; v++) {
          const f = mesh.faceOfVertex[v];
          colors.set(picked?.has(f) ? onFace?.get(f) ?? on : faces?.get(f) ?? base, v * 3);
        }
        m.geometry.setColors(colors);
      });
      it.edges.forEach((e, k) => {
        const bi = it.edgeBody[k], mine = it.looks[bi], hidden = !!mine?.hidden, ghost = !!mine?.ghost;
        const peeking = peek?.kind === 'instance-body' && peek.instanceId === it.id && peek.bodyIndex === bi;
        const selected = !faded && !ghost && !this.contactLinks.has(it.id) && instanceBodyLit(this.litBodies, it.id, bi, sourceBodies);
        const partnerLit = !peeking && !faded && !ghost && !selected && !this.contactLinks.has(it.id) && instanceBodyLit(this.connectionBodies, it.id, bi, sourceBodies);
        const edgeOpacity = peeking ? EDGE_OPACITY : wireContext ? ISOLATION_WIREFRAME_EDGE_OPACITY : fadeContext ? FADED : ghost ? GHOST_OPACITY : 1;
        e.material = { color: peeking || partnerLit ? ACCENT : selected ? this.theme.selection : this.theme.edge, lineWidth: peeking || selected ? SELECTION_EDGE_WIDTH : partnerLit ? 2.6 : 1.2, opacity: edgeOpacity, ...edgeStyle, lineOver: edgeStyle.lineOver || peeking || wireContext };
        e.pickable = false;
        e.visible = peeking || (!hidden && !hideContext && (wireContext || selected || partnerLit || (env ? env.edges : true)));
      });
      // Cosmetic thread rings are not native CAD edges.
      if (it.threads) { it.threads.material = { color: this.theme.edge, opacity: hideContext ? 0 : instanceThreadOpacity(fadeContext) }; it.threads.visible = !lineOnly && !hideContext && !wireContext; }
    }
    this.instanceDisplayMode = mode;
    if (swapped) { this.placePreview(); this.applyClip(); }
    this.viewer.requestRender();
  }

  /** An instance dragged with the gizmo: its meshes moved by the drag until it is evaluated where it lands. */
  setInstancePreview(preview: { id: string; matrix: Float64Array } | null): void {
    this.instancePreview = preview; this.placePreview();
  }
  private instancePreview: { id: string; matrix: Float64Array } | null = null;
  /** Each instance's meshes where it is shown: its pose (if any), then the gizmo's drag of it (if it is the one dragged). */
  private placePreview(): void {
    for (const it of this.instances) {
      const m = resolveInstanceMotion(it.id, this.poses, this.instancePreview, IDENTITY_MAT4_F64);
      // (A shared copy's meshes: its matrix onto the shape under the pose; G10.)
      it.surfaces.forEach((mesh, bi) => place(mesh, composeInstanceMatrix(m, it.shareT[bi], it.sharing[bi])));
      it.edges.forEach((mesh, k) => place(mesh, composeInstanceMatrix(m, it.shareT[it.edgeBody[k]], it.edgeSharing[k])));
      if (it.threads) place(it.threads, m);
    }
    this.viewer.requestRender();
  }

  /** Shows faces of instances as picked. */
  setInstanceFaces(faces: readonly { id: string; body: number; face: number }[]): void {
    this.instanceFaces = faces; this.paintInstances();
  }

  /** The instance under a point. */
  pickInstance(x: number, y: number, camera: OrbitCamera): string | null {
    return this.pickInstanceFace(x, y, camera)?.id ?? null;
  }

  /** The instance under a point, and which of its bodies' display faces (by the triangle hit). */
  pickInstanceFace(x: number, y: number, camera: OrbitCamera): { id: string; body: number; face: number; cap?: true } | null {
    if (!this.instances.length && !this.meshAssembly.bounds) return null;
    this.sync(camera);
    const hit = this.raycastModel(x, y), name = hit?.mesh.name;
    const path = hit && this.meshAssembly.path(hit.mesh, hit.instance);
    if (path) return { id: path, body: 0, face: -1 };
    if (!hit || !name?.startsWith('inst:')) return null;
    const it = this.instances.find(i => i.id === name.slice(5)), body = it ? it.surfaces.indexOf(hit.mesh) : -1;
    const mesh = body >= 0 ? this.instanceMeshes.get(it!.id)?.[body] : undefined;
    const face = mesh && hit.triangle !== null ? mesh.faceOfVertex[mesh.indices[hit.triangle * 3]] : -1;
    return { id: name.slice(5), body: Math.max(0, body), face: face ?? -1, ...(hit.cap ? { cap: true as const } : {}) };
  }

  /** Retry only on a proved void, retaining regular depth ordering for all other scene meshes. */
  private raycastModel(x: number, y: number): ReturnType<Viewer['raycast']> {
    let hit = this.viewer.raycast(x, y);
    if (this.clip || this.settings) return hit;
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!(w > 0 && h > 0)) return hit;
    let skipped: Set<string> | undefined;
    let ray: ReturnType<Viewer['camera']['ray']> | undefined;
    while (hit && !hit.cap && hit.triangle !== null) {
      const name = hit.mesh.name;
      if (!name?.startsWith('inst:') || skipped?.has(name)) return hit;
      const id = name.slice(5), it = this.instances.find(i => i.id === id);
      // Names are per occurrence, so only skip a name when it denotes just one accepted, static surface.
      if (it?.bodies.length !== 1 || it.surfaces[0] !== hit.mesh || this.instancePreview?.id === id || this.poses?.has(id)) return hit;
      const mesh = it.bodies[0].mesh, face = mesh.faceOfVertex[mesh.indices[hit.triangle * 3]];
      if (!(face >= 0)) return hit;
      ray ??= this.viewer.camera.ray(x / w * 2 - 1, 1 - y / h * 2, w / h);
      if (!passesPlacedBore(it.bodies[0], face, ray.origin, ray.direction)) return hit;
      (skipped ??= new Set()).add(name);
      hit = this.viewer.raycast(x, y, { bodies: { exclude: skipped } });
    }
    return hit;
  }

  /** The direct object under a point: a surface hit, else a curve within a few pixels. */
  pickDirect(x: number, y: number, camera: OrbitCamera): string | null {
    if (!this.direct.length) return null;
    this.sync(camera);
    const hit = this.viewer.raycast(x, y), line = this.viewer.pickLine(x, y, 6);
    const of = (m: Mesh | undefined) => m?.name?.startsWith('direct:') ? m.name.slice(7) : null;
    return of(line?.mesh) ?? of(hit?.mesh);
  }

  async createPathTrace(
    camera: OrbitCamera,
    options?: { width?: number; height?: number; bounces?: number; temporalReprojection?: boolean },
  ): Promise<RenderPathTraceSession> {
    this.sync(camera);
    return this.viewer.createPathTrace({
      ...options,
      temporalReprojection: options?.temporalReprojection ?? true,
    });
  }

  async syncPathTraceCamera(session: RenderPathTraceSession, camera: OrbitCamera): Promise<void> {
    this.sync(camera);
    if (session.setCamera) {
      await session.setCamera(this.viewer.camera);
    }
  }

  meshAssemblyGpuDrivenStats() {
    return this.meshAssembly.getGpuDrivenStats();
  }

  /** The frame as drawn, as a PNG. */
  async capture(): Promise<Blob> {
    const img = await this.viewer.capture(), c = new OffscreenCanvas(img.width, img.height);
    try {
      c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
      return await c.convertToBlob({ type: 'image/png' });
    } finally {
      c.width = 0;
      c.height = 0;
    }
  }

  dispose(): void {
    this.meshAssembly.update(this.viewer, []);
    this.disposed = true;
    this.recovery.dispose();
    this.setPrintDisplay(null);
    this.setCamDisplay(null);
    this.setAnnotationDrawings(null);
    this.setPcbDrawings(null);
    this.setCanvases(null);
    this.canvasTextures.clear();
    this.viewer.dispose();
  }
}

/** Texture coordinates by box projection: each vertex across the body's box on its face's two other axes. */
function boxUVs(P: Float32Array | Float64Array, N: Float32Array, b: { min: Vec3; max: Vec3 }): Float32Array {
  const uv = new Float32Array((P.length / 3) * 2), span = [0, 1, 2].map(k => Math.max(1e-9, b.max[k] - b.min[k]));
  for (let v = 0; v < P.length / 3; v++) {
    const n = [Math.abs(N[3 * v]), Math.abs(N[3 * v + 1]), Math.abs(N[3 * v + 2])], k = n[0] >= n[1] && n[0] >= n[2] ? 0 : n[1] >= n[2] ? 1 : 2;
    const [a, c] = k === 0 ? [1, 2] : k === 1 ? [0, 2] : [0, 1];
    uv[2 * v] = (P[3 * v + a] - b.min[a]) / span[a]; uv[2 * v + 1] = (P[3 * v + c] - b.min[c]) / span[c];
  }
  return uv;
}
