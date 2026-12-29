// Curated domain entrypoint (`@barocss/cad-model/app`): modelling commands, body queries, profile commands, editing, measurement, mass, and fasteners.
export * from './app/commands';
export { BlendSurfaceEdit } from './app/blendSurfaceCommand';
export * from './app/planeAlongPathCommand';
export * from './app/constructionPlaneCommands';
export * from './app/bodies';
export * from './app/bodyRef';
export * from './app/profileCommands';
export * from './app/editFields';
export {
  diagnoseFilletRadiusMode,
  diagnoseVariableFilletSelection,
  extractOpenChainEnds,
  filletRadiusMode,
  setFilletRadiusMode,
  setFilletRadiusModeChecked,
  type FilletRadiusModeEligibility,
  type FilletRadiusModeEligible,
  type FilletRadiusModeOptions,
  type FilletRadiusModeRefusal,
  type FilletRadiusModeRefusalCode,
  type FilletRadiusModeSetResult,
} from './app/filletRadiusMode';
export {
  diagnoseFilletSection,
  filletSection,
  filletSectionField,
  validateConicRho,
  type FilletSectionEligibility,
  type FilletSectionEligible,
  type FilletSectionOptions,
  type FilletSectionRefusal,
  type FilletSectionRefusalCode,
} from './app/editFieldHelpers';
export * from './app/inlineParamApply';
export * from './app/editCommand';
export * from './app/explodeTextCommand';
export * from './app/measure';
export * from './app/mass';
export * from './app/fasteners';
export {
  awaitingAlignTarget,
  awaitingCenterTarget,
  awaitingSnapTarget,
  snapTargetEndpoints,
  type EdgeAnchor,
  type SnapAxisLock,
  type SnapMoveMode,
  type SnapTargetSpec,
} from './app/alignCommand';
export {
  DEFAULT_TANGENT_CHAIN_MAX_TURN_DEG,
  edgeChain,
  expandTangentEdgeSelection,
  extractDisplayEdgePolyline,
  polylineMidpoint,
  diagnoseEdgeRadiusBottlenecks,
  type EdgeBottleneckReason,
  type EdgeRadiusBottleneck,
} from './app/edgeChain';
export {
  DEFAULT_SHARP_EDGE_ANGLE_DEG,
  edgeLoop,
  edgeDihedralAngleDeg,
  boundaryEdgesOf,
  sharpEdgesOf,
  selectEdgeLoop,
  selectBoundaryEdges,
  selectSharpEdges,
  invertSelection,
  applySelectCommand,
  type SelectCommandOptions,
} from './app/selectionTools';
export { bomPanelData, bomPanelDataOf, purchaseCsv, type BomPanelData, type MadeLine } from './bom/bom';
export {
  DEFAULT_PRINT_MATERIAL_ASSUMPTIONS,
  normalizeMaterialPriceTable,
  estimatePrintedPartMaterialUsage,
  attachPrintMaterialCostsToBom,
  computeBomPrintMaterialCostsOf,
  computeBomPrintMaterialCosts,
  purchaseCsvWithPrintMaterialCosts,
  formatBomPrintMaterialCostCsv,
  queryBomPrintMaterialCosts,
  type PrintMaterialAssumptionsInput,
  type PrintDensitySource,
  type ShellVolumeMethod,
  type ResolvedPrintMaterialAssumptions,
  type SlicerActualUsage,
  type MaterialUsageSource,
  type EstimatePrintedPartMaterialUsageInput,
  type PrintedPartMaterialUsage,
  type MaterialUnitPriceInput,
  type ResolvedMaterialUnitPrice,
  type MaterialPriceTableInput,
  type BomPrintLineKind,
  type PrintMaterialPricingStatus,
  type BomPartGeometryMeasure,
  type BomPrintMaterialCostOptions,
  type BomPrintMaterialLine,
  type UnpricedPrintMaterialPart,
  type BomPrintMaterialCostSummary,
  type BomWithPrintMaterialCosts,
  type BomPrintMaterialCostReport,
  type BomPrintMaterialCsvOptions,
  type BomPrintMaterialQueryFilter,
  type BomPrintMaterialQueryRow,
  type BomPrintMaterialQueryResult,
} from './bom/printMaterialCost';
export {
  BOM_SOURCING_LEDGER_SCHEMA,
  BOM_SOURCING_ROLLUP_SCHEMA,
  DEFAULT_SOURCING_STALE_DAYS,
  SourcingApprovalError,
  compareSourcingSpecs,
  computePackCost,
  evaluateSourcingFreshness,
  verifySourcingRecordIntegrity,
  createSourcingRecord,
  createSourcingLedger,
  attachSourcingRecord,
  proposeSubstitutePart,
  approveSubstitutePart,
  rejectSubstitutePart,
  rollupApprovedSourcingTotals,
  exportSourcingPurchaseCsv,
  type SourcingRecordedBy,
  type SourcingApprovalStatus,
  type SourcingApprovalPolicy,
  type SourcingSpecValue,
  type SpecComparisonStatus,
  type SourcingErrorCode,
  type SourcingFxRate,
  type SpecComparisonItem,
  type SpecComparisonResult,
  type PackCostBreakdown,
  type SourcingFreshnessReport,
  type SubstituteApprovalDecision,
  type SourcingRecord,
  type SourcingAuditEntry,
  type SourcingLedger,
  type CreateSourcingRecordInput,
  type SourcingTimeOptions,
  type ApproveSubstituteInput,
  type RejectSubstituteInput,
  type BomSourcingLineInput,
  type RollupSourcingOptions,
  type CurrencySourcingTotal,
  type PendingSubstituteSummary,
  type UnconvertedForeignLine,
  type LineFreshnessWarning,
  type LinePricingStatus,
  type BomSourcingLineRollup,
  type BudgetEvaluation,
  type BomSourcingRollupReport,
} from './bom/sourcingApproval';
export * from './bom/procurementManifest';
export * from './analysis/engineeringPhysics';
export * from './analysis/contactStop';
export * from './analysis/forwardDynamics';
export * from './analysis/trajectoryOptimization';
export * from './analysis/outcomeLedger';
export {
  executePromoteAction,
  executeInverseEditAction,
  executeDeleteFaceHealAction,
  executeVefbAgentAction,
  type VefbActionRefusal,
  type VefbActionDiffNode,
  type VefbActionDiff,
  type PromoteMode,
  type PromoteNamedViewPlane,
  type PromoteSilhouetteViewSpec,
  type PromoteActionInput,
  type PromoteActionReceipt,
  type InverseEditActionInput,
  type InverseEditCandidateSummary,
  type InverseEditActionReceipt,
  type DeleteFaceHealActionInput,
  type DeleteFaceHealActionReceipt,
  type VefbAgentActionRequest,
  type VefbAgentActionReceipt,
} from './app/vefbAgentActions';
export {
  MAX_SWEEP_CHAIN_STEPS,
  SWEEP_BEND_TOWARDS,
  SWEEP_STEP_FITTINGS,
  resolveSweepPipeSpec,
  resolveBendRadiusFromSpec,
  evaluateSweepChainFrames,
  appendStraight,
  appendBend,
  insertStep,
  deleteStep,
  bindSweepSpec,
  splitStep,
  executeSweepChainAction,
  type SweepNode,
  type SweepChainStepFrame,
  type SweepChainEvaluation,
  type AppendStraightInput,
  type AppendBendInput,
  type SweepChainStepInput,
  type SplitStepInput,
  type SweepChainOpResult,
  type SweepChainSplitResult,
  type SweepChainActionOp,
  type SweepChainActionInput,
  type SweepChainActionReceipt,
  type SweepChainActionRefusal,
  type SweepChainActionDiffNode,
  type SweepChainActionDiff,
} from './app/sweepChainOps';
export {
  CadCommandRegistry,
  cadCommandRegistry,
  createDefaultCadCommandRegistry,
  registerBuiltInCadCommands,
  validateCommandParams,
  commandLevenshteinDistance,
  suggestClosestIdentifier,
  type CadCommandSideEffects,
  type CadCommandCategory,
  type CadCommandJsonSchemaProperty,
  type CadCommandJsonSchema,
  type CadCommandValidationIssue,
  type CadCommandValidationResult,
  type CadCommandRefusal,
  type CadCommandArtifact,
  type CadCommandContext,
  type CadCommandExecutionResult,
  type CadCommandDefinition,
  type CadCommandMetadata,
} from './commands/commandRegistry';
export {
  COMMAND_SCRIPT_SCHEMA,
  COMMAND_SCRIPT_VERSION,
  runCommandScript,
  exportDocumentToCommandScript,
  type CommandScriptStep,
  type CommandScriptDocument,
  type CommandScriptStepReceipt,
  type RunCommandScriptOptions,
  type RunCommandScriptResult,
  type ExportCommandScriptOptions,
  type ExportCommandScriptResult,
} from './commands/commandScript';
export {
  GEOMETRY_EFFECT_CONTRACT_SCHEMA,
  GEOMETRY_EFFECT_CONTRACT_VERSION,
  GEOMETRY_EFFECT_CONTRACT_JSON_SCHEMA,
  validateGeometryEffectContract,
  captureGeometryEffectSnapshot,
  captureGeometryEffectSnapshotAsync,
  verifyGeometryEffectContract,
  buildEffectContractRefusal,
  executeWithEffectContract,
  executeWithEffectContractAsync,
  type VolumeDeltaSign,
  type VolumeDeltaRangeSpec,
  type BodyCountSpec,
  type DofDeltaSpec,
  type GeometryEffectContract,
  type GeometryEffectClause,
  type GeometryEffectViolation,
  type InterferencePairSummary,
  type BrokenReferenceSummary,
  type RequirementSnapshot,
  type RequirementSnapshotEvaluator,
  type AsyncRequirementSnapshotEvaluator,
  type GeometryEffectSnapshot,
  type GeometryEffectMetrics,
  type EffectContractVerificationResult,
  type CaptureEffectSnapshotOptions,
  type CaptureEffectSnapshotAsyncOptions,
  type ExecuteWithEffectContractOptions,
  type ExecuteWithEffectContractAsyncOptions,
  type EffectContractWrappedResult,
} from './commands/geometryEffectContract';
export {
  pickViewRay,
  type ViewPickPreset,
  type ViewPickCustomCamera,
  type ViewPickInput,
  type ViewPickRay,
  type ViewPickResult,
} from './app/viewPick';
export {
  analyzeRemoveHistory,
  applyRemoveHistory,
  findBodyForFeatureNode,
  REMOVE_HISTORY_ID,
  removeHistoryCommand,
  type RemoveHistoryAnalysis,
  type RemoveHistoryBlocker,
} from './app/removeHistoryCommand';
export {
  resolveFaceSourceFeature,
  type FaceProvenanceRef,
  type ResolvedFaceSource,
} from './app/faceProvenance';
export * from './app/unitProvenance';
export * from './app/historyDisplayGroups';
export * from './app/smoothScrewVariable';
export * from './app/profileSimilarity';
export * from './app/booleanContactQualification';
export * from './app/nurbsSurfaceJoinQualification';
export * from './app/directManipulationQualification';
export * from './app/exactThickenQualification';
export * from './app/certifiedPredicatesQualification';
export * from './app/nonManifoldBooleanQualification';
export * from './app/kernelThroughputBenchmark';
export * from './app/webMcpFixtures';
export * from './app/multiAgentDeliveryFixtures';
export * from './app/agentBenchmarkFixtures';
export * from './app/assemblyPreviewScaling';
export * from './app/femCantileverFixtures';
export * from './app/localVlmReviewFixtures';
export * from './app/nativePointTangentQueries';
export * from './app/assemblyKinematicsStress';
export * from './app/directModelingStress';
export * from './app/structuralFeaStress';
export * from './app/additiveTpmsSimpStress';
export * from './app/associativeDrawingStress';
export * from './app/sheetMetalNestingStress';
export * from './app/multiplayerCollabStress';
export * from './app/ecadMcadHarnessStress';
export * from './app/roboticsUrdfIkStress';
export * from './app/aiCopilotStress';
export * from './app/reverseEngineeringStress';
export * from './app/moldDesignStress';
export * from './app/toleranceStackupStress';
export * from './app/pipingHvacStress';
export * from './app/openCadScriptingStress';
export * from './app/compositePlyDrapingStress';
export * from './app/parametricShowcaseModels';
export {
  awaitingPlaceOnFaceTarget,
  hasPlaceOnFaceTarget,
  PLACE_ON_FACE,
  placeOnFaceSourceFrame,
  placeOnFaceSpinStep,
  placeOnFaceValuesFromHit,
} from './app/placeOnFaceCommand';
export { awaitingExtrudeEndFace, EXTRUDE_END_FACE_EDIT, isExtrudeToFace } from './app/extrudeEndFacePick';
export { awaitingOffsetPlane, isReferencePlaneEdit } from './app/offsetPlanePick';
export { awaitingRevolveAxis, REVOLVE_AXIS_EDIT } from './app/revolveAxisEdit';
export { OFFSET_FACE_EDIT } from './app/offsetFaceEdit';
export {
  resolveDirectEditInverse,
  type InverseEditCandidate,
  type InverseEditClass,
  type InverseEditDelta,
  type InverseEditOptions,
  type InverseEditResolution,
  type InverseEditTarget,
} from './engine/inverseEditResolver';
export { DRAFT_EDIT } from './app/draftEdit';
export { PIVOT_FACE } from './app/pivotFaceCommand';
export { insertLibraryPart, libraryEntry, libraryInstance, type LibraryEntry } from './library/libraries';
export * from './app/threads';
export * from './standards/threads';
export * from './standards/holes';
export {
  READS,
  modelInput,
  materialInput,
  simulationInput,
  poseInput,
  stamp,
  inputFreshnessOf,
  freshnessOf,
  numericOf,
  passes,
  displayOf,
  summaryOf,
  emptyStore,
  openRun,
  recordResult,
  currentOf,
  feaResult,
  interferenceResult,
  clearanceResult,
  type Fingerprint,
  type Freshness,
  type FreshSummary,
  type InputName,
  type Result,
  type ResultKind,
  type ResultStatus,
  type ResultStore,
  type Run,
  type Unresolved,
} from './team/freshness';
