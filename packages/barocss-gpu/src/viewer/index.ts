export { Viewer, Mesh, Geometry, ImageTexture, ViewerError, createViewer, clipBox, packColorMap, FRAME_PASSES } from './viewer.js';
export {
  detectGpuCapabilities,
  probeGpuCapabilities,
  type GpuRecommendedBackend,
  type GpuAdapterLimitsSummary,
  type GpuCapabilities,
  type GpuCapabilityEnvironment,
  type ProbeGpuCapabilitiesOptions,
} from './capabilities.js';
export type { Material, ShaderMaterial, AddMeshOptions, CapHatch, CapHatchPattern, ClipPlane, ColorMap, InstancesInput, TextureSource, TextureOptions, ViewerOptions, DeviceLostInfo, ViewerResourceStats, ViewerPipelineStats, BackgroundInput, GridOptions, RenderStyle, SurfaceAnalysisMode, SurfaceAnalysisAxis, SurfaceAnalysisPullAxis, SurfaceAnalysisCurvatureMetric, SurfaceAnalysisOptions, PickHit, LineHit, PointHit, TextLabel, FrameStats, FramePass, MeshCost } from './viewer.js';
export { Camera } from './camera.js';
export type { CameraState, Projection, Ray } from './camera.js';
export { OrbitControls, orbit, pan, zoom } from './controls.js';
export type { OrbitOptions } from './controls.js';
export type { GeometryInput } from './geometry.js';
export { capHatchAxes } from './geometry.js';
export type { Light, DirectionalLight, PointLight, SpotLight, Environment, DepthOfFieldOptions, LegacyDepthOfFieldOptions, ApertureDepthOfFieldOptions, Color, ColorGrading, Vignette } from './lights.js';
export { whiteBalance, resolveApertureDepthOfField } from './lights.js';
export {
  SURFACE_FINISHES,
  PROCEDURAL_SURFACE_FINISHES,
  DEFAULT_PROCEDURAL_FINISH_SCALE,
  DEFAULT_PROCEDURAL_FINISH_STRENGTH,
  type SurfaceFinish,
  type SurfaceFinishKind,
  type ProceduralSurfaceFinish,
} from './scene.js';
export { STUDIO_ENVIRONMENTS, studioEnvironment, studioEnvironmentHdr, encodeRgba16Float, floatToHalf, type StudioEnvironment, type StudioHdrEnvironment } from './studio-env.js';
export { productGroundShadow, type ProductGroundShadowOptions, type ProductGroundShadowSpec } from './product-ground.js';
export type { Box3 } from './bounds.js';
export { boxCenter, boxRadius } from './bounds.js';
export { identity, multiply, translation, rotation, lookAt, invert } from './math.js';
export type { Mat3, Mat4, Vec3 } from '../core/geometry-types.js';
export type { ViewerErrorCode } from './viewer-error.js';
export type { PathTraceSession, PathTraceOptions, PathTraceShadowCatcher, PathTraceImage, PathTraceInteractiveStats } from './path-trace.js';
export type { RenderTarget, RenderTargetOptions, RenderTargetTexture } from './render-target.js';
export { prepareGlb, prepareTexturedGlb } from './glb-scene.js';
export { materializeGlbTextures } from './glb-textures.js';
export type { PreparedGlbTexture } from './glb-texture-data.js';
export type { MaterializedGlbTextures } from './glb-textures.js';
export type { PreparedGlbPrimitive, PreparedTexturedGlb, PreparedTexturedGlbPrimitive } from './glb-scene.js';

