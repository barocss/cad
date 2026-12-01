// How a part is rendered (the Render workspace), kept in the document beside the model: an appearance
// per body, lights, the environment and a saved camera. Colours are sRGB hex; directions point the way
// light travels (world, Z up).
import { isVec3 } from '../util/guards';
import { refusal } from './refusal';

import {
  FINISH_KINDS, STUDIO_KINDS,
  type Appearance, type AppearanceFinish, type FinishKind, type Hex, type RenderAnimation,
  type RenderKey, type RenderLight, type RenderPost,
  type RenderSettings, type StudioKind,
} from '../doc/renderTypes';
export {
  FINISH_KINDS, STUDIO_KINDS,
  type Appearance, type AppearanceFinish, type FinishKind, type Hex, type RenderAnimation,
  type RenderCamera, type RenderEnvironment, type RenderKey, type RenderLight, type RenderPost,
  type RenderSettings, type StudioKind,
} from '../doc/renderTypes';

/** Each animated body's offset at a time. */
export function offsetsAt(a: RenderAnimation, t: number): Map<string, [number, number, number]> {
  const out = new Map<string, [number, number, number]>();
  for (const [key, keys] of Object.entries(a.tracks)) {
    if (!keys.length) continue;
    if (t <= keys[0].t) { out.set(key, keys[0].offset); continue; }
    const last = keys[keys.length - 1];
    if (t >= last.t) { out.set(key, last.offset); continue; }
    const i = keys.findIndex(k => k.t > t), a0 = keys[i - 1], a1 = keys[i], k = (t - a0.t) / (a1.t - a0.t || 1);
    out.set(key, [0, 1, 2].map(j => a0.offset[j] + (a1.offset[j] - a0.offset[j]) * k) as [number, number, number]);
  }
  return out;
}
/** A track with a key set at a time (replacing a key at the same time). */
export function withKey(keys: readonly RenderKey[], key: RenderKey): RenderKey[] {
  return [...keys.filter(k => Math.abs(k.t - key.t) > 1e-6), key].sort((a, b) => a.t - b.t);
}

/** A material to start from: a mix of two colours by a uniform. */
export const MATERIAL_TEMPLATE = '@shader #paint {\n  @uniform amount: float(0, 1, .35);\n  @fragment { color: mix(#d0643c, #3c78b4, amount); }\n}\n';
/** Props to start from: a plinth under the part (Y up: its Z turns to −Y in the part's world). */
export const SCENE_TEMPLATE = '@scene props {\n  version: 0;\n  box #plinth;\n}\n#plinth { size: 9 .4 6; translate: 3.2 -.25 -1.6; color: #6d727a; }\n';

