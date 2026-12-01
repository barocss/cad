import { dimNumber, type Dim } from '@barocss/cad-model/doc/dim';
import { featureLabel } from '@barocss/cad-model/doc/labels';
import type { ModelNode, StudioDoc } from '@barocss/cad-model/engine/doc';
import { featureId } from '@barocss/cad-model/engine/ids';
import type { Vec3 } from '@barocss/cad-model/engine/mesh';
import { resolveSkeletons } from '@barocss/cad-model/frames/skeleton';

export type SkeletonNode = Extract<ModelNode, { kind: 'skeleton' }>;
export type BoundingBox3 = { min: Vec3; max: Vec3 };

export interface ResolvedSkeletonItem {
  index: number;
  key: string;
  name: string;
  title: string;
  node: SkeletonNode;
  points: Vec3[];
  segments: readonly [number, number][];
  hidden: boolean;
}

/** Resolve one skeleton point's XYZ coordinates into finite numbers where possible. */
export function resolveSkeletonPoint(
  point: readonly [number, number, number] | readonly Dim[],
  parameters: Readonly<Record<string, number>> | null | undefined,
): Vec3 {
  return [
    dimNumber(point[0] as Dim, parameters),
    dimNumber(point[1] as Dim, parameters),
    dimNumber(point[2] as Dim, parameters),
  ];
}

/** Resolve every vertex of a skeleton node into numeric model coordinates. */
export function resolveSkeletonPoints(
  node: SkeletonNode,
  parameters: Readonly<Record<string, number>> | null | undefined,
): Vec3[] {
  return node.points.map(point => resolveSkeletonPoint(point as readonly Dim[], parameters));
}

/** Resolve parameter-bound skeletons in a document while staying resilient to in-flight edits or conflicts. */
export function resolveDocSkeletons(doc: StudioDoc): StudioDoc {
  if (!doc.nodes.some(node => node.kind === 'skeleton')) return doc;
  const hasDimCoords = doc.nodes.some(
    node => node.kind === 'skeleton' && node.points.some(pt => pt.some(coord => typeof coord !== 'number')),
  );
  const normalized: StudioDoc = hasDimCoords
    ? {
        ...doc,
        nodes: doc.nodes.map(node =>
          node.kind === 'skeleton'
            ? { ...node, points: resolveSkeletonPoints(node, doc.parameters) }
            : node,
        ),
      }
    : doc;
  try {
    return resolveSkeletons(normalized).doc;
  } catch {
    return normalized;
  }
}

/** Human-facing row label for a skeleton node in the Outliner. */
export function skeletonDisplayName(node: SkeletonNode, index: number): string {
  const trimmed = node.name?.trim();
  return trimmed ? trimmed : `Skeleton ${index + 1}`;
}

/** List unsuppressed skeletons with resolved coordinates, stable keys, display names, and hidden state. */
export function listSkeletonItems(
  doc: StudioDoc,
  hiddenKeys?: ReadonlySet<string>,
): ResolvedSkeletonItem[] {
  const resolved = resolveDocSkeletons(doc);
  const items: ResolvedSkeletonItem[] = [];
  for (let index = 0; index < resolved.nodes.length; index++) {
    const node = resolved.nodes[index];
    if (node.kind !== 'skeleton' || node.suppressed) continue;
    const key = featureId(resolved.nodes, index);
    items.push({
      index,
      key,
      name: skeletonDisplayName(node, index),
      title: featureLabel(node, index, resolved.nodes),
      node,
      points: resolveSkeletonPoints(node, resolved.parameters),
      segments: node.segments,
      hidden: !!hiddenKeys?.has(key),
    });
  }
  return items;
}

/** Compute the axis-aligned bounding box of numeric 3D points, ignoring non-finite coordinates. */
export function pointsBounds(points: readonly Vec3[]): BoundingBox3 | null {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let count = 0;
  for (const point of points) {
    const [x, y, z] = point;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    maxZ = Math.max(maxZ, z);
    count++;
  }
  return count > 0 ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : null;
}

/** Merge two bounding boxes into their union, ignoring missing boxes. */
export function mergeBounds(
  a: BoundingBox3 | null | undefined,
  b: BoundingBox3 | null | undefined,
): BoundingBox3 | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return {
    min: [
      Math.min(a.min[0], b.min[0]),
      Math.min(a.min[1], b.min[1]),
      Math.min(a.min[2], b.min[2]),
    ],
    max: [
      Math.max(a.max[0], b.max[0]),
      Math.max(a.max[1], b.max[1]),
      Math.max(a.max[2], b.max[2]),
    ],
  };
}

/** Compute the aggregate bounding box across visible (or explicitly filtered) resolved skeleton vertices. */
export function skeletonBoundsOf(
  doc: StudioDoc,
  options?: {
    indices?: readonly number[];
    hiddenKeys?: ReadonlySet<string>;
    includeHidden?: boolean;
  },
): BoundingBox3 | null {
  const indexFilter = options?.indices ? new Set(options.indices) : null;
  const items = listSkeletonItems(doc, options?.hiddenKeys);
  let bounds: BoundingBox3 | null = null;
  for (const item of items) {
    if (indexFilter && !indexFilter.has(item.index)) continue;
    if (!options?.includeHidden && item.hidden) continue;
    bounds = mergeBounds(bounds, pointsBounds(item.points));
  }
  return bounds;
}
