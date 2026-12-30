// Internal shared mesh helpers for barocss-cad-interop adapters.
import { isRecord } from './record-utils.js';
import { BaroCadQualifiedBodyBoundaryMeshReadError } from '../qualified-body-boundary-mesh.js';
import type { BaroCadQualifiedBodyBoundaryMeshOptions } from '../qualified-body-boundary-mesh.js';
import { copyQualifiedBodyBoundaryMeshOwnData } from '../qualified-body-boundary-mesh-json.js';

export function qualifiedBodyBoundaryMeshOptionsSnapshot(
  input: BaroCadQualifiedBodyBoundaryMeshOptions,
): BaroCadQualifiedBodyBoundaryMeshOptions {
  if (!isRecord(input)) {
    throw new BaroCadQualifiedBodyBoundaryMeshReadError('INPUT', 'Explicit boundary mesh options must be a record');
  }
  const copied = copyQualifiedBodyBoundaryMeshOwnData(input).value;
  if (!isRecord(copied) || Object.keys(copied).length !== 1 ||
      !Object.hasOwn(copied, 'unitsPerMillimeter') || copied.unitsPerMillimeter !== 0.001) {
    throw new BaroCadQualifiedBodyBoundaryMeshReadError('INPUT', 'Boundary mesh options require only unitsPerMillimeter 0.001');
  }
  return { unitsPerMillimeter: 0.001 };
}

export function float32PositionBounds(positions: Float32Array): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < positions.length; index += 3) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], positions[index + axis]);
      max[axis] = Math.max(max[axis], positions[index + axis]);
    }
  }
  return { min, max };
}
