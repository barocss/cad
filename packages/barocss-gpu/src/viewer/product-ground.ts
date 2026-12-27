// Non-bounding studio ground shadow-catcher plane helper for `renderStyle: 'product'`.
import type { Box3 } from './bounds.js';
import type { GeometryInput } from './geometry.js';
import { ViewerError, type AddMeshOptions, type Material } from './scene.js';

export interface ProductGroundShadowOptions {
  /** Shadow tint (sRGB hex or RGB triplet; default cool studio slate `#1b2230`). */
  color?: string | [number, number, number];
  /** Shadow opacity at full occlusion (0–1; default `0.36`). */
  opacity?: number;
  /** Radius multiplier relative to the scene XY half-span / diagonal (default `2.6`). */
  radiusScale?: number;
  /** Vertical Z offset below `bounds.min[2]` to avoid Z-fighting coplanar soles (default `0.0015 * diag`). */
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
  if (!bounds || !bounds.min || !bounds.max || bounds.min.length < 3 || bounds.max.length < 3) {
    throw new ViewerError('MATERIAL_INVALID', 'productGroundShadow requires finite 3D bounds with min and max');
  }
  for (let k = 0; k < 3; k++) {
    const lo = bounds.min[k];
    const hi = bounds.max[k];
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
      throw new ViewerError('MATERIAL_INVALID', 'productGroundShadow bounds must be finite');
    }
    if (hi < lo) {
      throw new ViewerError('MATERIAL_INVALID', `productGroundShadow bounds are inverted on axis ${k}: max (${hi}) < min (${lo})`);
    }
  }
  const opacity = opts.opacity ?? 0.36;
  if (typeof opacity !== 'number' || !Number.isFinite(opacity) || opacity < 0 || opacity > 1) {
    throw new ViewerError('MATERIAL_INVALID', `productGroundShadow opacity must be finite in [0, 1], got ${String(opacity)}`);
  }
  const scale = opts.radiusScale ?? 2.6;
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) {
    throw new ViewerError('MATERIAL_INVALID', `productGroundShadow radiusScale must be finite and positive, got ${String(scale)}`);
  }
  const offsetFactor = opts.offsetFactor ?? 0.0015;
  if (typeof offsetFactor !== 'number' || !Number.isFinite(offsetFactor) || offsetFactor < 0) {
    throw new ViewerError('MATERIAL_INVALID', `productGroundShadow offsetFactor must be finite and non-negative, got ${String(offsetFactor)}`);
  }
  const cx = 0.5 * (bounds.min[0] + bounds.max[0]);
  const cy = 0.5 * (bounds.min[1] + bounds.max[1]);
  const dx = Math.max(1e-3, bounds.max[0] - bounds.min[0]);
  const dy = Math.max(1e-3, bounds.max[1] - bounds.min[1]);
  const dz = Math.max(1e-3, bounds.max[2] - bounds.min[2]);
  const diag = Math.hypot(dx, dy, dz);
  const radius = Math.max(dx, dy, diag * 0.65) * scale;
  const offset = offsetFactor * diag;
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
    opacity,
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
