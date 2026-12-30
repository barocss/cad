// Convergent B-Rep x Mesh Modeling (#3498) — Mounting Boss, Cylindrical Hole & Feature Dispatcher.
import { facetBoolean, facetBrepFromTriangles, type Point } from '@barocss/cad';
import { add, scale, tessellateBrep, weldPoints27 } from '@barocss/cad/plugin';
import {
  convInputError,
  convUnitSafe,
  convValidateMesh,
  type ScanTriangleMesh,
} from '../convergent-mesh-fit-internal.js';
import {
  convAnalyzeMeshTopology,
  convBuildAnalyticCylinderBrep,
} from '../convergent-mesh-solid-internal.js';
import type {
  ConvergentAnalyticFaceGroup,
  ConvergentCylindricalHoleOp,
  ConvergentFeatureOp,
  ConvergentMeshFeatureResult,
  ConvergentMountingBossOp,
} from './types.js';
import {
  convAssertFiniteVec3,
  convAssertNonZeroFiniteVec3,
  convBuildPriorFaceGroupMap,
  convTriangleArea,
} from './convergent-helpers.js';
import { convApplyDatumPlaneCut } from './datum-plane-cut.js';

function convApplyMountingBossOrHole(
  mesh: ScanTriangleMesh,
  op: ConvergentMountingBossOp | ConvergentCylindricalHoleOp,
): ConvergentMeshFeatureResult {
  convAssertFiniteVec3(op.origin, `${op.kind} origin`);
  convAssertNonZeroFiniteVec3(op.axis, `${op.kind} axis`);
  if (!Number.isFinite(op.radius) || !(op.radius > 0)) {
    throw convInputError(`${op.kind} radius must be a positive finite number, got ${op.radius}`);
  }
  const height = op.kind === 'mounting-boss' ? op.height : (op.depth ?? 20);
  if (!Number.isFinite(height) || !(height > 0)) {
    throw convInputError(`${op.kind} height/depth must be a positive finite number, got ${height}`);
  }
  if (
    op.radialSegments !== undefined
    && (!Number.isInteger(op.radialSegments) || op.radialSegments < 3 || op.radialSegments > 512)
  ) {
    throw convInputError(`${op.kind} radialSegments must be an integer in [3, 512], got ${op.radialSegments}`);
  }
  const segs = Math.max(12, Math.min(128, op.radialSegments ?? 24));
  const segsPerQuarter = Math.max(3, Math.round(segs / 4));
  const axis = convUnitSafe(op.axis);
  const topCenter: Point = add(op.origin, scale(axis, height));
  const groupId = op.id ?? op.kind;
  const origTriCount = mesh.indices.length / 3;
  const { priorGroups, triGroupIdx } = convBuildPriorFaceGroupMap(mesh, origTriCount);

  // Build watertight facet B-Rep from input scan mesh, preserving prior face-group indices
  let maxCoord = 1;
  for (let i = 0; i < mesh.positions.length; i++) {
    const p = mesh.positions[i];
    maxCoord = Math.max(maxCoord, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
  }
  const weldTol = Math.max(1e-6, maxCoord * 1e-6);
  const flatPos = new Float64Array(mesh.positions.length * 3);
  for (let i = 0; i < mesh.positions.length; i++) {
    flatPos[3 * i] = mesh.positions[i][0];
    flatPos[3 * i + 1] = mesh.positions[i][1];
    flatPos[3 * i + 2] = mesh.positions[i][2];
  }
  const scanBrep = facetBrepFromTriangles(flatPos, mesh.indices, {
    id: `${mesh.id ?? 'scan'}_src`,
    maximumTriangles: Infinity,
    weldDistance: weldTol,
    groups: triGroupIdx,
    groupName: (g) => `__conv_grp_${g}__`,
  });

  // Build exact analytic cylinder tool and run real mesh-analytic Boolean (union or difference)
  const toolBrep = convBuildAnalyticCylinderBrep(`${groupId}_tool`, op.origin, axis, op.radius, height);
  const boolOp = op.kind === 'mounting-boss' ? 'union' : 'difference';
  const resultBrep = facetBoolean(scanBrep, toolBrep, boolOp, {
    id: `${mesh.id ?? 'scan'}_${groupId}`,
    segmentsPerQuarter: segsPerQuarter,
  });

  // Extract unified watertight triangle soup preserving prior groups + new analytic cylinder/cap face groups
  const rawPos: Point[] = [];
  const priorBuckets: Array<Array<readonly [number, number, number]>> = priorGroups.map(() => []);
  const cylTris: Array<readonly [number, number, number]> = [];
  const capTris: Array<readonly [number, number, number]> = [];

  const appendFaceSoup = (
    positions: ArrayLike<number>,
    indices: ArrayLike<number>,
    reversed: boolean,
    target: Array<readonly [number, number, number]>,
  ): void => {
    const base = rawPos.length;
    for (let i = 0; i < positions.length; i += 3) {
      rawPos.push([positions[i], positions[i + 1], positions[i + 2]]);
    }
    for (let i = 0; i < indices.length; i += 3) {
      const a = base + indices[i];
      const b = base + indices[reversed ? i + 2 : i + 1];
      const c = base + indices[reversed ? i + 1 : i + 2];
      if (convTriangleArea(rawPos[a], rawPos[b], rawPos[c]) <= 1e-12) continue;
      target.push([a, b, c]);
    }
  };

  // Tessellate any exact analytic faces in resultBrep in one pass
  const analyticFaces = resultBrep.faces.filter((f) => f.surface.kind !== 'facets');
  const analyticTessByFace = new Map<string, { positions: Float64Array; indices: Uint32Array }>();
  if (analyticFaces.length > 0) {
    const tess = tessellateBrep(resultBrep, { segmentsPerQuarter: segsPerQuarter });
    for (const mf of tess.faces) {
      analyticTessByFace.set(mf.faceId, {
        positions: tess.positions,
        indices: tess.indices.subarray(mf.indexOffset, mf.indexOffset + mf.indexCount),
      });
    }
  }

  for (const face of resultBrep.faces) {
    const fname = face.name ?? face.id;
    const isCyl = fname.includes('tool_cylinder');
    const isCap = fname.includes('tool_cap');
    let target: Array<readonly [number, number, number]>;
    if (isCyl) {
      target = cylTris;
    } else if (isCap) {
      target = capTris;
    } else {
      const m = /__conv_grp_(\d+)__/.exec(fname);
      const gi = m ? Number(m[1]) : 0;
      target = gi >= 0 && gi < priorBuckets.length ? priorBuckets[gi] : priorBuckets[0];
    }
    if (face.surface.kind === 'facets') {
      const fp = face.surface;
      appendFaceSoup(fp.positions, fp.indices, face.sense === 'reversed', target);
    } else {
      const td = analyticTessByFace.get(face.id);
      if (td) {
        appendFaceSoup(td.positions, td.indices, false, target);
      }
    }
  }

  // Weld coincident boundary vertices across scan/analytic seams via shared 27-neighbor welder
  const { points: weldedPts, remap } = weldPoints27(rawPos, Math.max(1e-5, weldTol));
  const outPos: Point[] = [];
  const outIdx: number[] = [];
  const compactMap = new Int32Array(weldedPts.length).fill(-1);
  const emitGroup = (tris: readonly (readonly [number, number, number])[]): number => {
    let count = 0;
    for (const tri of tris) {
      const a = remap[tri[0]];
      const b = remap[tri[1]];
      const c = remap[tri[2]];
      if (a === b || b === c || c === a) continue;
      if (convTriangleArea(weldedPts[a], weldedPts[b], weldedPts[c]) <= 1e-12) continue;
      const vs = [a, b, c];
      for (let k = 0; k < 3; k++) {
        let m = compactMap[vs[k]];
        if (m < 0) {
          m = outPos.length;
          compactMap[vs[k]] = m;
          outPos.push(weldedPts[vs[k]]);
        }
        outIdx.push(m);
      }
      count++;
    }
    return count;
  };

  const faceGroups: ConvergentAnalyticFaceGroup[] = [];
  let cursor = 0;
  let keptPriorTriCount = 0;
  for (let gi = 0; gi < priorGroups.length; gi++) {
    const count = emitGroup(priorBuckets[gi]);
    if (count === 0) continue;
    faceGroups.push({
      ...priorGroups[gi],
      triangleStart: cursor,
      triangleCount: count,
    });
    cursor += count;
    keptPriorTriCount += count;
  }

  const cylStart = cursor;
  const cylTriCount = emitGroup(cylTris);
  cursor += cylTriCount;
  const capStart = cursor;
  const capTriCount = emitGroup(capTris);

  const outTopo = convAnalyzeMeshTopology(outPos, outIdx);
  if (cylTriCount > 0) {
    faceGroups.push({
      groupId: `${groupId}_cylinder`,
      source: 'analytic-feature',
      analyticKind: 'cylinder',
      origin: op.origin,
      axisOrNormal: axis,
      radius: op.radius,
      triangleStart: cylStart,
      triangleCount: cylTriCount,
    });
  }
  if (capTriCount > 0) {
    faceGroups.push({
      groupId: `${groupId}_caps`,
      source: 'analytic-feature',
      analyticKind: 'plane',
      origin: topCenter,
      axisOrNormal: axis,
      triangleStart: capStart,
      triangleCount: capTriCount,
    });
  }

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
    removedTriangleCount: Math.max(0, origTriCount - keptPriorTriCount),
    addedTriangleCount: cylTriCount + capTriCount,
  };
}

/**
 * Applies a precision analytic B-Rep engineering feature (planar datum cut, cylindrical bolt hole,
 * or mounting boss) directly onto a 3D scan triangle mesh while keeping watertight topology and
 * tagging the new faces with exact analytic surface metadata (Convergent B-Rep x Mesh workflow).
 */
export function applyConvergentMeshFeature(
  mesh: ScanTriangleMesh,
  op: ConvergentFeatureOp,
): ConvergentMeshFeatureResult {
  convValidateMesh(mesh);
  if (!op || !op.kind) {
    throw convInputError('operation kind is required');
  }
  if (op.kind === 'datum-plane-cut') {
    return convApplyDatumPlaneCut(mesh, op);
  }
  if (op.kind === 'mounting-boss' || op.kind === 'cylindrical-hole') {
    return convApplyMountingBossOrHole(mesh, op);
  }
  throw convInputError(`Unsupported convergent mesh feature kind "${String((op as { kind?: unknown }).kind)}"`);
}
