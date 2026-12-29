import { boxRadius, type Box3 } from './bounds.js';
import type { Camera } from './camera.js';
import type { LabelInput } from './glyphs.js';
import { directionalLights, parseColor, type ContactFrame, type Environment, type Light } from './lights.js';
import { invert, normalize, srgbToLinear, type Vec3 } from './math.js';
import type { TextLabel } from './viewer-types.js';

/** A box cut by the clip planes that are axis-aligned (each of `planes`, else the one); the others leave it. A cut-out leaves it (G20). */
export function clipBox(b: Box3 | null, c: { normal: ArrayLike<number>; offset: number; planes?: readonly { normal: ArrayLike<number>; offset: number }[]; cutout?: boolean }): Box3 | null {
  if (!b) return b;
  const min = [b.min[0], b.min[1], b.min[2]], max = [b.max[0], b.max[1], b.max[2]], list = c.planes ?? [c];
  // (A cut-out, G20: the box itself — a corner taken off leaves its extent — or none when the removed corner holds all of
  // it: every corner of the box on every plane's cut-away side, R convex.)
  if (c.cutout) {
    for (let i = 0; i < 8; i++) {
      const x = i & 1 ? max[0] : min[0], y = i & 2 ? max[1] : min[1], z = i & 4 ? max[2] : min[2];
      if (list.some(p => p.normal[0] * x + p.normal[1] * y + p.normal[2] * z >= p.offset)) return b;
    }
    return null;
  }
  let cut = false;
  for (let i = 0; i < list.length; i++) {
    const n = list[i].normal, k = Math.abs(n[0]) === 1 ? 0 : Math.abs(n[1]) === 1 ? 1 : Math.abs(n[2]) === 1 ? 2 : -1;
    if (k < 0) continue;
    cut = true;
    if (n[k] > 0) min[k] = Math.max(min[k], list[i].offset); else max[k] = Math.min(max[k], -list[i].offset);
    if (min[k] > max[k]) return null;
  }
  // (No axis plane: the box itself.)
  return cut ? { min: min as unknown as Vec3, max: max as unknown as Vec3 } : b;
}

/** A label's colour (sRGB, 0–1, three or four numbers) as linear RGBA8 in one word (G15). */
export function packLabelColor(c: readonly number[] | undefined, alpha: number): number {
  const r = c ?? [1, 1, 1], a = Math.max(0, Math.min(1, (c && c.length > 3 ? c[3] : 1) * alpha));
  const byte = (v: number) => Math.max(0, Math.min(255, Math.round(srgbToLinear(v) * 255)));
  return (byte(r[0]) | (byte(r[1]) << 8) | (byte(r[2]) << 16) | (Math.round(a * 255) << 24)) >>> 0;
}

/** A label of the public API (colours as Color) as the layout reads it (sRGB numbers). */
export function labelInput(l: TextLabel): LabelInput {
  const bg = l.background;
  return {
    text: l.text, at: l.at, size: l.size, align: l.align, offset: l.offset, plane: l.plane ?? null,
    color: l.color === undefined ? undefined : [...parseColor(l.color)],
    background: bg ? { color: [...parseColor(bg.color)], opacity: bg.opacity, padding: bg.padding, radius: bg.radius, border: bg.border ? [...parseColor(bg.border)] : null } : null,
  };
}

/** Whether a box wholly in front of the eye lands on screen (device pixels, w × h) clear of a rectangle (x0, y0, x1, y1). */
export function boxMissesRect(m: ArrayLike<number>, b: Box3, r: readonly number[], w: number, h: number): boolean {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < 8; i++) {
    const x = i & 1 ? b.max[0] : b.min[0], y = i & 2 ? b.max[1] : b.min[1], z = i & 4 ? b.max[2] : b.min[2];
    const cw = m[3] * x + m[7] * y + m[11] * z + m[15]; if (!(cw > 1e-9)) return false;
    const sx = ((m[0] * x + m[4] * y + m[8] * z + m[12]) / cw * 0.5 + 0.5) * w, sy = (0.5 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / cw * 0.5) * h;
    if (sx < x0) x0 = sx; if (sx > x1) x1 = sx; if (sy < y0) y0 = sy; if (sy > y1) y1 = sy;
  }
  return x1 < r[0] || x0 > r[2] || y1 < r[1] || y0 > r[3];
}

/** Whether a box wholly in front of the eye lands on screen farther than `reach` pixels from a point (CSS): nothing in it can be nearer. */
export function screenBoxMisses(M: ArrayLike<number>, bx: Box3, x: number, y: number, cw: number, ch: number, reach: number): boolean {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let c = 0; c < 8; c++) {
    const px = c & 1 ? bx.max[0] : bx.min[0], py = c & 2 ? bx.max[1] : bx.min[1], pz = c & 4 ? bx.max[2] : bx.min[2];
    const w = M[3] * px + M[7] * py + M[11] * pz + M[15]; if (w < 1e-6) return false;
    const sxp = ((M[0] * px + M[4] * py + M[8] * pz + M[12]) / w * 0.5 + 0.5) * cw, syp = (0.5 - (M[1] * px + M[5] * py + M[9] * pz + M[13]) / w * 0.5) * ch;
    x0 = Math.min(x0, sxp); x1 = Math.max(x1, sxp); y0 = Math.min(y0, syp); y1 = Math.max(y1, syp);
  }
  return x < x0 - reach || x > x1 + reach || y < y0 - reach || y > y1 + reach;
}

/** G15b: the contact shadows' ray toward the shadow-casting light, in view space (none without one or when off). */
export function computeContactFrame(environment: Environment, lights: readonly Light[], camera: Camera, scene: Box3 | null, aspect: number): ContactFrame | null {
  const c = environment.contactShadows, light = c ? directionalLights(lights).find(l => l.castShadow) : undefined;
  if (!c || !scene || !light) return null;
  const v = camera.view(), l = normalize(light.direction), to: Vec3 = [-l[0], -l[1], -l[2]];
  const dir = normalize([v[0] * to[0] + v[4] * to[1] + v[8] * to[2], v[1] * to[0] + v[5] * to[1] + v[9] * to[2], v[2] * to[0] + v[6] * to[1] + v[10] * to[2]]);
  // (A blocker is taken to be twice the ray's length thick: a solid seen from above shows only its top in the depth
  // buffer, so a point beside its wall finds that top well above the ray.)
  const length = c.length ?? boxRadius(scene) / 40;
  const projection = camera.projectionMatrix(aspect);
  return { projection, inverseProjection: invert(projection), direction: dir, length, strength: c.strength ?? 0.6, thickness: length * 2 };
}

export function computeOcclusionFrame(environment: Environment, camera: Camera, scene: Box3 | null, aspect: number, height: number) {
  const ao = environment.ambientOcclusion;
  const hasBevel = typeof environment.edgeBevelMm === 'number' && Number.isFinite(environment.edgeBevelMm) && environment.edgeBevelMm > 0;
  if ((!ao && !hasBevel) || !scene) return null;
  const proj = camera.projectionMatrix(aspect);
  return { inverseProjection: invert(proj), radius: (ao ? ao.radius : undefined) ?? boxRadius(scene) / 12, pixelsPerUnit: proj[5] * height / 2, perspective: camera.projection === 'perspective' };
}

export const NO_LIGHTS: readonly Light[] = [];
export const SHADOW_VIEWPORT: readonly number[] = [1, 1, 1];
export const ascending = (a: number, b: number): number => a - b;
export const MAX_HIDDEN_SEGMENTS = 16;
