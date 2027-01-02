export type {
  BarocadAnchorSpec,
  BarocadBodyAppearanceSpec,
  BarocadCalloutSide,
  BarocadCalloutSpec,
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
  BarocadRenderFloorMode,
  BarocadRenderFormat,
  BarocadRenderIsolateSpec,
  BarocadRenderLook,
  BarocadRenderOutputSpec,
  BarocadRenderResolution,
  BarocadRenderSectionSpec,
  BarocadRenderSpec,
  BarocadRenderTurntableSpec,
  BarocadRoundTripReport,
  BarocadSkippedBlend,
  BarocadStepManifoldSummary,
  BarocadStudyLoadSpec,
  BarocadStudyMaterial,
  BarocadStudySpec,
  BarocadTourCalloutSpec,
  BarocadTourCameraSpec,
  BarocadTourSpec,
  BarocadTourStepSpec,
  BarocadVerificationOptions,
  BarocadVerificationReport,
  BarocadVerifyOptions,
} from './types.js';

export {
  extractKernelErrorInfo,
  type KernelErrorInfo,
} from './compiler/diagnosticGeometryRefusal.js';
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
  BAROCAD_COMMAND_SPECS,
  assertCommandSpecKeys,
  buildCommandKeySet,
  getCommandSpec,
  type CommandSpec,
  type CommandSpecDomain,
} from './compiler/commandSpec.js';
export {
  BAROCAD_MATERIAL_PRESET_FINISHES,
  BAROCAD_MATERIAL_PRESETS,
  getMaterialPresetImpliedFinish,
  type BarocadMaterialPreset,
  type BarocadMaterialPresetFinish,
  type BarocadMaterialPresetId,
} from './compiler/materialPresets.js';
export {
  buildBarocadRobot,
  lowerBarocadMatesToJointTree,
  lowerBarocadMatesToRobotSettings,
  type BarocadRobotAssembly,
} from './compiler/robotMateLowering.js';
export {
  BAROCAD_CORE_PROMPT,
  BAROCAD_DOMAIN_EXAMPLES,
  BAROCAD_DOMAIN_PACKS,
  BAROCAD_PROMPT_DOMAINS,
  BAROCAD_SYSTEM_PROMPT,
  buildBarocadPrompt,
  type BarocadPromptDomain,
  type BarocadPromptOptions,
} from './prompt.js';
export {
  BAROCAD_DESIGN_CRAFT_PROMPT,
  BAROCAD_VISUAL_CRITIC_RUBRIC,
  buildBarocadVisualCriticPrompt,
  type BarocadVisualCriticDefect,
  type BarocadVisualCriticResult,
  type BarocadVisualCriticSeverity,
  type BarocadVisualCriticView,
} from './designCraftPrompt.js';
export {
  LexError,
  stripLineComment,
  tokenize,
  tokenizeStatement,
  type LexOptions,
  type Token,
  type TokenKind,
} from './parser/lexer.js';
export {
  ParseError,
  type Program,
  type RecordEntry,
  type Span,
  type Statement,
  type StatementArg,
  type ValueExpr,
} from './parser/ast.js';
export {
  parse,
  parseStatement,
  parseWithRecovery,
  resolveStatementForLine,
  statementKvToStrings,
  valueExprToRaw,
  type ParseRecoveryOptions,
  type ParseRecoveryResult,
} from './parser/parse.js';
export {
  formatProgram,
  formatScript,
  formatStatement,
  formatValueExpr,
  type FormatOptions,
} from './parser/format.js';
export {
  collectExprIdentifiers,
  parseExpr,
  type ExprBinaryOp,
  type ExprIdentifierRefs,
  type ExprNode,
  type ExprUnaryOp,
} from './parser/exprAst.js';
export {
  lintScript,
  validateStatement,
  type LintIssue,
  type LintIssueKind,
  type LintOptions,
  type LintResult,
} from './parser/lint.js';
export {
  preflightScript,
  repairScript,
  type AppliedRepair,
  type PreflightOptions,
  type PreflightResult,
  type RepairKind,
  type RepairOptions,
  type RepairResult,
} from './parser/repair.js';
