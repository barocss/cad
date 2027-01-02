// Curated domain entrypoint (`@barocss/cad-model/engine`): document evaluation, part/mesh outputs, references, direct edits, and refusals.
export {
  INDUSTRIAL_TORTURE_MODELS,
  runIndustrialTortureModel,
  runIndustrialTortureSuite,
  type IndustrialTortureModelResult,
  type IndustrialTortureModelSpec,
  type IndustrialTortureSuiteReport,
} from './engine/industrialTortureSuite';
export { placeBody, placedMassFields } from './engine/placeBody';
export * from './engine/evaluate';
export { placementOf, rotationSteps } from './engine/placement';
export { evaluationKey } from './engine/evalMemo';
export { meshToStl, meshToNamedFaceAsciiStl, lumpStls } from './engine/stl';
export * from './engine/part';
export {
  resolveAssociativeSketchProjections,
  type AssociativeProjectionStatus,
  type ResolveAssociativeSketchProjectionsResult,
} from './engine/associativeSketchProjection';
export * from './engine/shellCornerPolicy';
export * from './engine/mesh';
export * from './engine/pointCloud';
export * from './engine/references';
export * from './engine/direct';
export * from './engine/directManipulation';
export * from './engine/inverseEditResolver';
export * from './doc/pluginNodeResolve';
export { registerDirectMoveEdgeOperation } from './engine/directMoveEdgeOp';
export * from './engine/sketchEdgeExtract';
export { directOpenProblems } from './engine/directModel';
export { supportsSewTrim } from './engine/sewTrim';
export * from './engine/flatten';
export * from './engine/rematch';
export * from './engine/refusal';
export * from './engine/vec3';
export * from './engine/constructionPlanes';
export {
  defaultSimulationStudy,
  checkSimulationStudy,
  checkDocumentSimulation,
} from './engine/simulationStudy';
export {
  evaluatePlaneAlongPathNode,
  lowerPlaneAlongPathFeature,
  planeAlongPathDocumentProblem,
  planeAlongPathNodeProblem,
  resolvePlaneAlongPathCurve,
  type EvaluatedPlaneAlongPath,
} from './engine/planeAlongPath';
export {
  findParameterUsages,
  buildParameterUsedByIndex,
  usedByIndex,
  filterParametersByQuery,
  evaluateParameterExpressions,
  expressionParameterNames,
  syncParameterDrivenExpressions,
  type ParameterReader,
  type ParameterReaderKind,
  type ParameterUsageReport,
  type ParameterUsedByIndex,
  type ParameterFilterMatch,
} from './engine/parameterUsages';
export {
  PARAMETER_NAME,
  addParameters,
  applyParameterBatch,
  parameterUses,
  referencesRenamed,
  removeDrivenDimension,
  removeParameter,
  renameDrivenDimension,
  renameParameter,
  setDrivenDimension,
  setParameterExpression,
  withParameters,
} from './engine/parameters';
export {
  isReservedParameterIdentifier,
  splitInlineParamAssignment,
  validateInlineParameterName,
  evaluateInlineExpression,
  parseInlineParameterInput,
  parseInlineParamDefinition,
  applyInlineParameterAssignment,
  applyInlineParamDefinition,
  applyInlineParameterBatch,
  nextDimensionSymbol,
  singleParameterOfDim,
  dimFromExpression,
  type DimensionUnitKind,
  type InlineInputErrorCode,
  type InlineParamDefinitionAction,
  type InlineParameterAssignment,
  type InlineParamDefinitionAssignment,
  type InlineInputParseResult,
  type InlineParamDefinitionResult,
  type InlineParameterContext,
  type InlineParamDefinitionContext,
} from './engine/inlineParameter';
export {
  checkDesignForms,
  checkDocumentDesignForms,
  evaluateVisibleWhen,
  isValidVisibleWhenExpr,
  rewriteDesignFormsParameter,
  withDesignForms,
  getDesignForm,
  listDesignForms,
  evaluateDesignFormVisibility,
  prefillDesignForm,
  validateDesignFormValues,
  applyDesignForm,
  applyDesignFormWithStack,
  type DesignFormValidationCode,
  type DesignFormValidationIssue,
  type DesignFormVisibilityMap,
  type DesignFormPrefillState,
  type DesignFormInspectionEntry,
  type ValidateDesignFormOptions,
  type DesignFormValidationResult,
  type ApplyDesignFormOptions,
  type ApplyDesignFormResult,
} from './engine/designForms';
export type { Problem } from './engine/refusal';
export type { Problem as ReferenceProblem } from './engine/references';
export { boundsOf, bodyBounds, nativeBoundsOf, type BoundsBasis, type BoundsWithBasis } from './engine/bounds';
export { revisionOf } from './util/revision';
export {
  MAX_NAMED_SELECTIONS,
  MAX_NAMED_SELECTION_NAME_LENGTH,
  MAX_NAMED_SELECTION_ID_LENGTH,
  checkNamedSelections,
  checkDocumentNamedSelections,
  withNamedSelections,
} from './engine/namedSelections';
export type { NamedBodySelection } from './doc/types';
export { resolveFitMeshSectionSketch } from './engine/part';
export { BOUGHT_BY_DEFAULT } from './engine/elements';
export { BRIEF_FIELDS, type Brief, type BriefKey } from './engine/schema/brief';
export type { FriendlyError } from './engine/errors';
export { finiteBinary64Integer } from './engine/binary64';
export { stepLengthUnit } from './engine/stepUnits';
export { flatFaceOf, hostOf, splitPart } from './engine/occurrences';
export { withInspectionViews } from './engine/inspectionViews';
export {
  evaluateDrivenDimensionsFromBodies,
  type DrivenBodyInput,
  type DrivenDimensionEntry,
  type ParameterUsage,
} from './engine/drivenDimensions';
export { editBearingRows } from './engine/bearings';
export { editConnectorRows } from './engine/connectors';
export { editDriveRows } from './engine/drives';
export { editORingRows } from './engine/orings';
export { editRingRows } from './engine/rings';
export {
  clampPlaceOnFacePoint,
  computePlaceOnFaceFrame,
  matVec3,
  placeOnFaceRotation,
  safeUnit,
  sampleMeshSurfaceHit,
  type SurfaceCandidate,
  type SurfaceRayHit,
} from './engine/placeOnFace';
export { circularPatternOverlapDiagnostic } from './engine/circularPatternSpan';
export { resolveSkeletons } from './frames/skeleton';
export * from './frames/sketch3dCurves';
export type { Mat3 } from './util/rotation';

