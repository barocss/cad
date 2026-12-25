import { FLUID_SMOOTHING_RADIUS_M } from './constants.js';
import { NeighborGrid } from './neighbors.js';

const radius = FLUID_SMOOTHING_RADIUS_M;
const radiusSquared = radius ** 2;

export function densityKernel(distanceSquared: number): number {
  if (!(distanceSquared >= 0) || distanceSquared >= radiusSquared) return 0;
  const q = 1 - distanceSquared / radiusSquared;
  return q > 0 ? q * q * q : 0;
}

/** Spiky kernel radial gradient scale: grad W(r) = gradientScale(|r|^2) * r, non-vanishing as r -> 0. */
export function gradientScale(distanceSquared: number): number {
  if (!(distanceSquared >= 0) || distanceSquared >= radiusSquared) return 0;
  const distance = Math.sqrt(distanceSquared);
  const q = 1 - distance / radius;
  if (q <= 0) return 0;
  const effectiveDistance = Math.max(distance, 1e-12);
  return (-3 * q * q) / (radius * effectiveDistance);
}

export function densities(positions: Float64Array, grid: NeighborGrid,
  output: Float64Array): void {
  grid.rebuild(positions);
  for (let index = 0; index < output.length; index++) {
    let density = 0;
    grid.each(index, (_other, _x, _y, _z, distanceSquared) => {
      density += densityKernel(distanceSquared);
    });
    output[index] = density;
  }
}

export function initialRestDensity(positions: Float64Array): number {
  const count = Math.floor(positions.length / 3);
  if (count === 0) return 0;
  const result = new Float64Array(count);
  densities(positions, new NeighborGrid(), result);
  return result.reduce((sum, density) => sum + density, 0) / count;
}
