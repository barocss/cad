// Standalone Engineering WebGPU SDK Facade (`@barocss/gpu/api` — Track 3B / #1840).
// Provides a Three.js-ergonomic, CAD/Robotics/Digital-Twin-native API over BaroCSS GPU:
//   - Physically calibrated PBR engineering material presets (`ENGINEERING_MATERIALS`)
//   - Calibrated studio & technical inspection lighting rigs (`STUDIO_LIGHTING_PRESETS`)
//   - Live section planes with solid cap color (`setSectionPlane`)
//   - Exact B-rep Face / Edge / Instance topology picking (`pickTopologyAt`)
//   - 1-line FEA / Thermal / CFD / EMI scalar heatmap vertex coloring (`setScalarOverlay`)
//   - GPU-instanced large assembly registration + memory budget telemetry (`getStats`)
import type { Viewer, BackgroundInput, ClipPlane, Material } from '../viewer/viewer.js';
import type { Light } from '../viewer/lights.js';
import type { Projection } from '../viewer/camera.js';
import type { Vec3 } from '../core/geometry-types.js';
import { scene, show, Scene, LINE_MATERIAL, type FacadeMesh, type ViewName } from './scene.js';

export type EngineeringMaterialId =
  | 'aluminum-6061'
  | 'stainless-304'
  | 'titanium-ti6al4v'
  | 'anodized-black'
  | 'brass-c360'
  | 'copper-c110'
  | 'abs-dark'
  | 'polycarbonate-clear'
  | 'carbon-weave'
  | 'rubber-epdm';

export type StudioLightingPresetId =
  | 'studio-3point'
  | 'technical-high-key'
  | 'dark-showcase'
  | 'inspection-flat';

export type ScalarColormapId = 'viridis' | 'turbo' | 'coolwarm';

export const ENGINEERING_MATERIALS: Readonly<Record<EngineeringMaterialId, Material>> = Object.freeze({
  'aluminum-6061': { color: '#cfd6de', metallic: 0.92, roughness: 0.28 },
  'stainless-304': { color: '#dce2e8', metallic: 0.95, roughness: 0.22 },
  'titanium-ti6al4v': { color: '#9ea5ae', metallic: 0.88, roughness: 0.34 },
  'anodized-black': { color: '#242933', metallic: 0.82, roughness: 0.32 },
  'brass-c360': { color: '#d4af5a', metallic: 0.94, roughness: 0.26 },
  'copper-c110': { color: '#d27c54', metallic: 0.95, roughness: 0.24 },
  'abs-dark': { color: '#2c323d', metallic: 0.04, roughness: 0.56 },
  'polycarbonate-clear': { color: '#e6f2fa', metallic: 0.0, roughness: 0.08, opacity: 0.36 },
  'carbon-weave': { color: '#1f232a', metallic: 0.22, roughness: 0.38 },
  'rubber-epdm': { color: '#1b1d22', metallic: 0.0, roughness: 0.84 },
});

export const STUDIO_LIGHTING_PRESETS: Readonly<
  Record<StudioLightingPresetId, { readonly background: BackgroundInput; readonly lights: readonly Light[] }>
> = Object.freeze({
  'studio-3point': {
    background: { top: '#181d27', bottom: '#0f131a' },
    lights: [
      { kind: 'directional', direction: [0.65, -0.55, 0.82], color: '#fff8ee', intensity: 1.35 },
      { kind: 'directional', direction: [-0.75, 0.45, 0.55], color: '#cfe0ff', intensity: 0.55 },
      { kind: 'directional', direction: [0.1, 0.85, -0.25], color: '#f5b938', intensity: 0.35 },
    ],
  },
  'technical-high-key': {
    background: { top: '#eef2f7', bottom: '#d8e0eb' },
    lights: [
      { kind: 'directional', direction: [0.55, -0.6, 0.85], color: '#ffffff', intensity: 1.25 },
      { kind: 'directional', direction: [-0.6, 0.5, 0.65], color: '#e8f0fa', intensity: 0.72 },
    ],
  },
  'dark-showcase': {
    background: { top: '#12151e', bottom: '#080a0f' },
    lights: [
      { kind: 'directional', direction: [0.7, -0.5, 0.78], color: '#fff4e0', intensity: 1.55 },
      { kind: 'directional', direction: [-0.8, 0.3, 0.4], color: '#8ab4f8', intensity: 0.62 },
    ],
  },
  'inspection-flat': {
    background: '#1c2028',
    lights: [
      { kind: 'directional', direction: [0.3, -0.4, 0.9], color: '#ffffff', intensity: 1.1 },
      { kind: 'directional', direction: [-0.3, 0.4, 0.9], color: '#ffffff', intensity: 0.85 },
    ],
  },
});