export {
  applyDirectEditToHistory,
  promoteDirectEditToParameter,
  freezeHistoryToBaseFeature,
  type DirectHistoryAction,
  type DirectHistoryOptions,
  type DirectHistoryResult,
  type FreezeHistoryResult,
} from './engine/directHistoryBridge';

export {
  extractBehavioralMetric,
  measureBehavioralMetric,
  runSensitivityStudy,
  solveParametricGoalSeek,
  runBehavioralOptimization,
  type BehavioralMetricKind,
  type BehavioralMetricSpec,
  type BehavioralMeasurement,
  type SensitivitySample,
  type SensitivityTrend,
  type SensitivityStudyOptions,
  type SensitivityStudyReport,
  type GoalSeekOptions,
  type GoalSeekIteration,
  type GoalSeekResult,
  type BehavioralVariable,
  type BehavioralConstraintOp,
  type BehavioralConstraint,
  type BehavioralConstraintEvaluation,
  type BehavioralOptimizationOptions,
  type BehavioralOptimizationResult,
} from './engine/behavioralModeling';

export {
  applyDesignConfiguration,
  evaluateDesignTable,
  diffDesignConfigurations,
  auditDesignTableEnvelope,
  exportDesignTableCsv,
  importDesignTableCsv,
  type DesignConfigurationRow,
  type DesignTable,
  type EvaluatedConfiguration,
  type DesignTableEvaluationReport,
  type ConfigurationParameterDiff,
  type ConfigurationSuppressionDiff,
  type ConfigurationDiffReport,
  type DesignTableEnvelopeRules,
  type DesignTableEnvelopeViolation,
  type DesignTableEnvelopeAudit,
} from './engine/designTables';

export {
  runParametricToleranceAnalysis,
  type ToleranceDistributionKind,
  type ToleranceInputSpec,
  type VsaMetricKind,
  type VsaResponseSpec,
  type VsaSpecificationLimits,
  type ParametricToleranceOptions,
  type ToleranceContributor,
  type ProcessCapabilitySummary,
  type QuasiMonteCarloSummary,
  type ParametricToleranceReport,
} from './engine/toleranceVsa';

