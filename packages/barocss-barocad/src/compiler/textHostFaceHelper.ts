import type { ModelNode } from '@barocss/cad-model/doc';
import type { BarocadFaceDirection } from '../types.js';

export function findPreviousTextHostCoord(
  nodes: readonly ModelNode[],
  nodeIdx: number,
  faceRaw: BarocadFaceDirection,
): number | null {
  let cur = nodeIdx;
  const seen = new Set<number>();
  while (cur >= 0 && cur < nodes.length && !seen.has(cur)) {
    seen.add(cur);
    const node = nodes[cur];
    if (node.kind === 'union' && (node.made?.command === 'emboss' || node.made?.command === 'engrave')) {
      const coord = node.made.values.hostCoord;
      if (node.made.values.face === faceRaw && typeof coord === 'number' && Number.isFinite(coord)) {
        return coord;
      }
      cur = node.left.node;
      continue;
    }
    if (node.kind === 'difference' && (node.made?.command === 'emboss' || node.made?.command === 'engrave')) {
      const coord = node.made.values.hostCoord;
      if (node.made.values.face === faceRaw && typeof coord === 'number' && Number.isFinite(coord)) {
        return coord;
      }
      cur = node.parent.node;
      continue;
    }
    break;
  }
  return null;
}

export function applyHostFaceCoordToBounds(
  bounds: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] },
  faceRaw: BarocadFaceDirection,
  hostCoord: number,
): { min: [number, number, number]; max: [number, number, number] } {
  const min: [number, number, number] = [bounds.min[0], bounds.min[1], bounds.min[2]];
  const max: [number, number, number] = [bounds.max[0], bounds.max[1], bounds.max[2]];
  if (faceRaw === 'top') max[2] = hostCoord;
  else if (faceRaw === 'bottom') min[2] = hostCoord;
  else if (faceRaw === 'front') max[0] = hostCoord;
  else if (faceRaw === 'back') min[0] = hostCoord;
  else if (faceRaw === 'left') max[1] = hostCoord;
  else if (faceRaw === 'right') min[1] = hostCoord;
  return { min, max };
}
