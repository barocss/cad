import type { Vec3 } from '@barocss/cad-model/engine';
import type { Values } from '@barocss/cad-model/app';
import { draggedScaleFactor } from './draggedScaleFactor';
import type { Axis3 } from './gizmo';

export const SCALE_AXIS_KEYS: readonly ['sx', 'sy', 'sz'] = ['sx', 'sy', 'sz'];

/** Build a 4×4 column-major affine preview matrix scaling about `pivot` by `[sx, sy, sz]`. */
export function scalePreviewMatrix(
  sx: number,
  sy: number,
  sz: number,
  pivot: Vec3,
): Float64Array {
  const m = new Float64Array(16);
  m[0] = sx;
  m[5] = sy;
  m[10] = sz;
  m[15] = 1;
  m[12] = pivot[0] * (1 - sx);
  m[13] = pivot[1] * (1 - sy);
  m[14] = pivot[2] * (1 - sz);
  return m;
}

export interface ScaleGizmoDragInput {
  readonly mode: 'uniform' | 'non-uniform';
  readonly from: Values;
  readonly relativeFactor: number;
  readonly axis: Axis3 | null;
  readonly pivot: Vec3;
}

export interface ScaleGizmoDragOutput {
  readonly patch: Values;
  readonly matrix: Float64Array;
}

/**
 * Compute updated Scale command values and 60fps GPU preview matrix for a 3D scale-cube drag:
 * - In `uniform` mode: all cubes update `factor` uniformly.
 * - In `non-uniform` mode: X/Y/Z axis cubes scale only their own axis (`sx`/`sy`/`sz`),
 *   while the center cube (`axis === null`) scales all three axes proportionally.
 */
export function computeScaleGizmoDrag({
  mode,
  from,
  relativeFactor,
  axis,
  pivot,
}: ScaleGizmoDragInput): ScaleGizmoDragOutput {
  if (mode !== 'non-uniform') {
    const k = draggedScaleFactor(Number(from.factor), relativeFactor);
    return {
      patch: { factor: k },
      matrix: scalePreviewMatrix(k, k, k, pivot),
    };
  }
  const baseSx = Number.isFinite(Number(from.sx)) && Number(from.sx) > 0 ? Number(from.sx) : 1;
  const baseSy = Number.isFinite(Number(from.sy)) && Number(from.sy) > 0 ? Number(from.sy) : 1;
  const baseSz = Number.isFinite(Number(from.sz)) && Number(from.sz) > 0 ? Number(from.sz) : 1;

  if (axis === null) {
    const sx = draggedScaleFactor(baseSx, relativeFactor);
    const sy = draggedScaleFactor(baseSy, relativeFactor);
    const sz = draggedScaleFactor(baseSz, relativeFactor);
    return {
      patch: { sx, sy, sz },
      matrix: scalePreviewMatrix(sx, sy, sz, pivot),
    };
  }

  const next = [baseSx, baseSy, baseSz];
  next[axis] = draggedScaleFactor(next[axis], relativeFactor);
  const key = SCALE_AXIS_KEYS[axis];
  return {
    patch: { [key]: next[axis] },
    matrix: scalePreviewMatrix(next[0], next[1], next[2], pivot),
  };
}
