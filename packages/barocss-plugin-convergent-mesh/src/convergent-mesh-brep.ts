// Convergent B-Rep x Mesh Modeling & 3D Scan Mesh-to-Editable-B-Rep Reverse Engineering (#3498):
// - 3D Scan Reverse Engineering (`meshToBrep`): normal-guided region growing + deterministic
//   RANSAC primitive segmentation (Plane, Cylinder, Cone, Sphere, Torus) + exact analytic NURBS
//   surface fitting + watertight B-Rep construction (`sewSolid` / `buildBrep`) + editable
//   parametric feature-tree synthesis (`Extrude`, `Revolve`, `Hole`).
// - Convergent B-Rep x Mesh Modeling (`applyConvergentMeshFeature`): direct precision engineering
//   operations (planar datum cut, cylindrical bolt hole, mounting boss) on dense triangle meshes
//   producing watertight convergent meshes with preserved analytic B-Rep face-group tags.


import {
  facetBoolean,
  facetBrepFromTriangles,
  type BrepCheckReport,
  type Point,
} from '@barocss/cad';
import {
  add,
  checkBrep,
  cross,
  dot,
  len,
  scale,
  splitSoup,
  sub,
  tessellateBrep,
  weldPoints27,
  type Brep,
} from '@barocss/cad/plugin';
import {
  convBuildTriangleInfos,
  convCollectUniqueVertices,
  convFitCone,
  convFitCylinder,
  convFitPlane,
  convFitSphere,
  convFitTorus,
  convInputError,
  convUnitSafe,
  convValidateMesh,
  type FittedAnalyticPrimitive,
  type FittedConeParams,
  type FittedCylinderParams,
  type FittedPlaneParams,
  type FittedSphereParams,
  type FittedTorusParams,
  type ReverseEngineeredPrimitiveKind,
  type ScanTriangleMesh,
} from './convergent-mesh-fit-internal.js';
import {
  convAnalyzeMeshTopology,
  convBuildAnalyticCylinderBrep,
  convBuildBrepFromRegions,
  convBuildSurfaceForPrimitive,
  convReconstructWatertightSolid,
  type SegmentedMeshPrimitiveRegion,
} from './convergent-mesh-solid-internal.js';

export type {
  FittedAnalyticPrimitive,
  FittedConeParams,
  FittedCylinderParams,
  FittedPlaneParams,
  FittedSphereParams,
  FittedTorusParams,
  ReverseEngineeredPrimitiveKind,
  ScanTriangleMesh,
  SegmentedMeshPrimitiveRegion,
};

export interface SynthesizedEditableFeature {
  readonly featureId: string;
  readonly kind: 'extrude' | 'revolve' | 'hole' | 'shell-patch';
  readonly sourceRegionIds: readonly string[];
  readonly parameters: Readonly<Record<string, number | string | boolean>>;
}

export interface MeshToBrepOptions {
  readonly id?: string;
  /** Target RMS fit tolerance in mm (default: 0.05 mm). */
  readonly distanceToleranceMM?: number;
  /** Max normal dihedral angle (deg) for planar region growing (default: 18 deg). */
  readonly normalAngleDeg?: number;
  /** Minimum triangles per segmented region (default: 2). */
  readonly minRegionTriangles?: number;
  /** Synthesize editable parametric feature tree (`Extrude`/`Revolve`/`Hole`) (default: true). */
  readonly synthesizeFeatureTree?: boolean;
}

export interface MeshToBrepResult {
  readonly brep: Brep;
  readonly strictCheck: BrepCheckReport;
  readonly regions: readonly SegmentedMeshPrimitiveRegion[];
  readonly overallRmsDeviationMM: number;
  readonly maxDeviationMM: number;
  readonly synthesizedFeatures: readonly SynthesizedEditableFeature[];
}

export interface ConvergentDatumPlaneCutOp {
  readonly kind: 'datum-plane-cut';
  readonly id?: string;
  /** Point on the cutting datum plane. */
  readonly origin: Point;
  /** Outward normal of the removed half-space (geometry on the negative side is kept). */
  readonly normal: Point;
}

