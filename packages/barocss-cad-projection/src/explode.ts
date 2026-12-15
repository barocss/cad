import { transformBrep } from '@barocss/cad/brep';
import type { Brep, Curve, Surface } from '@barocss/cad';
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

/** A 3D explosion path trail connecting an assembled body's centroid to its exploded centroid (#3890). */
export interface ExplodeTrailSegment {
  readonly bodyIndex: number;
  readonly from: Vec3;
  readonly to: Vec3;
  readonly lengthMm: number;
}

export interface ExplodedBrepsWithTrailsResult extends ExplodedBrepsResult {
  readonly trails: readonly ExplodeTrailSegment[];
}

const IDENTITY_3X3 = [1, 0, 0, 0, 1, 0, 0, 0, 1] as const;

function pointsCentroid(points: Iterable<readonly [number, number, number]>): [number, number, number] {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const p of points) {
    const x = p[0], y = p[1], z = p[2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) return [0, 0, 0];
  return [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
}

function brepCentroid(brep: Brep): [number, number, number] {
  return pointsCentroid(brep.vertices.map(v => v.point));
}

function meshCentroid(positions: ArrayLike<number>): [number, number, number] {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) return [0, 0, 0];
  return [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
}

function surfaceCentroid(surface: Surface): [number, number, number] {
  const pts: (readonly [number, number, number])[] = [];
  for (const row of surface.controlPoints) {
    for (const p of row) pts.push(p);
  }
  return pointsCentroid(pts);
}

function translateCurve(curve: Curve, offset: Vec3): Curve {
  return {
    ...curve,
    controlPoints: curve.controlPoints.map(p => [p[0] + offset[0], p[1] + offset[1], p[2] + offset[2]] as [number, number, number]),
  };
}

function translateSurface(surface: Surface, offset: Vec3): Surface {
  return {
    ...surface,
    controlPoints: surface.controlPoints.map(row =>
      row.map(p => [p[0] + offset[0], p[1] + offset[1], p[2] + offset[2]] as [number, number, number]),
    ),
  };
}

function translatePositions(positions: ArrayLike<number>, offset: Vec3): Float64Array {
  const out = new Float64Array(positions.length);
  for (let i = 0; i + 2 < positions.length; i += 3) {
    out[i] = positions[i] + offset[0];
    out[i + 1] = positions[i + 1] + offset[1];
    out[i + 2] = positions[i + 2] + offset[2];
  }
  return out;
}

function validateExplodeOptions(options: Pick<ExplodeOptions, 'explodeFactor' | 'center' | 'coincidentStep'>): {
  readonly factor: number;
  readonly coincidentStep: number;
  readonly explicitCenter: [number, number, number] | null;
} {
  const factor = options.explodeFactor ?? 0.5;
  if (!Number.isFinite(factor) || factor < 0) {
    throw new RangeError('explodeFactor must be finite and non-negative.');
  }
  const coincidentStep = options.coincidentStep ?? 10;
  if (!Number.isFinite(coincidentStep) || coincidentStep < 0) {
    throw new RangeError('coincidentStep must be finite and non-negative.');
  }
  let explicitCenter: [number, number, number] | null = null;
  if (options.center !== undefined) {
    if (
      !Array.isArray(options.center)
      || options.center.length !== 3
      || !Number.isFinite(options.center[0])
      || !Number.isFinite(options.center[1])
      || !Number.isFinite(options.center[2])
    ) {
      throw new RangeError('explode center must be a finite 3D vector.');
    }
    explicitCenter = [options.center[0], options.center[1], options.center[2]];
  }
  return { factor, coincidentStep, explicitCenter };
}

function computeRadialOffsets(
  centroids: readonly (readonly [number, number, number])[],
  options: ExplodeOptions,
): { offsets: Vec3[]; center: [number, number, number] } {
  const { factor, coincidentStep, explicitCenter } = validateExplodeOptions(options);

  const center: [number, number, number] = explicitCenter
    ?? [
      centroids.reduce((s, c) => s + c[0], 0) / centroids.length,
      centroids.reduce((s, c) => s + c[1], 0) / centroids.length,
      centroids.reduce((s, c) => s + c[2], 0) / centroids.length,
    ];

  if (options.offsets && options.offsets.length !== centroids.length) {
    throw new Error('Explicit explode offsets must match the number of input B-reps.');
  }

  let coincidentCount = 0;
  const offsets: Vec3[] = centroids.map((c, i) => {
    if (options.offsets) {
      const o = options.offsets[i];
      if (!Array.isArray(o) || o.length !== 3 || !Number.isFinite(o[0]) || !Number.isFinite(o[1]) || !Number.isFinite(o[2])) {
        throw new RangeError('Explode offsets must be finite 3D vectors.');
      }
      return [o[0], o[1], o[2]];
    }
    const dx = c[0] - center[0];
    const dy = c[1] - center[1];
    const dz = c[2] - center[2];
    if (Math.hypot(dx, dy, dz) < 1e-6 && centroids.length > 1) {
      const step = (++coincidentCount) * coincidentStep * factor;
      return [0, 0, step];
    }
    return [dx * factor, dy * factor, dz * factor];
  });
  return { offsets, center };
}

/**
 * Produce an exploded copy of multi-body assemblies without mutating source B-reps.
 * Supports either explicit per-body translation vectors or automatic radial explosion
 * outward from the assembly centroid.
 */
export function explodeBreps(breps: readonly Brep[], options: ExplodeOptions = {}): ExplodedBrepsResult {
  validateExplodeOptions(options);
  if (!breps.length) return { breps: [], offsets: [], center: [0, 0, 0] };
  const centroids = breps.map(brepCentroid);
  const { offsets, center } = computeRadialOffsets(centroids, options);

  const exploded = breps.map((brep, i) => {
    const offset = offsets[i];
    if (offset[0] === 0 && offset[1] === 0 && offset[2] === 0) return brep;
    return transformBrep(brep, { matrix: IDENTITY_3X3, offset });
  });
  return { breps: exploded, offsets, center };
}

/**
 * Compute 3D explode path trail segments connecting each moved body's assembled centroid to its exploded centroid (#3890).
 */
export function computeExplodeTrails(
  breps: readonly Brep[],
  offsets: readonly Vec3[],
): ExplodeTrailSegment[] {
  if (breps.length !== offsets.length) {
    throw new Error('Explode trail offsets must match the number of input B-reps.');
  }
  const trails: ExplodeTrailSegment[] = [];
  for (let i = 0; i < breps.length; i++) {
    const offset = offsets[i];
    if (
      !Array.isArray(offset)
      || offset.length !== 3
      || !Number.isFinite(offset[0])
      || !Number.isFinite(offset[1])
      || !Number.isFinite(offset[2])
    ) {
      throw new RangeError('Explode offsets must be finite 3D vectors.');
    }
    const lengthMm = Math.hypot(offset[0], offset[1], offset[2]);
    if (!(lengthMm > 1e-6)) continue;
    const from = brepCentroid(breps[i]);
    const to: Vec3 = [from[0] + offset[0], from[1] + offset[1], from[2] + offset[2]];
    trails.push({ bodyIndex: i, from, to, lengthMm });
  }
  return trails;
}

/**
 * Produce an exploded copy of multi-body assemblies along with 3D explode path trail segments (#3890).
 */
export function explodeBrepsWithTrails(
  breps: readonly Brep[],
  options: ExplodeOptions = {},
): ExplodedBrepsWithTrailsResult {
  const result = explodeBreps(breps, options);
  const trails = computeExplodeTrails(breps, result.offsets);
  return { ...result, trails };
}

/** Explode all visible geometry items ('brep', 'mesh', 'surface', 'curve') inside a mixed ProjectionItem[] scene immutably. */
export function explodeProjectionItems(
  items: readonly ProjectionItem[],
  options: Omit<ExplodeOptions, 'offsets'> & { readonly itemOffsets?: Readonly<Record<string, Vec3>> } = {},
): ProjectionItem[] {
  validateExplodeOptions(options);
  const activeIndices: number[] = [];
  const centroids: [number, number, number][] = [];
  items.forEach((item, idx) => {
    if (item.kind === 'hidden' || item.kind === 'empty' || item.hidden) return;
    if (item.kind === 'brep') {
      activeIndices.push(idx);
      centroids.push(brepCentroid(item.brep));
    } else if (item.kind === 'mesh') {
      activeIndices.push(idx);
      centroids.push(meshCentroid(item.positions));
    } else if (item.kind === 'surface') {
      activeIndices.push(idx);
      centroids.push(surfaceCentroid(item.surface));
    } else if (item.kind === 'curve') {
      activeIndices.push(idx);
      centroids.push(pointsCentroid(item.curve.controlPoints));
    }
  });
  if (!activeIndices.length) return [...items];

  const explicitOffsets: Vec3[] | undefined = options.itemOffsets
    ? activeIndices.map(idx => options.itemOffsets![items[idx].id] ?? [0, 0, 0])
    : undefined;

  const { offsets } = computeRadialOffsets(centroids, {
    explodeFactor: options.explodeFactor,
    center: options.center,
    coincidentStep: options.coincidentStep,
    ...(explicitOffsets ? { offsets: explicitOffsets } : {}),
  });

  const out = [...items];
  activeIndices.forEach((idx, k) => {
    const offset = offsets[k];
    if (offset[0] === 0 && offset[1] === 0 && offset[2] === 0) return;
    const orig = items[idx];
    if (orig.kind === 'brep') {
      out[idx] = { ...orig, brep: transformBrep(orig.brep, { matrix: IDENTITY_3X3, offset }) };
    } else if (orig.kind === 'mesh') {
      out[idx] = { ...orig, positions: translatePositions(orig.positions, offset) };
    } else if (orig.kind === 'surface') {
      out[idx] = { ...orig, surface: translateSurface(orig.surface, offset) };
    } else if (orig.kind === 'curve') {
      out[idx] = { ...orig, curve: translateCurve(orig.curve, offset) };
    }
  });
  return out;
}
