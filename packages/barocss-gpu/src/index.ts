import { parseScene as parseSceneRaw } from './scene/scene.js';
import { compileScene as compileSceneRaw } from './mesh/compiler.js';
import { validatePreviewPacket as validatePreviewPacketRaw, validateMeshOptions as validateMeshOptionsRaw, prepareMesh as prepareMeshRaw } from './mesh/mesh-packet.js';
import { validateMeshCamera as validateMeshCameraRaw, prepareCamera as prepareCameraRaw } from './mesh/camera.js';
import { prepareKernelFacePreview as prepareKernelFacePreviewRaw, resolveKernelFaceReference as resolveKernelFaceReferenceRaw } from './mesh/kernel-face-preview.js';
import { refusing } from './core/input-error.js';
// (R7.3a batch 3: these entries refuse a caller's input with a coded GpuInputError, the plain error under it kept as its
// cause; inside the package the plain functions are used, so the engine and native paths wrap them as before.)
export const parseScene = refusing('SCENE_INVALID', parseSceneRaw);
export const compileScene = refusing('SCENE_INVALID', compileSceneRaw);
export const validatePreviewPacket = refusing('MESH_PACKET_INVALID', validatePreviewPacketRaw);
export const validateMeshOptions = refusing('MESH_OPTIONS_INVALID', validateMeshOptionsRaw);
export const prepareMesh = refusing('MESH_INVALID', prepareMeshRaw);
export const validateMeshCamera = refusing('CAMERA_INVALID', validateMeshCameraRaw);
export const prepareCamera = refusing('CAMERA_INVALID', prepareCameraRaw);
export const prepareKernelFacePreview = refusing('FACE_PREVIEW_INVALID', prepareKernelFacePreviewRaw);
export const resolveKernelFaceReference = refusing('FACE_PREVIEW_INVALID', resolveKernelFaceReferenceRaw);
export { preparePrimitiveSceneFrame } from './mesh/primitive-frame-preflight.js'; // (it recodes its own refusals: the caller's reflection passes through)
export { GpuInputError, type GpuInputErrorCode } from './core/input-error.js';
export { SceneError } from './scene/scene.js';
export type { Scene, Scene1, SceneObject, SceneObject1, RotatedSceneObject, CylinderSceneObject, CapsuleSceneObject, RoundedBoxSceneObject, TorusSceneObject, AnyScene, SceneSourceOptions, RGB, Vec3 } from './scene/scene.js';
export { GPU_LIMITS } from './mesh/compiler.js';
export type { SceneShaders } from './mesh/compiler.js';
export { GPUError } from './core/gpu-error.js';
export { BarocssError, refusalText, type BarocssErrorOptions, type Problem } from './core/barocss-error.js';
export type { Mat3, Mat4 } from './core/geometry-types.js';
export type { GpuErrorCode } from './core/error-codes.js';
export type { UpdateResult } from './core/gpu-error.js';
export type { PreviewPacket, MeshOptions } from './mesh/mesh-packet.js';
export type {MeshLighting} from './mesh/mesh-lighting.js';
export type { MeshEdgeOverlay } from './mesh/edge-overlay.js';
export type { MeshCamera } from './mesh/camera.js';

export {compileGpu} from './mesh/gpu-compiler.js';
export type {GpuCompileInput,GpuCompileResult,GpuDiagnostic,GpuRenderIR,GpuExecution} from './mesh/gpu-compiler.js';
export type {SceneAst,SourceRange} from './scene/scene-front.js';

export type {MeshFaceHighlight} from './mesh/face-highlight.js';

export type {MeshObjectHighlight} from './mesh/object-highlight.js';


export type {KernelFaceContext,KernelNormalSource,KernelFaceReference,KernelFaceBinding,KernelFacePreview,KernelFacePreviewOptions} from './mesh/kernel-face-preview.js';