export interface ConvergentCylindricalHoleOp {
  readonly kind: 'cylindrical-hole';
  readonly id?: string;
  readonly origin: Point;
  readonly axis: Point;
  readonly radius: number;
  readonly depth?: number;
  readonly radialSegments?: number;
}

export interface ConvergentMountingBossOp {
  readonly kind: 'mounting-boss';
  readonly id?: string;
  readonly origin: Point;
  readonly axis: Point;
  readonly radius: number;
  readonly height: number;
  readonly radialSegments?: number;
}

export type ConvergentFeatureOp =
  | ConvergentDatumPlaneCutOp
  | ConvergentCylindricalHoleOp
  | ConvergentMountingBossOp;

export interface ConvergentAnalyticFaceGroup {
  readonly groupId: string;
  readonly source: 'scan-mesh' | 'analytic-feature';
  readonly analyticKind?: 'plane' | 'cylinder';
  readonly origin?: Point;
  readonly axisOrNormal?: Point;
  readonly radius?: number;
  readonly triangleStart: number;
  readonly triangleCount: number;
}

export interface ConvergentTaggedMesh {
  readonly id: string;
  readonly positions: readonly Point[];
  readonly indices: readonly number[];
  readonly faceGroups: readonly ConvergentAnalyticFaceGroup[];
}

export interface ConvergentMeshFeatureResult {
  readonly mesh: ConvergentTaggedMesh;
  readonly watertight: boolean;
  readonly openBoundaryEdgeCount: number;
  readonly analyticFaceGroupCount: number;
  readonly removedTriangleCount: number;
  readonly addedTriangleCount: number;
}


/**
 * Reverse-engineers a 3D scan triangle mesh into segmented analytic primitives
 * (Plane, Cylinder, Cone, Sphere, Torus), fits exact NURBS B-Rep surfaces, validates with
 * `checkBrep({ strict: true })`, and synthesizes an editable parametric feature tree.
 */
