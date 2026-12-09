import type { Vec3 } from '@barocss/cad-model/engine';

export interface Box3 {
  min: Vec3;
  max: Vec3;
}

const PATTERN_CMD_IDS = new Set(['linear-pattern', 'circular-pattern']);

function mergeBoxes(boxes: readonly Box3[]): Box3 | null {
  if (!boxes.length) return null;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const b of boxes) {
    for (let k = 0; k < 3; k++) {
      if (b.min[k] < min[k]) min[k] = b.min[k];
      if (b.max[k] > max[k]) max[k] = b.max[k];
    }
  }
  return min.every(Number.isFinite) && max.every(Number.isFinite) ? { min, max } : null;
}

/**
 * Return a padded framing box when opening Linear/Circular Pattern expands preview geometry or
 * 3D drag handles noticeably beyond the existing scene bounds, so spacing/count handles start visible.
 */
export function patternAutoFrameBounds(
  cmdId: string | undefined,
  sourceBoxes: readonly Box3[],
  previewBoxes: readonly Box3[],
  handlePoints: readonly Vec3[],
): Box3 | null {
  if (!cmdId || !PATTERN_CMD_IDS.has(cmdId) || !previewBoxes.length) return null;
  const source = mergeBoxes(sourceBoxes);
  const preview = mergeBoxes(previewBoxes);
  if (!preview) return null;

  const combined: Box3 = {
    min: [...preview.min] as Vec3,
    max: [...preview.max] as Vec3,
  };
  for (const p of handlePoints) {
    if (!p.every(Number.isFinite)) continue;
    for (let k = 0; k < 3; k++) {
      if (p[k] < combined.min[k]) combined.min[k] = p[k];
      if (p[k] > combined.max[k]) combined.max[k] = p[k];
    }
  }

  if (source) {
    const srcSpan = Math.max(1, source.max[0] - source.min[0], source.max[1] - source.min[1], source.max[2] - source.min[2]);
    const combSpan = Math.max(1, combined.max[0] - combined.min[0], combined.max[1] - combined.min[1], combined.max[2] - combined.min[2]);
    const padTol = srcSpan * 0.15;
    const escapes = [0, 1, 2].some(k => combined.min[k] < source.min[k] - padTol || combined.max[k] > source.max[k] + padTol);
    if (!escapes && combSpan <= srcSpan * 1.25) return null;
  }

  // Pad by 10% of max span so arrow tips extending beyond handle anchors stay comfortably in view.
  const span = Math.max(10, combined.max[0] - combined.min[0], combined.max[1] - combined.min[1], combined.max[2] - combined.min[2]);
  const pad = span * 0.1;
  return {
    min: [combined.min[0] - pad, combined.min[1] - pad, combined.min[2] - pad],
    max: [combined.max[0] + pad, combined.max[1] + pad, combined.max[2] + pad],
  };
}
