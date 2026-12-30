// Convergent B-Rep x Mesh Modeling (#3498) — Planar Datum Cut Operation.
import type { Point } from '@barocss/cad';
import { dot, splitSoup, weldPoints27 } from '@barocss/cad/plugin';
import { convUnitSafe, type ScanTriangleMesh } from '../convergent-mesh-fit-internal.js';
import { convAnalyzeMeshTopology } from '../convergent-mesh-solid-internal.js';
import type {
  ConvergentAnalyticFaceGroup,
  ConvergentDatumPlaneCutOp,
  ConvergentMeshFeatureResult,
} from './types.js';
import {
  convAssertFiniteVec3,
  convAssertNonZeroFiniteVec3,
  convBuildPriorFaceGroupMap,
  convTriangleArea,
} from './convergent-helpers.js';

export function convApplyDatumPlaneCut(
  mesh: ScanTriangleMesh,
  op: ConvergentDatumPlaneCutOp,
): ConvergentMeshFeatureResult {
  convAssertFiniteVec3(op.origin, 'datum-plane-cut origin');
  convAssertNonZeroFiniteVec3(op.normal, 'datum-plane-cut normal');
  const n = convUnitSafe(op.normal);
  const planeD = dot(n, op.origin);
  const origTriCount = mesh.indices.length / 3;
  const { priorGroups, triGroupIdx } = convBuildPriorFaceGroupMap(mesh, origTriCount);
  const capGroupId = priorGroups.length;

  let maxCoord = 1;
  for (let i = 0; i < mesh.positions.length; i++) {
    const p = mesh.positions[i];
    maxCoord = Math.max(maxCoord, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
  }
  const weldTol = Math.max(1e-6, maxCoord * 1e-6);
  const { points: weldedPts, remap } = weldPoints27(mesh.positions, weldTol);

  // Build welded soup preserving prior per-triangle face-group IDs and count triangles strictly above the cutting plane
  const flatP = new Float64Array(weldedPts.length * 3);
  for (let i = 0; i < weldedPts.length; i++) {
    flatP[3 * i] = weldedPts[i][0];
    flatP[3 * i + 1] = weldedPts[i][1];
    flatP[3 * i + 2] = weldedPts[i][2];
  }
  const flatI: number[] = [];
  const flatG: number[] = [];
  const tie = 2 * weldTol;
  let removed = 0;
  for (let t = 0; t < origTriCount; t++) {
    const a = remap[mesh.indices[t * 3]];
    const b = remap[mesh.indices[t * 3 + 1]];
    const c = remap[mesh.indices[t * 3 + 2]];
    const d0 = dot(n, weldedPts[a]) - planeD;
    const d1 = dot(n, weldedPts[b]) - planeD;
    const d2 = dot(n, weldedPts[c]) - planeD;
    if (d0 > tie && d1 > tie && d2 > tie) {
      removed++;
    }
    if (a === b || b === c || c === a) continue;
    if (convTriangleArea(weldedPts[a], weldedPts[b], weldedPts[c]) <= 1e-12) continue;
    flatI.push(a, b, c);
    flatG.push(triGroupIdx[t]);
  }

  const inputTopo = convAnalyzeMeshTopology(mesh.positions, mesh.indices);
  let split;
  try {
    split = splitSoup(
      { P: flatP, I: flatI, G: flatG },
      n,
      planeD,
      { weld: weldTol, cap: inputTopo.watertight ? 'below' : 'none', capGroup: capGroupId },
    );
  } catch {
    split = splitSoup(
      { P: flatP, I: flatI, G: flatG },
      n,
      planeD,
      { weld: weldTol, cap: 'none', capGroup: capGroupId },
    );
  }

  // Re-pack kept triangles grouped by prior face-group index, followed by cap triangles, dropping <= 1e-12 degenerates
  const belowTris = split.tris[0];
  const belowGroups = split.groups[0];
  const splitP = split.P;
  const pointOf = (vi: number): Point => [splitP[3 * vi], splitP[3 * vi + 1], splitP[3 * vi + 2]];

  const priorBuckets: Array<Array<readonly [number, number, number]>> = priorGroups.map(() => []);
  const capTris: Array<readonly [number, number, number]> = [];
  for (let t = 0; t < belowGroups.length; t++) {
    const a = belowTris[3 * t];
    const b = belowTris[3 * t + 1];
    const c = belowTris[3 * t + 2];
    if (a === b || b === c || c === a) continue;
    if (convTriangleArea(pointOf(a), pointOf(b), pointOf(c)) <= 1e-12) continue;
    const g = belowGroups[t];
    if (g === capGroupId) {
      capTris.push([a, b, c]);
    } else if (g >= 0 && g < priorBuckets.length) {
      priorBuckets[g].push([a, b, c]);
    } else if (priorBuckets.length > 0) {
      priorBuckets[0].push([a, b, c]);
    }
  }

  const outPos: Point[] = [];
  const outIdx: number[] = [];
  const vertRemap = new Int32Array(splitP.length / 3).fill(-1);
  const emitTri = (tri: readonly [number, number, number]): void => {
    for (let k = 0; k < 3; k++) {
      const vi = tri[k];
      let mapped = vertRemap[vi];
      if (mapped < 0) {
        mapped = outPos.length;
        vertRemap[vi] = mapped;
        outPos.push(pointOf(vi));
      }
      outIdx.push(mapped);
    }
  };

  const faceGroups: ConvergentAnalyticFaceGroup[] = [];
  let cursor = 0;
  for (let gi = 0; gi < priorGroups.length; gi++) {
    const bucket = priorBuckets[gi];
    if (bucket.length === 0) continue;
    for (const tri of bucket) emitTri(tri);
    faceGroups.push({
      ...priorGroups[gi],
      triangleStart: cursor,
      triangleCount: bucket.length,
    });
    cursor += bucket.length;
  }

  const capTriCount = capTris.length;
  const groupId = op.id ?? 'datum_cut_plane';
  if (capTriCount > 0) {
    for (const tri of capTris) emitTri(tri);
    faceGroups.push({
      groupId,
      source: 'analytic-feature',
      analyticKind: 'plane',
      origin: op.origin,
      axisOrNormal: n,
      triangleStart: cursor,
      triangleCount: capTriCount,
    });
  }

  const outTopo = convAnalyzeMeshTopology(outPos, outIdx);
  const analyticFaceGroupCount = faceGroups.filter((g) => g.source === 'analytic-feature').length;

  return {
    mesh: {
      id: `${mesh.id ?? 'scan'}_${groupId}`,
      positions: outPos,
      indices: outIdx,
      faceGroups,
    },
    watertight: outTopo.watertight,
    openBoundaryEdgeCount: outTopo.openBoundaryEdgeCount,
    analyticFaceGroupCount,
    removedTriangleCount: removed,
    addedTriangleCount: capTriCount,
  };
}