export interface EngineeringPartEntry {
  readonly id: string;
  readonly mesh: FacadeMesh;
  readonly material: EngineeringMaterialId | Material;
  readonly showEdges: boolean;
  readonly instanceCount: number;
  readonly scalarOverlay?: {
    readonly values: Float32Array;
    readonly colormap: ScalarColormapId;
    readonly min: number;
    readonly max: number;
  };
}

export interface EngineeringSectionSpec {
  readonly axis: 'x' | 'y' | 'z';
  readonly offset: number;
  readonly flip?: boolean;
  readonly capColor?: string;
}

export interface EngineeringStageStats {
  readonly partCount: number;
  readonly totalInstances: number;
  readonly totalVertices: number;
  readonly totalTriangles: number;
  readonly estimatedGpuMB: number;
  readonly lightingPreset: StudioLightingPresetId;
  readonly sectionActive: boolean;
  readonly scalarOverlayParts: number;
}

export interface EngineeringTopologyPick {
  readonly partId: string | null;
  readonly faceId: number | null;
  readonly instanceIndex: number | null;
  readonly worldPoint: Vec3 | null;
}

function clamp01(t: number): number {
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

/** Maps a normalized scalar `t in [0, 1]` to linear RGB `[r, g, b]` in `[0, 1]`. */
export function sampleEngineeringColormap(t: number, colormap: ScalarColormapId = 'turbo'): [number, number, number] {
  const x = clamp01(t);
  if (colormap === 'coolwarm') {
    // Blue (#3b4cc0) -> neutral light (#ddd) -> crimson (#b40426)
    if (x < 0.5) {
      const u = x * 2;
      return [0.23 + u * 0.64, 0.30 + u * 0.57, 0.75 + u * 0.12];
    }
    const u = (x - 0.5) * 2;
    return [0.87 - u * 0.16, 0.87 - u * 0.85, 0.87 - u * 0.72];
  }
  if (colormap === 'viridis') {
    // Deep violet -> teal -> bright yellow-green
    const r = clamp01(0.267 + x * (0.005 + x * (1.28 - 0.56 * x)));
    const g = clamp01(0.004 + x * (1.15 - 0.25 * x));
    const b = clamp01(0.329 + x * (0.72 - 0.91 * x));
    return [r, g, b];
  }
  // Google Turbo (high-contrast engineering FEA/CFD spectrum: deep blue -> cyan -> green -> yellow -> orange -> crimson)
  const stops: readonly [number, number, number][] = [
    [0.19, 0.07, 0.23],
    [0.24, 0.32, 0.88],
    [0.10, 0.72, 0.85],
    [0.28, 0.92, 0.45],
    [0.92, 0.88, 0.14],
    [0.98, 0.45, 0.10],
    [0.78, 0.06, 0.10],
  ];
  const scaled = x * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  const a = stops[idx];
  const b = stops[idx + 1];
  return [
    a[0] + (b[0] - a[0]) * frac,
    a[1] + (b[1] - a[1]) * frac,
    a[2] + (b[2] - a[2]) * frac,
  ];
}

/** Converts per-vertex engineering scalar values (stress, temp, velocity, SPL) into an RGB Float32Array color buffer. */
export function buildScalarVertexColors(
  values: ArrayLike<number>,
  options: { colormap?: ScalarColormapId; min?: number; max?: number } = {},
): Float32Array {
  const n = values.length;
  let min = options.min ?? Infinity;
  let max = options.max ?? -Infinity;
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    for (let i = 0; i < n; i++) {
      const v = values[i];
      if (!Number.isFinite(v)) continue;
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    min = 0;
    max = 1;
  }
  const span = Math.abs(max - min) > 1e-12 ? max - min : 1;
  const cmap = options.colormap ?? 'turbo';
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const [r, g, b] = sampleEngineeringColormap((values[i] - min) / span, cmap);
    out[i * 3] = r;
    out[i * 3 + 1] = g;
    out[i * 3 + 2] = b;
  }
  return out;
}

