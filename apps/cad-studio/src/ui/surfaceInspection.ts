import { analyzeSurface, geometryOf, type DirectGeometry } from '@barocss/cad-model/engine/direct';
import { kept } from '@barocss/cad-model/engine/trim';

/** Inspector classification only: the display's stored UV loops, not a topology certificate.
 * No retained result: every read belongs to the supplied current immutable source. */
export function inspectSurfacePoint(direct: DirectGeometry, id: string, u: number, v: number) {
  // Preserve the native analysis/domain refusal and its support-surface numbers.
  const analysis = analyzeSurface(direct, id, u, v);
  const objects = direct.objects.filter(object => object.id === id);
  if (objects.length !== 1) throw new Error('Select one current surface to inspect.');
  const object = objects[0], geometry = geometryOf(direct, object);
  if (geometry.kind !== 'surface') throw new Error('Select one current surface to inspect.');
  const loops = object.trims ?? [];
  const region = !loops.length ? 'Untrimmed support surface'
    : kept(loops, geometry, u, v) ? 'Remaining surface (stored trim loops; boundary included)'
      : 'Removed region of support surface (stored trim loops)';
  return { ...analysis, region };
}

export function surfaceIsoScope(trimmed: boolean): string {
  return trimmed ? 'Iso-curve uses the whole support surface; stored trim loops are not applied.'
    : 'Iso-curve uses the whole untrimmed support surface.';
}

/**
 * Picks a C2-smooth default inspection parameter inside `range` when the exact domain midpoint
 * lands on a C1/C0 interior knot (e.g. `u = 1` on a 2-span quadratic arc `[0,0,0,1,1,2,2,2]`).
 */
export function defaultSmoothParameter(
  knots: readonly number[],
  degree: number,
  range: readonly [number, number],
): number {
  const [left, right] = range;
  const mid = (left + right) / 2;
  const isSmoothAt = (t: number): boolean => {
    if (!(t > left && t < right)) return true;
    let mult = 0;
    for (const k of knots) if (k === t) mult++;
    return mult === 0 || degree - mult >= 2;
  };
  if (isSmoothAt(mid)) return mid;

  const distinct: number[] = [];
  for (const k of knots) {
    if (k < left || k > right) continue;
    if (!distinct.length || distinct[distinct.length - 1] !== k) distinct.push(k);
  }
  for (let i = 0; i + 1 < distinct.length; i++) {
    const a = distinct[i], b = distinct[i + 1];
    if (b <= a) continue;
    if (mid >= a && mid <= b) {
      const candidate = (a + b) / 2;
      if (isSmoothAt(candidate)) return candidate;
    }
  }
  for (let i = 0; i + 1 < distinct.length; i++) {
    const candidate = (distinct[i] + distinct[i + 1]) / 2;
    if (isSmoothAt(candidate)) return candidate;
  }
  return mid;
}

/** Surfaces the underlying mathematical continuity reason when D2 curvature is queried on an exact C1/C0 knot. */
export function formatSurfaceAnalysisError(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as { cause?: unknown }).cause;
    if (cause instanceof Error && /C2 continuity/i.test(cause.message)) {
      return 'Curvature requires C2 continuity at an interior knot — nudge u or v slightly off the knot.';
    }
    return error.message;
  }
  return String(error);
}