export type {MeshSceneOptions} from './scene/primitive-scene.js';
export type {MeshSceneTransform,MeshSceneBounds} from './mesh/mesh-scene-transform.js';
export type {PrimitiveSceneEntry,PrimitiveSceneOptions,PrimitiveSceneEntryV1,PrimitiveSceneInputV1,PrimitiveSceneRef,PrimitiveSceneMaterial,PrimitiveSceneFrameV0,PrimitiveSceneFrameV1,PrimitiveSceneEntryV2,PrimitiveSceneInputV2} from './scene/primitive-scene.js';
export {compileMeshMaterial,validateMeshMaterialIR,validateMeshMaterialBinding,lowerMeshMaterial,MeshMaterialError} from './material/mesh-material.js';
export type {MeshMaterialCode,MeshMaterialDiagnostic,MeshMaterialUniform,MeshMaterialExpression,MeshMaterialIR,MeshMaterialBinding,LoweredMeshMaterial} from './material/mesh-material.js';
export {compileEngineUVMaterial,validateEngineUVMaterialIR,lowerEngineUVMaterial} from './material/mesh-material.js';
export type {EngineUVMaterialExpression,EngineUVMaterialIR,LoweredEngineUVMaterial} from './material/mesh-material.js';

/** @deprecated Use `@barocss/gpu/experimental` instead. */
export type {ParticleLayerV0} from './mesh/particle-layer.js';
/** @deprecated Use `@barocss/gpu/experimental` instead. */
export {prepareClothLayer} from './mesh/cloth-layer.js';
/** @deprecated Use `@barocss/gpu/experimental` instead. */
export type {ClothLayerV0,PreparedClothLayer} from './mesh/cloth-layer.js';

import {prepareCoplanarBooleanBuffers as prepareCoplanarBooleanBuffersRaw} from './boolean/coplanar-boolean-buffers.js';
export const prepareCoplanarBooleanBuffers = refusing('BOOLEAN_BUFFERS_INVALID', prepareCoplanarBooleanBuffersRaw);
export type {CoplanarBooleanBufferOptions,PreparedCoplanarBooleanBuffers} from './boolean/coplanar-boolean-buffers.js';

import {prepareBooleanShellBuffers as prepareBooleanShellBuffersRaw} from './boolean/boolean-shell-buffers.js';
export const prepareBooleanShellBuffers = refusing('BOOLEAN_BUFFERS_INVALID', prepareBooleanShellBuffersRaw);
export type {PreparedBooleanShellBuffers} from './boolean/boolean-shell-buffers.js';


export type {BooleanShellSceneInputV0,BooleanShellSceneEntry,BooleanShellLeafRef,BooleanShellSceneOptions} from './boolean/boolean-shell-scene-input.js';

export {prepareUniformCurvePreview,validateUniformCurvePreview,UniformCurvePreviewError} from './mesh/uniform-curve-preview.js';
export type {UniformCurvePreview,UniformCurvePreviewInput,UniformCurvePreviewDiagnosticCode} from './mesh/uniform-curve-preview.js';
export {prepareSelectedUniformCurvePreview,validateSelectedUniformCurvePreview} from './mesh/uniform-curve-preview.js';
export type {SelectedUniformCurvePreview,SelectedUniformCurvePreviewInput} from './mesh/uniform-curve-preview.js';

export {prepareMixedDepthFrame,resolveMixedDepthFrame,MixedDepthError} from './mesh/mixed-depth-frame.js';
export type {MixedDepthFrameV0,MixedDepthSurfaceV0,MixedDepthDiagnosticCode} from './mesh/mixed-depth-frame.js';

export {prepareQualifiedFaceScene,resolveQualifiedFaceScene,QualifiedFaceSceneError} from './scene/qualified-face-scene.js';
export type {QualifiedFaceSceneV0,QualifiedFaceAssetV0,QualifiedFaceSceneDiagnosticCode} from './scene/qualified-face-scene.js';

export {prepareAxisBoxBooleanBuffers,AxisBoxBooleanBufferError} from './boolean/axis-box-boolean-buffers.js';
export type {AxisBoxBooleanBufferOptions,PreparedAxisBoxBooleanBuffers,AxisBoxBooleanPanelRange,AxisBoxBooleanBufferDiagnosticCode} from './boolean/axis-box-boolean-buffers.js';

export {prepareTriangleGeometry,TriangleGeometryError,TriangleGeometryDiagnosticCode} from './geometry/triangle-geometry.js';
export type {TriangleGeometryV0,PreparedTriangleGeometry} from './geometry/triangle-geometry.js';

