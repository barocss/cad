/**
 * Studio / photorealistic rendering layer barrel (`photoreal/`).
 *
 * Groups path tracing, temporal reprojection, A-Trous denoising, studio HDR
 * environments, transmissive layer planning, ground shadow specs, and GTAO.
 */
export type { PathTraceSession, PathTraceOptions, PathTraceShadowCatcher, PathTraceImage, PathTraceInteractiveStats } from '../path-trace.js';
export {
  TEMPORAL_REPROJECTION_WGSL,
  computeCameraMotionVectors,
  reprojectTemporalFrameCpu,
  EnvImportanceCdfCache,
  type TemporalReprojectionParams,
  type TemporalReprojectionResult,
  type CachedEnvImportanceEntry,
  type EnvImportanceCacheStats,
} from '../path-trace-temporal.js';
export {
  STUDIO_ENVIRONMENTS,
  studioEnvironment,
  studioEnvironmentHdr,
  encodeRgba16Float,
  floatToHalf,
  type StudioEnvironment,
  type StudioHdrEnvironment,
} from '../studio-env.js';
export { productGroundShadow, type ProductGroundShadowOptions, type ProductGroundShadowSpec } from '../product-ground.js';
export {
  ATROUS_KERNEL_1D,
  ATROUS_DENOISER_WGSL,
  applyATrousWaveletPass,
  computeBeerLambertTransmittance,
  computeDielectricFresnelSchlick,
  computeShadowCatcherAlpha,
  type DenoiserPixel,
  type ATrousFilterOptions,
} from '../atrous-denoiser.js';
export {
  REFRACT_PARAMS_BYTES,
  REFRACT_PARAMS_STRIDE,
  MAX_TRANSMISSIVE_LAYERS,
  isTransmissiveSurface,
  computeSceneAttenuationDistance,
  planTransmissiveLayers,
  computeTransmissiveNestRoles,
  packRefractParams,
} from '../transmissive-layers.js';
export { gtaoBilateralBlurWGSL, gtaoHalfResSize, gtaoHalfResWGSL, type GtaoUniformParams } from '../shaders/gtao.js';
