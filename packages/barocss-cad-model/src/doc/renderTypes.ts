// Pure document-level render, direct-geometry, and 3D skeleton constraint schema types.
import type { Vec3 } from './refTypes';

// --- Render settings ---
export type Hex = `#${string}`;
export const FINISH_KINDS = ['cast', 'sand-cast', 'machined', 'turned', 'brushed', 'knurled', 'blasted', 'carbon_weave', 'brushed_metal', 'cast_grain', 'leather_grain', 'bead_blasted', 'straight_knurl', 'wire_mesh', 'wood_grain'] as const;
export type FinishKind = typeof FINISH_KINDS[number];
export interface AppearanceFinish {
  kind: FinishKind;
  scale: number;
  strength: number;
  axis?: [number, number, number];
  brushDir?: 'u' | 'v';
  mapping?: 'radial' | 'triplanar' | 'axis';
}

export interface Appearance {
  color: Hex;
  metallic: number;
  roughness: number;
  opacity: number;
  shader?: string;
  twoSided?: boolean;
  texture?: { image: string; scale: number };
  cutout?: number;
  finish?: AppearanceFinish;
  clearcoat?: number;
  film?: number;
  transmission?: number;
  ior?: number;
}

export type RenderLight =
  | { kind: 'directional'; direction: [number, number, number]; color: Hex; intensity: number; castShadow: boolean }
  | { kind: 'point'; position: [number, number, number]; color: Hex; intensity: number; range: number; castShadow?: boolean; shadowRadius?: number }
  | { kind: 'spot'; position: [number, number, number]; direction: [number, number, number]; color: Hex; intensity: number; range: number; angle: number; penumbra: number; castShadow?: boolean; shadowRadius?: number };

export const STUDIO_KINDS = ['softbox', 'cyclorama'] as const;
export type StudioKind = typeof STUDIO_KINDS[number];

export interface RenderPost {
  grade: 'neutral' | 'warm' | 'cool';
  contrast: number;
  saturation: number;
  vignette: number;
  bloom?: number;
  depthOfField?: { focus: number; blur: number };
}

export interface RenderEnvironment {
  top: Hex;
  bottom: Hex;
  ambient: number;
  exposure: number;
  toneMapping: 'none' | 'aces' | 'agx';
  post?: RenderPost;
  occlusion: boolean;
  ground: boolean;
  grid: boolean;
  edges: boolean;
  map?: { image: string; intensity: number };
  studio?: { kind: StudioKind; intensity: number };
}

export interface RenderCamera {
  target: [number, number, number];
  distance: number;
  yaw: number;
  pitch: number;
  fovY: number;
  ortho: boolean;
}

export interface RenderKey {
  t: number;
  offset: [number, number, number];
}

export interface RenderAnimation {
  duration: number;
  tracks: Record<string, RenderKey[]>;
  turntable: boolean;
}

export interface RenderSettings {
  version: 1;
  appearances: Record<string, Appearance>;
  defaultAppearance: Appearance;
  lights: RenderLight[];
  environment: RenderEnvironment;
  camera: RenderCamera | null;
  materials: Record<string, string>;
  scene: string;
  sceneScale: number;
  animation: RenderAnimation;
}

// --- Direct geometry & trims ---
export interface TrimLoop {
  uv: [number, number][];
  keep: 'outside' | 'inside';
}

export interface DirectObject {
  id: string;
  name: string;
  source: string;
  geometry: string;
  hidden?: boolean;
  trims?: TrimLoop[];
}

export interface DirectGeometry {
  sources: Record<string, string>;
  objects: DirectObject[];
}

// --- 3D skeleton constraints ---
export type V3 = Vec3;
export type Axis3 = 'x' | 'y' | 'z';
export type Value3D = number | { parameter: string };

export type Constraint3D =
  | { kind: 'coincident'; a: number; b: number }
  | { kind: 'fixed'; point: number; at?: V3 }
  | { kind: 'length'; segment: number; value: number }
  | { kind: 'distance'; a: number; b: number; value: number }
  | { kind: 'angle'; a: number; b: number; degrees: number }
  | { kind: 'parallel'; a: number; b: number }
  | { kind: 'perpendicular'; a: number; b: number }
  | { kind: 'on-axis'; point: number; axis: Axis3 | { origin: V3; direction: V3 } }
  | { kind: 'on-plane'; point: number; plane: { origin: V3; normal: V3 } }
  | { kind: 'along'; segment: number; axis: Axis3 | V3 };

export type BoundConstraint3D =
  | Exclude<Constraint3D, { kind: 'length' | 'distance' | 'angle' }>
  | { kind: 'length'; segment: number; value: Value3D }
  | { kind: 'distance'; a: number; b: number; value: Value3D }
  | { kind: 'angle'; a: number; b: number; degrees: Value3D };
