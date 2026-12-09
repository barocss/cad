import type { PickFilter } from '../app/useStudioPreferences';

/**
 * Pixel hit radius for 3D edge picking.
 * - Explicit `'edge'` filter uses a generous 10 px radius even over faces.
 * - Active edge-finishing commands (`Fillet` edge mode, `Chamfer`) prioritize edges
 *   (9 px over faces, 10 px off-face) while keeping face interiors pickable.
 * - Default `'all'` mode uses 6 px over faces and 8 px elsewhere so edges are easy to click
 *   while thin faces remain pickable.
 */
export function edgePickRadius(filter: PickFilter, hasFaceUnder: boolean, edgePriority = false): number {
  if (filter === 'edge') return 10;
  if (edgePriority) return hasFaceUnder ? 9 : 10;
  return hasFaceUnder ? 6 : 8;
}