export {
  buildDerivedAffine,
  computeDerivedMasterFingerprint,
  derivePartFromMaster,
  syncDerivedPart,
  inspectDerivedLinks,
  breakDerivedLink,
  syncMasterWorkspace,
  type DerivedBodySelection,
  type DerivedParameterSelection,
  type DerivePartOptions,
  type DerivedSyncReport,
  type DerivePartResult,
  type DerivedLinkStatusKind,
  type DerivedLinkStatus,
  type WorkspaceSyncResult,
} from './engine/derivedPart';

export {
  publishComponentElement,
  unpublishComponentElement,
  listPublishedElements,
  resolvePublishedElement,
  deriveSketchFromPublished,
  inspectDerivedSketchLinks,
  updateDerivedSketches,
  detectDerivedSketchCycles,
  validateDerivedSketchGraph,
  updateWorkspaceDerivedSketches,
  deriveSketchInAssembly,
  updateAssemblyDerivedSketches,
  isReadOnlyDerivedSketch,
  assertSketchEditable,
  breakDerivedSketchLink,
  type PublishComponentElementInput,
  type PublishedElementBrowserEntry,
  type ResolvedPublishedTarget,
  type ResolvePublishedElementResult,
  type ComponentOccurrencePose,
  type DeriveSketchOptions,
  type DeriveSketchResult,
  type DerivedSketchDiagnostic,
  type DerivedSketchLinkInspection,
  type UpdateDerivedSketchesOptions,
  type DerivedSketchNodeUpdateReport,
  type UpdateDerivedSketchesResult,
  type DerivedSketchGraphValidationResult,
  type UpdateWorkspaceDerivedSketchesResult,
  type DeriveSketchInAssemblyOptions,
  type DeriveSketchInAssemblyResult,
  type BreakDerivedSketchLinkResult,
} from './engine/derivedSketch';

export {
  DEFAULT_TRUSTED_CACHE_IDENTITY,
  MemoryTrustedCacheStore,
  adoptTrustedGeometryCache,
  buildTrustedGeometryCache,
  computeDocumentSha256,
  computeTrustedCacheKey,
  decodeTrustedBodiesBin,
  encodeTrustedBodiesBin,
  isValidCacheSaveMode,
  readTrustedCacheFromStore,
  reevaluateTrustedModelState,
  resolveTrustedCacheIdentity,
  trustedManifestKey,
  writeTrustedCacheToStore,
  type BuildTrustedGeometryCacheOptions,
  type CacheSaveMode,
  type DecodeTrustedBodiesBinResult,
  type RawTrustedCachePayload,
  type TrustedCacheAdoptionResult,
  type TrustedCacheBodyTableEntry,
  type TrustedCacheBundle,
  type TrustedCacheCheckpointPartRef,
  type TrustedCacheFeatureCheckpoint,
  type TrustedCacheIdentity,
  type TrustedCacheKey,
  type TrustedCacheModelManifest,
  type TrustedCacheOutputEntry,
  type TrustedCacheRejectionReason,
  type TrustedGeometryCacheStore,
  type TrustedModelState,
} from './engine/trustedCache';

export {
  inspectPlaneAttachment,
  detachNodeToFixedPlane,
  rebindSketchPlaneRef,
  type PlaneAttachmentStatus,
  type PlaneAttachmentDiagnostic,
  type InspectPlaneAttachmentOptions,
  type DetachFixedPlaneResult,
} from './engine/planeRepair';

export {
  captureFeatureReferenceBinding,
  healFeatureTreeReferences,
  acceptSemanticHealItem,
  type FeatureReferenceBinding,
  type FeatureReferenceHealItem,
  type FeatureTreeTnpHealReport,
} from './engine/semanticTnpHeal';

export {
  migrateLegacyConfigurations,
  findConfigurationRow,
  addConfigurationRow,
  deleteConfigurationRow,
  renameConfigurationRow,
  validateConfigurationTable,
  resolveConfigurationRow,
  applyConfigurationToDoc,
  configurationFingerprint,
  buildConfigurationBom,
  ConfigurationEvaluationCache,
  evaluateConfiguration,
  evaluateAllConfigurations,
  serializeConfigurationTableBcad,
  parseConfigurationTableBcad,
  exportConfigurationTableCsv,
  importConfigurationTableCsv,
  exportConfigurationTableJson,
  importConfigurationTableJson,
  type ConfigurationTableValidationIssue,
  type ConfigurationTableValidationResult,
  type ResolvedConfigurationRow,
  type ConfigurationBomLine,
  type ConfigurationBomSummary,
  type ConfigurationEvaluationResult,
  type EvaluateConfigurationOptions,
  type ConfigurationCacheStats,
  type RenameConfigurationRowOptions,
  type ImportConfigurationTableCsvOptions,
} from './engine/configurations';