export {prepareEngineScene,EngineSceneError,EngineSceneDiagnosticCode} from './engine/engine-scene.js';
export {prepareEngineDrawBatches} from './engine/engine-draw-batches.js';
export type {EngineDrawBatch,EngineDrawBatchPlan} from './engine/engine-draw-batches.js';
export {prepareInstancedBatches,EngineInstancingError,EngineInstancingDiagnosticCode} from './engine/engine-instancing.js';
export type {InstancedDrawInput,InstancedBatchSource,InstancedInstanceRef,InstancedPickRef,InstancedBatch,InstancedBatchStats,InstancedBatchPlan} from './engine/engine-instancing.js';
export type {EngineSceneV0,EngineSceneMaterialV0,EngineSceneNodeV0,PreparedEngineSceneNode,PreparedEngineSceneDraw,PreparedEngineScene} from './engine/engine-scene.js';

export {raycastEngineScene,EngineRaycastError,EngineRaycastDiagnosticCode} from './engine/engine-raycast.js';
export type {EngineRayV0,EngineRayHitV0} from './engine/engine-raycast.js';
export {buildSceneBvh,raycastSceneBvh,raycastSceneBvhLinear,EngineBvhError,EngineBvhDiagnosticCode} from './engine/engine-bvh.js';
export type {SceneBvhBounds,SceneBvhGeometry,SceneBvhEntry,SceneBvhSource,SceneBvhOptions,SceneBvhRay,SceneBvhStats,SceneBvhRaycastStats,SceneBvh} from './engine/engine-bvh.js';
export {prepareEngineCameraRay,EngineCameraRayError,EngineCameraRayDiagnosticCode} from './engine/engine-camera-ray.js';
export type {EngineCameraRayRequestV0,PreparedEngineCameraRay} from './engine/engine-camera-ray.js';

/** @deprecated Use `@barocss/gpu/experimental` instead. */
export {sampleEngineTranslationClip,EngineTranslationClipError,EngineTranslationClipDiagnosticCode} from './engine/engine-translation-clip.js';
/** @deprecated Use `@barocss/gpu/experimental` instead. */
export type {EngineTranslationClipV0,EngineTranslationTrackV0,EngineTranslationKeyV0,EngineTranslationClipRequestV0,SampledEngineTranslationClip} from './engine/engine-translation-clip.js';

export {prepareEngineSceneFrustum,EngineSceneFrustumError,EngineSceneFrustumDiagnosticCode} from './engine/engine-scene-frustum.js';
export type {EngineSceneFrustumRequestV0,EngineSceneFrustumEntryV0,PreparedEngineSceneFrustum} from './engine/engine-scene-frustum.js';

export {prepareEngineTextureBindings,EngineTextureBindingsError,EngineTextureBindingsDiagnosticCode} from './engine/engine-texture-bindings.js';
export type {EngineTextureV0,EngineTextureBindingV0,EngineTextureBindingsV0,PreparedEngineTexture,PreparedEngineTextureBindings} from './engine/engine-texture-bindings.js';

/** @deprecated Use `@barocss/gpu/experimental` instead. */
export {sampleEngineRotationClip,EngineRotationClipError,EngineRotationClipDiagnosticCode} from './engine/engine-rotation-clip.js';
/** @deprecated Use `@barocss/gpu/experimental` instead. */
export type {EngineRotationClipV0,EngineRotationTrackV0,EngineRotationKeyV0,EngineRotationClipRequestV0,SampledEngineRotationClip} from './engine/engine-rotation-clip.js';

/** @deprecated Use `@barocss/gpu/experimental` instead. */
export {sampleEngineScaleClip,EngineScaleClipError,EngineScaleClipDiagnosticCode} from './engine/engine-scale-clip.js';
/** @deprecated Use `@barocss/gpu/experimental` instead. */
export type {EngineScaleClipV0,EngineScaleTrackV0,EngineScaleKeyV0,EngineScaleClipRequestV0,SampledEngineScaleClip} from './engine/engine-scale-clip.js';
export {prepareEngineOpacityBindings,EngineOpacityBindingsError,EngineOpacityBindingsDiagnosticCode} from './engine/engine-opacity-bindings.js';
export type {EngineOpacityBindingV0,EngineOpacityBindingsV0,PreparedEngineOpacityBindings} from './engine/engine-opacity-bindings.js';
export {prepareEngineLightingBindings,EngineLightingBindingsError,EngineLightingBindingsDiagnosticCode} from './engine/engine-lighting-bindings.js';
export type {EngineLightingBindingV0,EngineLightingBindingsV0,PreparedEngineLightingBindings} from './engine/engine-lighting-bindings.js';
export {prepareEngineMaterialBindings,EngineMaterialBindingsError,EngineMaterialBindingsDiagnosticCode} from './engine/engine-material-bindings.js';
export type {EngineMaterialBindingV0,EngineMaterialBindingsV0,PreparedEngineMaterialBindings} from './engine/engine-material-bindings.js';