export type { LabelGlyphBounds, LabelBoundsSnapshot } from './label-bounds.js';
export {
  CURVATURE_METRIC_ID,
  curvatureHeatmapWGSL,
  curvatureRampRGB,
  evaluateCurvatureMetric,
  packPrincipalCurvatureAttribute,
  type CurvatureHeatmapMetric,
} from './shaders/curvature-heatmap.js';
export {
  gtaoBilateralBlurWGSL,
  gtaoHalfResSize,
  gtaoHalfResWGSL,
  type GtaoUniformParams,
} from './shaders/gtao.js';
export {
  GpuDrivenIndirectController,
  type IndirectDrawDispatchRecord,
  type GpuDrivenIndirectFramePlan,
} from './gpu-driven-pass.js';
export {
  AssemblySceneRenderer,
  planAssemblyIndirectBatches,
  planAssemblyPackedBatches,
  type AssemblyPartInstance,
  type AssemblyPackedBatchInput,
  type CompactedAssemblyBatch,
  type AssemblyIndirectBatchPlan,
  type SceneHighlightState,
  type SceneRendererTelemetry,
  type SceneRenderFramePlan,
  type InstanceCullClassification,
  type AssemblySceneRendererOptions,
} from './scene-renderer.js';
export {
  TEMPORAL_REPROJECTION_WGSL,
  computeCameraMotionVectors,
  reprojectTemporalFrameCpu,
  EnvImportanceCdfCache,
  type TemporalReprojectionParams,
  type TemporalReprojectionResult,
  type CachedEnvImportanceEntry,
  type EnvImportanceCacheStats,
} from './path-trace-temporal.js';
export {
  CLASS_A_ZEBRA_WGSL,
  evaluateBicubicPatch,
  measureBoundaryContinuity,
  matchClassABoundary,
  sculptPatchControlPoints,
  evaluateZebraStripeIntensity,
  buildCurvatureComb,
  type ClassAVec3,
  type ClassAContinuityOrder,
  type ClassADiagnosticMode,
  type ClassABezierPatch,
  type ClassASurfaceSample,
  type BoundaryContinuityMetrics,
  type ClassAMatchOptions,
  type ClassAMatchResult,
  type CvSculptOptions,
  type ZebraShaderOptions,
  type CurvatureCombTooth,
  type CurvatureCombResult,
} from './class-a-surface.js';
export {
  TWIN_OVERLAY_FLOATS_PER_CHANNEL,
  TWIN_OVERLAY_BYTES_PER_CHANNEL,
  DIGITAL_TWIN_OVERLAY_WGSL,
  evaluateTwinThermalRgb,
  resolveTwinAnchor,
  packTwinOverlayUniforms,
  DigitalTwinRuntime,
  benchmarkDigitalTwinThroughput,
  type TwinVec3,
  type TwinTransportProtocol,
  type TwinBindingTargetKind,
  type TwinAnomalySeverity,
  type TwinTnpAnchor,
  type TwinRevisionFaceCandidate,
  type TwinAnchorResolution,
  type TwinTelemetryBinding,
  type TwinTelemetryPacket,
  type TwinChannelSnapshot,
  type TwinAnomalyEvent,
  type TwinReplayFrame,
  type TwinSparklineSample,
  type TwinPackedUniforms,
  type TwinRuntimeOptions,
  type TwinThroughputBenchmarkResult,
} from './digital-twin.js';
export {
  WEBXR_STEREO_FOVEATED_WGSL,
  planWebXrStereoFrame,
  evaluateTwoHandSectionPlane,
  evaluatePinchManipulation,
  measureSpatialSnapDistance,
  WebXrCollabSession,
  benchmarkWebXrChassisStereo90Fps,
  type XrVec3,
  type XrQuat,
  type XrSnapKind,
  type XrPose,
  type XrHandState,
  type XrSectionPlane,
  type XrPinchTransformDelta,
  type XrSnapTarget,
  type XrSpatialMeasurement,
  type XrEyeCamera,
  type XrFoveationConfig,
  type XrAssemblyPartLod,
  type XrStereoFramePlan,
  type XrCollabParticipant,
  type XrSpatialReviewPin,
  type XrChassisBenchmarkResult,
} from './webxr-spatial.js';
export {
  BIM_FLOATING_ORIGIN_RTE_WGSL,
  encodeDoubleSingleF32,
  transformLargeCoordsRte,
  measureLargeCoordinateJitterMM,
  parseIfc43Spf,
  detectBimDisciplineClashes,
  exportClashesToBcf,
  benchmarkBimFactory50kClashes,
  type BimVec3,
  type BimDiscipline,
  type IfcEntityType,
  type BimAabbMeters,
  type BimElement,
  type Ifc43ParsedModel,
  type DoubleSingleSplit,
  type LargeCoordJitterComparison,
  type BimClashIssue,
  type BimClashReport,
  type BcfExportBundle,
  type BimFactory50kBenchmarkResult,
} from './bim-floating-origin.js';