export function meshToBrep(
  mesh: ScanTriangleMesh,
  options?: MeshToBrepOptions,
): MeshToBrepResult {
  convValidateMesh(mesh);
  const id = (options?.id ?? mesh.id ?? 'scan_brep').replace(/[^A-Za-z0-9_-]/g, '_');
  if (
    options?.distanceToleranceMM !== undefined
    && (!Number.isFinite(options.distanceToleranceMM) || options.distanceToleranceMM <= 0)
  ) {
    throw convInputError(`distanceToleranceMM must be a positive finite number (got ${options.distanceToleranceMM})`);
  }
  if (
    options?.normalAngleDeg !== undefined
    && (!Number.isFinite(options.normalAngleDeg) || options.normalAngleDeg <= 0 || options.normalAngleDeg >= 180)
  ) {
    throw convInputError(`normalAngleDeg must be a finite angle in (0, 180) (got ${options.normalAngleDeg})`);
  }
  if (
    options?.minRegionTriangles !== undefined
    && (!Number.isInteger(options.minRegionTriangles) || options.minRegionTriangles < 1)
  ) {
    throw convInputError(`minRegionTriangles must be a positive integer (got ${options.minRegionTriangles})`);
  }
  const distTol = options?.distanceToleranceMM ?? 0.05;
  const normalAngleDeg = options?.normalAngleDeg ?? 18;
  const minRegionTris = options?.minRegionTriangles ?? 2;
  const synthesizeTree = options?.synthesizeFeatureTree ?? true;

  const { tris, adj } = convBuildTriangleInfos(mesh);
  const cosPlaneThresh = Math.cos((Math.min(normalAngleDeg, 6) * Math.PI) / 180);
  const cosCurvedThresh = Math.cos((55 * Math.PI) / 180);

  // Step 1: First extract planar clusters via tight normal-guided region growing
  const assigned = new Uint8Array(tris.length);
  const rawClusters: Array<{
    readonly triIndices: number[];
    readonly preferPlane: boolean;
    readonly isResidual: boolean;
  }> = [];

  for (let seed = 0; seed < tris.length; seed++) {
    if (assigned[seed]) continue;
    const queue = [seed];
    const cluster: number[] = [];
    assigned[seed] = 1;
    const seedNormal = tris[seed].normal;
    while (queue.length > 0) {
      const cur = queue.pop()!;
      cluster.push(cur);
      const nbs = adj[cur];
      for (let k = 0; k < nbs.length; k++) {
        const nb = nbs[k];
        if (assigned[nb]) continue;
        if (dot(tris[nb].normal, seedNormal) >= cosPlaneThresh) {
          assigned[nb] = 1;
          queue.push(nb);
        }
      }
    }
    if (cluster.length >= minRegionTris) {
      const pts = convCollectUniqueVertices(mesh, cluster);
      const planeFit = convFitPlane(pts, tris, cluster);
      // Reject tiny facet strips that smoothly transition into curved neighbors (e.g. cylinder/sphere facets)
      const clusterSet = new Set(cluster);
      let hasSmoothCurvedNeighbor = false;
      for (let i = 0; i < cluster.length && !hasSmoothCurvedNeighbor; i++) {
        const cur = cluster[i];
        const nbs = adj[cur];
        for (let k = 0; k < nbs.length; k++) {
          const nb = nbs[k];
          if (clusterSet.has(nb)) continue;
          const d = dot(tris[cur].normal, tris[nb].normal);
          if (d > Math.cos((35 * Math.PI) / 180) && d < Math.cos((0.5 * Math.PI) / 180)) {
            hasSmoothCurvedNeighbor = true;
            break;
          }
        }
      }
      if (planeFit.rms <= distTol * 2 && !hasSmoothCurvedNeighbor) {
        rawClusters.push({ triIndices: cluster, preferPlane: true, isResidual: false });
        continue;
      }
    }
    // Release triangles for curved-surface region growing
    for (let i = 0; i < cluster.length; i++) assigned[cluster[i]] = 0;
  }

  // Step 2: Group remaining curved triangles with looser dihedral threshold;
  // preserve below-minRegionTriangles clusters as residual mesh patches instead of silently dropping them (#3814)
  const residualClusters: number[][] = [];
  for (let seed = 0; seed < tris.length; seed++) {
    if (assigned[seed]) continue;
    const queue = [seed];
    const cluster: number[] = [];
    assigned[seed] = 1;
    while (queue.length > 0) {
      const cur = queue.pop()!;
      cluster.push(cur);
      const nbs = adj[cur];
      for (let k = 0; k < nbs.length; k++) {
        const nb = nbs[k];
        if (assigned[nb]) continue;
        if (dot(tris[cur].normal, tris[nb].normal) >= cosCurvedThresh) {
          assigned[nb] = 1;
          queue.push(nb);
        }
      }
    }
    if (cluster.length >= minRegionTris) {
      rawClusters.push({ triIndices: cluster, preferPlane: false, isResidual: false });
    } else {
      residualClusters.push(cluster);
    }
  }

  for (let ri = 0; ri < residualClusters.length; ri++) {
    rawClusters.push({ triIndices: residualClusters[ri], preferPlane: false, isResidual: true });
  }

  if (rawClusters.length === 0) {
    rawClusters.push({
      triIndices: Array.from({ length: tris.length }, (_, i) => i),
      preferPlane: false,
      isResidual: false,
    });
  }

  // Step 3: Fit analytic primitives (Plane, Cylinder, Sphere, Cone) and pick minimum RMS model
  const regions: SegmentedMeshPrimitiveRegion[] = [];
  const residualRegionIds = new Set<string>();
  let weightedSqSum = 0;
  let totalPts = 0;
  let globalMaxDev = 0;

  for (let ci = 0; ci < rawClusters.length; ci++) {
    const cl = rawClusters[ci];
    const pts = convCollectUniqueVertices(mesh, cl.triIndices);
    const planeFit = convFitPlane(pts, tris, cl.triIndices);

    let bestPrim: FittedAnalyticPrimitive = planeFit.params;
    let bestRms = planeFit.rms;
    let bestMax = planeFit.maxDev;

    if (!cl.preferPlane || bestRms > distTol) {
      const cylFit = convFitCylinder(pts, tris, cl.triIndices);
      if (cylFit && cylFit.rms < bestRms * 0.85) {
        bestPrim = cylFit.params;
        bestRms = cylFit.rms;
        bestMax = cylFit.maxDev;
      }
      const sphFit = convFitSphere(pts, tris, cl.triIndices);
      if (
        sphFit
        && sphFit.rms < bestRms * 0.85
        && !(bestPrim.kind === 'cylinder' && bestRms <= 1e-9)
      ) {
        bestPrim = sphFit.params;
        bestRms = sphFit.rms;
        bestMax = sphFit.maxDev;
      }
      const coneFit = convFitCone(pts, tris, cl.triIndices);
      if (coneFit && coneFit.rms < bestRms * 0.85) {
        bestPrim = coneFit.params;
        bestRms = coneFit.rms;
        bestMax = coneFit.maxDev;
      }
      const torusFit = convFitTorus(pts, tris, cl.triIndices);
      if (torusFit && torusFit.rms < bestRms * 0.85) {
        bestPrim = torusFit.params;
        bestRms = torusFit.rms;
        bestMax = torusFit.maxDev;
      }
    }

    const regionId = cl.isResidual
      ? `${id}_reg_${ci}_residual_patch`
      : `${id}_reg_${ci}_${bestPrim.kind}`;
    if (cl.isResidual) residualRegionIds.add(regionId);
    const surface = convBuildSurfaceForPrimitive(regionId, bestPrim);
    regions.push({
      regionId,
      primitive: bestPrim,
      triangleIndices: cl.triIndices,
      vertexCount: pts.length,
      rmsDeviationMM: bestRms,
      maxDeviationMM: bestMax,
      surface,
    });

    weightedSqSum += bestRms * bestRms * pts.length;
    totalPts += pts.length;
    if (bestMax > globalMaxDev) globalMaxDev = bestMax;
  }

  let brep = convBuildBrepFromRegions(id, regions);
  let strictCheck = checkBrep(brep, { strict: true });

  // For watertight solid input meshes where region-by-region sheet construction did not already
  // yield a single closed analytic shell (e.g. plane-cut partial torus #4401 or multi-face gears #4211),
  // reconstruct a single watertight closed solid B-Rep whose volume faithfully matches the scan mesh.
  const topo = convAnalyzeMeshTopology(mesh.positions, mesh.indices);
  if (topo.watertight) {
    const solidBrep = convReconstructWatertightSolid(id, mesh, regions, tris, residualRegionIds);
    if (solidBrep) {
      const solidCheck = checkBrep(solidBrep, { strict: true });
      if (
        solidCheck.valid
        && solidBrep.bodies.length >= 1
        && solidBrep.bodies.every((b) => b.kind === 'solid')
        && solidBrep.shells.length >= 1
        && solidBrep.shells.every((s) => s.closed)
      ) {
        brep = solidBrep;
        strictCheck = solidCheck;
      }
    }
  }

  // Step 4: Synthesize editable parametric feature tree
  const synthesizedFeatures: SynthesizedEditableFeature[] = [];
  if (synthesizeTree) {
    const analyticRegions = regions.filter((r) => !residualRegionIds.has(r.regionId));
    const residualRegions = regions.filter((r) => residualRegionIds.has(r.regionId));
    const planeRegs = analyticRegions.filter((r) => r.primitive.kind === 'plane');
    const cylRegs = analyticRegions.filter((r) => r.primitive.kind === 'cylinder');
    const sphRegs = analyticRegions.filter((r) => r.primitive.kind === 'sphere');
    const coneRegs = analyticRegions.filter((r) => r.primitive.kind === 'cone');
    const torusRegs = analyticRegions.filter((r) => r.primitive.kind === 'torus');

    if (planeRegs.length >= 6) {
      synthesizedFeatures.push({
        featureId: `${id}_feat_base_extrude`,
        kind: 'extrude',
        sourceRegionIds: planeRegs.map((r) => r.regionId),
        parameters: { faceCount: planeRegs.length },
      });
    }
    for (let i = 0; i < cylRegs.length; i++) {
      const p = cylRegs[i].primitive as FittedCylinderParams;
      synthesizedFeatures.push({
        featureId: `${id}_feat_${p.isConcaveBore ? 'hole' : 'cyl_extrude'}_${i}`,
        kind: p.isConcaveBore ? 'hole' : 'extrude',
        sourceRegionIds: [cylRegs[i].regionId],
        parameters: {
          diameterMM: Number((p.radius * 2).toFixed(4)),
          depthMM: Number((p.maxHeight - p.minHeight).toFixed(4)),
          isThroughBore: p.isConcaveBore,
        },
      });
    }
    for (let i = 0; i < sphRegs.length; i++) {
      const p = sphRegs[i].primitive as FittedSphereParams;
      synthesizedFeatures.push({
        featureId: `${id}_feat_revolve_sphere_${i}`,
        kind: 'revolve',
        sourceRegionIds: [sphRegs[i].regionId],
        parameters: { radiusMM: Number(p.radius.toFixed(4)), sweepDeg: 360 },
      });
    }
    for (let i = 0; i < coneRegs.length; i++) {
      const p = coneRegs[i].primitive as FittedConeParams;
      synthesizedFeatures.push({
        featureId: `${id}_feat_revolve_cone_${i}`,
        kind: 'revolve',
        sourceRegionIds: [coneRegs[i].regionId],
        parameters: {
          halfAngleDeg: Number(((p.halfAngleRad * 180) / Math.PI).toFixed(4)),
          heightMM: Number((p.maxHeight - p.minHeight).toFixed(4)),
        },
      });
    }
    for (let i = 0; i < torusRegs.length; i++) {
      const p = torusRegs[i].primitive as FittedTorusParams;
      synthesizedFeatures.push({
        featureId: `${id}_feat_revolve_torus_${i}`,
        kind: 'revolve',
        sourceRegionIds: [torusRegs[i].regionId],
        parameters: {
          majorRadiusMM: Number(p.majorRadius.toFixed(4)),
          minorRadiusMM: Number(p.minorRadius.toFixed(4)),
          sweepDeg: p.uRange ? Number((((p.uRange[1] - p.uRange[0]) * 180) / Math.PI).toFixed(2)) : 360,
        },
      });
    }
    if (residualRegions.length > 0) {
      synthesizedFeatures.push({
        featureId: `${id}_feat_residual_shell_patch`,
        kind: 'shell-patch',
        sourceRegionIds: residualRegions.map((r) => r.regionId),
        parameters: {
          patchCount: residualRegions.length,
          triangleCount: residualRegions.reduce((sum, r) => sum + r.triangleIndices.length, 0),
        },
      });
    }
  }

  return {
    brep,
    strictCheck,
    regions,
    overallRmsDeviationMM: totalPts > 0 ? Math.sqrt(weightedSqSum / totalPts) : 0,
    maxDeviationMM: globalMaxDev,
    synthesizedFeatures,
  };
}

function convTriangleArea(p0: Point, p1: Point, p2: Point): number {
  return 0.5 * len(cross(sub(p1, p0), sub(p2, p0)));
}

function convAssertFiniteVec3(v: readonly number[] | undefined, label: string): void {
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

function convAssertNonZeroFiniteVec3(v: readonly number[] | undefined, label: string): void {
  convAssertFiniteVec3(v, label);
  const len = Math.hypot(v![0], v![1], v![2]);
  if (!Number.isFinite(len) || len <= 1e-12) {
    throw convInputError(`${label} must be a non-zero finite 3D vector`);
  }
}

function convBuildPriorFaceGroupMap(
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

function convApplyDatumPlaneCut(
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