export {prepareEngineUVMaterialBindings} from './engine/engine-material-bindings.js';
export type {EngineUVMaterialBindingV0,EngineUVMaterialBindingsV0,PreparedEngineUVMaterialBindings} from './engine/engine-material-bindings.js';
export type {EngineUVMaterialBinding} from './material/mesh-material.js';

export {compileEngineUVRepeatingMaterial,validateEngineUVRepeatingMaterialIR,lowerEngineUVRepeatingMaterial} from './material/mesh-material.js';
export type {EngineUVRepeatingMaterialExpression,EngineUVRepeatingMaterialIR} from './material/mesh-material.js';

export {prepareEngineUVRepeatingMaterialBindings} from './engine/engine-material-bindings.js';
export type {EngineUVRepeatingMaterialBindingV0,EngineUVRepeatingMaterialBindingsV0,PreparedEngineUVRepeatingMaterialBindings} from './engine/engine-material-bindings.js';
export type {EngineUVRepeatingMaterialBinding} from './material/mesh-material.js';

export { prepareTriangleGeometryWithNormals } from './geometry/triangle-normal-generation.js';
export type { TriangleNormalSourceV0, PreparedTriangleGeometryWithNormals } from './geometry/triangle-normal-generation.js';

/** @deprecated Use `@barocss/gpu/experimental` instead. */
export { sampleEngineTransformClip, EngineTransformClipError, EngineTransformClipDiagnosticCode } from './engine/engine-transform-clip.js';
/** @deprecated Use `@barocss/gpu/experimental` instead. */
export type { EngineTransformKeyV0, EngineTransformTrackV0, EngineTransformClipV0, EngineTransformClipRequestV0, SampledEngineTransformClip } from './engine/engine-transform-clip.js';

export { compileAffineSceneSource } from './scene/affine-scene-source.js';
export type { AffineSceneObject2, AffineScene2, CompiledAffineSceneSource } from './scene/affine-scene-source.js';

export {prepareSourceSceneBounds,SourceSceneBoundsError,SourceSceneBoundsDiagnosticCode} from './scene/source-scene-bounds.js';
export type {SourceSceneBoundsRequest,SourceSceneBoundsBox,SourceSceneObjectBounds,PreparedSourceSceneBounds} from './scene/source-scene-bounds.js';

export { evaluateAuthoredMaterial, AuthoredMaterialEvaluationError, AuthoredMaterialEvaluationDiagnosticCode } from './material/material-evaluation.js';
export type { AuthoredMaterialRequest, AuthoredMaterialSample } from './material/material-evaluation.js';


export { prepareBoxGeometry } from './geometry/box-geometry.js';
export type { BoxGeometrySourceV0, PreparedBoxGeometry } from './geometry/box-geometry.js';

export { preparePlaneGeometry } from './geometry/plane-geometry.js';
export type { PlaneGeometrySourceV0, PreparedPlaneGeometry } from './geometry/plane-geometry.js';

export { prepareSphereGeometry } from './geometry/sphere-geometry.js';
export type { SphereGeometrySourceV0, PreparedSphereGeometry } from './geometry/sphere-geometry.js';

export type { PrimitiveSceneFrameProfile, PrimitiveSceneCpuFrameV0, PreparedPrimitiveSceneFrameEntry, PreparedPrimitiveSceneFrame } from './mesh/primitive-frame-preflight.js';


export { prepareTorusGeometry } from './geometry/torus-geometry.js';
export type { TorusGeometrySourceV0, PreparedTorusGeometry } from './geometry/torus-geometry.js';

export { prepareCylinderGeometry } from './geometry/cylinder-geometry.js';
export type { CylinderGeometrySourceV0, PreparedCylinderGeometry } from './geometry/cylinder-geometry.js';

export { prepareConeGeometry } from './geometry/cone-geometry.js';
export type { ConeGeometrySourceV0, PreparedConeGeometry } from './geometry/cone-geometry.js';

export { prepareCapsuleGeometry } from './geometry/capsule-geometry.js';
export type { CapsuleGeometrySourceV0, PreparedCapsuleGeometry } from './geometry/capsule-geometry.js';

