export type {
  BarocadAnchorSpec,
  BarocadBodyAppearanceSpec,
  BarocadCheck,
  BarocadCheckResult,
  BarocadCompileFailure,
  BarocadCompileOptions,
  BarocadCompileResult,
  BarocadCompileSuccess,
  BarocadFaceDirection,
  BarocadFlexPipeSpec,
  BarocadGearInstanceSpec,
  BarocadGearMeshingPeerSpec,
  BarocadInstanceSpec,
  BarocadMateKind,
  BarocadMateSpec,
  BarocadMaterial,
  BarocadMaterialDef,
  BarocadParam,
  BarocadParamDimensionType,
  BarocadParamUnit,
  BarocadRenderCamera,
  BarocadRenderFormat,
  BarocadRenderLook,
  BarocadRenderOutputSpec,
  BarocadRenderResolution,
  BarocadRenderSectionSpec,
  BarocadRenderSpec,
  BarocadRenderTurntableSpec,
  BarocadRoundTripReport,
  BarocadStepManifoldSummary,
  BarocadStudyLoadSpec,
  BarocadStudyMaterial,
  BarocadStudySpec,
  BarocadVerificationOptions,
  BarocadVerificationReport,
  BarocadVerifyOptions,
} from './types.js';

export {
  classifyBarocadError,
  classifyBarocadWarning,
  levenshteinDistance,
  rankClosestIdentifiers,
  suggestClosestIdentifier,
  type BarocadBrokenRefKind,
  type BarocadBrokenReference,
  type BarocadCoplanarOverlapDiagnostic,
  type BarocadDiagnostic,
  type BarocadDiagnosticKind,
  type BarocadDiagnosticSeverity,
  type BarocadErrorContext,
  type BarocadRemediation,
  type BarocadRemediationAction,
} from './compiler/diagnostics.js';
export { evaluateBarocadExpr } from './expr.js';
export {
  solveFlexPipeCenterline,
  splitCubicBezierMid,
  type FlexPipeCenterlineResult,
  type FlexPipeCubicBezier,
  type FlexPipeSolverInput,
} from './flexPipeSolver.js';
export {
  buildBarocadDownloadFilename,
  compileBarocad,
  extractBarocadBlock,
  formatKernelEvalError,
  stripBarocadBlock,
  updateBarocadParam,
} from './compiler.js';
export { decompileStudioDocToBarocad } from './decompiler.js';
export { verifyBarocadScript } from './benchmark.js';
export { verifyBarocadRoundTripFixedPoint, verifyStepClosedShellManifoldText } from './verifier.js';
export {
  analyzeBarocadAssemblyClearance,
  type AssemblyClearanceOptions,
  type AssemblyClearanceReport,
  type AssemblyPairClearance,
  type BarocadClearanceStatus,
  type CoplanarOverlapEntry,
  type CoplanarOverlapPlane,
  type CoplanarPlaneAxis,
  type ExactInterferenceVolumeStatus,
} from './assemblyClearance.js';
export {
  BAROCAD_MATERIAL_PRESETS,
  type BarocadMaterialPreset,
  type BarocadMaterialPresetId,
} from './compiler/materialPresets.js';
export { BAROCAD_SYSTEM_PROMPT } from './prompt.js';
export {
  BAROCAD_DESIGN_CRAFT_PROMPT,
  BAROCAD_VISUAL_CRITIC_RUBRIC,
  buildBarocadVisualCriticPrompt,
  type BarocadVisualCriticDefect,
  type BarocadVisualCriticResult,
  type BarocadVisualCriticSeverity,
  type BarocadVisualCriticView,
} from './designCraftPrompt.js';
