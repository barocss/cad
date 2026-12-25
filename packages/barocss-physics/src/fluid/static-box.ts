import { FLUID_PARTICLE_RADIUS_M } from './constants.js';

export interface FluidStaticBox {
  low: [number, number, number];
  high: [number, number, number];
}

export function inflatedBoxBounds(centerM: readonly [number, number, number],
  halfExtentsM: readonly [number, number, number]): FluidStaticBox {
  return { low: centerM.map((value, axis) =>
    value - halfExtentsM[axis] - FLUID_PARTICLE_RADIUS_M) as [number, number, number],
  high: centerM.map((value, axis) =>
    value + halfExtentsM[axis] + FLUID_PARTICLE_RADIUS_M) as [number, number, number] };
}

export function confineStaticBox(positions: Float64Array, velocities: Float64Array,
  index: number, box: FluidStaticBox, previousPositions?: Float64Array): number {
  const offset = index * 3;
  const { low, high } = box;
  const endInside =
    positions[offset] > low[0] && positions[offset] < high[0] &&
    positions[offset + 1] > low[1] && positions[offset + 1] < high[1] &&
    positions[offset + 2] > low[2] && positions[offset + 2] < high[2];

  // Swept ray-AABB entry along segment previousPositions -> positions prevents converting
  // a deep vertical step into a sideways teleport onto a closer side wall.
  if (previousPositions && offset + 2 < previousPositions.length) {
    const p0x = previousPositions[offset];
    const p0y = previousPositions[offset + 1];
    const p0z = previousPositions[offset + 2];
    const startStrictlyInside =
      p0x > low[0] + 1e-12 && p0x < high[0] - 1e-12 &&
      p0y > low[1] + 1e-12 && p0y < high[1] - 1e-12 &&
      p0z > low[2] + 1e-12 && p0z < high[2] - 1e-12;

    if (!startStrictlyInside) {
      const p0 = [p0x, p0y, p0z];
      const dp = [
        positions[offset] - p0x,
        positions[offset + 1] - p0y,
        positions[offset + 2] - p0z,
      ];
      let tEnter = -Infinity;
      let tExit = Infinity;
      let hitAxis = -1;
      let hitFace = 0;
      let intersects = true;

      for (let axis = 0; axis < 3; axis++) {
        const d = dp[axis];
        if (Math.abs(d) <= 1e-15) {
          if (p0[axis] <= low[axis] || p0[axis] >= high[axis]) {
            intersects = false;
            break;
          }
          continue;
        }
        const t1 = (low[axis] - p0[axis]) / d;
        const t2 = (high[axis] - p0[axis]) / d;
        const near = t1 < t2 ? t1 : t2;
        const far = t1 < t2 ? t2 : t1;
        const face = t1 < t2 ? low[axis] : high[axis];
        if (near > tEnter) {
          tEnter = near;
          hitAxis = axis;
          hitFace = face;
        }
        if (far < tExit) tExit = far;
        if (tEnter > tExit) {
          intersects = false;
          break;
        }
      }

      if (intersects && hitAxis >= 0 && tEnter <= 1 && tExit >= 0 && tEnter >= -1e-12) {
        positions[offset + hitAxis] = hitFace;
        velocities[offset + hitAxis] = 0;
        return 1;
      }
    }
  }

  if (!endInside) return 0;

  let selectedAxis = 0;
  let selectedFace = low[0];
  let smallestDistance = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    for (const face of [low[axis], high[axis]]) {
      const distance = Math.abs(positions[offset + axis] - face);
      if (distance < smallestDistance) {
        smallestDistance = distance;
        selectedAxis = axis;
        selectedFace = face;
      }
    }
  }
  positions[offset + selectedAxis] = selectedFace;
  velocities[offset + selectedAxis] = 0;
  return 1;
}

export function stopIntoStaticBox(positions: Float64Array, velocities: Float64Array,
  index: number, box: FluidStaticBox): void {
  const offset = index * 3;
  const { low, high } = box;
  for (let axis = 0; axis < 3; axis++) {
    const first = (axis + 1) % 3, second = (axis + 2) % 3;
    if (positions[offset + first] <= low[first] || positions[offset + first] >= high[first]
      || positions[offset + second] <= low[second]
      || positions[offset + second] >= high[second]) continue;
    const point = offset + axis;
    if ((Math.abs(positions[point] - low[axis]) < 1e-9 && velocities[point] > 0)
      || (Math.abs(positions[point] - high[axis]) < 1e-9 && velocities[point] < 0)) {
      velocities[point] = 0;
    }
  }
}

export function insideStaticBox(positions: Float64Array, box: FluidStaticBox): boolean {
  const { low, high } = box;
  for (let index = 0; index < positions.length / 3; index++) {
    if ([0, 1, 2].every(axis => positions[index * 3 + axis] > low[axis] + 1e-9
      && positions[index * 3 + axis] < high[axis] - 1e-9)) return true;
  }
  return false;
}