export { prepareRoundedBoxGeometry } from './geometry/rounded-box-geometry.js';
export type { RoundedBoxGeometrySourceV0, PreparedRoundedBoxGeometry } from './geometry/rounded-box-geometry.js';

export {compileNativeSurfaceUV01Material,validateNativeSurfaceUV01MaterialIR,lowerNativeSurfaceUV01Material} from './material/mesh-material.js';
export type {NativeSurfaceUV01MaterialExpression,NativeSurfaceUV01MaterialIR,LoweredNativeSurfaceUV01Material} from './material/mesh-material.js';

export {prepareNativeSurfaceUV01Geometry,NativeSurfaceUV01GeometryError} from './native/uv01/native-surface-uv01-geometry.js';
export type {NativeSurfaceUV01GeometryRequest,PreparedNativeSurfaceUV01Geometry,NativeSurfaceUV01GeometryCode} from './native/uv01/native-surface-uv01-geometry.js';

export {prepareNativeSurfaceUV01MaterialBinding,NativeSurfaceUV01BindingError} from './native/uv01/native-surface-uv01-binding.js';
export type {NativeSurfaceUV01BindingRequest,PreparedNativeSurfaceUV01Binding,NativeSurfaceUV01BindingCode} from './native/uv01/native-surface-uv01-binding.js';


export {compileParameterizedAffineSceneSource,SceneParameterSourceError} from './scene/scene-parameter-source.js';
export type {SceneParameterCode,SceneParameterDiagnostic,SceneParameterDeclaration,ParameterizedAffineSceneAst,SceneParameter,CompiledParameterizedAffineSceneSource} from './scene/scene-parameter-source.js';

export {compileMultiplicativeAffineSceneSource} from './scene/scene-product-source.js';
export type {MultiplicativeAffineSceneAst,CompiledMultiplicativeAffineSceneSource} from './scene/scene-product-source.js';

export {compileArithmeticAffineSceneSource} from './scene/scene-arithmetic-source.js';
export type {ArithmeticAffineSceneAst,CompiledArithmeticAffineSceneSource} from './scene/scene-arithmetic-source.js';

export { prepareNativeDirectionalLights, NativeDirectionalLightsError, NativeDirectionalLightsDiagnosticCode } from './native/lights/native-directional-lights.js';
export type { NativeDirectionalLightV0, NativeDirectionalLightsV0, NativeDirectionalLightExecution, PreparedNativeDirectionalLights } from './native/lights/native-directional-lights.js';

export { compileFiniteRepeatAffineSceneSource } from './scene/scene-finite-repeat-source.js';
export type { SceneRepeatDeclaration, SceneGenerationRecord, FiniteRepeatAffineSceneAst, CompiledFiniteRepeatAffineSceneSource } from './scene/scene-finite-repeat-source.js';


export { compileConditionalAffineSceneSource } from './scene/scene-conditional-source.js';
export type { SceneConditionalDeclaration, SceneConditionalDecision, ConditionalAffineSceneAst, CompiledConditionalAffineSceneSource } from './scene/scene-conditional-source.js';

export { compileGeneratedAffineSceneSource } from './scene/scene-generated-source.js';
export type { GeneratedAffineSceneAst, CompiledGeneratedAffineSceneSource } from './scene/scene-generated-source.js';

export { compileOptionalRepeatedAffineSceneSource } from './scene/scene-optional-repeat-source.js';
export type { OptionalRepeatedAffineSceneAst, CompiledOptionalRepeatedAffineSceneSource } from './scene/scene-optional-repeat-source.js';

export { compileDiscreteMeshMaterial, validateDiscreteMeshMaterialIR, lowerDiscreteMeshMaterial } from './material/mesh-material.js';
export type { DiscreteMeshMaterialExpression, DiscreteMeshMaterialIR, LoweredDiscreteMeshMaterial } from './material/mesh-material.js';

export { evaluateDiscreteAuthoredMaterial } from './material/material-evaluation.js';
export type { DiscreteAuthoredMaterialRequest, DiscreteAuthoredMaterialSample } from './material/material-evaluation.js';

export { compileEngineUVTextureMaterial, validateEngineUVTextureMaterialIR, lowerEngineUVTextureMaterial } from './material/mesh-material.js';
export type { EngineMaterialSampler, EngineUVTextureMaterialExpression, EngineUVTextureMaterialIR, LoweredEngineUVTextureMaterial } from './material/mesh-material.js';