function sectionToClipPlane(spec: EngineeringSectionSpec): ClipPlane {
  const sign = spec.flip ? -1 : 1;
  const normal: Vec3 =
    spec.axis === 'x' ? [sign, 0, 0] : spec.axis === 'y' ? [0, sign, 0] : [0, 0, sign];
  return {
    normal,
    offset: spec.offset * sign,
    cap: spec.capColor ?? '#f5b938',
  };
}

/**
 * High-level standalone Engineering WebGPU Stage for CAD, Robotics, and Digital-Twin applications.
 * Wraps `@barocss/gpu`'s immutable `Scene` and `Viewer` with calibrated materials, lighting rigs,
 * live section caps, scalar multiphysics colormaps, and exact topology picking.
 */
export class EngineeringStage {
  private readonly parts = new Map<string, EngineeringPartEntry>();
  private lightingPreset: StudioLightingPresetId = 'studio-3point';
  private viewName: ViewName = 'iso';
  private projection: Projection = 'perspective';
  private fovY = 40;
  private section: EngineeringSectionSpec | null = null;

  /** Registers or replaces a CAD/engineering part with calibrated PBR material and optional crisp edge overlay. */
  addPart(
    id: string,
    mesh: FacadeMesh,
    options: {
      material?: EngineeringMaterialId | Material;
      showEdges?: boolean;
      instanceCount?: number;
    } = {},
  ): this {
    this.parts.set(id, {
      id,
      mesh: { ...mesh, key: id },
      material: options.material ?? 'aluminum-6061',
      showEdges: options.showEdges ?? true,
      instanceCount: Math.max(1, Math.floor(options.instanceCount ?? 1)),
    });
    return this;
  }

  /** Removes a registered part by id. */
  removePart(id: string): boolean {
    return this.parts.delete(id);
  }

  /** Selects a calibrated studio or technical inspection lighting rig. */
  setLightingPreset(preset: StudioLightingPresetId): this {
    this.lightingPreset = preset;
    return this;
  }

  /** Configures a standard CAD orthographic or perspective camera view. */
  setView(view: ViewName, options: { projection?: Projection; fovY?: number } = {}): this {
    this.viewName = view;
    if (options.projection) this.projection = options.projection;
    if (options.fovY !== undefined) this.fovY = options.fovY;
    return this;
  }

  /** Activates or clears a live section cut plane with solid section cap color. */
  setSectionPlane(section: EngineeringSectionSpec | null): this {
    this.section = section ? { ...section } : null;
    return this;
  }

