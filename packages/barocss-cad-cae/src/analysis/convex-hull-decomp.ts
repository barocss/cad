export type Point3D = readonly [number, number, number];

export interface AxisAlignedBox3D {
  readonly min: Point3D;
  readonly max: Point3D;
}

export interface ConvexPartProxy {
  readonly id: string;
  readonly box: AxisAlignedBox3D;
  readonly center: Point3D;
  readonly halfExtents: Point3D;
  readonly volume: number;
  readonly pointCount: number;
}

export interface ConvexDecompOptions {
  /** Maximum number of convex box proxies to emit (default: `8`). */
  readonly maxParts?: number;
  /** Maximum binary split recursion depth (default: `4`). */
  readonly maxDepth?: number;
  /** Minimum points required in each child partition after a split (default: `2`). */
  readonly minPointsPerPart?: number;
  /** Minimum relative volume reduction `(parentVol - childrenVol) / parentVol` to accept a split (default: `0.08`). */
  readonly minVolumeGainRatio?: number;
  /** Optional prefix for generated proxy IDs (default: `hull`). */
  readonly idPrefix?: string;
}

/**
 * Computes the axis-aligned bounding box of a non-empty 3D point set.
 */
export function computePointCloudBounds(points: readonly Point3D[]): AxisAlignedBox3D {
  if (!points.length) {
    throw new Error('points must be a non-empty array');
  }
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const p of points) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) {
      throw new Error('All point coordinates must be finite numbers');
    }
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[2] < minZ) minZ = p[2];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
    if (p[2] > maxZ) maxZ = p[2];
  }
  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
  };
}

/**
 * Computes the volume of an axis-aligned 3D bounding box.
 */
export function computeBoundingBoxVolume(box: AxisAlignedBox3D): number {
  const dx = Math.max(0, box.max[0] - box.min[0]);
  const dy = Math.max(0, box.max[1] - box.min[1]);
  const dz = Math.max(0, box.max[2] - box.min[2]);
  return dx * dy * dz;
}

function makeProxy(id: string, box: AxisAlignedBox3D, pointCount: number): ConvexPartProxy {
  const center: Point3D = [
    0.5 * (box.min[0] + box.max[0]),
    0.5 * (box.min[1] + box.max[1]),
    0.5 * (box.min[2] + box.max[2]),
  ];
  const halfExtents: Point3D = [
    0.5 * (box.max[0] - box.min[0]),
    0.5 * (box.max[1] - box.min[1]),
    0.5 * (box.max[2] - box.min[2]),
  ];
  return {
    id,
    box,
    center,
    halfExtents,
    volume: computeBoundingBoxVolume(box),
    pointCount,
  };
}

/**
 * Decomposes a concave 3D point cloud into a compact set of axis-aligned convex
 * collision proxies via greedy longest-axis median splitting. Suitable for
 * OpenUSD UsdPhysics, MuJoCo MJCF, and ROS2 URDF collision geometry.
 */
export function decomposePointsToConvexBoxes(
  points: readonly Point3D[],
  options: ConvexDecompOptions = {},
): ConvexPartProxy[] {
  const maxParts = options.maxParts ?? 8;
  const maxDepth = options.maxDepth ?? 4;
  const minPointsPerPart = options.minPointsPerPart ?? 2;
  const minVolumeGainRatio = options.minVolumeGainRatio ?? 0.08;
  const idPrefix = options.idPrefix?.trim() || 'hull';

  if (!Number.isInteger(maxParts) || maxParts < 1) {
    throw new Error('maxParts must be a positive integer');
  }
  if (!Number.isInteger(maxDepth) || maxDepth < 0) {
    throw new Error('maxDepth must be a non-negative integer');
  }
  if (!Number.isInteger(minPointsPerPart) || minPointsPerPart < 1) {
    throw new Error('minPointsPerPart must be a positive integer');
  }
  if (!Number.isFinite(minVolumeGainRatio) || minVolumeGainRatio < 0 || minVolumeGainRatio >= 1) {
    throw new Error('minVolumeGainRatio must be in [0, 1)');
  }

  interface Node {
    pts: readonly Point3D[];
    box: AxisAlignedBox3D;
    volume: number;
    depth: number;
  }

  const rootBox = computePointCloudBounds(points);
  const leaves: Node[] = [{ pts: points, box: rootBox, volume: computeBoundingBoxVolume(rootBox), depth: 0 }];

  while (leaves.length < maxParts) {
    let bestIdx = -1;
    let bestGain = 0;
    let bestLeft: Node | null = null;
    let bestRight: Node | null = null;

    for (let i = 0; i < leaves.length; i++) {
      const node = leaves[i];
      if (node.depth >= maxDepth || node.pts.length < minPointsPerPart * 2 || node.volume <= 1e-12) {
        continue;
      }

      const sx = node.box.max[0] - node.box.min[0];
      const sy = node.box.max[1] - node.box.min[1];
      const sz = node.box.max[2] - node.box.min[2];
      const axis: 0 | 1 | 2 = sx >= sy && sx >= sz ? 0 : sy >= sz ? 1 : 2;
      const mid = 0.5 * (node.box.min[axis] + node.box.max[axis]);

      const leftPts: Point3D[] = [];
      const rightPts: Point3D[] = [];
      for (const p of node.pts) {
        if (p[axis] <= mid) leftPts.push(p);
        else rightPts.push(p);
      }
      if (leftPts.length < minPointsPerPart || rightPts.length < minPointsPerPart) {
        continue;
      }

      const lBox = computePointCloudBounds(leftPts);
      const rBox = computePointCloudBounds(rightPts);
      const lVol = computeBoundingBoxVolume(lBox);
      const rVol = computeBoundingBoxVolume(rBox);
      const gainRatio = (node.volume - (lVol + rVol)) / node.volume;

      if (gainRatio >= minVolumeGainRatio && gainRatio > bestGain) {
        bestGain = gainRatio;
        bestIdx = i;
        bestLeft = { pts: leftPts, box: lBox, volume: lVol, depth: node.depth + 1 };
        bestRight = { pts: rightPts, box: rBox, volume: rVol, depth: node.depth + 1 };
      }
    }

    if (bestIdx < 0 || !bestLeft || !bestRight) break;
    leaves.splice(bestIdx, 1, bestLeft, bestRight);
  }

  return leaves.map((n, idx) => makeProxy(`${idPrefix}_${idx}`, n.box, n.pts.length));
}
