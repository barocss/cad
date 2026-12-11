/**
 * EXPERIMENTAL (G25): GPU compute for analyses — the kernel's triangle hierarchy packed for WGSL, with a CPU mirror of its
 * queries. It may change without a version bump; no docs page yet.
 */
export { BVH_NODE_WORDS, BVH_STACK, BVH_TRIANGLE_WORDS, f32Down, f32Up, packBvh, packedNearestDistance2, packedRayHit, type PackedBvh } from './bvhPack.js';
export { WALL_THICKNESS_WGSL, cpuWallThickness, gpuWallThickness, wallRays, type WallRays, type WallThickness } from './thickness.js';
export { runCompute, type ComputeDevice, type ComputeJob } from './dispatch.js';
export { BVH_WGSL, NO_SKIP } from './bvhWgsl.js';
export { ACCESS_DIRECTIONS, ACCESS_WGSL, accessByTriangle, accessSampleSet, cpuAccessMasks, gpuAccessMasks, type AccessSamples } from './access.js';
export { CLEARANCE_WGSL, clearanceCentroids, cpuClearance, gpuClearance, type ClearanceResult } from './clearance.js';
export { UNDERCUT_WGSL, cpuUndercut, extractPartingLineEdges, gpuUndercut, undercutSamples, type PartingLineEdges, type PartingLineMode, type UndercutClass, type UndercutResult, type UndercutSamples } from './undercut.js';
export {
  runDfmAnalysisPipeline,
  wallThicknessColorRgb,
  type DfmMeshInput,
  type DfmPipelineOptions,
  type DfmWallThicknessSummary,
  type DfmMoldDraftSummary,
  type DfmOverallStatus,
  type DfmAnalysisReport,
} from './dfm-pipeline.js';
export {
  SPEED_OF_LIGHT_M_PER_S,
  VACUUM_PERMITTIVITY,
  VACUUM_PERMEABILITY,
  FREE_SPACE_IMPEDANCE_OHM,
  FDTD_UPDATE_H_WGSL,
  FDTD_UPDATE_E_WGSL,
  runFdtdEmiSimulation,
  estimatePatchAntennaResonance,
  computeAntennaRadiationPattern,
  type FdtdWallRectMM,
  type FdtdSlotAperture,
  type FdtdEnclosureSpec,
  type FdtdEmiInput,
  type FdtdLeakageHotspot,
  type FdtdEmiResult,
  type PatchAntennaSpec,
  type PatchAntennaResonanceResult,
  type AntennaRadiation3DSample,
  type AntennaRadiation3DResult,
} from './fdtd-emi.js';
export {
  OPTICAL_MATERIALS,
  SPECTRAL_OPTICS_WGSL,
  evaluateSellmeierIor,
  wavelengthNmToLinearRgb,
  intersectAsphericSurface,
  refractOpticalRay,
  traceOpticalSystem,
  traceAcrylicLightGuide,
  type OpticalVec3,
  type OpticalMaterialName,
  type SellmeierCoefficients,
  type OpticalSurfaceSpec,
  type OpticalTraceOptions,
  type OpticalRayPath,
  type OpticalSpotPoint,
  type WavelengthFocusStats,
  type OpticalSystemTraceResult,
  type AcrylicLightGuideSpec,
  type AcrylicLightGuideResult,
} from './spectral-optics.js';
export {
  LBM_D3Q19_STEP_WGSL,
  LBM_RK4_STREAMLINE_WGSL,
  traceLbmStreamlinesRk4,
  runLbmThermalCfdSimulation,
  type LbmHeatsinkDuctInput,
  type LbmStreamlinePoint,
  type LbmStreamline,
  type LbmThermalCfdResult,
} from './lbm-thermal-cfd.js';
export {
  NVH_MODAL_DEFORM_WGSL,
  NVH_RAYLEIGH_ACOUSTICS_WGSL,
  analyticalShellEigenfrequencyHz,
  solveMotorHousingModalAnalysis,
  computeModalFrfAndResonance,
  evaluateRayleighAcousticField,
  type MotorHousingModalSpec,
  type StructuralEigenmode,
  type MotorHousingModalResult,
  type FrfExcitationSource,
  type FrfResonanceAlert,
  type ModalFrfResult,
  type RayleighAcousticFieldResult,
} from './nvh-modal-acoustics.js';
export {
  FDTD_ACCUMULATE_RMS_WGSL,
  LBM_D2Q9_COLLIDE_WGSL,
  LBM_D2Q9_STREAM_WGSL,
  LBM_CHT_THERMAL_STEP_WGSL,
  FEA_GATHER_NODAL_WGSL,
  requestComputeGpuDevice,
  runFdtdEmiWebGpu,
  runLbmThermalCfdWebGpu,
  evaluateRayleighAcousticFieldWebGpu,
  executeStructuralFeaGpu,
  runStructuralFeaWebGpu,
  benchmarkWebGpuMultiphysicsParity,
  type ComputeExecutionBackend,
  type WebGpuComputeExecutionMeta,
  type FdtdEmiWebGpuResult,
  type LbmThermalCfdWebGpuResult,
  type RayleighAcousticWebGpuResult,
  type StructuralFeaElementKind,
  type StructuralFeaGpuSystemInput,
  type StructuralFeaGpuSolveResult,
  type StructuralFeaCaeAdapter,
  type StructuralFeaWebGpuResult,
  type WebGpuParityEntry,
  type WebGpuMultiphysicsBenchmarkResult,
  type MultiphysicsGpuBuffer,
  type MultiphysicsGpuComputePass,
  type MultiphysicsGpuCommandEncoder,
  type MultiphysicsGpuDevice,
} from './webgpu-multiphysics-executor.js';
