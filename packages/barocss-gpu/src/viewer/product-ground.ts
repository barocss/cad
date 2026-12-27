// Non-bounding studio ground shadow-catcher plane helper for `renderStyle: 'product'`.
import type { Box3 } from './bounds.js';
import type { GeometryInput } from './geometry.js';
import type { AddMeshOptions, Material } from './scene.js';

export interface ProductGroundShadowOptions {
  /** Shadow tint (sRGB hex or RGB triplet; default cool studio slate `#1b2230`). */
  color?: string | [number, number, number];
  /** Shadow opacity at full occlusion (0–1; default `0.36`). */
  opacity?: number;
  /** Radius multiplier relative to the scene XY half-span / diagonal (default `2.6`). */
  radiusScale?: number;
  /** Vertical Z offset below `bounds.min[2]` to avoid Z-fighting coplanar soles (default `0.002 * diag`). */
  offsetFactor?: number;
}

export interface ProductGroundShadowSpec {
  geometry: GeometryInput;
  options: AddMeshOptions;
  z: number;
  radius: number;
}

/**
 * Builds a circular-fade-ready shadow-catcher quad centered under `bounds` at `z = bounds.min[2]`.
 * Marked `bounded: false`, `castShadow: false`, and `pickable: false` so camera fitting, shadow map
 * frustums, and hit-testing remain locked strictly to the CAD model.
 */
export function productGroundShadow(bounds: Box3, opts: ProductGroundShadowOptions = {}): ProductGroundShadowSpec {
  const cx = 0.5 * (bounds.min[0] + bounds.max[0]);
  const cy = 0.5 * (bounds.min[1] + bounds.max[1]);
  const dx = Math.max(1e-3, bounds.max[0] - bounds.min[0]);
  const dy = Math.max(1e-3, bounds.max[1] - bounds.min[1]);
  const dz = Math.max(1e-3, bounds.max[2] - bounds.min[2]);
  const diag = Math.hypot(dx, dy, dz);
  const scale = opts.radiusScale ?? 2.6;
  const radius = Math.max(dx, dy, diag * 0.65) * scale;
  const offset = (opts.offsetFactor ?? 0.0015) * diag;
  const z = bounds.min[2] - offset;

  const geometry: GeometryInput = {
    positions: new Float64Array([
      cx - radius, cy - radius, z,
      cx + radius, cy - radius, z,
      cx + radius, cy + radius, z,
      cx - radius, cy + radius, z,
    ]),
    normals: new Float32Array([
      0, 0, 1,
      0, 0, 1,
      0, 0, 1,
      0, 0, 1,
    ]),
    uvs: new Float32Array([
      0, 0,
      1, 0,
      1, 1,
      0, 1,
    ]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  };

  const material: Material = {
    color: opts.color ?? '#1b2230',
    opacity: opts.opacity ?? 0.36,
    shadowOnly: true,
    doubleSided: false,
  };

  return {
    geometry,
    z,
    radius,
    options: {
      name: '__product_ground_shadow__',
      material,
      bounded: false,
      castShadow: false,
      receiveShadow: true,
      pickable: false,
      clipped: false,
    },
  };
}