export { lowerMeshMaterialWGSL } from './material/mesh-material-wgsl.js';
export type { LoweredMeshMaterialWGSL } from './material/mesh-material-wgsl.js';

export { prepareEngineUVTextureMaterialBindings, EngineUVTextureMaterialBindingsError, EngineUVTextureMaterialBindingsDiagnosticCode } from './material/engine-uv-texture-material-bindings.js';
export type { EngineUVTextureMaterialBindingV0, EngineUVTextureMaterialBindingsV0, EngineUVTextureMaterialSamplerBinding, PreparedEngineUVTextureMaterialBindings } from './material/engine-uv-texture-material-bindings.js';

export { lowerEngineUVTextureMaterialWGSL } from './material/engine-uv-texture-material-wgsl.js';
export type { LoweredEngineUVTextureMaterialWGSL } from './material/engine-uv-texture-material-wgsl.js';

export { lowerEngineUVTextureProgramWGSL } from './material/engine-uv-texture-program-wgsl.js';
export type { LoweredEngineUVTextureProgramWGSL } from './material/engine-uv-texture-program-wgsl.js';


// Trusted WGSL expression for original native Surface normalized UV01.
export { lowerNativeSurfaceUV01MaterialWGSL } from './native/uv01/native-surface-uv01-material-wgsl.js';
export type { LoweredNativeSurfaceUV01MaterialWGSL } from './native/uv01/native-surface-uv01-material-wgsl.js';
export { lowerEngineUVRepeatingMaterialWGSL } from './material/engine-uv-repeating-material-wgsl.js';
export type { LoweredEngineUVRepeatingMaterialWGSL } from './material/engine-uv-repeating-material-wgsl.js';


// Complete trusted WebGPU program for original native Surface normalized UV01.
export { lowerNativeSurfaceUV01ProgramWGSL } from './native/uv01/native-surface-uv01-program-wgsl.js';
export type { LoweredNativeSurfaceUV01ProgramWGSL } from './native/uv01/native-surface-uv01-program-wgsl.js';

// Source-derived native UV01 frame admission and checked CPU upload bytes; no GPU allocation.
export { prepareNativeSurfaceUV01Frame, NativeSurfaceUV01FrameError, NativeSurfaceUV01FrameDiagnosticCode } from './native/uv01/native-surface-uv01-frame.js';
export type { NativeSurfaceUV01FrameRequest, NativeSurfaceUV01FrameEntry, NativeSurfaceUV01FrameOptions, NativeSurfaceUV01FrameDraw, NativeSurfaceUV01FrameResources, PreparedNativeSurfaceUV01Frame } from './native/uv01/native-surface-uv01-frame.js';

// Explicit required-WebGPU viewport for source-derived native Surface UV01 requests.

export { prepareNativeDirectionalLightProgramWGSL, NativeDirectionalLightProgramWGSLError } from './native/lights/native-directional-light-program-wgsl.js';
export type { NativeDirectionalLightProgramWGSLCode, NativeDirectionalLightProgramWGSLRequest, NativeDirectionalLightProgramWGSLSlot, NativeDirectionalLightProgramWGSLExecution, NativeDirectionalLightProgramWGSLABI, NativeDirectionalLightProgramWGSLProgram, NativeDirectionalLightProgramWGSLUniforms, PreparedNativeDirectionalLightProgramWGSL } from './native/lights/native-directional-light-program-wgsl.js';

export { NativeDirectionalLightWebGPUError, NativeDirectionalLightWebGPUDiagnosticCode } from './native/lights/native-directional-light-webgpu-frame.js';
export type { NativeDirectionalLightWebGPURequest, NativeDirectionalLightWebGPUFrameOptions } from './native/lights/native-directional-light-webgpu-frame.js';


