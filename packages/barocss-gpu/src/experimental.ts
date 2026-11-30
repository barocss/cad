/**
 * Experimental `@barocss/gpu/experimental` layer.
 *
 * Isolates non-core animation clip samplers, cloth/particle simulation display layers,
 * and experimental GPU compute helpers from the CAD viewport core (`@barocss/gpu/viewer`,
 * `@barocss/gpu/api`, and core scene/mesh/material contracts).
 *
 * APIs exported here may evolve or be removed without a major version bump.
 */

// Simulation display layers (particles & cloth).
export { prepareParticleLayer } from './mesh/particle-layer.js';
export type { ParticleLayerV0, PreparedParticleLayer } from './mesh/particle-layer.js';
export { prepareClothLayer } from './mesh/cloth-layer.js';
export type { ClothLayerV0, PreparedClothLayer } from './mesh/cloth-layer.js';

// Engine animation clip samplers.
export {
  sampleEngineTranslationClip,
  EngineTranslationClipError,
  EngineTranslationClipDiagnosticCode,
} from './engine/engine-translation-clip.js';
export type {
  EngineTranslationClipV0,
  EngineTranslationTrackV0,
  EngineTranslationKeyV0,
  EngineTranslationClipRequestV0,
  SampledEngineTranslationClip,
} from './engine/engine-translation-clip.js';

export {
  sampleEngineRotationClip,
  EngineRotationClipError,
  EngineRotationClipDiagnosticCode,
} from './engine/engine-rotation-clip.js';
export type {
  EngineRotationClipV0,
  EngineRotationTrackV0,
  EngineRotationKeyV0,
  EngineRotationClipRequestV0,
  SampledEngineRotationClip,
} from './engine/engine-rotation-clip.js';

export {
  sampleEngineScaleClip,
  EngineScaleClipError,
  EngineScaleClipDiagnosticCode,
} from './engine/engine-scale-clip.js';
export type {
  EngineScaleClipV0,
  EngineScaleTrackV0,
  EngineScaleKeyV0,
  EngineScaleClipRequestV0,
  SampledEngineScaleClip,
} from './engine/engine-scale-clip.js';

export {
  sampleEngineTransformClip,
  EngineTransformClipError,
  EngineTransformClipDiagnosticCode,
} from './engine/engine-transform-clip.js';
export type {
  EngineTransformKeyV0,
  EngineTransformTrackV0,
  EngineTransformClipV0,
  EngineTransformClipRequestV0,
  SampledEngineTransformClip,
} from './engine/engine-transform-clip.js';

// Experimental GPU compute analyses (G25).
export * as computeExperimental from './compute/index.js';