  /** Attaches a per-vertex FEA / CFD / EMI / Acoustic scalar heatmap overlay to a registered part. */
  setScalarOverlay(
    partId: string,
    values: ArrayLike<number>,
    options: { colormap?: ScalarColormapId; min?: number; max?: number } = {},
  ): this {
    const existing = this.parts.get(partId);
    if (!existing) throw new Error(`EngineeringStage: unknown part "${partId}".`);
    const arr = values instanceof Float32Array ? values : Float32Array.from(values);
    let min = options.min ?? Infinity;
    let max = options.max ?? -Infinity;
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      for (let i = 0; i < arr.length; i++) {
        if (arr[i] < min) min = arr[i];
        if (arr[i] > max) max = arr[i];
      }
    }
    this.parts.set(partId, {
      ...existing,
      scalarOverlay: {
        values: arr,
        colormap: options.colormap ?? 'turbo',
        min: Number.isFinite(min) ? min : 0,
        max: Number.isFinite(max) ? max : 1,
      },
    });
    return this;
  }

  /** Clears a scalar heatmap overlay from a part. */
  clearScalarOverlay(partId: string): this {
    const existing = this.parts.get(partId);
    if (existing && existing.scalarOverlay !== undefined) {
      const next = { ...existing };
      delete next.scalarOverlay;
      this.parts.set(partId, next);
    }
    return this;
  }

  /** Compiles the current stage into an immutable `@barocss/gpu/api` `Scene` ready for `show(viewer, scene)`. */
  toScene(): Scene {
    const rig = STUDIO_LIGHTING_PRESETS[this.lightingPreset];
    let s = scene().background(rig.background).camera(this.viewName, {
      projection: this.projection,
      fovY: this.fovY,
    });
    for (const light of rig.lights) s = s.light(light);
    for (const [id, mat] of Object.entries(ENGINEERING_MATERIALS)) {
      s = s.material(id, mat);
    }
    for (const entry of this.parts.values()) {
      const mat: Material | string = entry.scalarOverlay
        ? {
            ...(typeof entry.material === 'string'
              ? ENGINEERING_MATERIALS[entry.material]
              : entry.material),
            color: '#ffffff',
            metallic: 0.08,
            roughness: 0.45,
          }
        : entry.material;
      const meshWithColors: FacadeMesh = entry.scalarOverlay
        ? {
            ...entry.mesh,
            colors: buildScalarVertexColors(entry.scalarOverlay.values, {
              colormap: entry.scalarOverlay.colormap,
              min: entry.scalarOverlay.min,
              max: entry.scalarOverlay.max,
            }),
          }
        : entry.mesh;
      s = s.add(meshWithColors, mat, { lines: entry.showEdges ? LINE_MATERIAL : false });
    }
    return s;
  }

  /** Presents the stage into a live WebGPU/WebGL2 `Viewer`, applying any active section cut plane with solid cap fill. */
  mount(viewer: Viewer): Scene {
    const built = this.toScene();
    show(viewer, built);
    if (this.section) {
      if (Array.isArray(viewer.meshList)) {
        for (const m of viewer.meshList) {
          if (m && m.geometry?.topology !== 'lines') m.cap = true;
        }
      }
      viewer.clipPlane = sectionToClipPlane(this.section);
    } else {
      viewer.clipPlane = null;
    }
    return built;
  }

  /** Queries exact topology (part ID, CAD face ID, instance index, world XYZ) from a live `Viewer` pixel coordinate. */
  async pickTopologyAt(viewer: Viewer, x: number, y: number): Promise<EngineeringTopologyPick> {
    const hit = await viewer.pick(x, y);
    if (!hit) {
      return { partId: null, faceId: null, instanceIndex: null, worldPoint: null };
    }
    const maybeKey = (hit.mesh as { key?: string } | undefined)?.key ?? null;
    const maybeFace = (hit as { face?: number }).face;
    const maybeInst = (hit as { instance?: number }).instance;
    const maybePt = (hit as { point?: Vec3 }).point;
    return {
      partId: typeof maybeKey === 'string' ? maybeKey : null,
      faceId: typeof maybeFace === 'number' ? maybeFace : null,
      instanceIndex: typeof maybeInst === 'number' ? maybeInst : null,
      worldPoint: Array.isArray(maybePt) ? [maybePt[0], maybePt[1], maybePt[2]] : null,
    };
  }

  /** Returns live geometry, instance, and GPU memory footprint telemetry for budget dashboards. */
  getStats(): EngineeringStageStats {
    let totalInstances = 0;
    let totalVertices = 0;
    let totalTriangles = 0;
    let scalarOverlayParts = 0;
    let estimatedBytes = 0;

    for (const entry of this.parts.values()) {
      const verts = Math.floor(entry.mesh.positions.length / 3);
      const tris = entry.mesh.indices ? Math.floor(entry.mesh.indices.length / 3) : Math.floor(verts / 3);
      totalInstances += entry.instanceCount;
      totalVertices += verts * entry.instanceCount;
      totalTriangles += tris * entry.instanceCount;
      if (entry.scalarOverlay) scalarOverlayParts++;
      // Position(12B) + Normal(12B) + FaceId(4B) + Optional Color(12B) + Index(4B*3) + 64B/instance matrix
      estimatedBytes += verts * (entry.scalarOverlay ? 40 : 28) + tris * 12 + entry.instanceCount * 64;
    }

    return {
      partCount: this.parts.size,
      totalInstances,
      totalVertices,
      totalTriangles,
      estimatedGpuMB: Number((estimatedBytes / (1024 * 1024)).toFixed(3)),
      lightingPreset: this.lightingPreset,
      sectionActive: this.section !== null,
      scalarOverlayParts,
    };
  }
}

/** Factory helper creating a configured standalone `EngineeringStage`. */
export function createEngineeringStage(options: {
  lightingPreset?: StudioLightingPresetId;
  view?: ViewName;
  projection?: Projection;
} = {}): EngineeringStage {
  const stage = new EngineeringStage();
  if (options.lightingPreset) stage.setLightingPreset(options.lightingPreset);
  if (options.view || options.projection) {
    stage.setView(options.view ?? 'iso', { ...(options.projection ? { projection: options.projection } : {}) });
  }
  return stage;
}
