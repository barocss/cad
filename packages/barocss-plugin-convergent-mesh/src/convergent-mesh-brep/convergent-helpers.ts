// Convergent B-Rep x Mesh Modeling (#3498) — Shared Feature Helpers.
import type { Point } from '@barocss/cad';
import { cross, len, sub } from '@barocss/cad/plugin';
import { convInputError, type ScanTriangleMesh } from '../convergent-mesh-fit-internal.js';
import type { ConvergentAnalyticFaceGroup, ConvergentTaggedMesh } from './types.js';

export function convTriangleArea(p0: Point, p1: Point, p2: Point): number {
  return 0.5 * len(cross(sub(p1, p0), sub(p2, p0)));
}

export function convAssertFiniteVec3(v: readonly number[] | undefined, label: string): void {
  if (
    !Array.isArray(v)
    || v.length !== 3
    || !Number.isFinite(v[0])
    || !Number.isFinite(v[1])
    || !Number.isFinite(v[2])
  ) {
    throw convInputError(`${label} must be a finite 3D vector [x, y, z]`);
  }
}

export function convAssertNonZeroFiniteVec3(v: readonly number[] | undefined, label: string): void {
  convAssertFiniteVec3(v, label);
  const mag = Math.hypot(v![0], v![1], v![2]);
  if (!Number.isFinite(mag) || mag <= 1e-12) {
    throw convInputError(`${label} must be a non-zero finite 3D vector`);
  }
}

export function convBuildPriorFaceGroupMap(
  mesh: ScanTriangleMesh,
  origTriCount: number,
): {
  readonly priorGroups: ConvergentAnalyticFaceGroup[];
  readonly triGroupIdx: Int32Array;
} {
  const rawGroups = 'faceGroups' in mesh && Array.isArray((mesh as Partial<ConvergentTaggedMesh>).faceGroups)
    ? (mesh as ConvergentTaggedMesh).faceGroups
    : [];
  const triGroupIdx = new Int32Array(origTriCount).fill(-1);
  const priorGroups: ConvergentAnalyticFaceGroup[] = [];

  for (const g of rawGroups) {
    if (!g || g.triangleCount <= 0) continue;
    const gIdx = priorGroups.length;
    priorGroups.push(g);
    const start = Math.max(0, Math.floor(g.triangleStart));
    const end = Math.min(origTriCount, start + Math.floor(g.triangleCount));
    for (let t = start; t < end; t++) {
      triGroupIdx[t] = gIdx;
    }
  }

  // Assign any untagged triangles to a scan-mesh group
  let fallbackIdx = -1;
  for (let t = 0; t < origTriCount; t++) {
    if (triGroupIdx[t] < 0) {
      if (fallbackIdx < 0) {
        fallbackIdx = priorGroups.length;
        priorGroups.push({
          groupId: `${mesh.id ?? 'scan'}_original_facets`,
          source: 'scan-mesh',
          triangleStart: 0,
          triangleCount: 0,
        });
      }
      triGroupIdx[t] = fallbackIdx;
    }
  }

  return { priorGroups, triGroupIdx };
}
