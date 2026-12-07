import { appearanceOf, type Appearance, type Hex, type RenderSettings } from '@barocss/cad-model/doc';
import type { Vec3 } from '@barocss/cad-model/engine';

function channelToHex(value: number): string {
  const clamped = Math.max(0, Math.min(255, Math.round(value * 255)));
  return clamped.toString(16).padStart(2, '0');
}

/** Converts a 0..1 sRGB Vec3 into a lowercase `#rrggbb` hex string. */
export function rgbVecToHex(rgb: readonly [number, number, number]): Hex {
  return `#${channelToHex(rgb[0])}${channelToHex(rgb[1])}${channelToHex(rgb[2])}` as Hex;
}

const MATERIAL_DEFAULT_PBR: Readonly<Record<string, Partial<Appearance>>> = {
  al6061: { metallic: 0.92, roughness: 0.34 },
  a380: { metallic: 0.9, roughness: 0.45, finish: { kind: 'cast', scale: 0.6, strength: 0.5 } },
  a356: { metallic: 0.9, roughness: 0.46, finish: { kind: 'cast', scale: 0.6, strength: 0.55 } },
  az91d: { metallic: 0.85, roughness: 0.48, finish: { kind: 'cast', scale: 0.6, strength: 0.45 } },
  zamak3: { metallic: 0.88, roughness: 0.38 },
  steel: { metallic: 0.95, roughness: 0.3 },
  ss304: { metallic: 0.98, roughness: 0.22 },
  ti64: { metallic: 0.92, roughness: 0.36 },
  brass: { metallic: 0.96, roughness: 0.28 },
  'grey-iron': { metallic: 0.8, roughness: 0.58, finish: { kind: 'sand-cast', scale: 1.2, strength: 0.65 } },
  abs: { metallic: 0, roughness: 0.45 },
  pla: { metallic: 0, roughness: 0.5 },
  pa12: { metallic: 0, roughness: 0.62 },
  pc: { metallic: 0, roughness: 0.24, clearcoat: 0.35 },
  pp: { metallic: 0, roughness: 0.52 },
  petg: { metallic: 0, roughness: 0.32, clearcoat: 0.2 },
  pom: { metallic: 0, roughness: 0.38 },
  resin: { metallic: 0, roughness: 0.28, clearcoat: 0.3 },
};

/** Realistic fallback PBR metallic/roughness/finish for an engineering material id, or null. */
export function defaultPbrForMaterial(materialId?: string | null): Partial<Appearance> | null {
  if (!materialId) return null;
  return MATERIAL_DEFAULT_PBR[materialId] ?? null;
}

/**
 * Resolves the Render appearance for a base-part body:
 * 1. Explicit Render override (`render.appearances[bodyKey]` or lineage-stable `render.appearances[bodyLookKey]`) wins.
 * 2. Otherwise combines engineering material PBR defaults (`doc.bodies[lookKey].material`)
 *    and the body's Design colour (`doc.bodies[lookKey].color`) on top of `defaultAppearance`.
 * 3. Falls back to `render.defaultAppearance`.
 */
export function resolveBaseBodyRenderAppearance(
  render: RenderSettings,
  bodyKey: string,
  designColor?: Vec3 | null,
  materialId?: string | null,
  bodyLookKey?: string | null,
): Appearance {
  const explicit = render.appearances[bodyKey] ?? (bodyLookKey ? render.appearances[bodyLookKey] : undefined);
  if (explicit) return explicit;
  const matPbr = defaultPbrForMaterial(materialId);
  if (designColor || matPbr) {
    return {
      ...render.defaultAppearance,
      ...(matPbr ?? {}),
      ...(designColor ? { color: rgbVecToHex(designColor) } : {}),
    };
  }
  return appearanceOf(render, bodyLookKey ?? bodyKey);
}

/**
 * Resolves the Render appearance for a body inside a placed assembly instance:
 * 1. Explicit per-body Render override (`render.appearances['inst:<id>:<bodyKey>']`) wins.
 * 2. Explicit whole-instance Render override (`render.appearances['inst:<id>']`).
 * 3. Placed part definition's own Render appearance (`inst.doc.render.appearances[bodyKey]`).
 * 4. Otherwise combines engineering material PBR defaults and the instance body's Design colour.
 * 5. Falls back to `render.defaultAppearance`.
 */
export function resolveInstanceBodyRenderAppearance(
  render: RenderSettings,
  instanceId: string,
  bodyKey: string | undefined,
  designColor?: Vec3 | null,
  instAppearance?: Appearance | null,
  materialId?: string | null,
): Appearance {
  if (bodyKey) {
    const perBody = render.appearances[`inst:${instanceId}:${bodyKey}`];
    if (perBody) return perBody;
  }
  const wholeInst = render.appearances[`inst:${instanceId}`];
  if (wholeInst) return wholeInst;
  if (instAppearance) return instAppearance;
  const matPbr = defaultPbrForMaterial(materialId);
  if (designColor || matPbr) {
    return {
      ...render.defaultAppearance,
      ...(matPbr ?? {}),
      ...(designColor ? { color: rgbVecToHex(designColor) } : {}),
    };
  }
  return appearanceOf(render, `inst:${instanceId}`);
}