/** Appearance presets: the look of common materials. */
// (O75: the ids say they are looks — `look-steel`, not `steel` — so none is ever read as a material id, which a
// look never sets: only a body's material does.)
export const APPEARANCES: readonly { id: string; label: string; appearance: Appearance }[] = [
  { id: 'look-aluminium', label: 'Aluminium', appearance: { color: '#c9ccd1', metallic: 1, roughness: 0.35, opacity: 1 } },
  { id: 'look-steel', label: 'Steel', appearance: { color: '#a7abb1', metallic: 1, roughness: 0.25, opacity: 1 } },
  { id: 'look-brass', label: 'Brass', appearance: { color: '#d6b25a', metallic: 1, roughness: 0.3, opacity: 1 } },
  { id: 'look-copper', label: 'Copper', appearance: { color: '#d48a63', metallic: 1, roughness: 0.3, opacity: 1 } },
  { id: 'look-plastic-white', label: 'White plastic', appearance: { color: '#eceae6', metallic: 0, roughness: 0.45, opacity: 1 } },
  { id: 'look-plastic-black', label: 'Black plastic', appearance: { color: '#26272a', metallic: 0, roughness: 0.5, opacity: 1 } },
  { id: 'look-rubber', label: 'Rubber', appearance: { color: '#3a3b3d', metallic: 0, roughness: 0.9, opacity: 1 } },
  { id: 'look-glass', label: 'Glass', appearance: { color: '#cfe6ee', metallic: 0, roughness: 0.05, opacity: 0.35 } },
  { id: 'look-clay', label: 'Clay', appearance: { color: '#bfc2c8', metallic: 0, roughness: 0.7, opacity: 1 } },
  // (G15a: the finishes — cast and machined metals, a lacquered paint, chrome, an oiled steel.)
  { id: 'look-cast-aluminium', label: 'Cast aluminium', appearance: { color: '#b9bcc1', metallic: 1, roughness: 0.45, opacity: 1, finish: { kind: 'cast', scale: 0.6, strength: 0.7 } } },
  { id: 'look-sand-cast-iron', label: 'Sand-cast iron', appearance: { color: '#6e6f71', metallic: 0.8, roughness: 0.6, opacity: 1, finish: { kind: 'sand-cast', scale: 1.2, strength: 0.8 } } },
  { id: 'look-machined-steel', label: 'Machined steel', appearance: { color: '#b4b8be', metallic: 1, roughness: 0.28, opacity: 1, finish: { kind: 'machined', scale: 0.4, strength: 0.6, axis: [1, 0, 0] } } },
  { id: 'look-turned-steel', label: 'Turned steel', appearance: { color: '#b4b8be', metallic: 1, roughness: 0.25, opacity: 1, finish: { kind: 'turned', scale: 0.3, strength: 0.6, axis: [0, 0, 1] } } },
  { id: 'look-brushed-aluminium', label: 'Brushed aluminium', appearance: { color: '#cfd2d7', metallic: 1, roughness: 0.3, opacity: 1, finish: { kind: 'brushed', scale: 0.15, strength: 0.7, axis: [1, 0, 0] } } },
  { id: 'look-knurled-steel', label: 'Knurled steel', appearance: { color: '#a8abb0', metallic: 1, roughness: 0.35, opacity: 1, finish: { kind: 'knurled', scale: 1.2, strength: 0.8, axis: [0, 0, 1] } } },
  { id: 'look-blasted-aluminium', label: 'Bead-blasted aluminium', appearance: { color: '#c3c6ca', metallic: 1, roughness: 0.42, opacity: 1, finish: { kind: 'blasted', scale: 0.2, strength: 0.7 } } },
  { id: 'look-painted-red', label: 'Painted (red, lacquered)', appearance: { color: '#a8161a', metallic: 0, roughness: 0.5, opacity: 1, clearcoat: 1 } },
  { id: 'look-chrome', label: 'Chrome', appearance: { color: '#e6e8ea', metallic: 1, roughness: 0.04, opacity: 1 } },
  { id: 'look-oiled-steel', label: 'Oiled steel', appearance: { color: '#8f9398', metallic: 1, roughness: 0.3, opacity: 1, film: 0.7, finish: { kind: 'machined', scale: 0.4, strength: 0.4, axis: [1, 0, 0] } } },
];

export const defaultRender = (): RenderSettings => ({
  version: 1,
  appearances: {},
  defaultAppearance: { color: '#bfc2c8', metallic: 0, roughness: 0.6, opacity: 1 },
  lights: [
    { kind: 'directional', direction: [-0.45, 0.35, -1], color: '#ffffff', intensity: 1.15, castShadow: true },
    { kind: 'directional', direction: [0.7, -0.5, -0.35], color: '#dfe8ff', intensity: 0.4, castShadow: false },
  ],
  environment: { top: '#3a3f47', bottom: '#15171a', ambient: 0.6, exposure: 1, toneMapping: 'aces', occlusion: true, ground: true, grid: false, edges: false },
  camera: null,
  materials: {},
  scene: '',
  sceneScale: 10,
  animation: { duration: 4, tracks: {}, turntable: false },
});

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const num = (v: unknown, lo: number, hi: number, fallback: number) => typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
const hex = (v: unknown, fallback: Hex): Hex => typeof v === 'string' && HEX.test(v) ? v as Hex : fallback;
const vec = (v: unknown, fallback: [number, number, number]): [number, number, number] =>
  isVec3(v) ? [v[0], v[1], v[2]] : fallback;
const obj = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};

/** Read each optional shadow field once, preserving false, zero and the authored JS number. */
function shadowFields(light: Record<string, unknown>): { castShadow?: boolean; shadowRadius?: number } {
  const castShadow = light.castShadow, shadowRadius = light.shadowRadius;
  if (castShadow !== undefined && typeof castShadow !== 'boolean') throw refusal('VALUE', 'point and spot castShadow must be a boolean');
  if (shadowRadius !== undefined && (typeof shadowRadius !== 'number' || !Number.isFinite(shadowRadius) || shadowRadius < 0)) throw refusal('VALUE', 'point and spot shadowRadius must be a finite nonnegative number of mm');
  return { ...(castShadow !== undefined ? { castShadow } : {}), ...(shadowRadius !== undefined ? { shadowRadius } : {}) };
}

/** Validate only new shadow fields and caster counts, without changing lights.
 * Disabled fields keep JSON-safe JS values; eligible active radii must also survive GPU f32.
 * This does not validate the GPU's general position, direction or range inputs. */
