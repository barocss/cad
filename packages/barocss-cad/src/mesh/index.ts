// Public triangle and facet mesh subpath (`@barocss/cad/mesh`): mesh import, BVH queries, repair, decimation, and facet booleans.
export { brepFromTriangles, readObj, readStl, meshBrepError, isMeshBrepError, type MeshBrepOptions } from './mesh-brep.js';
export { facetBrepFromTriangles, facetBrepsFromTriangles, facetPieces, type FacetBrepOptions } from './facet-brep.js';
export { facetArea, facetPlane, facetVectorArea } from './facet-patch.js';
export { classifyPointInFacets, facetBvh, type FacetBvh, type FacetPointClass } from './facet-bvh.js';
export { splitFacetBrep, type FacetSplitOptions, type FacetSplitResult } from './facet-split.js';
export { facetBoolean, facetBooleanError, isFacetBooleanError, type FacetBooleanOptions } from './facet-boolean.js';
export { decimateMesh, type DecimateOptions, type DecimateReport, type DecimateResult } from './mesh-decimate.js';
export { meshDistance, type MeshDistance } from './mesh-distance.js';
export { triangleBvh, rayHit, nearestDistance2, pointTriangleDistance2, closestPointOnTriangle, type TriangleBvh, type TriangleBvhOptions } from './triangle-bvh.js';
export { meshClearance, type MeshClearance, type MeshClearanceOptions } from './mesh-clearance.js';
export { voxelInsideFlags, voxelDepth, marchingTetrahedra, voxelNode, VOXEL_CORNERS, VOXEL_TETRAHEDRA, type VoxelField, type VoxelPoint } from './voxel-field.js';
export {
  DEFAULT_REPAIR, MESH_DEFECT_POSITION_CAP, diagnoseMesh, repairMesh, selfIntersections,
  type MeshDefectKind, type MeshDefectSummary, type MeshDiagnosis, type MeshHole,
  type MeshRepairReport, type MeshRepairResult, type MeshRepairStageName, type MeshRepairSteps,
} from './mesh-repair.js';
export {
  QUAD_GATE_BLOCKING_DEFECTS, QUAD_GATE_WARNING_DEFECTS,
  evaluateQuadQualityGate, pairTrianglesToQuads, measureQuadConversionQuality, runQuadConversionWithGate,
  type QuadFaceMesh, type QuadConversionQuality, type QuadRepairProposal, type QuadQualityGateEvaluation,
  type QuadGateOptions, type QuadGateBlockedResult, type QuadGateBlockedAfterRepairResult,
  type QuadGateConvertedResult, type QuadGateResult,
} from './quad-quality-gate.js';
export {
  convertMeshToQuadCage,
  type MeshQuadSymmetryOption, type MeshToQuadCageOptions, type MeshQuadCageData,
  type MeshToQuadCageReport, type MeshToQuadCageResult,
} from './mesh-to-quad-cage.js';
export {
  convertMeshToCad,
  meshConvert,
  mesh,
  type MeshToCadInput, type ConvertMeshToCadOptions, type RecognizedPrimitiveKind,
  type RecognizedFaceReport, type UnrecognizedMeshCluster, type MeshToCadReport, type MeshToCadResult,
  type MeshConvertReport,
} from './mesh-to-cad.js';
export {
  fitCurvesToMeshSection,
  type MeshSectionPlaneSpec, type MeshSectionPlaneInput, type NumericCadPartSketchPlane,
  type FitMeshSectionOptions, type MeshSectionFittedLoop, type MeshSectionRegion, type MeshSectionFitResult,
} from './mesh-section-fit.js';
export {
  buildPointCloudOctree,
  computePointCloudBounds,
  computePointCloudFilterMask,
  downsamplePointCloudIndices,
  queryNearestToPoint,
  queryPointsWithinRadius,
  queryRayPointCloud,
  queryScreenPointCloud,
  resolveScalarChannel,
  samplePointCloudColormap,
  buildPointCloudDisplayBuffers,
  type PointCloudVec3,
  type PointCloudBounds,
  type PointCloudColorMode,
  type PointCloudColormap,
  type PointCloudAxis,
  type PointCloudScalarChannel,
  type PointCloudDataLike,
  type PointCloudOctreeOptions,
  type PointCloudOctree,
  type PointCloudNearestHit,
  type PointCloudRayHit,
  type PointCloudScreenHit,
  type PointCloudDisplayOptions,
  type PointCloudDisplayBuffers,
} from './point-cloud-spatial.js';

export {
  expandBits10,
  encodeMorton30,
  sortMorton30InPlace,
  buildMortonLbvh,
  buildMortonLbvhFromBounds,
  pointTriangleDistSqScalar,
  kernel12RayTriangle,
  kernel12RayTriangleFast,
  countLbvhRayCrossingsKernel12,
  cleanupTopologyFromFirstNewVert,
  type MortonLbvh,
  type MortonLbvhOptions,
  type Kernel12Provenance,
  type Kernel12RayResult,
  type LocalTopologyCleanupOptions,
  type LocalTopologyCleanupResult,
} from './morton-lbvh.js';
