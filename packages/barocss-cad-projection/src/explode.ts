import { transformBrep, type Brep } from '@barocss/cad';
import type { ProjectionItem } from './scene-types.js';

export type Vec3 = readonly [number, number, number];

export interface ExplodeOptions {
  /** Radial explosion multiplier relative to each body's offset from assembly centroid. Default: 0.5. */
  readonly explodeFactor?: number;
  /** Optional explicit per-body translation offsets (overrides radial computation when provided). */
  readonly offsets?: readonly Vec3[];
  /** Optional explicit explosion center; defaults to the mean of all body centroids. */
  readonly center?: Vec3;
  /** Minimum separation (mm) applied along Z when a body's centroid coincides with the assembly center. Default: 10. */
  readonly coincidentStep?: number;
}

export interface ExplodedBrepsResult {
  readonly breps: Brep[];
  readonly offsets: Vec3[];
  readonly center: Vec3;
}

const IDENTITY_3X3 = [1, 0, 0, 0, 1, 0, 0, 0, 1] as const;

function brepCentroid(brep: Brep): [number, number, number] {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const v of brep.vertices) {
    const [x, y, z] = v.point;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) return [0, 0, 0];
  return [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
}

/**
 * Produce an exploded copy of multi-body assemblies without mutating source B-reps.
 * Supports either explicit per-body translation vectors or automatic radial explosion
 * outward from the assembly centroid.
 */
export function explodeBreps(breps: readonly Brep[], options: ExplodeOptions = {}): ExplodedBrepsResult {
  if (!breps.length) return { breps: [], offsets: [], center: [0, 0, 0] };
  const factor = options.explodeFactor ?? 0.5;
  if (!Number.isFinite(factor) || factor < 0) throw new Error('explodeFactor must be finite and non-negative.');
  const coincidentStep = options.coincidentStep ?? 10;

  const centroids = breps.map(brepCentroid);
  const center: [number, number, number] = options.center
    ? [options.center[0], options.center[1], options.center[2]]
    : [
      centroids.reduce((s, c) => s + c[0], 0) / centroids.length,
      centroids.reduce((s, c) => s + c[1], 0) / centroids.length,
      centroids.reduce((s, c) => s + c[2], 0) / centroids.length,
    ];

  if (options.offsets && options.offsets.length !== breps.length) {
    throw new Error('Explicit explode offsets must match the number of input B-reps.');
  }

  let coincidentCount = 0;
  const offsets: Vec3[] = breps.map((_, i) => {
    if (options.offsets) {
      const o = options.offsets[i];
      if (!o || o.length !== 3 || !o.every(Number.isFinite)) throw new Error('Explode offsets must be finite 3D vectors.');
      return [o[0], o[1], o[2]];
    }
    const dx = centroids[i][0] - center[0];
    const dy = centroids[i][1] - center[1];
    const dz = centroids[i][2] - center[2];
    if (Math.hypot(dx, dy, dz) < 1e-6 && breps.length > 1) {
      const step = (++coincidentCount) * coincidentStep * factor;
      return [0, 0, step];
    }
    return [dx * factor, dy * factor, dz * factor];
  });

  const exploded = breps.map((brep, i) => {
    const offset = offsets[i];
    if (offset[0] === 0 && offset[1] === 0 && offset[2] === 0) return brep;
    return transformBrep(brep, { matrix: IDENTITY_3X3, offset });
  });
  return { breps: exploded, offsets, center };
}

/** Explode all 'brep' items inside a mixed ProjectionItem[] scene while preserving IDs and non-B-rep items. */
export function explodeProjectionItems(
  items: readonly ProjectionItem[],
  options: Omit<ExplodeOptions, 'offsets'> & { readonly itemOffsets?: Readonly<Record<string, Vec3>> } = {},
): ProjectionItem[] {
  const brepIndices: number[] = [];
  const breps: Brep[] = [];
  items.forEach((item, idx) => {
    if (item.kind === 'brep' && !item.hidden) {
      brepIndices.push(idx);
      breps.push(item.brep);
    }
  });
  if (!breps.length) return [...items];

  const explicitOffsets: Vec3[] | undefined = options.itemOffsets
    ? brepIndices.map(idx => options.itemOffsets![items[idx].id] ?? [0, 0, 0])
    : undefined;

  const { breps: moved } = explodeBreps(breps, {
    explodeFactor: options.explodeFactor,
    center: options.center,
    coincidentStep: options.coincidentStep,
    ...(explicitOffsets ? { offsets: explicitOffsets } : {}),
  });

  const out = [...items];
  brepIndices.forEach((idx, k) => {
    const orig = items[idx];
    if (orig.kind === 'brep') out[idx] = { ...orig, brep: moved[k] };
  });
  return out;
}