// CPU-only native point-light catalog and trusted WGSL/ABI upload preparation (#1583).
export { prepareNativePointLights, NativePointLightsError, NativePointLightsDiagnosticCode } from './native/lights/native-point-lights.js';
export type { NativePointLightV0, NativePointLightsV0, NativePointLightExecution, PreparedNativePointLights } from './native/lights/native-point-lights.js';
export { prepareNativePointLightProgramWGSL, NativePointLightProgramWGSLError } from './native/lights/native-point-light-program-wgsl.js';
export type { NativePointLightProgramWGSLCode, NativePointLightProgramWGSLRequest, NativePointLightProgramWGSLSlot, NativePointLightProgramWGSLExecution, NativePointLightProgramWGSLABI, NativePointLightProgramWGSLProgram, NativePointLightProgramWGSLUniforms, PreparedNativePointLightProgramWGSL } from './native/lights/native-point-light-program-wgsl.js';

// The native point-light request: a frame and its light catalog (drawn by @barocss/viewer).
export { NativePointLightWebGPUError, NativePointLightWebGPUDiagnosticCode } from './native/lights/native-point-light-webgpu-frame.js';
export type { NativePointLightWebGPURequest, NativePointLightWebGPUFrameOptions } from './native/lights/native-point-light-webgpu-frame.js';


// The unified WebGPU viewer: one device and canvas context, persistent buffers, on-demand frames,
// orbit camera, metal–roughness lighting, picking and device-loss recovery.
export * from './viewer/index.js';

