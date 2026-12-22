export const mirrorReplacementPlane = 'Reflected body only requires an XY, XZ or YZ plane through the origin.';

function isCustomPlane(plane: unknown): boolean {
  if (!plane || typeof plane !== 'object' || Array.isArray(plane)) return false;
  const rec = plane as { origin?: unknown; normal?: unknown };
  if (!Array.isArray(rec.origin) || rec.origin.length !== 3 || !rec.origin.every(x => typeof x === 'number' && Number.isFinite(x))) return false;
  if (!Array.isArray(rec.normal) || rec.normal.length !== 3 || !rec.normal.every(x => typeof x === 'number' && Number.isFinite(x))) return false;
  return Math.hypot(rec.normal[0], rec.normal[1], rec.normal[2]) > 1e-12;
}

export function mirrorReplacementProblem(node: { keep?: unknown; plane?: unknown; planeFace?: unknown; planeRef?: unknown }): string | null {
  if (node.keep !== undefined && typeof node.keep !== 'boolean') return 'Mirror keep must be true or false.';
  const { plane, planeFace, planeRef } = node;
  if (planeFace !== undefined) {
    if (typeof planeFace !== 'string' || !planeFace) return 'Mirror planeFace must be a non-empty face name.';
    return null;
  }
  if (planeRef !== undefined) {
    if (typeof planeRef !== 'number' || !Number.isInteger(planeRef) || planeRef < 0) return 'Mirror planeRef must be a construction plane index.';
    return null;
  }
  if (plane === 'xy' || plane === 'xz' || plane === 'yz' || isCustomPlane(plane)) return null;
  return node.keep === false ? mirrorReplacementPlane : 'Mirror plane must be xy, xz, yz, { origin, normal }, planeFace, or planeRef.';
}