export function validateRenderShadowLights(lights: readonly unknown[]): void {
  let points = 0, spots = 0, pointCasters = 0;
  for (const value of lights) {
    const light = obj(value), kind = light.kind;
    if (kind !== 'point' && kind !== 'spot') continue;
    const shadow = shadowFields(light), inBudget = kind === 'point' ? ++points <= 8 : ++spots <= 4;
    if (!inBudget || shadow.castShadow !== true) continue;
    if (shadow.shadowRadius !== undefined) {
      const radius = Math.fround(shadow.shadowRadius);
      if (!Number.isFinite(radius) || (shadow.shadowRadius > 0 && radius === 0)) throw refusal('VALUE', 'active point and spot shadowRadius must remain finite and nonzero when positive in GPU f32');
    }
    if (kind === 'point' && ++pointCasters > 1) throw refusal('VALUE', 'at most one of the first eight point lights may cast shadows');
  }
}

export function readAppearance(v: unknown, fallback: Appearance): Appearance {
  const o = obj(v);
  return { color: hex(o.color, fallback.color), metallic: num(o.metallic, 0, 1, fallback.metallic), roughness: num(o.roughness, 0, 1, fallback.roughness), opacity: num(o.opacity, 0.05, 1, fallback.opacity),
    ...(typeof o.shader === 'string' && o.shader ? { shader: o.shader } : {}), ...(o.twoSided === true ? { twoSided: true } : {}),
    ...(typeof o.cutout === 'number' && o.cutout > 0 ? { cutout: num(o.cutout, 0, 1, 0) } : {}),
    ...(typeof obj(o.texture).image === 'string' && /^data:image\//.test(obj(o.texture).image as string) ? { texture: { image: obj(o.texture).image as string, scale: num(obj(o.texture).scale, 0.1, 10000, 20) } } : {}),
    ...(FINISH_KINDS.includes(obj(o.finish).kind as FinishKind) ? { finish: readFinish(obj(o.finish)) } : {}),
    ...(typeof o.clearcoat === 'number' && o.clearcoat > 0 ? { clearcoat: num(o.clearcoat, 0, 1, 0) } : {}),
    ...(typeof o.film === 'number' && o.film > 0 ? { film: num(o.film, 0, 1, 0) } : {}) };
}
function readFinish(f: Record<string, unknown>): AppearanceFinish {
  const axis = isVec3(f.axis) && Math.hypot(f.axis[0], f.axis[1], f.axis[2]) > 1e-9 ? { axis: [f.axis[0], f.axis[1], f.axis[2]] as [number, number, number] } : {};
  return { kind: f.kind as FinishKind, scale: num(f.scale, 0.01, 100, 0.5), strength: num(f.strength, 0, 1, 0.5), ...axis };
}

function readPost(v: unknown): RenderPost {
  const o = obj(v), dof = obj(o.depthOfField);
  const depthOfField = typeof dof.focus === 'number' && Number.isFinite(dof.focus) && dof.focus > 0 && typeof dof.blur === 'number' && Number.isFinite(dof.blur)
    ? { focus: dof.focus, blur: num(dof.blur, 0, 24, 0) } : undefined;
  return { grade: o.grade === 'warm' || o.grade === 'cool' ? o.grade : 'neutral', contrast: num(o.contrast, 0.5, 1.5, 1), saturation: num(o.saturation, 0, 2, 1), vignette: num(o.vignette, 0, 1, 0),
    ...(typeof o.bloom === 'number' && o.bloom > 0 ? { bloom: num(o.bloom, 0, 1, 0) } : {}),
    ...(depthOfField ? { depthOfField } : {}) };
}

/** Render settings from a saved document: legacy defaults/clamps, with explicit shadow-field refusals. */
export function readRender(v: unknown): RenderSettings {
  const d = defaultRender(), o = obj(v);
  if (!v) return d;
  const env = obj(o.environment), cam = o.camera ? obj(o.camera) : null;
  const lights = Array.isArray(o.lights) ? o.lights.slice(0, 12).flatMap((l): RenderLight[] => {
    const x = obj(l), color = hex(x.color, '#ffffff'), intensity = num(x.intensity, 0, 100, 1);
    if (x.kind === 'directional') return [{ kind: 'directional', direction: vec(x.direction, [0, 0, -1]), color, intensity, castShadow: x.castShadow === true }];
    if (x.kind === 'point') return [{ kind: 'point', position: vec(x.position, [0, 0, 100]), color, intensity, range: num(x.range, 0, 1e6, 0), ...shadowFields(x) }];
    if (x.kind === 'spot') return [{ kind: 'spot', position: vec(x.position, [0, 0, 100]), direction: vec(x.direction, [0, 0, -1]), color, intensity, range: num(x.range, 0, 1e6, 0), angle: num(x.angle, 1, 89, 30), penumbra: num(x.penumbra, 0, 1, 0.2), ...shadowFields(x) }];
    return [];
  }) : d.lights;
  validateRenderShadowLights(lights);
  const def = readAppearance(o.defaultAppearance, d.defaultAppearance);
  const appearances: Record<string, Appearance> = {};
  for (const [k, a] of Object.entries(obj(o.appearances))) appearances[k] = readAppearance(a, def);
  return {
    version: 1, appearances, defaultAppearance: def, lights,
    environment: {
      top: hex(env.top, d.environment.top), bottom: hex(env.bottom, d.environment.bottom),
      ambient: num(env.ambient, 0, 4, d.environment.ambient), exposure: num(env.exposure, 0.05, 8, d.environment.exposure),
      toneMapping: env.toneMapping === 'none' || env.toneMapping === 'agx' ? env.toneMapping : 'aces',
      ...(env.post && typeof env.post === 'object' ? { post: readPost(env.post) } : {}),
      occlusion: env.occlusion !== false, ground: env.ground !== false, grid: env.grid === true, edges: env.edges === true,
      ...(typeof obj(env.map).image === 'string' && /^data:image\//.test(obj(env.map).image as string) ? { map: { image: obj(env.map).image as string, intensity: num(obj(env.map).intensity, 0, 8, 1) } } : {}),
      ...(STUDIO_KINDS.includes(obj(env.studio).kind as StudioKind) ? { studio: { kind: obj(env.studio).kind as StudioKind, intensity: num(obj(env.studio).intensity, 0, 8, 1) } } : {}),
    },
    materials: Object.fromEntries(Object.entries(obj(o.materials)).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].length <= 65536).slice(0, 32)),
    scene: typeof o.scene === 'string' && o.scene.length <= 65536 ? o.scene : '',
    sceneScale: num(o.sceneScale, 1e-3, 1e4, 10),
    animation: (() => {
      const a = obj(o.animation), duration = num(a.duration, 0.1, 600, 4), tracks: Record<string, RenderKey[]> = {};
      for (const [k, keys] of Object.entries(obj(a.tracks))) {
        if (!Array.isArray(keys)) continue;
        tracks[k] = keys.slice(0, 256).map(x => obj(x)).filter(x => typeof x.t === 'number' && Number.isFinite(x.t))
          .map(x => ({ t: num(x.t, 0, duration, 0), offset: vec(x.offset, [0, 0, 0]) })).sort((p, q) => p.t - q.t);
      }
      return { duration, tracks, turntable: a.turntable === true };
    })(),
    camera: cam ? { target: vec(cam.target, [0, 0, 0]), distance: num(cam.distance, 1e-3, 1e6, 160), yaw: num(cam.yaw, -1e3, 1e3, 0), pitch: num(cam.pitch, -1.57, 1.57, 0.4), fovY: num(cam.fovY, 0.05, 2.5, 0.56), ortho: cam.ortho === true } : null,
  };
}