// The CSS-shaped scene language shown on the viewer.
export { showScene, SceneViewError } from './scene/scene-viewer.js';
export type { SceneView, SceneViewOptions } from './scene/scene-viewer.js';
export { materialShader, bindingShader, uv01Shader, uvRepeatingShader } from './material/material-viewer.js';
export type { MaterialShaderResult, MaterialUniform } from './material/material-viewer.js';
export {
  MAX_SECTION_PLANES,
  TECHNICAL_SHADING_UNIFORM_BYTES,
  SECTION_HATCH_UNIFORM_BYTES,
  ISO128_MATERIAL_IDS,
  GOOCH_PRESETS,
  resolveGoochConfig,
  packTechnicalShadingUniforms,
  packSectionHatchUniforms,
  evaluateGoochShading,
  evaluateMatCapUV,
  generateProceduralMatCapTexture,
  sampleMatCapRGBA8,
  evaluateSectionClipping,
  evaluateIso128Hatch,
  buildTechnicalShadingWGSL,
  type TechnicalShadingMode,
  type GoochPresetName,
  type MatCapPresetName,
  type Iso128MaterialKind,
  type Vec3Tuple,
  type GoochShadingConfig,
  type MatCapShadingConfig,
  type TechnicalShadingConfig,
  type SectionPlaneSpec,
  type SectionHatchConfig,
  type ProceduralMatCapTexture,
  type TechnicalShadingWGSLModule,
  TECHNICAL_GOOCH_SURFACE_SHADER,
  MATCAP_SURFACE_SHADERS,
  stencilSectionCapWGSL,
  extractSilhouetteCreaseWGSL,
  extractSilhouetteCreaseEdges,
  benchmarkTechnicalAssemblyExtraction,
  selectPartIsoHatch,
  evaluateCapHatchCoverage,
  type TechnicalEdgeAdjacency,
  type ExtractedTechnicalEdge,
  type PartIsoHatchPattern,
  type PartIsoHatchStyle,
} from './material/technical-shading-wgsl.js';
/** @deprecated Use `@barocss/gpu/experimental` instead. */
export * as computeExperimental from './compute/index.js';
export {
  DRAW_INDEXED_INDIRECT_STRIDE_U32,
  GPU_INSTANCE_STRIDE_WORDS,
  packGpuInstancesBuffer,
  packIndirectDrawTemplates,
  buildHiZPyramid,
  testAabbHiZOcclusion,
  executeGpuDrivenCullPass,
  computeAdaptivePatchTessellation,
  tessellateBicubicPatchAdaptive,
  buildHiZDownsampleWgsl,
  buildGpuDrivenCullWgsl,
  buildAdaptiveTessellationWgsl,
  type GpuVec3,
  type GpuAabb3,
  type GpuMat4ColMajor,
  type GpuIndirectDrawTemplate,
  type GpuDrivenInstanceInput,
  type PackedGpuInstanceBuffer,
  type PackedIndirectDrawBuffer,
  type HiZPyramid,
  type GpuDrivenCullCamera,
  type GpuDrivenCullOptions,
  type GpuDrivenCullResult,
  type GpuDrivenWgslOptions,
  type HiZDownsampleWgslOptions,
  type AdaptiveTessWgslOptions,
  type BicubicBezierPatch,
  type AdaptiveTessellationOptions,
  type AdaptivePatchTessFactors,
  type AdaptivePatchMesh,
  computeNurbsMeshletLod,
  benchmarkLargeAssemblyGpuDrivenLod,
  type NurbsMeshletPatchInput,
  type NurbsMeshletLodDecision,
} from './engine/gpu-driven-rendering.js';
export {
  GpuDrivenIndirectController,
  type IndirectDrawDispatchRecord,
  type GpuDrivenIndirectFramePlan,
} from './viewer/gpu-driven-pass.js';
export {
  AssemblySceneRenderer,
  planAssemblyIndirectBatches,
  type AssemblyPartInstance,
  type CompactedAssemblyBatch,
  type AssemblyIndirectBatchPlan,
  type SceneHighlightState,
  type SceneRendererTelemetry,
  type SceneRenderFramePlan,
  type InstanceCullClassification,
  type AssemblySceneRendererOptions,
} from './viewer/scene-renderer.js';
export {
  runDfmAnalysisPipeline,
  wallThicknessColorRgb,
  type DfmMeshInput,
  type DfmPipelineOptions,
  type DfmWallThicknessSummary,
  type DfmMoldDraftSummary,
  type DfmOverallStatus,
  type DfmAnalysisReport,
} from './compute/dfm-pipeline.js';
export {
  TEMPORAL_REPROJECTION_WGSL,
  computeCameraMotionVectors,
  reprojectTemporalFrameCpu,
  EnvImportanceCdfCache,
  type TemporalReprojectionParams,
  type TemporalReprojectionResult,
  type CachedEnvImportanceEntry,
  type EnvImportanceCacheStats,
} from './viewer/path-trace-temporal.js';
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
} from './compute/fdtd-emi.js';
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
} from './viewer/class-a-surface.js';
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
} from './viewer/digital-twin.js';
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
} from './viewer/webxr-spatial.js';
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
} from './compute/spectral-optics.js';
export {
  LBM_D3Q19_STEP_WGSL,
  LBM_RK4_STREAMLINE_WGSL,
  traceLbmStreamlinesRk4,
  runLbmThermalCfdSimulation,
  type LbmHeatsinkDuctInput,
  type LbmStreamlinePoint,
  type LbmStreamline,
  type LbmThermalCfdResult,
} from './compute/lbm-thermal-cfd.js';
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
} from './viewer/bim-floating-origin.js';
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
} from './compute/nvh-modal-acoustics.js';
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
  type MultiphysicsGpuBuffer,
  type MultiphysicsGpuComputePass,
  type MultiphysicsGpuCommandEncoder,
  type MultiphysicsGpuDevice,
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
} from './compute/webgpu-multiphysics-executor.js';
export {
  ENGINEERING_MATERIALS,
  STUDIO_LIGHTING_PRESETS,
  sampleEngineeringColormap,
  buildScalarVertexColors,
  EngineeringStage,
  createEngineeringStage,
  type EngineeringMaterialId,
  type StudioLightingPresetId,
  type ScalarColormapId,
  type EngineeringPartEntry,
  type EngineeringSectionSpec,
  type EngineeringStageStats,
  type EngineeringTopologyPick,
} from './api/engineering-sdk.js';
export {
  packBvh,
  ACCESS_DIRECTIONS,
  accessSampleSet,
  cpuAccessMasks,
  gpuAccessMasks,
  accessByTriangle,
  clearanceCentroids,
  cpuClearance,
  gpuClearance,
  FRUSTUM_AABB_STRIDE_FLOATS,
  FRUSTUM_PLANE_COUNT,
  FRUSTUM_CULL_AABB_WGSL,
  PARAMETRIC_PATCH_TESSELLATE_WGSL,
  extractFrustumPlanesFromViewProj,
  packInstanceAabbs,
  cullInstanceAabbsCpu,
  cullInstanceAabbsWebGpu,
  buildGridPatchIndices,
  packBicubicControlPoints,
  tessellateBicubicPatchCpu,
  tessellateBicubicPatchWebGpu,
  validateComputeWgslSource,
  benchmarkFrustumCulling10k,
  type PackedBvh,
  type AccessSamples,
  type ClearanceResult,
  type FrustumInstanceAabb,
  type FrustumCullResult,
  type ParametricPatchMesh,
  type WgslValidationReport,
  type FrustumCullBenchmarkResult,
} from './compute/index.js';
