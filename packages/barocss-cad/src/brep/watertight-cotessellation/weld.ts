import { cotessCreateSpatialWeldIndex, type CotessSpatialWeldIndex } from './geometry.js';

export function cotessWeldPositionsAndIndices(
  rawPositions: Float64Array,
  rawNormals: Float64Array,
  rawIndices: Uint32Array,
  weldTolMM: number,
  vertexGroupIds?: ArrayLike<number>,
): {
  readonly positions: Float64Array;
  readonly normals: Float64Array;
  readonly indices: Uint32Array;
  readonly oldToNew: Uint32Array;
  readonly groupIds?: Uint32Array;
} {
  const nVerts = Math.floor(rawPositions.length / 3);
  const tol = Math.max(1e-9, weldTolMM);
  const defaultIndex = vertexGroupIds ? null : cotessCreateSpatialWeldIndex(tol);
  const groupIndices = vertexGroupIds ? new Map<number, CotessSpatialWeldIndex>() : null;
  const oldToNew = new Uint32Array(nVerts);
  const weldedPos: number[] = [];
  const weldedNrm: number[] = [];
  const weldedGroups: number[] | null = vertexGroupIds ? [] : null;

  for (let i = 0; i < nVerts; i++) {
    const x = rawPositions[i * 3];
    const y = rawPositions[i * 3 + 1];
    const z = rawPositions[i * 3 + 2];
    let spatialIndex: CotessSpatialWeldIndex;
    let groupId = 0;
    if (groupIndices && vertexGroupIds) {
      groupId = i < vertexGroupIds.length ? vertexGroupIds[i] : 0;
      let gi = groupIndices.get(groupId);
      if (!gi) {
        gi = cotessCreateSpatialWeldIndex(tol);
        groupIndices.set(groupId, gi);
      }
      spatialIndex = gi;
    } else {
      spatialIndex = defaultIndex!;
    }
    const existing = spatialIndex.findNearest(x, y, z, weldedPos);
    if (existing >= 0) {
      oldToNew[i] = existing;
      weldedNrm[existing * 3] += rawNormals[i * 3];
      weldedNrm[existing * 3 + 1] += rawNormals[i * 3 + 1];
      weldedNrm[existing * 3 + 2] += rawNormals[i * 3 + 2];
    } else {
      const idx = weldedPos.length / 3;
      oldToNew[i] = idx;
      weldedPos.push(x, y, z);
      weldedNrm.push(rawNormals[i * 3], rawNormals[i * 3 + 1], rawNormals[i * 3 + 2]);
      if (weldedGroups) weldedGroups.push(groupId);
      spatialIndex.insert(x, y, z, idx);
    }
  }

  for (let i = 0; i < weldedNrm.length; i += 3) {
    const m = Math.hypot(weldedNrm[i], weldedNrm[i + 1], weldedNrm[i + 2]);
    if (m > 1e-14) {
      weldedNrm[i] /= m;
      weldedNrm[i + 1] /= m;
      weldedNrm[i + 2] /= m;
    } else {
      weldedNrm[i] = 0;
      weldedNrm[i + 1] = 0;
      weldedNrm[i + 2] = 1;
    }
  }

  const newIndices = new Uint32Array(rawIndices.length);
  for (let i = 0; i < rawIndices.length; i++) {
    newIndices[i] = oldToNew[rawIndices[i]];
  }

  return {
    positions: new Float64Array(weldedPos),
    normals: new Float64Array(weldedNrm),
    indices: newIndices,
    oldToNew,
    ...(weldedGroups ? { groupIds: new Uint32Array(weldedGroups) } : {}),
  };
}

export function cotessCountWeldIssues(indices: Uint32Array): {
  readonly open: number;
  readonly nonManifold: number;
  readonly degenerate: number;
} {
  const edgeCounts = new Map<string, number>();
  let degenerate = 0;
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = indices[t], b = indices[t + 1], c = indices[t + 2];
    if (a === b || b === c || c === a) { degenerate++; continue; }
    const k0 = a < b ? `${a},${b}` : `${b},${a}`;
    const k1 = b < c ? `${b},${c}` : `${c},${b}`;
    const k2 = c < a ? `${c},${a}` : `${a},${c}`;
    edgeCounts.set(k0, (edgeCounts.get(k0) ?? 0) + 1);
    edgeCounts.set(k1, (edgeCounts.get(k1) ?? 0) + 1);
    edgeCounts.set(k2, (edgeCounts.get(k2) ?? 0) + 1);
  }
  let open = 0, nonManifold = 0;
  for (const cnt of edgeCounts.values()) {
    if (cnt === 1) open++;
    else if (cnt > 2) nonManifold++;
  }
  return { open, nonManifold, degenerate };
}