/** A body's appearance. */
export const appearanceOf = (r: RenderSettings, key: string): Appearance => r.appearances[key] ?? r.defaultAppearance;

/** Light travelling from an azimuth (degrees about Z from +X) and elevation (degrees above the XY plane). */
export function directionFrom(azimuth: number, elevation: number): [number, number, number] {
  const a = (azimuth * Math.PI) / 180, e = (elevation * Math.PI) / 180;
  return [-Math.cos(e) * Math.cos(a), -Math.cos(e) * Math.sin(a), -Math.sin(e)];
}
/** The azimuth and elevation a light comes from. */
export function anglesOf(d: readonly [number, number, number]): [number, number] {
  const l = Math.hypot(d[0], d[1], d[2]) || 1;
  return [Math.round((Math.atan2(-d[1], -d[0]) * 180) / Math.PI), Math.round((Math.asin(Math.max(-1, Math.min(1, -d[2] / l))) * 180) / Math.PI)];
}

/**
 * Box-projected texture coordinates of a mesh: each vertex mapped on the plane across its normal's
 * largest component (X: Y and Z, Y: X and Z, Z: X and Y), one repeat every `scale` mm.
 */
export function tiledUVs(positions: ArrayLike<number>, normals: ArrayLike<number>, scale: number): Float32Array {
  const n = positions.length / 3, out = new Float32Array(n * 2), s = 1 / Math.max(1e-6, scale);
  for (let v = 0; v < n; v++) {
    const ax = Math.abs(normals[3 * v]), ay = Math.abs(normals[3 * v + 1]), az = Math.abs(normals[3 * v + 2]);
    const [a, b] = ax >= ay && ax >= az ? [1, 2] : ay >= az ? [0, 2] : [0, 1];
    out[2 * v] = positions[3 * v + a] * s; out[2 * v + 1] = positions[3 * v + b] * s;
  }
  return out;
}
