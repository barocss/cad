// Convergent B-Rep x Mesh Modeling (#3498) — 3D Scan Mesh-to-Editable-B-Rep Reverse Engineering.
import { checkBrep, dot } from '@barocss/cad/plugin';
import {
  convBuildTriangleInfos,
  convCollectUniqueVertices,
  convFitCone,
  convFitCylinder,
  convFitPlane,
  convFitSphere,
  convFitTorus,
  convInputError,
  convValidateMesh,
  type FittedAnalyticPrimitive,
  type FittedConeParams,
  type FittedCylinderParams,
  type FittedSphereParams,
  type FittedTorusParams,
  type ScanTriangleMesh,
} from '../convergent-mesh-fit-internal.js';
import {
  convAnalyzeMeshTopology,
  convBuildBrepFromRegions,
  convBuildSurfaceForPrimitive,
  convReconstructWatertightSolid,
  type SegmentedMeshPrimitiveRegion,
} from '../convergent-mesh-solid-internal.js';
import type {
  MeshToBrepOptions,
  MeshToBrepResult,
  SynthesizedEditableFeature,
} from './types.js';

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
