/**
 * Core CAD viewer layer barrel (`core/`).
 *
 * Contains camera, controls, scene graph, picking, section caps, GLB loading,
 * GPU-driven batching, and core raster shaders. Must not depend on `photoreal/`
 * or `extras/` (enforced by `tests/viewer-layer-boundaries.test.mjs`).
 */
export { Camera, type CameraState, type Projection, type Ray } from '../camera.js';
export { OrbitControls, orbit, pan, zoom, type OrbitOptions } from '../controls.js';
export { boxCenter, boxRadius, type Box3 } from '../bounds.js';
export { identity, multiply, translation, rotation, lookAt, invert } from '../math.js';
export { capHatchAxes, type GeometryInput } from '../geometry.js';
export {
  SURFACE_FINISHES,
  PROCEDURAL_SURFACE_FINISHES,
  DEFAULT_PROCEDURAL_FINISH_SCALE,
  DEFAULT_PROCEDURAL_FINISH_STRENGTH,
  type SurfaceFinish,
  type SurfaceFinishKind,
  type ProceduralSurfaceFinish,
} from '../scene.js';
export {
  detectGpuCapabilities,
  probeGpuCapabilities,
  type GpuRecommendedBackend,
  type GpuAdapterLimitsSummary,
  type GpuCapabilities,
  type GpuCapabilityEnvironment,
  type ProbeGpuCapabilitiesOptions,
} from '../capabilities.js';
export { prepareGlb, prepareTexturedGlb, type PreparedGlbPrimitive, type PreparedTexturedGlb, type PreparedTexturedGlbPrimitive } from '../glb-scene.js';
export { materializeGlbTextures, type MaterializedGlbTextures } from '../glb-textures.js';
export type { PreparedGlbTexture } from '../glb-texture-data.js';
export type { RenderTarget, RenderTargetOptions, RenderTargetTexture } from '../render-target.js';
export type { LabelGlyphBounds, LabelBoundsSnapshot } from '../label-bounds.js';
export { GpuDrivenIndirectController, type IndirectDrawDispatchRecord, type GpuDrivenIndirectFramePlan } from '../gpu-driven-pass.js';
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
} from '../scene-renderer.js';
export {
  CURVATURE_METRIC_ID,
  curvatureHeatmapWGSL,
  curvatureRampRGB,
  evaluateCurvatureMetric,
  packPrincipalCurvatureAttribute,
  type CurvatureHeatmapMetric,
} from '../shaders/curvature-heatmap.js';
