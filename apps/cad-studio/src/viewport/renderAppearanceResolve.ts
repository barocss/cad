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

/**
 * Resolves the Render appearance for a base-part body:
 * 1. Explicit Render override (`render.appearances[bodyKey]`) wins.
 * 2. Otherwise inherits the body's Design colour (`doc.bodies[lookKey].color`) on top of `defaultAppearance`.
 * 3. Falls back to `render.defaultAppearance`.
 */
export function resolveBaseBodyRenderAppearance(
  render: RenderSettings,
  bodyKey: string,
  designColor?: Vec3 | null,
): Appearance {
  const explicit = render.appearances[bodyKey];
  if (explicit) return explicit;
  if (designColor) {
    return { ...render.defaultAppearance, color: rgbVecToHex(designColor) };
  }
  return appearanceOf(render, bodyKey);
}

/**
 * Resolves the Render appearance for a body inside a placed assembly instance:
 * 1. Explicit per-body Render override (`render.appearances['inst:<id>:<bodyKey>']`) wins.
 * 2. Explicit whole-instance Render override (`render.appearances['inst:<id>']`).
 * 3. Otherwise inherits the instance body's Design colour (`inst.looks[bodyKey].color`) on top of `defaultAppearance`.
 * 4. Falls back to `render.defaultAppearance`.
 */
export function resolveInstanceBodyRenderAppearance(
  render: RenderSettings,
  instanceId: string,
  bodyKey: string | undefined,
  designColor?: Vec3 | null,
): Appearance {
  if (bodyKey) {
    const perBody = render.appearances[`inst:${instanceId}:${bodyKey}`];
    if (perBody) return perBody;
  }
  const wholeInst = render.appearances[`inst:${instanceId}`];
  if (wholeInst) return wholeInst;
  if (designColor) {
    return { ...render.defaultAppearance, color: rgbVecToHex(designColor) };
  }
  return appearanceOf(render, `inst:${instanceId}`);
}
