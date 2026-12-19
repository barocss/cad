export interface MeshTopologySummary {
  /** Number of unique referenced vertices V. */
  vertexCount: number;
  /** Number of unique undirected edges E. */
  edgeCount: number;
  /** Number of triangle faces F. */
  faceCount: number;
  /** Number of undirected edges shared by exactly 1 triangle. */
  boundaryEdgeCount: number;
  /** Number of undirected edges shared by 3 or more triangles. */
  nonManifoldEdgeCount: number;
  /** Euler characteristic V - E + F. */
  eulerCharacteristic: number;
  /** True when every edge is shared by at least 2 triangles and no boundary edges exist. */
  isWatertight: boolean;
  /** True when every edge is shared by at most 2 triangles. */
  isManifold: boolean;
}

function makeEdgeKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function assertValidIndex(value: number, offset: number): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`Triangle index at offset ${offset} must be a non-negative integer, received ${value}`);
  }
}

/**
 * Analyzes topological invariants (V, E, F, Euler characteristic, boundary edges,
 * non-manifold edges) for an indexed triangle mesh.
 */
export function analyzeIndexedMeshTopology(
  indices: ArrayLike<number>,
): MeshTopologySummary {
  if (!indices || typeof indices.length !== 'number' || !Number.isInteger(indices.length)) {
    throw new RangeError('indices must be an array-like sequence of integers');
  }
  if (indices.length % 3 !== 0) {
    throw new RangeError(`indices length must be a multiple of 3, received ${indices.length}`);
  }

  const vertices = new Set<number>();
  const edgeCounts = new Map<string, number>();
  const faceCount = indices.length / 3;

  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i]!;
    const b = indices[i + 1]!;
    const c = indices[i + 2]!;
    assertValidIndex(a, i);
    assertValidIndex(b, i + 1);
    assertValidIndex(c, i + 2);

    if (a === b || b === c || c === a) {
      throw new RangeError(`Degenerate triangle with repeated vertex index at offset ${i}`);
    }

    vertices.add(a);
    vertices.add(b);
    vertices.add(c);

    const e0 = makeEdgeKey(a, b);
    const e1 = makeEdgeKey(b, c);
    const e2 = makeEdgeKey(c, a);
    edgeCounts.set(e0, (edgeCounts.get(e0) ?? 0) + 1);
    edgeCounts.set(e1, (edgeCounts.get(e1) ?? 0) + 1);
    edgeCounts.set(e2, (edgeCounts.get(e2) ?? 0) + 1);
  }

  let boundaryEdgeCount = 0;
  let nonManifoldEdgeCount = 0;
  for (const count of edgeCounts.values()) {
    if (count === 1) {
      boundaryEdgeCount += 1;
    } else if (count > 2) {
      nonManifoldEdgeCount += 1;
    }
  }

  const vertexCount = vertices.size;
  const edgeCount = edgeCounts.size;
  const isWatertight = faceCount > 0 && boundaryEdgeCount === 0 && nonManifoldEdgeCount === 0;
  const isManifold = nonManifoldEdgeCount === 0;

  return {
    vertexCount,
    edgeCount,
    faceCount,
    boundaryEdgeCount,
    nonManifoldEdgeCount,
    eulerCharacteristic: vertexCount - edgeCount + faceCount,
    isWatertight,
    isManifold,
  };
}