export {
  checkDisplayStates,
  checkAssemblyPositions,
  checkExplodedViews,
  checkDocumentDisplayAndPositionStates,
  upsertDisplayState,
  deleteDisplayState,
  switchDisplayState,
  bindDisplayStateToConfiguration,
  getConfigurationDisplayStates,
  upsertAssemblyPosition,
  upsertExplodedView,
  createIsolationStack,
  pushIsolationLayer,
  hideInIsolationLayer,
  popIsolationLayer,
  exitAllIsolation,
  resolveEffectiveDisplayState,
  type DisplayStateDiagnosticCode,
  type DisplayStateDiagnostic,
  type ResolvedBodyDisplay,
  type ResolvedOccurrenceDisplay,
  type EffectiveDisplayStateResult,
  type ResolveDisplayStateOptions,
} from './engine/displayStates';

export {
  EVIDENCE_CONTRACT_VERSION,
  EVIDENCE_STATUSES,
  EVIDENCE_GAP_KINDS,
  EVIDENCE_STATUS_SEMANTICS,
  evidenceError,
  isEvidenceError,
  computeEvidenceHash,
  computeEvidenceInputHashes,
  assertNoStatusPromotion,
  createEvidenceCheck,
  buildEvidenceReport,
  verifyEvidenceReportFreshness,
  classifyMcpEvidenceEnvelope,
  mapOracleStageStatus,
  buildOracleEvidenceReport,
  qualificationToEvidenceReport,
  EVIDENCE_PROVENANCE_CLASSES,
  CHECK_PROVENANCE_REGISTRY,
  normalizeCheckProvenance,
  resolveRegisteredCheckProvenance,
  listCheckProvenanceChecklist,
  READINESS_CONTRACT_VERSION,
  READINESS_CHECK_STATUSES,
  READINESS_CATEGORIES,
  READINESS_VERDICTS,
  evaluateManufacturingReadiness,
  buildMeshReadinessChecks,
  buildBrepReadinessChecks,
  buildDfmReadinessChecks,
  buildExportReadinessCheck,
  readinessReportToEvidenceReport,
  type EvidenceStatus,
  type EvidenceGapKind,
  type EvidenceSurface,
  type EvidenceStatusSemantic,
  type EvidenceErrorCode,
  type EvidenceObservation,
  type EvidenceCheckInput,
  type EvidenceCheckEntry,
  type EvidenceInputBindings,
  type EvidenceInputHashes,
  type EvidenceGateSummary,
  type EvidenceCoverageSummary,
  type EvidenceGapEntry,
  type EvidenceGapSummary,
  type EvidenceProvenanceBucket,
  type EvidenceProvenanceSummary,
  type EvidenceReport,
  type BuildEvidenceReportInput,
  type EvidenceFreshnessInput,
  type EvidenceFreshnessResult,
  type McpEvidenceEnvelope,
  type OracleEvidenceRowInput,
  type EvidenceProvenanceClass,
  type CitedApplicabilityRange,
  type EvidenceProvenance,
  type EvidenceProvenanceInput,
  type NormalizedCheckProvenance,
  type ProvenanceRegistryEntry,
  type ReadinessCheckStatus,
  type ReadinessCategory,
  type ReadinessVerdict,
  type ReadinessCheckEvidence,
  type ReadinessCheckInput,
  type ReadinessCheckResult,
  type ReadinessProvenanceBucket,
  type ReadinessScoreDeduction,
  type ReadinessScoreBreakdown,
  type ReadinessBlockingItem,
  type ManufacturingReadinessReport,
  type EvaluateManufacturingReadinessInput,
  CAD_ERROR_CODES,
  CAD_REFUSAL_CODES,
  refusalCodeOf,
  type CadErrorCode,
  type CadRefusalCode,
} from '@barocss/cad';
